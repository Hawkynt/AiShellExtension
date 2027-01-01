"""Bridge behaviour (spec §4, §6, §7). Run: python3 -m unittest discover -s tests"""
import io
import json
import os
import shutil
import tempfile
import sys
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "bridge"))
import aishell  # noqa: E402

# Windows finds programs by extension (PATHEXT); elsewhere by the executable bit.
CLAUDE_EXE = "claude.exe" if sys.platform == "win32" else "claude"


def same(p):
    """A path as the OS compares it (Windows ignores case, PATHEXT is upper case)."""
    return os.path.normcase(str(p))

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
        self.assertEqual((code, body["extension"], body["browsers"]), (200, None, []))

    def test_ask_is_closed_to_web_pages_and_needs_a_prompt(self):
        self.assertEqual(self.s.req("POST", "/ask", {"prompt": "hi"}, {"Origin": "https://evil.example"})[0], 403)
        self.assertEqual(self.s.req("POST", "/ask", {"prompt": " "})[0], 400)

    def test_preflights_are_never_granted(self):
        self.assertEqual(self.s.req("OPTIONS", "/cmd", headers={"Origin": "https://evil.example"})[0], 403)

    def test_an_invalid_command_is_refused_before_queueing(self):
        code, body = self.s.req("POST", "/cmd", {"cmd": "navigate"})
        self.assertEqual((code, body), (200, {"error": "navigate needs url"}))
        self.assertEqual(self.s.bridge.queued(), 0)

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


def poller(server, name, product="Test 1", instance=None, out=None):
    """A browser polling /next once in the background; out receives (code, command)."""
    out = {} if out is None else out
    h = {"Origin": EXT, "X-AiShell-Browser": name, "X-AiShell-Product": product, "X-AiShell-Instance": instance or name + "-1"}
    t = threading.Thread(target=lambda: out.update(r=server.req("GET", "/next", headers=h)))
    t.start()
    return t, out


def answer(server, cmd, result):
    server.req("POST", "/result", {"id": cmd["id"], "result": result}, {"Origin": EXT})


