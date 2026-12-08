// Runs one validated command (spec §5) against the target tab. Tab-level commands use the tabs API; page
// commands go to the page agent (src/page/agent.js), injected on demand.
import { api, sleep, waitLoaded, activeTab } from './platform.js';
import { validate, describe } from '../domain/commands.js';
import { restoredStatus } from './handoff.js';

const logs = new Map(); // tabId -> [{ t, text }]

function note(tabId, text) {
  const log = logs.get(tabId) || [];
  log.push({ t: new Date().toLocaleTimeString(), text });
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
  await api.scripting.executeScript({ target: { tabId }, files: ['src/page/agent.js'] });
}

async function inPage(tab, cmd, log) {
  try { await injectAgent(tab.id); } catch (e) { return { error: `cannot act in this tab (${tab.url}): ${e.message || e}` }; }
  return (await api.tabs.sendMessage(tab.id, { type: 'aishell-cmd', cmd, log })) ?? { error: 'no answer from the page' };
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

async function showLog(tabId, log) {
  try { await injectAgent(tabId); await api.tabs.sendMessage(tabId, { type: 'aishell-log', log }); } catch { /* restricted page */ }
}

export async function execute(cmd) {
  const error = validate(cmd);
  if (error) return { error };
  try {
    if (cmd.cmd === 'tabs') {
      const win = await api.windows.getLastFocused({ windowTypes: ['normal'] });
      const tabs = await api.tabs.query({ windowId: win.id });
      return { ok: true, tabs: tabs.map((t) => ({ id: t.id, url: t.url, title: t.title, active: t.active })) };
    }
    if (cmd.cmd === 'open') {
      const tab = await api.tabs.create({ url: cmd.url, active: true });
      await api.storage.session.set({ agentTab: tab.id });
      await waitLoaded(tab.id);
      await showLog(tab.id, note(tab.id, describe(cmd)));
      return { ok: true, tab: tab.id };
    }
    const tab = await targetTab(cmd);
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
      case 'restored':
        return { ok: true, value: await restoredStatus(tab) };
      case 'eval':
        await showLog(tab.id, log);
        return evalInPage(tab, cmd.code);
      default:
        return inPage(tab, cmd, log);
    }
  } catch (e) {
    return { error: String(e.message || e) };
  }
}
