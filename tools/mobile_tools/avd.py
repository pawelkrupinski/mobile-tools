"""THE DECISIONS of the `emulator` command, over values already read: what the product's AVD is made of, whether its saved
state still fits, which port to take, when a boot is calm, and who holds the machine's one emulator. No effects."""
from __future__ import annotations

import enum
import re
from dataclasses import dataclass
from typing import List, Mapping, Optional, Sequence

from mobile_tools.config import Emulator

SNAPSHOT = "clean"
CORES = 2  # measured: on the host's GPU two cores idle at a tenth of one and scroll at 1.6 (software drawing: 6.6)
MARK = "made by mobile-tools"
PORTS = range(5600, 5682, 2)  # a console port (the adb port is the next one), above the ones Android Studio takes first
LOAD_FAILED = "Failed to load snapshot"  # the emulator then DELETES the snapshot and exits 0, even under -read-only
CALM_WINDOW = 5.0
CALM_SHARE = 0.33  # of a core
CALM_WINDOWS = 2
CLOCK_TOLERANCE = 5.0
NAME = re.compile(r"[A-Za-z0-9][A-Za-z0-9._-]*")
ARCHITECTURES = {"arm64-v8a": "arm64", "x86_64": "x86_64"}


class Animations(enum.Enum):
    OFF = "off"
    ON = "on"


class State(enum.Enum):
    READY = "ready"
    ABSENT = "absent"    # no AVD of that name
    STALE = "stale"      # this tool's AVD, whose saved state no longer fits
    FOREIGN = "foreign"  # an AVD this tool did not make: never touched


class Unusable(ValueError):
    """The config cannot be what an AVD is made from."""


@dataclass(frozen=True)
class Image:
    relative: str  # system-images/android-36/google_apis/arm64-v8a
    target: str    # android-36
    tag: str       # google_apis
    abi: str       # arm64-v8a


def image_of(name: str) -> Image:
    parts = name.split(";")
    if len(parts) != 4 or parts[0] != "system-images" or not all(NAME.fullmatch(part) for part in parts):
        raise Unusable(f'[emulator] system_image "{name}" is not system-images;<target>;<tag>;<abi>')
    if parts[3] not in ARCHITECTURES:
        raise Unusable(f"[emulator] system_image: no support for the {parts[3]} architecture")
    return Image("/".join(parts), parts[1], parts[2], parts[3])


def checked(wanted: Emulator) -> Animations:
    """Refuses a config whose AVD name could leave the AVD directory, or whose animations are neither word."""
    if not NAME.fullmatch(wanted.avd):
        raise Unusable(f'[emulator] avd "{wanted.avd}" is not a plain name')
    if wanted.animations not in (Animations.OFF.value, Animations.ON.value):
        raise Unusable(f'[emulator] animations is "off" or "on", not "{wanted.animations}"')
    return Animations(wanted.animations)


def config_ini(wanted: Emulator) -> str:
    image = image_of(wanted.system_image)
    values = {
        "avd.ini.encoding": "UTF-8", "PlayStore.enabled": "no", "abi.type": image.abi, "tag.id": image.tag,
        "target": image.target, "image.sysdir.1": image.relative + "/", "hw.cpu.arch": ARCHITECTURES[image.abi],
        "hw.cpu.ncore": str(CORES), "hw.ramSize": f"{wanted.memory_mb}M", "vm.heapSize": "256M",
        "disk.dataPartition.size": f"{wanted.data_gb}G", "hw.lcd.width": str(wanted.width),
        "hw.lcd.height": str(wanted.height), "hw.lcd.density": str(wanted.density), "hw.gpu.enabled": "yes",
        "hw.gpu.mode": "host", "hw.keyboard": "no", "hw.mainKeys": "no", "hw.camera.back": "none",
        "hw.camera.front": "none", "hw.audioInput": "no", "hw.audioOutput": "no", "hw.sdCard": "no",
        "hw.initialOrientation": "portrait",
    }
    return "".join(f"{key}={value}\n" for key, value in values.items())


def pointer_ini(directory: str, wanted: Emulator) -> str:
    """<avd home>/<name>.ini: how the emulator finds the AVD's directory."""
    return (f"avd.ini.encoding=UTF-8\npath={directory}\npath.rel=avd/{wanted.avd}.avd\n"
            f"target={image_of(wanted.system_image).target}\n")


def revision(source_properties: str) -> str:
    found = re.search(r"^Pkg\.Revision\s*=\s*(\S+)", source_properties, re.MULTILINE)
    return found.group(1) if found else "unknown"


