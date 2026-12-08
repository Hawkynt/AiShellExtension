# AiShellExtension — specification

This document is authoritative. The README summarizes it; code and tests follow it. A behaviour that
is not written here is not promised.

## 1. Purpose

A browser extension for Chromium-based browsers (Vivaldi, Chrome, Edge, Brave) and Firefox that

1. lets a **local AI agent** steer the owner's own browser, visibly, through a local bridge — and only
   while the owner has the **port** switched on;
2. lets the owner **ask an AI from inside the browser** to do something in the browser;
3. turns a **temporary chat** on ChatGPT or Claude into a **permanent** one.

## 2. Ubiquitous language

| Term | Meaning |
| --- | --- |
| **Bridge** | `aishell`, the local process listening on `127.0.0.1:8765`. It queues commands from agents and hands them to the extension. |
| **Port** | The extension's switch that decides whether it connects to the bridge at all. Off by default. Off means no agent can reach this browser. |
| **Agent** | Any local program that sends commands to the bridge: the `aishell` CLI, the `aishell mcp` server used by Claude Code or another MCP client, or an ask job. |
| **Command** | One JSON object `{ "cmd": <name>, … }` an agent asks the browser to run (§5). |
| **Target tab** | The tab a command acts on: `"active"` (default), `"agent"` (a dedicated tab the extension opens and reuses) or a numeric tab id. |
| **Step log** | The on-page panel in the target tab listing what the agent did, plus the orange outline on the element it touched. |
| **Chat provider** | A chat site the extension understands: ChatGPT (`chatgpt.com`, `chat.openai.com`) or Claude (`claude.ai`). |
| **Temporary chat** | A provider chat that the provider does not keep: ChatGPT's *Temporary Chat* (`temporary-chat=true` in the URL), Claude's *incognito* chat (`incognito` in the URL). |
| **Transcript** | The ordered list of turns `{ role: "user" \| "assistant", text }` read from a chat page. |
| **Handoff** | Making a temporary chat permanent: a new, normal chat on the same provider, seeded with the transcript. |
| **Ask job** | A request typed into the extension's *Ask AI* window, run by the bridge through the configured agent command. |

## 3. The port

- **Given** a fresh install, **then** the port is off and the extension makes no request to the bridge.
- **When** the owner switches the port on (popup), **then** the extension long-polls `GET /next` on the
  bridge and runs each command it receives; the toolbar badge shows `ON` (green) while the bridge
  answers and `…` (amber) while it is switched on but the bridge is not reachable.
- **When** the owner switches it off, **then** polling stops at once, a command already received is
  answered with `{ "error": "port closed" }`, and the badge is cleared.
- The state is kept in `storage.local` (`portEnabled`) and survives a browser restart.
- The Chromium service worker may be stopped by the browser; an `alarms` tick every 30 s restarts the
  poll loop while the port is on.

## 4. The bridge (`aishell`)

`bridge/aishell.py`, Python 3.9+ standard library only.

