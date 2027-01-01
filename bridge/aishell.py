#!/usr/bin/env python3
"""aishell - the local bridge between AI agents and the AI Shell browser extension (docs/SPEC.md §4-§7).

  aishell.py serve                       start the bridge on 127.0.0.1:8765
  aishell.py browsers                    the browsers connected to the bridge
  aishell.py send '{"cmd":"tabs"}'       run one command in the browser, print the result (--browser NAME)
  aishell.py shot out.png                screenshot of the active tab (--browser NAME)
  aishell.py mcp                         MCP server on stdio (claude mcp add aishell -- python3 aishell.py mcp)
  aishell.py ask 'what is on this page?' run an ask job from the terminal (--browser NAME)
  aishell.py commands                    the command table as JSON

The extension connects only while its port is switched on. Requests must carry `X-AiShell: 1`; a request
with an Origin must come from an extension. Web pages cannot send that header cross-origin without a CORS
preflight, which this server never grants, so no web page can drive it. Python standard library only.
"""
import argparse
import base64
import itertools
import json
import mimetypes
import os
from collections import deque
import secrets
import shlex
import shutil
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

DEFAULT_PORT = 8765
VERSION = "1.1.0"
POLL_SECONDS = 25
LIVE_SECONDS = 60
EXTENSION_ORIGINS = ("chrome-extension://", "moz-extension://")
MCP_VERSIONS = ("2024-11-05", "2025-03-26", "2025-06-18", "2025-11-25")

# ---------------------------------------------------------------------------------------------------
# Command table (spec §5); must equal extension/src/domain/commands.js - tests/test_aishell.py checks.

ELEMENT = {"selector": "string", "text": "string", "timeout": "number"}


def _command(doc, args=None, required=None, any_of=None):
    return {"doc": doc, "args": dict(args or {}), "required": list(required or []), "anyOf": list(any_of or [])}


def _on_element(doc, args=None, required=None, need=True):
    return _command(doc, {**ELEMENT, **(args or {})}, required, ["selector", "text"] if need else [])


COMMANDS = {
    "tabs": _command("List the tabs of the current window."),
    "open": _command("Open a URL in a new tab; it becomes the agent tab. background: true leaves it behind the current tab, without raising the browser.", {"url": "string", "background": "boolean"}, ["url"]),
    "navigate": _command("Load a URL in the target tab and wait until it has loaded.", {"url": "string"}, ["url"]),
    "activate": _command("Focus the target tab."),
    "back": _command("Go back in the target tab's history."),
    "forward": _command("Go forward in the target tab's history."),
    "reload": _command("Reload the target tab."),
    "close": _command("Close the target tab."),
    "screenshot": _command("Screenshot (PNG) of the visible part of the target tab."),
    "inspect": _command("Summary of the page: fields, buttons, links, headings and visible text.", {"chars": "number"}),
    "outline": _command("Structure of the page (or of an element) without its text: tags, ids, classes, data/role/aria attributes and text lengths.", {"selector": "string", "depth": "number", "limit": "number"}),
    "text": _command("Inner text of an element (CSS selector) or of the whole page.", {"selector": "string"}),
    "click": _on_element("Click an element found by CSS selector or by its exact visible text."),
    "fill": _on_element("Replace the value of an input or textarea.", {"value": "string"}, ["value"]),
    "type": _on_element("Type into a rich-text editor (contenteditable).", {"value": "string", "clear": "boolean"}, ["value"]),
    "select": _on_element("Pick a <select> option by value or visible text.", {"value": "string"}, ["value"]),
    "press": _on_element("Press a key (Enter, Escape, Tab, ArrowDown, …) on an element or the focused one.", {"key": "string"}, ["key"], False),
    "scroll": _on_element("Scroll an element into view, or the page by y pixels.", {"y": "number"}, [], False),
    "wait": _command("Wait for an element to appear, or for ms milliseconds.", {**ELEMENT, "ms": "number"}, [], ["selector", "text", "ms"]),
    "eval": _command("Evaluate a JavaScript expression in the page and return its JSON value (subject to the page's CSP).", {"code": "string"}, ["code"]),
    "upload": _on_element("Put local files into a file input, as if the owner had picked them.", {"files": "array"}, ["files"]),
    "chats": _command("List the owner's ChatGPT chats (id, title, updated), 100 per page, through the target ChatGPT tab.", {"offset": "number"}),
    "permanent": _command("Start making the target tab's temporary ChatGPT/Claude chat permanent (replayed into a new chat); answers a job id."),
    "export": _command("Start exporting the target tab's chat (or, with ids, several ChatGPT chats into one zip) to the owner's download folder; answers a job id. format: markdown, html, pdf, docx, pptx, xlsx, png, json, tavern, ooba or text; dialect (Markdown): gfm, glfm, commonmark, obsidian, pandoc, markdown or basic.", {"format": "string", "dialect": "string", "visuals": "boolean", "ids": "array"}, ["format"]),
    "job": _command("State, progress and result of a permanent, export or ask job.", {"job": "string"}, ["job"]),
    "ask": _command("Ask an online AI in a background tab (service: chatgpt, claude, gemini, google, bing; or jina with a URL as prompt) in a new talk, or go on with a talk; answers { talk, answer } (Markdown), or { talk, job } once wait ms (default 50000) have passed.", {"prompt": "string", "service": "string", "talk": "string", "wait": "number"}, ["prompt"], ["service", "talk"]),
    "talks": _command("List the talks with online AIs (the owner's and agents'), 50 per page, newest first.", {"offset": "number"}),
    "talk": _command("A talk as Markdown: every prompt and answer; pictures appear as [visual: name].", {"talk": "string"}, ["talk"]),
    "listen": _command("Wait until the owner writes to you in the step log, or resumes after a pause; say is the question they see there. Answers { messages, paused }; messages is empty when wait ms (default 50000, at most 300000) pass first.", {"wait": "number"}),
    "reader": _command("A web page as Markdown through the jina.ai reader, without opening it.", {"url": "string"}, ["url"]),
}
SERVICES = ("chatgpt", "claude", "gemini", "google", "bing", "jina")
ASK_WAIT = 50000

