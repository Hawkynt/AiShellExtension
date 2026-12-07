// Transcript extraction from chat pages (spec §8), run against a minimal fake DOM.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { PROVIDERS } from '../extension/src/domain/providers.js';

// --- a fake DOM just rich enough for the extractor: tags, attributes, classes, text, simple selectors
class El {
  constructor(tag, attrs = {}, kids = []) {
    this.tagName = tag.toUpperCase();
    this.attrs = attrs;
    this.childNodes = [];
    this.parentElement = null;
    for (const k of kids) this.append(k);
  }
  get children() { return this.childNodes.filter((c) => c instanceof El); }
  append(k) { const node = typeof k === 'string' ? new Text(k) : k; node.parentElement = this; this.childNodes.push(node); }
  get innerText() { return this.childNodes.map((c) => c.innerText).filter((t) => t !== '').join('\n'); }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(''); }
  getAttribute(n) { return n === 'class' ? (this.attrs.class ?? null) : (this.attrs[n] ?? null); }
  contains(o) { for (let e = o; e; e = e.parentElement) if (e === this) return true; return false; }
  get nodeType() { return 1; }
  *walk() { for (const c of this.children) { yield c; yield* c.walk(); } }
  matches(sel) { return sel.split(',').some((s) => simple(this, s.trim())); }
  querySelectorAll(sel) { return [...this.walk()].filter((e) => e.matches(sel)); }
  querySelector(sel) { return this.querySelectorAll(sel)[0] ?? null; }
}
class Text { constructor(t) { this.innerText = this.textContent = t; this.parentElement = null; this.nodeType = 3; } }

