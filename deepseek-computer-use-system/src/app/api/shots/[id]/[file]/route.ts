import fs from "node:fs";
import path from "node:path";
import { subDir } from "@/server/paths";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string; file: string }> }) {
  const { id, file } = await params;
  if (!/^[\w-]+$/.test(id) || !/^[\w-]+\.(jpg|png)$/.test(file)) return new Response("Not found", { status: 404 });
  const p = path.join(subDir("shots"), id, file);
  if (!fs.existsSync(p)) return new Response("Not found", { status: 404 });
  const buf = fs.readFileSync(p);
  return new Response(new Uint8Array(buf), {
    headers: {
      "Content-Type": file.endsWith(".png") ? "image/png" : "image/jpeg",
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
}
