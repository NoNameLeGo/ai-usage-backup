import { describe, expect, it } from "vitest";

import {
  anyRawSelected,
  applySettingsResult,
  convertDraftSizeUnit,
  draftFromSettings,
  draftToSettings,
  draftsEqual,
  getReadiness,
  parseAmountToBytes,
  selectionKeyForKind,
  selectionValue,
  validateDraft,
  withSourceSelection,
  type SettingsDraft,
} from "./settings-model";
import type { Bootstrap, SaveSettingsResult, Settings, SourceDescriptor } from "./types";

const baseSettings: Settings = {
  version: 1,
  theme: "archive",
  sources: { tokenMonitor: true, pi: false, dsh: false, piDefault: false },
  backupDir: "D:\\Backups\\ai-usage-backup-demo",
  retention: { maxCount: 5, maxTotalBytes: 5 * 1024 ** 3 },
  schedule: { enabled: false, frequency: { mode: "every_days", every: 1, hour: 9, minute: 0 } },
  webdav: {
    enabled: false,
    url: "https://dav.jianguoyun.com/dav/",
    username: "",
    remoteDir: "ai-usage-backup",
    allowRawUpload: false,
  },
  hideHostname: false,
};

function cloneSettings(settings: Settings): Settings {
  return JSON.parse(JSON.stringify(settings)) as Settings;
}

function cloneDraft(draft: SettingsDraft): SettingsDraft {
  return JSON.parse(JSON.stringify(draft)) as SettingsDraft;
}

