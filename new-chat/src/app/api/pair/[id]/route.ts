import { eq } from "drizzle-orm";
import { db } from "@/db";
import { pairSignals, pairings } from "@/db/schema";
import { authenticate } from "@/lib/pairing";
import { json } from "@/lib/security";

export const dynamic = "force-dynamic";

/** 撤销配对（电脑或手机任意一方都可以随时断开） */
export async function DELETE(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const { id } = await ctx.params;
  const auth = await authenticate(req, id);
  if (!auth.ok) return auth.res;
  await db.update(pairings).set({ status: "revoked" }).where(eq(pairings.id, id));
  await db.delete(pairSignals).where(eq(pairSignals.pairingId, id));
  return json({ ok: true });
}
