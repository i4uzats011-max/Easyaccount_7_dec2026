export interface LoanInterestVoucherLike {
  id: string;
  voucher_number: string;
  voucher_type: string;
  voucher_sub_type?: string | null;
  posting_date: string;
  party_name?: string | null;
  total_amount?: string | number | null;
  tds_amount?: string | number | null;
  narration?: string | null;
  status?: string | null;
}

export interface LoanInterestBankReconMatch {
  interestVoucherId: string;
  interestVoucherNo: string;
  interestDate: string;
  partyName: string;
  accruedInterest: number;
  tdsDeducted: number;
  netInterestPayable: number;
  status: "RECONCILED_WITH_BANK" | "PENDING_BANK_DEBIT";
  bankVoucherId?: string;
  bankVoucherNo?: string;
  bankDate?: string;
  bankAmount?: number;
  diffAmount?: number;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function toMs(iso?: string | null): number | null {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) return null;
  const ms = Date.parse(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Matches auto-posted Loan Interest accrual journals against Bank Payment entries
 * (within ±10 days and ±₹50 tolerance of net interest payable after optional TDS 194A).
 */
export function reconcileLoanInterestWithBank(params: {
  vouchers: LoanInterestVoucherLike[];
  maxDateDiffDays?: number;
  amountTolerance?: number;
}): LoanInterestBankReconMatch[] {
  const maxDays = params.maxDateDiffDays ?? 10;
  const tol = params.amountTolerance ?? 50;
  const active = params.vouchers.filter((v) => !v.status || v.status === "POSTED");

  const interestVouchers = active.filter(
    (v) =>
      v.voucher_type === "JOURNAL" &&
      /loan\s*interest|auto.*interest/i.test(`${v.voucher_sub_type || ""} ${v.narration || ""}`)
  );
  const bankPayments = active.filter(
    (v) =>
      v.voucher_type === "PAYMENT" ||
      v.voucher_type === "BANK"
  );

  const usedBank = new Set<string>();
  const results: LoanInterestBankReconMatch[] = [];

  for (const iv of interestVouchers) {
    const grossInt = round2(Number(iv.total_amount || 0));
    if (grossInt <= 0) continue;
    const tds = round2(Number(iv.tds_amount || 0));
    const netPayable = round2(Math.max(0, grossInt - tds));
    const ivMs = toMs(iv.posting_date);
    const pLower = (iv.party_name || "").trim().toLowerCase();

    let best: { v: LoanInterestVoucherLike; diff: number; dDiff: number } | null = null;
    for (const bv of bankPayments) {
      if (usedBank.has(bv.id)) continue;
      const bMs = toMs(bv.posting_date);
      const dDiff = ivMs !== null && bMs !== null ? Math.abs(Math.round((bMs - ivMs) / 86400000)) : 999;
      if (dDiff > maxDays) continue;
      const bAmt = round2(Number(bv.total_amount || 0));
      const amtDiff = round2(Math.abs(bAmt - netPayable));
      if (amtDiff > tol) continue;

      const textHit =
        (pLower && (bv.party_name || "").toLowerCase().includes(pLower)) ||
        /interest|loan|emi/i.test(`${bv.narration || ""} ${bv.party_name || ""}`);
      if (!textHit && amtDiff > 2) continue;

      if (!best || amtDiff < best.diff || (amtDiff === best.diff && dDiff < best.dDiff)) {
        best = { v: bv, diff: amtDiff, dDiff };
      }
    }

    if (best) {
      usedBank.add(best.v.id);
      results.push({
        interestVoucherId: iv.id,
        interestVoucherNo: iv.voucher_number,
        interestDate: iv.posting_date,
        partyName: iv.party_name || "Loan Account",
        accruedInterest: grossInt,
        tdsDeducted: tds,
        netInterestPayable: netPayable,
        status: "RECONCILED_WITH_BANK",
        bankVoucherId: best.v.id,
        bankVoucherNo: best.v.voucher_number,
        bankDate: best.v.posting_date,
        bankAmount: round2(Number(best.v.total_amount || 0)),
        diffAmount: best.diff,
      });
    } else {
      results.push({
        interestVoucherId: iv.id,
        interestVoucherNo: iv.voucher_number,
        interestDate: iv.posting_date,
        partyName: iv.party_name || "Loan Account",
        accruedInterest: grossInt,
        tdsDeducted: tds,
        netInterestPayable: netPayable,
        status: "PENDING_BANK_DEBIT",
      });
    }
  }
  return results;
}
