# Task 03：完整 ZIP 快照与 SQLite 一致性备份

## Objective
实现暂存、SQLite online backup、流式 ZIP、manifest、checksums、RESTORE.md、`.part` 与合成数据测试。

## Input Docs
`doc/detailed-design.md` §2.2、§2.3、§4。

## Expected Files
`src-tauri/src/snapshot.rs`、`src-tauri/src/sources.rs`（归档路径/类型）、相关测试。

## Dependencies
Task 02。

## Implementation Steps
- [ ] 暂存普通文件并同步 SHA-256；读失败跳过并记录，继续其他文件。
- [ ] SQLite 主库/WAL 复制到私有暂存目录，再以 `rusqlite::backup::Backup` 生成一致快照；WAL 合成库与源目录不变测试。
- [ ] 生成 manifest / RESTORE.md / checksums，流式写 ZIP（`.zstd`/`.sqlite` stored）。
- [ ] `.part` 创建、fsync、整包哈希、临时包校验与失败清理。
- [ ] 测试同秒命名、部分来源失败、无文件失败、诱饵排除。

## Tests And Checks
```powershell
cargo test --manifest-path src-tauri/Cargo.toml snapshot
```

## Definition Of Done
- [ ] 生成的合成快照通过独立 verify。
- [ ] 大文件路径逐块复制，不整文件进内存。
- [ ] 失败后没有最终 `.zip`，临时文件清理。
