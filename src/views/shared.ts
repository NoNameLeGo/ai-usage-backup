import type { Tone } from "../format";
import { escapeHtml } from "../format";
import { icon } from "../icons";

/** 状态徽章：图标 + 文字 + 语气色，永不只依赖颜色。 */
export function statusBadge(visual: { label: string; tone: Tone; icon: string }, extraClass = ""): string {
  const cls = extraClass ? ` ${extraClass}` : "";
  return `<span class="badge badge--${visual.tone}${cls}">${icon(visual.icon, 14)}<span>${escapeHtml(visual.label)}</span></span>`;
}

export interface PageHeadOptions {
  index: string;
  label: string;
  title: string;
  lead: string;
  /** 已经转义/由静态模板生成的 HTML。 */
  actions?: string;
}

export function pageHead(options: PageHeadOptions): string {
  return (
    `<header class="page-head">` +
    `<div class="page-head-text">` +
    `<p class="page-kicker"><span>${escapeHtml(options.index)}</span><span class="kicker-slash" aria-hidden="true">/</span><span class="kicker-latin">${escapeHtml(options.label)}</span></p>` +
    `<h1 class="page-title">${escapeHtml(options.title)}</h1>` +
    `<p class="page-lead">${escapeHtml(options.lead)}</p>` +
    `</div>` +
    (options.actions ? `<div class="page-actions">${options.actions}</div>` : "") +
    `</header>`
  );
}

export function spinner(): string {
  return `<span class="spinner" aria-hidden="true"></span>`;
}

/** 在 innerHTML 替换前记录当前焦点元素的 data-focus。 */
export function captureFocusKey(root: HTMLElement): string | null {
  const current = document.activeElement;
  if (current instanceof HTMLElement && root.contains(current)) {
    return current.dataset.focus ?? current.id ?? null;
  }
  return null;
}

/** 在 innerHTML 替换后把焦点还原到相同 data-focus / id；不存在则聚焦 fallback。 */
export function restoreFocusKey(root: HTMLElement, key: string | null, fallback?: string | null): void {
  for (const candidate of [key, fallback]) {
    if (!candidate) continue;
    const target = root.querySelector<HTMLElement>(`[data-focus="${candidate}"]`);
    if (target && !(target as HTMLButtonElement).disabled && target.offsetParent !== null) {
      // 允许浏览器把目标滚入视野：表单校验失败时能把第一个非法字段带到用户眼前。
      target.focus();
      return;
    }
  }
}

/** 一行的空状态/加载提示等局部状态用的小工具。 */
export function errorCode(error: { code: string }): string {
  return `<span class="error-code">${escapeHtml(error.code)}</span>`;
}
