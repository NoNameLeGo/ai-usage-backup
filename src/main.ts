import "./themes.css";
import "./styles.css";
import "./theme-ui.css";

import { createApi } from "./api";
import type { AppContext, NavigateOptions, ViewMount } from "./context";
import { normalizeError } from "./errors";
import { escapeHtml, formatBytes } from "./format";
import { icon } from "./icons";
import { showToast } from "./toast";
import { applyTheme, cachedTheme, openThemePicker, themeById, themeTriggerHtml } from "./theme";
import type { AppError, BackupState, Bootstrap, PageId, ThemeId, ToastKind } from "./types";
import { APP_VERSION } from "./version";
import { mountHistory } from "./views/history";
import { mountLogs } from "./views/logs";
import { mountOverview } from "./views/overview";
import { mountRestore } from "./views/restore";
import { mountSettings } from "./views/settings";

interface PageMeta {
  id: PageId;
  label: string;
  title: string;
  num: string;
  iconName: string;
}

const PAGES: readonly PageMeta[] = [
  { id: "overview", label: "概览", title: "概览", num: "01", iconName: "ledger" },
  { id: "history", label: "历史", title: "运行历史", num: "02", iconName: "history" },
  { id: "restore", label: "恢复", title: "恢复与校验", num: "03", iconName: "restore" },
  { id: "settings", label: "设置", title: "设置", num: "04", iconName: "sliders" },
  { id: "logs", label: "日志", title: "运行日志", num: "05", iconName: "terminal" },
];

const MOUNTS: Record<PageId, ViewMount> = {
  overview: mountOverview,
  history: mountHistory,
  restore: mountRestore,
  settings: mountSettings,
  logs: mountLogs,
};

function isPageId(value: string): value is PageId {
  return PAGES.some((page) => page.id === value);
}

