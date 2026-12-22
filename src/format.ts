/**
 * 纯展示函数：所有动态字符串在拼入 HTML 前必须经过 escapeHtml（或 textContent）。
 * 这里不读取 DOM，也不依赖浏览器环境，便于单测。
 */
import type {
  BackupStage,
  RetentionPolicy,
  ScheduleFrequency,
  SourceDescriptor,
  SourceSummary,
} from "./types";

export type Tone = "ok" | "warn" | "danger" | "neutral" | "muted";

export interface StatusVisual {
  label: string;
  tone: Tone;
  icon: string;
}

/* ------------------------------------------------------------------ */
/* 转义                                                                */
/* ------------------------------------------------------------------ */

const HTML_ESCAPE: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** 可用于元素内容与双引号/单引号属性值的转义。 */
export function escapeHtml(value: unknown): string {
  if (value === null || value === undefined) return "";
  return String(value).replace(/[&<>"']/g, (char) => HTML_ESCAPE[char] ?? char);
}

/* ------------------------------------------------------------------ */
/* 字节、耗时                                                          */
/* ------------------------------------------------------------------ */

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB", "PB"] as const;

/** 以 1024 为进制的人类可读大小；null / 非法值显示为 "—"。 */
export function formatBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
    return "—";
  }
  if (bytes < 1024) {
    return `${Math.round(bytes)} B`;
  }
  let value = bytes;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  const decimals = value >= 100 ? 0 : value >= 10 ? 1 : 2;
  let text = value.toFixed(decimals);
  if (text.includes(".")) {
    text = text.replace(/\.?0+$/, "");
  }
  // 四舍五入后可能恰好到 1024（例如 1023.97 KB），进位到下一单位。
  if (Number(text) >= 1024 && unitIndex < BYTE_UNITS.length - 1) {
    unitIndex += 1;
    text = (Number(text) / 1024).toFixed(2).replace(/\.?0+$/, "");
  }
  return `${text} ${BYTE_UNITS[unitIndex]}`;
}

/** 毫秒 → 中文可读耗时。 */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) {
    return "—";
  }
  if (ms < 1000) {
    return `${Math.round(ms)} 毫秒`;
  }
  if (ms < 60_000) {
    return `${(ms / 1000).toFixed(1).replace(/\.0$/, "")} 秒`;
  }
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.floor((ms % 60_000) / 1000);
  return `${minutes} 分 ${String(seconds).padStart(2, "0")} 秒`;
}

/* ------------------------------------------------------------------ */
/* 日期时间（本机时区）                                                */
/* ------------------------------------------------------------------ */

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/**
 * 接受 RFC3339（Z 或带偏移）以及后端计划任务使用的本地朴素时间
 * `YYYY-MM-DDTHH:mm:ss`。无时区后缀的字符串按本机时间解析。
 */
export function parseDateValue(value: string | null | undefined): Date | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;

  const naive =
    /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,3}))?)?$/.exec(text);
  if (naive) {
    const year = Number(naive[1]);
    const month = Number(naive[2]);
    const day = Number(naive[3]);
    const hour = Number(naive[4]);
    const minute = Number(naive[5]);
    const second = Number(naive[6] ?? "0");
    const millis = Number((naive[7] ?? "0").padEnd(3, "0"));
    const date = new Date(year, month - 1, day, hour, minute, second, millis);
    if (
      Number.isNaN(date.getTime()) ||
      date.getFullYear() !== year ||
      date.getMonth() !== month - 1 ||
      date.getDate() !== day ||
      hour > 23 ||
      minute > 59 ||
      second > 59
    ) {
      return null;
    }
    return date;
  }

  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (dateOnly) {
    const year = Number(dateOnly[1]);
    const month = Number(dateOnly[2]);
    const day = Number(dateOnly[3]);
    const date = new Date(year, month - 1, day);
    if (
      Number.isNaN(date.getTime()) ||
      date.getFullYear() !== year ||
      date.getMonth() !== month - 1 ||
      date.getDate() !== day
    ) {
      return null;
    }
    return date;
  }

  const parsed = new Date(text);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

