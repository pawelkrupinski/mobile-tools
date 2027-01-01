import AppKit

// MARK: - A collapsible console (controls row + log view + a runner)

private let minLogHeight: CGFloat = 180
private let logColor = NSColor(white: 0.92, alpha: 1)

final class ConsoleView: NSObject {
    let container = NSStackView()
    private let disclosure = NSButton()
    private let status = NSTextField(labelWithString: "idle")
    private let stopButton = NSButton()
    private let textView = LogTextView()
    private let scroll = NSScrollView()
    private let controls = NSStackView()
    private(set) var isExpanded = false
    private var runner: CommandRunner?

    private let clearsOnRun: Bool
    private let titleText: String
    var onLayoutChange: (() -> Void)?

    init(title: String, clearsOnRun: Bool) {
        self.clearsOnRun = clearsOnRun
        self.titleText = title
        super.init()
        styleDisclosure()
        styleStatusAndStop()
        styleLog()
        assemble()
    }

    /// A clearly-labelled fold header: "▸ Web output" / "▾ Web output".
    private func styleDisclosure() {
        disclosure.isBordered = false
        disclosure.bezelStyle = .inline
        disclosure.alignment = .left
        disclosure.font = .systemFont(ofSize: 11, weight: .medium)
        disclosure.contentTintColor = .secondaryLabelColor
        disclosure.target = self
        disclosure.action = #selector(toggle)
        disclosure.setContentHuggingPriority(.required, for: .horizontal)
        updateDisclosureTitle()
    }

    private func styleStatusAndStop() {
        status.font = .systemFont(ofSize: 10)
        status.textColor = .secondaryLabelColor
        status.setContentHuggingPriority(.required, for: .horizontal)

        stopButton.title = "Stop"
        stopButton.bezelStyle = .inline
        stopButton.controlSize = .small
        stopButton.font = .systemFont(ofSize: 10)
        stopButton.target = self
        stopButton.action = #selector(stopRunning)
        stopButton.isHidden = true
        stopButton.setContentHuggingPriority(.required, for: .horizontal)
    }

    private func styleLog() {
        textView.isEditable = false
        textView.isSelectable = true
        textView.font = .monospacedSystemFont(ofSize: 11, weight: .regular)
        textView.backgroundColor = NSColor(white: 0.10, alpha: 1)
        textView.textColor = logColor
        textView.textContainerInset = NSSize(width: 6, height: 6)
        textView.isVerticallyResizable = true
        textView.isHorizontallyResizable = false
        textView.autoresizingMask = [.width]
        textView.minSize = NSSize(width: 0, height: 0)
        textView.maxSize = NSSize(width: 1e7, height: 1e7)
        textView.textContainer?.widthTracksTextView = true
        textView.textContainer?.containerSize = NSSize(width: 0, height: 1e7)

        scroll.documentView = textView
        scroll.hasVerticalScroller = true
        scroll.borderType = .bezelBorder
        scroll.setContentHuggingPriority(.defaultLow, for: .vertical)
        scroll.heightAnchor.constraint(greaterThanOrEqualToConstant: minLogHeight).isActive = true
        scroll.isHidden = true
    }

    private func assemble() {
        let spacer = NSView()
        spacer.setContentHuggingPriority(.defaultLow, for: .horizontal)
        for view in [disclosure, status, spacer, stopButton] { controls.addArrangedSubview(view) }
        controls.orientation = .horizontal
        controls.distribution = .fill
        controls.alignment = .centerY

        container.orientation = .vertical
        container.alignment = .leading     // overridden to .fill by the parent stack
        container.spacing = 6
        for view in [controls, scroll] as [NSView] {
            container.addArrangedSubview(view)
            view.leadingAnchor.constraint(equalTo: container.leadingAnchor).isActive = true
            view.trailingAnchor.constraint(equalTo: container.trailingAnchor).isActive = true
        }
    }

    /// A service's row: what it is until it first runs, and its own buttons before Stop.
    func addControls(_ buttons: [NSButton], subtitle: String) {
        status.stringValue = subtitle
        for button in buttons {
            controls.insertArrangedSubview(button, at: controls.arrangedSubviews.count - 1)
        }
    }

    /// Open the console and run `arguments` in it.
    func run(arguments: [String], label: String, repoRoot: String?) {
        setExpanded(true)
        runAsFolded(arguments: arguments, label: label, repoRoot: repoRoot)
    }

    /// Stop what this console runs, then run `arguments` under a login bash in it, leaving it open or folded.
    func runAsFolded(arguments: [String], label: String, repoRoot: String?) {
        runner?.stop()
        if clearsOnRun { textView.string = "" }
        let place = repoRoot.map { " @ \(($0 as NSString).lastPathComponent)" } ?? ""
        append("\n── \(label)\(place) ─────────────\n")
        status.stringValue = "running…"
        status.textColor = .secondaryLabelColor
        stopButton.isHidden = false

        let next = CommandRunner()
        next.onOutput = { [weak self] in self?.append($0) }
        next.onExit = { [weak self] in self?.finished($0) }
        runner = next
        let env = repoRoot.map { ["DEVPANEL_REPO_ROOT": $0] }
        next.run(executable: "/bin/bash", arguments: ["-l"] + arguments, environment: env)
    }

    private func finished(_ code: Int32) {
        stopButton.isHidden = true
        status.stringValue = code == 0 ? "done ✓" : "exited \(code)"
        status.textColor = code == 0 ? .systemGreen : .systemRed
    }

    func stop() { runner?.stop() }

    @objc private func stopRunning() { stop() }

    @objc private func toggle() { setExpanded(!isExpanded) }

    func setOpen(_ on: Bool) { if isExpanded != on { setExpanded(on) } }

    private func setExpanded(_ on: Bool) {
        isExpanded = on
        scroll.isHidden = !on
        updateDisclosureTitle()
        onLayoutChange?()
    }

    private func updateDisclosureTitle() {
        disclosure.title = (isExpanded ? "▾ " : "▸ ") + titleText
    }

    private func append(_ text: String) {
        let clean = text.replacingOccurrences(
            of: "\u{1B}\\[[0-9;]*m", with: "", options: .regularExpression)
        textView.textStorage?.append(NSAttributedString(
            string: clean,
            attributes: [
                .font: NSFont.monospacedSystemFont(ofSize: 11, weight: .regular),
                .foregroundColor: logColor,
            ]))
        textView.scrollToEndOfDocument(nil)
    }
}
