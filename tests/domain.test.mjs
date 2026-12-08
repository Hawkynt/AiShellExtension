// Domain behaviour (spec §5, §8): command validation, chat providers, transcripts and the handoff.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COMMANDS, validate, describe } from '../extension/src/domain/commands.js';
import { providerFor, PROVIDERS, historyKey } from '../extension/src/domain/providers.js';
import { normalizeTurns, toMarkdown, handoffPrompt, exportFileName, HANDOFF_INLINE_LIMIT } from '../extension/src/domain/transcript.js';

test('every spec §5 command is known', () => {
  const spec = ['tabs', 'open', 'navigate', 'activate', 'back', 'forward', 'reload', 'close', 'screenshot',
    'inspect', 'outline', 'text', 'restored', 'click', 'fill', 'type', 'select', 'press', 'scroll', 'wait', 'eval'];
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

test('restored views are kept per provider and chat id', () => {
  assert.equal(historyKey('https://chatgpt.com/c/abc-123?temporary-chat=true'), null, 'a temporary chat is never a restore target');
  assert.equal(historyKey('https://chatgpt.com/c/abc-123'), 'history:chatgpt:abc-123');
  assert.equal(historyKey('https://chatgpt.com/g/g-x/c/def'), 'history:chatgpt:def');
  assert.equal(historyKey('https://claude.ai/chat/0f1e-22'), 'history:claude:0f1e-22');
  assert.equal(historyKey('https://chatgpt.com/'), null);
  assert.equal(historyKey('https://example.org/c/abc'), null);
});
