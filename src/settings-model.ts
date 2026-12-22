/**
 * 设置页的表单草稿模型：Settings ⇄ SettingsDraft、校验、就绪状态。
 * 全部为纯函数，不读写 DOM，也不包含密码。
 */
import { visibleSources } from "./format";
import type {
  Bootstrap,
  SaveSettingsResult,
  Settings,
  SourceDescriptor,
  SourceKind,
  SourceSelection,
} from "./types";

export const BYTES_PER_MB = 1024 * 1024;
export const BYTES_PER_GB = 1024 * 1024 * 1024;
export const DEFAULT_MAX_COUNT = 5;
export const DEFAULT_MAX_TOTAL_BYTES = 5 * BYTES_PER_GB;

export type SizeUnit = "MB" | "GB";

export interface SettingsDraft {
  sources: SourceSelection;
  backupDir: string;
  maxCountEnabled: boolean;
  maxCount: string;
  maxBytesEnabled: boolean;
  maxBytesAmount: string;
  maxBytesUnit: SizeUnit;
  scheduleEnabled: boolean;
  scheduleMode: "every_hours" | "every_days";
  everyHours: string;
  everyDays: string;
  hour: string;
  minute: string;
  webdavEnabled: boolean;
  webdavUrl: string;
  webdavUsername: string;
  remoteDir: string;
  allowRawUpload: boolean;
  hideHostname: boolean;
}

export type DraftField =
  | "maxCount"
  | "maxBytes"
  | "everyHours"
  | "everyDays"
  | "hour"
  | "minute"
  | "url"
  | "username"
  | "remoteDir";

export interface DraftValidation {
  ok: boolean;
  errors: Partial<Record<DraftField, string>>;
}

function formatAmount(bytes: number): { amount: string; unit: SizeUnit } {
  if (bytes >= BYTES_PER_GB) {
    const gb = bytes / BYTES_PER_GB;
    if (Number.isInteger(gb)) return { amount: String(gb), unit: "GB" };
    if (bytes % BYTES_PER_MB === 0) return { amount: String(bytes / BYTES_PER_MB), unit: "MB" };
    return { amount: trimNumber(gb), unit: "GB" };
  }
  if (bytes % BYTES_PER_MB === 0) {
    return { amount: String(bytes / BYTES_PER_MB), unit: "MB" };
  }
  return { amount: trimNumber(bytes / BYTES_PER_MB), unit: "MB" };
}

function trimNumber(value: number): string {
  return String(Number(value.toFixed(4)));
}

export function cloneDraft(draft: SettingsDraft): SettingsDraft {
  return {
    ...draft,
    sources: { ...draft.sources },
  };
}

export function draftsEqual(a: SettingsDraft, b: SettingsDraft): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** 把已保存的设置变为表单草稿。 */
export function draftFromSettings(settings: Settings): SettingsDraft {
  const retention = settings.retention;
  const hasMaxBytes = retention.maxTotalBytes !== null && retention.maxTotalBytes !== undefined;
  const bytes = hasMaxBytes ? formatAmount(retention.maxTotalBytes as number) : { amount: "5", unit: "GB" as SizeUnit };
  const freq = settings.schedule.frequency;
  return {
    sources: {
      tokenMonitor: Boolean(settings.sources.tokenMonitor),
      pi: Boolean(settings.sources.pi),
      dsh: Boolean(settings.sources.dsh),
      piDefault: Boolean(settings.sources.piDefault),
    },
    backupDir: settings.backupDir ?? "",
    maxCountEnabled: retention.maxCount !== null && retention.maxCount !== undefined,
    maxCount: retention.maxCount !== null && retention.maxCount !== undefined ? String(retention.maxCount) : String(DEFAULT_MAX_COUNT),
    maxBytesEnabled: hasMaxBytes,
    maxBytesAmount: bytes.amount,
    maxBytesUnit: bytes.unit,
    scheduleEnabled: Boolean(settings.schedule.enabled),
    scheduleMode: freq.mode === "every_hours" ? "every_hours" : "every_days",
    everyHours: freq.mode === "every_hours" ? String(freq.every) : "1",
    everyDays: freq.mode === "every_days" ? String(freq.every) : "1",
    hour: freq.mode === "every_days" ? String(freq.hour) : "9",
    minute: freq.mode === "every_days" ? String(freq.minute) : "0",
    webdavEnabled: Boolean(settings.webdav.enabled),
    webdavUrl: settings.webdav.url ?? "",
    webdavUsername: settings.webdav.username ?? "",
    remoteDir: settings.webdav.remoteDir ?? "",
    // 未启用 WebDAV 时“允许原始上传”没有意义，草稿中归一为关闭，避免开启 WebDAV 时静默继承。
    allowRawUpload: Boolean(settings.webdav.enabled && settings.webdav.allowRawUpload),
    hideHostname: Boolean(settings.hideHostname),
  };
}

