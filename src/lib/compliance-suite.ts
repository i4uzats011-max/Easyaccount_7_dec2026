export type ComplianceServiceKey =
  | "erp"
  | "gst"
  | "itr"
  | "tds"
  | "audit"
  | "roc"
  | "cma"
  | "sft"
  | "xbrl";

export type DashboardMode = "FULL_ERP" | "COMPLIANCE_SUITE";

export interface ComplianceSuiteProfile {
  mode: DashboardMode;
  services: ComplianceServiceKey[];
  updatedAt?: string;
}

export const DEFAULT_COMPLIANCE_PROFILE: ComplianceSuiteProfile = {
  mode: "FULL_ERP",
  services: ["erp", "gst", "itr", "tds", "audit", "roc", "cma", "sft", "xbrl"],
};

export interface ComplianceServiceMeta {
  key: ComplianceServiceKey;
  label: string;
  shortLabel: string;
  description: string;
  badge: string;
}

export const COMPLIANCE_SERVICE_CATALOG: ComplianceServiceMeta[] = [
  { key: "erp", label: "Full ERP (Vouchers, Stock & Billing)", shortLabel: "ERP", description: "Sales/Purchase Entry, Dual-Unit Stock, Bank & Ledgers", badge: "CORE" },
  { key: "gst", label: "GST Returns, Recon & Ledgers", shortLabel: "GST", description: "34 tools, 35 schemas, 2A/2B/IMS, 6 ledgers, HSN & Exceptions", badge: "TAX" },
  { key: "itr", label: "Income Tax Computation & ITR", shortLabel: "ITR", description: "ITR-1..7/U, 51 versioned ITD schemas & Challan 280", badge: "TAX" },
  { key: "tds", label: "TDS / TCS & FVU Utility", shortLabel: "TDS", description: "24Q/26Q/27Q/27EQ, FVU export, 26AS/AIS/TIS & Challan 281", badge: "TAX" },
  { key: "audit", label: "Tax Audit & Balance Sheet (Sch-III)", shortLabel: "Audit", description: "Form 3CA/3CB-3CD, Sch-III Notes & Finalization", badge: "AUDIT" },
  { key: "roc", label: "ROC / MCA Annual Compliance", shortLabel: "ROC", description: "AOC-4, MGT-7/7A, DIR-3 KYC, ADT-1, DPT-3 & MSME-1", badge: "MCA" },
  { key: "cma", label: "CMA Data & Bank Loan Projections", shortLabel: "CMA", description: "5-Year Projected P&L/BS, MPBF Method II & DSCR Ratios", badge: "FINANCE" },
  { key: "sft", label: "SFT (Form 61A) High-Value Scanner", shortLabel: "SFT", description: "Sec 285BA cash receipt ≥ ₹2L scanner & draft JSON", badge: "TAX" },
  { key: "xbrl", label: "XBRL (Sch-III / Ind AS) Taxonomy", shortLabel: "XBRL", description: "Structured XML/JSON filing instance blueprint export", badge: "MCA" },
];

// ==================== ROC / MCA FORMS CATALOG ====================
export interface RocFormMeta {
  code: string;
  title: string;
  section: string;
  frequency: "Annual" | "Half-Yearly" | "Event-Based";
  dueDateRule: string;
  applicability: string;
}

