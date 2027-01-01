# Contributing

Read [`AGENTS.md`](AGENTS.md) first: it is the working agreement for everyone, people and agents.

## Prerequisites

- Node.js 22 or newer (tests, build — no npm dependencies)
- Python 3.9 or newer (the bridge and its tests — standard library only)
- Optional: 7-Zip (one packaging test checks the ZIP with it), Firefox (`tools/screenshots.sh`)

## Build

```bash
node tools/build.mjs                       # throwaway CRX key, new extension id every build
node tools/build.mjs --key path/to/key.pem # stable id
```

Output in `dist/`: `chromium/` and `firefox/` (unpacked, for *Load unpacked* / *Load Temporary
Add-on*), `aishell-chromium-<v>.crx`, `aishell-chromium-<v>.zip`, `aishell-firefox-<v>.xpi`,
`aishell-bridge-<v>.py`.

## Test

```bash
npm test
```

runs `node --test "tests/*.test.mjs"` (extension domain, ZIP, CRX3, manifests) and
`python3 -m unittest discover -s tests` (bridge, MCP server, ask jobs, and the check that the bridge's
command table equals the extension's).

`tests/fixtures/crx/vivaldi.crx` is Vivaldi's own `--pack-extension` output for
`tests/fixtures/crx/ext` with the throwaway key next to it; the CRX3 packer must reproduce it byte
for byte. Re-record it only with a Chromium-based browser, never with our own packer.

Changes to the page agent or the handoff are checked by hand in a real browser as well: load
`dist/chromium`, switch the port on, start `python3 bridge/aishell.py serve`, and drive a page with
`aishell.py send`. Changes to the step log also need a real mouse and keyboard: it ignores events made by scripts, so
drag it, write in it, pause and resume by hand, in a Chromium-based browser and in Firefox. The provider selectors (`extension/src/domain/providers.js`) can only be checked
against the live ChatGPT and Claude sites.

## Commit conventions

Subjects (and every line of a pull request title and description) start with a prefix: `+` added ·
`-` removed · `*` changed · `#` bug fixed · `!` critical to-do. No prose paragraphs, no AI
attribution lines. Commits are signed.

## Continuous integration

| Workflow | Trigger | Purpose |
|---|---|---|
| `smoke.yml` | push to a working branch; a pull request from a fork | Tests, a full build, README check. The ticket to board the train. |
| `ci.yml` | dispatched by the train on `merge-train`; called by `release.yml` | Tests on Linux, Windows and macOS, `web-ext lint` on the Firefox build, README check. |
| `train.yml` | a finished Smoke or CI run, a `/merge` comment, every 30 minutes | The merge train: batches eligible pull requests, runs `ci.yml` once, merges. |
| `_build.yml` | called by release/nightly | Stamps the version, builds CRX/ZIP/XPI/bridge, signs the XPI when AMO credentials exist. |
| `nightly.yml` | after the train merges into `main` | Dated `nightly-YYYYMMDD` prerelease, GFS-pruned. |
| `release.yml` | manual dispatch | Dated `vYYYYMMDD` release. |

`main` takes changes only from the merge train. The train, its boarding rules, the ruleset and the
shared actions are specified once, in
[`Hawkynt/RepositoryTemplate`](https://github.com/Hawkynt/RepositoryTemplate) (`merge-train/`), and
are not repeated here.

Repository secrets used by `_build.yml`, all optional:

| Secret | Effect |
|---|---|
| `CRX_PRIVATE_KEY` | PEM of the CRX signing key: the Chromium extension id stays the same across builds. |
| `AMO_JWT_ISSUER`, `AMO_JWT_SECRET` | addons.mozilla.org API credentials: the XPI is signed (unlisted) and installs in release Firefox. |

### When the repo-README check fails

```bash
curl -sL https://raw.githubusercontent.com/Hawkynt/RepositoryTemplate/v1/scripts/repo-readme.mjs -o repo-readme.mjs
node repo-readme.mjs --check . --repo Hawkynt/AiShellExtension
```

## Releases

Stable releases are cut manually by the maintainer (`gh workflow run release.yml`). Never cut one
unless explicitly asked.
