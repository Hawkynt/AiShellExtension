// Export orchestration (spec §8.1). Runs in the export window, an extension page: it can reach the chat tab,
// draw on canvases, capture tabs, build files and download them without the background's lifetime limits.
import { providerFor } from '../domain/providers.js';
import { conversationIdFromUrl, conversationMeta, planHandoff, markMissing } from '../domain/chatgpt.js';
import { normalizeTurns } from '../domain/transcript.js';
import { placeVisuals, toMarkdownDoc, toHtmlDoc, toText, toTavern, toOoba, toOfficialJson, exportName, STYLE, FORMATS } from '../domain/export.js';

export { FORMATS };
import { DIALECTS, SLIDES, applyDialect } from '../domain/dialects.js';
import { toDocx, toPptx, toXlsx } from '../domain/office.js';
import { storedZip, fromBase64, toBase64 } from '../domain/zip.js';

const api = globalThis.browser ?? globalThis.chrome;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const enc = new TextEncoder();
const PART_HEIGHT = 16000;


async function inTab(tabId, func, ...args) {
  const [r] = await api.scripting.executeScript({ target: { tabId }, func, args });
  return r?.result;
}
const inject = (tabId, file) => api.scripting.executeScript({ target: { tabId }, files: [file] });

function waitLoaded(tabId, timeout = 60000) {
  return new Promise((resolve) => {
    const done = () => { api.tabs.onUpdated.removeListener(fn); clearTimeout(timer); resolve(); };
    const fn = (id, info) => { if (id === tabId && info.status === 'complete') done(); };
    const timer = setTimeout(done, timeout);
    api.tabs.onUpdated.addListener(fn);
    api.tabs.get(tabId).then((t) => { if (t.status === 'complete') done(); }, done);
  });
}

async function blobToB64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const dataUrlB64 = (url) => url.slice(url.indexOf(',') + 1);

// ---------------------------------------------------------------------------------------------------
// Reading a chat

async function chatgptApi(tabId) {
  await inject(tabId, 'src/page/chatgpt-api.js');
  return {
    conversation: async (id) => { const r = await inTab(tabId, (cid) => globalThis.__aishellChatGPT.conversation(cid), id); if (!r?.ok) throw new Error(r?.error || 'no answer'); return r.value; },
    list: async (offset, limit) => { const r = await inTab(tabId, (o, l) => globalThis.__aishellChatGPT.list(o, l), offset, limit); if (!r?.ok) throw new Error(r?.error || 'no answer'); return r.value; },
    download: (asset, cid) => inTab(tabId, (a, c) => globalThis.__aishellChatGPT.download(a, c), asset, cid),
  };
}

async function screenTurns(tab, provider) {
  await inject(tab.id, 'src/page/extract.js');
  const found = await inTab(tab.id, (sel) => globalThis.__aishellExtract(sel), provider.selectors);
  const turns = normalizeTurns(found?.turns).map((t) => ({ ...t, ids: [] }));
  if (!turns.length) throw new Error('No messages found in this chat.');
  return turns;
}

/** Turns and files of a conversation's data; files only when wanted. */
async function fromData(chat, conv, cid, wantFiles, report) {
  const plan = planHandoff(conv);
  const files = [];
  const missing = [];
  for (const [i, asset] of (wantFiles ? plan.assets : []).entries()) {
    report?.(`Downloading files ${i + 1}/${plan.assets.length}…`);
    const r = await chat.download(asset, cid);
    if (r?.ok) files.push({ name: asset.name, image: asset.image, type: r.type, b64: r.b64 });
    else missing.push(asset.name);
  }
  return { turns: markMissing(plan.turns, missing), files, missing };
}

// Cuts a rectangle (CSS pixels of the viewport) out of a screenshot of the tab.
async function cutOut(tab, rect) {
  const shot = await api.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
  const bmp = await createImageBitmap(await (await fetch(shot)).blob());
  const scale = bmp.width / rect.vw;
  const sx = Math.max(0, Math.round(rect.x * scale));
  const sy = Math.max(0, Math.round(rect.y * scale));
  const w = Math.min(bmp.width - sx, Math.round(rect.w * scale));
  const h = Math.min(bmp.height - sy, Math.round(rect.h * scale));
  if (w < 4 || h < 4) return null;
  const c = new OffscreenCanvas(w, h);
  c.getContext('2d').drawImage(bmp, sx, sy, w, h, 0, 0, w, h);
  return blobToB64(await c.convertToBlob({ type: 'image/png' }));
}

