import type { BackupApi } from "./api";
import type { BackupState, Bootstrap, PageId, ToastKind } from "./types";

export interface NavigateOptions {
  /** 导航后滚动到并聚焦的设置区块 id（如 settings-target）。 */
  anchor?: string;
}

/**
 * 视图与外壳之间的最小契约。视图不直接访问 Tauri API，也不持有全局状态。
 */
export interface AppContext {
  readonly api: BackupApi;
  /** true 表示浏览器内的内存演示后端。 */
  readonly demo: boolean;
  getBootstrap(): Bootstrap;
  setBootstrap(next: Bootstrap): void;
  /** 重新调用 bootstrap（会重新扫描来源）；成功后替换本地快照并返回。 */
  reloadBootstrap(): Promise<Bootstrap>;
  navigate(page: PageId, options?: NavigateOptions): void;
  toast(kind: ToastKind, message: string): void;
  getBackupState(): BackupState;
  subscribeBackup(listener: (state: BackupState) => void): () => void;
  /** 启动一次手动备份；全应用同一时刻最多一个，由外壳统一管理。 */
  startBackup(): Promise<void>;
  /** 设置页注册未保存更改的离开确认；离开或卸载时清除。 */
  setLeaveGuard(guard: (() => Promise<boolean>) | null): void;
}

/** 每个视图挂载后返回清理函数（移除订阅等）。 */
export type ViewMount = (root: HTMLElement, ctx: AppContext) => () => void;
