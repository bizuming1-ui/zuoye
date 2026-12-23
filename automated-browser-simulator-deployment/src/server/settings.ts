import { sql } from "drizzle-orm";
import { db, ensureDb } from "@/db";
import { settings } from "@/db/schema";
import type { Autonomy, Preset, PublicSettings } from "@/lib/types";
import { defaultWorkspace } from "./paths";

export interface AppSettings {
  apiKey: string;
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

const EDITABLE = [
  "apiKey",
  "baseUrl",
  "flashModel",
  "proModel",
  "visionModel",
  "maxSteps",
  "workspace",
  "defaultPreset",
  "defaultAutonomy",
] as const;

const PRESETS: Preset[] = ["swift", "balanced", "deep"];
const AUTONOMIES: Autonomy[] = ["cautious", "balanced", "autonomous"];

export async function getSettings(): Promise<AppSettings> {
  await ensureDb();
  const rows = await db.select().from(settings);
  const m = new Map(rows.map((r) => [r.key, r.value]));
  const str = (k: string, fallback: string) => (m.get(k) ?? "").trim() || fallback;

  const saved = (m.get("apiKey") ?? "").trim();
  const envKey = (process.env.DEEPSEEK_API_KEY ?? "").trim();
  const preset = str("defaultPreset", "balanced") as Preset;
  const autonomy = str("defaultAutonomy", "balanced") as Autonomy;
  const maxSteps = parseInt(str("maxSteps", "150"), 10);

  return {
    apiKey: saved || envKey,
    keySource: saved ? "saved" : envKey ? "env" : "none",
    baseUrl: str("baseUrl", (process.env.DEEPSEEK_BASE_URL ?? "").trim() || "https://api.deepseek.com").replace(/\/+$/, ""),
    flashModel: str("flashModel", "deepseek-flash"),
    proModel: str("proModel", "deepseek-v4-pro"),
    visionModel: str("visionModel", "deepseek-flash"),
    maxSteps: Number.isFinite(maxSteps) ? Math.min(Math.max(maxSteps, 1), 1000) : 150,
    workspace: str("workspace", (process.env.SKYDIVE_WORKSPACE ?? "").trim() || defaultWorkspace()),
    defaultPreset: PRESETS.includes(preset) ? preset : "balanced",
    defaultAutonomy: AUTONOMIES.includes(autonomy) ? autonomy : "balanced",
  };
}

export function toPublic(s: AppSettings): PublicSettings {
  return {
    hasKey: !!s.apiKey,
    keyHint: s.apiKey ? `${s.apiKey.slice(0, 3)}…${s.apiKey.slice(-4)}` : "",
    keySource: s.keySource,
    baseUrl: s.baseUrl,
    flashModel: s.flashModel,
    proModel: s.proModel,
    visionModel: s.visionModel,
    maxSteps: s.maxSteps,
    workspace: s.workspace,
    defaultPreset: s.defaultPreset,
    defaultAutonomy: s.defaultAutonomy,
  };
}

/** Save a partial patch. apiKey: non-empty string sets it, null clears it, undefined/"" keeps it. */
export async function saveSettings(patch: Record<string, unknown>): Promise<void> {
  await ensureDb();
  for (const key of EDITABLE) {
    if (!(key in patch)) continue;
    const raw = patch[key];
    if (key === "apiKey") {
      if (raw === null) {
        await db.delete(settings).where(sql`${settings.key} = 'apiKey'`);
        continue;
      }
      if (typeof raw !== "string" || !raw.trim()) continue;
    }
    if (raw === undefined || raw === null) continue;
    const value = String(raw).trim();
    if (!value && key !== "workspace") continue;
    if (!value) {
      await db.delete(settings).where(sql`${settings.key} = ${key}`);
      continue;
    }
    await db
      .insert(settings)
      .values({ key, value })
      .onConflictDoUpdate({ target: settings.key, set: { value } });
  }
}
