import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  listen: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
  isTauri: () => false,
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: mocks.listen,
}));

import { BACKUP_PROGRESS_EVENT, createApi, createTauriApi, isTauriRuntime } from "./api";
import { normalizeError } from "./errors";
import type {
  BackupProgress,
  Bootstrap,
  ExtractRequest,
  SaveSettingsRequest,
  SaveSettingsResult,
  Settings,
  WebDavTestRequest,
} from "./types";

const emptySelection = { tokenMonitor: true, pi: false, dsh: false, piDefault: false };

const settings: Settings = {
  version: 1,
  theme: "archive",
  sources: emptySelection,
  backupDir: "D:\\Backups\\demo",
  retention: { maxCount: 5, maxTotalBytes: 5 * 1024 ** 3 },
  schedule: { enabled: false, frequency: { mode: "every_days", every: 1, hour: 9, minute: 0 } },
  webdav: { enabled: false, url: "https://dav.jianguoyun.com/dav/", username: "", remoteDir: "ai-usage-backup", allowRawUpload: false },
  hideHostname: false,
};

const saveRequest: SaveSettingsRequest = {
  settings: JSON.parse(JSON.stringify(settings)) as SaveSettingsRequest["settings"],
  confirmRawLocal: false,
  confirmWebdav: false,
  confirmRawWebdav: false,
};

beforeEach(() => {
  mocks.invoke.mockReset();
  mocks.listen.mockReset();
  mocks.invoke.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Tauri 命令封装（真实 invoke，不经 mock 回退）", () => {
  it("非 Tauri 的 Node 环境不会误判为 Tauri 运行时", () => {
    expect(isTauriRuntime()).toBe(false);
  });

  it("无参命令与 load 命令使用正确的命令名与参数形状", async () => {
    const api = createTauriApi();
    expect(api.kind).toBe("tauri");

    const bootstrap = { appVersion: "0.1.0" } as unknown as Bootstrap;
    mocks.invoke.mockResolvedValueOnce(bootstrap);
    await expect(api.bootstrap()).resolves.toBe(bootstrap);
    expect(mocks.invoke).toHaveBeenLastCalledWith("bootstrap");

    mocks.invoke.mockResolvedValueOnce([]);
    await api.detectSources();
    expect(mocks.invoke).toHaveBeenLastCalledWith("detect_sources");

    mocks.invoke.mockResolvedValueOnce({ id: "run-1" });
    await api.runBackup();
    expect(mocks.invoke).toHaveBeenLastCalledWith("run_backup");

    mocks.invoke.mockResolvedValueOnce(true);
    await expect(api.clearWebdavPassword()).resolves.toBe(true);
    expect(mocks.invoke).toHaveBeenLastCalledWith("clear_webdav_password");

    mocks.invoke.mockResolvedValueOnce({ ...settings, theme: "catppuccin-mocha" });
    await expect(api.setTheme("catppuccin-mocha")).resolves.toMatchObject({ theme: "catppuccin-mocha" });
    expect(mocks.invoke).toHaveBeenLastCalledWith("set_theme", { theme: "catppuccin-mocha" });
  });

  it("save_settings 以 { request } 传参，保留三个确认位且不夹带其他字段", async () => {
    const api = createTauriApi();
    const result = { settings, schedule: { enabled: false }, warnings: [] } as unknown as SaveSettingsResult;
    mocks.invoke.mockResolvedValueOnce(result);

    const request: SaveSettingsRequest = { ...saveRequest, confirmRawLocal: true };
    await expect(api.saveSettings(request)).resolves.toBe(result);
    expect(mocks.invoke).toHaveBeenCalledTimes(1);
    expect(mocks.invoke).toHaveBeenCalledWith("save_settings", { request });
    const sent = mocks.invoke.mock.calls[0]?.[1] as { request: SaveSettingsRequest };
    expect(Object.keys(sent.request).sort()).toEqual(["confirmRawLocal", "confirmRawWebdav", "confirmWebdav", "settings"]);
    expect(sent.request.confirmRawLocal).toBe(true);
    expect(JSON.stringify(sent)).not.toMatch(/password/i);
  });

  it("文件选择、校验、解压、日志、密码与 WebDAV 测试的参数名符合契约", async () => {
    const api = createTauriApi();

    mocks.invoke.mockResolvedValueOnce(null);
    await expect(api.pickFolder()).resolves.toBeNull();
    expect(mocks.invoke).toHaveBeenLastCalledWith("pick_folder", { title: null });

    mocks.invoke.mockResolvedValueOnce("D:\\Restores\\空目录");
    await expect(api.pickFolder("选择用于恢复的空目录")).resolves.toBe("D:\\Restores\\空目录");
    expect(mocks.invoke).toHaveBeenLastCalledWith("pick_folder", { title: "选择用于恢复的空目录" });

    mocks.invoke.mockResolvedValueOnce("D:\\Samples\\a.zip");
    await expect(api.pickZipFile()).resolves.toBe("D:\\Samples\\a.zip");
    expect(mocks.invoke).toHaveBeenLastCalledWith("pick_zip_file");

    mocks.invoke.mockResolvedValueOnce({ valid: true });
    await api.verifySnapshot("D:\\Samples\\a.zip");
    expect(mocks.invoke).toHaveBeenLastCalledWith("verify_snapshot", { path: "D:\\Samples\\a.zip" });

    const extractRequest: ExtractRequest = { zipPath: "D:\\Samples\\a.zip", destination: "D:\\Restores\\fresh" };
    mocks.invoke.mockResolvedValueOnce({ destination: "D:\\Restores\\fresh" });
    await api.extractSnapshot(extractRequest);
    expect(mocks.invoke).toHaveBeenLastCalledWith("extract_snapshot", { request: extractRequest });

    mocks.invoke.mockResolvedValueOnce({ path: "app.log", totalBytes: 10, lines: [] });
    await api.readLogs();
    expect(mocks.invoke).toHaveBeenLastCalledWith("read_logs", { limit: 500 });

    mocks.invoke.mockResolvedValueOnce({ path: "app.log", totalBytes: 10, lines: [] });
    await api.readLogs(120);
    expect(mocks.invoke).toHaveBeenLastCalledWith("read_logs", { limit: 120 });

    mocks.invoke.mockResolvedValueOnce(undefined);
    await expect(api.saveWebdavPassword("app-password-only")).resolves.toBeUndefined();
    expect(mocks.invoke).toHaveBeenLastCalledWith("save_webdav_password", { password: "app-password-only" });

    const testRequest: WebDavTestRequest = {
      url: "https://dav.jianguoyun.com/dav/",
      username: "demo-user",
      password: "one-time-password",
      remoteDir: "ai-usage-backup",
    };
    mocks.invoke.mockResolvedValueOnce({ ok: true, message: "ok", remoteDirectoryCreated: true, elapsedMs: 12 });
    await api.testWebdavConnection(testRequest);
    expect(mocks.invoke).toHaveBeenLastCalledWith("test_webdav_connection", { request: testRequest });
  });

  it("透传后端错误，由调用方统一 normalizeError", async () => {
    const api = createTauriApi();
    mocks.invoke.mockRejectedValueOnce({ code: "confirmation_required", message: "需要确认", requires: "webdav" });
    await expect(api.runBackup()).rejects.toMatchObject({ code: "confirmation_required", requires: "webdav" });
  });
});

