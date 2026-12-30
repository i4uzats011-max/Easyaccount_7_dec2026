/**
 * Pure GST Summary & Electronic Ledger Reconciliation Engine.
 * Reconciles Books/ERP vs GSTN Portal across:
 *   1. GSTR-1 Table 12 (HSN Summary) — 3-pass matching (Exact, UQC mismatch, Rate mismatch)
 *   2. GSTR-1 Table 13 (Documents Issued) — Nature match + missing serial sequence gap detection
 *   3. GSTR-1 Table 8 (Nil / Exempt / Non-GST)
 *   4. All 5 GST Electronic Ledgers (Credit PMT-02, Cash PMT-05, Liability PMT-01, Reversal 4B2, RCM)
 *      vs Filed GSTR-3B vs Books/ERP Monthly Matrix
 */

export interface BooksHsnInput {
  hsn: string;
  desc?: string;
  uqc: string;
  gstRate?: number;
  qty: number;
  txval: number;
  iamt: number;
  camt: number;
  samt: number;
  csamt?: number;
}

export interface PortalHsnInput {
  hsn: string;
  desc?: string;
  uqc: string;
  qty: number;
  rate: number;
  txval: number;
  iamt: number;
  camt: number;
  samt: number;
  csamt?: number;
  bucket?: string;
}

export type HsnReconStatus =
  | "RECONCILED"
  | "VALUE_MISMATCH"
  | "QTY_MISMATCH"
  | "UQC_MISMATCH"
  | "RATE_MISMATCH"
  | "BOOKS_ONLY"
  | "PORTAL_ONLY"
  | "PORTAL_PENDING";

export interface HsnReconRow {
  key: string;
  hsn: string;
  desc: string;
  uqc: string;
  portalUqc: string;
  rate: number;
  portalRate: number | null;
  portalBucket: string;
  booksQty: number;
  portalQty: number;
  qtyDiff: number;
  booksTxval: number;
  portalTxval: number;
  txvalDiff: number;
  booksIgst: number;
  booksCgst: number;
  booksSgst: number;
  booksTax: number;
  portalIgst: number;
  portalCgst: number;
  portalSgst: number;
  portalTax: number;
  taxDiff: number;
  status: HsnReconStatus;
  reason: string;
}

export interface HsnReconResult {
  portalSynced: boolean;
  rows: HsnReconRow[];
  kpis: {
    totalCodes: number;
    reconciled: number;
    mismatched: number;
    booksOnly: number;
    portalOnly: number;
    pending: number;
    booksTxval: number;
    portalTxval: number;
    txvalDiff: number;
    booksTax: number;
    portalTax: number;
    taxDiff: number;
  };
}

export interface BooksDocInput {
  docType: string;
  fromNo: string;
  toNo: string;
  totalNum: number;
  cancelled: number;
  netIssued: number;
  missingGapsCount?: number;
  missingGapsSample?: string[];
}

export interface PortalDocInput {
  docNum: number;
  docType: string;
  fromNo: string;
  toNo: string;
  totalNum: number;
  cancelled: number;
  netIssued: number;
}

export type DocReconStatus =
  | "RECONCILED"
  | "NET_MISMATCH"
  | "CANCEL_MISMATCH"
  | "SEQUENCE_GAP"
  | "BOOKS_ONLY"
  | "PORTAL_ONLY"
  | "PORTAL_PENDING";

export interface DocReconRow {
  key: string;
  docType: string;
  booksFrom: string;
  booksTo: string;
  portalFrom: string;
  portalTo: string;
  booksTotal: number;
  portalTotal: number;
  booksCancelled: number;
  portalCancelled: number;
  booksNet: number;
  portalNet: number;
  netDiff: number;
  missingGapsCount: number;
  missingGapsSample: string[];
  status: DocReconStatus;
  reason: string;
}

export interface NilSummaryInput {
  splyType: string;
  nilAmt: number;
  exemptAmt: number;
  nonGstAmt: number;
}

