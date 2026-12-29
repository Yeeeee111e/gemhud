import AppKit
import Foundation
import SwiftUI
import UserNotifications

@MainActor
final class BackendBridge: ObservableObject {
    @Published var state: GemHudState?
    @Published var connected: Bool = false
    @Published var theme: GemHudTheme = .dark {
        didSet {
            UserDefaults.standard.set(theme.rawValue, forKey: "gemhud.theme")
            onThemeChanged?(theme)
        }
    }
    @Published var cardMode: HudCardMode = .overview
    @Published var diffText: String = ""
    @Published var diffLoading: Bool = false
    @Published var tunnelBusy: Bool = false
    @Published var toastMessage: String?

    var onRequestShowHud: (() -> Void)?
    var onStateUpdated: (() -> Void)?
    var onThemeChanged: ((GemHudTheme) -> Void)?

    let port: Int
    private var baseURL: URL { URL(string: "http://127.0.0.1:\(port)")! }
    private var managedProcess: Process?
    private var sseTask: Task<Void, Never>?
    private var seenPendingIds: Set<String> = []
    private var seenCompletedIds: Set<String> = []
    private var ackedIds: Set<String> = []
    private var initialLoaded = false
    private var toastClearTask: Task<Void, Never>?

    init(port: Int = 43120) {
        self.port = port
        if let raw = UserDefaults.standard.string(forKey: "gemhud.theme"),
           let saved = GemHudTheme(rawValue: raw) {
            self.theme = saved
        }
    }

    func start() {
        setupNotificationsIfBundled()
        Task {
            let alive = await checkHealth()
            if !alive {
                spawnLocalCoreIfAvailable()
                for _ in 0..<20 {
                    try? await Task.sleep(nanoseconds: 200_000_000)
                    if await checkHealth() { break }
                }
            }
            await refreshState()
            startEventStream()
        }
    }

    func stopManagedCore() {
        sseTask?.cancel()
        sseTask = nil
        if let proc = managedProcess, proc.isRunning {
            proc.terminate()
        }
        managedProcess = nil
    }

    private func setupNotificationsIfBundled() {
        guard Bundle.main.bundleURL.pathExtension == "app" else { return }
        UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
    }

    private func postNotification(title: String, body: String) {
        guard Bundle.main.bundleURL.pathExtension == "app" else { return }
        let content = UNMutableNotificationContent()
        content.title = title
        content.body = body
        content.sound = .default
        let req = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
        UNUserNotificationCenter.current().add(req) { _ in }
    }

    func showToast(_ message: String) {
        toastClearTask?.cancel()
        toastMessage = message
        toastClearTask = Task {
            try? await Task.sleep(nanoseconds: 3_500_000_000)
            if !Task.isCancelled {
                self.toastMessage = nil
            }
        }
    }

    private func findNodeExecutable() -> String? {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let candidates = [
            "\(home)/.local/node/bin/node",
            "/opt/homebrew/bin/node",
            "/usr/local/bin/node",
            "/usr/bin/node"
        ]
        for c in candidates {
            if FileManager.default.isExecutableFile(atPath: c) { return c }
        }
        return nil
    }

    private func findCliEntry() -> String? {
        let home = FileManager.default.homeDirectoryForCurrentUser.path
        let bundleParent = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().path
        let candidates = [
            "\(home)/.local/share/gemhud/runtime/dist/cli/index.js",
            "\(bundleParent)/dist/cli/index.js",
            "\(FileManager.default.currentDirectoryPath)/dist/cli/index.js"
        ]
        for c in candidates {
            if FileManager.default.fileExists(atPath: c) { return c }
        }
        return nil
    }

    private func spawnLocalCoreIfAvailable() {
        guard let node = findNodeExecutable(), let entry = findCliEntry() else {
            showToast("未找到 GemHUD Core 运行时，请先运行 npm run install:runtime")
            return
        }
        let proc = Process()
        proc.executableURL = URL(fileURLWithPath: node)
        proc.arguments = [entry, "serve", "--port", "\(port)"]
        proc.standardOutput = Pipe()
        proc.standardError = Pipe()
        do {
            try proc.run()
            self.managedProcess = proc
        } catch {
            showToast("启动本地 Core 失败：\(error.localizedDescription)")
        }
    }

