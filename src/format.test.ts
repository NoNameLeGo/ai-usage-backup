import { describe, expect, it } from "vitest";

import {
  BACKUP_STAGES,
  backupStageVisual,
  escapeHtml,
  formatBytes,
  formatCompactDateTime,
  formatDate,
  formatDateTime,
  formatDuration,
  formatHistoryHeadline,
  formatRetentionSummary,
  formatScheduleSummary,
  formatSourceBreakdown,
  formatTime,
  historyStatusVisual,
  parseDateValue,
  sourceKindHint,
  sourceKindLabel,
  targetKindLabel,
  targetStatusVisual,
  triggerLabel,
  visibleSources,
} from "./format";
import type { SourceDescriptor, SourceSummary } from "./types";

describe("escapeHtml", () => {
  it("转义元素内容与属性值中所有危险字符", () => {
    expect(escapeHtml(`<img src=x onerror="alert('x')"> & more`)).toBe(
      "&lt;img src=x onerror=&quot;alert(&#39;x&#39;)&quot;&gt; &amp; more",
    );
    expect(escapeHtml("<script>alert(1)</script>")).toBe("&lt;script&gt;alert(1)&lt;/script&gt;");
  });

  it("对 null / undefined 返回空串，对数字与中文保持原样", () => {
    expect(escapeHtml(null)).toBe("");
    expect(escapeHtml(undefined)).toBe("");
    expect(escapeHtml(12.5)).toBe("12.5");
    expect(escapeHtml("备份概览 & 档案")).toBe("备份概览 &amp; 档案");
  });
});

describe("formatBytes", () => {
  it("按 1024 进制格式化并去掉多余的小数零", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1023)).toBe("1023 B");
    expect(formatBytes(1024)).toBe("1 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 ** 3)).toBe("5 GB");
    expect(formatBytes(1024 ** 4)).toBe("1 TB");
    expect(formatBytes(3_412_736)).toBe("3.25 MB");
    expect(formatBytes(123 * 1024 ** 2)).toBe("123 MB");
  });

  it("对 null、负数与非有限值显示破折号", () => {
    expect(formatBytes(null)).toBe("—");
    expect(formatBytes(undefined)).toBe("—");
    expect(formatBytes(-1)).toBe("—");
    expect(formatBytes(Number.NaN)).toBe("—");
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe("—");
  });
});

describe("formatDuration", () => {
  it("毫秒、秒与分钟级耗时都有可读输出", () => {
    expect(formatDuration(0)).toBe("0 毫秒");
    expect(formatDuration(380)).toBe("380 毫秒");
    expect(formatDuration(1000)).toBe("1 秒");
    expect(formatDuration(2380)).toBe("2.4 秒");
    expect(formatDuration(60_000)).toBe("1 分 00 秒");
    expect(formatDuration(125_400)).toBe("2 分 05 秒");
  });

  it("非法值回退为破折号", () => {
    expect(formatDuration(null)).toBe("—");
    expect(formatDuration(-5)).toBe("—");
    expect(formatDuration(Number.NaN)).toBe("—");
  });
});

