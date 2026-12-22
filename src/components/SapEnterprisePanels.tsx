"use client";

import { useState } from "react";
import { AlertTriangle, Factory, FileSpreadsheet, Package, RefreshCw, Shield, Sparkles, Truck, Users } from "lucide-react";
import type {
  Entity,
  InventoryItem,
  InventoryMovement,
  ManufacturingBom,
  ManufacturingOrder,
  PartyProfile,
} from "@/db/schema";
import { parseEntityFeatures, type EntityFeatureFlags } from "@/lib/features";
import { extractCleanHsCode, resolveMlHsCode } from "@/lib/hsn-catalog";
import {
  parseHistoryArray,
  type GstHistoryEntry,
  type HsnHistoryEntry,
  type RateHistoryEntry,
} from "@/lib/item-history";
import { computeEwayValidityDays, isValidIndianPincode, normalizePincode } from "@/lib/pincode-utils";
import { useAppDispatch } from "@/store";
import { notifySaveSuccess, setRecentSavedIds } from "@/store/erpSlice";

export interface BranchStatement {
  entityId: string;
  companyCode: string;
  entityName: string;
  isGstRegistered: boolean;
  revenue: number;
  expenses: number;
  netProfit: number;
  assets: number;
  liabilitiesAndEquity: number;
  stockValue: number;
}

export interface AgingData {
  buckets: { current0to30: number; days31to60: number; days61to90: number; over90: number };
  openItems: Array<{
    voucherId: string;
    voucherNumber: string;
    partyName: string;
    voucherType: string;
    postingDate: string;
    dueDate: string;
    totalAmount: number;
    paidAmount: number;
    balanceDue: number;
    ageDays: number;
    paymentStatus: string;
  }>;
}

export interface ExceptionsData {
  negativeStock: Array<{ id: string; sku: string; name: string; qtyOnHand: number; unit: string }>;
  negativeLedgers: Array<{
    accountId: string;
    glCode: string;
    name: string;
    accountGroup: string;
    balance: number;
  }>;
  incompleteVouchers: Array<{
    id: string;
    voucherNumber: string;
    voucherType: string;
    status: string;
    reason: string;
  }>;
  tdsExceptions?: Array<{ id: string; voucherNumber: string; partyName: string; amount: number; reason: string }>;
  tcsExceptions?: Array<{ id: string; voucherNumber: string; partyName: string; amount: number; reason: string }>;
  ewayExceptions?: Array<{ id: string; voucherNumber: string; amount: number; reason: string }>;
  gstrExceptions?: Array<{ id: string; voucherNumber: string; reason: string }>;
}

export interface GstComplianceData {
  aggregateTurnover: number;
  compositionEligible: boolean;
  gstr9Applicable: boolean;
  gstr9Status: string;
  gstr9cApplicable: boolean;
  gstr9cStatus: string;
  preparedGstr9: Record<string, unknown>;
  preparedGstr9c: Record<string, unknown>;
}

export function BusinessChartsPanel({
  branches,
  aging,
}: {
  branches: BranchStatement[];
  aging: AgingData | undefined;
}) {
  const maxBranchVal = Math.max(
    1,
    ...branches.flatMap((b) => [b.revenue, b.expenses, Math.abs(b.netProfit)])
  );
  const agingEntries = [
    { label: "0-30d", val: aging?.buckets.current0to30 ?? 0, color: "#10b981" },
    { label: "31-60d", val: aging?.buckets.days31to60 ?? 0, color: "#38bdf8" },
    { label: "61-90d", val: aging?.buckets.days61to90 ?? 0, color: "#f59e0b" },
    { label: "90+d", val: aging?.buckets.over90 ?? 0, color: "#f43f5e" },
  ];
  const maxAging = Math.max(1, ...agingEntries.map((a) => a.val));

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        <h3 className="text-sm font-semibold text-white mb-1">
          Business Performance Chart (Branch Revenue vs Expenses)
        </h3>
        <p className="text-xs text-slate-400 mb-3">Real-time SVG financial visualization</p>
        {branches.length === 0 ? (
          <p className="text-xs text-slate-500">Add an entity to view branch charts.</p>
        ) : (
          <svg viewBox="0 0 420 170" className="w-full h-44">
            {branches.slice(0, 5).map((b, i) => {
              const xBase = 24 + i * 78;
              const revH = Math.max(4, (b.revenue / maxBranchVal) * 105);
              const expH = Math.max(4, (b.expenses / maxBranchVal) * 105);
              return (
                <g key={b.entityId}>
                  <rect x={xBase} y={130 - revH} width={22} height={revH} rx={3} fill="#10b981">
                    <title>{`${b.companyCode} Revenue: ₹${b.revenue}`}</title>
                  </rect>
                  <rect x={xBase + 26} y={130 - expH} width={22} height={expH} rx={3} fill="#f59e0b">
                    <title>{`${b.companyCode} Expenses: ₹${b.expenses}`}</title>
                  </rect>
                  <text x={xBase + 24} y={150} textAnchor="middle" fill="#cbd5e1" fontSize="10">
                    {b.companyCode}
                  </text>
                </g>
              );
            })}
            <line x1="12" y1="130" x2="408" y2="130" stroke="#334155" strokeWidth="1" />
          </svg>
        )}
        <div className="flex gap-4 text-[11px] text-slate-400 mt-1">
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded bg-emerald-500" /> Revenue</span>
          <span className="flex items-center gap-1"><span className="h-2 w-2 rounded bg-amber-500" /> Expenses</span>
        </div>
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
        <h3 className="text-sm font-semibold text-white mb-1">
          AR / AP Payment Aging Distribution Chart
        </h3>
        <p className="text-xs text-slate-400 mb-3">Receivables &amp; Payables bucketed by due age</p>
        <svg viewBox="0 0 420 170" className="w-full h-44">
          {agingEntries.map((bucket, idx) => {
            const x = 35 + idx * 92;
            const h = Math.max(4, (bucket.val / maxAging) * 105);
            return (
              <g key={bucket.label}>
                <rect x={x} y={130 - h} width={44} height={h} rx={4} fill={bucket.color}>
                  <title>{`${bucket.label}: ₹${bucket.val}`}</title>
                </rect>
                <text x={x + 22} y={150} textAnchor="middle" fill="#cbd5e1" fontSize="10">
                  {bucket.label}
                </text>
              </g>
            );
          })}
          <line x1="12" y1="130" x2="408" y2="130" stroke="#334155" strokeWidth="1" />
        </svg>
      </div>
    </div>
  );
}

