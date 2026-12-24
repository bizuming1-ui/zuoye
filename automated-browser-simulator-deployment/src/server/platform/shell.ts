import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { subDir } from "../paths";

const IS_WIN = process.platform === "win32";

let cachedPs: string | null = null;
let cachedPsLabel = "";

/** Prefer PowerShell 7 (pwsh); fall back to Windows PowerShell 5.1. */
export function powershellExe(): string {
  if (cachedPs) return cachedPs;
  const r = spawnSync("pwsh", ["-NoProfile", "-Command", "$PSVersionTable.PSVersion.ToString()"], {
    encoding: "utf8",
    windowsHide: true,
  });
  if (r.status === 0) {
    cachedPs = "pwsh";
    cachedPsLabel = `PowerShell ${String(r.stdout).trim()}`;
  } else {
    cachedPs = "powershell.exe";
    cachedPsLabel = "Windows PowerShell 5.1";
  }
  return cachedPs;
}

export function shellLabel(): string {
  if (IS_WIN) {
    powershellExe();
    return cachedPsLabel;
  }
  return process.platform === "darwin" ? "zsh/bash (macOS)" : "bash (Linux)";
}

export interface ShellOptions {
  command: string;
  cwd: string;
  timeoutMs: number;
  background?: boolean;
  signal?: AbortSignal;
  env?: Record<string, string>;
}

export interface ShellResult {
  exitCode: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  aborted: boolean;
  durationMs: number;
  pid?: number;
}

const MAX_CAPTURE = 2_000_000;

function killTree(pid: number | undefined) {
  if (!pid) return;
  try {
    if (IS_WIN) {
      spawn("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } else {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        process.kill(pid, "SIGKILL");
      }
    }
  } catch {
    /* already gone */
  }
}

export function runShell(opts: ShellOptions): Promise<ShellResult> {
  const started = Date.now();
  const env = { ...process.env, ...(opts.env ?? {}) } as NodeJS.ProcessEnv;
  let scriptFile: string | null = null;
  let exe: string;
  let args: string[];

  if (IS_WIN) {
    exe = powershellExe();
    scriptFile = path.join(subDir("tmp"), `cmd-${randomUUID()}.ps1`);
    const preamble =
      "$ProgressPreference='SilentlyContinue'\n" +
      "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)\n" +
      "$OutputEncoding=[Console]::OutputEncoding\n";
    // `pwsh -File` exits 0 even when the last command failed (e.g. git, npm). Report the
    // status of the last command, like bash does, so failures are never mistaken for success.
    const epilogue = "\n$__ok=$?; if (-not $__ok) { if ($LASTEXITCODE) { exit $LASTEXITCODE } else { exit 1 } }\n";
    // UTF-8 BOM so Windows PowerShell 5.1 reads non-ASCII correctly too.
    fs.writeFileSync(scriptFile, "\uFEFF" + preamble + opts.command + epilogue, "utf8");
    args = ["-NoProfile", "-NoLogo", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptFile];
  } else {
    exe = fs.existsSync("/bin/bash") ? "/bin/bash" : "/bin/sh";
    args = ["-c", opts.command];
  }

  const cleanup = () => {
    if (scriptFile && !opts.background) fs.rm(scriptFile, { force: true }, () => {});
  };

  return new Promise<ShellResult>((resolve) => {
    let child;
    try {
      child = spawn(/*turbopackIgnore: true*/ exe, args, {
        cwd: opts.cwd,
        env,
        windowsHide: true,
        detached: !IS_WIN,
        stdio: opts.background ? "ignore" : ["ignore", "pipe", "pipe"],
      });
    } catch (e) {
      cleanup();
      return resolve({
        exitCode: -1,
        stdout: "",
        stderr: e instanceof Error ? e.message : String(e),
        timedOut: false,
        aborted: false,
        durationMs: Date.now() - started,
      });
    }

    if (opts.background) {
      child.on("error", () => {});
      child.unref();
      return resolve({
        exitCode: null,
        stdout: "",
        stderr: "",
        timedOut: false,
        aborted: false,
        durationMs: Date.now() - started,
        pid: child.pid,
      });
    }

    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let aborted = false;
    let settled = false;

    child.stdout!.on("data", (d: Buffer) => {
      if (stdout.length < MAX_CAPTURE) stdout += d.toString("utf8");
    });
    child.stderr!.on("data", (d: Buffer) => {
      if (stderr.length < MAX_CAPTURE) stderr += d.toString("utf8");
    });

    const timer = setTimeout(() => {
      timedOut = true;
      killTree(child.pid);
    }, opts.timeoutMs);

    const onAbort = () => {
      aborted = true;
      killTree(child.pid);
    };
    opts.signal?.addEventListener("abort", onAbort, { once: true });
    if (opts.signal?.aborted) onAbort();

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", onAbort);
      cleanup();
      resolve({
        exitCode: code,
        stdout,
        stderr,
        timedOut,
        aborted,
        durationMs: Date.now() - started,
        pid: child.pid,
      });
    };
    child.on("error", (e) => {
      stderr += `\n${e.message}`;
      finish(-1);
    });
    child.on("close", (code) => finish(code));
  });
}

/** Simple argv-based process helper (no shell). */
export function runProcess(
  cmd: string,
  args: string[],
  timeoutMs = 15000,
): Promise<{ code: number; stdout: Buffer; stderr: string }> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    let stderr = "";
    let done = false;
    const finish = (code: number) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      resolve({ code, stdout: Buffer.concat(chunks), stderr });
    };
    let child;
    try {
      child = spawn(/*turbopackIgnore: true*/ cmd, args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch (e) {
      return resolve({ code: -1, stdout: Buffer.alloc(0), stderr: String(e) });
    }
    const t = setTimeout(() => {
      child.kill("SIGKILL");
      finish(-2);
    }, timeoutMs);
    child.stdout.on("data", (d: Buffer) => chunks.push(d));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", (e) => {
      stderr += e.message;
      finish(-1);
    });
    child.on("close", (c) => finish(c ?? -1));
  });
}
