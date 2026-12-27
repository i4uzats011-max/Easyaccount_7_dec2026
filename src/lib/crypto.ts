import "server-only";
import crypto from "crypto";

function getKey(): Buffer {
  const raw =
    process.env.NEON_AUTH_COOKIE_SECRET ||
    process.env.DATABASE_URL ||
    "finledger-dev-encryption-key-32b";
  return crypto.createHash("sha256").update(raw).digest();
}

export function encryptSecret(plain: string): string {
  if (!plain) return "";
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", getKey(), iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString("base64url")}.${tag.toString("base64url")}.${enc.toString("base64url")}`;
}

export function decryptSecret(payload: string | null | undefined): string {
  if (!payload || !payload.includes(".")) return "";
  try {
    const [ivB64, tagB64, dataB64] = payload.split(".");
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      getKey(),
      Buffer.from(ivB64, "base64url")
    );
    decipher.setAuthTag(Buffer.from(tagB64, "base64url"));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64url")),
      decipher.final(),
    ]);
    return dec.toString("utf8");
  } catch {
    return "";
  }
}

/** Decrypts AES-256-GCM payloads; falls back to returning legacy plaintext tokens unchanged. */
export function decryptSecretOrLegacy(payload: string | null | undefined): string {
  if (!payload) return "";
  const dec = decryptSecret(payload);
  if (dec) return dec;
  const parts = payload.split(".");
  if (
    parts.length === 3 &&
    parts[0].length === 16 &&
    parts[1].length === 22 &&
    parts.every((p) => /^[A-Za-z0-9_-]+$/.test(p))
  ) {
    return "";
  }
  return payload;
}

export function maskSecret(value: string): string {
  if (!value) return "";
  if (value.length <= 6) return "••••••";
  return `${value.slice(0, 4)}••••${value.slice(-3)}`;
}
