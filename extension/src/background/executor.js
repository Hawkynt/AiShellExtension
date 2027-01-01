// Runs one validated command (spec §5) against the target tab. Tab-level commands use the tabs API; page
// commands go to the page agent (src/page/agent.js), injected on demand.
import { api, sleep, waitLoaded, activeTab, ownerWindowId } from './platform.js';
import { validate, describe, openProperties } from '../domain/commands.js';
import { providerFor } from '../domain/providers.js';
import { startPermanent, startExport, jobState } from './jobs.js';
import { PAUSED } from '../domain/owner.js';
import { isPaused, steered, view, say, listen } from './owner.js';
import { askCommand, listTalks, talkText, readPage } from './talks.js';

const logs = new Map(); // tabId -> [{ t, text, owner? }]

function note(tabId, text, owner = false) {
  const log = logs.get(tabId) || [];
  log.push({ t: new Date().toLocaleTimeString(), text, ...(owner ? { owner } : {}) });
  if (log.length > 60) log.shift();
  logs.set(tabId, log);
  return log;
}

async function agentTab() {
  const { agentTab: id } = await api.storage.session.get('agentTab');
  if (id !== undefined) { try { return await api.tabs.get(id); } catch { /* closed */ } }
  const tab = await api.tabs.create({ url: 'about:blank', active: true });
  await api.storage.session.set({ agentTab: tab.id });
  return tab;
}

async function targetTab(cmd) {
  if (cmd.tab === 'agent') return agentTab();
  if (Number.isInteger(cmd.tab)) return api.tabs.get(cmd.tab);
  const tab = await activeTab();
  if (!tab) throw new Error('no active tab');
  return tab;
}

async function injectAgent(tabId) {
  await api.scripting.executeScript({ target: { tabId }, files: ['src/page/typing.js', 'src/page/panel.js', 'src/page/agent.js'] });
}

async function inPage(tab, cmd, log) {
  try { await injectAgent(tab.id); } catch (e) { return { error: `cannot act in this tab (${tab.url}): ${e.message || e}` }; }
  const now = await view(tab.id);
  if (now.paused) return { error: PAUSED };   // the owner paused while the page agent was being injected
  return (await api.tabs.sendMessage(tab.id, { type: 'aishell-cmd', cmd, log, view: now })) ?? { error: 'no answer from the page' };
}

async function evalInPage(tab, code) {
  const [r] = await api.scripting.executeScript({
    target: { tabId: tab.id },
    world: 'MAIN',
    args: [code],
    func: async (src) => {
      try { return { ok: true, value: JSON.parse(JSON.stringify((await (0, eval)(src)) ?? null)) }; } catch (e) { return { error: String(e) }; }
    },
  });
  return r?.result ?? { error: 'no result' };
}

async function listChats(tabId, offset) {
  await api.scripting.executeScript({ target: { tabId }, files: ['src/page/chatgpt-api.js'] });
  const [r] = await api.scripting.executeScript({ target: { tabId }, args: [offset, 100], func: (o, l) => globalThis.__aishellChatGPT.list(o, l) });
  const page = r?.result;
  if (!page?.ok) return { error: page?.error || 'no answer from ChatGPT' };
  const items = (page.value.items || []).map((c) => ({ id: c.id, title: c.title || '(untitled)', updated: c.update_time }));
  return { ok: true, value: { items, total: page.value.total ?? null } };
}

async function showLog(tabId, log) {
  try { await injectAgent(tabId); await api.tabs.sendMessage(tabId, { type: 'aishell-log', log, view: await view(tabId) }); return true; } catch { return false; /* restricted page */ }
}

/** Shows the owner's side (paused, unread, listening) anew in the step logs that are on screen. */
export async function refreshLogs() {
  await Promise.all([...logs].map(async ([tabId, log]) => {
    try { await api.tabs.sendMessage(tabId, { type: 'aishell-log', log, view: await view(tabId) }); } catch { /* no step log there */ }
  }));
}

/** Ends the element commands that are running in the pages. */
export async function stopPages() {
  await Promise.all([...logs.keys()].map((id) => api.tabs.sendMessage(id, { type: 'aishell-pause' }).catch(() => {})));
}

/** A page has loaded: the step log comes back while the owner may need it to answer. */
export async function pageLoaded(tabId) {
  if (!logs.has(tabId)) return;
  const v = await view(tabId);
  if (v.paused || v.listening || v.unread || v.draft) await showLog(tabId, logs.get(tabId));
}

export function forgetTab(tabId) { logs.delete(tabId); }

/** The owner writes to the agent that steers a tab. */
export async function ownerSays(tabId, text) {
  const taken = await say(tabId, text);
  if (taken) await showLog(tabId, note(tabId, text.trim(), true));
  return taken;
}

