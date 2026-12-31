"""Command and port actions, the mock-server variants, signing config and the config reader."""
from __future__ import annotations

import dataclasses
import json
import os
import plistlib
import shutil
import signal
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from pathlib import Path
from typing import Callable, Dict, List, Sequence, Tuple, cast

from support import (CONFIGS, STAND_IN_ADB, TESTS, UNLOCKED, Json, ScriptedHost, adb, captured_output, context,
                     devicectl, fixture)
import config
import devpanel
import host as host_module
import processes
import relay

SCRIPT = TESTS.parent / "scripts/devpanel.py"
DEVICES = fixture("devicectl-list-devices.json")
LISTENING: Tuple[int, str] = (0, "4242\n")

EXAMPLE: Json = {
    "name": "example", "header": "example dev", "display_name": "Example DevPanel",
    "bundle_id": "com.example.DevPanel", "repo_root": "..",
    "consoles": [{"id": "device", "title": "Device output"}, {"id": "server", "title": "Server"}],
    "buttons": [
        {"id": "android", "title": "Android", "subtitle": "s", "console": "device",
         "action": {"kind": "android", "dir": "app", "command": ["./gradlew", "assembleReleaseFast"],
                    "env": {"STORE_FILE": "{home}/.android/debug.keystore"},
                    "install": {"apk": "a.apk", "app_id": "com.example", "component": "com.example/.Main"}},
         "variants": [{"id": "mock", "title": "Against mock", "override": {
             "command": ["./gradlew", "assembleDebug"], "requires_port": 8765,
             "install": {"apk": "d.apk", "app_id": "com.example.debug", "component": "com.example.debug/com.example.Main",
                         "restart": True, "reverse_port": 8765,
                         "launch_extras": {"API": "http://127.0.0.1:8765"}}}}]},
        {"id": "ios", "title": "iOS", "subtitle": "s", "console": "device",
         "action": {"kind": "ios", "project": "ios/E.xcodeproj", "scheme": "E", "derived_data": "ios/build",
                    "team": {"env": "EXAMPLE_TEAM", "local_key": "ios_team_id"},
                    "build_args": ["DEVELOPMENT_TEAM={team}"]},
         "variants": [{"id": "mock", "title": "Against mock", "override": {
             "requires_port": 8765, "restart": True, "launch_env": {"API": "http://{lan_ip}:8765"}}}]},
        {"id": "server", "title": "Mock server", "subtitle": "s", "console": "server",
         "action": {"kind": "command", "dir": "mobile", "command": ["python3", "server.py"],
                    "free_port": 8765, "lan_relay": 8765}},
    ],
}


class ExampleTest(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)

    def press(self, host: ScriptedHost, button: str, variant: str = "", **env: str) -> Tuple[object, str]:
        cfg = config.parse(EXAMPLE)
        ctx = context(host, self.root, self.root, DEVPANEL_ADB=STAND_IN_ADB, **env)
        return captured_output(lambda: devpanel.run_button(ctx, cfg, button, variant))

    def app(self) -> None:
        app = self.root / "ios/build/Build/Products/Debug-iphoneos/E.app"
        app.mkdir(parents=True)
        with open(app / "Info.plist", "wb") as f:
            plistlib.dump({"CFBundleIdentifier": "com.example"}, f)


class SigningTest(ExampleTest):
    def test_no_team_says_not_configured_before_touching_a_device(self) -> None:
        host = ScriptedHost()
        rc, out = self.press(host, "ios")
        self.assertEqual((rc, host.ran, host.captured), (1, [], []))
        self.assertIn("iOS signing is not configured", out)
        self.assertIn(str(self.root / "devpanel.local.json"), out)
        self.assertIn("EXAMPLE_TEAM", out)

    def test_the_team_comes_from_the_local_file(self) -> None:
        (self.root / "devpanel.local.json").write_text('{"ios_team_id": "LOCAL1"}')
        self.app()
        host = ScriptedHost(devicectl(DEVICES, [UNLOCKED]))
        rc, out = self.press(host, "ios")
        self.assertEqual(rc, 0, out)
        self.assertIn("DEVELOPMENT_TEAM=LOCAL1", host.ran[0])

    def test_forced_env_reaches_the_build(self) -> None:
        host = ScriptedHost(adb("SER device"))
        self.press(host, "android", STORE_FILE="/elsewhere")
        self.assertEqual(host.exported["STORE_FILE"], f"{Path.home()}/.android/debug.keystore")


