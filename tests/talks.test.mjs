// Talks with online AIs and the reader (spec §11): services, the talk model, its commands and the
// HTML -> Markdown reading of an answer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { h } from './fakedom.mjs';
import { SERVICES, startUrl, onService, readerUrl, readerTarget, parseReader, firstPromptMax } from '../extension/src/domain/services.js';
import { aboutPrompt, readerPage, newTalk, withTurn, placeAnswer, summary, talkMarkdown, contextPrompt, talkModel, page, TITLE_MAX } from '../extension/src/domain/talks.js';
import { validate, deadline, describe } from '../extension/src/domain/commands.js';

// ---------------------------------------------------------------------------------------------------
// Services

test('the services are the ones the spec names', () => {
  assert.deepEqual(Object.keys(SERVICES), ['chatgpt', 'claude', 'gemini', 'google', 'bing', 'jina']);
});

test('every chat service names how to enter, send, see it busy and read the answer', () => {
  for (const [id, s] of Object.entries(SERVICES)) {
    assert.equal(s.id, id);
    assert.ok(s.name, `${id} has a name`);
    if (s.reader) continue;
    for (const k of ['composer', 'send', 'answer']) assert.ok(s.selectors[k], `${id}.${k}`);
    assert.ok(s.selectors.busy !== undefined, `${id} says what busy looks like (may be empty)`);
    assert.ok(s.hosts.length, `${id} has hosts`);
  }
});

test('given a new talk, then each service starts where the spec says', () => {
  assert.equal(startUrl(SERVICES.chatgpt, 'hi'), 'https://chatgpt.com/?temporary-chat=true');
  assert.equal(startUrl(SERVICES.claude, 'hi'), 'https://claude.ai/new?incognito');
  assert.equal(startUrl(SERVICES.gemini, 'hi'), 'https://gemini.google.com/app');
  assert.equal(startUrl(SERVICES.google, 'a & b?'), 'https://www.google.com/search?udm=50&q=a+%26+b%3F');
  assert.equal(startUrl(SERVICES.bing, 'a b'), 'https://www.bing.com/copilotsearch?q=a+b');
  assert.ok(SERVICES.gemini.selectors.temporary, 'gemini switches its temporary chat on');
});

test('the first prompt of google and bing travels in the address, so it is kept short', () => {
  assert.equal(firstPromptMax(SERVICES.google), 1800);
  assert.equal(firstPromptMax(SERVICES.bing), 1800);
  assert.equal(firstPromptMax(SERVICES.chatgpt), 12000);
});

test('a service tab still counts while it is on the service', () => {
  assert.equal(onService(SERVICES.chatgpt, 'https://chatgpt.com/c/123'), true);
  assert.equal(onService(SERVICES.bing, 'https://www.bing.com/copilotsearch?q=x'), true);
  assert.equal(onService(SERVICES.claude, 'https://evil.example/claude.ai'), false);
  assert.equal(onService(SERVICES.google, 'not a url'), false);
});

test('the reader reads through r.jina.ai and splits title, source and Markdown', () => {
  assert.equal(readerUrl('https://example.org/a?b=1'), 'https://r.jina.ai/https://example.org/a?b=1');
  const r = parseReader('Title: Example Domain\n\nURL Source: https://example.org/\n\nMarkdown Content:\n# Example\n\nText.\n', 'https://example.org');
  assert.deepEqual(r, { title: 'Example Domain', url: 'https://example.org/', markdown: '# Example\n\nText.' });
  assert.deepEqual(parseReader('# Just markdown', 'https://x.y/'), { title: '', url: 'https://x.y/', markdown: '# Just markdown' });
  const cached = 'Title: Example Domain\n\nURL Source: https://example.org/\n\nPublished Time: Mon, 21 Dec 2026 18:01:55 GMT\n\nWarning: This is a cached snapshot of the original page, consider retry with caching opt-out.\n\nMarkdown Content:\nBody.';
  assert.deepEqual(parseReader(cached, 'https://example.org'), { title: 'Example Domain', url: 'https://example.org/', markdown: 'Body.' });
});

// ---------------------------------------------------------------------------------------------------
// The talk model

const T0 = Date.UTC(2026, 11, 22, 9, 0);

