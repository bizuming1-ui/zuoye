import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Autonomy } from "@/lib/types";
import { resolveUserPath } from "../paths";

export type RiskLevel = "safe" | "risky" | "blocked";
export interface Risk {
  level: RiskLevel;
  reason: string;
}

/** Read-only tools: never need approval, and are safe to run in parallel. */
export const READ_ONLY_TOOLS = new Set(["read_file", "list_directory", "fetch_url", "web_search", "screenshot"]);

const BLOCKED: [RegExp, string][] = [
  [/\brm\s+(-[a-z]*\s+)*-[a-z]*r[a-z]*\s+(--no-preserve-root\s+)?(\/|~|\$home|\/\*|\*)(\s|$|;)/i, "recursive delete of the filesystem root or home folder"],
  [/\bformat(-volume)?\s+[a-z]:/i, "formatting a drive"],
  [/Format-Volume|Clear-Disk|Initialize-Disk|\bdiskpart\b|\bmkfs(\.\w+)?\b|\bdd\s+[^|;\n]*of=\/dev\//i, "disk-level destructive operation"],
  [/Remove-Item[^\n;|]*-Recurse[^\n;|]*\s['"]?[a-z]:\\?['"]?(\s|$|;)/i, "recursive delete of a drive root"],
  [
    /\b(Remove-Item|ri|rm|rmdir|rd|del)\b(?=[^\n;|]*\s-r(ec(urse)?)?\b)[^\n;|]*\s['"]?([a-z]:\\?\*?|~[\\/]?\*?|\$HOME[\\/]?\*?|\$env:USERPROFILE[\\/]?\*?)['"]?(\s|$|;|\|)/i,
    "recursive delete of a drive root or home folder",
  ],
  [/:\(\)\s*\{\s*:\|:&\s*\}\s*;\s*:/, "fork bomb"],
  [/\bbcdedit\b|\bcipher\s+\/w/i, "boot / secure-wipe tooling"],
];

const RISKY: [RegExp, string][] = [
  [/\b(rm|rmdir|rd|del|erase|unlink|shred)\b/i, "deletes files"],
  [/Remove-Item|Clear-Content|Remove-ItemProperty/i, "deletes files or data"],
  [/(^|[;|{(]\s*)ri\s+/im, "deletes files or data"],
  [/\b(shutdown|reboot|halt|poweroff|Restart-Computer|Stop-Computer|logoff)\b/i, "shuts down / restarts the machine"],
  [/\b(taskkill|pkill|killall|Stop-Process|kill\s+-9)\b/i, "terminates processes"],
  [/\breg(\.exe)?\s+(add|delete|import)\b|Set-ItemProperty[^\n]*HK(LM|CU)|New-ItemProperty[^\n]*HK(LM|CU)/i, "modifies the registry"],
  [/Set-ExecutionPolicy|\bsudo\b|-Verb\s+RunAs|\bchmod\s+-R\b|\bchown\b|\bicacls\b|\btakeown\b/i, "changes privileges / permissions"],
  [/\b(iex|Invoke-Expression)\b/i, "evaluates dynamic code"],
  [/(curl|wget|iwr|Invoke-WebRequest|irm|Invoke-RestMethod)[^\n]*\|\s*(sh|bash|iex|Invoke-Expression|pwsh|powershell)/i, "downloads and executes remote code"],
  [/(Invoke-WebRequest|iwr|curl|wget|Start-BitsTransfer)[^\n]*(-OutFile|-o\s|\s-O\b|-Destination)/i, "downloads files"],
  [/\b(npm|pnpm|yarn)\s+(install|i|add)\s+(-g|--global)\b|\bwinget\s+(install|upgrade|uninstall)\b|\bchoco\s+(install|uninstall|upgrade)\b|\bscoop\s+(install|uninstall)\b|\bpip3?\s+(install|uninstall)\b|\bapt(-get)?\s+(install|remove|purge)\b|\bbrew\s+(install|uninstall)\b/i, "installs or removes software"],
  [/\bgit\s+(push|reset\s+--hard|clean\s+-[a-z]*f|checkout\s+--\s|branch\s+-D)\b/i, "rewrites or publishes git state"],
  [/\b(net\s+user|net\s+localgroup|schtasks|sc(\.exe)?\s+(create|delete|config)|New-Service|Remove-Service|netsh)\b/i, "changes accounts, services or network config"],
  [/\b(ssh|scp|sftp|ftp|Send-MailMessage|Invoke-Command|Enter-PSSession)\b/i, "talks to remote machines"],
  [/\b(Move-Item|mv|Rename-Item|ren)\b[^\n]*\b(C:\\Windows|C:\\Program|\/etc|\/usr|\/bin)/i, "moves system files"],
  [/>\s*['"]?(C:\\Windows|C:\\Program Files|\/etc\/|\/usr\/|\/bin\/)/i, "writes into system folders"],
];

const PROTECTED_DIRS = [
  "c:\\windows",
  "c:\\program files",
  "c:\\program files (x86)",
  "c:\\programdata",
  "/etc",
  "/usr",
  "/bin",
  "/sbin",
  "/boot",
  "/sys",
  "/var",
  "/system",
  "/library",
];

function isInside(child: string, parent: string): boolean {
  const rel = path.relative(parent, child);
  return !!rel && !rel.startsWith("..") && !path.isAbsolute(rel);
}

export function assessRisk(name: string, args: Record<string, any>, workspace: string): Risk {
  if (READ_ONLY_TOOLS.has(name)) return { level: "safe", reason: "" };

  if (name === "shell") {
    const cmd = String(args.command ?? "");
    for (const [re, reason] of BLOCKED) if (re.test(cmd)) return { level: "blocked", reason };
    for (const [re, reason] of RISKY) if (re.test(cmd)) return { level: "risky", reason };
    return { level: "safe", reason: "" };
  }

  if (name === "write_file" || name === "edit_file") {
    const target = resolveUserPath(String(args.path ?? ""), workspace);
    const lower = target.toLowerCase();
    if (PROTECTED_DIRS.some((d) => lower === d || lower.startsWith(d + path.sep) || lower.startsWith(d + "/"))) {
      return { level: "risky", reason: `writes to a protected system folder (${target})` };
    }
    if (isInside(target, workspace) || isInside(target, os.tmpdir())) return { level: "safe", reason: "" };
    if (fs.existsSync(target)) return { level: "risky", reason: `modifies an existing file outside the workspace (${target})` };
    return { level: "safe", reason: "" };
  }

  if (name === "open_target") {
    const t = String(args.target ?? "");
    if (/\.(exe|bat|cmd|ps1|msi|scr|vbs|js|jar|sh|app|dmg|pkg)$/i.test(t.split("?")[0])) {
      return { level: "risky", reason: "launches an executable or script" };
    }
  }
  return { level: "safe", reason: "" };
}

export function needsApproval(autonomy: Autonomy, name: string, risk: Risk): boolean {
  if (risk.level === "blocked") return false; // handled as refusal
  if (autonomy === "autonomous") return false;
  if (autonomy === "cautious") return !READ_ONLY_TOOLS.has(name) && name !== "ask_user" && name !== "windows";
  return risk.level === "risky";
}
