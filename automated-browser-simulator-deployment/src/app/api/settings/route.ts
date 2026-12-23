import { errorResponse } from "@/server/errors";
import { getSettings, saveSettings, toPublic } from "@/server/settings";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  try {
    return Response.json({ settings: toPublic(await getSettings()) });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function PUT(req: Request) {
  try {
    const patch = (await req.json()) as Record<string, unknown>;
    await saveSettings(patch);
    return Response.json({ settings: toPublic(await getSettings()) });
  } catch (e) {
    return errorResponse(e);
  }
}
