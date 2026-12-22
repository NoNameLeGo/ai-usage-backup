import { describe, expect, it } from "vitest";

import { createApi } from "./api";
import { visibleSources } from "./format";
import { DEMO_BACKUP_DIR, createMockApi, type MockOptions } from "./mock";
import { saveSettingsWithConfirmations } from "./save-flow";
import { getReadiness } from "./settings-model";
import type {
  BackupProgress,
  SaveSettingsRequest,
  SaveSettingsResult,
  Settings,
  VerificationReport,
} from "./types";

const FIXED = new Date(2026, 11, 22, 11, 30, 0);

function newApi(options: MockOptions = {}) {
  return createMockApi({ now: FIXED, progressDelayMs: 0, testDelayMs: 0, ...options });
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function request(settings: Settings, flags: Partial<Pick<SaveSettingsRequest, "confirmRawLocal" | "confirmWebdav" | "confirmRawWebdav">> = {}): SaveSettingsRequest {
  return {
    settings: clone(settings),
    confirmRawLocal: flags.confirmRawLocal ?? false,
    confirmWebdav: flags.confirmWebdav ?? false,
    confirmRawWebdav: flags.confirmRawWebdav ?? false,
  };
}

const SECRET_A = "SuperSecret-Demo-123";
const SECRET_B = "OneTime-Pass-456";

describe("mock bootstrap 演示数据", () => {
  it("概览所需的来源、历史四类状态、计划、WebDAV 与保留摘要完整且自洽", async () => {
    const api = newApi();
    const b = await api.bootstrap();

    expect(b.appVersion).toMatch(/^\d+\.\d+\.\d+$/);
    expect(b.dataDir).toContain("demo");
    expect(b.sources.map((source) => source.kind)).toEqual(["token_monitor", "pi", "dsh"]);
    expect(b.sources.filter((source) => source.available)).toHaveLength(3);
    expect(b.sources.find((source) => source.kind === "token_monitor")).toMatchObject({ raw: false, selected: true, fileCount: 5 });
    expect(b.sources.find((source) => source.kind === "pi")).toMatchObject({ raw: true, selected: false });

    const statuses = new Set(b.history.map((entry) => entry.status));
    expect(statuses).toEqual(new Set(["success", "partial_success", "skipped", "failed"]));
    expect(b.history.length).toBeGreaterThanOrEqual(6);
    expect(new Set(b.history.map((entry) => entry.trigger))).toEqual(new Set(["manual", "scheduled", "cli"]));
    expect(b.history.map((entry) => entry.finishedAt)).toEqual([...b.history.map((entry) => entry.finishedAt)].sort().reverse());

    const partial = b.history.find((entry) => entry.status === "partial_success");
    expect(partial?.targets.find((target) => target.kind === "webdav")).toMatchObject({ status: "failed" });
    expect(partial?.targets.find((target) => target.kind === "webdav")?.error).toContain("raw_upload_blocked");
    expect(partial?.targets.find((target) => target.kind === "local")).toMatchObject({ status: "success" });
    expect(partial?.targets.find((target) => target.kind === "local")?.deleted.length).toBeGreaterThan(0);

    const skipped = b.history.find((entry) => entry.status === "skipped");
    expect(skipped).toMatchObject({ snapshotId: null, fileName: null, sha256: null, verified: null });
    expect(skipped?.targets.every((target) => target.status === "skipped")).toBe(true);

    const failed = b.history.find((entry) => entry.status === "failed");
    expect(failed?.error).toContain("archive_verification_failed");
    expect(failed?.targets[0]?.status).toBe("failed");

    expect(b.settings.backupDir).toBe(DEMO_BACKUP_DIR);
    expect(b.settings.webdav).toMatchObject({ enabled: true, url: "https://dav.jianguoyun.com/dav/", username: "demo-user" });
    expect(b.schedule).toMatchObject({ enabled: true, registered: true, taskName: "AI Usage Backup", nextRunAt: "2026-12-23T09:00:00" });
    expect(b.summary.nextScheduledAt).toBe("2026-12-23T09:00:00");
    expect(b.summary.archiveCount).toBe(4);
    expect(b.summary.archiveBytes).toBe(35_295_179);
    expect(b.summary.lastRun?.id).toBe(b.history[0]?.id);
    expect(b.summary.lastSuccessAt).toBe(b.history.find((entry) => entry.status === "success")?.finishedAt);
    expect(b.summary.backupDirConfigured).toBe(true);
    expect(b.summary.latestOverLimit).toBe(false);
    expect(b.webdavHasPassword).toBe(true);
    expect(b.warnings).toEqual([]);

    // 设置、历史绝不带密码字段；真实凭据从未出现。
    const serialized = JSON.stringify(b);
    expect(serialized).not.toMatch(/"password"\s*:/i);
    expect(serialized).not.toMatch(/"(webdavPassword|secret|token)":/i);
    expect(getReadiness(b)).toEqual({ ready: true, blockers: [] });
  });

  it("fresh 选项给出空历史与未配置的起点", async () => {
    const api = newApi({ fresh: true });
    const b = await api.bootstrap();
    expect(b.history).toEqual([]);
    expect(b.summary).toMatchObject({ lastRun: null, lastSuccessAt: null, nextScheduledAt: null, archiveCount: 0, archiveBytes: 0, backupDirConfigured: false });
    expect(b.settings.backupDir).toBe("");
    expect(b.schedule).toMatchObject({ enabled: false, registered: false, nextRunAt: null });
    expect(b.webdavHasPassword).toBe(false);
    expect(b.settings.webdav.enabled).toBe(false);
    expect(getReadiness(b).blockers.map((blocker) => blocker.code)).toEqual(["no_target"]);
    expect((await api.readLogs()).lines).toEqual([]);
  });

  it("pi_default 仅在检测到时出现，并由可见性规则过滤", async () => {
    const defaultSources = (await newApi().bootstrap()).sources;
    expect(defaultSources.some((source) => source.kind === "pi_default")).toBe(false);

    const withExtra = (await newApi({ includeExtraPi: true }).bootstrap()).sources;
    const extra = withExtra.find((source) => source.kind === "pi_default");
    expect(extra).toMatchObject({ available: true, raw: true, isExtraPi: true, selected: false, kind: "pi_default" });
    expect(withExtra.find((source) => source.kind === "pi")).toMatchObject({ portablePath: "$PI_CODING_AGENT_DIR\\sessions" });
    expect(visibleSources(withExtra).map((source) => source.kind)).toEqual(["token_monitor", "pi", "dsh", "pi_default"]);

    const hidden = withExtra.map((source) => (source.kind === "pi_default" ? { ...source, available: false, isExtraPi: false } : source));
    expect(visibleSources(hidden).map((source) => source.kind)).toEqual(["token_monitor", "pi", "dsh"]);
  });

  it("bootstrap 每次返回隔离副本，修改返回值不会污染内部状态", async () => {
    const api = newApi();
    const first = await api.bootstrap();
    first.settings.backupDir = "D:\\Tampered";
    first.settings.sources.pi = true;
    first.history[0]!.status = "failed";
    first.summary.archiveCount = 0;
    const second = await api.bootstrap();
    expect(second.settings.backupDir).toBe(DEMO_BACKUP_DIR);
    expect(second.settings.sources.pi).toBe(false);
    expect(second.history[0]?.status).toBe("success");
    expect(second.summary.archiveCount).toBe(4);
  });

  it("非 Tauri 的 Node 环境里 createApi 自动返回 mock 并显式标记 demo", async () => {
    const selection = createApi();
    expect(selection.demo).toBe(true);
    expect(selection.api.kind).toBe("mock");
    const b = await selection.api.bootstrap();
    expect(b.sources.length).toBeGreaterThanOrEqual(3);
  });
});

describe("saveSettings 的确认门禁与原子性", () => {
  it("首次开启原始来源：无确认时拒绝且不改状态；带 confirmRawLocal 才生效", async () => {
    const api = newApi();
    const before = await api.bootstrap();
    const next = clone(before.settings);
    next.sources.pi = true;

    await expect(api.saveSettings(request(next))).rejects.toMatchObject({ code: "confirmation_required", requires: "raw_local" });
    const still = await api.bootstrap();
    expect(still.settings.sources.pi).toBe(false);
    expect(still.sources.find((source) => source.kind === "pi")?.selected).toBe(false);

    const saved = await api.saveSettings(request(next, { confirmRawLocal: true }));
    expect(saved.settings.sources.pi).toBe(true);
    expect(saved.warnings).toEqual([]);
    const after = await api.bootstrap();
    expect(after.settings.sources.pi).toBe(true);
    expect(after.sources.find((source) => source.kind === "pi")?.selected).toBe(true);
  });

  it("已是原始来源后，允许原始上传：需要 raw_webdav 二次确认", async () => {
    const api = newApi();
    const before = await api.bootstrap();
    const next = clone(before.settings);
    next.sources.pi = true;
    const rawEnabled = await api.saveSettings(request(next, { confirmRawLocal: true }));
    expect(rawEnabled.settings.sources.pi).toBe(true);

    const allow = clone(rawEnabled.settings);
    allow.webdav.allowRawUpload = true;
    await expect(api.saveSettings(request(allow))).rejects.toMatchObject({ code: "confirmation_required", requires: "raw_webdav" });
    expect((await api.bootstrap()).settings.webdav.allowRawUpload).toBe(false);

    const saved = await api.saveSettings(request(allow, { confirmRawWebdav: true }));
    expect(saved.settings.webdav.allowRawUpload).toBe(true);
  });

  it("WebDAV 由关变开需要 confirmWebdav；关闭时无需确认", async () => {
    const api = newApi();
    const base = await api.bootstrap();
    const off = clone(base.settings);
    off.webdav.enabled = false;
    const disabled = await api.saveSettings(request(off));
    expect(disabled.settings.webdav.enabled).toBe(false);
    expect(disabled.schedule.enabled).toBe(true);

    const on = clone(disabled.settings);
    on.webdav.enabled = true;
    await expect(api.saveSettings(request(on))).rejects.toMatchObject({ code: "confirmation_required", requires: "webdav" });
    expect((await api.bootstrap()).settings.webdav.enabled).toBe(false);
    const enabled = await api.saveSettings(request(on, { confirmWebdav: true }));
    expect(enabled.settings.webdav.enabled).toBe(true);
  });

  it("仅勾选允许原始上传但尚无原始来源时不要求确认；之后开启原始来源才要求 raw_webdav", async () => {
    const api = newApi();
    const base = await api.bootstrap();
    const allowOnly = clone(base.settings);
    allowOnly.webdav.allowRawUpload = true;
    const saved1 = await api.saveSettings(request(allowOnly));
    expect(saved1.settings.webdav.allowRawUpload).toBe(true);

    const addRaw = clone(saved1.settings);
    addRaw.sources.dsh = true;
    await expect(api.saveSettings(request(addRaw))).rejects.toMatchObject({ code: "confirmation_required", requires: "raw_local" });
    await expect(api.saveSettings(request(addRaw, { confirmRawLocal: true }))).rejects.toMatchObject({
      code: "confirmation_required",
      requires: "raw_webdav",
    });
    const saved = await api.saveSettings(request(addRaw, { confirmRawLocal: true, confirmRawWebdav: true }));
    expect(saved.settings.sources.dsh).toBe(true);
    expect(saved.settings.webdav.allowRawUpload).toBe(true);
  });

  it("依次经历 raw_local → webdav → raw_webdav 三个确认后保存成功", async () => {
    const api = newApi();
    const base = await api.bootstrap();
    const off = clone(base.settings);
    off.webdav.enabled = false;
    await api.saveSettings(request(off));

    const candidate = clone(off);
    candidate.webdav.enabled = true;
    candidate.webdav.allowRawUpload = true;
    candidate.sources.pi = true;
    candidate.sources.dsh = true;
    const asked: string[] = [];
    const outcome = await saveSettingsWithConfirmations({
      request: request(candidate),
      save: (next) => api.saveSettings(next),
      confirm: async (spec) => {
        asked.push(spec.requires);
        return true;
      },
    });
    expect(asked).toEqual(["raw_local", "webdav", "raw_webdav"]);
    expect(outcome.status).toBe("saved");
    if (outcome.status === "saved") {
      expect(outcome.result.settings.sources.pi).toBe(true);
      expect(outcome.result.settings.sources.dsh).toBe(true);
      expect(outcome.result.settings.webdav.enabled).toBe(true);
      expect(outcome.result.settings.webdav.allowRawUpload).toBe(true);
    }
    const after = await api.bootstrap();
    expect(after.sources.find((source) => source.kind === "pi")?.selected).toBe(true);
    expect(after.sources.find((source) => source.kind === "dsh")?.selected).toBe(true);
  });

  it("任一确认被拒绝时保留原设置（不部分应用）", async () => {
    const api = newApi();
    const base = await api.bootstrap();
    const off = clone(base.settings);
    off.webdav.enabled = false;
    await api.saveSettings(request(off));
    const candidate = clone(off);
    candidate.webdav.enabled = true;
    candidate.sources.pi = true;
    const outcome = await saveSettingsWithConfirmations({
      request: request(candidate),
      save: (next) => api.saveSettings(next),
      confirm: async (spec) => spec.requires !== "webdav",
    });
    expect(outcome).toEqual({ status: "cancelled" });
    const after = await api.bootstrap();
    expect(after.settings.sources.pi).toBe(false);
    expect(after.settings.webdav.enabled).toBe(false);
  });

  it("校验失败返回 invalid_settings，且不会误触发确认", async () => {
    const api = newApi();
    const base = await api.bootstrap();

    const badCount = clone(base.settings);
    badCount.retention.maxCount = 0;
    await expect(api.saveSettings(request(badCount))).rejects.toMatchObject({ code: "invalid_settings" });

    const badSize = clone(base.settings);
    badSize.retention.maxTotalBytes = 0;
    await expect(api.saveSettings(request(badSize))).rejects.toMatchObject({ code: "invalid_settings" });

    const badUrl = clone(base.settings);
    badUrl.webdav.url = "http://dav.jianguoyun.com/dav/";
    await expect(api.saveSettings(request(badUrl))).rejects.toMatchObject({ code: "invalid_settings" });

    const userinfo = clone(base.settings);
    userinfo.webdav.url = "https://user:secret@dav.jianguoyun.com/dav/";
    await expect(api.saveSettings(request(userinfo))).rejects.toMatchObject({ code: "invalid_settings" });

    const badUser = clone(base.settings);
    badUser.webdav.username = "   ";
    await expect(api.saveSettings(request(badUser))).rejects.toMatchObject({ code: "invalid_settings" });

    const badDir = clone(base.settings);
    badDir.webdav.remoteDir = "../escape";
    await expect(api.saveSettings(request(badDir))).rejects.toMatchObject({ code: "invalid_settings" });

    const badSchedule = clone(base.settings);
    badSchedule.schedule.enabled = true;
    badSchedule.schedule.frequency = { mode: "every_hours", every: 24 };
    await expect(api.saveSettings(request(badSchedule))).rejects.toMatchObject({ code: "invalid_settings" });

    expect((await api.bootstrap()).settings).toEqual(base.settings);
  });

  it("保存定时与保留：结果反映新的计划状态、下次运行与 null 保留值", async () => {
    const api = newApi();
    const base = await api.bootstrap();
    const next = clone(base.settings);
    next.schedule = { enabled: true, frequency: { mode: "every_hours", every: 4 } };
    next.retention = { maxCount: null, maxTotalBytes: null };
    next.backupDir = "";
    const result: SaveSettingsResult = await api.saveSettings(request(next));
    expect(result.settings.retention).toEqual({ maxCount: null, maxTotalBytes: null });
    expect(result.schedule.enabled).toBe(true);
    expect(result.schedule.registered).toBe(true);
    expect(result.schedule.nextRunAt).toBe("2026-12-22T15:30:00");
    const after = await api.bootstrap();
    expect(after.summary.nextScheduledAt).toBe("2026-12-22T15:30:00");
    expect(after.summary.backupDirConfigured).toBe(false);

    const off = clone(result.settings);
    off.schedule.enabled = false;
    const stopped = await api.saveSettings(request(off));
    expect(stopped.schedule).toMatchObject({ enabled: false, registered: false, nextRunAt: null });
    expect((await api.bootstrap()).summary.nextScheduledAt).toBeNull();
  });
});

describe("runBackup（模拟手动强制备份）", () => {
  it("默认设置下生成完整归档：本地 + WebDAV 成功，进度事件分阶段且以 done 结束", async () => {
    const api = newApi();
    const progress: BackupProgress[] = [];
    const stop = api.onBackupProgress((item) => progress.push(item));
    const before = await api.bootstrap();
    const entry = await api.runBackup();

    expect(entry.status).toBe("success");
    expect(entry.trigger).toBe("manual");
    expect(entry.error).toBeNull();
    expect(entry.verified).toBe(true);
    expect(entry.fileName).toMatch(/^ai-usage-backup-demo-pc-20261222-113000\.zip$/);
    expect(entry.archivePath).toBe(`${DEMO_BACKUP_DIR}\\${entry.fileName}`);
    expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(entry.snapshotId).toMatch(/^[0-9a-f-]{36}$/);
    expect(entry.sizeBytes).toBeGreaterThan(0);
    expect(entry.durationMs).toBeGreaterThan(0);
    expect(new Date(entry.finishedAt).getTime() - new Date(entry.startedAt).getTime()).toBe(entry.durationMs);
    expect(entry.sources).toEqual([{ kind: "token_monitor", label: "Token Monitor", fileCount: 5, totalBytes: 3_412_736 }]);
    expect(entry.targets).toHaveLength(2);
    const local = entry.targets.find((target) => target.kind === "local");
    const remote = entry.targets.find((target) => target.kind === "webdav");
    expect(local).toMatchObject({ status: "success", bytes: entry.sizeBytes, deleted: [], warnings: [], error: null });
    expect(local?.location).toBe(`${DEMO_BACKUP_DIR}\\${entry.fileName}`);
    expect(remote).toMatchObject({ status: "success", bytes: entry.sizeBytes, error: null });
    expect(remote?.location).toBe(`https://dav.jianguoyun.com/dav/ai-usage-backup/${entry.fileName}`);
    expect(remote?.location).not.toContain("@");

    const stages = progress.map((item) => item.stage);
    expect(stages[0]).toBe("scanning");
    expect(stages.at(-1)).toBe("done");
    expect(stages).toContain("staging");
    expect(stages).toContain("packaging");
    expect(stages).toContain("verifying");
    expect(stages).toContain("uploading");
    expect(stages).toContain("cleaning");
    // 与真实后端一致：先本地发布并清理（cleaning），再上传 WebDAV（uploading）。
    expect(stages.indexOf("cleaning")).toBeLessThan(stages.indexOf("uploading"));
    expect(new Set(progress.map((item) => item.runId)).size).toBe(1);
    const staging = progress.filter((item) => item.stage === "staging");
    expect(staging.length).toBeGreaterThanOrEqual(2);
    expect(staging.every((item) => item.total === 5)).toBe(true);
    expect(staging.at(-1)?.current).toBe(5);
    expect(progress.at(-1)?.message).toContain(entry.fileName ?? "");

    stop();

    const after = await api.bootstrap();
    expect(after.history).toHaveLength(before.history.length + 1);
    expect(after.history[0]).toEqual(entry);
    expect(after.summary.lastRun?.id).toBe(entry.id);
    expect(after.summary.lastSuccessAt).toBe(entry.finishedAt);
    expect(after.summary.archiveCount).toBe(5);
    expect(after.summary.archiveBytes).toBe(before.summary.archiveBytes + (entry.sizeBytes ?? 0));

    const logs = await api.readLogs();
    expect(logs.lines.join("\n")).toContain(`backup_start run_id=${entry.id}`);
    expect(logs.lines.join("\n")).toContain("target_success kind=webdav");
  });

  it("取消进度订阅后不再收到事件；同秒再次运行使用 -02 后缀并触发保留清理", async () => {
    const api = newApi();
    const progress: BackupProgress[] = [];
    const stop = api.onBackupProgress((item) => progress.push(item));
    const first = await api.runBackup();
    expect(progress.length).toBeGreaterThan(0);
    const seen = progress.length;
    stop();

    const second = await api.runBackup();
    expect(progress.length).toBe(seen);
    expect(first.fileName).not.toBe(second.fileName);
    expect(second.fileName).toMatch(/^ai-usage-backup-demo-pc-20261222-113000-02\.zip$/);
    const local = second.targets.find((target) => target.kind === "local");
    expect(local?.deleted).toHaveLength(1);
    expect(local?.deleted[0]?.name).toMatch(/^ai-usage-backup-demo-pc-\d{8}-\d{6}\.zip$/);
    expect(local?.deleted[0]?.sizeBytes).toBeGreaterThan(0);

    const after = await api.bootstrap();
    expect(after.summary.archiveCount).toBe(5);
    expect(after.history.filter((item) => item.status === "success")).toHaveLength(5);
  });

  it("关闭保留限制（两项都为 null）时不删除任何旧归档", async () => {
    const api = newApi();
    const base = await api.bootstrap();
    const next = clone(base.settings);
    next.retention = { maxCount: null, maxTotalBytes: null };
    await api.saveSettings(request(next));

    const entry = await api.runBackup();
    expect(entry.targets.find((target) => target.kind === "local")?.deleted).toEqual([]);
    const after = await api.bootstrap();
    expect(after.summary.archiveCount).toBe(5);
    expect(after.summary.archiveBytes).toBe(base.summary.archiveBytes + (entry.sizeBytes ?? 0));
  });

  it("允许原始上传关闭时：包含原始会话的新备份仅本地成功并标记 raw_upload_blocked", async () => {
    const api = newApi();
    const base = await api.bootstrap();
    const next = clone(base.settings);
    next.sources.pi = true;
    await api.saveSettings(request(next, { confirmRawLocal: true }));

    const entry = await api.runBackup();
    expect(entry.status).toBe("partial_success");
    expect(entry.error).toBeNull();
    expect(entry.verified).toBe(true);
    expect(entry.fileName).not.toBeNull();
    expect(entry.sources.map((source) => source.kind)).toEqual(["token_monitor", "pi"]);
    const local = entry.targets.find((target) => target.kind === "local");
    const remote = entry.targets.find((target) => target.kind === "webdav");
    expect(local?.status).toBe("success");
    expect(remote).toMatchObject({ status: "failed", location: null, bytes: null });
    expect(remote?.error).toContain("raw_upload_blocked");
    expect((await api.bootstrap()).summary.lastSuccessAt).toBe(base.summary.lastSuccessAt);
  });

  it("已清除 WebDAV 密码时：本地仍保留，云端因 webdav_password_missing 失败", async () => {
    const api = newApi();
    await expect(api.clearWebdavPassword()).resolves.toBe(true);
    await expect(api.clearWebdavPassword()).resolves.toBe(false);

    const entry = await api.runBackup();
    expect(entry.status).toBe("partial_success");
    const local = entry.targets.find((target) => target.kind === "local");
    const remote = entry.targets.find((target) => target.kind === "webdav");
    expect(local?.status).toBe("success");
    expect(remote).toMatchObject({ status: "failed", bytes: null });
    expect(remote?.error).toContain("webdav_password_missing");
    expect((await api.bootstrap()).webdavHasPassword).toBe(false);
  });

  it("同时运行时第二次调用被 already_running 拒绝；完成后可再次运行", async () => {
    const api = createMockApi({ now: FIXED, progressDelayMs: 5, testDelayMs: 0 });
    const firstPromise = api.runBackup();
    await expect(api.runBackup()).rejects.toMatchObject({ code: "already_running" });
    const first = await firstPromise;
    expect(first.status).toBe("success");
    const second = await api.runBackup();
    expect(second.status).toBe("success");
    expect(second.fileName).not.toBe(first.fileName);
  });

  it("未配置目标、未选择来源或没有可备份文件时返回可操作的前置错误且不写历史", async () => {
    const api = newApi();
    const base = await api.bootstrap();

    const noTarget = clone(base.settings);
    noTarget.backupDir = "";
    noTarget.webdav.enabled = false;
    await api.saveSettings(request(noTarget));
    await expect(api.runBackup()).rejects.toMatchObject({ code: "invalid_settings" });

    const noSources = clone(noTarget);
    noSources.sources.tokenMonitor = false;
    await api.saveSettings(request(noSources));
    await expect(api.runBackup()).rejects.toMatchObject({ code: "no_sources_selected" });

    const after = await api.bootstrap();
    expect(after.history).toHaveLength(base.history.length);
    expect(getReadiness(after).blockers.map((blocker) => blocker.code)).toEqual(["no_target", "no_sources"]);
  });
});

describe("校验与恢复（全部为合成示例）", () => {
  it("pickZipFile 轮换提供完整、仅用量与损坏示例，verify 给出对应报告", async () => {
    const api = newApi();
    const full = await api.pickZipFile();
    const usage = await api.pickZipFile();
    const corrupt = await api.pickZipFile();
    expect(full).not.toBeNull();
    expect(new Set([full, usage, corrupt]).size).toBe(3);
    expect(await api.pickZipFile()).toBe(full);

    const fullReport: VerificationReport = await api.verifySnapshot(full as string);
    expect(fullReport).toMatchObject({
      valid: true,
      snapshotId: "9b1f3c2a-7d4e-4a61-9f0b-2c8e5d1a7b30",
      appVersion: "0.1.0",
      fileCount: 22,
      totalBytes: 28_245_145,
      issues: [],
    });
    expect(fullReport.sources.map((source) => source.kind)).toEqual(["token_monitor", "pi", "dsh"]);
    expect(fullReport.sources.every((source) => source.label && source.label.length > 0)).toBe(true);
    expect(fullReport.createdAt).not.toBeNull();

    const usageReport = await api.verifySnapshot(usage as string);
    expect(usageReport).toMatchObject({ valid: true, fileCount: 8, totalBytes: 6_368_819 });
    expect(usageReport.sources).toHaveLength(2);

    const badReport = await api.verifySnapshot(corrupt as string);
    expect(badReport.valid).toBe(false);
    expect(badReport.snapshotId).toBeNull();
    expect(badReport.issues.length).toBeGreaterThanOrEqual(1);
    expect(badReport.issues.join(" ")).toContain("checksums.sha256");

    const unknown = await api.verifySnapshot("D:\\Restore-Samples\\not-in-demo.zip");
    expect(unknown.valid).toBe(false);
    expect(unknown.issues[0]).toContain("无法读取归档");
  });

  it("解压到全新空目录成功；同一目录再次解压以 destination_not_empty 拒绝（不覆盖）", async () => {
    const api = newApi();
    const full = (await api.pickZipFile()) as string;
    const dest = await api.pickFolder("选择用于恢复的空目录");
    expect(dest).toBe("D:\\Restores\\ai-usage-backup-restore");
    expect(await api.pickFolder("选择用于恢复的空目录")).toBe("D:\\Restores\\ai-usage-backup-restore-2");

    const report = await api.extractSnapshot({ zipPath: full, destination: dest as string });
    expect(report).toEqual({
      destination: dest,
      filesExtracted: 25,
      bytesExtracted: 28_249_753,
      snapshotId: "9b1f3c2a-7d4e-4a61-9f0b-2c8e5d1a7b30",
    });

    await expect(api.extractSnapshot({ zipPath: full, destination: dest as string })).rejects.toMatchObject({
      code: "destination_not_empty",
    });
    // 第二次尝试失败，但第一次解压的结果不受影响；换一个全新目录仍可成功。
    const other = await api.extractSnapshot({ zipPath: full, destination: "D:\\Restores\\brand-new-empty" });
    expect(other.destination).toBe("D:\\Restores\\brand-new-empty");
    expect(other.filesExtracted).toBe(25);
  });

  it("非空目录、文件路径与未通过校验的归档都被明确拒绝", async () => {
    const api = newApi();
    const full = (await api.pickZipFile()) as string;
    const corrupt = (await api.pickZipFile()) as string; // usage，有效
    const broken = (await api.pickZipFile()) as string; // corrupt

    await expect(api.extractSnapshot({ zipPath: full, destination: "D:\\Restores\\已有文件的演示目录" })).rejects.toMatchObject({
      code: "destination_not_empty",
    });
    await expect(api.extractSnapshot({ zipPath: full, destination: "D:\\Restores\\已有文件的演示目录\\" })).rejects.toMatchObject({
      code: "destination_not_empty",
    });
    await expect(api.extractSnapshot({ zipPath: full, destination: "D:\\Restores\\这是一个文件.txt" })).rejects.toMatchObject({
      code: "destination_not_directory",
    });
    await expect(api.extractSnapshot({ zipPath: broken, destination: "D:\\Restores\\fresh-for-broken" })).rejects.toMatchObject({
      code: "verification_failed",
    });
    await expect(api.extractSnapshot({ zipPath: full, destination: "   " })).rejects.toMatchObject({ code: "invalid_settings" });

    // 有效但不在示例目录中的 ZIP 同样在解压前被校验拦截。
    await expect(api.extractSnapshot({ zipPath: "D:\\Restore-Samples\\missing.zip", destination: "D:\\Restores\\fresh-missing" })).rejects.toMatchObject({
      code: "verification_failed",
    });
    // 已有其他目录成功记录不影响 fresh-for-broken（失败的尝试不会占用目录）。
    const usage = await api.extractSnapshot({ zipPath: corrupt, destination: "D:\\Restores\\fresh-for-broken" });
    expect(usage).toMatchObject({ destination: "D:\\Restores\\fresh-for-broken", filesExtracted: 11 });
  });

  it("restorePickNonEmpty 选项让演示选目录动作直接命中非空错误", async () => {
    const api = newApi({ restorePickNonEmpty: true });
    const full = (await api.pickZipFile()) as string;
    const dest = await api.pickFolder("选择用于恢复的空目录");
    expect(dest).toBe("D:\\Restores\\已有文件的演示目录");
    await expect(api.extractSnapshot({ zipPath: full, destination: dest as string })).rejects.toMatchObject({
      code: "destination_not_empty",
    });
  });

  it("备份目录选择器返回当前演示目录", async () => {
    const api = newApi();
    expect(await api.pickFolder("选择本地备份目录")).toBe(DEMO_BACKUP_DIR);
  });
});

describe("日志（只读、尾部截断、不含凭据）", () => {
  it("返回等宽日志行、路径与大小，限制行数取尾部", async () => {
    const api = newApi();
    const logs = await api.readLogs();
    expect(logs.path).toBe("C:\\Users\\demo\\AppData\\Local\\ai-usage-backup\\logs\\app.log");
    expect(logs.lines.length).toBeGreaterThan(5);
    expect(logs.lines.length).toBeLessThanOrEqual(500);
    expect(logs.totalBytes).toBeGreaterThan(0);
    for (const line of logs.lines) {
      expect(line).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \[(INFO|WARN|ERROR)\] /);
    }
    const joined = logs.lines.join("\n");
    expect(joined).toContain("backup_start");
    expect(joined).toContain("backup_finished");
    expect(joined).toContain("target_failed kind=webdav code=raw_upload_blocked");
    expect(joined).toContain("retention_deleted kind=local");
    expect(joined).not.toMatch(/password|authorization|cookie|secret|token=/i);

    const tail = await api.readLogs(3);
    expect(tail.lines).toHaveLength(3);
    expect(tail.lines).toEqual(logs.lines.slice(-3));
    expect(tail.totalBytes).toBeLessThanOrEqual(logs.totalBytes);
    expect((await api.readLogs(0)).lines).toHaveLength(1);
    expect((await api.readLogs(100_000)).lines.length).toBeLessThanOrEqual(500);
  });
});