export const ROC_FORMS_CATALOG: RocFormMeta[] = [
  { code: "AOC-4", title: "Financial Statements (Ind AS / AS)", section: "Sec 137", frequency: "Annual", dueDateRule: "30 days from AGM", applicability: "All Companies (AOC-4 XBRL for Ind AS / ≥ ₹5Cr capital / ≥ ₹100Cr turnover)" },
  { code: "MGT-7", title: "Annual Return (Companies)", section: "Sec 92", frequency: "Annual", dueDateRule: "60 days from AGM", applicability: "Non-OPC / Non-Small Companies" },
  { code: "MGT-7A", title: "Abridged Annual Return (OPC / Small)", section: "Sec 92", frequency: "Annual", dueDateRule: "60 days from AGM", applicability: "OPCs & Small Companies" },
  { code: "DIR-3 KYC", title: "Director KYC Annual Verification", section: "Rule 12A", frequency: "Annual", dueDateRule: "30 September each year", applicability: "Every DIN holder (all active directors)" },
  { code: "ADT-1", title: "Appointment of Statutory Auditor", section: "Sec 139(1)", frequency: "Event-Based", dueDateRule: "15 days from AGM", applicability: "On auditor appointment / re-appointment (5-yr term)" },
  { code: "DPT-3", title: "Return of Deposits & Exempted Borrowings", section: "Sec 73 / Rule 16", frequency: "Annual", dueDateRule: "30 June each year", applicability: "All Companies (except Govt) with outstanding loans/advances" },
  { code: "MSME-1", title: "Half-Yearly MSME Overdue > 45 Days", section: "Sec 405", frequency: "Half-Yearly", dueDateRule: "30 Apr & 31 Oct", applicability: "Companies with unpaid dues to Micro/Small suppliers > 45 days" },
  { code: "INC-22A", title: "ACTIVE Company Tagging Verification", section: "Rule 25A", frequency: "Event-Based", dueDateRule: "One-time / Change", applicability: "Registered office geo-tag verification" },
  { code: "CHG-1", title: "Creation / Modification of Charge", section: "Sec 77", frequency: "Event-Based", dueDateRule: "30 days of charge creation", applicability: "Secured bank loans / hypothecation / mortgage" },
  { code: "SH-7", title: "Alteration of Authorized Share Capital", section: "Sec 64", frequency: "Event-Based", dueDateRule: "30 days of resolution", applicability: "Increase / consolidation of share capital" },
  { code: "PAS-3", title: "Return of Allotment of Shares", section: "Sec 39(4)", frequency: "Event-Based", dueDateRule: "15 days of allotment", applicability: "Fresh equity / preference / private placement allotment" },
  { code: "BEN-2", title: "Significant Beneficial Owner Return", section: "Sec 90", frequency: "Event-Based", dueDateRule: "30 days from BEN-1 receipt", applicability: "Entities with ≥ 10% indirect beneficial ownership" },
];

export interface RocFilingRecord {
  id: string;
  formCode: string;
  fy: string;
  dueDate: string;
  srn: string;
  status: "PENDING" | "DRAFT" | "FILED" | "LATE_FEE";
  remarks: string;
  updatedAt: string;
}

// ==================== CMA DATA (BANK LOAN PROJECTION) ====================
export interface CmaInput {
  baseYearLabel: string;
  revenue: number;
  cogs: number;
  opex: number;
  depreciation: number;
  interest: number;
  taxRatePct: number;
  currentAssets: number;
  currentLiabilitiesExclBank: number;
  termDebt: number;
  netWorth: number;
  revenueGrowthPct: number;
  workingCapitalReqPct: number;
}

export interface CmaYearRow {
  yearLabel: string;
  revenue: number;
  ebitda: number;
  depreciation: number;
  interest: number;
  pbt: number;
  tax: number;
  pat: number;
  cashAccrual: number;
  currentAssets: number;
  currentLiabExclBank: number;
  nwc: number;
  mpbfMethod2: number;
  currentRatio: number;
  dscr: number;
  debtEquityRatio: number;
}

