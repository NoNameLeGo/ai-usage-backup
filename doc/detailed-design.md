# 详细设计

> 本文是实现与测试的契约。字段名除 Rust 内部结构外，跨 IPC 与 JSON 文件统一使用 `camelCase`；路径在清单中统一使用 `/`。

## 1. 预期文件结构

```text
ai-usage-backup/
├─ .github/workflows/ci.yml
├─ .github/workflows/release.yml
├─ AGENTS.md
├─ README.md
├─ .gitignore
├─ doc/…
├─ package.json / pnpm-lock.yaml / tsconfig.json / vite.config.ts / vitest.config.ts
├─ index.html
├─ src/
│  ├─ main.ts            应用状态、渲染、事件、模态框
│  ├─ api.ts             Tauri invoke 封装、错误归一化、事件订阅
│  ├─ types.ts           与 Rust DTO 对齐的 TypeScript 类型
│  ├─ format.ts          字节/时间/状态格式化等纯函数
│  ├─ styles.css         视觉与响应式样式
│  ├─ themes.css         官方 Catppuccin 四风味与档案纸的颜色令牌映射
│  ├─ theme.ts           主题目录、应用/缓存、配色选择对话框
│  ├─ theme-ui.css       侧栏配色入口与选择器样式
│  ├─ theme.test.ts      主题目录/触发按钮/缓存纯函数测试
│  ├─ test/              前端单测
│  └─ vite-env.d.ts
└─ src-tauri/
   ├─ Cargo.toml / Cargo.lock / build.rs / tauri.conf.json
   ├─ capabilities/default.json
   ├─ icons/…
   └─ src/
      ├─ main.rs         入口；先处理 CLI，再启动 Tauri
      ├─ lib.rs          run()、状态与 invoke_handler 注册
      ├─ cli.rs          无窗口模式参数与退出码
      ├─ commands.rs     Tauri 命令、进度事件
      ├─ models.rs       DTO 与持久化结构
      ├─ error.rs        AppError { code, message, requires }
      ├─ paths.rs        AppPaths、EnvSnapshot、便携路径
      ├─ sources.rs      来源解析、白名单扫描、指纹
      ├─ snapshot.rs     SQLite 快照、暂存、ZIP、manifest、RESTORE.md
      ├─ verify.rs       校验与安全解压
      ├─ retention.rs    文件名规则、保留算法
      ├─ targets.rs      BackupTarget、LocalTarget
      ├─ webdav.rs       P1 WebDAV target 与客户端
      ├─ credentials.rs  P1 SecretStore
      ├─ store.rs        设置/历史/状态/日志/锁
      ├─ schedule.rs     计划时间、任务 XML、schtasks
      ├─ backup.rs       单次运行编排
      └─ tests/          可选：Rust 集成测试
```

## 2. 核心数据契约

### 2.1 Settings（`settings.json`，无密码）

```json
{
  "version": 1,
  "theme": "archive",
  "sources": { "tokenMonitor": true, "pi": false, "dsh": false, "piDefault": false },
  "backupDir": "",
  "retention": { "maxCount": 5, "maxTotalBytes": 5368709120 },
  "schedule": {
    "enabled": false,
    "frequency": { "mode": "every_days", "every": 1, "hour": 9, "minute": 0 }
  },
  "webdav": {
    "enabled": false,
    "url": "https://dav.jianguoyun.com/dav/",
    "username": "",
    "remoteDir": "ai-usage-backup",
    "allowRawUpload": false
  },
  "hideHostname": false
}
```

- 默认来源：仅 Token Monitor 开；Pi、dsh、`piDefault` 关。原始来源默认关闭，首次打开需确认。
- `theme` 取值：`archive`（默认，原生档案纸）、`catppuccin-latte`、`catppuccin-frappe`、`catppuccin-macchiato`、`catppuccin-mocha`；未知值返回 `invalid_settings`。配色选择通过独立命令 `set_theme` 即时保存，只修改该字段，不触发隐私确认/计划任务/备份流程；设置页保存其他字段时必须保留当前已选主题（`handleSave` 取最新 `bootstrap.settings.theme`）。
- `retention.maxCount` 为 `null` 表示不限份数，`maxTotalBytes` 为 `null` 表示不限大小；默认分别为 5 与 5 GB。若设置，`maxCount` 必须在 1..=10000，`maxTotalBytes` 必须 > 0。
- `frequency.mode` 仅 `every_hours`（`every` 1..=23）或 `every_days`（`every` 1..=365，`hour` 0..=23，`minute` 0..=59）。UI 中“每天 09:00”即 `every_days, every=1`。
- `webdav.url` 必须为 `https://`，不得带 userinfo；`remoteDir` 为 `/` 分隔的相对路径，禁止空段、`.`、`..`、反斜杠和控制字符；`username` 在启用时非空。
- 保存请求额外带三个确认位：`confirmRawLocal`、`confirmWebdav`、`confirmRawWebdav`。后端比较新旧设置：
  1. 原始来源由全关变为有开 → 需要 `confirmRawLocal`；
  2. WebDAV 由关变开 → 需要 `confirmWebdav`；
  3. “WebDAV 启用 + 允许原始上传 + 有原始来源”由不成立变为成立 → 需要 `confirmRawWebdav`。
  缺少时返回 `AppError { code: "confirmation_required", requires: "raw_local" | "webdav" | "raw_webdav" }`；前端按 `requires` 显示对应警告，用户确认后带对应确认位重试。确认不落盘，每次新的开启转换都重新要求。

### 2.2 清单 `manifest.json`

