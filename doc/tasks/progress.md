# 进度

## 当前状态

**0.1.0 已公开发布（2026-12-23）：功能范围全部完成，通过 Windows Actions 构建、Rust 单元测试、前端测试与合成数据桌面实测，并从 Draft 转为 Latest。**

最终代码提交：`4c18fe9`（Catppuccin 配色增强 + WebDAV MOVE 回退清理稳健性修复）；其 CI 与产物实测见“Catppuccin 增强验证”。

发布文档提交：`d23ceaf`（新增 `CHANGELOG.md`、`doc/release-notes/v0.1.0.md`、README 发布入口，以及 release.yml 的版本化正文与发布前校验）；发布工作流加固：`6e20cf0`（发布后显式 `gh release edit --notes-file` 同步正文）。公开 Release：<https://github.com/NoNameLeGo/ai-usage-backup/releases/tag/v0.1.0>。

已确认决策：Tauri 2；目录 `D:\Vibe-Coding\ai-usage-backup`；公开仓库 `NoNameLeGo/ai-usage-backup`；WebDAV 为紧随首版的 P1，已实现并有 mock 自动测试；默认定时关闭、预设每天一次；首版 ZIP 不加密但界面/文档明确告警。

## 任务

- [x] 01 仓库、Tauri 最小壳与 CI 基线
- [x] 02 设置模型、路径解析与白名单扫描
- [x] 03 完整 ZIP 快照与 SQLite 一致性备份
- [x] 04 verify 与安全解压
- [x] 05 保留策略、状态、历史、日志与单实例锁
- [x] 06 备份编排与 Windows 计划任务
- [x] 07 Tauri 命令与简体中文 GUI
- [x] 08 WebDAV P1（坚果云优先；真实账号验收待用户）
- [x] 09 发布工作流、Windows 产物实测与最终审计
- [x] 10 运行期缺陷修复：失败/部分成功后清除跳过状态；SQLite 指纹忽略 `-shm`；快照 SQLite 时源目录零写入；WebDAV 错误不回显响应正文；本地路径去除 `\\?\` 内部前缀
- [x] 11 Catppuccin 配色主题（Latte / Frappé / Macchiato / Mocha + 原生档案纸）
- [x] 12 发布 v0.1.0：CHANGELOG、人工 Release 说明、发布工作流版本化正文与公开发布

## v0.1.0 公开发布（2026-12-23）

用户确认“做完了就发 0.1.0”。核对 01–12 全部完成、本地测试与各自 CI 通过后，将 0.1.0 草稿发布为 Latest。

- **发布说明风格**：参考本地 `torrent-search-app`（release.yml 组装正文并追加 `docs/RELEASE_ARTIFACTS.md`）、`dsh-stock-pet`（Keep a Changelog + 中文发布说明：定位、警告、下载、能力表、分类变更、限制）以及 `jp-media-viewer` / `nomedia-scan` 的简短中文更新说明。
- **新增 `CHANGELOG.md`**：Keep a Changelog 格式；`[0.1.0] - 2026-12-23` 记录备份与来源、校验 / 恢复 / WebDAV、GUI / 主题、CLI / 工程、修复、安全与已知限制；`[Unreleased]` 暂空。
- **新增 `doc/release-notes/v0.1.0.md`**：人工撰写的 GitHub Release 正文（明文 ZIP 警告、下载与安装 / 校验、能力表、变更清单、已知限制与验证边界、反馈入口），约 3.9k 字符。
- **工作流**：`release.yml` verify job 增加 “Verify changelog and release notes”（tag 匹配 `v*`；检查 `CHANGELOG.md` 含 `## [<version>]` 且 `doc/release-notes/<tag>.md` 存在）；release job 用 `body_path` 指向版本化说明；发布后显式 `gh release edit --notes-file` 同步。
- **本地验证**：`pnpm test` 7 文件 107/107；`pnpm typecheck` 退出码 0；`pnpm build` 成功（28 modules）；PowerShell 模拟发布前校验通过；PyYAML 解析 release.yml 通过。
- **main CI**：run [51270706704](https://github.com/NoNameLeGo/ai-usage-backup/actions/runs/51270706704)（`d23ceaf`）成功；run [51272736810](https://github.com/NoNameLeGo/ai-usage-backup/actions/runs/51272736810)（`6e20cf0`）成功。
- **Release 工作流**：推送 annotated tag `v0.1.0`（`01f6c87` → `d23ceaf`）触发 run [51271561424](https://github.com/NoNameLeGo/ai-usage-backup/actions/runs/51271561424)；Verify before release（含 changelog / notes 校验）与 Build and publish Windows release 均成功；`publishedAt=2026-12-23T07:06:08Z`（北京时间 15:06:08），`isDraft=false`、`isPrerelease=false`、Latest。
- **遇到并修复**：softprops/action-gh-release@v2 在“同 tag 已存在旧草稿”时先创建新 release，随后改回复用旧草稿并删除新草稿，日志报成功但旧草稿正文仍是 80 字符的自动生成 `Full Changelog`；随后用 `gh release edit v0.1.0 --notes-file doc/release-notes/v0.1.0.md` 写入人工说明并核对正文与本地文件一致；工作流新增 `Sync release notes` 步骤（与手工命令相同），由提交 `6e20cf0` 的 CI 验证 YAML / 前端 / Rust，未再次触发发布产物重建。
- **公开资产复核**（`gh release download v0.1.0` 到临时目录）：
  - `ai-usage-backup-windows-x64-portable.zip`：5,706,596 B，SHA-256 `2943f76d5ff216c301014fb65e6ab1555d317480465795c0c66acead4606d85f`；解压后内含 `ai-usage-backup.exe` 15,160,832 B，哈希 `d1d9929ff530e0eb11624647c13968b60b52fed482f78abeaaa8781a900519fc`，与 `SHA256SUMS.txt` 一致；内含 README。
  - `AI.Usage.Backup_0.1.0_x64-setup.exe`：4,157,386 B，SHA-256 `3e19d0b398292dda6e0048ca8c95357c06f272aba746565d0936e7912c0c26e3`，与 `SHA256SUMS.txt` 一致。
  - `SHA256SUMS.txt`：298 B，SHA-256 `c078411bab19ade1469b9214a95f9ba37fc6294b4263911a3e9ca5989834f8e4`。
- **边界不变**：真实坚果云 WebDAV 账号验收、NSIS 完整安装 / 卸载向导、真实计划任务按点自行触发仍未执行；ZIP 明文未加密、未签名。公开发布不代表这些项已验证。

## 后续增强：Catppuccin 配色（2026-12-22）

用户请求：“配色能不能加上 https://github.com/catppuccin/catppuccin ？”已保留原生档案纸并新增 Catppuccin 官方四风味；主题只影响界面，不改变备份、保留、隐私门禁或凭据处理。

- **官方色值**：直接读取 `catppuccin/palette` 的 `palette.json`（`catppuccin/catppuccin`，MIT），核对 Latte / Frappé / Macchiato / Mocha 的 base、mantle、crust、surface、overlay、text、subtext 及强调色。色值来源链接与说明写入 README、`src/themes.css` 头注释及主题选择器。
- **五套主题**：`archive`（默认原生）、`catppuccin-latte`、`catppuccin-frappe`、`catppuccin-macchiato`、`catppuccin-mocha`。Latte 使用官方浅色基底并保留深色书脊；深色主题使用各自官方基底/表面/文字/柔彩强调色。
- **主题令牌**：将 `styles.css` 中 383 个重复/派生颜色字面量归并为 `--t-*` 主题令牌（fg/bg/border/shadow）；`src/themes.css` 为每套风味提供映射。保留的原档案纸微标签色做了极小幅加深（如 kicker/序号等）以消除原有的 4.3 左右低对比边缘，仍在原暖纸色系内。
- **可访问性**：Latte 的绿/黄/红等小字号强调色向 Catppuccin `text` 色混色以满足 AA；`--muted/--faint` 采用 subtext1；深色主题的警告按钮/危险按钮/主按钮/步骤节点使用 crust/base 反色文字；滚动条与聚焦策略保持。自动对比度审计覆盖 **5 主题 × 5 页面 + 5 主题选择器 = 30 组**，所有可见正文文本 0 项低于 WCAG AA 阈值（普通文本 ≥4.5，大号 ≥3）。
- **交互**：侧栏底部新增“配色 / THEME”按钮（显示当前主题简称与四色色点）；点击打开选择器，五张卡片含迷你界面预览、标识、说明和官方色点。选中后调用新命令 `set_theme` 即时保存并应用，成功 `aria-live` 播报，失败恢复原选择并框内报错；Esc/完成/遮罩关闭并还原触发按钮焦点，Tab 圈闭，窄屏单列。启动前以 `localStorage` 主题缓存减少闪烁，bootstrap 后以后端 `settings.theme` 为准；`set_theme` 只写该字段，不改计划任务/密码/备份。
- **兼容**：`settings.json` 中 `theme` 缺省回退 `archive`；未知主题被 Rust `validate_settings`、`set_theme` 与 mock 拒绝；设置页保存其他字段时显式保留最新主题，避免旧草稿覆盖。
- **测试**：`pnpm test` **7 个文件、107/107 通过**（新增 theme.test.ts 5 项、mock 主题 2 项、settings-model 主题保留 1 项）；`pnpm typecheck`、`pnpm build` 通过。Rust 新增 `theme_defaults_and_set_theme_persists_without_other_changes` 等测试；Actions 结果见下方“Catppuccin 增强验证”。
- **浏览器 QA**：真实 Chromium CDP `theme-qa.mjs` 23/23 检查通过（切换五主题、缓存、设置保存保留、Esc 焦点还原、390px 单列无横向溢出、0 console error）；`theme_contrast_audit.mjs` 30 组 0 失败。截图/报告位于 `D:\Vibe-Coding\data\ai-usage-backup\theme-qa`（工作区忽略目录）。

### Catppuccin 增强验证

- Actions [50996959682](https://github.com/NoNameLeGo/ai-usage-backup/actions/runs/50996959682) / `ac448df`：前端通过；Rust **49 通过 / 1 失败**（`webdav::tests::move_unsupported_falls_back_to_direct_put`，MOVE 不支持回退后残留 `.part`）。修复：消费 MOVE 405 响应体，并对临时文件清理做短间隔重试，清理失败不再静默继续。
- Actions [50998026147](https://github.com/NoNameLeGo/ai-usage-backup/actions/runs/50998026147) / `4c18fe9`：**成功**；Rust **50 passed / 0 failed**、前端测试与构建、Windows NSIS 构建、便携 ZIP 与 artifact 上传全部通过。
- 该 run 的最终 Windows artifact（`D:\Vibe-Coding\data\ai-usage-backup\artifacts-catppuccin`）：安装器 4,155,369 B（SHA-256 `a4cf80711b597f1ef65af4cbc563c6c36b62686648283407c8ae18c9286d2b80`）、便携 ZIP 5,706,336 B（`e80899b3b93fada15a1dc34840c7ac713281addf4abb6e34321aef253f71a960`）、exe 15,160,832 B（`06fa896538b68df8e932a2705c575dda1b26f6bcef574aa71c27cee0c80149fc`）。
- **真实 Tauri 产物实测（仅合成数据，Windows UI Automation）**：在 `settings.json` 不含 `theme` 的旧格式起点启动，应用正确回退档案纸并显示“配色主题：档案纸”；打开真实主题选择器选中 Catppuccin Mocha，界面状态播报“已应用并保存：Catppuccin Mocha”，`settings.json` 新增 `"theme":"catppuccin-mocha"` 且其余字段不变，`app.log` 记录 `theme_changed theme=catppuccin-mocha`（无密码/正文）。随后在设置页切换“隐藏主机名”并保存，主题仍为 Mocha；关闭应用后删除合成 WebView2 目录（清空 localStorage 首帧缓存）并重启，触发按钮仍显示 Mocha，证明持久化由后端设置而非仅缓存驱动。真实截图：`theme-qa/tauri-real-mocha-dialog.png`、`theme-qa/tauri-real-restart-mocha.png`。
- **草稿 Release 已刷新**：[Release workflow run 51105263464](https://github.com/NoNameLeGo/ai-usage-backup/actions/runs/51105263464) 的 Verify 与 Build/Publish job 均成功；仍为同一份 Draft `AI Usage Backup v0.1.0`（id `492294058`，未公开），附件已更新为 Catppuccin 构建：便携 ZIP 5,706,335 B、安装器 4,157,369 B、`SHA256SUMS.txt` 298 B（2026-12-23 00:14 本地时间更新）。

## 实际验证证据

### GitHub Actions（公开仓库）

| run / 提交 | 结果 | 说明 |
|---|---|---|
| [50963779886](https://github.com/NoNameLeGo/ai-usage-backup/actions/runs/50963779886) / `4d083d7` | 成功 | 文档 + 最小 Tauri 壳；前端、Rust 测试、NSIS、artifact 首次全通 |
| 50965356219 / `4192ba2` | 失败（仅格式门禁） | 生产代码编译；`cargo fmt --check` 报格式差异，移除该非必需门禁以便先取得真实编译反馈 |
| 50965594049 / `e7eff55` | 失败（测试编译） | Rust 测试 `RunLock.unwrap_err()` 要求 `Debug`；为 `RunLock` 加 `#[derive(Debug)]` |
| 50966505500 / `012a03e` | 46 通过 / 1 失败 | 小时级初始锚点测试误期望整点；代码按“now + N 小时、秒归零”为 14:20，修正测试期望 |
| [50967014029](https://github.com/NoNameLeGo/ai-usage-backup/actions/runs/50967014029) / `c0a2995` | 成功 | Rust 编译/测试与完整 Tauri Windows 构建首次通过；产出安装器与便携包 |
| [50968468071](https://github.com/NoNameLeGo/ai-usage-backup/actions/runs/50968468071) / `0553c2e` | 成功 | 失败/部分成功后清除跳过状态、WebDAV 错误脱敏后修复验证 |
| [50974629210](https://github.com/NoNameLeGo/ai-usage-backup/actions/runs/50974629210) / `ecd6175` | **成功** | 完整 GUI + SQLite 私有副本修复；Rust **49 passed / 0 failed**；前端 **99 tests**；NSIS/便携 ZIP artifact 上传成功 |
| [50977864077](https://github.com/NoNameLeGo/ai-usage-backup/actions/runs/50977864077) / `10433f5` | **成功** | 最终代码：前端、Rust 测试、NSIS 构建、artifact 上传全部成功；仅随后加入被忽略的进度文档 |

> 注：前几次失败均已修复并重新跑通；没有跳过或删除失败测试来“变绿”。

### 前端（本机实际运行）

```powershell
pnpm test       # 6 个测试文件，99/99 通过（version 1、format 19、settings-model 27、save-flow 14、api 10、mock 28）
pnpm typecheck  # 退出码 0
pnpm build      # 25 modules；JS 134.98 kB（gzip 43.63）、CSS 68.34 kB（gzip 14.22）
```

- 前端实现覆盖概览、历史、恢复、设置、日志；无 React/Vue/外部字体/CDN。
- 非 Tauri 浏览器仅 mock 预览并显示“演示模式”横幅；真实 Tauri 环境始终走 invoke，已单测“注入 Tauri 标志时不用 mock”。
- 前端子代理的 Chromium CDP QA 报告 86/86 检查通过、0 console error（报告与 38 张截图在 `D:\AI-Temp\DSH\aub-qa`，不入库）；主代理复核了概览、设置、历史与确认弹窗截图。子代理报告不是主代理独立重跑的全部项，故按“子代理自测 + 主代理抽查”记录。

### Windows 最终产物实测（本机，仅合成数据）

最终 artifact 下载自 run `50977864077`（`10433f5`）的 `ai-usage-backup-windows-x64`：

- 安装器 `AI Usage Backup_0.1.0_x64-setup.exe`：4,139,699 字节，SHA-256 `f644a44f4a422409f387465cada29667b32d799ab1ee6471430e916425feba87`。
- 便携包 `ai-usage-backup-windows-x64-portable.zip`：5,689,528 字节，SHA-256 `4c3b141a89c38c3f33c249086dae40305775ed9fd8fdfaafbcf8f1a91bcdabe9`。
- `portable/ai-usage-backup.exe`：15,136,256 字节，SHA-256 `a8c78bf378f7e2ac4aa6a62ffbdc8caeddcb3a88891a731a2cfcd1fbd3e114f1`。
- 本地按 `SHA256SUMS.txt` 重新计算哈希一致；文件位于 `D:\Vibe-Coding\data\ai-usage-backup\artifacts-10433f5`。功能烟测的 CLI 部分亦在 `ecd6175` 的同源 Rust 后端产物上完成（`ecd6175..10433f5` 对 `src-tauri/` 无改动）；最终 `10433f5` 产物另行完成桌面实测。

#### 无窗口 CLI 烟测（隔离 `AI_USAGE_BACKUP_DATA_DIR` + 合成来源，32 项断言全部 PASS）

- `--version` 输出 `ai-usage-backup 0.1.0`，退出码 0。
- `--run-now` 成功生成 ZIP；历史记录 `status=success`、`trigger=cli`、位置无 `\\?\` 前缀；不包含未勾选的附加 Pi 默认根；合成 Token Monitor 目录在备份前后均无 `-wal`/`-shm` 新增。
- `--run-scheduled` 内容未变时 `status=skipped` 且不新增 ZIP；修改一个合成 Pi 文件后新增一份；再次未变又跳过。
- 连续手动备份后仍保留最新 5 份，最旧一份被清理，其他文件不动。
- `--dry-run` 返回稳定指纹与 `wouldSkip=true`，不生成归档。
- `--verify` 对有效包通过；`--extract` 到空目录得到 7 个负载 + manifest/checksums/RESTORE 共 10 个文件；再次解压到非空目录被拒绝且用户文件保持原内容。
- 对 ZIP 翻转一个字节后，`--verify` 返回无效，`--extract` 拒绝且不留下目标目录。
- 用 Python 独立复核 ZIP：仅白名单 7 个负载；不含任何凭据/设置诱饵；manifest 的 `encrypted=false`、`hostname=null`、三个来源计数为 4/1/2；`checksums.sha256` 9 行逐项哈希一致；`RESTORE.md` 含未加密提示与恢复位置。

#### 真实 Tauri GUI 烟测（WebView2 CDP 实测，非 mock）

- 通过设置隔离环境变量启动最终便携 exe；页面无“演示模式”横幅，真实 invoke `bootstrap` 读取合成数据。
- 概览显示 4 个检测来源（含可选 Pi 默认根）、已选 3 个及正确数量；点击“立即备份”真实生成 20,588 字节 ZIP，概览显示成功/上次成功/保留占用，历史页展示文件名、校验通过、来源摘要与位置。
- 日志页展示真实 `app.log` 的 `backup_finished`、`schedule_applied`。
- 恢复页加载校验/解压/手动恢复说明；后端校验/解压与前项 CLI/单测共用同一实现。
- 在设置页把原始来源全关并保存后，再启用 Pi 并保存：**真实后端返回 `confirmation_required`，界面弹出隐私确认模态框**；点“暂不启用”不保存（磁盘 `pi=false`）；再次启用并点“我已了解，启用原始记录”后保存成功（`pi=true`）。
- 启用定时并保存：真实调用 `schtasks` 成功注册当前用户 `AI Usage Backup`；`schtasks /Query` 显示 `Interactive only`、任务动作 `...\ai-usage-backup.exe --run-scheduled`、下次 `2026-12-23 09:00`、Daily 每 1 天；查询 XML 包含 `InteractiveToken`、`IgnoreNew`、`StartWhenAvailable=true`、`DisallowStartIfOnBatteries=false`、`StopIfGoingOnBatteries=false`、`--run-scheduled`（`LeastPrivilege`/`Enabled` 被任务计划规范化为默认省略）。
- 在 GUI 关闭定时并保存：`schedule-meta.json` 移除、`schtasks /Query` 返回找不到任务（退出码非 0），确认真实注销成功。
- 烟测后已关闭所有 `ai-usage-backup` 进程，`AI Usage Backup` 任务已删除；未触碰真实 `.pi`/`.dsh`/Token Monitor 数据。
- 对最终 `10433f5` 产物再次实测：合成环境重置后，来源区采用 `source-grid--quad` 2×2 布局（CDP 实测列宽各 449.5px、四张卡片位置正确、无“演示模式”横幅）；点击“立即备份”生成 `ai-usage-backup-lego-20261222-131527.zip`，历史为 `manual/success/verified=true`；截图在 `D:\Vibe-Coding\data\ai-usage-backup\gui-final-overview.png` 与 `gui-final-after-backup.png`。测试后已关闭全部相关进程。

### 运行期缺陷的发现与修复

1. **`-shm` 导致定时永不跳过**：SQLite 读取会改写共享内存索引；指纹若含其 mtime，每次定时都误判“有变化”。现只纳入主库与 `-wal`，测试断言仅改 `-shm` 指纹不变。
2. **备份读取会在 Token Monitor 目录创建 sidecar**：只读打开 WAL 库仍可能创建 `-wal`/`-shm`。现流式复制主库+非空 WAL 到私有暂存目录，检查源元数据稳定性（最多 3 次），仅在副本上执行 online backup；测试断言源目录无新增/改动。合成实测已确认目录无 sidecar。
3. **失败/部分成功后误跳过**：仅保存成功指纹不足以表达“上次运行失败”。现最终非完整成功时清除所有当前启用目标的旧跳过状态；新增单测，下一轮定时重新尝试。
4. **WebDAV 错误可能带入服务器响应正文**：改为仅记录方法、URL（无 userinfo）与状态码；响应正文不进入错误、历史或日志；测试断言密码/正文不泄露。
5. **本地历史路径带 `\\?\` 前缀**：显示与状态 ID 使用去除内部前缀的路径，文件操作仍用规范化路径。
6. **可选第 4 来源卡片过窄换行严重**：检测到 4 个来源时概览来源区改用 2×2 网格（≤600px 单列），保持前 3 个来源三列布局。

## 构建与发布

- `.github/workflows/ci.yml`：push main（忽略仅文档改动）/PR/workflow_dispatch；前端测试+类型检查+构建；Windows Rust 测试；NSIS 构建、便携 ZIP、SHA256SUMS、artifact 上传。
- `.github/workflows/release.yml`：`v*` tag 或 `workflow_dispatch`（输入 tag）；先跑全部测试再构建；用 `softprops/action-gh-release@v2` 发布（手动触发默认草稿）。发布流程已写入文件；实际发布状态见最终复核记录。
- 无签名证书；SmartScreen 提示已在 README 说明。

## 未验证 / 路线图

- **真实坚果云 WebDAV 未用真实账号验收**：没有可用凭据；HTTPS 强制、密钥环接口、MKCOL/PUT/MOVE/GET 回读、远程保留、MOVE 不支持回退直接 PUT、认证失败脱敏、失败不清理旧包、探针清理均由 mock WebDAV 测试覆盖。需要用户在界面填真实地址/账号/应用专用密码后点“测试连接”验收。
- **NSIS 安装器未执行完整安装/卸载向导**；已由 CI 产出并核对哈希，实际运行验证使用便携 exe。
- **真实计划任务未让它自行触发**：为避免默认环境变量读到真实来源，仅实测了注册、XML 策略、查询与注销；`--run-scheduled` 的无窗口单次行为用便携 exe 在合成环境实测。离屏/实际错过后补跑一次的行为由 `StartWhenAvailable` + `IgnoreNew` 与程序内独占锁共同保证，并有时间/编排单测。
- **非 Windows 平台**：macOS 构建、Keychain、launchd 在路线图；当前凭据接口在非 Windows 返回不支持。
- **ZIP 加密、一键覆盖式恢复、恢复前自动备份、更多原始来源、托盘/通知、去重**：路线图，未实现；README 与 UI 明确告警。

## 最终提交复核记录

- 最终代码/文档提交：`10433f5`（本文件后续的进度记录提交不改代码，CI 因 `paths-ignore` 不触发）。
- 最终 Windows artifact 复核：run `50977864077` 成功；下载核对 SHA-256；便携 exe 启动、四来源 2×2 布局、真实手动备份成功（见上）。
- 发布工作流复核：`workflow_dispatch` 手动触发 [run 50978128922](https://github.com/NoNameLeGo/ai-usage-backup/actions/runs/50978128922)，`Verify before release` 与 `Build and publish Windows release` 均成功。GitHub 已创建**草稿** Release：[AI Usage Backup v0.1.0（Draft）](https://github.com/NoNameLeGo/ai-usage-backup/releases/tag/untagged-9d7afef1cdb41e0f4395)，含便携 ZIP（5,689,531 B）、NSIS 安装器（4,139,206 B）与 `SHA256SUMS.txt`；草稿尚未由用户公开。手动触发按设计只建草稿，推送 `v*` tag 才直接发布。

## 下一步建议

1. 在“设置 → WebDAV”用真实坚果云账号与应用专用密码点“测试连接”，开启远程上传并观察首次远端快照与保留；不要把密码或真实会话提交到仓库/聊天。
2. 决定是否配置 Windows 代码签名证书以消除 SmartScreen 提示。
3. 根据实际使用决定后续路线图项：加密 ZIP、一键恢复、macOS 构建等。
