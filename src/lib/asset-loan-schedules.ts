/**
 * Automated Loan Amortization & Fixed Asset Depreciation Schedules (Pure Engine)
 * Supports:
 * - Loan Schedule: Reducing EMI, Flat Simple, Compound Monthly, Compound Quarterly + optional TDS u/s 194A
 * - Income Tax Act 1961 Block of Assets WDV Depreciation (incl. 180-day half-year rule!)
 * - Companies Act 2013 Schedule II Depreciation (SLM & WDV, residual value, exact pro-rata days)
 * All automation is strictly optional — standard manual journal/ledger accounting stays untouched.
 */

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export type LoanScheduleMethod = "REDUCING_EMI" | "FLAT_SIMPLE" | "COMPOUND_MONTHLY" | "COMPOUND_QUARTERLY";

export interface LoanScheduleRow {
  installmentNo: number;
  dueDate: string;
  openingBalance: number;
  emi: number;
  interest: number;
  principal: number;
  tds194a: number;
  netInterestPayable: number;
  closingBalance: number;
}

export interface LoanScheduleSummary {
  method: LoanScheduleMethod;
  principal: number;
  annualRatePct: number;
  tenureMonths: number;
  tdsRatePct: number;
  monthlyEmi: number;
  totalInterest: number;
  totalTds: number;
  totalPayable: number;
  rows: LoanScheduleRow[];
}

function todayIstIso(): string {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}

function addMonthsIso(startIso: string, months: number): string {
  const base = /^\d{4}-\d{2}-\d{2}/.test(startIso) ? startIso.slice(0, 10) : todayIstIso();
  const [y, m, d] = base.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1 + months, Math.min(d, 28)));
  return dt.toISOString().slice(0, 10);
}

export function generateLoanSchedule(input: {
  principal: number;
  annualRatePct: number;
  tenureMonths: number;
  startDateIso?: string;
  method?: LoanScheduleMethod;
  tdsRatePct?: number;
}): LoanScheduleSummary {
  const P = Math.max(0, round2(input.principal));
  const rate = Math.max(0, Number(input.annualRatePct) || 0);
  const n = Math.max(1, Math.min(360, Math.round(input.tenureMonths || 12)));
  const method = input.method ?? "REDUCING_EMI";
  const tdsPct = Math.max(0, Math.min(30, Number(input.tdsRatePct) || 0));
  const startIso = input.startDateIso || todayIstIso();

  const monthlyRate = rate / 1200;
  let stdEmi = 0;
  if (method === "REDUCING_EMI") {
    stdEmi =
      monthlyRate > 0
        ? round2((P * monthlyRate * Math.pow(1 + monthlyRate, n)) / (Math.pow(1 + monthlyRate, n) - 1))
        : round2(P / n);
  } else {
    stdEmi = round2(P / n);
  }

  const rows: LoanScheduleRow[] = [];
  let bal = P;
  let totalInterest = 0;
  let totalTds = 0;

  for (let i = 1; i <= n; i++) {
    const dueDate = addMonthsIso(startIso, i);
    const opening = round2(bal);
    let interest = 0;
    let principalPart = 0;
    let emi = stdEmi;

    if (method === "REDUCING_EMI") {
      interest = round2(opening * monthlyRate);
      principalPart = i === n ? opening : round2(Math.min(opening, Math.max(0, stdEmi - interest)));
      emi = round2(principalPart + interest);
    } else if (method === "FLAT_SIMPLE") {
      interest = round2((P * rate) / 1200);
      principalPart = i === n ? opening : round2(Math.min(opening, P / n));
      emi = round2(principalPart + interest);
    } else if (method === "COMPOUND_MONTHLY") {
      interest = round2(opening * monthlyRate);
      principalPart = i === n ? opening : round2(Math.min(opening, P / n));
      emi = round2(principalPart + interest);
    } else {
      // COMPOUND_QUARTERLY — effective monthly rate = (1 + r/4)^(1/3) - 1
      const effMonthly = rate > 0 ? Math.pow(1 + rate / 400, 1 / 3) - 1 : 0;
      interest = round2(opening * effMonthly);
      principalPart = i === n ? opening : round2(Math.min(opening, P / n));
      emi = round2(principalPart + interest);
    }

    const tds194a = tdsPct > 0 ? round2((interest * tdsPct) / 100) : 0;
    const netInterestPayable = round2(interest - tds194a);
    const closing = round2(Math.max(0, opening - principalPart));
    totalInterest = round2(totalInterest + interest);
    totalTds = round2(totalTds + tds194a);
    bal = closing;

    rows.push({
      installmentNo: i,
      dueDate,
      openingBalance: opening,
      emi,
      interest,
      principal: principalPart,
      tds194a,
      netInterestPayable,
      closingBalance: closing,
    });
  }

  return {
    method,
    principal: P,
    annualRatePct: rate,
    tenureMonths: n,
    tdsRatePct: tdsPct,
    monthlyEmi: rows[0]?.emi ?? 0,
    totalInterest,
    totalTds,
    totalPayable: round2(P + totalInterest),
    rows,
  };
}

