# Task 07：Tauri 命令与简体中文 GUI

## Objective
实现全部 GUI 命令、进度事件与概览/历史/恢复/设置/日志界面，完成关键路径联调。

## Input Docs
`doc/detailed-design.md` §2、§10、§11；`doc/proposal.md` §5。

## Expected Files
`src-tauri/src/commands.rs`、`lib.rs`、`src/**` 全部前端文件与测试。

## Dependencies
Task 06（后端核心接口）。

## Implementation Steps
- [ ] Tauri 状态、命令：bootstrap、detect_sources、save_settings、run_backup、pick_*、verify、extract、logs。
- [ ] `backup-progress` 事件与前端分阶段进度。
- [ ] 五页 GUI、隐私/明文告警、确认模态框、空/错误/加载状态、表单可访问性。
- [ ] 历史筛选与详情、恢复校验/解压流程、WebDAV 设置区与密码命令（P1 命令可先接 stub，Task 08 补全）。
- [ ] 前端测试、`pnpm typecheck`、`pnpm build`、mock 视觉检查。

## Tests And Checks
```powershell
pnpm test
pnpm typecheck
pnpm build
```

## Definition Of Done
- [ ] 所有按钮有真实命令/状态，无占位假功能（未做的仅路线图且不可误导）。
- [ ] 首次开启原始记录、WebDAV、原始上传均有清晰确认。
- [ ] 页面在 1220×820 与最小 1040×720 可用，无横向溢出。

