import { auth } from "@/lib/auth/server";
import { isPasscodeGateEnabled, isRequestPasscodeAuthorized } from "@/lib/auth/passcode";

const HTTP_COOKIE_PREFIX = "http-neon-auth.";
const SECURE_COOKIE_PREFIX = "__Secure-neon-auth.";

type RouteContext = { params: Promise<{ path: string[] }> };
type AuthHandlerFn = (request: Request, context: RouteContext) => Promise<Response>;

function isPlainHttpNonLocal(req: Request): boolean {
  const proto = req.headers.get("x-forwarded-proto") || new URL(req.url).protocol.replace(":", "");
  const host = (req.headers.get("host") || "").split(":")[0];
  return proto !== "https" && host !== "localhost" && host !== "127.0.0.1";
}

function withTranslatedIncomingCookies(req: Request): Request {
  const rawCookie = req.headers.get("cookie") || "";
  if (!rawCookie.includes(HTTP_COOKIE_PREFIX)) return req;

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
  if (extra.length === 0) return req;

  const h = new Headers(req.headers);
  h.set("cookie", rawCookie ? `${rawCookie}; ${extra.join("; ")}` : extra.join("; "));
  return new Request(req.url, {
    method: req.method,
    headers: h,
    body: req.body,
    // @ts-expect-error Node fetch duplex option for streamed bodies
    duplex: req.body ? "half" : undefined,
  });
}

function mirrorSetCookiesForPlainHttp(res: Response): Response {
  const setCookies =
    typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  if (setCookies.length === 0) return res;

  const headers = new Headers(res.headers);
  let added = false;
  for (const sc of setCookies) {
    if (sc.startsWith(SECURE_COOKIE_PREFIX)) {
      const httpCookie = sc
        .replace(SECURE_COOKIE_PREFIX, HTTP_COOKIE_PREFIX)
        .replace(/;\s*Secure\b/gi, "");
      headers.append("set-cookie", httpCookie);
      added = true;
    }
  }
  if (!added) return res;

  return new Response(res.body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

const baseHandler = auth.handler();

function isPasscodeProtectedAuthPath(pathSegments: string[]): boolean {
  const joined = pathSegments.join("/").toLowerCase();
  return (
    joined.startsWith("sign-up") ||
    joined.startsWith("sign-in/email") ||
    joined.startsWith("sign-in/social") ||
    joined.startsWith("callback")
  );
}

function wrapMethod(fn: AuthHandlerFn): AuthHandlerFn {
  return async (req: Request, ctx: RouteContext) => {
    const resolved = await ctx.params;
    if (isPasscodeGateEnabled() && isPasscodeProtectedAuthPath(resolved.path || [])) {
      if (!isRequestPasscodeAuthorized(req)) {
        return new Response(
          JSON.stringify({
            error: "Access code required before sign-in or sign-up.",
            code: "PASSCODE_REQUIRED",
          }),
          { status: 403, headers: { "Content-Type": "application/json" } }
        );
      }
    }
    const plainHttp = isPlainHttpNonLocal(req);
    const forwardedReq = plainHttp ? withTranslatedIncomingCookies(req) : req;
    const res = await fn(forwardedReq, ctx);
    return plainHttp ? mirrorSetCookiesForPlainHttp(res) : res;
  };
}

export const GET = wrapMethod(baseHandler.GET as AuthHandlerFn);
export const POST = wrapMethod(baseHandler.POST as AuthHandlerFn);
export const PUT = wrapMethod(baseHandler.PUT as AuthHandlerFn);
export const DELETE = wrapMethod(baseHandler.DELETE as AuthHandlerFn);
export const PATCH = wrapMethod(baseHandler.PATCH as AuthHandlerFn);
