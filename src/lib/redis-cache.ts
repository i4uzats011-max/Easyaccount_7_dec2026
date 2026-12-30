import "server-only";
import net from "node:net";

/**
 * Lightweight zero-dependency Redis RESP2 client for local hot caching (127.0.0.1:6379).
 * Strictly fail-open: if Redis is down, busy, or times out (>250ms), callers fall back
 * cleanly to PostgreSQL with zero request errors.
 */

function parseRedisTarget(): { host: string; port: number } {
  const raw = process.env.REDIS_URL || "redis://127.0.0.1:6379";
  try {
    const u = new URL(raw);
    return {
      host: u.hostname || "127.0.0.1",
      port: Number(u.port || 6379) || 6379,
    };
  } catch {
    return { host: "127.0.0.1", port: 6379 };
  }
}

function encodeResp(args: string[]): Buffer {
  const parts: Buffer[] = [Buffer.from(`*${args.length}\r\n`)];
  for (const arg of args) {
    const b = Buffer.from(arg, "utf8");
    parts.push(Buffer.from(`$${b.length}\r\n`));
    parts.push(b);
    parts.push(Buffer.from("\r\n"));
  }
  return Buffer.concat(parts);
}

function sendRedisCommand(args: string[], timeoutMs = 250): Promise<string | null> {
  if (process.env.DISABLE_REDIS_CACHE === "1") return Promise.resolve(null);
  const { host, port } = parseRedisTarget();
  return new Promise((resolve) => {
    let settled = false;
    let buf = Buffer.alloc(0);
    const finish = (val: string | null) => {
      if (settled) return;
      settled = true;
      try {
        sock.destroy();
      } catch {
        // ignore
      }
      resolve(val);
    };

    const sock = net.createConnection({ host, port });
    const timer = setTimeout(() => finish(null), timeoutMs);

    sock.once("error", () => {
      clearTimeout(timer);
      finish(null);
    });
    sock.once("connect", () => {
      sock.write(encodeResp(args));
    });
    sock.on("data", (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      const text = buf.toString("utf8");
      if (text.startsWith("+") || text.startsWith("-") || text.startsWith(":")) {
        if (text.includes("\r\n")) {
          clearTimeout(timer);
          if (text.startsWith("-")) finish(null);
          else finish(text.slice(1, text.indexOf("\r\n")));
        }
        return;
      }
      if (text.startsWith("$")) {
        const nl = text.indexOf("\r\n");
        if (nl < 0) return;
        const byteLen = Number(text.slice(1, nl));
        if (!Number.isFinite(byteLen) || byteLen < 0) {
          clearTimeout(timer);
          finish(null);
          return;
        }
        const payloadStart = nl + 2;
        if (buf.length >= payloadStart + byteLen + 2) {
          clearTimeout(timer);
          finish(buf.subarray(payloadStart, payloadStart + byteLen).toString("utf8"));
        }
      }
    });
    sock.once("end", () => {
      clearTimeout(timer);
      finish(null);
    });
  });
}

export async function redisGet(key: string): Promise<string | null> {
  return sendRedisCommand(["GET", key]);
}

export async function redisSetEx(key: string, ttlSec: number, value: string): Promise<boolean> {
  const safeTtl = Math.max(1, Math.floor(ttlSec));
  const res = await sendRedisCommand(["SETEX", key, String(safeTtl), value]);
  return res === "OK";
}

export async function redisDel(key: string): Promise<void> {
  await sendRedisCommand(["DEL", key]);
}

export async function redisPing(): Promise<boolean> {
  const res = await sendRedisCommand(["PING"], 200);
  return res === "PONG";
}
