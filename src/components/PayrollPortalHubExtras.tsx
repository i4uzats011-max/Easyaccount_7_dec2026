"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Download,
  FileWarning,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  computePfEsiComplianceStatus,
  parseEmployeeBulkCsv,
  type EmployeePayInput,
  type ParsedEmployeeCsvRow,
  type PayrollNoticeForm,
} from "@/lib/payroll-statutory";
import type { StatutoryPayrollConfig } from "@/lib/features";

interface ChallanRow {
  id: string;
  authority: "EPFO" | "ESIC";
  monthKey: string;
  challanRef: string;
  amountPaid: number;
  paidDate: string;
  status: "PENDING" | "PAID" | "DELAYED";
  notes?: string;
}

interface NoticeRow {
  id: string;
  formType: PayrollNoticeForm;
  referenceNo: string;
  periodLabel: string;
  demandAmount: number;
  dueDate: string;
  status: "OPEN" | "REPLIED" | "CLOSED";
  replyDraft?: string;
  updatedAt: string;
}

export function PayrollComplianceBanner({
  employees,
  monthKey,
  config,
}: {
  employees: EmployeePayInput[];
  monthKey: string;
  config: StatutoryPayrollConfig;
}) {
  const s = computePfEsiComplianceStatus(employees, monthKey, undefined, config);
  return (
    <div
      className={`rounded-xl border p-3.5 text-xs flex flex-wrap items-center justify-between gap-3 ${
        s.isOverdue
          ? "border-rose-300 bg-rose-50 text-rose-950"
          : s.daysToDue <= 5
            ? "border-amber-300 bg-amber-50 text-amber-950"
            : "border-emerald-200 bg-emerald-50/70 text-emerald-950"
      }`}
    >
      <div className="space-y-0.5 min-w-0">
        <div className="font-bold flex flex-wrap items-center gap-2">
          {s.isOverdue ? (
            <AlertTriangle className="h-4 w-4 text-rose-600 shrink-0" />
          ) : (
            <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          )}
          <span>
            EPF / ESIC Statutory Due Date: <span className="font-mono">{s.dueDateIso}</span>{" "}
            {s.isOverdue
              ? `(${Math.abs(s.daysToDue)}d OVERDUE — Sec 36(1)(va) permanent disallowance risk!)`
              : `(${s.daysToDue} days remaining)`}
          </span>
        </div>
        <div className="text-[11px] opacity-85">
          ESIC Period: {s.esicContributionPeriod} • Headcount: <b>{s.activeHeadcount}</b>{" "}
          {s.epfMandatoryAlert ? "• EPF Mandatory (20+)" : s.esicMandatoryAlert ? "• ESIC Mandatory (10+)" : "• Voluntary/Below Threshold"}
        </div>
      </div>
      <div className="flex flex-wrap gap-2 text-[11px] font-semibold shrink-0">
        {s.missingUanCount > 0 && (
          <span className="rounded-full bg-rose-100 border border-rose-300 px-2.5 py-0.5 text-rose-800">
            {s.missingUanCount} Missing UAN
          </span>
        )}
        {s.missingEsicIpCount > 0 && (
          <span className="rounded-full bg-amber-100 border border-amber-300 px-2.5 py-0.5 text-amber-900">
            {s.missingEsicIpCount} Missing ESIC IP
          </span>
        )}
        {s.missingUanCount === 0 && s.missingEsicIpCount === 0 && (
          <span className="rounded-full bg-white border border-emerald-300 px-2.5 py-0.5 text-emerald-800">
            KYC Complete ✓
          </span>
        )}
      </div>
    </div>
  );
}

