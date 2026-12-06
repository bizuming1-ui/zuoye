import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { pairSignals, pairings } from "@/db/schema";
import { MAX_CODE_ATTEMPTS, SESSION_TTL_MS, authenticate } from "@/lib/pairing";
import { fail, json, readJson, safeEqual, str } from "@/lib/security";

export const dynamic = "force-dynamic";

/**
 * 电脑端输入手机上显示的 6 位校验码来确认配对（防止二维码被他人抢先扫描）。
 * 连续输错 5 次会话直接作废。
 */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const auth = await authenticate(req, id, ["owner"]);
  if (!auth.ok) return auth.res;
  if (auth.status !== "scanned") return fail(409, "当前状态无法确认");

  const body = await readJson(req, 1024);
  const code = body ? str(body.code, 12).trim() : "";
  if (!/^\d{6}$/.test(code)) return fail(400, "请输入 6 位数字校验码");

  const [bumped] = await db
    .update(pairings)
    .set({ codeAttempts: sql`${pairings.codeAttempts} + 1` })
    .where(and(eq(pairings.id, id), eq(pairings.status, "scanned")))
    .returning({ attempts: pairings.codeAttempts });
  if (!bumped) return fail(409, "当前状态无法确认");

  if (!auth.row.code || !safeEqual(code, auth.row.code)) {
    if (bumped.attempts >= MAX_CODE_ATTEMPTS) {
      await db.update(pairings).set({ status: "revoked" }).where(eq(pairings.id, id));
      await db.delete(pairSignals).where(eq(pairSignals.pairingId, id));
      return fail(403, "校验码错误次数过多，会话已作废，请重新生成二维码");
    }
    return json(
      { ok: false, error: "校验码不正确", remaining: MAX_CODE_ATTEMPTS - bumped.attempts },
      403,
    );
  }

  await db
    .update(pairings)
    .set({
      status: "confirmed",
      confirmedAt: new Date(),
      expiresAt: new Date(Date.now() + SESSION_TTL_MS),
      code: null,
    })
    .where(eq(pairings.id, id));
  return json({ ok: true });
}
