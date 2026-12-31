"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import {
  AlertTriangle,
  ArrowLeftRight,
  Banknote,
  CheckCircle2,
  Download,
  ExternalLink,
  FileWarning,
  Landmark,
  Layers,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Copy,
  X,
} from "lucide-react";
import type { GeneratedNoticeReplyDraft, NoticeReplyTone } from "@/lib/gst-notice-reply-ml";
import type { Entity, Voucher } from "@/db/schema";
import {
  GST_API_CAPABILITY_MATRIX,
  buildDrc03PayloadJson,
  buildPmt06ChallanJson,
  buildPmt09TransferJson,
  buildRfd01RefundJson,
  computeBooksSixGstLedgers,
  computeGstRefundEligibility,
  emptyPortalHubStore,
  parsePortalLedgerBalances,
  scanBooksForNoticeRisks,
  sumMinorHead,
  type GstChallanRecord,
  type GstDrc03Record,
  type GstMinorHeadMatrix,
  type GstNoticeFormType,
  type GstNoticeRecord,
  type GstNoticeStatus,
  type GstPortalHubStore,
  type GstRefundCategory,
  type GstRefundStatus,
  type GstReversalStatementEntry,
  type ParsedPortalLedgerBalances,
} from "@/lib/gst-portal-hub";

type HubTab = "ledgers" | "notices" | "challans" | "refunds" | "schemas" | "exceptions" | "apis";

