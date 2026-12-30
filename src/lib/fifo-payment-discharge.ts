export interface FifoLedgerInputEntry {
  voucherId: string;
  entityId?: string;
  entityName?: string;
  companyCode?: string;
  voucherNumber: string;
  voucherType: string;
  postingDate: string; // YYYY-MM-DD
  supplierInvoiceNo?: string;
  supplierInvoiceDate?: string;
  partyName?: string;
  partyGstin?: string;
  debit: number;
  credit: number;
  gstAmount?: number;
  cgstAmount?: number;
  sgstAmount?: number;
  igstAmount?: number;
  isImport?: boolean;
  isRcm?: boolean;
  isEligibleForItc?: boolean;
  isItcReversed?: boolean;
}

export interface FifoBillDischargeRow {
  voucherId: string;
  entityId: string;
  entityName: string;
  companyCode: string;
  voucherNumber: string;
  postingDate: string;
  effectiveBillDate: string;
  supplierInvoiceNo: string;
  partyName: string;
  partyGstin: string;
  billAmount: number;
  paidFifo: number;
  unpaidFifo: number;
  daysOld: number;
  daysOverdue180: number;
  isOver180Days: boolean;
  isDomesticGstItc: boolean;
  gstAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  itcAtRisk: number;
}

export interface FifoDischargeSummary {
  asOfDate: string;
  totalPurchased: number;
  totalPaidPool: number;
  totalPaidMatched: number;
  totalAdvanceRemaining: number;
  totalUnpaidFifo: number;
  overdue180BillsCount: number;
  overdue180Amount: number;
  itcAtRisk180: number;
  byVoucherId: Record<string, FifoBillDischargeRow>;
  unpaidBills: FifoBillDischargeRow[];
  overdue180Bills: FifoBillDischargeRow[];
}