function pageFromHash(): PageId {
  try {
    const raw = window.location.hash.replace(/^#\/?/, "");
    return isPageId(raw) ? raw : "overview";
  } catch {
    return "overview";
  }
}

const appEl = document.querySelector<HTMLDivElement>("#app");
const selection = createApi();
const api = selection.api;
const demo = selection.demo;

let bootstrap: Bootstrap | null = null;
let currentPage: PageId | null = null;
let viewHost: HTMLElement | null = null;
let disposeView: (() => void) | null = null;
let leaveGuard: (() => Promise<boolean>) | null = null;
let navigating = false;

let backupState: BackupState = { running: false, progress: null, error: null };
const backupListeners = new Set<(state: BackupState) => void>();

applyTheme(cachedTheme(), { cache: false });

function currentTheme() {
  return themeById(bootstrap?.settings.theme ?? cachedTheme());
}

function paintThemeTrigger(): void {
  const trigger = document.querySelector<HTMLButtonElement>("#theme-trigger");
  if (!trigger) return;
  const theme = currentTheme();
  trigger.innerHTML = themeTriggerHtml(theme);
  trigger.title = `当前配色：${theme.name}`;
  trigger.setAttribute("aria-label", `配色主题：${theme.name}。点击切换主题`);
}

async function chooseTheme(theme: ThemeId): Promise<void> {
  const updated = await api.setTheme(theme);
  if (!bootstrap) return;
  bootstrap = { ...bootstrap, settings: updated };
  applyTheme(updated.theme);
  paintThemeTrigger();
  toast("success", `已应用配色：${themeById(updated.theme).name}`);
}

function openThemeDialog(): void {
  if (!bootstrap) return;
  document.querySelector<HTMLButtonElement>("#theme-trigger")?.focus({ preventScroll: true });
  openThemePicker({
    current: currentTheme().id,
    onSelect: chooseTheme,
  });
}

function notifyBackup(): void {
  for (const listener of [...backupListeners]) {
    try {
      listener({ ...backupState });
    } catch (error) {
      console.error("[ai-usage-backup] 备份状态订阅者异常", error);
    }
  }
}

api.onBackupProgress((progress) => {
  if (!backupState.running) return;
  backupState = { ...backupState, progress };
  notifyBackup();
});

function toast(kind: ToastKind, message: string): void {
  showToast(kind, message);
}

async function startBackup(): Promise<void> {
  if (backupState.running) return;
  backupState = { running: true, progress: null, error: null };
  notifyBackup();

  let entry;
  try {
    entry = await api.runBackup();
  } catch (raw) {
    const error = normalizeError(raw);
    backupState = { running: false, progress: null, error };
    notifyBackup();
    toast("error", error.code === "already_running" ? "已有备份正在进行，请稍候再试。" : `备份未能开始：${error.message}`);
    return;
  }

  let refreshError: AppError | null = null;
  try {
    bootstrap = await api.bootstrap();
    applyTheme(bootstrap.settings.theme);
    paintThemeTrigger();
  } catch (raw) {
    refreshError = normalizeError(raw);
  }

  backupState = { running: false, progress: backupState.progress, error: null };
  notifyBackup();

  if (refreshError) {
    toast("warning", `备份已结束，但刷新界面数据失败：${refreshError.message}`);
    return;
  }

  switch (entry.status) {
    case "success":
      toast(
        "success",
        entry.fileName
          ? `备份完成：${entry.fileName}（${formatBytes(entry.sizeBytes)}）`
          : "备份完成，已生成新的归档。",
      );
      break;
    case "partial_success":
      toast("warning", "备份部分成功。请到「历史」展开这一条，查看各目标的明细。");
      break;
    case "skipped":
      toast("info", "内容没有变化，本次已跳过，没有新建归档。");
      break;
    case "failed":
      toast("error", `备份失败：${entry.error ?? "请到「历史」与「日志」查看详情。"}`);
      break;
    default:
      break;
  }
}

async function reloadBootstrap(): Promise<Bootstrap> {
  const next = await api.bootstrap();
  bootstrap = next;
  applyTheme(next.settings.theme);
  paintThemeTrigger();
  return next;
}

const ctx: AppContext = {
  api,
  demo,
  getBootstrap(): Bootstrap {
    if (!bootstrap) throw new Error("档案尚未加载完成。");
    return bootstrap;
  },
  setBootstrap(next: Bootstrap): void {
    bootstrap = next;
  },
  reloadBootstrap,
  navigate(page: PageId, options?: NavigateOptions): void {
    void requestNavigate(page, options);
  },
  toast,
  getBackupState(): BackupState {
    return { ...backupState };
  },
  subscribeBackup(listener: (state: BackupState) => void): () => void {
    backupListeners.add(listener);
    return () => {
      backupListeners.delete(listener);
    };
  },
  startBackup,
  setLeaveGuard(guard: (() => Promise<boolean>) | null): void {
    leaveGuard = guard;
  },
};

function scrollToAnchor(anchor: string): void {
  window.requestAnimationFrame(() => {
    const section = document.getElementById(anchor);
    if (!section) return;
    section.scrollIntoView({ block: "start" });
    const target = section.querySelector<HTMLElement>(
      "input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [tabindex]",
    );
    if (target) target.focus({ preventScroll: true });
  });
}

function updateNav(page: PageId): void {
  document.querySelectorAll<HTMLButtonElement>(".rail .nav-item[data-page]").forEach((item) => {
    if (item.dataset.page === page) item.setAttribute("aria-current", "page");
    else item.removeAttribute("aria-current");
  });
}

async function requestNavigate(page: PageId, options?: NavigateOptions): Promise<void> {
  if (navigating) return;
  if (currentPage === page) {
    if (options?.anchor) scrollToAnchor(options.anchor);
    return;
  }
  navigating = true;
  try {
    if (leaveGuard) {
      let allowed = false;
      try {
        allowed = await leaveGuard();
      } catch {
        allowed = false;
      }
      if (!allowed) return;
    }
    leaveGuard = null;
    showPage(page, options);
  } finally {
    navigating = false;
  }
}

function showPage(page: PageId, options?: NavigateOptions): void {
  if (!viewHost) return;
  if (disposeView) {
    try {
      disposeView();
    } catch (error) {
      console.error("[ai-usage-backup] 清理页面失败", error);
    }
    disposeView = null;
  }
  currentPage = page;
  const meta = PAGES.find((item) => item.id === page);
  document.title = meta ? `${meta.title} · AI Usage Backup` : "AI Usage Backup";
  updateNav(page);

  const pageRoot = document.createElement("div");
  pageRoot.className = "page-root";
  viewHost.replaceChildren(pageRoot);
  try {
    disposeView = MOUNTS[page](pageRoot, ctx);
  } catch (error) {
    const normalized = normalizeError(error);
    console.error("[ai-usage-backup] 页面渲染失败", error);
    pageRoot.innerHTML =
      `<div class="empty-state empty-state--error" role="alert"><span class="empty-seal" aria-hidden="true">${icon("alert-triangle", 28)}</span>` +
      `<h2 class="empty-title">这个页面暂时无法显示</h2><p class="empty-text">${escapeHtml(normalized.message)}</p><p class="error-code">${escapeHtml(normalized.code)}</p></div>`;
  }

  try {
    window.history.replaceState(null, "", `#/${page}`);
  } catch {
    // 某些 WebView 配置可能禁止改写地址；页面切换不依赖它。
  }

  if (options?.anchor) scrollToAnchor(options.anchor);
  else window.scrollTo(0, 0);
}

function demoBannerHtml(): string {
  if (!demo) return "";
  return (
    `<div class="demo-banner" role="note" aria-label="演示模式提示">` +
    `<div class="demo-banner-inner">${icon("flask", 16)}<p><strong>演示模式</strong><span class="demo-sep" aria-hidden="true">·</span>当前显示的是内存中的模拟数据，不会读写本机文件，也不会发起网络请求或真正上传。</p><span class="demo-code">DEMO DATA</span></div>` +
    `</div>`
  );
}

function renderShell(): void {
  if (!appEl) return;
  const version = bootstrap?.appVersion || APP_VERSION;
  const nav = PAGES.map(
    (page) =>
      `<button type="button" class="nav-item" data-page="${page.id}" data-focus="nav-${page.id}">` +
      `<span class="nav-num" aria-hidden="true">${page.num}</span>` +
      `<span class="nav-icon" aria-hidden="true">${icon(page.iconName, 18)}</span>` +
      `<span class="nav-label">${escapeHtml(page.label)}</span>` +
      `</button>`,
  ).join("");

  appEl.innerHTML =
    `<div class="app-shell">` +
    `<aside class="rail" aria-label="AI Usage Backup">` +
    `<div class="rail-brand">` +
    `<img class="rail-logo" src="/icon.png" alt="" width="42" height="42" draggable="false">` +
    `<div class="rail-brand-text"><p class="rail-name">AI Usage Backup</p><p class="rail-tagline">本地归档与恢复</p></div>` +
    `</div>` +
    `<div class="rail-rule" aria-hidden="true"></div>` +
    `<nav class="rail-nav" aria-label="主要导航">` +
    `<p class="rail-nav-label">档案目录 <span aria-hidden="true">/</span> INDEX</p>` +
    nav +
    `</nav>` +
    `<div class="rail-spacer"></div>` +
    `<div class="rail-foot">` +
    `<button type="button" class="rail-theme" id="theme-trigger" aria-haspopup="dialog"></button>` +
    `<div class="rail-privacy">${icon("lock", 15)}<p>数据只保存在你选择的目录。<br>明文备份，请妥善保管。</p></div>` +
    `<p class="rail-version">${demo ? "演示模式 · " : ""}v${escapeHtml(version)} <span aria-hidden="true">·</span> 本地离线</p>` +
    `</div>` +
    `</aside>` +
    `<div class="stage">` +
    demoBannerHtml() +
    `<main id="view" class="view" tabindex="-1"></main>` +
    `</div>` +
    `</div>`;

  viewHost = document.getElementById("view");
  paintThemeTrigger();
  appEl.querySelector<HTMLButtonElement>("#theme-trigger")?.addEventListener("click", openThemeDialog);
  const navEl = appEl.querySelector<HTMLElement>(".rail-nav");
  navEl?.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest<HTMLButtonElement>(".nav-item[data-page]");
    if (!button || !isPageId(button.dataset.page ?? "")) return;
    const page = button.dataset.page as PageId;
    if (page === currentPage) return;
    void requestNavigate(page);
  });
}

