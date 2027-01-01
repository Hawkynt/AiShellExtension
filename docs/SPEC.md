# AiShellExtension — specification

This document is authoritative. The README summarizes it; code and tests follow it. A behaviour that
is not written here is not promised.

## 1. Purpose

A browser extension for Chromium-based browsers (Vivaldi, Chrome, Edge, Brave) and Firefox that

1. lets a **local AI agent** steer the owner's own browser, visibly, through a local bridge — and only
   while the owner has the **port** switched on;
2. lets the owner **ask an AI from inside the browser** to do something in the browser;
3. turns a **temporary chat** on ChatGPT or Claude into a **permanent** one;
4. holds **talks** with online AIs (ChatGPT, Claude, Gemini, Google AI Mode, Bing AI Mode) and reads web
   pages as Markdown through the jina.ai **reader**, for the owner in a talk window and for agents as
   commands (§11).

## 2. Ubiquitous language

| Term | Meaning |
| --- | --- |
| **Bridge** | `aishell`, the local process listening on `127.0.0.1:8765`. It queues commands from agents and hands them to the extension. |
| **Browser** | One browser with the extension, connected to the bridge under a **browser name** (`vivaldi`, `firefox`, …), unique on that bridge. Several browsers can share one bridge. |
| **Port** | The extension's switch that decides whether it connects to the bridge at all. Off by default. Off means no agent can reach this browser. |
| **Agent** | Any local program that sends commands to the bridge: the `aishell` CLI, the `aishell mcp` server used by Claude Code or another MCP client, or an ask job. |
| **Command** | One JSON object `{ "cmd": <name>, … }` an agent asks the browser to run (§5). |
| **Target tab** | The tab a command acts on: `"active"` (default), `"agent"` (a dedicated tab the extension opens and reuses) or a numeric tab id. |
| **Owner's window** | The normal browser window the owner used last. The Ask AI window and other popups never count, also where the browser reports them as last focused (Firefox ignores the window-type filter): the extension remembers the last focused normal window itself. `"active"` is the active tab of this window. |
| **Step log** | The on-page panel in the target tab listing what the agent did, plus the orange outline on the element it touched. The owner can move and fold it, pause the agents in it and write to the agent (§5.1). |
| **Pause** | The owner's stop sign for every agent in this browser: while it is set, commands are refused, not queued (§5.1). |
| **Message** | What the owner writes in a tab's step log to the agent that steers the tab (§5.1). |
| **Chat provider** | A chat site the extension understands: ChatGPT (`chatgpt.com`, `chat.openai.com`) or Claude (`claude.ai`). |
| **Temporary chat** | A provider chat that the provider does not keep: ChatGPT's *Temporary Chat* (`temporary-chat=true` in the URL), Claude's *incognito* chat (`incognito` in the URL). |
| **Transcript** | The ordered list of turns `{ role: "user" \| "assistant", text }` read from a chat page. |
| **Handoff** | Making a temporary chat permanent: a new, normal chat on the same provider in which the old one is replayed. |
| **Replay step** | One exchange of the old chat — question, its files, the answer's text, code and pictures — sent as one message the provider answers by reproducing the old answer. |
| **Service** | An online AI the extension can talk to in a tab of its own (`chatgpt`, `claude`, `gemini`, `google`, `bing`), or the `jina` reader (§11). |
| **Talk** | A conversation with one service held by the extension: prompts and answers (Markdown, rendered pictures) kept in the extension's storage, readable by the owner and by agents (§11). |
| **Service tab** | The tab a talk's service runs in, opened behind the owner's current tab and reused for the talk's next prompt. |
| **Reader** | jina.ai's reader (`https://r.jina.ai/<url>`), which answers a web page as Markdown without opening it. |
| **Ask job** | A request typed into the extension's *Ask AI* window, run by the bridge through the configured agent command. |

## 3. The port

- **Given** a fresh install, **then** the port is off and the extension makes no request to the bridge.
- **When** the owner switches the port on (popup), **then** the extension long-polls `GET /next` on the
  bridge and runs each command it receives; the toolbar badge shows `ON` (green) while the bridge
  answers and `…` (amber) while it is switched on but the bridge is not reachable.
- **When** the owner switches it off, **then** polling stops at once, a command already received is
  answered with `{ "error": "port closed" }`, and the badge is cleared.
- The state is kept in `storage.local` (`portEnabled`) and survives a browser restart.
- Every request to the bridge carries the **browser name** (`X-AiShell-Browser`), the product and
  its version (`X-AiShell-Product`, e.g. `Vivaldi 7.8`), and a random **instance id**
  (`X-AiShell-Instance`, made once and kept in `storage.local`). The name defaults to the product in
  lower case: `firefox` (from `runtime.getBrowserInfo`), `vivaldi` (only older Vivaldi versions
  mark their tabs with `vivExtData`; current ones carry no marker an extension can read and report
  themselves as Google Chrome, checked 2026-12-13 — there the owner renames the browser), `edge`, `opera`, `brave`, `chrome`,
  else `chromium`. The owner can rename it in the popup (letters, digits, `-`, `_`; at most 32).