export interface IncomeTaxAssetBlock {
  code: string;
  label: string;
  defaultRatePct: number;
  category: "BUILDING" | "FURNITURE" | "PLANT_MACHINERY" | "VEHICLES" | "COMPUTERS" | "INTANGIBLE";
  notes: string;
}

/** Standard Blocks of Assets under Income Tax Act, 1961 (Section 32 / Appendix I) */
export const INCOME_TAX_ASSET_BLOCKS: IncomeTaxAssetBlock[] = [
  { code: "IT_BLDG_RES", label: "Building — Residential", defaultRatePct: 5, category: "BUILDING", notes: "Except hotels & boarding houses" },
  { code: "IT_BLDG_COM", label: "Building — Commercial / Office / Factory", defaultRatePct: 10, category: "BUILDING", notes: "General non-residential buildings" },
  { code: "IT_BLDG_TMP", label: "Building — Temporary Erections", defaultRatePct: 40, category: "BUILDING", notes: "Purely temporary / wooden structures" },
  { code: "IT_FURN", label: "Furniture & Fittings (incl. Electrical)", defaultRatePct: 10, category: "FURNITURE", notes: "Office furniture, AC fixtures, lights" },
  { code: "IT_PM_GEN", label: "Plant & Machinery — General", defaultRatePct: 15, category: "PLANT_MACHINERY", notes: "Standard industrial/office machinery" },
  { code: "IT_VEH_CAR", label: "Motor Cars (Non-Commercial)", defaultRatePct: 15, category: "VEHICLES", notes: "Business-use cars (not hired out)" },
  { code: "IT_VEH_COM", label: "Commercial Vehicles (Running on Hire)", defaultRatePct: 30, category: "VEHICLES", notes: "Motor buses, lorries, taxis on hire" },
  { code: "IT_COMP_SW", label: "Computers, Laptops & Computer Software", defaultRatePct: 40, category: "COMPUTERS", notes: "Includes servers, printers, ERP licenses" },
  { code: "IT_RENEW", label: "Renewable Energy / Pollution Control", defaultRatePct: 40, category: "PLANT_MACHINERY", notes: "Solar, wind, air/water control" },
  { code: "IT_INTANG", label: "Intangible Assets (Patents/Trademarks)", defaultRatePct: 25, category: "INTANGIBLE", notes: "Know-how, patents, copyrights, licences" },
];

export type DepreciationFramework = "INCOME_TAX_ACT" | "COMPANIES_ACT_WDV" | "COMPANIES_ACT_SLM";

export interface AssetDepreciationScheduleRow {
  fyLabel: string;
  periodStart: string;
  periodEnd: string;
  openingWdv: number;
  additionFullYear: number;
  additionHalfYear: number;
  disposal: number;
  daysUsed: number;
  effectiveRatePct: number;
  depreciation: number;
  accumulatedDepreciation: number;
  closingWdv: number;
  ruleApplied: string;
}

