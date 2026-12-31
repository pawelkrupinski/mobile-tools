import AppKit

extension AppDelegate {
    // MARK: sizing

    /// Folded (both consoles closed) → fixed narrow size that just fits the
    /// buttons. Expanded → freely resizable, width remembered. The panel grows
    /// downward from its top-left and is kept within the visible screen.
    func relayout() {
        guard let root = panel.contentView else { return }
        let fit = root.fittingSize
        let topLeft = NSPoint(x: panel.frame.minX, y: panel.frame.maxY)
        relayouting = true
        if anyExpanded {
            panel.contentMinSize = NSSize(width: fit.width, height: fit.height)
            panel.contentMaxSize = NSSize(width: 4000, height: 4000)
            let w = max(expandedWidth, fit.width)
            let h = max(root.frame.height, fit.height)
            panel.setContentSize(NSSize(width: w, height: h))
        } else {
            panel.contentMinSize = fit               // lock to the narrow size
            panel.contentMaxSize = fit
            panel.setContentSize(fit)
        }
        panel.setFrameTopLeftPoint(topLeft)          // grow downward, not upward
        clampToScreen()
        relayouting = false
    }

    /// Slide (and if necessary shrink) the panel so it stays fully on screen.
    private func clampToScreen() {
        guard let vf = (panel.screen ?? NSScreen.main)?.visibleFrame else { return }
        var f = panel.frame
        f.size.width = min(f.size.width, vf.width)
        f.size.height = min(f.size.height, vf.height)
        if f.maxX > vf.maxX { f.origin.x = vf.maxX - f.width }
        if f.minX < vf.minX { f.origin.x = vf.minX }
        if f.maxY > vf.maxY { f.origin.y = vf.maxY - f.height }
        if f.minY < vf.minY { f.origin.y = vf.minY }
        if f != panel.frame { panel.setFrame(f, display: true) }
    }

    func windowDidResize(_ notification: Notification) {
        guard !relayouting, anyExpanded,
              let w = panel.contentView?.frame.width else { return }
        expandedWidth = w                            // remember the hand-set width
    }
}
