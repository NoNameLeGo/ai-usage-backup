# Task 09：发布工作流、Windows 产物实测与最终审计

## Objective
完成 tag/workflow_dispatch 发布、README 下载说明，下载真实 CI 产物做 Windows GUI/CLI 冒烟，审计验收并收口进度文档。

## Input Docs
全部 `doc/`；`doc/tasks/progress.md`。

## Expected Files
`.github/workflows/ci.yml`、`release.yml`、`README.md`、`doc/tasks/progress.md`、必要的修复代码与测试。

## Dependencies
Task 01、07、08。

## Implementation Steps
- [ ] release workflow：tag `v*` / `workflow_dispatch`，先测试再出 NSIS/便携 ZIP 并发布 Release。
- [ ] README：用途、隐私边界、安装/运行、从 Actions 下载 artifact、CLI、恢复步骤、构建、SmartScreen、路线图。
- [ ] 下载 CI artifact；用隔离 `AI_USAGE_BACKUP_DATA_DIR` 与合成来源启动应用，检查备份/历史/verify/extract/设置/计划任务。
- [ ] 审计所有验收条目、记录真实命令/运行链接/未验证项，更新 `progress.md`。

## Tests And Checks
```powershell
gh run view <run-id> --repo NoNameLeGo/ai-usage-backup --log-failed
gh run download <run-id> --repo NoNameLeGo/ai-usage-backup
pnpm test
pnpm typecheck
pnpm build
```

## Definition Of Done
- [ ] GitHub Actions 绿灯，artifact 可下载；实际 Windows 冒烟结果已记录。
- [ ] 发布 workflow 存在且配置可审查；若未实际打 tag 发布，明确说明。
- [ ] 最终报告区分已完成/实际验证/未验证路线图/已知风险。