test('a talk takes its title from the first prompt', () => {
  let t = newTalk('bing', { id: 't1', now: T0 });
  assert.deepEqual(t, { id: 't1', service: 'bing', title: '', url: '', created: T0, updated: T0, turns: [], visuals: 0 });
  t = withTurn(t, 'user', `  What is ${'x'.repeat(200)}  `, { now: T0 + 1 });
  assert.equal(t.title.length, TITLE_MAX);
  assert.ok(t.title.endsWith('…'));
  t = withTurn(t, 'assistant', 'Answer', { now: T0 + 2, url: 'https://www.bing.com/copilotsearch?q=x' });
  assert.equal(t.turns.length, 2);
  assert.equal(t.url, 'https://www.bing.com/copilotsearch?q=x');
  assert.equal(t.updated, T0 + 2);
  assert.deepEqual(summary(t), { id: 't1', service: 'bing', title: t.title, turns: 2, updated: T0 + 2 });
});

test('an answer\'s visuals are named per talk and placed after the text before them', () => {
  const t = { ...newTalk('chatgpt', { id: 'ab12', now: T0 }), visuals: 2 };
  const r = placeAnswer(t, 'Intro.\n\nThe chart:\n\nEnd.', [{ b64: 'AAA', before: 'Intro. The chart:' }, { b64: 'BBB', before: '' }]);
  assert.equal(r.text, 'Intro.\n\nThe chart:\n\n[visual: ab12-3.png]\n\nEnd.\n\n[visual: ab12-4.png]');
  assert.deepEqual(r.visuals, [{ name: 'ab12-3.png', b64: 'AAA' }, { name: 'ab12-4.png', b64: 'BBB' }]);
  assert.equal(r.count, 4);
});

test('a talk reads as Markdown, one section per turn, named after the service', () => {
  let t = newTalk('google', { id: 't2', now: T0 });
  t = withTurn(t, 'user', 'Hi', { now: T0 });
  t = withTurn(t, 'assistant', 'Hello **you**', { now: T0, url: 'https://www.google.com/search?q=Hi' });
  assert.equal(talkMarkdown(t), '# Hi\n\n- Service: Google AI Mode\n- Source: https://www.google.com/search?q=Hi\n\n## You\n\nHi\n\n## Google AI Mode\n\nHello **you**\n');
});

