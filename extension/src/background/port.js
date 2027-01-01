// The port (spec §3): while it is switched on, long-poll the bridge and run what it sends.
import { api, settings, sleep, bridgeHeaders } from './platform.js';
import { execute } from './executor.js';
import { withDeadline } from '../domain/commands.js';

let running = false;
let current = null;


export async function setBadge(state) {
  const look = { on: ['ON', '#2E7D32'], waiting: ['…', '#E8833A'], conflict: ['!', '#C62828'], off: ['', '#000000'] }[state];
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
        const open = (await settings()).portEnabled;
        let result;
        try { result = open ? await withDeadline(execute(cmd), cmd) : { error: 'port closed' }; } catch (e) { result = { error: String(e) }; }
        await fetch(`${base}/result`, { method: 'POST', headers: HEADERS, body: JSON.stringify({ id: cmd.id, result }) });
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