    private func checkHealth() async -> Bool {
        let url = baseURL.appendingPathComponent("health")
        var req = URLRequest(url: url)
        req.timeoutInterval = 0.4
        do {
            let (_, resp) = try await URLSession.shared.data(for: req)
            let ok = (resp as? HTTPURLResponse)?.statusCode == 200
            self.connected = ok
            return ok
        } catch {
            self.connected = false
            return false
        }
    }

    func refreshState() async {
        let url = baseURL.appendingPathComponent("api/state")
        var req = URLRequest(url: url)
        req.timeoutInterval = 3.0
        do {
            let (data, resp) = try await URLSession.shared.data(for: req)
            guard (resp as? HTTPURLResponse)?.statusCode == 200 else {
                self.connected = false
                return
            }
            let decoded = try JSONDecoder().decode(GemHudState.self, from: data)
            self.connected = true
            self.state = decoded
            handleTaskTransitions(decoded)
            onStateUpdated?()
        } catch {
            self.connected = false
            onStateUpdated?()
        }
    }

    private func handleTaskTransitions(_ newState: GemHudState) {
        let pendingTasks = newState.tasks.filter { $0.status == "pending" }
        let completedTasks = newState.tasks.filter {
            $0.status == "submitted" || $0.status == "verified" || $0.status == "failed"
        }

        if !initialLoaded {
            initialLoaded = true
            seenPendingIds = Set(pendingTasks.map(\.id))
            seenCompletedIds = Set(completedTasks.map(\.id))
            if let latestPending = pendingTasks.last {
                cardMode = .pending(latestPending)
            } else if let latestDone = completedTasks.last {
                cardMode = .completed(latestDone)
                if let txId = latestDone.txId {
                    Task { await fetchDiff(txId: txId) }
                }
            }
            return
        }

        // Newly dispatched task -> smoothly pop floating HUD!
        for t in pendingTasks where !seenPendingIds.contains(t.id) {
            seenPendingIds.insert(t.id)
            cardMode = .pending(t)
            diffText = ""
            onRequestShowHud?()
        }

        // Newly completed task -> pop acceptance card + native notification!
        for t in completedTasks where !seenCompletedIds.contains(t.id) {
            seenCompletedIds.insert(t.id)
            cardMode = .completed(t)
            if let txId = t.txId {
                Task { await fetchDiff(txId: txId) }
            }
            let summary = t.compactReport?.summary ?? t.title
            postNotification(title: "GemHUD · \(t.statusLabel) (#\(t.id))", body: summary)
            onRequestShowHud?()
        }

        // Refresh currently displayed task if its status updated
        switch cardMode {
        case .pending(let cur):
            if let updated = newState.tasks.first(where: { $0.id == cur.id }) {
                if updated.status == "submitted" || updated.status == "verified" || updated.status == "failed" {
                    cardMode = .completed(updated)
                    if let txId = updated.txId {
                        Task { await fetchDiff(txId: txId) }
                    }
                } else if updated.status == "rolled_back" {
                    cardMode = .overview
                } else {
                    cardMode = .pending(updated)
                }
            }
        case .completed(let cur):
            if let updated = newState.tasks.first(where: { $0.id == cur.id }) {
                if updated.status == "rolled_back" {
                    cardMode = .completed(updated)
                }
            }
        case .overview:
            break
        }
    }

    private func startEventStream() {
        sseTask?.cancel()
        sseTask = Task {
            let url = baseURL.appendingPathComponent("api/events")
            while !Task.isCancelled {
                do {
                    var req = URLRequest(url: url)
                    req.timeoutInterval = 3600
                    let (bytes, resp) = try await URLSession.shared.bytes(for: req)
                    guard (resp as? HTTPURLResponse)?.statusCode == 200 else {
                        self.connected = false
                        try? await Task.sleep(nanoseconds: 1_500_000_000)
                        continue
                    }
                    self.connected = true
                    for try await line in bytes.lines {
                        if Task.isCancelled { break }
                        if line.hasPrefix("event:") {
                            await refreshState()
                        }
                    }
                } catch {
                    self.connected = false
                    if Task.isCancelled { break }
                    try? await Task.sleep(nanoseconds: 1_500_000_000)
                }
            }
        }
    }

