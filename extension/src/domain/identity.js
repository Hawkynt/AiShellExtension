// Who this browser is on the bridge (spec §3): product and browser name. Pure: the caller gathers the facts.

const BRANDS = [['Microsoft Edge', 'edge', 'Microsoft Edge'], ['Opera', 'opera', 'Opera'], ['Brave', 'brave', 'Brave'], ['Google Chrome', 'chrome', 'Google Chrome']];

/**
 * facts: { info?: runtime.getBrowserInfo() (Firefox), vivaldi?: tabs carry vivExtData (older Vivaldi only;
 *          current Vivaldi reports itself as Google Chrome and is renamed by the owner),
 *          brave?: navigator.brave exists, brands?: navigator.userAgentData.brands }
 */
export function productOf({ info, vivaldi, brave, brands = [] } = {}) {
  if (info?.name) return { id: info.name.toLowerCase().replace(/[^a-z0-9_-]/g, ''), label: `${info.name} ${info.version ?? ''}`.trim() };
  if (vivaldi) return { id: 'vivaldi', label: 'Vivaldi' }; // Vivaldi tells its own version nowhere an extension can read it
  if (brave) return { id: 'brave', label: 'Brave' };
  for (const [brand, id, label] of BRANDS) {
    const b = brands.find((x) => x.brand === brand);
    if (b) return { id, label: `${label} ${b.version}`.trim() };
  }
  const c = brands.find((x) => x.brand === 'Chromium');
  return { id: 'chromium', label: c ? `Chromium ${c.version}` : 'Chromium' };
}

export const validName = (name) => typeof name === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(name);

export const defaultName = (product, chosen) => (validName(chosen) ? chosen : product.id);

/**
 * The owner's window (spec §2): the last focused normal window. Popups such as the Ask AI window never
 * count, also where the browser reports one as last focused; then the remembered normal window does,
 * and if that one was closed, a normal window (the focused one first).
 */
export function ownerWindow({ lastFocused, remembered, normals }) {
  if (lastFocused?.type === 'normal') return lastFocused.id;
  if (normals.some((w) => w.id === remembered)) return remembered;
  return (normals.find((w) => w.focused) ?? normals[0])?.id ?? null;
}
