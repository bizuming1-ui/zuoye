import type { TaskEvent } from "@/lib/types";

/**
 * In-process event bus + registry of active agent runs.
 * Lives on globalThis so it survives module re-evaluation in dev.
 */

export type Reply = { approved?: boolean; answer?: string };

export interface Run {
  taskId: string;
  abort: AbortController;
  seq: number;
  pending: Map<string, (r: Reply) => void>;
  writeChain: Promise<void>;
}

type Listener = (e: TaskEvent) => void;

const g = globalThis as typeof globalThis & {
  __skydiveBus?: { channels: Map<string, Set<Listener>>; runs: Map<string, Run> };
};

function state() {
  if (!g.__skydiveBus) g.__skydiveBus = { channels: new Map(), runs: new Map() };
  return g.__skydiveBus;
}

export function subscribe(taskId: string, fn: Listener): () => void {
  const { channels } = state();
  let set = channels.get(taskId);
  if (!set) channels.set(taskId, (set = new Set()));
  set.add(fn);
  return () => {
    set!.delete(fn);
    if (set!.size === 0) channels.delete(taskId);
  };
}

export function publish(taskId: string, event: TaskEvent): void {
  const set = state().channels.get(taskId);
  if (!set) return;
  for (const fn of [...set]) {
    try {
      fn(event);
    } catch {
      /* a broken listener must never break the run */
    }
  }
}

export function getRun(taskId: string): Run | undefined {
  return state().runs.get(taskId);
}

export function registerRun(run: Run): void {
  state().runs.set(run.taskId, run);
}

export function unregisterRun(taskId: string): void {
  state().runs.delete(taskId);
}

export function activeRunIds(): Set<string> {
  return new Set(state().runs.keys());
}

/** Resolve a pending approval / question. Returns false if nothing was waiting. */
export function reply(taskId: string, callId: string, r: Reply): boolean {
  const run = getRun(taskId);
  const fn = run?.pending.get(callId);
  if (!run || !fn) return false;
  run.pending.delete(callId);
  fn(r);
  return true;
}

export function stopRun(taskId: string): boolean {
  const run = getRun(taskId);
  if (!run) return false;
  run.abort.abort();
  for (const [id, fn] of [...run.pending]) {
    run.pending.delete(id);
    fn({ approved: false, answer: "" });
  }
  return true;
}
