import type { ConfirmationSpec } from "./confirmations";
import { confirmationKeyFor, confirmationSpecFor } from "./confirmations";
import { normalizeError } from "./errors";
import type { AppError, SaveSettingsRequest, SaveSettingsResult } from "./types";

export type SaveOutcome =
  | { status: "saved"; result: SaveSettingsResult }
  | { status: "cancelled" }
  | { status: "error"; error: AppError };

export interface SaveFlowDeps {
  request: SaveSettingsRequest;
  save: (request: SaveSettingsRequest) => Promise<SaveSettingsResult>;
  /** 展示确认模态框；true = 用户确认，false = 取消。 */
  confirm: (spec: ConfirmationSpec) => Promise<boolean>;
}

const MAX_ATTEMPTS = 8;

/**
 * 保存设置并把后端的 confirmation_required 逐个转成中文确认模态框。
 *
 * - 初始确认位永远为 false（调用方不得预先置位）。
 * - 每次只把用户刚刚确认的那一位置为 true 后重试；若后端仍要求同一位则中止，避免循环。
 * - 任一确认框被取消或遇到其他错误时立即返回，不应用部分更改（后端保存是原子的）。
 */
export async function saveSettingsWithConfirmations({ request, save, confirm }: SaveFlowDeps): Promise<SaveOutcome> {
  const flags = {
    confirmRawLocal: request.confirmRawLocal,
    confirmWebdav: request.confirmWebdav,
    confirmRawWebdav: request.confirmRawWebdav,
  };

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    let result: SaveSettingsResult;
    try {
      result = await save({ ...request, ...flags });
      return { status: "saved", result };
    } catch (raw) {
      const error = normalizeError(raw);
      if (error.code !== "confirmation_required") {
        return { status: "error", error };
      }

      const flag = confirmationKeyFor(error.requires);
      const spec = confirmationSpecFor(error.requires);
      if (!flag || !spec) {
        // 不认识的确认要求绝不自动放行。
        return { status: "error", error };
      }
      if (flags[flag]) {
        return {
          status: "error",
          error: {
            code: error.code,
            message: error.message || "已完成确认，但保存仍被拒绝，请稍后重试。",
            requires: error.requires,
          },
        };
      }

      let accepted = false;
      try {
        accepted = await confirm(spec);
      } catch (confirmError) {
        return { status: "error", error: normalizeError(confirmError) };
      }
      if (!accepted) {
        return { status: "cancelled" };
      }
      flags[flag] = true;
    }
  }

  return {
    status: "error",
    error: {
      code: "confirmation_required",
      message: "确认步骤超出预期，保存已中止。请重新检查设置后再试。",
      requires: null,
    },
  };
}
