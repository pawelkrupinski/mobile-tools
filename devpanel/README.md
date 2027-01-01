# DevPanel

A small always-on-top macOS palette of dev actions, shared by the products' repositories.
The panel and the runner hold nothing product-specific: each product has one JSON config and a
`runDevPanel.sh` that calls `build.sh <config>`.

    bash devpanel/build.sh path/to/devpanel.json [--no-open]   # build, self-test, open
    bash devpanel/test.sh                                      # the gate
    python3 devpanel/scripts/devpanel.py <config> <button> [<variant>]   # one button from a terminal

The app is written to `build/DevPanel.app` beside the config (gitignore `build/`). Its bundle id comes
from the config, so several panels run side by side. The config's and runner's absolute paths are baked
into Info.plist: re-run the build after moving either repository.

## The panel

- One button per config entry; output streams into the button's console, each with a **Stop**
  button. A console with `clears_on_run` is emptied at each run; the others keep their scrollback.
- A **service** (a long-running command, such as an api or a dev server) has no button: its console's row
  carries Start, Stop and, with `open_url`, Open, and its scrollback survives restarts. A panel with services
  has **Deploy** (restart them all) and **Stop all** (stop them and free their ports) in the header; closing
  the panel stops them too.
- All consoles folded: a narrow fixed size. One open: resizable, width remembered. ⌘C / ⌘A work.
- **Long-press or right-click** a button to run it on another git worktree (`DEVPANEL_REPO_ROOT`), or
  as one of its variants.
- Yellow hides the panel, the menu-bar icon brings it back (right-click it for Quit), the red button
  quits. The header shows this Mac's LAN IP with a copy button.

## Config

`devpanel.json` (strict: an unknown key, kind or console is an error). Top level: `name` (window
title), `header`, `display_name`, `bundle_id`, `menu_bar_title` (optional), `repo_root` (relative to
the config's folder), `local_config` (default `devpanel.local.json`, gitignore it), `env_defaults`,
`consoles` (`id`, `title`, `clears_on_run`), `buttons` (`id`, `title`, `subtitle`, `console`,
`action`, `variants`: `id`, `title`, `override` merged over the action), `services` (`id`, `title`,
`subtitle`, `ports`: freed before each start and by Stop all, `open_url` (optional), `action`: of kind
`command`, without `free_port`). `consoles` and `buttons` must be there, empty in a panel of services only.

Every action but `free-port` takes `env` (set), `env_defaults` (set when unset) and `java` (a JDK
version for `JAVA_HOME`).

| kind | keys |
|---|---|
| `android` | `dir`, `command` (Gradle), `serial_arg`, `requires_port`, `requires_source` (`path`, `text`), `install`: `apk`, `app_id`, `component`, `restart`, `reverse_port`, `reverse_if_local` (`url_env`, `port_env`, `port`), `launch_extras`. Without `install` the command installs and launches itself. |
| `ios` | `project`, `scheme`, `derived_data`, `configuration`, `devices` (`cabled`: cable, else Wi-Fi; `all`), `device_env`, `destination` (`device`, `generic`), `build_args`, `team` (`env`, `local_key`, `keychain`), `bundle_id` (else read from the build), `locked` (`wait`; `skip`: install everywhere, launch best-effort), `skip_build_if_unchanged`, `launch_env`, `restart`, `requires_port`, `requires_source` |
| `command` | `dir`, `command`, `free_port`, `lan_relay` (pass connections from the LAN address to the loopback port while the command runs) |
| `free-port` | `port` |

Placeholders: `{repo}`, `{home}` (commands and env), `{config_dir}` (commands), `{serial}`
(`serial_arg`), `{team}` (`build_args`), `{lan_ip}` (`launch_env`).

Working examples: `movies.json`, `recommend.json` and `services.json` in `tests/configs/`.

## Device waits

- Android: waits for an authorised device and a dismissed keyguard; `DEVPANEL_ANDROID_SERIAL` picks,
  `DEVPANEL_ADB` names adb. A WiFi phone listed twice counts once. An install refused for a different
  signature uninstalls (clearing app data) and retries.
- iOS (`locked: wait`): waits until the iPhone has been unlocked since boot, then retries the launch
  while the screen is locked.

## Layout

`DevPanel/` the Swift app; `scripts/` the runner (stdlib, 3.9-compatible, every side effect behind
`host.Host`, whose real implementation is `scripts/machine.py`); `tests/` the actions against a scripted Host and captured devicectl replies.
