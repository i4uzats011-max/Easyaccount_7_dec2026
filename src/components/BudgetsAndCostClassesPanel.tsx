"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AlertTriangle, Calculator, Download, Layers, Plus, Target, Trash2 } from "lucide-react";
import type { Entity } from "@/db/schema";
import { csvSafeCell } from "@/lib/csv-safe";

interface BudgetRow {
  id: string;
  entity_id: string | null;
  name: string;
  from_date: string;
  to_date: string;
  target_type: "GROUP" | "LEDGER";
  target_name: string;
  budgetAmountNum: number;
  actualAmount: number;
  varianceAmount: number;
  utilizationPct: number;
  alert_threshold_pct: string;
  status: "ON_TRACK" | "NEAR_LIMIT" | "EXCEEDED";
}

interface CostCatRow {
  id: string;
  name: string;
  allocate_revenue: boolean;
  allocate_non_revenue: boolean;
}

interface CostCenterRow {
  id: string;
  entity_id: string;
  code: string;
  name: string;
  department: string;
}

interface CostClassRow {
  id: string;
  class_name: string;
  category_name: string;
  allocations: Array<{ costCenterId?: string; costCenterName: string; pct: number }>;
}

function fmt(n: number) {
  return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function getDefaultIndianFy() {
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
  const sy = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return {
    label: `FY ${String(sy).slice(-2)}-${String(sy + 1).slice(-2)}`,
    from: `${sy}-04-01`,
    to: `${sy + 1}-03-31`,
  };
}

export function BudgetsAndCostClassesPanel({
  tenantId,
  entities,
  selectedEntityId,
}: {
  tenantId: string;
  entities: Entity[];
  selectedEntityId?: string;
}) {
  const [tab, setTab] = useState<"budgets" | "cost_classes">("budgets");
  const [budgets, setBudgets] = useState<BudgetRow[]>([]);
  const [categories, setCategories] = useState<CostCatRow[]>([]);
  const [centers, setCenters] = useState<CostCenterRow[]>([]);
  const [classes, setClasses] = useState<CostClassRow[]>([]);
  const [groupNames, setGroupNames] = useState<string[]>([]);
  const [ledgerNames, setLedgerNames] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);

  // Budget form
  const [defaultFy] = useState(getDefaultIndianFy);
  const [bName, setBName] = useState(() => `Indirect Expenses ${defaultFy.label}`);
  const [bEntityId, setBEntityId] = useState<string>(
    selectedEntityId && selectedEntityId !== "ALL" ? selectedEntityId : ""
  );
  const [bFrom, setBFrom] = useState(() => defaultFy.from);
  const [bTo, setBTo] = useState(() => defaultFy.to);
  const [bTargetType, setBTargetType] = useState<"GROUP" | "LEDGER">("GROUP");
  const [bTargetName, setBTargetName] = useState("Indirect Expenses");
  const [bAmt, setBAmt] = useState("500000");
  const [bThreshold, setBThreshold] = useState("90");

  // Cost Category form
  const [catName, setCatName] = useState("");
  const [catRev, setCatRev] = useState(true);
  const [catNonRev, setCatNonRev] = useState(false);

  // Cost Center form
  const [ccEntityId, setCcEntityId] = useState(
    selectedEntityId && selectedEntityId !== "ALL" ? selectedEntityId : entities[0]?.id ?? ""
  );
  const [ccCode, setCcCode] = useState("");
  const [ccName, setCcName] = useState("");
  const [ccDept, setCcDept] = useState("Operations");

  // Cost Center Class form
  const [clsName, setClsName] = useState("");
  const [clsCat, setClsCat] = useState("Primary Cost Category");
  const [allocRows, setAllocRows] = useState<Array<{ costCenterName: string; pct: string }>>([
    { costCenterName: "Sales Team", pct: "60" },
    { costCenterName: "Admin & HQ", pct: "40" },
  ]);
  const [previewAmt, setPreviewAmt] = useState("100000");

  const loadSeqRef = useRef(0);

  const loadAll = useCallback(async () => {
    if (!tenantId) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setErr(null);
    try {
      const qs = new URLSearchParams({ tenantId });
      if (selectedEntityId && selectedEntityId !== "ALL") qs.set("entityId", selectedEntityId);
      const res = await fetch(`/api/accounting/budgets-cost-classes?${qs.toString()}`, { cache: "no-store" });
      const json = await res.json().catch(() => ({}));
      if (seq !== loadSeqRef.current) return;
      if (!res.ok) throw new Error(json.error || "Failed to load budgets & cost classes");
      setBudgets((json.budgets as BudgetRow[]) ?? []);
      setCategories((json.costCategories as CostCatRow[]) ?? []);
      setCenters((json.costCenters as CostCenterRow[]) ?? []);
      setClasses((json.costCenterClasses as CostClassRow[]) ?? []);
      setGroupNames((json.groupNames as string[]) ?? []);
      setLedgerNames((json.ledgerNames as string[]) ?? []);
    } catch (e) {
      if (seq === loadSeqRef.current) setErr(e instanceof Error ? e.message : "Load error");
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [tenantId, selectedEntityId]);

  useEffect(() => {
    const t = setTimeout(() => {
      setBudgets([]);
      void loadAll();
    }, 0);
    return () => clearTimeout(t);
  }, [loadAll]);

  async function postJson(payload: Record<string, unknown>, okMsg: string) {
    setErr(null);
    setMsg(null);
    try {
      const res = await fetch("/api/accounting/budgets-cost-classes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId, ...payload }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErr(typeof json.error === "string" ? json.error : "Action failed — verify fields.");
        return false;
      }
      setMsg(okMsg);
      await loadAll();
      return true;
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Network error — please try again.");
      return false;
    }
  }

  async function removeItem(kind: "budget" | "category" | "class", id: string) {
    if (!window.confirm(`Delete this ${kind}? This action cannot be undone.`)) return;
    setErr(null);
    setMsg(null);
    try {
      const res = await fetch(
        `/api/accounting/budgets-cost-classes?tenantId=${encodeURIComponent(tenantId)}&kind=${kind}&id=${encodeURIComponent(id)}`,
        { method: "DELETE" }
      );
      if (!res.ok) {
        const j = await res.json().catch(() => ({}));
        setErr(typeof j.error === "string" && j.error ? j.error : "Delete failed (permission required).");
        return;
      }
      setMsg("Deleted cleanly.");
      await loadAll();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Delete network error");
    }
  }

  const pctSum = allocRows.reduce((s, r) => {
    const v = Number(r.pct || 0);
    return s + (Number.isFinite(v) && v >= 0 ? v : 0);
  }, 0);
  const hasInvalidAlloc = allocRows.some((r) => {
    const v = Number(r.pct || 0);
    return !Number.isFinite(v) || v < 0;
  });
  const pctValid = !hasInvalidAlloc && Math.abs(pctSum - 100) <= 0.01;

  return (
    <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden text-xs">
      <div className="bg-[#1c1f2e] text-white px-5 py-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-sm font-bold flex items-center gap-2">
            <Target className="h-4 w-4 text-emerald-300" />
            Budget Control &amp; Cost Center Auto-Allocation Classes
          </h2>
          <p className="text-[10px] text-slate-300">
            Track live Actual vs Budget Variance % (per company or consolidated) and automate Cost Center splits summing to 100%.
          </p>
        </div>
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={() => setTab("budgets")}
            className={`rounded-lg px-3 py-1.5 font-semibold ${tab === "budgets" ? "bg-[#4c3cce] text-white" : "bg-slate-800 text-slate-200"}`}
          >
            <Target className="h-3.5 w-3.5 inline mr-1" /> Budgets &amp; Variance ({budgets.length})
          </button>
          <button
            type="button"
            onClick={() => setTab("cost_classes")}
            className={`rounded-lg px-3 py-1.5 font-semibold ${tab === "cost_classes" ? "bg-[#4c3cce] text-white" : "bg-slate-800 text-slate-200"}`}
          >
            <Layers className="h-3.5 w-3.5 inline mr-1" /> Cost Categories &amp; Classes ({classes.length})
          </button>
        </div>
      </div>

      <div className="p-4 space-y-4">
        {msg && <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-1.5 text-emerald-800">{msg}</div>}
        {err && <div className="rounded-lg bg-rose-50 border border-rose-200 px-3 py-1.5 text-rose-800">{err}</div>}

        {tab === "budgets" && (
          <div className="space-y-4">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                await postJson(
                  {
                    action: "create_budget",
                    entityId: bEntityId || null,
                    name: bName,
                    fromDate: bFrom,
                    toDate: bTo,
                    targetType: bTargetType,
                    targetName: bTargetName,
                    budgetAmount: Number(bAmt || 0),
                    alertThresholdPct: Number(bThreshold || 90),
                  },
                  `Budget "${bName}" created.`
                );
              }}
              className="grid grid-cols-1 sm:grid-cols-4 gap-2.5 rounded-xl border border-indigo-200 bg-indigo-50/40 p-3"
            >
              <input required value={bName} onChange={(e) => setBName(e.target.value)} placeholder="Budget Name" className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold" />
              <select value={bEntityId} onChange={(e) => setBEntityId(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                <option value="">Consolidated (All Companies)</option>
                {entities.map((ent) => (
                  <option key={ent.id} value={ent.id}>[{ent.company_code}] {ent.name}</option>
                ))}
              </select>
              <select value={bTargetType} onChange={(e) => setBTargetType(e.target.value as "GROUP" | "LEDGER")} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                <option value="GROUP">On Account Group</option>
                <option value="LEDGER">On Specific Ledger</option>
              </select>
              <input
                required
                list={bTargetType === "GROUP" ? "budget-group-list" : "budget-ledger-list"}
                value={bTargetName}
                onChange={(e) => setBTargetName(e.target.value)}
                placeholder={bTargetType === "GROUP" ? "e.g. Indirect Expenses" : "Ledger name"}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
              />
              <datalist id="budget-group-list">{groupNames.map((g) => <option key={g} value={g} />)}</datalist>
              <datalist id="budget-ledger-list">{ledgerNames.map((l) => <option key={l} value={l} />)}</datalist>
              <input type="date" value={bFrom} onChange={(e) => setBFrom(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
              <input type="date" value={bTo} onChange={(e) => setBTo(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
              <input required type="number" step="0.01" min="1" value={bAmt} onChange={(e) => setBAmt(e.target.value)} placeholder="Budget ₹" className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
              <div className="flex gap-1.5">
                <input type="number" min="10" max="200" value={bThreshold} onChange={(e) => setBThreshold(e.target.value)} title="Alert Threshold %" className="w-20 rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono" />
                <button type="submit" className="flex-1 rounded-lg bg-[#4c3cce] text-white font-semibold hover:bg-[#3f31b8] px-3 py-1.5">
                  <Plus className="h-3.5 w-3.5 inline mr-0.5" /> Add Budget
                </button>
              </div>
            </form>

            <div className="flex items-center justify-end">
              <button
                type="button"
                disabled={budgets.length === 0}
                onClick={() => {
                  const hdr = ["Budget Name", "From", "To", "Target Type", "Target", "Scope", "Budget (INR)", "Actual (INR)", "Variance (INR)", "Utilization %", "Status"].map(csvSafeCell).join(",");
                  const rows = budgets.map((b) => {
                    const ent = entities.find((e) => e.id === b.entity_id);
                    return [b.name, b.from_date, b.to_date, b.target_type, b.target_name, ent ? ent.name : "All Consolidated", b.budgetAmountNum.toFixed(2), b.actualAmount.toFixed(2), b.varianceAmount.toFixed(2), b.utilizationPct.toFixed(1), b.status].map(csvSafeCell).join(",");
                  });
                  const blob = new Blob([[hdr, ...rows].join("\n")], { type: "text/csv;charset=utf-8" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  const istDate = new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10);
                  a.download = `Budgets_Variance_${istDate}.csv`;
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  setTimeout(() => URL.revokeObjectURL(url), 1000);
                  setMsg(`Exported ${budgets.length} budgets CSV ✓`);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 disabled:opacity-40"
              >
                <Download className="h-3.5 w-3.5" /> Export CSV
              </button>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-[11px]">
                <thead className="bg-slate-100 border-b text-slate-700 font-bold">
                  <tr>
                    <th className="py-2 px-3 text-left">Budget / Period</th>
                    <th className="py-2 px-2 text-left">Scope / Target</th>
                    <th className="py-2 px-2 text-right">Budget ₹</th>
                    <th className="py-2 px-2 text-right">Actual ₹</th>
                    <th className="py-2 px-2 text-right">Variance ₹</th>
                    <th className="py-2 px-2 text-left w-40">Utilization</th>
                    <th className="py-2 px-3 text-right">Status / Del</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono">
                  {budgets.map((b) => {
                    const barColor =
                      b.status === "EXCEEDED" ? "bg-rose-500" : b.status === "NEAR_LIMIT" ? "bg-amber-500" : "bg-emerald-500";
                    const ent = entities.find((e) => e.id === b.entity_id);
                    return (
                      <tr key={b.id} className="hover:bg-slate-50">
                        <td className="py-2 px-3 font-sans">
                          <div className="font-bold text-slate-900">{b.name}</div>
                          <div className="text-[10px] font-mono text-slate-500">{b.from_date} → {b.to_date}</div>
                        </td>
                        <td className="py-2 px-2 font-sans">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold mr-1">{b.target_type}</span>
                          {b.target_name}
                          <div className="text-[10px] text-slate-500">{ent ? `[${ent.company_code}] ${ent.name}` : "All Consolidated"}</div>
                        </td>
                        <td className="py-2 px-2 text-right">₹{fmt(b.budgetAmountNum)}</td>
                        <td className="py-2 px-2 text-right font-bold">₹{fmt(b.actualAmount)}</td>
                        <td className={`py-2 px-2 text-right font-bold ${b.varianceAmount < 0 ? "text-rose-700" : "text-emerald-700"}`}>
                          ₹{fmt(b.varianceAmount)}
                        </td>
                        <td className="py-2 px-2">
                          <div className="h-2 rounded-full bg-slate-200 overflow-hidden">
                            <div className={`h-full ${barColor}`} style={{ width: `${Math.min(100, b.utilizationPct)}%` }} />
                          </div>
                          <div className="text-[10px] mt-0.5">{b.utilizationPct}% (alert ≥{b.alert_threshold_pct}%)</div>
                        </td>
                        <td className="py-2 px-3 text-right whitespace-nowrap space-x-1.5">
                          <span className={`rounded-full px-2 py-0.5 text-[10px] font-sans font-bold ${
                            b.status === "EXCEEDED"
                              ? "bg-rose-100 text-rose-800"
                              : b.status === "NEAR_LIMIT"
                                ? "bg-amber-100 text-amber-800"
                                : "bg-emerald-100 text-emerald-800"
                          }`}>
                            {b.status === "EXCEEDED" && <AlertTriangle className="h-3 w-3 inline mr-0.5" />}
                            {b.status}
                          </span>
                          <button type="button" onClick={() => void removeItem("budget", b.id)} className="rounded border border-rose-200 px-1.5 py-0.5 text-rose-600 hover:bg-rose-50">
                            <Trash2 className="h-3 w-3 inline" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {budgets.length === 0 && (
                    <tr><td colSpan={7} className="py-6 text-center text-slate-400 font-sans">{loading ? "Loading budgets..." : "No budgets configured yet. Add one above to monitor live Actual vs Budget variance %."}</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === "cost_classes" && (
          <div className="space-y-4">
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
              {/* Cost Categories */}
              <div className="rounded-xl border border-slate-200 p-3 space-y-2.5">
                <div className="font-bold text-slate-800">1. Cost Categories (e.g. Branch, Project, Department)</div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    const ok = await postJson(
                      { action: "create_cost_category", name: catName, allocateRevenue: catRev, allocateNonRevenue: catNonRev },
                      `Cost Category "${catName}" added.`
                    );
                    if (ok) setCatName("");
                  }}
                  className="flex flex-wrap gap-2 items-center"
                >
                  <input required value={catName} onChange={(e) => setCatName(e.target.value)} placeholder="Category Name" className="flex-1 min-w-[140px] rounded-lg border border-slate-300 px-2.5 py-1.5" />
                  <label className="inline-flex items-center gap-1"><input type="checkbox" checked={catRev} onChange={(e) => setCatRev(e.target.checked)} /> Rev</label>
                  <label className="inline-flex items-center gap-1"><input type="checkbox" checked={catNonRev} onChange={(e) => setCatNonRev(e.target.checked)} /> Non-Rev</label>
                  <button type="submit" className="rounded-lg bg-[#4c3cce] text-white px-3 py-1.5 font-semibold">Add</button>
                </form>
                <div className="flex flex-wrap gap-1.5">
                  {categories.map((c) => (
                    <span key={c.id} className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 border border-slate-200 px-2.5 py-1 text-[11px] font-semibold">
                      {c.name}
                      <span className="text-[9px] text-slate-500">{c.allocate_revenue ? "Rev" : ""}{c.allocate_non_revenue ? "/NonRev" : ""}</span>
                      <button type="button" onClick={() => void removeItem("category", c.id)} className="text-rose-500 hover:text-rose-700">×</button>
                    </span>
                  ))}
                  {categories.length === 0 && <span className="text-[11px] text-slate-400">Default: Primary Cost Category</span>}
                </div>
              </div>

              {/* Cost Centers */}
              <div className="rounded-xl border border-slate-200 p-3 space-y-2.5">
                <div className="font-bold text-slate-800">2. Cost Centers ({centers.length})</div>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (!ccEntityId) return;
                    const ok = await postJson(
                      { action: "create_cost_center", entityId: ccEntityId, code: ccCode, name: ccName, department: ccDept },
                      `Cost Center "${ccName}" added.`
                    );
                    if (ok) { setCcCode(""); setCcName(""); }
                  }}
                  className="grid grid-cols-2 sm:grid-cols-4 gap-1.5"
                >
                  <select value={ccEntityId} onChange={(e) => setCcEntityId(e.target.value)} className="rounded border border-slate-300 px-2 py-1.5">
                    {entities.map((ent) => <option key={ent.id} value={ent.id}>{ent.company_code}</option>)}
                  </select>
                  <input required value={ccCode} onChange={(e) => setCcCode(e.target.value)} placeholder="Code (CC01)" className="rounded border border-slate-300 px-2 py-1.5 font-mono uppercase" />
                  <input required value={ccName} onChange={(e) => setCcName(e.target.value)} placeholder="Name" className="rounded border border-slate-300 px-2 py-1.5" />
                  <button type="submit" className="rounded bg-[#4c3cce] text-white px-2.5 py-1.5 font-semibold" onClick={() => setCcDept(ccDept || "Operations")}>Add</button>
                </form>
                <div className="flex flex-wrap gap-1.5">
                  {centers.slice(0, 12).map((cc) => (
                    <span key={cc.id} className="rounded bg-indigo-50 border border-indigo-200 px-2 py-0.5 text-[10px] font-mono text-[#4c3cce]">
                      {cc.code} — {cc.name}
                    </span>
                  ))}
                </div>
              </div>
            </div>

            {/* Cost Center Class (% Auto-Allocation) + Live Split Preview */}
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!pctValid) { setErr(`Percentages must equal 100% (now ${pctSum.toFixed(2)}%)`); return; }
                const ok = await postJson(
                  {
                    action: "create_cost_center_class",
                    className: clsName,
                    categoryName: clsCat,
                    allocations: allocRows.map((r) => ({ costCenterName: r.costCenterName.trim(), pct: Number(r.pct) })),
                  },
                  `Cost Center Class "${clsName}" saved.`
                );
                if (ok) setClsName("");
              }}
              className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3.5 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-bold text-slate-900 flex items-center gap-1.5">
                  <Calculator className="h-4 w-4 text-[#4c3cce]" />
                  3. Create Cost Center Class (% Auto-Allocation)
                </div>
                <span className={`font-mono font-bold px-2 py-0.5 rounded-full text-[10px] ${pctValid ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"}`}>
                  Total: {pctSum.toFixed(2)}% {pctValid ? "✓" : "(Must be 100%)"}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input required value={clsName} onChange={(e) => setClsName(e.target.value)} placeholder="Class Name (e.g. Head Office Split)" className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold" />
                <input required value={clsCat} onChange={(e) => setClsCat(e.target.value)} placeholder="Category Name" className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5" />
                <input type="number" value={previewAmt} onChange={(e) => setPreviewAmt(e.target.value)} placeholder="Test Amount ₹" className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono" />
              </div>
              <div className="space-y-1.5">
                {allocRows.map((row, idx) => (
                  <div key={idx} className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                    <input
                      required
                      list="cc-name-list"
                      value={row.costCenterName}
                      onChange={(e) => setAllocRows((p) => p.map((x, i) => (i === idx ? { ...x, costCenterName: e.target.value } : x)))}
                      placeholder="Cost Center Name"
                      className="flex-1 rounded border border-slate-300 bg-white px-2 py-1"
                    />
                    <input
                      required
                      type="number"
                      step="0.01"
                      min="0.01"
                      max="100"
                      value={row.pct}
                      onChange={(e) => setAllocRows((p) => p.map((x, i) => (i === idx ? { ...x, pct: e.target.value } : x)))}
                      className="w-24 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-right"
                    />
                    <span className="w-28 text-right font-mono text-[11px] text-[#4c3cce]">
                      ₹{fmt(((Number.isFinite(Number(previewAmt)) ? Number(previewAmt) : 0) * (Number.isFinite(Number(row.pct)) ? Number(row.pct) : 0)) / 100)}
                    </span>
                    <button type="button" disabled={allocRows.length <= 1} onClick={() => setAllocRows((p) => p.filter((_, i) => i !== idx))} className="text-rose-500 disabled:opacity-30">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                ))}
                <datalist id="cc-name-list">{centers.map((c) => <option key={c.id} value={c.name} />)}</datalist>
              </div>
              <div className="flex items-center justify-between pt-1">
                <button type="button" onClick={() => setAllocRows((p) => [...p, { costCenterName: "", pct: "0" }])} className="rounded border border-slate-300 bg-white px-2.5 py-1 font-semibold">
                  + Add Row
                </button>
                <button type="submit" disabled={!pctValid} className="rounded-lg bg-[#4c3cce] text-white px-4 py-1.5 font-bold disabled:opacity-50">
                  Save Cost Center Class
                </button>
              </div>
            </form>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {classes.map((cls) => (
                <div key={cls.id} className="rounded-xl border border-slate-200 p-3 space-y-1.5">
                  <div className="flex items-center justify-between">
                    <div className="font-bold text-slate-900">{cls.class_name} <span className="text-[10px] font-normal text-slate-500">({cls.category_name})</span></div>
                    <button type="button" onClick={() => void removeItem("class", cls.id)} className="text-rose-500 hover:text-rose-700"><Trash2 className="h-3.5 w-3.5" /></button>
                  </div>
                  <div className="space-y-0.5 font-mono text-[11px]">
                    {cls.allocations.map((a, i) => (
                      <div key={i} className="flex justify-between">
                        <span className="font-sans text-slate-700">{a.costCenterName}</span>
                        <span className="font-bold text-[#4c3cce]">{a.pct}%</span>
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
