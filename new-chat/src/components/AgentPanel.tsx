"use client";

import { useEffect, useState } from "react";
import { AgentClient, normalizeAgentBase } from "@/lib/agentClient";
import type { AgentInfo } from "@/lib/types";
import type { StreamState } from "@/components/MirrorView";

interface Props {
  origin: string;
  client: AgentClient | null;
  info: AgentInfo | null;
  streamState: StreamState;
  streamMsg: string;
  stats: { fps: number; kbps: number; w: number; h: number };
  onConnected: (client: AgentClient, info: AgentInfo) => void;
  onDisconnected: () => void;
  onLog: (level: "info" | "ok" | "warn" | "error", msg: string) => void;
}

const STORAGE = "imirror:agent";

function CopyBox({ text }: { text: string }) {
  const [ok, setOk] = useState(false);
  return (
    <div className="relative">
      <pre className="overflow-x-auto rounded-lg bg-black/50 p-3 pr-16 text-[11px] leading-relaxed text-emerald-300">{text}</pre>
      <button
        type="button"
        onClick={() => {
          void navigator.clipboard?.writeText(text).then(() => {
            setOk(true);
            setTimeout(() => setOk(false), 1200);
          });
        }}
        className="absolute right-2 top-2 rounded bg-white/10 px-2 py-1 text-[11px] text-white hover:bg-white/20"
      >
        {ok ? "已复制" : "复制"}
      </button>
    </div>
  );
}