class MockVariantTest(ExampleTest):
    def test_android_needs_the_mock_server_running(self) -> None:
        host = ScriptedHost(adb("SER device"))
        rc, out = self.press(host, "android", "mock")
        self.assertEqual((rc, host.ran), (1, []))
        self.assertIn("start the mock server first", out)

    def test_android_reverses_the_port_and_launches_the_test_build_with_the_url(self) -> None:
        base = adb("SER device")
        host = ScriptedHost(lambda cmd: LISTENING if cmd[0] == "lsof" else base(cmd))
        rc, out = self.press(host, "android", "mock")
        self.assertEqual(rc, 0, out)
        tails = [c[3:] if c[0] == STAND_IN_ADB else c for c in host.ran]
        self.assertEqual(tails, [["./gradlew", "assembleDebug"], ["reverse", "tcp:8765", "tcp:8765"],
                                 ["shell", "am", "start", "-S", "-n", "com.example.debug/com.example.Main",
                                  "--es", "API", "http://127.0.0.1:8765"]])

    def test_ios_launches_with_the_macs_lan_address(self) -> None:
        (self.root / "devpanel.local.json").write_text('{"ios_team_id": "T"}')
        self.app()
        host = ScriptedHost(devicectl(DEVICES, [UNLOCKED], lambda c: LISTENING if c[0] == "lsof" else (0, "")))
        rc, out = self.press(host, "ios", "mock")
        self.assertEqual(rc, 0, out)
        launch = host.captured[-1]
        self.assertIn("--terminate-existing", launch)
        env = json.loads(launch[launch.index("--environment-variables") + 1])
        self.assertEqual(env, {"API": "http://192.168.1.20:8765"})

    def test_ios_without_a_lan_address_fails(self) -> None:
        (self.root / "devpanel.local.json").write_text('{"ios_team_id": "T"}')
        host = ScriptedHost(lambda c: LISTENING if c[0] == "lsof" else (0, ""), lan_ip="")
        rc, out = self.press(host, "ios", "mock")
        self.assertEqual((rc, host.ran), (1, []))
        self.assertIn("no LAN address", out)

    def test_the_plain_press_never_passes_the_mock_url(self) -> None:
        host = ScriptedHost(adb("SER device"))
        self.press(host, "android")
        self.assertNotIn("--es", [w for c in host.ran for w in c])


class SourceGuardTest(ExampleTest):
    """A mock variant whose app does not read the address yet must not quietly run against a real server."""

    def guarded(self) -> Tuple[ScriptedHost, object, str]:
        raw = cast(Json, json.loads(json.dumps(EXAMPLE)))
        override = cast(List[Dict[str, List[Dict[str, Json]]]], raw["buttons"])[0]["variants"][0]["override"]
        override["requires_source"] = {"path": "app/src/debug", "text": "API_HOOK"}
        base = adb("SER device")
        host = ScriptedHost(lambda cmd: LISTENING if cmd[0] == "lsof" else base(cmd))
        ctx = context(host, self.root, self.root, DEVPANEL_ADB=STAND_IN_ADB)
        rc, out = captured_output(lambda: devpanel.run_button(ctx, config.parse(raw), "android", "mock"))
        return host, rc, out

    def test_without_the_hook_nothing_is_built(self) -> None:
        host, rc, out = self.guarded()
        self.assertEqual((rc, host.ran), (1, []))
        self.assertIn("API_HOOK", out)

    def test_with_the_hook_it_runs(self) -> None:
        hook = self.root / "app/src/debug/java/Hooks.kt"
        hook.parent.mkdir(parents=True)
        hook.write_text('read("API_HOOK")')
        _, rc, out = self.guarded()
        self.assertEqual(rc, 0, out)


