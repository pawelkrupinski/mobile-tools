"""The two iOS deploy shapes: one cabled phone that is waited for, and every device best-effort."""
from __future__ import annotations

import os
import plistlib
import shutil
import tempfile
import time
import unittest
from pathlib import Path
from typing import Sequence, Tuple

from support import (IPHONE_17, LOCKED_SINCE_BOOT, UNLOCKED, Reply, ScriptedHost, context, devicectl, fixture, press,
                     with_transports)

DEVICES = fixture("devicectl-list-devices.json")
ALL = fixture("devicectl-list-platforms.json")
WIFI, AWAY = "00000000-0000000000000000", "00000000-0000000000000001"


class RepoTest(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, self.root)

    def built_app(self, derived: str = "ios/build/devpanel", name: str = "Kinowo",
                  bundle_id: str = "dev.kinowo.Kinowo") -> Path:
        app = self.root / derived / f"Build/Products/Debug-iphoneos/{name}.app"
        app.mkdir(parents=True)
        with open(app / "Info.plist", "wb") as f:
            plistlib.dump({"CFBundleIdentifier": bundle_id}, f, fmt=plistlib.FMT_BINARY)
        return app


class CabledDeployTest(RepoTest):
    def test_builds_installs_and_launches_on_the_cabled_device(self) -> None:
        app = self.built_app(bundle_id="team.namespaced.Kinowo")
        host = ScriptedHost(devicectl(DEVICES, [UNLOCKED]))
        rc, out = press(context(host, self.root), "movies", "deploy-ios")
        self.assertEqual(rc, 0, out)
        self.assertIn(f"device: {IPHONE_17}", out)
        install, launch = host.captured[-2:]
        self.assertEqual(install, ["xcrun", "devicectl", "device", "install", "app", "--device", IPHONE_17, str(app)])
        self.assertEqual(launch, ["xcrun", "devicectl", "device", "process", "launch",
                                  "--device", IPHONE_17, "team.namespaced.Kinowo"])

    def test_no_reachable_device_fails_fast_instead_of_waiting(self) -> None:
        host = ScriptedHost(devicectl(with_transports(IPHONE_17=None, IPAD=None)))
        rc, out = press(context(host, self.root), "movies", "deploy-ios")
        self.assertEqual((rc, host.ran, host.sleeps), (1, [], 0))
        self.assertIn("No cabled iOS device found", out)

    def test_waits_for_first_unlock_before_building(self) -> None:
        self.built_app()
        host = ScriptedHost(devicectl(DEVICES, [LOCKED_SINCE_BOOT, UNLOCKED]))
        rc, out = press(context(host, self.root), "movies", "deploy-ios")
        self.assertEqual(rc, 0)
        self.assertLess(out.index("waiting for iPhone to be unlocked"), out.index("xcodebuild"))

    def test_build_without_an_app_fails(self) -> None:
        host = ScriptedHost(devicectl(DEVICES, [UNLOCKED]))
        rc, out = press(context(host, self.root), "movies", "deploy-ios")
        self.assertEqual(rc, 1)
        self.assertIn("build produced no .app", out)

    def test_a_failed_build_stops_there(self) -> None:
        other: Reply = lambda cmd: (65, "") if cmd[0] == "xcodebuild" else (0, "")
        host = ScriptedHost(devicectl(DEVICES, [UNLOCKED], other))
        rc, _ = press(context(host, self.root), "movies", "deploy-ios")
        self.assertEqual(rc, 65)
        self.assertNotIn("install", [word for cmd in host.captured for word in cmd])


class EveryDeviceDeployTest(RepoTest):
    def deploy(self, host: ScriptedHost, **env: str) -> Tuple[object, str]:
        return press(context(host, self.root, FILMOWO_DEV_TEAM="TEAM1", **env), "recommend", "deploy-ios")

    def app(self) -> Path:
        return self.built_app("ios/build/device", "Filmowo", "pl.filmowo.Filmowo")

    def test_installs_on_every_physical_device_and_never_a_simulator(self) -> None:
        self.app()
        host = ScriptedHost(devicectl(ALL))
        rc, out = self.deploy(host)
        self.assertEqual(rc, 0, out)
        installs = [c[c.index("--device") + 1] for c in host.ran if "install" in c]
        self.assertEqual(installs, [WIFI, AWAY])
        self.assertIn("installed on 2 device(s)", out)

    def test_one_failing_device_does_not_stop_the_rest(self) -> None:
        self.app()
        other: Reply = lambda cmd: (1, "") if "install" in cmd and WIFI in cmd else (0, "")
        rc, out = self.deploy(ScriptedHost(devicectl(ALL, other=other)))
        self.assertEqual(rc, 0, out)
        self.assertIn("not installed on: Device 0", out)

    def test_fails_when_no_device_took_it(self) -> None:
        self.app()
        other: Reply = lambda cmd: (1, "") if "install" in cmd else (0, "")
        rc, _ = self.deploy(ScriptedHost(devicectl(ALL, other=other)))
        self.assertEqual(rc, 1)

    def test_a_declined_launch_is_a_warning(self) -> None:
        self.app()
        other: Reply = lambda cmd: (1, "") if "launch" in cmd else (0, "")
        rc, out = self.deploy(ScriptedHost(devicectl(ALL, other=other)))
        self.assertEqual(rc, 0, out)
        self.assertIn("launch was declined", out)

    def test_the_udid_override_targets_one(self) -> None:
        self.app()
        host = ScriptedHost(devicectl(ALL))
        self.deploy(host, FILMOWO_IOS_UDID="ONE")
        self.assertEqual([c[c.index("--device") + 1] for c in host.ran if "install" in c], ["ONE"])

    def test_skips_the_build_when_no_source_is_newer_than_the_app(self) -> None:
        binary = self.app() / "Filmowo"
        binary.write_text("x")
        binary.chmod(0o755)
        source = self.root / "ios/Filmowo/App.swift"
        source.parent.mkdir(parents=True)
        source.write_text("x")
        os.utime(source, (time.time() - 100, time.time() - 100))
        host = ScriptedHost(devicectl(ALL))
        _, out = self.deploy(host)
        self.assertNotIn("xcodebuild", [c[0] for c in host.ran])
        self.assertIn("up to date", out)
        os.utime(source, (time.time() + 100, time.time() + 100))
        host = ScriptedHost(devicectl(ALL))
        self.deploy(host)
        self.assertEqual(host.ran[0][0], "xcodebuild")

    def test_the_team_falls_back_to_the_keychain_identity(self) -> None:
        self.app()

        def keychain(cmd: Sequence[str]) -> Tuple[int, str]:
            if cmd[:2] == ["security", "find-identity"]:
                return 0, '  1) ABC "Apple Development: someone@example.com (XYZ)"\n'
            if cmd[0] == "openssl":
                return 0, "subject=\n    organizationalUnitName      = TEAM9\n"
            return 0, ""
        host = ScriptedHost(devicectl(ALL, other=keychain))
        rc, out = press(context(host, self.root), "recommend", "deploy-ios")
        self.assertEqual(rc, 0, out)
        self.assertIn("DEVELOPMENT_TEAM=TEAM9", host.ran[0])
