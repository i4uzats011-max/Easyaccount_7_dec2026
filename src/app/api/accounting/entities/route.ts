import { NextResponse } from "next/server";
import { and, eq, or } from "drizzle-orm";
import { z } from "zod";
import { chartOfAccounts, db, entities, tenantMembers, tenants } from "@/db";
import { ensureFeatureLedgers, ensureTenantAccess, seedEntityDefaults } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { decryptSecret, encryptSecret, maskSecret } from "@/lib/crypto";
import { extractPanFromGstin, resolvePanFromInputs } from "@/lib/gstin-utils";
import {
  DEFAULT_ENTITY_FEATURE_FLAGS,
  DEFAULT_PRIMARY_CURRENCY,
  parseEntityFeatures,
  requiresMandatoryEditLog,
} from "@/lib/features";

const currencySchema = z.object({
  code: z.string().min(2).max(8),
  symbol: z.string().min(1).max(6),
  name: z.string().min(2).max(60),
});

const featureFlagsPatchSchema = z.object({
  gst: z.boolean().optional(),
  ewayBill: z.boolean().optional(),
  tds: z.boolean().optional(),
  tcs: z.boolean().optional(),
  incomeTax: z.boolean().optional(),
  inventory: z.boolean().optional(),
  orderProcessing: z.boolean().optional(),
  manufacturing: z.boolean().optional(),
  bom: z.boolean().optional(),
  jobWork: z.boolean().optional(),
  batchTracking: z.boolean().optional(),
  costingTracking: z.boolean().optional(),
  financialAccountingAdvanced: z.boolean().optional(),
  indAsStandards: z.boolean().optional(),
  accountingStandardMode: z.enum(["IND_AS_IFRS", "ICAI_AS", "DUAL_MAP"]).optional(),
  gstr9AnnualEnabled: z.boolean().optional(),
  annualTurnoverInr: z.number().min(0).optional(),
  legalConstitution: z
    .enum(["PROPRIETORSHIP", "PARTNERSHIP", "LLP", "PRIVATE_LIMITED", "PUBLIC_LIMITED", "OPC", "HUF", "TRUST"])
    .optional(),
  budgetControl: z.boolean().optional(),
  importExport: z.boolean().optional(),
  multiCurrencyEnabled: z.boolean().optional(),
  form3cdAudit: z.boolean().optional(),
  editLog: z.boolean().optional(),
  payroll: z.boolean().optional(),
  booksLockedUntil: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/).optional(),
  legalName: z.string().max(120).optional(),
  primaryCurrency: currencySchema.optional(),
  logoDataUrl: z.string().max(1500000).optional(),
  signatureDataUrl: z.string().max(1500000).optional(),
  invoiceFormatConfig: z
    .object({
      defaultTemplateId: z.string().max(64).optional(),
      showHsnSummary: z.boolean().optional(),
      showBankDetails: z.boolean().optional(),
      showSignature: z.boolean().optional(),
      showLogo: z.boolean().optional(),
      showBalanceLines: z.boolean().optional(),
      showReverseChargeLine: z.boolean().optional(),
      headerSubTitle: z.string().max(160).optional(),
      copyBadge: z.string().max(80).optional(),
      footerDeclaration: z.string().max(500).optional(),
      logoDataUrl: z.string().max(1500000).optional(),
      logoPosition: z.enum(["LEFT", "CENTER", "RIGHT"]).optional(),
      logoSizePx: z.number().min(28).max(120).optional(),
      accentHex: z.string().max(16).optional(),
      darkHex: z.string().max(16).optional(),
      softBgHex: z.string().max(16).optional(),
      pageBgHex: z.string().max(16).optional(),
      borderColorHex: z.string().max(16).optional(),
      backgroundTheme: z
        .enum(["clean_white", "tinted_frame", "ornate_corner_frame", "subtle_watermark", "ruled_ledger", "custom_image"])
        .optional(),
      backgroundImageDataUrl: z.string().max(1500000).optional(),
      backgroundImageOpacity: z.number().min(0.02).max(0.6).optional(),
      watermarkText: z.string().max(80).optional(),
      watermarkOpacity: z.number().min(0.02).max(0.35).optional(),
      watermarkUseLogo: z.boolean().optional(),
      borderStyle: z
        .enum(["none", "thin_solid", "double_frame", "ornate_gold", "corner_brackets", "classic_grid"])
        .optional(),
      companyTagline: z.string().max(140).optional(),
      companyPhone: z.string().max(40).optional(),
      companyEmail: z.string().max(100).optional(),
      companyWebsite: z.string().max(100).optional(),
      companyUdyamNo: z.string().max(40).optional(),
      companyPan: z.string().max(16).optional(),
      bankHolderName: z.string().max(100).optional(),
      bankName: z.string().max(100).optional(),
      bankAccountNo: z.string().max(40).optional(),
      bankIfsc: z.string().max(20).optional(),
      bankBranch: z.string().max(80).optional(),
      showQrEinvoice: z.boolean().optional(),
      showQrEway: z.boolean().optional(),
      showQrPayment: z.boolean().optional(),
      showQrCompanyInfo: z.boolean().optional(),
      qrPlacement: z.enum(["footer_grid", "compact_strip", "header_and_footer"]).optional(),
      qrPosEinvoice: z.enum(["TOP_LEFT", "TOP_RIGHT", "FOOTER_LEFT", "FOOTER_CENTER", "FOOTER_RIGHT"]).optional(),
      qrPosEway: z.enum(["TOP_LEFT", "TOP_RIGHT", "FOOTER_LEFT", "FOOTER_CENTER", "FOOTER_RIGHT"]).optional(),
      qrPosPayment: z.enum(["TOP_LEFT", "TOP_RIGHT", "FOOTER_LEFT", "FOOTER_CENTER", "FOOTER_RIGHT"]).optional(),
      qrPosCompanyInfo: z.enum(["TOP_LEFT", "TOP_RIGHT", "FOOTER_LEFT", "FOOTER_CENTER", "FOOTER_RIGHT"]).optional(),
      qrSizeMm: z.number().min(14).max(38).optional(),
      upiId: z.string().max(100).optional(),
      upiPayeeName: z.string().max(100).optional(),
      upiLockInvoiceAmount: z.boolean().optional(),
      upiNotePrefix: z.string().max(32).optional(),
      companyQrIncludeContact: z.boolean().optional(),
      companyQrIncludeBank: z.boolean().optional(),
      companyQrIncludeUpi: z.boolean().optional(),
      companyQrIncludeItems: z.boolean().optional(),
      companyQrMode: z.enum(["smart_public_url", "erp_json"]).optional(),
      publicShareBaseUrl: z.string().max(120).optional(),
      defaultEwayFormat: z.enum(["nic_portal", "nic_detailed"]).optional(),
    })
    .optional(),
  voucherSeries: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        voucherType: z.enum(["SALES", "PURCHASE"]),
        name: z.string().min(1).max(80),
        prefix: z.string().min(1).max(32),
        separator: z.enum(["/", "-", ""]).optional(),
        startNumber: z.number().int().min(1).max(9999999).optional(),
        docType: z.enum(["TAX_INVOICE", "BILL_OF_SUPPLY", "DELIVERY_CHALLAN", "SELF_INVOICE"]),
        isDefault: z.boolean().optional(),
      })
    )
    .optional(),
  supplierItemAliases: z
    .array(
      z.object({
        supplierPattern: z.string().max(120).optional(),
        rawName: z.string().min(1).max(200),
        masterItemId: z.string().min(1).max(80),
        masterItemName: z.string().min(1).max(200),
        updatedAt: z.string().max(64).optional(),
      })
    )
    .optional(),
  customInvoiceTemplates: z
    .array(
      z.object({
        id: z.string().min(2).max(64),
        name: z.string().min(2).max(80),
        industry: z.string().max(64),
        layoutStyle: z.enum(["banner", "tally_boxed", "sidebar_accent", "minimal_clean", "export_customs", "thermal_pos"]),
        accentHex: z.string().max(16),
        darkHex: z.string().max(16),
        headerSubTitle: z.string().max(160).optional(),
        footerDeclaration: z.string().max(300).optional(),
        showHsnSummary: z.boolean().optional(),
        showBankDetails: z.boolean().optional(),
        showSignature: z.boolean().optional(),
      })
    )
    .optional(),
  payrollConfig: z
    .object({
      epfEstablishmentCode: z.string().max(40).optional(),
      esicEmployerCode: z.string().max(40).optional(),
      pfWageCeiling: z.number().min(0).max(1000000).optional(),
      epfEeRate: z.number().min(0).max(50).optional(),
      epsErRate: z.number().min(0).max(50).optional(),
      epfAdminRate: z.number().min(0).max(10).optional(),
      epfEdliRate: z.number().min(0).max(10).optional(),
      esiWageCeiling: z.number().min(0).max(1000000).optional(),
      esiEeRate: z.number().min(0).max(20).optional(),
      esiErRate: z.number().min(0).max(20).optional(),
      epfDueDay: z.number().min(1).max(31).optional(),
      esiDueDay: z.number().min(1).max(31).optional(),
      ruleVersion: z.string().max(120).optional(),
      lastRuleSyncAt: z.string().max(64).optional(),
    })
    .optional(),
  gstTaxpayerProfile: z
    .enum([
      "REGULAR",
      "COMPOSITION",
      "QRMP",
      "ECOM_OPERATOR",
      "NRTP",
      "OIDAR",
      "ISD",
      "TDS_DEDUCTOR",
      "SEZ_UNIT",
      "UIN",
    ])
    .optional(),
  gstPortalUsername: z.string().max(120).optional(),
  gstFilingHistory: z
    .array(
      z.object({
        effectiveFrom: z.string().max(32),
        effectiveTo: z.string().max(32).optional(),
        frequency: z.enum(["MONTHLY", "QUARTERLY", "COMPOSITION"]),
        scheme: z.enum([
          "REGULAR",
          "COMPOSITION",
          "QRMP",
          "ECOM_OPERATOR",
          "NRTP",
          "OIDAR",
          "ISD",
          "TDS_DEDUCTOR",
          "SEZ_UNIT",
          "UIN",
        ]),
        note: z.string().max(240).optional(),
      })
    )
    .optional(),
  gstStatusHistory: z
    .array(
      z.object({
        effectiveFrom: z.string().max(32),
        effectiveTo: z.string().max(32).optional(),
        status: z.enum(["ACTIVE", "SUSPENDED", "CANCELLED"]),
        reason: z.string().max(240).optional(),
      })
    )
    .optional(),
  businessNature: z.enum(["GOODS", "SERVICES", "MIXED"]).optional(),
  mixedGoodsPct: z.number().min(0).max(100).optional(),
  mixedServicePct: z.number().min(0).max(100).optional(),
  goodsSubType: z.enum(["MANUFACTURING", "TRADING", "WHOLESALER", "RETAIL_SHOP", "DISTRIBUTOR"]).optional(),
  ewaySandboxMode: z.boolean().optional(),
  ewayDefaultSupplyType: z.enum(["O", "I"]).optional(),
  masterProfileHistory: z
    .array(
      z.object({
        effectiveFrom: z.string().max(32),
        changedAt: z.string().max(64),
        summary: z.string().max(240),
        snapshot: z.record(z.string(), z.union([z.string(), z.boolean()])),
      })
    )
    .optional(),
});