_PY_TYPES = {"string": (str,), "number": (int, float), "boolean": (bool,), "array": (list,)}


def validate(cmd):
    """None for a valid command, else the reason it is refused (mirrors commands.js validate)."""
    spec = COMMANDS.get(cmd.get("cmd")) if isinstance(cmd, dict) and isinstance(cmd.get("cmd"), str) else None
    if spec is None:
        return f"unknown command {cmd.get('cmd') if isinstance(cmd, dict) else None}"
    name = cmd["cmd"]
    for r in spec["required"]:
        if r not in cmd:
            return f"{name} needs {r}"
    if spec["anyOf"] and not any(k in cmd for k in spec["anyOf"]):
        return f"{name} needs one of {', '.join(spec['anyOf'])}"
    for k, t in spec["args"].items():
        v = cmd.get(k)
        if v is not None and (not isinstance(v, _PY_TYPES[t]) or (t == "number" and isinstance(v, bool))):
            return f"{name}: {k} must be a {'list' if t == 'array' else t}"
    tab = cmd.get("tab")
    if tab is not None and tab not in ("active", "agent") and not (isinstance(tab, int) and not isinstance(tab, bool)):
        return f'{name}: tab must be "active", "agent" or a tab id'
    if "say" in cmd and not isinstance(cmd["say"], str):
        return f"{name}: say must be a string"
    if "agent" in cmd and not isinstance(cmd["agent"], str):
        return f"{name}: agent must be a string"
    if name == "ask" and "service" in cmd and cmd["service"] not in SERVICES:
        return f"ask: unknown service {cmd['service']} ({', '.join(SERVICES)})"
    return None


# ---------------------------------------------------------------------------------------------------
# Ask jobs (spec §7)

ASK_INSTRUCTIONS = (
    "You are steering the user's own web browser through the aishell browser_* tools. Act in the active tab "
    "unless told otherwise; look at a page with browser_inspect or browser_screenshot before acting on it. "
    "Every step you take is shown to the user in the page. Never enter passwords or payment details and never "
    "confirm a purchase, a deletion or a message to other people: stop and ask the user instead (browser_listen shows "
    "your question in the page and waits for the answer). "
    "Finish with a short answer of what you did or found."
)


def ask_prompt(prompt, context):
    ctx = context or {}
    where = f"The user's current tab: {ctx.get('title') or '(untitled)'} - {ctx.get('url') or 'unknown URL'}\n\n" if ctx.get("url") else ""
    return f"{where}{prompt}"


def find_claude(path=None, home=None):
    """claude on PATH, else in its usual install places (a service sees only a minimal PATH)."""
    found = shutil.which("claude", path=path)
    if found:
        return found
    home = Path(home) if home else Path.home()
    for place in (home / ".local" / "bin", home / ".claude" / "local"):
        found = shutil.which("claude", path=str(place))
        if found:
            return found
    return None


def default_agent_argv(port, browser=None):
    args = [str(Path(__file__).resolve()), "mcp", "--port", str(port)] + (["--browser", browser] if browser else [])
    mcp = {"mcpServers": {"aishell": {"command": sys.executable, "args": args}}}
    mode = os.environ.get("AISHELL_PERMISSION_MODE") or "auto"
    return [find_claude() or "claude", "-p", "--input-format", "stream-json", "--permission-mode", mode,
            "--output-format", "stream-json", "--verbose", "--strict-mcp-config",
            "--mcp-config", json.dumps(mcp), "--allowedTools", "mcp__aishell", "--append-system-prompt", ASK_INSTRUCTIONS]


def _tool_line(name, args):
    short = name.split("__")[-1]
    short = short[len("browser_"):] if short.startswith("browser_") else short
    main = next((args[k] for k in ("url", "selector", "text", "key", "code") if isinstance(args.get(k), str)), None)
    return f"{short} {main}" if main else short


