import { NextResponse, type NextRequest } from "next/server";

/**
 * Skydive can execute commands on the host, so when it runs locally (the launcher sets
 * SKYDIVE_STRICT_LOCAL=1) the API only answers same-origin requests addressed to localhost.
 * This blocks drive-by requests from other websites (CSRF) and DNS-rebinding attacks.
 */
export function proxy(req: NextRequest) {
  if (process.env.SKYDIVE_STRICT_LOCAL !== "1") return NextResponse.next();

  const hostHeader = req.headers.get("host") ?? "";
  const host = hostHeader.replace(/:\d+$/, "").toLowerCase();
  if (host !== "localhost" && host !== "127.0.0.1" && host !== "[::1]") {
    return new NextResponse("Forbidden: Skydive only answers on localhost.", { status: 403 });
  }

  const site = req.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") {
    return new NextResponse("Forbidden: cross-site request.", { status: 403 });
  }

  const origin = req.headers.get("origin");
  if (origin && req.method !== "GET" && req.method !== "HEAD") {
    try {
      if (new URL(origin).host !== hostHeader) throw new Error("origin mismatch");
    } catch {
      return new NextResponse("Forbidden: bad origin.", { status: 403 });
    }
  }
  return NextResponse.next();
}

export const config = { matcher: ["/api/:path*"] };