function renderBoot(): void {
  if (!appEl) return;
  const demoNote = demo ? `<p class="boot-demo">${icon("flask", 15)}<span>演示模式 · 内存模拟数据，不会读写本机文件</span></p>` : "";
  appEl.innerHTML =
    `<div class="boot-screen">` +
    `<div class="boot-card" role="status" aria-live="polite">` +
    `<img class="boot-logo" src="/icon.png" alt="" width="64" height="64" draggable="false">` +
    `<p class="boot-kicker">AI USAGE BACKUP <span aria-hidden="true">/</span> 本地归档</p>` +
    `<h1 class="boot-title">正在打开档案</h1>` +
    `<p class="boot-lead">正在读取设置、来源与运行历史。</p>` +
    `<div class="boot-loading">${icon("loader", 16, "icon--spin")}<span>请稍候…</span></div>` +
    demoNote +
    `</div>` +
    `<p class="boot-foot">v${escapeHtml(APP_VERSION)} · 数据只留在本机</p>` +
    `</div>`;
  document.title = "AI Usage Backup";
}

function renderBootError(error: AppError): void {
  if (!appEl) return;
  const demoNote = demo ? `<p class="boot-demo">${icon("flask", 15)}<span>演示模式 · 内存模拟数据</span></p>` : "";
  appEl.innerHTML =
    `<div class="boot-screen">` +
    `<div class="boot-card boot-card--error" role="alert">` +
    `<img class="boot-logo" src="/icon.png" alt="" width="64" height="64" draggable="false">` +
    `<p class="boot-kicker">AI USAGE BACKUP <span aria-hidden="true">/</span> 启动遇到问题</p>` +
    `<h1 class="boot-title">无法打开档案</h1>` +
    `<p class="boot-lead">${escapeHtml(error.message)}</p>` +
    `<p class="boot-error-code">${escapeHtml(error.code)}</p>` +
    `<button type="button" class="btn btn-primary" id="boot-retry">${icon("refresh", 16)}<span>重试</span></button>` +
    demoNote +
    `</div>` +
    `<p class="boot-foot">v${escapeHtml(APP_VERSION)} · 数据只留在本机</p>` +
    `</div>`;
  document.title = "无法打开档案 · AI Usage Backup";
}

async function boot(): Promise<void> {
  renderBoot();
  try {
    bootstrap = await api.bootstrap();
    applyTheme(bootstrap.settings.theme);
    paintThemeTrigger();
  } catch (raw) {
    renderBootError(normalizeError(raw));
    return;
  }
  renderShell();
  showPage(pageFromHash());
}

appEl?.addEventListener("click", (event) => {
  if (!(event.target instanceof Element)) return;
  if (event.target.closest("#boot-retry")) {
    void boot();
  }
});

void boot();
