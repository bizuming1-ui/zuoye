import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ToolDef } from "../deepseek";
import { chatOnce } from "../deepseek";
import { resolveUserPath } from "../paths";
import {
  doAction,
  focusWindow,
  guiAvailable,
  listWindows,
  takeShot,
  type GuiAction,
  type Shot,
} from "../platform/gui";
import { runProcess, runShell } from "../platform/shell";
import type { AppSettings } from "../settings";

export interface ToolContext {
  taskId: string;
  signal: AbortSignal;
  workspace: string;
  settings: AppSettings;
  /** Whether the active chat model can read images directly. */
  vision: boolean;
  lastShot: Shot | null;
  saveShot: (b64: string, mime: string) => string;
}

export interface ToolResult {
  ok: boolean;
  text: string;
  image?: { b64: string; mime: string };
  imageUrl?: string;
}

/* -------------------------------------------------------------------------- */
/*  Definitions                                                               */
/* -------------------------------------------------------------------------- */

function fn(name: string, description: string, properties: Record<string, unknown>, required: string[] = []): ToolDef {
  return { type: "function", function: { name, description, parameters: { type: "object", properties, required } } };
}

export function buildTools(opts: { gui: boolean }): ToolDef[] {
  const tools: ToolDef[] = [
    fn(
      "shell",
      "Run a command in the system shell (PowerShell on Windows, bash elsewhere). Returns exit code, stdout and stderr. Use for almost everything scriptable: files, git, builds, package managers, system info, launching programs. Set background=true for long-running processes (servers, apps) — it returns immediately with the PID.",
      {
        command: { type: "string", description: "The command or script to run." },
        cwd: { type: "string", description: "Working directory (defaults to the workspace)." },
        timeout_sec: { type: "number", description: "Max run time in seconds (default 120, max 1800)." },
        background: { type: "boolean", description: "Start detached and return immediately." },
      },
      ["command"],
    ),
    fn(
      "read_file",
      "Read a text file. Returns numbered lines. Use offset/limit for large files.",
      {
        path: { type: "string" },
        offset: { type: "number", description: "1-based first line (default 1)." },
        limit: { type: "number", description: "Max lines (default 1000)." },
      },
      ["path"],
    ),
    fn(
      "write_file",
      "Create or overwrite a text file (parent folders are created). Set append=true to append instead.",
      { path: { type: "string" }, content: { type: "string" }, append: { type: "boolean" } },
      ["path", "content"],
    ),
    fn(
      "edit_file",
      "Replace exact text in a file. `find` must match exactly once unless replace_all=true.",
      {
        path: { type: "string" },
        find: { type: "string" },
        replace: { type: "string" },
        replace_all: { type: "boolean" },
      },
      ["path", "find", "replace"],
    ),
    fn(
      "list_directory",
      "List files and folders (with sizes). depth 1 = direct children; up to 4.",
      { path: { type: "string" }, depth: { type: "number" } },
      ["path"],
    ),
    fn(
      "fetch_url",
      "HTTP GET a URL and return readable text (HTML is converted to text, JSON returned as-is) plus links. Much faster than driving a browser for reading pages and APIs.",
      {
        url: { type: "string" },
        max_chars: { type: "number", description: "Default 20000, max 100000." },
        headers: { type: "object", description: "Optional extra request headers." },
      },
      ["url"],
    ),
    fn(
      "web_search",
      "Search the web and return titles, URLs and snippets. Follow up with fetch_url to read a result.",
      { query: { type: "string" }, max_results: { type: "number" } },
      ["query"],
    ),
    fn(
      "open_target",
      "Open a URL, file, folder or application with the system default handler (like double-clicking it).",
      { target: { type: "string" } },
      ["target"],
    ),
    fn(
      "ask_user",
      "Ask the user a question and wait for the answer. Only when truly blocked.",
      { question: { type: "string" } },
      ["question"],
    ),
  ];

  if (opts.gui) {
    tools.push(
      fn(
        "screenshot",
        "Capture the screen. Returns what is visible. Coordinates in later `computer` actions refer to this image. Optionally pass a `question` to focus the analysis.",
        { question: { type: "string", description: "What you want to find or verify on screen." } },
      ),
      fn(
        "computer",
        "Perform one or more mouse/keyboard actions in order, then (by default) return a fresh screenshot. Batch every step you can predict into one call. Coordinates are pixels in the latest screenshot (origin top-left).",
        {
          actions: {
            type: "array",
            description: "Ordered list of actions.",
            items: {
              type: "object",
              properties: {
                type: {
                  type: "string",
                  enum: ["click", "double_click", "triple_click", "right_click", "middle_click", "move", "drag", "scroll", "type", "key", "wait"],
                },
                x: { type: "number" },
                y: { type: "number" },
                to_x: { type: "number", description: "drag destination x" },
                to_y: { type: "number", description: "drag destination y" },
                text: { type: "string", description: "Text for type (any Unicode; \\n presses Enter)." },
                keys: { type: "string", description: "Key chord for key, e.g. 'ctrl+l', 'enter', 'alt+f4', 'win+r', 'ctrl+shift+t', 'f5'." },
                dx: { type: "number", description: "scroll: horizontal notches (+right)" },
                dy: { type: "number", description: "scroll: vertical notches (+down), ~3 per page-ish" },
                ms: { type: "number", description: "wait duration in ms" },
              },
              required: ["type"],
            },
          },
          screenshot: { type: "boolean", description: "Return a screenshot after the actions (default true)." },
          settle_ms: { type: "number", description: "Wait before the screenshot so the UI can settle (default 400)." },
        },
        ["actions"],
      ),
      fn(
        "windows",
        "List open top-level windows, or bring one to the front by (part of) its title or process name.",
        {
          action: { type: "string", enum: ["list", "focus"] },
          title: { type: "string", description: "Required for focus." },
        },
        ["action"],
      ),
    );
  }
  return tools;
}

