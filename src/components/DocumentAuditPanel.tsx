"use client";

import { useEffect, useState } from "react";
import { Download, ExternalLink, FileCheck2, FileWarning, Loader2, Paperclip, Search, UserCheck, X } from "lucide-react";
import { formatDateDdMmYy } from "@/lib/date-format";

type BucketKey = "system_linked" | "user_linked" | "unlinked";
type GroupByKey = "transaction" | "party";

interface AuditCounts {
  systemLinkedVouchers: number;
  systemLinkedFiles: number;
  userLinkedVouchers: number;
  userLinkedFiles: number;
  unlinkedVouchers: number;
}

interface TxRow {
  id: string;
  entityId?: string;
  postingDate: string;
  voucherType: string;
  voucherNumber: string;
  supplierInvoiceNo: string;
  billOfEntryNo: string;
  billOfEntryDate?: string;
  portCode?: string;
  billOfLadingNo?: string;
  billOfLadingDate?: string;
  containerNo?: string;
  partyName: string;
  partyGstin: string;
  totalAmount: number;
  entityCode: string;
  docCount: number;
  docs: Array<{ id: string; fileName: string; url: string; linkSource: string }>;
}

interface PartyRow {
  partyName: string;
  partyGstin: string;
  voucherCount: number;
  docCount: number;
  totalAmount: number;
  minDate: string;
  maxDate: string;
  entityCodes: string;
  voucherTypes: string;
}

