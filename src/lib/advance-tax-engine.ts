/**
 * Indian Income Tax Advance Tax Calculator (Sec 208–211, Sec 234B & Sec 234C)
 * Supports Domestic Company (115BAA 22% / 25% / 30%), LLP/Firm (30%), and Individual/Proprietorship (New Regime 115BAC).
 */

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export type TaxEntityConstitution = "COMPANY_115BAA" | "COMPANY_25" | "COMPANY_30" | "LLP_FIRM" | "INDIVIDUAL_NEW_REGIME";

export interface AdvanceTaxInstallment {
  label: string;
  dueDate: string;
  cumulativePct: number;
  cumulativeRequired: number;
  installmentDue: number;
  paidTillDate: number;
  shortfall: number;
  sec234cInterest: number;
}

export interface AdvanceTaxResult {
  constitution: TaxEntityConstitution;
  estimatedTaxableIncome: number;
  baseTax: number;
  surcharge: number;
  healthEducationCess: number;
  grossTaxLiability: number;
  lessTdsTcsCredit: number;
  netAdvanceTaxPayable: number;
  advanceTaxApplicable: boolean; // Mandatory if net >= ₹10,000 (Sec 208)
  totalPaid: number;
  sec234cTotalInterest: number;
  sec234bApplicable: boolean;
  sec234bEstimatedInterest: number;
  installments: AdvanceTaxInstallment[];
}

function calcNewRegimeIndividualTax(income: number): number {
  // FY 2025-26 / 2026-27 New Regime Sec 115BAC slabs + Sec 87A Marginal Relief above ₹12L
  const inc = Math.max(0, income);
  if (inc <= 1_200_000) return 0; // Sec 87A rebate up to ₹12L
  let tax = 0;
  const slabs: Array<[number, number]> = [
    [400_000, 0],
    [400_000, 0.05],
    [400_000, 0.1],
    [400_000, 0.15],
    [400_000, 0.2],
    [400_000, 0.25],
    [Infinity, 0.3],
  ];
  let rem = inc;
  for (const [span, rate] of slabs) {
    const slice = Math.min(rem, span);
    tax += slice * rate;
    rem -= slice;
    if (rem <= 0) break;
  }
  // Sec 87A Marginal Relief: tax payable cannot exceed income above ₹12,00,000
  const excessOverRebate = inc - 1_200_000;
  if (tax > excessOverRebate) {
    tax = excessOverRebate;
  }
  return round2(tax);
}

/** Rule 119A of Income Tax Rules: round shortfall/base DOWN to nearest ₹100 before computing interest. */
function roundDown100(n: number): number {
  return Math.max(0, Math.floor((Number(n) || 0) / 100) * 100);
}

