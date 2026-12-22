// Export formats and the placement of rendered visuals (spec §8.1). Pure functions.
// Formats follow pionxzh/chatgpt-exporter (MIT): official JSON, SillyTavern JSONL, text-generation-webui
// (Ooba) pairs and the text layout are ported from its exporter/json.ts, utils/conversion.ts and exporter/text.ts.
import { renderMarkdown } from './markdown.js';
import { exportMessages } from './chatgpt.js';
import { toBase64 } from './zip.js';

const pad = (n) => String(n).padStart(2, '0');
const stamp = (d) => `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
const speaker = (m, role) => (role === 'user' ? 'You' : m.provider.name);
const MARKER = /\[(image|visual|attached file|generated file): ([^\]\n]+)\]/g;
const DIAGRAM_FENCE = /^ {0,3}(`{3,}|~{3,})\s*(mermaid|dot|graphviz|plantuml|svg|vega|vega-lite)\b/i;

// ---------------------------------------------------------------------------------------------------
// Placing visuals

/** Text reduced to lower-case letters and digits, with the index in the original of each kept char. */
function normalized(text) {
  let s = '';
  const at = [];
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (/[\p{L}\p{N}]/u.test(c)) { s += c.toLowerCase(); at.push(i); }
  }
  return { s, at };
}

const fenceAt = (line) => /^ {0,3}(`{3,}|~{3,})/.exec(line);
const closes = (line, fence) => { const t = line.trim(); return /^(`{3,}|~{3,})$/.test(t) && t[0] === fence[0] && t.length >= fence.length; };
const closeOf = (lines, start, fence) => { let c = start + 1; while (c < lines.length && !closes(lines[c], fence)) c++; return Math.min(c, lines.length - 1); };

/** Index in text where the block holding index i ends (before the blank line after it). */
function blockEnd(text, i) {
  const lines = text.split('\n');
  let line = 0;
  for (let pos = 0; line < lines.length - 1 && pos + lines[line].length < i; line++) pos += lines[line].length + 1;
  let open = null;
  let openAt = -1;
  for (let k = 0; k < line; k++) {
    if (open) { if (closes(lines[k], open)) open = null; } else { const f = fenceAt(lines[k]); if (f) { open = f[1]; openAt = k; } }
  }
  let k = line;
  if (open) k = closes(lines[line], open) ? line : closeOf(lines, Math.max(openAt, line - 1), open);
  else if (fenceAt(lines[line])) k = closeOf(lines, line, fenceAt(lines[line])[1]);
  else while (k + 1 < lines.length && lines[k + 1].trim()) k++;
  const endOf = (n) => lines.slice(0, n + 1).join('\n').length;
  let end = endOf(k);
  // a diagram fence right after the block: the visual is its drawing, so it follows the fence
  let n = k + 1;
  while (n < lines.length && !lines[n].trim()) n++;
  if (n < lines.length && DIAGRAM_FENCE.test(lines[n])) end = endOf(closeOf(lines, n, fenceAt(lines[n])[1]));
  return end;
}

function insert(text, visual, cursor) {
  const marker = `[visual: ${visual.name}]`;
  const n = normalized(text);
  const tail = normalized(visual.before || '').s.slice(-40);
  const from = n.at.findIndex((i) => i >= cursor);
  const pos = tail && from >= 0 ? n.s.indexOf(tail, from) : -1;
  if (pos < 0) {
    const out = text ? `${text}\n\n${marker}` : marker;
    return { text: out, cursor: out.length };
  }
  const end = blockEnd(text, n.at[pos + tail.length - 1]);
  const head = `${text.slice(0, end)}\n\n${marker}`;
  return { text: head + text.slice(end), cursor: head.length };
}

/**
 * Visuals into turns as `[visual: <name>]` (spec §8.1).
 * visuals: [{ name, ids: [message ids], order: index among the answers, before: text before it }]
 */
