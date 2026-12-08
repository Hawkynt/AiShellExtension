#!/usr/bin/env python3
"""aishell - the local bridge between AI agents and the AI Shell browser extension (docs/SPEC.md §4-§7).

  aishell.py serve                       start the bridge on 127.0.0.1:8765
  aishell.py send '{"cmd":"tabs"}'       run one command in the browser, print the result
  aishell.py shot out.png                screenshot of the active tab
  aishell.py mcp                         MCP server on stdio (claude mcp add aishell -- python3 aishell.py mcp)
  aishell.py ask 'what is on this page?' run an ask job from the terminal
  aishell.py commands                    the command table as JSON

The extension connects only while its port is switched on. Requests must carry `X-AiShell: 1`; a request
with an Origin must come from an extension. Web pages cannot send that header cross-origin without a CORS
preflight, which this server never grants, so no web page can drive it. Python standard library only.
"""
import argparse
import base64
import itertools
import json
import os
import queue
import shlex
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
POLL_SECONDS = 25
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
    "open": _command("Open a URL in a new tab; it becomes the agent tab.", {"url": "string"}, ["url"]),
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
    "restored": _command("State of the restored view in the target tab: stored entry, content script, last handoff."),
    "click": _on_element("Click an element found by CSS selector or by its exact visible text."),
    "fill": _on_element("Replace the value of an input or textarea.", {"value": "string"}, ["value"]),
    "type": _on_element("Type into a rich-text editor (contenteditable).", {"value": "string", "clear": "boolean"}, ["value"]),
    "select": _on_element("Pick a <select> option by value or visible text.", {"value": "string"}, ["value"]),
    "press": _on_element("Press a key (Enter, Escape, Tab, ArrowDown, …) on an element or the focused one.", {"key": "string"}, ["key"], False),
    "scroll": _on_element("Scroll an element into view, or the page by y pixels.", {"y": "number"}, [], False),
    "wait": _command("Wait for an element to appear, or for ms milliseconds.", {**ELEMENT, "ms": "number"}, [], ["selector", "text", "ms"]),
    "eval": _command("Evaluate a JavaScript expression in the page and return its JSON value (subject to the page's CSP).", {"code": "string"}, ["code"]),
}

_PY_TYPES = {"string": (str,), "number": (int, float), "boolean": (bool,)}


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
            return f"{name}: {k} must be a {t}"
    tab = cmd.get("tab")
    if tab is not None and tab not in ("active", "agent") and not (isinstance(tab, int) and not isinstance(tab, bool)):
        return f'{name}: tab must be "active", "agent" or a tab id'
    if "say" in cmd and not isinstance(cmd["say"], str):
        return f"{name}: say must be a string"
    return None


# ---------------------------------------------------------------------------------------------------
# Ask jobs (spec §7)

ASK_INSTRUCTIONS = (
    "You are steering the user's own web browser through the aishell browser_* tools. Act in the active tab "
    "unless told otherwise; look at a page with browser_inspect or browser_screenshot before acting on it. "
    "Every step you take is shown to the user in the page. Never enter passwords or payment details and never "
    "confirm a purchase, a deletion or a message to other people: stop and ask the user instead. "
    "Finish with a short answer of what you did or found."
)


def ask_prompt(prompt, context):
    ctx = context or {}
    where = f"The user's current tab: {ctx.get('title') or '(untitled)'} - {ctx.get('url') or 'unknown URL'}\n\n" if ctx.get("url") else ""
    return f"{where}{prompt}"


