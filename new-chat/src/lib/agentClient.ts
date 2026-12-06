import type { AgentInfo, Driver, HwButton } from "@/lib/types";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

/**
 * 只允许回环地址：令牌与画面绝不会被发往任何远程主机，
 * 即便有人诱导你把地址填成别的服务器也会被拒绝。
 */
export function normalizeAgentBase(input: string): string | null {
  try {
    const u = new URL(input.trim());
    if (u.protocol !== "http:" || !LOOPBACK_HOSTS.has(u.hostname)) return null;
    if (u.username || u.password) return null;
    return `${u.protocol}//${u.host}`;
  } catch {
    return null;
  }
}

export class AgentError extends Error {
  constructor(
    message: string,
    public status?: number,
  ) {
    super(message);
  }
}

const MAX_FRAME_BYTES = 12 * 1024 * 1024;

export class AgentClient implements Driver {
  readonly kind = "agent" as const;

  constructor(
    public readonly base: string,
    private readonly token: string,
  ) {}

  private auth(json = false): HeadersInit {
    return {
      Authorization: `Bearer ${this.token}`,
      ...(json ? { "Content-Type": "application/json" } : {}),
    };
  }

  private async parse(res: Response): Promise<Record<string, unknown>> {
    let data: Record<string, unknown> = {};
    try {
      data = (await res.json()) as Record<string, unknown>;
    } catch {
      /* ignore */
    }
    if (!res.ok) {
      const fallback: Record<number, string> = {
        401: "令牌不正确",
        403: "Agent 拒绝了本页面的来源（启动 Agent 时需加 --allow-origin 本页面地址），或处于只读模式",
        429: "操作过于频繁或认证被临时锁定",
        502: "Agent 无法联系 WebDriverAgent（手机上的 WDA 是否在运行？）",
      };
      throw new AgentError(String(data.error ?? fallback[res.status] ?? `HTTP ${res.status}`), res.status);
    }
    return data;
  }

  private async call(path: string, init?: RequestInit): Promise<Record<string, unknown>> {
    try {
      return await this.parse(await fetch(this.base + path, { cache: "no-store", ...init }));
    } catch (e) {
      if (e instanceof AgentError) throw e;
      throw new AgentError("无法连接本地 Agent：请确认它已启动、端口正确，并使用 Chrome / Edge / Firefox 访问");
    }
  }

  static async health(base: string): Promise<{ name: string; version: string; native: boolean; viewOnly: boolean }> {
    try {
      const res = await fetch(base + "/health", { cache: "no-store" });
      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok || data.name !== "imirror-agent") throw new AgentError(String(data.error ?? "不是 iMirror Agent"), res.status);
      return data as never;
    } catch (e) {
      if (e instanceof AgentError) throw e;
      throw new AgentError("无法连接本地 Agent：请确认它已启动、端口正确，并使用 Chrome / Edge / Firefox 访问");
    }
  }

  async info(): Promise<AgentInfo> {
    return (await this.call("/v1/info", { headers: this.auth() })) as unknown as AgentInfo;
  }

  private post(path: string, body: Record<string, unknown>) {
    return this.call(path, { method: "POST", headers: this.auth(true), body: JSON.stringify(body) }).then(() => undefined);
  }

  tap(x: number, y: number) {
    return this.post("/v1/tap", { x, y });
  }
  swipe(x1: number, y1: number, x2: number, y2: number, duration: number) {
    return this.post("/v1/swipe", { x1, y1, x2, y2, duration });
  }
  hold(x: number, y: number, duration: number) {
    return this.post("/v1/hold", { x, y, duration });
  }
  button(name: HwButton) {
    return this.post("/v1/button", { name });
  }
  lock() {
    return this.post("/v1/lock", {});
  }
  keys(text: string) {
    return this.post("/v1/keys", { text });
  }
  quality(fps: number, scale: number, quality: number) {
    return this.post("/v1/quality", { fps, scale, quality });
  }

  async screenshot(): Promise<Blob> {
    try {
      const res = await fetch(this.base + "/v1/screenshot", { headers: this.auth(), cache: "no-store" });
      if (!res.ok) return Promise.reject(new AgentError("截图失败", res.status));
      return await res.blob();
    } catch (e) {
      if (e instanceof AgentError) throw e;
      throw new AgentError("无法连接本地 Agent");
    }
  }

  /**
   * 读取 [uint32 大端长度][JPEG 字节] 的二进制帧流。
   * 长度 0 为心跳。令牌走 Authorization 头，不会出现在 URL / 历史记录里。
   */
  async stream(onFrame: (jpeg: Uint8Array) => void, signal: AbortSignal, onOpen?: () => void): Promise<void> {
    let res: Response;
    try {
      res = await fetch(this.base + "/v1/stream", { headers: this.auth(), cache: "no-store", signal });
    } catch (e) {
      if (signal.aborted) return;
      throw new AgentError("无法连接本地 Agent 画面流");
    }
    if (!res.ok || !res.body) {
      await this.parse(res);
      throw new AgentError("画面流不可用");
    }
    onOpen?.();

    const reader = res.body.getReader();
    let acc = new Uint8Array(1 << 20);
    let len = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) throw new AgentError("画面流已结束");
        if (len + value.length > acc.length) {
          const next = new Uint8Array(Math.max(acc.length * 2, len + value.length));
          next.set(acc.subarray(0, len));
          acc = next;
        }
        acc.set(value, len);
        len += value.length;

        while (len >= 4) {
          const n = new DataView(acc.buffer, acc.byteOffset, 4).getUint32(0, false);
          if (n > MAX_FRAME_BYTES) throw new AgentError("收到异常帧，已断开");
          if (n === 0) {
            acc.copyWithin(0, 4, len);
            len -= 4;
            continue;
          }
          if (len < 4 + n) break;
          onFrame(acc.slice(4, 4 + n));
          acc.copyWithin(0, 4 + n, len);
          len -= 4 + n;
        }
      }
    } finally {
      reader.cancel().catch(() => undefined);
    }
  }
}