describe("backup-progress 事件订阅", () => {
  const progress: BackupProgress = { runId: "run-1", stage: "staging", message: "暂存中", current: 3, total: 10 };

  it("监听 backup-progress 并转发 payload，取消订阅时调用 unlisten", async () => {
    const unlisten = vi.fn();
    mocks.listen.mockResolvedValue(unlisten);
    const api = createTauriApi();
    const received: BackupProgress[] = [];
    const stop = api.onBackupProgress((item) => received.push(item));
    await Promise.resolve();
    await Promise.resolve();

    expect(mocks.listen).toHaveBeenCalledTimes(1);
    expect(mocks.listen.mock.calls[0]?.[0]).toBe(BACKUP_PROGRESS_EVENT);
    expect(BACKUP_PROGRESS_EVENT).toBe("backup-progress");
    const callback = mocks.listen.mock.calls[0]?.[1] as (event: { payload: BackupProgress }) => void;
    callback({ payload: progress });
    expect(received).toEqual([progress]);

    stop();
    expect(unlisten).toHaveBeenCalledTimes(1);
    callback({ payload: { ...progress, current: 9 } });
    expect(received).toHaveLength(1);
  });

  it("在 listen 完成前取消订阅会立刻注销，避免泄漏", async () => {
    const unlisten = vi.fn();
    let resolveListen: (fn: () => void) => void = () => undefined;
    mocks.listen.mockReturnValue(new Promise<() => void>((resolve) => (resolveListen = resolve)));
    const api = createTauriApi();
    const stop = api.onBackupProgress(() => undefined);
    stop();
    resolveListen(unlisten);
    await Promise.resolve();
    await Promise.resolve();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});

describe("createApi 后端选择", () => {
  it("非 Tauri 浏览器/Node 环境自动选择内存 mock 并标记 demo", async () => {
    const selection = createApi();
    expect(selection.demo).toBe(true);
    expect(selection.api.kind).toBe("mock");
    const bootstrap = await selection.api.bootstrap();
    expect(bootstrap.history.length).toBeGreaterThan(0);
  });

  it("normalizeError 可从 api 模块直接取用", () => {
    expect(normalizeError({ code: "io_error", message: "磁盘已满" })).toEqual({
      code: "io_error",
      message: "磁盘已满",
      requires: null,
    });
  });

  it("检测到 Tauri 注入的运行时后，即使页面设置了 __AI_USAGE_BACKUP_MOCK__ 也绝不使用 mock", () => {
    vi.stubGlobal("window", {
      __TAURI_INTERNALS__: { invoke: vi.fn() },
      __AI_USAGE_BACKUP_MOCK__: { fresh: true },
      location: { search: "?mockFresh=1" },
    });
    expect(isTauriRuntime()).toBe(true);
    const selected = createApi();
    expect(selected.demo).toBe(false);
    expect(selected.api.kind).toBe("tauri");
    // 没有产生任何 mock 数据调用（bootstrap 会走 mocked invoke）。
    expect(mocks.invoke).not.toHaveBeenCalled();
  });
});