def stamp(wanted: Emulator, emulator_revision: str, image_revision: str) -> str:
    """The mark and everything a saved state depends on: a state saved under another stamp is not loaded."""
    return (f"{MARK}\nemulator={emulator_revision}\nimage={wanted.system_image} {image_revision}\n"
            f"animations={wanted.animations}\n{config_ini(wanted)}")


@dataclass(frozen=True)
class Found:
    """What is on disk under the AVD's name."""
    exists: bool
    mark: str  # this tool's mark file, "" when there is none
    snapshot: bool


def judge(found: Found, wanted_stamp: str) -> State:
    if not found.exists:
        return State.ABSENT
    if not found.mark.startswith(MARK):
        return State.FOREIGN
    return State.READY if found.snapshot and found.mark == wanted_stamp else State.STALE


def why_stale(found: Found, wanted_stamp: str) -> str:
    if found.mark == MARK + "\n":
        return "its last preparation did not finish"
    if found.mark != wanted_stamp:
        changed = set(found.mark.splitlines()) ^ set(wanted_stamp.splitlines())
        return "changed since it was saved: " + ", ".join(sorted({line.split("=")[0] for line in changed}))
    return "the saved state is gone"


def serial(port: int) -> str:
    return f"emulator-{port}"


def port_candidates(devices: str) -> List[int]:
    """The console ports worth trying: not one `adb devices` already lists."""
    listed = {line.split()[0] for line in devices.splitlines() if line.startswith("emulator-")}
    return [port for port in PORTS if serial(port) not in listed]


def _start_words(name: str, port: int) -> List[str]:
    return ["-avd", name, "-port", str(port), "-no-window", "-no-audio", "-no-boot-anim", "-gpu", "host",
            "-cores", str(CORES)]


def load_words(name: str, port: int) -> List[str]:
    return [*_start_words(name, port), "-read-only", "-snapshot", SNAPSHOT, "-force-snapshot-load",
            "-no-snapshot-save"]


def boot_words(name: str, port: int) -> List[str]:
    return [*_start_words(name, port), "-no-snapshot-load", "-no-snapshot-save"]


def processor_seconds(ps_time: str) -> float:
    """ps's time= column ([[hh:]mm:]ss.ss) in seconds."""
    total = 0.0
    for part in ps_time.strip().split(":"):
        total = total * 60 + float(part)
    return total


def is_calm(samples: Sequence[float]) -> bool:
    """Processor seconds read CALM_WINDOW apart: the last CALM_WINDOWS windows each under CALM_SHARE of a core."""
    recent = list(samples)[-(CALM_WINDOWS + 1):]
    return len(recent) > CALM_WINDOWS and all(
        (later - earlier) / CALM_WINDOW < CALM_SHARE for earlier, later in zip(recent, recent[1:]))


def clock_skew(host: float, guest: str) -> Optional[float]:
    """Seconds the guest's `date +%s` is behind the host's clock; None when it did not answer."""
    return host - float(guest.strip()) if guest.strip().isdigit() else None


@dataclass(frozen=True)
class Holder:
    """Who holds the machine's one emulator, as it wrote it."""
    pid: int
    what: str
    emulator: int = 0  # its emulator's pid, 0 while it has none
    port: int = 0
    avd: str = ""

    def text(self) -> str:
        return (f"pid={self.pid}\nwhat={' '.join(self.what.split())}\nemulator={self.emulator}\n"
                f"port={self.port}\navd={self.avd}\n")


def holder_of(text: str) -> Optional[Holder]:
    values: Mapping[str, str] = dict(line.split("=", 1) for line in text.splitlines() if "=" in line)
    numbers = [values.get(key, "") for key in ("pid", "emulator", "port")]
    if not all(number.isdigit() for number in numbers):
        return None
    return Holder(int(numbers[0]), values.get("what", ""), int(numbers[1]), int(numbers[2]), values.get("avd", ""))


def _pairs(arguments: str) -> List[str]:
    words = arguments.split()
    return [f"{flag} {value}" for flag, value in zip(words, words[1:])]


def is_the_holders(holder: Holder, arguments: str) -> bool:
    """Whether the process running as `arguments` is still the emulator that holder started (pids are reused)."""
    return {f"-avd {holder.avd}", f"-port {holder.port}"} <= set(_pairs(arguments))


def runs_avd(processes: Sequence[str], name: str) -> bool:
    return any("qemu" in line and f"-avd {name}" in _pairs(line) for line in processes)
