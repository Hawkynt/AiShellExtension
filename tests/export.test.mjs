// Export (spec §8.1): formats, visual placement and file names. Pure functions.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown } from '../extension/src/domain/markdown.js';
import { placeVisuals, toMarkdownDoc, toHtmlDoc, toText, toTavern, toOoba, toOfficialJson, exportName } from '../extension/src/domain/export.js';
import { planHandoff } from '../extension/src/domain/chatgpt.js';

const msg = (id, role, parts, extra = {}) => ({ id, author: { role }, create_time: extra.t ?? 1700000000, recipient: 'all', metadata: {}, content: { content_type: 'text', parts } });
function conversation() {
  const nodes = [['root', null, null], ['u1', 'root', msg('u1', 'user', ['Draw the flow'])], ['a1', 'u1', msg('a1', 'assistant', ['Here it is:\n\n```mermaid\ngraph TD; A-->B\n```\n\nDone.'])],
    ['u2', 'a1', msg('u2', 'user', ['Thanks'])], ['a2', 'u2', msg('a2', 'assistant', ['You are welcome.'])]];
  const mapping = {};
  for (const [id, parent, message] of nodes) mapping[id] = { id, parent, children: [], message };
  for (const n of Object.values(mapping)) if (n.parent) mapping[n.parent].children.push(n.id);
  return { title: 'Flow: A/B?', id: 'c1', current_node: 'a2', mapping, default_model_slug: 'gpt-5' };
}

const model = (turns, files = []) => ({ provider: { id: 'chatgpt', name: 'ChatGPT' }, title: 'Flow', url: 'https://chatgpt.com/c/c1', model: 'gpt-5', exported: new Date(Date.UTC(2026, 11, 18, 9, 5)), turns, files });

test('given ChatGPT data, then each turn keeps the ids of its messages', () => {
  const { turns } = planHandoff(conversation());
  assert.deepEqual(turns.map((t) => t.ids), [['u1'], ['a1'], ['u2'], ['a2']]);
});

test('markdown renders the usual blocks and escapes HTML', () => {
  const html = renderMarkdown('# T\n\nA **b** _i_ `c<d>` [l](https://x.y)\n\n- one\n- two\n\n1. a\n2. b\n\n> q\n\n| h | i |\n|---|---|\n| 1 | 2 |\n\n```js\nx < 1\n```\n\n---\n<script>');
  for (const part of ['<h1>T</h1>', '<strong>b</strong>', '<em>i</em>', '<code>c&lt;d&gt;</code>', '<a href="https://x.y">l</a>', '<ul><li>one</li><li>two</li></ul>',
    '<ol><li>a</li><li>b</li></ol>', '<blockquote><p>q</p></blockquote>', '<th>h</th>', '<td>2</td>', '<pre><code class="language-js">x &lt; 1</code></pre>', '<hr>', '&lt;script&gt;']) {
    assert.ok(html.includes(part), `${part} in ${html}`);
  }
});

test('markdown never makes a javascript: link', () => {
  assert.ok(!renderMarkdown('[x](javascript:alert(1))').includes('href="javascript'));
});

test('given a visual after a paragraph followed by a diagram fence, then it goes after the fence', () => {
  const turns = [{ role: 'user', text: 'Draw the flow', ids: ['u1'] }, { role: 'assistant', text: 'Here it is:\n\n```mermaid\ngraph TD; A-->B\n```\n\nDone.', ids: ['a1'] }];
  const [, a] = placeVisuals(turns, [{ name: 'visual-1.png', ids: ['a1'], order: 0, before: 'Here it is:' }]);
  assert.equal(a.text, 'Here it is:\n\n```mermaid\ngraph TD; A-->B\n```\n\n[visual: visual-1.png]\n\nDone.');
});

test('given a visual whose text before it matches inside markup, then it follows that block', () => {
  const turns = [{ role: 'assistant', text: 'The **sales** grew.\nA lot.\n\nNext part.', ids: ['x'] }];
  const [t] = placeVisuals(turns, [{ name: 'v.png', ids: ['x'], order: 0, before: 'The sales grew. A lot.' }]);
  assert.equal(t.text, 'The **sales** grew.\nA lot.\n\n[visual: v.png]\n\nNext part.');
});

