from __future__ import annotations

import unittest

from mobile_tools import avd
from mobile_tools.config import Emulator

IMAGE = "system-images;android-36;google_apis;arm64-v8a"


def wanted(animations: str = "off", width: int = 1080, name: str = "app-tests") -> Emulator:
    return Emulator(avd=name, system_image=IMAGE, width=width, animations=animations)


class ConfiguredTest(unittest.TestCase):
    def test_the_avd_is_made_from_the_image_and_the_screen(self) -> None:
        ini = avd.config_ini(wanted(width=1344)).splitlines()
        for line in ("image.sysdir.1=system-images/android-36/google_apis/arm64-v8a/", "hw.cpu.arch=arm64",
                     "hw.cpu.ncore=2", "hw.lcd.width=1344", "target=android-36"):
            self.assertIn(line, ini)

    def test_a_name_that_leaves_the_avd_directory_or_an_unknown_word_is_refused(self) -> None:
        for bad in (wanted(name="../x"), wanted(name=""), wanted(animations="yes")):
            with self.assertRaises(avd.Unusable):
                avd.checked(bad)
        for name in ("android-36", "system-images;..;google_apis;arm64-v8a", "system-images;a;b;mips"):
            with self.assertRaises(avd.Unusable):
                avd.image_of(name)


class JudgedTest(unittest.TestCase):
    def test_only_this_tools_avd_is_ever_rebuilt(self) -> None:
        stamp = avd.stamp(wanted(), "37.3.10", "7")
        judged = [avd.judge(avd.Found(exists, mark, snapshot), stamp) for exists, mark, snapshot in
                  ((False, "", False), (True, "", True), (True, stamp, True), (True, stamp, False),
                   (True, avd.MARK + "\n", True))]
        self.assertEqual([avd.State.ABSENT, avd.State.FOREIGN, avd.State.READY, avd.State.STALE, avd.State.STALE],
                         judged)

    def test_a_newer_emulator_or_image_or_another_screen_is_stale_and_named(self) -> None:
        saved = avd.Found(True, avd.stamp(wanted(), "37.3.10", "7"), True)
        for now, named in ((avd.stamp(wanted(), "38.0.0", "7"), "emulator"), (avd.stamp(wanted(), "37.3.10", "8"), "image"),
                           (avd.stamp(wanted(width=720), "37.3.10", "7"), "hw.lcd.width")):
            self.assertEqual(avd.State.STALE, avd.judge(saved, now))
            self.assertEqual(f"changed since it was saved: {named}", avd.why_stale(saved, now))

    def test_the_revision_is_read_from_source_properties(self) -> None:
        self.assertEqual("37.3.10", avd.revision("Pkg.UserSrc=false\nPkg.Revision=37.3.10\nPkg.Path=emulator\n"))
        self.assertEqual("unknown", avd.revision(""))


class WordsTest(unittest.TestCase):
    def test_a_run_writes_nothing_and_must_load_the_state(self) -> None:
        words = avd.load_words("app", 5600)
        for flag in ("-read-only", "-force-snapshot-load", "-no-snapshot-save", "-no-window"):
            self.assertIn(flag, words)
        self.assertNotIn("-read-only", avd.boot_words("app", 5600))
        self.assertIn("-no-snapshot-load", avd.boot_words("app", 5600))

    def test_a_listed_emulators_port_is_not_tried(self) -> None:
        ports = avd.port_candidates("List of devices attached\nemulator-5600\tdevice\nemulator-5604\toffline\n")
        self.assertEqual([5602, 5606], ports[:2])


class CalmTest(unittest.TestCase):
    def test_two_quiet_windows_in_a_row(self) -> None:
        self.assertFalse(avd.is_calm([]))
        self.assertFalse(avd.is_calm([10.0, 10.1]))
        self.assertTrue(avd.is_calm([0.0, 20.0, 21.0, 22.0]))
        self.assertFalse(avd.is_calm([0.0, 1.0, 11.0, 12.0]))

    def test_ps_time(self) -> None:
        self.assertEqual(3723.5, avd.processor_seconds(" 1:02:03.50\n"))

    def test_the_clock(self) -> None:
        self.assertEqual(3.0, avd.clock_skew(103.0, "100\n"))
        self.assertIsNone(avd.clock_skew(103.0, ""))


class HolderTest(unittest.TestCase):
    def test_the_record_reads_back(self) -> None:
        holder = avd.Holder(7, "app for /a b", 8, 5600, "app")
        self.assertEqual(holder, avd.holder_of(holder.text()))
        self.assertIsNone(avd.holder_of(""))

    def test_only_the_process_that_is_still_that_emulator_is_the_holders(self) -> None:
        holder = avd.Holder(7, "x", 8, 5600, "app")
        self.assertTrue(avd.is_the_holders(holder, "/sdk/qemu-system-aarch64-headless -avd app -port 5600 -read-only"))
        for other in ("/sdk/qemu-system-aarch64-headless -avd other -port 5600", "vim -port 56000 -avd app", ""):
            self.assertFalse(avd.is_the_holders(holder, other))

    def test_a_running_emulator_of_the_avd(self) -> None:
        processes = ["12 /sdk/qemu-system-aarch64 -avd app -port 5554"]
        self.assertTrue(avd.runs_avd(processes, "app"))
        self.assertFalse(avd.runs_avd(processes, "ap"))
