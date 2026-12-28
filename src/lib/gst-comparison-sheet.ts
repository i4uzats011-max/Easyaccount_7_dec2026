/**
 * GST Portal Annual / Monthly ITC & Liability Comparison Sheet Engine
 * Matches:
 *   - Purchase entries  -> Books Electronic Credit Ledger (vs Portal GSTR-2A / 2B / 3B Table 4)
 *   - Sales entries     -> Books Electronic Liability Ledger (vs Portal GSTR-1 / 3B Table 3.1)
 */

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export interface ComparisonVoucherLike {
  posting_date: string;
  voucher_type: string;
  gst_amount?: string | number | null;
  cgst_amount?: string | number | null;
  sgst_amount?: string | number | null;
  igst_amount?: string | number | null;
  is_rcm?: boolean | null;
  is_eligible_for_itc?: boolean | null;
  gst_recon_status?: string | null;
  status?: string | null;
  debitNoteDirection?: "INWARD" | "OUTWARD" | "OTHER" | null;
}

export interface PortalMonthOverride {
  month: string; // YYYY-MM
  gstr1Liability?: number;
  gstr3bLiability?: number;
  gstr2aItc?: number;
  gstr2bItc?: number;
  gstr3bItc?: number;
}

export interface MonthlyGstComparisonRow {
  month: string;
  // Liability Ledger (Sales / Outward + RCM Payable)
  booksLiability: number;
  gstr1Liability: number | null;
  gstr3bLiability: number | null;
  liabilityDiffBooksVs1: number | null;
  liabilityDiffBooksVs3b: number | null;
  liabilityStatus: "MATCHED" | "DIFF" | "AWAITING_PORTAL";
  // Credit Ledger (Purchases / Input ITC)
  booksCredit: number;
  gstr2aItc: number | null;
  gstr2bItc: number | null;
  gstr3bItc: number | null;
  creditDiffBooksVs2b: number | null;
  creditDiffBooksVs3b: number | null;
  creditStatus: "MATCHED" | "DIFF" | "AWAITING_PORTAL";
}

