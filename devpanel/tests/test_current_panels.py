"""The movies and recommend test configs run exactly the commands their own panels run today.

fixtures/movies-commands.json was recorded by driving movies' devpanel.py against its own ScriptedHost;
fixtures/recommend-*.txt are recommend's scripts under DEVPANEL_PRINT_ONLY=1 (repo root written /repo)."""
from __future__ import annotations

import plistlib
import shutil
import tempfile
import unittest
from pathlib import Path
from typing import Dict, List, Sequence, cast

from support import (FIXTURES, STAND_IN_ADB, UNLOCKED, ScriptedHost, adb, context, devicectl, fixture, press)

MOVIES = fixture("movies-commands.json")


class MoviesCommandsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)
        app = self.root / "ios/build/devpanel/Build/Products/Debug-iphoneos/Kinowo.app"
        app.mkdir(parents=True)
        with open(app / "Info.plist", "wb") as f:
            plistlib.dump({"CFBundleIdentifier": "dev.kinowo.Kinowo"}, f)

    def normal(self, cmd: Sequence[str]) -> List[str]:
        return [a.replace(str(self.root), "/repo") for a in cmd if not a.endswith(".json")]

    def assert_matches(self, button: str, host: ScriptedHost, **env: str) -> None:
        press(context(host, self.root, **env), "movies", button)
        actual: Dict[str, object] = {"ran": [self.normal(c) for c in host.ran],
                                     "captured": [self.normal(c) for c in host.captured]}
        if host.execed:
            actual["execed"] = {"dir": str(host.execed[0]).replace(str(self.root), "/repo"),
                                "cmd": self.normal(host.execed[1])}
        self.assertEqual(actual, MOVIES[button])

    def test_android(self) -> None:
        self.assert_matches("deploy-android", ScriptedHost(adb("SER device")), DEVPANEL_ADB=STAND_IN_ADB)

    def test_ios(self) -> None:
        devices = fixture("devicectl-list-devices.json")
        self.assert_matches("deploy-ios", ScriptedHost(devicectl(devices, [UNLOCKED])))

    def test_web_and_kill_web(self) -> None:
        for button in ("run-web", "kill-web"):
            with self.subTest(button):
                self.assert_matches(button, ScriptedHost(lambda cmd: (1, "")))


def printed(name: str) -> List[str]:
    """The command lines a recommend script printed (not its banner or the unlock-wait marker)."""
    lines = (FIXTURES / f"recommend-{name}.txt").read_text().splitlines()
    return [line for line in lines if not line.startswith(("▶", "wait_for"))]


class RecommendCommandsTest(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)

    def lines(self, cmds: List[List[str]]) -> List[str]:
        adb_words = f"{STAND_IN_ADB} -s SER "
        return [" ".join(c).replace(adb_words, "adb ").replace(str(self.root), "/repo") for c in cmds]

    def android(self, name: str, **env: str) -> None:
        host = ScriptedHost(adb("SER device"))
        rc, out = press(context(host, self.root, DEVPANEL_ADB=STAND_IN_ADB, **env), "recommend", "deploy-android")
        self.assertEqual(rc, 0, out)
        changing = [c for c in host.calls if "devices" not in c and "dumpsys" not in c]
        self.assertEqual(self.lines(changing), printed(name))
        self.assertTrue(all(d == self.root / "android" for d in host.run_dirs))

    def test_android_against_production(self) -> None:
        self.android("deploy-android")

    def test_android_against_a_local_server_reverses_the_port(self) -> None:
        self.android("deploy-android-localhost", FILMOWO_BASE_URL="http://localhost:9002")

    def test_the_base_url_defaults_without_overriding_the_callers(self) -> None:
        host = ScriptedHost(adb("SER device"))
        press(context(host, self.root, DEVPANEL_ADB=STAND_IN_ADB), "recommend", "deploy-android")
        self.assertEqual(host.exported.get("FILMOWO_BASE_URL"), "https://filmowo.kinowo.net")
        host = ScriptedHost(adb("SER device"))
        press(context(host, self.root, DEVPANEL_ADB=STAND_IN_ADB, FILMOWO_BASE_URL="http://x"),
              "recommend", "deploy-android")
        self.assertNotIn("FILMOWO_BASE_URL", host.exported)

    def test_android_tests(self) -> None:
        host = ScriptedHost()
        press(context(host, self.root), "recommend", "test-android")
        cwd, cmd = cast("tuple[Path, List[str]]", host.execed)
        self.assertEqual([f"cd {cwd} && {' '.join(cmd)}".replace(str(self.root), "/repo")], printed("test-android"))

    def test_ios(self) -> None:
        app = self.root / "ios/build/device/Build/Products/Debug-iphoneos/Filmowo.app"
        app.mkdir(parents=True)
        all_devices = fixture("devicectl-list-platforms.json")
        host = ScriptedHost(devicectl(all_devices))
        rc, out = press(context(host, self.root, FILMOWO_DEV_TEAM="<team>"), "recommend", "deploy-ios")
        self.assertEqual(rc, 0, out)
        expected = [line.replace("<udid-1>", "00000000-0000000000000000")
                    .replace("<udid-2>", "00000000-0000000000000001") for line in printed("deploy-ios")]
        self.assertEqual(self.lines(host.ran), expected)


if __name__ == "__main__":
    unittest.main()
