"use client";

import { useState } from "react";
import { Icon } from "./Icon";
import { Markdown } from "./Markdown";
import { fmtDuration, toolMeta, toolSummary, type Block, type ToolBlock } from "./timeline";

export interface Live {
  reasoning: string;
  content: string;
  tools: string[];
}

export const emptyLive: Live = { reasoning: "", content: "", tools: [] };

interface Props {
  blocks: Block[];
  live: Live;
  running: boolean;
  onApprove: (callId: string, approved: boolean) => void;
  onAnswer: (callId: string, answer: string) => void;
  onOpenImage: (url: string) => void;
}

export function Timeline({ blocks, live, running, onApprove, onAnswer, onOpenImage }: Props) {
  const hasLive = !!(live.reasoning || live.content || live.tools.length);
  return (
    <div className="mx-auto w-full max-w-[760px] space-y-3 px-5 pb-6 pt-6">
      {blocks.map((b) => {
        switch (b.kind) {
          case "user":
            return (
              <div key={b.key} className="fade-up flex justify-end pt-3">
                <div className="max-w-[85%] whitespace-pre-wrap rounded-[22px] rounded-br-md bg-[#0a84ff] px-4 py-2.5 text-[15px] leading-snug text-white shadow-[0_6px_24px_rgba(10,132,255,0.25)]">
                  {b.text}
                </div>
              </div>
            );
          case "assistant":
            return <AssistantBlock key={b.key} reasoning={b.reasoning} content={b.content} final={b.final} />;
          case "tool":
            return <ToolCard key={b.key} t={b} onApprove={onApprove} onAnswer={onAnswer} onOpenImage={onOpenImage} />;
          case "done":
            return <DoneRow key={b.key} b={b} />;
        }
      })}
      {running && <LiveBlock live={live} show={hasLive} />}
    </div>
  );
}

function AssistantBlock({ reasoning, content, final }: { reasoning: string; content: string; final: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="fade-up space-y-2">
      {reasoning.trim() && (
        <div>
          <button
            onClick={() => setOpen((o) => !o)}
            className="group flex items-center gap-1.5 text-[12.5px] text-white/40 transition-colors hover:text-white/65"
          >
            <Icon name="chevron" className={`h-3 w-3 transition-transform ${open ? "rotate-90" : ""}`} strokeWidth={2.4} />
            <Icon name="brain" className="h-3.5 w-3.5" />
            <span>Thought process</span>
          </button>
          {open && (
            <div className="fade-in mt-2 max-h-72 overflow-y-auto whitespace-pre-wrap border-l border-white/10 pl-3 text-[13px] leading-relaxed text-white/45">
              {reasoning.trim()}
            </div>
          )}
        </div>
      )}
      {content.trim() &&
        (final ? (
          <div className="rounded-3xl bg-white/[0.045] px-5 py-3.5 hairline">
            <Markdown text={content} />
          </div>
        ) : (
          <div className="px-1 text-[14.5px] leading-relaxed text-white/75">
            <Markdown text={content} />
          </div>
        ))}
    </div>
  );
}

function StateBadge({ t }: { t: ToolBlock }) {
  switch (t.state) {
    case "running":
      return <span className="spinner inline-block h-4 w-4 rounded-full border-2 border-white/15 border-t-white/80" />;
    case "queued":
      return <span className="pulse-dot h-2 w-2 rounded-full bg-white/40" />;
    case "awaiting":
      return <span className="pulse-dot h-2 w-2 rounded-full bg-[#ff9f0a]" />;
    case "ok":
      return (
        <span className="grid h-5 w-5 place-items-center rounded-full bg-[#30d158]/15 text-[#30d158]">
          <Icon name="check" className="h-3 w-3" strokeWidth={3} />
        </span>
      );
    default:
      return (
        <span className="grid h-5 w-5 place-items-center rounded-full bg-[#ff453a]/15 text-[#ff453a]">
          <Icon name="x" className="h-3 w-3" strokeWidth={3} />
        </span>
      );
  }
}

