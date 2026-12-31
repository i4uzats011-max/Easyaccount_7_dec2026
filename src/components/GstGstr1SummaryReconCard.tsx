"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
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

interface HsnDrillTotals {
  qty: number;
  txval: number;
  iamt: number;
  camt: number;
  samt: number;
}

interface DocDrillLine {
  voucherId: string;
  voucherNumber: string;
  voucherType: string;
  status: string;
  postingDate: string;
  partyName: string;
  partyGstin: string;
  txval: number;
  tax: number;
  total: number;
}

interface NilDrillLine {
  voucherId: string;
  voucherNumber: string;
  voucherType: string;
  postingDate: string;
  partyName: string;
  partyGstin: string;
  splyType: string;
  supplyBucket: string;
  txval: number;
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
  const [hsnDrillMeta, setHsnDrillMeta] = useState<{ totalLines: number; truncated: boolean; totals: HsnDrillTotals | null } | null>(null);
  const [hsnDrillErr, setHsnDrillErr] = useState<string | null>(null);

  const [docDrillLoading, setDocDrillLoading] = useState(false);
  const [docDrillLines, setDocDrillLines] = useState<DocDrillLine[]>([]);
  const [docDrillStatusFilter, setDocDrillStatusFilter] = useState<"ALL" | "POSTED" | "CANCELLED">("ALL");
  const [docDrillMeta, setDocDrillMeta] = useState<{ totalCount: number; activeCount: number; cancelledCount: number; truncated: boolean; txval: number; tax: number; total: number } | null>(null);
  const [docDrillErr, setDocDrillErr] = useState<string | null>(null);

  const [expandedNilKey, setExpandedNilKey] = useState<string | null>(null);
  const [nilDrillLoading, setNilDrillLoading] = useState(false);
  const [nilDrillLines, setNilDrillLines] = useState<NilDrillLine[]>([]);
  const [nilDrillErr, setNilDrillErr] = useState<string | null>(null);

