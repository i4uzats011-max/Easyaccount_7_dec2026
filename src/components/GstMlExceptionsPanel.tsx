"use client";

import { useCallback, useEffect, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import {
  Activity,
  AlertTriangle,
  Brain,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  X,
} from "lucide-react";
import type { GstReturnKind } from "@/lib/gst-recon";
import type {
  ExceptionSeverity,
  GstMlReconAuditReport,
} from "@/lib/gst-recon-ml";
import type {
  ErrorLogAdaptiveRules,
  ErrorLogMlModelState,
  SystemErrorEntry,
} from "@/lib/system-error-ml-core";
import { csvSafeCell } from "@/lib/csv-safe";

interface GstMlExceptionsPanelProps {
  tenantId: string;
  entityId: string;
  entityName: string;
  returnType: GstReturnKind;
  fromDate: string;
  toDate: string;
  allPeriodsMode: boolean;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
  onClose: () => void;
}

const SEV_META: Record<ExceptionSeverity, string> = {
  CRITICAL: "bg-rose-100 text-rose-900 border-rose-300",
  HIGH: "bg-amber-100 text-amber-950 border-amber-300",
  MEDIUM: "bg-purple-100 text-purple-900 border-purple-300",
  LOW: "bg-slate-100 text-slate-700 border-slate-300",
};

function fmtInr(n: number) {
  return Number(n || 0).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function GstMlExceptionsPanel({
  tenantId,
  entityId,
  entityName,
  returnType,
  fromDate,
  toDate,
  allPeriodsMode,
  onStatus,
  onError,
  onClose,
}: GstMlExceptionsPanelProps) {
  const [audit, setAudit] = useState<GstMlReconAuditReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [training, setTraining] = useState(false);
  const [expandedCodes, setExpandedCodes] = useState<Record<string, boolean>>({});
  const [showZeroHeadings, setShowZeroHeadings] = useState(false);
  const [activeTab, setActiveTab] = useState<"EXCEPTIONS" | "UNIFIED" | "DUPLICATES" | "SCHEMA_GL" | "ERROR_LOG">(() => {
    if (typeof window !== "undefined") {
      const win = window as unknown as { __erpPendingExceptionsTab?: string };
      if (win.__erpPendingExceptionsTab === "UNIFIED") {
        win.__erpPendingExceptionsTab = undefined;
        return "UNIFIED";
      }
      if (win.__erpPendingExceptionsTab === "DUPLICATES") {
        win.__erpPendingExceptionsTab = undefined;
        return "DUPLICATES";
      }
    }
    return "EXCEPTIONS";
  });
  const [dupLoading, setDupLoading] = useState(false);
  const [dupFbBusy, setDupFbBusy] = useState<string | null>(null);
  const [dupReport, setDupReport] = useState<{
    scannedVouchers: number;
    suspectCount: number;
    highRiskCount: number;
    model: {
      version: number;
      trainedOnLabels: number;
      source: string;
      antiOverfit: { overfitRisk: string; valAccuracy: number; generalizationGap: number; bayesianSmoothedValAcc: number };
    };
    suspectPairs: Array<{
      probability: number;
      riskBand: string;
      reasons: string[];
      features: { refSim: number; boeExact: number; gstinExact: number; partySim: number; amtProx: number; dateProx: number; blOrNarrSim: number };
      voucherA: { id: string; voucherNumber: string; voucherType: string; postingDate: string; partyName: string; billNo: string; boeNo: string; totalAmount: number };
      voucherB: { id: string; voucherNumber: string; voucherType: string; postingDate: string; partyName: string; billNo: string; boeNo: string; totalAmount: number };
    }>;
  } | null>(null);
  const [docSubTab, setDocSubTab] = useState<"EXTERNAL" | "INTERCOMPANY">("EXTERNAL");
  const [unifiedLoading, setUnifiedLoading] = useState(false);
  const [unifiedData, setUnifiedData] = useState<{
    scannedLines: number;
    openCount: number;
    openExceptions: Array<{
      fingerprint: string;
      voucherNo: string;
      voucherType: string;
      postingDate: string;
      partyName: string;
      itemName: string;
      hsnCode: string;
      billedGstRate: number;
      expectedGstRate: number;
      taxDiffInr: number;
      issueType: string;
      severity: string;
      reason: string;
    }>;
    unifiedExceptions: {
      documentation: {
        missingAttachmentCount: number;
        externalCount?: number;
        intercompanyCount?: number;
        samples: Array<{ id: string; voucher_number: string; voucher_type: string; posting_date: string; party_name: string; party_gstin?: string; own_entity_name?: string; total_amount: number }>;
        externalSamples?: Array<{ id: string; voucher_number: string; voucher_type: string; posting_date: string; party_name: string; party_gstin?: string; own_entity_name?: string; total_amount: number }>;
        intercompanySamples?: Array<{ id: string; voucher_number: string; voucher_type: string; posting_date: string; party_name: string; party_gstin?: string; own_entity_name?: string; sister_entity_name?: string; intercompany_match_basis?: string; total_amount: number }>;
      };
      negativeStock: {
        negativeItemCount: number;
        samples: Array<{ id: string; name: string; sku: string; hsn_code: string; qty: number; unit: string }>;
      };
      incompleteMasters: {
        partyNoGstinCount: number;
        partyNoMsmeCount: number;
        partyNoPanCount: number;
        itemsNoHsnCount: number;
        partySamples: Array<{ id: string; name: string; party_type: string; gstin: string; pan: string; udyam_reg_no: string }>;
        itemNoHsnSamples: Array<{ id: string; name: string; sku: string; unit: string }>;
      };
      otherAudit: {
        unbalancedVoucherCount: number;
        duplicateBills: Array<{ gstin: string; inv_no: string; cnt: number; voucher_nos: string[] }>;
        invalidGstinVouchers?: Array<{ id: string; voucher_number: string; voucher_type: string; posting_date: string; party_name: string; party_gstin: string; len: number }>;
        cash40a3Count?: number;
        cash40a3Inr?: number;
        cash269stCount?: number;
        cash269stInr?: number;
      };
    };
  } | null>(null);
  const [schemaAudit, setSchemaAudit] = useState<{
    checkedAt: string;
    glIntegrity: { postedCount: number; imbalancedCount: number; sampleImbalancedVouchers: string[] };
    schemaViolations: {
      missingBoePortCount: number;
      missingGstinTaxableCount: number;
      invalidGstinCount: number;
      sampleInvalidGstins: string[];
    };
    duplicateVouchers?: Array<{
      dupKind: string;
      refKey: string;
      dupCount: number;
      voucherNumbers: string[];
      partyNames: string[];
      postingDates: string[];
      reconStatuses: string[];
      taxAmounts: number[];
    }>;
    crossReturnMatrix: Array<{
      returnType: string;
      isStaticLocked: boolean;
      staticLockedPeriods: number;
      portalRows: number;
      periodsCovered: number;
      snapshotCount: number;
      reconciledCnt: number;
      periodDiffCnt: number;
      mismatchedCnt: number;
      portalOnlyCnt: number;
      matchRatePct: number;
      portalTaxTotal: number;
    }>;
    gstr3bCrossChecks: Array<{
      retPeriod: string;
      outward3bTax: number;
      gstr1Tax: number;
      outwardDiff: number;
      itc3bNet: number;
      gstr2bTax: number;
      itcDiff: number;
      paidItc: number;
      paidCash: number;
    }>;
  } | null>(null);

  // Error Log & Continuous Self-Learning state
  const [errEntries, setErrEntries] = useState<SystemErrorEntry[]>([]);
  const [errModel, setErrModel] = useState<ErrorLogMlModelState | null>(null);
  const [errSummary, setErrSummary] = useState<{
    totalEventsLogged: number;
    uniqueFingerprints: number;
    openCount: number;
    learnedCount: number;
    resolvedCount: number;
    criticalCount: number;
    pendingLearning: number;
  } | null>(null);
  const [adaptiveRules, setAdaptiveRules] = useState<ErrorLogAdaptiveRules | null>(null);
  const [errLoading, setErrLoading] = useState(false);
  const [errTraining, setErrTraining] = useState(false);
  const [resolvingFp, setResolvingFp] = useState<string | null>(null);
  const [fixNotes, setFixNotes] = useState<Record<string, string>>({});

  const loadErrorLog = useCallback(async () => {
    setErrLoading(true);
    try {
      const res = await fetch(`/api/ml/error-log?tenantId=${encodeURIComponent(tenantId)}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to load system error log");
      setErrEntries(Array.isArray(json.entries) ? json.entries : []);
      setErrModel(json.learnedModel || null);
      setErrSummary(json.summary || null);
      if (json.learnedModel?.adaptiveRules) setAdaptiveRules(json.learnedModel.adaptiveRules);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Error log load failed");
    } finally {
      setErrLoading(false);
    }
  }, [tenantId, onError]);

  const loadAudit = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        tenantId,
        entityId,
        returnType,
        allPeriods: allPeriodsMode ? "1" : "0",
      });
      if (!allPeriodsMode && fromDate && toDate) {
        qs.set("from", fromDate);
        qs.set("to", toDate);
      }
      const res = await fetch(`/api/ml/gst-recon?${qs.toString()}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to load ML exceptions report");
      setAudit(json.audit);
      if (json.schemaAndCrossReturnAudit) setSchemaAudit(json.schemaAndCrossReturnAudit);
      if (json.errorLogSummary) setErrSummary(json.errorLogSummary);
      if (json.errorLogAdaptiveRules) setAdaptiveRules(json.errorLogAdaptiveRules);
      const firstActive = (json.audit?.headings || []).find((h: { count: number }) => h.count > 0);
      if (firstActive) {
        setExpandedCodes((prev) =>
          Object.keys(prev).length === 0 ? { [firstActive.code]: true } : prev
        );
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "ML report error");
    } finally {
      setLoading(false);
    }
  }, [tenantId, entityId, returnType, fromDate, toDate, allPeriodsMode, onError]);

  const loadUnifiedExceptions = useCallback(async () => {
    setUnifiedLoading(true);
    try {
      const qs = new URLSearchParams({ tenantId });
      if (entityId) qs.set("entityId", entityId);
      const res = await fetch(`/api/gst/exceptions?${qs.toString()}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to load unified exceptions");
      if (json.unifiedExceptions) {
        setUnifiedData({
          scannedLines: Number(json.scannedLines || 0),
          openCount: Number(json.openCount || 0),
          openExceptions: Array.isArray(json.openExceptions) ? json.openExceptions : [],
          unifiedExceptions: json.unifiedExceptions,
        });
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "Unified exceptions load failed");
    } finally {
      setUnifiedLoading(false);
    }
  }, [tenantId, entityId, onError]);

  const loadDuplicateReport = useCallback(async () => {
    if (!tenantId) return;
    setDupLoading(true);
    try {
      const qs = new URLSearchParams({ tenantId, limit: "250" });
      if (entityId) qs.set("entityId", entityId);
      const res = await fetch(`/api/ml/duplicate-detector?${qs.toString()}`);
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok) {
        setDupReport({
          scannedVouchers: Number(json.scannedVouchers || 0),
          suspectCount: Number(json.suspectCount || 0),
          highRiskCount: Number(json.highRiskCount || 0),
          model: json.model,
          suspectPairs: Array.isArray(json.suspectPairs) ? json.suspectPairs : [],
        });
      }
    } catch {
      // Non-fatal
    } finally {
      setDupLoading(false);
    }
  }, [tenantId, entityId]);

  const submitDuplicateLabel = useCallback(
    async (
      pairKey: string,
      features: { refSim: number; boeExact: number; gstinExact: number; partySim: number; amtProx: number; dateProx: number; blOrNarrSim: number },
      isDuplicate: 0 | 1
    ) => {
      setDupFbBusy(pairKey);
      try {
        const res = await fetch("/api/ml/duplicate-detector", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "feedback", tenantId, features, isDuplicate }),
        });
        const json = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(json.error || "Failed to record ML label");
        onStatus(
          `Duplicate ML trained (${json.labelsStored} labels • ${json.model?.source || "PRIOR"} • Bayesian val ${(Number(json.model?.antiOverfit?.bayesianSmoothedValAcc || 0) * 100).toFixed(1)}%) ✓`
        );
        void loadDuplicateReport();
      } catch (err) {
        onError(err instanceof Error ? err.message : "Feedback failed");
      } finally {
        setDupFbBusy(null);
      }
    },
    [tenantId, loadDuplicateReport, onStatus, onError]
  );

  useEffect(() => {
    void loadAudit();
    void loadErrorLog();
    void loadUnifiedExceptions();
    void loadDuplicateReport();
  }, [loadAudit, loadErrorLog, loadUnifiedExceptions, loadDuplicateReport]);

  async function handleTrainModel() {
    setTraining(true);
    onError(null);
    try {
      const res = await fetch("/api/ml/gst-recon", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId,
          returnType,
          allPeriods: allPeriodsMode,
          from: allPeriodsMode ? "" : fromDate,
          to: allPeriodsMode ? "" : toDate,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "ML training failed");
      setAudit(json.audit);
      if (json.schemaAndCrossReturnAudit) setSchemaAudit(json.schemaAndCrossReturnAudit);
      if (json.errorLogSummary) setErrSummary(json.errorLogSummary);
      if (json.errorLogAdaptiveRules) setAdaptiveRules(json.errorLogAdaptiveRules);
      void loadErrorLog();
      const s = json.trainingSummary;
      onStatus(
        `GST Recon ML Model v${json.modelVersion} trained on ${s?.samplesTrained ?? 0} entries (${s?.reconciledRatePct ?? 0}% match rate, ${s?.vendorProfilesLearned ?? 0} vendor profiles learned) + Error Log self-learning updated ✓`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "ML training error");
    } finally {
      setTraining(false);
    }
  }

  async function handleLearnFromErrors() {
    setErrTraining(true);
    onError(null);
    try {
      const res = await fetch("/api/ml/error-log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "learn", tenantId }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to learn from error log");
      setErrEntries(Array.isArray(json.entries) ? json.entries : []);
      setErrModel(json.learnedModel || null);
      setErrSummary(json.summary || null);
      if (json.learnedModel?.adaptiveRules) setAdaptiveRules(json.learnedModel.adaptiveRules);
      onStatus(
        `Error Log ML v${json.learnedModel?.version ?? 1} learned from ${json.learnedModel?.totalEventsLogged ?? 0} events (${json.learnedModel?.playbookAccuracyPct ?? 0}% playbook coverage) ✓`
      );
      void loadAudit();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Error learning failed");
    } finally {
      setErrTraining(false);
    }
  }

  async function handleResolveError(fingerprint: string) {
    setResolvingFp(fingerprint);
    onError(null);
    try {
      const res = await fetch("/api/ml/error-log", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "resolve",
          tenantId,
          fingerprint,
          resolutionNote: fixNotes[fingerprint] || "",
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to resolve error");
      setErrEntries(Array.isArray(json.entries) ? json.entries : []);
      setErrModel(json.learnedModel || null);
      setErrSummary(json.summary || null);
      if (json.learnedModel?.adaptiveRules) setAdaptiveRules(json.learnedModel.adaptiveRules);
      onStatus("Error marked Resolved and fix note absorbed into ML self-learning playbook ✓");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to mark error resolved");
    } finally {
      setResolvingFp(null);
    }
  }

  function exportExceptionsCsv() {
    if (!audit) return;
    const header = [
      "Company",
      "Return Type",
      "Exception Heading",
      "Severity",
      "Statutory Ref",
      "Section",
      "Bucket",
      "Invoice Date",
      "Books Period",
      "Portal Period",
      "Voucher No",
      "Invoice No",
      "Party Name",
      "Party GSTIN",
      "BOE No",
      "Port Code",
      "Books Taxable",
      "Portal Taxable",
      "Books Tax",
      "Portal Tax",
      "Tax At Risk",
      "ML Suggested Match",
      "ML Confidence %",
      "Exact Reason",
      "How To Fix (Recommended Action)",
    ];
    const lines = [header.map(csvSafeCell).join(",")];
    for (const h of audit.headings) {
      for (const e of h.entries) {
        lines.push(
          [
            entityName,
            audit.returnType,
            h.heading,
            h.severity,
            h.statutoryRef,
            e.section,
            e.bucket,
            e.invoiceDate,
            e.postingPeriod,
            e.portalPeriod,
            e.voucherNumber,
            e.invoiceNumber,
            e.partyName,
            e.partyGstin,
            e.boeNo,
            e.portCode,
            e.booksTaxable.toFixed(2),
            e.portalTaxable.toFixed(2),
            e.booksTax.toFixed(2),
            e.portalTax.toFixed(2),
            e.taxAtRisk.toFixed(2),
            e.mlMatchedRef || "",
            e.mlConfidencePct !== undefined ? `${e.mlConfidencePct}%` : "",
            e.reason,
            e.actionHint || h.recommendedAction,
          ]
            .map(csvSafeCell)
            .join(",")
        );
      }
    }
    const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `GST_ML_Exceptions_${audit.returnType}_${entityName.replace(/[^a-zA-Z0-9]+/g, "_")}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="rounded-xl border border-indigo-300 bg-white shadow-sm overflow-hidden text-xs">
      <div className="bg-gradient-to-r from-[#1c1f2e] via-[#2c2566] to-[#4c3cce] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Brain className="h-4 w-4 text-amber-300" />
          <div>
            <div className="font-bold text-sm">
              GST Reconciliation ML Model &amp; Heading-Wise Exceptions Report ({returnType})
            </div>
            <div className="text-[10.5px] text-indigo-200">
              Weighted multi-signal matcher (GSTIN, PAN, Fuzzy Inv No., Amount, Date, Vendor Prior) + exact reason &amp; fix per heading
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            disabled={training || loading}
            onClick={() => void handleTrainModel()}
            className="inline-flex items-center gap-1 rounded-lg bg-amber-400 hover:bg-amber-300 text-slate-950 px-3 py-1.5 font-bold disabled:opacity-45"
          >
            {training ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Sparkles className="h-3.5 w-3.5" />}
            {training ? "Training ML..." : "Train & Run ML Audit"}
          </button>
          <button
            type="button"
            disabled={!audit}
            onClick={exportExceptionsCsv}
            className="inline-flex items-center gap-1 rounded-lg bg-white/15 hover:bg-white/25 px-2.5 py-1.5 font-semibold text-white disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" /> Exceptions CSV
          </button>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAudit()}
            className="inline-flex items-center gap-1 rounded-lg bg-white/15 hover:bg-white/25 px-2 py-1.5 text-white"
            title="Refresh ML Exceptions"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close ML Exceptions Panel"
            className="rounded-lg bg-white/15 hover:bg-white/25 p-1.5 text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Sub-navigation: Heading-Wise Exceptions vs System Error Log & Continuous Learning */}
      <div className="bg-slate-100 border-b border-slate-200 px-4 py-2 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setActiveTab("EXCEPTIONS")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-bold transition ${
              activeTab === "EXCEPTIONS"
                ? "bg-[#4c3cce] text-white shadow-xs"
                : "bg-white text-slate-700 border border-slate-200 hover:bg-indigo-50"
            }`}
          >
            <AlertTriangle className="h-3.5 w-3.5" />
            Heading-Wise Exceptions (10)
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("UNIFIED")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-bold transition ${
              activeTab === "UNIFIED"
                ? "bg-[#4c3cce] text-white shadow-xs"
                : "bg-white text-slate-700 border border-slate-200 hover:bg-indigo-50"
            }`}
          >
            <ShieldAlert className="h-3.5 w-3.5" />
            Docs, Stock &amp; Masters
            {unifiedData && (
              <span className="ml-0.5 rounded-full bg-rose-500 text-white px-1.5 py-0 text-[10px] font-mono font-bold">
                {(
                  unifiedData.unifiedExceptions.negativeStock.negativeItemCount +
                  unifiedData.unifiedExceptions.incompleteMasters.partyNoGstinCount +
                  unifiedData.unifiedExceptions.incompleteMasters.itemsNoHsnCount +
                  unifiedData.openCount
                ).toLocaleString("en-IN")}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("DUPLICATES")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-bold transition ${
              activeTab === "DUPLICATES"
                ? "bg-rose-600 text-white shadow-xs"
                : "bg-white text-rose-800 border border-rose-200 hover:bg-rose-50"
            }`}
          >
            <AlertTriangle className="h-3.5 w-3.5" />
            Duplicate Transactions (ML)
            {dupReport && dupReport.suspectCount > 0 && (
              <span className={`ml-0.5 rounded-full px-1.5 py-0 text-[10px] font-mono font-bold ${activeTab === "DUPLICATES" ? "bg-white text-rose-700" : "bg-rose-600 text-white"}`}>
                {dupReport.suspectCount}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("SCHEMA_GL")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-bold transition ${
              activeTab === "SCHEMA_GL"
                ? "bg-[#4c3cce] text-white shadow-xs"
                : "bg-white text-slate-700 border border-slate-200 hover:bg-indigo-50"
            }`}
          >
            <CheckCircle2 className="h-3.5 w-3.5" />
            Schema, Cross-Return &amp; GL Watchdog
            {schemaAudit && (schemaAudit.glIntegrity.imbalancedCount + schemaAudit.schemaViolations.invalidGstinCount + schemaAudit.schemaViolations.missingBoePortCount + (schemaAudit.duplicateVouchers?.length || 0)) > 0 && (
              <span className="ml-0.5 rounded-full bg-amber-500 text-slate-950 px-1.5 py-0 text-[10px] font-mono font-bold">
                {schemaAudit.glIntegrity.imbalancedCount + schemaAudit.schemaViolations.invalidGstinCount + schemaAudit.schemaViolations.missingBoePortCount + (schemaAudit.duplicateVouchers?.length || 0)}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => setActiveTab("ERROR_LOG")}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-bold transition ${
              activeTab === "ERROR_LOG"
                ? "bg-[#4c3cce] text-white shadow-xs"
                : "bg-white text-slate-700 border border-slate-200 hover:bg-indigo-50"
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            Error Log &amp; Self-Learning
            {errSummary && errSummary.uniqueFingerprints > 0 && (
              <span
                className={`ml-0.5 rounded-full px-1.5 py-0 text-[10px] font-mono ${
                  errSummary.openCount > 0
                    ? "bg-rose-500 text-white"
                    : "bg-emerald-100 text-emerald-900"
                }`}
              >
                {errSummary.openCount > 0 ? `${errSummary.openCount} open` : errSummary.uniqueFingerprints}
              </span>
            )}
          </button>
        </div>
        {adaptiveRules && (adaptiveRules.gstFuzzyBoost > 0 || adaptiveRules.dateSlackBoost < 0 || adaptiveRules.amountProximityBoost > 0) && (
          <div className="text-[10.5px] font-semibold text-indigo-900 bg-indigo-50 border border-indigo-200 rounded-full px-2.5 py-0.5">
            Self-Learning Active:
            {adaptiveRules.gstFuzzyBoost > 0 ? ` InvFuzzy +${adaptiveRules.gstFuzzyBoost}` : ""}
            {adaptiveRules.dateSlackBoost < 0 ? ` DateSlack ${adaptiveRules.dateSlackBoost}` : ""}
            {adaptiveRules.amountProximityBoost > 0 ? ` AmtProx +${adaptiveRules.amountProximityBoost}` : ""}
          </div>
        )}
      </div>

      {activeTab === "DUPLICATES" ? (
        <div className="p-4 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-extrabold text-slate-900">
                Duplicate Transactions Exception Report (L2-Regularized ML • ≥90% Hard Block on New Entry)
              </h4>
              <p className="text-[11px] text-slate-600">
                Detects existing duplicate Purchases, Import BOE/BL entries, Sales, CN/DN, Payments &amp; Receipts — even with typos, dashes, or rounding diffs.
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!dupReport || dupReport.suspectPairs.length === 0}
                onClick={() => {
                  if (!dupReport) return;
                  const lines: string[] = [
                    ["ML_Confidence_Pct", "Risk_Band", "Voucher_A", "Date_A", "Party_A", "Bill_Or_BOE_A", "Amount_A", "Voucher_B", "Date_B", "Bill_Or_BOE_B", "Amount_B", "Reasons"]
                      .map(csvSafeCell)
                      .join(","),
                  ];
                  for (const sp of dupReport.suspectPairs) {
                    lines.push(
                      [
                        String(Math.round(sp.probability * 100)),
                        sp.riskBand,
                        sp.voucherA.voucherNumber,
                        formatDateDdMmYy(sp.voucherA.postingDate),
                        sp.voucherA.partyName,
                        sp.voucherA.boeNo || sp.voucherA.billNo,
                        String(sp.voucherA.totalAmount),
                        sp.voucherB.voucherNumber,
                        formatDateDdMmYy(sp.voucherB.postingDate),
                        sp.voucherB.boeNo || sp.voucherB.billNo,
                        String(sp.voucherB.totalAmount),
                        sp.reasons.join(" | "),
                      ]
                        .map(csvSafeCell)
                        .join(",")
                    );
                  }
                  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = `Duplicate_Transactions_ML_${entityName.replace(/[^a-zA-Z0-9]+/g, "_")}.csv`;
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  setTimeout(() => URL.revokeObjectURL(url), 1000);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1.5 text-[11px] font-bold text-emerald-900 disabled:opacity-40"
              >
                <Download className="h-3.5 w-3.5" /> Export CSV
              </button>
              <button
                type="button"
                disabled={dupLoading}
                onClick={() => void loadDuplicateReport()}
                className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-2.5 py-1.5 text-[11px] font-bold text-white disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${dupLoading ? "animate-spin" : ""}`} /> Rescan
              </button>
            </div>
          </div>

          {dupReport && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-600">Vouchers Scanned</div>
                <div className="font-mono font-extrabold text-sm text-slate-900 mt-0.5">{dupReport.scannedVouchers.toLocaleString("en-IN")}</div>
                <div className="text-[10px] text-slate-500">active non-cancelled</div>
              </div>
              <div className="rounded-lg border border-rose-300 bg-rose-50 p-2.5">
                <div className="text-[10px] font-bold uppercase text-rose-800">High Risk (≥90% Block)</div>
                <div className="font-mono font-extrabold text-sm text-rose-900 mt-0.5">{dupReport.highRiskCount}</div>
                <div className="text-[10px] text-rose-700">blocked on new entry</div>
              </div>
              <div className="rounded-lg border border-amber-300 bg-amber-50 p-2.5">
                <div className="text-[10px] font-bold uppercase text-amber-800">Review Suspect (62–89%)</div>
                <div className="font-mono font-extrabold text-sm text-amber-950 mt-0.5">{Math.max(0, dupReport.suspectCount - dupReport.highRiskCount)}</div>
                <div className="text-[10px] text-amber-800">verify &amp; label below</div>
              </div>
              <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-2.5">
                <div className="text-[10px] font-bold uppercase text-indigo-800">ML Model Status</div>
                <div className="font-mono font-extrabold text-xs text-indigo-950 mt-0.5 truncate">{dupReport.model.source === "USER_LABELED_SGD" ? `SGD v${dupReport.model.version}` : "Prior (Safe)"}</div>
                <div className="text-[10px] text-indigo-800">{dupReport.model.trainedOnLabels} labels • {dupReport.model.antiOverfit.overfitRisk} risk</div>
              </div>
            </div>
          )}

          <div className="rounded-xl border border-rose-200 overflow-hidden">
            <div className="max-h-96 overflow-auto">
              <table className="w-full text-[11px] text-left">
                <thead className="bg-rose-50 text-[10px] uppercase text-rose-950 border-b border-rose-200 sticky top-0">
                  <tr>
                    <th className="px-2.5 py-2">ML Confidence</th>
                    <th className="px-2.5 py-2">Voucher A (Newer)</th>
                    <th className="px-2.5 py-2">Voucher B (Existing)</th>
                    <th className="px-2.5 py-2">Why Flagged</th>
                    <th className="px-2.5 py-2 text-right">Train ML Label</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {dupLoading && !dupReport ? (
                    <tr><td colSpan={5} className="px-3 py-6 text-center text-slate-400">Scanning transactions with Duplicate ML model...</td></tr>
                  ) : !dupReport || dupReport.suspectPairs.length === 0 ? (
                    <tr><td colSpan={5} className="px-3 py-6 text-center text-emerald-700 font-semibold">Zero duplicate or ≥62% suspect transactions detected ✓</td></tr>
                  ) : (
                    dupReport.suspectPairs.map((sp) => {
                      const pct = Math.round(sp.probability * 100);
                      const pk = `${sp.voucherA.id}:${sp.voucherB.id}`;
                      return (
                        <tr key={pk} className={pct >= 90 ? "bg-rose-50/45 hover:bg-rose-50" : "hover:bg-amber-50/35"}>
                          <td className="px-2.5 py-2 whitespace-nowrap">
                            <span className={`inline-block rounded-full px-2 py-0.5 font-mono text-[10.5px] font-extrabold ${pct >= 90 ? "bg-rose-600 text-white" : "bg-amber-200 text-amber-950"}`}>
                              {pct}% {pct >= 90 ? "BLOCK" : "REV"}
                            </span>
                          </td>
                          <td className="px-2.5 py-2">
                            <div className="font-mono font-bold text-slate-900">{sp.voucherA.voucherNumber} <span className="font-normal text-slate-500">({sp.voucherA.voucherType})</span></div>
                            <div className="text-[10px] text-slate-600">{formatDateDdMmYy(sp.voucherA.postingDate)} • {sp.voucherA.partyName || "—"}</div>
                            <div className="text-[10px] font-mono text-slate-700">Ref: {sp.voucherA.boeNo || sp.voucherA.billNo || "—"} • ₹{fmtInr(sp.voucherA.totalAmount)}</div>
                          </td>
                          <td className="px-2.5 py-2">
                            <div className="font-mono font-bold text-slate-900">{sp.voucherB.voucherNumber} <span className="font-normal text-slate-500">({sp.voucherB.voucherType})</span></div>
                            <div className="text-[10px] text-slate-600">{formatDateDdMmYy(sp.voucherB.postingDate)} • {sp.voucherB.partyName || "—"}</div>
                            <div className="text-[10px] font-mono text-slate-700">Ref: {sp.voucherB.boeNo || sp.voucherB.billNo || "—"} • ₹{fmtInr(sp.voucherB.totalAmount)}</div>
                          </td>
                          <td className="px-2.5 py-2">
                            <div className="flex flex-wrap gap-1">
                              {sp.reasons.map((rs, ri) => (
                                <span key={ri} className="rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 text-[9.5px] font-semibold text-slate-800">{rs}</span>
                              ))}
                            </div>
                          </td>
                          <td className="px-2.5 py-2 text-right whitespace-nowrap space-x-1">
                            <button
                              type="button"
                              disabled={dupFbBusy === pk}
                              onClick={() => void submitDuplicateLabel(pk, sp.features, 1)}
                              className="rounded border border-rose-300 bg-rose-50 hover:bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800 disabled:opacity-40"
                              title="Confirm this IS a duplicate (teaches ML model)"
                            >
                              Duplicate
                            </button>
                            <button
                              type="button"
                              disabled={dupFbBusy === pk}
                              onClick={() => void submitDuplicateLabel(pk, sp.features, 0)}
                              className="rounded border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800 disabled:opacity-40"
                              title="Confirm these are DISTINCT bills (reduces false positives)"
                            >
                              Not Dup
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : activeTab === "UNIFIED" ? (
        <div className="p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-bold text-slate-900 text-sm">
                Unified Audit Exceptions Suite (Documentation • Negative Stock • Incomplete Masters • Duplicates &amp; GST Rate)
              </div>
              <div className="text-[10.5px] text-slate-600">
                Live PostgreSQL counts — auto-delete disabled; fix missing PDFs, negative items, GSTIN/PAN/MSME/HSN &amp; duplicates safely.
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={!unifiedData}
                onClick={() => {
                  if (!unifiedData) return;
                  const u = unifiedData.unifiedExceptions;
                  const lines: string[] = [["Category", "Reference", "Name / Party", "Detail 1", "Detail 2", "Amount / Qty"].map(csvSafeCell).join(",")];
                  for (const d of u.documentation.externalSamples || u.documentation.samples) lines.push(["MISSING_DOCUMENT_EXTERNAL", d.voucher_number, d.party_name, d.voucher_type, formatDateDdMmYy(d.posting_date), String(d.total_amount)].map(csvSafeCell).join(","));
                  for (const d of u.documentation.intercompanySamples || []) lines.push(["MISSING_DOCUMENT_INTERCOMPANY", d.voucher_number, `${d.own_entity_name || ""} <-> ${d.sister_entity_name || d.party_name}`, d.voucher_type, formatDateDdMmYy(d.posting_date), String(d.total_amount)].map(csvSafeCell).join(","));
                  for (const s of u.negativeStock.samples) lines.push(["NEGATIVE_STOCK", s.sku || s.hsn_code, s.name, s.hsn_code, s.unit, String(s.qty)].map(csvSafeCell).join(","));
                  for (const p of u.incompleteMasters.partySamples) lines.push(["INCOMPLETE_PARTY", p.party_type, p.name, p.gstin ? "GSTIN_OK" : "NO_GSTIN", p.udyam_reg_no ? "MSME_OK" : "NO_MSME", p.pan ? "PAN_OK" : "NO_PAN"].map(csvSafeCell).join(","));
                  for (const it of u.incompleteMasters.itemNoHsnSamples) lines.push(["ITEM_NO_HSN", it.sku, it.name, it.unit, "MISSING_HSN", ""].map(csvSafeCell).join(","));
                  for (const dup of u.otherAudit.duplicateBills) lines.push(["DUPLICATE_BILL", dup.inv_no, dup.gstin, String(dup.cnt) + "x", (dup.voucher_nos || []).join(" | "), ""].map(csvSafeCell).join(","));
                  for (const ig of u.otherAudit.invalidGstinVouchers || []) lines.push(["INVALID_GSTIN_LEN", ig.voucher_number, ig.party_name, ig.party_gstin, `LEN_${ig.len}`, ig.posting_date].map(csvSafeCell).join(","));
                  if ((u.otherAudit.cash40a3Count || 0) > 0) lines.push(["SEC_40A3_CASH_EXP_GT10K", `${u.otherAudit.cash40a3Count} txns`, "Disallowance Risk", "", "", String(u.otherAudit.cash40a3Inr || 0)].map(csvSafeCell).join(","));
                  if ((u.otherAudit.cash269stCount || 0) > 0) lines.push(["SEC_269ST_CASH_RCPT_GE2L", `${u.otherAudit.cash269stCount} txns`, "Sec 271DA Penalty Risk", "", "", String(u.otherAudit.cash269stInr || 0)].map(csvSafeCell).join(","));
                  for (const ex of unifiedData.openExceptions) lines.push([ex.issueType, ex.voucherNo, ex.partyName, ex.itemName, ex.reason, String(ex.taxDiffInr)].map(csvSafeCell).join(","));
                  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = `Unified_Exceptions_${entityName.replace(/[^a-zA-Z0-9]+/g, "_")}.csv`;
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  setTimeout(() => URL.revokeObjectURL(url), 1000);
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] hover:bg-[#3e30b0] text-white px-2.5 py-1.5 font-semibold disabled:opacity-45"
              >
                <Download className="h-3.5 w-3.5" /> Export Unified CSV
              </button>
              <button
                type="button"
                disabled={unifiedLoading}
                onClick={() => void loadUnifiedExceptions()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-slate-700 font-semibold"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${unifiedLoading ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {!unifiedData ? (
            <div className="p-6 text-center text-slate-500 flex items-center justify-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin text-[#4c3cce]" /> Loading Documentation, Negative Stock &amp; Incomplete Masters exceptions...
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-2.5">
                <button
                  type="button"
                  onClick={() => setDocSubTab("EXTERNAL")}
                  className={`text-left rounded-lg border p-2.5 transition ${docSubTab === "EXTERNAL" ? "border-amber-500 bg-amber-100/80 ring-1 ring-amber-400" : "border-amber-200 bg-amber-50/70 hover:bg-amber-100/50"}`}
                >
                  <div className="text-[10px] font-bold uppercase text-amber-800">External Missing Docs</div>
                  <div className="font-mono font-extrabold text-sm text-amber-950 mt-0.5">{(unifiedData.unifiedExceptions.documentation.externalCount ?? unifiedData.unifiedExceptions.documentation.samples.length).toLocaleString("en-IN")}</div>
                  <div className="text-[10px] text-amber-800">Total unattached: {unifiedData.unifiedExceptions.documentation.missingAttachmentCount.toLocaleString("en-IN")}</div>
                </button>
                <button
                  type="button"
                  onClick={() => setDocSubTab("INTERCOMPANY")}
                  className={`text-left rounded-lg border p-2.5 transition ${docSubTab === "INTERCOMPANY" ? "border-teal-600 bg-teal-100/90 ring-1 ring-teal-500" : "border-teal-200 bg-teal-50/70 hover:bg-teal-100/60"}`}
                >
                  <div className="text-[10px] font-bold uppercase text-teal-800">Inter-Company / Sub.</div>
                  <div className="font-mono font-extrabold text-sm text-teal-950 mt-0.5">{(unifiedData.unifiedExceptions.documentation.intercompanyCount ?? unifiedData.unifiedExceptions.documentation.intercompanySamples?.length ?? 0).toLocaleString("en-IN")}</div>
                  <div className="text-[10px] text-teal-800">internal sister txns</div>
                </button>
                <div className="rounded-lg border border-rose-200 bg-rose-50/70 p-2.5">
                  <div className="text-[10px] font-bold uppercase text-rose-700">Negative Stock</div>
                  <div className="font-mono font-extrabold text-sm text-rose-900 mt-0.5">{unifiedData.unifiedExceptions.negativeStock.negativeItemCount.toLocaleString("en-IN")}</div>
                  <div className="text-[10px] text-rose-700">qty_on_hand &lt; 0</div>
                </div>
                <div className="rounded-lg border border-purple-200 bg-purple-50/70 p-2.5">
                  <div className="text-[10px] font-bold uppercase text-purple-800">No GSTIN Parties</div>
                  <div className="font-mono font-extrabold text-sm text-purple-950 mt-0.5">{unifiedData.unifiedExceptions.incompleteMasters.partyNoGstinCount.toLocaleString("en-IN")}</div>
                  <div className="text-[10px] text-purple-800">PAN missing: {unifiedData.unifiedExceptions.incompleteMasters.partyNoPanCount.toLocaleString("en-IN")}</div>
                </div>
                <div className="rounded-lg border border-sky-200 bg-sky-50/70 p-2.5">
                  <div className="text-[10px] font-bold uppercase text-sky-800">No MSME / Udyam</div>
                  <div className="font-mono font-extrabold text-sm text-sky-950 mt-0.5">{unifiedData.unifiedExceptions.incompleteMasters.partyNoMsmeCount.toLocaleString("en-IN")}</div>
                  <div className="text-[10px] text-sky-800">Sec 43B(h) check</div>
                </div>
                <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 p-2.5">
                  <div className="text-[10px] font-bold uppercase text-indigo-800">Items No HSN</div>
                  <div className="font-mono font-extrabold text-sm text-indigo-950 mt-0.5">{unifiedData.unifiedExceptions.incompleteMasters.itemsNoHsnCount.toLocaleString("en-IN")}</div>
                  <div className="text-[10px] text-indigo-800">HSN/SAC missing</div>
                </div>
                <div className={`rounded-lg border p-2.5 ${unifiedData.unifiedExceptions.otherAudit.unbalancedVoucherCount === 0 && unifiedData.unifiedExceptions.otherAudit.duplicateBills.length === 0 ? "border-emerald-200 bg-emerald-50/70" : "border-rose-300 bg-rose-50"}`}>
                  <div className="text-[10px] font-bold uppercase text-slate-700">GL / Dup Bills</div>
                  <div className="font-mono font-extrabold text-sm text-slate-900 mt-0.5">{unifiedData.unifiedExceptions.otherAudit.unbalancedVoucherCount} / {unifiedData.unifiedExceptions.otherAudit.duplicateBills.length}</div>
                  <div className="text-[10px] text-slate-600">unbal / dup groups</div>
                </div>
              </div>

              {((unifiedData.unifiedExceptions.otherAudit.cash40a3Count || 0) > 0 ||
                (unifiedData.unifiedExceptions.otherAudit.cash269stCount || 0) > 0 ||
                (unifiedData.unifiedExceptions.otherAudit.invalidGstinVouchers?.length || 0) > 0) && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                  <div className={`rounded-lg border p-2.5 ${(unifiedData.unifiedExceptions.otherAudit.cash40a3Count || 0) > 0 ? "border-amber-300 bg-amber-50/80" : "border-emerald-200 bg-emerald-50/60"}`}>
                    <div className="text-[10px] font-bold uppercase text-amber-900">Sec 40A(3) Cash Exp &gt; ₹10k</div>
                    <div className="font-mono font-extrabold text-sm text-amber-950 mt-0.5">{unifiedData.unifiedExceptions.otherAudit.cash40a3Count || 0} txns • ₹{fmtInr(unifiedData.unifiedExceptions.otherAudit.cash40a3Inr || 0)}</div>
                    <div className="text-[10px] text-amber-800">100% expense disallowance risk (verify GTA/Rule 6DD)</div>
                  </div>
                  <div className={`rounded-lg border p-2.5 ${(unifiedData.unifiedExceptions.otherAudit.cash269stCount || 0) > 0 ? "border-rose-300 bg-rose-50/80" : "border-emerald-200 bg-emerald-50/60"}`}>
                    <div className="text-[10px] font-bold uppercase text-rose-900">Sec 269ST Cash Rcpt ≥ ₹2L</div>
                    <div className="font-mono font-extrabold text-sm text-rose-950 mt-0.5">{unifiedData.unifiedExceptions.otherAudit.cash269stCount || 0} txns • ₹{fmtInr(unifiedData.unifiedExceptions.otherAudit.cash269stInr || 0)}</div>
                    <div className="text-[10px] text-rose-800">Sec 271DA 100% penalty risk — audit immediately</div>
                  </div>
                  <div className={`rounded-lg border p-2.5 ${(unifiedData.unifiedExceptions.otherAudit.invalidGstinVouchers?.length || 0) > 0 ? "border-rose-300 bg-rose-50/80" : "border-emerald-200 bg-emerald-50/60"}`}>
                    <div className="text-[10px] font-bold uppercase text-rose-900">Invalid GSTIN Length (≠15)</div>
                    <div className="font-mono font-extrabold text-sm text-rose-950 mt-0.5">{unifiedData.unifiedExceptions.otherAudit.invalidGstinVouchers?.length || 0} vouchers</div>
                    <div className="text-[10px] text-rose-800 truncate">
                      {(unifiedData.unifiedExceptions.otherAudit.invalidGstinVouchers || []).slice(0, 2).map((v) => `${v.voucher_number}:${v.party_gstin}`).join(", ") || "All GSTIN lengths valid ✓"}
                    </div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                <div className={`rounded-xl border overflow-hidden ${docSubTab === "INTERCOMPANY" ? "border-teal-300" : "border-amber-200"}`}>
                  <div className={`px-3 py-2 border-b flex flex-wrap items-center justify-between gap-2 ${docSubTab === "INTERCOMPANY" ? "bg-teal-50 border-teal-200" : "bg-amber-50 border-amber-200"}`}>
                    <span className={`font-bold ${docSubTab === "INTERCOMPANY" ? "text-teal-950" : "text-amber-950"}`}>
                      1. Documentation Exceptions
                    </span>
                    <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5 text-[10px] font-bold">
                      <button
                        type="button"
                        onClick={() => setDocSubTab("EXTERNAL")}
                        className={`rounded-md px-2 py-0.5 transition ${docSubTab === "EXTERNAL" ? "bg-amber-500 text-slate-950" : "text-slate-600 hover:bg-slate-100"}`}
                      >
                        External ({unifiedData.unifiedExceptions.documentation.externalCount ?? unifiedData.unifiedExceptions.documentation.samples.length})
                      </button>
                      <button
                        type="button"
                        onClick={() => setDocSubTab("INTERCOMPANY")}
                        className={`rounded-md px-2 py-0.5 transition ${docSubTab === "INTERCOMPANY" ? "bg-teal-600 text-white" : "text-slate-600 hover:bg-slate-100"}`}
                      >
                        Inter-Company / Subsidiary ({unifiedData.unifiedExceptions.documentation.intercompanyCount ?? unifiedData.unifiedExceptions.documentation.intercompanySamples?.length ?? 0})
                      </button>
                    </div>
                  </div>
                  <div className="max-h-60 overflow-auto">
                    {docSubTab === "EXTERNAL" ? (
                      <table className="w-full text-[11px] text-left">
                        <thead className="bg-white text-[10px] uppercase text-slate-500 border-b sticky top-0">
                          <tr>
                            <th className="px-2.5 py-1.5">Voucher</th>
                            <th className="px-2.5 py-1.5">Date</th>
                            <th className="px-2.5 py-1.5">External Party</th>
                            <th className="px-2.5 py-1.5 text-right">Amount ₹</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {(unifiedData.unifiedExceptions.documentation.externalSamples || unifiedData.unifiedExceptions.documentation.samples).slice(0, 60).map((d) => (
                            <tr key={d.id} className="hover:bg-amber-50/40">
                              <td className="px-2.5 py-1 font-mono font-bold text-slate-900">{d.voucher_number} <span className="text-[9.5px] font-normal text-slate-500">{d.voucher_type}</span></td>
                              <td className="px-2.5 py-1 font-mono whitespace-nowrap">{formatDateDdMmYy(d.posting_date)}</td>
                              <td className="px-2.5 py-1 truncate max-w-[160px]">{d.party_name || "—"}</td>
                              <td className="px-2.5 py-1 text-right font-mono">₹{fmtInr(d.total_amount)}</td>
                            </tr>
                          ))}
                          {(unifiedData.unifiedExceptions.documentation.externalSamples || unifiedData.unifiedExceptions.documentation.samples).length === 0 && (
                            <tr><td colSpan={4} className="px-3 py-3 text-center text-emerald-700 font-semibold">All sampled external vouchers have attached documents ✓</td></tr>
                          )}
                        </tbody>
                      </table>
                    ) : (
                      <table className="w-full text-[11px] text-left">
                        <thead className="bg-white text-[10px] uppercase text-slate-500 border-b sticky top-0">
                          <tr>
                            <th className="px-2.5 py-1.5">Voucher</th>
                            <th className="px-2.5 py-1.5">Date</th>
                            <th className="px-2.5 py-1.5">Company ↔ Sister Entity</th>
                            <th className="px-2.5 py-1.5">Match</th>
                            <th className="px-2.5 py-1.5 text-right">Amount ₹</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 bg-white">
                          {(unifiedData.unifiedExceptions.documentation.intercompanySamples || []).slice(0, 60).map((d) => (
                            <tr key={d.id} className="hover:bg-teal-50/40">
                              <td className="px-2.5 py-1 font-mono font-bold text-slate-900">{d.voucher_number} <span className="text-[9.5px] font-normal text-slate-500">{d.voucher_type}</span></td>
                              <td className="px-2.5 py-1 font-mono whitespace-nowrap">{formatDateDdMmYy(d.posting_date)}</td>
                              <td className="px-2.5 py-1 truncate max-w-[200px]" title={`${d.own_entity_name || ""} ↔ ${d.sister_entity_name || d.party_name}`}>
                                <span className="font-semibold text-slate-800">{d.own_entity_name || "Entity"}</span>
                                <span className="text-teal-600 font-bold"> ↔ </span>
                                <span className="text-teal-900 font-semibold">{d.sister_entity_name || d.party_name}</span>
                              </td>
                              <td className="px-2.5 py-1 font-mono text-[9.5px] text-teal-800">{d.intercompany_match_basis || "NAME"}</td>
                              <td className="px-2.5 py-1 text-right font-mono">₹{fmtInr(d.total_amount)}</td>
                            </tr>
                          ))}
                          {(unifiedData.unifiedExceptions.documentation.intercompanySamples || []).length === 0 && (
                            <tr><td colSpan={5} className="px-3 py-3 text-center text-emerald-700 font-semibold">Zero internal subsidiary / inter-company unattached documents found ✓</td></tr>
                          )}
                        </tbody>
                      </table>
                    )}
                  </div>
                </div>

                <div className="rounded-xl border border-rose-200 overflow-hidden">
                  <div className="bg-rose-50 px-3 py-2 font-bold text-rose-950 border-b border-rose-200">
                    2. Negative Stock / Item Exceptions
                  </div>
                  <div className="max-h-60 overflow-auto">
                    <table className="w-full text-[11px] text-left">
                      <thead className="bg-white text-[10px] uppercase text-slate-500 border-b sticky top-0">
                        <tr>
                          <th className="px-2.5 py-1.5">Item</th>
                          <th className="px-2.5 py-1.5">HSN</th>
                          <th className="px-2.5 py-1.5 text-right">Qty On Hand</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 bg-white">
                        {unifiedData.unifiedExceptions.negativeStock.samples.slice(0, 50).map((s) => (
                          <tr key={s.id} className="hover:bg-rose-50/40">
                            <td className="px-2.5 py-1 font-semibold text-slate-900">{s.name}</td>
                            <td className="px-2.5 py-1 font-mono text-slate-600">{s.hsn_code || "—"}</td>
                            <td className="px-2.5 py-1 text-right font-mono font-bold text-rose-700">{s.qty.toLocaleString("en-IN")} {s.unit}</td>
                          </tr>
                        ))}
                        {unifiedData.unifiedExceptions.negativeStock.samples.length === 0 && (
                          <tr><td colSpan={3} className="px-3 py-3 text-center text-emerald-700 font-semibold">Zero negative stock items ✓</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="rounded-xl border border-purple-200 overflow-hidden">
                  <div className="bg-purple-50 px-3 py-2 font-bold text-purple-950 border-b border-purple-200">
                    3. Incomplete Party Masters (Missing GSTIN / PAN / MSME)
                  </div>
                  <div className="max-h-60 overflow-auto">
                    <table className="w-full text-[11px] text-left">
                      <thead className="bg-white text-[10px] uppercase text-slate-500 border-b sticky top-0">
                        <tr>
                          <th className="px-2.5 py-1.5">Party Name</th>
                          <th className="px-2.5 py-1.5">Type</th>
                          <th className="px-2.5 py-1.5">Missing Fields</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 bg-white">
                        {unifiedData.unifiedExceptions.incompleteMasters.partySamples.slice(0, 50).map((p) => {
                          const missing = [
                            !p.gstin?.trim() ? "GSTIN" : "",
                            !p.pan?.trim() ? "PAN" : "",
                            !p.udyam_reg_no?.trim() ? "MSME" : "",
                          ].filter(Boolean);
                          return (
                            <tr key={p.id} className="hover:bg-purple-50/40">
                              <td className="px-2.5 py-1 font-semibold text-slate-900">{p.name}</td>
                              <td className="px-2.5 py-1 text-slate-600">{p.party_type}</td>
                              <td className="px-2.5 py-1">
                                {missing.map((m) => (
                                  <span key={m} className="mr-1 rounded bg-purple-100 border border-purple-200 px-1.5 py-0 text-[9.5px] font-bold text-purple-900">{m}</span>
                                ))}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="rounded-xl border border-indigo-200 overflow-hidden">
                  <div className="bg-indigo-50 px-3 py-2 font-bold text-indigo-950 border-b border-indigo-200">
                    4. Duplicate Bills &amp; Items Missing HSN ({unifiedData.unifiedExceptions.otherAudit.duplicateBills.length} dup • {unifiedData.unifiedExceptions.incompleteMasters.itemsNoHsnCount} no-HSN)
                  </div>
                  <div className="max-h-60 overflow-auto divide-y divide-slate-100 bg-white">
                    {unifiedData.unifiedExceptions.otherAudit.duplicateBills.map((dup, i) => (
                      <div key={`${dup.gstin}-${dup.inv_no}-${i}`} className="px-3 py-1.5 text-[11px] flex items-center justify-between gap-2 bg-rose-50/40">
                        <div>
                          <span className="font-mono font-bold text-rose-800">{dup.cnt}× DUP</span>{" "}
                          <span className="font-mono font-bold">{dup.inv_no}</span>{" "}
                          <span className="text-slate-500 font-mono text-[10px]">{dup.gstin}</span>
                        </div>
                        <div className="font-mono text-[10px] text-slate-700">{(dup.voucher_nos || []).join(", ")}</div>
                      </div>
                    ))}
                    {unifiedData.unifiedExceptions.incompleteMasters.itemNoHsnSamples.slice(0, 40).map((it) => (
                      <div key={it.id} className="px-3 py-1 text-[11px] flex items-center justify-between gap-2">
                        <span className="font-medium text-slate-900">{it.name}</span>
                        <span className="rounded bg-indigo-100 text-indigo-900 px-1.5 py-0 text-[9.5px] font-bold">NO HSN ({it.unit})</span>
                      </div>
                    ))}
                    {unifiedData.unifiedExceptions.otherAudit.duplicateBills.length === 0 && unifiedData.unifiedExceptions.incompleteMasters.itemNoHsnSamples.length === 0 && (
                      <div className="px-3 py-3 text-center text-emerald-700 font-semibold">Zero duplicate bills &amp; all items have HSN ✓</div>
                    )}
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      ) : activeTab === "SCHEMA_GL" ? (
        <div className="p-4 space-y-4">
          {!schemaAudit ? (
            <div className="p-6 text-center text-slate-500 flex items-center justify-center gap-2">
              <Loader2 className="h-4 w-4 animate-spin text-[#4c3cce]" /> Checking GL double-entry, filing schemas &amp; cross-return integrity...
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className={`rounded-lg border p-2.5 ${schemaAudit.glIntegrity.imbalancedCount === 0 ? "border-emerald-200 bg-emerald-50/70" : "border-rose-300 bg-rose-50"}`}>
                  <div className="text-[10px] font-bold uppercase text-slate-600">GL Double-Entry (Dr = Cr)</div>
                  <div className="font-mono font-extrabold text-sm mt-0.5 text-slate-900">
                    {schemaAudit.glIntegrity.imbalancedCount === 0 ? "✓ 100% Balanced" : `${schemaAudit.glIntegrity.imbalancedCount} Imbalanced`}
                  </div>
                  <div className="text-[10px] text-slate-600">{schemaAudit.glIntegrity.postedCount.toLocaleString("en-IN")} posted vouchers</div>
                </div>
                <div className={`rounded-lg border p-2.5 ${schemaAudit.schemaViolations.invalidGstinCount === 0 ? "border-emerald-200 bg-emerald-50/70" : "border-rose-300 bg-rose-50"}`}>
                  <div className="text-[10px] font-bold uppercase text-slate-600">GSTIN Checksum Schema</div>
                  <div className="font-mono font-extrabold text-sm mt-0.5 text-slate-900">
                    {schemaAudit.schemaViolations.invalidGstinCount === 0 ? "✓ All Valid" : `${schemaAudit.schemaViolations.invalidGstinCount} Invalid`}
                  </div>
                  <div className="text-[10px] text-slate-600">15-char mod-36 check</div>
                </div>
                <div className={`rounded-lg border p-2.5 ${schemaAudit.schemaViolations.missingBoePortCount === 0 ? "border-emerald-200 bg-emerald-50/70" : "border-amber-300 bg-amber-50"}`}>
                  <div className="text-[10px] font-bold uppercase text-slate-600">Import BOE / Port Schema</div>
                  <div className="font-mono font-extrabold text-sm mt-0.5 text-slate-900">
                    {schemaAudit.schemaViolations.missingBoePortCount === 0 ? "✓ Complete" : `${schemaAudit.schemaViolations.missingBoePortCount} Missing`}
                  </div>
                  <div className="text-[10px] text-slate-600">BOE No. &amp; Port Code</div>
                </div>
                <div className={`rounded-lg border p-2.5 ${schemaAudit.schemaViolations.missingGstinTaxableCount === 0 ? "border-emerald-200 bg-emerald-50/70" : "border-amber-300 bg-amber-50"}`}>
                  <div className="text-[10px] font-bold uppercase text-slate-600">Taxable Missing GSTIN</div>
                  <div className="font-mono font-extrabold text-sm mt-0.5 text-slate-900">
                    {schemaAudit.schemaViolations.missingGstinTaxableCount}
                  </div>
                  <div className="text-[10px] text-slate-600">review B2B vs URP</div>
                </div>
              </div>

              {schemaAudit.schemaViolations.sampleInvalidGstins.length > 0 && (
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-[11px] text-rose-900">
                  <strong>Invalid GSTIN(s):</strong> <span className="font-mono">{schemaAudit.schemaViolations.sampleInvalidGstins.join(", ")}</span>
                </div>
              )}

              <div className="rounded-xl border border-slate-200 overflow-x-auto">
                <div className="bg-slate-50 px-3 py-2 font-bold text-slate-800 border-b border-slate-200">
                  Cross-Return Integrity Matrix &amp; Static API Cache Lock (GSTR-1 / 2A / 2B / 3B)
                </div>
                <table className="w-full text-[11px] text-left">
                  <thead className="bg-slate-50/80 text-[10px] uppercase text-slate-500 border-b border-slate-200">
                    <tr>
                      <th className="px-2.5 py-1.5">Return</th>
                      <th className="px-2.5 py-1.5">Cache Policy</th>
                      <th className="px-2.5 py-1.5 text-right">Periods</th>
                      <th className="px-2.5 py-1.5 text-right">Portal Rows</th>
                      <th className="px-2.5 py-1.5 text-right">Matched ✓</th>
                      <th className="px-2.5 py-1.5 text-right">Period Diff</th>
                      <th className="px-2.5 py-1.5 text-right">Mismatched</th>
                      <th className="px-2.5 py-1.5 text-right">Portal Only</th>
                      <th className="px-2.5 py-1.5 text-right">Match %</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {schemaAudit.crossReturnMatrix.map((m) => (
                      <tr key={m.returnType} className="hover:bg-slate-50">
                        <td className="px-2.5 py-1.5 font-mono font-bold text-[#4c3cce]">{m.returnType}</td>
                        <td className="px-2.5 py-1.5">
                          {m.isStaticLocked ? (
                            <span className="rounded-full bg-emerald-100 border border-emerald-300 px-2 py-0.5 text-[9.5px] font-bold text-emerald-900">
                              🔒 Static ({m.staticLockedPeriods} locked)
                            </span>
                          ) : (
                            <span className="rounded-full bg-sky-100 border border-sky-300 px-2 py-0.5 text-[9.5px] font-bold text-sky-900">
                              ↻ Dynamic (Live)
                            </span>
                          )}
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono">{m.periodsCovered}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono">{m.portalRows > 0 ? m.portalRows : `${m.snapshotCount} snap`}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-emerald-800 font-semibold">{m.reconciledCnt}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-purple-800">{m.periodDiffCnt}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-rose-700">{m.mismatchedCnt}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-amber-800">{m.portalOnlyCnt}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono font-bold">{m.matchRatePct}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {schemaAudit.duplicateVouchers && schemaAudit.duplicateVouchers.length > 0 && (
                <div className="rounded-xl border border-rose-300 bg-rose-50/40 overflow-x-auto">
                  <div className="bg-rose-100/80 px-3 py-2 font-bold text-rose-950 border-b border-rose-200 flex items-center justify-between">
                    <span>Duplicate Entries Exception Alert ({schemaAudit.duplicateVouchers.length} group(s) — User Review Required)</span>
                    <span className="text-[10px] font-semibold text-rose-800">Auto-delete disabled — user decides</span>
                  </div>
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-rose-50 text-[10px] uppercase text-rose-900 border-b border-rose-200">
                      <tr>
                        <th className="px-2.5 py-1.5">Type</th>
                        <th className="px-2.5 py-1.5">Duplicate BOE / GSTIN+Inv Key</th>
                        <th className="px-2.5 py-1.5">Vouchers &amp; Status</th>
                        <th className="px-2.5 py-1.5">Parties</th>
                        <th className="px-2.5 py-1.5 text-right">Tax ₹</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rose-100 bg-white">
                      {schemaAudit.duplicateVouchers.map((d, idx) => (
                        <tr key={`${d.dupKind}-${d.refKey}-${idx}`} className="hover:bg-rose-50/50">
                          <td className="px-2.5 py-1.5 font-mono font-bold text-rose-800">{d.dupKind} ({d.dupCount}×)</td>
                          <td className="px-2.5 py-1.5 font-mono font-bold text-slate-900">{d.refKey}</td>
                          <td className="px-2.5 py-1.5 font-mono text-[10.5px]">
                            {d.voucherNumbers.map((vn, i) => (
                              <div key={i}>
                                <strong>{vn}</strong> <span className="text-slate-500">({d.postingDates[i] || "—"})</span>{" "}
                                <span className={`rounded px-1 text-[9.5px] font-bold ${d.reconStatuses[i] === "RECONCILED" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-900"}`}>
                                  {d.reconStatuses[i] || "PENDING"}
                                </span>
                              </div>
                            ))}
                          </td>
                          <td className="px-2.5 py-1.5 text-[10.5px] text-slate-700">
                            {d.partyNames.map((pn, i) => <div key={i}>{pn || "—"}</div>)}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono text-[10.5px]">
                            {d.taxAmounts.map((ta, i) => <div key={i}>₹{fmtInr(ta)}</div>)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {schemaAudit.gstr3bCrossChecks.length > 0 && (
                <div className="rounded-xl border border-slate-200 overflow-x-auto max-h-64">
                  <div className="bg-slate-50 px-3 py-2 font-bold text-slate-800 border-b border-slate-200">
                    GSTR-3B Filed Summary vs GSTR-1 (Outward) &amp; GSTR-2B (ITC) Variance
                  </div>
                  <table className="w-full text-[11px] text-left">
                    <thead className="bg-slate-50/80 text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                      <tr>
                        <th className="px-2.5 py-1.5">Period</th>
                        <th className="px-2.5 py-1.5 text-right">3B Outward Tax</th>
                        <th className="px-2.5 py-1.5 text-right">GSTR-1 Tax</th>
                        <th className="px-2.5 py-1.5 text-right">Out Diff</th>
                        <th className="px-2.5 py-1.5 text-right">3B Net ITC</th>
                        <th className="px-2.5 py-1.5 text-right">GSTR-2B Tax</th>
                        <th className="px-2.5 py-1.5 text-right">ITC Diff</th>
                        <th className="px-2.5 py-1.5 text-right">Paid (Cash)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {schemaAudit.gstr3bCrossChecks.map((r) => (
                        <tr key={r.retPeriod} className="hover:bg-slate-50">
                          <td className="px-2.5 py-1.5 font-mono font-bold">{r.retPeriod}</td>
                          <td className="px-2.5 py-1.5 text-right font-mono">₹{fmtInr(r.outward3bTax)}</td>
                          <td className="px-2.5 py-1.5 text-right font-mono">₹{fmtInr(r.gstr1Tax)}</td>
                          <td className={`px-2.5 py-1.5 text-right font-mono font-bold ${Math.abs(r.outwardDiff) <= 10 ? "text-emerald-700" : "text-rose-700"}`}>
                            ₹{fmtInr(r.outwardDiff)}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono">₹{fmtInr(r.itc3bNet)}</td>
                          <td className="px-2.5 py-1.5 text-right font-mono">₹{fmtInr(r.gstr2bTax)}</td>
                          <td className={`px-2.5 py-1.5 text-right font-mono font-bold ${Math.abs(r.itcDiff) <= 10 ? "text-emerald-700" : "text-amber-800"}`}>
                            ₹{fmtInr(r.itcDiff)}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono text-slate-700">₹{fmtInr(r.paidCash)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}
        </div>
      ) : activeTab === "ERROR_LOG" ? (
        <div className="p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
                <Activity className="h-4 w-4 text-[#4c3cce]" />
                Continuous System Error Log &amp; Self-Learning ML Loop
              </div>
              <div className="text-[10.5px] text-slate-600">
                Every API, GSP, GST Recon &amp; UI failure is scrubbed of secrets, fingerprinted, deduplicated, and fed into ML adaptive rules.
              </div>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={errTraining || errLoading}
                onClick={() => void handleLearnFromErrors()}
                className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] hover:bg-[#3e30b0] text-white px-3 py-1.5 font-bold disabled:opacity-45"
              >
                {errTraining ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Brain className="h-3.5 w-3.5" />}
                {errTraining ? "Learning..." : "Learn from Error Log"}
              </button>
              <button
                type="button"
                disabled={errLoading}
                onClick={() => void loadErrorLog()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1.5 text-slate-700 font-semibold"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${errLoading ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {errSummary && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                <div className="text-[10px] font-bold uppercase text-slate-600">Total Logged</div>
                <div className="font-mono font-extrabold text-sm text-slate-900 mt-0.5">{errSummary.totalEventsLogged}</div>
                <div className="text-[10px] text-slate-500">raw error hits</div>
              </div>
              <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 p-2.5">
                <div className="text-[10px] font-bold uppercase text-indigo-700">Unique Patterns</div>
                <div className="font-mono font-extrabold text-sm text-indigo-950 mt-0.5">{errSummary.uniqueFingerprints}</div>
                <div className="text-[10px] text-indigo-700">deduplicated</div>
              </div>
              <div className="rounded-lg border border-rose-200 bg-rose-50/70 p-2.5">
                <div className="text-[10px] font-bold uppercase text-rose-700">Open</div>
                <div className="font-mono font-extrabold text-sm text-rose-900 mt-0.5">{errSummary.openCount}</div>
                <div className="text-[10px] text-rose-700">{errSummary.criticalCount} critical</div>
              </div>
              <div className="rounded-lg border border-sky-200 bg-sky-50/70 p-2.5">
                <div className="text-[10px] font-bold uppercase text-sky-800">Learned by ML</div>
                <div className="font-mono font-extrabold text-sm text-sky-950 mt-0.5">{errSummary.learnedCount}</div>
                <div className="text-[10px] text-sky-700">v{errModel?.version ?? 1}</div>
              </div>
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-2.5">
                <div className="text-[10px] font-bold uppercase text-emerald-700">Resolved</div>
                <div className="font-mono font-extrabold text-sm text-emerald-900 mt-0.5">{errSummary.resolvedCount}</div>
                <div className="text-[10px] text-emerald-700">human verified</div>
              </div>
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5">
                <div className="text-[10px] font-bold uppercase text-amber-800">Playbook Score</div>
                <div className="font-mono font-extrabold text-sm text-amber-950 mt-0.5">{errModel?.playbookAccuracyPct ?? 92}%</div>
                <div className="text-[10px] text-amber-800">{errSummary.pendingLearning} pending</div>
              </div>
            </div>
          )}

          {errModel && errModel.learnedInsights.length > 0 && (
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3 space-y-1.5">
              <div className="text-[10.5px] font-bold uppercase text-indigo-900 flex items-center gap-1.5">
                <Sparkles className="h-3.5 w-3.5 text-[#4c3cce]" /> What ML Learned From System Error Logs
              </div>
              <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-indigo-950">
                {errModel.learnedInsights.map((ins, idx) => (
                  <li key={idx}>{ins}</li>
                ))}
              </ul>
            </div>
          )}

          {errEntries.length === 0 ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-5 text-center text-emerald-900 font-semibold">
              No system failures recorded yet for this tenant. All API, GSP, GST Recon &amp; UI errors will auto-appear here and feed the ML model.
            </div>
          ) : (
            <div className="rounded-xl border border-slate-200 overflow-x-auto max-h-96">
              <table className="w-full text-[11px] text-left">
                <thead className="bg-slate-50 text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="px-2.5 py-2">Category / Sev</th>
                    <th className="px-2.5 py-2 text-center">Hits</th>
                    <th className="px-2.5 py-2">Source &amp; Message</th>
                    <th className="px-2.5 py-2">Root Cause, How To Fix &amp; ML Action</th>
                    <th className="px-2.5 py-2">Status / Resolve</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 bg-white">
                  {errEntries.map((e) => (
                    <tr key={e.fingerprint} className="align-top hover:bg-slate-50">
                      <td className="px-2.5 py-2 whitespace-nowrap">
                        <div className="font-bold text-slate-900 text-[10.5px]">{e.category.replace(/_/g, " ")}</div>
                        <span className={`inline-block mt-0.5 rounded border px-1.5 py-0 text-[9.5px] font-bold ${SEV_META[e.severity]}`}>
                          {e.severity}
                        </span>
                        <div className="font-mono text-[9.5px] text-slate-400 mt-0.5">{e.fingerprint}</div>
                      </td>
                      <td className="px-2.5 py-2 text-center font-mono font-extrabold text-slate-900 whitespace-nowrap">
                        {e.occurrenceCount}×
                        {e.httpStatus ? <div className="text-[9.5px] font-normal text-slate-500">HTTP {e.httpStatus}</div> : null}
                      </td>
                      <td className="px-2.5 py-2 max-w-xs">
                        <div className="font-mono text-[10px] font-semibold text-[#4c3cce] break-all">{e.source}</div>
                        <div className="text-slate-900 break-words mt-0.5">{e.message}</div>
                        <div className="text-[9.5px] text-slate-400 mt-0.5 font-mono">
                          Last: {new Date(e.lastSeenAt).toLocaleString("en-IN")}
                        </div>
                      </td>
                      <td className="px-2.5 py-2 space-y-1 max-w-md">
                        <div className="text-amber-950 font-semibold">{e.rootCause}</div>
                        <div className="text-[10px] text-indigo-900 bg-indigo-50 border border-indigo-200 rounded px-1.5 py-0.5">
                          Fix: {e.resolutionNote ? `Verified — ${e.resolutionNote} | ` : ""}{e.howToFix}
                        </div>
                        {e.learnedAdjustment && (
                          <div className="text-[10px] text-sky-900 font-semibold">
                            ML Learned: {e.learnedAdjustment}
                          </div>
                        )}
                      </td>
                      <td className="px-2.5 py-2 whitespace-nowrap space-y-1.5">
                        <span
                          className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[9.5px] font-bold ${
                            e.status === "RESOLVED"
                              ? "bg-emerald-100 text-emerald-900 border-emerald-300"
                              : e.status === "LEARNED"
                                ? "bg-sky-100 text-sky-900 border-sky-300"
                                : "bg-rose-100 text-rose-900 border-rose-300"
                          }`}
                        >
                          {e.status === "RESOLVED" && <CheckCircle2 className="h-3 w-3" />}
                          {e.status}
                        </span>
                        {e.status !== "RESOLVED" && (
                          <div className="space-y-1">
                            <input
                              type="text"
                              placeholder="Fix note for ML..."
                              value={fixNotes[e.fingerprint] || ""}
                              onChange={(ev) =>
                                setFixNotes((prev) => ({ ...prev, [e.fingerprint]: ev.target.value }))
                              }
                              className="w-32 rounded border border-slate-300 px-1.5 py-0.5 text-[10px]"
                            />
                            <button
                              type="button"
                              disabled={resolvingFp === e.fingerprint}
                              onClick={() => void handleResolveError(e.fingerprint)}
                              className="block w-full rounded bg-emerald-600 hover:bg-emerald-500 text-white px-2 py-0.5 text-[10px] font-bold disabled:opacity-50"
                            >
                              {resolvingFp === e.fingerprint ? "Saving..." : "Mark Fixed"}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : loading && !audit ? (
        <div className="p-8 text-center text-slate-500 flex items-center justify-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin text-[#4c3cce]" /> Running GST Reconciliation ML engine...
        </div>
      ) : audit ? (
        <div className="p-4 space-y-4">
          {/* ML Telemetry Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 p-2.5">
              <div className="text-[10px] font-bold uppercase text-indigo-700">Model &amp; Version</div>
              <div className="font-mono font-extrabold text-sm text-indigo-950 mt-0.5">
                v{audit.modelSummary.modelVersion}
              </div>
              <div className="text-[10px] text-indigo-700 truncate">
                {audit.modelSummary.samplesTrained.toLocaleString("en-IN")} samples
              </div>
            </div>
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-2.5">
              <div className="text-[10px] font-bold uppercase text-emerald-700">Reconciled Rate</div>
              <div className="font-mono font-extrabold text-sm text-emerald-900 mt-0.5">
                {audit.modelSummary.reconciledRatePct}%
              </div>
              <div className="text-[10px] text-emerald-700">
                {audit.modelSummary.reconciledCount} matched
              </div>
            </div>
            <div className="rounded-lg border border-rose-200 bg-rose-50/70 p-2.5">
              <div className="text-[10px] font-bold uppercase text-rose-700">Exceptions</div>
              <div className="font-mono font-extrabold text-sm text-rose-900 mt-0.5">
                {audit.modelSummary.exceptionCount}
              </div>
              <div className="text-[10px] text-rose-700">
                {audit.headings.filter((h) => h.count > 0).length} active headings
              </div>
            </div>
            <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5">
              <div className="text-[10px] font-bold uppercase text-amber-800">Total Tax at Risk</div>
              <div className="font-mono font-extrabold text-sm text-amber-950 mt-0.5">
                ₹{fmtInr(audit.modelSummary.totalTaxAtRisk)}
              </div>
              <div className="text-[10px] text-amber-800">
                Txbl ₹{fmtInr(audit.modelSummary.totalTaxableAtRisk)}
              </div>
            </div>
            <div className="rounded-lg border border-sky-200 bg-sky-50/70 p-2.5">
              <div className="text-[10px] font-bold uppercase text-sky-800">ML Auto-Matches</div>
              <div className="font-mono font-extrabold text-sm text-sky-950 mt-0.5">
                {audit.modelSummary.autoMatchCandidates}
              </div>
              <div className="text-[10px] text-sky-700">Confidence ≥ 55%</div>
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
              <div className="text-[10px] font-bold uppercase text-slate-600">Vendor Priors</div>
              <div className="font-mono font-extrabold text-sm text-slate-900 mt-0.5">
                {audit.modelSummary.vendorProfilesLearned}
              </div>
              <div className="text-[10px] text-slate-500">
                Weights: G{audit.modelSummary.weights.gstinExactWeight}/I{audit.modelSummary.weights.invFuzzyWeight}/A{audit.modelSummary.weights.amountProximityWeight}
              </div>
            </div>
          </div>

          {/* Top Risk Vendors Learned by ML */}
          {audit.modelSummary.topRiskVendors.length > 0 && (
            <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
              <div className="text-[10px] font-bold uppercase text-slate-600 mb-1.5 flex items-center gap-1">
                <ShieldAlert className="h-3.5 w-3.5 text-rose-600" /> Top Risk Vendors (Learned from Mismatch History)
              </div>
              <div className="flex flex-wrap gap-1.5">
                {audit.modelSummary.topRiskVendors.slice(0, 8).map((v) => (
                  <span
                    key={v.gstin}
                    className="rounded-full border border-rose-200 bg-white px-2.5 py-0.5 text-[10.5px] font-semibold text-slate-800"
                    title={`${v.gstin} • Matched ${v.matchedCount}/${v.totalSeen} • Lag: ${v.periodLagCount} • Inv Prefix: ${v.invPrefixIssueCount}`}
                  >
                    {v.partyName.slice(0, 26)} •{" "}
                    <span className="font-mono text-rose-700">{v.mismatchCount} err</span>{" "}
                    <span className="font-mono text-slate-500">({Math.round(v.reliabilityScore * 100)}% OK)</span>
                  </span>
                ))}
              </div>
            </div>
          )}

          {/* ML Suggested Books ↔ Portal Matches */}
          {audit.mlSuggestions.length > 0 && (
            <div className="rounded-xl border border-sky-300 bg-sky-50/40 overflow-hidden">
              <div className="px-3 py-2 bg-sky-100/80 border-b border-sky-200 flex items-center justify-between">
                <span className="font-bold text-sky-950 flex items-center gap-1.5">
                  <Sparkles className="h-3.5 w-3.5 text-sky-700" />
                  ML-Predicted Counterpart Matches (Unmatched Books ↔ Portal Pairs: {audit.mlSuggestions.length})
                </span>
                <span className="text-[10px] text-sky-800">Sorted by ML confidence %</span>
              </div>
              <div className="overflow-x-auto max-h-60">
                <table className="w-full text-[11px] text-left">
                  <thead className="bg-white text-[10px] uppercase text-slate-500 border-b border-sky-200">
                    <tr>
                      <th className="px-2.5 py-1.5">Conf.</th>
                      <th className="px-2.5 py-1.5">Party &amp; Section</th>
                      <th className="px-2.5 py-1.5">Books Inv / Date</th>
                      <th className="px-2.5 py-1.5">Portal Inv / Date</th>
                      <th className="px-2.5 py-1.5 text-right">Tax Diff ₹</th>
                      <th className="px-2.5 py-1.5">Signals &amp; How To Fix</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-sky-100 bg-white">
                    {audit.mlSuggestions.slice(0, 30).map((s) => (
                      <tr key={`${s.booksRowId}_${s.portalRowId}`} className="align-top hover:bg-sky-50/50">
                        <td className="px-2.5 py-1.5">
                          <span
                            className={`inline-block rounded-full border px-2 py-0.5 font-mono font-bold text-[10px] ${
                              s.confidencePct >= 80
                                ? "bg-emerald-100 text-emerald-900 border-emerald-300"
                                : "bg-amber-100 text-amber-950 border-amber-300"
                            }`}
                          >
                            {s.confidencePct}%
                          </span>
                        </td>
                        <td className="px-2.5 py-1.5">
                          <div className="font-semibold text-slate-900">{s.partyName}</div>
                          <div className="font-mono text-[10px] text-slate-500">{s.section} • {s.booksGstin || s.portalGstin}</div>
                        </td>
                        <td className="px-2.5 py-1.5 font-mono">
                          <div className="font-bold text-slate-900">{s.booksInvNo}</div>
                          <div className="text-[10px] text-slate-500">{s.booksDate} • ₹{fmtInr(s.booksTax)}</div>
                        </td>
                        <td className="px-2.5 py-1.5 font-mono">
                          <div className="font-bold text-sky-800 italic">{s.portalInvNo}</div>
                          <div className="text-[10px] text-slate-500">{s.portalDate} • ₹{fmtInr(s.portalTax)}</div>
                        </td>
                        <td className={`px-2.5 py-1.5 text-right font-mono font-bold ${Math.abs(s.taxDiff) <= 1 ? "text-emerald-700" : "text-rose-700"}`}>
                          ₹{fmtInr(s.taxDiff)}
                        </td>
                        <td className="px-2.5 py-1.5 space-y-0.5">
                          <div className="flex flex-wrap gap-1">
                            {s.signals.map((sig) => (
                              <span key={sig} className="rounded bg-sky-50 border border-sky-200 px-1 py-0 text-[9.5px] font-semibold text-sky-900">
                                {sig}
                              </span>
                            ))}
                          </div>
                          <div className="text-[10px] text-indigo-900">Fix: {s.recommendedAction}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Heading-Wise Statutory Exceptions Report */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-slate-900 flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4 text-amber-600" />
                Heading-Wise GST Exceptions Report (Reason + How To Fix)
              </div>
              <label className="inline-flex items-center gap-1.5 text-[10.5px] text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showZeroHeadings}
                  onChange={(e) => setShowZeroHeadings(e.target.checked)}
                  className="accent-[#4c3cce]"
                />
                Show 0-entry headings
              </label>
            </div>

            {audit.headings
              .filter((h) => showZeroHeadings || h.count > 0)
              .map((h) => {
                const isOpen = Boolean(expandedCodes[h.code]);
                return (
                  <div key={h.code} className="rounded-xl border border-slate-200 overflow-hidden">
                    <button
                      type="button"
                      onClick={() =>
                        setExpandedCodes((prev) => ({ ...prev, [h.code]: !prev[h.code] }))
                      }
                      className="w-full px-3.5 py-2.5 bg-slate-50 hover:bg-indigo-50/40 flex flex-wrap items-center justify-between gap-2 text-left"
                    >
                      <div className="space-y-0.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className={`rounded border px-1.5 py-0 text-[9.5px] font-bold ${SEV_META[h.severity]}`}>
                            {h.severity}
                          </span>
                          <span className="font-bold text-slate-900">{h.heading}</span>
                          <span className="text-[10px] font-mono text-slate-500">({h.statutoryRef})</span>
                        </div>
                        <div className="text-[10.5px] text-indigo-900 font-medium">
                          Kaise Sahi Karein: {h.recommendedAction}
                        </div>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <div className="text-right font-mono">
                          <div className="font-bold text-slate-900">{h.count} entr{h.count === 1 ? "y" : "ies"}</div>
                          <div className="text-[10.5px] font-bold text-rose-700">₹{fmtInr(h.taxAtRisk)} tax</div>
                        </div>
                        {isOpen ? (
                          <ChevronUp className="h-4 w-4 text-slate-500" />
                        ) : (
                          <ChevronDown className="h-4 w-4 text-slate-500" />
                        )}
                      </div>
                    </button>

                    {isOpen && h.entries.length > 0 && (
                      <div className="overflow-x-auto max-h-80 border-t border-slate-200">
                        <table className="w-full text-[11px] text-left">
                          <thead className="bg-white text-[10px] uppercase text-slate-500 border-b border-slate-200 sticky top-0">
                            <tr>
                              <th className="px-2.5 py-1.5">Date / Period</th>
                              <th className="px-2.5 py-1.5">Party &amp; GSTIN</th>
                              <th className="px-2.5 py-1.5">Sec / Doc</th>
                              <th className="px-2.5 py-1.5 text-right">Books / Portal Tax</th>
                              <th className="px-2.5 py-1.5 text-right">Risk ₹</th>
                              <th className="px-2.5 py-1.5">Exact Reason &amp; Kaise Sahi Karein</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100 bg-white">
                            {h.entries.slice(0, 100).map((e) => (
                              <tr key={e.id} className="align-top hover:bg-slate-50">
                                <td className="px-2.5 py-1.5 font-mono whitespace-nowrap">
                                  <div>{formatDateDdMmYy(e.invoiceDate, "—")}</div>
                                  <div className="text-[10px] text-sky-700 italic">{e.postingPeriod || e.portalPeriod}</div>
                                </td>
                                <td className="px-2.5 py-1.5">
                                  <div className="font-semibold text-slate-900">{e.partyName}</div>
                                  <div className="font-mono text-[10px] text-slate-500">
                                    {e.partyGstin || "—"}
                                    {e.vendorReliabilityPct !== undefined && (
                                      <span className="ml-1 text-indigo-700">({e.vendorReliabilityPct}% reliable)</span>
                                    )}
                                  </div>
                                </td>
                                <td className="px-2.5 py-1.5 font-mono whitespace-nowrap">
                                  <div className="font-bold text-[#4c3cce]">{e.section}</div>
                                  <div className="text-[10px] text-slate-800">{e.invoiceNumber || e.voucherNumber}</div>
                                  {e.boeNo && <div className="text-[9.5px] text-cyan-800">BOE: {e.boeNo}</div>}
                                </td>
                                <td className="px-2.5 py-1.5 text-right font-mono whitespace-nowrap">
                                  <div>₹{fmtInr(e.booksTax)}</div>
                                  <div className="text-sky-700 italic text-[10px]">₹{fmtInr(e.portalTax)}</div>
                                </td>
                                <td className="px-2.5 py-1.5 text-right font-mono font-bold text-rose-700 whitespace-nowrap">
                                  ₹{fmtInr(e.taxAtRisk)}
                                </td>
                                <td className="px-2.5 py-1.5 space-y-0.5">
                                  <div className="font-semibold text-amber-950">{e.reason}</div>
                                  <div className="text-[10px] text-indigo-900 bg-indigo-50 border border-indigo-200 rounded px-1.5 py-0.5 inline-block">
                                    Fix: {e.actionHint}
                                  </div>
                                  {e.mlMatchedRef && (
                                    <div className="text-[10px] text-sky-900 font-mono">
                                      ML Match ({e.mlConfidencePct}%): {e.mlMatchedRef}
                                    </div>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                        {h.entries.length > 100 && (
                          <div className="px-3 py-1.5 bg-slate-50 text-[10px] text-slate-500 border-t">
                            Showing top 100 of {h.entries.length} entries (sorted by Tax at Risk ₹). Use <strong>Exceptions CSV</strong> to export all rows.
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            {audit.headings.every((h) => h.count === 0) && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-center font-semibold text-emerald-800">
                All entries in {audit.returnType} are 100% reconciled — zero exceptions found!
              </div>
            )}
          </div>
        </div>
      ) : null}
    </div>
  );
}
