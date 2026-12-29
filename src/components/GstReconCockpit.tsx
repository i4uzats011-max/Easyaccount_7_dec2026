"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  CloudDownload,
  FileCheck2,
  Filter,
  HelpCircle,
  KeyRound,
  Layers,
  Loader2,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Square,
  Upload,
  Wrench,
} from "lucide-react";
import type {
  GstReconItemRow,
  GstReconSummaryReport,
  Gstr9And9cSummary,
  GstReturnKind,
  ReconBucket,
} from "@/lib/gst-recon";

interface GstReconCockpitProps {
  tenantId: string;
  entityId: string;
  entityName: string;
  gstin?: string | null;
  fromDate: string;
  toDate: string;
  retPeriod: string;
  onRefreshWorkspace: () => Promise<void>;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
  onCallGsp: (action: string, extra?: Record<string, unknown>) => Promise<Record<string, unknown> | null | void>;
  onOpenOtp?: () => void;
  onOpenApiSetup?: () => void;
  savedGstPortalUsername?: string;
  testMode?: boolean;
  initialReturnType?: GstReturnKind;
}

function expandMmYyyyRange(fromStr: string, toStr: string, maxMonths = 36): string[] {
  const parse = (s: string) => {
    const clean = (s || "").replace(/\D/g, "");
    if (clean.length !== 6) return null;
    const mm = Number(clean.slice(0, 2));
    const yy = Number(clean.slice(2, 6));
    if (mm < 1 || mm > 12 || yy < 2017 || yy > 2035) return null;
    return { mm, yy, idx: yy * 12 + (mm - 1) };
  };
  const a = parse(fromStr);
  const b = parse(toStr);
  if (!a || !b) return [];
  const start = Math.min(a.idx, b.idx);
  const end = Math.min(Math.max(a.idx, b.idx), start + maxMonths - 1);
  const out: string[] = [];
  for (let i = start; i <= end; i += 1) {
    const y = Math.floor(i / 12);
    const m = (i % 12) + 1;
    out.push(`${String(m).padStart(2, "0")}${y}`);
  }
  return out;
}

