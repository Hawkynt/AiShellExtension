// A small Markdown reader for the exports (spec §8.1): the CommonMark/GFM blocks chat answers use —
// headings, paragraphs, lists, block quotes, tables, fenced code, rules — and inline code, emphasis, strike,
// links and images. It yields a tree that the HTML, Word, PowerPoint and Excel writers share. Pure.
//
// Blocks: { type: 'heading', level, spans } | { type: 'para', spans } | { type: 'code', lang, text }
//   | { type: 'list', ordered, start, items: [{ spans, task: null|true|false, blocks }] }
//   | { type: 'quote', blocks } | { type: 'table', align, head: [spans], rows: [[spans]] } | { type: 'hr' }
// Spans: { text, b, i, s, code, link } | { img: { alt, src } } | { br: true }

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const SAFE_URL = /^(https?:|mailto:|#|\/|\.{0,2}\/|files\/|data:image\/(png|jpeg|gif|webp|svg\+xml);)/i;
const safeUrl = (u) => (SAFE_URL.test(u.trim()) || !/^[\w+.-]+:/.test(u.trim()) ? u.trim() : null);

const EMPH = /(\*\*|__)(?=\S)([\s\S]*?\S)\1|~~(?=\S)([\s\S]*?\S)~~|(^|[^*\w])\*(?=\S)([^*\n]*?\S)\*(?!\*)|(^|[^_\w])_(?=\S)([^_\n]*?\S)_(?![_\w])/;

function emphasis(text, style) {
  if (!text) return [];
  const m = EMPH.exec(text);
  if (!m) return [{ text, ...style }];
  const lead = m[4] ?? m[6] ?? '';
  const inner = m[2] ?? m[3] ?? m[5] ?? m[7];
  const flag = m[2] !== undefined ? 'b' : m[3] !== undefined ? 's' : 'i';
  return [...emphasis(text.slice(0, m.index) + lead, style), ...emphasis(inner, { ...style, [flag]: true }), ...emphasis(text.slice(m.index + m[0].length), style)];
}

const INLINE = /(`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)|!\[([^\]\n]*)\]\(([^)\s]+)(?:\s+"[^"\n]*")?\)|\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"\n]*")?\)|<(https?:\/\/[^\s>]+)>/;

/** Inline Markdown -> spans. */
export function parseInline(text, style = {}) {
  const out = [];
  let rest = text;
  for (let m = INLINE.exec(rest); m; m = INLINE.exec(rest)) {
    out.push(...emphasis(rest.slice(0, m.index), style));
    if (m[1]) out.push({ text: m[2].trim(), ...style, code: true });
    else if (m[4] !== undefined) {
      const u = safeUrl(m[4]);
      out.push(u ? { img: { alt: m[3], src: u } } : { text: m[0], ...style });
    } else if (m[6] !== undefined) {
      const u = safeUrl(m[6]);
      out.push(...parseInline(m[5], u ? { ...style, link: u } : style));
    } else out.push({ text: m[7], ...style, link: m[7] });
    rest = rest.slice(m.index + m[0].length);
  }
  out.push(...emphasis(rest, style));
  return out;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)[^\n]*$/;
const HEADING = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^ {0,3}([-*_])(\s*\1){2,}\s*$/;
const BULLET = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const TASK = /^\[([ xX])\]\s+/;

export const cells = (line) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split(/(?<!\\)\|/).map((c) => c.trim());
const isTableAt = (lines, i) => lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-');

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
    const [head, ...more] = body;
    const t = TASK.exec(head);
    items.push({ spans: parseInline(t ? head.slice(t[0].length) : head), task: t ? t[1] !== ' ' : null, blocks: more.length ? parse(more.join('\n')) : [] });
  }
  return { block: { type: 'list', ordered, start: ordered ? parseInt(first[2], 10) : 1, items }, next: i };
}

/** Block Markdown -> blocks. */
export function parse(md) {
  const lines = String(md).replace(/\r\n?/g, '\n').split('\n');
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
      out.push({ type: 'code', lang: m[2] || '', text: code.join('\n') });
      continue;
    }
    if ((m = HEADING.exec(line))) { out.push({ type: 'heading', level: m[1].length, spans: parseInline(m[2]) }); i++; continue; }
    if (RULE.test(line)) { out.push({ type: 'hr' }); i++; continue; }
    if (QUOTE.test(line)) {
      const q = [];
      for (; i < lines.length && lines[i].trim() && QUOTE.test(lines[i]); i++) q.push(QUOTE.exec(lines[i])[1]);
      out.push({ type: 'quote', blocks: parse(q.join('\n')) });
      continue;
    }
    if (BULLET.test(line)) { const r = list(lines, i); out.push(r.block); i = r.next; continue; }
    if (isTableAt(lines, i)) {
      const align = cells(lines[i + 1]).map((c) => (c.startsWith(':') && c.endsWith(':') ? 'center' : c.endsWith(':') ? 'right' : c.startsWith(':') ? 'left' : ''));
      const head = cells(line).map((c) => parseInline(c));
      const rows = [];
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++) rows.push(cells(lines[i]).map((c) => parseInline(c)));
      out.push({ type: 'table', align, head, rows });
      continue;
    }
    const para = [];
    for (; i < lines.length && lines[i].trim() && !FENCE.test(lines[i]) && !HEADING.test(lines[i]) && !RULE.test(lines[i]) && !QUOTE.test(lines[i]) && !BULLET.test(lines[i]) && !isTableAt(lines, i); i++) para.push(lines[i].trim());
    if (!para.length) { para.push(lines[i].trim()); i++; }
    out.push({ type: 'para', spans: para.flatMap((l, k) => (k ? [{ br: true }, ...parseInline(l)] : parseInline(l))) });
  }
  return out;
}

/** Spans -> HTML. */
export function spansHtml(spans) {
  return spans.map((s) => {
    if (s.br) return '<br>';
    if (s.img) return `<img alt="${esc(s.img.alt)}" src="${esc(s.img.src)}">`;
    let h = esc(s.text);
    if (s.code) h = `<code>${h}</code>`;
    if (s.s) h = `<del>${h}</del>`;
    if (s.i) h = `<em>${h}</em>`;
    if (s.b) h = `<strong>${h}</strong>`;
    if (s.link) h = `<a href="${esc(s.link)}">${h}</a>`;
    return h;
  }).join('');
}

/** Spans -> plain text. */
export const spansText = (spans) => spans.map((s) => (s.br ? '\n' : s.img ? `[${s.img.alt}]` : s.text)).join('');

/** Blocks -> HTML. */
export function blocksHtml(blocks) {
  return blocks.map((b) => {
    switch (b.type) {
      case 'heading': return `<h${b.level}>${spansHtml(b.spans)}</h${b.level}>`;
      case 'para': return `<p>${spansHtml(b.spans)}</p>`;
      case 'code': return `<pre><code${b.lang ? ` class="language-${esc(b.lang)}"` : ''}>${esc(b.text)}</code></pre>`;
      case 'hr': return '<hr>';
      case 'quote': return `<blockquote>${blocksHtml(b.blocks)}</blockquote>`;
      case 'list': {
        const tag = b.ordered ? 'ol' : 'ul';
        const items = b.items.map((it) => `<li>${it.task === null ? '' : `<input type="checkbox" disabled${it.task ? ' checked' : ''}> `}${spansHtml(it.spans)}${blocksHtml(it.blocks)}</li>`).join('');
        return `<${tag}${b.ordered && b.start !== 1 ? ` start="${b.start}"` : ''}>${items}</${tag}>`;
      }
      case 'table': {
        const cell = (tag, c, k) => `<${tag}${b.align[k] ? ` style="text-align:${b.align[k]}"` : ''}>${spansHtml(c)}</${tag}>`;
        return `<table><thead><tr>${b.head.map((c, k) => cell('th', c, k)).join('')}</tr></thead><tbody>${b.rows.map((r) => `<tr>${r.map((c, k) => cell('td', c, k)).join('')}</tr>`).join('')}</tbody></table>`;
      }
      default: return '';
    }
  }).join('\n');
}

export const renderInline = (text) => spansHtml(parseInline(text));
export const renderMarkdown = (md) => blocksHtml(parse(md));
export const blocks = renderMarkdown;
