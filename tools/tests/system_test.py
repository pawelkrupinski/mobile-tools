"""One contract for the real files and the in-memory ones."""
from __future__ import annotations

import os
import tempfile
import unittest

from fakes import FakeFiles
from mobile_tools.system import Command, Files, Stream, SystemFiles, SystemRunner, text_of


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


class RunnerTest(unittest.TestCase):
    def test_captures_and_reports_a_missing_program(self) -> None:
        runner = SystemRunner()
        self.assertEqual("hi\n", runner.run(Command(["echo", "hi"], ".", Stream.CAPTURED)).output)
        self.assertEqual(127, runner.run(Command(["no-such-program-here"], ".", Stream.CAPTURED)).code)