```json
{
  "format": "ai-usage-backup",
  "formatVersion": 1,
  "appVersion": "0.1.0",
  "snapshotId": "018f…uuid-v4",
  "createdAt": "2026-12-22T03:04:05.678Z",
  "timezoneOffsetMinutes": 480,
  "trigger": "manual",
  "device": "desktop-abc",
  "hostname": "DESKTOP-ABC",
  "encrypted": false,
  "selectedSources": ["token_monitor", "pi", "dsh"],
  "sources": [
    { "kind": "pi", "root": "%USERPROFILE%\\.pi\\agent\\sessions", "fileCount": 2, "totalBytes": 4096 }
  ],
  "files": [
    { "path": "sources/pi/sessions/project/a.jsonl", "size": 2048, "mtime": "2026-12-22T02:00:00Z", "sha256": "…64 hex…" }
  ],
  "skipped": [
    { "source": "dsh", "path": "project-x/session.v3.jsonl.zstd", "reason": "读取失败：…" }
  ],
  "warnings": ["…"]
}
```

- `trigger`：`manual` / `scheduled` / `cli`；`hostname` 在 `hideHostname=true` 时为 `null`，`device` 始终是清洗后的文件名设备标识。
- `sources[].root` 使用环境变量可还原形式：`%APPDATA%\Token Monitor`、`%USERPROFILE%\.pi\agent\sessions`、`$PI_CODING_AGENT_DIR\sessions`、`%USERPROFILE%\.dsh\sessions`、`$DSH_HOME\sessions`。不写绝对用户目录。
- `files` 恰好覆盖除 `manifest.json`、`checksums.sha256`、`RESTORE.md` 外的全部归档条目，按 `path` 排序；`sources` 的 `fileCount/totalBytes` 必须与实际分组一致。
- `encrypted` 首版恒为 `false`。

### 2.3 `checksums.sha256` 与 `RESTORE.md`

- `checksums.sha256` 每行 `<64位小写hex><两个空格><相对路径>\n`，按路径排序，覆盖除自身外的全部条目（含 `manifest.json` 与 `RESTORE.md`）。UTF-8，LF。
- `RESTORE.md` 由程序生成，中文说明：ZIP 未加密；恢复前退出 Token Monitor / Pi / dsh；Token Monitor 白名单文件回到 `%APPDATA%\Token Monitor`；Pi 文件回到实际 sessions 根（`$PI_CODING_AGENT_DIR\sessions` 或 `%USERPROFILE%\.pi\agent\sessions`）；dsh 文件回到 `$DSH_HOME\sessions` 或 `%USERPROFILE%\.dsh\sessions`；保留相对目录；不自动覆盖；之后可让 Token Monitor 重扫。只列实际包含的来源。

### 2.4 运行历史 `history.json` 与 DTO `HistoryEntry`

```ts
interface HistoryEntry {
  id: string; startedAt: string; finishedAt: string;
  trigger: "manual" | "scheduled" | "cli";
  status: "success" | "skipped" | "partial_success" | "failed";
  snapshotId: string | null; fileName: string | null; archivePath: string | null;
  sizeBytes: number | null; sha256: string | null; verified: boolean | null;
  durationMs: number;
  sources: Array<{ kind: string; label: string; fileCount: number; totalBytes: number }>;
  targets: TargetOutcome[];
  warnings: string[]; error: string | null;
}
interface TargetOutcome {
  id: string; kind: "local" | "webdav"; label: string;
  status: "success" | "partial_success" | "failed" | "skipped";
  location: string | null; bytes: number | null; error: string | null;
  warnings: string[]; deleted: Array<{ name: string; sizeBytes: number }>;
}
```

- 历史最多 500 条，新记录在前；原子写回。`skipped` 记录 `targets[].status="skipped"`，不新增 ZIP。
- 运行前置错误（设置无效、无可用来源、已有实例）由命令返回 `AppError`；其中备份开始后的失败尽量落为 `status="failed"` 的历史再正常返回，供 UI 展示。

### 2.5 状态与跳过

`state.json`：

```json
{
  "version": 1,
  "targets": {
    "local:C:\\Backups": {
      "fingerprint": "…sha256…",
      "fileName": "ai-usage-backup-desktop-abc-20261222-110000.zip",
      "sizeBytes": 123456,
      "recordedAt": "2026-12-22T03:00:01Z"
    }
  }
}
```

目标 ID：本地为 `local:<规范化备份目录>`；WebDAV 为 `webdav:<规范化URL>#<remoteDir>`。

**指纹** = 对下列规范 JSON 做 SHA-256：

```json
{"version":1,"sources":[{"kind":"token_monitor","root":"<解析后的绝对根>","available":true,"files":[{"path":"archive/相对路径","size":123,"mtimeNs":"1700000000000000000"}],"sidecars":[{"path":"session-usage-archive.sqlite-wal","size":456,"mtimeNs":"…"}]}]}
```

- 只含所选且存在的来源；不可用来源写 `available:false`，并使 `fingerprintOk=false`。
- SQLite 主库额外纳入同目录 `-wal` 的大小/mtime（sidecars），避免 WAL 写入漏检；**不纳入 `-shm`**，因为 SQLite 在普通读取时就会重写共享内存索引，纳入会造成未变化也永不跳过。sidecar 不进入 ZIP。
- `fingerprintOk` 还要求扫描无元数据/读取错误。只有 `fingerprintOk=true` 才写目标状态或允许跳过。
- 定时跳过条件：`force=false` 且存在指纹且所有启用目标都有同一指纹、`fileName`，且 `target.has_snapshot(fileName, sizeBytes)=true`（本地存在且大小一致；WebDAV HEAD 200 且长度一致）。否则生成新快照。手动 `force=true` 从不跳过。
- 只有**最近一次实际备份运行完整成功**才保留可跳过状态：一次运行最终为 `failed` 或 `partial_success` 时，必须移除所有当前启用目标的旧跳过状态（即使其中某个目标本次成功）；下一次定时就会重新尝试。只有完整成功且扫描质量完整时，才为所有成功目标记录同一指纹/文件。`skipped` 不改变状态。

