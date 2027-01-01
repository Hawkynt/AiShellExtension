// Background entry: wires the port, the popup's menu actions and the keep-alive alarm.
import { api, settings, identity } from './platform.js';
import { validName } from '../domain/identity.js';
import { ensureLoop, stopLoop, setBadge } from './port.js';
import { stopPages, refreshLogs, ownerSays, pageLoaded, forgetTab } from './executor.js';
import { isPaused, setPaused, setDraft, tabClosed } from './owner.js';
import { makePermanent } from './handoff.js';
import { jobActions } from './jobs.js';
import { listTalks, getTalk, startAsk, startAskAbout, deleteTalk, showTab, isAsking, closeIdleTabs } from './talks.js';

async function report(tabId, error) {
  try {
    await api.scripting.executeScript({ target: { tabId }, args: [`AI Shell: ${error}`], func: (m) => alert(m) });
  } catch { /* restricted page */ }
}

const talkActions = { // the talk window (spec §11)
  talkList: ({ offset }) => listTalks(offset ?? 0),
  talkGet: async ({ id }) => ({ talk: await getTalk(id), asking: isAsking(id) }),
  talkAsk: ({ service, talk, prompt }) => startAsk({ service, talk, prompt }).catch((e) => ({ error: e.message || String(e) })),
  talkAskAbout: ({ talk, service, prompt }) => startAskAbout({ talk, service, prompt }).catch((e) => ({ error: e.message || String(e) })),
  talkDelete: ({ id }) => deleteTalk(id),
  talkShowTab: ({ id }) => showTab(id),
};

const ownerActions = { // the step log and the popup (spec §5.1)
  async ownerPause({ on }) {
    await setPaused(on);
    if (on) await stopPages();
    const { bridgeState = 'off' } = await api.storage.session.get('bridgeState');
    await setBadge(bridgeState);
    await refreshLogs();
    return { ok: true };
  },
  ownerSay: async ({ text }, sender) => ({ ok: !!sender.tab && await ownerSays(sender.tab.id, text) }),
  async ownerDraft({ text }, sender) { if (sender.tab) setDraft(sender.tab.id, text); return { ok: true }; },
};

const actions = {
  ...jobActions,
  ...talkActions,
  ...ownerActions,
  async state() {
    const s = await settings();
    const { bridgeState = 'off' } = await api.storage.session.get('bridgeState');
    return { ...s, paused: await isPaused(), bridgeState: s.portEnabled ? bridgeState : 'off', identity: await identity() };
  },
  async setBrowserName({ name }) {
    const n = String(name ?? '').trim();
    if (n && !validName(n)) return { error: 'letters, digits, - and _ only, at most 32' };
    await api.storage.local.set({ browserName: n });
    stopLoop();
    setTimeout(ensureLoop, 100);
    return { ok: true };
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
    const keepAlive = setInterval(() => api.runtime.getPlatformInfo(), 20000); // a replay outlasts the idle timeout
    try {
      const r = await makePermanent(tabId);
      if (r.notice) await report(tabId, r.notice);
      return r;
    } catch (e) { await report(tabId, e.message); return { error: e.message }; } finally { clearInterval(keepAlive); }
  },
};

api.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const fn = msg && sender.id === api.runtime.id && Object.hasOwn(actions, msg.type) ? actions[msg.type] : null;
  if (!fn) return false;
  fn(msg, sender).then(sendResponse, (e) => sendResponse({ error: String(e) }));
  return true;
});

api.windows.onFocusChanged.addListener(async (id) => { // remembers the owner's window (spec §2)
  if (id === api.windows.WINDOW_ID_NONE) return;
  try { if ((await api.windows.get(id)).type === 'normal') await api.storage.session.set({ ownerWindow: id }); } catch { /* closed */ }
});

api.tabs.onUpdated.addListener((id, info) => { if (info.status === 'complete') pageLoaded(id).catch(() => {}); });
api.tabs.onRemoved.addListener((id) => { forgetTab(id); tabClosed(id).catch(() => {}); });

api.alarms.create('aishell-keepalive', { periodInMinutes: 0.5 });
api.alarms.onAlarm.addListener((a) => { if (a.name === 'aishell-keepalive') { ensureLoop(); closeIdleTabs().catch(() => {}); } });
api.runtime.onStartup.addListener(ensureLoop);
api.runtime.onInstalled.addListener(ensureLoop);
ensureLoop();