class InstallRecoveryTest(ExampleTest):
    def test_a_differently_signed_install_is_removed_and_retried(self) -> None:
        replies = [(1, "Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE]"), (0, "Success")]
        host = ScriptedHost(adb("SER device", install=replies))
        rc, out = self.press(host, "android")
        self.assertEqual(rc, 0, out)
        self.assertIn([STAND_IN_ADB, "-s", "SER", "uninstall", "com.example"], host.ran)

    def test_any_other_install_failure_is_reported(self) -> None:
        host = ScriptedHost(adb("SER device", install=[(1, "Failure [INSUFFICIENT_STORAGE]")]))
        rc, out = self.press(host, "android")
        self.assertEqual(rc, 1)
        self.assertIn("INSUFFICIENT_STORAGE", out)
        self.assertNotIn("am", [w for c in host.ran for w in c])


class CommandTest(ExampleTest):
    def test_a_relayed_server_frees_the_port_and_serves_the_lan(self) -> None:
        host = ScriptedHost(lambda cmd: (1, ""))
        self.press(host, "server")
        self.assertIn(["lsof", "-ti", "tcp:8765", "-sTCP:LISTEN"], host.captured)
        self.assertEqual(host.relayed, (self.root / "mobile", ["python3", "server.py"], "192.168.1.20", 8765))

    def test_without_a_lan_address_the_server_runs_plainly(self) -> None:
        host = ScriptedHost(lambda cmd: (1, ""), lan_ip="")
        _, out = self.press(host, "server")
        self.assertIsNone(host.relayed)
        self.assertEqual(host.execed, (self.root / "mobile", ["python3", "server.py"]))
        self.assertIn("no LAN address", out)

    def test_placeholders_name_the_checkout_and_the_config_folder(self) -> None:
        raw = cast(Json, json.loads(json.dumps(EXAMPLE)))
        cast(List[Dict[str, Json]], raw["buttons"])[2]["action"]["command"] = ["x", "{repo}/a", "{config_dir}/b", "{n}"]
        cfg, host = config.parse(raw), ScriptedHost(lambda cmd: (1, ""), lan_ip="")
        captured_output(lambda: devpanel.run_button(context(host, Path("/r"), Path("/c")), cfg, "server"))
        self.assertEqual(cast("tuple[Path, List[str]]", host.execed)[1], ["x", "/r/a", "/c/b", "{n}"])

    def test_unknown_button_and_variant(self) -> None:
        for button, variant in (("bogus", ""), ("server", "mock")):
            rc, _ = self.press(ScriptedHost(), button, variant)
            self.assertEqual(rc, 2)


class ConfigTest(unittest.TestCase):
    def broken(self, change: Callable[[Json], None], message: str) -> None:
        raw = cast(Json, json.loads(json.dumps(EXAMPLE)))
        change(raw)
        with self.assertRaisesRegex(config.ConfigError, message):
            config.parse(raw)

    def test_mistakes_are_named(self) -> None:
        def buttons(raw: Json) -> List[Dict[str, object]]:
            return cast(List[Dict[str, object]], raw["buttons"])
        self.broken(lambda r: r.update(nmae="x"), "nmae")
        self.broken(lambda r: r.__delitem__("bundle_id"), "bundle_id")
        self.broken(lambda r: buttons(r)[0].update(console="gone"), "gone")
        self.broken(lambda r: buttons(r)[1].update(id="android"), "twice")
        self.broken(lambda r: cast(Dict[str, object], buttons(r)[2]["action"]).update(kind="teleport"), "teleport")
        self.broken(lambda r: cast(Dict[str, object], buttons(r)[2]["action"]).update(free_port="x"), "free_port")

    def test_the_checked_in_configs_load(self) -> None:
        for path in sorted(CONFIGS.glob("*.json")):
            self.assertTrue(config.load(path).buttons, path.name)


