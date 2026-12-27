export type SettlementCategory =
  | "INTER_COMPANY_BANK_TRANSFER"
  | "OPENING_BALANCE_RECON"
  | "VENDOR_180D_ITC_RISK"
  | "VENDOR_PAYABLE"
  | "CUSTOMER_RECEIVABLE"
  | "LOAN_INTEREST_EMI";

export interface SettlementRecommendation {
  id: string;
  category: SettlementCategory;
  priority: "CRITICAL" | "HIGH" | "MEDIUM";
  entityId: string;
  partyOrAccount: string;
  openBalanceInr: number;
  side: "DR" | "CR";
  daysOpen: number;
  recommendedVoucherType: "PAYMENT" | "RECEIPT" | "CONTRA" | "JOURNAL" | "MASTER_OPENING";
  debitLeg: string;
  creditLeg: string;
  explanation: string;
  ruleRef: string;
  requiresBankFirst: boolean;
}

/**
 * Pure advisory workflow builder: NEVER modifies balances automatically!
 * Explains strictly WHICH proper double-entry Bank / Payment / Receipt / Contra / JV entry
 * reduces each open balance cleanly (preserving full audit trail & inter-subsidiary mirror parity).
 */
export function buildBalanceSettlementAdvisor(params: {
  vouchers: Array<{
    id: string;
    entity_id?: string | null;
    voucher_type: string;
    party_name?: string | null;
    posting_date: string;
    total_amount?: string | number | null;
    paid_amount?: string | number | null;
    payment_status?: string | null;
    gst_amount?: string | number | null;
    status?: string | null;
  }>;
  accounts: Array<{
    id: string;
    entity_id?: string | null;
    name: string;
    account_group: string;
    sub_group?: string | null;
    opening_balance?: string | number | null;
    opening_balance_type?: string | null;
  }>;
  entityNamesById?: Map<string, string>;
  asOfIso?: string;
}): {
  totalPayablesToClear: number;
  totalReceivablesToCollect: number;
  totalOpeningMismatch: number;
  recommendations: SettlementRecommendation[];
} {
  const rawAsOf = params.asOfIso ? new Date(params.asOfIso).getTime() : Date.now();
  const asOfMs = Number.isFinite(rawAsOf) ? rawAsOf : Date.now();
  const recs: SettlementRecommendation[] = [];

  // 1. Opening Balance Mismatches per Entity
  const opByEnt = new Map<string, { dr: number; cr: number }>();
  for (const a of params.accounts) {
    const eid = a.entity_id || "DEFAULT";
    const cur = opByEnt.get(eid) ?? { dr: 0, cr: 0 };
    const rawAmt = Number(a.opening_balance ?? 0);
    const amt = Number.isFinite(rawAmt) ? Math.abs(rawAmt) : 0;
    if (String(a.opening_balance_type || "DR").toUpperCase() === "CR") cur.cr += amt;
    else cur.dr += amt;
    opByEnt.set(eid, cur);
  }
  let totalOpeningMismatch = 0;
  for (const [eid, tot] of opByEnt.entries()) {
    const diff = Number((tot.dr - tot.cr).toFixed(2));
    if (Math.abs(diff) <= 0.01) continue;
    totalOpeningMismatch += Math.abs(diff);
    const isDrShort = diff < 0;
    const entLabel = params.entityNamesById?.get(eid) || eid;
    recs.push({
      id: `op_${eid}`,
      category: "OPENING_BALANCE_RECON",
      priority: "CRITICAL",
      entityId: eid,
      partyOrAccount: `Opening Balance Diff — ${entLabel}`,
      openBalanceInr: Math.abs(diff),
      side: isDrShort ? "DR" : "CR",
      daysOpen: 0,
      recommendedVoucherType: "MASTER_OPENING",
      debitLeg: isDrShort ? "Missing Opening Asset (Bank / Stock / Debtors) or Opening Diff" : "Verify Capital / Loan / Creditor",
      creditLeg: isDrShort ? "Already in Capital / Liabilities" : "Missing Opening Liability / Capital or Opening Diff",
      explanation: `Opening Dr (₹${tot.dr.toLocaleString("en-IN")}) ≠ Cr (₹${tot.cr.toLocaleString("en-IN")}). Enter the missing opening asset/liability ledger — never post an arbitrary JV without backing schedule.`,
      ruleRef: "Schedule III / Tally Opening Parity",
      requiresBankFirst: false,
    });
  }

  // 2. Open Purchase / Sales Bills (+ Inter-Subsidiary detection + 180-Day Sec 16(2) risk)
  const knownEntityNames = Array.from(params.entityNamesById?.values() ?? []).map((n) => n.trim().toLowerCase()).filter(Boolean);
  let totalPayablesToClear = 0;
  let totalReceivablesToCollect = 0;

  const active = params.vouchers.filter((v) => {
    const st = String(v.status || "POSTED").toUpperCase();
    return st !== "CANCELLED" && st !== "OPTIONAL" && st !== "DRAFT";
  });
  for (const v of active) {
    const rawTot = Number(v.total_amount ?? 0);
    const rawPaid = Number(v.paid_amount ?? 0);
    const total = Number.isFinite(rawTot) ? Math.abs(rawTot) : 0;
    const paid = Number.isFinite(rawPaid) ? Math.abs(rawPaid) : 0;
    const rem = Number((total - paid).toFixed(2));
    if (rem <= 1 || v.payment_status === "PAID") continue;
    const postMs = new Date(v.posting_date).getTime();
    const daysOpen = Number.isFinite(postMs) ? Math.max(0, Math.floor((asOfMs - postMs) / 86400000)) : 0;
    const party = String(v.party_name || "Party");
    const pLow = party.trim().toLowerCase();
    const isInterCo = knownEntityNames.some((en) => en.length >= 4 && (pLow.includes(en) || en.includes(pLow)));

    if (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") {
      totalPayablesToClear += rem;
      const is180 = daysOpen >= 180 && Number(v.gst_amount || 0) > 0;
      recs.push({
        id: `pay_${v.id}`,
        category: isInterCo ? "INTER_COMPANY_BANK_TRANSFER" : is180 ? "VENDOR_180D_ITC_RISK" : "VENDOR_PAYABLE",
        priority: is180 ? "CRITICAL" : isInterCo ? "HIGH" : daysOpen > 45 ? "HIGH" : "MEDIUM",
        entityId: v.entity_id || "",
        partyOrAccount: party,
        openBalanceInr: rem,
        side: "CR",
        daysOpen,
        recommendedVoucherType: "PAYMENT",
        debitLeg: `${party} (Sundry Creditor)`,
        creditLeg: "Bank Account (RTGS / NEFT / UPI)",
        explanation: isInterCo
          ? "Inter-subsidiary balance: pass Bank Payment in paying subsidiary FIRST, then mirror Bank Receipt in receiving subsidiary — never reduce directly without banking trail."
          : is180
            ? `Unpaid ${daysOpen} days with GST! Settle via Bank Payment to prevent Rule 37 / Sec 16(2) ITC reversal + 18% interest.`
            : "Settle against vendor invoice via Bank Payment (record UTR / instrument ref).",
        ruleRef: is180 ? "CGST Sec 16(2) / Rule 37 (180d)" : isInterCo ? "Inter-Company Banking Audit Trail" : "Sec 43B(h) / Bill-by-Bill",
        requiresBankFirst: true,
      });
    } else if (v.voucher_type === "SALES") {
      totalReceivablesToCollect += rem;
      recs.push({
        id: `rec_${v.id}`,
        category: isInterCo ? "INTER_COMPANY_BANK_TRANSFER" : "CUSTOMER_RECEIVABLE",
        priority: isInterCo ? "HIGH" : daysOpen > 90 ? "HIGH" : "MEDIUM",
        entityId: v.entity_id || "",
        partyOrAccount: party,
        openBalanceInr: rem,
        side: "DR",
        daysOpen,
        recommendedVoucherType: "RECEIPT",
        debitLeg: "Bank Account (Incoming NEFT / RTGS / UPI)",
        creditLeg: `${party} (Sundry Debtor)`,
        explanation: isInterCo
          ? "Inter-subsidiary receivable: wait for paying subsidiary's Bank Payment, then record matching Bank Receipt & reconcile UTR."
          : "Record incoming customer bank receipt against invoice (Agst Ref) to reduce debtor balance.",
        ruleRef: isInterCo ? "Inter-Company Banking Audit Trail" : "Bill-by-Bill Collection",
        requiresBankFirst: true,
      });
    }
  }

  const priorityRank = { CRITICAL: 0, HIGH: 1, MEDIUM: 2 };
  recs.sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority] || b.openBalanceInr - a.openBalanceInr);

  return {
    totalPayablesToClear: Number(totalPayablesToClear.toFixed(2)),
    totalReceivablesToCollect: Number(totalReceivablesToCollect.toFixed(2)),
    totalOpeningMismatch: Number(totalOpeningMismatch.toFixed(2)),
    recommendations: recs.slice(0, 100),
  };
}
