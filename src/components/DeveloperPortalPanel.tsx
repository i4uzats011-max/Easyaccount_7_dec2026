"use client";

import { useCallback, useEffect, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Code2,
  Database,
  Download,
  KeyRound,
  Lock,
  LogOut,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  UserCheck,
} from "lucide-react";
import { DeveloperGstApiUsagePanel } from "./DeveloperGstApiUsagePanel";

interface DeveloperRecord {
  id: string;
  dev_id: string;
  display_name: string;
  role: string;
  is_active: boolean;
  last_login_at: string | null;
  created_at: string;
}

interface SystemDiagnostics {
  tableCounts: {
    tenants: number;
    entities: number;
    vouchers: number;
    journalLines: number;
    parties: number;
    inventoryItems: number;
    mlModels: number;
    developers: number;
  };
  unbalancedVouchers: Array<{
    id: string;
    voucher_number: string;
    voucher_type: string;
    total_dr: string;
    total_cr: string;
  }>;
  entityAudit: Array<{
    id: string;
    tenantId?: string;
    code: string;
    name: string;
    isGst: boolean;
    hasGstin: boolean;
    hasAddress: boolean;
    hasPincode: boolean;
    primaryCurrency: string;
  }>;
  allTenants?: Array<{
    id: string;
    name: string;
    code: string;
    pan: string | null;
    base_currency: string;
  }>;
  recentVouchers?: Array<{
    id: string;
    tenant_id: string;
    entity_id: string;
    voucher_number: string;
    voucher_type: string;
    party_name: string | null;
    posting_date: string;
    total_amount: string;
  }>;
  authUsers?: Array<{
    id: string;
    email: string;
    name: string | null;
    created_at: string | null;
  }>;
  services: Record<string, boolean>;
  commitTimestamp: string;
}

interface RefactorItem {
  id: string;
  module: string;
  priority: "P0" | "P1" | "P2";
  summary: string;
  status: "Ready" | "Done" | "Queued";
}

const DEFAULT_REFACTOR_ITEMS: RefactorItem[] = [
  {
    id: "ref_1",
    module: "Company Creation & Onboarding",
    priority: "P0",
    summary: "Separate Trade Name vs Proprietor Legal Name, Registered Address + PIN, Dark-mode visibility fix",
    status: "Done",
  },
  {
    id: "ref_2",
    module: "Build & Auth Hardening",
    priority: "P0",
    summary: "Lazy Realtime initialization + *.vercel.app Trusted Domain allowlist",
    status: "Done",
  },
  {
    id: "ref_3",
    module: "Sales Invoice Studio",
    priority: "P0",
    summary: "Multi-godown allocation popup, HSN/UQC mapping, LSP/LPC/CR columns, Multi-currency & Custom duty",
    status: "Done",
  },
  {
    id: "ref_4",
    module: "Purchase Voucher & Import Costing",
    priority: "P1",
    summary: "Full landed-cost purchase entry, BOE/Customs date+time ledger posting, Bill-To/Ship-To EWB",
    status: "Queued",
  },
  {
    id: "ref_5",
    module: "GSTR-1 & E-Way Bill JSON Suite",
    priority: "P1",
    summary: "B2B/B2CL/B2CS/HSN strict portal schema export + automated validation",
    status: "Queued",
  },
];

