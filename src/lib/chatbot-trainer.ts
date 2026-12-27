import "server-only";
import crypto from "node:crypto";
import { and, eq, like, sql } from "drizzle-orm";
import { db, entities, mlModelRegistry, tenants } from "@/db";
import { upsertMlRegistryLocked } from "@/lib/ml-registry-upsert";
import { computeResourceSummary, type ResourceHubStore } from "@/lib/resource-management";
import type { GstPortalHubStore } from "@/lib/gst-portal-hub";

export function chatbotModelKey(tenantId: string, entityId?: string | null): string {
  return entityId ? `chatbot_business_ml:${tenantId}:${entityId}` : `chatbot_business_ml:${tenantId}`;
}

export interface ChatbotQaCorrection {
  id: string;
  question: string;
  tokens: string[];
  preferredAnswer: string;
  helpfulCount: number;
  feedbackType: "HELPFUL" | "CORRECTION";
  createdBy: string;
  updatedAt: string;
}

export interface ChatbotMonthlyPoint {
  month: string; // YYYY-MM
  sales: number;
  purchases: number;
  expenses: number;
  netCashDelta: number;
  voucherCount: number;
}

export interface ChatbotTopParty {
  name: string;
  gstin: string;
  voucherCount: number;
  totalAmount: number;
}

export interface ChatbotTopSku {
  name: string;
  hsnCode: string;
  qtyOnHand: number;
  unit: string;
  avgCost: number;
  stockValue: number;
  reorderLevel: number;
}

export interface ChatbotEntityProfile {
  id: string;
  companyCode: string;
  name: string;
  entityRole: string;
  isGstRegistered: boolean;
  gstin: string;
  stateCode: string;
  address: string;
  pincode: string;
}

export interface BusinessChatbotKnowledgeState {
  tenantId: string;
  entityId: string | null;
  tenantName: string;
  dataFingerprint: string;
  trainedAt: string;
  version: number;
  accuracyScore: string;
  samplesIndexed: number;
  kpis: {
    entitiesCount: number;
    totalVouchers: number;
    postedVouchers: number;
    revenue: number;
    directPurchases: number;
    otherExpenses: number;
    totalExpenses: number;
    netProfit: number;
    netMarginPct: number;
    cashAndBankBalance: number;
    receivablesDr: number;
    payablesCr: number;
    totalAssets: number;
    totalLiabilitiesAndEquity: number;
    totalSkus: number;
    stockValuation: number;
    lowStockCount: number;
    employeesCount: number;
    payrollRunsCount: number;
    monthlyPayrollGross: number;
    openNoticesCount: number;
    openNoticeDemandInr: number;
    pendingRefundsCount: number;
    pendingRefundInr: number;
    challansCount: number;
    resourcesCount: number;
    resourcesInUseCount: number;
    resourcesOverdueMaintCount: number;
    resourceAllocatedBudgetInr: number;
  };
  entities: ChatbotEntityProfile[];
  monthlyTrend: ChatbotMonthlyPoint[];
  topCustomers: ChatbotTopParty[];
  topVendors: ChatbotTopParty[];
  topSkus: ChatbotTopSku[];
  lowStockItems: ChatbotTopSku[];
  vocabularyAliases: string[];
  qaCorrections: ChatbotQaCorrection[];
}

const STOP_WORDS = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "to", "of", "in", "on", "for", "with", "at",
  "by", "from", "and", "or", "what", "how", "many", "much", "show", "tell", "give", "me", "my",
  "our", "we", "i", "please", "can", "do", "does", "list", "all", "get", "about", "info", "details",
  "ka", "ke", "ki", "ko", "se", "hai", "hain", "kya", "kitna", "kitni", "kitne", "batao", "dikhao",
  "aur", "ya", "mein", "me", "par", "pe", "bhai", "sir", "karo", "sab", "sari", "saari",
]);