const entityRoleEnum = z.enum(["STANDALONE", "PARENT_HOLDING", "SUBSIDIARY", "MAIN_BRANCH", "BRANCH"]);

const createEntitySchema = z.object({
  tenantId: z.string().uuid(),
  parentEntityId: z.string().uuid().nullable().optional(),
  entityRole: entityRoleEnum.optional().default("STANDALONE"),
  panNumber: z.string().max(16).optional().default(""),
  relationshipNote: z.string().max(160).optional().default(""),
  managerEmail: z.string().email().optional().or(z.literal("")),
  companyCode: z.string().min(2).max(16),
  name: z.string().min(2).max(120),
  legalName: z.string().max(120).optional().default(""),
  branchName: z.string().min(2).max(120).default("Branch Office"),
  address: z.string().max(300).optional().default(""),
  pincode: z.string().max(12).optional().default(""),
  isGstRegistered: z.boolean().default(false),
  enableTds: z.boolean().optional().default(false),
  enableTcs: z.boolean().optional().default(false),
  gstin: z.string().max(20).optional().default(""),
  stateCode: z.string().max(4).optional().default("27"),
  ewayUsername: z.string().max(80).optional().default(""),
  tanNumber: z.string().max(20).optional().default(""),
  booksBeginningFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().default(() => {
    const n = new Date(Date.now() + 330 * 60_000);
    const sy = n.getUTCMonth() >= 3 ? n.getUTCFullYear() : n.getUTCFullYear() - 1;
    return `${sy}-04-01`;
  }),
  financialYearStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().default(() => {
    const n = new Date(Date.now() + 330 * 60_000);
    const sy = n.getUTCMonth() >= 3 ? n.getUTCFullYear() : n.getUTCFullYear() - 1;
    return `${sy}-04-01`;
  }),
  financialYearEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().default(() => {
    const n = new Date(Date.now() + 330 * 60_000);
    const sy = n.getUTCMonth() >= 3 ? n.getUTCFullYear() : n.getUTCFullYear() - 1;
    return `${sy + 1}-03-31`;
  }),
  primaryCurrency: currencySchema.optional(),
  legalConstitution: z
    .enum(["PROPRIETORSHIP", "PARTNERSHIP", "LLP", "PRIVATE_LIMITED", "PUBLIC_LIMITED", "OPC", "HUF", "TRUST"])
    .optional()
    .default("PROPRIETORSHIP"),
  selectedFeatures: z
    .object({
      inventory: z.boolean().optional(),
      tds: z.boolean().optional(),
      tcs: z.boolean().optional(),
      payroll: z.boolean().optional(),
      importExport: z.boolean().optional(),
      manufacturing: z.boolean().optional(),
      costingTracking: z.boolean().optional(),
      financialAccountingAdvanced: z.boolean().optional(),
      indAsStandards: z.boolean().optional(),
      editLog: z.boolean().optional(),
      accountingStandardMode: z.enum(["IND_AS_IFRS", "ICAI_AS", "DUAL_MAP"]).optional(),
      annualTurnoverInr: z.number().min(0).optional(),
    })
    .optional(),
});

