// DevPanel — a small always-on-top floating palette of dev actions, one per
// product: the buttons, consoles and names come from the product's config file.
//
// It has no Dock icon (accessory app). The yellow traffic-light HIDES the
// panel; a menu-bar icon brings it back (left-click) or quits it
// (right-click) — so it can be tucked away without quitting.
//
// Every button runs `scripts/devpanel.py <config> <button>` as a background
// subprocess, streaming live output into an in-panel console. Each console is
// independently collapsible; when all are collapsed the panel shrinks to a
// fixed narrow size, and when one is open it is freely resizable by hand.
//
// Long-press (or right-click) any button to pick which git worktree to run the
// task in (handed to devpanel.py via DEVPANEL_REPO_ROOT), or one of the
// button's variants.
//
// The runner and config paths are baked into Info.plist at build time, so the
// .app keeps working if moved out of the repo tree.

import AppKit

private let environment = ProcessInfo.processInfo.environment

private func bundled(_ key: String) -> String {
    (Bundle.main.object(forInfoDictionaryKey: key) as? String) ?? ""
}

if environment["DEVPANEL_SELFTEST"] == "1" {
    runSelfTest(Installation(runner: environment["DEVPANEL_SELFTEST_RUNNER"] ?? "",
                             config: environment["DEVPANEL_SELFTEST_CONFIG"] ?? ""))
}

private let installation = Installation(runner: bundled("DevPanelRunner"), config: bundled("DevPanelConfig"))

do {
    let config = try PanelConfig.load(installation.config)
    let app = NSApplication.shared
    app.setActivationPolicy(.accessory)
    let delegate = AppDelegate(config: config, installation: installation)
    app.delegate = delegate
    app.run()
} catch {
    FileHandle.standardError.write(Data("DevPanel: cannot read \(installation.config): \(error)\n".utf8))
    exit(1)
}