function fmtCount(n: number): string {
  return Math.round(n).toLocaleString("en-IN");
}
function fmtInr(n: number): string {
  return `₹${Math.abs(n).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export function DocumentAuditPanel(props: {
  tenantId: string;
  buildQs: (extra: Record<string, string | number | boolean>) => string;
  onOpenVoucher: (voucherId: string, mode: "view" | "alter") => void;
  refreshTick: number;
}) {
  const { tenantId, buildQs, onOpenVoucher, refreshTick } = props;
  const [bucket, setBucket] = useState<BucketKey>("system_linked");
  const [groupBy, setGroupBy] = useState<GroupByKey>("transaction");
  const [vchType, setVchType] = useState<string>("ALL");
  const [partyFilter, setPartyFilter] = useState<string>("");
  const [search, setSearch] = useState<string>("");
  const [debSearch, setDebSearch] = useState<string>("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [counts, setCounts] = useState<AuditCounts | null>(null);
  const [totalCount, setTotalCount] = useState(0);
  const [txRows, setTxRows] = useState<TxRow[]>([]);
  const [partyRows, setPartyRows] = useState<PartyRow[]>([]);
  const [uploadingVchId, setUploadingVchId] = useState<string | null>(null);
  const [uploadMsg, setUploadMsg] = useState<string | null>(null);
  const [localRefreshTick, setLocalRefreshTick] = useState(0);

  async function handleInlineAttach(row: TxRow, fileList: FileList | null) {
    if (!fileList || fileList.length === 0 || !row.entityId) {
      if (!row.entityId) setError("Missing entity ID for this voucher row — reload and retry.");
      return;
    }
    setUploadingVchId(row.id);
    setError(null);
    setUploadMsg(null);
    try {
      const fd = new FormData();
      fd.set("tenantId", tenantId);
      fd.set("entityId", row.entityId);
      fd.set("voucherId", row.id);
      fd.set("provider", "VPS_SERVER");
      Array.from(fileList).forEach((f) => fd.append("files", f));
      const res = await fetch("/api/byos/attach", { method: "POST", body: fd });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(String(j.error || `Upload failed (HTTP ${res.status})`));
      const added = Array.isArray(j.attachments)
        ? (j.attachments as Array<{ id: string; file_name: string; web_view_link: string }>)
        : [];
      setTxRows((prev) =>
        prev.map((x) =>
          x.id === row.id
            ? {
                ...x,
                docCount: x.docCount + added.length,
                docs: [
                  ...added.map((a) => ({
                    id: a.id,
                    fileName: a.file_name,
                    url: a.web_view_link,
                    linkSource: "USER",
                  })),
                  ...x.docs,
                ],
              }
            : x
        )
      );
      setUploadMsg(`Attached ${added.length} file(s) to ${row.voucherNumber} ✓`);
      setLocalRefreshTick((t) => t + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Attachment upload failed");
    } finally {
      setUploadingVchId(null);
    }
  }

  useEffect(() => {
    const t = setTimeout(() => setDebSearch(search), 250);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    if (!tenantId) return;
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    fetch(
      `/api/accounting/quick-reports?${buildQs({
        mode: "doc_audit",
        bucket,
        groupBy,
        vchType,
        partyFilter,
        search: debSearch,
        page,
        pageSize: 50,
      })}`,
      { cache: "no-store", signal: ctrl.signal }
    )
      .then(async (res) => {
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(String(j.error || `HTTP ${res.status}`));
        return j;
      })
      .then((j) => {
        if (ctrl.signal.aborted) return;
        if (j.counts) setCounts(j.counts as AuditCounts);
        setTotalCount(Number(j.totalCount || 0));
        setTxRows(Array.isArray(j.txRows) ? j.txRows : []);
        setPartyRows(Array.isArray(j.partyRows) ? j.partyRows : []);
      })
      .catch((err) => {
        if (ctrl.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
        setError(err instanceof Error ? err.message : "Failed to load document audit report");
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [tenantId, buildQs, bucket, groupBy, vchType, partyFilter, debSearch, page, refreshTick, localRefreshTick]);

  const totalPages = Math.max(1, Math.ceil(totalCount / 50));

  const openCsv = () => {
    window.open(
      `/api/accounting/quick-reports?${buildQs({
        mode: "doc_audit",
        bucket,
        groupBy,
        vchType,
        partyFilter,
        search: debSearch,
        exportCsv: true,
      })}`,
      "_blank"
    );
  };

  return (
    <div className="rounded-2xl border-2 border-indigo-200 bg-white p-3.5 space-y-3 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="text-sm font-extrabold text-slate-900 flex items-center gap-1.5">
            <Paperclip className="h-4 w-4 text-[#4c3cce]" /> 3-Bucket Document Audit &amp; Mapping Report
          </h4>
          <p className="text-[10.5px] text-slate-500">
            Audit System Auto-Linked vs User-Linked vs Unlinked exceptions — toggle Transaction-wise or Party-wise to collect all pending bills from a single party.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex rounded-lg border border-slate-300 bg-slate-50 p-0.5 text-[11px] font-bold">
            <button
              type="button"
              onClick={() => { setGroupBy("transaction"); setPage(1); }}
              className={`rounded-md px-2.5 py-1 transition ${groupBy === "transaction" ? "bg-[#4c3cce] text-white shadow-sm" : "text-slate-700 hover:bg-white"}`}
            >
              Transaction-wise
            </button>
            <button
              type="button"
              onClick={() => { setGroupBy("party"); setPage(1); }}
              className={`rounded-md px-2.5 py-1 transition ${groupBy === "party" ? "bg-[#4c3cce] text-white shadow-sm" : "text-slate-700 hover:bg-white"}`}
            >
              Party-wise
            </button>
          </div>
          <button
            type="button"
            onClick={openCsv}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100"
          >
            <Download className="h-3.5 w-3.5" /> CSV
          </button>
        </div>
      </div>

      {/* 3 Audit Buckets */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
        <button
          type="button"
          onClick={() => { setBucket("system_linked"); setPage(1); }}
          className={`rounded-xl border-2 px-3 py-2 text-left transition ${
            bucket === "system_linked"
              ? "border-indigo-600 bg-indigo-600 text-white shadow-sm"
              : "border-indigo-200 bg-indigo-50/50 text-indigo-950 hover:border-indigo-400"
          }`}
        >
          <div className="flex items-center gap-1.5 text-[11px] font-bold">
            <FileCheck2 className="h-3.5 w-3.5 shrink-0" /> 1. System Auto-Linked (Audit)
          </div>
          <div className="text-lg font-black font-mono mt-0.5">
            {counts ? `${fmtCount(counts.systemLinkedVouchers)} vch` : "—"}
          </div>
          <div className={`text-[10px] ${bucket === "system_linked" ? "text-indigo-100" : "text-indigo-700"}`}>
            {counts ? `${fmtCount(counts.systemLinkedFiles)} files linked by system/API` : "Loading..."}
          </div>
        </button>

        <button
          type="button"
          onClick={() => { setBucket("user_linked"); setPage(1); }}
          className={`rounded-xl border-2 px-3 py-2 text-left transition ${
            bucket === "user_linked"
              ? "border-emerald-600 bg-emerald-600 text-white shadow-sm"
              : "border-emerald-200 bg-emerald-50/50 text-emerald-950 hover:border-emerald-400"
          }`}
        >
          <div className="flex items-center gap-1.5 text-[11px] font-bold">
            <UserCheck className="h-3.5 w-3.5 shrink-0" /> 2. User Linked (Manual Uploads)
          </div>
          <div className="text-lg font-black font-mono mt-0.5">
            {counts ? `${fmtCount(counts.userLinkedVouchers)} vch` : "—"}
          </div>
          <div className={`text-[10px] ${bucket === "user_linked" ? "text-emerald-100" : "text-emerald-700"}`}>
            {counts ? `${fmtCount(counts.userLinkedFiles)} files uploaded by users` : "Loading..."}
          </div>
        </button>

        <button
          type="button"
          onClick={() => { setBucket("unlinked"); setPage(1); }}
          className={`rounded-xl border-2 px-3 py-2 text-left transition ${
            bucket === "unlinked"
              ? "border-rose-600 bg-rose-600 text-white shadow-sm"
              : "border-rose-200 bg-rose-50/50 text-rose-950 hover:border-rose-400"
          }`}
        >
          <div className="flex items-center gap-1.5 text-[11px] font-bold">
            <FileWarning className="h-3.5 w-3.5 shrink-0" /> 3. Document Not Linked (Exception)
          </div>
          <div className="text-lg font-black font-mono mt-0.5">
            {counts ? `${fmtCount(counts.unlinkedVouchers)} vch` : "—"}
          </div>
          <div className={`text-[10px] ${bucket === "unlinked" ? "text-rose-100" : "text-rose-700"}`}>
            Excl. Sales, Bank (Rec/Pay/Contra), Stock &amp; Physical
          </div>
        </button>
      </div>

      {/* Filters Row */}
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2" />
          <input
            value={search}
            onChange={(e) => { setSearch(e.target.value); setPage(1); }}
            placeholder="Search party, GSTIN, voucher no, BOE#, BL#, port code..."
            className="w-full rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs"
          />
        </div>
        <select
          value={vchType}
          onChange={(e) => { setVchType(e.target.value); setPage(1); }}
          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold"
        >
          <option value="ALL">All Voucher Types</option>
          <option value="PURCHASE">Purchase</option>
          <option value="EXPENSE">Expense</option>
          <option value="CREDIT_NOTE">Credit Note</option>
          <option value="DEBIT_NOTE">Debit Note</option>
          <option value="JOURNAL">Journal</option>
          {bucket !== "unlinked" && <option value="SALES">Sales</option>}
          {bucket !== "unlinked" && <option value="PAYMENT">Payment</option>}
          {bucket !== "unlinked" && <option value="RECEIPT">Receipt</option>}
        </select>
        {partyFilter && (
          <button
            type="button"
            onClick={() => { setPartyFilter(""); setPage(1); }}
            className="inline-flex items-center gap-1 rounded-full border border-indigo-300 bg-indigo-50 px-2.5 py-1 text-[11px] font-bold text-[#4c3cce]"
          >
            Party: {partyFilter} <X className="h-3 w-3" />
          </button>
        )}
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">{error}</div>
      )}
      {uploadMsg && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-800">{uploadMsg}</div>
      )}

      {/* Pager */}
      <div className="flex items-center justify-between text-[11px] text-slate-600">
        <span>
          Showing <strong>{groupBy === "party" ? partyRows.length : txRows.length}</strong> of <strong>{fmtCount(totalCount)}</strong>{" "}
          {groupBy === "party" ? "parties" : "vouchers"} (Page {page}/{totalPages})
        </span>
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={page <= 1 || loading}
            onClick={() => setPage((p) => Math.max(1, p - 1))}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 font-semibold disabled:opacity-40"
          >
            ← Prev
          </button>
          <button
            type="button"
            disabled={page >= totalPages || loading}
            onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            className="rounded border border-slate-300 bg-white px-2.5 py-1 font-semibold disabled:opacity-40"
          >
            Next →
          </button>
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200">
        {groupBy === "party" ? (
          <table className="w-full text-[11px]">
            <thead className="bg-slate-100 border-b border-slate-200 text-slate-700 text-left">
              <tr>
                <th className="py-2 px-3">Party Name &amp; GSTIN</th>
                <th className="py-2 px-2">Co.</th>
                <th className="py-2 px-2">Types</th>
                <th className="py-2 px-2 text-center">Period</th>
                <th className="py-2 px-2 text-right">Vouchers</th>
                <th className="py-2 px-2 text-right">Docs</th>
                <th className="py-2 px-3 text-right font-mono">Total Amount</th>
                <th className="py-2 px-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && partyRows.length === 0 ? (
                <tr><td colSpan={8} className="py-8 text-center text-slate-500"><Loader2 className="h-4 w-4 animate-spin inline mr-1.5" />Loading party summary...</td></tr>
              ) : partyRows.length === 0 ? (
                <tr><td colSpan={8} className="py-8 text-center text-slate-400">No parties in this bucket.</td></tr>
              ) : (
                partyRows.map((p, idx) => (
                  <tr key={`${p.partyName}-${p.partyGstin}-${idx}`} className="hover:bg-indigo-50/40">
                    <td className="py-1.5 px-3">
                      <div className="font-bold text-slate-900">{p.partyName}</div>
                      {p.partyGstin && <div className="font-mono text-[10px] text-[#4c3cce]">{p.partyGstin}</div>}
                    </td>
                    <td className="py-1.5 px-2 font-mono text-[10px] text-slate-600">{p.entityCodes}</td>
                    <td className="py-1.5 px-2 text-[10px] text-slate-600">{p.voucherTypes}</td>
                    <td className="py-1.5 px-2 text-center font-mono text-[10px] text-slate-500 whitespace-nowrap">{formatDateDdMmYy(p.minDate)} → {formatDateDdMmYy(p.maxDate)}</td>
                    <td className="py-1.5 px-2 text-right font-mono font-bold text-slate-900">{fmtCount(p.voucherCount)}</td>
                    <td className="py-1.5 px-2 text-right font-mono text-emerald-700 font-bold">{fmtCount(p.docCount)}</td>
                    <td className="py-1.5 px-3 text-right font-mono font-bold text-slate-900 whitespace-nowrap">{fmtInr(p.totalAmount)}</td>
                    <td className="py-1.5 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => {
                          setPartyFilter(p.partyName);
                          setGroupBy("transaction");
                          setPage(1);
                        }}
                        className="rounded border border-indigo-300 bg-indigo-50 px-2.5 py-0.5 text-[10.5px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                      >
                        View Entries →
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        ) : (
          <table className="w-full text-[11px]">
            <thead className="bg-slate-100 border-b border-slate-200 text-slate-700 text-left">
              <tr>
                <th className="py-2 px-2.5 font-mono">Date</th>
                <th className="py-2 px-2">Co.</th>
                <th className="py-2 px-2">Type / Vch#</th>
                <th className="py-2 px-2">Party</th>
                <th className="py-2 px-2">Linked Document(s)</th>
                <th className="py-2 px-3 text-right font-mono">Amount</th>
                <th className="py-2 px-3 text-right">Studio</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && txRows.length === 0 ? (
                <tr><td colSpan={7} className="py-8 text-center text-slate-500"><Loader2 className="h-4 w-4 animate-spin inline mr-1.5" />Loading transactions...</td></tr>
              ) : txRows.length === 0 ? (
                <tr><td colSpan={7} className="py-8 text-center text-slate-400">No vouchers in this bucket.</td></tr>
              ) : (
                txRows.map((r) => (
                  <tr key={r.id} className="hover:bg-indigo-50/40 align-top">
                    <td className="py-1.5 px-2.5 font-mono whitespace-nowrap">{formatDateDdMmYy(r.postingDate)}</td>
                    <td className="py-1.5 px-2 font-mono text-[10px] text-slate-600 whitespace-nowrap">{r.entityCode}</td>
                    <td className="py-1.5 px-2 whitespace-nowrap">
                      <div className="font-bold text-[#4c3cce] font-mono">{r.voucherNumber}</div>
                      <div className="text-[10px] text-slate-500">
                        {r.voucherType}
                        {r.supplierInvoiceNo && r.supplierInvoiceNo !== r.voucherNumber ? ` • Ref ${r.supplierInvoiceNo}` : ""}
                      </div>
                      {(r.billOfEntryNo || r.portCode || r.billOfLadingNo || r.containerNo) && (
                        <div className="mt-0.5 flex flex-wrap gap-1 text-[9.5px] font-mono">
                          {r.billOfEntryNo && (
                            <span className="rounded bg-indigo-50 border border-indigo-200 px-1 text-indigo-900 font-semibold">
                              BOE: {r.billOfEntryNo}{r.billOfEntryDate ? ` (${formatDateDdMmYy(r.billOfEntryDate)})` : ""}
                            </span>
                          )}
                          {r.portCode && (
                            <span className="rounded bg-slate-100 border border-slate-200 px-1 text-slate-700 font-semibold">
                              Port: {r.portCode}
                            </span>
                          )}
                          {r.billOfLadingNo && (
                            <span className="rounded bg-sky-50 border border-sky-200 px-1 text-sky-900 font-semibold">
                              BL: {r.billOfLadingNo}{r.billOfLadingDate ? ` (${formatDateDdMmYy(r.billOfLadingDate)})` : ""}
                            </span>
                          )}
                          {r.containerNo && (
                            <span className="rounded bg-emerald-50 border border-emerald-200 px-1 text-emerald-900 font-semibold">
                              Cntr: {r.containerNo}
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="py-1.5 px-2 max-w-[210px]">
                      <div className="font-semibold text-slate-900 truncate">{r.partyName || "—"}</div>
                      {r.partyGstin && <div className="font-mono text-[9.5px] text-slate-500">{r.partyGstin}</div>}
                    </td>
                    <td className="py-1.5 px-2 max-w-[300px]">
                      <div className="space-y-1">
                        {r.docs.length === 0 ? (
                          <span className="inline-flex items-center rounded bg-rose-50 border border-rose-200 px-1.5 py-0.5 text-[10px] font-bold text-rose-700">
                            Missing Document
                          </span>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {r.docs.slice(0, 4).map((d) => (
                              <a
                                key={d.id}
                                href={d.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className={`inline-flex items-center gap-0.5 rounded border px-1.5 py-0.5 text-[9.5px] font-semibold truncate max-w-[180px] ${
                                  d.linkSource === "SYSTEM"
                                    ? "border-indigo-200 bg-indigo-50 text-indigo-800 hover:bg-indigo-100"
                                    : "border-emerald-200 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                                }`}
                                title={`${d.linkSource === "SYSTEM" ? "System Auto-Linked" : "User Uploaded"}: ${d.fileName}`}
                              >
                                <ExternalLink className="h-2.5 w-2.5 shrink-0" />
                                <span className="truncate">{d.fileName}</span>
                              </a>
                            ))}
                            {r.docs.length > 4 && (
                              <span className="text-[9.5px] font-bold text-slate-500">+{r.docs.length - 4} more</span>
                            )}
                          </div>
                        )}
                        <label
                          className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[9.5px] font-bold cursor-pointer transition ${
                            uploadingVchId === r.id
                              ? "border-slate-300 bg-slate-100 text-slate-500 cursor-wait"
                              : "border-indigo-300 bg-white text-[#4c3cce] hover:bg-indigo-50"
                          }`}
                          title="Upload & attach one or more PDF/image documents directly to this transaction"
                        >
                          {uploadingVchId === r.id ? (
                            <Loader2 className="h-2.5 w-2.5 animate-spin" />
                          ) : (
                            <Paperclip className="h-2.5 w-2.5" />
                          )}
                          {uploadingVchId === r.id ? "Uploading..." : "+ Attach Doc(s)"}
                          <input
                            type="file"
                            multiple
                            disabled={uploadingVchId === r.id}
                            accept=".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.xls,.csv,.xml,.doc,.docx"
                            className="hidden"
                            onChange={(e) => {
                              void handleInlineAttach(r, e.target.files);
                              e.target.value = "";
                            }}
                          />
                        </label>
                      </div>
                    </td>
                    <td className="py-1.5 px-3 text-right font-mono font-bold text-slate-900 whitespace-nowrap">{fmtInr(r.totalAmount)}</td>
                    <td className="py-1.5 px-3 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => onOpenVoucher(r.id, "alter")}
                        className="rounded border border-indigo-300 bg-indigo-50 px-2 py-0.5 text-[10.5px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                      >
                        {r.docs.length === 0 ? "Attach / Alter →" : "Alter / Audit →"}
                      </button>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