export function tokenizeBusinessText(input: string): string[] {
  const cleaned = input
    .toLowerCase()
    .replace(/[?.,!/:;()'"`\-_।॥]+/g, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 2 && !STOP_WORDS.has(w));
  return Array.from(new Set(cleaned)).slice(0, 40);
}

function round2(n: unknown): number {
  const val = Number(n ?? 0);
  return Number.isFinite(val) ? Math.round(val * 100) / 100 : 0;
}

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export async function loadBusinessChatbotState(
  tenantId: string,
  entityId?: string | null
): Promise<BusinessChatbotKnowledgeState | null> {
  const key = chatbotModelKey(tenantId, entityId || null);
  const [row] = await db
    .select()
    .from(mlModelRegistry)
    .where(eq(mlModelRegistry.model_key, key))
    .limit(1);
  if (!row?.parameters_json) return null;
  const parsed = safeParseJson<Partial<BusinessChatbotKnowledgeState> | null>(row.parameters_json, null);
  if (!parsed || !parsed.kpis) return null;
  return {
    tenantId,
    entityId: entityId || null,
    tenantName: String(parsed.tenantName || "Workspace"),
    dataFingerprint: String(parsed.dataFingerprint || ""),
    trainedAt: String(parsed.trainedAt || row.last_tuned_at?.toISOString() || new Date().toISOString()),
    version: Number(row.version || parsed.version || 1),
    accuracyScore: String(row.accuracy_score || parsed.accuracyScore || "0.9000"),
    samplesIndexed: Number(row.samples_trained || parsed.samplesIndexed || 0),
    kpis: parsed.kpis,
    entities: Array.isArray(parsed.entities) ? parsed.entities : [],
    monthlyTrend: Array.isArray(parsed.monthlyTrend) ? parsed.monthlyTrend : [],
    topCustomers: Array.isArray(parsed.topCustomers) ? parsed.topCustomers : [],
    topVendors: Array.isArray(parsed.topVendors) ? parsed.topVendors : [],
    topSkus: Array.isArray(parsed.topSkus) ? parsed.topSkus : [],
    lowStockItems: Array.isArray(parsed.lowStockItems) ? parsed.lowStockItems : [],
    vocabularyAliases: Array.isArray(parsed.vocabularyAliases) ? parsed.vocabularyAliases : [],
    qaCorrections: Array.isArray(parsed.qaCorrections) ? parsed.qaCorrections : [],
  };
}

/**
 * Trains (indexes & fingerprints) the tenant's read-only Business Intelligence Chatbot model
 * directly from live PostgreSQL tables + GST Portal Hub + Resource Hub + Payroll.
 * NEVER modifies accounting vouchers, balances, or ledgers.
 */
export async function trainBusinessChatbotModel(params: {
  tenantId: string;
  entityId?: string | null;
  force?: boolean;
}): Promise<{ state: BusinessChatbotKnowledgeState; skippedNoChange: boolean }> {
  const { tenantId, force = false } = params;
  const scopedEntityId = params.entityId && params.entityId !== "ALL" ? params.entityId : null;
  const modelKey = chatbotModelKey(tenantId, scopedEntityId);

  const [
    prevState,
    tenantRows,
    entityRows,
    kpiRes,
    glAggRes,
    monthlyRes,
    topCustRes,
    topVendRes,
    stockAggRes,
    topSkuRes,
    lowSkuRes,
    hrRes,
    gstHubRows,
    resHubRes,
  ] = await Promise.all([
    loadBusinessChatbotState(tenantId, scopedEntityId),
    db.select({ id: tenants.id, name: tenants.name }).from(tenants).where(eq(tenants.id, tenantId)).limit(1),
    db
      .select({
        id: entities.id,
        company_code: entities.company_code,
        name: entities.name,
        entity_role: entities.entity_role,
        is_gst_registered: entities.is_gst_registered,
        gstin: entities.gstin,
        state_code: entities.state_code,
        address: entities.address,
        pincode: entities.pincode,
      })
      .from(entities)
      .where(
        scopedEntityId
          ? and(eq(entities.tenant_id, tenantId), eq(entities.id, scopedEntityId))
          : eq(entities.tenant_id, tenantId)
      ),
    db.execute(sql`
      SELECT
        COUNT(*)::int AS total_vouchers,
        COUNT(*) FILTER (WHERE status = 'POSTED')::int AS posted_vouchers,
        COALESCE(SUM(CASE WHEN status = 'POSTED' AND voucher_type = 'PURCHASE' THEN taxable_amount ELSE 0 END), 0)::float8 AS direct_purchases,
        COALESCE(SUM(CASE WHEN status = 'POSTED' AND voucher_type = 'EXPENSE' THEN taxable_amount ELSE 0 END), 0)::float8 AS other_expenses
      FROM vouchers
      WHERE tenant_id = ${tenantId}::uuid
        ${scopedEntityId ? sql`AND entity_id = ${scopedEntityId}::uuid` : sql``}
    `),
    db.execute(sql`
      SELECT
        coa.account_group,
        COALESCE(coa.sub_group, '') AS sub_group,
        COALESCE(coa.gl_code, '') AS gl_code,
        COALESCE(coa.is_bank_account, false) AS is_bank,
        SUM(
          CASE WHEN UPPER(COALESCE(coa.opening_balance_type, 'DR')) = 'CR'
            THEN -ABS(COALESCE(coa.opening_balance, 0))
            ELSE ABS(COALESCE(coa.opening_balance, 0))
          END
        )::float8 AS open_signed,
        SUM(COALESCE(jl_agg.dr, 0))::float8 AS dr_sum,
        SUM(COALESCE(jl_agg.cr, 0))::float8 AS cr_sum
      FROM chart_of_accounts coa
      LEFT JOIN (
        SELECT jl.account_id, SUM(jl.debit) AS dr, SUM(jl.credit) AS cr
        FROM journal_lines jl
        INNER JOIN vouchers v ON v.id = jl.voucher_id AND v.status = 'POSTED'
        WHERE jl.tenant_id = ${tenantId}::uuid
          ${scopedEntityId ? sql`AND jl.entity_id = ${scopedEntityId}::uuid` : sql``}
        GROUP BY jl.account_id
      ) jl_agg ON jl_agg.account_id = coa.id
      WHERE coa.tenant_id = ${tenantId}::uuid
        ${scopedEntityId ? sql`AND coa.entity_id = ${scopedEntityId}::uuid` : sql``}
      GROUP BY coa.account_group, COALESCE(coa.sub_group, ''), COALESCE(coa.gl_code, ''), COALESCE(coa.is_bank_account, false)
    `),
    db.execute(sql`
      WITH dn_dir AS (
        SELECT v.id,
          CASE
            WHEN COALESCE(SUM(CASE WHEN coa.account_group = 'REVENUE' THEN jl.credit ELSE 0 END), 0) > 0 THEN 'OUTWARD'
            WHEN COALESCE(SUM(CASE WHEN coa.account_group = 'EXPENSE' THEN jl.credit ELSE 0 END), 0) > 0 THEN 'INWARD'
            ELSE 'OTHER'
          END AS dir
        FROM vouchers v
        INNER JOIN journal_lines jl ON jl.voucher_id = v.id
        INNER JOIN chart_of_accounts coa ON coa.id = jl.account_id
        WHERE v.tenant_id = ${tenantId}::uuid
          AND v.status = 'POSTED'
          AND v.voucher_type = 'DEBIT_NOTE'
          ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
        GROUP BY v.id
      )
      SELECT
        SUBSTRING(v.posting_date, 1, 7) AS ym,
        COUNT(*)::int AS cnt,
        COALESCE(SUM(CASE WHEN v.voucher_type = 'SALES' THEN v.total_amount WHEN v.voucher_type = 'CREDIT_NOTE' THEN -v.total_amount WHEN v.voucher_type = 'DEBIT_NOTE' AND dn.dir = 'OUTWARD' THEN v.total_amount ELSE 0 END), 0)::float8 AS sales,
        COALESCE(SUM(CASE WHEN v.voucher_type = 'PURCHASE' THEN v.total_amount WHEN v.voucher_type = 'DEBIT_NOTE' AND dn.dir = 'INWARD' THEN -v.total_amount ELSE 0 END), 0)::float8 AS purchases,
        COALESCE(SUM(CASE WHEN v.voucher_type = 'EXPENSE' THEN v.total_amount ELSE 0 END), 0)::float8 AS expenses,
        COALESCE(SUM(CASE WHEN v.voucher_type = 'RECEIPT' THEN v.total_amount WHEN v.voucher_type = 'PAYMENT' THEN -v.total_amount ELSE 0 END), 0)::float8 AS cash_delta
      FROM vouchers v
      LEFT JOIN dn_dir dn ON dn.id = v.id
      WHERE v.tenant_id = ${tenantId}::uuid
        AND v.status = 'POSTED'
        AND v.posting_date ~ '^[0-9]{4}-[0-9]{2}'
        ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
      GROUP BY SUBSTRING(v.posting_date, 1, 7)
      ORDER BY ym DESC
      LIMIT 12
    `),
    db.execute(sql`
      WITH dn_dir AS (
        SELECT v.id,
          CASE
            WHEN COALESCE(SUM(CASE WHEN coa.account_group = 'REVENUE' THEN jl.credit ELSE 0 END), 0) > 0 THEN 'OUTWARD'
            WHEN COALESCE(SUM(CASE WHEN coa.account_group = 'EXPENSE' THEN jl.credit ELSE 0 END), 0) > 0 THEN 'INWARD'
            ELSE 'OTHER'
          END AS dir
        FROM vouchers v
        INNER JOIN journal_lines jl ON jl.voucher_id = v.id
        INNER JOIN chart_of_accounts coa ON coa.id = jl.account_id
        WHERE v.tenant_id = ${tenantId}::uuid
          AND v.status = 'POSTED'
          AND v.voucher_type = 'DEBIT_NOTE'
          ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
        GROUP BY v.id
      )
      SELECT
        COALESCE(NULLIF(TRIM(v.party_name), ''), 'Walk-In / Cash Customer') AS party_name,
        MAX(COALESCE(v.party_gstin, '')) AS party_gstin,
        COUNT(*)::int AS cnt,
        COALESCE(SUM(CASE WHEN v.voucher_type = 'CREDIT_NOTE' THEN -v.total_amount ELSE v.total_amount END), 0)::float8 AS total_amt
      FROM vouchers v
      LEFT JOIN dn_dir dn ON dn.id = v.id
      WHERE v.tenant_id = ${tenantId}::uuid
        AND v.status = 'POSTED'
        AND (v.voucher_type IN ('SALES', 'CREDIT_NOTE') OR (v.voucher_type = 'DEBIT_NOTE' AND dn.dir = 'OUTWARD'))
        ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
      GROUP BY COALESCE(NULLIF(TRIM(v.party_name), ''), 'Walk-In / Cash Customer')
      ORDER BY total_amt DESC
      LIMIT 12
    `),
    db.execute(sql`
      WITH dn_dir AS (
        SELECT v.id,
          CASE
            WHEN COALESCE(SUM(CASE WHEN coa.account_group = 'REVENUE' THEN jl.credit ELSE 0 END), 0) > 0 THEN 'OUTWARD'
            WHEN COALESCE(SUM(CASE WHEN coa.account_group = 'EXPENSE' THEN jl.credit ELSE 0 END), 0) > 0 THEN 'INWARD'
            ELSE 'OTHER'
          END AS dir
        FROM vouchers v
        INNER JOIN journal_lines jl ON jl.voucher_id = v.id
        INNER JOIN chart_of_accounts coa ON coa.id = jl.account_id
        WHERE v.tenant_id = ${tenantId}::uuid
          AND v.status = 'POSTED'
          AND v.voucher_type = 'DEBIT_NOTE'
          ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
        GROUP BY v.id
      )
      SELECT
        COALESCE(NULLIF(TRIM(v.party_name), ''), 'General Supplier') AS party_name,
        MAX(COALESCE(v.party_gstin, '')) AS party_gstin,
        COUNT(*)::int AS cnt,
        COALESCE(SUM(CASE WHEN v.voucher_type = 'DEBIT_NOTE' THEN -v.total_amount ELSE v.total_amount END), 0)::float8 AS total_amt
      FROM vouchers v
      LEFT JOIN dn_dir dn ON dn.id = v.id
      WHERE v.tenant_id = ${tenantId}::uuid
        AND v.status = 'POSTED'
        AND (v.voucher_type IN ('PURCHASE', 'EXPENSE') OR (v.voucher_type = 'DEBIT_NOTE' AND dn.dir = 'INWARD'))
        ${scopedEntityId ? sql`AND v.entity_id = ${scopedEntityId}::uuid` : sql``}
      GROUP BY COALESCE(NULLIF(TRIM(v.party_name), ''), 'General Supplier')
      ORDER BY total_amt DESC
      LIMIT 12
    `),
    db.execute(sql`
      SELECT
        COUNT(*)::int AS total_skus,
        COALESCE(SUM(CASE WHEN qty_on_hand > 0 AND avg_cost > 0 THEN qty_on_hand * avg_cost ELSE 0 END), 0)::float8 AS stock_val,
        COUNT(*) FILTER (WHERE qty_on_hand <= reorder_level)::int AS low_stock_cnt
      FROM inventory_items
      WHERE tenant_id = ${tenantId}::uuid
        ${scopedEntityId ? sql`AND entity_id = ${scopedEntityId}::uuid` : sql``}
    `),
    db.execute(sql`
      SELECT name, COALESCE(hsn_code, '') AS hsn_code, qty_on_hand::float8 AS qty, unit, avg_cost::float8 AS avg_cost, (CASE WHEN qty_on_hand > 0 AND avg_cost > 0 THEN qty_on_hand * avg_cost ELSE 0 END)::float8 AS val, reorder_level::float8 AS reorder_level
      FROM inventory_items
      WHERE tenant_id = ${tenantId}::uuid
        ${scopedEntityId ? sql`AND entity_id = ${scopedEntityId}::uuid` : sql``}
      ORDER BY (CASE WHEN qty_on_hand > 0 AND avg_cost > 0 THEN qty_on_hand * avg_cost ELSE 0 END) DESC
      LIMIT 15
    `),
    db.execute(sql`
      SELECT name, COALESCE(hsn_code, '') AS hsn_code, qty_on_hand::float8 AS qty, unit, avg_cost::float8 AS avg_cost, (CASE WHEN qty_on_hand > 0 AND avg_cost > 0 THEN qty_on_hand * avg_cost ELSE 0 END)::float8 AS val, reorder_level::float8 AS reorder_level
      FROM inventory_items
      WHERE tenant_id = ${tenantId}::uuid
        AND qty_on_hand <= reorder_level
        ${scopedEntityId ? sql`AND entity_id = ${scopedEntityId}::uuid` : sql``}
      ORDER BY (qty_on_hand - reorder_level) ASC
      LIMIT 15
    `),
    db.execute(sql`
      SELECT
        (SELECT COUNT(*)::int FROM employees WHERE tenant_id = ${tenantId}::uuid ${scopedEntityId ? sql`AND entity_id = ${scopedEntityId}::uuid` : sql``}) AS emp_cnt,
        (SELECT COUNT(*)::int FROM payroll_runs WHERE tenant_id = ${tenantId}::uuid ${scopedEntityId ? sql`AND entity_id = ${scopedEntityId}::uuid` : sql``}) AS runs_cnt,
        (SELECT COALESCE(SUM(gross_salary), 0)::float8 FROM payroll_runs WHERE tenant_id = ${tenantId}::uuid ${scopedEntityId ? sql`AND entity_id = ${scopedEntityId}::uuid` : sql``}) AS gross_sum
    `).catch(() => ({ rows: [{ emp_cnt: 0, runs_cnt: 0, gross_sum: 0 }] })),
    db
      .select({ model_key: mlModelRegistry.model_key, parameters_json: mlModelRegistry.parameters_json })
      .from(mlModelRegistry)
      .where(
        scopedEntityId
          ? eq(mlModelRegistry.model_key, `gst_portal_hub:${tenantId}:${scopedEntityId}`)
          : like(mlModelRegistry.model_key, `gst_portal_hub:${tenantId}:%`)
      ),
    db
      .execute(
        scopedEntityId
          ? sql`SELECT payload FROM erp_json_store WHERE store_key = ${`resource_hub:${tenantId}:${scopedEntityId}`}`
          : sql`SELECT payload FROM erp_json_store WHERE store_key LIKE ${`resource_hub:${tenantId}:%`}`
      )
      .catch(() => ({ rows: [] })),
  ]);

  let revenue = 0;
  let totalExpenses = 0;
  let totalAssets = 0;
  let totalLiabEq = 0;
  let cashAndBankBalance = 0;
  let receivablesDr = 0;
  let payablesCr = 0;

  for (const r of (glAggRes.rows ?? []) as Array<Record<string, unknown>>) {
    const grp = String(r.account_group || "");
    const sub = String(r.sub_group || "").toLowerCase();
    const gl = String(r.gl_code || "");
    const isBank = Boolean(r.is_bank);
    const dr = Number(r.dr_sum || 0);
    const cr = Number(r.cr_sum || 0);
    const net = Number(r.open_signed || 0) + dr - cr;

    if (grp === "REVENUE") revenue += cr - dr;
    else if (grp === "EXPENSE") totalExpenses += dr - cr;
    else if (grp === "ASSET") totalAssets += net;
    else if (grp === "LIABILITY" || grp === "EQUITY") totalLiabEq += -net;

    if (isBank || gl.startsWith("1001") || gl.startsWith("1002") || /\b(cash|bank)\b/.test(sub)) {
      cashAndBankBalance += net;
    }
    const isTaxOrDutySub = /\b(gst|cgst|sgst|igst|utgst|cess|tds|tcs|tax|duty)\b/.test(sub);
    if (
      sub.includes("debtor") ||
      (!isTaxOrDutySub && (sub.includes("trade receivable") || sub.includes("accounts receivable"))) ||
      gl.startsWith("1101") ||
      gl.startsWith("1102")
    ) {
      if (net > 0) receivablesDr += net;
      else payablesCr += Math.abs(net);
    } else if (
      sub.includes("creditor") ||
      (!isTaxOrDutySub && (sub.includes("trade payable") || sub.includes("accounts payable"))) ||
      gl.startsWith("2001") ||
      gl.startsWith("2002")
    ) {
      if (net < 0) payablesCr += Math.abs(net);
      else receivablesDr += net;
    }
  }

  const netProfit = round2(revenue - totalExpenses);
  const netMarginPct = revenue > 0 ? round2((netProfit / revenue) * 100) : 0;

  let openNoticesCount = 0;
  let openNoticeDemandInr = 0;
  let pendingRefundsCount = 0;
  let pendingRefundInr = 0;
  let challansCount = 0;
  for (const row of gstHubRows) {
    const store = safeParseJson<Partial<GstPortalHubStore>>(row.parameters_json, {});
    for (const n of store.notices ?? []) {
      if (n.status !== "CLOSED" && n.status !== "PAID_DRC03") {
        openNoticesCount += 1;
        openNoticeDemandInr += Number(n.taxDemand || 0) + Number(n.interestDemand || 0) + Number(n.penaltyDemand || 0);
      }
    }
    for (const rf of store.refunds ?? []) {
      if (rf.status !== "RFD-06_SANCTIONED" && rf.status !== "RFD-05_CREDITED" && rf.status !== "REJECTED") {
        pendingRefundsCount += 1;
        pendingRefundInr += Number(rf.totalClaimed || 0);
      }
    }
    challansCount += (store.challans ?? []).length;
  }

  let resourcesCount = 0;
  let resourcesInUseCount = 0;
  let resourcesOverdueMaintCount = 0;
  let resourceAllocatedBudgetInr = 0;
  for (const r of (resHubRes.rows ?? []) as Array<{ payload?: Partial<ResourceHubStore> }>) {
    const p = r.payload;
    if (!p) continue;
    const sum = computeResourceSummary({
      resources: Array.isArray(p.resources) ? p.resources : [],
      allocations: Array.isArray(p.allocations) ? p.allocations : [],
    });
    resourcesCount += sum.totalResources;
    resourcesInUseCount += sum.inUseCount;
    resourcesOverdueMaintCount += sum.overdueMaintenanceCount;
    resourceAllocatedBudgetInr += sum.totalAllocatedBudget;
  }

  const kpiRow = (kpiRes.rows?.[0] ?? {}) as Record<string, unknown>;
  const stockRow = (stockAggRes.rows?.[0] ?? {}) as Record<string, unknown>;
  const hrRow = (hrRes.rows?.[0] ?? {}) as Record<string, unknown>;

  const mapSku = (r: Record<string, unknown>): ChatbotTopSku => ({
    name: String(r.name || ""),
    hsnCode: String(r.hsn_code || ""),
    qtyOnHand: round2(r.qty),
    unit: String(r.unit || "PCS"),
    avgCost: round2(r.avg_cost),
    stockValue: round2(r.val),
    reorderLevel: round2(r.reorder_level),
  });

  const kpis: BusinessChatbotKnowledgeState["kpis"] = {
    entitiesCount: entityRows.length,
    totalVouchers: Number(kpiRow.total_vouchers || 0),
    postedVouchers: Number(kpiRow.posted_vouchers || 0),
    revenue: round2(revenue),
    directPurchases: round2(kpiRow.direct_purchases),
    otherExpenses: round2(kpiRow.other_expenses),
    totalExpenses: round2(totalExpenses),
    netProfit,
    netMarginPct,
    cashAndBankBalance: round2(cashAndBankBalance),
    receivablesDr: round2(receivablesDr),
    payablesCr: round2(payablesCr),
    totalAssets: round2(totalAssets),
    totalLiabilitiesAndEquity: round2(totalLiabEq + netProfit),
    totalSkus: Number(stockRow.total_skus || 0),
    stockValuation: round2(stockRow.stock_val),
    lowStockCount: Number(stockRow.low_stock_cnt || 0),
    employeesCount: Number(hrRow.emp_cnt || 0),
    payrollRunsCount: Number(hrRow.runs_cnt || 0),
    monthlyPayrollGross: round2(hrRow.gross_sum),
    openNoticesCount,
    openNoticeDemandInr: round2(openNoticeDemandInr),
    pendingRefundsCount,
    pendingRefundInr: round2(pendingRefundInr),
    challansCount,
    resourcesCount,
    resourcesInUseCount,
    resourcesOverdueMaintCount,
    resourceAllocatedBudgetInr: round2(resourceAllocatedBudgetInr),
  };

  const entProfiles: ChatbotEntityProfile[] = entityRows.map((e) => ({
    id: e.id,
    companyCode: e.company_code,
    name: e.name,
    entityRole: e.entity_role || "STANDALONE",
    isGstRegistered: Boolean(e.is_gst_registered),
    gstin: e.gstin || "",
    stateCode: e.state_code || "",
    address: e.address || "",
    pincode: e.pincode || "",
  }));

  const monthlyTrend: ChatbotMonthlyPoint[] = ((monthlyRes.rows ?? []) as Array<Record<string, unknown>>)
    .map((m) => ({
      month: String(m.ym || ""),
      sales: round2(m.sales),
      purchases: round2(m.purchases),
      expenses: round2(m.expenses),
      netCashDelta: round2(m.cash_delta),
      voucherCount: Number(m.cnt || 0),
    }))
    .reverse();

  const topCustomers: ChatbotTopParty[] = ((topCustRes.rows ?? []) as Array<Record<string, unknown>>).map((c) => ({
    name: String(c.party_name || ""),
    gstin: String(c.party_gstin || ""),
    voucherCount: Number(c.cnt || 0),
    totalAmount: round2(c.total_amt),
  }));
  const topVendors: ChatbotTopParty[] = ((topVendRes.rows ?? []) as Array<Record<string, unknown>>).map((c) => ({
    name: String(c.party_name || ""),
    gstin: String(c.party_gstin || ""),
    voucherCount: Number(c.cnt || 0),
    totalAmount: round2(c.total_amt),
  }));
  const topSkus = ((topSkuRes.rows ?? []) as Array<Record<string, unknown>>).map(mapSku);
  const lowStockItems = ((lowSkuRes.rows ?? []) as Array<Record<string, unknown>>).map(mapSku);

  const vocabSet = new Set<string>();
  entProfiles.forEach((e) => {
    vocabSet.add(e.companyCode.toLowerCase());
    tokenizeBusinessText(e.name).forEach((t) => vocabSet.add(t));
  });
  topCustomers.forEach((c) => tokenizeBusinessText(c.name).forEach((t) => vocabSet.add(t)));
  topVendors.forEach((v) => tokenizeBusinessText(v.name).forEach((t) => vocabSet.add(t)));
  topSkus.forEach((s) => {
    if (s.hsnCode) vocabSet.add(s.hsnCode);
    tokenizeBusinessText(s.name).forEach((t) => vocabSet.add(t));
  });
  const vocabularyAliases = Array.from(vocabSet).slice(0, 250);

  const qaCorrections = prevState?.qaCorrections ?? [];
  const dataFingerprint = crypto
    .createHash("sha256")
    .update(JSON.stringify({ kpis, entCount: entProfiles.length, monthlyTrend, topCustomers: topCustomers.slice(0, 5), topVendors: topVendors.slice(0, 5), qaCount: qaCorrections.length }))
    .digest("hex")
    .slice(0, 16);

  if (!force && prevState && prevState.dataFingerprint === dataFingerprint) {
    return { state: prevState, skippedNoChange: true };
  }

  // Coverage-grounded accuracy proxy capped conservatively <= 0.9750
  const coverageSignals = [
    kpis.entitiesCount > 0,
    kpis.postedVouchers > 0,
    kpis.revenue > 0 || kpis.totalExpenses > 0,
    kpis.totalSkus > 0,
    topCustomers.length > 0,
    topVendors.length > 0,
    monthlyTrend.length >= 2,
    qaCorrections.length > 0,
  ].filter(Boolean).length;
  const accuracyScore = Math.min(0.975, 0.84 + coverageSignals * 0.016 + Math.min(0.015, qaCorrections.length * 0.002)).toFixed(4);
  const samplesIndexed = kpis.postedVouchers + kpis.totalSkus + topCustomers.length + topVendors.length + qaCorrections.length;

  const state: BusinessChatbotKnowledgeState = {
    tenantId,
    entityId: scopedEntityId,
    tenantName: tenantRows[0]?.name || "Workspace",
    dataFingerprint,
    trainedAt: new Date().toISOString(),
    version: (prevState?.version ?? 0) + 1,
    accuracyScore,
    samplesIndexed,
    kpis,
    entities: entProfiles,
    monthlyTrend,
    topCustomers,
    topVendors,
    topSkus,
    lowStockItems,
    vocabularyAliases,
    qaCorrections,
  };

  await upsertMlRegistryLocked({
    modelKey,
    parametersJson: JSON.stringify(state),
    accuracyScore,
    samplesTrained: samplesIndexed,
    tuningWindow: scopedEntityId ? "TENANT_BRANCH_CHATBOT_RAG_INDEX" : "TENANT_BUSINESS_CHATBOT_RAG_INDEX",
  });

  return { state, skippedNoChange: false };
}

export async function recordChatbotFeedback(params: {
  tenantId: string;
  entityId?: string | null;
  question: string;
  preferredAnswer: string;
  feedbackType: "HELPFUL" | "CORRECTION";
  createdBy: string;
}): Promise<BusinessChatbotKnowledgeState> {
  const scopedEntityId = params.entityId && params.entityId !== "ALL" ? params.entityId : null;
  let state = await loadBusinessChatbotState(params.tenantId, scopedEntityId);
  if (!state) {
    state = (await trainBusinessChatbotModel({ tenantId: params.tenantId, entityId: scopedEntityId, force: true })).state;
  }

  const qClean = params.question.trim().slice(0, 400);
  const aClean = params.preferredAnswer.trim().slice(0, 1500);
  const tokens = tokenizeBusinessText(qClean);
  if (tokens.length === 0 || !aClean) {
    return state;
  }

  const sig = tokens.slice(0, 8).join(" ");
  const existingIdx = state.qaCorrections.findIndex(
    (item) => item.tokens.slice(0, 8).join(" ") === sig
  );

  const nowIso = new Date().toISOString();
  if (existingIdx >= 0) {
    const prev = state.qaCorrections[existingIdx];
    state.qaCorrections[existingIdx] = {
      ...prev,
      question: qClean,
      preferredAnswer: params.feedbackType === "CORRECTION" ? aClean : prev.preferredAnswer,
      feedbackType: params.feedbackType === "CORRECTION" ? "CORRECTION" : prev.feedbackType,
      helpfulCount: prev.helpfulCount + (params.feedbackType === "HELPFUL" ? 1 : 0),
      createdBy: params.createdBy,
      updatedAt: nowIso,
    };
  } else {
    state.qaCorrections.unshift({
      id: `qa_${crypto.randomUUID().slice(0, 8)}`,
      question: qClean,
      tokens,
      preferredAnswer: aClean,
      helpfulCount: params.feedbackType === "HELPFUL" ? 1 : 0,
      feedbackType: params.feedbackType,
      createdBy: params.createdBy,
      updatedAt: nowIso,
    });
  }
  state.qaCorrections = state.qaCorrections.slice(0, 100);
  state.samplesIndexed =
    state.kpis.postedVouchers +
    state.kpis.totalSkus +
    state.topCustomers.length +
    state.topVendors.length +
    state.qaCorrections.length;
  state.trainedAt = nowIso;
  state.version += 1;

  const modelKey = chatbotModelKey(params.tenantId, scopedEntityId);
  await upsertMlRegistryLocked({
    modelKey,
    parametersJson: JSON.stringify(state),
    accuracyScore: Math.min(0.98, Number(state.accuracyScore) + 0.002).toFixed(4),
    samplesTrained: state.samplesIndexed,
    tuningWindow: "CHATBOT_USER_FEEDBACK_LOOP",
  });

  return state;
}

export function matchLearnedQaCorrection(
  state: BusinessChatbotKnowledgeState | null,
  prompt: string
): ChatbotQaCorrection | null {
  if (!state || state.qaCorrections.length === 0) return null;
  const qTokens = tokenizeBusinessText(prompt);
  if (qTokens.length === 0) return null;
  const qSet = new Set(qTokens);

  let best: { item: ChatbotQaCorrection; score: number } | null = null;
  for (const item of state.qaCorrections) {
    if (item.tokens.length === 0) continue;
    let overlap = 0;
    for (const t of item.tokens) {
      if (qSet.has(t)) overlap += 1;
    }
    if (overlap === 0) continue;
    const union = new Set([...item.tokens, ...qTokens]).size;
    const jaccard = overlap / Math.max(1, union);
    const recall = overlap / item.tokens.length;
    const score = jaccard * 0.6 + recall * 0.4;
    if (score >= 0.55 && (!best || score > best.score)) {
      best = { item, score };
    }
  }
  return best?.item ?? null;
}

export function formatTrainedBusinessContextForLlm(state: BusinessChatbotKnowledgeState): string {
  const k = state.kpis;
  const fmt = (n: number) => `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  const lines = [
    `TRAINED BUSINESS PROFILE (${state.tenantName}, v${state.version}, Trained ${state.trainedAt.slice(0, 16)}, ${state.samplesIndexed.toLocaleString("en-IN")} records):`,
    `- Entities (${k.entitiesCount}): ${state.entities.slice(0, 15).map((e) => `${e.companyCode} ${e.name}${e.gstin ? ` [GSTIN:${e.gstin}]` : " [Non-GST]"}`).join(" | ")}`,
    `- Financials (POSTED): Revenue ${fmt(k.revenue)} | Expenses ${fmt(k.totalExpenses)} (Direct Purchases ${fmt(k.directPurchases)}, Other Exp ${fmt(k.otherExpenses)}) | Net Profit ${fmt(k.netProfit)} (Margin ${k.netMarginPct}%)`,
    `- Liquidity & Position: Cash/Bank ${fmt(k.cashAndBankBalance)} | Receivables (Dr) ${fmt(k.receivablesDr)} | Payables (Cr) ${fmt(k.payablesCr)} | Assets ${fmt(k.totalAssets)} | Stock Value ${fmt(k.stockValuation)} (${k.totalSkus} SKUs, ${k.lowStockCount} low stock)`,
    `- HR / Payroll: ${k.employeesCount} employees | ${k.payrollRunsCount} payroll runs | Gross ${fmt(k.monthlyPayrollGross)}`,
    `- GST Portal Hub: ${k.openNoticesCount} open notices (${fmt(k.openNoticeDemandInr)}) | ${k.pendingRefundsCount} pending refunds (${fmt(k.pendingRefundInr)}) | ${k.challansCount} challans`,
    `- Resources Hub: ${k.resourcesCount} active resources (${k.resourcesInUseCount} in use, ${k.resourcesOverdueMaintCount} overdue maintenance, budget ${fmt(k.resourceAllocatedBudgetInr)})`,
  ];
  if (state.topCustomers.length > 0) {
    lines.push(`- Top Customers: ${state.topCustomers.slice(0, 5).map((c) => `${c.name} (${fmt(c.totalAmount)}, ${c.voucherCount} bills)`).join("; ")}`);
  }
  if (state.topVendors.length > 0) {
    lines.push(`- Top Vendors: ${state.topVendors.slice(0, 5).map((v) => `${v.name} (${fmt(v.totalAmount)}, ${v.voucherCount} bills)`).join("; ")}`);
  }
  if (state.monthlyTrend.length > 0) {
    lines.push(`- Recent Months: ${state.monthlyTrend.slice(-6).map((m) => `${m.month}: Sales ${fmt(m.sales)}, Purch ${fmt(m.purchases)}`).join(" | ")}`);
  }
  const corrections = state.qaCorrections.filter((q) => q.feedbackType === "CORRECTION").slice(0, 6);
  if (corrections.length > 0) {
    lines.push(`- Verified User-Taught Business Facts:\n${corrections.map((q) => `  Q: ${q.question}\n  A: ${q.preferredAnswer}`).join("\n")}`);
  }
  return lines.join("\n");
}
