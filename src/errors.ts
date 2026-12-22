import type { AppError } from "./types";

const FALLBACK_MESSAGE = "操作未能完成，请稍后重试。";

/**
 * 把 Tauri invoke 的 rejection（可能是 AppError 对象、Error、JSON 字符串或未知值）
 * 统一归一化为 { code, message, requires }。绝不吞掉后端给出的可操作消息。
 */
export function normalizeError(raw: unknown): AppError {
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed.startsWith("{")) {
      try {
        return normalizeError(JSON.parse(trimmed) as unknown);
      } catch {
        // 不是合法 JSON，按纯文本处理。
      }
    }
    return {
      code: "internal_error",
      message: trimmed || FALLBACK_MESSAGE,
      requires: null,
    };
  }

  if (raw instanceof Error) {
    const record = raw as unknown as Record<string, unknown>;
    const code = asNonEmptyString(record.code) ?? "internal_error";
    const requires = asNonEmptyString(record.requires);
    return {
      code,
      message: raw.message || FALLBACK_MESSAGE,
      requires,
    };
  }

  if (raw !== null && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    const code = asNonEmptyString(record.code) ?? "internal_error";
    const message = asNonEmptyString(record.message) ?? FALLBACK_MESSAGE;
    const requires = asNonEmptyString(record.requires);
    return { code, message, requires };
  }

  return { code: "internal_error", message: FALLBACK_MESSAGE, requires: null };
}

/** 面板内错误标题用的简短中文说明；未知 code 回退为通用标题。 */
export function errorTitle(code: string): string {
  switch (code) {
    case "invalid_settings":
      return "设置无效";
    case "confirmation_required":
      return "需要确认";
    case "no_sources_selected":
      return "尚未选择来源";
    case "no_files":
      return "没有可备份的文件";
    case "backup_dir_missing":
      return "尚未选择备份目录";
    case "backup_dir_inside_source":
      return "备份目录位置不安全";
    case "already_running":
      return "已有备份正在进行";
    case "destination_not_empty":
      return "目标目录不是空的";
    case "destination_not_directory":
      return "目标路径不是文件夹";
    case "verification_failed":
      return "归档校验未通过";
    case "archive_verification_failed":
      return "归档自检失败";
    case "io_error":
      return "读写失败";
    case "sqlite_error":
      return "数据库读取失败";
    case "zip_error":
      return "ZIP 处理失败";
    case "schedule_failed":
      return "计划任务设置失败";
    case "unsupported_platform":
      return "当前平台不支持";
    case "webdav_password_missing":
      return "缺少 WebDAV 密码";
    case "webdav_auth_failed":
      return "WebDAV 认证失败";
    case "webdav_error":
      return "WebDAV 操作失败";
    case "raw_upload_blocked":
      return "原始记录已禁止上传";
    default:
      return "操作未完成";
  }
}

function asNonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}
