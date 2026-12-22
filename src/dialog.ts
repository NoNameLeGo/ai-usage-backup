/**
 * 自定义、可访问的模态对话框。替代浏览器 confirm/alert。
 * - role=dialog、aria-modal=true、aria-labelledby/aria-describedby
 * - 初始焦点在“取消”，Esc 取消，Tab 焦点圈闭，关闭后还原焦点
 * - 所有文案用 textContent 写入（不使用 innerHTML 写入动态文本）
 */
import type { DialogSpec } from "./confirmations";
import { icon } from "./icons";

interface PendingDialog {
  spec: DialogSpec;
  resolve: (accepted: boolean) => void;
}

interface ActiveDialog {
  overlay: HTMLDivElement;
  resolve: (accepted: boolean) => void;
  previousFocus: HTMLElement | null;
}

let active: ActiveDialog | null = null;
const queue: PendingDialog[] = [];

const FOCUSABLE =
  'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function ensureDialogRoot(): HTMLElement {
  let root = document.getElementById("modal-root");
  if (!root) {
    root = document.createElement("div");
    root.id = "modal-root";
    document.body.appendChild(root);
  }
  return root;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  return node;
}

/** 打开模态框；确认返回 true，取消 / Esc / 点击遮罩返回 false。 */
export function openDialog(spec: DialogSpec): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (active) {
      queue.push({ spec, resolve });
      return;
    }
    show(spec, resolve);
  });
}

function show(spec: DialogSpec, resolve: (accepted: boolean) => void): void {
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  const overlay = el("div", "dialog-overlay");
  const dialog = el("div", `dialog dialog--${spec.tone}`);
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "app-dialog-title");
  dialog.setAttribute("aria-describedby", "app-dialog-desc");
  dialog.tabIndex = -1;
  dialog.dataset.dialogIntent = spec.intent ?? "";
  dialog.dataset.dialogTone = spec.tone;

  // 顶部：印章式图标 + eyebrow
  const top = el("div", "dialog-top");
  const stamp = el("span", "dialog-stamp");
  stamp.setAttribute("aria-hidden", "true");
  stamp.innerHTML = icon(spec.tone === "danger" ? "shield-alert" : spec.tone === "warning" ? "alert-triangle" : "info", 22);
  const eyebrow = el("p", "dialog-eyebrow");
  eyebrow.textContent = spec.eyebrow;
  top.append(stamp, eyebrow);

  const title = el("h2", "dialog-title");
  title.id = "app-dialog-title";
  title.textContent = spec.title;

  const body = el("div", "dialog-body");
  body.id = "app-dialog-desc";
  for (const text of spec.paragraphs) {
    const paragraph = el("p", "dialog-paragraph");
    paragraph.textContent = text;
    body.appendChild(paragraph);
  }
  if (spec.bullets && spec.bullets.length > 0) {
    const list = el("ul", "dialog-list");
    for (const text of spec.bullets) {
      const item = el("li");
      item.textContent = text;
      list.appendChild(item);
    }
    body.appendChild(list);
  }
  if (spec.callout) {
    const callout = el("div", `dialog-callout dialog-callout--${spec.callout.tone}`);
    callout.setAttribute("role", "note");
    const calloutTitle = el("p", "dialog-callout-title");
    calloutTitle.textContent = spec.callout.title;
    const calloutText = el("p", "dialog-callout-text");
    calloutText.textContent = spec.callout.text;
    callout.append(calloutTitle, calloutText);
    body.appendChild(callout);
  }

  const actions = el("div", "dialog-actions");
  const cancelBtn = el("button", "btn btn-secondary");
  cancelBtn.type = "button";
  cancelBtn.textContent = spec.cancelLabel;
  cancelBtn.dataset.dialogCancel = "";
  const confirmBtn = el("button", `btn ${spec.tone === "danger" ? "btn-danger" : spec.tone === "warning" ? "btn-warning" : "btn-primary"}`);
  confirmBtn.type = "button";
  confirmBtn.textContent = spec.confirmLabel;
  confirmBtn.dataset.dialogConfirm = "";
  if (spec.tone === "danger") confirmBtn.dataset.tone = "danger";
  actions.append(cancelBtn, confirmBtn);

  dialog.append(top, title, body, actions);
  overlay.appendChild(dialog);

  const onCancel = (): void => finish(false);
  const onConfirm = (): void => finish(true);
  cancelBtn.addEventListener("click", onCancel);
  confirmBtn.addEventListener("click", onConfirm);

  const onPointerDown = (event: PointerEvent): void => {
    if (event.target === overlay) finish(false);
  };
  overlay.addEventListener("pointerdown", onPointerDown);

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      finish(false);
      return;
    }
    if (event.key !== "Tab") return;
    const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((node) => node.offsetParent !== null);
    if (focusables.length === 0) {
      event.preventDefault();
      dialog.focus();
      return;
    }
    const first = focusables[0] as HTMLElement;
    const last = focusables[focusables.length - 1] as HTMLElement;
    const current = document.activeElement;
    if (event.shiftKey) {
      if (current === first || !dialog.contains(current)) {
        event.preventDefault();
        last.focus();
      }
    } else if (current === last || !dialog.contains(current)) {
      event.preventDefault();
      first.focus();
    }
  };
  const onFocusIn = (event: FocusEvent): void => {
    if (active && event.target instanceof Node && !dialog.contains(event.target)) {
      cancelBtn.focus({ preventScroll: true });
    }
  };
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("focusin", onFocusIn, true);

  active = {
    overlay,
    resolve: (accepted: boolean) => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("focusin", onFocusIn, true);
      cancelBtn.removeEventListener("click", onCancel);
      confirmBtn.removeEventListener("click", onConfirm);
      overlay.removeEventListener("pointerdown", onPointerDown);
      resolve(accepted);
    },
    previousFocus,
  };

  ensureDialogRoot().appendChild(overlay);
  document.documentElement.classList.add("dialog-open");
  // 初始焦点：取消按钮，避免回车误触高风险确认。
  cancelBtn.focus({ preventScroll: true });
}

function finish(accepted: boolean): void {
  const current = active;
  if (!current) return;
  active = null;
  current.resolve(accepted);
  current.overlay.remove();
  document.documentElement.classList.remove("dialog-open");
  if (current.previousFocus && current.previousFocus.isConnected) {
    current.previousFocus.focus({ preventScroll: true });
  } else {
    const view = document.getElementById("view");
    if (view instanceof HTMLElement) {
      view.focus({ preventScroll: true });
    }
  }
  const next = queue.shift();
  if (next) {
    // 微任务后再展示，让调用方有机会处理上一个结果。
    queueMicrotask(() => show(next.spec, next.resolve));
  }
}
