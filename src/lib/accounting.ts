import "server-only";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import {
  chartOfAccounts,
  costCenters,
  db,
  entities,
  inventoryItems,
  inventoryMovements,
  journalLines,
  manufacturingBoms,
  manufacturingOrders,
  partyProfiles,
  payrollRuns,
  pool,
  tdsChallans,
  tenantMembers,
  tenants,
  voucherAttachments,
  vouchers,
} from "@/db";
import { decryptSecret, maskSecret } from "@/lib/crypto";
import type { EntityFeatureFlags } from "@/lib/features";

export const CORE_SAP_GL_ACCOUNTS = [
  { gl_code: "100100", name: "Cash in Hand", account_group: "ASSET", sub_group: "Cash" },
  { gl_code: "100200", name: "Bank Current Account", account_group: "ASSET", sub_group: "Bank" },
  { gl_code: "110100", name: "Sundry Debtors (AR)", account_group: "ASSET", sub_group: "Accounts Receivable" },
  { gl_code: "190100", name: "Inter-Branch Control A/c", account_group: "ASSET", sub_group: "Inter-Company" },
  { gl_code: "190200", name: "Bank Reconciliation Suspense A/c", account_group: "ASSET", sub_group: "Suspense & BRS" },
  { gl_code: "200100", name: "Sundry Creditors (AP)", account_group: "LIABILITY", sub_group: "Accounts Payable" },
  { gl_code: "300100", name: "Owner Capital Account", account_group: "EQUITY", sub_group: "Capital" },
  { gl_code: "300200", name: "Profit & Loss Account", account_group: "EQUITY", sub_group: "Reserves & Surplus" },
  { gl_code: "400100", name: "Sales & Operating Revenue", account_group: "REVENUE", sub_group: "Sales" },
  { gl_code: "500100", name: "Purchases & Direct Cost", account_group: "EXPENSE", sub_group: "Direct Cost" },
  { gl_code: "510100", name: "Operating & Admin Expenses", account_group: "EXPENSE", sub_group: "Operating" },
] as const;

export const GST_ELECTRONIC_LEDGERS = [
  { gl_code: "120100", name: "GST Electronic Credit Ledger (ITC)", account_group: "ASSET", sub_group: "GST Electronic Credit" },
  { gl_code: "120200", name: "GST Electronic Cash Ledger (PMT-06)", account_group: "ASSET", sub_group: "GST Electronic Cash" },
  { gl_code: "120300", name: "GST ITC Claiming / IMS Pending Ledger", account_group: "ASSET", sub_group: "GST Claiming" },
  { gl_code: "120400", name: "GST ITC Reversal & Reclaim Ledger (R42/43)", account_group: "ASSET", sub_group: "GST Reversal" },
  { gl_code: "120500", name: "GST RCM Electronic Credit Ledger", account_group: "ASSET", sub_group: "GST RCM Credit" },
  { gl_code: "210100", name: "GST Electronic Liability Register (Output)", account_group: "LIABILITY", sub_group: "GST Electronic Liability" },
  { gl_code: "210400", name: "GST Blocked Credit (Sec 17(5)) Ledger", account_group: "LIABILITY", sub_group: "GST Liability" },
  { gl_code: "210500", name: "GST RCM Liability Ledger (Sec 9(3)/9(4))", account_group: "LIABILITY", sub_group: "GST RCM Liability" },
] as const;

export const TDS_AUTO_LEDGERS = [
  {
    gl_code: "220100",
    name: "TDS Payable (194C / 194J / 194I / 194H)",
    account_group: "LIABILITY",
    sub_group: "Duties & Taxes",
    tds_section: "194J",
    tds_rate: "10.00",
  },
] as const;

export const TCS_AUTO_LEDGERS = [
  {
    gl_code: "220150",
    name: "TCS Payable (206C(1) / 206C(1H))",
    account_group: "LIABILITY",
    sub_group: "Duties & Taxes",
    tds_section: "206C",
    tds_rate: "0.10",
  },
] as const;

export const PAYROLL_AUTO_LEDGERS = [
  { gl_code: "220100", name: "Salary & Wages Payable", account_group: "LIABILITY", sub_group: "Payroll" },
  { gl_code: "220200", name: "EPF & ESI Statutory Payable", account_group: "LIABILITY", sub_group: "Payroll" },
  { gl_code: "520100", name: "Payroll & Employee Benefits", account_group: "EXPENSE", sub_group: "Payroll" },
] as const;

export const MANUFACTURING_AUTO_LEDGERS = [
  { gl_code: "130200", name: "Finished Goods & WIP Stock A/c", account_group: "ASSET", sub_group: "Manufacturing WIP" },
  { gl_code: "530100", name: "Raw Material Consumption (BOM)", account_group: "EXPENSE", sub_group: "Manufacturing" },
  { gl_code: "530200", name: "Job Work & Conversion Charges", account_group: "EXPENSE", sub_group: "Job Work" },
] as const;

