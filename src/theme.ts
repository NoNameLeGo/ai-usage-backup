/**
 * 配色主题目录与切换对话框。
 *
 * - 档案纸：工具原生暖纸主题。
 * - Catppuccin：采用官方四套风味与准确色值
 *   （https://github.com/catppuccin/catppuccin，MIT；
 *    hex 数据来自 https://github.com/catppuccin/palette/blob/main/palette.json）。
 * - 主题立即应用并保存；不读取或写入任何凭据。
 */
import { normalizeError } from "./errors";
import { icon } from "./icons";
import type { ThemeId } from "./types";

export const THEME_STORAGE_KEY = "ai-usage-backup-theme";

export interface ThemePreview {
  bg: string;
  rail: string;
  panel: string;
  text: string;
  accent: string;
  accent2: string;
}

export interface ThemeDefinition {
  id: ThemeId;
  name: string;
  note: string;
  kind: string;
  dark: boolean;
  official: boolean;
  preview: ThemePreview;
  swatches: string[];
  themeColor: string;
}

export const THEMES: readonly ThemeDefinition[] = [
  {
    id: "archive",
    name: "档案纸",
    note: "暖纸、墨绿与琥珀；工具的原生档案室配色。",
    kind: "原生",
    dark: false,
    official: false,
    preview: {
      bg: "#f3efe6",
      rail: "#17251f",
      panel: "#faf7f0",
      text: "#17251f",
      accent: "#1f6b52",
      accent2: "#9a571b",
    },
    swatches: ["#f3efe6", "#1f6b52", "#9a571b", "#b34532", "#17251f"],
    themeColor: "#17251f",
  },
  {
    id: "catppuccin-latte",
    name: "Catppuccin Latte",
    note: "官方浅色风味：冷雾纸面与柔和绿意，保留深色书脊。",
    kind: "官方浅色",
    dark: false,
    official: true,
    preview: {
      bg: "#e6e9ef",
      rail: "#303446",
      panel: "#eff1f5",
      text: "#4c4f69",
      accent: "#486756",
      accent2: "#6f5e57",
    },
    swatches: ["#eff1f5", "#ccd0da", "#4c4f69", "#8839ef", "#40a02b", "#fe640b", "#d20f39"],
    themeColor: "#303446",
  },
  {
    id: "catppuccin-frappe",
    name: "Catppuccin Frappé",
    note: "官方深色风味：低饱和雾蓝、灰绿与奶油金。",
    kind: "官方深色",
    dark: true,
    official: true,
    preview: {
      bg: "#303446",
      rail: "#232634",
      panel: "#414559",
      text: "#c6d0f5",
      accent: "#a6d189",
      accent2: "#e5c890",
    },
    swatches: ["#303446", "#51576d", "#c6d0f5", "#ca9ee6", "#a6d189", "#ef9f76", "#e78284"],
    themeColor: "#303446",
  },
  {
    id: "catppuccin-macchiato",
    name: "Catppuccin Macchiato",
    note: "官方深色风味：暮蓝基底，柔彩绿与暖杏。",
    kind: "官方深色",
    dark: true,
    official: true,
    preview: {
      bg: "#24273a",
      rail: "#181926",
      panel: "#363a4f",
      text: "#cad3f5",
      accent: "#a6da95",
      accent2: "#eed49f",
    },
    swatches: ["#24273a", "#494d64", "#cad3f5", "#c6a0f6", "#a6da95", "#f5a97f", "#ed8796"],
    themeColor: "#24273a",
  },
  {
    id: "catppuccin-mocha",
    name: "Catppuccin Mocha",
    note: "官方深色风味：深邃靛墨，柔彩绿与暖杏。",
    kind: "官方深色",
    dark: true,
    official: true,
    preview: {
      bg: "#1e1e2e",
      rail: "#11111b",
      panel: "#313244",
      text: "#cdd6f4",
      accent: "#a6e3a1",
      accent2: "#f9e2af",
    },
    swatches: ["#1e1e2e", "#45475a", "#cdd6f4", "#cba6f7", "#a6e3a1", "#fab387", "#f38ba8"],
    themeColor: "#1e1e2e",
  },
] as const;

const THEME_IDS: readonly string[] = THEMES.map((theme) => theme.id);

export function isThemeId(value: unknown): value is ThemeId {
  return typeof value === "string" && THEME_IDS.includes(value);
}

export function themeById(id: string | null | undefined): ThemeDefinition {
  return THEMES.find((theme) => theme.id === id) ?? THEMES[0];
}

export function cachedTheme(): ThemeId {
  try {
    const stored = window.localStorage.getItem(THEME_STORAGE_KEY);
    return isThemeId(stored) ? stored : "archive";
  } catch {
    return "archive";
  }
}

/**
 * 应用主题到文档根节点，并同步浏览器颜色方案 / theme-color。
 * cache=true 时把选中的主题缓存到 localStorage，作为下次启动的首帧提示。
 * 后端 settings.json 始终是权威来源，启动后会以它为准校正。
 */