### 2.6 其他 IPC DTO

```ts
interface SourceDescriptor {
  kind: "token_monitor" | "pi" | "dsh" | "pi_default";
  label: string; description: string; available: boolean;
  resolvedPath: string; portablePath: string;
  fileCount: number; totalBytes: number; latestModified: string | null;
  selected: boolean; raw: boolean; isExtraPi: boolean;
  includedFiles: string[]; note: string | null;
}
interface Bootstrap {
  appVersion: string; dataDir: string; logFile: string;
  settings: Settings; sources: SourceDescriptor[]; history: HistoryEntry[];
  summary: {
    lastRun: HistoryEntry | null; lastSuccessAt: string | null;
    nextScheduledAt: string | null; archiveCount: number; archiveBytes: number;
    backupDirConfigured: boolean; latestOverLimit: boolean;
  };
  schedule: ScheduleStatus; webdavHasPassword: boolean;
  warnings: string[];
}
interface ScheduleStatus {
  enabled: boolean; registered: boolean; taskName: string;
  executablePath: string | null; nextRunAt: string | null; detail: string | null;
}
interface VerificationReport {
  valid: boolean; snapshotId: string | null; createdAt: string | null;
  appVersion: string | null; fileCount: number; totalBytes: number;
  sources: Array<{ kind: string; fileCount: number; totalBytes: number }>;
  issues: string[];
}
interface ExtractReport {
  destination: string; filesExtracted: number; bytesExtracted: number; snapshotId: string;
}
interface LogsView { path: string; totalBytes: number; lines: string[]; }
interface SaveSettingsResult { settings: Settings; schedule: ScheduleStatus; warnings: string[]; }
interface WebDavTestReport { ok: boolean; message: string; remoteDirectoryCreated: boolean; elapsedMs: number; }
interface BackupProgress {
  runId: string;
  stage: "scanning" | "staging" | "packaging" | "verifying" | "uploading" | "cleaning" | "done" | "skipped";
  message: string; current: number | null; total: number | null;
}
```

## 3. 来源解析与扫描

`EnvSnapshot` 从进程环境读取并允许测试注入：`userProfile`、`appData`、`piCodingAgentDir`、`dshHome`、`computerName`、`userName`、`userDomain`。空字符串按未设置处理。

| 来源 | 解析 | 白名单 |
|---|---|---|
| Token Monitor | `%APPDATA%\Token Monitor` | 精确文件名：`session-usage-archive.sqlite`、`daily-history-calendars.json`、`daily-history-archive.json`、`collector-anchor.json`、`limits-history.sqlite` |
| Pi 生效根 | `PI_CODING_AGENT_DIR` 非空 → `<dir>\sessions`；否则 `%USERPROFILE%\.pi\agent\sessions` | `sessions` 子树内普通 `.jsonl` 文件；忽略 `.last-cleanup` 等非 `.jsonl` 文件 |
| Pi 附加默认根 | 仅当生效根来自环境变量且与默认路径不同、默认目录存在 | 同上；清单/归档前缀 `sources/pi-default/sessions/`，清单 kind `pi_default` |
| dsh | `DSH_HOME` 非空 → `<home>\sessions`；否则 `%USERPROFILE%\.dsh\sessions` | `sessions` 子树内普通文件，basename 满足 `session[.v<数字>].jsonl[.zstd]` |

- 遍历用 `symlink_metadata`/`DirEntry::file_type`，不跟随符号链接；只接受普通文件与目录，其他类型计入 ignored。Token Monitor 只 stat 白名单文件，不枚举或记录其他文件名。
- 对非白名单文件仅计数 `ignoredNonWhitelisted`，不把文件名写入清单。对匹配白名单但读取/metadata 失败的文件，记入 `skipped` 并使快照 `qualityComplete=false`。扫描目录失败同样置 false 并写 warning。
- 路径不是有效 UTF-8、或不符合归档安全路径规则的文件跳过并警告。
- 归档路径映射：`token-monitor/<name>`、`sources/pi/sessions/<rel>`、`sources/pi-default/sessions/<rel>`、`sources/dsh/sessions/<rel>`，其中 `<rel>` 用 `/` 连接。
- 指纹 sidecar 只针对 Token Monitor `.sqlite`：`<name>-wal` 存在时纳入，不进归档；`-shm` 明确忽略。
- 来源目录不存在：`available=false`、`fileCount=0`、warning，`fingerprintOk=false`。存在但无白名单文件：`available=true`、`fileCount=0`；若最终没有任何文件可归档则备份失败。

## 4. 快照构建

### 4.1 暂存

1. 创建 `workRoot/.ai-usage-backup-stage-<uuid>/payload`。`workRoot` 为本地备份目录（本地目标启用）或 `dataDir/work`（仅 WebDAV）。
2. 逐文件复制到 `payload/<archivePath>`，256 KiB 缓冲流式读取并同时 SHA-256；不整文件读入内存。普通文件读失败：删除该暂存文件，记 skipped/warning，`qualityComplete=false`，继续。复制前后 metadata 变化则保留实际复制字节并警告、置 `qualityComplete=false`。
3. `.sqlite`：**绝不直接打开源库**（SQLite 即使在只读连接下也可能在源目录创建/改写 `-wal`、`-shm`）。每轮先在暂存目录的私有子目录中流式复制主库及非空 `-wal`（不复制 `-shm`），对比复制前后的主库/WAL 大小与 mtime；有变化则最多重试 3 次。元数据稳定后只打开私有副本（busy timeout 5s），用 `rusqlite::backup::Backup` 生成最终暂存库。失败则删除半成品并跳过该文件、给出警告；源目录保持不动。测试用 WAL 模式合成库，覆盖活跃 WAL 数据与“源目录无新增/改动文件”。
4. 暂存文件按归档路径排序；任一归档文件存在则继续；否则返回 `no_files` 失败。
5. 单来源失败不阻止其他来源；只要有文件归档就生成快照，`qualityComplete=false` 最终映射 `partial_success`。

