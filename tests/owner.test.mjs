// The owner answers (spec §5.1): who a message goes to, when it is read, and where the panel sits.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { EMPTY, steer, post, take, putBack, closed, unread, agentName, listenWait, MESSAGE_MAX } from '../extension/src/domain/owner.js';
import { validate, deadline } from '../extension/src/domain/commands.js';

const texts = (r) => r.mail.map((m) => m.text);

test('given two agents in two tabs, when the owner writes in one, then only that tab\'s agent reads it, once', () => {
  let d = steer(steer(EMPTY, 1, 'claude#a'), 2, 'codex#b');
  d = post(post(d, 1, 'use the blue one'), 1, ' and hurry ');
  assert.deepEqual(texts(take(d, 'codex#b')), []);
  const r = take(d, 'claude#a');
  assert.deepEqual(texts(r), ['use the blue one', 'and hurry']);
  assert.deepEqual(texts(take(r.desk, 'claude#a')), []);
});

test('given an unread message, when another agent takes the tab over, then that one gets it', () => {
  const d = steer(post(steer(EMPTY, 1, 'claude#a'), 1, 'stop that'), 1, 'claude#b');
  assert.deepEqual(texts(take(d, 'claude#a')), []);
  assert.deepEqual(texts(take(d, 'claude#b')), ['stop that']);
});

test('given a message the bridge did not take, then it is unread again and keeps its order', () => {
  const r = take(post(steer(EMPTY, 1, 'x'), 1, 'first'), 'x');
  const d = putBack(post(r.desk, 1, 'second'), r.mail);
  assert.equal(unread(d, 1), 2);
  assert.deepEqual(texts(take(d, 'x')), ['first', 'second']);
});

test('given a closed tab, then what was written in it still reaches its agent', () => {
  const d = closed(post(steer(EMPTY, 1, 'x'), 1, 'hello'), 1);
  assert.deepEqual(d.tabs, {});
  assert.deepEqual(texts(take(d, 'x')), ['hello']);
});

test('a blank message is none, a huge one is cut, and an agent without a name still gets its mail', () => {
  const d = steer(EMPTY, 1, undefined);
  assert.equal(post(d, 1, ' \n'), d);
  assert.equal(post(d, 1, 'x'.repeat(9999)).mail[0].text.length, MESSAGE_MAX);
  assert.deepEqual(texts(take(post(d, 1, 'hi'), undefined)), ['hi']);
  assert.equal(agentName('claude-code#1f'), 'claude-code');
  assert.equal(agentName(''), 'an agent');
});

test('listen waits as asked within its limits, and its deadline lies behind that', () => {
  assert.equal(listenWait({}), 50000);
  assert.equal(listenWait({ wait: 9e9 }), 300000);
  assert.equal(listenWait({ wait: -1 }), 0);
  assert.equal(deadline({ cmd: 'listen', wait: 1000 }), 16000);
  assert.equal(validate({ cmd: 'listen', say: 'Which one?', agent: 'c#1' }), null);
  assert.equal(validate({ cmd: 'listen', wait: 'long' }), 'listen: wait must be a number');
  assert.equal(validate({ cmd: 'tabs', agent: 5 }), 'tabs: agent must be a string');
});

function panel() {
  const ctx = { window: { addEventListener() {} }, chrome: {} };
  ctx.globalThis = ctx;
  vm.runInNewContext(readFileSync(new URL('../extension/src/page/panel.js', import.meta.url), 'utf8'), ctx);
  const plain = (f) => (...a) => JSON.parse(JSON.stringify(f(...a)));
  return { anchor: plain(ctx.__aishellPanel.anchor), fit: plain(ctx.__aishellPanel.fit) };
}
const size = { width: 380, height: 300 };
const big = { width: 1400, height: 900 };

test('given a panel dragged to the top left, when the window grows, then it stays at the top left', () => {
  const { anchor, fit } = panel();
  const place = anchor({ left: 20, top: 30, ...size }, big);
  assert.deepEqual(place, { h: 'left', x: 20, v: 'top', y: 30 });
  assert.deepEqual(fit(place, size, { width: 2500, height: 1400 }), place);
});

test('given a place, when the window is too small for it, then the panel is moved inside', () => {
  const { anchor, fit } = panel();
  const place = anchor({ left: 600, top: 400, ...size }, big);
  assert.deepEqual(place, { h: 'right', x: 420, v: 'bottom', y: 200 });
  assert.deepEqual(fit(place, size, { width: 500, height: 320 }), { h: 'right', x: 120, v: 'bottom', y: 20 });
  assert.deepEqual(fit(place, size, { width: 300, height: 200 }), { h: 'right', x: 0, v: 'bottom', y: 0 });
});

test('given no place or a broken one, then the panel starts at the bottom right', () => {
  const { fit } = panel();
  for (const bad of [undefined, null, {}, { h: 'left', x: NaN, v: 'top', y: 1 }, { h: 'middle', x: 1, v: 'top', y: 1 }]) {
    assert.deepEqual(fit(bad, size, big), { h: 'right', x: 12, v: 'bottom', y: 12 });
  }
});
