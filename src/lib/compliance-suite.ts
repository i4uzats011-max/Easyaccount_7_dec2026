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
  cogs: number;
  opex: number;
  ebitda: number;
  depreciation: number;
  interest: number;
  pbt: number;
  tax: number;
  pat: number;
  cashAccrual: number;
  currentAssets: number;
  currentLiabExclBank: number;
  termDebt: number;
  netWorth: number;
  nwc: number;
  workingCapitalGap: number;
  mpbfMethod1: number;
  mpbfMethod2: number;
  currentRatio: number;
  dscr: number;
  debtEquityRatio: number;
  fundFlowSources: number;
  fundFlowUses: number;
  netFundSurplus: number;
  ebitdaMarginPct: number;
  netMarginPct: number;
  breakevenRevenue: number;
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
  let prevNwc = ca - cl;

  for (let i = 0; i < 5; i++) {
    const prevTd = td;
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
    // Tandon Committee Working Capital Gap & MPBF Methods
    const workingCapitalGap = Math.max(0, ca - cl);
    // Method I: Bank finances up to 75% of Working Capital Gap (25% borrower margin on WCG)
    const mpbfMethod1 = Math.max(0, 0.75 * workingCapitalGap);
    // Method II: Bank finances up to 75% of Total Current Assets minus Other Current Liabilities
    const mpbfMethod2 = Math.max(0, 0.75 * ca - cl);
    const nwc = ca - cl;
    const totalCl = cl + mpbfMethod2;
    const currentRatio = totalCl > 0 ? ca / totalCl : 0;
    const debtRepayment = prevTd > 0 && i > 0 ? Math.max(0, prevTd - td) : td * 0.15;
    const debtService = intr + debtRepayment;
    const dscr = debtService > 0 ? (pat + dep + intr) / debtService : 9.99;
    const debtEquityRatio = nw > 0 ? (td + mpbfMethod2) / nw : 0;

    // Fund Flow Statement (Form V)
    const deltaNwc = i === 0 ? 0 : Math.max(0, nwc - prevNwc);
    const fundFlowSources = Math.max(0, cashAccrual) + Math.max(0, td - prevTd);
    const fundFlowUses = deltaNwc + debtRepayment;
    const netFundSurplus = fundFlowSources - fundFlowUses;
    prevNwc = nwc;

    // Break-Even Point (Fixed = OpEx + Dep + Interest; Contribution Margin = (Rev - COGS)/Rev)
    const cmRatio = rev > 0 ? (rev - cogs) / rev : 0;
    const fixedCosts = opex + dep + intr;
    const breakevenRevenue = cmRatio > 0.01 ? fixedCosts / cmRatio : 0;

    rows.push({
      yearLabel: `FY ${startYr + i}-${String((startYr + i + 1) % 100).padStart(2, "0")}`,
      revenue: r2(rev),
      cogs: r2(cogs),
      opex: r2(opex),
      ebitda: r2(ebitda),
      depreciation: r2(dep),
      interest: r2(intr),
      pbt: r2(pbt),
      tax: r2(tax),
      pat: r2(pat),
      cashAccrual: r2(cashAccrual),
      currentAssets: r2(ca),
      currentLiabExclBank: r2(cl),
      termDebt: r2(td),
      netWorth: r2(nw),
      nwc: r2(nwc),
      workingCapitalGap: r2(workingCapitalGap),
      mpbfMethod1: r2(mpbfMethod1),
      mpbfMethod2: r2(mpbfMethod2),
      currentRatio: r2(currentRatio),
      dscr: r2(Math.min(99, dscr)),
      debtEquityRatio: r2(debtEquityRatio),
      fundFlowSources: r2(fundFlowSources),
      fundFlowUses: r2(fundFlowUses),
      netFundSurplus: r2(netFundSurplus),
      ebitdaMarginPct: rev > 0 ? r2((ebitda / rev) * 100) : 0,
      netMarginPct: rev > 0 ? r2((pat / rev) * 100) : 0,
      breakevenRevenue: r2(breakevenRevenue),
    });
  }
  return rows;
}