/* -------------------------------------------------------------------------- */
/*  Helpers                                                                   */
/* -------------------------------------------------------------------------- */

export function clip(text: string, max = 24000): string {
  if (text.length <= max) return text;
  const head = Math.floor(max * 0.65);
  const tail = max - head;
  return `${text.slice(0, head)}\n…[${text.length - max} characters truncated]…\n${text.slice(-tail)}`;
}

const ok = (text: string): ToolResult => ({ ok: true, text });
const fail = (text: string): ToolResult => ({ ok: false, text });
const num = (v: unknown, d: number, min: number, max: number) => {
  const n = typeof v === "number" ? v : parseFloat(String(v));
  return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : d;
};

function decodeEntities(s: string): string {
  return s
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(parseInt(n, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)));
}

function htmlToText(html: string, baseUrl: string): { text: string; links: string[] } {
  const links: string[] = [];
  const title = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1];
  let h = html
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/<(script|style|noscript|svg|template|iframe)[\s\S]*?<\/\1>/gi, "")
    .replace(/<(nav|footer|header)[\s\S]*?<\/\1>/gi, " ");
  h = h.replace(/<a\s[^>]*href=["']([^"'#][^"']*)["'][^>]*>([\s\S]*?)<\/a>/gi, (_m, href, inner) => {
    const label = decodeEntities(String(inner).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    try {
      const abs = new URL(decodeEntities(href), baseUrl).toString();
      if (label && links.length < 40 && /^https?:/.test(abs)) links.push(`${label.slice(0, 80)} — ${abs}`);
    } catch {
      /* ignore bad hrefs */
    }
    return ` ${inner} `;
  });
  h = h
    .replace(/<(br|hr)\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|section|article|li|tr|h[1-6]|pre|table|ul|ol|blockquote)>/gi, "\n")
    .replace(/<li[^>]*>/gi, "\n• ")
    .replace(/<h([1-6])[^>]*>/gi, (_m, n) => "\n" + "#".repeat(Number(n)) + " ")
    .replace(/<[^>]+>/g, " ");
  let text = decodeEntities(h)
    .replace(/[ \t\f\v]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (title) text = `Title: ${decodeEntities(title).trim()}\n\n${text}`;
  return { text, links };
}

