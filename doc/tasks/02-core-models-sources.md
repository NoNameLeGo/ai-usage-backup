# Task 02：设置模型、路径解析与白名单扫描

## Objective
用纯 Rust 核心实现设置/错误模型、`EnvSnapshot`、Pi/dsh/Token Monitor 路径解析、严格白名单扫描、指纹及对应合成数据测试。

## Input Docs
`doc/detailed-design.md` §2.1、§3；`doc/proposal.md` §4。

## Expected Files
`src-tauri/src/error.rs`、`models.rs`、`paths.rs`、`sources.rs`、`store.rs`（设置部分）、`lib.rs`。

## Dependencies
Task 01。

## Implementation Steps
- [ ] 定义 `Settings` 默认值与 serde camelCase、`AppError`、`EnvSnapshot`。
- [ ] 实现 Token Monitor 精确白名单、Pi 环境变量优先/附加默认根、dsh 环境变量与文件名规则。
- [ ] 递归扫描只收普通文件，不跟随符号链接；计算大小/mtime/ignored/skipped/portable root。
- [ ] 实现元数据指纹（含 SQLite `-wal` sidecar，忽略随读取变化的 `-shm`）与 `fingerprintOk`。
- [ ] 添加合成临时目录测试，覆盖全部正反例。

## Tests And Checks
```powershell
cargo test --manifest-path src-tauri/Cargo.toml sources
```

## Definition Of Done
- [ ] 诱饵凭据/设置/缓存/符号链接永不进入扫描结果。
- [ ] 所有路径优先级与 dsh 文件名边界有测试。
- [ ] 测试不使用真实用户数据。