function fmt(n: number) {
  return (Number(n) || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function downloadJson(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function zeroMinor(): GstMinorHeadMatrix {
  return { tax: 0, interest: 0, penalty: 0, fee: 0, other: 0 };
}

function daysUntil(isoDate: string): number | null {
  if (!isoDate || !/^\d{4}-\d{2}-\d{2}/.test(isoDate)) return null;
  const targetMs = Date.parse(`${isoDate.slice(0, 10)}T00:00:00Z`);
  const todayIstIso = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
  const todayMs = Date.parse(`${todayIstIso}T00:00:00Z`);
  if (!Number.isFinite(targetMs) || !Number.isFinite(todayMs)) return null;
  return Math.round((targetMs - todayMs) / 86400000);
}

export function GstPortalApiHub({
  tenantId,
  entity,
  vouchers,
  retPeriod,
  testMode,
  onCallGsp,
  onStatus,
  onError,
}: {
  tenantId: string;
  entity: Entity | null;
  vouchers: Voucher[];
  retPeriod: string;
  testMode: boolean;
  onCallGsp: (action: string, extra?: Record<string, unknown>) => Promise<Record<string, unknown> | null>;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}) {
  const [hubTab, setHubTab] = useState<HubTab>("ledgers");
  const [store, setStore] = useState<GstPortalHubStore>(emptyPortalHubStore);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [apiResult, setApiResult] = useState<{ label: string; data: Record<string, unknown> } | null>(null);
  const [portalBalances, setPortalBalances] = useState<ParsedPortalLedgerBalances | null>(null);

  // ML Notice Reply Studio modal state
  const [replyTarget, setReplyTarget] = useState<Partial<GstNoticeRecord> & { formType: GstNoticeFormType; refNo: string } | null>(null);
  const [replyTone, setReplyTone] = useState<NoticeReplyTone>("LEGAL_DETAILED");
  const [replyUseLlm, setReplyUseLlm] = useState(false);
  const [replyLoading, setReplyLoading] = useState(false);
  const [replyDraftMeta, setReplyDraftMeta] = useState<GeneratedNoticeReplyDraft | null>(null);
  const [replyText, setReplyText] = useState("");
  const [mlReplySamples, setMlReplySamples] = useState(0);

  useEffect(() => {
    if (!replyTarget) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        setReplyTarget(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [replyTarget]);

  // Notice form state
  const [nRef, setNRef] = useState("");
  const [nDin, setNDin] = useState("");
  const [nForm, setNForm] = useState<GstNoticeFormType>("ASMT-10");
  const [nPeriod, setNPeriod] = useState(retPeriod);
  const [nDue, setNDue] = useState(() =>
    new Date(Date.now() + 330 * 60_000 + 15 * 86400000).toISOString().slice(0, 10)
  );
  const [nTax, setNTax] = useState("");
  const [nInt, setNInt] = useState("");
  const [nPen, setNPen] = useState("");
  const [nSubj, setNSubj] = useState("");
  const [nStatus, setNStatus] = useState<GstNoticeStatus>("OPEN");

  // Reversal / Reclaim entry state
  const [revType, setRevType] = useState<GstReversalStatementEntry["entryType"]>("REVERSAL_TABLE_4B2");
  const [revIgst, setRevIgst] = useState("");
  const [revCgst, setRevCgst] = useState("");
  const [revSgst, setRevSgst] = useState("");
  const [revReason, setRevReason] = useState("");

  // PMT-06 Challan state
  const [chReason, setChReason] = useState<GstChallanRecord["reason"]>("ANY_OTHER");
  const [chMode, setChMode] = useState<GstChallanRecord["paymentMode"]>("EPAYMENT");
  const [chIgst, setChIgst] = useState<GstMinorHeadMatrix>(zeroMinor);
  const [chCgst, setChCgst] = useState<GstMinorHeadMatrix>(zeroMinor);
  const [chSgst, setChSgst] = useState<GstMinorHeadMatrix>(zeroMinor);
  const [chCess, setChCess] = useState<GstMinorHeadMatrix>(zeroMinor);
  const [cpinLookup, setCpinLookup] = useState("");

  // PMT-09 Transfer state
  const [p9FromMaj, setP9FromMaj] = useState<"IGST" | "CGST" | "SGST" | "CESS">("CGST");
  const [p9FromMin, setP9FromMin] = useState<"tax" | "interest" | "penalty" | "fee" | "other">("tax");
  const [p9ToMaj, setP9ToMaj] = useState<"IGST" | "CGST" | "SGST" | "CESS">("IGST");
  const [p9ToMin, setP9ToMin] = useState<"tax" | "interest" | "penalty" | "fee" | "other">("tax");
  const [p9Amt, setP9Amt] = useState("");
  const [p9Reason, setP9Reason] = useState("");

  // DRC-03 state
  const [d3Cause, setD3Cause] = useState<GstDrc03Record["cause"]>("VOLUNTARY");
  const [d3NoticeRef, setD3NoticeRef] = useState("");
  const [d3Mode, setD3Mode] = useState<GstDrc03Record["payMode"]>("CASH_LEDGER");
  const [d3Igst, setD3Igst] = useState("");
  const [d3Cgst, setD3Cgst] = useState("");
  const [d3Sgst, setD3Sgst] = useState("");
  const [d3Int, setD3Int] = useState("");

  // Versioned GST Portal Schemas (JSONB — Old + New) & Maker-Checker GST Exception Report state
  type PortalSchemaRow = {
    schema_key: string;
    form_code: string;
    category: string;
    version: string;
    status: "ACTIVE" | "LEGACY";
    effective_from: string;
    effective_to: string;
    title: string;
    source: string;
    schema_jsonb: { keyFields?: string[]; sections?: string[]; notes?: string };
  };
  type GstExceptionRow = {
    fingerprint: string;
    lineId: string;
    voucherId: string;
    voucherNo: string;
    voucherType: string;
    postingDate: string;
    partyName: string;
    itemName: string;
    hsnCode: string;
    billedGstRate: number;
    expectedGstRate: number;
    taxableAmount: number;
    taxDiffInr: number;
    issueType: string;
    severity: "HIGH" | "MEDIUM";
    reason: string;
    notificationNo: string;
    penaltyRiskNote: string;
    confirmed?: { remarks: string; confirmedBy: string; confirmedAt: string } | null;
  };
  const [schemasList, setSchemasList] = useState<PortalSchemaRow[]>([]);
  const [schemasLoading, setSchemasLoading] = useState(false);
  const [schemaStatusFilter, setSchemaStatusFilter] = useState<"ALL" | "ACTIVE" | "LEGACY">("ALL");
  const [schemaCategoryFilter, setSchemaCategoryFilter] = useState<string>("ALL");
  const [exceptionsOpen, setExceptionsOpen] = useState<GstExceptionRow[]>([]);
  const [exceptionsConfirmed, setExceptionsConfirmed] = useState<GstExceptionRow[]>([]);
  const [exceptionsScanned, setExceptionsScanned] = useState(0);
  const [exceptionsLoading, setExceptionsLoading] = useState(false);
  const [exceptionSubView, setExceptionSubView] = useState<"OPEN" | "CONFIRMED">("OPEN");
  const [exceptionRemarksByFp, setExceptionRemarksByFp] = useState<Record<string, string>>({});
  const [exceptionBusyFp, setExceptionBusyFp] = useState<string | null>(null);

  // User-Defined Multi-Period GST Return & Electronic Ledger JSON Fetcher (Via Portal API / Live Books)
  const [selReturns, setSelReturns] = useState<string[]>(["GSTR1", "GSTR2A", "GSTR2B", "GSTR3B"]);
  const [selLedgers, setSelLedgers] = useState<string[]>(["CREDIT_LEDGER", "CASH_LEDGER", "LIABILITY_LEDGER", "PAYMENT_DETAILS"]);
  const [fpFromYm, setFpFromYm] = useState<string>("");
  const [fpToYm, setFpToYm] = useState<string>("");
  const [allPeriodsLoading, setAllPeriodsLoading] = useState(false);
  const [allPeriodsData, setAllPeriodsData] = useState<{
    periodCount: number;
    range: { firstFp: string; lastFp: string; firstYm: string; lastYm: string } | null;
    portalApiBridge?: { liveGspConfigured: boolean; status: string; message: string };
    electronicLedgersSummary?: { creditLedgerTotal: number; liabilityLedgerTotal: number; cashLedgerEstTotal: number; paymentDetailsCount: number };
    note: string;
    periods: Array<{
      ym: string;
      fp: string;
      source: string;
      salesCount: number;
      salesCancelledCount: number;
      purchaseCount: number;
      outTaxable: number;
      outIgst: number;
      outCgst: number;
      outSgst: number;
      inTaxable: number;
      inIgst: number;
      inCgst: number;
      inSgst: number;
      netCashEst?: number;
      gstr1Json?: unknown;
      gstr2Json?: unknown;
      gstr3bJson?: unknown;
      ledgers?: unknown;
    }>;
  } | null>(null);

  const toggleArr = (arr: string[], val: string, set: (next: string[]) => void) => {
    set(arr.includes(val) ? arr.filter((x) => x !== val) : [...arr, val]);
  };

  const buildAllPeriodsUrl = useCallback(
    (download: boolean) => {
      const qs = new URLSearchParams({
        tenantId,
        entityId: entity?.id || "",
        returns: selReturns.join(",") || "GSTR1,GSTR3B",
        ledgers: selLedgers.join(","),
        viaPortalApi: "1",
      });
      if (fpFromYm) qs.set("fromYm", fpFromYm);
      if (fpToYm) qs.set("toYm", fpToYm);
      if (download) qs.set("download", "1");
      return `/api/gst/all-periods-json?${qs.toString()}`;
    },
    [tenantId, entity?.id, selReturns, selLedgers, fpFromYm, fpToYm]
  );

  const fetchAllPeriodsGstJson = useCallback(async () => {
    if (!tenantId || !entity?.id) {
      onStatus("Select a specific company first to fetch return & ledger data.");
      return;
    }
    setAllPeriodsLoading(true);
    try {
      const res = await fetch(buildAllPeriodsUrl(false), { cache: "no-store" });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(String(j.error || `HTTP ${res.status}`));
      setAllPeriodsData(j);
      // If Live GSP mode is active, also trigger real GSP ledger API probe cleanly
      if (!testMode && selLedgers.length > 0) {
        await onCallGsp("gstr3b_ledgers", { retPeriod }).catch(() => null);
      }
      onStatus(`Fetched ${j.periodCount || 0} period(s) for [${selReturns.join(", ")}] & [${selLedgers.length} ledger(s)] ✓`);
    } catch (err) {
      onStatus(err instanceof Error ? err.message : "Failed to fetch GST return & ledger data");
    } finally {
      setAllPeriodsLoading(false);
    }
  }, [tenantId, entity?.id, buildAllPeriodsUrl, testMode, selLedgers, selReturns, onCallGsp, retPeriod, onStatus]);

  const loadSchemas = useCallback(async () => {
    setSchemasLoading(true);
    try {
      const res = await fetch("/api/gst/schemas");
      const json = await res.json();
      if (res.ok && Array.isArray(json.schemas)) setSchemasList(json.schemas);
    } catch {
      // keep previous list
    } finally {
      setSchemasLoading(false);
    }
  }, []);

  const loadExceptions = useCallback(async () => {
    if (!tenantId) return;
    setExceptionsLoading(true);
    try {
      const ent = entity?.id ? `&entityId=${encodeURIComponent(entity.id)}` : "";
      const res = await fetch(`/api/gst/exceptions?tenantId=${encodeURIComponent(tenantId)}${ent}`);
      const json = await res.json();
      if (res.ok) {
        setExceptionsOpen(Array.isArray(json.openExceptions) ? json.openExceptions : []);
        setExceptionsConfirmed(Array.isArray(json.confirmedExceptions) ? json.confirmedExceptions : []);
        setExceptionsScanned(Number(json.scannedLines || 0));
      }
    } catch {
      // keep previous list
    } finally {
      setExceptionsLoading(false);
    }
  }, [tenantId, entity?.id]);

  useEffect(() => {
    if (hubTab === "schemas" && schemasList.length === 0) void loadSchemas();
    if (hubTab === "exceptions") void loadExceptions();
  }, [hubTab, schemasList.length, loadSchemas, loadExceptions]);

  async function handleConfirmException(ex: GstExceptionRow) {
    const remarks = (exceptionRemarksByFp[ex.fingerprint] || "").trim();
    if (remarks.length < 5) {
      onError?.("Enter verification remarks (at least 5 characters) before confirming & dismissing an exception.");
      return;
    }
    setExceptionBusyFp(ex.fingerprint);
    try {
      const res = await fetch("/api/gst/exceptions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          fingerprint: ex.fingerprint,
          voucherId: ex.voucherId,
          lineId: ex.lineId,
          voucherNo: ex.voucherNo,
          issueType: ex.issueType,
          remarks,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Confirmation failed");
      onStatus?.(`Verified & archived GST exception on ${ex.voucherNo} (audit-logged).`);
      setExceptionRemarksByFp((prev) => {
        const next = { ...prev };
        delete next[ex.fingerprint];
        return next;
      });
      await loadExceptions();
    } catch (err) {
      onError?.(err instanceof Error ? err.message : "Failed to confirm GST exception");
    } finally {
      setExceptionBusyFp(null);
    }
  }
  const [d3Pen, setD3Pen] = useState("");
  const [d3Remarks, setD3Remarks] = useState("");

  // Refund RFD-01 state
  const [rfCat, setRfCat] = useState<GstRefundCategory>("EXPWOP");
  const [rfFrom, setRfFrom] = useState(() => {
    const ist = new Date(Date.now() + 330 * 60_000);
    return `${ist.getUTCFullYear()}-${String(ist.getUTCMonth() + 1).padStart(2, "0")}-01`;
  });
  const [rfTo, setRfTo] = useState(() =>
    new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
  );
  const [rfIgst, setRfIgst] = useState("");
  const [rfCgst, setRfCgst] = useState("");
  const [rfSgst, setRfSgst] = useState("");
  const [rfCess, setRfCess] = useState("");
  const [rfBank, setRfBank] = useState("");
  const [rfIfsc, setRfIfsc] = useState("");
  const [rfUndertaking, setRfUndertaking] = useState(false);
  const [arnLookup, setArnLookup] = useState("");
  // Rule 89(4)/89(5) live calculator inputs
  const [calcExpT, setCalcExpT] = useState("");
  const [calcInvT, setCalcInvT] = useState("");
  const [calcAdjT, setCalcAdjT] = useState("");
  const [calcOutInv, setCalcOutInv] = useState("");
  const [calcItcGoods, setCalcItcGoods] = useState("");
  const [calcItcSvc, setCalcItcSvc] = useState("");

  const entityId = entity?.id || "";
  const gstin = entity?.gstin || "";

  const loadStore = useCallback(async () => {
    if (!tenantId || !entityId) return;
    setLoading(true);
    try {
      const res = await fetch(
        `/api/gst/portal-hub?tenantId=${encodeURIComponent(tenantId)}&entityId=${encodeURIComponent(entityId)}`,
        { cache: "no-store" }
      );
      const json = (await res.json().catch(() => null)) as { ok?: boolean; store?: GstPortalHubStore; error?: string } | null;
      if (res.ok && json?.ok && json.store) {
        setStore(json.store);
      } else {
        onError(json?.error || `Failed to load GST Portal Hub (HTTP ${res.status})`);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "Network error loading GST Portal Hub");
    } finally {
      setLoading(false);
    }
  }, [tenantId, entityId, onError]);

  useEffect(() => {
    if (!tenantId || !entityId) return;
    let cancelled = false;
    const ctrl = new AbortController();
    queueMicrotask(() => {
      if (!cancelled) {
        setStore(emptyPortalHubStore());
        setPortalBalances(null);
        setApiResult(null);
      }
    });
    fetch(
      `/api/gst/portal-hub?tenantId=${encodeURIComponent(tenantId)}&entityId=${encodeURIComponent(entityId)}`,
      { cache: "no-store", signal: ctrl.signal }
    )
      .then((res) => (res.ok ? res.json().catch(() => null) : null))
      .then((json: { ok?: boolean; store?: GstPortalHubStore } | null) => {
        if (!cancelled && json?.ok && json.store) setStore(json.store);
      })
      .catch(() => {
        // ignore abort / transient load errors
      });
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [tenantId, entityId]);

  const mutateHub = useCallback(
    async (payload: Record<string, unknown>, okMsg: string) => {
      if (!tenantId || !entityId) return false;
      setBusy(true);
      onError(null);
      try {
        const res = await fetch("/api/gst/portal-hub", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tenantId, entityId, ...payload }),
        });
        const json = (await res.json().catch(() => ({}))) as { ok?: boolean; store?: GstPortalHubStore; error?: string };
        if (!res.ok || !json.ok) {
          onError(json.error || `Request failed (${res.status})`);
          return false;
        }
        if (json.store) setStore(json.store);
        onStatus(okMsg);
        return true;
      } catch (err) {
        onError(err instanceof Error ? err.message : "Network error");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [tenantId, entityId, onError, onStatus]
  );

  const runGspProbe = useCallback(
    async (action: string, label: string, extra?: Record<string, unknown>) => {
      setBusy(true);
      try {
        const resp = await onCallGsp(action, { retPeriod, ...extra });
        if (resp) {
          setApiResult({ label, data: resp });
          if (action === "gstr3b_ledgers") {
            const parsed = parsePortalLedgerBalances(resp);
            if (parsed) {
              setPortalBalances(parsed);
              onStatus(`Live Portal Ledgers parsed — Credit ₹${fmt(parsed.credit.total)}, Cash ₹${fmt(parsed.cash.total)} ✓`);
            }
          }
        }
      } finally {
        setBusy(false);
      }
    },
    [onCallGsp, onStatus, retPeriod]
  );

  const handleGenerateNoticeReply = useCallback(
    async (
      target: Partial<GstNoticeRecord> & { formType: GstNoticeFormType; refNo: string },
      toneOverride?: NoticeReplyTone,
      useLlmOverride?: boolean
    ) => {
      if (!tenantId || !entityId) return;
      setReplyTarget(target);
      setReplyLoading(true);
      onError(null);
      try {
        const res = await fetch("/api/gst/notice-reply", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "generate_reply",
            tenantId,
            entityId,
            tone: toneOverride ?? replyTone,
            useLlm: useLlmOverride ?? replyUseLlm,
            notice: {
              formType: target.formType,
              refNo: target.refNo,
              din: target.din,
              period: target.period || retPeriod,
              issueDate: target.issueDate,
              dueDate: target.dueDate,
              taxDemand: Number(target.taxDemand || 0),
              interestDemand: Number(target.interestDemand || 0),
              penaltyDemand: Number(target.penaltyDemand || 0),
              subject: target.subject || "",
              notes: target.notes || "",
            },
          }),
        });
        const json = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          draft?: GeneratedNoticeReplyDraft;
          mlSamplesTrained?: number;
          error?: string;
        };
        if (!res.ok || !json.ok || !json.draft) {
          onError(json.error || "Failed to generate ML reply draft");
          return;
        }
        setReplyDraftMeta(json.draft);
        setReplyText(json.draft.replyText);
        if (typeof json.mlSamplesTrained === "number") setMlReplySamples(json.mlSamplesTrained);
      } catch (err) {
        onError(err instanceof Error ? err.message : "Network error generating reply");
      } finally {
        setReplyLoading(false);
      }
    },
    [tenantId, entityId, replyTone, replyUseLlm, retPeriod, onError]
  );

  const handleSaveReplyFeedback = useCallback(
    async (outcome: "DRAFT_SAVED" | "REPLIED" | "CLOSED_FAVORABLE") => {
      if (!replyTarget || !tenantId || !entityId || replyText.trim().length < 20) return;
      setBusy(true);
      onError(null);
      try {
        const res = await fetch("/api/gst/notice-reply", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "save_feedback",
            tenantId,
            entityId,
            noticeId: replyTarget.id || "",
            formType: replyTarget.formType,
            replyForm: replyDraftMeta?.replyForm || "",
            subject: replyTarget.subject || "",
            tone: replyTone,
            outcome,
            replyText,
            learnedSnippet: replyText.slice(0, 260),
          }),
        });
        const json = (await res.json().catch(() => ({}))) as {
          ok?: boolean;
          mlSamplesTrained?: number;
          store?: GstPortalHubStore;
          error?: string;
        };
        if (!res.ok || !json.ok) {
          onError(json.error || "Failed to save reply feedback");
          return;
        }
        if (typeof json.mlSamplesTrained === "number") setMlReplySamples(json.mlSamplesTrained);
        if (json.store) setStore(json.store);
        onStatus(`Reply ${outcome === "REPLIED" ? "marked REPLIED" : "saved"} & ML trained (${json.mlSamplesTrained ?? mlReplySamples} samples) ✓`);
      } catch (err) {
        onError(err instanceof Error ? err.message : "Network error saving feedback");
      } finally {
        setBusy(false);
      }
    },
    [replyTarget, replyText, replyDraftMeta, replyTone, tenantId, entityId, mlReplySamples, onError, onStatus]
  );

  const handleUploadPortalLedgerJson = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parsePortalLedgerBalances(text);
      if (!parsed) {
        onError("Uploaded JSON did not contain recognizable GST Credit/Cash/Liability ledger balances.");
        return;
      }
      setPortalBalances(parsed);
      onError(null);
      onStatus(`Imported ${file.name} — Credit ₹${fmt(parsed.credit.total)}, Cash ₹${fmt(parsed.cash.total)} ✓`);
    } catch {
      onError("Could not read uploaded JSON file.");
    }
  };

  const entityVouchers = useMemo(
    () => vouchers.filter((v) => !entityId || v.entity_id === entityId),
    [vouchers, entityId]
  );
  const sixLedgers = useMemo(() => computeBooksSixGstLedgers(entityVouchers, store), [entityVouchers, store]);
  const noticeRisks = useMemo(() => scanBooksForNoticeRisks(entityVouchers), [entityVouchers]);

  const refundEligibility = useMemo(() => {
    const expAuto = entityVouchers
      .filter((v) => {
        if (v.status !== "POSTED" || v.voucher_type !== "SALES") return false;
        const nonIndia = Boolean(v.country_of_residence && v.country_of_residence.toLowerCase() !== "india");
        const taggedExport = /export|sez/i.test(`${v.gst_return_section || ""} ${v.voucher_sub_type || ""}`);
        return nonIndia || taggedExport;
      })
      .reduce((s, v) => s + Number(v.taxable_amount || v.total_amount || 0), 0);
    const totalSalesAuto = entityVouchers
      .filter((v) => v.status === "POSTED" && v.voucher_type === "SALES")
      .reduce((s, v) => s + Number(v.taxable_amount || v.total_amount || 0), 0);
    return computeGstRefundEligibility({
      exportZeroRatedTurnover: calcExpT !== "" ? Number(calcExpT) : expAuto,
      invertedRatedTurnover: Number(calcInvT || 0),
      adjustedTotalTurnover: calcAdjT !== "" ? Number(calcAdjT) : totalSalesAuto,
      outputTaxOnInverted: Number(calcOutInv || 0),
      netItcInputsGoods: calcItcGoods !== "" ? Number(calcItcGoods) : sixLedgers.creditLedger.total,
      netItcInputServices: Number(calcItcSvc || 0),
    });
  }, [entityVouchers, calcExpT, calcInvT, calcAdjT, calcOutInv, calcItcGoods, calcItcSvc, sixLedgers.creditLedger.total]);

  const challanTotal =
    sumMinorHead(chIgst) + sumMinorHead(chCgst) + sumMinorHead(chSgst) + sumMinorHead(chCess);

  const handleSaveNotice = async (e: React.FormEvent) => {
    e.preventDefault();
    const ok = await mutateHub(
      {
        action: "upsert_notice",
        notice: {
          refNo: nRef,
          din: nDin,
          formType: nForm,
          period: nPeriod,
          dueDate: nDue,
          taxDemand: Number(nTax || 0),
          interestDemand: Number(nInt || 0),
          penaltyDemand: Number(nPen || 0),
          subject: nSubj || `${nForm} Notice`,
          status: nStatus,
          source: "MANUAL",
        },
      },
      `Notice ${nRef} saved to GST Register ✓`
    );
    if (ok) {
      setNRef("");
      setNDin("");
      setNTax("");
      setNInt("");
      setNPen("");
      setNSubj("");
    }
  };

  const handleSaveChallan = async () => {
    const ok = await mutateHub(
      {
        action: "save_challan",
        challan: {
          reason: chReason,
          paymentMode: chMode,
          retPeriod,
          igst: chIgst,
          cgst: chCgst,
          sgst: chSgst,
          cess: chCess,
        },
      },
      "PMT-06 Challan saved & JSON ready ✓"
    );
    if (ok) {
      setChIgst(zeroMinor());
      setChCgst(zeroMinor());
      setChSgst(zeroMinor());
      setChCess(zeroMinor());
    }
  };

  const handleSaveRefund = async (e: React.FormEvent) => {
    e.preventDefault();
    const totalClaimed =
      Number(rfIgst || 0) + Number(rfCgst || 0) + Number(rfSgst || 0) + Number(rfCess || 0);
    if (totalClaimed <= 0) {
      onStatus("RFD-01 error: Enter at least one refund claim amount (> ₹0).");
      return;
    }
    const cleanIfsc = rfIfsc.trim().toUpperCase();
    if (!rfBank.trim() || !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(cleanIfsc)) {
      onStatus("RFD-01 error: Valid bank account number and 11-char Indian IFSC (e.g. HDFC0001234) are required.");
      return;
    }
    if (!rfUndertaking) {
      onStatus("RFD-01 error: Confirm the statutory declaration/undertaking before saving.");
      return;
    }
    const ok = await mutateHub(
      {
        action: "save_refund",
        refund: {
          category: rfCat,
          periodFrom: rfFrom,
          periodTo: rfTo,
          claimedIgst: Number(rfIgst || 0),
          claimedCgst: Number(rfCgst || 0),
          claimedSgst: Number(rfSgst || 0),
          claimedCess: Number(rfCess || 0),
          bankAccountNo: rfBank.trim(),
          bankIfsc: cleanIfsc,
          undertakingAccepted: rfUndertaking,
          status: "DRAFT",
        },
      },
      "RFD-01 Refund Claim validated & saved to PostgreSQL ✓"
    );
    if (ok) {
      setRfIgst("");
      setRfCgst("");
      setRfSgst("");
      setRfCess("");
      setRfUndertaking(false);
    }
  };

  const renderMinorInputs = (label: string, val: GstMinorHeadMatrix, setVal: (v: GstMinorHeadMatrix) => void) => (
    <tr className="border-t border-slate-100">
      <td className="py-1.5 px-2 font-bold text-slate-800">{label}</td>
      {(["tax", "interest", "penalty", "fee", "other"] as const).map((k) => (
        <td key={k} className="py-1 px-1">
          <input
            type="number"
            min={0}
            step="0.01"
            value={val[k] || ""}
            onChange={(e) => setVal({ ...val, [k]: Math.max(0, Number(e.target.value) || 0) })}
            placeholder="0"
            aria-label={`${label} ${k}`}
            className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-[11px]"
          />
        </td>
      ))}
      <td className="py-1.5 px-2 text-right font-mono font-bold text-[#4c3cce]">₹{fmt(sumMinorHead(val))}</td>
    </tr>
  );

  return (
    <div className="space-y-4 pb-24 text-xs">
      {/* Header + Sub-tabs */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[#4c3cce]" />
              GST Portal API Hub — Notices, All 6 Ledgers, Challans &amp; Refunds
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Entity: <strong className="text-slate-700">{entity?.name || "Select Company"}</strong> ({gstin || "No GSTIN"}) • Mode:{" "}
              <strong className={testMode ? "text-amber-700" : "text-emerald-700"}>
                {testMode ? "Sandbox Test Mode" : "Live GSP Mode"}
              </strong>{" "}
              • Honest API status (no fabricated notices/CPINs/ARNs)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href="https://services.gst.gov.in/services/login"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[11px] font-semibold text-[#4c3cce]"
            >
              Open GST Portal <ExternalLink className="h-3 w-3" />
            </a>
            <button
              type="button"
              onClick={() => void loadStore()}
              disabled={loading}
              aria-label="Refresh GST Portal Hub"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} /> Refresh
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 bg-slate-100 p-1 rounded-lg">
          {(
            [
              ["ledgers", "All 6 Electronic Ledgers", Layers],
              ["notices", `Notices & Orders (${store.notices.length})`, FileWarning],
              ["challans", `Challans PMT-06 / 09 / DRC-03 (${store.challans.length + store.drc03Payments.length})`, Banknote],
              ["refunds", `Refunds RFD-01 & ARN (${store.refunds.length})`, Landmark],
              ["schemas", `Portal Schemas (${schemasList.length || 35})`, Layers],
              ["exceptions", `GST Exceptions (${exceptionsOpen.length})`, AlertTriangle],
              ["apis", "All GSP APIs Console", Search],
            ] as const
          ).map(([id, lbl, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setHubTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition ${
                hubTab === id ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span>{lbl}</span>
            </button>
          ))}
        </div>
      </div>

      {/* ==================== TAB 1: ALL 6 ELECTRONIC LEDGERS ==================== */}
      {hubTab === "ledgers" && (
        <div className="space-y-4">
          {/* User-Defined Multi-Period GST Return & Electronic Ledger Fetcher (Via Portal API / Books) */}
          <div className="bg-indigo-50/60 border border-indigo-200 rounded-xl p-4 space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <div className="text-xs font-extrabold text-indigo-950">User-Defined GST Return &amp; Ledger Fetcher (Via API / Multi-Period)</div>
                <div className="text-[10px] text-indigo-800">
                  Choose exact Return(s), Electronic Ledger(s) &amp; Period Range (`From` → `To`). Pulls via Portal API when live GSP keys are connected, plus live PostgreSQL books &amp; saved snapshots.
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={allPeriodsLoading || !entity?.id}
                  onClick={() => void fetchAllPeriodsGstJson()}
                  className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] disabled:opacity-50 px-3 py-1.5 text-[11px] font-bold text-white"
                >
                  {allPeriodsLoading ? "Fetching..." : "Fetch Selected (Via API)"}
                </button>
                {entity?.id && (
                  <button
                    type="button"
                    onClick={() => window.open(buildAllPeriodsUrl(true), "_blank")}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-[11px] font-bold text-white"
                  >
                    <Download className="h-3.5 w-3.5" /> Download Bundle (.json)
                  </button>
                )}
              </div>
            </div>

            {/* User-Defined Selectors: Returns, Ledgers, Period Range */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-2.5 text-[10.5px]">
              <div className="bg-white rounded-lg border border-indigo-200 p-2.5 space-y-1.5">
                <div className="font-bold text-slate-700 uppercase text-[9.5px]">1. Select Return(s)</div>
                <div className="flex flex-wrap gap-1.5">
                  {["GSTR1", "GSTR2A", "GSTR2B", "GSTR3B", "GSTR9", "GSTR9C", "CMP08"].map((rt) => (
                    <label key={rt} className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 cursor-pointer font-semibold ${selReturns.includes(rt) ? "bg-indigo-600 text-white border-indigo-600" : "bg-slate-50 text-slate-700 border-slate-200"}`}>
                      <input type="checkbox" className="hidden" checked={selReturns.includes(rt)} onChange={() => toggleArr(selReturns, rt, setSelReturns)} />
                      {rt}
                    </label>
                  ))}
                </div>
              </div>

              <div className="bg-white rounded-lg border border-indigo-200 p-2.5 space-y-1.5">
                <div className="font-bold text-slate-700 uppercase text-[9.5px]">2. Select Portal Ledger(s)</div>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    ["CREDIT_LEDGER", "Credit (PMT-02)"],
                    ["CASH_LEDGER", "Cash (PMT-05)"],
                    ["LIABILITY_LEDGER", "Liability (PMT-01)"],
                    ["PAYMENT_DETAILS", "Payments"],
                  ].map(([id, lbl]) => (
                    <label key={id} className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 cursor-pointer font-semibold ${selLedgers.includes(id) ? "bg-emerald-600 text-white border-emerald-600" : "bg-slate-50 text-slate-700 border-slate-200"}`}>
                      <input type="checkbox" className="hidden" checked={selLedgers.includes(id)} onChange={() => toggleArr(selLedgers, id, setSelLedgers)} />
                      {lbl}
                    </label>
                  ))}
                </div>
              </div>

              <div className="bg-white rounded-lg border border-indigo-200 p-2.5 space-y-1.5">
                <div className="font-bold text-slate-700 uppercase text-[9.5px]">3. Period Range (Month)</div>
                <div className="flex items-center gap-1.5">
                  <input type="month" value={fpFromYm} onChange={(e) => setFpFromYm(e.target.value)} className="flex-1 rounded border border-slate-300 px-1.5 py-0.5 font-mono text-[10px]" aria-label="From month" />
                  <span>→</span>
                  <input type="month" value={fpToYm} onChange={(e) => setFpToYm(e.target.value)} className="flex-1 rounded border border-slate-300 px-1.5 py-0.5 font-mono text-[10px]" aria-label="To month" />
                </div>
                <div className="flex flex-wrap gap-1">
                  {[
                    ["All Years", "", ""],
                    ["FY 26-27", "2026-04", "2027-03"],
                    ["FY 25-26", "2025-04", "2026-03"],
                    ["FY 24-25", "2024-04", "2025-03"],
                  ].map(([lbl, f, t]) => (
                    <button key={lbl} type="button" onClick={() => { setFpFromYm(f); setFpToYm(t); }} className={`rounded border px-1.5 py-0.5 text-[9.5px] font-semibold ${fpFromYm === f && fpToYm === t ? "bg-indigo-100 text-[#4c3cce] border-indigo-300" : "bg-slate-50 text-slate-600 border-slate-200"}`}>
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {allPeriodsData && (
              <div className="space-y-2">
                {allPeriodsData.portalApiBridge && (
                  <div className={`rounded-lg border px-3 py-1.5 text-[10px] font-semibold ${allPeriodsData.portalApiBridge.liveGspConfigured ? "border-emerald-300 bg-emerald-50 text-emerald-900" : "border-amber-300 bg-amber-50 text-amber-900"}`}>
                    Portal API Status: <strong>{allPeriodsData.portalApiBridge.status}</strong> — {allPeriodsData.portalApiBridge.message}
                  </div>
                )}
                {allPeriodsData.electronicLedgersSummary && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px] font-mono">
                    <div className="rounded-lg bg-white border border-emerald-200 px-2.5 py-1.5"><span className="font-sans text-emerald-700 font-bold block">Credit Ledger (Range)</span>₹{fmt(allPeriodsData.electronicLedgersSummary.creditLedgerTotal)}</div>
                    <div className="rounded-lg bg-white border border-rose-200 px-2.5 py-1.5"><span className="font-sans text-rose-700 font-bold block">Liability Ledger (Range)</span>₹{fmt(allPeriodsData.electronicLedgersSummary.liabilityLedgerTotal)}</div>
                    <div className="rounded-lg bg-white border border-sky-200 px-2.5 py-1.5"><span className="font-sans text-sky-700 font-bold block">Est. Cash Ledger</span>₹{fmt(allPeriodsData.electronicLedgersSummary.cashLedgerEstTotal)}</div>
                    <div className="rounded-lg bg-white border border-slate-200 px-2.5 py-1.5"><span className="font-sans text-slate-600 font-bold block">Periods Loaded</span>{allPeriodsData.periodCount} ({allPeriodsData.range ? `${allPeriodsData.range.firstFp}→${allPeriodsData.range.lastFp}` : "—"})</div>
                  </div>
                )}
                {allPeriodsData.periods.length > 0 && (
                  <div className="max-h-56 overflow-y-auto rounded-lg border border-indigo-200 bg-white">
                    <table className="w-full text-[10px]">
                      <thead className="bg-slate-100 border-b border-slate-200 sticky top-0 text-slate-700">
                        <tr>
                          <th className="py-1.5 px-2 text-left font-mono">Period (FP)</th>
                          <th className="py-1.5 px-2 text-left">Source</th>
                          <th className="py-1.5 px-2 text-right font-mono">Sales / Canc</th>
                          <th className="py-1.5 px-2 text-right font-mono">Out Taxable</th>
                          <th className="py-1.5 px-2 text-right font-mono">Out GST</th>
                          <th className="py-1.5 px-2 text-right font-mono">In ITC</th>
                          <th className="py-1.5 px-2 text-center">JSON</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {allPeriodsData.periods.map((p) => (
                          <tr key={p.fp} className="hover:bg-indigo-50/50">
                            <td className="py-1 px-2 font-mono font-bold text-slate-900">{p.fp} ({p.ym})</td>
                            <td className="py-1 px-2 text-[9px] text-indigo-700 font-semibold">{p.source}</td>
                            <td className="py-1 px-2 text-right font-mono">{p.salesCount} / <span className="text-rose-700">{p.salesCancelledCount}</span></td>
                            <td className="py-1 px-2 text-right font-mono">₹{fmt(p.outTaxable)}</td>
                            <td className="py-1 px-2 text-right font-mono">₹{fmt(p.outIgst + p.outCgst + p.outSgst)}</td>
                            <td className="py-1 px-2 text-right font-mono text-emerald-700">₹{fmt(p.inIgst + p.inCgst + p.inSgst)}</td>
                            <td className="py-1 px-2 text-center">
                              <button
                                type="button"
                                onClick={() => downloadJson(`GST_${entity?.company_code || "CO"}_${p.fp}.json`, p)}
                                className="rounded bg-indigo-50 border border-indigo-200 hover:bg-[#4c3cce] hover:text-white px-1.5 py-0.5 font-bold text-[#4c3cce]"
                              >
                                JSON
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {/* 1. Credit Ledger PMT-02 */}
            <div className="bg-white border border-emerald-200 rounded-xl p-4 shadow-sm space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase text-emerald-700">1. Electronic Credit Ledger (PMT-02)</span>
                <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-bold text-emerald-800">LIVE API</span>
              </div>
              <div className="text-lg font-extrabold font-mono text-emerald-950">₹{fmt(sixLedgers.creditLedger.total)}</div>
              <div className="grid grid-cols-2 gap-1 text-[10px] font-mono text-slate-600">
                <span>IGST: ₹{fmt(sixLedgers.creditLedger.igst)}</span>
                <span>CGST: ₹{fmt(sixLedgers.creditLedger.cgst)}</span>
                <span>SGST: ₹{fmt(sixLedgers.creditLedger.sgst)}</span>
                <span>CESS: ₹{fmt(sixLedgers.creditLedger.cess)}</span>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runGspProbe("gstr3b_ledgers", "Cash & Credit Ledgers (/v1/gstr3b/ledgers)")}
                className="w-full rounded-lg bg-emerald-700 hover:bg-emerald-800 py-1.5 font-semibold text-white disabled:opacity-50"
              >
                Fetch Live Credit &amp; Cash (API)
              </button>
            </div>

            {/* 2. Cash Ledger PMT-05 */}
            <div className="bg-white border border-sky-200 rounded-xl p-4 shadow-sm space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase text-sky-700">2. Electronic Cash Ledger (PMT-05)</span>
                <span className="rounded bg-sky-100 px-1.5 py-0.5 text-[9px] font-bold text-sky-800">LIVE API</span>
              </div>
              <div className="text-lg font-extrabold font-mono text-sky-950">₹{fmt(sixLedgers.cashLedgerEstimate.totalCashRequired)}</div>
              <div className="text-[10px] text-slate-600 space-y-0.5 font-mono">
                <div>Net Output Cash (Rule 88A / Sec 49(5)): ₹{fmt(sixLedgers.cashLedgerEstimate.netCashPayable)}</div>
                <div>RCM Cash Req: ₹{fmt(sixLedgers.cashLedgerEstimate.rcmCashLiability)}</div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const est = sixLedgers.cashLedgerEstimate;
                  setChIgst({ ...zeroMinor(), tax: est.igst });
                  setChCgst({ ...zeroMinor(), tax: est.cgst });
                  setChSgst({ ...zeroMinor(), tax: est.sgst });
                  setChCess({ ...zeroMinor(), tax: est.cess });
                  setHubTab("challans");
                }}
                className="w-full rounded-lg bg-sky-700 hover:bg-sky-800 py-1.5 font-semibold text-white"
              >
                Prefill PMT-06 Cash Challan →
              </button>
            </div>

            {/* 3. Liability Register PMT-01 */}
            <div className="bg-white border border-indigo-200 rounded-xl p-4 shadow-sm space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase text-[#4c3cce]">3. Liability Register (PMT-01)</span>
                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold text-amber-800">GSP BRIDGE</span>
              </div>
              <div className="text-lg font-extrabold font-mono text-slate-900">₹{fmt(sixLedgers.liabilityRegister.totalLiability)}</div>
              <div className="text-[10px] text-slate-600 space-y-0.5 font-mono">
                <div>Part I (Returns): ₹{fmt(sixLedgers.liabilityRegister.part1ReturnOutput)}</div>
                <div>Part II (Demands): ₹{fmt(sixLedgers.liabilityRegister.part2OpenNoticesDemand)}</div>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runGspProbe("gst_liability_ledger_fetch", "Liability Register (PMT-01)")}
                className="w-full rounded-lg border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 py-1.5 font-semibold text-[#4c3cce]"
              >
                Try Live Fetch (GSP Bridge)
              </button>
            </div>

            {/* 4. Credit Reversal & Reclaim Statement */}
            <div className="bg-white border border-amber-200 rounded-xl p-4 shadow-sm space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase text-amber-800">4. Credit Reversal &amp; Reclaim</span>
                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[9px] font-bold text-amber-800">4(B)(2) / 4(D)(1)</span>
              </div>
              <div className="text-lg font-extrabold font-mono text-amber-950">₹{fmt(sixLedgers.reversalAndReclaim.netReclaimableBalance)}</div>
              <div className="text-[10px] text-slate-600 space-y-0.5 font-mono">
                <div>Reversed: ₹{fmt(sixLedgers.reversalAndReclaim.totalReversed)}</div>
                <div>Reclaimed: ₹{fmt(sixLedgers.reversalAndReclaim.totalReclaimed)}</div>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runGspProbe("gst_reversal_ledger_fetch", "Credit Reversal & Reclaim Statement")}
                className="w-full rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 py-1.5 font-semibold text-amber-900"
              >
                Sync Reversal Ledger (GSP)
              </button>
            </div>

            {/* 5. RCM Liability & ITC Statement */}
            <div className="bg-white border border-purple-200 rounded-xl p-4 shadow-sm space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase text-purple-800">5. RCM Liability &amp; ITC Ledger</span>
                <span className="rounded bg-purple-100 px-1.5 py-0.5 text-[9px] font-bold text-purple-800">SEC 9(3)/9(4)</span>
              </div>
              <div className="text-lg font-extrabold font-mono text-purple-950">₹{fmt(sixLedgers.rcmStatement.rcmLiabilityTotal)}</div>
              <div className="text-[10px] text-slate-600 space-y-0.5 font-mono">
                <div>IGST: ₹{fmt(sixLedgers.rcmStatement.rcmIgst)} | C+S: ₹{fmt(sixLedgers.rcmStatement.rcmCgst + sixLedgers.rcmStatement.rcmSgst)}</div>
                <div>Eligible RCM ITC: ₹{fmt(sixLedgers.rcmStatement.rcmEligibleItcTotal)}</div>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void runGspProbe("gst_rcm_ledger_fetch", "RCM Liability & ITC Statement")}
                className="w-full rounded-lg border border-purple-300 bg-purple-50 hover:bg-purple-100 py-1.5 font-semibold text-purple-900"
              >
                Sync RCM Statement (GSP)
              </button>
            </div>

            {/* 6. Negative Liability Statement */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-[10px] font-bold uppercase text-slate-700">6. Negative Liability Statement</span>
                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold text-slate-700">AUTO BOOKS</span>
              </div>
              <div className="text-lg font-extrabold font-mono text-slate-900">₹{fmt(sixLedgers.negativeLiabilityStatement.carryForwardNegative)}</div>
              <div className="text-[10px] text-slate-600 space-y-0.5 font-mono">
                <div>Sales Output: ₹{fmt(sixLedgers.negativeLiabilityStatement.salesOutput)}</div>
                <div>CN Excess C/F: ₹{fmt(sixLedgers.negativeLiabilityStatement.creditNoteExcess)}</div>
              </div>
              <button
                type="button"
                onClick={() => downloadJson(`ALL_6_GST_LEDGERS_${gstin || "CO"}_${retPeriod}.json`, { gstin, retPeriod, ledgers: sixLedgers, reversals: store.reversals })}
                className="w-full inline-flex items-center justify-center gap-1 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 py-1.5 font-semibold text-slate-800"
              >
                <Download className="h-3 w-3" /> Export All 6 Ledgers JSON
              </button>
            </div>
          </div>

          {/* Portal JSON Import + Books vs Portal Variance */}
          <div className="bg-white border border-indigo-200 rounded-xl p-4 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="font-bold text-slate-900">Books vs GST Portal Ledger Reconciliation</h4>
                <p className="text-[11px] text-slate-500">Auto-populated from Live API (<code className="font-mono">/v1/gstr3b/ledgers</code>) or upload an official GST Portal Ledger JSON export.</p>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-[11px] font-semibold text-[#4c3cce] hover:bg-indigo-100">
                <Download className="h-3.5 w-3.5 rotate-180" />
                Upload Portal Ledger JSON
                <input
                  type="file"
                  accept=".json,application/json"
                  onChange={(e) => void handleUploadPortalLedgerJson(e)}
                  aria-label="Upload official GST Portal ledger JSON"
                  className="hidden"
                />
              </label>
            </div>
            {portalBalances ? (
              <div className="overflow-x-auto">
                <table className="w-full text-[11px]">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="py-1.5 px-2 text-left">Ledger / Tax Head</th>
                      <th className="py-1.5 px-2 text-right">Books (₹)</th>
                      <th className="py-1.5 px-2 text-right">Portal ({portalBalances.sourceLabel})</th>
                      <th className="py-1.5 px-2 text-right">Variance (Books − Portal)</th>
                    </tr>
                  </thead>
                  <tbody className="font-mono">
                    {(
                      [
                        ["Credit IGST", sixLedgers.creditLedger.igst, portalBalances.credit.igst],
                        ["Credit CGST", sixLedgers.creditLedger.cgst, portalBalances.credit.cgst],
                        ["Credit SGST", sixLedgers.creditLedger.sgst, portalBalances.credit.sgst],
                        ["Credit CESS", sixLedgers.creditLedger.cess, portalBalances.credit.cess],
                        ["Credit TOTAL", sixLedgers.creditLedger.total, portalBalances.credit.total],
                        ["Cash TOTAL (Est vs Portal)", sixLedgers.cashLedgerEstimate.totalCashRequired, portalBalances.cash.total],
                        ["Liability TOTAL", sixLedgers.liabilityRegister.totalLiability, portalBalances.liabilityTotal],
                      ] as const
                    ).map(([lbl, bk, pt]) => {
                      const diff = Math.round((bk - pt) * 100) / 100;
                      const isTot = lbl.includes("TOTAL");
                      return (
                        <tr key={lbl} className={`border-t border-slate-100 ${isTot ? "bg-indigo-50/40 font-bold" : ""}`}>
                          <td className="py-1.5 px-2 font-sans text-slate-800">{lbl}</td>
                          <td className="py-1.5 px-2 text-right">₹{fmt(bk)}</td>
                          <td className="py-1.5 px-2 text-right">₹{fmt(pt)}</td>
                          <td className={`py-1.5 px-2 text-right font-bold ${Math.abs(diff) < 1 ? "text-emerald-700" : "text-rose-700"}`}>
                            {diff > 0 ? "+" : ""}₹{fmt(diff)}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="rounded-lg border border-dashed border-slate-200 bg-slate-50 px-3 py-2 text-[11px] text-slate-500">
                Click &ldquo;Fetch Live Credit &amp; Cash (API)&rdquo; or upload a GST Portal ledger JSON file to compare exact head-wise IGST/CGST/SGST/CESS balances against books.
              </div>
            )}
          </div>

          {/* Log Reversal / Reclaim Statement Entry */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
            <h4 className="font-bold text-slate-900">Log Credit Reversal / Reclaim Statement Entry (Rule 37 / 42 / 43 / Table 4B2 / 4D1)</h4>
            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
              <select value={revType} onChange={(e) => setRevType(e.target.value as GstReversalStatementEntry["entryType"])} className="rounded-lg border border-slate-300 px-2 py-1.5 bg-white font-semibold">
                <option value="REVERSAL_TABLE_4B2">Reversal 4(B)(2)</option>
                <option value="RULE_37_180D">Rule 37 (180d)</option>
                <option value="RULE_42_43">Rule 42 / 43</option>
                <option value="RECLAIM_TABLE_4D1">Reclaim 4(D)(1)</option>
              </select>
              <input type="number" min={0} placeholder="IGST ₹" value={revIgst} onChange={(e) => setRevIgst(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
              <input type="number" min={0} placeholder="CGST ₹" value={revCgst} onChange={(e) => setRevCgst(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
              <input type="number" min={0} placeholder="SGST ₹" value={revSgst} onChange={(e) => setRevSgst(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
              <input placeholder="Reason / Invoice Ref" value={revReason} onChange={(e) => setRevReason(e.target.value)} className="rounded-lg border border-slate-300 px-2 py-1.5" />
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  const ig = Math.max(0, Number(revIgst || 0));
                  const cg = Math.max(0, Number(revCgst || 0));
                  const sg = Math.max(0, Number(revSgst || 0));
                  if (ig + cg + sg <= 0) {
                    onError("Enter a positive IGST, CGST, or SGST amount to record.");
                    return;
                  }
                  void mutateHub(
                    {
                      action: "save_reversal",
                      entry: {
                        period: retPeriod,
                        entryType: revType,
                        igst: ig,
                        cgst: cg,
                        sgst: sg,
                        reason: revReason,
                      },
                    },
                    "Reversal / Reclaim statement entry recorded ✓"
                  ).then((ok) => {
                    if (ok) {
                      setRevIgst("");
                      setRevCgst("");
                      setRevSgst("");
                      setRevReason("");
                    }
                  });
                }}
                className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white disabled:opacity-50"
              >
                + Record
              </button>
            </div>
            {store.reversals.length > 0 && (
              <div className="overflow-x-auto max-h-40">
                <table className="w-full text-[11px]">
                  <thead className="bg-slate-50 text-slate-600">
                    <tr>
                      <th className="py-1.5 px-2 text-left">Period</th>
                      <th className="py-1.5 px-2 text-left">Type</th>
                      <th className="py-1.5 px-2 text-right">IGST</th>
                      <th className="py-1.5 px-2 text-right">CGST</th>
                      <th className="py-1.5 px-2 text-right">SGST</th>
                      <th className="py-1.5 px-2 text-right">Total</th>
                      <th className="py-1.5 px-2 text-left">Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {store.reversals.map((r) => (
                      <tr key={r.id} className="border-t border-slate-100 font-mono">
                        <td className="py-1 px-2">{r.period}</td>
                        <td className="py-1 px-2 font-sans font-semibold">{r.entryType}</td>
                        <td className="py-1 px-2 text-right">{fmt(r.igst)}</td>
                        <td className="py-1 px-2 text-right">{fmt(r.cgst)}</td>
                        <td className="py-1 px-2 text-right">{fmt(r.sgst)}</td>
                        <td className="py-1 px-2 text-right font-bold">{fmt(r.total)}</td>
                        <td className="py-1 px-2 font-sans text-slate-600">{r.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== TAB 2: NOTICES & ORDERS ==================== */}
      {hubTab === "notices" && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-bold text-slate-900">GST Notices &amp; Demand Orders Register</h4>
              <p className="text-[11px] text-slate-500">Track ASMT-10, DRC-01, DRC-01B, DRC-01C, DRC-07, SCN, REG-17, ADT-01 &amp; RFD-08 with live due-date countdown.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() => void runGspProbe("gst_notices_fetch", "Fetch GST Notices & Orders (GSP)")}
                className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white disabled:opacity-50"
              >
                Fetch Notices from Portal (API)
              </button>
              <button
                type="button"
                onClick={() => downloadJson(`GST_NOTICES_${gstin || "CO"}.json`, { gstin, notices: store.notices })}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700"
              >
                <Download className="h-3 w-3" /> Export JSON
              </button>
            </div>
          </div>

          {/* Proactive Books Notice-Risk Scanner */}
          <div className="bg-white border border-amber-200 rounded-xl p-4 shadow-sm space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="font-bold text-slate-900 flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4 text-amber-600" />
                  Proactive Notice-Risk Scanner (POSTED Books)
                </h4>
                <p className="text-[11px] text-slate-500">
                  Detects real triggers for ASMT-10, DRC-01, DRC-01C, Rule 37 (&gt;180d unpaid ITC) &amp; Rule 138 (&gt;₹50k missing E-Way Bill).
                </p>
              </div>
              <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${noticeRisks.length > 0 ? "bg-amber-100 text-amber-900" : "bg-emerald-100 text-emerald-800"}`}>
                {noticeRisks.length > 0 ? `${noticeRisks.length} Risk Trigger${noticeRisks.length === 1 ? "" : "s"}` : "Clean Books ✓"}
              </span>
            </div>
            {noticeRisks.length > 0 && (
              <div className="overflow-x-auto max-h-56">
                <table className="w-full text-[11px]">
                  <thead className="bg-amber-50/70 text-amber-950">
                    <tr>
                      <th className="py-1.5 px-2 text-left">Likely Form</th>
                      <th className="py-1.5 px-2 text-left">Voucher / Period</th>
                      <th className="py-1.5 px-2 text-left">Risk Summary</th>
                      <th className="py-1.5 px-2 text-right">Exposure ₹</th>
                      <th className="py-1.5 px-2 text-center">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {noticeRisks.map((rk) => (
                      <tr key={rk.id} className="border-t border-slate-100 hover:bg-amber-50/30">
                        <td className="py-1.5 px-2 font-mono font-bold">
                          <span className={`rounded px-1.5 py-0.5 text-[10px] ${rk.severity === "HIGH" ? "bg-rose-100 text-rose-800" : "bg-amber-100 text-amber-900"}`}>
                            {rk.likelyNoticeForm}
                          </span>
                        </td>
                        <td className="py-1.5 px-2 font-mono text-slate-700">
                          {rk.voucherNumber}
                          <div className="text-[9px] text-slate-400">{rk.period || "—"}</div>
                        </td>
                        <td className="py-1.5 px-2 text-slate-700">{rk.summary}</td>
                        <td className="py-1.5 px-2 text-right font-mono font-bold">₹{fmt(rk.riskAmount)}</td>
                        <td className="py-1.5 px-2 text-center">
                          <div className="inline-flex flex-wrap items-center justify-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                setNRef(`RISK-${rk.voucherNumber}`);
                                setNForm(rk.likelyNoticeForm);
                                if (rk.period) setNPeriod(rk.period);
                                setNTax(String(rk.riskAmount || ""));
                                setNSubj(rk.summary.slice(0, 140));
                                onStatus(`Prefilled ${rk.likelyNoticeForm} notice form for ${rk.voucherNumber} — review & save.`);
                              }}
                              className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-[#4c3cce] hover:bg-indigo-100 whitespace-nowrap"
                            >
                              Track as Notice
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void handleGenerateNoticeReply({
                                  formType: rk.likelyNoticeForm,
                                  refNo: `RISK-${rk.voucherNumber}`,
                                  period: rk.period || retPeriod,
                                  taxDemand: rk.riskAmount,
                                  subject: rk.summary,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
                            >
                              <Sparkles className="h-2.5 w-2.5" /> ML Reply
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <form onSubmit={handleSaveNotice} className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
            <div className="font-bold text-slate-800 flex items-center gap-1.5"><Plus className="h-3.5 w-3.5 text-[#4c3cce]" /> Add / Log Portal Notice</div>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              <input required value={nRef} onChange={(e) => setNRef(e.target.value)} placeholder="Notice Ref No *" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <input value={nDin} onChange={(e) => setNDin(e.target.value)} placeholder="DIN (Optional)" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <select value={nForm} onChange={(e) => setNForm(e.target.value as GstNoticeFormType)} className="rounded-lg border border-slate-300 px-2 py-1.5 bg-white font-semibold">
                {["ASMT-10", "DRC-01", "DRC-01A", "DRC-01B", "DRC-01C", "DRC-07", "REG-17", "ADT-01", "RFD-08", "SCN", "OTHER"].map((f) => (
                  <option key={f} value={f}>{f}</option>
                ))}
              </select>
              <input value={nPeriod} onChange={(e) => setNPeriod(e.target.value)} placeholder="Period (MMYYYY)" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <input type="date" value={nDue} onChange={(e) => setNDue(e.target.value)} aria-label="Notice Due Date" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <input type="number" min={0} value={nTax} onChange={(e) => setNTax(e.target.value)} placeholder="Tax Demand ₹" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <input type="number" min={0} value={nInt} onChange={(e) => setNInt(e.target.value)} placeholder="Interest ₹" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <input type="number" min={0} value={nPen} onChange={(e) => setNPen(e.target.value)} placeholder="Penalty ₹" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <select value={nStatus} onChange={(e) => setNStatus(e.target.value as GstNoticeStatus)} className="rounded-lg border border-slate-300 px-2 py-1.5 bg-white font-semibold">
                {["OPEN", "IN_REVIEW", "REPLIED", "PAID_DRC03", "CLOSED"].map((s) => (
                  <option key={s} value={s}>{s}</option>
                ))}
              </select>
              <input value={nSubj} onChange={(e) => setNSubj(e.target.value)} placeholder="Subject / Discrepancy" className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
            </div>
            <button type="submit" disabled={busy} className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white disabled:opacity-50">
              Save Notice to Register
            </button>
          </form>

          <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="py-2 px-3 text-left">Form / Ref</th>
                  <th className="py-2 px-2 text-left">Period</th>
                  <th className="py-2 px-2 text-left">Subject</th>
                  <th className="py-2 px-2 text-right">Total Demand</th>
                  <th className="py-2 px-2 text-center">Due Date</th>
                  <th className="py-2 px-2 text-center">Status</th>
                  <th className="py-2 px-2 text-center">Action</th>
                </tr>
              </thead>
              <tbody>
                {store.notices.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-400">
                      No notices logged yet. Click &ldquo;Fetch Notices from Portal (API)&rdquo; or add a portal notice above.
                    </td>
                  </tr>
                ) : (
                  store.notices.map((n) => {
                    const du = daysUntil(n.dueDate);
                    const totalDem = n.taxDemand + n.interestDemand + n.penaltyDemand;
                    const urgent = n.status !== "CLOSED" && n.status !== "PAID_DRC03" && du !== null && du <= 7;
                    return (
                      <tr key={n.id} className="border-t border-slate-100 hover:bg-slate-50">
                        <td className="py-2 px-3 font-mono font-bold text-slate-900">
                          {n.formType} <span className="text-[#4c3cce]">{n.refNo}</span>
                          {n.din && <div className="text-[9px] text-slate-400">DIN: {n.din}</div>}
                        </td>
                        <td className="py-2 px-2 font-mono">{n.period || "—"}</td>
                        <td className="py-2 px-2 text-slate-700">{n.subject}</td>
                        <td className="py-2 px-2 text-right font-mono font-bold">₹{fmt(totalDem)}</td>
                        <td className="py-2 px-2 text-center font-mono">
                          <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${urgent ? "bg-rose-100 text-rose-800" : "bg-slate-100 text-slate-700"}`}>
                            {formatDateDdMmYy(n.dueDate)} {du !== null ? `(${du < 0 ? `${Math.abs(du)}d overdue` : `${du}d left`})` : ""}
                          </span>
                        </td>
                        <td className="py-2 px-2 text-center font-bold">{n.status}</td>
                        <td className="py-2 px-2 text-center">
                          <div className="inline-flex flex-wrap items-center justify-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                if (n.replyDraft) {
                                  setReplyTarget(n);
                                  setReplyText(n.replyDraft);
                                  setReplyDraftMeta(null);
                                } else {
                                  void handleGenerateNoticeReply(n);
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded bg-emerald-600 hover:bg-emerald-700 px-2 py-0.5 text-[10px] font-semibold text-white whitespace-nowrap"
                            >
                              <Sparkles className="h-2.5 w-2.5" /> {n.replyDraft ? "View ML Reply" : "ML Reply Draft"}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setD3Cause("SCN");
                                setD3NoticeRef(n.refNo);
                                setD3Igst(String(n.taxDemand || ""));
                                setD3Cgst("");
                                setD3Sgst("");
                                setD3Int(String(n.interestDemand || ""));
                                setD3Pen(String(n.penaltyDemand || ""));
                                setD3Remarks(`Against ${n.formType} ${n.refNo} — verify IGST/CGST/SGST split before filing`);
                                setHubTab("challans");
                              }}
                              className="rounded bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-[#4c3cce] hover:bg-indigo-100 whitespace-nowrap"
                            >
                              Pay DRC-03
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete notice ${n.refNo}`}
                              onClick={() => {
                                if (!window.confirm(`Delete GST notice ${n.refNo}?`)) return;
                                void mutateHub({ action: "delete_notice", id: n.id }, "Notice deleted");
                              }}
                              className="text-rose-500 hover:text-rose-700 p-0.5"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== TAB 3: CHALLANS (PMT-06 | PMT-09 | DRC-03) ==================== */}
      {hubTab === "challans" && (
        <div className="space-y-4">
          {/* PMT-06 Challan */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-bold text-slate-900">PMT-06 Payment Challan Builder (Major × Minor Head)</h4>
              <div className="flex flex-wrap gap-2">
                <select value={chReason} onChange={(e) => setChReason(e.target.value as GstChallanRecord["reason"])} className="rounded-lg border border-slate-300 px-2 py-1 bg-white font-semibold">
                  <option value="ANY_OTHER">Any Other Payment</option>
                  <option value="QRMP_MONTHLY">Monthly Payment (QRMP)</option>
                  <option value="DEMAND">Demand / Order</option>
                  <option value="DRC_03">DRC-03 Payment</option>
                </select>
                <select value={chMode} onChange={(e) => setChMode(e.target.value as GstChallanRecord["paymentMode"])} className="rounded-lg border border-slate-300 px-2 py-1 bg-white font-semibold">
                  <option value="EPAYMENT">E-Payment (NetBanking)</option>
                  <option value="NEFT_RTGS">NEFT / RTGS</option>
                  <option value="OTC">Over the Counter (≤₹10k)</option>
                </select>
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead className="bg-slate-50 text-slate-600">
                  <tr>
                    <th className="py-1.5 px-2 text-left">Major Head</th>
                    <th className="py-1.5 px-2 text-right">Tax (₹)</th>
                    <th className="py-1.5 px-2 text-right">Interest (₹)</th>
                    <th className="py-1.5 px-2 text-right">Penalty (₹)</th>
                    <th className="py-1.5 px-2 text-right">Fee (₹)</th>
                    <th className="py-1.5 px-2 text-right">Other (₹)</th>
                    <th className="py-1.5 px-2 text-right">Total</th>
                  </tr>
                </thead>
                <tbody>
                  {renderMinorInputs("IGST", chIgst, setChIgst)}
                  {renderMinorInputs("CGST", chCgst, setChCgst)}
                  {renderMinorInputs("SGST", chSgst, setChSgst)}
                  {renderMinorInputs("CESS", chCess, setChCess)}
                </tbody>
              </table>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <div className="font-mono font-extrabold text-sm text-slate-900">Grand Total Challan: ₹{fmt(challanTotal)}</div>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy || challanTotal <= 0} onClick={() => void handleSaveChallan()} className="rounded-lg bg-[#4c3cce] px-3.5 py-1.5 font-semibold text-white disabled:opacity-50">
                  Save PMT-06 Draft
                </button>
                <button
                  type="button"
                  disabled={busy || challanTotal <= 0}
                  onClick={() =>
                    void runGspProbe("gst_challan_create", "Generate PMT-06 Challan (GSP)", {
                      payload: { reason: chReason, mode: chMode, igst: chIgst, cgst: chCgst, sgst: chSgst, cess: chCess, total: challanTotal },
                    })
                  }
                  className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce] disabled:opacity-50"
                >
                  Push via GSP API
                </button>
                <input value={cpinLookup} onChange={(e) => setCpinLookup(e.target.value)} placeholder="14-digit CPIN" className="w-32 rounded-lg border border-slate-300 px-2 py-1 font-mono" />
                <button
                  type="button"
                  disabled={busy || !cpinLookup.trim()}
                  onClick={() => void runGspProbe("gst_challan_status", "Challan CPIN/CIN Status", { cpin: cpinLookup.trim() })}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 disabled:opacity-50"
                >
                  Check CPIN
                </button>
              </div>
            </div>
            {store.challans.length > 0 && (
              <div className="pt-2 border-t border-slate-100 space-y-1">
                {store.challans.slice(0, 6).map((c) => (
                  <div key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-slate-50 px-3 py-1.5 font-mono text-[11px]">
                    <span><strong>{c.reason}</strong> • {c.paymentMode} • ₹{fmt(c.totalAmount)} ({c.status})</span>
                    <button type="button" onClick={() => downloadJson(`PMT06_${c.id}.json`, buildPmt06ChallanJson(gstin, c))} className="text-[#4c3cce] font-sans font-semibold hover:underline">
                      Download JSON
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* PMT-09 */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
              <h4 className="font-bold text-slate-900 flex items-center gap-1.5"><ArrowLeftRight className="h-3.5 w-3.5 text-[#4c3cce]" /> PMT-09 Cash Ledger Head Transfer</h4>
              <div className="grid grid-cols-2 gap-2">
                <select value={p9FromMaj} onChange={(e) => setP9FromMaj(e.target.value as typeof p9FromMaj)} className="rounded-lg border border-slate-300 px-2 py-1.5 bg-white">
                  {["IGST", "CGST", "SGST", "CESS"].map((h) => <option key={h} value={h}>From: {h}</option>)}
                </select>
                <select value={p9FromMin} onChange={(e) => setP9FromMin(e.target.value as typeof p9FromMin)} className="rounded-lg border border-slate-300 px-2 py-1.5 bg-white">
                  {["tax", "interest", "penalty", "fee", "other"].map((h) => <option key={h} value={h}>From Minor: {h}</option>)}
                </select>
                <select value={p9ToMaj} onChange={(e) => setP9ToMaj(e.target.value as typeof p9ToMaj)} className="rounded-lg border border-slate-300 px-2 py-1.5 bg-white">
                  {["IGST", "CGST", "SGST", "CESS"].map((h) => <option key={h} value={h}>To: {h}</option>)}
                </select>
                <select value={p9ToMin} onChange={(e) => setP9ToMin(e.target.value as typeof p9ToMin)} className="rounded-lg border border-slate-300 px-2 py-1.5 bg-white">
                  {["tax", "interest", "penalty", "fee", "other"].map((h) => <option key={h} value={h}>To Minor: {h}</option>)}
                </select>
                <input type="number" min={0} value={p9Amt} onChange={(e) => setP9Amt(e.target.value)} placeholder="Transfer Amount ₹" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
                <input value={p9Reason} onChange={(e) => setP9Reason(e.target.value)} placeholder="Reason / Note" className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy || !(Number(p9Amt) > 0) || (p9FromMaj === p9ToMaj && p9FromMin === p9ToMin)}
                  onClick={() =>
                    void mutateHub(
                      { action: "save_pmt09", transfer: { fromMajor: p9FromMaj, fromMinor: p9FromMin, toMajor: p9ToMaj, toMinor: p9ToMin, amount: Number(p9Amt || 0), reason: p9Reason } },
                      "PMT-09 Transfer draft saved ✓"
                    ).then((ok) => { if (ok) { setP9Amt(""); setP9Reason(""); } })
                  }
                  className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white disabled:opacity-50"
                >
                  Save PMT-09 Draft
                </button>
                <button
                  type="button"
                  disabled={busy || !(Number(p9Amt) > 0) || (p9FromMaj === p9ToMaj && p9FromMin === p9ToMin)}
                  onClick={() =>
                    void runGspProbe("gst_pmt09_transfer", "Submit PMT-09 Transfer (GSP)", {
                      payload: { fromMajor: p9FromMaj, fromMinor: p9FromMin, toMajor: p9ToMaj, toMinor: p9ToMin, amount: Number(p9Amt || 0) },
                    })
                  }
                  className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce] disabled:opacity-50"
                >
                  Push GSP API
                </button>
              </div>
              {store.pmt09Transfers.slice(0, 3).map((t) => (
                <div key={t.id} className="flex items-center justify-between text-[10px] font-mono bg-slate-50 rounded px-2 py-1">
                  <span>{t.fromMajor}/{t.fromMinor} → {t.toMajor}/{t.toMinor}: ₹{fmt(t.amount)}</span>
                  <button type="button" onClick={() => downloadJson(`PMT09_${t.id}.json`, buildPmt09TransferJson(gstin, t))} className="text-[#4c3cce] font-sans font-semibold hover:underline">JSON</button>
                </div>
              ))}
            </div>

            {/* DRC-03 */}
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
              <h4 className="font-bold text-slate-900 flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5 text-amber-600" /> DRC-03 Voluntary / Notice Payment</h4>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                <select value={d3Cause} onChange={(e) => setD3Cause(e.target.value as GstDrc03Record["cause"])} className="rounded-lg border border-slate-300 px-2 py-1.5 bg-white">
                  {["VOLUNTARY", "SCN", "AUDIT", "INVESTIGATION", "SEC_73", "SEC_74", "SEC_74A", "ANNUAL_RETURN", "DRC_01B", "DRC_01C"].map((c) => <option key={c} value={c}>{c}</option>)}
                </select>
                <input value={d3NoticeRef} onChange={(e) => setD3NoticeRef(e.target.value)} placeholder="Notice Ref (Opt)" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
                <select value={d3Mode} onChange={(e) => setD3Mode(e.target.value as GstDrc03Record["payMode"])} className="rounded-lg border border-slate-300 px-2 py-1.5 bg-white">
                  <option value="CASH_LEDGER">Cash Ledger</option>
                  <option value="CREDIT_LEDGER">Credit Ledger</option>
                  <option value="MIXED">Mixed</option>
                </select>
                <input type="number" min={0} value={d3Igst} onChange={(e) => setD3Igst(e.target.value)} placeholder="Tax IGST ₹" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
                <input type="number" min={0} value={d3Cgst} onChange={(e) => setD3Cgst(e.target.value)} placeholder="Tax CGST ₹" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
                <input type="number" min={0} value={d3Sgst} onChange={(e) => setD3Sgst(e.target.value)} placeholder="Tax SGST ₹" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
                <input type="number" min={0} value={d3Int} onChange={(e) => setD3Int(e.target.value)} placeholder="Interest ₹ (IGST head)" title="Booked under IGST head; split CGST/SGST on GST portal before filing if intra-state" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
                <input type="number" min={0} value={d3Pen} onChange={(e) => setD3Pen(e.target.value)} placeholder="Penalty ₹ (IGST head)" title="Booked under IGST head; split CGST/SGST on GST portal before filing if intra-state" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
                <input value={d3Remarks} onChange={(e) => setD3Remarks(e.target.value)} placeholder="Remarks" className="rounded-lg border border-slate-300 px-2 py-1.5" />
              </div>
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy || (Math.max(0, Number(d3Igst || 0)) + Math.max(0, Number(d3Cgst || 0)) + Math.max(0, Number(d3Sgst || 0)) + Math.max(0, Number(d3Int || 0)) + Math.max(0, Number(d3Pen || 0)) <= 0)}
                  onClick={() =>
                    void mutateHub(
                      {
                        action: "save_drc03",
                        drc03: {
                          cause: d3Cause,
                          linkedNoticeRef: d3NoticeRef,
                          payMode: d3Mode,
                          taxAmount: { igst: Math.max(0, Number(d3Igst || 0)), cgst: Math.max(0, Number(d3Cgst || 0)), sgst: Math.max(0, Number(d3Sgst || 0)), cess: 0 },
                          interestAmount: { igst: Math.max(0, Number(d3Int || 0)), cgst: 0, sgst: 0, cess: 0 },
                          penaltyAmount: { igst: Math.max(0, Number(d3Pen || 0)), cgst: 0, sgst: 0, cess: 0 },
                          remarks: d3Remarks,
                        },
                      },
                      "DRC-03 Payment draft saved ✓"
                    )
                  }
                  className="rounded-lg bg-amber-600 hover:bg-amber-700 px-3 py-1.5 font-semibold text-white disabled:opacity-50"
                >
                  Save DRC-03 Draft
                </button>
                <button
                  type="button"
                  disabled={busy || (Math.max(0, Number(d3Igst || 0)) + Math.max(0, Number(d3Cgst || 0)) + Math.max(0, Number(d3Sgst || 0)) + Math.max(0, Number(d3Int || 0)) + Math.max(0, Number(d3Pen || 0)) <= 0)}
                  onClick={() =>
                    void runGspProbe("gst_drc03_submit", "Submit DRC-03 (GSP)", {
                      payload: {
                        cause: d3Cause,
                        linkedNoticeRef: d3NoticeRef,
                        payMode: d3Mode,
                        taxAmount: { igst: Math.max(0, Number(d3Igst || 0)), cgst: Math.max(0, Number(d3Cgst || 0)), sgst: Math.max(0, Number(d3Sgst || 0)), cess: 0 },
                        interestAmount: { igst: Math.max(0, Number(d3Int || 0)), cgst: 0, sgst: 0, cess: 0 },
                        penaltyAmount: { igst: Math.max(0, Number(d3Pen || 0)), cgst: 0, sgst: 0, cess: 0 },
                        remarks: d3Remarks,
                      },
                    })
                  }
                  className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 font-semibold text-amber-900 disabled:opacity-50"
                >
                  Push GSP API
                </button>
              </div>
              {store.drc03Payments.slice(0, 3).map((d) => (
                <div key={d.id} className="flex items-center justify-between text-[10px] font-mono bg-amber-50/70 rounded px-2 py-1">
                  <span>{d.cause} {d.linkedNoticeRef ? `(${d.linkedNoticeRef})` : ""} • ₹{fmt(d.totalAmount)}</span>
                  <button type="button" onClick={() => downloadJson(`DRC03_${d.id}.json`, buildDrc03PayloadJson(gstin, d))} className="text-amber-900 font-sans font-semibold hover:underline">JSON</button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 4: REFUNDS (RFD-01 APPLY + ARN TRACKER) ==================== */}
      {hubTab === "refunds" && (
        <div className="space-y-4">
          {/* Rule 89(4) / 89(5) Calculator */}
          <div className="bg-white border border-indigo-200 rounded-xl p-4 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="font-bold text-slate-900">Refund Eligibility Calculator — Rule 89(4) EXPWOP &amp; Rule 89(5) Inverted Duty (Notif. 14/2022-CT)</h4>
              <span className="font-mono font-extrabold text-sm text-[#4c3cce]">Indicative Max: ₹{fmt(refundEligibility.totalIndicativeMax)}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <label className="space-y-1">
                <span className="text-[10px] font-semibold text-slate-600">Export Zero-Rated Turnover (₹)</span>
                <input type="number" min={0} placeholder="Auto from export sales" value={calcExpT} onChange={(e) => setCalcExpT(e.target.value)} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] font-semibold text-slate-600">Inverted-Rated Turnover (₹)</span>
                <input type="number" min={0} placeholder="e.g. 500000" value={calcInvT} onChange={(e) => setCalcInvT(e.target.value)} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] font-semibold text-slate-600">Adjusted Total Turnover (₹)</span>
                <input type="number" min={0} placeholder="Auto from posted sales" value={calcAdjT} onChange={(e) => setCalcAdjT(e.target.value)} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] font-semibold text-slate-600">Output Tax on Inverted Supply (₹)</span>
                <input type="number" min={0} placeholder="Tax on IDS sales" value={calcOutInv} onChange={(e) => setCalcOutInv(e.target.value)} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] font-semibold text-slate-600">Net ITC — Inputs Goods (₹)</span>
                <input type="number" min={0} placeholder="Auto from PMT-02 credit" value={calcItcGoods} onChange={(e) => setCalcItcGoods(e.target.value)} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              </label>
              <label className="space-y-1">
                <span className="text-[10px] font-semibold text-slate-600">Net ITC — Input Services (₹)</span>
                <input type="number" min={0} placeholder="For Rule 89(5) ratio" value={calcItcSvc} onChange={(e) => setCalcItcSvc(e.target.value)} className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono text-[11px]">
              <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2">Rule 89(4) EXPWOP (LUT): <strong>₹{fmt(refundEligibility.rule89_4ExpWopRefund)}</strong></div>
              <div className="rounded-lg bg-indigo-50 border border-indigo-200 px-3 py-2">Rule 89(5) Inverted Duty: <strong>₹{fmt(refundEligibility.rule89_5InvertedRefund)}</strong> <span className="text-[10px] text-slate-500">({refundEligibility.goodsShareRatioPct}% goods ratio)</span></div>
              <button
                type="button"
                onClick={() => {
                  const val = Math.max(refundEligibility.rule89_4ExpWopRefund, refundEligibility.rule89_5InvertedRefund);
                  setRfIgst(String(val));
                  setRfCat(refundEligibility.rule89_5InvertedRefund > refundEligibility.rule89_4ExpWopRefund ? "IDS" : "EXPWOP");
                }}
                className="rounded-lg bg-[#4c3cce] text-white font-sans font-semibold px-3 py-2 hover:bg-[#3f31b8]"
              >
                Use Computed Amount in RFD-01 ↓
              </button>
            </div>
          </div>

          {/* Apply RFD-01 */}
          <form onSubmit={handleSaveRefund} className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
            <h4 className="font-bold text-slate-900">Apply / Draft Refund Application (GST RFD-01)</h4>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
              <select value={rfCat} onChange={(e) => setRfCat(e.target.value as GstRefundCategory)} className="rounded-lg border border-slate-300 px-2 py-1.5 bg-white font-semibold">
                <option value="EXPWOP">Export w/o Payment (LUT)</option>
                <option value="EXPWP">Export w/ Payment (IGST)</option>
                <option value="IDS">Inverted Duty Structure</option>
                <option value="EXCESS_CASH">Excess Cash Ledger Balance</option>
                <option value="SEZ_WOP">SEZ w/o Payment</option>
                <option value="SEZ_WP">SEZ w/ Payment</option>
                <option value="DEEMED_EXPORT">Deemed Export</option>
                <option value="ASSESSMENT_ORDER">Assessment / Order</option>
                <option value="OTHER">Other Refund</option>
              </select>
              <input type="date" value={rfFrom} onChange={(e) => setRfFrom(e.target.value)} aria-label="Refund Period From" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
              <input type="date" value={rfTo} onChange={(e) => setRfTo(e.target.value)} aria-label="Refund Period To" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
              <input value={rfBank} onChange={(e) => setRfBank(e.target.value)} placeholder="Bank Account No" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
              <input value={rfIfsc} onChange={(e) => setRfIfsc(e.target.value.toUpperCase())} placeholder="IFSC Code" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono uppercase" />
              <input type="number" min={0} value={rfIgst} onChange={(e) => setRfIgst(e.target.value)} placeholder="IGST Claim ₹" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
              <input type="number" min={0} value={rfCgst} onChange={(e) => setRfCgst(e.target.value)} placeholder="CGST Claim ₹" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
              <input type="number" min={0} value={rfSgst} onChange={(e) => setRfSgst(e.target.value)} placeholder="SGST Claim ₹" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
              <input type="number" min={0} value={rfCess} onChange={(e) => setRfCess(e.target.value)} placeholder="CESS Claim ₹" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
            </div>
            <label className="inline-flex items-center gap-2 text-[11px] font-semibold text-slate-700 cursor-pointer">
              <input type="checkbox" checked={rfUndertaking} onChange={(e) => setRfUndertaking(e.target.checked)} className="accent-[#4c3cce]" />
              I declare that incidence of tax has not been passed on (Unjust Enrichment undertaking u/s 54(4) / Rule 89).
            </label>
            <div className="flex flex-wrap gap-2 items-center">
              <button type="submit" disabled={busy} className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white disabled:opacity-50">
                Save RFD-01 Claim Draft
              </button>
              <button
                type="button"
                disabled={
                  busy ||
                  !rfUndertaking ||
                  Math.max(0, Number(rfIgst || 0)) + Math.max(0, Number(rfCgst || 0)) + Math.max(0, Number(rfSgst || 0)) + Math.max(0, Number(rfCess || 0)) <= 0
                }
                onClick={() =>
                  void runGspProbe("gst_refund_apply", "Submit RFD-01 Refund Application (GSP)", {
                    payload: {
                      category: rfCat,
                      periodFrom: rfFrom,
                      periodTo: rfTo,
                      igst: Math.max(0, Number(rfIgst || 0)),
                      cgst: Math.max(0, Number(rfCgst || 0)),
                      sgst: Math.max(0, Number(rfSgst || 0)),
                      cess: Math.max(0, Number(rfCess || 0)),
                      bankAccountNo: rfBank,
                      bankIfsc: rfIfsc,
                      undertakingAccepted: rfUndertaking,
                    },
                  })
                }
                className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce] disabled:opacity-50"
              >
                Submit via GSP API
              </button>
              <div className="sm:ml-auto flex flex-wrap items-center gap-1.5">
                <input value={arnLookup} onChange={(e) => setArnLookup(e.target.value.toUpperCase())} placeholder="15-char ARN to track" aria-label="15-char Refund ARN" className="w-52 rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono uppercase" />
                <button
                  type="button"
                  disabled={busy || !arnLookup.trim()}
                  onClick={() => void runGspProbe("gst_refund_status", `Track Refund ARN ${arnLookup.trim()}`, { arn: arnLookup.trim() })}
                  className="rounded-lg bg-emerald-700 hover:bg-emerald-800 px-3 py-1.5 font-semibold text-white disabled:opacity-50"
                >
                  Track ARN Status (API)
                </button>
              </div>
            </div>
          </form>

          {/* Refund Claims Table */}
          <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="py-2 px-3 text-left">Category / Period</th>
                  <th className="py-2 px-2 text-left">ARN</th>
                  <th className="py-2 px-2 text-right">Claimed Total</th>
                  <th className="py-2 px-2 text-center">Status Stage</th>
                  <th className="py-2 px-2 text-center">Actions</th>
                </tr>
              </thead>
              <tbody>
                {store.refunds.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-400">
                      No refund claims saved yet. Use the calculator &amp; RFD-01 form above.
                    </td>
                  </tr>
                ) : (
                  store.refunds.map((r) => (
                    <tr key={r.id} className="border-t border-slate-100">
                      <td className="py-2 px-3">
                        <strong className="text-slate-900">{r.category}</strong>
                        <div className="text-[10px] font-mono text-slate-500">{formatDateDdMmYy(r.periodFrom)} → {formatDateDdMmYy(r.periodTo)}</div>
                      </td>
                      <td className="py-2 px-2 font-mono">{r.arn || "Pending ARN"}</td>
                      <td className="py-2 px-2 text-right font-mono font-bold">₹{fmt(r.totalClaimed)}</td>
                      <td className="py-2 px-2 text-center">
                        <select
                          aria-label={`Refund status for ${r.category}`}
                          value={r.status}
                          onChange={(e) =>
                            void mutateHub({ action: "update_refund_status", id: r.id, status: e.target.value as GstRefundStatus }, "Refund status updated ✓")
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold"
                        >
                          {["DRAFT", "ARN_GENERATED", "RFD-02_ACK", "RFD-03_DEFICIENCY", "RFD-04_PROVISIONAL", "RFD-06_SANCTIONED", "RFD-05_CREDITED", "REJECTED"].map((st) => (
                            <option key={st} value={st}>{st}</option>
                          ))}
                        </select>
                      </td>
                      <td className="py-2 px-2 text-center">
                        <div className="inline-flex items-center gap-1.5">
                          <button type="button" onClick={() => downloadJson(`RFD01_${r.id}.json`, buildRfd01RefundJson(gstin, r))} className="text-[#4c3cce] font-semibold hover:underline">
                            RFD-01 JSON
                          </button>
                          {r.arn && (
                            <button type="button" onClick={() => void runGspProbe("gst_refund_status", `Track ${r.arn}`, { arn: r.arn })} className="text-emerald-700 font-semibold hover:underline">
                              Check API
                            </button>
                          )}
                          <button type="button" aria-label={`Delete refund ${r.id}`} onClick={() => { if (!window.confirm(`Delete refund claim ${r.category} (${r.periodFrom} → ${r.periodTo})?`)) return; void mutateHub({ action: "delete_refund", id: r.id }, "Refund claim removed"); }} className="text-rose-500 p-0.5">
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== TAB 5: ALL GSP APIs CONSOLE ==================== */}
      {hubTab === "apis" && (
        <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-x-auto">
          <div className="p-4 border-b border-slate-100">
            <h4 className="font-bold text-slate-900">Complete GST API Capability Matrix (Honest Provider Coverage)</h4>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Every live <code className="font-mono">gstinapi.in v1.2.0</code> endpoint fires immediately; endpoints requiring a direct GSTN GSP (Notices, Liability/Reversal/RCM details, Challans, Refunds) report honestly without fake data and provide ready official JSON drafts.
            </p>
          </div>
          <table className="w-full text-[11px]">
            <thead className="bg-slate-50 text-slate-600">
              <tr>
                <th className="py-2 px-3 text-left">Module</th>
                <th className="py-2 px-2 text-left">Capability</th>
                <th className="py-2 px-2 text-center">API Coverage</th>
                <th className="py-2 px-2 text-left">Endpoint / Note</th>
                <th className="py-2 px-3 text-center">Run</th>
              </tr>
            </thead>
            <tbody>
              {GST_API_CAPABILITY_MATRIX.map((row) => (
                <tr key={row.gspAction + row.operation} className="border-t border-slate-100 hover:bg-slate-50">
                  <td className="py-2 px-3 font-bold text-slate-800">{row.module}</td>
                  <td className="py-2 px-2 text-slate-700">{row.operation}</td>
                  <td className="py-2 px-2 text-center">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[9px] font-bold ${
                        row.providerStatus === "LIVE_GSTINAPI"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-amber-100 text-amber-800"
                      }`}
                    >
                      {row.providerStatus === "LIVE_GSTINAPI" ? "LIVE GSP ✓" : "DIRECT GSP / JSON"}
                    </span>
                  </td>
                  <td className="py-2 px-2 font-mono text-[10px] text-slate-500">{row.endpointNote}</td>
                  <td className="py-2 px-3 text-center">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void runGspProbe(row.gspAction, row.operation)}
                      className="rounded border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-100 disabled:opacity-50"
                    >
                      Run
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ML Notice Reply Studio Modal */}
      {replyTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="ML GST Notice Reply Draft Studio"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 sm:p-6"
          onClick={(e) => {
            if (e.target === e.currentTarget) setReplyTarget(null);
          }}
        >
          <div className="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-indigo-50/90 px-4 py-3 backdrop-blur">
              <div>
                <h4 className="flex items-center gap-1.5 text-sm font-bold text-slate-900">
                  <Sparkles className="h-4 w-4 text-[#4c3cce]" />
                  ML GST Notice Reply Draft Studio — {replyTarget.formType} ({replyTarget.refNo})
                </h4>
                <p className="text-[11px] text-slate-600">
                  Reply Form: <strong>{replyDraftMeta?.replyForm || replyTarget.replyForm || "Auto"}</strong>
                  {replyDraftMeta ? ` • Confidence ${replyDraftMeta.confidencePct}% • ${replyDraftMeta.precedentsMatched} Precedent(s) • ${replyDraftMeta.engineUsed}` : ""}
                  {mlReplySamples > 0 ? ` • ML Samples: ${mlReplySamples}` : ""}
                </p>
              </div>
              <button
                type="button"
                aria-label="Close ML Notice Reply Studio"
                onClick={() => setReplyTarget(null)}
                className="rounded-lg border border-slate-300 bg-white p-1.5 text-slate-600 hover:bg-slate-100"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-3 p-4">
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                  Tone:
                  <select
                    value={replyTone}
                    onChange={(e) => {
                      const nextTone = e.target.value as NoticeReplyTone;
                      setReplyTone(nextTone);
                      void handleGenerateNoticeReply(replyTarget, nextTone, replyUseLlm);
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-2 py-1 font-semibold"
                  >
                    <option value="LEGAL_DETAILED">Detailed Legal Defense</option>
                    <option value="CONCISE">Concise Portal Reply</option>
                    <option value="WITHOUT_PREJUDICE_DRC03">Without Prejudice + DRC-03</option>
                  </select>
                </label>
                <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 font-semibold text-slate-700">
                  <input
                    type="checkbox"
                    checked={replyUseLlm}
                    onChange={(e) => setReplyUseLlm(e.target.checked)}
                    className="accent-[#4c3cce]"
                  />
                  Polish via Local Ollama CA AI
                </label>
                <button
                  type="button"
                  disabled={replyLoading}
                  onClick={() => void handleGenerateNoticeReply(replyTarget, replyTone, replyUseLlm)}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
                >
                  <RefreshCw className={`h-3 w-3 ${replyLoading ? "animate-spin" : ""}`} />
                  {replyLoading ? "Drafting..." : "Regenerate Draft"}
                </button>
              </div>

              {replyDraftMeta && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-[11px]">
                  <div className="rounded-lg border border-indigo-200 bg-indigo-50/50 p-2.5">
                    <div className="font-bold text-[#4c3cce] mb-1">Statutory Provisions Cited</div>
                    <ul className="list-disc pl-4 space-y-0.5 text-slate-700">
                      {replyDraftMeta.legalSectionsCited.map((s) => <li key={s}>{s}</li>)}
                    </ul>
                  </div>
                  <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-2.5">
                    <div className="font-bold text-amber-900 mb-1">Required Annexures Checklist</div>
                    <ul className="list-disc pl-4 space-y-0.5 text-slate-700">
                      {replyDraftMeta.annexureChecklist.map((a) => <li key={a}>{a}</li>)}
                    </ul>
                  </div>
                </div>
              )}

              <label className="block space-y-1">
                <span className="text-[11px] font-bold text-slate-700">Editable Reply Letter (edit before saving to train ML on your preferred wording)</span>
                <textarea
                  rows={14}
                  value={replyText}
                  onChange={(e) => setReplyText(e.target.value)}
                  className="w-full rounded-xl border border-slate-300 bg-slate-50/40 p-3 font-mono text-[11px] leading-relaxed text-slate-900 focus:border-[#4c3cce] focus:bg-white focus:outline-none"
                />
              </label>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 pt-3">
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const clip = navigator.clipboard?.writeText(replyText);
                      if (clip) {
                        clip.then(
                          () => onStatus("Notice reply copied to clipboard ✓"),
                          () => onError("Clipboard permission denied — copy text manually.")
                        );
                      } else {
                        onError("Clipboard API unavailable — copy text manually.");
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Copy className="h-3.5 w-3.5" /> Copy Text
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const blob = new Blob([replyText], { type: "text/plain;charset=utf-8" });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = `GST_REPLY_${replyTarget.formType}_${replyTarget.refNo.replace(/[^A-Za-z0-9_-]/g, "_")}.txt`;
                      document.body.appendChild(a);
                      a.click();
                      a.remove();
                      setTimeout(() => URL.revokeObjectURL(url), 1000);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    <Download className="h-3.5 w-3.5" /> Download .txt
                  </button>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy || replyText.trim().length < 20}
                    onClick={() => void handleSaveReplyFeedback("DRAFT_SAVED")}
                    className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce] hover:bg-indigo-100 disabled:opacity-50"
                  >
                    Save Draft &amp; Train ML
                  </button>
                  <button
                    type="button"
                    disabled={busy || replyText.trim().length < 20}
                    onClick={() => void handleSaveReplyFeedback("REPLIED")}
                    className="rounded-lg bg-emerald-600 px-3.5 py-1.5 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                  >
                    Mark REPLIED &amp; Train ML ✓
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB: VERSIONED GST PORTAL SCHEMAS (JSONB — OLD + NEW) ==================== */}
      {hubTab === "schemas" && (() => {
        const filtered = schemasList.filter((s) => {
          if (schemaStatusFilter !== "ALL" && s.status !== schemaStatusFilter) return false;
          if (schemaCategoryFilter !== "ALL" && s.category !== schemaCategoryFilter) return false;
          return true;
        });
        return (
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="font-bold text-slate-900 text-sm">
                  Versioned GST Portal Return &amp; Ledger Schemas (PostgreSQL JSONB — Old + New Retained)
                </h4>
                <p className="text-[11px] text-slate-500">
                  All 24 offline utility tools &amp; 6 electronic ledgers stored with legacy (2017–2021) + active (2022–2026) versions side-by-side. Tagged <strong>PORTAL_BLUEPRINT</strong>; Master Admin can upload official GSTN JSON specs via POST /api/gst/schemas without overwriting past versions.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadSchemas()}
                disabled={schemasLoading}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw className={`h-3 w-3 ${schemasLoading ? "animate-spin" : ""}`} /> Refresh
              </button>
            </div>
            <div className="flex flex-wrap gap-2 items-center">
              {(["ALL", "ACTIVE", "LEGACY"] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setSchemaStatusFilter(st)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-bold border ${
                    schemaStatusFilter === st
                      ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                      : "bg-slate-50 text-slate-700 border-slate-200"
                  }`}
                >
                  {st}
                </button>
              ))}
              <select
                value={schemaCategoryFilter}
                onChange={(e) => setSchemaCategoryFilter(e.target.value)}
                aria-label="Filter GST schema category"
                className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold"
              >
                <option value="ALL">All Categories</option>
                <option value="OFFLINE_TOOL">Offline Utilities</option>
                <option value="RETURN">GST Returns</option>
                <option value="ELECTRONIC_LEDGER">Electronic Ledgers</option>
                <option value="TRANSITION">TRAN-1 / TRAN-2</option>
                <option value="LITIGATION">ARA-01 / DRC-22A</option>
              </select>
              <span className="ml-auto font-mono text-[11px] text-slate-500">
                Showing {filtered.length} of {schemasList.length} versioned schemas
              </span>
            </div>
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-[11px]">
                <thead className="bg-slate-100 border-b text-slate-700 text-left">
                  <tr>
                    <th className="py-2 px-2.5">Form / Tool</th>
                    <th className="py-2 px-2.5">Ver.</th>
                    <th className="py-2 px-2.5">Period</th>
                    <th className="py-2 px-2.5">Status</th>
                    <th className="py-2 px-2.5">Title &amp; Sections</th>
                    <th className="py-2 px-2.5">Source</th>
                    <th className="py-2 px-2.5 text-right">JSON</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filtered.map((s) => (
                    <tr key={s.schema_key} className="hover:bg-slate-50 align-top">
                      <td className="py-2 px-2.5 font-mono font-bold text-[#4c3cce] whitespace-nowrap">{s.form_code}</td>
                      <td className="py-2 px-2.5 font-mono font-semibold whitespace-nowrap">{s.version}</td>
                      <td className="py-2 px-2.5 font-mono text-[10px] text-slate-600 whitespace-nowrap">
                        {formatDateDdMmYy(s.effective_from)} → {s.effective_to ? formatDateDdMmYy(s.effective_to) : "Present"}
                      </td>
                      <td className="py-2 px-2.5 whitespace-nowrap">
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          s.status === "ACTIVE" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
                        }`}>
                          {s.status}
                        </span>
                      </td>
                      <td className="py-2 px-2.5">
                        <div className="font-semibold text-slate-900">{s.title}</div>
                        <div className="text-[10px] text-slate-500 mt-0.5">{s.schema_jsonb?.notes}</div>
                        {Array.isArray(s.schema_jsonb?.sections) && s.schema_jsonb.sections.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {s.schema_jsonb.sections.slice(0, 6).map((sec) => (
                              <span key={sec} className="rounded bg-slate-100 border border-slate-200 px-1 py-0.5 font-mono text-[9px] text-slate-700">
                                {sec}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-2.5 font-mono text-[10px] text-slate-500 whitespace-nowrap">{s.source}</td>
                      <td className="py-2 px-2.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => downloadJson(`${s.schema_key.replace(/[:\s]+/g, "_")}.json`, s)}
                          className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                        >
                          <Download className="h-3 w-3" /> JSON
                        </button>
                      </td>
                    </tr>
                  ))}
                  {filtered.length === 0 && (
                    <tr>
                      <td colSpan={7} className="py-6 text-center text-slate-400">
                        {schemasLoading ? "Loading versioned GST portal schemas from PostgreSQL JSONB..." : "No schemas match the selected filters."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

      {/* ==================== TAB: MAKER-CHECKER GST EXCEPTION REPORT ==================== */}
      {hubTab === "exceptions" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
                <AlertTriangle className="h-4 w-4 text-red-600" />
                GST Exception Report — Maker-Checker Audit (Remarks Required)
              </h4>
              <p className="text-[11px] text-slate-500">
                Scanned <strong>{exceptionsScanned}</strong> posted bill lines against date-effective HSN rates, conditional value-threshold/cess rules &amp; Item↔HSN match %. Confirming with remarks archives the row from Open Exceptions into the tamper-evident audit trail — editing the voucher later re-opens it automatically.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setExceptionSubView("OPEN")}
                className={`rounded-md px-3 py-1 text-[11px] font-bold border ${
                  exceptionSubView === "OPEN" ? "bg-red-600 text-white border-red-600" : "bg-white text-slate-700 border-slate-300"
                }`}
              >
                Open ({exceptionsOpen.length})
              </button>
              <button
                type="button"
                onClick={() => setExceptionSubView("CONFIRMED")}
                className={`rounded-md px-3 py-1 text-[11px] font-bold border ${
                  exceptionSubView === "CONFIRMED" ? "bg-emerald-600 text-white border-emerald-600" : "bg-white text-slate-700 border-slate-300"
                }`}
              >
                Verified &amp; Confirmed ({exceptionsConfirmed.length})
              </button>
              <button
                type="button"
                onClick={() => void loadExceptions()}
                disabled={exceptionsLoading}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700"
              >
                <RefreshCw className={`h-3 w-3 ${exceptionsLoading ? "animate-spin" : ""}`} /> Rescan
              </button>
            </div>
          </div>

          <div className="space-y-2">
            {(exceptionSubView === "OPEN" ? exceptionsOpen : exceptionsConfirmed).map((ex) => (
              <div
                key={ex.fingerprint}
                className={`rounded-xl border p-3 space-y-2 ${
                  exceptionSubView === "CONFIRMED"
                    ? "border-emerald-200 bg-emerald-50/40"
                    : ex.severity === "HIGH"
                      ? "border-red-300 bg-red-50/50"
                      : "border-amber-300 bg-amber-50/50"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className={`rounded px-1.5 py-0.5 text-[10px] font-extrabold ${
                      ex.severity === "HIGH" ? "bg-red-100 text-red-800" : "bg-amber-100 text-amber-900"
                    }`}>
                      {ex.issueType}
                    </span>
                    <span className="font-mono font-bold text-slate-900">{ex.voucherType} {ex.voucherNo}</span>
                    <span className="font-mono text-[10px] text-slate-600">({formatDateDdMmYy(ex.postingDate)})</span>
                    <span className="text-slate-700 font-medium">{ex.partyName}</span>
                  </div>
                  <div className="font-mono text-[11px] font-bold">
                    HSN {ex.hsnCode} • Billed <span className="text-red-700">{ex.billedGstRate}%</span> vs Govt <span className="text-emerald-800">{ex.expectedGstRate}%</span>
                    {Math.abs(ex.taxDiffInr) > 0 && (
                      <span className="ml-2 text-slate-800">Diff: ₹{fmt(ex.taxDiffInr)}</span>
                    )}
                  </div>
                </div>
                <div className="text-[11px] text-slate-800">
                  <strong>{ex.itemName}</strong> — {ex.reason}
                </div>
                <div className="text-[10px] text-slate-500">
                  {ex.notificationNo} • {ex.penaltyRiskNote}
                </div>
                {exceptionSubView === "OPEN" ? (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <input
                      value={exceptionRemarksByFp[ex.fingerprint] || ""}
                      onChange={(e) =>
                        setExceptionRemarksByFp((prev) => ({ ...prev, [ex.fingerprint]: e.target.value }))
                      }
                      placeholder="Mandatory CA / user remarks (e.g. Specific exemption notification no. verified)..."
                      className="flex-1 min-w-[240px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px]"
                    />
                    <button
                      type="button"
                      disabled={exceptionBusyFp === ex.fingerprint}
                      onClick={() => void handleConfirmException(ex)}
                      className="rounded-lg bg-emerald-600 px-3 py-1.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {exceptionBusyFp === ex.fingerprint ? "Saving..." : "Verify & Confirm"}
                    </button>
                  </div>
                ) : (
                  ex.confirmed && (
                    <div className="rounded-lg border border-emerald-300 bg-white px-2.5 py-1.5 text-[10px] text-emerald-900">
                      <strong>Confirmed Remarks:</strong> {ex.confirmed.remarks} • <span className="font-mono">{ex.confirmed.confirmedBy} @ {new Date(ex.confirmed.confirmedAt).toLocaleString("en-IN")}</span>
                    </div>
                  )
                )}
              </div>
            ))}
            {(exceptionSubView === "OPEN" ? exceptionsOpen : exceptionsConfirmed).length === 0 && (
              <div className="rounded-xl border border-dashed border-slate-300 py-8 text-center text-slate-500">
                {exceptionsLoading
                  ? "Scanning posted vouchers against official HSN master & conditional rules..."
                  : exceptionSubView === "OPEN"
                    ? "Zero open GST rate/cess exceptions found across scanned vouchers."
                    : "No manually confirmed exceptions recorded yet."}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Live Response Inspector */}
      {apiResult && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-bold text-slate-900 flex items-center gap-1.5">
              <CheckCircle2 className="h-4 w-4 text-[#4c3cce]" /> {apiResult.label}
            </span>
            <button type="button" aria-label="Close API response panel" onClick={() => setApiResult(null)} className="text-slate-400 hover:text-slate-700 font-bold text-xs">
              Close ✕
            </button>
          </div>
          {Boolean(apiResult.data.note) && (
            <div className={`rounded-lg px-3 py-2 text-[11px] font-medium ${apiResult.data.providerUnsupported ? "border border-amber-200 bg-amber-50 text-amber-900" : "border border-emerald-200 bg-emerald-50 text-emerald-900"}`}>
              {String(apiResult.data.note)}
            </div>
          )}
          <pre className="max-h-56 overflow-auto rounded-lg bg-slate-950 p-3 text-[10px] font-mono text-emerald-300">
            {JSON.stringify(apiResult.data, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}
