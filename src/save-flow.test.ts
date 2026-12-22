import { describe, expect, it, vi } from "vitest";

import { CONFIRMATION_SPECS, confirmationKeyFor, confirmationSpecFor, type ConfirmationSpec } from "./confirmations";
import { normalizeError } from "./errors";
import { saveSettingsWithConfirmations } from "./save-flow";
import type { SaveSettingsRequest, SaveSettingsResult, Settings } from "./types";

const settings: Settings = {
  version: 1,
  theme: "archive",
  sources: { tokenMonitor: true, pi: true, dsh: false, piDefault: false },
  backupDir: "D:\\Backups\\demo",
  retention: { maxCount: 5, maxTotalBytes: 5 * 1024 ** 3 },
  schedule: { enabled: false, frequency: { mode: "every_days", every: 1, hour: 9, minute: 0 } },
  webdav: { enabled: true, url: "https://dav.jianguoyun.com/dav/", username: "demo-user", remoteDir: "ai-usage-backup", allowRawUpload: true },
  hideHostname: false,
};

const request: SaveSettingsRequest = {
  settings,
  confirmRawLocal: false,
  confirmWebdav: false,
  confirmRawWebdav: false,
};

const savedResult: SaveSettingsResult = {
  settings,
  schedule: { enabled: false, registered: false, taskName: "AI Usage Backup", executablePath: null, nextRunAt: null, detail: null },
  warnings: [],
};

function rejection(code: string, message: string, requires?: string): Promise<never> {
  return Promise.reject({ code, message, ...(requires ? { requires } : {}) });
}

describe("normalizeError", () => {
  it("保留后端 AppError 的 code / message / requires", () => {
    expect(normalizeError({ code: "confirmation_required", message: "需要确认", requires: "raw_webdav" })).toEqual({
      code: "confirmation_required",
      message: "需要确认",
      requires: "raw_webdav",
    });
    expect(normalizeError({ code: "io_error", message: "磁盘已满" })).toEqual({
      code: "io_error",
      message: "磁盘已满",
      requires: null,
    });
  });

  it("处理 Error、JSON 字符串、纯文本与未知值", () => {
    expect(normalizeError(new Error("连接被重置"))).toEqual({ code: "internal_error", message: "连接被重置", requires: null });
    expect(normalizeError('{"code":"no_files","message":"没有可备份的文件"}')).toEqual({
      code: "no_files",
      message: "没有可备份的文件",
      requires: null,
    });
    expect(normalizeError("  permission denied  ")).toEqual({
      code: "internal_error",
      message: "permission denied",
      requires: null,
    });
    expect(normalizeError(null)).toEqual({ code: "internal_error", message: "操作未能完成，请稍后重试。", requires: null });
    expect(normalizeError({ code: 7, message: "" })).toEqual({
      code: "internal_error",
      message: "操作未能完成，请稍后重试。",
      requires: null,
    });
    expect(normalizeError({ code: "already_running", message: "   " }).message).toBe("操作未能完成，请稍后重试。");
  });

  it("带 code 的 Error 子类同样被保留", () => {
    class BackendError extends Error {
      code = "backup_dir_missing";
      requires: string | null = null;
    }
    expect(normalizeError(new BackendError("请选择备份目录"))).toEqual({
      code: "backup_dir_missing",
      message: "请选择备份目录",
      requires: null,
    });
  });
});

describe("确认需求映射", () => {
  it("三种 requires 映射到正确的确认位与中文说明", () => {
    expect(confirmationKeyFor("raw_local")).toBe("confirmRawLocal");
    expect(confirmationKeyFor("webdav")).toBe("confirmWebdav");
    expect(confirmationKeyFor("raw_webdav")).toBe("confirmRawWebdav");
    expect(confirmationSpecFor("raw_local")?.tone).toBe("warning");
    expect(confirmationSpecFor("raw_local")?.title).toContain("原始会话");
    expect(confirmationSpecFor("raw_local")?.flag).toBe("confirmRawLocal");
    expect(confirmationSpecFor("webdav")?.flag).toBe("confirmWebdav");
    expect(confirmationSpecFor("webdav")?.title).toContain("WebDAV");
    expect(confirmationSpecFor("raw_webdav")?.flag).toBe("confirmRawWebdav");
    expect(confirmationSpecFor("raw_webdav")?.tone).toBe("danger");
  });

  it("raw_webdav 说明必须明确指出未加密、云端可读", () => {
    const spec = CONFIRMATION_SPECS.raw_webdav;
    const text = [spec.title, ...spec.paragraphs, ...(spec.bullets ?? []), spec.callout?.title ?? "", spec.callout?.text ?? "", spec.confirmLabel].join("\n");
    expect(text).toContain("未加密");
    expect(text).toContain("云端可读");
    expect(text).toContain("明文 ZIP");
    expect(spec.callout?.tone).toBe("danger");
  });

  it("未知 requires 不会映射，也不会自动放行", () => {
    expect(confirmationKeyFor("mystery")).toBeNull();
    expect(confirmationSpecFor("mystery")).toBeNull();
    expect(confirmationKeyFor(null)).toBeNull();
    expect(confirmationKeyFor(undefined)).toBeNull();
  });
});

