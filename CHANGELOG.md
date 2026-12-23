# Changelog

本项目的所有重要变更都记录在此文件。

格式遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，
版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [Unreleased]

## [0.1.0] - 2026-12-23

首个公开版本。0.1.0 计划范围内的备份核心、Windows 桌面 GUI、计划任务、WebDAV P1 与配色主题均已完成，并通过 GitHub Actions Windows 构建、Rust / 前端自动化测试与合成数据桌面实测。

### 新增

#### 备份与来源

- **两类白名单来源，设置里独立勾选**：Token Monitor 用量归档；Pi 与 DeepSeekRuntime（dsh）的原始 `sessions` 会话文件。独立工具，不要求 Token Monitor 运行，也不修改来源。
- **Token Monitor 白名单**：`session-usage-archive.sqlite`、`daily-history-calendars.json`、`daily-history-archive.json`、`collector-anchor.json`、可选的 `limits-history.sqlite`；文件存在才纳入。
- **Pi 来源**：`PI_CODING_AGENT_DIR` 生效时取 `<该目录>\sessions`；环境变量覆盖生效且默认目录仍存在时，额外列出「Pi 附加默认根」，默认不勾选、单独归档。
- **dsh 来源**：`DSH_HOME` 生效时取 `<DSH_HOME>\sessions`，否则 `%USERPROFILE%\.dsh\sessions`；保留 `session*.jsonl` 与 `.zstd` 的全部版本与编码。
- **SQLite 一致性快照**：主库与非空 WAL 先流式复制到私有暂存目录，再在副本上执行 online backup；不直接打开源库，避免在 Token Monitor 目录留下 `-wal` / `-shm`。
- **完整独立 ZIP**：每次全额生成，包含 `manifest.json`、`checksums.sha256`、`RESTORE.md` 与白名单负载；不做增量链。
- **手动与定时**：手动始终生成新快照；定时内容未变记 `skipped`，上次失败或部分成功不跳过，并清除旧跳过状态。Windows 任务计划程序以当前用户、交互式、最低权限、无窗口调用 `--run-scheduled`，单实例锁，错过计划只补一次。
- **保留策略**：默认最多 5 份且总大小 5 GB，可同时、单独或都不启用；仅在新包成功且校验通过后清理最旧的本工具本设备归档；最新一份超限时保留并告警，其他文件不触碰。
- **历史与日志**：SQLite 状态库记录运行历史、跳过指纹与保留明细；`app.log` 只记路径、计数、哈希、状态码与错误。

#### 校验、恢复与 WebDAV

- **归档校验**：校验 ZIP、`manifest.json`、文件集合与逐文件 SHA-256，覆盖截断、篡改与多余条目。
- **安全解压**：仅允许解压到空目录；拒绝路径穿越、会写到目标之外的条目、符号链接条目与覆盖已有文件；校验失败不留下目标目录。
- **恢复说明**：归档内 `RESTORE.md` 与 GUI「恢复」页提供手动恢复步骤；本工具只解压，不自动写回原位置。
- **WebDAV P1**：坚果云优先，支持 HTTPS 证书校验、MKCOL / PUT / MOVE / GET 回读；先以临时名上传，再 MOVE 为正式名并回读 SHA-256；`MOVE` 不受支持时回退为直接 PUT，并重试清理 `.part` 残留；远程独立保留。
- **隐私门禁**：含原始记录的快照默认禁止上传 WebDAV，界面二次确认显式开启后才允许；上传失败不清理旧包。
- **凭据管理**：WebDAV 密码只写入 Windows 凭据管理器，不进入设置、历史、日志、ZIP、错误消息或 IPC 返回值；WebDAV 错误不回显服务器响应正文。

#### 桌面界面与主题

