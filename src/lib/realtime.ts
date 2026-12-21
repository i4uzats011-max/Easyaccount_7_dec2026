import "server-only";
import { createRealtime } from "@neon/realtime/server";
import { drizzleAdapter } from "@neon/realtime-drizzle";
import { desc, eq, getTableColumns } from "drizzle-orm";
import { db, vouchers } from "@/db";

function getDbNameFromUrl(): string {
  try {
    const u = new URL(process.env.DATABASE_URL ?? "");
    const name = u.pathname.replace(/^\//, "");
    return name || "neondb";
  } catch {
    return "neondb";
  }
}

let cachedRealtime: ReturnType<typeof createRealtime> | null = null;
let cachedSecret: string | undefined;

export function getRealtime() {
  const secret = process.env.NEON_REALTIME_SECRET?.trim();
  if (!secret) return null;
  if (!cachedRealtime || cachedSecret !== secret) {
    cachedRealtime = createRealtime({
      secret,
      db: getDbNameFromUrl(),
      adapter: drizzleAdapter(),
    });
    cachedSecret = secret;
  }
  return cachedRealtime;
}

export function liveVouchersQuery(tenantId: string) {
  return db
    .select(getTableColumns(vouchers))
    .from(vouchers)
    .where(eq(vouchers.tenant_id, tenantId))
    .orderBy(desc(vouchers.created_at))
    .limit(50);
}

export async function sealLiveVouchersQuery(tenantId: string) {
  try {
    const rt = getRealtime();
    if (!rt) return null;
    return await rt.seal({
      query: liveVouchersQuery(tenantId),
    });
  } catch (err) {
    console.warn("[realtime] Skipping live query seal:", err instanceof Error ? err.message : err);
    return null;
  }
}
