# Task 05：保留策略、状态、历史、日志与单实例锁

## Objective
实现只清理本工具本设备归档的保留算法、原子持久化、历史、滚动脱敏日志与文件锁。

## Input Docs
`doc/detailed-design.md` §2.4–§2.6、§6、§8。

## Expected Files
`src-tauri/src/retention.rs`、`store.rs`、`models.rs`、`paths.rs` 及测试。

## Dependencies
Task 02；文件名规则可与 Task 03 并行。

## Implementation Steps
- [ ] 实现归档文件名生成/严格解析；仅匹配本设备前缀。
- [ ] 实现份数/大小/双限制/无限制、保护新包、最新超限警告、删除失败处理。
- [ ] 设置保存确认门禁；历史最多 500 条；状态按目标读写。
- [ ] 日志按 2 MB 滚动，字段换行清理；日志不接收密码/正文。
- [ ] `fs2` 独占锁与测试。

## Tests And Checks
```powershell
cargo test --manifest-path src-tauri/Cargo.toml retention
cargo test --manifest-path src-tauri/Cargo.toml store
```

## Definition Of Done
- [ ] 6 份默认保留最新 5 份，非本工具/别设备文件不动。
- [ ] 最新单独超限保留并产生 warning。
- [ ] 第二把锁失败，释放后可再获取。

