import AppKit
import Foundation
import SwiftUI

final class HudPanel: NSPanel {
    override var canBecomeKey: Bool { true }
    override var canBecomeMain: Bool { false }

    init(contentViewController: NSViewController) {
        super.init(
            contentRect: NSRect(x: 0, y: 0, width: HudRootView.width, height: 120),
            styleMask: [.nonactivatingPanel, .borderless, .fullSizeContentView],
            backing: .buffered,
            defer: false
        )
        self.isFloatingPanel = true
        self.level = .statusBar
        self.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .transient]
        self.backgroundColor = .clear
        self.isOpaque = false
        self.hasShadow = true
        self.isMovableByWindowBackground = true
        self.hidesOnDeactivate = false
        self.contentViewController = contentViewController
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate {
    private let bridge = BackendBridge(port: 43120)
    private var statusItem: NSStatusItem!
    private var panel: HudPanel!
    private var hostingController: NSHostingController<HudRootView>!
    private var hotKeyManager: GlobalHotKeyManager!
    private var globalClickMonitor: Any?
    private let statusMenu = NSMenu()

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.accessory)

        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        statusMenu.delegate = self

        if let button = statusItem.button {
            button.target = self
            button.action = #selector(onStatusItemClick(_:))
            button.sendAction(on: [.leftMouseUp, .rightMouseUp])
        }
        updateStatusIcon()

        let rootView = HudRootView(
            bridge: bridge,
            onDismiss: { [weak self] in
                self?.hideHud()
            },
            onOpenMenu: { [weak self] in
                self?.showContextMenu()
            },
            onContentSizeChanged: { [weak self] in
                DispatchQueue.main.async {
                    self?.resizeAndAnchorUnderMenuBar(animated: true)
                }
            }
        )
        hostingController = NSHostingController(rootView: rootView)
        panel = HudPanel(contentViewController: hostingController)
        applyThemeAppearance(bridge.theme)

        bridge.onRequestShowHud = { [weak self] in
            self?.showHud()
        }
        bridge.onStateUpdated = { [weak self] in
            self?.updateStatusIcon()
            if self?.panel.isVisible == true {
                self?.resizeAndAnchorUnderMenuBar(animated: false)
            }
        }
        bridge.onThemeChanged = { [weak self] theme in
            self?.applyThemeAppearance(theme)
        }

        hotKeyManager = GlobalHotKeyManager { [weak self] in
            guard let self else { return }
            self.bridge.handoffCurrentTask()
            self.showHud()
        }
        hotKeyManager.registerOptionSpace()