describe("draftFromSettings / draftToSettings", () => {
  it("默认设置 → 草稿：5 份、5 GB、按天 09:00（未启用）、WebDAV 默认值", () => {
    const draft = draftFromSettings(baseSettings);
    expect(draft.maxCountEnabled).toBe(true);
    expect(draft.maxCount).toBe("5");
    expect(draft.maxBytesEnabled).toBe(true);
    expect(draft.maxBytesAmount).toBe("5");
    expect(draft.maxBytesUnit).toBe("GB");
    expect(draft.scheduleEnabled).toBe(false);
    expect(draft.scheduleMode).toBe("every_days");
    expect(draft.everyDays).toBe("1");
    expect(draft.hour).toBe("9");
    expect(draft.minute).toBe("0");
    expect(draft.webdavUrl).toBe("https://dav.jianguoyun.com/dav/");
    expect(draft.remoteDir).toBe("ai-usage-backup");
    expect(draft.allowRawUpload).toBe(false);
    expect(draft.hideHostname).toBe(false);
  });

  it("默认设置往返后与后端设置完全一致", () => {
    const draft = draftFromSettings(baseSettings);
    expect(draftToSettings(draft, baseSettings)).toEqual(baseSettings);
    expect(validateDraft(draft).ok).toBe(true);
  });

  it("草稿不编辑外观，但保存设置时必须保留已选的非默认主题", () => {
    const saved: Settings = { ...cloneSettings(baseSettings), theme: "catppuccin-mocha" };
    const draft = draftFromSettings(saved);
    expect(draftToSettings(draft, saved).theme).toBe("catppuccin-mocha");
    expect(draftToSettings(draft, baseSettings).theme).toBe("archive");
    expect("theme" in draft).toBe(false);
  });

  it("不限保留时关闭对应开关；重新开启时保留输入值", () => {
    const saved: Settings = { ...cloneSettings(baseSettings), retention: { maxCount: null, maxTotalBytes: null } };
    const draft = draftFromSettings(saved);
    expect(draft.maxCountEnabled).toBe(false);
    expect(draft.maxBytesEnabled).toBe(false);
    expect(draft.maxCount).toBe("5");
    expect(draft.maxBytesAmount).toBe("5");
    expect(draft.maxBytesUnit).toBe("GB");
    expect(draftToSettings(draft, saved).retention).toEqual({ maxCount: null, maxTotalBytes: null });

    const enabled: SettingsDraft = { ...draft, maxCountEnabled: true, maxBytesEnabled: true };
    expect(draftToSettings(enabled, saved).retention).toEqual({ maxCount: 5, maxTotalBytes: 5 * 1024 ** 3 });
  });

  it("MB/GB 初始化：仅 MB 时显示 MB，整 GB 时显示 GB", () => {
    const onlyBytes = (bytes: number): Settings => ({
      ...cloneSettings(baseSettings),
      retention: { maxCount: null, maxTotalBytes: bytes },
    });
    const mb = draftFromSettings(onlyBytes(1536 * 1024 ** 2));
    expect(mb.maxBytesEnabled).toBe(true);
    expect(mb.maxBytesAmount).toBe("1536");
    expect(mb.maxBytesUnit).toBe("MB");
    expect(draftToSettings(mb, onlyBytes(0)).retention).toEqual({ maxCount: null, maxTotalBytes: 1536 * 1024 ** 2 });

    const gb = draftFromSettings(onlyBytes(3 * 1024 ** 3));
    expect(gb.maxBytesAmount).toBe("3");
    expect(gb.maxBytesUnit).toBe("GB");
    expect(draftToSettings(gb, baseSettings).retention.maxTotalBytes).toBe(3 * 1024 ** 3);

    const odd = draftFromSettings(onlyBytes(1_000_000));
    expect(odd.maxBytesUnit).toBe("MB");
    expect(parseAmountToBytes(odd.maxBytesAmount, odd.maxBytesUnit)).not.toBeNull();
  });

  it("every_hours 与全部高级选项往返一致", () => {
    const custom: Settings = {
      version: 1,
      theme: "archive",
      sources: { tokenMonitor: true, pi: true, dsh: true, piDefault: false },
      backupDir: "D:\\Backups\\custom",
      retention: { maxCount: 12, maxTotalBytes: null },
      schedule: { enabled: true, frequency: { mode: "every_hours", every: 6 } },
      webdav: {
        enabled: true,
        url: "https://dav.example.com/dav/",
        username: "demo-user",
        remoteDir: "team/ai-usage-backup",
        allowRawUpload: true,
      },
      hideHostname: true,
    };
    const draft = draftFromSettings(custom);
    expect(draft.scheduleMode).toBe("every_hours");
    expect(draft.everyHours).toBe("6");
    expect(draft.maxBytesEnabled).toBe(false);
    expect(draftToSettings(draft, custom)).toEqual(custom);
    expect(validateDraft(draft).ok).toBe(true);
  });

  it("every_days 的间隔与时刻被正确编码", () => {
    const custom: Settings = {
      ...cloneSettings(baseSettings),
      schedule: { enabled: true, frequency: { mode: "every_days", every: 3, hour: 7, minute: 5 } },
    };
    const draft = draftFromSettings(custom);
    expect(draft).toMatchObject({ scheduleEnabled: true, everyDays: "3", hour: "7", minute: "5" });
    expect(draftToSettings(draft, custom).schedule).toEqual(custom.schedule);
  });

  it("转换时去除文本首尾空白；关闭 WebDAV 时强制 allowRawUpload=false", () => {
    const draft: SettingsDraft = {
      ...draftFromSettings(baseSettings),
      backupDir: "  D:\\Backups\\trimmed  ",
      webdavUrl: "  https://dav.example.com/dav/  ",
      webdavUsername: "  demo-user  ",
      remoteDir: "  team/archives  ",
      allowRawUpload: true,
      sources: { tokenMonitor: true, pi: true, dsh: false, piDefault: false },
    };
    const output = draftToSettings(draft, baseSettings);
    expect(output.backupDir).toBe("D:\\Backups\\trimmed");
    expect(output.webdav).toEqual({
      enabled: false,
      url: "https://dav.example.com/dav/",
      username: "demo-user",
      remoteDir: "team/archives",
      allowRawUpload: false,
    });
    expect(output.version).toBe(1);
  });

  it("WebDAV 未启用时，草稿不会把历史遗留的 allowRawUpload=true 带入下次保存", () => {
    const saved: Settings = {
      ...cloneSettings(baseSettings),
      webdav: { ...baseSettings.webdav, enabled: false, allowRawUpload: true },
    };
    const draft = draftFromSettings(saved);
    expect(draft.webdavEnabled).toBe(false);
    expect(draft.allowRawUpload).toBe(false);
    expect(draftToSettings(draft, saved).webdav.allowRawUpload).toBe(false);
  });
});

