/**
 * 与 src-tauri/src/models.rs 对齐的 IPC DTO。
 * 所有跨 IPC 字段均为 camelCase；本文件不包含任何密码字段。
 */

export type SourceKind = "token_monitor" | "pi" | "dsh" | "pi_default";
export type ThemeId =
  | "archive"
  | "catppuccin-latte"
  | "catppuccin-frappe"
  | "catppuccin-macchiato"
  | "catppuccin-mocha";
export type Trigger = "manual" | "scheduled" | "cli";
export type HistoryStatus = "success" | "skipped" | "partial_success" | "failed";
export type TargetKind = "local" | "webdav";
export type TargetStatus = "success" | "partial_success" | "failed" | "skipped";

export type BackupStage =
  | "scanning"
  | "staging"
  | "packaging"
  | "verifying"
  | "uploading"
  | "cleaning"
  | "done"
  | "skipped";

/* ------------------------------------------------------------------ */
/* Settings                                                            */
/* ------------------------------------------------------------------ */

export interface SourceSelection {
  tokenMonitor: boolean;
  pi: boolean;
  dsh: boolean;
  piDefault: boolean;
}

export interface RetentionPolicy {
  /** null 表示不限保留份数。 */
  maxCount: number | null;
  /** null 表示不限归档总大小。 */
  maxTotalBytes: number | null;
}

export type ScheduleFrequency =
  | { mode: "every_hours"; every: number }
  | { mode: "every_days"; every: number; hour: number; minute: number };

export interface ScheduleSettings {
  enabled: boolean;
  frequency: ScheduleFrequency;
}

export interface WebDavSettings {
  enabled: boolean;
  url: string;
  username: string;
  remoteDir: string;
  allowRawUpload: boolean;
}

/** 持久化设置。绝不包含 WebDAV 密码。 */
export interface Settings {
  version: number;
  /** 外观主题；由「配色主题」对话框即时保存，不属于设置表单草稿。 */
  theme: ThemeId;
  sources: SourceSelection;
  backupDir: string;
  retention: RetentionPolicy;
  schedule: ScheduleSettings;
  webdav: WebDavSettings;
  hideHostname: boolean;
}

export type ConfirmationKey = "confirmRawLocal" | "confirmWebdav" | "confirmRawWebdav";
export type RequiresCode = "raw_local" | "webdav" | "raw_webdav";

export interface SaveSettingsRequest {
  settings: Settings;
  confirmRawLocal: boolean;
  confirmWebdav: boolean;
  confirmRawWebdav: boolean;
}

export interface SaveSettingsResult {
  settings: Settings;
  schedule: ScheduleStatus;
  warnings: string[];
}

/* ------------------------------------------------------------------ */
/* 来源                                                                */
/* ------------------------------------------------------------------ */

export interface SourceDescriptor {
  kind: SourceKind | string;
  label: string;
  description: string;
  available: boolean;
  resolvedPath: string;
  portablePath: string;
  fileCount: number;
  totalBytes: number;
  latestModified: string | null;
  selected: boolean;
  raw: boolean;
  isExtraPi: boolean;
  includedFiles: string[];
  note: string | null;
}

/* ------------------------------------------------------------------ */
/* 历史与目标                                                          */
/* ------------------------------------------------------------------ */

export interface SourceSummary {
  kind: string;
  label: string;
  fileCount: number;
  totalBytes: number;
}

export interface DeletedArchive {
  name: string;
  sizeBytes: number;
}

export interface TargetOutcome {
  id: string;
  kind: TargetKind;
  label: string;
  status: TargetStatus;
  location: string | null;
  bytes: number | null;
  error: string | null;
  warnings: string[];
  deleted: DeletedArchive[];
}

export interface HistoryEntry {
  id: string;
  startedAt: string;
  finishedAt: string;
  trigger: Trigger;
  status: HistoryStatus;
  snapshotId: string | null;
  fileName: string | null;
  archivePath: string | null;
  sizeBytes: number | null;
  sha256: string | null;
  verified: boolean | null;
  durationMs: number;
  sources: SourceSummary[];
  targets: TargetOutcome[];
  warnings: string[];
  error: string | null;
}

/* ------------------------------------------------------------------ */
/* 概览                                                                */
/* ------------------------------------------------------------------ */

export interface ScheduleStatus {
  enabled: boolean;
  registered: boolean;
  taskName: string;
  executablePath: string | null;
  nextRunAt: string | null;
  detail: string | null;
}

export interface DashboardSummary {
  lastRun: HistoryEntry | null;
  lastSuccessAt: string | null;
  nextScheduledAt: string | null;
  archiveCount: number;
  archiveBytes: number;
  backupDirConfigured: boolean;
  latestOverLimit: boolean;
}

export interface Bootstrap {
  appVersion: string;
  dataDir: string;
  logFile: string;
  settings: Settings;
  sources: SourceDescriptor[];
  history: HistoryEntry[];
  summary: DashboardSummary;
  schedule: ScheduleStatus;
  webdavHasPassword: boolean;
  warnings: string[];
}

/* ------------------------------------------------------------------ */
/* 校验、解压、日志、WebDAV                                            */
/* ------------------------------------------------------------------ */

export interface VerificationReport {
  valid: boolean;
  snapshotId: string | null;
  createdAt: string | null;
  appVersion: string | null;
  fileCount: number;
  totalBytes: number;
  sources: SourceSummary[];
  issues: string[];
}

export interface ExtractRequest {
  zipPath: string;
  destination: string;
}

export interface ExtractReport {
  destination: string;
  filesExtracted: number;
  bytesExtracted: number;
  snapshotId: string;
}

export interface LogsView {
  path: string;
  totalBytes: number;
  lines: string[];
}

export interface WebDavTestRequest {
  url: string;
  username: string;
  /** 仅在本次请求中使用，绝不持久化或记录。 */
  password?: string;
  remoteDir: string;
}

export interface WebDavTestReport {
  ok: boolean;
  message: string;
  remoteDirectoryCreated: boolean;
  elapsedMs: number;
}

export interface BackupProgress {
  runId: string;
  stage: BackupStage | string;
  message: string;
  current: number | null;
  total: number | null;
}

/* ------------------------------------------------------------------ */
/* 错误                                                                */
/* ------------------------------------------------------------------ */

/** 归一化后的错误：始终带有 code / message / requires（无则为 null）。 */
export interface AppError {
  code: string;
  message: string;
  requires: string | null;
}

/* ------------------------------------------------------------------ */
/* 前端应用状态                                                        */
/* ------------------------------------------------------------------ */

export type PageId = "overview" | "history" | "restore" | "settings" | "logs";
export type ToastKind = "success" | "error" | "warning" | "info";

export interface BackupState {
  running: boolean;
  progress: BackupProgress | null;
  /** 最近一次 startBackup 失败的原因；成功后清空。 */
  error: AppError | null;
}
