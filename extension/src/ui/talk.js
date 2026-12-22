// The talk window (spec §11): talks with online AIs and the reader, rendered as Markdown, saved with the
// export writers. Opened outside the extension (no runtime id) it shows demo data, used for the screenshots.
import { SERVICES, readerTarget } from '../domain/services.js';
import { talkModel } from '../domain/talks.js';
import { renderMarkdown } from '../domain/markdown.js';
import { DIALECTS } from '../domain/dialects.js';
import { exportName, toText } from '../domain/export.js';
import { storedZip } from '../domain/zip.js';

const api = globalThis.browser ?? globalThis.chrome;
const demo = !api?.runtime?.id;
const $ = (id) => document.getElementById(id);
const FORMATS = { markdown: 'Markdown', html: 'HTML', pdf: 'PDF', docx: 'Word', pptx: 'PowerPoint', xlsx: 'Excel', png: 'PNG', text: 'Text' };
const MARKER = /\[visual: ([^\]\n]+)\]/g;

let currentId = null;
let current = null;

if (demo) document.body.classList.add('demo');

const DEMO_TALK = {
  id: 'demo1', service: 'bing', title: 'Which planets are largest?', url: 'https://www.bing.com/copilotsearch?q=Which+planets+are+largest%3F',
  updated: Date.UTC(2026, 11, 22, 9, 30), visuals: 0,
  turns: [
    { role: 'user', text: 'Which planets are largest?' },
    { role: 'assistant', text: 'The three largest planets by diameter:\n\n| Planet | Diameter |\n| --- | --- |\n| Jupiter | 139,820 km |\n| Saturn | 116,460 km |\n| Uranus | 50,724 km |\n\n**Jupiter** is about 11 times as wide as Earth.' },
    { role: 'user', text: 'And how much heavier is Jupiter than Earth?' },
    { role: 'assistant', text: 'Jupiter has about **318 Earth masses** — more than twice the mass of all other planets together.' },
  ],
};
const DEMO_READ = {
  id: 'demo3', service: 'jina', title: 'https://example.org/', url: 'https://example.org/',
  updated: Date.UTC(2026, 11, 21, 17, 0), visuals: 0,
  turns: [
    { role: 'user', text: 'https://example.org/' },
    { role: 'assistant', text: '# Example Domain\n\nThis domain is for use in documentation examples without needing permission.' },
  ],
};
const DEMO_LIST = [
  { id: 'demo1', service: 'bing', title: DEMO_TALK.title, turns: 4, updated: DEMO_TALK.updated },
  { id: 'demo2', service: 'gemini', title: 'Summarize this release note', turns: 2, updated: Date.UTC(2026, 11, 22, 8, 10) },
  { id: 'demo3', service: 'jina', title: 'https://example.org/', turns: 2, updated: Date.UTC(2026, 11, 21, 17, 0) },
  { id: 'demo4', service: 'chatgpt', title: 'Regex for ISO dates', turns: 6, updated: Date.UTC(2026, 11, 21, 12, 45) },
];

function send(msg) {
  if (!demo) return api.runtime.sendMessage(msg);
  if (msg.type === 'talkList') return Promise.resolve({ items: DEMO_LIST, total: DEMO_LIST.length });
  if (msg.type === 'talkGet') return Promise.resolve({ talk: { demo1: DEMO_TALK, demo3: DEMO_READ }[msg.id] ?? null, asking: false });
  return Promise.resolve({ ok: true });
}

const nameOf = (id) => SERVICES[id]?.name ?? id;
const when = (t) => new Date(t).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });

function status(text, kind = '') {
  $('status').textContent = text;
  $('status').className = kind;
}

function renderTurn(talk, turn) {
  const pics = new Map((turn.visuals || []).map((v) => [v.name, v.b64]));
  const md = turn.text.replace(MARKER, (all, name) => (pics.has(name) ? `![${name}](data:image/png;base64,${pics.get(name)})` : all));
  const div = document.createElement('div');
  div.className = `turn ${turn.role === 'user' ? 'you' : 'ai'}`;
  const who = document.createElement('div');
  who.className = 'who';
  who.textContent = turn.role === 'user' ? 'You' : nameOf(turn.service ?? talk.service);
  const body = document.createElement('div');
  body.className = 'md';
  body.innerHTML = renderMarkdown(md); // the renderer escapes text and allows only safe URLs
  div.append(who, body);
  return div;
}

function render(talk, asking) {
  current = talk;
  $('turns').replaceChildren();
  $('title').textContent = talk ? (talk.title || 'New talk') : 'New talk';
  $('meta').textContent = talk ? `${nameOf(talk.service)} · ${when(talk.updated)}` : `with ${nameOf($('service').value)}`;
  for (const b of ['show', 'save', 'delete']) $(b).disabled = !talk;
  $('show').hidden = !talk || !!SERVICES[talk.service]?.reader;
  const reader = (talk ? SERVICES[talk.service] : SERVICES[$('service').value])?.reader;
  $('prompt').placeholder = reader ? (talk ? 'A question about this page, another address, or Enter to read it again' : 'A web page address (https://…)') : 'Ask something…';
  $('about').hidden = !(reader && talk);
  if (reader && !talk && !$('prompt').value && fromUrl) $('prompt').value = fromUrl;
  if (!reader && fromUrl && $('prompt').value === fromUrl) $('prompt').value = '';
  for (const t of talk?.turns || []) $('turns').append(renderTurn(talk, t));
  if (asking) status(`${nameOf(talk.service)} is answering…`, 'busy');
  else if (talk?.error) status(talk.error, 'error');
  else status('');
  $('go').disabled = !!asking;
  $('turns').scrollTop = $('turns').scrollHeight;
}

