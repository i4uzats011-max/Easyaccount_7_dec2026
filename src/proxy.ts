import { NextRequest, NextResponse } from "next/server";
import { auth } from "@/lib/auth/server";
import { applySecurityHeaders, inspectSecurityGuard } from "@/lib/security-guard";

const HTTP_COOKIE_PREFIX = "http-neon-auth.";
const SECURE_COOKIE_PREFIX = "__Secure-neon-auth.";

const baseMiddleware = auth.middleware({
  loginUrl: "/auth/sign-in",
  publicRoutes: [
    "/",
    "/guide",
    "/robots.txt",
    "/sitemap.xml",
    "/api/ml/academy-qa",
    "/api/health",
    "/developer",
    "/api/developer/portal",
    "/utilities/boe-json",
    "/utilities/tds-working",
    "/utilities/tally-xml",
    "/api/public/boe-eway-json",
    "/api/public/tds-working",
    "/api/public/tally-master-parse",
    "/api/public/invoice",
    "/i",
    "/api/gst/distance",
  ],
});

export default async function proxy(req: NextRequest) {
  const pathname = req.nextUrl.pathname;

  // Run defensive anti-bot, anti-scraping, scanner, CSRF & rate-limit guard first
  const blocked = inspectSecurityGuard(req);
  if (blocked) return blocked;

  if (pathname === "/robots.txt" || pathname === "/sitemap.xml") {
    return applySecurityHeaders(NextResponse.next(), pathname);
  }
  if (pathname.startsWith("/i/") || pathname.startsWith("/api/public/invoice/")) {
    return applySecurityHeaders(NextResponse.next(), pathname);
  }
  const proto = req.headers.get("x-forwarded-proto") || req.nextUrl.protocol.replace(":", "");
  const host = (req.headers.get("host") || req.nextUrl.hostname || "").split(":")[0];
  const isPlainHttp = proto !== "https" && host !== "localhost" && host !== "127.0.0.1";

  const rawCookie = req.headers.get("cookie") || "";
  if (!isPlainHttp || !rawCookie.includes(HTTP_COOKIE_PREFIX)) {
    const res = await baseMiddleware(req);
    // For API endpoints, return clean JSON 401 instead of HTML login redirect (better REST & anti-bot behavior)
    if (pathname.startsWith("/api/") && res.status >= 300 && res.status < 400) {
      return applySecurityHeaders(
        NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
        pathname
      );
    }
    return applySecurityHeaders(res, pathname);
  }

  const extra: string[] = [];
  for (const part of rawCookie.split(";")) {
    const trimmed = part.trim();
    if (trimmed.startsWith(HTTP_COOKIE_PREFIX)) {
      const rest = trimmed.slice(HTTP_COOKIE_PREFIX.length);
      const secureName = `${SECURE_COOKIE_PREFIX}${rest.split("=")[0]}`;
      if (!rawCookie.includes(`${secureName}=`)) {
        extra.push(`${SECURE_COOKIE_PREFIX}${rest}`);
      }
    }
  }

  if (extra.length === 0) {
    const res = await baseMiddleware(req);
    if (pathname.startsWith("/api/") && res.status >= 300 && res.status < 400) {
      return applySecurityHeaders(
        NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
        pathname
      );
    }
    return applySecurityHeaders(res, pathname);
  }

  const patchedHeaders = new Headers(req.headers);
  patchedHeaders.set("cookie", rawCookie ? `${rawCookie}; ${extra.join("; ")}` : extra.join("; "));
  const patchedReq = new NextRequest(req.url, { headers: patchedHeaders });

  const mwRes = await baseMiddleware(patchedReq);
  if (mwRes.status >= 300 && mwRes.status < 400) {
    if (pathname.startsWith("/api/")) {
      return applySecurityHeaders(
        NextResponse.json({ error: "Unauthorized" }, { status: 401 }),
        pathname
      );
    }
    return applySecurityHeaders(mwRes, pathname);
  }

  // Forward patched cookie header down to Server Components & Route Handlers
  const nextRes = NextResponse.next({ request: { headers: patchedHeaders } });
  const mwSetCookies =
    typeof mwRes.headers.getSetCookie === "function" ? mwRes.headers.getSetCookie() : [];
  for (const sc of mwSetCookies) {
    if (sc.startsWith(SECURE_COOKIE_PREFIX)) {
      nextRes.headers.append(
        "set-cookie",
        sc.replace(SECURE_COOKIE_PREFIX, HTTP_COOKIE_PREFIX).replace(/;\s*Secure\b/gi, "")
      );
    } else {
      nextRes.headers.append("set-cookie", sc);
    }
  }
  return applySecurityHeaders(nextRes, pathname);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