- A browser that renames itself is known to the bridge under the new name only: its earlier name is
  dropped as soon as the same instance polls under the new one.
- When the bridge answers `409` (another live browser holds the name), the badge shows `!` (red) and
  the popup says so; the extension retries every 10 s.
- The Chromium service worker may be stopped by the browser; an `alarms` tick every 30 s restarts the
  poll loop while the port is on.

## 4. The bridge (`aishell`)

`bridge/aishell.py`, Python 3.9+ standard library only.

| Subcommand | Behaviour |
| --- | --- |
| `serve` | Start the bridge on `127.0.0.1:8765` (`--port` or `AISHELL_PORT` to change; the extension's port setting must match). |
| `browsers` | List the connected browsers (§4.1). |
| `send '<json>'` | Submit one command, print the result. |
| `shot <file.png>` | Screenshot of the target tab. |
| `mcp` | MCP server on stdio (§6). Starts an embedded bridge when none is listening, otherwise forwards to it. |
| `ask '<text>'` | Run an ask job from the terminal, the same way the Ask AI window does. |
| `commands` | Print the command table (§5) as JSON. |

HTTP endpoints:

| Endpoint | Caller | Behaviour |
| --- | --- | --- |
| `GET /next` | extension | Next command for this browser, or `204` after 25 s; `409` when another instance holds the browser name. |
| `POST /result` | extension | `{ id, result }` for a command. |
| `POST /cmd` | agent | Queue a command for a browser and wait for its result: `bridgeTimeout` seconds (default 120) and `browser` (§4.1), fields the bridge removes before the command goes on. A command's own `timeout` (ms to wait for an element) passes through untouched. |
| `POST /ask` | extension | Start an ask job `{ prompt, context, after? }` for the asking browser; `after` is the window's previous job, which the new one continues. Answers `{ job }`. |
| `GET /ask/<job>?from=<n>` | extension | Events of the job from index `n`, whether it is busy and whether it has ended. |
| `POST /ask/<job>/say` | extension | Another request `{ prompt, context }` to the job's running agent; answers `{ job }`, a new job continuing the conversation when this one has ended. |
| `POST /ask/<job>/cancel` | extension | Stop the job. |
| `GET /status` | anyone with the header | `{ ok, version, extension: <seconds since the last poll of any browser, or null>, browsers }`. |
| `GET /browsers` | anyone with the header | `{ browsers: [{ name, product, idle }] }`: the connected browsers, `idle` seconds since each last polled. |

Every request must carry `X-AiShell: 1`; a request carrying an `Origin` must come from a
`chrome-extension://` or `moz-extension://` origin. Web pages cannot add the header without a CORS
preflight, which the bridge never grants; so no web page can drive it. The bridge listens on the
loopback interface only. It does not defend against other local processes: anything running as the
owner can already do what an ask job does.

A command not picked up within its timeout answers `{ "error": "timeout: is the port switched on?" }`.

### 4.1 Browser targeting

- A browser is **connected** while it has polled within the last 60 s. Each has its own queue; a
  command goes to exactly one browser and never to another.
- **Given** `browser` names a connected browser, **then** the command goes to it. **Given** it names
  none that is connected, **then** the answer is `{ error: "browser <name> is not connected; connected:
  <names>" }` at once.
- **Given** no `browser` and exactly one connected browser, **then** the command goes to it.
  **Given** several, **then** the answer is `{ error: "several browsers are connected (<names>): say
  which one with browser" }` at once. **Given** none, **then** the command waits for the first browser
  to poll, until its timeout.
- An ask job runs for the browser that asked: its agent's commands go there unless they name another
  (`AISHELL_BROWSER` in the agent's environment, `aishell mcp --browser`).
- The CLI takes `--browser <name>` for `send` and `shot`; `aishell browsers` lists the connected ones.

## 5. Commands

Every command takes an optional `tab` (target tab, §2) and an optional `say` (text for the step log;
default: the command and its main argument). Results are `{ ok: true, … }` or `{ error: "<text>" }`.

Elements are found by `selector` (CSS) or by `text` (the exact visible text of a button, link, label,
option or menu item). Commands that need an element wait up to `timeout` ms (default 10 000) for it.

| Command | Arguments | Result |
| --- | --- | --- |
| `tabs` | — | `tabs: [{ id, url, title, active }]` of the owner's window |
| `open` | `url`, `background` | a new tab, becomes the agent tab; `tab: id`. It comes to the front, unless `background: true`: then it opens behind the owner's current tab and the browser window is not raised, so an agent working many tabs does not pull the browser forward |
| `navigate` | `url` | loads the URL in the target tab and waits for it |
| `activate` | — | focuses the target tab |
| `back` / `forward` / `reload` | — | history navigation in the target tab |
| `close` | — | closes the target tab |
| `screenshot` | — | `png: <data URL>` of the visible part |
| `inspect` | `chars` (1500) | `value: { url, title, fields, buttons, links, headings, text }` |
| `outline` | `selector`?, `depth` (12), `limit` (400) | `value`: the element tree under the selector (default `main`, else `body`) without any text — tag, id, class, `data-*`/`role`/`aria-label` attributes, text length; `truncated` when `limit` elements were reached |
| `text` | `selector`? | `value`: inner text of the element or the page |
| `click` | element | clicks it |
| `fill` | element, `value` | replaces an input's / textarea's value the way a framework notices |
| `type` | element, `value`, `clear`? | types into a rich-text editor (contenteditable); with `clear` it empties the editor first and gives it time to take that in (ProseMirror reads the change back a moment later, and would drop text that came before): first as a paste, then as `insertText`; when neither changes the editor (Firefox content scripts, editors that ignore synthetic paste) it writes the text into the editor itself (lines split at `\n` into `<br>`), with `clear` replacing what was there, and fires `beforeinput` and `input` (`inputType: insertText`) so the page's framework notices. `value`: the editor's text afterwards (80 chars) |
| `select` | element, `value` | picks a `<select>` option by value or visible text |
| `press` | `key`, element? | dispatches keydown/keyup for `key` (`Enter`, `Escape`, `Tab`, …) |
| `scroll` | element? or `y` | scrolls the element into view, or the page by `y` pixels |
| `wait` | element or `ms` | waits for the element or for `ms` |
| `eval` | `code` | `value`: JSON of the expression's result, evaluated in the page (subject to the page's CSP) |
| `upload` | element, `files` | puts local files into a file input (`<input type=file>`) as if the owner had picked them, then fires `input` and `change`; `value`: the file names. `files` is a list of absolute paths; the agent side (`aishell send`, `aishell mcp`) reads them and sends `{ name, type, data }` (data base64) to the browser, at most 32 MiB in all. A missing file, a directory or a larger total is refused before anything is sent; an element that is not a file input answers `{ error: "not a file input" }` |
| `chats` | `offset` (0) | `value: { items: [{ id, title, updated }], total }`: one page (100) of the owner's ChatGPT chats, read through the target tab, which must be a ChatGPT tab |
| `permanent` | — | starts the handoff (§8) of the target tab's temporary chat; `job: id` |
| `export` | `format`, `dialect`?, `visuals`? (true), `ids`? | starts an export (§8.1) of the target tab's chat in `format` (an §8.1 format id: `markdown`, `html`, `pdf`, `docx`, `pptx`, `xlsx`, `png`, `json`, `tavern`, `ooba`, `text`), Markdown in `dialect` (§8.1, default `gfm`); with `ids`, those ChatGPT chats into one zip; `job: id` |
| `job` | `job` | `value: { state, progress, result }` of a job: `state` is `running`, `done` or `failed` |
| `ask` | `prompt`, `service` or `talk`, `wait` (50 000) | sends `prompt` to `service` in a new talk, or to the service of the existing `talk` (§11); answers `value: { talk, answer, visuals }` once answered, or `value: { talk, job }` when `wait` ms pass first; the job's `result` is that answer. `answer` is Markdown, rendered pictures named `[visual: <name>]` |
| `talks` | `offset` (0) | `value: { items: [{ id, service, title, turns, updated }], total }`: 50 talks, newest first |
| `talk` | `talk` | `value: { id, service, title, url, markdown }`: the talk as Markdown, every prompt and answer |
| `listen` | `wait` (50 000, at most 300 000) | waits for the owner (§5.1) with `say` as the question in the target tab's step log: `value: { messages: [<text>], paused }` |
| `reader` | `url` | `value: { title, url, markdown }`: the page through the reader (§11), without a tab |

A command name outside this table answers `{ error: "unknown command <name>" }` without touching a tab.
Validation (known name, required arguments present and of the right type) happens before execution. Argument types are `string`, `number`, `boolean` and `array` (a JSON list).

**Jobs.** `permanent`, `export` and an `ask` past its `wait` take minutes. They answer at once with a job id and run on while the
port goes on with the next command; `job` reports their `progress` line and, once done, the `result`:

- `permanent`: what the handoff answers (`steps`, `files`, `notice`).
- `export`: `done`, `notes` and `files`, the absolute paths of the saved files in the owner's download
  folder (in Firefox a PDF is saved through the browser's own dialog and has no path). Format `text`
  answers `text` instead and leaves the clipboard alone.
- `ask`: `{ talk, answer, visuals }`.
- A failed job carries `error`; so does an export of several chats of which none could be read. Jobs live in the browser's session: a browser or extension restart
  forgets them (`unknown job`).

An export runs in an export window the extension opens behind the owner's current tab and closes when
the job ends. PDF in a Chromium browser needs the permission the owner grants once from the export
window (§8.1); without it the job fails and says so.

**Owner only.** The port switch, the pause, the browser's name, the bridge port and *Ask AI* are not commands: no
agent can open the port, rename a browser or start an agent.

Every executed command is appended to the step log of its tab (last 60 entries kept, 18 shown).

Every command has a **deadline** in the browser: `screenshot` 10 s; `open`, `navigate`, `back`,
`forward`, `reload` 60 s; `chats` and `reader` 60 s; `ask` and `listen` their `wait` plus 15 s; a command waiting for an element or for `ms` that wait plus 10 s (its
`timeout` defaults to 10 000 ms); any other 30 s. A command past its deadline answers
`{ error: "<cmd> did not finish within <n> s" }` and the port goes on with the next command; a
screenshot adds that a hidden or covered window draws nothing in Chromium-based browsers and that
`activate` brings it to the front. A browser API that never returns can therefore not stop the port.

### 5.1 The owner answers

The step log is the owner's side of the conversation as well.

**Moving.** The owner drags the panel by its title bar to any place in the window; it never leaves the
window, also when that shrinks. The place is kept as the distance to the nearest edges in
`storage.local` and used in every tab. `–` folds the panel to its title bar.

**Pausing** holds for the whole browser, is switched in any step log or in the popup, is kept in
`storage.local` until the owner resumes, and shows `❚❚` in the badge.

- **Given** a pause, **when** a command arrives, **then** it is refused at once with an error starting
  `paused by the owner: nothing was done`. It is not queued: after a pause the page may look different, and the
  agent has to look again. Only `listen` works.
- **When** the owner pauses while a command runs, **then** the command answers `paused by the owner while
  <cmd> was running; it may be half done` at once, and the page agent ends it before its next step: an element
  still waited for is not clicked, a text being typed stops.
- What is not a step of an agent in a page goes on: a running `export`, `permanent` or `ask` job.

**Messages.** What the owner writes in the panel (Enter sends, Shift+Enter breaks the line, at most 4 000
characters) goes to the agent that acted in this tab last.

- An agent names itself with the command's `agent` field, `<name>#<random>`. `aishell mcp` fills it in from the
  client's `clientInfo.name`; the panel shows the name. Commands without it count as one agent.
- A message travels with the result of that agent's next command, whichever it is, as `owner: [<text>]`; the
  MCP server adds each as a text item `Message from the owner, written in the step log: …`. Every message is handed over once;
  one the bridge did not take stays unread. When another agent takes the tab over, unread messages of the tab
  go to that one.
- `listen` waits for a message, or for the end of the pause it was called in, and runs beside the port loop, so other
  commands go on. A newer `listen` of the same agent ends its earlier one with no messages. In a tab
  the panel cannot be shown in, it answers an error, except during a pause.
- The panel says whether the agent is waiting for the owner, and how many messages it has not read. The bridge cannot wake an
  agent that has ended its turn.
- While the owner needs the panel (a pause, a waiting agent, an unread message, a text not sent yet), it
  comes back after a page load, with the text not sent yet.
- While the owner types, element commands wait up to 5 s for 1.5 s without a key, so that an agent's focus does not catch the
  owner's keys; afterwards the cursor returns to the panel.

**The page cannot speak for the owner.** The panel lives in a closed shadow root and reacts to trusted
events only, so scripts of the page (and `eval`) can neither read it nor write, send or resume in it. A page can
still listen to the keys typed in its window: the panel is not a place for passwords.

## 6. MCP server

`aishell mcp` speaks the Model Context Protocol (JSON-RPC 2.0, one message per line on stdio). It
answers `initialize` (echoing the client's `protocolVersion` when it is one of `2024-11-05`,
`2025-03-26`, `2025-06-18`, `2025-11-25`, else the newest), `tools/list`, `tools/call`,
`resources/list`, `resources/read` and `ping`, and ignores notifications.

The server **advertises what it offers**, so an agent needs no other documentation:

- `initialize` answers `serverInfo { name: "aishell", version }`, capabilities `tools` and
  `resources`, and `instructions`: what the bridge is, that the owner sees every step and must have
  the port on, how tabs and browsers are targeted, the browsers connected at that moment, the
  commands in one line each, and the house rules of ask jobs (no passwords, payments, purchases,
  deletions or messages to others without the owner), and how the owner answers and pauses (§5.1).
- Tools: each §5 command is one tool named `browser_<cmd>`, its input schema derived from the same
  table plus the optional `tab`, `say` and `browser`; `aishell_browsers` lists the connected browsers;
  `aishell_status` answers the bridge status (§4).
- Resources: `aishell://guide` (the instructions, Markdown), `aishell://commands` (the command table,
  JSON), `aishell://browsers` (the connected browsers, JSON).

`browser_screenshot` returns an `image` content item; other tools return their result as JSON text. A
result carrying `error` is returned with `isError: true`. `--browser <name>` sets the browser used when
a tool call names none.

## 7. Ask AI

- The popup's *Ask AI…* opens a small window (`ui/ask.html`). The owner types a request; the window
  sends `{ prompt, context: { url, title } }` of the tab that was active when the window opened.
- The port must be on: the agent acts through it. If it is off, the window says so and offers to
  switch it on.
- The bridge runs the **agent command**. Default: `claude -p --input-format stream-json
  --output-format stream-json --verbose --permission-mode auto --strict-mcp-config --mcp-config <aishell
  mcp> --allowedTools mcp__aishell --append-system-prompt <browser instructions>`.
  - It runs in Claude Code's permission mode `auto`: a headless agent cannot ask the owner, and in `auto`
    every action outside the allow list is judged by Claude Code's own safety check instead of being
    refused. `AISHELL_PERMISSION_MODE` picks another mode (`dontAsk` keeps the agent to the allow list).
  - `claude` is looked up on `PATH`, then in its usual install places `~/.local/bin/claude` and
    `~/.claude/local/claude` (on Windows with an extension from `PATHEXT`, e.g. `claude.exe`): a bridge
    started as a service sees only a minimal `PATH`. When no agent can be started, the job ends with an error naming what was missing and `AISHELL_AGENT`, then
    `agent did not start`.
  - `AISHELL_AGENT` replaces it: a shell command line that receives one request on stdin and whose
    stdout is shown line by line; it runs once per request.
- **One window, one live conversation.** The default agent stays running for the window: each request
  is written to its stdin as a stream-json user message, also while it is still working on an earlier
  one, which it then takes into account at once. The window's input is never locked.
  - The job is **busy** from a request until the agent's next `result` line, which ends the turn
    (`finished`). *Stop* is offered while it is busy and ends the agent.
  - After 30 minutes without a request (`AISHELL_IDLE` seconds) the bridge closes the agent's stdin and
    the job ends; so does *Stop*. A request to an ended job starts a new one that continues the
    conversation: the default agent with `--resume <session id>` (the `session_id` of its stream-json
    output), an `AISHELL_AGENT` command with the earlier requests and its answers ahead of the new one.
  - Closing the window does not stop the agent; the idle limit does. A new window starts a new
    conversation.
- Events shown in the window: the agent's text, each tool it calls, errors, the end of each turn and
  the end of the job. Stream-JSON lines are interpreted; other lines are shown as text.

## 8. Handoff (temporary → permanent)

No provider lets a conversation be imported or past answers be injected; only what the provider itself
writes in a chat is stored and shows on every device. The handoff therefore **replays** the old chat in
a new one: it asks the provider to reproduce each old answer itself, so the new chat holds the
conversation as the provider's own replies — rendered, with charts redrawn by running their code.

- The popup's *Make this chat permanent* is enabled when the active tab belongs to a chat provider;
  the popup says whether it recognized the chat as temporary (by URL, §2). It stays enabled for a chat
  not recognized as temporary, because the providers may change their URLs and copying a permanent
  chat into a new one does no harm.
- **When** chosen, **then** the extension reads the old chat, opens the provider's new chat page as a
  new tab next to it, and sends one **replay message** per **replay step**, each after the provider has
  finished answering the previous one. The temporary chat tab stays open and is never reloaded.
- A **replay step** is one exchange of the old chat: the owner's question, the files the owner attached
  to it, and what the provider answered — its text, the code it ran, and the pictures that code did not
  draw. A question without an answer (the last one, say) is a step without an answer.
- The **replay message** of a step is the question's text, then a separator and the instruction
  (`Restoring an earlier conversation, step <n> of <m>.`) to reproduce the attached `answer-<n>.md`
  exactly, with its formatting, adding nothing; when the step has code, first to run the attached
  `code-<n>.py` with the code tool so its charts and files appear again; when it has pictures, to show
  the attached pictures where the answer refers to them. Attached are the question's own files (under
  their original names, so code finds them), `answer-<n>.md`, `code-<n>.py` and the pictures. A step
  without an answer sends the question alone. At most 9 files go in directly (the question's files,
  the answer, the code, then pictures); the rest go into `more-files.zip`.
- The new chat's composer is waited for (30 s); after each send the reply is waited for until the
  provider's stop control has been absent for 2 s and a new answer exists (at most 5 min a step).
  Progress shows as `<n>/<m>` on the toolbar badge. When a step fails (composer, send, upload or reply
  timeout), the replay stops there with a notice naming the step and the reason; the steps sent so far
  stay. The background keeps itself alive while a replay runs.
- **Reading the old chat (ChatGPT).** When the tab is a ChatGPT chat whose URL carries the conversation
  id (`/c/<id>`), the steps come from ChatGPT's own conversation data, the data its page loads, through
  the owner's signed-in session and inside the browser only:
  - the session token comes from `/api/auth/session`; the conversation from
    `/backend-api/conversation/<id>`; a file from `/backend-api/files/download/<file id>` (uploads,
    image pointers) or `/backend-api/conversation/<id>/interpreter/download?message_id=…&sandbox_path=…`
    (files code interpreter wrote), each answering a signed `download_url` that is then fetched;
  - the messages are the current branch, from `current_node` up its parents; hidden, system and
    reasoning messages, thinking preambles, file-search results, file contents read for the model and
    empty replies are skipped. A step starts at each of the owner's messages; code sent to the Python
    tool (recipient containing `python`) is the step's code, in order; pictures from tool messages
    (image generation) and from code output without any code in the step are its pictures; the
    answer's text keeps `sandbox:` links as they are, because running the code recreates those files;
  - a file that cannot be downloaded or is larger than 25 MB is left out and named in the replay
    message of its step and in the closing notice;
  - when the conversation data cannot be read (not signed in, team workspace, changed interface), the
    steps come from the screen transcript (text only) and the owner is told why files are missing.
- **Reading the old chat (screen).** For other providers, and as the fallback, the transcript is read
  from the page in two ways, the first that finds turns wins:
  1. **turn selector** — the provider's selector for whole turns, the role from an attribute or from
     matching the user selector;
  2. **structure** — the provider's *user anchors* (selectors that only mark the owner's messages)
     are found; the conversation list is their lowest common ancestor (for a single anchor: the first
     ancestor with two or more children that have text). Each child of the list with text is a turn:
     a child holding an anchor yields the user turn(s), and any text it holds beyond them an assistant
     turn; any other child is an assistant turn. Children that are forms, headers, footers, navigation
     or hold the composer are skipped.
  Lines that are only an accessibility label (`You said:`, `ChatGPT said:`, `Claude said:`) are
  dropped. Consecutive user turns, and consecutive assistant turns, make one step.
