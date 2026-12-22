/// <reference types="vite/client" />

interface Window {
  /** 浏览器预览/前端测试可注入的内存 mock 选项；正式 Tauri 环境不会读取。 */
  __AI_USAGE_BACKUP_MOCK__?: unknown;
  /** Tauri 2 注入的运行时内部对象（仅用于环境判断）。 */
  __TAURI_INTERNALS__?: { invoke?: unknown };
  /** Tauri 注入的环境标记。 */
  isTauri?: boolean;
}
