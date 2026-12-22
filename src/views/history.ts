import type { AppContext } from "../context";
import { normalizeError } from "../errors";
import {
  escapeHtml,
  formatBytes,
  formatDate,
  formatDateTime,
  formatDuration,
  formatSourceBreakdown,
  formatTime,
  historyStatusVisual,
  targetKindLabel,
  targetStatusVisual,
  triggerLabel,
} from "../format";
import { icon } from "../icons";
import type { HistoryEntry, HistoryStatus, TargetOutcome } from "../types";
import { captureFocusKey, pageHead, restoreFocusKey, spinner, statusBadge } from "./shared";

type HistoryFilter = "all" | HistoryStatus;

const FILTERS: ReadonlyArray<{ id: HistoryFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "success", label: "成功" },
  { id: "partial_success", label: "部分成功" },
  { id: "skipped", label: "已跳过" },
  { id: "failed", label: "失败" },
];

function verifyMark(verified: boolean | null): string {
  if (verified === true) {
    return `<span class="verify verify--ok">${icon("shield-check", 15)}<span>校验通过</span></span>`;
  }
  if (verified === false) {
    return `<span class="verify verify--danger">${icon("shield-alert", 15)}<span>校验未通过</span></span>`;
  }
  return `<span class="verify verify--none">${icon("shield", 15)}<span>未校验</span></span>`;
}

function renderTarget(target: TargetOutcome): string {
  const visual = targetStatusVisual(target.status);
  const kindIcon = target.kind === "webdav" ? "cloud" : "hard-drive";
  const safeKind = target.kind === "webdav" ? "webdav" : "local";
  const deleted = target.deleted ?? [];
  return (
    `<div class="target-card target-card--${safeKind}">` +
    `<div class="target-head">` +
    `<span class="target-kind">${icon(kindIcon, 15)}<span>${escapeHtml(targetKindLabel(target.kind))}</span></span>` +
    `<span class="target-label">${escapeHtml(target.label)}</span>` +
    `<span class="target-status">${statusBadge(visual, "badge--sm")}</span>` +
    `</div>` +
    `<dl class="target-facts">` +
    `<div class="target-fact target-fact--wide"><dt>位置</dt><dd class="mono wrap">${target.location ? escapeHtml(target.location) : "—"}</dd></div>` +
    `<div class="target-fact"><dt>目标写入</dt><dd>${target.bytes !== null ? escapeHtml(formatBytes(target.bytes)) : "—"}</dd></div>` +
    `</dl>` +
    (target.error
      ? `<p class="target-error">${icon("alert-circle", 15)}<span>${escapeHtml(target.error)}</span></p>`
      : "") +
    ((target.warnings ?? []).length > 0
      ? `<ul class="target-warnings">${target.warnings
          .map((warning) => `<li>${icon("alert-triangle", 14)}<span>${escapeHtml(warning)}</span></li>`)
          .join("")}</ul>`
      : "") +
    (deleted.length > 0
      ? `<div class="target-deleted">` +
        `<p class="deleted-title">${icon("trash", 14)}<span>已清理的旧归档 · ${deleted.length} 份</span></p>` +
        `<ul class="deleted-list">` +
        deleted
          .map(
            (item) =>
              `<li><code class="mono">${escapeHtml(item.name)}</code><span class="deleted-size">${escapeHtml(formatBytes(item.sizeBytes))}</span></li>`,
          )
          .join("") +
        `</ul></div>`
      : "") +
    `</div>`
  );
}