- An empty transcript answers "No messages found", with the number of turn-selector and user-anchor
  matches, and opens nothing.
- *Export chat…* opens the export window (§8.1); it works on any chat of a provider, temporary or not.
- Injected page scripts redefine themselves on every injection, and the page agent steps aside only for
  a copy whose extension instance still lives, so an extension update never needs a page reload.
- The provider page structure is not a published interface. Selectors live in one table
  (`src/domain/providers.js`) and are a hypothesis checked against the live sites; a mismatch shows up
  as an empty transcript or "composer not found", never as a silent wrong action.

### 8.1 Export

The export window (`ui/export.html`, opened from the popup's *Export chat…* for the active chat tab)
writes a chat to a file. Formats and features follow pionxzh/chatgpt-exporter (MIT), with one addition:
**rendered visuals** — diagrams, charts, maps, widgets and every other picture the page draws that the
conversation data holds no file for — are exported as images. They used to be skipped.

- **Formats**
  | Format | File | Content |
  |---|---|---|
  | Markdown | `.md`, or `.zip` with `files/` when there are images or files | `# <title>`, a metadata block (source URL, exported, model when known), then `## You` / `## <provider>` per turn; images and visuals as `![name](files/name)`, attached and generated files as `[name](files/name)` |
  | HTML | `.html`, one self-contained file | the same document rendered (headings, paragraphs, lists, block quotes, tables, fenced and inline code, emphasis, links, rules); images and visuals embedded as `data:` URLs, files as download links |
  | PNG | `.png`, or `.zip` of `part-<n>.png` | the HTML document shown in an extension tab and captured while scrolling; a part is at most 16 000 px high |
  | PDF | `.pdf` | the HTML document printed with selectable text (A4, backgrounds, 12 mm margins): in Chromium browsers through the `debugger` permission (`Page.printToPDF`), requested on first use; in Firefox through `tabs.saveAsPDF`, which asks where to save |
  | Word | `.docx` | the document as Office Open XML (ECMA-376): title, metadata, a *You* / *<provider>* heading per turn, headings, paragraphs with bold, italic, strike, code and links, bullet and numbered lists (three levels), block quotes, code blocks (monospace, shaded), tables, rules, and images and visuals at their size (at most the text width) |
  | PowerPoint | `.pptx` | a title slide, then per turn slides headed *You* / *<provider>* holding at most 14 lines of text each (code in monospace); every image, visual and table on its own slide, scaled to fit; tables are rendered to images |
  | Excel | `.xlsx` | sheet *Conversation* (turn, speaker, text, files); then one sheet per table in the chat (*Table 1* …), header bold, numbers as numbers |
  | JSON | `.json` | ChatGPT's own conversation data, unchanged, in an array (the *official* format) |
  | SillyTavern | `.tavern.jsonl` | `{ user_name: "You", character_name: "Assistant" }`, then per text message `{ name, is_user, is_name, send_date, mes, swipes: [mes], swipe_id: 0 }` |
  | text-generation-webui | `.ooba.json` | `{ internal, visible }`: pairs `[user, assistant]` built as in chatgpt-exporter |
  | Copy as text | clipboard | `You:` / `<provider>:` blocks; images and visuals as `[image]` |
  The JSON formats need ChatGPT's conversation data; for other providers they are not offered.
- **Markdown dialects** (Markdown only; default GitHub). What a dialect cannot show is rewritten into
  what it can, else drawn to a PNG and inserted instead of the original:
  | Dialect | Tables | Task lists | Strike | Math | Diagram code it renders | Raw HTML | SVG images |
  |---|---|---|---|---|---|---|---|
  | GitHub (GFM) | yes | yes | yes | yes | mermaid, geojson, topojson, stl | sanitized | yes |
  | GitLab (GLFM) | yes | yes | yes | yes | mermaid, plantuml | sanitized | yes |
  | CommonMark | no | no | no | no | — | yes | yes |
  | Obsidian | yes | yes | yes | yes | mermaid | yes | yes |
  | Pandoc | yes | yes | yes | yes | — | yes | yes |
  | Original Markdown (Gruber) | no | no | no | no | — | yes | yes |
  | Basic (no HTML) | no | no | no | no | — | no | no |
  - a table: kept as a pipe table; without tables but with HTML as an HTML `<table>`; else drawn to a PNG
    (`table-<n>.png`) and inserted instead;
  - a task list item `- [ ]` / `- [x]`: without task lists `- ☐` / `- ☑`;
  - `~~strike~~`: without strike but with HTML `<del>strike</del>`; else left as it is;
  - math: ChatGPT writes `\( … \)` and `\[ … \]`; dialects with math get `$ … $` and `$$ … $$`, the others
    keep it as inline code and a `math` code block;
  - a diagram fence followed by its visual: when the dialect renders that language the fence stays and
    the visual is dropped (the reader draws it); otherwise the visual replaces the fence;
  - visuals drawn from an SVG are saved as `visual-<n>.svg` (vector) where the dialect shows SVG images,
    else as PNG. The HTML, PDF and PNG exports also use the SVG.
- **File names**: `<provider>-<title>-<yyyy-mm-dd-hhmm>.<ext>`; the title is reduced to letters, digits
  and `-`, at most 60 characters; without a title the provider's name stands alone.
- **Turns** come from ChatGPT's conversation data (§8, reading the old chat) with every image and file
  downloaded, else from the screen transcript. Each turn keeps the ids of the messages it was made of.
- **Rendered visuals** (option, on by default): the page script `page/visuals.js` scrolls the chat from
  top to bottom (the page renders only the turns near the viewport) and collects, per answer:
  - `svg` and `canvas` elements at least 32 × 32 px, `iframe`s at least 64 × 64 px, and `img`s at least
    64 × 64 px that are not a file of the conversation data (ChatGPT serves those from `estuary` or
    `oaiusercontent` URLs, already exported as files); nothing inside a button, a link list or the
    composer, nothing nested in another collected visual;
  - an SVG is kept as SVG source with its computed styles inlined, and drawn onto a canvas at twice the device pixel ratio, on
    the page's background colour; a canvas is read directly; when that fails (a tainted canvas, a
    cross-origin image or frame), the visual is scrolled into view and cut out of a screenshot of the tab
    (only possible while the tab is visible; otherwise it is listed as missing);
  - each visual records the message ids of its answer (`data-chatgpt-selection-message-id`,
    `data-chatgpt-search-message-ids`), the answer's position among the answers, and the last 80
    characters of text before it in the answer.