describe("日期时间格式化（本机时区）", () => {
  it("解析 RFC3339 UTC 时间并转换为本地展示", () => {
    const iso = new Date(2026, 11, 22, 9, 5, 7).toISOString();
    expect(formatDateTime(iso)).toBe("2026-12-22 09:05");
    expect(formatDateTime(iso, true)).toBe("2026-12-22 09:05:07");
    expect(formatDate(iso)).toBe("2026-12-22");
    expect(formatTime(iso)).toBe("09:05");
    expect(formatTime(iso, true)).toBe("09:05:07");
    expect(formatCompactDateTime(iso)).toBe("12-22 09:05");
  });

  it("把不带时区的字符串（计划任务时间）按本地时间解析", () => {
    const parsed = parseDateValue("2026-12-23T09:00:00");
    expect(parsed).not.toBeNull();
    expect(parsed?.getHours()).toBe(9);
    expect(formatDateTime("2026-12-23T09:00:00")).toBe("2026-12-23 09:00");
    expect(formatDateTime("2026-12-23T09:00", true)).toBe("2026-12-23 09:00:00");
  });

  it("非法或缺失时间回退为破折号", () => {
    expect(parseDateValue("")).toBeNull();
    expect(parseDateValue(null)).toBeNull();
    expect(parseDateValue("not a date")).toBeNull();
    expect(parseDateValue("2026-13-01T09:00:00")).toBeNull();
    expect(parseDateValue("2026-02-30")).toBeNull();
    expect(parseDateValue("2026-12-23T24:00:00")).toBeNull();
    expect(formatDateTime(null)).toBe("—");
    expect(formatDate("invalid")).toBe("—");
    expect(formatTime(undefined)).toBe("—");
    expect(formatCompactDateTime("")).toBe("—");
  });
});

describe("状态与标签映射", () => {
  it("历史状态具有中文标签、语气与图标，且不单纯依赖颜色", () => {
    expect(historyStatusVisual("success")).toEqual({ label: "成功", tone: "ok", icon: "check-circle" });
    expect(historyStatusVisual("skipped")).toEqual({ label: "已跳过", tone: "neutral", icon: "skip" });
    expect(historyStatusVisual("partial_success")).toEqual({ label: "部分成功", tone: "warn", icon: "alert-circle" });
    expect(historyStatusVisual("failed")).toEqual({ label: "失败", tone: "danger", icon: "x-circle" });
    expect(historyStatusVisual("something_new").label).toBe("未知状态");
  });

  it("目标状态与触发方式有稳定中文名", () => {
    expect(targetStatusVisual("success").label).toBe("成功");
    expect(targetStatusVisual("skipped").label).toBe("已跳过");
    expect(targetStatusVisual("failed").tone).toBe("danger");
    expect(triggerLabel("manual")).toBe("手动");
    expect(triggerLabel("scheduled")).toBe("定时计划");
    expect(triggerLabel("cli")).toBe("命令行");
    expect(triggerLabel("unknown")).toBe("未知方式");
  });

  it("来源和目标类型有中文名与性质提示", () => {
    expect(sourceKindLabel("token_monitor")).toBe("Token Monitor");
    expect(sourceKindLabel("pi")).toBe("Pi");
    expect(sourceKindLabel("dsh")).toBe("dsh");
    expect(sourceKindLabel("pi_default")).toBe("Pi 附加默认目录");
    expect(sourceKindLabel("future")).toBe("future");
    expect(sourceKindHint("token_monitor")).toContain("用量归档");
    expect(sourceKindHint("pi")).toContain("原始会话");
    expect(sourceKindHint("dsh")).toContain("高敏感");
    expect(sourceKindHint("pi_default")).toContain("附加来源");
    expect(targetKindLabel("local")).toBe("本地目录");
    expect(targetKindLabel("webdav")).toBe("WebDAV 云端");
  });
});

