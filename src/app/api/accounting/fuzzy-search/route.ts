import { NextResponse, connection } from "next/server";
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { resolveDidYouMean } from "@/lib/fuzzy-match";
import { redisGet, redisSetEx } from "@/lib/redis-cache";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function buildPhoneticWordMatchSql(colExpr: SQL, tokens: string[]): SQL | null {
  if (tokens.length === 0) return null;
  const checks = tokens.map((tok) => {
    const maxDist = tok.length >= 6 ? 2 : 1;
    const tokLike = `%${tok}%`;
    const isAlpha = /[a-z]/.test(tok);
    const wordCond = isAlpha
      ? sql`(_w LIKE ${tokLike} OR (length(_w) >= 3 AND dmetaphone(_w) <> '' AND dmetaphone(_w) = dmetaphone(${tok})) OR (abs(length(_w) - ${tok.length}) <= ${maxDist} AND levenshtein(left(_w, 24), left(${tok}, 24)) <= ${maxDist}))`
      : sql`(_w LIKE ${tokLike} OR (abs(length(_w) - ${tok.length}) <= ${maxDist} AND levenshtein(left(_w, 24), left(${tok}, 24)) <= ${maxDist}))`;
    return sql`EXISTS (SELECT 1 FROM unnest(regexp_split_to_array(lower(${colExpr}), '[^a-z0-9]+')) AS _w WHERE length(_w) >= 2 AND ${wordCond})`;
  });
  return sql.join(checks, sql` OR `);
}

function buildTokenHitScoreSql(colExpr: SQL, tokens: string[]): SQL {
  if (tokens.length === 0) return sql`0`;
  const parts = tokens.map((tok) => {
    const maxDist = tok.length >= 6 ? 2 : 1;
    const tokLike = `%${tok}%`;
    const isAlpha = /[a-z]/.test(tok);
    const wordCond = isAlpha
      ? sql`(_w LIKE ${tokLike} OR (length(_w) >= 3 AND dmetaphone(_w) <> '' AND dmetaphone(_w) = dmetaphone(${tok})) OR (abs(length(_w) - ${tok.length}) <= ${maxDist} AND levenshtein(left(_w, 24), left(${tok}, 24)) <= ${maxDist}))`
      : sql`(_w LIKE ${tokLike} OR (abs(length(_w) - ${tok.length}) <= ${maxDist} AND levenshtein(left(_w, 24), left(${tok}, 24)) <= ${maxDist}))`;
    return sql`(CASE WHEN EXISTS (SELECT 1 FROM unnest(regexp_split_to_array(lower(${colExpr}), '[^a-z0-9]+')) AS _w WHERE length(_w) >= 2 AND ${wordCond}) THEN 1 ELSE 0 END)`;
  });
  return sql`(${sql.join(parts, sql` + `)})::float8 / ${tokens.length}`;
}

