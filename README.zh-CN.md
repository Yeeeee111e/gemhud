<div align="center">

# GemHUD

**100% 合规、零封号风险的 MCP 菜单栏伴侣——把主力 IDE 的高体量任务优雅分流给 Gemini 桌面版与网页端。**

[English](./README.md) · [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Node >= 20](https://img.shields.io/badge/Node-%3E%3D20-339933?logo=node.js&logoColor=white)](https://nodejs.org)
[![Zero Runtime Deps](https://img.shields.io/badge/Runtime%20Deps-0-brightgreen)](#-为什么选择-gemhud)
[![macOS Native HUD](https://img.shields.io/badge/macOS%20HUD-Swift%205.10%20(~860%20KB)-black?logo=apple)](#-快速上手macos--模式-a-强烈推荐)
[![MCP Dual-Mode](https://img.shields.io/badge/MCP-2026--07--28%20%2F%202025--11--25-6f42c1)](#-架构设计)

</div>

---

<!-- 演示 GIF 占位：录制 15 秒操作动图后保存到 docs/assets/demo.gif 即可自动生效 -->
<p align="center">
  <img src="docs/assets/demo.gif" alt="GemHUD 15 秒演示：派单 -> Option+Space -> Gemini Task 接单 -> 紧凑 Diff 与一键回滚" width="760" />
  <br />
  <sub><em>演示 GIF 占位（<code>docs/assets/demo.gif</code>）：IDE 派单 → 菜单栏紧凑浮窗自动弹出 → <code>Option+Space</code> 复制指令并唤起 Gemini → 原子补丁写入 → Diff 验收卡与一键回滚。</em></sub>
</p>

<!-- 多主题与核心卡片截图占位 -->
| 深色 / 浅色 / 护眼三套主题 | 紧凑 Diff 验收与一键回滚 | 菜单栏多项目切换 |
| :---: | :---: | :---: |
| `docs/assets/hud-themes.png` | `docs/assets/hud-diff-card.png` | `docs/assets/hud-menubar.png` |
| *截取 `312pt` 毛玻璃弹窗的深色、浅色与护眼暖色外观* | *截取带精确 `+1/-0` 行数统计的 Diff 与「回滚/放行」按钮* | *截取右键菜单（动态切换工作区与隧道开关）* |

---

## 为什么选择 GemHUD？

主力编程 IDE（Antigravity、Claude Code、Codex、Cursor）额度宝贵，而 Gemini 桌面版/网页端额度相对充裕；但手动切窗口、反复粘贴代码、不停点 MCP `Allow` 卡片非常割裂。

| 对比维度 | 纯命令行 MCP 网关 | Cookie / 爬虫 / 自动点击插件 | **GemHUD** |
| :--- | :---: | :---: | :---: |
| 合规与封号风险 | 合规 | 高封号风险 | **100% 合规（零封号风险）** |
| 官方 Allow 弹窗削减 | 低（大量碎片调用） | 违规绕过 | **两步折叠协议，合法减少 ~80% 弹窗** |
| macOS 原生菜单栏体验 | 无 | 沉重浏览器插件 / 内嵌 WebView | **Swift 5.10 原生（~860 KB，零 Electron）** |
| `Option+Space` 一键交接 | 手动复制切窗 | DOM 注入 | **Carbon 全局快捷键（免辅助功能授权）** |
| Gemini for Mac 零隧道直连 | 较少支持 | 不适用 | **原生优先（`mcp-stdio` + Connected folders）** |
| 零 MCP 纯文件握手退路 | 不支持 | 不支持 | **支持（`.gemhud/reports/<id>.json`）** |
| 多项目动态切换 | 需反复改连接器 | 不适用 | **一条命令（`gemhud use <dir>`）** |
| Windows 与 CRLF 兼容 | 参差不齐 | 脆弱 | **原生兼顾（盘符/UNC/保留换行符）** |
| 多文件原子补丁与回滚 | 基础 | 无 | **先全量校验 → 快照 → 原子替换** |

---

## 绝对合规与安全红线声明

GemHUD 在架构设计上严守以下不可逾越的底线：

- **100% 官方协议**：仅走 Google 官方 **Local Custom MCP (`stdio`)** 与 **Developer Mode Streamable HTTP MCP**（同时兼容 `2026-07-28` 无状态与 `2025-11-25` 握手双模）。
- **零逆向、零窃取**：严禁逆向私有接口，严禁读取/劫持浏览器 Cookie 或 Token。
- **严禁自动点击与绕过验证**：不使用 Playwright、油猴脚本或辅助功能自动点击官方 `Allow` / `Deny` 确认卡片或绕过人机验证。
- **严禁内嵌登录 WebView**：优先唤起官方 **Gemini for Mac** 原生桌面应用；无桌面版时回退至 **Chrome / Edge `--app`** 独立浏览器窗口。
- **强制工作区沙箱 + 自动快照回滚**：所有文件读写均经 `realpath` 与路径白名单校验（拦截 `..`、符号链接/悬空链接逃逸、Windows 保留名如 `CON`/`NUL`、`.git/`、`.env` 与私钥文件），写入前自动保存回滚快照至 `.gemhud/snapshots/`。
- **控制面仅监听回环地址**：本地 HTTP 服务默认只绑定 `127.0.0.1`，所有 `/api/*` 控制接口均拒绝带隧道转发头的外部请求（`403`）。

---

## 架构设计

```mermaid
flowchart LR
    IDE["主力 IDE / Agent<br/>(Antigravity · Claude Code · Codex · Cursor)"]
    CLI["gemhud CLI<br/>(dispatch · wait · diff · rollback · use)"]
    STORE[".gemhud/ 状态层<br/>(原子锁 · 工单 · 快照 · <=3KiB 简报)"]
    STDIO["模式 A: gemhud mcp-stdio<br/>(零隧道 · 动态 active-workspace.json)"]
    HTTP["模式 B: Streamable HTTP<br/>(POST /mcp/token · 127.0.0.1)"]
    TUN["cloudflared Quick Tunnel<br/>(跨平台 Node 托管)"]
    MAC["Gemini for Mac 桌面版<br/>(Task 模式 · Connected folders · @Git)"]
    WEB["Gemini 网页端 / Windows<br/>(独立 Chrome/Edge --app 窗口)"]
    HUD["macOS 原生菜单栏 HUD<br/>(Swift 5.10 · ~860 KB · SSE 同步)"]

    IDE -->|"1. 派单"| CLI
    CLI -->|"瘦身工单 / 预打包"| STORE
    STORE <-->|"跨进程文件锁"| STDIO
    STORE <-->|"跨进程文件锁"| HTTP
    STDIO <-->|"/bin/sh -c 绝对路径"| MAC
    MAC -.->|"可选零 MCP 纯文件握手"| STORE
    HTTP <--> TUN
    TUN <-->|"HTTPS"| WEB
    HTTP -.->|"SSE /api/events"| HUD
    HUD -.->|"Option+Space 交接"| MAC
    CLI -->|"2. wait (零 Token · <=3KiB JSON)"| STORE
```

### 三大核心创新
1. **两步折叠 MCP 协议**（仅暴露 2 个聚合工具）：
   - `claim_task_bundle`（`readOnlyHint: true`）：一次拉取 1 个或批量任务。**`slim` 瘦身模式**只给工单与目标路径，让 Gemini Task 直接读本机 Connected folder，不浪费上下文；**`full` 全量模式**（网页端）自动预打包目录树、文件片段与关键词命中（有 `rg` 用 `rg`，无则自动回退纯 Node 扫描）。
   - `submit_task_bundle`（`destructiveHint: false`）：一次性提交多文件原子补丁（两阶段校验 + 快照 + CRLF/LF 保留）、执行可选白名单验收命令，并返回硬限 **`<= 3 KiB` 的紧凑 JSON 简报**唤醒主 IDE。
2. **多项目动态切换**：活跃项目记录在 `~/.local/share/gemhud/active-workspace.json`（Windows 为 `%LOCALAPPDATA%\gemhud\`）。运行 `gemhud use <dir>` 或在菜单栏切换后，`mcp-stdio` 下一次调用立刻生效，**无需重配 Gemini 连接器**。
3. **纯文件握手兜底**：即便完全不挂 Local MCP，Gemini Task 改完 Connected folder 后将 `<= 3 KiB` 简报写入 `.gemhud/reports/<id>.json`，`gemhud wait <id>` 同样秒级唤醒主 IDE。

---

## 快速上手（macOS · 模式 A 强烈推荐）

> **环境要求**：Node.js `>= 20`（推荐 v22）+ Command Line Tools（`swiftc` 5.10+，**无需完整 Xcode**）。

```bash
git clone https://github.com/Yeeeee111e/gemhud.git
cd gemhud
npm install
npm run install:local
```

`npm run install:local` 会自动完成：
1. 编译 TypeScript（`src/` → `dist/`，**零运行时依赖**）；
2. 将运行时部署到 `~/.local/share/gemhud/runtime`，并在 `~/.local/bin/gemhud` 创建快捷命令；
3. 在 macOS 上自动编译原生菜单栏应用 `macos/build/GemHUD.app`（约 860 KB）；
4. 打印**自动适配本机 `node` 绝对路径**的动态 Local MCP 启动命令，直接复制即用。

### 一次性配置 Gemini for Mac
1. 打开 **Gemini for Mac** → `Customize > Connectors > + Add custom app > Local MCP`（或 `Settings > Connected Apps > + Add Custom App > Local MCP`）。
2. `Server Name` 填 `GemHUD`，`Command` 粘贴脚本输出的动态命令：
   ```text
   /你的node绝对路径 /Users/<you>/.local/share/gemhud/runtime/dist/cli/index.js mcp-stdio --mode slim
   ```
3. **`Sandbox settings` 最佳实践**：
   - **优先推荐**：保持 **`Default` 沙盒**，并在 Task 模式（`⌘.`）底部 **`Folders`** 勾选对应项目目录；
   - 若直接从 `~/Documents`、`~/Desktop` 等受保护目录运行遇 `MODULE_NOT_FOUND` / `EPERM`，优先在 **`Custom Access`** 中精准放行对应目录；**`Full Access` 仅作为最后兜底选项**。
4. 启动菜单栏伴侣：
   ```bash
   open macos/build/GemHUD.app
   ```
5. 随时切换项目（无需重配连接器）：
   ```bash
   ~/.local/bin/gemhud use /path/to/your-project
   ```

---

## Windows 与网页端快速上手（模式 B & 纯文件握手）

Node 22 核心引擎原生兼容 Windows（已覆盖盘符大小写、反斜杠、UNC 拒绝、保留设备名拦截与 CRLF 换行符无损保留）。

```bash
git clone https://github.com/Yeeeee111e/gemhud.git
cd gemhud
npm install
npm run install:local
```

- **Windows 桌面版 Task 模式（纯文件握手，免挂 MCP）**：
  1. 执行 `node dist/cli/index.js dispatch --root . --title "..." --prompt "..." --mode slim`；
  2. 在已挂载 Connected folders 的 Task 对话中让它按 `.gemhud/tasks/<id>.md` 执行；
  3. 完工后将 `<= 3 KiB` JSON 写入 `.gemhud/reports/<id>.json`，`gemhud wait <id>` 会立即唤醒主 IDE。
- **Gemini 网页端 DevMode（`Streamable HTTP + cloudflared`）**：
  ```bash
  # 跨平台下载官方 cloudflared 单文件二进制（免 brew / bash）
  npm run setup:cloudflared

  # 一键启动 127.0.0.1 HTTP MCP + Quick Tunnel + 健康自检
  node dist/cli/index.js tunnel --root /path/to/your-project
  ```
  将打印的 `https://<random>.trycloudflare.com/mcp/<token>` 粘贴至 `gemini.google.com/devmode`。  
  *（若本机已安装 Tailscale，`gemhud status` 也会自动识别，方便后续扩展固定域名 Funnel。）*

---

## 主流 IDE 规则模板（开箱即用）

已在 [`rules/`](./rules) 目录内置四套规则模板：
- **Antigravity**：[`rules/antigravity.md`](./rules/antigravity.md)
- **Claude Code（`CLAUDE.md`）**：[`rules/claude-code.md`](./rules/claude-code.md)
- **Codex CLI（`AGENTS.md`）**：[`rules/codex.md`](./rules/codex.md)
- **Cursor（`.cursor/rules/gemhud.mdc`）**：[`rules/cursor.mdc`](./rules/cursor.mdc)

---

## CLI 命令速查表

| 命令 | 说明 |
| :--- | :--- |
| `gemhud init [--root DIR] [--mode slim\|full]` | 初始化 `.gemhud/` 配置、设为活跃项目并打印指引 |
| `gemhud use <dir>` | 动态切换全局活跃工作区（联动 `mcp-stdio` 与菜单栏 HUD） |
| `gemhud workspaces [--json]` | 查看当前活跃与最近工作区 |
| `gemhud config-stdio [--pinned] [--json]` | 打印绝对路径启动命令（默认动态多项目模式） |
| `gemhud mcp-stdio [--root DIR] [--mode slim]` | 启动零隧道 `stdio` MCP 服务 |
| `gemhud serve [--root DIR] [--port N]` | 启动仅绑定 `127.0.0.1` 的 HTTP MCP 与 HUD SSE 服务 |
| `gemhud tunnel [--root DIR] [--port N]` | 一键启动 HTTP MCP + `cloudflared` 隧道与健康自检 |
| `gemhud dispatch --title T --prompt P [opts]` | 派发任务（支持 `--files`、`--keywords`、`--accept`、`--verify`、`--mode`、`--risk`、`--no-switch`） |
| `gemhud list [--json]` | 查看任务队列与状态 |
| `gemhud status [--json]` | 查看队列汇总、省额估算、快照与隧道/工具状态 |
| `gemhud wait <task-id> [--timeout-s N]` | 零 Token 阻塞等待完工（MCP 提交或纯文件握手均支持） |
| `gemhud diff [txId\|last]` | 查看快照紧凑 unified diff |
| `gemhud rollback [txId\|last]` | 精确恢复修改前文件内容 / 删除新建文件 |
| `gemhud health [--url URL]` | 检查本地或隧道 `/health` 健康状态 |

---

## 常见问题排查（FAQ）

<details>
<summary><strong>Gemini for Mac 提示 <code>MODULE_NOT_FOUND</code>，但文件明明存在？</strong></summary>

Gemini for Mac 通过 `/bin/sh -c` 在 **`Default` 沙盒** 中拉起 Local MCP，可能会限制子进程读取 `~/Documents` 等用户目录。请先用 `npm run install:local` 部署到 `~/.local/share/gemhud/runtime`；若仍受沙盒拦截，请在 `Sandbox settings` 中使用 **`Custom Access`** 精准放行所需目录（`Full Access` 仅作最后兜底）。
</details>

<details>
<summary><strong>为什么启动命令不能直接写 <code>node</code>？</strong></summary>

桌面 GUI 应用以非交互方式调用 `/bin/sh -c`，不会加载 `~/.zshrc` 或 `nvm`/`fnm`。请始终使用 `npm run install:local` 或 `gemhud config-stdio` 打印的绝对路径命令。
</details>

<details>
<summary><strong><code>Option+Space</code> 全局快捷键需要开启 macOS 辅助功能权限吗？</strong></summary>

不需要。它基于 Carbon `RegisterEventHotKey` API 实现，免辅助功能授权即可全局生效。
</details>

<details>
<summary><strong><code>trycloudflare.com</code> 临时隧道安全吗？</strong></summary>

Quick Tunnel 暴露在公网 HTTPS 上，GemHUD 已默认加上 128 位高熵随机路径令牌（`/mcp/<token>`）、拦截所有经代理转发的 `/api/*` 请求（`403`）、强制工作区沙箱并绝不监听 `0.0.0.0`。macOS 日常使用建议优先走零隧道的 **模式 A（`mcp-stdio`）**。
</details>

---

## 参与贡献与协议

欢迎提交 Issue 与 PR，详见 [CONTRIBUTING.md](./CONTRIBUTING.md)。  
本项目基于 [MIT License](./LICENSE) 开源。
