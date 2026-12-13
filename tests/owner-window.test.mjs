// The owner's window (spec §2).
import test from 'node:test';
import assert from 'node:assert/strict';
import { ownerWindow } from '../extension/src/domain/identity.js';

const normal = (id, focused = false) => ({ id, type: 'normal', focused });

test('given the last focused window is normal, then it is the owner\'s window', () => {
  assert.equal(ownerWindow({ lastFocused: normal(2, true), remembered: 1, normals: [normal(1), normal(2, true)] }), 2);
});

test('given the Ask window is reported as last focused, then the remembered normal window counts', () => {
  const ask = { id: 9, type: 'popup', focused: true };
  assert.equal(ownerWindow({ lastFocused: ask, remembered: 1, normals: [normal(1), normal(2)] }), 1);
});

test('given the remembered window was closed, then a normal window is taken, the focused one first', () => {
  const ask = { id: 9, type: 'popup' };
  assert.equal(ownerWindow({ lastFocused: ask, remembered: 5, normals: [normal(1), normal(2, true)] }), 2);
  assert.equal(ownerWindow({ lastFocused: ask, remembered: 5, normals: [normal(1), normal(2)] }), 1);
});

test('given no normal window, then there is none', () => {
  assert.equal(ownerWindow({ lastFocused: null, remembered: null, normals: [] }), null);
});
