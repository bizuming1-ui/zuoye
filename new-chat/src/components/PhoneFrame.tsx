"use client";

import type { ReactNode } from "react";
import type { HwButton } from "@/lib/types";

interface Props {
  aspect: number; // 宽/高
  children: ReactNode;
  onButton: (name: HwButton) => void;
  onLock: () => void;
  disabled?: boolean;
}

/** iPhone 外观：侧边的音量键/电源键、底部 Home 横条都是可点击的真实按键 */
export default function PhoneFrame({ aspect, children, onButton, onLock, disabled }: Props) {
  const side =
    "absolute w-[5px] rounded-sm bg-slate-600 transition hover:bg-sky-400 active:scale-x-75 disabled:cursor-not-allowed disabled:opacity-50";
  return (
    <div className="relative">
      <button type="button" disabled={disabled} title="静音 / 响铃（暂未映射）" className={`${side} -left-[5px] top-[88px] h-7 cursor-not-allowed opacity-60`} tabIndex={-1} />
      <button type="button" disabled={disabled} title="音量 +" aria-label="音量加" onClick={() => onButton("volumeUp")} className={`${side} -left-[5px] top-[140px] h-12`} />
      <button type="button" disabled={disabled} title="音量 −" aria-label="音量减" onClick={() => onButton("volumeDown")} className={`${side} -left-[5px] top-[200px] h-12`} />
      <button type="button" disabled={disabled} title="锁屏 / 电源" aria-label="电源键" onClick={onLock} className={`${side} -right-[5px] top-[150px] h-20`} />

      <div className="rounded-[3.2rem] bg-gradient-to-b from-slate-500 via-slate-700 to-slate-800 p-[3px] shadow-[0_30px_80px_-10px_rgba(0,0,0,0.8)]">
        <div className="rounded-[3.1rem] bg-black p-[11px]">
          <div
            className="relative overflow-hidden rounded-[2.4rem] bg-black"
            style={{ height: "min(74vh, 760px)", aspectRatio: String(aspect) }}
          >
            {children}
            <div className="pointer-events-none absolute left-1/2 top-[1.6%] z-30 h-[3.2%] w-[27%] -translate-x-1/2 rounded-full bg-black" />
            <button
              type="button"
              disabled={disabled}
              title="Home（回到主屏幕）"
              aria-label="Home"
              onClick={() => onButton("home")}
              className="absolute bottom-[0.8%] left-1/2 z-30 h-[2.4%] w-[36%] -translate-x-1/2 rounded-full opacity-0 transition hover:bg-white/60 hover:opacity-100 disabled:hidden"
            />
          </div>
        </div>
      </div>
    </div>
  );
}