/**
 * Elasticsearch-Style Hybrid Typo-Tolerant Search powered by PostgreSQL:
 * pg_trgm (GIN trigram indexes) + fuzzystrmatch (Double Metaphone + Levenshtein) + compact space-insensitive ranking.
 * Searches Ledgers, Parties, Stock Items, and Vouchers with zero extra JVM/RAM overhead + Did-You-Mean spelling suggestions.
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
  if (q.length < 1) {
    return NextResponse.json({
      ok: true,
      engine: "postgres_es_hybrid",
      q,
      didYouMean: null,
      didYouMeanLedger: null,
      didYouMeanParty: null,
      didYouMeanItem: null,
      latencyMs: 0,
      ledgers: [],
      parties: [],
      items: [],
      vouchers: [],
    });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  await ensureErpSchemaReady();

  const branchEntityId = access.permissions.entityId;
  const effectiveActiveEntityId =
    branchEntityId ||
    (activeEntityId && activeEntityId !== "ALL" && UUID_RE.test(activeEntityId)
      ? activeEntityId
      : entityId && entityId !== "ALL" && UUID_RE.test(entityId)
        ? entityId
        : "");
  const scopedEntityId =
    branchEntityId || (!includeSiblings && entityId && entityId !== "ALL" && UUID_RE.test(entityId) ? entityId : null);
  const qLower = q.toLowerCase();
  const qLike = `%${qLower}%`;
  const qCompact = qLower.replace(/[^a-z0-9]+/g, "");
  const qCompactLike = qCompact.length >= 2 ? `%${qCompact}%` : qLike;
  const qTokens = qLower
    .split(/[^a-z0-9]+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 3)
    .slice(0, 4);

  const fuzzyCacheKey = `erp:fuzzy3:${tenantId}:${scopedEntityId || "ALL"}:${effectiveActiveEntityId || "NONE"}:${qLower}`;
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

  const ledPhon = buildPhoneticWordMatchSql(sql`a.name`, qTokens);
  const parPhon = buildPhoneticWordMatchSql(sql`p.name`, qTokens);
  const itmPhon = buildPhoneticWordMatchSql(sql`i.name`, qTokens);
  const vchPhon = buildPhoneticWordMatchSql(sql`COALESCE(v.party_name, '')`, qTokens);
  const vchItemPhon = buildPhoneticWordMatchSql(sql`COALESCE(vil.item_name, '')`, qTokens);
  const ledTokScore = buildTokenHitScoreSql(sql`a.name`, qTokens);
  const parTokScore = buildTokenHitScoreSql(sql`p.name`, qTokens);
  const itmTokScore = buildTokenHitScoreSql(sql`i.name`, qTokens);

  try {
    const [ledRes, parRes, itmRes, vchRes] = await Promise.all([
      db.execute(sql`
        SELECT a.id, a.entity_id, e.company_code, a.name, a.gl_code, a.account_group, a.sub_group, a.parent_group_name,
          GREATEST(
            similarity(lower(a.name), ${qLower}),
            word_similarity(${qLower}, lower(a.name)) * 0.92,
            similarity(lower(COALESCE(a.gl_code, '')), ${qLower}),
            ${ledTokScore} * 0.72,
            CASE
              WHEN regexp_replace(lower(a.name), '[^a-z0-9]+', '', 'g') = ${qCompact} THEN 0.98
              WHEN regexp_replace(lower(a.name), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike} THEN 0.86
              WHEN lower(a.name) LIKE ${qLike} OR lower(COALESCE(a.gl_code, '')) LIKE ${qLike} THEN 0.80
              ELSE 0
            END
          )::float8 AS score
        FROM chart_of_accounts a
        LEFT JOIN entities e ON e.id = a.entity_id
        WHERE a.tenant_id = ${tenantId}::uuid
          ${scopedEntityId ? sql`AND a.entity_id = ${scopedEntityId}::uuid` : sql``}
          AND (
            a.name ILIKE ${qLike}
            OR COALESCE(a.gl_code, '') ILIKE ${qLike}
            OR a.name % ${qLower}
            OR COALESCE(a.gl_code, '') % ${qLower}
            OR (${qCompact.length >= 2} AND regexp_replace(lower(a.name), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})
            OR (${qLower.length >= 2} AND word_similarity(${qLower}, lower(a.name)) >= 0.28)
            ${ledPhon ? sql`OR (${ledPhon})` : sql``}
          )
        ORDER BY
          ${effectiveActiveEntityId ? sql`CASE WHEN a.entity_id = ${effectiveActiveEntityId}::uuid THEN 0 ELSE 1 END,` : sql``}
          score DESC,
          a.name ASC
        LIMIT 80
      `),
      db.execute(sql`
        SELECT p.id, p.entity_id, e.company_code, p.name, p.gstin, p.pan, p.party_type,
          GREATEST(
            similarity(lower(p.name), ${qLower}),
            word_similarity(${qLower}, lower(p.name)) * 0.92,
            similarity(lower(COALESCE(p.gstin, '')), ${qLower}),
            ${parTokScore} * 0.72,
            CASE
              WHEN regexp_replace(lower(p.name), '[^a-z0-9]+', '', 'g') = ${qCompact} THEN 0.98
              WHEN regexp_replace(lower(p.name), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike} THEN 0.86
              WHEN lower(p.name) LIKE ${qLike} OR lower(COALESCE(p.gstin, '')) LIKE ${qLike} THEN 0.80
              ELSE 0
            END
          )::float8 AS score
        FROM party_profiles p
        LEFT JOIN entities e ON e.id = p.entity_id
        WHERE p.tenant_id = ${tenantId}::uuid
          ${scopedEntityId ? sql`AND p.entity_id = ${scopedEntityId}::uuid` : sql``}
          AND (
            p.name ILIKE ${qLike}
            OR COALESCE(p.gstin, '') ILIKE ${qLike}
            OR p.name % ${qLower}
            OR COALESCE(p.gstin, '') % ${qLower}
            OR (${qCompact.length >= 2} AND regexp_replace(lower(p.name), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})
            OR (${qLower.length >= 2} AND word_similarity(${qLower}, lower(p.name)) >= 0.28)
            ${parPhon ? sql`OR (${parPhon})` : sql``}
          )
        ORDER BY
          ${effectiveActiveEntityId ? sql`CASE WHEN p.entity_id = ${effectiveActiveEntityId}::uuid THEN 0 ELSE 1 END,` : sql``}
          score DESC,
          p.name ASC
        LIMIT 80
      `),
      db.execute(sql`
        SELECT i.id, i.entity_id, e.company_code, i.name, i.sku, i.hsn_code, i.qty_on_hand::float8 AS qty, i.unit, i.gst_rate::text AS gst_rate,
          GREATEST(
            similarity(lower(i.name), ${qLower}),
            word_similarity(${qLower}, lower(i.name)) * 0.92,
            similarity(lower(COALESCE(i.hsn_code, '')), ${qLower}),
            ${itmTokScore} * 0.72,
            CASE
              WHEN regexp_replace(lower(i.name), '[^a-z0-9]+', '', 'g') = ${qCompact} THEN 0.98
              WHEN regexp_replace(lower(i.name), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike} THEN 0.86
              WHEN lower(i.name) LIKE ${qLike} OR lower(COALESCE(i.hsn_code, '')) LIKE ${qLike} THEN 0.80
              ELSE 0
            END
          )::float8 AS score
        FROM inventory_items i
        LEFT JOIN entities e ON e.id = i.entity_id
        WHERE i.tenant_id = ${tenantId}::uuid
          ${scopedEntityId ? sql`AND i.entity_id = ${scopedEntityId}::uuid` : sql``}
          AND (
            i.name ILIKE ${qLike}
            OR COALESCE(i.hsn_code, '') ILIKE ${qLike}
            OR i.name % ${qLower}
            OR COALESCE(i.hsn_code, '') % ${qLower}
            OR (${qCompact.length >= 2} AND regexp_replace(lower(i.name), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})
            OR (${qLower.length >= 2} AND word_similarity(${qLower}, lower(i.name)) >= 0.28)
            ${itmPhon ? sql`OR (${itmPhon})` : sql``}
          )
        ORDER BY
          ${effectiveActiveEntityId ? sql`CASE WHEN i.entity_id = ${effectiveActiveEntityId}::uuid THEN 0 ELSE 1 END,` : sql``}
          score DESC,
          i.name ASC
        LIMIT 80
      `),
      db.execute(sql`
        SELECT v.id, v.entity_id, e.company_code, v.voucher_number, v.voucher_type, v.posting_date,
          v.party_name, v.total_amount::float8 AS total_amount, v.status,
          GREATEST(
            similarity(lower(COALESCE(v.voucher_number, '')), ${qLower}),
            similarity(lower(COALESCE(v.party_name, '')), ${qLower}),
            word_similarity(${qLower}, lower(COALESCE(v.party_name, ''))) * 0.9,
            CASE
              WHEN regexp_replace(lower(COALESCE(v.party_name, '')), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike} THEN 0.88
              WHEN lower(COALESCE(v.voucher_number, '')) LIKE ${qLike} OR lower(COALESCE(v.party_name, '')) LIKE ${qLike} THEN 0.80
              WHEN lower(COALESCE(v.supplier_invoice_no, '')) LIKE ${qLike} OR lower(COALESCE(v.narration, '')) LIKE ${qLike} THEN 0.65
              ELSE 0.45
            END
          )::float8 AS score
        FROM vouchers v
        LEFT JOIN entities e ON e.id = v.entity_id
        WHERE v.tenant_id = ${tenantId}::uuid
          ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
          AND (
            COALESCE(v.voucher_number, '') ILIKE ${qLike}
            OR COALESCE(v.party_name, '') ILIKE ${qLike}
            OR COALESCE(v.supplier_invoice_no, '') ILIKE ${qLike}
            OR COALESCE(v.narration, '') ILIKE ${qLike}
            OR COALESCE(v.bill_of_entry_no, '') ILIKE ${qLike}
            OR COALESCE(v.voucher_number, '') % ${qLower}
            OR COALESCE(v.party_name, '') % ${qLower}
            OR (${qCompact.length >= 2} AND regexp_replace(lower(COALESCE(v.party_name, '')), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})
            OR (${qCompact.length >= 2} AND regexp_replace(lower(COALESCE(v.voucher_number, '')), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})
            OR (${qLower.length >= 2} AND word_similarity(${qLower}, lower(COALESCE(v.party_name, ''))) >= 0.28)
            ${vchPhon ? sql`OR (${vchPhon})` : sql``}
            OR EXISTS (
              SELECT 1 FROM voucher_inventory_lines vil
              WHERE vil.voucher_id = v.id
                AND (
                  COALESCE(vil.item_name, '') ILIKE ${qLike}
                  OR (${qCompact.length >= 2} AND regexp_replace(lower(COALESCE(vil.item_name, '')), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})
                  OR COALESCE(vil.item_name, '') % ${qLower}
                  OR (${qLower.length >= 2} AND word_similarity(${qLower}, lower(COALESCE(vil.item_name, ''))) >= 0.28)
                  ${vchItemPhon ? sql`OR (${vchItemPhon})` : sql``}
                )
            )
          )
        ORDER BY score DESC, v.posting_date DESC
        LIMIT 20
      `),
    ]);

    const fmtPct = (v: unknown) => Math.min(100, Math.round(Number(v || 0) * 100));
    const tagRow = (r: Record<string, unknown>): Record<string, unknown> => ({
      ...r,
      scorePct: fmtPct(r.score),
      inActiveEntity: !effectiveActiveEntityId || String(r.entity_id || "") === effectiveActiveEntityId,
    });
    const ledgers = ((ledRes.rows ?? []) as Array<Record<string, unknown>>).map(tagRow);
    const parties = ((parRes.rows ?? []) as Array<Record<string, unknown>>).map(tagRow);
    const items = ((itmRes.rows ?? []) as Array<Record<string, unknown>>).map(tagRow);
    const vouchers = ((vchRes.rows ?? []) as Array<Record<string, unknown>>).map((r) => ({ ...r, scorePct: fmtPct(r.score) }));

    const didYouMeanLedger = resolveDidYouMean(q, ledgers.map((r) => String(r.name || "")));
    const didYouMeanParty = resolveDidYouMean(q, parties.map((r) => String(r.name || "")));
    const didYouMeanItem = resolveDidYouMean(q, items.map((r) => String(r.name || "")));
    const didYouMean = didYouMeanParty || didYouMeanItem || didYouMeanLedger;

    const payload = {
      ok: true,
      engine: "postgres_es_hybrid",
      q,
      didYouMean,
      didYouMeanLedger,
      didYouMeanParty,
      didYouMeanItem,
      activeEntityId: effectiveActiveEntityId || null,
      latencyMs: Date.now() - t0,
      ledgers,
      parties,
      items,
      vouchers,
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
