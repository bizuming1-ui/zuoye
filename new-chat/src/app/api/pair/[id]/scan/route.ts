import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { ensureSchema } from "@/db/ensure";
import { pairings } from "@/db/schema";
import { effectiveStatus, isUuid } from "@/lib/pairing";
import {
  clientIp,
  fail,
  json,
  newCode,
  newSecret,
  num,
  rateLimit,
  readJson,
  safeEqual,
  sha256,
  str,
} from "@/lib/security";

export const dynamic = "force-dynamic";

/** 手机扫码后调用：校验一次性令牌 -> 绑定手机密钥 -> 生成校验码显示在手机上 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  if (!isUuid(id)) return fail(404, "会话不存在");
  if (!rateLimit(`scan:${clientIp(req)}`, 30, 10 * 60 * 1000) || !rateLimit(`scan-id:${id}`, 10, 10 * 60 * 1000)) {
    return fail(429, "尝试次数过多");
  }
  const body = await readJson(req, 4096);
  const token = body ? str(body.token, 128) : "";
  if (!token) return fail(400, "缺少令牌");

  await ensureSchema();
  const [row] = await db.select().from(pairings).where(eq(pairings.id, id)).limit(1);
  if (!row || !safeEqual(sha256(token), row.tokenHash)) return fail(401, "二维码无效");

  const status = effectiveStatus(row);
  if (status === "expired") return fail(410, "二维码已过期，请在电脑上重新生成");
  if (status !== "pending") return fail(409, "二维码已被使用，请在电脑上重新生成");

  const d = (body?.device ?? {}) as Record<string, unknown>;
  const screen = (d.screen ?? {}) as Record<string, unknown>;
  const device = {
    userAgent: str(d.userAgent, 300),
    platform: str(d.platform, 60),
    language: str(d.language, 20),
    timezone: str(d.timezone, 60),
    touchPoints: num(d.touchPoints, 0, 20),
    screen: {
      w: num(screen.w, 0, 10000),
      h: num(screen.h, 0, 10000),
      dpr: num(screen.dpr, 0, 10),
    },
  };

  const phoneKey = newSecret();
  const code = newCode();
  // 条件更新保证“一次性”：并发扫码只有一个能成功
  const updated = await db
    .update(pairings)
    .set({
      status: "scanned",
      phoneKeyHash: sha256(phoneKey),
      code,
      device,
      lastSeenAt: new Date(),
    })
    .where(and(eq(pairings.id, id), eq(pairings.status, "pending")))
    .returning({ expiresAt: pairings.expiresAt });
  if (updated.length === 0) return fail(409, "二维码已被使用");

  return json({ ok: true, phoneKey, code, expiresAt: updated[0].expiresAt.toISOString() });
}