| Subcommand | Behaviour |
| --- | --- |
| `serve` | Start the bridge on `127.0.0.1:8765` (`--port` to change; the extension's port setting must match). |
| `send '<json>'` | Submit one command, print the result. |
| `shot <file.png>` | Screenshot of the target tab. |
| `mcp` | MCP server on stdio (§6). Starts an embedded bridge when none is listening, otherwise forwards to it. |
| `ask '<text>'` | Run an ask job from the terminal, the same way the Ask AI window does. |

HTTP endpoints:

| Endpoint | Caller | Behaviour |
| --- | --- | --- |
| `GET /next` | extension | Next queued command, or `204` after 25 s. |
| `POST /result` | extension | `{ id, result }` for a command. |
| `POST /cmd` | agent | Queue a command and wait for its result: `bridgeTimeout` seconds (default 120), a field the bridge removes before the command goes on. A command's own `timeout` (ms to wait for an element) passes through untouched. |
| `POST /ask` | extension | Start an ask job `{ prompt, context }`; answers `{ job }`. |
| `GET /ask/<job>?from=<n>` | extension | Events of the job from index `n`, and whether it has finished. |
| `POST /ask/<job>/cancel` | extension | Stop the job. |
| `GET /status` | anyone with the header | `{ ok, extension: <seconds since last poll or null> }`. |

Every request must carry `X-AiShell: 1`; a request carrying an `Origin` must come from a
`chrome-extension://` or `moz-extension://` origin. Web pages cannot add the header without a CORS
preflight, which the bridge never grants; so no web page can drive it. The bridge listens on the
loopback interface only. It does not defend against other local processes: anything running as the
owner can already do what an ask job does.

A command not picked up within its timeout answers `{ "error": "timeout: is the port switched on?" }`.

## 5. Commands

Every command takes an optional `tab` (target tab, §2) and an optional `say` (text for the step log;
default: the command and its main argument). Results are `{ ok: true, … }` or `{ error: "<text>" }`.

Elements are found by `selector` (CSS) or by `text` (the exact visible text of a button, link, label,
option or menu item). Commands that need an element wait up to `timeout` ms (default 10 000) for it.

| Command | Arguments | Result |
| --- | --- | --- |
| `tabs` | — | `tabs: [{ id, url, title, active }]` of the current window |
| `open` | `url` | a new tab, becomes the agent tab; `tab: id` |
| `navigate` | `url` | loads the URL in the target tab and waits for it |
| `activate` | — | focuses the target tab |
| `back` / `forward` / `reload` | — | history navigation in the target tab |
| `close` | — | closes the target tab |
| `screenshot` | — | `png: <data URL>` of the visible part |
| `inspect` | `chars` (1500) | `value: { url, title, fields, buttons, links, headings, text }` |
| `outline` | `selector`?, `depth` (12), `limit` (400) | `value`: the element tree under the selector (default `main`, else `body`) without any text — tag, id, class, `data-*`/`role`/`aria-label` attributes, text length; `truncated` when `limit` elements were reached |
| `text` | `selector`? | `value`: inner text of the element or the page |
| `restored` | — | `value`: the target tab's restored-view state (§8): storage key, whether an entry is stored and its size, whether the content script answers and what it last did, and the outcome of the last handoff |
| `click` | element | clicks it |
| `fill` | element, `value` | replaces an input's / textarea's value the way a framework notices |
| `type` | element, `value`, `clear`? | types into a rich-text editor (contenteditable) |
| `select` | element, `value` | picks a `<select>` option by value or visible text |
| `press` | `key`, element? | dispatches keydown/keyup for `key` (`Enter`, `Escape`, `Tab`, …) |
| `scroll` | element? or `y` | scrolls the element into view, or the page by `y` pixels |
| `wait` | element or `ms` | waits for the element or for `ms` |
| `eval` | `code` | `value`: JSON of the expression's result, evaluated in the page (subject to the page's CSP) |

A command name outside this table answers `{ error: "unknown command <name>" }` without touching a tab.
Validation (known name, required arguments present and of the right type) happens before execution.

Every executed command is appended to the step log of its tab (last 60 entries kept, 18 shown).

## 6. MCP server

`aishell mcp` speaks the Model Context Protocol (JSON-RPC 2.0, one message per line on stdio). It
answers `initialize` (echoing the client's `protocolVersion` when it is one of `2024-11-05`,
`2025-03-26`, `2025-06-18`, `2025-11-25`, else the newest), `tools/list`, `tools/call` and `ping`, and
ignores notifications. Each §5 command is one tool named `browser_<cmd>`, its input schema derived from
the same table. `browser_screenshot` returns an `image` content item; other tools return their result
as JSON text. A result carrying `error` is returned with `isError: true`.

## 7. Ask AI

- The popup's *Ask AI…* opens a small window (`ui/ask.html`). The owner types a request; the window
  sends `{ prompt, context: { url, title } }` of the tab that was active when the window opened.
