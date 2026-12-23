"use client";

import { useEffect, useRef } from "react";
import type { Autonomy, Preset } from "@/lib/types";
import { Icon, type IconName } from "./Icon";

const PRESETS: { id: Preset; label: string; icon: IconName; hint: string }[] = [
  { id: "swift", label: "Swift", icon: "bolt", hint: "DeepSeek Flash, no thinking — fastest" },
  { id: "balanced", label: "Balanced", icon: "sparkle", hint: "DeepSeek Flash with thinking" },
  { id: "deep", label: "Deep", icon: "target", hint: "DeepSeek Pro with thinking — most precise" },
];

const AUTONOMY: { id: Autonomy; label: string; hint: string }[] = [
  { id: "cautious", label: "Ask first", hint: "Confirm every action that changes something" },
  { id: "balanced", label: "Smart", hint: "Only confirm risky actions" },
  { id: "autonomous", label: "Autopilot", hint: "Never ask (dangerous commands are still blocked)" },
];

interface Props {
  value: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  running: boolean;
  disabled?: boolean;
  preset: Preset;
  autonomy: Autonomy;
  onPreset: (p: Preset) => void;
  onAutonomy: (a: Autonomy) => void;
  placeholder: string;
}

export function Composer(p: Props) {
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = Math.min(el.scrollHeight, 200) + "px";
  }, [p.value]);

  const canSend = !!p.value.trim() && !p.running && !p.disabled;

  return (
    <div className="mx-auto w-full max-w-[760px] px-4 pb-5">
      <div className="glass-strong rounded-[28px] p-2 shadow-[0_20px_60px_rgba(0,0,0,0.55)] transition-shadow focus-within:shadow-[0_20px_60px_rgba(0,0,0,0.55),0_0_0_1px_rgba(10,132,255,0.45)]">
        <textarea
          ref={ref}
          rows={1}
          value={p.value}
          disabled={p.disabled}
          onChange={(e) => p.onChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              if (canSend) p.onSubmit();
            }
          }}
          placeholder={p.placeholder}
          className="block max-h-[200px] w-full resize-none bg-transparent px-4 pb-1 pt-3 text-[15.5px] leading-snug text-white placeholder:text-white/30"
        />
        <div className="flex items-center gap-2 px-1.5 pb-1 pt-1">
          <div className="flex items-center rounded-full bg-black/35 p-0.5 hairline">
            {PRESETS.map((x) => (
              <button
                key={x.id}
                title={x.hint}
                onClick={() => p.onPreset(x.id)}
                disabled={p.running}
                className={`flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium transition-all ${
                  p.preset === x.id ? "bg-white/[0.16] text-white shadow-sm" : "text-white/45 hover:text-white/75"
                }`}
              >
                <Icon name={x.icon} className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{x.label}</span>
              </button>
            ))}
          </div>
          <div className="flex items-center rounded-full bg-black/35 p-0.5 hairline">
            {AUTONOMY.map((x) => (
              <button
                key={x.id}
                title={x.hint}
                onClick={() => p.onAutonomy(x.id)}
                disabled={p.running}
                className={`rounded-full px-2.5 py-1 text-[12px] font-medium transition-all ${
                  p.autonomy === x.id ? "bg-white/[0.16] text-white shadow-sm" : "text-white/45 hover:text-white/75"
                }`}
              >
                {x.label}
              </button>
            ))}
          </div>
          <div className="flex-1" />
          {p.running ? (
            <button
              onClick={p.onStop}
              title="Stop"
              className="grid h-9 w-9 place-items-center rounded-full bg-white text-black transition-transform hover:scale-105 active:scale-90"
            >
              <Icon name="stop" className="h-4 w-4" />
            </button>
          ) : (
            <button
              onClick={p.onSubmit}
              disabled={!canSend}
              title="Send (Enter)"
              className={`grid h-9 w-9 place-items-center rounded-full transition-all ${
                canSend ? "bg-[#0a84ff] text-white shadow-[0_4px_14px_rgba(10,132,255,0.5)] hover:scale-105 active:scale-90" : "bg-white/10 text-white/30"
              }`}
            >
              <Icon name="arrowUp" className="h-[18px] w-[18px]" strokeWidth={2.4} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
