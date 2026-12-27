import type { BillAllocation, Entity, Voucher } from "@/db/schema";
import { verifyGstinChecksum } from "./gstin-utils";

export interface TaxLawExceptionItem {
  id: string;
  category: "INCOME_TAX" | "GST_LAW" | "SEC_16_2_180_DAY" | "AUDIT_STD";
  severity: "CRITICAL" | "HIGH" | "MEDIUM";
  section: string;
  voucherNumber: string;
  postingDate: string;
  partyName: string;
  amount: number;
  taxOrRiskAmount: number;
  daysElapsed?: number;
  daysRemaining?: number;
  reason: string;
  remediation: string;
}

export interface Sec16Two180DaySummary {
  totalTrackedPurchaseBills: number;
  within180DaysSafeCount: number;
  approaching151To180Count: number;
  breachedOver180Count: number;
  totalUnpaidOver180Value: number;
  totalItcReversalRiskOver180: number;
  totalItcApproaching151To180: number;
}

export interface ExceptionAuditSummary {
  totalExceptions: number;
  criticalCount: number;
  highCount: number;
  incomeTaxRiskCount: number;
  incomeTaxExposureInr: number;
  gstComplianceRiskCount: number;
  gst180DayBreachedCount: number;
  gst180DayApproachingCount: number;
  itcReversalRisk180DaysInr: number;
  tdsShortfallCount: number;
  sec16Summary: Sec16Two180DaySummary;
}

export interface PartyFifoSettlementSummary {
  partyName: string;
  totalPurchaseBills: number;
  totalPurchaseAmount: number;
  settledByContraSale: number;
  settledByDebitNote: number;
  settledByPayment: number;
  settledByBillAlloc: number;
  unpaidPurchaseAmount: number;
  totalReceiptAmount: number;
  adjustedAgainstReceipt: number;
  unadjustedReceiptAmount: number;
  oldestUnpaidDays: number;
  unpaidBillCount: number;
  breachedOver180Count: number;
  approaching151To180Count: number;
  itcReversalRiskOver180: number;
}

export interface EvaluatedExceptionsBundle {
  incomeTaxExceptions: TaxLawExceptionItem[];
  gstComplianceExceptions: TaxLawExceptionItem[];
  gst180DayPaymentExceptions: TaxLawExceptionItem[];
  partyFifoSummaries: PartyFifoSettlementSummary[];
  exceptionSummary: ExceptionAuditSummary;
  extendedTdsExceptions: Array<{ id: string; voucherNumber: string; partyName: string; amount: number; reason: string }>;
  extendedEwayExceptions: Array<{ id: string; voucherNumber: string; amount: number; reason: string }>;
  extendedGstrExceptions: Array<{ id: string; voucherNumber: string; reason: string }>;
}

function safeParseDateMs(raw?: string | null): number | null {
  if (!raw) return null;
  const trimmed = String(raw).trim();
  if (!trimmed || trimmed === "N/A") return null;
  // Support YYYY-MM-DD, YYYYMMDD, DD-MM-YYYY
  let iso = trimmed;
  if (/^\d{8}$/.test(trimmed)) {
    iso = `${trimmed.slice(0, 4)}-${trimmed.slice(4, 6)}-${trimmed.slice(6, 8)}`;
  } else if (/^\d{2}[-/]\d{2}[-/]\d{4}$/.test(trimmed)) {
    const [d, m, y] = trimmed.split(/[-/]/);
    iso = `${y}-${m}-${d}`;
  }
  const isoM = iso.match(/^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/);
  if (isoM) {
    const y = Number(isoM[1]);
    const mo = Number(isoM[2]);
    const dy = Number(isoM[3]);
    const dt = new Date(Date.UTC(y, mo - 1, dy));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== dy) {
      return null;
    }
    return dt.getTime();
  }
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function toIsoDate(raw: string | null | undefined, fallback: string): string {
  const ms = safeParseDateMs(raw);
  if (ms === null) return fallback;
  return new Date(ms).toISOString().slice(0, 10);
}

function looksLikeCashVoucher(v: Voucher): boolean {
  const text = `${v.voucher_sub_type || ""} ${v.narration || ""} ${v.party_name || ""}`.toLowerCase();
  if (/\b(neft|rtgs|imps|upi|cheque|chq|dd|bank|hdfc|icici|sbi|axis|kotak|pnb|bob|canara|union\s*bank|online|card)\b/.test(text)) {
    return false;
  }
  return /\b(cash|petty cash|by cash|cash paid|cash receipt|cash a\/c)\b/.test(text);
}