export function buildGstMonthlyComparisonSheet(input: {
  vouchers: ComparisonVoucherLike[];
  portalMonths?: PortalMonthOverride[];
}): {
  rows: MonthlyGstComparisonRow[];
  totals: {
    booksLiability: number;
    gstr1Liability: number;
    gstr3bLiability: number;
    booksCredit: number;
    gstr2aItc: number;
    gstr2bItc: number;
    gstr3bItc: number;
    liabilityComparedMonths: number;
    liabilityMatchedMonths: number;
    creditComparedMonths: number;
    creditMatchedMonths: number;
  };
} {
  const active = input.vouchers.filter((v) => !v.status || v.status === "POSTED");
  const booksByMonth = new Map<string, { liab: number; cred: number; matchedCred: number }>();

  const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
  for (const v of active) {
    const m = String(v.posting_date || "").slice(0, 7);
    if (!MONTH_RE.test(m)) continue;
    const gst = Math.abs(
      Number(v.gst_amount || 0) ||
        Number(v.cgst_amount || 0) + Number(v.sgst_amount || 0) + Number(v.igst_amount || 0)
    );
    if (gst <= 0) continue;
    const cur = booksByMonth.get(m) ?? { liab: 0, cred: 0, matchedCred: 0 };
    if (v.voucher_type === "SALES") {
      cur.liab += gst;
    } else if (v.voucher_type === "CREDIT_NOTE") {
      if ((v as { gst_return_section?: string }).gst_return_section !== "EXCLUDED") {
        cur.liab -= gst;
      }
    } else if (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") {
      if (v.is_eligible_for_itc !== false) {
        cur.cred += gst;
        if (/^(MATCHED|RECONCILED|AUTO_MATCHED|ACCEPTED)$/i.test(String(v.gst_recon_status || ""))) {
          cur.matchedCred += gst;
        }
      }
      if (v.is_rcm) cur.liab += gst;
    } else if (v.voucher_type === "DEBIT_NOTE") {
      if ((v as { gst_return_section?: string }).gst_return_section !== "EXCLUDED") {
        if (v.debitNoteDirection === "OUTWARD") cur.liab += gst;
        else if (v.debitNoteDirection !== "OTHER" && v.is_eligible_for_itc !== false) cur.cred -= gst;
      }
    }
    booksByMonth.set(m, cur);
  }

  const portalMap = new Map<string, PortalMonthOverride>();
  for (const p of input.portalMonths ?? []) {
    if (MONTH_RE.test(p.month)) portalMap.set(p.month, p);
  }

  const allMonths = Array.from(new Set([...booksByMonth.keys(), ...portalMap.keys()])).sort();
  const rows: MonthlyGstComparisonRow[] = allMonths.map((month) => {
    const b = booksByMonth.get(month) ?? { liab: 0, cred: 0, matchedCred: 0 };
    const p = portalMap.get(month);

    const booksLiab = round2(b.liab);
    const hasPortalLiab = p?.gstr1Liability !== undefined || p?.gstr3bLiability !== undefined;
    const g1Liab = p?.gstr1Liability !== undefined ? round2(p.gstr1Liability) : null;
    const g3bLiab = p?.gstr3bLiability !== undefined ? round2(p.gstr3bLiability) : null;
    const lDiff1 = g1Liab !== null ? round2(booksLiab - g1Liab) : null;
    const lDiff3b = g3bLiab !== null ? round2(booksLiab - g3bLiab) : null;
    const liabilityStatus: MonthlyGstComparisonRow["liabilityStatus"] = !hasPortalLiab
      ? "AWAITING_PORTAL"
      : (lDiff1 === null || Math.abs(lDiff1) <= 1) && (lDiff3b === null || Math.abs(lDiff3b) <= 1)
        ? "MATCHED"
        : "DIFF";

    const booksCred = round2(b.cred);
    const hasPortalCred =
      p?.gstr2aItc !== undefined || p?.gstr2bItc !== undefined || p?.gstr3bItc !== undefined || b.matchedCred > 0;
    const g2a = p?.gstr2aItc !== undefined ? round2(p.gstr2aItc) : b.matchedCred > 0 ? round2(b.matchedCred) : null;
    const g2b = p?.gstr2bItc !== undefined ? round2(p.gstr2bItc) : b.matchedCred > 0 ? round2(b.matchedCred) : null;
    const g3bItc = p?.gstr3bItc !== undefined ? round2(p.gstr3bItc) : null;
    const cDiff2b = g2b !== null ? round2(booksCred - g2b) : null;
    const cDiff3b = g3bItc !== null ? round2(booksCred - g3bItc) : null;
    const creditStatus: MonthlyGstComparisonRow["creditStatus"] = !hasPortalCred
      ? "AWAITING_PORTAL"
      : (cDiff2b === null || Math.abs(cDiff2b) <= 1) && (cDiff3b === null || Math.abs(cDiff3b) <= 1)
        ? "MATCHED"
        : "DIFF";

    return {
      month,
      booksLiability: booksLiab,
      gstr1Liability: g1Liab,
      gstr3bLiability: g3bLiab,
      liabilityDiffBooksVs1: lDiff1,
      liabilityDiffBooksVs3b: lDiff3b,
      liabilityStatus,
      booksCredit: booksCred,
      gstr2aItc: g2a,
      gstr2bItc: g2b,
      gstr3bItc: g3bItc,
      creditDiffBooksVs2b: cDiff2b,
      creditDiffBooksVs3b: cDiff3b,
      creditStatus,
    };
  });

  return {
    rows,
    totals: {
      booksLiability: round2(rows.reduce((s, r) => s + r.booksLiability, 0)),
      gstr1Liability: round2(rows.reduce((s, r) => s + (r.gstr1Liability ?? 0), 0)),
      gstr3bLiability: round2(rows.reduce((s, r) => s + (r.gstr3bLiability ?? 0), 0)),
      booksCredit: round2(rows.reduce((s, r) => s + r.booksCredit, 0)),
      gstr2aItc: round2(rows.reduce((s, r) => s + (r.gstr2aItc ?? 0), 0)),
      gstr2bItc: round2(rows.reduce((s, r) => s + (r.gstr2bItc ?? 0), 0)),
      gstr3bItc: round2(rows.reduce((s, r) => s + (r.gstr3bItc ?? 0), 0)),
      liabilityComparedMonths: rows.filter((r) => r.liabilityStatus !== "AWAITING_PORTAL").length,
      liabilityMatchedMonths: rows.filter((r) => r.liabilityStatus === "MATCHED").length,
      creditComparedMonths: rows.filter((r) => r.creditStatus !== "AWAITING_PORTAL").length,
      creditMatchedMonths: rows.filter((r) => r.creditStatus === "MATCHED").length,
    },
  };
}

/** Parses pasted/uploaded CSV rows: month,gstr1,gstr3bLiab,gstr2a,gstr2b,gstr3bItc */
export function parsePortalComparisonCsv(csvText: string): PortalMonthOverride[] {
  const out: PortalMonthOverride[] = [];
  for (const rawLine of csvText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || /^month/i.test(line)) continue;
    const cols = line.split(/[,\t;]+/).map((c) => c.trim().replace(/^"|"$/g, ""));
    if (cols.length < 2) continue;
    const month = cols[0];
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) continue;
    const num = (idx: number) => {
      const v = Number((cols[idx] || "").replace(/[^\d.-]/g, ""));
      return Number.isFinite(v) ? v : undefined;
    };
    out.push({
      month,
      gstr1Liability: num(1),
      gstr3bLiability: num(2),
      gstr2aItc: num(3),
      gstr2bItc: num(4),
      gstr3bItc: num(5),
    });
  }
  return out;
}
