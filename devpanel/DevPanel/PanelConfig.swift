import Foundation

/// The part of a product's config file the panel draws; devpanel.py reads (and strictly checks) the rest.
struct PanelConfig: Decodable {
    struct Console: Decodable {
        let id: String
        let title: String
        let clears_on_run: Bool?
    }

    struct Variant: Decodable {
        let id: String
        let title: String
    }

    struct Button: Decodable {
        let id: String
        let title: String
        let subtitle: String
        let console: String
        let variants: [Variant]?
    }

    /// A long-running command with its own console: Start, Stop and (with `open_url`) Open in the console's row.
    struct Service: Decodable {
        let id: String
        let title: String
        let subtitle: String
        let open_url: String?
    }

    let name: String
    let header: String
    let display_name: String
    let menu_bar_title: String?
    let repo_root: String
    let consoles: [Console]
    let buttons: [Button]
    let services: [Service]?

    /// Everything a click can run: the buttons, and each service as a button over the console of its own id.
    var runnable: [Button] {
        buttons + (services ?? []).map {
            Button(id: $0.id, title: $0.title, subtitle: $0.subtitle, console: $0.id, variants: nil)
        }
    }

    /// The consoles top to bottom: the declared ones, then the services' (which keep their scrollback).
    var allConsoles: [Console] {
        consoles + (services ?? []).map { Console(id: $0.id, title: $0.title, clears_on_run: false) }
    }

    static func load(_ path: String) throws -> PanelConfig {
        try JSONDecoder().decode(PanelConfig.self, from: Data(contentsOf: URL(fileURLWithPath: path)))
    }

    /// The checkout the config names, relative to its own folder.
    func repoRoot(configPath: String) -> String {
        let folder = (configPath as NSString).deletingLastPathComponent
        return ((folder as NSString).appendingPathComponent(repo_root) as NSString).standardizingPath
    }
}

/// Where the runner and the product's config are; baked into Info.plist at build time.
struct Installation {
    let runner: String
    let config: String

    /// The bash arguments that run one button. A login shell (`-l`, add it in
    /// front) so the action sees the terminal's PATH/SDK setup (sbt, java); the
    /// system python so it runs without Homebrew. Every path and name goes in as a
    /// positional parameter, never spliced into the command text, so a checkout
    /// path holding a space, a quote or `$(…)` is a path, not shell.
    func arguments(button: String, variant: String?) -> [String] {
        ["-c", "exec /usr/bin/python3 -B \"$@\"", "devpanel", runner, config, button]
            + (variant.map { [$0] } ?? [])
    }
}

/// The paths of `git worktree list --porcelain`.
func worktreePaths(_ porcelain: String) -> [String] {
    porcelain.split(separator: "\n").compactMap { line in
        line.hasPrefix("worktree ") ? String(line.dropFirst("worktree ".count)) : nil
    }
}
