// Snapshot and restored view (spec §8) in a real browser: a headless Chromium driven over CDP against the
// fixture pages in tests/fixtures/chat. Skipped when no Chromium-based browser is installed (CHROME=path
// picks one explicitly).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFileSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { PROVIDERS } from '../extension/src/domain/providers.js';

const SEL = PROVIDERS.find((p) => p.id === 'chatgpt').selectors;
const page = (f) => readFileSync(new URL(`../extension/src/page/${f}`, import.meta.url), 'utf8');
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

function findBrowser() {
  for (const b of [process.env.CHROME, 'google-chrome', 'chromium', 'chromium-browser', 'vivaldi'].filter(Boolean)) {
    try { execFileSync('which', [b], { stdio: 'ignore' }); return b; } catch { /* next */ }
  }
  return null;
}

let browser, server, base, profile, ws, nextId = 0;
const pending = new Map();
const browserBin = findBrowser();

function cdp(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++nextId;
    pending.set(id, (m) => (m.error ? reject(new Error(m.error.message)) : resolve(m.result)));
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
async function open(path) {
  await cdp('Page.navigate', { url: base + path });
  for (let i = 0; i < 100; i++) {
    if (await evaluate('document.readyState === "complete"').catch(() => false)) return;
    await new Promise((r) => setTimeout(r, 50));
  }
}

before(async () => {
  if (!browserBin) return;
  server = createServer((req, res) => {
    if (req.url === '/pixel.png') { res.writeHead(200, { 'Content-Type': 'image/png' }); return res.end(PIXEL); }
    const name = req.url.slice(1);
    if (!/^(old|new)\.html$/.test(name)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(readFileSync(new URL(`./fixtures/chat/${name}`, import.meta.url)));
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
  profile = mkdtempSync(join(tmpdir(), 'aishell-browser-'));
  browser = spawn(browserBin, ['--headless=new', '--no-first-run', '--no-sandbox', `--user-data-dir=${profile}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  const wsUrl = await new Promise((resolve, reject) => {
    let err = '';
    const timer = setTimeout(() => reject(new Error(`browser did not start: ${err.slice(-500)}`)), 20000);
    browser.stderr.on('data', (d) => {
      err += d;
      const m = err.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
  });
  const port = new URL(wsUrl).port;
  let target;
  for (let i = 0; i < 50 && !target; i++) {
    target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find((t) => t.type === 'page');
    if (!target) await new Promise((r) => setTimeout(r, 100));
  }
  ws = new WebSocket(target.webSocketDebuggerUrl);
  ws.onmessage = (e) => { const m = JSON.parse(e.data); pending.get(m.id)?.(m); pending.delete(m.id); };
  await new Promise((r) => { ws.onopen = r; });
});

after(async () => {
  ws?.close();
  if (browser && browser.exitCode === null) await new Promise((r) => { browser.once('exit', r); browser.kill(); });
  server?.close();
  if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

test('the snapshot copies the conversation with images and canvases inlined and controls defused', { skip: !browserBin && 'no Chromium-based browser' }, async () => {
  await open('old.html');
  await evaluate(page('thread.js') + page('snapshot.js'));
  const snap = await evaluate(`__aishellSnapshot(${JSON.stringify(SEL)})`);
  assert.equal(snap.ok, true, snap.error);
  const html = snap.html;
  assert.match(html, /Draw me a chart/);
  assert.match(html, /You're welcome\./);
  assert.match(html, /<img[^>]+src="data:image\/png;base64,iVBOR/, 'the image is a data copy');
  assert.doesNotMatch(html, /srcset|loading=/);
  assert.doesNotMatch(html, /<canvas/, 'the canvas became an image');
  assert.equal((html.match(/<img/g) || []).length, 2);
  assert.match(html, /<svg/);
  assert.doesNotMatch(html, /aria-label="Copy"/, 'icon-only buttons are dropped');
  assert.match(html, /<button[^>]*disabled[^>]*>Show code/);
  assert.doesNotMatch(html, /contenteditable|\sid="/);
  assert.equal(snap.failed, 0);
});

test('the restored view goes first in the new chat, keeps itself there and offers the files', { skip: !browserBin && 'no Chromium-based browser' }, async () => {
  await open('old.html');
  await evaluate(page('thread.js') + page('snapshot.js'));
  const snap = await evaluate(`__aishellSnapshot(${JSON.stringify(SEL)})`);
  await open('new.html');
  await evaluate(page('thread.js') + page('restore.js'));
  const entry = { key: 'history:chatgpt:x', html: snap.html, title: 'Old', savedAt: Date.UTC(2026, 11, 8), files: [{ name: 'sales.csv', type: 'text/csv', b64: 'YSxi', image: false }] };
  const state = await evaluate(`(() => {
    const e = ${JSON.stringify(entry)}, sel = ${JSON.stringify(SEL)};
    const ok = __aishellRestore.insert(e, sel);
    const list = document.querySelector('.thread');
    const view = list.firstElementChild;
    const first = { ok, id: view.id, display: getComputedStyle(view).display, text: view.textContent,
      fileLinks: [...view.querySelectorAll('a[download]')].map((a) => a.getAttribute('download')),
      chipClickable: view.querySelector('.chip')?.style.cursor === 'pointer',
      items: list.children.length };
    view.remove();
    __aishellRestore.insert(e, sel);
    first.reinserted = list.firstElementChild?.id === 'aishell-restored';
    __aishellRestore.insert(e, sel);
    first.once = document.querySelectorAll('#aishell-restored').length;
    return first;
  })()`);
  assert.equal(state.ok, true);
  assert.equal(state.id, 'aishell-restored');
  assert.equal(state.display, 'contents');
  assert.match(state.text, /Earlier conversation, restored from a temporary chat/);
  assert.match(state.text, /Draw me a chart/);
  assert.deepEqual(state.fileLinks, ['sales.csv']);
  assert.equal(state.chipClickable, true);
  assert.equal(state.items, 2);
  assert.equal(state.reinserted, true);
  assert.equal(state.once, 1);
});
