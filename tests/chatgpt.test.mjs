// Rich ChatGPT handoff (spec §8): reading ChatGPT's conversation data into turns and assets.
// The fixture follows the data shapes chatgpt-exporter (MIT) documents for /backend-api/conversation/<id>.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { conversationIdFromUrl, planHandoff, markMissing, planReplay } from '../extension/src/domain/chatgpt.js';
import { handoffPrompt, MAX_DIRECT_FILES } from '../extension/src/domain/transcript.js';
import { storedZip } from '../extension/src/domain/zip.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const msg = (id, role, content, extra = {}) => ({ id, author: { role, name: extra.name }, content, recipient: extra.recipient ?? 'all', metadata: extra.metadata ?? {} });
const text = (...parts) => ({ content_type: 'text', parts });

function conversation() {
  const nodes = [
    ['root', null, null],
    ['sys', 'root', msg('sys', 'system', text(''), { metadata: { is_visually_hidden_from_conversation: true } })],
    ['u1', 'sys', msg('u1', 'user', { content_type: 'multimodal_text', parts: [
      { content_type: 'image_asset_pointer', asset_pointer: 'sediment://file_img1' }, 'What is in this photo and the PDF?'] },
    { metadata: { attachments: [{ id: 'file_img1', name: 'holiday.jpg', mime_type: 'image/jpeg' }, { id: 'file_pdf', name: 'report.pdf', mime_type: 'application/pdf' }] } })],
    ['ctx', 'u1', msg('ctx', 'tool', text('extracted pdf text'), { name: 'myfiles_browser', metadata: { command: 'context_stuff' } })],
    ['th', 'ctx', msg('th', 'assistant', { content_type: 'thoughts', thoughts: [] })],
    ['a1', 'th', msg('a1', 'assistant', text('A beach. The PDF is a sales report.'))],
    // an edited question: the old branch must not appear
    ['u2old', 'a1', msg('u2old', 'user', text('old question'))],
    ['u2', 'a1', msg('u2', 'user', text('Chart the sales and give me a CSV.'))],
    ['code', 'u2', msg('code', 'assistant', { content_type: 'code', text: 'plot()' }, { recipient: 'python' })],
    ['out', 'code', msg('out', 'tool', { content_type: 'execution_output', text: '' }, { name: 'python', metadata: { aggregate_result: { messages: [{ message_type: 'image', image_url: 'file-service://file_chart' }] } } })],
    ['a2', 'out', msg('a2', 'assistant', text('Here is the chart ![chart](sandbox:/mnt/data/sales%20chart.png) and [the CSV](sandbox:/mnt/data/sales.csv).'))],
    ['u3', 'a2', msg('u3', 'user', text('Draw a cat.'))],
    ['gen', 'u3', msg('gen', 'tool', { content_type: 'multimodal_text', parts: [{ content_type: 'image_asset_pointer', asset_pointer: 'sediment://file_cat' }] }, { name: 'image_gen' })],
    ['a3', 'gen', msg('a3', 'assistant', text(''))],
  ];
  const mapping = {};
  for (const [id, parent, message] of nodes) mapping[id] = { id, parent, children: [], message };
  for (const n of Object.values(mapping)) if (n.parent) mapping[n.parent].children.push(n.id);
  return { title: 'Test', current_node: 'a3', mapping };
}

test('the conversation id is read from a ChatGPT chat URL', () => {
  assert.equal(conversationIdFromUrl('https://chatgpt.com/c/6b16efac-0b8c-83ed-bde6-2f8193f57861?temporary-chat=true'), '6b16efac-0b8c-83ed-bde6-2f8193f57861');
  assert.equal(conversationIdFromUrl('https://chatgpt.com/g/g-abc/c/123-abc'), '123-abc');
  assert.equal(conversationIdFromUrl('https://chatgpt.com/?temporary-chat=true'), null);
});

test('the current branch becomes turns with markers where images and files were', () => {
  const { turns } = planHandoff(conversation());
  assert.deepEqual(turns.map(({ role, text }) => ({ role, text })), [
    { role: 'user', text: '[image: holiday.jpg]\nWhat is in this photo and the PDF?\n[attached file: report.pdf]' },
    { role: 'assistant', text: 'A beach. The PDF is a sales report.' },
    { role: 'user', text: 'Chart the sales and give me a CSV.' },
    { role: 'assistant', text: '[image: image.png]\n\nHere is the chart [image: sales chart.png] and [generated file: sales.csv].' },
    { role: 'user', text: 'Draw a cat.' },
    { role: 'assistant', text: '[image: image-2.png]' },
  ]);
});

