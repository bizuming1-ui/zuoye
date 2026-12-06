"use client";

import { useEffect, useRef, useState } from "react";
import type { Driver } from "@/lib/types";

interface Props {
  driver: Driver | null;
  disabled?: boolean;
  onLog: (level: "info" | "ok" | "warn" | "error", msg: string) => void;
}

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const TAP_SLOP_PX = 8;
const HOLD_MS = 500;
const f = (v: number) => v.toFixed(3);

/**
 * 把鼠标事件翻译为触摸手势（坐标全部归一化为 0~1，与屏幕分辨率无关）：
 *   单击 → 点按      按住 ≥0.5s → 长按      拖拽 → 滑动
 *   滚轮 → 上下/左右滚动      键盘(聚焦后) → 输入文字
 */
export default function GestureLayer({ driver, disabled, onLog }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const driverRef = useRef(driver);
  const logRef = useRef(onLog);
  const down = useRef<{ x: number; y: number; px: number; py: number; t: number; moved: boolean } | null>(null);
  const lastWheel = useRef(0);
  const keyBuf = useRef("");
  const keyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rid = useRef(0);
  const [cursor, setCursor] = useState<{ x: number; y: number; down: boolean } | null>(null);
  const [ripples, setRipples] = useState<{ id: number; x: number; y: number }[]>([]);

  useEffect(() => {
    driverRef.current = driver;
    logRef.current = onLog;
  }, [driver, onLog]);

  const run = (label: string, fn: () => Promise<void> | void) => {
    Promise.resolve()
      .then(fn)
      .then(() => logRef.current("ok", label))
      .catch((e: unknown) => logRef.current("error", `${label} 失败：${e instanceof Error ? e.message : String(e)}`));
  };

  const norm = (clientX: number, clientY: number) => {
    const r = ref.current!.getBoundingClientRect();
    return { x: clamp01((clientX - r.left) / r.width), y: clamp01((clientY - r.top) / r.height), w: r.width, h: r.height };
  };

  // 滚轮需要 passive:false 才能阻止页面本身滚动
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      const d = driverRef.current;
      if (!d || disabled) return;
      e.preventDefault();
      const now = Date.now();
      if (now - lastWheel.current < 380) return;
      lastWheel.current = now;
      const r = el.getBoundingClientRect();
      const x = clamp01((e.clientX - r.left) / r.width);
      const y = clamp01((e.clientY - r.top) / r.height);
      const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
      const dir = Math.sign(horizontal ? e.deltaX : e.deltaY) || 1;
      const tx = horizontal ? clamp01(x - dir * 0.3) : x;
      const ty = horizontal ? y : clamp01(y - dir * 0.3);
      run(`滚动 ${horizontal ? (dir > 0 ? "→" : "←") : dir > 0 ? "↓" : "↑"}`, () => d.swipe(x, y, tx, ty, 0.3));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [disabled]);

  useEffect(
    () => () => {
      if (keyTimer.current) clearTimeout(keyTimer.current);
    },
    [],
  );

  const onPointerDown = (e: React.PointerEvent) => {
    if (disabled || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    ref.current?.focus({ preventScroll: true });
    const p = norm(e.clientX, e.clientY);
    down.current = { x: p.x, y: p.y, px: e.clientX, py: e.clientY, t: performance.now(), moved: false };
    setCursor({ x: p.x, y: p.y, down: true });
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const p = norm(e.clientX, e.clientY);
    setCursor({ x: p.x, y: p.y, down: !!down.current });
    const d = down.current;
    if (d && !d.moved && Math.hypot(e.clientX - d.px, e.clientY - d.py) > TAP_SLOP_PX) d.moved = true;
  };

  const finish = (e: React.PointerEvent, cancelled: boolean) => {
    const d = down.current;
    down.current = null;
    setCursor((c) => (c ? { ...c, down: false } : c));
    const drv = driverRef.current;
    if (!d || cancelled || !drv) return;
    const p = norm(e.clientX, e.clientY);
    const elapsed = performance.now() - d.t;
    if (!d.moved) {
      const id = ++rid.current;
      setRipples((r) => [...r.slice(-4), { id, x: d.x, y: d.y }]);
      setTimeout(() => setRipples((r) => r.filter((v) => v.id !== id)), 650);
      if (elapsed >= HOLD_MS) {
        const secs = Math.min(5, Math.max(0.5, elapsed / 1000));
        run(`长按 (${f(d.x)}, ${f(d.y)}) ${secs.toFixed(1)}s`, () => drv.hold(d.x, d.y, secs));
      } else {
        run(`点按 (${f(d.x)}, ${f(d.y)})`, () => drv.tap(d.x, d.y));
      }
    } else {
      const secs = Math.min(1.5, Math.max(0.08, elapsed / 1000));
      run(`滑动 (${f(d.x)}, ${f(d.y)}) → (${f(p.x)}, ${f(p.y)})`, () => drv.swipe(d.x, d.y, p.x, p.y, secs));
    }
  };

  const flushKeys = () => {
    const text = keyBuf.current;
    keyBuf.current = "";
    keyTimer.current = null;
    const drv = driverRef.current;
    if (!text || !drv) return;
    run(`输入 ${JSON.stringify(text)}`, () => drv.keys(text));
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!driverRef.current || disabled || e.ctrlKey || e.metaKey || e.altKey) return;
    let ch = "";
    if (e.key.length === 1) ch = e.key;
    else if (e.key === "Backspace") ch = "\b";
    else if (e.key === "Enter") ch = "\n";
    if (!ch) return;
    e.preventDefault();
    keyBuf.current += ch;
    if (keyTimer.current) clearTimeout(keyTimer.current);
    keyTimer.current = setTimeout(flushKeys, 90);
  };

  return (
    <div
      ref={ref}
      tabIndex={0}
      role="application"
      aria-label="手机屏幕操作区：鼠标点击、拖拽、滚轮，聚焦后可键盘输入"
      className={`absolute inset-0 z-20 touch-none select-none outline-none ${disabled ? "cursor-not-allowed" : "cursor-pointer"}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={(e) => finish(e, false)}
      onPointerCancel={(e) => finish(e, true)}
      onPointerLeave={() => !down.current && setCursor(null)}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={onKeyDown}
    >
      {cursor && !disabled && (
        <div
          className="pointer-events-none absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/70 bg-white/25 shadow-[0_0_0_1px_rgba(0,0,0,0.25)] transition-[width,height] duration-100"
          style={{
            left: `${cursor.x * 100}%`,
            top: `${cursor.y * 100}%`,
            width: cursor.down ? 34 : 22,
            height: cursor.down ? 34 : 22,
          }}
        />
      )}
      {ripples.map((r) => (
        <span
          key={r.id}
          className="imirror-ripple pointer-events-none absolute h-12 w-12 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-sky-300"
          style={{ left: `${r.x * 100}%`, top: `${r.y * 100}%` }}
        />
      ))}
    </div>
  );
}