### 4.2 清单、ZIP 与原子改名

- `now: DateTime<Local>` 注入以便测试；`createdAt` UTC RFC3339 毫秒，`timezoneOffsetMinutes` 取本地偏移。文件名：`ai-usage-backup-<device>-<YYYYMMDD-HHmmss>.zip`，本地时间；同秒已存在则尝试 `-02`…`-99`。`device` = 主机名转小写、仅保留 `[a-z0-9-]`、合并连字符、去首尾、截断 24 字符，空则 `device`。
- 先在工作根创建 `.<fileName>.<uuid>.part`（`create_new`）。写 ZIP：
  1. 负载：`.zstd` 与 `.sqlite` 用 Stored，其余 Deflated；文件 ≥ 4 GiB 设置 `large_file(true)`；权限位 0644。
  2. `manifest.json`（Deflated）与 `RESTORE.md`（Deflated）。
  3. `checksums.sha256`（Deflated，最后写入）。
- `zip.finish()` → `flush()` → 文件 `sync_all()`。对 `.part` 计算整包 SHA-256 与大小，再调用 `verify_snapshot`；失败删除 `.part` 并报 `archive_verification_failed`。成功才交给目标发布；暂存目录由 RAII 清理。
- 发布由目标完成：本地 `rename(part, final)`（同卷）；仅 WebDAV 时上传后删除 `.part`。编排器用清理守卫确保未发布的 `.part` 被删除。

## 5. 校验与安全解压

### 5.1 `verify_snapshot`

输入 ZIP 路径，返回 `VerificationReport`（不可读也返回 `valid=false`，不 panic）。检查：

1. ZIP 可打开；条目数 ≤ 200000、总声明解压大小 ≤ 1 TiB；无空名、目录条目、符号链接（external mode `S_IFLNK`）；无重复名；所有条目名通过安全路径规则。
2. 条目流式读取并计算实际大小与 SHA-256；读取错误/CRC 错、实际大小 ≠ 声明大小均记 issue。
3. `checksums.sha256`、`manifest.json`、`RESTORE.md` 必须存在；checksums 每行格式合法、无重复、集合恰好等于“除 checksums 自身外的所有条目”，哈希与实际一致。
4. `manifest.json` 可解析；`format == "ai-usage-backup"`、`formatVersion == 1`、`snapshotId` 非空、`encrypted == false`；`files` 无重复且集合恰好等于负载条目（除三个控制文件）；每项 size/sha256 与实际一致；`sources` 的计数/字节与负载按前缀分组一致。
5. `RESTORE.md` 已在 checksum 覆盖内。

`is_safe_archive_path`：非空、≤ 1024 字符、无 NUL/反斜杠/控制字符、不以 `/` 开头或结尾、无空段、无 `.`/`..`、不含 `:`、组件不以空格或 `.` 结尾、不含 `< > " | ? *`、组件（去扩展名后大写）不是 `CON/PRN/AUX/NUL/COM1..9/LPT1..9`。所有校验使用 `split('/')`，绝不先做路径规范化后放行。

### 5.2 `extract_snapshot`

- 请求 `{ zipPath, destination }`。目标不存在则创建；存在且为目录则必须为空（`read_dir` 无任何条目）；非空返回 `AppError { code: "destination_not_empty" }`，绝不覆盖。目标是文件则 `destination_not_directory`。
- 先运行完整 verify，不通过返回 `verification_failed`（附前几条 issue）。
- 重新打开 ZIP，逐条 `create_new(true)` 流式写入并再次计算 SHA-256，必须匹配 checksums；父目录逐级创建。每次写入前 canonicalize 目标根与父目录，确认父目录位于目标根之下。
- 跟踪本次创建的文件与目录；任何错误逆序删除本次创建的文件、移除本次创建的空目录；不删除目标根之外或已有内容。成功返回 `ExtractReport`，解压包含 manifest、checksums、RESTORE.md 与全部负载。

## 6. 保留策略

### 6.1 文件名归属

只匹配目标目录直属普通文件（不跟随符号链接），名称满足：

```text
ai-usage-backup-<device>-<YYYYMMDD>-<HHmmss>.zip
ai-usage-backup-<device>-<YYYYMMDD>-<HHmmss>-<NN>.zip   (NN = 02..99)
```

`device` 精确等于当前清洗后的设备标识；解析时间部分用 `chrono::NaiveDateTime` 验证合法。其余文件（包括别的设备前缀、`*.part`、目录、用户文件）永不参与删除。WebDAV 使用 PROPFIND Depth:1 的直属文件名应用同一规则。

### 6.2 算法

```text
candidates = 匹配归档，按 (timestamp, suffix) 升序；totalCount/totalBytes
protected = 本次新写入的文件（若存在），否则最新候选
while totalCount > maxCount 或 (maxTotalBytes 存在且 totalBytes > maxTotalBytes):
    从最旧开始找第一个 != protected 的候选
    若不存在：break
    删除该文件；totalCount -= 1；totalBytes -= size；记录 deleted
若仅剩 protected 且其大小 > maxTotalBytes：保留并添加警告
```

- 新包必须已经写入并 verify 成功才调用清理；失败不调用。
- `maxCount` 与 `maxTotalBytes` 可同时、单独或都不启用。始终至少保留一份（受保护的新包）。最新一份单独超限时，删掉所有可删旧包后保留它并警告。
- 删除失败：记录 warning，不 panic，不删除其他不相关文件；该目标结果降为 `partial_success`。
- 每次删除记录名称、大小到日志与目标结果；统计返回剩余数量/字节。

