/**
 * 浏览器预览用的内存演示后端（仅在非 Tauri 环境启用）。
 *
 * 所有路径、账号、归档名与历史都是虚构的，不会读写本机文件、不会发起网络请求。
 * 重要：这里刻意不保存任何密码明文，只用布尔值模拟“凭据管理器中是否已有密码”。
 * 演示数据与真实后端遵循同一套确认门禁（confirmation_required）。
 */
import type { BackupApi } from "./api";
import { DEFAULT_MAX_COUNT, DEFAULT_MAX_TOTAL_BYTES, selectionValue, syncSourcesWithSettings } from "./settings-model";
import { isThemeId } from "./theme";
import type {
  BackupProgress,
  BackupStage,
  Bootstrap,
  DashboardSummary,
  DeletedArchive,
  ExtractReport,
  ExtractRequest,
  HistoryEntry,
  HistoryStatus,
  LogsView,
  SaveSettingsRequest,
  SaveSettingsResult,
  ScheduleFrequency,
  ScheduleSettings,
  ScheduleStatus,
  Settings,
  SourceDescriptor,
  SourceKind,
  SourceSelection,
  SourceSummary,
  TargetOutcome,
  TargetStatus,
  Trigger,
  ThemeId,
  VerificationReport,
  WebDavTestReport,
  WebDavTestRequest,
} from "./types";
import { APP_VERSION } from "./version";