describe("saveSettingsWithConfirmations", () => {
  it("无需确认时直接保存，三个确认位保持 false", async () => {
    const calls: SaveSettingsRequest[] = [];
    const save = vi.fn(async (next: SaveSettingsRequest) => {
      calls.push(next);
      return savedResult;
    });
    const confirm = vi.fn(async (_spec: ConfirmationSpec) => true);

    const outcome = await saveSettingsWithConfirmations({ request, save, confirm });
    expect(outcome).toEqual({ status: "saved", result: savedResult });
    expect(confirm).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ confirmRawLocal: false, confirmWebdav: false, confirmRawWebdav: false });
  });

  it("raw_local：展示对应确认框，确认后仅携带 confirmRawLocal 重试", async () => {
    const calls: SaveSettingsRequest[] = [];
    const save = vi.fn(async (next: SaveSettingsRequest) => {
      calls.push(next);
      if (calls.length === 1) return rejection("confirmation_required", "启用原始会话前需要确认。", "raw_local");
      return savedResult;
    });
    const confirm = vi.fn(async (_spec: ConfirmationSpec) => true);

    const outcome = await saveSettingsWithConfirmations({ request, save, confirm });
    expect(outcome.status).toBe("saved");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(confirm.mock.calls[0]?.[0]).toMatchObject({ requires: "raw_local", flag: "confirmRawLocal", tone: "warning" });
    expect(calls).toHaveLength(2);
    expect(calls[0]).toMatchObject({ confirmRawLocal: false, confirmWebdav: false, confirmRawWebdav: false });
    expect(calls[1]).toMatchObject({ confirmRawLocal: true, confirmWebdav: false, confirmRawWebdav: false });
  });

  it("依次处理后端的多个确认要求：raw_local → webdav → raw_webdav", async () => {
    const calls: SaveSettingsRequest[] = [];
    const save = vi.fn(async (next: SaveSettingsRequest) => {
      calls.push(next);
      if (!next.confirmRawLocal) return rejection("confirmation_required", "需确认原始记录", "raw_local");
      if (!next.confirmWebdav) return rejection("confirmation_required", "需确认 WebDAV", "webdav");
      if (!next.confirmRawWebdav) return rejection("confirmation_required", "需确认原始上传", "raw_webdav");
      return savedResult;
    });
    const asked: string[] = [];
    const confirm = vi.fn(async (spec: { requires: string }) => {
      asked.push(spec.requires);
      return true;
    });

    const outcome = await saveSettingsWithConfirmations({ request, save, confirm });
    expect(outcome.status).toBe("saved");
    expect(asked).toEqual(["raw_local", "webdav", "raw_webdav"]);
    expect(calls).toEqual([
      { ...request, confirmRawLocal: false, confirmWebdav: false, confirmRawWebdav: false },
      { ...request, confirmRawLocal: true, confirmWebdav: false, confirmRawWebdav: false },
      { ...request, confirmRawLocal: true, confirmWebdav: true, confirmRawWebdav: false },
      { ...request, confirmRawLocal: true, confirmWebdav: true, confirmRawWebdav: true },
    ]);
  });

  it("用户取消任一步确认后立即停止，不再调用后端，也不置位", async () => {
    const calls: SaveSettingsRequest[] = [];
    const save = vi.fn(async (next: SaveSettingsRequest) => {
      calls.push(next);
      if (!next.confirmRawLocal) return rejection("confirmation_required", "需确认原始记录", "raw_local");
      return rejection("confirmation_required", "需确认原始上传", "raw_webdav");
    });
    const confirm = vi.fn(async (spec: { requires: string }) => spec.requires === "raw_local");

    const outcome = await saveSettingsWithConfirmations({ request, save, confirm });
    expect(outcome).toEqual({ status: "cancelled" });
    expect(calls).toHaveLength(2);
    expect(calls[1]?.confirmRawWebdav).toBe(false);
    expect(confirm).toHaveBeenCalledTimes(2);
  });

  it("不认识的 requires 归类为错误，不显示确认框也不重试", async () => {
    const save = vi.fn(async () => rejection("confirmation_required", "需确认", "mystery"));
    const confirm = vi.fn(async () => true);
    const outcome = await saveSettingsWithConfirmations({ request, save, confirm });
    expect(outcome).toMatchObject({ status: "error", error: { code: "confirmation_required", requires: "mystery" } });
    expect(confirm).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("同一确认位被后端重复要求时返回错误而不是死循环", async () => {
    const save = vi.fn(async () => rejection("confirmation_required", "仍被拒绝", "raw_local"));
    const confirm = vi.fn(async () => true);
    const outcome = await saveSettingsWithConfirmations({ request, save, confirm });
    expect(outcome).toMatchObject({ status: "error", error: { code: "confirmation_required", requires: "raw_local" } });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(save).toHaveBeenCalledTimes(2);
  });

  it("其他后端错误归一化后原样返回，不触发确认", async () => {
    const save = vi.fn(async () => rejection("invalid_settings", "URL 必须以 https:// 开头"));
    const confirm = vi.fn(async () => true);
    const outcome = await saveSettingsWithConfirmations({ request, save, confirm });
    expect(outcome).toEqual({
      status: "error",
      error: { code: "invalid_settings", message: "URL 必须以 https:// 开头", requires: null },
    });
    expect(confirm).not.toHaveBeenCalled();
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("确认框自身异常会被捕获为错误", async () => {
    const save = vi.fn(async () => rejection("confirmation_required", "需确认原始记录", "raw_local"));
    const confirm = vi.fn(async () => {
      throw new Error("弹窗未能打开");
    });
    const outcome = await saveSettingsWithConfirmations({ request, save, confirm });
    expect(outcome).toMatchObject({ status: "error", error: { code: "internal_error", message: "弹窗未能打开" } });
  });
});