const UA = "Mozilla/5.0 (compatible; Skydive/1.0; +https://github.com/) AppleWebKit/537.36 Chrome/124 Safari/537.36";

function netSignal(ctx: ToolContext, ms: number): AbortSignal {
  return AbortSignal.any([ctx.signal, AbortSignal.timeout(ms)]);
}

/* -------------------------------------------------------------------------- */
/*  Executors                                                                 */
/* -------------------------------------------------------------------------- */

async function toolShell(a: any, ctx: ToolContext): Promise<ToolResult> {
  const command = String(a.command ?? "");
  if (!command.trim()) return fail("`command` is required.");
  const cwd = a.cwd ? resolveUserPath(String(a.cwd), ctx.workspace) : ctx.workspace;
  if (!fs.existsSync(cwd)) return fail(`Working directory does not exist: ${cwd}`);
  const timeoutMs = num(a.timeout_sec, 120, 1, 1800) * 1000;
  const r = await runShell({ command, cwd, timeoutMs, background: !!a.background, signal: ctx.signal });
  if (a.background) return ok(`Started in background${r.pid ? ` (PID ${r.pid})` : ""}.`);
  const parts: string[] = [];
  const secs = (r.durationMs / 1000).toFixed(1);
  if (r.aborted) parts.push(`Command was stopped by the user after ${secs}s.`);
  else if (r.timedOut) parts.push(`TIMED OUT after ${secs}s — process tree killed. Consider background=true or a longer timeout_sec.`);
  else parts.push(`exit code: ${r.exitCode} (${secs}s)`);
  if (r.stdout.trim()) parts.push(`--- stdout ---\n${r.stdout.replace(/\s+$/, "")}`);
  if (r.stderr.trim()) parts.push(`--- stderr ---\n${r.stderr.replace(/\s+$/, "")}`);
  if (!r.stdout.trim() && !r.stderr.trim() && r.exitCode === 0) parts.push("(no output)");
  const text = clip(parts.join("\n"));
  return r.exitCode === 0 ? ok(text) : fail(text);
}

async function toolReadFile(a: any, ctx: ToolContext): Promise<ToolResult> {
  const p = resolveUserPath(String(a.path ?? ""), ctx.workspace);
  let stat;
  try {
    stat = await fs.promises.stat(p);
  } catch {
    return fail(`File not found: ${p}`);
  }
  if (stat.isDirectory()) return fail(`${p} is a directory. Use list_directory.`);
  if (stat.size > 50 * 1024 * 1024) return fail(`File is too large (${stat.size} bytes).`);
  const buf = await fs.promises.readFile(p);
  if (buf.subarray(0, 4096).includes(0)) return fail(`${p} looks like a binary file (${stat.size} bytes).`);
  const lines = buf.toString("utf8").split(/\r?\n/);
  const offset = Math.floor(num(a.offset, 1, 1, Math.max(lines.length, 1)));
  const limit = Math.floor(num(a.limit, 1000, 1, 5000));
  const slice = lines.slice(offset - 1, offset - 1 + limit);
  const width = String(offset + slice.length).length;
  const body = slice.map((l, i) => `${String(offset + i).padStart(width)}│${l}`).join("\n");
  const more = offset - 1 + limit < lines.length ? `\n…[${lines.length - (offset - 1 + limit)} more lines; use offset=${offset + limit}]` : "";
  return ok(clip(`${p} (${lines.length} lines)\n${body}${more}`, 60000));
}

