"use client";

import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type { HwButton } from "@/lib/types";

export interface DemoHandle {
  tap(x: number, y: number): void;
  swipe(x1: number, y1: number, x2: number, y2: number): void;
  hold(x: number, y: number): void;
  button(name: HwButton): void;
  lock(): void;
  keys(text: string): void;
}

interface App {
  id: string;
  name: string;
  icon: string;
  color: string;
}

const PAGES: App[][] = [
  [
    { id: "calendar", name: "日历", icon: "📅", color: "#f87171" },
    { id: "photos", name: "照片", icon: "🖼️", color: "#fbbf24" },
    { id: "camera", name: "相机", icon: "📷", color: "#64748b" },
    { id: "maps", name: "地图", icon: "🗺️", color: "#34d399" },
    { id: "weather", name: "天气", icon: "⛅", color: "#38bdf8" },
    { id: "clock", name: "时钟", icon: "🕒", color: "#1e293b" },
    { id: "notes", name: "备忘录", icon: "📝", color: "#facc15" },
    { id: "settings", name: "设置", icon: "⚙️", color: "#94a3b8" },
    { id: "mail", name: "邮件", icon: "✉️", color: "#60a5fa" },
    { id: "wallet", name: "钱包", icon: "👛", color: "#0f172a" },
    { id: "todo", name: "提醒事项", icon: "✅", color: "#fb7185" },
    { id: "stocks", name: "股市", icon: "📈", color: "#111827" },
  ],
  [
    { id: "store", name: "商店", icon: "🛍️", color: "#818cf8" },
    { id: "health", name: "健康", icon: "❤️", color: "#f472b6" },
    { id: "podcast", name: "播客", icon: "🎙️", color: "#a78bfa" },
    { id: "files", name: "文件", icon: "📁", color: "#38bdf8" },
    { id: "calc", name: "计算器", icon: "🧮", color: "#475569" },
    { id: "compass", name: "指南针", icon: "🧭", color: "#334155" },
    { id: "voice", name: "录音机", icon: "🔴", color: "#b91c1c" },
    { id: "tips", name: "提示", icon: "💡", color: "#f59e0b" },
  ],
];
const DOCK: App[] = [
  { id: "phone", name: "电话", icon: "📞", color: "#22c55e" },
  { id: "browser", name: "浏览器", icon: "🌐", color: "#3b82f6" },
  { id: "messages", name: "信息", icon: "💬", color: "#4ade80" },
  { id: "music", name: "音乐", icon: "🎵", color: "#f43f5e" },
];
const ALL = [...PAGES.flat(), ...DOCK];
const TOGGLES = ["Wi-Fi", "蓝牙", "飞行模式", "深色模式"] as const;

const cq = (n: number) => `${n}cqw`;

