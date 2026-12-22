import type { AppContext } from "../context";
import { errorTitle, normalizeError } from "../errors";
import { escapeHtml, formatBytes, formatDateTime, sourceKindLabel } from "../format";
import { icon } from "../icons";
import type { AppError, ExtractReport, VerificationReport } from "../types";
import { captureFocusKey, errorCode, pageHead, restoreFocusKey, spinner } from "./shared";

type StepState = "pending" | "active" | "done" | "error";
type VerifyStatus = "idle" | "loading" | "done" | "error";
type ExtractStatus = "idle" | "loading" | "done" | "error";

function basename(path: string): string {
  const parts = path.split(/[\\/]/).filter((part) => part.length > 0);
  return parts.length > 0 ? (parts[parts.length - 1] as string) : path;
}

function marker(number: number, state: StepState): string {
  if (state === "done") return icon("check", 16);
  if (state === "error") return icon("alert-triangle", 15);
  return String(number);
}

function stepOpen(number: number, state: StepState, kicker: string, title: string, body: string): string {
  const titleId = `restore-step-${number}-title`;
  return (
    `<section class="restore-step restore-step--${state}" aria-labelledby="${titleId}">` +
    `<div class="step-marker" aria-hidden="true">${marker(number, state)}</div>` +
    `<div class="step-content">` +
    `<header class="step-head"><p class="step-kicker">${escapeHtml(kicker)}</p><h2 class="step-title" id="${titleId}">${escapeHtml(title)}</h2></header>` +
    body +
    `</div>` +
    `</section>`
  );
}

function renderValidReport(report: VerificationReport, busy: boolean): string {
  const sources =
    report.sources.length > 0
      ? `<ul class="report-sources" aria-label="归档包含的来源">${report.sources
          .map(
            (source) =>
              `<li class="report-source"><span class="report-source-name">${icon("layers", 13)}${escapeHtml(source.label || sourceKindLabel(source.kind))}</span>` +
              `<span class="report-source-meta">${escapeHtml(String(source.fileCount))} 个文件 · ${escapeHtml(formatBytes(source.totalBytes))}</span></li>`,
          )
          .join("")}</ul>`
      : `<p class="report-empty-sources">报告未列出来源摘要。</p>`;

  const idRow = [
    report.snapshotId ? `<span class="report-id-item"><span class="meta-label">快照 ID</span><code class="mono wrap">${escapeHtml(report.snapshotId)}</code></span>` : "",
    report.createdAt ? `<span class="report-id-item"><span class="meta-label">创建时间</span><span>${escapeHtml(formatDateTime(report.createdAt, true))}</span></span>` : "",
    report.appVersion ? `<span class="report-id-item"><span class="meta-label">应用版本</span><span>v${escapeHtml(report.appVersion)}</span></span>` : "",
  ]
    .filter(Boolean)
    .join("");

  return (
    `<div class="verify-report verify-report--valid" role="status" tabindex="-1" data-focus="restore-verify-result">` +
    `<div class="verify-report-head">` +
    `<span class="verify-seal verify-seal--ok" aria-hidden="true">${icon("shield-check", 23)}</span>` +
    `<div><p class="verify-report-title">校验通过</p><p class="verify-report-sub">清单、校验值与文件内容一致，可以解压到一个全新的空目录。</p></div>` +
    `</div>` +
    `<dl class="report-stats">` +
    `<div><dt>归档条目</dt><dd>${escapeHtml(String(report.fileCount))} 个文件</dd></div>` +
    `<div><dt>解压后大小</dt><dd>${escapeHtml(formatBytes(report.totalBytes))}</dd></div>` +
    `<div><dt>来源</dt><dd>${escapeHtml(String(report.sources.length))} 个</dd></div>` +
    `</dl>` +
    sources +
    (idRow ? `<div class="report-ids">${idRow}</div>` : "") +
    `<div class="verify-report-foot"><span class="verify-pass-note">${icon("check", 14)}<span>完整性检查全部通过</span></span>` +
    `<button type="button" class="link-btn" data-action="verify" data-focus="restore-reverify"${busy ? ' aria-busy="true"' : ""}>${icon("refresh", 14)}<span>重新校验</span></button></div>` +
    `</div>`
  );
}