## 7. 编排、目标与状态

### 7.1 运行顺序

1. `load_settings` + 校验；目标至少一个（本地备份目录或 WebDAV 启用）；创建/规范化本地目标目录并确认不位于所选来源根内。
2. `RunLock::try_acquire(dataDir/run.lock)`；失败返回 `already_running`，写日志但不写历史。
3. 扫描所选来源，得到 `SourceScan[]`、`fingerprint`、`fingerprintOk`。
4. 定时且 `!force`：若 `fingerprintOk` 且所有目标满足跳过条件，则写一条 `skipped` 历史（不新增 ZIP、不更新状态）并返回。
5. 创建 `workRoot`（本地目标启用 → 本地备份目录；否则 `dataDir/work`）；生成文件名并构建快照。
6. 发布目标（顺序本地→WebDAV）：每个目标单独捕获 `TargetOutcome`。本地成功立即清理本地旧包；WebDAV 成功上传/回读后才清理远程旧包。一个目标失败不阻止后续独立目标（本地发布失败则快照未落地，不再上传 WebDAV）。
7. 若快照 `qualityComplete=true`：对每个 `status="success"` 的目标写状态 `{fingerprint,fileName,sizeBytes,recordedAt}`。若本次最终不是完整成功（失败或部分成功），清除所有当前启用目标的跳过状态，确保下一次定时重新尝试。
8. 汇总状态：`failed`（快照失败或无目标成功）、`partial_success`（快照质量不完整或任一目标非 success）、`success`；写历史、日志、清理暂存与 `.part`。

### 7.2 `BackupTarget`

```rust
pub trait BackupTarget: Send + Sync {
    fn id(&self) -> String;
    fn label(&self) -> String;
    fn kind(&self) -> TargetKind;
    fn has_snapshot(&self, file_name: &str, expected_size: u64) -> bool;
    fn publish(&self, built: &mut BuiltSnapshot, policy: &RetentionPolicy) -> TargetOutcome;
}
```

- `LocalTarget { dir, device }`：`publish` 将 `built.partPath` 原子改名为 `dir/fileName`，再调用 `retention::apply`。若目标文件意外已存在则失败（不覆盖）。
- `WebDavTarget`（P1）：见 §9。`has_snapshot` 用 HEAD，2xx 且 Content-Length 等于期望大小；网络失败返回 false（从而不跳过）。
- 目标结果 `location`：本地为最终绝对路径；WebDAV 为去掉 userinfo 的最终 HTTPS URL（实际配置本就不允许 userinfo）。绝不包含密码。

## 8. 计划任务、单实例与日志

### 8.1 计划任务

- 任务名固定 `AI Usage Backup`。仅 Windows 实现；其他平台返回 `unsupported_platform`，不宣称可用。
- `compute_initial_start(freq, now)`：`every_days` 取今天 `hour:minute`，若不晚于 now 则加 `every` 天；`every_hours` 取 `now + every 小时` 后把秒/纳秒归零。`compute_next_run(freq, anchor, now)` 从锚点按间隔递增至严格大于 now。锚点/下次时间以本地 naive 时间存储，ISO `YYYY-MM-DDTHH:MM:SS`。
- `build_task_xml`：Task Scheduler 1.2；`StartWhenAvailable=true`、`MultipleInstancesPolicy=IgnoreNew`、`DisallowStartIfOnBatteries=false`、`StopIfGoingOnBatteries=false`、`RunOnlyIfIdle=false`、`ExecutionTimeLimit=PT6H`；当前用户 `InteractiveToken`、`LeastPrivilege`；`Exec.Command` 为当前 exe 绝对路径（XML 转义，不加引号）、`Arguments=--run-scheduled`、`WorkingDirectory` 为 exe 父目录。`every_days` 用 `CalendarTrigger/ScheduleByDay/DaysInterval`；`every_hours` 用 `TimeTrigger/Repetition/Interval=PT{N}H`。
- `apply`：启用时把 XML 写入 dataDir 临时文件（UTF-8），调用 `schtasks.exe /Create /TN "AI Usage Backup" /XML <tmp> /F`；成功后写 `schedule-meta.json {exePath, scheduleHash, anchorLocal, nextRunAt, taskName}`。关闭时 `schtasks /Delete /TN "AI Usage Backup" /F`；任务不存在视为成功。子进程使用 `CREATE_NO_WINDOW`。失败返回可操作错误（包含 schtasks stderr，限制长度）。
- 启动协调：`bootstrap` 中若设置已启用且 meta 缺失、exe/计划哈希变化或任务未注册，则重新注册；失败只进入 `schedule.detail`/`warnings`，不阻止 GUI。升级/移动便携目录后由此更新 exe 路径。
- 任务策略与程序内锁双保险：`IgnoreNew` 阻止重复启动，`StartWhenAvailable` 让错过的计划在可用时只补跑一次，程序锁保证手动与定时不互踩。

### 8.2 单实例锁

- `dataDir/run.lock` 用 `fs2::FileExt::try_lock_exclusive` 非阻塞获取；成功后截断并写当前 PID 与时间。失败映射 `already_running`（CLI 退出码 2）。锁在本次备份结束/进程崩溃时由 OS 释放；文件保留。
- 只有备份运行持有锁；GUI 空闲不持锁，因此计划任务可与 GUI 共存，但不会与正在进行的备份并发。

### 8.3 日志

