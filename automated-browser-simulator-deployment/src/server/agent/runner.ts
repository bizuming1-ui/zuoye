import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { desc, eq, sql } from "drizzle-orm";
import { db, ensureDb } from "@/db";
import { taskEvents, tasks } from "@/db/schema";
import type { Autonomy, ChatMessage, ContentPart, EventData, Preset, TaskEvent, TaskStatus, ToolCall } from "@/lib/types";
import { getRun, publish, registerRun, unregisterRun, type Reply, type Run } from "../bus";
import { chatStream, type Thinking } from "../deepseek";
import { HttpError } from "../errors";
import { subDir } from "../paths";
import { guiAvailable, warmUpGui } from "../platform/gui";
import { getSettings, type AppSettings } from "../settings";
import { buildSystemPrompt } from "./prompt";
import { assessRisk, needsApproval, READ_ONLY_TOOLS } from "./risk";
import { buildTools, clip, executeTool, type ToolContext, type ToolResult } from "./tools";

const PARALLEL_SAFE = new Set(["read_file", "list_directory", "fetch_url", "web_search"]);
const KEEP_SCREENSHOTS = 2;

function titleFrom(prompt: string): string {
  const t = prompt.replace(/\s+/g, " ").trim();
  return t.length > 70 ? t.slice(0, 67) + "…" : t || "New task";
}

/* -------------------------------------------------------------------------- */
/*  Events                                                                    */
/* -------------------------------------------------------------------------- */

function emit(run: Run, type: string, data: EventData = {}, persist = true): void {
  const ev: TaskEvent = { seq: persist ? ++run.seq : 0, type, data, ts: Date.now() };
  publish(run.taskId, ev);
  if (persist) {
    const seq = ev.seq;
    run.writeChain = run.writeChain
      .then(async () => {
        await db.insert(taskEvents).values({ taskId: run.taskId, seq, type, data });
      })
      .catch((e) => console.error("[skydive] failed to persist event", e));
  }
}

async function setStatus(taskId: string, status: TaskStatus, extra: Partial<typeof tasks.$inferInsert> = {}) {
  await db
    .update(tasks)
    .set({ status, updatedAt: new Date(), ...extra })
    .where(eq(tasks.id, taskId));
}

/* -------------------------------------------------------------------------- */
/*  Public API                                                                */
/* -------------------------------------------------------------------------- */

export async function startRun(input: {
  taskId?: string;
  prompt: string;
  preset?: Preset;
  autonomy?: Autonomy;
}): Promise<string> {
  await ensureDb();
  const prompt = input.prompt.trim();
  if (!prompt) throw new HttpError(400, "Please describe what you want done.");
  const settings = await getSettings();
  if (!settings.apiKey) throw new HttpError(400, "Add your DeepSeek API key in Settings first.");

  const preset = input.preset ?? settings.defaultPreset;
  const autonomy = input.autonomy ?? settings.defaultAutonomy;

  let taskId = input.taskId;
  let history: ChatMessage[] = [];
  if (taskId) {
    if (getRun(taskId)) throw new HttpError(409, "This task is still running.");
    const [row] = await db.select().from(tasks).where(eq(tasks.id, taskId));
    if (!row) throw new HttpError(404, "Task not found.");
    history = (row.messages as ChatMessage[]) ?? [];
    await setStatus(taskId, "running", { preset, autonomy });
  } else {
    taskId = randomUUID();
    await db.insert(tasks).values({ id: taskId, title: titleFrom(prompt), status: "running", preset, autonomy });
  }

  const [{ max }] = await db
    .select({ max: sql<number>`coalesce(max(${taskEvents.seq}), 0)` })
    .from(taskEvents)
    .where(eq(taskEvents.taskId, taskId));

  const run: Run = {
    taskId,
    abort: new AbortController(),
    seq: Number(max) || 0,
    pending: new Map(),
    writeChain: Promise.resolve(),
  };
  registerRun(run);

  void execute(run, settings, history, prompt, preset, autonomy)
    .catch((e) => console.error("[skydive] run crashed", e))
    .finally(() => unregisterRun(taskId!));

  return taskId;
}

/* -------------------------------------------------------------------------- */
/*  Agent loop                                                                */
/* -------------------------------------------------------------------------- */