/** `YYYY-MM-DD HH:mm`；withSeconds 时附加 `:ss`。 */
export function formatDateTime(value: string | null | undefined, withSeconds = false): string {
  const date = parseDateValue(value);
  if (!date) return "—";
  const base = `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(
    date.getHours(),
  )}:${pad2(date.getMinutes())}`;
  return withSeconds ? `${base}:${pad2(date.getSeconds())}` : base;
}

/** `YYYY-MM-DD`。 */
export function formatDate(value: string | null | undefined): string {
  const date = parseDateValue(value);
  if (!date) return "—";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

/** `HH:mm`，可选秒。 */
export function formatTime(value: string | null | undefined, withSeconds = false): string {
  const date = parseDateValue(value);
  if (!date) return "—";
  const base = `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
  return withSeconds ? `${base}:${pad2(date.getSeconds())}` : base;
}

/** 卡片用的紧凑时间 `MM-DD HH:mm`。 */
export function formatCompactDateTime(value: string | null | undefined): string {
  const date = parseDateValue(value);
  if (!date) return "—";
  return `${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(
    date.getMinutes(),
  )}`;
}

/* ------------------------------------------------------------------ */
/* 标签与状态                                                          */
/* ------------------------------------------------------------------ */

const HISTORY_VISUALS: Record<string, StatusVisual> = {
  success: { label: "成功", tone: "ok", icon: "check-circle" },
  skipped: { label: "已跳过", tone: "neutral", icon: "skip" },
  partial_success: { label: "部分成功", tone: "warn", icon: "alert-circle" },
  failed: { label: "失败", tone: "danger", icon: "x-circle" },
};

const TARGET_VISUALS: Record<string, StatusVisual> = {
  success: { label: "成功", tone: "ok", icon: "check-circle" },
  skipped: { label: "已跳过", tone: "neutral", icon: "skip" },
  partial_success: { label: "部分成功", tone: "warn", icon: "alert-circle" },
  failed: { label: "失败", tone: "danger", icon: "x-circle" },
};

const TRIGGER_LABELS: Record<string, string> = {
  manual: "手动",
  scheduled: "定时计划",
  cli: "命令行",
};

const SOURCE_LABELS: Record<string, string> = {
  token_monitor: "Token Monitor",
  pi: "Pi",
  dsh: "dsh",
  pi_default: "Pi 附加默认目录",
};

export function historyStatusVisual(status: string): StatusVisual {
  return HISTORY_VISUALS[status] ?? { label: "未知状态", tone: "neutral", icon: "help-circle" };
}

export function targetStatusVisual(status: string): StatusVisual {
  return TARGET_VISUALS[status] ?? { label: "未知状态", tone: "neutral", icon: "help-circle" };
}

export function triggerLabel(trigger: string): string {
  return TRIGGER_LABELS[trigger] ?? "未知方式";
}

export function sourceKindLabel(kind: string): string {
  return SOURCE_LABELS[kind] ?? kind;
}

/** 来源卡片里的一句来源性质说明（是否为原始会话 / 是否附加根）。 */
export function sourceKindHint(kind: string, descriptor?: Pick<SourceDescriptor, "raw" | "isExtraPi">): string {
  if (kind === "token_monitor") return "用量归档 · 白名单";
  if (kind === "pi_default") return "附加来源 · 原始会话";
  if (kind === "pi" || kind === "dsh") {
    return descriptor?.raw === false ? "会话记录" : "原始会话 · 高敏感";
  }
  return descriptor?.raw ? "原始会话 · 高敏感" : "本地来源";
}

export function targetKindLabel(kind: string): string {
  if (kind === "local") return "本地目录";
  if (kind === "webdav") return "WebDAV 云端";
  return kind;
}

/** `pi_default` 仅在检测到时显示（可用、被选中或由后端标记为附加根）。 */
export function visibleSources(sources: readonly SourceDescriptor[]): SourceDescriptor[] {
  return sources.filter(
    (source) => source.kind !== "pi_default" || source.available || source.selected || source.isExtraPi,
  );
}

/* ------------------------------------------------------------------ */
/* 摘要                                                                */
/* ------------------------------------------------------------------ */

/** 定时频率摘要：`每天 09:00` / `每 2 天 09:30` / `每 4 小时`。 */
export function formatScheduleSummary(frequency: ScheduleFrequency | null | undefined): string {
  if (!frequency) return "未设置频率";
  if (frequency.mode === "every_hours") {
    return `每 ${frequency.every} 小时`;
  }
  if (frequency.mode === "every_days") {
    const times = `${pad2(frequency.hour)}:${pad2(frequency.minute)}`;
    return frequency.every === 1 ? `每天 ${times}` : `每 ${frequency.every} 天 ${times}`;
  }
  return "未设置频率";
}

/** 保留策略摘要：`最多 5 份 · 不超过 5 GB`；两者都不限制时明确说明不自动清理。 */
export function formatRetentionSummary(retention: RetentionPolicy): string {
  const parts: string[] = [];
  if (retention.maxCount !== null && retention.maxCount !== undefined) {
    parts.push(`最多 ${retention.maxCount} 份`);
  }
  if (retention.maxTotalBytes !== null && retention.maxTotalBytes !== undefined) {
    parts.push(`不超过 ${formatBytes(retention.maxTotalBytes)}`);
  }
  return parts.length > 0 ? parts.join(" · ") : "不自动清理旧归档";
}

/** 来源计数摘要：`Token Monitor（5 个文件，3.4 MB）、Pi（…）`。 */
export function formatSourceBreakdown(
  sources: ReadonlyArray<Pick<SourceSummary, "kind" | "fileCount" | "totalBytes"> & { label?: string }>,
): string {
  if (sources.length === 0) return "—";
  return sources
    .map((source) => {
      const label = source.label?.trim() || sourceKindLabel(source.kind);
      return `${label}（${source.fileCount} 个文件，${formatBytes(source.totalBytes)}）`;
    })
    .join("、");
}

/** 历史记录一句话内容摘要，供列表标题下展示。 */
export function formatHistoryHeadline(entry: {
  trigger: string;
  status: string;
  sources: ReadonlyArray<{ kind: string; label?: string }>;
}): string {
  const names = entry.sources.map((source) => source.label?.trim() || sourceKindLabel(source.kind));
  const scope = names.length > 0 ? names.join("、") : "未包含任何来源";
  if (entry.status === "skipped") {
    return `${triggerLabel(entry.trigger)}检查 · ${scope} · 内容未变化`;
  }
  return `${triggerLabel(entry.trigger)} · ${scope}`;
}

/* ------------------------------------------------------------------ */
/* 备份阶段                                                            */
/* ------------------------------------------------------------------ */

export interface StageVisual {
  stage: BackupStage;
  label: string;
  icon: string;
  /** 仅当对应目标已配置时才会出现（本地目录 / WebDAV）。 */
  requires?: "local" | "webdav";
}

/**
 * 与真实编排顺序一致：先在本地发布归档并应用保留策略（cleaning），
 * 再上传 WebDAV（uploading）并清理远程旧归档。
 */
export const BACKUP_STAGES: readonly StageVisual[] = [
  { stage: "scanning", label: "扫描来源", icon: "search" },
  { stage: "staging", label: "暂存文件", icon: "layers" },
  { stage: "packaging", label: "打包归档", icon: "archive" },
  { stage: "verifying", label: "校验归档", icon: "shield-check" },
  { stage: "cleaning", label: "写入本地归档", icon: "hard-drive", requires: "local" },
  { stage: "uploading", label: "上传云端", icon: "cloud-up", requires: "webdav" },
];

export function backupStageVisual(stage: string): { label: string; icon: string } {
  if (stage === "done") return { label: "完成", icon: "check-circle" };
  if (stage === "skipped") return { label: "已跳过", icon: "skip" };
  const found = BACKUP_STAGES.find((item) => item.stage === stage);
  return found ? { label: found.label, icon: found.icon } : { label: "处理中", icon: "loader" };
}