  async function toggleHsnDrilldown(rowKey: string, hsn: string, rate: number) {
    if (expandedHsnKey === rowKey) {
      setExpandedHsnKey(null);
      return;
    }
    setExpandedHsnKey(rowKey);
    setHsnDrillLines([]);
    setHsnDrillMeta(null);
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
      setHsnDrillMeta({
        totalLines: Number(j.totalLines ?? (Array.isArray(j.lines) ? j.lines.length : 0)),
        truncated: Boolean(j.truncated),
        totals: j.totals || null,
      });
    } catch (err) {
      setHsnDrillErr(err instanceof Error ? err.message : "HSN drill-down load error");
    } finally {
      setHsnDrillLoading(false);
    }
  }

  async function toggleDocDrilldown(rowKey: string, docType: string) {
    if (expandedDocKey === rowKey) {
      setExpandedDocKey(null);
      return;
    }
    setExpandedDocKey(rowKey);
    setDocDrillStatusFilter("ALL");
    setDocDrillLines([]);
    setDocDrillMeta(null);
    setDocDrillErr(null);
    if (!tenantId) {
      setDocDrillErr("Missing tenant context for Document series drill-down.");
      return;
    }
    setDocDrillLoading(true);
    try {
      const qs = new URLSearchParams({
        mode: "doc_drilldown",
        tenantId,
        docType,
      });
      if (entityId) qs.set("entityId", entityId);
      if (allPeriods) qs.set("allPeriods", "1");
      else {
        if (fromDate) qs.set("from", fromDate);
        if (toDate) qs.set("to", toDate);
      }
      const res = await fetch(`/api/gst/reconciliation?${qs.toString()}`);
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `Failed to load Document drill-down (HTTP ${res.status})`);
      setDocDrillLines(Array.isArray(j.lines) ? j.lines : []);
      setDocDrillMeta({
        totalCount: Number(j.totalCount ?? 0),
        activeCount: Number(j.activeCount ?? 0),
        cancelledCount: Number(j.cancelledCount ?? 0),
        truncated: Boolean(j.truncated),
        txval: Number(j.totals?.txval ?? 0),
        tax: Number(j.totals?.tax ?? 0),
        total: Number(j.totals?.total ?? 0),
      });
    } catch (err) {
      setDocDrillErr(err instanceof Error ? err.message : "Document drill-down load error");
    } finally {
      setDocDrillLoading(false);
    }
  }

  async function toggleNilDrilldown(splyType: string) {
    if (expandedNilKey === splyType) {
      setExpandedNilKey(null);
      return;
    }
    setExpandedNilKey(splyType);
    setNilDrillLines([]);
    setNilDrillErr(null);
    if (!tenantId) {
      setNilDrillErr("Missing tenant context for Nil/Exempt drill-down.");
      return;
    }
    setNilDrillLoading(true);
    try {
      const qs = new URLSearchParams({
        mode: "nil_drilldown",
        tenantId,
        splyType,
      });
      if (entityId) qs.set("entityId", entityId);
      if (allPeriods) qs.set("allPeriods", "1");
      else {
        if (fromDate) qs.set("from", fromDate);
        if (toDate) qs.set("to", toDate);
      }
      const res = await fetch(`/api/gst/reconciliation?${qs.toString()}`);
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `Failed to load Nil drill-down (HTTP ${res.status})`);
      setNilDrillLines(Array.isArray(j.lines) ? j.lines : []);
    } catch (err) {
      setNilDrillErr(err instanceof Error ? err.message : "Nil/Exempt drill-down load error");
    } finally {
      setNilDrillLoading(false);
    }
  }

  function exportSimpleCsv(filename: string, headers: string[], rows: Array<Array<string | number>>) {
    const csv = [headers.map(csvSafeCell).join(","), ...rows.map((r) => r.map(csvSafeCell).join(","))].join("\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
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

        {/* Plain-language Reading Guide */}
        <div className="rounded-lg border border-indigo-200 bg-indigo-50/55 px-3 py-1.5 text-[10.5px] text-indigo-950 flex flex-wrap items-center justify-between gap-2">
          <span>
            <strong>Kaise padhein:</strong> <span className="font-semibold text-slate-900">Black = ERP Books</span> ·{" "}
            <span className="font-semibold italic text-sky-700">Blue = GST Portal</span> · Order:{" "}
            <strong>1. Portal Only</strong> → <strong>2. Books Only</strong> → <strong>3. Mismatch (reason sahit)</strong> →{" "}
            <strong className="text-emerald-800">4. ✓ Reconciled (neeche Green)</strong>.
          </span>
          <span className="text-indigo-800 font-semibold">Kisi bhi HSN, Docs (13), ya Nil (8) row par click karke har Bill / Voucher tak drill-down karein ↓</span>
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

            <div className="rounded-lg border border-slate-200 overflow-x-auto max-h-[42rem]">
              <table className="w-full text-[11px] text-left">
                <thead className="bg-slate-50 text-[9.5px] uppercase text-slate-600 border-b border-slate-200 sticky top-0 z-10">
                  <tr>
                    <th className="px-2.5 py-1.5">HSN / Item &amp; Reason</th>
                    <th className="px-2 py-1.5">UQC (B / <span className="text-sky-700">P</span>)</th>
                    <th className="px-2 py-1.5 text-right">Rate (B / <span className="text-sky-700">P</span>)</th>
                    <th className="px-2 py-1.5 text-right">Qty (B / <span className="text-sky-700">P</span>)</th>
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
                  {(() => {
                    const HSN_GROUPS: Array<{ id: string; heading: string; cls: string; match: (s: HsnReconStatus) => boolean }> = [
                      { id: "PORTAL_ONLY", heading: "1. Available Only on Portal — HSN Missing in Books", cls: "bg-sky-100 text-sky-950", match: (s) => s === "PORTAL_ONLY" },
                      { id: "BOOKS_ONLY", heading: "2. Available Only in Books / Portal Pending", cls: "bg-amber-100 text-amber-950", match: (s) => s === "BOOKS_ONLY" || s === "PORTAL_PENDING" },
                      { id: "MISMATCH", heading: "3. Mismatched — Rate / UQC / Qty / Value / Tax Diff (With Reason)", cls: "bg-rose-100 text-rose-950", match: (s) => s === "RATE_MISMATCH" || s === "UQC_MISMATCH" || s === "QTY_MISMATCH" || s === "VALUE_MISMATCH" },
                      { id: "RECONCILED", heading: "4. Reconciled — Matched ✓ (Books Black / Portal Blue)", cls: "bg-emerald-100 text-emerald-950", match: (s) => s === "RECONCILED" },
                    ];
                    const drillTotQty = hsnDrillMeta?.totals?.qty ?? hsnDrillLines.reduce((s, l) => s + l.qty, 0);
                    const drillTotTx = hsnDrillMeta?.totals?.txval ?? hsnDrillLines.reduce((s, l) => s + l.txval, 0);
                    const drillTotI = hsnDrillMeta?.totals?.iamt ?? hsnDrillLines.reduce((s, l) => s + l.iamt, 0);
                    const drillTotC = hsnDrillMeta?.totals?.camt ?? hsnDrillLines.reduce((s, l) => s + l.camt, 0);
                    const drillTotS = hsnDrillMeta?.totals?.samt ?? hsnDrillLines.reduce((s, l) => s + l.samt, 0);
                    return HSN_GROUPS.flatMap((grp) => {
                      const groupRows = filteredHsnRows.filter((r) => grp.match(r.status));
                      if (groupRows.length === 0) return [];
                      const shown = groupRows.slice(0, 150);
                      return [
                        <tr key={`hsn-grp-${grp.id}`} className={`${grp.cls} font-bold border-y border-slate-200`}>
                          <td colSpan={11} className="px-2.5 py-1 text-[10.5px]">
                            {grp.heading}{" "}
                            <span className="font-mono opacity-80">
                              ({groupRows.length > shown.length ? `showing ${shown.length} of ${groupRows.length}` : groupRows.length})
                            </span>
                          </td>
                        </tr>,
                        ...shown.map((r) => {
                          const meta = HSN_STATUS_META[r.status];
                          const isExp = expandedHsnKey === r.key;
                          const isRec = r.status === "RECONCILED";
                          const rowTint = isRec
                            ? "bg-emerald-50/90 border-l-4 border-l-emerald-600"
                            : r.status === "VALUE_MISMATCH" || r.status === "RATE_MISMATCH"
                              ? "bg-rose-50/45 border-l-4 border-l-rose-500"
                              : r.status === "UQC_MISMATCH" || r.status === "QTY_MISMATCH"
                                ? "bg-amber-50/45 border-l-4 border-l-amber-500"
                                : r.status === "PORTAL_ONLY"
                                  ? "bg-sky-50/55 border-l-4 border-l-sky-500"
                                  : "bg-indigo-50/25 border-l-4 border-l-indigo-400";
                          return (
                            <Fragment key={r.key}>
                            <tr
                              onClick={() => void toggleHsnDrilldown(r.key, r.hsn, r.rate)}
                              className={`cursor-pointer hover:bg-indigo-50/60 ${isExp ? "bg-indigo-50/80" : rowTint}`}
                              title={`${r.reason} — Click to drill down into voucher lines`}
                            >
                              <td className="px-2.5 py-1.5">
                                <div className="font-mono font-bold text-slate-900 flex items-center gap-1">
                                  {isExp ? <ChevronDown className="h-3 w-3 text-[#4c3cce] shrink-0" /> : <ChevronRight className="h-3 w-3 text-slate-400 shrink-0" />}
                                  <span>{r.hsn}</span>
                                </div>
                                {r.desc && <div className="text-[9.5px] text-slate-600 max-w-[200px] truncate pl-4">{r.desc}</div>}
                                {!isRec && r.reason && (
                                  <div className="text-[9.5px] font-semibold text-amber-900 pl-4 max-w-[230px] leading-tight mt-0.5">{r.reason}</div>
                                )}
                              </td>
                              <td className="px-2 py-1.5 font-mono text-[10px]">
                                <div>{r.uqc}</div>
                                {hsnSynced && r.portalUqc && r.portalUqc !== r.uqc && <div className="text-sky-700 italic">P: {r.portalUqc}</div>}
                              </td>
                              <td className="px-2 py-1.5 text-right font-mono text-[10px]">
                                <div>{r.rate}%</div>
                                {hsnSynced && r.portalRate !== null && r.portalRate !== r.rate && (
                                  <div className="text-sky-700 italic">P: {r.portalRate}%</div>
                                )}
                              </td>
                              <td className="px-2 py-1.5 text-right font-mono text-[10px] whitespace-nowrap">
                                <div>{r.booksQty.toLocaleString("en-IN")}</div>
                                <div className="text-sky-700 italic">{hsnSynced ? `P: ${r.portalQty.toLocaleString("en-IN")}` : "—"}</div>
                              </td>
                              <td className="px-2 py-1.5 text-right font-mono">₹{fmtInr(r.booksTxval)}</td>
                              <td className="px-2 py-1.5 text-right font-mono text-sky-800 italic">{hsnSynced ? `₹${fmtInr(r.portalTxval)}` : "—"}</td>
                              <td className={`px-2 py-1.5 text-right font-mono font-bold ${!hsnSynced ? "text-slate-400" : Math.abs(r.txvalDiff) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>
                                {hsnSynced ? `₹${fmtInr(r.txvalDiff)}` : "—"}
                              </td>
                              <td className="px-2 py-1.5 text-right font-mono">₹{fmtInr(r.booksTax)}</td>
                              <td className="px-2 py-1.5 text-right font-mono text-sky-800 italic">{hsnSynced ? `₹${fmtInr(r.portalTax)}` : "—"}</td>
                              <td className={`px-2 py-1.5 text-right font-mono font-bold ${!hsnSynced ? "text-slate-400" : Math.abs(r.taxDiff) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>
                                {hsnSynced ? `₹${fmtInr(r.taxDiff)}` : "—"}
                              </td>
                              <td className="px-2.5 py-1.5 whitespace-nowrap">
                                <span className={`inline-flex rounded-full border px-2 py-0.5 text-[9.5px] font-bold ${isRec ? "bg-emerald-600 text-white border-emerald-600" : meta.cls}`}>
                                  {meta.label}
                                </span>
                              </td>
                            </tr>
                            {isExp && (
                              <tr className="bg-slate-50/90">
                                <td colSpan={11} className="px-3 py-2.5">
                                  <div className="rounded-lg border border-indigo-200 bg-white overflow-hidden space-y-0">
                                    <div className="bg-indigo-50 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-indigo-200">
                                      <span className="font-bold text-[10.5px] text-indigo-950">
                                        HSN <span className="font-mono">{r.hsn}</span> ({r.rate}%) — Voucher Line Drill-Down (
                                        {hsnDrillMeta?.truncated ? `${hsnDrillLines.length} of ${hsnDrillMeta.totalLines}` : hsnDrillLines.length} line{hsnDrillLines.length === 1 ? "" : "s"})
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
                                    {/* 3-card Books vs Portal vs Diff summary inside drill-down */}
                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 p-2.5 bg-slate-50 border-b border-slate-200 text-[10.5px]">
                                      <div className="rounded border border-slate-300 bg-white px-2.5 py-1.5">
                                        <div className="text-[9px] font-bold uppercase text-slate-500">ERP Books (Table 12)</div>
                                        <div className="font-mono font-bold text-slate-900">Txbl ₹{fmtInr(r.booksTxval)} · Tax ₹{fmtInr(r.booksTax)}</div>
                                        <div className="font-mono text-[10px] text-slate-600">Qty {r.booksQty.toLocaleString("en-IN")} {r.uqc} @ {r.rate}%</div>
                                      </div>
                                      <div className="rounded border border-sky-300 bg-sky-50/70 px-2.5 py-1.5">
                                        <div className="text-[9px] font-bold uppercase text-sky-700">GST Portal (Table 12)</div>
                                        <div className="font-mono font-bold text-sky-950">
                                          {hsnSynced ? `Txbl ₹${fmtInr(r.portalTxval)} · Tax ₹${fmtInr(r.portalTax)}` : "Portal sync pending"}
                                        </div>
                                        <div className="font-mono text-[10px] text-sky-800">
                                          {hsnSynced ? `Qty ${r.portalQty.toLocaleString("en-IN")} ${r.portalUqc || r.uqc} @ ${r.portalRate ?? r.rate}%` : "Click Sync HSN / Docs / Nil above"}
                                        </div>
                                      </div>
                                      <div className={`rounded border px-2.5 py-1.5 ${isRec ? "border-emerald-300 bg-emerald-50" : "border-amber-300 bg-amber-50/80"}`}>
                                        <div className="text-[9px] font-bold uppercase text-slate-600">Difference &amp; Verdict</div>
                                        <div className="font-mono font-bold text-slate-900">
                                          {hsnSynced ? `Txbl Δ ₹${fmtInr(r.txvalDiff)} · Tax Δ ₹${fmtInr(r.taxDiff)}` : "—"}
                                        </div>
                                        <div className="text-[10px] text-slate-800 leading-tight">{r.reason}</div>
                                      </div>
                                    </div>
                                    {hsnDrillLoading ? (
                                      <div className="px-3 py-4 text-center text-slate-600 inline-flex items-center justify-center gap-1.5 w-full">
                                        <Loader2 className="h-3.5 w-3.5 animate-spin text-[#4c3cce]" /> Loading voucher lines for HSN {r.hsn}...
                                      </div>
                                    ) : hsnDrillErr ? (
                                      <div className="px-3 py-3 text-center text-rose-700 text-[10.5px]">{hsnDrillErr}</div>
                                    ) : hsnDrillLines.length === 0 ? (
                                      <div className="px-3 py-3 text-center text-slate-600 text-[10.5px]">
                                        {r.status === "PORTAL_ONLY"
                                          ? `Portal par HSN ${r.hsn} maujood hai, par ERP Books ke Sales/CN/Outward DN lines mein yeh HSN/Rate nahi mila. Item master HSN ya missing sales bill check karein.`
                                          : `No ERP Sales/CN/Outward DN inventory lines found for HSN ${r.hsn} at ${r.rate}% in this period.`}
                                      </div>
                                    ) : (
                                      <div className="overflow-x-auto max-h-72">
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
                                                <td className="px-2 py-1 font-mono whitespace-nowrap">{formatDateDdMmYy(ln.postingDate)}</td>
                                                <td className="px-2 py-1 font-mono font-semibold text-slate-900 whitespace-nowrap">
                                                  {ln.voucherNumber}
                                                  {ln.voucherType === "CREDIT_NOTE" && <span className="ml-1 text-[9px] rounded bg-rose-100 text-rose-800 px-1">CN</span>}
                                                  {ln.voucherType === "DEBIT_NOTE" && <span className="ml-1 text-[9px] rounded bg-indigo-100 text-indigo-800 px-1">DN</span>}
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
                                              <td colSpan={5} className="px-2 py-1 font-sans">
                                                All-Lines Total ({hsnDrillMeta?.totalLines ?? hsnDrillLines.length} lines{hsnDrillMeta?.truncated ? `, showing first ${hsnDrillLines.length}` : ""})
                                              </td>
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
                        }),
                      ];
                    });
                  })()}
                  {filteredHsnRows.length === 0 && (
                    <tr>
                      <td colSpan={11} className="px-3 py-5 text-center text-slate-500">
                        No HSN rows match this filter in the selected period.
                      </td>
                    </tr>
                  )}
                </tbody>
                {filteredHsnRows.length > 0 && (
                  <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-mono font-bold text-[10.5px] sticky bottom-0">
                    <tr>
                      <td colSpan={3} className="px-2.5 py-1.5 font-sans">Total ({filteredHsnRows.length} HSN rows)</td>
                      <td className="px-2 py-1.5 text-right">
                        <div>{filteredHsnRows.reduce((s, r) => s + r.booksQty, 0).toLocaleString("en-IN")}</div>
                        {hsnSynced && <div className="text-sky-700 italic text-[9.5px]">P: {filteredHsnRows.reduce((s, r) => s + r.portalQty, 0).toLocaleString("en-IN")}</div>}
                      </td>
                      <td className="px-2 py-1.5 text-right">₹{fmtInr(filteredHsnRows.reduce((s, r) => s + r.booksTxval, 0))}</td>
                      <td className="px-2 py-1.5 text-right text-sky-800 italic">{hsnSynced ? `₹${fmtInr(filteredHsnRows.reduce((s, r) => s + r.portalTxval, 0))}` : "—"}</td>
                      <td className="px-2 py-1.5 text-right">{hsnSynced ? `₹${fmtInr(filteredHsnRows.reduce((s, r) => s + r.txvalDiff, 0))}` : "—"}</td>
                      <td className="px-2 py-1.5 text-right">₹{fmtInr(filteredHsnRows.reduce((s, r) => s + r.booksTax, 0))}</td>
                      <td className="px-2 py-1.5 text-right text-sky-800 italic">{hsnSynced ? `₹${fmtInr(filteredHsnRows.reduce((s, r) => s + r.portalTax, 0))}` : "—"}</td>
                      <td className="px-2 py-1.5 text-right">{hsnSynced ? `₹${fmtInr(filteredHsnRows.reduce((s, r) => s + r.taxDiff, 0))}` : "—"}</td>
                      <td />
                    </tr>
                  </tfoot>
                )}
              </table>
            </div>
          </div>
        )}

        {/* TAB 2: TABLE 13 DOCUMENT SUMMARY RECONCILIATION */}
        {tab === "DOCS" && (
          <div className="rounded-lg border border-slate-200 overflow-x-auto max-h-[42rem]">
            <table className="w-full text-[11px] text-left">
              <thead className="bg-slate-50 text-[9.5px] uppercase text-slate-600 border-b border-slate-200 sticky top-0 z-10">
                <tr>
                  <th className="px-2.5 py-1.5">Document Nature (Click to Drill Down)</th>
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
                  const visibleDocLines = docDrillLines.filter((l) => docDrillStatusFilter === "ALL" || l.status === docDrillStatusFilter);
                  return (
                    <Fragment key={d.key}>
                      <tr
                        onClick={() => void toggleDocDrilldown(d.key, d.docType)}
                        className={`cursor-pointer hover:bg-indigo-50/50 ${
                          isExp ? "bg-indigo-50/70" : d.status === "RECONCILED" ? "bg-emerald-50/60 border-l-4 border-l-emerald-600" : d.missingGapsCount > 0 ? "bg-amber-50/35 border-l-4 border-l-amber-500" : ""
                        }`}
                        title={`${d.reason} — Click to view every issued & cancelled voucher`}
                      >
                        <td className="px-2.5 py-2 font-bold text-slate-900">
                          <div className="flex items-center gap-1">
                            {isExp ? <ChevronDown className="h-3 w-3 text-[#4c3cce] shrink-0" /> : <ChevronRight className="h-3 w-3 text-slate-400 shrink-0" />}
                            <span>{d.docType}</span>
                          </div>
                        </td>
                        <td className="px-2.5 py-2 font-mono text-[10.5px]">
                          {d.booksFrom} → {d.booksTo}
                        </td>
                        <td className="px-2.5 py-2 font-mono text-[10.5px] text-sky-800 italic">
                          {d.portalFrom === "—" ? "—" : `${d.portalFrom} → ${d.portalTo}`}
                        </td>
                        <td className="px-2 py-2 text-right font-mono">
                          {d.booksTotal} / <span className="text-sky-700 italic">{docsSynced ? d.portalTotal : "—"}</span>
                        </td>
                        <td className="px-2 py-2 text-right font-mono text-rose-700">
                          {d.booksCancelled} / <span className="text-sky-700 italic">{docsSynced ? d.portalCancelled : "—"}</span>
                        </td>
                        <td className="px-2 py-2 text-right font-mono font-bold text-emerald-800">
                          {d.booksNet} / <span className="text-sky-800 italic">{docsSynced ? d.portalNet : "—"}</span>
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
                          <span className={`inline-flex rounded-full border px-2 py-0.5 text-[9.5px] font-bold ${d.status === "RECONCILED" ? "bg-emerald-600 text-white border-emerald-600" : meta.cls}`}>
                            {meta.label}
                          </span>
                        </td>
                      </tr>
                      {isExp && (
                        <tr className="bg-slate-50/90">
                          <td colSpan={9} className="px-3 py-2.5 space-y-2">
                            {d.missingGapsSample.length > 0 && (
                              <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[10.5px] text-amber-950">
                                <strong>Missing Serial Numbers in ERP ({d.missingGapsCount} total, showing first {d.missingGapsSample.length}):</strong>{" "}
                                <span className="font-mono">{d.missingGapsSample.join(", ")}{d.missingGapsCount > d.missingGapsSample.length ? " …" : ""}</span>
                                <div className="text-[10px] text-amber-800 mt-0.5">
                                  Verify whether these numbers were skipped during import, cancelled externally, or issued in another branch/FY.
                                </div>
                              </div>
                            )}
                            <div className="rounded-lg border border-indigo-200 bg-white overflow-hidden">
                              <div className="bg-indigo-50 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 border-b border-indigo-200">
                                <div className="flex flex-wrap items-center gap-2 text-[10.5px]">
                                  <span className="font-bold text-indigo-950">{d.docType} — Voucher Drill-Down</span>
                                  {docDrillMeta && (
                                    <span className="font-mono text-slate-700">
                                      ({docDrillMeta.activeCount} active · {docDrillMeta.cancelledCount} cancelled{docDrillMeta.truncated ? ` · showing ${docDrillLines.length}/${docDrillMeta.totalCount}` : ""})
                                    </span>
                                  )}
                                </div>
                                <div className="flex flex-wrap items-center gap-1 text-[10px] font-bold">
                                  {(["ALL", "POSTED", "CANCELLED"] as const).map((st) => (
                                    <button
                                      key={st}
                                      type="button"
                                      onClick={(e) => { e.stopPropagation(); setDocDrillStatusFilter(st); }}
                                      className={`rounded border px-1.5 py-0.5 ${docDrillStatusFilter === st ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white text-slate-700 border-slate-300"}`}
                                    >
                                      {st === "ALL" ? "All" : st === "POSTED" ? "Active" : "Cancelled"}
                                    </button>
                                  ))}
                                  {visibleDocLines.length > 0 && (
                                    <button
                                      type="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        exportSimpleCsv(
                                          `${returnType}_Table13_${d.docType.replace(/[^a-zA-Z0-9]+/g, "_")}.csv`,
                                          ["Date", "Voucher No", "Status", "Party", "GSTIN", "Taxable", "GST", "Total"],
                                          visibleDocLines.map((l) => [l.postingDate, l.voucherNumber, l.status, l.partyName, l.partyGstin, l.txval, l.tax, l.total])
                                        );
                                      }}
                                      className="inline-flex items-center gap-1 rounded border border-indigo-300 bg-white px-2 py-0.5 text-[#4c3cce] hover:bg-indigo-100"
                                    >
                                      <Download className="h-2.5 w-2.5" /> CSV
                                    </button>
                                  )}
                                </div>
                              </div>
                              {docDrillLoading ? (
                                <div className="px-3 py-4 text-center text-slate-600 inline-flex items-center justify-center gap-1.5 w-full">
                                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#4c3cce]" /> Loading vouchers...
                                </div>
                              ) : docDrillErr ? (
                                <div className="px-3 py-3 text-center text-rose-700 text-[10.5px]">{docDrillErr}</div>
                              ) : visibleDocLines.length === 0 ? (
                                <div className="px-3 py-3 text-center text-slate-500 text-[10.5px]">No vouchers in this filter.</div>
                              ) : (
                                <div className="overflow-x-auto max-h-64">
                                  <table className="w-full text-[10.5px] text-left">
                                    <thead className="bg-slate-100 text-[9px] uppercase text-slate-600 border-b border-slate-200 sticky top-0">
                                      <tr>
                                        <th className="px-2 py-1">Date</th>
                                        <th className="px-2 py-1">Voucher No.</th>
                                        <th className="px-2 py-1">Status</th>
                                        <th className="px-2 py-1">Party / GSTIN</th>
                                        <th className="px-2 py-1 text-right">Taxable ₹</th>
                                        <th className="px-2 py-1 text-right">GST ₹</th>
                                        <th className="px-2 py-1 text-right">Total ₹</th>
                                        <th className="px-2 py-1 text-center">Action</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                      {visibleDocLines.map((ln) => (
                                        <tr key={ln.voucherId} className={ln.status === "CANCELLED" ? "bg-rose-50/40 text-slate-500 line-through" : "hover:bg-amber-50/50"}>
                                          <td className="px-2 py-1 font-mono whitespace-nowrap">{formatDateDdMmYy(ln.postingDate)}</td>
                                          <td className="px-2 py-1 font-mono font-semibold text-slate-900 whitespace-nowrap">{ln.voucherNumber}</td>
                                          <td className="px-2 py-1">
                                            <span className={`rounded px-1.5 py-0 text-[9px] font-bold no-underline ${ln.status === "CANCELLED" ? "bg-rose-100 text-rose-800" : "bg-emerald-100 text-emerald-800"}`}>
                                              {ln.status}
                                            </span>
                                          </td>
                                          <td className="px-2 py-1">
                                            <div className="max-w-[180px] truncate">{ln.partyName}</div>
                                            {ln.partyGstin && <div className="font-mono text-[9px] text-slate-500">{ln.partyGstin}</div>}
                                          </td>
                                          <td className="px-2 py-1 text-right font-mono">₹{fmtInr(ln.txval)}</td>
                                          <td className="px-2 py-1 text-right font-mono">₹{fmtInr(ln.tax)}</td>
                                          <td className="px-2 py-1 text-right font-mono font-semibold">₹{fmtInr(ln.total)}</td>
                                          <td className="px-2 py-1 text-center no-underline">
                                            {onOpenAlterVoucher ? (
                                              <button type="button" onClick={(e) => { e.stopPropagation(); onOpenAlterVoucher(ln.voucherId); }} className="inline-flex items-center gap-0.5 rounded border border-indigo-300 bg-indigo-50 px-1.5 py-0.5 text-[9.5px] font-bold text-[#4c3cce]">
                                                <Wrench className="h-2.5 w-2.5" /> Alter
                                              </button>
                                            ) : "—"}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
                                    {docDrillMeta && (
                                      <tfoot className="bg-slate-100 border-t border-slate-300 font-mono font-bold text-[10px]">
                                        <tr>
                                          <td colSpan={4} className="px-2 py-1 font-sans">Active Total ({docDrillMeta.activeCount} posted)</td>
                                          <td className="px-2 py-1 text-right">₹{fmtInr(docDrillMeta.txval)}</td>
                                          <td className="px-2 py-1 text-right">₹{fmtInr(docDrillMeta.tax)}</td>
                                          <td className="px-2 py-1 text-right">₹{fmtInr(docDrillMeta.total)}</td>
                                          <td />
                                        </tr>
                                      </tfoot>
                                    )}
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
                {docRecon.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-3 py-4 text-center text-slate-500">
                      No Table 13 Document Summary records found in this period.
                    </td>
                  </tr>
                )}
              </tbody>
              {docRecon.length > 0 && (
                <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-mono font-bold text-[10.5px]">
                  <tr>
                    <td colSpan={3} className="px-2.5 py-1.5 font-sans">Total ({docRecon.length} series)</td>
                    <td className="px-2 py-1.5 text-right">{docRecon.reduce((s, d) => s + d.booksTotal, 0)} / <span className="text-sky-700 italic">{docsSynced ? docRecon.reduce((s, d) => s + d.portalTotal, 0) : "—"}</span></td>
                    <td className="px-2 py-1.5 text-right text-rose-700">{docRecon.reduce((s, d) => s + d.booksCancelled, 0)} / <span className="text-sky-700 italic">{docsSynced ? docRecon.reduce((s, d) => s + d.portalCancelled, 0) : "—"}</span></td>
                    <td className="px-2 py-1.5 text-right text-emerald-800">{docRecon.reduce((s, d) => s + d.booksNet, 0)} / <span className="text-sky-800 italic">{docsSynced ? docRecon.reduce((s, d) => s + d.portalNet, 0) : "—"}</span></td>
                    <td className="px-2 py-1.5 text-right">{docsSynced ? docRecon.reduce((s, d) => s + d.netDiff, 0) : "—"}</td>
                    <td colSpan={2} className="px-2.5 py-1.5 text-[10px] font-sans text-slate-600">{docGapsTotal > 0 ? `⚠ ${docGapsTotal} serial gap(s)` : "✓ Continuous"}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        )}

        {/* TAB 3: TABLE 8 NIL / EXEMPT / NON-GST */}
        {tab === "NIL" && (
          <div className="rounded-lg border border-slate-200 overflow-x-auto max-h-[42rem]">
            <table className="w-full text-[11px] text-left">
              <thead className="bg-slate-50 text-[9.5px] uppercase text-slate-600 border-b border-slate-200 sticky top-0 z-10">
                <tr>
                  <th className="px-2.5 py-1.5">Supply Type (Click to Drill Down)</th>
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
                {nilRecon.map((n) => {
                  const isExp = expandedNilKey === n.splyType;
                  return (
                    <Fragment key={n.splyType}>
                      <tr
                        onClick={() => void toggleNilDrilldown(n.splyType)}
                        className={`cursor-pointer hover:bg-indigo-50/50 ${isExp ? "bg-indigo-50/70" : n.status === "RECONCILED" ? "bg-emerald-50/60 border-l-4 border-l-emerald-600" : ""}`}
                      >
                        <td className="px-2.5 py-1.5 font-mono font-bold">
                          <div className="flex items-center gap-1">
                            {isExp ? <ChevronDown className="h-3 w-3 text-[#4c3cce]" /> : <ChevronRight className="h-3 w-3 text-slate-400" />}
                            <span>{n.splyType}</span>
                          </div>
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono">₹{fmtInr(n.booksNil)}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-sky-800 italic">{nilSynced ? `₹${fmtInr(n.portalNil)}` : "—"}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono">₹{fmtInr(n.booksExempt)}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-sky-800 italic">{nilSynced ? `₹${fmtInr(n.portalExempt)}` : "—"}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono">₹{fmtInr(n.booksNonGst)}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-sky-800 italic">{nilSynced ? `₹${fmtInr(n.portalNonGst)}` : "—"}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono font-bold">{nilSynced ? `₹${fmtInr(n.totalDiff)}` : "—"}</td>
                        <td className="px-2.5 py-1.5 font-bold text-[10px]">
                          {n.status === "RECONCILED" ? <span className="rounded-full bg-emerald-600 text-white px-2 py-0.5">✓ Reconciled</span> : n.status}
                        </td>
                      </tr>
                      {isExp && (
                        <tr className="bg-slate-50/90">
                          <td colSpan={9} className="px-3 py-2.5">
                            <div className="rounded-lg border border-indigo-200 bg-white overflow-hidden">
                              <div className="bg-indigo-50 px-3 py-1.5 flex items-center justify-between border-b border-indigo-200 text-[10.5px]">
                                <span className="font-bold text-indigo-950">{n.splyType} — Nil / Exempt / Non-GST Vouchers ({nilDrillLines.length})</span>
                                {nilDrillLines.length > 0 && (
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      exportSimpleCsv(
                                        `${returnType}_Table8_${n.splyType}.csv`,
                                        ["Date", "Voucher No", "Type", "Party", "GSTIN", "Bucket", "Taxable"],
                                        nilDrillLines.map((l) => [l.postingDate, l.voucherNumber, l.voucherType, l.partyName, l.partyGstin, l.supplyBucket, l.txval])
                                      );
                                    }}
                                    className="inline-flex items-center gap-1 rounded border border-indigo-300 bg-white px-2 py-0.5 text-[10px] font-bold text-[#4c3cce]"
                                  >
                                    <Download className="h-2.5 w-2.5" /> CSV
                                  </button>
                                )}
                              </div>
                              {nilDrillLoading ? (
                                <div className="px-3 py-4 text-center text-slate-600 inline-flex items-center justify-center gap-1.5 w-full">
                                  <Loader2 className="h-3.5 w-3.5 animate-spin text-[#4c3cce]" /> Loading Nil/Exempt vouchers...
                                </div>
                              ) : nilDrillErr ? (
                                <div className="px-3 py-3 text-center text-rose-700 text-[10.5px]">{nilDrillErr}</div>
                              ) : nilDrillLines.length === 0 ? (
                                <div className="px-3 py-3 text-center text-slate-500 text-[10.5px]">No zero-GST outward vouchers found for {n.splyType}.</div>
                              ) : (
                                <div className="overflow-x-auto max-h-60">
                                  <table className="w-full text-[10.5px] text-left">
                                    <thead className="bg-slate-100 text-[9px] uppercase text-slate-600 border-b border-slate-200 sticky top-0">
                                      <tr>
                                        <th className="px-2 py-1">Date</th>
                                        <th className="px-2 py-1">Voucher No.</th>
                                        <th className="px-2 py-1">Party / GSTIN</th>
                                        <th className="px-2 py-1">Category</th>
                                        <th className="px-2 py-1 text-right">Taxable ₹</th>
                                        <th className="px-2 py-1 text-center">Action</th>
                                      </tr>
                                    </thead>
                                    <tbody className="divide-y divide-slate-100">
                                      {nilDrillLines.map((ln) => (
                                        <tr key={ln.voucherId} className="hover:bg-amber-50/50">
                                          <td className="px-2 py-1 font-mono whitespace-nowrap">{formatDateDdMmYy(ln.postingDate)}</td>
                                          <td className="px-2 py-1 font-mono font-semibold text-slate-900 whitespace-nowrap">{ln.voucherNumber}</td>
                                          <td className="px-2 py-1">
                                            <div className="max-w-[180px] truncate">{ln.partyName}</div>
                                            {ln.partyGstin && <div className="font-mono text-[9px] text-slate-500">{ln.partyGstin}</div>}
                                          </td>
                                          <td className="px-2 py-1 font-mono text-[9.5px] font-bold">{ln.supplyBucket}</td>
                                          <td className="px-2 py-1 text-right font-mono">₹{fmtInr(ln.txval)}</td>
                                          <td className="px-2 py-1 text-center">
                                            {onOpenAlterVoucher ? (
                                              <button type="button" onClick={(e) => { e.stopPropagation(); onOpenAlterVoucher(ln.voucherId); }} className="inline-flex items-center gap-0.5 rounded border border-indigo-300 bg-indigo-50 px-1.5 py-0.5 text-[9.5px] font-bold text-[#4c3cce]">
                                                <Wrench className="h-2.5 w-2.5" /> Alter
                                              </button>
                                            ) : "—"}
                                          </td>
                                        </tr>
                                      ))}
                                    </tbody>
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
                {nilRecon.length === 0 && (
                  <tr>
                    <td colSpan={9} className="px-3 py-4 text-center text-slate-500">
                      No Nil / Exempt / Non-GST outward supplies found in Books or Portal Table 8 for this period.
                    </td>
                  </tr>
                )}
              </tbody>
              {nilRecon.length > 0 && (
                <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-mono font-bold text-[10.5px]">
                  <tr>
                    <td className="px-2.5 py-1.5 font-sans">Total</td>
                    <td className="px-2.5 py-1.5 text-right">₹{fmtInr(nilRecon.reduce((s, n) => s + n.booksNil, 0))}</td>
                    <td className="px-2.5 py-1.5 text-right text-sky-800 italic">{nilSynced ? `₹${fmtInr(nilRecon.reduce((s, n) => s + n.portalNil, 0))}` : "—"}</td>
                    <td className="px-2.5 py-1.5 text-right">₹{fmtInr(nilRecon.reduce((s, n) => s + n.booksExempt, 0))}</td>
                    <td className="px-2.5 py-1.5 text-right text-sky-800 italic">{nilSynced ? `₹${fmtInr(nilRecon.reduce((s, n) => s + n.portalExempt, 0))}` : "—"}</td>
                    <td className="px-2.5 py-1.5 text-right">₹{fmtInr(nilRecon.reduce((s, n) => s + n.booksNonGst, 0))}</td>
                    <td className="px-2.5 py-1.5 text-right text-sky-800 italic">{nilSynced ? `₹${fmtInr(nilRecon.reduce((s, n) => s + n.portalNonGst, 0))}` : "—"}</td>
                    <td className="px-2.5 py-1.5 text-right">{nilSynced ? `₹${fmtInr(nilRecon.reduce((s, n) => s + n.totalDiff, 0))}` : "—"}</td>
                    <td />
                  </tr>
                </tfoot>
              )}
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
