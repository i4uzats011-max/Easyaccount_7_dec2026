import { NextResponse, connection } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { sealLiveVouchersQuery } from "@/lib/realtime";
import { redisGet, redisSetEx } from "@/lib/redis-cache";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /api/accounting/live?tenantId=...
 * Lightweight ~1ms cross-user change fingerprint for local PostgreSQL & cloud deployments.
 * Detects whenever ANY user creates, edits, or deletes a Master (Entity, Ledger, Party,
 * Stock Item, Godown, Unit, Stock Group/Category) or Voucher so every other open browser
 * tab refreshes automatically without manual F5.
 */
export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = (url.searchParams.get("tenantId") || "").trim();
  if (!tenantId || !UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID is required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const cacheKey = `erp:live:${tenantId}`;
  const cachedSig = await redisGet(cacheKey);
  if (cachedSig !== null) {
    return NextResponse.json(
      { ok: true, sig: cachedSig },
      { headers: { "Cache-Control": "no-store", "X-Cache": "REDIS-HIT" } }
    );
  }

  const res = await db.execute(sql`
    SELECT
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX(created_at)::text,'') || ':' || COALESCE(SUM(hashtext(COALESCE(name,'') || '|' || COALESCE(gstin,''))::bigint),0)::text FROM entities WHERE tenant_id = ${tenantId}::uuid) || '|' ||
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX(created_at)::text,'') || ':' || COALESCE(SUM(hashtext(COALESCE(name,'') || '|' || COALESCE(sub_group,''))::bigint),0)::text FROM chart_of_accounts WHERE tenant_id = ${tenantId}::uuid) || '|' ||
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX(created_at)::text,'') || ':' || COALESCE(SUM(hashtext(COALESCE(name,'') || '|' || COALESCE(gstin,'') || '|' || COALESCE(country_of_residence,''))::bigint),0)::text FROM party_profiles WHERE tenant_id = ${tenantId}::uuid) || '|' ||
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX(created_at)::text,'') || ':' || COALESCE(SUM(hashtext(COALESCE(name,'') || '|' || COALESCE(unit,'') || '|' || COALESCE(extra_units,''))::bigint),0)::text FROM inventory_items WHERE tenant_id = ${tenantId}::uuid) || '|' ||
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX(created_at)::text,'') FROM godowns WHERE tenant_id = ${tenantId}::uuid) || '|' ||
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX(created_at)::text,'') FROM unit_masters WHERE tenant_id = ${tenantId}::uuid) || '|' ||
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX(created_at)::text,'') FROM stock_groups WHERE tenant_id = ${tenantId}::uuid) || '|' ||
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX(created_at)::text,'') FROM stock_categories WHERE tenant_id = ${tenantId}::uuid) || '|' ||
      (SELECT COUNT(*)::text || ':' || COALESCE(MAX(created_at)::text,'') || ':' || COUNT(*) FILTER (WHERE status = 'CANCELLED')::text || ':' || COALESCE(SUM(hashtext(COALESCE(total_amount::text,'') || '|' || COALESCE(eway_bill_no,'') || '|' || COALESCE(irn_no,'') || '|' || COALESCE(narration,'') || '|' || COALESCE(party_name,''))::bigint),0)::text FROM vouchers WHERE tenant_id = ${tenantId}::uuid) AS sig
  `);
  const sig = String((res.rows?.[0] as { sig?: string } | undefined)?.sig || "");
  await redisSetEx(cacheKey, 2, sig);
  return NextResponse.json(
    { ok: true, sig },
    { headers: { "Cache-Control": "no-store", "X-Cache": "DB-MISS" } }
  );
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => ({}))) as { tenantId?: string };
  if (!body.tenantId || !UUID_RE.test(body.tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID is required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const sealedQuery = await sealLiveVouchersQuery(body.tenantId, access.permissions.entityId);
  if (!sealedQuery) {
    return NextResponse.json(
      { error: "Neon Realtime is not configured in this environment." },
      { status: 503 }
    );
  }

  return NextResponse.json(sealedQuery, {
    headers: { "Cache-Control": "no-store" },
  });
}