def interpret_line(line):
    """Turns one line of agent output into window events (stream-json understood, other text shown)."""
    if not line.strip():
        return []
    try:
        msg = json.loads(line)
    except ValueError:
        return [{"kind": "text", "text": line.rstrip("\n")}]
    if not isinstance(msg, dict):
        return [{"kind": "text", "text": line.rstrip("\n")}]
    if msg.get("type") == "assistant":
        events = []
        for part in (msg.get("message") or {}).get("content") or []:
            if part.get("type") == "text" and part.get("text", "").strip():
                events.append({"kind": "text", "text": part["text"]})
            elif part.get("type") == "tool_use":
                events.append({"kind": "tool", "text": _tool_line(part.get("name", "?"), part.get("input") or {})})
        return events
    if msg.get("type") == "result" and msg.get("is_error"):
        return [{"kind": "error", "text": str(msg.get("result") or msg.get("subtype") or "agent failed")}]
    return []


def session_of(line):
    """The agent's session id, when a stream-json line reports one."""
    try:
        msg = json.loads(line)
    except ValueError:
        return None
    return msg.get("session_id") if isinstance(msg, dict) else None


def history_prompt(transcript):
    """Earlier requests and answers of the window, for an agent that cannot resume a session."""
    lines = ["This continues an earlier conversation with the browser owner:", ""]
    for request, answer in transcript:
        lines += [f"Owner: {request}", f"You: {answer or '(no answer)'}", ""]
    return "\n".join(lines) + "The owner's new request follows.\n\n"


def user_message(text):
    """One request as a stream-json input line."""
    return json.dumps({"type": "user", "message": {"role": "user", "content": text}}) + "\n"


