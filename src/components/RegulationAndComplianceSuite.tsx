"use client";

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Download,
  FileCheck2,
  Mail,
  MessageSquare,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  XCircle,
} from "lucide-react";

interface RegCheckRow {
  code: string;
  title: string;
  regulationSource: string;
  status: "PASS" | "WARN" | "FAIL";
  score: number;
  summary: string;
  evidence: Record<string, string | number | boolean>;
}

interface RegAuditResponse {
  overallScorePct: number;
  overallStatus: string;
  passCount: number;
  warnCount: number;
  failCount: number;
  auditedAt: string;
  checks: RegCheckRow[];
  aiAuditorVerdict?: {
    answer: string;
    modelUsed: string;
    providerUsed: string;
    latencyMs: number;
    failoverTrace: string[];
  };
}

interface CompliancePackResponse {
  autoBrsMatches: Array<{
    suspenseId: string;
    txnDate: string;
    description: string;
    amount: number;
    direction: "DEPOSIT" | "WITHDRAWAL";
    matchedVoucherId: string | null;
    matchedVoucherNumber: string | null;
    suggestedTargetAccountId: string | null;
    suggestedTargetAccountName: string;
    confidencePct: number;
    ruleApplied: string;
  }>;
  approvalQueue: Array<{
    voucherId: string;
    voucherNumber: string;
    voucherType: string;
    postingDate: string;
    partyName: string;
    totalAmount: number;
    status: string;
    triggerReason: string;
    severity: "CRITICAL" | "HIGH" | "MEDIUM";
  }>;
  vendorAlerts: Array<{
    id: string;
    alertType: string;
    partyName: string;
    voucherNumber: string;
    invoiceDate: string;
    daysElapsed: number;
    unpaidAmount: number;
    itcAtRisk: number;
    whatsappText: string;
    emailSubject: string;
    emailBody: string;
  }>;
  form3cdPack: {
    generatedAt: string;
    financialYear: string;
    clauses: Array<{
      clauseNo: string;
      heading: string;
      statutorySection: string;
      flaggedCount: number;
      amountInvolved: number;
      status: "REVIEW_REQUIRED" | "CLEAN";
      details: string;
    }>;
    clause44GstBreakup: {
      totalInwardExpenditure: number;
      fromGstRegisteredEntities: number;
      fromCompositionOrUnregistered: number;
      fromImports: number;
    };
  };
  recentAuditEvents: Array<{
    id: string;
    action_type: string;
    actor_email: string;
    previous_state: string;
    new_state: string;
    remarks: string;
    created_at: string;
  }>;
}