class TargetingTests(unittest.TestCase):
    """Spec §4.1: several browsers on one bridge."""

    def setUp(self):
        self.s = Server()
        aishell.POLL_SECONDS = 1.5

    def tearDown(self):
        aishell.POLL_SECONDS = 25
        self.s.close()

    def connect(self, *names):
        for n in names:
            t, _ = poller(self.s, n)
            t.join(5)  # one empty poll makes it connected

    def cmd(self, body, out):
        t = threading.Thread(target=lambda: out.update(r=self.s.req("POST", "/cmd", body)))
        t.start()
        return t

    def test_connected_browsers_are_listed_with_their_product(self):
        self.connect("vivaldi", "firefox")
        code, body = self.s.req("GET", "/browsers")
        self.assertEqual(code, 200)
        self.assertEqual(sorted((b["name"], b["product"]) for b in body["browsers"]), [("firefox", "Test 1"), ("vivaldi", "Test 1")])
        self.assertEqual(len(self.s.req("GET", "/status")[1]["browsers"]), 2)

    def test_a_named_browser_gets_the_command_and_no_other(self):
        self.connect("vivaldi", "firefox")
        res = {}
        t = self.cmd({"cmd": "tabs", "browser": "firefox", "bridgeTimeout": 10}, res)
        tv, vout = poller(self.s, "vivaldi")
        tf, fout = poller(self.s, "firefox")
        tf.join(5)
        code, cmd = fout["r"]
        self.assertEqual((code, cmd["cmd"]), (200, "tabs"))
        self.assertNotIn("browser", cmd)
        answer(self.s, cmd, {"ok": True, "tabs": []})
        t.join(5)
        self.assertEqual(res["r"][1], {"ok": True, "tabs": []})
        tv.join(5)
        self.assertEqual(vout["r"][0], 204, "the other browser got nothing")

    def test_a_browser_that_is_not_connected_is_refused_at_once(self):
        self.connect("vivaldi")
        code, body = self.s.req("POST", "/cmd", {"cmd": "tabs", "browser": "edge", "bridgeTimeout": 10})
        self.assertEqual(body, {"error": "browser edge is not connected; connected: vivaldi"})

    def test_without_a_name_the_only_browser_gets_it(self):
        self.connect("vivaldi")
        res = {}
        t = self.cmd({"cmd": "tabs", "bridgeTimeout": 10}, res)
        tv, vout = poller(self.s, "vivaldi")
        tv.join(5)
        answer(self.s, vout["r"][1], {"ok": True})
        t.join(5)
        self.assertEqual(res["r"][1], {"ok": True})

    def test_without_a_name_and_several_browsers_the_agent_must_choose(self):
        self.connect("vivaldi", "firefox")
        code, body = self.s.req("POST", "/cmd", {"cmd": "tabs", "bridgeTimeout": 10})
        self.assertEqual(body, {"error": "several browsers are connected (firefox, vivaldi): say which one with browser"})

    def test_without_any_browser_the_first_to_poll_gets_it(self):
        res = {}
        t = self.cmd({"cmd": "tabs", "bridgeTimeout": 10}, res)
        time.sleep(0.2)
        tv, vout = poller(self.s, "vivaldi")
        tv.join(5)
        answer(self.s, vout["r"][1], {"ok": True})
        t.join(5)
        self.assertEqual(res["r"][1], {"ok": True})

    def test_a_second_instance_cannot_take_a_live_name(self):
        self.connect("vivaldi")
        t, out = poller(self.s, "vivaldi", instance="other")
        t.join(5)
        self.assertEqual(out["r"][0], 409)

    def test_a_renamed_browser_is_known_under_its_new_name_only(self):
        t, _ = poller(self.s, "chrome", instance="vivaldi-1")
        t.join(5)
        t, _ = poller(self.s, "vivaldi", instance="vivaldi-1")
        t.join(5)
        self.assertEqual([b["name"] for b in self.s.bridge.browsers()], ["vivaldi"])

    def test_an_ask_job_carries_the_asking_browser(self):
        agent = [sys.executable, "-c", "import os; print('browser=' + os.environ.get('AISHELL_BROWSER', ''))"]
        s = Server(agent=agent)
        try:
            code, body = s.req("POST", "/ask", {"prompt": "x"}, {"Origin": EXT, "X-AiShell-Browser": "firefox"})
            job, text = body["job"], ""
            for _ in range(100):
                _, r = s.req("GET", f"/ask/{job}?from=0", headers={"Origin": EXT})
                text = " ".join(e["text"] for e in r["events"])
                if r["done"]:
                    break
                time.sleep(0.05)
            self.assertIn("browser=firefox", text)
        finally:
            s.close()

    def test_the_default_agent_mcp_targets_the_browser(self):
        argv = aishell.default_agent_argv(8765, "firefox")
        mcp = json.loads(argv[argv.index("--mcp-config") + 1])
        self.assertEqual(mcp["mcpServers"]["aishell"]["args"][-2:], ["--browser", "firefox"])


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

    def run_job(self, s, body):
        _, r = s.req("POST", "/ask", body, {"Origin": EXT})
        job, events = r["job"], []
        for _ in range(100):
            _, r = s.req("GET", f"/ask/{job}?from={len(events)}", headers={"Origin": EXT})
            events += r["events"]
            if r["done"]:
                return job, events
            time.sleep(0.05)
        self.fail("job did not finish")

    def test_given_a_stream_json_agent_when_it_reports_a_session_then_the_job_keeps_it(self):
        line = json.dumps({"type": "system", "subtype": "init", "session_id": "s-42"})
        job = aishell.AskJob([sys.executable, "-c", f"print({line!r})"], "x")
        for _ in range(100):
            if job.since(0)[1]:
                break
            time.sleep(0.05)
        self.assertEqual(job.session, "s-42")

    def test_given_an_earlier_job_with_a_session_when_asked_after_it_then_claude_resumes_that_session(self):
        bridge = aishell.Bridge(8765)
        earlier = type("Job", (), {"session": "s-42", "transcript": []})()
        bridge.jobs["7"] = earlier
        argv = bridge.ask_argv(None, "7")
        self.assertEqual(argv[argv.index("--resume") + 1], "s-42")
        self.assertNotIn("--resume", bridge.ask_argv(None, None))

    def test_given_an_agent_without_sessions_when_asked_again_then_it_hears_the_earlier_exchange(self):
        agent = [sys.executable, "-c", "import sys; print('got: ' + sys.stdin.read().strip())"]
        s = Server(agent=agent)
        try:
            first, _ = self.run_job(s, {"prompt": "review the office apps", "context": {}})
            _, events = self.run_job(s, {"prompt": "file those as issues", "context": {}, "after": first})
            said = "\n".join(e["text"] for e in events if e["kind"] == "text")
            self.assertIn("review the office apps", said)
            self.assertIn("file those as issues", said)
            self.assertLess(said.index("review the office apps"), said.index("file those as issues"))
        finally:
            s.close()

    def test_the_default_agent_runs_in_auto_permission_mode_unless_configured(self):
        argv = aishell.default_agent_argv(8765)
        self.assertEqual(argv[argv.index("--permission-mode") + 1], "auto")
        os.environ["AISHELL_PERMISSION_MODE"] = "dontAsk"
        try:
            argv = aishell.default_agent_argv(8765)
        finally:
            del os.environ["AISHELL_PERMISSION_MODE"]
        self.assertEqual(argv[argv.index("--permission-mode") + 1], "dontAsk")

    def test_the_prompt_carries_the_tab_context(self):
        p = aishell.ask_prompt("summarize this", {"url": "https://x.y/", "title": "X"})
        self.assertIn("summarize this", p)
        self.assertIn("https://x.y/", p)

    def test_given_claude_outside_path_when_looked_up_then_its_install_place_is_used(self):
        home = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, home)
        exe = home / ".local" / "bin" / CLAUDE_EXE
        exe.parent.mkdir(parents=True)
        exe.write_text("#!/bin/sh\n")
        exe.chmod(0o755)
        self.assertEqual(same(aishell.find_claude(path=str(home / "empty"), home=home)), same(exe))

    def test_given_claude_on_path_when_looked_up_then_path_wins(self):
        home = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, home)
        for d in ("bin", ".local/bin"):
            exe = home / d / CLAUDE_EXE
            exe.parent.mkdir(parents=True)
            exe.write_text("#!/bin/sh\n")
            exe.chmod(0o755)
        self.assertEqual(same(aishell.find_claude(path=str(home / "bin"), home=home)), same(home / "bin" / CLAUDE_EXE))

    def test_given_no_claude_when_looked_up_then_none(self):
        home = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, home)
        self.assertIsNone(aishell.find_claude(path=str(home), home=home))

    def test_given_an_agent_that_cannot_start_then_the_job_says_so_and_names_the_way_out(self):
        job = aishell.AskJob([str(Path(tempfile.gettempdir()) / "aishell-no-such-agent")], "x")
        kinds = [(e["kind"], e["text"]) for e in job.events]
        self.assertEqual(kinds[-1], ("done", "agent did not start"))
        self.assertIn("AISHELL_AGENT", kinds[0][1])

    def test_the_default_agent_is_claude_with_only_the_aishell_tools(self):
        argv = aishell.default_agent_argv(8765)
        self.assertEqual(Path(argv[0]).name, "claude")
        self.assertEqual(argv[1], "-p")
        self.assertIn("--strict-mcp-config", argv)
        self.assertEqual(argv[argv.index("--allowedTools") + 1], "mcp__aishell")
        cfg = json.loads(argv[argv.index("--mcp-config") + 1])
        self.assertEqual(cfg["mcpServers"]["aishell"]["args"][-3:], ["mcp", "--port", "8765"])


