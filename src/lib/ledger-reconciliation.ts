export interface ReconRowInput {
  id?: string;
  date: string;
  narration: string;
  refNo?: string;
  debit: number;
  credit: number;
  voucherNo?: string;
  voucherType?: string;
  entityCode?: string;
}

export interface ReconMatchItem {
  status: "MATCHED" | "SIDE_MISMATCH" | "AMOUNT_DIFF" | "DATE_DIFF" | "MISSING_IN_BOOKS" | "EXTRA_IN_BOOKS";
  external: ReconRowInput | null;
  book: ReconRowInput | null;
  dateDiffDays: number;
  amountDiff: number;
  aiExplanation: string;
}

export interface LedgerReconciliationResult {
  items: ReconMatchItem[];
  summary: {
    externalCount: number;
    bookCount: number;
    matchedCount: number;
    mistakeCount: number;
    missingInBooksCount: number;
    extraInBooksCount: number;
    externalClosingNet: number;
    bookClosingNet: number;
    closingDifference: number;
  };
  aiVerdict: string;
}

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function dateMs(iso?: string | null): number | null {
  if (!iso) return null;
  const s = String(iso).trim();
  let norm = s;
  if (/^\d{2}[-/]\d{2}[-/]\d{4}$/.test(s)) {
    const [d, m, y] = s.split(/[-/]/);
    norm = `${y}-${m}-${d}`;
  }
  if (!/^\d{4}-\d{2}-\d{2}/.test(norm)) return null;
  const isoDay = norm.slice(0, 10);
  const ms = Date.parse(`${isoDay}T00:00:00Z`);
  if (!Number.isFinite(ms)) return null;
  return new Date(ms).toISOString().slice(0, 10) === isoDay ? ms : null;
}

function tokenOverlap(a: string, b: string): string[] {
  const toks = (s: string) =>
    new Set(
      String(s || "")
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !/^(the|and|for|neft|rtgs|imps|upi|ref|utr|txn|by|to)$/.test(w))
    );
  const ta = toks(a);
  const tb = toks(b);
  return Array.from(ta).filter((x) => tb.has(x));
}

function explainPair(ext: ReconRowInput, bk: ReconRowInput, status: ReconMatchItem["status"], dateDiff: number, amtDiff: number): string {
  const overlap = tokenOverlap(`${ext.narration} ${ext.refNo || ""}`, `${bk.narration} ${bk.refNo || ""} ${bk.voucherNo || ""}`);
  const narrNote = overlap.length > 0 ? ` Narration matches on: ${overlap.slice(0, 4).join(", ")}.` : "";
  if (status === "MATCHED") {
    return `Verified match (${dateDiff === 0 ? "same date" : `${dateDiff}d diff`}).${narrNote}`;
  }
  if (status === "SIDE_MISMATCH") {
    const extSide = ext.debit > 0 ? "Dr" : "Cr";
    const bkSide = bk.debit > 0 ? "Dr" : "Cr";
    return `Possible posting mistake: Statement shows ${extSide} ₹${(ext.debit || ext.credit).toFixed(2)}, but Books recorded ${bkSide} ₹${(bk.debit || bk.credit).toFixed(2)} (note: contra mirror is normal between party books vs our books — verify Dr/Cr polarity).${narrNote}`;
  }
  if (status === "AMOUNT_DIFF") {
    const gstHint = amtDiff > 0 && /gst|tax|bank\s*charge|fee/i.test(`${ext.narration} ${bk.narration}`)
      ? " Check if GST/bank charge/round-off caused the difference."
      : "";
    return `Amount mismatch of ₹${amtDiff.toFixed(2)} (Statement ₹${(ext.debit || ext.credit).toFixed(2)} vs Books ₹${(bk.debit || bk.credit).toFixed(2)}).${gstHint}${narrNote}`;
  }
  return `Date differs by ${dateDiff} days (Statement ${ext.date} vs Books ${bk.date}).${narrNote}`;
}

