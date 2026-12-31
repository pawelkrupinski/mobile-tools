import AppKit

// MARK: - Log text view (selectable, ⌘C / ⌘A even from a floating panel)

final class LogTextView: NSTextView {
    // A nonactivating panel won't get keyboard events unless the app is active,
    // so clicking the log activates DevPanel and makes this view first responder.
    override func mouseDown(with event: NSEvent) {
        NSApp.activate(ignoringOtherApps: true)
        window?.makeFirstResponder(self)
        super.mouseDown(with: event)
    }

    // Backstop in case the menu's key equivalents don't fire for an accessory app.
    override func performKeyEquivalent(with event: NSEvent) -> Bool {
        if event.modifierFlags.contains(.command) {
            switch event.charactersIgnoringModifiers {
            case "c": if NSApp.sendAction(#selector(NSText.copy(_:)), to: nil, from: self) { return true }
            case "a": if NSApp.sendAction(#selector(NSText.selectAll(_:)), to: nil, from: self) { return true }
            default: break
            }
        }
        return super.performKeyEquivalent(with: event)
    }
}
