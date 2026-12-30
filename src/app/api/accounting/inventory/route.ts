import { NextResponse, connection } from "next/server";
import { and, asc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  db,
  entities,
  inventoryItems,
  inventoryMovements,
  unitMasters,
  voucherInventoryLines,
  vouchers,
} from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { parseEntityFeatures } from "@/lib/features";
import {
  areUnitsCompatible,
  canonicalizeUnderscoreItemName,
  convertQtyToBaseUnit,
  getStandardUnitConversionFactor,
} from "@/lib/unit-conversion";
import { selectAdaptiveUnitRatioModel, type UnitRatioObservation } from "@/lib/unit-ratio-ml";
import { detectSemanticItemMergeClusters } from "@/lib/item-merge-ml";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";
import { resolveDidYouMean } from "@/lib/fuzzy-match";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const createItemSchema = z.object({
  action: z.literal("create_item"),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  sku: z.string().min(2).max(40),
  name: z.string().min(2).max(160),
  stockGroupName: z.string().max(120).optional().default(""),
  stockCategoryName: z.string().max(120).optional().default(""),
  hsnCode: z.string().max(12).optional().default(""),
  gstRate: z.number().min(0).max(40).default(18),
  description: z.string().max(1000).optional().default(""),
  imageUrl: z.string().max(500).optional().default(""),
  unit: z.string().min(1).max(16).default("NOS"),
  extraUnits: z.array(z.string().min(1).max(16)).optional().default([]),
  conversionNumerator: z.number().positive().optional().default(1),
  conversionDenominator: z.number().positive().optional().default(1),
  openingQty: z.number().min(0).default(0),
  unitCost: z.number().min(0).default(0),
  godownName: z.string().max(120).optional().default("Main Location"),
  rateSchedule: z
    .array(
      z.object({
        effectiveFrom: z.string(),
        effectiveTo: z.string().optional(),
        periodLabel: z.string().optional(),
        rate: z.number().min(0),
      })
    )
    .optional(),
  reorderLevel: z.number().min(0).default(5),
  effectiveFrom: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/).optional().default(""),
  gstRuleConfig: z
    .object({
      mode: z.enum(["FLAT", "VALUE_THRESHOLD", "WEIGHT_CESS", "AD_VALOREM_CESS"]),
      thresholdAmount: z.number().nonnegative().optional(),
      thresholdUnit: z.string().max(16).optional(),
      rateBelowOrEq: z.number().min(0).max(40).optional(),
      rateAbove: z.number().min(0).max(40).optional(),
      cessPct: z.number().min(0).max(200).optional(),
      cessPerUnit: z.number().nonnegative().optional(),
      cessUnit: z.string().max(16).optional(),
      note: z.string().max(240).optional(),
    })
    .optional(),
});

const postMovementSchema = z.object({
  action: z.literal("post_movement"),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  itemId: z.string().uuid(),
  movementType: z.enum(["INWARD", "OUTWARD", "TRANSFER_IN", "TRANSFER_OUT", "PHYSICAL_ADJUST"]),
  qty: z.number().positive(),
  unitCode: z.string().min(1).max(16).optional(),
  altQty: z.number().nonnegative().optional().default(0),
  altUnitCode: z.string().max(16).optional().default(""),
  godownName: z.string().max(120).optional().default("Main Location"),
  destinationGodownName: z.string().max(120).optional().default(""),
  batchName: z.string().max(80).optional().default("Primary Batch"),
  unitQuantities: z.record(z.string(), z.number().nonnegative()).optional().default({}),
  unitCost: z.number().min(0).default(0),
  movementDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  referenceNote: z.string().max(200).optional().default(""),
  allowNegativeStock: z.boolean().optional().default(true),
});

