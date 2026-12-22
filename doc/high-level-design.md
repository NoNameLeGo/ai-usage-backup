# 高层设计

## 1. 架构总览

```text
┌──────────────────────────────────────────────────────────────┐
│ Tauri 2 窗口（Windows WebView2；macOS WKWebView 后续）       │
│  简体中文 GUI：概览 / 历史 / 恢复 / 设置 / 日志               │
│  TypeScript + Vite，无 Electron、无重型 UI 框架               │
└──────────────────────────┬───────────────────────────────────┘
                           │ Tauri invoke / event（仅 JSON DTO）
┌──────────────────────────▼───────────────────────────────────┐
│ Rust 核心库 ai_usage_backup_lib                              │
│  commands.rs        Tauri 命令与事件                          │
│  backup.rs          编排：扫描→指纹→跳过→暂存→ZIP→校验→发布→保留│
│  sources.rs         路径解析、白名单扫描、指纹                 │
│  snapshot.rs        暂存、SQLite 一致性快照、流式 ZIP、manifest │
│  verify.rs          归档完整性校验与安全解压                   │
│  retention.rs       仅本工具本设备归档的保留算法               │
│  schedule.rs        Windows Task Scheduler XML 与注册/查询     │
│  targets.rs         BackupTarget 抽象 + LocalTarget           │
│  webdav.rs          P1：WebDAV target、mock 可测              │
│  credentials.rs     P1：SecretStore；Windows 凭据管理器        │
│  store.rs           设置/历史/状态/滚动日志/单实例锁           │
└──────┬───────────────┬────────────────┬───────────────────────┘
       │               │                │
  文件系统/ZIP      SQLite online     schtasks.exe /         HTTPS WebDAV
  流式 I/O          backup API        Windows Task Scheduler  (P1, 坚果云)
```

同一个可执行文件有两种入口：

- 无参数：启动 Tauri GUI；
- `--run-scheduled` / `--run-now` / `--verify` / `--extract` / `--dry-run`：无窗口命令行入口。`--run-scheduled` 由任务计划程序调用，使用同一套核心编排与单实例锁。

## 2. 模块边界与职责

| 模块 | 职责 | 不做什么 |
|---|---|---|
| `models.rs` | 所有持久化与 IPC DTO，`serde(rename_all="camelCase")` | 不访问网络或文件系统 |
| `paths.rs` | 应用数据目录、环境快照、环境变量可还原的展示路径 | 不扫描来源 |
| `sources.rs` | 解析 Pi/dsh/Token Monitor 根，严格白名单扫描、元数据指纹 | 不打包、不读取凭据/设置 |
| `snapshot.rs` | 在工作目录暂存、哈希、流式写 ZIP、清单与 `RESTORE.md` | 不决定保留、不上传 |
| `verify.rs` | 校验归档、解析清单、检查路径安全、解压到空目录 | 不自动覆盖、不清理原数据 |
| `retention.rs` | 纯算法：匹配前缀、排序、删除最旧、保护最新、返回警告 | 不碰不匹配文件 |
| `targets.rs` | `BackupTarget` trait、`LocalTarget`、目标结果模型 | WebDAV 细节在独立模块 |
| `backup.rs` | 一次运行的状态机、单实例、跳过、目标发布、历史落盘 | 不依赖 Tauri UI |
| `schedule.rs` | 频率校验、下次运行时间、任务 XML、`schtasks` 注册/注销/查询 | 不执行备份 |
| `store.rs` | 原子读写设置/历史/状态、滚动日志、文件锁 | 不记录密码或正文 |
| `webdav.rs` / `credentials.rs` | P1：HTTPS 客户端、凭据存储、上传/回读/远程清理 | 不把密码写到配置或日志 |
| `commands.rs` / `cli.rs` | 适配 GUI IPC 与无窗口入口 | 不重复业务逻辑 |
| `src/theme.ts` / `themes.css` / `theme-ui.css` | 配色主题目录、五套主题令牌、侧栏入口与可访问选择对话框 | 不读写备份数据、不接触凭据 |

## 3. 数据与存储

### 3.1 应用数据目录

