import { NextResponse, type NextRequest } from "next/server";

interface RateBucket {
  count: number;
  resetAt: number;
}

const MAX_BUCKETS = 12_000;
const rateBuckets = new Map<string, RateBucket>();
const loginFailures = new Map<string, { count: number; lockUntil: number }>();

const BAD_SCANNER_UA_RX =
  /(sqlmap|nikto|nmap|masscan|zgrab|gobuster|dirbuster|wfuzz|hydra|acunetix|nessus|openvas|arachni|w3af|havij|scrapy|httrack|libwww-perl|python-mechanize|burpcollaborator|nuclei|jaeles|dalfox|commix|wpscan)/i;

const BULK_SCRAPER_API_UA_RX =
  /(ahrefsbot|semrushbot|mj12bot|dotbot|bytespider|ccbot|gptbot|claudebot|anthropic-ai|perplexitybot|dataforseobot|amazonbot|bingpreview|phantomjs|slimerjs)/i;

const SCANNER_PATH_RX =
  /(\/\.(env|git|hg|svn|htaccess|htpasswd|aws|ssh)|\/wp-(admin|login|content|includes)|\/xmlrpc\.php|\/phpmyadmin|\/pma\b|\/adminer|\/cgi-bin\/|\/vendor\/phpunit|\/actuator\/env|\/solr\/admin|\/\.well-known\/security\.php|\.(bak|sql|swp|old|tar\.gz|zip)$)/i;

const EXPLOIT_QUERY_RX =
  /(\.\.[/\\]|%2e%2e|%252e|union\s+(all\s+)?select|information_schema|waitfor\s+delay|benchmark\s*\(|sleep\s*\(\s*\d+\s*\)|<\s*script\b|javascript\s*:|onerror\s*=|onload\s*=|;\s*drop\s+table|\$\{jndi:)/i;

function cleanupMap(map: Map<string, RateBucket>, now: number) {
  if (map.size < MAX_BUCKETS) return;
  for (const [k, v] of map) {
    if (v.resetAt <= now) map.delete(k);
    if (map.size < MAX_BUCKETS * 0.75) break;
  }
  if (map.size >= MAX_BUCKETS) {
    const drop = Math.floor(MAX_BUCKETS * 0.25);
    let i = 0;
    for (const k of map.keys()) {
      map.delete(k);
      if (++i >= drop) break;
    }
  }
}

export function getClientIp(req: Request | NextRequest): string {
  // Prefer X-Real-IP (overwritten by Nginx to $remote_addr) so spoofed X-Forwarded-For cannot bypass rate limits
  const realIp = req.headers.get("x-real-ip");
  if (realIp) return realIp.trim().slice(0, 64);
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
    const last = parts[parts.length - 1];
    if (last) return last.slice(0, 64);
  }
  return "unknown";
}

export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number
): { allowed: boolean; remaining: number; retryAfterSec: number } {
  const now = Date.now();
  cleanupMap(rateBuckets, now);
  const existing = rateBuckets.get(key);
  if (!existing || existing.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, remaining: limit - 1, retryAfterSec: Math.ceil(windowMs / 1000) };
  }
  existing.count += 1;
  const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
  if (existing.count > limit) {
    return { allowed: false, remaining: 0, retryAfterSec };
  }
  return { allowed: true, remaining: Math.max(0, limit - existing.count), retryAfterSec };
}

export function checkLoginLockout(key: string): { locked: boolean; retryAfterSec: number } {
  const now = Date.now();
  const rec = loginFailures.get(key);
  if (!rec) return { locked: false, retryAfterSec: 0 };
  if (rec.lockUntil > now) {
    return { locked: true, retryAfterSec: Math.ceil((rec.lockUntil - now) / 1000) };
  }
  if (rec.lockUntil > 0 && rec.lockUntil <= now) {
    loginFailures.delete(key);
  }
  return { locked: false, retryAfterSec: 0 };
}

export function recordLoginFailure(key: string, maxFailures = 5, lockMs = 15 * 60_000): void {
  const now = Date.now();
  if (loginFailures.size > 5000) {
    for (const [k, v] of loginFailures) {
      if (v.lockUntil && v.lockUntil <= now) loginFailures.delete(k);
    }
  }
  if (loginFailures.size >= 10_000) {
    let dropped = 0;
    for (const k of loginFailures.keys()) {
      loginFailures.delete(k);
      if (++dropped >= 2500) break;
    }
  }
  const rec = loginFailures.get(key) ?? { count: 0, lockUntil: 0 };
  rec.count += 1;
  if (rec.count >= maxFailures) {
    rec.lockUntil = now + lockMs;
  }
  loginFailures.set(key, rec);
}

export function clearLoginFailures(key: string): void {
  loginFailures.delete(key);
}

export function applySecurityHeaders(res: NextResponse, pathname: string): NextResponse {
  res.headers.set("X-Frame-Options", "DENY");
  res.headers.set("X-Content-Type-Options", "nosniff");
  res.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.headers.set("X-DNS-Prefetch-Control", "off");
  res.headers.set("X-Permitted-Cross-Domain-Policies", "none");
  res.headers.set("Cross-Origin-Opener-Policy", "same-origin");
  if (pathname.startsWith("/api/") || pathname.startsWith("/developer") || pathname.startsWith("/i/")) {
    res.headers.set("X-Robots-Tag", "noindex, nofollow, noarchive, nosnippet");
  }
  return res;
}

