// Browser API access and the extension's own settings. Firefox offers `browser`, Chromium `chrome`; both
// return promises in Manifest V3.
export const api = globalThis.browser ?? globalThis.chrome;

import { productOf, defaultName } from '../domain/identity.js';

export const DEFAULTS = { portEnabled: false, bridgePort: 8765, browserName: '' };

export async function settings() {
  return { ...DEFAULTS, ...(await api.storage.local.get(Object.keys(DEFAULTS))) };
}

let product = null;

/** This browser on the bridge (spec §3): { name, product, instance }. */
export async function identity() {
  if (!product) {
    const facts = {
      info: await api.runtime.getBrowserInfo?.().catch(() => null),
      brands: globalThis.navigator?.userAgentData?.brands,
      brave: !!globalThis.navigator?.brave,
      vivaldi: (await api.tabs.query({}).catch(() => [])).some((t) => 'vivExtData' in t),
    };
    product = productOf(facts);
  }
  const s = await settings();
  let { instanceId } = await api.storage.local.get('instanceId');
  if (!instanceId) {
    instanceId = crypto.randomUUID();
    await api.storage.local.set({ instanceId });
  }
  return { name: defaultName(product, s.browserName), product: product.label, productId: product.id, instance: instanceId };
}

export async function bridgeHeaders() {
  const id = await identity();
  return { 'X-AiShell': '1', 'Content-Type': 'application/json', 'X-AiShell-Browser': id.name, 'X-AiShell-Product': id.product, 'X-AiShell-Instance': id.instance };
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
