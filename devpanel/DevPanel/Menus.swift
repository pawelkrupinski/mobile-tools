import AppKit

extension AppDelegate {
    func installMenu() {
        let main = NSMenu()

        let appItem = NSMenuItem()
        main.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(withTitle: "Quit \(config.display_name)", action: #selector(quit), keyEquivalent: "q")
        appItem.submenu = appMenu

        let editItem = NSMenuItem()
        main.addItem(editItem)
        let edit = NSMenu(title: "Edit")
        edit.addItem(withTitle: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        edit.addItem(withTitle: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        edit.addItem(withTitle: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        edit.addItem(withTitle: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        editItem.submenu = edit

        NSApp.mainMenu = main
    }

    // MARK: menu-bar status item

    /// A menu-bar (☰) icon so the panel can be hidden out of the way and brought
    /// back — there's no Dock icon (accessory app). Left-click toggles the panel;
    /// right/control-click opens a tiny menu (also the only way to quit while the
    /// panel is hidden).
    func installStatusItem() {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = item.button {
            if let img = NSImage(systemSymbolName: "slider.horizontal.3",
                                 accessibilityDescription: config.display_name) {
                img.isTemplate = true
                button.image = img
            } else {
                button.title = "☰"
            }
            if let title = config.menu_bar_title, !title.isEmpty {
                button.title = title
                button.imagePosition = button.image == nil ? .noImage : .imageLeading
            }
            button.toolTip = "\(config.display_name) — click to show/hide"
            button.target = self
            button.action = #selector(statusItemClicked)
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        }
        self.statusItem = item
    }

    @objc private func statusItemClicked() {
        let event = NSApp.currentEvent
        let isSecondary = event?.type == .rightMouseUp
            || (event?.modifierFlags.contains(.control) ?? false)
        if isSecondary { showStatusMenu() } else { togglePanel() }
    }

    private func showStatusMenu() {
        let menu = NSMenu()
        let toggle = NSMenuItem(title: panel.isVisible ? "Hide \(config.display_name)" : "Show \(config.display_name)",
                                action: #selector(togglePanel), keyEquivalent: "")
        toggle.target = self
        menu.addItem(toggle)
        menu.addItem(.separator())
        let quitItem = NSMenuItem(title: "Quit \(config.display_name)", action: #selector(quit), keyEquivalent: "q")
        quitItem.target = self
        menu.addItem(quitItem)
        // Attach the menu just for this click, then detach so a plain
        // left-click keeps toggling instead of opening the menu.
        statusItem.menu = menu
        statusItem.button?.performClick(nil)
        statusItem.menu = nil
    }

    /// Show the panel where it was if hidden, otherwise hide it.
    @objc private func togglePanel() {
        if panel.isVisible {
            panel.orderOut(nil)
        } else {
            panel.orderFrontRegardless()
        }
    }
}