/** Rendered visuals of the chat tab: [{ name, ids, order, before, b64 }], and how many could not be taken. */
export async function collectVisuals(tab, provider, { shots = true, report } = {}) {
  await inject(tab.id, 'src/page/visuals.js');
  report?.('Collecting diagrams and charts (scrolling through the chat)…');
  const r = await inTab(tab.id, (sel, opts) => globalThis.__aishellVisuals.collect(sel, opts), provider.selectors.answer, { skipDataImages: provider.id === 'chatgpt' });
  const items = r?.items || [];
  const out = [];
  let missing = 0;
  let shotTab = shots ? tab : null;
  if (shotTab && items.some((x) => !x.png)) {
    await api.tabs.update(tab.id, { active: true });
    await api.windows.update(tab.windowId, { focused: true }).catch(() => {});
    await sleep(400);
  }
  for (const [i, item] of items.entries()) {
    let b64 = item.png ? dataUrlB64(item.png) : null;
    if (!b64 && shotTab) {
      report?.(`Capturing visual ${i + 1}/${items.length} from the screen…`);
      try {
        const rect = await inTab(tab.id, (sel, key) => globalThis.__aishellVisuals.focus(sel, key), provider.selectors.answer, item.key);
        if (rect) { b64 = await cutOut(tab, rect); await sleep(550); } // captureVisibleTab allows two calls a second
      } catch { b64 = null; }
    }
    if (!b64) { missing++; continue; }
    out.push({ name: `visual-${out.length + 1}.png`, ids: item.ids, order: item.order, before: item.before, width: item.width, b64, svg: item.svg || null });
  }
  return { visuals: out, missing };
}

/**
 * The chat of a tab as an export model (spec §8.1):
 * { provider, title, url, model, exported, turns, files, conversation (ChatGPT data or null), notes }
 */
export async function readChat(tab, { files = true, visuals = true, report } = {}) {
  const provider = providerFor(tab.url);
  if (!provider) throw new Error('This tab is not a ChatGPT or Claude chat.');
  const notes = [];
  let turns;
  let list = [];
  let conversation = null;
  let meta = { title: tab.title || '', model: '' };
  const cid = provider.id === 'chatgpt' ? conversationIdFromUrl(tab.url) : null;
  if (cid) {
    try {
      report?.('Reading the conversation…');
      const chat = await chatgptApi(tab.id);
      conversation = await chat.conversation(cid);
      meta = conversationMeta(conversation);
      const d = await fromData(chat, conversation, cid, files, report);
      turns = d.turns;
      list = d.files;
      if (d.missing.length) notes.push(`Files that could not be downloaded: ${d.missing.join(', ')}.`);
    } catch (e) {
      notes.push(`ChatGPT's conversation data could not be read (${e.message || e}); exported what the screen shows.`);
    }
  }
  if (!turns) turns = await screenTurns(tab, provider);
  if (visuals && files) {
    const v = await collectVisuals(tab, provider, { report });
    turns = placeVisuals(turns, v.visuals);
    list = list.concat(v.visuals.map((x) => ({ name: x.name, image: true, type: 'image/png', width: x.width, b64: x.b64, svg: x.svg })));
    if (v.missing) notes.push(`${v.missing} visual(s) could not be captured.`);
  }
  return { provider, title: meta.title || tab.title || '', url: tab.url.split('?')[0], model: meta.model, exported: new Date(), turns, files: list, conversation, notes };
}

// ---------------------------------------------------------------------------------------------------
// PNG: the HTML document shown in an extension tab, captured while scrolling

// The render tab (ui/render.html) fetches its document and is scrolled through runtime messages, because
// extension pages take no injected scripts.
const documents = new Map();
api?.runtime?.onMessage?.addListener((msg, sender, sendResponse) => {
  if (msg?.type !== 'renderDocument' || sender.id !== api.runtime.id || !documents.has(msg.key)) return false;
  sendResponse({ html: documents.get(msg.key) });
  return false;
});
const toRender = (key, y) => api.runtime.sendMessage({ type: 'renderScroll', key, y });

