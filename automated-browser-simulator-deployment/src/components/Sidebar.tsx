"use client";

import type { SystemInfo, TaskSummary } from "@/lib/types";
import { Icon, Logo } from "./Icon";
import { timeAgo } from "./timeline";

const DOT: Record<string, string> = {
  running: "bg-[#0a84ff] pulse-dot",
  waiting: "bg-[#ff9f0a] pulse-dot",
  completed: "bg-[#30d158]",
  failed: "bg-[#ff453a]",
  stopped: "bg-white/30",
  idle: "bg-white/20",
};

interface Props {
  tasks: TaskSummary[];
  activeId: string | null;
  system: SystemInfo | null;
  hasKey: boolean | null;
  onSelect: (id: string) => void;
  onNew: () => void;
  onDelete: (id: string) => void;
  onSettings: () => void;
  className?: string;
}

export function Sidebar({ tasks, activeId, system, hasKey, onSelect, onNew, onDelete, onSettings, className = "" }: Props) {
  return (
    <aside className={`flex h-full w-[284px] shrink-0 flex-col border-r border-white/[0.07] bg-[#1c1c1e]/60 backdrop-blur-3xl ${className}`}>
      <div className="flex items-center gap-2.5 px-5 pb-3 pt-5">
        <Logo size={28} />
        <div className="text-[17px] font-semibold tracking-tight">Skydive</div>
      </div>

      <div className="px-3 pb-2">
        <button
          onClick={onNew}
          className="flex w-full items-center gap-2 rounded-xl bg-white/[0.08] px-3 py-2 text-[13.5px] font-medium text-white/90 transition-all hover:bg-white/[0.13] active:scale-[0.98]"
        >
          <Icon name="plus" className="h-4 w-4" strokeWidth={2.2} />
          New task
        </button>
      </div>

      <div className="px-5 pb-1.5 pt-3 text-[11px] font-semibold uppercase tracking-[0.08em] text-white/30">History</div>
      <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">
        {tasks.length === 0 && <div className="px-3 py-6 text-center text-[13px] text-white/25">No tasks yet</div>}
        {tasks.map((t) => (
          <div
            key={t.id}
            onClick={() => onSelect(t.id)}
            className={`group relative flex cursor-pointer items-start gap-2.5 rounded-xl px-3 py-2.5 transition-colors ${
              t.id === activeId ? "bg-[#0a84ff]/90 text-white" : "hover:bg-white/[0.06]"
            }`}
          >
            <span className={`mt-[7px] h-2 w-2 shrink-0 rounded-full ${t.id === activeId ? "bg-white" : DOT[t.status] ?? DOT.idle}`} />
            <div className="min-w-0 flex-1">
              <div className="line-clamp-2 text-[13.5px] leading-snug">{t.title}</div>
              <div className={`mt-0.5 text-[11.5px] ${t.id === activeId ? "text-white/70" : "text-white/35"}`}>
                {t.status === "running" ? "Working…" : t.status === "waiting" ? "Needs you" : timeAgo(t.updatedAt)}
                {t.steps > 0 && ` · ${t.steps} step${t.steps > 1 ? "s" : ""}`}
              </div>
            </div>
            <button
              onClick={(e) => {
                e.stopPropagation();
                onDelete(t.id);
              }}
              title="Delete"
              className={`absolute right-2 top-2.5 hidden rounded-lg p-1.5 group-hover:block ${
                t.id === activeId ? "text-white/80 hover:bg-white/20" : "text-white/40 hover:bg-white/10 hover:text-white/80"
              }`}
            >
              <Icon name="trash" className="h-3.5 w-3.5" />
            </button>
          </div>
        ))}
      </nav>

      <div className="space-y-2 border-t border-white/[0.07] p-3">
        {system && (
          <div className="flex items-center gap-2 px-2 text-[11.5px] text-white/35">
            <span className={`h-1.5 w-1.5 rounded-full ${system.gui ? "bg-[#30d158]" : "bg-[#ff9f0a]"}`} />
            <span className="truncate">
              {system.platform} · {system.shell}
              {system.gui ? " · screen control" : " · no display"}
            </span>
          </div>
        )}
        <button
          onClick={onSettings}
          className="flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-[13.5px] text-white/70 transition-colors hover:bg-white/[0.07] hover:text-white"
        >
          <Icon name="gear" className="h-[18px] w-[18px]" />
          Settings
          {hasKey === false && <span className="ml-auto rounded-full bg-[#ff9f0a]/20 px-2 py-0.5 text-[11px] font-medium text-[#ffb340]">API key</span>}
        </button>
      </div>
    </aside>
  );
}
