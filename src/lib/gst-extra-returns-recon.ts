/**
 * Official GSTN Portal Table-by-Table Reconciliation Engine for ALL remaining statutory GST returns:
 * CMP-08, GSTR-4, GSTR-5, GSTR-5A, GSTR-6 (ISD), GSTR-7 (TDS), GSTR-8 (TCS), GSTR-10 (Final), GSTR-11 (UIN), ITC-04 (Job Work).
 *
 * Pure module (zero DB/browser dependencies) — unit-testable and honest (Portal shows "—" until official JSON is imported).
 */

export type ExtraGstReturnKey =
  | "CMP08"
  | "GSTR4"
  | "GSTR5"
  | "GSTR5A"
  | "GSTR6"
  | "GSTR7"
  | "GSTR8"
  | "GSTR10"
  | "GSTR11"
  | "ITC04";

export interface ExtraReturnVoucherLite {
  id: string;
  voucher_type: string;
  posting_date: string;
  party_gstin?: string | null;
  taxable_amount?: string | number | null;
  gst_amount?: string | number | null;
  igst_amount?: string | number | null;
  cgst_amount?: string | number | null;
  sgst_amount?: string | number | null;
  tds_amount?: string | number | null;
  is_import?: boolean | null;
  is_rcm?: boolean | null;
  is_itc_reversed?: boolean | null;
  gst_return_section?: string | null;
  voucher_sub_type?: string | null;
  status?: string | null;
}

export interface ExtraReturnTableRow {
  code: string;
  title: string;
  booksCount: number;
  booksTaxable: number;
  booksIgst: number;
  booksCgst: number;
  booksSgst: number;
  booksTax: number;
  portalCount: number;
  portalTaxable: number;
  portalIgst: number;
  portalCgst: number;
  portalSgst: number;
  portalTax: number;
  diffTax: number;
  status: "RECONCILED" | "MISMATCH" | "BOOKS_ONLY" | "PORTAL_ONLY" | "PORTAL_PENDING" | "NIL";
  note: string;
}

export interface ExtraReturnSchemaSpec {
  key: ExtraGstReturnKey;
  code: string;
  title: string;
  frequency: string;
  dueDate: string;
  section: string;
  applicableProfiles: string[];
  portalJsonHint: string;
  tables: Array<{ code: string; title: string }>;
}