export const INCOME_TAX_AUTO_LEDGERS = [
  { gl_code: "120600", name: "Advance Income Tax & MAT Credit", account_group: "ASSET", sub_group: "Income Tax" },
  { gl_code: "220300", name: "Provision for Income Tax", account_group: "LIABILITY", sub_group: "Income Tax" },
] as const;

export async function ensureTenantAccess(
  tenantId: string,
  userId: string,
  userEmail?: string | null
) {
  const [tenant] = await db.select().from(tenants).where(eq(tenants.id, tenantId)).limit(1);
  if (!tenant) return null;

  if (tenant.owner_user_id === userId) {
    return {
      tenant,
      role: "MASTER_ADMIN" as const,
      permissions: {
        entityId: null as string | null,
        canCreate: true,
        canPost: true,
        canDelete: true,
        canViewConsolidated: true,
      },
    };
  }

  const membershipConditions = [eq(tenantMembers.user_id, userId)];
  if (userEmail) {
    membershipConditions.push(eq(tenantMembers.user_email, userEmail.toLowerCase()));
  }

  const [member] = await db
    .select()
    .from(tenantMembers)
    .where(and(eq(tenantMembers.tenant_id, tenantId), or(...membershipConditions)))
    .limit(1);

  if (!member) return null;

  return {
    tenant,
    role: member.role,
    permissions: {
      entityId: member.entity_id,
      canCreate: member.can_create_voucher,
      canPost: member.can_post_voucher,
      canDelete: member.can_delete_voucher,
      canViewConsolidated: member.can_view_consolidated,
    },
  };
}

export async function seedEntityDefaults(
  tenantId: string,
  entityId: string,
  branchCode: string,
  opts: {
    isGstRegistered?: boolean;
    enableTds?: boolean;
    enableTcs?: boolean;
    enablePayroll?: boolean;
    enableManufacturing?: boolean;
    enableIncomeTax?: boolean;
  } = {}
) {
  const accountsToSeed = [
    ...CORE_SAP_GL_ACCOUNTS,
    ...(opts.isGstRegistered === true ? GST_ELECTRONIC_LEDGERS : []),
    ...(opts.enableTds === true ? TDS_AUTO_LEDGERS : []),
    ...(opts.enableTcs === true ? TCS_AUTO_LEDGERS : []),
    ...(opts.enablePayroll === true ? PAYROLL_AUTO_LEDGERS : []),
    ...(opts.enableManufacturing === true ? MANUFACTURING_AUTO_LEDGERS : []),
    ...(opts.enableIncomeTax === true ? INCOME_TAX_AUTO_LEDGERS : []),
  ];

  await db.insert(chartOfAccounts).values(
    accountsToSeed.map((acc) => ({
      tenant_id: tenantId,
      entity_id: entityId,
      gl_code: acc.gl_code,
      name: acc.name,
      account_group: acc.account_group,
      sub_group: acc.sub_group,
      tds_section: "tds_section" in acc ? acc.tds_section : "",
      tds_rate: "tds_rate" in acc ? acc.tds_rate : "0",
      opening_balance: "0",
    }))
  );

  await db.insert(costCenters).values([
    {
      tenant_id: tenantId,
      entity_id: entityId,
      code: `${branchCode}-HO`,
      name: "Head Office Control",
      department: "Finance & Admin",
    },
    {
      tenant_id: tenantId,
      entity_id: entityId,
      code: `${branchCode}-OPS`,
      name: "Operations & Sales",
      department: "Operations",
    },
  ]);
}

export async function ensureFeatureLedgers(
  tenantId: string,
  entityId: string,
  flags: Partial<EntityFeatureFlags>
) {
  const desired = [
    ...(flags.gst ? GST_ELECTRONIC_LEDGERS : []),
    ...(flags.tds ? TDS_AUTO_LEDGERS : []),
    ...(flags.tcs ? TCS_AUTO_LEDGERS : []),
    ...(flags.payroll ? PAYROLL_AUTO_LEDGERS : []),
    ...(flags.manufacturing || flags.bom || flags.jobWork ? MANUFACTURING_AUTO_LEDGERS : []),
    ...(flags.incomeTax ? INCOME_TAX_AUTO_LEDGERS : []),
  ];
  if (desired.length === 0) return;

  const existing = await db
    .select({ gl_code: chartOfAccounts.gl_code })
    .from(chartOfAccounts)
    .where(and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, entityId)));

  const existingCodes = new Set(existing.map((e) => e.gl_code));
  const missing = desired.filter((acc) => !existingCodes.has(acc.gl_code));
  if (missing.length === 0) return;

  await db.insert(chartOfAccounts).values(
    missing.map((acc) => ({
      tenant_id: tenantId,
      entity_id: entityId,
      gl_code: acc.gl_code,
      name: acc.name,
      account_group: acc.account_group,
      sub_group: acc.sub_group,
      tds_section: "tds_section" in acc ? acc.tds_section : "",
      tds_rate: "tds_rate" in acc ? acc.tds_rate : "0",
      opening_balance: "0",
    }))
  );
}