export default function AgentPanel({ origin, client, info, streamState, streamMsg, stats, onConnected, onDisconnected, onLog }: Props) {
  const [url, setUrl] = useState("http://127.0.0.1:8765");
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [fps, setFps] = useState(30);
  const [scale, setScale] = useState(60);
  const [quality, setQuality] = useState(50);

  useEffect(() => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(STORAGE) ?? "null") as { url?: string; token?: string } | null;
      if (saved?.url) setUrl(saved.url);
      if (saved?.token) setToken(saved.token);
    } catch {
      /* ignore */
    }
  }, []);

  const connect = async () => {
    setError("");
    const base = normalizeAgentBase(url);
    if (!base) return setError("出于安全考虑，只允许连接本机地址 http://127.0.0.1:端口 或 http://localhost:端口");
    if (token.trim().length < 16) return setError("请粘贴 Agent 启动时终端里打印的访问令牌");
    setBusy(true);
    try {
      await AgentClient.health(base);
      const c = new AgentClient(base, token.trim());
      const i = await c.info();
      sessionStorage.setItem(STORAGE, JSON.stringify({ url: base, token: token.trim() }));
      if (!i.wda) onLog("warn", `Agent 在线，但 WDA 未就绪：${i.wdaError ?? "未知原因"}`);
      else onLog("ok", `已连接 Agent v${i.version}（iOS ${i.osVersion ?? "?"}${i.viewOnly ? "，只读" : ""}）`);
      onConnected(c, i);
    } catch (e) {
      const msg = e instanceof Error ? e.message : "连接失败";
      setError(msg);
      onLog("error", msg);
    } finally {
      setBusy(false);
    }
  };

  const disconnect = () => {
    sessionStorage.removeItem(STORAGE);
    setToken("");
    onDisconnected();
    onLog("info", "已断开 Agent");
  };

  const applyQuality = async () => {
    try {
      await client?.quality(fps, scale, quality);
      onLog("ok", `画质已应用：${fps}fps / 缩放 ${scale}% / JPEG ${quality}`);
    } catch (e) {
      onLog("error", e instanceof Error ? e.message : "设置失败");
    }
  };

  const screenshot = async () => {
    try {
      const blob = await client!.screenshot();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `iphone-${Date.now()}.png`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 2000);
      onLog("ok", "截图已保存");
    } catch (e) {
      onLog("error", e instanceof Error ? e.message : "截图失败");
    }
  };

  const cmd = `# 1) 可选：编译 C 加速库（没有也能跑）\nmake -C agent/native\n# 2) 启动本地 Agent（自动用 iproxy 走 USB）\npython3 agent/ios_mirror_agent.py --iproxy \\\n  --allow-origin ${origin}`;

  return (
    <div className="space-y-4 text-sm">
      {!client ? (
        <>
          <ol className="list-decimal space-y-1 pl-5 text-slate-300">
            <li>iPhone 用 USB 连接电脑并“信任”，在 Mac 上用 Xcode 运行 WebDriverAgent（见 README 第 1 步）</li>
            <li>
              运行 <code className="rounded bg-white/10 px-1">ios-doctor</code> 预检环境（可选）
            </li>
            <li>在电脑终端启动 Agent：</li>
          </ol>
          <CopyBox text={cmd} />
          <label className="block">
            <span className="mb-1 block text-xs text-slate-400">Agent 地址（仅限本机）</span>
            <input value={url} onChange={(e) => setUrl(e.target.value)} className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 outline-none focus:border-sky-400" />
          </label>
          <label className="block">
            <span className="mb-1 block text-xs text-slate-400">访问令牌（终端里打印的那一串）</span>
            <input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="粘贴令牌" className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 outline-none focus:border-sky-400" />
          </label>
          {error && <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2 text-rose-300">{error}</p>}
          <button type="button" disabled={busy} onClick={connect} className="w-full rounded-lg bg-sky-500 py-2.5 font-medium text-white transition hover:bg-sky-400 disabled:opacity-50">
            {busy ? "连接中…" : "连接真机"}
          </button>
        </>
      ) : (
        <>
          <div className="grid grid-cols-2 gap-2 text-xs">
            {[
              ["画面", streamState === "live" ? "● 实时" : streamState === "connecting" ? "连接中…" : streamState === "error" ? "中断，重连中" : "—", streamState === "live" ? "text-emerald-400" : "text-amber-300"],
              ["帧率 / 码率", `${stats.fps} fps · ${stats.kbps} kbps`, "text-white"],
              ["分辨率", stats.w ? `${stats.w}×${stats.h}` : "—", "text-white"],
              ["iOS", info?.osVersion ?? "未知", "text-white"],
              ["模式", info?.viewOnly ? "只读" : "可控制", info?.viewOnly ? "text-amber-300" : "text-emerald-400"],
              ["C 加速", info?.native ? "已启用" : "回退 Python", "text-white"],
            ].map(([k, v, c]) => (
              <div key={k} className="rounded-lg bg-white/5 p-2">
                <div className="text-slate-400">{k}</div>
                <div className={`mt-0.5 font-medium ${c}`}>{v}</div>
              </div>
            ))}
          </div>
          {!info?.wda && <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-amber-200">WDA 未就绪：{info?.wdaError}</p>}
          {streamState === "error" && streamMsg && <p className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-2 text-rose-300">{streamMsg}</p>}

          <details className="rounded-lg bg-white/5 p-3">
            <summary className="cursor-pointer text-slate-200">画质 / 延迟调节</summary>
            <div className="mt-3 space-y-3 text-xs text-slate-300">
              {[
                ["帧率", fps, setFps, 5, 60, "fps"],
                ["缩放", scale, setScale, 20, 100, "%"],
                ["JPEG 质量", quality, setQuality, 20, 100, ""],
              ].map(([label, val, set, min, max, unit]) => (
                <label key={label as string} className="block">
                  <div className="flex justify-between">
                    <span>{label as string}</span>
                    <span>
                      {val as number}
                      {unit as string}
                    </span>
                  </div>
                  <input type="range" min={min as number} max={max as number} value={val as number} onChange={(e) => (set as (n: number) => void)(Number(e.target.value))} className="w-full accent-sky-400" />
                </label>
              ))}
              <button type="button" onClick={applyQuality} disabled={info?.viewOnly} className="w-full rounded-lg bg-white/10 py-2 hover:bg-white/20 disabled:opacity-40">
                应用
              </button>
            </div>
          </details>

          <div className="flex gap-2">
            <button type="button" onClick={screenshot} className="flex-1 rounded-lg bg-white/10 py-2 hover:bg-white/20">
              📸 截图
            </button>
            <button type="button" onClick={disconnect} className="flex-1 rounded-lg bg-rose-500/20 py-2 text-rose-200 hover:bg-rose-500/30">
              断开
            </button>
          </div>
        </>
      )}
    </div>
  );
}