async function toolWriteFile(a: any, ctx: ToolContext): Promise<ToolResult> {
  const p = resolveUserPath(String(a.path ?? ""), ctx.workspace);
  const content = String(a.content ?? "");
  await fs.promises.mkdir(path.dirname(p), { recursive: true });
  if (a.append) await fs.promises.appendFile(p, content, "utf8");
  else await fs.promises.writeFile(p, content, "utf8");
  return ok(`${a.append ? "Appended" : "Wrote"} ${Buffer.byteLength(content)} bytes to ${p}`);
}

async function toolEditFile(a: any, ctx: ToolContext): Promise<ToolResult> {
  const p = resolveUserPath(String(a.path ?? ""), ctx.workspace);
  const find = String(a.find ?? "");
  if (!find) return fail("`find` must not be empty.");
  let src: string;
  try {
    src = await fs.promises.readFile(p, "utf8");
  } catch {
    return fail(`File not found: ${p}`);
  }
  let needle = find;
  let replacement = String(a.replace ?? "");
  // read_file shows lines without "\r", so a multi-line `find` copied from it uses "\n".
  // Windows files use "\r\n": retry with that line ending and keep the file's style.
  if (!src.includes(needle) && src.includes("\r\n")) {
    needle = needle.replace(/\r?\n/g, "\r\n");
    replacement = replacement.replace(/\r?\n/g, "\r\n");
  }
  const count = src.split(needle).length - 1;
  if (count === 0) return fail("`find` text not found. Re-read the file and copy the text exactly (whitespace matters).");
  if (count > 1 && !a.replace_all) return fail(`\`find\` matches ${count} places. Add more context or set replace_all=true.`);
  const next = a.replace_all ? src.split(needle).join(replacement) : src.replace(needle, () => replacement);
  await fs.promises.writeFile(p, next, "utf8");
  return ok(`Edited ${p} (${a.replace_all ? count : 1} replacement${count > 1 && a.replace_all ? "s" : ""}).`);
}

async function toolListDirectory(a: any, ctx: ToolContext): Promise<ToolResult> {
  const root = resolveUserPath(String(a.path ?? "."), ctx.workspace);
  const depth = Math.floor(num(a.depth, 1, 1, 4));
  const out: string[] = [];
  let count = 0;
  const walk = async (dir: string, level: number) => {
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (e) {
      out.push(`${"  ".repeat(level)}(cannot read: ${(e as Error).message})`);
      return;
    }
    entries.sort((x, y) => Number(y.isDirectory()) - Number(x.isDirectory()) || x.name.localeCompare(y.name));
    for (const e of entries) {
      if (count++ > 600) return;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        out.push(`${"  ".repeat(level)}${e.name}/`);
        if (level + 1 < depth && !["node_modules", ".git"].includes(e.name)) await walk(full, level + 1);
      } else {
        let size = "";
        try {
          size = ` (${(await fs.promises.stat(full)).size} B)`;
        } catch {
          /* ignore */
        }
        out.push(`${"  ".repeat(level)}${e.name}${size}`);
      }
    }
  };
  try {
    await fs.promises.access(root);
  } catch {
    return fail(`Path not found: ${root}`);
  }
  await walk(root, 0);
  if (count > 600) out.push("…[listing truncated at 600 entries]");
  return ok(`${root}\n${out.join("\n") || "(empty)"}`);
}

async function toolFetchUrl(a: any, ctx: ToolContext): Promise<ToolResult> {
  let url = String(a.url ?? "").trim();
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;
  const max = Math.floor(num(a.max_chars, 20000, 500, 100000));
  const headers: Record<string, string> = { "User-Agent": UA, Accept: "text/html,application/json,text/plain,*/*", "Accept-Language": "en-US,en;q=0.8,zh-CN;q=0.6" };
  if (a.headers && typeof a.headers === "object") for (const [k, v] of Object.entries(a.headers)) headers[k] = String(v);
  const res = await fetch(url, { headers, redirect: "follow", signal: netSignal(ctx, 25000) });
  const type = res.headers.get("content-type") ?? "";
  if (/image\/|video\/|audio\/|application\/(zip|octet-stream|pdf)/i.test(type)) {
    return ok(`HTTP ${res.status} ${type} — binary content (${res.headers.get("content-length") ?? "?"} bytes). Download it with the shell tool instead.`);
  }
  const raw = await res.text();
  let body = raw;
  let links: string[] = [];
  if (/html/i.test(type) || /^\s*<(!doctype|html)/i.test(raw)) {
    const r = htmlToText(raw, res.url || url);
    body = r.text;
    links = r.links;
  }
  const text =
    `HTTP ${res.status} ${res.url}\n\n${clip(body, max)}` +
    (links.length ? `\n\n--- links ---\n${links.join("\n")}` : "");
  return res.ok ? ok(text) : fail(text);
}