def default_agent_argv(port):
    mcp = {"mcpServers": {"aishell": {"command": sys.executable, "args": [str(Path(__file__).resolve()), "mcp", "--port", str(port)]}}}
    return ["claude", "-p", "--output-format", "stream-json", "--verbose", "--strict-mcp-config",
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


class AskJob:
    def __init__(self, argv_or_shell, prompt):
        self.events, self.done, self.lock = [], False, threading.Lock()
        shell = isinstance(argv_or_shell, str)
        try:
            self.proc = subprocess.Popen(argv_or_shell, shell=shell, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                         stderr=subprocess.PIPE, text=True, cwd=str(Path.home()), start_new_session=True)
        except OSError as e:
            self.proc = None
            self._add({"kind": "error", "text": f"cannot start the agent: {e}"})
            self._finish(None)
            return
        threading.Thread(target=self._feed, args=(prompt,), daemon=True).start()
        self.stderr_reader = threading.Thread(target=self._drain_stderr, daemon=True)
        self.stderr_reader.start()
        threading.Thread(target=self._read, daemon=True).start()

    def _add(self, event):
        with self.lock:
            self.events.append(event)

    def _feed(self, prompt):
        try:
            self.proc.stdin.write(prompt)
            self.proc.stdin.close()
        except OSError:
            pass

    def _drain_stderr(self):
        with self.proc.stderr:
            self.stderr = self.proc.stderr.read()

    def _read(self):
        with self.proc.stdout:
            for line in self.proc.stdout:
                for e in interpret_line(line):
                    self._add(e)
        self._finish(self.proc.wait())

    def _finish(self, code):
        if self.proc:
            self.stderr_reader.join(5)
        err = (getattr(self, "stderr", "") or "").strip()
        if code not in (0, None) and err:
            self._add({"kind": "error", "text": err[-2000:]})
        self._add({"kind": "done", "text": "finished" if code in (0, None) and self.proc else f"agent exited with {code}"})
        with self.lock:
            self.done = True

    def since(self, start):
        with self.lock:
            return self.events[start:], self.done

    def cancel(self):
        if self.proc and self.proc.poll() is None:
            self.proc.terminate()


# ---------------------------------------------------------------------------------------------------
# The bridge (spec §4)

class Bridge:
    def __init__(self, port=DEFAULT_PORT, agent_command=None):
        self.port = port
        self.agent_command = agent_command if agent_command is not None else os.environ.get("AISHELL_AGENT")
        self.pending = queue.Queue()
        self.results, self.cv = {}, threading.Condition()
        self.ids = itertools.count(1)
        self.jobs, self.job_ids = {}, itertools.count(1)
        self.last_poll = None

    def submit(self, cmd, timeout=120):
        error = validate(cmd)
        if error:
            return {"error": error}
        cmd = {**cmd, "id": next(self.ids)}
        self.pending.put(cmd)
        with self.cv:
            if not self.cv.wait_for(lambda: cmd["id"] in self.results, timeout):
                return {"error": "timeout: is the port switched on?"}
            return self.results.pop(cmd["id"])

    def next(self, timeout=POLL_SECONDS):
        self.last_poll = time.monotonic()
        try:
            return self.pending.get(timeout=timeout)
        except queue.Empty:
            return None
        finally:
            self.last_poll = time.monotonic()

    def done(self, cid, result):
        with self.cv:
            self.results[cid] = result
            self.cv.notify_all()

    def ask(self, prompt, context):
        argv = self.agent_command or default_agent_argv(self.port)
        job_id = str(next(self.job_ids))
        self.jobs[job_id] = AskJob(argv, ask_prompt(prompt, context))
        return job_id

    def status(self):
        return {"ok": True, "extension": None if self.last_poll is None else round(time.monotonic() - self.last_poll, 1)}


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
            if url.path == "/next" and self._allowed():
                cmd = bridge.next()
                return self._json(204) if cmd is None else self._json(200, cmd)
            if len(parts) == 2 and parts[0] == "ask" and self._allowed():
                job = bridge.jobs.get(parts[1])
                if not job:
                    return self._json(404, {"error": "no such job"})
                start = int((urllib.parse.parse_qs(url.query).get("from") or ["0"])[0])
                events, done = job.since(start)
                return self._json(200, {"events": events, "done": done})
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
                return self._json(200, {"job": bridge.ask(data["prompt"], data.get("context"))})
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

def send(cmd, port=DEFAULT_PORT, timeout=120):
    req = urllib.request.Request(f"http://127.0.0.1:{port}/cmd", json.dumps({**cmd, "bridgeTimeout": timeout}).encode(),
                                 {"X-AiShell": "1", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout + 10) as r:
            return json.loads(r.read())
    except urllib.error.URLError as e:
        return {"error": f"bridge not reachable on port {port}: {e.reason}"}


def bridge_running(port):
    try:
        req = urllib.request.Request(f"http://127.0.0.1:{port}/status", headers={"X-AiShell": "1"})
        with urllib.request.urlopen(req, timeout=2) as r:
            return r.status == 200
    except (urllib.error.URLError, OSError):
        return False


# ---------------------------------------------------------------------------------------------------
# MCP server (spec §6)

_JSON_TYPES = {"string": "string", "number": "number", "boolean": "boolean"}
_COMMON = {
    "tab": {"description": 'Target tab: "active" (default), "agent" (a dedicated tab) or a numeric tab id.',
            "anyOf": [{"type": "string", "enum": ["active", "agent"]}, {"type": "integer"}]},
    "say": {"type": "string", "description": "What to show the user in the step log for this step."},
}
_ARG_DOCS = {
    "selector": "CSS selector of the element.", "text": "Exact visible text of the button, link, label or option.",
    "timeout": "Milliseconds to wait for the element (default 10000).", "url": "Absolute URL.",
    "value": "The value to enter.", "key": "Key name as in KeyboardEvent.key.", "ms": "Milliseconds.",
    "y": "Pixels to scroll down (negative: up).", "chars": "Characters of visible text to return (default 1500).",
    "code": "JavaScript expression.", "clear": "Clear the editor first.",
    "depth": "How many levels to descend (default 12).", "limit": "Most elements to return (default 400).",
}


def tool_list():
    tools = []
    for name, spec in COMMANDS.items():
        props = {k: {"type": _JSON_TYPES[t], "description": _ARG_DOCS.get(k, k)} for k, t in spec["args"].items()}
        doc = spec["doc"] + (f" Needs one of: {', '.join(spec['anyOf'])}." if spec["anyOf"] else "")
        tools.append({"name": f"browser_{name}", "description": doc,
                      "inputSchema": {"type": "object", "properties": {**props, **_COMMON}, "required": spec["required"]}})
    return tools


class Mcp:
    def __init__(self, submit):
        self.submit = submit  # (cmd, timeout) -> result dict

    def handle(self, msg):
        if not isinstance(msg, dict) or "id" not in msg:
            return None  # notification
        mid, method, params = msg["id"], msg.get("method"), msg.get("params") or {}
        if method == "initialize":
            asked = params.get("protocolVersion")
            return self._ok(mid, {"protocolVersion": asked if asked in MCP_VERSIONS else MCP_VERSIONS[-1],
                                  "capabilities": {"tools": {}},
                                  "serverInfo": {"name": "aishell", "version": "1"},
                                  "instructions": "Steers the user's own browser through the AI Shell extension. "
                                                  "Works only while the user has the extension's port switched on."})
        if method == "ping":
            return self._ok(mid, {})
        if method == "tools/list":
            return self._ok(mid, {"tools": tool_list()})
        if method == "tools/call":
            return self._ok(mid, self._call(params.get("name", ""), params.get("arguments") or {}))
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"method not found: {method}"}}

    @staticmethod
    def _ok(mid, result):
        return {"jsonrpc": "2.0", "id": mid, "result": result}

    def _call(self, name, args):
        cmd_name = name[len("browser_"):] if name.startswith("browser_") else None
        if cmd_name not in COMMANDS:
            return {"content": [{"type": "text", "text": f"unknown tool {name}"}], "isError": True}
        result = self.submit({"cmd": cmd_name, **args}, 120) or {}
        if "error" in result:
            return {"content": [{"type": "text", "text": str(result["error"])}], "isError": True}
        png = result.get("png")
        if isinstance(png, str) and png.startswith("data:image/png;base64,"):
            return {"content": [{"type": "image", "data": png.split(",", 1)[1], "mimeType": "image/png"}], "isError": False}
        return {"content": [{"type": "text", "text": json.dumps(result, ensure_ascii=False)}], "isError": False}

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
    p = sub.add_parser("send")
    p.add_argument("json")
    p = sub.add_parser("shot")
    p.add_argument("file")
    p = sub.add_parser("mcp")
    p.add_argument("--port", dest="mcp_port", type=int)
    p = sub.add_parser("ask")
    p.add_argument("prompt")
    sub.add_parser("commands")
    a = ap.parse_args(argv)
    port = getattr(a, "mcp_port", None) or a.port

    if a.action == "serve":
        _, srv = serve(port)
        try:
            srv.serve_forever()
        except KeyboardInterrupt:
            pass
    elif a.action == "send":
        print(json.dumps(send(json.loads(a.json), port), ensure_ascii=False)[:4000])
    elif a.action == "shot":
        r = send({"cmd": "screenshot"}, port)
        if "png" not in r:
            sys.exit(r.get("error", "no screenshot"))
        Path(a.file).write_bytes(base64.b64decode(r["png"].split(",", 1)[1]))
        print(a.file)
    elif a.action == "mcp":
        submit = lambda cmd, timeout: send(cmd, port, timeout)  # noqa: E731
        if not bridge_running(port):
            try:
                bridge, srv = serve(port, quiet=True)
                threading.Thread(target=srv.serve_forever, daemon=True).start()
                submit = bridge.submit
            except OSError:
                pass  # someone else took the port meanwhile: forward to it
        Mcp(submit).run(sys.stdin, sys.stdout)
    elif a.action == "ask":
        bridge = Bridge(port)
        job = AskJob(bridge.agent_command or default_agent_argv(port), ask_prompt(a.prompt, None))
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