LIVE_AGENT = r"""
import json, sys, time
for line in sys.stdin:
    text = json.loads(line)["message"]["content"]
    if "slow" in text:
        time.sleep(1.5)
    print(json.dumps({"type": "assistant", "session_id": "live-1", "message": {"content": [{"type": "text", "text": "got: " + text}]}}), flush=True)
    print(json.dumps({"type": "result", "subtype": "success", "session_id": "live-1"}), flush=True)
"""


class LiveConversationTests(unittest.TestCase):
    def setUp(self):
        self.bridge = aishell.Bridge(agent_command="", live_agent=[sys.executable, "-c", LIVE_AGENT])
        self.addCleanup(lambda: [j.cancel() for j in self.bridge.jobs.values()])

    def wait(self, job, cond, what):
        for _ in range(200):
            events, done = job.since(0)
            if cond(job, events, done):
                return events
            time.sleep(0.05)
        self.fail(what)

    def test_given_a_running_agent_when_the_owner_sends_more_then_it_reaches_the_same_agent(self):
        jid = self.bridge.ask("slow first", {}, None)
        job = self.bridge.jobs[jid]
        self.assertTrue(job.busy)
        self.assertEqual(self.bridge.say(jid, "second", {}, None), jid)
        events = self.wait(job, lambda j, e, d: sum(x["kind"] == "turn" for x in e) == 2, "two turns")
        said = [e["text"] for e in events if e["kind"] == "text"]
        self.assertIn("slow first", said[0])
        self.assertIn("second", said[1])
        self.assertFalse(job.busy)
        self.assertFalse(job.done, "the agent stays for the next request")

    def test_given_an_idle_agent_when_the_idle_limit_passes_then_the_job_ends(self):
        self.bridge.idle = 0.3
        jid = self.bridge.ask("hello", {}, None)
        job = self.bridge.jobs[jid]
        events = self.wait(job, lambda j, e, d: d, "job ended after idling")
        self.assertEqual(events[-1]["kind"], "done")

    def test_given_an_ended_job_when_the_owner_sends_more_then_a_new_job_resumes_the_session(self):
        self.bridge.idle = 0.3
        jid = self.bridge.ask("hello", {}, None)
        self.wait(self.bridge.jobs[jid], lambda j, e, d: d, "job ended")
        nid = self.bridge.say(jid, "again", {}, None)
        self.assertNotEqual(nid, jid)
        argv = self.bridge.jobs[nid].argv
        self.assertEqual(argv[argv.index("--resume") + 1], "live-1")

    def test_the_default_agent_reads_stream_json_requests(self):
        argv = aishell.default_agent_argv(8765)
        self.assertEqual(argv[argv.index("--input-format") + 1], "stream-json")

    def test_the_say_endpoint_is_closed_to_web_pages(self):
        s = Server(agent="")
        try:
            self.assertEqual(s.req("POST", "/ask/1/say", {"prompt": "x"}, {"Origin": "https://evil.example"})[0], 403)
        finally:
            s.close()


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


