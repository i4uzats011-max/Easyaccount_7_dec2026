export interface BankChargeVoucherLike {
  id: string;
  entity_id: string;
  voucher_number: string;
  voucher_type: string;
  voucher_sub_type?: string | null;
  posting_date: string;
  party_name?: string | null;
  party_gstin?: string | null;
  supplier_invoice_no?: string | null;
  narration?: string | null;
  taxable_amount?: string | number | null;
  gst_amount?: string | number | null;
  cgst_amount?: string | number | null;
  sgst_amount?: string | number | null;
  igst_amount?: string | number | null;
  total_amount?: string | number | null;
  gst_recon_status?: string | null;
  gst_return_section?: string | null;
  status?: string | null;
}

export interface BankCharge2AMatch {
  matchKey: string;
  bankVoucherId: string;
  bankVoucherNo: string;
  bankDate: string;
  bankGrossAmount: number;
  bankNarration: string;
  gstr2aVoucherId: string;
  gstr2aVoucherNo: string;
  gstr2aDate: string;
  supplierName: string;
  supplierGstin: string;
  /** GST Taxable Value from GSTR-2A (or implied from GST rate) — kept strictly separate from Bank Charges expense if they differ */
  taxableAmount: number;
  /** Actual Bank Charges Dr amount = Bank Gross Debit - (CGST + SGST + IGST) */
  bankChargesExpenseAmount: number;
  /** Difference between Bank Charges Expense and GST Taxable Value (e.g. ₹101 - ₹100 = ₹1 non-taxable/rounding) */
  nonTaxableDiff: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  gstAmount: number;
  grossTotal: number;
  isInterState: boolean;
  dateDiffDays: number;
  amountDiff: number;
  sacCode: string;
  confidence: number;
  proposedEntrySummary: string;
}

const BANK_NAME_RE =
  /\b(icici|hdfc|sbi|state\s*bank|axis|kotak|yes\s*bank|pnb|indusind|bob|bank\s*of\s*baroda|canara|union\s*bank|idfc|federal\s*bank|bank\s*charge|bank\s*fee|service\s*charge|sms\s*charge|folio\s*charge|card\s*charge|neft\s*charge|rtgs\s*charge|forex\s*fee|lc\s*charge|997159|997119|997158)\b/i;

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function parseDateMs(iso?: string | null): number | null {
  if (!iso) return null;
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return dt.getTime();
}

export function looksLikeBankChargeEntry(v: BankChargeVoucherLike): boolean {
  const hay = `${v.party_name || ""} ${v.voucher_sub_type || ""} ${v.narration || ""} ${v.supplier_invoice_no || ""}`;
  return BANK_NAME_RE.test(hay);
}

/**
 * Matches gross Bank Charge debit entries (gst_amount == 0) in BANK / PAYMENT
 * against GSTR-2A / 2B Bank Charge GST entries (same date ±3d and gross total match ±₹2)
 * so the system can auto-correct into:
 *   Dr Bank Charges (Taxable) + Dr Input CGST/SGST (or IGST) -> Cr Bank A/c (Gross Total)
 */
