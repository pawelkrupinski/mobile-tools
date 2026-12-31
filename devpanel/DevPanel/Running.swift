import AppKit

// MARK: - running a button, on a chosen worktree or variant

/// What a picked menu item runs.
private struct Choice {
    let button: String
    let variant: String?
    let root: String?
}

extension AppDelegate {
    @objc func run(_ sender: NSButton) {
        guard let id = sender.identifier?.rawValue else { return }
        if suppressClick.remove(id) != nil { return }   // long-press already handled it
        start(button: id, variant: nil, repoRoot: nil)
    }

    private func start(button id: String, variant: String?, repoRoot: String?) {
        guard let spec = config.buttons.first(where: { $0.id == id }), let console = consoles[spec.console] else {
            NSSound.beep(); return
        }
        let title = spec.variants?.first { $0.id == variant }.map { "\(spec.title) · \($0.title)" } ?? spec.title
        console.run(arguments: installation.arguments(button: id, variant: variant), label: title,
                    repoRoot: repoRoot)
    }

    @objc func longPress(_ gr: NSPressGestureRecognizer) {
        guard gr.state == .began, let button = gr.view as? NSButton,
              let id = button.identifier?.rawValue else { return }
        suppressClick.insert(id)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { self.suppressClick.remove(id) }
        worktreeMenu(forButton: id).popUp(positioning: nil, at: gr.location(in: button), in: button)
    }

    @objc private func runChoice(_ item: NSMenuItem) {
        guard let choice = item.representedObject as? Choice else { return }
        start(button: choice.button, variant: choice.variant, repoRoot: choice.root)
    }

    private func worktreeMenu(forButton id: String) -> NSMenu {
        let paths = worktreePaths(runGit(["-C", repoRoot, "worktree", "list", "--porcelain"]))
        let menu = NSMenu()
        addWorktrees(paths, to: menu, button: id, variant: nil)
        let variants = config.buttons.first { $0.id == id }?.variants ?? []
        for variant in variants {
            menu.addItem(.separator())
            let item = NSMenuItem(title: variant.title, action: nil, keyEquivalent: "")
            let submenu = NSMenu()
            addWorktrees(paths, to: submenu, button: id, variant: variant.id)
            item.submenu = submenu
            menu.addItem(item)
        }
        return menu
    }

    private func addWorktrees(_ paths: [String], to menu: NSMenu, button: String, variant: String?) {
        menu.addItem(disabledItem("Run on worktree:"))
        for path in paths {
            let isMain = path == repoRoot
            let name = (path as NSString).lastPathComponent
            let item = NSMenuItem(title: isMain ? "\(name)  (main)" : name,
                                  action: #selector(runChoice(_:)), keyEquivalent: "")
            item.target = self
            item.representedObject = Choice(button: button, variant: variant, root: isMain ? nil : path)
            menu.addItem(item)
        }
        if paths.isEmpty { menu.addItem(disabledItem("(no worktrees found)")) }
    }

    private func disabledItem(_ title: String) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.isEnabled = false
        return item
    }

    private func runGit(_ args: [String]) -> String {
        let p = Process()
        p.executableURL = URL(fileURLWithPath: "/usr/bin/git")
        p.arguments = args
        let pipe = Pipe()
        p.standardOutput = pipe
        p.standardError = Pipe()
        guard (try? p.run()) != nil else { return "" }
        let data = pipe.fileHandleForReading.readDataToEndOfFile()
        p.waitUntilExit()
        return String(decoding: data, as: UTF8.self)
    }
}