function fmtInr(n: number) {
  return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const BUCKET_META: Record<
  ReconBucket,
  { label: string; badgeClass: string }
> = {
  RECONCILED: {
    label: "Matched ✓",
    badgeClass: "bg-emerald-100 text-emerald-800 border-emerald-200",
  },
  MISMATCHED: {
    label: "Tax Diff",
    badgeClass: "bg-rose-100 text-rose-800 border-rose-200",
  },
  BOOKS_ONLY: {
    label: "Only in Books",
    badgeClass: "bg-amber-100 text-amber-800 border-amber-200",
  },
  PORTAL_ONLY: {
    label: "Only on Portal",
    badgeClass: "bg-sky-100 text-sky-800 border-sky-200",
  },
  PERIOD_MISMATCH: {
    label: "Month Diff",
    badgeClass: "bg-purple-100 text-purple-800 border-purple-200",
  },
  UNCERTAIN: {
    label: "Needs Info",
    badgeClass: "bg-orange-100 text-orange-800 border-orange-300",
  },
  MASTER_CONFLICT: {
    label: "Master Issue",
    badgeClass: "bg-fuchsia-100 text-fuchsia-800 border-fuchsia-200",
  },
  EXCLUDED: {
    label: "Excluded",
    badgeClass: "bg-slate-100 text-slate-600 border-slate-200",
  },
};

export function GstReconCockpit({
  tenantId,
  entityId,
  entityName,
  gstin,
  fromDate,
  toDate,
  retPeriod,
  onRefreshWorkspace,
  onStatus,
  onError,
  onCallGsp,
  onOpenOtp,
  onOpenApiSetup,
  savedGstPortalUsername = "",
  testMode = true,
  initialReturnType = "GSTR2B",
}: GstReconCockpitProps) {
  const [returnType, setReturnType] = useState<GstReturnKind | "GSTR9_9C">(initialReturnType);
  const [report, setReport] = useState<GstReconSummaryReport | null>(null);
  const [gstr9And9c, setGstr9And9c] = useState<Gstr9And9cSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [bucketFilter, setBucketFilter] = useState<ReconBucket | "ALL">("ALL");
  const [sectionFilter, setSectionFilter] = useState<string>("ALL");
  const [searchQuery, setSearchQuery] = useState("");
  const [showExchangeDrawer, setShowExchangeDrawer] = useState(false);
  const [exchangeCycle, setExchangeCycle] = useState<"ALL" | "ALL_PLUS_LEDGERS" | "GSTR1" | "GSTR2A" | "GSTR2B" | "GSTR3B">("GSTR2B");
  const [istPeriodDefaults] = useState(() => {
    const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
    const m = ist.getUTCMonth();
    const y = ist.getUTCFullYear();
    const fyStartY = m >= 3 ? y : y - 1;
    return {
      currentMmYyyy: `${String(m + 1).padStart(2, "0")}${y}`,
      currentFyStart: `04${fyStartY}`,
      currentFyEnd: `03${fyStartY + 1}`,
      prevFyStart: `04${fyStartY - 1}`,
      prevFyEnd: `03${fyStartY}`,
      fyStartY,
    };
  });
  const currentMmYyyy = istPeriodDefaults.currentMmYyyy;
  const currentFyStart = istPeriodDefaults.currentFyStart;
  const [exchangeFromPeriod, setExchangeFromPeriod] = useState(currentFyStart);
  const [exchangeToPeriod, setExchangeToPeriod] = useState(retPeriod || currentMmYyyy);
  const [showApiPathGuide, setShowApiPathGuide] = useState(false);
  const [bulkSyncing, setBulkSyncing] = useState(false);
  const [bulkProgressText, setBulkProgressText] = useState("");
  const [bulkResults, setBulkResults] = useState<Array<{ period: string; action: string; ok: boolean; note: string }>>([]);
  const stopSyncRef = useRef(false);

  const plannedPeriods = useMemo(
    () => expandMmYyyyRange(exchangeFromPeriod, exchangeToPeriod, 36),
    [exchangeFromPeriod, exchangeToPeriod]
  );

  async function runMultiPeriodApiImport() {
    if (bulkSyncing) return;
    if (plannedPeriods.length === 0) {
      onError("Enter valid From and To periods in MMYYYY format (e.g. 042026 to 032027).");
      return;
    }
    const actionList: Array<{ act: string; label: string; cacheType?: GstReturnKind; extra?: Record<string, unknown> }> =
      exchangeCycle === "ALL"
        ? [
            { act: "gstr1_fetch", label: "GSTR-1", cacheType: "GSTR1", extra: { table: "b2b" } },
            { act: "gstr2a_fetch_all", label: "GSTR-2A", cacheType: "GSTR2A" },
            { act: "gstr2b_fetch", label: "GSTR-2B", cacheType: "GSTR2B" },
            { act: "gstr3b_fetch", label: "GSTR-3B", cacheType: "GSTR3B" },
          ]
        : exchangeCycle === "ALL_PLUS_LEDGERS"
          ? [
              { act: "gstr1_fetch", label: "GSTR-1", cacheType: "GSTR1", extra: { table: "b2b" } },
              { act: "gstr2a_fetch_all", label: "GSTR-2A", cacheType: "GSTR2A" },
              { act: "gstr2b_fetch", label: "GSTR-2B", cacheType: "GSTR2B" },
              { act: "gstr3b_fetch", label: "GSTR-3B", cacheType: "GSTR3B" },
              { act: "gst_ledgers_fetch", label: "Ledgers" },
            ]
          : exchangeCycle === "GSTR2A"
            ? [{ act: "gstr2a_fetch_all", label: "GSTR-2A", cacheType: "GSTR2A" }]
            : exchangeCycle === "GSTR2B"
              ? [{ act: "gstr2b_fetch", label: "GSTR-2B", cacheType: "GSTR2B" }]
              : exchangeCycle === "GSTR3B"
                ? [{ act: "gstr3b_fetch", label: "GSTR-3B", cacheType: "GSTR3B" }]
                : [{ act: "gstr1_fetch", label: "GSTR-1", cacheType: "GSTR1", extra: { table: "b2b" } }];

    stopSyncRef.current = false;
    setBulkSyncing(true);
    setBulkResults([]);
    onError(null);
    let okCount = 0;
    let cachedCount = 0;
    const totalSteps = plannedPeriods.length * actionList.length;
    let step = 0;
    let haltedReason = "";

    try {
      for (const p of plannedPeriods) {
        if (stopSyncRef.current) {
          haltedReason = "Stopped by user.";
          break;
        }
        const mm = Number(p.slice(0, 2));
        const yy = Number(p.slice(2, 6));
        const fyStart = mm >= 4 ? yy : yy - 1;
        const fyStr = `${fyStart}-${String((fyStart + 1) % 100).padStart(2, "0")}`;
        for (const item of actionList) {
          if (stopSyncRef.current) {
            haltedReason = "Stopped by user.";
            break;
          }
          step += 1;
          setBulkProgressText(`Fetching ${step}/${totalSteps}: ${p} — ${item.label} (${testMode ? "Sandbox" : "Live GSP"})...`);
          const res = (await onCallGsp(item.act, { retPeriod: p, fy: fyStr, ...(item.extra || {}) })) as Record<string, unknown> | null | undefined;
          if (!res) {
            setBulkResults((prev) => [...prev, { period: p, action: item.label, ok: false, note: "Failed / OTP or API key needed" }]);
            haltedReason = `Stopped at ${p} (${item.label}) — connect GST OTP or verify API credentials first.`;
            break;
          }
          okCount += 1;
          let note = testMode ? "Sandbox OK" : "Fetched OK";
          const payload = res.gspResponse ?? res.results;
          if (item.cacheType && payload && typeof payload === "object") {
            const cacheRes = await fetch("/api/gst/reconciliation", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "import_portal_json",
                tenantId,
                entityId,
                returnType: item.cacheType,
                retPeriod: p,
                portalJson: JSON.stringify(payload),
              }),
            });
            const cj = await cacheRes.json().catch(() => ({}));
            if (cacheRes.ok) {
              const ins = Number(cj.insertedCount || 0);
              if (ins > 0) cachedCount += ins;
              note = ins > 0 ? `Cached ${ins} row(s)` : "Synced (0 invoice rows)";
            } else {
              note = `Fetched (cache skip: ${String(cj.error || cacheRes.status)})`;
            }
          }
          setBulkResults((prev) => [...prev, { period: p, action: item.label, ok: true, note }]);
        }
        if (haltedReason) break;
      }
      await fetchReport();
      await onRefreshWorkspace();
      if (haltedReason) {
        onStatus(`${haltedReason} Completed ${okCount}/${totalSteps} call(s), cached ${cachedCount} portal row(s).`);
      } else {
        onStatus(`Multi-period API sync done: ${okCount}/${totalSteps} call(s) across ${plannedPeriods.length} month(s), cached ${cachedCount} portal row(s) ✓`);
      }
    } finally {
      setBulkSyncing(false);
      setBulkProgressText("");
    }
  }
  const [editingUncertainRow, setEditingUncertainRow] = useState<GstReconItemRow | null>(null);
  const [fixGstin, setFixGstin] = useState("");
  const [fixPos, setFixPos] = useState("");
  const [fixBoeNo, setFixBoeNo] = useState("");
  const [fixPortCode, setFixPortCode] = useState("");

  const activeApiReturnType: GstReturnKind = returnType === "GSTR9_9C" ? "GSTR2B" : returnType;

  const fetchReport = useCallback(async () => {
    if (!tenantId || !entityId) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        tenantId,
        entityId,
        returnType: activeApiReturnType,
        from: fromDate,
        to: toDate,
      });
      const res = await fetch(`/api/gst/reconciliation?${qs.toString()}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to load GST reconciliation");
      setReport(json.report);
      setGstr9And9c(json.gstr9And9c ?? null);
    } catch (err) {
      onError(err instanceof Error ? err.message : "GST reconciliation load error");
    } finally {
      setLoading(false);
    }
  }, [tenantId, entityId, activeApiReturnType, fromDate, toDate, onError]);

  useEffect(() => {
    if (!tenantId || !entityId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        setReport(null);
        setGstr9And9c(null);
      }
    });
    const qs = new URLSearchParams({
      tenantId,
      entityId,
      returnType: activeApiReturnType,
      from: fromDate,
      to: toDate,
    });
    fetch(`/api/gst/reconciliation?${qs.toString()}`)
      .then((res) => res.json().catch(() => ({})).then((json) => ({ ok: res.ok, status: res.status, json })))
      .then(({ ok, status, json }) => {
        if (cancelled) return;
        if (ok) {
          setReport(json.report);
          setGstr9And9c(json.gstr9And9c ?? null);
        } else {
          onError(typeof json.error === "string" ? json.error : `GST reconciliation failed (HTTP ${status})`);
        }
      })
      .catch((err) => {
        if (!cancelled) onError(err instanceof Error ? err.message : "GST reconciliation load error");
      });
    return () => {
      cancelled = true;
    };
  }, [tenantId, entityId, activeApiReturnType, fromDate, toDate, onError]);

  const filteredRows = useMemo(() => {
    if (!report) return [];
    return report.rows.filter((r) => {
      if (bucketFilter !== "ALL" && r.bucket !== bucketFilter) return false;
      if (sectionFilter !== "ALL" && r.section !== sectionFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay = `${r.voucherNumber} ${r.invoiceNumber} ${r.partyName} ${r.partyGstin} ${r.boeNo}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [report, bucketFilter, sectionFilter, searchQuery]);

  async function handleUploadPortalJson(file: File) {
    setLoading(true);
    onError(null);
    try {
      const text = await file.text();
      const res = await fetch("/api/gst/reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "import_portal_json",
          tenantId,
          entityId,
          returnType: activeApiReturnType,
          retPeriod: exchangeToPeriod || retPeriod,
          portalJson: text,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Portal JSON import failed");
      onStatus(
        `Synced ${json.insertedCount} ${activeApiReturnType} portal rows (${json.matchedCount} matched, ${json.portalOnlyCount} portal-only) ✓`
      );
      await fetchReport();
      await onRefreshWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Upload error");
    } finally {
      setLoading(false);
    }
  }

  async function handleResolveUncertain(markExcluded = false) {
    if (!editingUncertainRow?.voucherId) return;
    setLoading(true);
    onError(null);
    try {
      const res = await fetch("/api/gst/reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "resolve_uncertain",
          tenantId,
          entityId,
          voucherId: editingUncertainRow.voucherId,
          partyGstin: fixGstin,
          placeOfSupply: fixPos,
          billOfEntryNo: fixBoeNo,
          portCode: fixPortCode,
          markExcluded,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to update voucher");
      onStatus(
        markExcluded
          ? `Voucher ${editingUncertainRow.voucherNumber} cleanly excluded from return ✓`
          : `Fixed GST metadata on ${editingUncertainRow.voucherNumber} ✓`
      );
      setEditingUncertainRow(null);
      await fetchReport();
      await onRefreshWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Uncertain fix error");
    } finally {
      setLoading(false);
    }
  }

  async function handlePortalAcceptAndBook(row: GstReconItemRow, acceptAndCreateVoucher: boolean) {
    if (!row.portalRecordId) return;
    setLoading(true);
    onError(null);
    try {
      const res = await fetch("/api/gst/reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_ims_action",
          tenantId,
          entityId,
          portalRecordId: row.portalRecordId,
          imsAction: "ACCEPT",
          acceptAndCreateVoucher,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Portal IMS action failed");
      onStatus(
        acceptAndCreateVoucher
          ? `Accepted & Auto-Booked Portal Invoice ${row.invoiceNumber} into Purchase Books ✓`
          : `Accepted Portal Invoice ${row.invoiceNumber} ✓`
      );
      await fetchReport();
      await onRefreshWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "IMS action failed");
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Return Selector + GST Exchange Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5 bg-slate-100 p-1 rounded-xl border border-slate-200 text-xs">
          {(
            [
              ["GSTR1", "GSTR-1 (Outward)"],
              ["GSTR1A", "GSTR-1A (Amend)"],
              ["GSTR2A", "GSTR-2A (Dynamic)"],
              ["GSTR2B", "GSTR-2B (Part A / B)"],
              ["GSTR3B", "GSTR-3B (Net Tax)"],
              ["GSTR9_9C", "GSTR-9 / 9C Annual"],
            ] as Array<[GstReturnKind | "GSTR9_9C", string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setReturnType(id);
                setSectionFilter("ALL");
                setBucketFilter("ALL");
              }}
              className={`rounded-lg px-3 py-1.5 font-semibold transition ${
                returnType === id
                  ? "bg-[#4c3cce] text-white shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => setShowExchangeDrawer((s) => !s)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce] hover:bg-indigo-100"
          >
            <CloudDownload className="h-3.5 w-3.5" /> GST Exchange &amp; Range Sync
          </button>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50">
            <Upload className="h-3.5 w-3.5 text-[#4c3cce]" /> Import {returnType} JSON
            <input
              type="file"
              accept=".json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void handleUploadPortalJson(file);
              }}
            />
          </label>
          <button
            type="button"
            disabled={loading}
            onClick={() => void fetchReport()}
            className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>
      </div>

      {/* Unified GST Exchange Config Drawer (Multi-Period API Downloader + Setup Path + OTP) */}
      {showExchangeDrawer && (
        <div className="rounded-xl border border-indigo-200 bg-gradient-to-r from-indigo-50/80 to-white p-4 shadow-sm space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-bold text-slate-900 flex items-center gap-1.5">
                <ArrowRightLeft className="h-4 w-4 text-[#4c3cce]" /> Unified GST Exchange Workspace — {entityName} ({gstin || "GSTIN Pending"})
              </h4>
              <p className="text-slate-600">
                Download single or multi-period returns (up to 36 months) via GSP API and auto-save into Books vs Portal cache.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className={`rounded-full border px-2 py-0.5 font-bold ${testMode ? "bg-amber-50 border-amber-300 text-amber-900" : "bg-emerald-50 border-emerald-300 text-emerald-800"}`}>
                {testMode ? "Sandbox Test Mode" : "Live GSTN Mode"}
              </span>
              {savedGstPortalUsername ? (
                <span className="rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 font-mono font-bold text-emerald-800">
                  Saved ID: {savedGstPortalUsername}
                </span>
              ) : null}
              {onOpenOtp && (
                <button
                  type="button"
                  onClick={onOpenOtp}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-white hover:bg-indigo-50 px-2.5 py-1 font-bold text-[#4c3cce]"
                >
                  <KeyRound className="h-3 w-3" /> {savedGstPortalUsername ? "Connect OTP" : "Save Username & OTP"}
                </button>
              )}
              {onOpenApiSetup && (
                <button
                  type="button"
                  onClick={onOpenApiSetup}
                  className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1 font-semibold text-slate-700"
                >
                  API Key Profile
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowApiPathGuide((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-300 bg-sky-50 hover:bg-sky-100 px-2.5 py-1 font-bold text-sky-900"
              >
                <HelpCircle className="h-3 w-3" /> Setup Path
              </button>
            </div>
          </div>

          {showApiPathGuide && (
            <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3 space-y-1.5 text-[11px] text-slate-800">
              <div className="font-bold text-sky-950">How to Set Up &amp; Use Multi-Period GST API Import (4-Step Path):</div>
              <ol className="list-decimal pl-5 space-y-1">
                <li><strong>Enable API Access on GST Portal:</strong> Go to <code className="font-mono bg-white px-1 rounded">gst.gov.in</code> → <strong>My Profile → Manage API Access → Enable API Request = Yes (6 Hours)</strong>.</li>
                <li><strong>Save Username Permanently:</strong> Click <strong>Connect OTP</strong> above, enter your <code className="font-mono">gst.gov.in</code> username, and click <strong>Save</strong> (or <strong>Send OTP</strong> — it auto-saves permanently to PostgreSQL for <strong>{entityName}</strong>).</li>
                <li><strong>Optional Own GSP / NIC Key:</strong> Click <strong>API Key Profile</strong> to store encrypted NIC / GSP API User ID, Password &amp; Key (server-level <code className="font-mono">gstinapi.in</code> key is already configured).</li>
                <li><strong>Authenticate &amp; Sync Multi-Period:</strong> Verify 6-digit OTP (valid 6 hrs), choose <strong>From Period → To Period</strong> (e.g. <code className="font-mono">042026 → 032027</code>) &amp; <strong>Return Scope</strong>, then click <strong>Import via API (Multi-Period)</strong>. If working without live OTP, upload official portal JSON via <strong>Import {returnType} JSON</strong>.</li>
              </ol>
            </div>
          )}

          {/* Quick Range Presets */}
          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
            <span className="font-bold uppercase text-slate-500 mr-1">Range Presets:</span>
            {[
              { label: "Active Month", f: exchangeToPeriod || currentMmYyyy, t: exchangeToPeriod || currentMmYyyy },
              {
                label: "Last 3M",
                f: (() => {
                  const mm = Number((currentMmYyyy || "042026").slice(0, 2));
                  const yy = Number((currentMmYyyy || "042026").slice(2, 6));
                  const idx = yy * 12 + (mm - 1) - 2;
                  return `${String((idx % 12) + 1).padStart(2, "0")}${Math.floor(idx / 12)}`;
                })(),
                t: currentMmYyyy,
              },
              { label: `FY ${istPeriodDefaults.fyStartY}-${String((istPeriodDefaults.fyStartY + 1) % 100).padStart(2, "0")}`, f: istPeriodDefaults.currentFyStart, t: istPeriodDefaults.currentFyEnd },
              { label: `FY ${istPeriodDefaults.fyStartY - 1}-${String(istPeriodDefaults.fyStartY % 100).padStart(2, "0")}`, f: istPeriodDefaults.prevFyStart, t: istPeriodDefaults.prevFyEnd },
            ].map((pr) => (
              <button
                key={pr.label}
                type="button"
                onClick={() => { setExchangeFromPeriod(pr.f); setExchangeToPeriod(pr.t); }}
                className="rounded border border-slate-300 bg-white hover:bg-indigo-50 hover:border-indigo-300 px-2 py-0.5 font-semibold text-slate-700"
              >
                {pr.label} ({pr.f}→{pr.t})
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-end">
            <div>
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Return Scope</label>
              <select
                value={exchangeCycle}
                onChange={(e) => setExchangeCycle(e.target.value as typeof exchangeCycle)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold"
              >
                <option value="ALL">All Returns (1, 2A, 2B, 3B)</option>
                <option value="ALL_PLUS_LEDGERS">All Returns + Cash/Credit Ledgers</option>
                <option value="GSTR1">GSTR-1 (Outward B2B)</option>
                <option value="GSTR2A">GSTR-2A (Dynamic)</option>
                <option value="GSTR2B">GSTR-2B (Static ITC)</option>
                <option value="GSTR3B">GSTR-3B / Liability</option>
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">From Period (MMYYYY)</label>
              <input
                value={exchangeFromPeriod}
                onChange={(e) => setExchangeFromPeriod(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder={currentFyStart}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
              />
            </div>
            <div>
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">To Period (MMYYYY)</label>
              <input
                value={exchangeToPeriod}
                onChange={(e) => setExchangeToPeriod(e.target.value.replace(/\D/g, "").slice(0, 6))}
                placeholder={currentMmYyyy}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
              />
            </div>
            {bulkSyncing ? (
              <button
                type="button"
                onClick={() => { stopSyncRef.current = true; }}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 px-3 py-1.5 font-semibold text-white"
              >
                <Square className="h-3 w-3" /> Stop Sync
              </button>
            ) : (
              <button
                type="button"
                disabled={plannedPeriods.length === 0}
                onClick={() => void runMultiPeriodApiImport()}
                className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] disabled:opacity-40 px-3 py-1.5 font-semibold text-white"
              >
                Import API ({plannedPeriods.length}M)
              </button>
            )}
            <button
              type="button"
              disabled={bulkSyncing}
              onClick={() => void onCallGsp("gstr2b_generate", { retPeriod: exchangeToPeriod })}
              className="rounded-lg border border-indigo-300 bg-white px-3 py-1.5 font-semibold text-[#4c3cce] disabled:opacity-40"
            >
              Recompute GSTR-2B
            </button>
          </div>

          {bulkProgressText && (
            <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-[11px] font-semibold text-indigo-900 flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> {bulkProgressText}
            </div>
          )}

          {bulkResults.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-0.5 max-h-24 overflow-y-auto">
              {bulkResults.map((br, bi) => (
                <span
                  key={`${br.period}-${br.action}-${bi}`}
                  title={br.note}
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-mono font-bold ${
                    br.ok
                      ? "bg-emerald-50 border-emerald-300 text-emerald-800"
                      : "bg-rose-50 border-rose-300 text-rose-800"
                  }`}
                >
                  {br.ok ? "✓" : "✗"} {br.period} {br.action} ({br.note})
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* GSTR-9 & GSTR-9C Annual Architecture */}
      {returnType === "GSTR9_9C" && gstr9And9c && (
        <div className="bg-white border border-indigo-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                GSTR-9 Annual Return &amp; GSTR-9C Audited Reconciliation Architecture
              </h3>
              <p className="text-slate-500">
                Turnover-gated statutory mapping: <strong className="text-[#4c3cce]">{gstr9And9c.gstr9Applicability}</strong> |{" "}
                <strong className="text-slate-800">{gstr9And9c.gstr9cApplicability}</strong>
              </p>
            </div>
            <span
              className={`rounded-full px-3 py-1 font-bold border ${
                gstr9And9c.gstr9c.status === "RECONCILED"
                  ? "bg-emerald-50 text-emerald-800 border-emerald-200"
                  : gstr9And9c.gstr9c.status === "AWAITING_2B"
                    ? "bg-slate-100 text-slate-700 border-slate-300"
                    : "bg-amber-50 text-amber-800 border-amber-200"
              }`}
            >
              GSTR-9C: {gstr9And9c.gstr9c.status === "AWAITING_2B" ? "AWAITING GSTR-2B" : gstr9And9c.gstr9c.status}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <div className="text-[10px] font-bold text-slate-500 uppercase">GSTR-9 Part II Net Turnover</div>
              <div className="text-base font-extrabold font-mono text-slate-900 mt-1">
                ₹{fmtInr(gstr9And9c.annualTurnoverInr)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Output Tax: ₹{fmtInr(gstr9And9c.gstr9.part2TotalOutputTax)}
              </div>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5">
              <div className="text-[10px] font-bold text-emerald-700 uppercase">Table 6 vs 8A (2B) ITC</div>
              <div className="text-base font-extrabold font-mono text-emerald-900 mt-1">
                ₹{fmtInr(gstr9And9c.gstr9.part3ItcBooksClaimed)}
              </div>
              <div className="text-[11px] text-emerald-700 mt-0.5">
                {gstr9And9c.gstr9.hasPortal2b
                  ? `8A Portal: ₹${fmtInr(gstr9And9c.gstr9.part3ItcPortal2bTable8A)} (Diff: ₹${fmtInr(gstr9And9c.gstr9.part3ItcDifference8D)})`
                  : "8A Portal: — (Sync/Import GSTR-2B)"}
              </div>
            </div>
            <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3.5">
              <div className="text-[10px] font-bold text-sky-700 uppercase">Table 6E Import BOE ITC</div>
              <div className="text-base font-extrabold font-mono text-sky-900 mt-1">
                ₹{fmtInr(gstr9And9c.gstr9.part3ImportIgstBoe)}
              </div>
              <div className="text-[11px] text-rose-700 mt-0.5">
                Part-B Ineligible: ₹{fmtInr(gstr9And9c.gstr9.part3IneligibleItcPartB)}
              </div>
            </div>
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5">
              <div className="text-[10px] font-bold text-[#4c3cce] uppercase">GSTR-9C Table 5R / 12F</div>
              <div className="text-base font-extrabold font-mono text-[#4c3cce] mt-1">
                Var ₹{fmtInr(gstr9And9c.gstr9c.turnoverVarianceTable5R)}
              </div>
              <div className="text-[11px] text-indigo-800 mt-0.5">
                {gstr9And9c.gstr9.hasPortal2b
                  ? `ITC Diff (12F): ₹${fmtInr(gstr9And9c.gstr9c.itcVarianceTable12F)}`
                  : "ITC Diff (12F): — (Load GSTR-2B)"}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Friendly Plain-English Summary & Status Triage */}
      {returnType !== "GSTR9_9C" && report && (() => {
        const portalLoaded = report.totals.portalCount > 0;
        const needFixCount = report.triage.uncertain + report.triage.mismatched + report.triage.masterConflict;
        const TRIAGE_GUIDE: Record<ReconBucket | "ALL", string> = {
          ALL: "Showing all active bills in this period (cancelled/optional bills are excluded automatically).",
          RECONCILED: "Matched: Both your ERP books and GST Portal agree within rounding tolerance — no action needed.",
          MISMATCHED: "Tax Diff: Invoice exists in both places, but taxable value or GST amount differs — review and adjust.",
          BOOKS_ONLY: portalLoaded
            ? "Only in Books: Invoice is in your ERP but missing on GST Portal (customer/supplier may not have filed yet, or check invoice number)."
            : "Only in Books: Showing your ERP bills because GST Portal data hasn't been imported yet for this period.",
          PORTAL_ONLY: "Only on Portal: Invoice is on GST Portal but missing in your ERP — verify and record it in Books.",
          PERIOD_MISMATCH: "Month Diff: Same invoice number appears in a different return month/period on the Portal.",
          UNCERTAIN: "Needs Info: Missing GSTIN, Place of Supply, or Import BOE details — click any row's Fix button below to resolve quickly.",
          MASTER_CONFLICT: "Master Issue: Party name/GSTIN or registration type conflicts with the Party Master.",
          EXCLUDED: "Excluded: Cancelled or optional entries kept only for audit trail and GSTR-1 Table 13.",
        };
        return (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          {/* 4 Plain-English KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
            <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2.5">
              <div className="text-[10px] font-bold uppercase text-slate-500">1. Your ERP Books</div>
              <div className="text-base font-extrabold font-mono text-slate-900 mt-0.5">
                {report.totals.booksCount.toLocaleString("en-IN")} bills
              </div>
              <div className="text-[11px] font-mono text-slate-600">GST: ₹{fmtInr(report.totals.booksTax)}</div>
            </div>
            <div className={`rounded-xl border px-3 py-2.5 ${portalLoaded ? "border-indigo-200 bg-indigo-50/60" : "border-sky-200 bg-sky-50/70"}`}>
              <div className="text-[10px] font-bold uppercase text-sky-800">2. GST Portal Data</div>
              {portalLoaded ? (
                <>
                  <div className="text-base font-extrabold font-mono text-[#4c3cce] mt-0.5">
                    {report.totals.portalCount.toLocaleString("en-IN")} bills
                  </div>
                  <div className="text-[11px] font-mono text-indigo-800">GST: ₹{fmtInr(report.totals.portalTax)}</div>
                </>
              ) : (
                <>
                  <div className="text-sm font-extrabold text-sky-900 mt-0.5">Not Loaded Yet</div>
                  <div className="text-[10.5px] text-sky-800">Click Exchange / Import JSON above</div>
                </>
              )}
            </div>
            <button
              type="button"
              onClick={() => setBucketFilter(report.triage.uncertain > 0 ? "UNCERTAIN" : "MISMATCHED")}
              className={`text-left rounded-xl border px-3 py-2.5 transition ${needFixCount > 0 ? "border-amber-300 bg-amber-50/70 hover:bg-amber-100/70" : "border-emerald-200 bg-emerald-50/60"}`}
            >
              <div className="text-[10px] font-bold uppercase text-amber-900">3. Needs Attention</div>
              <div className={`text-base font-extrabold font-mono mt-0.5 ${needFixCount > 0 ? "text-amber-900" : "text-emerald-800"}`}>
                {needFixCount.toLocaleString("en-IN")} bill(s)
              </div>
              <div className="text-[10.5px] text-amber-900/90">
                {needFixCount > 0
                  ? `${report.triage.uncertain} missing info · ${report.triage.mismatched} tax diff`
                  : "All books data looks complete"}
              </div>
            </button>
            <button
              type="button"
              onClick={() => setBucketFilter("RECONCILED")}
              className="text-left rounded-xl border border-emerald-200 bg-emerald-50/60 hover:bg-emerald-100/60 px-3 py-2.5 transition"
            >
              <div className="text-[10px] font-bold uppercase text-emerald-800">4. Matched (OK)</div>
              <div className="text-base font-extrabold font-mono text-emerald-900 mt-0.5">
                {report.triage.reconciled.toLocaleString("en-IN")} bill(s)
              </div>
              <div className="text-[10.5px] text-emerald-800">
                {portalLoaded ? "Ready for filing" : "Matches will appear after import"}
              </div>
            </button>
          </div>

          {!portalLoaded && (
            <div className="rounded-xl border border-sky-200 bg-sky-50 px-3.5 py-2 text-[11px] text-sky-950 flex flex-wrap items-center justify-between gap-2">
              <span>
                <strong>Tip:</strong> GST Portal data is <strong>not imported yet</strong> for this period, so &ldquo;Portal Bills = 0&rdquo; does <strong>not</strong> mean your books are wrong. Import portal data via API or JSON to compare side-by-side.
              </span>
              <button
                type="button"
                onClick={() => setShowExchangeDrawer(true)}
                className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-2.5 py-1 text-[10.5px] font-bold text-white whitespace-nowrap"
              >
                Open API Sync →
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500 uppercase mr-1">
                <Filter className="h-3.5 w-3.5" /> Filter:
              </span>
              {(
                [
                  ["ALL", `All (${report.rows.length})`, "Every active bill"],
                  ["RECONCILED", `Matched (${report.triage.reconciled})`, "Books & Portal match"],
                  ["MISMATCHED", `Tax Diff (${report.triage.mismatched})`, "Amount mismatch"],
                  ["BOOKS_ONLY", `Only in Books (${report.triage.booksOnly})`, "Missing on Portal"],
                  ["PORTAL_ONLY", `Only on Portal (${report.triage.portalOnly})`, "Missing in ERP"],
                  ["PERIOD_MISMATCH", `Month Diff (${report.triage.periodMismatch})`, "Different period"],
                  ["UNCERTAIN", `Needs Info (${report.triage.uncertain})`, "Missing GSTIN/POS/BOE"],
                  ["MASTER_CONFLICT", `Master Issue (${report.triage.masterConflict})`, "Party master conflict"],
                ] as Array<[ReconBucket | "ALL", string, string]>
              ).map(([b, lbl, tip]) => (
                <button
                  key={b}
                  type="button"
                  title={tip}
                  onClick={() => setBucketFilter(b)}
                  className={`rounded-full px-3 py-1 font-semibold border transition ${
                    bucketFilter === b
                      ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                      : b === "UNCERTAIN" && report.triage.uncertain > 0
                        ? "bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100"
                        : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="text-[11px] font-medium text-slate-500">
              Active: <strong className="text-slate-900">{report.totalActiveVouchers}</strong> • Cancelled/Optional Ignored:{" "}
              <strong className="text-slate-700">{report.excludedCount}</strong>
            </div>
          </div>

          <div className="rounded-lg bg-slate-50 border border-slate-200 px-3 py-1.5 text-[11px] text-slate-700">
            <strong>What this means:</strong> {TRIAGE_GUIDE[bucketFilter]}
          </div>

          {/* Return View Matrix (Books vs Portal vs Difference across Sections) */}
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2.5">{returnType} Category / Table</th>
                  <th className="px-3 py-2.5 text-right">Books Bills</th>
                  <th className="px-3 py-2.5 text-right">Books Taxable (₹)</th>
                  <th className="px-3 py-2.5 text-right">Books GST (₹)</th>
                  <th className="px-3 py-2.5 text-right">Portal Bills</th>
                  <th className="px-3 py-2.5 text-right">Portal Taxable (₹)</th>
                  <th className="px-3 py-2.5 text-right">Portal GST (₹)</th>
                  <th className="px-3 py-2.5 text-right">{portalLoaded ? "Difference (₹)" : "Match Status"}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {report.sections.map((sec) => {
                  const isActiveSec = sectionFilter === sec.sectionCode;
                  return (
                    <tr
                      key={sec.sectionCode}
                      onClick={() =>
                        setSectionFilter((prev) => (prev === sec.sectionCode ? "ALL" : sec.sectionCode))
                      }
                      className={`cursor-pointer transition ${
                        isActiveSec
                          ? "bg-indigo-50/90 font-semibold"
                          : sec.partLabel === "PART_B"
                            ? "bg-amber-50/40 hover:bg-amber-50"
                            : "hover:bg-slate-50"
                      }`}
                      title="Click to filter invoice list below to this category"
                    >
                      <td className="px-3 py-2 flex items-center gap-2">
                        <Layers className="h-3.5 w-3.5 text-[#4c3cce] shrink-0" />
                        <span>{sec.sectionTitle}</span>
                        {isActiveSec && (
                          <span className="rounded bg-[#4c3cce] px-1.5 py-0.5 text-[9px] text-white">
                            Filtered
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2 text-right font-mono">{sec.booksCount}</td>
                      <td className="px-3 py-2 text-right font-mono">₹{fmtInr(sec.booksTaxable)}</td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-slate-900">
                        ₹{fmtInr(sec.booksTaxTotal)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono">{sec.portalCount}</td>
                      <td className="px-3 py-2 text-right font-mono">₹{fmtInr(sec.portalTaxable)}</td>
                      <td className="px-3 py-2 text-right font-mono font-semibold text-[#4c3cce]">
                        ₹{fmtInr(sec.portalTaxTotal)}
                      </td>
                      <td
                        className={`px-3 py-2 text-right font-mono font-bold ${
                          !portalLoaded
                            ? "text-slate-400 font-sans font-semibold text-[11px]"
                            : Math.abs(sec.varianceTax) <= 1
                              ? "text-emerald-700"
                              : "text-rose-700"
                        }`}
                      >
                        {!portalLoaded
                          ? sec.booksCount > 0
                            ? "Awaiting Portal"
                            : "—"
                          : sec.varianceTax >= 0
                            ? `+₹${fmtInr(sec.varianceTax)}`
                            : `-₹${fmtInr(Math.abs(sec.varianceTax))}`}
                      </td>
                    </tr>
                  );
                })}
                <tr className="bg-slate-100 font-bold border-t border-slate-300">
                  <td className="px-3 py-2.5 text-slate-900">Net Total ({returnType})</td>
                  <td className="px-3 py-2.5 text-right font-mono">{report.totals.booksCount}</td>
                  <td className="px-3 py-2.5 text-right font-mono">₹{fmtInr(report.totals.booksTaxable)}</td>
                  <td className="px-3 py-2.5 text-right font-mono">₹{fmtInr(report.totals.booksTax)}</td>
                  <td className="px-3 py-2.5 text-right font-mono">{report.totals.portalCount}</td>
                  <td className="px-3 py-2.5 text-right font-mono">₹{fmtInr(report.totals.portalTaxable)}</td>
                  <td className="px-3 py-2.5 text-right font-mono text-[#4c3cce]">
                    ₹{fmtInr(report.totals.portalTax)}
                  </td>
                  <td className={`px-3 py-2.5 text-right font-mono ${!portalLoaded ? "text-slate-500 font-sans text-[11px]" : Math.abs(report.totals.varianceTax) <= 1 ? "text-emerald-700" : "text-rose-700"}`}>
                    {!portalLoaded ? "Portal Pending" : `₹${fmtInr(report.totals.varianceTax)}`}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>

          {/* Uncertain Fix Inline Modal */}
          {editingUncertainRow && (
            <div className="rounded-xl border border-orange-300 bg-orange-50/90 p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="font-bold text-orange-950 flex items-center gap-1.5">
                  <Wrench className="h-4 w-4 text-orange-700" /> Quick Fix Uncertain Transaction:{" "}
                  <span className="font-mono">{editingUncertainRow.voucherNumber}</span> ({editingUncertainRow.partyName})
                </div>
                <span className="text-orange-800">{editingUncertainRow.reason}</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                <input
                  value={fixGstin}
                  onChange={(e) => setFixGstin(e.target.value)}
                  placeholder="Party GSTIN (e.g. 07ABCDE1234F1Z5)"
                  className="rounded-lg border border-orange-300 bg-white px-2.5 py-1.5 font-mono uppercase"
                />
                <input
                  value={fixPos}
                  onChange={(e) => setFixPos(e.target.value)}
                  placeholder="Place of Supply (e.g. Delhi)"
                  className="rounded-lg border border-orange-300 bg-white px-2.5 py-1.5"
                />
                <input
                  value={fixBoeNo}
                  onChange={(e) => setFixBoeNo(e.target.value)}
                  placeholder="BOE Number (if Import)"
                  className="rounded-lg border border-orange-300 bg-white px-2.5 py-1.5 font-mono"
                />
                <input
                  value={fixPortCode}
                  onChange={(e) => setFixPortCode(e.target.value)}
                  placeholder="Port Code (e.g. INDER6)"
                  className="rounded-lg border border-orange-300 bg-white px-2.5 py-1.5 font-mono uppercase"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void handleResolveUncertain(false)}
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white"
                >
                  Save Fix &amp; Re-Include in {returnType}
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void handleResolveUncertain(true)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700"
                >
                  Mark Non-GST / Exclude
                </button>
                <button
                  type="button"
                  onClick={() => setEditingUncertainRow(null)}
                  className="rounded-lg px-3 py-1.5 font-semibold text-slate-500"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Invoice-by-Invoice Diff & Drilldown Table */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search Invoice No, Voucher No, Party, GSTIN, or BOE..."
              className="w-full sm:w-80 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
            />
            <span className="text-[11px] text-slate-500">
              Showing {Math.min(100, filteredRows.length)} of {filteredRows.length} matching records
            </span>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-xl max-h-96">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] sticky top-0 border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2">Status</th>
                  <th className="px-3 py-2">Sec</th>
                  <th className="px-3 py-2">Voucher / Inv No.</th>
                  <th className="px-3 py-2">Date</th>
                  <th className="px-3 py-2">Party &amp; GSTIN</th>
                  <th className="px-3 py-2 text-right">Books Tax ₹</th>
                  <th className="px-3 py-2 text-right">Portal Tax ₹</th>
                  <th className="px-3 py-2 text-right">Variance ₹</th>
                  <th className="px-3 py-2">Action / Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                      No vouchers match the active triage / section filter.
                    </td>
                  </tr>
                ) : (
                  filteredRows.slice(0, 100).map((row) => {
                    const meta = BUCKET_META[row.bucket];
                    return (
                      <tr key={row.id} className="hover:bg-slate-50">
                        <td className="px-3 py-2 whitespace-nowrap">
                          <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold ${meta.badgeClass}`}>
                            {row.bucket === "RECONCILED" && <CheckCircle2 className="h-2.5 w-2.5" />}
                            {row.bucket === "UNCERTAIN" && <AlertTriangle className="h-2.5 w-2.5" />}
                            {row.bucket === "MISMATCHED" && <ShieldAlert className="h-2.5 w-2.5" />}
                            {row.bucket === "PORTAL_ONLY" && <Sparkles className="h-2.5 w-2.5" />}
                            {meta.label}
                          </span>
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] font-semibold text-[#4c3cce]">
                          {row.section}
                          {row.boeNo && <div className="text-[9px] text-sky-700">BOE: {row.boeNo}</div>}
                        </td>
                        <td className="px-3 py-2 font-mono">
                          <div className="font-bold text-slate-900">{row.invoiceNumber || row.voucherNumber}</div>
                          {row.invoiceNumber !== row.voucherNumber && (
                            <div className="text-[10px] text-slate-500">{row.voucherNumber}</div>
                          )}
                        </td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-600">{row.invoiceDate}</td>
                        <td className="px-3 py-2">
                          <div className="font-medium text-slate-900">{row.partyName}</div>
                          <div className="font-mono text-[10px] text-slate-500">{row.partyGstin || "—"}</div>
                        </td>
                        <td className="px-3 py-2 text-right font-mono">₹{fmtInr(row.booksTax)}</td>
                        <td className="px-3 py-2 text-right font-mono text-[#4c3cce]">₹{fmtInr(row.portalTax)}</td>
                        <td
                          className={`px-3 py-2 text-right font-mono font-bold ${
                            Math.abs(row.varianceTax) <= 1 ? "text-emerald-700" : "text-rose-700"
                          }`}
                        >
                          ₹{fmtInr(row.varianceTax)}
                        </td>
                        <td className="px-3 py-2 text-[11px]">
                          {(row.bucket === "UNCERTAIN" || row.bucket === "MASTER_CONFLICT") && row.voucherId ? (
                            <button
                              type="button"
                              onClick={() => {
                                setEditingUncertainRow(row);
                                setFixGstin(row.partyGstin);
                                setFixPos(row.placeOfSupply);
                                setFixBoeNo(row.boeNo);
                                setFixPortCode(row.portCode);
                              }}
                              className="inline-flex items-center gap-1 rounded bg-orange-600 px-2 py-1 text-[10px] font-bold text-white"
                            >
                              <Wrench className="h-2.5 w-2.5" /> Fix Now
                            </button>
                          ) : row.bucket === "PORTAL_ONLY" && row.portalRecordId ? (
                            <button
                              type="button"
                              onClick={() => void handlePortalAcceptAndBook(row, true)}
                              className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-1 text-[10px] font-bold text-white"
                            >
                              <FileCheck2 className="h-2.5 w-2.5" /> Accept &amp; Book
                            </button>
                          ) : (
                            <span className="text-slate-500">{row.reason}</span>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
        );
      })()}
    </div>
  );
}