test('every image and file becomes one asset with a unique name and where to download it', () => {
  const { assets } = planHandoff(conversation());
  assert.deepEqual(assets, [
    { name: 'holiday.jpg', image: true, kind: 'file', fileId: 'file_img1' },
    { name: 'report.pdf', image: false, kind: 'file', fileId: 'file_pdf' },
    { name: 'image.png', image: true, kind: 'file', fileId: 'file_chart' },
    { name: 'sales chart.png', image: true, kind: 'sandbox', messageId: 'a2', path: '/mnt/data/sales chart.png' },
    { name: 'sales.csv', image: false, kind: 'sandbox', messageId: 'a2', path: '/mnt/data/sales.csv' },
    { name: 'image-2.png', image: true, kind: 'file', fileId: 'file_cat' },
  ]);
});

test('without current_node the branch ends at a leaf; a broken tree gives what it has', () => {
  const c = conversation();
  delete c.current_node;
  c.mapping.u2old.children = [];
  assert.ok(planHandoff(c).turns.length >= 2);
  assert.deepEqual(planHandoff({ mapping: {} }), { turns: [], assets: [] });
});

test('the replay has one step per question, with its uploads, the answer\'s original text, its code and pictures', () => {
  const { steps, assets } = planReplay(conversation());
  assert.deepEqual(steps, [
    { question: 'What is in this photo and the PDF?', uploads: ['holiday.jpg', 'report.pdf'], answer: 'A beach. The PDF is a sales report.', code: [], pictures: [] },
    { question: 'Chart the sales and give me a CSV.', uploads: [], answer: 'Here is the chart ![chart](sandbox:/mnt/data/sales%20chart.png) and [the CSV](sandbox:/mnt/data/sales.csv).', code: ['plot()'], pictures: [] },
    { question: 'Draw a cat.', uploads: [], answer: '', code: [], pictures: ['image.png'] },
  ]);
  assert.deepEqual(assets, [
    { name: 'holiday.jpg', image: true, kind: 'file', fileId: 'file_img1' },
    { name: 'report.pdf', image: false, kind: 'file', fileId: 'file_pdf' },
    { name: 'image.png', image: true, kind: 'file', fileId: 'file_cat' },
  ]);
});

test('a code chart without its code in the step becomes a picture', () => {
  const c = conversation();
  c.mapping.code.message.content.text = undefined;
  c.mapping.code.message.recipient = 'all';
  c.mapping.code.message.content = { content_type: 'text', parts: [''] };
  const step = planReplay(c).steps[1];
  assert.deepEqual(step.code, []);
  assert.deepEqual(step.pictures, ['image.png']);
});

const turns = [{ role: 'user', text: 'see [image: a.png]' }, { role: 'assistant', text: 'ok' }];
const file = (name, image = false) => ({ name, type: image ? 'image/png' : 'text/csv', b64: 'AAAA', image });

test('a handoff with assets pastes them and says so', () => {
  const h = handoffPrompt(turns, { provider: 'ChatGPT', attachments: [file('a.png', true)] });
  assert.match(h.text, /attached/);
  assert.deepEqual(h.files.map((f) => f.name), ['a.png']);
});

test('more files than fit go into more-files.zip, images first', () => {
  const many = [file('x0.csv'), ...Array.from({ length: 12 }, (_, i) => file(`p${i}.png`, true))];
  const h = handoffPrompt(turns, { provider: 'ChatGPT', attachments: many });
  assert.equal(h.files.length, MAX_DIRECT_FILES);
  assert.deepEqual(h.files.slice(0, 3).map((f) => f.name), ['p0.png', 'p1.png', 'p2.png']);
  assert.equal(h.files.at(-1).name, 'more-files.zip');
  assert.match(h.text, /more-files\.zip/);
});

test('files that could not be fetched are named in the prompt', () => {
  const h = handoffPrompt(turns, { provider: 'ChatGPT', attachments: [], missing: ['big.mp4'] });
  assert.match(h.text, /could not be copied: big\.mp4/);
});

test('the stored zip is a valid archive', (t) => {
  const zip = storedZip([{ name: 'a.txt', bytes: new TextEncoder().encode('hello') }, { name: 'dir/b.bin', bytes: new Uint8Array([0, 255]) }]);
  let has7z = true; try { execFileSync('7z', ['i'], { stdio: 'ignore' }); } catch { has7z = false; }
  if (!has7z) return t.skip('7z not installed');
  const dir = mkdtempSync(join(tmpdir(), 'zip-'));
  try { writeFileSync(join(dir, 'x.zip'), zip); assert.match(execFileSync('7z', ['t', join(dir, 'x.zip')]).toString(), /Everything is Ok/); } finally { rmSync(dir, { recursive: true }); }
});

test('markers of assets that could not be fetched say so', () => {
  const t = [{ role: 'assistant', text: 'see [image: a.png], [generated file: b.csv] and [attached file: c.pdf]' }];
  assert.deepEqual(markMissing(t, ['a.png', 'c.pdf']), [{ role: 'assistant', text: 'see [file not available: a.png], [generated file: b.csv] and [file not available: c.pdf]' }]);
});
