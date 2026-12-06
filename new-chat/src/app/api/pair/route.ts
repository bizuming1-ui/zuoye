import { lt, sql } from "drizzle-orm";
import { db } from "@/db";
import { ensureSchema } from "@/db/ensure";
import { pairings } from "@/db/schema";
import { PENDING_TTL_MS } from "@/lib/pairing";
import { clientIp, fail, json, newSecret, rateLimit, sha256 } from "@/lib/security";

export const dynamic = "force-dynamic";

/** 创建配对会话：返回一次性令牌(放进二维码)和电脑端私有密钥 */
export async function POST(req: Request) {
  if (!rateLimit(`create:${clientIp(req)}`, 20, 10 * 60 * 1000)) {
    return fail(429, "请求过于频繁，请稍后再试");
  }
  await ensureSchema();

  // 顺手清理一天前的过期会话
  await db.delete(pairings).where(lt(pairings.expiresAt, sql`now() - interval '1 day'`));

  const token = newSecret();
  const ownerKey = newSecret();
  const expiresAt = new Date(Date.now() + PENDING_TTL_MS);
  const [row] = await db
    .insert(pairings)
    .values({ tokenHash: sha256(token), ownerKeyHash: sha256(ownerKey), expiresAt })
    .returning({ id: pairings.id });

  return json({ ok: true, id: row.id, token, ownerKey, expiresAt: expiresAt.toISOString() });
}
