/* Shared types (client + server). Keep this file free of server-only imports. */

export type ToolCall = {
  id: string;
  type: "function";
  function: { name: string; arguments: string };
};

export type ContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail?: string } };

export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | ContentPart[] }
  | {
      role: "assistant";
      content: string | null;
      reasoning_content?: string | null;
      tool_calls?: ToolCall[];
    }
  | { role: "tool"; tool_call_id: string; content: string };

export type TaskStatus =
  | "idle"
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "stopped";

/** swift = flash, no thinking · balanced = flash + thinking · deep = pro + thinking */
export type Preset = "swift" | "balanced" | "deep";
/** cautious = confirm every mutating action · balanced = confirm risky · autonomous = never confirm */
export type Autonomy = "cautious" | "balanced" | "autonomous";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type EventData = Record<string, any>;

export interface TaskEvent {
  /** Persisted events have seq > 0. Ephemeral (streaming delta) events have seq 0. */
  seq: number;
  type: string;
  data: EventData;
  ts: number;
}

export interface TaskSummary {
  id: string;
  title: string;
  status: TaskStatus;
  preset: Preset;
  autonomy: Autonomy;
  summary: string | null;
  steps: number;
  promptTokens: number;
  completionTokens: number;
  createdAt: string;
  updatedAt: string;
  running?: boolean;
}

export interface PublicSettings {
  hasKey: boolean;
  keyHint: string;
  keySource: "saved" | "env" | "none";
  baseUrl: string;
  flashModel: string;
  proModel: string;
  visionModel: string;
  maxSteps: number;
  workspace: string;
  defaultPreset: Preset;
  defaultAutonomy: Autonomy;
}

export interface SystemInfo {
  platform: string;
  shell: string;
  gui: boolean;
  guiReason?: string;
  workspace: string;
  hostname: string;
}