- `logs/app.log`，UTF-8，每行 `UTC RFC3339 [LEVEL] event key=value…`；任何字段中的换行/回车替换为空格。写入前若将超过 2 MB，先删除 `app.log.1`，把 `app.log` 改名为 `app.log.1`，再写新文件。
- 事件：`backup_start`、`scan_done`、`skip`、`staging_file_failed`、`archive_built`、`verify_failed`、`target_success`、`target_failed`、`retention_deleted`、`backup_finished`、`already_running`、`schedule_registered` 等。字段仅路径、计数、哈希、错误码/消息。
- 禁止：密码、Authorization、Basic 头、完整会话内容、Cookie、凭据文件内容。WebDAV 错误只记状态码/精简响应消息与无 userinfo URL。
- UI `read_logs` 返回当前 `app.log` 尾部最多 500 行/256 KiB；不读取任意用户路径。

## 9. WebDAV（P1）

### 9.1 凭据

```rust
pub trait SecretStore {
    fn set_password(&self, password: &str) -> Result<(), AppError>;
    fn get_password(&self) -> Result<Option<String>, AppError>;
    fn delete_password(&self) -> Result<bool, AppError>;
}
```

- Windows：`keyring::Entry::new("ai-usage-backup", "webdav-password")`（Windows 凭据管理器）。服务/账户名固定，不随用户名变化；UI 说明更换账号时需同时重存应用密码。
- 非 Windows 暂返回 `unsupported_platform`；macOS 后续接 Keychain。测试用 `MemorySecretStore`。
- 命令：`save_webdav_password(password)`、`clear_webdav_password()`、`test_webdav_connection(request)`。密码永不进入 `Settings`、历史、日志或返回值；`Bootstrap.webdavHasPassword` 仅布尔。

### 9.2 客户端

- 生产强制 `https://`，URL 不得含 userinfo；`reqwest::blocking::Client` 使用 rustls 默认证书验证，不关闭校验、不跟随重定向、连接超时 15s、总超时 600s。测试可显式启用 `allow_insecure_loopback` 仅访问 `127.0.0.1` mock。
- 基本认证由 `basic_auth(username, Some(password))` 添加；不打印请求头。
- 路径构建：`remoteDir` 逐段百分号编码；文件名单段编码；base URL 需以 `/` 结尾（缺则补）。
- 方法：
  - `ensure_collection`：逐级 `MKCOL`；接受 200/201/204/405。401/403 返回 `webdav_auth_failed`；其他错误带状态码。
  - `publish`：先确保目录；上传到 `ai-usage-backup-upload-<uuid>.part`（`PUT`，显式 `Content-Length`，流式 File body）；2xx 后 `MOVE` 到最终名，`Destination` 为绝对编码 URL、`Overwrite: F`。MOVE 返回 405/501 时先 DELETE 临时文件，再直接 `PUT` 最终名；其他失败 DELETE 临时文件并报错。任何失败不触发远程清理。
  - 回读：GET 最终名流式计算 SHA-256 与字节数，必须等于本地；若 GET 返回 405/501，则 HEAD 且 Content-Length 必须等于大小，否则失败。校验失败尝试 DELETE 刚上传的最终名并报错。
  - 远程保留：仅在新包上传并回读成功后，`PROPFIND Depth:1`（解析 DAV `response/href/getcontentlength`）列出直属文件；应用 §6 规则；DELETE 仅限匹配本设备前缀的旧名；不删除非匹配文件或当前受保护新包。
  - 测试连接：确保远程目录存在 → PUT 一个 `ai-usage-backup-connection-probe-<uuid>.txt` → GET/HEAD 校验 → DELETE 探针；返回耗时、是否创建目录、成功/错误消息。错误也返回 `WebDavTestReport.ok=false`，不抛密码。

### 9.3 编排门禁

- 启用 WebDAV 时，若快照含任一原始来源且 `webdav.allowRawUpload=false`：不发起任何上传，目标结果 `failed`，错误 `raw_upload_blocked`，本地结果不受影响，整体 `partial_success`。
- `allowRawUpload=true` 只能通过带 `confirmRawWebdav=true` 的设置保存生效；UI 在真正切换时展示二次确认，强调“云端可读明文 ZIP，未加密”。
- 密码缺失：WebDAV 目标失败 `webdav_password_missing`；本地仍保留。
- 上传失败后本地归档保留，历史记录远程失败；下一次定时因远程无匹配成功状态而不跳过，会重新生成并重试。若只需补传，本轮不做单独队列，明确记入路线图。

## 10. Tauri 命令与 CLI

### 10.1 Tauri 命令

| 命令 | 入参 → 返回 |
|---|---|
| `bootstrap` | `()` → `Bootstrap`；加载设置/历史/状态、扫描来源、协调计划任务 |
| `detect_sources` | `()` → `SourceDescriptor[]` |
| `save_settings` | `SaveSettingsRequest` → `SaveSettingsResult`（含计划任务警告） |
| `set_theme` | `{ theme: ThemeId }` → `Settings`；只更新外观主题并原子保存 |
| `run_backup` | `()` → `HistoryEntry`（手动强制）；过程中发 `backup-progress` 事件 |
| `pick_folder` | `{ title?: string }` → `string | null` |
| `pick_zip_file` | `()` → `string | null` |
| `verify_snapshot` | `{ path: string }` → `VerificationReport` |
| `extract_snapshot` | `{ request: { zipPath, destination } }` → `ExtractReport` |
| `read_logs` | `{ limit?: number }` → `LogsView` |
| `save_webdav_password` | `{ password: string }` → `()` |
| `clear_webdav_password` | `()` → `boolean` |
| `test_webdav_connection` | `{ request: { url, username, password?, remoteDir } }` → `WebDavTestReport` |

所有命令返回 `Result<T, AppError>`；`AppError` 序列化为 `{ code, message, requires? }`。`run_backup` 在已有实例时返回 `already_running`，配置问题返回校验错误；备份过程中的失败返回 `HistoryEntry.status="failed"`。

### 10.2 CLI

`src/main.rs` 先解析参数；命中以下任一项不启动 GUI：