function parseIntegerText(text: string): number | null {
  const trimmed = text.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isSafeInteger(value) ? value : null;
}

/** 解析大于 0 的金额（MB/GB，最多 4 位小数）为字节；非法返回 null。 */
export function parseAmountToBytes(amount: string, unit: SizeUnit): number | null {
  const trimmed = amount.trim();
  if (!/^\d+(\.\d{1,4})?$/.test(trimmed)) return null;
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value <= 0) return null;
  const bytes = Math.round(value * (unit === "GB" ? BYTES_PER_GB : BYTES_PER_MB));
  if (!Number.isSafeInteger(bytes) || bytes <= 0) return null;
  return bytes;
}

/** 校验表单草稿；禁用中的字段不参与校验。 */
export function validateDraft(draft: SettingsDraft): DraftValidation {
  const errors: Partial<Record<DraftField, string>> = {};

  if (draft.maxCountEnabled) {
    const count = parseIntegerText(draft.maxCount);
    if (count === null || count < 1 || count > 10000) {
      errors.maxCount = "请输入 1–10000 的整数（份）。";
    }
  }

  if (draft.maxBytesEnabled) {
    const amount = draft.maxBytesAmount.trim();
    if (!/^\d+(\.\d{1,4})?$/.test(amount)) {
      errors.maxBytes = "请输入大于 0 的数字，最多 4 位小数。";
    } else if (parseAmountToBytes(amount, draft.maxBytesUnit) === null) {
      errors.maxBytes = "大小上限必须大于 0，且不能超出可表示范围。";
    }
  }

  if (draft.scheduleEnabled) {
    if (draft.scheduleMode === "every_hours") {
      const every = parseIntegerText(draft.everyHours);
      if (every === null || every < 1 || every > 23) {
        errors.everyHours = "请输入 1–23 的整数（小时）。";
      }
    } else {
      const every = parseIntegerText(draft.everyDays);
      if (every === null || every < 1 || every > 365) {
        errors.everyDays = "请输入 1–365 的整数（天）。";
      }
      const hour = parseIntegerText(draft.hour);
      if (hour === null || hour < 0 || hour > 23) {
        errors.hour = "请输入 0–23 的整数（时）。";
      }
      const minute = parseIntegerText(draft.minute);
      if (minute === null || minute < 0 || minute > 59) {
        errors.minute = "请输入 0–59 的整数（分）。";
      }
    }
  }

  if (draft.webdavEnabled) {
    const url = draft.webdavUrl.trim();
    if (!url) {
      errors.url = "请输入 WebDAV 地址（https:// 开头）。";
    } else if (!/^https:\/\//i.test(url)) {
      errors.url = "WebDAV 地址必须以 https:// 开头。";
    } else {
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== "https:") {
          errors.url = "WebDAV 地址必须以 https:// 开头。";
        } else if (parsed.username || parsed.password) {
          errors.url = "地址中不能包含用户名或密码。";
        }
      } catch {
        errors.url = "请输入有效的 WebDAV 地址。";
      }
    }

    if (!draft.webdavUsername.trim()) {
      errors.username = "请输入 WebDAV 用户名。";
    }

    const remoteDir = draft.remoteDir.trim();
    if (!remoteDir) {
      errors.remoteDir = "请输入远程目录（例如 ai-usage-backup）。";
    } else if (remoteDir.startsWith("/") || remoteDir.endsWith("/")) {
      errors.remoteDir = "远程目录必须是相对路径，不能以 / 开头或结尾。";
    } else if (remoteDir.includes("\\")) {
      errors.remoteDir = "请使用 / 分隔目录，不要使用反斜杠。";
    } else if (/[\u0000-\u001f\u007f]/.test(remoteDir)) {
      errors.remoteDir = "远程目录不能包含控制字符。";
    } else if (remoteDir.split("/").some((segment) => segment === "" || segment === "." || segment === "..")) {
      errors.remoteDir = "目录中不能包含空段、. 或 ..。";
    }
  }

  return { ok: Object.keys(errors).length === 0, errors };
}

