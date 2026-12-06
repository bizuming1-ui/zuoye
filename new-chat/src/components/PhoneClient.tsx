"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { RTC_CONFIG, SignalClient, type SignalMessage, type SignalState } from "@/lib/signal";

type Phase = "init" | "ready" | "scanning" | "waiting" | "connected" | "ended" | "error";

interface Saved {
  phoneKey: string;
  code: string;
}

interface BatteryManager {
  level: number;
  charging: boolean;
}

const storageKey = (id: string) => `imirror:phone:${id}`;

export default function PhoneClient({ id }: { id: string }) {
  const [phase, setPhase] = useState<Phase>("init");
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const [request, setRequest] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [facing, setFacing] = useState<"environment" | "user">("environment");
  const [alertMsg, setAlertMsg] = useState("");
  const [camError, setCamError] = useState("");

  const tokenRef = useRef("");
  const sigRef = useRef<SignalClient | null>(null);
  const pcRef = useRef<RTCPeerConnection | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const iceQueue = useRef<RTCIceCandidateInit[]>([]);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const videoRef = useRef<HTMLVideoElement>(null);
  const sharingRef = useRef(false);
  const phaseRef = useRef<Phase>("init");

  useEffect(() => {
    phaseRef.current = phase;
  }, [phase]);
  useEffect(() => {
    sharingRef.current = sharing;
  }, [sharing]);

  const stopCamera = useCallback((notify: boolean) => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    pcRef.current?.close();
    pcRef.current = null;
    iceQueue.current = [];
    if (videoRef.current) videoRef.current.srcObject = null;
    setSharing(false);
    if (notify) void sigRef.current?.send("bye");
  }, []);

  const startCamera = useCallback(
    async (face: "environment" | "user") => {
      const sig = sigRef.current;
      if (!sig) return;
      setCamError("");
      if (!navigator.mediaDevices?.getUserMedia) {
        setCamError("此页面不是 HTTPS 安全环境，浏览器禁止使用摄像头。请通过 https 地址访问。");
        return;
      }
      stopCamera(false);
      try {
        const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: face }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play().catch(() => undefined);
        }
        const pc = new RTCPeerConnection(RTC_CONFIG);
        pcRef.current = pc;
        stream.getTracks().forEach((t) => pc.addTrack(t, stream));
        pc.onicecandidate = (e) => e.candidate && void sig.send("ice", e.candidate.toJSON());
        pc.onconnectionstatechange = () => {
          if (pc.connectionState === "failed") setCamError("与电脑的点对点连接失败：请确认手机和电脑在同一 Wi-Fi。");
        };
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await sig.send("offer", pc.localDescription?.toJSON());
        setSharing(true);
      } catch (e) {
        stopCamera(false);
        const name = e instanceof DOMException ? e.name : "";
        setCamError(name === "NotAllowedError" ? "你拒绝了摄像头权限。可在 设置 → Safari → 摄像头 中修改。" : `无法打开摄像头：${e instanceof Error ? e.message : String(e)}`);
      }
    },
    [stopCamera],
  );

  const handleMessage = useCallback(
    async (m: SignalMessage) => {
      if (m.type === "answer") {
        const pc = pcRef.current;
        if (!pc) return;
        await pc.setRemoteDescription(m.payload as RTCSessionDescriptionInit);
        for (const c of iceQueue.current.splice(0)) await pc.addIceCandidate(c).catch(() => undefined);
      } else if (m.type === "ice") {
        const pc = pcRef.current;
        const c = m.payload as RTCIceCandidateInit;
        if (pc?.remoteDescription) await pc.addIceCandidate(c).catch(() => undefined);
        else iceQueue.current.push(c);
      } else if (m.type === "command") {
        const action = (m.payload as { action?: string } | null)?.action;
        // 摄像头永远需要手机用户亲手点“允许”，电脑端无法静默开启
        if (action === "request-camera") setRequest(true);
        else if (action === "stop-camera") stopCamera(true);
        else if (action === "ping") {
          navigator.vibrate?.([200, 100, 200]);
          setAlertMsg("电脑正在确认这台手机 ✔");
          setTimeout(() => setAlertMsg(""), 4000);
        }
      } else if (m.type === "bye") {
        stopCamera(false);
      }
    },
    [stopCamera],
  );

  const finish = useCallback(
    (msg: string) => {
      sigRef.current?.stop();
      stopCamera(false);
      sessionStorage.removeItem(storageKey(id));
      setError(msg);
      setPhase("ended");
    },
    [id, stopCamera],
  );

  const startSignal = useCallback(
    (phoneKey: string) => {
      const sig = new SignalClient(
        id,
        "phone",
        phoneKey,
        {
          onState: (s: SignalState) => {
            if (s.status === "confirmed" && phaseRef.current !== "connected") setPhase("connected");
            if (s.status === "revoked") finish("电脑端已断开配对");
            if (s.status === "expired") finish("会话已过期");
          },
          onMessage: (m) => (chain.current = chain.current.then(() => handleMessage(m)).catch(() => undefined)),
          onFatal: (r) => finish(r),
        },
        1000,
      );
      sigRef.current = sig;
      sig.start();
    },
    [id, finish, handleMessage],
  );

  // 初始化：恢复已有会话，或读取二维码 # 片段里的令牌（随后立刻从地址栏清除）
  useEffect(() => {
    const raw = sessionStorage.getItem(storageKey(id));
    if (raw) {
      try {
        const saved = JSON.parse(raw) as Saved;
        setCode(saved.code);
        setPhase("waiting");
        startSignal(saved.phoneKey);
        return;
      } catch {
        sessionStorage.removeItem(storageKey(id));
      }
    }
    const token = tokenRef.current || window.location.hash.slice(1);
    if (token) {
      tokenRef.current = token;
      history.replaceState(null, "", window.location.pathname);
      setPhase("ready");
    } else {
      setError("二维码链接不完整，请回到电脑重新生成并扫描。");
      setPhase("error");
    }
    return () => sigRef.current?.stop();
  }, [id, startSignal]);

  const scan = async () => {
    setPhase("scanning");
    try {
      const res = await fetch(`/api/pair/${id}/scan`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          token: tokenRef.current,
          device: {
            userAgent: navigator.userAgent,
            platform: navigator.platform,
            language: navigator.language,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            touchPoints: navigator.maxTouchPoints,
            screen: { w: screen.width, h: screen.height, dpr: window.devicePixelRatio },
          },
        }),
      });
      const data = (await res.json()) as { ok: boolean; error?: string; phoneKey: string; code: string };
      if (!res.ok || !data.ok) {
        setError(data.error ?? "连接失败");
        setPhase("error");
        return;
      }
      tokenRef.current = "";
      sessionStorage.setItem(storageKey(id), JSON.stringify({ phoneKey: data.phoneKey, code: data.code } satisfies Saved));
      setCode(data.code);
      setPhase("waiting");
      startSignal(data.phoneKey);
    } catch {
      setError("网络错误，请检查手机与服务器的连接");
      setPhase("error");
    }
  };

  // 心跳 + 遥测（每 4 秒）
  useEffect(() => {
    if (phase !== "connected") return;
    const send = async () => {
      let battery: number | null = null;
      let charging: boolean | null = null;
      try {
        const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryManager>; connection?: { effectiveType?: string } };
        const b = await nav.getBattery?.();
        if (b) {
          battery = b.level;
          charging = b.charging;
        }
        await sigRef.current?.send("telemetry", {
          battery,
          charging,
          orientation: screen.orientation?.type ?? (window.innerWidth > window.innerHeight ? "landscape" : "portrait"),
          online: navigator.onLine,
          visible: document.visibilityState === "visible",
          network: nav.connection?.effectiveType ?? "",
          sharing: sharingRef.current,
          w: window.innerWidth,
          h: window.innerHeight,
        });
      } catch {
        /* ignore */
      }
    };
    void send();
    const t = setInterval(() => void send(), 4000);
    return () => clearInterval(t);
  }, [phase]);

  // 屏幕保持常亮，避免配对后锁屏断连（不支持的浏览器自动忽略）
  useEffect(() => {
    if (phase !== "connected" && phase !== "waiting") return;
    let lock: WakeLockSentinel | null = null;
    void navigator.wakeLock?.request("screen").then((l) => (lock = l)).catch(() => undefined);
    return () => void lock?.release().catch(() => undefined);
  }, [phase]);

  useEffect(
    () => () => {
      sigRef.current?.stop();
      streamRef.current?.getTracks().forEach((t) => t.stop());
      pcRef.current?.close();
    },
    [],
  );

  const disconnect = async () => {
    stopCamera(true);
    await sigRef.current?.revoke();
    finish("你已断开连接");
  };

  const card = "mx-auto w-full max-w-sm rounded-3xl border border-white/10 bg-white/[0.06] p-6 text-center backdrop-blur";
  const btn = "w-full rounded-2xl py-3.5 text-base font-semibold transition active:scale-[0.98]";

  return (
    <main className="flex min-h-screen flex-col items-center justify-center bg-slate-950 bg-[radial-gradient(ellipse_at_top,rgba(56,189,248,0.18),transparent_60%)] p-5 text-slate-100">
      <div className="mb-6 text-center">
        <div className="text-2xl font-semibold">
          iMirror <span className="text-sky-400">Studio</span>
        </div>
        <div className="text-xs text-slate-400">手机端 · 安全配对</div>
      </div>

      {(phase === "init" || phase === "scanning") && <div className={card}>{phase === "init" ? "加载中…" : "正在连接…"}</div>}

      {phase === "ready" && (
        <div className={card}>
          <div className="text-4xl">💻</div>
          <h1 className="mt-3 text-lg font-semibold">连接到你的电脑？</h1>
          <p className="mt-2 text-sm text-slate-300">连接后，电脑会看到这台手机的型号、系统版本和在线状态。摄像头只有在你点“允许”之后才会开启。</p>
          <button type="button" onClick={scan} className={`${btn} mt-6 bg-sky-500 text-white`}>
            确认连接
          </button>
          <p className="mt-3 text-xs text-slate-500">如果不是你本人在电脑上生成的二维码，请直接关闭此页面。</p>
        </div>
      )}

      {phase === "waiting" && (
        <div className={card}>
          <p className="text-sm text-slate-300">请在电脑上输入下面的校验码</p>
          <div className="my-4 font-mono text-5xl font-bold tracking-[0.25em] text-sky-300">{code}</div>
          <p className="text-xs text-slate-400">电脑上输入后即完成配对。如果电脑页面并没有在等待你，请点“取消”。</p>
          <button type="button" onClick={disconnect} className={`${btn} mt-5 bg-white/10 text-slate-200`}>
            取消
          </button>
        </div>
      )}

      {phase === "connected" && (
        <div className="mx-auto w-full max-w-sm space-y-4">
          <div className={card}>
            <div className="mx-auto mb-2 flex h-14 w-14 items-center justify-center rounded-full bg-emerald-500/20 text-3xl">✓</div>
            <h1 className="text-lg font-semibold text-emerald-300">已连接到电脑</h1>
            <p className="mt-1 text-xs text-slate-400">请保持此页面打开。关闭或锁屏会显示为离线。</p>
          </div>

          {alertMsg && <div className="rounded-2xl bg-sky-500/20 p-4 text-center text-sky-100">{alertMsg}</div>}

          {request && !sharing && (
            <div className="rounded-2xl border border-amber-400/40 bg-amber-500/10 p-4 text-center">
              <p className="font-medium text-amber-100">电脑请求查看你的摄像头</p>
              <p className="mt-1 text-xs text-amber-200/80">画面通过点对点加密直接发给电脑，不经过服务器存储。</p>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setRequest(false);
                    void startCamera(facing);
                  }}
                  className="rounded-xl bg-amber-400 py-3 font-semibold text-slate-900"
                >
                  允许
                </button>
                <button type="button" onClick={() => setRequest(false)} className="rounded-xl bg-white/10 py-3">
                  拒绝
                </button>
              </div>
            </div>
          )}

          <div className={`overflow-hidden rounded-2xl bg-black ${sharing ? "" : "hidden"}`}>
            <video ref={videoRef} playsInline muted autoPlay className="max-h-72 w-full object-cover" />
            <div className="flex gap-2 bg-rose-500/20 p-2">
              <span className="flex flex-1 items-center gap-2 px-2 text-sm text-rose-100">
                <span className="h-2 w-2 animate-pulse rounded-full bg-rose-400" /> 正在向电脑共享摄像头
              </span>
              <button
                type="button"
                onClick={() => {
                  const next = facing === "environment" ? "user" : "environment";
                  setFacing(next);
                  void startCamera(next);
                }}
                className="rounded-lg bg-white/10 px-3 py-1.5 text-sm"
              >
                翻转
              </button>
              <button type="button" onClick={() => stopCamera(true)} className="rounded-lg bg-rose-500 px-3 py-1.5 text-sm font-medium">
                停止
              </button>
            </div>
          </div>
          {camError && <p className="rounded-2xl bg-rose-500/10 p-3 text-sm text-rose-200">{camError}</p>}

          <button type="button" onClick={disconnect} className={`${btn} bg-white/10 text-slate-200`}>
            断开连接
          </button>
        </div>
      )}

      {(phase === "ended" || phase === "error") && (
        <div className={card}>
          <div className="text-4xl">{phase === "ended" ? "👋" : "⚠️"}</div>
          <h1 className="mt-3 text-lg font-semibold">{phase === "ended" ? "连接已结束" : "无法连接"}</h1>
          <p className="mt-2 text-sm text-slate-300">{error}</p>
          <p className="mt-4 text-xs text-slate-500">需要重新连接时，请在电脑上生成新的二维码。</p>
        </div>
      )}
    </main>
  );
}
