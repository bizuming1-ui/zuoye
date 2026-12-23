import fs from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { db, ensureDb } from "@/db";
import { taskEvents, tasks } from "@/db/schema";
import { getRun, stopRun } from "@/server/bus";
import { errorResponse, HttpError } from "@/server/errors";
import { subDir } from "@/server/paths";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(_req: Request, { params }: Ctx) {
  try {
    await ensureDb();
    const { id } = await params;
    const [row] = await db
      .select({ id: tasks.id, title: tasks.title, status: tasks.status, preset: tasks.preset, autonomy: tasks.autonomy })
      .from(tasks)
      .where(eq(tasks.id, id));
    if (!row) throw new HttpError(404, "Task not found");
    return Response.json({ task: { ...row, running: !!getRun(id) } });
  } catch (e) {
    return errorResponse(e);
  }
}

export async function DELETE(_req: Request, { params }: Ctx) {
  try {
    await ensureDb();
    const { id } = await params;
    stopRun(id);
    await db.delete(taskEvents).where(eq(taskEvents.taskId, id));
    await db.delete(tasks).where(eq(tasks.id, id));
    if (/^[\w-]+$/.test(id)) fs.rmSync(path.join(subDir("shots"), id), { recursive: true, force: true });
    return Response.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