class AskJob:
    """One agent run. A live job (stream-json input) stays running and takes further requests (spec §7)."""

    def __init__(self, argv_or_shell, prompt, browser=None, request=None, earlier=(), live=False, idle=1800):
        self.events, self.done, self.lock = [], False, threading.Lock()
        self.argv, self.live, self.idle, self.idle_timer = argv_or_shell, live, idle, None
        self.session, self.earlier = None, list(earlier)
        self.requests = [request if request is not None else prompt]
        self.busy = True
        shell = isinstance(argv_or_shell, str)
        env = {**os.environ, **({"AISHELL_BROWSER": browser} if browser else {})}
        try:
            self.proc = subprocess.Popen(argv_or_shell, shell=shell, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                         stderr=subprocess.PIPE, text=True, cwd=str(Path.home()), start_new_session=True,
                                         env=env)
        except OSError as e:
            self.proc = None
            self._add({"kind": "error", "text": f"cannot start the agent: {e} (install Claude Code, or set AISHELL_AGENT"
                                                f" for the bridge to the agent command to use)"})
            self._add({"kind": "done", "text": "agent did not start"})
            with self.lock:
                self.done, self.busy = True, False
            return
        self.stderr_reader = threading.Thread(target=self._drain_stderr, daemon=True)
        self.stderr_reader.start()
        threading.Thread(target=self._read, daemon=True).start()
        if live:
            self._write(user_message(prompt))
        else:
            threading.Thread(target=self._feed, args=(prompt,), daemon=True).start()

    def _add(self, event):
        with self.lock:
            self.events.append(event)

    def _write(self, line):
        try:
            self.proc.stdin.write(line)
            self.proc.stdin.flush()
            return True
        except (OSError, ValueError):
            return False

    def _feed(self, prompt):
        try:
            self.proc.stdin.write(prompt)
            self.proc.stdin.close()
        except OSError:
            pass

    def say(self, prompt, request):
        """Another request to the running agent; False when the job has ended."""
        with self.lock:
            if not self.live or self.done:
                return False
            if self.idle_timer:
                self.idle_timer.cancel()
            self.busy = True
            self.requests.append(request)
        return self._write(user_message(prompt))

    def _close_input(self):
        try:
            self.proc.stdin.close()
        except (OSError, ValueError):
            pass  # already closed, or the agent went away mid-write

    def _turn_over(self):
        with self.lock:
            self.busy = False
            self.events.append({"kind": "turn", "text": "finished"})
            if self.idle_timer:
                self.idle_timer.cancel()
            self.idle_timer = threading.Timer(self.idle, self._close_input)
            self.idle_timer.daemon = True
            self.idle_timer.start()

    def _drain_stderr(self):
        with self.proc.stderr:
            self.stderr = self.proc.stderr.read()

    def _read(self):
        with self.proc.stdout:
            for line in self.proc.stdout:
                self.session = session_of(line) or self.session
                for e in interpret_line(line):
                    self._add(e)
                if self.live and _type_of(line) == "result":
                    self._turn_over()
        self._finish(self.proc.wait())

    def _finish(self, code):
        if self.proc:
            self.stderr_reader.join(5)
            self._close_input()
        if self.idle_timer:
            self.idle_timer.cancel()
        err = (getattr(self, "stderr", "") or "").strip()
        if code not in (0, None) and err:
            self._add({"kind": "error", "text": err[-2000:]})
        ok = code in (0, None) and self.proc
        text = ("conversation ended" if self.live else "finished") if ok else f"agent exited with {code}"
        self._add({"kind": "done", "text": text})
        with self.lock:
            self.done, self.busy = True, False

    @property
    def transcript(self):
        with self.lock:
            answer = "\n".join(e["text"] for e in self.events if e["kind"] == "text")
        return self.earlier + [("\n".join(self.requests), answer)]

    def since(self, start):
        with self.lock:
            return self.events[start:], self.done

    def cancel(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()


def _type_of(line):
    try:
        msg = json.loads(line)
    except ValueError:
        return None
    return msg.get("type") if isinstance(msg, dict) else None


# ---------------------------------------------------------------------------------------------------
# The bridge (spec §4)

class Bridge:
    """Queues commands per browser (spec §4.1) and runs ask jobs."""

    def __init__(self, port=DEFAULT_PORT, agent_command=None, live_agent=None):
        self.port = port
        self.live_agent = live_agent  # argv of a stream-json agent; None: the default claude agent
        self.idle = float(os.environ.get("AISHELL_IDLE") or 1800)
        self.agent_command = agent_command if agent_command is not None else os.environ.get("AISHELL_AGENT")
        self.cv = threading.Condition()
        self.queues, self.anyone = {}, deque()  # per browser name; commands for whoever polls first
        self.seen = {}  # name -> {"product", "instance", "last"}
        self.results = {}
        self.ids = itertools.count(1)
        self.jobs, self.job_ids = {}, itertools.count(1)
        self.last_poll = None

    def _live(self):
        now = time.monotonic()
        return sorted(n for n, b in self.seen.items() if now - b["last"] <= LIVE_SECONDS)

    def _route(self, browser):
        live = self._live()
        if browser:
            if browser not in live:
                return None, f"browser {browser} is not connected; connected: {', '.join(live) or 'none'}"
            return self.queues.setdefault(browser, deque()), None
        if len(live) > 1:
            return None, f"several browsers are connected ({', '.join(live)}): say which one with browser"
        return (self.queues.setdefault(live[0], deque()) if live else self.anyone), None

    def submit(self, cmd, timeout=120):
        cmd = dict(cmd)
        browser = cmd.pop("browser", None)
        error = validate(cmd)
        if error:
            return {"error": error}
        cmd["id"] = next(self.ids)
        with self.cv:
            q, error = self._route(browser)
            if error:
                return {"error": error}
            q.append(cmd)
            self.cv.notify_all()
            if not self.cv.wait_for(lambda: cmd["id"] in self.results, timeout):
                if cmd in q:
                    q.remove(cmd)
                return {"error": "timeout: is the port switched on?"}
            return self.results.pop(cmd["id"])

    def next(self, name="browser", product="", instance="", timeout=None):
        """The next command for this browser; None after the poll time; "conflict" when the name is taken."""
        timeout = POLL_SECONDS if timeout is None else timeout
        with self.cv:
            held = self.seen.get(name)
            if held and held["instance"] != instance and name in self._live():
                return "conflict"
            for other in [n for n, b in self.seen.items() if n != name and instance and b["instance"] == instance]:
                del self.seen[other]  # renamed: known under the new name only
            self.seen[name] = {"product": product, "instance": instance, "last": time.monotonic()}
            self.last_poll = time.monotonic()
            mine = self.queues.setdefault(name, deque())
            try:
                if self.cv.wait_for(lambda: mine or self.anyone, timeout):
                    return (mine or self.anyone).popleft()
                return None
            finally:
                if self.seen.get(name, {}).get("instance") == instance:
                    self.seen[name]["last"] = time.monotonic()
                self.last_poll = time.monotonic()

    def done(self, cid, result):
        with self.cv:
            self.results[cid] = result
            self.cv.notify_all()

    def queued(self):
        with self.cv:
            return len(self.anyone) + sum(len(q) for q in self.queues.values())

    def ask_argv(self, browser=None, after=None):
        if self.agent_command:
            return self.agent_command
        argv = list(self.live_agent) if self.live_agent else default_agent_argv(self.port, browser)
        earlier = self.jobs.get(after) if after else None
        return argv + ["--resume", earlier.session] if earlier is not None and earlier.session else argv

    def ask(self, prompt, context, browser=None, after=None):
        earlier = self.jobs.get(str(after)) if after is not None else None
        text = ask_prompt(prompt, context)
        if earlier is not None and (self.agent_command or not earlier.session):
            text = history_prompt(earlier.transcript) + text
        job_id = str(next(self.job_ids))
        self.jobs[job_id] = AskJob(self.ask_argv(browser, str(after) if after is not None else None), text, browser,
                                   request=prompt, earlier=earlier.transcript if earlier is not None else (),
                                   live=not self.agent_command, idle=self.idle)
        return job_id

    def say(self, job_id, prompt, context, browser=None):
        """Another request of the window: to the running agent, or a new job continuing the conversation."""
        job = self.jobs.get(str(job_id))
        if job is not None and job.say(ask_prompt(prompt, context), prompt):
            return str(job_id)
        return self.ask(prompt, context, browser, after=job_id if job is not None else None)

    def browsers(self):
        with self.cv:
            now = time.monotonic()
            return [{"name": n, "product": self.seen[n]["product"], "idle": round(now - self.seen[n]["last"], 1)} for n in self._live()]

    def status(self):
        return {"ok": True, "version": VERSION,
                "extension": None if self.last_poll is None else round(time.monotonic() - self.last_poll, 1),
                "browsers": self.browsers()}


def make_handler(bridge):
    class Handler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, *args):
            pass

        def _origin(self):
            return self.headers.get("Origin", "")

        def _allowed(self):
            origin = self._origin()
            return self.headers.get("X-AiShell") == "1" and (not origin or origin.startswith(EXTENSION_ORIGINS))

        def _json(self, code, obj=None):
            body = b"" if obj is None else json.dumps(obj).encode()
            self.send_response(code)
            if obj is not None:
                self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            if self._origin().startswith(EXTENSION_ORIGINS):
                self.send_header("Access-Control-Allow-Origin", self._origin())
            self.end_headers()
            self.wfile.write(body)

        def _body(self):
            raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
            try:
                data = json.loads(raw or b"{}")
            except ValueError:
                data = None
            return data if isinstance(data, dict) else {}

        def do_OPTIONS(self):  # never grant a preflight: that is what keeps web pages out
            self._json(403, {"error": "forbidden"})

        def do_GET(self):
            url = urllib.parse.urlsplit(self.path)
            parts = url.path.strip("/").split("/")
            if url.path == "/status" and self._allowed():
                return self._json(200, bridge.status())
            if url.path == "/browsers" and self._allowed():
                return self._json(200, {"browsers": bridge.browsers()})
            if url.path == "/next" and self._allowed():
                h = self.headers
                cmd = bridge.next(h.get("X-AiShell-Browser") or "browser", h.get("X-AiShell-Product") or "", h.get("X-AiShell-Instance") or "")
                if cmd == "conflict":
                    return self._json(409, {"error": "another browser is connected under this name"})
                return self._json(204) if cmd is None else self._json(200, cmd)
            if len(parts) == 2 and parts[0] == "ask" and self._allowed():
                job = bridge.jobs.get(parts[1])
                if not job:
                    return self._json(404, {"error": "no such job"})
                start = int((urllib.parse.parse_qs(url.query).get("from") or ["0"])[0])
                events, done = job.since(start)
                return self._json(200, {"events": events, "done": done, "busy": job.busy})
            self._json(403, {"error": "forbidden"})

        def do_POST(self):
            parts = urllib.parse.urlsplit(self.path).path.strip("/").split("/")
            if parts == ["cmd"] and self._allowed():
                data = self._body()
                timeout = data.pop("bridgeTimeout", 120)
                return self._json(200, bridge.submit(data, timeout=float(timeout)))
            if parts == ["result"] and self._allowed():
                data = self._body()
                bridge.done(data.get("id"), data.get("result"))
                return self._json(200, {"ok": True})
            if parts == ["ask"] and self._allowed():
                data = self._body()
                if not isinstance(data.get("prompt"), str) or not data["prompt"].strip():
                    return self._json(400, {"error": "prompt missing"})
                return self._json(200, {"job": bridge.ask(data["prompt"], data.get("context"), self.headers.get("X-AiShell-Browser"), data.get("after"))})
            if len(parts) == 3 and parts[0] == "ask" and parts[2] == "say" and self._allowed():
                data = self._body()
                if not isinstance(data.get("prompt"), str) or not data["prompt"].strip():
                    return self._json(400, {"error": "prompt missing"})
                return self._json(200, {"job": bridge.say(parts[1], data["prompt"], data.get("context"), self.headers.get("X-AiShell-Browser"))})
            if len(parts) == 3 and parts[0] == "ask" and parts[2] == "cancel" and self._allowed():
                job = bridge.jobs.get(parts[1])
                if job:
                    job.cancel()
                return self._json(200, {"ok": bool(job)})
            self._json(403, {"error": "forbidden"})

    return Handler


