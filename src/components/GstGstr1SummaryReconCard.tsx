"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  Loader2,
  RefreshCw,
  Search,
  Sparkles,
  Wrench,
} from "lucide-react";
import {
  reconcileDocSummaries,
  reconcileHsnSummaries,
  reconcileNilSummaries,
  type BooksDocInput,
  type BooksHsnInput,
  type DocReconStatus,
  type HsnReconStatus,
  type NilSummaryInput,
  type PortalDocInput,
  type PortalHsnInput,
} from "@/lib/gst-summary-recon";
import { csvSafeCell } from "@/lib/csv-safe";

export interface Gstr1ExtraTablesPayload {
  returnType: "GSTR1" | "GSTR1A";
  portal: {
    periodsFound: string[];
    rawTableKeysFound: string[];
    hsnRows: PortalHsnInput[];
    docIssueRows: PortalDocInput[];
    nilRows: NilSummaryInput[];
  };
  booksHsn: BooksHsnInput[];
  booksDocSummary: BooksDocInput[];
  booksNilSummary?: NilSummaryInput[];
}

interface HsnDrillLine {
  voucherId: string;
  voucherNumber: string;
  voucherType: string;
  postingDate: string;
  partyName: string;
  partyGstin: string;
  itemName: string;
  hsn: string;
  uqc: string;
  gstRate: number;
  qty: number;
  txval: number;
  iamt: number;
  camt: number;
  samt: number;
}

interface GstGstr1SummaryReconCardProps {
  returnType: "GSTR1" | "GSTR1A";
  data: Gstr1ExtraTablesPayload;
  tenantId?: string;
  entityId?: string;
  fromDate?: string;
  toDate?: string;
  allPeriods?: boolean;
  initialTab?: "HSN" | "DOCS" | "NIL" | "TABLES";
  onOpenAlterVoucher?: (voucherId: string) => void;
  onSyncPortalTables?: () => void;
  syncBusy?: boolean;
}

