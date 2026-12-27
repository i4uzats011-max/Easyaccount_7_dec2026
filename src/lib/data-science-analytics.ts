/**
 * Pure Data Science & Statistical Forensic Audit Engine
 * - Benford's Law First-Digit Distribution Check (flags unnatural voucher amounts)
 * - Z-Score Outlier Detector (flags statistically extreme vouchers)
 * - Pareto ABC Classification (80/15/5 value concentration)
 * - Executive Financial Ratios (Current Ratio, Debt-to-Equity, Gross/Net Margin, Inventory Turnover)
 */

const BENFORD_EXPECTED: Record<number, number> = {
  1: 30.1,
  2: 17.6,
  3: 12.5,
  4: 9.7,
  5: 7.9,
  6: 6.7,
  7: 5.8,
  8: 5.1,
  9: 4.6,
};

export interface BenfordDigitRow {
  digit: number;
  count: number;
  actualPct: number;
  expectedPct: number;
  deviationPct: number;
}

export function runBenfordFirstDigitAudit(amounts: number[]): {
  sampleSize: number;
  madPct: number;
  conformity: "CLOSE" | "ACCEPTABLE" | "MARGINAL" | "NON_CONFORMING" | "INSUFFICIENT_DATA";
  digits: BenfordDigitRow[];
} {
  const counts: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0, 6: 0, 7: 0, 8: 0, 9: 0 };
  let sampleSize = 0;
  for (const raw of amounts) {
    const abs = Math.abs(Number(raw) || 0);
    if (abs < 1) continue;
    const firstChar = String(abs).replace(/^0+\.?0*/, "")[0];
    const d = Number(firstChar);
    if (d >= 1 && d <= 9) {
      counts[d]++;
      sampleSize++;
    }
  }
  const digits: BenfordDigitRow[] = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((digit) => {
    const actualPct = sampleSize > 0 ? Number(((counts[digit] / sampleSize) * 100).toFixed(2)) : 0;
    const expectedPct = BENFORD_EXPECTED[digit];
    return {
      digit,
      count: counts[digit],
      actualPct,
      expectedPct,
      deviationPct: Number((actualPct - expectedPct).toFixed(2)),
    };
  });
  const madPct =
    sampleSize > 0
      ? Number((digits.reduce((s, r) => s + Math.abs(r.deviationPct), 0) / 9).toFixed(2))
      : 0;
  const conformity =
    sampleSize < 25
      ? "INSUFFICIENT_DATA"
      : madPct <= 1.2
        ? "CLOSE"
        : madPct <= 2.2
          ? "ACCEPTABLE"
          : madPct <= 3.5
            ? "MARGINAL"
            : "NON_CONFORMING";
  return { sampleSize, madPct, conformity, digits };
}

export interface AnomalyItem {
  id: string;
  label: string;
  amount: number;
  zScore: number;
  direction: "HIGH_OUTLIER" | "LOW_OUTLIER";
}

export function detectZScoreOutliers(
  items: Array<{ id: string; label: string; amount: number }>,
  threshold = 2.5
): { mean: number; stdDev: number; outliers: AnomalyItem[] } {
  const valid = items.filter((it) => Number.isFinite(it.amount) && it.amount > 0);
  if (valid.length < 5) return { mean: 0, stdDev: 0, outliers: [] };
  const mean = valid.reduce((s, x) => s + x.amount, 0) / valid.length;
  const variance = valid.reduce((s, x) => s + Math.pow(x.amount - mean, 2), 0) / valid.length;
  const stdDev = Math.sqrt(variance);
  if (stdDev <= 0.01) {
    return { mean: Number(mean.toFixed(2)), stdDev: 0, outliers: [] };
  }
  const outliers: AnomalyItem[] = [];
  for (const it of valid) {
    const z = (it.amount - mean) / stdDev;
    if (Math.abs(z) >= threshold) {
      outliers.push({
        id: it.id,
        label: it.label,
        amount: Number(it.amount.toFixed(2)),
        zScore: Number(z.toFixed(2)),
        direction: z > 0 ? "HIGH_OUTLIER" : "LOW_OUTLIER",
      });
    }
  }
  outliers.sort((a, b) => Math.abs(b.zScore) - Math.abs(a.zScore));
  return {
    mean: Number(mean.toFixed(2)),
    stdDev: Number(stdDev.toFixed(2)),
    outliers,
  };
}

export interface AbcItemResult {
  id: string;
  name: string;
  value: number;
  sharePct: number;
  cumulativePct: number;
  abcClass: "A" | "B" | "C";
}

export function classifyParetoAbc(items: Array<{ id: string; name: string; value: number }>): AbcItemResult[] {
  const sorted = [...items]
    .map((x) => ({ ...x, value: Math.max(0, Number(x.value) || 0) }))
    .sort((a, b) => b.value - a.value);
  const total = sorted.reduce((s, x) => s + x.value, 0);
  let cum = 0;
  return sorted.map((it) => {
    const prevCum = cum;
    const sharePct = total > 0 ? (it.value / total) * 100 : 0;
    cum += sharePct;
    // Classify by the band where this item begins so a single >80% item stays Class A
    const abcClass: "A" | "B" | "C" = prevCum < 80 ? "A" : prevCum < 95 ? "B" : "C";
    return {
      id: it.id,
      name: it.name,
      value: Number(it.value.toFixed(2)),
      sharePct: Number(sharePct.toFixed(2)),
      cumulativePct: Number(Math.min(100, cum).toFixed(2)),
      abcClass,
    };
  });
}

export function computeExecutiveFinancialRatios(input: {
  revenue: number;
  expenses: number;
  netProfit: number;
  currentAssets: number;
  currentLiabilities: number;
  totalDebt: number;
  equity: number;
  avgInventory: number;
  receivables: number;
  payables: number;
  periodDays?: number;
}) {
  const days = Math.max(1, input.periodDays ?? 365);
  const round2 = (n: number) => (Number.isFinite(n) ? Number(n.toFixed(2)) : 0);
  return {
    netProfitMarginPct: input.revenue > 0 ? round2((input.netProfit / input.revenue) * 100) : 0,
    currentRatio: input.currentLiabilities > 0 ? round2(input.currentAssets / input.currentLiabilities) : 0,
    debtToEquityRatio: input.equity > 0 ? round2(input.totalDebt / input.equity) : 0,
    inventoryTurnover: input.avgInventory > 0 ? round2(input.expenses / input.avgInventory) : 0,
    dsoDays: input.revenue > 0 ? Math.round((input.receivables / input.revenue) * days) : 0,
    dpoDays: input.expenses > 0 ? Math.round((input.payables / input.expenses) * days) : 0,
  };
}
