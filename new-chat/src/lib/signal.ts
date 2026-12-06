import type { PairedDevice, Telemetry } from "@/lib/types";

export type Role = "owner" | "phone";

export interface SignalMessage {
  id: number;
  type: string;
  payload: unknown;
}

export interface SignalState {
  status: "pending" | "scanned" | "confirmed" | "revoked" | "expired";
  expiresAt: string;
  lastSeenAt: string | null;
  device?: PairedDevice | null;
  telemetry?: Telemetry | null;
}

interface Handlers {
  onState: (s: SignalState) => void;
  onMessage: (m: SignalMessage) => void;
  onFatal?: (reason: string) => void;
}

/** 基于短轮询的信令通道（无需 WebSocket 服务器，穿透各类代理/平台更稳） */
export class SignalClient {
  private after = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = true;
  private failures = 0;

  constructor(
    private readonly id: string,
    private readonly role: Role,
    private readonly key: string,
    private readonly handlers: Handlers,
    private readonly intervalMs = 800,
  ) {}

  private headers(): HeadersInit {
    return {
      [this.role === "owner" ? "x-owner-key" : "x-phone-key"]: this.key,
      "Content-Type": "application/json",
    };
  }

  start() {
    if (!this.stopped) return;
    this.stopped = false;
    void this.tick();
  }

  stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async tick() {
    if (this.stopped) return;
    try {
      const res = await fetch(`/api/pair/${this.id}/signal?after=${this.after}`, {
        headers: this.headers(),
        cache: "no-store",
      });
      if (res.status === 401 || res.status === 404) {
        this.stop();
        this.handlers.onFatal?.("会话不存在或密钥无效");
        return;
      }
      if (res.ok) {
        this.failures = 0;
        const data = (await res.json()) as SignalState & { messages: SignalMessage[] };
        this.handlers.onState(data);
        for (const m of data.messages ?? []) {
          this.after = Math.max(this.after, m.id);
          this.handlers.onMessage(m);
        }
        if (data.status === "revoked" || data.status === "expired") {
          this.stop();
          return;
        }
      } else if (++this.failures > 20) {
        this.stop();
        this.handlers.onFatal?.("服务器长时间无响应");
        return;
      }
    } catch {
      if (++this.failures > 30) {
        this.stop();
        this.handlers.onFatal?.("网络已断开");
        return;
      }
    }
    if (!this.stopped) this.timer = setTimeout(() => void this.tick(), this.intervalMs);
  }

  async send(type: string, payload?: unknown): Promise<boolean> {
    try {
      const res = await fetch(`/api/pair/${this.id}/signal`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({ type, payload }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  async revoke(): Promise<void> {
    this.stop();
    try {
      await fetch(`/api/pair/${this.id}`, { method: "DELETE", headers: this.headers(), keepalive: true });
    } catch {
      /* ignore */
    }
  }
}

export const RTC_CONFIG: RTCConfiguration = {
  iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
};
