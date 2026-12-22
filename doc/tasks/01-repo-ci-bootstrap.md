# Task 01：仓库、Tauri 最小壳与 CI 基线

## Objective
建立可编译的 Tauri 2 + TypeScript/Vite 最小应用与 GitHub Actions 基线，先在真实 Windows runner 上得到可下载产物。

## Input Docs
`doc/proposal.md`、`doc/high-level-design.md`、`doc/detailed-design.md` §1、§13.3。

## Expected Files
`.gitignore`、`AGENTS.md`、`README.md`、`package.json`、`pnpm-lock.yaml`、`tsconfig.json`、`vite.config.ts`、`vitest.config.ts`、`index.html`、`src/**`、`src-tauri/Cargo.toml`、`src-tauri/Cargo.lock`、`src-tauri/build.rs`、`src-tauri/tauri.conf.json`、`src-tauri/capabilities/default.json`、`src-tauri/icons/**`、`.github/workflows/ci.yml`。

## Dependencies
无。后续所有任务依赖本任务。

## Implementation Steps
- [ ] 创建项目 `AGENTS.md`（仓库结构、Quick start、架构、测试、CI、隐私）。
- [ ] 创建 Tauri 2 最小 Rust 入口、Vite/TS 前端、应用图标与窗口配置。
- [ ] 配置 pnpm 脚本：`dev`、`build`、`typecheck`、`test`、`tauri`。
- [ ] 创建 Windows CI：前端检查、Rust 测试、NSIS 构建、便携 ZIP、artifact 上传。
- [ ] 提交并推送公开仓库，确认 Actions 可运行。

## Tests And Checks
```powershell
pnpm install
pnpm typecheck
pnpm test
pnpm build
gh run list --repo NoNameLeGo/ai-usage-backup --limit 5
```

## Definition Of Done
- [ ] 干净 checkout 上 Actions 前端 job 通过。
- [ ] Actions Windows job 产出 NSIS 与便携 ZIP 并上传 artifact。
- [ ] 无任何真实会话、凭据或本机路径进入仓库。

