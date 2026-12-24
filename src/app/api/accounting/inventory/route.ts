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
} from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import {
  areUnitsCompatible,
  canonicalItemGroupKey,
  canonicalizeUnderscoreItemName,
  getStandardUnitConversionFactor,
} from "@/lib/unit-conversion";
import { requireSessionUser } from "@/lib/auth/server";

const createItemSchema = z.object({
  action: z.literal("create_item"),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  sku: z.string().min(2).max(40),
  name: z.string().min(2).max(160),
  stockGroupName: z.string().max(120).optional().default(""),
  stockCategoryName: z.string().max(120).optional().default(""),
  hsnCode: z.string().min(2).max(12).default("8471"),
  gstRate: z.number().min(0).max(28).default(18),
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
    .where(and(eq(unitMasters.tenant_id, tenantId), eq(unitMasters.symbol, symbol)))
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
  const stockGroup = (url.searchParams.get("stockGroup") || "").trim();
  const page = Math.max(1, Number(url.searchParams.get("page") || "1") || 1);
  const limit = Math.min(200, Math.max(1, Number(url.searchParams.get("limit") || "50") || 50));

  if (!tenantId) return NextResponse.json({ error: "tenantId required" }, { status: 400 });
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  await ensureErpSchemaReady();

  const conditions = [eq(inventoryItems.tenant_id, tenantId)];
  if (entityId) conditions.push(eq(inventoryItems.entity_id, entityId));
  if (stockGroup && stockGroup !== "ALL") {
    conditions.push(eq(inventoryItems.stock_group_name, stockGroup));
  }
  if (search) {
    const pattern = `%${search}%`;
    const searchCond = or(
      ilike(inventoryItems.name, pattern),
      ilike(inventoryItems.sku, pattern),
      ilike(inventoryItems.hsn_code, pattern),
      ilike(inventoryItems.stock_group_name, pattern)
    );
    if (searchCond) conditions.push(searchCond);
  }

  const whereClause = and(...conditions);
  const [{ totalCount }] = await db
    .select({ totalCount: sql<number>`count(*)::int` })
    .from(inventoryItems)
    .where(whereClause);

  const items = await db
    .select()
    .from(inventoryItems)
    .where(whereClause)
    .orderBy(asc(inventoryItems.name))
    .limit(limit)
    .offset((page - 1) * limit);

  return NextResponse.json({
    items,
    totalCount,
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

  if (body?.action === "merge_underscore_items") {
    const mergeSchema = z.object({
      action: z.literal("merge_underscore_items"),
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
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const allItems = await db
      .select()
      .from(inventoryItems)
      .where(
        md.entityId
          ? and(eq(inventoryItems.tenant_id, md.tenantId), eq(inventoryItems.entity_id, md.entityId))
          : eq(inventoryItems.tenant_id, md.tenantId)
      );

    const grouped = new Map<string, typeof allItems>();
    for (const it of allItems) {
      const cKey = canonicalItemGroupKey(it.name) || it.name.trim().toUpperCase();
      const mapKey = `${it.entity_id}::${cKey}`;
      const arr = grouped.get(mapKey) ?? [];
      arr.push(it);
      grouped.set(mapKey, arr);
    }

    let groupsMerged = 0;
    let itemsRemoved = 0;
    let renamedSingletons = 0;
    let voucherLinesUpdated = 0;
    let movementsUpdated = 0;
    const sampleMerges: Array<{ canonicalName: string; mergedVariants: string[] }> = [];

    const executeMergeGroup = async (
      tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
      groupRows: typeof allItems
    ) => {
      const cleanName = canonicalizeUnderscoreItemName(groupRows[0].name) || groupRows[0].name.trim();
      const exactSurvivor = groupRows.find((r) => r.name.trim() === cleanName);
      const nonUnder = groupRows.find((r) => !r.name.includes("_"));
      const sortedByShortest = [...groupRows].sort(
        (a, b) => a.name.length - b.name.length || a.created_at.getTime() - b.created_at.getTime()
      );
      const survivor = exactSurvivor ?? nonUnder ?? sortedByShortest[0];
      const dupIds = groupRows.filter((r) => r.id !== survivor.id).map((r) => r.id);
      const allIds = groupRows.map((r) => r.id);
      const needsNameFix = groupRows.some((r) => r.name !== cleanName);

      if (dupIds.length === 0 && !needsNameFix) return;

      if (dupIds.length > 0) {
        groupsMerged++;
        itemsRemoved += dupIds.length;
      } else if (needsNameFix) {
        renamedSingletons++;
      }

      if (sampleMerges.length < 15) {
        sampleMerges.push({
          canonicalName: cleanName,
          mergedVariants: groupRows.map((r) => `${r.name} (${r.unit})`),
        });
      }
      if (md.dryRun) return;

      const baseU = survivor.unit.trim().toUpperCase() || "PCS";
      const unitSet = new Set<string>([baseU]);
      for (const r of groupRows) {
        const u = r.unit.trim().toUpperCase();
        if (u) unitSet.add(u);
        try {
          const ex = JSON.parse(r.extra_units || "[]") as string[];
          for (const eu of ex) if (eu?.trim()) unitSet.add(eu.trim().toUpperCase());
        } catch {
          // ignore
        }
      }
      const mergedExtra = Array.from(unitSet).filter((u) => u && u !== baseU);

      let sumQty = 0;
      let sumVal = 0;
      let anyLocked = Boolean(survivor.is_unit_locked);
      for (const r of groupRows) {
        if (r.is_unit_locked) anyLocked = true;
        const ru = r.unit.trim().toUpperCase() || baseU;
        const q = Number(r.qty_on_hand || 0);
        const c = Number(r.avg_cost || 0);
        const factor = ru === baseU ? 1 : getStandardUnitConversionFactor(ru, baseU);
        if (factor && factor > 0) {
          sumQty += q * factor;
          sumVal += q * c;
        } else if (r.id === survivor.id) {
          sumQty += q;
          sumVal += q * c;
        }
      }
      const weightedAvg = sumQty > 0 ? Math.max(0, sumVal / sumQty) : Number(survivor.avg_cost || 0);

      const vLineUpdateRes = await tx
        .update(voucherInventoryLines)
        .set({ item_id: survivor.id, item_name: cleanName })
        .where(
          and(
            eq(voucherInventoryLines.tenant_id, md.tenantId),
            eq(voucherInventoryLines.entity_id, survivor.entity_id),
            inArray(voucherInventoryLines.item_id, allIds)
          )
        )
        .returning({ id: voucherInventoryLines.id });
      voucherLinesUpdated += vLineUpdateRes.length;

      // Also unify unlinked voucher_inventory_lines matching the merged variant names
      const variantUpperNames = Array.from(new Set(groupRows.map((r) => r.name.trim())));
      const unlinkedRes = await tx
        .update(voucherInventoryLines)
        .set({ item_id: survivor.id, item_name: cleanName })
        .where(
          and(
            eq(voucherInventoryLines.tenant_id, md.tenantId),
            eq(voucherInventoryLines.entity_id, survivor.entity_id),
            inArray(voucherInventoryLines.item_name, variantUpperNames)
          )
        )
        .returning({ id: voucherInventoryLines.id });
      voucherLinesUpdated += unlinkedRes.length;

      if (dupIds.length > 0) {
        const movRes = await tx
          .update(inventoryMovements)
          .set({ item_id: survivor.id })
          .where(
            and(
              eq(inventoryMovements.tenant_id, md.tenantId),
              inArray(inventoryMovements.item_id, dupIds)
            )
          )
          .returning({ id: inventoryMovements.id });
        movementsUpdated += movRes.length;

        await tx
          .delete(inventoryItems)
          .where(and(eq(inventoryItems.tenant_id, md.tenantId), inArray(inventoryItems.id, dupIds)));
      }

      await tx
        .update(inventoryItems)
        .set({
          name: cleanName,
          extra_units: JSON.stringify(mergedExtra),
          qty_on_hand: sumQty.toFixed(4),
          avg_cost: weightedAvg.toFixed(4),
          is_unit_locked: anyLocked,
        })
        .where(eq(inventoryItems.id, survivor.id));
    };

    if (md.dryRun) {
      for (const groupRows of grouped.values()) {
        await executeMergeGroup(db as unknown as Parameters<Parameters<typeof db.transaction>[0]>[0], groupRows);
      }
    } else {
      await db.transaction(async (tx) => {
        for (const groupRows of grouped.values()) {
          await executeMergeGroup(tx, groupRows);
        }
      });
    }

    return NextResponse.json({
      ok: true,
      dryRun: md.dryRun,
      totalItemsBefore: allItems.length,
      totalItemsAfter: allItems.length - itemsRemoved,
      groupsMerged,
      itemsRemoved,
      renamedSingletons,
      voucherLinesUpdated,
      movementsUpdated,
      sampleMerges,
    });
  }

  if (body?.action === "create_item") {
    const parsed = createItemSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
    const d = parsed.data;
    const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
    if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

    const cleanExtra = Array.from(
      new Set(d.extraUnits.map((u) => u.trim().toUpperCase()).filter((u) => u && u !== d.unit.toUpperCase()))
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
    const initialEffectiveFrom =
      d.effectiveFrom && /^\d{4}-\d{2}-\d{2}$/.test(d.effectiveFrom)
        ? d.effectiveFrom
        : entityRow?.books_beginning_from || "2026-04-01";

    const item = await db.transaction(async (tx) => {
      const normalizedUnit = d.unit.trim().toUpperCase();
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
          hsn_code: d.hsnCode,
          hsn_history: JSON.stringify([
            { effectiveFrom: initialEffectiveFrom, hsnCode: d.hsnCode },
          ]),
          gst_rate: d.gstRate.toFixed(2),
          gst_rate_history: JSON.stringify([
            { effectiveFrom: initialEffectiveFrom, gstRate: d.gstRate },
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

    return NextResponse.json({ ok: true, item }, { status: 201 });
  }

  const parsed = postMovementSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  const d = parsed.data;

  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const [existing] = await db
    .select()
    .from(inventoryItems)
    .where(and(eq(inventoryItems.id, d.itemId), eq(inventoryItems.tenant_id, d.tenantId)))
    .limit(1);
  if (!existing) return NextResponse.json({ error: "SKU not found" }, { status: 404 });

  const baseUnit = existing.unit.trim().toUpperCase();
  const extraUnits: string[] = (JSON.parse(existing.extra_units || "[]") as string[]).map((u) =>
    u.trim().toUpperCase()
  );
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
      return NextResponse.json(
        {
          error: `Multi-unit mandatory validation: enter independent value for unit "${u}" (configured units: ${requiredUnits.join(", ")})`,
        },
        { status: 400 }
      );
    }
  }

  const curQty = Number(existing.qty_on_hand);
  const curAvg = Number(existing.avg_cost);

  const isOutward = d.movementType === "OUTWARD" || d.movementType === "TRANSFER_OUT";
  const isTransfer = d.movementType === "TRANSFER_IN" || d.movementType === "TRANSFER_OUT";
  if (isOutward && !isTransfer && curQty < d.qty && !d.allowNegativeStock) {
    return NextResponse.json(
      { error: `Insufficient stock: on-hand ${curQty} ${existing.unit}` },
      { status: 400 }
    );
  }

  const newQty =
    d.movementType === "PHYSICAL_ADJUST"
      ? curQty
      : isTransfer
        ? curQty
        : d.movementType === "INWARD"
          ? curQty + d.qty
          : curQty - d.qty;
  const effectiveUnitCost = d.movementType === "INWARD" ? d.unitCost : curAvg;
  const newAvgCost =
    d.movementType === "INWARD" && newQty > 0
      ? (Math.max(0, curQty) * curAvg + d.qty * d.unitCost) / newQty
      : curAvg;

  await db.transaction(async (tx) => {
    await tx
      .update(inventoryItems)
      .set({
        qty_on_hand: newQty.toFixed(4),
        avg_cost: Math.max(0, newAvgCost).toFixed(4),
        is_unit_locked: true,
      })
      .where(eq(inventoryItems.id, existing.id));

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
      unit_quantities: JSON.stringify(mergedUnitMap),
      unit_cost: effectiveUnitCost.toFixed(4),
      total_value: (d.qty * effectiveUnitCost).toFixed(2),
      movement_date: d.movementDate,
      reference_note: d.referenceNote,
    });
  });

  return NextResponse.json({
    ok: true,
    newQty,
    newAvgCost,
    unitLocked: true,
    negativeStockFlagged: newQty < 0,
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
  } | null;
  if (!body?.tenantId || !body.itemId) {
    return NextResponse.json({ error: "tenantId and itemId required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const [item] = await db
    .select()
    .from(inventoryItems)
    .where(and(eq(inventoryItems.id, body.itemId), eq(inventoryItems.tenant_id, body.tenantId)))
    .limit(1);
  if (!item) return NextResponse.json({ error: "Item not found" }, { status: 404 });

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
            .map((u) => u.trim().toUpperCase())
            .filter((u) => u && u !== nextBaseUnitCandidate)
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
    updates.qty_on_hand = body.qtyOnHand.toFixed(2);
  }
  if (typeof body.reorderLevel === "number" && Number.isFinite(body.reorderLevel)) {
    updates.reorder_level = Math.max(0, body.reorderLevel).toFixed(2);
  }
  if (typeof body.conversionNumerator === "number" && body.conversionNumerator > 0) {
    updates.conversion_numerator = body.conversionNumerator.toFixed(4);
  }
  if (typeof body.conversionDenominator === "number" && body.conversionDenominator > 0) {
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

  if (typeof body.hsnCode === "string" && body.hsnCode.trim()) {
    const nextHsn = body.hsnCode.trim();
    const prevHsn = item.hsn_code.trim();
    updates.hsn_code = nextHsn;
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
      updates.avg_cost = Number(cleaned[cleaned.length - 1].rate).toFixed(2);
    }
  } else if (typeof body.unitCost === "number" && Number.isFinite(body.unitCost)) {
    const nextCost = Number(Math.max(0, body.unitCost).toFixed(2));
    const prevCost = Number(item.avg_cost || 0);
    updates.avg_cost = nextCost.toFixed(2);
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
    const prevRate = Number(item.gst_rate || 0);
    updates.gst_rate = nextRate.toFixed(2);
    let gstHistory: Array<{ effectiveFrom: string; gstRate: number }> = [];
    try {
      gstHistory = JSON.parse(item.gst_rate_history || "[]");
    } catch {
      gstHistory = [];
    }
    if (gstHistory.length === 0) {
      gstHistory.push({ effectiveFrom: baseEffective, gstRate: prevRate });
    }
    if (Math.abs(nextRate - prevRate) > 0.001 || gstHistory.length === 0) {
      gstHistory = gstHistory.filter((h) => h.effectiveFrom !== resolvedEffective);
      gstHistory.push({ effectiveFrom: resolvedEffective, gstRate: nextRate });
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

  return NextResponse.json({ ok: true, item: updated });
}