- **简体中文 GUI**：基于 Tauri 2 与原生 TypeScript，含概览、历史、恢复、设置、日志五个页面；无 React / Vue、无外部字体或 CDN。
- **概览**：显示检测到的来源、上次成功与保留占用；「立即备份」逐步呈现扫描、暂存、打包、校验、上传与清理进度。
- **来源确认**：首次启用 Pi / dsh 原始记录时弹出敏感数据确认，取消则不保存；检测到第四个可选来源时概览改为 2×2 网格，窄屏单列。
- **五套配色主题**：原生「档案纸」之外新增 Catppuccin 官方四风味 Latte、Frappé、Macchiato、Mocha；侧栏「配色 / THEME」即时切换并持久化，启动首帧使用缓存，最终以后端设置为准。
- **可访问性**：主题选择器支持 Esc 关闭、焦点还原与 Tab 圈闭；30 组主题 × 页面对比度审计全部达到 WCAG AA；保留滚动条与减少动态效果策略。

#### 命令行与工程

- **CLI**：`--run-scheduled`、`--run-now`、`--dry-run`、`--verify <archive.zip>`、`--extract <archive.zip> --dest <empty-directory>`、`--version`；退出码 `0` 成功或跳过、`1` 失败、`2` 已有实例、`3` 部分成功。
- **CI / 发布**：GitHub Actions 在 `windows-latest` 运行前端测试、类型检查、构建、Rust 测试、NSIS 构建与便携 ZIP 组装；`v*` tag 或手动触发发布。Release 正文使用版本化的发布说明（`doc/release-notes/<tag>.md`），发布前校验 `CHANGELOG.md` 含对应版本条目。
- **数据隔离**：测试只用 `tempfile` 与合成数据，不读取真实 `.pi` / `.dsh` / Token Monitor 数据。

### 修复

- 修复 SQLite `-shm` 变更导致定时备份被误判为「内容已变化」而永不跳过的问题。
- 修复只读打开 WAL 库可能在 Token Monitor 目录创建 sidecar 的问题。
- 修复上次运行失败或部分成功后仍沿用旧指纹、导致下一轮定时被跳过的问题。
- 修复 WebDAV `MOVE` 不受支持时临时文件 `.part` 清理不彻底的问题。
- 修复 WebDAV 错误可能回显服务器响应正文的问题。
- 修复本地历史路径展示带 `\\?\` 内部前缀的问题。
- 修复可选第四个来源卡片过窄、换行严重的问题。
- 修复 Latte 等主题下小字号强调色对比度不足的问题。

### 安全

- ZIP 不加密在 UI、README 与 `RESTORE.md` 中明确告警；请把明文归档放在受控位置。
- 白名单之外的凭据、设置、缓存、Cookie 与浏览器数据绝不进入备份。
- WebDAV 强制 HTTPS；密码只存入系统凭据管理器，日志不记录密码、Authorization 或会话正文。
- 原始会话记录默认禁止上传 WebDAV；开启前需用户确认。

### 已知限制

- 0.1.0 的 ZIP 为明文，尚未提供加密归档。
- 真实坚果云账号的 WebDAV 端到端验收需用户提供凭据后在界面完成；仓库内仅以 mock WebDAV 与服务端单元测试覆盖。
- 安装器与 exe 未做代码签名，Windows SmartScreen 可能提示「未知发布者」。
- NSIS 安装器已由 CI 产出并核对 SHA-256，但未执行完整安装 / 卸载向导；真实桌面烟测使用便携 exe。
- 真实计划任务已验证注册、策略、查询与注销，并验证 `--run-scheduled` 的合成环境执行；未让真实计划任务按点自行触发，以免读取真实来源。
- 仅支持 Windows x64；macOS / launchd 仍在路线图，非 Windows 平台的凭据接口返回不支持。
- 尚未提供一键覆盖恢复、恢复前自动备份、ZIP 加密、更多来源、去重、托盘 / 通知。

[Unreleased]: https://github.com/NoNameLeGo/ai-usage-backup/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/NoNameLeGo/ai-usage-backup/releases/tag/v0.1.0