describe("convertDraftSizeUnit", () => {
  const draft = draftFromSettings(baseSettings);

  it("GB → MB 保持大小：5 GB → 5120 MB，再转回 5 GB", () => {
    const toMb = convertDraftSizeUnit(draft, "MB");
    expect(toMb.maxBytesAmount).toBe("5120");
    expect(toMb.maxBytesUnit).toBe("MB");
    const back = convertDraftSizeUnit(toMb, "GB");
    expect(back.maxBytesAmount).toBe("5");
    expect(back.maxBytesUnit).toBe("GB");
  });

  it("MB → GB 支持小数：2560 MB → 2.5 GB", () => {
    const mb: SettingsDraft = { ...cloneDraft(draft), maxBytesAmount: "2560", maxBytesUnit: "MB" };
    expect(convertDraftSizeUnit(mb, "GB")).toMatchObject({ maxBytesAmount: "2.5", maxBytesUnit: "GB" });
  });

  it("无法解析的数字只切换单位；相同单位返回原对象", () => {
    const invalid: SettingsDraft = { ...cloneDraft(draft), maxBytesAmount: "abc", maxBytesUnit: "GB" };
    expect(convertDraftSizeUnit(invalid, "MB")).toMatchObject({ maxBytesAmount: "abc", maxBytesUnit: "MB" });
    expect(convertDraftSizeUnit(draft, "GB")).toBe(draft);
  });
});