// Shows an export document in an extension tab next to the chat and runs fn(tab, state) on it.
async function withRenderTab(html, nearTab, fn) {
  const key = `render-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  documents.set(key, html);
  const tab = await api.tabs.create({ url: api.runtime.getURL(`src/ui/render.html?key=${key}`), windowId: nearTab.windowId, index: nearTab.index + 1, active: true });
  try {
    await waitLoaded(tab.id);
    let state = null;
    for (let i = 0; i < 100 && !state?.ready; i++) { await sleep(200); state = await toRender(key, 0).catch(() => null); }
    if (!state?.ready) throw new Error('the page for the export did not load');
    return await fn(tab, state, (y) => toRender(key, y));
  } finally {
    documents.delete(key);
    await api.tabs.remove(tab.id).catch(() => {});
    await api.tabs.update(nearTab.id, { active: true }).catch(() => {});
  }
}

const renderPng = (html, nearTab, report) => withRenderTab(html, nearTab, async (tab, state, scroll) => {
  const shots = [];
  for (let y = 0; ; y += state.view) {
    const at = (await scroll(y)).at;
    await sleep(600); // captureVisibleTab allows two calls a second
    report?.(`Capturing the page ${Math.min(100, Math.round(((at + state.view) / state.total) * 100))}%…`);
    shots.push({ at, bmp: await createImageBitmap(await (await fetch(await api.tabs.captureVisibleTab(tab.windowId, { format: 'png' }))).blob()) });
    if (at + state.view >= state.total) break;
  }
  const scale = shots[0].bmp.width / state.width;
  const fullH = Math.round(state.total * scale);
  const parts = [];
  for (let top = 0; top < fullH; top += PART_HEIGHT) {
    const h = Math.min(PART_HEIGHT, fullH - top);
    const c = new OffscreenCanvas(shots[0].bmp.width, h);
    const g = c.getContext('2d');
    for (const s of shots) {
      const y = Math.round(s.at * scale) - top;
      if (y + s.bmp.height > 0 && y < h) g.drawImage(s.bmp, 0, y);
    }
    parts.push(new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer()));
  }
  return parts;
});

const IS_FIREFOX = typeof globalThis.browser !== 'undefined' && !!api.runtime.getBrowserInfo;
// A4 with 12 mm margins, in inches
const PAGE = { paperWidth: 8.27, paperHeight: 11.69, marginTop: 0.47, marginBottom: 0.47, marginLeft: 0.47, marginRight: 0.47 };

/** Asks for the permission PDF export needs in Chromium; call it straight from the click. */
export function askPdfPermission() {
  if (IS_FIREFOX || !api.permissions?.request) return Promise.resolve(true);
  return api.permissions.request({ permissions: ['debugger'] });
}

// The document printed to PDF: bytes in Chromium; in Firefox the browser saves it itself (null).
const renderPdf = (html, nearTab, report) => withRenderTab(html, nearTab, async (tab) => {
  report?.('Printing to PDF…');
  if (IS_FIREFOX) {
    // saveAsPDF prints the active tab of the focused window: that must be the render tab, not this window
    await api.windows.update(tab.windowId, { focused: true });
    await sleep(300);
    const status = await api.tabs.saveAsPDF({ paperWidth: PAGE.paperWidth, paperHeight: PAGE.paperHeight, marginTop: PAGE.marginTop, marginBottom: PAGE.marginBottom,
      marginLeft: PAGE.marginLeft, marginRight: PAGE.marginRight, showBackgroundColors: true, showBackgroundImages: true, shrinkToFit: true,
      headerLeft: '', headerRight: '', footerLeft: '', footerRight: '', footerCenter: '', headerCenter: '' });
    if (status === 'canceled' || status === 'not_saved') throw new Error('the PDF was not saved');
    return null;
  }
  if (!api.debugger) throw new Error('PDF export needs the permission it asked for; try again and allow it');
  const target = { tabId: tab.id };
  await api.debugger.attach(target, '1.3');
  try {
    const { data } = await api.debugger.sendCommand(target, 'Page.printToPDF', { printBackground: true, preferCSSPageSize: false, ...PAGE });
    return fromBase64(data);
  } finally { await api.debugger.detach(target).catch(() => {}); }
});

// Draws an HTML fragment (a table) to a PNG through an SVG foreignObject; its size is measured first.
const TABLE_CSS = 'table{border-collapse:collapse;font:14px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1f2328;background:#fff}th,td{border:1px solid #d0d7de;padding:4px 10px;vertical-align:top}th{background:#f6f8fa;font-weight:600}code{font-family:ui-monospace,Consolas,monospace;background:#eff1f3;padding:0 3px;border-radius:3px}';
async function drawHtml(html) {
  const host = document.createElement('div');
  host.style.cssText = 'position:fixed;left:-10000px;top:0;max-width:1100px';
  const root = host.attachShadow({ mode: 'open' });
  root.innerHTML = `<style>${TABLE_CSS}</style><div class="x" style="display:inline-block;padding:8px;background:#fff">${html}</div>`;
  document.body.appendChild(host);
  const box = root.querySelector('.x');
  const w = Math.ceil(box.getBoundingClientRect().width);
  const h = Math.ceil(box.getBoundingClientRect().height);
  const xhtml = new XMLSerializer().serializeToString(box);
  host.remove();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><foreignObject width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml"><style>${TABLE_CSS}</style>${xhtml}</div></foreignObject></svg>`;
  const img = new Image();
  img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
  await img.decode();
  const c = new OffscreenCanvas(w * 2, h * 2);
  c.getContext('2d').drawImage(img, 0, 0, w * 2, h * 2);
  return { b64: toBase64(new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer())), width: w };
}

