// Browser identity on the bridge (spec §3).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { productOf, defaultName, validName } from '../extension/src/domain/identity.js';

const brands = (...names) => names.map((brand) => ({ brand, version: '156' }));

test('the product is read from what the browser tells about itself', () => {
  assert.deepEqual(productOf({ info: { name: 'Firefox', version: '160.0.1' } }), { id: 'firefox', label: 'Firefox 160.0.1' });
  assert.deepEqual(productOf({ vivaldi: true, brands: brands('Chromium', 'Google Chrome'), version: '7.8' }), { id: 'vivaldi', label: 'Vivaldi' });
  assert.equal(productOf({ brands: brands('Not:A-Brand', 'Chromium', 'Microsoft Edge') }).id, 'edge');
  assert.equal(productOf({ brands: brands('Chromium', 'Opera') }).id, 'opera');
  assert.equal(productOf({ brave: true, brands: brands('Chromium', 'Brave') }).id, 'brave');
  assert.deepEqual(productOf({ brands: brands('Not:A-Brand', 'Chromium', 'Google Chrome') }), { id: 'chrome', label: 'Google Chrome 156' });
  assert.equal(productOf({ brands: brands('Chromium') }).id, 'chromium');
  assert.equal(productOf({}).id, 'chromium');
});

test('the default name is the product id; an owner-given name wins when valid', () => {
  assert.equal(defaultName({ id: 'vivaldi' }, undefined), 'vivaldi');
  assert.equal(defaultName({ id: 'vivaldi' }, 'work-vivaldi'), 'work-vivaldi');
  assert.equal(defaultName({ id: 'vivaldi' }, 'bad name!'), 'vivaldi');
});

test('names are letters, digits, - and _, at most 32', () => {
  assert.ok(validName('firefox_2'));
  assert.ok(!validName(''));
  assert.ok(!validName('a b'));
  assert.ok(!validName('x'.repeat(33)));
});
