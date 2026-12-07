// Browser API access and the extension's own settings. Firefox offers `browser`, Chromium `chrome`; both
// return promises in Manifest V3.
export const api = globalThis.browser ?? globalThis.chrome;

export const DEFAULTS = { portEnabled: false, bridgePort: 8765 };

export async function settings() {
  return { ...DEFAULTS, ...(await api.storage.local.get(Object.keys(DEFAULTS))) };
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function waitLoaded(tabId, timeout = 60000) {
  return new Promise((resolve) => {
    const done = () => { api.tabs.onUpdated.removeListener(fn); clearTimeout(timer); resolve(); };
    const fn = (id, info) => { if (id === tabId && info.status === 'complete') done(); };
    const timer = setTimeout(done, timeout);
    api.tabs.onUpdated.addListener(fn);
    api.tabs.get(tabId).then((t) => { if (t.status === 'complete' && t.url !== 'about:blank') done(); }, done);
  });
}

/** The active tab of the last focused normal window: the Ask window itself never counts. */
export async function activeTab() {
  let win;
  try { win = await api.windows.getLastFocused({ windowTypes: ['normal'] }); } catch { win = null; }
  const [tab] = await api.tabs.query(win ? { active: true, windowId: win.id } : { active: true, windowType: 'normal' });
  return tab || null;
}