export function BranchComparisonPanel({ branches }: { branches: BranchStatement[] }) {
  if (branches.length === 0) return null;
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
      <h3 className="text-sm font-semibold text-white mb-1">
        Branch-Wise P&amp;L, Balance Sheet &amp; Inventory Valuation Matrix
      </h3>
      <p className="text-xs text-slate-400 mb-3">
        Side-by-side SAP Business Area / Company Code consolidation
      </p>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-slate-800 text-slate-400">
            <tr>
              <th className="py-2 pr-3">Code</th>
              <th className="py-2 pr-3">Entity / Branch</th>
              <th className="py-2 pr-3">GST</th>
              <th className="py-2 pr-3 text-right">Revenue</th>
              <th className="py-2 pr-3 text-right">Expenses</th>
              <th className="py-2 pr-3 text-right">Net P&amp;L</th>
              <th className="py-2 pr-3 text-right">Assets</th>
              <th className="py-2 text-right">Stock Value</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-800/60">
            {branches.map((b) => (
              <tr key={b.entityId}>
                <td className="py-1.5 pr-3 font-mono text-emerald-300">{b.companyCode}</td>
                <td className="py-1.5 pr-3 text-white">{b.entityName}</td>
                <td className="py-1.5 pr-3">{b.isGstRegistered ? "GST" : "Non-GST"}</td>
                <td className="py-1.5 pr-3 text-right font-mono">₹{b.revenue.toFixed(2)}</td>
                <td className="py-1.5 pr-3 text-right font-mono">₹{b.expenses.toFixed(2)}</td>
                <td
                  className={`py-1.5 pr-3 text-right font-mono ${
                    b.netProfit >= 0 ? "text-emerald-300" : "text-rose-300"
                  }`}
                >
                  ₹{b.netProfit.toFixed(2)}
                </td>
                <td className="py-1.5 pr-3 text-right font-mono">₹{b.assets.toFixed(2)}</td>
                <td className="py-1.5 text-right font-mono text-sky-300">
                  ₹{b.stockValue.toFixed(2)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function InventoryPanel({
  tenantId,
  entities,
  items,
  movements,
  companyBooksStart = "2026-04-01",
  onRefresh,
  onNotify,
  onError,
}: {
  tenantId: string;
  entities: Entity[];
  items: InventoryItem[];
  movements: InventoryMovement[];
  companyBooksStart?: string;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const dispatch = useAppDispatch();
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [entityId, setEntityId] = useState(entities[0]?.id ?? "");
  const [sku, setSku] = useState("");
  const [name, setName] = useState("");
  const [hsnCode, setHsnCode] = useState("8471");
  const [gstRate, setGstRate] = useState("18");
  const [description, setDescription] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [unit, setUnit] = useState("PCS");
  const [extraUnitsText, setExtraUnitsText] = useState("KG, CBM");
  const [openingQty, setOpeningQty] = useState("0");
  const [unitCost, setUnitCost] = useState("0");
  const [effectiveFrom, setEffectiveFrom] = useState(companyBooksStart);
  const [itemSearchFilter, setItemSearchFilter] = useState("");
  const [hsnSuggestions, setHsnSuggestions] = useState<
    Array<{ hsn: string; description: string; gstRate: number; confidence: number }>
  >([]);

  // Stock movement state
  const [moveItemId, setMoveItemId] = useState(items[0]?.id ?? "");
  const [moveType, setMoveType] = useState<"INWARD" | "OUTWARD">("OUTWARD");
  const [moveQty, setMoveQty] = useState("1");
  const [moveCost, setMoveCost] = useState("1500");
  const [unitInputs, setUnitInputs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const selectedMoveItem = items.find((i) => i.id === moveItemId) ?? items[0] ?? null;
  const configuredUnits: string[] = selectedMoveItem
    ? [selectedMoveItem.unit, ...(JSON.parse(selectedMoveItem.extra_units || "[]") as string[])]
    : [];

  async function handlePredictHsn() {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/gst/hsn-suggest?q=${encodeURIComponent(name)}`);
      const json = await res.json();
      setHsnSuggestions(json.suggestions ?? []);
      if (json.suggestions?.[0]) {
        setHsnCode(json.suggestions[0].hsn);
        setGstRate(String(json.suggestions[0].gstRate));
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateSku(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const extraUnits = extraUnitsText
        .split(",")
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      const isEdit = Boolean(editingItemId);
      const res = await fetch("/api/accounting/inventory", {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          isEdit
            ? {
                tenantId,
                itemId: editingItemId,
                sku,
                name,
                hsnCode,
                gstRate: Number(gstRate),
                description,
                imageUrl,
                unit,
                extraUnits,
                qtyOnHand: Number(openingQty),
                unitCost: Number(unitCost),
                effectiveFrom: effectiveFrom || companyBooksStart,
              }
            : {
                action: "create_item",
                tenantId,
                entityId: entityId || entities[0]?.id,
                sku,
                name,
                hsnCode,
                gstRate: Number(gstRate),
                description,
                imageUrl,
                unit,
                extraUnits,
                openingQty: Number(openingQty),
                unitCost: Number(unitCost),
                effectiveFrom: effectiveFrom || companyBooksStart,
              }
        ),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to save item");
      setEditingItemId(null);
      setSku("");
      setName("");
      setDescription("");
      setEffectiveFrom(companyBooksStart);
      const itemMsg = isEdit
        ? `Updated SKU ${json.item.sku} (Effective from ${json.item.effective_from || effectiveFrom})`
        : `Created SKU ${json.item.sku} with independent units [${[unit, ...extraUnits].join(", ")}]`;
      onNotify(itemMsg);
      dispatch(setRecentSavedIds({ itemId: json.item.id }));
      dispatch(
        notifySaveSuccess({
          kind: "ITEM",
          title: `Stock Item "${json.item.name}" Saved ✓`,
          subtitle: `SKU: ${json.item.sku} • HSN: ${json.item.hsn_code} • GST: ${json.item.gst_rate}%`,
          nextStepLabel: "Effective-Dated Rate & GST History Stored",
        })
      );
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Item error");
    } finally {
      setBusy(false);
    }
  }

  function startEditItem(it: InventoryItem) {
    setEditingItemId(it.id);
    setEntityId(it.entity_id);
    setSku(it.sku);
    setName(it.name);
    setHsnCode(it.hsn_code || "8471");
    setGstRate(String(Number(it.gst_rate || 18)));
    setDescription(it.description || "");
    setImageUrl(it.image_url || "");
    setUnit(it.unit || "PCS");
    try {
      const ex = JSON.parse(it.extra_units || "[]") as string[];
      setExtraUnitsText(ex.join(", "));
    } catch {
      setExtraUnitsText("");
    }
    setOpeningQty(String(Number(it.qty_on_hand || 0)));
    setUnitCost(String(Number(it.avg_cost || 0)));
    setEffectiveFrom(
      it.effective_from ||
        (it.created_at ? new Date(it.created_at).toISOString().slice(0, 10) : companyBooksStart)
    );
  }

  async function handleMovement(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedMoveItem) return;
    setBusy(true);
    try {
      const unitQuantities: Record<string, number> = {
        [selectedMoveItem.unit]: Number(moveQty),
      };
      for (const u of configuredUnits) {
        if (u !== selectedMoveItem.unit) {
          if (unitInputs[u] === undefined || unitInputs[u] === "") {
            throw new Error(`Enter mandatory independent value for unit ${u}`);
          }
          unitQuantities[u] = Number(unitInputs[u]);
        }
      }
      const res = await fetch("/api/accounting/inventory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "post_movement",
          tenantId,
          entityId: selectedMoveItem.entity_id,
          itemId: selectedMoveItem.id,
          movementType: moveType,
          qty: Number(moveQty),
          unitQuantities,
          unitCost: Number(moveCost),
          movementDate: new Date().toISOString().slice(0, 10),
          allowNegativeStock: true,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Movement failed");
      onNotify(
        `Posted ${moveType} movement for ${selectedMoveItem.sku}. New Qty: ${json.newQty}${
          json.negativeStockFlagged ? " (Flagged in EXCP Negative Stock!)" : ""
        }`
      );
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Movement error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <h2 className="text-base font-semibold text-white flex items-center gap-2">
          <Package className="h-4 w-4 text-emerald-400" /> MMBE — Rich Item Catalog &amp; ML HSN Predictor
        </h2>
        <form onSubmit={handleCreateSku} className="grid grid-cols-2 gap-2.5 text-xs">
          <select
            value={entityId || entities[0]?.id || ""}
            onChange={(e) => setEntityId(e.target.value)}
            className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
          >
            {entities.map((ent) => (
              <option key={ent.id} value={ent.id}>
                {ent.company_code} — {ent.name}
              </option>
            ))}
          </select>
          <input
            required
            value={sku}
            onChange={(e) => setSku(e.target.value)}
            placeholder="SKU (e.g. SKU-LAP-01)"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white uppercase"
          />
          <div className="flex gap-1">
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Item Name (e.g. Dell Laptop)"
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <button
              type="button"
              onClick={handlePredictHsn}
              disabled={busy}
              className="rounded-lg bg-sky-500/20 border border-sky-500/40 px-2.5 text-sky-200 flex items-center gap-1"
              title="ML Predict HSN & GST %"
            >
              <Sparkles className="h-3.5 w-3.5" /> ML
            </button>
          </div>
          {hsnSuggestions.length > 0 && (
            <div className="col-span-2 rounded-lg border border-sky-500/30 bg-sky-500/10 p-2 space-y-1">
              <div className="text-[11px] font-semibold text-sky-300">ML HSN Predictions:</div>
              {hsnSuggestions.map((s) => (
                <button
                  key={s.hsn}
                  type="button"
                  onClick={() => {
                    setHsnCode(s.hsn);
                    setGstRate(String(s.gstRate));
                  }}
                  className="block w-full text-left text-[11px] text-slate-200 hover:text-emerald-300"
                >
                  HSN {s.hsn} ({s.gstRate}% GST) — {s.description} [Conf: {(s.confidence * 100).toFixed(0)}%]
                </button>
              ))}
            </div>
          )}
          <input
            value={hsnCode}
            onChange={(e) => setHsnCode(e.target.value)}
            placeholder="HSN / SAC Code"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
          />
          <input
            type="number"
            value={gstRate}
            onChange={(e) => setGstRate(e.target.value)}
            placeholder="GST %"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
          />
          <input
            value={unit}
            disabled={Boolean(editingItemId)}
            onChange={(e) => setUnit(e.target.value)}
            placeholder="Primary Unit (PCS)"
            title={editingItemId ? "Base unit permanently locked after creation" : "Primary Unit"}
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white uppercase disabled:opacity-60 disabled:cursor-not-allowed"
          />
          <input
            value={extraUnitsText}
            onChange={(e) => setExtraUnitsText(e.target.value)}
            placeholder="Independent Units (KG, CBM)"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white uppercase"
          />
          <input
            type="number"
            value={openingQty}
            onChange={(e) => setOpeningQty(e.target.value)}
            placeholder="Opening Qty"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
          />
          <input
            type="number"
            value={unitCost}
            onChange={(e) => setUnitCost(e.target.value)}
            placeholder="Unit Cost (INR)"
            className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
          />
          <input
            value={imageUrl}
            onChange={(e) => setImageUrl(e.target.value)}
            placeholder="Product Image URL (Optional)"
            className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
          />
          <input
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="Listing Description / Specifications"
            className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
          />
          <div className="col-span-2 grid grid-cols-2 gap-2 items-center">
            <label className="text-[11px] text-slate-300">
              {editingItemId
                ? "Effective From Date (Change Date)"
                : "Effective From Date (Default: Books Start)"}
            </label>
            <input
              type="date"
              value={effectiveFrom}
              onChange={(e) => setEffectiveFrom(e.target.value)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-white font-mono"
            />
          </div>
          {editingItemId && (() => {
            const cur = items.find((x) => x.id === editingItemId);
            if (!cur) return null;
            const gstHist = parseHistoryArray<GstHistoryEntry>(cur.gst_rate_history);
            const hsnHist = parseHistoryArray<HsnHistoryEntry>(cur.hsn_history);
            const rateHist = parseHistoryArray<RateHistoryEntry>(cur.rate_history);
            return (
              <div className="col-span-2 rounded-lg border border-slate-700 bg-slate-950/80 p-2.5 space-y-1 text-[10px]">
                <div className="font-semibold text-indigo-300">
                  Remembered Effective-Dated History (Old rates preserved on update):
                </div>
                <div className="text-slate-300">
                  <span className="text-slate-400">Rate:</span>{" "}
                  {rateHist.length
                    ? rateHist.map((r) => `${r.effectiveFrom}: ₹${r.rate}`).join(" → ")
                    : `₹${cur.avg_cost}`}
                </div>
                <div className="text-slate-300">
                  <span className="text-slate-400">GST:</span>{" "}
                  {gstHist.length
                    ? gstHist.map((g) => `${g.effectiveFrom}: ${g.gstRate}%`).join(" → ")
                    : `${cur.gst_rate}%`}
                </div>
                <div className="text-slate-300">
                  <span className="text-slate-400">HSN:</span>{" "}
                  {hsnHist.length
                    ? hsnHist.map((h) => `${h.effectiveFrom}: ${h.hsnCode}`).join(" → ")
                    : cur.hsn_code}
                </div>
              </div>
            );
          })()}
          <div className="col-span-2 flex gap-2">
            <button
              type="submit"
              disabled={busy}
              className="flex-1 rounded-lg bg-emerald-500 py-2 font-semibold text-slate-950"
            >
              {editingItemId ? "Save Stock Item Changes" : "Create Rich Item Master"}
            </button>
            {editingItemId && (
              <button
                type="button"
                onClick={() => {
                  setEditingItemId(null);
                  setSku("");
                  setName("");
                  setDescription("");
                  setEffectiveFrom(companyBooksStart);
                }}
                className="rounded-lg border border-slate-600 px-3 py-2 text-slate-200"
              >
                Cancel
              </button>
            )}
          </div>
        </form>
      </div>

      <div className="space-y-4">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-white">
            Independent Multi-Unit Stock Movement (Mandatory All Configured Units)
          </h3>
          {items.length === 0 ? (
            <p className="text-xs text-slate-400">Create an item first to record stock movements.</p>
          ) : (
            <form onSubmit={handleMovement} className="grid grid-cols-2 gap-2.5 text-xs">
              <select
                value={selectedMoveItem?.id ?? ""}
                onChange={(e) => setMoveItemId(e.target.value)}
                className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
              >
                {items.map((it) => (
                  <option key={it.id} value={it.id}>
                    {it.sku} — {it.name} (On Hand: {it.qty_on_hand} {it.unit})
                  </option>
                ))}
              </select>
              <select
                value={moveType}
                onChange={(e) => setMoveType(e.target.value as "INWARD" | "OUTWARD")}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
              >
                <option value="INWARD">Inward (Purchase / Receipt)</option>
                <option value="OUTWARD">Outward (Sale / Issue)</option>
              </select>
              <input
                type="number"
                step="0.01"
                value={moveQty}
                onChange={(e) => setMoveQty(e.target.value)}
                placeholder={`Qty (${selectedMoveItem?.unit ?? "NOS"})`}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
              />
              {configuredUnits
                .filter((u) => u !== selectedMoveItem?.unit)
                .map((u) => (
                  <input
                    key={u}
                    required
                    type="number"
                    step="0.01"
                    value={unitInputs[u] ?? ""}
                    onChange={(e) => setUnitInputs((prev) => ({ ...prev, [u]: e.target.value }))}
                    placeholder={`Mandatory ${u} value (independent)`}
                    className="rounded-lg border border-amber-500/40 bg-slate-950 px-3 py-2 text-white font-mono"
                  />
                ))}
              <input
                type="number"
                step="0.01"
                value={moveCost}
                onChange={(e) => setMoveCost(e.target.value)}
                placeholder="Unit Cost"
                className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
              />
              <button
                type="submit"
                disabled={busy}
                className="col-span-2 rounded-lg bg-sky-500/20 border border-sky-500/40 py-2 font-medium text-sky-200"
              >
                Post Multi-Unit Stock Movement
              </button>
            </form>
          )}
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-2 max-h-80 overflow-y-auto">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-300">
              Inventory Valuation Register ({items.length} SKUs | {movements.length} Movements)
            </h3>
            <input
              value={itemSearchFilter}
              onChange={(e) => setItemSearchFilter(e.target.value)}
              placeholder="Search Name, SKU or HSN..."
              className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] text-white"
            />
          </div>
          {items
            .filter(
              (it) =>
                !itemSearchFilter.trim() ||
                it.name.toLowerCase().includes(itemSearchFilter.toLowerCase()) ||
                it.sku.toLowerCase().includes(itemSearchFilter.toLowerCase()) ||
                (it.hsn_code || "").toLowerCase().includes(itemSearchFilter.toLowerCase())
            )
            .map((it) => {
              const gstHist = parseHistoryArray<GstHistoryEntry>(it.gst_rate_history);
              const hsnHist = parseHistoryArray<HsnHistoryEntry>(it.hsn_history);
              const rateHist = parseHistoryArray<RateHistoryEntry>(it.rate_history);
              return (
              <div
                key={it.id}
                className="rounded-lg border border-slate-800 bg-slate-950 p-2.5 text-xs flex justify-between items-center gap-2"
              >
                <div>
                  <div className="text-white font-medium">
                    <span className="font-mono text-emerald-300">{it.sku}</span> — {it.name}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    HSN {it.hsn_code} ({it.gst_rate}% GST) • Rate ₹{Number(it.avg_cost || 0).toFixed(2)} • Units: {it.unit}
                    {it.extra_units !== "[]" ? `, ${(JSON.parse(it.extra_units) as string[]).join(", ")}` : ""}
                    {" • "}Effective:{" "}
                    <span className="font-mono text-sky-300">
                      {it.effective_from || (it.created_at ? new Date(it.created_at).toISOString().slice(0, 10) : companyBooksStart)}
                    </span>
                  </div>
                  {(gstHist.length > 1 || hsnHist.length > 1 || rateHist.length > 1) && (
                    <div className="text-[10px] text-indigo-300 font-mono mt-0.5 space-x-2">
                      {rateHist.length > 1 && (
                        <span>Rates: {rateHist.map((r) => `${r.effectiveFrom}=₹${r.rate}`).join(" | ")}</span>
                      )}
                      {gstHist.length > 1 && (
                        <span>GST: {gstHist.map((g) => `${g.effectiveFrom}=${g.gstRate}%`).join(" | ")}</span>
                      )}
                      {hsnHist.length > 1 && (
                        <span>HSN: {hsnHist.map((h) => `${h.effectiveFrom}=${h.hsnCode}`).join(" | ")}</span>
                      )}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-2.5">
                  <div className="text-right font-mono">
                    <div className={Number(it.qty_on_hand) < 0 ? "text-rose-400" : "text-white"}>
                      {it.qty_on_hand} {it.unit}
                    </div>
                    <div className="text-[11px] text-emerald-300">
                      Val: ₹{(Number(it.qty_on_hand) * Number(it.avg_cost)).toFixed(2)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => startEditItem(it)}
                    className="rounded border border-sky-500/40 bg-sky-500/10 px-2 py-1 text-[11px] font-semibold text-sky-300 hover:bg-sky-500/20"
                  >
                    Edit
                  </button>
                </div>
              </div>
              );
            })}
        </div>
      </div>
    </div>
  );
}

export function PartiesAgingPanel({
  tenantId,
  defaultEntityId,
  parties,
  aging,
  onRefresh,
  onNotify,
  onError,
}: {
  tenantId: string;
  defaultEntityId?: string;
  parties: PartyProfile[];
  aging: AgingData | undefined;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const dispatch = useAppDispatch();
  const [editingPartyId, setEditingPartyId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [partyType, setPartyType] = useState<
    | "CUSTOMER"
    | "VENDOR"
    | "BOTH"
    | "LOAN_LENDER"
    | "LOAN_BORROWER"
    | "FIXED_ASSET"
    | "BANK_ACCOUNT"
    | "EXPENSE_HEAD"
  >("CUSTOMER");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [pan, setPan] = useState("");
  const [gstin, setGstin] = useState("");
  const [bankName, setBankName] = useState("");
  const [bankAcc, setBankAcc] = useState("");
  const [bankIfsc, setBankIfsc] = useState("");
  const [creditLimit, setCreditLimit] = useState("500000");
  const [termsDays, setTermsDays] = useState("30");
  const [interestRatePct, setInterestRatePct] = useState("0");
  const [chargeInterest, setChargeInterest] = useState(false);
  const [loanPrincipal, setLoanPrincipal] = useState("0");
  const [nextDueDate, setNextDueDate] = useState("");
  const [busy, setBusy] = useState(false);

  function loadPartyForEdit(p: PartyProfile) {
    setEditingPartyId(p.id);
    setName(p.name);
    setPartyType(p.party_type as typeof partyType);
    setPhone(p.phone ?? "");
    setEmail(p.email ?? "");
    setPan(p.pan ?? "");
    setGstin(p.gstin ?? "");
    setBankName(p.bank_name ?? "");
    setBankAcc(p.bank_account_no ?? "");
    setBankIfsc(p.bank_ifsc ?? "");
    setCreditLimit(String(p.credit_limit ?? "500000"));
    setTermsDays(String(p.payment_terms_days ?? 30));
    setInterestRatePct(String(p.interest_rate_pct ?? "0"));
    setChargeInterest(Boolean(p.charge_interest));
    setLoanPrincipal(String(p.loan_principal ?? "0"));
    setNextDueDate(p.next_due_date ?? "");
  }

  async function handleAddParty(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const isEdit = Boolean(editingPartyId);
      const res = await fetch("/api/accounting/parties", {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isEdit ? { partyId: editingPartyId } : {}),
          tenantId,
          entityId: defaultEntityId || null,
          partyType,
          name,
          phone,
          email,
          pan,
          gstin,
          bankName,
          bankAccountNo: bankAcc,
          bankIfsc,
          creditLimit: Number(creditLimit) || 0,
          paymentTermsDays: Number(termsDays) || 30,
          interestRatePct: Number(interestRatePct) || 0,
          chargeInterest,
          loanPrincipal: Number(loanPrincipal) || 0,
          nextDueDate,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to save master");
      setEditingPartyId(null);
      setName("");
      setPhone("");
      setEmail("");
      setNextDueDate("");
      onNotify(`${isEdit ? "Updated" : "Saved"} Master "${json.party.name}" (${json.party.party_type})`);
      dispatch(setRecentSavedIds({ partyId: json.party.id }));
      dispatch(
        notifySaveSuccess({
          kind: "PARTY",
          title: `Party "${json.party.name}" Saved ✓`,
          subtitle: `${json.party.party_type}${json.party.gstin ? ` • GSTIN: ${json.party.gstin}` : ""}`,
          nextStepLabel: "Synced to Party & Ledger Directory",
        })
      );
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Party error");
    } finally {
      setBusy(false);
    }
  }

  async function handlePostAutoInterest(party: PartyProfile) {
    if (!defaultEntityId) {
      onError("Create an entity first before posting interest.");
      return;
    }
    const principal = Number(party.loan_principal) > 0 ? Number(party.loan_principal) : 100000;
    setBusy(true);
    try {
      const res = await fetch("/api/accounting/parties", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "post_interest",
          tenantId,
          entityId: defaultEntityId,
          partyId: party.id,
          principal,
          daysOverdue: 30,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to post interest");
      onNotify(`Posted Auto-Interest Voucher ₹${json.interestAmount} for ${party.name}.`);
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Interest posting failed");
    } finally {
      setBusy(false);
    }
  }

  async function handlePayVoucher(voucherId: string, balanceDue: number) {
    setBusy(true);
    try {
      const res = await fetch("/api/accounting/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId, voucherId, amount: balanceDue }),
      });
      if (res.ok) {
        onNotify("Payment settled and aging updated.");
        await onRefresh();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Aging Buckets */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        {[
          { label: "0–30 Days (Current)", val: aging?.buckets.current0to30 ?? 0, cls: "text-emerald-300" },
          { label: "31–60 Days", val: aging?.buckets.days31to60 ?? 0, cls: "text-sky-300" },
          { label: "61–90 Days", val: aging?.buckets.days61to90 ?? 0, cls: "text-amber-300" },
          { label: "90+ Days Overdue", val: aging?.buckets.over90 ?? 0, cls: "text-rose-300" },
        ].map((b) => (
          <div key={b.label} className="rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="text-xs text-slate-400">{b.label}</div>
            <div className={`mt-1 text-xl font-mono font-semibold ${b.cls}`}>
              ₹{b.val.toLocaleString("en-IN")}
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
          <h2 className="text-base font-semibold text-white flex items-center gap-2">
            <Users className="h-4 w-4 text-emerald-400" /> Party Master Profile (Bank, PAN, Credit Limit)
          </h2>
          <form onSubmit={handleAddParty} className="grid grid-cols-2 gap-2.5 text-xs">
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Party / Company Name"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <select
              value={partyType}
              onChange={(e) => setPartyType(e.target.value as typeof partyType)}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            >
              <option value="CUSTOMER">Debtor / Customer (AR)</option>
              <option value="VENDOR">Creditor / Vendor (AP)</option>
              <option value="BOTH">Customer &amp; Vendor</option>
              <option value="LOAN_LENDER">Loan Taken (Liability Master)</option>
              <option value="LOAN_BORROWER">Loan Given (Asset Master)</option>
              <option value="FIXED_ASSET">Fixed Asset Master (PPE)</option>
              <option value="BANK_ACCOUNT">Bank Ledger Master</option>
              <option value="EXPENSE_HEAD">Expense Ledger Master</option>
            </select>
            <input
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="Mobile Number (+91...)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Email ID"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <input
              value={pan}
              onChange={(e) => setPan(e.target.value)}
              placeholder="PAN (e.g. AAACR1234F)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white uppercase"
            />
            <input
              value={gstin}
              onChange={(e) => setGstin(e.target.value)}
              placeholder="GSTIN"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white uppercase"
            />
            <input
              value={bankName}
              onChange={(e) => setBankName(e.target.value)}
              placeholder="Bank Name"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <input
              value={bankAcc}
              onChange={(e) => setBankAcc(e.target.value)}
              placeholder="Bank A/c Number"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <input
              value={bankIfsc}
              onChange={(e) => setBankIfsc(e.target.value)}
              placeholder="IFSC Code"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white uppercase"
            />
            <input
              type="number"
              value={creditLimit}
              onChange={(e) => setCreditLimit(e.target.value)}
              placeholder="Credit Limit (INR)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
            />
            <input
              type="number"
              value={termsDays}
              onChange={(e) => setTermsDays(e.target.value)}
              placeholder="Payment Terms (Days)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
            />
            <input
              type="number"
              step="0.25"
              value={interestRatePct}
              onChange={(e) => setInterestRatePct(e.target.value)}
              placeholder="Interest Rate (% p.a.)"
              className="rounded-lg border border-amber-500/30 bg-slate-950 px-3 py-2 text-white font-mono"
            />
            <input
              type="number"
              value={loanPrincipal}
              onChange={(e) => setLoanPrincipal(e.target.value)}
              placeholder="Loan Principal / Opening (₹)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
            />
            <input
              type="date"
              value={nextDueDate}
              onChange={(e) => setNextDueDate(e.target.value)}
              title="Loan / Overdue Interest Due Date"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <label className="col-span-2 inline-flex items-center gap-2 text-amber-200">
              <input
                type="checkbox"
                checked={chargeInterest}
                onChange={(e) => setChargeInterest(e.target.checked)}
              />
              Charge / Accrue Auto-Interest on Overdue or Loan Due Date (Yes/No)
            </label>
            <button
              type="submit"
              disabled={busy}
              className="col-span-2 rounded-lg bg-emerald-500 py-2 font-semibold text-slate-950"
            >
              {editingPartyId ? "Update / Modify Party Master" : "Save Master Profile & Interest Rule"}
            </button>
            {editingPartyId && (
              <button
                type="button"
                onClick={() => {
                  setEditingPartyId(null);
                  setName("");
                }}
                className="col-span-2 rounded-lg border border-slate-700 py-1.5 text-slate-300"
              >
                Cancel Edit
              </button>
            )}
          </form>

          <div className="space-y-1.5 pt-2 max-h-48 overflow-y-auto">
            {parties.map((p) => {
              const rate = Number(p.interest_rate_pct ?? 0);
              const principal = Number(p.loan_principal ?? 0) || 100000;
              const monthlyInterest = (principal * rate) / 1200;
              const isGain = p.party_type === "CUSTOMER" || p.party_type === "LOAN_BORROWER";
              return (
                <div
                  key={p.id}
                  className="rounded border border-slate-800 bg-slate-950 px-3 py-2 text-xs flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="text-white font-medium">
                      {p.name} <span className="text-slate-400">({p.party_type})</span>
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {p.phone ? `Mob: ${p.phone} • ` : ""}
                      {p.email ? `${p.email} • ` : ""}
                      PAN: {p.pan || "—"} • Terms: Net {p.payment_terms_days}d
                      {p.bank_name ? ` • Bank: ${p.bank_name} (${p.bank_account_no || "—"})` : ""}
                    </div>
                    {p.charge_interest && rate > 0 && (
                      <div className={`text-[10px] ${isGain ? "text-emerald-300" : "text-rose-300"}`}>
                        {isGain ? "Interest Gain (Receivable)" : "Interest Cost (Expense)"}: ₹
                        {monthlyInterest.toFixed(2)}/mo on ₹{principal.toLocaleString("en-IN")}
                      </div>
                    )}
                  </div>
                  <div className="text-right font-mono space-y-1">
                    <div className="text-emerald-300">
                      ₹{(Number(p.loan_principal) || Number(p.credit_limit)).toLocaleString("en-IN")}
                    </div>
                    <div className="flex gap-1 justify-end">
                      <button
                        type="button"
                        onClick={() => loadPartyForEdit(p)}
                        className="rounded bg-sky-500/20 border border-sky-500/40 px-2 py-0.5 text-[10px] text-sky-200 font-sans"
                      >
                        Modify
                      </button>
                      {p.charge_interest && rate > 0 && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handlePostAutoInterest(p)}
                          className="rounded bg-amber-500/20 border border-amber-500/40 px-2 py-0.5 text-[10px] text-amber-200 font-sans"
                        >
                          Post 30d Interest
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
          <h3 className="text-sm font-semibold text-white">
            FBL5N / FBL1N — Open Receivables &amp; Payables Aging
          </h3>
          {(aging?.openItems ?? []).length === 0 ? (
            <p className="text-xs text-slate-400">No open unpaid Sales/Purchase vouchers.</p>
          ) : (
            <div className="space-y-2 max-h-96 overflow-y-auto">
              {(aging?.openItems ?? []).map((item) => (
                <div
                  key={item.voucherId}
                  className="rounded-lg border border-slate-800 bg-slate-950 p-3 text-xs flex items-center justify-between gap-2"
                >
                  <div>
                    <div className="font-mono text-emerald-300">
                      {item.voucherNumber} ({item.voucherType})
                    </div>
                    <div className="text-white">{item.partyName}</div>
                    <div className="text-[11px] text-slate-400">
                      Due: {item.dueDate} • Age: {item.ageDays}d • Status: {item.paymentStatus}
                    </div>
                  </div>
                  <div className="text-right space-y-1">
                    <div className="font-mono text-amber-300">
                      Due ₹{item.balanceDue.toFixed(2)}
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handlePayVoucher(item.voucherId, item.balanceDue)}
                      className="rounded bg-emerald-500/20 border border-emerald-500/40 px-2 py-1 text-[11px] text-emerald-200"
                    >
                      Mark Settled
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function ExceptionsPanel({ exceptions }: { exceptions: ExceptionsData | undefined }) {
  const sections = [
    {
      title: `Negative Stock (${exceptions?.negativeStock.length ?? 0})`,
      border: "border-rose-500/30",
      heading: "text-rose-300",
      items: (exceptions?.negativeStock ?? []).map((s) => `${s.sku} — ${s.name}: ${s.qtyOnHand} ${s.unit}`),
      empty: "No negative stock exceptions.",
    },
    {
      title: `Negative Ledgers (${exceptions?.negativeLedgers.length ?? 0})`,
      border: "border-amber-500/30",
      heading: "text-amber-300",
      items: (exceptions?.negativeLedgers ?? []).map((l) => `${l.glCode} ${l.name}: ₹${l.balance.toFixed(2)}`),
      empty: "All GL ledgers carry normal polarity.",
    },
    {
      title: `Incomplete / Draft Vouchers (${exceptions?.incompleteVouchers.length ?? 0})`,
      border: "border-sky-500/30",
      heading: "text-sky-300",
      items: (exceptions?.incompleteVouchers ?? []).map((v) => `${v.voucherNumber}: ${v.reason}`),
      empty: "No incomplete vouchers.",
    },
    {
      title: `ML TDS Exceptions (${exceptions?.tdsExceptions?.length ?? 0})`,
      border: "border-amber-500/30",
      heading: "text-amber-300",
      items: (exceptions?.tdsExceptions ?? []).map((t) => `${t.voucherNumber} (${t.partyName}): ${t.reason}`),
      empty: "No missed TDS deductions detected.",
    },
    {
      title: `ML TCS Exceptions (${exceptions?.tcsExceptions?.length ?? 0})`,
      border: "border-amber-500/30",
      heading: "text-amber-300",
      items: (exceptions?.tcsExceptions ?? []).map((t) => `${t.voucherNumber} (${t.partyName}): ${t.reason}`),
      empty: "No missed TCS collections detected.",
    },
    {
      title: `E-Way Bill & GSTR Exceptions (${(exceptions?.ewayExceptions?.length ?? 0) + (exceptions?.gstrExceptions?.length ?? 0)})`,
      border: "border-rose-500/30",
      heading: "text-rose-300",
      items: [
        ...(exceptions?.ewayExceptions ?? []).map((e) => `${e.voucherNumber}: ${e.reason}`),
        ...(exceptions?.gstrExceptions ?? []).map((g) => `${g.voucherNumber}: ${g.reason}`),
      ],
      empty: "All GST invoices & E-Way Bills pass validation.",
    },
  ];

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
      {sections.map((sec) => (
        <div key={sec.title} className={`rounded-xl border ${sec.border} bg-slate-900/70 p-4 space-y-2`}>
          <h3 className={`text-sm font-semibold ${sec.heading} flex items-center gap-1.5`}>
            <AlertTriangle className="h-4 w-4" /> {sec.title}
          </h3>
          {sec.items.length === 0 ? (
            <p className="text-xs text-slate-400">{sec.empty}</p>
          ) : (
            <div className="space-y-1.5 max-h-48 overflow-y-auto">
              {sec.items.map((txt, idx) => (
                <div key={idx} className="rounded bg-slate-950 p-2 text-xs text-slate-200">
                  {txt}
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export function Gstr9CompliancePanel({ compliance }: { compliance: GstComplianceData | undefined }) {
  if (!compliance) return null;
  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-white">
            Composition Scheme, GSTR-9 &amp; GSTR-9C Annual Compliance Engine
          </h3>
          <p className="text-xs text-slate-400">
            Aggregate GST Turnover: ₹{compliance.aggregateTurnover.toLocaleString("en-IN")}
          </p>
        </div>
        <span className="rounded bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-1 text-xs text-emerald-300">
          Composition (CMP-08): {compliance.compositionEligible ? "Eligible (<= ₹1.5 Cr)" : "Not Eligible"}
        </span>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-2">
          <div className="font-semibold text-sky-300">GSTR-9 Annual Return — {compliance.gstr9Status}</div>
          <pre className="overflow-auto text-[11px] text-slate-300">
            {JSON.stringify(compliance.preparedGstr9, null, 2)}
          </pre>
        </div>
        <div className="rounded-lg border border-slate-800 bg-slate-950 p-3 space-y-2">
          <div className="font-semibold text-amber-300">GSTR-9C Audit Recon — {compliance.gstr9cStatus}</div>
          <pre className="overflow-auto text-[11px] text-slate-300">
            {JSON.stringify(compliance.preparedGstr9c, null, 2)}
          </pre>
        </div>
      </div>
      {"reconciliationTables" in compliance && (
        <div className="rounded-lg border border-emerald-500/30 bg-slate-950 p-3 text-xs space-y-1.5">
          <div className="font-semibold text-emerald-300">
            GSTR-1 vs 3B &amp; GSTR-2A/2B vs Books / IMS Mismatch Reconciliation Table
          </div>
          <pre className="overflow-auto text-[11px] text-slate-300">
            {JSON.stringify((compliance as Record<string, unknown>).reconciliationTables, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}

export function MlOrchestratorPanel() {
  const [models, setModels] = useState<
    Array<{
      id: string;
      model_key: string;
      version: number;
      accuracy_score: string;
      samples_trained: number;
      tuning_window: string;
      parameters_json: string;
    }>
  >([]);
  const [queryText, setQueryText] = useState("Cash consulting fee payment without PAN for laptop audit");
  const [amount, setAmount] = useState("45000");
  const [paymentMode, setPaymentMode] = useState<"BANK" | "CASH" | "UPI">("CASH");
  const [analysis, setAnalysis] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);

  async function loadModels() {
    const res = await fetch("/api/ml/orchestrate");
    if (res.ok) {
      const j = await res.json();
      setModels(j.models ?? []);
    }
  }

  async function runAnalysis(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/ml/orchestrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemOrNarration: queryText,
          voucherType: "EXPENSE",
          amount: Number(amount),
          paymentMode,
          hasPan: false,
          isGstEntity: true,
        }),
      });
      setAnalysis(await res.json());
      await loadModels();
    } finally {
      setBusy(false);
    }
  }

  async function retrainNow() {
    setBusy(true);
    try {
      const res = await fetch("/api/ml/orchestrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "retrain" }),
      });
      const json = await res.json();
      setModels(json.modelsUpdated ?? []);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-white flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-emerald-400" /> Centralized Multi-Domain ML Orchestrator
          </h3>
          <p className="text-xs text-slate-400">
            Coordinates Income Tax, GST, TDS, TCS &amp; HSN models + Nightly Retraining (00:00–08:00 IST via Neon Function Cron).
          </p>
        </div>
        <div className="flex gap-2 text-xs">
          <button type="button" onClick={loadModels} className="rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-white">
            Load Registry
          </button>
          <button type="button" disabled={busy} onClick={retrainNow} className="rounded bg-emerald-500 px-3 py-1.5 font-semibold text-slate-950">
            Run Central Re-Tune Now
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-3 text-xs space-y-1">
        <div className="font-bold text-amber-300 flex items-center gap-1.5">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>IMPORTANT MESSAGE — OVERFITTING &amp; SUFFICIENT LEARNING GUARD</span>
        </div>
        <div className="text-amber-100/90 leading-relaxed">
          {models.length > 0 && models.every((m) => Number(m.accuracy_score) >= 0.88) ? (
            <span>
              <strong>अब मशीन लर्निंग रोक दो — इतनी लर्निंग पर्याप्त है।</strong> सभी सक्रिय मॉडलों की सटीकता ~{(models.reduce((a, b) => a + Number(b.accuracy_score || 0), 0) / models.length * 100).toFixed(1)}% पर स्थिर हो चुकी है; बिना नए वाउचर/बिल डेटा के बार-बार Re-Tune करने से overfitting बढ़ सकती है।
            </span>
          ) : (
            <span>
              नया वाउचर/पार्टी डेटा जुड़ने पर ही Re-Tune चलाएँ। जब Train vs Validation स्कोर ~88%+ पर स्थिर हो जाए तब <strong>&ldquo;अब मशीन लर्निंग रोक दो, इतनी लर्निंग पर्याप्त है&rdquo;</strong> अलर्ट सक्रिय मानें।
            </span>
          )}
        </div>
      </div>

      {models.length > 0 && (
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
          {models.map((m) => (
            <div key={m.id} className="rounded border border-slate-800 bg-slate-950 p-2.5">
              <div className="font-mono text-emerald-300">{m.model_key} (v{m.version})</div>
              <div className="text-slate-300">Acc: {(Number(m.accuracy_score) * 100).toFixed(2)}% • Samples: {m.samples_trained}</div>
              <div className="text-[10px] text-slate-500">{m.tuning_window}</div>
            </div>
          ))}
        </div>
      )}

      <form onSubmit={runAnalysis} className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs">
        <input
          value={queryText}
          onChange={(e) => setQueryText(e.target.value)}
          className="sm:col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
          placeholder="Item / Voucher Narration"
        />
        <input
          type="number"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
        />
        <div className="flex gap-1.5">
          <select
            value={paymentMode}
            onChange={(e) => setPaymentMode(e.target.value as "BANK" | "CASH" | "UPI")}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-2 text-white"
          >
            <option value="CASH">CASH</option>
            <option value="BANK">BANK</option>
            <option value="UPI">UPI</option>
          </select>
          <button type="submit" disabled={busy} className="flex-1 rounded-lg bg-sky-500/20 border border-sky-500/40 px-3 py-2 text-sky-200">
            Analyze
          </button>
        </div>
      </form>

      {analysis && (
        <pre className="max-h-60 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-3 text-[11px] text-emerald-200">
          {JSON.stringify(analysis, null, 2)}
        </pre>
      )}
    </div>
  );
}

export function BankSuspenseAndVerifierPanel({
  tenantId,
  entities,
  accounts,
  onRefresh,
  onNotify,
  onError,
}: {
  tenantId: string;
  entities: Entity[];
  accounts: Array<{ id: string; entity_id: string | null; gl_code: string; name: string }>;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [entityId, setEntityId] = useState(entities[0]?.id ?? "");
  const [entries, setEntries] = useState<
    Array<{
      id: string;
      entity_id: string;
      txn_date: string;
      description: string;
      debit: string;
      credit: string;
      source_format: string;
      status: string;
    }>
  >([]);
  const [selectedGl, setSelectedGl] = useState<Record<string, string>>({});
  const [auditReport, setAuditReport] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);

  async function loadSuspense() {
    const res = await fetch(`/api/accounting/bank-import?tenantId=${tenantId}`);
    if (res.ok) {
      const json = await res.json();
      setEntries(json.entries ?? []);
    }
  }

  async function handleUploadStatement(file: File) {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.set("tenantId", tenantId);
      fd.set("entityId", entityId || entities[0]?.id || "");
      fd.set("file", file);
      const res = await fetch("/api/accounting/bank-import", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Import failed");
      onNotify(`Imported ${json.importedCount} bank rows into Suspense Account.`);
      await loadSuspense();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Bank import error");
    } finally {
      setBusy(false);
    }
  }

  async function handleReconcile(suspenseId: string, rowEntityId: string) {
    const entityAccounts = accounts.filter((a) => a.entity_id === rowEntityId);
    const targetAccountId =
      selectedGl[suspenseId] ??
      entityAccounts.find((a) => a.gl_code === "510100")?.id ??
      entityAccounts[0]?.id;
    if (!targetAccountId) return;

    setBusy(true);
    try {
      const res = await fetch("/api/accounting/bank-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId, suspenseId, targetAccountId }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Reconcile failed");
      onNotify(`Reconciled Suspense entry into Voucher ${json.voucher.voucher_number}`);
      await loadSuspense();
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Reconcile error");
    } finally {
      setBusy(false);
    }
  }

  async function runVerificationAgent() {
    setBusy(true);
    try {
      const res = await fetch(`/api/agent/verify?tenantId=${tenantId}`);
      setAuditReport(await res.json());
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-white">
            Bank Statement Import (Excel/CSV/PDF/JPG → Suspense → GL)
          </h3>
          <a
            href="/api/accounting/bank-import?template=true"
            className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-300"
          >
            Download Predefined CSV Template
          </a>
        </div>
        <div className="flex flex-wrap gap-2 text-xs">
          <select
            value={entityId || entities[0]?.id || ""}
            onChange={(e) => setEntityId(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
          >
            {entities.map((e) => (
              <option key={e.id} value={e.id}>
                {e.company_code} — {e.name}
              </option>
            ))}
          </select>
          <label className="cursor-pointer rounded-lg bg-sky-500/20 border border-sky-500/40 px-3 py-1.5 text-sky-200">
            Import Bank File (CSV/XLSX/PDF/JPG)
            <input
              type="file"
              accept=".csv,.xlsx,.xls,.pdf,.jpg,.jpeg,.png"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleUploadStatement(f);
              }}
            />
          </label>
          <button
            type="button"
            onClick={loadSuspense}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-white"
          >
            Refresh Suspense
          </button>
        </div>

        <div className="space-y-2 max-h-64 overflow-y-auto">
          {entries.map((row) => {
            const rowGlList = accounts.filter((a) => a.entity_id === row.entity_id);
            return (
              <div
                key={row.id}
                className="rounded border border-slate-800 bg-slate-950 p-2.5 text-xs space-y-1.5"
              >
                <div className="flex justify-between">
                  <span className="text-white font-medium">
                    {row.txn_date} — {row.description}
                  </span>
                  <span className="font-mono text-amber-300">
                    Dr ₹{row.debit} / Cr ₹{row.credit}
                  </span>
                </div>
                {row.status === "SUSPENSE" ? (
                  <div className="flex gap-2">
                    <select
                      value={selectedGl[row.id] ?? ""}
                      onChange={(e) =>
                        setSelectedGl((prev) => ({ ...prev, [row.id]: e.target.value }))
                      }
                      className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-white"
                    >
                      <option value="">Select Target GL Account...</option>
                      {rowGlList.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.gl_code} — {a.name}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleReconcile(row.id, row.entity_id)}
                      className="rounded bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950"
                    >
                      Post &amp; Reconcile
                    </button>
                  </div>
                ) : (
                  <div className="text-[11px] text-emerald-400">Reconciled &amp; Posted</div>
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Background Audit &amp; Verification Agent
            </h3>
            <p className="text-xs text-slate-400">
              Verifies Double-Entry equilibrium, Negative Stock/Ledgers, TDS/TCS, EWB, GSTR &amp; BRS Suspense.
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={runVerificationAgent}
            className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950"
          >
            Run Verification Agent
          </button>
        </div>
        {auditReport && (
          <pre className="max-h-72 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-3 text-[11px] text-emerald-200">
            {JSON.stringify(auditReport, null, 2)}
          </pre>
        )}
      </div>
    </div>
  );
}

export function GspEwayConsole({
  tenantId,
  entityId,
  entityPincode,
  savedEwaySummary,
  onArchiveAuditPack,
  onRefresh,
  lastS3Url,
}: {
  tenantId?: string;
  entityId?: string;
  entityPincode?: string;
  savedEwaySummary?: string;
  onArchiveAuditPack: () => Promise<void>;
  onRefresh?: () => Promise<void>;
  lastS3Url: string | null;
}) {
  const dispatch = useAppDispatch();
  const [supplyType, setSupplyType] = useState<"O" | "I">("O");
  const [subSupplyType, setSubSupplyType] = useState("1");
  const [transactionType, setTransactionType] = useState<"1" | "2" | "3" | "4">("1");
  const [vehicleNo, setVehicleNo] = useState("MH01GC1234");
  const [cargoWeightKg, setCargoWeightKg] = useState("12000");
  const [fromPincode, setFromPincode] = useState(normalizePincode(entityPincode) || "400001");
  const [toPincode, setToPincode] = useState("110001");
  const [transDistanceKm, setTransDistanceKm] = useState("0");
  const [distanceNote, setDistanceNote] = useState<string | null>(null);
  const [ewbNo, setEwbNo] = useState("");
  const [itemName, setItemName] = useState("Industrial Equipment");
  const [hsnCode, setHsnCode] = useState("8479");
  const [retPeriod, setRetPeriod] = useState("112026");
  const [iffMode, setIffMode] = useState(false);
  const [vehicleHint, setVehicleHint] = useState<string | null>(null);
  const [gspResult, setGspResult] = useState<Record<string, unknown> | null>(null);
  const [importKind, setImportKind] = useState<
    | "GSTR1"
    | "GSTR2A"
    | "GSTR2B"
    | "GSTR3B"
    | "CREDIT_LEDGER"
    | "CASH_LEDGER"
    | "LIABILITY_LEDGER"
    | "PAYMENT_DETAILS"
  >("GSTR2B");
  const [importJsonText, setImportJsonText] = useState("");
  const [postMissingToBooks, setPostMissingToBooks] = useState(true);
  const [importReport, setImportReport] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleDownloadGstJson(kind: "gstr1" | "gstr2a" | "gstr2b" | "gstr3b") {
    if (!tenantId) return;
    setBusy(true);
    try {
      const res = await fetch(
        `/api/accounting/reports?tenantId=${encodeURIComponent(tenantId)}${
          entityId ? `&entityId=${encodeURIComponent(entityId)}` : ""
        }&retPeriod=${encodeURIComponent(retPeriod || "122026")}${iffMode ? "&iff=true" : ""}`
      );
      const json = await res.json();
      const targetPayload = json[kind];
      if (!res.ok || !targetPayload) return;
      const blob = new Blob([JSON.stringify(targetPayload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const suffix = kind === "gstr1" && iffMode ? "GSTR1_IFF" : kind.toUpperCase();
      a.download = `${json.gstr1?.gstin || "GST"}_${suffix}_${retPeriod || "122026"}.json`;
      a.click();
      URL.revokeObjectURL(url);
      dispatch(
        notifySaveSuccess({
          kind: "GENERAL",
          title: `Generated & Downloaded ${suffix} JSON (${retPeriod}) ✓`,
          subtitle: `Ready for GSTN Portal / IMS reconciliation`,
          nextStepLabel: "Portal-Ready JSON Generated",
        })
      );
    } finally {
      setBusy(false);
    }
  }

  async function handleRunGstImport() {
    if (!tenantId || !entityId || !importJsonText.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/gst/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId,
          importType: importKind,
          postMissingToBooks,
          payload: importJsonText,
        }),
      });
      const json = await res.json();
      setImportReport(json);
      if (res.ok && json.ok) {
        dispatch(
          notifySaveSuccess({
            kind: "LEDGER",
            title: `${importKind} Matched & Imported ✓`,
            subtitle: `Matched: ${json.report?.matchedCount ?? 0} • Imported: ${json.report?.importedVouchersCount ?? 0} • Mismatches: ${json.report?.mismatchCount ?? 0}`,
            nextStepLabel: "Check GSTR-9/9C & Electronic Ledgers Below",
          })
        );
        await onRefresh?.();
      }
    } finally {
      setBusy(false);
    }
  }

  async function calculateDistance(recalculate = true) {
    if (!isValidIndianPincode(fromPincode) || !isValidIndianPincode(toPincode)) {
      setDistanceNote("Enter valid 6-digit From PIN & To PIN to calculate distance.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(
        `/api/gst/distance?fromPincode=${encodeURIComponent(fromPincode)}&toPincode=${encodeURIComponent(
          toPincode
        )}&recalculate=${recalculate ? "true" : "false"}`
      );
      const json = await res.json();
      if (res.ok && json.ok) {
        setTransDistanceKm(String(json.distanceKm));
        setDistanceNote(
          `${json.fromPlace || fromPincode} → ${json.toPlace || toPincode}: ${json.distanceKm} km (${json.source}, EWB Valid ${json.validityDays}d)`
        );
      } else {
        setDistanceNote(json.error || "Unable to compute pin-to-pin distance.");
      }
    } finally {
      setBusy(false);
    }
  }

  async function inspectVehicle() {
    setBusy(true);
    try {
      const res = await fetch("/api/ml/orchestrate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          itemOrNarration: itemName,
          voucherType: "SALES",
          amount: 60000,
          vehicleNo,
          cargoWeightKg: Number(cargoWeightKg) || 0,
        }),
      });
      const json = await res.json();
      const vi = json?.vehicleIntelligence;
      if (vi) {
        setVehicleHint(`${vi.vehicleClass} — ${vi.note}`);
      }
    } finally {
      setBusy(false);
    }
  }

  async function runGsp(action: string, extra: Record<string, unknown> = {}) {
    setBusy(true);
    try {
      const mlPicked = resolveMlHsCode({
        explicitHsn: hsnCode,
        itemDescription: itemName,
        forGoodsEway: true,
      });
      const cleanHsn = Number(extractCleanHsCode(mlPicked.hsn)) || 8479;
      const res = await fetch("/api/gst/gsp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          entityId,
          testMode: true,
          supplyType,
          subSupplyType,
          transactionType: Number(transactionType),
          vehicleNo,
          fromPincode: normalizePincode(fromPincode),
          toPincode: normalizePincode(toPincode),
          transDistance: Number(transDistanceKm) || 0,
          ewaybillNo: ewbNo || "101000000001",
          itemName,
          hsnCode: cleanHsn,
          retPeriod,
          ...extra,
        }),
      });
      const json = await res.json();
      if (json.resolvedDistanceKm && Number(json.resolvedDistanceKm) > 0) {
        setTransDistanceKm(String(json.resolvedDistanceKm));
      }
      setGspResult(json);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-white flex items-center gap-2">
            <Truck className="h-4 w-4 text-sky-400" /> One-Click E-Way Bill &amp; GSTR-1/2A/2B/3B
          </h2>
          <p className="text-xs text-slate-400">
            Wired to `gstinapi.in` GSP API (`test_mode: true`). {savedEwaySummary ? `Saved Credentials Active: ${savedEwaySummary}` : "Save E-Way API Key & NIC User/Password in OB52 for 1-click generation."}
          </p>
        </div>
        <button
          type="button"
          onClick={onArchiveAuditPack}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/20 border border-sky-500/40 px-3 py-1.5 text-xs text-sky-200"
        >
          <FileSpreadsheet className="h-3.5 w-3.5" /> Export GSTR JSON to Neon S3
        </button>
      </div>

      {lastS3Url && (
        <a href={lastS3Url} target="_blank" rel="noreferrer" className="block text-xs text-emerald-400 underline">
          Download Archived GSTR Audit Pack (Presigned S3 URL)
        </a>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs">
        <select
          value={supplyType}
          onChange={(e) => setSupplyType(e.target.value as "O" | "I")}
          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
        >
          <option value="O">Outward (Sales E-Way Bill)</option>
          <option value="I">Inward (Purchase E-Way Bill)</option>
        </select>
        <select
          value={subSupplyType}
          onChange={(e) => setSubSupplyType(e.target.value)}
          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
        >
          <option value="1">Sub-Type 1: Regular Supply</option>
          <option value="2">Sub-Type 2: Import</option>
          <option value="3">Sub-Type 3: Export</option>
          <option value="4">Sub-Type 4: Job Work</option>
          <option value="9">Sub-Type 9: SKD / CKD / Lots</option>
        </select>
        <select
          value={transactionType}
          onChange={(e) => setTransactionType(e.target.value as "1" | "2" | "3" | "4")}
          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
          title="All 4 NIC E-Way Bill Transaction Type Combinations"
        >
          <option value="1">1: Regular</option>
          <option value="2">2: Bill-To &amp; Ship-To</option>
          <option value="3">3: Bill-From &amp; Dispatch-From</option>
          <option value="4">4: Combined (Dispatch + Ship-To)</option>
        </select>
        <div className="flex gap-1.5">
          <input
            value={vehicleNo}
            onChange={(e) => setVehicleNo(e.target.value)}
            placeholder="Vehicle No (MH01GC1234)"
            className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white uppercase font-mono"
          />
          <input
            type="number"
            value={cargoWeightKg}
            onChange={(e) => setCargoWeightKg(e.target.value)}
            placeholder="Weight kg"
            className="w-24 rounded-lg border border-slate-700 bg-slate-950 px-2 py-2 text-white font-mono"
          />
          <button
            type="button"
            disabled={busy}
            onClick={inspectVehicle}
            className="rounded-lg bg-amber-500/20 border border-amber-500/40 px-2.5 py-2 text-amber-200"
          >
            Check Load
          </button>
        </div>
        {vehicleHint && (
          <div className="sm:col-span-3 rounded border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-[11px] text-amber-200">
            Vehicle ML (`vehicle_eway_ml`): {vehicleHint}
          </div>
        )}
        <input
          value={itemName}
          onChange={(e) => {
            const val = e.target.value;
            setItemName(val);
            const ml = resolveMlHsCode({ itemDescription: val, forGoodsEway: true });
            if (ml.confidence >= 0.35) setHsnCode(ml.hsn);
          }}
          placeholder="Item Name (Auto ML HSN)"
          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
        />
        <input
          value={hsnCode}
          onChange={(e) => setHsnCode(extractCleanHsCode(e.target.value))}
          placeholder="HS Code (digits only)"
          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
        />
        <input
          value={ewbNo}
          onChange={(e) => setEwbNo(e.target.value)}
          placeholder="EWB No (for Cancel/Multi-Vehicle)"
          className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
        />
        <div className="sm:col-span-3 flex flex-wrap items-center gap-2 rounded-lg border border-slate-800 bg-slate-950/70 p-2">
          <input
            value={fromPincode}
            onChange={(e) => setFromPincode(normalizePincode(e.target.value))}
            maxLength={6}
            placeholder="From PIN (6-digit)"
            className="w-32 rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white font-mono"
          />
          <span className="text-slate-400">→</span>
          <input
            value={toPincode}
            onChange={(e) => setToPincode(normalizePincode(e.target.value))}
            maxLength={6}
            placeholder="To PIN (6-digit)"
            className="w-32 rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white font-mono"
          />
          <input
            type="number"
            value={transDistanceKm}
            onChange={(e) => setTransDistanceKm(e.target.value)}
            placeholder="KM (0=Auto)"
            className="w-24 rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-right text-white font-mono"
          />
          <button
            type="button"
            disabled={busy}
            onClick={() => calculateDistance(true)}
            className="inline-flex items-center gap-1 rounded bg-sky-500/20 border border-sky-500/40 px-2.5 py-1.5 text-sky-200 hover:bg-sky-500/30"
          >
            <RefreshCw className={`h-3 w-3 ${busy ? "animate-spin" : ""}`} /> Recalculate Pin-to-Pin
          </button>
          {Number(transDistanceKm) > 0 && (
            <span className="text-[11px] text-emerald-300 font-mono">
              Valid: {computeEwayValidityDays(Number(transDistanceKm))}d
            </span>
          )}
          {distanceNote && <span className="text-[11px] text-sky-300">{distanceNote}</span>}
        </div>
      </div>

      <div className="flex flex-wrap gap-2 text-xs">
        <button type="button" disabled={busy} onClick={() => runGsp("ewaybill_generate")} className="rounded bg-emerald-500 px-3 py-1.5 font-semibold text-slate-950">
          Generate E-Way Bill ({supplyType === "I" ? "Purchase" : "Sales"})
        </button>
        <button type="button" disabled={busy} onClick={() => runGsp("einvoice_generate")} className="rounded bg-indigo-500 px-3 py-1.5 font-semibold text-white">
          Generate E-Invoice (IRN)
        </button>
        <button type="button" disabled={busy} onClick={() => runGsp("ewaybill_extend")} className="rounded bg-amber-500/20 border border-amber-500/40 px-3 py-1.5 text-amber-200">
          Extend EWB Date
        </button>
        <button type="button" disabled={busy} onClick={() => runGsp("ewaybill_agent_scan")} className="rounded bg-emerald-500/20 border border-emerald-500/40 px-3 py-1.5 text-emerald-200">
          Run EWB Agent Scan
        </button>
        <button type="button" disabled={busy} onClick={() => runGsp("ewaybill_multivehicle_initiate")} className="rounded bg-slate-800 border border-slate-700 px-3 py-1.5 text-white">
          Multi-Vehicle Initiate
        </button>
        <button type="button" disabled={busy} onClick={() => runGsp("ewaybill_multivehicle_add")} className="rounded bg-slate-800 border border-slate-700 px-3 py-1.5 text-white">
          Multi-Vehicle Add
        </button>
        <button type="button" disabled={busy} onClick={() => runGsp("ewaybill_cancel")} className="rounded bg-rose-500/20 border border-rose-500/40 px-3 py-1.5 text-rose-200">
          Cancel E-Way Bill
        </button>
        <input
          value={retPeriod}
          onChange={(e) => setRetPeriod(e.target.value)}
          className="w-24 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white font-mono"
          title="Return Period MMYYYY"
        />
        <label className="inline-flex items-center gap-1 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-amber-200 cursor-pointer">
          <input
            type="checkbox"
            checked={iffMode}
            onChange={(e) => setIffMode(e.target.checked)}
            className="accent-amber-400"
          />
          GSTR-1 IFF Mode (QRMP)
        </label>
        <button type="button" disabled={busy} onClick={() => handleDownloadGstJson("gstr1")} className="rounded bg-emerald-600/30 border border-emerald-400/50 px-3 py-1.5 text-emerald-200 font-semibold">
          {iffMode ? "Generate IFF JSON ↓" : "Download GSTR-1 JSON ↓"}
        </button>
        <button type="button" disabled={busy} onClick={() => handleDownloadGstJson("gstr2a")} className="rounded bg-emerald-600/20 border border-emerald-400/40 px-2.5 py-1.5 text-emerald-200">
          GSTR-2A / IMS ↓
        </button>
        <button type="button" disabled={busy} onClick={() => handleDownloadGstJson("gstr2b")} className="rounded bg-emerald-600/20 border border-emerald-400/40 px-2.5 py-1.5 text-emerald-200 font-semibold">
          Generate GSTR-2B ↓
        </button>
        <button type="button" disabled={busy} onClick={() => handleDownloadGstJson("gstr3b")} className="rounded bg-emerald-600/20 border border-emerald-400/40 px-2.5 py-1.5 text-emerald-200">
          GSTR-3B JSON ↓
        </button>
        <button type="button" disabled={busy} onClick={() => runGsp("gstr1_save", { iffMode })} className="rounded bg-sky-500/20 border border-sky-500/40 px-3 py-1.5 text-sky-200">
          {iffMode ? "GSTR-1 IFF Save" : "GSTR-1 Save"}
        </button>
        <button type="button" disabled={busy} onClick={() => runGsp("gstr1_file", { iffMode })} className="rounded bg-sky-600 px-3 py-1.5 font-semibold text-white">
          Direct File GSTR-1
        </button>
        <button type="button" disabled={busy} onClick={() => runGsp("gstr2a_fetch")} className="rounded bg-sky-500/20 border border-sky-500/40 px-3 py-1.5 text-sky-200">
          GSTR-2A Fetch
        </button>
        <button type="button" disabled={busy} onClick={() => runGsp("gstr2b_fetch")} className="rounded bg-sky-500/20 border border-sky-500/40 px-3 py-1.5 text-sky-200">
          GSTR-2B Fetch
        </button>
        <button type="button" disabled={busy} onClick={() => runGsp("gstr3b_save")} className="rounded bg-sky-500/20 border border-sky-500/40 px-3 py-1.5 text-sky-200">
          GSTR-3B Save
        </button>
        <button type="button" disabled={busy} onClick={() => runGsp("gstr3b_file")} className="rounded bg-sky-600 px-3 py-1.5 font-semibold text-white">
          Direct File GSTR-3B
        </button>
      </div>

      {/* GST Portal JSON & Electronic Ledgers Importer */}
      <div className="rounded-lg border border-slate-700 bg-slate-950 p-3.5 space-y-2.5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-semibold text-emerald-300">
            Import GST Portal Data &amp; Electronic Ledgers into Books (GSTR-1/2A/2B/3B, Credit/Cash/Liability Ledger &amp; PMT-06)
          </div>
          <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-300 cursor-pointer">
            <input
              type="checkbox"
              checked={postMissingToBooks}
              onChange={(e) => setPostMissingToBooks(e.target.checked)}
              className="accent-emerald-500"
            />
            Post Missing Entries / Ledger Sync to Books
          </label>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={importKind}
            onChange={(e) => setImportKind(e.target.value as typeof importKind)}
            className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white font-semibold"
          >
            <option value="GSTR1">GSTR-1 (Sales Outward JSON)</option>
            <option value="GSTR2B">GSTR-2B (ITC Auto-Drafted JSON)</option>
            <option value="GSTR2A">GSTR-2A (Supplier Purchases JSON)</option>
            <option value="GSTR3B">GSTR-3B (Monthly Summary JSON)</option>
            <option value="CREDIT_LEDGER">Electronic Credit Ledger (ITC)</option>
            <option value="CASH_LEDGER">Electronic Cash Ledger</option>
            <option value="LIABILITY_LEDGER">Electronic Liability / Debit Ledger</option>
            <option value="PAYMENT_DETAILS">Payment / Challan Details (PMT-06)</option>
          </select>
          <input
            type="file"
            accept=".json,application/json"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              void file.text().then((txt) => setImportJsonText(txt));
            }}
            className="text-[11px] text-slate-300 file:mr-2 file:rounded file:border-0 file:bg-slate-800 file:px-2.5 file:py-1 file:text-xs file:text-white"
          />
          <button
            type="button"
            disabled={busy || !importJsonText.trim() || !tenantId || !entityId}
            onClick={handleRunGstImport}
            className="rounded bg-emerald-500 px-3 py-1.5 font-semibold text-slate-950 disabled:opacity-50"
          >
            {busy ? "Processing..." : "Match & Import into Books"}
          </button>
        </div>
        <textarea
          rows={3}
          value={importJsonText}
          onChange={(e) => setImportJsonText(e.target.value)}
          placeholder='Paste GST Portal JSON here (or upload .json file above), e.g. {"b2b": [...]} or {"igst": 12000, "cgst": 6000, "sgst": 6000, "cin": "PMT06..."}'
          className="w-full rounded border border-slate-800 bg-slate-900 px-2.5 py-1.5 font-mono text-[11px] text-slate-200"
        />
        {importReport && (
          <pre className="max-h-56 overflow-auto rounded border border-emerald-500/30 bg-slate-900 p-2.5 text-[11px] text-emerald-200">
            {JSON.stringify(importReport, null, 2)}
          </pre>
        )}
      </div>

      {gspResult && (
        <pre className="max-h-72 overflow-auto rounded-lg border border-slate-800 bg-slate-950 p-3 text-[11px] text-sky-200">
          {JSON.stringify(gspResult, null, 2)}
        </pre>
      )}
    </div>
  );
}

export function EntityModulesConfigCard({
  tenantId,
  entity,
  onSaved,
  onNotify,
  onError,
}: {
  tenantId: string;
  entity: Entity;
  onSaved: () => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const initialFlags = parseEntityFeatures(entity.feature_flags, entity.is_gst_registered);
  const [flags, setFlags] = useState<EntityFeatureFlags>(initialFlags);
  const [gstin, setGstin] = useState(entity.gstin ?? "");
  const [tan, setTan] = useState(entity.tan_number ?? "");
  const [branchAddress, setBranchAddress] = useState(entity.address ?? "");
  const [branchPincode, setBranchPincode] = useState(entity.pincode ?? "");
  const [fyStart, setFyStart] = useState(entity.financial_year_start || "2026-04-01");
  const [fyEnd, setFyEnd] = useState(entity.financial_year_end || "2027-03-31");
  const [booksFrom, setBooksFrom] = useState(
    entity.books_beginning_from || entity.financial_year_start || "2026-04-01"
  );
  const [ewayUser, setEwayUser] = useState(entity.eway_username ?? "");
  const [ewayApiKey, setEwayApiKey] = useState("");
  const [ewayPassword, setEwayPassword] = useState("");
  const [busy, setBusy] = useState(false);

  async function saveModules(override?: Partial<EntityFeatureFlags>) {
    setBusy(true);
    try {
      const merged = { ...flags, ...(override ?? {}) };
      setFlags(merged);
      const res = await fetch("/api/accounting/entities", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: entity.id,
          isGstRegistered: merged.gst,
          gstin,
          tanNumber: tan,
          address: branchAddress,
          pincode: branchPincode,
          financialYearStart: fyStart,
          financialYearEnd: fyEnd,
          booksBeginningFrom: booksFrom,
          syncLedgersEffectiveFrom: true,
          ewayUsername: ewayUser,
          ...(ewayApiKey.trim() ? { ewayApiKey } : {}),
          ...(ewayPassword.trim() ? { ewayPassword } : {}),
          featureFlags: merged,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to update modules");
      setEwayApiKey("");
      setEwayPassword("");
      onNotify(`Saved modules & credentials for ${entity.company_code} (${entity.name}).`);
      await onSaved();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Module update failed");
    } finally {
      setBusy(false);
    }
  }

  const toggleItems: Array<{ key: keyof EntityFeatureFlags; label: string; desc: string }> = [
    { key: "gst", label: "GST & E-Invoicing", desc: "Tax Invoice, Bill of Supply, GSTR-1/2A/2B/3B/9" },
    { key: "ewayBill", label: "E-Way Bill", desc: "1-Click EWB using saved API Key & NIC Password" },
    { key: "tds", label: "TDS Applicability", desc: "TDS deduction + Challan 281 + FVU 26Q/27Q" },
    { key: "tcs", label: "TCS Applicability", desc: "TCS 206C(1)/206C(1H) + FVU 27EQ" },
    { key: "incomeTax", label: "Income Tax ML", desc: "40A(3)/269ST alerts & WDV Depreciation" },
    { key: "manufacturing", label: "Manufacturing", desc: "Production vouchers & Process WIP ledgers" },
    { key: "bom", label: "Bill of Material (BOM)", desc: "Multi-stage raw material recipes" },
    { key: "jobWork", label: "Job Work", desc: "Third-party job worker processing & challan" },
    { key: "batchTracking", label: "Batch-Wise Stock", desc: "Batch lot numbers on production & stock" },
    { key: "payroll", label: "Payroll (EPF/ESI)", desc: "Monthly salary, EPF 12% & ESI runs" },
  ];

  return (
    <div className="rounded-lg border border-slate-800 bg-slate-950 p-4 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-medium text-white">
            <span className="font-mono text-emerald-300">{entity.company_code}</span> — {entity.name}
          </div>
          <div className="text-[11px] text-slate-400">
            Core active by default: Purchase, Sale, Journal, Bank • Toggle Yes/No below per requirement:
          </div>
        </div>
        <button
          type="button"
          disabled={busy}
          onClick={() => saveModules()}
          className="rounded-lg bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-slate-950"
        >
          {busy ? "Saving..." : "Save Modules & Credentials"}
        </button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs pt-1">
        <div>
          <label className="block text-[10px] text-slate-400 mb-0.5">Financial Year Begins</label>
          <input
            type="date"
            value={fyStart}
            onChange={(e) => setFyStart(e.target.value)}
            className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-white font-mono"
          />
        </div>
        <div>
          <label className="block text-[10px] text-slate-400 mb-0.5">Yearly Books Close (FY End)</label>
          <input
            type="date"
            value={fyEnd}
            onChange={(e) => setFyEnd(e.target.value)}
            className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-white font-mono"
          />
        </div>
        <div>
          <label className="block text-[10px] text-emerald-300 font-semibold mb-0.5">
            Books Starting Date (Commencement)
          </label>
          <input
            type="date"
            value={booksFrom}
            onChange={(e) => setBooksFrom(e.target.value)}
            className="w-full rounded border border-emerald-500/40 bg-slate-900 px-2.5 py-1 text-white font-mono"
          />
        </div>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
        {toggleItems.map((item) => {
          const active = flags[item.key];
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setFlags((prev) => ({ ...prev, [item.key]: !prev[item.key] }))}
              className={`rounded-lg border px-2.5 py-2 text-left transition ${
                active
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
                  : "border-slate-800 bg-slate-900/60 text-slate-400"
              }`}
            >
              <div className="flex items-center justify-between text-xs font-medium">
                <span>{item.label}</span>
                <span className="font-mono text-[10px]">{active ? "YES" : "NO"}</span>
              </div>
              <div className="text-[10px] opacity-75 truncate">{item.desc}</div>
            </button>
          );
        })}
      </div>

      {(flags.gst || flags.ewayBill || flags.tds || flags.tcs) && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 pt-2 border-t border-slate-800 text-xs">
          <input
            value={branchAddress}
            onChange={(e) => setBranchAddress(e.target.value)}
            placeholder="Dispatch Branch Address (for Bill & EWB)"
            className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
          />
          <input
            value={branchPincode}
            onChange={(e) => setBranchPincode(normalizePincode(e.target.value))}
            maxLength={6}
            placeholder="Dispatch PIN Code (6-digit, e.g. 110001)"
            className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white font-mono"
          />
          {flags.gst && (
            <input
              value={gstin}
              onChange={(e) => setGstin(e.target.value)}
              placeholder="Enter 15-char GSTIN to activate GST"
              className="rounded border border-emerald-500/30 bg-slate-900 px-2.5 py-1.5 text-white uppercase font-mono"
            />
          )}
          {(flags.tds || flags.tcs) && (
            <input
              value={tan}
              onChange={(e) => setTan(e.target.value)}
              placeholder="TAN Number (for TDS/TCS & FVU)"
              className="rounded border border-amber-500/30 bg-slate-900 px-2.5 py-1.5 text-white uppercase font-mono"
            />
          )}
          {flags.ewayBill && (
            <>
              <input
                value={ewayUser}
                onChange={(e) => setEwayUser(e.target.value)}
                placeholder="E-Way NIC Username (Saved)"
                className="rounded border border-sky-500/30 bg-slate-900 px-2.5 py-1.5 text-white"
              />
              <input
                type="password"
                value={ewayPassword}
                onChange={(e) => setEwayPassword(e.target.value)}
                placeholder={
                  entity.eway_password_enc === "SAVED"
                    ? "Password: SAVED (enter only to change)"
                    : "E-Way NIC Password (Saved Encrypted)"
                }
                className="rounded border border-sky-500/30 bg-slate-900 px-2.5 py-1.5 text-white"
              />
              <input
                type="password"
                value={ewayApiKey}
                onChange={(e) => setEwayApiKey(e.target.value)}
                placeholder={
                  entity.eway_api_key_enc
                    ? `API Key Saved (${entity.eway_api_key_enc})`
                    : "E-Way GSP API Key (optional custom key)"
                }
                className="sm:col-span-2 rounded border border-sky-500/30 bg-slate-900 px-2.5 py-1.5 text-white"
              />
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function ManufacturingPanel({
  tenantId,
  entity,
  boms,
  orders,
  onRefresh,
  onNotify,
  onError,
}: {
  tenantId: string;
  entity: Entity;
  boms: ManufacturingBom[];
  orders: ManufacturingOrder[];
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const flags = parseEntityFeatures(entity.feature_flags, entity.is_gst_registered);
  const [bomCode, setBomCode] = useState("BOM-01");
  const [finishedName, setFinishedName] = useState("Steel Gearbox Assembly");
  const [rawItemName, setRawItemName] = useState("Mild Steel Sheet");
  const [rawQty, setRawQty] = useState("10");
  const [rawRate, setRawRate] = useState("500");
  const [stages, setStages] = useState("Cutting,Machining,Assembly,QC");

  const [selectedBomId, setSelectedBomId] = useState(boms[0]?.id ?? "");
  const [orderMode, setOrderMode] = useState<"PROCESS" | "JOB_WORK" | "BATCH">(
    flags.jobWork && !flags.manufacturing ? "JOB_WORK" : flags.batchTracking ? "BATCH" : "PROCESS"
  );
  const [batchNo, setBatchNo] = useState("BATCH-2026-01");
  const [jobWorkerName, setJobWorkerName] = useState("");
  const [processStage, setProcessStage] = useState("Assembly -> Finished");
  const [outputQty, setOutputQty] = useState("10");
  const [rawCost, setRawCost] = useState("5000");
  const [convCost, setConvCost] = useState("1200");
  const [busy, setBusy] = useState(false);

  async function handleCreateBom(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/accounting/manufacturing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_bom",
          tenantId,
          entityId: entity.id,
          bomCode,
          finishedProductName: finishedName,
          components: [{ itemName: rawItemName, qty: Number(rawQty) || 1, unit: "KG", rate: Number(rawRate) || 0 }],
          processStages: stages.split(",").map((s) => s.trim()).filter(Boolean),
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to create BOM");
      onNotify(`BOM ${json.bom.bom_code} created for ${json.bom.finished_product_name}`);
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "BOM failed");
    } finally {
      setBusy(false);
    }
  }

  async function handlePostOrder(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/accounting/manufacturing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "post_order",
          tenantId,
          entityId: entity.id,
          bomId: selectedBomId || null,
          orderMode,
          batchNo: flags.batchTracking ? batchNo : "",
          jobWorkerName: orderMode === "JOB_WORK" ? jobWorkerName : "",
          processStage,
          outputQty: Number(outputQty) || 1,
          rawMaterialCost: Number(rawCost) || 0,
          conversionCost: Number(convCost) || 0,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Manufacturing posting failed");
      onNotify(`Manufacturing Entry ${json.order.order_no} posted (${orderMode}) with Double-Entry Voucher.`);
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Order failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-emerald-500/30 bg-slate-900/70 p-4 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 text-white font-semibold">
          <Factory className="h-4 w-4 text-emerald-400" /> PP01 — Modular Manufacturing ({entity.company_code})
        </div>
        <div className="flex flex-wrap gap-2">
          <span className="rounded bg-slate-950 border border-slate-800 px-2 py-0.5 text-slate-300">
            BOM: {flags.bom ? "ON" : "OFF"}
          </span>
          <span className="rounded bg-slate-950 border border-slate-800 px-2 py-0.5 text-slate-300">
            Job Work: {flags.jobWork ? "ON" : "OFF"}
          </span>
          <span className="rounded bg-slate-950 border border-slate-800 px-2 py-0.5 text-slate-300">
            Batch Tracking: {flags.batchTracking ? "ON" : "OFF"}
          </span>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {flags.bom && (
          <form onSubmit={handleCreateBom} className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3 text-xs">
            <h3 className="text-sm font-semibold text-white">Bill of Materials (BOM) Builder</h3>
            <div className="grid grid-cols-2 gap-2">
              <input value={bomCode} onChange={(e) => setBomCode(e.target.value)} placeholder="BOM Code" className="rounded border border-slate-700 bg-slate-950 px-2.5 py-2 text-white" />
              <input value={finishedName} onChange={(e) => setFinishedName(e.target.value)} placeholder="Finished Product" className="rounded border border-slate-700 bg-slate-950 px-2.5 py-2 text-white" />
              <input value={rawItemName} onChange={(e) => setRawItemName(e.target.value)} placeholder="Raw Material" className="rounded border border-slate-700 bg-slate-950 px-2.5 py-2 text-white" />
              <div className="flex gap-1">
                <input type="number" value={rawQty} onChange={(e) => setRawQty(e.target.value)} placeholder="Qty" className="w-1/2 rounded border border-slate-700 bg-slate-950 px-2 py-2 text-white" />
                <input type="number" value={rawRate} onChange={(e) => setRawRate(e.target.value)} placeholder="Rate" className="w-1/2 rounded border border-slate-700 bg-slate-950 px-2 py-2 text-white" />
              </div>
              <input value={stages} onChange={(e) => setStages(e.target.value)} placeholder="Process stages (comma separated)" className="col-span-2 rounded border border-slate-700 bg-slate-950 px-2.5 py-2 text-white" />
            </div>
            <button type="submit" disabled={busy} className="w-full rounded-lg bg-emerald-500 py-2 font-semibold text-slate-950">
              Save BOM Recipe
            </button>
          </form>
        )}

        <form onSubmit={handlePostOrder} className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3 text-xs">
          <h3 className="text-sm font-semibold text-white">Post Manufacturing / Process / Job Work Entry</h3>
          <div className="grid grid-cols-2 gap-2">
            <select value={orderMode} onChange={(e) => setOrderMode(e.target.value as typeof orderMode)} className="rounded border border-slate-700 bg-slate-950 px-2.5 py-2 text-white">
              <option value="PROCESS">Process-by-Process</option>
              {flags.jobWork && <option value="JOB_WORK">Job Work Entry</option>}
              {flags.batchTracking && <option value="BATCH">Batch-Wise Production</option>}
            </select>
            <select value={selectedBomId} onChange={(e) => setSelectedBomId(e.target.value)} className="rounded border border-slate-700 bg-slate-950 px-2.5 py-2 text-white">
              <option value="">Direct Production (No BOM)</option>
              {boms.map((b) => (
                <option key={b.id} value={b.id}>{b.bom_code} — {b.finished_product_name}</option>
              ))}
            </select>
            <input value={processStage} onChange={(e) => setProcessStage(e.target.value)} placeholder="Process Stage" className="rounded border border-slate-700 bg-slate-950 px-2.5 py-2 text-white" />
            <input type="number" value={outputQty} onChange={(e) => setOutputQty(e.target.value)} placeholder="Output Qty" className="rounded border border-slate-700 bg-slate-950 px-2.5 py-2 text-white font-mono" />
            <input type="number" value={rawCost} onChange={(e) => setRawCost(e.target.value)} placeholder="Raw Material Cost (₹)" className="rounded border border-slate-700 bg-slate-950 px-2.5 py-2 text-white font-mono" />
            <input type="number" value={convCost} onChange={(e) => setConvCost(e.target.value)} placeholder="Job / Conversion Cost (₹)" className="rounded border border-slate-700 bg-slate-950 px-2.5 py-2 text-white font-mono" />
            {flags.batchTracking && (
              <input value={batchNo} onChange={(e) => setBatchNo(e.target.value)} placeholder="Batch No (BATCH-01)" className="rounded border border-sky-500/30 bg-slate-950 px-2.5 py-2 text-white font-mono" />
            )}
            {orderMode === "JOB_WORK" && (
              <input value={jobWorkerName} onChange={(e) => setJobWorkerName(e.target.value)} placeholder="Job Worker Party Name" className="rounded border border-amber-500/30 bg-slate-950 px-2.5 py-2 text-white" />
            )}
          </div>
          <button type="submit" disabled={busy} className="w-full rounded-lg bg-sky-500 py-2 font-semibold text-slate-950">
            Post Manufacturing Ledger & Voucher
          </button>
        </form>
      </div>

      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-2">
        <h4 className="text-xs font-semibold text-white">Production &amp; Job Work Ledger ({orders.length})</h4>
        <div className="space-y-1.5 max-h-56 overflow-y-auto text-xs">
          {orders.map((o) => (
            <div key={o.id} className="rounded border border-slate-800 bg-slate-950 px-3 py-2 flex justify-between">
              <div>
                <span className="font-mono text-emerald-300">{o.order_no}</span> [{o.order_mode}] • {o.process_stage}
                {o.batch_no ? ` • Batch: ${o.batch_no}` : ""}
                {o.job_worker_name ? ` • Worker: ${o.job_worker_name}` : ""}
              </div>
              <div className="font-mono text-white">
                Qty {o.output_qty} • ₹{(Number(o.raw_material_cost) + Number(o.conversion_cost)).toFixed(2)}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export function TdsFvuPanel({ tenantId }: { tenantId: string }) {
  const [formType, setFormType] = useState<"26Q" | "27Q" | "27EQ">("26Q");
  const [quarter, setQuarter] = useState<"Q1" | "Q2" | "Q3" | "Q4">("Q3");
  const [result, setResult] = useState<{
    fileName?: string;
    fvuPreview?: string;
    warnings?: string[];
    recordCount?: number;
    totalTax?: number;
    archivedS3Key?: string | null;
  } | null>(null);
  const [busy, setBusy] = useState(false);

  async function generateFvu(archive = false) {
    setBusy(true);
    try {
      const res = await fetch(`/api/accounting/fvu?tenantId=${tenantId}&form=${formType}&quarter=${quarter}&archive=${archive}`);
      const json = await res.json();
      setResult(json);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-amber-500/30 bg-slate-900/70 p-5 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <Shield className="h-4 w-4 text-amber-400" /> Direct TDS / TCS FVU File Generator (Form 26Q / 27Q / 27EQ)
          </h3>
          <p className="text-slate-400">
            Generates Protean / TIN-NSDL pipe-delimited FVU input file directly from Challan 281 records for portal upload.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select value={formType} onChange={(e) => setFormType(e.target.value as typeof formType)} className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white">
            <option value="26Q">Form 26Q (TDS Domestic)</option>
            <option value="27Q">Form 27Q (TDS NRI)</option>
            <option value="27EQ">Form 27EQ (TCS)</option>
          </select>
          <select value={quarter} onChange={(e) => setQuarter(e.target.value as typeof quarter)} className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white">
            <option value="Q1">Q1</option>
            <option value="Q2">Q2</option>
            <option value="Q3">Q3</option>
            <option value="Q4">Q4</option>
          </select>
          <button type="button" disabled={busy} onClick={() => generateFvu(true)} className="rounded bg-amber-500 px-3 py-1.5 font-semibold text-slate-950">
            {busy ? "Building..." : "Generate FVU & Save S3"}
          </button>
          <a
            href={`/api/accounting/fvu?tenantId=${tenantId}&form=${formType}&quarter=${quarter}&download=true`}
            className="rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-white"
          >
            Download .TXT/.FVU
          </a>
        </div>
      </div>
      {result && (
        <div className="space-y-2">
          <div className="text-emerald-300">
            File: {result.fileName} • Deductees: {result.recordCount} • Total Tax: ₹{(result.totalTax ?? 0).toFixed(2)}
            {result.archivedS3Key ? ` • Archived S3: ${result.archivedS3Key}` : ""}
          </div>
          {(result.warnings ?? []).map((w, i) => (
            <div key={i} className="rounded bg-amber-500/10 border border-amber-500/30 px-2.5 py-1 text-amber-200">
              {w}
            </div>
          ))}
          <pre className="max-h-40 overflow-auto rounded border border-slate-800 bg-slate-950 p-2.5 text-[11px] text-slate-300">
            {result.fvuPreview}
          </pre>
        </div>
      )}
    </div>
  );
}