export function buildCmaForm1To5WorkbookXml(params: {
  entityName: string;
  panOrGstin?: string;
  input: CmaInput;
  rows: CmaYearRow[];
}): string {
  const esc = (v: string | number) => {
    const s = String(v ?? "");
    const safe = /^[=+\-@\t\r]/.test(s) && typeof v === "string" ? `'${s}` : s;
    return safe
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  };
  const cell = (v: string | number, style = "Data") => {
    if (typeof v === "number" && Number.isFinite(v)) {
      return `<Cell ss:StyleID="${style}"><Data ss:Type="Number">${r2(v)}</Data></Cell>`;
    }
    return `<Cell ss:StyleID="${style}"><Data ss:Type="String">${esc(v)}</Data></Cell>`;
  };
  const row = (cells: string[]) => `<Row>${cells.join("")}</Row>`;
  const sheet = (name: string, tableRows: string[]) =>
    `<Worksheet ss:Name="${esc(name.slice(0, 31))}"><Table>${tableRows.join("")}</Table></Worksheet>`;

  const yrs = params.rows.map((r) => cell(r.yearLabel, "Header"));
  const hdr = (label: string) => row([cell(label, "Header"), ...yrs]);

  const form1 = [
    row([cell(`CMA DATA — BANK LOAN APPRAISAL (${params.entityName})`, "Title")]),
    row([cell("Identifier (PAN/GSTIN)", "Label"), cell(params.panOrGstin || "PENDING")]),
    row([cell("Base Financial Year", "Label"), cell(params.input.baseYearLabel)]),
    row([cell("Projected Revenue Growth (% / yr)", "Label"), cell(params.input.revenueGrowthPct, "Num")]),
    row([cell("Income Tax Rate (%)", "Label"), cell(params.input.taxRatePct, "Num")]),
    row([cell("Base Revenue (INR)", "Label"), cell(params.input.revenue, "Num")]),
    row([cell("Term Debt (INR)", "Label"), cell(params.input.termDebt, "Num")]),
    row([cell("Net Worth (INR)", "Label"), cell(params.input.netWorth, "Num")]),
    row([cell("MPBF Method I — Year 1 Bank Limit (INR)", "Label"), cell(params.rows[0]?.mpbfMethod1 ?? 0, "NumBold")]),
    row([cell("MPBF Method II — Year 1 Bank Limit (INR)", "Label"), cell(params.rows[0]?.mpbfMethod2 ?? 0, "NumBold")]),
  ];

  const metricRow = (label: string, fn: (r: CmaYearRow) => number, style = "Num") =>
    row([cell(label, style === "NumBold" ? "LabelBold" : "Label"), ...params.rows.map((r) => cell(fn(r), style))]);

  const form2 = [
    row([cell("FORM II — OPERATING STATEMENT (PROJECTED P&L)", "Title")]),
    hdr("Particulars (INR)"),
    metricRow("Gross / Net Revenue", (r) => r.revenue, "NumBold"),
    metricRow("Less: Cost of Goods Sold (COGS)", (r) => r.cogs),
    metricRow("Less: Operating Expenses (OpEx)", (r) => r.opex),
    metricRow("EBITDA (Operating Profit)", (r) => r.ebitda, "NumBold"),
    metricRow("Less: Depreciation", (r) => r.depreciation),
    metricRow("Less: Interest & Finance Charges", (r) => r.interest),
    metricRow("Profit Before Tax (PBT)", (r) => r.pbt, "NumBold"),
    metricRow("Less: Provision for Tax", (r) => r.tax),
    metricRow("Profit After Tax (PAT)", (r) => r.pat, "NumBold"),
    metricRow("Cash Accruals (PAT + Depreciation)", (r) => r.cashAccrual, "NumBold"),
  ];

  const form3 = [
    row([cell("FORM III — PROJECTED BALANCE SHEET SUMMARY", "Title")]),
    hdr("Particulars (INR)"),
    metricRow("Total Current Assets (CA)", (r) => r.currentAssets, "NumBold"),
    metricRow("Other Current Liabilities (excl. Bank)", (r) => r.currentLiabExclBank),
    metricRow("Working Capital Borrowing (MPBF II)", (r) => r.mpbfMethod2),
    metricRow("Term Debt / Long-Term Loans", (r) => r.termDebt),
    metricRow("Tangible Net Worth (TNW)", (r) => r.netWorth, "NumBold"),
    metricRow("Net Working Capital (CA - Other CL)", (r) => r.nwc),
  ];

  const form4 = [
    row([cell("FORM IV — WORKING CAPITAL & TANDON MPBF (METHOD I vs II)", "Title")]),
    hdr("Particulars (INR)"),
    metricRow("Total Current Assets (CA)", (r) => r.currentAssets),
    metricRow("Less: Other Current Liabilities", (r) => r.currentLiabExclBank),
    metricRow("Working Capital Gap (WCG)", (r) => r.workingCapitalGap, "NumBold"),
    metricRow("MPBF Method I (75% of WCG)", (r) => r.mpbfMethod1, "NumBold"),
    metricRow("MPBF Method II (75% of CA - Other CL)", (r) => r.mpbfMethod2, "NumBold"),
    metricRow("Recommended Bank Limit (Lower of I & II)", (r) => Math.min(r.mpbfMethod1, r.mpbfMethod2), "NumBold"),
    metricRow("Current Ratio (Norm >= 1.33x)", (r) => r.currentRatio),
  ];

  const form5 = [
    row([cell("FORM V — FUND FLOW STATEMENT", "Title")]),
    hdr("Particulars (INR)"),
    metricRow("Sources (Cash Accrual + Fresh Debt)", (r) => r.fundFlowSources, "NumBold"),
    metricRow("Uses (Delta NWC + Term Repayment)", (r) => r.fundFlowUses),
    metricRow("Net Fund Surplus / (Deficit)", (r) => r.netFundSurplus, "NumBold"),
  ];

  const downRows = computeCmaProjection({ ...params.input, revenue: params.input.revenue * 0.9 });
  const upRows = computeCmaProjection({ ...params.input, revenue: params.input.revenue * 1.1 });
  const ratios = [
    row([cell("KEY BANK RATIOS, BREAK-EVEN & +/-10% REVENUE SENSITIVITY", "Title")]),
    hdr("Ratio / Metric"),
    metricRow("EBITDA Margin (%)", (r) => r.ebitdaMarginPct),
    metricRow("Net Profit Margin (%)", (r) => r.netMarginPct),
    metricRow("Current Ratio (Norm >= 1.33x)", (r) => r.currentRatio),
    metricRow("DSCR (Norm >= 1.50x)", (r) => r.dscr, "NumBold"),
    metricRow("Debt / Equity Ratio", (r) => r.debtEquityRatio),
    metricRow("Break-Even Revenue (INR)", (r) => r.breakevenRevenue, "NumBold"),
    row([cell("SENSITIVITY — YEAR 1 PAT / DSCR STRESS TEST", "Header")]),
    row([cell("Scenario", "Header"), cell("Revenue (INR)", "Header"), cell("PAT (INR)", "Header"), cell("DSCR (x)", "Header"), cell("Current Ratio (x)", "Header")]),
    row([cell("Downside (-10% Rev)", "Label"), cell(downRows[0]?.revenue ?? 0, "Num"), cell(downRows[0]?.pat ?? 0, "Num"), cell(downRows[0]?.dscr ?? 0, "Num"), cell(downRows[0]?.currentRatio ?? 0, "Num")]),
    row([cell("Base Case (0%)", "LabelBold"), cell(params.rows[0]?.revenue ?? 0, "NumBold"), cell(params.rows[0]?.pat ?? 0, "NumBold"), cell(params.rows[0]?.dscr ?? 0, "NumBold"), cell(params.rows[0]?.currentRatio ?? 0, "NumBold")]),
    row([cell("Upside (+10% Rev)", "Label"), cell(upRows[0]?.revenue ?? 0, "Num"), cell(upRows[0]?.pat ?? 0, "Num"), cell(upRows[0]?.dscr ?? 0, "Num"), cell(upRows[0]?.currentRatio ?? 0, "Num")]),
  ];

  return `<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Styles>
  <Style ss:ID="Default"><Font ss:FontName="Calibri" ss:Size="10"/></Style>
  <Style ss:ID="Title"><Font ss:FontName="Calibri" ss:Size="12" ss:Bold="1" ss:Color="#4C3CCE"/></Style>
  <Style ss:ID="Header"><Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1" ss:Color="#FFFFFF"/><Interior ss:Color="#4C3CCE" ss:Pattern="Solid"/></Style>
  <Style ss:ID="Label"><Font ss:FontName="Calibri" ss:Size="10"/></Style>
  <Style ss:ID="LabelBold"><Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1"/></Style>
  <Style ss:ID="Data"><Font ss:FontName="Calibri" ss:Size="10"/></Style>
  <Style ss:ID="Num"><NumberFormat ss:Format="#,##0.00"/></Style>
  <Style ss:ID="NumBold"><Font ss:FontName="Calibri" ss:Size="10" ss:Bold="1"/><NumberFormat ss:Format="#,##0.00"/></Style>
 </Styles>
 ${sheet("Form I - Summary", form1)}
 ${sheet("Form II - Operating PnL", form2)}
 ${sheet("Form III - Balance Sheet", form3)}
 ${sheet("Form IV - MPBF I vs II", form4)}
 ${sheet("Form V - Fund Flow", form5)}
 ${sheet("Ratios & Sensitivity", ratios)}
</Workbook>`;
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

// ==================== COMPANY-PROFILE APPLICABILITY MATRIX ====================
export interface CompanyApplicability {
  constitution: string;
  isCompany: boolean;
  isLlp: boolean;
  isGstRegistered: boolean;
  tdsEnabled: boolean;
  importExportEnabled: boolean;
  editLogMandatory: boolean;
  applicableServices: Record<ComplianceServiceKey, boolean>;
  applicableItrForm: string;
  applicableAuditForm: string;
  summaryNote: string;
}

export function computeCompanyProfileApplicability(params: {
  constitution?: string | null;
  isGstRegistered?: boolean;
  tdsEnabled?: boolean;
  importExportEnabled?: boolean;
}): CompanyApplicability {
  const c = (params.constitution || "PROPRIETORSHIP").trim().toUpperCase();
  const isCompany = c === "PRIVATE_LIMITED" || c === "PUBLIC_LIMITED" || c === "OPC";
  const isLlp = c === "LLP";
  const isFirm = c === "PARTNERSHIP";
  const isGstRegistered = Boolean(params.isGstRegistered);
  const tdsEnabled = Boolean(params.tdsEnabled);
  const importExportEnabled = Boolean(params.importExportEnabled);
  const editLogMandatory = isCompany || isLlp;

  const applicableItrForm = isCompany
    ? "ITR-6"
    : isLlp || isFirm
      ? "ITR-5"
      : c === "TRUST"
        ? "ITR-7"
        : "ITR-3 / ITR-4";
  const applicableAuditForm = isCompany ? "Form 3CA-3CD" : "Form 3CB-3CD (if u/s 44AB)";

  const applicableServices: Record<ComplianceServiceKey, boolean> = {
    erp: true,
    gst: isGstRegistered,
    itr: true,
    tds: tdsEnabled,
    audit: true,
    roc: isCompany || isLlp,
    cma: true,
    sft: true,
    xbrl: isCompany,
  };

  const naList = (Object.entries(applicableServices) as Array<[ComplianceServiceKey, boolean]>)
    .filter(([, on]) => !on)
    .map(([k]) => k.toUpperCase());

  return {
    constitution: c,
    isCompany,
    isLlp,
    isGstRegistered,
    tdsEnabled,
    importExportEnabled,
    editLogMandatory,
    applicableServices,
    applicableItrForm,
    applicableAuditForm,
    summaryNote:
      naList.length > 0
        ? `${c} • ${applicableItrForm} • N/A for profile: ${naList.join(", ")}`
        : `${c} • ${applicableItrForm} • Full compliance applicable`,
  };
}

// ==================== CLIENT TASKS & STATUTORY COMPLIANCE CALENDAR ====================
export interface ClientTaskRecord {
  id: string;
  title: string;
  category: "GST" | "ITR" | "TDS" | "AUDIT" | "ROC" | "SFT" | "CLIENT";
  dueDate: string;
  assignee: string;
  priority: "HIGH" | "MEDIUM" | "LOW";
  status: "OPEN" | "IN_PROGRESS" | "DONE";
  remarks: string;
  updatedAt: string;
}

export function buildStatutoryCalendarTasks(
  fyStartYear: number,
  applicability?: Pick<CompanyApplicability, "isCompany" | "isLlp" | "isGstRegistered" | "tdsEnabled">
): Array<Omit<ClientTaskRecord, "id" | "updatedAt">> {
  const y0 = fyStartYear;
  const y1 = fyStartYear + 1;
  const all: Array<Omit<ClientTaskRecord, "id" | "updatedAt"> & { scope?: "COMPANY" | "COMPANY_OR_LLP" | "GST" | "TDS" | "NON_COMPANY" }> = [
    { title: "MSME-1 Half-Yearly Return (H2)", category: "ROC", dueDate: `${y0}-04-30`, assignee: "CS / CA Team", priority: "MEDIUM", status: "OPEN", remarks: "Overdue dues > 45 days to Micro/Small suppliers", scope: "COMPANY" },
    { title: "SFT Form 61A Filing (Sec 285BA)", category: "SFT", dueDate: `${y0}-05-31`, assignee: "Tax Team", priority: "HIGH", status: "OPEN", remarks: "High-value cash/property/equity transactions" },
    { title: "Q4 TDS/TCS Returns (24Q / 26Q / 27Q / 27EQ)", category: "TDS", dueDate: `${y0}-05-31`, assignee: "TDS Desk", priority: "HIGH", status: "OPEN", remarks: "Generate FVU & download Form 16/16A", scope: "TDS" },
    { title: "LLP Form 11 Annual Return", category: "ROC", dueDate: `${y0}-05-30`, assignee: "CS / CA Team", priority: "HIGH", status: "OPEN", remarks: "Mandatory annual filing for LLPs", scope: "COMPANY_OR_LLP" },
    { title: "DPT-3 Return of Deposits & Loans", category: "ROC", dueDate: `${y0}-06-30`, assignee: "CS / CA Team", priority: "MEDIUM", status: "OPEN", remarks: "Annual MCA filing for exempted loans/advances", scope: "COMPANY" },
    { title: "ITR-1 / ITR-4 (Non-Audit Taxpayers)", category: "ITR", dueDate: `${y0}-07-31`, assignee: "ITR Team", priority: "HIGH", status: "OPEN", remarks: "Verify 26AS / AIS / TIS before filing", scope: "NON_COMPANY" },
    { title: "Form 3CA/3CB-3CD Tax Audit Report", category: "AUDIT", dueDate: `${y0}-09-30`, assignee: "Audit Partner", priority: "HIGH", status: "OPEN", remarks: "Sec 44AB audit + UDIN + Clause 22/44 checks" },
    { title: "DIR-3 KYC Annual Verification", category: "ROC", dueDate: `${y0}-09-30`, assignee: "CS / CA Team", priority: "HIGH", status: "OPEN", remarks: "All active DIN / DPIN holders — avoid ₹5,000 late fee", scope: "COMPANY_OR_LLP" },
    { title: "ITR-3 / 5 / 6 (Audit Cases)", category: "ITR", dueDate: `${y0}-10-31`, assignee: "Tax Partner", priority: "HIGH", status: "OPEN", remarks: "Reconcile Sch-III Balance Sheet vs Part A-BS" },
    { title: "AOC-4 Financial Statements (Companies)", category: "ROC", dueDate: `${y0}-10-30`, assignee: "CS / CA Team", priority: "HIGH", status: "OPEN", remarks: "30 days from AGM (30 Sep AGM baseline)", scope: "COMPANY" },
    { title: "LLP Form 8 Statement of Account & Solvency", category: "ROC", dueDate: `${y0}-10-30`, assignee: "CS / CA Team", priority: "HIGH", status: "OPEN", remarks: "Mandatory annual solvency statement for LLPs", scope: "COMPANY_OR_LLP" },
    { title: "MSME-1 Half-Yearly Return (H1)", category: "ROC", dueDate: `${y0}-10-31`, assignee: "CS / CA Team", priority: "MEDIUM", status: "OPEN", remarks: "Apr–Sep Micro/Small overdue tracking", scope: "COMPANY" },
    { title: "MGT-7 / MGT-7A Annual Return", category: "ROC", dueDate: `${y0}-11-29`, assignee: "CS / CA Team", priority: "MEDIUM", status: "OPEN", remarks: "60 days from AGM", scope: "COMPANY" },
    { title: "GSTR-9 & GSTR-9C Annual Reconciliation", category: "GST", dueDate: `${y0}-12-31`, assignee: "GST Team", priority: "HIGH", status: "OPEN", remarks: "Reconcile Books vs GSTR-1/2B/3B Tables 4–18", scope: "GST" },
    { title: "Q3 Advance Tax Installment (75%)", category: "ITR", dueDate: `${y0}-12-15`, assignee: "Tax Team", priority: "MEDIUM", status: "OPEN", remarks: "Challan 280 e-Pay Tax — avoid Sec 234B/C interest" },
    { title: "Q4 Advance Tax Installment (100%)", category: "ITR", dueDate: `${y1}-03-15`, assignee: "Tax Team", priority: "HIGH", status: "OPEN", remarks: "Final installment before FY close" },
  ];

  return all
    .filter((item) => {
      if (!applicability) return item.scope !== "COMPANY_OR_LLP" || item.category === "ROC";
      if (item.scope === "COMPANY") return applicability.isCompany;
      if (item.scope === "COMPANY_OR_LLP") return applicability.isCompany || applicability.isLlp;
      if (item.scope === "GST") return applicability.isGstRegistered;
      if (item.scope === "TDS") return applicability.tdsEnabled;
      if (item.scope === "NON_COMPANY") return !applicability.isCompany;
      return true;
    })
    .map(({ scope: _scope, ...rest }) => {
      void _scope;
      return rest;
    });
}

// ==================== CLIENT LETTER TEMPLATES ====================
export interface ClientLetterTemplate {
  id: string;
  title: string;
  category: "AUDIT" | "GST" | "ITR" | "ROC" | "CONFIRMATION";
  subject: string;
  body: string;
}

export const CLIENT_LETTER_TEMPLATES: ClientLetterTemplate[] = [
  {
    id: "tax_audit_engagement",
    title: "Tax Audit Engagement Letter (Sec 44AB)",
    category: "AUDIT",
    subject: "Engagement Letter for Tax Audit u/s 44AB — FY {{fy}}",
    body: `Date: {{date}}\n\nTo,\nThe Board / Proprietor / Partners,\n{{entityName}}\nPAN: {{pan}} | GSTIN: {{gstin}}\n\nSubject: Engagement Letter — Tax Audit u/s 44AB of the Income-tax Act, 1961 for FY {{fy}}\n\nDear Sir/Madam,\n\nWe confirm our acceptance to conduct the Tax Audit and furnish Form 3CA/3CB along with Form 3CD particulars for FY {{fy}}. Management remains responsible for maintaining accurate books of account, TDS/GST compliance, Sec 43B(h) MSME disclosures, and supporting vouchers.\n\nPlease share Trial Balance, bank statements, Form 26AS/AIS/TIS, GSTR-2B/3B reconciliations, and fixed asset schedules at your earliest convenience.\n\nRegards,\nChartered Accountants / Authorized Compliance Team`,
  },
  {
    id: "mrl_sa580",
    title: "Management Representation Letter (MRL — SA 580)",
    category: "AUDIT",
    subject: "Management Representation Letter — FY {{fy}}",
    body: `Date: {{date}}\n\nTo,\nThe Statutory / Tax Auditors,\n\nRe: Written Representations for Financial Year {{fy}} — {{entityName}} (PAN: {{pan}})\n\nWe confirm that, to the best of our knowledge and belief:\n1. Financial statements are prepared in compliance with applicable Accounting Standards / Schedule III.\n2. All sales, purchases, cash transactions (Sec 40A(3) / 269SS / 269T), and MSME overdue balances (Sec 43B(h)) are properly disclosed.\n3. Closing inventory valuation and physical verification records are complete and accurate.\n4. All contingent liabilities and pending GST/IT notices have been disclosed.\n\nFor {{entityName}},\nAuthorized Signatory`,
  },
  {
    id: "gst_itc_recon_notice",
    title: "GST Reconciliation & Missing ITC Reminder",
    category: "GST",
    subject: "Action Required: GSTR-2B / Supplier Invoice Mismatch — {{entityName}}",
    body: `Date: {{date}}\n\nTo,\nAccounts Team / Supplier,\n{{entityName}} (GSTIN: {{gstin}})\n\nDear Sir/Madam,\n\nDuring our GST reconciliation for FY {{fy}}, certain purchase invoices recorded in books are missing or mismatched in GSTR-2B / IMS. To safeguard Input Tax Credit u/s 16(2)(aa) and prevent reversal/interest u/s 50, kindly ensure timely reporting or amendment in GSTR-1/IFF.\n\nRegards,\nGST Compliance Desk`,
  },
  {
    id: "balance_confirmation",
    title: "Party Ledger / Balance Confirmation Letter",
    category: "CONFIRMATION",
    subject: "Confirmation of Closing Balance as on 31 March — FY {{fy}}",
    body: `Date: {{date}}\n\nTo,\nM/s [Counterparty Name]\nGSTIN: [Counterparty GSTIN]\n\nFrom: {{entityName}} (PAN: {{pan}} | GSTIN: {{gstin}})\n\nDear Sir/Madam,\n\nFor statutory audit verification of FY {{fy}}, please confirm the closing balance appearing in your books as on 31st March in our account:\n- Balance as per our books: ₹ [Amount] [Dr / Cr]\n\nIf no discrepancy is communicated within 7 working days, the balance shall be treated as confirmed.\n\nThanking you,\nAuthorized Signatory — {{entityName}}`,
  },
  {
    id: "itr_checklist",
    title: "ITR / Audit Document Request Checklist",
    category: "ITR",
    subject: "Document Checklist for Income Tax Filing & Audit — FY {{fy}}",
    body: `Date: {{date}}\n\nDear Client ({{entityName}} | PAN: {{pan}}),\n\nPlease share the following documents for FY {{fy}} computation & ITR filing:\n1. All Bank Account Statements (1 Apr to 31 Mar) + FD Interest Certificates.\n2. Form 26AS, AIS, TIS & Form 16 / 16A certificates.\n3. Capital Gains statement (Equity / Mutual Funds / Property Sale & Purchase deeds).\n4. Loan Statements (Principal & Interest breakup) and Ch.VI-A / 80C-80D receipts.\n5. Updated GSTR-1 / 3B / 9 annual summary & MSME creditor aging list.\n6. Foreign asset/income details (Schedule FA), if applicable.\n\nRegards,\nIncome Tax Filing Team`,
  },
  {
    id: "roc_adt1_consent",
    title: "MCA / ROC Auditor Consent (ADT-1 Ref)",
    category: "ROC",
    subject: "Consent & Eligibility Certificate u/s 139(1) / 141 — {{entityName}}",
    body: `Date: {{date}}\n\nTo,\nThe Board of Directors,\n{{entityName}} (PAN: {{pan}})\n\nSubject: Consent & Eligibility Certificate under Sections 139(1) & 141 of the Companies Act, 2013\n\nWe hereby provide our written consent to act as Statutory Auditors of {{entityName}} for the term commencing from FY {{fy}}, and certify that our firm satisfies all eligibility criteria laid down under Section 141 of the Companies Act, 2013. Please file Form ADT-1 within 15 days of AGM.\n\nRegards,\nChartered Accountants`,
  },
];

export function renderClientLetter(
  template: ClientLetterTemplate,
  vars: { entityName: string; pan?: string; gstin?: string; fy: string; date?: string }
): { subject: string; body: string } {
  const dt = vars.date || new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const repl = (s: string) =>
    s
      .replace(/\{\{entityName\}\}/g, vars.entityName || "Company Name")
      .replace(/\{\{pan\}\}/g, vars.pan || "PAN_PENDING")
      .replace(/\{\{gstin\}\}/g, vars.gstin || "UNREGISTERED")
      .replace(/\{\{fy\}\}/g, vars.fy || "2025-26")
      .replace(/\{\{date\}\}/g, dt);
  return { subject: repl(template.subject), body: repl(template.body) };
}

// ==================== DMS VAULT, LEGACY VAT & SERVICE TAX (ST-3) ====================
export interface DmsDocRecord {
  id: string;
  title: string;
  category: "ITR" | "GST" | "TDS" | "AUDIT" | "ROC" | "CUSTOMS" | "BANK" | "KYC" | "OTHER";
  fy: string;
  refNo: string;
  fileUrl: string;
  tags: string;
  notes: string;
  updatedAt: string;
}

export interface VatReturnRecord {
  id: string;
  stateName: string;
  returnType: "DVAT-16" | "VAT-200" | "FORM-231" | "CST-I" | "ASSESSMENT" | "OTHER";
  period: string;
  grossTurnover: number;
  taxableTurnover: number;
  outputVat: number;
  inputVatCredit: number;
  netPayable: number;
  status: "PENDING" | "DRAFT" | "FILED" | "APPEAL";
  remarks: string;
  updatedAt: string;
}

export interface ServiceTaxRecord {
  id: string;
  stcNumber: string;
  period: string;
  serviceCategory: string;
  taxableValue: number;
  serviceTaxAmount: number;
  cenvatCredit: number;
  interestPenalty: number;
  noticeRef: string;
  status: "OPEN" | "FILED" | "SVLDRS_CLOSED" | "APPEAL";
  remarks: string;
  updatedAt: string;
}

// ==================== 17-TILE INTEGRATED SUITE LAUNCHER ====================
export type LauncherTileKey =
  | "tax"
  | "tds"
  | "gst"
  | "roc"
  | "bal"
  | "pay"
  | "dms"
  | "xbrl"
  | "cma"
  | "sft"
  | "bill"
  | "chk"
  | "vat"
  | "serve"
  | "space"
  | "as26"
  | "brs";

export interface LauncherTileMeta {
  key: LauncherTileKey;
  label: string;
  subtitle: string;
  badge: "CORE" | "TAX" | "MCA" | "AUDIT" | "FIN" | "VAULT" | "LEGACY";
  tone: string;
  serviceKey?: ComplianceServiceKey;
}

export const LAUNCHER_17_TILES: LauncherTileMeta[] = [
  { key: "tax", label: "Tax", subtitle: "ITR & 51 ITD Forms", badge: "TAX", tone: "amber", serviceKey: "itr" },
  { key: "tds", label: "TDS", subtitle: "24Q/26Q/27Q & FVU", badge: "TAX", tone: "indigo", serviceKey: "tds" },
  { key: "gst", label: "GST", subtitle: "34 Tools & 6 Ledgers", badge: "TAX", tone: "blue", serviceKey: "gst" },
  { key: "roc", label: "ROC", subtitle: "MCA 12 Forms & SRN", badge: "MCA", tone: "purple", serviceKey: "roc" },
  { key: "bal", label: "Bal", subtitle: "Sch-III BS & 3CD", badge: "AUDIT", tone: "sky", serviceKey: "audit" },
  { key: "pay", label: "Pay", subtitle: "Payroll, EPF & ESIC", badge: "CORE", tone: "emerald" },
  { key: "dms", label: "DMS", subtitle: "Client Doc Vault", badge: "VAULT", tone: "slate" },
  { key: "xbrl", label: "XBRL", subtitle: "Ind AS / I-GAAP XML", badge: "MCA", tone: "violet", serviceKey: "xbrl" },
  { key: "cma", label: "CMA", subtitle: "Form I–V & MPBF", badge: "FIN", tone: "teal", serviceKey: "cma" },
  { key: "sft", label: "SFT", subtitle: "Form 61A Scanner", badge: "TAX", tone: "rose", serviceKey: "sft" },
  { key: "bill", label: "Bill", subtitle: "Sales/Purchase Entry", badge: "CORE", tone: "indigo", serviceKey: "erp" },
  { key: "chk", label: "Chk", subtitle: "Unified Audit Check", badge: "AUDIT", tone: "emerald" },
  { key: "vat", label: "VAT", subtitle: "State VAT / Non-GST", badge: "LEGACY", tone: "orange" },
  { key: "serve", label: "Serve", subtitle: "Service Tax ST-3", badge: "LEGACY", tone: "amber" },
  { key: "space", label: "Space", subtitle: "Storage & Backup", badge: "VAULT", tone: "cyan" },
  { key: "as26", label: "26AS", subtitle: "26AS / AIS / TIS", badge: "TAX", tone: "indigo", serviceKey: "itr" },
  { key: "brs", label: "BRS", subtitle: "Bank Reconciliation", badge: "CORE", tone: "emerald" },
];