/** 草稿 → Settings。仅应在 validateDraft 通过后调用；非法字段回退到已保存值。 */
export function draftToSettings(draft: SettingsDraft, saved: Settings): Settings {
  const savedFreq = saved.schedule.frequency;
  const frequency =
    draft.scheduleMode === "every_hours"
      ? {
          mode: "every_hours" as const,
          every: parseIntegerText(draft.everyHours) ?? (savedFreq.mode === "every_hours" ? savedFreq.every : 1),
        }
      : {
          mode: "every_days" as const,
          every: parseIntegerText(draft.everyDays) ?? (savedFreq.mode === "every_days" ? savedFreq.every : 1),
          hour: parseIntegerText(draft.hour) ?? (savedFreq.mode === "every_days" ? savedFreq.hour : 9),
          minute: parseIntegerText(draft.minute) ?? (savedFreq.mode === "every_days" ? savedFreq.minute : 0),
        };

  const maxCount = draft.maxCountEnabled
    ? parseIntegerText(draft.maxCount) ?? saved.retention.maxCount ?? DEFAULT_MAX_COUNT
    : null;
  const maxTotalBytes = draft.maxBytesEnabled
    ? parseAmountToBytes(draft.maxBytesAmount, draft.maxBytesUnit) ??
      saved.retention.maxTotalBytes ??
      DEFAULT_MAX_TOTAL_BYTES
    : null;

  return {
    version: saved.version ?? 1,
    theme: saved.theme ?? "archive",
    sources: {
      tokenMonitor: draft.sources.tokenMonitor,
      pi: draft.sources.pi,
      dsh: draft.sources.dsh,
      piDefault: draft.sources.piDefault,
    },
    backupDir: draft.backupDir.trim(),
    retention: { maxCount, maxTotalBytes },
    schedule: { enabled: draft.scheduleEnabled, frequency },
    webdav: {
      enabled: draft.webdavEnabled,
      url: draft.webdavUrl.trim(),
      username: draft.webdavUsername.trim(),
      remoteDir: draft.remoteDir.trim(),
      allowRawUpload: draft.webdavEnabled ? draft.allowRawUpload : false,
    },
    hideHostname: draft.hideHostname,
  };
}

/** 修改单位（GB ⇄ MB）时尽量保持同一大小；无法解析时只换单位。 */
export function convertDraftSizeUnit(draft: SettingsDraft, nextUnit: SizeUnit): SettingsDraft {
  if (nextUnit === draft.maxBytesUnit) return draft;
  const bytes = parseAmountToBytes(draft.maxBytesAmount, draft.maxBytesUnit);
  let nextAmount = draft.maxBytesAmount;
  if (bytes !== null) {
    if (nextUnit === "MB") {
      nextAmount = trimNumber(bytes / BYTES_PER_MB);
    } else {
      const gb = bytes / BYTES_PER_GB;
      nextAmount = gb >= 0.0001 ? trimNumber(gb) : draft.maxBytesAmount;
    }
  }
  return { ...draft, maxBytesAmount: nextAmount, maxBytesUnit: nextUnit };
}

/* ------------------------------------------------------------------ */
/* 来源选择                                                            */
/* ------------------------------------------------------------------ */

export function selectionKeyForKind(kind: string): keyof SourceSelection | null {
  switch (kind) {
    case "token_monitor":
      return "tokenMonitor";
    case "pi":
      return "pi";
    case "dsh":
      return "dsh";
    case "pi_default":
      return "piDefault";
    default:
      return null;
  }
}

export function selectionValue(selection: SourceSelection, kind: string): boolean {
  const key = selectionKeyForKind(kind);
  return key ? Boolean(selection[key]) : false;
}

