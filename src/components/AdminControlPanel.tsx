"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import { Activity, CheckCircle2, Cpu, Globe, RefreshCw, ShieldAlert, Sliders, XCircle } from "lucide-react";
import type { EntityFeatureFlags } from "@/lib/features";
import { FeatureConfirmModal } from "@/components/FeatureConfirmModal";

interface AdminOverviewData {
  stats: {
    entitiesCount: number;
    membersCount: number;
    vouchersCount: number;
    byosLinkedCount: number;
    mlModelsCount: number;
    aiCatalogCount: number;
    aiBillingWarning: string | null;
  };
  entitiesMatrix: Array<{
    id: string;
    companyCode: string;
    name: string;
    isGstRegistered: boolean;
    gstin: string | null;
    hasSavedEwayCreds: boolean;
    flags: EntityFeatureFlags;
  }>;
  mlModels: Array<{
    id: string;
    model_key: string;
    version: number;
    accuracy_score: string;
    samples_trained: number;
  }>;
  auditChain?: {
    valid: boolean;
    checkedCount: number;
    brokenAtSeq?: number;
    windowTrimmed?: boolean;
    totalRecorded: number;
    lastEventAt: string | null;
  };
  backupPolicy?: {
    neonSyncConfigured: boolean;
    schedule: string;
    mode: string;
  };
  workflowRuns: Array<{
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    sha: string;
    updatedAt: string;
    url: string;
  }>;
  infrastructure: {
    authBaseUrl: string | null;
    realtimeUrl: string | null;
    functionHostSuffix: string | null;
    s3Endpoint: string | null;
  };
}