    func fetchDiff(txId: String) async {
        diffLoading = true
        defer { diffLoading = false }
        let safeTx = txId.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? txId
        let url = baseURL.appendingPathComponent("api/diff/\(safeTx)")
        do {
            let (data, resp) = try await URLSession.shared.data(from: url)
            guard (resp as? HTTPURLResponse)?.statusCode == 200 else { return }
            let decoded = try JSONDecoder().decode(GemHudDiffResponse.self, from: data)
            diffText = decoded.diff
        } catch {
            diffText = ""
        }
    }

    func switchWorkspace(path: String) {
        Task {
            let url = baseURL.appendingPathComponent("api/workspace")
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try? JSONSerialization.data(withJSONObject: ["path": path])
            do {
                let (_, resp) = try await URLSession.shared.data(for: req)
                if (resp as? HTTPURLResponse)?.statusCode == 200 {
                    let name = URL(fileURLWithPath: path).lastPathComponent
                    showToast("已切换工作区：\(name) · 记得在 Gemini Folders 勾选它")
                    await refreshState()
                }
            } catch {
                showToast("切换工作区失败")
            }
        }
    }

    func rollback(txId: String) {
        Task {
            let url = baseURL.appendingPathComponent("api/rollback")
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try? JSONSerialization.data(withJSONObject: ["txId": txId])
            do {
                let (data, resp) = try await URLSession.shared.data(for: req)
                if (resp as? HTTPURLResponse)?.statusCode == 200 {
                    showToast("已回滚快照 \(txId)")
                    await refreshState()
                } else {
                    let msg = String(data: data, encoding: .utf8) ?? "未知错误"
                    showToast("回滚失败：\(msg)")
                }
            } catch {
                showToast("回滚请求失败")
            }
        }
    }

    func toggleTunnel() {
        guard !tunnelBusy else { return }
        tunnelBusy = true
        let isRunning = state?.tunnel != nil
        Task {
            defer { self.tunnelBusy = false }
            let endpoint = isRunning ? "api/tunnel/stop" : "api/tunnel/start"
            let url = baseURL.appendingPathComponent(endpoint)
            var req = URLRequest(url: url)
            req.httpMethod = "POST"
            req.timeoutInterval = 30
            do {
                let (data, resp) = try await URLSession.shared.data(for: req)
                if (resp as? HTTPURLResponse)?.statusCode == 200 {
                    if isRunning {
                        showToast("已停止 Mode B HTTPS 隧道")
                    } else if let tunnel = try? JSONDecoder().decode(GemHudTunnel.self, from: data) {
                        CompanionLauncher.copyToPasteboard(tunnel.mcpUrl)
                        showToast("隧道已启动并复制 HTTPS MCP 地址")
                    }
                    await refreshState()
                } else {
                    let msg = String(data: data, encoding: .utf8) ?? "请先运行 npm run setup:cloudflared"
                    showToast("隧道操作失败：\(msg)")
                }
            } catch {
                showToast("隧道启动超时，请检查 cloudflared 安装")
            }
        }
    }

    func handoffCurrentTask() {
        let currentTask: GemHudTask?
        if case .pending(let t) = cardMode {
            currentTask = t
        } else {
            currentTask = state?.tasks.last(where: { $0.status == "pending" })
        }
        let prompt = CompanionLauncher.makeHandoffPrompt(for: currentTask)
        CompanionLauncher.copyToPasteboard(prompt)
        let msg = CompanionLauncher.launchCompanion(workspacePath: state?.activeWorkspace)
        showToast(msg)
    }

    func approveAndDismiss(_ task: GemHudTask) {
        ackedIds.insert(task.id)
        if let nextPending = state?.tasks.last(where: { $0.status == "pending" }) {
            cardMode = .pending(nextPending)
        } else {
            cardMode = .overview
        }
        showToast("已放行 #\(task.id)")
    }

    func cycleTheme() {
        theme = theme.next
    }

    func copyStdioCommand() {
        guard let cmd = state?.stdioCommand else { return }
        CompanionLauncher.copyToPasteboard(cmd)
        showToast("已复制动态 mcp-stdio 启动命令")
    }

    func copyTunnelUrl() {
        guard let url = state?.tunnel?.mcpUrl else { return }
        CompanionLauncher.copyToPasteboard(url)
        showToast("已复制 HTTPS MCP 地址")
    }
}