function renderInvalidReport(report: VerificationReport, busy: boolean): string {
  const issues = report.issues.length > 0 ? report.issues : ["校验失败，但没有提供具体原因。"];
  return (
    `<div class="verify-report verify-report--invalid" role="alert" tabindex="-1" data-focus="restore-verify-result">` +
    `<div class="verify-report-head">` +
    `<span class="verify-seal verify-seal--danger" aria-hidden="true">${icon("shield-alert", 23)}</span>` +
    `<div><p class="verify-report-title">校验未通过</p><p class="verify-report-sub">这个归档可能已损坏、被修改，或不是本工具生成的完整快照。为保护数据，已禁止解压。</p></div>` +
    `</div>` +
    `<div class="report-issues"><p class="report-issues-title">发现的问题 · ${escapeHtml(String(issues.length))}</p>` +
    `<ul>${issues.map((issue) => `<li>${icon("x-circle", 15)}<span>${escapeHtml(issue)}</span></li>`).join("")}</ul></div>` +
    `<div class="verify-report-foot"><span class="verify-fail-note">${icon("info", 14)}<span>请重新获取完整的归档文件，或选择另一个 ZIP。</span></span>` +
    `<button type="button" class="link-btn" data-action="verify" data-focus="restore-reverify"${busy ? ' aria-busy="true"' : ""}>${icon("refresh", 14)}<span>重新校验</span></button></div>` +
    `</div>`
  );
}

function renderExtractError(error: AppError): string {
  let hint = "";
  if (error.code === "destination_not_empty") {
    hint = "目标目录中原有的文件没有被改动。请重新选择一个全新的空目录。";
  } else if (error.code === "destination_not_directory") {
    hint = "请选择一个文件夹路径，而不是文件。";
  } else if (error.code === "verification_failed") {
    hint = "归档在解压前复核时未通过校验。请先在第二步重新校验，再决定是否继续。";
  } else {
    hint = "目标目录中没有留下不完整的文件。请根据提示处理后重试。";
  }
  return (
    `<div class="extract-error inline-alert inline-alert--danger" role="alert" tabindex="-1" data-focus="restore-extract-error">` +
    `${icon("alert-triangle", 19)}` +
    `<div class="inline-alert-content"><p class="inline-alert-title">${escapeHtml(errorTitle(error.code))}</p>` +
    `<p class="inline-alert-text">${escapeHtml(error.message)}</p>` +
    `<p class="inline-alert-hint">${escapeHtml(hint)}</p>` +
    `<p class="inline-alert-code">${errorCode(error)}</p></div>` +
    `</div>`
  );
}