async function resolveOrCreateUnitMaster(
  executor: Pick<typeof db, "select" | "insert">,
  tenantId: string,
  entityId: string,
  rawSymbol: string
) {
  const symbol = rawSymbol.trim().toUpperCase();
  if (!symbol) return null;
  const [found] = await executor
    .select({ id: unitMasters.id, symbol: unitMasters.symbol })
    .from(unitMasters)
    .where(
      and(
        eq(unitMasters.tenant_id, tenantId),
        eq(unitMasters.entity_id, entityId),
        eq(unitMasters.symbol, symbol)
      )
    )
    .limit(1);
  if (found) return found;
  const [created] = await executor
    .insert(unitMasters)
    .values({
      tenant_id: tenantId,
      entity_id: entityId,
      symbol,
      formal_name: symbol,
      uqc_code: `${symbol}-${symbol}`,
      decimal_places: 2,
      is_simple_unit: true,
    })
    .returning({ id: unitMasters.id, symbol: unitMasters.symbol });
  return created;
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const entityId = url.searchParams.get("entityId");
  const search = (url.searchParams.get("search") || "").trim();
  const idsParam = (url.searchParams.get("ids") || "").trim();
  const inStockOnly = url.searchParams.get("inStockOnly") === "true" || url.searchParams.get("inStockOnly") === "1";
  const stockGroup = (url.searchParams.get("stockGroup") || "").trim();
  const page = Math.max(1, Number(url.searchParams.get("page") || "1") || 1);
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || "50") || 50));

  if (!tenantId || !UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  if (entityId && entityId !== "ALL" && !UUID_RE.test(entityId)) return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  await ensureErpSchemaReady();

  const branchEntityId = access.permissions.entityId;
  if (branchEntityId && entityId && entityId !== "ALL" && entityId !== branchEntityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }
  const effectiveEntityId = branchEntityId || (entityId && entityId !== "ALL" ? entityId : "");
  const baseConditions = [eq(inventoryItems.tenant_id, tenantId)];
  if (effectiveEntityId) baseConditions.push(eq(inventoryItems.entity_id, effectiveEntityId));
  if (stockGroup && stockGroup !== "ALL") {
    baseConditions.push(eq(inventoryItems.stock_group_name, stockGroup));
  }
  if (inStockOnly) {
    baseConditions.push(sql`${inventoryItems.qty_on_hand}::numeric > 0`);
  }

  const requestedIds = idsParam
    ? idsParam
        .split(",")
        .map((s) => s.trim())
        .filter((s) => UUID_RE.test(s))
        .slice(0, 200)
    : [];
  if (requestedIds.length > 0) {
    baseConditions.push(inArray(inventoryItems.id, requestedIds));
  }

  const buildTokenCond = (tok: string) => {
    const cleanTok = tok.replace(/[₹%,]+/g, "").trim();
    const pattern = `%${cleanTok || tok}%`;
    return or(
      ilike(inventoryItems.name, pattern),
      ilike(inventoryItems.sku, pattern),
      ilike(inventoryItems.hsn_code, pattern),
      ilike(inventoryItems.stock_group_name, pattern),
      ilike(inventoryItems.description, pattern),
      ilike(inventoryItems.extra_units, pattern),
      sql`(${inventoryItems.gst_rate}::text ILIKE ${pattern})`,
      sql`(${inventoryItems.avg_cost}::text ILIKE ${pattern})`
    );
  };

  let conditions = [...baseConditions];
  const searchTokens = search
    ? search
        .split(/\s+/)
        .map((t) => t.trim())
        .filter(Boolean)
        .slice(0, 6)
    : [];

  if (searchTokens.length > 0) {
    for (const tok of searchTokens) {
      const cond = buildTokenCond(tok);
      if (cond) conditions.push(cond);
    }
  }

  let whereClause = and(...conditions);
  let [{ totalCount }] = await db
    .select({ totalCount: sql<number>`count(*)::int` })
    .from(inventoryItems)
    .where(whereClause);

  let items = await db
    .select()
    .from(inventoryItems)
    .where(whereClause)
    .orderBy(asc(inventoryItems.name))
    .limit(limit)
    .offset((page - 1) * limit);

  // Fuzzy fallback: when multi-token AND finds < 5 items, run Elasticsearch-style hybrid
  // (compact + pg_trgm + dmetaphone phonetic + Levenshtein) ranked strictly by relevance score!
  // Also fall back to sibling-company items (same tenant, non-branch-locked) when active entity has < 15 matches.
  let didYouMean: string | null = null;
  if (searchTokens.length > 0 && items.length < 5) {
    const numericClean = search.replace(/[₹%,\s]+/g, "").trim();
    const isNumericQuery = /^\d+(?:\.\d+)?$/.test(numericClean);
    if (isNumericQuery && items.length === 0) {
      const targetVal = Number(numericClean);
      if (Number.isFinite(targetVal) && targetVal > 0) {
        const tol = Math.max(0.5, targetVal * 0.08);
        const rateMatched = await db
          .select({ item_id: voucherInventoryLines.item_id })
          .from(voucherInventoryLines)
          .innerJoin(vouchers, eq(vouchers.id, voucherInventoryLines.voucher_id))
          .where(
            and(
              eq(voucherInventoryLines.tenant_id, tenantId),
              effectiveEntityId ? eq(voucherInventoryLines.entity_id, effectiveEntityId) : sql`true`,
              eq(vouchers.status, "POSTED"),
              sql`${voucherInventoryLines.item_id} IS NOT NULL`,
              sql`ABS(COALESCE(NULLIF(${voucherInventoryLines.rate}::numeric, 0), ${voucherInventoryLines.taxable_amount}::numeric / NULLIF(${voucherInventoryLines.qty}::numeric, 0)) - ${targetVal}) <= ${tol}`
            )
          )
          .limit(limit);
        const matchedItemIds = Array.from(
          new Set(rateMatched.map((r) => r.item_id).filter((x): x is string => Boolean(x)))
        );
        if (matchedItemIds.length > 0) {
          conditions = [...baseConditions, inArray(inventoryItems.id, matchedItemIds)];
          whereClause = and(...conditions);
          [{ totalCount }] = await db
            .select({ totalCount: sql<number>`count(*)::int` })
            .from(inventoryItems)
            .where(whereClause);
          items = await db
            .select()
            .from(inventoryItems)
            .where(whereClause)
            .orderBy(asc(inventoryItems.name))
            .limit(limit);
        }
      }
    } else if (!isNumericQuery) {
      const qLower = search.toLowerCase();
      const qCompact = qLower.replace(/[^a-z0-9]+/g, "");
      const qCompactLike = qCompact.length >= 2 ? `%${qCompact}%` : `%${qLower}%`;
      const qToks = qLower
        .split(/[^a-z0-9]+/)
        .map((t) => t.trim())
        .filter((t) => t.length >= 3)
        .slice(0, 4);
      const phoneticCond =
        qToks.length > 0
          ? sql.join(
              qToks.map((tok) => {
                const maxDist = tok.length >= 6 ? 2 : 1;
                const tokLike = `%${tok}%`;
                const isAlpha = /[a-z]/.test(tok);
                const wordCond = isAlpha
                  ? sql`(_w LIKE ${tokLike} OR (length(_w) >= 3 AND dmetaphone(_w) <> '' AND dmetaphone(_w) = dmetaphone(${tok})) OR (abs(length(_w) - ${tok.length}) <= ${maxDist} AND levenshtein(left(_w, 24), left(${tok}, 24)) <= ${maxDist}))`
                  : sql`(_w LIKE ${tokLike} OR (abs(length(_w) - ${tok.length}) <= ${maxDist} AND levenshtein(left(_w, 24), left(${tok}, 24)) <= ${maxDist}))`;
                return sql`EXISTS (SELECT 1 FROM unnest(regexp_split_to_array(lower(${inventoryItems.name}), '[^a-z0-9]+')) AS _w WHERE length(_w) >= 2 AND ${wordCond})`;
              }),
              sql` OR `
            )
          : null;
      const tokScore =
        qToks.length > 0
          ? sql`(${sql.join(
              qToks.map((tok) => {
                const maxDist = tok.length >= 6 ? 2 : 1;
                const tokLike = `%${tok}%`;
                const isAlpha = /[a-z]/.test(tok);
                const wordCond = isAlpha
                  ? sql`(_w LIKE ${tokLike} OR (length(_w) >= 3 AND dmetaphone(_w) <> '' AND dmetaphone(_w) = dmetaphone(${tok})) OR (abs(length(_w) - ${tok.length}) <= ${maxDist} AND levenshtein(left(_w, 24), left(${tok}, 24)) <= ${maxDist}))`
                  : sql`(_w LIKE ${tokLike} OR (abs(length(_w) - ${tok.length}) <= ${maxDist} AND levenshtein(left(_w, 24), left(${tok}, 24)) <= ${maxDist}))`;
                return sql`(CASE WHEN EXISTS (SELECT 1 FROM unnest(regexp_split_to_array(lower(${inventoryItems.name}), '[^a-z0-9]+')) AS _w WHERE length(_w) >= 2 AND ${wordCond}) THEN 1 ELSE 0 END)`;
              }),
              sql` + `
            )})::float8 / ${qToks.length}`
          : sql`0`;

      const fuzzyCond = sql`(
        (${qCompact.length >= 2} AND regexp_replace(lower(${inventoryItems.name}), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})
        OR (${qCompact.length >= 2} AND regexp_replace(lower(COALESCE(${inventoryItems.hsn_code}, '')), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})
        OR ${inventoryItems.name} % ${qLower}
        OR (${qLower.length >= 2} AND word_similarity(${qLower}, lower(${inventoryItems.name})) >= 0.25)
        ${phoneticCond ? sql`OR (${phoneticCond})` : sql``}
      )`;
      const orClause =
        searchTokens.length > 1
          ? or(...searchTokens.map((t) => buildTokenCond(t)).filter(Boolean), fuzzyCond)
          : fuzzyCond;
      if (orClause) {
        const fuzzyItems = await db
          .select()
          .from(inventoryItems)
          .where(and(...baseConditions, orClause))
          .orderBy(
            sql`CASE
              WHEN regexp_replace(lower(${inventoryItems.name}), '[^a-z0-9]+', '', 'g') = ${qCompact} THEN 0
              WHEN regexp_replace(lower(${inventoryItems.name}), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike} THEN 1
              WHEN lower(${inventoryItems.name}) LIKE ${`%${qLower}%`} THEN 2
              ELSE 3
            END`,
            sql`GREATEST(${tokScore}, similarity(lower(${inventoryItems.name}), ${qLower}), word_similarity(${qLower}, lower(${inventoryItems.name}))) DESC`,
            asc(inventoryItems.name)
          )
          .limit(limit);
        const seenIds = new Set(items.map((it) => it.id));
        for (const fi of fuzzyItems) {
          if (!seenIds.has(fi.id) && items.length < limit) {
            seenIds.add(fi.id);
            items.push(fi);
          }
        }
        totalCount = Math.max(totalCount, items.length);
      }
    }
  }

  // Sibling-company item fallback for non-branch-locked users (same tenant only) so Group items are always discoverable
  if (searchTokens.length > 0 && !branchEntityId && effectiveEntityId && items.length < 15) {
    const sibBase = [eq(inventoryItems.tenant_id, tenantId)];
    if (stockGroup && stockGroup !== "ALL") sibBase.push(eq(inventoryItems.stock_group_name, stockGroup));
    if (inStockOnly) sibBase.push(sql`${inventoryItems.qty_on_hand}::numeric > 0`);
    const qLower = search.toLowerCase();
    const qCompact = qLower.replace(/[^a-z0-9]+/g, "");
    const qCompactLike = qCompact.length >= 2 ? `%${qCompact}%` : `%${qLower}%`;
    const sibTokenConds = searchTokens.map((t) => buildTokenCond(t)).filter(Boolean);
    const sibWhere = and(
      ...sibBase,
      or(
        sibTokenConds.length > 0 ? and(...sibTokenConds) : undefined,
        sql`(${qCompact.length >= 2} AND regexp_replace(lower(${inventoryItems.name}), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})`,
        sql`${inventoryItems.name} % ${qLower}`,
        sql`(${qLower.length >= 2} AND word_similarity(${qLower}, lower(${inventoryItems.name})) >= 0.30)`
      )
    );
    const sibItems = await db
      .select()
      .from(inventoryItems)
      .where(sibWhere)
      .orderBy(
        sql`CASE WHEN ${inventoryItems.entity_id} = ${effectiveEntityId}::uuid THEN 0 ELSE 1 END`,
        sql`GREATEST(similarity(lower(${inventoryItems.name}), ${qLower}), word_similarity(${qLower}, lower(${inventoryItems.name}))) DESC`,
        asc(inventoryItems.name)
      )
      .limit(Math.max(10, limit - items.length));
    const seenIds = new Set(items.map((it) => it.id));
    for (const si of sibItems) {
      if (!seenIds.has(si.id) && items.length < limit) {
        seenIds.add(si.id);
        items.push(si);
      }
    }
    totalCount = Math.max(totalCount, items.length);
  }
  if (searchTokens.length > 0) {
    didYouMean = resolveDidYouMean(search, items.map((it) => it.name));
  }

  // Batch-enrich the returned page with real DB Avg Selling Price, Last Purchase Price,
  // Last Purchase Cost (landed inward), and net Alternate Unit closing quantity.
  const enrichedItems = items.map((it) => ({
    ...it,
    avg_sale_rate: 0,
    last_sale_rate: 0,
    avg_purchase_rate: 0,
    last_purchase_price: 0,
    last_purchase_date: "",
    last_purchase_cost: 0,
    last_inward_date: "",
    alt_qty_on_hand: 0,
    alt_unit_code_live: "",
    avg_alt_per_base: 0,
    avg_alt_sample_count: 0,
    avg_alt_model: "" as string,
    avg_alt_model_label: "" as string,
    avg_alt_confidence: 0,
    avg_alt_drift_pct: 0,
    avg_alt_cv_pct: 0,
    avg_alt_mape_pct: 0,
    avg_alt_reason: "" as string,
    avg_alt_weighted: 0,
    avg_alt_ewma: 0,
    avg_alt_recent5: 0,
    avg_alt_latest: 0,
  }));

  if (enrichedItems.length > 0) {
    const itemIds = enrichedItems.map((it) => it.id);
    try {
      const [lineSettled, movSettled, altSettled, obsSettled] = await Promise.allSettled([
        db.execute(sql`
          SELECT
            vil.item_id::text AS item_id,
            COALESCE(
              NULLIF(
                SUM(CASE WHEN v.voucher_type = 'SALES' AND vil.qty::numeric > 0 AND (NULLIF(UPPER(TRIM(vil.unit_code)), '') IS NULL OR UPPER(TRIM(vil.unit_code)) = UPPER(TRIM(ii.unit))) THEN ABS(vil.taxable_amount::numeric) ELSE 0 END)
                / NULLIF(SUM(CASE WHEN v.voucher_type = 'SALES' AND vil.qty::numeric > 0 AND (NULLIF(UPPER(TRIM(vil.unit_code)), '') IS NULL OR UPPER(TRIM(vil.unit_code)) = UPPER(TRIM(ii.unit))) THEN vil.qty::numeric ELSE 0 END), 0),
                0
              ),
              SUM(CASE WHEN v.voucher_type = 'SALES' AND vil.qty::numeric > 0 THEN ABS(vil.taxable_amount::numeric) ELSE 0 END)
              / NULLIF(SUM(CASE WHEN v.voucher_type = 'SALES' AND vil.qty::numeric > 0 THEN vil.qty::numeric ELSE 0 END), 0),
              0
            )::float8 AS avg_sale_rate,
            COALESCE(
              NULLIF(
                SUM(CASE WHEN v.voucher_type = 'PURCHASE' AND vil.qty::numeric > 0 AND (NULLIF(UPPER(TRIM(vil.unit_code)), '') IS NULL OR UPPER(TRIM(vil.unit_code)) = UPPER(TRIM(ii.unit))) THEN ABS(vil.taxable_amount::numeric) ELSE 0 END)
                / NULLIF(SUM(CASE WHEN v.voucher_type = 'PURCHASE' AND vil.qty::numeric > 0 AND (NULLIF(UPPER(TRIM(vil.unit_code)), '') IS NULL OR UPPER(TRIM(vil.unit_code)) = UPPER(TRIM(ii.unit))) THEN vil.qty::numeric ELSE 0 END), 0),
                0
              ),
              SUM(CASE WHEN v.voucher_type = 'PURCHASE' AND vil.qty::numeric > 0 THEN ABS(vil.taxable_amount::numeric) ELSE 0 END)
              / NULLIF(SUM(CASE WHEN v.voucher_type = 'PURCHASE' AND vil.qty::numeric > 0 THEN vil.qty::numeric ELSE 0 END), 0),
              0
            )::float8 AS avg_purchase_rate,
            COALESCE(
              (ARRAY_AGG(
                COALESCE(NULLIF(vil.rate::numeric, 0), ABS(vil.taxable_amount::numeric) / NULLIF(vil.qty::numeric, 0))
                ORDER BY v.posting_date DESC, v.created_at DESC
              ) FILTER (WHERE v.voucher_type = 'SALES' AND (vil.rate::numeric > 0 OR (vil.qty::numeric > 0 AND ABS(vil.taxable_amount::numeric) > 0))))[1],
              0
            )::float8 AS last_sale_rate,
            COALESCE(
              (ARRAY_AGG(
                COALESCE(NULLIF(vil.rate::numeric, 0), ABS(vil.taxable_amount::numeric) / NULLIF(vil.qty::numeric, 0))
                ORDER BY v.posting_date DESC, v.created_at DESC
              ) FILTER (WHERE v.voucher_type = 'PURCHASE' AND (vil.rate::numeric > 0 OR (vil.qty::numeric > 0 AND ABS(vil.taxable_amount::numeric) > 0))))[1],
              0
            )::float8 AS last_purchase_price,
            COALESCE(
              (ARRAY_AGG(v.posting_date ORDER BY v.posting_date DESC, v.created_at DESC) FILTER (WHERE v.voucher_type = 'PURCHASE'))[1],
              ''
            ) AS last_purchase_date
          FROM voucher_inventory_lines vil
          INNER JOIN vouchers v ON v.id = vil.voucher_id
          INNER JOIN inventory_items ii ON ii.id = vil.item_id
          WHERE vil.tenant_id = ${tenantId}::uuid
            AND vil.item_id IN (${sql.join(itemIds.map((id) => sql`${id}::uuid`), sql`, `)})
            AND v.status = 'POSTED'
            AND COALESCE(vil.entry_direction, 'OUT') <> 'NONE'
            AND v.voucher_type IN ('SALES', 'PURCHASE')
          GROUP BY vil.item_id
        `),
        db.execute(sql`
          SELECT
            im.item_id::text AS item_id,
            COALESCE(
              (ARRAY_AGG(im.unit_cost::numeric ORDER BY im.movement_date DESC, im.created_at DESC) FILTER (WHERE im.movement_type = 'INWARD' AND im.unit_cost::numeric > 0))[1],
              0
            )::float8 AS last_purchase_cost,
            COALESCE(
              (ARRAY_AGG(im.movement_date ORDER BY im.movement_date DESC, im.created_at DESC) FILTER (WHERE im.movement_type = 'INWARD'))[1],
              ''
            ) AS last_inward_date
          FROM inventory_movements im
          WHERE im.tenant_id = ${tenantId}::uuid
            AND im.item_id IN (${sql.join(itemIds.map((id) => sql`${id}::uuid`), sql`, `)})
            AND im.movement_type = 'INWARD'
          GROUP BY im.item_id
        `),
        db.execute(sql`
          SELECT
            im.item_id::text AS item_id,
            UPPER(TRIM(im.alt_unit_code)) AS alt_unit_code,
            SUM(
              CASE
                WHEN im.movement_type IN ('INWARD', 'TRANSFER_IN') THEN im.alt_qty::numeric
                WHEN im.movement_type IN ('OUTWARD', 'TRANSFER_OUT') THEN -im.alt_qty::numeric
                ELSE 0
              END
            )::float8 AS net_alt_qty,
            COALESCE(
              SUM(CASE WHEN im.qty::numeric > 0 AND im.alt_qty::numeric > 0 THEN im.alt_qty::numeric ELSE 0 END)
              / NULLIF(SUM(CASE WHEN im.qty::numeric > 0 AND im.alt_qty::numeric > 0 THEN im.qty::numeric ELSE 0 END), 0),
              0
            )::float8 AS avg_alt_per_base,
            COUNT(*) FILTER (WHERE im.qty::numeric > 0 AND im.alt_qty::numeric > 0)::int AS avg_alt_sample_count
          FROM inventory_movements im
          WHERE im.tenant_id = ${tenantId}::uuid
            AND im.item_id IN (${sql.join(itemIds.map((id) => sql`${id}::uuid`), sql`, `)})
            AND im.alt_qty::numeric > 0
            AND TRIM(im.alt_unit_code) <> ''
          GROUP BY im.item_id, UPPER(TRIM(im.alt_unit_code))
        `),
        db.execute(sql`
          SELECT item_id, alt_unit_code, movement_date, movement_type, qty, alt_qty
          FROM (
            SELECT
              im.item_id::text AS item_id,
              UPPER(TRIM(im.alt_unit_code)) AS alt_unit_code,
              im.movement_date,
              im.movement_type,
              im.qty::float8 AS qty,
              im.alt_qty::float8 AS alt_qty,
              ROW_NUMBER() OVER (
                PARTITION BY im.item_id, UPPER(TRIM(im.alt_unit_code))
                ORDER BY im.movement_date DESC, im.created_at DESC
              ) AS rn
            FROM inventory_movements im
            WHERE im.tenant_id = ${tenantId}::uuid
              AND im.item_id IN (${sql.join(itemIds.map((id) => sql`${id}::uuid`), sql`, `)})
              AND im.qty::numeric > 0
              AND im.alt_qty::numeric > 0
              AND TRIM(im.alt_unit_code) <> ''
              AND NOT (
                UPPER(TRIM(im.alt_unit_code)) <> UPPER(TRIM(im.unit_code))
                AND ABS(im.alt_qty::numeric - im.qty::numeric) < 0.0001
                AND im.qty::numeric >= 25
              )
              AND im.movement_type IN ('INWARD', 'OUTWARD')
          ) ranked
          WHERE rn <= 40
          ORDER BY movement_date ASC
        `),
      ]);

      const lineMap = new Map<string, {
        avg_sale_rate: number;
        avg_purchase_rate: number;
        last_sale_rate: number;
        last_purchase_price: number;
        last_purchase_date: string;
      }>();
      if (lineSettled.status === "fulfilled") {
        for (const row of lineSettled.value.rows as Array<Record<string, unknown>>) {
          lineMap.set(String(row.item_id || ""), {
            avg_sale_rate: Number(row.avg_sale_rate || 0),
            avg_purchase_rate: Number(row.avg_purchase_rate || 0),
            last_sale_rate: Number(row.last_sale_rate || 0),
            last_purchase_price: Number(row.last_purchase_price || 0),
            last_purchase_date: String(row.last_purchase_date || ""),
          });
        }
      } else {
        console.error("[inventory enrich] lineStats failed:", lineSettled.reason);
      }

      const movMap = new Map<string, { last_purchase_cost: number; last_inward_date: string }>();
      if (movSettled.status === "fulfilled") {
        for (const row of movSettled.value.rows as Array<Record<string, unknown>>) {
          movMap.set(String(row.item_id || ""), {
            last_purchase_cost: Number(row.last_purchase_cost || 0),
            last_inward_date: String(row.last_inward_date || ""),
          });
        }
      } else {
        console.error("[inventory enrich] movCost failed:", movSettled.reason);
      }

      const altMap = new Map<string, { alt_qty_on_hand: number; alt_unit_code_live: string; avg_alt_per_base: number; avg_alt_sample_count: number }>();
      if (altSettled.status === "fulfilled") {
        for (const row of altSettled.value.rows as Array<Record<string, unknown>>) {
          const key = String(row.item_id || "");
          if (!altMap.has(key)) {
            altMap.set(key, {
              alt_qty_on_hand: Number(row.net_alt_qty || 0),
              alt_unit_code_live: String(row.alt_unit_code || ""),
              avg_alt_per_base: Number(row.avg_alt_per_base || 0),
              avg_alt_sample_count: Number(row.avg_alt_sample_count || 0),
            });
          }
        }
      } else {
        console.error("[inventory enrich] altBal failed:", altSettled.reason);
      }

      const mlObsMap = new Map<string, UnitRatioObservation[]>();
      if (obsSettled.status === "fulfilled") {
        for (const row of obsSettled.value.rows as Array<Record<string, unknown>>) {
          const itemKey = String(row.item_id || "");
          const altUnit = String(row.alt_unit_code || "");
          const alPrimary = altMap.get(itemKey);
          if (!itemKey || (alPrimary && alPrimary.alt_unit_code_live !== altUnit)) continue;
          const list = mlObsMap.get(itemKey) ?? [];
          list.push({
            date: String(row.movement_date || ""),
            primaryQty: Number(row.qty || 0),
            altQty: Number(row.alt_qty || 0),
            direction: String(row.movement_type || "") === "INWARD" ? "IN" : "OUT",
          });
          mlObsMap.set(itemKey, list);
        }
      } else {
        console.error("[inventory enrich] mlObs failed:", obsSettled.reason);
      }

      for (const it of enrichedItems) {
        const ls = lineMap.get(it.id);
        const mv = movMap.get(it.id);
        const al = altMap.get(it.id);
        if (ls) {
          it.avg_sale_rate = Number(ls.avg_sale_rate.toFixed(2));
          it.avg_purchase_rate = Number(ls.avg_purchase_rate.toFixed(2));
          it.last_sale_rate = Number(ls.last_sale_rate.toFixed(2));
          it.last_purchase_price = Number(ls.last_purchase_price.toFixed(2));
          it.last_purchase_date = ls.last_purchase_date;
        }
        if (mv) {
          it.last_purchase_cost = Number(mv.last_purchase_cost.toFixed(2));
          it.last_inward_date = mv.last_inward_date;
        }
        if (al) {
          it.alt_qty_on_hand = Number(al.alt_qty_on_hand.toFixed(4));
          it.alt_unit_code_live = al.alt_unit_code_live;
          const obs = mlObsMap.get(it.id);
          if (obs && obs.length > 0) {
            const ml = selectAdaptiveUnitRatioModel(obs);
            it.avg_alt_per_base = ml.recommendedRatio > 0 ? ml.recommendedRatio : Number(al.avg_alt_per_base.toFixed(6));
            it.avg_alt_sample_count = Math.max(ml.sampleCount, al.avg_alt_sample_count);
            it.avg_alt_model = ml.recommendedModel;
            it.avg_alt_model_label = ml.recommendedLabel;
            it.avg_alt_confidence = ml.confidencePct;
            it.avg_alt_drift_pct = ml.driftPct;
            it.avg_alt_cv_pct = ml.cvPct;
            it.avg_alt_mape_pct = ml.backtestMapePct;
            it.avg_alt_reason = ml.reason;
            it.avg_alt_weighted = ml.cumulativeWeightedRatio;
            it.avg_alt_ewma = ml.ewmaRatio;
            it.avg_alt_recent5 = ml.recent5Ratio;
            it.avg_alt_latest = ml.latestRatio;
          } else {
            it.avg_alt_per_base = Number(al.avg_alt_per_base.toFixed(6));
            it.avg_alt_sample_count = al.avg_alt_sample_count;
          }
        }
      }
    } catch (enrichErr) {
      console.error("[inventory enrich] unexpected error:", enrichErr);
    }
  }

  return NextResponse.json({
    items: enrichedItems,
    totalCount,
    didYouMean,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(totalCount / limit)),
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await ensureErpSchemaReady();

  const body = await request.json().catch(() => null);

  if (body?.action === "preview_semantic_duplicates") {
    const prevSchema = z.object({
      action: z.literal("preview_semantic_duplicates"),
      tenantId: z.string().uuid(),
      entityId: z.string().uuid().optional(),
      minConfidence: z.number().min(60).max(99).optional().default(82),
    });
    const pParsed = prevSchema.safeParse(body);
    if (!pParsed.success) {
      return NextResponse.json({ error: pParsed.error.flatten() }, { status: 400 });
    }
    const pd = pParsed.data;
    const access = await ensureTenantAccess(pd.tenantId, user.id, user.email);
    if (!access) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    if (access.permissions.entityId && (!pd.entityId || pd.entityId !== access.permissions.entityId)) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }

    const rows = await db
      .select({
        id: inventoryItems.id,
        name: inventoryItems.name,
        tally_original_name: inventoryItems.tally_original_name,
        unit: inventoryItems.unit,
        extra_units: inventoryItems.extra_units,
        hsn_code: inventoryItems.hsn_code,
        gst_rate: inventoryItems.gst_rate,
        qty_on_hand: inventoryItems.qty_on_hand,
        avg_cost: inventoryItems.avg_cost,
        conversion_numerator: inventoryItems.conversion_numerator,
        conversion_denominator: inventoryItems.conversion_denominator,
      })
      .from(inventoryItems)
      .where(
        pd.entityId
          ? and(eq(inventoryItems.tenant_id, pd.tenantId), eq(inventoryItems.entity_id, pd.entityId))
          : eq(inventoryItems.tenant_id, pd.tenantId)
      );

    // Count real posted voucher lines per item so canonical selection picks the actively used SKU
    const vCountRes = await db.execute(
      pd.entityId
        ? sql`SELECT item_id::text AS item_id, COUNT(*)::int AS cnt FROM voucher_inventory_lines WHERE tenant_id = ${pd.tenantId}::uuid AND entity_id = ${pd.entityId}::uuid AND item_id IS NOT NULL GROUP BY item_id`
        : sql`SELECT item_id::text AS item_id, COUNT(*)::int AS cnt FROM voucher_inventory_lines WHERE tenant_id = ${pd.tenantId}::uuid AND item_id IS NOT NULL GROUP BY item_id`
    );
    const vCountMap = new Map<string, number>();
    for (const r of (vCountRes.rows || []) as Array<{ item_id?: string; cnt?: number }>) {
      if (r.item_id) vCountMap.set(r.item_id, Number(r.cnt || 0));
    }

    const candidates = rows.map((it) => {
      let extras: string[] = [];
      try {
        const parsed = JSON.parse(it.extra_units || "[]");
        if (Array.isArray(parsed)) extras = parsed.map((u) => String(u || ""));
      } catch {
        extras = [];
      }
      return {
        key: it.id,
        name: it.name,
        rawName: it.tally_original_name || it.name,
        unit: it.unit || "NOS",
        extraUnits: extras,
        hsnCode: it.hsn_code || "",
        gstRate: Number(it.gst_rate || 0),
        qty: Number(it.qty_on_hand || 0),
        avgCost: Number(it.avg_cost || 0),
        conversionNumerator: Number(it.conversion_numerator || 1),
        conversionDenominator: Number(it.conversion_denominator || 1),
        source: "DB" as const,
        voucherCount: vCountMap.get(it.id) ?? 0,
      };
    });

    const analysis = detectSemanticItemMergeClusters(candidates, {
      minConfidence: pd.minConfidence,
      maxClusters: 200,
      maxBlockedPairs: 60,
    });

    return NextResponse.json({
      ok: true,
      readOnlyPreview: true,
      analysis,
      semanticMergeStats: {
        totalItemsScanned: analysis.totalItemsScanned,
        clustersFound: analysis.clusters.length,
        autoEligibleClusters: analysis.clusters.filter((c) => c.autoMergeEligible).length,
        duplicateItemsMergeable: analysis.duplicateItemsMergeable,
        blockedConflictCount: analysis.blockedConflictCount,
      },
    });
  }

  if (body?.action === "merge_underscore_items" || body?.action === "clean_underscore_names") {
    const mergeSchema = z.object({
      action: z.enum(["merge_underscore_items", "clean_underscore_names"]),
      tenantId: z.string().uuid(),
      entityId: z.string().uuid().optional(),
      dryRun: z.boolean().optional().default(false),
    });
    const mParsed = mergeSchema.safeParse(body);
    if (!mParsed.success) {
      return NextResponse.json({ error: mParsed.error.flatten() }, { status: 400 });
    }
    const md = mParsed.data;
    const access = await ensureTenantAccess(md.tenantId, user.id, user.email);
    if (!access || (!access.permissions.canCreate && access.role !== "MASTER_ADMIN")) {
      return NextResponse.json({ error: "RBAC: inventory merge permission denied" }, { status: 403 });
    }
    if (access.permissions.entityId && (!md.entityId || md.entityId !== access.permissions.entityId)) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }

    const allItems = await db
      .select()
      .from(inventoryItems)
      .where(
        md.entityId
          ? and(eq(inventoryItems.tenant_id, md.tenantId), eq(inventoryItems.entity_id, md.entityId))
          : eq(inventoryItems.tenant_id, md.tenantId)
      );

    // Non-merging 1-to-1 cleanup: keep every distinct stock item, unit, HSN & balance untouched AS-IS,
    // only removing underscore clutter from master `name` AND linked `voucher_inventory_lines.item_name`.
    const renameCandidates = allItems
      .map((it) => ({
        item: it,
        cleanName: canonicalizeUnderscoreItemName(it.name) || it.name.trim(),
      }))
      .filter((x) => Boolean(x.cleanName) && x.cleanName !== x.item.name);

    let voucherLinesUpdated = 0;
    const sampleMerges: Array<{ canonicalName: string; mergedVariants: string[] }> = renameCandidates
      .slice(0, 15)
      .map((x) => ({
        canonicalName: x.cleanName,
        mergedVariants: [`${x.item.name} -> ${x.cleanName} (${x.item.unit})`],
      }));

    if (!md.dryRun && renameCandidates.length > 0) {
      await db.transaction(async (tx) => {
        for (const rc of renameCandidates) {
          await tx
            .update(inventoryItems)
            .set({ name: rc.cleanName })
            .where(eq(inventoryItems.id, rc.item.id));

          const vRes = await tx
            .update(voucherInventoryLines)
            .set({ item_name: rc.cleanName })
            .where(
              and(
                eq(voucherInventoryLines.tenant_id, md.tenantId),
                eq(voucherInventoryLines.item_id, rc.item.id)
              )
            )
            .returning({ id: voucherInventoryLines.id });
          voucherLinesUpdated += vRes.length;
        }
      });
    }

    return NextResponse.json({
      ok: true,
      dryRun: md.dryRun,
      nonMerging: true,
      totalItemsBefore: allItems.length,
      totalItemsAfter: allItems.length,
      groupsMerged: 0,
      itemsRemoved: 0,
      renamedSingletons: renameCandidates.length,
      voucherLinesUpdated,
      movementsUpdated: 0,
      sampleMerges,
    });
  }

  if (body?.action === "create_item") {
    const parsed = createItemSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
    const d = parsed.data;
    const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
    if (!access || !access.permissions.canCreate) {
      return NextResponse.json({ error: "RBAC: inventory create permission denied" }, { status: 403 });
    }
    if (access.permissions.entityId && access.permissions.entityId !== d.entityId) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }

    const cleanExtra = Array.from(
      new Set(
        d.extraUnits
          .map((u) => String(u || "").replace(/[\u0000-\u001F\u007F]+/g, "").trim().toUpperCase())
          .filter((u) => u && u !== d.unit.replace(/[\u0000-\u001F\u007F]+/g, "").trim().toUpperCase() && !/^(NONE|NOT APPLICABLE)$/i.test(u))
      )
    );
    const normalizedSku = d.sku.trim().toUpperCase();

    const existingItemsInEntity = await db
      .select({ id: inventoryItems.id, sku: inventoryItems.sku, name: inventoryItems.name })
      .from(inventoryItems)
      .where(and(eq(inventoryItems.tenant_id, d.tenantId), eq(inventoryItems.entity_id, d.entityId)));

    const duplicateSku = existingItemsInEntity.find(
      (it) => it.sku.trim().toUpperCase() === normalizedSku
    );
    if (duplicateSku) {
      return NextResponse.json(
        {
          error: `SKU ID "${normalizedSku}" already exists on item "${duplicateSku.name}". Item names can repeat, but each SKU ID must be unique.`,
        },
        { status: 409 }
      );
    }

    const [entityRow] = await db
      .select({ books_beginning_from: entities.books_beginning_from })
      .from(entities)
      .where(and(eq(entities.id, d.entityId), eq(entities.tenant_id, d.tenantId)))
      .limit(1);
    const _now = new Date(Date.now() + 330 * 60_000);
    const _fyYr = _now.getUTCMonth() >= 3 ? _now.getUTCFullYear() : _now.getUTCFullYear() - 1;
    const initialEffectiveFrom =
      d.effectiveFrom && /^\d{4}-\d{2}-\d{2}$/.test(d.effectiveFrom)
        ? d.effectiveFrom
        : entityRow?.books_beginning_from || `${_fyYr}-04-01`;

    const item = await db.transaction(async (tx) => {
      const normalizedUnit = d.unit.replace(/[\u0000-\u001F\u007F]+/g, "").trim().toUpperCase() || "PCS";
      const unitMaster = await resolveOrCreateUnitMaster(tx, d.tenantId, d.entityId, normalizedUnit);
      const additionalUnitMaster =
        cleanExtra.length > 0
          ? await resolveOrCreateUnitMaster(tx, d.tenantId, d.entityId, cleanExtra[0])
          : null;
      const hasOpeningStock = d.openingQty > 0;

      const [created] = await tx
        .insert(inventoryItems)
        .values({
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          unit_id: unitMaster?.id ?? null,
          additional_unit_id: additionalUnitMaster?.id ?? null,
          sku: normalizedSku,
          name: canonicalizeUnderscoreItemName(d.name) || d.name.trim(),
          stock_group_name: d.stockGroupName.trim(),
          stock_category_name: d.stockCategoryName.trim(),
          hsn_code: d.hsnCode.trim(),
          hsn_history: d.hsnCode.trim()
            ? JSON.stringify([
                { effectiveFrom: initialEffectiveFrom, hsnCode: d.hsnCode.trim() },
              ])
            : "[]",
          gst_rate: d.gstRate.toFixed(2),
          gst_rate_history: JSON.stringify([
            {
              effectiveFrom: initialEffectiveFrom,
              gstRate: d.gstRate,
              ...(d.gstRuleConfig ? { gstRuleConfig: d.gstRuleConfig } : {}),
            },
          ]),
          description: d.description,
          image_url: d.imageUrl,
          unit: normalizedUnit,
          extra_units: JSON.stringify(cleanExtra),
          conversion_numerator: d.conversionNumerator.toFixed(4),
          conversion_denominator: d.conversionDenominator.toFixed(4),
          is_unit_locked: hasOpeningStock,
          qty_on_hand: d.openingQty.toFixed(4),
          avg_cost: d.unitCost.toFixed(4),
          rate_history: JSON.stringify(
            d.rateSchedule && d.rateSchedule.length > 0
              ? d.rateSchedule.map((r) => ({
                  effectiveFrom: r.effectiveFrom || initialEffectiveFrom,
                  ...(r.effectiveTo ? { effectiveTo: r.effectiveTo } : {}),
                  ...(r.periodLabel ? { periodLabel: r.periodLabel } : {}),
                  rate: Number(Number(r.rate || 0).toFixed(2)),
                  source: "standard",
                }))
              : [
                  {
                    effectiveFrom: initialEffectiveFrom,
                    rate: Number(d.unitCost.toFixed(2)),
                    source: "initial",
                  },
                ]
          ),
          reorder_level: d.reorderLevel.toFixed(2),
          effective_from: initialEffectiveFrom,
        })
        .returning();

      if (hasOpeningStock) {
        await tx.insert(inventoryMovements).values({
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          item_id: created.id,
          godown_name: d.godownName.trim() || "Main Location",
          movement_type: "INWARD",
          unit_code: normalizedUnit,
          qty: d.openingQty.toFixed(4),
          unit_quantities: JSON.stringify({ [normalizedUnit]: d.openingQty }),
          unit_cost: d.unitCost.toFixed(4),
          total_value: (d.openingQty * d.unitCost).toFixed(2),
          movement_date: initialEffectiveFrom,
          reference_note: "Opening Stock",
        });
      }
      return created;
    });

    await appendTamperEvidentAuditLog({
      tenantId: d.tenantId,
      actorUserId: user.id,
      actorEmail: user.email,
      action: "CREATE_STOCK_ITEM",
      resourceType: "INVENTORY_ITEM",
      resourceId: item.id,
      summary: `Created stock item "${item.name}" (${item.sku}) HSN:${item.hsn_code} GST:${item.gst_rate}%`,
      after: {
        name: item.name,
        sku: item.sku,
        unit: item.unit,
        extra_units: item.extra_units,
        hsn_code: item.hsn_code,
        gst_rate: item.gst_rate,
        avg_cost: item.avg_cost,
        effective_from: item.effective_from,
      },
    });

    return NextResponse.json({ ok: true, item }, { status: 201 });
  }

  const parsed = postMovementSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const d = parsed.data;

  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "RBAC: stock movement permission denied" }, { status: 403 });
  }

  const [existing] = await db
    .select()
    .from(inventoryItems)
    .where(and(eq(inventoryItems.id, d.itemId), eq(inventoryItems.tenant_id, d.tenantId)))
    .limit(1);
  if (!existing) return NextResponse.json({ error: "SKU not found" }, { status: 404 });
  if (existing.entity_id !== d.entityId) {
    return NextResponse.json({ error: "Item does not belong to the selected entity." }, { status: 400 });
  }
  if (access.permissions.entityId && access.permissions.entityId !== existing.entity_id) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }

  // Enforce SAP OB52 Period Lock on direct stock movements
  const [entRow] = await db
    .select({ feature_flags: entities.feature_flags, is_gst_registered: entities.is_gst_registered })
    .from(entities)
    .where(and(eq(entities.id, existing.entity_id), eq(entities.tenant_id, d.tenantId)))
    .limit(1);
  if (entRow) {
    const flags = parseEntityFeatures(entRow.feature_flags, entRow.is_gst_registered);
    if (
      flags.booksLockedUntil &&
      /^\d{4}-\d{2}-\d{2}$/.test(flags.booksLockedUntil) &&
      d.movementDate <= flags.booksLockedUntil
    ) {
      return NextResponse.json(
        {
          error: `SAP OB52 Period Lock: Books are frozen up to ${flags.booksLockedUntil}. Cannot post stock movement dated ${d.movementDate}.`,
        },
        { status: 403 }
      );
    }
  }

  const baseUnit = existing.unit.trim().toUpperCase();
  let extraUnits: string[] = [];
  try {
    const parsedExtra = JSON.parse(existing.extra_units || "[]");
    if (Array.isArray(parsedExtra)) {
      extraUnits = parsedExtra.map((u) => String(u).trim().toUpperCase());
    }
  } catch {
    extraUnits = [];
  }
  const allowedUnits = new Set([baseUnit, ...extraUnits].filter(Boolean));
  const requestedUnitCode = (d.unitCode ? d.unitCode.trim().toUpperCase() : baseUnit);

  const primaryCompat = areUnitsCompatible(requestedUnitCode, baseUnit, extraUnits);
  if (!primaryCompat.compatible) {
    return NextResponse.json(
      {
        error: `Unit Locked: Item "${existing.name}" (${existing.sku}) accepts entries only in ${Array.from(allowedUnits).join(" / ")} (or standard equivalents). Cannot post movement in "${requestedUnitCode}".`,
      },
      { status: 400 }
    );
  }

  for (const [uKey, uVal] of Object.entries(d.unitQuantities || {})) {
    const cleanKey = uKey.trim().toUpperCase();
    const uCompat = areUnitsCompatible(cleanKey, baseUnit, extraUnits);
    if (Number(uVal) > 0 && !uCompat.compatible) {
      return NextResponse.json(
        {
          error: `Unit Locked: Item "${existing.name}" does not allow unit "${cleanKey}". Allowed units: ${Array.from(allowedUnits).join(", ")}.`,
        },
        { status: 400 }
      );
    }
  }

  const requiredUnits = [baseUnit, ...extraUnits];
  const mergedUnitMap = {
    [requestedUnitCode]: d.qty,
    ...d.unitQuantities,
  };

  for (const u of requiredUnits) {
    if (mergedUnitMap[u] === undefined || Number.isNaN(Number(mergedUnitMap[u]))) {
      const autoFactor = getStandardUnitConversionFactor(requestedUnitCode, u);
      if (autoFactor !== null && autoFactor > 0) {
        mergedUnitMap[u] = Number((d.qty * autoFactor).toFixed(4));
      } else {
        return NextResponse.json(
          {
            error: `Multi-unit mandatory validation: enter independent value for unit "${u}" (configured units: ${requiredUnits.join(", ")})`,
          },
          { status: 400 }
        );
      }
    }
  }

  const isOutward = d.movementType === "OUTWARD" || d.movementType === "TRANSFER_OUT";
  const isTransfer = d.movementType === "TRANSFER_IN" || d.movementType === "TRANSFER_OUT";
  const conv = convertQtyToBaseUnit({
    qty: d.qty,
    fromUnit: requestedUnitCode,
    baseUnit,
    historicalAvgBasePerFrom:
      Number(existing.conversion_numerator || 0) > 0 && Number(existing.conversion_denominator || 0) > 0
        ? Number(existing.conversion_numerator) / Number(existing.conversion_denominator)
        : null,
  });
  const effQty = conv.baseQty;
  const effCost = conv.factorUsed > 0 ? d.unitCost / conv.factorUsed : d.unitCost;

  const txResult = await db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT qty_on_hand, avg_cost FROM inventory_items WHERE id = ${existing.id}::uuid AND tenant_id = ${d.tenantId}::uuid FOR UPDATE`
    );
    const lockedRow = locked.rows?.[0] as { qty_on_hand?: string; avg_cost?: string } | undefined;
    const curQty = Number(lockedRow?.qty_on_hand ?? existing.qty_on_hand);
    const curAvg = Number(lockedRow?.avg_cost ?? existing.avg_cost);

    if (isOutward && !isTransfer && curQty < effQty && !d.allowNegativeStock) {
      return { ok: false as const, error: `Insufficient stock: on-hand ${curQty} ${existing.unit}` };
    }

    const isPhysical = d.movementType === "PHYSICAL_ADJUST";
    const physDiff = isPhysical ? Number((effQty - curQty).toFixed(4)) : 0;
    const newQty = isPhysical
      ? effQty
      : isTransfer
        ? curQty
        : d.movementType === "INWARD"
          ? curQty + effQty
          : curQty - effQty;
    const effectiveUnitCost = d.movementType === "INWARD" ? effCost : curAvg;
    const denom = Math.max(0, curQty) + effQty;
    const newAvgCost =
      d.movementType === "INWARD" && denom > 0
        ? (Math.max(0, curQty) * curAvg + effQty * effCost) / denom
        : curAvg;

    await tx
      .update(inventoryItems)
      .set({
        qty_on_hand: newQty.toFixed(4),
        avg_cost: Math.max(0, newAvgCost).toFixed(4),
        is_unit_locked: true,
      })
      .where(and(eq(inventoryItems.id, existing.id), eq(inventoryItems.tenant_id, d.tenantId)));

    await tx.insert(inventoryMovements).values({
      tenant_id: d.tenantId,
      entity_id: d.entityId,
      item_id: existing.id,
      godown_name: d.godownName.trim() || "Main Location",
      destination_godown_name: d.destinationGodownName.trim(),
      batch_name: d.batchName.trim() || "Primary Batch",
      movement_type: d.movementType,
      unit_code: requestedUnitCode,
      qty: d.qty.toFixed(4),
      alt_qty: (d.altQty || 0).toFixed(4),
      alt_unit_code: d.altUnitCode.trim().toUpperCase(),
      batch_phys_diff: physDiff.toFixed(4),
      unit_quantities: JSON.stringify(mergedUnitMap),
      unit_cost: effectiveUnitCost.toFixed(4),
      total_value: (isPhysical ? Math.abs(physDiff) * effectiveUnitCost : effQty * effectiveUnitCost).toFixed(2),
      movement_date: d.movementDate,
      reference_note: d.referenceNote,
    });

    return { ok: true as const, newQty, newAvgCost };
  });

  if (!txResult.ok) {
    return NextResponse.json({ error: txResult.error }, { status: 400 });
  }

  return NextResponse.json({
    ok: true,
    newQty: txResult.newQty,
    newAvgCost: txResult.newAvgCost,
    unitLocked: true,
    negativeStockFlagged: txResult.newQty < 0,
  });
}

export async function PATCH(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await ensureErpSchemaReady();

  const body = (await request.json().catch(() => null)) as {
    tenantId?: string;
    itemId?: string;
    sku?: string;
    name?: string;
    stockGroupName?: string;
    stockCategoryName?: string;
    hsnCode?: string;
    gstRate?: number;
    description?: string;
    imageUrl?: string;
    unit?: string;
    extraUnits?: string[];
    conversionNumerator?: number;
    conversionDenominator?: number;
    qtyOnHand?: number;
    unitCost?: number;
    rateSchedule?: Array<{
      effectiveFrom: string;
      effectiveTo?: string;
      periodLabel?: string;
      rate: number;
    }>;
    reorderLevel?: number;
    effectiveFrom?: string;
    gstRuleConfig?: {
      mode: "FLAT" | "VALUE_THRESHOLD" | "WEIGHT_CESS" | "AD_VALOREM_CESS";
      thresholdAmount?: number;
      thresholdUnit?: string;
      rateBelowOrEq?: number;
      rateAbove?: number;
      cessPct?: number;
      cessPerUnit?: number;
      cessUnit?: string;
      note?: string;
    };
  } | null;
  if (!body?.tenantId || !UUID_RE.test(body.tenantId) || !body.itemId || !UUID_RE.test(body.itemId)) {
    return NextResponse.json({ error: "Valid tenantId and itemId UUIDs required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "RBAC: inventory update permission denied" }, { status: 403 });
  }

  const [item] = await db
    .select()
    .from(inventoryItems)
    .where(and(eq(inventoryItems.id, body.itemId), eq(inventoryItems.tenant_id, body.tenantId)))
    .limit(1);
  if (!item) return NextResponse.json({ error: "Item not found" }, { status: 404 });
  if (access.permissions.entityId && access.permissions.entityId !== item.entity_id) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }

  const updates: Partial<typeof inventoryItems.$inferInsert> = {};
  if (typeof body.sku === "string" && body.sku.trim()) {
    const normalizedSku = body.sku.trim().toUpperCase();
    if (normalizedSku !== item.sku.trim().toUpperCase()) {
      const entityItems = await db
        .select({ id: inventoryItems.id, sku: inventoryItems.sku, name: inventoryItems.name })
        .from(inventoryItems)
        .where(and(eq(inventoryItems.tenant_id, body.tenantId), eq(inventoryItems.entity_id, item.entity_id)));
      const dup = entityItems.find((x) => x.id !== item.id && x.sku.trim().toUpperCase() === normalizedSku);
      if (dup) {
        return NextResponse.json(
          { error: `SKU ID "${normalizedSku}" already belongs to "${dup.name}". Each SKU ID must be unique.` },
          { status: 409 }
        );
      }
      updates.sku = normalizedSku;
    }
  }
  if (typeof body.name === "string" && body.name.trim()) updates.name = body.name.trim();
  if (typeof body.description === "string") updates.description = body.description;
  if (typeof body.imageUrl === "string") updates.image_url = body.imageUrl;
  if (typeof body.stockGroupName === "string") updates.stock_group_name = body.stockGroupName.trim();
  if (typeof body.stockCategoryName === "string") updates.stock_category_name = body.stockCategoryName.trim();

  // Conditional Unit Lock: Unit CAN be edited only before ANY inventory movement or voucher line exists for this item.
  const wantsUnitChange =
    typeof body.unit === "string" &&
    Boolean(body.unit.trim()) &&
    body.unit.trim().toUpperCase() !== item.unit.trim().toUpperCase();
  const prevExtraNormalized = (() => {
    try {
      return (JSON.parse(item.extra_units || "[]") as string[]).map((u) => u.trim().toUpperCase()).filter(Boolean);
    } catch {
      return [];
    }
  })();
  const nextBaseUnitCandidate =
    typeof body.unit === "string" && body.unit.trim()
      ? body.unit.trim().toUpperCase()
      : item.unit.trim().toUpperCase();
  const nextExtraCandidate = Array.isArray(body.extraUnits)
    ? Array.from(
        new Set(
          body.extraUnits
            .map((u) => String(u || "").replace(/[\u0000-\u001F\u007F]+/g, "").trim().toUpperCase())
            .filter((u) => u && u !== nextBaseUnitCandidate && !/^(NONE|NOT APPLICABLE)$/i.test(u))
        )
      )
    : prevExtraNormalized;
  const wantsExtraUnitChange =
    Array.isArray(body.extraUnits) &&
    JSON.stringify(nextExtraCandidate) !== JSON.stringify(prevExtraNormalized);

  if (wantsUnitChange || wantsExtraUnitChange) {
    const [{ movCount }] = await db
      .select({ movCount: sql<number>`count(*)::int` })
      .from(inventoryMovements)
      .where(eq(inventoryMovements.item_id, item.id));
    const [{ vLineCount }] = await db
      .select({ vLineCount: sql<number>`count(*)::int` })
      .from(voucherInventoryLines)
      .where(eq(voucherInventoryLines.item_id, item.id));

    if (item.is_unit_locked || movCount > 0 || vLineCount > 0) {
      return NextResponse.json(
        {
          error: `Unit "${item.unit}" is locked on "${item.name}" because ${movCount + vLineCount || 1} accounting/stock entries already exist. To rename "${item.unit}" across all items and entries, edit it in Unit Master.`,
        },
        { status: 409 }
      );
    }

    if (wantsUnitChange && body.unit) {
      const requestedUnit = body.unit.trim().toUpperCase();
      const um = await resolveOrCreateUnitMaster(db, body.tenantId, item.entity_id, requestedUnit);
      updates.unit = requestedUnit;
      updates.unit_id = um?.id ?? null;
    }
    if (wantsExtraUnitChange) {
      updates.extra_units = JSON.stringify(nextExtraCandidate);
      const addUm =
        nextExtraCandidate.length > 0
          ? await resolveOrCreateUnitMaster(db, body.tenantId, item.entity_id, nextExtraCandidate[0])
          : null;
      updates.additional_unit_id = addUm?.id ?? null;
    }
  }
  if (typeof body.qtyOnHand === "number" && Number.isFinite(body.qtyOnHand)) {
    updates.qty_on_hand = body.qtyOnHand.toFixed(4);
  }
  if (typeof body.reorderLevel === "number" && Number.isFinite(body.reorderLevel)) {
    updates.reorder_level = Math.max(0, body.reorderLevel).toFixed(2);
  }
  if (typeof body.conversionNumerator === "number" && Number.isFinite(body.conversionNumerator) && body.conversionNumerator > 0) {
    updates.conversion_numerator = body.conversionNumerator.toFixed(4);
  }
  if (typeof body.conversionDenominator === "number" && Number.isFinite(body.conversionDenominator) && body.conversionDenominator > 0) {
    updates.conversion_denominator = body.conversionDenominator.toFixed(4);
  }

  const baseEffective =
    item.effective_from || item.created_at.toISOString().slice(0, 10);
  const resolvedEffective =
    typeof body.effectiveFrom === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.effectiveFrom)
      ? body.effectiveFrom
      : baseEffective;

  if (typeof body.effectiveFrom === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.effectiveFrom)) {
    updates.effective_from = body.effectiveFrom;
  }

  if (typeof body.hsnCode === "string") {
    const nextHsn = body.hsnCode.trim();
    const prevHsn = (item.hsn_code || "").trim();
    updates.hsn_code = nextHsn;
    if (nextHsn) {
      let hsnHistory: Array<{ effectiveFrom: string; hsnCode: string }> = [];
      try {
        hsnHistory = JSON.parse(item.hsn_history || "[]");
      } catch {
        hsnHistory = [];
      }
      if (hsnHistory.length === 0 && prevHsn) {
        hsnHistory.push({ effectiveFrom: baseEffective, hsnCode: prevHsn });
      }
      if (nextHsn !== prevHsn || hsnHistory.length === 0) {
        hsnHistory = hsnHistory.filter((h) => h.effectiveFrom !== resolvedEffective);
        hsnHistory.push({ effectiveFrom: resolvedEffective, hsnCode: nextHsn });
        hsnHistory.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
        updates.hsn_history = JSON.stringify(hsnHistory);
      }
    }
  }

  if (Array.isArray(body.rateSchedule) && body.rateSchedule.length > 0) {
    const cleaned = body.rateSchedule
      .filter((r) => Boolean(r.effectiveFrom))
      .map((r) => ({
        effectiveFrom: r.effectiveFrom,
        ...(r.effectiveTo ? { effectiveTo: r.effectiveTo } : {}),
        ...(r.periodLabel ? { periodLabel: r.periodLabel } : {}),
        rate: Number(Math.max(0, Number(r.rate) || 0).toFixed(2)),
        source: "standard",
      }))
      .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
    if (cleaned.length > 0) {
      updates.rate_history = JSON.stringify(cleaned);
      updates.avg_cost = Number(cleaned[cleaned.length - 1].rate).toFixed(4);
    }
  } else if (typeof body.unitCost === "number" && Number.isFinite(body.unitCost)) {
    const nextCost = Number(Math.max(0, body.unitCost).toFixed(4));
    const prevCost = Number(item.avg_cost || 0);
    updates.avg_cost = nextCost.toFixed(4);
    let rateHistory: Array<{ effectiveFrom: string; rate: number; source?: string }> = [];
    try {
      rateHistory = JSON.parse(item.rate_history || "[]");
    } catch {
      rateHistory = [];
    }
    if (rateHistory.length === 0) {
      rateHistory.push({ effectiveFrom: baseEffective, rate: prevCost, source: "initial" });
    }
    if (Math.abs(nextCost - prevCost) > 0.001 || rateHistory.length === 0) {
      rateHistory = rateHistory.filter((h) => h.effectiveFrom !== resolvedEffective);
      rateHistory.push({ effectiveFrom: resolvedEffective, rate: nextCost, source: "alter" });
      rateHistory.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
      updates.rate_history = JSON.stringify(rateHistory);
    }
  }

  if (body.gstRate !== undefined && Number.isFinite(Number(body.gstRate))) {
    const nextRate = Number(Number(body.gstRate).toFixed(2));
    if (nextRate < 0 || nextRate > 40) {
      return NextResponse.json({ error: "GST rate must be between 0% and 40%." }, { status: 400 });
    }
    const prevRate = Number(item.gst_rate || 0);
    updates.gst_rate = nextRate.toFixed(2);
    let gstHistory: Array<{ effectiveFrom: string; gstRate: number; gstRuleConfig?: Record<string, unknown> }> = [];
    try {
      gstHistory = JSON.parse(item.gst_rate_history || "[]");
    } catch {
      gstHistory = [];
    }
    if (gstHistory.length === 0) {
      gstHistory.push({ effectiveFrom: baseEffective, gstRate: prevRate });
    }
    if (Math.abs(nextRate - prevRate) > 0.001 || gstHistory.length === 0 || body.gstRuleConfig) {
      gstHistory = gstHistory.filter((h) => h.effectiveFrom !== resolvedEffective);
      gstHistory.push({
        effectiveFrom: resolvedEffective,
        gstRate: nextRate,
        ...(body.gstRuleConfig ? { gstRuleConfig: body.gstRuleConfig as Record<string, unknown> } : {}),
      });
      gstHistory.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
      updates.gst_rate_history = JSON.stringify(gstHistory);
    }
  }

  if (Object.keys(updates).length === 0) {
    return NextResponse.json({ error: "No fields to update" }, { status: 400 });
  }

  const [updated] = await db
    .update(inventoryItems)
    .set(updates)
    .where(eq(inventoryItems.id, item.id))
    .returning();

  if (updated) {
    await appendTamperEvidentAuditLog({
      tenantId: body.tenantId,
      actorUserId: user.id,
      actorEmail: user.email,
      action: "UPDATE_STOCK_ITEM",
      resourceType: "INVENTORY_ITEM",
      resourceId: updated.id,
      summary: `Altered stock item "${updated.name}" (${updated.sku}) HSN:${updated.hsn_code} GST:${updated.gst_rate}%`,
      before: {
        name: item.name,
        sku: item.sku,
        unit: item.unit,
        extra_units: item.extra_units,
        hsn_code: item.hsn_code,
        gst_rate: item.gst_rate,
        avg_cost: item.avg_cost,
        stock_group_name: item.stock_group_name,
        stock_category_name: item.stock_category_name,
        description: item.description,
        effective_from: item.effective_from,
      },
      after: {
        name: updated.name,
        sku: updated.sku,
        unit: updated.unit,
        extra_units: updated.extra_units,
        hsn_code: updated.hsn_code,
        gst_rate: updated.gst_rate,
        avg_cost: updated.avg_cost,
        stock_group_name: updated.stock_group_name,
        stock_category_name: updated.stock_category_name,
        description: updated.description,
        effective_from: updated.effective_from,
      },
    });
  }

  return NextResponse.json({ ok: true, item: updated });
}
