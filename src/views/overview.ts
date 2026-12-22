import type { AppContext } from "../context";
import { openDialog } from "../dialog";
import { errorTitle, normalizeError } from "../errors";
import {
  BACKUP_STAGES,
  backupStageVisual,
  escapeHtml,
  formatBytes,
  formatCompactDateTime,
  formatDate,
  formatScheduleSummary,
  formatTime,
  historyStatusVisual,
  triggerLabel,
} from "../format";
import { icon, sourceGlyph } from "../icons";
import { saveSettingsWithConfirmations } from "../save-flow";
import {
  applySettingsResult,
  displaySources,
  getReadiness,
  selectionValue,
  withSourceSelection,
  type ReadinessBlocker,
} from "../settings-model";
import type { AppError, Bootstrap, SourceDescriptor } from "../types";
import { captureFocusKey, errorCode, pageHead, restoreFocusKey, spinner } from "./shared";

function guideActionLabel(blocker: ReadinessBlocker, detecting: boolean): string {
  if (blocker.action === "detect") {
    return detecting ? `${spinner()}<span>检测中…</span>` : `${icon("refresh", 14)}<span>重新检测来源</span>`;
  }
  if (blocker.action === "settings-target") return `${icon("folder", 15)}<span>去设置备份位置</span>`;
  return `${icon("sliders", 15)}<span>去选择备份来源</span>`;
}

function sourceCard(
  source: SourceDescriptor,
  selected: boolean,
  disabled: boolean,
  busy: boolean,
): string {
  const kind = source.kind;
  const isExtra = kind === "pi_default";
  const statusClass = source.available ? "ok" : "off";
  const inclusionClass = selected ? (source.available ? "on" : "warn") : "off";
  const inclusionText = busy
    ? `${spinner()}<span>正在保存…</span>`
    : selected
      ? source.available
        ? "已纳入备份"
        : "已启用 · 本次未找到目录"
      : "未纳入备份";
  const path = source.resolvedPath || "—";
  const switchLabel = `${selected ? "关闭" : "启用"} ${source.label || kind} 来源${source.raw ? "（包含原始记录）" : ""}`;
  return (
    `<article class="source-card${selected ? " is-selected" : ""}${source.available ? "" : " is-unavailable"}${busy ? " is-busy" : ""}" data-kind="${escapeHtml(kind)}">` +
    `<div class="source-head">` +
    `<div class="source-ident">${sourceGlyph(kind)}<div class="source-name-wrap">` +
    `<h3 class="source-name">${escapeHtml(source.label || kind)}</h3>` +
    `<p class="source-hint">${escapeHtml(isExtra ? "附加来源 · 原始会话" : kind === "token_monitor" ? "用量归档 · 白名单" : "原始会话 · 高敏感")}</p>` +
    `</div></div>` +
    `<label class="switch" title="${escapeHtml(switchLabel)}"><input type="checkbox" class="switch-input" role="switch" aria-label="${escapeHtml(switchLabel)}" data-action="toggle-source" data-kind="${escapeHtml(kind)}" data-focus="overview-switch-${escapeHtml(kind)}" ${selected ? "checked" : ""} ${disabled ? "disabled" : ""}><span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span></label>` +
    `</div>` +
    `<div class="source-status">` +
    `<span class="source-pill source-pill--${statusClass}">${icon(source.available ? "check" : "minus", 13)}<span>${source.available ? "可用" : "未找到目录"}</span></span>` +
    `<span class="source-inclusion source-inclusion--${inclusionClass}">${inclusionText}</span>` +
    (isExtra ? `<span class="tag tag--amber">附加</span>` : "") +
    (source.raw ? `<span class="tag tag--raw">敏感 · 原始</span>` : "") +
    `</div>` +
    `<p class="source-desc">${escapeHtml(source.description || "未提供来源说明。")}</p>` +
    `<div class="source-path"><span class="path-label">解析路径</span><code class="mono" title="${escapeHtml(path)}">${escapeHtml(path)}</code></div>` +
    `<dl class="source-stats">` +
    `<div><dt>文件</dt><dd>${source.available ? escapeHtml(String(source.fileCount)) : "—"}</dd></div>` +
    `<div><dt>大小</dt><dd>${source.available ? escapeHtml(formatBytes(source.totalBytes)) : "—"}</dd></div>` +
    `<div><dt>最近修改</dt><dd>${source.available && source.latestModified ? escapeHtml(formatCompactDateTime(source.latestModified)) : "—"}</dd></div>` +
    `</dl>` +
    (source.note
      ? `<p class="source-note">${icon("info", 13)}<span>${escapeHtml(source.note)}</span></p>`
      : "") +
    `</article>`
  );
}