const GUIDE_HTML =
  `<aside class="guide-card" aria-labelledby="restore-guide-title">` +
  `<p class="guide-eyebrow">RESTORE NOTES <span class="guide-eyebrow-cn">/ 手动恢复要点</span></p>` +
  `<h2 class="guide-title" id="restore-guide-title">解压之后</h2>` +
  `<p class="guide-lead">解压只是第一步。工具不会自动恢复到原位置，请按下面的顺序手动放回。</p>` +
  `<ol class="guide-steps">` +
  `<li><span class="guide-step-num">1</span><div><p class="guide-step-title">先退出相关程序</p><p class="guide-step-text">恢复前请完全退出 Token Monitor、Pi 与 dsh，避免它们在恢复过程中写入或锁定文件。</p></div></li>` +
  `<li><span class="guide-step-num">2</span><div><p class="guide-step-title">先读归档内的 <code>RESTORE.md</code></p><p class="guide-step-text">它由程序生成，列出本次实际包含的来源与各自应回到的位置。</p></div></li>` +
  `<li><span class="guide-step-num">3</span><div><p class="guide-step-title">保留相对目录，手动放回</p>` +
  `<ul class="guide-paths">` +
  `<li><span class="guide-path-name">Token Monitor</span><code>%APPDATA%\\Token Monitor</code><span class="guide-path-note">白名单用量归档文件</span></li>` +
  `<li><span class="guide-path-name">Pi</span><code>$PI_CODING_AGENT_DIR\\sessions</code><span class="guide-path-note">未设置变量时为 <code>%USERPROFILE%\\.pi\\agent\\sessions</code></span></li>` +
  `<li><span class="guide-path-name">dsh</span><code>$DSH_HOME\\sessions</code><span class="guide-path-note">未设置变量时为 <code>%USERPROFILE%\\.dsh\\sessions</code></span></li>` +
  `</ul>` +
  `<p class="guide-step-text">放回前请先自行备份现有数据；不要直接覆盖，也不要把整个快照解压到原始数据目录。</p></div></li>` +
  `<li><span class="guide-step-num">4</span><div><p class="guide-step-title">放回之后</p><p class="guide-step-text">可以重新启动 Token Monitor，让它重扫用量记录。本工具不会写回，也不会改动任何原始数据目录。</p></div></li>` +
  `</ol>` +
  `<div class="guide-warning">${icon("alert-triangle", 16)}<p><strong>归档未加密。</strong>解压出的目录同样包含敏感明文记录，请妥善保管，不要留在公开共享或自动同步的位置。</p></div>` +
  `</aside>`;