function simple(el, s) {
  const m = s.match(/^([a-z0-9]*)((?:\[[^\]]+\]|\.[\w-]+|#[\w-]+)*)$/i);
  if (!m) throw new Error(`fake DOM cannot parse ${s}`);
  if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
  for (const part of m[2].match(/\[[^\]]+\]|\.[\w-]+|#[\w-]+/g) || []) {
    if (part[0] === '.') { if (!(el.attrs.class || '').split(/\s+/).includes(part.slice(1))) return false; continue; }
    if (part[0] === '#') { if (el.attrs.id !== part.slice(1)) return false; continue; }
    const a = part.slice(1, -1).match(/^([\w-]+)(?:(\*?=)"([^"]*)")?$/);
    const v = el.getAttribute(a[1]);
    if (v === null) return false;
    if (a[2] === '=' && v !== a[3]) return false;
    if (a[2] === '*=' && !v.includes(a[3])) return false;
  }
  return true;
}
const h = (tag, attrs, ...kids) => new El(tag, attrs || {}, kids);

function extract(root, providerId) {
  const ctx = { globalThis: {} };
  ctx.globalThis = ctx;
  vm.runInNewContext(readFileSync(new URL('../extension/src/page/extract.js', import.meta.url), 'utf8'), ctx);
  const sel = PROVIDERS.find((p) => p.id === providerId).selectors;
  return JSON.parse(JSON.stringify(ctx.__aishellExtract(sel, h("html", {}, root)))); // plain objects across the vm boundary
}

test('given the classic ChatGPT markup, then turns come from the role attribute', () => {
  const r = extract(h('main', {},
    h('div', { 'data-message-author-role': 'user' }, 'Hi'),
    h('div', { 'data-message-author-role': 'assistant' }, h('div', { class: 'markdown' }, 'Hello!'))), 'chatgpt');
  assert.equal(r.strategy, 'turn');
  assert.deepEqual(r.turns, [{ role: 'user', text: 'Hi' }, { role: 'assistant', text: 'Hello!' }]);
});

test('given turns without role attributes, then user anchors and the structure give the turns', () => {
  const r = extract(h('main', {},
    h('div', { id: 'thread' },
      h('section', {}, h('h5', { class: 'sr-only' }, 'You said:'), h('div', { class: 'user-message-bubble-color' }, h('div', { class: 'whitespace-pre-wrap' }, 'What is 2+2?'))),
      h('section', {}, h('h6', { class: 'sr-only' }, 'ChatGPT said:'), h('div', {}, h('p', {}, '4.'))),
      h('section', {}, h('div', { class: 'user-message-bubble-color' }, 'And 3+3?')),
      h('section', {}, h('div', {}, h('p', {}, '6.'), h('p', {}, 'Easy.')))),
    h('form', {}, h('div', { class: 'ProseMirror', contenteditable: 'true' }))), 'chatgpt');
  assert.equal(r.strategy, 'structure');
  assert.deepEqual(r.turns, [
    { role: 'user', text: 'What is 2+2?' }, { role: 'assistant', text: '4.' },
    { role: 'user', text: 'And 3+3?' }, { role: 'assistant', text: '6.\nEasy.' }]);
});

test('given containers holding a question and its answer, then both are split out', () => {
  const r = extract(h('main', {},
    h('div', {},
      h('div', {}, h('div', { class: 'user-message' }, 'Q1'), h('div', {}, 'A1')),
      h('div', {}, h('div', { class: 'user-message' }, 'Q2'), h('div', {}, 'A2')))), 'chatgpt');
  assert.deepEqual(r.turns, [
    { role: 'user', text: 'Q1' }, { role: 'assistant', text: 'A1' },
    { role: 'user', text: 'Q2' }, { role: 'assistant', text: 'A2' }]);
});

test('given today\'s ChatGPT turn containers, then separators and screen-reader labels are left out', () => {
  const turn = (q, ...a) => h('div', { 'data-virtualized-turn': '' }, h('div', { 'data-turn-key': 'k' },
    h('div', { role: 'separator', 'aria-label': 'Today 6:42 PM' }, h('time', {}, 'Today'), h('span', {}, '6:42 PM')),
    h('div', {}, h('div', {}, h('h4', { class: 'sr-only', 'data-conversation-role': 'user' }, 'You said:'),
      h('div', { class: 'group/user-message flex' }, h('div', { class: 'whitespace-pre-wrap' }, q)))),
    h('div', {}, h('h4', { class: 'sr-only', 'data-conversation-role': 'assistant' }, 'ChatGPT said:'), h('div', {}, ...a)),
    h('button', { 'aria-label': 'Copy' }, '')));
  const r = extract(h('main', {}, h('div', { class: 'contents' }, h('span', {}), h('div', { class: 'contents' },
    turn('First question', h('p', {}, 'First answer')), turn('Second question', h('p', {}, 'Second'), h('p', {}, 'answer'))), h('div', {})),
  h('form', {}, h('div', { class: 'ProseMirror', 'data-composer-markdown': '', contenteditable: 'true' }))), 'chatgpt');
  assert.equal(r.strategy, 'structure');
  assert.deepEqual(r.turns, [
    { role: 'user', text: 'First question' }, { role: 'assistant', text: 'First answer' },
    { role: 'user', text: 'Second question' }, { role: 'assistant', text: 'Second\nanswer' }]);
});

test('given a turn whose rendered text is empty, then its text content is used', () => {
  const hidden = h('div', {}, 'Off-screen answer');
  Object.defineProperty(hidden, 'innerText', { get: () => '' });
  const r = extract(h('main', {}, h('div', {},
    h('div', {}, h('div', { class: 'user-message' }, 'Q')), hidden)), 'chatgpt');
  assert.deepEqual(r.turns, [{ role: 'user', text: 'Q' }, { role: 'assistant', text: 'Off-screen answer' }]);
});

test('given a single question, then the list is the first ancestor with two texty children', () => {
  const r = extract(h('main', {},
    h('div', {},
      h('article', {}, h('div', {}, h('div', { class: 'user-message' }, 'Only question'))),
      h('article', {}, h('div', {}, 'Only answer'))),
    h('footer', {}, 'ChatGPT can make mistakes.')), 'chatgpt');
  assert.deepEqual(r.turns, [{ role: 'user', text: 'Only question' }, { role: 'assistant', text: 'Only answer' }]);
});

test('given nothing recognizable, then no turns and the counts say why', () => {
  const r = extract(h('main', {}, h('div', {}, 'just text')), 'chatgpt');
  assert.equal(r.strategy, 'none');
  assert.deepEqual(r.turns, []);
  assert.deepEqual(r.probe, { turns: 0, anchors: 0 });
});

test('given Claude markup, then the user selector tells the roles apart', () => {
  const r = extract(h('main', {},
    h('div', { 'data-testid': 'user-message' }, 'Hi Claude'),
    h('div', { class: 'font-claude-response' }, 'Hello!')), 'claude');
  assert.deepEqual(r.turns, [{ role: 'user', text: 'Hi Claude' }, { role: 'assistant', text: 'Hello!' }]);
});
