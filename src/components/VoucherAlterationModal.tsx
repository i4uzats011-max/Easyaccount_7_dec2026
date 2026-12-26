"use client";

import { useEffect, useState } from "react";
import {
  Copy,
  Eye,
  FileText,
  Layers,
  Lock,
  Paperclip,
  Pencil,
  RefreshCw,
  Trash2,
  X,
  XCircle,
} from "lucide-react";

interface VoucherDetailPayload {
  voucher: {
    id: string;
    entity_id: string;
    voucher_number: string;
    voucher_type: string;
    voucher_sub_type?: string;
    posting_date: string;
    effective_date?: string;
    supplier_invoice_no?: string;
    supplier_invoice_date?: string;
    party_name?: string;
    party_gstin?: string;
    place_of_supply?: string;
    taxable_amount: string;
    igst_amount?: string;
    cgst_amount?: string;
    sgst_amount?: string;
    cess_amount?: string;
    gst_amount: string;
    total_amount: string;
    narration?: string;
    status: string;
    eway_bill_no?: string;
    vehicle_no?: string;
    transporter_id?: string;
    audit_status?: string;
    audit_note?: string;
  };
  journalLines: Array<{
    account_id: string;
    account_name?: string;
    debit: string;
    credit: string;
    description: string;
  }>;
  inventoryLines: Array<{
    item_name: string;
    godown_name: string;
    hsn_code?: string;
    gst_rate?: string;
    qty: string;
    billed_qty?: string;
    unit_code: string;
    alt_qty?: string;
    alt_unit_code?: string;
    rate: string;
    taxable_amount: string;
  }>;
  billAllocations?: Array<{ bill_name: string; bill_type: string; amount: string; dr_cr: string }>;
  bankAllocations?: Array<{ transaction_type: string; instrument_no: string; brs_status: string; amount: string; cpin?: string; cin?: string }>;
  attachments?: Array<{ id: string; file_name: string; web_view_link: string }>;
}