export function mountRestore(root: HTMLElement, ctx: AppContext): () => void {
  let disposed = false;
  let zipPath = "";
  let verifyStatus: VerifyStatus = "idle";
  let report: VerificationReport | null = null;
  let verifyError: AppError | null = null;
  let destination = "";
  let extractStatus: ExtractStatus = "idle";
  let extractReport: ExtractReport | null = null;
  let extractError: AppError | null = null;
  let pickingZip = false;
  let pickingDest = false;

  const isVerified = (): boolean => verifyStatus === "done" && report !== null && report.valid;
  const verifyBusy = (): boolean => verifyStatus === "loading";
  const extractBusy = (): boolean => extractStatus === "loading";

  const step1Body = (): string => {
    const busy = pickingZip || verifyBusy() || extractBusy();
    const pickAttrs = `${busy ? ' aria-busy="true"' : ""}`;
    if (!zipPath) {
      return (
        `<p class="step-desc">从本机选择一个由 AI Usage Backup 生成的 <code class="inline-code">.zip</code> 归档。校验只会读取这个文件，不会修改它。</p>` +
        `<div class="step-actions">` +
        `<button type="button" class="btn btn-primary" data-action="pick-zip" data-focus="restore-pick-zip"${pickAttrs}>` +
        `${pickingZip ? spinner() : icon("file-archive", 17)}<span>${pickingZip ? "正在打开…" : "选择 ZIP 文件"}</span></button>` +
        `<p class="step-hint">文件对话框由系统提供。选择 ZIP 后会自动开始校验。</p>` +
        `</div>`
      );
    }
    return (
      `<p class="step-desc">已选定归档。校验只会读取这个文件，不会修改它；你也可以重新选择另一个 ZIP。</p>` +
      `<div class="selected-file">` +
      `<span class="selected-file-glyph" aria-hidden="true">${icon("file-archive", 21)}</span>` +
      `<div class="selected-file-text"><p class="selected-file-name">${escapeHtml(basename(zipPath))}</p><code class="selected-file-path mono" title="${escapeHtml(zipPath)}">${escapeHtml(zipPath)}</code></div>` +
      `<button type="button" class="btn btn-secondary btn-sm" data-action="pick-zip" data-focus="restore-change-zip"${pickAttrs}>${pickingZip ? spinner() : icon("folder", 14)}<span>${pickingZip ? "正在打开…" : "重新选择"}</span></button>` +
      `</div>`
    );
  };

  const step2Body = (): string => {
    const intro = `<p class="step-desc">先核对 ZIP 结构、清单与 SHA-256 校验值。只有校验通过的归档才能进入解压。</p>`;
    if (!zipPath) {
      return (
        intro +
        `<p class="step-placeholder">${icon("shield", 16)}<span>选择 ZIP 后，校验报告会显示在这里。</span></p>`
      );
    }
    if (verifyBusy()) {
      return (
        intro +
        `<div class="verify-loading" role="status">${spinner()}<div><p class="verify-loading-title">正在校验归档完整性…</p><p class="verify-loading-text">正在核对清单、SHA-256 与每个条目，较大的归档可能需要一点时间。</p></div></div>`
      );
    }
    if (verifyStatus === "error" && verifyError) {
      return (
        intro +
        `<div class="inline-alert inline-alert--danger" role="alert">${icon("alert-triangle", 18)}<div class="inline-alert-content">` +
        `<p class="inline-alert-title">无法完成校验</p><p class="inline-alert-text">${escapeHtml(verifyError.message)}</p>` +
        `<p class="inline-alert-code">${errorCode(verifyError)}</p>` +
        `<div class="inline-alert-actions"><button type="button" class="btn btn-secondary btn-sm" data-action="verify" data-focus="restore-retry-verify">${icon("refresh", 14)}<span>重试校验</span></button></div>` +
        `</div></div>`
      );
    }
    if (verifyStatus === "done" && report) {
      return intro + (report.valid ? renderValidReport(report, false) : renderInvalidReport(report, false));
    }
    return (
      intro +
      `<div class="step-placeholder step-placeholder--action"><span class="placeholder-text">${icon("shield", 16)}<span>需要重新校验这个归档，才能确认它仍可安全解压。</span></span>` +
      `<button type="button" class="btn btn-secondary btn-sm" data-action="verify" data-focus="restore-retry-verify">${icon("refresh", 14)}<span>重新校验</span></button></div>`
    );
  };

  const destPicker = (busy: boolean, focusKey: string): string =>
    `<div class="dest-picker">` +
    `<button type="button" class="btn btn-secondary" data-action="pick-dest" data-focus="${focusKey}"${busy ? ' aria-busy="true"' : ""}>${busy ? spinner() : icon("folder", 16)}<span>${busy ? "正在打开…" : "选择空目录"}</span></button>` +
    `<p class="step-hint">请选择一个新建的空文件夹。不要选择原始数据目录，也不要选择已被云盘同步的目录。</p>` +
    `</div>`;

  const step3Body = (): string => {
    const intro = `<p class="step-desc">解压目标必须是一个全新的空目录。工具不会写回原位置，也不会覆盖任何已有文件；如果目录非空会直接拒绝。</p>`;
    if (!isVerified()) {
      return (
        intro +
        (extractError ? renderExtractError(extractError) : "") +
        `<p class="step-placeholder">${icon("lock", 16)}<span>校验通过后，才能选择目标目录并解压。</span></p>`
      );
    }

    if (extractStatus === "done" && extractReport) {
      return (
        intro +
        `<div class="extract-result" role="status" tabindex="-1" data-focus="restore-success">` +
        `<div class="extract-result-head"><span class="verify-seal verify-seal--ok" aria-hidden="true">${icon("check-circle", 23)}</span><div><p class="verify-report-title">解压完成</p><p class="verify-report-sub">归档已安全解压到一个全新的空目录，没有触碰原始数据位置。</p></div></div>` +
        `<dl class="report-stats">` +
        `<div><dt>解压文件</dt><dd>${escapeHtml(String(extractReport.filesExtracted))} 个</dd></div>` +
        `<div><dt>解压大小</dt><dd>${escapeHtml(formatBytes(extractReport.bytesExtracted))}</dd></div>` +
        `<div><dt>快照 ID</dt><dd><code class="mono wrap">${escapeHtml(extractReport.snapshotId || "—")}</code></dd></div>` +
        `</dl>` +
        `<div class="extract-dest"><span class="meta-label">解压位置</span><code class="mono wrap">${escapeHtml(extractReport.destination)}</code></div>` +
        `<div class="extract-next">${icon("info", 16)}<p>接下来请按「解压之后」与归档内的 <code class="inline-code">RESTORE.md</code> 手动恢复。工具不会自动写回原位置。</p></div>` +
        `<div class="extract-actions"><button type="button" class="btn btn-secondary btn-sm" data-action="reset-destination" data-focus="restore-new-dest">${icon("folder", 14)}<span>换一个空目录再解压</span></button></div>` +
        `</div>`
      );
    }

    const busy = extractBusy() || pickingDest;
    const controls: string[] = [];
    if (extractStatus === "error" && extractError) {
      controls.push(renderExtractError(extractError));
    }
    if (destination) {
      controls.push(
        `<div class="selected-file selected-file--dir">` +
          `<span class="selected-file-glyph" aria-hidden="true">${icon("folder", 21)}</span>` +
          `<div class="selected-file-text"><p class="selected-file-name">目标空目录</p><code class="selected-file-path mono" title="${escapeHtml(destination)}">${escapeHtml(destination)}</code></div>` +
          `<button type="button" class="btn btn-secondary btn-sm" data-action="pick-dest" data-focus="restore-change-dest"${busy ? ' aria-busy="true"' : ""}>${pickingDest ? spinner() : icon("folder", 14)}<span>更换目录</span></button>` +
          `</div>`,
      );
      controls.push(
        `<div class="step-actions extract-actions-row">` +
          `<button type="button" class="btn btn-primary" data-action="extract" data-focus="restore-extract"${busy ? ' aria-busy="true"' : ""}>` +
          `${extractBusy() ? spinner() : icon("restore", 17)}<span>${extractBusy() ? "正在安全解压…" : "解压到该目录"}</span></button>` +
          `<p class="step-hint">${extractBusy() ? "正在逐条复核并写入文件，请不要关闭应用。" : "只写入上面这个已确认的空目录；不会覆盖任何已有文件。"}</p>` +
          `</div>`,
      );
    } else {
      controls.push(destPicker(pickingDest, "restore-pick-dest"));
    }
    return intro + controls.join("");
  };

  const pageHtml = (): string => {
    let step2State: StepState = "pending";
    if (zipPath) {
      if (verifyStatus === "loading") step2State = "active";
      else if (verifyStatus === "done" && report?.valid) step2State = "done";
      else if (verifyStatus === "done" || verifyStatus === "error") step2State = "error";
      else step2State = "active";
    }
    const step1State: StepState = zipPath ? "done" : "active";
    let step3State: StepState = "pending";
    if (extractStatus === "done" && extractReport) step3State = "done";
    else if (extractStatus === "error") step3State = "error";
    else if (extractStatus === "loading") step3State = "active";
    else if (isVerified()) step3State = "active";

    return (
      `<div class="page page--restore">` +
      pageHead({
        index: "卷宗 03",
        label: "RESTORE",
        title: "恢复与校验",
        lead: "先校验，再解压。把归档带回一个干净的目录，再由你亲手放回。",
      }) +
      `<ul class="assurances" aria-label="恢复安全承诺">` +
      `<li>${icon("shield-check", 16)}<span>先校验，后解压</span></li>` +
      `<li>${icon("lock", 16)}<span>不写回原位置</span></li>` +
      `<li>${icon("folder", 16)}<span>只接受空目录，不覆盖已有文件</span></li>` +
      `</ul>` +
      `<div class="restore-grid">` +
      `<div class="restore-panel">` +
      stepOpen(1, step1State, "STEP 01 · 选择归档", "选择快照 ZIP", step1Body()) +
      stepOpen(2, step2State, "STEP 02 · 完整性校验", "核对归档是否可信", step2Body()) +
      stepOpen(3, step3State, "STEP 03 · 安全解压", "解压到空目录", step3Body()) +
      `</div>` +
      GUIDE_HTML +
      `</div>` +
      `</div>`
    );
  };

  const render = (focusKey?: string): void => {
    if (disposed) return;
    const captured = focusKey ? null : captureFocusKey(root);
    root.innerHTML = pageHtml();
    restoreFocusKey(root, focusKey ?? captured);
  };

  const verify = async (): Promise<void> => {
    if (!zipPath || verifyBusy() || extractBusy()) return;
    verifyStatus = "loading";
    report = null;
    verifyError = null;
    extractStatus = "idle";
    extractReport = null;
    extractError = null;
    render();
    try {
      const result = await ctx.api.verifySnapshot(zipPath);
      if (disposed) return;
      report = result;
      verifyStatus = "done";
      render("restore-verify-result");
    } catch (raw) {
      if (disposed) return;
      verifyError = normalizeError(raw);
      verifyStatus = "error";
      render("restore-retry-verify");
    }
  };

  const pickZip = async (): Promise<void> => {
    if (pickingZip || verifyBusy() || extractBusy()) return;
    pickingZip = true;
    render(zipPath ? "restore-change-zip" : "restore-pick-zip");
    try {
      const picked = await ctx.api.pickZipFile();
      if (disposed) return;
      if (picked === null || picked.trim() === "") return;
      zipPath = picked;
      destination = "";
      report = null;
      verifyError = null;
      verifyStatus = "idle";
      extractReport = null;
      extractError = null;
      extractStatus = "idle";
      pickingZip = false;
      await verify();
    } catch (raw) {
      if (disposed) return;
      const error = normalizeError(raw);
      ctx.toast("error", `无法选择 ZIP 文件：${error.message}`);
    } finally {
      if (!disposed && pickingZip) {
        pickingZip = false;
        render(zipPath ? "restore-change-zip" : "restore-pick-zip");
      }
    }
  };

  const pickDestination = async (): Promise<void> => {
    if (pickingDest || !isVerified() || extractBusy()) return;
    pickingDest = true;
    render(destination ? "restore-change-dest" : "restore-pick-dest");
    try {
      const picked = await ctx.api.pickFolder("选择用于恢复的空目录");
      if (disposed) return;
      if (picked === null || picked.trim() === "") return;
      destination = picked;
      extractReport = null;
      extractError = null;
      extractStatus = "idle";
    } catch (raw) {
      if (disposed) return;
      const error = normalizeError(raw);
      ctx.toast("error", `无法选择目标目录：${error.message}`);
    } finally {
      if (!disposed) {
        pickingDest = false;
        render(destination ? "restore-extract" : "restore-pick-dest");
      }
    }
  };

  const extract = async (): Promise<void> => {
    if (extractBusy() || !isVerified() || !destination.trim() || pickingZip || pickingDest) return;
    extractStatus = "loading";
    extractReport = null;
    extractError = null;
    render();
    try {
      const result = await ctx.api.extractSnapshot({ zipPath, destination });
      if (disposed) return;
      extractReport = result;
      extractStatus = "done";
      render("restore-success");
    } catch (raw) {
      if (disposed) return;
      const error = normalizeError(raw);
      extractError = error;
      extractReport = null;
      extractStatus = "error";
      if (error.code === "destination_not_empty" || error.code === "destination_not_directory") {
        destination = "";
      } else if (error.code === "verification_failed") {
        report = null;
        verifyStatus = "idle";
        verifyError = null;
      }
      render("restore-extract-error");
    }
  };

  root.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    const trigger = event.target.closest<HTMLElement>("[data-action]");
    if (!trigger || !root.contains(trigger)) return;
    switch (trigger.dataset.action) {
      case "pick-zip":
        void pickZip();
        break;
      case "verify":
        void verify();
        break;
      case "pick-dest":
        void pickDestination();
        break;
      case "extract":
        void extract();
        break;
      case "reset-destination":
        if (extractBusy() || pickingDest) return;
        destination = "";
        extractReport = null;
        extractError = null;
        extractStatus = "idle";
        render("restore-pick-dest");
        break;
      default:
        break;
    }
  });

  render();

  return () => {
    disposed = true;
  };
}
