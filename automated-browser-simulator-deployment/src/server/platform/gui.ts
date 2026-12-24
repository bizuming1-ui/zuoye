import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { powershellExe, runProcess } from "./shell";

/* -------------------------------------------------------------------------- */
/*  Public types                                                              */
/* -------------------------------------------------------------------------- */

export interface Shot {
  b64: string;
  mime: string;
  /** size of the image the model sees (coordinates the model gives are in this space) */
  width: number;
  height: number;
  /** real screen size in pixels the OS input APIs use */
  realWidth: number;
  realHeight: number;
  active?: string;
  cursor?: { x: number; y: number };
}

export interface GuiAction {
  type: string;
  x?: number;
  y?: number;
  to_x?: number;
  to_y?: number;
  text?: string;
  keys?: string;
  dx?: number;
  dy?: number;
  ms?: number;
}

const P = process.platform;

export function guiAvailable(): { ok: boolean; reason?: string } {
  if (P === "win32" || P === "darwin") return { ok: true };
  if (process.env.DISPLAY || process.env.WAYLAND_DISPLAY) return { ok: true };
  return { ok: false, reason: "No graphical display detected (headless environment)." };
}

/* -------------------------------------------------------------------------- */
/*  Windows: persistent PowerShell bridge                                     */
/* -------------------------------------------------------------------------- */

type Pending = { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout };

class WinBridge {
  private proc: ChildProcessWithoutNullStreams | null = null;
  private ready: Promise<void> | null = null;
  private pending = new Map<number, Pending>();
  private buf = "";
  private seq = 0;
  private errTail = "";

