import fs from "node:fs";
import os from "node:os";
import path from "node:path";

/** Where Skydive keeps its local state (embedded DB, screenshots, temp scripts). */
export function dataDir(): string {
  const dir = process.env.SKYDIVE_DATA_DIR || path.join(process.cwd(), "data");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function subDir(name: string): string {
  const dir = path.join(/*turbopackIgnore: true*/ dataDir(), name);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function defaultWorkspace(): string {
  return path.join(os.homedir(), "Skydive");
}

/** Expand ~ and resolve relative paths against the workspace. */
export function resolveUserPath(p: string, workspace: string): string {
  let s = (p ?? "").trim();
  if (!s) return workspace;
  if (s === "~" || s.startsWith("~/") || s.startsWith("~\\")) s = path.join(os.homedir(), s.slice(1));
  return path.isAbsolute(s) ? path.normalize(s) : path.resolve(workspace, s);
}
