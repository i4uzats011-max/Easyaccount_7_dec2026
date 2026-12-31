"use client";

import { useEffect, useState } from "react";
import { ArrowLeftRight, CheckCircle2, Loader2, ShieldAlert, X } from "lucide-react";
import { formatDateDdMmYy } from "@/lib/date-format";

export interface IcMirrorStatus {
  state: "IS_MIRROR" | "MIRRORED" | "READY" | "PENDING_EWB_IRN";
  sourceVoucherId?: string;
  targetEntityId?: string;
  targetEntityCode?: string;
  targetEntityName?: string;
  mirrorVoucherId?: string;
  mirrorVoucherNumber?: string;
  mirrorVoucherType?: string;
  requiresEwbAndIrn?: boolean;
  hasEwayBill?: boolean;
  hasIrn?: boolean;
  missingDocs?: string[];
  matchKind?: "EXACT_TAG" | "COUNTERPART_BILL";
}

export interface InterCompanyMirrorSuccess {
  ok: true;
  alreadyExisted?: boolean;
  sourceVoucherId: string;
  sourceVoucherNumber: string;
  sourceVoucherType: string;
  sourceEntityCode: string;
  mirroredVoucherId: string;
  mirroredVoucherNumber: string;
  mirroredVoucherType: string;
  targetEntityId: string;
  targetEntityCode: string;
  targetEntityName: string;
  totalAmount: number;
}

interface MirrorInfoResponse {
  ok: boolean;
  eligible: boolean;
  ineligibleReason: string | null;
  requiresEwbAndIrn?: boolean;
  hasEwayBill?: boolean;
  hasIrn?: boolean;
  mirrorTargetType: string | null;
  source: {
    id: string;
    entity_id: string;
    entity_code: string;
    entity_name: string;
    voucher_number: string;
    voucher_type: string;
    posting_date: string;
    party_name: string;
    party_gstin: string;
    total_amount: string;
    status: string;
  };
  matchedSibling: { id: string; company_code: string; name: string; gstin: string } | null;
  siblings: Array<{ id: string; company_code: string; name: string; gstin: string }>;
  existingMirror: { id: string; entity_id: string; voucher_number: string; voucher_type: string; total_amount?: string } | null;
}

export const INTERCOMPANY_MIRROR_TYPES = new Set([
  "SALES",
  "PURCHASE",
  "CREDIT_NOTE",
  "DEBIT_NOTE",
  "JOURNAL",
]);