function inferTdsRule(v: Voucher): { section: string; ita2025: string; ratePct: number; threshold: number; reason: string } | null {
  const amt = Number(v.taxable_amount || v.total_amount || 0);
  if (amt <= 0 || Number(v.tds_amount || 0) > 0) return null;
  const text = `${v.narration || ""} ${v.party_name || ""} ${v.voucher_sub_type || ""}`.toLowerCase();
  const postDate = String(v.posting_date || "");
  const is2025Act = postDate >= "2026-04-01";
  const isFa2025 = postDate === "" || postDate >= "2025-04-01";
  const jThreshold = isFa2025 ? 50000 : 30000;
  const hThreshold = isFa2025 ? 20000 : 15000;

  if (/\b(rent|lease)\b/.test(text) && amt > 50000) {
    return {
      section: "Sec 194I",
      ita2025: "Sec 393(1) Sl. 2(ii)",
      ratePct: 10,
      threshold: 50000,
      reason: `${is2025Act ? "ITA 2025 Sec 393(1) / 194I" : "Sec 194I"}: Rent > ₹50,000/mo without TDS (10% / 2%)`,
    };
  }
  if (
    /\b(partner\s*(?:remuneration|salary|bonus|commission|interest)|(?:remuneration|salary|commission|bonus)\s+to\s+partner|interest\s+on\s+partner(?:'s)?\s+capital|partner(?:'s)?\s+capital\s+interest)\b/.test(text) &&
    amt > 20000 &&
    postDate >= "2025-04-01"
  ) {
    return {
      section: "Sec 194T",
      ita2025: "Sec 393(1) / 194T",
      ratePct: 10,
      threshold: 20000,
      reason: `${is2025Act ? "ITA 2025 Sec 393(1) / 194T" : "Sec 194T"}: Partner remuneration/interest > ₹20,000 without 10% TDS`,
    };
  }
  // Sec 194J(1)(ba): Director remuneration / sitting fees have ₹0 threshold
  if (/\b(director(?:'s)?\s*(?:fee|fees|remuneration|sitting\s*fee|sitting\s*fees)|sitting\s*fee|sitting\s*fees)\b/.test(text) && amt > 0) {
    return {
      section: "Sec 194J(ba)",
      ita2025: "Sec 393(1) Sl. 6(iii) [Dir]",
      ratePct: 10,
      threshold: 0,
      reason: `${is2025Act ? "ITA 2025 Sec 393(1) / 194J(ba)" : "Sec 194J(1)(ba)"}: Director/Sitting fee attracts 10% TDS with ₹0 threshold`,
    };
  }
  if (/\b(consulting|professional|audit|legal|advocate|architect|technical|software|ca fees|royalty)\b/.test(text) && amt > jThreshold) {
    return {
      section: "Sec 194J",
      ita2025: "Sec 393(1) Sl. 6(iii)",
      ratePct: 10,
      threshold: jThreshold,
      reason: `${is2025Act ? "ITA 2025 Sec 393(1) / 194J" : "Sec 194J"}: Professional/Technical/Director fee > ₹${jThreshold.toLocaleString("en-IN")} without TDS (10%/2%)`,
    };
  }
  if (/\b(commission|brokerage|incentive)\b/.test(text) && amt > hThreshold) {
    const hRate = postDate === "" || postDate >= "2024-10-01" ? 2 : 5;
    return {
      section: "Sec 194H",
      ita2025: "Sec 393(1) Sl. 1(ii)",
      ratePct: hRate,
      threshold: hThreshold,
      reason: `${is2025Act ? "ITA 2025 Sec 393(1) / 194H" : "Sec 194H"}: Commission/Brokerage > ₹${hThreshold.toLocaleString("en-IN")} without TDS (${hRate}%)`,
    };
  }
  if (/\b(contractor|freight|cha\b|clearing|forwarding|transportation|transport|job work|labour|catering|subcontract)\b/.test(text) && amt > 30000) {
    return {
      section: "Sec 194C",
      ita2025: "Sec 393(1) Sl. 6(i)",
      ratePct: 2,
      threshold: 30000,
      reason: `${is2025Act ? "ITA 2025 Sec 393(1) / 194C" : "Sec 194C"}: Contractual/GTA/CHA freight > ₹30,000 single bill without TDS (1%/2%)`,
    };
  }
  if (v.voucher_type === "PURCHASE" && amt > 5000000 && !v.is_import) {
    return {
      section: "Sec 194Q",
      ita2025: "Sec 393(1) Goods",
      ratePct: 0.1,
      threshold: 5000000,
      reason: `${is2025Act ? "ITA 2025 Sec 393(1) / 194Q" : "Sec 194Q"}: Goods Purchase > ₹50L without 0.1% TDS review`,
    };
  }
  return null;
}

/**
 * Evaluates comprehensive Indian Income Tax Act 1961, CGST Act 2017, and Sec 16(2) Rule 37 (180-day payment)
 * statutory audit exceptions across posted and open vouchers.
 */
export function evaluateStatutoryTaxAnd180DayExceptions(input: {
  postedVouchers: Voucher[];
  allVouchers: Voucher[];
  entityMap: Map<string, Entity>;
  billRows: BillAllocation[];
  asOfDate?: string;
}): EvaluatedExceptionsBundle {
  const { postedVouchers, allVouchers, entityMap, billRows } = input;
  const asOfIso = toIsoDate(input.asOfDate, new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10));
  const asOfMs = safeParseDateMs(asOfIso) ?? Date.now();

  const incomeTaxAll: TaxLawExceptionItem[] = [];
  const gstComplianceAll: TaxLawExceptionItem[] = [];
  const gst180DayAll: TaxLawExceptionItem[] = [];

  // Map settled bill allocations per voucher_id and per (entity_id::party_name::bill_name)
  const billSettledByVoucherId = new Map<string, number>();
  const drAgstAllocByVoucherId = new Map<string, number>();
  const billNetMap = new Map<string, { dr: number; cr: number; hasSettlement: boolean }>();
  for (const b of billRows) {
    const k = `${b.entity_id}::${(b.party_name || "").trim().toLowerCase()}::${(b.bill_name || "").trim().toLowerCase()}`;
    const cur = billNetMap.get(k) ?? { dr: 0, cr: 0, hasSettlement: false };
    const amt = Math.abs(Number(b.amount || 0));
    if (b.dr_cr === "DR") cur.dr += amt;
    else cur.cr += amt;
    if (cur.dr > 0 && cur.cr > 0) cur.hasSettlement = true;
    billNetMap.set(k, cur);

    if (b.dr_cr === "DR" && amt > 0) {
      billSettledByVoucherId.set(b.voucher_id, (billSettledByVoucherId.get(b.voucher_id) ?? 0) + amt);
      if ((b.bill_type || "").trim().toLowerCase() === "agst ref") {
        drAgstAllocByVoucherId.set(b.voucher_id, (drAgstAllocByVoucherId.get(b.voucher_id) ?? 0) + amt);
      }
    }
  }

  // Pre-compute Purchase-First FIFO Settlement per party:
  // Rule: SALES + DEBIT_NOTE + PAYMENT settle oldest PURCHASE/EXPENSE bills FIRST (for CGST Sec 16(2) 180-day compliance);
  //       any remaining debit offsets RECEIPT entries taken from the same party AFTER purchases are cleared.
  //       Unpaid Purchase bills remain visible in the Exception Report even when a Receipt exists.
  const partyVouchers = new Map<string, { displayName: string; list: Voucher[] }>();
  for (const v of postedVouchers) {
    const rawParty = (v.party_name || "").trim();
    if (!rawParty) continue;
    const pKey = `${v.entity_id}::${rawParty.toLowerCase()}`;
    const bucket = partyVouchers.get(pKey) ?? { displayName: rawParty, list: [] };
    bucket.list.push(v);
    partyVouchers.set(pKey, bucket);
  }

  const fifoPaidByVoucherId = new Map<string, { total: number; bySale: number; byDn: number; byPay: number; byAlloc: number }>();
  const partyFifoSummaries: PartyFifoSettlementSummary[] = [];

  for (const [, bucket] of partyVouchers) {
    const sorted = [...bucket.list].sort((a, b) => {
      const da = toIsoDate(a.supplier_invoice_date || a.posting_date, a.posting_date);
      const db = toIsoDate(b.supplier_invoice_date || b.posting_date, b.posting_date);
      return da.localeCompare(db) || String(a.voucher_number || "").localeCompare(String(b.voucher_number || ""));
    });

    const purchases = sorted.filter((v) => v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE");
    if (purchases.length === 0) continue;

    const isBankReceipt = (v: Voucher) =>
      v.voucher_type === "BANK" &&
      /\b(receipt|recd|received|deposit|neft[-\s]?cr|rtgs[-\s]?cr|imps[-\s]?cr|upi[-\s]?cr|inward|credit)\b/i.test(
        `${v.voucher_sub_type || ""} ${v.narration || ""}`
      );
    const receipts = sorted.filter((v) => v.voucher_type === "RECEIPT" || isBankReceipt(v));
    let poolSale = sorted
      .filter((v) => v.voucher_type === "SALES")
      .reduce((s, v) => s + Math.max(0, Number(v.total_amount || 0)), 0);
    // Exclude amounts already explicitly allocated via "Agst Ref" so one payment/DN never settles two bills
    let poolDn = sorted
      .filter((v) => v.voucher_type === "DEBIT_NOTE")
      .reduce((s, v) => s + Math.max(0, Number(v.total_amount || 0) - (drAgstAllocByVoucherId.get(v.id) ?? 0)), 0);
    let poolPay = sorted
      .filter((v) => v.voucher_type === "PAYMENT" || (v.voucher_type === "BANK" && !isBankReceipt(v)))
      .reduce((s, v) => s + Math.max(0, Number(v.total_amount || 0) - (drAgstAllocByVoucherId.get(v.id) ?? 0)), 0);
    // Also deduct purchase paid_amount / PAID status not already backed by bill_allocations from unallocated pool
    let unbackedExplicitPaid = 0;
    for (const pv of purchases) {
      const tot = Math.max(0, Number(pv.total_amount || 0));
      const bKey = `${pv.entity_id}::${(pv.party_name || "").trim().toLowerCase()}::${(pv.supplier_invoice_no || pv.voucher_number || "").trim().toLowerCase()}`;
      const billEntry = billNetMap.get(bKey);
      const explicitAlloc = billEntry?.hasSettlement
        ? Math.min(billEntry.dr, billEntry.cr)
        : billSettledByVoucherId.get(pv.id) ?? 0;
      const explicitPaid = pv.payment_status === "PAID" ? tot : Math.min(tot, Math.max(Number(pv.paid_amount || 0), explicitAlloc));
      if (explicitPaid > explicitAlloc) {
        unbackedExplicitPaid += explicitPaid - explicitAlloc;
      }
    }
    if (unbackedExplicitPaid > 0) {
      const deductPay = Math.min(poolPay, unbackedExplicitPaid);
      poolPay -= deductPay;
      unbackedExplicitPaid -= deductPay;
      if (unbackedExplicitPaid > 0) {
        poolDn = Math.max(0, poolDn - unbackedExplicitPaid);
      }
    }

    let totalPurchaseAmount = 0;
    let settledByContraSale = 0;
    let settledByDebitNote = 0;
    let settledByPayment = 0;
    let settledByBillAlloc = 0;
    let unpaidPurchaseAmount = 0;
    let oldestUnpaidDays = 0;
    let unpaidBillCount = 0;
    let breachedOver180Count = 0;
    let approaching151To180Count = 0;
    let itcReversalRiskOver180 = 0;

    for (const pv of purchases) {
      const tot = Math.max(0, Number(pv.total_amount || 0));
      totalPurchaseAmount += tot;
      const bKey = `${pv.entity_id}::${(pv.party_name || "").trim().toLowerCase()}::${(pv.supplier_invoice_no || pv.voucher_number || "").trim().toLowerCase()}`;
      const billEntry = billNetMap.get(bKey);
      const explicitAlloc = billEntry?.hasSettlement
        ? Math.min(billEntry.dr, billEntry.cr)
        : billSettledByVoucherId.get(pv.id) ?? 0;
      const explicitPaid = pv.payment_status === "PAID" ? tot : Math.min(tot, Math.max(Number(pv.paid_amount || 0), explicitAlloc));

      let rem = Math.max(0, tot - explicitPaid);
      let usedSale = 0;
      let usedDn = 0;
      let usedPay = 0;

      if (rem > 0 && poolSale > 0) {
        usedSale = Math.min(rem, poolSale);
        poolSale -= usedSale;
        rem -= usedSale;
      }
      if (rem > 0 && poolDn > 0) {
        usedDn = Math.min(rem, poolDn);
        poolDn -= usedDn;
        rem -= usedDn;
      }
      if (rem > 0 && poolPay > 0) {
        usedPay = Math.min(rem, poolPay);
        poolPay -= usedPay;
        rem -= usedPay;
      }

      const settledTotal = Number((explicitPaid + usedSale + usedDn + usedPay).toFixed(2));
      fifoPaidByVoucherId.set(pv.id, {
        total: settledTotal,
        bySale: Number(usedSale.toFixed(2)),
        byDn: Number(usedDn.toFixed(2)),
        byPay: Number(usedPay.toFixed(2)),
        byAlloc: Number(explicitPaid.toFixed(2)),
      });

      settledByBillAlloc += explicitPaid;
      settledByContraSale += usedSale;
      settledByDebitNote += usedDn;
      settledByPayment += usedPay;

      const unpaid = Number(Math.max(0, tot - settledTotal).toFixed(2));
      if (unpaid > 0.01) {
        unpaidPurchaseAmount += unpaid;
        unpaidBillCount += 1;
        const invMs = safeParseDateMs(toIsoDate(pv.supplier_invoice_date || pv.posting_date, pv.posting_date));
        const dElapsed = invMs !== null ? Math.max(0, Math.floor((asOfMs - invMs) / 86400000)) : 0;
        if (dElapsed > oldestUnpaidDays) oldestUnpaidDays = dElapsed;
        const hasItc = Number(pv.gst_amount || 0) > 0 && !pv.is_import && !pv.is_rcm;
        const propItc = hasItc ? (Number(pv.gst_amount || 0) * unpaid) / Math.max(tot, 1) : 0;
        if (dElapsed > 180) {
          breachedOver180Count += 1;
          itcReversalRiskOver180 += propItc;
        } else if (dElapsed >= 151) {
          approaching151To180Count += 1;
        }
      }
    }

    const totalReceiptAmount = receipts.reduce((s, r) => s + Math.max(0, Number(r.total_amount || 0)), 0);
    const leftoverDebit = poolSale + poolDn + poolPay;
    const adjustedAgainstReceipt = Math.min(totalReceiptAmount, leftoverDebit);
    const unadjustedReceiptAmount = Math.max(0, totalReceiptAmount - adjustedAgainstReceipt);

    if (unpaidPurchaseAmount > 0.01 || unadjustedReceiptAmount > 0.01) {
      partyFifoSummaries.push({
        partyName: bucket.displayName,
        totalPurchaseBills: purchases.length,
        totalPurchaseAmount: Number(totalPurchaseAmount.toFixed(2)),
        settledByContraSale: Number(settledByContraSale.toFixed(2)),
        settledByDebitNote: Number(settledByDebitNote.toFixed(2)),
        settledByPayment: Number(settledByPayment.toFixed(2)),
        settledByBillAlloc: Number(settledByBillAlloc.toFixed(2)),
        unpaidPurchaseAmount: Number(unpaidPurchaseAmount.toFixed(2)),
        totalReceiptAmount: Number(totalReceiptAmount.toFixed(2)),
        adjustedAgainstReceipt: Number(adjustedAgainstReceipt.toFixed(2)),
        unadjustedReceiptAmount: Number(unadjustedReceiptAmount.toFixed(2)),
        oldestUnpaidDays,
        unpaidBillCount,
        breachedOver180Count,
        approaching151To180Count,
        itcReversalRiskOver180: Number(itcReversalRiskOver180.toFixed(2)),
      });
    }
  }
  partyFifoSummaries.sort(
    (a, b) =>
      b.breachedOver180Count - a.breachedOver180Count ||
      b.oldestUnpaidDays - a.oldestUnpaidDays ||
      b.unpaidPurchaseAmount - a.unpaidPurchaseAmount
  );

  // Track duplicates across purchases (party + supplier bill no + taxable amt)
  // AND track Sec 194C aggregate > ₹1,00,000 per contractor per Indian FY (catches split-bill evasion!)
  const seenPurch = new Map<string, string>();
  const contractor194cFyTotals = new Map<
    string,
    {
      partyName: string;
      fy: string;
      totalTaxable: number;
      billCount: number;
      alreadyFlaggedIds: Set<string>;
      latestVoucher: Voucher;
    }
  >();
  const contractorRe = /\b(contractor|freight|cha\b|clearing|forwarding|transportation|transport|job work|labour|catering|subcontract)\b/i;
  let msme43bhCount = 0;
  const sec16Summary: Sec16Two180DaySummary = {
    totalTrackedPurchaseBills: 0,
    within180DaysSafeCount: 0,
    approaching151To180Count: 0,
    breachedOver180Count: 0,
    totalUnpaidOver180Value: 0,
    totalItcReversalRiskOver180: 0,
    totalItcApproaching151To180: 0,
  };

  for (const v of postedVouchers) {
    const ent = entityMap.get(v.entity_id);
    const isGstEntity = Boolean(ent?.is_gst_registered);
    const totalAmt = Number(v.total_amount || 0);
    const taxableAmt = Number(v.taxable_amount || totalAmt);
    const gstAmt = Number(v.gst_amount || 0);
    const isCash = looksLikeCashVoucher(v);
    const pName = v.party_name || "Counterparty";

    // ---------------- 1. INCOME TAX LAW EXCEPTIONS ----------------
    const isGoodsCarriageFreight = /\b(gta|goods\s*carriage|transport|freight|lorry|truck\s*hire|bilty)\b/i.test(
      `${v.narration || ""} ${v.party_name || ""}`
    );
    const cashLimit40a3 = isGoodsCarriageFreight ? 35000 : 10000;
    if (isCash && (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE" || v.voucher_type === "PAYMENT") && totalAmt > cashLimit40a3) {
      const is2025Act = String(v.posting_date || "") >= "2026-04-01";
      incomeTaxAll.push({
        id: `it-40a3-${v.id}`,
        category: "INCOME_TAX",
        severity: "CRITICAL",
        section: is2025Act ? "Sec 36(4) ITA 2025 [40A(3)]" : "Sec 40A(3) IT Act",
        voucherNumber: v.voucher_number,
        postingDate: v.posting_date,
        partyName: pName,
        amount: totalAmt,
        taxOrRiskAmount: totalAmt,
        reason: `Cash expenditure ₹${totalAmt.toLocaleString("en-IN")} exceeds ₹${cashLimit40a3.toLocaleString("en-IN")}/day statutory ceiling${isGoodsCarriageFreight ? " (goods carriage limit)" : ""}.`,
        remediation: "100% expenditure disallowance in Tax Audit Form 3CD Clause 21(d). Switch payment to NEFT/RTGS/UPI.",
      });
    }

    if (isCash && (v.voucher_type === "SALES" || v.voucher_type === "RECEIPT") && totalAmt >= 200000) {
      incomeTaxAll.push({
        id: `it-269st-${v.id}`,
        category: "INCOME_TAX",
        severity: "CRITICAL",
        section: "Sec 269ST / 271DA IT Act",
        voucherNumber: v.voucher_number,
        postingDate: v.posting_date,
        partyName: pName,
        amount: totalAmt,
        taxOrRiskAmount: totalAmt,
        reason: `Cash ${v.voucher_type === "SALES" ? "sale" : "receipt"} ₹${totalAmt.toLocaleString("en-IN")} is >= ₹2,00,000 limit.`,
        remediation: "Attracts 100% penalty u/s 271DA. Reconcile bank transfer trail immediately.",
      });
    }

    // Sec 269SS / 269T: Cash loan or deposit acceptance/repayment >= ₹20,000 (100% penalty u/s 271D / 271E)
    const isLoanOrDeposit = /\b(loan|unsecured loan|inter[- ]?corporate deposit|\bicd\b|deposit received|deposit repaid|advance loan)\b/i.test(
      `${v.narration || ""} ${v.voucher_sub_type || ""}`
    );
    if (isCash && isLoanOrDeposit && totalAmt >= 20000 && (v.voucher_type === "RECEIPT" || v.voucher_type === "PAYMENT")) {
      const isAcceptance = v.voucher_type === "RECEIPT";
      const is2025Act = String(v.posting_date || "") >= "2026-04-01";
      incomeTaxAll.push({
        id: `it-${isAcceptance ? "269ss" : "269t"}-${v.id}`,
        category: "INCOME_TAX",
        severity: "CRITICAL",
        section: isAcceptance
          ? is2025Act
            ? "Sec 185 ITA 2025 [269SS]"
            : "Sec 269SS / 271D IT Act"
          : is2025Act
            ? "Sec 186 ITA 2025 [269T]"
            : "Sec 269T / 271E IT Act",
        voucherNumber: v.voucher_number,
        postingDate: v.posting_date,
        partyName: pName,
        amount: totalAmt,
        taxOrRiskAmount: totalAmt,
        reason: `Cash ${isAcceptance ? "loan/deposit accepted" : "loan/deposit repaid"} ₹${totalAmt.toLocaleString("en-IN")} >= ₹20,000 statutory limit.`,
        remediation: `100% penalty u/s ${isAcceptance ? "271D" : "271E"} & Form 3CD Clause 31 reporting. Route strictly via account-payee bank mode.`,
      });
    }

    const isTdsReviewableJournal =
      v.voucher_type === "JOURNAL" &&
      !/\b(gst\s*journal|gst\s*adjust|itc\s*revers|depreciation|reversal|opening\s*balance|round\s*off|contra|tds\s*challan)\b/i.test(
        `${v.voucher_sub_type || ""} ${v.narration || ""}`
      );
    if (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE" || isTdsReviewableJournal) {
      const tdsRule = inferTdsRule(v);
      const isContractRow =
        !isTdsReviewableJournal &&
        contractorRe.test(`${v.narration || ""} ${v.party_name || ""} ${v.voucher_sub_type || ""}`);
      if (isContractRow && Number(v.tds_amount || 0) <= 0 && taxableAmt > 0) {
        const dt = new Date(`${toIsoDate(v.posting_date, asOfIso)}T00:00:00Z`);
        const fyStart = dt.getUTCMonth() >= 3 ? dt.getUTCFullYear() : dt.getUTCFullYear() - 1;
        const fyLbl = `FY${fyStart}-${String((fyStart + 1) % 100).padStart(2, "0")}`;
        const cKey = `${v.entity_id}::${pName.trim().toLowerCase()}::${fyLbl}`;
        const bucket = contractor194cFyTotals.get(cKey) ?? {
          partyName: pName,
          fy: fyLbl,
          totalTaxable: 0,
          billCount: 0,
          alreadyFlaggedIds: new Set<string>(),
          latestVoucher: v,
        };
        bucket.totalTaxable += taxableAmt;
        bucket.billCount += 1;
        if (tdsRule?.section === "Sec 194C") bucket.alreadyFlaggedIds.add(v.id);
        if (v.posting_date >= bucket.latestVoucher.posting_date) bucket.latestVoucher = v;
        contractor194cFyTotals.set(cKey, bucket);
      }
      if (tdsRule) {
        const estTds = Number(((taxableAmt * tdsRule.ratePct) / 100).toFixed(2));
        incomeTaxAll.push({
          id: `it-tds-${v.id}`,
          category: "INCOME_TAX",
          severity: "HIGH",
          section: `${String(v.posting_date || "") >= "2026-04-01" ? tdsRule.ita2025 : tdsRule.section} IT Act`,
          voucherNumber: v.voucher_number,
          postingDate: v.posting_date,
          partyName: pName,
          amount: totalAmt,
          taxOrRiskAmount: estTds,
          reason: tdsRule.reason,
          remediation: `Deduct TDS ~₹${estTds.toLocaleString("en-IN")} (@${tdsRule.ratePct}%) or risk 30% disallowance u/s 40(a)(ia).`,
        });
      }
    }

    if (v.voucher_type === "JOURNAL" && totalAmt >= 500000 && !/gst journal/i.test(v.voucher_sub_type || "") && !v.narration?.trim()) {
      incomeTaxAll.push({
        id: `audit-sa240-${v.id}`,
        category: "AUDIT_STD",
        severity: "MEDIUM",
        section: "SA 240 / MCA Rule 11(g)",
        voucherNumber: v.voucher_number,
        postingDate: v.posting_date,
        partyName: pName,
        amount: totalAmt,
        taxOrRiskAmount: 0,
        reason: `High-value manual Journal >= ₹5,00,000 posted without supporting narration.`,
        remediation: "Attach voucher justification and documentary trail per SA 230 & SA 240 audit standards.",
      });
    }

    // ---------------- 2. GST LAW EXCEPTIONS ----------------
    if (!isGstEntity && gstAmt > 0) {
      gstComplianceAll.push({
        id: `gst-sec32-${v.id}`,
        category: "GST_LAW",
        severity: "CRITICAL",
        section: "Sec 32 CGST Act",
        voucherNumber: v.voucher_number,
        postingDate: v.posting_date,
        partyName: pName,
        amount: totalAmt,
        taxOrRiskAmount: gstAmt,
        reason: `Non-GST registered entity charged GST ₹${gstAmt.toLocaleString("en-IN")}.`,
        remediation: "Sec 32 prohibits unauthorized tax collection; issue credit note or deposit to Govt immediately u/s 76.",
      });
    }

    if (isGstEntity && (v.voucher_type === "SALES" || v.voucher_type === "PURCHASE" || v.voucher_type === "CREDIT_NOTE" || v.voucher_type === "DEBIT_NOTE")) {
      const gstin = (v.party_gstin || "").trim();
      const regType = String(v.gst_registration_type || "").trim();
      const isSalesLike = v.voucher_type === "SALES" || v.voucher_type === "CREDIT_NOTE";
      const salesClaimsB2b =
        v.gst_return_section === "B2B" ||
        (Boolean(regType) && !/^(unregistered|consumer|urp|overseas)$/i.test(regType));
      const shouldFlagMissingGstin =
        gstAmt > 0 &&
        !v.is_import &&
        ((gstin.length > 0 && !verifyGstinChecksum(gstin)) || (!gstin && (!isSalesLike || salesClaimsB2b)));
      if (shouldFlagMissingGstin) {
        gstComplianceAll.push({
          id: `gst-gstin-${v.id}`,
          category: "GST_LAW",
          severity: "HIGH",
          section: "Rule 36(4) / Sec 16(2)(aa)",
          voucherNumber: v.voucher_number,
          postingDate: v.posting_date,
          partyName: pName,
          amount: totalAmt,
          taxOrRiskAmount: gstAmt,
          reason: gstin ? `Invalid GSTIN format/checksum "${gstin}" on taxable voucher.` : `Taxable B2B voucher missing Party GSTIN (ITC ₹${gstAmt.toLocaleString("en-IN")} at risk).`,
          remediation: "Update valid 15-digit counterparty GSTIN for GSTR-1 B2B upload / GSTR-2B ITC auto-match.",
        });
      }

      if (v.is_import && !v.bill_of_entry_no) {
        gstComplianceAll.push({
          id: `gst-boe-${v.id}`,
          category: "GST_LAW",
          severity: "HIGH",
          section: "Rule 36(1)(d) IMPG",
          voucherNumber: v.voucher_number,
          postingDate: v.posting_date,
          partyName: pName,
          amount: totalAmt,
          taxOrRiskAmount: gstAmt,
          reason: "Import voucher missing Bill of Entry (BOE) Number for ICEGATE GSTR-2B Part-B verification.",
          remediation: "Record BOE No, BOE Date & Port Code so IGST paid on import qualifies for credit.",
        });
      }

      if ((v.voucher_type === "SALES" || v.voucher_type === "PURCHASE") && !v.is_import && totalAmt > 50000 && !v.eway_bill_no) {
        gstComplianceAll.push({
          id: `gst-ewb-${v.id}`,
          category: "GST_LAW",
          severity: "MEDIUM",
          section: "Rule 138 E-Way Bill",
          voucherNumber: v.voucher_number,
          postingDate: v.posting_date,
          partyName: pName,
          amount: totalAmt,
          taxOrRiskAmount: gstAmt,
          reason: `Goods consignment > ₹50,000 missing E-Way Bill number.`,
          remediation: "Link 12-digit E-Way Bill or confirm pure service supply (SAC) exemption.",
        });
      }

      if (v.gst_recon_status === "MISMATCH" || v.gst_recon_status === "MISSING_IN_2B" || Boolean(v.gst_uncertain_reason)) {
        gstComplianceAll.push({
          id: `gst-recon-${v.id}`,
          category: "GST_LAW",
          severity: "HIGH",
          section: "GSTR-2B / IMS Recon",
          voucherNumber: v.voucher_number,
          postingDate: v.posting_date,
          partyName: pName,
          amount: totalAmt,
          taxOrRiskAmount: gstAmt,
          reason: v.gst_uncertain_reason || `GST Recon status flagged as ${v.gst_recon_status}.`,
          remediation: "Keep invoice in IMS PENDING or mark ineligible until supplier files GSTR-1.",
        });
      }

      if (v.voucher_type === "PURCHASE" && (v.supplier_invoice_no || v.voucher_number)) {
        const invKey = (v.supplier_invoice_no || v.voucher_number).trim().toLowerCase();
        const pk = `${v.entity_id}::${(gstin || pName).toLowerCase()}::${invKey}::${taxableAmt.toFixed(2)}`;
        const prev = seenPurch.get(pk);
        if (prev && gstAmt > 0) {
          gstComplianceAll.push({
            id: `gst-dup-${v.id}`,
            category: "GST_LAW",
            severity: "CRITICAL",
            section: "Double ITC Check",
            voucherNumber: v.voucher_number,
            postingDate: v.posting_date,
            partyName: pName,
            amount: totalAmt,
            taxOrRiskAmount: gstAmt,
            reason: `Potential duplicate purchase bill matching ${prev} (Supplier Inv: ${invKey}).`,
            remediation: "Verify whether duplicate entry was booked to avoid double ITC claim notice u/s 73.",
          });
        } else {
          seenPurch.set(pk, v.voucher_number);
        }
      }
    }

    // ---------------- 3. GST SEC 16(2) 180-DAY PAYMENT (FIFO PURCHASE-FIRST) + MSME SEC 43B(h) ----------------
    if (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") {
      const invRefDateStr = toIsoDate(v.supplier_invoice_date || v.posting_date, v.posting_date);
      const invMs = safeParseDateMs(invRefDateStr);
      if (invMs === null) continue;

      const fifo = fifoPaidByVoucherId.get(v.id);
      const billKey = `${v.entity_id}::${pName.trim().toLowerCase()}::${(v.supplier_invoice_no || v.voucher_number || "").trim().toLowerCase()}`;
      const billEntry = billNetMap.get(billKey);
      const paidFromAlloc = billEntry?.hasSettlement
        ? Math.min(billEntry.dr, billEntry.cr)
        : billSettledByVoucherId.get(v.id) ?? 0;
      const paidAmount = v.payment_status === "PAID"
        ? totalAmt
        : Math.max(Number(v.paid_amount || 0), paidFromAlloc, fifo?.total ?? 0);
      const unpaidAmount = Number(Math.max(0, totalAmt - paidAmount).toFixed(2));
      if (unpaidAmount <= 0.01 || v.payment_status === "PAID") continue;
      const fifoNote = fifo && (fifo.bySale > 0 || fifo.byDn > 0 || fifo.byPay > 0)
        ? ` [FIFO offset: ${[
            fifo.bySale > 0 ? `Sale ₹${fifo.bySale.toLocaleString("en-IN")}` : "",
            fifo.byDn > 0 ? `DN ₹${fifo.byDn.toLocaleString("en-IN")}` : "",
            fifo.byPay > 0 ? `Pay ₹${fifo.byPay.toLocaleString("en-IN")}` : "",
          ].filter(Boolean).join(", ")}]`
        : "";

      const daysElapsed = Math.max(0, Math.floor((asOfMs - invMs) / 86400000));
      const daysRemaining = 180 - daysElapsed;
      const hasItc = isGstEntity && gstAmt > 0 && !v.is_import && !v.is_rcm;
      const proportionateItc = hasItc ? Number(((gstAmt * unpaidAmount) / Math.max(totalAmt, 1)).toFixed(2)) : 0;

      if (hasItc) {
        sec16Summary.totalTrackedPurchaseBills++;
      }

      // Sec 43B(h) 45-day unpaid warning (Income Tax MSME rule)
      if (daysElapsed > 45 && daysElapsed <= 180 && unpaidAmount > 0 && msme43bhCount < 150) {
        msme43bhCount += 1;
        incomeTaxAll.push({
          id: `it-43bh-${v.id}`,
          category: "INCOME_TAX",
          severity: daysElapsed > 90 ? "HIGH" : "MEDIUM",
          section: "Sec 43B(h) MSME Act",
          voucherNumber: v.voucher_number,
          postingDate: invRefDateStr,
          partyName: pName,
          amount: unpaidAmount,
          taxOrRiskAmount: unpaidAmount,
          daysElapsed,
          reason: `Supplier bill unpaid for ${daysElapsed} days (>45d MSME statutory window); verify Udyam registration.`,
          remediation: "Settle Micro/Small supplier before FY end to prevent Sec 43B(h) disallowance & Form MSME-1 reporting.",
        });
      }

      if (daysElapsed > 180) {
        if (hasItc) {
          sec16Summary.breachedOver180Count++;
          sec16Summary.totalItcReversalRiskOver180 = Number((sec16Summary.totalItcReversalRiskOver180 + proportionateItc).toFixed(2));
        }
        sec16Summary.totalUnpaidOver180Value = Number((sec16Summary.totalUnpaidOver180Value + unpaidAmount).toFixed(2));
        gst180DayAll.push({
          id: `gst180-breach-${v.id}`,
          category: "SEC_16_2_180_DAY",
          severity: "CRITICAL",
          section: hasItc ? "CGST Sec 16(2) / Rule 37" : "180-Day Bill Overdue",
          voucherNumber: v.voucher_number,
          postingDate: invRefDateStr,
          partyName: pName,
          amount: unpaidAmount,
          taxOrRiskAmount: proportionateItc,
          daysElapsed,
          daysRemaining,
          reason: hasItc
            ? `Unpaid ₹${unpaidAmount.toLocaleString("en-IN")} for ${daysElapsed} days (>180d limit). Proportionate ITC ₹${proportionateItc.toLocaleString("en-IN")} must be reversed.${fifoNote}`
            : `Purchase/Expense bill unpaid ₹${unpaidAmount.toLocaleString("en-IN")} for ${daysElapsed} days (>180 days).${fifoNote}`,
          remediation: hasItc
            ? "Reverse ITC in GSTR-3B Table 4(B)(2) + 18% interest u/s 50(3); re-avail in Table 4(A)(5) after supplier payment."
            : "Settle overdue vendor liability / reconcile advance adjustment.",
        });
      } else if (daysElapsed >= 151) {
        if (hasItc) {
          sec16Summary.approaching151To180Count++;
          sec16Summary.totalItcApproaching151To180 = Number((sec16Summary.totalItcApproaching151To180 + proportionateItc).toFixed(2));
        }
        gst180DayAll.push({
          id: `gst180-warn-${v.id}`,
          category: "SEC_16_2_180_DAY",
          severity: "HIGH",
          section: hasItc ? "Sec 16(2) Approaching 180d" : "Bill Approaching 180d",
          voucherNumber: v.voucher_number,
          postingDate: invRefDateStr,
          partyName: pName,
          amount: unpaidAmount,
          taxOrRiskAmount: proportionateItc,
          daysElapsed,
          daysRemaining,
          reason: hasItc
            ? `Bill at ${daysElapsed} days (${daysRemaining}d left before 180d deadline). Unpaid ₹${unpaidAmount.toLocaleString("en-IN")} (ITC ₹${proportionateItc.toLocaleString("en-IN")}).${fifoNote}`
            : `Bill at ${daysElapsed} days (${daysRemaining}d left before 180-day payment threshold).${fifoNote}`,
          remediation: `Release payment within ${Math.max(1, daysRemaining)} days to protect ITC & supplier standing.`,
        });
      } else if (hasItc) {
        sec16Summary.within180DaysSafeCount++;
      }
    }
  }

  // Emit Sec 194C aggregate > ₹1,00,000/FY exceptions for split bills not individually > ₹30,000
  for (const [, bucket] of contractor194cFyTotals) {
    if (bucket.totalTaxable > 100000 && bucket.billCount >= 2 && bucket.alreadyFlaggedIds.size < bucket.billCount) {
      const estTds = Number(((bucket.totalTaxable * 2) / 100).toFixed(2));
      const lv = bucket.latestVoucher;
      incomeTaxAll.push({
        id: `it-194c-agg-${lv.id}`,
        category: "INCOME_TAX",
        severity: "HIGH",
        section: String(lv.posting_date || "") >= "2026-04-01" ? "Sec 393(1) / 194C Agg." : "Sec 194C Aggregate",
        voucherNumber: `${bucket.billCount} bills (${lv.voucher_number})`,
        postingDate: lv.posting_date,
        partyName: bucket.partyName,
        amount: Number(bucket.totalTaxable.toFixed(2)),
        taxOrRiskAmount: estTds,
        reason: `${bucket.fy}: Aggregate contractor/GTA payments across ${bucket.billCount} bills total ₹${bucket.totalTaxable.toLocaleString("en-IN")} (> ₹1,00,000 annual limit) without TDS.`,
        remediation: `Deduct 1% (Ind/HUF) or 2% (Firm/Co) TDS (~₹${estTds.toLocaleString("en-IN")}) on cumulative sum to avoid 30% disallowance u/s 40(a)(ia) / Form 3CD Clause 34.`,
      });
    }
  }

  // Flag DRAFT vouchers in GST/Audit visibility too
  for (const v of allVouchers) {
    if (v.status === "DRAFT") {
      incomeTaxAll.push({
        id: `audit-draft-${v.id}`,
        category: "AUDIT_STD",
        severity: "MEDIUM",
        section: "SA 315 / Unposted Draft",
        voucherNumber: v.voucher_number,
        postingDate: v.posting_date,
        partyName: v.party_name || "Draft Entry",
        amount: Number(v.total_amount || 0),
        taxOrRiskAmount: 0,
        reason: `Unposted DRAFT voucher excluded from Tax Return & Financial Statements.`,
        remediation: "Post or cancel draft before period close.",
      });
    }
  }

  const byRiskDesc = (a: TaxLawExceptionItem, b: TaxLawExceptionItem) =>
    (b.daysElapsed ?? 0) - (a.daysElapsed ?? 0) || b.taxOrRiskAmount - a.taxOrRiskAmount || b.amount - a.amount;

  incomeTaxAll.sort(byRiskDesc);
  gstComplianceAll.sort(byRiskDesc);
  gst180DayAll.sort((a, b) => (b.daysElapsed ?? 0) - (a.daysElapsed ?? 0) || b.taxOrRiskAmount - a.taxOrRiskAmount);

  const tdsItems = incomeTaxAll.filter((x) => x.section.includes("194") || x.section.includes("Sec 393(1)"));
  const criticalCount =
    incomeTaxAll.filter((x) => x.severity === "CRITICAL").length +
    gstComplianceAll.filter((x) => x.severity === "CRITICAL").length +
    gst180DayAll.filter((x) => x.severity === "CRITICAL").length;
  const highCount =
    incomeTaxAll.filter((x) => x.severity === "HIGH").length +
    gstComplianceAll.filter((x) => x.severity === "HIGH").length +
    gst180DayAll.filter((x) => x.severity === "HIGH").length;

  return {
    incomeTaxExceptions: incomeTaxAll.slice(0, 150),
    gstComplianceExceptions: gstComplianceAll.slice(0, 150),
    gst180DayPaymentExceptions: gst180DayAll.slice(0, 150),
    partyFifoSummaries: partyFifoSummaries.slice(0, 150),
    exceptionSummary: {
      totalExceptions: incomeTaxAll.length + gstComplianceAll.length + gst180DayAll.length,
      criticalCount,
      highCount,
      incomeTaxRiskCount: incomeTaxAll.length,
      incomeTaxExposureInr: Number(incomeTaxAll.reduce((s, x) => s + x.taxOrRiskAmount, 0).toFixed(2)),
      gstComplianceRiskCount: gstComplianceAll.length,
      gst180DayBreachedCount: sec16Summary.breachedOver180Count,
      gst180DayApproachingCount: sec16Summary.approaching151To180Count,
      itcReversalRisk180DaysInr: sec16Summary.totalItcReversalRiskOver180,
      tdsShortfallCount: tdsItems.length,
      sec16Summary,
    },
    extendedTdsExceptions: tdsItems.slice(0, 100).map((t) => ({
      id: t.id,
      voucherNumber: t.voucherNumber,
      partyName: t.partyName,
      amount: t.amount,
      reason: `${t.section}: ${t.reason}`,
    })),
    extendedEwayExceptions: gstComplianceAll
      .filter((x) => x.section.includes("E-Way"))
      .slice(0, 100)
      .map((x) => ({ id: x.id, voucherNumber: x.voucherNumber, amount: x.amount, reason: x.reason })),
    extendedGstrExceptions: gstComplianceAll
      .filter((x) => !x.section.includes("E-Way"))
      .slice(0, 100)
      .map((x) => ({ id: x.id, voucherNumber: x.voucherNumber, reason: `${x.section}: ${x.reason}` })),
  };
}
