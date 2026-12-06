"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { RTC_CONFIG, SignalClient, type SignalMessage, type SignalState } from "@/lib/signal";
import { describeDevice, type PairedDevice, type Telemetry } from "@/lib/types";

interface Props {
  defaultOrigin: string;
  onDevice: (d: PairedDevice | null) => void;
  onLog: (level: "info" | "ok" | "warn" | "error", msg: string) => void;
}

type Phase = "idle" | "creating" | "pending" | "scanned" | "confirmed" | "ended";

interface Session {
  id: string;
  ownerKey: string;
  token: string;
  expiresAt: number;
}

export default function PairPanel({ defaultOrigin, onDevice, onLog }: Props) {
  const [phoneOrigin, setPhoneOrigin] = useState(defaultOrigin);
  const [phase, setPhase] = useState<Phase>("idle");
  const [qr, setQr] = useState("");
  const [pairUrl, setPairUrl] = useState("");
  const [left, setLeft] = useState(0);
  const [code, setCode] = useState("");
  const [codeErr, setCodeErr] = useState("");
  const [endedMsg, setEndedMsg] = useState("");
  const [state, setState] = useState<SignalState | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [hasVideo, setHasVideo] = useState(false);
  const [rtcState, setRtcState] = useState("");

  const sessionRef = useRef<Session | null>(null);
  const sigRef = useRef<SignalClient | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const iceQueue = useRef<RTCIceCandidateInit[]>([]);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const videoRef = useRef<HTMLVideoElement>(null);
  const phaseRef = useRef<Phase>("idle");
  const cbs = useRef({ onDevice, onLog });

  useEffect(() => {
    cbs.current = { onDevice, onLog };
  }, [onDevice, onLog]);
  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    setPhoneOrigin(defaultOrigin);
  }, [defaultOrigin]);

  const closePc = useCallback(() => {
    pcRef.current?.close();
    pcRef.current = null;
    iceQueue.current = [];
    if (videoRef.current) videoRef.current.srcObject = null;
    setHasVideo(false);
    setRtcState("");
  }, []);

  const handleMessage = useCallback(
    async (m: SignalMessage) => {
      const sig = sigRef.current;
      if (!sig) return;
      if (m.type === "offer") {
        closePc();
        const pc = new RTCPeerConnection(RTC_CONFIG);
        pcRef.current = pc;
        pc.onicecandidate = (e) => e.candidate && void sig.send("ice", e.candidate.toJSON());
        pc.ontrack = (e) => {
          if (videoRef.current) {
            videoRef.current.srcObject = e.streams[0] ?? new MediaStream([e.track]);
            void videoRef.current.play().catch(() => undefined);
          }
          setHasVideo(true);
        };
        pc.onconnectionstatechange = () => {
          setRtcState(pc.connectionState);
          if (pc.connectionState === "failed") cbs.current.onLog("error", "WebRTC 连接失败：两端可能不在同一局域网（本版本未内置 TURN 中继）");
          if (pc.connectionState === "connected") cbs.current.onLog("ok", "已接收手机摄像头画面（点对点加密 DTLS-SRTP）");
        };
        await pc.setRemoteDescription(m.payload as RTCSessionDescriptionInit);
        for (const c of iceQueue.current.splice(0)) await pc.addIceCandidate(c).catch(() => undefined);
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        await sig.send("answer", pc.localDescription?.toJSON());
      } else if (m.type === "ice") {
        const pc = pcRef.current;
        const c = m.payload as RTCIceCandidateInit;
        if (pc?.remoteDescription) await pc.addIceCandidate(c).catch(() => undefined);
        else iceQueue.current.push(c);
      } else if (m.type === "bye") {
        closePc();
        cbs.current.onLog("info", "手机已停止共享摄像头");
      }
    },
    [closePc],
  );

  const end = useCallback(
    (msg: string) => {
      sigRef.current?.stop();
      closePc();
      setPhase("ended");
      setEndedMsg(msg);
      cbs.current.onDevice(null);
    },
    [closePc],
  );

  const onState = useCallback(
    (s: SignalState) => {
      setState(s);
      const p = phaseRef.current;
      if (s.status === "scanned" && p === "pending") {
        setPhase("scanned");
        cbs.current.onLog("info", "手机已扫码，请核对手机上显示的 6 位校验码");
      } else if (s.status === "confirmed" && p !== "confirmed") {
        setPhase("confirmed");
        if (s.device) cbs.current.onDevice(s.device);
      } else if (s.status === "expired" && p !== "ended") {
        end("二维码已过期或会话已超时");
      } else if (s.status === "revoked" && p !== "ended") {
        end("配对已被断开");
      }
    },
    [end],
  );

  useEffect(
    () => () => {
      sigRef.current?.stop();
      pcRef.current?.close();
    },
    [],
  );

  const create = async () => {
    sigRef.current?.stop();
    closePc();
    setCode("");
    setCodeErr("");
    setEndedMsg("");
    setState(null);
    setPhase("creating");
    try {
      const res = await fetch("/api/pair", { method: "POST" });
      const data = (await res.json()) as { ok: boolean; id: string; token: string; ownerKey: string; expiresAt: string; error?: string };
      if (!res.ok || !data.ok) throw new Error(data.error ?? "创建失败");
      const session: Session = { id: data.id, ownerKey: data.ownerKey, token: data.token, expiresAt: new Date(data.expiresAt).getTime() };
      sessionRef.current = session;
      // 令牌放在 URL 的 # 片段里：不会发送给服务器，也不会进入访问日志/Referer
      const url = `${phoneOrigin.replace(/\/$/, "")}/m/${session.id}#${session.token}`;
      setPairUrl(url);
      setQr(await QRCode.toDataURL(url, { margin: 1, width: 280, errorCorrectionLevel: "M", color: { dark: "#0f172a", light: "#ffffff" } }));
      const sig = new SignalClient(
        session.id,
        "owner",
        session.ownerKey,
        { onState, onMessage: (m) => (chain.current = chain.current.then(() => handleMessage(m)).catch(() => undefined)), onFatal: (r) => end(r) },
        800,
      );
      sigRef.current = sig;
      sig.start();
      setPhase("pending");
      cbs.current.onLog("info", "已生成配对二维码（5 分钟内有效，只能扫描一次）");
    } catch (e) {
      setPhase("idle");
      cbs.current.onLog("error", e instanceof Error ? e.message : "创建配对失败");
    }
  };

  const confirm = async () => {
    const s = sessionRef.current;
    if (!s) return;
    setCodeErr("");
    const res = await fetch(`/api/pair/${s.id}/confirm`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-owner-key": s.ownerKey },
      body: JSON.stringify({ code }),
    });
    const data = (await res.json()) as { ok: boolean; error?: string; remaining?: number };
    if (data.ok) {
      cbs.current.onLog("ok", "配对成功，已验证为同一台手机");
      return;
    }
    setCode("");
    setCodeErr(`${data.error ?? "确认失败"}${data.remaining !== undefined ? `（还可尝试 ${data.remaining} 次）` : ""}`);
    if (res.status === 403 && data.remaining === undefined) end(data.error ?? "会话已作废");
  };

  const revoke = async () => {
    await sigRef.current?.revoke();
    end("已断开配对");
    cbs.current.onLog("info", "已断开配对并清除服务器端会话");
  };

  const sendCmd = (action: string) => void sigRef.current?.send("command", { action });

  const secs = Math.max(0, Math.round(((sessionRef.current?.expiresAt ?? 0) - now) / 1000));
  useEffect(() => {
    setLeft(secs);
  }, [secs]);

  const tel: Telemetry | null | undefined = state?.telemetry;
  const online = state?.lastSeenAt ? now - new Date(state.lastSeenAt).getTime() < 10000 : false;
  const dev = state?.device;
  const isLocal = /^(https?:\/\/)?(localhost|127\.|\[::1\])/.test(phoneOrigin);
  const isHttp = phoneOrigin.startsWith("http:");

  return (
    <div className="space-y-4 text-sm">
      {(phase === "idle" || phase === "ended" || phase === "creating") && (
        <>
          <p className="text-slate-300">用手机相机扫描二维码，把真实 iPhone 安全地连接到这个控制台：设备身份核验、在线状态、摄像头实时画面（需手机端点按允许）。</p>
          <label className="block">
            <span className="mb-1 block text-xs text-slate-400">手机能访问到的本站地址</span>
            <input value={phoneOrigin} onChange={(e) => setPhoneOrigin(e.target.value)} className="w-full rounded-lg border border-white/10 bg-black/30 px-3 py-2 outline-none focus:border-sky-400" />
          </label>
          {isLocal && <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-amber-200">当前是 localhost，手机无法访问。请改成电脑的局域网地址（如 http://192.168.1.5:3000）或部署后的 https 域名。</p>}
          {isHttp && !isLocal && <p className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-2 text-amber-200">iOS Safari 只在 HTTPS 下允许调用摄像头；http 地址仅能完成配对与状态查看。</p>}
          {phase === "ended" && endedMsg && <p className="rounded-lg bg-white/5 p-2 text-slate-300">{endedMsg}</p>}
          <button type="button" disabled={phase === "creating"} onClick={create} className="w-full rounded-lg bg-emerald-500 py-2.5 font-medium text-white hover:bg-emerald-400 disabled:opacity-50">
            {phase === "creating" ? "生成中…" : phase === "ended" ? "重新生成二维码" : "生成配对二维码"}
          </button>
        </>
      )}

      {phase === "pending" && (
        <div className="space-y-3 text-center">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          {qr && <img src={qr} alt="配对二维码" className="mx-auto h-56 w-56 rounded-xl bg-white p-2" />}
          <p className="text-slate-300">
            用 iPhone 相机扫码 · 剩余 <b className={left < 60 ? "text-amber-300" : "text-white"}>{Math.floor(left / 60)}:{String(left % 60).padStart(2, "0")}</b>
          </p>
          <details className="text-left text-xs text-slate-400">
            <summary className="cursor-pointer">无法扫码？复制链接</summary>
            <p className="mt-2 break-all rounded bg-black/40 p-2 text-slate-300">{pairUrl}</p>
          </details>
          <button type="button" onClick={revoke} className="text-xs text-slate-400 underline hover:text-white">
            取消
          </button>
        </div>
      )}

      {phase === "scanned" && (
        <div className="space-y-3">
          <div className="rounded-xl border border-sky-400/30 bg-sky-500/10 p-3">
            <b className="text-sky-200">已有设备扫码：{dev ? describeDevice(dev.userAgent) : "未知设备"}</b>
            <p className="mt-1 text-xs text-slate-300">请输入<b>手机屏幕上显示的 6 位校验码</b>。如果手机上没有看到验证码，说明扫码的不是你的手机——请点“取消”。</p>
          </div>
          <input
            inputMode="numeric"
            maxLength={6}
            value={code}
            autoFocus
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            placeholder="000000"
            className="w-full rounded-lg border border-white/10 bg-black/40 px-3 py-3 text-center font-mono text-2xl tracking-[0.5em] outline-none focus:border-sky-400"
          />
          {codeErr && <p className="text-rose-300">{codeErr}</p>}
          <div className="flex gap-2">
            <button type="button" disabled={code.length !== 6} onClick={confirm} className="flex-1 rounded-lg bg-sky-500 py-2.5 font-medium text-white hover:bg-sky-400 disabled:opacity-40">
              确认配对
            </button>
            <button type="button" onClick={revoke} className="rounded-lg bg-white/10 px-4 hover:bg-white/20">
              取消
            </button>
          </div>
        </div>
      )}

      {phase === "confirmed" && (
        <div className="space-y-3">
          <div className="rounded-xl border border-emerald-400/30 bg-emerald-500/10 p-3">
            <div className="flex items-center justify-between">
              <b className="text-emerald-200">{dev ? describeDevice(dev.userAgent) : "已配对设备"}</b>
              <span className={`rounded-full px-2 py-0.5 text-xs ${online ? "bg-emerald-500/30 text-emerald-200" : "bg-slate-500/30 text-slate-300"}`}>{online ? "● 在线" : "离线"}</span>
            </div>
            <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-slate-300">
              <dt>屏幕</dt>
              <dd>{dev ? `${dev.screen.w}×${dev.screen.h} @${dev.screen.dpr}x` : "—"}</dd>
              <dt>电量</dt>
              <dd>{tel?.battery != null ? `${Math.round(tel.battery * 100)}%${tel.charging ? " ⚡" : ""}` : "Safari 不提供"}</dd>
              <dt>方向</dt>
              <dd>{tel?.orientation || "—"}</dd>
              <dt>网络</dt>
              <dd>{tel?.network || "—"}</dd>
              <dt>语言/时区</dt>
              <dd className="truncate">{dev ? `${dev.language} · ${dev.timezone}` : "—"}</dd>
            </dl>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <button type="button" onClick={() => sendCmd("request-camera")} className="rounded-lg bg-white/10 py-2 hover:bg-white/20">
              📷 请求摄像头
            </button>
            <button type="button" onClick={() => sendCmd("ping")} className="rounded-lg bg-white/10 py-2 hover:bg-white/20">
              🔔 让手机提醒我
            </button>
          </div>

          <div className={`overflow-hidden rounded-xl bg-black ${hasVideo ? "" : "hidden"}`}>
            <video ref={videoRef} playsInline muted autoPlay className="max-h-72 w-full object-contain" />
            <div className="flex items-center justify-between bg-white/5 px-3 py-1.5 text-xs text-slate-300">
              <span>WebRTC · {rtcState || "…"}</span>
              <button type="button" onClick={() => sendCmd("stop-camera")} className="text-rose-300 hover:text-rose-200">
                停止
              </button>
            </div>
          </div>

          <button type="button" onClick={revoke} className="w-full rounded-lg bg-rose-500/20 py-2 text-rose-200 hover:bg-rose-500/30">
            断开配对
          </button>
        </div>
      )}
    </div>
  );
}