function fmtInr(v: number | string | undefined): string {
  const n = Math.abs(Number(v || 0));
  return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function InterCompanyMirrorModal({
  tenantId,
  sourceVoucherId,
  mode = "manual",
  onClose,
  onMirrored,
}: {
  tenantId: string;
  sourceVoucherId: string;
  mode?: "save_prompt" | "manual";
  onClose: () => void;
  onMirrored: (result: InterCompanyMirrorSuccess, message: string) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<MirrorInfoResponse | null>(null);
  const [targetEntityId, setTargetEntityId] = useState("");
  const [doneResult, setDoneResult] = useState<InterCompanyMirrorSuccess | null>(null);

  useEffect(() => {
    const ctrl = new AbortController();
    setLoading(true);
    setError(null);
    fetch(
      `/api/accounting/intercompany-mirror?tenantId=${encodeURIComponent(tenantId)}&sourceVoucherId=${encodeURIComponent(sourceVoucherId)}`,
      { cache: "no-store", signal: ctrl.signal }
    )
      .then(async (res) => {
        const j = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(String(j.error || `HTTP ${res.status}`));
        return j as MirrorInfoResponse;
      })
      .then((j) => {
        if (ctrl.signal.aborted) return;
        setInfo(j);
        setTargetEntityId(j.matchedSibling?.id || j.siblings?.[0]?.id || "");
      })
      .catch((err) => {
        if (ctrl.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
        setError(err instanceof Error ? err.message : "Failed to inspect inter-company mirror options");
      })
      .finally(() => {
        if (!ctrl.signal.aborted) setLoading(false);
      });
    return () => ctrl.abort();
  }, [tenantId, sourceVoucherId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [busy, onClose]);

  async function handleConfirmMirror() {
    if (!targetEntityId) {
      setError("Please select a target subsidiary company.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/accounting/intercompany-mirror", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId, sourceVoucherId, targetEntityId }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(String(j.error || `Mirror failed (HTTP ${res.status})`));
      const result = j as InterCompanyMirrorSuccess;
      setDoneResult(result);
      const msg = result.alreadyExisted
        ? `Already mirrored: ${result.sourceVoucherType} in ${result.sourceEntityCode} ↔ ${result.mirroredVoucherType} ${result.mirroredVoucherNumber} in ${result.targetEntityCode}`
        : `Mirror Saved ✓ ${result.sourceVoucherType} ${result.sourceVoucherNumber} (${result.sourceEntityCode}) ↔ ${result.mirroredVoucherType} ${result.mirroredVoucherNumber} (${result.targetEntityCode}) • ₹${fmtInr(result.totalAmount)}`;
      onMirrored(result, msg);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Inter-company mirror failed");
    } finally {
      setBusy(false);
    }
  }

  const selectedSibling = info?.siblings.find((s) => s.id === targetEntityId);

  return (
    <div
      className="fixed inset-0 z-[95] bg-slate-950/65 flex items-center justify-center p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-lg rounded-2xl bg-white border border-indigo-200 shadow-2xl overflow-hidden text-xs">
        <div className="px-5 py-3.5 bg-[#1c1f2e] text-white flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ArrowLeftRight className="h-4 w-4 text-emerald-400 shrink-0" />
            <div>
              <div className="text-sm font-bold leading-tight">
                {mode === "save_prompt"
                  ? "Inter-Company Entry Detected — Mirror to Subsidiary?"
                  : "Retroactive Inter-Company Mirror Transfer"}
              </div>
              <div className="text-[10.5px] text-slate-300">
                Sales ↔ Purchase • Credit Note ↔ Debit Note • Journal ↔ Journal (Banking excluded)
              </div>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            aria-label="Close inter-company mirror modal"
            className="text-slate-300 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-3.5">
          {loading ? (
            <div className="py-8 text-center text-slate-500 flex items-center justify-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin" /> Checking subsidiary match &amp; mirror status...
            </div>
          ) : doneResult ? (
            <div className="space-y-3">
              <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-4 text-emerald-950 space-y-1.5">
                <div className="flex items-center gap-2 text-sm font-extrabold text-emerald-800">
                  <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0" />
                  <span>{doneResult.alreadyExisted ? "Mirror Already Exists ✓" : "Mirror Entry Saved Successfully ✓"}</span>
                </div>
                <div className="text-[11.5px] font-mono">
                  <strong>{doneResult.sourceVoucherType}</strong> {doneResult.sourceVoucherNumber} ({doneResult.sourceEntityCode})
                  {" "}⇄{" "}
                  <strong>{doneResult.mirroredVoucherType}</strong> {doneResult.mirroredVoucherNumber} ({doneResult.targetEntityCode})
                </div>
                <div className="text-[11px] text-emerald-800">
                  Target: <strong>{doneResult.targetEntityName}</strong> • Amount: <strong>₹{fmtInr(doneResult.totalAmount)}</strong> • Idempotent tag saved (zero duplicate risk).
                </div>
              </div>
              <button
                type="button"
                onClick={onClose}
                className="w-full rounded-xl bg-emerald-600 hover:bg-emerald-700 py-2 text-xs font-bold text-white"
              >
                Done
              </button>
            </div>
          ) : error && !info ? (
            <div className="rounded-xl border border-rose-300 bg-rose-50 p-3 text-rose-800 font-medium">{error}</div>
          ) : info ? (
            <>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono font-bold text-slate-900">
                    {info.source.voucher_type} • {info.source.voucher_number} ({info.source.entity_code})
                  </span>
                  <span className="font-mono font-extrabold text-indigo-800">
                    ₹{fmtInr(info.source.total_amount)}
                  </span>
                </div>
                <div className="text-[11px] text-slate-600">
                  Party: <strong>{info.source.party_name || "—"}</strong>
                  {info.source.party_gstin ? ` • ${info.source.party_gstin}` : ""}
                  {" "}• Date: {formatDateDdMmYy(info.source.posting_date)}
                </div>
                {info.requiresEwbAndIrn ? (
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    <span
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                        info.hasEwayBill
                          ? "bg-emerald-50 border-emerald-300 text-emerald-800"
                          : "bg-amber-50 border-amber-300 text-amber-800"
                      }`}
                    >
                      E-Way Bill: {info.hasEwayBill ? "Done ✓" : "Pending"}
                    </span>
                    <span
                      className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                        info.hasIrn
                          ? "bg-emerald-50 border-emerald-300 text-emerald-800"
                          : "bg-amber-50 border-amber-300 text-amber-800"
                      }`}
                    >
                      e-Invoice (IRN): {info.hasIrn ? "Done ✓" : "Pending"}
                    </span>
                  </div>
                ) : info.source.voucher_type === "JOURNAL" ? (
                  <div className="text-[10px] font-semibold text-indigo-700 pt-0.5">
                    Journal entry — E-Way Bill / e-Invoice not required for mirror.
                  </div>
                ) : null}
              </div>

              {!info.eligible ? (
                <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-amber-950 flex items-start gap-2">
                  <ShieldAlert className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">Not Eligible for Inter-Company Mirror</div>
                    <div className="text-[11px] mt-0.5">{info.ineligibleReason}</div>
                  </div>
                </div>
              ) : info.existingMirror ? (
                <div className="rounded-xl border border-emerald-300 bg-emerald-50 p-3 text-emerald-950 flex items-start gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">Already Mirrored ✓</div>
                    <div className="text-[11px] font-mono mt-0.5">
                      {info.existingMirror.voucher_type} • {info.existingMirror.voucher_number}
                      {" "}({info.siblings.find((s) => s.id === info.existingMirror?.entity_id)?.company_code || "Subsidiary"})
                    </div>
                    <div className="text-[10.5px] text-emerald-800 mt-0.5">
                      Idempotent guard prevents duplicate entry creation.
                    </div>
                  </div>
                </div>
              ) : info.siblings.length === 0 ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-amber-900">
                  No other subsidiary companies exist in this tenant yet.
                </div>
              ) : (
                <div className="space-y-3">
                  {mode === "save_prompt" && selectedSibling && (
                    <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3 text-[11.5px] text-indigo-950 font-medium">
                      Aapne <strong>{info.source.entity_code}</strong> mein <strong>{info.source.voucher_type}</strong> save kiya hai{" "}
                      <strong>{selectedSibling.company_code}</strong> ({selectedSibling.name}) ke naam par. Kya aap isko{" "}
                      <strong>{selectedSibling.company_code}</strong> mein bhi as <strong>{info.mirrorTargetType}</strong> save karna chahte hain?
                    </div>
                  )}

                  <div className="space-y-1">
                    <label className="block text-[10.5px] font-bold uppercase text-slate-600">
                      Target Subsidiary Company (Auto-matched if GSTIN/Name matches)
                    </label>
                    <select
                      value={targetEntityId}
                      onChange={(e) => setTargetEntityId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900"
                    >
                      {info.siblings.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.company_code} — {s.name} {s.gstin ? `(${s.gstin})` : ""}
                          {info.matchedSibling?.id === s.id ? " ★ MATCHED" : ""}
                        </option>
                      ))}
                    </select>
                  </div>

                  {selectedSibling && (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2 text-[11px] text-emerald-950 flex items-center justify-between gap-2 font-mono">
                      <span>
                        <strong>{info.source.entity_code}</strong>: {info.source.voucher_type}
                      </span>
                      <ArrowLeftRight className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
                      <span>
                        <strong>{selectedSibling.company_code}</strong>: {info.mirrorTargetType}
                      </span>
                    </div>
                  )}

                  {error && (
                    <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-rose-800 font-medium">
                      {error}
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-2 pt-1">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={onClose}
                      className="rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3.5 py-2 font-semibold text-slate-700"
                    >
                      {mode === "save_prompt" ? "No, Keep Only Here" : "Cancel"}
                    </button>
                    <button
                      type="button"
                      disabled={busy || !targetEntityId}
                      onClick={() => void handleConfirmMirror()}
                      className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 px-4 py-2 font-bold text-white shadow-sm"
                    >
                      {busy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <ArrowLeftRight className="h-3.5 w-3.5" />}
                      {busy
                        ? "Mirroring..."
                        : `Yes, Save ${info.mirrorTargetType} in ${selectedSibling?.company_code || "Subsidiary"} ✓`}
                    </button>
                  </div>
                </div>
              )}

              {(!info.eligible || info.existingMirror || info.siblings.length === 0) && (
                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={onClose}
                    className="rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-4 py-1.5 font-semibold text-slate-700"
                  >
                    Close
                  </button>
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}
