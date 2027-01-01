// Domain behaviour (spec §5, §8): command validation, chat providers, transcripts and the handoff.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMMANDS, validate, describe, openProperties } from '../extension/src/domain/commands.js';
import { providerFor, PROVIDERS } from '../extension/src/domain/providers.js';
import { normalizeTurns, toMarkdown, handoffPrompt, exportFileName, HANDOFF_INLINE_LIMIT } from '../extension/src/domain/transcript.js';

test('every spec §5 command is known', () => {
  const spec = ['tabs', 'open', 'navigate', 'activate', 'back', 'forward', 'reload', 'close', 'screenshot',
    'inspect', 'outline', 'text', 'click', 'fill', 'type', 'select', 'press', 'scroll', 'wait', 'eval', 'upload',
    'chats', 'permanent', 'export', 'job', 'ask', 'talks', 'talk', 'reader', 'listen'];
  assert.deepEqual(Object.keys(COMMANDS).sort(), spec.sort());
});

test('given an unknown command, then validation names it', () => {
  assert.equal(validate({ cmd: 'format_c' }), 'unknown command format_c');
  assert.equal(validate({}), 'unknown command undefined');
});

test('given a command without a required argument, then validation says which', () => {
  assert.equal(validate({ cmd: 'navigate' }), 'navigate needs url');
  assert.equal(validate({ cmd: 'fill', selector: '#q' }), 'fill needs value');
  assert.equal(validate({ cmd: 'click' }), 'click needs one of selector, text');
  assert.equal(validate({ cmd: 'wait' }), 'wait needs one of selector, text, ms');
});

test('given an argument of the wrong type, then validation rejects it', () => {
  assert.equal(validate({ cmd: 'navigate', url: 5 }), 'navigate: url must be a string');
  assert.equal(validate({ cmd: 'wait', ms: '5' }), 'wait: ms must be a number');
  assert.equal(validate({ cmd: 'tabs', tab: 'other' }), 'tabs: tab must be "active", "agent" or a tab id');
});

test('given valid commands, then validation passes', () => {
  assert.equal(validate({ cmd: 'navigate', url: 'https://example.org', tab: 'agent' }), null);
  assert.equal(validate({ cmd: 'click', text: 'Sign in', tab: 12 }), null);
  assert.equal(validate({ cmd: 'wait', ms: 200 }), null);
  assert.equal(validate({ cmd: 'type', selector: 'div', value: 'hi', clear: true }), null);
  assert.equal(validate({ cmd: 'tabs', id: 3, timeout: 50 }), null, 'bridge bookkeeping fields are allowed');
});

test('the step log line prefers say, else the command and its main argument', () => {
  assert.equal(describe({ cmd: 'click', text: 'OK', say: 'confirming' }), 'confirming');
  assert.equal(describe({ cmd: 'navigate', url: 'https://a.b' }), 'navigate https://a.b');
  assert.equal(describe({ cmd: 'fill', selector: '#q', value: 'x' }), 'fill #q');
  assert.equal(describe({ cmd: 'tabs' }), 'tabs');
});

test('providers are recognized by host, temporary chats by URL', () => {
  const t = (u) => { const p = providerFor(u); return p && [p.id, p.isTemporary(new URL(u))]; };
  assert.deepEqual(t('https://chatgpt.com/?temporary-chat=true'), ['chatgpt', true]);
  assert.deepEqual(t('https://chatgpt.com/c/abc'), ['chatgpt', false]);
  assert.deepEqual(t('https://chat.openai.com/?temporary-chat=true'), ['chatgpt', true]);
  assert.deepEqual(t('https://claude.ai/new?incognito'), ['claude', true]);
  assert.deepEqual(t('https://claude.ai/chat/123'), ['claude', false]);
  assert.equal(providerFor('https://example.org/'), null);
  assert.equal(providerFor('not a url'), null);
  assert.equal(providerFor('https://evilchatgpt.com/'), null);
});