function renderDetail(entry: HistoryEntry, index: number, expanded: boolean): string {
  const detailId = `history-detail-${index}`;
  const archiveRows: Array<[string, string]> = [
    ["快照 ID", entry.snapshotId ? `<code class="mono wrap">${escapeHtml(entry.snapshotId)}</code>` : `<span class="muted">—</span>`],
    ["开始时间", escapeHtml(formatDateTime(entry.startedAt, true))],
    ["结束时间", escapeHtml(formatDateTime(entry.finishedAt, true))],
    ["运行用时", escapeHtml(formatDuration(entry.durationMs))],
    ["归档路径", entry.archivePath ? `<code class="mono wrap">${escapeHtml(entry.archivePath)}</code>` : `<span class="muted">本次未生成归档</span>`],
    ["SHA-256", entry.sha256 ? `<code class="mono wrap hash">${escapeHtml(entry.sha256)}</code>` : `<span class="muted">—</span>`],
  ];

  const sourcesHtml =
    entry.sources.length > 0
      ? `<ul class="detail-source-list">${entry.sources
          .map(
            (source) =>
              `<li><span class="detail-source-name">${escapeHtml(source.label || source.kind)}</span>` +
              `<span class="detail-source-meta">${escapeHtml(String(source.fileCount))} 个文件 · ${escapeHtml(formatBytes(source.totalBytes))}</span></li>`,
          )
          .join("")}</ul>`
      : `<p class="muted">本次记录没有来源摘要。</p>`;

  return (
    `<div class="history-detail" id="${detailId}" data-detail-for="${escapeHtml(entry.id)}" ${expanded ? "" : "hidden"}>` +
    `<div class="detail-grid">` +
    `<section class="detail-block" aria-label="归档信息">` +
    `<h4 class="detail-heading">归档信息</h4>` +
    `<dl class="detail-list">${archiveRows.map(([label, value]) => `<div><dt>${escapeHtml(label)}</dt><dd>${value}</dd></div>`).join("")}</dl>` +
    `</section>` +
    `<section class="detail-block" aria-label="来源摘要">` +
    `<h4 class="detail-heading">来源摘要</h4>` +
    sourcesHtml +
    (entry.error
      ? `<div class="detail-error"><p class="detail-error-title">${icon("x-circle", 15)}<span>失败原因</span></p><p>${escapeHtml(entry.error)}</p></div>`
      : "") +
    (entry.warnings.length > 0
      ? `<div class="detail-warning"><p class="detail-warning-title">${icon("alert-triangle", 15)}<span>提醒 · ${entry.warnings.length} 条</span></p><ul>${entry.warnings
          .map((warning) => `<li>${escapeHtml(warning)}</li>`)
          .join("")}</ul></div>`
      : "") +
    `</section>` +
    `</div>` +
    `<section class="detail-targets" aria-label="各目标的执行结果">` +
    `<h4 class="detail-heading">目标结果 <span class="detail-heading-count">${entry.targets.length}</span></h4>` +
    (entry.targets.length > 0
      ? `<div class="target-grid">${entry.targets.map(renderTarget).join("")}</div>`
      : `<p class="muted">本次运行没有目标结果记录。</p>`) +
    `</section>` +
    `</div>`
  );
}