export async function getUserTenants(userId: string, userEmail?: string | null) {
  const owned = await db
    .select()
    .from(tenants)
    .where(eq(tenants.owner_user_id, userId))
    .orderBy(desc(tenants.created_at));

  const memberWhere = userEmail
    ? or(eq(tenantMembers.user_id, userId), eq(tenantMembers.user_email, userEmail.toLowerCase()))
    : eq(tenantMembers.user_id, userId);

  const memberRows = await db.select().from(tenantMembers).where(memberWhere);
  const memberTenantIds = memberRows
    .map((m) => m.tenant_id)
    .filter((id) => !owned.some((t) => t.id === id));

  const shared =
    memberTenantIds.length > 0
      ? await db.select().from(tenants).where(inArray(tenants.id, memberTenantIds))
      : [];

  return [...owned, ...shared];
}

let payrollSchemaEnsured = false;

/**
 * Ensures new Payroll, Employee KYC & Attendance tables/columns exist in Neon Postgres
 * before any Drizzle SSR query selects from payrollRuns.
 */
export async function ensurePayrollSchemaReady() {
  if (payrollSchemaEnsured) return;
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS employees (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        emp_code text NOT NULL,
        full_name text NOT NULL,
        father_or_spouse_name text NOT NULL DEFAULT '',
        relationship_type text NOT NULL DEFAULT 'FATHER',
        date_of_birth text NOT NULL DEFAULT '',
        gender text NOT NULL DEFAULT 'M',
        marital_status text NOT NULL DEFAULT 'SINGLE',
        date_of_joining text NOT NULL DEFAULT '2026-04-01',
        date_of_exit text NOT NULL DEFAULT '',
        exit_reason text NOT NULL DEFAULT '',
        designation text NOT NULL DEFAULT '',
        department text NOT NULL DEFAULT 'Operations',
        phone text NOT NULL DEFAULT '',
        email text NOT NULL DEFAULT '',
        pan text NOT NULL DEFAULT '',
        aadhaar_number text NOT NULL DEFAULT '',
        uan_number text NOT NULL DEFAULT '',
        previous_pf_member_id text NOT NULL DEFAULT '',
        esic_ip_number text NOT NULL DEFAULT '',
        esic_dispensary text NOT NULL DEFAULT '',
        nominee_name text NOT NULL DEFAULT '',
        nominee_relation text NOT NULL DEFAULT '',
        international_worker boolean NOT NULL DEFAULT false,
        bank_name text NOT NULL DEFAULT '',
        bank_account_no text NOT NULL DEFAULT '',
        bank_ifsc text NOT NULL DEFAULT '',
        basic_salary numeric(14,2) NOT NULL DEFAULT 15000,
        da_salary numeric(14,2) NOT NULL DEFAULT 0,
        hra numeric(14,2) NOT NULL DEFAULT 0,
        conveyance_allowance numeric(14,2) NOT NULL DEFAULT 0,
        special_allowance numeric(14,2) NOT NULL DEFAULT 0,
        epf_applicable boolean NOT NULL DEFAULT true,
        epf_cap_15k boolean NOT NULL DEFAULT true,
        esi_applicable boolean NOT NULL DEFAULT true,
        pt_applicable boolean NOT NULL DEFAULT false,
        pt_amount numeric(10,2) NOT NULL DEFAULT 0,
        tds_monthly numeric(12,2) NOT NULL DEFAULT 0,
        status text NOT NULL DEFAULT 'ACTIVE',
        profile_history text NOT NULL DEFAULT '[]',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE employees ADD COLUMN IF NOT EXISTS profile_history text NOT NULL DEFAULT '[]';
      CREATE TABLE IF NOT EXISTS attendance_logs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid NOT NULL REFERENCES entities(id) ON DELETE CASCADE,
        employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
        attendance_date text NOT NULL,
        month_key text NOT NULL,
        status text NOT NULL DEFAULT 'PRESENT',
        overtime_hours numeric(6,2) NOT NULL DEFAULT 0,
        remarks text NOT NULL DEFAULT '',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS employee_id uuid REFERENCES employees(id) ON DELETE SET NULL;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS month_key text NOT NULL DEFAULT '';
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS esic_ip_number text DEFAULT '';
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS working_days numeric(6,2) NOT NULL DEFAULT 30;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS paid_days numeric(6,2) NOT NULL DEFAULT 30;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS ncp_days numeric(6,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS basic_earned numeric(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS hra_earned numeric(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS other_earned numeric(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS overtime_pay numeric(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS eps_employer numeric(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS epf_admin_charges numeric(14,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS professional_tax numeric(12,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS tds_deducted numeric(12,2) NOT NULL DEFAULT 0;
      ALTER TABLE payroll_runs ADD COLUMN IF NOT EXISTS challan_status text NOT NULL DEFAULT 'POSTED';
    `);
    payrollSchemaEnsured = true;
  } catch (err) {
    console.error("[ensurePayrollSchemaReady warning]", err);
  }
}

export async function getTenantWorkspaceData(tenantId: string) {
  await ensurePayrollSchemaReady();
  const [
    entityList,
    memberList,
    coaList,
    ccList,
    voucherList,
    tdsList,
    payrollList,
    invItems,
    invMovements,
    parties,
    mfgBoms,
    mfgOrders,
  ] = await Promise.all([
    db.select().from(entities).where(eq(entities.tenant_id, tenantId)),
    db.select().from(tenantMembers).where(eq(tenantMembers.tenant_id, tenantId)),
    db.select().from(chartOfAccounts).where(eq(chartOfAccounts.tenant_id, tenantId)),
    db.select().from(costCenters).where(eq(costCenters.tenant_id, tenantId)),
    db
      .select()
      .from(vouchers)
      .where(eq(vouchers.tenant_id, tenantId))
      .orderBy(desc(vouchers.created_at))
      .limit(100),
    db
      .select()
      .from(tdsChallans)
      .where(eq(tdsChallans.tenant_id, tenantId))
      .orderBy(desc(tdsChallans.created_at))
      .limit(50),
    db
      .select()
      .from(payrollRuns)
      .where(eq(payrollRuns.tenant_id, tenantId))
      .orderBy(desc(payrollRuns.created_at))
      .limit(50)
      .catch(() => []),
    db
      .select()
      .from(inventoryItems)
      .where(eq(inventoryItems.tenant_id, tenantId))
      .orderBy(desc(inventoryItems.created_at)),
    db
      .select()
      .from(inventoryMovements)
      .where(eq(inventoryMovements.tenant_id, tenantId))
      .orderBy(desc(inventoryMovements.created_at))
      .limit(100),
    db
      .select()
      .from(partyProfiles)
      .where(eq(partyProfiles.tenant_id, tenantId))
      .orderBy(desc(partyProfiles.created_at)),
    db
      .select()
      .from(manufacturingBoms)
      .where(eq(manufacturingBoms.tenant_id, tenantId))
      .orderBy(desc(manufacturingBoms.created_at)),
    db
      .select()
      .from(manufacturingOrders)
      .where(eq(manufacturingOrders.tenant_id, tenantId))
      .orderBy(desc(manufacturingOrders.created_at))
      .limit(100),
  ]);

  const sanitizedEntities = entityList.map((e) => ({
    ...e,
    eway_api_key_enc: e.eway_api_key_enc ? maskSecret(decryptSecret(e.eway_api_key_enc)) : "",
    eway_password_enc: e.eway_password_enc ? "SAVED" : "",
  }));

  const voucherIds = voucherList.map((v) => v.id);
  const [lines, attachments] =
    voucherIds.length > 0
      ? await Promise.all([
          db.select().from(journalLines).where(inArray(journalLines.voucher_id, voucherIds)),
          db
            .select()
            .from(voucherAttachments)
            .where(inArray(voucherAttachments.voucher_id, voucherIds)),
        ])
      : [[], []];

  return {
    entities: sanitizedEntities,
    members: memberList,
    chartOfAccounts: coaList,
    costCenters: ccList,
    vouchers: voucherList,
    journalLines: lines,
    attachments,
    tdsChallans: tdsList,
    payrollRuns: payrollList,
    inventoryItems: invItems,
    inventoryMovements: invMovements,
    partyProfiles: parties,
    manufacturingBoms: mfgBoms,
    manufacturingOrders: mfgOrders,
  };
}

export async function computeFinancialStatements(tenantId: string, entityId?: string | null) {
  const filterCondition = entityId
    ? and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, entityId))
    : eq(chartOfAccounts.tenant_id, tenantId);

  const rows = await db
    .select({
      accountId: chartOfAccounts.id,
      entityId: chartOfAccounts.entity_id,
      glCode: chartOfAccounts.gl_code,
      name: chartOfAccounts.name,
      accountGroup: chartOfAccounts.account_group,
      subGroup: chartOfAccounts.sub_group,
      openingBalance: chartOfAccounts.opening_balance,
      totalDebit: sql<string>`COALESCE(SUM(${journalLines.debit}), 0)::numeric(14,2)`,
      totalCredit: sql<string>`COALESCE(SUM(${journalLines.credit}), 0)::numeric(14,2)`,
    })
    .from(chartOfAccounts)
    .leftJoin(journalLines, eq(journalLines.account_id, chartOfAccounts.id))
    .where(filterCondition)
    .groupBy(chartOfAccounts.id);

  const trialBalance = rows.map((r) => {
    const debit = Number(r.totalDebit ?? 0);
    const credit = Number(r.totalCredit ?? 0);
    const opening = Number(r.openingBalance ?? 0);
    const net = Number((opening + debit - credit).toFixed(2));
    return {
      ...r,
      totalDebit: debit,
      totalCredit: credit,
      netBalance: net,
    };
  });

  const totals = {
    totalDebit: Number(trialBalance.reduce((s, r) => s + r.totalDebit, 0).toFixed(2)),
    totalCredit: Number(trialBalance.reduce((s, r) => s + r.totalCredit, 0).toFixed(2)),
    revenue: Number(
      trialBalance
        .filter((r) => r.accountGroup === "REVENUE")
        .reduce((s, r) => s + (r.totalCredit - r.totalDebit), 0)
        .toFixed(2)
    ),
    expenses: Number(
      trialBalance
        .filter((r) => r.accountGroup === "EXPENSE")
        .reduce((s, r) => s + (r.totalDebit - r.totalCredit), 0)
        .toFixed(2)
    ),
    assets: Number(
      trialBalance
        .filter((r) => r.accountGroup === "ASSET")
        .reduce((s, r) => s + r.netBalance, 0)
        .toFixed(2)
    ),
    liabilities: Number(
      trialBalance
        .filter((r) => r.accountGroup === "LIABILITY" || r.accountGroup === "EQUITY")
        .reduce((s, r) => s + (r.totalCredit - r.totalDebit), 0)
        .toFixed(2)
    ),
  };

  const netProfit = Number((totals.revenue - totals.expenses).toFixed(2));
  const liabilitiesAndEquity = Number((totals.liabilities + netProfit).toFixed(2));

  // Branch-wise P&L and Balance Sheet compilation
  const [entityRows, tenantVouchers, invItems] = await Promise.all([
    db.select().from(entities).where(eq(entities.tenant_id, tenantId)),
    db.select().from(vouchers).where(eq(vouchers.tenant_id, tenantId)),
    db.select().from(inventoryItems).where(eq(inventoryItems.tenant_id, tenantId)),
  ]);

  const branchStatements = entityRows.map((ent) => {
    const branchAccounts = trialBalance.filter((r) => r.entityId === ent.id);
    const rev = Number(
      branchAccounts
        .filter((r) => r.accountGroup === "REVENUE")
        .reduce((s, r) => s + (r.totalCredit - r.totalDebit), 0)
        .toFixed(2)
    );
    const exp = Number(
      branchAccounts
        .filter((r) => r.accountGroup === "EXPENSE")
        .reduce((s, r) => s + (r.totalDebit - r.totalCredit), 0)
        .toFixed(2)
    );
    const branchAssets = Number(
      branchAccounts
        .filter((r) => r.accountGroup === "ASSET")
        .reduce((s, r) => s + r.netBalance, 0)
        .toFixed(2)
    );
    const branchLiab = Number(
      branchAccounts
        .filter((r) => r.accountGroup === "LIABILITY" || r.accountGroup === "EQUITY")
        .reduce((s, r) => s + (r.totalCredit - r.totalDebit), 0)
        .toFixed(2)
    );
    const branchStockValue = Number(
      invItems
        .filter((it) => it.entity_id === ent.id)
        .reduce((s, it) => s + Number(it.qty_on_hand) * Number(it.avg_cost), 0)
        .toFixed(2)
    );
    return {
      entityId: ent.id,
      companyCode: ent.company_code,
      entityName: ent.name,
      isGstRegistered: ent.is_gst_registered,
      revenue: rev,
      expenses: exp,
      netProfit: Number((rev - exp).toFixed(2)),
      assets: branchAssets,
      liabilitiesAndEquity: Number((branchLiab + (rev - exp)).toFixed(2)),
      stockValue: branchStockValue,
    };
  });

  // Customer / Vendor Payment Aging Analysis (AR / AP buckets)
  const todayMs = Date.now();
  const agingBuckets = { current0to30: 0, days31to60: 0, days61to90: 0, over90: 0 };
  const openReceivables: Array<{
    voucherId: string;
    voucherNumber: string;
    partyName: string;
    voucherType: string;
    postingDate: string;
    dueDate: string;
    totalAmount: number;
    paidAmount: number;
    balanceDue: number;
    ageDays: number;
    paymentStatus: string;
  }> = [];

  for (const v of tenantVouchers) {
    if (v.voucher_type !== "SALES" && v.voucher_type !== "PURCHASE") continue;
    const total = Number(v.total_amount);
    const paid = Number(v.paid_amount ?? 0);
    const balance = Number(Math.max(0, total - paid).toFixed(2));
    if (balance <= 0) continue;

    const refDate = v.due_date || v.posting_date;
    const ageDays = Math.max(0, Math.floor((todayMs - new Date(refDate).getTime()) / 86400000));
    if (ageDays <= 30) agingBuckets.current0to30 += balance;
    else if (ageDays <= 60) agingBuckets.days31to60 += balance;
    else if (ageDays <= 90) agingBuckets.days61to90 += balance;
    else agingBuckets.over90 += balance;

    openReceivables.push({
      voucherId: v.id,
      voucherNumber: v.voucher_number,
      partyName: v.party_name || "Counterparty",
      voucherType: v.voucher_type,
      postingDate: v.posting_date,
      dueDate: v.due_date || v.posting_date,
      totalAmount: total,
      paidAmount: paid,
      balanceDue: balance,
      ageDays,
      paymentStatus: v.payment_status ?? "OPEN",
    });
  }

  const totalInventoryValue = Number(
    invItems
      .reduce((s, it) => s + Number(it.qty_on_hand) * Number(it.avg_cost), 0)
      .toFixed(2)
  );

  // Exceptions Report: Negative Stock, Negative Ledgers, Draft/Incomplete Vouchers
  const negativeStock = invItems
    .filter((i) => Number(i.qty_on_hand) < 0)
    .map((i) => ({
      id: i.id,
      sku: i.sku,
      name: i.name,
      qtyOnHand: Number(i.qty_on_hand),
      unit: i.unit,
    }));

  const negativeLedgers = trialBalance
    .filter((r) => {
      if (r.accountGroup === "ASSET" || r.accountGroup === "EXPENSE") return r.netBalance < 0;
      return r.totalCredit - r.totalDebit < 0;
    })
    .map((r) => ({
      accountId: r.accountId,
      glCode: r.glCode,
      name: r.name,
      accountGroup: r.accountGroup,
      balance:
        r.accountGroup === "ASSET" || r.accountGroup === "EXPENSE"
          ? r.netBalance
          : Number((r.totalCredit - r.totalDebit).toFixed(2)),
    }));

  const entityMap = new Map(entityRows.map((e) => [e.id, e]));
  const incompleteVouchers = tenantVouchers
    .filter((v) => {
      const ent = entityMap.get(v.entity_id);
      const missingGstinOnB2B =
        Boolean(ent?.is_gst_registered) &&
        Number(v.gst_amount) > 0 &&
        !v.party_gstin;
      return v.status === "DRAFT" || Number(v.total_amount) <= 0 || missingGstinOnB2B;
    })
    .map((v) => ({
      id: v.id,
      voucherNumber: v.voucher_number,
      voucherType: v.voucher_type,
      status: v.status,
      reason:
        v.status === "DRAFT"
          ? "Unposted DRAFT entry"
          : Number(v.total_amount) <= 0
          ? "Zero-amount voucher"
          : "GST voucher missing Party GSTIN",
    }));

  const tdsExceptions = tenantVouchers
    .filter((v) => {
      if (v.voucher_type !== "PURCHASE" && v.voucher_type !== "EXPENSE") return false;
      const amt = Number(v.taxable_amount || v.total_amount);
      const text = `${v.narration} ${v.party_name}`.toLowerCase();
      const kwHit = ["consulting", "software", "audit", "rent", "contractor", "freight", "commission", "legal"].some(
        (k) => text.includes(k)
      );
      return (amt >= 30000 || kwHit) && Number(v.tds_amount) <= 0;
    })
    .map((v) => ({
      id: v.id,
      voucherNumber: v.voucher_number,
      partyName: v.party_name || "Vendor",
      amount: Number(v.total_amount),
      reason: "ML TDS Flag: Possible Sec 194C/194J/194I applicability but TDS = 0",
    }));

  const tcsExceptions = tenantVouchers
    .filter((v) => {
      if (v.voucher_type !== "SALES") return false;
      const amt = Number(v.total_amount);
      const text = `${v.narration} ${v.party_name}`.toLowerCase();
      const tcsHit = ["scrap", "timber", "mineral", "motor vehicle"].some((k) => text.includes(k));
      return (tcsHit || amt >= 5000000) && Number(v.tds_amount) <= 0;
    })
    .map((v) => ({
      id: v.id,
      voucherNumber: v.voucher_number,
      partyName: v.party_name || "Customer",
      amount: Number(v.total_amount),
      reason: "ML TCS Flag: Possible Sec 206C applicability but TCS = 0",
    }));

  const ewayExceptions = tenantVouchers
    .filter((v) => {
      const ent = entityMap.get(v.entity_id);
      if (!ent?.is_gst_registered) return false;
      if (v.voucher_type !== "SALES" && v.voucher_type !== "PURCHASE") return false;
      return Number(v.total_amount) >= 50000 && !v.eway_bill_no;
    })
    .map((v) => ({
      id: v.id,
      voucherNumber: v.voucher_number,
      amount: Number(v.total_amount),
      reason: !v.party_gstin
        ? "Consignment >= Rs 50,000 missing E-Way Bill & Party GSTIN"
        : "Consignment >= Rs 50,000 saved without E-Way Bill number",
    }));

  const gstrExceptions = tenantVouchers
    .filter((v) => {
      const ent = entityMap.get(v.entity_id);
      if (!ent?.is_gst_registered) return false;
      if (v.voucher_type !== "SALES" && v.voucher_type !== "PURCHASE") return false;
      const gst = Number(v.gst_amount);
      return (gst > 0 && !v.party_gstin) || (v.party_gstin && v.party_gstin.length !== 15);
    })
    .map((v) => ({
      id: v.id,
      voucherNumber: v.voucher_number,
      reason:
        v.party_gstin && v.party_gstin.length !== 15
          ? `GSTR-1/3B JSON Error: Invalid GSTIN length (${v.party_gstin})`
          : "GSTR-1 B2B / GSTR-2B Match Warning: Missing Party GSTIN on taxable invoice",
    }));

  // GSTR-9 / GSTR-9C & Composition Annual Compliance Engine
  const gstSalesTurnover = Number(
    tenantVouchers
      .filter((v) => {
        const ent = entityMap.get(v.entity_id);
        return Boolean(ent?.is_gst_registered) && v.voucher_type === "SALES";
      })
      .reduce((s, v) => s + Number(v.taxable_amount || v.total_amount), 0)
      .toFixed(2)
  );
  const outputGstTotal = Number(
    tenantVouchers
      .filter((v) => v.voucher_type === "SALES")
      .reduce((s, v) => s + Number(v.gst_amount), 0)
      .toFixed(2)
  );
  const inputItcTotal = Number(
    tenantVouchers
      .filter((v) => v.voucher_type === "PURCHASE")
      .reduce((s, v) => s + Number(v.gst_amount), 0)
      .toFixed(2)
  );

  const purchaseVouchers = tenantVouchers.filter((v) => v.voucher_type === "PURCHASE");
  const eligiblePurchases = purchaseVouchers.filter(
    (v) => Boolean(v.party_gstin && v.party_gstin.trim().length === 15)
  );
  const gstr2bEligibleItcTotal = Number(
    eligiblePurchases.reduce((s, v) => s + Number(v.gst_amount), 0).toFixed(2)
  );
  const seenPurchKeys = new Map<string, { voucherNumber: string; gst: number }>();
  const duplicatePurchaseWarnings: Array<{ voucherNumber: string; partyName: string; gstAmount: number; note: string }> = [];
  for (const v of purchaseVouchers) {
    const invKey = (v.supplier_invoice_no || v.voucher_number || "").trim().toLowerCase();
    const partyKey = (v.party_gstin || v.party_name || "").trim().toLowerCase();
    const composite = `${partyKey}::${invKey}::${Number(v.taxable_amount).toFixed(2)}`;
    if (seenPurchKeys.has(composite)) {
      duplicatePurchaseWarnings.push({
        voucherNumber: v.voucher_number,
        partyName: v.party_name || "Vendor",
        gstAmount: Number(v.gst_amount),
        note: `Duplicate bill "${invKey}" entered multiple times (${v.supplier_invoice_no ? "Party Bill Match" : "Missing Supplier Bill No"})`,
      });
    } else {
      seenPurchKeys.set(composite, { voucherNumber: v.voucher_number, gst: Number(v.gst_amount) });
    }
  }
  const roundOffVariances = purchaseVouchers
    .map((v) => {
      const calcTotal = Number((Number(v.taxable_amount) + Number(v.gst_amount)).toFixed(2));
      const storedTotal = Number(Number(v.total_amount).toFixed(2));
      const diff = Number((storedTotal - calcTotal).toFixed(2));
      return {
        voucherNumber: v.voucher_number,
        partyName: v.party_name || "Vendor",
        calcTotal,
        storedTotal,
        diff,
      };
    })
    .filter((x) => Math.abs(x.diff) > 0.01);

  const glBalanceByCode = (code: string) => {
    const row = trialBalance.find((t) => t.glCode === code);
    if (!row) return 0;
    return row.accountGroup === "ASSET" ? row.netBalance : Number((row.totalCredit - row.totalDebit).toFixed(2));
  };

  const gstCompliance = {
    aggregateTurnover: gstSalesTurnover,
    compositionEligible: gstSalesTurnover <= 15000000,
    gstr9Applicable: gstSalesTurnover > 20000000,
    gstr9Status:
      gstSalesTurnover > 20000000
        ? "MANDATORY (> Rs 2 Cr)"
        : "OPTIONAL (Turnover <= Rs 2 Cr)",
    gstr9cApplicable: gstSalesTurnover > 50000000,
    gstr9cStatus:
      gstSalesTurnover > 50000000
        ? "MANDATORY Self-Certified Reconciliation (> Rs 5 Cr)"
        : "EXEMPT (Turnover <= Rs 5 Cr)",
    preparedGstr9: {
      fy: "2026-27",
      table4_outwardTaxable: gstSalesTurnover,
      table4_outputTax: outputGstTotal,
      table6_itcAvailed: gstr2bEligibleItcTotal,
      table6_booksPurchaseItcGross: inputItcTotal,
      table6_duplicateItcFlagged: Number(
        duplicatePurchaseWarnings.reduce((s, d) => s + d.gstAmount, 0).toFixed(2)
      ),
      table9_netTaxPayable: Number(Math.max(0, outputGstTotal - gstr2bEligibleItcTotal).toFixed(2)),
    },
    preparedGstr9c: {
      fy: "2026-27",
      table5_auditedBookTurnover: totals.revenue,
      table5_gstr9Turnover: gstSalesTurnover,
      table5_unreconciledDiff: Number((totals.revenue - gstSalesTurnover).toFixed(2)),
      table9_netPayableAsPerAudit: outputGstTotal,
    },
    reconciliationTables: {
      gstr1OutwardTax: outputGstTotal,
      gstr3bOutputDeclared: outputGstTotal,
      gstr1Vs3bDiff: 0,
      booksPurchaseItc: inputItcTotal,
      gstr2bEligibleItc: gstr2bEligibleItcTotal,
      imsPendingCount: purchaseVouchers.filter((v) => !v.party_gstin).length,
      gstr2bVsBooksMismatch: Number((inputItcTotal - gstr2bEligibleItcTotal).toFixed(2)),
      duplicatePurchaseCount: duplicatePurchaseWarnings.length,
      duplicatePurchaseWarnings,
      roundOffVariances,
      electronicLedgersInBooks: {
        creditLedger_120100: glBalanceByCode("120100"),
        cashLedger_120200: glBalanceByCode("120200"),
        imsPending_120300: glBalanceByCode("120300"),
        liabilityLedger_210100: glBalanceByCode("210100"),
      },
      rateWiseProjectReport: [0, 5, 12, 18, 28].map((slab) => {
        const slabVouchers = tenantVouchers.filter((v) => {
          const base = Number(v.taxable_amount);
          const gst = Number(v.gst_amount);
          if (base <= 0) return slab === 0;
          const pct = Math.round((gst / base) * 100);
          return Math.abs(pct - slab) <= 1;
        });
        return {
          gstRatePct: slab,
          voucherCount: slabVouchers.length,
          taxableTotal: Number(slabVouchers.reduce((s, v) => s + Number(v.taxable_amount), 0).toFixed(2)),
          gstTotal: Number(slabVouchers.reduce((s, v) => s + Number(v.gst_amount), 0).toFixed(2)),
        };
      }),
    },
  };

  // Manufacturing, Trading, P&L & Cash Flow derived directly from Trial Balance GL codes
  const netByPrefix = (prefixes: string[], side: "DEBIT" | "CREDIT") =>
    Number(
      trialBalance
        .filter((r) => prefixes.some((p) => r.glCode.startsWith(p)))
        .reduce((s, r) => s + (side === "DEBIT" ? r.totalDebit - r.totalCredit : r.totalCredit - r.totalDebit), 0)
        .toFixed(2)
    );

  const rawMaterialConsumed = Number(Math.abs(netByPrefix(["5301"], "DEBIT")).toFixed(2));
  const jobWorkAndConversion = Number(Math.abs(netByPrefix(["5302"], "DEBIT")).toFixed(2));
  const costOfProduction = Number(
    Math.max(rawMaterialConsumed + jobWorkAndConversion, netByPrefix(["1302"], "DEBIT")).toFixed(2)
  );
  const salesRevenue = totals.revenue;
  const directPurchases = Math.max(0, netByPrefix(["5001"], "DEBIT"));
  const closingStock = totalInventoryValue;
  const grossProfit = Number((salesRevenue + closingStock - (directPurchases + costOfProduction)).toFixed(2));
  const operatingExpenses = Number((totals.expenses - directPurchases - costOfProduction).toFixed(2));
  const cashBankNet = netByPrefix(["1001", "1002"], "DEBIT");
  const investingOutflow = Math.max(0, netByPrefix(["1301", "1401", "1501"], "DEBIT"));
  const financingInflow = netByPrefix(["2301", "3001"], "CREDIT");
  const operatingCashFlow = Number((cashBankNet + investingOutflow - financingInflow).toFixed(2));

  return {
    trialBalance,
    manufacturingAccount: {
      rawMaterialConsumed,
      jobWorkAndConversion,
      costOfProduction,
    },
    tradingAccount: {
      salesRevenue,
      directPurchases,
      costOfProduction,
      closingStock,
      grossProfit,
    },
    pnl: {
      revenue: totals.revenue,
      expenses: totals.expenses,
      operatingExpenses,
      netProfit,
    },
    balanceSheet: {
      assets: totals.assets,
      liabilitiesAndEquity,
    },
    cashFlow: {
      operatingCashFlow,
      investingCashFlow: Number((-investingOutflow).toFixed(2)),
      financingCashFlow: financingInflow,
      netCashClosing: cashBankNet,
    },
    branchStatements,
    aging: {
      buckets: agingBuckets,
      openItems: openReceivables,
    },
    inventorySummary: {
      totalSkus: invItems.length,
      totalValuation: totalInventoryValue,
      lowStockCount: invItems.filter((i) => Number(i.qty_on_hand) <= Number(i.reorder_level)).length,
    },
    exceptions: {
      negativeStock,
      negativeLedgers,
      incompleteVouchers,
      tdsExceptions,
      tcsExceptions,
      ewayExceptions,
      gstrExceptions,
    },
    gstCompliance,
    totals,
  };
}