function r2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function computeCmaProjection(input: CmaInput): CmaYearRow[] {
  const startYr = parseInt(input.baseYearLabel.slice(0, 4), 10) || 2025;
  const g = Math.max(-50, Math.min(200, Number(input.revenueGrowthPct) || 0)) / 100;
  const taxR = Math.max(0, Math.min(50, Number(input.taxRatePct) || 25)) / 100;
  const rows: CmaYearRow[] = [];

  let rev = Math.max(0, Number(input.revenue) || 0);
  const cogsRatio = rev > 0 ? Math.max(0, Number(input.cogs) || 0) / rev : 0.6;
  const opexRatio = rev > 0 ? Math.max(0, Number(input.opex) || 0) / rev : 0.2;
  let ca = Math.max(0, Number(input.currentAssets) || 0);
  let cl = Math.max(0, Number(input.currentLiabilitiesExclBank) || 0);
  let nw = Math.max(1, Number(input.netWorth) || 1);
  let td = Math.max(0, Number(input.termDebt) || 0);
  let dep = Math.max(0, Number(input.depreciation) || 0);
  let intr = Math.max(0, Number(input.interest) || 0);

  for (let i = 0; i < 5; i++) {
    if (i > 0) {
      rev *= 1 + g;
      ca *= 1 + g;
      cl *= 1 + g * 0.85;
      dep *= 0.92;
      td = Math.max(0, td * 0.85);
      intr = Math.max(0, intr * 0.9);
    }
    const cogs = rev * cogsRatio;
    const opex = rev * opexRatio;
    const ebitda = rev - cogs - opex;
    const pbt = ebitda - dep - intr;
    const tax = pbt > 0 ? pbt * taxR : 0;
    const pat = pbt - tax;
    const cashAccrual = pat + dep;
    nw += Math.max(0, pat * 0.8);
    // MPBF Method II (Tandon Committee): 75% of Current Assets minus Other Current Liabilities
    const mpbfMethod2 = Math.max(0, 0.75 * ca - cl);
    const nwc = ca - cl;
    const totalCl = cl + mpbfMethod2;
    const currentRatio = totalCl > 0 ? ca / totalCl : 0;
    const debtService = intr + (td > 0 ? td * 0.15 : 0);
    const dscr = debtService > 0 ? (pat + dep + intr) / debtService : 9.99;
    const debtEquityRatio = nw > 0 ? (td + mpbfMethod2) / nw : 0;

    rows.push({
      yearLabel: `FY ${startYr + i}-${String((startYr + i + 1) % 100).padStart(2, "0")}`,
      revenue: r2(rev),
      ebitda: r2(ebitda),
      depreciation: r2(dep),
      interest: r2(intr),
      pbt: r2(pbt),
      tax: r2(tax),
      pat: r2(pat),
      cashAccrual: r2(cashAccrual),
      currentAssets: r2(ca),
      currentLiabExclBank: r2(cl),
      nwc: r2(nwc),
      mpbfMethod2: r2(mpbfMethod2),
      currentRatio: r2(currentRatio),
      dscr: r2(Math.min(99, dscr)),
      debtEquityRatio: r2(debtEquityRatio),
    });
  }
  return rows;
}

// ==================== SFT (FORM 61A) SCANNER ====================
export interface SftCandidateRow {
  voucherId: string;
  voucherNo: string;
  voucherType: string;
  postingDate: string;
  partyName: string;
  amount: number;
  sftCode: string;
  rule: string;
}

export function scanVouchersForSft61A(
  vouchers: Array<{
    id: string;
    voucher_number: string;
    voucher_type: string;
    posting_date: string;
    party_name?: string | null;
    total_amount?: string | number | null;
    narration?: string | null;
    status?: string | null;
  }>
): { rows: SftCandidateRow[]; totalExposure: number } {
  const rows: SftCandidateRow[] = [];
  const partyCashTotals = new Map<string, number>();

  for (const v of vouchers) {
    if (v.status && v.status !== "POSTED") continue;
    const amt = Math.abs(Number(v.total_amount || 0));
    const narr = String(v.narration || "").toLowerCase();
    const isCash = /\bcash\b|\bcontra\b/.test(narr) || v.voucher_type === "RECEIPT" || v.voucher_type === "PAYMENT";
    if (isCash && amt >= 200000) {
      rows.push({
        voucherId: v.id,
        voucherNo: v.voucher_number,
        voucherType: v.voucher_type,
        postingDate: v.posting_date,
        partyName: v.party_name || "Cash / Counterparty",
        amount: r2(amt),
        sftCode: "SFT-013",
        rule: "Sec 285BA / Rule 114E: Cash receipt/transaction ≥ ₹2,00,000",
      });
    }
    const pKey = (v.party_name || "").trim().toLowerCase();
    if (pKey && /\bcash\b/.test(narr)) {
      partyCashTotals.set(pKey, (partyCashTotals.get(pKey) || 0) + amt);
    }
  }

  for (const [pKey, total] of partyCashTotals.entries()) {
    if (total >= 1000000) {
      rows.push({
        voucherId: `agg_${pKey}`,
        voucherNo: "AGGREGATE",
        voucherType: "SFT_AGG",
        postingDate: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
        partyName: pKey.toUpperCase(),
        amount: r2(total),
        sftCode: "SFT-003/004",
        rule: "Aggregate cash movement ≥ ₹10,00,000 in FY — verify Form 61A applicability",
      });
    }
  }

  const totalExposure = r2(rows.reduce((s, r) => s + r.amount, 0));
  return { rows: rows.slice(0, 200), totalExposure };
}

