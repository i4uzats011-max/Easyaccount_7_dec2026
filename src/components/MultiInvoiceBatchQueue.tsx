"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  Image as ImageIcon,
  Layers,
  Loader2,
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

const TYPE_STYLES: Record<DetectedVoucherType, string> = {
  SALES: "bg-emerald-100 text-emerald-900 border-emerald-300",
  PURCHASE: "bg-indigo-100 text-indigo-900 border-indigo-300",
  CREDIT_NOTE: "bg-rose-100 text-rose-900 border-rose-300",
  DEBIT_NOTE: "bg-orange-100 text-orange-900 border-orange-300",
  JOURNAL: "bg-violet-100 text-violet-900 border-violet-300",
};

export function MultiInvoiceBatchQueue({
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
  const [typeFilter, setTypeFilter] = useState<"ALL" | DetectedVoucherType>("ALL");

  const counts = useMemo(() => {
    const map: Record<string, number> = { ALL: queue.length, SALES: 0, PURCHASE: 0, CREDIT_NOTE: 0, DEBIT_NOTE: 0, JOURNAL: 0 };
    for (const q of queue) map[q.invoice.voucherType] = (map[q.invoice.voucherType] || 0) + 1;
    return map;
  }, [queue]);

  const filtered = useMemo(
    () => (typeFilter === "ALL" ? queue : queue.filter((q) => q.invoice.voucherType === typeFilter)),
    [queue, typeFilter]
  );

  const pendingCount = queue.filter((q) => q.status !== "DONE").length;

  return (
    <section className="rounded-2xl border-2 border-amber-400 bg-amber-50/90 shadow-md overflow-hidden">
      {/* Header */}
      <div className="px-4 py-3 bg-amber-100 border-b border-amber-300 flex flex-wrap items-center justify-between gap-2">
        <div className="space-y-0.5 min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs font-extrabold text-amber-950">
            <Layers className="h-4 w-4 text-amber-800" />
            <span>Unified Multi-Invoice Verification Queue (YELLOW DRAFT STAGING)</span>
            <span className="rounded-full bg-amber-300/80 border border-amber-500 px-2 py-0.5 font-mono text-[10px]">
              {pendingCount} Pending / {queue.length} Total
            </span>
          </div>
          <p className="text-[11px] text-amber-900">
            Upload 1 multi-invoice PDF, multiple handwritten bill photos (JPG/PNG), or Excel (.xlsx/.csv). Every invoice is split cleanly into its own row — NOTHING hits actual books until you Open, Verify &amp; Save.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <label
            className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold shadow-sm transition ${
              busy
                ? "bg-slate-400 text-white cursor-wait"
                : "bg-[#4c3cce] hover:bg-[#3f31b8] text-white"
            }`}
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Upload className="h-3.5 w-3.5" />}
            {busy ? "Parsing & Splitting..." : "Upload PDF / Photos / Excel"}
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
          {queue.length > 0 && (
            <button
              type="button"
              onClick={onClearQueue}
              className="rounded-lg border border-amber-400 bg-white px-2.5 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-200/60"
            >
              Clear
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-amber-400 bg-white p-1.5 text-amber-950 hover:bg-amber-200/60"
            title="Hide Queue"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Filter & Parse Notes */}
      <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap gap-1.5">
          {(["ALL", "SALES", "PURCHASE", "CREDIT_NOTE", "DEBIT_NOTE", "JOURNAL"] as const).map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setTypeFilter(t)}
              className={`rounded-full border px-2.5 py-0.5 font-bold transition ${
                typeFilter === t
                  ? "bg-amber-900 text-white border-amber-900"
                  : "bg-white text-amber-950 border-amber-300 hover:bg-amber-100"
              }`}
            >
              {t.replace("_", " ")} ({counts[t] || 0})
            </button>
          ))}
        </div>
        {notes.length > 0 && (
          <div className="text-[10px] text-amber-900 font-medium truncate max-w-xl" title={notes.join(" | ")}>
            {notes[0]}
          </div>
        )}
      </div>

      {/* Unified Queue Table */}
      <div className="overflow-x-auto bg-white">
        {filtered.length === 0 ? (
          <div className="p-8 text-center space-y-2 text-xs text-slate-600">
            <div className="flex justify-center gap-3 text-slate-400">
              <FileText className="h-6 w-6" />
              <ImageIcon className="h-6 w-6" />
              <FileSpreadsheet className="h-6 w-6" />
            </div>
            <div className="font-semibold text-slate-800">
              {queue.length === 0
                ? "No uploaded invoices queued yet. Upload a multi-invoice PDF, handwritten JPG/PNG photos, or Excel (.xlsx/.csv) file above."
                : "No vouchers match the selected type filter."}
            </div>
            <p className="text-[11px] text-slate-500">
              Supports myBillBook, Tally, BUSY, Marg, Zoho, Vyapar, custom Excel sales registers, multi-page PDFs &amp; scanned/handwritten billbooks.
            </p>
          </div>
        ) : (
          <table className="w-full text-[11px] text-left">
            <thead className="bg-amber-100/70 text-amber-950 border-b border-amber-200 uppercase text-[10px]">
              <tr>
                <th className="px-2.5 py-2 font-bold">Source / Page</th>
                <th className="px-2.5 py-2 font-bold">Voucher Type</th>
                <th className="px-2.5 py-2 font-bold">Bill No.</th>
                <th className="px-2.5 py-2 font-bold">Date</th>
                <th className="px-2.5 py-2 font-bold min-w-[170px]">Party Name &amp; GSTIN</th>
                <th className="px-2.5 py-2 font-bold text-right">Taxable ₹</th>
                <th className="px-2.5 py-2 font-bold text-right">GST ₹</th>
                <th className="px-2.5 py-2 font-bold text-right">Total ₹</th>
                <th className="px-2.5 py-2 font-bold">Checks / Flags</th>
                <th className="px-2.5 py-2 font-bold text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-amber-100">
              {filtered.map((entry) => {
                const inv = entry.invoice;
                const isDone = entry.status === "DONE";
                return (
                  <tr
                    key={inv.id}
                    className={
                      isDone
                        ? "bg-emerald-50/60"
                        : inv.isDuplicate
                          ? "bg-rose-50/70"
                          : "bg-amber-50/35 hover:bg-amber-100/40"
                    }
                  >
                    <td className="px-2.5 py-2 max-w-[150px]">
                      <div className="font-semibold text-slate-900 truncate" title={inv.sourceFileName}>
                        {inv.sourceFileName}
                      </div>
                      <div className="flex items-center gap-1 text-[10px] font-mono text-slate-500">
                        <span>{inv.pageRange}</span>
                        <span>• {inv.items.length} item{inv.items.length === 1 ? "" : "s"}</span>
                        {inv.isHandwrittenOrScanned && (
                          <span className="rounded bg-amber-200 px-1 text-amber-950 font-bold">OCR</span>
                        )}
                      </div>
                    </td>
                    <td className="px-2.5 py-2">
                      <select
                        value={inv.voucherType}
                        onChange={(e) => onUpdateItem(inv.id, { voucherType: e.target.value as DetectedVoucherType })}
                        className={`rounded border px-1.5 py-1 text-[10px] font-bold ${TYPE_STYLES[inv.voucherType]}`}
                      >
                        <option value="SALES">SALES</option>
                        <option value="PURCHASE">PURCHASE</option>
                        <option value="CREDIT_NOTE">CREDIT NOTE</option>
                        <option value="DEBIT_NOTE">DEBIT NOTE</option>
                        <option value="JOURNAL">JOURNAL</option>
                      </select>
                    </td>
                    <td className="px-2.5 py-2">
                      <input
                        type="text"
                        value={inv.invoiceNo}
                        onChange={(e) => onUpdateItem(inv.id, { invoiceNo: e.target.value })}
                        placeholder="Bill No"
                        className="w-24 rounded border border-slate-300 px-1.5 py-1 font-mono text-[10px] bg-white"
                      />
                    </td>
                    <td className="px-2.5 py-2">
                      <input
                        type="date"
                        value={inv.invoiceDate}
                        onChange={(e) => onUpdateItem(inv.id, { invoiceDate: e.target.value })}
                        className="rounded border border-slate-300 px-1.5 py-1 font-mono text-[10px] bg-white"
                      />
                    </td>
                    <td className="px-2.5 py-2 space-y-1">
                      <input
                        type="text"
                        value={inv.partyName}
                        onChange={(e) => onUpdateItem(inv.id, { partyName: e.target.value })}
                        placeholder="Party Name"
                        className="w-full rounded border border-slate-300 px-1.5 py-0.5 text-[11px] font-semibold bg-white"
                      />
                      <input
                        type="text"
                        value={inv.partyGstin}
                        onChange={(e) => onUpdateItem(inv.id, { partyGstin: e.target.value.toUpperCase() })}
                        placeholder="GSTIN (Optional for B2C)"
                        className="w-full rounded border border-slate-200 px-1.5 py-0.5 text-[10px] font-mono uppercase bg-white"
                      />
                    </td>
                    <td className="px-2.5 py-2 text-right font-mono tabular-nums whitespace-nowrap">
                      {fmtInr(inv.taxableAmount)}
                    </td>
                    <td className="px-2.5 py-2 text-right font-mono tabular-nums whitespace-nowrap text-indigo-800">
                      {fmtInr(inv.gstAmount)}
                    </td>
                    <td className="px-2.5 py-2 text-right font-mono font-bold tabular-nums whitespace-nowrap text-slate-900">
                      {fmtInr(inv.grandTotal)}
                    </td>
                    <td className="px-2.5 py-2 max-w-[190px]">
                      <div className="space-y-0.5">
                        <span className={`inline-block rounded px-1.5 py-0.5 text-[9px] font-mono font-bold ${
                          inv.confidencePct >= 80
                            ? "bg-emerald-100 text-emerald-900"
                            : inv.confidencePct >= 60
                              ? "bg-amber-200 text-amber-950"
                              : "bg-rose-100 text-rose-900"
                        }`}>
                          Conf {inv.confidencePct}%
                        </span>
                        {inv.entityMatch && (
                          <span
                            className={`inline-block rounded px-1.5 py-0.5 text-[9px] font-bold ${
                              inv.entityMatch.ownershipMismatch
                                ? "bg-rose-100 text-rose-900 border border-rose-300"
                                : "bg-sky-100 text-sky-900 border border-sky-300"
                            }`}
                          >
                            {inv.entityMatch.ownershipMismatch
                              ? `Switch -> ${inv.entityMatch.matchedEntityName} (${inv.entityMatch.recommendedVoucherType})`
                              : `Header -> ${inv.entityMatch.matchedEntityName} (${inv.entityMatch.role === "ISSUER_SELLER" ? "SALES" : "PURCHASE"})`}
                          </span>
                        )}
                        {inv.archiveId && (
                          <span className="inline-block rounded bg-indigo-100 text-indigo-900 px-1.5 py-0.5 text-[9px] font-mono font-semibold">
                            JSONB+Vec
                          </span>
                        )}
                        {inv.gstComplianceFlags.slice(0, 2).map((fl) => (
                          <div key={fl} className="flex items-start gap-1 text-[9px] text-amber-900 leading-tight">
                            <AlertTriangle className="h-2.5 w-2.5 shrink-0 mt-0.5 text-amber-700" />
                            <span>{fl}</span>
                          </div>
                        ))}
                        {inv.gstComplianceFlags.length > 2 && (
                          <div className="text-[9px] text-slate-500">+{inv.gstComplianceFlags.length - 2} more check(s)</div>
                        )}
                      </div>
                    </td>
                    <td className="px-2.5 py-2 text-right whitespace-nowrap">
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
                              title="Load into Voucher Studio to inspect line items, override GST, and Save"
                            >
                              Open &amp; Verify
                            </button>
                            <button
                              type="button"
                              onClick={() => onMarkDone(inv.id)}
                              className="rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 px-2 py-1 text-[10px] font-bold"
                              title="Mark reviewed / OK"
                            >
                              OK ✓
                            </button>
                          </>
                        )}
                        <button
                          type="button"
                          onClick={() => onRemoveItem(inv.id)}
                          className="rounded-lg border border-slate-200 p-1 text-slate-500 hover:text-rose-600 hover:bg-rose-50"
                          title="Remove from queue"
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
        )}
      </div>
    </section>
  );
}