function persistable(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m) => {
    if (m.role === "user" && Array.isArray(m.content)) {
      const text = m.content
        .map((p) => (p.type === "text" ? p.text : "[screenshot omitted]"))
        .join("\n");
      return { role: "user", content: text };
    }
    return m;
  });
}

function pruneImages(messages: ChatMessage[], keep: number) {
  let seen = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role !== "user" || !Array.isArray(m.content)) continue;
    if (!m.content.some((p) => p.type === "image_url")) continue;
    seen++;
    if (seen > keep) {
      messages[i] = {
        role: "user",
        content: m.content.map((p) => (p.type === "text" ? p : { type: "text" as const, text: "[older screenshot removed]" })),
      };
    }
  }
}

function saveShotFactory(taskId: string) {
  const dir = path.join(subDir("shots"), taskId);
  fs.mkdirSync(dir, { recursive: true });
  let n = 0;
  return (b64: string, mime: string) => {
    const file = `${Date.now().toString(36)}-${++n}.${mime.includes("png") ? "png" : "jpg"}`;
    fs.writeFileSync(path.join(dir, file), Buffer.from(b64, "base64"));
    return `/api/shots/${taskId}/${file}`;
  };
}

async function waitForReply(run: Run, callId: string): Promise<Reply> {
  if (run.abort.signal.aborted) return { approved: false, answer: "" };
  return new Promise<Reply>((resolve) => run.pending.set(callId, resolve));
}