// The model in a dialect, its tables drawn where the dialect needs pictures.
async function inDialect(model, d) {
  const { model: out, renders } = applyDialect(model, d);
  for (const r of renders) {
    const { b64, width } = await drawHtml(r.html);
    out.files.push({ name: r.name, image: true, type: 'image/png', b64, width });
  }
  return out;
}

export async function build(model, format, { folder = '', nearTab, report, dialect = 'gfm' } = {}) {
  const at = (n) => (folder ? `${folder}/${n}` : n);
  switch (format) {
    case 'markdown': {
      const m = await inDialect(model, DIALECTS[dialect] || DIALECTS.gfm);
      return [{ name: at(exportName(m, 'md')), bytes: enc.encode(toMarkdownDoc(m)) }, ...m.files.map((f) => ({ name: at(`files/${f.name}`), bytes: fromBase64(f.b64) }))];
    }
    case 'html': return [{ name: at(exportName(model, 'html')), bytes: enc.encode(toHtmlDoc(model)) }];
    case 'pdf': {
      const bytes = await renderPdf(toHtmlDoc(model), nearTab, report);
      return bytes ? [{ name: at(exportName(model, 'pdf')), bytes }] : [];
    }
    case 'docx': return [{ name: at(exportName(model, 'docx')), bytes: toDocx(model) }];
    case 'pptx': return [{ name: at(exportName(model, 'pptx')), bytes: toPptx(await inDialect(model, SLIDES)) }];
    case 'xlsx': return [{ name: at(exportName(model, 'xlsx')), bytes: toXlsx(model) }];
    case 'png': {
      const parts = await renderPng(toHtmlDoc(model), nearTab, report);
      return parts.length === 1 ? [{ name: at(exportName(model, 'png')), bytes: parts[0] }]
        : parts.map((bytes, i) => ({ name: at(`${exportName(model, 'png').replace(/\.png$/, '')}/part-${i + 1}.png`), bytes }));
    }
    case 'json': return [{ name: at(exportName(model, 'json')), bytes: enc.encode(toOfficialJson([model.conversation])) }];
    case 'tavern': return [{ name: at(exportName(model, 'tavern.jsonl')), bytes: enc.encode(toTavern(model.conversation)) }];
    case 'ooba': return [{ name: at(exportName(model, 'ooba.json')), bytes: enc.encode(toOoba(model.conversation)) }];
    default: throw new Error(`unknown format ${format}`);
  }
}

/** Saves a file to the download folder; answers its absolute path once written (null if unknown). */
export async function save(name, bytes, type) {
  const url = URL.createObjectURL(new Blob([bytes], { type }));
  try {
    const id = await api.downloads.download({ url, filename: name, saveAs: false });
    return await downloaded(id);
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60000);
  }
}

function downloaded(id, timeout = 120000) {
  return new Promise((resolve) => {
    const finish = async () => {
      api.downloads.onChanged.removeListener(changed);
      clearTimeout(timer);
      const [item] = await api.downloads.search({ id }).catch(() => []);
      resolve(item?.state === 'complete' ? item.filename : null);
    };
    const changed = (d) => { if (d.id === id && d.state && d.state.current !== 'in_progress') finish(); };
    const timer = setTimeout(finish, timeout);
    api.downloads.onChanged.addListener(changed);
    api.downloads.search({ id }).then(([item]) => { if (item && item.state !== 'in_progress') finish(); }, finish);
  });
}

/** Whether PDF export may print without asking (an agent's job has no click to ask from). */
export async function pdfAllowed() {
  if (IS_FIREFOX || !api.permissions?.contains) return true;
  return api.permissions.contains({ permissions: ['debugger'] });
}

