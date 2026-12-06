"use client";

import { useEffect, useRef } from "react";
import type { AgentClient } from "@/lib/agentClient";

export type StreamState = "idle" | "connecting" | "live" | "error";

interface Props {
  client: AgentClient | null;
  onState: (s: StreamState, message?: string) => void;
  onStats: (s: { fps: number; kbps: number; w: number; h: number }) => void;
  onAspect: (aspect: number) => void;
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(t);
      resolve();
    });
  });

/** 把 Agent 的 JPEG 帧流画到 <canvas>：解码跟不上时只保留最新一帧（低延迟，不堆积） */
export default function MirrorView({ client, onState, onStats, onAspect }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const cbs = useRef({ onState, onStats, onAspect });

  useEffect(() => {
    cbs.current = { onState, onStats, onAspect };
  }, [onState, onStats, onAspect]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!client || !canvas) return;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    const ac = new AbortController();
    let frames = 0;
    let bytes = 0;
    let lastAspect = 0;
    let decoding = false;
    let pending: Uint8Array | null = null;

    const draw = async (jpeg: Uint8Array) => {
      if (decoding) {
        pending = jpeg;
        return;
      }
      decoding = true;
      try {
        const bmp = await createImageBitmap(new Blob([jpeg as unknown as BlobPart], { type: "image/jpeg" }));
        if (canvas.width !== bmp.width || canvas.height !== bmp.height) {
          canvas.width = bmp.width;
          canvas.height = bmp.height;
        }
        ctx.drawImage(bmp, 0, 0);
        const a = bmp.width / bmp.height;
        if (Math.abs(a - lastAspect) > 0.001) {
          lastAspect = a;
          cbs.current.onAspect(a);
        }
        bmp.close();
        frames++;
      } catch {
        /* 损坏帧直接丢弃 */
      } finally {
        decoding = false;
        if (pending) {
          const p = pending;
          pending = null;
          void draw(p);
        }
      }
    };

    const statTimer = setInterval(() => {
      cbs.current.onStats({ fps: frames, kbps: Math.round((bytes * 8) / 1000), w: canvas.width, h: canvas.height });
      frames = 0;
      bytes = 0;
    }, 1000);

    void (async () => {
      let attempt = 0;
      while (!ac.signal.aborted) {
        cbs.current.onState("connecting");
        try {
          await client.stream(
            (jpeg) => {
              bytes += jpeg.length;
              void draw(jpeg);
            },
            ac.signal,
            () => {
              attempt = 0;
              cbs.current.onState("live");
            },
          );
        } catch (e) {
          if (ac.signal.aborted) break;
          cbs.current.onState("error", e instanceof Error ? e.message : "画面流中断");
        }
        attempt++;
        await sleep(Math.min(1000 * attempt, 5000), ac.signal);
      }
    })();

    return () => {
      ac.abort();
      clearInterval(statTimer);
      cbs.current.onState("idle");
    };
  }, [client]);

  return <canvas ref={canvasRef} width={390} height={844} className="absolute inset-0 h-full w-full bg-black" />;
}
