import { afterEach, describe, expect, it, vi } from "vitest";

import { THEMES, applyTheme, cachedTheme, isThemeId, themeById, themeTriggerHtml } from "./theme";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Catppuccin 主题目录", () => {
  it("包含原生档案纸和四套官方风味，使用准确官方色值", () => {
    expect(THEMES.map((theme) => theme.id)).toEqual([
      "archive",
      "catppuccin-latte",
      "catppuccin-frappe",
      "catppuccin-macchiato",
      "catppuccin-mocha",
    ]);
    expect(THEMES.filter((theme) => theme.official)).toHaveLength(4);
    expect(themeById("catppuccin-latte").swatches).toEqual([
      "#eff1f5",
      "#ccd0da",
      "#4c4f69",
      "#8839ef",
      "#40a02b",
      "#fe640b",
      "#d20f39",
    ]);
    expect(themeById("catppuccin-frappe").swatches).toEqual([
      "#303446",
      "#51576d",
      "#c6d0f5",
      "#ca9ee6",
      "#a6d189",
      "#ef9f76",
      "#e78284",
    ]);
    expect(themeById("catppuccin-macchiato").swatches).toEqual([
      "#24273a",
      "#494d64",
      "#cad3f5",
      "#c6a0f6",
      "#a6da95",
      "#f5a97f",
      "#ed8796",
    ]);
    expect(themeById("catppuccin-mocha").swatches).toEqual([
      "#1e1e2e",
      "#45475a",
      "#cdd6f4",
      "#cba6f7",
      "#a6e3a1",
      "#fab387",
      "#f38ba8",
    ]);
    expect(themeById("catppuccin-mocha").preview).toMatchObject({
      bg: "#1e1e2e",
      rail: "#11111b",
      panel: "#313244",
      text: "#cdd6f4",
      accent: "#a6e3a1",
    });
  });

  it("只接受白名单主题 id，未知值安全回退到档案纸", () => {
    expect(isThemeId("archive")).toBe(true);
    expect(isThemeId("catppuccin-mocha")).toBe(true);
    expect(isThemeId("catppuccin-neon")).toBe(false);
    expect(isThemeId(null)).toBe(false);
    expect(themeById("not-a-theme").id).toBe("archive");
    expect(themeById(undefined).id).toBe("archive");
  });

  it("侧栏触发按钮显示简短名称并带主题色块", () => {
    const mocha = themeTriggerHtml(themeById("catppuccin-mocha"));
    expect(mocha).toContain("CATPPUCCIN");
    expect(mocha).toContain(">Mocha<");
    expect(mocha).not.toContain(">Catppuccin Mocha<");
    expect(mocha).toContain("background:#1e1e2e");
    const archive = themeTriggerHtml(themeById("archive"));
    expect(archive).toContain("配色 / THEME");
    expect(archive).toContain(">档案纸<");
  });
});

describe("主题应用与缓存", () => {
  it("applyTheme 写入 data-theme、color-scheme 和 theme-color，并缓存选择", () => {
    const setItem = vi.fn();
    const meta = { content: "#17251f" };
    const documentElement = { dataset: {} as Record<string, string>, style: { colorScheme: "" } };
    vi.stubGlobal("document", {
      documentElement,
      querySelector: (selector: string) => (selector === 'meta[name="theme-color"]' ? meta : null),
    });
    vi.stubGlobal("window", { localStorage: { setItem, getItem: () => null } });

    applyTheme("catppuccin-mocha");
    expect(documentElement.dataset.theme).toBe("catppuccin-mocha");
    expect(documentElement.style.colorScheme).toBe("dark");
    expect(meta.content).toBe("#1e1e2e");
    expect(setItem).toHaveBeenCalledWith("ai-usage-backup-theme", "catppuccin-mocha");

    applyTheme("catppuccin-latte", { cache: false });
    expect(documentElement.dataset.theme).toBe("catppuccin-latte");
    expect(documentElement.style.colorScheme).toBe("light");
    expect(setItem).toHaveBeenCalledTimes(1);
  });

  it("cachedTheme 只接受有效值，损坏的缓存回退到档案纸", () => {
    vi.stubGlobal("window", {
      localStorage: { getItem: () => "catppuccin-macchiato" as string | null },
    });
    expect(cachedTheme()).toBe("catppuccin-macchiato");
    vi.stubGlobal("window", { localStorage: { getItem: () => "bogus" } });
    expect(cachedTheme()).toBe("archive");
    vi.stubGlobal("window", {
      localStorage: {
        getItem: () => {
          throw new Error("blocked");
        },
      },
    });
    expect(cachedTheme()).toBe("archive");
  });
});