async function execute(
  run: Run,
  s: AppSettings,
  history: ChatMessage[],
  prompt: string,
  preset: Preset,
  autonomy: Autonomy,
): Promise<void> {
  const taskId = run.taskId;
  const signal = run.abort.signal;
  const model = preset === "deep" ? s.proModel : s.flashModel;
  const thinking: Thinking = preset === "swift" ? "off" : "high";
  const vision = !/pro/i.test(model) || model === s.visionModel;
  const gui = guiAvailable();
  const tools = buildTools({ gui: gui.ok });
  if (gui.ok) warmUpGui();
  fs.mkdirSync(s.workspace, { recursive: true });

  const ctx: ToolContext = {
    taskId,
    signal,
    workspace: s.workspace,
    settings: s,
    vision,
    lastShot: null,
    saveShot: saveShotFactory(taskId),
  };

  const messages: ChatMessage[] = [...history];
  const system: ChatMessage = {
    role: "system",
    content: buildSystemPrompt({ workspace: s.workspace, gui: gui.ok, guiReason: gui.reason, vision }),
  };
  if (messages[0]?.role === "system") messages[0] = system;
  else messages.unshift(system);
  messages.push({ role: "user", content: prompt });
  let committed = messages.length;

  emit(run, "user", { text: prompt, preset, autonomy, model });
  emit(run, "status", { status: "running" });

  let steps = 0;
  let promptTokens = 0; // not yet written to the DB
  let completionTokens = 0;
  let totalP = 0; // per-run totals shown in the UI
  let totalC = 0;
  let finalStatus: TaskStatus = "completed";
  let summary = "";
  let errorMessage: string | undefined;
  const recent: string[] = [];

  // Coalesce streaming deltas (~30 ms) to keep the SSE channel light.
  let bufR = "";
  let bufC = "";
  let timer: NodeJS.Timeout | null = null;
  const flush = () => {
    timer = null;
    if (bufR) emit(run, "delta", { k: "reasoning", text: bufR }, false);
    if (bufC) emit(run, "delta", { k: "content", text: bufC }, false);
    bufR = bufC = "";
  };
  const schedule = () => {
    if (!timer) timer = setTimeout(flush, 30);
  };

  try {
    for (let step = 1; step <= s.maxSteps; step++) {
      if (signal.aborted) throw new Error("aborted");
      steps = step;
      pruneImages(messages, KEEP_SCREENSHOTS);

      const res = await chatStream(
        { baseUrl: s.baseUrl, apiKey: s.apiKey, model, messages, tools, thinking },
        {
          onReasoning: (t) => ((bufR += t), schedule()),
          onContent: (t) => ((bufC += t), schedule()),
          onToolName: (i, name) => emit(run, "delta", { k: "tool", index: i, name }, false),
          onReset: () => {
            bufR = bufC = "";
            emit(run, "delta", { k: "reset" }, false);
          },
        },
        signal,
      );
      if (timer) clearTimeout(timer);
      flush();

      promptTokens += res.usage.prompt;
      completionTokens += res.usage.completion;
      totalP += res.usage.prompt;
      totalC += res.usage.completion;
      emit(run, "usage", { step, ...res.usage, totalPrompt: totalP, totalCompletion: totalC });

      const assistant: ChatMessage = {
        role: "assistant",
        content: res.content,
        ...(res.reasoning ? { reasoning_content: res.reasoning } : {}),
        ...(res.toolCalls.length ? { tool_calls: res.toolCalls } : {}),
      };
      messages.push(assistant);

      const parsedCalls = res.toolCalls.map((c) => ({ call: c, args: safeParse(c.function.arguments) }));
      emit(run, "assistant", {
        step,
        reasoning: res.reasoning,
        content: res.content,
        final: res.toolCalls.length === 0 && res.finishReason !== "length",
        toolCalls: parsedCalls.map((p) => ({ id: p.call.id, name: p.call.function.name, args: p.args.value ?? p.call.function.arguments })),
      });

      if (res.toolCalls.length === 0) {
        if (res.finishReason === "length") {
          messages.push({ role: "user", content: "Your previous reply was cut off by the output limit. Continue from where you stopped." });
          committed = messages.length;
          continue;
        }
        summary = res.content.trim();
        committed = messages.length;
        break;
      }

      // ----- execute tool calls -----
      const results = new Map<string, ToolResult>();
      const runOne = async (c: ToolCall, args: { value?: any; error?: string }) => {
        const r = await runToolCall(run, c, args, ctx, autonomy, recent);
        results.set(c.id, r);
      };
      if (parsedCalls.length > 1 && parsedCalls.every((p) => PARALLEL_SAFE.has(p.call.function.name))) {
        await Promise.all(parsedCalls.map((p) => runOne(p.call, p.args)));
      } else {
        for (const p of parsedCalls) {
          if (signal.aborted) throw new Error("aborted");
          await runOne(p.call, p.args);
        }
      }
      if (signal.aborted) throw new Error("aborted");

      const images: ContentPart[] = [];
      for (const c of res.toolCalls) {
        const r = results.get(c.id)!;
        messages.push({ role: "tool", tool_call_id: c.id, content: clip(r.text) || "(empty)" });
        if (r.image) {
          images.push({ type: "text", text: `Screenshot from tool call ${c.id}:` });
          images.push({ type: "image_url", image_url: { url: `data:${r.image.mime};base64,${r.image.b64}` } });
        }
      }
      if (images.length) messages.push({ role: "user", content: images });
      committed = messages.length;

      await db
        .update(tasks)
        .set({
          messages: persistable(messages.slice(0, committed)),
          steps,
          promptTokens: sql`${tasks.promptTokens} + ${promptTokens}`,
          completionTokens: sql`${tasks.completionTokens} + ${completionTokens}`,
          updatedAt: new Date(),
        })
        .where(eq(tasks.id, taskId));
      promptTokens = 0; // written; avoid double counting at the end
      completionTokens = 0;

      if (step === s.maxSteps) {
        finalStatus = "failed";
        errorMessage = `Reached the step limit (${s.maxSteps}). Raise it in Settings, or send a follow-up to continue.`;
      }
    }
  } catch (err) {
    if (timer) clearTimeout(timer);
    if (signal.aborted) {
      finalStatus = "stopped";
      summary = "Stopped.";
    } else {
      finalStatus = "failed";
      errorMessage = err instanceof Error ? err.message : String(err);
    }
  }

  try {
    await db
      .update(tasks)
      .set({
        status: finalStatus,
        summary: summary || errorMessage || null,
        messages: persistable(messages.slice(0, committed)),
        steps,
        promptTokens: sql`${tasks.promptTokens} + ${promptTokens}`,
        completionTokens: sql`${tasks.completionTokens} + ${completionTokens}`,
        updatedAt: new Date(),
      })
      .where(eq(tasks.id, taskId));
  } catch (e) {
    console.error("[skydive] failed to finalize task", e);
  }
  emit(run, "task.done", { status: finalStatus, summary, error: errorMessage });
  await run.writeChain;
}