test('given no id match, then the visual goes to the assistant turn at its position, else the last turn, at its end', () => {
  const turns = [{ role: 'user', text: 'q', ids: [] }, { role: 'assistant', text: 'one', ids: [] }, { role: 'user', text: 'q2', ids: [] }, { role: 'assistant', text: 'two', ids: [] }];
  const out = placeVisuals(turns, [{ name: 'a.png', ids: ['zz'], order: 1, before: 'nothing like it' }, { name: 'b.png', ids: [], order: 7, before: '' }]);
  assert.equal(out[3].text, 'two\n\n[visual: a.png]\n\n[visual: b.png]');
  assert.equal(out[1].text, 'one');
});

test('markdown export links images, visuals and files into files/', () => {
  const md = toMarkdownDoc(model([{ role: 'user', text: 'see [attached file: a.pdf]' }, { role: 'assistant', text: '[image: c.png]\n[visual: visual-1.png]\n[file not available: gone.csv]' }],
    [{ name: 'a.pdf' }, { name: 'c.png', image: true }, { name: 'visual-1.png', image: true }]));
  assert.ok(md.startsWith('# Flow\n'));
  assert.ok(md.includes('https://chatgpt.com/c/c1') && md.includes('gpt-5') && md.includes('2026-12-18 09:05 UTC'));
  assert.ok(md.includes('## You\n\nsee [a.pdf](files/a.pdf)'));
  assert.ok(md.includes('## ChatGPT\n\n![c.png](files/c.png)\n![visual-1.png](files/visual-1.png)\n[file not available: gone.csv]'));
});

test('html export is one file with images embedded and files as downloads', () => {
  const html = toHtmlDoc(model([{ role: 'assistant', text: '[visual: v.png] and [generated file: d.csv]' }],
    [{ name: 'v.png', image: true, type: 'image/png', b64: 'AAAA' }, { name: 'd.csv', type: 'text/csv', b64: 'YQ==' }]));
  assert.ok(html.startsWith('<!DOCTYPE html>'));
  assert.ok(html.includes('<img alt="v.png" src="data:image/png;base64,AAAA">'));
  assert.ok(html.includes('<a download="d.csv" href="data:text/csv;base64,YQ==">d.csv</a>'));
  assert.ok(html.includes('<title>Flow</title>'));
  const sized = toHtmlDoc(model([{ role: 'assistant', text: '[visual: w.png]' }], [{ name: 'w.png', image: true, type: 'image/png', b64: 'AA', width: 300 }]));
  assert.ok(sized.includes('src="data:image/png;base64,AA" style="width:300px">'), 'a visual keeps its size on the page');
});

test('text export names the speakers and replaces pictures', () => {
  assert.equal(toText(model([{ role: 'user', text: 'hi [image: a.png]' }, { role: 'assistant', text: 'ok [visual: v.png]' }])), 'You:\nhi [image]\n\nChatGPT:\nok [image]');
});

test('SillyTavern and text-generation-webui formats follow chatgpt-exporter', () => {
  const lines = toTavern(conversation()).trim().split('\n').map((l) => JSON.parse(l));
  assert.deepEqual(lines[0], { user_name: 'You', character_name: 'Assistant' });
  assert.deepEqual(lines[1], { name: 'You', is_user: true, is_name: false, send_date: 1700000000, mes: 'Draw the flow', swipes: ['Draw the flow'], swipe_id: 0 });
  assert.equal(lines[2].name, 'Assistant');
  assert.equal(lines.length, 5);
  const ooba = JSON.parse(toOoba(conversation()));
  assert.deepEqual(ooba.internal.map((p) => p[0]), ['Draw the flow', 'Thanks']);
  assert.deepEqual(ooba.visible, ooba.internal);
  assert.deepEqual(JSON.parse(toOfficialJson([conversation()]))[0].id, 'c1');
});

test('file names carry provider, a cleaned title and the time', () => {
  const d = new Date(Date.UTC(2026, 11, 18, 9, 5));
  assert.equal(exportName({ provider: { id: 'chatgpt' }, title: 'Flow: A/B? über' }, 'md', d), 'chatgpt-Flow-A-B-ber-2026-12-18-0905.md');
  assert.equal(exportName({ provider: { id: 'claude' }, title: '' }, 'html', d), 'claude-2026-12-18-0905.html');
  assert.equal(exportName({ provider: { id: 'chatgpt' }, title: 'x'.repeat(99) }, 'md', d).length, 'chatgpt-'.length + 60 + '-2026-12-18-0905.md'.length);
});