/** `listen` (spec §5.1): runs beside the port loop, so that other commands go on meanwhile. */
export async function listenCommand(cmd, portOpen) {
  const error = validate(cmd);
  if (error) return { error };
  try {
    const tab = await targetTab(cmd);
    await steered(tab.id, cmd.agent);
    const shown = await showLog(tab.id, note(tab.id, cmd.say || 'waits for you'));
    if (!shown && !(await isPaused())) return { error: `the owner cannot write in this tab (${tab.url}): open a web page first` };
    const r = await listen(cmd, tab.id, portOpen, refreshLogs);
    refreshLogs();
    return r.error ? { error: r.error } : { ok: true, value: r.value, mail: r.mail };
  } catch (e) {
    return { error: String(e.message || e) };
  }
}

/** Adds a line to a tab's step log and shows it there. */
export async function logInTab(tabId, text) {
  await showLog(tabId, note(tabId, text));
}

export async function execute(cmd) {
  const error = validate(cmd);
  if (error) return { error };
  if (await isPaused()) return { error: PAUSED };
  try {
    if (cmd.cmd === 'tabs') {
      const win = await ownerWindowId();
      const tabs = win === null ? [] : await api.tabs.query({ windowId: win });
      return { ok: true, tabs: tabs.map((t) => ({ id: t.id, url: t.url, title: t.title, active: t.active })) };
    }
    if (cmd.cmd === 'open') {
      const tab = await api.tabs.create(openProperties(cmd));
      await api.storage.session.set({ agentTab: tab.id });
      await steered(tab.id, cmd.agent);
      await waitLoaded(tab.id);
      await showLog(tab.id, note(tab.id, describe(cmd)));
      return { ok: true, tab: tab.id };
    }
    if (cmd.cmd === 'job') {
      const job = await jobState(cmd.job);
      return job ? { ok: true, value: job } : { error: `unknown job ${cmd.job}` };
    }
    if (cmd.cmd === 'ask') return await askCommand(cmd);
    if (cmd.cmd === 'talks') return { ok: true, value: await listTalks(cmd.offset ?? 0) };
    if (cmd.cmd === 'talk') return { ok: true, value: await talkText(cmd.talk) };
    if (cmd.cmd === 'reader') return { ok: true, value: await readPage(cmd.url) };
    const tab = await targetTab(cmd);
    await steered(tab.id, cmd.agent);
    const log = note(tab.id, describe(cmd));
    switch (cmd.cmd) {
      case 'navigate':
        await api.tabs.update(tab.id, { url: cmd.url });
        await sleep(100);
        await waitLoaded(tab.id);
        await showLog(tab.id, log);
        return { ok: true, url: (await api.tabs.get(tab.id)).url };
      case 'activate':
        await api.tabs.update(tab.id, { active: true });
        await api.windows.update(tab.windowId, { focused: true });
        return { ok: true };
      case 'back': case 'forward': case 'reload':
        await (cmd.cmd === 'back' ? api.tabs.goBack(tab.id) : cmd.cmd === 'forward' ? api.tabs.goForward(tab.id) : api.tabs.reload(tab.id));
        await sleep(100);
        await waitLoaded(tab.id);
        await showLog(tab.id, log);
        return { ok: true, url: (await api.tabs.get(tab.id)).url };
      case 'close':
        await api.tabs.remove(tab.id);
        return { ok: true };
      case 'screenshot':
        if (!tab.active) { await api.tabs.update(tab.id, { active: true }); await sleep(300); }
        return { ok: true, png: await api.tabs.captureVisibleTab(tab.windowId, { format: 'png' }) };
      case 'eval':
        await showLog(tab.id, log);
        return evalInPage(tab, cmd.code);
      case 'chats':
        if (providerFor(tab.url)?.id !== 'chatgpt') return { error: `chats needs a ChatGPT tab (${tab.url})` };
        await showLog(tab.id, log);
        return listChats(tab.id, cmd.offset ?? 0);
      case 'permanent':
        if (!providerFor(tab.url)) return { error: `not a ChatGPT or Claude chat: ${tab.url}` };
        await showLog(tab.id, log);
        return { ok: true, job: startPermanent(tab.id) };
      case 'export':
        if (!providerFor(tab.url)) return { error: `not a ChatGPT or Claude chat: ${tab.url}` };
        if (cmd.ids && providerFor(tab.url).id !== 'chatgpt') return { error: 'several chats are exported through a ChatGPT tab' };
        await showLog(tab.id, log);
        return { ok: true, job: startExport(tab, { format: cmd.format, dialect: cmd.dialect, visuals: cmd.visuals !== false, ids: cmd.ids }) };
      default:
        return inPage(tab, cmd, log);
    }
  } catch (e) {
    return { error: String(e.message || e) };
  }
}
