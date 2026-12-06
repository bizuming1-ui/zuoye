import { eq } from "drizzle-orm";
import { db } from "@/db";
import { ensureSchema } from "@/db/ensure";
import { pairings, type Pairing } from "@/db/schema";
import { fail, safeEqual, sha256 } from "@/lib/security";

export type Role = "owner" | "phone";
export type PairStatus = "pending" | "scanned" | "confirmed" | "revoked" | "expired";

export const PENDING_TTL_MS = 5 * 60 * 1000;
export const SESSION_TTL_MS = 60 * 60 * 1000;
export const MAX_CODE_ATTEMPTS = 5;
export const MAX_SIGNALS = 600;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: string) => UUID_RE.test(v);

export function effectiveStatus(row: Pairing): PairStatus {
  if (row.status === "revoked") return "revoked";
  if (row.expiresAt.getTime() < Date.now()) return "expired";
  return row.status as PairStatus;
}

type AuthOk = { ok: true; row: Pairing; role: Role; status: PairStatus };
type AuthFail = { ok: false; res: Response };

/**
 * 统一鉴权：电脑端使用 x-owner-key，手机端使用 x-phone-key。
 * 对不存在的会话与错误密钥给出不同的状态码前先做格式校验，避免枚举。
 */
export async function authenticate(
  req: Request,
  id: string,
  allowed: Role[] = ["owner", "phone"],
): Promise<AuthOk | AuthFail> {
  if (!isUuid(id)) return { ok: false, res: fail(404, "会话不存在") };
  await ensureSchema();
  const [row] = await db.select().from(pairings).where(eq(pairings.id, id)).limit(1);
  if (!row) return { ok: false, res: fail(404, "会话不存在") };

  let role: Role | null = null;
  const ownerKey = req.headers.get("x-owner-key");
  const phoneKey = req.headers.get("x-phone-key");
  if (ownerKey && allowed.includes("owner") && safeEqual(sha256(ownerKey), row.ownerKeyHash)) {
    role = "owner";
  } else if (
    phoneKey &&
    row.phoneKeyHash &&
    allowed.includes("phone") &&
    safeEqual(sha256(phoneKey), row.phoneKeyHash)
  ) {
    role = "phone";
  }
  if (!role) return { ok: false, res: fail(401, "未授权") };
  return { ok: true, row, role, status: effectiveStatus(row) };
}