- **Placing visuals** (`placeVisuals`): a visual goes into the turn holding one of its message ids, else
  into the assistant turn at its position, else into the last turn. Inside the turn it follows the block
  (paragraph, list, table, fenced code) that contains the text before it, matched with whitespace and
  Markdown markup ignored; when that block is followed directly by a fenced block of a diagram language
  (`mermaid`, `dot`, `graphviz`, `plantuml`, `svg`, `vega`, `vega-lite`), after that fence; without a
  match at the end of the turn. In the text a visual is `[visual: <name>]`, named `visual-<n>.png`.
- **Export several chats** (ChatGPT): the window lists the owner's conversations
  (`/backend-api/conversations?offset=<n>&limit=100&order=updated`, newest first, more on demand); the
  chosen ones are exported in the chosen format into one `chatgpt-export-<yyyy-mm-dd-hhmm>.zip`, one
  file (or folder, for Markdown with files) per chat; the official JSON is one `conversations.json`.
  Rendered visuals for several chats are optional (off by default): each chat is then opened in a
  background tab that is closed afterwards; only visuals that can be drawn without a screenshot are kept.
  PDF for several chats needs a Chromium browser: Firefox saves every PDF through its own dialog.
- Progress and the result show in the window; a chat or file that fails is named, the rest is exported.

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
- Word, PowerPoint and Excel files: ECMA-376 Office Open XML (reference material; rung 3), written by
  `src/domain/office.js`, checked by opening them in LibreOffice. Dialect capabilities from the dialects'
  own documentation (GitHub Flavored Markdown spec and GitHub docs on math and diagrams, GitLab Flavored
  Markdown docs, CommonMark 0.31 spec, Obsidian help, Pandoc manual, Gruber's Markdown syntax).
- Export formats: ported from `pionxzh/chatgpt-exporter` (MIT, `src/exporter/json.ts`,
  `src/utils/conversion.ts`, `src/exporter/text.ts`, `src/api.ts`): official JSON, SillyTavern JSONL
  fields, Ooba pairing, text layout, conversation list endpoint. Markdown rendering for the HTML export
  (`src/domain/markdown.js`) is written from CommonMark/GFM (reference material) for the blocks chat
  answers use. Rendered visuals are the extension's own: chatgpt-exporter skips them.
- MCP: modelcontextprotocol.io specification.
- The page agent and the long-poll bridge descend from the owner's own `loom bridge` prototype.
- Service page structure (§11): read from the live sites on 2026-12-22 (rung 3, the sites themselves);
  a hypothesis like the chat provider selectors. Reader: jina.ai reader documentation
  (`r.jina.ai/<url>`, `X-Return-Format: markdown`). HTML → Markdown in `src/page/markdownify.js`
  follows the conventions of Turndown (MIT) and GFM tables, written for the elements chat answers use.

## 11. Talks

A **talk** is a conversation with one **service**, held by the extension in a **service tab** of its
own. The owner talks in the talk window; agents use `ask`, `talks`, `talk` and `reader` (§5), only while
the port is on like every command. A talk the owner held is readable by agents and the other way round:
the owner can talk to Bing, then ask a local agent to work with what Bing said.

| Service | Name | Where | Kept by the service? |
| --- | --- | --- | --- |
| `chatgpt` | ChatGPT | `https://chatgpt.com/?temporary-chat=true` | no: Temporary Chat |
| `claude` | Claude | `https://claude.ai/new?incognito` | no: incognito chat |
| `gemini` | Gemini | `https://gemini.google.com/app`, temporary chat switched on before the first prompt | no: temporary chat |
| `google` | Google AI Mode | `https://www.google.com/search?udm=50&q=<first prompt>` | in the account's AI Mode history |
| `bing` | Bing AI Mode | `https://www.bing.com/copilotsearch?q=<first prompt>` (Copilot itself needs a Microsoft sign-in) | in Bing's history |
| `jina` | jina.ai reader | `https://r.jina.ai/<url>`, the prompt is the address (see *Reader*); no tab | — |

A service that wants a sign-in shows its sign-in page in the service tab; the owner signs in there.

**A talk** is `{ id, service, title, url, created, updated, turns: [{ role, text, at, visuals, service? }], visuals, error? }`:
`title` is the first prompt (at most 80 characters), `url` the service tab's last address, `text`
Markdown, `visuals` the answer's rendered pictures `[{ name, b64 }]` (PNG) placed in `text` as
`[visual: <name>]` the way §8.1 places them, named `<talk id>-<n>.png` (`visuals` counts them);
`error` is why the last ask failed. Talks live in the extension's local storage; they stay until
the owner deletes them.

**Asking.** One prompt at a time per talk; a second one while the service answers is refused
(`the talk is still waiting for <service>`).

1. The service tab: the talk's tab while it is open and still on the service; else a new tab behind the
   owner's current tab, in the owner's window, never in front. A new tab of a talk that has turns gets
   the earlier turns ahead of the prompt ("Earlier in this conversation: …", the newest that fit in 12 000
   characters, 1 800 for `google` and `bing`), so the service knows what was said. A first message longer
   than that is refused. `google` and `bing` take the first prompt in the
   address.
2. In the tab: wait for the composer (30 s; else `composer not found`), switch on the temporary chat
   where the table says so, enter the prompt, wait until the send button is ready (20 s; else
   `the send button never became ready`), send.
3. Wait for the answer: a new answer element, no busy marker of the service, and its text unchanged for
   2.5 s; at most 5 minutes (`no answer from <service> within 5 minutes`). A page that after 30 s shows
   neither an answer nor a composer — a sign-in, consent or captcha page — ends the ask with
   `<service> shows no conversation in its tab …`; the owner deals with it in the service tab.
4. Read the last answer as Markdown — headings, paragraphs, emphasis, inline and fenced code (with the
   language), lists (nested, tasks), quotes, tables, links, images — leaving out buttons and other page
   controls, plus its rendered visuals (§8.1, without screenshots). An empty answer is
   `<service> answered nothing readable`.

The ask shows in the step log of the service tab. A service tab closes after 15 minutes without a prompt
and when its talk is deleted; the talk itself stays.

**Reader.** `GET https://r.jina.ai/<url>` with `X-Return-Format: markdown`; the answer's `Title:` and
`URL Source:` lines give `title` and `url`, the rest is `markdown`. An HTTP error answers
`{ error: "reader: HTTP <status>" }`. The address a prompt to `jina` reads: an `http(s)` URL as it is; a
bare host such as `example.org/page` with `https://` in front; an empty prompt the talk's page again, or
in a new talk the page the window was opened from. Any other text is refused with `the reader reads web
pages: give an address (https://…); to ask about this page, pick an AI`.

**Asking about a page.** In a reader talk the window offers an AI next to the prompt box (ChatGPT first).
A prompt that is not an address continues the same talk with that AI: the talk's service becomes the AI,
the question shows as typed, and the conversation goes on there. The AI's first message is `About the web
page "<title>" (<url>):`, the page's Markdown (the page read last), `---` and the question, without other
context. The page is shortened to fit 12 000 characters, ending in `[… page shortened]`. Google and Bing
take their first message in the address (1 800 characters), so they get `About <url>: <question>` without
the page and look it up themselves. Each answer remembers the service that gave it (`service` on the
turn), so the reader's page and the AI's answers keep their names.

**Talk window.** The menu item *Talk to an online AI…* opens it; *Read this page as Markdown* opens it
reading the current tab through the reader. With `jina` picked, the prompt box starts with the address of
the page the window was opened from, so Enter reads it. It shows the talks (newest first), a service picker for a
new talk, the turns rendered as Markdown with their pictures, a prompt box and, while a service answers,
`<service> is answering…`. *Show tab* brings the service tab to the front, *Save* writes the talk in an
§8.1 format (Markdown in a dialect, HTML, PDF, Word, PowerPoint, Excel, text) to the download folder,
*Delete* removes it. A talk an agent holds updates in an open talk window as it goes. Outside the
extension the window shows demo data (screenshots).
