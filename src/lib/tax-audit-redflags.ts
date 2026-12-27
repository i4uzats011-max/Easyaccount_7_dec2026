/**
 * Automated Tax Audit Red-Flag & Form 3CD Scanner (Pure Rules Engine)
 * Flags high-risk transactions under Income Tax Act 1961 (Sec 40A(3), 269SS/269T, 269ST)
 * & forensic audit heuristics (duplicate bills, round-sum manual journals, Sunday postings).
 */

export interface AuditRedFlagVoucherLike {
  id: string;
  entity_id?: string | null;
  voucher_number: string;
  voucher_type: string;
  posting_date: string;
  party_name?: string | null;
  supplier_invoice_no?: string | null;
  total_amount?: string | number | null;
  narration?: string | null;
  payment_mode?: string | null;
  status?: string | null;
}

export interface TaxAuditRedFlag {
  id: string;
  voucherId: string;
  voucherNo: string;
  postingDate: string;
  partyName: string;
  clauseRef: string;
  severity: "CRITICAL" | "HIGH" | "MEDIUM";
  amount: number;
  title: string;
  remediation: string;
}

function isCashLike(v: AuditRedFlagVoucherLike): boolean {
  const mode = (v.payment_mode || "").trim().toUpperCase();
  if (mode === "CASH") return true;
  if (mode && /^(BANK|NEFT|RTGS|IMPS|UPI|CHEQUE|CHQ|CARD|ONLINE|TRANSFER|CREDIT|DEBIT)$/.test(mode)) {
    return false;
  }
  const hay = `${v.payment_mode || ""} ${v.narration || ""}`;
  if (/\b(neft|rtgs|imps|upi|online|card|cheque|chq|bank|hdfc|icici|sbi|axis|kotak|pnb|bob|canara|union\s*bank)\b/i.test(hay)) {
    return false;
  }
  return /\bcash\b|\bpetty\s*cash\b|\bnagad\b/i.test(hay);
}

function isWeekendIso(iso: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}/.test(iso)) return false;
  const day = new Date(`${iso.slice(0, 10)}T00:00:00Z`).getUTCDay();
  return day === 0; // Sunday in India
}

