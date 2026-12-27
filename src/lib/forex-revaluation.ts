/**
 * Multi-Currency Forex Revaluation Engine (Ind AS 21 / AS 11)
 * Marks open foreign-currency monetary items (Receivables / Payables / Loans) to closing spot rate
 * and generates a balanced Unrealised FX Gain / (Loss) Journal Draft.
 */

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export interface OpenForexItem {
  voucherId: string;
  voucherNo: string;
  partyName: string;
  side: "RECEIVABLE_AR" | "PAYABLE_AP";
  currency: string;
  foreignAmount: number;
  bookedRateInr: number;
}

export interface ForexRevaluationRow extends OpenForexItem {
  closingRateInr: number;
  bookedInr: number;
  revaluedInr: number;
  fxDiffInr: number; // positive = GAIN, negative = LOSS
  effect: "UNREALISED_GAIN" | "UNREALISED_LOSS" | "NO_CHANGE";
}

export interface ForexRevaluationResult {
  asOfDate: string;
  rows: ForexRevaluationRow[];
  totalGain: number;
  totalLoss: number;
  netFxGainOrLoss: number;
  journalDraftLines: Array<{
    side: "Dr" | "Cr";
    accountLabel: string;
    amount: number;
    note: string;
  }>;
  balanced: boolean;
}

export function computeForexRevaluation(input: {
  items: OpenForexItem[];
  closingRates: Record<string, number>;
  asOfDate?: string;
}): ForexRevaluationResult {
  const asOfDate =
    input.asOfDate || new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const rows: ForexRevaluationRow[] = [];
  let totalGain = 0;
  let totalLoss = 0;

  for (const it of input.items) {
    const ccy = (it.currency || "INR").trim().toUpperCase();
    if (ccy === "INR" || it.foreignAmount <= 0) continue;
    const bookedRate = Number(it.bookedRateInr);
    const rawSpot = Number(input.closingRates[ccy]);
    if (!Number.isFinite(bookedRate) || bookedRate <= 0) continue;
    const spot = Number.isFinite(rawSpot) && rawSpot > 0 ? rawSpot : bookedRate;
    const bookedInr = round2(it.foreignAmount * bookedRate);
    const revaluedInr = round2(it.foreignAmount * spot);
    // AR: spot > booked => GAIN; AP: spot > booked => LOSS
    const rawDiff = it.side === "RECEIVABLE_AR" ? revaluedInr - bookedInr : bookedInr - revaluedInr;
    const fxDiffInr = round2(rawDiff);
    if (fxDiffInr > 0) totalGain = round2(totalGain + fxDiffInr);
    else if (fxDiffInr < 0) totalLoss = round2(totalLoss + Math.abs(fxDiffInr));

    rows.push({
      ...it,
      currency: ccy,
      closingRateInr: spot,
      bookedInr,
      revaluedInr,
      fxDiffInr,
      effect: fxDiffInr > 0.009 ? "UNREALISED_GAIN" : fxDiffInr < -0.009 ? "UNREALISED_LOSS" : "NO_CHANGE",
    });
  }

  const netFx = round2(totalGain - totalLoss);
  const journalDraftLines: ForexRevaluationResult["journalDraftLines"] = [];
  if (Math.abs(netFx) >= 0.01) {
    if (netFx > 0) {
      journalDraftLines.push({
        side: "Dr",
        accountLabel: "Foreign Currency Monetary Assets / Liabilities (Reval)",
        amount: netFx,
        note: `Ind AS 21 Unrealised FX Gain as at ${asOfDate}`,
      });
      journalDraftLines.push({
        side: "Cr",
        accountLabel: "Unrealised Foreign Exchange Gain (P&L)",
        amount: netFx,
        note: `Mark-to-market closing rate adjustment`,
      });
    } else {
      const absLoss = round2(Math.abs(netFx));
      journalDraftLines.push({
        side: "Dr",
        accountLabel: "Unrealised Foreign Exchange Loss (P&L)",
        amount: absLoss,
        note: `Ind AS 21 Unrealised FX Loss as at ${asOfDate}`,
      });
      journalDraftLines.push({
        side: "Cr",
        accountLabel: "Foreign Currency Monetary Assets / Liabilities (Reval)",
        amount: absLoss,
        note: `Mark-to-market closing rate adjustment`,
      });
    }
  }

  const drSum = round2(journalDraftLines.filter((l) => l.side === "Dr").reduce((s, l) => s + l.amount, 0));
  const crSum = round2(journalDraftLines.filter((l) => l.side === "Cr").reduce((s, l) => s + l.amount, 0));
  return {
    asOfDate,
    rows,
    totalGain,
    totalLoss,
    netFxGainOrLoss: netFx,
    journalDraftLines,
    balanced: Math.abs(drSum - crSum) < 0.01,
  };
}
