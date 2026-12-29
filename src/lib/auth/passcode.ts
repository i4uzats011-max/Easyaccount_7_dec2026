import crypto from "node:crypto";

export const PASSCODE_COOKIE_NAME = "ea_access_otp";
const PASSCODE_TTL_MS = 15 * 60 * 1000;

function getConfiguredPasscode(): string {
  return (process.env.AUTH_ACCESS_PASSCODE || "").trim();
}

function getSigningKey(): string {
  const base = process.env.NEON_AUTH_COOKIE_SECRET || "ea-local-passcode-fallback-key-32b";
  return `${base}::${getConfiguredPasscode()}`;
}

export function isPasscodeGateEnabled(): boolean {
  return getConfiguredPasscode().length > 0;
}

export function verifyPasscodeInput(candidate: string): boolean {
  const expected = getConfiguredPasscode();
  if (!expected) return true;
  const a = Buffer.from(String(candidate || "").trim(), "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function signExp(expMs: number): string {
  return crypto
    .createHmac("sha256", getSigningKey())
    .update(`otp:${expMs}`)
    .digest("hex")
    .slice(0, 32);
}

export function mintPasscodeCookieValue(nowMs = Date.now()): string {
  const expMs = nowMs + PASSCODE_TTL_MS;
  return `${expMs}.${signExp(expMs)}`;
}

export function parseCookieValue(cookieHeader: string, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

export function hasValidPasscodeCookie(cookieHeader: string, nowMs = Date.now()): boolean {
  if (!isPasscodeGateEnabled()) return true;
  const raw = parseCookieValue(cookieHeader, PASSCODE_COOKIE_NAME);
  if (!raw) return false;
  const parts = raw.split(".");
  if (parts.length !== 2) return false;
  const expMs = Number(parts[0]);
  if (!Number.isFinite(expMs) || expMs < nowMs) return false;
  const expectedSig = Buffer.from(signExp(expMs), "utf8");
  const actualSig = Buffer.from(parts[1], "utf8");
  if (expectedSig.length !== actualSig.length) return false;
  return crypto.timingSafeEqual(expectedSig, actualSig);
}

export function isRequestPasscodeAuthorized(req: Request): boolean {
  if (!isPasscodeGateEnabled()) return true;
  const headerCode = req.headers.get("x-access-passcode");
  if (headerCode && verifyPasscodeInput(headerCode)) return true;
  return hasValidPasscodeCookie(req.headers.get("cookie") || "");
}