| 参数 | 行为 | 退出码 |
|---|---|---|
| `--run-scheduled` | 非强制定时备份 | 0 成功/跳过；1 失败；2 已有实例；3 部分成功 |
| `--run-now` | 强制手动备份（`trigger=cli`） | 同上 |
| `--dry-run` | 只扫描并打印指纹、来源计数、目标与是否会跳过，不写 ZIP/历史 | 0 成功；1 配置错误 |
| `--verify <zip>` | 校验并打印报告 | 0 有效；1 无效/错误 |
| `--extract <zip> --dest <dir>` | 安全解压到空目录 | 0 成功；1 失败 |
| `--version` | 打印版本 | 0 |

发布构建使用 Windows GUI 子系统，CLI 主要用于任务计划、调试与测试；所有 CLI 备份同样写日志、历史与状态，并获取同一把锁。`--dry-run` 不获取运行锁、不清理、不写状态。

## 11. GUI 设计

### 11.1 视觉方向

“安静的档案室”：暖纸色背景（`#f3efe6`）、深墨绿文字（`#17251f`）、苔绿主按钮（`#1f6b52`）、琥珀警告（`#a15c1d`）、朱红错误（`#b34532`）。细线、编号标签、少量衬线标题与清晰无衬线正文；不使用通用渐变卡片堆叠或图表。左侧窄导航，右侧内容最大宽度约 1120px；窗口 1220×820，最小 1040×720。使用系统字体（Microsoft YaHei UI / Segoe UI）与等宽字体（Cascadia Mono），离线可用，无外部字体/CDN。所有交互控件有 `:focus-visible`；正文对比度达到 WCAG AA。

配色系统在保留档案纸主题的同时加入 Catppuccin 官方四风味：**Latte（浅色）**、**Frappé / Macchiato / Mocha（深色）**。色值来自 `catppuccin/palette` 的 `palette.json`（`catppuccin/catppuccin`，MIT）。所有原硬编码颜色纳入 `--t-*` 令牌；`src/themes.css` 为每套风味提供 base/mantle/crust/surface/overlay/text/subtext 与绿/青/黄/桃/红/柔紫等映射，强调色文字在 Latte 上以 `color-mix` 向 text 加深，以满足小字号 WCAG AA；Latte 保留深色书脊（Frappé base）以维持导航对比度。深色主题下主按钮、危险/警告按钮、步骤节点等反色文字切换为 crust/base 以保持可读。

### 11.2 页面

- **概览**：标题与明文风险提示条；最近结果、上次成功、下次计划、本地保留占用四项状态；“立即备份”主按钮（无目录/无来源时引导到设置）；三张来源卡片（图标、状态点、路径、数量/大小/最近修改、开关）。`pi_default` 仅在检测到时显示为附加卡。运行时显示分阶段进度条、当前文件计数、取消说明（首版不强杀，仅提示）。
- **历史**：状态筛选；每条显示状态、时间、触发方式、内容范围、文件大小、校验标记、位置与警告/错误；可展开看目标结果、删除明细、SHA-256。空状态说明第一次备份后会出现在此。
- **恢复**：选择 ZIP → 校验报告（有效/问题列表）→ 选择空目录 → 解压；明确“不会写回原位置、不会覆盖”。显示恢复后手动步骤（`RESTORE.md` 要点）。
- **设置**：备份内容（含原始记录确认）、本地目录、定时、保留、WebDAV、隐私。保存时按后端 `requires` 依次展示模态确认，再重试保存。WebDAV 密码框只写；已保存时显示占位提示，留空不修改；有“保存密码”“清除密码”“测试连接”。开启 WebDAV 首次确认；允许原始上传需额外二次确认，模态框用醒目文案说明未加密明文与云端可读风险。
- **日志**：当前日志文件路径、总大小、刷新按钮、最近 500 行等宽滚动区域；只读。
- **配色主题**：左侧栏底部“配色 / THEME”按钮显示当前主题名与色板，点击打开选择器；五张卡片展示迷你界面预览、主题名、官方/原生标识、说明与官方色点。选中即通过 `set_theme` 保存并应用；`aria-live` 播报成功，失败时恢复原选择并在框内报错。Esc、关闭按钮、点击遮罩或“完成”关闭并还原触发按钮焦点；Tab 在模态内循环，后台滚动锁定。窄屏（≤680px）单列。

### 11.3 前端状态与可访问性

- 启动 `bootstrap()` 加载；失败显示可重试错误页。所有 Tauri 调用经 `api.ts`；错误统一为 `{code,message,requires}`。
- 模态框 `role="dialog" aria-modal="true"`，标题/描述关联，初始焦点在取消按钮，Esc 关闭，关闭后还原焦点；不使用浏览器 `confirm()`。
- 表单标签显式 `for`；按钮有文字或 `aria-label`；状态不只用颜色表达（同时有图标/文字）。异步操作期间禁用重复提交并显示 `aria-busy`。
- 所有来自后端/文件系统的字符串在插入 HTML 前转义；日志用 `textContent`。
- 浏览器预览/前端测试可注入 `window.__AI_USAGE_BACKUP_MOCK__` 使用内存数据；正式 Tauri 环境不设置，始终走真实 invoke。
- 启动前由 `index.html` 内联脚本从 `localStorage["ai-usage-backup-theme"]` 预置 `data-theme`，减少主题闪烁；bootstrap 后以后端 `settings.theme` 为准并回写缓存。`applyTheme` 同步 `color-scheme` 与 `meta[name=theme-color]`。`localStorage` 仅作首帧提示，不替代设置持久化。

## 12. 错误处理与代码

统一 `AppError { code: String, message: String, requires: Option<String> }`；常用 code：

