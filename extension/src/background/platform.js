// Browser API access and the extension's own settings. Firefox offers `browser`, Chromium `chrome`; both
// return promises in Manifest V3.
export const api = globalThis.browser ?? globalThis.chrome;

import { productOf, defaultName, ownerWindow } from '../domain/identity.js';

export const DEFAULTS = { portEnabled: false, bridgePort: 8765, browserName: '' };

export async function settings() {
  return { ...DEFAULTS, ...(await api.storage.local.get(Object.keys(DEFAULTS))) };
}

let product = null;
let instance = null;

/** The instance id, made once (spec §3), also when several callers need the first one at the same time. */
async function instanceOf() {
  const { instanceId } = await api.storage.local.get('instanceId');
  if (instanceId) return instanceId;
  const made = crypto.randomUUID();
  await api.storage.local.set({ instanceId: made });
  return made;
}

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
  instance ??= instanceOf().catch((e) => { instance = null; throw e; });
  return { name: defaultName(product, s.browserName), product: product.label, productId: product.id, instance: await instance };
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

/** The owner's window (spec §2): the Ask window and other popups never count. */
export async function ownerWindowId() {
  let lastFocused;
  try { lastFocused = await api.windows.getLastFocused({ windowTypes: ['normal'] }); } catch { lastFocused = null; }
  const { ownerWindow: remembered = null } = await api.storage.session.get('ownerWindow');
  const normals = await api.windows.getAll({ windowTypes: ['normal'] });
  return ownerWindow({ lastFocused, remembered, normals: normals.filter((w) => w.type === 'normal') });
}

/** The active tab of the owner's window. */
export async function activeTab() {
  const win = await ownerWindowId();
  const [tab] = win === null ? [] : await api.tabs.query({ active: true, windowId: win });
  return tab || null;
}