class CliTest(unittest.TestCase):
    def cli(self, *args: str) -> "subprocess.CompletedProcess[str]":
        return subprocess.run([sys.executable, "-B", str(SCRIPT), *args], capture_output=True, text=True, timeout=30)

    def test_unknown_button_prints_usage(self) -> None:
        p = self.cli(str(CONFIGS / "movies.json"), "bogus")
        self.assertEqual(p.returncode, 2)
        self.assertIn("deploy-ios", p.stderr)

    def test_a_missing_config_is_reported_not_traced(self) -> None:
        p = self.cli("/no/such.json", "x")
        self.assertEqual(p.returncode, 2)
        self.assertNotIn("Traceback", p.stderr)

    def test_dev_tool_path_appends_existing_dirs_once(self) -> None:
        path = host_module.with_dev_tool_path({"PATH": "/usr/bin:/usr/local/bin"})["PATH"].split(":")
        self.assertEqual(path[:2], ["/usr/bin", "/usr/local/bin"])
        self.assertEqual(len(path), len(set(path)))

    def test_worktree_override(self) -> None:
        cfg = config.load(CONFIGS / "movies.json")
        self.assertEqual(devpanel.repo_root({"DEVPANEL_REPO_ROOT": "/tmp/wt"}, Path("/a/b/c"), cfg), Path("/tmp/wt"))
        self.assertEqual(devpanel.repo_root({}, Path("/a/b/c"), cfg), Path("/a"))


def wait_until(predicate: Callable[[], object], timeout: float = 60.0) -> bool:
    """Generous: it only waits this long when it fails, and a loaded laptop starts a process in seconds, not milliseconds."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        if predicate():
            return True
        time.sleep(0.1)
    return False


def free_tcp_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return cast(int, s.getsockname()[1])


class Echo(socketserver.BaseRequestHandler):
    def handle(self) -> None:
        sock = cast(socket.socket, self.request)
        sock.sendall(b"echo:" + sock.recv(100))


class RealProcessTest(unittest.TestCase):
    def test_free_port_kills_a_listener(self) -> None:
        port = free_tcp_port()
        server = subprocess.Popen([sys.executable, "-m", "http.server", str(port), "--bind", "127.0.0.1"],
                                  stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        self.addCleanup(server.kill)
        real = host_module.Host()
        listening = lambda: real.capture(["lsof", "-ti", f"tcp:{port}", "-sTCP:LISTEN"])[1].strip()
        self.assertTrue(wait_until(listening), "test server never listened")
        captured_output(lambda: processes.free_port(dataclasses.replace(context(ScriptedHost()), host=real), port))
        self.assertEqual(listening(), "")

    def test_the_relay_carries_bytes_while_the_command_runs_and_returns_its_code(self) -> None:
        target = socketserver.TCPServer(("127.0.0.1", 0), Echo)
        self.addCleanup(target.server_close)
        self.addCleanup(target.shutdown)
        threading.Thread(target=target.serve_forever, daemon=True).start()
        port = free_tcp_port()
        answers: List[bytes] = []

        def client() -> None:
            def connect() -> bool:
                try:
                    with socket.create_connection(("127.0.0.1", port), timeout=2) as s:
                        s.sendall(b"hi")
                        answers.append(s.recv(100))
                    return True
                except OSError:
                    return False
            wait_until(connect)
        asker = threading.Thread(target=client)
        asker.start()
        command: Sequence[str] = [sys.executable, "-c", "import time; time.sleep(2); raise SystemExit(3)"]
        rc = relay.run(Path("/"), command, "127.0.0.1", port, target.server_address[1])
        asker.join(5)
        self.assertEqual((rc, answers), (3, [b"echo:hi"]))


    def test_stopping_the_relay_alone_stops_its_server_too(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            pid_file = Path(tmp) / "pid"
            server = f"import os, time; open({str(pid_file)!r}, 'w').write(str(os.getpid())); time.sleep(30)"
            runner = (f"import sys; sys.path.insert(0, {str(SCRIPT.parent)!r}); import relay; from pathlib import Path; "
                      f"relay.run(Path('/'), [sys.executable, '-c', {server!r}], '127.0.0.1', {free_tcp_port()}, 1)")
            parent = subprocess.Popen([sys.executable, "-B", "-c", runner], stdout=subprocess.DEVNULL)
            self.addCleanup(parent.kill)
            self.assertTrue(wait_until(lambda: pid_file.exists() and pid_file.read_text()))
            child = int(pid_file.read_text())
            parent.terminate()
            parent.wait(5)
            gone = wait_until(lambda: subprocess.run(["ps", "-p", str(child)], capture_output=True).returncode != 0)
            if not gone:
                os.kill(child, signal.SIGKILL)
            self.assertTrue(gone, "the server outlived the Stop")


if __name__ == "__main__":
    unittest.main()
