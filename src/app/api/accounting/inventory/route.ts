import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, entities, inventoryItems, inventoryMovements } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";

const createItemSchema = z.object({
  action: z.literal("create_item"),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  sku: z.string().min(2).max(40),
  name: z.string().min(2).max(160),
  hsnCode: z.string().min(2).max(12).default("8471"),
  gstRate: z.number().min(0).max(28).default(18),
  description: z.string().max(1000).optional().default(""),
  imageUrl: z.string().max(500).optional().default(""),
  unit: z.string().min(1).max(12).default("NOS"),
  extraUnits: z.array(z.string().min(1).max(12)).optional().default([]),
  openingQty: z.number().min(0).default(0),
  unitCost: z.number().min(0).default(0),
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
  movementType: z.enum(["INWARD", "OUTWARD"]),
  qty: z.number().positive(),
  unitQuantities: z.record(z.string(), z.number().nonnegative()).optional().default({}),
  unitCost: z.number().min(0).default(0),
  movementDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  referenceNote: z.string().max(200).optional().default(""),
  allowNegativeStock: z.boolean().optional().default(true),
});

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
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
      const [created] = await tx
        .insert(inventoryItems)
        .values({
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          sku: normalizedSku,
          name: d.name.trim(),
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
          unit: d.unit.toUpperCase(),
          extra_units: JSON.stringify(cleanExtra),
          qty_on_hand: d.openingQty.toFixed(2),
          avg_cost: d.unitCost.toFixed(2),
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

      if (d.openingQty > 0) {
        await tx.insert(inventoryMovements).values({
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          item_id: created.id,
          movement_type: "INWARD",
          qty: d.openingQty.toFixed(2),
          unit_quantities: JSON.stringify({ [d.unit.toUpperCase()]: d.openingQty }),
          unit_cost: d.unitCost.toFixed(2),
          total_value: (d.openingQty * d.unitCost).toFixed(2),
          movement_date: new Date().toISOString().slice(0, 10),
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

  const extraUnits: string[] = JSON.parse(existing.extra_units || "[]");
  const requiredUnits = [existing.unit, ...extraUnits];
  const mergedUnitMap = {
    [existing.unit]: d.qty,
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

  if (d.movementType === "OUTWARD" && curQty < d.qty && !d.allowNegativeStock) {
    return NextResponse.json(
      { error: `Insufficient stock: on-hand ${curQty} ${existing.unit}` },
      { status: 400 }
    );
  }

  const newQty = d.movementType === "INWARD" ? curQty + d.qty : curQty - d.qty;
  const effectiveUnitCost = d.movementType === "INWARD" ? d.unitCost : curAvg;
  const newAvgCost =
    d.movementType === "INWARD" && newQty > 0
      ? (Math.max(0, curQty) * curAvg + d.qty * d.unitCost) / newQty
      : curAvg;

  await db.transaction(async (tx) => {
    await tx
      .update(inventoryItems)
      .set({
        qty_on_hand: newQty.toFixed(2),
        avg_cost: Math.max(0, newAvgCost).toFixed(2),
      })
      .where(eq(inventoryItems.id, existing.id));

    await tx.insert(inventoryMovements).values({
      tenant_id: d.tenantId,
      entity_id: d.entityId,
      item_id: existing.id,
      movement_type: d.movementType,
      qty: d.qty.toFixed(2),
      unit_quantities: JSON.stringify(mergedUnitMap),
      unit_cost: effectiveUnitCost.toFixed(2),
      total_value: (d.qty * effectiveUnitCost).toFixed(2),
      movement_date: d.movementDate,
      reference_note: d.referenceNote,
    });
  });

  return NextResponse.json({ ok: true, newQty, newAvgCost, negativeStockFlagged: newQty < 0 });
}

export async function PATCH(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as {
    tenantId?: string;
    itemId?: string;
    sku?: string;
    name?: string;
    hsnCode?: string;
    gstRate?: number;
    description?: string;
    imageUrl?: string;
    unit?: string;
    extraUnits?: string[];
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
  if (typeof body.unit === "string" && body.unit.trim()) {
    const requestedUnit = body.unit.trim().toUpperCase();
    if (requestedUnit !== item.unit.toUpperCase()) {
      return NextResponse.json(
        {
          error: `Unit "${item.unit}" is permanently locked after item creation and cannot be changed to "${requestedUnit}".`,
        },
        { status: 400 }
      );
    }
  }
  if (Array.isArray(body.extraUnits)) {
    const baseUnit = (updates.unit ?? item.unit).toUpperCase();
    const cleanExtra = Array.from(
      new Set(body.extraUnits.map((u) => u.trim().toUpperCase()).filter((u) => u && u !== baseUnit))
    );
    updates.extra_units = JSON.stringify(cleanExtra);
  }
  if (typeof body.qtyOnHand === "number" && Number.isFinite(body.qtyOnHand)) {
    updates.qty_on_hand = body.qtyOnHand.toFixed(2);
  }
  if (typeof body.reorderLevel === "number" && Number.isFinite(body.reorderLevel)) {
    updates.reorder_level = Math.max(0, body.reorderLevel).toFixed(2);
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
