// A small Markdown renderer for the HTML export (spec §8.1): the CommonMark/GFM blocks chat answers use —
// headings, paragraphs, lists, block quotes, tables, fenced code, rules — and inline code, emphasis, strike,
// links and images. Everything else stays text. All text is escaped; links only to safe schemes. Pure.

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const SAFE_URL = /^(https?:|mailto:|#|\/|\.{0,2}\/|files\/|data:image\/(png|jpeg|gif|webp|svg\+xml);)/i;
const safeUrl = (u) => (SAFE_URL.test(u.trim()) || !/^[\w+.-]+:/.test(u.trim()) ? u.trim() : null);

/** Inline Markdown -> HTML. */
export function renderInline(text) {
  const keep = [];
  const hold = (html) => `\u0000${keep.push(html) - 1}\u0000`;
  let s = text.replace(/(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)/g, (_m, _t, code) => hold(`<code>${esc(code.trim())}</code>`));
  s = s.replace(/!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"\n]*")?\)/g, (m, alt, url) => {
    const u = safeUrl(url);
    return u ? hold(`<img alt="${esc(alt)}" src="${esc(u)}">`) : m;
  });
  s = s.replace(/\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"\n]*")?\)/g, (m, label, url) => {
    const u = safeUrl(url);
    return u ? hold(`<a href="${esc(u)}">${renderInline(label)}</a>`) : esc(label);
  });
  s = s.replace(/<(https?:\/\/[^\s>]+)>/g, (_m, url) => hold(`<a href="${esc(url)}">${esc(url)}</a>`));
  s = esc(s);
  s = s.replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '<strong>$2</strong>');
  s = s.replace(/(^|[^*\w])\*(?=\S)([^*\n]*?\S)\*(?!\*)/g, '$1<em>$2</em>');
  s = s.replace(/(^|[^_\w])_(?=\S)([^_\n]*?\S)_(?![_\w])/g, '$1<em>$2</em>');
  s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>');
  return s.replace(/\u0000(\d+)\u0000/g, (_m, i) => keep[Number(i)]);
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^\n]*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const BULLET = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());

function list(lines, i) {
  const first = BULLET.exec(lines[i]);
  const indent = first[1].length;
  const ordered = /\d/.test(first[2]);
  const items = [];
  while (i < lines.length) {
    const m = BULLET.exec(lines[i]);
    if (!m || m[1].length !== indent || /\d/.test(m[2]) !== ordered) break;
    const body = [m[3]];
    i++;
    while (i < lines.length && lines[i].trim() && !(BULLET.test(lines[i]) && BULLET.exec(lines[i])[1].length <= indent)) {
      body.push(lines[i].replace(new RegExp(`^ {0,${indent + 4}}`), ''));
      i++;
    }
    items.push(body);
  }
  const start = ordered ? parseInt(first[2], 10) : 1;
  const tag = ordered ? 'ol' : 'ul';
  const html = items.map((b) => {
    const [head, ...rest] = b;
    const nested = rest.length ? blocks(rest.join('\n')) : '';
    return `<li>${renderInline(head)}${nested}</li>`;
  }).join('');
  return { html: `<${tag}${ordered && start !== 1 ? ` start="${start}"` : ''}>${html}</${tag}>`, next: i };
}

/** Block Markdown -> HTML. */
export function blocks(md) {
  const lines = md.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    let m = FENCE.exec(line);
    if (m) {
      const close = new RegExp(`^ {0,3}${m[1][0] === '`' ? '`' : '~'}{${m[1].length},}\\s*$`);
      const code = [];
      for (i++; i < lines.length && !close.test(lines[i]); i++) code.push(lines[i]);
      i++;
      out.push(`<pre><code${m[2] ? ` class="language-${esc(m[2])}"` : ''}>${esc(code.join('\n'))}</code></pre>`);
      continue;
    }
    if ((m = HEADING.exec(line))) { out.push(`<h${m[1].length}>${renderInline(m[2])}</h${m[1].length}>`); i++; continue; }
    if (RULE.test(line)) { out.push('<hr>'); i++; continue; }
    if (QUOTE.test(line)) {
      const q = [];
      for (; i < lines.length && lines[i].trim() && QUOTE.test(lines[i]); i++) q.push(QUOTE.exec(lines[i])[1]);
      out.push(`<blockquote>${blocks(q.join('\n'))}</blockquote>`);
      continue;
    }
    if (BULLET.test(line)) { const r = list(lines, i); out.push(r.html); i = r.next; continue; }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const head = cells(line);
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : ''));
      const cell = (tag, c, k) => `<${tag}${align[k] ? ` style="text-align:${align[k]}"` : ''}>${renderInline(c)}</${tag}>`;
      const rows = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]));
      out.push(`<table><thead><tr>${head.map((c, k) => cell('th', c, k)).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, k) => cell('td', c, k)).join('')}</tr>`).join('')}</tbody></table>`);
      continue;
    }
    const para = [];
    for (; i < lines.length && lines[i].trim() && !FENCE.test(lines[i]) && !HEADING.test(lines[i]) && !RULE.test(lines[i]) && !QUOTE.test(lines[i]) && !BULLET.test(lines[i]); i++) para.push(lines[i].trim());
    if (!para.length) { out.push(`<p>${renderInline(lines[i].trim())}</p>`); i++; continue; }
    out.push(`<p>${para.map(renderInline).join('<br>')}</p>`);
  }
  return out.join('\n');
}

export const renderMarkdown = blocks;
