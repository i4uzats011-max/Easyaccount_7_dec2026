import { NextResponse, connection } from "next/server";
import {
  PASSCODE_COOKIE_NAME,
  hasValidPasscodeCookie,
  isPasscodeGateEnabled,
  mintPasscodeCookieValue,
  verifyPasscodeInput,
} from "@/lib/auth/passcode";

const ATTEMPT_WINDOW_MS = 5 * 60 * 1000;
const MAX_ATTEMPTS = 10;
const attemptsByIp = new Map<string, { count: number; resetAt: number }>();

function getClientIp(req: Request): string {
  return (
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("x-real-ip")?.trim() ||
    "local"
  );
}

function isHttpsRequest(req: Request): boolean {
  const proto = req.headers.get("x-forwarded-proto") || new URL(req.url).protocol.replace(":", "");
  return proto === "https";
}

export async function GET(request: Request) {
  await connection();
  const required = isPasscodeGateEnabled();
  const verified = required ? hasValidPasscodeCookie(request.headers.get("cookie") || "") : true;
  return NextResponse.json({ required, verified });
}

export async function POST(request: Request) {
  await connection();
  if (!isPasscodeGateEnabled()) {
    return NextResponse.json({ ok: true, required: false, verified: true });
  }

  const ip = getClientIp(request);
  const now = Date.now();
  const bucket = attemptsByIp.get(ip);
  if (bucket && bucket.resetAt > now && bucket.count >= MAX_ATTEMPTS) {
    return NextResponse.json(
      { ok: false, error: "Too many incorrect attempts. Please wait 5 minutes." },
      { status: 429 }
    );
  }

  const body = await request.json().catch(() => ({}));
  const code = typeof body?.code === "string" ? body.code : "";
  if (!verifyPasscodeInput(code)) {
    if (!bucket || bucket.resetAt <= now) {
      attemptsByIp.set(ip, { count: 1, resetAt: now + ATTEMPT_WINDOW_MS });
    } else {
      bucket.count += 1;
    }
    return NextResponse.json(
      { ok: false, error: "Invalid access code. Authorization required." },
      { status: 403 }
    );
  }

  attemptsByIp.delete(ip);
  const token = mintPasscodeCookieValue(now);
  const res = NextResponse.json({ ok: true, required: true, verified: true });
  res.cookies.set(PASSCODE_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: isHttpsRequest(request),
    path: "/",
    maxAge: 900,
  });
  return res;
}