test('every provider names the selectors the page needs', () => {
  for (const p of PROVIDERS) {
    for (const k of ['turn', 'composer', 'send']) assert.ok(p.selectors[k], `${p.id}.${k}`);
    assert.ok(p.selectors.roleAttr || p.selectors.userTurn, `${p.id} can tell user from assistant`);
    assert.ok(p.selectors.userAnchor, `${p.id} has user anchors for the structural fallback`);
    assert.match(p.newChatUrl, /^https:\/\//);
  }
});

test('turns are trimmed, empty ones dropped, unknown roles rejected', () => {
  assert.deepEqual(normalizeTurns([
    { role: 'user', text: '  hi \n' }, { role: 'assistant', text: '' }, { role: 'system', text: 'x' },
    { role: 'assistant', text: 'hello' }]),
  [{ role: 'user', text: 'hi' }, { role: 'assistant', text: 'hello' }]);
});

const turns = [{ role: 'user', text: 'What is 2+2?' }, { role: 'assistant', text: '4.' }];

test('the transcript renders as Markdown with a section per turn', () => {
  const md = toMarkdown(turns, { provider: 'ChatGPT', date: new Date(Date.UTC(2026, 11, 7, 20, 5)) });
  assert.equal(md, '# ChatGPT conversation\n\n_Exported 2026-12-07 20:05 UTC._\n\n## User\n\nWhat is 2+2?\n\n## Assistant\n\n4.\n');
});

test('a short transcript is handed off inline', () => {
  const h = handoffPrompt(turns, { provider: 'Claude' });
  assert.deepEqual(h.files, []);
  assert.match(h.text, /earlier conversation/);
  assert.match(h.text, /## User\n\nWhat is 2\+2\?/);
  assert.match(h.text, /one-line acknowledgement/);
});

test('a long transcript is handed off as conversation.md', () => {
  const long = [{ role: 'user', text: 'x'.repeat(HANDOFF_INLINE_LIMIT + 1) }];
  const h = handoffPrompt(long, { provider: 'Claude' });
  assert.equal(h.files[0].name, 'conversation.md');
  assert.match(h.files[0].content, /## User/);
  assert.doesNotMatch(h.text, /xxxx/);
  assert.match(h.text, /conversation\.md/);
});

test('export file names carry provider and minute', () => {
  assert.equal(exportFileName('chatgpt', new Date(Date.UTC(2026, 0, 2, 3, 4))), 'chatgpt-2026-01-02-0304.md');
});


test('every provider says how to tell a reply is running and that one exists, for the replay', () => {
  for (const p of Object.values(PROVIDERS)) {
    assert.ok(p.selectors.stop, `${p.id} has a stop control selector`);
    assert.ok(p.selectors.answer, `${p.id} has an answer selector`);
  }
});

test('every command has a deadline so a stuck browser API cannot stop the port', async () => {
  const { deadline } = await import('../extension/src/domain/commands.js');
  assert.equal(deadline({ cmd: 'screenshot' }), 10000);
  assert.equal(deadline({ cmd: 'navigate', url: 'https://a.b' }), 60000);
  assert.equal(deadline({ cmd: 'click', text: 'OK' }), 20000);
  assert.equal(deadline({ cmd: 'wait', selector: '#x', timeout: 45000 }), 55000);
  assert.equal(deadline({ cmd: 'wait', ms: 3000 }), 13000);
  assert.equal(deadline({ cmd: 'tabs' }), 30000);
  assert.equal(deadline({ cmd: 'chats' }), 60000);
  assert.equal(deadline({ cmd: 'export', format: 'html' }), 30000, 'a job only has to start');
});

test('a command past its deadline answers an error naming it', async () => {
  const { withDeadline } = await import('../extension/src/domain/commands.js');
  const never = new Promise(() => {});
  assert.deepEqual(await withDeadline(never, { cmd: 'tabs' }, 20), { error: 'tabs did not finish within 0.02 s' });
  const shot = await withDeadline(never, { cmd: 'screenshot' }, 20);
  assert.match(shot.error, /^screenshot did not finish within 0\.02 s.*hidden or covered.*activate/);
  assert.deepEqual(await withDeadline(Promise.resolve({ ok: true }), { cmd: 'tabs' }, 20), { ok: true });
});

test('open comes to the front unless asked to stay in the background', () => {
  assert.deepEqual(openProperties({ cmd: 'open', url: 'https://x/' }), { url: 'https://x/', active: true });
  assert.deepEqual(openProperties({ cmd: 'open', url: 'https://x/', background: true }), { url: 'https://x/', active: false });
  assert.equal(validate({ cmd: 'open', url: 'https://x/', background: 'yes' }), 'open: background must be a boolean');
});

test('given an upload, then files must be a list and an element is needed', () => {
  assert.equal(validate({ cmd: 'upload', selector: 'input[type=file]' }), 'upload needs files');
  assert.equal(validate({ cmd: 'upload', selector: 'input', files: 'a.png' }), 'upload: files must be a list');
  assert.equal(validate({ cmd: 'upload', files: [] }), 'upload needs one of selector, text');
  assert.equal(validate({ cmd: 'upload', selector: 'input', files: [{ name: 'a.png', type: 'image/png', data: 'AA==' }] }), null);
});

test('given an export, then format and dialect must be ones the export knows (spec §5, §8.1)', () => {
  assert.equal(validate({ cmd: 'export' }), 'export needs format');
  assert.equal(validate({ cmd: 'export', format: 'odt' }), 'export: unknown format odt (markdown, html, pdf, docx, pptx, xlsx, png, json, tavern, ooba, text)');
  assert.equal(validate({ cmd: 'export', format: 'markdown', dialect: 'wiki' }), 'export: unknown dialect wiki (gfm, glfm, commonmark, obsidian, pandoc, markdown, basic)');
  assert.equal(validate({ cmd: 'export', format: 'html', ids: 'abc' }), 'export: ids must be a list');
  assert.equal(validate({ cmd: 'export', format: 'text', ids: ['a'] }), 'export: text exports one chat, not several');
  assert.equal(validate({ cmd: 'export', format: 'markdown', dialect: 'basic', visuals: false, ids: ['a', 'b'] }), null);
});

test('given a job query, then it needs the job id', () => {
  assert.equal(validate({ cmd: 'job' }), 'job needs job');
  assert.equal(validate({ cmd: 'job', job: 'j1' }), null);
  assert.equal(validate({ cmd: 'permanent', tab: 4 }), null);
  assert.equal(validate({ cmd: 'chats', offset: 100 }), null);
});