默认 `BaseDirs::data_local_dir()/ai-usage-backup`，Windows 为 `%LOCALAPPDATA%\ai-usage-backup`。设置 `AI_USAGE_BACKUP_DATA_DIR` 可覆盖（仅测试/开发）：

```text
settings.json        用户设置（无密码）
history.json         最近 500 次运行记录
state.json           每个目标的最近成功指纹与文件名
schedule-meta.json   任务注册时的可执行文件、计划哈希、锚点与下次运行时间
run.lock             备份期间持有的独占锁（不删除）
logs/app.log         滚动日志；超过 2 MB 轮转至 app.log.1
work/                仅 WebDAV-only 时构建临时快照
```

所有 JSON 写入采用“同目录临时文件 → flush/sync → rename”。历史写入失败只影响历史，不得让已校验成功的归档回滚。

### 3.2 快照包内布局

```text
manifest.json
checksums.sha256
RESTORE.md
token-monitor/<白名单文件>                 仅选中且存在
sources/pi/sessions/<sessions 下相对路径> 仅选中且存在
sources/pi-default/sessions/...           可选附加 Pi 默认根
sources/dsh/sessions/<sessions 下相对路径> 仅选中且存在
```

每次均为完整独立 ZIP；`.zstd` 与 `.sqlite` 用 stored，其余用 deflate；逐文件固定缓冲流式 I/O，不把 transcript 整个读入内存。

### 3.3 目标抽象

```rust
pub trait BackupTarget: Send + Sync {
    fn id(&self) -> String;
    fn label(&self) -> String;
    fn kind(&self) -> TargetKind;
    fn has_snapshot(&self, file_name: &str, expected_size: u64) -> bool;
    fn publish(&self, built: &BuiltSnapshot, policy: &RetentionPolicy) -> TargetOutcome;
}
```

- `LocalTarget`：原子改名 `.part → .zip`，再按保留策略清理。
- `WebDavTarget`（P1）：校验原始上传门禁，PUT 临时名、MOVE、GET 回读 SHA-256，再做远程保留。
- 本地与 WebDAV 可同时启用，各自保留、各自记结果；本地成功但远程失败为 `partial_success`，本地归档不删除；上传失败不触发远程清理。
- 暂存目录：启用本地目标时放在本地备份目录内（保证同卷原子改名）；仅 WebDAV 时放在 `work/`。无论成功失败，RAII 清理暂存目录与 `.part`。

## 4. 关键流程

### 4.1 手动 / 定时备份

```text
校验设置 → 取单实例锁 → 扫描所选来源并生成指纹
  → 定时且非强制：检查每个目标上次成功且指纹一致且快照仍在 → skipped 结束
  → 创建暂存目录 → 逐文件流式复制/哈希（SQLite 用 backup API）
  → 写 ZIP(.part) → fsync → 用独立 verify 逻辑校验临时包
  → 本地目标：原子改名，清理旧包；WebDAV：上传、回读、清理远程旧包
  → 更新目标状态、写历史、写日志、释放锁
```

任何失败在锁内写失败历史与日志；失败前不执行清理。手动 `force=true`；定时 `force=false`。定时跳过要求**所有启用目标**的最近成功指纹相同、且快照仍可用；只要有一个目标上次失败/部分成功，就不跳过。

### 4.2 校验与恢复

```text
选择 ZIP → verify（只读）→ 通过后选择目标目录
  → 目标非空则拒绝并提示，不覆盖
  → 安全解压并逐文件复验 SHA-256；失败仅清理本次创建的部分文件
  → 展示解压位置与 RESTORE.md 指引
```

不提供自动写回原目录。恢复说明明确：先退出 Token Monitor / Pi / dsh；Token Monitor 白名单文件回其数据目录；Pi/dsh 的 `sessions` 回各自实际根；之后可让 Token Monitor 重扫。

### 4.3 定时任务

GUI 保存设置时调用 `schedule::apply`：

