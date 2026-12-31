"use client";

import { useCallback, useEffect, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import {
  AlertTriangle,
  CheckCircle2,
  FileSearch,
  RefreshCw,
  Scale,
  ShieldCheck,
  Upload,
} from "lucide-react";

interface EntityBalanceCheck {
  entityId: string;
  companyCode: string;
  companyName: string;
  entityRole: string;
  openDr: number;
  openCr: number;
  openDiff: number;
  openDiffSide: "BALANCED" | "DR_SHORT" | "CR_SHORT";
  txnDr: number;
  txnCr: number;
  txnDiff: number;
  imbalancedVoucherCount: number;
  status: string;
  anomalyScore: number;
}

interface DrCrModelReport {
  checkedAt: string;
  overallStatus: "HEALTHY" | "ATTENTION" | "CRITICAL";
  healthScorePct: number;
  entitiesChecked: number;
  entitiesBalancedTxns: number;
  entitiesOpeningMismatch: number;
  totalImbalancedVouchers: number;
  consolidatedTxnDr: number;
  consolidatedTxnCr: number;
  consolidatedTxnDiff: number;
  consolidatedOpenDr: number;
  consolidatedOpenCr: number;
  consolidatedOpenDiff: number;
  entityChecks: EntityBalanceCheck[];
  recommendation: string;
}

interface AnomalyFieldDiff {
  field: string;
  pdfValue: string;
  entryValue: string;
  diffAmountInr?: number;
  severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  explanation: string;
}

interface VoucherAnomalyRecord {
  id: string;
  entityId: string;
  companyCode: string;
  voucherId: string;
  voucherNumber: string;
  voucherType: string;
  postingDate: string;
  partyName: string;
  entryTotalAmount: number;
  entryCreatedBy: string;
  anomalySource: string;
  fileName?: string;
  anomalyScore: number;
  severity: "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
  summary: string;
  fieldDiffs: AnomalyFieldDiff[];
  detectedAt: string;
  userVerifiedBy?: string;
  userVerifiedAt?: string;
  userNote?: string;
  auditVerifiedBy?: string;
  auditVerifiedAt?: string;
  auditNote?: string;
  fullyVerified: boolean;
}

interface AnomalyApiResponse {
  ok: boolean;
  drCrModel: DrCrModelReport;
  pdfAnomalyModel: {
    lastScanAt: string;
    counts: {
      totalActive: number;
      pendingBoth: number;
      awaitingAudit: number;
      awaitingUser: number;
      fullyVerified: number;
    };
    records: VoucherAnomalyRecord[];
  };
}

function fmt(n: number) {
  return Math.abs(n).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

/**
 * Dual-Panel ML Anomaly & Double-Entry Equality Console.
 * Used in BOTH:
 *  - User Panel (role="USER") — Creator verifies their own entries' PDF vs Entry diffs
 *  - Audit Panel (role="AUDIT") — Auditor independently verifies & clears after BOTH sign off
 */
export function DualAnomalyMonitorPanel({
  tenantId,
  role,
  compact = false,
  onOpenVoucher,
}: {
  tenantId: string;
  role: "USER" | "AUDIT";
  compact?: boolean;
  onOpenVoucher?: (voucherId: string) => void;
}) {
  const [data, setData] = useState<AnomalyApiResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [includeVerified, setIncludeVerified] = useState(false);
  const [verifyNote, setVerifyNote] = useState("");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [uploadVoucherId, setUploadVoucherId] = useState("");
  const [uploadBusy, setUploadBusy] = useState(false);

  const load = useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        tenantId,
        scope: role === "USER" ? "user" : "audit",
        includeVerified: includeVerified ? "1" : "0",
      });
      const res = await fetch(`/api/ml/anomaly-monitor?${qs.toString()}`, { cache: "no-store" });
      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as { error?: string };
        setStatusMsg(errJson.error || `Failed to load anomaly monitor (HTTP ${res.status})`);
        return;
      }
      const json = (await res.json().catch(() => ({}))) as AnomalyApiResponse;
      if (json.ok) setData(json);
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Failed to load anomaly monitor");
    } finally {
      setLoading(false);
    }
  }, [tenantId, role, includeVerified]);

  useEffect(() => {
    const t = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(t);
  }, [load]);

  async function runFullScan() {
    setScanning(true);
    setStatusMsg(null);
    try {
      const res = await fetch("/api/ml/anomaly-monitor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "run_full_scan", tenantId }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok) {
        setStatusMsg(`ML Scan complete — ${json.totalActive} active anomaly item(s), Dr/Cr health ${json.drCrModel?.healthScorePct ?? 100}%.`);
        await load();
      } else {
        setStatusMsg(json.error || "Scan failed");
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Scan request failed");
    } finally {
      setScanning(false);
    }
  }

  async function verifyAnomaly(anomalyId: string) {
    setStatusMsg(null);
    try {
      const res = await fetch("/api/ml/anomaly-monitor", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "verify_anomaly",
          tenantId,
          anomalyId,
          role,
          note: verifyNote.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok) {
        setStatusMsg(json.message);
        setVerifyNote("");
        await load();
      } else {
        setStatusMsg(json.error || "Verification failed");
      }
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "Verification request failed");
    }
  }

  async function handlePdfUpload(file: File, voucherId: string) {
    setUploadBusy(true);
    setStatusMsg(null);
    try {
      const fd = new FormData();
      fd.set("tenantId", tenantId);
      fd.set("voucherId", voucherId);
      fd.set("file", file);
      const res = await fetch("/api/ml/anomaly-monitor", {
        method: "POST",
        body: fd,
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatusMsg(json.error || `PDF comparison failed (HTTP ${res.status})`);
        return;
      }
      setStatusMsg(json.message || "PDF compared.");
      setUploadVoucherId("");
      await load();
    } catch (err) {
      setStatusMsg(err instanceof Error ? err.message : "PDF comparison failed");
    } finally {
      setUploadBusy(false);
    }
  }

  const drCr = data?.drCrModel;
  const pdf = data?.pdfAnomalyModel;
  const records = pdf?.records ?? [];

  return (
    <div className="space-y-4 text-xs">
      {/* Header */}
      <div className="rounded-xl border border-indigo-200 bg-gradient-to-r from-[#1c1f2e] to-[#4c3cce] text-white p-3.5 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <div className="h-8 w-8 shrink-0 rounded-lg bg-white/15 flex items-center justify-center">
            {role === "AUDIT" ? (
              <ShieldCheck className="h-4 w-4 text-emerald-300" />
            ) : (
              <FileSearch className="h-4 w-4 text-amber-300" />
            )}
          </div>
          <div>
            <div className="font-bold text-xs sm:text-sm">
              {role === "AUDIT"
                ? "Audit Panel — ML Dr/Cr Guard & PDF ↔ Entry Anomaly Queue"
                : "User Panel — My Entry PDF ↔ Voucher Verification Queue"}
            </div>
            <div className="text-[11px] text-indigo-200">
              AI Highlight-Only Policy: Confirmed entries are permanently locked from AI edits. Anomaly clears ONLY after BOTH User &amp; Auditor click Verify &amp; Done.
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <label className="inline-flex items-center gap-1 rounded-lg bg-white/10 px-2 py-1 text-[10px] cursor-pointer">
            <input
              type="checkbox"
              checked={includeVerified}
              onChange={(e) => setIncludeVerified(e.target.checked)}
            />
            Show Cleared
          </label>
          <button
            type="button"
            disabled={scanning || loading}
            onClick={() => void runFullScan()}
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 px-3 py-1.5 font-bold text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`} />
            {scanning ? "Scanning..." : "Run ML Scan"}
          </button>
        </div>
      </div>

      {statusMsg && (
        <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-[11px] font-semibold text-indigo-900">
          {statusMsg}
        </div>
      )}

      {/* Model #1: Continuous Debit-Credit Balance Equality ML Guard */}
      {drCr && (
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-bold text-slate-900">
              <Scale className="h-4 w-4 text-[#4c3cce]" />
              <span>Continuous Dr = Cr Balance ML Guard (<code>dr_cr_balance_ml</code>)</span>
            </div>
            <span
              className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${
                drCr.overallStatus === "HEALTHY"
                  ? "bg-emerald-100 text-emerald-800"
                  : drCr.overallStatus === "ATTENTION"
                    ? "bg-amber-100 text-amber-900"
                    : "bg-rose-100 text-rose-800"
              }`}
            >
              {drCr.overallStatus} • Health {drCr.healthScorePct}%
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-2">
              <div className="text-[10px] text-slate-500">Txns Balanced Cos</div>
              <div className="font-mono font-bold text-emerald-700">
                {drCr.entitiesBalancedTxns} / {drCr.entitiesChecked}
              </div>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-2">
              <div className="text-[10px] text-slate-500">Consolidated Txn Diff</div>
              <div className={`font-mono font-bold ${Math.abs(drCr.consolidatedTxnDiff) <= 0.01 ? "text-emerald-700" : "text-rose-700"}`}>
                ₹{fmt(drCr.consolidatedTxnDiff)}
              </div>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-2">
              <div className="text-[10px] text-slate-500">Opening Mismatch Cos</div>
              <div className={`font-mono font-bold ${drCr.entitiesOpeningMismatch === 0 ? "text-emerald-700" : "text-amber-800"}`}>
                {drCr.entitiesOpeningMismatch}
              </div>
            </div>
            <div className="rounded-lg bg-slate-50 border border-slate-200 p-2">
              <div className="text-[10px] text-slate-500">Imbalanced Vouchers</div>
              <div className={`font-mono font-bold ${drCr.totalImbalancedVouchers === 0 ? "text-emerald-700" : "text-rose-700"}`}>
                {drCr.totalImbalancedVouchers}
              </div>
            </div>
          </div>

          <div className="text-[11px] text-slate-600">{drCr.recommendation}</div>

          {!compact && drCr.entityChecks.length > 0 && (
            <div className="overflow-x-auto rounded-lg border border-slate-200 max-h-56">
              <table className="w-full text-[11px] font-mono">
                <thead className="bg-slate-100 text-slate-700 sticky top-0">
                  <tr>
                    <th className="px-2 py-1.5 text-left font-sans">Company</th>
                    <th className="px-2 py-1.5 text-right">Open Dr</th>
                    <th className="px-2 py-1.5 text-right">Open Cr</th>
                    <th className="px-2 py-1.5 text-right">Open Diff</th>
                    <th className="px-2 py-1.5 text-right">Txn Diff</th>
                    <th className="px-2 py-1.5 text-center font-sans min-w-[140px]">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {drCr.entityChecks.map((ec) => (
                    <tr key={ec.entityId} className={ec.status === "BALANCED" ? "" : "bg-amber-50/60"}>
                      <td className="px-2 py-1 font-sans font-semibold">{ec.companyCode} — {ec.companyName}</td>
                      <td className="px-2 py-1 text-right">₹{fmt(ec.openDr)}</td>
                      <td className="px-2 py-1 text-right">₹{fmt(ec.openCr)}</td>
                      <td className={`px-2 py-1 text-right font-bold ${Math.abs(ec.openDiff) > 0.01 ? "text-amber-800" : "text-emerald-700"}`}>
                        {Math.abs(ec.openDiff) > 0.01 ? `₹${fmt(ec.openDiff)} (${ec.openDiffSide})` : "0.00"}
                      </td>
                      <td className={`px-2 py-1 text-right font-bold ${Math.abs(ec.txnDiff) > 0.01 ? "text-rose-700" : "text-emerald-700"}`}>
                        {Math.abs(ec.txnDiff) > 0.01 ? `₹${fmt(ec.txnDiff)}` : "0.00"}
                      </td>
                      <td className="px-2 py-1 text-center font-sans">
                        <span className={`inline-block whitespace-nowrap rounded px-1.5 py-0.5 text-[9px] font-bold ${ec.status === "BALANCED" ? "bg-emerald-100 text-emerald-800" : ec.status === "OPENING_MISMATCH" ? "bg-amber-100 text-amber-900" : "bg-rose-100 text-rose-800"}`}>
                          {ec.status}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Model #2: PDF vs Entry Anomaly Exception Queue (Dual Sign-Off) */}
      <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-bold text-slate-900 flex items-center gap-1.5">
              <AlertTriangle className="h-4 w-4 text-amber-600" />
              <span>PDF ↔ Entry Anomaly Queue (<code>pdf_entry_anomaly_ml</code>)</span>
            </div>
            <div className="text-[11px] text-slate-500">
              Pending Both: <b>{pdf?.counts.pendingBoth ?? 0}</b> • Awaiting Audit: <b>{pdf?.counts.awaitingAudit ?? 0}</b> • Awaiting User: <b>{pdf?.counts.awaitingUser ?? 0}</b> • Fully Verified: <b>{pdf?.counts.fullyVerified ?? 0}</b>
            </div>
          </div>
          <input
            value={verifyNote}
            onChange={(e) => setVerifyNote(e.target.value)}
            placeholder="Optional remark before clicking Verify & Done..."
            className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-[11px] w-full sm:w-auto sm:min-w-[265px]"
          />
        </div>

        {records.length === 0 ? (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-center text-emerald-900 flex flex-col items-center gap-1">
            <CheckCircle2 className="h-5 w-5 text-emerald-600" />
            <div className="font-semibold">
              {pdf?.lastScanAt
                ? "Zero unverified anomalies in queue."
                : "Click 'Run ML Scan' above to inspect vouchers for PDF, tax math, and duplicate anomalies."}
            </div>
          </div>
        ) : (
          <div className="space-y-2.5 max-h-[460px] overflow-y-auto">
            {records.slice(0, compact ? 8 : 50).map((rec) => {
              const mySigned = role === "USER" ? Boolean(rec.userVerifiedAt) : Boolean(rec.auditVerifiedAt);
              return (
                <div
                  key={rec.id}
                  className={`rounded-xl border p-3 space-y-2 ${
                    rec.fullyVerified
                      ? "border-emerald-200 bg-emerald-50/40"
                      : rec.severity === "CRITICAL"
                        ? "border-rose-300 bg-rose-50/40"
                        : "border-amber-200 bg-amber-50/30"
                  }`}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5 font-bold text-slate-900">
                        <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${rec.severity === "CRITICAL" ? "bg-rose-600 text-white" : rec.severity === "HIGH" ? "bg-amber-600 text-white" : "bg-slate-600 text-white"}`}>
                          {rec.severity}
                        </span>
                        <span>{rec.companyCode} • {rec.voucherNumber} ({rec.voucherType})</span>
                        <span className="font-normal text-slate-500">{formatDateDdMmYy(rec.postingDate)}</span>
                        {rec.partyName && <span className="text-[#4c3cce]">— {rec.partyName}</span>}
                      </div>
                      <div className="text-[11px] text-slate-700">{rec.summary}</div>
                      <div className="text-[10px] text-slate-500">
                        Entry Total: <b>₹{fmt(rec.entryTotalAmount)}</b> • Created by: <code>{rec.entryCreatedBy || "legacy"}</code> • Source: <code>{rec.anomalySource}</code>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {onOpenVoucher && (
                        <button
                          type="button"
                          onClick={() => onOpenVoucher(rec.voucherId)}
                          className="rounded-lg border border-indigo-200 bg-white px-2 py-1 text-[10px] font-semibold text-[#4c3cce] hover:bg-indigo-50"
                        >
                          Open Voucher
                        </button>
                      )}
                      <label className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer">
                        <Upload className="h-3 w-3" />
                        {uploadBusy && uploadVoucherId === rec.voucherId ? "Checking..." : "Compare PDF"}
                        <input
                          type="file"
                          accept="application/pdf,image/*"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) {
                              setUploadVoucherId(rec.voucherId);
                              void handlePdfUpload(f, rec.voucherId);
                            }
                            e.target.value = "";
                          }}
                        />
                      </label>
                      {!mySigned && (
                        <button
                          type="button"
                          onClick={() => void verifyAnomaly(rec.id)}
                          className="rounded-lg bg-emerald-600 hover:bg-emerald-700 px-2.5 py-1 text-[10px] font-bold text-white"
                        >
                          ✓ Verify &amp; Done ({role === "USER" ? "User" : "Audit"})
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Side-by-side PDF vs Entry exact difference table */}
                  {rec.fieldDiffs.length > 0 && (
                    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
                      <table className="w-full text-[11px]">
                        <thead className="bg-slate-100 text-slate-600 border-b">
                          <tr>
                            <th className="px-2 py-1 text-left">Field</th>
                            <th className="px-2 py-1 text-left">PDF Document Value</th>
                            <th className="px-2 py-1 text-left">Accounting Entry Value</th>
                            <th className="px-2 py-1 text-right">Diff ₹</th>
                            <th className="px-2 py-1 text-left">Reason / Risk</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {rec.fieldDiffs.map((fd, i) => (
                            <tr key={i}>
                              <td className="px-2 py-1 font-semibold">{fd.field}</td>
                              <td className="px-2 py-1 font-mono text-indigo-800">{fd.pdfValue}</td>
                              <td className="px-2 py-1 font-mono text-slate-900">{fd.entryValue}</td>
                              <td className="px-2 py-1 text-right font-mono font-bold text-rose-700">
                                {typeof fd.diffAmountInr === "number" ? `₹${fmt(fd.diffAmountInr)}` : "—"}
                              </td>
                              <td className="px-2 py-1 text-slate-600">{fd.explanation}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {/* Dual Sign-Off Status Strip */}
                  <div className="flex flex-wrap items-center gap-3 pt-0.5 text-[10px]">
                    <span className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold ${rec.userVerifiedAt ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>
                      {rec.userVerifiedAt ? `✓ User Verified (${rec.userVerifiedBy})` : "⏳ Pending User Verification"}
                    </span>
                    <span className={`inline-flex items-center gap-1 rounded px-2 py-0.5 font-semibold ${rec.auditVerifiedAt ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>
                      {rec.auditVerifiedAt ? `✓ Audit Verified (${rec.auditVerifiedBy})` : "⏳ Pending Audit Verification"}
                    </span>
                    {rec.fullyVerified && (
                      <span className="font-bold text-emerald-700">Cleared from Active Exceptions ✓</span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
