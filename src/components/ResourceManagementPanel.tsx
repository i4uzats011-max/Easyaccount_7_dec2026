"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Briefcase,
  CalendarRange,
  Download,
  ExternalLink,
  Plus,
  RefreshCw,
  Trash2,
  Wrench,
} from "lucide-react";
import type { Entity } from "@/db/schema";
import {
  computeResourceSummary,
  emptyResourceHubStore,
  exportResourceAllocationsCsv,
  type ErpResourceItem,
  type ResourceCategory,
  type ResourceHubStore,
  type ResourceStatus,
} from "@/lib/resource-management";

type SubTab = "resources" | "allocations" | "analytics";

export function ResourceManagementPanel({
  tenantId,
  entities,
  selectedEntityId,
  onSelectEntityId,
  onStatus,
  onError,
}: {
  tenantId: string;
  entities: Entity[];
  selectedEntityId: string;
  onSelectEntityId: (id: string) => void;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}) {
  const currentEntity = useMemo(
    () => entities.find((e) => e.id === selectedEntityId) ?? entities[0] ?? null,
    [entities, selectedEntityId]
  );
  const entityId = currentEntity?.id || "";

  const [subTab, setSubTab] = useState<SubTab>("resources");
  const [store, setStore] = useState<ResourceHubStore>(emptyResourceHubStore);
  const [busy, setBusy] = useState(false);

  // Add resource form
  const [rCode, setRCode] = useState("");
  const [rName, setRName] = useState("");
  const [rCat, setRCat] = useState<ResourceCategory>("MACHINERY");
  const [rDept, setRDept] = useState("Operations");
  const [rLoc, setRLoc] = useState("");
  const [rCustodian, setRCustodian] = useState("");
  const [rRate, setRRate] = useState("");
  const [rUnit, setRUnit] = useState("HRS");
  const [rStatus, setRStatus] = useState<ResourceStatus>("AVAILABLE");
  const [rMaintDate, setRMaintDate] = useState("");

  // Allocation form
  const [aResId, setAResId] = useState("");
  const [aProj, setAProj] = useState("");
  const [aAssigned, setAAssigned] = useState("");
  const [aStart, setAStart] = useState(() =>
    new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
  );
  const [aEnd, setAEnd] = useState(() =>
    new Date(Date.now() + 330 * 60_000 + 7 * 86400000).toISOString().slice(0, 10)
  );
  const [aUnits, setAUnits] = useState("8");
  const [aRate, setARate] = useState("");

  const load = useCallback(async () => {
    if (!tenantId || !entityId) return;
    setBusy(true);
    setStore(emptyResourceHubStore());
    try {
      const res = await fetch(
        `/api/resources/hub?tenantId=${encodeURIComponent(tenantId)}&entityId=${encodeURIComponent(entityId)}`,
        { cache: "no-store" }
      );
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Failed to load resources");
      setStore(j.store ?? emptyResourceHubStore());
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load resources");
    } finally {
      setBusy(false);
    }
  }, [tenantId, entityId, onError]);

  useEffect(() => {
    const t = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(t);
  }, [load]);

  const summary = useMemo(() => computeResourceSummary(store), [store]);

  async function mutate(payload: Record<string, unknown>, okMsg: string) {
    if (!tenantId || !entityId) return false;
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/resources/hub", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId, entityId, ...payload }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Save failed");
      if (j.store) setStore(j.store);
      onStatus(okMsg);
      return true;
    } catch (err) {
      onError(err instanceof Error ? err.message : "Save failed");
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function handleAddResource(e: React.FormEvent) {
    e.preventDefault();
    if (!rCode.trim() || !rName.trim()) return;
    const ok = await mutate(
      {
        action: "UPSERT_RESOURCE",
        resource: {
          code: rCode.trim().toUpperCase(),
          name: rName.trim(),
          category: rCat,
          department: rDept.trim() || "Operations",
          location: rLoc.trim(),
          custodian: rCustodian.trim(),
          unitLabel: rUnit.trim() || "HRS",
          hourlyRateInr: Number(rRate) || 0,
          status: rStatus,
          nextMaintenanceDate: rMaintDate,
        },
      },
      `Saved resource ${rName.trim()} (${rCode.trim().toUpperCase()}) ✓`
    );
    if (ok) {
      setRCode("");
      setRName("");
      setRRate("");
      setRLoc("");
      setRCustodian("");
      setRMaintDate("");
    }
  }

  async function handleAddAllocation(e: React.FormEvent) {
    e.preventDefault();
    if (!aResId || !aProj.trim()) return;
    if (aEnd < aStart) {
      onError("End date must be on or after start date.");
      return;
    }
    const chosen = store.resources.find((r) => r.id === aResId);
    const rate = aRate !== "" ? Number(aRate) || 0 : Number(chosen?.hourlyRateInr || 0);
    const ok = await mutate(
      {
        action: "UPSERT_ALLOCATION",
        allocation: {
          resourceId: aResId,
          projectOrCostCenter: aProj.trim(),
          assignedTo: aAssigned.trim(),
          startDate: aStart,
          endDate: aEnd,
          allocatedUnits: Number(aUnits) || 1,
          rateInr: rate,
          status: "ACTIVE",
        },
      },
      `Allocated ${chosen?.code || "resource"} to ${aProj.trim()} ✓`
    );
    if (ok) {
      setAProj("");
      setAAssigned("");
      setARate("");
    }
  }

  function handleExportCsv() {
    const csv = exportResourceAllocationsCsv(store);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `Resource_Allocations_${currentEntity?.company_code || "ERP"}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onStatus("Exported Resource Allocations CSV ✓");
  }

  const resNameById = useMemo(() => {
    const m = new Map<string, ErpResourceItem>();
    store.resources.forEach((r) => m.set(r.id, r));
    return m;
  }, [store.resources]);

  return (
    <div className="space-y-4 text-xs pb-20">
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Briefcase className="h-4 w-4 text-[#4c3cce] shrink-0" />
            ERP Resource Management — Assets, Equipment, Allocations &amp; Costing
          </h2>
          <p className="text-[11px] text-slate-500">
            Track machines, vehicles, facilities, IT assets &amp; manpower capacity across projects/cost centers (Postgres persisted).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={entityId}
            onChange={(e) => onSelectEntityId(e.target.value)}
            className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold"
          >
            {entities.map((e) => (
              <option key={e.id} value={e.id}>
                {e.company_code} — {e.name}
              </option>
            ))}
          </select>
          <a
            href={`/?tab=resources&entityId=${encodeURIComponent(entityId || "ALL")}`}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
          >
            Open in New Tab <ExternalLink className="h-3 w-3" />
          </a>
          <button
            type="button"
            disabled={busy}
            onClick={() => void load()}
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 font-semibold text-[#4c3cce]"
          >
            <RefreshCw className={`h-3 w-3 ${busy ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>
      </div>

      {/* Live KPI Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
          <div className="text-[10px] font-bold uppercase text-slate-500">Active Resources</div>
          <div className="text-lg sm:text-xl font-extrabold font-mono text-slate-900 mt-1 tabular-nums">{summary.totalResources}</div>
          <div className="text-[10px] text-slate-500">{summary.availableCount} Available • {summary.inUseCount} In Use</div>
        </div>
        <div className="min-w-0 overflow-hidden rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 shadow-sm">
          <div className="text-[10px] font-bold uppercase text-[#4c3cce]">Utilisation Rate</div>
          <div className="text-lg sm:text-xl font-extrabold font-mono text-[#4c3cce] mt-1 tabular-nums">{summary.utilisationPct}%</div>
          <div className="text-[10px] text-indigo-700">{summary.activeAllocationsCount} Active Allocations</div>
        </div>
        <div className="min-w-0 overflow-hidden rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 shadow-sm">
          <div className="text-[10px] font-bold uppercase text-emerald-700">Allocated Budget</div>
          <div className="text-base sm:text-xl font-extrabold font-mono text-emerald-800 mt-1 tabular-nums break-words">
            ₹{summary.totalAllocatedBudget.toLocaleString("en-IN")}
          </div>
          <div className="text-[10px] text-emerald-700">Planned + Active Cost</div>
        </div>
        <div className={`min-w-0 overflow-hidden rounded-xl border p-3.5 shadow-sm ${summary.overdueMaintenanceCount > 0 || summary.conflicts.length > 0 ? "border-rose-300 bg-rose-50" : "border-slate-200 bg-white"}`}>
          <div className="text-[10px] font-bold uppercase text-rose-700">Alerts &amp; Conflicts</div>
          <div className="text-lg sm:text-xl font-extrabold font-mono text-rose-800 mt-1 tabular-nums">
            {summary.overdueMaintenanceCount + summary.conflicts.length}
          </div>
          <div className="text-[10px] text-slate-600">{summary.overdueMaintenanceCount} Maint. • {summary.conflicts.length} Overlaps</div>
        </div>
      </div>

      {/* Sub-Tabs */}
      <div className="flex flex-wrap gap-2">
        {(
          [
            ["resources", "Resource Registry", Wrench],
            ["allocations", "Project Allocations & Schedule", CalendarRange],
            ["analytics", "Utilisation & Costing Summary", Briefcase],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setSubTab(id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 font-semibold border transition ${
              subTab === id
                ? "bg-[#4c3cce] border-[#4c3cce] text-white shadow-sm"
                : "bg-white border-slate-200 text-slate-700 hover:bg-indigo-50"
            }`}
          >
            <Icon className="h-3.5 w-3.5" /> {label}
          </button>
        ))}
      </div>

      {subTab === "resources" && (
        <div className="space-y-4">
          <form onSubmit={handleAddResource} className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
            <div className="font-bold text-slate-900 flex items-center gap-1.5">
              <Plus className="h-3.5 w-3.5 text-[#4c3cce]" /> Register New Resource / Asset
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5">
              <input required value={rCode} onChange={(e) => setRCode(e.target.value.toUpperCase())} placeholder="Code (e.g. MCH-01)" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono uppercase" />
              <input required value={rName} onChange={(e) => setRName(e.target.value)} placeholder="Resource / Machine / Vehicle Name" className="sm:col-span-2 rounded-lg border border-slate-300 px-2.5 py-1.5" />
              <select value={rCat} onChange={(e) => setRCat(e.target.value as ResourceCategory)} className="rounded-lg border border-slate-300 px-2.5 py-1.5">
                <option value="MACHINERY">Machinery / Plant</option>
                <option value="VEHICLE">Vehicle / Fleet</option>
                <option value="IT_EQUIPMENT">IT / Equipment</option>
                <option value="FACILITY">Facility / Godown</option>
                <option value="TOOLING">Tooling / Mould</option>
                <option value="MANPOWER">Manpower / Crew</option>
              </select>
              <select value={rStatus} onChange={(e) => setRStatus(e.target.value as ResourceStatus)} className="rounded-lg border border-slate-300 px-2.5 py-1.5">
                <option value="AVAILABLE">Available</option>
                <option value="IN_USE">In Use</option>
                <option value="MAINTENANCE">Maintenance</option>
                <option value="RETIRED">Retired</option>
              </select>
              <input value={rDept} onChange={(e) => setRDept(e.target.value)} placeholder="Department / Cost Center" className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
              <input value={rLoc} onChange={(e) => setRLoc(e.target.value)} placeholder="Site / Location" className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
              <input value={rCustodian} onChange={(e) => setRCustodian(e.target.value)} placeholder="Custodian / Operator" className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
              <div className="flex gap-1.5">
                <input type="number" min="0" value={rRate} onChange={(e) => setRRate(e.target.value)} placeholder="Rate ₹" className="w-2/3 rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
                <input value={rUnit} onChange={(e) => setRUnit(e.target.value.toUpperCase())} placeholder="HRS" className="w-1/3 rounded-lg border border-slate-300 px-2 py-1.5 font-mono uppercase" />
              </div>
              <input type="date" value={rMaintDate} onChange={(e) => setRMaintDate(e.target.value)} title="Next Maintenance Due Date" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
            </div>
            <div className="flex justify-end">
              <button type="submit" disabled={busy} className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50">
                Save Resource
              </button>
            </div>
          </form>

          <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-x-auto">
            <table className="w-full text-left">
              <thead className="bg-slate-50 text-[10px] uppercase text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2.5">Code</th>
                  <th className="px-3 py-2.5">Resource</th>
                  <th className="px-3 py-2.5">Category</th>
                  <th className="px-3 py-2.5">Dept / Site</th>
                  <th className="px-3 py-2.5 text-right">Rate</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5">Next Maint.</th>
                  <th className="px-3 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {store.resources.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                      No resources registered yet. Add machines, vehicles, facilities, or crew above.
                    </td>
                  </tr>
                ) : (
                  store.resources.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="px-3 py-2 font-mono font-bold text-[#4c3cce] whitespace-nowrap">{r.code}</td>
                      <td className="px-3 py-2 font-semibold text-slate-900">
                        {r.name}
                        {r.custodian && <div className="text-[10px] font-normal text-slate-500">Custodian: {r.custodian}</div>}
                      </td>
                      <td className="px-3 py-2">{r.category.replace("_", " ")}</td>
                      <td className="px-3 py-2">{r.department}{r.location ? ` • ${r.location}` : ""}</td>
                      <td className="px-3 py-2 text-right font-mono">₹{Number(r.hourlyRateInr || 0).toLocaleString("en-IN")}/{r.unitLabel}</td>
                      <td className="px-3 py-2">
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          r.status === "AVAILABLE" ? "bg-emerald-100 text-emerald-800"
                            : r.status === "IN_USE" ? "bg-indigo-100 text-[#4c3cce]"
                              : r.status === "MAINTENANCE" ? "bg-amber-100 text-amber-900"
                                : "bg-slate-200 text-slate-700"
                        }`}>
                          {r.status.replace("_", " ")}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-mono text-[11px]">{r.nextMaintenanceDate || "—"}</td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          onClick={() => {
                            if (typeof window !== "undefined" && !window.confirm(`Delete resource ${r.code} and all its allocations?`)) return;
                            void mutate({ action: "DELETE_RESOURCE", id: r.id }, `Deleted ${r.code}`);
                          }}
                          className="text-rose-600 hover:text-rose-800 p-1"
                          title="Delete resource"
                          aria-label={`Delete ${r.code}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {subTab === "allocations" && (
        <div className="space-y-4">
          {summary.conflicts.length > 0 && (
            <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 flex items-start gap-2 text-amber-950">
              <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
              <div className="space-y-1">
                <div className="font-bold">Scheduling Overlaps Detected ({summary.conflicts.length})</div>
                {summary.conflicts.slice(0, 5).map((c, idx) => (
                  <div key={idx} className="text-[11px]">
                    <b>{resNameById.get(c.resourceId)?.code || c.resourceId}</b>: &ldquo;{c.firstProject}&rdquo; overlaps &ldquo;{c.secondProject}&rdquo; ({c.overlapRange})
                  </div>
                ))}
              </div>
            </div>
          )}

          <form onSubmit={handleAddAllocation} className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-slate-900">Allocate Resource to Project / Cost Center</span>
              <button type="button" onClick={handleExportCsv} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50">
                <Download className="h-3 w-3" /> Export Allocations CSV
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <select required value={aResId} onChange={(e) => setAResId(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-1.5">
                <option value="">Select Resource...</option>
                {store.resources.filter((r) => r.status !== "RETIRED").map((r) => (
                  <option key={r.id} value={r.id}>{r.code} — {r.name} (₹{r.hourlyRateInr}/{r.unitLabel})</option>
                ))}
              </select>
              <input required value={aProj} onChange={(e) => setAProj(e.target.value)} placeholder="Project / Order / Cost Center" className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
              <input value={aAssigned} onChange={(e) => setAAssigned(e.target.value)} placeholder="Operator / Team Lead" className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
              <div className="flex gap-1.5">
                <input type="number" step="0.5" min="0.5" value={aUnits} onChange={(e) => setAUnits(e.target.value)} placeholder="Units" className="w-1/2 rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
                <input type="number" min="0" value={aRate} onChange={(e) => setARate(e.target.value)} placeholder="Rate ₹ (auto)" className="w-1/2 rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
              </div>
              <input required type="date" value={aStart} onChange={(e) => { const v = e.target.value; setAStart(v); if (aEnd < v) setAEnd(v); }} className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <input required type="date" min={aStart} value={aEnd} onChange={(e) => setAEnd(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <button type="submit" disabled={busy || store.resources.length === 0} className="sm:col-span-2 rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50">
                Save Allocation
              </button>
            </div>
          </form>

          <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-x-auto">
            <table className="w-full text-left">
              <thead className="bg-slate-50 text-[10px] uppercase text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-3 py-2.5">Resource</th>
                  <th className="px-3 py-2.5">Project / Cost Center</th>
                  <th className="px-3 py-2.5">Window</th>
                  <th className="px-3 py-2.5 text-right">Units × Rate</th>
                  <th className="px-3 py-2.5 text-right">Est. Cost</th>
                  <th className="px-3 py-2.5">Status</th>
                  <th className="px-3 py-2.5 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {store.allocations.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-8 text-center text-slate-400">No allocations scheduled yet.</td>
                  </tr>
                ) : (
                  store.allocations.map((a) => {
                    const r = resNameById.get(a.resourceId);
                    return (
                      <tr key={a.id} className="hover:bg-slate-50">
                        <td className="px-3 py-2 font-semibold">{r ? `${r.code} — ${r.name}` : a.resourceId}</td>
                        <td className="px-3 py-2">{a.projectOrCostCenter}{a.assignedTo ? <div className="text-[10px] text-slate-500">{a.assignedTo}</div> : null}</td>
                        <td className="px-3 py-2 font-mono text-[11px] whitespace-nowrap">{a.startDate} → {a.endDate}</td>
                        <td className="px-3 py-2 text-right font-mono">{a.allocatedUnits} × ₹{Number(a.rateInr || 0).toLocaleString("en-IN")}</td>
                        <td className="px-3 py-2 text-right font-mono font-bold text-[#4c3cce]">₹{Number(a.totalEstimatedCost || 0).toLocaleString("en-IN")}</td>
                        <td className="px-3 py-2"><span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-[#4c3cce]">{a.status}</span></td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            onClick={() => {
                              if (typeof window !== "undefined" && !window.confirm(`Delete allocation for "${a.projectOrCostCenter}"?`)) return;
                              void mutate({ action: "DELETE_ALLOCATION", id: a.id }, "Deleted allocation");
                            }}
                            className="text-rose-600 hover:text-rose-800 p-1" title="Delete allocation" aria-label={`Delete allocation ${a.projectOrCostCenter}`}>
                            <Trash2 className="h-3.5 w-3.5" />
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
      )}

      {subTab === "analytics" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold text-slate-900">Category-Wise Utilisation &amp; Costing Breakdown</h3>
            <button type="button" onClick={handleExportCsv} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-[11px] font-semibold">
              <Download className="h-3 w-3" /> Export CSV
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {Object.entries(summary.byCategory).length === 0 ? (
              <div className="text-slate-400 col-span-full py-6 text-center">Add resources to populate utilisation analytics.</div>
            ) : (
              Object.entries(summary.byCategory).map(([cat, info]) => {
                const pct = info.count > 0 ? Math.round((info.inUse / info.count) * 100) : 0;
                return (
                  <div key={cat} className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5">
                    <div className="flex items-center justify-between font-bold text-slate-900">
                      <span>{cat.replace("_", " ")}</span>
                      <span className="font-mono text-[#4c3cce]">{pct}% used</span>
                    </div>
                    <div className="h-2 rounded-full bg-slate-200 overflow-hidden">
                      <div className="h-full bg-[#4c3cce]" style={{ width: `${pct}%` }} />
                    </div>
                    <div className="flex justify-between text-[11px] text-slate-600 font-mono">
                      <span>{info.inUse}/{info.count} Active</span>
                      <span>Budget ₹{info.budget.toLocaleString("en-IN")}</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
