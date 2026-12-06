export type HwButton = "home" | "volumeUp" | "volumeDown";

/** 统一的“设备驱动”接口：演示模式与真机 Agent 模式实现同一套操作，坐标均为 0~1 的归一化值 */
export interface Driver {
  readonly kind: "demo" | "agent";
  tap(x: number, y: number): Promise<void> | void;
  swipe(x1: number, y1: number, x2: number, y2: number, duration: number): Promise<void> | void;
  hold(x: number, y: number, duration: number): Promise<void> | void;
  button(name: HwButton): Promise<void> | void;
  lock(): Promise<void> | void;
  keys(text: string): Promise<void> | void;
}

export interface AgentInfo {
  ok: boolean;
  version: string;
  viewOnly: boolean;
  native: boolean;
  streaming: boolean;
  wda: boolean;
  wdaError?: string;
  osVersion?: string;
  osName?: string;
  width?: number;
  height?: number;
  frame?: { w: number; h: number };
  stats?: { frames: number; duplicates: number; bytes: number };
}

export interface PairedDevice {
  userAgent: string;
  platform: string;
  language: string;
  timezone: string;
  touchPoints: number;
  screen: { w: number; h: number; dpr: number };
}

export interface Telemetry {
  battery: number | null;
  charging: boolean | null;
  orientation: string;
  online: boolean;
  visible: boolean;
  network: string;
  sharing: boolean;
  viewport: { w: number; h: number };
  at: number;
}

export type LogLevel = "info" | "ok" | "warn" | "error";
export interface LogEntry {
  id: number;
  t: string;
  level: LogLevel;
  msg: string;
}

/** 从 UA 里解析 iOS 主版本号，如 "iPhone OS 17_4" -> 17 */
export function parseIosMajor(ua: string): number | null {
  const m = /OS (\d+)[_.](\d+)/.exec(ua);
  return m ? Number(m[1]) : null;
}

export function describeDevice(ua: string): string {
  const model = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "Android 设备" : "未知设备";
  const m = /OS (\d+)[_.](\d+)(?:[_.](\d+))?/.exec(ua);
  const ver = m ? ` · iOS ${m[1]}.${m[2]}${m[3] ? "." + m[3] : ""}` : "";
  const a = /Android (\d+(?:\.\d+)?)/.exec(ua);
  return model + (a ? ` · Android ${a[1]}` : ver);
}
