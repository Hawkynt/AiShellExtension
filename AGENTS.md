# Agent guide — AiShellExtension

Working agreement for **all** coding agents and human contributors in this repository. These rules
are not optional.

## What this is

A WebExtension (Manifest V3, one source tree for Chromium-based browsers and Firefox) plus `aishell`,
a local bridge in standard-library Python. Agents send commands to the bridge; the extension runs them
in the owner's browser while the owner has the **port** switched on. The extension also hands a
temporary ChatGPT/Claude chat over into a permanent one, and offers an *Ask AI* window that runs a
local agent through the bridge.

**[`docs/SPEC.md`](docs/SPEC.md) is the specification and is authoritative.** When code and spec
disagree, the spec wins unless the spec is being revised in the same change. Use its ubiquitous
language (§2): bridge, port, agent, command, target tab, step log, chat provider, temporary chat,
transcript, handoff, ask job, service, talk, service tab, reader.

## Layout

| Path | What |
|---|---|
| `extension/src/domain/` | Pure domain: command table and validation, chat providers, transcripts and handoff. No browser API, no I/O. |
| `extension/src/background/` | Service worker / event page: port loop, command executor, handoff, popup actions. |
| `extension/src/page/agent.js` | Page agent, injected on demand: element commands. |
| `extension/src/page/panel.js` | The step log panel: closed shadow root, trusted events only (spec §5.1). |
| `extension/src/page/service.js`, `markdownify.js` | Drive a service tab for a talk (spec §11) and read an answer as Markdown. |
| `extension/src/ui/` | Popup menu, the Ask AI, export and talk windows (demo mode for screenshots). |
| `bridge/aishell.py` | The bridge: HTTP gate, CLI, MCP server, ask jobs. One file, no dependencies. |
| `tools/` | Build (`build.mjs`), manifest per target, ZIP writer, CRX3 packer, screenshots. |
| `tests/` | `*.test.mjs` (node:test) and `test_*.py` (unittest). |

## Commits

- One concern per commit. Every subject line starts with a prefix: `+` added · `-` removed ·
  `*` changed · `#` bug fixed · `!` critical to-do. Never start with "fix"/"changed"/"modified".
- **No AI traces anywhere**: no `Co-Authored-By` AI lines, no "Generated with" footers, no agent
  mentions in messages, comments, authorship or docs.
- Commits and tags are signed.

## The loop

1. Spec first (`docs/SPEC.md`), then the failing test, then the code. `npm test` green before every
   commit; `node tools/build.mjs` must succeed.
2. Push a working branch, open a pull request to `main`. Never push to `main`: the merge train is the
   only way in (see CONTRIBUTING.md).
3. Stable releases are manual — never cut one unless explicitly asked.

## Rules that are easy to break

- **The domain stays pure.** `extension/src/domain` imports nothing from the browser and is tested
  under Node.
- **Two command tables, one truth.** `COMMANDS` exists in `commands.js` and in `aishell.py`; a test
  compares them. Change both or the build goes red.
- **The page never speaks for the owner.** What the owner writes or switches in the step log counts only from
  trusted events inside the closed shadow root.
- **The port gates everything.** No code path may reach the bridge while `portEnabled` is false.
- **No dependencies** in the extension, the bridge or the tools. CI may use `npx web-ext` for linting
  and signing only.
- **Visible, not stealthy.** Every command an agent runs shows in the step log of its tab. Do not add
  commands that act without a trace.
- Provider selectors are a hypothesis about third-party pages; keep them in `providers.js` and fail
  loudly ("composer not found") rather than guess.

## Sourcing an implementation

Work down the house ladder (licence-compatible source → clean-room from an incompatible one →
reference material → trusted write-ups → agreement of untrusted sources) and record the rung in the
commit body and in SPEC §10. Constants and field names are copied exactly. Whatever the rung, the
result must agree with an oracle — the CRX3 packer, for one, is checked byte for byte against
Vivaldi's packer.

## README & repo conventions

The README follows the house frame enforced by `Hawkynt/RepositoryTemplate/repo-readme@v1` (GUI
mode: hero image and a Screenshots section). Screenshots are generated from the UI's demo mode by
`tools/screenshots.sh`; change the demo data, not the PNGs by hand. License: LGPL-3.0-or-later.
