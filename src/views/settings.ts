import type { AppContext } from "../context";
import { openDialog } from "../dialog";
import { errorTitle, normalizeError } from "../errors";
import { escapeHtml, formatBytes, formatDateTime, formatDuration, formatScheduleSummary, sourceKindLabel } from "../format";
import { icon, sourceGlyph } from "../icons";
import { saveSettingsWithConfirmations } from "../save-flow";
import {
  applySettingsResult,
  cloneDraft,
  convertDraftSizeUnit,
  draftFromSettings,
  draftToSettings,
  draftsEqual,
  selectionKeyForKind,
  selectionValue,
  validateDraft,
  type DraftField,
  type SettingsDraft,
} from "../settings-model";
import type { AppError, Bootstrap, Settings, SourceDescriptor, WebDavTestReport } from "../types";
import { captureFocusKey, errorCode, pageHead, restoreFocusKey, spinner } from "./shared";

const FIELD_INPUT_IDS: Record<DraftField, string> = {
  maxCount: "settings-max-count",
  maxBytes: "settings-max-bytes",
  everyHours: "settings-every-hours",
  everyDays: "settings-every-days",
  hour: "settings-hour",
  minute: "settings-minute",
  url: "settings-webdav-url",
  username: "settings-webdav-username",
  remoteDir: "settings-remote-dir",
};

const INPUT_ERROR_KEY: Partial<Record<string, DraftField>> = {
  maxCount: "maxCount",
  maxBytesAmount: "maxBytes",
  everyHours: "everyHours",
  everyDays: "everyDays",
  hour: "hour",
  minute: "minute",
  webdavUrl: "url",
  webdavUsername: "username",
  remoteDir: "remoteDir",
};

const WEBDAV_INPUT_FIELDS = new Set(["webdavUrl", "webdavUsername", "remoteDir"]);

type Errors = Partial<Record<DraftField, string>>;
type PasswordBusy = "save" | "clear" | "test" | null;

function fieldErrorHtml(errors: Errors, field: DraftField): string {
  const message = errors[field];
  if (!message) return "";
  return `<p class="field-error" id="err-${field}" role="alert">${icon("alert-circle", 13)}<span>${escapeHtml(message)}</span></p>`;
}

function ariaInvalid(errors: Errors, field: DraftField): string {
  return errors[field] ? ` aria-invalid="true" aria-describedby="err-${field}"` : "";
}

function fallbackDescriptor(bootstrap: Bootstrap, kind: string): SourceDescriptor {
  return {
    kind,
    label: sourceKindLabel(kind),
    description: "当前没有检测到该来源的目录。它可能尚未安装或从未运行。",
    available: false,
    resolvedPath: "—",
    portablePath: "",
    fileCount: 0,
    totalBytes: 0,
    latestModified: null,
    selected: selectionValue(bootstrap.settings.sources, kind),
    raw: kind !== "token_monitor",
    isExtraPi: kind === "pi_default",
    includedFiles: [],
    note: null,
  };
}

/** 设置页需要列出基础三来源（缺失时给出不可用占位），pi_default 仅检测到或已选中时出现。 */
function settingsSourceRows(bootstrap: Bootstrap): SourceDescriptor[] {
  const found = new Map(bootstrap.sources.map((source) => [source.kind, source]));
  const rows: SourceDescriptor[] = [];
  for (const kind of ["token_monitor", "pi", "dsh"]) {
    rows.push(found.get(kind) ?? fallbackDescriptor(bootstrap, kind));
  }
  const extra = found.get("pi_default");
  if (extra && (extra.available || extra.isExtraPi || selectionValue(bootstrap.settings.sources, "pi_default"))) {
    rows.push(extra);
  } else if (selectionValue(bootstrap.settings.sources, "pi_default")) {
    rows.push(extra ?? fallbackDescriptor(bootstrap, "pi_default"));
  }
  return rows;
}