describe("validateDraft", () => {
  const valid = (): SettingsDraft => draftFromSettings(baseSettings);

  it("保留份数：1–10000 的整数，关闭时不校验", () => {
    for (const bad of ["0", "10001", "1.5", "-1", "abc", ""]) {
      const draft = { ...valid(), maxCount: bad };
      expect(validateDraft(draft).errors.maxCount, bad).toBeTruthy();
    }
    for (const good of ["1", "5", "10000"]) {
      expect(validateDraft({ ...valid(), maxCount: good }).ok, good).toBe(true);
    }
    expect(validateDraft({ ...valid(), maxCountEnabled: false, maxCount: "abc" }).ok).toBe(true);
  });

  it("保留总大小：MB/GB 正数，最多 4 位小数，关闭时不校验", () => {
    for (const bad of ["0", "0.0", "-2", "abc", "1.23456", "", "1e3", ".5"]) {
      const draft = { ...valid(), maxBytesAmount: bad };
      expect(validateDraft(draft).errors.maxBytes, bad).toBeTruthy();
    }
    expect(validateDraft({ ...valid(), maxBytesAmount: "1.5", maxBytesUnit: "GB" }).ok).toBe(true);
    expect(validateDraft({ ...valid(), maxBytesAmount: "512", maxBytesUnit: "MB" }).ok).toBe(true);
    expect(validateDraft({ ...valid(), maxBytesAmount: "9999999999999999", maxBytesUnit: "GB" }).errors.maxBytes).toBeTruthy();
    expect(validateDraft({ ...valid(), maxBytesEnabled: false, maxBytesAmount: "abc" }).ok).toBe(true);
  });

  it("定时：关闭时不校验；every_hours 为 1..23；every_days 间隔 1..365、时 0..23、分 0..59", () => {
    const disabled = { ...valid(), scheduleEnabled: false, everyDays: "999", hour: "99", minute: "99" };
    expect(validateDraft(disabled).ok).toBe(true);

    const hourly = { ...valid(), scheduleEnabled: true, scheduleMode: "every_hours" as const };
    expect(validateDraft({ ...hourly, everyHours: "1" }).ok).toBe(true);
    expect(validateDraft({ ...hourly, everyHours: "23" }).ok).toBe(true);
    expect(validateDraft({ ...hourly, everyHours: "0" }).errors.everyHours).toBeTruthy();
    expect(validateDraft({ ...hourly, everyHours: "24" }).errors.everyHours).toBeTruthy();
    expect(validateDraft({ ...hourly, everyHours: "2.5" }).errors.everyHours).toBeTruthy();

    const daily = { ...valid(), scheduleEnabled: true, scheduleMode: "every_days" as const };
    expect(validateDraft({ ...daily, everyDays: "1", hour: "0", minute: "0" }).ok).toBe(true);
    expect(validateDraft({ ...daily, everyDays: "365", hour: "23", minute: "59" }).ok).toBe(true);
    expect(validateDraft({ ...daily, everyDays: "0" }).errors.everyDays).toBeTruthy();
    expect(validateDraft({ ...daily, everyDays: "366" }).errors.everyDays).toBeTruthy();
    expect(validateDraft({ ...daily, hour: "24" }).errors.hour).toBeTruthy();
    expect(validateDraft({ ...daily, hour: "-1" }).errors.hour).toBeTruthy();
    expect(validateDraft({ ...daily, minute: "60" }).errors.minute).toBeTruthy();
    expect(validateDraft({ ...daily, minute: "1.5" }).errors.minute).toBeTruthy();
  });

  it("WebDAV：启用时校验 https、禁止 userinfo、用户名与相对目录", () => {
    const enabled = (): SettingsDraft => ({
      ...valid(),
      webdavEnabled: true,
      webdavUrl: "https://dav.jianguoyun.com/dav/",
      webdavUsername: "demo-user",
      remoteDir: "ai-usage-backup",
    });
    expect(validateDraft(enabled()).ok).toBe(true);
    expect(validateDraft({ ...enabled(), remoteDir: "team/用量 归档" }).ok).toBe(true);

    for (const badUrl of ["", "http://dav.jianguoyun.com/dav/", "ftp://example.com/", "https://user:pass@example.com/dav/", "https://user@example.com/dav/", "https://", "not a url"]) {
      expect(validateDraft({ ...enabled(), webdavUrl: badUrl }).errors.url, badUrl).toBeTruthy();
    }
    expect(validateDraft({ ...enabled(), webdavUsername: "   " }).errors.username).toBeTruthy();
    for (const badDir of ["", "/ai-usage-backup", "ai-usage-backup/", "team//archives", "team/./archives", "team/../archives", "..", ".", "team\\archives", "team/\u0001archives"]) {
      expect(validateDraft({ ...enabled(), remoteDir: badDir }).errors.remoteDir, badDir).toBeTruthy();
    }
    const off = { ...enabled(), webdavEnabled: false, webdavUrl: "http://bad", webdavUsername: "", remoteDir: "../bad" };
    expect(validateDraft(off).ok).toBe(true);
  });

  it("多个字段可同时报错，供表单聚焦第一个非法输入", () => {
    const draft: SettingsDraft = {
      ...valid(),
      maxCount: "0",
      maxBytesAmount: "abc",
      scheduleEnabled: true,
      everyDays: "999",
      hour: "24",
      minute: "99",
      webdavEnabled: true,
      webdavUrl: "http://bad",
      webdavUsername: "",
      remoteDir: "/bad/",
    };
    const result = validateDraft(draft);
    expect(result.ok).toBe(false);
    expect(Object.keys(result.errors).sort()).toEqual(
      ["everyDays", "hour", "maxBytes", "maxCount", "minute", "remoteDir", "url", "username"].sort(),
    );
  });
});

