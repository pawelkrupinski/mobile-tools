import AppKit

// MARK: - services: several long-running commands, each with its own console

extension AppDelegate {
    private var services: [PanelConfig.Service] { config.services ?? [] }

    /// Start and Open in each service's console row, beside the console's own Stop.
    func addServiceControls() {
        for service in services {
            var buttons: [NSButton] = []
            if let url = service.open_url {
                let open = rowButton("Open", service, #selector(openService(_:)))
                open.toolTip = url
                buttons.append(open)
            }
            let start = rowButton("Start", service, #selector(run(_:)))
            addWorktreePicker(to: start)
            buttons.append(start)
            consoles[service.id]?.addControls(buttons, subtitle: service.subtitle)
        }
    }

    /// Deploy and Stop all, for a config with services.
    func serviceHeaderButtons() -> [NSView] {
        guard !services.isEmpty else { return [] }
        let names = services.map(\.title).joined(separator: ", ")
        let deploy = NSButton(title: "Deploy", target: self, action: #selector(deployServices))
        deploy.keyEquivalent = "\r"
        deploy.toolTip = "(Re)start \(names)"
        let stop = NSButton(title: "Stop all", target: self, action: #selector(stopAllServices))
        stop.toolTip = "Stop \(names) and free their ports"
        for button in [deploy, stop] {
            button.bezelStyle = .rounded
            button.setContentHuggingPriority(.required, for: .horizontal)
        }
        return [deploy, stop]
    }

    func stopServices() { services.forEach { consoles[$0.id]?.stop() } }

    private func rowButton(_ title: String, _ service: PanelConfig.Service, _ action: Selector) -> NSButton {
        let button = NSButton(title: title, target: self, action: action)
        button.bezelStyle = .inline
        button.controlSize = .small
        button.font = .systemFont(ofSize: 10, weight: .medium)
        button.identifier = NSUserInterfaceItemIdentifier(service.id)
        button.setContentHuggingPriority(.required, for: .horizontal)
        return button
    }

    /// Each start stops its service's last run and frees its ports first.
    @objc private func deployServices() {
        services.forEach { start(button: $0.id, variant: nil, repoRoot: nil) }
    }

    /// Stop what the consoles run, then sweep the ports for anything left on them.
    @objc private func stopAllServices() {
        for service in services {
            consoles[service.id]?.runAsFolded(arguments: installation.arguments(button: service.id, variant: "stop"),
                                              label: "stop \(service.title)", repoRoot: nil)
        }
    }

    @objc private func openService(_ sender: NSButton) {
        guard let id = sender.identifier?.rawValue,
              let url = services.first(where: { $0.id == id })?.open_url.flatMap(URL.init(string:)) else { return }
        NSWorkspace.shared.open(url)
    }
}