test('a new service tab gets the earlier turns ahead of the prompt, newest first kept', () => {
  let t = newTalk('chatgpt', { id: 't3', now: T0 });
  t = withTurn(t, 'user', 'old question '.repeat(50), { now: T0 });
  t = withTurn(t, 'assistant', 'recent answer', { now: T0 });
  const p = contextPrompt(t, 'And now?', 12000);
  assert.match(p, /^Earlier in this conversation:\n\n## You\n\nold question/);
  assert.match(p, /## ChatGPT\n\nrecent answer\n\n---\n\nAnd now\?$/);
  const short = contextPrompt(t, 'And now?', 200);
  assert.ok(short.length <= 200, `${short.length} <= 200`);
  assert.match(short, /recent answer/);
  assert.doesNotMatch(short, /old question/);
  assert.equal(contextPrompt(newTalk('chatgpt', { id: 'x', now: T0 }), 'Hi', 100), 'Hi');
});

test('a talk becomes an export model, its visuals as image files', () => {
  let t = newTalk('claude', { id: 't4', now: T0 });
  t = withTurn(t, 'user', 'Draw', { now: T0 });
  t = withTurn(t, 'assistant', 'Here:\n\n[visual: t4-1.png]', { now: T0, visuals: [{ name: 't4-1.png', b64: 'QUJD' }] });
  const m = talkModel(t, new Date(T0));
  assert.deepEqual(m.provider, { id: 'claude', name: 'Claude' });
  assert.equal(m.title, 'Draw');
  assert.deepEqual(m.turns, [{ role: 'user', text: 'Draw' }, { role: 'assistant', text: 'Here:\n\n[visual: t4-1.png]' }]);
  assert.deepEqual(m.files, [{ name: 't4-1.png', image: true, type: 'image/png', b64: 'QUJD' }]);
  assert.equal(m.conversation, null);
});

test('talks are listed 50 at a time', () => {
  const all = Array.from({ length: 120 }, (_, i) => ({ id: `t${i}` }));
  assert.deepEqual(page(all, 100).items.map((x) => x.id), all.slice(100).map((x) => x.id));
  assert.equal(page(all, 0).items.length, 50);
  assert.equal(page(all, 0).total, 120);
});

// ---------------------------------------------------------------------------------------------------
// Commands (spec §5)

test('given an ask, then it needs a prompt and a known service or a talk', () => {
  assert.equal(validate({ cmd: 'ask', service: 'bing' }), 'ask needs prompt');
  assert.equal(validate({ cmd: 'ask', prompt: 'hi' }), 'ask needs one of service, talk');
  assert.equal(validate({ cmd: 'ask', prompt: 'hi', service: 'copilot' }), 'ask: unknown service copilot (chatgpt, claude, gemini, google, bing, jina)');
  assert.equal(validate({ cmd: 'ask', prompt: 'hi', service: 'bing', wait: '5' }), 'ask: wait must be a number');
  assert.equal(validate({ cmd: 'ask', prompt: 'hi', service: 'bing' }), null);
  assert.equal(validate({ cmd: 'ask', prompt: 'more', talk: 't1', wait: 1000 }), null);
  assert.equal(validate({ cmd: 'talk' }), 'talk needs talk');
  assert.equal(validate({ cmd: 'talks', offset: 50 }), null);
  assert.equal(validate({ cmd: 'reader' }), 'reader needs url');
  assert.equal(validate({ cmd: 'reader', url: 'https://example.org' }), null);
});

test('an ask may take its wait plus 15 s, the reader a minute', () => {
  assert.equal(deadline({ cmd: 'ask', prompt: 'x', service: 'bing' }), 65000);
  assert.equal(deadline({ cmd: 'ask', prompt: 'x', service: 'bing', wait: 5000 }), 20000);
  assert.equal(deadline({ cmd: 'reader', url: 'https://x.y' }), 60000);
  assert.equal(deadline({ cmd: 'talks' }), 30000);
});

test('the step log names the prompt of an ask', () => {
  assert.equal(describe({ cmd: 'ask', service: 'bing', prompt: 'Who won?' }), 'ask Who won?');
});

// ---------------------------------------------------------------------------------------------------
// Answer -> Markdown (src/page/markdownify.js)

function markdown(el) {
  const ctx = {};
  ctx.globalThis = ctx;
  vm.runInNewContext(readFileSync(new URL('../extension/src/page/markdownify.js', import.meta.url), 'utf8'), ctx);
  return ctx.__aishellMarkdown(el);
}

test('given headings, paragraphs and emphasis, then they come out as Markdown', () => {
  const md = markdown(h('div', {},
    h('h2', {}, 'Planets'),
    h('p', {}, 'The ', h('strong', {}, 'largest'), ' is ', h('em', {}, 'Jupiter'), ', see ', h('a', { href: 'https://nasa.gov/' }, 'NASA'), '.'),
    h('p', {}, 'Use ', h('code', {}, 'a*b'), ' and ', h('del', {}, 'not this'), '.')));
  assert.equal(md, '## Planets\n\nThe **largest** is *Jupiter*, see [NASA](https://nasa.gov/).\n\nUse `a*b` and ~~not this~~.');
});

test('given a table, then it becomes a GFM table', () => {
  const md = markdown(h('div', {}, h('table', {},
    h('thead', {}, h('tr', {}, h('th', {}, 'Planet'), h('th', {}, 'Diameter'))),
    h('tbody', {}, h('tr', {}, h('td', {}, 'Earth'), h('td', {}, '12,742 km')), h('tr', {}, h('td', {}, 'A|B'), h('td', {}, '1'))))));
  assert.equal(md, '| Planet | Diameter |\n| --- | --- |\n| Earth | 12,742 km |\n| A\\|B | 1 |');
});

test('given nested and task lists, then they keep their structure', () => {
  const md = markdown(h('div', {},
    h('ul', {}, h('li', {}, 'one', h('ul', {}, h('li', {}, 'inner'))), h('li', {}, h('input', { type: 'checkbox', checked: '' }), ' done')),
    h('ol', {}, h('li', {}, 'first'), h('li', {}, 'second'))));
  assert.equal(md, '- one\n  - inner\n- [x] done\n\n1. first\n2. second');
});

test('given a code block with a header and a copy button, then only the code is fenced with its language', () => {
  const md = markdown(h('div', {},
    h('pre', {}, h('div', {}, 'python', h('button', {}, 'Copy')), h('code', { class: 'language-python' }, 'print("hi")\n'))));
  assert.equal(md, '```python\nprint("hi")\n```');
});

test('given quotes, rules, images and page controls, then controls and icons are left out', () => {
  const md = markdown(h('div', {},
    h('blockquote', {}, h('p', {}, 'quoted'), h('p', {}, 'twice')),
    h('hr', {}),
    h('p', {}, h('img', { src: 'https://x.y/a.png', alt: 'chart' })),
    h('button', {}, 'Copy'), h('span', { class: 'sr-only' }, 'ChatGPT said:'), h('svg', {}, 'icon'),
    h('p', {}, 'end')));
  assert.equal(md, '> quoted\n>\n> twice\n\n---\n\n![chart](https://x.y/a.png)\n\nend');
});

test('given a prompt to the reader, when its address is taken, then URLs, bare hosts and an empty prompt resolve and other text is refused', () => {
  assert.equal(readerTarget('https://example.org/a?b=1'), 'https://example.org/a?b=1');
  assert.equal(readerTarget('  example.org/page  '), 'https://example.org/page');
  assert.equal(readerTarget('', 'https://news.example/x'), 'https://news.example/x');
  assert.equal(readerTarget('   '), null);
  assert.equal(readerTarget('what is this page about?', 'https://news.example/x'), null);
  assert.equal(readerTarget('summarize it'), null);
  assert.equal(readerTarget('ftp://example.org/file'), null);
});

test('given a page read through the reader, when an AI is asked about it, then the page goes along, shortened to fit', () => {
  const page = { title: 'Release notes', url: 'https://example.org/notes', markdown: '# Release notes\n\nVersion 2 adds talks.' };
  const a = aboutPrompt(page, 'What is new?', 12000);
  assert.equal(a.send, 'About the web page "Release notes" (https://example.org/notes):\n\n# Release notes\n\nVersion 2 adds talks.\n\n---\n\nWhat is new?');
  assert.equal(a.shown, 'What is new?');
  const long = aboutPrompt({ ...page, markdown: 'x'.repeat(20000) }, 'Summary?', 12000);
  assert.ok(long.send.length <= 12000, `fits: ${long.send.length}`);
  assert.ok(long.send.includes('[… page shortened]') && long.send.endsWith('---\n\nSummary?'));
});

test('given a service that takes its first message in the address, when asked about a page, then only the address and the question go', () => {
  const page = { title: 'Release notes', url: 'https://example.org/notes', markdown: 'y'.repeat(5000) };
  assert.equal(aboutPrompt(page, 'What is new?', 1800, { withPage: false }).send, 'About https://example.org/notes: What is new?');
});

test('given a page without a title, when asked about, then the address names it', () => {
  assert.ok(aboutPrompt({ title: '', url: 'https://example.org/', markdown: 'z' }, 'Q', 12000).send.startsWith('About the web page "https://example.org/" (https://example.org/):'));
});

test('given a reader talk continued with an AI, when written as Markdown, then each answer keeps the name of its service', () => {
  let t = newTalk('jina', { id: 'r2', now: 1 });
  t = withTurn(t, 'user', 'https://example.org/', { now: 2 });
  t = withTurn(t, 'assistant', '# Example Domain', { now: 3, url: 'https://example.org/' });
  t = { ...t, service: 'chatgpt' };
  t = withTurn(t, 'user', 'What is it for?', { now: 4 });
  t = withTurn(t, 'assistant', 'Documentation examples.', { now: 5 });
  assert.equal(t.turns[1].service, 'jina');
  assert.equal(t.turns[3].service, 'chatgpt');
  const md = talkMarkdown(t);
  assert.ok(md.includes('## jina.ai reader\n\n# Example Domain') && md.includes('## ChatGPT\n\nDocumentation examples.'), md);
});

test('given a reader talk, when its page is taken, then the last read page with its title comes back', () => {
  let t = newTalk('jina', { id: 'r1', now: 1 });
  assert.equal(readerPage(t), null);
  t = withTurn(t, 'user', 'https://example.org/', { now: 2 });
  t = withTurn(t, 'assistant', '# Example Domain\n\nText.', { now: 3, url: 'https://example.org/' });
  assert.deepEqual(readerPage(t), { title: 'Example Domain', url: 'https://example.org/', markdown: '# Example Domain\n\nText.' });
});
