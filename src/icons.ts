/**
 * 原创的内联线条图标（24 网格、1.65 描边），离线可用，不加载任何外部资源。
 * 名称由代码中的静态字符串引用；未知名称回退到 info 图标。
 */

const ICON_BODIES: Record<string, string> = {
  ledger:
    '<path d="M6.2 4.2h10.3A2.5 2.5 0 0 1 19 6.7V20H8.4a2.6 2.6 0 0 1-2.6-2.6V4.8"/>' +
    '<path d="M5.8 16.4c0-1.5 1.2-2.6 2.6-2.6H19"/>' +
    '<path d="M9.2 8.3h5.8"/><path d="M9.2 11.3h4"/>',
  history:
    '<path d="M3.9 12a8.1 8.1 0 1 0 2.4-5.75L3.9 8.55"/>' +
    '<path d="M3.9 4.5v4.1h4.1"/><path d="M12 7.9V12l2.8 1.9"/>',
  restore:
    '<path d="M12 3.5v11"/><path d="m7.8 10.4 4.2 4.2 4.2-4.2"/>' +
    '<path d="M4.2 16.4v2.1a1.6 1.6 0 0 0 1.6 1.6h12.4a1.6 1.6 0 0 0 1.6-1.6v-2.1"/>',
  sliders:
    '<path d="M4 7h3.8"/><circle cx="10" cy="7" r="2.2"/><path d="M12.2 7H20"/>' +
    '<path d="M4 17h7.8"/><circle cx="14" cy="17" r="2.2"/><path d="M16.2 17H20"/>',
  terminal:
    '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><path d="m7.5 9.5 3 2.5-3 2.5"/><path d="M12.5 15h4"/>',
  archive:
    '<rect x="3.5" y="4.2" width="17" height="4.4" rx="1.1"/>' +
    '<path d="M5.3 8.6V19a1 1 0 0 0 1 1h11.4a1 1 0 0 0 1-1V8.6"/><path d="M9.8 12.6h4.4"/>',
  shield: '<path d="M12 3.1 5 5.9v5.3c0 4.3 2.8 7.8 7 9.7 4.2-1.9 7-5.4 7-9.7V5.9l-7-2.8Z"/>',
  "shield-check":
    '<path d="M12 3.1 5 5.9v5.3c0 4.3 2.8 7.8 7 9.7 4.2-1.9 7-5.4 7-9.7V5.9l-7-2.8Z"/><path d="m8.7 11.7 2.3 2.3 4.3-4.8"/>',
  "shield-alert":
    '<path d="M12 3.1 5 5.9v5.3c0 4.3 2.8 7.8 7 9.7 4.2-1.9 7-5.4 7-9.7V5.9l-7-2.8Z"/><path d="M12 8.2v4.1"/><path d="M12 15.4h.01"/>',
  "check-circle": '<circle cx="12" cy="12" r="8.6"/><path d="m8.1 12.2 2.7 2.7 5.1-5.7"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  "alert-circle": '<circle cx="12" cy="12" r="8.6"/><path d="M12 7.6V13"/><path d="M12 16.3h.01"/>',
  "x-circle": '<circle cx="12" cy="12" r="8.6"/><path d="m9.2 9.2 5.6 5.6M14.8 9.2l-5.6 5.6"/>',
  "help-circle":
    '<circle cx="12" cy="12" r="8.6"/><path d="M9.6 9.5a2.6 2.6 0 1 1 3.9 2.25c-.9.55-1.5 1.05-1.5 2.05"/><path d="M12 16.9h.01"/>',
  skip:
    '<circle cx="12" cy="12" r="8.6"/><path d="M8.2 12h7.4"/><path d="m12.8 8.8 3.2 3.2-3.2 3.2"/>',
  "alert-triangle":
    '<path d="M10.3 4.3 3 17.3a1.9 1.9 0 0 0 1.65 2.85h14.7A1.9 1.9 0 0 0 21 17.3L13.7 4.3a1.95 1.95 0 0 0-3.4 0Z"/><path d="M12 9.2v4.3"/><path d="M12 16.7h.01"/>',
  info: '<circle cx="12" cy="12" r="8.6"/><path d="M12 11v5.2"/><path d="M12 7.8h.01"/>',
  lock:
    '<rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8.2 10.5V7.8a3.8 3.8 0 0 1 7.6 0v2.7"/><path d="M12 14.5v2"/>',
  cloud: '<path d="M17.5 19H9a7 7 0 1 1 6.71-9h1.79a4.5 4.5 0 1 1 0 9Z"/>',
  "cloud-up":
    '<path d="M16.5 18H7a5 5 0 0 1-.9-9.9A6.5 6.5 0 0 1 18.8 10a4.1 4.1 0 0 1-2.3 8Z"/><path d="m9.3 12.8 2.7-2.7 2.7 2.7"/><path d="M12 10.4v5"/>',
  folder:
    '<path d="M3.5 7.2a1.7 1.7 0 0 1 1.7-1.7h4l2 2.2h7.6a1.7 1.7 0 0 1 1.7 1.7v8.4a1.7 1.7 0 0 1-1.7 1.7H5.2a1.7 1.7 0 0 1-1.7-1.7V7.2Z"/>',
  "file-archive":
    '<path d="M6.4 3.5h7.4l4.7 4.7V19a1.5 1.5 0 0 1-1.5 1.5H6.4A1.5 1.5 0 0 1 4.9 19V5a1.5 1.5 0 0 1 1.5-1.5Z"/><path d="M13.8 3.5v4.7h4.7"/><path d="M10.6 9.5v1.8"/><path d="M10.6 13v1.5"/><path d="M10.6 16.6h.01"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.35-5.65"/><path d="M20 4.8v4.1h-4.1"/>',
  "chevron-right": '<path d="m9.5 6.5 5.5 5.5-5.5 5.5"/>',
  "chevron-down": '<path d="m6.5 9.5 5.5 5.5 5.5-5.5"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  activity: '<path d="M3.5 12h3.8l2.3-6.2 4.6 12.4 2.3-6.2h4"/>',
  "hard-drive":
    '<path d="M4.1 15 6.3 6.3a1.8 1.8 0 0 1 1.75-1.3h7.9A1.8 1.8 0 0 1 17.7 6.3L19.9 15"/><rect x="3.4" y="15" width="17.2" height="5" rx="1.5"/><path d="M7.2 17.5h.01"/><path d="M10.4 17.5h.01"/>',
  key:
    '<circle cx="8.2" cy="15.8" r="3.4"/><path d="m10.8 13.4 7-7"/><path d="m15.6 8.4 2 2"/><path d="m13.2 10.8 1.8 1.8"/>',
  flask:
    '<path d="M9 3.5h6"/><path d="M10 3.5v5.2L4.8 18a1.6 1.6 0 0 0 1.4 2.3h11.6a1.6 1.6 0 0 0 1.4-2.3L14 8.7V3.5"/><path d="M7.5 14h9"/>',
  search: '<circle cx="10.8" cy="10.8" r="6.3"/><path d="m15.5 15.5 4.3 4.3"/>',
  layers:
    '<path d="m12 3.8 8.4 4.5L12 12.8 3.6 8.3 12 3.8Z"/><path d="m3.6 12.3 8.4 4.5 8.4-4.5"/><path d="m3.6 16.2 8.4 4.5 8.4-4.5"/>',
  loader: '<circle cx="12" cy="12" r="8.6" stroke-dasharray="4 4.2"/><path d="M12 3.4v3"/>',
  trash:
    '<path d="M4.5 7h15"/><path d="M9 7V4.8h6V7"/><path d="m6.5 7 .8 12.1a1.4 1.4 0 0 0 1.4 1.3h6.6a1.4 1.4 0 0 0 1.4-1.3L17.5 7"/><path d="M10 11v5.5M14 11v5.5"/>',
  clock: '<circle cx="12" cy="12" r="8.6"/><path d="M12 7.6V12l3 1.9"/>',
};

export function icon(name: string, size = 18, className = ""): string {
  const body = ICON_BODIES[name] ?? ICON_BODIES.info;
  const classes = className ? `icon ${className}` : "icon";
  return (
    `<svg class="${classes}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" ` +
    `stroke="currentColor" stroke-width="1.65" stroke-linecap="round" stroke-linejoin="round" ` +
    `aria-hidden="true" focusable="false">${body}</svg>`
  );
}

/** 来源卡片与设置列表中的来源标记（静态标记，不含动态文本）。 */
export function sourceGlyph(kind: string): string {
  if (kind === "pi" || kind === "pi_default") {
    const mark = kind === "pi_default" ? "π₂" : "π";
    return `<span class="source-glyph source-glyph--pi" aria-hidden="true">${mark}</span>`;
  }
  if (kind === "token_monitor") {
    return `<span class="source-glyph" aria-hidden="true">${icon("activity", 19)}</span>`;
  }
  if (kind === "dsh") {
    return `<span class="source-glyph" aria-hidden="true">${icon("terminal", 19)}</span>`;
  }
  return `<span class="source-glyph" aria-hidden="true">${icon("archive", 19)}</span>`;
}
