# Task 08：WebDAV P1（坚果云优先）

## Objective
实现 HTTPS WebDAV target、系统凭据存储、远程上传/回读/保留、原始上传门禁、mock 协议测试与 UI 接线。

## Input Docs
`doc/detailed-design.md` §9、§2.1、§10、§11。

## Expected Files
`src-tauri/src/webdav.rs`、`credentials.rs`、`targets.rs`、`backup.rs`、`commands.rs`、`src/**` 中 WebDAV 表单与测试。

## Dependencies
Task 06、07。

## Implementation Steps
- [ ] `SecretStore` 与 Windows keyring 实现、内存 fake；密码命令不返回值/日志。
- [ ] 生产强制 HTTPS、禁重定向/禁无效证书；MKCOL、PUT 临时名、MOVE、GET 回读、HEAD 跳过检查。
- [ ] 远程保留仅删本设备匹配归档；上传/回读失败不清理、不留半成品。
- [ ] 原始记录默认禁传；允许开关与后端确认门禁。
- [ ] 本地 `TcpListener` mock WebDAV 测试；连接测试与 UI。

## Tests And Checks
```powershell
cargo test --manifest-path src-tauri/Cargo.toml webdav
cargo test --manifest-path src-tauri/Cargo.toml credentials
pnpm test
```

## Definition Of Done
- [ ] mock 上认证、建目录、上传、回读、保留、失败路径有测试。
- [ ] 密码不出现在设置、历史、日志、ZIP 或错误消息。
- [ ] 未用真实坚果云凭据；真实服务验收列为待用户验证。

