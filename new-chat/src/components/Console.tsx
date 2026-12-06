"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import AgentPanel from "@/components/AgentPanel";
import DemoScreen, { type DemoHandle } from "@/components/DemoScreen";
import GestureLayer from "@/components/GestureLayer";
import MirrorView, { type StreamState } from "@/components/MirrorView";
import PairPanel from "@/components/PairPanel";
import PhoneFrame from "@/components/PhoneFrame";
import type { AgentClient } from "@/lib/agentClient";
import { parseIosMajor, type AgentInfo, type Driver, type HwButton, type LogEntry, type LogLevel, type PairedDevice } from "@/lib/types";

type Tab = "agent" | "pair";
const DEFAULT_ASPECT = 9 / 19.5;

export default function Console() {
  const [tab, setTab] = useState<Tab>("agent");
  const [origin, setOrigin] = useState("");
  const [client, setClient] = useState<AgentClient | null>(null);
  const [info, setInfo] = useState<AgentInfo | null>(null);
  const [streamState, setStreamState] = useState<StreamState>("idle");
  const [streamMsg, setStreamMsg] = useState("");
  const [stats, setStats] = useState({ fps: 0, kbps: 0, w: 0, h: 0 });
  const [aspect, setAspect] = useState(DEFAULT_ASPECT);
  const [paired, setPaired] = useState<PairedDevice | null>(null);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [text, setText] = useState("");
  const demoRef = useRef<DemoHandle>(null);
  const logId = useRef(0);

  useEffect(() => {
    setOrigin(window.location.origin);
  }, []);

  const log = useCallback((level: LogLevel, msg: string) => {
    const t = new Date().toLocaleTimeString("zh-CN", { hour12: false });
    setLogs((l) => [{ id: ++logId.current, t, level, msg }, ...l].slice(0, 60));
  }, []);

  const demoDriver = useMemo<Driver>(
    () => ({
      kind: "demo",
      tap: (x, y) => demoRef.current?.tap(x, y),
      swipe: (a, b, c, d) => demoRef.current?.swipe(a, b, c, d),
      hold: (x, y) => demoRef.current?.hold(x, y),
      button: (n) => demoRef.current?.button(n),
      lock: () => demoRef.current?.lock(),
      keys: (t) => demoRef.current?.keys(t),
    }),
    [],
  );

  const live = !!client;
  const driver: Driver = client ?? demoDriver;
  const viewOnly = live && !!info?.viewOnly;

  const onStreamState = useCallback((s: StreamState, m?: string) => {
    setStreamState(s);
    setStreamMsg(m ?? "");
  }, []);

  const onConnected = useCallback((c: AgentClient, i: AgentInfo) => {
    setClient(c);
    setInfo(i);
  }, []);
  const onDisconnected = useCallback(() => {
    setClient(null);
    setInfo(null);
    setAspect(DEFAULT_ASPECT);
    setStats({ fps: 0, kbps: 0, w: 0, h: 0 });
  }, []);

  const press = (b: HwButton) =>
    Promise.resolve(driver.button(b))
      .then(() => log("ok", `按键 ${b}`))
      .catch((e: unknown) => log("error", e instanceof Error ? e.message : "按键失败"));
  const lock = () =>
    Promise.resolve(driver.lock())
      .then(() => log("ok", "锁屏/唤醒"))
      .catch((e: unknown) => log("error", e instanceof Error ? e.message : "失败"));
  const sendText = () => {
    if (!text) return;
    Promise.resolve(driver.keys(text))
      .then(() => log("ok", `输入 ${JSON.stringify(text)}`))
      .catch((e: unknown) => log("error", e instanceof Error ? e.message : "输入失败"));
    setText("");
  };

  // 真机与扫码设备的“同一台”交叉校验：iOS 主版本号是否一致，避免误控别人的/另一台手机
  const crossCheck = useMemo(() => {
    if (!paired || !info?.osVersion) return null;
    const a = parseIosMajor(paired.userAgent);
    const b = Number(info.osVersion.split(".")[0]);
    if (a == null || Number.isNaN(b)) return null;
    return a === b ? { ok: true, msg: `扫码手机 (iOS ${a}) 与 USB 真机 (iOS ${info.osVersion}) 版本一致` } : { ok: false, msg: `⚠ 扫码手机是 iOS ${a}，但正在控制的 USB 设备是 iOS ${info.osVersion}，可能不是同一台手机！` };
  }, [paired, info]);

  const lvColor: Record<LogLevel, string> = { info: "text-slate-300", ok: "text-emerald-300", warn: "text-amber-300", error: "text-rose-300" };

  return (
    <main className="min-h-screen bg-slate-950 bg-[radial-gradient(ellipse_at_top,rgba(56,189,248,0.12),transparent_60%)] text-slate-100">
      <header className="border-b border-white/10 px-6 py-4">
        <div className="mx-auto flex max-w-[1500px] flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-semibold tracking-tight">
              iMirror <span className="text-sky-400">Studio</span>
            </h1>
            <p className="text-xs text-slate-400">在电脑上显示 iPhone 屏幕，用鼠标直接操控 · 扫码连接真机 · 数据不经过云端</p>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            <span className={`rounded-full px-3 py-1 ${live ? "bg-emerald-500/20 text-emerald-300" : "bg-amber-500/20 text-amber-200"}`}>{live ? "● 真机直连" : "○ 演示模式（未连接真机）"}</span>
            {viewOnly && <span className="rounded-full bg-amber-500/20 px-3 py-1 text-amber-200">只读</span>}
            {paired && <span className="rounded-full bg-sky-500/20 px-3 py-1 text-sky-200">已扫码配对</span>}
          </div>
        </div>
      </header>

      <div className="mx-auto grid max-w-[1500px] gap-6 p-4 lg:grid-cols-[370px_minmax(0,1fr)_330px] lg:p-6">
        {/* 左：连接 */}
        <aside className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 backdrop-blur">
          <div className="mb-4 grid grid-cols-2 rounded-xl bg-black/30 p-1 text-sm">
            {([
              ["agent", "🔌 USB 真机镜像"],
              ["pair", "📱 扫码配对"],
            ] as const).map(([k, label]) => (
              <button key={k} type="button" onClick={() => setTab(k)} className={`rounded-lg py-2 transition ${tab === k ? "bg-white/15 text-white" : "text-slate-400 hover:text-white"}`}>
                {label}
              </button>
            ))}
          </div>
          <div className={tab === "agent" ? "" : "hidden"}>
            <AgentPanel origin={origin || "http://localhost:3000"} client={client} info={info} streamState={streamState} streamMsg={streamMsg} stats={stats} onConnected={onConnected} onDisconnected={onDisconnected} onLog={log} />
          </div>
          <div className={tab === "pair" ? "" : "hidden"}>
            <PairPanel defaultOrigin={origin} onDevice={setPaired} onLog={log} />
          </div>
          {crossCheck && <p className={`mt-4 rounded-lg border p-2 text-xs ${crossCheck.ok ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-200" : "border-rose-500/40 bg-rose-500/10 text-rose-200"}`}>{crossCheck.msg}</p>}
        </aside>

        {/* 中：手机 */}
        <section className="flex min-w-0 flex-col items-center justify-start gap-4 py-2">
          <PhoneFrame aspect={aspect} onButton={press} onLock={lock} disabled={viewOnly}>
            {live ? <MirrorView client={client} onState={onStreamState} onStats={setStats} onAspect={setAspect} /> : <DemoScreen ref={demoRef} />}
            <GestureLayer driver={driver} disabled={viewOnly} onLog={log} />
            {live && streamState !== "live" && (
              <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/70 px-6 text-center text-xs text-slate-300">{streamState === "error" ? streamMsg || "画面中断，正在重连…" : "正在等待画面…"}</div>
            )}
          </PhoneFrame>
          <p className="max-w-md text-center text-xs text-slate-400">
            {live ? "鼠标即手指：点击=点按 · 按住≥0.5 秒=长按 · 拖拽=滑动 · 滚轮=滚动 · 点一下屏幕后可直接敲键盘" : "这是演示手机，操作方式与真机完全一致：试试点「设置」里的开关、左右拖拽翻页、打开「备忘录」后用键盘打字。"}
          </p>
        </section>

        {/* 右：控制 */}
        <aside className="space-y-4">
          <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 text-sm">
            <h2 className="mb-3 font-medium">快捷控制</h2>
            <div className="grid grid-cols-4 gap-2 text-xs">
              {([
                ["🏠", "Home", () => press("home")],
                ["🔒", "锁屏", lock],
                ["🔊", "音量+", () => press("volumeUp")],
                ["🔉", "音量−", () => press("volumeDown")],
              ] as const).map(([i, l, fn]) => (
                <button key={l} type="button" disabled={viewOnly} onClick={fn} className="rounded-lg bg-white/10 py-2 hover:bg-white/20 disabled:opacity-40">
                  <div className="text-base">{i}</div>
                  {l}
                </button>
              ))}
            </div>
            <div className="mt-3 flex gap-2">
              <input value={text} maxLength={200} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === "Enter" && sendText()} placeholder="输入文字发送到手机焦点输入框" className="min-w-0 flex-1 rounded-lg border border-white/10 bg-black/30 px-3 py-2 text-xs outline-none focus:border-sky-400" />
              <button type="button" disabled={viewOnly || !text} onClick={sendText} className="rounded-lg bg-sky-500 px-3 text-xs font-medium hover:bg-sky-400 disabled:opacity-40">
                发送
              </button>
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 text-sm">
            <h2 className="mb-2 font-medium">操作日志</h2>
            <ul className="max-h-72 space-y-1 overflow-y-auto font-mono text-[11px]">
              {logs.length === 0 && <li className="text-slate-500">暂无操作</li>}
              {logs.map((l) => (
                <li key={l.id} className={lvColor[l.level]}>
                  <span className="text-slate-500">{l.t}</span> {l.msg}
                </li>
              ))}
            </ul>
          </div>

          <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4 text-xs leading-relaxed text-slate-400">
            <h2 className="mb-2 text-sm font-medium text-slate-200">安全说明</h2>
            <ul className="list-disc space-y-1 pl-4">
              <li>真机画面与触控只在「手机 → 本机 Agent → 浏览器」之间流动，不经过本网站服务器。</li>
              <li>Agent 仅监听 127.0.0.1，令牌 256 位随机、Origin/Host 白名单、可用 --view-only 只读。</li>
              <li>二维码一次性、5 分钟过期，且必须核对手机上的 6 位校验码；任一方可随时断开。</li>
            </ul>
          </div>
        </aside>
      </div>
    </main>
  );
}