export interface NilReconRow {
  splyType: string;
  booksNil: number;
  portalNil: number;
  booksExempt: number;
  portalExempt: number;
  booksNonGst: number;
  portalNonGst: number;
  totalDiff: number;
  status: "RECONCILED" | "MISMATCH" | "BOOKS_ONLY" | "PORTAL_ONLY" | "PORTAL_PENDING";
}

export interface BooksMonthly3bSummary {
  period: string;
  outwardTaxable: number;
  outwardIgst: number;
  outwardCgst: number;
  outwardSgst: number;
  outwardTaxTotal: number;
  itcIgst: number;
  itcCgst: number;
  itcSgst: number;
  itcTotal: number;
  rcmTaxTotal: number;
  salesCount: number;
  purchaseCount: number;
}

function r2(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

const UQC_ALIASES: Record<string, string> = {
  KG: "KGS",
  KGS: "KGS",
  KILOGRAM: "KGS",
  KILOGRAMS: "KGS",
  PC: "PCS",
  PCS: "PCS",
  PIECE: "PCS",
  PIECES: "PCS",
  NO: "NOS",
  NOS: "NOS",
  NUM: "NOS",
  NUMBER: "NOS",
  NUMBERS: "NOS",
  UNIT: "UNT",
  UNITS: "UNT",
  UNT: "UNT",
  MTR: "MTR",
  METER: "MTR",
  METERS: "MTR",
  METRE: "MTR",
  METRES: "MTR",
  LTR: "LTR",
  LITRE: "LTR",
  LITRES: "LTR",
  LITER: "LTR",
  TON: "TON",
  MT: "MTS",
  MTS: "MTS",
  BOX: "BOX",
  BOXES: "BOX",
  BAG: "BAG",
  BAGS: "BAG",
  SET: "SET",
  SETS: "SET",
  PKT: "PAC",
  PAC: "PAC",
  PACK: "PAC",
  PACKS: "PAC",
  DOZ: "DOZ",
  DOZEN: "DOZ",
  ROL: "ROL",
  ROLL: "ROL",
  ROLLS: "ROL",
  SQM: "SQM",
  SQF: "SQF",
  PAIR: "PRS",
  PAIRS: "PRS",
  PRS: "PRS",
  OTHER: "OTH",
  OTHERS: "OTH",
  OTH: "OTH",
  NA: "OTH",
};

/** Normalizes ERP / GSTN UQC codes (e.g. "KGS-KILOGRAMS" -> "KGS", "PIECE" -> "PCS"). */
export function normalizeUqc(raw: string): string {
  const s = String(raw || "").trim().toUpperCase();
  if (!s) return "OTH";
  const prefix = s.split(/[\s\-_/]/)[0] || s;
  return UQC_ALIASES[s] ?? UQC_ALIASES[prefix] ?? prefix.slice(0, 8);
}

/** Returns current IST calendar month as MMYYYY (e.g., "122026"). */
export function currentIstMmYyyy(nowMs: number = Date.now()): string {
  const ist = new Date(nowMs + 330 * 60_000);
  const mm = String(ist.getUTCMonth() + 1).padStart(2, "0");
  const yy = String(ist.getUTCFullYear());
  return `${mm}${yy}`;
}

function periodRank(mmYyyy: string): number {
  if (!/^(0[1-9]|1[0-2])\d{4}$/.test(mmYyyy)) return 0;
  return Number(mmYyyy.slice(2)) * 12 + Number(mmYyyy.slice(0, 2));
}

/** Clamps any MMYYYY string so it never points into a future month past today (IST). */
export function clampMmYyyyToCurrentIst(period: string, nowMs: number = Date.now()): string {
  const maxP = currentIstMmYyyy(nowMs);
  const clean = String(period || "").replace(/\D/g, "").slice(0, 6);
  if (!/^(0[1-9]|1[0-2])\d{4}$/.test(clean)) return maxP;
  return periodRank(clean) > periodRank(maxP) ? maxP : clean;
}

/** True 3-pass reconciliation of Books Table 12 HSN vs Portal Table 12 HSN. */
export function reconcileHsnSummaries(
  booksInput: BooksHsnInput[],
  portalInput: PortalHsnInput[],
  portalSynced: boolean,
  tolerance = 10
): HsnReconResult {
  const normalizeHsn = (h: string) => String(h || "").replace(/\s+/g, "").toUpperCase() || "NA";

  // Roll up Books by (hsn, normUqc, rate)
  const bAgg = new Map<string, BooksHsnInput & { normUqc: string; normHsn: string; rateNum: number; used: boolean }>();
  for (const row of booksInput) {
    const normHsn = normalizeHsn(row.hsn);
    const normUqc = normalizeUqc(row.uqc);
    const rateNum = r2(row.gstRate ?? 0);
    const k = `${normHsn}|${normUqc}|${rateNum}`;
    const prev = bAgg.get(k);
    if (prev) {
      prev.qty = r2(prev.qty + (row.qty || 0));
      prev.txval = r2(prev.txval + (row.txval || 0));
      prev.iamt = r2(prev.iamt + (row.iamt || 0));
      prev.camt = r2(prev.camt + (row.camt || 0));
      prev.samt = r2(prev.samt + (row.samt || 0));
      if (!prev.desc && row.desc) prev.desc = row.desc;
    } else {
      bAgg.set(k, {
        ...row,
        normHsn,
        normUqc,
        rateNum,
        qty: r2(row.qty || 0),
        txval: r2(row.txval || 0),
        iamt: r2(row.iamt || 0),
        camt: r2(row.camt || 0),
        samt: r2(row.samt || 0),
        used: false,
      });
    }
  }

  // Roll up Portal (combines B2B + B2C split rows for same HSN/UQC/Rate so Books compares apples-to-apples)
  const pAgg = new Map<string, PortalHsnInput & { normUqc: string; normHsn: string; rateNum: number; buckets: Set<string>; used: boolean }>();
  for (const row of portalInput) {
    const normHsn = normalizeHsn(row.hsn);
    const normUqc = normalizeUqc(row.uqc);
    const rateNum = r2(row.rate ?? 0);
    const k = `${normHsn}|${normUqc}|${rateNum}`;
    const bkt = String(row.bucket || "ALL").toUpperCase();
    const prev = pAgg.get(k);
    if (prev) {
      prev.qty = r2(prev.qty + (row.qty || 0));
      prev.txval = r2(prev.txval + (row.txval || 0));
      prev.iamt = r2(prev.iamt + (row.iamt || 0));
      prev.camt = r2(prev.camt + (row.camt || 0));
      prev.samt = r2(prev.samt + (row.samt || 0));
      prev.buckets.add(bkt);
      if (!prev.desc && row.desc) prev.desc = row.desc;
    } else {
      pAgg.set(k, {
        ...row,
        normHsn,
        normUqc,
        rateNum,
        qty: r2(row.qty || 0),
        txval: r2(row.txval || 0),
        iamt: r2(row.iamt || 0),
        camt: r2(row.camt || 0),
        samt: r2(row.samt || 0),
        buckets: new Set([bkt]),
        used: false,
      });
    }
  }

  const out: HsnReconRow[] = [];
  const pushMatched = (
    b: BooksHsnInput & { normUqc: string; normHsn: string; rateNum: number },
    p: PortalHsnInput & { normUqc: string; normHsn: string; rateNum: number; buckets: Set<string> },
    kind: "EXACT" | "UQC" | "RATE"
  ) => {
    const booksTax = r2(b.iamt + b.camt + b.samt);
    const portalTax = r2(p.iamt + p.camt + p.samt);
    const txvalDiff = r2(b.txval - p.txval);
    const taxDiff = r2(booksTax - portalTax);
    const qtyDiff = r2(b.qty - p.qty);
    let status: HsnReconStatus = "RECONCILED";
    let reason = "Exact match (HSN, UQC, Rate, Taxable & Tax)";
    if (kind === "UQC") {
      status = "UQC_MISMATCH";
      reason = `UQC mismatch: Books ${b.normUqc} vs Portal ${p.normUqc}`;
    } else if (kind === "RATE") {
      status = "RATE_MISMATCH";
      reason = `GST Rate mismatch: Books ${b.rateNum}% vs Portal ${p.rateNum}%`;
    } else if (Math.abs(txvalDiff) > tolerance || Math.abs(taxDiff) > tolerance) {
      status = "VALUE_MISMATCH";
      reason = `Taxable Δ ₹${txvalDiff.toFixed(2)} • Tax Δ ₹${taxDiff.toFixed(2)}`;
    } else if (Math.abs(qtyDiff) > 0.01) {
      status = "QTY_MISMATCH";
      reason = `Quantity mismatch: Δ ${qtyDiff.toFixed(2)} ${b.normUqc}`;
    }
    out.push({
      key: `${b.normHsn}|${b.normUqc}|${b.rateNum}|${p.normUqc}|${p.rateNum}`,
      hsn: b.normHsn,
      desc: b.desc || p.desc || "",
      uqc: b.normUqc,
      portalUqc: p.normUqc,
      rate: b.rateNum,
      portalRate: p.rateNum,
      portalBucket: Array.from(p.buckets).sort().join("+"),
      booksQty: b.qty,
      portalQty: p.qty,
      qtyDiff,
      booksTxval: b.txval,
      portalTxval: p.txval,
      txvalDiff,
      booksIgst: b.iamt,
      booksCgst: b.camt,
      booksSgst: b.samt,
      booksTax,
      portalIgst: p.iamt,
      portalCgst: p.camt,
      portalSgst: p.samt,
      portalTax,
      taxDiff,
      status,
      reason,
    });
  };

  // Pass 1: Exact (hsn, normUqc, rate)
  for (const [k, b] of bAgg.entries()) {
    const p = pAgg.get(k);
    if (p && !p.used) {
      b.used = true;
      p.used = true;
      pushMatched(b, p, "EXACT");
    }
  }
  // Pass 2: Same (hsn, rate), different UQC
  for (const b of bAgg.values()) {
    if (b.used) continue;
    const cand = Array.from(pAgg.values()).find(
      (p) => !p.used && p.normHsn === b.normHsn && p.rateNum === b.rateNum
    );
    if (cand) {
      b.used = true;
      cand.used = true;
      pushMatched(b, cand, "UQC");
    }
  }
  // Pass 3: Same HSN, different Rate
  for (const b of bAgg.values()) {
    if (b.used) continue;
    const cand = Array.from(pAgg.values()).find((p) => !p.used && p.normHsn === b.normHsn);
    if (cand) {
      b.used = true;
      cand.used = true;
      pushMatched(b, cand, "RATE");
    }
  }

  // Remaining Books rows
  for (const b of bAgg.values()) {
    if (b.used) continue;
    const booksTax = r2(b.iamt + b.camt + b.samt);
    out.push({
      key: `b|${b.normHsn}|${b.normUqc}|${b.rateNum}`,
      hsn: b.normHsn,
      desc: b.desc || "",
      uqc: b.normUqc,
      portalUqc: "—",
      rate: b.rateNum,
      portalRate: null,
      portalBucket: "—",
      booksQty: b.qty,
      portalQty: 0,
      qtyDiff: b.qty,
      booksTxval: b.txval,
      portalTxval: 0,
      txvalDiff: b.txval,
      booksIgst: b.iamt,
      booksCgst: b.camt,
      booksSgst: b.samt,
      booksTax,
      portalIgst: 0,
      portalCgst: 0,
      portalSgst: 0,
      portalTax: 0,
      taxDiff: booksTax,
      status: portalSynced ? "BOOKS_ONLY" : "PORTAL_PENDING",
      reason: portalSynced
        ? "In ERP Books, missing from Portal Table 12 HSN"
        : "Portal Table 12 (hsnsum) not synced for this period yet",
    });
  }

  // Remaining Portal rows
  for (const p of pAgg.values()) {
    if (p.used) continue;
    const portalTax = r2(p.iamt + p.camt + p.samt);
    out.push({
      key: `p|${p.normHsn}|${p.normUqc}|${p.rateNum}`,
      hsn: p.normHsn,
      desc: p.desc || "",
      uqc: "—",
      portalUqc: p.normUqc,
      rate: p.rateNum,
      portalRate: p.rateNum,
      portalBucket: Array.from(p.buckets).sort().join("+"),
      booksQty: 0,
      portalQty: p.qty,
      qtyDiff: r2(-p.qty),
      booksTxval: 0,
      portalTxval: p.txval,
      txvalDiff: r2(-p.txval),
      booksIgst: 0,
      booksCgst: 0,
      booksSgst: 0,
      booksTax: 0,
      portalIgst: p.iamt,
      portalCgst: p.camt,
      portalSgst: p.samt,
      portalTax,
      taxDiff: r2(-portalTax),
      status: "PORTAL_ONLY",
      reason: "On Portal Table 12 HSN, missing from ERP Sales/CN/DN lines",
    });
  }

  // Sort mismatches first, then highest taxable value
  const rank: Record<HsnReconStatus, number> = {
    VALUE_MISMATCH: 0,
    RATE_MISMATCH: 1,
    UQC_MISMATCH: 2,
    BOOKS_ONLY: 3,
    PORTAL_ONLY: 4,
    QTY_MISMATCH: 5,
    PORTAL_PENDING: 6,
    RECONCILED: 7,
  };
  out.sort(
    (a, b) =>
      rank[a.status] - rank[b.status] ||
      Math.max(Math.abs(b.booksTxval), Math.abs(b.portalTxval)) -
        Math.max(Math.abs(a.booksTxval), Math.abs(a.portalTxval))
  );

  const booksTxval = r2(out.reduce((s, r) => s + r.booksTxval, 0));
  const portalTxval = r2(out.reduce((s, r) => s + r.portalTxval, 0));
  const booksTax = r2(out.reduce((s, r) => s + r.booksTax, 0));
  const portalTax = r2(out.reduce((s, r) => s + r.portalTax, 0));

  return {
    portalSynced,
    rows: out,
    kpis: {
      totalCodes: out.length,
      reconciled: out.filter((r) => r.status === "RECONCILED").length,
      mismatched: out.filter((r) =>
        ["VALUE_MISMATCH", "QTY_MISMATCH", "UQC_MISMATCH", "RATE_MISMATCH"].includes(r.status)
      ).length,
      booksOnly: out.filter((r) => r.status === "BOOKS_ONLY").length,
      portalOnly: out.filter((r) => r.status === "PORTAL_ONLY").length,
      pending: out.filter((r) => r.status === "PORTAL_PENDING").length,
      booksTxval,
      portalTxval,
      txvalDiff: r2(booksTxval - portalTxval),
      booksTax,
      portalTax,
      taxDiff: r2(booksTax - portalTax),
    },
  };
}

/** Detects missing sequence gaps inside voucher serial prefixes (e.g. HMO/26-27/01..177 with 158 vouchers = 19 gaps). */
export function detectDocSequenceGaps(voucherNumbers: string[]): {
  missingGapsCount: number;
  missingGapsSample: string[];
} {
  const byPrefix = new Map<string, { nums: Set<number>; min: number; max: number; padLen: number }>();
  for (const raw of voucherNumbers) {
    const s = String(raw || "").trim();
    const m = s.match(/^(.*?)(\d+)$/);
    if (!m) continue;
    const prefix = m[1];
    const numStr = m[2];
    const n = Number(numStr);
    if (!Number.isFinite(n) || n <= 0) continue;
    const cur = byPrefix.get(prefix);
    if (cur) {
      cur.nums.add(n);
      if (n < cur.min) cur.min = n;
      if (n > cur.max) cur.max = n;
      if (numStr.length > cur.padLen) cur.padLen = numStr.length;
    } else {
      byPrefix.set(prefix, { nums: new Set([n]), min: n, max: n, padLen: numStr.length });
    }
  }

  let totalGaps = 0;
  const sample: string[] = [];
  for (const [prefix, info] of byPrefix.entries()) {
    const span = info.max - info.min + 1;
    // Ignore weird non-sequential outlier spikes (e.g. random bill numbers > 10000 apart)
    if (span <= 0 || span > 5000 || info.nums.size < 2) continue;
    for (let x = info.min; x <= info.max; x += 1) {
      if (!info.nums.has(x)) {
        totalGaps += 1;
        if (sample.length < 15) {
          sample.push(`${prefix}${String(x).padStart(info.padLen, "0")}`);
        }
      }
    }
  }
  return { missingGapsCount: totalGaps, missingGapsSample: sample };
}

function normDocNature(raw: string): string {
  const s = String(raw || "").toLowerCase();
  if (s.includes("credit")) return "Credit Note";
  if (s.includes("debit")) return "Debit Note";
  if (s.includes("outward") || s.includes("sales") || s.includes("tax invoice")) return "Invoices for outward supply";
  if (s.includes("inward") || s.includes("rcm")) return "Invoices for inward supply (RCM)";
  return raw || "Other Document";
}

/** Reconciles Books Table 13 Documents Issued vs Portal Table 13 dociss. */
export function reconcileDocSummaries(
  booksDocs: BooksDocInput[],
  portalDocs: PortalDocInput[],
  portalSynced: boolean
): DocReconRow[] {
  const pByNature = new Map<string, { from: string; to: string; total: number; cancelled: number; net: number; used: boolean }>();
  for (const p of portalDocs) {
    const k = normDocNature(p.docType);
    const cur = pByNature.get(k);
    if (cur) {
      cur.total += p.totalNum;
      cur.cancelled += p.cancelled;
      cur.net += p.netIssued;
      if (p.fromNo && (!cur.from || p.fromNo.localeCompare(cur.from, undefined, { numeric: true }) < 0)) cur.from = p.fromNo;
      if (p.toNo && (!cur.to || p.toNo.localeCompare(cur.to, undefined, { numeric: true }) > 0)) cur.to = p.toNo;
    } else {
      pByNature.set(k, {
        from: p.fromNo || "—",
        to: p.toNo || "—",
        total: p.totalNum,
        cancelled: p.cancelled,
        net: p.netIssued,
        used: false,
      });
    }
  }

  const rows: DocReconRow[] = [];
  for (const b of booksDocs) {
    const k = normDocNature(b.docType);
    const p = pByNature.get(k);
    const gaps = b.missingGapsCount ?? 0;
    if (p) {
      p.used = true;
      const netDiff = b.netIssued - p.net;
      const cancelDiff = b.cancelled - p.cancelled;
      let status: DocReconStatus = "RECONCILED";
      let reason = "Total, Cancelled & Net Issued match Portal";
      if (netDiff !== 0) {
        status = "NET_MISMATCH";
        reason = `Net issued mismatch: Books ${b.netIssued} vs Portal ${p.net}`;
      } else if (cancelDiff !== 0) {
        status = "CANCEL_MISMATCH";
        reason = `Cancelled count mismatch: Books ${b.cancelled} vs Portal ${p.cancelled}`;
      } else if (gaps > 0) {
        status = "SEQUENCE_GAP";
        reason = `Matched Portal count, but ${gaps} serial number(s) missing in Books sequence`;
      }
      rows.push({
        key: k,
        docType: k,
        booksFrom: b.fromNo,
        booksTo: b.toNo,
        portalFrom: p.from,
        portalTo: p.to,
        booksTotal: b.totalNum,
        portalTotal: p.total,
        booksCancelled: b.cancelled,
        portalCancelled: p.cancelled,
        booksNet: b.netIssued,
        portalNet: p.net,
        netDiff,
        missingGapsCount: gaps,
        missingGapsSample: b.missingGapsSample ?? [],
        status,
        reason,
      });
    } else {
      rows.push({
        key: k,
        docType: k,
        booksFrom: b.fromNo,
        booksTo: b.toNo,
        portalFrom: "—",
        portalTo: "—",
        booksTotal: b.totalNum,
        portalTotal: 0,
        booksCancelled: b.cancelled,
        portalCancelled: 0,
        booksNet: b.netIssued,
        portalNet: 0,
        netDiff: b.netIssued,
        missingGapsCount: gaps,
        missingGapsSample: b.missingGapsSample ?? [],
        status: portalSynced ? "BOOKS_ONLY" : gaps > 0 ? "SEQUENCE_GAP" : "PORTAL_PENDING",
        reason: portalSynced
          ? "In ERP Books, missing from Portal Table 13"
          : gaps > 0
            ? `${gaps} serial gap(s) detected in Books (${(b.missingGapsSample ?? []).slice(0, 3).join(", ")}${gaps > 3 ? "…" : ""}) • Portal dociss not synced yet`
            : "Portal Table 13 (dociss) not synced yet",
      });
    }
  }

  for (const [k, p] of pByNature.entries()) {
    if (p.used) continue;
    rows.push({
      key: `p|${k}`,
      docType: k,
      booksFrom: "—",
      booksTo: "—",
      portalFrom: p.from,
      portalTo: p.to,
      booksTotal: 0,
      portalTotal: p.total,
      booksCancelled: 0,
      portalCancelled: p.cancelled,
      booksNet: 0,
      portalNet: p.net,
      netDiff: -p.net,
      missingGapsCount: 0,
      missingGapsSample: [],
      status: "PORTAL_ONLY",
      reason: "Reported on Portal Table 13, missing from ERP Books",
    });
  }
  return rows;
}

/** Reconciles Books Table 8 (Nil / Exempt / Non-GST) vs Portal Table 8. */
export function reconcileNilSummaries(
  booksNil: NilSummaryInput[],
  portalNil: NilSummaryInput[],
  portalSynced: boolean
): NilReconRow[] {
  const keys = new Set<string>();
  const bMap = new Map(booksNil.map((x) => [x.splyType.toUpperCase(), x]));
  const pMap = new Map(portalNil.map((x) => [x.splyType.toUpperCase(), x]));
  for (const k of bMap.keys()) keys.add(k);
  for (const k of pMap.keys()) keys.add(k);
  return Array.from(keys)
    .sort()
    .map((k) => {
      const b = bMap.get(k);
      const p = pMap.get(k);
      const bTot = (b?.nilAmt ?? 0) + (b?.exemptAmt ?? 0) + (b?.nonGstAmt ?? 0);
      const pTot = (p?.nilAmt ?? 0) + (p?.exemptAmt ?? 0) + (p?.nonGstAmt ?? 0);
      const diff = r2(bTot - pTot);
      let status: NilReconRow["status"] = "RECONCILED";
      if (b && !p) status = portalSynced ? "BOOKS_ONLY" : "PORTAL_PENDING";
      else if (!b && p) status = "PORTAL_ONLY";
      else if (Math.abs(diff) > 10) status = "MISMATCH";
      return {
        splyType: k,
        booksNil: r2(b?.nilAmt ?? 0),
        portalNil: r2(p?.nilAmt ?? 0),
        booksExempt: r2(b?.exemptAmt ?? 0),
        portalExempt: r2(p?.exemptAmt ?? 0),
        booksNonGst: r2(b?.nonGstAmt ?? 0),
        portalNonGst: r2(p?.nonGstAmt ?? 0),
        totalDiff: diff,
        status,
      };
    });
}
