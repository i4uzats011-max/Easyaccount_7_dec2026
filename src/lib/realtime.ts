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

export const realtime = createRealtime({
  secret: process.env.NEON_REALTIME_SECRET || "build-placeholder-realtime-secret-key",
  db: getDbNameFromUrl(),
  adapter: drizzleAdapter(),
});

export function liveVouchersQuery(tenantId: string) {
  return db
    .select(getTableColumns(vouchers))
    .from(vouchers)
    .where(eq(vouchers.tenant_id, tenantId))
    .orderBy(desc(vouchers.created_at))
    .limit(50);
}
