/**
 * 轻量 toast。所有消息用 textContent 写入，自动消失，可手动关闭。
 */
import { icon } from "./icons";
import type { ToastKind } from "./types";

const ICONS: Record<ToastKind, string> = {
  success: "check-circle",
  error: "x-circle",
  warning: "alert-triangle",
  info: "info",
};

function region(): HTMLElement | null {
  return document.getElementById("toast-region");
}

function dismiss(node: HTMLElement, timer?: number): void {
  if (timer !== undefined) window.clearTimeout(timer);
  if (!node.isConnected) return;
  node.classList.add("is-leaving");
  window.setTimeout(() => node.remove(), 160);
}

export function showToast(kind: ToastKind, message: string): void {
  const host = region();
  if (!host || !message) return;

  // 最多同时显示 4 条，避免遮挡内容。
  const current = Array.from(host.querySelectorAll<HTMLElement>(".toast:not(.is-leaving)"));
  while (current.length >= 4) {
    const oldest = current.shift();
    if (oldest) oldest.remove();
  }

  const node = document.createElement("div");
  node.className = `toast toast--${kind}`;
  node.setAttribute("role", kind === "error" ? "alert" : "status");

  const glyph = document.createElement("span");
  glyph.className = "toast-icon";
  glyph.setAttribute("aria-hidden", "true");
  glyph.innerHTML = icon(ICONS[kind], 18);

  const text = document.createElement("p");
  text.className = "toast-text";
  text.textContent = message;

  const close = document.createElement("button");
  close.type = "button";
  close.className = "toast-close";
  close.setAttribute("aria-label", "关闭提示");
  close.innerHTML = icon("x", 14);

  node.append(glyph, text, close);
  host.appendChild(node);

  const timer = window.setTimeout(() => dismiss(node, timer), kind === "error" ? 8000 : 4800);
  close.addEventListener("click", () => dismiss(node, timer));
}