function fmt(n: number | string | undefined): string {
  const v = Number(n || 0);
  return v.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function VoucherAlterationModal({
  tenantId,
  voucherId,
  accountNamesById,
  initialMode = "view",
  onClose,
  onMutated,
}: {
  tenantId: string;
  voucherId: string;
  accountNamesById?: Map<string, string>;
  initialMode?: "view" | "alter";
  onClose: () => void;
  onMutated?: (msg: string) => void;
}) {
  const [modalMode, setModalMode] = useState<"view" | "alter">(initialMode);
  const isReadOnly = modalMode === "view";
  const [data, setData] = useState<VoucherDetailPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [effectiveDate, setEffectiveDate] = useState("");
  const [status, setStatus] = useState("POSTED");
  const [auditStatus, setAuditStatus] = useState("NOT_VERIFIED");
  const [auditNote, setAuditNote] = useState("");
  const [ewayBillNo, setEwayBillNo] = useState("");
  const [vehicleNo, setVehicleNo] = useState("");
  const [transporterId, setTransporterId] = useState("");

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      if (cancelled) return;
      setLoading(true);
      setError(null);
      fetch(
        `/api/accounting/vouchers?tenantId=${encodeURIComponent(tenantId)}&voucherId=${encodeURIComponent(voucherId)}`,
        { cache: "no-store" }
      )
        .then((res) => res.json())
        .then((json) => {
          if (cancelled) return;
          if (!json.voucher) {
            setError(json.error || "Voucher could not be loaded.");
            return;
          }
          setData(json as VoucherDetailPayload);
          setEffectiveDate(json.voucher.effective_date || json.voucher.posting_date || "");
          setStatus(json.voucher.status || "POSTED");
          setAuditStatus(json.voucher.audit_status || "NOT_VERIFIED");
          setAuditNote(json.voucher.audit_note || "");
          setEwayBillNo(json.voucher.eway_bill_no || "");
          setVehicleNo(json.voucher.vehicle_no || "");
          setTransporterId(json.voucher.transporter_id || "");
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : "Network error");
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [tenantId, voucherId]);

  async function runAction(payload: Record<string, unknown>, msg: string, closeAfter = false) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/accounting/display-reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId, voucherId, ...payload }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Update failed");
      onMutated?.(msg);
      if (closeAfter) onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Action failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete() {
    if (!window.confirm("Delete this voucher permanently?")) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/accounting/vouchers?tenantId=${encodeURIComponent(tenantId)}&voucherId=${encodeURIComponent(voucherId)}`,
        { method: "DELETE" }
      );
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Delete failed");
      onMutated?.("Voucher deleted.");
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setBusy(false);
    }
  }

  const v = data?.voucher;

  return (
    <div className="fixed inset-0 z-[80] bg-slate-950/65 flex items-center justify-center p-4">
      <div className="w-full max-w-5xl max-h-[90vh] bg-white rounded-2xl border border-slate-200 shadow-2xl flex flex-col overflow-hidden text-xs">
        <div className="px-5 py-3 bg-[#1c1f2e] text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <span className="rounded bg-[#4c3cce] px-2 py-0.5 text-[11px] font-bold uppercase">
              {v?.voucher_type || "VOUCHER"}
            </span>
            <div>
              <h3 className="text-sm font-bold">
                Voucher Inspection &amp; Alteration — {v?.voucher_number || voucherId.slice(0, 8)}
              </h3>
              <div className="text-[11px] text-slate-300 font-mono">
                {v?.posting_date || ""} {v?.party_name ? `• ${v.party_name}` : ""} {v?.party_gstin ? `• ${v.party_gstin}` : ""}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-slate-600 bg-slate-900/70 p-0.5 text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => setModalMode("view")}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                  isReadOnly ? "bg-sky-500 text-slate-950" : "text-slate-300 hover:text-white"
                }`}
              >
                <Eye className="h-3 w-3" /> Read-Only
              </button>
              <button
                type="button"
                onClick={() => setModalMode("alter")}
                className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 transition ${
                  !isReadOnly ? "bg-amber-400 text-slate-950" : "text-slate-300 hover:text-white"
                }`}
              >
                <Pencil className="h-3 w-3" /> Alter Mode
              </button>
            </div>
            <button type="button" onClick={onClose} className="text-slate-300 hover:text-white">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {loading && (
          <div className="p-10 text-center text-slate-500 flex items-center justify-center gap-2">
            <RefreshCw className="h-4 w-4 animate-spin" /> Loading voucher details...
          </div>
        )}

        {error && (
          <div className="mx-5 mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700">
            {error}
          </div>
        )}

        {!loading && v && (
          <div className="flex-1 overflow-y-auto p-5 space-y-4">
            {/* Header Meta Cards */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                <div className="text-[10px] text-slate-500 font-semibold uppercase">Party / Ref</div>
                <div className="font-bold text-slate-900 truncate">{v.party_name || "—"}</div>
                <div className="text-[10px] font-mono text-slate-500">
                  {v.supplier_invoice_no ? `Inv: ${v.supplier_invoice_no}` : v.place_of_supply || "—"}
                </div>
              </div>
              <div className="rounded-lg border border-indigo-200 bg-indigo-50/50 p-2.5">
                <div className="text-[10px] text-[#4c3cce] font-semibold uppercase">Taxable / GST</div>
                <div className="font-bold font-mono text-slate-900">₹{fmt(v.taxable_amount)}</div>
                <div className="text-[10px] font-mono text-slate-600">GST: ₹{fmt(v.gst_amount)}</div>
              </div>
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-2.5">
                <div className="text-[10px] text-emerald-700 font-semibold uppercase">Total Voucher Value</div>
                <div className="text-sm font-extrabold font-mono text-emerald-900">₹{fmt(v.total_amount)}</div>
                <div className="text-[10px] font-semibold text-emerald-700">Status: {v.status}</div>
              </div>
              <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-2.5">
                <div className="text-[10px] text-amber-800 font-semibold uppercase">Audit Status</div>
                <div className="font-bold text-amber-950">{auditStatus}</div>
                <div className="text-[10px] text-slate-600 truncate">{auditNote || "No audit note"}</div>
              </div>
            </div>

            {/* Inventory Items Grid (Actual vs Billed, HSN, GST %, Rate) */}
            {(data?.inventoryLines?.length ?? 0) > 0 && (
              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <div className="px-3 py-2 bg-slate-100 font-bold text-slate-700 flex items-center gap-1.5">
                  <Layers className="h-3.5 w-3.5 text-[#4c3cce]" /> Stock Item Allocations ({data.inventoryLines.length})
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-[11px]">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                      <tr>
                        <th className="py-1.5 px-2.5 text-left">Item</th>
                        <th className="py-1.5 px-2 text-left">HSN/SAC</th>
                        <th className="py-1.5 px-2 text-right">GST %</th>
                        <th className="py-1.5 px-2 text-right">Actual Qty</th>
                        <th className="py-1.5 px-2 text-right">Billed Qty</th>
                        <th className="py-1.5 px-2 text-right">Rate</th>
                        <th className="py-1.5 px-2.5 text-right">Amount (₹)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono">
                      {data.inventoryLines.map((il, idx) => (
                        <tr key={idx}>
                          <td className="py-1.5 px-2.5 font-sans font-semibold text-slate-800">
                            {il.item_name}
                            <div className="text-[10px] text-slate-500 font-normal">Godown: {il.godown_name}</div>
                          </td>
                          <td className="py-1.5 px-2 text-rose-700">{il.hsn_code || "—"}</td>
                          <td className="py-1.5 px-2 text-right">{Number(il.gst_rate || 0)}%</td>
                          <td className="py-1.5 px-2 text-right">{Number(il.qty)} {il.unit_code}</td>
                          <td className="py-1.5 px-2 text-right font-bold">{Number(il.billed_qty || il.qty)} {il.unit_code}</td>
                          <td className="py-1.5 px-2 text-right">{fmt(il.rate)}</td>
                          <td className="py-1.5 px-2.5 text-right font-bold">{fmt(il.taxable_amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* Double-Entry Accounting Lines */}
            <div className="rounded-xl border border-slate-200 overflow-hidden">
              <div className="px-3 py-2 bg-slate-100 font-bold text-slate-700 flex items-center gap-1.5">
                <FileText className="h-3.5 w-3.5 text-[#4c3cce]" /> Accounting Ledger Lines ({data.journalLines.length})
              </div>
              <table className="w-full text-[11px]">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="py-1.5 px-3 text-left">Ledger</th>
                    <th className="py-1.5 px-3 text-left">Description</th>
                    <th className="py-1.5 px-3 text-right">Debit (₹)</th>
                    <th className="py-1.5 px-3 text-right">Credit (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.journalLines.map((jl, idx) => (
                    <tr key={idx}>
                      <td className="py-1.5 px-3 font-semibold text-slate-800">
                        {jl.account_name || accountNamesById?.get(jl.account_id) || jl.account_id.slice(0, 8)}
                      </td>
                      <td className="py-1.5 px-3 text-slate-500">{jl.description || "—"}</td>
                      <td className="py-1.5 px-3 text-right font-mono text-emerald-700">
                        {Number(jl.debit) > 0 ? fmt(jl.debit) : "—"}
                      </td>
                      <td className="py-1.5 px-3 text-right font-mono text-rose-700">
                        {Number(jl.credit) > 0 ? fmt(jl.credit) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Narration & Linked Attachments */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              <div className="rounded-xl border border-slate-200 p-3 bg-slate-50 space-y-1">
                <div className="font-bold text-slate-700">Narration</div>
                <div className="text-slate-600">{v.narration || "No narration recorded."}</div>
              </div>
              <div className="rounded-xl border border-slate-200 p-3 bg-slate-50 space-y-1">
                <div className="font-bold text-slate-700 flex items-center gap-1">
                  <Paperclip className="h-3.5 w-3.5" /> Linked Attachments ({data.attachments?.length ?? 0})
                </div>
                {(data.attachments ?? []).length === 0 ? (
                  <div className="text-slate-500">No linked documents.</div>
                ) : (
                  <div className="flex flex-wrap gap-1.5">
                    {(data.attachments ?? []).map((att, i) => (
                      <a
                        key={att.id}
                        href={att.web_view_link}
                        target="_blank"
                        rel="noreferrer"
                        className="rounded border border-indigo-200 bg-white px-2 py-0.5 text-[#4c3cce] font-semibold hover:bg-indigo-50"
                      >
                        {i + 1}: {att.file_name}
                      </a>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {isReadOnly && (
              <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-[11px] text-sky-900 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 font-semibold">
                  <Lock className="h-3.5 w-3.5 text-sky-700" />
                  Read-Only View — Fields are locked against accidental edits.
                </span>
                <button
                  type="button"
                  onClick={() => setModalMode("alter")}
                  className="rounded bg-amber-500 px-2.5 py-0.5 text-[10px] font-bold text-slate-950 hover:bg-amber-400"
                >
                  Switch to Alter Mode
                </button>
              </div>
            )}
            {/* Quick Alteration Controls (Status, Effective Date, EWB, Audit Verification) */}
            <fieldset disabled={isReadOnly} className={`rounded-xl border p-3 grid grid-cols-1 sm:grid-cols-3 gap-2.5 ${isReadOnly ? "border-slate-200 bg-slate-50/80 opacity-85" : "border-indigo-200 bg-indigo-50/40"}`}>
              <label className="space-y-1">
                <span className="font-semibold text-slate-700">Voucher Status (Optional / Active)</span>
                <select value={status} onChange={(e) => setStatus(e.target.value)} className="w-full rounded border border-slate-300 bg-white px-2 py-1.5">
                  <option value="POSTED">POSTED</option>
                  <option value="OPTIONAL">OPTIONAL</option>
                  <option value="DRAFT">DRAFT</option>
                  <option value="CANCELLED">CANCELLED</option>
                </select>
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-700">Effective Date</span>
                <input type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} className="w-full rounded border border-slate-300 bg-white px-2 py-1.5" />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-700">e-Way Bill No</span>
                <input value={ewayBillNo} onChange={(e) => setEwayBillNo(e.target.value)} placeholder="12-digit EWB" className="w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono" />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-700">Vehicle No (Part B)</span>
                <input value={vehicleNo} onChange={(e) => setVehicleNo(e.target.value)} placeholder="DL01AB1234" className="w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono" />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-700">Transporter ID</span>
                <input value={transporterId} onChange={(e) => setTransporterId(e.target.value)} placeholder="GSTIN of transporter" className="w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-mono" />
              </label>
              <label className="space-y-1">
                <span className="font-semibold text-slate-700">Audit Verification</span>
                <select value={auditStatus} onChange={(e) => setAuditStatus(e.target.value)} className="w-full rounded border border-slate-300 bg-white px-2 py-1.5">
                  <option value="NOT_VERIFIED">Not Verified</option>
                  <option value="VERIFIED">Verified</option>
                  <option value="INTERNAL_OBS_PENDING">Internal Obs (Pending)</option>
                  <option value="INTERNAL_OBS_CLARIFIED">Internal Obs (Clarified)</option>
                  <option value="EXTERNAL_CLAR_PENDING">External Clar (Pending)</option>
                  <option value="EXTERNAL_CLAR_CLARIFIED">External Clar (Clarified)</option>
                </select>
              </label>
              <label className="sm:col-span-3 space-y-1">
                <span className="font-semibold text-slate-700">Verification Note</span>
                <input value={auditNote} onChange={(e) => setAuditNote(e.target.value)} placeholder="Auditor remarks or observation note..." className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5" />
              </label>
            </fieldset>
          </div>
        )}

        {/* Bottom Action Bar */}
        <div className="px-5 py-3 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
          {!isReadOnly ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={busy || !v}
                onClick={() => void runAction({ action: "duplicate_voucher" }, "Voucher duplicated as DRAFT.", true)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 px-3 py-1.5 font-semibold text-slate-700"
              >
                <Copy className="h-3.5 w-3.5" /> Duplicate Vch
              </button>
              <button
                type="button"
                disabled={busy || !v}
                onClick={() => void runAction({ action: "update_voucher_status", status: "CANCELLED" }, "Voucher cancelled.", true)}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 px-3 py-1.5 font-semibold text-amber-900"
              >
                <XCircle className="h-3.5 w-3.5" /> Cancel Vch
              </button>
              <button
                type="button"
                disabled={busy || !v}
                onClick={() => void handleDelete()}
                className="inline-flex items-center gap-1 rounded-lg border border-rose-300 bg-rose-50 hover:bg-rose-100 px-3 py-1.5 font-semibold text-rose-800"
              >
                <Trash2 className="h-3.5 w-3.5" /> Delete
              </button>
            </div>
          ) : (
            <span className="text-[11px] font-semibold text-sky-800">
              Safe Read-Only Mode active • No changes can be saved here.
            </span>
          )}
          <div className="flex items-center gap-2">
            <button type="button" onClick={onClose} className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700">
              {isReadOnly ? "Close" : "Quit"}
            </button>
            {isReadOnly ? (
              <button
                type="button"
                onClick={() => setModalMode("alter")}
                className="inline-flex items-center gap-1 rounded-lg bg-amber-500 hover:bg-amber-400 px-4 py-1.5 font-bold text-slate-950"
              >
                <Pencil className="h-3.5 w-3.5" /> Alter This Entry
              </button>
            ) : (
              <button
                type="button"
                disabled={busy || !v}
                onClick={async () => {
                  await runAction(
                    {
                      action: "update_voucher_status",
                      status,
                      effectiveDate,
                      ewayBillNo,
                      ewayPartBUpdated: Boolean(vehicleNo.trim()),
                      vehicleNo,
                      transporterId,
                    },
                    "Voucher status updated."
                  );
                  await runAction(
                    {
                      action: "update_voucher_audit",
                      voucherIds: [voucherId],
                      auditStatus,
                      auditNote,
                    },
                    "Voucher & audit status saved.",
                    true
                  );
                }}
                className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] disabled:opacity-60 px-4 py-1.5 font-semibold text-white"
              >
                {busy ? "Saving..." : "Accept & Save"}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