export function getIndianFyBounds(dateIso: string): { fyStart: string; fyEnd: string; fyLabel: string; fyStartYear: number } {
  const clean = /^\d{4}-\d{2}-\d{2}/.test(dateIso) ? dateIso.slice(0, 10) : todayIstIso();
  const [y, m] = clean.split("-").map(Number);
  const startYr = m >= 4 ? y : y - 1;
  return {
    fyStart: `${startYr}-04-01`,
    fyEnd: `${startYr + 1}-03-31`,
    fyLabel: `FY ${startYr}-${String(startYr + 1).slice(-2)}`,
    fyStartYear: startYr,
  };
}

function diffDaysInclusive(aIso: string, bIso: string): number {
  const a = Date.parse(`${aIso.slice(0, 10)}T00:00:00Z`);
  const b = Date.parse(`${bIso.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b) || b < a) return 0;
  return Math.floor((b - a) / 86400000) + 1;
}

/**
 * Generates multi-year depreciation schedule under either:
 * - Income Tax Act 1961 (Block WDV + 180-day Half-Year rule)
 * - Companies Act 2013 Schedule II (SLM or WDV + residual value % + pro-rata days)
 */
export function computeFixedAssetDepreciationSchedule(input: {
  framework: DepreciationFramework;
  cost: number;
  putToUseDateIso: string;
  blockCode?: string;
  annualRatePct?: number;
  usefulLifeYears?: number;
  residualValuePct?: number;
  disposalValue?: number;
  openingWdvOverride?: number;
  years?: number;
}): AssetDepreciationScheduleRow[] {
  const cost = Math.max(0, round2(input.cost));
  const useDate = /^\d{4}-\d{2}-\d{2}/.test(input.putToUseDateIso)
    ? input.putToUseDateIso.slice(0, 10)
    : todayIstIso();
  const blockMeta = INCOME_TAX_ASSET_BLOCKS.find((b) => b.code === input.blockCode);
  const years = Math.max(1, Math.min(20, Math.round(input.years ?? 5)));
  const disposalFirstYr = Math.max(0, round2(input.disposalValue ?? 0));
  const residualPct = input.framework === "INCOME_TAX_ACT" ? 0 : Math.max(0, Math.min(90, input.residualValuePct ?? 5));
  const residualValue = round2((cost * residualPct) / 100);
  const { fyStartYear } = getIndianFyBounds(useDate);

  let ratePct = Number(input.annualRatePct ?? 0);
  if (ratePct <= 0) {
    if (input.framework === "INCOME_TAX_ACT") {
      ratePct = blockMeta?.defaultRatePct ?? 15;
    } else if (input.usefulLifeYears && input.usefulLifeYears > 0) {
      const n = input.usefulLifeYears;
      if (input.framework === "COMPANIES_ACT_SLM") {
        ratePct = round2(((100 - residualPct) / n));
      } else {
        // WDV formula: r = 1 - (S / C)^(1 / n)
        const sRatio = Math.max(0.01, residualPct / 100);
        ratePct = round2((1 - Math.pow(sRatio, 1 / n)) * 100);
      }
    } else {
      ratePct = input.framework === "COMPANIES_ACT_SLM" ? 9.5 : 25.89;
    }
  }

  const rows: AssetDepreciationScheduleRow[] = [];
  let runningWdv = round2(input.openingWdvOverride ?? 0);
  let accum = 0;

  for (let i = 0; i < years; i++) {
    const startYr = fyStartYear + i;
    const fyStart = `${startYr}-04-01`;
    const fyEnd = `${startYr + 1}-03-31`;
    const fyLabel = `FY ${startYr}-${String(startYr + 1).slice(-2)}`;
    const isFirst = i === 0;
    const totalFyDays = diffDaysInclusive(fyStart, fyEnd); // 365 or 366
    const daysUsed = isFirst ? Math.min(totalFyDays, diffDaysInclusive(useDate < fyStart ? fyStart : useDate, fyEnd)) : totalFyDays;
    const disposal = isFirst ? disposalFirstYr : 0;

    if (input.framework === "INCOME_TAX_ACT") {
      const opening = isFirst ? round2(input.openingWdvOverride ?? 0) : runningWdv;
      const isHalfYear = isFirst && daysUsed < 180;
      const addFull = isFirst && !isHalfYear ? cost : 0;
      const addHalf = isFirst && isHalfYear ? cost : 0;
      // Per Sec 32 IT Act: moneys payable on disposal reduce opening/full-rate block FIRST; only overflow reduces <180d additions.
      const netBaseFull = Math.max(0, round2(opening + addFull - disposal));
      const disposalOverflow = Math.max(0, round2(disposal - (opening + addFull)));
      const netBaseHalf = Math.max(0, round2(addHalf - disposalOverflow));
      const depFull = round2((netBaseFull * ratePct) / 100);
      const depHalf = round2((netBaseHalf * (ratePct / 2)) / 100);
      const dep = round2(depFull + depHalf);
      const totalBlock = Math.max(0, round2(opening + addFull + addHalf - disposal));
      const closing = round2(Math.max(0, totalBlock - dep));
      accum = round2(accum + dep);
      runningWdv = closing;

      rows.push({
        fyLabel,
        periodStart: isFirst && useDate > fyStart ? useDate : fyStart,
        periodEnd: fyEnd,
        openingWdv: opening,
        additionFullYear: addFull,
        additionHalfYear: addHalf,
        disposal,
        daysUsed,
        effectiveRatePct: isHalfYear && opening === 0 ? round2(ratePct / 2) : ratePct,
        depreciation: dep,
        accumulatedDepreciation: accum,
        closingWdv: closing,
        ruleApplied: isHalfYear
          ? `Sec 32 IT Act: <180d (${daysUsed}d) → Half Rate ${(ratePct / 2).toFixed(2)}%`
          : `Sec 32 IT Act: Block WDV @ ${ratePct.toFixed(2)}%`,
      });
    } else if (input.framework === "COMPANIES_ACT_SLM") {
      const opening = isFirst ? cost : runningWdv;
      const depreciableBase = Math.max(0, round2(cost - residualValue));
      const rawAnnual = round2((cost * ratePct) / 100);
      const proRata = round2((rawAnnual * daysUsed) / totalFyDays);
      const netOpeningSlm = Math.max(0, round2(opening - disposal));
      const maxAllowable = Math.max(0, round2(netOpeningSlm - residualValue));
      const dep = round2(Math.min(proRata, maxAllowable, depreciableBase));
      const closing = round2(Math.max(Math.min(residualValue, netOpeningSlm), netOpeningSlm - dep));
      accum = round2(accum + dep);
      runningWdv = closing;

      rows.push({
        fyLabel,
        periodStart: isFirst && useDate > fyStart ? useDate : fyStart,
        periodEnd: fyEnd,
        openingWdv: opening,
        additionFullYear: isFirst ? cost : 0,
        additionHalfYear: 0,
        disposal,
        daysUsed,
        effectiveRatePct: ratePct,
        depreciation: dep,
        accumulatedDepreciation: accum,
        closingWdv: closing,
        ruleApplied: `Sch II Co. Act SLM @ ${ratePct.toFixed(2)}% (${daysUsed}/${totalFyDays}d, Res ${residualPct}%)`,
      });
    } else {
      // COMPANIES_ACT_WDV
      const opening = isFirst ? cost : runningWdv;
      const base = Math.max(0, round2(opening - disposal));
      const rawAnnual = round2((base * ratePct) / 100);
      const proRata = round2((rawAnnual * daysUsed) / totalFyDays);
      const maxAllowable = Math.max(0, round2(base - residualValue));
      const dep = round2(Math.min(proRata, maxAllowable));
      const closing = round2(Math.max(Math.min(residualValue, base), base - dep));
      accum = round2(accum + dep);
      runningWdv = closing;

      rows.push({
        fyLabel,
        periodStart: isFirst && useDate > fyStart ? useDate : fyStart,
        periodEnd: fyEnd,
        openingWdv: opening,
        additionFullYear: isFirst ? cost : 0,
        additionHalfYear: 0,
        disposal,
        daysUsed,
        effectiveRatePct: ratePct,
        depreciation: dep,
        accumulatedDepreciation: accum,
        closingWdv: closing,
        ruleApplied: `Sch II Co. Act WDV @ ${ratePct.toFixed(2)}% (${daysUsed}/${totalFyDays}d, Res ${residualPct}%)`,
      });
    }
  }

  return rows;
}