BROWSERS = [{"name": "vivaldi", "product": "Vivaldi 7.8", "idle": 1.0}, {"name": "firefox", "product": "Firefox 160.0", "idle": 2.0}]


class McpTests(unittest.TestCase):
    def setUp(self):
        self.sent = []
        self.mcp = aishell.Mcp(lambda cmd, timeout: self.sent.append(cmd) or (
            {"ok": True, "png": "data:image/png;base64,AAAA"} if cmd["cmd"] == "screenshot"
            else {"error": "not found: #x"} if cmd.get("selector") == "#x" else {"ok": True}),
            status=lambda: {"ok": True, "version": aishell.VERSION, "extension": 1.0, "browsers": BROWSERS})

    def call(self, method, params=None, id=1):
        return self.mcp.handle({"jsonrpc": "2.0", "id": id, "method": method, "params": params or {}})

    def test_initialize_echoes_a_known_protocol_version(self):
        r = self.call("initialize", {"protocolVersion": "2025-03-26"})
        self.assertEqual(r["result"]["protocolVersion"], "2025-03-26")
        self.assertIn("tools", r["result"]["capabilities"])
        self.assertEqual(self.call("initialize", {"protocolVersion": "1999-01-01"})["result"]["protocolVersion"], "2025-11-25")

    def test_initialize_advertises_the_bridge_its_browsers_and_commands(self):
        r = self.call("initialize", {"protocolVersion": "2025-06-18"})["result"]
        self.assertEqual(r["serverInfo"], {"name": "aishell", "version": aishell.VERSION})
        self.assertIn("resources", r["capabilities"])
        text = r["instructions"]
        for needle in ("port", "step log", "vivaldi (Vivaldi 7.8)", "firefox (Firefox 160.0)", "browser_navigate", "browser", "password"):
            self.assertIn(needle, text)

    def test_browsers_and_status_are_tools(self):
        names = {t["name"] for t in self.call("tools/list")["result"]["tools"]}
        self.assertTrue({"aishell_browsers", "aishell_status"} <= names)
        r = self.call("tools/call", {"name": "aishell_browsers", "arguments": {}})["result"]
        self.assertEqual(json.loads(r["content"][0]["text"]), {"browsers": BROWSERS})

    def test_every_browser_tool_takes_a_browser(self):
        for t in self.call("tools/list")["result"]["tools"]:
            if t["name"].startswith("browser_"):
                self.assertIn("browser", t["inputSchema"]["properties"], t["name"])

    def test_a_tool_call_without_a_browser_uses_the_default_one(self):
        mcp = aishell.Mcp(lambda cmd, timeout: self.sent.append(cmd) or {"ok": True}, browser="firefox")
        mcp.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": "browser_tabs", "arguments": {}}})
        mcp.handle({"jsonrpc": "2.0", "id": 2, "method": "tools/call", "params": {"name": "browser_tabs", "arguments": {"browser": "vivaldi"}}})
        self.assertEqual([c.get("browser") for c in self.sent], ["firefox", "vivaldi"])

    def test_resources_describe_the_bridge(self):
        uris = {x["uri"] for x in self.call("resources/list")["result"]["resources"]}
        self.assertEqual(uris, {"aishell://guide", "aishell://commands", "aishell://browsers"})
        guide = self.call("resources/read", {"uri": "aishell://guide"})["result"]["contents"][0]
        self.assertEqual(guide["mimeType"], "text/markdown")
        self.assertIn("browser_click", guide["text"])
        cmds = self.call("resources/read", {"uri": "aishell://commands"})["result"]["contents"][0]
        self.assertEqual(json.loads(cmds["text"]), json.loads(json.dumps(aishell.COMMANDS)))
        self.assertIn("error", self.call("resources/read", {"uri": "aishell://nope"}))

    def test_notifications_get_no_answer(self):
        self.assertIsNone(self.mcp.handle({"jsonrpc": "2.0", "method": "notifications/initialized"}))

    def test_every_command_is_a_tool_with_its_required_arguments(self):
        tools = {t["name"]: t for t in self.call("tools/list")["result"]["tools"]}
        self.assertEqual({n for n in tools if n.startswith("browser_")}, {"browser_" + c for c in aishell.COMMANDS})
        self.assertEqual(tools["browser_navigate"]["inputSchema"]["required"], ["url"])
        self.assertIn("selector", tools["browser_click"]["inputSchema"]["properties"])

    def test_a_tool_call_sends_the_command(self):
        r = self.call("tools/call", {"name": "browser_click", "arguments": {"text": "OK"}})
        self.assertRegex(self.sent[-1].pop("agent"), r"^an agent#")
        self.assertEqual(self.sent[-1], {"cmd": "click", "text": "OK"})
        self.assertFalse(r["result"]["isError"])

    def test_a_failed_command_is_an_error_result(self):
        r = self.call("tools/call", {"name": "browser_click", "arguments": {"selector": "#x"}})
        self.assertTrue(r["result"]["isError"])
        self.assertIn("not found", r["result"]["content"][0]["text"])

    def test_screenshots_come_back_as_images(self):
        r = self.call("tools/call", {"name": "browser_screenshot", "arguments": {}})
        self.assertEqual(r["result"]["content"][0], {"type": "image", "data": "AAAA", "mimeType": "image/png"})

    def test_an_upload_reads_the_files_and_sends_their_contents(self):
        d = Path(tempfile.mkdtemp(prefix="aishell-up-", dir=os.environ.get("TMPDIR")))
        try:
            (d / "cover.png").write_bytes(b"\x89PNG-bytes")
            r = self.call("tools/call", {"name": "browser_upload", "arguments": {"selector": "input[type=file]", "files": [str(d / "cover.png")]}})
            self.assertFalse(r["result"]["isError"])
            self.assertEqual(self.sent[-1]["files"], [{"name": "cover.png", "type": "image/png", "data": "iVBORy1ieXRlcw=="}])
        finally:
            shutil.rmtree(d)

    def test_an_upload_of_a_missing_file_is_refused_before_sending(self):
        r = self.call("tools/call", {"name": "browser_upload", "arguments": {"selector": "input", "files": ["/no/such/file.png"]}})
        self.assertTrue(r["result"]["isError"])
        self.assertIn("/no/such/file.png", r["result"]["content"][0]["text"])
        self.assertEqual(self.sent, [])

    def test_an_upload_over_the_limit_is_refused(self):
        d = Path(tempfile.mkdtemp(prefix="aishell-up-", dir=os.environ.get("TMPDIR")))
        try:
            (d / "a.bin").write_bytes(b"x" * 10)
            old, aishell.UPLOAD_LIMIT = aishell.UPLOAD_LIMIT, 5
            try:
                with self.assertRaises(ValueError):
                    aishell.attach_files({"cmd": "upload", "selector": "input", "files": [str(d / "a.bin")]})
            finally:
                aishell.UPLOAD_LIMIT = old
        finally:
            shutil.rmtree(d)

    def test_the_upload_tool_takes_a_list_of_paths(self):
        tools = {t["name"]: t for t in self.call("tools/list")["result"]["tools"]}
        self.assertEqual(tools["browser_upload"]["inputSchema"]["properties"]["files"]["type"], "array")
        self.assertEqual(tools["browser_upload"]["inputSchema"]["properties"]["files"]["items"], {"type": "string"})

    def test_unknown_tools_and_methods_are_errors(self):
        self.assertTrue(self.call("tools/call", {"name": "rm_rf", "arguments": {}})["result"]["isError"])
        self.assertEqual(self.call("nope")["error"]["code"], -32601)

    def test_the_stdio_loop_answers_line_by_line(self):
        out = io.StringIO()
        self.mcp.run(io.StringIO('{"jsonrpc":"2.0","id":7,"method":"ping"}\nnot json\n'), out)
        lines = [json.loads(x) for x in out.getvalue().splitlines()]
        self.assertEqual(lines[0], {"jsonrpc": "2.0", "id": 7, "result": {}})
        self.assertEqual(lines[1]["error"]["code"], -32700)