export function RegulationAuditorPanel({ tenantId }: { tenantId: string }) {
  const [audit, setAudit] = useState<RegAuditResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [aiLoading, setAiLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const loadScorecard = useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    setErr(null);
    try {
      const res = await fetch(`/api/developer/regulation-audit?tenantId=${encodeURIComponent(tenantId)}`, {
        cache: "no-store",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Audit failed");
      setAudit(json);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to run audit");
    } finally {
      setLoading(false);
    }
  }, [tenantId]);

  useEffect(() => {
    if (!tenantId) return;
    let cancelled = false;
    fetch(`/api/developer/regulation-audit?tenantId=${encodeURIComponent(tenantId)}`, {
      cache: "no-store",
    })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!cancelled && json) setAudit(json as RegAuditResponse);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tenantId]);

  async function runAiRegulationAudit() {
    if (!tenantId) return;
    setAiLoading(true);
    setErr(null);
    try {
      const res = await fetch("/api/developer/regulation-audit", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId, modelId: "myaccount-reg-auditor" }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "AI verdict failed");
      setAudit(json);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to run AI auditor");
    } finally {
      setAiLoading(false);
    }
  }

  return (
    <div className="rounded-xl border border-slate-700 bg-slate-900 p-5 text-slate-100 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold flex items-center gap-2 text-white">
            <ShieldCheck className="h-4 w-4 text-emerald-400" />
            AI Regulation &amp; Directive Compliance Auditor (`myaccount-reg-auditor` Gemma 4)
          </h3>
          <p className="text-xs text-slate-400">
            Independently audits DB double-entry math, unit locks, Edit Log, 180-day Rule 37, Income Tax, &amp; all 12 Directives in USER_INSTRUCTIONS_LOG.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void loadScorecard()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs font-semibold"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Re-Verify 10 Rules
          </button>
          <button
            type="button"
            onClick={() => void runAiRegulationAudit()}
            disabled={aiLoading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-white"
          >
            <Bot className="h-3.5 w-3.5" />
            {aiLoading ? "Running RegCheck AI..." : "Run RegCheck AI Verdict (Gemma 4)"}
          </button>
        </div>
      </div>

      {err && <div className="rounded-lg bg-rose-950/60 border border-rose-500/40 px-3 py-2 text-xs text-rose-200">{err}</div>}

      {audit && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="rounded-lg bg-slate-950 border border-slate-800 p-3">
              <div className="text-slate-400">Overall Compliance Score</div>
              <div className="text-xl font-bold text-emerald-400">{audit.overallScorePct}%</div>
              <div className="text-[11px] text-slate-400">{audit.overallStatus}</div>
            </div>
            <div className="rounded-lg bg-slate-950 border border-emerald-500/30 p-3">
              <div className="text-emerald-300">Passed Checks</div>
              <div className="text-xl font-bold text-white">{audit.passCount} / {audit.checks.length}</div>
            </div>
            <div className="rounded-lg bg-slate-950 border border-amber-500/30 p-3">
              <div className="text-amber-300">Statutory Warnings</div>
              <div className="text-xl font-bold text-white">{audit.warnCount}</div>
            </div>
            <div className="rounded-lg bg-slate-950 border border-rose-500/30 p-3">
              <div className="text-rose-300">Critical Failures</div>
              <div className="text-xl font-bold text-white">{audit.failCount}</div>
            </div>
          </div>

          {audit.aiAuditorVerdict && (
            <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/30 p-4 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="font-bold text-emerald-300 flex items-center gap-1.5">
                  <Sparkles className="h-4 w-4" /> AI Auditor Verdict ({audit.aiAuditorVerdict.modelUsed} via {audit.aiAuditorVerdict.providerUsed})
                </span>
                <span className="text-slate-400">{audit.aiAuditorVerdict.latencyMs} ms</span>
              </div>
              <div className="text-xs text-slate-100 whitespace-pre-wrap leading-relaxed">{audit.aiAuditorVerdict.answer}</div>
            </div>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {audit.checks.map((c) => (
              <div key={c.code} className="rounded-lg border border-slate-800 bg-slate-950/80 p-3 text-xs space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-white">
                    {c.code}: {c.title}
                  </span>
                  <span
                    className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                      c.status === "PASS"
                        ? "bg-emerald-500/20 text-emerald-300"
                        : c.status === "WARN"
                          ? "bg-amber-500/20 text-amber-300"
                          : "bg-rose-500/20 text-rose-300"
                    }`}
                  >
                    {c.status} ({c.score}%)
                  </span>
                </div>
                <div className="text-[11px] text-slate-400">{c.regulationSource}</div>
                <div className="text-slate-200">{c.summary}</div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

export function EnterpriseComplianceSuite({
  tenantId,
  selectedEntityId,
  onChanged,
}: {
  tenantId: string;
  selectedEntityId?: string;
  onChanged?: () => void;
}) {
  const [pack, setPack] = useState<CompliancePackResponse | null>(null);
  const [subTab, setSubTab] = useState<"form3cd" | "approval" | "autobrs" | "alerts">("form3cd");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const loadPack = useCallback(async () => {
    if (!tenantId) return;
    const qs = new URLSearchParams({ tenantId });
    if (selectedEntityId) qs.set("entityId", selectedEntityId);
    const res = await fetch(`/api/accounting/compliance-pack?${qs.toString()}`, { cache: "no-store" });
    if (res.ok) {
      setPack((await res.json()) as CompliancePackResponse);
    }
  }, [tenantId, selectedEntityId]);

  useEffect(() => {
    if (!tenantId) return;
    let cancelled = false;
    const qs = new URLSearchParams({ tenantId });
    if (selectedEntityId) qs.set("entityId", selectedEntityId);
    fetch(`/api/accounting/compliance-pack?${qs.toString()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (!cancelled && json) setPack(json as CompliancePackResponse);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tenantId, selectedEntityId]);

  async function handleMakerDecision(voucherId: string, decision: "APPROVE_POST" | "REJECT_CANCEL") {
    setBusyId(voucherId);
    setMsg(null);
    try {
      const res = await fetch("/api/accounting/compliance-pack", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId, action: "MAKER_CHECKER_DECISION", voucherId, decision }),
      });
      const json = await res.json();
      setMsg(res.ok ? `Voucher ${decision === "APPROVE_POST" ? "Approved & Posted" : "Cancelled"} (Audit trail recorded).` : json.error);
      await loadPack();
      onChanged?.();
    } finally {
      setBusyId(null);
    }
  }

  async function handleAutoReconcileBrs(suspenseId: string, targetAccountId: string | null) {
    if (!targetAccountId) return;
    setBusyId(suspenseId);
    setMsg(null);
    try {
      const res = await fetch("/api/accounting/bank-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId, suspenseId, targetAccountId }),
      });
      const json = await res.json();
      setMsg(res.ok ? `Auto-BRS Voucher Created: ${json.voucher?.voucher_number}` : json.error);
      await loadPack();
      onChanged?.();
    } finally {
      setBusyId(null);
    }
  }

  function downloadForm3cdJson() {
    if (!pack) return;
    const blob = new Blob([JSON.stringify(pack.form3cdPack, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `form-3cd-audit-pack-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  }

  if (!pack) return null;

  return (
    <div className="rounded-xl border border-slate-700 bg-slate-900 p-5 text-slate-100 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-bold text-white flex items-center gap-2">
            <FileCheck2 className="h-4 w-4 text-sky-400" />
            Enterprise Tax Audit &amp; Operations Cockpit (Form 3CD, Maker-Checker, Auto-BRS, 180-Day Alerts)
          </h3>
        </div>
        <button
          type="button"
          onClick={() => void loadPack()}
          className="inline-flex items-center gap-1 rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-semibold hover:bg-slate-700"
        >
          <RefreshCw className="h-3.5 w-3.5" /> Refresh Pack
        </button>
      </div>

      {msg && <div className="rounded-lg bg-emerald-950/60 border border-emerald-500/40 px-3 py-2 text-xs text-emerald-200">{msg}</div>}

      <div className="flex flex-wrap gap-2 text-xs">
        {(
          [
            ["form3cd", `Form 3CD Tax Audit (${pack.form3cdPack.clauses.length})`],
            ["approval", `Maker-Checker Queue (${pack.approvalQueue.length})`],
            ["autobrs", `Auto-BRS Rules (${pack.autoBrsMatches.length})`],
            ["alerts", `180d & 2B Vendor Alerts (${pack.vendorAlerts.length})`],
          ] as const
        ).map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            onClick={() => setSubTab(k)}
            className={`rounded-lg px-3 py-1.5 font-semibold border ${
              subTab === k
                ? "bg-sky-600 text-white border-sky-400"
                : "bg-slate-950 text-slate-300 border-slate-700 hover:bg-slate-800"
            }`}
          >
            {lbl}
          </button>
        ))}
      </div>

      {subTab === "form3cd" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-xs text-slate-300">
              Financial Year: <strong>{pack.form3cdPack.financialYear}</strong>
            </div>
            <button
              type="button"
              onClick={downloadForm3cdJson}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 text-xs font-semibold text-white"
            >
              <Download className="h-3.5 w-3.5" /> Export Form 3CD JSON Pack
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {pack.form3cdPack.clauses.map((cl) => (
              <div key={cl.clauseNo} className="rounded-lg border border-slate-800 bg-slate-950/80 p-3 space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-white">{cl.clauseNo} — {cl.heading}</span>
                  <span className={`rounded px-2 py-0.5 text-[10px] font-bold ${cl.status === "CLEAN" ? "bg-emerald-500/20 text-emerald-300" : "bg-amber-500/20 text-amber-300"}`}>
                    {cl.status}
                  </span>
                </div>
                <div className="text-[11px] text-slate-400">{cl.statutorySection} • Flagged: {cl.flaggedCount} • Exposure: ₹{cl.amountInvolved.toLocaleString("en-IN")}</div>
                <div className="text-slate-200">{cl.details}</div>
              </div>
            ))}
          </div>
          <div className="rounded-lg border border-sky-500/30 bg-slate-950 p-3 text-xs grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div>
              <div className="text-slate-400">Clause 44 Total Inward</div>
              <div className="font-bold text-white">₹{pack.form3cdPack.clause44GstBreakup.totalInwardExpenditure.toLocaleString("en-IN")}</div>
            </div>
            <div>
              <div className="text-emerald-300">GST Registered Vendors</div>
              <div className="font-bold text-white">₹{pack.form3cdPack.clause44GstBreakup.fromGstRegisteredEntities.toLocaleString("en-IN")}</div>
            </div>
            <div>
              <div className="text-amber-300">Unregistered / Composition</div>
              <div className="font-bold text-white">₹{pack.form3cdPack.clause44GstBreakup.fromCompositionOrUnregistered.toLocaleString("en-IN")}</div>
            </div>
            <div>
              <div className="text-sky-300">Customs Imports (BOE)</div>
              <div className="font-bold text-white">₹{pack.form3cdPack.clause44GstBreakup.fromImports.toLocaleString("en-IN")}</div>
            </div>
          </div>
        </div>
      )}

      {subTab === "approval" && (
        <div className="space-y-3 text-xs">
          {pack.approvalQueue.length === 0 ? (
            <p className="text-emerald-400">No vouchers awaiting Maker-Checker sign-off.</p>
          ) : (
            <div className="space-y-2 max-h-72 overflow-y-auto">
              {pack.approvalQueue.map((q) => (
                <div key={q.voucherId} className="rounded-lg border border-slate-800 bg-slate-950 p-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="font-bold text-white flex items-center gap-2">
                      <span>{q.voucherNumber} ({q.voucherType})</span>
                      <span className="rounded bg-slate-800 px-2 py-0.5 text-[10px]">{q.status}</span>
                      <span className="rounded bg-amber-500/20 text-amber-300 px-2 py-0.5 text-[10px]">{q.severity}</span>
                    </div>
                    <div className="text-slate-300">{q.partyName} • {q.postingDate} • ₹{q.totalAmount.toLocaleString("en-IN")}</div>
                    <div className="text-[11px] text-amber-300">{q.triggerReason}</div>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busyId === q.voucherId}
                      onClick={() => void handleMakerDecision(q.voucherId, "APPROVE_POST")}
                      className="inline-flex items-center gap-1 rounded bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 font-semibold text-white"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" /> Approve &amp; Post
                    </button>
                    <button
                      type="button"
                      disabled={busyId === q.voucherId}
                      onClick={() => void handleMakerDecision(q.voucherId, "REJECT_CANCEL")}
                      className="inline-flex items-center gap-1 rounded bg-rose-700 hover:bg-rose-600 px-2.5 py-1 font-semibold text-white"
                    >
                      <XCircle className="h-3.5 w-3.5" /> Reject
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {subTab === "autobrs" && (
        <div className="space-y-2 text-xs max-h-72 overflow-y-auto">
          {pack.autoBrsMatches.length === 0 ? (
            <p className="text-slate-400">No pending bank suspense entries. Import a CSV/Excel/MT940 bank statement in Bank tab to test Auto-BRS matching.</p>
          ) : (
            pack.autoBrsMatches.map((m) => (
              <div key={m.suspenseId} className="rounded-lg border border-slate-800 bg-slate-950 p-3 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <div className="font-bold text-white">
                    {m.txnDate} • {m.direction} ₹{m.amount.toLocaleString("en-IN")} • {m.ruleApplied} ({m.confidencePct}%)
                  </div>
                  <div className="text-slate-300">{m.description}</div>
                  <div className="text-[11px] text-sky-300">
                    Suggested GL: {m.suggestedTargetAccountName}
                    {m.matchedVoucherNumber ? ` | Matched Voucher: ${m.matchedVoucherNumber}` : ""}
                  </div>
                </div>
                {m.suggestedTargetAccountId && (
                  <button
                    type="button"
                    disabled={busyId === m.suspenseId}
                    onClick={() => void handleAutoReconcileBrs(m.suspenseId, m.suggestedTargetAccountId)}
                    className="rounded bg-indigo-600 hover:bg-indigo-500 px-3 py-1.5 font-semibold text-white"
                  >
                    1-Click Auto-Reconcile
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {subTab === "alerts" && (
        <div className="space-y-2 text-xs max-h-72 overflow-y-auto">
          {pack.vendorAlerts.length === 0 ? (
            <p className="text-emerald-400">All bills are within safe payment window &amp; GSTIN matched.</p>
          ) : (
            pack.vendorAlerts.map((al) => (
              <div key={al.id} className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-white flex items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                    {al.partyName} — {al.voucherNumber} ({al.daysElapsed}d)
                  </span>
                  <div className="flex gap-2">
                    <a
                      href={`https://wa.me/?text=${encodeURIComponent(al.whatsappText)}`}
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 rounded bg-emerald-700 hover:bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                    >
                      <MessageSquare className="h-3 w-3" /> WhatsApp Alert
                    </a>
                    <a
                      href={`mailto:?subject=${encodeURIComponent(al.emailSubject)}&body=${encodeURIComponent(al.emailBody)}`}
                      className="inline-flex items-center gap-1 rounded bg-sky-700 hover:bg-sky-600 px-2.5 py-1 text-[11px] font-semibold text-white"
                    >
                      <Mail className="h-3 w-3" /> Email Notice
                    </a>
                  </div>
                </div>
                <div className="text-slate-300">{al.whatsappText}</div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
