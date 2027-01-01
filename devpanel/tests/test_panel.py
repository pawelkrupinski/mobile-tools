"""The Swift panel: built from a config by build.sh, self-tested for real, and never launched."""
from __future__ import annotations

import os
import plistlib
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from support import CONFIGS, TESTS

DEVPANEL = TESTS.parent


@unittest.skipUnless(sys.platform == "darwin" and shutil.which("swiftc"), "needs macOS and swiftc: the panel is an AppKit app")
class BuildTest(unittest.TestCase):
    def test_builds_self_tests_and_bakes_the_product_in(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            for name in ("movies", "recommend"):
                folder = Path(tmp) / name
                folder.mkdir()
                shutil.copy(CONFIGS / f"{name}.json", folder / "devpanel.json")
            build = subprocess.run(["bash", str(DEVPANEL / "build.sh"), f"{tmp}/movies/devpanel.json", "--no-open"],
                                   capture_output=True, text=True, timeout=400)
            self.assertEqual(build.returncode, 0, build.stdout + build.stderr)
            self.assertIn("SELFTEST_OK", build.stdout)
            services = subprocess.run([f"{tmp}/movies/build/DevPanel.app/Contents/MacOS/DevPanel"],
                                      env={**os.environ, "DEVPANEL_SELFTEST": "1",
                                           "DEVPANEL_SELFTEST_RUNNER": str(DEVPANEL / "scripts/devpanel.py"),
                                           "DEVPANEL_SELFTEST_CONFIG": str(CONFIGS / "services.json")},
                                      capture_output=True, text=True, timeout=120)
            self.assertEqual(services.returncode, 0, services.stdout + services.stderr)
            with open(f"{tmp}/movies/build/DevPanel.app/Contents/Info.plist", "rb") as handle:
                info = plistlib.load(handle)
            self.assertEqual(info["CFBundleIdentifier"], "dev.kinowo.DevPanel")
            self.assertEqual(Path(info["DevPanelConfig"]).resolve(), Path(f"{tmp}/movies/devpanel.json").resolve())
            self.assertEqual(Path(info["DevPanelRunner"]), DEVPANEL / "scripts/devpanel.py")


class ScriptTest(unittest.TestCase):
    def test_shell_scripts_parse(self) -> None:
        for script in ("build.sh", "test.sh"):
            with self.subTest(script):
                self.assertEqual(subprocess.run(["bash", "-n", str(DEVPANEL / script)]).returncode, 0)