        bridge.start()
        // Show compact panel anchored cleanly beneath the menu bar icon on launch
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in
            self?.showHud()
        }
    }

    func applicationWillTerminate(_ notification: Notification) {
        stopGlobalClickMonitor()
        bridge.stopManagedCore()
    }

    @objc private func onStatusItemClick(_ sender: NSStatusBarButton) {
        guard let event = NSApp.currentEvent else {
            toggleHud()
            return
        }
        if event.type == .rightMouseUp || event.modifierFlags.contains(.control) {
            showContextMenu()
        } else {
            toggleHud()
        }
    }

    private func showContextMenu() {
        guard let button = statusItem.button else { return }
        rebuildMenu()
        statusMenu.popUp(
            positioning: nil,
            at: NSPoint(x: 0, y: button.bounds.height + 4),
            in: button
        )
    }

    private func applyThemeAppearance(_ theme: GemHudTheme) {
        switch theme {
        case .system:
            panel.appearance = nil
        case .dark:
            panel.appearance = NSAppearance(named: .darkAqua)
        case .light, .sepia:
            panel.appearance = NSAppearance(named: .aqua)
        }
    }

    private func updateStatusIcon() {
        guard let button = statusItem.button else { return }
        let pendingCount = bridge.state?.tasks.filter { $0.status == "pending" }.count ?? 0
        let symbolName = pendingCount > 0 ? "tray.and.arrow.down.fill" : "sparkles"
        let img = NSImage(systemSymbolName: symbolName, accessibilityDescription: "GemHUD")
        img?.isTemplate = true
        button.image = img
        button.imagePosition = pendingCount > 0 ? .imageLeading : .imageOnly
        button.title = pendingCount > 0 ? "\(pendingCount)" : ""
        button.font = NSFont.monospacedDigitSystemFont(ofSize: 11, weight: .semibold)
    }

    private func computeAnchoredFrame() -> NSRect {
        hostingController.view.layoutSubtreeIfNeeded()
        let fitting = hostingController.sizeThatFits(in: NSSize(width: HudRootView.width, height: 480))
        let panelWidth = HudRootView.width
        let panelHeight = max(84, min(fitting.height, 420))

        let screen = statusItem.button?.window?.screen ?? NSScreen.main ?? NSScreen.screens.first
        let vf = screen?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)

        var x = vf.maxX - panelWidth - 10
        var y = vf.maxY - panelHeight - 6

        if let button = statusItem.button, let btnWin = button.window {
            let btnRect = btnWin.convertToScreen(button.bounds)
            // Center horizontally beneath menu bar icon, clamped safely inside screen bounds
            let centeredX = btnRect.midX - panelWidth / 2.0
            x = min(max(vf.minX + 8, centeredX), vf.maxX - panelWidth - 8)
            // Anchor snugly 5pt beneath the top menu bar icon
            y = min(btnRect.minY - panelHeight - 5, vf.maxY - panelHeight - 4)
        }

        return NSRect(x: round(x), y: round(y), width: panelWidth, height: round(panelHeight))
    }

    private func resizeAndAnchorUnderMenuBar(animated: Bool) {
        let target = computeAnchoredFrame()
        if animated && panel.isVisible {
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.14
                ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
                panel.animator().setFrame(target, display: true)
            }
        } else {
            panel.setFrame(target, display: true)
        }
    }

    private func toggleHud() {
        if panel.isVisible {
            hideHud()
        } else {
            showHud()
        }
    }

    private func showHud() {
        let endFrame = computeAnchoredFrame()
        if !panel.isVisible {
            panel.alphaValue = 0
            var startFrame = endFrame
            startFrame.origin.y += 8
            panel.setFrame(startFrame, display: false)
            panel.orderFrontRegardless()
            NSAnimationContext.runAnimationGroup { ctx in
                ctx.duration = 0.18
                ctx.timingFunction = CAMediaTimingFunction(name: .easeOut)
                panel.animator().alphaValue = 1
                panel.animator().setFrame(endFrame, display: true)
            }
        } else {
            panel.setFrame(endFrame, display: true)
            panel.orderFrontRegardless()
        }
        startGlobalClickMonitor()
    }

    private func hideHud() {
        stopGlobalClickMonitor()
        NSAnimationContext.runAnimationGroup({ ctx in
            ctx.duration = 0.12
            ctx.timingFunction = CAMediaTimingFunction(name: .easeIn)
            panel.animator().alphaValue = 0
        }, completionHandler: {
            Task { @MainActor in
                self.panel.orderOut(nil)
            }
        })
    }

    private func startGlobalClickMonitor() {
        stopGlobalClickMonitor()
        globalClickMonitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in
            Task { @MainActor in
                guard let self, self.panel.isVisible else { return }
                // Do not auto-dismiss if user clicked the status bar button itself (handled by toggle)
                let mouseLoc = NSEvent.mouseLocation
                if self.panel.frame.contains(mouseLoc) { return }
                if let btn = self.statusItem.button, let btnWin = btn.window {
                    let btnScreen = btnWin.convertToScreen(btn.bounds)
                    if btnScreen.contains(mouseLoc) { return }
                }
                self.hideHud()
            }
        }
    }

    private func stopGlobalClickMonitor() {
        if let monitor = globalClickMonitor {
            NSEvent.removeMonitor(monitor)
            globalClickMonitor = nil
        }
    }

    private func rebuildMenu() {
        statusMenu.removeAllItems()

        let statusTitle = bridge.connected ? "● Core 运行中 (127.0.0.1:\(bridge.port))" : "○ Core 未连接"
        let statusEntry = NSMenuItem(title: statusTitle, action: nil, keyEquivalent: "")
        statusEntry.isEnabled = false
        statusMenu.addItem(statusEntry)

        if let metrics = bridge.state?.metrics {
            let stats = NSMenuItem(
                title: "省额 ~\(metrics.totalEstimatedTokensSaved) tok · 已完成 \(metrics.totalTasksCompleted) 单",
                action: nil,
                keyEquivalent: ""
            )
            stats.isEnabled = false
            statusMenu.addItem(stats)
        }

        statusMenu.addItem(.separator())

        let toggleHudItem = NSMenuItem(
            title: panel.isVisible ? "收起浮窗" : "展开浮窗",
            action: #selector(onToggleHud),
            keyEquivalent: "h"
        )
        toggleHudItem.target = self
        statusMenu.addItem(toggleHudItem)

        let handoffItem = NSMenuItem(
            title: "一键接单唤起 Gemini (⌥Space)",
            action: #selector(onHandoff),
            keyEquivalent: ""
        )
        handoffItem.target = self
        statusMenu.addItem(handoffItem)

        statusMenu.addItem(.separator())

        let wsMenu = NSMenu()
        let activeWs = bridge.state?.activeWorkspace
        for ws in bridge.state?.recentWorkspaces ?? [] {
            let name = URL(fileURLWithPath: ws).lastPathComponent
            let item = NSMenuItem(title: "\(name)  (\(ws))", action: #selector(onSelectWorkspace(_:)), keyEquivalent: "")
            item.representedObject = ws
            item.state = (ws == activeWs) ? .on : .off
            item.target = self
            wsMenu.addItem(item)
        }
        let wsParent = NSMenuItem(title: "切换活跃工作区", action: nil, keyEquivalent: "")
        wsParent.submenu = wsMenu
        statusMenu.addItem(wsParent)

        let copyStdio = NSMenuItem(title: "复制动态 mcp-stdio 命令", action: #selector(onCopyStdio), keyEquivalent: "")
        copyStdio.target = self
        statusMenu.addItem(copyStdio)

        let tunnelRunning = bridge.state?.tunnel != nil
        let tunnelToggle = NSMenuItem(
            title: tunnelRunning ? "停止 HTTPS 隧道" : "启动 cloudflared 隧道",
            action: #selector(onToggleTunnel),
            keyEquivalent: ""
        )
        tunnelToggle.target = self
        statusMenu.addItem(tunnelToggle)

        if tunnelRunning {
            let copyUrl = NSMenuItem(title: "复制 HTTPS MCP 地址", action: #selector(onCopyTunnelUrl), keyEquivalent: "")
            copyUrl.target = self
            statusMenu.addItem(copyUrl)
        }

        let themeMenu = NSMenu()
        for t in GemHudTheme.allCases {
            let item = NSMenuItem(title: t.label, action: #selector(onSelectTheme(_:)), keyEquivalent: "")
            item.representedObject = t.rawValue
            item.state = (t == bridge.theme) ? .on : .off
            item.target = self
            themeMenu.addItem(item)
        }
        let themeParent = NSMenuItem(title: "主题外观", action: nil, keyEquivalent: "")
        themeParent.submenu = themeMenu
        statusMenu.addItem(themeParent)

        statusMenu.addItem(.separator())

        let quitItem = NSMenuItem(title: "退出 GemHUD", action: #selector(onQuit), keyEquivalent: "q")
        quitItem.target = self
        statusMenu.addItem(quitItem)
    }

    @objc private func onToggleHud() { toggleHud() }
    @objc private func onHandoff() { bridge.handoffCurrentTask(); showHud() }
    @objc private func onSelectWorkspace(_ sender: NSMenuItem) {
        if let path = sender.representedObject as? String { bridge.switchWorkspace(path: path) }
    }
    @objc private func onCopyStdio() { bridge.copyStdioCommand() }
    @objc private func onToggleTunnel() { bridge.toggleTunnel() }
    @objc private func onCopyTunnelUrl() { bridge.copyTunnelUrl() }
    @objc private func onSelectTheme(_ sender: NSMenuItem) {
        if let raw = sender.representedObject as? String, let t = GemHudTheme(rawValue: raw) {
            bridge.theme = t
        }
    }
    @objc private func onQuit() { NSApp.terminate(nil) }
}