- The port must be on: the agent acts through it. If it is off, the window says so and offers to
  switch it on.
- The bridge runs the **agent command** with the prompt on stdin. Default:
  `claude -p --output-format stream-json --verbose --strict-mcp-config --mcp-config <aishell mcp>
  --allowedTools mcp__aishell --append-system-prompt <browser instructions>`. The environment variable
  `AISHELL_AGENT` replaces it (a shell command line; it receives the prompt on stdin and its stdout is
  shown line by line).
- Events shown in the window: the agent's text, each tool it calls, errors, and the end of the job.
  Stream-JSON lines are interpreted; other lines are shown as text.
- Closing the window does not stop the job; *Stop* does.

## 8. Handoff (temporary → permanent)

- The popup's *Make this chat permanent* is enabled when the active tab belongs to a chat provider;
  the popup says whether it recognized the chat as temporary (by URL, §2). It stays enabled for a chat
  not recognized as temporary, because the providers may change their URLs and copying a permanent
  chat into a new one does no harm.
- **When** chosen, **then** the extension reads the transcript from the page, opens the provider's new
  chat page in the same tab's position as a new tab, waits for its composer, pastes the **handoff
  prompt**, and sends it. The temporary chat tab stays open.
- The handoff prompt is: a short instruction that the following is an earlier conversation to be
  continued, then the transcript as Markdown (`## User` / `## Assistant` sections), then an instruction
  to answer only with a one-line acknowledgement.
- A transcript longer than 12 000 characters is pasted as a file `conversation.md` (with only the
  instruction as text) instead of inline, since both providers accept pasted files.
- **Rich handoff (ChatGPT).** When the tab is a ChatGPT chat whose URL carries the conversation id
  (`/c/<id>`), the transcript is not read from the screen but from ChatGPT's own conversation data, the
  data its page loads, through the owner's signed-in session and inside the browser only:
  - the session token comes from `/api/auth/session`; the conversation from
    `/backend-api/conversation/<id>`; a file from `/backend-api/files/download/<file id>` (uploads,
    image pointers) or `/backend-api/conversation/<id>/interpreter/download?message_id=…&sandbox_path=…`
    (files code interpreter wrote), each answering a signed `download_url` that is then fetched;
  - the turns are the current branch, from `current_node` up its parents; tool calls, hidden and
    reasoning messages, thinking preambles, file-search results and empty replies are skipped, tool
    messages carrying images are kept as assistant turns; consecutive turns of one role are merged;
  - every image (uploaded, generated, code output) and every file (uploaded, generated) becomes an
    **asset** with a unique file name, and its place in the text a marker: `[image: <name>]`,
    `[attached file: <name>]`, `[generated file: <name>]`;
  - the assets are pasted with the handoff prompt. At most 9 files go in directly (images first,
    then in order of appearance, with `conversation.md` when the transcript is long counting as one);
    the rest go into `more-files.zip`. An asset that cannot be downloaded or is larger than 25 MB is
    marked `[file not available: <name>]` and named in the closing notice;
  - when the conversation data cannot be read (not signed in, team workspace, changed interface),
    the screen transcript is handed off instead and the owner is told why images and files are
    missing.
  The new chat still starts with a single message of the owner's: no provider lets past answers be
  replayed as its own.