class TalkToolTests(unittest.TestCase):
    """Talks with online AIs over MCP (spec §5, §11)."""

    def setUp(self):
        self.timeouts = []
        self.mcp = aishell.Mcp(lambda cmd, timeout: self.timeouts.append((cmd["cmd"], timeout)) or {"ok": True},
                               status=lambda: {"ok": True, "version": aishell.VERSION, "browsers": BROWSERS})

    def call(self, name, args):
        return self.mcp.handle({"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": name, "arguments": args}})

    def test_given_a_long_wait_when_asking_then_the_bridge_waits_longer_than_the_browser(self):
        self.call("browser_ask", {"service": "bing", "prompt": "hi", "browser": "vivaldi"})
        self.call("browser_ask", {"talk": "t1", "prompt": "more", "wait": 300000, "browser": "vivaldi"})
        self.call("browser_talks", {"browser": "vivaldi"})
        self.assertEqual(self.timeouts, [("ask", 120), ("ask", 330.0), ("talks", 120)])

    def test_the_guide_explains_talks_and_the_reader(self):
        text = aishell.guide({"browsers": BROWSERS})
        for word in ("browser_ask", "browser_reader", "browser_talks", "jina", "bing"):
            self.assertIn(word, text)

    def test_given_an_unknown_service_then_the_bridge_refuses_it(self):
        self.assertEqual(aishell.validate({"cmd": "ask", "prompt": "x", "service": "copilot"}),
                         "ask: unknown service copilot (chatgpt, claude, gemini, google, bing, jina)")
        self.assertIsNone(aishell.validate({"cmd": "ask", "prompt": "x", "talk": "t1"}))


