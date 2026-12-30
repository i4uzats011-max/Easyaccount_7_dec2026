"use client";

import { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Download,
  FileSpreadsheet,
  LayoutGrid,
  List,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import type { Voucher } from "@/db/schema";
import type { GstReconItemRow, Gstr9And9cSummary } from "@/lib/gst-recon";
import type { BooksHsnInput } from "@/lib/gst-summary-recon";
import { csvSafeCell } from "@/lib/csv-safe";

export interface Gstr3bAggFor9 {
  months: number;
  outwardTaxable: number;
  outwardTaxTotal: number;
  rcmTaxTotal: number;
  itcImpg: number;
  itcRev: number;
  itcNet: number;
  paidItc: number;
  paidCash: number;
}

interface GstGstr9And9cTablesProps {
  data: Gstr9And9cSummary;
  gstin?: string | null;
  entityName?: string;
  periodLabel: string;
  gstr3bAgg: Gstr3bAggFor9;
  booksHsn?: BooksHsnInput[];
  /** Optional raw ERP vouchers (from Filing Workspace) for exact 4A–4N & rate-wise split */
  vouchers?: Voucher[];
  /** Optional reconciliation rows (from Recon Cockpit) for exact 4A–4N & rate-wise split */
  reconRows?: GstReconItemRow[];
  /** Default view when mounted inside Filing GSTR-9 vs GSTR-9C tabs */
  initialView?: "GSTR9" | "GSTR9C" | "BOTH";
}

type Gstr9TileKey =
  | "T4"
  | "T5"
  | "T6"
  | "T7"
  | "T8"
  | "T9"
  | "T10_13"
  | "T14"
  | "T15"
  | "T16"
  | "T17"
  | "T18";

type Gstr9cSheetKey =
  | "HOME"
  | "T5"
  | "T6"
  | "T7"
  | "T8"
  | "T9"
  | "T10"
  | "T11"
  | "T12"
  | "T13"
  | "T14"
  | "T15"
  | "T16"
  | "PART_V";

interface TaxSplit {
  txval: number;
  igst: number;
  cgst: number;
  sgst: number;
  cess: number;
}

interface Gstr9SubRow {
  code: string;
  desc: string;
  txval: number | null;
  igst: number | null;
  cgst: number | null;
  sgst: number | null;
  cess: number | null;
  portal: number | null;
  note?: string;
  isSubtotal?: boolean;
  isTotal?: boolean;
}

interface ReasonEntry {
  id: string;
  code: string;
  desc: string;
}

interface RateRow9 {
  rateLabel: string;
  txval: number;
  cgst: number;
  sgst: number;
  igst: number;
  cess: number;
}

interface ExpenseRow14 {
  code: string;
  head: string;
  value: number;
  totalItc: number;
  eligibleItc: number;
}

interface Gstr9cWorkbookDraft {
  liableToAudit: "SELF_CERTIFIED" | "OPTIONAL_BELOW_5CR";
  actOrStatute: string;
  signatoryName: string;
  membershipOrPan: string;
  place: string;
  signDate: string;
  drc03Arn: string;
  t5Adj: Record<string, number>;
  t7BExemptNil: number;
  t7CZeroRatedWop: number;
  t7DRcmSupplies: number;
  t9Rates: RateRow9[];
  t11Rows: RateRow9[];
  t12BPrevFyClaimedCurr: number;
  t12CCurrFyClaimedNext: number;
  t14Rows: ExpenseRow14[];
  t16Tax: { igst: number; cgst: number; sgst: number; cess: number; interest: number; penalty: number };
  partVAddl: { igst: number; cgst: number; sgst: number; cess: number; interest: number; lateFee: number; penalty: number; others: number };
  reasons: Record<"T6" | "T8" | "T10" | "T13" | "T15", ReasonEntry[]>;
}

const ZERO_SPLIT: TaxSplit = { txval: 0, igst: 0, cgst: 0, sgst: 0, cess: 0 };

const T5_ADJ_FIELDS: Array<{ code: string; label: string; sign: "+" | "-" | "+/-" }> = [
  { code: "5B", label: "Unbilled revenue at the beginning of Financial Year (+)", sign: "+" },
  { code: "5C", label: "Unadjusted advances at the end of the Financial Year (+)", sign: "+" },
  { code: "5D", label: "Deemed Supply under Schedule I (+)", sign: "+" },
  { code: "5E", label: "Credit Notes issued after the end of FY but reflected in Annual Return (-)", sign: "-" },
  { code: "5F", label: "Trade Discounts accounted for in Audited FS but not permissible under GST (+)", sign: "+" },
  { code: "5G", label: "Turnover from April 2017 to June 2017 (if applicable) (-)", sign: "-" },
  { code: "5H", label: "Unbilled revenue at the end of Financial Year (-)", sign: "-" },
  { code: "5I", label: "Unadjusted Advances at the beginning of the Financial Year (-)", sign: "-" },
  { code: "5J", label: "Credit notes accounted for in Audited FS but not permissible under GST (+)", sign: "+" },
  { code: "5K", label: "Adjustments on account of supply of goods by SEZ units to DTA (-)", sign: "-" },
  { code: "5L", label: "Turnover for the period under composition scheme (-)", sign: "-" },
  { code: "5M", label: "Adjustments in turnover under section 15 and rules thereunder (+/-)", sign: "+/-" },
  { code: "5N", label: "Adjustments in turnover due to foreign exchange fluctuations (+/-)", sign: "+/-" },
  { code: "5O", label: "Adjustments in turnover due to reasons not listed above (+/-)", sign: "+/-" },
];

const DEFAULT_EXPENSE_HEADS_14: Array<{ code: string; head: string }> = [
  { code: "14A", head: "Purchases" },
  { code: "14B", head: "Freight / Carriage" },
  { code: "14C", head: "Power and Fuel" },
  { code: "14D", head: "Imported goods (Including received from SEZs)" },
  { code: "14E", head: "Rent and Insurance" },
  { code: "14F", head: "Goods lost, stolen, destroyed, written off or disposed of by way of gift or free samples" },
  { code: "14G", head: "Royalties" },
  { code: "14H", head: "Employees' Cost (Salaries, wages, Bonus etc.)" },
  { code: "14I", head: "Conveyance charges" },
  { code: "14J", head: "Bank Charges" },
  { code: "14K", head: "Entertainment charges" },
  { code: "14L", head: "Stationery Expenses (including postage etc.)" },
  { code: "14M", head: "Repair and Maintenance" },
  { code: "14N", head: "Other Miscellaneous expenses" },
  { code: "14O", head: "Capital goods" },
  { code: "14P", head: "Any other expense 1 (Legal / Professional / Consultancy)" },
  { code: "14Q", head: "Any other expense 2" },
];

const DEFAULT_RATE_LABELS = [
  "9A — 5%",
  "9B — 5% (RC)",
  "9C — 12%",
  "9D — 12% (RC)",
  "9E — 18%",
  "9F — 18% (RC)",
  "9G — 28%",
  "9H — 28% (RC)",
  "9I — 3%",
  "9J — 0.25%",
  "9K — 0.10%",
  "9K-1 — Others",
  "9L — Interest",
  "9M — Late Fee",
  "9N — Penalty",
  "9O — Others (Tax)",
];

const DEFAULT_T11_LABELS = ["5%", "12%", "18%", "28%", "3%", "0.25%", "0.10%", "Interest", "Late Fee", "Penalty", "Others"];

const GSTR9C_SHEET_TABS: Array<{ key: Gstr9cSheetKey; tabLabel: string }> = [
  { key: "HOME", tabLabel: "Home (PT I)" },
  { key: "T5", tabLabel: "PT II (5) Turnover" },
  { key: "T6", tabLabel: "PT II (6) Reasons" },
  { key: "T7", tabLabel: "PT II (7) Taxable" },
  { key: "T8", tabLabel: "PT II (8) Reasons" },
  { key: "T9", tabLabel: "PT III (9) Rate-Wise" },
  { key: "T10", tabLabel: "PT III (10) Reasons" },
  { key: "T11", tabLabel: "PT III (11) Addl Tax" },
  { key: "T12", tabLabel: "PT IV (12) Net ITC" },
  { key: "T13", tabLabel: "PT IV (13) Reasons" },
  { key: "T14", tabLabel: "PT IV (14) Exp ITC" },
  { key: "T15", tabLabel: "PT IV (15) Reasons" },
  { key: "T16", tabLabel: "PT IV (16) ITC Tax" },
  { key: "PART_V", tabLabel: "Part V" },
];

function fmtInr(n: number) {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function r2(n: number) {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

function numVal(raw: string): number {
  const n = Number(raw);
  return Number.isFinite(n) ? n : 0;
}

function addSplit(a: TaxSplit, b: TaxSplit, sign = 1): TaxSplit {
  return {
    txval: r2(a.txval + sign * b.txval),
    igst: r2(a.igst + sign * b.igst),
    cgst: r2(a.cgst + sign * b.cgst),
    sgst: r2(a.sgst + sign * b.sgst),
    cess: r2(a.cess + sign * b.cess),
  };
}

function snapGstRateLabel(ratePct: number, isRcm: boolean): string {
  const std = [
    { rt: 5, reg: "9A — 5%", rc: "9B — 5% (RC)" },
    { rt: 12, reg: "9C — 12%", rc: "9D — 12% (RC)" },
    { rt: 18, reg: "9E — 18%", rc: "9F — 18% (RC)" },
    { rt: 28, reg: "9G — 28%", rc: "9H — 28% (RC)" },
    { rt: 3, reg: "9I — 3%", rc: "9K-1 — Others" },
    { rt: 0.25, reg: "9J — 0.25%", rc: "9K-1 — Others" },
    { rt: 0.1, reg: "9K — 0.10%", rc: "9K-1 — Others" },
  ];
  for (const s of std) {
    if (Math.abs(ratePct - s.rt) <= 0.6) return isRcm ? s.rc : s.reg;
  }
  return "9K-1 — Others";
}

function computeExactSplits(
  data: Gstr9And9cSummary,
  vouchers: Voucher[] | undefined,
  reconRows: GstReconItemRow[] | undefined,
  booksHsn: BooksHsnInput[]
) {
  const s4A: TaxSplit = { ...ZERO_SPLIT };
  const s4B: TaxSplit = { ...ZERO_SPLIT };
  const s4C: TaxSplit = { ...ZERO_SPLIT };
  const s4D: TaxSplit = { ...ZERO_SPLIT };
  const s4E: TaxSplit = { ...ZERO_SPLIT };
  const s4G: TaxSplit = { ...ZERO_SPLIT };
  const s4I: TaxSplit = { ...ZERO_SPLIT };
  const s4J: TaxSplit = { ...ZERO_SPLIT };
  const s5A: TaxSplit = { ...ZERO_SPLIT };
  const s5B: TaxSplit = { ...ZERO_SPLIT };
  const s5D: TaxSplit = { ...ZERO_SPLIT };
  const s5E: TaxSplit = { ...ZERO_SPLIT };
  const s5F: TaxSplit = { ...ZERO_SPLIT };
  const s6B: TaxSplit = { ...ZERO_SPLIT };
  const s6E: TaxSplit = { ...ZERO_SPLIT };
  const s7E: TaxSplit = { ...ZERO_SPLIT };
  const rateBuckets = new Map<string, TaxSplit>();
  const addRate = (lbl: string, sp: TaxSplit, sign = 1) => {
    const cur = rateBuckets.get(lbl) ?? { ...ZERO_SPLIT };
    rateBuckets.set(lbl, addSplit(cur, sp, sign));
  };

  if (vouchers && vouchers.length > 0) {
    for (const v of vouchers) {
      if (v.status && v.status !== "POSTED") continue;
      const sec = (v.gst_return_section || "").toUpperCase();
      if (sec === "EXCLUDED") continue;
      const tx = r2(Number(v.taxable_amount || 0));
      const ig = r2(Number(v.igst_amount || 0));
      const cg = r2(Number(v.cgst_amount || 0));
      const sg = r2(Number(v.sgst_amount || 0));
      const cs = r2(Number(v.cess_amount || 0));
      const totalTax = r2(Number(v.gst_amount || 0));
      const sp: TaxSplit =
        ig + cg + sg > 0
          ? { txval: tx, igst: ig, cgst: cg, sgst: sg, cess: cs }
          : { txval: tx, igst: totalTax, cgst: 0, sgst: 0, cess: cs };
      const gstTotal = sp.igst + sp.cgst + sp.sgst;
      const ratePct = tx > 0 ? (gstTotal / tx) * 100 : 0;
      const partyG = (v.party_gstin || "").trim().toUpperCase();
      const country = (v.country_of_residence || "").trim().toLowerCase();
      const isExp = sec === "EXPWP" || sec === "EXPWOP" || sec === "EXP" || (country !== "" && country !== "india" && country !== "in");

      if (v.voucher_type === "SALES") {
        if (sec === "SEZWP") {
          Object.assign(s4D, addSplit(s4D, sp));
          addRate(snapGstRateLabel(ratePct, false), sp);
        } else if (sec === "SEZWOP") {
          Object.assign(s5B, addSplit(s5B, sp));
        } else if (sec === "DE" || sec === "DEEMED") {
          Object.assign(s4E, addSplit(s4E, sp));
          addRate(snapGstRateLabel(ratePct, false), sp);
        } else if (isExp) {
          if (gstTotal > 0 || sec === "EXPWP") {
            Object.assign(s4C, addSplit(s4C, sp));
            addRate(snapGstRateLabel(ratePct, false), sp);
          } else {
            Object.assign(s5A, addSplit(s5A, sp));
          }
        } else if (gstTotal === 0 && /EXEMPT/i.test(sec)) {
          Object.assign(s5D, addSplit(s5D, sp));
        } else if (gstTotal === 0 && /NIL/i.test(sec)) {
          Object.assign(s5E, addSplit(s5E, sp));
        } else if (gstTotal === 0 && /NON/i.test(sec)) {
          Object.assign(s5F, addSplit(s5F, sp));
        } else if (partyG.length === 15) {
          Object.assign(s4B, addSplit(s4B, sp));
          addRate(snapGstRateLabel(ratePct, Boolean(v.is_rcm)), sp);
        } else {
          Object.assign(s4A, addSplit(s4A, sp));
          addRate(snapGstRateLabel(ratePct, Boolean(v.is_rcm)), sp);
        }
      } else if (v.voucher_type === "CREDIT_NOTE") {
        Object.assign(s4I, addSplit(s4I, sp));
        if (gstTotal > 0) addRate(snapGstRateLabel(ratePct, false), sp, -1);
      } else if (v.voucher_type === "DEBIT_NOTE" && (v as { note_direction?: string }).note_direction === "OUTWARD") {
        Object.assign(s4J, addSplit(s4J, sp));
        if (gstTotal > 0) addRate(snapGstRateLabel(ratePct, false), sp, 1);
      } else if (v.voucher_type === "PURCHASE" || (v.voucher_type === "EXPENSE" && totalTax > 0)) {
        if (v.is_rcm) Object.assign(s4G, addSplit(s4G, sp));
        if (v.is_eligible_for_itc === false) {
          Object.assign(s7E, addSplit(s7E, sp));
        } else if (v.is_import || Boolean(v.bill_of_entry_no)) {
          Object.assign(s6E, addSplit(s6E, sp));
        } else {
          Object.assign(s6B, addSplit(s6B, sp));
        }
      }
    }
  } else if (reconRows && reconRows.length > 0) {
    // Fallback: populate outward Table 4A–4N from booksHsn (exact rates!) + Table 6/7 from summary
    for (const h of booksHsn) {
      const sp: TaxSplit = { txval: r2(h.txval), igst: r2(h.iamt), cgst: r2(h.camt), sgst: r2(h.samt), cess: r2(h.csamt || 0) };
      const rt = h.gstRate ?? (h.txval > 0 ? ((sp.igst + sp.cgst + sp.sgst) / h.txval) * 100 : 0);
      if (rt > 0) addRate(snapGstRateLabel(rt, false), sp);
    }
    const nonImpItc = Math.max(0, r2(data.gstr9.part3ItcBooksClaimed - data.gstr9.part3ImportIgstBoe));
    s6B.igst = nonImpItc;
    s6E.igst = r2(data.gstr9.part3ImportIgstBoe);
    s7E.igst = r2(data.gstr9.part3IneligibleItcPartB);
    // Approximate Table 4B/4A from summary
    s4B.txval = r2(data.gstr9.part2OutwardTaxable);
    s4B.igst = r2(data.gstr9.part2TotalOutputTax);
    s4C.txval = r2(data.gstr9.part2ExportsAndNil);
    s4I.txval = Math.abs(r2(data.gstr9.part2CreditNotesNet));
  } else {
    // Populate from booksHsn & aggregate summary
    for (const h of booksHsn) {
      const sp: TaxSplit = { txval: r2(h.txval), igst: r2(h.iamt), cgst: r2(h.camt), sgst: r2(h.samt), cess: r2(h.csamt || 0) };
      const rt = h.gstRate ?? (h.txval > 0 ? ((sp.igst + sp.cgst + sp.sgst) / h.txval) * 100 : 0);
      if (rt > 0) addRate(snapGstRateLabel(rt, false), sp);
    }
    s4B.txval = r2(data.gstr9.part2OutwardTaxable);
    s4B.igst = r2(data.gstr9.part2TotalOutputTax);
    s4C.txval = r2(data.gstr9.part2ExportsAndNil);
    s4I.txval = Math.abs(r2(data.gstr9.part2CreditNotesNet));
    s6B.igst = Math.max(0, r2(data.gstr9.part3ItcBooksClaimed - data.gstr9.part3ImportIgstBoe));
    s6E.igst = r2(data.gstr9.part3ImportIgstBoe);
    s7E.igst = r2(data.gstr9.part3IneligibleItcPartB);
  }

  // Fill Table 9 rates from rateBuckets if empty -> seed 18% from summary
  if (rateBuckets.size === 0 && (data.annualTurnoverInr > 0 || data.gstr9.part2TotalOutputTax > 0)) {
    rateBuckets.set("9E — 18%", {
      txval: r2(data.annualTurnoverInr),
      igst: r2(data.gstr9.part2TotalOutputTax),
      cgst: 0,
      sgst: 0,
      cess: 0,
    });
  }

  const s4H = addSplit(addSplit(addSplit(addSplit(addSplit(s4A, s4B), s4C), s4D), s4E), s4G);
  const s4M = addSplit(s4J, s4I, -1);
  const s4N = addSplit(s4H, s4M);
  const s5G = addSplit(addSplit(addSplit(addSplit(s5A, s5B), s5D), s5E), s5F);
  const s5M = s5G;
  const s5N = addSplit(s4N, s5M);
  const s6I = addSplit(s6B, s6E);
  const s6O = s6I;
  const s7I = s7E;
  const s7J = addSplit(s6O, s7I, -1);

  return { s4A, s4B, s4C, s4D, s4E, s4G, s4H, s4I, s4J, s4M, s4N, s5A, s5B, s5D, s5E, s5F, s5G, s5M, s5N, s6B, s6E, s6I, s6O, s7E, s7I, s7J, rateBuckets };
}

function makeDefaultDraft(
  data: Gstr9And9cSummary,
  entityName: string | undefined,
  rateBuckets: Map<string, TaxSplit>
): Gstr9cWorkbookDraft {
  const t5Adj: Record<string, number> = {};
  for (const f of T5_ADJ_FIELDS) t5Adj[f.code] = 0;

  const t9Rates: RateRow9[] = DEFAULT_RATE_LABELS.map((rateLabel) => {
    const sp = rateBuckets.get(rateLabel);
    return {
      rateLabel,
      txval: sp ? r2(sp.txval) : 0,
      cgst: sp ? r2(sp.cgst) : 0,
      sgst: sp ? r2(sp.sgst) : 0,
      igst: sp ? r2(sp.igst) : 0,
      cess: sp ? r2(sp.cess) : 0,
    };
  });

  const t14Rows: ExpenseRow14[] = DEFAULT_EXPENSE_HEADS_14.map((h) => ({
    ...h,
    value: 0,
    totalItc: 0,
    eligibleItc: 0,
  }));
  const nonImpItc = Math.max(0, r2(data.gstr9.part3ItcBooksClaimed - data.gstr9.part3ImportIgstBoe));
  if (t14Rows[0]) {
    t14Rows[0].eligibleItc = nonImpItc;
    t14Rows[0].totalItc = r2(nonImpItc + data.gstr9.part3IneligibleItcPartB);
  }
  if (t14Rows[3]) {
    t14Rows[3].eligibleItc = r2(data.gstr9.part3ImportIgstBoe);
    t14Rows[3].totalItc = r2(data.gstr9.part3ImportIgstBoe);
  }

  return {
    liableToAudit: data.annualTurnoverInr > 50000000 ? "SELF_CERTIFIED" : "OPTIONAL_BELOW_5CR",
    actOrStatute: "Companies Act, 2013 / Income-tax Act, 1961",
    signatoryName: entityName || "",
    membershipOrPan: "",
    place: "New Delhi",
    signDate: new Date().toISOString().slice(0, 10),
    drc03Arn: "",
    t5Adj,
    t7BExemptNil: r2(data.gstr9.part2ExportsAndNil),
    t7CZeroRatedWop: 0,
    t7DRcmSupplies: 0,
    t9Rates,
    t11Rows: DEFAULT_T11_LABELS.map((rateLabel) => ({ rateLabel, txval: 0, cgst: 0, sgst: 0, igst: 0, cess: 0 })),
    t12BPrevFyClaimedCurr: 0,
    t12CCurrFyClaimedNext: 0,
    t14Rows,
    t16Tax: { igst: 0, cgst: 0, sgst: 0, cess: 0, interest: 0, penalty: 0 },
    partVAddl: { igst: 0, cgst: 0, sgst: 0, cess: 0, interest: 0, lateFee: 0, penalty: 0, others: 0 },
    reasons: { T6: [], T8: [], T10: [], T13: [], T15: [] },
  };
}

function downloadCsv(filename: string, rows: Array<Array<string | number>>) {
  const csv = rows.map((row) => row.map(csvSafeCell).join(",")).join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function downloadJson(filename: string, payload: unknown) {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function StatusPill({ status }: { status: "OK" | "DIFF" | "PENDING" | "INFO" | "OPTIONAL" }) {
  if (status === "OK") {
    return (
      <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-100 border border-emerald-300 px-2 py-0.5 text-[9.5px] font-bold text-emerald-900">
        <CheckCircle2 className="h-2.5 w-2.5" /> Reconciled
      </span>
    );
  }
  if (status === "DIFF") {
    return <span className="rounded-full bg-rose-100 border border-rose-300 px-2 py-0.5 text-[9.5px] font-bold text-rose-900">Variance</span>;
  }
  if (status === "PENDING") {
    return <span className="rounded-full bg-indigo-50 border border-indigo-200 px-2 py-0.5 text-[9.5px] font-semibold text-indigo-800">Portal Pending</span>;
  }
  if (status === "OPTIONAL") {
    return <span className="rounded-full bg-slate-100 border border-slate-300 px-2 py-0.5 text-[9.5px] font-semibold text-slate-600">Optional</span>;
  }
  return <span className="rounded-full bg-sky-50 border border-sky-200 px-2 py-0.5 text-[9.5px] font-semibold text-sky-800">Auto-Populated</span>;
}

export function GstGstr9And9cTables({
  data,
  gstin,
  entityName,
  periodLabel,
  gstr3bAgg,
  booksHsn = [],
  vouchers,
  reconRows,
  initialView = "BOTH",
}: GstGstr9And9cTablesProps) {
  const [view, setView] = useState<"GSTR9" | "GSTR9C" | "BOTH">(initialView);
  const [g9Layout, setG9Layout] = useState<"TILES" | "LIST">("TILES");
  const [openTile, setOpenTile] = useState<Gstr9TileKey>("T4");
  const [activeSheet, setActiveSheet] = useState<Gstr9cSheetKey>("HOME");

  const splits = useMemo(
    () => computeExactSplits(data, vouchers, reconRows, booksHsn),
    [data, vouchers, reconRows, booksHsn]
  );

  const storageKey = useMemo(
    () => `gstr9c_wb_v2_${(gstin || entityName || "entity").replace(/[^a-zA-Z0-9]/g, "_")}_${periodLabel.replace(/[^a-zA-Z0-9]/g, "_")}`,
    [gstin, entityName, periodLabel]
  );

  const [draft, setDraft] = useState<Gstr9cWorkbookDraft>(() => makeDefaultDraft(data, entityName, splits.rateBuckets));
  const [draftLoadedKey, setDraftLoadedKey] = useState("");

  useEffect(() => {
    if (draftLoadedKey === storageKey) return;
    try {
      const saved = typeof window !== "undefined" ? window.localStorage.getItem(storageKey) : null;
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<Gstr9cWorkbookDraft>;
        const base = makeDefaultDraft(data, entityName, splits.rateBuckets);
        queueMicrotask(() => {
          setDraft({
            ...base,
            ...parsed,
            t5Adj: { ...base.t5Adj, ...(parsed.t5Adj || {}) },
            t16Tax: { ...base.t16Tax, ...(parsed.t16Tax || {}) },
            partVAddl: { ...base.partVAddl, ...(parsed.partVAddl || {}) },
            reasons: { ...base.reasons, ...(parsed.reasons || {}) },
            t9Rates: Array.isArray(parsed.t9Rates) && parsed.t9Rates.length > 0 ? parsed.t9Rates : base.t9Rates,
            t11Rows: Array.isArray(parsed.t11Rows) && parsed.t11Rows.length > 0 ? parsed.t11Rows : base.t11Rows,
            t14Rows: Array.isArray(parsed.t14Rows) && parsed.t14Rows.length > 0 ? parsed.t14Rows : base.t14Rows,
          });
          setDraftLoadedKey(storageKey);
        });
        return;
      }
    } catch {
      // ignore corrupted draft
    }
    queueMicrotask(() => {
      setDraft(makeDefaultDraft(data, entityName, splits.rateBuckets));
      setDraftLoadedKey(storageKey);
    });
  }, [storageKey, data, entityName, splits.rateBuckets, draftLoadedKey]);

  const updateDraft = (updater: (prev: Gstr9cWorkbookDraft) => Gstr9cWorkbookDraft) => {
    setDraft((prev) => {
      const next = updater(prev);
      try {
        if (typeof window !== "undefined") window.localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // ignore quota errors
      }
      return next;
    });
  };

  const resetWorkbook = () => {
    if (typeof window !== "undefined" && !window.confirm("Reset all manual GSTR-9C Excel adjustments back to ERP Books & exact rate-wise values?")) return;
    try {
      if (typeof window !== "undefined") window.localStorage.removeItem(storageKey);
    } catch {
      // ignore
    }
    setDraft(makeDefaultDraft(data, entityName, splits.rateBuckets));
  };

  const has3b = gstr3bAgg.months > 0;
  const has2b = data.gstr9.hasPortal2b;
  const hsnOutwardTotal = r2(booksHsn.reduce((s, r) => s + Number(r.txval || 0), 0));
  const hsnOutwardTax = r2(booksHsn.reduce((s, r) => s + Number(r.iamt || 0) + Number(r.camt || 0) + Number(r.samt || 0) + Number(r.csamt || 0), 0));

  // ===== Live Calculated GSTR-9C Formulas =====
  const t5A = r2(data.annualTurnoverInr);
  const t5AdjTotal = r2(
    T5_ADJ_FIELDS.reduce((sum, f) => {
      const v = Number(draft.t5Adj[f.code] || 0);
      return f.sign === "-" ? sum - Math.abs(v) : sum + v;
    }, 0)
  );
  const t5P = r2(t5A + t5AdjTotal);
  const t5Q = has3b ? r2(gstr3bAgg.outwardTaxable) : t5A;
  const t5R = r2(t5Q - t5P);

  const t7A = t5P;
  const t7E = r2(t7A - draft.t7BExemptNil - draft.t7CZeroRatedWop - draft.t7DRcmSupplies);
  const t7F = has3b ? r2(gstr3bAgg.outwardTaxable) : r2(data.gstr9.part2OutwardTaxable);
  const t7G = r2(t7F - t7E);

  const t9Totals = draft.t9Rates.reduce(
    (acc, r) => ({ txval: r2(acc.txval + r.txval), cgst: r2(acc.cgst + r.cgst), sgst: r2(acc.sgst + r.sgst), igst: r2(acc.igst + r.igst), cess: r2(acc.cess + r.cess) }),
    { txval: 0, cgst: 0, sgst: 0, igst: 0, cess: 0 }
  );
  const t9P = r2(t9Totals.cgst + t9Totals.sgst + t9Totals.igst + t9Totals.cess);
  const t9Q = has3b ? r2(gstr3bAgg.outwardTaxTotal + gstr3bAgg.rcmTaxTotal) : r2(data.gstr9.part2TotalOutputTax);
  const t9R = r2(t9Q - t9P);
  const t11Total = r2(draft.t11Rows.reduce((s, r) => s + r.igst + r.cgst + r.sgst + r.cess, 0));

  const t12A = r2(data.gstr9.part3ItcBooksClaimed);
  const t12D = r2(t12A + draft.t12BPrevFyClaimedCurr - draft.t12CCurrFyClaimedNext);
  const t12E = has3b ? r2(gstr3bAgg.itcNet) : t12A;
  const t12F = r2(t12E - t12D);

  const t14TotalVal = r2(draft.t14Rows.reduce((s, r) => s + r.value, 0));
  const t14TotalItc = r2(draft.t14Rows.reduce((s, r) => s + r.totalItc, 0));
  const t14Eligible = r2(draft.t14Rows.reduce((s, r) => s + r.eligibleItc, 0));
  const t14T = t12E;
  const t14U = r2(t14T - t14Eligible);

  const t16Total = r2(draft.t16Tax.igst + draft.t16Tax.cgst + draft.t16Tax.sgst + draft.t16Tax.cess + draft.t16Tax.interest + draft.t16Tax.penalty);
  const partVTotal = r2(
    draft.partVAddl.igst + draft.partVAddl.cgst + draft.partVAddl.sgst + draft.partVAddl.cess + draft.partVAddl.interest + draft.partVAddl.lateFee + draft.partVAddl.penalty + draft.partVAddl.others
  );

  const makeRow = (code: string, desc: string, sp: TaxSplit, portal: number | null, extra?: Partial<Gstr9SubRow>): Gstr9SubRow => ({
    code,
    desc,
    txval: sp.txval,
    igst: sp.igst,
    cgst: sp.cgst,
    sgst: sp.sgst,
    cess: sp.cess,
    portal,
    ...extra,
  });

  // ===== EXACT OFFICIAL GSTN FORM GSTR-9 TILES (INDIVIDUAL SUB-SECTIONS 4A..4N, 5A..5N, 6A..6O, 7A..7J, 8A..8K, 9..18) =====
  const gstr9Tiles: Array<{
    key: Gstr9TileKey;
    part: string;
    tableNo: string;
    heading: string;
    subtitle: string;
    booksLabel: string;
    booksVal: number | null;
    portalLabel: string;
    portalVal: number | null;
    status: "OK" | "DIFF" | "PENDING" | "INFO" | "OPTIONAL";
    subRows: Gstr9SubRow[];
  }> = [
    {
      key: "T4",
      part: "Part II",
      tableNo: "4",
      heading: "Details of advances, inward & outward supplies on which tax is payable",
      subtitle: "4A B2C • 4B B2B • 4C Exp WPAY • 4D SEZ • 4E Deemed • 4F Adv • 4G RCM • 4H–4N",
      booksLabel: "4N Taxable",
      booksVal: data.annualTurnoverInr,
      portalLabel: "GSTR-3B 3.1",
      portalVal: has3b ? gstr3bAgg.outwardTaxable : null,
      status: !has3b ? "PENDING" : Math.abs(data.annualTurnoverInr - gstr3bAgg.outwardTaxable) <= 10 ? "OK" : "DIFF",
      subRows: [
        makeRow("4A", "Supplies made to un-registered persons (B2C)", splits.s4A, null),
        makeRow("4B", "Supplies made to registered persons (B2B)", splits.s4B, null),
        makeRow("4C", "Zero rated supply (Export) on payment of tax (except supplies to SEZs)", splits.s4C, null),
        makeRow("4D", "Supply to SEZs on payment of tax", splits.s4D, null),
        makeRow("4E", "Deemed Exports", splits.s4E, null),
        makeRow("4F", "Advances on which tax has been paid but invoice has not been issued (not covered under A to E)", ZERO_SPLIT, null),
        makeRow("4G", "Inward supplies on which tax is to be paid on reverse charge basis (RCM)", splits.s4G, has3b ? gstr3bAgg.rcmTaxTotal : null, { note: "GSTR-3B Table 3.1(d)" }),
        makeRow("4G1", "Supplies on which e-commerce operator is required to pay tax u/s 9(5)", ZERO_SPLIT, null),
        makeRow("4H", "Sub-total (A to G1 above)", splits.s4H, null, { isSubtotal: true }),
        makeRow("4I", "Credit Notes issued in respect of transactions specified in (B) to (E) above (-)", splits.s4I, null),
        makeRow("4J", "Debit Notes issued in respect of transactions specified in (B) to (E) above (+)", splits.s4J, null),
        makeRow("4K", "Supplies / tax declared through Amendments (+)", ZERO_SPLIT, null),
        makeRow("4L", "Supplies / tax reduced through Amendments (-)", ZERO_SPLIT, null),
        makeRow("4M", "Sub-total (I to L above)", splits.s4M, null, { isSubtotal: true }),
        makeRow("4N", "Supplies and advances on which tax is to be paid (H + M) above", splits.s4N, has3b ? gstr3bAgg.outwardTaxable : null, { isTotal: true, note: "Tax Total vs GSTR-3B 3.1" }),
      ],
    },
    {
      key: "T5",
      part: "Part II",
      tableNo: "5",
      heading: "Details of Outward supplies on which tax is NOT payable",
      subtitle: "5A Exp WOP • 5B SEZ WOP • 5C RCM • 5D Exempt • 5E Nil • 5F Non-GST • 5G–5N",
      booksLabel: "5M Non-Tax",
      booksVal: splits.s5M.txval,
      portalLabel: "Portal 3.1",
      portalVal: null,
      status: splits.s5M.txval > 0 ? "INFO" : "OPTIONAL",
      subRows: [
        makeRow("5A", "Zero rated supply (Export) without payment of tax", splits.s5A, null),
        makeRow("5B", "Supply to SEZs without payment of tax", splits.s5B, null),
        makeRow("5C", "Supplies on which tax is to be paid by the recipient on reverse charge basis", ZERO_SPLIT, null),
        makeRow("5C1", "Supplies on which tax is to be paid by e-commerce operators u/s 9(5)", ZERO_SPLIT, null),
        makeRow("5D", "Exempted", splits.s5D, null),
        makeRow("5E", "Nil Rated", splits.s5E, null),
        makeRow("5F", "Non-GST supply (includes 'no supply')", splits.s5F, null),
        makeRow("5G", "Sub-total (A to F above)", splits.s5G, null, { isSubtotal: true }),
        makeRow("5H", "Credit Notes issued in respect of transactions specified in A to F above (-)", ZERO_SPLIT, null),
        makeRow("5I", "Debit Notes issued in respect of transactions specified in A to F above (+)", ZERO_SPLIT, null),
        makeRow("5J", "Supplies declared through Amendments (+)", ZERO_SPLIT, null),
        makeRow("5K", "Supplies reduced through Amendments (-)", ZERO_SPLIT, null),
        makeRow("5L", "Sub-total (H to K above)", ZERO_SPLIT, null, { isSubtotal: true }),
        makeRow("5M", "Turnover on which tax is not to be paid (G + L above)", splits.s5M, null, { isTotal: true }),
        makeRow("5N", "Total Turnover (including advances) (4N + 5M above)", splits.s5N, has3b ? gstr3bAgg.outwardTaxable : null, { isTotal: true }),
      ],
    },
    {
      key: "T6",
      part: "Part III",
      tableNo: "6",
      heading: "Details of ITC availed during the financial year",
      subtitle: "6A Auto 3B • 6B Inputs/Cap/Svc • 6C/6D RCM • 6E Import Goods • 6F–6O",
      booksLabel: "6O Total ITC",
      booksVal: data.gstr9.part3ItcBooksClaimed,
      portalLabel: "GSTR-3B 4C",
      portalVal: has3b ? gstr3bAgg.itcNet : null,
      status: !has3b ? "PENDING" : Math.abs(data.gstr9.part3ItcBooksClaimed - gstr3bAgg.itcNet) <= 10 ? "OK" : "DIFF",
      subRows: [
        { code: "6A", desc: "Total amount of input tax credit availed through FORM GSTR-3B (sum of Table 4A)", txval: null, igst: has3b ? gstr3bAgg.itcNet : data.gstr9.part3ItcBooksClaimed, cgst: 0, sgst: 0, cess: 0, portal: has3b ? gstr3bAgg.itcNet : null, isSubtotal: true },
        makeRow("6B", "Inward supplies (other than imports and RCM) — Inputs / Capital Goods / Input Services", splits.s6B, has3b ? Math.max(0, r2(gstr3bAgg.itcNet - gstr3bAgg.itcImpg)) : null),
        makeRow("6C", "Inward supplies from unregistered persons liable to reverse charge (RCM)", ZERO_SPLIT, null),
        makeRow("6D", "Inward supplies from registered persons liable to reverse charge (RCM)", ZERO_SPLIT, has3b ? gstr3bAgg.rcmTaxTotal : null),
        makeRow("6E", "Import of goods (including supplies from SEZs — Bill of Entry IGST)", splits.s6E, has3b ? gstr3bAgg.itcImpg : null),
        makeRow("6F", "Import of services (excluding inward supplies from SEZs)", ZERO_SPLIT, null),
        makeRow("6G", "Input Tax Credit received from ISD", ZERO_SPLIT, null),
        makeRow("6H", "Amount of ITC reclaimed (other than B above) under the provisions of the Act", ZERO_SPLIT, null),
        makeRow("6I", "Sub-total (B to H above)", splits.s6I, null, { isSubtotal: true }),
        { code: "6J", desc: "Difference (I - A above)", txval: null, igst: r2(data.gstr9.part3ItcBooksClaimed - (has3b ? gstr3bAgg.itcNet : data.gstr9.part3ItcBooksClaimed)), cgst: 0, sgst: 0, cess: 0, portal: has3b ? 0 : null },
        makeRow("6K", "Transition Credit through TRAN-1", ZERO_SPLIT, null),
        makeRow("6L", "Transition Credit through TRAN-2", ZERO_SPLIT, null),
        makeRow("6M", "Any other ITC availed but not specified above (ITC-01 / ITC-02)", ZERO_SPLIT, null),
        makeRow("6N", "Sub-total (K to M above)", ZERO_SPLIT, null, { isSubtotal: true }),
        makeRow("6O", "Total ITC availed (I + N above)", splits.s6O, has3b ? gstr3bAgg.itcNet : null, { isTotal: true }),
      ],
    },
    {
      key: "T7",
      part: "Part III",
      tableNo: "7",
      heading: "Details of ITC Reversed and Ineligible ITC for the FY",
      subtitle: "7A Rule 37 • 7B Rule 39 • 7C/7D Rule 42/43 • 7E Sec 17(5) • 7F–7J",
      booksLabel: "7I Reversed",
      booksVal: data.gstr9.part3IneligibleItcPartB,
      portalLabel: "GSTR-3B 4B",
      portalVal: has3b ? gstr3bAgg.itcRev : null,
      status: !has3b ? "PENDING" : Math.abs(data.gstr9.part3IneligibleItcPartB - gstr3bAgg.itcRev) <= 10 ? "OK" : "DIFF",
      subRows: [
        makeRow("7A", "As per Rule 37 (180-day non-payment reversal)", ZERO_SPLIT, null),
        makeRow("7B", "As per Rule 39 (ISD reversal)", ZERO_SPLIT, null),
        makeRow("7C", "As per Rule 42 (Common credit — inputs & input services)", ZERO_SPLIT, null),
        makeRow("7D", "As per Rule 43 (Common credit — capital goods)", ZERO_SPLIT, null),
        makeRow("7E", "As per Section 17(5) (Blocked / Ineligible credits)", splits.s7E, has3b ? gstr3bAgg.itcRev : null),
        makeRow("7F", "Reversal of TRAN-1 credit", ZERO_SPLIT, null),
        makeRow("7G", "Reversal of TRAN-2 credit", ZERO_SPLIT, null),
        makeRow("7H", "Other reversals", ZERO_SPLIT, null),
        makeRow("7I", "Total ITC Reversed (Sum of A to H above)", splits.s7I, has3b ? gstr3bAgg.itcRev : null, { isSubtotal: true }),
        makeRow("7J", "Net ITC Available for Utilization (6O - 7I)", splits.s7J, has3b ? r2(gstr3bAgg.itcNet - gstr3bAgg.itcRev) : null, { isTotal: true }),
      ],
    },
    {
      key: "T8",
      part: "Part III",
      tableNo: "8",
      heading: "Other ITC related information (GSTR-2B Match)",
      subtitle: "8A Auto 2B • 8B (6B+6H) • 8C Next FY • 8D Diff • 8E–8K",
      booksLabel: "8B Claimed",
      booksVal: data.gstr9.part3ItcBooksClaimed,
      portalLabel: "8A (GSTR-2B)",
      portalVal: has2b ? data.gstr9.part3ItcPortal2bTable8A : null,
      status: !has2b ? "PENDING" : Math.abs(data.gstr9.part3ItcDifference8D) <= 10 ? "OK" : "DIFF",
      subRows: [
        { code: "8A", desc: "ITC as per GSTR-2B (Table 3 thereof — Auto-populated)", txval: null, igst: has2b ? data.gstr9.part3ItcPortal2bTable8A : null, cgst: null, sgst: null, cess: null, portal: has2b ? data.gstr9.part3ItcPortal2bTable8A : null, note: has2b ? "From synced GSTR-2B" : "Sync GSTR-2B via Import API" },
        makeRow("8B", "ITC as per sum total of 6(B) and 6(H) above", splits.s6B, has3b ? Math.max(0, r2(gstr3bAgg.itcNet - gstr3bAgg.itcImpg)) : null),
        makeRow("8C", "ITC on inward supplies received during FY but availed in next FY (Apr–Nov)", ZERO_SPLIT, null),
        { code: "8D", desc: "Difference [A - (B + C)]", txval: null, igst: data.gstr9.part3ItcDifference8D, cgst: 0, sgst: 0, cess: 0, portal: has2b ? 0 : null, isSubtotal: true },
        makeRow("8E", "ITC available but not availed", ZERO_SPLIT, null),
        makeRow("8F", "ITC available but ineligible", ZERO_SPLIT, null),
        makeRow("8G", "IGST paid on import of goods (including supplies from SEZ)", splits.s6E, has3b ? gstr3bAgg.itcImpg : null),
        makeRow("8H", "IGST credit availed on import of goods (as per 6(E) above)", splits.s6E, has3b ? gstr3bAgg.itcImpg : null),
        makeRow("8I", "Difference (G - H)", ZERO_SPLIT, has3b ? 0 : null),
        makeRow("8J", "ITC available but not availed on import of goods (Equal to I)", ZERO_SPLIT, null),
        makeRow("8K", "Total ITC to be lapsed in current financial year (E + F + J)", ZERO_SPLIT, null, { isTotal: true }),
      ],
    },
    {
      key: "T9",
      part: "Part IV",
      tableNo: "9",
      heading: "Details of tax paid as declared in returns filed during FY",
      subtitle: "IGST • CGST • SGST • Cess • Interest • Late Fee • Penalty • Cash vs ITC",
      booksLabel: "9 Payable",
      booksVal: data.gstr9.part2TotalOutputTax,
      portalLabel: "Paid 3B 6.1",
      portalVal: has3b ? r2(gstr3bAgg.paidItc + gstr3bAgg.paidCash) : null,
      status: !has3b ? "PENDING" : Math.abs(data.gstr9.part2TotalOutputTax - (gstr3bAgg.paidItc + gstr3bAgg.paidCash)) <= 10 ? "OK" : "DIFF",
      subRows: [
        makeRow("9 — Tax", "Tax Payable (IGST / CGST / SGST / Cess) vs Paid in Cash + ITC", splits.s4N, has3b ? r2(gstr3bAgg.paidItc + gstr3bAgg.paidCash) : null, { isTotal: true }),
        { code: "9 — ITC", desc: "Paid Through Electronic Credit Ledger (GSTR-3B Table 6.1)", txval: null, igst: data.gstr9.part2TotalOutputTax, cgst: 0, sgst: 0, cess: 0, portal: has3b ? gstr3bAgg.paidItc : null },
        { code: "9 — Cash", desc: "Paid Through Electronic Cash Ledger (PMT-06)", txval: null, igst: 0, cgst: 0, sgst: 0, cess: 0, portal: has3b ? gstr3bAgg.paidCash : null },
        makeRow("9 — Int", "Interest", ZERO_SPLIT, 0),
        makeRow("9 — Fee", "Late Fee", ZERO_SPLIT, 0),
        makeRow("9 — Pen", "Penalty", ZERO_SPLIT, 0),
        makeRow("9 — Oth", "Other", ZERO_SPLIT, 0),
      ],
    },
    {
      key: "T10_13",
      part: "Part V",
      tableNo: "10–13",
      heading: "Particulars of transactions for FY declared in returns of next FY",
      subtitle: "10 Amendments (+) • 11 Amendments (-) • 12 ITC Reversed • 13 ITC Availed",
      booksLabel: "Prev FY Adj",
      booksVal: 0,
      portalLabel: "Next FY Apr–Nov",
      portalVal: null,
      status: "OPTIONAL",
      subRows: [
        makeRow("10", "Supplies / tax declared through Amendments (+) (net of debit notes)", ZERO_SPLIT, null),
        makeRow("11", "Supplies / tax reduced through Amendments (-) (net of credit notes)", ZERO_SPLIT, null),
        makeRow("12", "Reversal of ITC availed during previous financial year", ZERO_SPLIT, null),
        makeRow("13", "ITC availed for the previous financial year", ZERO_SPLIT, null),
      ],
    },
    {
      key: "T14",
      part: "Part V",
      tableNo: "14",
      heading: "Differential tax paid on account of declaration in Tables 10 & 11",
      subtitle: "IGST • CGST • SGST • Cess • Interest",
      booksLabel: "Diff Tax",
      booksVal: 0,
      portalLabel: "Portal Paid",
      portalVal: null,
      status: "OPTIONAL",
      subRows: [
        makeRow("14A", "Integrated Tax (IGST)", ZERO_SPLIT, null),
        makeRow("14B", "Central Tax (CGST)", ZERO_SPLIT, null),
        makeRow("14C", "State / UT Tax (SGST)", ZERO_SPLIT, null),
        makeRow("14D", "Cess", ZERO_SPLIT, null),
        makeRow("14E", "Interest", ZERO_SPLIT, null),
      ],
    },
    {
      key: "T15",
      part: "Part VI",
      tableNo: "15",
      heading: "Particulars of Demands and Refunds",
      subtitle: "15A–15D Refunds • 15E–15G Demands",
      booksLabel: "Refund / Demand",
      booksVal: 0,
      portalLabel: "Portal Notices",
      portalVal: null,
      status: "OPTIONAL",
      subRows: [
        makeRow("15A", "Total Refund claimed", ZERO_SPLIT, null),
        makeRow("15B", "Total Refund sanctioned", ZERO_SPLIT, null),
        makeRow("15C", "Total Refund Rejected", ZERO_SPLIT, null),
        makeRow("15D", "Total Refund Pending", ZERO_SPLIT, null),
        makeRow("15E", "Total demand of taxes", ZERO_SPLIT, null),
        makeRow("15F", "Total taxes paid in respect of E above", ZERO_SPLIT, null),
        makeRow("15G", "Total demands pending out of E above", ZERO_SPLIT, null),
      ],
    },
    {
      key: "T16",
      part: "Part VI",
      tableNo: "16",
      heading: "Composition, Deemed Supply & Goods Sent on Approval",
      subtitle: "16A Composition • 16B Sec 143 • 16C Approval Basis",
      booksLabel: "Supplies",
      booksVal: 0,
      portalLabel: "Manual",
      portalVal: null,
      status: "OPTIONAL",
      subRows: [
        makeRow("16A", "Supplies received from Composition taxpayers", ZERO_SPLIT, null),
        makeRow("16B", "Deemed supply under Section 143", ZERO_SPLIT, null),
        makeRow("16C", "Goods sent on approval basis but not returned", ZERO_SPLIT, null),
      ],
    },
    {
      key: "T17",
      part: "Part VI",
      tableNo: "17",
      heading: "HSN Wise Summary of Outward Supplies",
      subtitle: `${booksHsn.length} unique HSN/SAC lines linked from GSTR-1 Table 12`,
      booksLabel: "HSN Taxable",
      booksVal: hsnOutwardTotal > 0 ? hsnOutwardTotal : data.annualTurnoverInr,
      portalLabel: "Portal Table 12",
      portalVal: null,
      status: booksHsn.length > 0 ? "INFO" : "PENDING",
      subRows: booksHsn.slice(0, 80).map((h) => ({
        code: `${h.hsn} (${h.uqc})`,
        desc: `${h.desc || "Goods/Service"} • Qty ${Number(h.qty || 0).toFixed(2)} • Rate ${h.gstRate ?? 0}%`,
        txval: r2(h.txval),
        igst: r2(h.iamt),
        cgst: r2(h.camt),
        sgst: r2(h.samt),
        cess: r2(h.csamt || 0),
        portal: null,
      })),
    },
    {
      key: "T18",
      part: "Part VI",
      tableNo: "18",
      heading: "HSN Wise Summary of Inward Supplies",
      subtitle: "Optional HSN-wise breakdown of inward purchases",
      booksLabel: "Inward HSN",
      booksVal: null,
      portalLabel: "Optional",
      portalVal: null,
      status: "OPTIONAL",
      subRows: [{ code: "18", desc: "HSN-wise inward supply summary (optional where notified)", txval: null, igst: null, cgst: null, sgst: null, cess: null, portal: null }],
    },
  ];

  const activeG9Tile = gstr9Tiles.find((t) => t.key === openTile) ?? gstr9Tiles[0];

  const exportFull9cCsv = () => {
    const out: Array<Array<string | number>> = [
      ["SHEET", "TABLE / REF", "PARTICULARS", "TAXABLE / VALUE", "IGST / TOTAL ITC", "CGST / ELIGIBLE", "SGST / PORTAL", "CESS / DIFF"],
      ["HOME", "Part I", `GSTIN: ${gstin || ""} | Legal Name: ${entityName || ""} | Period: ${periodLabel} | Status: ${draft.liableToAudit}`, "", "", "", "", ""],
      ["PT II (5)", "5A", "Turnover as per Audited Financial Statements", t5A, "", "", "", ""],
      ...T5_ADJ_FIELDS.map((f) => ["PT II (5)", f.code, f.label, draft.t5Adj[f.code] || 0, "", "", "", ""]),
      ["PT II (5)", "5P", "Annual Turnover after Adjustments", t5P, "", "", "", ""],
      ["PT II (5)", "5Q", "Turnover declared in GSTR-9 / 3B", t5Q, "", "", "", ""],
      ["PT II (5)", "5R", "Un-Reconciled Turnover (5Q - 5P)", t5R, "", "", "", ""],
      ["PT II (7)", "7E", "Taxable Turnover per Adjustments", t7E, "", "", "", ""],
      ["PT II (7)", "7F", "Taxable Turnover per GSTR-9 / 3B", t7F, "", "", "", ""],
      ["PT II (7)", "7G", "Un-Reconciled Taxable Turnover (7F - 7E)", t7G, "", "", "", ""],
      ...draft.t9Rates.map((r) => ["PT III (9)", r.rateLabel, "Rate-wise Tax Payable", r.txval, r.igst, r.cgst, r.sgst, r.cess]),
      ["PT III (9)", "9P", "Total Amount Payable (Total Tax)", t9Totals.txval, t9Totals.igst, t9Totals.cgst, t9Totals.sgst, t9Totals.cess],
      ["PT III (9)", "9Q", "Total Tax Paid in GSTR-9 / 3B", "", t9Q, "", "", ""],
      ["PT III (9)", "9R", "Un-Reconciled Payment of Tax (9Q - 9P)", "", t9R, "", "", ""],
      ["PT IV (12)", "12D", "ITC Availed per Audited FS (12A+12B-12C)", t12D, "", "", "", ""],
      ["PT IV (12)", "12E", "ITC Claimed in GSTR-9 / 3B", t12E, "", "", "", ""],
      ["PT IV (12)", "12F", "Un-Reconciled ITC (12E - 12D)", t12F, "", "", "", ""],
      ...draft.t14Rows.map((r) => ["PT IV (14)", r.code, r.head, r.value, r.totalItc, r.eligibleItc, "", ""]),
      ["PT IV (14)", "14R-U", "Total Eligible (14S) vs GSTR-9 (14T) vs Diff (14U)", t14TotalVal, t14TotalItc, t14Eligible, t14T, t14U],
      ["Part V", "Part V", `Additional Liability Recommended | DRC-03: ${draft.drc03Arn || "-"}`, draft.partVAddl.interest + draft.partVAddl.lateFee, draft.partVAddl.igst, draft.partVAddl.cgst, draft.partVAddl.sgst, draft.partVAddl.cess + draft.partVAddl.penalty + draft.partVAddl.others],
    ];
    downloadCsv(`GSTR9C_Workbook_${(gstin || "CO")}_${periodLabel.replace(/[^a-zA-Z0-9_-]/g, "_")}.csv`, out);
  };

  const renderReasonsSheet = (sheetKey: "T6" | "T8" | "T10" | "T13" | "T15", tableNo: string, heading: string, varianceValue: number) => {
    const list = draft.reasons[sheetKey];
    return (
      <div className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
          <div>
            <h4 className="font-bold text-slate-900 text-xs">{heading}</h4>
            <p className="text-[10.5px] text-slate-500">
              Current Un-reconciled Difference:{" "}
              <strong className={`font-mono ${Math.abs(varianceValue) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>
                ₹{fmtInr(varianceValue)}
              </strong>
            </p>
          </div>
          <button
            type="button"
            onClick={() =>
              updateDraft((prev) => ({
                ...prev,
                reasons: {
                  ...prev.reasons,
                  [sheetKey]: [...prev.reasons[sheetKey], { id: `r_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, code: `${tableNo}.${prev.reasons[sheetKey].length + 1}`, desc: "" }],
                },
              }))
            }
            className="inline-flex items-center gap-1 rounded bg-emerald-700 hover:bg-emerald-800 px-2.5 py-1 text-[11px] font-bold text-white"
          >
            <Plus className="h-3 w-3" /> Add Reason Row
          </button>
        </div>
        <div className="overflow-x-auto border border-slate-300 rounded">
          <table className="w-full text-[11px] text-left">
            <thead className="bg-emerald-50 text-emerald-950 uppercase text-[9.5px] border-b border-slate-300">
              <tr><th className="px-3 py-2 w-28">Ref / Code</th><th className="px-3 py-2">Reason for Un-reconciled Difference</th><th className="px-2 py-2 w-12 text-center">Del</th></tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {list.length === 0 ? (
                <tr><td colSpan={3} className="px-3 py-6 text-center text-slate-400">{Math.abs(varianceValue) <= 10 ? "✓ Variance is nil — no reason required." : "Click '+ Add Reason Row' to explain the variance."}</td></tr>
              ) : (
                list.map((row) => (
                  <tr key={row.id}>
                    <td className="px-2 py-1.5"><input value={row.code} onChange={(e) => updateDraft((p) => ({ ...p, reasons: { ...p.reasons, [sheetKey]: p.reasons[sheetKey].map((x) => (x.id === row.id ? { ...x, code: e.target.value } : x)) } }))} className="w-full rounded border border-slate-300 px-2 py-1 font-mono text-[11px]" /></td>
                    <td className="px-2 py-1.5"><input value={row.desc} onChange={(e) => updateDraft((p) => ({ ...p, reasons: { ...p.reasons, [sheetKey]: p.reasons[sheetKey].map((x) => (x.id === row.id ? { ...x, desc: e.target.value } : x)) } }))} placeholder="Enter audit reason..." className="w-full rounded border border-slate-300 px-2 py-1 text-[11px]" /></td>
                    <td className="px-2 py-1.5 text-center"><button type="button" onClick={() => updateDraft((p) => ({ ...p, reasons: { ...p.reasons, [sheetKey]: p.reasons[sheetKey].filter((x) => x.id !== row.id) } }))} className="text-rose-600 hover:text-rose-800 p-1"><Trash2 className="h-3.5 w-3.5" /></button></td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  const renderRateMatrix = (rows: RateRow9[], onChange: (idx: number, field: keyof Omit<RateRow9, "rateLabel">, val: number) => void, showTotalLabel: string, footerExtra?: { qLabel: string; qVal: number; rLabel: string; rVal: number }) => {
    const sum = rows.reduce(
      (a, r) => ({ txval: r2(a.txval + r.txval), cgst: r2(a.cgst + r.cgst), sgst: r2(a.sgst + r.sgst), igst: r2(a.igst + r.igst), cess: r2(a.cess + r.cess) }),
      { txval: 0, cgst: 0, sgst: 0, igst: 0, cess: 0 }
    );
    return (
      <div className="overflow-x-auto border border-slate-300 rounded">
        <table className="w-full text-[11px] text-left">
          <thead className="bg-emerald-50 text-emerald-950 uppercase text-[9.5px] border-b border-slate-300">
            <tr>
              <th className="px-3 py-2 w-40">Rate / Head</th>
              <th className="px-2 py-2 text-right">Taxable Value ₹</th>
              <th className="px-2 py-2 text-right">CGST ₹</th>
              <th className="px-2 py-2 text-right">SGST / UTGST ₹</th>
              <th className="px-2 py-2 text-right">IGST ₹</th>
              <th className="px-2 py-2 text-right">Cess ₹</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 font-mono">
            {rows.map((row, idx) => (
              <tr key={row.rateLabel} className={row.txval > 0 || row.igst + row.cgst + row.sgst > 0 ? "bg-emerald-50/35 hover:bg-emerald-50/60" : "hover:bg-slate-50"}>
                <td className="px-3 py-1 font-sans font-semibold text-slate-800 whitespace-nowrap">{row.rateLabel}</td>
                {(["txval", "cgst", "sgst", "igst", "cess"] as const).map((f) => (
                  <td key={f} className="px-1.5 py-1">
                    <input type="number" step="0.01" value={row[f]} onChange={(e) => onChange(idx, f, numVal(e.target.value))} className="w-full min-w-[92px] rounded border border-slate-200 bg-white focus:border-emerald-600 px-1.5 py-0.5 text-right font-mono text-[11px]" />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot className="bg-slate-100 border-t-2 border-slate-400 font-mono font-bold text-[11px]">
            <tr>
              <td className="px-3 py-2 font-sans text-slate-900">{showTotalLabel}</td>
              <td className="px-2 py-2 text-right">₹{fmtInr(sum.txval)}</td>
              <td className="px-2 py-2 text-right">₹{fmtInr(sum.cgst)}</td>
              <td className="px-2 py-2 text-right">₹{fmtInr(sum.sgst)}</td>
              <td className="px-2 py-2 text-right">₹{fmtInr(sum.igst)}</td>
              <td className="px-2 py-2 text-right">₹{fmtInr(sum.cess)}</td>
            </tr>
            {footerExtra && (
              <>
                <tr className="bg-sky-50 text-sky-900"><td className="px-3 py-1.5 font-sans">{footerExtra.qLabel}</td><td colSpan={5} className="px-2 py-1.5 text-right">₹{fmtInr(footerExtra.qVal)}</td></tr>
                <tr className={Math.abs(footerExtra.rVal) <= 10 ? "bg-emerald-50 text-emerald-900" : "bg-rose-50 text-rose-900"}><td className="px-3 py-1.5 font-sans">{footerExtra.rLabel}</td><td colSpan={5} className="px-2 py-1.5 text-right font-extrabold">₹{fmtInr(footerExtra.rVal)}</td></tr>
              </>
            )}
          </tfoot>
        </table>
      </div>
    );
  };

  const renderTabStrip = (position: "top" | "bottom") => (
    <div className={`bg-slate-200 px-2 py-1.5 flex items-center gap-1 overflow-x-auto ${position === "top" ? "border-b-2 border-emerald-700" : "border-t-2 border-emerald-700"}`}>
      {GSTR9C_SHEET_TABS.map((tab) => {
        const active = activeSheet === tab.key;
        return (
          <button
            key={`${position}_${tab.key}`}
            type="button"
            onClick={() => setActiveSheet(tab.key)}
            className={`shrink-0 border px-2.5 py-1 text-[10.5px] font-bold transition ${
              position === "top" ? "rounded-t-md" : "rounded-b-md"
            } ${
              active
                ? "bg-white text-[#1b5e3c] border-emerald-700 shadow-sm"
                : "bg-slate-100 text-slate-700 border-slate-300 hover:bg-white"
            }`}
          >
            {tab.tabLabel}
          </button>
        );
      })}
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Top View Switcher */}
      <div className="bg-white border border-indigo-200 rounded-xl p-3.5 shadow-sm flex flex-wrap items-center justify-between gap-2 text-xs">
        <div>
          <h3 className="text-sm font-bold text-slate-900">GSTR-9 Annual Return (Portal View) &amp; GSTR-9C Reconciliation (Excel Workbook)</h3>
          <p className="text-[11px] text-slate-500">
            <strong>{entityName || "Entity"}</strong> • GSTIN <code className="font-mono bg-slate-100 px-1 rounded">{gstin || "—"}</code> • Period <strong>{periodLabel}</strong> • {data.gstr9Applicability} • {data.gstr9cApplicability}
          </p>
        </div>
        <div className="flex flex-wrap gap-1 bg-slate-100 p-1 rounded-lg">
          {([
            ["GSTR9", "GSTR-9 (Portal View)"],
            ["GSTR9C", "GSTR-9C (Excel Tabs)"],
            ["BOTH", "Show Both"],
          ] as const).map(([id, lbl]) => (
            <button key={id} type="button" onClick={() => setView(id)} className={`rounded-md px-3 py-1 text-[11px] font-bold transition ${view === id ? "bg-[#4c3cce] text-white shadow-sm" : "text-slate-700 hover:bg-white"}`}>
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {/* ==================== 1. GSTR-9 EXACT OFFICIAL GSTN PORTAL VIEW ==================== */}
      {(view === "GSTR9" || view === "BOTH") && (
        <div className="bg-white border border-slate-300 rounded-xl shadow-sm overflow-hidden text-xs">
          <div className="bg-[#0b3b75] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span className="rounded bg-white/15 px-2 py-0.5 font-mono text-[10px] font-bold tracking-wide">FORM GSTR-9</span>
                <span className="font-bold text-sm">Annual Return — Official GSTN Portal Layout (Tables 4A–18 with IGST / CGST / SGST / Cess)</span>
              </div>
              <div className="text-[10.5px] text-sky-100 mt-0.5">
                GSTIN: <span className="font-mono font-bold">{gstin || "—"}</span> • FY / Scope: <strong>{periodLabel}</strong> •{" "}
                <span className="font-semibold text-emerald-300">{has3b ? "Auto-Populated from 3B/2B & Books" : "Books Ready (Portal 3B/2B Pending)"}</span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button type="button" onClick={() => setG9Layout("TILES")} className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[10.5px] font-bold ${g9Layout === "TILES" ? "bg-white text-[#0b3b75]" : "bg-white/15 text-white hover:bg-white/25"}`}><LayoutGrid className="h-3 w-3" /> Portal Tiles</button>
              <button type="button" onClick={() => setG9Layout("LIST")} className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[10.5px] font-bold ${g9Layout === "LIST" ? "bg-white text-[#0b3b75]" : "bg-white/15 text-white hover:bg-white/25"}`}><List className="h-3 w-3" /> All Tables</button>
              <button type="button" onClick={() => downloadJson(`GSTR9_${gstin || "CO"}_${periodLabel.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`, { gstin, periodLabel, gstr9: data.gstr9, gstr3bAgg, table4To7: splits })} className="inline-flex items-center gap-1 rounded border border-white/30 bg-white/10 hover:bg-white/20 px-2.5 py-1 text-[10.5px] font-bold text-white"><Download className="h-3 w-3" /> Export JSON</button>
            </div>
          </div>

          {g9Layout === "TILES" ? (
            <div className="p-4 space-y-4 bg-slate-50/70">
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {gstr9Tiles.map((tile) => {
                  const selected = openTile === tile.key;
                  const diff = tile.booksVal !== null && tile.portalVal !== null ? r2(tile.booksVal - tile.portalVal) : null;
                  return (
                    <button key={tile.key} type="button" onClick={() => setOpenTile(tile.key)} className={`text-left rounded-lg border overflow-hidden shadow-sm transition bg-white hover:shadow-md ${selected ? "border-[#0b3b75] ring-2 ring-sky-300" : "border-slate-300"}`}>
                      <div className={`px-3 py-2 flex items-center justify-between gap-2 ${selected ? "bg-[#0b3b75] text-white" : "bg-[#1e5aa0] text-white"}`}>
                        <div className="font-bold text-[11px] leading-snug">{tile.tableNo}. {tile.heading}</div>
                        <span className="shrink-0 rounded bg-white/20 px-1.5 py-0.5 text-[9px] font-bold">{tile.part}</span>
                      </div>
                      <div className="p-3 space-y-1.5">
                        <div className="text-[10px] text-slate-500">{tile.subtitle}</div>
                        <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-100 font-mono text-[11px]">
                          <div><div className="text-[9px] font-sans uppercase text-slate-500">{tile.booksLabel}</div><div className="font-bold text-slate-900">{tile.booksVal !== null ? `₹${fmtInr(tile.booksVal)}` : "—"}</div></div>
                          <div className="text-right"><div className="text-[9px] font-sans uppercase text-sky-700">{tile.portalLabel}</div><div className="font-bold text-sky-800">{tile.portalVal !== null ? `₹${fmtInr(tile.portalVal)}` : "—"}</div></div>
                        </div>
                        <div className="flex items-center justify-between pt-1">
                          <StatusPill status={tile.status} />
                          <span className={`font-mono text-[10px] font-bold ${diff === null ? "text-slate-400" : Math.abs(diff) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>{diff !== null ? `Δ ₹${fmtInr(diff)}` : `${tile.subRows.length} rows →`}</span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Active Tile Full Multi-Column Statutory Table (Taxable | IGST | CGST | SGST | Cess | Portal) */}
              <div className="rounded-lg border-2 border-[#0b3b75] bg-white overflow-hidden">
                <div className="bg-[#0b3b75] text-white px-4 py-2 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-xs">Table {activeG9Tile.tableNo} ({activeG9Tile.part}) — {activeG9Tile.heading}</div>
                    <div className="text-[10px] text-sky-100">Exact Official Form GSTR-9 Sub-Sections • Black = ERP Books • Blue = Portal (GSTR-3B / 2B)</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        downloadCsv(`GSTR9_Table_${activeG9Tile.tableNo}_${gstin || "CO"}.csv`, [
                          ["Sub-Section", "Nature of Supplies / Particulars", "Taxable Value ₹", "IGST ₹", "CGST ₹", "SGST ₹", "Cess ₹", "Portal (3B/2B) ₹", "Note"],
                          ...activeG9Tile.subRows.map((sr) => [sr.code, sr.desc, sr.txval ?? "", sr.igst ?? "", sr.cgst ?? "", sr.sgst ?? "", sr.cess ?? "", sr.portal ?? "", sr.note || ""]),
                        ])
                      }
                      className="inline-flex items-center gap-1 rounded bg-white/15 hover:bg-white/25 px-2 py-0.5 text-[10px] font-bold text-white"
                    >
                      <Download className="h-3 w-3" /> CSV
                    </button>
                    <button type="button" onClick={() => setG9Layout("LIST")} className="text-sky-100 hover:text-white"><X className="h-4 w-4" /></button>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-slate-100 text-[9.5px] uppercase text-slate-600 border-b border-slate-300">
                      <tr>
                        <th className="px-2.5 py-2 w-20">Row</th>
                        <th className="px-3 py-2">Nature of Supplies / Particulars (Official Form GSTR-9)</th>
                        <th className="px-2 py-2 text-right">Taxable ₹</th>
                        <th className="px-2 py-2 text-right">IGST ₹</th>
                        <th className="px-2 py-2 text-right">CGST ₹</th>
                        <th className="px-2 py-2 text-right">SGST / UT ₹</th>
                        <th className="px-2 py-2 text-right">Cess ₹</th>
                        <th className="px-2.5 py-2 text-right text-sky-800">Portal (3B/2B) ₹</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {activeG9Tile.subRows.map((sr) => (
                        <tr key={sr.code} className={sr.isTotal ? "bg-sky-50/80 font-extrabold" : sr.isSubtotal ? "bg-slate-100 font-bold" : "hover:bg-sky-50/35"}>
                          <td className="px-2.5 py-1.5 font-mono font-bold text-[#0b3b75] whitespace-nowrap">{sr.code}</td>
                          <td className="px-3 py-1.5">
                            <div className={sr.isTotal || sr.isSubtotal ? "text-slate-900" : "font-medium text-slate-800"}>{sr.desc}</div>
                            {sr.note && <div className="text-[9.5px] text-sky-700 italic">{sr.note}</div>}
                          </td>
                          <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap">{sr.txval !== null ? `₹${fmtInr(sr.txval)}` : "—"}</td>
                          <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap">{sr.igst !== null ? `₹${fmtInr(sr.igst)}` : "—"}</td>
                          <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap">{sr.cgst !== null ? `₹${fmtInr(sr.cgst)}` : "—"}</td>
                          <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap">{sr.sgst !== null ? `₹${fmtInr(sr.sgst)}` : "—"}</td>
                          <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap">{sr.cess !== null ? `₹${fmtInr(sr.cess)}` : "—"}</td>
                          <td className="px-2.5 py-1.5 text-right font-mono font-bold text-sky-800 whitespace-nowrap">{sr.portal !== null ? `₹${fmtInr(sr.portal)}` : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {activeG9Tile.key === "T17" && booksHsn.length > 0 && (
                  <div className="bg-slate-100 border-t border-slate-300 px-4 py-1.5 text-[10.5px] font-mono font-bold flex flex-wrap justify-between gap-2">
                    <span>Showing {Math.min(80, booksHsn.length)} / {booksHsn.length} HSN rows</span>
                    <span>Total Outward HSN Taxable: ₹{fmtInr(hsnOutwardTotal)} • Total Tax: ₹{fmtInr(hsnOutwardTax)}</span>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-[11px] text-left">
                <thead className="bg-slate-100 text-[9.5px] uppercase text-slate-600 border-b border-slate-300">
                  <tr><th className="px-2.5 py-2">Part</th><th className="px-2.5 py-2">Table</th><th className="px-3 py-2">Description</th><th className="px-3 py-2 text-right">ERP Books ₹</th><th className="px-3 py-2 text-right text-sky-800">Portal (3B / 2B) ₹</th><th className="px-3 py-2 text-right">Diff ₹</th><th className="px-3 py-2">Status</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {gstr9Tiles.map((tile) => {
                    const diff = tile.booksVal !== null && tile.portalVal !== null ? r2(tile.booksVal - tile.portalVal) : null;
                    return (
                      <tr key={tile.key} onClick={() => { setOpenTile(tile.key); setG9Layout("TILES"); }} className="hover:bg-sky-50/60 cursor-pointer">
                        <td className="px-2.5 py-2 font-mono text-slate-600">{tile.part}</td>
                        <td className="px-2.5 py-2 font-mono font-bold text-[#0b3b75]">{tile.tableNo}</td>
                        <td className="px-3 py-2"><div className="font-bold text-slate-900">{tile.heading}</div><div className="text-[10px] text-slate-500">{tile.subtitle}</div></td>
                        <td className="px-3 py-2 text-right font-mono font-semibold text-slate-900">{tile.booksVal !== null ? `₹${fmtInr(tile.booksVal)}` : "—"}</td>
                        <td className="px-3 py-2 text-right font-mono text-sky-800">{tile.portalVal !== null ? `₹${fmtInr(tile.portalVal)}` : "—"}</td>
                        <td className={`px-3 py-2 text-right font-mono font-bold ${diff === null ? "text-slate-400" : Math.abs(diff) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>{diff !== null ? `₹${fmtInr(diff)}` : "—"}</td>
                        <td className="px-3 py-2"><StatusPill status={tile.status} /></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* ==================== 2. GSTR-9C OFFICIAL EXCEL WORKBOOK (TOP + BOTTOM TABS + LIVE RATE-WISE/ITC/TURNOVER VIEW) ==================== */}
      {(view === "GSTR9C" || view === "BOTH") && (
        <div className="bg-white border-2 border-emerald-700/80 rounded-xl shadow-sm overflow-hidden text-xs">
          <div className="bg-[#1b5e3c] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="h-4 w-4 text-emerald-200" />
                <span className="font-bold text-sm">GSTR-9C — Official Excel Workbook (Turnover, Rate-Wise Tax, Net &amp; Expense-Wise ITC)</span>
              </div>
              <div className="text-[10.5px] text-emerald-100 mt-0.5">All 14 Excel tabs below &amp; above • Auto-populated from Books + Portal • Edits auto-save &amp; recalculate</div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button type="button" onClick={resetWorkbook} className="inline-flex items-center gap-1 rounded border border-white/25 bg-white/10 hover:bg-white/20 px-2.5 py-1 text-[10.5px] font-bold text-white"><RotateCcw className="h-3 w-3" /> Reset Auto-Books</button>
              <button type="button" onClick={exportFull9cCsv} className="inline-flex items-center gap-1 rounded bg-white text-[#1b5e3c] hover:bg-emerald-50 px-2.5 py-1 text-[10.5px] font-bold"><Download className="h-3 w-3" /> Export Full 9C (CSV)</button>
            </div>
          </div>

          {/* TOP Excel Tab Strip (immediately visible without scrolling!) */}
          {renderTabStrip("top")}

          <div className="bg-white min-h-[300px]">
            {activeSheet === "HOME" && (
              <div className="p-4 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 border border-emerald-200 rounded-lg bg-emerald-50/40 p-3">
                  <div><div className="text-[9.5px] font-bold uppercase text-emerald-900">1. Financial Year / Period</div><div className="font-mono font-bold text-slate-900 mt-0.5">{periodLabel}</div></div>
                  <div><div className="text-[9.5px] font-bold uppercase text-emerald-900">2. GSTIN</div><div className="font-mono font-bold text-slate-900 mt-0.5">{gstin || "—"}</div></div>
                  <div><div className="text-[9.5px] font-bold uppercase text-emerald-900">3A. Legal Name</div><div className="font-bold text-slate-900 mt-0.5 truncate">{entityName || "—"}</div></div>
                  <div>
                    <div className="text-[9.5px] font-bold uppercase text-emerald-900">4. Filing Mode</div>
                    <select value={draft.liableToAudit} onChange={(e) => updateDraft((p) => ({ ...p, liableToAudit: e.target.value as Gstr9cWorkbookDraft["liableToAudit"] }))} className="w-full mt-0.5 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-semibold">
                      <option value="SELF_CERTIFIED">Self-Certified (&gt; ₹5 Cr)</option>
                      <option value="OPTIONAL_BELOW_5CR">Optional (≤ ₹5 Cr)</option>
                    </select>
                  </div>
                </div>

                {/* Live Snapshot Strip: Turnover | Rate-Wise Tax (5/12/18/28/RCM) | ITC (Table 12 & 14) */}
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
                  <div className="border border-slate-300 rounded-lg overflow-hidden">
                    <div className="bg-emerald-700 text-white px-3 py-1.5 flex justify-between items-center font-bold text-[11px]">
                      <span>Part II — Turnover Recon (Tables 5 &amp; 7)</span>
                      <button type="button" onClick={() => setActiveSheet("T5")} className="underline text-[10px] font-normal">Open 5/7 →</button>
                    </div>
                    <table className="w-full text-[11px] font-mono">
                      <tbody className="divide-y divide-slate-200">
                        <tr><td className="px-2.5 py-1.5 font-sans">5A Gross Turnover (Books)</td><td className="px-2.5 py-1.5 text-right">₹{fmtInr(t5A)}</td></tr>
                        <tr><td className="px-2.5 py-1.5 font-sans">5P Adjusted Turnover</td><td className="px-2.5 py-1.5 text-right font-bold">₹{fmtInr(t5P)}</td></tr>
                        <tr className="bg-sky-50 text-sky-900"><td className="px-2.5 py-1.5 font-sans">5Q Per GSTR-9 / 3B</td><td className="px-2.5 py-1.5 text-right font-bold">₹{fmtInr(t5Q)}</td></tr>
                        <tr className={Math.abs(t5R) <= 10 ? "bg-emerald-50 text-emerald-900 font-bold" : "bg-rose-50 text-rose-900 font-bold"}><td className="px-2.5 py-1.5 font-sans">5R Un-reconciled Diff</td><td className="px-2.5 py-1.5 text-right">₹{fmtInr(t5R)}</td></tr>
                        <tr><td className="px-2.5 py-1.5 font-sans">7E Taxable Turnover</td><td className="px-2.5 py-1.5 text-right">₹{fmtInr(t7E)}</td></tr>
                        <tr className={Math.abs(t7G) <= 10 ? "bg-emerald-50 text-emerald-900 font-bold" : "bg-rose-50 text-rose-900 font-bold"}><td className="px-2.5 py-1.5 font-sans">7G Taxable Diff</td><td className="px-2.5 py-1.5 text-right">₹{fmtInr(t7G)}</td></tr>
                      </tbody>
                    </table>
                  </div>

                  <div className="border border-slate-300 rounded-lg overflow-hidden">
                    <div className="bg-emerald-700 text-white px-3 py-1.5 flex justify-between items-center font-bold text-[11px]">
                      <span>Part III — Rate-Wise Tax (Table 9)</span>
                      <button type="button" onClick={() => setActiveSheet("T9")} className="underline text-[10px] font-normal">Edit Rates →</button>
                    </div>
                    <table className="w-full text-[10.5px] font-mono">
                      <thead className="bg-emerald-50 text-[9px] uppercase text-emerald-950">
                        <tr><th className="px-2 py-1 text-left">Rate</th><th className="px-2 py-1 text-right">Taxable ₹</th><th className="px-2 py-1 text-right">IGST</th><th className="px-2 py-1 text-right">C+S GST</th></tr>
                      </thead>
                      <tbody className="divide-y divide-slate-200">
                        {draft.t9Rates
                          .filter((r) => ["9A — 5%", "9C — 12%", "9E — 18%", "9G — 28%", "9I — 3%", "9K-1 — Others"].includes(r.rateLabel) || r.txval > 0 || r.igst + r.cgst + r.sgst > 0)
                          .slice(0, 7)
                          .map((r) => (
                            <tr key={r.rateLabel}>
                              <td className="px-2 py-1 font-sans font-semibold">{r.rateLabel.replace(/^9[A-Z0-9-]+ — /, "")}</td>
                              <td className="px-2 py-1 text-right">₹{fmtInr(r.txval)}</td>
                              <td className="px-2 py-1 text-right">₹{fmtInr(r.igst)}</td>
                              <td className="px-2 py-1 text-right">₹{fmtInr(r.cgst + r.sgst)}</td>
                            </tr>
                          ))}
                      </tbody>
                      <tfoot className="bg-slate-100 font-bold border-t border-slate-300">
                        <tr><td className="px-2 py-1 font-sans">9P / 9R Diff</td><td className="px-2 py-1 text-right">₹{fmtInr(t9Totals.txval)}</td><td colSpan={2} className={`px-2 py-1 text-right ${Math.abs(t9R) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>Δ ₹{fmtInr(t9R)}</td></tr>
                      </tfoot>
                    </table>
                  </div>

                  <div className="border border-slate-300 rounded-lg overflow-hidden">
                    <div className="bg-emerald-700 text-white px-3 py-1.5 flex justify-between items-center font-bold text-[11px]">
                      <span>Part IV — ITC Recon (Tables 12 &amp; 14)</span>
                      <button type="button" onClick={() => setActiveSheet("T12")} className="underline text-[10px] font-normal">Open 12/14 →</button>
                    </div>
                    <table className="w-full text-[11px] font-mono">
                      <tbody className="divide-y divide-slate-200">
                        <tr><td className="px-2.5 py-1.5 font-sans">12A Net ITC (Audited FS)</td><td className="px-2.5 py-1.5 text-right">₹{fmtInr(t12A)}</td></tr>
                        <tr><td className="px-2.5 py-1.5 font-sans">12D Net ITC After Timing</td><td className="px-2.5 py-1.5 text-right font-bold">₹{fmtInr(t12D)}</td></tr>
                        <tr className="bg-sky-50 text-sky-900"><td className="px-2.5 py-1.5 font-sans">12E ITC Claimed in 9 / 3B</td><td className="px-2.5 py-1.5 text-right font-bold">₹{fmtInr(t12E)}</td></tr>
                        <tr className={Math.abs(t12F) <= 10 ? "bg-emerald-50 text-emerald-900 font-bold" : "bg-rose-50 text-rose-900 font-bold"}><td className="px-2.5 py-1.5 font-sans">12F Un-reconciled ITC</td><td className="px-2.5 py-1.5 text-right">₹{fmtInr(t12F)}</td></tr>
                        <tr><td className="px-2.5 py-1.5 font-sans">14S Expense Eligible ITC</td><td className="px-2.5 py-1.5 text-right">₹{fmtInr(t14Eligible)}</td></tr>
                        <tr className={Math.abs(t14U) <= 10 ? "bg-emerald-50 text-emerald-900 font-bold" : "bg-rose-50 text-rose-900 font-bold"}><td className="px-2.5 py-1.5 font-sans">14U Expense ITC Diff</td><td className="px-2.5 py-1.5 text-right">₹{fmtInr(t14U)}</td></tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </div>
            )}

            {activeSheet === "T5" && (
              <div className="p-4 space-y-2">
                <h4 className="font-bold text-slate-900 text-xs">Table 5 — Reconciliation of Gross Turnover (Audited FS vs GSTR-9)</h4>
                <div className="overflow-x-auto border border-slate-300 rounded">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-emerald-50 text-emerald-950 uppercase text-[9.5px] border-b border-slate-300"><tr><th className="px-3 py-2 w-20">Row</th><th className="px-3 py-2">Particulars</th><th className="px-3 py-2 text-right w-48">Amount ₹</th></tr></thead>
                    <tbody className="divide-y divide-slate-200">
                      <tr className="bg-slate-50 font-semibold"><td className="px-3 py-2 font-mono text-[#1b5e3c]">5A</td><td className="px-3 py-2">Turnover (including exports) as per Audited Financial Statements (Auto Books)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t5A)}</td></tr>
                      {T5_ADJ_FIELDS.map((f) => (
                        <tr key={f.code} className="hover:bg-emerald-50/30">
                          <td className="px-3 py-1 font-mono font-semibold text-slate-700">{f.code}</td>
                          <td className="px-3 py-1 text-slate-800">{f.label}</td>
                          <td className="px-2 py-1"><input type="number" step="0.01" value={draft.t5Adj[f.code] || 0} onChange={(e) => updateDraft((p) => ({ ...p, t5Adj: { ...p.t5Adj, [f.code]: numVal(e.target.value) } }))} className="w-full rounded border border-slate-300 px-2 py-0.5 text-right font-mono text-[11px]" /></td>
                        </tr>
                      ))}
                      <tr className="bg-emerald-50/70 font-bold"><td className="px-3 py-2 font-mono text-[#1b5e3c]">5P</td><td className="px-3 py-2">Annual Turnover after adjustments (5A + 5B..5O)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t5P)}</td></tr>
                      <tr className="bg-sky-50 font-bold text-sky-900"><td className="px-3 py-2 font-mono">5Q</td><td className="px-3 py-2">Turnover as declared in Annual Return (GSTR-9 / 3B)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t5Q)}</td></tr>
                      <tr className={Math.abs(t5R) <= 10 ? "bg-emerald-100 font-extrabold text-emerald-950" : "bg-rose-100 font-extrabold text-rose-950"}><td className="px-3 py-2 font-mono">5R</td><td className="px-3 py-2">Un-Reconciled Turnover (5Q − 5P)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t5R)}</td></tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {activeSheet === "T6" && renderReasonsSheet("T6", "6", "Table 6 — Reasons for Un-Reconciled Difference in Annual Gross Turnover", t5R)}

            {activeSheet === "T7" && (
              <div className="p-4 space-y-2">
                <h4 className="font-bold text-slate-900 text-xs">Table 7 — Reconciliation of Taxable Turnover</h4>
                <div className="overflow-x-auto border border-slate-300 rounded">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-emerald-50 text-emerald-950 uppercase text-[9.5px] border-b border-slate-300"><tr><th className="px-3 py-2 w-20">Row</th><th className="px-3 py-2">Particulars</th><th className="px-3 py-2 text-right w-48">Amount ₹</th></tr></thead>
                    <tbody className="divide-y divide-slate-200">
                      <tr className="bg-slate-50 font-semibold"><td className="px-3 py-2 font-mono">7A</td><td className="px-3 py-2">Annual Turnover after adjustments (from 5P)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t7A)}</td></tr>
                      <tr><td className="px-3 py-1.5 font-mono">7B</td><td className="px-3 py-1.5">Exempted, Nil rated, Non-GST supplies, No-Supply (-)</td><td className="px-2 py-1"><input type="number" step="0.01" value={draft.t7BExemptNil} onChange={(e) => updateDraft((p) => ({ ...p, t7BExemptNil: numVal(e.target.value) }))} className="w-full rounded border border-slate-300 px-2 py-0.5 text-right font-mono" /></td></tr>
                      <tr><td className="px-3 py-1.5 font-mono">7C</td><td className="px-3 py-1.5">Zero rated supplies without payment of tax (-)</td><td className="px-2 py-1"><input type="number" step="0.01" value={draft.t7CZeroRatedWop} onChange={(e) => updateDraft((p) => ({ ...p, t7CZeroRatedWop: numVal(e.target.value) }))} className="w-full rounded border border-slate-300 px-2 py-0.5 text-right font-mono" /></td></tr>
                      <tr><td className="px-3 py-1.5 font-mono">7D</td><td className="px-3 py-1.5">Supplies on which tax paid by recipient (RCM) (-)</td><td className="px-2 py-1"><input type="number" step="0.01" value={draft.t7DRcmSupplies} onChange={(e) => updateDraft((p) => ({ ...p, t7DRcmSupplies: numVal(e.target.value) }))} className="w-full rounded border border-slate-300 px-2 py-0.5 text-right font-mono" /></td></tr>
                      <tr className="bg-emerald-50/70 font-bold"><td className="px-3 py-2 font-mono">7E</td><td className="px-3 py-2">Taxable Turnover as per adjustments (7A − 7B − 7C − 7D)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t7E)}</td></tr>
                      <tr className="bg-sky-50 font-bold text-sky-900"><td className="px-3 py-2 font-mono">7F</td><td className="px-3 py-2">Taxable Turnover declared in GSTR-9 / 3B</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t7F)}</td></tr>
                      <tr className={Math.abs(t7G) <= 10 ? "bg-emerald-100 font-extrabold text-emerald-950" : "bg-rose-100 font-extrabold text-rose-950"}><td className="px-3 py-2 font-mono">7G</td><td className="px-3 py-2">Un-Reconciled Taxable Turnover (7F − 7E)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t7G)}</td></tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {activeSheet === "T8" && renderReasonsSheet("T8", "8", "Table 8 — Reasons for Un-Reconciled Difference in Taxable Turnover", t7G)}

            {activeSheet === "T9" && (
              <div className="p-4 space-y-2">
                <h4 className="font-bold text-slate-900 text-xs">Table 9 — Rate-Wise Tax Payable &amp; Amount Paid Reconciliation (Auto-Filled by Actual GST Rate!)</h4>
                {renderRateMatrix(
                  draft.t9Rates,
                  (idx, field, val) => updateDraft((p) => ({ ...p, t9Rates: p.t9Rates.map((r, i) => (i === idx ? { ...r, [field]: val } : r)) })),
                  "9P — Total Amount to be Paid as per Tables Above",
                  { qLabel: "9Q — Total Amount Paid as Declared in Annual Return (GSTR-9 / 3B 3.1 + RCM)", qVal: t9Q, rLabel: "9R — Un-Reconciled Payment of Amount (9Q − 9P)", rVal: t9R }
                )}
              </div>
            )}

            {activeSheet === "T10" && renderReasonsSheet("T10", "10", "Table 10 — Reasons for Un-Reconciled Payment of Amount", t9R)}

            {activeSheet === "T11" && (
              <div className="p-4 space-y-2">
                <div className="flex items-center justify-between"><h4 className="font-bold text-slate-900 text-xs">Table 11 — Additional Amount Payable but Not Paid</h4><span className="font-mono font-bold text-[#1b5e3c]">Total: ₹{fmtInr(t11Total)}</span></div>
                {renderRateMatrix(draft.t11Rows, (idx, field, val) => updateDraft((p) => ({ ...p, t11Rows: p.t11Rows.map((r, i) => (i === idx ? { ...r, [field]: val } : r)) })), "Total Additional Liability (Table 11)")}
              </div>
            )}

            {activeSheet === "T12" && (
              <div className="p-4 space-y-2">
                <h4 className="font-bold text-slate-900 text-xs">Table 12 — Reconciliation of Net Input Tax Credit (ITC)</h4>
                <div className="overflow-x-auto border border-slate-300 rounded">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-emerald-50 text-emerald-950 uppercase text-[9.5px] border-b border-slate-300"><tr><th className="px-3 py-2 w-20">Row</th><th className="px-3 py-2">Particulars</th><th className="px-3 py-2 text-right w-48">Amount ₹</th></tr></thead>
                    <tbody className="divide-y divide-slate-200">
                      <tr className="bg-slate-50 font-semibold"><td className="px-3 py-2 font-mono">12A</td><td className="px-3 py-2">ITC availed (after reversals) as per Audited FS (Auto Books)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t12A)}</td></tr>
                      <tr><td className="px-3 py-1.5 font-mono">12B</td><td className="px-3 py-1.5">ITC booked in earlier FYs claimed in current FY (+)</td><td className="px-2 py-1"><input type="number" step="0.01" value={draft.t12BPrevFyClaimedCurr} onChange={(e) => updateDraft((p) => ({ ...p, t12BPrevFyClaimedCurr: numVal(e.target.value) }))} className="w-full rounded border border-slate-300 px-2 py-0.5 text-right font-mono" /></td></tr>
                      <tr><td className="px-3 py-1.5 font-mono">12C</td><td className="px-3 py-1.5">ITC booked in current FY claimed in subsequent FYs (-)</td><td className="px-2 py-1"><input type="number" step="0.01" value={draft.t12CCurrFyClaimedNext} onChange={(e) => updateDraft((p) => ({ ...p, t12CCurrFyClaimedNext: numVal(e.target.value) }))} className="w-full rounded border border-slate-300 px-2 py-0.5 text-right font-mono" /></td></tr>
                      <tr className="bg-emerald-50/70 font-bold"><td className="px-3 py-2 font-mono">12D</td><td className="px-3 py-2">ITC availed as per Audited FS / Books (12A + 12B − 12C)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t12D)}</td></tr>
                      <tr className="bg-sky-50 font-bold text-sky-900"><td className="px-3 py-2 font-mono">12E</td><td className="px-3 py-2">ITC claimed in Annual Return (GSTR-9 Table 7J / 3B 4C)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t12E)}</td></tr>
                      <tr className={Math.abs(t12F) <= 10 ? "bg-emerald-100 font-extrabold text-emerald-950" : "bg-rose-100 font-extrabold text-rose-950"}><td className="px-3 py-2 font-mono">12F</td><td className="px-3 py-2">Un-Reconciled ITC (12E − 12D)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t12F)}</td></tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {activeSheet === "T13" && renderReasonsSheet("T13", "13", "Table 13 — Reasons for Un-Reconciled Difference in ITC (Table 12)", t12F)}

            {activeSheet === "T14" && (
              <div className="p-4 space-y-2">
                <h4 className="font-bold text-slate-900 text-xs">Table 14 — Expense Head-Wise Reconciliation of ITC (Audited FS vs GSTR-9)</h4>
                <div className="overflow-x-auto border border-slate-300 rounded">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-emerald-50 text-emerald-950 uppercase text-[9.5px] border-b border-slate-300"><tr><th className="px-2.5 py-2 w-16">Row</th><th className="px-3 py-2">Expense Head</th><th className="px-2 py-2 text-right w-36">Value ₹</th><th className="px-2 py-2 text-right w-36">Total ITC ₹</th><th className="px-2 py-2 text-right w-36">Eligible ITC ₹</th></tr></thead>
                    <tbody className="divide-y divide-slate-200">
                      {draft.t14Rows.map((row, idx) => (
                        <tr key={row.code} className="hover:bg-emerald-50/30">
                          <td className="px-2.5 py-1 font-mono font-semibold text-slate-700">{row.code}</td>
                          <td className="px-3 py-1 text-slate-800">{row.head}</td>
                          {(["value", "totalItc", "eligibleItc"] as const).map((f) => (
                            <td key={f} className="px-1.5 py-1"><input type="number" step="0.01" value={row[f]} onChange={(e) => updateDraft((p) => ({ ...p, t14Rows: p.t14Rows.map((x, i) => (i === idx ? { ...x, [f]: numVal(e.target.value) } : x)) }))} className="w-full rounded border border-slate-200 px-1.5 py-0.5 text-right font-mono text-[11px]" /></td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="bg-slate-100 border-t-2 border-slate-400 font-mono font-bold text-[11px]">
                      <tr><td className="px-2.5 py-2">14R–S</td><td className="px-3 py-2 font-sans">Total Eligible ITC Availed (14S)</td><td className="px-2 py-2 text-right">₹{fmtInr(t14TotalVal)}</td><td className="px-2 py-2 text-right">₹{fmtInr(t14TotalItc)}</td><td className="px-2 py-2 text-right">₹{fmtInr(t14Eligible)}</td></tr>
                      <tr className="bg-sky-50 text-sky-900"><td className="px-2.5 py-1.5">14T</td><td colSpan={3} className="px-3 py-1.5 font-sans">ITC Claimed in Annual Return (GSTR-9 / 3B 4C)</td><td className="px-2 py-1.5 text-right">₹{fmtInr(t14T)}</td></tr>
                      <tr className={Math.abs(t14U) <= 10 ? "bg-emerald-100 text-emerald-950" : "bg-rose-100 text-rose-950"}><td className="px-2.5 py-1.5">14U</td><td colSpan={3} className="px-3 py-1.5 font-sans font-extrabold">Un-Reconciled ITC (14T − 14S)</td><td className="px-2 py-1.5 text-right font-extrabold">₹{fmtInr(t14U)}</td></tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            )}

            {activeSheet === "T15" && renderReasonsSheet("T15", "15", "Table 15 — Reasons for Un-Reconciled Expense-Wise ITC (Table 14)", t14U)}

            {activeSheet === "T16" && (
              <div className="p-4 space-y-2">
                <h4 className="font-bold text-slate-900 text-xs">Table 16 — Tax Payable on Un-Reconciled Difference in ITC</h4>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                  {([["cgst", "CGST ₹"], ["sgst", "SGST / UT ₹"], ["igst", "IGST ₹"], ["cess", "Cess ₹"], ["interest", "Interest ₹"], ["penalty", "Penalty ₹"]] as const).map(([f, lbl]) => (
                    <label key={f} className="rounded border border-slate-300 bg-slate-50 p-2.5 space-y-1"><span className="text-[10px] font-bold text-slate-600 uppercase">{lbl}</span><input type="number" step="0.01" value={draft.t16Tax[f]} onChange={(e) => updateDraft((p) => ({ ...p, t16Tax: { ...p.t16Tax, [f]: numVal(e.target.value) } }))} className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs" /></label>
                  ))}
                </div>
                <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 font-mono font-bold text-emerald-950 text-right">Total Table 16 Payable: ₹{fmtInr(t16Total)}</div>
              </div>
            )}

            {activeSheet === "PART_V" && (
              <div className="p-4 space-y-4">
                <h4 className="font-bold text-slate-900 text-xs">Part V — Auditor / Taxpayer Recommendation on Additional Liability (DRC-03)</h4>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {([["cgst", "CGST ₹"], ["sgst", "SGST / UT ₹"], ["igst", "IGST ₹"], ["cess", "Cess ₹"], ["interest", "Interest ₹"], ["lateFee", "Late Fee ₹"], ["penalty", "Penalty ₹"], ["others", "Others ₹"]] as const).map(([f, lbl]) => (
                    <label key={f} className="rounded border border-slate-300 bg-slate-50 p-2.5 space-y-1"><span className="text-[10px] font-bold text-slate-600 uppercase">{lbl}</span><input type="number" step="0.01" value={draft.partVAddl[f]} onChange={(e) => updateDraft((p) => ({ ...p, partVAddl: { ...p.partVAddl, [f]: numVal(e.target.value) } }))} className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs" /></label>
                  ))}
                </div>
                <div className="rounded border-2 border-emerald-700 bg-emerald-50 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2"><span className="font-bold text-emerald-950">Total Additional Liability Recommended (Part V)</span><span className="font-mono text-sm font-extrabold text-[#1b5e3c]">₹{fmtInr(partVTotal)}</span></div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 border-t border-slate-200 pt-3">
                  <label className="space-y-1"><span className="text-[10px] font-bold text-slate-600 uppercase">DRC-03 ARN</span><input value={draft.drc03Arn} onChange={(e) => updateDraft((p) => ({ ...p, drc03Arn: e.target.value }))} placeholder="AD07..." className="w-full rounded border border-slate-300 px-2 py-1 font-mono" /></label>
                  <label className="space-y-1"><span className="text-[10px] font-bold text-slate-600 uppercase">Signatory / Auditor</span><input value={draft.signatoryName} onChange={(e) => updateDraft((p) => ({ ...p, signatoryName: e.target.value }))} className="w-full rounded border border-slate-300 px-2 py-1" /></label>
                  <label className="space-y-1"><span className="text-[10px] font-bold text-slate-600 uppercase">Place</span><input value={draft.place} onChange={(e) => updateDraft((p) => ({ ...p, place: e.target.value }))} className="w-full rounded border border-slate-300 px-2 py-1" /></label>
                  <label className="space-y-1"><span className="text-[10px] font-bold text-slate-600 uppercase">Date</span><input type="date" value={draft.signDate} onChange={(e) => updateDraft((p) => ({ ...p, signDate: e.target.value }))} className="w-full rounded border border-slate-300 px-2 py-1 font-mono" /></label>
                </div>
              </div>
            )}
          </div>

          {/* BOTTOM Excel Tab Strip */}
          {renderTabStrip("bottom")}
        </div>
      )}
    </div>
  );
}