export function mountSettings(root: HTMLElement, ctx: AppContext): () => void {
  let disposed = false;
  let saved: Settings = ctx.getBootstrap().settings;
  let draft: SettingsDraft = draftFromSettings(saved);
  let baseline: SettingsDraft = cloneDraft(draft);
  let errors: Errors = {};
  let formError: AppError | null = null;
  let saveWarnings: string[] = [];
  let saving = false;
  let passwordError: string | null = null;
  let passwordBusy: PasswordBusy = null;
  let passwordMessage: { ok: boolean; text: string } | null = null;
  let testReport: WebDavTestReport | null = null;
  let testError: AppError | null = null;
  let pickingFolder = false;

  const isDirty = (): boolean => !draftsEqual(draft, baseline);

  const sourceMetaText = (): string => {
    const rows = settingsSourceRows(ctx.getBootstrap());
    const selected = rows.filter((source) => selectionValue(draft.sources, source.kind)).length;
    return `已开启 ${selected} / ${rows.length} 个来源`;
  };

  const testResultHtml = (): string => {
    if (testError) {
      return (
        `<div class="inline-alert inline-alert--danger" role="alert">${icon("alert-triangle", 18)}<div class="inline-alert-content">` +
        `<p class="inline-alert-title">测试连接未能完成</p><p class="inline-alert-text">${escapeHtml(testError.message)}</p>` +
        `<p class="inline-alert-code">${errorCode(testError)}</p></div></div>`
      );
    }
    if (!testReport) return "";
    const report = testReport;
    return (
      `<div class="test-result test-result--${report.ok ? "ok" : "fail"}" role="status">` +
      `${icon(report.ok ? "check-circle" : "alert-circle", 19)}` +
      `<div><p class="test-result-title">${report.ok ? "连接成功" : "连接未成功"}</p>` +
      `<p class="test-result-text">${escapeHtml(report.message)}</p>` +
      `<p class="test-result-meta">耗时 ${escapeHtml(formatDuration(report.elapsedMs))}${report.remoteDirectoryCreated ? " · 已创建远程目录" : ""}</p></div>` +
      `</div>`
    );
  };

  const saveBarInner = (): string => {
    const dirty = isDirty();
    const statusClass = saving ? "busy" : dirty ? "dirty" : "clean";
    const statusText = saving
      ? "正在保存更改…"
      : dirty
        ? "有未保存的更改"
        : saveWarnings.length > 0
          ? "已保存 · 请查看提醒"
          : "所有更改已保存";
    const statusIcon = saving
      ? spinner()
      : dirty
        ? `<span class="status-dot status-dot--amber" aria-hidden="true"></span>`
        : icon("check-circle", 16);
    return (
      `<div class="save-status save-status--${statusClass}" id="settings-save-status" tabindex="-1" data-focus="settings-save-status">${statusIcon}<span>${escapeHtml(statusText)}</span></div>` +
      `<div class="save-actions">` +
      `<button type="button" class="btn btn-secondary" data-action="reset-settings" data-focus="settings-reset"${saving || !dirty ? " disabled" : ""}>${icon("refresh", 15)}<span>还原更改</span></button>` +
      `<button type="button" class="btn btn-primary" data-action="save-settings" data-focus="settings-save"${saving || !dirty ? " disabled" : ""}${saving ? ' aria-busy="true"' : ""}>${saving ? spinner() : icon("check", 16)}<span>${saving ? "正在保存…" : "保存设置"}</span></button>` +
      `</div>`
    );
  };

  const renderSourceOptions = (bootstrap: Bootstrap): string => {
    const rows = settingsSourceRows(bootstrap);
    const locked = saving;
    return (
      `<div class="option-list" role="group" aria-label="选择要备份的来源">` +
      rows
        .map((source) => {
          const key = selectionKeyForKind(source.kind);
          if (!key) return "";
          const selected = Boolean(draft.sources[key]);
          const disabled = locked || (!source.available && !selected);
          const inputId = `settings-source-${source.kind}`;
          const switchLabel = `备份 ${source.label || source.kind}${source.raw ? "（原始会话）" : ""}`;
          const meta = source.available
            ? `${source.fileCount} 个文件 · ${formatBytes(source.totalBytes)} · ${source.resolvedPath}`
            : selected
              ? "未检测到目录。它当前仍被开启，但本次无法读取；建议关闭或稍后重新检测。"
              : "未检测到目录。找到该来源后才可开启。";
          const tag = source.raw
            ? `<span class="tag tag--raw">原始会话 · 高敏感</span>`
            : `<span class="tag tag--moss">用量归档 · 白名单</span>`;
          return (
            `<div class="option-row${selected ? " is-on" : ""}${source.available ? "" : " is-unavailable"}">` +
            `${sourceGlyph(source.kind)}` +
            `<div class="option-text">` +
            `<div class="option-title-line"><label class="option-name" for="${escapeHtml(inputId)}">${escapeHtml(source.label || sourceKindLabel(source.kind))}</label>${tag}${source.isExtraPi ? `<span class="tag tag--amber">附加来源</span>` : ""}${!source.available ? `<span class="tag tag--neutral">不可用</span>` : ""}</div>` +
            `<p class="option-desc">${escapeHtml(source.description || "")}</p>` +
            `<p class="option-meta${source.available ? "" : " option-meta--off"}">${escapeHtml(meta)}</p>` +
            `</div>` +
            `<label class="switch" title="${escapeHtml(switchLabel)}"><input type="checkbox" class="switch-input" role="switch" id="${escapeHtml(inputId)}" data-setting="source" data-kind="${escapeHtml(source.kind)}" data-focus="${escapeHtml(inputId)}" aria-label="${escapeHtml(switchLabel)}"${selected ? " checked" : ""}${disabled ? " disabled" : ""}><span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span></label>` +
            `</div>`
          );
        })
        .join("") +
      `</div>`
    );
  };

  const sourcesSection = (bootstrap: Bootstrap): string =>
    `<section class="settings-section" id="settings-sources" aria-labelledby="settings-sources-title">` +
    `<header class="settings-head"><span class="section-num">01</span><div><h2 class="settings-title" id="settings-sources-title">备份内容</h2><p class="settings-desc">选择哪些来源进入快照。只按白名单读取：Token Monitor 的五个用量归档文件，以及 Pi / dsh 的会话文件；绝不包含凭据、设置或缓存。</p></div><span class="settings-meta" id="settings-sources-meta">${escapeHtml(sourceMetaText())}</span></header>` +
    `<div class="settings-body">${renderSourceOptions(bootstrap)}` +
    `<p class="field-help field-help--top">${icon("shield", 14)}<span>用量归档与原始会话性质不同：首次开启任一原始来源并保存时，需要额外确认。原始会话包含完整对话、代码与工具输出。</span></p>` +
    `</div></section>`;

  const targetSection = (bootstrap: Bootstrap): string => {
    const locked = saving;
    return (
      `<section class="settings-section" id="settings-target" aria-labelledby="settings-target-title">` +
      `<header class="settings-head"><span class="section-num">02</span><div><h2 class="settings-title" id="settings-target-title">本地备份目录</h2><p class="settings-desc">ZIP 快照与清单保存在这里。请选择你信任的本机位置；如果目录被云盘同步，归档也会随之同步到云端。</p></div></header>` +
      `<div class="settings-body">` +
      `<div class="field"><label class="field-label" for="settings-backup-dir">备份保存到</label>` +
      `<div class="input-row"><input class="input mono" type="text" id="settings-backup-dir" data-field="backupDir" data-focus="settings-backup-dir" value="${escapeHtml(draft.backupDir)}" placeholder="尚未选择本地备份目录" autocomplete="off" spellcheck="false"${locked ? " disabled" : ""}>` +
      `<button type="button" class="btn btn-secondary" data-action="pick-backup-dir" data-focus="settings-pick-dir"${locked ? " disabled" : ""}>${icon("folder", 16)}<span>选择目录</span></button></div>` +
      `<p class="field-help">${icon("info", 14)}<span>备份目录不能位于所选来源的目录内部。归档是未加密的 ZIP，不要选公开共享或自动同步的位置。${bootstrap.summary.backupDirConfigured ? "" : " 也可以只用 WebDAV 作为目标。"}</span></p>` +
      `</div></div></section>`
    );
  };

  const scheduleSection = (bootstrap: Bootstrap): string => {
    const locked = saving || !draft.scheduleEnabled;
    const days = draft.scheduleMode === "every_days";
    const savedSchedule = bootstrap.schedule;
    const tone = !savedSchedule.enabled ? "off" : savedSchedule.registered ? "ok" : "warn";
    let statusText: string;
    if (!savedSchedule.enabled) {
      statusText = "当前生效：未启用。保存后由 Windows 任务计划程序按需运行。";
    } else if (savedSchedule.registered) {
      statusText = `当前生效：已注册计划任务${savedSchedule.nextRunAt ? ` · 下次运行 ${formatDateTime(savedSchedule.nextRunAt)}` : ""}`;
    } else {
      statusText = `当前生效：计划任务尚未就绪${savedSchedule.detail ? `：${savedSchedule.detail}` : "。"} `;
    }
    const dis = locked ? " disabled" : "";
    const disabledAll = saving ? " disabled" : "";

    const mini = (field: DraftField, id: string, label: string, value: string, unit: string, inputMode: string): string =>
      `<div class="mini-field"><label class="field-label" for="${id}">${field === "everyHours" || field === "everyDays" ? label : label}</label>` +
      `<div class="field-unit"><input class="input mono" type="text" inputmode="${inputMode}" autocomplete="off" id="${id}" data-field="${field}" data-focus="${id}" value="${escapeHtml(value)}"${dis}${ariaInvalid(errors, field)}><span class="unit">${escapeHtml(unit)}</span></div>` +
      `${fieldErrorHtml(errors, field)}</div>`;

    const controls = !draft.scheduleEnabled
      ? `<p class="field-help field-help--panel">${icon("clock", 14)}<span>保存并启用后，Windows 计划任务会在后台运行备份，无需保持此窗口打开。错过的计划在下次可用时只补跑一次。</span></p>`
      : `<div class="sched-controls">` +
        `<div class="segmented" role="radiogroup" aria-label="定时频率">` +
        `<label class="segment"><input type="radio" name="settings-schedule-mode" value="every_days" data-setting="scheduleMode" data-focus="settings-schedule-mode-every_days"${days ? " checked" : ""}${disabledAll}><span class="segment-face">${icon("clock", 14)}<span>每天 / 按天</span></span></label>` +
        `<label class="segment"><input type="radio" name="settings-schedule-mode" value="every_hours" data-setting="scheduleMode" data-focus="settings-schedule-mode-every_hours"${!days ? " checked" : ""}${disabledAll}><span class="segment-face">${icon("refresh", 14)}<span>按小时间隔</span></span></label>` +
        `</div>` +
        (days
          ? `<div class="mini-fields">${mini("everyDays", "settings-every-days", "间隔 · 每几天", draft.everyDays, "天", "numeric")}${mini("hour", "settings-hour", "小时（0–23）", draft.hour, "时", "numeric")}${mini("minute", "settings-minute", "分钟（0–59）", draft.minute, "分", "numeric")}</div>` +
            `<p class="field-help">${icon("info", 14)}<span>按本机时间运行。例如「每隔 1 天 · 09 时 00 分」就是每天 09:00 备份一次。</span></p>`
          : `<div class="mini-fields">${mini("everyHours", "settings-every-hours", "间隔（1–23）", draft.everyHours, "小时", "numeric")}</div>` +
            `<p class="field-help">${icon("info", 14)}<span>从保存时刻起，每隔指定小时数运行一次（1–23 小时）。</span></p>`) +
        `</div>`;

    return (
      `<section class="settings-section" id="settings-schedule" aria-labelledby="settings-schedule-title">` +
      `<header class="settings-head"><span class="section-num">03</span><div><h2 class="settings-title" id="settings-schedule-title">定时备份</h2><p class="settings-desc">默认关闭。保存后由 Windows 任务计划程序在后台触发；内容没有变化时会跳过，不新增归档。</p></div></header>` +
      `<div class="settings-body">` +
      `<div class="sched-status sched-status--${tone}">${icon(tone === "ok" ? "check-circle" : tone === "warn" ? "alert-triangle" : "clock", 15)}<span>${escapeHtml(statusText)}</span></div>` +
      `<div class="control-panel">` +
      `<div class="setting-switch-row"><div><label class="switch-label" for="settings-schedule-enabled">启用定时备份</label><p class="field-help">启用后会在你的 Windows 账户下注册名为「AI Usage Backup」的计划任务。需要登录账户，且不要求保持本窗口打开。</p></div>` +
      `<label class="switch"><input type="checkbox" class="switch-input" role="switch" id="settings-schedule-enabled" data-setting="scheduleEnabled" data-focus="settings-schedule-enabled"${draft.scheduleEnabled ? " checked" : ""}${saving ? " disabled" : ""}><span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span></label></div>` +
      controls +
      `</div>` +
      `<p class="field-help field-help--top">最近的计划时间：${escapeHtml(formatScheduleSummary(draft.scheduleEnabled ? (days ? { mode: "every_days", every: Number(draft.everyDays) || 1, hour: Number(draft.hour) || 0, minute: Number(draft.minute) || 0 } : { mode: "every_hours", every: Number(draft.everyHours) || 1 }) : saved.schedule.frequency))}${saving ? "" : "（草稿）"}。计划任务发生变化时，保存会同步注册或更新。</p>` +
      `</div></section>`
    );
  };

  const retentionSection = (bootstrap: Bootstrap): string => {
    const locked = saving;
    const countDisabled = locked || !draft.maxCountEnabled;
    const bytesDisabled = locked || !draft.maxBytesEnabled;
    return (
      `<section class="settings-section" id="settings-retention" aria-labelledby="settings-retention-title">` +
      `<header class="settings-head"><span class="section-num">04</span><div><h2 class="settings-title" id="settings-retention-title">保留策略</h2><p class="settings-desc">限制本地保留的归档份数或总大小。两项可以分别启用，也可以都不启用。</p></div></header>` +
      `<div class="settings-body">` +
      `<div class="control-panel retention-panel">` +
      `<div class="retention-row">` +
      `<label class="check-line" for="settings-max-count-enabled"><input type="checkbox" id="settings-max-count-enabled" data-setting="maxCountEnabled" data-focus="settings-max-count-enabled"${draft.maxCountEnabled ? " checked" : ""}${locked ? " disabled" : ""}><span>限制保留份数</span></label>` +
      `<div class="retention-input"><div class="field-unit field-unit--short"><input class="input mono" type="text" inputmode="numeric" autocomplete="off" id="settings-max-count" data-field="maxCount" data-focus="settings-max-count" value="${escapeHtml(draft.maxCount)}" placeholder="5"${countDisabled ? " disabled" : ""}${ariaInvalid(errors, "maxCount")}><span class="unit">份</span></div>${fieldErrorHtml(errors, "maxCount")}</div>` +
      `</div>` +
      `<div class="retention-row">` +
      `<label class="check-line" for="settings-max-bytes-enabled"><input type="checkbox" id="settings-max-bytes-enabled" data-setting="maxBytesEnabled" data-focus="settings-max-bytes-enabled"${draft.maxBytesEnabled ? " checked" : ""}${locked ? " disabled" : ""}><span>限制归档总大小</span></label>` +
      `<div class="retention-input"><div class="size-amount"><div class="field-unit field-unit--amount"><input class="input mono" type="text" inputmode="decimal" autocomplete="off" id="settings-max-bytes" data-field="maxBytesAmount" data-focus="settings-max-bytes" value="${escapeHtml(draft.maxBytesAmount)}" placeholder="5"${bytesDisabled ? " disabled" : ""}${ariaInvalid(errors, "maxBytes")}><span class="unit">${draft.maxBytesUnit === "GB" ? "GB" : "MB"}</span></div>` +
      `<select class="select" id="settings-max-bytes-unit" data-setting="maxBytesUnit" data-focus="settings-max-bytes-unit" aria-label="大小单位"${bytesDisabled ? " disabled" : ""}><option value="GB"${draft.maxBytesUnit === "GB" ? " selected" : ""}>GB</option><option value="MB"${draft.maxBytesUnit === "MB" ? " selected" : ""}>MB</option></select></div>${fieldErrorHtml(errors, "maxBytes")}</div>` +
      `</div>` +
      `</div>` +
      (bootstrap.summary.latestOverLimit
        ? `<p class="inline-warning">${icon("alert-triangle", 15)}<span>当前最新一份归档已超过大小上限，但仍按策略保留着。</span></p>`
        : "") +
      `<p class="field-help field-help--top">${icon("info", 14)}<span>超限时从最旧的归档开始清理，只删除本设备命名规则内的 <code class="inline-code">ai-usage-backup-*.zip</code>，其他文件永不触碰。<strong>最新一份（本次新包）始终保留</strong>：若它单独超过大小上限，会保留并给出警告。默认保留 5 份、总计不超过 5 GB。</span></p>` +
      `</div></section>`
    );
  };

  const webdavSection = (bootstrap: Bootstrap): string => {
    const hasPassword = bootstrap.webdavHasPassword;
    const locked = saving;
    const pwLocked = saving || passwordBusy !== null;
    const fieldsLocked = saving;
    const dis = fieldsLocked ? " disabled" : "";
    const passDis = pwLocked ? " disabled" : "";
    const passwordPlaceholder = hasPassword ? "已保存；留空表示不修改" : "输入应用专用密码";
    const rawDisabled = !draft.webdavEnabled || saving;

    return (
      `<section class="settings-section" id="settings-webdav" aria-labelledby="settings-webdav-title">` +
      `<header class="settings-head"><span class="section-num">05</span><div><h2 class="settings-title" id="settings-webdav-title">WebDAV 云端备份</h2><p class="settings-desc">把归档同步到坚果云等兼容 WebDAV 的远程目录。云端副本是<strong>未加密的 ZIP</strong>；原始会话默认禁止上传，需要单独的二次确认。</p></div></header>` +
      `<div class="settings-body">` +
      `<div class="control-panel">` +
      `<div class="setting-switch-row"><div><label class="switch-label" for="settings-webdav-enabled">启用 WebDAV 上传</label><p class="field-help">仅在本地归档生成并校验成功后上传。由关闭变为开启并保存时，需要确认一次。</p></div>` +
      `<label class="switch"><input type="checkbox" class="switch-input" role="switch" id="settings-webdav-enabled" data-setting="webdavEnabled" data-focus="settings-webdav-enabled"${draft.webdavEnabled ? " checked" : ""}${locked ? " disabled" : ""}><span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span></label></div>` +
      `</div>` +
      `<div class="form-grid">` +
      `<div class="field"><label class="field-label" for="settings-webdav-url">WebDAV 地址</label>` +
      `<input class="input mono" type="text" inputmode="url" autocomplete="off" spellcheck="false" id="settings-webdav-url" data-field="webdavUrl" data-focus="settings-webdav-url" value="${escapeHtml(draft.webdavUrl)}" placeholder="https://dav.jianguoyun.com/dav/"${dis}${ariaInvalid(errors, "url")}>` +
      `${fieldErrorHtml(errors, "url")}<p class="field-help">必须是 <code class="inline-code">https://</code> 开头的完整地址，不能把用户名或密码写进 URL。坚果云默认地址为 <code class="inline-code">https://dav.jianguoyun.com/dav/</code>。</p></div>` +
      `<div class="form-grid form-grid--two">` +
      `<div class="field"><label class="field-label" for="settings-webdav-username">用户名 / 账号</label>` +
      `<input class="input" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" id="settings-webdav-username" data-field="webdavUsername" data-focus="settings-webdav-username" value="${escapeHtml(draft.webdavUsername)}" placeholder="通常是你的注册邮箱"${dis}${ariaInvalid(errors, "username")}>${fieldErrorHtml(errors, "username")}<p class="field-help">启用 WebDAV 时必填；更换账号时请同时重新保存对应的应用密码。</p></div>` +
      `<div class="field"><label class="field-label" for="settings-remote-dir">远程目录</label>` +
      `<input class="input mono" type="text" autocomplete="off" spellcheck="false" id="settings-remote-dir" data-field="remoteDir" data-focus="settings-remote-dir" value="${escapeHtml(draft.remoteDir)}" placeholder="ai-usage-backup"${dis}${ariaInvalid(errors, "remoteDir")}>${fieldErrorHtml(errors, "remoteDir")}<p class="field-help">相对路径，以 <code class="inline-code">/</code> 分隔，不能以 <code class="inline-code">/</code> 开头或结尾，也不能包含 <code class="inline-code">.</code>、<code class="inline-code">..</code> 或反斜杠。</p></div>` +
      `</div>` +
      `</div>` +

      `<div class="cred-panel" aria-labelledby="settings-cred-title">` +
      `<div class="cred-head"><div><p class="cred-title" id="settings-cred-title">${icon("key", 16)}<span>应用密码 · 只写</span></p>` +
      `<p class="field-help">坚果云等 WebDAV 服务通常要求「应用专用密码」，而不是网页登录密码。请先在服务商的安全设置中生成后再填入。</p></div>` +
      `<span class="cred-status cred-status--${hasPassword ? "ok" : "off"}">${icon(hasPassword ? "check-circle" : "lock", 14)}<span>${hasPassword ? "已保存应用密码" : "尚未保存密码"}</span></span></div>` +
      `<div class="cred-input-row">` +
      `<div class="field cred-field"><label class="field-label" for="settings-webdav-password">应用专用密码</label>` +
      `<input class="input" type="password" id="settings-webdav-password" data-field="webdavPassword" data-focus="settings-webdav-password" autocomplete="new-password" autocapitalize="off" spellcheck="false" placeholder="${passwordPlaceholder}"${passDis} aria-describedby="settings-password-help${passwordError ? " settings-password-error" : ""}"${passwordError ? ' aria-invalid="true"' : ""}>` +
      (passwordError ? `<p class="field-error" id="settings-password-error" role="alert">${icon("alert-circle", 13)}<span>${escapeHtml(passwordError)}</span></p>` : "") +
      `</div>` +
      `<div class="cred-save"><button type="button" class="btn btn-secondary" data-action="save-password" data-focus="settings-save-password"${pwLocked ? " disabled" : ""}${passwordBusy === "save" ? ' aria-busy="true"' : ""}>${passwordBusy === "save" ? spinner() : icon("check", 15)}<span>${passwordBusy === "save" ? "正在保存…" : "保存密码"}</span></button></div>` +
      `</div>` +
      `<p class="field-help" id="settings-password-help">密码只写入系统凭据管理器（服务名 <code class="inline-code">ai-usage-backup</code>），不会进入设置文件、历史、日志或备份包。已保存时留空表示不修改；保存其他设置也不会改动密码。</p>` +
      `<div class="cred-actions">` +
      `<button type="button" class="btn btn-secondary" data-action="clear-password" data-focus="settings-clear-password"${pwLocked || !hasPassword ? " disabled" : ""}${passwordBusy === "clear" ? ' aria-busy="true"' : ""}>${passwordBusy === "clear" ? spinner() : icon("trash", 15)}<span>${passwordBusy === "clear" ? "正在清除…" : "清除密码"}</span></button>` +
      `<button type="button" class="btn btn-secondary" data-action="test-webdav" data-focus="settings-test-webdav"${pwLocked ? " disabled" : ""}${passwordBusy === "test" ? ' aria-busy="true"' : ""}>${passwordBusy === "test" ? spinner() : icon("cloud-up", 15)}<span>${passwordBusy === "test" ? "正在测试…" : "测试连接"}</span></button>` +
      `<span class="cred-actions-hint">测试使用当前表单里的地址与账号；输入的密码只用于本次测试，不会被保存。</span>` +
      `</div>` +
      (passwordMessage
        ? `<p class="inline-warning${passwordMessage.ok ? " inline-warning--ok" : ""}" role="status">${icon(passwordMessage.ok ? "check-circle" : "alert-triangle", 15)}<span>${escapeHtml(passwordMessage.text)}</span></p>`
        : "") +
      `<div id="webdav-test-result" class="test-result-host" aria-live="polite">${testResultHtml()}</div>` +
      `</div>` +

      `<div class="raw-panel${draft.webdavEnabled ? "" : " is-disabled"}">` +
      `<div class="setting-switch-row"><div><label class="switch-label" for="settings-allow-raw">允许上传包含原始会话的明文快照</label>` +
      `<p class="field-help">开启后，Pi / dsh 的原始对话也会进入上传到 WebDAV 的未加密 ZIP。云端可读。</p></div>` +
      `<label class="switch"><input type="checkbox" class="switch-input" role="switch" id="settings-allow-raw" data-setting="allowRawUpload" data-focus="settings-allow-raw"${draft.webdavEnabled && draft.allowRawUpload ? " checked" : ""}${rawDisabled ? " disabled" : ""}><span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span></label></div>` +
      (draft.webdavEnabled
        ? `<p class="raw-hint raw-hint--warning">${icon("alert-triangle", 15)}<span>这是一个高风险选项。当 WebDAV 已启用、选择了原始来源并开启此项时，保存需要再次确认：云端可读未加密明文 ZIP，服务方或任何获得该账号的人都可能看到完整对话、代码与工具输出。</span></p>`
        : `<p class="raw-hint">${icon("info", 14)}<span>先启用 WebDAV 后，才可开启原始上传。</span></p>`) +
      `</div>` +
      `</div></section>`
    );
  };

  const privacySection = (bootstrap: Bootstrap): string =>
    `<section class="settings-section" id="settings-privacy" aria-labelledby="settings-privacy-title">` +
    `<header class="settings-head"><span class="section-num">06</span><div><h2 class="settings-title" id="settings-privacy-title">隐私与设备信息</h2><p class="settings-desc">快照清单与历史默认会记录清理后的设备标识；是否写入主机名由你决定。</p></div></header>` +
    `<div class="settings-body">` +
    `<div class="control-panel"><div class="setting-switch-row"><div><label class="switch-label" for="settings-hide-hostname">隐藏主机名</label><p class="field-help">开启后，清单与历史中不写入计算机名（hostname 为 null）。设备标识仍用于归档文件名与保留策略，不影响校验与恢复。</p></div>` +
    `<label class="switch"><input type="checkbox" class="switch-input" role="switch" id="settings-hide-hostname" data-setting="hideHostname" data-focus="settings-hide-hostname"${draft.hideHostname ? " checked" : ""}${saving ? " disabled" : ""}><span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span></label></div></div>` +
    `<dl class="info-list">` +
    `<div><dt>数据目录</dt><dd><code class="mono wrap">${escapeHtml(bootstrap.dataDir || "—")}</code></dd></div>` +
    `<div><dt>日志文件</dt><dd><code class="mono wrap">${escapeHtml(bootstrap.logFile || "—")}</code></dd></div>` +
    `<div><dt>应用版本</dt><dd>v${escapeHtml(bootstrap.appVersion || "0.0.0")} · 备份格式 <code class="inline-code">ai-usage-backup</code> v1</dd></div>` +
    `<div><dt>加密状态</dt><dd>快照为未加密 ZIP；加密与端到端保护不在首版范围内。</dd></div>` +
    `</dl>` +
    `</div></section>`;

  const formMessages = (): string => {
    const parts: string[] = [];
    if (formError) {
      parts.push(
        `<div class="inline-alert inline-alert--danger settings-form-error" role="alert" tabindex="-1" data-focus="settings-form-error">${icon("alert-circle", 19)}<div class="inline-alert-content"><p class="inline-alert-title">保存失败 · ${escapeHtml(errorTitle(formError.code))}</p><p class="inline-alert-text">${escapeHtml(formError.message)}</p><p class="inline-alert-code">${errorCode(formError)}</p></div></div>`,
      );
    }
    if (saveWarnings.length > 0) {
      parts.push(
        `<div class="inline-alert inline-alert--warning settings-save-warnings" role="status" tabindex="-1" data-focus="settings-save-warnings">${icon("alert-triangle", 19)}<div class="inline-alert-content"><p class="inline-alert-title">设置已保存，但有 ${saveWarnings.length} 条提醒</p><ul class="inline-alert-list">${saveWarnings
          .map((warning) => `<li>${escapeHtml(warning)}</li>`)
          .join("")}</ul></div></div>`,
      );
    }
    return parts.join("");
  };

  const pageHtml = (): string => {
    const bootstrap = ctx.getBootstrap();
    return (
      `<div class="page page--settings">` +
      pageHead({
        index: "卷宗 04",
        label: "SETTINGS",
        title: "设置",
        lead: "决定备份什么、放在哪里，以及如何在云端之前保护它。每次保存都会同步计划任务。",
      }) +
      `<form class="settings-form" id="settings-form" novalidate autocomplete="off" aria-label="设置表单" aria-busy="${saving ? "true" : "false"}">` +
      sourcesSection(bootstrap) +
      targetSection(bootstrap) +
      scheduleSection(bootstrap) +
      retentionSection(bootstrap) +
      webdavSection(bootstrap) +
      privacySection(bootstrap) +
      formMessages() +
      `<div class="save-bar" id="save-bar" role="group" aria-label="保存设置">${saveBarInner()}</div>` +
      `</form>` +
      `</div>`
    );
  };

  const render = (focusKey?: string, fallbackFocus?: string): void => {
    if (disposed) return;
    const captured = focusKey ? null : captureFocusKey(root);
    root.innerHTML = pageHtml();
    restoreFocusKey(root, focusKey ?? captured, fallbackFocus);
  };

  const updateDirtyUI = (): void => {
    const bar = root.querySelector<HTMLElement>("#save-bar");
    if (bar) bar.innerHTML = saveBarInner();
  };

  const updateSourceMetaUI = (): void => {
    const meta = root.querySelector<HTMLElement>("#settings-sources-meta");
    if (meta) meta.textContent = sourceMetaText();
  };

  const clearFieldError = (field: DraftField): void => {
    if (errors[field] === undefined) return;
    delete errors[field];
    const errorEl = root.querySelector<HTMLElement>(`#err-${field}`);
    if (errorEl) errorEl.remove();
    const input = root.querySelector<HTMLElement>(`#${FIELD_INPUT_IDS[field]}`);
    if (input) {
      input.setAttribute("aria-invalid", "false");
      input.removeAttribute("aria-describedby");
    }
  };

  const clearPasswordErrorUI = (): void => {
    if (passwordError === null) return;
    passwordError = null;
    root.querySelector("#settings-password-error")?.remove();
    const input = root.querySelector<HTMLElement>("#settings-webdav-password");
    if (input) {
      input.setAttribute("aria-invalid", "false");
      input.setAttribute("aria-describedby", "settings-password-help");
    }
  };

  const clearTestResultUI = (): void => {
    testReport = null;
    testError = null;
    const host = root.querySelector<HTMLElement>("#webdav-test-result");
    if (host) host.innerHTML = "";
  };

  const readPasswordInput = (): string => {
    const input = root.querySelector<HTMLInputElement>("#settings-webdav-password");
    if (!input) return "";
    const value = input.value;
    // 一次性读取后立即清空 DOM；密码绝不进入任何前端状态变量。
    input.value = "";
    return value;
  };

  const onInput = (event: Event): void => {
    if (!(event.target instanceof HTMLInputElement)) return;
    const input = event.target;
    const field = input.dataset.field;
    if (!field) return;

    if (field === "webdavPassword") {
      if (passwordError !== null) clearPasswordErrorUI();
      return;
    }

    switch (field) {
      case "backupDir":
        draft.backupDir = input.value;
        break;
      case "maxCount":
        draft.maxCount = input.value;
        clearFieldError("maxCount");
        break;
      case "maxBytesAmount":
        draft.maxBytesAmount = input.value;
        clearFieldError("maxBytes");
        break;
      case "everyHours":
        draft.everyHours = input.value;
        clearFieldError("everyHours");
        break;
      case "everyDays":
        draft.everyDays = input.value;
        clearFieldError("everyDays");
        break;
      case "hour":
        draft.hour = input.value;
        clearFieldError("hour");
        break;
      case "minute":
        draft.minute = input.value;
        clearFieldError("minute");
        break;
      case "webdavUrl":
        draft.webdavUrl = input.value;
        clearFieldError("url");
        break;
      case "webdavUsername":
        draft.webdavUsername = input.value;
        clearFieldError("username");
        break;
      case "remoteDir":
        draft.remoteDir = input.value;
        clearFieldError("remoteDir");
        break;
      default:
        break;
    }

    const errorKey = INPUT_ERROR_KEY[field];
    if (errorKey) clearFieldError(errorKey);
    if (WEBDAV_INPUT_FIELDS.has(field)) clearTestResultUI();
    updateDirtyUI();
  };

  const onSettingChange = (target: HTMLInputElement | HTMLSelectElement): void => {
    const setting = target.dataset.setting;
    if (!setting) return;
    if (setting === "source") {
      if (!(target instanceof HTMLInputElement)) return;
      const kind = target.dataset.kind;
      if (!kind) return;
      const key = selectionKeyForKind(kind);
      if (!key) return;
      draft = { ...draft, sources: { ...draft.sources, [key]: target.checked } };
      target.closest(".option-row")?.classList.toggle("is-on", target.checked);
      updateSourceMetaUI();
      updateDirtyUI();
      return;
    }
    if (!(target instanceof HTMLInputElement) && !(target instanceof HTMLSelectElement)) return;

    switch (setting) {
      case "hideHostname": {
        if (!(target instanceof HTMLInputElement)) return;
        draft.hideHostname = target.checked;
        updateDirtyUI();
        return;
      }
      case "allowRawUpload": {
        if (!(target instanceof HTMLInputElement) || !draft.webdavEnabled) return;
        draft.allowRawUpload = target.checked;
        updateDirtyUI();
        return;
      }
      case "maxCountEnabled": {
        if (!(target instanceof HTMLInputElement)) return;
        draft.maxCountEnabled = target.checked;
        render("settings-max-count-enabled");
        return;
      }
      case "maxBytesEnabled": {
        if (!(target instanceof HTMLInputElement)) return;
        draft.maxBytesEnabled = target.checked;
        render("settings-max-bytes-enabled");
        return;
      }
      case "maxBytesUnit": {
        if (!(target instanceof HTMLSelectElement)) return;
        const unit = target.value === "MB" ? "MB" : "GB";
        draft = convertDraftSizeUnit(draft, unit);
        clearFieldError("maxBytes");
        render("settings-max-bytes-unit");
        return;
      }
      case "scheduleEnabled": {
        if (!(target instanceof HTMLInputElement)) return;
        draft.scheduleEnabled = target.checked;
        if (!target.checked) {
          delete errors.everyHours;
          delete errors.everyDays;
          delete errors.hour;
          delete errors.minute;
        }
        render("settings-schedule-enabled");
        return;
      }
      case "scheduleMode": {
        if (!(target instanceof HTMLInputElement) || !target.checked) return;
        const mode = target.value === "every_hours" ? "every_hours" : "every_days";
        draft.scheduleMode = mode;
        delete errors.everyHours;
        delete errors.everyDays;
        delete errors.hour;
        delete errors.minute;
        render(`settings-schedule-mode-${mode}`);
        return;
      }
      case "webdavEnabled": {
        if (!(target instanceof HTMLInputElement)) return;
        draft.webdavEnabled = target.checked;
        if (!target.checked) {
          draft.allowRawUpload = false;
          delete errors.url;
          delete errors.username;
          delete errors.remoteDir;
        }
        render("settings-webdav-enabled");
        return;
      }
      default:
        return;
    }
  };

  const pickBackupDir = async (): Promise<void> => {
    if (pickingFolder || saving) return;
    pickingFolder = true;
    try {
      const picked = await ctx.api.pickFolder("选择本地备份目录");
      if (disposed) return;
      if (picked === null || picked.trim() === "") return;
      draft.backupDir = picked;
      const input = root.querySelector<HTMLInputElement>("#settings-backup-dir");
      if (input) input.value = picked;
      updateDirtyUI();
    } catch (raw) {
      if (disposed) return;
      const error = normalizeError(raw);
      ctx.toast("error", `无法选择备份目录：${error.message}`);
    } finally {
      pickingFolder = false;
    }
  };

  const savePassword = async (): Promise<void> => {
    if (saving || passwordBusy !== null) return;
    const value = readPasswordInput();
    if (!value) {
      passwordError = "请输入要保存的应用密码。";
      passwordMessage = null;
      render("settings-webdav-password");
      return;
    }
    passwordError = null;
    passwordMessage = null;
    passwordBusy = "save";
    render("settings-webdav-password");
    try {
      await ctx.api.saveWebdavPassword(value);
      if (disposed) return;
      const bootstrap = ctx.getBootstrap();
      ctx.setBootstrap({ ...bootstrap, webdavHasPassword: true });
      passwordMessage = { ok: true, text: "应用密码已保存到系统凭据管理器。" };
      ctx.toast("success", "WebDAV 应用密码已保存。");
    } catch (raw) {
      if (disposed) return;
      const error = normalizeError(raw);
      passwordError = error.message;
      passwordMessage = null;
      ctx.toast("error", `保存应用密码失败：${error.message}`);
    } finally {
      if (!disposed) {
        passwordBusy = null;
        render("settings-webdav-password");
      }
    }
  };

  const clearPassword = async (): Promise<void> => {
    if (saving || passwordBusy !== null) return;
    const bootstrap = ctx.getBootstrap();
    if (!bootstrap.webdavHasPassword) return;
    passwordBusy = "clear";
    passwordMessage = null;
    render("settings-clear-password");
    try {
      await ctx.api.clearWebdavPassword();
      if (disposed) return;
      ctx.setBootstrap({ ...ctx.getBootstrap(), webdavHasPassword: false });
      passwordError = null;
      passwordMessage = { ok: true, text: "已清除保存的 WebDAV 应用密码；之后的云端上传会因缺少密码而失败。" };
      testReport = null;
      testError = null;
      ctx.toast("success", "已清除保存的 WebDAV 应用密码。");
    } catch (raw) {
      if (disposed) return;
      const error = normalizeError(raw);
      passwordMessage = { ok: false, text: `清除应用密码失败：${error.message}` };
      ctx.toast("error", `清除应用密码失败：${error.message}`);
    } finally {
      if (!disposed) {
        passwordBusy = null;
        render("settings-webdav-password");
      }
    }
  };

  const testConnection = async (): Promise<void> => {
    if (saving || passwordBusy !== null) return;
    const webdavErrors = validateDraft({ ...draft, webdavEnabled: true }).errors;
    const relevant: Errors = {};
    if (webdavErrors.url) relevant.url = webdavErrors.url;
    if (webdavErrors.username) relevant.username = webdavErrors.username;
    if (webdavErrors.remoteDir) relevant.remoteDir = webdavErrors.remoteDir;
    if (Object.keys(relevant).length > 0) {
      errors = { ...errors, ...relevant };
      passwordError = null;
      const firstInvalid = relevant.url ? "url" : relevant.username ? "username" : "remoteDir";
      render(FIELD_INPUT_IDS[firstInvalid], "settings-test-webdav");
      ctx.toast("error", "请先修正 WebDAV 地址、用户名或远程目录，再测试连接。");
      return;
    }
    const password = readPasswordInput();
    passwordError = null;
    passwordMessage = null;
    testReport = null;
    testError = null;
    passwordBusy = "test";
    render("settings-test-webdav");
    try {
      const request = {
        url: draft.webdavUrl.trim(),
        username: draft.webdavUsername.trim(),
        remoteDir: draft.remoteDir.trim(),
        ...(password ? { password } : {}),
      };
      const report = await ctx.api.testWebdavConnection(request);
      if (disposed) return;
      testReport = report;
      testError = null;
    } catch (raw) {
      if (disposed) return;
      testError = normalizeError(raw);
      testReport = null;
    } finally {
      if (!disposed) {
        passwordBusy = null;
        render("settings-test-webdav");
      }
    }
  };

  const resetDraft = (): void => {
    if (saving) return;
    draft = cloneDraft(baseline);
    errors = {};
    formError = null;
    saveWarnings = [];
    passwordError = null;
    passwordMessage = null;
    testReport = null;
    testError = null;
    render("settings-save");
    ctx.toast("info", "已还原为上次保存的设置。");
  };

  const handleSave = async (): Promise<void> => {
    if (saving) return;
    const validation = validateDraft(draft);
    errors = validation.errors;
    formError = null;
    saveWarnings = [];
    if (!validation.ok) {
      const firstKey = Object.keys(validation.errors)[0] as DraftField | undefined;
      const focusKey = firstKey ? FIELD_INPUT_IDS[firstKey] : "settings-save";
      render(focusKey, "settings-save");
      ctx.toast("error", "请先修正标红的字段，然后再保存。");
      return;
    }
    // 配色主题由独立选择器即时保存；不能用本页打开时捕获的旧主题覆盖它。
    const settings = { ...draftToSettings(draft, saved), theme: ctx.getBootstrap().settings.theme };
    saving = true;
    render("settings-save");
    try {
      const outcome = await saveSettingsWithConfirmations({
        request: {
          settings,
          confirmRawLocal: false,
          confirmWebdav: false,
          confirmRawWebdav: false,
        },
        save: (request) => ctx.api.saveSettings(request),
        confirm: (spec) => openDialog(spec),
      });
      if (disposed) return;
      if (outcome.status === "saved") {
        saved = outcome.result.settings;
        ctx.setBootstrap(applySettingsResult(ctx.getBootstrap(), outcome.result));
        draft = draftFromSettings(saved);
        baseline = cloneDraft(draft);
        errors = {};
        formError = null;
        saveWarnings = outcome.result.warnings;
        passwordError = null;
        saving = false;
        render(saveWarnings.length > 0 ? "settings-save-warnings" : "settings-save-status", "settings-save-status");
        if (saveWarnings.length > 0) {
          ctx.toast("warning", `设置已保存，但有 ${saveWarnings.length} 条提醒，请查看页面提示。`);
        } else {
          ctx.toast("success", "设置已保存。");
        }
        return;
      }
      saving = false;
      if (outcome.status === "cancelled") {
        render("settings-save");
        ctx.toast("info", "已取消保存，设置没有发生任何更改。");
        return;
      }
      formError = outcome.error;
      render("settings-form-error", "settings-save");
      ctx.toast("error", `保存失败：${outcome.error.message}`);
    } catch (raw) {
      if (disposed) return;
      saving = false;
      const error = normalizeError(raw);
      formError = error;
      render("settings-form-error", "settings-save");
      ctx.toast("error", `保存失败：${error.message}`);
    }
  };

  root.addEventListener("input", onInput);
  root.addEventListener("change", (event) => {
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement) {
      onSettingChange(event.target);
    }
  });
  root.addEventListener("submit", (event) => event.preventDefault());
  root.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const trigger = event.target.closest<HTMLElement>("[data-action]");
    if (!trigger || !root.contains(trigger)) return;
    switch (trigger.dataset.action) {
      case "pick-backup-dir":
        void pickBackupDir();
        break;
      case "reset-settings":
        resetDraft();
        break;
      case "save-settings":
        void handleSave();
        break;
      case "save-password":
        void savePassword();
        break;
      case "clear-password":
        void clearPassword();
        break;
      case "test-webdav":
        void testConnection();
        break;
      default:
        break;
    }
  });

  ctx.setLeaveGuard(async () => {
    if (saving) {
      ctx.toast("info", "正在保存设置，请稍候…");
      return false;
    }
    if (!isDirty()) return true;
    return openDialog({
      tone: "warning",
      intent: "discard-settings",
      eyebrow: "未保存的更改",
      title: "放弃尚未保存的设置？",
      paragraphs: ["你对设置所做的更改还没有保存。离开后，这些更改将丢失。"],
      confirmLabel: "放弃更改",
      cancelLabel: "继续编辑",
    });
  });

  render();

  return () => {
    disposed = true;
    ctx.setLeaveGuard(null);
  };
}
