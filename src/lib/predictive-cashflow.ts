/**
 * AI Predictive Cash Flow Forecasting Engine (Pure Statistical / Time-Series)
 * Combines:
 * - Historical monthly inflows & outflows (weighted moving average + OLS linear trend slope)
 * - Known open Receivables (AR) & Payables (AP) due-date schedules
 * - Scenario modeling: BASE, OPTIMISTIC (+12% collections / -5% outflows), CONSERVATIVE (-15% collections / +8% outflows)
 */

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export interface MonthlyCashPoint {
  month: string; // YYYY-MM
  inflow: number;
  outflow: number;
}

export interface OpenObligationItem {
  dueDate: string;
  amount: number;
  side: "INFLOW_AR" | "OUTFLOW_AP" | "OUTFLOW_LOAN_EMI";
}

export interface CashFlowForecastPeriod {
  horizonLabel: string;
  monthsAhead: number;
  projectedInflow: number;
  projectedOutflow: number;
  netCashDelta: number;
  closingCashBase: number;
  closingCashOptimistic: number;
  closingCashConservative: number;
  riskLevel: "HEALTHY" | "WATCH" | "LIQUIDITY_STRESS";
}

export interface CashFlowForecastResult {
  openingCash: number;
  trendInflowSlope: number;
  trendOutflowSlope: number;
  avgMonthlyInflow: number;
  avgMonthlyOutflow: number;
  burnRateMonthly: number;
  runwayMonths: number | null;
  periods: CashFlowForecastPeriod[];
  recommendations: string[];
}

function linearSlope(vals: number[]): number {
  const n = vals.length;
  if (n < 2) return 0;
  const sumX = (n * (n - 1)) / 2;
  const sumY = vals.reduce((s, v) => s + v, 0);
  const sumXY = vals.reduce((s, v, i) => s + i * v, 0);
  const sumX2 = vals.reduce((s, _, i) => s + i * i, 0);
  const denom = n * sumX2 - sumX * sumX;
  return denom === 0 ? 0 : (n * sumXY - sumX * sumY) / denom;
}

function weightedMean(vals: number[]): number {
  if (vals.length === 0) return 0;
  let num = 0;
  let den = 0;
  for (let i = 0; i < vals.length; i++) {
    const w = i + 1; // recency weight
    num += vals[i] * w;
    den += w;
  }
  return num / den;
}

export function computePredictiveCashFlowForecast(input: {
  openingCash: number;
  history: MonthlyCashPoint[];
  openObligations?: OpenObligationItem[];
  asOfDateIso?: string;
}): CashFlowForecastResult {
  const opening = round2(input.openingCash);
  const sortedHist = [...input.history].sort((a, b) => a.month.localeCompare(b.month));
  const inflows = sortedHist.map((h) => Math.max(0, Number(h.inflow || 0)));
  const outflows = sortedHist.map((h) => Math.max(0, Number(h.outflow || 0)));

  const avgIn = round2(weightedMean(inflows));
  const avgOut = round2(weightedMean(outflows));
  const slopeIn = round2(linearSlope(inflows));
  const slopeOut = round2(linearSlope(outflows));

  const istNow = new Date(Date.now() + 330 * 60_000);
  const istTodayMs = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate());
  const parsedAsOf =
    input.asOfDateIso && /^\d{4}-\d{2}-\d{2}/.test(input.asOfDateIso)
      ? Date.parse(`${input.asOfDateIso.slice(0, 10)}T00:00:00Z`)
      : NaN;
  const asOfMs = Number.isFinite(parsedAsOf) ? parsedAsOf : istTodayMs;
  const obligations = input.openObligations ?? [];

  const horizons = [
    { label: "Next 30 Days", days: 30, months: 1 },
    { label: "Next 60 Days", days: 60, months: 2 },
    { label: "Next 90 Days", days: 90, months: 3 },
    { label: "Next 6 Months", days: 180, months: 6 },
  ];

  const periods: CashFlowForecastPeriod[] = horizons.map((h) => {
    const dueWithin = obligations.filter((o) => {
      const ms = Date.parse(`${(o.dueDate || "").slice(0, 10)}T00:00:00Z`);
      if (!Number.isFinite(ms)) return false;
      const diffD = Math.floor((ms - asOfMs) / 86400000);
      return diffD >= 0 && diffD <= h.days;
    });
    const scheduledAr = dueWithin.filter((o) => o.side === "INFLOW_AR").reduce((s, o) => s + Math.max(0, o.amount), 0);
    const scheduledAp = dueWithin.filter((o) => o.side !== "INFLOW_AR").reduce((s, o) => s + Math.max(0, o.amount), 0);

    // Trend-adjusted recurring run rate + scheduled open bills (blend avoids double counting)
    let trendIn = 0;
    let trendOut = 0;
    for (let m = 1; m <= h.months; m++) {
      trendIn += Math.max(0, avgIn + slopeIn * 0.5 * m);
      trendOut += Math.max(0, avgOut + slopeOut * 0.5 * m);
    }

    const projIn = round2(Math.max(scheduledAr, trendIn * 0.65 + scheduledAr * 0.35));
    const projOut = round2(Math.max(scheduledAp, trendOut * 0.65 + scheduledAp * 0.35));
    const netBase = round2(projIn - projOut);
    const closingBase = round2(opening + netBase);
    const closingOpt = round2(opening + projIn * 1.12 - projOut * 0.95);
    const closingCons = round2(opening + projIn * 0.85 - projOut * 1.08);
    const riskLevel: CashFlowForecastPeriod["riskLevel"] =
      closingCons < 0 ? "LIQUIDITY_STRESS" : closingBase < opening * 0.5 ? "WATCH" : "HEALTHY";

    return {
      horizonLabel: h.label,
      monthsAhead: h.months,
      projectedInflow: projIn,
      projectedOutflow: projOut,
      netCashDelta: netBase,
      closingCashBase: closingBase,
      closingCashOptimistic: closingOpt,
      closingCashConservative: closingCons,
      riskLevel,
    };
  });

  const netMonthlyBurn = avgOut - avgIn;
  const runwayMonths = netMonthlyBurn > 0 ? round2(Math.max(0, opening) / netMonthlyBurn) : null;
  const recommendations: string[] = [];
  if (periods.some((p) => p.riskLevel === "LIQUIDITY_STRESS")) {
    recommendations.push("Conservative forecast shows negative cash buffer — expedite overdue AR collections or stagger discretionary AP payments.");
  }
  if (slopeOut > slopeIn && slopeOut > 0) {
    recommendations.push("Outflow growth trend exceeds inflow growth — review top expense categories and credit terms.");
  }
  if (runwayMonths !== null && runwayMonths < 3) {
    recommendations.push(`Current burn implies ~${runwayMonths} months runway — maintain OD/working capital buffer.`);
  }
  if (recommendations.length === 0) {
    recommendations.push("Cash position remains healthy across Base and Conservative scenarios.");
  }

  return {
    openingCash: opening,
    trendInflowSlope: slopeIn,
    trendOutflowSlope: slopeOut,
    avgMonthlyInflow: avgIn,
    avgMonthlyOutflow: avgOut,
    burnRateMonthly: round2(Math.max(0, netMonthlyBurn)),
    runwayMonths,
    periods,
    recommendations,
  };
}
