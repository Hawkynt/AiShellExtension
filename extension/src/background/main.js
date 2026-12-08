// Background entry: wires the port, the popup's menu actions and the keep-alive alarm.
import { api, settings } from './platform.js';
import { ensureLoop, stopLoop, setBadge } from './port.js';
import { makePermanent, saveMarkdown, history, hasHistory, forgetHistory, dropPending } from './handoff.js';

async function report(tabId, error) {
  try {
    await api.scripting.executeScript({ target: { tabId }, args: [`AI Shell: ${error}`], func: (m) => alert(m) });
  } catch { /* restricted page */ }
}

const actions = {
  async state() {
    const s = await settings();
    const { bridgeState = 'off' } = await api.storage.session.get('bridgeState');
    return { ...s, bridgeState: s.portEnabled ? bridgeState : 'off' };
  },
  async setPort({ on }) {
    await api.storage.local.set({ portEnabled: !!on });
    if (on) { await setBadge('waiting'); ensureLoop(); } else { stopLoop(); await setBadge('off'); }
    return { ok: true };
  },
  async setBridgePort({ port }) {
    const n = Number(port);
    if (!Number.isInteger(n) || n < 1 || n > 65535) return { error: 'invalid port' };
    await api.storage.local.set({ bridgePort: n });
    stopLoop();
    setTimeout(ensureLoop, 100);
    return { ok: true };
  },
  async makePermanent({ tabId }) {
    const keepAlive = setInterval(() => api.runtime.getPlatformInfo(), 20000); // a handoff can outlast the idle timeout
    try {
      const r = await makePermanent(tabId);
      if (r.notice) await report(tabId, r.notice);
      return r;
    } catch (e) { await report(tabId, e.message); return { error: e.message }; } finally { clearInterval(keepAlive); }
  },
  history: ({ url }, sender) => history(url, sender.tab?.id),
  hasHistory: ({ url }) => hasHistory(url),
  async forgetHistory({ tabId }) {
    const tab = await api.tabs.get(tabId);
    const r = await forgetHistory(tab.url);
    if (r.ok) await api.tabs.reload(tabId);
    return r;
  },
  async saveMarkdown({ tabId }) {
    try {
      const r = await saveMarkdown(tabId);
      if (r.notice) await report(tabId, r.notice.replace('Copied the text only; images and files', 'Saved what the screen shows; the original text'));
      return r;
    } catch (e) { await report(tabId, e.message); return { error: e.message }; }
  },
};

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fn = msg && sender.id === api.runtime.id && Object.hasOwn(actions, msg.type) ? actions[msg.type] : null;
  if (!fn) return false;
  fn(msg, sender).then(sendResponse, (e) => sendResponse({ error: String(e) }));
  return true;
});

api.tabs.onRemoved.addListener((tabId) => { dropPending(tabId); });
api.alarms.create('aishell-keepalive', { periodInMinutes: 0.5 });
api.alarms.onAlarm.addListener((a) => { if (a.name === 'aishell-keepalive') ensureLoop(); });
api.runtime.onStartup.addListener(ensureLoop);
api.runtime.onInstalled.addListener(ensureLoop);
ensureLoop();