- **Restored view.** Before the handoff the extension takes a **snapshot** of the old chat as rendered:
  the conversation list (for ChatGPT the parent of its `[data-virtualized-turn]` items, otherwise the
  container found as for the transcript) is copied as HTML with
  - every image replaced by a `data:` copy of what it showed (fetched in the old tab), every canvas by
    an image of it, `srcset`, ids and `contenteditable` removed, icon-only buttons (no text, no image)
    removed and the remaining buttons disabled;
  - when the snapshot cannot be taken, the handoff goes on without it.
  The snapshot, the title and the fetched files are kept in `storage.local` (`unlimitedStorage`) as
  `pending:<new tab id>` before the handoff message is sent. As soon as that tab shows a chat with an
  id (`/c/<id>` for ChatGPT, `/chat/<id>` for Claude), the entry moves to
  `history:<provider>:<chat id>` — claimed by the tab's content script, or by the background after
  the send, whichever comes first; the browser may stop the background in between. A pending entry is
  dropped when its tab closes. The background keeps itself alive while a handoff runs.
  Whenever a chat with such an entry is shown, a content script on the provider's site inserts the
  **restored view** as the first item of the conversation list: a header (`Earlier conversation,
  restored from a temporary chat on <date> — shown only in this browser by AI Shell`, with
  *Hide*/*Show*), the snapshot laid out as the list's own items (`display: contents`), and a file
  bar with the files as downloads. Elements of the snapshot whose text is exactly a file's name
  download that file when clicked. If the page removes the view it is inserted again. It follows the
  site's client-side navigation.
  The popup offers *Forget the restored view* on a chat that has one.
- *Save chat as Markdown* downloads the transcript (`<provider>-<yyyy-mm-dd-hhmm>.md`); it works on any
  chat of a provider, temporary or not.
- The transcript is read in two ways, the first that finds turns wins:
  1. **turn selector** — the provider's selector for whole turns, the role from an attribute or from
     matching the user selector;
  2. **structure** — the provider's *user anchors* (selectors that only mark the owner's messages)
     are found; the conversation list is their lowest common ancestor (for a single anchor: the first
     ancestor with two or more children that have text). Each child of the list with text is a turn:
     a child holding an anchor yields the user turn(s), and any text it holds beyond them an assistant
     turn; any other child is an assistant turn. Children that are forms, headers, footers, navigation
     or hold the composer are skipped.
  Lines that are only an accessibility label (`You said:`, `ChatGPT said:`, `Claude said:`) are
  dropped.
- An empty transcript answers "No messages found", with the number of turn-selector and user-anchor
  matches, and opens nothing.
- The provider page structure is not a published interface. Selectors live in one table
  (`src/domain/providers.js`) and are a hypothesis checked against the live sites; a mismatch shows up
  as an empty transcript or "composer not found", never as a silent wrong action.

## 9. Packaging

- One source tree; `tools/build.mjs` writes `dist/chromium/` and `dist/firefox/` with a manifest per
  target (Manifest V3; Chromium: `background.service_worker`, Firefox: `background.scripts` and
  `browser_specific_settings.gecko`).
- Artifacts: `aishell-chromium-<version>.crx` (CRX3, signed with the key in `CRX_PRIVATE_KEY`, else
  with a throwaway key), `aishell-chromium-<version>.zip` (for *Load unpacked* or a store),
  `aishell-firefox-<version>.xpi` (signed through AMO when `AMO_JWT_ISSUER`/`AMO_JWT_SECRET` are set,
  otherwise unsigned), and `aishell-bridge-<version>.py`.
- The extension version comes from `package.json`, which CI's shared `stamp-version` action stamps
  with the commit count as `X.Y.Z+N`; the build turns that into the extension version `X.Y.Z.N`.

## 10. Sources

- CRX3 container: Chromium `components/crx_file/crx3.proto` and `crx_verifier.cc` (BSD-3-Clause) —
  format re-implemented in `tools/crx3.mjs`; the extension id derivation is checked against Vivaldi.
- ZIP: PKWARE APPNOTE.TXT 6.3.x, stored/deflate entries only (`tools/zip.mjs`; stored only in the
  extension, `src/domain/zip.js`). CRC-32 polynomial 0xEDB88320.
- ChatGPT conversation data and file endpoints: ported from `pionxzh/chatgpt-exporter` (MIT,
  `src/api.ts`, `src/utils/conversationFiles.ts`): endpoint paths, skip rules, asset pointer and
  sandbox link patterns.
- MCP: modelcontextprotocol.io specification.
- The page agent and the long-poll bridge descend from the owner's own `loom bridge` prototype.
