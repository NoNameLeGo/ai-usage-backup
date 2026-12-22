/**
 * Tauri IPC 封装。
 *
 * - 真实 Tauri 环境：始终通过 @tauri-apps/api 的 invoke/listen 调用 Rust 命令，
 *   绝不回退到 mock 数据。
 * - 普通浏览器（例如 `pnpm dev` 预览）：没有 Tauri 运行时，自动使用内存 mock；
 *   界面会显示显眼的「演示模式」标识。
 */
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { createBrowserMockApi } from "./mock";
import type {
  BackupProgress,
  Bootstrap,
  ExtractReport,
  ExtractRequest,
  HistoryEntry,
  LogsView,
  SaveSettingsRequest,
  SaveSettingsResult,
  Settings,
  SourceDescriptor,
  ThemeId,
  VerificationReport,
  WebDavTestReport,
  WebDavTestRequest,
} from "./types";

export { errorTitle, normalizeError } from "./errors";

/** 前端使用的全部后端能力。每个方法对应 detailed-design §10.1 的一个命令。 */
export interface BackupApi {
  readonly kind: "tauri" | "mock";
  bootstrap(): Promise<Bootstrap>;
  detectSources(): Promise<SourceDescriptor[]>;
  saveSettings(request: SaveSettingsRequest): Promise<SaveSettingsResult>;
  setTheme(theme: ThemeId): Promise<Settings>;
  runBackup(): Promise<HistoryEntry>;
  pickFolder(title?: string): Promise<string | null>;
  pickZipFile(): Promise<string | null>;
  verifySnapshot(path: string): Promise<VerificationReport>;
  extractSnapshot(request: ExtractRequest): Promise<ExtractReport>;
  readLogs(limit?: number): Promise<LogsView>;
  saveWebdavPassword(password: string): Promise<void>;
  clearWebdavPassword(): Promise<boolean>;
  testWebdavConnection(request: WebDavTestRequest): Promise<WebDavTestReport>;
  /** 订阅 `backup-progress` 事件；返回取消订阅函数。 */
  onBackupProgress(handler: (progress: BackupProgress) => void): () => void;
}

export const BACKUP_PROGRESS_EVENT = "backup-progress";

/** 同时检查 Tauri 注入的全局标记与内部 invoke，避免误判。 */
export function isTauriRuntime(): boolean {
  if (typeof window === "undefined") return false;
  const candidate = window as Window & {
    __TAURI_INTERNALS__?: { invoke?: unknown };
    isTauri?: boolean;
  };
  if (candidate.__TAURI_INTERNALS__ && typeof candidate.__TAURI_INTERNALS__.invoke === "function") {
    return true;
  }
  if (candidate.isTauri === true) return true;
  try {
    return isTauri();
  } catch {
    return false;
  }
}

export function createTauriApi(): BackupApi {
  return {
    kind: "tauri",

    bootstrap() {
      return invoke<Bootstrap>("bootstrap");
    },
    detectSources() {
      return invoke<SourceDescriptor[]>("detect_sources");
    },
    saveSettings(request: SaveSettingsRequest) {
      return invoke<SaveSettingsResult>("save_settings", { request });
    },
    setTheme(theme: ThemeId) {
      return invoke<Settings>("set_theme", { theme });
    },
    runBackup() {
      return invoke<HistoryEntry>("run_backup");
    },
    pickFolder(title?: string) {
      return invoke<string | null>("pick_folder", { title: title ?? null });
    },
    pickZipFile() {
      return invoke<string | null>("pick_zip_file");
    },
    verifySnapshot(path: string) {
      return invoke<VerificationReport>("verify_snapshot", { path });
    },
    extractSnapshot(request: ExtractRequest) {
      return invoke<ExtractReport>("extract_snapshot", { request });
    },
    readLogs(limit?: number) {
      return invoke<LogsView>("read_logs", { limit: limit ?? 500 });
    },
    async saveWebdavPassword(password: string) {
      await invoke<void>("save_webdav_password", { password });
    },
    clearWebdavPassword() {
      return invoke<boolean>("clear_webdav_password");
    },
    testWebdavConnection(request: WebDavTestRequest) {
      return invoke<WebDavTestReport>("test_webdav_connection", { request });
    },
    onBackupProgress(handler) {
      let disposed = false;
      let unlisten: (() => void) | null = null;
      void listen<BackupProgress>(BACKUP_PROGRESS_EVENT, (event) => {
        if (!disposed) handler(event.payload);
      })
        .then((stop) => {
          if (disposed) {
            stop();
          } else {
            unlisten = stop;
          }
        })
        .catch((error: unknown) => {
          if (!disposed) {
            // 进度事件订阅失败不影响备份本身；结果仍会通过 run_backup 返回。
            console.warn("[ai-usage-backup] 无法订阅备份进度事件", error);
          }
        });
      return () => {
        disposed = true;
        if (unlisten) {
          unlisten();
          unlisten = null;
        }
      };
    },
  };
}

export interface ApiSelection {
  api: BackupApi;
  /** true 表示当前是浏览器内的内存演示后端。 */
  demo: boolean;
}

/**
 * 选择后端。真实 Tauri 环境永远走真实 invoke；非 Tauri 的浏览器预览自动使用 mock。
 */
export function createApi(): ApiSelection {
  if (isTauriRuntime()) {
    return { api: createTauriApi(), demo: false };
  }
  return { api: createBrowserMockApi(), demo: true };
}
