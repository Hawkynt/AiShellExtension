// type (spec §5): the page-side text insertion falls back to writing into the editor when paste and insertText do nothing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

class Node { constructor() { this.childNodes = []; } }
class TextNode extends Node { constructor(t) { super(); this.data = t; } get textContent() { return this.data; } }
class Br extends Node { get textContent() { return '\n'; } }
class Editor extends Node {
  constructor(text = '') { super(); this.events = []; if (text) this.childNodes.push(new TextNode(text)); }
  get innerText() { return this.childNodes.map((c) => c.textContent).join(''); }
  appendChild(n) { this.childNodes.push(n); return n; }
  removeChild(n) { this.childNodes.splice(this.childNodes.indexOf(n), 1); return n; }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] ?? null; }
  dispatchEvent(e) { this.events.push(e.type + (e.inputType ? ':' + e.inputType : '')); return true; }
  focus() {} click() {}
}

function load({ pasteWorks = false, execWorks = false } = {}) {
  const ctx = {
    document: {
      createTextNode: (t) => new TextNode(t), createElement: () => new Br(),
      execCommand(cmd, _ui, value) { if (execWorks && cmd === 'insertText') ctx.__el.appendChild(new TextNode(value)); return execWorks; },
    },
    DataTransfer: class { setData(_t, v) { this.v = v; } getData() { return this.v; } },
    ClipboardEvent: class { constructor(type, o) { this.type = type; this.clipboardData = o.clipboardData; } },
    InputEvent: class { constructor(type, o) { this.type = type; this.inputType = o.inputType; this.data = o.data; } },
    setTimeout: (f) => f(),
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(readFileSync(new URL('../extension/src/page/typing.js', import.meta.url), 'utf8'), ctx);
  return (el, value, clear) => {
    ctx.__el = el;
    if (pasteWorks) el.dispatchEvent = function (e) { this.events.push(e.type); if (e.type === 'paste') this.appendChild(new TextNode(e.clipboardData.getData())); return true; };
    return ctx.__aishellInsertText(el, value, clear);
  };
}

test('type: when neither paste nor insertText change the editor, the text is written in and input fires', async () => {
  const el = new Editor('old title');
  await load()(el, 'New title', true);
  assert.equal(el.innerText, 'New title');
  assert.ok(el.events.includes('input:insertText'), el.events.join());
  assert.ok(el.events.includes('beforeinput:insertText'));
});

test('type: without clear the text is appended; line breaks become <br>', async () => {
  const el = new Editor('Hello');
  await load()(el, ' there\nline two', false);
  assert.equal(el.innerText, 'Hello there\nline two');
  assert.ok(el.childNodes.some((n) => n instanceof Br));
});

test('type: a paste the editor handles is not doubled by the fallback', async () => {
  const el = new Editor('');
  await load({ pasteWorks: true })(el, 'pasted', false);
  assert.equal(el.innerText, 'pasted');
});

/** ProseMirror as seen in Chromium: it reads a deletion back from the DOM a task later and then draws its own document
 * again, an empty paragraph, over whatever came in between. */
function loadProseMirror(el) {
  let pending = false;
  const ctx = {
    document: {
      createTextNode: (t) => new TextNode(t), createElement: () => new Br(),
      execCommand(cmd) { if (cmd === 'delete') { el.childNodes = []; pending = true; } return cmd !== 'insertText'; },
    },
    DataTransfer: class { setData(_t, v) { this.v = v; } getData() { return this.v; } },
    ClipboardEvent: class { constructor(type, o) { this.type = type; this.clipboardData = o.clipboardData; } },
    InputEvent: class { constructor(type, o) { this.type = type; this.inputType = o.inputType; this.data = o.data; } },
    setTimeout: (f) => { if (pending) { pending = false; el.childNodes = [new Br()]; } f(); },
  };
  el.dispatchEvent = function (e) {
    this.events.push(e.type);
    if (e.type === 'paste' && e.clipboardData.getData()) this.childNodes = [...this.childNodes.filter((n) => !(n instanceof Br)), new TextNode(e.clipboardData.getData())];
    return true;
  };
  ctx.globalThis = ctx;
  vm.runInNewContext(readFileSync(new URL('../extension/src/page/typing.js', import.meta.url), 'utf8'), ctx);
  return ctx.__aishellInsertText;
}

for (const start of ['', 'old draft']) {
  test(`type: with clear the text survives an editor that takes the clearing in later (from ${JSON.stringify(start)})`, async () => {
    const el = new Editor(start);
    await loadProseMirror(el)(el, 'probe text', true);
    assert.equal(el.innerText, 'probe text');
    assert.deepEqual(el.events, ['paste']);   // neither fallback ran on top
  });
}

test('type: insertText that works is not doubled by the fallback', async () => {
  const el = new Editor('');
  await load({ execWorks: true })(el, 'typed', false);
  assert.equal(el.innerText, 'typed');
});