function safeParse(raw: string): { value?: any; error?: string } {
  try {
    const v = JSON.parse(raw || "{}");
    return typeof v === "object" && v !== null ? { value: v } : { error: "Arguments must be a JSON object." };
  } catch (e) {
    return { error: `Invalid JSON arguments: ${(e as Error).message}` };
  }
}

async function runToolCall(
  run: Run,
  call: ToolCall,
  parsed: { value?: any; error?: string },
  ctx: ToolContext,
  autonomy: Autonomy,
  recent: string[],
): Promise<ToolResult> {
  const name = call.function.name;
  const callId = call.id;
  const finish = (r: ToolResult, started: number, extra: EventData = {}): ToolResult => {
    emit(run, "tool.result", {
      callId,
      name,
      ok: r.ok,
      output: clip(r.text, 8000),
      imageUrl: r.imageUrl,
      durationMs: Date.now() - started,
      ...extra,
    });
    return r;
  };
  const t0 = Date.now();

  if (parsed.error) return finish({ ok: false, text: parsed.error + " Re-send the call with valid JSON." }, t0);
  const args = parsed.value;

  // ask_user: pause until the human answers
  if (name === "ask_user") {
    emit(run, "ask.request", { callId, question: String(args.question ?? "") });
    emit(run, "status", { status: "waiting" });
    await setStatus(run.taskId, "waiting");
    const r = await waitForReply(run, callId);
    await setStatus(run.taskId, "running");
    emit(run, "status", { status: "running" });
    emit(run, "ask.resolved", { callId, answer: r.answer ?? "" });
    return finish({ ok: true, text: r.answer ? `User answered: ${r.answer}` : "The user did not answer." }, t0);
  }

  const risk = assessRisk(name, args, ctx.workspace);
  if (risk.level === "blocked") {
    return finish(
      { ok: false, text: `Refused by Skydive's safety policy: ${risk.reason}. Choose a safer approach.` },
      t0,
      { blocked: true },
    );
  }

  if (needsApproval(autonomy, name, risk)) {
    emit(run, "approval.request", {
      callId,
      name,
      reason: risk.reason || "Autonomy is set to Cautious — every action that changes something needs your OK.",
      level: risk.level,
    });
    emit(run, "status", { status: "waiting" });
    await setStatus(run.taskId, "waiting");
    const r = await waitForReply(run, callId);
    await setStatus(run.taskId, "running");
    emit(run, "status", { status: "running" });
    emit(run, "approval.resolved", { callId, approved: !!r.approved });
    if (!r.approved) {
      return finish({ ok: false, text: "The user denied this action. Do not retry it; choose another approach or ask the user." }, t0, { denied: true });
    }
  }

  emit(run, "tool.start", { callId, name });
  const started = Date.now();
  const result = await executeTool(name, args, ctx);

  // simple stuck-loop detector
  const sig = `${name}:${JSON.stringify(args)}:${result.text.slice(0, 200)}`;
  recent.push(sig);
  if (recent.length > 6) recent.shift();
  if (recent.length >= 3 && recent.slice(-3).every((x) => x === sig)) {
    result.text += "\n\n[Skydive hint] You have made this exact call 3 times with the same result. Change your approach.";
  }
  return finish(result, started);
}

/* -------------------------------------------------------------------------- */
/*  Queries used by the API routes                                            */
/* -------------------------------------------------------------------------- */

export async function listTasks(limit = 100) {
  await ensureDb();
  const rows = await db
    .select({
      id: tasks.id,
      title: tasks.title,
      status: tasks.status,
      preset: tasks.preset,
      autonomy: tasks.autonomy,
      summary: tasks.summary,
      steps: tasks.steps,
      promptTokens: tasks.promptTokens,
      completionTokens: tasks.completionTokens,
      createdAt: tasks.createdAt,
      updatedAt: tasks.updatedAt,
    })
    .from(tasks)
    .orderBy(desc(tasks.updatedAt))
    .limit(limit);

  return Promise.all(
    rows.map(async (r) => {
      const running = !!getRun(r.id);
      let status = r.status;
      // A task marked running with no live run was orphaned by a server restart.
      if (!running && (status === "running" || status === "waiting")) {
        status = "stopped";
        await db.update(tasks).set({ status }).where(eq(tasks.id, r.id));
      }
      return { ...r, status, running, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString() };
    }),
  );
}

export { READ_ONLY_TOOLS };