async function toolWebSearch(a: any, ctx: ToolContext): Promise<ToolResult> {
  const q = String(a.query ?? "").trim();
  if (!q) return fail("`query` is required.");
  const max = Math.floor(num(a.max_results, 8, 1, 20));
  const res = await fetch("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(q), {
    headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.8" },
    signal: netSignal(ctx, 20000),
  });
  const html = await res.text();
  const results: string[] = [];
  const re = /<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:class="result__snippet"[^>]*>([\s\S]*?)<\/a>)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) && results.length < max) {
    let href = decodeEntities(m[1]);
    const u = /[?&]uddg=([^&]+)/.exec(href);
    if (u) href = decodeURIComponent(u[1]);
    if (href.startsWith("//")) href = "https:" + href;
    const strip = (s?: string) => decodeEntities((s ?? "").replace(/<[^>]+>/g, "")).replace(/\s+/g, " ").trim();
    results.push(`${results.length + 1}. ${strip(m[2])}\n   ${href}\n   ${strip(m[3])}`);
  }
  if (!results.length) {
    return fail(`No results parsed (the search provider may have throttled the request). Try fetch_url on https://www.bing.com/search?q=${encodeURIComponent(q)} .`);
  }
  return ok(results.join("\n\n"));
}

async function toolOpen(a: any, ctx: ToolContext): Promise<ToolResult> {
  const target = String(a.target ?? "").trim();
  if (!target) return fail("`target` is required.");
  if (process.platform === "win32") {
    const r = await runShell({
      command: "Start-Process -FilePath $env:SKY_TARGET",
      cwd: ctx.workspace,
      timeoutMs: 20000,
      env: { SKY_TARGET: target },
      signal: ctx.signal,
    });
    return r.exitCode === 0 ? ok(`Opened ${target}`) : fail(r.stderr.trim() || `Could not open ${target}`);
  }
  const cmd = process.platform === "darwin" ? "open" : "xdg-open";
  const r = await runProcess(cmd, [target], 20000);
  return r.code === 0 ? ok(`Opened ${target}`) : fail(r.stderr.trim() || `Could not open ${target} (exit ${r.code})`);
}

async function describeScreen(shot: Shot, question: string | undefined, ctx: ToolContext): Promise<string> {
  const prompt =
    `You are the eyes of a computer-control agent. This screenshot is ${shot.width}x${shot.height} pixels. ` +
    "Describe the visible UI precisely: the active app/window, every interactive element (buttons, fields, links, menus, tabs) with its label and the pixel coordinates (x,y) of its CENTER in this image, and any important text, dialogs or errors. Be concise and structured." +
    (question ? `\n\nThe agent specifically wants to know: ${question}` : "");
  return chatOnce(
    {
      baseUrl: ctx.settings.baseUrl,
      apiKey: ctx.settings.apiKey,
      model: ctx.settings.visionModel,
      thinking: "off",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: prompt },
            { type: "image_url", image_url: { url: `data:${shot.mime};base64,${shot.b64}` } },
          ],
        },
      ],
    },
    ctx.signal,
  );
}

