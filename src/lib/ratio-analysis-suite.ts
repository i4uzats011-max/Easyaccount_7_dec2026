/**
 * Comprehensive Ratio Analysis Suite (6 Categories • 25+ Financial, Costing, BS, P&L, CF, Loan & Mgmt Ratios)
 */

function safeDiv(num: number, den: number, scale = 1): number {
  if (!Number.isFinite(num) || !Number.isFinite(den) || Math.abs(den) < 1e-6) return 0;
  return Number(((num / den) * scale).toFixed(2));
}

export interface RatioItem {
  name: string;
  formula: string;
  value: number;
  unit: "x" | "%" | "days" | "₹";
  benchmark: string;
  health: "GOOD" | "WATCH" | "RISK" | "NA";
}

export interface RatioCategoryBlock {
  category: string;
  ratios: RatioItem[];
}

export function computeComprehensiveRatioAnalysis(input: {
  revenue: number;
  directExpenses: number;
  indirectExpenses: number;
  indirectIncludesInterest?: boolean;
  interestExpense: number;
  depreciation: number;
  fixedCosts?: number;
  openingStock?: number;
  closingStock: number;
  currentAssets: number;
  cashAndBank: number;
  receivables: number;
  payables: number;
  currentLiabilities: number;
  totalDebt: number;
  annualPrincipalRepayment?: number;
  equity: number;
  totalAssets: number;
  operatingCashFlow: number;
  capex?: number;
  periodDays?: number;
}): {
  grossProfit: number;
  ebitda: number;
  ebit: number;
  netProfit: number;
  categories: RatioCategoryBlock[];
} {
  const days = Math.max(1, input.periodDays ?? 365);
  const openStk = Math.max(0, input.openingStock ?? 0);
  const closeStk = Math.max(0, input.closingStock);
  const avgStk = openStk > 0 ? (openStk + closeStk) / 2 : closeStk;
  const cogs = Math.max(0, input.directExpenses + openStk - closeStk);
  const grossProfit = Number((input.revenue - cogs).toFixed(2));
  const indIncludesInt = input.indirectIncludesInterest ?? true;
  const netProfit = indIncludesInt
    ? Number((grossProfit - input.indirectExpenses).toFixed(2))
    : Number((grossProfit - input.indirectExpenses - input.interestExpense).toFixed(2));
  const ebit = indIncludesInt
    ? Number((netProfit + input.interestExpense).toFixed(2))
    : Number((grossProfit - input.indirectExpenses).toFixed(2));
  const ebitda = Number((ebit + input.depreciation).toFixed(2));
  const debtService = Math.max(0, input.interestExpense + (input.annualPrincipalRepayment ?? 0));
  const quickAssets = Math.max(0, input.currentAssets - closeStk);
  const fcf = Number((input.operatingCashFlow - Math.max(0, input.capex ?? 0)).toFixed(2));
  const nwc = input.currentAssets - input.currentLiabilities;

  const gmPct = safeDiv(grossProfit, input.revenue, 100);
  const nmPct = safeDiv(netProfit, input.revenue, 100);
  const curRatio = safeDiv(input.currentAssets, input.currentLiabilities);
  const quickRatio = safeDiv(quickAssets, input.currentLiabilities);
  const deRatio = safeDiv(input.totalDebt, input.equity);
  const icr = safeDiv(ebit, input.interestExpense);
  const dscr = safeDiv(ebitda, debtService);
  const dso = safeDiv(input.receivables, input.revenue, days);
  const dio = safeDiv(avgStk, cogs, days);
  const dpo = safeDiv(input.payables, cogs, days);
  const ccc = Number((dio + dso - dpo).toFixed(2));
  const fixedCostEst = input.fixedCosts ?? input.indirectExpenses;
  const breakEvenRev = gmPct > 0 ? Number((fixedCostEst / (gmPct / 100)).toFixed(2)) : 0;
  const mosPct = input.revenue > 0 ? Number((((input.revenue - breakEvenRev) / input.revenue) * 100).toFixed(2)) : 0;

  const hMin = (v: number, good: number, watch: number): RatioItem["health"] =>
    v === 0 ? "NA" : v >= good ? "GOOD" : v >= watch ? "WATCH" : "RISK";
  const hMax = (v: number, good: number, watch: number, negativeIsRisk = false): RatioItem["health"] =>
    v === 0 ? "NA" : negativeIsRisk && v < 0 ? "RISK" : v <= good ? "GOOD" : v <= watch ? "WATCH" : "RISK";

  return {
    grossProfit,
    ebitda,
    ebit,
    netProfit,
    categories: [
      {
        category: "Profitability (P&L)",
        ratios: [
          { name: "Gross Profit Margin", formula: "(Revenue − COGS) / Revenue", value: gmPct, unit: "%", benchmark: "≥ 20%", health: hMin(gmPct, 20, 10) },
          { name: "EBITDA Margin", formula: "EBITDA / Revenue", value: safeDiv(ebitda, input.revenue, 100), unit: "%", benchmark: "≥ 15%", health: hMin(safeDiv(ebitda, input.revenue, 100), 15, 8) },
          { name: "Net Profit Margin", formula: "Net Profit / Revenue", value: nmPct, unit: "%", benchmark: "≥ 10%", health: hMin(nmPct, 10, 4) },
          { name: "Return on Equity (ROE)", formula: "Net Profit / Equity", value: input.equity > 0 ? safeDiv(netProfit, input.equity, 100) : 0, unit: "%", benchmark: "≥ 15%", health: input.equity < 0 ? "RISK" : hMin(safeDiv(netProfit, input.equity, 100), 15, 8) },
          { name: "Return on Assets (ROA)", formula: "Net Profit / Total Assets", value: safeDiv(netProfit, input.totalAssets, 100), unit: "%", benchmark: "≥ 8%", health: hMin(safeDiv(netProfit, input.totalAssets, 100), 8, 3) },
        ],
      },
      {
        category: "Liquidity & Balance Sheet",
        ratios: [
          { name: "Current Ratio", formula: "Current Assets / Current Liabilities", value: curRatio, unit: "x", benchmark: "1.5x – 2.5x", health: hMin(curRatio, 1.5, 1.1) },
          { name: "Quick / Acid-Test Ratio", formula: "(CA − Stock) / CL", value: quickRatio, unit: "x", benchmark: "≥ 1.0x", health: hMin(quickRatio, 1.0, 0.7) },
          { name: "Cash Ratio", formula: "Cash & Bank / CL", value: safeDiv(input.cashAndBank, input.currentLiabilities), unit: "x", benchmark: "≥ 0.3x", health: hMin(safeDiv(input.cashAndBank, input.currentLiabilities), 0.3, 0.15) },
          { name: "Proprietary / Equity Ratio", formula: "Equity / Total Assets", value: safeDiv(input.equity, input.totalAssets, 100), unit: "%", benchmark: "≥ 40%", health: hMin(safeDiv(input.equity, input.totalAssets, 100), 40, 25) },
        ],
      },
      {
        category: "Loan & Solvency Ratios",
        ratios: [
          { name: "Debt-to-Equity (D/E)", formula: "Total Debt / Equity", value: deRatio, unit: "x", benchmark: "≤ 1.5x", health: hMax(deRatio, 1.5, 2.5, true) },
          { name: "Debt Ratio", formula: "Total Debt / Total Assets", value: safeDiv(input.totalDebt, input.totalAssets, 100), unit: "%", benchmark: "≤ 50%", health: hMax(safeDiv(input.totalDebt, input.totalAssets, 100), 50, 70, true) },
          { name: "Interest Coverage (ICR)", formula: "EBIT / Interest Expense", value: icr, unit: "x", benchmark: "≥ 3.0x", health: hMin(icr, 3.0, 1.5) },
          { name: "DSCR (Bank Loan)", formula: "EBITDA / (Interest + Principal)", value: dscr, unit: "x", benchmark: "≥ 1.25x", health: hMin(dscr, 1.25, 1.0) },
        ],
      },
      {
        category: "Costing & Efficiency",
        ratios: [
          { name: "Inventory Turnover", formula: "COGS / Avg Inventory", value: safeDiv(cogs, avgStk), unit: "x", benchmark: "≥ 6.0x", health: hMin(safeDiv(cogs, avgStk), 6, 3) },
          { name: "Debtor Days (DSO)", formula: "(AR / Revenue) × Days", value: dso, unit: "days", benchmark: "≤ 45d", health: hMax(dso, 45, 75, true) },
          { name: "Inventory Days (DIO)", formula: "(Avg Stock / COGS) × Days", value: dio, unit: "days", benchmark: "≤ 60d", health: hMax(dio, 60, 90, true) },
          { name: "Creditor Days (DPO)", formula: "(AP / COGS) × Days", value: dpo, unit: "days", benchmark: "30–45d (MSME)", health: hMax(dpo, 45, 60, true) },
          { name: "Cash Conversion Cycle", formula: "DIO + DSO − DPO", value: ccc, unit: "days", benchmark: "≤ 45d", health: hMax(ccc, 45, 90, false) },
        ],
      },
      {
        category: "Cash Flow Ratios",
        ratios: [
          { name: "Operating Cash Flow Ratio", formula: "OCF / Current Liabilities", value: safeDiv(input.operatingCashFlow, input.currentLiabilities), unit: "x", benchmark: "≥ 1.0x", health: hMin(safeDiv(input.operatingCashFlow, input.currentLiabilities), 1.0, 0.5) },
          { name: "Cash Flow to Debt", formula: "OCF / Total Debt", value: safeDiv(input.operatingCashFlow, input.totalDebt, 100), unit: "%", benchmark: "≥ 25%", health: hMin(safeDiv(input.operatingCashFlow, input.totalDebt, 100), 25, 10) },
          { name: "Free Cash Flow (FCF)", formula: "OCF − Capex", value: fcf, unit: "₹", benchmark: "> ₹0", health: fcf === 0 && input.operatingCashFlow === 0 ? "NA" : fcf > 0 ? "GOOD" : "RISK" },
        ],
      },
      {
        category: "Management Ratios",
        ratios: [
          { name: "Break-Even Revenue", formula: "Fixed Costs / GP Margin %", value: breakEvenRev, unit: "₹", benchmark: "< Revenue", health: breakEvenRev > 0 && breakEvenRev < input.revenue ? "GOOD" : breakEvenRev === 0 ? "NA" : "RISK" },
          { name: "Margin of Safety", formula: "(Sales − Break-Even) / Sales", value: mosPct, unit: "%", benchmark: "≥ 25%", health: hMin(mosPct, 25, 10) },
          { name: "Working Capital Turnover", formula: "Revenue / Net Working Capital", value: safeDiv(input.revenue, nwc), unit: "x", benchmark: "≥ 4.0x", health: hMin(safeDiv(input.revenue, nwc), 4, 2) },
          { name: "Asset Turnover", formula: "Revenue / Total Assets", value: safeDiv(input.revenue, input.totalAssets), unit: "x", benchmark: "≥ 1.2x", health: hMin(safeDiv(input.revenue, input.totalAssets), 1.2, 0.6) },
        ],
      },
    ],
  };
}
