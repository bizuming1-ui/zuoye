import { reply } from "@/server/bus";
import { errorResponse } from "@/server/errors";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Answer an approval request ({ callId, approved }) or an ask_user question ({ callId, answer }). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params;
    const body = (await req.json()) as { callId?: string; approved?: boolean; answer?: string };
    if (!body.callId) return Response.json({ error: "callId required" }, { status: 400 });
    const ok = reply(id, body.callId, { approved: body.approved, answer: body.answer });
    return Response.json({ ok });
  } catch (e) {
    return errorResponse(e);
  }
}
