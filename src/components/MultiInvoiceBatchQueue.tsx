"use client";

import { useMemo, useState } from "react";
import { buildSafeCsv } from "@/lib/csv-safe";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Layers,
  Loader2,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type { DetectedVoucherType, ParsedBatchInvoice } from "@/lib/multi-invoice-parser";

export interface QueuedParsedVoucher {
  invoice: ParsedBatchInvoice;
  sourceFile: File | null;
  status: "PENDING" | "OPENED" | "DONE";
}

function fmtInr(n: number): string {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const GSTIN_RX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

const TYPE_STYLES: Record<DetectedVoucherType, string> = {
  SALES: "bg-emerald-100 text-emerald-900 border-emerald-300",
  PURCHASE: "bg-indigo-100 text-indigo-900 border-indigo-300",
  CREDIT_NOTE: "bg-rose-100 text-rose-900 border-rose-300",
  DEBIT_NOTE: "bg-orange-100 text-orange-900 border-orange-300",
  JOURNAL: "bg-violet-100 text-violet-900 border-violet-300",
  PURCHASE_ORDER: "bg-cyan-100 text-cyan-900 border-cyan-300",
  PURCHASE_REQUISITION: "bg-teal-100 text-teal-900 border-teal-300",
};

/**
 * Clean, responsive (desktop table + mobile card view) Bulk Invoice Import & Verification Queue.
 * - Strictly yellow-staged: NOTHING touches accounting books until Open -> Verify -> Save.
 * - Instant DB-first + live GSTIN verification directly from each row.
 * - Highlights missing Bill No., duplicates, company mismatch, and zero amounts prominently.
 */
export function MultiInvoiceBatchQueue({
  tenantId,
  queue,
  busy,
  notes,
  onUploadFiles,
  onUpdateItem,
  onRemoveItem,
  onMarkDone,
  onOpenInStudio,
  onClearQueue,
  onClose,
}: {
  tenantId?: string;
  queue: QueuedParsedVoucher[];
  busy: boolean;
  notes: string[];
  onUploadFiles: (files: File[]) => void;
  onUpdateItem: (id: string, patch: Partial<ParsedBatchInvoice>) => void;
  onRemoveItem: (id: string) => void;
  onMarkDone: (id: string) => void;
  onOpenInStudio: (entry: QueuedParsedVoucher) => void;
  onClearQueue: () => void;
  onClose: () => void;
}) {
  const [typeFilter, setTypeFilter] = useState<"ALL" | DetectedVoucherType | "NEEDS_FIX">("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [verifyingId, setVerifyingId] = useState<string | null>(null);
  const [verifiedMap, setVerifiedMap] = useState<Record<string, { ok: boolean; label: string }>>({});

  const stats = useMemo(() => {
    const byType: Record<string, number> = {
      ALL: queue.length,
      SALES: 0,
      PURCHASE: 0,
      CREDIT_NOTE: 0,
      DEBIT_NOTE: 0,
      JOURNAL: 0,
      PURCHASE_ORDER: 0,
      PURCHASE_REQUISITION: 0,
      NEEDS_FIX: 0,
    };
    let totalTaxable = 0;
    let totalGst = 0;
    let totalGrand = 0;
    let dupCount = 0;
    let doneCount = 0;
    let missingInvNo = 0;

    for (const q of queue) {
      const inv = q.invoice;
      byType[inv.voucherType] = (byType[inv.voucherType] || 0) + 1;
      totalTaxable += Number(inv.taxableAmount || 0);
      totalGst += Number(inv.gstAmount || 0);
      totalGrand += Number(inv.grandTotal || 0);
      if (inv.isDuplicate) dupCount += 1;
      if (q.status === "DONE") doneCount += 1;
      const needsInvNo = !inv.invoiceNo?.trim();
      if (needsInvNo) missingInvNo += 1;
      if (
        needsInvNo ||
        inv.grandTotal <= 0 ||
        inv.isDuplicate ||
        inv.entityMatch?.ownershipMismatch ||
        !inv.partyName?.trim()
      ) {
        byType.NEEDS_FIX += 1;
      }
    }
    return { byType, totalTaxable, totalGst, totalGrand, dupCount, doneCount, missingInvNo };
  }, [queue]);

  const filtered = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return queue.filter((entry) => {
      const inv = entry.invoice;
      if (typeFilter === "NEEDS_FIX") {
        const hasIssue =
          !inv.invoiceNo?.trim() ||
          inv.grandTotal <= 0 ||
          inv.isDuplicate ||
          inv.entityMatch?.ownershipMismatch ||
          !inv.partyName?.trim();
        if (!hasIssue) return false;
      } else if (typeFilter !== "ALL" && inv.voucherType !== typeFilter) {
        return false;
      }
      if (!q) return true;
      return (
        (inv.invoiceNo || "").toLowerCase().includes(q) ||
        (inv.partyName || "").toLowerCase().includes(q) ||
        (inv.partyGstin || "").toLowerCase().includes(q) ||
        (inv.sourceFileName || "").toLowerCase().includes(q)
      );
    });
  }, [queue, typeFilter, searchQuery]);

  const pendingEntries = queue.filter((q) => q.status !== "DONE");
  const nextPending = pendingEntries[0] || null;

  async function handleVerifyRowGstin(inv: ParsedBatchInvoice) {
    const clean = (inv.partyGstin || "").trim().toUpperCase();
    if (!GSTIN_RX.test(clean)) {
      setVerifiedMap((prev) => ({ ...prev, [inv.id]: { ok: false, label: "Invalid 15-char GSTIN" } }));
      return;
    }
    setVerifyingId(inv.id);
    try {
      // Task 7: Strict GSTIN-first lookup in DB before hitting external GST API
      if (tenantId) {
        const dbRes = await fetch(`/api/accounting/parties?tenantId=${encodeURIComponent(tenantId)}&search=${encodeURIComponent(clean)}`);
        if (dbRes.ok) {
          const dbJson = (await dbRes.json().catch(() => ({}))) as {
            parties?: Array<{ id: string; name: string; gstin?: string | null }>;
          };
          const exactDbParty = (dbJson.parties || []).find(
            (p) => (p.gstin || "").trim().toUpperCase() === clean
          );
          if (exactDbParty) {
            onUpdateItem(inv.id, {
              partyName: exactDbParty.name,
              partyGstin: clean,
              partyVerification: {
                status: "VERIFIED_GSTIN_DB",
                matchedPartyId: exactDbParty.id,
                matchedPartyName: exactDbParty.name,
                matchedPartyGstin: clean,
                note: `Existing party matched by GSTIN: ${exactDbParty.name}`,
              },
            });
            setVerifiedMap((prev) => ({ ...prev, [inv.id]: { ok: true, label: "Matched in DB ✓" } }));
            return;
          }
        }
      }
      const tq = tenantId ? `&tenantId=${encodeURIComponent(tenantId)}` : "";
      const res = await fetch(`/api/gst/lookup?gstin=${encodeURIComponent(clean)}${tq}`);
      const j = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        tradeName?: string;
        legalName?: string;
        source?: string;
        error?: string;
      };
      if (res.ok && j.ok) {
        const resolvedName = (j.tradeName || j.legalName || "").trim();
        if (resolvedName) {
          onUpdateItem(inv.id, { partyName: resolvedName, partyGstin: clean });
        }
        const tag =
          j.source === "DB_CACHE" || j.source === "DB_ENTITY_CACHE"
            ? "Verified (DB Cache)"
            : "Verified (GST API)";
        setVerifiedMap((prev) => ({ ...prev, [inv.id]: { ok: true, label: tag } }));
      } else {
        setVerifiedMap((prev) => ({
          ...prev,
          [inv.id]: { ok: false, label: j.error || "Not found on GST" },
        }));
      }
    } catch {
      setVerifiedMap((prev) => ({ ...prev, [inv.id]: { ok: false, label: "Lookup failed" } }));
    } finally {
      setVerifyingId(null);
    }
  }

  function handleExportCsv() {
    if (queue.length === 0) return;
    const header = [
      "Status",
      "Source File",
      "Pages",
      "Voucher Type",
      "Bill No",
      "Date",
      "Party Name",
      "GSTIN",
      "Taxable",
      "GST",
      "Grand Total",
      "Confidence %",
      "Duplicate",
      "Flags",
    ];
    const rows = queue.map((e) => {
      const inv = e.invoice;
      return [
        e.status,
        inv.sourceFileName || "",
        inv.pageRange || "",
        inv.voucherType,
        inv.invoiceNo || "",
        inv.invoiceDate || "",
        inv.partyName || "",
        inv.partyGstin || "",
        Number(inv.taxableAmount || 0).toFixed(2),
        Number(inv.gstAmount || 0).toFixed(2),
        Number(inv.grandTotal || 0).toFixed(2),
        inv.confidencePct,
        inv.isDuplicate ? "YES" : "NO",
        (inv.gstComplianceFlags || []).join(" | "),
      ];
    });
    const blob = new Blob([buildSafeCsv(header, rows)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const istDate = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
    a.download = `bulk-import-staging-${istDate}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function handleApproveAllClean() {
    for (const entry of queue) {
      const inv = entry.invoice;
      if (
        entry.status !== "DONE" &&
        inv.invoiceNo?.trim() &&
        inv.partyName?.trim() &&
        inv.grandTotal > 0 &&
        !inv.isDuplicate &&
        !inv.entityMatch?.ownershipMismatch &&
        inv.confidencePct >= 80
      ) {
        onMarkDone(inv.id);
      }
    }
  }

  return (
    <section className="rounded-2xl border border-amber-300 bg-white shadow-lg overflow-hidden">
      {/* Clean Top Header Bar */}
      <div className="px-4 py-3 bg-gradient-to-r from-amber-50 via-amber-100/70 to-indigo-50 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2.5">
        <div className="space-y-0.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm font-extrabold text-slate-900">
            <span className="inline-flex h-7 w-7 items-center justify-center rounded-lg bg-amber-400/90 text-slate-950 shrink-0">
              <Layers className="h-4 w-4" />
            </span>
            <span>Bulk Invoice Import &amp; Verification Queue</span>
            <span className="rounded-full bg-amber-200/90 border border-amber-400 px-2 py-0.5 font-mono text-[10px] font-bold text-amber-950">
              YELLOW STAGING • {pendingEntries.length}/{queue.length} Pending
            </span>
          </div>
          <p className="text-[11px] text-slate-600">
            Universal Draft Queue for Purchase, Sales, Journal, Debit/Credit Notes, PO, PR &amp; handwritten bills (PDF/JPG/PNG/XLSX/CSV). Nothing hits SQL books until you Open, Verify &amp; Save — every confirmation trains ML automatically.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
          <label
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold shadow-sm transition ${
              busy
                ? "bg-slate-400 text-white cursor-wait"
                : "bg-[#4c3cce] hover:bg-[#3f31b8] text-white"
            }`}
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            {busy ? "Splitting & Parsing..." : "Upload Bills"}
            <input
              type="file"
              multiple
              accept=".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.xlsm,.xls,.csv,.tsv"
              disabled={busy}
              className="hidden"
              onChange={(e) => {
                const list = Array.from(e.target.files ?? []);
                if (list.length > 0) onUploadFiles(list);
                e.currentTarget.value = "";
              }}
            />
          </label>
          {nextPending && (
            <button
              type="button"
              onClick={() => onOpenInStudio(nextPending)}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 py-1.5 text-xs font-bold"
              title="Open next unverified invoice directly inside Studio"
            >
              Next <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}
          {queue.length > 0 && (
            <>
              <button
                type="button"
                onClick={handleExportCsv}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                title="Download staging table CSV"
              >
                <Download className="h-3.5 w-3.5" /> CSV
              </button>
              <button
                type="button"
                onClick={onClearQueue}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300"
              >
                Clear
              </button>
            </>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white p-1.5 text-slate-700 hover:bg-slate-100"
            aria-label="Hide batch queue"
            title="Hide Queue"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* KPI Summary Strip */}
      {queue.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 px-4 py-2.5 bg-slate-50 border-b border-slate-200 text-[11px]">
          <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
            <div className="text-[9.5px] font-bold uppercase text-slate-500">Total Bills</div>
            <div className="font-mono font-extrabold text-sm text-slate-900">{queue.length}</div>
          </div>
          <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-2.5 py-1.5">
            <div className="text-[9.5px] font-bold uppercase text-emerald-700">Verified</div>
            <div className="font-mono font-extrabold text-sm text-emerald-900">{stats.doneCount}</div>
          </div>
          <div className={`rounded-lg border px-2.5 py-1.5 ${stats.missingInvNo > 0 ? "border-rose-300 bg-rose-50" : "border-slate-200 bg-white"}`}>
            <div className={`text-[9.5px] font-bold uppercase ${stats.missingInvNo > 0 ? "text-rose-700" : "text-slate-500"}`}>
              Missing Bill No.
            </div>
            <div className={`font-mono font-extrabold text-sm ${stats.missingInvNo > 0 ? "text-rose-900" : "text-slate-900"}`}>
              {stats.missingInvNo}
            </div>
          </div>
          <div className={`rounded-lg border px-2.5 py-1.5 ${stats.dupCount > 0 ? "border-orange-300 bg-orange-50" : "border-slate-200 bg-white"}`}>
            <div className={`text-[9.5px] font-bold uppercase ${stats.dupCount > 0 ? "text-orange-700" : "text-slate-500"}`}>
              Duplicates
            </div>
            <div className={`font-mono font-extrabold text-sm ${stats.dupCount > 0 ? "text-orange-900" : "text-slate-900"}`}>
              {stats.dupCount}
            </div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
            <div className="text-[9.5px] font-bold uppercase text-slate-500">Taxable + GST</div>
            <div className="font-mono font-bold text-xs text-slate-900 truncate">
              ₹{fmtInr(stats.totalTaxable)} <span className="text-indigo-700">(+₹{fmtInr(stats.totalGst)})</span>
            </div>
          </div>
          <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 px-2.5 py-1.5">
            <div className="text-[9.5px] font-bold uppercase text-indigo-700">Batch Grand Total</div>
            <div className="font-mono font-extrabold text-sm text-indigo-950 truncate">₹{fmtInr(stats.totalGrand)}</div>
          </div>
        </div>
      )}

      {/* Filter Pills + Search + Bulk Approve */}
      <div className="px-4 py-2 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap gap-1">
          {(["ALL", "NEEDS_FIX", "PURCHASE", "SALES", "CREDIT_NOTE", "DEBIT_NOTE", "JOURNAL", "PURCHASE_ORDER", "PURCHASE_REQUISITION"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTypeFilter(t)}
              className={`rounded-full border px-2.5 py-0.5 font-bold transition ${
                typeFilter === t
                  ? t === "NEEDS_FIX"
                    ? "bg-rose-700 text-white border-rose-700"
                    : "bg-slate-900 text-white border-slate-900"
                  : t === "NEEDS_FIX" && stats.byType.NEEDS_FIX > 0
                    ? "bg-rose-50 text-rose-800 border-rose-300 hover:bg-rose-100"
                    : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"
              }`}
            >
              {t === "NEEDS_FIX" ? "Needs Fix" : t.replace("_", " ")} ({stats.byType[t] || 0})
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {queue.length > 0 && (
            <>
              <div className="relative">
                <Search className="h-3 w-3 absolute left-2 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search bill no, party, GSTIN..."
                  className="rounded-lg border border-slate-300 bg-slate-50 pl-6 pr-2.5 py-1 text-[11px] w-44 sm:w-52 focus:bg-white focus:border-[#4c3cce] focus:outline-none"
                />
              </div>
              <button
                type="button"
                onClick={handleApproveAllClean}
                className="rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1 text-[10.5px] font-bold text-emerald-900"
                title="Mark all high-confidence (≥80%), non-duplicate rows with Bill No. & Party as reviewed"
              >
                Approve Clean ✓
              </button>
            </>
          )}
        </div>
      </div>

      {notes.length > 0 && (
        <div className="px-4 py-1.5 bg-amber-50/70 border-b border-amber-100 text-[10.5px] text-amber-950 font-medium">
          {notes.slice(0, 2).join(" • ")}
        </div>
      )}

      {/* Empty State */}
      {filtered.length === 0 ? (
        <div className="p-8 text-center space-y-2 text-xs text-slate-600 bg-white">
          <div className="flex justify-center gap-3 text-slate-400">
            <FileText className="h-6 w-6" />
            <ImageIcon className="h-6 w-6" />
            <FileSpreadsheet className="h-6 w-6" />
          </div>
          <div className="font-semibold text-slate-800">
            {queue.length === 0
              ? "Drop or upload a multi-invoice PDF, handwritten JPG/PNG bill photos, or Excel (.xlsx/.csv) register."
              : "No invoices match your active filter or search."}
          </div>
          <p className="text-[11px] text-slate-500">
            Auto-detects Bill No., Date, Party, GSTIN (DB-first verify), Items, HSN, GST%, Vehicle No. &amp; duplicates across standard ERP templates, PDF invoices, spreadsheets &amp; scanned bills.
          </p>
        </div>
      ) : (
        <>
          {/* Mobile Card Layout (< md) */}
          <div className="md:hidden divide-y divide-slate-200 bg-white">
            {filtered.map((entry) => {
              const inv = entry.invoice;
              const isDone = entry.status === "DONE";
              const vState = verifiedMap[inv.id];
              const missingNo = !inv.invoiceNo?.trim();
              return (
                <div
                  key={inv.id}
                  className={`p-3.5 space-y-2.5 ${
                    isDone ? "bg-emerald-50/50" : inv.isDuplicate ? "bg-rose-50/50" : "bg-white"
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[11px] font-bold text-slate-900 truncate">{inv.sourceFileName}</div>
                      <div className="text-[10px] font-mono text-slate-500">
                        {inv.pageRange} • {inv.items.length} item{inv.items.length === 1 ? "" : "s"} • Conf {inv.confidencePct}%
                      </div>
                    </div>
                    <select
                      value={inv.voucherType}
                      onChange={(e) => onUpdateItem(inv.id, { voucherType: e.target.value as DetectedVoucherType })}
                      className={`rounded border px-1.5 py-1 text-[10px] font-bold shrink-0 ${TYPE_STYLES[inv.voucherType]}`}
                    >
                      <option value="SALES">SALES</option>
                      <option value="PURCHASE">PURCHASE</option>
                      <option value="CREDIT_NOTE">CREDIT NOTE</option>
                      <option value="DEBIT_NOTE">DEBIT NOTE</option>
                      <option value="JOURNAL">JOURNAL</option>
                      <option value="PURCHASE_ORDER">PURCHASE ORDER</option>
                      <option value="PURCHASE_REQUISITION">PURCHASE REQ</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className="text-[9.5px] font-bold text-slate-500">Bill No. *</label>
                      <input
                        type="text"
                        value={inv.invoiceNo}
                        onChange={(e) => onUpdateItem(inv.id, { invoiceNo: e.target.value })}
                        placeholder="Enter Bill No"
                        className={`w-full rounded border px-2 py-1 font-mono text-xs ${
                          missingNo ? "border-rose-400 bg-rose-50" : "border-slate-300 bg-white"
                        }`}
                      />
                    </div>
                    <div>
                      <label className="text-[9.5px] font-bold text-slate-500">Date</label>
                      <input
                        type="date"
                        value={inv.invoiceDate}
                        onChange={(e) => onUpdateItem(inv.id, { invoiceDate: e.target.value })}
                        className="w-full rounded border border-slate-300 px-2 py-1 font-mono text-xs bg-white"
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <input
                      type="text"
                      value={inv.partyName}
                      onChange={(e) => onUpdateItem(inv.id, { partyName: e.target.value })}
                      placeholder="Party Name"
                      className="w-full rounded border border-slate-300 px-2 py-1 text-xs font-semibold bg-white"
                    />
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={inv.partyGstin}
                        onChange={(e) => onUpdateItem(inv.id, { partyGstin: e.target.value.toUpperCase() })}
                        placeholder="GSTIN (optional for B2C)"
                        maxLength={15}
                        className="flex-1 rounded border border-slate-300 px-2 py-1 font-mono text-[11px] uppercase bg-white"
                      />
                      <button
                        type="button"
                        disabled={verifyingId === inv.id || !inv.partyGstin}
                        onClick={() => void handleVerifyRowGstin(inv)}
                        className="inline-flex items-center gap-1 rounded border border-indigo-300 bg-indigo-50 px-2 py-1 text-[10px] font-bold text-[#4c3cce] disabled:opacity-40"
                      >
                        <ShieldCheck className="h-3 w-3" /> {verifyingId === inv.id ? "..." : "Verify"}
                      </button>
                    </div>
                    {vState && (
                      <div className={`text-[10px] font-semibold ${vState.ok ? "text-emerald-700" : "text-rose-700"}`}>
                        {vState.label}
                      </div>
                    )}
                  </div>

                  <div className="flex items-center justify-between text-xs pt-1 border-t border-slate-100">
                    <div className="font-mono">
                      <span className="text-slate-500">Taxable ₹{fmtInr(inv.taxableAmount)}</span>
                      <span className="text-indigo-700 ml-1.5">+GST ₹{fmtInr(inv.gstAmount)}</span>
                    </div>
                    <div className="font-mono font-black text-slate-900">₹{fmtInr(inv.grandTotal)}</div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    {isDone ? (
                      <span className="inline-flex items-center gap-1 rounded bg-emerald-100 text-emerald-900 px-2 py-1 text-[11px] font-bold">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Verified
                      </span>
                    ) : (
                      <div className="flex gap-1.5">
                        <button
                          type="button"
                          onClick={() => onOpenInStudio(entry)}
                          className="rounded-lg bg-[#4c3cce] text-white px-3 py-1.5 text-[11px] font-bold"
                        >
                          Open &amp; Verify
                        </button>
                        <button
                          type="button"
                          onClick={() => onMarkDone(inv.id)}
                          className="rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-900 px-2.5 py-1.5 text-[11px] font-bold"
                        >
                          OK ✓
                        </button>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => onRemoveItem(inv.id)}
                      className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:text-rose-600"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Crisp Desktop Table Layout (≥ md) */}
          <div className="hidden md:block overflow-x-auto bg-white">
            <table className="w-full text-[11px] text-left">
              <thead className="bg-slate-100 text-slate-700 border-b border-slate-200 uppercase text-[9.5px] tracking-wide">
                <tr>
                  <th className="px-3 py-2 font-bold">Source</th>
                  <th className="px-2 py-2 font-bold">Type</th>
                  <th className="px-2 py-2 font-bold">Bill No. *</th>
                  <th className="px-2 py-2 font-bold">Date</th>
                  <th className="px-2 py-2 font-bold min-w-[205px]">Party Name &amp; GSTIN Verify</th>
                  <th className="px-2 py-2 font-bold text-right">Taxable ₹</th>
                  <th className="px-2 py-2 font-bold text-right">GST ₹</th>
                  <th className="px-2 py-2 font-bold text-right">Total ₹</th>
                  <th className="px-2 py-2 font-bold">Checks</th>
                  <th className="px-3 py-2 font-bold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filtered.map((entry) => {
                  const inv = entry.invoice;
                  const isDone = entry.status === "DONE";
                  const missingNo = !inv.invoiceNo?.trim();
                  const vState = verifiedMap[inv.id];
                  return (
                    <tr
                      key={inv.id}
                      className={
                        isDone
                          ? "bg-emerald-50/45"
                          : inv.isDuplicate
                            ? "bg-rose-50/60"
                            : missingNo || inv.entityMatch?.ownershipMismatch
                              ? "bg-amber-50/55 hover:bg-amber-100/40"
                              : "hover:bg-slate-50"
                      }
                    >
                      <td className="px-3 py-2 max-w-[140px]">
                        <div className="font-semibold text-slate-900 truncate" title={inv.sourceFileName}>
                          {inv.sourceFileName}
                        </div>
                        <div className="flex items-center gap-1 text-[10px] font-mono text-slate-500">
                          <span>{inv.pageRange}</span>
                          <span>• {inv.items.length} itm</span>
                          {inv.isHandwrittenOrScanned && (
                            <span className="rounded bg-amber-200 px-1 text-amber-950 font-bold text-[9px]">OCR</span>
                          )}
                        </div>
                      </td>
                      <td className="px-2 py-2">
                        <select
                          value={inv.voucherType}
                          onChange={(e) => onUpdateItem(inv.id, { voucherType: e.target.value as DetectedVoucherType })}
                          className={`rounded border px-1.5 py-1 text-[10px] font-bold ${TYPE_STYLES[inv.voucherType]}`}
                        >
                          <option value="SALES">SALES</option>
                          <option value="PURCHASE">PURCHASE</option>
                          <option value="CREDIT_NOTE">CN</option>
                          <option value="DEBIT_NOTE">DN</option>
                          <option value="JOURNAL">JRNL</option>
                          <option value="PURCHASE_ORDER">PO</option>
                          <option value="PURCHASE_REQUISITION">PR</option>
                        </select>
                      </td>
                      <td className="px-2 py-2">
                        <input
                          type="text"
                          value={inv.invoiceNo}
                          onChange={(e) => onUpdateItem(inv.id, { invoiceNo: e.target.value })}
                          placeholder="Missing!"
                          className={`w-28 rounded border px-1.5 py-1 font-mono text-[10.5px] font-semibold ${
                            missingNo
                              ? "border-rose-400 bg-rose-50 text-rose-900 placeholder:text-rose-500"
                              : "border-slate-300 bg-white text-slate-900"
                          }`}
                        />
                      </td>
                      <td className="px-2 py-2">
                        <input
                          type="date"
                          value={inv.invoiceDate}
                          onChange={(e) => onUpdateItem(inv.id, { invoiceDate: e.target.value })}
                          className="rounded border border-slate-300 px-1.5 py-1 font-mono text-[10px] bg-white"
                        />
                      </td>
                      <td className="px-2 py-2 space-y-1">
                        <input
                          type="text"
                          value={inv.partyName}
                          onChange={(e) => onUpdateItem(inv.id, { partyName: e.target.value })}
                          placeholder="Party Name"
                          className={`w-full rounded border px-1.5 py-0.5 text-[11px] font-semibold ${
                            !inv.partyName?.trim() ? "border-rose-400 bg-rose-50" : "border-slate-300 bg-white"
                          }`}
                        />
                        <div className="flex gap-1 items-center">
                          <input
                            type="text"
                            value={inv.partyGstin}
                            onChange={(e) => onUpdateItem(inv.id, { partyGstin: e.target.value.toUpperCase() })}
                            placeholder="GSTIN (B2C optional)"
                            maxLength={15}
                            className="flex-1 rounded border border-slate-200 px-1.5 py-0.5 text-[10px] font-mono uppercase bg-white"
                          />
                          <button
                            type="button"
                            disabled={verifyingId === inv.id || !inv.partyGstin}
                            onClick={() => void handleVerifyRowGstin(inv)}
                            className="inline-flex items-center gap-0.5 rounded border border-indigo-300 bg-indigo-50 px-1.5 py-0.5 text-[9.5px] font-bold text-[#4c3cce] hover:bg-indigo-100 disabled:opacity-40 shrink-0"
                            title="Verify GSTIN (DB Cache first -> GST Portal API)"
                          >
                            <ShieldCheck className="h-2.5 w-2.5" />
                            {verifyingId === inv.id ? "..." : "Verify"}
                          </button>
                        </div>
                        {vState && (
                          <div className={`text-[9.5px] font-bold ${vState.ok ? "text-emerald-700" : "text-rose-700"}`}>
                            {vState.label}
                          </div>
                        )}
                      </td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                        {fmtInr(inv.taxableAmount)}
                      </td>
                      <td className="px-2 py-2 text-right font-mono tabular-nums whitespace-nowrap text-indigo-800">
                        {fmtInr(inv.gstAmount)}
                      </td>
                      <td className={`px-2 py-2 text-right font-mono font-bold tabular-nums whitespace-nowrap ${inv.grandTotal <= 0 ? "text-rose-700" : "text-slate-900"}`}>
                        {fmtInr(inv.grandTotal)}
                      </td>
                      <td className="px-2 py-2 max-w-[185px]">
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap gap-1">
                            <span
                              className={`inline-block rounded px-1.5 py-0.5 text-[9px] font-mono font-bold ${
                                inv.confidencePct >= 80
                                  ? "bg-emerald-100 text-emerald-900"
                                  : inv.confidencePct >= 60
                                    ? "bg-amber-200 text-amber-950"
                                    : "bg-rose-100 text-rose-900"
                              }`}
                            >
                              {inv.confidencePct}%
                            </span>
                            {inv.isDuplicate && (
                              <span className="inline-block rounded bg-rose-600 text-white px-1.5 py-0.5 text-[9px] font-bold">
                                DUP
                              </span>
                            )}
                            {inv.archiveId && (
                              <span className="inline-block rounded bg-indigo-100 text-indigo-900 px-1.5 py-0.5 text-[9px] font-mono font-semibold" title="Saved in VPS Vault & auto-attaches on Save">
                                VPS PDF
                              </span>
                            )}
                            {inv.docCategory && inv.docCategory !== "TAX_INVOICE" && inv.docCategory !== "CREDIT_DEBIT_NOTE" && (
                              <span className="inline-block rounded bg-purple-100 text-purple-900 border border-purple-200 px-1.5 py-0.5 text-[9px] font-bold">
                                {inv.docCategory.replace(/_/g, " ")}
                              </span>
                            )}
                            {inv.partyVerification && (
                              inv.partyVerification.status === "CREATE_NEW_PARTY" || inv.partyVerification.status === "UNVERIFIED_NO_GSTIN" ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenInStudio(entry)}
                                  className="inline-block rounded px-1.5 py-0.5 text-[9px] font-bold bg-amber-100 text-amber-900 border border-amber-300 hover:bg-amber-200 cursor-pointer"
                                  title="Open in Studio to quick-create this Party"
                                >
                                  {inv.partyVerification.status === "CREATE_NEW_PARTY" ? "+ Create Party →" : "No GSTIN — Verify"}
                                </button>
                              ) : (
                                <span
                                  className={`inline-block rounded px-1.5 py-0.5 text-[9px] font-bold ${
                                    inv.partyVerification.status === "INVALID_GSTIN"
                                      ? "bg-rose-100 text-rose-900"
                                      : "bg-emerald-100 text-emerald-900"
                                  }`}
                                  title={inv.partyVerification.note || inv.partyVerification.status}
                                >
                                  {inv.partyVerification.status === "VERIFIED_GSTIN_DB"
                                    ? "Party: GST DB ✓"
                                    : inv.partyVerification.status === "VERIFIED_PARTY_NAME_DB"
                                      ? "Party: Name DB ✓"
                                      : inv.partyVerification.status === "VERIFIED_GSTIN_API" || inv.partyVerification.status === "VERIFIED_GSTIN_CACHE"
                                        ? "Party: GST Verified"
                                        : "Bad GSTIN!"}
                                </span>
                              )
                            )}
                            {inv.itemVerificationPlan && inv.itemVerificationPlan.length > 0 && (() => {
                              const matched = inv.itemVerificationPlan.filter((it) => it.matchedMasterItemId).length;
                              const total = inv.itemVerificationPlan.length;
                              const toCreate = total - matched;
                              return toCreate > 0 ? (
                                <button
                                  type="button"
                                  onClick={() => onOpenInStudio(entry)}
                                  className="inline-block rounded px-1.5 py-0.5 text-[9px] font-mono font-bold bg-sky-100 text-sky-900 border border-sky-300 hover:bg-sky-200 cursor-pointer"
                                  title={`${matched} matched in DB, ${toCreate} new item(s) — click to open Studio & create`}
                                >
                                  Items {matched}/{total} (+{toCreate}) →
                                </button>
                              ) : (
                                <span
                                  className="inline-block rounded px-1.5 py-0.5 text-[9px] font-mono font-bold bg-emerald-100 text-emerald-900"
                                  title={`${matched} matched in DB`}
                                >
                                  Items {matched}/{total}
                                </span>
                              );
                            })()}
                            {inv.gstinStateCheck?.supplierTaxMismatch && (
                              <span
                                className="inline-block rounded bg-rose-100 text-rose-900 border border-rose-300 px-1.5 py-0.5 text-[9px] font-bold"
                                title={inv.gstinStateCheck.note}
                              >
                                IGST/CGST Mismatch
                              </span>
                            )}
                          </div>
                          {inv.entityMatch && (
                            <div
                              className={`rounded px-1.5 py-0.5 text-[9px] font-bold leading-tight ${
                                inv.entityMatch.ownershipMismatch
                                  ? "bg-rose-100 text-rose-900 border border-rose-300"
                                  : "bg-sky-100 text-sky-900 border border-sky-200"
                              }`}
                            >
                              {inv.entityMatch.ownershipMismatch
                                ? `Switch -> ${inv.entityMatch.matchedEntityName}`
                                : `Matched: ${inv.entityMatch.role === "ISSUER_SELLER" ? "SALES" : "PURCHASE"}`}
                            </div>
                          )}
                          {inv.gstComplianceFlags.slice(0, 1).map((fl) => (
                            <div key={fl} className="flex items-start gap-1 text-[9px] text-amber-900 leading-tight">
                              <AlertTriangle className="h-2.5 w-2.5 shrink-0 mt-0.5 text-amber-700" />
                              <span className="line-clamp-2">{fl}</span>
                            </div>
                          ))}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          {isDone ? (
                            <span className="inline-flex items-center gap-1 rounded bg-emerald-100 text-emerald-900 px-2 py-1 text-[10px] font-bold">
                              <CheckCircle2 className="h-3 w-3" /> Verified
                            </span>
                          ) : (
                            <>
                              <button
                                type="button"
                                onClick={() => onOpenInStudio(entry)}
                                className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] text-white px-2.5 py-1 text-[10px] font-bold"
                                title="Open inside Studio to verify items, GST & Save"
                              >
                                Open
                              </button>
                              <button
                                type="button"
                                onClick={() => onMarkDone(inv.id)}
                                className="rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 px-2 py-1 text-[10px] font-bold"
                                title="Mark OK"
                              >
                                ✓
                              </button>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => onRemoveItem(inv.id)}
                            className="rounded-lg border border-slate-200 p-1 text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                            title="Remove"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