export function applyTheme(id: ThemeId | string, options: { cache?: boolean } = {}): void {
  const theme = themeById(id);
  const root = document.documentElement;
  root.dataset.theme = theme.id;
  root.style.colorScheme = theme.dark ? "dark" : "light";
  const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
  if (meta) meta.content = theme.themeColor;
  if (options.cache !== false) {
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, theme.id);
    } catch {
      // 缓存只是防闪烁提示，写入失败不影响主题使用。
    }
  }
}

export function themeTriggerHtml(theme: ThemeDefinition): string {
  const dots = theme.swatches
    .slice(0, 4)
    .map((color) => `<i style="background:${color}"></i>`)
    .join("");
  const kicker = theme.official ? "CATPPUCCIN" : "配色 / THEME";
  const title = theme.official ? theme.name.replace(/^Catppuccin\s+/, "") : theme.name;
  return (
    `<span class="rail-theme-swatches" aria-hidden="true">${dots}</span>` +
    `<span class="rail-theme-copy"><span class="rail-theme-kicker">${kicker}</span><span class="rail-theme-name">${title}</span></span>` +
    `<span class="rail-theme-icon" aria-hidden="true">${icon("layers", 16)}</span>`
  );
}

export interface ThemePickerOptions {
  current: ThemeId;
  onSelect: (theme: ThemeId) => Promise<void>;
}

const FOCUSABLE =
  'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * 打开可访问的配色选择模态框。选中即调用 onSelect（保存并应用）。
 * 保存失败时恢复原选择并在框内显示错误；Esc / 关闭按钮 / 完成后回到触发按钮。
 */
