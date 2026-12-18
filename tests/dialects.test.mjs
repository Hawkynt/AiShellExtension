// Markdown dialects (spec §8.1): what a dialect cannot show is rewritten, else drawn to a PNG.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DIALECTS, toDialect } from '../extension/src/domain/dialects.js';

const TABLE = '| a | b |\n|---|--:|\n| 1 | 2 |';

test('the dialects of the spec are offered, GitHub first', () => {
  assert.deepEqual(Object.keys(DIALECTS), ['gfm', 'glfm', 'commonmark', 'obsidian', 'pandoc', 'markdown', 'basic']);
});

test('given a table, then GitHub keeps it, CommonMark makes HTML and Basic draws it', () => {
  assert.equal(toDialect(TABLE, DIALECTS.gfm).text, TABLE);
  const cm = toDialect(`before\n\n${TABLE}\n\nafter`, DIALECTS.commonmark);
  assert.match(cm.text, /^before\n\n<table>.*<td style="text-align:right">2<\/td>.*<\/table>\n\nafter$/s);
  assert.deepEqual(cm.renders, []);
  const counter = { n: 0 };
  const basic = toDialect(`x\n\n${TABLE}`, DIALECTS.basic, counter);
  assert.equal(basic.text, 'x\n\n[visual: table-1.png]');
  assert.equal(basic.renders[0].name, 'table-1.png');
  assert.match(basic.renders[0].html, /^<table>/);
  assert.equal(toDialect(TABLE, DIALECTS.basic, counter).renders[0].name, 'table-2.png', 'names count on across turns');
});

test('given task items and strike, then dialects without them get boxes and <del> or the text as is', () => {
  const md = '- [ ] open\n- [x] done ~~old~~ `~~code~~`';
  assert.equal(toDialect(md, DIALECTS.gfm).text, md);
  assert.equal(toDialect(md, DIALECTS.commonmark).text, '- ☐ open\n- ☑ done <del>old</del> `~~code~~`');
  assert.equal(toDialect(md, DIALECTS.basic).text, '- ☐ open\n- ☑ done ~~old~~ `~~code~~`');
});

test('given ChatGPT math, then math dialects get dollars and the others code', () => {
  const md = 'Area \\(a^2\\) here.\n\n\\[\nE = mc^2\n\\]';
  assert.equal(toDialect(md, DIALECTS.gfm).text, 'Area $a^2$ here.\n\n$$\nE = mc^2\n$$');
  assert.equal(toDialect(md, DIALECTS.commonmark).text, 'Area `$a^2$` here.\n\n```math\nE = mc^2\n```');
  assert.equal(toDialect('\\[ x+1 \\]', DIALECTS.obsidian).text, '$$\nx+1\n$$');
});

test('given a diagram fence with its visual, then a dialect that draws it keeps the fence, the others the picture', () => {
  const md = 'Flow:\n\n```mermaid\ngraph TD; A-->B\n```\n\n[visual: visual-1.png]\n\nEnd.';
  const gh = toDialect(md, DIALECTS.gfm);
  assert.equal(gh.text, 'Flow:\n\n```mermaid\ngraph TD; A-->B\n```\n\nEnd.');
  assert.deepEqual(gh.dropped, ['visual-1.png']);
  assert.equal(toDialect(md, DIALECTS.commonmark).text, 'Flow:\n\n[visual: visual-1.png]\n\nEnd.');
  assert.equal(toDialect('```python\nprint(1)\n```\n\n[visual: v.png]', DIALECTS.gfm).text, '```python\nprint(1)\n```\n\n[visual: v.png]', 'only diagram languages');
});

test('code fences are left alone', () => {
  const md = '```\n| a | b |\n|---|---|\n\\(x\\) ~~y~~\n- [ ] z\n```';
  assert.equal(toDialect(md, DIALECTS.basic).text, md);
});

import { applyDialect, SLIDES } from '../extension/src/domain/dialects.js';
import { toHtmlDoc } from '../extension/src/domain/export.js';

const chat = (text, files) => ({ provider: { id: 'chatgpt', name: 'ChatGPT' }, title: 't', turns: [{ role: 'assistant', text }], files });
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>';

test('given a chat, applying a dialect rewrites every turn, swaps SVG visuals in and drops what the reader draws', () => {
  const m = chat('```mermaid\ngraph TD\n```\n\n[visual: visual-1.png]\n\n[visual: visual-2.png]\n\n' + TABLE, [
    { name: 'visual-1.png', image: true, type: 'image/png', b64: 'AA', svg: SVG },
    { name: 'visual-2.png', image: true, type: 'image/png', b64: 'AA', svg: SVG, width: 40 },
  ]);
  const gh = applyDialect(m, DIALECTS.gfm);
  assert.equal(gh.model.turns[0].text, '```mermaid\ngraph TD\n```\n\n[visual: visual-2.svg]\n\n' + TABLE);
  assert.deepEqual(gh.model.files.map((f) => [f.name, f.type]), [['visual-2.svg', 'image/svg+xml']]);
  assert.equal(Buffer.from(gh.model.files[0].b64, 'base64').toString(), SVG);
  assert.equal(gh.model.files[0].width, 40);
  assert.equal(m.turns[0].text.startsWith('```mermaid'), true, 'the model itself is unchanged');

  const basic = applyDialect(m, DIALECTS.basic);
  assert.equal(basic.model.turns[0].text, '[visual: visual-1.png]\n\n[visual: visual-2.png]\n\n[visual: table-1.png]');
  assert.deepEqual(basic.model.files.map((f) => f.name), ['visual-1.png', 'visual-2.png']);
  assert.deepEqual(basic.renders.map((r) => r.name), ['table-1.png']);
});

test('slides take tables as pictures and diagrams as their picture', () => {
  const r = applyDialect(chat('- [x] done ~~x~~\n\n```mermaid\nA\n```\n\n[visual: v.png]\n\n' + TABLE, []), SLIDES);
  assert.equal(r.model.turns[0].text, '- [x] done ~~x~~\n\n[visual: v.png]\n\n[visual: table-1.png]');
});

test('the HTML document shows a visual from its SVG source', () => {
  const html = toHtmlDoc(chat('[visual: v.png]', [{ name: 'v.png', image: true, type: 'image/png', b64: 'AA', svg: SVG, width: 30 }]));
  assert.match(html, /<img alt="v.png" src="data:image\/svg\+xml;base64,[A-Za-z0-9+/=]+" style="width:30px">/);
});
