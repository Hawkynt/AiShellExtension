// The port's start (spec §3): however many events start it at once, there is one poll loop and one instance id.
import { test } from 'node:test';
import assert from 'node:assert/strict';

const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));

test('given a fresh profile, when several events start the port at once, then one loop polls under one instance id', async () => {
  const area = (data) => ({
    async get(keys) { await tick(); return Object.fromEntries([keys].flat().filter((k) => k in data).map((k) => [k, data[k]])); },
    async set(o) { await tick(); Object.assign(data, o); },
  });
  globalThis.chrome = {
    storage: { local: area({ portEnabled: true }), session: area({}) },
    action: { async setBadgeText() {}, async setBadgeBackgroundColor() {} },
    runtime: { async getPlatformInfo() {} },
    tabs: { async query() { return []; } },
  };
  const polls = [];
  globalThis.fetch = (url, { headers, signal }) => new Promise((_, reject) => {
    polls.push(headers['X-AiShell-Instance']);
    signal.addEventListener('abort', () => reject(new Error('aborted')));
  });
  const { ensureLoop, stopLoop } = await import('../extension/src/background/port.js');
  const { identity } = await import('../extension/src/background/platform.js');
  ensureLoop(); ensureLoop(); ensureLoop();
  const ids = await Promise.all([identity(), identity()]);
  await tick(120);
  assert.equal(polls.length, 1);
  assert.equal(new Set([...polls, ...ids.map((i) => i.instance)]).size, 1);
  stopLoop();
  await tick(20);
});
