import crypto from "node:crypto";

const URL_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-";
const CROCKFORD_BASE32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/**
 * Generates a standard 26-character Crockford Base32 ULID (Universally Unique Lexicographically Sortable Identifier).
 * - First 10 chars = 48-bit millisecond timestamp (sorted chronologically -> ideal for PostgreSQL B-tree indexes at millions of invoices!)
 * - Last 16 chars = 80-bit cryptographically random payload (unguessable for public share URLs `/i/<ulid>`)
 * Zero external dependencies.
 */
export function generateUlid(timestampMs = Date.now()): string {
  let time = Math.max(0, Math.floor(timestampMs));
  const timeChars = new Array<string>(10);
  for (let i = 9; i >= 0; i--) {
    timeChars[i] = CROCKFORD_BASE32[time % 32];
    time = Math.floor(time / 32);
  }
  const randBytes = crypto.randomBytes(16);
  const randChars = new Array<string>(16);
  for (let i = 0; i < 16; i++) {
    randChars[i] = CROCKFORD_BASE32[randBytes[i] & 31];
  }
  return timeChars.join("") + randChars.join("");
}

/**
 * Cryptographically strong, URL-safe NanoID generator (kept for compact short-token compatibility).
 */
export function generateNanoId(size = 16): string {
  const bytes = crypto.randomBytes(size);
  let id = "";
  for (let i = 0; i < size; i++) {
    id += URL_ALPHABET[bytes[i] & 63];
  }
  return id;
}

/**
 * Accepts both ULIDs (26-char Crockford Base32) and NanoIDs (8–32 URL-safe chars).
 */
export function isValidNanoId(raw?: string | null): boolean {
  if (!raw) return false;
  return /^[A-Za-z0-9_-]{8,32}$/.test(raw.trim());
}

/**
 * Client-safe ULID preview generator (used before server persistence for live QR previews).
 */
export function generatePreviewNanoId(): string {
  let time = Date.now();
  const timeChars = new Array<string>(10);
  for (let i = 9; i >= 0; i--) {
    timeChars[i] = CROCKFORD_BASE32[time % 32];
    time = Math.floor(time / 32);
  }
  const arr = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === "function") {
    globalThis.crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < 16; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  let rand = "";
  for (let i = 0; i < 16; i++) rand += CROCKFORD_BASE32[arr[i] & 31];
  return timeChars.join("") + rand;
}
