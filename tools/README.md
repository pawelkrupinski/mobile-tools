# Mobile tools shared by movies and Bitcashier

**Target library: `mobile-tools`** (`~/projects/mobile-tools`), as `tools/`. Stdlib-only Python 3.11+, typed config,
processes and files behind `mobile_tools/system.py` (live: `mobile_tools/live.py`), tests with their in-memory twins. Nothing product-specific.

    PYTHONPATH=<here> python3 -B -m mobile_tools <command>      # reads the nearest mobile-tools.toml at or above cwd
    PYTHONPATH=<here>:<here>/tests python3 -B -m unittest discover -s <here>/tests -p '*_test.py'

| command | replaces in movies |
|---|---|
| `version` | `scripts/mobile_release.py` (+test), `scripts/mobile-release.sh`, `scripts/mobile-version-check.sh` |
| `tag` | `scripts/tag-mobile-release.sh` (+test) |
| `signed` | the env-checking half of `scripts/android-signed`; reading keys from a vault stays with the release lane |
| `ios-release` | `scripts/ios_release.py`, `ios-release.sh` (+tests); the key comes from the environment (`key_prefix`), as `secrets run` gives it |
| `compile-check` | `scripts/ios_compile_check.py`, `ios-compile-check.sh` (+tests) |
| `simulators` | `scripts/ios-simulators` (+`ios-simulators-test.sh`) |
| `destination` | `scripts/ci/ios-sim-destination.sh` (+test); its `IOS_SIM_DEVICE` is `[simulators] device` |
| `swift-shuffled`, `devtest-shuffled` | `ios/scripts/swift_test_shuffled.py`, `android/scripts/devtest_shuffled.py`, `scripts/lib/mobile/seeded_order.py` (+tests) |
| `devtest` | `android/scripts/devtest.sh` |
| `screenshots` | the capture-and-size-check part of `ios/scripts/store_screenshots.py`, `android/scripts/store_screenshots*.py`, `lib/mobile/store_screenshots_common.py` |
| `emulator` | nothing: the Android twin of `simulators` (below) |
| `gradle/warm-dependencies.init.gradle` | `android/scripts/warm-dependencies.init.gradle` |

Not extracted: the store-image picker and its schedule (`scripts/store_images.py`, `lib/mobile/store_images`,
`store_sets.py`, `store_graphics.py`): tied to Kinowo's cities and screen walk.

## iOS Simulators

    mobile-tools simulators boot <udid|name>      # prints the udid once it is up
    mobile-tools simulators run -- <command...>   # shuts down what came up while the command ran
    mobile-tools simulators sweep [--idle-hours H] [--dry-run]

An agent or a tool boots a Simulator through `boot` or `run`, never by `xcrun simctl boot`: only these write the ledger
(`[simulators] ledger`, a file per udid holding the pid of that boot's `launchd_sim`), and only a claimed boot is ever
shut down for being idle. The owner's own is never claimed, not even on a device an agent booted before.

## The Android emulator

    mobile-tools emulator prepare
    mobile-tools emulator run [--reverse PORT]... [--timeout S] [--wait S] -- <command...>

An app's connected tests: `... -m mobile_tools emulator run -- python3 -B -m mobile_tools devtest` (gradle and adb go
to the `ANDROID_SERIAL` that `run` sets). `run` stops the emulator however the command ends and exits with the
command's code (2 the tool could not, 3 not configured, 124 past `--timeout`, default 3600 s). One at a time per
machine (`~/.cache/mobile-tools/`); a second run waits, naming the holder. A `run` that was SIGKILLed leaves its
emulator to the next one to stop. There is no `start`/`stop`: to keep one up, `run -- sleep 3600`.

    [emulator]
    avd = "myapp-tests"            # this tool's own AVD: one it did not make is refused, never touched
    system_image = "system-images;android-36;google_apis;arm64-v8a"   # installed already; nothing is downloaded
    width = 1080                   # height = 2400, density = 420, memory_mb = 2048, data_gb = 6
    animations = "off"             # "on" for tests that need them
    reverse_ports = []             # device ports that reach this machine's

**Stale saved state.** A changed emulator, system image or `[emulator]` section, or a state that will not load, is
REBUILT by `run`, which says why: the AVD is the tool's own, the rebuild downloads nothing and is what a developer would
do by hand, so stopping would only add a step. It costs one full boot (minutes). The emulator itself deletes a snapshot
it cannot load and exits 0; that is recognised from its log and rebuilt once.

**Measured** (18-core Apple silicon Mac, emulator 37.3.10, API 36, 1344x2992, processor seconds of qemu): a full boot
until calm about 230-250; from the saved state about 7.5, booted after 4 s. The guest's clock is set by the emulator on
load (`run` checks it). A jump of days was only simulated (guest date +5 days: about 10 processor seconds in the next
minute); a state really saved days earlier has not been measured.

## Config (`mobile-tools.toml` at the product's root; every key in `mobile_tools/config.py`, an unknown key is an error)

What movies would pass:

```toml
[product]
version_file = "mobile-version.txt"
[ios]
project = "ios/Kinowo.xcodeproj"
scheme = "Kinowo"
bundle_id = "dev.kinowo.Kinowo"
team_id = "<its team>"
provisioning_profile = "Kinowo App Store"
key_prefix = ""
minimum_sdk = "27.1"
linux_image = "swift:6.2"
[android]
application_id = "net.pawel.kinowo"
debug_flag = "-PdebugSuffix"
signing_variables = ["KINOWO_RELEASE_STORE_FILE", "KINOWO_RELEASE_STORE_PASSWORD", "KINOWO_RELEASE_KEY_ALIAS", "KINOWO_RELEASE_KEY_PASSWORD"]
[simulators]
ledger = "~/.cache/movies-ios-simulators"
governor = ["scripts/gov-run", "--job", "ios-simulator", "--cores", "6", "--"]
```

Bitcashier's is `bitcashier/mobile/mobile-tools.toml`.

## Differences from movies' scripts, to check before movies adopts

- `version` requires every `MARKETING_VERSION` to agree but not exactly four of them; it also checks that the Android
  build file reads the version file.
- `devtest` has no `--skip-live-youtube`: movies passes
  `-Pandroid.testInstrumentationRunnerArguments.notAnnotation=pl.kinowo.RequiresLiveYouTube` as a gradle word.
- `compile-check` names its Linux volume after the image and checkout (`linux_image` empty = no Linux build).
- `ios-release` takes the App Store Connect key from the environment only: a run by hand goes under `secrets run`.