export function scanTaxAuditRedFlags(vouchers: AuditRedFlagVoucherLike[]): {
  totalScanned: number;
  criticalCount: number;
  highCount: number;
  mediumCount: number;
  totalExposureInr: number;
  flags: TaxAuditRedFlag[];
} {
  const active = vouchers.filter((v) => !v.status || v.status === "POSTED");
  const flags: TaxAuditRedFlag[] = [];
  const seenInv = new Map<string, string>();
  let totalExposureInr = 0;

  for (const v of active) {
    const amt = Math.abs(Number(v.total_amount || 0));
    const pName = (v.party_name || "Counterparty").trim();
    const cash = isCashLike(v);

    // 1. Sec 40A(3) / Form 3CD Clause 21(d): Cash expenditure > ₹10,000 (₹35,000 for goods carriage freight)
    const isGoodsCarriage = /\b(gta|goods\s*carriage|transport|freight|lorry|truck\s*hire|bilty)\b/i.test(
      `${v.narration || ""} ${pName}`
    );
    const limit40a3 = isGoodsCarriage ? 35000 : 10000;
    if (cash && (v.voucher_type === "PAYMENT" || v.voucher_type === "EXPENSE" || v.voucher_type === "PURCHASE") && amt > limit40a3) {
      totalExposureInr += amt;
      flags.push({
        id: `40a3-${v.id}`,
        voucherId: v.id,
        voucherNo: v.voucher_number,
        postingDate: v.posting_date,
        partyName: pName,
        clauseRef: "Form 3CD Cl. 21(d) / Sec 40A(3)",
        severity: "CRITICAL",
        amount: amt,
        title: `Cash payment/expense ₹${amt.toLocaleString("en-IN")} exceeds ₹${limit40a3.toLocaleString("en-IN")} limit${isGoodsCarriage ? " (goods carriage)" : ""}`,
        remediation: "100% disallowance risk unless covered by Rule 6DD exception; route future payments via bank/UPI.",
      });
    }

    // 2. Sec 269SS / 269T / Clause 31: Cash loan/deposit acceptance or repayment ≥ ₹20,000 (cash receipts/payments only)
    if (
      cash &&
      (v.voucher_type === "RECEIPT" || v.voucher_type === "PAYMENT") &&
      /\bloan\b|\bdeposit\b|\badvance\b/i.test(`${v.narration || ""} ${pName}`) &&
      amt >= 20000
    ) {
      totalExposureInr += amt;
      flags.push({
        id: `269ss-${v.id}`,
        voucherId: v.id,
        voucherNo: v.voucher_number,
        postingDate: v.posting_date,
        partyName: pName,
        clauseRef: "Form 3CD Cl. 31 / Sec 269SS–269T",
        severity: "CRITICAL",
        amount: amt,
        title: `Cash loan/deposit ₹${amt.toLocaleString("en-IN")} ≥ ₹20,000 threshold`,
        remediation: "Attracts 100% penalty u/s 271D/271E — verify mode and bank trail immediately.",
      });
    }

    // 3. Sec 269ST: Cash receipt or cash sale >= ₹2,00,000
    if (cash && (v.voucher_type === "RECEIPT" || v.voucher_type === "SALES") && amt >= 200000) {
      totalExposureInr += amt;
      flags.push({
        id: `269st-${v.id}`,
        voucherId: v.id,
        voucherNo: v.voucher_number,
        postingDate: v.posting_date,
        partyName: pName,
        clauseRef: "Sec 269ST / Sec 271DA",
        severity: "CRITICAL",
        amount: amt,
        title: `Cash ${v.voucher_type === "SALES" ? "sale" : "receipt"} ₹${amt.toLocaleString("en-IN")} ≥ ₹2,00,000 single-day/event limit`,
        remediation: "100% penalty risk on receiver; verify split receipts against same event/bill.",
      });
    }

    // 4. Duplicate Supplier Bill No (scoped per entity so two subsidiaries sharing a vendor bill no don't false-flag)
    if (v.voucher_type === "PURCHASE" && v.supplier_invoice_no?.trim()) {
      const entityScope = (v.entity_id || "").trim().toLowerCase();
      const k = `${entityScope}::${pName.toLowerCase()}::${v.supplier_invoice_no.trim().toLowerCase()}`;
      if (seenInv.has(k)) {
        totalExposureInr += amt;
        flags.push({
          id: `dup-${v.id}`,
          voucherId: v.id,
          voucherNo: v.voucher_number,
          postingDate: v.posting_date,
          partyName: pName,
          clauseRef: "Forensic / Double ITC Risk",
          severity: "HIGH",
          amount: amt,
          title: `Duplicate supplier invoice "${v.supplier_invoice_no}" (matches ${seenInv.get(k)})`,
          remediation: "Verify against physical invoice/GSTR-2B to avoid double booking & duplicate ITC claim.",
        });
      } else {
        seenInv.set(k, v.voucher_number);
      }
    }

    // 5. Round-Sum High-Value Manual Journal (SA 240 heuristic)
    if (v.voucher_type === "JOURNAL" && amt >= 100000 && Math.abs(amt % 1000) < 0.01) {
      flags.push({
        id: `rnd-${v.id}`,
        voucherId: v.id,
        voucherNo: v.voucher_number,
        postingDate: v.posting_date,
        partyName: pName,
        clauseRef: "SA 240 Forensic Sampling",
        severity: "MEDIUM",
        amount: amt,
        title: `Round-sum manual Journal ₹${amt.toLocaleString("en-IN")}`,
        remediation: "Confirm supporting bill/board note/attachment is linked for audit sampling.",
      });
    }

    // 6. Sunday High-Value Manual Journal
    if (v.voucher_type === "JOURNAL" && amt >= 50000 && isWeekendIso(v.posting_date)) {
      flags.push({
        id: `sun-${v.id}`,
        voucherId: v.id,
        voucherNo: v.voucher_number,
        postingDate: v.posting_date,
        partyName: pName,
        clauseRef: "SA 240 Holiday Posting Check",
        severity: "MEDIUM",
        amount: amt,
        title: `Manual Journal ₹${amt.toLocaleString("en-IN")} posted on Sunday (${v.posting_date})`,
        remediation: "Review authorization trail and edit log timestamp.",
      });
    }
  }

  flags.sort((a, b) => {
    const rank = { CRITICAL: 3, HIGH: 2, MEDIUM: 1 };
    return rank[b.severity] - rank[a.severity] || b.amount - a.amount;
  });

  return {
    totalScanned: active.length,
    criticalCount: flags.filter((f) => f.severity === "CRITICAL").length,
    highCount: flags.filter((f) => f.severity === "HIGH").length,
    mediumCount: flags.filter((f) => f.severity === "MEDIUM").length,
    totalExposureInr: Math.round(totalExposureInr * 100) / 100,
    flags,
  };
}