export function placeVisuals(turns, visuals) {
  const out = turns.map((t) => ({ ...t }));
  const answers = out.map((t, i) => (t.role === 'assistant' ? i : -1)).filter((i) => i >= 0);
  const cursors = new Map();
  for (const v of visuals) {
    let target = out.findIndex((t) => (t.ids || []).some((id) => (v.ids || []).includes(id)));
    if (target < 0) target = answers[v.order] ?? out.length - 1;
    if (target < 0) continue;
    const r = insert(out[target].text, v, cursors.get(target) ?? 0);
    out[target].text = r.text;
    cursors.set(target, r.cursor);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// Documents

const fileUrl = (name) => `files/${encodeURIComponent(name).replace(/%2F/g, '/')}`;

function head(m) {
  const meta = [m.url && `- Source: ${m.url}`, m.model && `- Model: ${m.model}`, `- Exported: ${stamp(m.exported || new Date())}`].filter(Boolean);
  return `# ${m.title || `${m.provider.name} conversation`}\n\n${meta.join('\n')}\n`;
}

/** The chat as Markdown; files are referenced under files/. */
export function toMarkdownDoc(m) {
  const have = new Set((m.files || []).map((f) => f.name));
  const body = m.turns.map((t) => {
    const text = t.text.replace(MARKER, (all, kind, name) => {
      if (!have.has(name)) return all;
      return kind === 'image' || kind === 'visual' ? `![${name}](${fileUrl(name)})` : `[${name}](${fileUrl(name)})`;
    });
    return `## ${speaker(m, t.role)}\n\n${text}\n`;
  });
  return `${head(m)}\n${body.join('\n')}`;
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unesc = (s) => s.replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

export const STYLE = `body{font:15px/1.6 system-ui,-apple-system,"Segoe UI",sans-serif;max-width:52rem;margin:2rem auto;padding:0 1rem;color:#1f2328;background:#fff}
header{border-bottom:1px solid #d0d7de;margin-bottom:1.5rem}header ul{list-style:none;padding:0;color:#59636e;font-size:13px}
section{margin:0 0 1.5rem}section h2{font-size:13px;text-transform:uppercase;letter-spacing:.05em;color:#59636e;margin:0 0 .3rem}
section.user .body{background:#f3f4f6;border-radius:14px;padding:.6rem 1rem}
pre{background:#f6f8fa;border-radius:8px;padding:.8rem;overflow:auto}code{font:13px ui-monospace,Consolas,monospace}
p code,li code{background:#eff1f3;padding:.1em .3em;border-radius:4px}table{border-collapse:collapse}th,td{border:1px solid #d0d7de;padding:.3rem .6rem}
blockquote{border-left:3px solid #d0d7de;margin:0;padding-left:1rem;color:#59636e}img{max-width:100%;height:auto;display:block;margin:.6rem 0;border-radius:6px}
a.file{display:inline-block;padding:.1rem .5rem;border:1px solid #d0d7de;border-radius:6px;text-decoration:none}`;

/** The chat as one self-contained HTML file: images embedded, files as download links. */
export function toHtmlDoc(m) {
  const files = new Map((m.files || []).map((f) => [f.name, f]));
  const meta = [m.url && `<li>Source: <a href="${esc(m.url)}">${esc(m.url)}</a></li>`, m.model && `<li>Model: ${esc(m.model)}</li>`,
    `<li>Exported: ${esc(stamp(m.exported || new Date()))}</li>`].filter(Boolean).join('');
  const turns = m.turns.map((t) => {
    const html = renderMarkdown(t.text).replace(/\[(image|visual|attached file|generated file): ([^\]\n<]+)\]/g, (all, kind, raw) => {
      const f = files.get(unesc(raw));
      if (!f?.b64) return all;
      // a visual drawn from an SVG is shown from its source: sharp at every size
      const url = f.svg ? `data:image/svg+xml;base64,${toBase64(new TextEncoder().encode(f.svg))}` : `data:${esc(f.type || 'application/octet-stream')};base64,${f.b64}`;
      const size = f.width ? ` style="width:${Number(f.width)}px"` : ''; // visuals are drawn at twice their size
      return kind === 'image' || kind === 'visual' ? `<img alt="${raw}" src="${url}"${size}>` : `<a download="${raw}" href="${url}">${raw}</a>`;
    });
    return `<section class="${t.role}"><h2>${esc(speaker(m, t.role))}</h2><div class="body">${html}</div></section>`;
  });
  const title = esc(m.title || `${m.provider.name} conversation`);
  return `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>${title}</title>\n<style>${STYLE}</style>\n</head>\n<body>\n<header><h1>${title}</h1><ul>${meta}</ul></header>\n${turns.join('\n')}\n</body>\n</html>\n`;
}

/** The chat as plain text for the clipboard. */
export function toText(m) {
  return m.turns.map((t) => `${speaker(m, t.role)}:\n${t.text.replace(/\[(?:image|visual): [^\]\n]+\]/g, '[image]')}`).join('\n\n');
}

// ---------------------------------------------------------------------------------------------------
// JSON formats (ChatGPT data)

/** The official format: the API's conversations in an array. */
export const toOfficialJson = (conversations) => JSON.stringify(conversations);

const textMessages = (conversation) => exportMessages(conversation).filter((m) => m.content?.content_type === 'text');
const join = (m) => (m.content.parts || []).filter((p) => typeof p === 'string').join('\n');

/** SillyTavern chat (JSON lines). */
export function toTavern(conversation) {
  const lines = [{ user_name: 'You', character_name: 'Assistant' }];
  for (const m of textMessages(conversation)) {
    const role = m.author?.role;
    const mes = join(m);
    lines.push({ name: role === 'assistant' ? 'Assistant' : 'You', is_user: role === 'user', is_name: role === 'assistant',
      send_date: m.create_time || Date.now() / 1000, mes, swipes: [mes], swipe_id: 0 });
  }
  return `${lines.map((l) => JSON.stringify(l)).join('\n')}\n`;
}

/** text-generation-webui chat history: pairs [user, assistant]. */
export function toOoba(conversation) {
  const messages = textMessages(conversation);
  const pairs = [];
  let i = 0;
  while (i < messages.length) {
    const role = messages[i].author?.role;
    const next = messages[i + 1];
    if (role === 'user' && next?.author?.role === 'assistant') { pairs.push([join(messages[i]), join(next)]); i += 2; continue; }
    pairs.push(role === 'user' ? [join(messages[i]), ''] : ['', join(messages[i])]);
    i++;
  }
  return JSON.stringify({ internal: pairs, visible: JSON.parse(JSON.stringify(pairs)) }, null, 2);
}

// ---------------------------------------------------------------------------------------------------

/** `<provider>-<title>-<yyyy-mm-dd-hhmm>.<ext>` (UTC). */
export function exportName(m, ext, date = new Date()) {
  const title = (m.title || '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 60).replace(/-+$/, '');
  const when = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}-${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}`;
  return `${[m.provider.id, title, when].filter(Boolean).join('-')}.${ext}`;
}

/** The export formats (spec §8.1): files = carries images and files, chatgpt = needs ChatGPT's data. */
export const FORMATS = {
  markdown: { label: 'Markdown', files: true },
  html: { label: 'HTML', files: true },
  pdf: { label: 'PDF', files: true },
  docx: { label: 'Word', files: true },
  pptx: { label: 'PowerPoint', files: true },
  xlsx: { label: 'Excel', files: true },
  png: { label: 'PNG image', files: true },
  json: { label: 'JSON (ChatGPT data)', chatgpt: true },
  tavern: { label: 'JSON for SillyTavern', chatgpt: true },
  ooba: { label: 'JSON for text-generation-webui', chatgpt: true },
  text: { label: 'Copy as text' },
};
