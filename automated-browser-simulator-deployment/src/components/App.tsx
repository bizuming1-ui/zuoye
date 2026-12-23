"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Autonomy, Preset, PublicSettings, SystemInfo, TaskEvent, TaskSummary } from "@/lib/types";
import { Composer } from "./Composer";
import { Icon, Logo } from "./Icon";
import { SettingsSheet } from "./SettingsSheet";
import { Sidebar } from "./Sidebar";
import { emptyLive, Timeline, type Live } from "./Timeline";
import { derive, fmtTokens } from "./timeline";

/* -------------------------------------------------------------------------- */
/*  Event stream hook                                                         */
/* -------------------------------------------------------------------------- */

function useTaskStream(taskId: string | null, onDone: () => void) {
  const [events, setEvents] = useState<TaskEvent[]>([]);
  const [live, setLive] = useState<Live>(emptyLive);
  const [ready, setReady] = useState(false);
  const doneRef = useRef(onDone);
  useEffect(() => {
    doneRef.current = onDone;
  }, [onDone]);

  useEffect(() => {
    setEvents([]);
    setLive(emptyLive);
    setReady(false);
    if (!taskId) return;

    let lastSeq = 0;
    let queue: TaskEvent[] = [];
    let raf = 0;

    const flush = () => {
      raf = 0;
      const batch = queue;
      queue = [];
      if (!batch.length) return;
      const persisted = batch.filter((e) => e.seq > 0);
      if (persisted.length) setEvents((prev) => prev.concat(persisted));
      setLive((prev) => {
        let cur = prev;
        for (const e of batch) {
          if (e.type === "delta") {
            const d = e.data;
            if (d.k === "reasoning") cur = { ...cur, reasoning: cur.reasoning + d.text };
            else if (d.k === "content") cur = { ...cur, content: cur.content + d.text };
            else if (d.k === "tool") cur = { ...cur, tools: [...cur.tools, d.name] };
            else if (d.k === "reset") cur = emptyLive;
          } else if (e.type === "assistant" || e.type === "task.done") {
            cur = emptyLive;
          }
        }
        return cur;
      });
      if (batch.some((e) => e.type === "task.done")) doneRef.current();
      if (batch.some((e) => e.type === "replay.end")) setReady(true);
    };

    const es = new EventSource(`/api/tasks/${taskId}/events`);
    es.onmessage = (m) => {
      let ev: TaskEvent;
      try {
        ev = JSON.parse(m.data);
      } catch {
        return;
      }
      if (ev.seq > 0) {
        if (ev.seq <= lastSeq) return;
        lastSeq = ev.seq;
      }
      queue.push(ev);
      if (!raf) raf = requestAnimationFrame(flush);
    };
    return () => {
      es.close();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [taskId]);

  return { events, live, ready };
}

/* -------------------------------------------------------------------------- */
/*  App                                                                       */
/* -------------------------------------------------------------------------- */

export default function App() {
  const [tasks, setTasks] = useState<TaskSummary[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [settings, setSettings] = useState<PublicSettings | null>(null);
  const [system, setSystem] = useState<SystemInfo | null>(null);
  const [text, setText] = useState("");
  const [preset, setPreset] = useState<Preset>("balanced");
  const [autonomy, setAutonomy] = useState<Autonomy>("balanced");
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const [navOpen, setNavOpen] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const defaultsApplied = useRef(false);

  const refreshTasks = useCallback(async () => {
    try {
      const r = await fetch("/api/tasks", { cache: "no-store" });
      if (r.ok) setTasks((await r.json()).tasks);
    } catch {
      /* server restarting */
    }
  }, []);

  const { events, live, ready } = useTaskStream(activeId, refreshTasks);
  const derived = useMemo(() => derive(events), [events]);
  const meta = tasks.find((t) => t.id === activeId) ?? null;

  const derivedActive = derived.status === "running" || derived.status === "waiting";
  const running = !!activeId && derivedActive && (meta ? !!meta.running : true);
  const waiting = running && derived.status === "waiting";

  // initial load
  useEffect(() => {
    refreshTasks();
    fetch("/api/settings")
      .then((r) => r.json())
      .then((j) => {
        setSettings(j.settings);
        if (!defaultsApplied.current && j.settings) {
          defaultsApplied.current = true;
          setPreset(j.settings.defaultPreset);
          setAutonomy(j.settings.defaultAutonomy);
        }
      })
      .catch(() => {});
    fetch("/api/system")
      .then((r) => r.json())
      .then(setSystem)
      .catch(() => {});
  }, [refreshTasks]);

  // poll the history list
  useEffect(() => {
    const anyRunning = tasks.some((t) => t.running);
    const id = setInterval(refreshTasks, anyRunning ? 2500 : 8000);
    return () => clearInterval(id);
  }, [tasks, refreshTasks]);

  // keep the view pinned to the bottom while streaming (unless the user scrolled up)
  useEffect(() => {
    const el = scrollRef.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [events.length, live, running]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 7000);
    return () => clearTimeout(t);
  }, [toast]);

  const select = (id: string) => {
    stick.current = true;
    setActiveId(id);
    setNavOpen(false);
    const t = tasks.find((x) => x.id === id);
    if (t) {
      setPreset(t.preset);
      setAutonomy(t.autonomy);
    }
  };

  const newTask = () => {
    setActiveId(null);
    setText("");
    setNavOpen(false);
  };

  const submit = async () => {
    const prompt = text.trim();
    if (!prompt || running) return;
    if (settings && !settings.hasKey) {
      setSettingsOpen(true);
      return;
    }
    setText("");
    stick.current = true;
    try {
      const res = await fetch("/api/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, taskId: activeId ?? undefined, preset, autonomy }),
      });
      const j = await res.json();
      if (!res.ok) {
        setText(prompt);
        setToast(j.error ?? "Could not start the task.");
        return;
      }
      if (!activeId) setActiveId(j.taskId);
      refreshTasks();
    } catch (e) {
      setText(prompt);
      setToast(String(e));
    }
  };

  const stop = async () => {
    if (!activeId) return;
    await fetch(`/api/tasks/${activeId}/stop`, { method: "POST" });
  };

  const respond = async (callId: string, body: { approved?: boolean; answer?: string }) => {
    if (!activeId) return;
    await fetch(`/api/tasks/${activeId}/respond`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ callId, ...body }),
    });
  };

  const remove = async (id: string) => {
    await fetch(`/api/tasks/${id}`, { method: "DELETE" });
    if (id === activeId) setActiveId(null);
    refreshTasks();
  };

  const suggestions = [
    "Research the latest news about AI agents and save a one-page brief as brief.md in my workspace",
    "Show me which 10 files take the most disk space in my home folder",
    "Check my machine's CPU, memory and disk usage and tell me if anything looks off",
    ...(system?.gui ? ["Open the calculator, compute 1234 × 5678 and read me the result"] : ["Create a small Python script that prints the first 20 primes, run it, and show the output"]),
  ];

  const statusLabel =
    waiting ? "Waiting for you" : running ? "Working" : derived.status === "completed" ? "Completed" : derived.status === "failed" ? "Failed" : derived.status === "stopped" ? "Stopped" : "";
  const statusColor = waiting ? "#ff9f0a" : running ? "#0a84ff" : derived.status === "completed" ? "#30d158" : derived.status === "failed" ? "#ff453a" : "#8e8e93";

  return (
    <div className="flex h-screen w-screen overflow-hidden">
      {/* Sidebar (desktop) */}
      <Sidebar
        className="hidden md:flex"
        tasks={tasks}
        activeId={activeId}
        system={system}
        hasKey={settings ? settings.hasKey : null}
        onSelect={select}
        onNew={newTask}
        onDelete={remove}
        onSettings={() => setSettingsOpen(true)}
      />
      {/* Sidebar (mobile drawer) */}
      {navOpen && (
        <div className="fixed inset-0 z-40 md:hidden" onClick={() => setNavOpen(false)}>
          <div className="absolute inset-0 bg-black/60 backdrop-blur-sm" />
          <Sidebar
            className="pop absolute inset-y-0 left-0 !bg-[#1c1c1e]/95"
            tasks={tasks}
            activeId={activeId}
            system={system}
            hasKey={settings ? settings.hasKey : null}
            onSelect={select}
            onNew={newTask}
            onDelete={remove}
            onSettings={() => {
              setNavOpen(false);
              setSettingsOpen(true);
            }}
          />
        </div>
      )}

      <main className="relative flex min-w-0 flex-1 flex-col">
        {/* Top bar */}
        <header className="absolute inset-x-0 top-0 z-20 flex h-14 items-center gap-3 border-b border-white/[0.06] bg-black/40 px-4 backdrop-blur-2xl">
          <button onClick={() => setNavOpen(true)} className="grid h-8 w-8 place-items-center rounded-lg text-white/70 hover:bg-white/10 md:hidden">
            <Icon name="menu" className="h-5 w-5" />
          </button>
          <div className="min-w-0 flex-1 text-center md:text-left">
            <div className="truncate text-[14px] font-semibold tracking-tight text-white/90">{activeId ? meta?.title ?? "Task" : "New task"}</div>
            {activeId && statusLabel && (
              <div className="flex items-center justify-center gap-1.5 text-[11.5px] md:justify-start" style={{ color: statusColor }}>
                <span className={`h-1.5 w-1.5 rounded-full ${running ? "pulse-dot" : ""}`} style={{ background: statusColor }} />
                {statusLabel}
                {derived.steps > 0 && <span className="text-white/30">· {derived.steps} steps · {fmtTokens(derived.promptTokens + derived.completionTokens)} tokens</span>}
              </div>
            )}
          </div>
          {running && (
            <button onClick={stop} className="flex items-center gap-1.5 rounded-full bg-[#ff453a]/15 px-3.5 py-1.5 text-[12.5px] font-medium text-[#ff6961] transition hover:bg-[#ff453a]/25 active:scale-95">
              <Icon name="stop" className="h-3.5 w-3.5" />
              Stop
            </button>
          )}
          <button onClick={() => setSettingsOpen(true)} className="grid h-8 w-8 place-items-center rounded-lg text-white/60 hover:bg-white/10 md:hidden">
            <Icon name="gear" className="h-5 w-5" />
          </button>
        </header>

        {/* Scroll area */}
        <div
          ref={scrollRef}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 140;
          }}
          className="min-h-0 flex-1 overflow-y-auto pb-40 pt-14"
        >
          {!activeId ? (
            <Hero
              hasKey={settings?.hasKey ?? true}
              suggestions={suggestions}
              onPick={(s) => setText(s)}
              onSettings={() => setSettingsOpen(true)}
            />
          ) : (
            <>
              {!ready && events.length === 0 && (
                <div className="grid place-items-center pt-24">
                  <span className="spinner inline-block h-5 w-5 rounded-full border-2 border-white/15 border-t-white/70" />
                </div>
              )}
              <Timeline
                blocks={derived.blocks}
                live={live}
                running={running}
                onApprove={(id, ok) => respond(id, { approved: ok })}
                onAnswer={(id, a) => respond(id, { answer: a })}
                onOpenImage={setLightbox}
              />
            </>
          )}
        </div>

        {/* Composer */}
        <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black via-black/85 to-transparent pt-10">
          <div className="pointer-events-auto">
            <Composer
              value={text}
              onChange={setText}
              onSubmit={submit}
              onStop={stop}
              running={running}
              preset={preset}
              autonomy={autonomy}
              onPreset={setPreset}
              onAutonomy={setAutonomy}
              placeholder={
                waiting
                  ? "Skydive is waiting for your answer above…"
                  : running
                    ? "Skydive is working…"
                    : activeId
                      ? "Send a follow-up…"
                      : "Ask Skydive to do something on this computer…"
              }
            />
          </div>
        </div>
      </main>

      <SettingsSheet open={settingsOpen} settings={settings} onClose={() => setSettingsOpen(false)} onSaved={setSettings} />

      {lightbox && (
        <div className="fade-in fixed inset-0 z-[60] grid cursor-zoom-out place-items-center bg-black/85 p-6 backdrop-blur-xl" onClick={() => setLightbox(null)}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={lightbox} alt="Screenshot" className="pop max-h-full max-w-full rounded-2xl shadow-[0_30px_100px_rgba(0,0,0,0.8)] hairline" />
        </div>
      )}

      {toast && (
        <div className="pop fixed left-1/2 top-5 z-[70] max-w-[min(92vw,520px)] -translate-x-1/2 rounded-2xl bg-[#ff453a]/90 px-4 py-3 text-[13.5px] font-medium text-white shadow-2xl backdrop-blur-xl">
          {toast}
        </div>
      )}
    </div>
  );
}