const updateEntitySchema = z.object({
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  parentEntityId: z.string().uuid().nullable().optional(),
  entityRole: entityRoleEnum.optional(),
  panNumber: z.string().max(16).optional(),
  relationshipNote: z.string().max(160).optional(),
  name: z.string().min(2).max(120).optional(),
  companyCode: z.string().min(2).max(16).optional(),
  branchName: z.string().max(120).optional(),
  address: z.string().max(300).optional(),
  pincode: z.string().max(12).optional(),
  stateCode: z.string().max(4).optional(),
  isGstRegistered: z.boolean().optional(),
  gstin: z.string().max(20).optional(),
  tanNumber: z.string().max(20).optional(),
  booksBeginningFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  financialYearStart: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  financialYearEnd: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  effectiveFrom: z.string().max(32).optional(),
  syncLedgersEffectiveFrom: z.boolean().optional().default(true),
  ewayUsername: z.string().max(80).optional(),
  ewayApiKey: z.string().max(160).optional(),
  ewayPassword: z.string().max(160).optional(),
  featureFlags: featureFlagsPatchSchema.optional(),
});

const assignMemberSchema = z.object({
  tenantId: z.string().uuid(),
  entityId: z.string().uuid().nullable().optional(),
  userEmail: z.string().email(),
  role: z.enum(["MASTER_ADMIN", "BRANCH_MANAGER", "DATA_ENTRY", "AUDITOR"]),
  canCreateVoucher: z.boolean().default(true),
  canPostVoucher: z.boolean().default(true),
  canDeleteVoucher: z.boolean().default(false),
  canViewConsolidated: z.boolean().default(false),
});