export function computeAdvanceTaxSchedule(input: {
  constitution: TaxEntityConstitution;
  fyStartYear: number;
  estimatedTaxableIncome: number;
  tdsTcsCredit?: number;
  paidQ1Jun?: number;
  paidQ2Sep?: number;
  paidQ3Dec?: number;
  paidQ4Mar?: number;
}): AdvanceTaxResult {
  const income = Math.max(0, round2(input.estimatedTaxableIncome));
  let baseTax = 0;
  let surcharge = 0;

  const applySurchargeWithMarginalRelief = (
    inc: number,
    baseFn: (x: number) => number,
    tiers: Array<{ threshold: number; rate: number }>
  ): number => {
    const base = baseFn(inc);
    let activeTier: { threshold: number; rate: number } | null = null;
    for (const tier of tiers) {
      if (inc > tier.threshold) {
        activeTier = tier;
        break;
      }
    }
    if (!activeTier) return 0;
    const rawSurcharge = round2(base * activeTier.rate);
    const totalWithSurcharge = base + rawSurcharge;
    // Prior threshold base + prior tier surcharge
    const prevTier = tiers.find((t) => t.threshold < activeTier!.threshold);
    const prevBase = baseFn(activeTier.threshold);
    const prevTotal = prevBase + (prevTier ? round2(prevBase * prevTier.rate) : 0);
    const maxAllowed = prevTotal + (inc - activeTier.threshold);
    if (totalWithSurcharge > maxAllowed) {
      return round2(Math.max(0, maxAllowed - base));
    }
    return rawSurcharge;
  };

  if (input.constitution === "COMPANY_115BAA") {
    baseTax = round2(income * 0.22);
    surcharge = round2(baseTax * 0.1);
  } else if (input.constitution === "COMPANY_25") {
    const fn = (x: number) => round2(x * 0.25);
    baseTax = fn(income);
    surcharge = applySurchargeWithMarginalRelief(income, fn, [
      { threshold: 100_000_000, rate: 0.12 },
      { threshold: 10_000_000, rate: 0.07 },
    ]);
  } else if (input.constitution === "COMPANY_30") {
    const fn = (x: number) => round2(x * 0.3);
    baseTax = fn(income);
    surcharge = applySurchargeWithMarginalRelief(income, fn, [
      { threshold: 100_000_000, rate: 0.12 },
      { threshold: 10_000_000, rate: 0.07 },
    ]);
  } else if (input.constitution === "LLP_FIRM") {
    const fn = (x: number) => round2(x * 0.3);
    baseTax = fn(income);
    surcharge = applySurchargeWithMarginalRelief(income, fn, [{ threshold: 10_000_000, rate: 0.12 }]);
  } else {
    baseTax = calcNewRegimeIndividualTax(income);
    surcharge = applySurchargeWithMarginalRelief(income, calcNewRegimeIndividualTax, [
      { threshold: 20_000_000, rate: 0.25 },
      { threshold: 10_000_000, rate: 0.15 },
      { threshold: 5_000_000, rate: 0.1 },
    ]);
  }

  const cess = round2((baseTax + surcharge) * 0.04);
  const grossTax = round2(baseTax + surcharge + cess);
  const tdsCredit = Math.max(0, round2(input.tdsTcsCredit ?? 0));
  const netPayable = round2(Math.max(0, grossTax - tdsCredit));
  const applicable = netPayable >= 10_000;

  const y1 = input.fyStartYear;
  const y2 = y1 + 1;
  const p1 = Math.max(0, round2(input.paidQ1Jun ?? 0));
  const p2 = round2(p1 + Math.max(0, input.paidQ2Sep ?? 0));
  const p3 = round2(p2 + Math.max(0, input.paidQ3Dec ?? 0));
  const p4 = round2(p3 + Math.max(0, input.paidQ4Mar ?? 0));

  const specs = [
    { label: "Q1 (15%)", dueDate: `${y1}-06-15`, pct: 15, paidCum: p1, months: 3, safePct: 12 },
    { label: "Q2 (45%)", dueDate: `${y1}-09-15`, pct: 45, paidCum: p2, months: 3, safePct: 36 },
    { label: "Q3 (75%)", dueDate: `${y1}-12-15`, pct: 75, paidCum: p3, months: 3, safePct: 75 },
    { label: "Q4 (100%)", dueDate: `${y2}-03-15`, pct: 100, paidCum: p4, months: 1, safePct: 100 },
  ];

  let prevReq = 0;
  let total234c = 0;
  const installments: AdvanceTaxInstallment[] = specs.map((s) => {
    const cumReq = round2((netPayable * s.pct) / 100);
    const instDue = round2(cumReq - prevReq);
    prevReq = cumReq;
    const shortfall = round2(Math.max(0, cumReq - s.paidCum));
    const safeMin = round2((netPayable * s.safePct) / 100);
    // Sec 234C relief for Q1 (12%) & Q2 (36%) + Rule 119A ₹100 rounding
    const roundedShortfall = roundDown100(shortfall);
    const interest =
      applicable && s.paidCum < safeMin
        ? round2(roundedShortfall * 0.01 * s.months)
        : 0;
    total234c = round2(total234c + interest);
    return {
      label: s.label,
      dueDate: s.dueDate,
      cumulativePct: s.pct,
      cumulativeRequired: cumReq,
      installmentDue: instDue,
      paidTillDate: s.paidCum,
      shortfall,
      sec234cInterest: interest,
    };
  });

  const sec234bApplicable = applicable && p4 < netPayable * 0.9;
  const sec234bShortfall = roundDown100(Math.max(0, netPayable - p4));
  const sec234bEst = sec234bApplicable ? round2(sec234bShortfall * 0.01 * 3) : 0; // Apr–Jun est. 3 mo

  return {
    constitution: input.constitution,
    estimatedTaxableIncome: income,
    baseTax,
    surcharge,
    healthEducationCess: cess,
    grossTaxLiability: grossTax,
    lessTdsTcsCredit: tdsCredit,
    netAdvanceTaxPayable: netPayable,
    advanceTaxApplicable: applicable,
    totalPaid: p4,
    sec234cTotalInterest: total234c,
    sec234bApplicable,
    sec234bEstimatedInterest: sec234bEst,
    installments,
  };
}