  private start(): Promise<void> {
    if (this.ready) return this.ready;
    this.ready = new Promise<void>((resolve, reject) => {
      const script = path.join(process.cwd(), "scripts", "win-bridge.ps1");
      if (!fs.existsSync(script)) return reject(new Error(`Bridge script not found: ${script}`));
      const proc = spawn(
        /*turbopackIgnore: true*/ powershellExe(),
        ["-NoProfile", "-NoLogo", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script],
        { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] },
      );
      this.proc = proc;
      // Kill a hung process: its "exit" handler resets the state so the next call starts afresh.
      const bootTimer = setTimeout(() => {
        reject(new Error("Windows bridge did not start in time. " + this.errTail));
        proc.kill();
      }, 30000);
      // A write to a dead bridge must not crash the server with an unhandled EPIPE.
      proc.stdin.on("error", () => {});

      proc.stdout.on("data", (d: Buffer) => {
        this.buf += d.toString("utf8");
        let nl: number;
        while ((nl = this.buf.indexOf("\n")) >= 0) {
          const line = this.buf.slice(0, nl).trim();
          this.buf = this.buf.slice(nl + 1);
          if (!line) continue;
          let msg: any;
          try {
            msg = JSON.parse(line);
          } catch {
            continue;
          }
          if (msg.ready) {
            clearTimeout(bootTimer);
            resolve();
            continue;
          }
          const p = this.pending.get(msg.id);
          if (p) {
            this.pending.delete(msg.id);
            clearTimeout(p.timer);
            msg.ok === false ? p.reject(new Error(msg.error || "Bridge error")) : p.resolve(msg);
          }
        }
      });
      proc.stderr.on("data", (d: Buffer) => {
        this.errTail = (this.errTail + d.toString("utf8")).slice(-1500);
      });
      const die = (why: string) => {
        clearTimeout(bootTimer);
        this.proc = null;
        this.ready = null;
        for (const [id, p] of this.pending) {
          clearTimeout(p.timer);
          p.reject(new Error(why));
          this.pending.delete(id);
        }
        reject(new Error(why));
      };
      proc.on("error", (e) => die(`Cannot start PowerShell: ${e.message}`));
      proc.on("exit", (code) => die(`Windows bridge exited (${code}). ${this.errTail}`));
    });
    return this.ready;
  }

  async call(cmd: string, args: Record<string, unknown> = {}, timeoutMs = 30000): Promise<any> {
    await this.start();
    const id = ++this.seq;
    const json = JSON.stringify({ id, cmd, ...args }).replace(
      /[\u0080-\uffff]/g,
      (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
    );
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Bridge command '${cmd}' timed out`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.proc!.stdin.write(json + "\n");
    });
  }

  dispose() {
    this.proc?.kill();
  }
}

const g = globalThis as typeof globalThis & { __skydiveWin?: WinBridge };
function bridge(): WinBridge {
  if (!g.__skydiveWin) g.__skydiveWin = new WinBridge();
  return g.__skydiveWin;
}

/** Warm up the bridge in the background so the first screenshot is instant. */
export function warmUpGui() {
  if (P === "win32") bridge().call("ping").catch(() => {});
}

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                   */
/* -------------------------------------------------------------------------- */

function pngSize(buf: Buffer): { w: number; h: number } {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  return { w: 0, h: 0 };
}

function parseKeys(spec: string): string[] {
  const s = spec.trim();
  if (s === "+") return ["+"];
  const parts = s.split("+").map((x) => x.trim()).filter(Boolean);
  if (s.endsWith("++")) parts.push("+");
  return parts;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/* -------------------------------------------------------------------------- */
/*  Screenshot                                                                */
/* -------------------------------------------------------------------------- */

export async function takeShot(): Promise<Shot> {
  const avail = guiAvailable();
  if (!avail.ok) throw new Error(avail.reason);

  if (P === "win32") {
    const r = await bridge().call("shot", { maxEdge: 1400, quality: 78 }, 30000);
    return {
      b64: r.b64,
      mime: r.mime,
      width: r.w,
      height: r.h,
      realWidth: r.realW,
      realHeight: r.realH,
      active: r.active,
      cursor: { x: r.cx, y: r.cy },
    };
  }

  const file = path.join(os.tmpdir(), `skydive-${Date.now()}.png`);
  try {
    if (P === "darwin") {
      const cap = await runProcess("screencapture", ["-x", "-t", "png", file]);
      if (cap.code !== 0 || !fs.existsSync(file)) throw new Error("screencapture failed (grant Screen Recording permission to your terminal).");
      const b = await runProcess("osascript", ["-e", 'tell application "Finder" to get bounds of window of desktop']);
      const nums = b.stdout.toString().split(",").map((x) => parseInt(x.trim(), 10));
      const logicalW = nums[2] || 0;
      const logicalH = nums[3] || 0;
      if (logicalW > 0) await runProcess("sips", ["--resampleWidth", String(Math.min(logicalW, 1400)), file]);
      const buf = await fs.promises.readFile(file);
      const size = pngSize(buf);
      return {
        b64: buf.toString("base64"),
        mime: "image/png",
        width: size.w,
        height: size.h,
        realWidth: logicalW || size.w,
        realHeight: logicalH || size.h,
      };
    }
    // Linux (X11 / Wayland)
    const tools: [string, string[]][] = [
      ["import", ["-window", "root", file]],
      ["scrot", ["-o", file]],
      ["gnome-screenshot", ["-f", file]],
      ["grim", [file]],
    ];
    let ok = false;
    for (const [cmd, args] of tools) {
      const r = await runProcess(cmd, args, 20000);
      if (r.code === 0 && fs.existsSync(file)) {
        ok = true;
        break;
      }
    }
    if (!ok) throw new Error("No screenshot tool found. Install ImageMagick (import), scrot or grim.");
    const geo = await runProcess("xdotool", ["getdisplaygeometry"]);
    const [rw, rh] = geo.stdout.toString().trim().split(/\s+/).map(Number);
    await runProcess("convert", [file, "-resize", "1400x1400>", file]);
    const buf = await fs.promises.readFile(file);
    const size = pngSize(buf);
    return {
      b64: buf.toString("base64"),
      mime: "image/png",
      width: size.w,
      height: size.h,
      realWidth: rw || size.w,
      realHeight: rh || size.h,
    };
  } finally {
    fs.rm(file, { force: true }, () => {});
  }
}

/* -------------------------------------------------------------------------- */
/*  Input actions (coordinates arrive in screenshot space)                    */
/* -------------------------------------------------------------------------- */

const MAC_KEYS: Record<string, string> = {
  enter: "return", return: "return", esc: "esc", escape: "esc", tab: "tab", space: "space",
  backspace: "delete", delete: "fwd-delete", del: "fwd-delete", home: "home", end: "end",
  pageup: "page-up", pgup: "page-up", pagedown: "page-down", pgdn: "page-down",
  up: "arrow-up", down: "arrow-down", left: "arrow-left", right: "arrow-right",
};
const MAC_MODS: Record<string, string> = {
  ctrl: "ctrl", control: "ctrl", shift: "shift", alt: "alt", option: "alt",
  cmd: "cmd", command: "cmd", win: "cmd", super: "cmd", meta: "cmd",
};
const XDO_KEYS: Record<string, string> = {
  enter: "Return", return: "Return", esc: "Escape", escape: "Escape", tab: "Tab", space: "space",
  backspace: "BackSpace", delete: "Delete", del: "Delete", home: "Home", end: "End",
  pageup: "Prior", pgup: "Prior", pagedown: "Next", pgdn: "Next",
  up: "Up", down: "Down", left: "Left", right: "Right", insert: "Insert",
  ctrl: "ctrl", control: "ctrl", shift: "shift", alt: "alt", option: "alt",
  win: "super", super: "super", meta: "super", cmd: "super", command: "super",
};

async function need(cmd: string, args: string[], hint: string) {
  const r = await runProcess(cmd, args, 15000);
  if (r.code === -1) throw new Error(`'${cmd}' is not installed. ${hint}`);
  if (r.code !== 0) throw new Error(`${cmd} failed: ${r.stderr.trim().slice(0, 200)}`);
}

async function macKey(keys: string[]) {
  const mods = keys.filter((k) => MAC_MODS[k.toLowerCase()]).map((k) => MAC_MODS[k.toLowerCase()]);
  const main = keys.filter((k) => !MAC_MODS[k.toLowerCase()]);
  const args: string[] = [];
  if (mods.length) args.push(`kd:${mods.join(",")}`);
  for (const k of main) {
    const lk = k.toLowerCase();
    if (MAC_KEYS[lk]) args.push(`kp:${MAC_KEYS[lk]}`);
    else if (/^f([1-9]|1[0-6])$/.test(lk)) args.push(`kp:${lk}`);
    else args.push(`t:${k}`);
  }
  if (mods.length) args.push(`ku:${mods.join(",")}`);
  await need("cliclick", args, "Install it with: brew install cliclick");
}

export async function doAction(a: GuiAction, shot: Shot | null): Promise<string> {
  const kx = shot ? shot.realWidth / shot.width : 1;
  const ky = shot ? shot.realHeight / shot.height : 1;
  const px = (v?: number) => Math.round((v ?? 0) * kx);
  const py = (v?: number) => Math.round((v ?? 0) * ky);
  const needsXY = ["click", "double_click", "triple_click", "right_click", "middle_click", "move", "drag"];
  if (needsXY.includes(a.type) && (typeof a.x !== "number" || typeof a.y !== "number")) {
    throw new Error(`Action '${a.type}' requires numeric x and y.`);
  }

  if (a.type === "wait") {
    await sleep(Math.min(Math.max(a.ms ?? 500, 0), 30000));
    return `waited ${a.ms ?? 500}ms`;
  }

  if (P === "win32") {
    const b = bridge();
    switch (a.type) {
      case "click": await b.call("click", { x: px(a.x), y: py(a.y), count: 1, button: "left" }); return `click (${a.x},${a.y})`;
      case "double_click": await b.call("click", { x: px(a.x), y: py(a.y), count: 2, button: "left" }); return `double_click (${a.x},${a.y})`;
      case "triple_click": await b.call("click", { x: px(a.x), y: py(a.y), count: 3, button: "left" }); return `triple_click (${a.x},${a.y})`;
      case "right_click": await b.call("click", { x: px(a.x), y: py(a.y), count: 1, button: "right" }); return `right_click (${a.x},${a.y})`;
      case "middle_click": await b.call("click", { x: px(a.x), y: py(a.y), count: 1, button: "middle" }); return `middle_click (${a.x},${a.y})`;
      case "move": await b.call("move", { x: px(a.x), y: py(a.y) }); return `move (${a.x},${a.y})`;
      case "drag": await b.call("drag", { x: px(a.x), y: py(a.y), tx: px(a.to_x), ty: py(a.to_y) }); return `drag (${a.x},${a.y})→(${a.to_x},${a.to_y})`;
      case "scroll":
        await b.call("scroll", {
          x: typeof a.x === "number" ? px(a.x) : undefined,
          y: typeof a.y === "number" ? py(a.y) : undefined,
          dx: a.dx ?? 0,
          dy: a.dy ?? 0,
        });
        return `scroll dx=${a.dx ?? 0} dy=${a.dy ?? 0}`;
      case "type": await b.call("type", { text: a.text ?? "" }); return `type ${JSON.stringify((a.text ?? "").slice(0, 60))}`;
      case "key": await b.call("key", { keys: parseKeys(a.keys ?? "") }); return `key ${a.keys}`;
    }
    throw new Error(`Unknown action type '${a.type}'`);
  }

  if (P === "darwin") {
    const cc = (c: string) => need("cliclick", [c], "Install it with: brew install cliclick");
    switch (a.type) {
      case "click": await cc(`c:${px(a.x)},${py(a.y)}`); return `click (${a.x},${a.y})`;
      case "double_click": await cc(`dc:${px(a.x)},${py(a.y)}`); return `double_click (${a.x},${a.y})`;
      case "triple_click": await cc(`tc:${px(a.x)},${py(a.y)}`); return `triple_click (${a.x},${a.y})`;
      case "right_click": await cc(`rc:${px(a.x)},${py(a.y)}`); return `right_click (${a.x},${a.y})`;
      case "middle_click": throw new Error("middle_click is not supported on macOS.");
      case "move": await cc(`m:${px(a.x)},${py(a.y)}`); return `move (${a.x},${a.y})`;
      case "drag":
        await need("cliclick", [`dd:${px(a.x)},${py(a.y)}`, `dm:${px(a.to_x)},${py(a.to_y)}`, `du:${px(a.to_x)},${py(a.to_y)}`], "Install it with: brew install cliclick");
        return `drag (${a.x},${a.y})→(${a.to_x},${a.to_y})`;
      case "scroll":
        await macKey([(a.dy ?? 0) >= 0 ? "pagedown" : "pageup"]);
        return `scroll (page ${(a.dy ?? 0) >= 0 ? "down" : "up"})`;
      case "type": {
        const t = (a.text ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"');
        await need("osascript", ["-e", `tell application "System Events" to keystroke "${t}"`], "Grant Accessibility permission to your terminal.");
        return `type ${JSON.stringify((a.text ?? "").slice(0, 60))}`;
      }
      case "key": await macKey(parseKeys(a.keys ?? "")); return `key ${a.keys}`;
    }
    throw new Error(`Unknown action type '${a.type}'`);
  }

  // Linux (xdotool)
  const hint = "Install it with: sudo apt install xdotool";
  const xd = (...args: string[]) => need("xdotool", args, hint);
  switch (a.type) {
    case "click": await xd("mousemove", String(px(a.x)), String(py(a.y)), "click", "1"); return `click (${a.x},${a.y})`;
    case "double_click": await xd("mousemove", String(px(a.x)), String(py(a.y)), "click", "--repeat", "2", "--delay", "60", "1"); return `double_click (${a.x},${a.y})`;
    case "triple_click": await xd("mousemove", String(px(a.x)), String(py(a.y)), "click", "--repeat", "3", "--delay", "60", "1"); return `triple_click (${a.x},${a.y})`;
    case "right_click": await xd("mousemove", String(px(a.x)), String(py(a.y)), "click", "3"); return `right_click (${a.x},${a.y})`;
    case "middle_click": await xd("mousemove", String(px(a.x)), String(py(a.y)), "click", "2"); return `middle_click (${a.x},${a.y})`;
    case "move": await xd("mousemove", String(px(a.x)), String(py(a.y))); return `move (${a.x},${a.y})`;
    case "drag":
      await xd("mousemove", String(px(a.x)), String(py(a.y)), "mousedown", "1", "mousemove", String(px(a.to_x)), String(py(a.to_y)), "mouseup", "1");
      return `drag (${a.x},${a.y})→(${a.to_x},${a.to_y})`;
    case "scroll": {
      if (typeof a.x === "number" && typeof a.y === "number") await xd("mousemove", String(px(a.x)), String(py(a.y)));
      const dy = a.dy ?? 0;
      if (dy) await xd("click", "--repeat", String(Math.min(Math.abs(Math.round(dy)), 50)), "--delay", "20", dy > 0 ? "5" : "4");
      const dx = a.dx ?? 0;
      if (dx) await xd("click", "--repeat", String(Math.min(Math.abs(Math.round(dx)), 50)), "--delay", "20", dx > 0 ? "7" : "6");
      return `scroll dx=${a.dx ?? 0} dy=${a.dy ?? 0}`;
    }
    case "type": await xd("type", "--delay", "4", "--", a.text ?? ""); return `type ${JSON.stringify((a.text ?? "").slice(0, 60))}`;
    case "key": {
      const combo = parseKeys(a.keys ?? "").map((k) => XDO_KEYS[k.toLowerCase()] ?? k).join("+");
      await xd("key", combo);
      return `key ${a.keys}`;
    }
  }
  throw new Error(`Unknown action type '${a.type}'`);
}

/* -------------------------------------------------------------------------- */
/*  Windows list / focus                                                      */
/* -------------------------------------------------------------------------- */

export async function listWindows(): Promise<{ pid: number; name: string; title: string }[]> {
  if (P === "win32") {
    const r = await bridge().call("windows");
    return r.windows ?? [];
  }
  if (P === "darwin") {
    const r = await runProcess("osascript", [
      "-e",
      'tell application "System Events" to get name of (processes where background only is false)',
    ]);
    return r.stdout
      .toString()
      .split(",")
      .map((s, i) => ({ pid: i, name: s.trim(), title: s.trim() }))
      .filter((w) => w.name);
  }
  const r = await runProcess("wmctrl", ["-l"]);
  if (r.code !== 0) throw new Error("wmctrl is not installed (sudo apt install wmctrl).");
  return r.stdout
    .toString()
    .split("\n")
    .filter(Boolean)
    .map((l, i) => ({ pid: i, name: "window", title: l.split(/\s+/).slice(3).join(" ") }));
}

export async function focusWindow(title: string): Promise<string> {
  if (P === "win32") {
    const r = await bridge().call("focus", { title });
    return `Focused window: ${r.title}`;
  }
  if (P === "darwin") {
    await need("osascript", ["-e", `tell application ${JSON.stringify(title)} to activate`], "");
    return `Activated ${title}`;
  }
  await need("wmctrl", ["-a", title], "Install it with: sudo apt install wmctrl");
  return `Focused window matching ${title}`;
}
