import type { ConfirmationKey, RequiresCode } from "./types";

export interface DialogCallout {
  tone: "danger" | "warning" | "info";
  title: string;
  text: string;
}

/** 纯文本描述的自定义模态框；不使用浏览器 confirm/alert。 */
export interface DialogSpec {
  eyebrow: string;
  title: string;
  paragraphs: string[];
  bullets?: string[];
  callout?: DialogCallout;
  confirmLabel: string;
  cancelLabel: string;
  tone: "default" | "warning" | "danger";
  /** 确认按钮的额外 data 属性，仅用于调试/测试。 */
  intent?: string;
}

export interface ConfirmationSpec extends DialogSpec {
  requires: RequiresCode;
  flag: ConfirmationKey;
}

/**
 * 三种需要用户显式确认的高风险转换。
 * 这些确认位永远不会预先置为 true：每次后端返回 confirmation_required 时
 * 都展示对应模态框，用户确认后才在本次重试中携带相应确认位。
 */
export const CONFIRMATION_SPECS: Record<RequiresCode, ConfirmationSpec> = {
  raw_local: {
    requires: "raw_local",
    flag: "confirmRawLocal",
    tone: "warning",
    intent: "confirm-raw-local",
    eyebrow: "隐私确认 · 原始记录",
    title: "启用原始会话备份？",
    paragraphs: [
      "Pi 与 dsh 的会话文件包含完整的提示、回复、代码和工具输出，属于高敏感明文数据。",
      "启用后，这些文件会被完整复制进本地备份 ZIP。备份包不加密，请确保备份目录只留在你信任的本机位置。",
    ],
    bullets: [
      "只纳入白名单内的会话文件，不包含凭据、应用设置或缓存。",
      "如果同时启用了定时备份，之后的定时快照也会包含这些原始记录。",
    ],
    callout: {
      tone: "warning",
      title: "数据不会加密",
      text: "首版生成的快照是普通 ZIP。任何能打开备份目录的人，都可以读到其中的原始会话。",
    },
    confirmLabel: "我已了解，启用原始记录",
    cancelLabel: "暂不启用",
  },
  webdav: {
    requires: "webdav",
    flag: "confirmWebdav",
    tone: "warning",
    intent: "confirm-webdav",
    eyebrow: "云端确认 · WebDAV",
    title: "启用 WebDAV 上传？",
    paragraphs: [
      "启用后，每次本地生成并校验成功的 ZIP 都会上传到你配置的 WebDAV 远程目录。",
      "快照未加密。WebDAV 服务方以及任何能访问该账号或远程目录的人，都可以读取归档内容。",
    ],
    bullets: [
      "原始记录仍然默认禁止上传；是否允许原始上传是单独的设置与确认。",
      "密码只保存在系统凭据管理器，不会写入设置文件、日志或备份包。",
    ],
    callout: {
      tone: "warning",
      title: "云端副本是明文 ZIP",
      text: "请确认你信任所配置的 WebDAV 服务与远程目录的访问范围。",
    },
    confirmLabel: "我已了解，启用 WebDAV",
    cancelLabel: "暂不启用",
  },
  raw_webdav: {
    requires: "raw_webdav",
    flag: "confirmRawWebdav",
    tone: "danger",
    intent: "confirm-raw-webdav",
    eyebrow: "高风险确认 · 明文上云",
    title: "允许把原始会话上传到云端？",
    paragraphs: [
      "此操作会让未加密的明文 ZIP 离开本机：其中包含完整对话、代码、工具输出，以及用量归档与备份清单。",
      "云端可读。WebDAV 服务方、云盘同步方，或任何获得该账号、设备或共享链接的人，都可能看到这些内容。",
    ],
    bullets: [
      "原始会话可能包含你在终端里粘贴过的路径、密钥片段、内部代码与个人数据。",
      "只有在你确实需要异地留档，并已确认远程目录的访问控制时才应开启。",
    ],
    callout: {
      tone: "danger",
      title: "首版不提供加密或端到端保护",
      text: "云端可读明文 ZIP，未加密。如非必要，请保持禁止。",
    },
    confirmLabel: "我了解风险，仍允许原始上传",
    cancelLabel: "保持禁止",
  },
};

export function confirmationKeyFor(requires: string | null | undefined): ConfirmationKey | null {
  const spec = confirmationSpecFor(requires);
  return spec ? spec.flag : null;
}

export function confirmationSpecFor(requires: string | null | undefined): ConfirmationSpec | null {
  if (requires === "raw_local" || requires === "webdav" || requires === "raw_webdav") {
    return CONFIRMATION_SPECS[requires];
  }
  return null;
}

export function emptyConfirmationFlags(): Record<ConfirmationKey, boolean> {
  return {
    confirmRawLocal: false,
    confirmWebdav: false,
    confirmRawWebdav: false,
  };
}