function Hero({
  hasKey,
  suggestions,
  onPick,
  onSettings,
}: {
  hasKey: boolean;
  suggestions: string[];
  onPick: (s: string) => void;
  onSettings: () => void;
}) {
  return (
    <div className="mx-auto flex min-h-full w-full max-w-[760px] flex-col items-center justify-center px-6 pb-10 pt-10 text-center">
      <div className="fade-up">
        <div className="mx-auto mb-6 w-fit drop-shadow-[0_12px_40px_rgba(10,132,255,0.45)]">
          <Logo size={72} />
        </div>
        <h1 className="title-gradient text-[44px] font-semibold leading-[1.05] tracking-[-0.03em] sm:text-[56px]">Skydive</h1>
        <p className="mx-auto mt-3 max-w-md text-[18px] leading-snug text-white/50">Tell your computer what to do. Skydive does it — fast, and carefully.</p>
      </div>

      {!hasKey && (
        <button
          onClick={onSettings}
          className="fade-up mt-8 flex items-center gap-2 rounded-full bg-[#ff9f0a]/15 px-5 py-2.5 text-[14px] font-medium text-[#ffb340] transition hover:bg-[#ff9f0a]/25 active:scale-95"
          style={{ animationDelay: "80ms" }}
        >
          <Icon name="shield" className="h-4 w-4" />
          Add your DeepSeek API key to begin
        </button>
      )}

      <div className="mt-10 grid w-full grid-cols-1 gap-3 sm:grid-cols-2">
        {suggestions.map((s, i) => (
          <button
            key={s}
            onClick={() => onPick(s)}
            style={{ animationDelay: `${120 + i * 60}ms` }}
            className="fade-up glass rounded-2xl p-4 text-left text-[13.5px] leading-snug text-white/70 transition-all hover:-translate-y-0.5 hover:bg-white/[0.09] hover:text-white active:scale-[0.98]"
          >
            {s}
          </button>
        ))}
      </div>
    </div>
  );
}
