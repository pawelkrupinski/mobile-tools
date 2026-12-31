"""devtest [class-or-package] [gradle words...]: instrumented tests with the setup traps handled: adb found under the SDK,
a fresh worktree given its local.properties, a missing device said plainly, and the product's debug suffix flag so a
test install never collides with a release-signed app."""
from __future__ import annotations

from typing import List, Sequence

from mobile_tools.context import Context
from mobile_tools.system import Command, Stream

DEFAULT_SDK = "/opt/homebrew/share/android-commandlinetools"


def sdk_directory(context: Context) -> str:
    environment = context.environment
    return environment.get("ANDROID_SDK_ROOT") or environment.get("ANDROID_HOME") or DEFAULT_SDK


def gradle_words(context: Context, arguments: Sequence[str]) -> List[str]:
    android = context.config.android
    words = ["./gradlew", android.test_task, *([android.debug_flag] if android.debug_flag else [])]
    for argument in arguments:
        runner_argument = f"-Pandroid.testInstrumentationRunnerArguments.class={argument}"
        words.append(argument if argument.startswith("-") else runner_argument)
    return words


def run(context: Context, arguments: Sequence[str]) -> int:
    sdk = sdk_directory(context)
    adb = f"{sdk}/platform-tools/adb"
    directory = f"{context.root}/{context.config.android.directory}"
    if not context.files.is_file(adb):
        print(f"devtest: no adb under {sdk}/platform-tools -- set ANDROID_HOME")
        return 1
    if not context.files.is_file(f"{directory}/local.properties"):
        context.files.write_text(f"{directory}/local.properties", f"sdk.dir={sdk}\n")
    if context.runner.run(Command([adb, "get-state"], directory, Stream.CAPTURED)).code != 0:
        print("devtest: no device. Start an emulator or connect a phone (check: adb devices).")
        return 1
    path = {"PATH": f"{sdk}/platform-tools:{context.environment.get('PATH', '/usr/bin:/bin')}"}
    return context.runner.run(Command(gradle_words(context, arguments), directory, environment=path)).code
