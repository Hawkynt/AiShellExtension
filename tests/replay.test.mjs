// Replay steps and replay messages (spec §8).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stepsFromTurns, replayMessage } from '../extension/src/domain/replay.js';
import { MAX_DIRECT_FILES } from '../extension/src/domain/transcript.js';

test('screen turns become steps: consecutive turns of one role merge, a trailing question has no answer', () => {
  assert.deepEqual(stepsFromTurns([
    { role: 'assistant', text: 'Hello, how can I help?' },
    { role: 'user', text: 'Q1' }, { role: 'user', text: 'more' },
    { role: 'assistant', text: 'A1' }, { role: 'assistant', text: 'A1b' },
    { role: 'user', text: 'Q2' },
  ]), [
    { question: '', uploads: [], answer: 'Hello, how can I help?', code: [], pictures: [] },
    { question: 'Q1\n\nmore', uploads: [], answer: 'A1\n\nA1b', code: [], pictures: [] },
    { question: 'Q2', uploads: [], answer: '', code: [], pictures: [] },
  ]);
});

const fetched = (name, image = false) => ({ name, type: image ? 'image/png' : 'text/csv', b64: 'AAAA', image });

test('a step with an answer and code asks to run the code and reproduce the answer, files attached', () => {
  const step = { question: 'Chart it', uploads: ['data.csv'], answer: 'Here ![c](sandbox:/mnt/data/c.png)', code: ['import a', 'plot()'], pictures: [] };
  const m = replayMessage(step, { n: 2, total: 5, files: [fetched('data.csv')] });
  assert.match(m.text, /^Chart it\n\n---\nRestoring an earlier conversation, step 2 of 5\./);
  assert.match(m.text, /run the attached code-2\.py/i);
  assert.match(m.text, /reproduc\w* the attached answer-2\.md exactly/i);
  assert.deepEqual(m.files.map((f) => f.name), ['data.csv', 'answer-2.md', 'code-2.py']);
  assert.equal(m.files[1].content, 'Here ![c](sandbox:/mnt/data/c.png)');
  assert.equal(m.files[2].content, 'import a\n\nplot()\n');
  assert.equal(m.files[1].type, 'text/markdown');
});

test('a step with only pictures asks to show them', () => {
  const m = replayMessage({ question: 'Draw a cat.', uploads: [], answer: '', code: [], pictures: ['cat.png'] }, { n: 3, total: 3, files: [fetched('cat.png', true)] });
  assert.match(m.text, /show the attached picture cat\.png/i);
  assert.doesNotMatch(m.text, /answer-3\.md|code-3/);
  assert.deepEqual(m.files.map((f) => f.name), ['cat.png']);
});

test('a question without an answer is sent as it was', () => {
  const m = replayMessage({ question: 'Last question', uploads: ['x.csv'], answer: '', code: [], pictures: [] }, { n: 4, total: 4, files: [fetched('x.csv')] });
  assert.equal(m.text, 'Last question');
  assert.deepEqual(m.files.map((f) => f.name), ['x.csv']);
});

test('files that could not be copied are named', () => {
  const m = replayMessage({ question: 'Q', uploads: ['big.mp4'], answer: 'A', code: [], pictures: [] }, { n: 1, total: 1, files: [], missing: ['big.mp4'] });
  assert.match(m.text, /could not be copied: big\.mp4/);
  assert.deepEqual(m.files.map((f) => f.name), ['answer-1.md']);
});

test('more files than fit go into more-files.zip', () => {
  const uploads = Array.from({ length: 12 }, (_, i) => `f${i}.csv`);
  const m = replayMessage({ question: 'Q', uploads, answer: 'A', code: [], pictures: [] }, { n: 1, total: 1, files: uploads.map((u) => fetched(u)) });
  assert.equal(m.files.length, MAX_DIRECT_FILES);
  assert.equal(m.files.at(-1).name, 'more-files.zip');
  assert.ok(m.files.some((f) => f.name === 'answer-1.md'), 'the answer always goes in directly');
});