export function PayrollBulkCsvImportBox({
  tenantId,
  entityId,
  onImported,
  onStatus,
  onError,
}: {
  tenantId: string;
  entityId: string;
  onImported: () => Promise<void>;
  onStatus: (m: string) => void;
  onError: (m: string | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [parsed, setParsed] = useState<ParsedEmployeeCsvRow[]>([]);
  const [parseErr, setParseErr] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  async function handleFile(file: File | null) {
    if (!file) return;
    try {
      const text = await file.text();
      const res = parseEmployeeBulkCsv(text);
      setParsed(res.rows);
      setParseErr(res.errors);
    } catch (err) {
      setParsed([]);
      setParseErr([err instanceof Error ? err.message : "Could not read CSV file"]);
    }
  }

  function downloadTemplate() {
    const csv = "emp_code,full_name,pan,uan,esic_ip,basic,da,hra,conveyance,special,doj,bank_acc,ifsc,department,designation\nEMP001,Sample Employee,ABCDE1234F,101234567890,3112345678,15000,0,5000,1000,0,2026-04-01,123456789012,SBIN0001234,Operations,Executive";
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "Employee_Bulk_Import_Template.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function commitImport() {
    if (parsed.length === 0) return;
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/accounting/payroll", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "BULK_IMPORT_EMPLOYEES",
          tenantId,
          entityId,
          rows: parsed,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Bulk import failed");
      onStatus(`Bulk imported employees: ${j.createdCount} created, ${j.updatedCount} updated ✓`);
      setParsed([]);
      setOpen(false);
      await onImported();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Bulk import failed");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-2 text-xs font-semibold text-[#4c3cce] hover:bg-indigo-100"
      >
        <Upload className="h-3.5 w-3.5" /> Bulk CSV Import
      </button>
    );
  }

  return (
    <div className="w-full rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 space-y-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-bold text-slate-900">Bulk Import Employees via CSV (Form 11 / UAN / ESIC)</span>
        <div className="flex gap-2">
          <button type="button" onClick={downloadTemplate} className="underline text-[#4c3cce] font-semibold">
            Download Template CSV
          </button>
          <button type="button" onClick={() => setOpen(false)} className="text-slate-500 hover:text-slate-800">
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>
      <input
        type="file"
        accept=".csv,text/csv"
        onChange={(e) => void handleFile(e.target.files?.[0] || null)}
        className="text-xs"
      />
      {parseErr.length > 0 && <div className="text-rose-700 font-semibold">{parseErr.join(" • ")}</div>}
      {parsed.length > 0 && (
        <div className="space-y-2">
          <div className="text-emerald-800 font-semibold">
            Ready to import {parsed.length} employee(s) ({parsed.filter((p) => p.warnings.length > 0).length} with validation hints).
          </div>
          <div className="max-h-36 overflow-y-auto bg-white rounded border border-slate-200 divide-y text-[11px]">
            {parsed.slice(0, 20).map((p, i) => (
              <div key={i} className="px-2.5 py-1 flex flex-wrap justify-between gap-2">
                <span><b>{p.empCode}</b> — {p.fullName} (Basic ₹{p.basicSalary})</span>
                <span className={p.warnings.length > 0 ? "text-amber-700" : "text-emerald-700"}>
                  {p.warnings.length > 0 ? p.warnings.join(", ") : "OK ✓"}
                </span>
              </div>
            ))}
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={() => void commitImport()}
            className="rounded-lg bg-[#4c3cce] px-3.5 py-1.5 font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
          >
            {busy ? "Importing..." : `Confirm Import (${parsed.length} Employees)`}
          </button>
        </div>
      )}
    </div>
  );
}

export function PayrollPortalChallansAndNotices({
  tenantId,
  entityId,
  monthKey,
  epfCode,
  esicCode,
  onStatus,
  onError,
}: {
  tenantId: string;
  entityId: string;
  monthKey: string;
  epfCode?: string;
  esicCode?: string;
  onStatus: (m: string) => void;
  onError: (m: string | null) => void;
}) {
  const [challans, setChallans] = useState<ChallanRow[]>([]);
  const [notices, setNotices] = useState<NoticeRow[]>([]);
  const [busy, setBusy] = useState(false);

  // Challan form
  const [cAuth, setCAuth] = useState<"EPFO" | "ESIC">("EPFO");
  const [cRef, setCRef] = useState("");
  const [cAmt, setCAmt] = useState("");
  const [cDate, setCDate] = useState(() => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10));

  // Notice form
  const [nForm, setNForm] = useState<PayrollNoticeForm>("EPFO_7A");
  const [nRef, setNRef] = useState("");
  const [nPeriod, setNPeriod] = useState("");
  const [nAmt, setNAmt] = useState("");
  const [nDue, setNDue] = useState(() => new Date(Date.now() + 5.5 * 3600 * 1000 + 15 * 86400000).toISOString().slice(0, 10));

  // Reply studio modal
  const [replyNotice, setReplyNotice] = useState<NoticeRow | null>(null);
  const [replyText, setReplyText] = useState("");

  useEffect(() => {
    if (!replyNotice) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        setReplyNotice(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [replyNotice]);

  const load = useCallback(async () => {
    if (!tenantId || !entityId) return;
    setChallans([]);
    setNotices([]);
    try {
      const res = await fetch(
        `/api/payroll/portal-hub?tenantId=${encodeURIComponent(tenantId)}&entityId=${encodeURIComponent(entityId)}`,
        { cache: "no-store" }
      );
      const j = await res.json().catch(() => ({}));
      if (!res.ok) {
        onError(typeof j.error === "string" ? j.error : `Failed to load payroll portal hub (HTTP ${res.status})`);
        return;
      }
      setChallans(j.store?.challans || []);
      setNotices(j.store?.notices || []);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load payroll portal hub");
    }
  }, [tenantId, entityId, onError]);

  useEffect(() => {
    const t = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(t);
  }, [load]);

  async function mutate(payload: Record<string, unknown>, okMsg: string) {
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/payroll/portal-hub", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId, entityId, ...payload }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Failed");
      if (j.store) {
        setChallans(j.store.challans || []);
        setNotices(j.store.notices || []);
      }
      onStatus(okMsg);
      return j;
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function openDraftReply(n: NoticeRow) {
    setReplyNotice(n);
    setReplyText(n.replyDraft || "Generating reply draft...");
    if (n.replyDraft) return;
    try {
      const res = await fetch("/api/payroll/portal-hub", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId,
          action: "DRAFT_NOTICE_REPLY",
          formType: n.formType,
          referenceNo: n.referenceNo,
          periodLabel: n.periodLabel,
          demandAmount: n.demandAmount,
          establishmentCode: n.formType.startsWith("EPFO_") ? epfCode || "" : esicCode || "",
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.draft?.letterText) {
        setReplyText(j.draft.letterText);
      } else {
        setReplyText(
          typeof j.error === "string" && j.error
            ? `Could not generate draft: ${j.error}`
            : `Unable to generate reply draft (HTTP ${res.status}).`
        );
      }
    } catch {
      setReplyText("Unable to draft reply.");
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs pb-24">
      {/* Challan Payment Register */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-bold text-slate-900">EPF TRRN &amp; ESIC Challan Payment Register</h4>
          <button type="button" onClick={() => void load()} className="text-[#4c3cce]" title="Refresh">
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <select value={cAuth} onChange={(e) => setCAuth(e.target.value as "EPFO" | "ESIC")} className="rounded border border-slate-300 px-2 py-1.5">
            <option value="EPFO">EPFO TRRN</option>
            <option value="ESIC">ESIC Challan</option>
          </select>
          <input value={cRef} onChange={(e) => setCRef(e.target.value.toUpperCase())} placeholder="TRRN / Challan No." className="rounded border border-slate-300 px-2 py-1.5 font-mono uppercase" />
          <input type="number" min={0} value={cAmt} onChange={(e) => setCAmt(e.target.value)} placeholder="Amount ₹" className="rounded border border-slate-300 px-2 py-1.5 font-mono" />
          <input type="date" value={cDate} onChange={(e) => setCDate(e.target.value)} className="rounded border border-slate-300 px-2 py-1.5 font-mono" />
        </div>
        <button
          type="button"
          disabled={busy || !cRef.trim()}
          onClick={async () => {
            const ok = await mutate(
              { action: "UPSERT_CHALLAN", challan: { authority: cAuth, monthKey, challanRef: cRef.trim(), amountPaid: Math.max(0, Number(cAmt) || 0), paidDate: cDate, status: "PAID" } },
              `Saved ${cAuth} challan ${cRef.trim()} ✓`
            );
            if (ok) {
              setCRef("");
              setCAmt("");
            }
          }}
          className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
        >
          Log Paid Challan
        </button>
        <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg max-h-48 overflow-y-auto">
          {challans.length === 0 ? (
            <div className="p-3 text-slate-400 text-center">No challans logged yet.</div>
          ) : (
            challans.map((c) => (
              <div key={c.id} className="px-3 py-2 flex items-center justify-between gap-2">
                <div>
                  <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce] mr-1.5">{c.authority}</span>
                  <span className="font-mono font-semibold">{c.challanRef}</span> • {c.monthKey} ({c.paidDate})
                </div>
                <div className="flex items-center gap-2">
                  <span className="font-mono font-bold text-emerald-700">₹{Number(c.amountPaid).toLocaleString("en-IN")}</span>
                  <button type="button" aria-label={`Delete challan ${c.challanRef}`} onClick={() => { if (!window.confirm(`Delete challan ${c.challanRef}?`)) return; void mutate({ action: "DELETE_CHALLAN", id: c.id }, "Removed challan"); }} className="text-rose-500">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* EPFO / ESIC Notices & Reply Studio */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
            <FileWarning className="h-4 w-4 text-amber-600" /> EPFO / ESIC Notices &amp; Reply Studio
          </h4>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <select value={nForm} onChange={(e) => setNForm(e.target.value as PayrollNoticeForm)} className="rounded border border-slate-300 px-2 py-1.5">
            <option value="EPFO_7A">EPFO Sec 7A</option>
            <option value="EPFO_14B">EPFO Sec 14B</option>
            <option value="EPFO_7Q">EPFO Sec 7Q</option>
            <option value="EPFO_ECR_MISMATCH">ECR Mismatch</option>
            <option value="ESIC_C18">ESIC C-18</option>
            <option value="ESIC_C19">ESIC C-19</option>
            <option value="ESIC_D18">ESIC D-18</option>
            <option value="ESIC_INSPECTION">ESIC Inspection</option>
          </select>
          <input value={nRef} onChange={(e) => setNRef(e.target.value)} placeholder="Notice Ref No." className="rounded border border-slate-300 px-2 py-1.5 font-mono" />
          <input value={nPeriod} onChange={(e) => setNPeriod(e.target.value)} placeholder={`Period (${monthKey})`} className="rounded border border-slate-300 px-2 py-1.5 font-mono" />
          <input type="number" min={0} value={nAmt} onChange={(e) => setNAmt(e.target.value)} placeholder="Demand ₹" className="rounded border border-slate-300 px-2 py-1.5 font-mono" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <input type="date" value={nDue} onChange={(e) => setNDue(e.target.value)} className="rounded border border-slate-300 px-2 py-1.5 font-mono" />
          <button
            type="button"
            disabled={busy || !nRef.trim()}
            onClick={async () => {
              const ok = await mutate(
                { action: "UPSERT_NOTICE", notice: { formType: nForm, referenceNo: nRef.trim(), periodLabel: nPeriod || monthKey, demandAmount: Math.max(0, Number(nAmt) || 0), dueDate: nDue, status: "OPEN" } },
                `Logged notice ${nRef.trim()} ✓`
              );
              if (ok) {
                setNRef("");
                setNAmt("");
              }
            }}
            className="rounded-lg bg-slate-900 px-3 py-1.5 font-semibold text-white hover:bg-slate-800 disabled:opacity-50"
          >
            Log Notice
          </button>
        </div>
        <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg max-h-48 overflow-y-auto">
          {notices.length === 0 ? (
            <div className="p-3 text-slate-400 text-center">No EPFO/ESIC notices logged.</div>
          ) : (
            notices.map((n) => (
              <div key={n.id} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 mr-1.5">{n.formType.replace("_", " ")}</span>
                  <span className="font-mono font-semibold">{n.referenceNo}</span> • ₹{Number(n.demandAmount).toLocaleString("en-IN")}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void openDraftReply(n)}
                    className="rounded border border-indigo-300 bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                  >
                    Draft Reply
                  </button>
                  <button type="button" aria-label={`Delete notice ${n.referenceNo}`} onClick={() => { if (!window.confirm(`Delete notice ${n.referenceNo}?`)) return; void mutate({ action: "DELETE_NOTICE", id: n.id }, "Removed notice"); }} className="text-rose-500">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Notice Reply Modal */}
      {replyNotice && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-2xl bg-white rounded-2xl shadow-2xl overflow-hidden border border-slate-200">
            <div className="bg-[#1c1f2e] text-white px-5 py-3 flex items-center justify-between">
              <span className="font-bold text-sm">
                EPFO / ESIC Notice Reply Draft — {replyNotice.formType.replace("_", " ")} ({replyNotice.referenceNo})
              </span>
              <button type="button" aria-label="Close notice reply dialog" onClick={() => setReplyNotice(null)} className="text-slate-300 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <textarea
                rows={14}
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                className="w-full rounded-lg border border-slate-300 p-3 font-mono text-[11px] leading-relaxed"
              />
              <div className="flex flex-wrap justify-between gap-2">
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      if (navigator.clipboard?.writeText) {
                        navigator.clipboard.writeText(replyText).then(
                          () => onStatus("Copied reply draft to clipboard ✓"),
                          () => onError("Clipboard permission denied")
                        );
                      } else {
                        onError("Clipboard unavailable");
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 font-semibold"
                  >
                    <Copy className="h-3.5 w-3.5" /> Copy
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const blob = new Blob([replyText], { type: "text/plain;charset=utf-8" });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = `Reply_${replyNotice.formType}_${replyNotice.referenceNo.replace(/[^A-Za-z0-9_-]/g, "_")}.txt`;
                      document.body.appendChild(a);
                      a.click();
                      a.remove();
                      setTimeout(() => URL.revokeObjectURL(url), 1000);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-1.5 font-semibold"
                  >
                    <Download className="h-3.5 w-3.5" /> Download .txt
                  </button>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    const res = await mutate(
                      { action: "UPSERT_NOTICE", notice: { ...replyNotice, status: "REPLIED", replyDraft: replyText } },
                      `Saved reply draft for ${replyNotice.referenceNo} ✓`
                    );
                    if (res) setReplyNotice(null);
                  }}
                  className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-bold text-white hover:bg-[#3f31b8]"
                >
                  Save Draft &amp; Mark REPLIED
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