class OwnerAnswersTests(unittest.TestCase):
    """The owner's messages and the agent's name (spec §5.1)."""

    def call(self, result, name="browser_click", args=None, client="claude-code"):
        sent = []
        m = aishell.Mcp(lambda cmd, timeout: sent.append((cmd, timeout)) or result)
        if client is not None:
            m.handle({"id": 1, "method": "initialize", "params": {"clientInfo": {"name": client}}})
        out = m.handle({"id": 2, "method": "tools/call", "params": {"name": name, "arguments": args or {"text": "OK"}}})
        return out["result"], sent[0]

    def test_given_an_owner_message_then_it_follows_the_result(self):
        r, _ = self.call({"ok": True, "owner": ["not that one", "the other"]})
        self.assertEqual([c["text"] for c in r["content"]], [
            '{"ok": true}', "Message from the owner, written in the step log: not that one",
            "Message from the owner, written in the step log: the other"])
        self.assertFalse(r["isError"])

    def test_given_an_error_or_a_picture_then_the_message_still_arrives(self):
        r, _ = self.call({"error": "paused by the owner", "owner": ["wait"]})
        self.assertTrue(r["isError"])
        self.assertEqual(len(r["content"]), 2)
        r, _ = self.call({"ok": True, "png": "data:image/png;base64,AAAA", "owner": ["nice"]}, "browser_screenshot", {})
        self.assertEqual([c["type"] for c in r["content"]], ["image", "text"])

    def test_commands_carry_the_clients_name_and_an_id_of_their_own(self):
        _, (one, _) = self.call({"ok": True})
        _, (two, _) = self.call({"ok": True})
        self.assertRegex(one["agent"], r"^claude-code#[0-9a-f]{8}$")
        self.assertNotEqual(one["agent"], two["agent"])
        _, (bare, _) = self.call({"ok": True}, client=None)
        self.assertRegex(bare["agent"], r"^an agent#[0-9a-f]{8}$")

    def test_an_agent_cannot_take_another_name(self):
        _, (cmd, _) = self.call({"ok": True}, args={"text": "OK", "agent": "codex#1", "cmd": "close"})
        self.assertEqual(cmd["cmd"], "click")
        self.assertTrue(cmd["agent"].startswith("claude-code#"))

    def test_listen_may_take_as_long_as_it_asks(self):
        _, (cmd, timeout) = self.call({"ok": True, "value": {"messages": []}}, "browser_listen", {"wait": 240000, "say": "Which?"})
        self.assertEqual((cmd["cmd"], timeout), ("listen", 270))

    def test_the_guide_says_how_the_owner_answers(self):
        text = aishell.guide({})
        for word in ("browser_listen", "Message from the owner", "paused by the owner"):
            self.assertIn(word, text)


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