export function DeveloperPortalPanel({
  tenantId,
  onWorkspaceRefresh,
  onNotify,
  onError,
}: {
  tenantId?: string;
  onWorkspaceRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string | null) => void;
}) {
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [hasAnyDeveloper, setHasAnyDeveloper] = useState(true);
  const [developer, setDeveloper] = useState<{
    id: string;
    dev_id: string;
    display_name: string;
    role: string;
  } | null>(null);
  const [developers, setDevelopers] = useState<DeveloperRecord[]>([]);
  const [diagnostics, setDiagnostics] = useState<SystemDiagnostics | null>(null);

  // Login / First-time bootstrap form state
  const [loginDevId, setLoginDevId] = useState("");
  const [loginPassword, setLoginPassword] = useState("");
  const [bootstrapName, setBootstrapName] = useState("Lead Developer");

  // Rotate / Create Developer credentials state
  const [rotNewDevId, setRotNewDevId] = useState("");
  const [rotNewDisplayName, setRotNewDisplayName] = useState("");
  const [rotNewPassword, setRotNewPassword] = useState("");

  const [createDevId, setCreateDevId] = useState("");
  const [createDisplayName, setCreateDisplayName] = useState("");
  const [createPassword, setCreatePassword] = useState("");
  const [createRole, setCreateRole] = useState("DEVELOPER");

  // Local Refactor / Redo Audit checklist & inline delete confirmation (no browser popup blockers)
  const [refactorItems, setRefactorItems] = useState<RefactorItem[]>(DEFAULT_REFACTOR_ITEMS);
  const [newTaskModule, setNewTaskModule] = useState("");
  const [newTaskSummary, setNewTaskSummary] = useState("");
  const [pendingDelete, setPendingDelete] = useState<{
    action: "delete_voucher" | "delete_entity" | "delete_tenant" | "delete_auth_user";
    id: string;
    label: string;
  } | null>(null);

  const loadPortal = useCallback(async () => {
    setLoading(true);
    try {
      const qs = tenantId ? `?tenantId=${encodeURIComponent(tenantId)}` : "";
      const res = await fetch(`/api/developer/portal${qs}`, {
        cache: "no-store",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to load Developer Portal");
      setAuthenticated(Boolean(json.authenticated));
      setHasAnyDeveloper(json.hasAnyDeveloper !== false);
      setDeveloper(json.developer ?? null);
      setDevelopers(json.developers ?? []);
      setDiagnostics(json.systemDiagnostics ?? null);
      if (json.developer) {
        setRotNewDevId(json.developer.dev_id);
        setRotNewDisplayName(json.developer.display_name);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "Developer Portal load error");
    } finally {
      setLoading(false);
    }
  }, [tenantId, onError]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadPortal();
    }, 0);
    return () => clearTimeout(t);
  }, [loadPortal]);

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/developer/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: hasAnyDeveloper ? "login" : "bootstrap_first",
          devId: loginDevId,
          password: loginPassword,
          displayName: bootstrapName,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Developer authentication failed");
      setLoginPassword("");
      onNotify("Developer Portal unlocked using PostgreSQL credentials.");
      await loadPortal();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    setBusy(true);
    try {
      await fetch("/api/developer/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "logout" }),
      });
      setAuthenticated(false);
      setDeveloper(null);
      onNotify("Developer Portal locked.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRotateMyCredentials(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/developer/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "rotate_credentials",
          newDevId: rotNewDevId,
          displayName: rotNewDisplayName,
          newPassword: rotNewPassword,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to update developer credentials");
      setRotNewPassword("");
      onNotify(`Saved updated Developer credentials (${json.developer.dev_id}) in database!`);
      await loadPortal();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Update failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateDeveloper(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/developer/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_developer",
          newDevId: createDevId,
          displayName: createDisplayName,
          newPassword: createPassword,
          role: createRole,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to create developer account");
      setCreateDevId("");
      setCreateDisplayName("");
      setCreatePassword("");
      onNotify(`Created Developer account "${json.created.dev_id}" in PostgreSQL!`);
      await loadPortal();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Creation failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleDev(targetId: string, nextActive: boolean) {
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/developer/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "toggle_developer",
          targetId,
          isActive: nextActive,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Toggle failed");
      await loadPortal();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Toggle error");
    } finally {
      setBusy(false);
    }
  }

  async function handleDownloadTenantBackup() {
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/developer/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "export_tenant_json", tenantId: tenantId || undefined }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Export failed");
      const blob = new Blob([JSON.stringify(json.snapshot, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const istDate = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
      a.download = `easyaccount-backup-${(tenantId || "all").slice(0, 8)}-${istDate}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      onNotify("Downloaded full database JSON snapshot for this workspace.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Export failed");
    } finally {
      setBusy(false);
    }
  }

  async function confirmDevDelete() {
    if (!pendingDelete) return;
    const { action, id, label } = pendingDelete;
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/developer/portal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, targetId: id }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Delete failed");
      setPendingDelete(null);
      onNotify(`Deleted "${label}" from PostgreSQL!`);
      await loadPortal();
      await onWorkspaceRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setBusy(false);
    }
  }

  if (loading) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-600">
        Verifying Developer Portal session with PostgreSQL...
      </div>
    );
  }

  if (!authenticated) {
    return (
      <div className="max-w-md mx-auto bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-indigo-50 text-[#4c3cce] flex items-center justify-center">
            <Lock className="h-5 w-5" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">
              {hasAnyDeveloper ? "Developer Portal Login" : "Initialize First Developer Account"}
            </h2>
            <p className="text-xs text-slate-500">
              {hasAnyDeveloper
                ? "Credentials are stored and verified securely inside PostgreSQL (developer_credentials)."
                : "No developer credentials found in database yet. Create the master developer ID & password below."}
            </p>
          </div>
        </div>

        <form onSubmit={handleLogin} className="space-y-3 text-xs">
          <div>
            <label className="block font-semibold text-slate-700 mb-1">
              Developer ID * <span className="text-[11px] font-normal text-slate-500">(with underscore: dev_easyaccount)</span>
            </label>
            <input
              required
              value={loginDevId}
              onChange={(e) => setLoginDevId(e.target.value)}
              placeholder="dev_easyaccount"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono font-semibold text-slate-900"
            />
          </div>
          {!hasAnyDeveloper && (
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Display Name</label>
              <input
                value={bootstrapName}
                onChange={(e) => setBootstrapName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              />
            </div>
          )}
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Developer Password *</label>
            <input
              type="password"
              required
              value={loginPassword}
              onChange={(e) => setLoginPassword(e.target.value)}
              placeholder="Postgres password"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono text-slate-900"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="w-full rounded-lg bg-[#4c3cce] py-2.5 text-sm font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
          >
            {busy ? "Verifying with Database..." : hasAnyDeveloper ? "Unlock Developer Portal" : "Save in DB & Unlock"}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Top Developer Bar */}
      <div className="bg-[#1c1f2e] text-white rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-indigo-500/20 border border-indigo-400/30 flex items-center justify-center">
            <Code2 className="h-5 w-5 text-indigo-300" />
          </div>
          <div>
            <div className="font-bold text-sm flex items-center gap-2">
              Developer &amp; Architecture Console
              <span className="rounded-full bg-emerald-500/20 text-emerald-300 px-2 py-0.5 text-[10px] font-mono">
                DB-VERIFIED: {developer?.dev_id}
              </span>
            </div>
            <div className="text-xs text-slate-300">
              {developer?.display_name} ({developer?.role}) • Authenticated via Postgres scrypt hash
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void loadPortal()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-semibold hover:bg-white/20"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh Diagnostics
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleDownloadTenantBackup}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3 py-1.5 text-xs font-semibold hover:bg-[#3f31b8]"
          >
            <Download className="h-3.5 w-3.5" /> Export JSON Backup
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={handleLogout}
            className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/40 bg-rose-500/20 px-3 py-1.5 text-xs font-semibold text-rose-200 hover:bg-rose-500/30"
          >
            <LogOut className="h-3.5 w-3.5" /> Lock Portal
          </button>
        </div>
      </div>

      {/* 1. Database Row Counts & Double-Entry Audit */}
      <DeveloperGstApiUsagePanel />

      {diagnostics && (
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          {Object.entries(diagnostics.tableCounts).map(([tbl, cnt]) => (
            <div key={tbl} className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-sm">
              <div className="text-[11px] uppercase font-bold text-slate-500 flex items-center gap-1">
                <Database className="h-3 w-3 text-[#4c3cce]" /> {tbl}
              </div>
              <div className="mt-1 text-xl font-extrabold font-mono text-slate-900">{cnt}</div>
            </div>
          ))}
        </div>
      )}

      {/* 2. Integrity Checks + Service Readiness */}
      {diagnostics && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[#4c3cce]" /> Double-Entry &amp; Company Integrity Audit
            </h3>
            {diagnostics.unbalancedVouchers.length === 0 ? (
              <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs text-emerald-800 flex items-center gap-2">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                All vouchers pass strict Debit = Credit balance verification.
              </div>
            ) : (
              <div className="rounded-lg bg-rose-50 border border-rose-200 p-3 space-y-1 text-xs text-rose-800">
                <div className="font-bold flex items-center gap-1">
                  <AlertTriangle className="h-4 w-4" /> Found {diagnostics.unbalancedVouchers.length} Unbalanced Vouchers
                </div>
                {diagnostics.unbalancedVouchers.map((uv) => (
                  <div key={uv.id} className="font-mono">
                    {uv.voucher_number} ({uv.voucher_type}): Dr ₹{uv.total_dr} vs Cr ₹{uv.total_cr}
                  </div>
                ))}
              </div>
            )}

            <div className="space-y-1.5 pt-1">
              <div className="text-xs font-bold text-slate-600 uppercase">Company Setup Completeness</div>
              {diagnostics.entityAudit.map((ea) => (
                <div key={ea.id} className="rounded-lg border border-slate-200 px-3 py-2 text-xs flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold text-slate-900">{ea.name}</span>{" "}
                    <span className="font-mono text-slate-500">({ea.code} • {ea.primaryCurrency})</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 text-[11px]">
                    <span className={`px-2 py-0.5 rounded font-semibold ${ea.hasAddress ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>
                      {ea.hasAddress ? "Address OK" : "Missing Address"}
                    </span>
                    <span className={`px-2 py-0.5 rounded font-semibold ${ea.hasPincode ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"}`}>
                      {ea.hasPincode ? "PIN OK" : "Missing PIN"}
                    </span>
                    <span className={`px-2 py-0.5 rounded font-semibold ${!ea.isGst || ea.hasGstin ? "bg-emerald-50 text-emerald-700" : "bg-rose-50 text-rose-700"}`}>
                      {ea.isGst ? (ea.hasGstin ? "GSTIN OK" : "Missing GSTIN") : "Non-GST"}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Activity className="h-4 w-4 text-[#4c3cce]" /> Runtime Environment Services Status
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
              {Object.entries(diagnostics.services).map(([svc, ok]) => (
                <div
                  key={svc}
                  className={`rounded-lg border px-3 py-2 flex items-center justify-between ${
                    ok ? "border-emerald-200 bg-emerald-50/50 text-emerald-900" : "border-amber-200 bg-amber-50/60 text-amber-900"
                  }`}
                >
                  <span className="font-mono font-semibold">{svc}</span>
                  <span className="font-bold">{ok ? "CONFIGURED" : "MISSING"}</span>
                </div>
              ))}
            </div>
            <div className="pt-2 flex justify-end">
              <button
                type="button"
                onClick={() => void onWorkspaceRefresh()}
                className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-100"
              >
                Reload Workspace State
              </button>
            </div>
          </div>
        </div>
      )}

      {/* 2B. Full Access Database Cleanup & Redo Manager (Delete Test Vouchers / Companies / Tenants) */}
      {diagnostics && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <Trash2 className="h-4 w-4 text-rose-600" /> Database Cleanup &amp; Redo Console
              </h3>
              <p className="text-xs text-slate-500">
                Inspect &amp; delete test tenants, linked companies, or vouchers directly from PostgreSQL while rebuilding.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 text-xs">
            {/* Companies & Tenants Cleanup */}
            <div className="space-y-2">
              <div className="font-bold text-slate-700 uppercase text-[11px]">
                Groups ({diagnostics.allTenants?.length ?? 0}) &amp; Companies ({diagnostics.entityAudit.length})
              </div>
              <div className="max-h-60 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                {(diagnostics.allTenants ?? []).map((t) => {
                  const isConfirming = pendingDelete?.id === t.id && pendingDelete.action === "delete_tenant";
                  return (
                    <div key={t.id} className="px-3 py-2 flex items-center justify-between gap-2 bg-slate-50/70">
                      <div className="truncate">
                        <span className="font-bold text-slate-900">Group: {t.name}</span>{" "}
                        <span className="font-mono text-slate-500">({t.code} • {t.base_currency})</span>
                      </div>
                      {isConfirming ? (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={confirmDevDelete}
                            className="rounded bg-rose-600 px-2 py-0.5 text-white font-bold hover:bg-rose-700"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingDelete(null)}
                            className="rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-700"
                          >
                            No
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setPendingDelete({ action: "delete_tenant", id: t.id, label: t.name })}
                          className="shrink-0 rounded border border-rose-200 bg-white px-2 py-0.5 text-rose-600 font-semibold hover:bg-rose-50"
                        >
                          Delete Group
                        </button>
                      )}
                    </div>
                  );
                })}
                {diagnostics.entityAudit.map((ea) => {
                  const isConfirming = pendingDelete?.id === ea.id && pendingDelete.action === "delete_entity";
                  return (
                    <div key={ea.id} className="px-3 py-2 flex items-center justify-between gap-2">
                      <div className="truncate">
                        <span className="font-semibold text-slate-800">{ea.name}</span>{" "}
                        <span className="font-mono text-slate-500">({ea.code} • {ea.primaryCurrency})</span>
                      </div>
                      {isConfirming ? (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={confirmDevDelete}
                            className="rounded bg-rose-600 px-2 py-0.5 text-white font-bold hover:bg-rose-700"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingDelete(null)}
                            className="rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-700"
                          >
                            No
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setPendingDelete({ action: "delete_entity", id: ea.id, label: ea.name })}
                          className="shrink-0 rounded border border-rose-200 px-2 py-0.5 text-rose-600 font-semibold hover:bg-rose-50"
                        >
                          Delete Co
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Vouchers Cleanup */}
            <div className="space-y-2">
              <div className="font-bold text-slate-700 uppercase text-[11px]">
                Recent Vouchers ({diagnostics.recentVouchers?.length ?? 0})
              </div>
              <div className="max-h-60 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                {(diagnostics.recentVouchers ?? []).map((v) => {
                  const isConfirming = pendingDelete?.id === v.id && pendingDelete.action === "delete_voucher";
                  return (
                    <div key={v.id} className="px-3 py-2 flex items-center justify-between gap-2">
                      <div className="truncate">
                        <span className="font-mono font-bold text-slate-900">{v.voucher_number}</span>{" "}
                        <span className="text-slate-600">({v.voucher_type}) • {v.party_name || "Cash"}</span>
                        <div className="text-[10px] text-slate-500 font-mono">
                          {formatDateDdMmYy(v.posting_date)} • ₹{Number(v.total_amount || 0).toLocaleString("en-IN")}
                        </div>
                      </div>
                      {isConfirming ? (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={confirmDevDelete}
                            className="rounded bg-rose-600 px-2 py-0.5 text-white font-bold hover:bg-rose-700"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingDelete(null)}
                            className="rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-700"
                          >
                            No
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setPendingDelete({ action: "delete_voucher", id: v.id, label: v.voucher_number })}
                          className="shrink-0 rounded border border-rose-200 px-2 py-0.5 text-rose-600 font-semibold hover:bg-rose-50"
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  );
                })}
                {(diagnostics.recentVouchers ?? []).length === 0 && (
                  <div className="px-3 py-4 text-center text-slate-500">No vouchers found.</div>
                )}
              </div>
            </div>

            {/* Workspace User Logins Cleanup (neon_auth.user) */}
            <div className="space-y-2">
              <div className="font-bold text-slate-700 uppercase text-[11px]">
                Workspace User Logins ({diagnostics.authUsers?.length ?? 0})
              </div>
              <div className="max-h-60 overflow-y-auto border border-slate-200 rounded-lg divide-y divide-slate-100">
                {(diagnostics.authUsers ?? []).map((u) => {
                  const isConfirming = pendingDelete?.id === u.id && pendingDelete.action === "delete_auth_user";
                  return (
                    <div key={u.id} className="px-3 py-2 flex items-center justify-between gap-2">
                      <div className="truncate">
                        <div className="font-mono font-bold text-slate-900 truncate">{u.email}</div>
                        <div className="text-[10px] text-slate-500">
                          {u.name || "User"}
                          {u.created_at ? ` • ${formatDateDdMmYy(u.created_at)}` : ""}
                        </div>
                      </div>
                      {isConfirming ? (
                        <div className="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={confirmDevDelete}
                            className="rounded bg-rose-600 px-2 py-0.5 text-white font-bold hover:bg-rose-700"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setPendingDelete(null)}
                            className="rounded border border-slate-300 bg-white px-2 py-0.5 text-slate-700"
                          >
                            No
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => setPendingDelete({ action: "delete_auth_user", id: u.id, label: u.email })}
                          className="shrink-0 rounded border border-rose-200 px-2 py-0.5 text-rose-600 font-semibold hover:bg-rose-50"
                        >
                          Delete Login
                        </button>
                      )}
                    </div>
                  );
                })}
                {(diagnostics.authUsers ?? []).length === 0 && (
                  <div className="px-3 py-4 text-center text-slate-500">No workspace logins found.</div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 3. System-Wide Redo & Refactor Queue */}
      <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900">System Refactoring &amp; Improvement Queue</h3>
            <p className="text-xs text-slate-500">
              Track modules being rebuilt or refined across Sales, Purchase, Stock Masters, GST/EWB, and Auth.
            </p>
          </div>
        </div>

        <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden text-xs">
          {refactorItems.map((item) => (
            <div key={item.id} className="px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-white">
              <div>
                <span className="inline-block font-mono font-bold text-[10px] px-1.5 py-0.5 rounded bg-indigo-50 text-[#4c3cce] mr-2">
                  {item.priority}
                </span>
                <strong className="text-slate-900">{item.module}:</strong>{" "}
                <span className="text-slate-600">{item.summary}</span>
              </div>
              <select
                value={item.status}
                onChange={(e) =>
                  setRefactorItems((prev) =>
                    prev.map((x) =>
                      x.id === item.id ? { ...x, status: e.target.value as RefactorItem["status"] } : x
                    )
                  )
                }
                className="rounded border border-slate-300 bg-white px-2 py-1 font-semibold text-slate-800"
              >
                <option value="Queued">Queued</option>
                <option value="Ready">In Progress</option>
                <option value="Done">Done</option>
              </select>
            </div>
          ))}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 text-xs">
          <input
            value={newTaskModule}
            onChange={(e) => setNewTaskModule(e.target.value)}
            placeholder="Module (e.g. Purchase Invoice / Reports)"
            className="sm:col-span-4 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-slate-900"
          />
          <input
            value={newTaskSummary}
            onChange={(e) => setNewTaskSummary(e.target.value)}
            placeholder="What improvement/redo is needed..."
            className="sm:col-span-6 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-slate-900"
          />
          <button
            type="button"
            onClick={() => {
              if (!newTaskModule.trim() || !newTaskSummary.trim()) return;
              setRefactorItems((p) => [
                ...p,
                {
                  id: `ref_${Date.now()}`,
                  module: newTaskModule.trim(),
                  priority: "P1",
                  summary: newTaskSummary.trim(),
                  status: "Queued",
                },
              ]);
              setNewTaskModule("");
              setNewTaskSummary("");
            }}
            className="sm:col-span-2 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white hover:bg-[#3f31b8] inline-flex items-center justify-center gap-1"
          >
            <Plus className="h-3.5 w-3.5" /> Add Note
          </button>
        </div>
      </div>

      {/* 4. Database-Backed Developer Credentials Manager */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <form onSubmit={handleRotateMyCredentials} className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-3 text-xs">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <KeyRound className="h-4 w-4 text-[#4c3cce]" /> Update My Developer ID &amp; Password (In Database)
          </h3>
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Developer ID</label>
            <input
              value={rotNewDevId}
              onChange={(e) => setRotNewDevId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono font-semibold text-slate-900"
            />
          </div>
          <div>
            <label className="block font-semibold text-slate-700 mb-1">Display Name</label>
            <input
              value={rotNewDisplayName}
              onChange={(e) => setRotNewDisplayName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900"
            />
          </div>
          <div>
            <label className="block font-semibold text-slate-700 mb-1">
              New Password (leave blank to keep current password)
            </label>
            <input
              type="password"
              value={rotNewPassword}
              onChange={(e) => setRotNewPassword(e.target.value)}
              placeholder="Minimum 8 characters"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-slate-900"
            />
          </div>
          <button
            type="submit"
            disabled={busy}
            className="rounded-lg bg-[#4c3cce] px-4 py-2 font-semibold text-white hover:bg-[#3f31b8]"
          >
            Save Credentials to PostgreSQL
          </button>
        </form>

        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-3 text-xs">
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <UserCheck className="h-4 w-4 text-[#4c3cce]" /> Registered Developer Accounts ({developers.length})
          </h3>
          <div className="space-y-2 max-h-44 overflow-y-auto">
            {developers.map((d) => (
              <div key={d.id} className="rounded-lg border border-slate-200 px-3 py-2 flex items-center justify-between gap-2">
                <div>
                  <div className="font-mono font-bold text-slate-900">{d.dev_id}</div>
                  <div className="text-[11px] text-slate-500">
                    {d.display_name} • {d.role}
                    {d.last_login_at ? ` • Last login: ${new Date(d.last_login_at).toLocaleString()}` : ""}
                  </div>
                </div>
                <button
                  type="button"
                  disabled={busy || d.id === developer?.id}
                  onClick={() => handleToggleDev(d.id, !d.is_active)}
                  className={`rounded px-2.5 py-1 font-semibold ${
                    d.id === developer?.id
                      ? "bg-indigo-50 text-[#4c3cce]"
                      : d.is_active
                        ? "bg-emerald-50 text-emerald-700 hover:bg-rose-50 hover:text-rose-700"
                        : "bg-slate-100 text-slate-600 hover:bg-emerald-50 hover:text-emerald-700"
                  }`}
                >
                  {d.id === developer?.id ? "Active Session" : d.is_active ? "Active" : "Disabled"}
                </button>
              </div>
            ))}
          </div>

          <form onSubmit={handleCreateDeveloper} className="pt-2 border-t border-slate-100 grid grid-cols-2 gap-2">
            <input
              required
              value={createDevId}
              onChange={(e) => setCreateDevId(e.target.value)}
              placeholder="New Dev ID"
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-slate-900"
            />
            <input
              value={createDisplayName}
              onChange={(e) => setCreateDisplayName(e.target.value)}
              placeholder="Display Name"
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
            />
            <input
              required
              type="password"
              value={createPassword}
              onChange={(e) => setCreatePassword(e.target.value)}
              placeholder="Password (8+ chars)"
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-slate-900"
            />
            <div className="flex gap-1">
              <select
                value={createRole}
                onChange={(e) => setCreateRole(e.target.value)}
                className="flex-1 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-slate-900"
              >
                <option value="DEVELOPER">DEVELOPER</option>
                <option value="LEAD_DEVELOPER">LEAD_DEVELOPER</option>
                <option value="AUDITOR">AUDITOR</option>
              </select>
              <button
                type="submit"
                disabled={busy}
                className="rounded-lg bg-slate-900 px-3 py-1.5 font-semibold text-white hover:bg-slate-800"
              >
                Add
              </button>
            </div>
          </form>
        </div>
      </div>
    </div>
  );
}