export function inspectSecurityGuard(req: NextRequest): NextResponse | null {
  const pathname = req.nextUrl.pathname;
  const search = req.nextUrl.search || "";
  const ua = req.headers.get("user-agent") || "";
  const ip = getClientIp(req);
  const method = req.method.toUpperCase();

  // Always allow internal loopback health check
  if (pathname === "/api/health" && (ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1")) {
    return null;
  }

  // 1. Block known exploit scanners & vulnerability probes
  if (SCANNER_PATH_RX.test(pathname)) {
    return applySecurityHeaders(
      new NextResponse("Not Found", { status: 404, headers: { "Content-Type": "text/plain" } }),
      pathname
    );
  }
  if (BAD_SCANNER_UA_RX.test(ua)) {
    return applySecurityHeaders(
      NextResponse.json({ error: "Access blocked by security policy" }, { status: 403 }),
      pathname
    );
  }

  // 2. Block aggressive SEO / AI crawlers from hitting APIs, app pages, or shared invoices
  if (
    BULK_SCRAPER_API_UA_RX.test(ua) &&
    (pathname.startsWith("/api/") || pathname.startsWith("/i/") || pathname.startsWith("/developer"))
  ) {
    return applySecurityHeaders(
      NextResponse.json({ error: "Automated scraping is prohibited" }, { status: 403 }),
      pathname
    );
  }

  // 3. Block obvious SQLi / XSS / path traversal probes in URL or query string
  // Normalize form-encoded '+' -> space, up to 2 decode passes (catches %2520 / %252e), and inline SQL comments /**/
  let decodedProbe = `${pathname}${search}`;
  try {
    decodedProbe = decodeURIComponent(decodedProbe);
    if (decodedProbe.includes("%")) {
      try {
        decodedProbe = decodeURIComponent(decodedProbe);
      } catch {
        // Ignore partial percent sequences on second pass (e.g. legitimate literal '%')
      }
    }
  } catch {
    return applySecurityHeaders(
      NextResponse.json({ error: "Malformed request URI" }, { status: 400 }),
      pathname
    );
  }
  const normalizedProbe = decodedProbe.replace(/\+/g, " ").replace(/\/\*[\s\S]*?\*\//g, " ");
  if (EXPLOIT_QUERY_RX.test(decodedProbe) || EXPLOIT_QUERY_RX.test(normalizedProbe)) {
    return applySecurityHeaders(
      NextResponse.json({ error: "Blocked suspicious request payload" }, { status: 403 }),
      pathname
    );
  }

  // 4. CSRF Origin verification for browser state-changing API calls
  if (
    pathname.startsWith("/api/") &&
    (method === "POST" || method === "PUT" || method === "PATCH" || method === "DELETE")
  ) {
    const origin = req.headers.get("origin");
    const host = (req.headers.get("x-forwarded-host") || req.headers.get("host") || "").split(",")[0]?.trim();
    if (origin && host) {
      try {
        const originHost = new URL(origin).host;
        if (!originHost || originHost.toLowerCase() !== host.toLowerCase()) {
          return applySecurityHeaders(
            NextResponse.json({ error: "Cross-origin request rejected (CSRF guard)" }, { status: 403 }),
            pathname
          );
        }
      } catch {
        return applySecurityHeaders(
          NextResponse.json({ error: "Invalid Origin header" }, { status: 403 }),
          pathname
        );
      }
    }
  }

  // 5. Tiered per-IP sliding window rate limiting
  if (pathname.startsWith("/api/")) {
    let bucket = "api_std";
    let limit = 240;
    let windowMs = 60_000;

    if (pathname.startsWith("/api/auth/") || pathname === "/api/developer/portal") {
      if (method === "POST") {
        bucket = "auth_post";
        limit = 20;
        windowMs = 5 * 60_000;
      } else {
        bucket = "auth_get";
        limit = 90;
        windowMs = 60_000;
      }
    } else if (pathname.startsWith("/api/public/") || pathname === "/api/gst/distance" || pathname === "/api/ml/academy-qa") {
      bucket = "public_api";
      limit = 45;
      windowMs = 60_000;
    } else if (
      pathname.startsWith("/api/ai/") ||
      pathname.startsWith("/api/ml/") ||
      pathname === "/api/accounting/container-import" ||
      pathname === "/api/accounting/xml-import" ||
      pathname === "/api/gst/lookup"
    ) {
      bucket = "heavy_api";
      limit = 45;
      windowMs = 60_000;
    }

    const rl = checkRateLimit(`${bucket}:${ip}`, limit, windowMs);
    if (!rl.allowed) {
      return applySecurityHeaders(
        NextResponse.json(
          { error: "Too many requests. Please slow down and try again shortly." },
          {
            status: 429,
            headers: {
              "Retry-After": String(rl.retryAfterSec),
              "X-RateLimit-Limit": String(limit),
              "X-RateLimit-Remaining": "0",
            },
          }
        ),
        pathname
      );
    }
  }

  return null;
}
