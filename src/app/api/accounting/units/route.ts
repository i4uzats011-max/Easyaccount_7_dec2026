import { NextResponse, connection } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import {
  db,
  inventoryItems,
  inventoryMovements,
  unitMasters,
  voucherInventoryLines,
} from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";

const createUnitSchema = z.object({
  tenantId: z.string().uuid(),
  entityId: z.string().uuid().nullable().optional(),
  symbol: z.string().min(1).max(16),
  formalName: z.string().max(64).optional().default(""),
  uqcCode: z.string().max(32).optional().default("NOS-NUMBERS"),
  decimalPlaces: z.number().int().min(0).max(6).optional().default(2),
  isSimpleUnit: z.boolean().optional().default(true),
  baseUnitId: z.string().uuid().nullable().optional(),
  conversionFactor: z.number().positive().optional().default(1),
});

const updateUnitSchema = z.object({
  tenantId: z.string().uuid(),
  unitId: z.string().uuid(),
  symbol: z.string().min(1).max(16).optional(),
  formalName: z.string().max(64).optional(),
  uqcCode: z.string().max(32).optional(),
  decimalPlaces: z.number().int().min(0).max(6).optional(),
  isSimpleUnit: z.boolean().optional(),
  baseUnitId: z.string().uuid().nullable().optional(),
  conversionFactor: z.number().positive().optional(),
  cascadeToItemsAndEntries: z.boolean().optional().default(true),
});

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  if (!tenantId || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(tenantId)) {
    return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  const branchEntityId = access.permissions.entityId;
  await ensureErpSchemaReady();
  const [units, itemCounts] = await Promise.all([
    db.select().from(unitMasters).where(eq(unitMasters.tenant_id, tenantId)),
    db
      .select({
        unit: inventoryItems.unit,
        count: sql<number>`count(*)::int`,
        lockedCount: sql<number>`count(*) FILTER (WHERE ${inventoryItems.is_unit_locked} = true)::int`,
      })
      .from(inventoryItems)
      .where(
        branchEntityId
          ? and(eq(inventoryItems.tenant_id, tenantId), eq(inventoryItems.entity_id, branchEntityId))
          : eq(inventoryItems.tenant_id, tenantId)
      )
      .groupBy(inventoryItems.unit),
  ]);

  const countMap = new Map(itemCounts.map((c) => [c.unit.toUpperCase(), c]));
  const enriched = units.map((u) => {
    const c = countMap.get(u.symbol.toUpperCase());
    return {
      ...u,
      linkedItemsCount: c?.count ?? 0,
      lockedItemsCount: c?.lockedCount ?? 0,
    };
  });

  return NextResponse.json({ units: enriched });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = createUnitSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (access.permissions.entityId && (!d.entityId || access.permissions.entityId !== d.entityId)) {
    return NextResponse.json({ error: "Branch-restricted user must create units inside their assigned entity." }, { status: 403 });
  }

  await ensureErpSchemaReady();
  const cleanSymbol = d.symbol.replace(/[\u0000-\u001F\u007F]+/g, "").trim().toUpperCase();
  if (!cleanSymbol || /^(NONE|NOT APPLICABLE)$/i.test(cleanSymbol)) {
    return NextResponse.json({ error: "Provide a valid unit symbol (e.g. PCS, KGS, BOX)." }, { status: 400 });
  }
  const existing = await db
    .select()
    .from(unitMasters)
    .where(and(eq(unitMasters.tenant_id, d.tenantId), eq(unitMasters.symbol, cleanSymbol)))
    .limit(1);

  if (existing.length > 0) {
    return NextResponse.json({ error: `Unit "${cleanSymbol}" already exists.` }, { status: 409 });
  }

  const [created] = await db
    .insert(unitMasters)
    .values({
      tenant_id: d.tenantId,
      entity_id: d.entityId ?? null,
      symbol: cleanSymbol,
      formal_name: d.formalName.trim() || cleanSymbol,
      uqc_code: d.uqcCode.trim().toUpperCase(),
      decimal_places: d.decimalPlaces,
      is_simple_unit: d.isSimpleUnit,
      base_unit_id: d.baseUnitId ?? null,
      conversion_factor: d.conversionFactor.toFixed(4),
    })
    .returning();

  return NextResponse.json({ ok: true, unit: created }, { status: 201 });
}

/**
 * Updates a Unit Master and automatically cascades unit symbol changes across all linked
 * inventory items, extra_units, inventory_movements, and voucher_inventory_lines atomically.
 */