describe("WebDAV 密码只写与连接测试（演示）", () => {
  it("密码永不进入设置/历史/日志/返回值；清除后状态正确", async () => {
    const api = newApi();
    const before = await api.bootstrap();
    expect(before.webdavHasPassword).toBe(true);
    expect(JSON.stringify(before.settings)).not.toContain(SECRET_A);

    await expect(api.saveWebdavPassword(SECRET_A)).resolves.toBeUndefined();
    const afterSave = await api.bootstrap();
    expect(afterSave.webdavHasPassword).toBe(true);
    const serializedAll = JSON.stringify({ bootstrap: afterSave, logs: await api.readLogs(), history: await api.runBackup() });
    expect(serializedAll).not.toContain(SECRET_A);
    expect(serializedAll).not.toMatch(/"password"\s*:/i);

    await expect(api.saveWebdavPassword("")).rejects.toMatchObject({ code: "invalid_settings" });
    await expect(api.saveWebdavPassword("x".repeat(5000))).rejects.toMatchObject({ code: "invalid_settings" });

    await expect(api.clearWebdavPassword()).resolves.toBe(true);
    expect((await api.bootstrap()).webdavHasPassword).toBe(false);
    await expect(api.clearWebdavPassword()).resolves.toBe(false);
  });

  it("测试连接：未保存密码且未输入时失败；输入一次性密码可测试但不保存；错误信息不含密码", async () => {
    const api = newApi();
    await api.clearWebdavPassword();
    const base = { url: "https://dav.jianguoyun.com/dav/", username: "demo-user", remoteDir: "ai-usage-backup" };

    const noPassword = await api.testWebdavConnection(base);
    expect(noPassword).toMatchObject({ ok: false, remoteDirectoryCreated: false });
    expect(noPassword.message).toContain("尚未保存");
    expect(noPassword.elapsedMs).toBeGreaterThan(0);

    const withOneTime = await api.testWebdavConnection({ ...base, password: SECRET_B });
    expect(withOneTime).toMatchObject({ ok: true, remoteDirectoryCreated: true });
    expect(withOneTime.elapsedMs).toBeGreaterThan(0);
    expect(JSON.stringify(withOneTime)).not.toContain(SECRET_B);
    expect(withOneTime.message).not.toContain(SECRET_B);
    // 测试连接不会悄悄保存密码。
    expect((await api.bootstrap()).webdavHasPassword).toBe(false);

    const second = await api.testWebdavConnection({ ...base, password: SECRET_B });
    expect(second).toMatchObject({ ok: true, remoteDirectoryCreated: false });

    const badUrl = await api.testWebdavConnection({ ...base, url: "http://insecure.example/dav/", password: SECRET_B });
    expect(badUrl.ok).toBe(false);
    expect(badUrl.message).toContain("https://");
    expect(JSON.stringify(badUrl)).not.toContain(SECRET_B);

    const noUser = await api.testWebdavConnection({ ...base, username: "  ", password: SECRET_B });
    expect(noUser.ok).toBe(false);

    await api.saveWebdavPassword(SECRET_A);
    const withSaved = await api.testWebdavConnection(base);
    expect(withSaved.ok).toBe(true);
  });
});

