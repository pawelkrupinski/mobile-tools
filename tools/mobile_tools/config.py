"""WHAT A PRODUCT PASSES IN: its `mobile-tools.toml`, read once into typed values. A missing key takes the default here;
an empty string means "this product has not supplied it" (the release and signing tools then say "not configured")."""
from __future__ import annotations

import tomllib
from dataclasses import dataclass, field, fields
from typing import Any, Dict, List, Type, TypeVar, cast


@dataclass(frozen=True)
class Product:
    version_file: str = "mobile-version.txt"


@dataclass(frozen=True)
class Ios:
    directory: str = "ios"
    project: str = ""              # ios/App.xcodeproj
    scheme: str = ""
    bundle_id: str = ""
    team_id: str = ""
    provisioning_profile: str = ""
    key_prefix: str = ""           # before APP_STORE_KEY_ID, _ISSUER_ID, _KEY_P8: src/config.ts's `stores` prefix
    minimum_sdk: str = ""          # "" = any
    linux_image: str = ""          # "" = no Linux build of the package
    linux_volume: str = ""         # the Linux build's Docker volume; "" = one per image and checkout
    screenshot_test: str = ""      # Target/Class
    screenshot_devices: List[str] = field(default_factory=list[str])


@dataclass(frozen=True)
class Android:
    directory: str = "android"
    application_id: str = ""
    build_file: str = "app/build.gradle.kts"
    version_sources: List[str] = field(default_factory=list[str])  # applied scripts that may name the version file
    test_sources: str = "app/src/androidTest/java"
    test_task: str = ":app:connectedDebugAndroidTest"
    debug_flag: str = ""           # e.g. -PdebugSuffix
    screenshot_test: str = ""      # fully qualified class
    signing_variables: List[str] = field(default_factory=list[str])


@dataclass(frozen=True)
class Simulators:
    ledger: str = "~/.cache/ios-simulators"
    device: str = "iPhone 17"      # what `destination` looks for first
    governor: List[str] = field(default_factory=list[str])  # argv prefix of a booting run ({root}: the product)


@dataclass(frozen=True)
class Emulator:
    avd: str = ""                  # the name of the product's own Android Virtual Device; "" = none
    system_image: str = ""         # system-images;android-36;google_apis;arm64-v8a, already installed
    width: int = 1080
    height: int = 2400
    density: int = 420
    animations: str = "off"        # "on" for tests that need them
    memory_mb: int = 2048
    data_gb: int = 6
    reverse_ports: List[int] = field(default_factory=list[int])  # the device's ports that reach this machine's


@dataclass(frozen=True)
class Config:
    product: Product
    ios: Ios
    android: Android
    simulators: Simulators
    emulator: Emulator


Section = TypeVar("Section", Product, Ios, Android, Simulators, Emulator)


class ConfigError(ValueError):
    pass


def _section(table: Dict[str, Any], name: str, kind: Type[Section]) -> Section:
    values = cast(Dict[str, Any], table.get(name, {}))
    unknown = sorted(set(values) - {known.name for known in fields(kind)})
    if unknown:
        raise ConfigError(f"[{name}] has unknown keys: {', '.join(unknown)}")
    return kind(**values)


def parse(text: str) -> Config:
    table = tomllib.loads(text)
    return Config(_section(table, "product", Product), _section(table, "ios", Ios),
                  _section(table, "android", Android), _section(table, "simulators", Simulators),
                  _section(table, "emulator", Emulator))
