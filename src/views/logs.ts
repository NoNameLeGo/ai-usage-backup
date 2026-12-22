import type { AppContext } from "../context";
import { normalizeError } from "../errors";
import { escapeHtml, formatBytes } from "../format";
import { icon } from "../icons";
import type { AppError, LogsView } from "../types";
import { captureFocusKey, pageHead, restoreFocusKey, spinner } from "./shared";

const MAX_LINES = 500;

export function mountLogs(root: HTMLElement, ctx: AppContext): () => void {
  let disposed = false;
  let loading = true;
  let logs: LogsView | null = null;
  let error: AppError | null = null;

  const renderMeta = (): string => {
    const path = logs?.path ?? ctx.getBootstrap().logFile ?? "—";
    const size = logs ? formatBytes(logs.totalBytes) : "—";
    const count = logs ? `${logs.lines.length} 行` : "—";
    return (
      `<section class="log-meta" aria-label="日志文件信息">` +
      `<div class="log-meta-item log-meta-path"><span class="meta-label">日志文件</span><code class="mono" title="${escapeHtml(path)}">${escapeHtml(path)}</code></div>` +
      `<div class="log-meta-item"><span class="meta-label">文件大小</span><span class="meta-value">${escapeHtml(size)}</span></div>` +
      `<div class="log-meta-item"><span class="meta-label">当前显示</span><span class="meta-value">${escapeHtml(count)}</span></div>` +
      `</section>`
    );
  };

  const renderShell = (refreshBusy: boolean): string => {
    const refreshIcon = refreshBusy ? spinner() : icon("refresh", 16);
    const refreshLabel = refreshBusy ? "刷新中…" : "刷新";
    const actions =
      `<button type="button" class="btn btn-secondary" data-action="refresh" data-focus="logs-refresh" ${refreshBusy ? 'aria-busy="true"' : ""}>` +
      `${refreshIcon}<span>${refreshLabel}</span></button>`;
    return (
      `<div class="page page--logs">` +
      pageHead({
        index: "卷宗 05",
        label: "LOGS",
        title: "运行日志",
        lead: "只读的运行流水，不含密码与对话正文。",
        actions,
      }) +
      renderMeta() +
      `<section class="log-panel" aria-label="日志内容">` +
      `<header class="log-panel-head">` +
      `<span class="log-panel-title"><span class="log-prompt" aria-hidden="true">›_</span> app.log <span class="log-tail">· 尾部最多 ${MAX_LINES} 行</span></span>` +
      `<span class="log-readonly">${icon("lock", 13)}<span>只读</span></span>` +
      `</header>` +
      `<div class="log-body" id="log-body" tabindex="0" role="region" aria-label="日志文本（等宽字体，只读）" aria-busy="${refreshBusy ? "true" : "false"}">${renderLogBody()}</div>` +
      `</section>` +
      `<p class="log-footnote">${icon("info", 15)}<span>日志只记录路径、计数、哈希、状态码与错误信息；不记录密码、授权头或会话正文。这里只展示当前日志文件的末尾内容。</span></p>` +
      `</div>`
    );
  };

  const renderLogBody = (): string => {
    if (loading && !logs) {
      return `<div class="log-state">${spinner()}<p>正在读取日志…</p></div>`;
    }
    if (error) {
      return (
        `<div class="log-state log-state--error">` +
        `${icon("alert-triangle", 26)}` +
        `<p class="log-state-title">无法读取日志</p>` +
        `<p class="log-state-text">${escapeHtml(error.message)}</p>` +
        `<span class="error-code">${escapeHtml(error.code)}</span>` +
        `<button type="button" class="btn btn-secondary btn-sm" data-action="retry" data-focus="logs-retry">${icon("refresh", 14)}<span>重试</span></button>` +
        `</div>`
      );
    }
    if (!logs || logs.lines.length === 0) {
      return (
        `<div class="log-state">` +
        `${icon("terminal", 28)}` +
        `<p class="log-state-title">暂无日志记录</p>` +
        `<p class="log-state-text">第一次备份或保存设置后，运行事件会安静地出现在这里。</p>` +
        `</div>`
      );
    }
    // 行内容由 paintLogLines 用 textContent 写入，确保来自后端的任意日志内容不会被当作 HTML。
    return `<div class="log-lines" id="log-lines"></div>`;
  };

  const paintLogLines = (): void => {
    const host = root.querySelector<HTMLElement>("#log-lines");
    if (!host || !logs) return;
    const fragment = document.createDocumentFragment();
    logs.lines.forEach((line, index) => {
      const row = document.createElement("div");
      row.className = "log-line";
      if (line.includes("[ERROR]")) row.classList.add("log-line--error");
      else if (line.includes("[WARN]")) row.classList.add("log-line--warn");
      const number = document.createElement("span");
      number.className = "log-ln";
      number.setAttribute("aria-hidden", "true");
      number.textContent = String(index + 1).padStart(3, "0");
      const text = document.createElement("span");
      text.className = "log-text";
      text.textContent = line.length > 0 ? line : " ";
      row.append(number, text);
      fragment.appendChild(row);
    });
    host.appendChild(fragment);
  };

  const render = (): void => {
    if (disposed) return;
    const focusKey = captureFocusKey(root);
    root.innerHTML = renderShell(loading);
    paintLogLines();
    // 只在用户原本就聚焦在某个控件（如刷新按钮）时还原；初次加载不抢焦点。
    restoreFocusKey(root, focusKey);
  };

  const load = async (showLoading: boolean): Promise<void> => {
    if (disposed) return;
    if (showLoading) {
      loading = true;
      error = null;
      render();
    }
    try {
      const result = await ctx.api.readLogs(MAX_LINES);
      if (disposed) return;
      logs = result;
      error = null;
    } catch (raw) {
      if (disposed) return;
      error = normalizeError(raw);
      if (!showLoading) ctx.toast("error", `刷新日志失败：${error.message}`);
    } finally {
      if (!disposed) {
        loading = false;
        render();
      }
    }
  };

  root.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-action]") : null;
    if (!target || !root.contains(target)) return;
    if (target.dataset.action === "refresh" || target.dataset.action === "retry") {
      if (loading) return;
      void load(true);
    }
  });

  let wasRunning = ctx.getBackupState().running;
  const unsubscribe = ctx.subscribeBackup((state) => {
    const finished = wasRunning && !state.running;
    wasRunning = state.running;
    if (finished && !disposed && !loading) {
      // 备份结束后自动拉取最新日志尾部，无需用户手动刷新。
      void load(false);
    }
  });

  render();
  void load(true);

  return () => {
    disposed = true;
    unsubscribe();
  };
}