export function AdminControlPanel({
  tenantId,
  onWorkspaceRefresh,
  onNotify,
  onError,
}: {
  tenantId: string;
  onWorkspaceRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [overview, setOverview] = useState<AdminOverviewData | null>(null);
  const [agentOutput, setAgentOutput] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingToggle, setPendingToggle] = useState<{
    entityId: string;
    entityName: string;
    companyCode: string;
    currentFlags: EntityFeatureFlags;
    key: keyof EntityFeatureFlags;
    label: string;
    currentValue: boolean;
    nextValue: boolean;
  } | null>(null);
  const originUrl = useSyncExternalStore(
    () => () => {},
    () => window.location.origin,
    () => ""
  );
  const originInfo = {
    origin: originUrl,
    isHttps: originUrl.startsWith("https://"),
  };

  const loadOverview = useCallback(async () => {
    setBusy(true);
    try {
      const res = await fetch(`/api/admin/overview?tenantId=${encodeURIComponent(tenantId)}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to load Admin Control Center");
      setOverview(json);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Admin overview error");
    } finally {
      setBusy(false);
    }
  }, [tenantId, onError]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const res = await fetch(`/api/admin/overview?tenantId=${encodeURIComponent(tenantId)}`);
        const json = await res.json().catch(() => ({}));
        if (!active) return;
        if (!res.ok) throw new Error(json.error ?? "Failed to load Admin Control Center");
        setOverview(json);
      } catch (err) {
        if (active) onError(err instanceof Error ? err.message : "Admin overview error");
      }
    })();
    return () => {
      active = false;
    };
  }, [tenantId, onError]);

  async function toggleEntityFlag(
    entityId: string,
    currentFlags: EntityFeatureFlags,
    key: keyof EntityFeatureFlags
  ) {
    setBusy(true);
    try {
      const nextFlags = { ...currentFlags, [key]: !currentFlags[key] };
      const res = await fetch("/api/accounting/entities", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId,
          ...(key === "gst" ? { isGstRegistered: nextFlags.gst } : {}),
          featureFlags: nextFlags,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Toggle update failed");
      onNotify(`Admin toggled "${key}" -> ${nextFlags[key] ? "ON" : "OFF"}`);
      await Promise.all([loadOverview(), onWorkspaceRefresh()]);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Toggle failed");
    } finally {
      setBusy(false);
    }
  }

  async function runWorkflowControl(kind: "verify_agent" | "ewb_agent" | "retrain_ml") {
    setBusy(true);
    try {
      let res: Response;
      if (kind === "verify_agent") {
        res = await fetch(`/api/agent/verify?tenantId=${encodeURIComponent(tenantId)}`);
      } else if (kind === "ewb_agent") {
        res = await fetch("/api/gst/gsp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "ewaybill_agent_scan", tenantId }),
        });
      } else {
        res = await fetch("/api/ml/orchestrate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ action: "retrain", tenantId }),
        });
      }
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setAgentOutput(json && Object.keys(json).length > 0 ? json : { error: `HTTP ${res.status}` });
        throw new Error(
          typeof json.error === "string" && json.error
            ? json.error
            : `Workflow "${kind}" failed (HTTP ${res.status})`
        );
      }
      setAgentOutput(json);
      onNotify(`Admin Workflow "${kind}" executed cleanly.`);
      if (kind === "retrain_ml") await loadOverview();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Workflow execution failed");
    } finally {
      setBusy(false);
    }
  }

  const flagKeys: Array<{ key: keyof EntityFeatureFlags; label: string }> = [
    { key: "gst", label: "GST" },
    { key: "ewayBill", label: "EWB" },
    { key: "tds", label: "TDS" },
    { key: "tcs", label: "TCS" },
    { key: "incomeTax", label: "ITX" },
    { key: "manufacturing", label: "MFG" },
    { key: "bom", label: "BOM" },
    { key: "jobWork", label: "JOB" },
    { key: "batchTracking", label: "BATCH" },
    { key: "payroll", label: "PAY" },
    { key: "multiCurrencyEnabled", label: "FX" },
  ];

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-emerald-500/30 bg-slate-900/80 p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-semibold text-white flex items-center gap-2">
            <Sliders className="h-4 w-4 text-emerald-400" /> SM59 — Master Admin Workflow &amp; Infrastructure Control Center
          </h2>
          <p className="text-xs text-slate-400">
            Centralized control over Entity Modules, Autonomous Agents, ML Orchestrator Retraining, HTTPS Origin Status, and Live GitHub CI/CD.
          </p>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={loadOverview}
          className="inline-flex items-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs text-white hover:bg-slate-700"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} /> Sync Control Center
        </button>
      </div>

      {/* KPI & HTTPS / Origin Status */}
      {overview && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="text-slate-400">Entities / Branches</div>
            <div className="mt-1 text-xl font-mono font-semibold text-white">{overview.stats.entitiesCount}</div>
            <div className="text-[11px] text-slate-500">{overview.stats.membersCount} RBAC Users</div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="text-slate-400">Posted Vouchers</div>
            <div className="mt-1 text-xl font-mono font-semibold text-emerald-300">{overview.stats.vouchersCount}</div>
            <div className="text-[11px] text-slate-500">{overview.stats.byosLinkedCount} BYOS Drives</div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="text-slate-400">ML Models Active</div>
            <div className="mt-1 text-xl font-mono font-semibold text-sky-300">{overview.stats.mlModelsCount}</div>
            <div className="text-[11px] text-slate-500">Central Orchestrator Synced</div>
          </div>
          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="text-slate-400">AI Gateway Catalog</div>
            <div className="mt-1 text-xl font-mono font-semibold text-amber-300">{overview.stats.aiCatalogCount}</div>
            <div className="text-[11px] text-amber-200 truncate">
              {overview.stats.aiBillingWarning || "Ready"}
            </div>
          </div>
          <div className={`rounded-xl border p-4 ${originInfo.isHttps ? "border-emerald-500/40 bg-emerald-500/10" : "border-amber-500/40 bg-amber-500/10"}`}>
            <div className="text-slate-300 flex items-center gap-1">
              <Globe className="h-3.5 w-3.5" /> Active Origin Security
            </div>
            <div className="mt-1 text-xs font-mono font-semibold text-white break-all leading-snug" title={originInfo.origin || ""}>
              {originInfo.origin || "http://..."}
            </div>
            <div className="text-[10px] text-amber-200 mt-1">
              {originInfo.isHttps ? "HTTPS Active (Cookies & OAuth OK)" : "HTTP Only — Run certbot SSL for cookies"}
            </div>
          </div>
          {overview.auditChain && (
            <div
              className={`col-span-2 lg:col-span-5 rounded-xl border p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
                overview.auditChain.valid
                  ? "border-emerald-500/35 bg-emerald-500/10 text-emerald-200"
                  : "border-rose-500/40 bg-rose-500/15 text-rose-200"
              }`}
            >
              <div className="flex items-center gap-2">
                {overview.auditChain.valid ? (
                  <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
                ) : (
                  <XCircle className="h-4 w-4 text-rose-400 shrink-0" />
                )}
                <span>
                  <strong>MCA Rule 11(g) SHA-256 Audit Chain:</strong>{" "}
                  {overview.auditChain.valid
                    ? `INTACT (${overview.auditChain.checkedCount} verified / ${overview.auditChain.totalRecorded} recorded${overview.auditChain.windowTrimmed ? ", hot 1,000-entry window" : ""})`
                    : `BROKEN at seq #${overview.auditChain.brokenAtSeq ?? "?"} — inspect immediately!`}
                </span>
              </div>
              {overview.backupPolicy && (
                <span className="font-mono text-[11px] text-slate-300">
                  Backup: {overview.backupPolicy.mode} • {overview.backupPolicy.neonSyncConfigured ? "Neon Sync ON" : "Local Only"} ({overview.backupPolicy.schedule})
                </span>
              )}
            </div>
          )}
        </div>
      )}

      {/* Workflow Execution Controllers */}
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
        <h3 className="text-sm font-semibold text-white flex items-center gap-2">
          <Cpu className="h-4 w-4 text-sky-400" /> Master Workflow &amp; Agent Controllers
        </h3>
        <div className="flex flex-wrap gap-2.5 text-xs">
          <button
            type="button"
            disabled={busy}
            onClick={() => runWorkflowControl("verify_agent")}
            className="rounded-lg bg-emerald-500 px-3.5 py-2 font-semibold text-slate-950"
          >
            Run Background Audit Agent
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => runWorkflowControl("ewb_agent")}
            className="rounded-lg bg-sky-500/20 border border-sky-500/40 px-3.5 py-2 font-medium text-sky-200"
          >
            Run E-Way Bill Agent Scan
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => runWorkflowControl("retrain_ml")}
            className="rounded-lg bg-amber-500/20 border border-amber-500/40 px-3.5 py-2 font-medium text-amber-200"
          >
            Sync &amp; Retrain All ML Models
          </button>
        </div>
        {agentOutput && (
          <pre className="max-h-56 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-3 text-[11px] text-emerald-200">
            {JSON.stringify(agentOutput, null, 2)}
          </pre>
        )}
      </div>

      {/* Live Entity Module Matrix */}
      {overview && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <ShieldAlert className="h-4 w-4 text-emerald-400" /> Company-Wise Feature Control Matrix (Click to Toggle Live)
          </h3>
          <div className="space-y-2.5">
            {overview.entitiesMatrix.map((ent) => (
              <div key={ent.id} className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="text-white font-medium">
                    <span className="font-mono text-emerald-300">{ent.companyCode}</span> — {ent.name}
                    {ent.gstin ? ` (${ent.gstin})` : " (Non-GST)"}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    {ent.flags.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(ent.flags.booksLockedUntil) ? (
                      <span className="rounded bg-amber-500/20 border border-amber-500/40 px-2 py-0.5 font-mono text-amber-200">
                        OB52 Locked ≤ {ent.flags.booksLockedUntil}
                      </span>
                    ) : (
                      <span className="rounded bg-slate-800 px-2 py-0.5 font-mono text-slate-400">
                        OB52 Open
                      </span>
                    )}
                    <span className="text-slate-400">
                      Saved EWB Creds: {ent.hasSavedEwayCreds ? "SAVED" : "Not Set"}
                    </span>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {flagKeys.map((fk) => {
                    const on = ent.flags[fk.key];
                    return (
                      <button
                        key={fk.key}
                        type="button"
                        disabled={busy}
                        onClick={() =>
                          setPendingToggle({
                            entityId: ent.id,
                            entityName: ent.name,
                            companyCode: ent.companyCode,
                            currentFlags: ent.flags,
                            key: fk.key,
                            label: fk.label,
                            currentValue: Boolean(on),
                            nextValue: !on,
                          })
                        }
                        className={`rounded px-2.5 py-1 text-[11px] font-mono border transition ${
                          on
                            ? "border-emerald-500/40 bg-emerald-500/20 text-emerald-200 hover:bg-emerald-500/30"
                            : "border-slate-800 bg-slate-900 text-slate-400 hover:border-slate-600 hover:text-slate-200"
                        }`}
                      >
                        {fk.label}: {on ? "ON" : "OFF"}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* GitHub CI/CD Deployment Monitor */}
      {overview && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <Activity className="h-4 w-4 shrink-0 text-sky-400" /> CI/CD Auto-Deploy Pipeline
          </h3>
          <div className="space-y-1.5 text-xs">
            {overview.workflowRuns.length === 0 ? (
              <p className="text-slate-400">Unable to fetch live GitHub workflow runs right now.</p>
            ) : (
              overview.workflowRuns.map((run) => (
                <div key={run.id} className="rounded border border-slate-800 bg-slate-950 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {run.conclusion === "success" ? (
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <XCircle className="h-3.5 w-3.5 text-rose-400" />
                    )}
                    <span className="text-white font-medium">{run.name}</span>
                    <span className="font-mono text-slate-400">{run.sha}</span>
                  </div>
                  <div className="flex items-center gap-3">
                    <span className={run.conclusion === "success" ? "text-emerald-300" : "text-rose-300"}>
                      {run.conclusion ?? run.status}
                    </span>
                    <a href={run.url} target="_blank" rel="noreferrer" className="text-sky-400 underline">
                      View Run #{run.id}
                    </a>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      <FeatureConfirmModal
        open={Boolean(pendingToggle)}
        companyName={pendingToggle?.entityName || ""}
        companyCode={pendingToggle?.companyCode}
        featureLabel={pendingToggle?.label || ""}
        currentValue={Boolean(pendingToggle?.currentValue)}
        nextValue={Boolean(pendingToggle?.nextValue)}
        warningNote={
          pendingToggle?.key === "gst"
            ? "Switching GST status affects tax calculation, GST returns, and invoice compliance for this company."
            : pendingToggle?.nextValue === false
              ? "Turning this feature OFF hides its controls and stops its module workflows for this company until re-enabled."
              : undefined
        }
        busy={busy}
        onCancel={() => {
          if (!busy) setPendingToggle(null);
        }}
        onConfirm={async () => {
          if (!pendingToggle) return;
          const target = pendingToggle;
          await toggleEntityFlag(target.entityId, target.currentFlags, target.key);
          setPendingToggle(null);
        }}
      />
    </div>
  );
}