const revokeMemberSchema = z.object({
  tenantId: z.string().uuid(),
  memberId: z.string().uuid(),
});

const linkHierarchySchema = z.object({
  tenantId: z.string().uuid(),
  childEntityId: z.string().uuid(),
  parentEntityId: z.string().uuid().nullable(),
  entityRole: entityRoleEnum,
  panNumber: z.string().max(16).optional(),
  relationshipNote: z.string().max(160).optional(),
});

const linkTenantsSchema = z.object({
  childTenantId: z.string().uuid(),
  parentTenantId: z.string().uuid().nullable(),
  relationshipRole: z.enum(["STANDALONE", "PARENT_HOLDING", "SUBSIDIARY", "MAIN_BRANCH"]),
});

async function ensureInterCompanyCurrentLedgers(tenantId: string, childEntityId: string, parentEntityId: string) {
  const [childEnt, parentEnt] = await Promise.all([
    db.select().from(entities).where(and(eq(entities.id, childEntityId), eq(entities.tenant_id, tenantId))).limit(1),
    db.select().from(entities).where(and(eq(entities.id, parentEntityId), eq(entities.tenant_id, tenantId))).limit(1),
  ]);
  if (!childEnt[0] || !parentEnt[0]) return;

  const ensurePairLedger = async (ownerEntId: string, counterpartyName: string, codeSuffix: string) => {
    const existing = await db
      .select({ id: chartOfAccounts.id })
      .from(chartOfAccounts)
      .where(
        and(
          eq(chartOfAccounts.tenant_id, tenantId),
          eq(chartOfAccounts.entity_id, ownerEntId),
          or(
            eq(chartOfAccounts.name, `Inter-Co Current A/c - ${counterpartyName}`),
            eq(chartOfAccounts.gl_code, `1901${codeSuffix}`)
          )
        )
      )
      .limit(1);
    if (existing.length === 0) {
      await db.insert(chartOfAccounts).values({
        tenant_id: tenantId,
        entity_id: ownerEntId,
        gl_code: `1901${codeSuffix}`,
        name: `Inter-Co Current A/c - ${counterpartyName}`,
        account_group: "ASSET",
        sub_group: "Inter-Company / Branch Current",
        opening_balance: "0.00",
      });
    }
  };

  await Promise.all([
    ensurePairLedger(childEnt[0].id, parentEnt[0].name, parentEnt[0].company_code.slice(-2).padStart(2, "0")),
    ensurePairLedger(parentEnt[0].id, childEnt[0].name, childEnt[0].company_code.slice(-2).padStart(2, "0")),
  ]);
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  if (body?.action === "link_hierarchy") {
    const parsed = linkHierarchySchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
    const d = parsed.data;
    const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
    if (!access || access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "Only Master Admin can link company hierarchy" }, { status: 403 });
    }
    if (d.parentEntityId && d.parentEntityId === d.childEntityId) {
      return NextResponse.json({ error: "A company cannot be linked as its own parent." }, { status: 400 });
    }
    if (d.parentEntityId) {
      const [validParent] = await db
        .select({ id: entities.id })
        .from(entities)
        .where(and(eq(entities.id, d.parentEntityId), eq(entities.tenant_id, d.tenantId)))
        .limit(1);
      if (!validParent) {
        return NextResponse.json({ error: "Parent company not found in this workspace." }, { status: 404 });
      }
    }

    const updated = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(entities)
        .set({
          parent_entity_id: d.parentEntityId,
          entity_role: d.entityRole,
          ...(d.panNumber !== undefined ? { pan_number: d.panNumber.toUpperCase() } : {}),
          ...(d.relationshipNote !== undefined ? { relationship_note: d.relationshipNote } : {}),
        })
        .where(and(eq(entities.id, d.childEntityId), eq(entities.tenant_id, d.tenantId)))
        .returning();

      if (d.parentEntityId) {
        const [p] = await tx
          .select()
          .from(entities)
          .where(and(eq(entities.id, d.parentEntityId), eq(entities.tenant_id, d.tenantId)))
          .limit(1);
        if (p && (p.entity_role === "STANDALONE" || !p.entity_role)) {
          await tx
            .update(entities)
            .set({ entity_role: "PARENT_HOLDING" })
            .where(and(eq(entities.id, p.id), eq(entities.tenant_id, d.tenantId)));
        }
      }
      return row;
    });

    if (updated && d.parentEntityId) {
      await ensureInterCompanyCurrentLedgers(d.tenantId, updated.id, d.parentEntityId);
    }
    return NextResponse.json({ ok: true, entity: updated });
  }

  if (body?.action === "link_tenants") {
    const parsed = linkTenantsSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
    const d = parsed.data;
    const childAccess = await ensureTenantAccess(d.childTenantId, user.id, user.email);
    if (!childAccess || childAccess.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "Master Admin access required on target organization" }, { status: 403 });
    }
    if (d.parentTenantId) {
      if (d.parentTenantId === d.childTenantId) {
        return NextResponse.json({ error: "An organization cannot be linked as its own parent." }, { status: 400 });
      }
      const parentAccess = await ensureTenantAccess(d.parentTenantId, user.id, user.email);
      if (!parentAccess || parentAccess.role !== "MASTER_ADMIN") {
        return NextResponse.json({ error: "Master Admin access required on parent organization" }, { status: 403 });
      }
    }
    const [updatedTenant] = await db
      .update(tenants)
      .set({
        parent_tenant_id: d.parentTenantId,
        relationship_role: d.relationshipRole,
      })
      .where(eq(tenants.id, d.childTenantId))
      .returning();
    if (d.parentTenantId) {
      await db
        .update(tenants)
        .set({ relationship_role: "PARENT_HOLDING" })
        .where(and(eq(tenants.id, d.parentTenantId), eq(tenants.relationship_role, "STANDALONE")));
    }
    return NextResponse.json({ ok: true, tenant: updatedTenant });
  }

  if (body?.action === "assign_member") {
    const parsed = assignMemberSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
    const access = await ensureTenantAccess(parsed.data.tenantId, user.id, user.email);
    if (!access || access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "Only Master Admin can manage RBAC" }, { status: 403 });
    }
    if (parsed.data.entityId) {
      const [validEnt] = await db
        .select({ id: entities.id })
        .from(entities)
        .where(and(eq(entities.id, parsed.data.entityId), eq(entities.tenant_id, parsed.data.tenantId)))
        .limit(1);
      if (!validEnt) {
        return NextResponse.json({ error: "Assigned company/branch not found in this workspace." }, { status: 404 });
      }
    }
    const cleanEmail = parsed.data.userEmail.trim().toLowerCase();
    const [existingMember] = await db
      .select()
      .from(tenantMembers)
      .where(
        and(
          eq(tenantMembers.tenant_id, parsed.data.tenantId),
          eq(tenantMembers.user_email, cleanEmail)
        )
      )
      .limit(1);

    if (existingMember) {
      if (existingMember.user_id && existingMember.user_id === access.tenant.owner_user_id) {
        return NextResponse.json(
          { error: "Primary workspace owner permissions cannot be modified." },
          { status: 400 }
        );
      }
      if (existingMember.role === "MASTER_ADMIN" && access.tenant.owner_user_id !== user.id) {
        return NextResponse.json(
          { error: "Only the primary workspace owner can modify another Master Admin." },
          { status: 403 }
        );
      }
      const [updatedMember] = await db
        .update(tenantMembers)
        .set({
          entity_id: parsed.data.entityId ?? null,
          role: parsed.data.role,
          can_create_voucher: parsed.data.canCreateVoucher,
          can_post_voucher: parsed.data.canPostVoucher,
          can_delete_voucher: parsed.data.canDeleteVoucher,
          can_view_consolidated: parsed.data.canViewConsolidated,
        })
        .where(and(eq(tenantMembers.id, existingMember.id), eq(tenantMembers.tenant_id, parsed.data.tenantId)))
        .returning();
      return NextResponse.json({ member: updatedMember }, { status: 200 });
    }

    const [member] = await db
      .insert(tenantMembers)
      .values({
        tenant_id: parsed.data.tenantId,
        entity_id: parsed.data.entityId ?? null,
        user_email: cleanEmail,
        role: parsed.data.role,
        can_create_voucher: parsed.data.canCreateVoucher,
        can_post_voucher: parsed.data.canPostVoucher,
        can_delete_voucher: parsed.data.canDeleteVoucher,
        can_view_consolidated: parsed.data.canViewConsolidated,
      })
      .returning();
    return NextResponse.json({ member }, { status: 201 });
  }

  if (body?.action === "revoke_member") {
    const parsed = revokeMemberSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
    const access = await ensureTenantAccess(parsed.data.tenantId, user.id, user.email);
    if (!access || access.role !== "MASTER_ADMIN") {
      return NextResponse.json({ error: "Only Master Admin can revoke RBAC access" }, { status: 403 });
    }

    const [target] = await db
      .select()
      .from(tenantMembers)
      .where(
        and(
          eq(tenantMembers.id, parsed.data.memberId),
          eq(tenantMembers.tenant_id, parsed.data.tenantId)
        )
      )
      .limit(1);

    if (!target) {
      return NextResponse.json({ error: "Member not found" }, { status: 404 });
    }
    if (target.user_id && target.user_id === access.tenant.owner_user_id) {
      return NextResponse.json({ error: "Primary workspace owner access cannot be revoked." }, { status: 400 });
    }
    if (target.role === "MASTER_ADMIN" && access.tenant.owner_user_id !== user.id) {
      return NextResponse.json(
        { error: "Only the primary workspace owner can revoke another Master Admin." },
        { status: 403 }
      );
    }

    await db
      .delete(tenantMembers)
      .where(
        and(
          eq(tenantMembers.id, parsed.data.memberId),
          eq(tenantMembers.tenant_id, parsed.data.tenantId)
        )
      );
    return NextResponse.json({ ok: true, revokedId: parsed.data.memberId });
  }

  const parsed = createEntitySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || access.role !== "MASTER_ADMIN") {
    return NextResponse.json({ error: "Only Master Admin can add companies/branches" }, { status: 403 });
  }

  const selF = d.selectedFeatures;
  const resolvedTds = selF?.tds ?? d.enableTds;
  const resolvedTcs = selF?.tcs ?? d.enableTcs;
  const constitution = d.legalConstitution ?? "PROPRIETORSHIP";
  const mandatoryLog = requiresMandatoryEditLog(constitution);

  const cleanPostGstin = (d.gstin || "").trim().toUpperCase();
  const effectiveIsGstPost =
    Boolean(d.isGstRegistered) || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(cleanPostGstin);
  const resolvedPan = resolvePanFromInputs(
    d.panNumber,
    effectiveIsGstPost ? cleanPostGstin : ""
  );
  if (d.parentEntityId) {
    const [validParent] = await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.id, d.parentEntityId), eq(entities.tenant_id, d.tenantId)))
      .limit(1);
    if (!validParent) {
      return NextResponse.json({ error: "Parent company not found in this workspace." }, { status: 404 });
    }
  }

  const [entity] = await db
    .insert(entities)
    .values({
      tenant_id: d.tenantId,
      parent_entity_id: d.parentEntityId ?? null,
      entity_role: d.entityRole ?? "STANDALONE",
      relationship_note: d.relationshipNote ?? "",
      pan_number: resolvedPan,
      company_code: d.companyCode.toUpperCase(),
      name: d.name,
      branch_name: d.branchName,
      address: d.address,
      pincode: d.pincode.replace(/\D/g, "").slice(0, 6),
      is_gst_registered: effectiveIsGstPost,
      gstin: effectiveIsGstPost ? cleanPostGstin : "",
      state_code: effectiveIsGstPost && cleanPostGstin.length >= 2 ? cleanPostGstin.slice(0, 2) : d.stateCode,
      eway_username: d.ewayUsername,
      tan_number: d.tanNumber.toUpperCase(),
      books_beginning_from: d.booksBeginningFrom,
      financial_year_start: d.financialYearStart,
      financial_year_end: d.financialYearEnd,
      feature_flags: JSON.stringify({
        ...DEFAULT_ENTITY_FEATURE_FLAGS,
        legalConstitution: constitution,
        editLog: mandatoryLog ? true : (selF?.editLog ?? true),
        gst: effectiveIsGstPost,
        tds: resolvedTds,
        tcs: resolvedTcs,
        inventory: selF?.inventory ?? true,
        payroll: selF?.payroll ?? false,
        importExport: selF?.importExport ?? false,
        manufacturing: selF?.manufacturing ?? false,
        costingTracking: selF?.costingTracking ?? false,
        financialAccountingAdvanced: selF?.financialAccountingAdvanced ?? false,
        indAsStandards: selF?.indAsStandards ?? mandatoryLog,
        accountingStandardMode: selF?.accountingStandardMode ?? (mandatoryLog ? "IND_AS_IFRS" : "DUAL_MAP"),
        annualTurnoverInr: selF?.annualTurnoverInr ?? 0,
        legalName: d.legalName,
        primaryCurrency: d.primaryCurrency ?? DEFAULT_PRIMARY_CURRENCY,
      }),
    })
    .returning();

  await seedEntityDefaults(d.tenantId, entity.id, d.companyCode.toUpperCase(), {
    isGstRegistered: effectiveIsGstPost,
    enableTds: resolvedTds,
    enableTcs: resolvedTcs,
  });

  if (d.parentEntityId) {
    await ensureInterCompanyCurrentLedgers(d.tenantId, entity.id, d.parentEntityId);
  }
  if (d.managerEmail && d.managerEmail.trim()) {
    await db.insert(tenantMembers).values({
      tenant_id: d.tenantId,
      entity_id: entity.id,
      user_email: d.managerEmail.trim().toLowerCase(),
      role: "BRANCH_MANAGER",
      can_create_voucher: true,
      can_post_voucher: true,
      can_delete_voucher: false,
      can_view_consolidated: false,
    });
  }

  return NextResponse.json({ entity }, { status: 201 });
}