// ==================== XBRL SCH-III / IND AS BLUEPRINT EXPORTER ====================
export function buildXbrlTaxonomyPayload(params: {
  entityName: string;
  cinOrPan: string;
  fyLabel: string;
  standard: "IND_AS" | "ICAI_AS";
  assetsTotal: number;
  liabilitiesTotal: number;
  equityTotal: number;
  revenueTotal: number;
  netProfit: number;
}): { json: Record<string, unknown>; xml: string } {
  const esc = (s: string) =>
    String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const ns =
    params.standard === "IND_AS"
      ? "http://www.icai.org/xbrl/taxonomy/2023-03-31/ind-as"
      : "http://www.icai.org/xbrl/taxonomy/2023-03-31/in-gaap";
  const balanced = Math.abs(params.assetsTotal - (params.liabilitiesTotal + params.equityTotal)) < 1;

  const json = {
    taxonomy: params.standard === "IND_AS" ? "MCA Ind AS (Sch-III Div II)" : "MCA I-GAAP (Sch-III Div I)",
    namespace: ns,
    source: "PORTAL_BLUEPRINT_EXPORT",
    entityName: params.entityName,
    identifier: params.cinOrPan || "PENDING_CIN",
    financialYear: params.fyLabel,
    balanced,
    facts: {
      TotalAssets: r2(params.assetsTotal),
      TotalLiabilities: r2(params.liabilitiesTotal),
      TotalEquity: r2(params.equityTotal),
      RevenueFromOperations: r2(params.revenueTotal),
      ProfitOrLossForPeriod: r2(params.netProfit),
    },
    generatedAt: new Date().toISOString(),
  };

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<xbrli:xbrl xmlns:xbrli="http://www.xbrl.org/2003/instance" xmlns:in-ca="${ns}">
  <xbrli:context id="CurrentFY">
    <xbrli:entity>
      <xbrli:identifier scheme="http://www.mca.gov.in/CIN">${esc(params.cinOrPan || "PENDING_CIN")}</xbrli:identifier>
    </xbrli:entity>
    <xbrli:period>
      <xbrli:instant>${esc(params.fyLabel)}</xbrli:instant>
    </xbrli:period>
  </xbrli:context>
  <xbrli:unit id="INR"><xbrli:measure>iso4217:INR</xbrli:measure></xbrli:unit>
  <!-- Entity: ${esc(params.entityName)} | Standard: ${esc(params.standard)} | Blueprint export -->
  <in-ca:Assets contextRef="CurrentFY" unitRef="INR" decimals="2">${r2(params.assetsTotal)}</in-ca:Assets>
  <in-ca:Liabilities contextRef="CurrentFY" unitRef="INR" decimals="2">${r2(params.liabilitiesTotal)}</in-ca:Liabilities>
  <in-ca:Equity contextRef="CurrentFY" unitRef="INR" decimals="2">${r2(params.equityTotal)}</in-ca:Equity>
  <in-ca:RevenueFromOperations contextRef="CurrentFY" unitRef="INR" decimals="2">${r2(params.revenueTotal)}</in-ca:RevenueFromOperations>
  <in-ca:ProfitLossForPeriod contextRef="CurrentFY" unitRef="INR" decimals="2">${r2(params.netProfit)}</in-ca:ProfitLossForPeriod>
</xbrli:xbrl>`;

  return { json, xml };
}

// ==================== INTER-MODULE TRANSFER PIPELINE DEFINITIONS ====================
export interface DataTransferReceipt {
  id: string;
  sourceModule: ComplianceServiceKey | "ERP_BOOKS";
  targetModule: ComplianceServiceKey;
  recordCount: number;
  checksumSha256: string;
  initiatedBy: string;
  transferredAt: string;
  summary: string;
}
