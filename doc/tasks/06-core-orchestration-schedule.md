# Task 06：备份编排与 Windows 计划任务

## Objective
串起扫描、跳过、快照、目标发布、状态与历史；实现手动/定时语义和 Windows Task Scheduler XML/注册。

## Input Docs
`doc/detailed-design.md` §2.5、§7、§8、§10.2。

## Expected Files
`src-tauri/src/backup.rs`、`targets.rs`、`schedule.rs`、`cli.rs`、`main.rs`、`lib.rs` 及测试。

## Dependencies
Task 03、04、05。

## Implementation Steps
- [ ] `BackupTarget` 与 `LocalTarget`；本地原子发布后清理。
- [ ] 编排：锁→扫描→定时跳过判定→构建→发布→状态→历史；手动强制。
- [ ] 上次失败/部分成功/快照丢失不跳过；部分来源失败仍落盘。
- [ ] 计划时间计算、XML 转义与字段、schtasks 注册/注销/查询/启动协调。
- [ ] CLI `--run-scheduled`、`--run-now`、`--verify`、`--extract`、`--dry-run`、`--version` 与退出码。

## Tests And Checks
```powershell
cargo test --manifest-path src-tauri/Cargo.toml backup
cargo test --manifest-path src-tauri/Cargo.toml schedule
```

## Definition Of Done
- [ ] 合成来源：手动连续两次新增两份；定时未变 `skipped`；改文件后再新增。
- [ ] 上次失败/部分成功不会跳过。
- [ ] 任务 XML 含 StartWhenAvailable、IgnoreNew、--run-scheduled 与正确触发器。

