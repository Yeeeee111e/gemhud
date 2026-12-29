import AppKit
import SwiftUI

struct VisualEffectBackground: NSViewRepresentable {
    let material: NSVisualEffectView.Material
    let blendingMode: NSVisualEffectView.BlendingMode

    func makeNSView(context: Context) -> NSVisualEffectView {
        let view = NSVisualEffectView()
        view.material = material
        view.blendingMode = blendingMode
        view.state = .active
        return view
    }

    func updateNSView(_ nsView: NSVisualEffectView, context: Context) {
        nsView.material = material
        nsView.blendingMode = blendingMode
        nsView.state = .active
    }
}

struct HudRootView: View {
    static let width: CGFloat = 312

    @ObservedObject var bridge: BackendBridge
    let onDismiss: () -> Void
    let onOpenMenu: () -> Void
    let onContentSizeChanged: () -> Void

    private var isSepia: Bool { bridge.theme == .sepia }
    private var primaryText: Color { isSepia ? Color(red: 0.24, green: 0.19, blue: 0.14) : .primary }
    private var secondaryText: Color { isSepia ? Color(red: 0.45, green: 0.37, blue: 0.28) : .secondary }
    private var cardOverlay: Color {
        switch bridge.theme {
        case .sepia: return Color(red: 0.96, green: 0.93, blue: 0.85).opacity(0.88)
        case .light: return Color.white.opacity(0.45)
        case .dark: return Color.black.opacity(0.28)
        case .system: return Color.primary.opacity(0.03)
        }
    }
    private var surfaceFill: Color {
        isSepia ? Color(red: 0.90, green: 0.85, blue: 0.74).opacity(0.70) : Color.primary.opacity(0.07)
    }

    private var workspaceBasename: String {
        guard let ws = bridge.state?.activeWorkspace else { return "未绑定" }
        return URL(fileURLWithPath: ws).lastPathComponent
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            headerBar

            switch bridge.cardMode {
            case .pending(let task):
                pendingTaskView(task)
            case .completed(let task):
                completedTaskView(task)
            case .overview:
                overviewView
            }

            if let toast = bridge.toastMessage {
                HStack(spacing: 5) {
                    Image(systemName: "checkmark.circle.fill")
                        .font(.system(size: 10))
                        .foregroundColor(isSepia ? Color(red: 0.28, green: 0.50, blue: 0.30) : .accentColor)
                    Text(toast)
                        .font(.system(size: 10.5))
                        .foregroundColor(primaryText)
                        .lineLimit(2)
                        .fixedSize(horizontal: false, vertical: true)
                }
                .padding(.horizontal, 8)
                .padding(.vertical, 5)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(surfaceFill, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            }
        }
        .padding(10)
        .frame(width: Self.width, alignment: .topLeading)
        .fixedSize(horizontal: true, vertical: true)
        .background(
            ZStack {
                VisualEffectBackground(material: .popover, blendingMode: .behindWindow)
                cardOverlay
            }
        )
        .clipShape(RoundedRectangle(cornerRadius: 13, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 13, style: .continuous)
                .strokeBorder(Color.primary.opacity(0.14), lineWidth: 0.65)
        )
        .onChange(of: bridge.cardMode) { _ in onContentSizeChanged() }
        .onChange(of: bridge.diffText) { _ in onContentSizeChanged() }
        .onChange(of: bridge.toastMessage) { _ in onContentSizeChanged() }
        .onChange(of: bridge.diffLoading) { _ in onContentSizeChanged() }
    }

    private var headerBar: some View {
        HStack(spacing: 6) {
            Circle()
                .fill(bridge.connected ? Color.green : Color.orange)
                .frame(width: 6, height: 6)

            Text("GemHUD")
                .font(.system(size: 12, weight: .semibold))
                .foregroundColor(primaryText)

            Button {
                bridge.cardMode = .overview
            } label: {
                HStack(spacing: 3) {
                    Image(systemName: "folder")
                        .font(.system(size: 9))
                    Text(workspaceBasename)
                        .font(.system(size: 10))
                        .lineLimit(1)
                }
                .padding(.horizontal, 6)
                .padding(.vertical, 2)
                .background(surfaceFill, in: Capsule())
                .foregroundColor(secondaryText)
            }
            .buttonStyle(.plain)

            Spacer(minLength: 4)

            Button {
                bridge.cycleTheme()
            } label: {
                Image(systemName: bridge.theme.icon)
                    .font(.system(size: 10))
                    .foregroundColor(secondaryText)
                    .frame(width: 20, height: 20)
                    .background(surfaceFill, in: Circle())
            }
            .buttonStyle(.plain)
            .help("主题：\(bridge.theme.label)")

            Button(action: onOpenMenu) {
                Image(systemName: "ellipsis")
                    .font(.system(size: 10, weight: .semibold))
                    .foregroundColor(secondaryText)
                    .frame(width: 20, height: 20)
                    .background(surfaceFill, in: Circle())
            }
            .buttonStyle(.plain)
            .help("更多选项")

            Button(action: onDismiss) {
                Image(systemName: "xmark")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundColor(secondaryText)
                    .frame(width: 20, height: 20)
                    .background(surfaceFill, in: Circle())
            }
            .buttonStyle(.plain)
            .help("收起到菜单栏")
        }
    }