function renderEntry(entry: HistoryEntry, index: number, expanded: boolean): string {
  const visual = historyStatusVisual(entry.status);
  const safeStatus = ["success", "skipped", "partial_success", "failed"].includes(entry.status) ? entry.status : "unknown";
  const detailId = `history-detail-${index}`;
  const started = entry.startedAt;
  const headline =
    entry.status === "skipped"
      ? `${triggerLabel(entry.trigger)}检查 · ${entry.sources.map((source) => source.label || source.kind).join("、") || "未包含来源"} · 内容未变化`
      : `${triggerLabel(entry.trigger)} · ${entry.sources.map((source) => source.label || source.kind).join("、") || "未包含来源"}`;
  const sizeText = entry.sizeBytes !== null ? formatBytes(entry.sizeBytes) : "—";
  const fileText = entry.fileName ?? (entry.status === "skipped" ? "本次未生成新归档（已跳过）" : "未生成归档");
  const locationText =
    entry.archivePath ?? entry.targets.find((target) => Boolean(target.location))?.location ?? "—";
  const hasLocation = locationText !== "—";

  const entryNotes: string[] = [];
  if (entry.warnings.length > 0) entryNotes.push(...entry.warnings);
  else {
    const firstTargetError = entry.targets.find((target) => Boolean(target.error))?.error;
    if (firstTargetError && !entry.error) entryNotes.push(firstTargetError);
  }

  return (
    `<li class="history-item history-item--${safeStatus}">` +
    `<div class="history-when">` +
    `<span class="history-when-label">开始时间</span>` +
    `<span class="history-when-date">${escapeHtml(formatDate(started))}</span>` +
    `<span class="history-when-time">${escapeHtml(formatTime(started, true))}</span>` +
    `</div>` +
    `<div class="history-body">` +
    `<div class="history-top">` +
    `<div class="history-title-wrap">${statusBadge(visual)}<h3 class="history-title">${escapeHtml(headline)}</h3></div>` +
    `<div class="history-size"><span class="size-label">归档大小</span><span class="size-value">${escapeHtml(sizeText)}</span></div>` +
    `</div>` +
    (entry.sources.length > 0
      ? `<p class="history-sources">${icon("layers", 14)}<span>${escapeHtml(formatSourceBreakdown(entry.sources))}</span></p>`
      : `<p class="history-sources history-sources--empty">${icon("layers", 14)}<span>没有来源摘要</span></p>`) +
    `<dl class="history-facts">` +
    `<div class="fact fact--file"><dt>归档文件</dt><dd class="mono ${entry.fileName ? "" : "muted"}">${escapeHtml(fileText)}</dd></div>` +
    `<div class="fact fact--verify"><dt>校验</dt><dd>${verifyMark(entry.verified)}</dd></div>` +
    `<div class="fact fact--duration"><dt>用时</dt><dd>${escapeHtml(formatDuration(entry.durationMs))}</dd></div>` +
    `<div class="fact fact--location"><dt>位置</dt><dd class="mono ${hasLocation ? "" : "muted"}" title="${hasLocation ? escapeHtml(locationText) : ""}">${escapeHtml(locationText)}</dd></div>` +
    `</dl>` +
    (entry.error
      ? `<p class="history-alert history-alert--danger" role="note">${icon("x-circle", 15)}<span>${escapeHtml(entry.error)}</span></p>`
      : entryNotes.length > 0
        ? `<ul class="history-alert history-alert--warn" role="note">${entryNotes
            .slice(0, 2)
            .map((warning) => `<li>${icon("alert-triangle", 15)}<span>${escapeHtml(warning)}</span></li>`)
            .join("")}</ul>`
        : "") +
    `<div class="history-foot">` +
    `<button type="button" class="link-btn expand-btn${expanded ? " is-open" : ""}" data-action="toggle-details" data-entry-id="${escapeHtml(entry.id)}" data-focus="history-toggle-${index}" aria-expanded="${expanded ? "true" : "false"}" aria-controls="${detailId}">` +
    `<span class="expand-label">${expanded ? "收起目标与明细" : "展开目标与明细"}</span>${icon("chevron-down", 16)}` +
    `</button>` +
    `<span class="history-detail-hint">${entry.targets.length} 个目标${entry.targets.some((target) => target.deleted.length > 0) ? " · 含清理明细" : ""}</span>` +
    `</div>` +
    renderDetail(entry, index, expanded) +
    `</div>` +
    `</li>`
  );
}

