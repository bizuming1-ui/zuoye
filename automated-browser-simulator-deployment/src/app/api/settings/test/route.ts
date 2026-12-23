import { pingModels } from "@/server/deepseek";
import { errorResponse } from "@/server/errors";
import { getSettings } from "@/server/settings";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Verifies the saved (or just-typed) API key against the DeepSeek /models endpoint. */
export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as { apiKey?: string; baseUrl?: string };
    const s = await getSettings();
    const key = (body.apiKey ?? "").trim() || s.apiKey;
    const base = (body.baseUrl ?? "").trim().replace(/\/+$/, "") || s.baseUrl;
    if (!key) return Response.json({ ok: false, message: "No API key yet." });
    return Response.json(await pingModels(base, key));
  } catch (e) {
    return errorResponse(e);
  }
}