function fmtInr(n: number) {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const HSN_STATUS_META: Record<HsnReconStatus, { label: string; cls: string }> = {
  RECONCILED: { label: "✓ Reconciled", cls: "bg-emerald-100 text-emerald-900 border-emerald-300" },
  VALUE_MISMATCH: { label: "Value / Tax Diff", cls: "bg-rose-100 text-rose-900 border-rose-300" },
  RATE_MISMATCH: { label: "Rate Diff", cls: "bg-rose-100 text-rose-900 border-rose-300" },
  UQC_MISMATCH: { label: "UQC Diff", cls: "bg-amber-100 text-amber-950 border-amber-300" },
  QTY_MISMATCH: { label: "Qty Diff", cls: "bg-amber-100 text-amber-950 border-amber-300" },
  BOOKS_ONLY: { label: "Books Only", cls: "bg-indigo-100 text-indigo-900 border-indigo-300" },
  PORTAL_ONLY: { label: "Portal Only", cls: "bg-sky-100 text-sky-900 border-sky-300" },
  PORTAL_PENDING: { label: "Portal Pending", cls: "bg-slate-100 text-slate-700 border-slate-300" },
};

const DOC_STATUS_META: Record<DocReconStatus, { label: string; cls: string }> = {
  RECONCILED: { label: "✓ Reconciled", cls: "bg-emerald-100 text-emerald-900 border-emerald-300" },
  NET_MISMATCH: { label: "Net Diff", cls: "bg-rose-100 text-rose-900 border-rose-300" },
  CANCEL_MISMATCH: { label: "Cancel Diff", cls: "bg-amber-100 text-amber-950 border-amber-300" },
  SEQUENCE_GAP: { label: "Serial Gap", cls: "bg-amber-100 text-amber-950 border-amber-300" },
  BOOKS_ONLY: { label: "Books Only", cls: "bg-indigo-100 text-indigo-900 border-indigo-300" },
  PORTAL_ONLY: { label: "Portal Only", cls: "bg-sky-100 text-sky-900 border-sky-300" },
  PORTAL_PENDING: { label: "Portal Pending", cls: "bg-slate-100 text-slate-700 border-slate-300" },
};

const ALL_GSTR1_TABLES = ["b2b", "b2ba", "b2cl", "b2cs", "cdnr", "cdnur", "exp", "nil", "hsn", "doc_issue", "at", "txp"] as const;

export function GstGstr1SummaryReconCard({
  returnType,
  data,
  tenantId,
  entityId,
  fromDate,
  toDate,
  allPeriods,
  initialTab = "HSN",
  onOpenAlterVoucher,
  onSyncPortalTables,
  syncBusy,
}: GstGstr1SummaryReconCardProps) {
  const [tab, setTab] = useState<"HSN" | "DOCS" | "NIL" | "TABLES">(initialTab);
  useEffect(() => {
    setTab(initialTab);
  }, [initialTab]);
  const [hsnFilter, setHsnFilter] = useState<"ALL" | "RECONCILED" | "MISMATCH" | "BOOKS_ONLY" | "PORTAL_ONLY">("ALL");
  const [search, setSearch] = useState("");
  const [expandedDocKey, setExpandedDocKey] = useState<string | null>(null);
  const [expandedHsnKey, setExpandedHsnKey] = useState<string | null>(null);
  const [hsnDrillLoading, setHsnDrillLoading] = useState(false);
  const [hsnDrillLines, setHsnDrillLines] = useState<HsnDrillLine[]>([]);
  const [hsnDrillErr, setHsnDrillErr] = useState<string | null>(null);

  async function toggleHsnDrilldown(rowKey: string, hsn: string, rate: number) {
    if (expandedHsnKey === rowKey) {
      setExpandedHsnKey(null);
      return;
    }
    setExpandedHsnKey(rowKey);
    setHsnDrillLines([]);
    setHsnDrillErr(null);
    if (!tenantId) {
      setHsnDrillErr("Missing tenant context for HSN drill-down.");
      return;
    }
    setHsnDrillLoading(true);
    try {
      const qs = new URLSearchParams({
        mode: "hsn_drilldown",
        tenantId,
        hsn,
        rate: String(rate),
      });
      if (entityId) qs.set("entityId", entityId);
      if (allPeriods) {
        qs.set("allPeriods", "1");
      } else {
        if (fromDate) qs.set("from", fromDate);
        if (toDate) qs.set("to", toDate);
      }
      const res = await fetch(`/api/gst/reconciliation?${qs.toString()}`);
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `Failed to load HSN drill-down (HTTP ${res.status})`);
      setHsnDrillLines(Array.isArray(j.lines) ? j.lines : []);
    } catch (err) {
      setHsnDrillErr(err instanceof Error ? err.message : "HSN drill-down load error");
    } finally {
      setHsnDrillLoading(false);
    }
  }

  function exportHsnDrillCsv(hsn: string, lines: HsnDrillLine[]) {
    const hdr = ["Date", "Voucher No", "Type", "Party", "GSTIN", "Item", "HSN", "UQC", "Rate %", "Qty", "Taxable", "IGST", "CGST", "SGST"];
    const csvRows = [
      hdr.map(csvSafeCell).join(","),
      ...lines.map((l) =>
        [l.postingDate, l.voucherNumber, l.voucherType, l.partyName, l.partyGstin, l.itemName, l.hsn, l.uqc, l.gstRate, l.qty, l.txval, l.iamt, l.camt, l.samt]
          .map(csvSafeCell)
          .join(",")
      ),
    ];
    const blob = new Blob([csvRows.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `HSN_${hsn}_Drilldown_Lines.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const hsnSynced = data.portal.hsnRows.length > 0 || data.portal.rawTableKeysFound.includes("hsn");
  const docsSynced = data.portal.docIssueRows.length > 0 || data.portal.rawTableKeysFound.includes("doc_issue");
  const nilSynced = data.portal.nilRows.length > 0 || data.portal.rawTableKeysFound.includes("nil");

  const hsnRecon = useMemo(
    () => reconcileHsnSummaries(data.booksHsn, data.portal.hsnRows, hsnSynced),
    [data.booksHsn, data.portal.hsnRows, hsnSynced]
  );

  const docRecon = useMemo(
    () => reconcileDocSummaries(data.booksDocSummary, data.portal.docIssueRows, docsSynced),
    [data.booksDocSummary, data.portal.docIssueRows, docsSynced]
  );

  const nilRecon = useMemo(
    () => reconcileNilSummaries(data.booksNilSummary ?? [], data.portal.nilRows, nilSynced),
    [data.booksNilSummary, data.portal.nilRows, nilSynced]
  );

  const filteredHsnRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return hsnRecon.rows.filter((r) => {
      if (hsnFilter === "RECONCILED" && r.status !== "RECONCILED") return false;
      if (hsnFilter === "MISMATCH" && !["VALUE_MISMATCH", "QTY_MISMATCH", "UQC_MISMATCH", "RATE_MISMATCH"].includes(r.status)) return false;
      if (hsnFilter === "BOOKS_ONLY" && r.status !== "BOOKS_ONLY" && r.status !== "PORTAL_PENDING") return false;
      if (hsnFilter === "PORTAL_ONLY" && r.status !== "PORTAL_ONLY") return false;
      if (q && !`${r.hsn} ${r.desc} ${r.uqc} ${r.portalUqc}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [hsnRecon.rows, hsnFilter, search]);

  const docGapsTotal = docRecon.reduce((s, d) => s + d.missingGapsCount, 0);
  const portalMissingExtras = !hsnSynced || !docsSynced;

  function exportHsnCsv() {
    const headers = [
      "HSN",
      "Description",
      "Books UQC",
      "Portal UQC",
      "Books Rate %",
      "Portal Rate %",
      "Books Qty",
      "Portal Qty",
      "Qty Diff",
      "Books Taxable",
      "Portal Taxable",
      "Taxable Diff",
      "Books Tax",
      "Portal Tax",
      "Tax Diff",
      "Status",
      "Reason",
    ];
    const lines = [
      headers.map(csvSafeCell).join(","),
      ...filteredHsnRows.map((r) =>
        [
          r.hsn,
          r.desc,
          r.uqc,
          r.portalUqc,
          r.rate,
          r.portalRate ?? "",
          r.booksQty,
          r.portalQty,
          r.qtyDiff,
          r.booksTxval,
          r.portalTxval,
          r.txvalDiff,
          r.booksTax,
          r.portalTax,
          r.taxDiff,
          r.status,
          r.reason,
        ]
          .map(csvSafeCell)
          .join(",")
      ),
    ];
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${returnType}_HSN_Reconciliation.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="bg-white border border-indigo-200 rounded-xl shadow-sm overflow-hidden text-xs">
      {/* Unified Header */}
      <div className="bg-[#1c1f2e] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-bold text-sm flex items-center gap-2">
            <span>{returnType === "GSTR1A" ? "GSTR-1A" : "GSTR-1"} Summary Reconciliation — HSN (12), Docs (13) &amp; Nil (8)</span>
            {hsnSynced && hsnRecon.kpis.mismatched === 0 && hsnRecon.kpis.booksOnly === 0 && hsnRecon.kpis.portalOnly === 0 && (
              <span className="rounded-full bg-emerald-500/25 border border-emerald-400/50 px-2 py-0 text-[10px] font-bold text-emerald-200">
                ✓ All Matched
              </span>
            )}
          </div>
          <div className="text-[10.5px] text-indigo-200">
            ERP Books reconciled row-by-row against GSTN Portal (3-pass HSN match + UQC normalization + Table 13 serial gap audit)
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <button
            type="button"
            onClick={() => setTab("HSN")}
            className={`rounded-lg px-2.5 py-1 text-[11px] font-bold ${tab === "HSN" ? "bg-amber-400 text-slate-950" : "bg-white/10 text-white hover:bg-white/20"}`}
          >
            Table 12 HSN ({hsnRecon.kpis.reconciled}/{hsnRecon.kpis.totalCodes})
          </button>
          <button
            type="button"
            onClick={() => setTab("DOCS")}
            className={`rounded-lg px-2.5 py-1 text-[11px] font-bold ${tab === "DOCS" ? "bg-amber-400 text-slate-950" : "bg-white/10 text-white hover:bg-white/20"}`}
          >
            Table 13 Docs ({docRecon.length}){docGapsTotal > 0 ? ` ⚠${docGapsTotal}` : ""}
          </button>
          <button
            type="button"
            onClick={() => setTab("NIL")}
            className={`rounded-lg px-2.5 py-1 text-[11px] font-bold ${tab === "NIL" ? "bg-amber-400 text-slate-950" : "bg-white/10 text-white hover:bg-white/20"}`}
          >
            Table 8 Nil ({nilRecon.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("TABLES")}
            className={`rounded-lg px-2.5 py-1 text-[11px] font-bold ${tab === "TABLES" ? "bg-amber-400 text-slate-950" : "bg-white/10 text-white hover:bg-white/20"}`}
          >
            Tables ({data.portal.rawTableKeysFound.length}/12)
          </button>
        </div>
      </div>

      <div className="p-3.5 space-y-3">
        {/* KPI Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-2">
          <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2">
            <div className="text-[9.5px] font-bold uppercase text-slate-500">ERP Books HSN</div>
            <div className="font-mono font-extrabold text-sm text-slate-900">₹{fmtInr(hsnRecon.kpis.booksTxval)}</div>
            <div className="text-[10px] font-mono text-slate-600">Tax: ₹{fmtInr(hsnRecon.kpis.booksTax)}</div>
          </div>
          <div className="rounded-lg border border-sky-200 bg-sky-50/70 px-3 py-2">
            <div className="text-[9.5px] font-bold uppercase text-sky-700">Portal HSN (T12)</div>
            <div className="font-mono font-extrabold text-sm text-sky-950">₹{fmtInr(hsnRecon.kpis.portalTxval)}</div>
            <div className="text-[10px] font-mono text-sky-800">Tax: ₹{fmtInr(hsnRecon.kpis.portalTax)}</div>
          </div>
          <div
            className={`rounded-lg border px-3 py-2 ${
              !hsnSynced
                ? "border-amber-200 bg-amber-50/70"
                : Math.abs(hsnRecon.kpis.txvalDiff) <= 10 && Math.abs(hsnRecon.kpis.taxDiff) <= 10
                  ? "border-emerald-300 bg-emerald-50"
                  : "border-rose-300 bg-rose-50"
            }`}
          >
            <div className="text-[9.5px] font-bold uppercase text-slate-600">Taxable / Tax Δ</div>
            <div className="font-mono font-extrabold text-sm text-slate-900">
              {hsnSynced ? `₹${fmtInr(hsnRecon.kpis.txvalDiff)}` : "—"}
            </div>
            <div className="text-[10px] font-mono text-slate-700">
              {hsnSynced ? `Tax Δ: ₹${fmtInr(hsnRecon.kpis.taxDiff)}` : "Pending Portal Sync"}
            </div>
          </div>
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2">
            <div className="text-[9.5px] font-bold uppercase text-emerald-800">Match Health</div>
            <div className="font-mono font-extrabold text-sm text-emerald-900 flex items-center gap-1">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {hsnRecon.kpis.reconciled} Matched
            </div>
            <div className="text-[10px] text-slate-700 font-mono">
              {hsnRecon.kpis.mismatched} Diff • {hsnRecon.kpis.booksOnly} Books • {hsnRecon.kpis.portalOnly} Portal
            </div>
          </div>
          <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 px-3 py-2 flex flex-col justify-between">
            <div className="text-[9.5px] font-bold uppercase text-[#4c3cce]">Table 13 Serial Audit</div>
            <div className={`font-mono font-extrabold text-sm ${docGapsTotal > 0 ? "text-amber-900" : "text-emerald-800"}`}>
              {docGapsTotal > 0 ? `⚠ ${docGapsTotal} Gap(s)` : "✓ No Gaps"}
            </div>
            <div className="text-[10px] text-slate-600">
              {docsSynced ? "Compared vs Portal dociss" : "Books sequence checked"}
            </div>
          </div>
        </div>

        {/* Honest sync guidance (with live GSP fix note) */}
        {portalMissingExtras && (
          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-950 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Sparkles className="h-3.5 w-3.5 text-amber-700 shrink-0" />
              <span>
                ERP Books <strong>Table 12 (HSN)</strong> aur <strong>Table 13 (Docs)</strong> live load hain. Portal ke liye GSP table mapping fix ho chuki hai (<code>hsnsum</code> / <code>dociss</code>) — <strong>Sync HSN/Docs/Nil</strong> dabakar sirf ye 3 missing tables pull karein (API credits save honge) ya official <strong>{returnType} JSON</strong> import karein.
              </span>
            </div>
            {onSyncPortalTables && (
              <button
                type="button"
                disabled={syncBusy}
                onClick={onSyncPortalTables}
                className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-2.5 py-1 text-[10.5px] font-bold text-white disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${syncBusy ? "animate-spin" : ""}`} />
                Sync HSN / Docs / Nil
              </button>
            )}
          </div>
        )}

        {/* TAB 1: TABLE 12 HSN RECONCILIATION */}
        {tab === "HSN" && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1">
                {([
                  { id: "ALL", label: `All (${hsnRecon.kpis.totalCodes})` },
                  { id: "RECONCILED", label: `✓ Reconciled (${hsnRecon.kpis.reconciled})` },
                  { id: "MISMATCH", label: `Mismatch (${hsnRecon.kpis.mismatched})` },
                  { id: "BOOKS_ONLY", label: `Books Only / Pending (${hsnRecon.kpis.booksOnly + hsnRecon.kpis.pending})` },
                  { id: "PORTAL_ONLY", label: `Portal Only (${hsnRecon.kpis.portalOnly})` },
                ] as const).map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setHsnFilter(p.id)}
                    className={`rounded-md border px-2 py-0.5 text-[10px] font-bold ${
                      hsnFilter === p.id
                        ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                        : "bg-white text-slate-700 border-slate-300 hover:bg-slate-50"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <div className="flex items-center gap-1.5">
                <div className="relative">
                  <Search className="h-3 w-3 text-slate-400 absolute left-2 top-1/2 -translate-y-1/2" />
                  <input
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    placeholder="Filter HSN / item..."
                    className="rounded-md border border-slate-300 pl-6 pr-2 py-1 text-[10.5px] w-40"
                  />
                </div>
                <button
                  type="button"
                  onClick={exportHsnCsv}
                  className="inline-flex items-center gap-1 rounded-md border border-slate-300 bg-white hover:bg-slate-50 px-2 py-1 text-[10.5px] font-bold text-slate-700"
                >
                  <Download className="h-3 w-3" /> CSV
                </button>
              </div>
            </div>

            <div className="rounded-lg border border-slate-200 overflow-x-auto max-h-80">
              <table className="w-full text-[11px] text-left">
                <thead className="bg-slate-50 text-[9.5px] uppercase text-slate-600 border-b border-slate-200 sticky top-0 z-10">
                  <tr>
                    <th className="px-2.5 py-1.5">HSN / Item</th>
                    <th className="px-2 py-1.5">UQC</th>
                    <th className="px-2 py-1.5 text-right">Rate</th>
                    <th className="px-2 py-1.5 text-right">Qty (B / P)</th>
                    <th className="px-2 py-1.5 text-right">Books Taxable</th>
                    <th className="px-2 py-1.5 text-right text-sky-700">Portal Taxable</th>
                    <th className="px-2 py-1.5 text-right">Taxable Δ</th>
                    <th className="px-2 py-1.5 text-right">Books Tax</th>
                    <th className="px-2 py-1.5 text-right text-sky-700">Portal Tax</th>
                    <th className="px-2 py-1.5 text-right">Tax Δ</th>
                    <th className="px-2.5 py-1.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredHsnRows.slice(0, 200).map((r) => {
                    const meta = HSN_STATUS_META[r.status];
                    const isExp = expandedHsnKey === r.key;
                    const rowTint =
                      r.status === "RECONCILED"
                        ? "bg-emerald-50/45"
                        : r.status === "VALUE_MISMATCH" || r.status === "RATE_MISMATCH"
                          ? "bg-rose-50/45"
                          : r.status === "PORTAL_ONLY"
                            ? "bg-sky-50/45"
                            : "";
                    const drillTotQty = hsnDrillLines.reduce((s, l) => s + l.qty, 0);
                    const drillTotTx = hsnDrillLines.reduce((s, l) => s + l.txval, 0);
                    const drillTotI = hsnDrillLines.reduce((s, l) => s + l.iamt, 0);
                    const drillTotC = hsnDrillLines.reduce((s, l) => s + l.camt, 0);
                    const drillTotS = hsnDrillLines.reduce((s, l) => s + l.samt, 0);
                    return (
                      <Fragment key={r.key}>
                      <tr
                        onClick={() => void toggleHsnDrilldown(r.key, r.hsn, r.rate)}
                        className={`cursor-pointer hover:bg-indigo-50/60 ${isExp ? "bg-indigo-50/70" : rowTint}`}
                        title={`${r.reason} — Click to drill down into voucher lines`}
                      >
                        <td className="px-2.5 py-1.5">
                          <div className="font-mono font-bold text-slate-900 flex items-center gap-1">
                            {isExp ? <ChevronDown className="h-3 w-3 text-[#4c3cce] shrink-0" /> : <ChevronRight className="h-3 w-3 text-slate-400 shrink-0" />}
                            <span>{r.hsn}</span>
                          </div>
                          {r.desc && <div className="text-[9.5px] text-slate-500 max-w-[170px] truncate pl-4">{r.desc}</div>}
                        </td>
                        <td className="px-2 py-1.5 font-mono text-[10px]">
                          <div>{r.uqc}</div>
                          {r.status === "UQC_MISMATCH" && <div className="text-sky-700 italic">{r.portalUqc}</div>}
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono text-[10px]">
                          <div>{r.rate}%</div>
                          {r.status === "RATE_MISMATCH" && r.portalRate !== null && (
                            <div className="text-sky-700 italic">{r.portalRate}%</div>
                          )}
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono text-[10px] whitespace-nowrap">
                          <div>{r.booksQty.toLocaleString("en-IN")}</div>
                          <div className="text-sky-700 italic">{hsnSynced ? r.portalQty.toLocaleString("en-IN") : "—"}</div>
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono">₹{fmtInr(r.booksTxval)}</td>
                        <td className="px-2 py-1.5 text-right font-mono text-sky-800">{hsnSynced ? `₹${fmtInr(r.portalTxval)}` : "—"}</td>
                        <td className={`px-2 py-1.5 text-right font-mono font-bold ${!hsnSynced ? "text-slate-400" : Math.abs(r.txvalDiff) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>
                          {hsnSynced ? `₹${fmtInr(r.txvalDiff)}` : "—"}
                        </td>
                        <td className="px-2 py-1.5 text-right font-mono">₹{fmtInr(r.booksTax)}</td>
                        <td className="px-2 py-1.5 text-right font-mono text-sky-800">{hsnSynced ? `₹${fmtInr(r.portalTax)}` : "—"}</td>
                        <td className={`px-2 py-1.5 text-right font-mono font-bold ${!hsnSynced ? "text-slate-400" : Math.abs(r.taxDiff) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>
                          {hsnSynced ? `₹${fmtInr(r.taxDiff)}` : "—"}
                        </td>
                        <td className="px-2.5 py-1.5 whitespace-nowrap">
                          <span className={`inline-flex rounded-full border px-2 py-0.5 text-[9.5px] font-bold ${meta.cls}`}>
                            {meta.label}
                          </span>
                        </td>
                      </tr>
                      {isExp && (
                        <tr className="bg-slate-50/90">
                          <td colSpan={11} className="px-3 py-2.5">
                            <div className="rounded-lg border border-indigo-200 bg-white overflow-hidden">
                              <div className="bg-indigo-50 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-indigo-200">
                                <span className="font-bold text-[10.5px] text-indigo-950">
                                  HSN <span className="font-mono">{r.hsn}</span> ({r.rate}%) — Voucher Line Drill-Down ({hsnDrillLines.length} line{hsnDrillLines.length === 1 ? "" : "s"})
                                </span>
                                {hsnDrillLines.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      exportHsnDrillCsv(r.hsn, hsnDrillLines);
                                    }}
                                    className="inline-flex items-center gap-1 rounded border border-indigo-300 bg-white px-2 py-0.5 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                                  >
                                    <Download className="h-2.5 w-2.5" /> Export Lines CSV
                                  </button>
                                )}
                              </div>
                              {hsnDrillLoading ? (
                                <div className="px-3 py-4 text-center text-slate-600 inline-flex items-center justify-center gap-1.5 w-full">
                                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#4c3cce]" /> Loading voucher lines for HSN {r.hsn}...
                                </div>
                              ) : hsnDrillErr ? (
                                <div className="px-3 py-3 text-center text-rose-700 text-[10.5px]">{hsnDrillErr}</div>
                              ) : hsnDrillLines.length === 0 ? (
                                <div className="px-3 py-3 text-center text-slate-500 text-[10.5px]">
                                  No ERP Sales/CN/DN inventory lines found for HSN {r.hsn} at {r.rate}% in this period.
                                </div>
                              ) : (
                                <div className="overflow-x-auto max-h-64">
                                  <table className="w-full text-[10.5px] text-left">
                                    <thead className="bg-slate-100 text-[9px] uppercase text-slate-600 border-b border-slate-200 sticky top-0">
                                      <tr>
                                        <th className="px-2 py-1">Date</th>
                                        <th className="px-2 py-1">Voucher No.</th>
                                        <th className="px-2 py-1">Party / GSTIN</th>
                                        <th className="px-2 py-1">Item</th>
                                        <th className="px-2 py-1">UQC</th>
                                        <th className="px-2 py-1 text-right">Qty</th>
                                        <th className="px-2 py-1 text-right">Taxable ₹</th>
                                        <th className="px-2 py-1 text-right">IGST</th>
                                        <th className="px-2 py-1 text-right">CGST</th>
                                        <th className="px-2 py-1 text-right">SGST</th>
                                        <th className="px-2 py-1 text-center">Action</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                      {hsnDrillLines.map((ln, idx) => (
                                        <tr key={`${ln.voucherId}-${idx}`} className="hover:bg-amber-50/50">
                                          <td className="px-2 py-1 font-mono whitespace-nowrap">{ln.postingDate}</td>
                                          <td className="px-2 py-1 font-mono font-semibold text-slate-900 whitespace-nowrap">
                                            {ln.voucherNumber}
                                            {ln.voucherType === "CREDIT_NOTE" && <span className="ml-1 text-[9px] rounded bg-rose-100 text-rose-800 px-1">CN</span>}
                                          </td>
                                          <td className="px-2 py-1">
                                            <div className="max-w-[160px] truncate text-slate-900">{ln.partyName}</div>
                                            {ln.partyGstin && <div className="font-mono text-[9px] text-slate-500">{ln.partyGstin}</div>}
                                          </td>
                                          <td className="px-2 py-1 max-w-[160px] truncate text-slate-700">{ln.itemName}</td>
                                          <td className="px-2 py-1 font-mono">{ln.uqc}</td>
                                          <td className="px-2 py-1 text-right font-mono">{ln.qty.toLocaleString("en-IN")}</td>
                                          <td className="px-2 py-1 text-right font-mono">₹{fmtInr(ln.txval)}</td>
                                          <td className="px-2 py-1 text-right font-mono">₹{fmtInr(ln.iamt)}</td>
                                          <td className="px-2 py-1 text-right font-mono">₹{fmtInr(ln.camt)}</td>
                                          <td className="px-2 py-1 text-right font-mono">₹{fmtInr(ln.samt)}</td>
                                          <td className="px-2 py-1 text-center">
                                            {onOpenAlterVoucher ? (
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  onOpenAlterVoucher(ln.voucherId);
                                                }}
                                                className="inline-flex items-center gap-0.5 rounded border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 px-1.5 py-0.5 text-[9.5px] font-bold text-[#4c3cce]"
                                              >
                                                <Wrench className="h-2.5 w-2.5" /> Alter
                                              </button>
                                            ) : (
                                              <span className="text-slate-300">—</span>
                                            )}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                    <tfoot className="bg-slate-100 border-t border-slate-300 font-mono font-bold text-[10px]">
                                      <tr>
                                        <td colSpan={5} className="px-2 py-1 font-sans">Drill-Down Total ({hsnDrillLines.length} lines)</td>
                                        <td className="px-2 py-1 text-right">{drillTotQty.toLocaleString("en-IN")}</td>
                                        <td className="px-2 py-1 text-right">₹{fmtInr(drillTotTx)}</td>
                                        <td className="px-2 py-1 text-right">₹{fmtInr(drillTotI)}</td>
                                        <td className="px-2 py-1 text-right">₹{fmtInr(drillTotC)}</td>
                                        <td className="px-2 py-1 text-right">₹{fmtInr(drillTotS)}</td>
                                        <td />
                                      </tr>
                                    </tfoot>
                                  </table>
                                </div>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}
                      </Fragment>
                    );
                  })}
                  {filteredHsnRows.length === 0 && (
                    <tr>
                      <td colSpan={11} className="px-3 py-5 text-center text-slate-500">
                        No HSN rows match this filter in the selected period.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* TAB 2: TABLE 13 DOCUMENT SUMMARY RECONCILIATION */}
        {tab === "DOCS" && (
          <div className="rounded-lg border border-slate-200 overflow-x-auto max-h-80">
            <table className="w-full text-[11px] text-left">
              <thead className="bg-slate-50 text-[9.5px] uppercase text-slate-600 border-b border-slate-200 sticky top-0">
                <tr>
                  <th className="px-2.5 py-1.5">Document Nature</th>
                  <th className="px-2.5 py-1.5">Books Series</th>
                  <th className="px-2.5 py-1.5 text-sky-700">Portal Series</th>
                  <th className="px-2 py-1.5 text-right">Total (B / P)</th>
                  <th className="px-2 py-1.5 text-right">Cancel (B / P)</th>
                  <th className="px-2 py-1.5 text-right">Net (B / P)</th>
                  <th className="px-2 py-1.5 text-right">Net Δ</th>
                  <th className="px-2.5 py-1.5">Serial Gaps</th>
                  <th className="px-2.5 py-1.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {docRecon.map((d) => {
                  const meta = DOC_STATUS_META[d.status];
                  const isExp = expandedDocKey === d.key;
                  return (
                    <Fragment key={d.key}>
                      <tr
                        onClick={() => d.missingGapsCount > 0 && setExpandedDocKey(isExp ? null : d.key)}
                        className={`${d.missingGapsCount > 0 ? "cursor-pointer hover:bg-amber-50/50" : "hover:bg-slate-50"} ${
                          d.status === "RECONCILED" ? "bg-emerald-50/40" : ""
                        }`}
                        title={d.reason}
                      >
                        <td className="px-2.5 py-2 font-bold text-slate-900">{d.docType}</td>
                        <td className="px-2.5 py-2 font-mono text-[10.5px]">
                          {d.booksFrom} → {d.booksTo}
                        </td>
                        <td className="px-2.5 py-2 font-mono text-[10.5px] text-sky-800">
                          {d.portalFrom === "—" ? "—" : `${d.portalFrom} → ${d.portalTo}`}
                        </td>
                        <td className="px-2 py-2 text-right font-mono">
                          {d.booksTotal} / <span className="text-sky-700">{docsSynced ? d.portalTotal : "—"}</span>
                        </td>
                        <td className="px-2 py-2 text-right font-mono text-rose-700">
                          {d.booksCancelled} / <span className="text-sky-700">{docsSynced ? d.portalCancelled : "—"}</span>
                        </td>
                        <td className="px-2 py-2 text-right font-mono font-bold text-emerald-800">
                          {d.booksNet} / <span className="text-sky-800">{docsSynced ? d.portalNet : "—"}</span>
                        </td>
                        <td className={`px-2 py-2 text-right font-mono font-bold ${!docsSynced ? "text-slate-400" : d.netDiff === 0 ? "text-emerald-700" : "text-rose-700"}`}>
                          {docsSynced ? d.netDiff : "—"}
                        </td>
                        <td className="px-2.5 py-2 whitespace-nowrap">
                          {d.missingGapsCount > 0 ? (
                            <span className="inline-flex items-center gap-1 rounded bg-amber-100 border border-amber-300 px-1.5 py-0 text-[9.5px] font-bold text-amber-950">
                              <AlertTriangle className="h-2.5 w-2.5" /> {d.missingGapsCount} missing
                            </span>
                          ) : (
                            <span className="text-[10px] text-emerald-700 font-semibold">Continuous</span>
                          )}
                        </td>
                        <td className="px-2.5 py-2 whitespace-nowrap">
                          <span className={`inline-flex rounded-full border px-2 py-0.5 text-[9.5px] font-bold ${meta.cls}`}>
                            {meta.label}
                          </span>
                        </td>
                      </tr>
                      {isExp && d.missingGapsSample.length > 0 && (
                        <tr className="bg-amber-50/60">
                          <td colSpan={9} className="px-3 py-2 text-[10.5px] text-amber-950">
                            <strong>Missing Serial Numbers in ERP ({d.missingGapsCount} total, showing first {d.missingGapsSample.length}):</strong>{" "}
                            <span className="font-mono">{d.missingGapsSample.join(", ")}{d.missingGapsCount > d.missingGapsSample.length ? " …" : ""}</span>
                            <div className="text-[10px] text-amber-800 mt-0.5">
                              Verify whether these numbers were skipped during import, cancelled externally, or issued in another branch/FY.
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
                {docRecon.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-3 py-4 text-center text-slate-500">
                      No Table 13 Document Summary records found in this period.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* TAB 3: TABLE 8 NIL / EXEMPT / NON-GST */}
        {tab === "NIL" && (
          <div className="rounded-lg border border-slate-200 overflow-x-auto">
            <table className="w-full text-[11px] text-left">
              <thead className="bg-slate-50 text-[9.5px] uppercase text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-2.5 py-1.5">Supply Type</th>
                  <th className="px-2.5 py-1.5 text-right">Books Nil</th>
                  <th className="px-2.5 py-1.5 text-right text-sky-700">Portal Nil</th>
                  <th className="px-2.5 py-1.5 text-right">Books Exempt</th>
                  <th className="px-2.5 py-1.5 text-right text-sky-700">Portal Exempt</th>
                  <th className="px-2.5 py-1.5 text-right">Books Non-GST</th>
                  <th className="px-2.5 py-1.5 text-right text-sky-700">Portal Non-GST</th>
                  <th className="px-2.5 py-1.5 text-right">Total Δ</th>
                  <th className="px-2.5 py-1.5">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {nilRecon.map((n) => (
                  <tr key={n.splyType} className={n.status === "RECONCILED" ? "bg-emerald-50/40" : ""}>
                    <td className="px-2.5 py-1.5 font-mono font-bold">{n.splyType}</td>
                    <td className="px-2.5 py-1.5 text-right font-mono">₹{fmtInr(n.booksNil)}</td>
                    <td className="px-2.5 py-1.5 text-right font-mono text-sky-800">{nilSynced ? `₹${fmtInr(n.portalNil)}` : "—"}</td>
                    <td className="px-2.5 py-1.5 text-right font-mono">₹{fmtInr(n.booksExempt)}</td>
                    <td className="px-2.5 py-1.5 text-right font-mono text-sky-800">{nilSynced ? `₹${fmtInr(n.portalExempt)}` : "—"}</td>
                    <td className="px-2.5 py-1.5 text-right font-mono">₹{fmtInr(n.booksNonGst)}</td>
                    <td className="px-2.5 py-1.5 text-right font-mono text-sky-800">{nilSynced ? `₹${fmtInr(n.portalNonGst)}` : "—"}</td>
                    <td className="px-2.5 py-1.5 text-right font-mono font-bold">{nilSynced ? `₹${fmtInr(n.totalDiff)}` : "—"}</td>
                    <td className="px-2.5 py-1.5 font-bold text-[10px]">
                      {n.status === "RECONCILED" ? <span className="text-emerald-800">✓ Reconciled</span> : n.status}
                    </td>
                  </tr>
                ))}
                {nilRecon.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-3 py-4 text-center text-slate-500">
                      No Nil / Exempt / Non-GST outward supplies found in Books or Portal Table 8 for this period.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}

        {/* TAB 4: ALL 12 GSTN TABLES COVERAGE */}
        {tab === "TABLES" && (
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
            {ALL_GSTR1_TABLES.map((t) => {
              const ok = data.portal.rawTableKeysFound.includes(t);
              return (
                <div
                  key={t}
                  className={`rounded-lg border px-2.5 py-2 text-center ${
                    ok ? "border-emerald-300 bg-emerald-50 text-emerald-900" : "border-slate-200 bg-slate-50 text-slate-500"
                  }`}
                >
                  <div className="font-mono font-bold text-xs uppercase">{t}</div>
                  <div className="text-[9.5px] mt-0.5 font-semibold">{ok ? "✓ Snapshot Synced" : "Pending / Empty"}</div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