export function mountHistory(root: HTMLElement, ctx: AppContext): () => void {
  let disposed = false;
  let filter: HistoryFilter = "all";
  let refreshing = false;
  let expanded = new Set<string>();
  let lastRunning = ctx.getBackupState().running;

  const counts = (entries: HistoryEntry[]): Record<HistoryFilter, number> => {
    const result: Record<HistoryFilter, number> = { all: entries.length, success: 0, partial_success: 0, skipped: 0, failed: 0 };
    for (const entry of entries) {
      if (entry.status in result) result[entry.status as HistoryFilter] += 1;
    }
    return result;
  };

  const render = (): void => {
    if (disposed) return;
    const entries = ctx.getBootstrap().history;
    const tally = counts(entries);
    const filtered = filter === "all" ? entries : entries.filter((entry) => entry.status === filter);
    const running = ctx.getBackupState().running;

    const refreshBtn =
      `<button type="button" class="btn btn-secondary" data-action="refresh" data-focus="history-refresh" ${refreshing ? 'aria-busy="true"' : ""}>` +
      `${refreshing ? spinner() : icon("refresh", 16)}<span>${refreshing ? "刷新中…" : "刷新"}</span></button>`;

    const chips = FILTERS.map((item) => {
      const active = filter === item.id;
      return (
        `<button type="button" class="filter-chip${active ? " is-active" : ""}" data-action="filter" data-filter="${item.id}" data-focus="history-filter-${item.id}" aria-pressed="${active ? "true" : "false"}">` +
        `<span>${escapeHtml(item.label)}</span><span class="filter-count">${tally[item.id]}</span></button>`
      );
    }).join("");

    let body: string;
    if (entries.length === 0) {
      body =
        `<div class="empty-state empty-state--history">` +
        `<span class="empty-seal" aria-hidden="true">${icon("archive", 30)}</span>` +
        `<h2 class="empty-title">还没有备份记录</h2>` +
        `<p class="empty-text">第一次备份完成后，每次运行的状态、生成的文件与校验结果都会留在这里。</p>` +
        `<button type="button" class="btn btn-primary" data-action="go-overview" data-focus="history-empty-go">${icon("ledger", 16)}<span>前往概览开始备份</span></button>` +
        `</div>`;
    } else if (filtered.length === 0) {
      const label = FILTERS.find((item) => item.id === filter)?.label ?? "";
      body =
        `<div class="empty-state empty-state--filter">` +
        `<span class="empty-seal" aria-hidden="true">${icon("search", 26)}</span>` +
        `<h2 class="empty-title">没有「${escapeHtml(label)}」的记录</h2>` +
        `<p class="empty-text">目前共有 ${entries.length} 条运行记录，但没有符合这个筛选条件的条目。</p>` +
        `<button type="button" class="btn btn-secondary" data-action="clear-filter" data-focus="history-clear-filter">${icon("refresh", 15)}<span>查看全部记录</span></button>` +
        `</div>`;
    } else {
      body =
        `<ol class="history-list">` +
        filtered.map((entry) => renderEntry(entry, entries.indexOf(entry), expanded.has(entry.id))).join("") +
        `</ol>`;
    }

    root.innerHTML =
      `<div class="page page--history">` +
      pageHead({
        index: "卷宗 02",
        label: "HISTORY",
        title: "运行历史",
        lead: "每一次运行都留下记录，成功与失败同样清楚。展开任意一条，查看目标、清理与哈希。",
        actions: refreshBtn,
      }) +
      `<div class="history-toolbar">` +
      `<div class="filter-group" role="group" aria-label="按状态筛选运行历史">` +
      `<span class="filter-label">${icon("search", 14)}<span>状态</span></span>${chips}` +
      `</div>` +
      `<span class="history-total">共 ${entries.length} 条 · 新的在前 · 最多保留 500 条</span>` +
      `</div>` +
      (running
        ? `<p class="history-running">${spinner()}<span>备份正在进行，完成后此列表会自动刷新。</span></p>`
        : "") +
      `<section aria-label="运行记录列表" aria-live="off">${body}</section>` +
      `</div>`;
  };

  const rerender = (): void => {
    const key = captureFocusKey(root);
    render();
    restoreFocusKey(root, key);
  };

  const refresh = async (): Promise<void> => {
    if (refreshing) return;
    refreshing = true;
    rerender();
    try {
      await ctx.reloadBootstrap();
      if (disposed) return;
      ctx.toast("info", "运行历史已刷新。");
    } catch (raw) {
      if (disposed) return;
      const error = normalizeError(raw);
      ctx.toast("error", `刷新失败：${error.message}`);
    } finally {
      if (!disposed) {
        refreshing = false;
        rerender();
      }
    }
  };

  const toggleDetails = (button: HTMLElement): void => {
    const id = button.dataset.entryId ?? "";
    const detailId = button.getAttribute("aria-controls");
    if (!detailId) return;
    const detail = root.querySelector<HTMLElement>(`[id="${detailId}"]`);
    if (!detail) return;
    const open = button.getAttribute("aria-expanded") !== "true";
    button.setAttribute("aria-expanded", open ? "true" : "false");
    button.classList.toggle("is-open", open);
    detail.hidden = !open;
    if (open) expanded.add(id);
    else expanded.delete(id);
    const label = button.querySelector<HTMLElement>(".expand-label");
    if (label) label.textContent = open ? "收起目标与明细" : "展开目标与明细";
  };

  root.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-action]") : null;
    if (!target || !root.contains(target)) return;
    switch (target.dataset.action) {
      case "refresh":
        void refresh();
        break;
      case "filter": {
        const next = target.dataset.filter as HistoryFilter | undefined;
        if (!next || !FILTERS.some((item) => item.id === next) || next === filter) return;
        filter = next;
        rerender();
        break;
      }
      case "clear-filter":
        filter = "all";
        rerender();
        break;
      case "go-overview":
        ctx.navigate("overview");
        break;
      case "toggle-details":
        toggleDetails(target);
        break;
      default:
        break;
    }
  });

  const unsubscribe = ctx.subscribeBackup((state) => {
    if (disposed) return;
    if (state.running !== lastRunning) {
      lastRunning = state.running;
      if (state.running) {
        rerender();
      } else {
        rerender();
      }
    }
  });

  render();

  return () => {
    disposed = true;
    unsubscribe();
  };
}