export const EXTRA_GST_RETURN_SCHEMAS: ExtraReturnSchemaSpec[] = [
  {
    key: "CMP08",
    code: "CMP-08",
    title: "Composition Quarterly Self-Assessed Tax",
    frequency: "Quarterly",
    dueDate: "18th after quarter end",
    section: "Sec 10 / Rule 62",
    applicableProfiles: ["COMPOSITION"],
    portalJsonHint: "Services → Returns → CMP-08 → Download / JSON",
    tables: [
      { code: "3.1", title: "3.1 — Outward Supplies (incl. Exempt)" },
      { code: "3.2", title: "3.2 — Inward Supplies Attracting Reverse Charge (RCM)" },
      { code: "3.3", title: "3.3 — Tax Payable (Composition + RCM)" },
      { code: "3.4", title: "3.4 — Interest Payable, if any" },
    ],
  },
  {
    key: "GSTR4",
    code: "GSTR-4",
    title: "Composition Annual Return",
    frequency: "Annual",
    dueDate: "30th June after FY",
    section: "Sec 39(2) / Rule 62",
    applicableProfiles: ["COMPOSITION"],
    portalJsonHint: "Services → Returns → GSTR-4 (Annual) → Offline JSON",
    tables: [
      { code: "4A", title: "4A — Inward from Registered Suppliers (Non-RCM)" },
      { code: "4B", title: "4B — Inward from Registered Suppliers (RCM)" },
      { code: "4C", title: "4C — Inward from Unregistered Suppliers" },
      { code: "4D", title: "4D — Import of Services (RCM)" },
      { code: "5", title: "5 — Summary of CMP-08 Self-Assessed Liability" },
      { code: "6", title: "6 — Tax Rate-Wise Outward & RCM Liability" },
      { code: "7", title: "7 — TDS / TCS Credit Received" },
    ],
  },
  {
    key: "GSTR5",
    code: "GSTR-5",
    title: "Non-Resident Taxable Person (NRTP)",
    frequency: "Monthly",
    dueDate: "13th of next month / 7d post-reg",
    section: "Sec 39(5) / Rule 63",
    applicableProfiles: ["NRTP"],
    portalJsonHint: "Services → Returns → GSTR-5 → Download JSON",
    tables: [
      { code: "3", title: "3 — Inputs / Capital Goods Imported (BOE)" },
      { code: "4", title: "4 — Amendments to Imported Goods (3A)" },
      { code: "5", title: "5 — Taxable Outward Supplies (B2B Registered)" },
      { code: "6", title: "6 — Taxable Outward Supplies (B2CL Inter-State)" },
      { code: "7", title: "7 — Taxable Outward Supplies (B2CS Others)" },
      { code: "8", title: "8 — Amendments to Outward Supplies" },
      { code: "9", title: "9 — Credit / Debit Notes" },
      { code: "10", title: "10 — Total Tax Liability & Payment" },
    ],
  },
  {
    key: "GSTR5A",
    code: "GSTR-5A",
    title: "OIDAR Foreign Digital Service Providers",
    frequency: "Monthly",
    dueDate: "20th of next month",
    section: "Rule 64",
    applicableProfiles: ["OIDAR"],
    portalJsonHint: "Services → Returns → GSTR-5A → Download JSON",
    tables: [
      { code: "5", title: "5 — Taxable Supplies to Non-Taxable Online Recipients" },
      { code: "5A", title: "5A — Amendments to Table 5" },
      { code: "5B", title: "5B — Supplies to Registered Persons" },
      { code: "6", title: "6 — Interest / Late Fee Payable" },
      { code: "7", title: "7 — Tax, Interest & Late Fee Paid" },
    ],
  },
  {
    key: "GSTR6",
    code: "GSTR-6",
    title: "Input Service Distributor (ISD)",
    frequency: "Monthly",
    dueDate: "13th of next month",
    section: "Sec 39(4) / Rule 65",
    applicableProfiles: ["ISD"],
    portalJsonHint: "Services → Returns → GSTR-6 → Download JSON",
    tables: [
      { code: "3", title: "3 — Input Tax Credit Received for Distribution (B2B)" },
      { code: "4", title: "4 — Total ITC Available, Eligible & Ineligible" },
      { code: "5", title: "5 — Distribution of ITC to Recipient Branches (ISD)" },
      { code: "6A", title: "6A — Amendments to Table 3 Inward Invoices (B2BA)" },
      { code: "6B", title: "6B — Credit / Debit Notes Received (CDNR)" },
      { code: "6C", title: "6C — Amendments to Credit / Debit Notes (CDNA)" },
      { code: "7", title: "7 — ISD Credit Mismatch / Redistribution" },
      { code: "8", title: "8 — Redistribution of Wrongly Distributed ITC" },
      { code: "9", title: "9 — Late Fee Payable / Paid" },
    ],
  },
  {
    key: "GSTR7",
    code: "GSTR-7",
    title: "GST TDS Return (Sec 51 Deductors)",
    frequency: "Monthly",
    dueDate: "10th of next month",
    section: "Sec 51 / Rule 66",
    applicableProfiles: ["TDS_DEDUCTOR"],
    portalJsonHint: "Services → Returns → GSTR-7 → Download JSON",
    tables: [
      { code: "3", title: "3 — Details of Tax Deducted at Source (TDS 2%)" },
      { code: "4", title: "4 — Amendments to Table 3 TDS Details" },
      { code: "5", title: "5 — Tax Deduction Liability & Payment" },
      { code: "6", title: "6 — Interest / Late Fee / Refund Claimed" },
    ],
  },
  {
    key: "GSTR8",
    code: "GSTR-8",
    title: "E-Commerce Operator TCS Return (Sec 52)",
    frequency: "Monthly",
    dueDate: "10th of next month",
    section: "Sec 52 / Rule 67",
    applicableProfiles: ["ECOM_OPERATOR"],
    portalJsonHint: "Services → Returns → GSTR-8 → Download JSON",
    tables: [
      { code: "3", title: "3 — Supplies Made Through E-Commerce Operator (TCS 0.5%)" },
      { code: "4", title: "4 — Amendments to Table 3 Supplies" },
      { code: "5", title: "5 — Details of Interest Payable" },
      { code: "6", title: "6 — Tax Collected at Source Payable & Paid" },
    ],
  },
  {
    key: "GSTR10",
    code: "GSTR-10",
    title: "Final Return (On GSTIN Cancellation)",
    frequency: "One-Time",
    dueDate: "3 months from cancellation order",
    section: "Sec 45 / Rule 81",
    applicableProfiles: ["REGULAR", "QRMP", "COMPOSITION", "SEZ_UNIT"],
    portalJsonHint: "Services → Returns → Final Return (GSTR-10) → JSON",
    tables: [
      { code: "7A", title: "7A — Inputs in Stock (with Invoices)" },
      { code: "7B", title: "7B — Inputs in Semi-Finished / Finished Goods" },
      { code: "7C", title: "7C — Capital Goods / Plant & Machinery" },
      { code: "7D", title: "7D — Inputs Held Without Invoices" },
      { code: "8", title: "8 — Amount of Tax Payable & Paid" },
    ],
  },
  {
    key: "GSTR11",
    code: "GSTR-11",
    title: "UIN Embassy / UN Body Refund Statement",
    frequency: "Quarterly",
    dueDate: "28th of next month",
    section: "Rule 82",
    applicableProfiles: ["UIN"],
    portalJsonHint: "Services → Returns → GSTR-11 → Download JSON",
    tables: [
      { code: "3", title: "3 — Inward Supplies Received (B2B Invoices)" },
      { code: "4", title: "4 — Credit / Debit Notes on Inward Supplies" },
    ],
  },
  {
    key: "ITC04",
    code: "ITC-04",
    title: "Job Work Dispatch & Return Statement",
    frequency: "Half-Yearly / Annual",
    dueDate: "25th Oct / 25th Apr",
    section: "Sec 143 / Rule 45(3)",
    applicableProfiles: ["REGULAR", "QRMP", "SEZ_UNIT"],
    portalJsonHint: "Services → Returns → ITC-04 → Download JSON",
    tables: [
      { code: "4", title: "4 — Goods Sent to Job Worker (Challan Dispatch)" },
      { code: "5A", title: "5A — Goods Received Back from Job Worker" },
      { code: "5B", title: "5B — Goods Sent from One Job Worker to Another" },
      { code: "5C", title: "5C — Goods Supplied Directly from Job Worker Premises" },
    ],
  },
];