function ToolCard({
  t,
  onApprove,
  onAnswer,
  onOpenImage,
}: {
  t: ToolBlock;
  onApprove: (id: string, ok: boolean) => void;
  onAnswer: (id: string, a: string) => void;
  onOpenImage: (u: string) => void;
}) {
  const meta = toolMeta(t.name);
  const [open, setOpen] = useState(false);
  const [answer, setAnswer] = useState("");
  const summary = toolSummary(t.name, t.args);
  const pendingApproval = t.approval?.state === "pending";
  const pendingAsk = t.ask?.pending;
  const hasDetail = !!t.output || (t.args && typeof t.args === "object");

  return (
    <div className={`fade-up overflow-hidden rounded-2xl hairline transition-colors ${pendingApproval ? "bg-[#ff9f0a]/[0.09]" : "bg-white/[0.045]"}`}>
      <button
        onClick={() => hasDetail && setOpen((o) => !o)}
        className="flex w-full items-center gap-3 px-3.5 py-3 text-left"
      >
        <span
          className="grid h-8 w-8 shrink-0 place-items-center rounded-[10px] text-white shadow-inner"
          style={{ background: `linear-gradient(145deg, ${meta.color}, ${meta.color}bb)` }}
        >
          <Icon name={meta.icon} className="h-[17px] w-[17px]" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[13.5px] font-medium text-white/90">{meta.label}</span>
          {summary && <span className="block truncate font-mono text-[12px] text-white/45">{summary}</span>}
        </span>
        {t.durationMs !== undefined && t.state !== "queued" && (
          <span className="shrink-0 text-[11.5px] tabular-nums text-white/30">{fmtDuration(t.durationMs)}</span>
        )}
        <StateBadge t={t} />
      </button>

      {t.imageUrl && (
        <button onClick={() => onOpenImage(t.imageUrl!)} className="block w-full px-3.5 pb-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={t.imageUrl}
            alt="Screenshot"
            className="max-h-[300px] w-full rounded-xl object-cover object-top transition-opacity hover:opacity-90 hairline"
          />
        </button>
      )}

      {pendingApproval && t.approval && (
        <div className="pop border-t border-white/[0.07] px-3.5 py-3">
          <div className="mb-2.5 flex items-start gap-2 text-[13px] text-[#ffb340]">
            <Icon name="shield" className="mt-0.5 h-4 w-4 shrink-0" />
            <span>
              <b className="font-semibold">Approval needed</b> — {t.approval.reason}
            </span>
          </div>
          {t.args?.command && (
            <pre className="mb-3 max-h-40 overflow-auto rounded-lg bg-black/40 p-2.5 font-mono text-[12px] text-white/75">{String(t.args.command)}</pre>
          )}
          <div className="flex gap-2">
            <button onClick={() => onApprove(t.callId, true)} className="rounded-full bg-[#0a84ff] px-4 py-1.5 text-[13px] font-medium text-white transition-all hover:brightness-110 active:scale-95">
              Allow
            </button>
            <button onClick={() => onApprove(t.callId, false)} className="rounded-full bg-white/10 px-4 py-1.5 text-[13px] font-medium text-white/85 transition-all hover:bg-white/15 active:scale-95">
              Deny
            </button>
          </div>
        </div>
      )}

      {t.ask && (
        <div className="border-t border-white/[0.07] px-3.5 py-3">
          <div className="mb-2 text-[14px] text-white/85">{t.ask.question}</div>
          {pendingAsk ? (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                onAnswer(t.callId, answer.trim());
              }}
              className="flex gap-2"
            >
              <input
                autoFocus
                value={answer}
                onChange={(e) => setAnswer(e.target.value)}
                placeholder="Your answer…"
                className="min-w-0 flex-1 rounded-full bg-black/40 px-4 py-2 text-[14px] text-white placeholder:text-white/30 hairline focus:shadow-[0_0_0_2px_rgba(10,132,255,0.6)]"
              />
              <button type="submit" className="rounded-full bg-[#0a84ff] px-4 text-[13px] font-medium text-white active:scale-95">
                Send
              </button>
            </form>
          ) : (
            <div className="text-[13px] text-white/50">You: {t.ask.answer || "—"}</div>
          )}
        </div>
      )}

      {open && (
        <div className="fade-in space-y-2 border-t border-white/[0.07] bg-black/30 px-3.5 py-3">
          {t.args && typeof t.args === "object" && (
            <pre className="max-h-56 overflow-auto whitespace-pre-wrap break-all font-mono text-[11.5px] leading-relaxed text-white/55">
              {JSON.stringify(t.args, null, 2)}
            </pre>
          )}
          {t.output && (
            <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words font-mono text-[12px] leading-relaxed text-white/75">{t.output}</pre>
          )}
        </div>
      )}
    </div>
  );
}

function DoneRow({ b }: { b: Extract<Block, { kind: "done" }> }) {
  const map = {
    completed: { color: "#30d158", text: "Completed", icon: "check" as const },
    failed: { color: "#ff453a", text: "Failed", icon: "x" as const },
    stopped: { color: "#8e8e93", text: "Stopped", icon: "stop" as const },
  } as const;
  const m = map[b.status as keyof typeof map] ?? map.completed;
  return (
    <div className="fade-up space-y-2 pt-1">
      {b.status === "failed" && b.error && (
        <div className="rounded-2xl bg-[#ff453a]/10 px-4 py-3 text-[13.5px] leading-relaxed text-[#ff8a80] hairline">{b.error}</div>
      )}
      <div className="flex items-center justify-center gap-2 text-[12px] text-white/35">
        <span style={{ color: m.color }} className="inline-flex items-center gap-1 font-medium">
          <Icon name={m.icon} className="h-3 w-3" strokeWidth={2.6} />
          {m.text}
        </span>
        {b.durationMs > 0 && <span>· {fmtDuration(b.durationMs)}</span>}
      </div>
    </div>
  );
}

function LiveBlock({ live, show }: { live: Live; show: boolean }) {
  const tail = live.reasoning.length > 260 ? "…" + live.reasoning.slice(-260) : live.reasoning;
  return (
    <div className="fade-in space-y-2">
      {live.reasoning && !live.content && (
        <div className="px-1 text-[13px] leading-relaxed text-white/35">
          <span className="shimmer-text mr-2 font-medium">Thinking</span>
          <span className="whitespace-pre-wrap italic">{tail}</span>
        </div>
      )}
      {live.content && (
        <div className="px-1 text-[14.5px] leading-relaxed text-white/80">
          <Markdown text={live.content} />
        </div>
      )}
      {live.tools.map((n, i) => (
        <div key={i} className="flex items-center gap-2 px-1 text-[13px] text-white/45">
          <span className="spinner inline-block h-3.5 w-3.5 rounded-full border-2 border-white/15 border-t-white/70" />
          Preparing “{toolMeta(n).label}”…
        </div>
      ))}
      {!show && (
        <div className="flex items-center gap-1.5 px-1 py-1">
          <span className="typing-dot" />
          <span className="typing-dot" style={{ animationDelay: "0.15s" }} />
          <span className="typing-dot" style={{ animationDelay: "0.3s" }} />
        </div>
      )}
    </div>
  );
}
