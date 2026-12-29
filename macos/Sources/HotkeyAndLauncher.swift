import AppKit
import Carbon.HIToolbox
import Foundation

final class GlobalHotKeyManager {
    private var hotKeyRef: EventHotKeyRef?
    private var eventHandlerRef: EventHandlerRef?
    private let onTrigger: () -> Void

    init(onTrigger: @escaping () -> Void) {
        self.onTrigger = onTrigger
    }

    /// Registers Option+Space via Carbon RegisterEventHotKey (no Accessibility permission required).
    func registerOptionSpace() {
        var eventType = EventTypeSpec(
            eventClass: OSType(kEventClassKeyboard),
            eventKind: UInt32(kEventHotKeyPressed)
        )

        let selfPtr = Unmanaged.passUnretained(self).toOpaque()
        let statusHandler = InstallEventHandler(
            GetApplicationEventTarget(),
            { (_: EventHandlerCallRef?, _: EventRef?, userData: UnsafeMutableRawPointer?) -> OSStatus in
                guard let userData else { return noErr }
                let manager = Unmanaged<GlobalHotKeyManager>.fromOpaque(userData).takeUnretainedValue()
                DispatchQueue.main.async {
                    manager.onTrigger()
                }
                return noErr
            },
            1,
            &eventType,
            selfPtr,
            &eventHandlerRef
        )
        guard statusHandler == noErr else { return }

        let hotKeyID = EventHotKeyID(signature: OSType(0x474D4844), id: 1) // 'GMHD'
        RegisterEventHotKey(
            UInt32(kVK_Space),
            UInt32(optionKey),
            hotKeyID,
            GetApplicationEventTarget(),
            0,
            &hotKeyRef
        )
    }

    deinit {
        if let ref = hotKeyRef {
            UnregisterEventHotKey(ref)
        }
        if let handler = eventHandlerRef {
            RemoveEventHandler(handler)
        }
    }
}

enum CompanionLauncher {
    static let geminiAppPaths = [
        "/Applications/Gemini.app",
        FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications/Gemini.app").path
    ]

    static let browserAppCandidates = [
        ("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "Chrome"),
        ("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge", "Edge"),
        ("/Applications/Brave Browser.app/Contents/MacOS/Brave Browser", "Brave")
    ]

    static func copyToPasteboard(_ text: String) {
        let pb = NSPasteboard.general
        pb.clearContents()
        pb.setString(text, forType: .string)
    }

    static func makeHandoffPrompt(for task: GemHudTask?) -> String {
        if let task {
            return "@GemHUD 请调用 claim_task_bundle 拉取任务 \(task.id)，按工单完成后调用 submit_task_bundle 提交。"
        }
        return "@GemHUD 请调用 claim_task_bundle 拉取当前待处理工单。"
    }

    static func isGeminiDesktopInstalled() -> String? {
        for p in geminiAppPaths {
            if FileManager.default.fileExists(atPath: p) {
                return p
            }
        }
        return nil
    }

    /// Prioritizes Gemini for Mac desktop app; falls back to Chrome/Edge `--app` window.
    @discardableResult
    static func launchCompanion(workspacePath: String?) -> String {
        let folderName = workspacePath.map { URL(fileURLWithPath: $0).lastPathComponent } ?? "工作区"

        if let appPath = isGeminiDesktopInstalled() {
            let appURL = URL(fileURLWithPath: appPath)
            let config = NSWorkspace.OpenConfiguration()
            config.activates = true
            NSWorkspace.shared.openApplication(at: appURL, configuration: config) { _, _ in }
            return "已复制指令并唤起 Gemini · 按 ⌘. 切到 Task 模式并确认 Folders 已勾选 \(folderName)"
        }

        // Fallback: standalone browser --app window pointing to Gemini Web DevMode
        let targetURL = "https://gemini.google.com/devmode"
        for (exe, name) in browserAppCandidates {
            if FileManager.default.fileExists(atPath: exe) {
                let proc = Process()
                proc.executableURL = URL(fileURLWithPath: exe)
                proc.arguments = ["--app=\(targetURL)", "--new-window"]
                try? proc.run()
                return "未检测到 Gemini 桌面版 · 已打开 \(name) 独立伴侣窗"
            }
        }

        if let url = URL(string: targetURL) {
            NSWorkspace.shared.open(url)
        }
        return "已复制指令并在默认浏览器打开 Gemini Web DevMode"
    }
}