function parseIsoDayMs(iso: string): number {
  const m = String(iso || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function todayIstIso(): string {
  const d = new Date(Date.now() + 5.5 * 3600 * 1000);
  return d.toISOString().slice(0, 10);
}

/**
 * Pure chronological FIFO payment discharge engine (PAN-wide or party-wide).
 * - PURCHASE bills (credit side of Sundry Creditor / billAmount) are ordered oldest-first by bill date.
 * - PAYMENT / DEBIT_NOTE / BANK / JOURNAL debit entries form a FIFO settlement pool
 *   (optionally seeded with an opening debit advance).
 * - Computes exact unpaid balance, bill age in days, Rule 37 / CGST Sec 16(2) >180-day flag,
 *   and proportional domestic ITC at risk.
 */
export function computeFifoPurchaseDischarge(
  entries: FifoLedgerInputEntry[],
  opts?: { asOfDate?: string; openingDebitAdvance?: number; isOverseasParty?: boolean }
): FifoDischargeSummary {
  const asOfDate = opts?.asOfDate && /^\d{4}-\d{2}-\d{2}/.test(opts.asOfDate) ? opts.asOfDate.slice(0, 10) : todayIstIso();
  const asOfMs = parseIsoDayMs(asOfDate);

  const sorted = [...entries].sort((a, b) => {
    const da = a.supplierInvoiceDate && /^\d{4}-\d{2}-\d{2}/.test(a.supplierInvoiceDate) ? a.supplierInvoiceDate.slice(0, 10) : a.postingDate.slice(0, 10);
    const db = b.supplierInvoiceDate && /^\d{4}-\d{2}-\d{2}/.test(b.supplierInvoiceDate) ? b.supplierInvoiceDate.slice(0, 10) : b.postingDate.slice(0, 10);
    if (da !== db) return da.localeCompare(db);
    if (a.postingDate !== b.postingDate) return a.postingDate.localeCompare(b.postingDate);
    return a.voucherNumber.localeCompare(b.voucherNumber);
  });

  const bills: FifoLedgerInputEntry[] = [];
  let totalPaidPool = Math.max(0, Number(opts?.openingDebitAdvance || 0));

  for (const e of sorted) {
    const vt = String(e.voucherType || "").toUpperCase();
    const dr = Number(e.debit || 0);
    const cr = Number(e.credit || 0);
    if (vt === "PURCHASE") {
      const amt = cr > 0.01 ? cr : dr > 0.01 ? dr : 0;
      if (amt > 0.01) bills.push(e);
    } else if (
      dr > 0.01 &&
      (vt === "PAYMENT" || vt === "DEBIT_NOTE" || vt === "BANK" || vt === "JOURNAL" || vt === "CONTRA" || vt === "CASH_PAYMENT")
    ) {
      totalPaidPool += dr;
    }
  }

  totalPaidPool = Number(totalPaidPool.toFixed(2));
  let remainingPool = totalPaidPool;
  let totalPurchased = 0;
  let totalPaidMatched = 0;
  let totalUnpaidFifo = 0;
  let overdue180Amount = 0;
  let overdue180BillsCount = 0;
  let itcAtRisk180 = 0;

  const byVoucherId: Record<string, FifoBillDischargeRow> = {};
  const unpaidBills: FifoBillDischargeRow[] = [];
  const overdue180Bills: FifoBillDischargeRow[] = [];

  for (const b of bills) {
    const cr = Number(b.credit || 0);
    const dr = Number(b.debit || 0);
    const billAmount = Number((cr > 0.01 ? cr : dr).toFixed(2));
    const paidFifo = Number(Math.min(billAmount, Math.max(0, remainingPool)).toFixed(2));
    remainingPool = Number(Math.max(0, remainingPool - paidFifo).toFixed(2));
    const unpaidFifo = Number(Math.max(0, billAmount - paidFifo).toFixed(2));

    const effectiveBillDate =
      b.supplierInvoiceDate && /^\d{4}-\d{2}-\d{2}/.test(b.supplierInvoiceDate)
        ? b.supplierInvoiceDate.slice(0, 10)
        : String(b.postingDate || "").slice(0, 10);
    const billMs = parseIsoDayMs(effectiveBillDate);
    const daysOld = Number.isFinite(billMs) && Number.isFinite(asOfMs) ? Math.max(0, Math.floor((asOfMs - billMs) / 86_400_000)) : 0;
    const isOver180Days = unpaidFifo > 1 && daysOld > 180;
    const daysOverdue180 = isOver180Days ? daysOld - 180 : 0;

    const gstAmount = Math.max(0, Number(b.gstAmount || 0));
    const cgstAmount = Math.max(0, Number(b.cgstAmount || 0));
    const sgstAmount = Math.max(0, Number(b.sgstAmount || 0));
    const igstAmount = Math.max(0, Number(b.igstAmount || 0));
    const isDomesticGstItc =
      !opts?.isOverseasParty &&
      !b.isImport &&
      !b.isRcm &&
      b.isEligibleForItc !== false &&
      !b.isItcReversed &&
      gstAmount > 0.01 &&
      Boolean((b.partyGstin || "").trim());

    // Proportional ITC reversal u/s 16(2) second proviso read with Rule 37
    const unpaidRatio = billAmount > 0 ? unpaidFifo / billAmount : 0;
    const itcAtRisk = isOver180Days && isDomesticGstItc ? Number((gstAmount * unpaidRatio).toFixed(2)) : 0;

    const row: FifoBillDischargeRow = {
      voucherId: b.voucherId,
      entityId: b.entityId || "",
      entityName: b.entityName || "",
      companyCode: b.companyCode || "",
      voucherNumber: b.voucherNumber,
      postingDate: String(b.postingDate || "").slice(0, 10),
      effectiveBillDate,
      supplierInvoiceNo: b.supplierInvoiceNo || "",
      partyName: b.partyName || "",
      partyGstin: (b.partyGstin || "").trim().toUpperCase(),
      billAmount,
      paidFifo,
      unpaidFifo,
      daysOld,
      daysOverdue180,
      isOver180Days,
      isDomesticGstItc,
      gstAmount,
      cgstAmount,
      sgstAmount,
      igstAmount,
      itcAtRisk,
    };

    totalPurchased = Number((totalPurchased + billAmount).toFixed(2));
    totalPaidMatched = Number((totalPaidMatched + paidFifo).toFixed(2));
    totalUnpaidFifo = Number((totalUnpaidFifo + unpaidFifo).toFixed(2));
    if (b.voucherId) byVoucherId[b.voucherId] = row;
    if (unpaidFifo > 1) unpaidBills.push(row);
    if (isOver180Days) {
      overdue180BillsCount += 1;
      overdue180Amount = Number((overdue180Amount + unpaidFifo).toFixed(2));
      itcAtRisk180 = Number((itcAtRisk180 + itcAtRisk).toFixed(2));
      overdue180Bills.push(row);
    }
  }

  return {
    asOfDate,
    totalPurchased,
    totalPaidPool,
    totalPaidMatched,
    totalAdvanceRemaining: remainingPool,
    totalUnpaidFifo,
    overdue180BillsCount,
    overdue180Amount,
    itcAtRisk180,
    byVoucherId,
    unpaidBills,
    overdue180Bills,
  };
}
