// An answer element as Markdown (spec §11). A classic script, injected into a service tab, called as
// globalThis.__aishellMarkdown(element). Rules follow Turndown's (MIT) conventions — ATX headings, `-`
// bullets, fenced code, `*`/`**` emphasis — plus GFM tables, strike and task lists, for the elements chat
// answers use. Page controls (buttons, forms, icons, screen-reader labels) are left out.
(() => {
  const SKIP = new Set(['BUTTON', 'SVG', 'CANVAS', 'STYLE', 'SCRIPT', 'NOSCRIPT', 'NAV', 'FORM', 'TEXTAREA', 'INPUT', 'SELECT',
    'IFRAME', 'TEMPLATE', 'HEADER', 'FOOTER', 'OBJECT', 'VIDEO', 'AUDIO']);
  const BLOCK = new Set(['P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'ASIDE', 'FIGURE', 'FIGCAPTION', 'DETAILS', 'SUMMARY', 'DL', 'DT', 'DD', 'CENTER']);
  const tagOf = (n) => (n.tagName || '').toUpperCase();
  const attr = (n, a) => (n.getAttribute ? n.getAttribute(a) : null);
  const elements = (n) => [...(n.children || [])]; // an HTMLCollection has no array methods

  function skipped(n) {
    if (SKIP.has(tagOf(n))) return true;
    if (typeof n.checkVisibility === 'function' && !n.checkVisibility()) return true; // display:none loaders, templates, error texts
    if (attr(n, 'aria-hidden') === 'true' || attr(n, 'role') === 'button' || attr(n, 'hidden') !== null) return true;
    return /(^|\s)(sr-only|visually-hidden|screen-reader-text)(\s|$)/.test(attr(n, 'class') || '');
  }

  const escapeText = (t) => t.replace(/\\/g, '\\\\').replace(/\*/g, '\\*').replace(/`/g, '\\`').replace(/(^|\W)_|_(?=\W|$)/g, (m) => m.replace('_', '\\_'));

  function codeSpan(text) {
    const longest = Math.max(0, ...(text.match(/`+/g) || []).map((r) => r.length));
    const ticks = '`'.repeat(longest + 1);
    return text.startsWith('`') || text.endsWith('`') ? `${ticks} ${text} ${ticks}` : `${ticks}${text}${ticks}`;
  }

  function languageOf(pre) {
    for (const el of [pre, pre.querySelector && pre.querySelector('code')]) {
      if (!el) continue;
      const m = /(?:^|\s)(?:language|lang)-([\w+#.-]+)/.exec(attr(el, 'class') || '');
      if (m) return m[1];
      const d = attr(el, 'data-language') || attr(el, 'data-lang');
      if (d) return d;
    }
    return '';
  }

  function fence(pre) {
    const code = (pre.querySelector && pre.querySelector('code')) || pre;
    const text = (code.textContent || '').replace(/\n$/, '');
    const longest = Math.max(2, ...(text.match(/^`{3,}/gm) || []).map((r) => r.length));
    const ticks = '`'.repeat(longest + 1);
    return `\n\n${ticks}${languageOf(pre)}\n${text}\n${ticks}\n\n`;
  }

  const wrap = (mark, inner) => {
    const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(inner);
    return m[2] ? `${m[1]}${mark}${m[2]}${mark}${m[3]}` : inner;
  };

  function cellText(cell) {
    return kids(cell, { inTable: true }).replace(/\s*\n+\s*/g, ' ').replace(/\|/g, '\\|').trim();
  }

  function table(t) {
    const rows = [];
    const visit = (n) => { for (const c of elements(n)) { if (tagOf(c) === 'TR') rows.push(c); else if (!['TABLE'].includes(tagOf(c))) visit(c); } };
    visit(t);
    if (!rows.length) return '';
    const cells = rows.map((r) => elements(r).filter((c) => ['TD', 'TH'].includes(tagOf(c))).map(cellText));
    const width = Math.max(...cells.map((r) => r.length));
    const line = (r) => `| ${Array.from({ length: width }, (_, i) => r[i] ?? '').join(' | ')} |`;
    return `\n\n${[line(cells[0]), line(Array(width).fill('---')), ...cells.slice(1).map(line)].join('\n')}\n\n`;
  }

  function list(l, ctx) {
    const ordered = tagOf(l) === 'OL';
    let n = Number(attr(l, 'start')) || 1;
    const items = elements(l).filter((c) => tagOf(c) === 'LI').map((li) => {
      const marker = ordered ? `${n++}. ` : '- ';
      const box = elements(li).find((c) => tagOf(c) === 'INPUT' && attr(c, 'type') === 'checkbox');
      const task = box ? (attr(box, 'checked') !== null || box.checked ? '[x] ' : '[ ] ') : '';
      const body = kids(li, { ...ctx, inList: true }).replace(/^\s+|\s+$/g, '').replace(/\n{3,}/g, '\n\n').replace(/\n\n(?=(?:- |\d+\. ))/g, '\n'); // a nested list stays tight
      const pad = ' '.repeat(marker.length);
      return marker + task + body.split('\n').map((s, i) => (i && s ? pad + s : s)).join('\n');
    });
    return `\n\n${items.join('\n')}\n\n`;
  }

  function node(n, ctx) {
    if (n.nodeType === 3) {
      const t = n.textContent.replace(/\s+/g, ' ');
      return escapeText(t);
    }
    if (n.nodeType !== 1 || skipped(n)) return '';
    const tag = tagOf(n);
    const inner = () => kids(n, ctx);
    switch (tag) {
      case 'H1': case 'H2': case 'H3': case 'H4': case 'H5': case 'H6':
        return `\n\n${'#'.repeat(Number(tag[1]))} ${inner().replace(/\s+/g, ' ').trim()}\n\n`;
      case 'BR': return ctx.inTable ? ' ' : '  \n';
      case 'HR': return '\n\n---\n\n';
      case 'STRONG': case 'B': return wrap('**', inner());
      case 'EM': case 'I': return wrap('*', inner());
      case 'DEL': case 'S': case 'STRIKE': return wrap('~~', inner());
      case 'CODE': return codeSpan(n.textContent || '');
      case 'PRE': return fence(n);
      case 'UL': case 'OL': return list(n, ctx);
      case 'TABLE': return table(n);
      case 'BLOCKQUOTE': {
        const body = inner().trim().replace(/\n{3,}/g, '\n\n');
        return `\n\n${body.split('\n').map((s) => (s ? `> ${s}` : '>')).join('\n')}\n\n`;
      }
      case 'A': {
        const text = inner().trim();
        const href = n.href || attr(n, 'href') || '';
        if (!text) return '';
        return /^(https?:|mailto:)/i.test(href) ? `[${text}](${href})` : text;
      }
      case 'IMG': {
        const src = n.currentSrc || n.src || attr(n, 'src') || '';
        return /^https?:/i.test(src) ? `![${(attr(n, 'alt') || '').replace(/[[\]]/g, '')}](${src})` : '';
      }
      default:
        return BLOCK.has(tag) ? `\n\n${inner()}\n\n` : inner();
    }
  }

  function kids(n, ctx) {
    return [...(n.childNodes || [])].map((c) => node(c, ctx)).join('');
  }

  globalThis.__aishellMarkdown = (el) => node(el, {})
    .split('\n').map((l) => (/^ *$/.test(l) ? '' : l.replace(/(\S) +$/, (m, c) => (m.endsWith('  ') ? `${c}  ` : c)))).join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
})();
