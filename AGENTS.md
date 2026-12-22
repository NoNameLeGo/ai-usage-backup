# AGENTS.md — ai-usage-backup

## 仓库结构说明

### 嵌套 Git 仓库结构

```text
D:\Vibe-Coding\          ← 父目录 Git 仓库（本地，无 remote，不推送）
├── .gitignore           ← 已忽略所有子项目和工具链配置
├── ai-usage-backup\     ← 本项目的独立 Git 仓库
│   └── .git             ← origin: https://github.com/NoNameLeGo/ai-usage-backup.git
└── data\                ← 交接资料，已忽略，不入库
```

**关键约束：**

1. 父目录 `D:\Vibe-Coding` 是个人 AI Agent 工作区根目录，**不应推送到任何 remote**。
2. 本项目是独立仓库，`origin` 为 `https://github.com/NoNameLeGo/ai-usage-backup.git`。
3. 子项目目录已在父 `.gitignore` 中忽略；只操作本项目文件，不改父目录其他项目。

**相关文件：**

- 父目录 `.gitignore`: `D:\Vibe-Coding\.gitignore`
- 本项目 `.gitignore`: `D:\Vibe-Coding\ai-usage-backup\.gitignore`

## Quick start

本机没有 Rust 工具链；前端与纯脚本可本地运行，完整桌面编译、Rust 测试和 Windows 安装包全部由 GitHub Actions 完成。

```powershell
pnpm install --frozen-lockfile   # 安装前端依赖
pnpm dev                         # 仅浏览器前端预览（Tauri 命令使用 mock 或不可用）
pnpm test                        # 前端单测
pnpm typecheck                   # TypeScript 类型检查
pnpm build                       # 构建前端资源

# 以下需要 Rust + Tauri 工具链，不在本机要求；由 CI 运行
pnpm tauri dev
pnpm tauri build --bundles nsis
```

下载 Windows 产物、安装和恢复步骤见 `README.md`。

## 项目架构

- `src/`：Vanilla TypeScript + Vite 的简体中文 GUI；`api.ts` 封装 Tauri invoke/event，`types.ts` 与 Rust DTO 对齐，`format.ts` 放纯函数，`styles.css` 为设计系统，`themes.css` 为官方 Catppuccin 四风味的颜色令牌覆盖，`theme.ts`/`theme-ui.css` 为配色选择器与侧栏入口。新增配色请优先使用已有语义变量或 `--t-*` 令牌，不要在各组件里另写硬编码颜色。
- `src-tauri/src/`：Rust 核心库。`sources.rs` 路径/白名单/指纹；`snapshot.rs` 暂存与流式 ZIP；`verify.rs` 校验与安全解压；`retention.rs` 保留；`backup.rs` 编排；`targets.rs`/`webdav.rs` 目标；`schedule.rs` Windows 计划任务；`store.rs` 持久化/日志/锁；`commands.rs`/`cli.rs` 入口。
- `doc/`：已确认提案、架构、详细契约、任务与进度；实现以 `doc/detailed-design.md` 为准。
- `.github/workflows/`：CI 测试/Windows 构建/artifact；tag 与手动发布。

## 核心约束

- 独立工具，不依赖 Token Monitor；它只是可选只读白名单来源。
- 只白名单备份：Token Monitor 用量归档五文件；Pi/dsh 的 `sessions` 会话文件。绝不包含凭据、设置、缓存、Cookie。
- 原始 transcript 高敏感；默认不上传 WebDAV；首版 ZIP 明文且 UI 明示；密码只进系统凭据管理器。
- 手动强制新快照；定时内容未变跳过；上次失败/部分成功不跳过；完整独立 ZIP；单实例；错过计划只补一次。
- 清理只碰工具自己的本设备归档；新包成功并校验后才清理；永远保留最新一份；最新超限保留并告警。
- 测试只用 `tempfile` 合成数据；不读取真实 `.pi`/`.dsh`/Token Monitor 数据，不对真实数据做删除或覆盖式恢复。

## 测试与检查

- 前端：`pnpm test`、`pnpm typecheck`、`pnpm build`。
- Rust（Actions `windows-latest`）：`cargo test --manifest-path src-tauri/Cargo.toml`。
- Windows 打包：`pnpm tauri build --bundles nsis`，便携 ZIP 由 workflow 组装；artifact 名 `ai-usage-backup-windows-x64`。
- 查看 CI：`gh run list --repo NoNameLeGo/ai-usage-backup --limit 5`；失败日志 `gh run view <id> --log-failed`。

## 构建与打包流程

1. 推送到 `main` 或开 PR 触发 `.github/workflows/ci.yml`。
2. Actions 依次执行前端测试/类型检查/构建、Rust 测试、Windows NSIS 构建与便携 ZIP。
3. 在 Actions run 页面底部 Artifacts 下载，或用 `gh run download <run-id> --repo NoNameLeGo/ai-usage-backup`。
4. 发布：推送 `v*` tag 或手动运行 `release.yml`，在 GitHub Release 附 NSIS 与便携 ZIP。
5. 未做代码签名，Windows SmartScreen 可能提示；不要宣称已签名。

## 隐私与数据安全

- 不要提交真实会话、用户路径、Token、`.env`、凭据或本机测试输出。
- 日志只记路径、计数、哈希、状态码与错误；不得打印密码、Authorization、会话正文。
- 恢复只安全解压到用户指定空目录，不自动覆盖原位置；不要为测试触碰真实数据。
- 修改清理、恢复、WebDAV 上传门禁、凭据逻辑时必须先更新设计与测试，并请用户确认范围。

## 进度与文档

`doc/tasks/progress.md` 是共享事实来源。每步记录真实运行的命令、结果、CI 链接、失败与修复；完成项才勾选。后续编码代理先读 `doc/prompt.md`。