describe("保留、定时与来源摘要", () => {
  it("保留策略支持两者、单独启用与都不启用", () => {
    expect(formatRetentionSummary({ maxCount: 5, maxTotalBytes: 5 * 1024 ** 3 })).toBe("最多 5 份 · 不超过 5 GB");
    expect(formatRetentionSummary({ maxCount: 5, maxTotalBytes: null })).toBe("最多 5 份");
    expect(formatRetentionSummary({ maxCount: null, maxTotalBytes: 1024 ** 3 })).toBe("不超过 1 GB");
    expect(formatRetentionSummary({ maxCount: null, maxTotalBytes: null })).toBe("不自动清理旧归档");
  });

  it("定时频率显示为每天 / 每 N 天 / 每 N 小时", () => {
    expect(formatScheduleSummary({ mode: "every_days", every: 1, hour: 9, minute: 0 })).toBe("每天 09:00");
    expect(formatScheduleSummary({ mode: "every_days", every: 3, hour: 7, minute: 5 })).toBe("每 3 天 07:05");
    expect(formatScheduleSummary({ mode: "every_hours", every: 4 })).toBe("每 4 小时");
    expect(formatScheduleSummary(null)).toBe("未设置频率");
  });

  it("来源摘要显示标签、文件数与大小，未知来源回退到 kind", () => {
    const sources: SourceSummary[] = [
      { kind: "token_monitor", label: "Token Monitor", fileCount: 5, totalBytes: 3_412_736 },
      { kind: "pi", label: "Pi", fileCount: 14, totalBytes: 21_876_326 },
      { kind: "future_source", label: "", fileCount: 1, totalBytes: 1024 },
      { kind: "raw_unknown", label: "原始来源", fileCount: 2, totalBytes: 2048 },
    ];
    expect(formatSourceBreakdown(sources)).toBe(
      "Token Monitor（5 个文件，3.25 MB）、Pi（14 个文件，20.9 MB）、future_source（1 个文件，1 KB）、原始来源（2 个文件，2 KB）",
    );
    expect(formatSourceBreakdown([])).toBe("—");
  });

  it("历史标题摘要区分跳过与正常运行", () => {
    expect(
      formatHistoryHeadline({
        trigger: "manual",
        status: "success",
        sources: [{ kind: "token_monitor", label: "Token Monitor" }, { kind: "pi" }],
      }),
    ).toBe("手动 · Token Monitor、Pi");
    expect(formatHistoryHeadline({ trigger: "scheduled", status: "skipped", sources: [{ kind: "token_monitor" }] })).toBe(
      "定时计划检查 · Token Monitor · 内容未变化",
    );
  });
});

describe("visibleSources（pi_default 仅在检测到时显示）", () => {
  const base: SourceDescriptor = {
    kind: "pi_default",
    label: "Pi 默认目录",
    description: "",
    available: false,
    resolvedPath: "",
    portablePath: "",
    fileCount: 0,
    totalBytes: 0,
    latestModified: null,
    selected: false,
    raw: true,
    isExtraPi: false,
    includedFiles: [],
    note: null,
  };
  const token: SourceDescriptor = { ...base, kind: "token_monitor", raw: false };

  it("默认隐藏未检测到、未选中的 pi_default", () => {
    expect(visibleSources([token, base]).map((source) => source.kind)).toEqual(["token_monitor"]);
  });

  it("可用、被选中或标记为附加根时显示", () => {
    expect(visibleSources([token, { ...base, available: true }]).map((source) => source.kind)).toEqual([
      "token_monitor",
      "pi_default",
    ]);
    expect(visibleSources([token, { ...base, selected: true }]).map((source) => source.kind)).toEqual([
      "token_monitor",
      "pi_default",
    ]);
    expect(visibleSources([token, { ...base, isExtraPi: true }]).map((source) => source.kind)).toEqual([
      "token_monitor",
      "pi_default",
    ]);
  });
});

describe("备份阶段", () => {
  it("阶段顺序完整且都带中文标签", () => {
    expect(BACKUP_STAGES.map((stage) => stage.stage)).toEqual([
      "scanning",
      "staging",
      "packaging",
      "verifying",
      "cleaning",
      "uploading",
    ]);
    expect(BACKUP_STAGES.find((stage) => stage.stage === "cleaning")?.requires).toBe("local");
    expect(BACKUP_STAGES.find((stage) => stage.stage === "uploading")?.requires).toBe("webdav");
    expect(backupStageVisual("done").label).toBe("完成");
    expect(backupStageVisual("skipped").label).toBe("已跳过");
    expect(backupStageVisual("staging").label).toBe("暂存文件");
    expect(backupStageVisual("unknown-stage").label).toBe("处理中");
  });
});
