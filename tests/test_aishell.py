"""Bridge behaviour (spec §4, §6, §7). Run: python3 -m unittest discover -s tests"""
import io
import json
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "bridge"))
import aishell  # noqa: E402

EXT = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"


class Server:
    def __init__(self, agent=None):
        self.bridge = aishell.Bridge(agent_command=agent)
        self.srv = aishell.make_server(self.bridge, 0)
        self.url = f"http://127.0.0.1:{self.srv.server_address[1]}"
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def close(self):
        self.srv.shutdown()
        self.srv.server_close()

    def req(self, method, path, body=None, headers=None):
        h = {"X-AiShell": "1", "Content-Type": "application/json", **(headers or {})}
        h = {k: v for k, v in h.items() if v is not None}
        data = None if body is None else json.dumps(body).encode()
        r = urllib.request.Request(self.url + path, data, h, method=method)
        try:
            with urllib.request.urlopen(r, timeout=40) as resp:
                raw = resp.read()
                return resp.status, (json.loads(raw) if raw else None)
        except urllib.error.HTTPError as e:
            with e:
                return e.code, json.loads(e.read() or b"null")


class GateTests(unittest.TestCase):
    def setUp(self):
        self.s = Server()

    def tearDown(self):
        self.s.close()

    def test_given_no_header_then_forbidden(self):
        self.assertEqual(self.s.req("GET", "/status", headers={"X-AiShell": None})[0], 403)

    def test_given_a_web_page_origin_then_forbidden(self):
        self.assertEqual(self.s.req("GET", "/status", headers={"Origin": "https://evil.example"})[0], 403)

    def test_given_an_extension_origin_or_none_then_allowed(self):
        self.assertEqual(self.s.req("GET", "/status", headers={"Origin": EXT})[0], 200)
        self.assertEqual(self.s.req("GET", "/status", headers={"Origin": "moz-extension://x"})[0], 200)
        code, body = self.s.req("GET", "/status")
        self.assertEqual((code, body["extension"]), (200, None))

    def test_ask_is_closed_to_web_pages_and_needs_a_prompt(self):
        self.assertEqual(self.s.req("POST", "/ask", {"prompt": "hi"}, {"Origin": "https://evil.example"})[0], 403)
        self.assertEqual(self.s.req("POST", "/ask", {"prompt": " "})[0], 400)

    def test_preflights_are_never_granted(self):
        self.assertEqual(self.s.req("OPTIONS", "/cmd", headers={"Origin": "https://evil.example"})[0], 403)

    def test_an_invalid_command_is_refused_before_queueing(self):
        code, body = self.s.req("POST", "/cmd", {"cmd": "navigate"})
        self.assertEqual((code, body), (200, {"error": "navigate needs url"}))
        self.assertTrue(self.s.bridge.pending.empty())

    def test_a_command_round_trips_through_the_extension(self):
        out = {}
        t = threading.Thread(target=lambda: out.update(r=self.s.req("POST", "/cmd", {"cmd": "wait", "selector": "#x", "timeout": 150, "bridgeTimeout": 10})))
        t.start()
        code, cmd = self.s.req("GET", "/next", headers={"Origin": EXT})
        self.assertEqual((code, cmd["cmd"]), (200, "wait"))
        self.assertNotIn("bridgeTimeout", cmd)
        self.assertEqual(cmd["timeout"], 150, "the element timeout reaches the browser")
        self.s.req("POST", "/result", {"id": cmd["id"], "result": {"ok": True, "tabs": []}}, {"Origin": EXT})
        t.join(5)
        self.assertEqual(out["r"], (200, {"ok": True, "tabs": []}))
        self.assertIsNotNone(self.s.req("GET", "/status")[1]["extension"])

    def test_an_unanswered_command_times_out_with_a_hint(self):
        code, body = self.s.req("POST", "/cmd", {"cmd": "tabs", "bridgeTimeout": 0.2})
        self.assertEqual(body, {"error": "timeout: is the port switched on?"})


class AskTests(unittest.TestCase):
    def test_an_ask_job_streams_the_agent_output_and_finishes(self):
        agent = [sys.executable, "-c", "import sys; print('got: ' + sys.stdin.read().strip())"]
        s = Server(agent=agent)
        try:
            code, body = s.req("POST", "/ask", {"prompt": "open example.org", "context": {"url": "https://a.b", "title": "A"}}, {"Origin": EXT})
            self.assertEqual(code, 200)
            job, events, done = body["job"], [], False
            for _ in range(100):
                _, r = s.req("GET", f"/ask/{job}?from={len(events)}", headers={"Origin": EXT})
                events += r["events"]
                if r["done"]:
                    done = True
                    break
                time.sleep(0.05)
            self.assertTrue(done)
            said = "\n".join(e["text"] for e in events if e["kind"] == "text")
            self.assertTrue(said.startswith("got: "), events)
            self.assertIn("https://a.b", said)
            self.assertIn("open example.org", said)
            self.assertEqual(events[-1]["kind"], "done")
        finally:
            s.close()

    def test_the_prompt_carries_the_tab_context(self):
        p = aishell.ask_prompt("summarize this", {"url": "https://x.y/", "title": "X"})
        self.assertIn("summarize this", p)
        self.assertIn("https://x.y/", p)

    def test_the_default_agent_is_claude_with_only_the_aishell_tools(self):
        argv = aishell.default_agent_argv(8765)
        self.assertEqual(argv[:2], ["claude", "-p"])
        self.assertIn("--strict-mcp-config", argv)
        self.assertEqual(argv[argv.index("--allowedTools") + 1], "mcp__aishell")
        cfg = json.loads(argv[argv.index("--mcp-config") + 1])
        self.assertEqual(cfg["mcpServers"]["aishell"]["args"][-3:], ["mcp", "--port", "8765"])


