import { NextResponse, connection } from "next/server";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import {
  accountGroups,
  db,
  entities,
  godowns,
  inventoryItems,
  inventoryMovements,
  stockCategories,
  stockGroups,
  voucherInventoryLines,
} from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";

const createMasterSchema = z.object({
  kind: z.enum(["GODOWN", "STOCK_GROUP", "STOCK_CATEGORY", "ACCOUNT_GROUP", "MERGE_GODOWNS"]),
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  name: z.string().min(1).max(120).optional().default("Main Location"),
  parentName: z.string().max(120).optional().default(""),
  boeReference: z.string().max(64).optional().default(""),
  defaultHsnCode: z.string().max(16).optional().default(""),
  defaultGstRate: z.number().min(0).max(40).optional().default(18),
  nature: z.enum(["ASSET", "LIABILITY", "EQUITY", "REVENUE", "EXPENSE"]).optional().default("ASSET"),
  affectsGrossProfit: z.boolean().optional().default(false),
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

  await ensureErpSchemaReady();
  const branchEntityId = access.permissions.entityId;
  const [gdList, sgList, scList, agList] = await Promise.all([
    db
      .select()
      .from(godowns)
      .where(branchEntityId ? and(eq(godowns.tenant_id, tenantId), eq(godowns.entity_id, branchEntityId)) : eq(godowns.tenant_id, tenantId)),
    db
      .select()
      .from(stockGroups)
      .where(branchEntityId ? and(eq(stockGroups.tenant_id, tenantId), eq(stockGroups.entity_id, branchEntityId)) : eq(stockGroups.tenant_id, tenantId)),
    db
      .select()
      .from(stockCategories)
      .where(branchEntityId ? and(eq(stockCategories.tenant_id, tenantId), eq(stockCategories.entity_id, branchEntityId)) : eq(stockCategories.tenant_id, tenantId)),
    db
      .select()
      .from(accountGroups)
      .where(branchEntityId ? and(eq(accountGroups.tenant_id, tenantId), eq(accountGroups.entity_id, branchEntityId)) : eq(accountGroups.tenant_id, tenantId)),
  ]);

  return NextResponse.json({
    godowns: gdList,
    stockGroups: sgList,
    stockCategories: scList,
    accountGroups: agList,
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = createMasterSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  if (access.permissions.entityId && access.permissions.entityId !== d.entityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }

  await ensureErpSchemaReady();

  const [entCheck] = await db
    .select({ id: entities.id })
    .from(entities)
    .where(and(eq(entities.id, d.entityId), eq(entities.tenant_id, d.tenantId)))
    .limit(1);
  if (!entCheck) {
    return NextResponse.json({ error: "Entity not found in tenant." }, { status: 404 });
  }

  if (d.kind === "MERGE_GODOWNS") {
    if (access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "Master Admin role required to merge godowns." }, { status: 403 });
    }
    const targetName = d.name.trim() || "Main Location";
    const result = await db.transaction(async (tx) => {
      const existingTarget = await tx
        .select()
        .from(godowns)
        .where(
          and(
            eq(godowns.tenant_id, d.tenantId),
            eq(godowns.entity_id, d.entityId),
            eq(godowns.name, targetName)
          )
        )
        .limit(1);
      const target =
        existingTarget[0] ??
        (
          await tx
            .insert(godowns)
            .values({
              tenant_id: d.tenantId,
              entity_id: d.entityId,
              name: targetName,
              parent_godown_name: "Primary",
            })
            .returning()
        )[0];

      await tx
        .update(inventoryItems)
        .set({ default_godown_id: target.id })
        .where(and(eq(inventoryItems.tenant_id, d.tenantId), eq(inventoryItems.entity_id, d.entityId)));
      await tx
        .update(voucherInventoryLines)
        .set({ godown_name: targetName })
        .where(
          and(
            eq(voucherInventoryLines.tenant_id, d.tenantId),
            eq(voucherInventoryLines.entity_id, d.entityId)
          )
        );
      await tx
        .update(inventoryMovements)
        .set({ godown_name: targetName })
        .where(
          and(eq(inventoryMovements.tenant_id, d.tenantId), eq(inventoryMovements.entity_id, d.entityId))
        );
      const removed = await tx
        .delete(godowns)
        .where(
          and(
            eq(godowns.tenant_id, d.tenantId),
            eq(godowns.entity_id, d.entityId),
            ne(godowns.id, target.id)
          )
        )
        .returning({ id: godowns.id });

      return { targetGodown: target, mergedRemovedCount: removed.length };
    });
    return NextResponse.json({ ok: true, ...result });
  }

  if (d.kind === "GODOWN") {
    const existing = await db
      .select()
      .from(godowns)
      .where(and(eq(godowns.tenant_id, d.tenantId), eq(godowns.entity_id, d.entityId), eq(godowns.name, d.name.trim())))
      .limit(1);
    if (existing.length > 0) return NextResponse.json({ ok: true, godown: existing[0] });
    const [created] = await db
      .insert(godowns)
      .values({
        tenant_id: d.tenantId,
        entity_id: d.entityId,
        name: d.name.trim(),
        parent_godown_name: d.parentName.trim(),
        boe_reference: d.boeReference.trim(),
      })
      .returning();
    return NextResponse.json({ ok: true, godown: created }, { status: 201 });
  }

  if (d.kind === "STOCK_GROUP") {
    const [created] = await db
      .insert(stockGroups)
      .values({
        tenant_id: d.tenantId,
        entity_id: d.entityId,
        name: d.name.trim(),
        parent_group_name: d.parentName.trim(),
        default_hsn_code: d.defaultHsnCode.trim(),
        default_gst_rate: d.defaultGstRate.toFixed(2),
      })
      .returning();
    return NextResponse.json({ ok: true, stockGroup: created }, { status: 201 });
  }

  if (d.kind === "STOCK_CATEGORY") {
    const [created] = await db
      .insert(stockCategories)
      .values({
        tenant_id: d.tenantId,
        entity_id: d.entityId,
        name: d.name.trim(),
        parent_category_name: d.parentName.trim(),
      })
      .returning();
    return NextResponse.json({ ok: true, stockCategory: created }, { status: 201 });
  }

  const [created] = await db
    .insert(accountGroups)
    .values({
      tenant_id: d.tenantId,
      entity_id: d.entityId,
      name: d.name.trim(),
      parent_group_name: d.parentName.trim(),
      nature: d.nature,
      affects_gross_profit: d.affectsGrossProfit,
      is_revenue: d.nature === "REVENUE" || d.nature === "EXPENSE",
      is_deemed_positive: d.nature === "ASSET" || d.nature === "EXPENSE",
    })
    .returning();
  return NextResponse.json({ ok: true, accountGroup: created }, { status: 201 });
}
