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
import type { Gstr9And9cSummary } from "@/lib/gst-recon";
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
  // Table 5 adjustments (5B to 5O)
  t5Adj: Record<string, number>;
  // Table 7 adjustments (7B to 7D)
  t7BExemptNil: number;
  t7CZeroRatedWop: number;
  t7DRcmSupplies: number;
  // Table 9 rate rows (taxable/cgst/sgst/igst/cess)
  t9Rates: RateRow9[];
  // Table 11 additional payable
  t11Rows: RateRow9[];
  // Table 12 adjustments
  t12BPrevFyClaimedCurr: number;
  t12CCurrFyClaimedNext: number;
  // Table 14 expense head rows
  t14Rows: ExpenseRow14[];
  // Table 16 ITC diff payable
  t16Tax: { igst: number; cgst: number; sgst: number; cess: number; interest: number; penalty: number };
  // Part V recommendation
  partVAddl: { igst: number; cgst: number; sgst: number; cess: number; interest: number; lateFee: number; penalty: number; others: number };
  // Reason tables
  reasons: Record<"T6" | "T8" | "T10" | "T13" | "T15", ReasonEntry[]>;
}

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

const GSTR9C_SHEET_TABS: Array<{ key: Gstr9cSheetKey; tabLabel: string; part: string }> = [
  { key: "HOME", tabLabel: "Home (PT I)", part: "Part I" },
  { key: "T5", tabLabel: "PT II (5)", part: "Part II" },
  { key: "T6", tabLabel: "PT II (6)", part: "Part II" },
  { key: "T7", tabLabel: "PT II (7)", part: "Part II" },
  { key: "T8", tabLabel: "PT II (8)", part: "Part II" },
  { key: "T9", tabLabel: "PT III (9)", part: "Part III" },
  { key: "T10", tabLabel: "PT III (10)", part: "Part III" },
  { key: "T11", tabLabel: "PT III (11)", part: "Part III" },
  { key: "T12", tabLabel: "PT IV (12)", part: "Part IV" },
  { key: "T13", tabLabel: "PT IV (13)", part: "Part IV" },
  { key: "T14", tabLabel: "PT IV (14)", part: "Part IV" },
  { key: "T15", tabLabel: "PT IV (15)", part: "Part IV" },
  { key: "T16", tabLabel: "PT IV (16)", part: "Part IV" },
  { key: "PART_V", tabLabel: "Part V", part: "Part V" },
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

function makeDefaultDraft(data: Gstr9And9cSummary, entityName: string | undefined): Gstr9cWorkbookDraft {
  const t5Adj: Record<string, number> = {};
  for (const f of T5_ADJ_FIELDS) t5Adj[f.code] = 0;

  // Seed Table 9 18% line or Others with Books total if single aggregate
  const t9Rates: RateRow9[] = DEFAULT_RATE_LABELS.map((rateLabel) => ({
    rateLabel,
    txval: 0,
    cgst: 0,
    sgst: 0,
    igst: 0,
    cess: 0,
  }));
  const idx18 = t9Rates.findIndex((r) => r.rateLabel === "9E — 18%");
  if (idx18 >= 0 && (data.annualTurnoverInr > 0 || data.gstr9.part2TotalOutputTax > 0)) {
    t9Rates[idx18] = {
      rateLabel: "9E — 18%",
      txval: r2(data.annualTurnoverInr),
      cgst: 0,
      sgst: 0,
      igst: r2(data.gstr9.part2TotalOutputTax),
      cess: 0,
    };
  }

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

  const isMandatory = data.annualTurnoverInr > 50000000;
  return {
    liableToAudit: isMandatory ? "SELF_CERTIFIED" : "OPTIONAL_BELOW_5CR",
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
    reasons: {
      T6: [],
      T8: [],
      T10: [],
      T13: [],
      T15: [],
    },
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
}: GstGstr9And9cTablesProps) {
  const [view, setView] = useState<"GSTR9" | "GSTR9C" | "BOTH">("BOTH");
  const [g9Layout, setG9Layout] = useState<"TILES" | "LIST">("TILES");
  const [openTile, setOpenTile] = useState<Gstr9TileKey>("T4");
  const [activeSheet, setActiveSheet] = useState<Gstr9cSheetKey>("HOME");

  const storageKey = useMemo(
    () => `gstr9c_wb_v1_${(gstin || entityName || "entity").replace(/[^a-zA-Z0-9]/g, "_")}_${periodLabel.replace(/[^a-zA-Z0-9]/g, "_")}`,
    [gstin, entityName, periodLabel]
  );

  const [draft, setDraft] = useState<Gstr9cWorkbookDraft>(() => makeDefaultDraft(data, entityName));
  const [draftLoadedKey, setDraftLoadedKey] = useState("");

  useEffect(() => {
    if (draftLoadedKey === storageKey) return;
    try {
      const saved = typeof window !== "undefined" ? window.localStorage.getItem(storageKey) : null;
      if (saved) {
        const parsed = JSON.parse(saved) as Partial<Gstr9cWorkbookDraft>;
        const base = makeDefaultDraft(data, entityName);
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
      setDraft(makeDefaultDraft(data, entityName));
      setDraftLoadedKey(storageKey);
    });
  }, [storageKey, data, entityName, draftLoadedKey]);

  const updateDraft = (updater: (prev: Gstr9cWorkbookDraft) => Gstr9cWorkbookDraft) => {
    setDraft((prev) => {
      const next = updater(prev);
      try {
        if (typeof window !== "undefined") window.localStorage.setItem(storageKey, JSON.stringify(next));
      } catch {
        // storage quota full — ignore gracefully
      }
      return next;
    });
  };

  const resetWorkbook = () => {
    if (typeof window !== "undefined" && !window.confirm("Reset all manual GSTR-9C Excel adjustments back to ERP Books values?")) return;
    try {
      if (typeof window !== "undefined") window.localStorage.removeItem(storageKey);
    } catch {
      // ignore
    }
    setDraft(makeDefaultDraft(data, entityName));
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
      if (f.sign === "-") return sum - Math.abs(v);
      return sum + v;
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
    (acc, r) => ({
      txval: r2(acc.txval + r.txval),
      cgst: r2(acc.cgst + r.cgst),
      sgst: r2(acc.sgst + r.sgst),
      igst: r2(acc.igst + r.igst),
      cess: r2(acc.cess + r.cess),
    }),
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

  const t16Total = r2(
    draft.t16Tax.igst + draft.t16Tax.cgst + draft.t16Tax.sgst + draft.t16Tax.cess + draft.t16Tax.interest + draft.t16Tax.penalty
  );
  const partVTotal = r2(
    draft.partVAddl.igst +
      draft.partVAddl.cgst +
      draft.partVAddl.sgst +
      draft.partVAddl.cess +
      draft.partVAddl.interest +
      draft.partVAddl.lateFee +
      draft.partVAddl.penalty +
      draft.partVAddl.others
  );

  // ===== Official GSTN Portal GSTR-9 Tiles (Tables 4–18) =====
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
    subRows: Array<{ code: string; desc: string; books: number | null; portal: number | null; note?: string }>;
  }> = [
    {
      key: "T4",
      part: "Part II",
      tableNo: "4",
      heading: "Outward & inward supplies on which tax is payable",
      subtitle: "4A B2C • 4B B2B • 4C Exp WPAY • 4G RCM • 4I–4L CN/DN",
      booksLabel: "Taxable (Books)",
      booksVal: data.annualTurnoverInr,
      portalLabel: "GSTR-3B 3.1",
      portalVal: has3b ? gstr3bAgg.outwardTaxable : null,
      status: !has3b ? "PENDING" : Math.abs(data.annualTurnoverInr - gstr3bAgg.outwardTaxable) <= 10 ? "OK" : "DIFF",
      subRows: [
        { code: "4A–4B", desc: "Supplies made to un-registered (B2C) & registered (B2B) persons", books: data.gstr9.part2OutwardTaxable, portal: has3b ? gstr3bAgg.outwardTaxable : null, note: "ERP Sales & Outward DN (excl. Export/Nil)" },
        { code: "4C–4E", desc: "Zero rated (Export on payment of tax), SEZ WPAY & Deemed Exports", books: 0, portal: null, note: "Auto-split from EXPWP / SEZWP tags" },
        { code: "4F", desc: "Advances on which tax paid but invoice not issued", books: 0, portal: null },
        { code: "4G", desc: "Inward supplies on which tax is paid on reverse charge (RCM)", books: null, portal: has3b ? gstr3bAgg.rcmTaxTotal : null, note: "GSTR-3B Table 3.1(d) liability" },
        { code: "4I–4J", desc: "Credit Notes (-) & Debit Notes (+) in respect of B–E above", books: data.gstr9.part2CreditNotesNet, portal: null },
        { code: "4K–4L", desc: "Supplies / tax declared or reduced through Amendments (+/-)", books: 0, portal: null },
        { code: "4N (Tax)", desc: "Total Output Tax Payable (IGST + CGST + SGST + Cess)", books: data.gstr9.part2TotalOutputTax, portal: has3b ? gstr3bAgg.outwardTaxTotal : null, note: "Reconciles directly with GSTR-3B Table 3.1 Tax" },
      ],
    },
    {
      key: "T5",
      part: "Part II",
      tableNo: "5",
      heading: "Outward supplies on which tax is NOT payable",
      subtitle: "5A Exp WOP • 5B SEZ WOP • 5D Exempt • 5E Nil • 5F Non-GST",
      booksLabel: "Exp / Nil (Books)",
      booksVal: data.gstr9.part2ExportsAndNil,
      portalLabel: "Portal 1 / 3B",
      portalVal: null,
      status: data.gstr9.part2ExportsAndNil > 0 ? "INFO" : "OPTIONAL",
      subRows: [
        { code: "5A", desc: "Zero rated supply (Export) without payment of tax", books: data.gstr9.part2ExportsAndNil, portal: null },
        { code: "5B", desc: "Supply to SEZs without payment of tax", books: 0, portal: null },
        { code: "5C", desc: "Supplies on which tax is to be paid by recipient on RCM", books: 0, portal: null },
        { code: "5D–5E", desc: "Exempted & Nil Rated supplies", books: 0, portal: null, note: "Clubbed reporting allowed on portal" },
        { code: "5F", desc: "Non-GST Supply (includes 'no supply')", books: 0, portal: null },
        { code: "5H–5K", desc: "Credit Notes, Debit Notes & Amendments for Table 5", books: 0, portal: null },
        { code: "5N", desc: "Total Turnover incl. Advances (4N + 5M)", books: data.annualTurnoverInr, portal: has3b ? gstr3bAgg.outwardTaxable : null },
      ],
    },
    {
      key: "T6",
      part: "Part III",
      tableNo: "6",
      heading: "Details of ITC availed during the financial year",
      subtitle: "6A Auto 3B • 6B Inputs/Cap/Svc • 6E Import BOE • 6O Total",
      booksLabel: "ITC Claimed (Books)",
      booksVal: data.gstr9.part3ItcBooksClaimed,
      portalLabel: "GSTR-3B 4C",
      portalVal: has3b ? gstr3bAgg.itcNet : null,
      status: !has3b ? "PENDING" : Math.abs(data.gstr9.part3ItcBooksClaimed - gstr3bAgg.itcNet) <= 10 ? "OK" : "DIFF",
      subRows: [
        { code: "6A", desc: "Total ITC availed through Form GSTR-3B (sum of 4A)", books: data.gstr9.part3ItcBooksClaimed, portal: has3b ? gstr3bAgg.itcNet : null },
        { code: "6B", desc: "Inward supplies (other than imports & RCM) — Inputs / Cap Goods / Services", books: r2(data.gstr9.part3ItcBooksClaimed - data.gstr9.part3ImportIgstBoe), portal: has3b ? Math.max(0, r2(gstr3bAgg.itcNet - gstr3bAgg.itcImpg)) : null },
        { code: "6C–6D", desc: "Inward supplies received from UR/Reg liable to Reverse Charge", books: 0, portal: has3b ? gstr3bAgg.rcmTaxTotal : null },
        { code: "6E", desc: "Import of goods (including supplies from SEZs — Bill of Entry IGST)", books: data.gstr9.part3ImportIgstBoe, portal: has3b ? gstr3bAgg.itcImpg : null },
        { code: "6F", desc: "Import of services (excluding inward supplies from SEZs)", books: 0, portal: null },
        { code: "6G–6M", desc: "ISD Credits, Reclaimed Rule 37, TRAN-1/2 & other ITC", books: 0, portal: null },
        { code: "6O", desc: "Total ITC availed (6I + 6N)", books: data.gstr9.part3ItcBooksClaimed, portal: has3b ? gstr3bAgg.itcNet : null },
      ],
    },
    {
      key: "T7",
      part: "Part III",
      tableNo: "7",
      heading: "Details of ITC Reversed and Ineligible ITC",
      subtitle: "7A Rule 37 • 7C–7D Rule 42/43 • 7E Sec 17(5) • 7J Net ITC",
      booksLabel: "Ineligible (Books)",
      booksVal: data.gstr9.part3IneligibleItcPartB,
      portalLabel: "GSTR-3B 4B",
      portalVal: has3b ? gstr3bAgg.itcRev : null,
      status: !has3b ? "PENDING" : Math.abs(data.gstr9.part3IneligibleItcPartB - gstr3bAgg.itcRev) <= 10 ? "OK" : "DIFF",
      subRows: [
        { code: "7A", desc: "As per Rule 37 (180-day non-payment reversal)", books: 0, portal: null },
        { code: "7B–7D", desc: "Rules 39, 42 & 43 (ISD & common credit reversals)", books: 0, portal: null },
        { code: "7E", desc: "As per Section 17(5) (Blocked / Ineligible ITC)", books: data.gstr9.part3IneligibleItcPartB, portal: has3b ? gstr3bAgg.itcRev : null },
        { code: "7F–7H", desc: "TRAN reversals & other reversals", books: 0, portal: null },
        { code: "7I", desc: "Total ITC Reversed (Sum of A to H)", books: data.gstr9.part3IneligibleItcPartB, portal: has3b ? gstr3bAgg.itcRev : null },
        { code: "7J", desc: "Net ITC Available for Utilization (6O - 7I)", books: r2(data.gstr9.part3ItcBooksClaimed - data.gstr9.part3IneligibleItcPartB), portal: has3b ? r2(gstr3bAgg.itcNet - gstr3bAgg.itcRev) : null },
      ],
    },
    {
      key: "T8",
      part: "Part III",
      tableNo: "8",
      heading: "Other ITC related information (GSTR-2B Match)",
      subtitle: "8A Auto GSTR-2B • 8B 6B+6H • 8D Diff • 8K Lapsed ITC",
      booksLabel: "Claimed (8B)",
      booksVal: data.gstr9.part3ItcBooksClaimed,
      portalLabel: "GSTR-2B (8A)",
      portalVal: has2b ? data.gstr9.part3ItcPortal2bTable8A : null,
      status: !has2b ? "PENDING" : Math.abs(data.gstr9.part3ItcDifference8D) <= 10 ? "OK" : "DIFF",
      subRows: [
        { code: "8A", desc: "ITC as per GSTR-2B (Table 3 thereof — Auto-populated)", books: null, portal: has2b ? data.gstr9.part3ItcPortal2bTable8A : null, note: has2b ? "Synced from DB GSTR-2B" : "Run Import API for GSTR-2B" },
        { code: "8B", desc: "ITC as per sum total of 6(B) and 6(H) above", books: r2(data.gstr9.part3ItcBooksClaimed - data.gstr9.part3ImportIgstBoe), portal: has3b ? Math.max(0, r2(gstr3bAgg.itcNet - gstr3bAgg.itcImpg)) : null },
        { code: "8C", desc: "ITC on inward supplies received in FY but availed in next FY (Apr–Nov)", books: 0, portal: null },
        { code: "8D", desc: "Difference [A - (B + C)]", books: data.gstr9.part3ItcDifference8D, portal: has2b ? 0 : null, note: "Explained by pending Import BOEs / timing" },
        { code: "8G–8H", desc: "IGST paid on import of goods (incl. SEZ) vs availed in 6(E)", books: data.gstr9.part3ImportIgstBoe, portal: has3b ? gstr3bAgg.itcImpg : null },
        { code: "8K", desc: "Total ITC to be lapsed in current FY (E + F + J)", books: 0, portal: null },
      ],
    },
    {
      key: "T9",
      part: "Part IV",
      tableNo: "9",
      heading: "Details of tax paid as declared in returns filed",
      subtitle: "IGST • CGST • SGST • Cess • Paid Cash vs Credit Ledger",
      booksLabel: "Payable (Books)",
      booksVal: data.gstr9.part2TotalOutputTax,
      portalLabel: "Paid 3B 6.1",
      portalVal: has3b ? r2(gstr3bAgg.paidItc + gstr3bAgg.paidCash) : null,
      status: !has3b ? "PENDING" : Math.abs(data.gstr9.part2TotalOutputTax - (gstr3bAgg.paidItc + gstr3bAgg.paidCash)) <= 10 ? "OK" : "DIFF",
      subRows: [
        { code: "9 (Total)", desc: "Total Tax Payable vs Total Paid (Cash + ITC in GSTR-3B 6.1)", books: data.gstr9.part2TotalOutputTax, portal: has3b ? r2(gstr3bAgg.paidItc + gstr3bAgg.paidCash) : null },
        { code: "9 (ITC)", desc: "Paid through Electronic Credit Ledger (IGST / CGST / SGST)", books: data.gstr9.part2TotalOutputTax, portal: has3b ? gstr3bAgg.paidItc : null },
        { code: "9 (Cash)", desc: "Paid through Electronic Cash Ledger (PMT-06)", books: 0, portal: has3b ? gstr3bAgg.paidCash : null },
        { code: "9 (Int)", desc: "Interest / Late Fee / Penalty Paid", books: 0, portal: 0 },
      ],
    },
    {
      key: "T10_13",
      part: "Part V",
      tableNo: "10–13",
      heading: "Transactions of FY declared in next FY returns",
      subtitle: "10/11 Outward Amendments • 12 ITC Reversed • 13 ITC Availed",
      booksLabel: "Prev FY Adj",
      booksVal: 0,
      portalLabel: "Next FY Apr–Nov",
      portalVal: null,
      status: "OPTIONAL",
      subRows: [
        { code: "10", desc: "Supplies / tax declared through Amendments (+) (net of debit notes)", books: 0, portal: null },
        { code: "11", desc: "Supplies / tax reduced through Amendments (-) (net of credit notes)", books: 0, portal: null },
        { code: "12", desc: "Reversal of ITC availed during previous financial year", books: 0, portal: null },
        { code: "13", desc: "ITC availed for the previous financial year (mandatory if applicable)", books: 0, portal: null },
      ],
    },
    {
      key: "T14",
      part: "Part V",
      tableNo: "14",
      heading: "Differential tax paid on Tables 10 & 11",
      subtitle: "IGST • CGST • SGST • Cess • Interest paid via next FY 3B",
      booksLabel: "Differential Tax",
      booksVal: 0,
      portalLabel: "Portal Paid",
      portalVal: null,
      status: "OPTIONAL",
      subRows: [
        { code: "14A–D", desc: "Integrated / Central / State / Cess Tax Payable & Paid", books: 0, portal: null },
        { code: "14E", desc: "Interest Payable & Paid", books: 0, portal: null },
      ],
    },
    {
      key: "T15",
      part: "Part VI",
      tableNo: "15",
      heading: "Particulars of Demands and Refunds",
      subtitle: "15A–15D Refunds Claimed/Sanctioned • 15E–15G Tax Demands",
      booksLabel: "Refund / Demand",
      booksVal: 0,
      portalLabel: "Portal Notices",
      portalVal: null,
      status: "OPTIONAL",
      subRows: [
        { code: "15A–D", desc: "Total Refund Claimed, Sanctioned, Rejected & Pending", books: 0, portal: null },
        { code: "15E–G", desc: "Total Demand of Taxes, Taxes Paid & Pending Demand", books: 0, portal: null },
      ],
    },
    {
      key: "T16",
      part: "Part VI",
      tableNo: "16",
      heading: "Composition, Deemed Supply & Goods on Approval",
      subtitle: "16A Composition • 16B Sec 143 Job Work • 16C Approval Basis",
      booksLabel: "Supplies",
      booksVal: 0,
      portalLabel: "Manual",
      portalVal: null,
      status: "OPTIONAL",
      subRows: [
        { code: "16A", desc: "Supplies received from Composition taxpayers", books: 0, portal: null },
        { code: "16B", desc: "Deemed supply under Section 143 (Job work not returned)", books: 0, portal: null },
        { code: "16C", desc: "Goods sent on approval basis but not returned", books: 0, portal: null },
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
      subRows: booksHsn.slice(0, 50).map((h) => ({
        code: `${h.hsn} (${h.uqc})`,
        desc: `${h.desc || "Goods/Service"} • Qty ${Number(h.qty || 0).toFixed(2)} • Rate ${h.gstRate ?? 0}%`,
        books: r2(h.txval),
        portal: null,
        note: `Tax ₹${fmtInr(Number(h.iamt || 0) + Number(h.camt || 0) + Number(h.samt || 0) + Number(h.csamt || 0))}`,
      })),
    },
    {
      key: "T18",
      part: "Part VI",
      tableNo: "18",
      heading: "HSN Wise Summary of Inward Supplies",
      subtitle: "Optional HSN-wise breakdown of inward purchases (FY rules)",
      booksLabel: "Inward HSN",
      booksVal: null,
      portalLabel: "Optional",
      portalVal: null,
      status: "OPTIONAL",
      subRows: [
        { code: "18", desc: "HSN-wise inward supply summary (not mandatory if notified optional for FY)", books: null, portal: null },
      ],
    },
  ];

  const activeG9Tile = gstr9Tiles.find((t) => t.key === openTile) ?? gstr9Tiles[0];

  const exportFull9cCsv = () => {
    const out: Array<Array<string | number>> = [
      ["SHEET", "TABLE / REF", "PARTICULARS", "COL 1 (TAXABLE / VALUE)", "COL 2 (IGST / TOTAL ITC)", "COL 3 (CGST / ELIGIBLE)", "COL 4 (SGST / PORTAL)", "COL 5 (CESS / DIFF)"],
      ["HOME", "Part I", `GSTIN: ${gstin || ""} | Legal Name: ${entityName || ""} | Period: ${periodLabel} | Status: ${draft.liableToAudit}`, "", "", "", "", ""],
      ["PT II (5)", "5A", "Turnover as per Audited Financial Statements", t5A, "", "", "", ""],
      ...T5_ADJ_FIELDS.map((f) => ["PT II (5)", f.code, f.label, draft.t5Adj[f.code] || 0, "", "", "", ""]),
      ["PT II (5)", "5P", "Annual Turnover after Adjustments", t5P, "", "", "", ""],
      ["PT II (5)", "5Q", "Turnover declared in GSTR-9 / 3B", t5Q, "", "", "", ""],
      ["PT II (5)", "5R", "Un-Reconciled Turnover (5Q - 5P)", t5R, "", "", "", ""],
      ...draft.reasons.T6.map((x) => ["PT II (6)", x.code || "Reason", x.desc, "", "", "", "", ""]),
      ["PT II (7)", "7A", "Annual Turnover after Adjustments (from 5P)", t7A, "", "", "", ""],
      ["PT II (7)", "7B", "Value of Exempt, Nil, Non-GST supplies", draft.t7BExemptNil, "", "", "", ""],
      ["PT II (7)", "7C", "Zero rated supplies without payment of tax", draft.t7CZeroRatedWop, "", "", "", ""],
      ["PT II (7)", "7D", "Supplies on which tax paid by recipient (RCM)", draft.t7DRcmSupplies, "", "", "", ""],
      ["PT II (7)", "7E", "Taxable Turnover per Adjustments", t7E, "", "", "", ""],
      ["PT II (7)", "7F", "Taxable Turnover per GSTR-9 / 3B", t7F, "", "", "", ""],
      ["PT II (7)", "7G", "Un-Reconciled Taxable Turnover (7F - 7E)", t7G, "", "", "", ""],
      ...draft.reasons.T8.map((x) => ["PT II (8)", x.code || "Reason", x.desc, "", "", "", "", ""]),
      ...draft.t9Rates.map((r) => ["PT III (9)", r.rateLabel, "Rate-wise Tax Payable", r.txval, r.igst, r.cgst, r.sgst, r.cess]),
      ["PT III (9)", "9P", "Total Amount Payable (Total Tax)", t9Totals.txval, t9Totals.igst, t9Totals.cgst, t9Totals.sgst, t9Totals.cess],
      ["PT III (9)", "9Q", "Total Tax Paid in GSTR-9 / 3B", "", t9Q, "", "", ""],
      ["PT III (9)", "9R", "Un-Reconciled Payment of Tax (9Q - 9P)", "", t9R, "", "", ""],
      ...draft.reasons.T10.map((x) => ["PT III (10)", x.code || "Reason", x.desc, "", "", "", "", ""]),
      ...draft.t11Rows.map((r) => ["PT III (11)", r.rateLabel, "Additional Amount Payable (not paid)", r.txval, r.igst, r.cgst, r.sgst, r.cess]),
      ["PT IV (12)", "12A", "ITC Availed (Net) per Audited FS", t12A, "", "", "", ""],
      ["PT IV (12)", "12B", "ITC booked in earlier FY claimed in current FY", draft.t12BPrevFyClaimedCurr, "", "", "", ""],
      ["PT IV (12)", "12C", "ITC booked in current FY claimed in subsequent FY", draft.t12CCurrFyClaimedNext, "", "", "", ""],
      ["PT IV (12)", "12D", "ITC Availed per Audited FS (12A+12B-12C)", t12D, "", "", "", ""],
      ["PT IV (12)", "12E", "ITC Claimed in GSTR-9 / 3B", t12E, "", "", "", ""],
      ["PT IV (12)", "12F", "Un-Reconciled ITC (12E - 12D)", t12F, "", "", "", ""],
      ...draft.reasons.T13.map((x) => ["PT IV (13)", x.code || "Reason", x.desc, "", "", "", "", ""]),
      ...draft.t14Rows.map((r) => ["PT IV (14)", r.code, r.head, r.value, r.totalItc, r.eligibleItc, "", ""]),
      ["PT IV (14)", "14R-U", "Total Eligible (14S) vs GSTR-9 (14T) vs Diff (14U)", t14TotalVal, t14TotalItc, t14Eligible, t14T, t14U],
      ...draft.reasons.T15.map((x) => ["PT IV (15)", x.code || "Reason", x.desc, "", "", "", "", ""]),
      ["PT IV (16)", "16", "Tax Payable on Un-reconciled ITC Diff", draft.t16Tax.interest, draft.t16Tax.igst, draft.t16Tax.cgst, draft.t16Tax.sgst, draft.t16Tax.cess + draft.t16Tax.penalty],
      ["Part V", "Part V", `Additional Liability Recommended | DRC-03: ${draft.drc03Arn || "-"} | Signatory: ${draft.signatoryName}`, draft.partVAddl.interest + draft.partVAddl.lateFee, draft.partVAddl.igst, draft.partVAddl.cgst, draft.partVAddl.sgst, draft.partVAddl.cess + draft.partVAddl.penalty + draft.partVAddl.others],
    ];
    downloadCsv(`GSTR9C_Workbook_${(gstin || "CO")}_${periodLabel.replace(/[^a-zA-Z0-9_-]/g, "_")}.csv`, out);
  };

  const renderReasonsSheet = (sheetKey: "T6" | "T8" | "T10" | "T13" | "T15", tableNo: string, heading: string, varianceValue: number) => {
    const list = draft.reasons[sheetKey];
    const addReason = () =>
      updateDraft((prev) => ({
        ...prev,
        reasons: {
          ...prev.reasons,
          [sheetKey]: [...prev.reasons[sheetKey], { id: `r_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`, code: `${tableNo}.${prev.reasons[sheetKey].length + 1}`, desc: "" }],
        },
      }));
    const removeReason = (id: string) =>
      updateDraft((prev) => ({
        ...prev,
        reasons: {
          ...prev.reasons,
          [sheetKey]: prev.reasons[sheetKey].filter((x) => x.id !== id),
        },
      }));
    const editReason = (id: string, patch: Partial<ReasonEntry>) =>
      updateDraft((prev) => ({
        ...prev,
        reasons: {
          ...prev.reasons,
          [sheetKey]: prev.reasons[sheetKey].map((x) => (x.id === id ? { ...x, ...patch } : x)),
        },
      }));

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
            onClick={addReason}
            className="inline-flex items-center gap-1 rounded bg-emerald-700 hover:bg-emerald-800 px-2.5 py-1 text-[11px] font-bold text-white"
          >
            <Plus className="h-3 w-3" /> Add Reason Row
          </button>
        </div>
        <div className="overflow-x-auto border border-slate-300 rounded">
          <table className="w-full text-[11px] text-left">
            <thead className="bg-emerald-50 text-emerald-950 uppercase text-[9.5px] border-b border-slate-300">
              <tr>
                <th className="px-3 py-2 w-28">Ref / Code</th>
                <th className="px-3 py-2">Reason for Un-reconciled Difference (Exact Official Utility Text)</th>
                <th className="px-2 py-2 w-12 text-center">Del</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {list.length === 0 ? (
                <tr>
                  <td colSpan={3} className="px-3 py-6 text-center text-slate-400">
                    {Math.abs(varianceValue) <= 10
                      ? "✓ Variance is nil — no reason required (or click Add Reason Row to add audit notes)."
                      : "Click '+ Add Reason Row' to record exact reconciliation explanation before filing GSTR-9C."}
                  </td>
                </tr>
              ) : (
                list.map((row) => (
                  <tr key={row.id}>
                    <td className="px-2 py-1.5">
                      <input
                        value={row.code}
                        onChange={(e) => editReason(row.id, { code: e.target.value })}
                        className="w-full rounded border border-slate-300 px-2 py-1 font-mono text-[11px]"
                      />
                    </td>
                    <td className="px-2 py-1.5">
                      <input
                        value={row.desc}
                        onChange={(e) => editReason(row.id, { desc: e.target.value })}
                        placeholder="e.g., Timing difference on supplier bill / pending Import BOE / Forex restatement..."
                        className="w-full rounded border border-slate-300 px-2 py-1 text-[11px]"
                      />
                    </td>
                    <td className="px-2 py-1.5 text-center">
                      <button type="button" onClick={() => removeReason(row.id)} className="text-rose-600 hover:text-rose-800 p-1" title="Remove row">
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </td>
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
              <th className="px-3 py-2 w-40">Description / Rate</th>
              <th className="px-2 py-2 text-right">Taxable Value ₹</th>
              <th className="px-2 py-2 text-right">Central Tax (CGST) ₹</th>
              <th className="px-2 py-2 text-right">State / UT Tax (SGST) ₹</th>
              <th className="px-2 py-2 text-right">Integrated Tax (IGST) ₹</th>
              <th className="px-2 py-2 text-right">Cess (if any) ₹</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 font-mono">
            {rows.map((row, idx) => (
              <tr key={row.rateLabel} className="hover:bg-emerald-50/30">
                <td className="px-3 py-1 font-sans font-semibold text-slate-800 whitespace-nowrap">{row.rateLabel}</td>
                {(["txval", "cgst", "sgst", "igst", "cess"] as const).map((f) => (
                  <td key={f} className="px-1.5 py-1">
                    <input
                      type="number"
                      step="0.01"
                      value={row[f]}
                      onChange={(e) => onChange(idx, f, numVal(e.target.value))}
                      className="w-full min-w-[92px] rounded border border-slate-200 bg-white focus:border-emerald-600 px-1.5 py-0.5 text-right font-mono text-[11px]"
                    />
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
                <tr className="bg-sky-50 text-sky-900">
                  <td className="px-3 py-1.5 font-sans">{footerExtra.qLabel}</td>
                  <td colSpan={5} className="px-2 py-1.5 text-right">₹{fmtInr(footerExtra.qVal)}</td>
                </tr>
                <tr className={Math.abs(footerExtra.rVal) <= 10 ? "bg-emerald-50 text-emerald-900" : "bg-rose-50 text-rose-900"}>
                  <td className="px-3 py-1.5 font-sans">{footerExtra.rLabel}</td>
                  <td colSpan={5} className="px-2 py-1.5 text-right font-extrabold">₹{fmtInr(footerExtra.rVal)}</td>
                </tr>
              </>
            )}
          </tfoot>
        </table>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Top Switcher */}
      <div className="bg-white border border-indigo-200 rounded-xl p-3.5 shadow-sm flex flex-wrap items-center justify-between gap-2 text-xs">
        <div>
          <h3 className="text-sm font-bold text-slate-900">
            Annual Return &amp; Reconciliation — Official GSTN Layouts (GSTR-9 Portal + GSTR-9C Excel Workbook)
          </h3>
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
            <button
              key={id}
              type="button"
              onClick={() => setView(id)}
              className={`rounded-md px-3 py-1 text-[11px] font-bold transition ${view === id ? "bg-[#4c3cce] text-white shadow-sm" : "text-slate-700 hover:bg-white"}`}
            >
              {lbl}
            </button>
          ))}
        </div>
      </div>

      {/* ==================== 1. GSTR-9 EXACT OFFICIAL GSTN PORTAL VIEW ==================== */}
      {(view === "GSTR9" || view === "BOTH") && (
        <div className="bg-white border border-slate-300 rounded-xl shadow-sm overflow-hidden text-xs">
          {/* Official GSTN Blue Header Bar */}
          <div className="bg-[#0b3b75] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <span className="rounded bg-white/15 px-2 py-0.5 font-mono text-[10px] font-bold tracking-wide">FORM GSTR-9</span>
                <span className="font-bold text-sm">Annual Return — Official GST Portal Dashboard Copy</span>
              </div>
              <div className="text-[10.5px] text-sky-100 mt-0.5">
                GSTIN: <span className="font-mono font-bold">{gstin || "—"}</span> • Legal Name: <strong>{entityName || "—"}</strong> • FY / Scope: <strong>{periodLabel}</strong> • Status:{" "}
                <span className="font-semibold text-emerald-300">{has3b ? "Auto-Populated from 3B/2B & Books" : "Books Ready (Portal 3B/2B Pending)"}</span>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setG9Layout("TILES")}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[10.5px] font-bold ${g9Layout === "TILES" ? "bg-white text-[#0b3b75]" : "bg-white/15 text-white hover:bg-white/25"}`}
              >
                <LayoutGrid className="h-3 w-3" /> Portal Tiles
              </button>
              <button
                type="button"
                onClick={() => setG9Layout("LIST")}
                className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[10.5px] font-bold ${g9Layout === "LIST" ? "bg-white text-[#0b3b75]" : "bg-white/15 text-white hover:bg-white/25"}`}
              >
                <List className="h-3 w-3" /> Table List
              </button>
              <button
                type="button"
                onClick={() => downloadJson(`GSTR9_${gstin || "CO"}_${periodLabel.replace(/[^a-zA-Z0-9_-]/g, "_")}.json`, { gstin, periodLabel, gstr9: data.gstr9, gstr3bAgg, hsnOutwardCount: booksHsn.length })}
                className="inline-flex items-center gap-1 rounded border border-white/30 bg-white/10 hover:bg-white/20 px-2.5 py-1 text-[10.5px] font-bold text-white"
              >
                <Download className="h-3 w-3" /> Export JSON
              </button>
            </div>
          </div>

          {g9Layout === "TILES" ? (
            <div className="p-4 space-y-4 bg-slate-50/70">
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {gstr9Tiles.map((tile) => {
                  const selected = openTile === tile.key;
                  const diff = tile.booksVal !== null && tile.portalVal !== null ? r2(tile.booksVal - tile.portalVal) : null;
                  return (
                    <button
                      key={tile.key}
                      type="button"
                      onClick={() => setOpenTile(tile.key)}
                      className={`text-left rounded-lg border overflow-hidden shadow-sm transition bg-white hover:shadow-md ${selected ? "border-[#0b3b75] ring-2 ring-sky-300" : "border-slate-300"}`}
                    >
                      <div className={`px-3 py-2 flex items-center justify-between gap-2 ${selected ? "bg-[#0b3b75] text-white" : "bg-[#1e5aa0] text-white"}`}>
                        <div className="font-bold text-[11px] leading-snug">
                          {tile.tableNo}. {tile.heading}
                        </div>
                        <span className="shrink-0 rounded bg-white/20 px-1.5 py-0.5 text-[9px] font-bold">{tile.part}</span>
                      </div>
                      <div className="p-3 space-y-1.5">
                        <div className="text-[10px] text-slate-500">{tile.subtitle}</div>
                        <div className="grid grid-cols-2 gap-2 pt-1 border-t border-slate-100 font-mono text-[11px]">
                          <div>
                            <div className="text-[9px] font-sans uppercase text-slate-500">{tile.booksLabel}</div>
                            <div className="font-bold text-slate-900">{tile.booksVal !== null ? `₹${fmtInr(tile.booksVal)}` : "—"}</div>
                          </div>
                          <div className="text-right">
                            <div className="text-[9px] font-sans uppercase text-sky-700">{tile.portalLabel}</div>
                            <div className="font-bold text-sky-800">{tile.portalVal !== null ? `₹${fmtInr(tile.portalVal)}` : "—"}</div>
                          </div>
                        </div>
                        <div className="flex items-center justify-between pt-1">
                          <StatusPill status={tile.status} />
                          <span className={`font-mono text-[10px] font-bold ${diff === null ? "text-slate-400" : Math.abs(diff) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>
                            {diff !== null ? `Δ ₹${fmtInr(diff)}` : "Click to open →"}
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Active Portal Tile Sub-Rows Panel */}
              <div className="rounded-lg border-2 border-[#0b3b75] bg-white overflow-hidden">
                <div className="bg-[#0b3b75] text-white px-4 py-2 flex items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-xs">
                      Table {activeG9Tile.tableNo} ({activeG9Tile.part}) — {activeG9Tile.heading}
                    </div>
                    <div className="text-[10px] text-sky-100">Official GSTN sub-rows · Black = ERP Books · Blue = Portal (GSTR-3B / 2B)</div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() =>
                        downloadCsv(`GSTR9_Table_${activeG9Tile.tableNo}_${gstin || "CO"}.csv`, [
                          ["Sub-Row", "Particulars", "Books ₹", "Portal (3B/2B) ₹", "Diff ₹", "Note"],
                          ...activeG9Tile.subRows.map((sr) => [
                            sr.code,
                            sr.desc,
                            sr.books ?? "",
                            sr.portal ?? "",
                            sr.books !== null && sr.portal !== null ? r2(sr.books - sr.portal) : "",
                            sr.note || "",
                          ]),
                        ])
                      }
                      className="inline-flex items-center gap-1 rounded bg-white/15 hover:bg-white/25 px-2 py-0.5 text-[10px] font-bold text-white"
                    >
                      <Download className="h-3 w-3" /> CSV
                    </button>
                    <button type="button" onClick={() => setG9Layout("LIST")} className="text-sky-100 hover:text-white" title="View all tables">
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-slate-100 text-[9.5px] uppercase text-slate-600 border-b border-slate-300">
                      <tr>
                        <th className="px-3 py-2 w-28">Row</th>
                        <th className="px-3 py-2">Description (Official Form GSTR-9)</th>
                        <th className="px-3 py-2 text-right">ERP Books ₹</th>
                        <th className="px-3 py-2 text-right text-sky-800">Portal (3B / 2B) ₹</th>
                        <th className="px-3 py-2 text-right">Variance ₹</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {activeG9Tile.subRows.length === 0 ? (
                        <tr>
                          <td colSpan={5} className="px-3 py-6 text-center text-slate-400">No HSN lines found in this period yet.</td>
                        </tr>
                      ) : (
                        activeG9Tile.subRows.map((sr) => {
                          const d = sr.books !== null && sr.portal !== null ? r2(sr.books - sr.portal) : null;
                          return (
                            <tr key={sr.code} className="hover:bg-sky-50/40">
                              <td className="px-3 py-2 font-mono font-bold text-[#0b3b75] whitespace-nowrap">{sr.code}</td>
                              <td className="px-3 py-2">
                                <div className="font-semibold text-slate-900">{sr.desc}</div>
                                {sr.note && <div className="text-[10px] text-sky-700 italic">{sr.note}</div>}
                              </td>
                              <td className="px-3 py-2 text-right font-mono text-slate-900 whitespace-nowrap">{sr.books !== null ? `₹${fmtInr(sr.books)}` : "—"}</td>
                              <td className="px-3 py-2 text-right font-mono text-sky-800 whitespace-nowrap">{sr.portal !== null ? `₹${fmtInr(sr.portal)}` : "—"}</td>
                              <td className={`px-3 py-2 text-right font-mono font-bold whitespace-nowrap ${d === null ? "text-slate-400" : Math.abs(d) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>
                                {d !== null ? `₹${fmtInr(d)}` : "—"}
                              </td>
                            </tr>
                          );
                        })
                      )}
                    </tbody>
                  </table>
                </div>
                {activeG9Tile.key === "T17" && booksHsn.length > 0 && (
                  <div className="bg-slate-100 border-t border-slate-300 px-4 py-1.5 text-[10.5px] font-mono font-bold flex flex-wrap justify-between gap-2">
                    <span>Showing top {Math.min(50, booksHsn.length)} / {booksHsn.length} HSN rows</span>
                    <span>Total Outward HSN Taxable: ₹{fmtInr(hsnOutwardTotal)} • Total Tax: ₹{fmtInr(hsnOutwardTax)}</span>
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-[11px] text-left">
                <thead className="bg-slate-100 text-[9.5px] uppercase text-slate-600 border-b border-slate-300">
                  <tr>
                    <th className="px-2.5 py-2">Part</th>
                    <th className="px-2.5 py-2">Table</th>
                    <th className="px-3 py-2">Description</th>
                    <th className="px-3 py-2 text-right">ERP Books ₹</th>
                    <th className="px-3 py-2 text-right text-sky-800">Portal (3B / 2B) ₹</th>
                    <th className="px-3 py-2 text-right">Diff ₹</th>
                    <th className="px-3 py-2">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {gstr9Tiles.map((tile) => {
                    const diff = tile.booksVal !== null && tile.portalVal !== null ? r2(tile.booksVal - tile.portalVal) : null;
                    return (
                      <tr key={tile.key} onClick={() => { setOpenTile(tile.key); setG9Layout("TILES"); }} className="hover:bg-sky-50/60 cursor-pointer">
                        <td className="px-2.5 py-2 font-mono text-slate-600">{tile.part}</td>
                        <td className="px-2.5 py-2 font-mono font-bold text-[#0b3b75]">{tile.tableNo}</td>
                        <td className="px-3 py-2">
                          <div className="font-bold text-slate-900">{tile.heading}</div>
                          <div className="text-[10px] text-slate-500">{tile.subtitle}</div>
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold text-slate-900">{tile.booksVal !== null ? `₹${fmtInr(tile.booksVal)}` : "—"}</td>
                        <td className="px-3 py-2 text-right font-mono text-sky-800">{tile.portalVal !== null ? `₹${fmtInr(tile.portalVal)}` : "—"}</td>
                        <td className={`px-3 py-2 text-right font-mono font-bold ${diff === null ? "text-slate-400" : Math.abs(diff) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>
                          {diff !== null ? `₹${fmtInr(diff)}` : "—"}
                        </td>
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

      {/* ==================== 2. GSTR-9C OFFICIAL GSTN OFFLINE UTILITY EXCEL WORKBOOK TABS ==================== */}
      {(view === "GSTR9C" || view === "BOTH") && (
        <div className="bg-white border-2 border-emerald-700/80 rounded-xl shadow-sm overflow-hidden text-xs">
          {/* Excel Workbook Green Title Bar */}
          <div className="bg-[#1b5e3c] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="h-4 w-4 text-emerald-200" />
                <span className="font-bold text-sm">GSTR-9C — Official GSTN Offline Utility Excel Workbook (Tab-Wise)</span>
              </div>
              <div className="text-[10.5px] text-emerald-100 mt-0.5">
                Fill exact Excel cells like the official GSTN GSTR-9C tool • Changes auto-save locally in your browser &amp; auto-calculate 5R / 7G / 9R / 12F / 14U / Part V
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={resetWorkbook}
                className="inline-flex items-center gap-1 rounded border border-white/25 bg-white/10 hover:bg-white/20 px-2.5 py-1 text-[10.5px] font-bold text-white"
              >
                <RotateCcw className="h-3 w-3" /> Reset Auto-Books
              </button>
              <button
                type="button"
                onClick={exportFull9cCsv}
                className="inline-flex items-center gap-1 rounded bg-white text-[#1b5e3c] hover:bg-emerald-50 px-2.5 py-1 text-[10.5px] font-bold"
              >
                <Download className="h-3 w-3" /> Export Full 9C (CSV)
              </button>
            </div>
          </div>

          {/* Excel Sheet Content */}
          <div className="bg-white min-h-[300px]">
            {activeSheet === "HOME" && (
              <div className="p-4 space-y-4">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 border border-emerald-200 rounded-lg bg-emerald-50/40 p-3.5">
                  <div>
                    <div className="text-[10px] font-bold uppercase text-emerald-900">1. Financial Year / Period</div>
                    <div className="font-mono font-bold text-slate-900 mt-0.5">{periodLabel}</div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase text-emerald-900">2. GSTIN</div>
                    <div className="font-mono font-bold text-slate-900 mt-0.5">{gstin || "—"}</div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase text-emerald-900">3A. Legal Name / 3B. Trade Name</div>
                    <div className="font-bold text-slate-900 mt-0.5">{entityName || "—"}</div>
                  </div>
                  <div>
                    <div className="text-[10px] font-bold uppercase text-emerald-900">4. Certification Mode / Audit Act</div>
                    <div className="flex flex-wrap gap-2 mt-0.5">
                      <select
                        value={draft.liableToAudit}
                        onChange={(e) => updateDraft((p) => ({ ...p, liableToAudit: e.target.value as Gstr9cWorkbookDraft["liableToAudit"] }))}
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold"
                      >
                        <option value="SELF_CERTIFIED">Self-Certified (&gt; ₹5 Cr Mandatory)</option>
                        <option value="OPTIONAL_BELOW_5CR">Optional (≤ ₹5 Cr Turnover)</option>
                      </select>
                      <input
                        value={draft.actOrStatute}
                        onChange={(e) => updateDraft((p) => ({ ...p, actOrStatute: e.target.value }))}
                        placeholder="Act / Statute"
                        className="flex-1 min-w-[160px] rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
                      />
                    </div>
                  </div>
                </div>

                {/* Live Workbook Sheet Summary Matrix */}
                <div className="overflow-x-auto border border-slate-300 rounded">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-emerald-50 text-emerald-950 uppercase text-[9.5px] border-b border-slate-300">
                      <tr>
                        <th className="px-3 py-2">Excel Sheet Tab</th>
                        <th className="px-3 py-2">Reconciliation Table</th>
                        <th className="px-3 py-2 text-right">Audited FS / Books ₹</th>
                        <th className="px-3 py-2 text-right text-sky-800">GSTR-9 / 3B Portal ₹</th>
                        <th className="px-3 py-2 text-right">Un-Reconciled Diff ₹</th>
                        <th className="px-3 py-2 text-center">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {([
                        { key: "T5" as const, lbl: "PT II (5)", title: "Table 5 — Reconciliation of Gross Turnover (5R = 5Q − 5P)", fs: t5P, p9: t5Q, diff: t5R },
                        { key: "T7" as const, lbl: "PT II (7)", title: "Table 7 — Reconciliation of Taxable Turnover (7G = 7F − 7E)", fs: t7E, p9: t7F, diff: t7G },
                        { key: "T9" as const, lbl: "PT III (9)", title: "Table 9 — Rate-Wise Tax Payable vs Paid (9R = 9Q − 9P)", fs: t9P, p9: t9Q, diff: t9R },
                        { key: "T12" as const, lbl: "PT IV (12)", title: "Table 12 — Reconciliation of Net ITC (12F = 12E − 12D)", fs: t12D, p9: t12E, diff: t12F },
                        { key: "T14" as const, lbl: "PT IV (14)", title: "Table 14 — Expense Head-Wise ITC vs GSTR-9 (14U = 14T − 14S)", fs: t14Eligible, p9: t14T, diff: t14U },
                        { key: "PART_V" as const, lbl: "Part V", title: "Additional Liability Recommended (DRC-03)", fs: partVTotal, p9: 0, diff: partVTotal },
                      ]).map((s) => (
                        <tr key={s.key} onClick={() => setActiveSheet(s.key)} className="hover:bg-emerald-50/50 cursor-pointer">
                          <td className="px-3 py-2 font-mono font-bold text-[#1b5e3c] underline decoration-emerald-300 underline-offset-2">{s.lbl}</td>
                          <td className="px-3 py-2 font-semibold text-slate-900">{s.title}</td>
                          <td className="px-3 py-2 text-right font-mono">₹{fmtInr(s.fs)}</td>
                          <td className="px-3 py-2 text-right font-mono text-sky-800">₹{fmtInr(s.p9)}</td>
                          <td className={`px-3 py-2 text-right font-mono font-bold ${Math.abs(s.diff) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>₹{fmtInr(s.diff)}</td>
                          <td className="px-3 py-2 text-center"><StatusPill status={Math.abs(s.diff) <= 10 ? "OK" : "DIFF"} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {activeSheet === "T5" && (
              <div className="p-4 space-y-2">
                <h4 className="font-bold text-slate-900 text-xs">Table 5 — Reconciliation of Gross Turnover (Audited FS vs GSTR-9)</h4>
                <div className="overflow-x-auto border border-slate-300 rounded">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-emerald-50 text-emerald-950 uppercase text-[9.5px] border-b border-slate-300">
                      <tr><th className="px-3 py-2 w-20">Row</th><th className="px-3 py-2">Particulars</th><th className="px-3 py-2 text-right w-48">Amount ₹</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      <tr className="bg-slate-50 font-semibold">
                        <td className="px-3 py-2 font-mono text-[#1b5e3c]">5A</td>
                        <td className="px-3 py-2">Turnover (including exports) as per Audited Financial Statements (Auto from ERP Books)</td>
                        <td className="px-3 py-2 text-right font-mono">₹{fmtInr(t5A)}</td>
                      </tr>
                      {T5_ADJ_FIELDS.map((f) => (
                        <tr key={f.code} className="hover:bg-emerald-50/30">
                          <td className="px-3 py-1 font-mono font-semibold text-slate-700">{f.code}</td>
                          <td className="px-3 py-1 text-slate-800">{f.label}</td>
                          <td className="px-2 py-1">
                            <input
                              type="number"
                              step="0.01"
                              value={draft.t5Adj[f.code] || 0}
                              onChange={(e) => updateDraft((p) => ({ ...p, t5Adj: { ...p.t5Adj, [f.code]: numVal(e.target.value) } }))}
                              className="w-full rounded border border-slate-300 px-2 py-0.5 text-right font-mono text-[11px]"
                            />
                          </td>
                        </tr>
                      ))}
                      <tr className="bg-emerald-50/70 font-bold">
                        <td className="px-3 py-2 font-mono text-[#1b5e3c]">5P</td>
                        <td className="px-3 py-2">Annual Turnover after adjustments as above (5A + 5B..5O)</td>
                        <td className="px-3 py-2 text-right font-mono">₹{fmtInr(t5P)}</td>
                      </tr>
                      <tr className="bg-sky-50 font-bold text-sky-900">
                        <td className="px-3 py-2 font-mono">5Q</td>
                        <td className="px-3 py-2">Turnover as declared in Annual Return (GSTR-9 / GSTR-3B 3.1)</td>
                        <td className="px-3 py-2 text-right font-mono">₹{fmtInr(t5Q)}</td>
                      </tr>
                      <tr className={Math.abs(t5R) <= 10 ? "bg-emerald-100 font-extrabold text-emerald-950" : "bg-rose-100 font-extrabold text-rose-950"}>
                        <td className="px-3 py-2 font-mono">5R</td>
                        <td className="px-3 py-2">Un-Reconciled Turnover (5Q − 5P) — explain in PT II (6) tab if ≠ 0</td>
                        <td className="px-3 py-2 text-right font-mono">₹{fmtInr(t5R)}</td>
                      </tr>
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
                    <thead className="bg-emerald-50 text-emerald-950 uppercase text-[9.5px] border-b border-slate-300">
                      <tr><th className="px-3 py-2 w-20">Row</th><th className="px-3 py-2">Particulars</th><th className="px-3 py-2 text-right w-48">Amount ₹</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      <tr className="bg-slate-50 font-semibold"><td className="px-3 py-2 font-mono">7A</td><td className="px-3 py-2">Annual Turnover after adjustments (from Table 5P)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t7A)}</td></tr>
                      <tr><td className="px-3 py-1.5 font-mono">7B</td><td className="px-3 py-1.5">Value of Exempted, Nil rated, Non-GST supplies, No-Supply turnover (-)</td><td className="px-2 py-1"><input type="number" step="0.01" value={draft.t7BExemptNil} onChange={(e) => updateDraft((p) => ({ ...p, t7BExemptNil: numVal(e.target.value) }))} className="w-full rounded border border-slate-300 px-2 py-0.5 text-right font-mono" /></td></tr>
                      <tr><td className="px-3 py-1.5 font-mono">7C</td><td className="px-3 py-1.5">Zero rated supplies without payment of tax (-)</td><td className="px-2 py-1"><input type="number" step="0.01" value={draft.t7CZeroRatedWop} onChange={(e) => updateDraft((p) => ({ ...p, t7CZeroRatedWop: numVal(e.target.value) }))} className="w-full rounded border border-slate-300 px-2 py-0.5 text-right font-mono" /></td></tr>
                      <tr><td className="px-3 py-1.5 font-mono">7D</td><td className="px-3 py-1.5">Supplies on which tax is to be paid by recipient on reverse charge (-)</td><td className="px-2 py-1"><input type="number" step="0.01" value={draft.t7DRcmSupplies} onChange={(e) => updateDraft((p) => ({ ...p, t7DRcmSupplies: numVal(e.target.value) }))} className="w-full rounded border border-slate-300 px-2 py-0.5 text-right font-mono" /></td></tr>
                      <tr className="bg-emerald-50/70 font-bold"><td className="px-3 py-2 font-mono">7E</td><td className="px-3 py-2">Taxable Turnover as per adjustments above (7A − 7B − 7C − 7D)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t7E)}</td></tr>
                      <tr className="bg-sky-50 font-bold text-sky-900"><td className="px-3 py-2 font-mono">7F</td><td className="px-3 py-2">Taxable Turnover as per liability declared in Annual Return (GSTR-9 / 3B)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t7F)}</td></tr>
                      <tr className={Math.abs(t7G) <= 10 ? "bg-emerald-100 font-extrabold text-emerald-950" : "bg-rose-100 font-extrabold text-rose-950"}><td className="px-3 py-2 font-mono">7G</td><td className="px-3 py-2">Un-Reconciled Taxable Turnover (7F − 7E)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t7G)}</td></tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {activeSheet === "T8" && renderReasonsSheet("T8", "8", "Table 8 — Reasons for Un-Reconciled Difference in Taxable Turnover", t7G)}

            {activeSheet === "T9" && (
              <div className="p-4 space-y-2">
                <h4 className="font-bold text-slate-900 text-xs">Table 9 — Reconciliation of Rate-Wise Liability and Amount Payable Thereon</h4>
                {renderRateMatrix(
                  draft.t9Rates,
                  (idx, field, val) =>
                    updateDraft((p) => ({ ...p, t9Rates: p.t9Rates.map((r, i) => (i === idx ? { ...r, [field]: val } : r)) })),
                  "9P — Total Amount to be Paid as per Tables Above",
                  {
                    qLabel: "9Q — Total Amount Paid as Declared in Annual Return (GSTR-9 / GSTR-3B 3.1 + RCM)",
                    qVal: t9Q,
                    rLabel: "9R — Un-Reconciled Payment of Amount (9Q − 9P)",
                    rVal: t9R,
                  }
                )}
              </div>
            )}

            {activeSheet === "T10" && renderReasonsSheet("T10", "10", "Table 10 — Reasons for Un-Reconciled Payment of Amount", t9R)}

            {activeSheet === "T11" && (
              <div className="p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <h4 className="font-bold text-slate-900 text-xs">Table 11 — Additional Amount Payable but Not Paid (due to reasons in Tables 6, 8 &amp; 10)</h4>
                  <span className="font-mono font-bold text-[#1b5e3c]">Total: ₹{fmtInr(t11Total)}</span>
                </div>
                {renderRateMatrix(
                  draft.t11Rows,
                  (idx, field, val) =>
                    updateDraft((p) => ({ ...p, t11Rows: p.t11Rows.map((r, i) => (i === idx ? { ...r, [field]: val } : r)) })),
                  "Total Additional Liability (Table 11)"
                )}
              </div>
            )}

            {activeSheet === "T12" && (
              <div className="p-4 space-y-2">
                <h4 className="font-bold text-slate-900 text-xs">Table 12 — Reconciliation of Net Input Tax Credit (ITC)</h4>
                <div className="overflow-x-auto border border-slate-300 rounded">
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-emerald-50 text-emerald-950 uppercase text-[9.5px] border-b border-slate-300">
                      <tr><th className="px-3 py-2 w-20">Row</th><th className="px-3 py-2">Particulars</th><th className="px-3 py-2 text-right w-48">Amount ₹</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      <tr className="bg-slate-50 font-semibold"><td className="px-3 py-2 font-mono">12A</td><td className="px-3 py-2">ITC availed (after reversals) as per Audited Financial Statements (Auto Books)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t12A)}</td></tr>
                      <tr><td className="px-3 py-1.5 font-mono">12B</td><td className="px-3 py-1.5">ITC booked in earlier Financial Years claimed in current Financial Year (+)</td><td className="px-2 py-1"><input type="number" step="0.01" value={draft.t12BPrevFyClaimedCurr} onChange={(e) => updateDraft((p) => ({ ...p, t12BPrevFyClaimedCurr: numVal(e.target.value) }))} className="w-full rounded border border-slate-300 px-2 py-0.5 text-right font-mono" /></td></tr>
                      <tr><td className="px-3 py-1.5 font-mono">12C</td><td className="px-3 py-1.5">ITC booked in current Financial Year to be claimed in subsequent FYs (-)</td><td className="px-2 py-1"><input type="number" step="0.01" value={draft.t12CCurrFyClaimedNext} onChange={(e) => updateDraft((p) => ({ ...p, t12CCurrFyClaimedNext: numVal(e.target.value) }))} className="w-full rounded border border-slate-300 px-2 py-0.5 text-right font-mono" /></td></tr>
                      <tr className="bg-emerald-50/70 font-bold"><td className="px-3 py-2 font-mono">12D</td><td className="px-3 py-2">ITC availed as per Audited Financial Statements / Books (12A + 12B − 12C)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t12D)}</td></tr>
                      <tr className="bg-sky-50 font-bold text-sky-900"><td className="px-3 py-2 font-mono">12E</td><td className="px-3 py-2">ITC claimed in Annual Return (GSTR-9 Table 7J / GSTR-3B 4C)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t12E)}</td></tr>
                      <tr className={Math.abs(t12F) <= 10 ? "bg-emerald-100 font-extrabold text-emerald-950" : "bg-rose-100 font-extrabold text-rose-950"}><td className="px-3 py-2 font-mono">12F</td><td className="px-3 py-2">Un-Reconciled ITC (12E − 12D) — explain in PT IV (13)</td><td className="px-3 py-2 text-right font-mono">₹{fmtInr(t12F)}</td></tr>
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
                    <thead className="bg-emerald-50 text-emerald-950 uppercase text-[9.5px] border-b border-slate-300">
                      <tr>
                        <th className="px-2.5 py-2 w-16">Row</th>
                        <th className="px-3 py-2">Expense Head (Exact GSTN Form GSTR-9C)</th>
                        <th className="px-2 py-2 text-right w-36">Value ₹</th>
                        <th className="px-2 py-2 text-right w-36">Amount of Total ITC ₹</th>
                        <th className="px-2 py-2 text-right w-36">Eligible ITC Availed ₹</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200">
                      {draft.t14Rows.map((row, idx) => (
                        <tr key={row.code} className="hover:bg-emerald-50/30">
                          <td className="px-2.5 py-1 font-mono font-semibold text-slate-700">{row.code}</td>
                          <td className="px-3 py-1 text-slate-800">{row.head}</td>
                          {(["value", "totalItc", "eligibleItc"] as const).map((f) => (
                            <td key={f} className="px-1.5 py-1">
                              <input
                                type="number"
                                step="0.01"
                                value={row[f]}
                                onChange={(e) =>
                                  updateDraft((p) => ({
                                    ...p,
                                    t14Rows: p.t14Rows.map((x, i) => (i === idx ? { ...x, [f]: numVal(e.target.value) } : x)),
                                  }))
                                }
                                className="w-full rounded border border-slate-200 px-1.5 py-0.5 text-right font-mono text-[11px]"
                              />
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                    <tfoot className="bg-slate-100 border-t-2 border-slate-400 font-mono font-bold text-[11px]">
                      <tr>
                        <td className="px-2.5 py-2">14R–S</td>
                        <td className="px-3 py-2 font-sans">Total Amount of Eligible ITC Availed (14S)</td>
                        <td className="px-2 py-2 text-right">₹{fmtInr(t14TotalVal)}</td>
                        <td className="px-2 py-2 text-right">₹{fmtInr(t14TotalItc)}</td>
                        <td className="px-2 py-2 text-right">₹{fmtInr(t14Eligible)}</td>
                      </tr>
                      <tr className="bg-sky-50 text-sky-900">
                        <td className="px-2.5 py-1.5">14T</td>
                        <td colSpan={3} className="px-3 py-1.5 font-sans">ITC Claimed in Annual Return (GSTR-9 / 3B 4C)</td>
                        <td className="px-2 py-1.5 text-right">₹{fmtInr(t14T)}</td>
                      </tr>
                      <tr className={Math.abs(t14U) <= 10 ? "bg-emerald-100 text-emerald-950" : "bg-rose-100 text-rose-950"}>
                        <td className="px-2.5 py-1.5">14U</td>
                        <td colSpan={3} className="px-3 py-1.5 font-sans font-extrabold">Un-Reconciled ITC (14T − 14S) — explain in PT IV (15)</td>
                        <td className="px-2 py-1.5 text-right font-extrabold">₹{fmtInr(t14U)}</td>
                      </tr>
                    </tfoot>
                  </table>
                </div>
              </div>
            )}

            {activeSheet === "T15" && renderReasonsSheet("T15", "15", "Table 15 — Reasons for Un-Reconciled Difference in Expense-Wise ITC (Table 14)", t14U)}

            {activeSheet === "T16" && (
              <div className="p-4 space-y-2">
                <h4 className="font-bold text-slate-900 text-xs">Table 16 — Tax Payable on Un-Reconciled Difference in ITC (Reasons in Tables 13 &amp; 15)</h4>
                <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                  {([
                    ["cgst", "CGST ₹"],
                    ["sgst", "SGST / UTGST ₹"],
                    ["igst", "IGST ₹"],
                    ["cess", "Cess ₹"],
                    ["interest", "Interest ₹"],
                    ["penalty", "Penalty ₹"],
                  ] as const).map(([f, lbl]) => (
                    <label key={f} className="rounded border border-slate-300 bg-slate-50 p-2.5 space-y-1">
                      <span className="text-[10px] font-bold text-slate-600 uppercase">{lbl}</span>
                      <input
                        type="number"
                        step="0.01"
                        value={draft.t16Tax[f]}
                        onChange={(e) => updateDraft((p) => ({ ...p, t16Tax: { ...p.t16Tax, [f]: numVal(e.target.value) } }))}
                        className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs"
                      />
                    </label>
                  ))}
                </div>
                <div className="rounded border border-emerald-200 bg-emerald-50 px-3 py-2 font-mono font-bold text-emerald-950 text-right">
                  Total Table 16 Payable: ₹{fmtInr(t16Total)}
                </div>
              </div>
            )}

            {activeSheet === "PART_V" && (
              <div className="p-4 space-y-4">
                <div>
                  <h4 className="font-bold text-slate-900 text-xs">Part V — Auditor&apos;s / Taxpayer&apos;s Recommendation on Additional Liability Due to Non-Reconciliation</h4>
                  <p className="text-[10.5px] text-slate-500">Additional amount recommended to be paid via Electronic Cash Ledger (Form GST DRC-03)</p>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  {([
                    ["cgst", "CGST ₹"],
                    ["sgst", "SGST / UTGST ₹"],
                    ["igst", "IGST ₹"],
                    ["cess", "Cess ₹"],
                    ["interest", "Interest ₹"],
                    ["lateFee", "Late Fee ₹"],
                    ["penalty", "Penalty ₹"],
                    ["others", "Any Other Amount ₹"],
                  ] as const).map(([f, lbl]) => (
                    <label key={f} className="rounded border border-slate-300 bg-slate-50 p-2.5 space-y-1">
                      <span className="text-[10px] font-bold text-slate-600 uppercase">{lbl}</span>
                      <input
                        type="number"
                        step="0.01"
                        value={draft.partVAddl[f]}
                        onChange={(e) => updateDraft((p) => ({ ...p, partVAddl: { ...p.partVAddl, [f]: numVal(e.target.value) } }))}
                        className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs"
                      />
                    </label>
                  ))}
                </div>
                <div className="rounded border-2 border-emerald-700 bg-emerald-50 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-emerald-950">Total Additional Liability Recommended (Part V)</span>
                  <span className="font-mono text-sm font-extrabold text-[#1b5e3c]">₹{fmtInr(partVTotal)}</span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 border-t border-slate-200 pt-3">
                  <label className="space-y-1">
                    <span className="text-[10px] font-bold text-slate-600 uppercase">DRC-03 ARN / Reference</span>
                    <input value={draft.drc03Arn} onChange={(e) => updateDraft((p) => ({ ...p, drc03Arn: e.target.value }))} placeholder="AD07..." className="w-full rounded border border-slate-300 px-2 py-1 font-mono" />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] font-bold text-slate-600 uppercase">Authorized Signatory / Auditor</span>
                    <input value={draft.signatoryName} onChange={(e) => updateDraft((p) => ({ ...p, signatoryName: e.target.value }))} placeholder="Name" className="w-full rounded border border-slate-300 px-2 py-1" />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] font-bold text-slate-600 uppercase">Place</span>
                    <input value={draft.place} onChange={(e) => updateDraft((p) => ({ ...p, place: e.target.value }))} className="w-full rounded border border-slate-300 px-2 py-1" />
                  </label>
                  <label className="space-y-1">
                    <span className="text-[10px] font-bold text-slate-600 uppercase">Verification Date</span>
                    <input type="date" value={draft.signDate} onChange={(e) => updateDraft((p) => ({ ...p, signDate: e.target.value }))} className="w-full rounded border border-slate-300 px-2 py-1 font-mono" />
                  </label>
                </div>
              </div>
            )}
          </div>

          {/* Authentic Bottom Excel Worksheet Tab Strip */}
          <div className="bg-slate-200 border-t-2 border-emerald-700 px-2 py-1.5 flex items-center gap-1 overflow-x-auto">
            {GSTR9C_SHEET_TABS.map((tab) => {
              const active = activeSheet === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveSheet(tab.key)}
                  className={`shrink-0 rounded-b-md border px-2.5 py-1 text-[10.5px] font-bold transition ${
                    active
                      ? "bg-white text-[#1b5e3c] border-emerald-700 border-t-2 shadow-sm -mt-1.5 pt-2"
                      : "bg-slate-100 text-slate-700 border-slate-300 hover:bg-white"
                  }`}
                >
                  {tab.tabLabel}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