const zipName = (date = new Date()) => exportName({ provider: { id: 'chatgpt' }, title: 'export' }, 'zip', date);

/** Exports the chat of a tab; answers a short summary. */
export async function exportChat(tab, format, { visuals = true, report, dialect, clipboard = true } = {}) {
  const spec = FORMATS[format];
  const model = await readChat(tab, { files: !!spec.files, visuals: visuals && !!spec.files, report });
  if (spec.chatgpt && !model.conversation) throw new Error('This format needs ChatGPT\'s conversation data, which could not be read.');
  if (format === 'text') {
    if (!clipboard) return { done: `Read ${model.turns.length} turns.`, notes: model.notes, text: toText(model) };
    await navigator.clipboard.writeText(toText(model));
    return { done: 'Copied to the clipboard.', notes: model.notes };
  }
  const entries = await build(model, format, { nearTab: tab, report, dialect });
  if (!entries.length) return { done: 'Saved by the browser.', notes: model.notes };
  const path = entries.length === 1 ? await save(entries[0].name, entries[0].bytes, 'application/octet-stream')
    : await save(exportName(model, 'zip'), storedZip(entries), 'application/zip');
  const shown = model.files.filter((f) => f.name.startsWith('visual-')).length;
  return { done: `Exported ${model.turns.length} turns${shown ? `, ${shown} rendered visual(s)` : ''}.`, notes: model.notes, files: path ? [path] : [] };
}

/** One page of the owner's ChatGPT conversations: { items: [{ id, title, update_time }], total }. */
export async function listChats(tab, offset) {
  const chat = await chatgptApi(tab.id);
  const page = await chat.list(offset, 100);
  return { items: (page.items || []).map((c) => ({ id: c.id, title: c.title || '(untitled)', updated: c.update_time })), total: page.total ?? null };
}

/** Exports several ChatGPT chats into one zip (spec §8.1). */
export async function exportMany(tab, ids, format, { visuals = false, report, dialect } = {}) {
  if (format === 'pdf' && IS_FIREFOX) throw new Error('In Firefox a PDF is saved one chat at a time: export the chats one by one.');
  const chat = await chatgptApi(tab.id);
  const spec = FORMATS[format];
  const entries = [];
  const official = [];
  const failed = [];
  for (const [i, id] of ids.entries()) {
    report?.(`Chat ${i + 1} of ${ids.length}…`);
    try {
      const conversation = await chat.conversation(id);
      if (format === 'json') { official.push(conversation); continue; }
      const meta = conversationMeta(conversation);
      const d = await fromData(chat, conversation, id, !!spec.files);
      let { turns, files } = d;
      if (visuals && spec.files) {
        const bg = await api.tabs.create({ url: `https://chatgpt.com/c/${id}`, active: false, windowId: tab.windowId });
        try {
          await waitLoaded(bg.id);
          await sleep(2500);
          const provider = providerFor(bg.url || 'https://chatgpt.com/');
          const v = await collectVisuals({ ...bg, url: `https://chatgpt.com/c/${id}` }, provider, { shots: false });
          turns = placeVisuals(turns, v.visuals);
          files = files.concat(v.visuals.map((x) => ({ name: x.name, image: true, type: 'image/png', width: x.width, b64: x.b64, svg: x.svg })));
        } finally { await api.tabs.remove(bg.id).catch(() => {}); }
      }
      const model = { provider: providerFor('https://chatgpt.com/'), title: meta.title, url: `https://chatgpt.com/c/${id}`, model: meta.model,
        exported: new Date(), turns, files, conversation };
      const folder = format === 'markdown' ? exportName(model, 'md').replace(/\.md$/, '') : '';
      entries.push(...await build(model, format, { folder, nearTab: tab, report, dialect }));
    } catch (e) {
      failed.push(`${id}: ${e.message || e}`);
    }
  }
  if (failed.length === ids.length) throw new Error(`No chat could be exported: ${failed.join('; ')}`);
  if (format === 'json') entries.push({ name: 'conversations.json', bytes: enc.encode(toOfficialJson(official)) });
  const path = entries.length ? await save(zipName(), storedZip(entries), 'application/zip') : null;
  return { done: `Exported ${ids.length - failed.length} of ${ids.length} chats.`, notes: failed.length ? [`Failed: ${failed.join('; ')}`] : [], files: path ? [path] : [] };
}