export const DEMO_BACKUP_DIR = "D:\\Backups\\ai-usage-backup-demo";
const DEMO_DATA_DIR = "C:\\Users\\demo\\AppData\\Local\\ai-usage-backup";
const DEMO_LOG_FILE = `${DEMO_DATA_DIR}\\logs\\app.log`;
const DEMO_EXE = "D:\\Programs\\AI Usage Backup\\ai-usage-backup.exe";
const DEMO_WEBDAV_URL = "https://dav.jianguoyun.com/dav/";
const DEMO_REMOTE_DIR = "ai-usage-backup";
const DEMO_REMOTE_BASE = `${DEMO_WEBDAV_URL}${DEMO_REMOTE_DIR}`;
const TASK_NAME = "AI Usage Backup";
const RESTORE_EMPTY_BASE = "D:\\Restores\\ai-usage-backup-restore";
const NON_EMPTY_DEMO_DIR = "D:\\Restores\\已有文件的演示目录";
const DEMO_FILE_PATH = "D:\\Restores\\这是一个文件.txt";
const SAMPLE_ZIP_DIR = "D:\\Restore-Samples";
const SAMPLE_ZIP_FULL = `${SAMPLE_ZIP_DIR}\\ai-usage-backup-demo-pc-20261221-185500.zip`;
const SAMPLE_ZIP_USAGE = `${SAMPLE_ZIP_DIR}\\ai-usage-backup-demo-pc-20261215-090000.zip`;
const SAMPLE_ZIP_CORRUPT = `${SAMPLE_ZIP_DIR}\\ai-usage-backup-损坏示例.zip`;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface MockOptions {
  /** 固定“当前时间”，让测试与演示数据可复现。 */
  now?: Date;
  /** 模拟进度事件的阶段间隔，测试传 0。 */
  progressDelayMs?: number;
  testDelayMs?: number;
  /** 让来源里出现 pi_default（仅作为“检测到”的附加来源）。 */
  includeExtraPi?: boolean;
  /** 空档案：无历史、未选备份目录、WebDAV 与定时都关闭。 */
  fresh?: boolean;
  /** 恢复流程的选目录动作返回一个非空演示目录，用于演示 destination_not_empty。 */
  restorePickNonEmpty?: boolean;
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

class MockAppError extends Error {
  readonly code: string;
  readonly requires: string | null;

  constructor(code: string, message: string, requires: string | null = null) {
    super(message);
    this.name = "MockAppError";
    this.code = code;
    this.requires = requires;
  }
}

function fail(code: string, message: string, requires: string | null = null): never {
  throw new MockAppError(code, message, requires);
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

function fileStamp(date: Date): string {
  return (
    `${date.getFullYear()}${pad2(date.getMonth() + 1)}${pad2(date.getDate())}-` +
    `${pad2(date.getHours())}${pad2(date.getMinutes())}${pad2(date.getSeconds())}`
  );
}

function localNaive(date: Date): string {
  return (
    `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}T` +
    `${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
  );
}

function daysAgoAt(now: Date, daysAgo: number, hour: number, minute: number): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysAgo, hour, minute, 0, 0);
}

function joinWindows(dir: string, name: string): string {
  const base = dir.replace(/[\\/]+$/, "");
  return `${base}\\${name}`;
}

function normalizeDir(path: string): string {
  return path.trim().replace(/[\\/]+$/, "").toLowerCase();
}

function utf8Length(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** 仅用于演示的确定性伪哈希（非加密用途），输出 64 位小写十六进制。 */
function demoHash(seed: string): string {
  let out = "";
  let block = seed;
  while (out.length < 64) {
    let hash = 2166136261;
    for (let index = 0; index < block.length; index += 1) {
      hash ^= block.charCodeAt(index);
      hash = Math.imul(hash, 16777619) >>> 0;
    }
    out += hash.toString(16).padStart(8, "0");
    block = `${seed}:${out.length}`;
  }
  return out.slice(0, 64);
}

function demoUuid(seed: string): string {
  const hash = demoHash(seed);
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

function wait(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeLogValue(value: string): string {
  return value.replace(/[\r\n]+/g, " ").replace(/"/g, "'");
}

/* ------------------------------------------------------------------ */
/* 时间与计划                                                          */
/* ------------------------------------------------------------------ */

function computeNextRun(frequency: ScheduleFrequency, now: Date): Date {
  if (frequency.mode === "every_hours") {
    const candidate = new Date(now.getTime() + Math.max(1, frequency.every) * 60 * 60 * 1000);
    candidate.setSeconds(0, 0);
    return candidate;
  }
  const step = Math.max(1, frequency.every);
  const candidate = new Date(now.getFullYear(), now.getMonth(), now.getDate(), frequency.hour, frequency.minute, 0, 0);
  if (candidate.getTime() <= now.getTime()) {
    candidate.setDate(candidate.getDate() + step);
  }
  return candidate;
}

function scheduleStatusFor(schedule: ScheduleSettings, now: Date): ScheduleStatus {
  if (!schedule.enabled) {
    return { enabled: false, registered: false, taskName: TASK_NAME, executablePath: null, nextRunAt: null, detail: null };
  }
  return {
    enabled: true,
    registered: true,
    taskName: TASK_NAME,
    executablePath: DEMO_EXE,
    nextRunAt: localNaive(computeNextRun(schedule.frequency, now)),
    detail: null,
  };
}

/* ------------------------------------------------------------------ */
/* 设置、来源                                                          */
/* ------------------------------------------------------------------ */

function demoDefaults(fresh: boolean): Settings {
  if (fresh) {
    return {
      version: 1,
      theme: "archive",
      sources: { tokenMonitor: true, pi: false, dsh: false, piDefault: false },
      backupDir: "",
      retention: { maxCount: DEFAULT_MAX_COUNT, maxTotalBytes: DEFAULT_MAX_TOTAL_BYTES },
      schedule: { enabled: false, frequency: { mode: "every_days", every: 1, hour: 9, minute: 0 } },
      webdav: { enabled: false, url: DEMO_WEBDAV_URL, username: "", remoteDir: DEMO_REMOTE_DIR, allowRawUpload: false },
      hideHostname: false,
    };
  }
  return {
    version: 1,
    theme: "archive",
    sources: { tokenMonitor: true, pi: false, dsh: false, piDefault: false },
    backupDir: DEMO_BACKUP_DIR,
    retention: { maxCount: DEFAULT_MAX_COUNT, maxTotalBytes: DEFAULT_MAX_TOTAL_BYTES },
    schedule: { enabled: true, frequency: { mode: "every_days", every: 1, hour: 9, minute: 0 } },
    webdav: { enabled: true, url: DEMO_WEBDAV_URL, username: "demo-user", remoteDir: DEMO_REMOTE_DIR, allowRawUpload: false },
    hideHostname: false,
  };
}

function buildSources(now: Date, selection: SourceSelection, includeExtraPi: boolean): SourceDescriptor[] {
  const minutesAgo = (minutes: number) => new Date(now.getTime() - minutes * 60_000).toISOString();
  const piRoot = includeExtraPi ? "D:\\PiData\\sessions" : "C:\\Users\\demo\\.pi\\agent\\sessions";
  const piPortable = includeExtraPi ? "$PI_CODING_AGENT_DIR\\sessions" : "%USERPROFILE%\\.pi\\agent\\sessions";

  const sources: SourceDescriptor[] = [
    {
      kind: "token_monitor",
      label: "Token Monitor",
      description: "Token Monitor 的用量统计数据库与每日历史汇总，只备份五个白名单文件。",
      available: true,
      resolvedPath: "C:\\Users\\demo\\AppData\\Roaming\\Token Monitor",
      portablePath: "%APPDATA%\\Token Monitor",
      fileCount: 5,
      totalBytes: 3_412_736,
      latestModified: minutesAgo(14),
      selected: selection.tokenMonitor,
      raw: false,
      isExtraPi: false,
      includedFiles: [
        "limits-history.sqlite",
        "collector-anchor.json",
        "daily-history-archive.json",
        "daily-history-calendars.json",
        "session-usage-archive.sqlite",
      ],
      note: null,
    },
    {
      kind: "pi",
      label: "Pi",
      description: "Pi 编码代理的会话记录。只纳入 sessions 子树内的 .jsonl 白名单文件，不包含凭据与设置。",
      available: true,
      resolvedPath: piRoot,
      portablePath: piPortable,
      fileCount: 14,
      totalBytes: 21_876_326,
      latestModified: minutesAgo(127),
      selected: selection.pi,
      raw: true,
      isExtraPi: false,
      includedFiles: ["projects/demo-app/session-01.jsonl", "projects/demo-app/session-02.jsonl"],
      note: null,
    },
    {
      kind: "dsh",
      label: "dsh",
      description: "DeepSeekRuntime 的会话记录。只读取 sessions 下的压缩或未压缩会话文件，不包含设置与缓存。",
      available: true,
      resolvedPath: "C:\\Users\\demo\\.dsh\\sessions",
      portablePath: "%USERPROFILE%\\.dsh\\sessions",
      fileCount: 6,
      totalBytes: 9_842_112,
      latestModified: minutesAgo(312),
      selected: selection.dsh,
      raw: true,
      isExtraPi: false,
      includedFiles: [],
      note: "含 2 个 .zstd 压缩会话，将按原始文件归档。",
    },
  ];

  if (includeExtraPi) {
    sources.push({
      kind: "pi_default",
      label: "Pi 默认目录",
      description: "环境变量把 Pi 指向了其他目录；这是同时检测到的默认 Pi 会话根，可作为附加来源加入备份。",
      available: true,
      resolvedPath: "C:\\Users\\demo\\.pi\\agent\\sessions",
      portablePath: "%USERPROFILE%\\.pi\\agent\\sessions",
      fileCount: 4,
      totalBytes: 5_120_480,
      latestModified: minutesAgo(1_460),
      selected: selection.piDefault,
      raw: true,
      isExtraPi: true,
      includedFiles: [],
      note: "仅当 PI_CODING_AGENT_DIR 指向其他位置且默认目录仍存在时出现。",
    });
  }

  return sources;
}

/* ------------------------------------------------------------------ */
/* 演示历史                                                            */
/* ------------------------------------------------------------------ */

function buildDemoHistory(now: Date, sources: SourceDescriptor[], settings: Settings): HistoryEntry[] {
  const sourceSummary = (kinds: SourceKind[]): SourceSummary[] =>
    kinds.map((kind) => {
      const descriptor = sources.find((source) => source.kind === kind);
      if (!descriptor) return { kind, label: kind, fileCount: 0, totalBytes: 0 };
      return { kind, label: descriptor.label, fileCount: descriptor.fileCount, totalBytes: descriptor.totalBytes };
    });

  const backupDir = settings.backupDir;
  const localId = `local:${backupDir}`;
  const webdavId = `webdav:${settings.webdav.url}#${settings.webdav.remoteDir}`;

  const localOutcome = (
    fileName: string | null,
    bytes: number | null,
    options: { status?: TargetStatus; deleted?: DeletedArchive[]; warnings?: string[]; error?: string | null } = {},
  ): TargetOutcome => ({
    id: localId,
    kind: "local",
    label: "本地备份目录",
    status: options.status ?? "success",
    location: fileName ? joinWindows(backupDir, fileName) : null,
    bytes: options.status === "skipped" || options.status === "failed" ? null : bytes,
    error: options.error ?? null,
    warnings: options.warnings ?? [],
    deleted: options.deleted ?? [],
  });

  const webdavOutcome = (
    fileName: string | null,
    bytes: number | null,
    options: { status?: TargetStatus; error?: string | null; deleted?: DeletedArchive[] } = {},
  ): TargetOutcome => ({
    id: webdavId,
    kind: "webdav",
    label: "WebDAV 云端",
    status: options.status ?? "success",
    location: fileName && options.status !== "failed" ? `${DEMO_REMOTE_BASE}/${fileName}` : null,
    bytes: options.status === "skipped" || options.status === "failed" ? null : bytes,
    error: options.error ?? null,
    warnings: [],
    deleted: options.deleted ?? [],
  });

  const build = (
    id: string,
    trigger: Trigger,
    status: HistoryStatus,
    finishedAt: Date,
    durationMs: number,
    kinds: SourceKind[],
    archive: { fileName: string | null; sizeBytes: number | null; verified: boolean | null },
    targets: TargetOutcome[],
    extra: { warnings?: string[]; error?: string | null; hashSeed?: string } = {},
  ): HistoryEntry => {
    const startedAt = new Date(finishedAt.getTime() - durationMs);
    return {
      id,
      startedAt: startedAt.toISOString(),
      finishedAt: finishedAt.toISOString(),
      trigger,
      status,
      snapshotId: archive.fileName ? demoUuid(extra.hashSeed ?? id) : null,
      fileName: archive.fileName,
      archivePath: archive.fileName ? joinWindows(backupDir, archive.fileName) : null,
      sizeBytes: archive.sizeBytes,
      sha256: archive.fileName ? demoHash(`sha:${extra.hashSeed ?? id}`) : null,
      verified: archive.verified,
      durationMs,
      sources: sourceSummary(kinds),
      targets,
      warnings: extra.warnings ?? [],
      error: extra.error ?? null,
    };
  };

  const entries: HistoryEntry[] = [];

  /* 1. 最近一次：手动成功，仅用量归档，本地 + WebDAV 都成功 */
  {
    const finished = new Date(now.getTime() - 38 * 60_000);
    const name = `ai-usage-backup-demo-pc-${fileStamp(finished)}.zip`;
    const size = 3_542_531;
    entries.push(
      build(
        "demo-run-01",
        "manual",
        "success",
        finished,
        2_380,
        ["token_monitor"],
        { fileName: name, sizeBytes: size, verified: true },
        [localOutcome(name, size), webdavOutcome(name, size)],
      ),
    );
  }

  /* 2. 昨天定时：本地成功、清理了一份旧档；含原始会话且未允许上传，WebDAV 被门禁拦截 → 部分成功 */
  {
    const finished = daysAgoAt(now, 1, 9, 0);
    const name = `ai-usage-backup-demo-pc-${fileStamp(finished)}.zip`;
    const size = 24_912_640;
    const oldName = `ai-usage-backup-demo-pc-${fileStamp(daysAgoAt(now, 3, 9, 0))}.zip`;
    entries.push(
      build(
        "demo-run-02",
        "scheduled",
        "partial_success",
        finished,
        5_420,
        ["token_monitor", "pi"],
        { fileName: name, sizeBytes: size, verified: true },
        [
          localOutcome(name, size, { deleted: [{ name: oldName, sizeBytes: 3_521_600 }] }),
          webdavOutcome(null, null, {
            status: "failed",
            error: "raw_upload_blocked：归档包含原始会话，而“允许原始上传”未开启，已跳过云端上传。",
          }),
        ],
        { warnings: ["WebDAV 未上传：快照包含原始会话，按隐私门禁仅保留在本地。"] },
      ),
    );
  }

  /* 3. 两天前定时：内容未变化，跳过且不新增归档 */
  {
    const finished = daysAgoAt(now, 2, 9, 0);
    const skipped = (id: string, kind: "local" | "webdav", label: string, location: string): TargetOutcome => ({
      id,
      kind,
      label,
      status: "skipped",
      location,
      bytes: null,
      error: null,
      warnings: [],
      deleted: [],
    });
    entries.push(
      build(
        "demo-run-03",
        "scheduled",
        "skipped",
        finished,
        380,
        ["token_monitor"],
        { fileName: null, sizeBytes: null, verified: null },
        [skipped(localId, "local", "本地备份目录", backupDir), skipped(webdavId, "webdav", "WebDAV 云端", DEMO_REMOTE_BASE)],
      ),
    );
  }

  /* 4. 四天前手动成功：本地清理了一份更旧的归档，WebDAV 也清理了一份 */
  {
    const finished = daysAgoAt(now, 4, 16, 42);
    const name = `ai-usage-backup-demo-pc-${fileStamp(finished)}.zip`;
    const size = 3_421_808;
    const oldName = `ai-usage-backup-demo-pc-${fileStamp(daysAgoAt(now, 8, 16, 40))}.zip`;
    entries.push(
      build(
        "demo-run-04",
        "manual",
        "success",
        finished,
        2_910,
        ["token_monitor"],
        { fileName: name, sizeBytes: size, verified: true },
        [
          localOutcome(name, size, { deleted: [{ name: oldName, sizeBytes: 3_305_984 }] }),
          webdavOutcome(name, size, { deleted: [{ name: oldName, sizeBytes: 3_305_984 }] }),
        ],
      ),
    );
  }

  /* 5. 六天前定时失败：归档自检失败，未发布 */
  {
    const finished = daysAgoAt(now, 6, 9, 0);
    entries.push(
      build(
        "demo-run-05",
        "scheduled",
        "failed",
        finished,
        12_400,
        ["token_monitor"],
        { fileName: null, sizeBytes: null, verified: false },
        [
          localOutcome(null, null, {
            status: "failed",
            error: "archive_verification_failed：临时归档未通过 SHA-256 自检，已删除。",
          }),
        ],
        { error: "archive_verification_failed：打包后的归档未通过自检，已删除临时文件，未发布到任何目标。" },
      ),
    );
  }

  /* 6. 九天前命令行成功 */
  {
    const finished = daysAgoAt(now, 9, 3, 15);
    const name = `ai-usage-backup-demo-pc-${fileStamp(finished)}.zip`;
    const size = 3_418_200;
    const oldName = `ai-usage-backup-demo-pc-${fileStamp(daysAgoAt(now, 12, 3, 15))}.zip`;
    entries.push(
      build(
        "demo-run-06",
        "cli",
        "success",
        finished,
        1_860,
        ["token_monitor"],
        { fileName: name, sizeBytes: size, verified: true },
        [
          localOutcome(name, size, { deleted: [{ name: oldName, sizeBytes: 3_412_000 }] }),
          webdavOutcome(name, size),
        ],
      ),
    );
  }

  return entries;
}

function summarize(history: HistoryEntry[], settings: Settings, schedule: ScheduleStatus): DashboardSummary {
  let archiveCount = 0;
  let archiveBytes = 0;
  for (const entry of history) {
    for (const target of entry.targets) {
      if (target.kind === "local" && target.status === "success" && target.bytes !== null) {
        archiveCount += 1;
        archiveBytes += target.bytes;
      }
    }
  }
  const lastSuccess = history.find((entry) => entry.status === "success") ?? null;
  return {
    lastRun: history[0] ?? null,
    lastSuccessAt: lastSuccess ? lastSuccess.finishedAt : null,
    nextScheduledAt: schedule.enabled ? schedule.nextRunAt : null,
    archiveCount,
    archiveBytes,
    backupDirConfigured: settings.backupDir.trim().length > 0,
    latestOverLimit: false,
  };
}

/* ------------------------------------------------------------------ */
/* 校验示例数据                                                        */
/* ------------------------------------------------------------------ */

function sampleReports(now: Date): Map<string, VerificationReport> {
  const reports = new Map<string, VerificationReport>();
  reports.set(SAMPLE_ZIP_FULL, {
    valid: true,
    snapshotId: "9b1f3c2a-7d4e-4a61-9f0b-2c8e5d1a7b30",
    createdAt: new Date(now.getTime() - 26 * 60 * 60_000).toISOString(),
    appVersion: APP_VERSION,
    fileCount: 22,
    totalBytes: 3_412_736 + 21_876_326 + 2_956_083,
    sources: [
      { kind: "token_monitor", label: "Token Monitor", fileCount: 5, totalBytes: 3_412_736 },
      { kind: "pi", label: "Pi", fileCount: 14, totalBytes: 21_876_326 },
      { kind: "dsh", label: "dsh", fileCount: 3, totalBytes: 2_956_083 },
    ],
    issues: [],
  });
  reports.set(SAMPLE_ZIP_USAGE, {
    valid: true,
    snapshotId: "4e6a8c10-2b5d-4c77-8a91-0f3d6b2e5c84",
    createdAt: new Date(now.getTime() - 6 * DAY_MS).toISOString(),
    appVersion: APP_VERSION,
    fileCount: 8,
    totalBytes: 3_412_736 + 2_956_083,
    sources: [
      { kind: "token_monitor", label: "Token Monitor", fileCount: 5, totalBytes: 3_412_736 },
      { kind: "dsh", label: "dsh", fileCount: 3, totalBytes: 2_956_083 },
    ],
    issues: [],
  });
  reports.set(SAMPLE_ZIP_CORRUPT, {
    valid: false,
    snapshotId: null,
    createdAt: null,
    appVersion: null,
    fileCount: 0,
    totalBytes: 0,
    sources: [],
    issues: [
      "checksums.sha256 与归档内容不一致：manifest.json 的实际哈希不匹配。",
      "ZIP 条目校验失败，归档可能已损坏或被修改；已停止后续检查。",
    ],
  });
  return reports;
}

/* ------------------------------------------------------------------ */
/* 日志                                                                */
/* ------------------------------------------------------------------ */

function buildLogLines(history: HistoryEntry[], limit: number): string[] {
  const lines: string[] = [];
  const recent = history.slice(0, 3).reverse();
  for (const entry of recent) {
    const started = new Date(entry.startedAt).getTime();
    const finished = new Date(entry.finishedAt).getTime();
    const stamp = (offset: number) => new Date(Math.min(started + offset, finished || started + offset)).toISOString();
    const sourceKinds = entry.sources.map((source) => source.kind).join(",") || "none";
    const fileCount = entry.sources.reduce((total, source) => total + source.fileCount, 0);
    const totalBytes = entry.sources.reduce((total, source) => total + source.totalBytes, 0);
    lines.push(`${stamp(0)} [INFO] backup_start run_id=${entry.id} trigger=${entry.trigger}`);
    lines.push(`${stamp(40)} [INFO] scan_done sources=${sourceKinds} files=${fileCount} bytes=${totalBytes}`);
    if (entry.status === "skipped") {
      lines.push(`${stamp(Math.max(60, entry.durationMs - 20))} [INFO] skip reason=fingerprint_unchanged targets=${entry.targets.length}`);
    } else {
      if (entry.fileName) {
        lines.push(
          `${stamp(120)} [INFO] archive_built file=${sanitizeLogValue(entry.fileName)} size_bytes=${entry.sizeBytes ?? 0} sha256=${entry.sha256 ?? ""}`,
        );
      }
      for (const target of entry.targets) {
        if (target.status === "success") {
          lines.push(
            `${stamp(Math.round(entry.durationMs * 0.6))} [INFO] target_success kind=${target.kind} bytes=${target.bytes ?? 0} location="${sanitizeLogValue(target.location ?? "")}"`,
          );
        } else if (target.status === "failed") {
          const code = (target.error ?? "unknown_error").split("：")[0] ?? "unknown_error";
          lines.push(
            `${stamp(Math.round(entry.durationMs * 0.6))} [WARN] target_failed kind=${target.kind} code=${sanitizeLogValue(code)} message="${sanitizeLogValue(target.error ?? "")}"`,
          );
        } else if (target.status === "skipped") {
          lines.push(`${stamp(Math.round(entry.durationMs * 0.5))} [INFO] target_skipped kind=${target.kind}`);
        }
        for (const deleted of target.deleted) {
          lines.push(
            `${stamp(Math.round(entry.durationMs * 0.8))} [INFO] retention_deleted kind=${target.kind} name=${sanitizeLogValue(deleted.name)} size_bytes=${deleted.sizeBytes}`,
          );
        }
      }
      lines.push(
        `${stamp(entry.durationMs)} [${entry.status === "failed" ? "ERROR" : "INFO"}] backup_finished status=${entry.status} duration_ms=${entry.durationMs}`,
      );
    }
  }
  return lines.slice(-limit);
}

/* ------------------------------------------------------------------ */
/* 工厂                                                                */
/* ------------------------------------------------------------------ */

export function createMockApi(options: MockOptions = {}): BackupApi {
  const clock = (): Date => (options.now ? new Date(options.now.getTime()) : new Date());
  const progressDelayMs = Math.max(0, options.progressDelayMs ?? 180);
  const testDelayMs = Math.max(0, options.testDelayMs ?? 420);
  const includeExtraPi = options.includeExtraPi === true;
  const now = clock();

  let settings: Settings = demoDefaults(options.fresh === true);
  let sources: SourceDescriptor[] = buildSources(now, settings.sources, includeExtraPi);
  let schedule: ScheduleStatus = scheduleStatusFor(settings.schedule, now);
  let webdavHasPassword = options.fresh !== true;
  let history: HistoryEntry[] = options.fresh ? [] : buildDemoHistory(now, sources, settings);
  let summary: DashboardSummary = options.fresh
    ? {
        lastRun: null,
        lastSuccessAt: null,
        nextScheduledAt: null,
        archiveCount: 0,
        archiveBytes: 0,
        backupDirConfigured: false,
        latestOverLimit: false,
      }
    : summarize(history, settings, schedule);
  let warnings: string[] = [];

  const zipReports = sampleReports(now);
  const sampleSequence = [SAMPLE_ZIP_FULL, SAMPLE_ZIP_USAGE, SAMPLE_ZIP_CORRUPT];
  let zipPickIndex = 0;
  let restorePickIndex = 0;
  let runSeq = 0;
  let running = false;

  const nonEmptyDirs = new Set<string>([normalizeDir(NON_EMPTY_DEMO_DIR)]);
  if (!options.fresh && settings.backupDir) nonEmptyDirs.add(normalizeDir(settings.backupDir));
  const filePaths = new Set<string>([normalizeDir(DEMO_FILE_PATH)]);
  const remoteDirs = new Set<string>();
  const progressSubscribers = new Set<(progress: BackupProgress) => void>();

  const emitProgress = (stage: BackupStage, runId: string, message: string, current: number | null = null, total: number | null = null): void => {
    const payload: BackupProgress = { runId, stage, message, current, total };
    for (const subscriber of [...progressSubscribers]) {
      try {
        subscriber(clone(payload));
      } catch {
        // 演示后端的订阅者异常不影响备份流程。
      }
    }
  };

  const remoteBase = (url: string, remoteDir: string): string => {
    const base = url.endsWith("/") ? url : `${url}/`;
    return `${base}${remoteDir}`;
  };

  const api: BackupApi = {
    kind: "mock",

    async bootstrap(): Promise<Bootstrap> {
      return clone({
        appVersion: APP_VERSION,
        dataDir: DEMO_DATA_DIR,
        logFile: DEMO_LOG_FILE,
        settings,
        sources,
        history,
        summary,
        schedule,
        webdavHasPassword,
        warnings,
      });
    },

    async detectSources(): Promise<SourceDescriptor[]> {
      sources = syncSourcesWithSettings(sources, settings);
      return clone(sources);
    },

    async saveSettings(request: SaveSettingsRequest): Promise<SaveSettingsResult> {
      const next = clone(request.settings);
      const nowDate = clock();

      // ---- 校验（与后端一致的硬约束） ----
      if (typeof next.backupDir !== "string" || typeof next.webdav !== "object" || next.webdav === null) {
        fail("invalid_settings", "设置格式无效，请刷新后重试。");
      }
      next.version = 1;
      if (!isThemeId(next.theme)) {
        fail("invalid_settings", "不支持的配色主题。请从设置中重新选择。");
      }
      const retention = next.retention;
      if (
        retention.maxCount !== null &&
        (!Number.isInteger(retention.maxCount) || retention.maxCount < 1 || retention.maxCount > 10000)
      ) {
        fail("invalid_settings", "保留份数必须是 1–10000 的整数，或关闭份数限制。");
      }
      if (retention.maxTotalBytes !== null && (!Number.isInteger(retention.maxTotalBytes) || retention.maxTotalBytes <= 0)) {
        fail("invalid_settings", "保留总大小必须是大于 0 的字节数，或关闭大小限制。");
      }
      const frequency = next.schedule.frequency;
      if (frequency.mode === "every_hours") {
        if (!Number.isInteger(frequency.every) || frequency.every < 1 || frequency.every > 23) {
          fail("invalid_settings", "按小时间隔运行时，间隔必须是 1–23 小时。");
        }
      } else if (frequency.mode === "every_days") {
        if (
          !Number.isInteger(frequency.every) ||
          frequency.every < 1 ||
          frequency.every > 365 ||
          !Number.isInteger(frequency.hour) ||
          frequency.hour < 0 ||
          frequency.hour > 23 ||
          !Number.isInteger(frequency.minute) ||
          frequency.minute < 0 ||
          frequency.minute > 59
        ) {
          fail("invalid_settings", "按天运行时，间隔须为 1–365 天，时间须为合法的时:分。");
        }
      } else {
        fail("invalid_settings", "不支持的定时频率。");
      }

      const wd = next.webdav;
      if (wd.enabled) {
        const url = wd.url.trim();
        if (!/^https:\/\//i.test(url)) {
          fail("invalid_settings", "WebDAV 地址必须以 https:// 开头。");
        }
        try {
          const parsed = new URL(url);
          if (parsed.username || parsed.password) {
            fail("invalid_settings", "WebDAV 地址中不能包含用户名或密码。");
          }
        } catch (error) {
          if (error instanceof MockAppError) throw error;
          fail("invalid_settings", "WebDAV 地址格式无效。");
        }
        if (!wd.username.trim()) fail("invalid_settings", "启用 WebDAV 时用户名不能为空。");
        const dir = wd.remoteDir.trim();
        if (
          !dir ||
          dir.startsWith("/") ||
          dir.endsWith("/") ||
          dir.includes("\\") ||
          /[\u0000-\u001f\u007f]/.test(dir) ||
          dir.split("/").some((segment) => segment === "" || segment === "." || segment === "..")
        ) {
          fail("invalid_settings", "远程目录必须是合法的相对路径：不能以 / 开头或结尾，不能包含空段、. 或 ..、反斜杠或控制字符。");
        }
      }

      // ---- 确认门禁（不修改任何状态即可拒绝） ----
      const previous = settings;
      const rawBefore = previous.sources.pi || previous.sources.dsh || previous.sources.piDefault;
      const rawAfter = next.sources.pi || next.sources.dsh || next.sources.piDefault;

      if (!rawBefore && rawAfter && !request.confirmRawLocal) {
        fail("confirmation_required", "启用原始会话备份前需要你的确认。", "raw_local");
      }
      if (!previous.webdav.enabled && next.webdav.enabled && !request.confirmWebdav) {
        fail("confirmation_required", "启用 WebDAV 上传前需要你的确认。", "webdav");
      }
      const rawUploadBefore = previous.webdav.enabled && previous.webdav.allowRawUpload && rawBefore;
      const rawUploadAfter = next.webdav.enabled && next.webdav.allowRawUpload && rawAfter;
      if (!rawUploadBefore && rawUploadAfter && !request.confirmRawWebdav) {
        fail("confirmation_required", "允许把原始会话上传到 WebDAV 前需要再次确认。", "raw_webdav");
      }

      // ---- 应用 ----
      settings = next;
      schedule = scheduleStatusFor(settings.schedule, nowDate);
      sources = syncSourcesWithSettings(sources, settings);
      summary = {
        ...summary,
        nextScheduledAt: schedule.enabled ? schedule.nextRunAt : null,
        backupDirConfigured: settings.backupDir.trim().length > 0,
      };
      warnings = [];
      return clone({ settings, schedule, warnings });
    },

    async setTheme(theme: ThemeId): Promise<Settings> {
      if (!isThemeId(theme)) {
        fail("invalid_settings", "不支持的配色主题。请从设置中重新选择。");
      }
      settings = { ...settings, theme };
      return clone(settings);
    },

    async runBackup(): Promise<HistoryEntry> {
      if (running) {
        fail("already_running", "已有备份任务正在进行，请等待本次完成后重试。");
      }
      const current = clone(settings);
      const selected = sources.filter((source) => selectionValue(current.sources, source.kind));
      if (selected.length === 0) {
        fail("no_sources_selected", "尚未选择任何备份来源，请先在设置中开启至少一个来源。");
      }
      const hasLocal = current.backupDir.trim().length > 0;
      if (!hasLocal && !current.webdav.enabled) {
        fail("invalid_settings", "尚未配置备份目标：请选择本地备份目录，或启用 WebDAV 上传。");
      }
      const availableSelected = selected.filter((source) => source.available && source.fileCount > 0);
      if (availableSelected.length === 0) {
        fail("no_files", "已选来源中没有可备份的文件。请检查来源目录是否存在且已产生白名单数据，或重新检测来源。");
      }

      running = true;
      runSeq += 1;
      const runId = `run-demo-${clock().getTime()}-${runSeq}`;
      const finished = clock();
      const durationMs = Math.max(1, progressDelayMs * 8 + 1_200 + runSeq);
      const started = new Date(finished.getTime() - durationMs);
      const sourcesSummary: SourceSummary[] = availableSelected.map((source) => ({
        kind: source.kind,
        label: source.label,
        fileCount: source.fileCount,
        totalBytes: source.totalBytes,
      }));
      const totalFiles = availableSelected.reduce((sum, source) => sum + source.fileCount, 0);
      const hasRaw = current.sources.pi || current.sources.dsh || current.sources.piDefault;

      try {
        emitProgress("scanning", runId, "正在扫描所选来源的白名单文件…");
        await wait(progressDelayMs);

        emitProgress("staging", runId, "正在暂存文件并计算校验值…", 0, totalFiles);
        const milestones = totalFiles > 0 ? [Math.ceil(totalFiles / 3), Math.ceil((totalFiles * 2) / 3), totalFiles] : [0];
        for (const milestone of milestones) {
          await wait(progressDelayMs);
          emitProgress("staging", runId, "正在暂存文件并计算校验值…", milestone, totalFiles);
        }

        emitProgress("packaging", runId, "正在写入 ZIP 归档、清单与校验文件…");
        await wait(progressDelayMs);

        emitProgress("verifying", runId, "正在校验新归档的完整性与 SHA-256…");
        await wait(progressDelayMs);

        // 与真实后端一致：先（在配置了本地目标时）发布本地归档并应用保留策略，再上传 WebDAV。
        if (hasLocal) {
          emitProgress("cleaning", runId, "正在写入本地归档并应用保留策略…");
          await wait(progressDelayMs);
        }

        const webdavRawBlocked = current.webdav.enabled && hasRaw && !current.webdav.allowRawUpload;
        if (current.webdav.enabled && !webdavRawBlocked) {
          emitProgress("uploading", runId, "正在上传归档到 WebDAV…");
          await wait(progressDelayMs);
        }

        // ---- 构造结果 ----
        const totalSourceBytes = sourcesSummary.reduce((sum, source) => sum + source.totalBytes, 0);
        const sizeBytes = Math.round(totalSourceBytes * 0.72) + 163_840 + availableSelected.length * 8_192;
        const archiveName = uniqueArchiveName(finished);
        const sha256 = demoHash(`new:${runId}:${sizeBytes}`);
        const snapshotId = demoUuid(`snapshot:${runId}:${finished.toISOString()}`);

        const targets: TargetOutcome[] = [];
        let overLimit = false;
        let nextCount = summary.archiveCount;
        let nextBytes = summary.archiveBytes;

        if (hasLocal) {
          const localWarnings: string[] = [];
          const deleted: DeletedArchive[] = [];
          const maxCount = current.retention.maxCount;
          const maxBytes = current.retention.maxTotalBytes;
          let count = summary.archiveCount + 1;
          let bytes = summary.archiveBytes + sizeBytes;
          let guard = 0;
          while (((maxCount !== null && count > maxCount) || (maxBytes !== null && bytes > maxBytes)) && count > 1 && guard < 100) {
            const removeSize = Math.max(1, Math.min(3_100_000 + guard * 37_000, bytes - sizeBytes));
            const oldDate = new Date(finished.getTime() - (40 + guard * 3) * DAY_MS);
            deleted.push({ name: `ai-usage-backup-demo-pc-${fileStamp(oldDate)}.zip`, sizeBytes: removeSize });
            count -= 1;
            bytes -= removeSize;
            guard += 1;
          }
          if (maxBytes !== null && bytes > maxBytes) {
            overLimit = true;
            localWarnings.push("最新一份归档仍超过总大小上限，按保留策略已保留最新一份；其余可删旧档已清理。");
          }
          nextCount = count;
          nextBytes = bytes;
          targets.push({
            id: `local:${current.backupDir.trim()}`,
            kind: "local",
            label: "本地备份目录",
            status: "success",
            location: joinWindows(current.backupDir.trim(), archiveName),
            bytes: sizeBytes,
            error: null,
            warnings: localWarnings,
            deleted,
          });
        }

        if (current.webdav.enabled) {
          const id = `webdav:${current.webdav.url}#${current.webdav.remoteDir}`;
          if (webdavRawBlocked) {
            targets.push({
              id,
              kind: "webdav",
              label: "WebDAV 云端",
              status: "failed",
              location: null,
              bytes: null,
              error: "raw_upload_blocked：归档包含原始会话，而“允许原始上传”未开启，未上传到云端。",
              warnings: [],
              deleted: [],
            });
          } else if (!webdavHasPassword) {
            targets.push({
              id,
              kind: "webdav",
              label: "WebDAV 云端",
              status: "failed",
              location: null,
              bytes: null,
              error: "webdav_password_missing：尚未保存 WebDAV 应用密码，已跳过云端上传；本地归档不受影响。",
              warnings: [],
              deleted: [],
            });
          } else {
            targets.push({
              id,
              kind: "webdav",
              label: "WebDAV 云端",
              status: "success",
              location: `${remoteBase(current.webdav.url, current.webdav.remoteDir)}/${archiveName}`,
              bytes: sizeBytes,
              error: null,
              warnings: [],
              deleted: [],
            });
          }
        }

        const successCount = targets.filter((target) => target.status === "success").length;
        const failedTarget = targets.find((target) => target.status === "failed");
        const overall: HistoryStatus =
          successCount === 0 ? "failed" : successCount < targets.length ? "partial_success" : "success";

        const archiveBuilt = successCount > 0 || hasLocal;
        const entry: HistoryEntry = {
          id: runId,
          startedAt: started.toISOString(),
          finishedAt: finished.toISOString(),
          trigger: "manual",
          status: overall,
          snapshotId: archiveBuilt ? snapshotId : null,
          fileName: archiveBuilt ? archiveName : null,
          archivePath: hasLocal ? joinWindows(current.backupDir.trim(), archiveName) : null,
          sizeBytes: archiveBuilt ? sizeBytes : null,
          sha256: archiveBuilt ? sha256 : null,
          verified: archiveBuilt ? true : null,
          durationMs,
          sources: sourcesSummary,
          targets,
          warnings: [],
          error: overall === "failed" ? failedTarget?.error ?? "备份失败：所有目标均未成功。" : null,
        };

        if (hasLocal) {
          summary.archiveCount = nextCount;
          summary.archiveBytes = nextBytes;
        }
        history = [entry, ...history].slice(0, 500);
        summary.lastRun = entry;
        if (overall === "success") {
          summary.lastSuccessAt = entry.finishedAt;
        }
        summary.latestOverLimit = overLimit;

        emitProgress(
          "done",
          runId,
          overall === "success"
            ? `备份完成：${archiveName}`
            : overall === "partial_success"
              ? "备份部分成功，请查看目标明细。"
              : "备份失败，请查看错误信息。",
        );
        return clone(entry);
      } finally {
        running = false;
      }
    },

    async pickFolder(title?: string): Promise<string | null> {
      if (title && title.includes("备份")) {
        return settings.backupDir.trim() || DEMO_BACKUP_DIR;
      }
      if (options.restorePickNonEmpty) {
        return NON_EMPTY_DEMO_DIR;
      }
      restorePickIndex += 1;
      return restorePickIndex === 1 ? RESTORE_EMPTY_BASE : `${RESTORE_EMPTY_BASE}-${restorePickIndex}`;
    },

    async pickZipFile(): Promise<string | null> {
      const path = sampleSequence[zipPickIndex % sampleSequence.length] ?? SAMPLE_ZIP_FULL;
      zipPickIndex += 1;
      return path;
    },

    async verifySnapshot(path: string): Promise<VerificationReport> {
      const known = zipReports.get(path);
      if (known) return clone(known);
      return {
        valid: false,
        snapshotId: null,
        createdAt: null,
        appVersion: null,
        fileCount: 0,
        totalBytes: 0,
        sources: [],
        issues: ["无法读取归档：文件不存在，或不是有效的 ZIP 归档（演示环境仅识别示例文件）。"],
      };
    },

    async extractSnapshot(request: ExtractRequest): Promise<ExtractReport> {
      const destination = request.destination.trim();
      if (!destination) {
        fail("invalid_settings", "尚未选择解压目标目录。");
      }
      const normalized = normalizeDir(destination);
      if (filePaths.has(normalized)) {
        fail("destination_not_directory", `目标路径不是文件夹：${destination}`);
      }
      if (nonEmptyDirs.has(normalized)) {
        fail("destination_not_empty", `目标目录不是空的：${destination}。为避免覆盖任何已有文件，解压已停止，请重新选择一个全新的空目录。`);
      }
      const report = zipReports.get(request.zipPath);
      if (!report || !report.valid) {
        const issue = report?.issues[0] ?? "无法读取归档。";
        fail("verification_failed", `解压前校验未通过：${issue}`);
      }
      nonEmptyDirs.add(normalized);
      return {
        destination,
        filesExtracted: report.fileCount + 3,
        bytesExtracted: report.totalBytes + 4_608,
        snapshotId: report.snapshotId ?? "",
      };
    },

    async readLogs(limit?: number): Promise<LogsView> {
      const maxLines = Math.min(500, Math.max(1, Math.floor(limit ?? 500)));
      const lines = buildLogLines(history, maxLines);
      const joined = lines.length > 0 ? `${lines.join("\n")}\n` : "";
      return { path: DEMO_LOG_FILE, totalBytes: utf8Length(joined), lines };
    },

    async saveWebdavPassword(password: string): Promise<void> {
      if (typeof password !== "string" || password.length === 0) {
        fail("invalid_settings", "应用密码不能为空。");
      }
      if (password.length > 4096) {
        fail("invalid_settings", "应用密码过长，请确认是否粘贴了正确的内容。");
      }
      // 演示后端只记录“已有密码”，不保留任何明文。
      webdavHasPassword = true;
    },

    async clearWebdavPassword(): Promise<boolean> {
      const hadPassword = webdavHasPassword;
      webdavHasPassword = false;
      return hadPassword;
    },

    async testWebdavConnection(request: WebDavTestRequest): Promise<WebDavTestReport> {
      await wait(testDelayMs);
      const elapsedMs = Math.max(1, testDelayMs + 180);
      const url = request.url.trim();
      const username = request.username.trim();
      const remoteDir = request.remoteDir.trim();
      if (!/^https:\/\//i.test(url)) {
        return { ok: false, message: "连接失败：WebDAV 地址必须以 https:// 开头。", remoteDirectoryCreated: false, elapsedMs };
      }
      try {
        const parsed = new URL(url);
        if (parsed.username || parsed.password) {
          return { ok: false, message: "连接失败：地址中不能包含用户名或密码。", remoteDirectoryCreated: false, elapsedMs };
        }
      } catch {
        return { ok: false, message: "连接失败：WebDAV 地址格式无效。", remoteDirectoryCreated: false, elapsedMs };
      }
      if (!username) {
        return { ok: false, message: "连接失败：请填写 WebDAV 用户名。", remoteDirectoryCreated: false, elapsedMs };
      }
      if (!remoteDir) {
        return { ok: false, message: "连接失败：请填写远程目录。", remoteDirectoryCreated: false, elapsedMs };
      }
      const providedPassword = typeof request.password === "string" && request.password.length > 0;
      if (!providedPassword && !webdavHasPassword) {
        return {
          ok: false,
          message: "连接失败：尚未保存应用密码。请先输入应用专用密码并保存，再测试连接。",
          remoteDirectoryCreated: false,
          elapsedMs,
        };
      }
      const key = `${url.replace(/\/+$/, "")}#${remoteDir}`;
      const created = !remoteDirs.has(key);
      remoteDirs.add(key);
      return {
        ok: true,
        message: created
          ? "连接成功：已创建远程目录，并完成测试文件的写入、回读校验与清理（演示）。"
          : "连接成功：远程目录可用，测试文件已完成写入、回读校验与清理（演示）。",
        remoteDirectoryCreated: created,
        elapsedMs,
      };
    },

    onBackupProgress(handler: (progress: BackupProgress) => void): () => void {
      progressSubscribers.add(handler);
      return () => {
        progressSubscribers.delete(handler);
      };
    },
  };

  /** 避免演示环境在同一秒内重复运行时生成重名归档。 */
  function uniqueArchiveName(finished: Date): string {
    const base = `ai-usage-backup-demo-pc-${fileStamp(finished)}`;
    const existing = new Set(history.map((entry) => entry.fileName).filter((name): name is string => Boolean(name)));
    let candidate = `${base}.zip`;
    let suffix = 2;
    while (existing.has(candidate) && suffix <= 99) {
      candidate = `${base}-${pad2(suffix)}.zip`;
      suffix += 1;
    }
    return candidate;
  }

  return api;
}

/* ------------------------------------------------------------------ */
/* 浏览器环境选项                                                      */
/* ------------------------------------------------------------------ */

function normalizeMockOptions(raw: unknown): MockOptions {
  if (raw === null || typeof raw !== "object") return {};
  const record = raw as Record<string, unknown>;
  const options: MockOptions = {};
  if (typeof record.includeExtraPi === "boolean") options.includeExtraPi = record.includeExtraPi;
  if (typeof record.fresh === "boolean") options.fresh = record.fresh;
  if (typeof record.restorePickNonEmpty === "boolean") options.restorePickNonEmpty = record.restorePickNonEmpty;
  if (typeof record.progressDelayMs === "number" && Number.isFinite(record.progressDelayMs)) {
    options.progressDelayMs = record.progressDelayMs;
  }
  if (typeof record.testDelayMs === "number" && Number.isFinite(record.testDelayMs)) {
    options.testDelayMs = record.testDelayMs;
  }
  return options;
}

/**
 * 供 `createApi()` 在非 Tauri 浏览器中调用。
 * 可用 window.__AI_USAGE_BACKUP_MOCK__（对象）或仅用于预览调试的查询参数：
 *   ?mockExtraPi=1   显示附加的 Pi 默认目录
 *   ?mockFresh=1     空档案（无历史、未配置目录）
 *   ?mockNonEmpty=1  恢复页选目录返回非空目录，用于演示 destination_not_empty
 */
export function createBrowserMockApi(): BackupApi {
  let options: MockOptions = {};
  if (typeof window !== "undefined") {
    options = normalizeMockOptions(window.__AI_USAGE_BACKUP_MOCK__);
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get("mockExtraPi") === "1") options.includeExtraPi = true;
      if (params.get("mockFresh") === "1") options.fresh = true;
      if (params.get("mockNonEmpty") === "1") options.restorePickNonEmpty = true;
    } catch {
      // 忽略异常查询串。
    }
  }
  return createMockApi(options);
}
