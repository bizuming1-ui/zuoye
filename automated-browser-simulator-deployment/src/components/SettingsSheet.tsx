"use client";

import { useEffect, useState } from "react";
import type { Autonomy, Preset, PublicSettings } from "@/lib/types";
import { Icon } from "./Icon";

interface Props {
  open: boolean;
  settings: PublicSettings | null;
  onClose: () => void;
  onSaved: (s: PublicSettings) => void;
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <label className="block">
      <span className="mb-1.5 block text-[12.5px] font-medium text-white/60">{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11.5px] leading-snug text-white/30">{hint}</span>}
    </label>
  );
}

const input =
  "w-full rounded-xl bg-black/40 px-3.5 py-2.5 text-[14px] text-white placeholder:text-white/25 hairline transition-shadow focus:shadow-[0_0_0_2px_rgba(10,132,255,0.65)]";

export function SettingsSheet({ open, settings, onClose, onSaved }: Props) {
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [flashModel, setFlashModel] = useState("");
  const [proModel, setProModel] = useState("");
  const [visionModel, setVisionModel] = useState("");
  const [maxSteps, setMaxSteps] = useState("150");
  const [workspace, setWorkspace] = useState("");
  const [preset, setPreset] = useState<Preset>("balanced");
  const [autonomy, setAutonomy] = useState<Autonomy>("balanced");
  const [busy, setBusy] = useState(false);
  const [test, setTest] = useState<{ ok: boolean; message: string } | null>(null);

  useEffect(() => {
    if (!open || !settings) return;
    setApiKey("");
    setBaseUrl(settings.baseUrl);
    setFlashModel(settings.flashModel);
    setProModel(settings.proModel);
    setVisionModel(settings.visionModel);
    setMaxSteps(String(settings.maxSteps));
    setWorkspace(settings.workspace);
    setPreset(settings.defaultPreset);
    setAutonomy(settings.defaultAutonomy);
    setTest(null);
  }, [open, settings]);

  if (!open) return null;

  const save = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiKey,
          baseUrl,
          flashModel,
          proModel,
          visionModel,
          maxSteps,
          workspace,
          defaultPreset: preset,
          defaultAutonomy: autonomy,
        }),
      });
      const j = await res.json();
      if (j.settings) {
        onSaved(j.settings);
        onClose();
      }
    } finally {
      setBusy(false);
    }
  };

  const runTest = async () => {
    setBusy(true);
    setTest(null);
    try {
      const res = await fetch("/api/settings/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ apiKey, baseUrl }),
      });
      setTest(await res.json());
    } catch (e) {
      setTest({ ok: false, message: String(e) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fade-in fixed inset-0 z-50 grid place-items-center bg-black/60 p-4 backdrop-blur-md" onMouseDown={onClose}>
      <div
        className="pop glass-strong flex max-h-[90vh] w-full max-w-[520px] flex-col overflow-hidden rounded-[28px] shadow-[0_40px_120px_rgba(0,0,0,0.7)]"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 pb-3 pt-5">
          <h2 className="text-[20px] font-semibold tracking-tight">Settings</h2>
          <button onClick={onClose} className="grid h-8 w-8 place-items-center rounded-full bg-white/10 text-white/70 hover:bg-white/15">
            <Icon name="x" className="h-4 w-4" strokeWidth={2.2} />
          </button>
        </div>

        <div className="space-y-5 overflow-y-auto px-6 pb-4 pt-2">
          <Field
            label="DeepSeek API key"
            hint={
              settings?.hasKey
                ? `Current key: ${settings.keyHint} (${settings.keySource === "env" ? "from DEEPSEEK_API_KEY" : "saved locally"}). Leave empty to keep it.`
                : "Get a key at platform.deepseek.com. It is stored only in your local Skydive database."
            }
          >
            <input type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-…" className={input} />
          </Field>

          <div className="flex items-center gap-3">
            <button
              onClick={runTest}
              disabled={busy}
              className="rounded-full bg-white/10 px-4 py-1.5 text-[13px] font-medium text-white/85 transition hover:bg-white/15 active:scale-95"
            >
              Test connection
            </button>
            {test && <span className={`text-[12.5px] ${test.ok ? "text-[#30d158]" : "text-[#ff6961]"}`}>{test.ok ? "✓ " : "✕ "}{test.message}</span>}
          </div>

          <div className="grid grid-cols-2 gap-4">
            <Field label="Default mode">
              <select value={preset} onChange={(e) => setPreset(e.target.value as Preset)} className={input}>
                <option value="swift">Swift — Flash, no thinking</option>
                <option value="balanced">Balanced — Flash + thinking</option>
                <option value="deep">Deep — Pro + thinking</option>
              </select>
            </Field>
            <Field label="Default autonomy">
              <select value={autonomy} onChange={(e) => setAutonomy(e.target.value as Autonomy)} className={input}>
                <option value="cautious">Ask first</option>
                <option value="balanced">Smart (risky only)</option>
                <option value="autonomous">Autopilot</option>
              </select>
            </Field>
          </div>

          <Field label="Workspace folder" hint="Default working directory. Files created here never need approval.">
            <input value={workspace} onChange={(e) => setWorkspace(e.target.value)} className={input} />
          </Field>

          <details className="group rounded-2xl bg-white/[0.04] px-4 py-3 hairline">
            <summary className="flex cursor-pointer list-none items-center justify-between text-[13.5px] font-medium text-white/70">
              Advanced
              <Icon name="chevron" className="h-3.5 w-3.5 transition-transform group-open:rotate-90" strokeWidth={2.4} />
            </summary>
            <div className="mt-4 space-y-4">
              <Field label="API base URL">
                <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} className={input} />
              </Field>
              <div className="grid grid-cols-2 gap-4">
                <Field label="Flash model">
                  <input value={flashModel} onChange={(e) => setFlashModel(e.target.value)} className={input} />
                </Field>
                <Field label="Pro model">
                  <input value={proModel} onChange={(e) => setProModel(e.target.value)} className={input} />
                </Field>
              </div>
              <Field label="Vision model" hint="Reads screenshots when the chat model cannot see images (Pro).">
                <input value={visionModel} onChange={(e) => setVisionModel(e.target.value)} className={input} />
              </Field>
              <Field label="Max steps per run" hint="Each step is one model call plus its tool calls.">
                <input type="number" min={1} max={1000} value={maxSteps} onChange={(e) => setMaxSteps(e.target.value)} className={input} />
              </Field>
            </div>
          </details>
        </div>

        <div className="flex justify-end gap-2 border-t border-white/[0.07] px-6 py-4">
          <button onClick={onClose} className="rounded-full bg-white/10 px-5 py-2 text-[14px] font-medium text-white/80 hover:bg-white/15">
            Cancel
          </button>
          <button
            onClick={save}
            disabled={busy}
            className="rounded-full bg-[#0a84ff] px-5 py-2 text-[14px] font-medium text-white shadow-[0_4px_14px_rgba(10,132,255,0.4)] transition hover:brightness-110 active:scale-95 disabled:opacity-60"
          >
            Save
          </button>
        </div>
      </div>
    </div>
  );
}
