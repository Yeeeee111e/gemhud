import Foundation
import SwiftUI

enum GemHudTheme: String, CaseIterable, Identifiable {
    case system
    case dark
    case light
    case sepia

    var id: String { rawValue }

    var label: String {
        switch self {
        case .system: return "跟随系统"
        case .dark: return "深色"
        case .light: return "浅色"
        case .sepia: return "护眼"
        }
    }

    var icon: String {
        switch self {
        case .system: return "circle.lefthalf.filled"
        case .dark: return "moon.fill"
        case .light: return "sun.max.fill"
        case .sepia: return "leaf.fill"
        }
    }

    var next: GemHudTheme {
        let all = Self.allCases
        let idx = all.firstIndex(of: self) ?? 0
        return all[(idx + 1) % all.count]
    }
}

struct GemHudState: Codable {
    let workspaceRoot: String
    let activeWorkspace: String
    let recentWorkspaces: [String]
    let host: String
    let port: Int
    let tasks: [GemHudTask]
    let metrics: GemHudMetrics
    let snapshots: [GemHudSnapshot]
    let stdioCommand: String
    let stdioPinnedCommand: String?
    let cloudflaredAvailable: Bool
    let tunnel: GemHudTunnel?
}

struct GemHudTask: Codable, Identifiable, Equatable {
    let id: String
    let title: String
    let prompt: String
    let mode: String
    let risk: String
    let status: String
    let files: [String]
    let ticketPath: String
    let reportPath: String
    let txId: String?
    let submittedBy: String?
    let contextBytes: Int
    let estimatedTokensSaved: Int
    let createdAt: String
    let updatedAt: String
    let completedAt: String?
    let compactReport: GemHudCompactReport?

    var riskLabel: String {
        switch risk {
        case "read": return "只读"
        case "verify": return "验收"
        default: return "写入"
        }
    }

    var statusLabel: String {
        switch status {
        case "pending": return "待接单"
        case "claimed": return "处理中"
        case "verified": return "已验收"
        case "submitted": return "已提交"
        case "failed": return "验收失败"
        case "rolled_back": return "已回滚"
        default: return status
        }
    }
}

struct GemHudCompactReport: Codable, Equatable {
    let v: Int
    let id: String
    let bundleId: String?
    let status: String
    let source: String
    let summary: String
    let txId: String?
    let filesChanged: [GemHudFileChange]
    let verify: GemHudVerifySummary?
    let tokensSavedEst: Int
    let warnings: [String]?
    let timestamp: String
}

struct GemHudFileChange: Codable, Equatable {
    let path: String
    let action: String
    let added: Int
    let removed: Int
}

struct GemHudVerifySummary: Codable, Equatable {
    let command: String
    let ok: Bool
    let exitCode: Int?
    let durationMs: Int
    let outputTail: String
}

struct GemHudMetrics: Codable {
    let totalTasksDispatched: Int
    let totalTasksCompleted: Int
    let totalBundlesClaimed: Int
    let totalBundlesSubmitted: Int
    let totalContextBytesOffloaded: Int
    let totalEstimatedTokensSaved: Int
    let totalRollbacks: Int
}

struct GemHudTunnel: Codable {
    let provider: String
    let publicUrl: String
    let mcpUrl: String
    let startedAt: String
    let healthy: Bool?
}

struct GemHudSnapshot: Codable, Identifiable {
    var id: String { txId }
    let txId: String
    let bundleId: String?
    let taskIds: [String]
    let createdAt: String
    let rolledBackAt: String?
}

struct GemHudDiffResponse: Codable {
    let txId: String
    let diff: String
}

enum HudCardMode: Equatable {
    case pending(GemHudTask)
    case completed(GemHudTask)
    case overview
}