async function refreshList() {
  const { items = [] } = (await send({ type: 'talkList', offset: 0 })) || {};
  $('talks').replaceChildren(...items.map((t) => {
    const a = document.createElement('button');
    a.className = `entry${t.id === currentId ? ' current' : ''}`;
    a.innerHTML = '<span class="t"></span><span class="hint"></span>';
    a.querySelector('.t').textContent = t.title || '(empty)';
    a.querySelector('.hint').textContent = `${nameOf(t.service)} · ${t.turns} turns · ${when(t.updated)}`;
    a.onclick = () => open(t.id);
    return a;
  }));
}

async function open(id) {
  currentId = id;
  const r = id ? await send({ type: 'talkGet', id }) : null;
  render(r?.talk || null, r?.asking);
  refreshList();
}

async function ask(prompt) {
  const about = current && SERVICES[current.service]?.reader && !readerTarget(prompt, current.url);
  const msg = about ? { type: 'talkAskAbout', talk: currentId, service: $('about').value, prompt }
    : currentId ? { type: 'talkAsk', talk: currentId, prompt } : { type: 'talkAsk', service: $('service').value, prompt };
  status(`Sending to ${nameOf(about ? $('about').value : current?.service ?? $('service').value)}…`, 'busy');
  const r = await send(msg);
  if (r?.error) { status(r.error, 'error'); return false; }
  if (r?.talk) await open(r.talk);
  return true;
}

async function save() {
  const { build, save: saveFile, askPdfPermission, pdfAllowed } = await import('./exporter.js');
  const format = $('format').value;
  if (format === 'pdf' && !(await pdfAllowed()) && !(await askPdfPermission())) { status('PDF needs the permission it asked for.', 'error'); return; }
  const model = talkModel(current);
  status('Saving…', 'busy');
  try {
    if (format === 'text') { await saveFile(exportName(model, 'txt'), new TextEncoder().encode(toText(model)), 'text/plain'); status('Saved to the download folder.'); return; }
    const win = await api.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null);
    const [nearTab] = await api.tabs.query(win ? { windowId: win.id, active: true } : { active: true, lastFocusedWindow: true });
    const entries = await build(model, format, { nearTab, dialect: $('dialect').value, report: (t) => status(t, 'busy') });
    if (entries.length === 1) await saveFile(entries[0].name, entries[0].bytes, 'application/octet-stream');
    else if (entries.length) await saveFile(exportName(model, 'zip'), storedZip(entries), 'application/zip');
    status(entries.length ? 'Saved to the download folder.' : 'Saved by the browser.');
  } catch (e) { status(`Could not save: ${e.message || e}`, 'error'); }
}

function setup() {
  for (const [id, s] of Object.entries(SERVICES)) {
    $('service').add(new Option(s.name, id));
    if (!s.reader) $('about').add(new Option(`Ask ${s.name}`, id));
  }
  for (const [id, label] of Object.entries(FORMATS)) $('format').add(new Option(label, id));
  for (const [id, d] of Object.entries(DIALECTS)) $('dialect').add(new Option(d.label, id));
  const syncDialect = () => { $('dialect').hidden = $('format').value !== 'markdown'; };
  $('format').onchange = syncDialect;
  syncDialect();
  $('service').onchange = () => { if (!currentId) render(null); };
  $('new').onclick = () => { open(null); $('prompt').focus(); };
  $('show').onclick = async () => { const r = await send({ type: 'talkShowTab', id: currentId }); if (r?.error) status(r.error, 'error'); };
  $('delete').onclick = async () => {
    if (!current || !confirm(`Delete the talk "${current.title}"? The service keeps what it keeps.`)) return;
    await send({ type: 'talkDelete', id: currentId });
    open(null);
  };
  $('save').onclick = save;
  $('form').onsubmit = async (e) => {
    e.preventDefault();
    const prompt = $('prompt').value.trim();
    const reader = SERVICES[current?.service ?? $('service').value]?.reader;
    if ((!prompt && !(reader && current)) || $('go').disabled) return;
    $('go').disabled = true;
    if (await ask(prompt)) $('prompt').value = ''; else $('go').disabled = false;
  };
  $('prompt').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('form').requestSubmit(); } };
  if (!demo) {
    api.runtime.onMessage.addListener((msg) => {
      if (msg?.type !== 'talkChanged') return;
      refreshList();
      if (msg.id === currentId) open(currentId);
    });
  }
}

const params = new URLSearchParams(location.search);
const fromUrl = /^https?:/.test(params.get('from') || '') ? params.get('from') : '';
setup();
if (demo) open(params.get('talk') || 'demo1');
else if (params.get('read')) { $('service').value = 'jina'; open(null).then(() => ask(params.get('read'))); }
else open(params.get('talk'));
