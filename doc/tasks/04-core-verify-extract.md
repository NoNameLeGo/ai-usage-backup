# Task 04：verify 与安全解压

## Objective
实现完整归档校验、篡改/缺文件/多文件/危险路径检测、仅向空目录安全解压与复验清理。

## Input Docs
`doc/detailed-design.md` §2.2、§2.3、§5。

## Expected Files
`src-tauri/src/verify.rs` 及测试。

## Dependencies
Task 03（可用手工构造 ZIP 做测试）。

## Implementation Steps
- [ ] 实现 `is_safe_archive_path` 与 ZIP 条目预检（重复、目录、符号链接、上限）。
- [ ] 流式校验实际大小/SHA-256、checksums 集合与 manifest 负载集合/来源汇总。
- [ ] 实现空目录判定、完整 verify 前置、逐条 `create_new` 流式解压与二次哈希。
- [ ] 失败时只清理本次创建的文件/目录。
- [ ] 测试正常、篡改、缺/多文件、Zip Slip、ADS/盘符/保留名、非空目标。

## Tests And Checks
```powershell
cargo test --manifest-path src-tauri/Cargo.toml verify
```

## Definition Of Done
- [ ] 任何无效/被篡改归档均不会开始解压。
- [ ] 目标非空时无文件被修改。
- [ ] 危险路径在解压前被拒绝。

