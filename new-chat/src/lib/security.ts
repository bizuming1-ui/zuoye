import { createHash, randomBytes, randomInt, timingSafeEqual } from "crypto";

/** 256 位随机密钥 (base64url) */
export const newSecret = () => randomBytes(32).toString("base64url");

export const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/** 恒定时间比较，避免时序攻击 */
export function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/** 6 位校验码 (密码学安全随机) */
export const newCode = () => String(randomInt(0, 1_000_000)).padStart(6, "0");

type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();

/** 简易内存限流。返回 true 表示放行。 */
export function rateLimit(key: string, limit: number, windowMs: number): boolean {
  const now = Date.now();
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) if (v.resetAt < now) buckets.delete(k);
  }
  const b = buckets.get(key);
  if (!b || b.resetAt < now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return true;
  }
  b.count += 1;
  return b.count <= limit;
}

export function clientIp(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) return fwd.split(",")[0].trim().slice(0, 64);
  return req.headers.get("x-real-ip")?.slice(0, 64) ?? "unknown";
}

export function json(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: {
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}

export const fail = (status: number, error: string) => json({ ok: false, error }, status);

/** 带大小上限的 JSON 读取，非法输入返回 null */
export async function readJson(
  req: Request,
  maxBytes = 65536,
): Promise<Record<string, unknown> | null> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (declared > maxBytes) return null;
  try {
    const text = await req.text();
    if (text.length > maxBytes) return null;
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export const str = (v: unknown, max: number): string =>
  typeof v === "string" ? v.slice(0, max) : "";

export const num = (v: unknown, min: number, max: number, fallback = 0): number =>
  typeof v === "number" && Number.isFinite(v)
    ? Math.min(max, Math.max(min, v))
    : fallback;
