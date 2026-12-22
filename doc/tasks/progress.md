# 进度

## 当前状态

需求澄清已完成，用户确认：Tauri 2；`D:\Vibe-Coding\ai-usage-backup`；WebDAV 为紧随首版的 P1；默认定时关闭、预设每天一次；首版 ZIP 不加密；授权创建公开仓库 `NoNameLeGo/ai-usage-backup`。

文档阶段进行中；尚未开始实现代码。

## 任务

- [ ] 01 仓库、Tauri 最小壳与 CI 基线
- [ ] 02 设置模型、路径解析与白名单扫描
- [ ] 03 完整 ZIP 快照与 SQLite 一致性备份
- [ ] 04 verify 与安全解压
- [ ] 05 保留策略、状态、历史、日志与单实例锁
- [ ] 06 备份编排与 Windows 计划任务
- [ ] 07 Tauri 命令与简体中文 GUI
- [ ] 08 WebDAV P1（坚果云优先）
- [ ] 09 发布工作流、Windows 产物实测与最终审计

## 已运行命令

| 时间（Asia/Shanghai） | 命令/动作 | 结果 |
|---|---|---|
| 2026-12-22 11:16 | 阅读 HANDOFF.md、AGENTS.md、NEXT_SESSION_PROMPT.md | 完成 |
| 2026-12-22 11:20 | 五项产品决策与仓库可见性确认 | 用户已确认 |
| 2026-12-22 11:22 | `git init -b main`、创建 doc 目录、父 `.gitignore` 增加 `ai-usage-backup/` | 完成 |
| 2026-12-22 11:27 | 写入 proposal、high-level-design、detailed-design、任务与 prompt | 完成 |

## 决策

- 技术栈 Tauri 2 + Vanilla TypeScript/Vite；不用 Electron/React。
- 默认仅 Token Monitor 来源开启；Pi、dsh、附加默认 Pi 根默认关闭，首次开启需后端确认门禁。
- 数据目录 `%LOCALAPPDATA%\ai-usage-backup`，`AI_USAGE_BACKUP_DATA_DIR` 仅供测试/开发覆盖。
- 目标抽象 `BackupTarget`；本地先完成，随后 WebDAV P1。
- 归档安全校验严格于普通 unzip；不覆盖原位置、不自动写回。

## 阻塞与风险

- 本机无 Rust/Cargo；Rust 编译、单测、打包必须在 GitHub Actions 真实执行。
- 未提供真实坚果云账号；只做 mock 自动验证，真实连接待用户在 GUI 中验证。
- 未签名；SmartScreen 风险需在 README 说明。

## 下一步

完成 `doc/prompt.md` 与项目 `AGENTS.md`，开始 Task 01 最小壳并推送 CI 取得首次真实构建结果。