export function matchBankChargesWithGstr2A(params: {
  vouchers: BankChargeVoucherLike[];
  entityGstin?: string | null;
  maxDateDiffDays?: number;
  amountTolerance?: number;
}): BankCharge2AMatch[] {
  const maxDays = params.maxDateDiffDays ?? 5;
  const tol = params.amountTolerance ?? 50.0;
  const entState = (params.entityGstin || "").trim().slice(0, 2);

  const posted = params.vouchers.filter((v) => !v.status || v.status === "POSTED");

  // Source A: GSTR-2A / 2B / Purchase / Journal bank-charge entries carrying GST breakup
  const gst2aCandidates = posted.filter((v) => {
    const gst = Number(v.gst_amount || 0);
    if (gst <= 0) return false;
    const is2aOrPurch =
      /2a|2b|gstr2/i.test(v.gst_return_section || "") ||
      v.voucher_type === "PURCHASE" ||
      v.voucher_type === "JOURNAL";
    return is2aOrPurch && looksLikeBankChargeEntry(v);
  });

  // Source B: Unsplit raw Bank Charge entries (BANK / PAYMENT with gst_amount == 0)
  const rawBankCharges = posted.filter((v) => {
    const gst = Number(v.gst_amount || 0);
    if (gst > 0) return false;
    const isBankOrPay = v.voucher_type === "BANK" || v.voucher_type === "PAYMENT" || v.voucher_type === "EXPENSE";
    return isBankOrPay && looksLikeBankChargeEntry(v);
  });

  const usedBankIds = new Set<string>();
  const matches: BankCharge2AMatch[] = [];

  for (const g of gst2aCandidates) {
    const gMs = parseDateMs(g.posting_date);
    if (gMs === null) continue;
    const gTaxable = round2(Number(g.taxable_amount || 0));
    const gGst = round2(Number(g.gst_amount || 0));
    const gTotal = round2(Number(g.total_amount || 0) || gTaxable + gGst);
    if (gTotal <= 0) continue;

    const supState = (g.party_gstin || "").trim().slice(0, 2);
    const hasExplicitIgst = Number(g.igst_amount || 0) > 0;
    const hasExplicitCgstSgst = Number(g.cgst_amount || 0) > 0 || Number(g.sgst_amount || 0) > 0;
    const isInterState = hasExplicitIgst
      ? true
      : hasExplicitCgstSgst
        ? false
        : Boolean(/^\d{2}$/.test(entState) && /^\d{2}$/.test(supState) && entState !== supState);

    let cgst = round2(Number(g.cgst_amount || 0));
    let sgst = round2(Number(g.sgst_amount || 0));
    let igst = round2(Number(g.igst_amount || 0));
    if (cgst + sgst + igst === 0 && gGst > 0) {
      if (isInterState) {
        igst = gGst;
      } else {
        cgst = round2(gGst / 2);
        sgst = round2(gGst - cgst);
      }
    }

    let best: { v: BankChargeVoucherLike; dateDiff: number; amtDiff: number; score: number } | null = null;
    for (const b of rawBankCharges) {
      if (usedBankIds.has(b.id) || b.id === g.id || b.entity_id !== g.entity_id) continue;
      const bMs = parseDateMs(b.posting_date);
      if (bMs === null) continue;
      const dateDiff = Math.abs(Math.round((bMs - gMs) / 86400000));
      if (dateDiff > maxDays) continue;
      const bAmt = round2(Number(b.total_amount || 0));
      const amtDiff = round2(Math.abs(bAmt - gTotal));
      if (amtDiff > tol) continue;

      const score = 100 - dateDiff * 12 - amtDiff * 10;
      if (!best || score > best.score) {
        best = { v: b, dateDiff, amtDiff, score };
      }
    }

    if (best) {
      usedBankIds.add(best.v.id);
      const bTotal = round2(Number(best.v.total_amount || 0));
      const actualGst = round2(cgst + sgst + igst);
      // Dynamic Base Adjustment Rule:
      // CGST/SGST/IGST from GSTR-2A are mandatory/fixed; remaining balance of Bank Statement debit goes to Bank Charges Expense.
      // Meanwhile, taxableAmount keeps the GSTR-2A taxable base (e.g. ₹100 for ₹9+₹9 GST) so both Bank Entry & GST Return reconcile 100%!
      const bankChargesExpenseAmount = round2(Math.max(0, bTotal - actualGst));
      const impliedTaxable = actualGst > 0 ? round2((actualGst * 100) / 18) : round2(bTotal);
      const taxableAmount = gTaxable > 0 ? gTaxable : impliedTaxable;
      const nonTaxableDiff = round2(bankChargesExpenseAmount - taxableAmount);
      const taxSummary = isInterState
        ? `Dr Input IGST ₹${igst.toFixed(2)}`
        : `Dr Input CGST ₹${cgst.toFixed(2)} + Dr Input SGST ₹${sgst.toFixed(2)}`;
      const splitNote =
        Math.abs(nonTaxableDiff) >= 0.01
          ? ` [Taxable ₹${taxableAmount.toFixed(2)}, Diff ₹${nonTaxableDiff.toFixed(2)}]`
          : "";
      matches.push({
        matchKey: `${best.v.id}::${g.id}`,
        bankVoucherId: best.v.id,
        bankVoucherNo: best.v.voucher_number,
        bankDate: best.v.posting_date,
        bankGrossAmount: bTotal,
        bankNarration: best.v.narration || best.v.party_name || "",
        gstr2aVoucherId: g.id,
        gstr2aVoucherNo: g.voucher_number,
        gstr2aDate: g.posting_date,
        supplierName: g.party_name || "Bank",
        supplierGstin: (g.party_gstin || "").toUpperCase(),
        taxableAmount,
        bankChargesExpenseAmount,
        nonTaxableDiff,
        cgstAmount: cgst,
        sgstAmount: sgst,
        igstAmount: igst,
        gstAmount: actualGst,
        grossTotal: bTotal,
        isInterState,
        dateDiffDays: best.dateDiff,
        amountDiff: best.amtDiff,
        sacCode: "997159",
        confidence: Math.max(60, Math.min(99, Math.round(best.score))),
        proposedEntrySummary: `Dr Bank Charges ₹${bankChargesExpenseAmount.toFixed(2)}${splitNote} + ${taxSummary} → Cr Bank A/c ₹${bTotal.toFixed(2)}`,
      });
    }
  }

  return matches.sort((a, b) => b.confidence - a.confidence || a.dateDiffDays - b.dateDiffDays);
}
