// Markdown dialects (spec §8.1): what a dialect cannot show is rewritten into what it can, else drawn to a
// PNG and inserted instead. Capabilities from each dialect's own documentation. Pure.
import { parse, blocksHtml } from './markdown.js';
import { toBase64 } from './zip.js';

const enc = new TextEncoder();

const dialect = (label, f) => ({ label, tables: false, tasks: false, strike: false, math: false, diagrams: [], html: true, svg: true, ...f });

export const DIALECTS = {
  gfm: dialect('GitHub (GFM)', { tables: true, tasks: true, strike: true, math: true, diagrams: ['mermaid', 'geojson', 'topojson', 'stl'] }),
  glfm: dialect('GitLab (GLFM)', { tables: true, tasks: true, strike: true, math: true, diagrams: ['mermaid', 'plantuml'] }),
  commonmark: dialect('CommonMark'),
  obsidian: dialect('Obsidian', { tables: true, tasks: true, strike: true, math: true, diagrams: ['mermaid'] }),
  pandoc: dialect('Pandoc', { tables: true, tasks: true, strike: true, math: true }),
  markdown: dialect('Original Markdown (Gruber)'),
  basic: dialect('Basic (no HTML)', { html: false, svg: false }),
};

const DIAGRAM_LANGS = new Set(['mermaid', 'dot', 'graphviz', 'plantuml', 'svg', 'vega', 'vega-lite', 'geojson', 'topojson', 'stl']);
const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([\w+#.-]*)/;
const VISUAL_LINE = /^\[visual: ([^\]\n]+)\]\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const isTableAt = (lines, i) => lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-');
const closes = (line, fence) => { const t = line.trim(); return /^(`{3,}|~{3,})$/.test(t) && t[0] === fence[0] && t.length >= fence.length; };

// Applies fn to the parts of a line outside inline code spans.
const outsideCode = (line, fn) => line.split(/(`+[^`]*`+)/).map((part, k) => (k % 2 ? part : fn(part))).join('');

function inlineRules(line, d) {
  let out = line;
  if (!d.tasks) out = out.replace(/^(\s*[-*+]\s+)\[([ xX])\]\s+/, (_m, lead, x) => `${lead}${x === ' ' ? '☐' : '☑'} `);
  return outsideCode(out, (part) => {
    let p = part;
    if (!d.strike && d.html) p = p.replace(/~~(?=\S)([^~\n]*?\S)~~/g, '<del>$1</del>');
    p = p.replace(/\\\((.+?)\\\)/g, (_m, tex) => (d.math ? `$${tex.trim()}$` : `\`$${tex.trim()}$\``));
    return p;
  });
}

/**
 * One turn's Markdown in a dialect: { text, renders: [{ name, html }] to draw as PNG, dropped: [visual names] }.
 * counter numbers the drawn tables across the turns of a chat.
 */
export function toDialect(text, d, counter = { n: 0 }) {
  const lines = String(text).split('\n');
  const out = [];
  const renders = [];
  const dropped = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    const f = FENCE.exec(line);
    if (f) {
      let c = i + 1;
      while (c < lines.length && !closes(lines[c], f[1])) c++;
      const fence = lines.slice(i, c + 1);
      i = c + 1;
      let n = i;
      while (n < lines.length && !lines[n].trim()) n++;
      const visual = n < lines.length && VISUAL_LINE.exec(lines[n]);
      const lang = f[2].toLowerCase();
      if (visual && DIAGRAM_LANGS.has(lang)) {
        if (d.diagrams.includes(lang)) { out.push(...fence); dropped.push(visual[1]); } else out.push(lines[n]);
        i = n + 1;
        continue;
      }
      out.push(...fence);
      continue;
    }
    const block = /^\s*\\\[\s*(.*?)\s*(\\\])?\s*$/.exec(line);
    if (block) {
      const tex = [];
      if (block[2]) tex.push(block[1]);
      else {
        if (block[1]) tex.push(block[1]);
        for (i++; i < lines.length && !/^\s*\\\]\s*$/.test(lines[i]); i++) tex.push(lines[i]);
      }
      i++;
      out.push(...(d.math ? ['$$', ...tex, '$$'] : ['```math', ...tex, '```']));
      continue;
    }
    if (isTableAt(lines, i)) {
      const start = i;
      for (i += 2; i < lines.length && lines[i].includes('|') && lines[i].trim(); i++);
      const table = lines.slice(start, i).join('\n');
      if (d.tables) out.push(table);
      else if (d.html) out.push(blocksHtml(parse(table)));
      else {
        const name = `table-${++counter.n}.png`;
        renders.push({ name, html: blocksHtml(parse(table)) });
        out.push(`[visual: ${name}]`);
      }
      continue;
    }
    out.push(inlineRules(line, d));
    i++;
  }
  return { text: out.join('\n'), renders, dropped };
}

/** What slides can hold: no tables (drawn as pictures), no HTML, diagrams as their picture. */
export const SLIDES = dialect('Slides', { tasks: true, strike: true, html: false, svg: false });

/**
 * A chat in a dialect: { model, renders }. Turns are rewritten; visuals drawn from an SVG become
 * `visual-<n>.svg` where the dialect shows SVG; visuals the reader draws itself are dropped; renders are
 * the tables to draw as PNG. The model given is not changed.
 */
export function applyDialect(m, d) {
  const counter = { n: 0 };
  const renders = [];
  const dropped = new Set();
  const turns = m.turns.map((t) => {
    const r = toDialect(t.text, d, counter);
    renders.push(...r.renders);
    r.dropped.forEach((n) => dropped.add(n));
    return { ...t, text: r.text };
  });
  const renamed = new Map();
  const files = [];
  for (const f of m.files || []) {
    if (dropped.has(f.name)) continue;
    if (d.svg && f.svg) {
      const name = f.name.replace(/\.png$/, '.svg');
      renamed.set(f.name, name);
      files.push({ ...f, name, type: 'image/svg+xml', b64: toBase64(enc.encode(f.svg)), svg: undefined });
    } else files.push(f);
  }
  const rename = (text) => text.replace(/\[visual: ([^\]\n]+)\]/g, (all, n) => (renamed.has(n) ? `[visual: ${renamed.get(n)}]` : all));
  return { model: { ...m, turns: turns.map((t) => ({ ...t, text: rename(t.text) })), files }, renders };
}