- 关闭：删除本工具任务（不存在不算错）；
- 开启：生成当前用户、最低权限、交互式令牌的 XML，`StartWhenAvailable=true`、`MultipleInstancesPolicy=IgnoreNew`，动作为 `<当前 exe> --run-scheduled`，用 `schtasks /Create /TN "AI Usage Backup" /XML ... /F` 注册；
- 启动时若设置已启用且记录的 exe/计划哈希与当前不同，则重新注册，覆盖升级或移动路径后的旧指向；
- 任务只会在用户登录会话中运行；本工具不存 Windows 密码、不装服务。

## 5. 外部依赖与构建

- 前端：TypeScript、Vite、Vitest、`@tauri-apps/api`；不引入 React/Vue/UI 组件库，减少体积与依赖面。
- Rust：`tauri 2`、`serde`/`serde_json`、`chrono`、`uuid`、`zip 2`、`rusqlite(bundled, backup)`、`sha2`、`hex`、`tempfile`、`fs2`、`rfd`、`hostname`、`thiserror`、`directories`、`reqwest(rustls-tls, blocking)`、`url`、`percent-encoding`、`roxmltree`；Windows 下 `keyring`。
- 原生目录/文件选择由 Rust 侧 `rfd` 提供，无需额外 Tauri 插件与 capability 扩张。
- CI：`windows-latest` + Node 22 + pnpm 10 + stable Rust；NSIS 安装包与便携 ZIP；`actions/upload-artifact` 上传；release workflow 在 tag 或 `workflow_dispatch` 时创建 GitHub Release。

## 6. 备选方案与取舍

| 方案 | 结论 |
|---|---|
| Electron | 排除：体积/内存不符合目标 |
| Wails / Avalonia | 可行但未选：用户确认 Tauri 2；Wails 同样需本机没有的 Go，Avalonia 包更大 |
| Tauri + React | 放弃：功能是设置型 GUI，Vanilla TS 足够且依赖更少 |
| 直接把全部逻辑放前端 | 放弃：无法可靠做 SQLite 一致性备份、文件锁、任务计划与系统凭据 |
| 直接复制 SQLite 文件 | 放弃：可能漏 WAL 或拿到撕裂快照；必须用 online backup API |
| 增量/去重链 | 放弃：首版每份独立完整 ZIP，恢复简单 |
| 远程与本地同一事务 | 放弃：远程失败不能回滚本地成功；按目标记录、下次重试 |
| 内存中生成 ZIP | 放弃：transcript 可能很大，必须流式 |

## 7. 风险与未知

- **编译反馈延迟**：本机无 Rust。先提交最小壳验证 CI，再逐步加入模块；最终只引用真实通过的检查。
- **任务计划真实行为**：CI 服务会话与普通桌面会话不同；XML 纯函数有单测，真实注册/无窗口执行在下载产物上实测。
- **未签名**：NSIS 安装包与 exe 可能触发 SmartScreen；README 明示。
- **WebDAV 供应商差异**：MOVE/PROPFIND 支持不一；按坚果云设计，保留临时名清理与直接 PUT 回退；真实坚果云验收需用户参与，不伪造成功。
- **明文敏感数据**：本地备份目录若被云盘同步等于上云；UI 常驻警告，原始上传默认禁止。
- **应用数据目录丢失**：历史/指纹丢失会退化为下次生成新快照，不影响归档可恢复性。
- **macOS 后续**：路径、任务调度与凭据后端均留接口；首版不宣称 macOS 已验证。

## 8. 高层测试策略

- 单元/集成（Rust，仅合成临时目录）：来源路径与白名单、诱饵凭据排除、SQLite WAL 一致性、ZIP 清单/校验和、篡改检测、Zip Slip、安全解压、保留边界、最新超限、跳过与失败重试、锁互斥、日志轮转、计划 XML/时间、WebDAV mock。
- 前端（Vitest）：格式化/状态映射、隐私与确认门禁、关键 DTO 处理；`tsc --noEmit`；`vite build`。
- CI 产物：干净 checkout 的 Windows 构建与 artifact；本地下载后实际启动、备份合成数据、verify/extract 与任务计划实测。
- 绝不使用真实 `.pi`/`.dsh`/Token Monitor 数据跑测试或删除/覆盖式恢复。
