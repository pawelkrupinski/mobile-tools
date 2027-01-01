import AppKit

// MARK: - header and buttons

extension AppDelegate {
    func headerRow() -> NSView {
        // The title bar now carries the close button, so no custom ✕ here.
        let label = NSTextField(labelWithString: config.header)
        label.font = .systemFont(ofSize: 11, weight: .semibold)
        label.textColor = .secondaryLabelColor
        label.setContentHuggingPriority(.required, for: .horizontal)

        let spacer = NSView()
        spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
        var views: [NSView] = serviceHeaderButtons() + [label, spacer]

        // The Mac's LAN IP + a copy button, so the dev server running here is one
        // glance away from being opened on a phone on the same Wi-Fi. Hidden when
        // no LAN address is bound (e.g. Wi-Fi off).
        if let ip = LocalHostIp.current() {
            let ipField = NSTextField(labelWithString: ip)
            ipField.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
            ipField.textColor = .secondaryLabelColor
            ipField.isSelectable = true
            ipField.toolTip = "LAN IP of this Mac — open the dev server from your phone"
            ipField.setContentHuggingPriority(.required, for: .horizontal)

            let copy = NSButton(title: "⧉", target: self, action: #selector(copyLanIp(_:)))
            copy.bezelStyle = .roundRect
            copy.font = .systemFont(ofSize: 11)
            copy.identifier = NSUserInterfaceItemIdentifier(ip)
            copy.toolTip = "Copy IP to clipboard"
            copy.setContentHuggingPriority(.required, for: .horizontal)
            copy.setContentCompressionResistancePriority(.required, for: .horizontal)

            views.append(ipField)
            views.append(copy)
        }

        let row = NSStackView(views: views)
        row.orientation = .horizontal
        row.distribution = .fill
        row.spacing = 6
        return row
    }

    /// Copy the LAN IP (carried on the button's identifier) to the clipboard,
    /// flashing a ✓ for a beat as confirmation.
    @objc private func copyLanIp(_ sender: NSButton) {
        guard let ip = sender.identifier?.rawValue else { return }
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(ip, forType: .string)
        let original = sender.title
        sender.title = "✓"
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak sender] in
            sender?.title = original
        }
    }

    /// Centred two-line title (title bold + subtitle muted). Centred text →
    /// left padding always equals right padding, symmetric as the button
    /// stretches with the window.
    private func twoLineTitle(_ title: String, _ subtitle: String) -> NSAttributedString {
        let para = NSMutableParagraphStyle()
        para.alignment = .center
        let s = NSMutableAttributedString(
            string: title + "\n",
            attributes: [.font: NSFont.systemFont(ofSize: 13, weight: .medium),
                         .foregroundColor: NSColor.labelColor,
                         .paragraphStyle: para])
        s.append(NSAttributedString(
            string: subtitle,
            attributes: [.font: NSFont.systemFont(ofSize: 10),
                         .foregroundColor: NSColor.secondaryLabelColor,
                         .paragraphStyle: para]))
        return s
    }

    /// A 44pt palette button with a two-line centred title and a long-press
    /// gesture (the worktree picker).
    func button(for spec: PanelConfig.Button) -> NSButton {
        let b = NSButton(title: "", target: self, action: #selector(run(_:)))
        b.attributedTitle = twoLineTitle(spec.title, spec.subtitle)
        b.bezelStyle = .regularSquare
        b.alignment = .center
        b.imagePosition = .noImage
        b.heightAnchor.constraint(equalToConstant: 44).isActive = true
        b.identifier = NSUserInterfaceItemIdentifier(spec.id)
        addWorktreePicker(to: b)
        return b
    }

    func addWorktreePicker(to button: NSButton) {
        let g = NSPressGestureRecognizer(target: self, action: #selector(longPress(_:)))
        g.minimumPressDuration = 0.4
        button.addGestureRecognizer(g)
        button.toolTip = "Click to run · long-press or right-click to pick a worktree"
    }
}