export function reconcileStatementAgainstBooks(params: {
  externalRows: ReconRowInput[];
  bookRows: ReconRowInput[];
  mode: "PARTY_LEDGER" | "BANK";
  maxDateDiffDays?: number;
  amountTolerance?: number;
}): LedgerReconciliationResult {
  const maxDays = params.maxDateDiffDays ?? 5;
  const tol = params.amountTolerance ?? 2.0;
  const usedBookIdx = new Set<number>();
  const items: ReconMatchItem[] = [];

  for (const ext of params.externalRows) {
    const extDr = Number.isFinite(Number(ext.debit)) ? Math.abs(Number(ext.debit)) : 0;
    const extCr = Number.isFinite(Number(ext.credit)) ? Math.abs(Number(ext.credit)) : 0;
    const extAmt = round2(extDr > 0 ? extDr : extCr);
    if (extAmt <= 0) continue;
    const extSide: "Dr" | "Cr" = extDr > 0 ? "Dr" : "Cr";
    const eMs = dateMs(ext.date);

    let bestIdx = -1;
    let bestScore = -1;
    let bestStatus: ReconMatchItem["status"] = "MISSING_IN_BOOKS";
    let bestDateDiff = 0;
    let bestAmtDiff = 0;

    for (let i = 0; i < params.bookRows.length; i++) {
      if (usedBookIdx.has(i)) continue;
      const bk = params.bookRows[i];
      const bkDr = Number.isFinite(Number(bk.debit)) ? Math.abs(Number(bk.debit)) : 0;
      const bkCr = Number.isFinite(Number(bk.credit)) ? Math.abs(Number(bk.credit)) : 0;
      const bkAmt = round2(bkDr > 0 ? bkDr : bkCr);
      const bkSide: "Dr" | "Cr" = bkDr > 0 ? "Dr" : "Cr";
      const bMs = dateMs(bk.date);
      const dDiff = eMs !== null && bMs !== null ? Math.abs(Math.round((eMs - bMs) / 86400000)) : 999;
      const aDiff = round2(Math.abs(extAmt - bkAmt));

      // Skip totally unrelated rows
      if (dDiff > maxDays * 3 && aDiff > Math.max(tol, extAmt * 0.25)) continue;
      if (aDiff > Math.max(100, extAmt * 0.35)) continue;

      const sameAmt = aDiff <= tol;
      // Party ledger statement from counterparty is normally mirrored (their Dr = our Cr); bank statement debit = our Cr bank
      const expectedBookSide: "Dr" | "Cr" = extSide === "Dr" ? "Cr" : "Dr";
      const isExpectedSide = bkSide === expectedBookSide;
      const overlapCount = tokenOverlap(
        `${ext.narration} ${ext.refNo || ""}`,
        `${bk.narration} ${bk.refNo || ""} ${bk.voucherNo || ""}`
      ).length;

      let score = 0;
      let status: ReconMatchItem["status"];
      if (sameAmt && dDiff <= maxDays && isExpectedSide) {
        status = "MATCHED";
        score = 100 - dDiff * 3 + overlapCount * 4;
      } else if (sameAmt && dDiff <= maxDays && !isExpectedSide) {
        status = "SIDE_MISMATCH";
        score = 72 - dDiff * 2 + overlapCount * 4;
      } else if (sameAmt && dDiff > maxDays) {
        status = "DATE_DIFF";
        score = 62 - Math.min(20, dDiff) + overlapCount * 4;
      } else if (!sameAmt && dDiff <= maxDays && isExpectedSide) {
        status = "AMOUNT_DIFF";
        score = 55 - Math.min(25, aDiff / Math.max(1, extAmt) * 50) + overlapCount * 5;
      } else {
        continue;
      }

      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
        bestStatus = status;
        bestDateDiff = dDiff === 999 ? 0 : dDiff;
        bestAmtDiff = aDiff;
      }
    }

    if (bestIdx >= 0) {
      usedBookIdx.add(bestIdx);
      const bk = params.bookRows[bestIdx];
      items.push({
        status: bestStatus,
        external: ext,
        book: bk,
        dateDiffDays: bestDateDiff,
        amountDiff: bestAmtDiff,
        aiExplanation: explainPair(ext, bk, bestStatus, bestDateDiff, bestAmtDiff),
      });
    } else {
      items.push({
        status: "MISSING_IN_BOOKS",
        external: ext,
        book: null,
        dateDiffDays: 0,
        amountDiff: extAmt,
        aiExplanation: `Present in uploaded ${params.mode === "BANK" ? "Bank Statement" : "Party Ledger"} (${ext.date}, ₹${extAmt.toFixed(2)}) but not found in books — check narration "${ext.narration.slice(0, 60)}".`,
      });
    }
  }

  for (let i = 0; i < params.bookRows.length; i++) {
    if (usedBookIdx.has(i)) continue;
    const bk = params.bookRows[i];
    const bkAmt = round2(bk.debit > 0 ? bk.debit : bk.credit);
    items.push({
      status: "EXTRA_IN_BOOKS",
      external: null,
      book: bk,
      dateDiffDays: 0,
      amountDiff: bkAmt,
      aiExplanation: `Recorded in Books (${bk.voucherNo || bk.date}, ₹${bkAmt.toFixed(2)}) but missing from uploaded statement — verify unpresented cheque, pending bill, or duplicate entry.`,
    });
  }

  const extNet = round2(
    params.externalRows.reduce((s, r) => {
      const dr = Number.isFinite(Number(r.debit)) ? Number(r.debit) : 0;
      const cr = Number.isFinite(Number(r.credit)) ? Number(r.credit) : 0;
      return s + (dr - cr);
    }, 0)
  );
  const bkNet = round2(
    params.bookRows.reduce((s, r) => {
      const dr = Number.isFinite(Number(r.debit)) ? Number(r.debit) : 0;
      const cr = Number.isFinite(Number(r.credit)) ? Number(r.credit) : 0;
      return s + (dr - cr);
    }, 0)
  );
  const matchedCount = items.filter((x) => x.status === "MATCHED").length;
  const mistakeCount = items.filter((x) => x.status === "SIDE_MISMATCH" || x.status === "AMOUNT_DIFF" || x.status === "DATE_DIFF").length;
  const missingInBooksCount = items.filter((x) => x.status === "MISSING_IN_BOOKS").length;
  const extraInBooksCount = items.filter((x) => x.status === "EXTRA_IN_BOOKS").length;

  const aiVerdict =
    mistakeCount === 0 && missingInBooksCount === 0 && extraInBooksCount === 0
      ? `100% Reconciled! All ${matchedCount} entries match cleanly between the uploaded document and books.`
      : `Reconciliation complete: ${matchedCount} Matched ✓, ${mistakeCount} Mismatch/Mistake(s) to check, ${missingInBooksCount} Missing in Books, ${extraInBooksCount} Extra in Books (Net Diff: ₹${Math.abs(round2(extNet + bkNet)).toLocaleString("en-IN")}).`;

  return {
    items,
    summary: {
      externalCount: params.externalRows.length,
      bookCount: params.bookRows.length,
      matchedCount,
      mistakeCount,
      missingInBooksCount,
      extraInBooksCount,
      externalClosingNet: extNet,
      bookClosingNet: bkNet,
      closingDifference: round2(extNet + bkNet),
    },
    aiVerdict,
  };
}