function r2(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

function n(v: unknown): number {
  const x = Number(v ?? 0);
  return Number.isFinite(x) ? r2(x) : 0;
}

type Bucket = { c: number; tx: number; i: number; cg: number; sg: number; t: number };
const emptyB = (): Bucket => ({ c: 0, tx: 0, i: 0, cg: 0, sg: 0, t: 0 });
const addB = (b: Bucket, tx: number, i: number, cg: number, sg: number, t?: number) => {
  b.c += 1;
  b.tx = r2(b.tx + tx);
  b.i = r2(b.i + i);
  b.cg = r2(b.cg + cg);
  b.sg = r2(b.sg + sg);
  b.t = r2(b.t + (t ?? i + cg + sg));
};

/** Parses uploaded official Portal JSON (flexible shapes) into per-table summary buckets. */
function parsePortalExtraBuckets(key: ExtraGstReturnKey, portalJson?: string | null): Map<string, Bucket> | null {
  if (!portalJson || !portalJson.trim()) return null;
  try {
    const raw = JSON.parse(portalJson) as Record<string, unknown>;
    const root = (raw.data && typeof raw.data === "object" ? raw.data : raw) as Record<string, unknown>;
    const map = new Map<string, Bucket>();
    const eatArr = (tableCode: string, arr: unknown) => {
      if (!Array.isArray(arr)) return;
      const b = map.get(tableCode) ?? emptyB();
      for (const it of arr) {
        if (!it || typeof it !== "object") continue;
        const o = it as Record<string, unknown>;
        const tx = n(o.txval ?? o.amt_ded ?? o.tot_amt ?? o.sup_val ?? o.val);
        const i = n(o.iamt ?? o.igst);
        const cg = n(o.camt ?? o.cgst);
        const sg = n(o.samt ?? o.sgst);
        const t = i + cg + sg;
        addB(b, tx, i, cg, sg, t);
      }
      map.set(tableCode, b);
    };
    const eatObj = (tableCode: string, obj: unknown) => {
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) return;
      const o = obj as Record<string, unknown>;
      const b = map.get(tableCode) ?? emptyB();
      addB(b, n(o.txval ?? o.val), n(o.iamt ?? o.igst), n(o.camt ?? o.cgst), n(o.samt ?? o.sgst));
      map.set(tableCode, b);
    };

    if (key === "CMP08") {
      eatObj("3.1", root.out_sup);
      eatObj("3.2", root.in_sup);
      eatObj("3.3", root.tax_pay);
      eatObj("3.4", root.intr_pay);
    } else if (key === "GSTR4") {
      eatArr("4A", root.b2b);
      eatArr("4B", root.b2br);
      eatArr("4C", root.b2bur);
      eatArr("4D", root.imps);
      eatObj("5", root.cmp08);
      eatArr("6", root.txos);
      eatArr("7", root.tds_tcs);
    } else if (key === "GSTR5") {
      eatArr("3", root.imp_g);
      eatArr("4", root.imp_ga);
      eatArr("5", root.b2b);
      eatArr("6", root.b2cl);
      eatArr("7", root.b2cs);
      eatArr("8", root.b2ba);
      eatArr("9", root.cdnr);
    } else if (key === "GSTR5A") {
      eatArr("5", root.nontax);
      eatArr("5A", root.nontaxa);
      eatArr("5B", root.b2b);
      eatObj("6", root.intr);
    } else if (key === "GSTR6") {
      eatArr("3", root.b2b);
      eatObj("4", root.itc_avl);
      eatArr("5", root.isd);
      eatArr("6A", root.b2ba);
      eatArr("6B", root.cdn);
      eatArr("6C", root.cdna);
    } else if (key === "GSTR7") {
      eatArr("3", root.tds);
      eatArr("4", root.tdsa);
    } else if (key === "GSTR8") {
      eatArr("3", root.tcs);
      eatArr("4", root.tcsa);
    } else if (key === "GSTR10") {
      eatArr("7A", root.goods_inv);
      eatArr("7B", root.goods_semi);
      eatArr("7C", root.cap_goods);
      eatArr("7D", root.goods_noinv);
    } else if (key === "GSTR11") {
      eatArr("3", root.b2b);
      eatArr("4", root.cdn);
    } else if (key === "ITC04") {
      eatArr("4", root.m2jw);
      eatArr("5A", root.table5A);
      eatArr("5B", root.table5B);
      eatArr("5C", root.table5C);
    }
    return map;
  } catch {
    return null;
  }
}

