import { and, asc, eq, gt, sql } from "drizzle-orm";
import { db } from "@/db";
import { pairSignals, pairings } from "@/db/schema";
import { MAX_SIGNALS, authenticate, type Role } from "@/lib/pairing";
import { fail, json, num, rateLimit, readJson, str } from "@/lib/security";

export const dynamic = "force-dynamic";

const SEND_ALLOWED: Record<Role, Set<string>> = {
  phone: new Set(["offer", "ice", "telemetry", "bye"]),
  owner: new Set(["answer", "ice", "command", "bye"]),
};

/** 轮询：返回会话状态 + 发给自己的新消息；手机端的每次轮询同时作为心跳 */
export async function GET(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const auth = await authenticate(req, id);
  if (!auth.ok) return auth.res;
  const { row, role, status } = auth;

  if (role === "phone" && status !== "revoked" && status !== "expired") {
    await db.update(pairings).set({ lastSeenAt: new Date() }).where(eq(pairings.id, id));
  }

  const after = Math.max(0, Math.floor(Number(new URL(req.url).searchParams.get("after")) || 0));
  const messages =
    status === "confirmed"
      ? await db
          .select({ id: pairSignals.id, type: pairSignals.type, payload: pairSignals.payload })
          .from(pairSignals)
          .where(
            and(
              eq(pairSignals.pairingId, id),
              eq(pairSignals.toRole, role),
              gt(pairSignals.id, after),
            ),
          )
          .orderBy(asc(pairSignals.id))
          .limit(100)
      : [];

  return json({
    ok: true,
    status,
    expiresAt: row.expiresAt.toISOString(),
    lastSeenAt: row.lastSeenAt?.toISOString() ?? null,
    // 设备信息与遥测数据只给电脑端
    device: role === "owner" ? row.device : undefined,
    telemetry: role === "owner" ? row.telemetry : undefined,
    messages,
  });
}

/** 发送信令/指令/遥测 (仅 confirmed 状态可用，且按角色白名单限制类型) */
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const auth = await authenticate(req, id);
  if (!auth.ok) return auth.res;
  const { role, status } = auth;
  if (status !== "confirmed") return fail(409, "配对尚未确认或已失效");
  if (!rateLimit(`signal:${id}:${role}`, 600, 60 * 1000)) return fail(429, "发送过于频繁");

  const body = await readJson(req, 40_000);
  const type = body ? str(body.type, 24) : "";
  if (!body || !SEND_ALLOWED[role].has(type)) return fail(400, "不支持的消息类型");

  if (type === "telemetry") {
    const t = (body.payload ?? {}) as Record<string, unknown>;
    const telemetry = {
      battery: typeof t.battery === "number" ? num(t.battery, 0, 1) : null,
      charging: typeof t.charging === "boolean" ? t.charging : null,
      orientation: str(t.orientation, 30),
      online: t.online === true,
      visible: t.visible === true,
      network: str(t.network, 20),
      sharing: t.sharing === true,
      viewport: { w: num(t.w, 0, 10000), h: num(t.h, 0, 10000) },
      at: Date.now(),
    };
    await db
      .update(pairings)
      .set({ telemetry, lastSeenAt: new Date() })
      .where(eq(pairings.id, id));
    return json({ ok: true });
  }

  const payload = body.payload ?? null;
  if (JSON.stringify(payload).length > 32_000) return fail(413, "消息过大");

  const [{ count }] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(pairSignals)
    .where(eq(pairSignals.pairingId, id));
  if (count >= MAX_SIGNALS) return fail(429, "会话消息已达上限，请重新配对");

  await db.insert(pairSignals).values({
    pairingId: id,
    toRole: role === "owner" ? "phone" : "owner",
    type,
    payload,
  });
  return json({ ok: true });
}