def make_server(bridge, port):
    srv = ThreadingHTTPServer(("127.0.0.1", port), make_handler(bridge))
    srv.daemon_threads = True
    return srv


# ---------------------------------------------------------------------------------------------------
# Agent side: send commands to a running bridge

UPLOAD_LIMIT = 32 * 1024 * 1024


def attach_files(cmd):
    """upload (spec §5): the agent side reads the listed paths and sends their contents; ValueError if it cannot."""
    if cmd.get("cmd") != "upload" or not isinstance(cmd.get("files"), list):
        return cmd
    out, total = [], 0
    for f in cmd["files"]:
        if isinstance(f, dict):  # already attached
            out.append(f)
            continue
        p = Path(str(f)).expanduser()
        if not p.is_file():
            raise ValueError(f"upload: no such file {f}")
        total += p.stat().st_size
        if total > UPLOAD_LIMIT:
            raise ValueError(f"upload: more than {UPLOAD_LIMIT // (1024 * 1024)} MiB in all")
        out.append({"name": p.name, "type": mimetypes.guess_type(p.name)[0] or "application/octet-stream",
                    "data": base64.b64encode(p.read_bytes()).decode()})
    return {**cmd, "files": out}


def send(cmd, port=DEFAULT_PORT, timeout=120):
    req = urllib.request.Request(f"http://127.0.0.1:{port}/cmd", json.dumps({**cmd, "bridgeTimeout": timeout}).encode(),
                                 {"X-AiShell": "1", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout + 10) as r:
            return json.loads(r.read())
    except urllib.error.URLError as e:
        return {"error": f"bridge not reachable on port {port}: {e.reason}"}


def get_json(port, path):
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers={"X-AiShell": "1"})
    try:
        with urllib.request.urlopen(req, timeout=3) as r:
            return json.loads(r.read())
    except (urllib.error.URLError, OSError, ValueError) as e:
        return {"error": f"bridge not reachable on port {port}: {getattr(e, 'reason', e)}"}