export function openThemePicker({ current, onSelect }: ThemePickerOptions): void {
  const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  let activeTheme = current;
  let busy = false;

  const overlay = make("div", "dialog-overlay theme-overlay");
  const dialog = make("div", "dialog theme-dialog");
  dialog.setAttribute("role", "dialog");
  dialog.setAttribute("aria-modal", "true");
  dialog.setAttribute("aria-labelledby", "theme-dialog-title");
  dialog.setAttribute("aria-describedby", "theme-dialog-desc");
  dialog.tabIndex = -1;

  const head = make("div", "theme-dialog-head");
  const top = make("div", "dialog-top");
  const stamp = make("span", "dialog-stamp");
  stamp.setAttribute("aria-hidden", "true");
  stamp.innerHTML = icon("layers", 22);
  top.append(stamp, make("p", "dialog-eyebrow", "外观 · CATPPUCCIN 调色板"));
  const closeX = make("button", "icon-btn theme-dialog-close");
  closeX.type = "button";
  closeX.setAttribute("aria-label", "关闭配色选择");
  closeX.innerHTML = icon("x", 18);
  head.append(top, closeX);

  const title = make("h2", "dialog-title", "选择配色主题");
  title.id = "theme-dialog-title";
  const desc = make(
    "p",
    "theme-dialog-desc",
    "切换后立即应用并保存。Catppuccin 四套风味使用官方色值；界面中的文字与强调色经过对比度适配。",
  );
  desc.id = "theme-dialog-desc";

  const fieldset = make("fieldset", "theme-fieldset");
  fieldset.append(make("legend", "sr-only", "配色主题"));
  const grid = make("div", "theme-grid");

  const radios = new Map<ThemeId, HTMLInputElement>();
  const options = new Map<ThemeId, HTMLLabelElement>();

  for (const theme of THEMES) {
    const label = make("label", "theme-option");
    label.dataset.themeOption = theme.id;

    const input = make("input", "sr-only theme-radio");
    input.type = "radio";
    input.name = "theme-choice";
    input.value = theme.id;
    input.checked = theme.id === activeTheme;
    input.setAttribute("aria-label", `${theme.name}，${theme.kind}。${theme.note}`);
    radios.set(theme.id, input);
    options.set(theme.id, label);

    const mini = make("span", "theme-mini");
    mini.setAttribute("aria-hidden", "true");
    mini.style.setProperty("--pv-bg", theme.preview.bg);
    mini.style.setProperty("--pv-rail", theme.preview.rail);
    mini.style.setProperty("--pv-panel", theme.preview.panel);
    mini.style.setProperty("--pv-text", theme.preview.text);
    mini.style.setProperty("--pv-accent", theme.preview.accent);
    mini.style.setProperty("--pv-accent2", theme.preview.accent2);
    const miniRail = make("span", "theme-mini-rail");
    for (const width of ["62%", "84%", "48%"]) {
      const row = make("i", "theme-mini-rail-row");
      row.style.width = width;
      miniRail.append(row);
    }
    const miniBody = make("span", "theme-mini-body");
    const lineA = make("i", "theme-mini-line theme-mini-line--title");
    const lineB = make("i", "theme-mini-line theme-mini-line--short");
    const chips = make("span", "theme-mini-chips");
    const chipA = make("i", "theme-mini-chip theme-mini-chip--primary");
    const chipB = make("i", "theme-mini-chip theme-mini-chip--warm");
    const chipC = make("i", "theme-mini-chip theme-mini-chip--panel");
    chips.append(chipA, chipB, chipC);
    miniBody.append(lineA, lineB, chips);
    mini.append(miniRail, miniBody);

    const copy = make("span", "theme-option-copy");
    const nameRow = make("span", "theme-option-heading");
    nameRow.append(make("span", "theme-option-name", theme.name));
    nameRow.append(make("span", `theme-option-kind${theme.dark ? " theme-option-kind--dark" : ""}`, theme.kind));
    const note = make("span", "theme-option-note", theme.note);
    const swatchRow = make("span", "theme-swatches");
    swatchRow.setAttribute("aria-hidden", "true");
    theme.swatches.forEach((color, index) => {
      const dot = make("i", index === 0 ? "theme-swatch theme-swatch--base" : "theme-swatch");
      dot.style.background = color;
      swatchRow.append(dot);
    });
    copy.append(nameRow, note, swatchRow);

    const check = make("span", "theme-option-check");
    check.setAttribute("aria-hidden", "true");
    check.innerHTML = icon("check", 14);

    label.append(input, mini, copy, check);
    grid.append(label);
  }
  fieldset.append(grid);

  const status = make("p", "theme-dialog-status");
  status.setAttribute("role", "status");
  status.setAttribute("aria-live", "polite");
  const error = make("p", "theme-dialog-error");
  error.setAttribute("role", "alert");
  error.hidden = true;

  const footer = make("div", "theme-dialog-footer");
  const attribution = make(
    "p",
    "theme-attribution",
    "Catppuccin · 官方 Latte / Frappé / Macchiato / Mocha（MIT）。色值来自 catppuccin/palette。",
  );
  const done = make("button", "btn btn-primary theme-done");
  done.type = "button";
  done.append(make("span", undefined, "完成"));
  footer.append(attribution, done);

  dialog.append(head, title, desc, fieldset, status, error, footer);
  overlay.append(dialog);
  document.body.append(overlay);
  document.documentElement.classList.add("dialog-open");

  const syncSelection = (): void => {
    for (const [id, label] of options) {
      const selected = id === activeTheme;
      label.classList.toggle("is-selected", selected);
      const input = radios.get(id);
      if (input) input.checked = selected;
    }
  };

  const setBusy = (value: boolean): void => {
    busy = value;
    dialog.setAttribute("aria-busy", value ? "true" : "false");
    for (const input of radios.values()) input.disabled = value;
    done.disabled = value;
    closeX.disabled = value;
    overlay.classList.toggle("is-busy", value);
  };

  const close = (): void => {
    if (busy) return;
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("focusin", onFocusIn, true);
    overlay.remove();
    document.documentElement.classList.remove("dialog-open");
    if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true });
  };

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== "Tab") return;
    const focusables = Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
      (node) => node.offsetParent !== null && !node.hasAttribute("disabled"),
    );
    if (focusables.length === 0) {
      event.preventDefault();
      dialog.focus({ preventScroll: true });
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    if (event.shiftKey && (document.activeElement === first || !dialog.contains(document.activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (document.activeElement === last || !dialog.contains(document.activeElement))) {
      event.preventDefault();
      first.focus();
    }
  };

  const onFocusIn = (event: FocusEvent): void => {
    if (event.target instanceof Node && !dialog.contains(event.target)) {
      const selected = radios.get(activeTheme);
      (selected ?? done).focus({ preventScroll: true });
    }
  };

  const onOverlayPointer = (event: PointerEvent): void => {
    if (event.target === overlay) close();
  };

  closeX.addEventListener("click", close);
  done.addEventListener("click", close);
  overlay.addEventListener("pointerdown", onOverlayPointer);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("focusin", onFocusIn, true);

  for (const [id, input] of radios) {
    input.addEventListener("change", () => {
      if (busy || !input.checked) return;
      error.hidden = true;
      status.textContent = "";
      setBusy(true);
      void onSelect(id)
        .then(() => {
          activeTheme = id;
          syncSelection();
          status.textContent = `已应用并保存：${themeById(id).name}`;
        })
        .catch((raw) => {
          const normalized = normalizeError(raw);
          syncSelection();
          error.textContent = `未能切换主题：${normalized.message}`;
          error.hidden = false;
          status.textContent = "";
          const selected = radios.get(activeTheme);
          selected?.focus({ preventScroll: true });
        })
        .finally(() => {
          setBusy(false);
          const selected = radios.get(activeTheme);
          if (selected) {
            selected.focus({ preventScroll: true });
          }
        });
    });
  }

  syncSelection();
  const initial = radios.get(activeTheme);
  initial?.focus({ preventScroll: true });
}