export async function PATCH(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = updateUnitSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  await ensureErpSchemaReady();
  const [existing] = await db
    .select()
    .from(unitMasters)
    .where(and(eq(unitMasters.id, d.unitId), eq(unitMasters.tenant_id, d.tenantId)))
    .limit(1);

  if (!existing) return NextResponse.json({ error: "Unit master not found" }, { status: 404 });
  if (access.permissions.entityId && (!existing.entity_id || existing.entity_id !== access.permissions.entityId)) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }

  const oldSymbol = existing.symbol.trim().toUpperCase();
  const nextSymbol = d.symbol ? d.symbol.replace(/[\u0000-\u001F\u007F]+/g, "").trim().toUpperCase() : oldSymbol;
  if (d.cascadeToItemsAndEntries && nextSymbol !== oldSymbol && access.permissions.entityId) {
    return NextResponse.json(
      { error: "Tenant-wide administrator access is required to rename unit symbols across items and vouchers." },
      { status: 403 }
    );
  }
  if (!nextSymbol || /^(NONE|NOT APPLICABLE)$/i.test(nextSymbol)) {
    return NextResponse.json({ error: "Provide a valid unit symbol (e.g. PCS, KGS, BOX)." }, { status: 400 });
  }

  if (nextSymbol !== oldSymbol) {
    const conflict = await db
      .select({ id: unitMasters.id })
      .from(unitMasters)
      .where(and(eq(unitMasters.tenant_id, d.tenantId), eq(unitMasters.symbol, nextSymbol)))
      .limit(1);
    if (conflict.length > 0 && conflict[0].id !== existing.id) {
      return NextResponse.json(
        { error: `Unit symbol "${nextSymbol}" already exists on another Unit Master.` },
        { status: 409 }
      );
    }
  }

  const result = await db.transaction(async (tx) => {
    const [updatedUnit] = await tx
      .update(unitMasters)
      .set({
        symbol: nextSymbol,
        ...(d.formalName !== undefined ? { formal_name: d.formalName.trim() } : {}),
        ...(d.uqcCode !== undefined ? { uqc_code: d.uqcCode.trim().toUpperCase() } : {}),
        ...(d.decimalPlaces !== undefined ? { decimal_places: d.decimalPlaces } : {}),
        ...(d.isSimpleUnit !== undefined ? { is_simple_unit: d.isSimpleUnit } : {}),
        ...(d.baseUnitId !== undefined ? { base_unit_id: d.baseUnitId } : {}),
        ...(d.conversionFactor !== undefined ? { conversion_factor: d.conversionFactor.toFixed(4) } : {}),
      })
      .where(eq(unitMasters.id, existing.id))
      .returning();

    let cascadedItemsCount = 0;
    let cascadedMovementsCount = 0;
    let cascadedVoucherLinesCount = 0;

    if (d.cascadeToItemsAndEntries && nextSymbol !== oldSymbol) {
      // 1. Cascade primary unit on inventoryItems linked by unit_id OR matching oldSymbol
      const matchingItems = await tx
        .select()
        .from(inventoryItems)
        .where(eq(inventoryItems.tenant_id, d.tenantId));

      for (const it of matchingItems) {
        let changed = false;
        let nextUnit = it.unit;
        let nextExtra = it.extra_units;
        if (it.unit_id === existing.id || it.unit.trim().toUpperCase() === oldSymbol) {
          nextUnit = nextSymbol;
          changed = true;
        }
        try {
          const parsedExtra = JSON.parse(it.extra_units || "[]") as string[];
          if (Array.isArray(parsedExtra) && parsedExtra.some((u) => u.trim().toUpperCase() === oldSymbol)) {
            nextExtra = JSON.stringify(
              Array.from(
                new Set(
                  parsedExtra.map((u) => (u.trim().toUpperCase() === oldSymbol ? nextSymbol : u.trim().toUpperCase()))
                )
              )
            );
            changed = true;
          }
        } catch {
          // ignore invalid JSON
        }
        if (changed) {
          await tx
            .update(inventoryItems)
            .set({ unit: nextUnit, extra_units: nextExtra, unit_id: it.unit_id ?? existing.id })
            .where(eq(inventoryItems.id, it.id));
          cascadedItemsCount++;
        }
      }

      // 2. Cascade unit_code & unit_quantities JSON on inventoryMovements
      const movUpdated = await tx
        .update(inventoryMovements)
        .set({ unit_code: nextSymbol })
        .where(
          and(
            eq(inventoryMovements.tenant_id, d.tenantId),
            eq(inventoryMovements.unit_code, oldSymbol)
          )
        )
        .returning({ id: inventoryMovements.id });
      cascadedMovementsCount = movUpdated.length;

      await tx
        .update(inventoryMovements)
        .set({ alt_unit_code: nextSymbol })
        .where(
          and(
            eq(inventoryMovements.tenant_id, d.tenantId),
            eq(inventoryMovements.alt_unit_code, oldSymbol)
          )
        );

      const movsWithJson = await tx
        .select({ id: inventoryMovements.id, unit_quantities: inventoryMovements.unit_quantities })
        .from(inventoryMovements)
        .where(eq(inventoryMovements.tenant_id, d.tenantId));

      for (const m of movsWithJson) {
        if (!m.unit_quantities || !m.unit_quantities.includes(oldSymbol)) continue;
        try {
          const obj = JSON.parse(m.unit_quantities) as Record<string, number>;
          if (oldSymbol in obj) {
            obj[nextSymbol] = obj[oldSymbol];
            delete obj[oldSymbol];
            await tx
              .update(inventoryMovements)
              .set({ unit_quantities: JSON.stringify(obj) })
              .where(eq(inventoryMovements.id, m.id));
          }
        } catch {
          // ignore
        }
      }

      // 3. Cascade unit_code & alt_unit_code on voucherInventoryLines
      const vInvUpdated = await tx
        .update(voucherInventoryLines)
        .set({ unit_code: nextSymbol })
        .where(
          and(
            eq(voucherInventoryLines.tenant_id, d.tenantId),
            eq(voucherInventoryLines.unit_code, oldSymbol)
          )
        )
        .returning({ id: voucherInventoryLines.id });
      cascadedVoucherLinesCount = vInvUpdated.length;

      await tx
        .update(voucherInventoryLines)
        .set({ alt_unit_code: nextSymbol })
        .where(
          and(
            eq(voucherInventoryLines.tenant_id, d.tenantId),
            eq(voucherInventoryLines.alt_unit_code, oldSymbol)
          )
        );
    }

    return {
      updatedUnit,
      cascadedItemsCount,
      cascadedMovementsCount,
      cascadedVoucherLinesCount,
    };
  });

  return NextResponse.json({
    ok: true,
    unit: result.updatedUnit,
    cascadedItemsCount: result.cascadedItemsCount,
    cascadedMovementsCount: result.cascadedMovementsCount,
    cascadedVoucherLinesCount: result.cascadedVoucherLinesCount,
  });
}