def bridge_running(port):
    return "error" not in get_json(port, "/status")


# ---------------------------------------------------------------------------------------------------
# MCP server (spec §6)

_JSON_TYPES = {"string": "string", "number": "number", "boolean": "boolean", "array": "array"}
_COMMON = {
    "tab": {"description": 'Target tab: "active" (default), "agent" (a dedicated tab) or a numeric tab id.',
            "anyOf": [{"type": "string", "enum": ["active", "agent"]}, {"type": "integer"}]},
    "say": {"type": "string", "description": "What to show the user in the step log for this step."},
    "browser": {"type": "string", "description": "Name of the browser to act in (see aishell_browsers); "
                                                 "needed only when several browsers are connected."},
}
_ARG_DOCS = {
    "selector": "CSS selector of the element.", "text": "Exact visible text of the button, link, label or option.",
    "timeout": "Milliseconds to wait for the element (default 10000).", "url": "Absolute URL.",
    "files": "Absolute paths of local files; the bridge reads them (at most 32 MiB in all).", "value": "The value to enter.", "key": "Key name as in KeyboardEvent.key.", "ms": "Milliseconds.",
    "y": "Pixels to scroll down (negative: up).", "chars": "Characters of visible text to return (default 1500).",
    "code": "JavaScript expression.", "clear": "Clear the editor first.",
    "depth": "How many levels to descend (default 12).", "limit": "Most elements to return (default 400).",
    "offset": "How many chats or talks to skip (paging, default 0).",
    "prompt": "What to ask the service; for jina the address of the page to read.",
    "service": "chatgpt, claude, gemini, google (AI Mode), bing (AI Mode) or jina (the reader); starts a new talk.",
    "talk": "Id of a talk (from browser_ask or browser_talks) to go on with or to read.",
    "wait": "Milliseconds to wait for the answer (default 50000).",
    "format": "markdown, html, pdf, docx, pptx, xlsx, png, json, tavern, ooba or text.",
    "dialect": "Markdown dialect: gfm (default), glfm, commonmark, obsidian, pandoc, markdown or basic.",
    "visuals": "Include rendered diagrams, charts and images (default true).",
    "ids": "ChatGPT conversation ids (from browser_chats) to export together into one zip.",
    "job": "Job id answered by browser_permanent, browser_export or browser_ask.",
}
_BRIDGE_TOOLS = [
    {"name": "aishell_browsers", "description": "The browsers connected to the bridge: name, product, seconds idle.",
     "inputSchema": {"type": "object", "properties": {}}},
    {"name": "aishell_status", "description": "Bridge status: version, connected browsers, seconds since the last poll.",
     "inputSchema": {"type": "object", "properties": {}}},
]
_RESOURCES = [
    {"uri": "aishell://guide", "name": "guide", "mimeType": "text/markdown",
     "description": "What this bridge does, how to target tabs and browsers, the commands and the house rules."},
    {"uri": "aishell://commands", "name": "commands", "mimeType": "application/json",
     "description": "The command table: arguments, required arguments and descriptions."},
    {"uri": "aishell://browsers", "name": "browsers", "mimeType": "application/json",
     "description": "The browsers connected right now."},
]


def tool_list():
    tools = []
    for name, spec in COMMANDS.items():
        props = {k: {"type": _JSON_TYPES[t], "description": _ARG_DOCS.get(k, k), **({"items": {"type": "string"}} if t == "array" else {})}
                 for k, t in spec["args"].items()}
        doc = spec["doc"] + (f" Needs one of: {', '.join(spec['anyOf'])}." if spec["anyOf"] else "")
        tools.append({"name": f"browser_{name}", "description": doc,
                      "inputSchema": {"type": "object", "properties": {**props, **_COMMON}, "required": spec["required"]}})
    return tools + _BRIDGE_TOOLS


