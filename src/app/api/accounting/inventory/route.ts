import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { db, inventoryItems, inventoryMovements } from "@/db";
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
  reorderLevel: z.number().min(0).default(5),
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

    const item = await db.transaction(async (tx) => {
      const [created] = await tx
        .insert(inventoryItems)
        .values({
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          sku: normalizedSku,
          name: d.name.trim(),
          hsn_code: d.hsnCode,
          gst_rate: d.gstRate.toFixed(2),
          gst_rate_history: JSON.stringify([
            { effectiveFrom: new Date().toISOString().slice(0, 10), gstRate: d.gstRate },
          ]),
          description: d.description,
          image_url: d.imageUrl,
          unit: d.unit.toUpperCase(),
          extra_units: JSON.stringify(cleanExtra),
          qty_on_hand: d.openingQty.toFixed(2),
          avg_cost: d.unitCost.toFixed(2),
          reorder_level: d.reorderLevel.toFixed(2),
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
    effectiveFrom?: string;
    gstRate?: number;
  } | null;
  if (!body?.tenantId || !body.itemId || !body.effectiveFrom || body.gstRate === undefined) {
    return NextResponse.json({ error: "tenantId, itemId, effectiveFrom, gstRate required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const [item] = await db
    .select()
    .from(inventoryItems)
    .where(and(eq(inventoryItems.id, body.itemId), eq(inventoryItems.tenant_id, body.tenantId)))
    .limit(1);
  if (!item) return NextResponse.json({ error: "Item not found" }, { status: 404 });

  const history = JSON.parse(item.gst_rate_history || "[]") as Array<{
    effectiveFrom: string;
    gstRate: number;
  }>;
  history.push({ effectiveFrom: body.effectiveFrom, gstRate: Number(body.gstRate) });
  history.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));

  const [updated] = await db
    .update(inventoryItems)
    .set({
      gst_rate: Number(body.gstRate).toFixed(2),
      gst_rate_history: JSON.stringify(history),
    })
    .where(eq(inventoryItems.id, item.id))
    .returning();

  return NextResponse.json({ ok: true, item: updated });
}