describe("mock 外观主题持久化", () => {
  it("默认档案纸，setTheme 只改主题并保留其他设置与历史", async () => {
    const api = newApi();
    const before = await api.bootstrap();
    expect(before.settings.theme).toBe("archive");

    const updated = await api.setTheme("catppuccin-mocha");
    expect(updated.theme).toBe("catppuccin-mocha");
    expect(updated.backupDir).toBe(before.settings.backupDir);
    expect(updated.sources).toEqual(before.settings.sources);
    expect(updated.webdav).toEqual(before.settings.webdav);
    const after = await api.bootstrap();
    expect(after.settings.theme).toBe("catppuccin-mocha");
    expect(after.history).toEqual(before.history);
    expect(after.schedule).toEqual(before.schedule);

    const draft = clone(updated);
    draft.hideHostname = !draft.hideHostname;
    const saved = await api.saveSettings(request(draft));
    expect(saved.settings.theme).toBe("catppuccin-mocha");
    expect(saved.settings.hideHostname).toBe(draft.hideHostname);
  });

  it("非法主题名称被拒绝且不覆盖当前主题", async () => {
    const api = newApi();
    await api.setTheme("catppuccin-latte");
    const unsafe = api.setTheme as unknown as (theme: string) => Promise<Settings>;
    await expect(unsafe("catppuccin-neon")).rejects.toMatchObject({ code: "invalid_settings" });
    expect((await api.bootstrap()).settings.theme).toBe("catppuccin-latte");
  });
});
