import type { ChatMessage, ToolCall } from "@/lib/types";

export interface ToolDef {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export type Thinking = "off" | "low" | "high" | "max";

export interface ChatParams {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  tools?: ToolDef[];
  thinking: Thinking;
  maxTokens?: number;
}

export interface Usage {
  prompt: number;
  completion: number;
  cacheHit: number;
}

export interface ChatResult {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  finishReason: string | null;
  usage: Usage;
}

export interface StreamCallbacks {
  onReasoning?: (text: string) => void;
  onContent?: (text: string) => void;
  onToolName?: (index: number, name: string) => void;
  /** Called when a retry restarts the stream, so the UI can clear partial output. */
  onReset?: () => void;
}

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

const RETRYABLE = new Set([408, 409, 425, 429, 500, 502, 503, 504, 529]);

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error("aborted"));
    const t = setTimeout(resolve, ms);
    signal?.addEventListener(
      "abort",
      () => {
        clearTimeout(t);
        reject(new Error("aborted"));
      },
      { once: true },
    );
  });
}

function toWire(messages: ChatMessage[], thinking: Thinking) {
  return messages.map((m) => {
    if (m.role !== "assistant") return m;
    const out: Record<string, unknown> = { role: "assistant", content: m.content ?? "" };
    if (m.tool_calls?.length) out.tool_calls = m.tool_calls;
    // DeepSeek requires reasoning_content to be passed back for every earlier turn
    // whenever tools are present in thinking mode.
    if (thinking !== "off") out.reasoning_content = m.reasoning_content ?? "";
    return out;
  });
}

function buildBody(p: ChatParams, stream: boolean): Record<string, unknown> {
  const body: Record<string, unknown> = {
    model: p.model,
    messages: toWire(p.messages, p.thinking),
    stream,
    max_tokens: p.maxTokens ?? 65536,
  };
  if (stream) body.stream_options = { include_usage: true };
  if (p.tools?.length) {
    body.tools = p.tools;
    body.tool_choice = "auto";
  }
  if (p.thinking === "off") {
    body.thinking = { type: "disabled" };
    body.temperature = 0.2;
  } else {
    body.thinking = { type: "enabled" };
    body.reasoning_effort = p.thinking;
  }
  return body;
}

async function readError(res: Response): Promise<ApiError> {
  const text = await res.text().catch(() => "");
  let message = text.slice(0, 600);
  try {
    const j = JSON.parse(text);
    message = j?.error?.message ?? j?.message ?? message;
  } catch {
    /* keep raw text */
  }
  if (res.status === 401) message = "Invalid DeepSeek API key (401). Check it in Settings.";
  if (res.status === 402) message = "DeepSeek account has insufficient balance (402). Top up at platform.deepseek.com.";
  return new ApiError(res.status, message || `HTTP ${res.status}`);
}

/** Streaming chat completion with automatic retry/back-off. */
export async function chatStream(
  p: ChatParams,
  cb: StreamCallbacks,
  signal: AbortSignal,
): Promise<ChatResult> {
  const delays = [800, 2000, 4000, 8000, 15000];
  let attempt = 0;
  let thinking = p.thinking;

  for (;;) {
    try {
      return await streamOnce({ ...p, thinking }, cb, signal);
    } catch (err) {
      if (signal.aborted) throw err;
      if (err instanceof ApiError) {
        // Mixed history can upset thinking mode -> retry once without thinking.
        if (err.status === 400 && /reasoning/i.test(err.message) && thinking !== "off") {
          thinking = "off";
          cb.onReset?.();
          continue;
        }
        if (!RETRYABLE.has(err.status)) throw err;
      }
      if (attempt >= delays.length) throw err;
      cb.onReset?.();
      await sleep(delays[attempt++], signal);
    }
  }
}

async function streamOnce(p: ChatParams, cb: StreamCallbacks, signal: AbortSignal): Promise<ChatResult> {
  const res = await fetch(`${p.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.apiKey}` },
    body: JSON.stringify(buildBody(p, true)),
    signal,
  });
  if (!res.ok || !res.body) throw await readError(res);

  let content = "";
  let reasoning = "";
  let finishReason: string | null = null;
  const usage: Usage = { prompt: 0, completion: 0, cacheHit: 0 };
  const calls = new Map<number, { id: string; name: string; args: string }>();

  const handle = (json: any) => {
    const choice = json.choices?.[0];
    if (json.usage) {
      usage.prompt = json.usage.prompt_tokens ?? 0;
      usage.completion = json.usage.completion_tokens ?? 0;
      usage.cacheHit = json.usage.prompt_cache_hit_tokens ?? 0;
    }
    if (!choice) return;
    const d = choice.delta ?? {};
    if (d.reasoning_content) {
      reasoning += d.reasoning_content;
      cb.onReasoning?.(d.reasoning_content);
    }
    if (d.content) {
      content += d.content;
      cb.onContent?.(d.content);
    }
    for (const tc of d.tool_calls ?? []) {
      const idx: number = tc.index ?? 0;
      let cur = calls.get(idx);
      if (!cur) {
        cur = { id: "", name: "", args: "" };
        calls.set(idx, cur);
      }
      if (tc.id) cur.id = tc.id;
      if (tc.function?.name) {
        const first = !cur.name;
        cur.name += tc.function.name;
        if (first) cb.onToolName?.(idx, cur.name);
      }
      if (tc.function?.arguments) cur.args += tc.function.arguments;
    }
    if (choice.finish_reason) finishReason = choice.finish_reason;
  };

  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line.startsWith("data:")) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === "[DONE]") continue;
      try {
        handle(JSON.parse(payload));
      } catch {
        /* ignore malformed keep-alive chunks */
      }
    }
  }

  const toolCalls: ToolCall[] = [...calls.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([i, c]) => ({
      id: c.id || `call_${Date.now().toString(36)}_${i}`,
      type: "function" as const,
      function: { name: c.name, arguments: c.args || "{}" },
    }));

  return { content, reasoning, toolCalls, finishReason, usage };
}

/** Single non-streaming call (used for screenshot description with vision models). */
export async function chatOnce(p: ChatParams, signal?: AbortSignal): Promise<string> {
  const res = await fetch(`${p.baseUrl}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${p.apiKey}` },
    body: JSON.stringify(buildBody({ ...p, thinking: "off", maxTokens: p.maxTokens ?? 4096 }, false)),
    signal,
  });
  if (!res.ok) throw await readError(res);
  const j = await res.json();
  return j.choices?.[0]?.message?.content ?? "";
}

export async function pingModels(baseUrl: string, apiKey: string): Promise<{ ok: boolean; message: string; models?: string[] }> {
  try {
    const res = await fetch(`${baseUrl}/models`, {
      headers: { Authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return { ok: false, message: (await readError(res)).message };
    const j = await res.json();
    const models: string[] = (j.data ?? []).map((m: { id: string }) => m.id);
    return { ok: true, message: "Connected", models };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}