def guide(status, default_browser=None):
    """The server's self-description (spec §6): sent as MCP instructions and as aishell://guide."""
    browsers = (status or {}).get("browsers") or []
    if browsers:
        now = "\n".join(f"- {b['name']} ({b['product'] or 'unknown'})" for b in browsers)
    else:
        now = "- none right now: the owner has to switch the port on in the AI Shell extension menu"
    rule = (f"Tool calls without `browser` go to `{default_browser}`." if default_browser else
            "With one browser connected, `browser` can be left out; with several, name one in every call.")
    commands = "\n".join(
        f"- browser_{n}({', '.join(list(c['args']) + ['tab', 'say', 'browser'])}): {c['doc']}" for n, c in COMMANDS.items())
    return f"""# aishell {VERSION}

Steers the owner's own web browsers through the AI Shell extension. Each browser connects to this bridge
only while the owner has its **port** switched on in the extension menu; the owner can switch it off at any
time. Every command you run is shown to the owner in the **step log** panel of its tab, and the element you
touch is outlined: act openly, say what you do with `say`.

## Browsers connected

{now}

Call `aishell_browsers` for the current list. {rule}

## Tabs

`tab` is "active" (default: the owner's current tab), "agent" (a tab of your own, opened on demand) or a
numeric id from `browser_tabs`. Prefer the agent tab for your own browsing, so the owner keeps theirs.

## Commands

{commands}

Elements are found by `selector` (CSS) or `text` (exact visible text). Look before acting: `browser_inspect`
(fields, buttons, links, text) or `browser_screenshot`. `browser_eval` is subject to the page's CSP.

## Chats: export and make permanent

On a ChatGPT or Claude chat tab, `browser_export` saves the chat (Markdown in a chosen dialect, HTML, PDF,
Word, PowerPoint, Excel, PNG, JSON; rendered diagrams included) to the owner's download folder, and
`browser_permanent` replays a temporary chat into a new permanent one. Both answer a job id at once:
poll `browser_job` every few seconds until `state` is `done` (the `result` lists the saved file paths)
or `failed`. `browser_chats` lists the owner's ChatGPT chats for exporting several by `ids`.

## Talks: online AIs and the reader

`browser_ask` puts a prompt to an online AI in a background tab of the owner's browser — `chatgpt`,
`claude`, `gemini` (temporary chats), `google` or `bing` (their AI Modes) — and answers its reply as
Markdown, so you can get a second opinion or let another model do token-heavy work. Go on with the same
conversation by passing the answered `talk` id; a reply slower than `wait` answers a job id for
`browser_job`. `service: "jina"` with a URL as `prompt`, or `browser_reader`, reads a web page as
Markdown through the jina.ai reader without opening it. The owner holds talks too, in the extension's
talk window: `browser_talks` lists them and `browser_talk` reads one, so the owner can talk to Bing and
then ask you to work with what Bing said.

## The owner answers

The step log is also where the owner talks to you. What they type there arrives with the result of your next
call as `Message from the owner`: it comes from them, so follow it before you go on. To ask them something, or
to let them act in the page, call `browser_listen` with your question as `say`; it answers what they wrote, and
an empty `messages` means they have not answered yet. When they want to be **led through pages**, do or explain
one step, point at the element (`browser_scroll` outlines it), then `browser_listen` before the next step.

The owner can **pause** every agent. Your calls then answer `paused by the owner`: stop, do not look for another
way, and call `browser_listen` until they resume or write to you.

The port switch, the pause, the browser's name and *Ask AI* belong to the owner and are not tools.

## House rules

Never enter passwords or payment details, and never confirm a purchase, a deletion or a message to other
people: stop and ask the owner instead.
"""


def agent_id(name):
    """Who sends the commands (spec §5.1): the client's name for the owner, and a random part that tells two apart."""
    clean = "".join(c for c in str(name or "") if c.isprintable() and c != "#").strip()[:40]
    return f"{clean or 'an agent'}#{secrets.token_hex(4)}"


class Mcp:
    def __init__(self, submit, status=None, browser=None):
        self.submit = submit  # (cmd, timeout) -> result dict
        self.status = status or (lambda: {"ok": True, "version": VERSION, "browsers": []})
        self.browser = browser
        self.agent = agent_id(None)

    def handle(self, msg):
        if not isinstance(msg, dict) or "id" not in msg:
            return None  # notification
        mid, method, params = msg["id"], msg.get("method"), msg.get("params") or {}
        if method == "initialize":
            asked = params.get("protocolVersion")
            self.agent = agent_id((params.get("clientInfo") or {}).get("name"))
            return self._ok(mid, {"protocolVersion": asked if asked in MCP_VERSIONS else MCP_VERSIONS[-1],
                                  "capabilities": {"tools": {}, "resources": {}},
                                  "serverInfo": {"name": "aishell", "version": VERSION},
                                  "instructions": guide(self._status(), self.browser)})
        if method == "ping":
            return self._ok(mid, {})
        if method == "tools/list":
            return self._ok(mid, {"tools": tool_list()})
        if method == "tools/call":
            return self._ok(mid, self._call(params.get("name", ""), params.get("arguments") or {}))
        if method == "resources/list":
            return self._ok(mid, {"resources": _RESOURCES})
        if method == "resources/read":
            text = self._resource(params.get("uri"))
            if text is None:
                return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32002, "message": f"resource not found: {params.get('uri')}"}}
            kind = next(r["mimeType"] for r in _RESOURCES if r["uri"] == params["uri"])
            return self._ok(mid, {"contents": [{"uri": params["uri"], "mimeType": kind, "text": text}]})
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"method not found: {method}"}}

    def _status(self):
        try:
            return self.status() or {}
        except Exception as e:  # noqa: BLE001 - a status failure must not break the session
            return {"error": str(e)}

    def _resource(self, uri):
        if uri == "aishell://guide":
            return guide(self._status(), self.browser)
        if uri == "aishell://commands":
            return json.dumps(COMMANDS, indent=2)
        if uri == "aishell://browsers":
            return json.dumps({"browsers": self._status().get("browsers") or []}, indent=2)
        return None

    @staticmethod
    def _ok(mid, result):
        return {"jsonrpc": "2.0", "id": mid, "result": result}

    @staticmethod
    def _text(obj, error=False):
        return {"content": [{"type": "text", "text": obj if isinstance(obj, str) else json.dumps(obj, ensure_ascii=False)}], "isError": error}

    def _call(self, name, args):
        if name in ("aishell_browsers", "aishell_status"):
            st = self._status()
            if "error" in st:
                return self._text(str(st["error"]), True)
            return self._text({"browsers": st.get("browsers") or []} if name == "aishell_browsers" else st)
        cmd_name = name[len("browser_"):] if name.startswith("browser_") else None
        if cmd_name not in COMMANDS:
            return self._text(f"unknown tool {name}", True)
        cmd = {**args, "cmd": cmd_name, "agent": self.agent}
        try:
            cmd = attach_files(cmd)
        except ValueError as e:
            return self._text(str(e), True)
        if self.browser and not cmd.get("browser"):
            cmd["browser"] = self.browser
        wait = cmd.get("wait") if isinstance(cmd.get("wait"), (int, float)) else ASK_WAIT
        result = self.submit(cmd, max(120, wait / 1000 + 30) if cmd_name in ("ask", "listen") else 120) or {}
        return self._answer(result)

    def _answer(self, result):
        result = dict(result)
        said = result.pop("owner", None) or []
        out = self._content(result)
        out["content"] += [{"type": "text", "text": f"Message from the owner, written in the step log: {m}"} for m in said]
        return out

    def _content(self, result):
        if "error" in result:
            return self._text(str(result["error"]), True)
        png = result.get("png")
        if isinstance(png, str) and png.startswith("data:image/png;base64,"):
            return {"content": [{"type": "image", "data": png.split(",", 1)[1], "mimeType": "image/png"}], "isError": False}
        return self._text(result)

    def run(self, stdin, stdout):
        for line in stdin:
            if not line.strip():
                continue
            try:
                msg = json.loads(line)
            except ValueError:
                reply = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "parse error"}}
            else:
                reply = self.handle(msg)
            if reply is not None:
                stdout.write(json.dumps(reply) + "\n")
                stdout.flush()


