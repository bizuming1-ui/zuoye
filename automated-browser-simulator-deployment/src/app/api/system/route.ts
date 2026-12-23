import os from "node:os";
import { guiAvailable, warmUpGui } from "@/server/platform/gui";
import { shellLabel } from "@/server/platform/shell";
import { getSettings } from "@/server/settings";
import type { SystemInfo } from "@/lib/types";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET() {
  const gui = guiAvailable();
  if (gui.ok) warmUpGui();
  const s = await getSettings();
  const info: SystemInfo = {
    platform: process.platform === "win32" ? "Windows" : process.platform === "darwin" ? "macOS" : "Linux",
    shell: shellLabel(),
    gui: gui.ok,
    guiReason: gui.reason,
    workspace: s.workspace,
    hostname: os.hostname(),
  };
  return Response.json(info);
}
