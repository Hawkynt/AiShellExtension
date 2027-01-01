// The port (spec §3): while it is switched on, long-poll the bridge and run what it sends.
import { api, settings, sleep, bridgeHeaders } from './platform.js';
import { execute, listenCommand, refreshLogs } from './executor.js';
import { isPaused, onPause, takeMail, returnMail, portClosed } from './owner.js';
import { interrupted } from '../domain/owner.js';
import { withDeadline } from '../domain/commands.js';

let running = false;
let current = null;


export async function setBadge(state) {
  const shown = state === 'on' && await isPaused() ? 'paused' : state;
  const look = { paused: ['❚❚', '#E8833A'], on: ['ON', '#2E7D32'], waiting: ['…', '#E8833A'], conflict: ['!', '#C62828'], off: ['', '#000000'] }[shown];
  await api.action.setBadgeText({ text: look[0] });
  await api.action.setBadgeBackgroundColor({ color: look[1] });
  await api.storage.session.set({ bridgeState: state });
}

export async function ensureLoop() {
  if (running) return;
  running = true; // before the first await: several events start the port at once
  try {
    if (!(await settings()).portEnabled) { await setBadge('off'); return; }
    await loop();
  } finally { running = false; }
}

export function stopLoop() {
  current?.abort();
  portClosed();
}

const portOpen = async () => (await settings()).portEnabled;

/** Runs a command until it answers, its deadline passes or the owner pauses (spec §5.1). */
async function run(cmd) {
  const watch = onPause();
  try {
    return await Promise.race([withDeadline(execute(cmd), cmd), watch.paused.then(() => ({ error: interrupted(cmd.cmd) }))]);
  } catch (e) {
    return { error: String(e) };
  } finally { watch.cancel(); }
}

/** Sends a result to the bridge, with what the owner has written to this agent meanwhile. */
async function answer(base, headers, cmd, { mail, ...result }) {
  const extra = mail ? [] : await takeMail(cmd.agent);
  if (extra.length) result.owner = extra.map((m) => m.text);
  const mine = mail ?? extra;
  try {
    await fetch(`${base}/result`, { method: 'POST', headers, body: JSON.stringify({ id: cmd.id, result }) });
  } catch (e) {
    if (mine.length) await returnMail(mine);
    throw e;
  }
  if (mine.length) refreshLogs();
}

async function loop() {
  for (;;) {
    const s = await settings();
    if (!s.portEnabled) break;
    const base = `http://127.0.0.1:${s.bridgePort}`;
    current = new AbortController();
    const HEADERS = await bridgeHeaders();
    try {
      const r = await fetch(`${base}/next`, { headers: HEADERS, signal: current.signal });
      if (r.status === 409) { await setBadge('conflict'); await sleep(10000); continue; }
      await setBadge('on');
      if (r.status === 200) {
        const cmd = await r.json();
        if (!(await portOpen())) await answer(base, HEADERS, cmd, { error: 'port closed' });
        else if (cmd.cmd === 'listen') withDeadline(listenCommand(cmd, portOpen), cmd).then((r) => answer(base, HEADERS, cmd, r)).catch(() => {}); // the port goes on meanwhile
        else await answer(base, HEADERS, cmd, await run(cmd));
      }
    } catch {
      if (current.signal.aborted) break;
      await setBadge('waiting');
      await sleep(3000);
    }
    await api.runtime.getPlatformInfo(); // an extension API call keeps Chromium's service worker alive
  }
  await setBadge('off');
}