/** 返回带新选择状态的新 Settings（不修改入参）。 */
export function withSourceSelection(settings: Settings, kind: string, enabled: boolean): Settings {
  const key = selectionKeyForKind(kind);
  if (!key) return settings;
  return {
    ...settings,
    sources: { ...settings.sources, [key]: enabled },
  };
}

/** 是否选择了任一原始会话来源（pi / dsh / 附加默认 Pi 根）。 */
export function anyRawSelected(selection: SourceSelection): boolean {
  return selection.pi || selection.dsh || selection.piDefault;
}

/** 把描述符的 selected 与最新 settings 同步（保存设置后）。 */
export function syncSourcesWithSettings(
  sources: readonly SourceDescriptor[],
  settings: Settings,
): SourceDescriptor[] {
  return sources.map((source) => ({ ...source, selected: selectionValue(settings.sources, source.kind) }));
}

/** 保存设置成功后，把返回值合并进本地 Bootstrap 快照。 */
export function applySettingsResult(previous: Bootstrap, result: SaveSettingsResult): Bootstrap {
  const settings = result.settings;
  return {
    ...previous,
    settings,
    schedule: result.schedule,
    warnings: result.warnings,
    sources: syncSourcesWithSettings(previous.sources, settings),
    summary: {
      ...previous.summary,
      nextScheduledAt: result.schedule.enabled ? result.schedule.nextRunAt : null,
      backupDirConfigured: settings.backupDir.trim().length > 0,
    },
  };
}

/* ------------------------------------------------------------------ */
/* 备份就绪状态                                                        */
/* ------------------------------------------------------------------ */

export interface ReadinessBlocker {
  code: "no_target" | "no_sources" | "sources_unavailable" | "no_files";
  title: string;
  text: string;
  action: "settings-target" | "settings-sources" | "detect";
}

export interface Readiness {
  ready: boolean;
  blockers: ReadinessBlocker[];
}

/**
 * 概览页的开始备份门禁提示。真正的校验仍以后端为准；
 * 这里只阻止明显无法开始的运行，并给出可操作的引导。
 */
export function getReadiness(input: Pick<Bootstrap, "settings" | "sources">): Readiness {
  const { settings } = input;
  const blockers: ReadinessBlocker[] = [];

  const hasLocalTarget = settings.backupDir.trim().length > 0;
  const hasCloudTarget = settings.webdav.enabled;
  if (!hasLocalTarget && !hasCloudTarget) {
    blockers.push({
      code: "no_target",
      title: "还没有备份位置",
      text: "先选择一个本地备份目录，或启用 WebDAV 上传。",
      action: "settings-target",
    });
  }

  const selectedKinds = (["token_monitor", "pi", "dsh", "pi_default"] as const).filter((kind) =>
    selectionValue(settings.sources, kind),
  );
  const descriptors = input.sources.filter((source) => source.kind !== "pi_default" || source.isExtraPi || source.available || source.selected);
  const selectedDescriptors = descriptors.filter((source) => selectedKinds.includes(source.kind as SourceKind));

  if (selectedKinds.length === 0) {
    blockers.push({
      code: "no_sources",
      title: "还没有选择备份来源",
      text: "至少开启一个来源，才能收集需要归档的文件。",
      action: "settings-sources",
    });
  } else {
    const availableSelected = selectedDescriptors.filter((source) => source.available);
    if (availableSelected.length === 0) {
      blockers.push({
        code: "sources_unavailable",
        title: "已选来源当前都不可用",
        text: "没有找到已开启来源的目录。请检查本机是否安装并运行过它们，或重新检测来源。",
        action: "detect",
      });
    } else if (availableSelected.every((source) => source.fileCount <= 0)) {
      blockers.push({
        code: "no_files",
        title: "没有找到可备份的文件",
        text: "已选来源的目录存在，但没有白名单内的文件。产生一些用量或会话记录后，重新检测即可。",
        action: "detect",
      });
    }
  }

  return { ready: blockers.length === 0, blockers };
}

/** 概览页需要展示的来源（隐藏未检测到的 pi_default）。 */
export function displaySources(sources: readonly SourceDescriptor[]): SourceDescriptor[] {
  return visibleSources(sources);
}