function ledgerStrip(bootstrap: Bootstrap): string {
  const { summary, schedule, settings } = bootstrap;
  const last = summary.lastRun;

  let lastValue = "尚未运行";
  let lastTone = "neutral";
  let lastIcon = "clock";
  let lastSub = "手动开始第一次备份";
  if (last) {
    const visual = historyStatusVisual(last.status);
    lastValue = visual.label;
    lastTone = visual.tone;
    lastIcon = visual.icon;
    lastSub = `${formatDate(last.finishedAt)} ${formatTime(last.finishedAt)} · ${triggerLabel(last.trigger)}`;
  }

  let successValue = "尚无记录";
  let successTone = "neutral";
  let successSub = "成功完成后会记录在这里";
  if (summary.lastSuccessAt) {
    successValue = formatDate(summary.lastSuccessAt);
    successTone = "ok";
    successSub = `${formatTime(summary.lastSuccessAt)} · 最近一次成功运行`;
  }

  let nextValue = "未安排";
  let nextTone = "neutral";
  let nextSub = "定时备份未启用 · 可在设置中开启";
  if (schedule.enabled) {
    nextTone = schedule.registered ? "normal" : "warn";
    if (schedule.nextRunAt) {
      nextValue = formatDate(schedule.nextRunAt);
      nextSub = `${formatTime(schedule.nextRunAt)} · ${formatScheduleSummary(settings.schedule.frequency)}`;
    } else {
      nextValue = "未就绪";
      nextSub = schedule.detail ? `计划任务尚未就绪：${schedule.detail}` : "计划任务尚未注册";
    }
  }

  const retentionValue = formatBytes(summary.archiveBytes);
  const retention = settings.retention;
  let limitText = "不自动清理旧归档";
  if (retention.maxCount !== null && retention.maxTotalBytes !== null) {
    limitText = `上限 ${retention.maxCount} 份 / ${formatBytes(retention.maxTotalBytes)}`;
  } else if (retention.maxCount !== null) {
    limitText = `上限 ${retention.maxCount} 份`;
  } else if (retention.maxTotalBytes !== null) {
    limitText = `上限 ${formatBytes(retention.maxTotalBytes)}`;
  }
  const retentionSub = `${summary.archiveCount} 份归档 · ${limitText}`;
  const retentionTone = summary.latestOverLimit ? "warn" : "normal";

  const cell = (
    index: string,
    label: string,
    value: string,
    sub: string,
    tone: string,
    iconName?: string,
  ): string =>
    `<div class="ledger-cell">` +
    `<p class="ledger-label"><span class="ledger-index">${index}</span><span>${label}</span></p>` +
    `<p class="ledger-value ledger-value--${tone}">${iconName ? icon(iconName, 18) : ""}<span>${escapeHtml(value)}</span></p>` +
    `<p class="ledger-sub">${escapeHtml(sub)}</p>` +
    `</div>`;

  return (
    `<section class="ledger-strip" aria-label="档案状态摘要">` +
    cell("01", "最近结果", lastValue, lastSub, lastTone, lastIcon) +
    cell("02", "上次成功", successValue, successSub, successTone, successTone === "ok" ? "shield-check" : "shield") +
    cell("03", "下次计划", nextValue, nextSub, nextTone, "clock") +
    cell("04", "本地保留占用", retentionValue, retentionSub, retentionTone, "archive") +
    `</section>`
  );
}

