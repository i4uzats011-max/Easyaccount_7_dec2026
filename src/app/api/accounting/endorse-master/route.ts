import { NextResponse } from "next/server";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { chartOfAccounts, db, entities, inventoryItems, partyProfiles } from "@/db";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { requireSessionUser } from "@/lib/auth/server";

const endorseSchema = z.object({
  tenantId: z.string().uuid(),
  targetEntityId: z.string().uuid(),
  kind: z.enum(["LEDGER", "ITEM", "PARTY"]),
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

  if (d.kind === "PARTY") {
    const [source] = await db
      .select()
      .from(partyProfiles)
      .where(and(eq(partyProfiles.id, d.sourceId), eq(partyProfiles.tenant_id, d.tenantId)))
      .limit(1);
    if (!source) {
      return NextResponse.json({ error: "Source party not found inside your tenant." }, { status: 404 });
    }
    const ensurePartyGl = async () => {
      const [existingGl] = await db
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
      if (existingGl) return existingGl;
      const [srcGl] = source.entity_id
        ? await db
            .select()
            .from(chartOfAccounts)
            .where(
              and(
                eq(chartOfAccounts.tenant_id, d.tenantId),
                eq(chartOfAccounts.entity_id, source.entity_id),
                sql`lower(trim(${chartOfAccounts.name})) = ${source.name.trim().toLowerCase()}`
              )
            )
            .limit(1)
        : [null];
      const isVendor = source.party_type === "VENDOR" || source.party_type === "LOAN_LENDER";
      const nowD = new Date(Date.now() + 330 * 60_000);
      const fyStart = `${nowD.getUTCMonth() >= 3 ? nowD.getUTCFullYear() : nowD.getUTCFullYear() - 1}-04-01`;
      const [createdGl] = await db
        .insert(chartOfAccounts)
        .values({
          tenant_id: d.tenantId,
          entity_id: d.targetEntityId,
          gl_code: srcGl?.gl_code || `${isVendor ? "21" : "11"}${Date.now().toString().slice(-4)}`,
          name: source.name,
          mailing_name: srcGl?.mailing_name || source.name,
          account_group: srcGl?.account_group || (isVendor ? "LIABILITY" : "ASSET"),
          sub_group: srcGl?.sub_group || (isVendor ? "Sundry Creditors" : "Sundry Debtors"),
          parent_group_name: srcGl?.parent_group_name || (isVendor ? "Sundry Creditors" : "Sundry Debtors"),
          tds_section: srcGl?.tds_section || "",
          tds_rate: srcGl?.tds_rate || "0",
          opening_balance: "0.00",
          opening_balance_type: srcGl?.opening_balance_type || (isVendor ? "CR" : "DR"),
          effective_from: targetEntity.books_beginning_from || fyStart,
          gst_applicable: srcGl?.gst_applicable ?? false,
          gst_type_of_supply: srcGl?.gst_type_of_supply || "Not Applicable",
          gst_duty_head: srcGl?.gst_duty_head || "NONE",
          gst_rate: srcGl?.gst_rate || "0",
          hsn_sac_code: srcGl?.hsn_sac_code || "",
          is_billwise_on: srcGl?.is_billwise_on ?? true,
          is_cost_centres_on: srcGl?.is_cost_centres_on ?? false,
          affects_stock: false,
          is_bank_account: source.party_type === "BANK_ACCOUNT" || Boolean(srcGl?.is_bank_account),
        })
        .returning();
      return createdGl;
    };

    if (source.entity_id === d.targetEntityId) {
      const glAccount = await ensurePartyGl();
      return NextResponse.json({ ok: true, alreadyExists: true, endorsed: false, kind: "PARTY", master: source, glAccount });
    }

    const [existingParty] = await db
      .select()
      .from(partyProfiles)
      .where(
        and(
          eq(partyProfiles.tenant_id, d.tenantId),
          eq(partyProfiles.entity_id, d.targetEntityId),
          sql`lower(trim(${partyProfiles.name})) = ${source.name.trim().toLowerCase()}`
        )
      )
      .limit(1);
    if (existingParty) {
      const glAccount = await ensurePartyGl();
      return NextResponse.json({
        ok: true,
        alreadyExists: true,
        endorsed: false,
        kind: "PARTY",
        targetEntityName: targetEntity.name,
        targetCompanyCode: targetEntity.company_code,
        master: existingParty,
        glAccount,
      });
    }

    const [createdParty] = await db
      .insert(partyProfiles)
      .values({
        tenant_id: d.tenantId,
        entity_id: d.targetEntityId,
        party_type: source.party_type,
        party_code: source.party_code || "",
        group_ledger_name: source.group_ledger_name || "",
        name: source.name,
        pan: source.pan || "",
        gstin: source.gstin || "",
        gst_registration_type: source.gst_registration_type || "Regular",
        country_of_residence: source.country_of_residence || "India",
        email: source.email || "",
        phone: source.phone || "",
        address: source.address || "",
        state: source.state || "",
        pincode: source.pincode || "",
        bank_name: source.bank_name || "",
        bank_account_no: source.bank_account_no || "",
        bank_ifsc: source.bank_ifsc || "",
        credit_limit: source.credit_limit || "500000",
        payment_terms_days: source.payment_terms_days ?? 30,
        maintain_bill_by_bill: source.maintain_bill_by_bill ?? true,
        msme_enterprise_type: source.msme_enterprise_type || "Unknown",
        udyam_reg_no: source.udyam_reg_no || "",
        msme_activity_type: source.msme_activity_type || "",
        tally_original_name: source.tally_original_name || "",
        credit_status: source.credit_status || "ACTIVE",
        tds_applicable: Boolean(source.tds_applicable),
        tcs_applicable: Boolean(source.tcs_applicable),
        interest_rate_pct: source.interest_rate_pct || "0",
        charge_interest: Boolean(source.charge_interest),
        loan_principal: "0",
        next_due_date: "",
      })
      .returning();

    const glAccount = await ensurePartyGl();

    await appendTamperEvidentAuditLog({
      tenantId: d.tenantId,
      entityId: d.targetEntityId,
      actorUserId: user.id,
      actorEmail: user.email || "",
      action: "PARTY_ENDORSED",
      resourceType: "party_profiles",
      resourceId: createdParty.id,
      summary: `Endorsed party "${source.name}" + GL ledger into ${targetEntity.company_code} (${targetEntity.name}) from sibling company`,
      before: { sourceId: source.id, sourceEntityId: source.entity_id, name: source.name, gstin: source.gstin },
      after: { id: createdParty.id, entityId: d.targetEntityId, name: createdParty.name, glId: glAccount?.id },
    });

    return NextResponse.json({
      ok: true,
      alreadyExists: false,
      endorsed: true,
      kind: "PARTY",
      targetEntityName: targetEntity.name,
      targetCompanyCode: targetEntity.company_code,
      master: createdParty,
      glAccount,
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
