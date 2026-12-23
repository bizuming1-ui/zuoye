import type { IconName } from "./Icon";
import type { TaskEvent, TaskStatus } from "@/lib/types";

/* eslint-disable @typescript-eslint/no-explicit-any */

export type ToolState = "queued" | "running" | "awaiting" | "ok" | "error" | "denied" | "blocked";

export interface ToolBlock {
  kind: "tool";
  key: string;
  callId: string;
  name: string;
  args: any;
  state: ToolState;
  output?: string;
  imageUrl?: string;
  durationMs?: number;
  approval?: { reason: string; level: string; state: "pending" | "approved" | "denied" };
  ask?: { question: string; answer?: string; pending: boolean };
}

export type Block =
  | { kind: "user"; key: string; text: string; model?: string }
  | { kind: "assistant"; key: string; reasoning: string; content: string; final: boolean }
  | ToolBlock
  | { kind: "done"; key: string; status: TaskStatus; summary: string; error?: string; durationMs: number };

export interface Derived {
  blocks: Block[];
  status: TaskStatus | null;
  promptTokens: number;
  completionTokens: number;
  steps: number;
}

export function derive(events: TaskEvent[]): Derived {
  const blocks: Block[] = [];
  const tools = new Map<string, ToolBlock>();
  let status: TaskStatus | null = null;
  let promptTokens = 0;
  let completionTokens = 0;
  let steps = 0;
  let startedAt = 0;

  for (const e of events) {
    const d = e.data;
    switch (e.type) {
      case "user":
        startedAt = e.ts;
        blocks.push({ kind: "user", key: `u${e.seq}`, text: d.text, model: d.model });
        break;
      case "status":
        status = d.status;
        break;
      case "usage":
        promptTokens += d.prompt ?? 0;
        completionTokens += d.completion ?? 0;
        steps = Math.max(steps, d.step ?? 0);
        break;
      case "assistant": {
        if ((d.reasoning && String(d.reasoning).trim()) || (d.content && String(d.content).trim())) {
          blocks.push({ kind: "assistant", key: `a${e.seq}`, reasoning: d.reasoning ?? "", content: d.content ?? "", final: !!d.final });
        }
        for (const c of d.toolCalls ?? []) {
          const tb: ToolBlock = { kind: "tool", key: `t${c.id}`, callId: c.id, name: c.name, args: c.args, state: "queued" };
          tools.set(c.id, tb);
          blocks.push(tb);
        }
        break;
      }
      case "tool.start": {
        const t = tools.get(d.callId);
        if (t) t.state = "running";
        break;
      }
      case "approval.request": {
        const t = tools.get(d.callId);
        if (t) {
          t.state = "awaiting";
          t.approval = { reason: d.reason, level: d.level, state: "pending" };
        }
        break;
      }
      case "approval.resolved": {
        const t = tools.get(d.callId);
        if (t?.approval) t.approval.state = d.approved ? "approved" : "denied";
        break;
      }
      case "ask.request": {
        const t = tools.get(d.callId);
        if (t) {
          t.state = "awaiting";
          t.ask = { question: d.question, pending: true };
        }
        break;
      }
      case "ask.resolved": {
        const t = tools.get(d.callId);
        if (t?.ask) {
          t.ask.pending = false;
          t.ask.answer = d.answer;
        }
        break;
      }
      case "tool.result": {
        const t = tools.get(d.callId);
        if (t) {
          t.state = d.denied ? "denied" : d.blocked ? "blocked" : d.ok ? "ok" : "error";
          t.output = d.output;
          t.imageUrl = d.imageUrl;
          t.durationMs = d.durationMs;
        }
        break;
      }
      case "task.done":
        status = d.status;
        blocks.push({
          kind: "done",
          key: `d${e.seq}`,
          status: d.status,
          summary: d.summary ?? "",
          error: d.error,
          durationMs: startedAt ? e.ts - startedAt : 0,
        });
        break;
    }
  }
  return { blocks, status, promptTokens, completionTokens, steps };
}

/* ----------------------------- presentation helpers ----------------------------- */

export const TOOL_META: Record<string, { label: string; icon: IconName; color: string }> = {
  shell: { label: "Run command", icon: "terminal", color: "#30d158" },
  read_file: { label: "Read file", icon: "file", color: "#0a84ff" },
  write_file: { label: "Write file", icon: "pencil", color: "#ff9f0a" },
  edit_file: { label: "Edit file", icon: "pencil", color: "#ff9f0a" },
  list_directory: { label: "List folder", icon: "folder", color: "#0a84ff" },
  fetch_url: { label: "Read web page", icon: "globe", color: "#bf5af2" },
  web_search: { label: "Search the web", icon: "search", color: "#bf5af2" },
  open_target: { label: "Open", icon: "external", color: "#0a84ff" },
  screenshot: { label: "Look at screen", icon: "display", color: "#ff375f" },
  computer: { label: "Control computer", icon: "cursor", color: "#ff375f" },
  windows: { label: "Windows", icon: "window", color: "#64d2ff" },
  ask_user: { label: "Question for you", icon: "question", color: "#ff9f0a" },
};

export function toolMeta(name: string) {
  return TOOL_META[name] ?? { label: name, icon: "sparkle" as IconName, color: "#8e8e93" };
}

export function toolSummary(name: string, args: any): string {
  if (!args || typeof args !== "object") return typeof args === "string" ? args.slice(0, 120) : "";
  const first = (s: unknown) => String(s ?? "").split("\n")[0].slice(0, 140);
  switch (name) {
    case "shell": return first(args.command);
    case "read_file":
    case "write_file":
    case "edit_file":
    case "list_directory": return first(args.path);
    case "fetch_url": return first(args.url);
    case "web_search": return first(args.query);
    case "open_target": return first(args.target);
    case "windows": return `${args.action ?? ""} ${args.title ?? ""}`.trim();
    case "screenshot": return first(args.question) || "capture";
    case "ask_user": return first(args.question);
    case "computer": {
      const acts: any[] = Array.isArray(args.actions) ? args.actions : [];
      return acts
        .slice(0, 6)
        .map((a) => {
          if (a.type === "type") return `type “${String(a.text ?? "").slice(0, 24)}”`;
          if (a.type === "key") return `key ${a.keys}`;
          if (typeof a.x === "number") return `${a.type} (${Math.round(a.x)},${Math.round(a.y)})`;
          return a.type;
        })
        .join(" → ") + (acts.length > 6 ? ` … +${acts.length - 6}` : "");
    }
    default: return first(JSON.stringify(args));
  }
}

export function fmtDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  return `${Math.floor(s / 60)} min ${Math.round(s % 60)} s`;
}

export function fmtTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0)}k`;
  return `${(n / 1_000_000).toFixed(2)}M`;
}

export function timeAgo(iso: string): string {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 45) return "now";
  if (s < 3600) return `${Math.round(s / 60)}m`;
  if (s < 86400) return `${Math.round(s / 3600)}h`;
  if (s < 86400 * 7) return `${Math.round(s / 86400)}d`;
  return new Date(iso).toLocaleDateString();
}
