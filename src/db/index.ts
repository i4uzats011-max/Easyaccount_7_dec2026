import "server-only";
import dns from "node:dns";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

try {
  dns.setDefaultResultOrder("ipv4first");
} catch {
  // Ignore on runtimes without dns.setDefaultResultOrder
}

const connectionString = (process.env.DATABASE_URL ?? "").replace(
  "sslmode=require",
  "sslmode=verify-full"
);

const globalForPg = globalThis as unknown as {
  __neonPgPool?: Pool;
};

export const pool =
  globalForPg.__neonPgPool ??
  new Pool({
    connectionString,
    max: 10,
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    connectionTimeoutMillis: 15_000,
    idleTimeoutMillis: 30_000,
  });

if (!globalForPg.__neonPgPool) {
  pool.on("error", (err: Error) => {
    console.error("[pg pool error]", err.message);
  });
  globalForPg.__neonPgPool = pool;
}

export const db = drizzle(pool, { schema });
export * from "./schema";