export async function PATCH(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = updateEntitySchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || access.role !== "MASTER_ADMIN") {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const [existing] = await db
    .select()
    .from(entities)
    .where(and(eq(entities.id, d.entityId), eq(entities.tenant_id, d.tenantId)))
    .limit(1);
  if (!existing) return NextResponse.json({ error: "Entity not found" }, { status: 404 });

  const currentFlags = parseEntityFeatures(existing.feature_flags, existing.is_gst_registered);
  const nextConstitution = String(
    (d.featureFlags as Record<string, unknown> | undefined)?.legalConstitution ??
      currentFlags.legalConstitution ??
      "PROPRIETORSHIP"
  );
  if (
    requiresMandatoryEditLog(nextConstitution) &&
    (d.featureFlags as Record<string, unknown> | undefined)?.editLog === false
  ) {
    return NextResponse.json(
      {
        error: `MCA Rule 11(g): Audit Trail / Edit Log is mandatory and cannot be disabled for ${nextConstitution} entities.`,
      },
      { status: 400 }
    );
  }
  const nextFlags = {
    ...currentFlags,
    ...(d.featureFlags ?? {}),
    ...(d.featureFlags?.invoiceFormatConfig
      ? {
          invoiceFormatConfig: {
            ...(currentFlags.invoiceFormatConfig ?? {}),
            ...d.featureFlags.invoiceFormatConfig,
          },
        }
      : {}),
    ...(d.isGstRegistered !== undefined ? { gst: d.isGstRegistered } : {}),
    ...(requiresMandatoryEditLog(nextConstitution) ? { editLog: true } : {}),
  };

  const trackedChanges: string[] = [];
  if (d.name && d.name.trim() !== existing.name) trackedChanges.push(`Name: ${existing.name} -> ${d.name.trim()}`);
  if (d.gstin !== undefined && d.gstin.trim().toUpperCase() !== (existing.gstin || "")) {
    trackedChanges.push(`GSTIN: ${existing.gstin || "None"} -> ${d.gstin.trim().toUpperCase() || "None"}`);
  }
  if (
    d.featureFlags?.gstTaxpayerProfile &&
    d.featureFlags.gstTaxpayerProfile !== currentFlags.gstTaxpayerProfile
  ) {
    trackedChanges.push(
      `GST Profile: ${currentFlags.gstTaxpayerProfile || "REGULAR"} -> ${d.featureFlags.gstTaxpayerProfile}`
    );
  }
  if (d.address !== undefined && d.address !== existing.address) trackedChanges.push("Address Updated");
  if (d.financialYearStart && d.financialYearStart !== existing.financial_year_start) {
    trackedChanges.push(`FY Start: ${d.financialYearStart}`);
  }
  if (d.booksBeginningFrom && d.booksBeginningFrom !== existing.books_beginning_from) {
    trackedChanges.push(`Books From: ${d.booksBeginningFrom}`);
  }
  if (
    d.featureFlags?.booksLockedUntil !== undefined &&
    d.featureFlags.booksLockedUntil !== (currentFlags.booksLockedUntil || "")
  ) {
    trackedChanges.push(
      d.featureFlags.booksLockedUntil
        ? `OB52 Period Lock Set: ${d.featureFlags.booksLockedUntil}`
        : `OB52 Period Lock Removed (was ${currentFlags.booksLockedUntil})`
    );
  }

  if (trackedChanges.length > 0) {
    const prevHist = Array.isArray(currentFlags.masterProfileHistory)
      ? currentFlags.masterProfileHistory
      : [];
    const effDate = d.effectiveFrom || new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    nextFlags.masterProfileHistory = [
      {
        effectiveFrom: effDate,
        changedAt: new Date().toISOString(),
        summary: trackedChanges.join(" | "),
        snapshot: {
          name: (d.name?.trim() || existing.name),
          legalName: String(nextFlags.legalName || ""),
          gstin: String(d.gstin !== undefined ? d.gstin.trim().toUpperCase() : existing.gstin || ""),
          gstTaxpayerProfile: String(nextFlags.gstTaxpayerProfile || "REGULAR"),
          address: String(d.address !== undefined ? d.address : existing.address || ""),
          tanNumber: String(d.tanNumber !== undefined ? d.tanNumber.toUpperCase() : existing.tan_number || ""),
          fyStart: String(d.financialYearStart || existing.financial_year_start),
          booksFrom: String(d.booksBeginningFrom || existing.books_beginning_from),
        },
      },
      ...prevHist,
    ].slice(0, 50);
  }

  const cleanPatchGstin = d.gstin !== undefined ? d.gstin.trim().toUpperCase() : undefined;
  const patchHasValidGstin = Boolean(
    cleanPatchGstin && /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(cleanPatchGstin)
  );
  const nextIsGst =
    d.isGstRegistered !== undefined ? (d.isGstRegistered || patchHasValidGstin) : (nextFlags.gst || patchHasValidGstin);
  if (patchHasValidGstin && !nextFlags.gst) {
    nextFlags.gst = true;
  }

  const updateSet: Partial<typeof entities.$inferInsert> = {
    is_gst_registered: nextIsGst,
    feature_flags: JSON.stringify(nextFlags),
  };

  if (d.name !== undefined && d.name.trim()) {
    updateSet.name = d.name.trim();
  }
  if (d.parentEntityId !== undefined) {
    if (d.parentEntityId === d.entityId) {
      return NextResponse.json({ error: "A company cannot be linked as its own parent." }, { status: 400 });
    }
    if (d.parentEntityId) {
      const [validParent] = await db
        .select({ id: entities.id })
        .from(entities)
        .where(and(eq(entities.id, d.parentEntityId), eq(entities.tenant_id, d.tenantId)))
        .limit(1);
      if (!validParent) {
        return NextResponse.json({ error: "Parent company not found in this workspace." }, { status: 404 });
      }
    }
    updateSet.parent_entity_id = d.parentEntityId;
  }
  if (d.entityRole !== undefined) {
    updateSet.entity_role = d.entityRole;
  }
  if (d.panNumber !== undefined) {
    updateSet.pan_number = resolvePanFromInputs(d.panNumber, nextIsGst ? (d.gstin ?? existing.gstin) : "");
  }
  if (d.relationshipNote !== undefined) {
    updateSet.relationship_note = d.relationshipNote.trim();
  }
  if (d.companyCode !== undefined && d.companyCode.trim()) {
    updateSet.company_code = d.companyCode.trim().toUpperCase();
  }
  if (d.stateCode !== undefined && d.stateCode.trim()) {
    updateSet.state_code = d.stateCode.trim().slice(0, 2);
  }
  if (d.gstin !== undefined) {
    const cleanGst = d.gstin.trim().toUpperCase();
    updateSet.gstin = nextIsGst ? cleanGst : "";
    if (nextIsGst && cleanGst.length >= 2) {
      updateSet.state_code = cleanGst.slice(0, 2);
    }
    if (d.panNumber === undefined && !existing.pan_number && nextIsGst) {
      const extractedPan = extractPanFromGstin(cleanGst);
      if (extractedPan) updateSet.pan_number = extractedPan;
    }
  }
  if (d.tanNumber !== undefined) {
    updateSet.tan_number = d.tanNumber.trim().toUpperCase();
  }
  if (d.booksBeginningFrom !== undefined) {
    updateSet.books_beginning_from = d.booksBeginningFrom;
  }
  if (d.financialYearStart !== undefined) {
    updateSet.financial_year_start = d.financialYearStart;
  }
  if (d.financialYearEnd !== undefined) {
    updateSet.financial_year_end = d.financialYearEnd;
  }
  if (d.branchName !== undefined) {
    updateSet.branch_name = d.branchName.trim();
  }
  if (d.address !== undefined) {
    updateSet.address = d.address.trim();
  }
  if (d.pincode !== undefined) {
    updateSet.pincode = d.pincode.replace(/\D/g, "").slice(0, 6);
  }
  if (d.ewayUsername !== undefined) {
    updateSet.eway_username = d.ewayUsername.trim();
  }
  if (d.ewayApiKey && d.ewayApiKey.trim()) {
    updateSet.eway_api_key_enc = encryptSecret(d.ewayApiKey.trim());
  }
  if (d.ewayPassword && d.ewayPassword.trim()) {
    updateSet.eway_password_enc = encryptSecret(d.ewayPassword.trim());
  }

  let syncedLedgersCount = 0;
  const updated = await db.transaction(async (tx) => {
    const [row] = await tx
      .update(entities)
      .set(updateSet)
      .where(and(eq(entities.id, d.entityId), eq(entities.tenant_id, d.tenantId)))
      .returning();

    if (
      d.booksBeginningFrom &&
      d.syncLedgersEffectiveFrom !== false
    ) {
      const oldBooks = existing.books_beginning_from || "";
      const synced = await tx
        .update(chartOfAccounts)
        .set({ effective_from: d.booksBeginningFrom })
        .where(
          and(
            eq(chartOfAccounts.tenant_id, d.tenantId),
            eq(chartOfAccounts.entity_id, d.entityId),
            oldBooks
              ? or(
                  eq(chartOfAccounts.effective_from, oldBooks),
                  eq(chartOfAccounts.effective_from, "")
                )
              : eq(chartOfAccounts.effective_from, "")
          )
        )
        .returning({ id: chartOfAccounts.id });
      syncedLedgersCount = synced.length;
    }

    if (d.booksBeginningFrom || d.financialYearStart || d.financialYearEnd) {
      const [tenantRow] = await tx
        .select()
        .from(tenants)
        .where(eq(tenants.id, d.tenantId))
        .limit(1);
      if (tenantRow && existing.company_code === "HO01") {
        await tx
          .update(tenants)
          .set({
            ...(d.booksBeginningFrom ? { books_beginning_from: d.booksBeginningFrom } : {}),
            ...(d.financialYearStart ? { financial_year_start: d.financialYearStart } : {}),
            ...(d.financialYearEnd ? { financial_year_end: d.financialYearEnd } : {}),
          })
          .where(eq(tenants.id, d.tenantId));
      }
    }

    return row;
  });

  await ensureFeatureLedgers(d.tenantId, d.entityId, nextFlags);

  if (trackedChanges.length > 0) {
    const lockChanged =
      d.featureFlags?.booksLockedUntil !== undefined &&
      d.featureFlags.booksLockedUntil !== (currentFlags.booksLockedUntil || "");
    await appendTamperEvidentAuditLog({
      tenantId: d.tenantId,
      actorUserId: user.id,
      actorEmail: user.email || undefined,
      action: lockChanged ? "OB52_PERIOD_LOCK_CHANGED" : "ENTITY_MASTER_UPDATED",
      resourceType: "ENTITY",
      resourceId: d.entityId,
      summary: `${existing.name}: ${trackedChanges.join(" | ")}`,
      before: {
        name: existing.name,
        gstin: existing.gstin,
        booksLockedUntil: currentFlags.booksLockedUntil || "",
      },
      after: {
        name: updated.name,
        gstin: updated.gstin,
        booksLockedUntil: nextFlags.booksLockedUntil || "",
      },
    });
  }

  return NextResponse.json({
    entity: {
      ...updated,
      eway_api_key_enc: updated.eway_api_key_enc
        ? maskSecret(decryptSecret(updated.eway_api_key_enc))
        : "",
      eway_password_enc: updated.eway_password_enc ? "SAVED" : "",
    },
    featureFlags: nextFlags,
    syncedLedgersCount,
  });
}
