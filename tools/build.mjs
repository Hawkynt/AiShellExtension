// Builds dist/chromium and dist/firefox from extension/, then the artifacts (spec §9):
//   aishell-chromium-<v>.crx / .zip, aishell-firefox-<v>.xpi, aishell-bridge-<v>.py
// node tools/build.mjs [--key key.pem] [--out dist]     (CRX_PRIVATE_KEY env: PEM text of the signing key)
import { readFileSync, writeFileSync, rmSync, mkdirSync, readdirSync, statSync, copyFileSync } from 'node:fs';
import { join, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { manifest } from './manifest.mjs';
import { createZip } from './zip.mjs';
import { packCrx3, parseCrx3 } from './crx3.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const arg = (name) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : undefined; };
const out = resolve(root, arg('--out') || 'dist'); // an absolute --out is taken as given
const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
// The shared stamp-version action writes X.Y.Z+N (SemVer build metadata); an extension version takes N as its 4th part.
const [base, build] = version.split('+');
const extVersion = /^\d+$/.test(build ?? '') ? `${base.split('-')[0]}.${build}` : base.split('-')[0];

function files(dir) {
  return readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

const source = files(join(root, 'extension')).filter((f) => !f.endsWith('.svg'));
rmSync(out, { recursive: true, force: true });

const archives = {};
for (const target of ['chromium', 'firefox']) {
  const dir = join(out, target);
  const entries = [{ name: 'manifest.json', data: Buffer.from(`${JSON.stringify(manifest(target, extVersion), null, 2)}\n`) }];
  for (const f of source) entries.push({ name: relative(join(root, 'extension'), f).replaceAll('\\', '/'), data: readFileSync(f) });
  for (const e of entries) { mkdirSync(dirname(join(dir, e.name)), { recursive: true }); writeFileSync(join(dir, e.name), e.data); }
  archives[target] = createZip(entries);
}

const pem = process.env.CRX_PRIVATE_KEY || (arg('--key') && readFileSync(arg('--key'), 'utf8'));
const key = pem ? crypto.createPrivateKey(pem) : crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
if (!pem) console.warn('no CRX_PRIVATE_KEY/--key: signing with a throwaway key, the extension id changes every build');
const crx = packCrx3(archives.chromium, key);
const { id, verified } = parseCrx3(crx);
if (!verified) throw new Error('the packed CRX does not verify');

const name = (s) => join(out, `aishell-${s}`);
writeFileSync(name(`chromium-${extVersion}.crx`), crx);
writeFileSync(name(`chromium-${extVersion}.zip`), archives.chromium);
writeFileSync(name(`firefox-${extVersion}.xpi`), archives.firefox);
copyFileSync(join(root, 'bridge', 'aishell.py'), name(`bridge-${extVersion}.py`));
console.log(`built ${extVersion}: chromium id ${id}, firefox id ${manifest('firefox', extVersion).browser_specific_settings.gecko.id}`);
