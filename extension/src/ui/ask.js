// The Ask AI window (spec §7): sends the request to the bridge, which runs the agent; shows its steps.
const api = globalThis.browser ?? globalThis.chrome;
const demo = !api?.runtime?.id;
const $ = (id) => document.getElementById(id);
let context = {};
let job = null;
let last = null; // the window's previous job: the next request continues its conversation (spec §7)

function add(kind, text) {
  const div = document.createElement('div');
  div.className = `msg ${kind}`;
  div.textContent = text;
  $('log').appendChild(div);
  $('log').scrollTop = $('log').scrollHeight;
}

async function state() {
  return demo ? { portEnabled: true, bridgePort: 8765, identity: { name: 'vivaldi', product: 'Vivaldi', instance: 'demo' } } : api.runtime.sendMessage({ type: 'state' });
}

async function bridge(path, body) {
  const { bridgePort, identity: id } = await state();
  const HEADERS = { 'X-AiShell': '1', 'Content-Type': 'application/json', 'X-AiShell-Browser': id.name, 'X-AiShell-Product': id.product, 'X-AiShell-Instance': id.instance };
  const r = await fetch(`http://127.0.0.1:${bridgePort}${path}`, body === undefined ? { headers: HEADERS } : { method: 'POST', headers: HEADERS, body: JSON.stringify(body) });
  return r.json();
}

async function refresh() {
  const s = await state();
  $('closed').hidden = s.portEnabled;
}

async function follow(id) {
  let seen = 0;
  for (;;) {
    let r;
    try { r = await bridge(`/ask/${id}?from=${seen}`); } catch { add('error', 'Lost the bridge.'); break; }
    for (const e of r.events) add(e.kind, e.text);
    seen += r.events.length;
    if (r.done) break;
    await new Promise((res) => setTimeout(res, 400));
  }
  job = null;
  $('stop').hidden = true;
  $('go').disabled = false;
}

async function init() {
  const tabId = Number(new URLSearchParams(location.search).get('tab'));
  if (demo) {
    context = { url: 'https://example.org/flights', title: 'Flights — Example' };
    add('user', 'Find the cheapest flight to Lisbon on this page and open it');
    add('tool', 'inspect');
    add('text', 'There are 14 results; the cheapest is TAP at €89 on Friday.');
    add('tool', 'click Select');
    add('text', 'I opened the TAP flight on Friday at €89. Nothing was booked.');
    add('done', 'finished');
  } else if (Number.isInteger(tabId) && tabId > 0) {
    try { const t = await api.tabs.get(tabId); context = { url: t.url, title: t.title }; } catch { /* tab gone */ }
  }
  $('context').textContent = context.url ? `Current tab: ${context.title || context.url}` : '';
  await refresh();
  $('open-port').onclick = async () => { await api.runtime.sendMessage({ type: 'setPort', on: true }); refresh(); };
  $('stop').onclick = () => job && bridge(`/ask/${job}/cancel`, {});
  $('prompt').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('form').requestSubmit(); } });
  $('form').onsubmit = async (e) => {
    e.preventDefault();
    if (demo || job) return;
    const prompt = $('prompt').value.trim();
    if (!prompt) return;
    add('user', prompt);
    $('prompt').value = '';
    try {
      const r = await bridge('/ask', last === null ? { prompt, context } : { prompt, context, after: last });
      if (r.error) { add('error', r.error); return; }
      job = r.job;
      last = r.job;
      $('go').disabled = true;
      $('stop').hidden = false;
      follow(job);
    } catch {
      add('error', 'The bridge is not running. Start it with: python3 aishell.py serve');
    }
  };
}

init();
