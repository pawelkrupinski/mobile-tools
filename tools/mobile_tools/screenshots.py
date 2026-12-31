"""screenshots <ios|android>: run the product's StoreScreenshot UI test on each listing device, gather its PNGs under
build/store-screenshots/ and refuse a set the store would refuse (no shot, or a size it does not take). The screens to
walk are the app test's own; choosing among candidate sets is not here yet. Nothing is uploaded."""
from __future__ import annotations

import struct
from functools import partial
from typing import Callable, Dict, List, Mapping, Sequence, Tuple

from mobile_tools import devtest
from mobile_tools.context import NOT_CONFIGURED, Context
from mobile_tools.system import Command

OUTPUT = "build/store-screenshots"
APP_STORE_SIZES = {(1320, 2868), (1290, 2796), (1260, 2736), (2064, 2752), (2048, 2732)}
ANDROID_OUTPUT = "app/build/outputs/connected_android_test_additional_output"


def png_size(data: bytes) -> Tuple[int, int]:
    """(width, height) out of the IHDR chunk; (0, 0) when the bytes are no PNG."""
    if not data.startswith(b"\x89PNG\r\n\x1a\n") or len(data) < 24:
        return (0, 0)
    width, height = struct.unpack(">II", data[16:24])
    return (width, height)


def size_problem(platform: str, size: Tuple[int, int]) -> str:
    width, height = size
    if platform == "ios":
        portrait = (min(size), max(size))
        return "" if portrait in APP_STORE_SIZES else f"{width}x{height} is not an App Store size"
    fits = min(size) >= 320 and max(size) <= 3840 and max(size) <= 2 * min(size)
    return "" if fits else f"{width}x{height} is outside Google Play's 320..3840, at most 2:1"


def _passed(context: Context, argv: Sequence[str]) -> bool:
    return context.runner.run(Command(argv, context.root)).code == 0


def _shoot_device(context: Context, output: str, device: str) -> bool:
    ios = context.config.ios
    bundle = f"{output}/{device}.xcresult"
    test = ["xcodebuild", "test", "-project", ios.project, "-scheme", ios.scheme, "-destination",
            f"platform=iOS Simulator,name={device}", f"-only-testing:{ios.screenshot_test}", "-resultBundlePath", bundle]
    export = ["xcrun", "xcresulttool", "export", "attachments", "--path", bundle, "--output-path", f"{output}/{device}"]
    return _passed(context, test) and _passed(context, export)


def _shoot_ios(context: Context, output: str) -> bool:
    return all(list(map(partial(_shoot_device, context, output), context.config.ios.screenshot_devices)))


def _gather(context: Context, source: str, output: str) -> None:
    if context.files.is_directory(source):
        context.files.copy_tree(source, output)


def _shoot_android(context: Context, output: str) -> bool:
    android = context.config.android
    passed = devtest.run(context, [android.screenshot_test]) == 0
    _gather(context, f"{context.root}/{android.directory}/{ANDROID_OUTPUT}", output)
    return passed


def size_problems(platform: str, shots: Mapping[str, bytes], output: str) -> List[str]:
    if not shots:
        return [f"no screenshots under {output}"]
    found = [(path, size_problem(platform, png_size(data))) for path, data in shots.items()]
    return [f"{path}: {problem}" for path, problem in found if problem]


def _shots(context: Context, output: str) -> Dict[str, bytes]:
    return {path: context.files.read_bytes(path) for path in context.files.matching(output, "*.png")}


def verdict(shot: bool, problems: Sequence[str]) -> int:
    return 0 if shot and not problems else 1


def _capture(context: Context, platform: str) -> int:
    output = f"{context.root}/{OUTPUT}/{platform}"
    context.files.remove_tree(output)
    shot = SHOOTERS[platform](context, output)
    found = size_problems(platform, _shots(context, output), output)
    print("".join(f"screenshots: {problem}\n" for problem in found), end="")
    return verdict(shot, found)


def _said(line: str, code: int) -> int:
    print(line)
    return code


def _configured(context: Context, platform: str) -> int:
    tests = {"ios": context.config.ios.screenshot_test, "android": context.config.android.screenshot_test}
    if not tests[platform]:
        return _said(f"screenshots: not configured -- [{platform}] screenshot_test names no test", NOT_CONFIGURED)
    return _capture(context, platform)


SHOOTERS: Dict[str, Callable[[Context, str], bool]] = {"ios": _shoot_ios, "android": _shoot_android}


def run(context: Context, arguments: Sequence[str]) -> int:
    platform = arguments[0] if arguments else ""
    return _configured(context, platform) if platform in SHOOTERS else _said("usage: screenshots <ios|android>", 2)
