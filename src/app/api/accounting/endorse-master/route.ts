import { NextResponse } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { chartOfAccounts, db, entities, inventoryItems } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";

const endorseSchema = z.object({
  tenantId: z.string().uuid(),
  targetEntityId: z.string().uuid(),
  kind: z.enum(["LEDGER", "ITEM"]),
  sourceId: z.string().uuid(),
});

/**
 * Tenant-Isolated Cross-Company Master Endorsement (Same Login Tenant ONLY).
 * Clones a Ledger (Chart of Accounts) or Stock Item from Company A -> Company B
 * strictly within the SAME `tenant_id`. Cross-tenant endorsement (ABC <-> XYZ) is impossible.
 */
export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = endorseSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "Permission denied: Create rights required to endorse masters." }, { status: 403 });
  }
  if (access.permissions.entityId && access.permissions.entityId !== d.targetEntityId) {
    return NextResponse.json({ error: "RBAC: You are restricted to a different branch/company." }, { status: 403 });
  }

  await ensureErpSchemaReady();

  const [targetEntity] = await db
    .select()
    .from(entities)
    .where(and(eq(entities.id, d.targetEntityId), eq(entities.tenant_id, d.tenantId)))
    .limit(1);
  if (!targetEntity) {
    return NextResponse.json({ error: "Target company not found in this tenant." }, { status: 404 });
  }

  if (d.kind === "LEDGER") {
    const [source] = await db
      .select()
      .from(chartOfAccounts)
      .where(and(eq(chartOfAccounts.id, d.sourceId), eq(chartOfAccounts.tenant_id, d.tenantId)))
      .limit(1);
    if (!source) {
      return NextResponse.json({ error: "Source ledger not found inside your tenant." }, { status: 404 });
    }
    if (source.entity_id === d.targetEntityId) {
      return NextResponse.json({ ok: true, alreadyExists: true, endorsed: false, master: source });
    }

    const [existing] = await db
      .select()
      .from(chartOfAccounts)
      .where(
        and(
          eq(chartOfAccounts.tenant_id, d.tenantId),
          eq(chartOfAccounts.entity_id, d.targetEntityId),
          sql`lower(trim(${chartOfAccounts.name})) = ${source.name.trim().toLowerCase()}`
        )
      )
      .limit(1);
    if (existing) {
      return NextResponse.json({ ok: true, alreadyExists: true, endorsed: false, master: existing });
    }

    const nowD = new Date(Date.now() + 330 * 60_000);
    const fyStart = `${nowD.getUTCMonth() >= 3 ? nowD.getUTCFullYear() : nowD.getUTCFullYear() - 1}-04-01`;

    const [created] = await db
      .insert(chartOfAccounts)
      .values({
        tenant_id: d.tenantId,
        entity_id: d.targetEntityId,
        gl_code: source.gl_code || `GL${Date.now().toString().slice(-5)}`,
        name: source.name,
        mailing_name: source.mailing_name || "",
        account_group: source.account_group,
        sub_group: source.sub_group || "General",
        parent_group_name: source.parent_group_name || "",
        tds_section: source.tds_section || "",
        tds_rate: source.tds_rate || "0",
        opening_balance: "0.00",
        opening_balance_type: source.opening_balance_type || "DR",
        effective_from: targetEntity.books_beginning_from || fyStart,
        gst_applicable: source.gst_applicable,
        gst_type_of_supply: source.gst_type_of_supply || "Not Applicable",
        gst_duty_head: source.gst_duty_head || "NONE",
        gst_rate: source.gst_rate || "0",
        hsn_sac_code: source.hsn_sac_code || "",
        is_billwise_on: source.is_billwise_on,
        is_cost_centres_on: source.is_cost_centres_on,
        affects_stock: source.affects_stock,
        is_bank_account: source.is_bank_account,
      })
      .returning();

    await appendTamperEvidentAuditLog({
      tenantId: d.tenantId,
      entityId: d.targetEntityId,
      actorUserId: user.id,
      actorEmail: user.email || "",
      action: "LEDGER_ENDORSED",
      resourceType: "chart_of_accounts",
      resourceId: created.id,
      summary: `Endorsed ledger "${source.name}" into ${targetEntity.company_code} (${targetEntity.name}) from sibling company`,
      before: { sourceId: source.id, sourceEntityId: source.entity_id, name: source.name },
      after: { id: created.id, entityId: d.targetEntityId, name: created.name, accountGroup: created.account_group },
    });

    return NextResponse.json({
      ok: true,
      alreadyExists: false,
      endorsed: true,
      kind: "LEDGER",
      targetEntityName: targetEntity.name,
      targetCompanyCode: targetEntity.company_code,
      master: created,
    }, { status: 201 });
  }

  // kind === "ITEM"
  const [source] = await db
    .select()
    .from(inventoryItems)
    .where(and(eq(inventoryItems.id, d.sourceId), eq(inventoryItems.tenant_id, d.tenantId)))
    .limit(1);
  if (!source) {
    return NextResponse.json({ error: "Source stock item not found inside your tenant." }, { status: 404 });
  }
  if (source.entity_id === d.targetEntityId) {
    return NextResponse.json({ ok: true, alreadyExists: true, endorsed: false, master: source });
  }

  const [existing] = await db
    .select()
    .from(inventoryItems)
    .where(
      and(
        eq(inventoryItems.tenant_id, d.tenantId),
        eq(inventoryItems.entity_id, d.targetEntityId),
        sql`lower(trim(${inventoryItems.name})) = ${source.name.trim().toLowerCase()}`
      )
    )
    .limit(1);
  if (existing) {
    return NextResponse.json({ ok: true, alreadyExists: true, endorsed: false, master: existing });
  }

  const slug = source.name.replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase() || "ITM";
  const autoSku = `${slug}-${Date.now().toString(36).slice(-4).toUpperCase()}`;

  const [created] = await db
    .insert(inventoryItems)
    .values({
      tenant_id: d.tenantId,
      entity_id: d.targetEntityId,
      sku: autoSku,
      name: source.name,
      stock_group_name: source.stock_group_name || "",
      stock_category_name: source.stock_category_name || "",
      hsn_code: source.hsn_code || "8471",
      hsn_history: source.hsn_history || "[]",
      gst_rate: source.gst_rate || "18",
      gst_rate_history: source.gst_rate_history || "[]",
      description: source.description || "",
      image_url: source.image_url || "",
      unit: source.unit || "NOS",
      extra_units: source.extra_units || "[]",
      conversion_numerator: source.conversion_numerator || "1",
      conversion_denominator: source.conversion_denominator || "1",
      is_unit_locked: false,
      is_batchwise_on: source.is_batchwise_on,
      costing_method: source.costing_method || "Avg. Cost",
      valuation_method: source.valuation_method || "WEIGHTED_AVG",
      qty_on_hand: "0",
      avg_cost: "0",
      rate_history: "[]",
      reorder_level: source.reorder_level || "5",
      effective_from: targetEntity.books_beginning_from || "",
    })
    .returning();

  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    entityId: d.targetEntityId,
    actorUserId: user.id,
    actorEmail: user.email || "",
    action: "ITEM_ENDORSED",
    resourceType: "inventory_items",
    resourceId: created.id,
    summary: `Endorsed stock item "${source.name}" into ${targetEntity.company_code} (${targetEntity.name}) with 0 opening stock`,
    before: { sourceId: source.id, sourceEntityId: source.entity_id, name: source.name, hsn: source.hsn_code },
    after: { id: created.id, entityId: d.targetEntityId, name: created.name, sku: created.sku },
  });

  return NextResponse.json({
    ok: true,
    alreadyExists: false,
    endorsed: true,
    kind: "ITEM",
    targetEntityName: targetEntity.name,
    targetCompanyCode: targetEntity.company_code,
    master: created,
  }, { status: 201 });
}
