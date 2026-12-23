import { and, asc, eq, gt } from "drizzle-orm";
import { db, ensureDb } from "@/db";
import { taskEvents } from "@/db/schema";
import type { TaskEvent } from "@/lib/types";
import { subscribe } from "@/server/bus";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Server-Sent Events: replays persisted events after `Last-Event-ID` / ?after=,
 * then streams live events (including ephemeral token deltas).
 */
export async function GET(req: Request, { params }: Ctx) {
  const { id } = await params;
  await ensureDb();
  const url = new URL(req.url);
  const after = parseInt(req.headers.get("last-event-id") ?? url.searchParams.get("after") ?? "0", 10) || 0;
  const enc = new TextEncoder();

  let cleanup = () => {};
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let closed = false;
      let lastSeq = after;
      const buffer: TaskEvent[] = [];
      let replaying = true;

      const write = (chunk: string) => {
        if (closed) return;
        try {
          controller.enqueue(enc.encode(chunk));
        } catch {
          closed = true;
        }
      };
      const send = (e: TaskEvent) => {
        if (e.seq > 0) {
          if (e.seq <= lastSeq) return;
          lastSeq = e.seq;
          write(`id: ${e.seq}\ndata: ${JSON.stringify(e)}\n\n`);
        } else {
          write(`data: ${JSON.stringify(e)}\n\n`);
        }
      };

      // subscribe first so nothing is missed while replaying
      const unsubscribe = subscribe(id, (e) => (replaying ? buffer.push(e) : send(e)));
      const heartbeat = setInterval(() => write(`: ping\n\n`), 15000);
      cleanup = () => {
        closed = true;
        clearInterval(heartbeat);
        unsubscribe();
        try {
          controller.close();
        } catch {
          /* already closed */
        }
      };
      req.signal.addEventListener("abort", cleanup, { once: true });

      write(`retry: 1500\n\n`);
      try {
        const rows = await db
          .select()
          .from(taskEvents)
          .where(and(eq(taskEvents.taskId, id), gt(taskEvents.seq, after)))
          .orderBy(asc(taskEvents.seq));
        for (const r of rows) send({ seq: r.seq, type: r.type, data: r.data, ts: r.createdAt.getTime() });
      } catch (e) {
        console.error("[skydive] replay failed", e);
      }
      replaying = false;
      for (const e of buffer) send(e);
      buffer.length = 0;
      write(`data: ${JSON.stringify({ seq: 0, type: "replay.end", data: {}, ts: Date.now() })}\n\n`);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
