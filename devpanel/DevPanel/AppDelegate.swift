import AppKit

private let defaultExpandedWidth: CGFloat = 380

final class AppDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    var panel: NSPanel!
    var statusItem: NSStatusItem!
    let config: PanelConfig
    let installation: Installation
    let repoRoot: String
    let consoles: [String: ConsoleView]
    var suppressClick: Set<String> = []
    var expandedWidth = defaultExpandedWidth
    var relayouting = false

    init(config: PanelConfig, installation: Installation) {
        self.config = config
        self.installation = installation
        self.repoRoot = config.repoRoot(configPath: installation.config)
        self.consoles = Dictionary(config.allConsoles.map {
            ($0.id, ConsoleView(title: $0.title, clearsOnRun: $0.clears_on_run ?? false))
        }, uniquingKeysWith: { first, _ in first })
        super.init()
    }

    /// The consoles in the config's order, top to bottom.
    var orderedConsoles: [ConsoleView] { config.allConsoles.compactMap { consoles[$0.id] } }

    var anyExpanded: Bool { orderedConsoles.contains { $0.isExpanded } }

    func applicationDidFinishLaunching(_ note: Notification) {
        installMenu()
        installStatusItem()
        panel = makePanel(content: makeContent())
        relayout()
        // Top-right corner, close to the right edge, same top offset as before.
        let visible = (panel.screen ?? NSScreen.main)?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        panel.setFrameTopLeftPoint(NSPoint(x: visible.maxX - panel.frame.width - 12, y: visible.maxY - 40))
        panel.orderFrontRegardless()
    }

    private func makeContent() -> NSView {
        let content = NSStackView()
        content.orientation = .vertical
        content.alignment = .leading
        content.spacing = 8
        content.translatesAutoresizingMaskIntoConstraints = false

        content.addArrangedSubview(headerRow())
        for spec in config.buttons { content.addArrangedSubview(button(for: spec)) }
        addServiceControls()
        for console in orderedConsoles {
            content.addArrangedSubview(console.container)
            console.onLayoutChange = { [weak self] in self?.relayout() }
        }
        // Every row fills the content width, so buttons stay equal and stretch
        // when the window is resized (instead of floating at intrinsic width).
        for view in content.arrangedSubviews {
            view.widthAnchor.constraint(equalTo: content.widthAnchor).isActive = true
        }

        let root = NSView()
        root.addSubview(content)
        NSLayoutConstraint.activate([
            content.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 12),
            content.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -12),
            content.topAnchor.constraint(equalTo: root.topAnchor, constant: 12),
            content.bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -12),
        ])
        return root
    }

    /// Standard titled panel (not HUD) so all three macOS window buttons —
    /// close, minimize, zoom — are shown.
    private func makePanel(content: NSView) -> NSPanel {
        let panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: defaultExpandedWidth, height: 10),
            styleMask: [.titled, .closable, .miniaturizable, .resizable, .nonactivatingPanel],
            backing: .buffered, defer: false)
        panel.title = config.name
        rewireTrafficLights(of: panel)
        panel.isFloatingPanel = true
        panel.level = .floating
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = false
        panel.isMovableByWindowBackground = true
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        panel.delegate = self
        panel.contentView = content
        return panel
    }

    /// An always-on-top floating panel can't use the OS's native minimize / zoom
    /// (and as an accessory app there's no Dock icon to minimize into), so the
    /// yellow + green buttons drive floating-palette equivalents: minimize → hide
    /// the panel (the menu-bar icon brings it back), zoom → open every console.
    private func rewireTrafficLights(of panel: NSPanel) {
        panel.standardWindowButton(.closeButton)?.isHidden = false
        for (kind, action) in [(NSWindow.ButtonType.miniaturizeButton, #selector(hidePanel)),
                               (NSWindow.ButtonType.zoomButton, #selector(zoomPanel))] {
            guard let light = panel.standardWindowButton(kind) else { continue }
            light.isHidden = false
            light.target = self
            light.action = action
        }
    }

    // The close traffic-light quits the app (accessory app — no Dock icon to
    // reopen a merely-closed window from). Services would outlive it unseen, so they stop.
    func windowWillClose(_ notification: Notification) {
        stopServices()
        NSApp.terminate(nil)
    }

    @objc func hidePanel() { panel.orderOut(nil) }

    @objc private func zoomPanel() {
        let open = !orderedConsoles.allSatisfy { $0.isExpanded }
        orderedConsoles.forEach { $0.setOpen(open) }
    }

    @objc func quit() {
        orderedConsoles.forEach { $0.stop() }
        NSApp.terminate(nil)
    }
}