class StreamJsonTests(unittest.TestCase):
    def test_assistant_text_and_tool_calls_become_events(self):
        line = json.dumps({"type": "assistant", "message": {"content": [
            {"type": "text", "text": "Opening it."},
            {"type": "tool_use", "name": "mcp__aishell__browser_navigate", "input": {"url": "https://e.org"}}]}})
        self.assertEqual(aishell.interpret_line(line), [
            {"kind": "text", "text": "Opening it."},
            {"kind": "tool", "text": "navigate https://e.org"}])

    def test_the_result_line_is_not_repeated_but_errors_are_shown(self):
        self.assertEqual(aishell.interpret_line(json.dumps({"type": "result", "subtype": "success", "result": "x"})), [])
        self.assertEqual(aishell.interpret_line(json.dumps({"type": "result", "is_error": True, "result": "boom"})),
                         [{"kind": "error", "text": "boom"}])

    def test_other_json_is_ignored_and_plain_lines_are_text(self):
        self.assertEqual(aishell.interpret_line(json.dumps({"type": "system", "subtype": "init"})), [])
        self.assertEqual(aishell.interpret_line("hello"), [{"kind": "text", "text": "hello"}])
        self.assertEqual(aishell.interpret_line("   "), [])


class McpTests(unittest.TestCase):
    def setUp(self):
        self.sent = []
        self.mcp = aishell.Mcp(lambda cmd, timeout: self.sent.append(cmd) or (
            {"ok": True, "png": "data:image/png;base64,AAAA"} if cmd["cmd"] == "screenshot"
            else {"error": "not found: #x"} if cmd.get("selector") == "#x" else {"ok": True}))

    def call(self, method, params=None, id=1):
        return self.mcp.handle({"jsonrpc": "2.0", "id": id, "method": method, "params": params or {}})

    def test_initialize_echoes_a_known_protocol_version(self):
        r = self.call("initialize", {"protocolVersion": "2025-03-26"})
        self.assertEqual(r["result"]["protocolVersion"], "2025-03-26")
        self.assertIn("tools", r["result"]["capabilities"])
        self.assertEqual(self.call("initialize", {"protocolVersion": "1999-01-01"})["result"]["protocolVersion"], "2025-11-25")

    def test_notifications_get_no_answer(self):
        self.assertIsNone(self.mcp.handle({"jsonrpc": "2.0", "method": "notifications/initialized"}))

    def test_every_command_is_a_tool_with_its_required_arguments(self):
        tools = {t["name"]: t for t in self.call("tools/list")["result"]["tools"]}
        self.assertEqual(set(tools), {"browser_" + c for c in aishell.COMMANDS})
        self.assertEqual(tools["browser_navigate"]["inputSchema"]["required"], ["url"])
        self.assertIn("selector", tools["browser_click"]["inputSchema"]["properties"])

    def test_a_tool_call_sends_the_command(self):
        r = self.call("tools/call", {"name": "browser_click", "arguments": {"text": "OK"}})
        self.assertEqual(self.sent[-1], {"cmd": "click", "text": "OK"})
        self.assertFalse(r["result"]["isError"])

    def test_a_failed_command_is_an_error_result(self):
        r = self.call("tools/call", {"name": "browser_click", "arguments": {"selector": "#x"}})
        self.assertTrue(r["result"]["isError"])
        self.assertIn("not found", r["result"]["content"][0]["text"])

    def test_screenshots_come_back_as_images(self):
        r = self.call("tools/call", {"name": "browser_screenshot", "arguments": {}})
        self.assertEqual(r["result"]["content"][0], {"type": "image", "data": "AAAA", "mimeType": "image/png"})

    def test_unknown_tools_and_methods_are_errors(self):
        self.assertTrue(self.call("tools/call", {"name": "rm_rf", "arguments": {}})["result"]["isError"])
        self.assertEqual(self.call("nope")["error"]["code"], -32601)

    def test_the_stdio_loop_answers_line_by_line(self):
        out = io.StringIO()
        self.mcp.run(io.StringIO('{"jsonrpc":"2.0","id":7,"method":"ping"}\nnot json\n'), out)
        lines = [json.loads(x) for x in out.getvalue().splitlines()]
        self.assertEqual(lines[0], {"jsonrpc": "2.0", "id": 7, "result": {}})
        self.assertEqual(lines[1]["error"]["code"], -32700)


class SharedTableTests(unittest.TestCase):
    def test_the_python_table_matches_the_extension_table(self):
        import subprocess
        root = Path(__file__).resolve().parent.parent
        js = subprocess.run(["node", "--input-type=module", "-e",
                             "import { COMMANDS } from './extension/src/domain/commands.js'; console.log(JSON.stringify(COMMANDS))"],
                            cwd=root, capture_output=True, encoding="utf-8", check=True).stdout
        self.assertEqual(json.loads(js), json.loads(json.dumps(aishell.COMMANDS)))


if __name__ == "__main__":
    unittest.main()