async function shotResult(ctx: ToolContext, question?: string, prefix = ""): Promise<ToolResult> {
  const shot = await takeShot();
  ctx.lastShot = shot;
  const url = ctx.saveShot(shot.b64, shot.mime);
  const k = shot.realWidth / shot.width;
  const cur = shot.cursor ? ` Mouse cursor (red ring) at (${Math.round(shot.cursor.x / k)},${Math.round(shot.cursor.y / k)}).` : "";
  const meta = `${prefix}Screenshot ${shot.width}x${shot.height}px.${shot.active ? ` Active window: "${shot.active}".` : ""}${cur}`;
  if (ctx.vision) return { ok: true, text: meta, image: { b64: shot.b64, mime: shot.mime }, imageUrl: url };
  const desc = await describeScreen(shot, question, ctx);
  return { ok: true, text: `${meta}\n\nScreen description:\n${desc}`, imageUrl: url };
}

async function toolComputer(a: any, ctx: ToolContext): Promise<ToolResult> {
  const actions: GuiAction[] = Array.isArray(a.actions) ? a.actions : [];
  if (!actions.length) return fail("`actions` must be a non-empty array.");
  if (actions.length > 40) return fail("Too many actions in one call (max 40).");
  if (!ctx.lastShot) ctx.lastShot = await takeShot(); // learn the coordinate scale
  const log: string[] = [];
  for (let i = 0; i < actions.length; i++) {
    if (ctx.signal.aborted) return fail("Stopped by user.");
    try {
      log.push(`${i + 1}. ${await doAction(actions[i], ctx.lastShot)}`);
      if (actions[i].type !== "wait" && i < actions.length - 1) await new Promise((r) => setTimeout(r, 60));
    } catch (e) {
      const msg = `Action ${i + 1} (${actions[i]?.type}) failed: ${(e as Error).message}`;
      const shotRes = a.screenshot === false ? null : await shotResult(ctx, undefined, `${log.join("\n")}\n${msg}\n`).catch(() => null);
      return shotRes ? { ...shotRes, ok: false } : fail(`${log.join("\n")}\n${msg}`);
    }
  }
  if (a.screenshot === false) return ok(log.join("\n"));
  await new Promise((r) => setTimeout(r, num(a.settle_ms, 400, 0, 10000)));
  return shotResult(ctx, undefined, `Executed ${actions.length} action(s):\n${log.join("\n")}\n`);
}

async function toolWindows(a: any): Promise<ToolResult> {
  if (a.action === "focus") {
    const t = String(a.title ?? "").trim();
    if (!t) return fail("`title` is required for focus.");
    return ok(await focusWindow(t));
  }
  const list = await listWindows();
  return ok(list.length ? list.map((w) => `${w.name} [pid ${w.pid}] — ${w.title}`).join("\n") : "(no windows)");
}

/* -------------------------------------------------------------------------- */
/*  Dispatcher                                                                */
/* -------------------------------------------------------------------------- */

export async function executeTool(name: string, args: any, ctx: ToolContext): Promise<ToolResult> {
  try {
    switch (name) {
      case "shell": return await toolShell(args, ctx);
      case "read_file": return await toolReadFile(args, ctx);
      case "write_file": return await toolWriteFile(args, ctx);
      case "edit_file": return await toolEditFile(args, ctx);
      case "list_directory": return await toolListDirectory(args, ctx);
      case "fetch_url": return await toolFetchUrl(args, ctx);
      case "web_search": return await toolWebSearch(args, ctx);
      case "open_target": return await toolOpen(args, ctx);
      case "screenshot": {
        const g = guiAvailable();
        if (!g.ok) return fail(g.reason ?? "Screen control unavailable.");
        return await shotResult(ctx, args?.question);
      }
      case "computer": return await toolComputer(args, ctx);
      case "windows": return await toolWindows(args);
      default: return fail(`Unknown tool '${name}'.`);
    }
  } catch (e) {
    if (ctx.signal.aborted) return fail("Stopped by user.");
    return fail(`${name} failed: ${e instanceof Error ? e.message : String(e)}`);
  }
}

export function systemFacts() {
  return { platform: process.platform, home: os.homedir() };
}
