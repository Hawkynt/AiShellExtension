// Packaging (spec §9): ZIP writer, CRX3 container, per-target manifests.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import crypto from 'node:crypto';
import { createZip } from '../tools/zip.mjs';
import { packCrx3, parseCrx3, extensionId } from '../tools/crx3.mjs';
import { manifest } from '../tools/manifest.mjs';

const fixtures = new URL('./fixtures/', import.meta.url);

test('the zip writer produces an archive unzip accepts, byte-identical on every run', (t) => {
  const entries = [{ name: 'a.txt', data: Buffer.from('hello hello hello hello') }, { name: 'dir/b.bin', data: Buffer.from([0, 1, 2, 255]) }];
  const zip = createZip(entries);
  assert.deepEqual(zip, createZip(entries));
  let has7z = true; try { execFileSync('7z', ['i'], { stdio: 'ignore' }); } catch { has7z = false; }
  if (!has7z) return t.skip('7z not installed');
  const dir = mkdtempSync(join(tmpdir(), 'zip-'));
  try {
    const file = join(dir, 'x.zip');
    writeFileSync(file, zip);
    const out = execFileSync('7z', ['t', file]).toString();
    assert.match(out, /Everything is Ok/);
  } finally { rmSync(dir, { recursive: true }); }
});

test('extension ids map the key hash onto a-p like Chromium', () => {
  // Chromium's own example: the id is the first 128 bits of SHA-256(SPKI), hex digits shifted to a-p.
  assert.equal(extensionId(Buffer.alloc(16, 0)), 'a'.repeat(32));
  assert.equal(extensionId(Buffer.from('0123456789abcdef0123456789abcdef', 'hex')), 'abcdefghijklmnopabcdefghijklmnop');
});

test('a packed CRX3 parses back, its signature verifies, its id matches its key', () => {
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const zip = createZip([{ name: 'manifest.json', data: Buffer.from('{}') }]);
  const crx = packCrx3(zip, privateKey);
  const p = parseCrx3(crx);
  assert.deepEqual(p.archive, zip);
  assert.equal(p.verified, true);
  const spki = crypto.createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  assert.equal(p.id, extensionId(crypto.createHash('sha256').update(spki).digest().subarray(0, 16)));
});

test('the CRX3 packer agrees with Chromium\'s packer byte for byte', (t) => {
  // Fixture: Vivaldi's own --pack-extension output for tests/fixtures/crx/ext with tests/fixtures/crx/key.pem
  // (a throwaway test key). Re-signing Chromium's archive with the same key must give the same file.
  const ref = new URL('crx/vivaldi.crx', fixtures);
  if (!existsSync(ref)) return t.skip('no Chromium reference CRX recorded');
  const chromium = readFileSync(ref);
  const key = crypto.createPrivateKey(readFileSync(new URL('crx/key.pem', fixtures)));
  const theirs = parseCrx3(chromium);
  assert.equal(theirs.verified, true);
  assert.deepEqual(packCrx3(theirs.archive, key), chromium);
});

test('Chromium gets a service worker, Firefox background scripts and a gecko id', () => {
  const c = manifest('chromium', '1.2.3.4');
  const f = manifest('firefox', '1.2.3.4');
  for (const m of [c, f]) {
    assert.equal(m.manifest_version, 3);
    assert.equal(m.version, '1.2.3.4');
    assert.ok(m.host_permissions.includes('<all_urls>'));
    assert.ok(m.permissions.includes('scripting'));
    assert.equal(m.action.default_popup, 'src/ui/popup.html');
    assert.equal(m.content_scripts, undefined, 'page scripts are injected on demand only');
  }
  assert.deepEqual(c.background, { service_worker: 'src/background/main.js', type: 'module' });
  assert.equal(c.browser_specific_settings, undefined);
  assert.deepEqual(f.background, { scripts: ['src/background/main.js'], type: 'module' });
  assert.match(f.browser_specific_settings.gecko.id, /@/);
  assert.deepEqual(c.optional_permissions, ['debugger'], 'PDF export asks for the debugger only when used');
  assert.ok(!c.permissions.includes('debugger'));
  assert.equal(f.optional_permissions, undefined, 'Firefox prints with tabs.saveAsPDF');
});

test('extension versions must be one to four dot-separated integers', () => {
  assert.throws(() => manifest('chromium', '1.2.3+4'), /version/);
  assert.throws(() => manifest('chromium', '1.70000'), /version/);
  assert.throws(() => manifest('opera', '1.0'), /target/);
});
