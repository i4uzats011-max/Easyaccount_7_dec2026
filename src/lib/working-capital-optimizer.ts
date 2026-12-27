/**
 * AI Working Capital Optimizer (Pure Analytics Engine)
 * Calculates Cash Conversion Cycle (CCC = DIO + DSO - DPO) and models ₹ cash unlocked
 * by realistic receivables, payables, and inventory turns improvements.
 */

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export interface WorkingCapitalOptimizationResult {
  dsoDays: number;
  dpoDays: number;
  dioDays: number;
  cashConversionCycleDays: number;
  netWorkingCapital: number;
  trappedCashTotal: number;
  levers: Array<{
    lever: string;
    currentDays: number;
    targetDays: number;
    daysSaved: number;
    cashUnlockedInr: number;
    priority: "HIGH" | "MEDIUM" | "LOW";
    action: string;
  }>;
  verdict: string;
}

export function optimizeWorkingCapital(input: {
  annualRevenue: number;
  annualCogsOrExpenses: number;
  receivables: number;
  payables: number;
  inventoryValue: number;
  overdueAr60Plus?: number;
  slowStockValue?: number;
  periodDays?: number;
}): WorkingCapitalOptimizationResult {
  const days = Math.max(1, input.periodDays ?? 365);
  const dailyRev = input.annualRevenue > 0 ? input.annualRevenue / days : 0;
  const dailyCogs = input.annualCogsOrExpenses > 0 ? input.annualCogsOrExpenses / days : 0;

  const dso = dailyRev > 0 ? round2(Math.max(0, input.receivables) / dailyRev) : 0;
  const dpo = dailyCogs > 0 ? round2(Math.max(0, input.payables) / dailyCogs) : 0;
  const dio = dailyCogs > 0 ? round2(Math.max(0, input.inventoryValue) / dailyCogs) : 0;
  const ccc = round2(dio + dso - dpo);
  const nwc = round2(input.receivables + input.inventoryValue - input.payables);

  const arTargetSave = Math.min(dso, Math.max(0, Math.min(15, dso * 0.2)));
  const invTargetSave = Math.min(dio, Math.max(0, Math.min(15, dio * 0.2)));
  const apTargetExtend = dpo > 0 ? Math.min(10, Math.max(0, 45 - dpo)) : 0;

  const arUnlock = round2(arTargetSave * dailyRev);
  const invUnlock = round2(invTargetSave * dailyCogs);
  const apUnlock = round2(apTargetExtend * dailyCogs);
  const trapped = round2(arUnlock + invUnlock + apUnlock);

  const levers: WorkingCapitalOptimizationResult["levers"] = [];
  if (arUnlock > 0) {
    levers.push({
      lever: "Accelerate Receivables (DSO)",
      currentDays: dso,
      targetDays: round2(dso - arTargetSave),
      daysSaved: round2(arTargetSave),
      cashUnlockedInr: arUnlock,
      priority: dso > 60 || (input.overdueAr60Plus ?? 0) > 0 ? "HIGH" : "MEDIUM",
      action: input.overdueAr60Plus
        ? `Follow up on ₹${round2(input.overdueAr60Plus).toLocaleString("en-IN")} overdue >60d invoices first.`
        : "Enable early-payment reminder queue 7 days before due date.",
    });
  }
  if (invUnlock > 0) {
    levers.push({
      lever: "Trim Slow Inventory (DIO)",
      currentDays: dio,
      targetDays: round2(dio - invTargetSave),
      daysSaved: round2(invTargetSave),
      cashUnlockedInr: invUnlock,
      priority: dio > 75 || (input.slowStockValue ?? 0) > 0 ? "HIGH" : "MEDIUM",
      action: input.slowStockValue
        ? `Liquidate/reorder-freeze ₹${round2(input.slowStockValue).toLocaleString("en-IN")} slow-moving stock.`
        : "Prioritize Class-C SKUs from Pareto ABC Stock Summary for leaner replenishment.",
    });
  }
  if (apUnlock > 0) {
    levers.push({
      lever: "Align Supplier Terms (DPO ≤ 45d MSME)",
      currentDays: dpo,
      targetDays: round2(dpo + apTargetExtend),
      daysSaved: round2(apTargetExtend),
      cashUnlockedInr: apUnlock,
      priority: dpo < 20 ? "MEDIUM" : "LOW",
      action: "Align non-MSME vendor payments to full credit term while respecting 45-day Sec 43B(h) MSME limit.",
    });
  }
  levers.sort((a, b) => b.cashUnlockedInr - a.cashUnlockedInr);

  const verdict =
    ccc <= 0
      ? `Negative Cash Conversion Cycle (${ccc}d) — business self-funds working capital efficiently.`
      : ccc <= 45
        ? `Healthy CCC (${ccc}d). Potential ₹${trapped.toLocaleString("en-IN")} working capital unlock identified.`
        : `Elevated CCC (${ccc}d) — roughly ₹${trapped.toLocaleString("en-IN")} cash trapped in receivables/inventory/early payouts.`;

  return {
    dsoDays: dso,
    dpoDays: dpo,
    dioDays: dio,
    cashConversionCycleDays: ccc,
    netWorkingCapital: nwc,
    trappedCashTotal: trapped,
    levers,
    verdict,
  };
}
