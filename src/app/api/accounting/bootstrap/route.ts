import { NextResponse, connection } from "next/server";
import { z } from "zod";
import { db, entities, mlModelRegistry, tenantMembers, tenants } from "@/db";
import {
  ensureTenantAccess,
  getBootstrapBundle,
  getUserTenants,
  seedEntityDefaults,
} from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { DEFAULT_ENTITY_FEATURE_FLAGS, DEFAULT_PRIMARY_CURRENCY } from "@/lib/features";
import { DEFAULT_COMPLIANCE_PROFILE } from "@/lib/compliance-suite";

const currencySchema = z.object({
  code: z.string().min(2).max(8),
  symbol: z.string().min(1).max(6),
  name: z.string().min(2).max(60),
});

const createTenantSchema = z.object({
  name: z.string().min(2).max(120),
  legalName: z.string().max(120).optional().default(""),
  code: z.string().min(2).max(16).default("1000"),
  pan: z.string().max(16).optional().default(""),
  fiscalYear: z
    .string()
    .min(4)
    .max(20)
    .optional()
    .default(() => {
      const d = new Date(Date.now() + 330 * 60_000);
      const sy = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
      return `FY ${sy}-${String((sy + 1) % 100).padStart(2, "0")}`;
    }),
  booksBeginningFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .default(() => {
      const d = new Date(Date.now() + 330 * 60_000);
      return `${d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1}-04-01`;
    }),
  financialYearStart: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .default(() => {
      const d = new Date(Date.now() + 330 * 60_000);
      return `${d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1}-04-01`;
    }),
  financialYearEnd: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional()
    .default(() => {
      const d = new Date(Date.now() + 330 * 60_000);
      const sy = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
      return `${sy + 1}-03-31`;
    }),
  initialEntityName: z.string().min(2).max(120).optional(),
  initialBranchName: z.string().min(2).max(120).optional(),
  address: z.string().max(300).optional().default(""),
  pincode: z.string().max(12).optional().default(""),
  stateCode: z.string().max(4).optional().default(""),
  isGstRegistered: z.boolean().optional().default(false),
  enableTds: z.boolean().optional().default(false),
  enableTcs: z.boolean().optional().default(false),
  gstin: z.string().max(20).optional().default(""),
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
  supportCoAdminConsent: z.boolean().optional().default(false),
  supportCoAdminEmail: z.string().email().optional().or(z.literal("")),
  supportCoAdminRole: z.enum(["MASTER_ADMIN", "AUDITOR"]).optional().default("MASTER_ADMIN"),
  workspaceMode: z.enum(["FULL_ERP", "COMPLIANCE_SUITE"]).optional().default("FULL_ERP"),
  enabledServices: z
    .array(z.enum(["erp", "gst", "itr", "tds", "audit", "roc", "cma", "sft", "xbrl"]))
    .min(1)
    .optional(),
});

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const url = new URL(request.url);
  const requestedTenantId = url.searchParams.get("tenantId");
  const requestedEntityId = url.searchParams.get("entityId");
  const fromDate = url.searchParams.get("fromDate");
  const toDate = url.searchParams.get("toDate");

  const tenantList = await getUserTenants(user.id, user.email);
  const activeTenant =
    (requestedTenantId && tenantList.find((t) => t.id === requestedTenantId)) ?? tenantList[0] ?? null;

  if (!activeTenant) {
    return NextResponse.json({
      user: { id: user.id, email: user.email, name: user.name },
      tenants: [],
      activeTenant: null,
      workspace: null,
      financials: null,
    });
  }

  const access = await ensureTenantAccess(activeTenant.id, user.id, user.email);
  if (!access) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }

  const branchEntityId = access.permissions.entityId;
  if (branchEntityId && requestedEntityId && requestedEntityId !== "ALL" && requestedEntityId !== branchEntityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }
  const scopedEntityId = branchEntityId || (requestedEntityId && requestedEntityId !== "ALL" ? requestedEntityId : null);
  const { workspace, financials } = await getBootstrapBundle(activeTenant.id, scopedEntityId, {
    strictBranchOnly: Boolean(branchEntityId),
    fromDate: fromDate || null,
    toDate: toDate || null,
  });

  return NextResponse.json(
    {
      user: { id: user.id, email: user.email, name: user.name },
      tenants: tenantList,
      activeTenant,
      access,
      workspace,
      financials,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = createTenantSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });
  }

  const data = parsed.data;
  const normalizedSupportEmail = (data.supportCoAdminEmail ?? "").trim().toLowerCase();
  const ownerEmailNorm = (user.email ?? "").trim().toLowerCase();
  if (data.supportCoAdminConsent && !normalizedSupportEmail) {
    return NextResponse.json(
      { error: "Please enter a valid Co-Admin / Support Partner email when delegation is enabled." },
      { status: 400 }
    );
  }

  const currency = data.primaryCurrency ?? DEFAULT_PRIMARY_CURRENCY;
  const fyLabel =
    data.fiscalYear && data.fiscalYear !== "FY 2026-27"
      ? data.fiscalYear
      : `FY ${data.financialYearStart.slice(0, 4)}-${data.financialYearEnd.slice(2, 4)}`;
  const selF = data.selectedFeatures;
  const resolvedTds = selF?.tds ?? data.enableTds;
  const resolvedTcs = selF?.tcs ?? data.enableTcs;
  const constitution = data.legalConstitution ?? "PROPRIETORSHIP";
  const isCompanyOrLlp = ["LLP", "PRIVATE_LIMITED", "PUBLIC_LIMITED", "OPC"].includes(constitution);

  const { createdTenant, primaryEntity, effectiveIsGstRegistered } = await db.transaction(async (tx) => {
    const [t] = await tx
      .insert(tenants)
      .values({
        owner_user_id: user.id,
        name: data.name,
        code: data.code.toUpperCase(),
        pan: data.pan.toUpperCase(),
        base_currency: currency.code.toUpperCase(),
        fiscal_year: fyLabel,
        books_beginning_from: data.booksBeginningFrom,
        financial_year_start: data.financialYearStart,
        financial_year_end: data.financialYearEnd,
      })
      .returning();

    await tx.insert(tenantMembers).values({
      tenant_id: t.id,
      user_id: user.id,
      user_email: ownerEmailNorm,
      role: "MASTER_ADMIN",
      can_create_voucher: true,
      can_post_voucher: true,
      can_delete_voucher: true,
      can_view_consolidated: true,
    });

    if (
      data.supportCoAdminConsent &&
      normalizedSupportEmail &&
      normalizedSupportEmail !== ownerEmailNorm
    ) {
      const isCoAdmin = data.supportCoAdminRole === "MASTER_ADMIN";
      await tx.insert(tenantMembers).values({
        tenant_id: t.id,
        entity_id: null,
        user_id: null,
        user_email: normalizedSupportEmail,
        role: data.supportCoAdminRole,
        can_create_voucher: isCoAdmin,
        can_post_voucher: isCoAdmin,
        can_delete_voucher: isCoAdmin,
        can_view_consolidated: true,
      });
    }

    const cleanBootstrapGstin = (data.gstin || "").trim().toUpperCase();
    const effectiveIsGstRegistered =
      Boolean(data.isGstRegistered) || /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(cleanBootstrapGstin);
    const effectiveGstin = effectiveIsGstRegistered ? cleanBootstrapGstin : "";

    const [ent] = await tx
      .insert(entities)
      .values({
        tenant_id: t.id,
        company_code: "IN01",
        name: data.initialEntityName ?? `${data.name} (HQ)`,
        branch_name: data.initialBranchName ?? "Mumbai HQ",
        address: data.address,
        pincode: data.pincode.replace(/\D/g, "").slice(0, 6),
        is_gst_registered: effectiveIsGstRegistered,
        gstin: effectiveGstin,
        state_code: effectiveIsGstRegistered && effectiveGstin.length >= 2 ? effectiveGstin.slice(0, 2) : data.stateCode || "27",
        books_beginning_from: data.booksBeginningFrom,
        financial_year_start: data.financialYearStart,
        financial_year_end: data.financialYearEnd,
        feature_flags: JSON.stringify({
          ...DEFAULT_ENTITY_FEATURE_FLAGS,
          legalConstitution: constitution,
          editLog: isCompanyOrLlp ? true : (selF?.editLog ?? true),
          gst: effectiveIsGstRegistered,
          tds: resolvedTds,
          tcs: resolvedTcs,
          inventory: selF?.inventory ?? true,
          payroll: selF?.payroll ?? false,
          importExport: selF?.importExport ?? false,
          manufacturing: selF?.manufacturing ?? false,
          costingTracking: selF?.costingTracking ?? false,
          financialAccountingAdvanced: selF?.financialAccountingAdvanced ?? false,
          indAsStandards: selF?.indAsStandards ?? isCompanyOrLlp,
          accountingStandardMode: selF?.accountingStandardMode ?? (isCompanyOrLlp ? "IND_AS_IFRS" : "DUAL_MAP"),
          annualTurnoverInr: selF?.annualTurnoverInr ?? 0,
          legalName: data.legalName,
          primaryCurrency: currency,
        }),
      })
      .returning();

    return { createdTenant: t, primaryEntity: ent, effectiveIsGstRegistered };
  });

  // Persist initial service-profile selection (e.g. ITR Only, GST+ITR, CA Suite, Full ERP)
  const initialServices =
    data.enabledServices && data.enabledServices.length > 0
      ? Array.from(new Set(data.enabledServices))
      : DEFAULT_COMPLIANCE_PROFILE.services;
  const initialStore = {
    profile: {
      mode: data.workspaceMode,
      services: initialServices,
      updatedAt: new Date().toISOString(),
    },
    rocFilings: [],
    cmaSnapshots: [],
    transfers: [],
    tasks: [],
  };
  await db.insert(mlModelRegistry).values({
    model_key: `compliance_suite_store:${createdTenant.id}`,
    parameters_json: JSON.stringify(initialStore),
    parameters_jsonb: initialStore as unknown as Record<string, unknown>,
    samples_trained: 0,
    last_tuned_at: new Date(),
    tuning_window: "COMPLIANCE_SUITE_JSONB",
  });

  await seedEntityDefaults(createdTenant.id, primaryEntity.id, "IN01", {
    isGstRegistered: effectiveIsGstRegistered,
    enableTds: resolvedTds,
    enableTcs: resolvedTcs,
  });

  return NextResponse.json(
    { tenant: createdTenant, primaryEntity },
    { status: 201 }
  );
}