export default function DemoScreen({ ref, onToast }: { ref?: Ref<DemoHandle>; onToast?: (m: string) => void }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const [locked, setLocked] = useState(false);
  const [page, setPage] = useState(0);
  const [app, setApp] = useState<string | null>(null);
  const [notes, setNotes] = useState("");
  const [toggles, setToggles] = useState<Record<string, boolean>>({ "Wi-Fi": true, 蓝牙: true, 飞行模式: false, 深色模式: false });
  const [toast, setToast] = useState<string | null>(null);
  const [now, setNow] = useState<Date | null>(null);

  useEffect(() => {
    setNow(new Date()); // 仅在客户端取时间，避免服务端渲染与浏览器不一致(hydration)
    const t = setInterval(() => setNow(new Date()), 15000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 1300);
    return () => clearTimeout(t);
  }, [toast]);

  const say = (m: string) => {
    setToast(m);
    onToast?.(m);
  };
  const time = now ? now.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false }) : "--:--";
  const dark = toggles["深色模式"];

  useImperativeHandle(
    ref,
    () => ({
      tap(x, y) {
        const root = rootRef.current;
        if (!root) return;
        if (locked) return setLocked(false);
        const r = root.getBoundingClientRect();
        const els = document.elementsFromPoint(r.left + x * r.width, r.top + y * r.height);
        for (const el of els) {
          if (!root.contains(el)) continue;
          const t = (el as HTMLElement).closest<HTMLElement>("[data-act]");
          if (t && root.contains(t)) return t.click();
        }
      },
      swipe(x1, y1, x2, y2) {
        const dx = x2 - x1;
        const dy = y2 - y1;
        if (locked) {
          if (dy < -0.12) setLocked(false);
          return;
        }
        if (app) {
          if (dy < -0.18 && Math.abs(dx) < 0.3) setApp(null);
          return;
        }
        if (Math.abs(dx) > 0.2 && Math.abs(dx) > Math.abs(dy)) {
          setPage((p) => Math.min(PAGES.length - 1, Math.max(0, p + (dx < 0 ? 1 : -1))));
        }
      },
      hold(x, y) {
        say(`长按 (${x.toFixed(2)}, ${y.toFixed(2)})`);
      },
      button(name) {
        if (name === "home") {
          if (locked) return setLocked(false);
          setApp(null);
          setPage(0);
        } else say(name === "volumeUp" ? "🔊 音量 +" : "🔉 音量 −");
      },
      lock() {
        setApp(null);
        setLocked((l) => !l);
      },
      keys(text) {
        if (app !== "notes") return say("先打开「备忘录」再用键盘输入");
        setNotes((n) => {
          let out = n;
          for (const ch of text) out = ch === "\b" ? out.slice(0, -1) : out + ch;
          return out.slice(0, 600);
        });
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [locked, app],
  );

  const openApp = ALL.find((a) => a.id === app);
  const wallpaper = dark
    ? "linear-gradient(160deg,#0f172a 0%,#1e1b4b 55%,#312e81 100%)"
    : "linear-gradient(160deg,#38bdf8 0%,#818cf8 50%,#f472b6 100%)";

  const Icon = ({ a, label = true }: { a: App; label?: boolean }) => (
    <button
      type="button"
      data-act={`open:${a.id}`}
      onClick={() => setApp(a.id)}
      className="flex flex-col items-center"
      style={{ width: cq(17), gap: cq(1.2) }}
    >
      <span
        className="flex items-center justify-center shadow-lg"
        style={{ width: cq(15.5), height: cq(15.5), borderRadius: cq(3.8), background: a.color, fontSize: cq(8) }}
      >
        {a.icon}
      </span>
      {label && (
        <span className="text-white" style={{ fontSize: cq(3), textShadow: "0 1px 2px rgba(0,0,0,.5)" }}>
          {a.name}
        </span>
      )}
    </button>
  );

  return (
    <div ref={rootRef} className="absolute inset-0 select-none overflow-hidden text-white" style={{ containerType: "inline-size", background: wallpaper }}>
      {/* 状态栏 */}
      <div className="absolute inset-x-0 top-0 z-10 flex items-center justify-between" style={{ padding: `${cq(3.2)} ${cq(8)} 0`, fontSize: cq(3.8), fontWeight: 600 }}>
        <span>{time}</span>
        <span style={{ display: "flex", gap: cq(1.5) }}>
          <span>{toggles["Wi-Fi"] && !toggles["飞行模式"] ? "📶" : "✈️"}</span>
          <span>🔋</span>
        </span>
      </div>

      {/* 主屏幕 */}
      <div className="absolute inset-0 transition-transform duration-300" style={{ transform: app ? "scale(0.94)" : "none", opacity: app ? 0.4 : 1 }}>
        <div className="absolute inset-0 flex transition-transform duration-300" style={{ width: `${PAGES.length * 100}%`, transform: `translateX(-${(page * 100) / PAGES.length}%)` }}>
          {PAGES.map((apps, i) => (
            <div key={i} className="relative" style={{ width: `${100 / PAGES.length}%` }}>
              <div className="grid grid-cols-4 justify-items-center" style={{ padding: `${cq(17)} ${cq(4)} 0`, rowGap: cq(5.5) }}>
                {apps.map((a) => (
                  <Icon key={a.id} a={a} />
                ))}
              </div>
            </div>
          ))}
        </div>
        <div className="absolute inset-x-0 flex justify-center" style={{ bottom: cq(34), gap: cq(2) }}>
          {PAGES.map((_, i) => (
            <button
              key={i}
              type="button"
              data-act={`page:${i}`}
              onClick={() => setPage(i)}
              className="rounded-full"
              style={{ width: cq(2), height: cq(2), background: i === page ? "#fff" : "rgba(255,255,255,.4)" }}
            />
          ))}
        </div>
        <div className="absolute flex justify-around bg-white/20 backdrop-blur-md" style={{ left: cq(3), right: cq(3), bottom: cq(5), padding: `${cq(3)} ${cq(2)}`, borderRadius: cq(8) }}>
          {DOCK.map((a) => (
            <Icon key={a.id} a={a} label={false} />
          ))}
        </div>
      </div>

      {/* 应用页 */}
      {openApp && (
        <div className={`absolute inset-0 z-20 flex flex-col ${dark || openApp.id === "settings" ? "bg-slate-900" : "bg-slate-100"}`} style={{ paddingTop: cq(14) }}>
          <div className="flex items-center justify-between" style={{ padding: `0 ${cq(5)}`, color: dark || openApp.id === "settings" ? "#fff" : "#0f172a" }}>
            <button type="button" data-act="back" onClick={() => setApp(null)} style={{ fontSize: cq(4), color: "#38bdf8" }}>
              ‹ 返回
            </button>
            <b style={{ fontSize: cq(4.4) }}>{openApp.name}</b>
            <span style={{ width: cq(10) }} />
          </div>
          <div className="flex-1 overflow-hidden" style={{ padding: cq(5) }}>
            {openApp.id === "settings" ? (
              <div className="overflow-hidden bg-slate-800" style={{ borderRadius: cq(3.5) }}>
                {TOGGLES.map((t) => (
                  <div key={t} className="flex items-center justify-between border-b border-slate-700 last:border-0" style={{ padding: `${cq(3.6)} ${cq(4)}`, fontSize: cq(4) }}>
                    <span>{t}</span>
                    <button
                      type="button"
                      data-act={`toggle:${t}`}
                      onClick={() => {
                        setToggles((s) => ({ ...s, [t]: !s[t] }));
                        say(`${t}：${toggles[t] ? "关" : "开"}`);
                      }}
                      className="relative rounded-full transition"
                      style={{ width: cq(12), height: cq(7), background: toggles[t] ? "#22c55e" : "#475569" }}
                    >
                      <span className="absolute rounded-full bg-white shadow transition-all" style={{ top: cq(0.8), left: toggles[t] ? cq(5.6) : cq(0.8), width: cq(5.4), height: cq(5.4) }} />
                    </button>
                  </div>
                ))}
              </div>
            ) : openApp.id === "notes" ? (
              <div className="h-full bg-amber-50 text-slate-800 shadow-inner" style={{ borderRadius: cq(3.5), padding: cq(4), fontSize: cq(4), lineHeight: 1.6 }}>
                {notes ? (
                  <span className="whitespace-pre-wrap break-words">{notes}</span>
                ) : (
                  <span className="text-slate-400">点击电脑上的手机屏幕使其聚焦，然后直接敲键盘……</span>
                )}
                <span className="imirror-caret">▍</span>
              </div>
            ) : (
              <div className="flex h-full flex-col items-center justify-center text-center" style={{ gap: cq(3), color: "#64748b" }}>
                <span style={{ fontSize: cq(22) }}>{openApp.icon}</span>
                <span style={{ fontSize: cq(3.6) }}>演示应用 · 向上滑动或点底部横条返回</span>
              </div>
            )}
          </div>
          <button type="button" data-act="home" onClick={() => setApp(null)} className="mx-auto rounded-full bg-slate-400" style={{ width: cq(34), height: cq(1.3), marginBottom: cq(2.2) }} />
        </div>
      )}

      {/* 锁屏 */}
      {locked && (
        <div className="absolute inset-0 z-40 flex flex-col items-center text-white" style={{ background: wallpaper, paddingTop: cq(30) }}>
          <div className="absolute inset-0 bg-black/55" />
          <div className="relative flex flex-col items-center">
            <span style={{ fontSize: cq(4) }}>{now ? now.toLocaleDateString("zh-CN", { month: "long", day: "numeric", weekday: "long" }) : ""}</span>
            <b style={{ fontSize: cq(24), lineHeight: 1.1 }}>{time}</b>
            <span className="animate-pulse text-white/80" style={{ marginTop: cq(90), fontSize: cq(3.4) }}>
              点按或向上滑动解锁
            </span>
          </div>
        </div>
      )}

      {toast && (
        <div className="absolute left-1/2 z-50 -translate-x-1/2 rounded-full bg-black/70 text-white backdrop-blur" style={{ bottom: cq(24), padding: `${cq(2)} ${cq(5)}`, fontSize: cq(3.6) }}>
          {toast}
        </div>
      )}
    </div>
  );
}