describe("来源选择辅助函数", () => {
  it("kind ↔ selection key 映射与默认值", () => {
    expect(selectionKeyForKind("token_monitor")).toBe("tokenMonitor");
    expect(selectionKeyForKind("pi")).toBe("pi");
    expect(selectionKeyForKind("dsh")).toBe("dsh");
    expect(selectionKeyForKind("pi_default")).toBe("piDefault");
    expect(selectionKeyForKind("other")).toBeNull();
    expect(selectionValue(baseSettings.sources, "token_monitor")).toBe(true);
    expect(selectionValue(baseSettings.sources, "pi")).toBe(false);
    expect(selectionValue(baseSettings.sources, "other")).toBe(false);
    expect(anyRawSelected(baseSettings.sources)).toBe(false);
    expect(anyRawSelected({ ...baseSettings.sources, pi: true })).toBe(true);
    expect(anyRawSelected({ ...baseSettings.sources, piDefault: true })).toBe(true);
  });

  it("withSourceSelection 返回新对象且不修改入参", () => {
    const original = cloneSettings(baseSettings);
    const next = withSourceSelection(original, "pi", true);
    expect(next).not.toBe(original);
    expect(next.sources.pi).toBe(true);
    expect(original.sources.pi).toBe(false);
    expect(withSourceSelection(original, "unknown", true)).toBe(original);
  });

  it("draftsEqual 对字段顺序相同/不同的草稿做稳定性比较", () => {
    const a = draftFromSettings(baseSettings);
    expect(draftsEqual(a, cloneDraft(a))).toBe(true);
    expect(draftsEqual(a, { ...cloneDraft(a), maxCount: "6" })).toBe(false);
    expect(draftsEqual(a, { ...cloneDraft(a), sources: { ...a.sources, pi: true } })).toBe(false);
  });
});

function descriptor(kind: string, patch: Partial<SourceDescriptor> = {}): SourceDescriptor {
  return {
    kind,
    label: kind,
    description: "",
    available: true,
    resolvedPath: "C:\\demo",
    portablePath: "%USERPROFILE%\\demo",
    fileCount: 2,
    totalBytes: 2048,
    latestModified: "2026-12-22T03:00:00Z",
    selected: false,
    raw: kind !== "token_monitor",
    isExtraPi: false,
    includedFiles: [],
    note: null,
    ...patch,
  };
}

function bootstrapWith(settings: Settings, sources: SourceDescriptor[]): Bootstrap {
  return {
    appVersion: "0.1.0",
    dataDir: "C:\\Users\\demo\\AppData\\Local\\ai-usage-backup",
    logFile: "C:\\Users\\demo\\AppData\\Local\\ai-usage-backup\\logs\\app.log",
    settings,
    sources,
    history: [],
    summary: {
      lastRun: null,
      lastSuccessAt: null,
      nextScheduledAt: null,
      archiveCount: 0,
      archiveBytes: 0,
      backupDirConfigured: settings.backupDir.trim().length > 0,
      latestOverLimit: false,
    },
    schedule: { enabled: false, registered: false, taskName: "AI Usage Backup", executablePath: null, nextRunAt: null, detail: null },
    webdavHasPassword: false,
    warnings: [],
  };
}

