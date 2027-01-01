"""One contract for the real files and the in-memory ones."""
from __future__ import annotations

import os
import signal
import tempfile
import unittest

from fakes import FakeFiles, FakeHost
from mobile_tools.live import SystemFiles, SystemHost, SystemRunner, checkout_root
from mobile_tools.system import TIMED_OUT, Command, Files, Group, Host, Stream, text_of


class FilesContract(unittest.TestCase):
    def check(self, files: Files, root: str) -> None:
        path = f"{root}/a/b.txt"
        files.write_text(path, "one")
        self.assertEqual("one", text_of(files, path))
        self.assertEqual("", text_of(files, f"{root}/missing"))
        self.assertTrue(files.is_directory(f"{root}/a"))
        self.assertEqual([path], files.matching(root, "*/*.txt"))
        files.copy_tree(f"{root}/a", f"{root}/c")
        self.assertEqual([path, f"{root}/c/b.txt"], files.under(root))
        files.remove(path)
        files.remove_tree(f"{root}/c")
        self.assertEqual([], files.under(root))

    def test_system(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            self.check(SystemFiles(), os.path.realpath(root))

    def test_in_memory(self) -> None:
        self.check(FakeFiles(), "/repo")

    def test_a_key_is_written_where_only_its_owner_reads(self) -> None:
        files = SystemFiles()
        directory = files.private_directory()
        self.addCleanup(files.remove_tree, directory)
        files.write_text(f"{directory}/key", "k")
        self.assertEqual((0o700, 0o600), (os.stat(directory).st_mode & 0o777, os.stat(f"{directory}/key").st_mode & 0o777))


class HostContract(unittest.TestCase):
    def check(self, host: Host, path: str) -> None:
        held = host.try_lock(path)
        assert held is not None
        self.assertIsNone(host.try_lock(path))
        held.release()
        again = host.try_lock(path)
        assert again is not None
        again.release()
        started = host.monotonic()
        host.sleep(0.01)
        self.assertGreater(host.monotonic(), started)
        self.assertIsNone(host.interrupted())

    def test_system(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            self.check(SystemHost(), f"{root}/deeper/lock")

    def test_in_memory(self) -> None:
        self.check(FakeHost(), "/repo/lock")


class CheckoutRootTest(unittest.TestCase):
    def test_the_nearest_directory_holding_the_marker_else_the_start(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            deep = f"{root}/a/b"
            os.makedirs(deep)
            self.assertEqual(deep, checkout_root(deep, "no-such-marker.toml"))
            for marked in (root, f"{root}/a"):
                SystemFiles().write_text(f"{marked}/marker.toml", "")
                self.assertEqual(marked, checkout_root(deep, "marker.toml"))


class RunnerTest(unittest.TestCase):
    def test_captures_and_reports_a_missing_program(self) -> None:
        runner = SystemRunner()
        self.assertEqual("hi\n", runner.run(Command(["echo", "hi"], ".", Stream.CAPTURED)).output)
        self.assertEqual(127, runner.run(Command(["no-such-program-here"], ".", Stream.CAPTURED)).code)

    def test_an_answer_is_standard_output_alone(self) -> None:
        both = ["sh", "-c", "echo answer; echo noise >&2"]
        runner = SystemRunner()
        self.assertEqual("answer\n", runner.run(Command(both, ".", Stream.ANSWER)).output)
        self.assertIn("noise", runner.run(Command(both, ".", Stream.CAPTURED)).output)

    def test_a_signal_to_a_child_in_its_own_group_reaches_what_it_started(self) -> None:
        with tempfile.TemporaryDirectory() as root:
            log = f"{root}/log"
            child = SystemRunner().start(Command(["sh", "-c", "sleep 30 & echo $!; wait"], root, log=log,
                                                 group=Group.OWN))
            while not text_of(SystemFiles(), log).strip():
                SystemHost().sleep(0.02)
            grandchild = int(text_of(SystemFiles(), log))
            child.send_signal(signal.SIGTERM)
            self.assertEqual(-signal.SIGTERM, child.wait_up_to(10))
            deadline = SystemHost().monotonic() + 10
            while SystemRunner().run(Command(["kill", "-0", str(grandchild)], root, Stream.CAPTURED)).code == 0:
                self.assertLess(SystemHost().monotonic(), deadline, "the grandchild is still running")
                SystemHost().sleep(0.02)

    def test_a_command_that_outlasts_its_time_is_ended(self) -> None:
        done = SystemRunner().run(Command(["sleep", "30"], ".", Stream.ANSWER, timeout=0.2))
        self.assertEqual(TIMED_OUT, done.code)