/** Builds official sequential table-by-table reconciliation rows for any of the 10 extra GST returns. */
export function buildExtraReturnRecon(
  key: ExtraGstReturnKey,
  vouchers: ExtraReturnVoucherLite[],
  portalJson?: string | null
): { spec: ExtraReturnSchemaSpec; portalSynced: boolean; rows: ExtraReturnTableRow[] } {
  const spec = EXTRA_GST_RETURN_SCHEMAS.find((s) => s.key === key)!;
  const active = vouchers.filter((v) => (v.status || "POSTED") === "POSTED");
  const books = new Map<string, Bucket>();
  const getB = (c: string) => {
    const x = books.get(c) ?? emptyB();
    books.set(c, x);
    return x;
  };

  for (const v of active) {
    const vt = String(v.voucher_type || "").toUpperCase();
    const sec = String(v.gst_return_section || "").toUpperCase();
    const sub = String(v.voucher_sub_type || "").toLowerCase();
    const tx = n(v.taxable_amount);
    const i = n(v.igst_amount);
    const cg = n(v.cgst_amount);
    const sg = n(v.sgst_amount);
    const tax = n(v.gst_amount) || i + cg + sg;
    const g = String(v.party_gstin || "").trim();
    const isReg = g.length >= 15;
    const isRcm = Boolean(v.is_rcm) || sec.includes("RCM");
    const isImp = Boolean(v.is_import) || sec.startsWith("IMP");

    if (key === "CMP08") {
      if (vt === "SALES") addB(getB("3.1"), tx, i, cg, sg, tax);
      else if ((vt === "PURCHASE" || vt === "EXPENSE") && isRcm) addB(getB("3.2"), tx, i, cg, sg, tax);
    } else if (key === "GSTR4") {
      if (vt === "PURCHASE" || vt === "EXPENSE") {
        if (isImp) addB(getB("4D"), tx, i, cg, sg, tax);
        else if (isRcm && isReg) addB(getB("4B"), tx, i, cg, sg, tax);
        else if (!isReg) addB(getB("4C"), tx, i, cg, sg, tax);
        else addB(getB("4A"), tx, i, cg, sg, tax);
      } else if (vt === "SALES") addB(getB("6"), tx, i, cg, sg, tax);
    } else if (key === "GSTR5") {
      if (vt === "PURCHASE" && isImp) addB(getB("3"), tx, i, cg, sg, tax);
      else if (vt === "SALES" && isReg) addB(getB("5"), tx, i, cg, sg, tax);
      else if (vt === "SALES" && !isReg && i > 0) addB(getB("6"), tx, i, cg, sg, tax);
      else if (vt === "SALES") addB(getB("7"), tx, i, cg, sg, tax);
      else if (vt === "CREDIT_NOTE" || vt === "DEBIT_NOTE") addB(getB("9"), tx, i, cg, sg, tax);
    } else if (key === "GSTR5A") {
      if (vt === "SALES" && isReg) addB(getB("5B"), tx, i, cg, sg, tax);
      else if (vt === "SALES") addB(getB("5"), tx, i, cg, sg, tax);
    } else if (key === "GSTR6") {
      if (sec === "ISD" || sub.includes("isd")) {
        if (vt === "CREDIT_NOTE" || vt === "DEBIT_NOTE") addB(getB("6B"), tx, i, cg, sg, tax);
        else addB(getB("5"), tx, i, cg, sg, tax);
      } else if ((vt === "PURCHASE" || vt === "EXPENSE") && isReg) {
        addB(getB("3"), tx, i, cg, sg, tax);
      }
    } else if (key === "GSTR7") {
      const tds = n(v.tds_amount);
      if (sec === "TDS" || tds > 0) addB(getB("3"), tx, 0, 0, 0, tds || tax);
    } else if (key === "GSTR8") {
      if (sec === "TCS" || sec === "SUPECO" || sub.includes("tcs") || sub.includes("ecom")) {
        addB(getB("3"), tx, i, cg, sg, tax);
      }
    } else if (key === "GSTR10") {
      if (vt === "PURCHASE" && sub.includes("capital")) addB(getB("7C"), tx, i, cg, sg, tax);
      else if (vt === "PURCHASE" && isReg) addB(getB("7A"), tx, i, cg, sg, tax);
      else if (vt === "PURCHASE" && !isReg) addB(getB("7D"), tx, i, cg, sg, tax);
    } else if (key === "GSTR11") {
      if (vt === "PURCHASE" || vt === "EXPENSE") addB(getB("3"), tx, i, cg, sg, tax);
      else if (vt === "CREDIT_NOTE" || vt === "DEBIT_NOTE") addB(getB("4"), tx, i, cg, sg, tax);
    } else if (key === "ITC04") {
      if (sub.includes("job") && vt === "STOCK_JOURNAL") addB(getB("4"), tx, i, cg, sg, tax);
      else if (sub.includes("job") && vt === "PURCHASE") addB(getB("5A"), tx, i, cg, sg, tax);
    }
  }

  const portalMap = parsePortalExtraBuckets(key, portalJson);
  const portalSynced = portalMap !== null;

  const rows: ExtraReturnTableRow[] = spec.tables.map((t) => {
    const b = books.get(t.code) ?? emptyB();
    const p = portalMap?.get(t.code) ?? emptyB();
    const diffTax = r2(b.t - p.t);
    let status: ExtraReturnTableRow["status"] = "NIL";
    let note = "No transactions in this table for selected period";
    if (portalSynced) {
      if (b.c === 0 && p.c === 0) {
        status = "NIL";
        note = "Nil in Books & Portal";
      } else if (b.c > 0 && p.c === 0) {
        status = "BOOKS_ONLY";
        note = "Present in ERP Books, missing in uploaded Portal JSON";
      } else if (b.c === 0 && p.c > 0) {
        status = "PORTAL_ONLY";
        note = "Present on Portal JSON, missing in ERP Books";
      } else if (Math.abs(diffTax) <= 10) {
        status = "RECONCILED";
        note = "Books & Portal tax match within ₹10";
      } else {
        status = "MISMATCH";
        note = `Tax difference ₹${diffTax.toFixed(2)} (Books − Portal)`;
      }
    } else if (b.c > 0) {
      status = "PORTAL_PENDING";
      note = "Books loaded — upload official Portal JSON to reconcile";
    }
    return {
      code: t.code,
      title: t.title,
      booksCount: b.c,
      booksTaxable: b.tx,
      booksIgst: b.i,
      booksCgst: b.cg,
      booksSgst: b.sg,
      booksTax: b.t,
      portalCount: p.c,
      portalTaxable: p.tx,
      portalIgst: p.i,
      portalCgst: p.cg,
      portalSgst: p.sg,
      portalTax: p.t,
      diffTax,
      status,
      note,
    };
  });

  return { spec, portalSynced, rows };
}
