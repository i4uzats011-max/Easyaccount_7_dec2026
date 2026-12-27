export interface PrepaidPeriodBucket {
  fyLabel: string;
  fyStart: string; // YYYY-MM-DD
  fyEnd: string;   // YYYY-MM-DD
  fromDate: string;
  toDate: string;
  days: number;
  amount: number;
  isCurrentFy: boolean;
}

export interface PrepaidExpenseSplitResult {
  valid: boolean;
  needsSplit: boolean;
  serviceFromDate: string;
  serviceToDate: string;
  totalDays: number;
  taxableAmount: number;
  currentFyEnd: string;
  currentFyAmount: number;
  prepaidTotal: number;
  buckets: PrepaidPeriodBucket[];
  futureAmortizations: PrepaidPeriodBucket[];
  summary: string;
}

function parseUtcDate(iso: string): Date | null {
  if (!/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(iso)) return null;
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) return null;
  return d;
}

function toIsoUtc(d: Date): string {
  return d.toISOString().slice(0, 10);
}

function diffDaysInclusive(start: Date, end: Date): number {
  const ms = end.getTime() - start.getTime();
  return Math.max(0, Math.floor(ms / 86_400_000) + 1);
}

function round2(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

function getIndianFyBounds(d: Date): { fyLabel: string; fyStart: Date; fyEnd: Date } {
  const yr = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  return {
    fyLabel: `FY ${yr}-${String((yr + 1) % 100).padStart(2, "0")}`,
    fyStart: new Date(Date.UTC(yr, 3, 1)),
    fyEnd: new Date(Date.UTC(yr + 1, 2, 31)),
  };
}

/**
 * Splits a service bill's taxable amount across Indian Financial Years (Apr 1 - Mar 31)
 * strictly following the Matching Concept (AS / Ind AS):
 * - Portion relating to the current FY hits Profit & Loss in the invoice year.
 * - Portion relating to subsequent FY(s) is capitalized as Prepaid Expense (Current Asset)
 *   and amortized into P&L on each future FY's start date (YYYY-04-01).
 * - GST Input Tax Credit (ITC) is NOT deferred; only the taxable expense base splits.
 */
export function computePrepaidExpenseSplit(params: {
  serviceFromDate: string;
  serviceToDate: string;
  taxableAmount: number;
  currentFyEnd?: string;
  postingDate?: string;
}): PrepaidExpenseSplitResult {
  const start = parseUtcDate(params.serviceFromDate);
  const end = parseUtcDate(params.serviceToDate);
  const taxable = round2(Math.max(0, Number(params.taxableAmount || 0)));

  const postingRef =
    parseUtcDate(params.postingDate || params.serviceFromDate) || new Date(Date.now() + 330 * 60_000);
  const inferredFy = getIndianFyBounds(postingRef);
  const currentFyEndDate = parseUtcDate(params.currentFyEnd || "") || inferredFy.fyEnd;
  const currentFyEndIso = toIsoUtc(currentFyEndDate);

  if (!start || !end || end.getTime() < start.getTime() || taxable <= 0) {
    return {
      valid: false,
      needsSplit: false,
      serviceFromDate: params.serviceFromDate,
      serviceToDate: params.serviceToDate,
      totalDays: 0,
      taxableAmount: taxable,
      currentFyEnd: currentFyEndIso,
      currentFyAmount: taxable,
      prepaidTotal: 0,
      buckets: [],
      futureAmortizations: [],
      summary: "",
    };
  }

  const totalDays = diffDaysInclusive(start, end);
  if (totalDays <= 0) {
    return {
      valid: false,
      needsSplit: false,
      serviceFromDate: params.serviceFromDate,
      serviceToDate: params.serviceToDate,
      totalDays: 0,
      taxableAmount: taxable,
      currentFyEnd: currentFyEndIso,
      currentFyAmount: taxable,
      prepaidTotal: 0,
      buckets: [],
      futureAmortizations: [],
      summary: "",
    };
  }

  const rawBuckets: Array<{
    fyLabel: string;
    fyStart: string;
    fyEnd: string;
    fromDate: string;
    toDate: string;
    days: number;
    isCurrentFy: boolean;
  }> = [];

  let cursor = new Date(start.getTime());
  let safety = 0;
  while (cursor.getTime() <= end.getTime() && safety < 50) {
    safety++;
    const fy = getIndianFyBounds(cursor);
    const fyCap =
      cursor.getTime() <= currentFyEndDate.getTime() && fy.fyEnd.getTime() > currentFyEndDate.getTime()
        ? currentFyEndDate
        : fy.fyEnd;
    const sliceEnd = fyCap.getTime() < end.getTime() ? fyCap : end;
    const isCurrentFy = sliceEnd.getTime() <= currentFyEndDate.getTime();
    rawBuckets.push({
      fyLabel: fy.fyLabel,
      fyStart: toIsoUtc(fy.fyStart),
      fyEnd: toIsoUtc(fy.fyEnd),
      fromDate: toIsoUtc(cursor),
      toDate: toIsoUtc(sliceEnd),
      days: diffDaysInclusive(cursor, sliceEnd),
      isCurrentFy,
    });
    const nextDay = new Date(sliceEnd.getTime() + 86_400_000);
    cursor = nextDay;
  }

  // Merge any pre-cutoff buckets into current FY recognition; future buckets remain Prepaid Amortization
  let runningAllocated = 0;
  const buckets: PrepaidPeriodBucket[] = rawBuckets.map((b, idx) => {
    const isLast = idx === rawBuckets.length - 1;
    const amt = isLast
      ? round2(Math.max(0, taxable - runningAllocated))
      : round2((taxable * b.days) / totalDays);
    runningAllocated = round2(runningAllocated + amt);
    return { ...b, amount: amt };
  });

  const currentFyAmount = round2(
    buckets.filter((b) => b.isCurrentFy).reduce((s, b) => s + b.amount, 0)
  );
  const futureAmortizations = buckets.filter((b) => !b.isCurrentFy && b.amount > 0);
  const prepaidTotal = round2(futureAmortizations.reduce((s, b) => s + b.amount, 0));
  const needsSplit = prepaidTotal > 0.01;

  const summary = needsSplit
    ? `Total ${totalDays}d: ₹${currentFyAmount.toLocaleString("en-IN", { minimumFractionDigits: 2 })} in Current FY P&L · ₹${prepaidTotal.toLocaleString("en-IN", { minimumFractionDigits: 2 })} to Prepaid Expense (Asset) -> amortized across ${futureAmortizations.map((f) => `${f.fyLabel} (₹${f.amount.toLocaleString("en-IN", { minimumFractionDigits: 2 })}, ${f.days}d)`).join(", ")}`
    : `All ${totalDays}d fall within Current FY (ended ${currentFyEndIso}) — 100% ₹${taxable.toLocaleString("en-IN", { minimumFractionDigits: 2 })} recorded in P&L.`;

  return {
    valid: true,
    needsSplit,
    serviceFromDate: params.serviceFromDate,
    serviceToDate: params.serviceToDate,
    totalDays,
    taxableAmount: taxable,
    currentFyEnd: currentFyEndIso,
    currentFyAmount,
    prepaidTotal,
    buckets,
    futureAmortizations,
    summary,
  };
}
