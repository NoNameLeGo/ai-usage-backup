# AI Usage Backup

> 独立、本地优先的 Windows 桌面备份工具：把 Token Monitor 的用量归档与 Pi / DeepSeekRuntime 的原始会话记录，做成可校验、可安全解压的完整 ZIP 快照。

[![CI](https://github.com/NoNameLeGo/ai-usage-backup/actions/workflows/ci.yml/badge.svg)](https://github.com/NoNameLeGo/ai-usage-backup/actions/workflows/ci.yml)

**状态：0.1.0 首个公开版本已发布（2026-12-23）。** 最新产物见 [GitHub Releases](https://github.com/NoNameLeGo/ai-usage-backup/releases)，版本变更见 [`CHANGELOG.md`](CHANGELOG.md)。需求、架构、数据契约与任务拆分见 [`doc/`](doc/)；实际完成情况、验证证据、未验证项与路线图以 [`doc/tasks/progress.md`](doc/tasks/progress.md) 为准。

## 它做什么

- **两类备份对象，设置里独立勾选**
  - Token Monitor 白名单用量归档：`session-usage-archive.sqlite`、`daily-history-calendars.json`、`daily-history-archive.json`、`collector-anchor.json`、可选的 `limits-history.sqlite`。SQLite 主库与 `-wal` 先流式复制到私有暂存目录，再在副本上用 online backup API 取一致性快照；不直接打开源库，避免在 Token Monitor 目录创建 `-wal`/`-shm`。
  - 原始会话记录：首版只支持 **Pi** 与 **DeepSeekRuntime（dsh）** 的 `sessions` 子树。
- **独立工具**：不要求安装或运行 Token Monitor；它只是可选的只读数据来源，本工具不修改它。
- **每次完整快照**：一个标准 ZIP，包含 `manifest.json`、`checksums.sha256`、`RESTORE.md` 与白名单负载；不做增量链。
- **手动与定时**：手动始终生成新快照；定时内容未变记 `skipped`，上次失败或部分成功绝不跳过。Windows 任务计划程序无窗口调用 `--run-scheduled`，单实例锁，错过计划只补一次。
- **保留策略**：默认最多 5 份且总大小 5 GB，可同时、单独或都不启用；新包成功且校验通过后才清理最旧的**本工具本设备**归档；最新一份超限时保留并警告；其他文件永不触碰。
- **配色主题**：保留原生“档案纸”暖纸墨绿配色，另内置 **Catppuccin** 官方四套风味 —— Latte、Frappé、Macchiato、Mocha。侧栏底部“配色 / THEME”入口可即时切换并保存。
- **校验与恢复**：校验 ZIP、清单、文件集合与 SHA-256；只向空目录安全解压，拒绝路径穿越与覆盖；附手动恢复说明，不自动写回原位置。
- **WebDAV（P1，紧随首版）**：坚果云优先，应用专用密码进 Windows 凭据管理器；HTTPS 校验证书，临时名上传 → MOVE → 回读 SHA-256，远程独立保留。原始记录默认禁止上传，显式开启需二次确认。

## 隐私与安全

> [!WARNING]
> 首版 ZIP **不加密**。原始会话记录包含对话正文、代码、路径与工具输出；任何能读取备份目录或其云盘同步副本的人都能看到明文。请把归档放在受控位置。加密归档在路线图中。

- 原始记录只备份白名单 `sessions` 文件，绝不包含 `.credentials.yaml`、`auth.json`、`credentials.json`、`settings.json`、缓存、Cookie 或浏览器数据。
- WebDAV 默认不上传原始记录；快照含原始来源且未显式允许时，远程目标会拒绝上传，本地快照仍保留。
- 密码只存系统凭据存储，不进入设置、历史、日志、ZIP、错误消息或 IPC 返回值；日志不记录正文或凭据。
- 测试只用临时目录与合成 dummy 数据，不使用真实会话、Token Monitor 数据或真实坚果云账号。

## 来源路径

| 来源 | 解析规则 | 归档范围 |
|---|---|---|
| Token Monitor | `%APPDATA%\Token Monitor` | 上述五个白名单文件，存在才带 |
| Pi | `PI_CODING_AGENT_DIR` 非空 → `<该目录>\sessions`；否则 `%USERPROFILE%\.pi\agent\sessions` | `sessions` 子树内 `.jsonl` 会话文件；不跟随符号链接 |
| Pi 附加默认根 | 环境变量覆盖生效且默认目录仍存在时额外列出，默认不勾选 | 同上，单独归入 `sources/pi-default/sessions/` |
| dsh | `DSH_HOME` 非空 → `<DSH_HOME>\sessions`；否则 `%USERPROFILE%\.dsh\sessions` | 文件名匹配 `^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$` 的普通文件；多个版本/编码全部保留 |

## 下载与安装

### 正式发布版（推荐）

到 [GitHub Releases](https://github.com/NoNameLeGo/ai-usage-backup/releases) 下载最新版本（当前 `v0.1.0`）的附件：便携 ZIP、NSIS 安装器与 `SHA256SUMS.txt`。每个版本的更新内容、已知限制与校验方法见对应 Release 正文；完整历史见 [`CHANGELOG.md`](CHANGELOG.md)。

### 最新开发构建（GitHub Actions 产物）

本项目不在本机安装 Rust/Go 工具链，Windows 包由 GitHub Actions 从干净 checkout 构建。`main` 上的构建通常对应尚未发版的改动：

1. 打开 [Actions · CI](https://github.com/NoNameLeGo/ai-usage-backup/actions/workflows/ci.yml)，选择最新的 `main` 成功运行。
2. 在 run 页面底部 **Artifacts** 下载 `ai-usage-backup-windows-x64`。也可用 GitHub CLI：

   ```powershell
   gh run list --repo NoNameLeGo/ai-usage-backup --workflow ci.yml --limit 5
   gh run download <run-id> --repo NoNameLeGo/ai-usage-backup --name ai-usage-backup-windows-x64
   ```

3. artifact 内含：
   - `AI Usage Backup_0.1.0_x64-setup.exe`（NSIS，每用户安装，通常无需管理员权限）；
   - `ai-usage-backup-windows-x64-portable.zip`（解压后运行 `ai-usage-backup.exe`，不需要安装）；
   - `SHA256SUMS.txt`。
4. 安装器或 exe **未做代码签名**，Windows SmartScreen 可能提示“未知发布者”。可先核对 `SHA256SUMS.txt`，再选择“更多信息 → 仍要运行”。

WebView2：Windows 11 通常自带；若缺少，Tauri/NSIS 会按默认策略引导安装。

发布版由 `.github/workflows/release.yml` 在推送 `v*` tag 或手动 `workflow_dispatch`（输入 tag，如 `v0.1.0`）时生成。手动触发默认创建草稿 Release，便于先检查产物；tag 触发直接发布。仓库当前未配置签名证书。

## 使用

1. 打开应用，在“设置”里确认备份目录并勾选来源。首次启用 Pi/dsh 原始记录会显示敏感数据确认。
2. 在概览点“立即备份”。进度依次显示扫描、暂存、打包、校验、上传（如启用）与清理。
3. 在“历史”查看结果、范围、校验标记、位置与清理明细；在“恢复”选择 ZIP，先校验，再解压到空目录。
4. 定时默认关闭。设置里启用时预设“每天 09:00”；保存后注册当前用户任务 `AI Usage Backup`，调用同一程序的 `--run-scheduled`，无窗口、无常驻进程。

### 切换配色主题

左侧栏底部有“配色 / THEME”按钮，点击后打开主题选择器。共五套：

| 主题 | 类型 | 说明 |
|---|---|---|
| 档案纸 | 原生 | 暖纸、墨绿、琥珀；保持原有视觉语言 |
| Catppuccin Latte | 官方浅色 | 冷雾浅色基底，保留深色书脊以维持导航对比度 |
| Catppuccin Frappé | 官方深色 | 低饱和雾蓝、灰绿与奶油金 |
| Catppuccin Macchiato | 官方深色 | 暮蓝基底与柔彩强调色 |
| Catppuccin Mocha | 官方深色 | 深邃靛墨与柔彩强调色 |

选中即应用并保存到设置（`settings.json` 的 `theme` 字段），重启后仍生效；右上角“完成”、Esc 或点击遮罩关闭并还原焦点。主题只影响界面配色，不会改变备份、保留、隐私门禁或任何归档数据。

Catppuccin 色值取自官方仓库 [catppuccin/catppuccin](https://github.com/catppuccin/catppuccin) 与 [catppuccin/palette](https://github.com/catppuccin/palette/blob/main/palette.json)（MIT）。界面中的强调色与提示文字在官方色值基础上做了混色与对比度适配，确保小字号文本在浅色/深色风味下均保持可读；具体令牌见 [`src/themes.css`](src/themes.css)。

### 手动恢复

本工具只把文件安全解压到你选择的目录，不写回原位置。解压后的 `RESTORE.md` 有完整说明，要点如下：

1. 先退出 Token Monitor、Pi、dsh（以及可能占用 SQLite 的工具）。
2. 需要恢复时，先自行备份当前数据；不要直接删除唯一副本。
3. `token-monitor/` 中的文件放回 `%APPDATA%\Token Monitor\`。
4. `sources/pi/sessions/` 放回实际 Pi sessions 根：设置了 `PI_CODING_AGENT_DIR` 时为 `<该目录>\sessions`，否则 `%USERPROFILE%\.pi\agent\sessions`。`sources/pi-default/sessions/` 对应默认根。
5. `sources/dsh/sessions/` 放回 `$DSH_HOME\sessions` 或 `%USERPROFILE%\.dsh\sessions`，保留目录层级与文件名。
6. 重新打开工具；需要时让 Token Monitor 重扫以重建统计。

## 命令行

发布版为 Windows GUI 子系统；以下入口主要供任务计划与调试使用，同样写日志/历史（`--dry-run` 除外）并遵守单实例锁：

```text
ai-usage-backup.exe --run-scheduled
ai-usage-backup.exe --run-now
ai-usage-backup.exe --dry-run
ai-usage-backup.exe --verify <archive.zip>
ai-usage-backup.exe --extract <archive.zip> --dest <empty-directory>
ai-usage-backup.exe --version
```

退出码：`0` 成功/跳过，`1` 失败，`2` 已有实例运行中，`3` 部分成功。更完整契约见 [`doc/detailed-design.md`](doc/detailed-design.md) §10.2。

## 从源码构建与测试

### 本机（无需 Rust）

```powershell
pnpm install --frozen-lockfile
pnpm test
pnpm typecheck
pnpm build
```

仅前端可运行 `pnpm dev`；浏览器预览使用 mock 数据，不等同于真实桌面后端。

### 完整桌面构建（CI 或已装 Rust 的机器）

```powershell
pnpm install --frozen-lockfile
cargo test --manifest-path src-tauri/Cargo.toml
pnpm tauri build --bundles nsis
```

CI 在 `windows-latest` 执行以上 Rust 测试、前端检查与 NSIS 构建，并组装便携 ZIP。发布工作流由 `v*` tag 或 `workflow_dispatch` 触发，产出 GitHub Release。

## 项目文档

- [`CHANGELOG.md`](CHANGELOG.md)：版本变更记录（Keep a Changelog 格式）。
- [`doc/release-notes/`](doc/release-notes/)：各版本 GitHub Release 正文，发布工作流按 tag 选用。
- [`doc/proposal.md`](doc/proposal.md)：已确认需求、范围、验收与风险。
- [`doc/high-level-design.md`](doc/high-level-design.md)：架构、模块、数据流、取舍。
- [`doc/detailed-design.md`](doc/detailed-design.md)：字段契约、算法、错误码、GUI 与测试计划。
- [`doc/tasks/progress.md`](doc/tasks/progress.md)：真实进度、命令与验证证据。
- [`AGENTS.md`](AGENTS.md)：仓库规则与代理约束。

## 路线图

ZIP 加密；一键恢复原路径与恢复前自动备份；按工具/日期选择性恢复；更多来源（Claude Code、Codex、OpenCode 等）；macOS 构建与 launchd；托盘/通知；去重与更多远程目标。

## 已知验证边界

- 已在本机下载最终 Actions 产物，对便携 exe 完成真实 GUI 手动备份/历史/日志/设置/原始记录确认模态框/计划任务注册与注销烟测，并在隔离合成数据上完成无窗口 CLI 的跳过、重试、保留、校验与解压实测。
- **真实坚果云 WebDAV 未用真实账号验收**：HTTPS 强制、凭据存储接口、临时名上传 → MOVE → 回读校验、远程保留、失败清理与原始记录门禁由 Rust 单元测试及本地 mock WebDAV 服务器验证。首次真实连接请在“设置 → WebDAV”填写并点“测试连接”，不要向仓库或聊天提交应用密码。
- 安装器未做代码签名，也未在本轮执行完整安装/卸载向导；portable exe 已实际运行，NSIS 安装器已由 CI 产出并核对 SHA-256。
- 计划任务已实际注册为当前用户交互式、最低权限任务并核对 XML 的 `StartWhenAvailable` / `IgnoreNew` 等设置；为避免触碰真实会话，本轮没有让该真实计划任务自行触发，无窗口执行由便携 exe 的 `--run-scheduled` 在合成环境验证。macOS 构建仍在路线图。