describe("getReadiness", () => {
  const token = descriptor("token_monitor", { selected: true });
  const pi = descriptor("pi", { fileCount: 14 });

  it("已配置目录且有可用来源与文件时允许开始", () => {
    const ready = getReadiness(bootstrapWith(baseSettings, [token, pi]));
    expect(ready).toEqual({ ready: true, blockers: [] });
  });

  it("既没有本地目录也没有启用 WebDAV 时给出引导", () => {
    const settings: Settings = { ...cloneSettings(baseSettings), backupDir: "" };
    const result = getReadiness(bootstrapWith(settings, [token]));
    expect(result.ready).toBe(false);
    expect(result.blockers).toHaveLength(1);
    expect(result.blockers[0]).toMatchObject({ code: "no_target", action: "settings-target" });
  });

  it("仅启用 WebDAV（无本地目录）也可开始备份", () => {
    const settings: Settings = {
      ...cloneSettings(baseSettings),
      backupDir: "",
      webdav: { ...baseSettings.webdav, enabled: true },
    };
    expect(getReadiness(bootstrapWith(settings, [token])).ready).toBe(true);
  });

  it("没有选择任何来源时提示先选择来源；同时缺目录时列出两个阻塞项", () => {
    const settings: Settings = {
      ...cloneSettings(baseSettings),
      backupDir: "",
      sources: { tokenMonitor: false, pi: false, dsh: false, piDefault: false },
    };
    const result = getReadiness(bootstrapWith(settings, [token]));
    expect(result.ready).toBe(false);
    expect(result.blockers.map((blocker) => blocker.code)).toEqual(["no_target", "no_sources"]);
    expect(result.blockers[1]).toMatchObject({ action: "settings-sources" });
  });

  it("已选来源都不可用时提示重新检测", () => {
    const unavailable = descriptor("token_monitor", { available: false, fileCount: 0, totalBytes: 0, selected: true });
    const result = getReadiness(bootstrapWith(baseSettings, [unavailable]));
    expect(result.ready).toBe(false);
    expect(result.blockers[0]).toMatchObject({ code: "sources_unavailable", action: "detect" });
  });

  it("已选来源目录可用但没有任何白名单文件时提示 no_files", () => {
    const empty = descriptor("token_monitor", { fileCount: 0, totalBytes: 0, selected: true });
    const result = getReadiness(bootstrapWith(baseSettings, [empty]));
    expect(result.ready).toBe(false);
    expect(result.blockers[0]).toMatchObject({ code: "no_files", action: "detect" });
  });

  it("所选来源描述符缺失同样视为不可用；混合可用与不可用来源时可继续", () => {
    const piOnly = withSourceSelection(withSourceSelection(baseSettings, "token_monitor", false), "pi", true);
    expect(getReadiness(bootstrapWith(piOnly, [token])).blockers[0]?.code).toBe("sources_unavailable");
    const piSelected = withSourceSelection(baseSettings, "pi", true);

    const tokenDown = descriptor("token_monitor", { available: false, fileCount: 0, totalBytes: 0, selected: true });
    const piUp = descriptor("pi", { selected: true, fileCount: 14 });
    expect(getReadiness(bootstrapWith(piSelected, [tokenDown, piUp])).ready).toBe(true);
  });
});

describe("applySettingsResult", () => {
  it("合并保存结果：设置、计划状态、来源选中态、下次计划与目录标记", () => {
    const settings: Settings = {
      ...cloneSettings(baseSettings),
      backupDir: "",
      schedule: { enabled: true, frequency: { mode: "every_days", every: 1, hour: 9, minute: 0 } },
    };
    const before = bootstrapWith(baseSettings, [
      descriptor("token_monitor", { selected: true }),
      descriptor("pi", { selected: false }),
    ]);
    const result: SaveSettingsResult = {
      settings,
      schedule: {
        enabled: true,
        registered: true,
        taskName: "AI Usage Backup",
        executablePath: "C:\\app\\ai-usage-backup.exe",
        nextRunAt: "2026-12-23T09:00:00",
        detail: null,
      },
      warnings: ["计划任务已更新"],
    };
    const after = applySettingsResult(before, result);
    expect(after.settings).toEqual(settings);
    expect(after.schedule).toEqual(result.schedule);
    expect(after.warnings).toEqual(["计划任务已更新"]);
    expect(after.sources.find((source) => source.kind === "pi")?.selected).toBe(false);
    expect(after.summary.nextScheduledAt).toBe("2026-12-23T09:00:00");
    expect(after.summary.backupDirConfigured).toBe(false);
    expect(after.webdavHasPassword).toBe(before.webdavHasPassword);
    expect(applySettingsResult(before, { ...result, schedule: { ...result.schedule, enabled: false, nextRunAt: null } }).summary.nextScheduledAt).toBeNull();
  });
});
