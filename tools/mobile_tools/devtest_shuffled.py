"""devtest-shuffled <seed> [gradle words...]: every instrumented test class ALONE, in the seed's order, each on a fresh
install. A failing class's Gradle report is kept under app/build/order-independence/<class>/."""
from __future__ import annotations

import posixpath
from functools import partial
from itertools import filterfalse
from typing import Dict, List, Mapping, Sequence

from mobile_tools import devtest
from mobile_tools.context import Context
from mobile_tools.seeded_order import Outcome, report, seeded_order
from mobile_tools.system import text_of

REPORTS = (("build/reports/androidTests/connected", "reports"),
           ("build/outputs/androidTest-results/connected", "results"))


def test_classes(sources: str, texts: Mapping[str, str]) -> List[str]:
    """Every Kotlin file with a JUnit @Test, as a class name (one top-level test class a file)."""
    return [posixpath.relpath(path, sources)[:-len(".kt")].replace("/", ".")
            for path, text in texts.items() if path.endswith(".kt") and "@Test" in text]


def _sources(context: Context, sources: str) -> Dict[str, str]:
    return {path: text_of(context.files, path) for path in context.files.under(sources)}


def _passes_alone(context: Context, words: Sequence[str], test_class: str) -> bool:
    print(f"::group::{test_class}", flush=True)
    passed = devtest.run(context, [test_class, *words]) == 0
    print("::endgroup::", flush=True)
    if not passed:
        _keep_report(context, test_class)
    return passed


def _keep_report(context: Context, test_class: str) -> None:
    app = f"{context.root}/{context.config.android.directory}/app"
    for source, name in REPORTS:
        if context.files.is_directory(f"{app}/{source}"):
            context.files.copy_tree(f"{app}/{source}", f"{app}/build/order-independence/{test_class}/{name}")


def _none(android: str) -> int:
    print(f"devtest-shuffled: no androidTest classes under {android}")
    return 1


def _shuffle(context: Context, seed: str, words: Sequence[str]) -> int:
    android = f"{context.root}/{context.config.android.directory}"
    sources = f"{android}/{context.config.android.test_sources}"
    ordered = seeded_order(seed, test_classes(sources, _sources(context, sources)))
    if not ordered:
        return _none(android)
    print(f"devtest-shuffled: seed {seed} -- {len(ordered)} classes, each alone", flush=True)
    context.files.remove_tree(f"{android}/app/build/order-independence")
    failed = list(filterfalse(partial(_passes_alone, context, words), ordered))
    return report(context, Outcome("devtest-shuffled", seed, len(ordered), failed))


def _usage() -> int:
    print("usage: devtest-shuffled <seed> [gradle words...]")
    return 2


def run(context: Context, arguments: Sequence[str]) -> int:
    return _shuffle(context, arguments[0], arguments[1:]) if arguments else _usage()
