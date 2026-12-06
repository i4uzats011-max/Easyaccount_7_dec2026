import "server-only";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import * as schema from "./schema";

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
  });

if (!globalForPg.__neonPgPool) {
  pool.on("error", (err: Error) => {
    console.error("[pg pool error]", err.message);
  });
  globalForPg.__neonPgPool = pool;
}

export const db = drizzle(pool, { schema });
export * from "./schema";
