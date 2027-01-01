# AiShellExtension

[![License](https://img.shields.io/github/license/Hawkynt/AiShellExtension)](https://github.com/Hawkynt/AiShellExtension/blob/main/LICENSE)
[![Language](https://img.shields.io/github/languages/top/Hawkynt/AiShellExtension?color=8957D5)](https://github.com/Hawkynt/AiShellExtension)

[![CI](https://github.com/Hawkynt/AiShellExtension/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Hawkynt/AiShellExtension/actions/workflows/ci.yml)
![Last Commit](https://img.shields.io/github/last-commit/Hawkynt/AiShellExtension?branch=main)
![Activity](https://img.shields.io/github/commit-activity/m/Hawkynt/AiShellExtension)

[![Stars](https://img.shields.io/github/stars/Hawkynt/AiShellExtension?color=FFD700)](https://github.com/Hawkynt/AiShellExtension/stargazers)
[![Forks](https://img.shields.io/github/forks/Hawkynt/AiShellExtension?color=008080)](https://github.com/Hawkynt/AiShellExtension/network/members)
[![Issues](https://img.shields.io/github/issues/Hawkynt/AiShellExtension)](https://github.com/Hawkynt/AiShellExtension/issues)
![Code Size](https://img.shields.io/github/languages/code-size/Hawkynt/AiShellExtension?color=4CAF50)
![Repo Size](https://img.shields.io/github/repo-size/Hawkynt/AiShellExtension?color=FF9800)

[![Release](https://img.shields.io/github/v/release/Hawkynt/AiShellExtension)](https://github.com/Hawkynt/AiShellExtension/releases/latest)
[![Nightly](https://img.shields.io/github/v/release/Hawkynt/AiShellExtension?include_prereleases&sort=date&filter=nightly-*&label=nightly&color=FF9800)](https://github.com/Hawkynt/AiShellExtension/releases)
[![Downloads](https://img.shields.io/github/downloads/Hawkynt/AiShellExtension/total)](https://github.com/Hawkynt/AiShellExtension/releases)

> A browser extension for Vivaldi, Chrome, Edge, Brave and Firefox that lets your local AI agent steer
> your own browser — visibly, and only while you switch the port on — lets you ask an AI to do things
> in the browser from inside the browser, and turns a temporary ChatGPT or Claude chat into a
> permanent one with one click.

![The toolbar menu](screenshots/popup.png)

## 🧭 Vision

Your browser is where your sessions, logins and tabs already are, so it is the natural place for an AI
assistant to help — but only on your terms. AI Shell makes the browser a shell an agent can work in:
every step it takes is shown in the page, the connection exists only while you allow it, and nothing
leaves your machine except what the agent itself sends to its model. The same extension rescues the
conversations you started in a temporary chat and then decided to keep.

## ✨ Features

- **AI shell port** — one switch in the toolbar menu decides whether a local agent can reach this
  browser. Off by default; the badge shows `ON` while connected.
- **Visible steering** — agents open, navigate, inspect, click, fill, type, select, press keys, scroll,
  wait, read text, evaluate scripts and take screenshots; each step is listed in an on-page log and the
  touched element is outlined.
- **You stay in the conversation** — drag that log out of the way or fold it, press *Pause* to stop every
  agent at once and *Resume* when you like, and write to the agent right there: it reads your text with its
  next step, or waits for it (`browser_listen`). So you can correct it, answer its questions or let it
  lead you through a site page by page.
- **Ask AI from the browser** — type a request in the *Ask AI* window; your local agent (Claude Code by
  default, any command you like) carries it out in the current tab while you watch.
- **Talk to online AIs** — *Talk to an online AI…* opens a chat window for ChatGPT, Claude, Gemini (in
  their temporary/incognito modes), Google AI Mode and Bing AI Mode without switching to them: each runs
  in a background tab, its answers come back as Markdown with tables, code and rendered charts, and a
  talk saves as Markdown, HTML, PDF, Word, PowerPoint, Excel or text. *Read this page as Markdown*
  fetches the page through the [jina.ai reader](https://jina.ai/reader/). Agents use the same talks
  (`browser_ask`, `browser_talks`, `browser_talk`, `browser_reader`): to save tokens, to get a second
  model's opinion, or to pick up a talk you held — talk to Bing, then ask your local agent to act on it.
- **Several browsers, one bridge** — Vivaldi, Firefox, Chrome, Edge … connect at the same time, each
  under its own name; an agent says which one to act in.
- **MCP server** — `aishell mcp` gives Claude Code, Codex, Antigravity or any MCP client a `browser_*`
  tool per command, including exporting a chat and making it permanent, and describes itself: what it
  can do, the rules, and which browsers are connected right now.
- **Make a temporary chat permanent** — reads a ChatGPT *Temporary Chat* or a Claude *incognito* chat
  and replays it in a normal chat, one exchange at a time: your question with its files goes in again,
  and the AI reproduces its old answer itself — re-running the code that drew charts and wrote files.
  The result is a real chat, rendered by the provider and the same on every device. For ChatGPT the
  original text, code and files come from its own conversation data; otherwise from the screen.
- **Export chat** — any ChatGPT or Claude chat as Markdown (GitHub, GitLab, CommonMark, Obsidian, Pandoc, original or
  HTML-free dialect), self-contained HTML, PDF, Word, PowerPoint, Excel, a PNG image, ChatGPT's JSON, SillyTavern or
  text-generation-webui JSON, or copied as text. Diagrams, charts, maps and widgets the page draws are exported as images
  (SVG where the format shows it); whatever a Markdown dialect cannot show, such as tables in CommonMark without HTML, is
  drawn to a picture instead. Several ChatGPT chats go into one ZIP. The formats follow
  [chatgpt-exporter](https://github.com/pionxzh/chatgpt-exporter).
- **One code base, every browser** — Manifest V3 for Chromium-based browsers and Firefox; CI builds a
  signed CRX, a ZIP and an XPI.

## 📦 Installation

Download from the [releases](https://github.com/Hawkynt/AiShellExtension/releases) (or the latest
nightly):

| Browser | File | How |
|---|---|---|
| Vivaldi, Chrome, Edge, Brave | `aishell-chromium-<v>.zip` | Unzip, open `vivaldi://extensions` (or `chrome://extensions`), switch on *Developer mode*, *Load unpacked*, pick the folder. |
| Vivaldi, Chrome, Edge, Brave | `aishell-chromium-<v>.crx` | With *Developer mode* on, drag the file onto the extensions page. Windows and macOS builds of Chrome accept off-store CRX files only through enterprise policy; use the ZIP there. |
| Firefox | `aishell-firefox-<v>.xpi` | Signed builds: open the file in Firefox. Unsigned builds: `about:debugging` → *This Firefox* → *Load Temporary Add-on*, or Firefox Developer Edition/Nightly with `xpinstall.signatures.required` off. Firefox 128 or newer. |

For agent features you also need the bridge, `aishell-bridge-<v>.py` (Python 3.9+, no packages).
The chat handoff needs neither the bridge nor the port.

### Updating

1. Replace the files of the unpacked extension and `aishell.py` in place. The same folder keeps the extension's
   id and settings.
2. Press *Reload* on AI Shell on the extensions page, in Firefox in `about:debugging` → *This Firefox*. Do it right
   away: until then the browser mixes old and new files. Firefox drops a temporary add-on when it
   closes; load it again after a restart.
3. Restart the bridge (`aishell.py serve`), then reload web pages that still show the old step log.
4. Restart agents that are connected over MCP: they see new tools only in a new session.

## 🚀 Quick start

Make a temporary chat permanent: open the temporary ChatGPT or Claude chat, click the AI Shell icon,
choose **Make this chat permanent**. A new tab opens with a normal chat in which the old one is
replayed; the toolbar badge counts the steps. Leave the tab open until the badge is gone.

Let an agent steer the browser:

```bash
python3 aishell.py serve                    # 1. start the bridge
# 2. click the AI Shell icon and switch "AI shell port" on
python3 aishell.py send '{"cmd":"navigate","url":"https://example.org"}'
python3 aishell.py send '{"cmd":"inspect"}'
python3 aishell.py shot page.png
python3 aishell.py browsers                 # which browsers are connected
python3 aishell.py send --browser firefox '{"cmd":"tabs"}'   # needed when several are
```

Give your agent the browser as tools (it starts its own bridge when none is running):

```bash
claude mcp add --scope user aishell -- python3 /path/to/aishell.py mcp   # Claude Code
codex mcp add aishell -- python3 /path/to/aishell.py mcp                 # Codex
agy mcp add aishell python3 /path/to/aishell.py mcp                      # Antigravity CLI
```

Work together with the agent: tell it to *keep listening in the step log*. It then shows its question
there and waits for your text instead of ending its turn:

```bash
python3 aishell.py send '{"cmd":"listen","say":"Which of these two offers do you want?"}'
```

Ask from inside the browser: with the bridge running and the port on, choose **Ask AI to do something
here…** and type, for example, *"summarize this page and open the first link about pricing"*.

Talk to an online AI: choose **Talk to an online AI…**, pick a service, type. Sign in on the service
first where it needs it (Claude, Gemini, ChatGPT for more than a few questions). An agent does the same
with `browser_ask` (`{"service": "bing", "prompt": "…"}`, then `{"talk": "<id>", "prompt": "…"}` to go
on) and reads your talks with `browser_talks` and `browser_talk`.

## 🖼️ Screenshots

| Toolbar menu | Ask AI window | Export window |
|---|---|---|
| ![The toolbar menu](screenshots/popup.png) | ![The Ask AI window](screenshots/ask.png) | ![The export window](screenshots/export.png) |

![The talk window](screenshots/talk.png)

## ⚙️ Configuration

| Setting | Where | Default |
|---|---|---|
| Port on/off | toolbar menu | off |
| Bridge port | toolbar menu (footer) and `aishell.py --port` / `AISHELL_PORT` | `8765` |
| Browser name | toolbar menu (footer); agents pick a browser by it | the product: `vivaldi`, `firefox`, … |
| Default browser of an agent | `aishell.py mcp --browser <name>` / `AISHELL_BROWSER` | the only connected one |
| Agent for *Ask AI* | `AISHELL_AGENT` environment variable of `aishell.py serve`: a shell command that reads the request on stdin and writes its answer to stdout | `claude -p` (found on `PATH`, else in `~/.local/bin` or `~/.claude/local`) with only the aishell MCP tools allowed |
| Idle time after which the *Ask AI* agent ends | `AISHELL_IDLE` environment variable of `aishell.py serve`, in seconds | `1800` |
| Permission mode of the *Ask AI* agent | `AISHELL_PERMISSION_MODE` environment variable of `aishell.py serve` | `auto`: Claude Code's safety check approves or blocks each action, as in an interactive session; `dontAsk` limits it to your allow list |

Commands (`{"cmd": …}`) and their arguments are listed in [docs/SPEC.md §5](docs/SPEC.md); every
command takes `tab` (`"active"`, `"agent"` or a tab id) and `say` (the step-log text).
`export` and `permanent` start a job and answer its id at once; `job` reports progress and, when done,
the saved file paths. The port switch, the pause, the browser's name and *Ask AI* stay with you: they
are not commands.

## 🛡️ Security

- The extension connects to nothing until you switch the port on, and stops at once when you switch it
  off.
- *Pause* in the step log or the toolbar menu refuses every command until you resume; jobs already running
  (an export, a replay, a talk) go on.
- A web page can neither read the step log nor write or resume in it in your name. It can see keys typed in
  its window, though: do not type passwords there.
- The bridge listens on `127.0.0.1` only and requires an `X-AiShell` header; it never answers a CORS
  preflight, so no web page can send it commands.
- Agents run as you and can do in the browser what you can. Switch the port on for the task, off
  afterwards. The default *Ask AI* agent is told never to enter passwords or payment details and to
  stop before purchases, deletions or messages to other people.

## 🏗️ Architecture

```mermaid
flowchart LR
  subgraph agents [Agents]
    cli[CLI]
    mcp[MCP client]
    ask[Ask AI job]
  end
  bridge["aishell.py bridge<br/>127.0.0.1:8765"]
  subgraph browser [Browser]
    background["background<br/>port loop, executor"]
    tabs[tabs]
    page["page agent<br/>in the page"]
    log["step log"]
  end
  owner((You))
  agents -- "POST /cmd" --> bridge
  bridge -- "result, your messages" --> agents
  background -- "long-poll GET /next" --> bridge
  background -- "POST /result" --> bridge
  background -- "tabs API" --> tabs
  background -- inject --> page
  background -- steps --> log
  owner -- "pause, resume, write" --> log
  log --> background
```

The extension's domain (`extension/src/domain`: commands, providers, services, talks, transcripts) is pure and tested
under Node; the background, page agent and UI are thin adapters around it. The full specification is
[docs/SPEC.md](docs/SPEC.md).

## ⚠️ Limitations

- ChatGPT and Claude publish no interface for their pages; the handoff relies on selectors that can
  break when they change their markup. It then says "No messages found" or "composer not found"
  instead of doing something wrong — use *Export chat* meanwhile, and please open an issue.
- No provider lets past answers be imported, so each replayed answer follows a message of yours that
  carries the instruction and the old answer as a file. Reproduced answers are close to, not
  guaranteed identical with, the originals; generated pictures come back as the original files. A
  replay costs one reply per old answer of your message quota and takes a while. At most 9 files go
  into a message directly, the rest in `more-files.zip`; files over 25 MB are left out and named.
- The ChatGPT conversation data is an internal, unpublished interface. When it cannot be read (team
  workspaces among others), the text on screen is copied and the menu says why images and files are
  missing.
- Temporary chats are recognized by URL (`temporary-chat=true`, `incognito`); the menu item stays
  usable on any chat, it then simply copies the chat.
- Talks rely on the services' page structure too; a change shows as "composer not found" or "answered
  nothing readable". Google and Bing keep talks in their history; Copilot itself needs a Microsoft
  sign-in, so `bing` uses Bing's AI Mode. A captcha or sign-in page in a service tab ends the ask after
  30 s — deal with it in that tab (*Show tab*). The first message to Google or Bing travels in the
  address and is limited to 1 800 characters.
- Browser pages (`vivaldi://`, `chrome://`, `about:`) and extension stores cannot be scripted.
- An agent that has finished its turn cannot be woken from the browser: what you write waits in the step log
  until it acts again. Ask it to keep listening if you want to go on together.
- `eval` runs under the page's Content Security Policy and fails on pages that forbid it.

## 🛠️ Building

```bash
npm test                 # node:test + Python unittest, no dependencies to install
node tools/build.mjs     # dist/: unpacked builds, CRX, ZIP, XPI, bridge
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for signing keys, CI and the merge train.

## 🤝 Contributing

Specification first ([docs/SPEC.md](docs/SPEC.md)), then a failing test, then the code. Pull requests
go through the merge train; [AGENTS.md](AGENTS.md) has the rules.

## 🆘 Getting Help

Open an [issue](https://github.com/Hawkynt/AiShellExtension/issues) with the browser and version, the
site, and what the step log or the menu showed.

## ❤️ Support

If this project saves you time or money, consider supporting its development:

[![GitHub Sponsors](https://img.shields.io/badge/GitHub-Sponsor-EA4AAA?logo=githubsponsors)](https://github.com/sponsors/Hawkynt)
[![PayPal](https://img.shields.io/badge/PayPal-Donate-00457C?logo=paypal)](https://www.paypal.me/hawkynt)

## 📜 License

Licensed under LGPL-3.0-or-later — see [LICENSE](LICENSE).