    private func pendingTaskView(_ task: GemHudTask) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 5) {
                pill(task.mode == "slim" ? "瘦身" : "全量", tint: .blue)
                pill(task.riskLabel, tint: task.risk == "read" ? .green : (task.risk == "verify" ? .purple : .orange))
                Text("#\(task.id)")
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundColor(secondaryText)
                Spacer()
                Text("~\(task.estimatedTokensSaved)")
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundColor(secondaryText)
            }

            Text(task.title)
                .font(.system(size: 12.5, weight: .semibold))
                .foregroundColor(primaryText)
                .lineLimit(2)
                .fixedSize(horizontal: false, vertical: true)

            if !task.files.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(task.files.prefix(3), id: \.self) { file in
                        HStack(spacing: 4) {
                            Image(systemName: "doc.text")
                                .font(.system(size: 9))
                                .foregroundColor(secondaryText)
                            Text(file)
                                .font(.system(size: 10, design: .monospaced))
                                .foregroundColor(primaryText.opacity(0.9))
                                .lineLimit(1)
                                .truncationMode(.middle)
                        }
                    }
                    if task.files.count > 3 {
                        Text("+\(task.files.count - 3) 个文件")
                            .font(.system(size: 9.5))
                            .foregroundColor(secondaryText)
                    }
                }
                .padding(.horizontal, 7)
                .padding(.vertical, 5)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(surfaceFill, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            }

            HStack(spacing: 6) {
                Button {
                    bridge.handoffCurrentTask()
                } label: {
                    HStack(spacing: 4) {
                        Image(systemName: "sparkles")
                            .font(.system(size: 10, weight: .semibold))
                        Text("接单唤起")
                            .font(.system(size: 11.5, weight: .semibold))
                        Text("⌥Space")
                            .font(.system(size: 9, design: .monospaced))
                            .padding(.horizontal, 3.5)
                            .padding(.vertical, 1)
                            .background(Color.white.opacity(0.22), in: RoundedRectangle(cornerRadius: 3))
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 3)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)

                Button {
                    CompanionLauncher.copyToPasteboard(CompanionLauncher.makeHandoffPrompt(for: task))
                    bridge.showToast("已复制接单指令")
                } label: {
                    Image(systemName: "doc.on.doc")
                        .font(.system(size: 10))
                        .padding(.vertical, 3)
                        .padding(.horizontal, 4)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
                .help("复制接单指令")
            }
        }
    }

    private func completedTaskView(_ task: GemHudTask) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 5) {
                let statusColor: Color = task.status == "verified" ? .green : (task.status == "failed" ? .red : (task.status == "rolled_back" ? .secondary : .blue))
                pill(task.statusLabel, tint: statusColor)
                Text("#\(task.id)")
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundColor(secondaryText)
                Spacer()
                Text("省 ~\(task.compactReport?.tokensSavedEst ?? task.estimatedTokensSaved)")
                    .font(.system(size: 10, design: .monospaced))
                    .foregroundColor(secondaryText)
            }

            Text(task.compactReport?.summary ?? task.title)
                .font(.system(size: 11.5, weight: .medium))
                .foregroundColor(primaryText)
                .lineLimit(3)
                .fixedSize(horizontal: false, vertical: true)

            if bridge.diffLoading {
                HStack(spacing: 5) {
                    ProgressView().scaleEffect(0.55)
                    Text("加载 Diff...")
                        .font(.system(size: 10))
                        .foregroundColor(secondaryText)
                }
            } else if !bridge.diffText.isEmpty {
                ScrollView(.vertical, showsIndicators: true) {
                    VStack(alignment: .leading, spacing: 0.5) {
                        ForEach(Array(bridge.diffText.split(separator: "\n", omittingEmptySubsequences: false).prefix(28).enumerated()), id: \.offset) { _, line in
                            let s = String(line)
                            Text(s.isEmpty ? " " : s)
                                .font(.system(size: 9.5, design: .monospaced))
                                .foregroundColor(diffColor(s))
                                .frame(maxWidth: .infinity, alignment: .leading)
                        }
                    }
                    .padding(6)
                }
                .frame(height: min(110, max(44, CGFloat(bridge.diffText.split(separator: "\n").count) * 14 + 10)))
                .background(surfaceFill, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            }

            HStack(spacing: 6) {
                Button {
                    bridge.approveAndDismiss(task)
                } label: {
                    Text("放行")
                        .font(.system(size: 11.5, weight: .semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 2)
                }
                .buttonStyle(.borderedProminent)
                .controlSize(.small)

                if let txId = task.txId, task.status != "rolled_back" {
                    Button(role: .destructive) {
                        bridge.rollback(txId: txId)
                    } label: {
                        HStack(spacing: 3) {
                            Image(systemName: "arrow.uturn.backward")
                                .font(.system(size: 9.5))
                            Text("回滚")
                                .font(.system(size: 11.5))
                        }
                        .padding(.vertical, 2)
                        .padding(.horizontal, 6)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                }
            }
        }
    }

    private var overviewView: some View {
        let pendingCount = bridge.state?.tasks.filter { $0.status == "pending" }.count ?? 0
        let doneCount = bridge.state?.metrics.totalTasksCompleted ?? 0
        let tokensSaved = bridge.state?.metrics.totalEstimatedTokensSaved ?? 0

        return VStack(alignment: .leading, spacing: 7) {
            HStack(spacing: 6) {
                statBox(label: "待接", value: "\(pendingCount)")
                statBox(label: "完成", value: "\(doneCount)")
                statBox(label: "省额", value: "~\(tokensSaved)")
            }

            HStack(spacing: 6) {
                Button {
                    bridge.copyStdioCommand()
                } label: {
                    Label("复制 stdio", systemImage: "terminal")
                        .font(.system(size: 10.5))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 2)
                }
                .buttonStyle(.bordered)
                .controlSize(.small)

                Button {
                    bridge.toggleTunnel()
                } label: {
                    if bridge.tunnelBusy {
                        ProgressView().scaleEffect(0.55).frame(maxWidth: .infinity).padding(.vertical, 2)
                    } else {
                        Label(
                            bridge.state?.tunnel == nil ? "HTTPS 隧道" : "停止隧道",
                            systemImage: bridge.state?.tunnel == nil ? "network" : "stop.circle"
                        )
                        .font(.system(size: 10.5))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 2)
                    }
                }
                .buttonStyle(.bordered)
                .controlSize(.small)
            }

            Button {
                bridge.handoffCurrentTask()
            } label: {
                HStack(spacing: 5) {
                    Image(systemName: "sparkles")
                        .font(.system(size: 10))
                    Text("唤起 Gemini")
                        .font(.system(size: 11.5, weight: .semibold))
                    Text("⌥Space")
                        .font(.system(size: 9, design: .monospaced))
                        .padding(.horizontal, 3.5)
                        .padding(.vertical, 1)
                        .background(Color.white.opacity(0.22), in: RoundedRectangle(cornerRadius: 3))
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 3)
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
        }
    }

    private func statBox(label: String, value: String) -> some View {
        HStack(spacing: 4) {
            Text(label)
                .font(.system(size: 9.5))
                .foregroundColor(secondaryText)
            Spacer(minLength: 2)
            Text(value)
                .font(.system(size: 12, weight: .semibold, design: .rounded))
                .foregroundColor(primaryText)
        }
        .padding(.horizontal, 8)
        .padding(.vertical, 6)
        .frame(maxWidth: .infinity)
        .background(surfaceFill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
    }

    private func pill(_ text: String, tint: Color) -> some View {
        Text(text)
            .font(.system(size: 9.5, weight: .semibold))
            .foregroundColor(tint)
            .padding(.horizontal, 6)
            .padding(.vertical, 1.5)
            .background(tint.opacity(0.14), in: Capsule())
    }

    private func diffColor(_ line: String) -> Color {
        if line.hasPrefix("+") && !line.hasPrefix("+++") {
            return isSepia ? Color(red: 0.16, green: 0.45, blue: 0.22) : Color(red: 0.24, green: 0.78, blue: 0.42)
        }
        if line.hasPrefix("-") && !line.hasPrefix("---") {
            return isSepia ? Color(red: 0.68, green: 0.20, blue: 0.18) : Color(red: 0.96, green: 0.40, blue: 0.36)
        }
        if line.hasPrefix("@@") || line.hasPrefix("---") {
            return secondaryText
        }
        return primaryText.opacity(0.88)
    }
}
