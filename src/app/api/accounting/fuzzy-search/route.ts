import { NextResponse, connection } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { redisGet, redisSetEx } from "@/lib/redis-cache";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Elasticsearch-Style Typo-Tolerant Search powered by PostgreSQL pg_trgm + GIN trigram indexes.
 * Searches Ledgers, Parties, Stock Items, and Vouchers in <5ms with zero extra JVM/RAM overhead.
 */
export async function GET(request: Request) {
  await connection();
  const t0 = Date.now();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId") || "";
  const entityId = url.searchParams.get("entityId") || "";
  const activeEntityId = url.searchParams.get("activeEntityId") || "";
  const includeSiblings = url.searchParams.get("includeSiblings") === "1";
  const q = (url.searchParams.get("q") || "").trim().slice(0, 100);
  if (!UUID_RE.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }
  if (q.length < 2) {
    return NextResponse.json({ ok: true, engine: "pg_trgm", q, latencyMs: 0, ledgers: [], parties: [], items: [], vouchers: [] });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  await ensureErpSchemaReady();

  const branchEntityId = access.permissions.entityId;
  const effectiveActiveEntityId =
    branchEntityId || (activeEntityId && activeEntityId !== "ALL" && UUID_RE.test(activeEntityId) ? activeEntityId : entityId && entityId !== "ALL" && UUID_RE.test(entityId) ? entityId : "");
  // Strict tenant isolation ALWAYS applies (tenant_id = $tenantId).
  // When includeSiblings=1 (and user is not locked to a single branch), search spans all companies inside THIS tenant only.
  const scopedEntityId =
    branchEntityId || (!includeSiblings && entityId && entityId !== "ALL" && UUID_RE.test(entityId) ? entityId : null);
  const qLower = q.toLowerCase();
  const qLike = `%${qLower}%`;
  const qCompact = qLower.replace(/[^a-z0-9]+/g, "");
  const qCompactLike = qCompact.length >= 2 ? `%${qCompact}%` : qLike;
  const fuzzyCacheKey = `erp:fuzzy2:${tenantId}:${scopedEntityId || "ALL"}:${effectiveActiveEntityId || "NONE"}:${qLower}`;
  const cachedFuzzy = await redisGet(fuzzyCacheKey);
  if (cachedFuzzy) {
    try {
      const parsed = JSON.parse(cachedFuzzy) as Record<string, unknown>;
      return NextResponse.json(
        { ...parsed, latencyMs: Date.now() - t0, cache: "REDIS-HIT" },
        { headers: { "X-Cache": "REDIS-HIT" } }
      );
    } catch {
      // fall through to DB
    }
  }

  try {
    const [ledRes, parRes, itmRes, vchRes] = await Promise.all([
      db.execute(sql`
        SELECT a.id, a.entity_id, e.company_code, a.name, a.gl_code, a.account_group, a.sub_group,
          GREATEST(
            similarity(lower(a.name), ${qLower}),
            similarity(lower(COALESCE(a.gl_code, '')), ${qLower}),
            CASE
              WHEN regexp_replace(lower(a.name), '[^a-z0-9]+', '', 'g') = ${qCompact} THEN 0.98
              WHEN regexp_replace(lower(a.name), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike} THEN 0.85
              WHEN lower(a.name) LIKE ${qLike} OR lower(COALESCE(a.gl_code, '')) LIKE ${qLike} THEN 0.78
              ELSE 0
            END
          )::float8 AS score
        FROM chart_of_accounts a
        LEFT JOIN entities e ON e.id = a.entity_id
        WHERE a.tenant_id = ${tenantId}::uuid
          ${scopedEntityId ? sql`AND a.entity_id = ${scopedEntityId}::uuid` : sql``}
          AND (
            lower(a.name) % ${qLower}
            OR lower(COALESCE(a.gl_code, '')) % ${qLower}
            OR lower(a.name) LIKE ${qLike}
            OR lower(COALESCE(a.gl_code, '')) LIKE ${qLike}
            OR (${qCompact.length >= 2} AND regexp_replace(lower(a.name), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})
            OR word_similarity(${qLower}, lower(a.name)) >= 0.42
          )
        ORDER BY score DESC, a.name ASC
        LIMIT 20
      `),
      db.execute(sql`
        SELECT p.id, p.entity_id, e.company_code, p.name, p.gstin, p.pan, p.party_type,
          GREATEST(
            similarity(lower(p.name), ${qLower}),
            similarity(lower(COALESCE(p.gstin, '')), ${qLower}),
            CASE
              WHEN regexp_replace(lower(p.name), '[^a-z0-9]+', '', 'g') = ${qCompact} THEN 0.98
              WHEN regexp_replace(lower(p.name), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike} THEN 0.85
              WHEN lower(p.name) LIKE ${qLike} OR lower(COALESCE(p.gstin, '')) LIKE ${qLike} THEN 0.78
              ELSE 0
            END
          )::float8 AS score
        FROM party_profiles p
        LEFT JOIN entities e ON e.id = p.entity_id
        WHERE p.tenant_id = ${tenantId}::uuid
          ${scopedEntityId ? sql`AND p.entity_id = ${scopedEntityId}::uuid` : sql``}
          AND (
            lower(p.name) % ${qLower}
            OR lower(COALESCE(p.gstin, '')) % ${qLower}
            OR lower(p.name) LIKE ${qLike}
            OR lower(COALESCE(p.gstin, '')) LIKE ${qLike}
            OR (${qCompact.length >= 2} AND regexp_replace(lower(p.name), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})
            OR word_similarity(${qLower}, lower(p.name)) >= 0.42
          )
        ORDER BY score DESC, p.name ASC
        LIMIT 20
      `),
      db.execute(sql`
        SELECT i.id, i.entity_id, e.company_code, i.name, i.sku, i.hsn_code, i.qty_on_hand::float8 AS qty, i.unit, i.gst_rate::text AS gst_rate,
          GREATEST(
            similarity(lower(i.name), ${qLower}),
            similarity(lower(COALESCE(i.hsn_code, '')), ${qLower}),
            CASE
              WHEN regexp_replace(lower(i.name), '[^a-z0-9]+', '', 'g') = ${qCompact} THEN 0.98
              WHEN regexp_replace(lower(i.name), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike} THEN 0.85
              WHEN lower(i.name) LIKE ${qLike} OR lower(COALESCE(i.hsn_code, '')) LIKE ${qLike} THEN 0.78
              ELSE 0
            END
          )::float8 AS score
        FROM inventory_items i
        LEFT JOIN entities e ON e.id = i.entity_id
        WHERE i.tenant_id = ${tenantId}::uuid
          ${scopedEntityId ? sql`AND i.entity_id = ${scopedEntityId}::uuid` : sql``}
          AND (
            lower(i.name) % ${qLower}
            OR lower(COALESCE(i.hsn_code, '')) % ${qLower}
            OR lower(i.name) LIKE ${qLike}
            OR lower(COALESCE(i.hsn_code, '')) LIKE ${qLike}
            OR (${qCompact.length >= 2} AND regexp_replace(lower(i.name), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})
            OR word_similarity(${qLower}, lower(i.name)) >= 0.42
          )
        ORDER BY score DESC, i.name ASC
        LIMIT 20
      `),
      db.execute(sql`
        SELECT v.id, v.entity_id, e.company_code, v.voucher_number, v.voucher_type, v.posting_date,
          v.party_name, v.total_amount::float8 AS total_amount, v.status,
          GREATEST(
            similarity(lower(COALESCE(v.voucher_number, '')), ${qLower}),
            similarity(lower(COALESCE(v.party_name, '')), ${qLower}),
            CASE
              WHEN regexp_replace(lower(COALESCE(v.party_name, '')), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike} THEN 0.85
              WHEN lower(COALESCE(v.voucher_number, '')) LIKE ${qLike} OR lower(COALESCE(v.party_name, '')) LIKE ${qLike} THEN 0.78
              ELSE 0
            END
          )::float8 AS score
        FROM vouchers v
        LEFT JOIN entities e ON e.id = v.entity_id
        WHERE v.tenant_id = ${tenantId}::uuid
          ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
          AND (
            lower(COALESCE(v.voucher_number, '')) % ${qLower}
            OR lower(COALESCE(v.party_name, '')) % ${qLower}
            OR lower(COALESCE(v.voucher_number, '')) LIKE ${qLike}
            OR lower(COALESCE(v.party_name, '')) LIKE ${qLike}
            OR (${qCompact.length >= 2} AND regexp_replace(lower(COALESCE(v.party_name, '')), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})
          )
        ORDER BY score DESC, v.posting_date DESC
        LIMIT 15
      `),
    ]);

    const fmtPct = (v: unknown) => Math.min(100, Math.round(Number(v || 0) * 100));
    const tagRow = (r: Record<string, unknown>) => ({
      ...r,
      scorePct: fmtPct(r.score),
      inActiveEntity: !effectiveActiveEntityId || String(r.entity_id || "") === effectiveActiveEntityId,
    });
    const payload = {
      ok: true,
      engine: "postgres_pg_trgm_gin",
      q,
      activeEntityId: effectiveActiveEntityId || null,
      latencyMs: Date.now() - t0,
      ledgers: ((ledRes.rows ?? []) as Array<Record<string, unknown>>).map(tagRow),
      parties: ((parRes.rows ?? []) as Array<Record<string, unknown>>).map(tagRow),
      items: ((itmRes.rows ?? []) as Array<Record<string, unknown>>).map(tagRow),
      vouchers: ((vchRes.rows ?? []) as Array<Record<string, unknown>>).map((r) => ({ ...r, scorePct: fmtPct(r.score) })),
    };
    await redisSetEx(fuzzyCacheKey, 5, JSON.stringify(payload));
    return NextResponse.json(payload, { headers: { "X-Cache": "DB-MISS" } });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : "Fuzzy search failed" },
      { status: 500 }
    );
  }
}