# ---------------------------------------------------------------------------------------------------

def serve(port, quiet=False):
    bridge = Bridge(port)
    srv = make_server(bridge, port)
    if not quiet:
        print(f"aishell bridge on http://127.0.0.1:{port} - switch the port on in the AI Shell extension", flush=True)
    return bridge, srv


def main(argv=None):
    ap = argparse.ArgumentParser(prog="aishell", description=__doc__.split("\n")[0])
    ap.add_argument("--port", type=int, default=int(os.environ.get("AISHELL_PORT", DEFAULT_PORT)))
    sub = ap.add_subparsers(dest="action", required=True)
    sub.add_parser("serve")
    sub.add_parser("browsers")
    default_browser = os.environ.get("AISHELL_BROWSER") or None
    p = sub.add_parser("send")
    p.add_argument("json")
    p.add_argument("--browser", default=default_browser)
    p = sub.add_parser("shot")
    p.add_argument("file")
    p.add_argument("--browser", default=default_browser)
    p = sub.add_parser("mcp")
    p.add_argument("--port", dest="mcp_port", type=int)
    p.add_argument("--browser", default=default_browser)
    p = sub.add_parser("ask")
    p.add_argument("prompt")
    p.add_argument("--browser", default=default_browser)
    sub.add_parser("commands")
    a = ap.parse_args(argv)
    port = getattr(a, "mcp_port", None) or a.port
    target = {"browser": a.browser} if getattr(a, "browser", None) else {}

    if a.action == "serve":
        _, srv = serve(port)
        try:
            srv.serve_forever()
        except KeyboardInterrupt:
            pass
    elif a.action == "browsers":
        print(json.dumps(get_json(port, "/browsers"), indent=2))
    elif a.action == "send":
        try:
            cmd = attach_files({**target, **json.loads(a.json)})
        except ValueError as e:
            sys.exit(str(e))
        print(json.dumps(send(cmd, port), ensure_ascii=False)[:4000])
    elif a.action == "shot":
        r = send({"cmd": "screenshot", **target}, port)
        if "png" not in r:
            sys.exit(r.get("error", "no screenshot"))
        Path(a.file).write_bytes(base64.b64decode(r["png"].split(",", 1)[1]))
        print(a.file)
    elif a.action == "mcp":
        submit = lambda cmd, timeout: send(cmd, port, timeout)  # noqa: E731
        status = lambda: get_json(port, "/status")  # noqa: E731
        if not bridge_running(port):
            try:
                bridge, srv = serve(port, quiet=True)
                threading.Thread(target=srv.serve_forever, daemon=True).start()
                submit, status = bridge.submit, bridge.status
            except OSError:
                pass  # someone else took the port meanwhile: forward to it
        Mcp(submit, status, a.browser).run(sys.stdin, sys.stdout)
    elif a.action == "ask":
        bridge = Bridge(port)
        job = AskJob(bridge.agent_command or default_agent_argv(port, a.browser), ask_prompt(a.prompt, None), a.browser)
        seen = 0
        while True:
            events, done = job.since(seen)
            seen += len(events)
            for e in events:
                print(("> " if e["kind"] == "tool" else "! " if e["kind"] == "error" else "") + e["text"], flush=True)
            if done:
                break
            time.sleep(0.2)
    elif a.action == "commands":
        print(json.dumps(COMMANDS, indent=2))


if __name__ == "__main__":
    main()