export function mountOverview(root: HTMLElement, ctx: AppContext): () => void {
  let disposed = false;
  let busyKind: string | null = null;
  let detecting = false;
  let toggleError: AppError | null = null;

  const progressHtml = (): string => {
    const state = ctx.getBackupState();
    if (!state.running && !state.error) return "";
    if (!state.running && state.error) {
      const error = state.error;
      return (
        `<section class="backup-progress backup-progress--error" role="alert" aria-label="备份未完成">` +
        `<div class="progress-error-head">${icon("alert-circle", 20)}<div><p class="progress-kicker">操作未完成</p><p class="progress-error-title">${escapeHtml(errorTitle(error.code))}</p></div>${errorCode(error)}</div>` +
        `<p class="progress-error-text">${escapeHtml(error.message)}</p>` +
        `<p class="progress-error-hint">本次没有生成新的归档。根据上面的提示处理后，可以再次点击「立即备份」。</p>` +
        `</section>`
      );
    }

    const progress = state.progress;
    const stageName = progress?.stage ?? "";
    const isDone = stageName === "done";
    const isSkipped = stageName === "skipped";
    const progressSettings = ctx.getBootstrap().settings;
    const hasLocalTarget = progressSettings.backupDir.trim().length > 0;
    const webdavEnabled = progressSettings.webdav.enabled;
    const stages = BACKUP_STAGES.filter((stage) => {
      if (stage.requires === "local") return hasLocalTarget;
      if (stage.requires === "webdav") return webdavEnabled;
      return true;
    });
    // 后端的 done 也可能表示“定时跳过”或“构建失败”；按消息区分最终状态，避免误报完成。
    const doneMessage = isDone ? (progress?.message ?? "") : "";
    const doneSkipped = /已跳过/.test(doneMessage);
    const doneFailed = /^备份失败/.test(doneMessage);
    const effectiveSkipped = isSkipped || doneSkipped;
    const stageIndex = stages.findIndex((stage) => stage.stage === stageName);
    const fallback = progress && !isDone && !isSkipped ? backupStageVisual(stageName) : null;
    const currentLabel = doneFailed
      ? "备份失败"
      : effectiveSkipped
        ? "内容未变化，已跳过"
        : isDone
          ? "备份完成"
          : progress
            ? stageIndex >= 0
              ? (stages[stageIndex]?.label ?? "处理中")
              : (fallback?.label ?? "处理中")
            : "准备开始";

    const hasCount = Boolean(progress && progress.current !== null && progress.total !== null && progress.total > 0);
    let percent: number | null = null;
    if (hasCount && progress) {
      percent = Math.max(0, Math.min(100, Math.round(((progress.current ?? 0) / (progress.total ?? 1)) * 100)));
    }
    const complete = isDone || isSkipped;
    const indeterminate = !complete && percent === null;

    let countText = "";
    if (hasCount && progress) {
      countText = `<strong>${escapeHtml(String(progress.current))}</strong> / ${escapeHtml(String(progress.total))} 个文件`;
    } else if (!complete && stageIndex >= 0) {
      countText = `阶段 ${stageIndex + 1} / ${stages.length}`;
    }

    const stepper = stages
      .map((stage, index) => {
        let cls = "is-pending";
        if (complete) cls = "is-done";
        else if (index < stageIndex) cls = "is-done";
        else if (index === stageIndex) cls = "is-active";
        const node = cls === "is-done" ? icon("check", 12) : icon(stage.icon, 13);
        return `<li class="stage-item ${cls}"><span class="stage-node" aria-hidden="true">${node}</span><span class="stage-text">${escapeHtml(stage.label)}</span></li>`;
      })
      .join("");

    const barWidthStyle = complete ? ` style="width:100%"` : percent !== null ? ` style="width:${percent}%"` : "";
    return (
      `<section class="backup-progress${doneFailed ? " backup-progress--failed" : ""}" role="group" aria-label="备份进度" aria-busy="true">` +
      `<div class="progress-top">` +
      `<div class="progress-heading">${complete ? icon(doneFailed ? "alert-circle" : "check-circle", 19) : spinner()}<span class="progress-stage">${escapeHtml(currentLabel)}</span><span class="progress-message">${escapeHtml(progress?.message ?? "正在准备开始备份…")}</span></div>` +
      (countText ? `<span class="progress-count">${countText}</span>` : "") +
      `</div>` +
      `<div class="progress-bar${indeterminate ? " is-indeterminate" : ""}" role="progressbar" aria-label="当前阶段进度" aria-valuemin="0" aria-valuemax="100"${percent !== null && !complete ? ` aria-valuenow="${percent}"` : ""}>` +
      `<span class="progress-fill${indeterminate ? " progress-fill--indeterminate" : ""}"${indeterminate ? "" : barWidthStyle}></span>` +
      `</div>` +
      `<ol class="stage-track" aria-label="备份阶段">${stepper}</ol>` +
      `<p class="progress-note">${icon("info", 14)}<span>首版不支持中途取消；请保持应用开启，完成后结果会自动更新。</span></p>` +
      `</section>`
    );
  };

  const pageHtml = (): string => {
    const bootstrap = ctx.getBootstrap();
    const state = ctx.getBackupState();
    const running = state.running;
    const readiness = getReadiness(bootstrap);
    const sources = displaySources(bootstrap.sources);
    const selectedVisible = sources.filter((source) => selectionValue(bootstrap.settings.sources, source.kind)).length;
    const canRun = readiness.ready && !running;

    const ctaDisabled = !canRun;
    const ctaTitle = running ? "备份正在进行" : readiness.ready ? "" : "请先完成下方引导";
    const cta =
      `<div class="overview-cta">` +
      `<button type="button" class="btn btn-primary btn-lg" data-action="run-backup" data-focus="overview-run"${ctaDisabled ? " disabled" : ""}${running ? ' aria-busy="true"' : ""}${ctaTitle ? ` title="${escapeHtml(ctaTitle)}"` : ""}>` +
      (running ? `${spinner()}<span>正在备份…</span>` : `${icon("archive", 18)}<span>立即备份</span>`) +
      `</button>` +
      `<span class="cta-hint">${running ? "正在生成并校验归档，完成后自动刷新" : readiness.ready ? "手动运行 · 强制新建完整快照" : "完成下方引导后即可开始"}</span>` +
      `</div>`;

    const guide = readiness.ready
      ? ""
      : `<section class="overview-guide" aria-label="开始备份前的准备">` +
        `<div class="guide-head"><span class="guide-mark" aria-hidden="true">${icon("info", 18)}</span><div><h2 class="guide-title">再准备一步，就可以开始备份</h2><p class="guide-text">你的设置还没有完成。按下面的提示补齐后，这里的「立即备份」就可以使用了。</p></div></div>` +
        `<ul class="guide-list">` +
        readiness.blockers
          .map((blocker) => {
            const actionAttr =
              blocker.action === "detect"
                ? `data-action="detect-sources" data-focus="overview-guide-detect"`
                : `data-action="goto-settings" data-anchor="${blocker.action === "settings-target" ? "settings-target" : "settings-sources"}" data-focus="overview-guide-${blocker.action}"`;
            const busy = blocker.action === "detect" && detecting;
            return (
              `<li class="guide-item"><div class="guide-item-text"><p class="guide-item-title">${escapeHtml(blocker.title)}</p><p class="guide-item-desc">${escapeHtml(blocker.text)}</p></div>` +
              `<button type="button" class="btn btn-secondary btn-sm" ${actionAttr}${busy ? ' aria-busy="true"' : ""}>${guideActionLabel(blocker, busy)}</button></li>`
            );
          })
          .join("") +
        `</ul>` +
        `</section>`;

    const risk =
      `<section class="risk-banner" aria-label="明文备份提示">` +
      `<span class="risk-icon" aria-hidden="true">${icon("shield-alert", 20)}</span>` +
      `<div class="risk-copy">` +
      `<p class="risk-title">明文备份提示</p>` +
      `<p class="risk-text">备份包是<strong>未加密的 ZIP</strong>，包含完整用量记录与（若开启的）原始对话。请只保存在可信的本机位置，不要放进公开同步的云盘；原始记录默认禁止上传 WebDAV。</p>` +
      `</div>` +
      `<span class="risk-tag">未加密 ZIP</span>` +
      `</section>`;

    const grid =
      sources.length === 0
        ? `<div class="empty-state empty-state--inline">` +
          `<span class="empty-seal" aria-hidden="true">${icon("search", 26)}</span>` +
          `<h3 class="empty-title">没有检测到任何来源</h3>` +
          `<p class="empty-text">点击重新检测，或确认本机是否安装过 Token Monitor、Pi 或 dsh。</p>` +
          `<button type="button" class="btn btn-secondary btn-sm" data-action="detect-sources" data-focus="overview-source-detect">${detecting ? spinner() : icon("refresh", 14)}<span>${detecting ? "检测中…" : "重新检测来源"}</span></button>` +
          `</div>`
        : `<div class="source-grid${sources.length >= 4 ? " source-grid--quad" : ""}" aria-busy="${busyKind !== null ? "true" : "false"}">` +
          sources
            .map((source) => {
              const selected = selectionValue(bootstrap.settings.sources, source.kind);
              const busy = busyKind === source.kind;
              const disabled = busyKind !== null || running || (!source.available && !selected);
              return sourceCard(source, selected, disabled, busy);
            })
            .join("") +
          `</div>`;

    const extraWarnings: string[] = [];
    if (bootstrap.schedule.enabled && !bootstrap.schedule.registered) {
      extraWarnings.push(
        `计划任务尚未就绪：${bootstrap.schedule.detail ?? "任务计划程序中没有找到已注册的任务。"}`,
      );
    }
    extraWarnings.push(...bootstrap.warnings);

    const alerts: string[] = [];
    if (bootstrap.summary.latestOverLimit) {
      alerts.push(
        `<p class="overview-alert">${icon("alert-triangle", 16)}<span>最新一份归档超过总大小上限，按保留策略已保留。下次运行会继续清理更旧的归档。</span></p>`,
      );
    }
    for (const warning of extraWarnings) {
      alerts.push(`<p class="overview-alert">${icon("alert-triangle", 16)}<span>${escapeHtml(warning)}</span></p>`);
    }

    return (
      `<div class="page page--overview">` +
      pageHead({
        index: "卷宗 01",
        label: "OVERVIEW",
        title: "概览",
        lead: "你的 AI 记录，安静地收进本地档案。看清最近一次备份、已选来源与下一次计划。",
        actions: cta,
      }) +
      risk +
      `<div id="backup-progress-host">${progressHtml()}</div>` +
      guide +
      ledgerStrip(bootstrap) +
      (alerts.length > 0 ? `<div class="overview-alerts" aria-label="提醒">${alerts.join("")}</div>` : "") +
      `<div class="section-head">` +
      `<div class="section-head-left"><span class="section-num">01</span><h2 class="section-title">备份来源</h2></div>` +
      `<span class="section-meta">${sources.length} 个来源 · 已选择 ${selectedVisible} 个 · 白名单只读扫描</span>` +
      `</div>` +
      (toggleError
        ? `<div class="inline-alert inline-alert--danger overview-toggle-error" role="alert">${icon("alert-circle", 18)}<div class="inline-alert-content"><p class="inline-alert-title">未能保存来源设置</p><p class="inline-alert-text">${escapeHtml(toggleError.message)} ${errorCode(toggleError)}</p></div></div>`
        : "") +
      grid +
      `<p class="overview-footnote">${icon("lock", 14)}<span>来源只按白名单读取；凭据、应用设置与缓存不会进入备份。切换来源会立即保存，开启原始记录或涉及云端时仍会先请你确认。</span></p>` +
      `</div>`
    );
  };

  const renderAll = (focusKey?: string): void => {
    if (disposed) return;
    const captured = focusKey ? null : captureFocusKey(root);
    root.innerHTML = pageHtml();
    restoreFocusKey(root, focusKey ?? captured);
  };

  const paintProgress = (): void => {
    if (disposed) return;
    const host = root.querySelector<HTMLElement>("#backup-progress-host");
    if (host) host.innerHTML = progressHtml();
  };

  const toggleSource = async (kind: string, desired: boolean): Promise<void> => {
    if (busyKind !== null || ctx.getBackupState().running || detecting) return;
    const before = ctx.getBootstrap();
    const descriptor = before.sources.find((source) => source.kind === kind);
    if (!descriptor) return;
    if (!descriptor.available && !descriptor.selected && desired) return;
    const nextSettings = withSourceSelection(before.settings, kind, desired);
    const displayName = descriptor.label || kind;

    busyKind = kind;
    toggleError = null;
    renderAll(`overview-switch-${kind}`);

    try {
      const outcome = await saveSettingsWithConfirmations({
        request: {
          settings: nextSettings,
          confirmRawLocal: false,
          confirmWebdav: false,
          confirmRawWebdav: false,
        },
        save: (request) => ctx.api.saveSettings(request),
        confirm: (spec) => openDialog(spec),
      });
      if (disposed) return;
      busyKind = null;
      if (outcome.status === "saved") {
        ctx.setBootstrap(applySettingsResult(ctx.getBootstrap(), outcome.result));
        toggleError = null;
        if (outcome.result.warnings.length > 0) {
          ctx.toast("warning", `已保存，但有提醒：${outcome.result.warnings[0]}`);
        } else {
          ctx.toast("success", desired ? `已启用「${displayName}」，备份来源设置已保存。` : `已关闭「${displayName}」，备份来源设置已保存。`);
        }
      } else if (outcome.status === "cancelled") {
        toggleError = null;
        ctx.toast("info", `已取消，本次不会更改「${displayName}」的来源设置。`);
      } else {
        toggleError = outcome.error;
        ctx.toast("error", `未能保存来源设置：${outcome.error.message}`);
      }
    } catch (raw) {
      if (disposed) return;
      busyKind = null;
      const error = normalizeError(raw);
      toggleError = error;
      ctx.toast("error", `未能保存来源设置：${error.message}`);
    } finally {
      if (!disposed) {
        busyKind = null;
        renderAll(`overview-switch-${kind}`);
      }
    }
  };

  const detectSources = async (): Promise<void> => {
    if (detecting) return;
    detecting = true;
    toggleError = null;
    renderAll("overview-run");
    try {
      const sources = await ctx.api.detectSources();
      if (disposed) return;
      ctx.setBootstrap({ ...ctx.getBootstrap(), sources });
      const available = sources.filter((source) => source.available).length;
      ctx.toast("info", `已重新检测来源：${sources.length} 个中 ${available} 个可用。`);
    } catch (raw) {
      if (disposed) return;
      const error = normalizeError(raw);
      ctx.toast("error", `检测来源失败：${error.message}`);
    } finally {
      if (!disposed) {
        detecting = false;
        renderAll("overview-run");
      }
    }
  };

  root.addEventListener("change", (event) => {
    const input = event.target instanceof HTMLInputElement && event.target.dataset.action === "toggle-source" ? event.target : null;
    if (!input) return;
    const kind = input.dataset.kind;
    if (!kind) return;
    void toggleSource(kind, input.checked);
  });

  root.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const trigger = event.target.closest<HTMLElement>("[data-action]");
    if (!trigger || !root.contains(trigger)) return;
    const action = trigger.dataset.action;
    if (action === "run-backup") {
      if (!getReadiness(ctx.getBootstrap()).ready || ctx.getBackupState().running || busyKind !== null) return;
      void ctx.startBackup();
    } else if (action === "goto-settings") {
      const anchor = trigger.dataset.anchor === "settings-target" ? "settings-target" : "settings-sources";
      ctx.navigate("settings", { anchor });
    } else if (action === "detect-sources") {
      void detectSources();
    }
  });

  let lastRunning = ctx.getBackupState().running;
  let lastError = ctx.getBackupState().error;
  const unsubscribe = ctx.subscribeBackup((state) => {
    if (disposed) return;
    if (state.running !== lastRunning) {
      lastRunning = state.running;
      lastError = state.error;
      renderAll();
      return;
    }
    if (state.error !== lastError) {
      lastError = state.error;
    }
    paintProgress();
  });

  renderAll();

  return () => {
    disposed = true;
    unsubscribe();
  };
}
