/**
 * AI-Powered Budget vs Actual Variance & Full-Year Run-Rate Forecasting Engine
 * Compares period budgets against actuals, projects FY closing spend/revenue at current run-rate,
 * and flags Material Variances (> ±10% or > ±₹50,000) for management review.
 */

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export interface BudgetLineInput {
  accountName: string;
  category: "REVENUE" | "EXPENSE";
  annualBudget: number;
  actualYtd: number;
  monthsElapsed: number; // 1..12
}

export interface BudgetForecastLine {
  accountName: string;
  category: "REVENUE" | "EXPENSE";
  annualBudget: number;
  proratedBudgetYtd: number;
  actualYtd: number;
  varianceYtd: number;
  variancePct: number;
  projectedAnnualRunRate: number;
  projectedOverspendOrShortfall: number;
  status: "ON_TRACK" | "FAVORABLE" | "ALERT_OVERRUN" | "ALERT_SHORTFALL";
}

export function forecastBudgetVsActual(lines: BudgetLineInput[]): {
  lines: BudgetForecastLine[];
  totalBudget: number;
  totalActualYtd: number;
  totalProjectedAnnual: number;
  alertCount: number;
} {
  const results: BudgetForecastLine[] = lines.map((l) => {
    const m = Math.max(1, Math.min(12, Math.round(l.monthsElapsed || 1)));
    const budget = Math.max(0, round2(l.annualBudget));
    const prorated = round2((budget * m) / 12);
    const actual = round2(l.actualYtd);
    const variance = round2(actual - prorated);
    const variancePct = prorated > 0 ? round2((variance / prorated) * 100) : 0;
    const projectedAnnual = round2((actual / m) * 12);
    const projectedDiff = round2(projectedAnnual - budget);

    let status: BudgetForecastLine["status"] = "ON_TRACK";
    if (l.category === "EXPENSE") {
      if (variancePct > 10 || projectedDiff > 50000) status = "ALERT_OVERRUN";
      else if (variancePct < -10) status = "FAVORABLE";
    } else {
      if (variancePct < -10 || projectedDiff < -50000) status = "ALERT_SHORTFALL";
      else if (variancePct > 10) status = "FAVORABLE";
    }

    return {
      accountName: l.accountName,
      category: l.category,
      annualBudget: budget,
      proratedBudgetYtd: prorated,
      actualYtd: actual,
      varianceYtd: variance,
      variancePct,
      projectedAnnualRunRate: projectedAnnual,
      projectedOverspendOrShortfall: projectedDiff,
      status,
    };
  });

  return {
    lines: results,
    totalBudget: round2(results.reduce((s, r) => s + r.annualBudget, 0)),
    totalActualYtd: round2(results.reduce((s, r) => s + r.actualYtd, 0)),
    totalProjectedAnnual: round2(results.reduce((s, r) => s + r.projectedAnnualRunRate, 0)),
    alertCount: results.filter((r) => r.status.startsWith("ALERT")).length,
  };
}
