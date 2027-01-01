// The owner's side of the step log (spec §5.1): pausing the agents and handing over what the owner writes.
import { api } from './platform.js';
import { EMPTY, steer, post, take, putBack, closed, unread, agentName, listenWait } from '../domain/owner.js';

const waiters = new Set();    // called whenever the owner pauses, resumes or writes, or the port closes
const listening = new Map();  // agent -> { tab, stop }
const drafts = new Map();     // tabId -> text not sent yet, so that a page load does not lose it
let chain = Promise.resolve();

const wake = () => { for (const w of [...waiters]) w(); };

async function desk() { return (await api.storage.session.get('ownerDesk')).ownerDesk ?? EMPTY; }

/** Changes the desk, one change at a time. */
function change(fn) {
  const run = chain.then(async () => {
    const r = fn(await desk());
    await api.storage.session.set({ ownerDesk: r.desk });
    return r;
  });
  chain = run.catch(() => {});
  return run;
}

export async function isPaused() { return !!(await api.storage.local.get('paused')).paused; }

export async function setPaused(on) {
  await api.storage.local.set({ paused: !!on });
  wake();
}

/** Wakes everyone who waits for the owner; called when the port closes. */
export const portClosed = () => wake();

export const steered = (tab, agent) => change((d) => ({ desk: steer(d, tab, agent) }));
export const takeMail = async (agent) => (await change((d) => take(d, agent))).mail;
export const returnMail = (mail) => change((d) => ({ desk: putBack(d, mail) }));
export const setDraft = (tab, text) => { if (text) drafts.set(tab, text); else drafts.delete(tab); };

export async function say(tab, text) {
  const { desk: after, before } = await change((d) => ({ desk: post(d, tab, text), before: d }));
  drafts.delete(tab);
  wake();
  return after.next !== before.next;
}

export function tabClosed(tab) {
  drafts.delete(tab);
  return change((d) => ({ desk: closed(d, tab) }));
}

/** What the step log of a tab shows about the owner's side. */
export async function view(tab) {
  const d = await desk();
  const agent = d.tabs[tab] ?? '';
  return { paused: await isPaused(), agent: agentName(agent), unread: unread(d, tab), listening: listening.get(agent)?.tab === tab, draft: drafts.get(tab) ?? '' };
}

/** Resolves as soon as the owner pauses; `cancel` ends the watch. */
export function onPause() {
  let w;
  const paused = new Promise((resolve) => {
    w = () => { isPaused().then((p) => { if (p) resolve(true); }); };
    waiters.add(w);
  });
  return { paused, cancel: () => waiters.delete(w) };
}

/** Waits until the owner writes to this agent, or resumes after a pause, or the time is up. */
export async function listen(cmd, tab, portOpen, started = () => {}) {
  const agent = cmd.agent ?? '';
  const end = Date.now() + listenWait(cmd);
  const wasPaused = await isPaused();
  listening.get(agent)?.stop();   // a newer listen replaces the agent's earlier one, which would swallow the message
  let stopped = false;
  let ring = () => {};
  const me = { tab, stop: () => { stopped = true; ring(); } };
  listening.set(agent, me);
  started();
  try {
    for (;;) {
      let timer;
      const bell = new Promise((resolve) => { ring = resolve; timer = setTimeout(resolve, Math.max(0, end - Date.now())); });
      const w = () => ring();
      waiters.add(w);             // before looking, so that nothing said in between is missed
      try {
        if (stopped) return { value: { messages: [], paused: await isPaused() } };
        if (!(await portOpen())) return { error: 'port closed' };
        const mail = await takeMail(agent);
        const paused = await isPaused();
        if (mail.length || (wasPaused && !paused) || Date.now() >= end) return { mail, value: { messages: mail.map((m) => m.text), paused } };
        await bell;
      } finally { waiters.delete(w); clearTimeout(timer); }
    }
  } finally { if (listening.get(agent) === me) listening.delete(agent); }
}
