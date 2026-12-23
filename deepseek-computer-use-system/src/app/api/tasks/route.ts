import { errorResponse } from "@/server/errors";
import { listTasks, startRun } from "@/server/agent/runner";
import type { Autonomy, Preset } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  try {
    return Response.json({ tasks: await listTasks() });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as {
      prompt?: string;
      taskId?: string;
      preset?: Preset;
      autonomy?: Autonomy;
    };
    const id = await startRun({
      prompt: String(body.prompt ?? ""),
      taskId: body.taskId,
      preset: body.preset,
      autonomy: body.autonomy,
    });
    return Response.json({ taskId: id });
  } catch (e) {
    return errorResponse(e);
  }
}