`invalid_settings`、`confirmation_required`、`no_sources_selected`、`no_files`、`backup_dir_missing`、`backup_dir_inside_source`、`already_running`、`destination_not_empty`、`destination_not_directory`、`verification_failed`、`archive_verification_failed`、`io_error`、`sqlite_error`、`zip_error`、`schedule_failed`、`unsupported_platform`、`webdav_password_missing`、`webdav_auth_failed`、`webdav_error`、`raw_upload_blocked`、`internal_error`。

错误消息为可操作中文，包含路径/状态码等必要上下文，但不含凭据或正文。前端按 code 做特定引导（如 `destination_not_empty` 提示重新选空目录），其余展示 message。

## 13. 测试计划

### 13.1 Rust（全部使用 `tempfile` 合成数据）

| 模块 | 用例 |
|---|---|
| `sources` | Pi 默认/环境变量/附加默认根；DSH 默认/`DSH_HOME`；dsh 文件名正反例；只纳入 `.jsonl`/匹配文件；诱饵 `.credentials.yaml`、`auth.json`、`credentials.json`、`settings.json`、缓存、符号链接均不进；缺失来源；Token Monitor 精确白名单；SQLite WAL sidecar 影响指纹 |
| `snapshot` | 合成 Pi/dsh/Token Monitor JSON 生成 ZIP；manifest 字段、文件集合、checksums 全通过 verify；敏感诱饵不在 ZIP；同秒文件名后缀；源文件读取失败产生 partial 且其他文件仍归档；SQLite WAL 活跃写入时快照含已提交数据；无文件失败且无最终 ZIP |
| `verify` | 正常通过；改一个字节失败；缺文件/多文件失败；坏 checksums 格式；非法路径/重复名/符号链接被拒；manifest 与实际不符失败 |
| `extract` | 正常解压且哈希一致；非空目标拒绝且原文件不变；危险 ZIP 拒绝且目录外无文件；篡改包拒绝；创建权限错误时清理本次部分输出（可行时） |
| `retention` | 6 份默认保留最新 5；份数/大小同时与分别启用；无限制；最新单独超限保留+warning；别的设备前缀/用户文件/目录/临时文件不动；受保护新包不删；名称非法不匹配 |
| `backup` | 手动强制新增；定时未变 skipped 不新增；上次失败/部分成功不跳过；目标快照丢失不跳过；指纹变化新增；部分来源失败仍本地成功；WebDAV 失败本地保留并 partial；跳过状态不更新 |
| `store` | 设置原子保存/加载；确认门禁；历史上限；状态更新；日志滚动且无密码/正文；`theme` 默认 archive、缺省回退、白名单校验、`set_theme` 持久化且不改其他字段 |
| `schedule` | 频率验证；初始/下次时间（天/小时、跨日）；XML 转义、字段、动作参数；mock 子进程输出解析（不依赖真实 schtasks） |
| `webdav` | 强制 HTTPS；mock：认证失败、MKCOL、临时 PUT→MOVE、回读、失败清理、远程保留仅删自己、上传失败不清理；raw 门禁；凭据只在 MemorySecretStore；密码不出现在错误消息 |
| `lock` | 第一把锁成功、第二个句柄失败；释放后可重新获取 |

### 13.2 前端

- `format.test.ts`：字节、日期、状态标签、设备/保留摘要格式化、HTML 转义。
- `api.test.ts` 或纯函数测试：`requires` 错误解析；mock 数据下 bootstrap/保存确认流程可渲染（轻量 DOM 或抽出的纯状态函数）。
- `theme.test.ts` / `mock.test.ts`：五套主题目录与官方色值；主题 id 白名单与未知值回退；侧栏简短标签；缓存容错；mock `setTheme` 持久化、非默认主题在设置页保存时保留、非法主题拒绝。
- 浏览器 QA：五主题全页截图、切换/缓存/设置保留主题、Esc 焦点还原、窄屏单列无横向溢出；对五主题 × 五页面 + 选择器遍历全部可见文本做对比度审计（均 ≥WCAG AA 阈值）。
- 命令：`pnpm test`、`pnpm typecheck`、`pnpm build`。

### 13.3 CI 与产物

- `.github/workflows/ci.yml`：push / pull_request / workflow_dispatch（仅文档改动不触发）；`frontend` job 跑 `pnpm install --frozen-lockfile`、`pnpm test`、`pnpm typecheck`、`pnpm build`；`rust-tests` job 在 `windows-latest` 跑 `cargo test --manifest-path src-tauri/Cargo.toml`；`windows-build` job 依赖前两者，在干净 checkout 上 `pnpm tauri build --bundles nsis`，打包便携 ZIP，上传 `ai-usage-backup-windows-x64` artifact（含安装器、便携 ZIP、SHA256SUMS）。
- `.github/workflows/release.yml`：`push.tags: v*` 与 `workflow_dispatch`（输入 tag）；测试后构建并由 `tauri-action` 或 `gh release` 上传 NSIS 与便携 ZIP 到 GitHub Release（草稿可检查后发布）。无签名证书，README 提示 SmartScreen。

## 14. 实施顺序与风险控制

1. 文档、仓库基线、Tauri 最小壳与 CI 先跑通，确认 Actions 能产出真实 Windows 产物。
2. 按 `sources → snapshot/verify/extract → retention/store → backup/schedule → GUI → WebDAV` 顺序小步实现，每一步推送并记录真实检查结果。
3. 本机只运行前端工具；Rust 以 Actions 为准。每次 CI 失败读取日志修复，不跳过测试。
4. 下载 CI 产物到本机独立临时目录，仅用合成来源做 GUI 冒烟；不触碰真实 `.pi`/`.dsh`/Token Monitor 数据。
5. 未实际验证的项目（真实坚果云、真实 macOS、签名）在最终报告中明确列为未验证/路线图。
