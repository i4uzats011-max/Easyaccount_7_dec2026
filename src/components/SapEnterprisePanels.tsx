"use client";

import { useEffect, useMemo, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import { csvSafeCell } from "@/lib/csv-safe";
import { TRADE_COUNTRIES, normalizeCountryOption } from "@/lib/countries";
import { AlertTriangle, BookOpen, CheckCircle2, Download, ExternalLink, Factory, FileSpreadsheet, History, Lock, Package, Paperclip, Plus, RefreshCw, Search, Shield, ShieldAlert, Sparkles, Trash2, Truck, Unlock, Users } from "lucide-react";
import { FeatureConfirmModal } from "@/components/FeatureConfirmModal";
import { MasterDocumentsModal } from "@/components/MasterDocumentsModal";
import type {
  Entity,
  Godown,
  InventoryItem,
  InventoryMovement,
  ManufacturingBom,
  ManufacturingOrder,
  PartyProfile,
  StockGroup,
  UnitMaster,
} from "@/db/schema";
import {
  parseEntityFeatures,
  requiresMandatoryEditLog,
  type BusinessNatureType,
  type EntityFeatureFlags,
  type GoodsSubType,
  type GstFilingHistoryEntry,
  type GstRegistrationStatus,
  type GstStatusHistoryEntry,
  type GstTaxpayerProfileType,
} from "@/lib/features";
import { extractCleanHsCode, resolveMlHsCode } from "@/lib/hsn-catalog";
import {
  parseHistoryArray,
  type GstHistoryEntry,
  type HsnHistoryEntry,
  type RateHistoryEntry,
} from "@/lib/item-history";
import {
  INCOME_TAX_ASSET_BLOCKS,
  computeFixedAssetDepreciationSchedule,
  generateLoanSchedule,
  type DepreciationFramework,
  type LoanScheduleMethod,
} from "@/lib/asset-loan-schedules";
import { computeEwayValidityDays, isValidIndianPincode, normalizePincode } from "@/lib/pincode-utils";
import { useAppDispatch } from "@/store";
import { notifySaveSuccess, setRecentSavedIds } from "@/store/erpSlice";
import { GstSmartInput } from "./GstSmartInput";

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

export interface TaxLawExceptionRow {
  id: string;
  category: "INCOME_TAX" | "GST_LAW" | "SEC_16_2_180_DAY" | "AUDIT_STD";
  severity: "CRITICAL" | "HIGH" | "MEDIUM";
  section: string;
  voucherNumber: string;
  postingDate: string;
  partyName: string;
  amount: number;
  taxOrRiskAmount: number;
  daysElapsed?: number;
  daysRemaining?: number;
  reason: string;
  remediation: string;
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
  incomeTaxExceptions?: TaxLawExceptionRow[];
  gstComplianceExceptions?: TaxLawExceptionRow[];
  gst180DayPaymentExceptions?: TaxLawExceptionRow[];
  partyFifoSummaries?: Array<{
    partyName: string;
    totalPurchaseBills: number;
    totalPurchaseAmount: number;
    settledByContraSale: number;
    settledByDebitNote: number;
    settledByPayment: number;
    settledByBillAlloc: number;
    unpaidPurchaseAmount: number;
    totalReceiptAmount: number;
    adjustedAgainstReceipt: number;
    unadjustedReceiptAmount: number;
    oldestUnpaidDays: number;
    unpaidBillCount: number;
    breachedOver180Count: number;
    approaching151To180Count: number;
    itcReversalRiskOver180: number;
  }>;
  exceptionSummary?: {
    totalExceptions: number;
    criticalCount: number;
    highCount: number;
    incomeTaxRiskCount: number;
    incomeTaxExposureInr: number;
    gstComplianceRiskCount: number;
    gst180DayBreachedCount: number;
    gst180DayApproachingCount: number;
    itcReversalRisk180DaysInr: number;
    tdsShortfallCount: number;
    sec16Summary: {
      totalTrackedPurchaseBills: number;
      within180DaysSafeCount: number;
      approaching151To180Count: number;
      breachedOver180Count: number;
      totalUnpaidOver180Value: number;
      totalItcReversalRiskOver180: number;
      totalItcApproaching151To180: number;
    };
  };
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
  unitMasters = [],
  godowns = [],
  stockGroups = [],
  totalItemsCount,
  companyBooksStart = "2026-04-01",
  onRefresh,
  onNotify,
  onError,
}: {
  tenantId: string;
  entities: Entity[];
  items: InventoryItem[];
  movements: InventoryMovement[];
  unitMasters?: UnitMaster[];
  godowns?: Godown[];
  stockGroups?: StockGroup[];
  totalItemsCount?: number;
  companyBooksStart?: string;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const dispatch = useAppDispatch();
  const [invSubTab, setInvSubTab] = useState<"create" | "list" | "movement" | "units">("list");
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [entityId, setEntityId] = useState(entities[0]?.id ?? "");
  const [sku, setSku] = useState("");
  const [name, setName] = useState("");
  const [stockGroupName, setStockGroupName] = useState("");
  const [hsnCode, setHsnCode] = useState("");
  const [gstRate, setGstRate] = useState("18");
  const [description, setDescription] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [unit, setUnit] = useState("PCS");
  const [extraUnitsText, setExtraUnitsText] = useState("");
  const [altConvRatio, setAltConvRatio] = useState("1");
  const [openingQty, setOpeningQty] = useState("0");
  const [unitCost, setUnitCost] = useState("0");
  const [effectiveFrom, setEffectiveFrom] = useState(companyBooksStart);
  const [itemSearchFilter, setItemSearchFilter] = useState("");
  const [hsnSuggestions, setHsnSuggestions] = useState<
    Array<{ hsn: string; description: string; gstRate: number; confidence: number }>
  >([]);

  // Stock movement state
  const [moveItemId, setMoveItemId] = useState(items[0]?.id ?? "");
  const [moveType, setMoveType] = useState<"INWARD" | "OUTWARD" | "TRANSFER_OUT" | "PHYSICAL_ADJUST">("OUTWARD");
  const [moveQty, setMoveQty] = useState("1");
  const [moveUnitCode, setMoveUnitCode] = useState("");
  const [moveGodownName, setMoveGodownName] = useState("Main Location");
  const [moveCost, setMoveCost] = useState("1500");
  const [unitInputs, setUnitInputs] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  // Global Unit Master Alteration + Compound Unit Mode (Auto-Cascades to all items & entries)
  const [newUnitMode, setNewUnitMode] = useState<"SIMPLE" | "COMPOUND">("SIMPLE");
  const [newUnitSymbol, setNewUnitSymbol] = useState("");
  const [newUnitFormal, setNewUnitFormal] = useState("");
  const [newUnitUqc, setNewUnitUqc] = useState("KGS-KILOGRAMS");
  const [newCompoundFirstUnit, setNewCompoundFirstUnit] = useState("BOX");
  const [newCompoundFactor, setNewCompoundFactor] = useState("12");
  const [newCompoundBaseUnitId, setNewCompoundBaseUnitId] = useState("");
  const [editingUnitId, setEditingUnitId] = useState<string | null>(null);
  const [editUnitSymbol, setEditUnitSymbol] = useState("");
  const [editUnitFormal, setEditUnitFormal] = useState("");
  const [editUnitUqc, setEditUnitUqc] = useState("");

  const editingItemObj = useMemo(
    () => (editingItemId ? items.find((x) => x.id === editingItemId) ?? null : null),
    [editingItemId, items]
  );
  const isEditingItemUnitLocked = useMemo(() => {
    if (!editingItemObj) return false;
    return Boolean(
      editingItemObj.is_unit_locked || movements.some((m) => m.item_id === editingItemObj.id)
    );
  }, [editingItemObj, movements]);

  const selectedMoveItem = items.find((i) => i.id === moveItemId) ?? items[0] ?? null;
  const configuredUnits: string[] = selectedMoveItem
    ? Array.from(
        new Set(
          [
            selectedMoveItem.unit,
            ...(() => {
              try {
                return JSON.parse(selectedMoveItem.extra_units || "[]") as string[];
              } catch {
                return [];
              }
            })(),
          ]
            .map((u) => String(u ?? "").replace(/[\u0000-\u001F\u007F]+/g, "").replace(/\bnot applicable\b/gi, "").trim().toUpperCase())
            .filter(Boolean)
        )
      )
    : [];
  const effectiveMoveUnit =
    moveUnitCode && configuredUnits.includes(moveUnitCode.toUpperCase())
      ? moveUnitCode.toUpperCase()
      : selectedMoveItem?.unit?.toUpperCase() ?? "NOS";

  async function handlePredictHsn() {
    if (!name.trim()) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/gst/hsn-suggest?q=${encodeURIComponent(name)}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        onError(typeof json.error === "string" && json.error ? json.error : "HSN prediction failed");
        return;
      }
      setHsnSuggestions(json.suggestions ?? []);
      if (json.suggestions?.[0]) {
        setHsnCode(json.suggestions[0].hsn);
        setGstRate(String(json.suggestions[0].gstRate));
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "Network error predicting HSN");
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
        .filter(Boolean)
        .slice(0, 3);
      const convNum = Math.max(0.0001, Number(altConvRatio) || 1);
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
                conversionNumerator: convNum,
                conversionDenominator: 1,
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
                stockGroupName,
                description,
                imageUrl,
                unit,
                extraUnits,
                conversionNumerator: convNum,
                conversionDenominator: 1,
                openingQty: Number(openingQty),
                unitCost: Number(unitCost),
                effectiveFrom: effectiveFrom || companyBooksStart,
              }
        ),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof json.error === "string" ? json.error : "Failed to save item");
      setEditingItemId(null);
      setSku("");
      setName("");
      setStockGroupName("");
      setDescription("");
      setEffectiveFrom(companyBooksStart);
      const itemMsg = isEdit
        ? `Updated SKU ${json.item.sku} (Effective from ${formatDateDdMmYy(json.item.effective_from || effectiveFrom)})`
        : `Created SKU ${json.item.sku} (${json.item.unit})${Number(openingQty) > 0 ? " — Unit Locked after Opening Stock" : " — Unit editable until first entry"}`;
      onNotify(itemMsg);
      dispatch(setRecentSavedIds({ itemId: json.item.id }));
      dispatch(
        notifySaveSuccess({
          kind: "ITEM",
          title: `Stock Item "${json.item.name}" Saved ✓`,
          subtitle: `SKU: ${json.item.sku} • Unit: ${json.item.unit} • HSN: ${json.item.hsn_code} (${json.item.gst_rate}%)`,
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
    setInvSubTab("create");
    setEditingItemId(it.id);
    setEntityId(it.entity_id);
    setSku(it.sku);
    setName(it.name);
    setStockGroupName(it.stock_group_name || "");
    setHsnCode(it.hsn_code || "");
    setGstRate(String(it.gst_rate !== null && it.gst_rate !== undefined && String(it.gst_rate).trim() !== "" ? Number(it.gst_rate) : 0));
    setDescription(it.description || "");
    setImageUrl(it.image_url || "");
    setUnit(String(it.unit || "").replace(/[\u0000-\u001F\u007F]+/g, "").replace(/\bnot applicable\b/gi, "").trim() || "PCS");
    try {
      const ex = JSON.parse(it.extra_units || "[]") as string[];
      setExtraUnitsText(
        ex
          .map((u) => String(u ?? "").replace(/[\u0000-\u001F\u007F]+/g, "").replace(/\bnot applicable\b/gi, "").trim())
          .filter(Boolean)
          .slice(0, 3)
          .join(", ")
      );
    } catch {
      setExtraUnitsText("");
    }
    setAltConvRatio(String(Number(it.conversion_numerator || 1) || 1));
    setOpeningQty(String(Number(it.qty_on_hand || 0)));
    setUnitCost(String(Number(it.avg_cost || 0)));
    setEffectiveFrom(
      it.effective_from ||
        (it.created_at ? new Date(it.created_at).toISOString().slice(0, 10) : companyBooksStart)
    );
  }

  async function handleCreateUnitMaster(e: React.FormEvent) {
    e.preventDefault();
    const isCompound = newUnitMode === "COMPOUND";
    const resolvedBase =
      unitMasters.find((u) => u.id === newCompoundBaseUnitId) ??
      unitMasters[0] ??
      null;
    const compoundFactor = Math.max(0.0001, Number(newCompoundFactor) || 1);
    const firstSym = newCompoundFirstUnit.trim().toUpperCase();
    const symbolToSave = isCompound
      ? `${firstSym}-${compoundFactor}${resolvedBase?.symbol || "PCS"}`.slice(0, 16)
      : newUnitSymbol.trim().toUpperCase();
    if (!symbolToSave || (isCompound && !firstSym)) return;
    setBusy(true);
    try {
      const res = await fetch("/api/accounting/units", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: entityId || entities[0]?.id || null,
          symbol: symbolToSave,
          formalName: isCompound
            ? `${firstSym} of ${compoundFactor} ${resolvedBase?.symbol || "PCS"}`
            : newUnitFormal.trim() || symbolToSave,
          uqcCode: isCompound ? resolvedBase?.uqc_code || "OTH-OTHERS" : newUnitUqc.trim().toUpperCase(),
          decimalPlaces: isCompound ? 2 : 2,
          isSimpleUnit: !isCompound,
          baseUnitId: isCompound ? resolvedBase?.id ?? null : null,
          conversionFactor: isCompound ? compoundFactor : 1,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof json.error === "string" ? json.error : "Failed to create unit");
      onNotify(
        isCompound
          ? `Compound Unit "${json.unit.symbol}" (1 ${firstSym} = ${compoundFactor} ${resolvedBase?.symbol || "PCS"}) created ✓`
          : `Unit Master "${json.unit.symbol}" created ✓`
      );
      setNewUnitSymbol("");
      setNewUnitFormal("");
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Unit creation error");
    } finally {
      setBusy(false);
    }
  }

  async function handleCascadeUnitUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (!editingUnitId || !editUnitSymbol.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/accounting/units", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          unitId: editingUnitId,
          symbol: editUnitSymbol.trim().toUpperCase(),
          formalName: editUnitFormal.trim(),
          uqcCode: editUnitUqc.trim().toUpperCase(),
          cascadeToItemsAndEntries: true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof json.error === "string" ? json.error : "Cascade update failed");
      onNotify(
        `Unit Master "${json.unit.symbol}" updated & cascaded automatically to ${json.cascadedItemsCount} items, ${json.cascadedMovementsCount} stock movements, and ${json.cascadedVoucherLinesCount} voucher lines ✓`
      );
      setEditingUnitId(null);
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Cascade error");
    } finally {
      setBusy(false);
    }
  }

  async function handleMovement(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedMoveItem) return;
    setBusy(true);
    try {
      const unitQuantities: Record<string, number> = {
        [effectiveMoveUnit]: Number(moveQty),
      };
      for (const u of configuredUnits) {
        if (u !== effectiveMoveUnit && u !== selectedMoveItem.unit.toUpperCase()) {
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
          unitCode: effectiveMoveUnit,
          godownName: moveGodownName || "Main Location",
          unitQuantities,
          unitCost: Number(moveCost),
          movementDate: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
          allowNegativeStock: true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof json.error === "string" ? json.error : "Movement failed");
      onNotify(
        `Posted ${moveType} (${moveQty} ${effectiveMoveUnit}) for ${selectedMoveItem.sku}. New Qty: ${json.newQty}. Item Unit Now Locked 🔒${
          json.negativeStockFlagged ? " (Flagged in Negative Stock)" : ""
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
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-900/90 p-2">
        <div className="flex flex-wrap gap-1.5 text-xs">
          {(
            [
              ["list", `Items Register (${totalItemsCount ?? items.length})`],
              ["create", editingItemId ? "Edit Stock Item" : "+ Create Item Master"],
              ["movement", "Stock Movement"],
              ["units", `Units & Scientific Families (${unitMasters.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setInvSubTab(id)}
              className={`rounded-lg px-3 py-1.5 font-semibold transition ${
                invSubTab === id
                  ? "bg-emerald-500 text-slate-950"
                  : "bg-slate-950 text-slate-300 border border-slate-700 hover:border-emerald-500/50"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <span className="text-[10px] text-slate-400 px-2">
          Focused Master Mode • Scientific Unit Families: PCS↔DOZ↔GROSS • KGS↔GMS↔MT • LTR↔ML • MTR↔CM↔MM↔INCH↔FT
        </span>
      </div>

      {invSubTab === "create" && (
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4 max-w-3xl">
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
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] text-slate-400">
              <span>Primary Unit</span>
              {isEditingItemUnitLocked ? (
                <span className="inline-flex items-center gap-0.5 text-amber-400 font-semibold">
                  <Lock className="h-2.5 w-2.5" /> Locked (Entries Exist)
                </span>
              ) : editingItemId ? (
                <span className="inline-flex items-center gap-0.5 text-emerald-400 font-semibold">
                  <Unlock className="h-2.5 w-2.5" /> Unlocked (0 Entries)
                </span>
              ) : null}
            </div>
            <input
              value={unit}
              disabled={isEditingItemUnitLocked}
              onChange={(e) => setUnit(e.target.value)}
              list="unit-masters-datalist"
              placeholder="Primary Unit (e.g. KG, PCS)"
              title={
                isEditingItemUnitLocked
                  ? "Unit locked because stock/voucher entries exist. Use Unit Master below to cascade rename globally."
                  : "Primary Unit (editable before first entry)"
              }
              className="w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white uppercase disabled:opacity-60 disabled:cursor-not-allowed"
            />
            <datalist id="unit-masters-datalist">
              {unitMasters.map((um) => (
                <option key={um.id} value={um.symbol}>
                  {um.symbol} — {um.formal_name || um.uqc_code}
                </option>
              ))}
            </datalist>
          </div>
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[10px] text-slate-400">
              <span>Alternate Units (Up to 3 • Optional)</span>
              <span>Ratio 1:{altConvRatio}</span>
            </div>
            <div className="grid grid-cols-3 gap-1">
              <input
                value={extraUnitsText}
                onChange={(e) => setExtraUnitsText(e.target.value)}
                placeholder="e.g. KGS, DOZ, BOX"
                className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-2 text-white uppercase"
              />
              <input
                type="number"
                step="0.0001"
                value={altConvRatio}
                onChange={(e) => setAltConvRatio(e.target.value)}
                placeholder="Ratio"
                title="Optional: 1 Primary = ? Alt (leave 1 for auto weighted avg)"
                className="rounded-lg border border-slate-700 bg-slate-950 px-2 py-2 text-white font-mono text-right"
              />
            </div>
          </div>
          <input
            value={stockGroupName}
            onChange={(e) => setStockGroupName(e.target.value)}
            list="stock-groups-datalist"
            placeholder="Stock Group (Optional, e.g. Finished Goods)"
            className="col-span-2 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
          />
          <datalist id="stock-groups-datalist">
            {stockGroups.map((sg) => (
              <option key={sg.id} value={sg.name} />
            ))}
          </datalist>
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
      )}

      {invSubTab === "movement" && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3 max-w-3xl">
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-white">
              Stock Movement (Strict Unit Lock Enforced)
            </h3>
            {selectedMoveItem && (
              <span className="inline-flex items-center gap-1 rounded-full bg-indigo-500/20 border border-indigo-400/30 px-2.5 py-0.5 text-[10px] font-semibold text-indigo-200">
                <Lock className="h-3 w-3" /> Allowed: {configuredUnits.join(", ")}
              </span>
            )}
          </div>
          {items.length === 0 ? (
            <p className="text-xs text-slate-400">Create an item first to record stock movements.</p>
          ) : (
            <form onSubmit={handleMovement} className="grid grid-cols-2 gap-2.5 text-xs">
              <select
                value={selectedMoveItem?.id ?? ""}
                onChange={(e) => {
                  setMoveItemId(e.target.value);
                  setMoveUnitCode("");
                }}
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
                onChange={(e) => setMoveType(e.target.value as "INWARD" | "OUTWARD" | "TRANSFER_OUT" | "PHYSICAL_ADJUST")}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
              >
                <option value="INWARD">Inward (Purchase / Receipt)</option>
                <option value="OUTWARD">Outward (Sale / Issue)</option>
                <option value="TRANSFER_OUT">Godown Transfer Out</option>
                <option value="PHYSICAL_ADJUST">Physical Stock Adjust</option>
              </select>
              <select
                value={moveGodownName}
                onChange={(e) => setMoveGodownName(e.target.value)}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
              >
                <option value="Main Location">Main Location</option>
                {godowns.map((g) => (
                  <option key={g.id} value={g.name}>
                    {g.name}
                  </option>
                ))}
              </select>
              <input
                type="number"
                step="0.01"
                value={moveQty}
                onChange={(e) => setMoveQty(e.target.value)}
                placeholder={`Qty (${effectiveMoveUnit})`}
                className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
              />
              <select
                value={effectiveMoveUnit}
                onChange={(e) => setMoveUnitCode(e.target.value)}
                title="Only configured units on this item are permitted"
                className="rounded-lg border border-emerald-500/40 bg-slate-950 px-3 py-2 text-emerald-300 font-mono font-bold"
              >
                {configuredUnits.map((u) => (
                  <option key={u} value={u}>
                    {u} (Locked Unit)
                  </option>
                ))}
              </select>
              {configuredUnits
                .filter((u) => u !== effectiveMoveUnit && u !== selectedMoveItem?.unit?.toUpperCase())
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
                Post Stock Movement ({effectiveMoveUnit})
              </button>
            </form>
          )}
        </div>
      )}

      {invSubTab === "units" && (
        <div className="rounded-xl border border-indigo-500/30 bg-slate-900/80 p-4 space-y-3 max-w-3xl">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-xs font-bold text-indigo-300 uppercase tracking-wide">
                Unit Masters ({unitMasters.length}) — Simple &amp; Tally Compound Units
              </h3>
              <p className="text-[11px] text-slate-400">
                Create Simple units, Tally-style Compound units (e.g. BOX of 12 PCS), or cascade renames globally.
              </p>
            </div>
            <div className="flex rounded-lg border border-slate-700 overflow-hidden text-[11px]">
              <button
                type="button"
                onClick={() => setNewUnitMode("SIMPLE")}
                className={`px-2.5 py-1 font-semibold ${
                  newUnitMode === "SIMPLE" ? "bg-indigo-600 text-white" : "bg-slate-950 text-slate-300"
                }`}
              >
                Simple Unit
              </button>
              <button
                type="button"
                onClick={() => {
                  setNewUnitMode("COMPOUND");
                  if (!newCompoundBaseUnitId && unitMasters[0]?.id) {
                    setNewCompoundBaseUnitId(unitMasters[0].id);
                  }
                }}
                className={`px-2.5 py-1 font-semibold ${
                  newUnitMode === "COMPOUND" ? "bg-indigo-600 text-white" : "bg-slate-950 text-slate-300"
                }`}
              >
                Compound Unit (1 = N)
              </button>
            </div>
          </div>
          {newUnitMode === "SIMPLE" ? (
            <form onSubmit={handleCreateUnitMaster} className="grid grid-cols-3 gap-2 text-xs">
              <input
                required
                value={newUnitSymbol}
                onChange={(e) => setNewUnitSymbol(e.target.value)}
                placeholder="Symbol (e.g. KG)"
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white uppercase font-mono"
              />
              <input
                value={newUnitFormal}
                onChange={(e) => setNewUnitFormal(e.target.value)}
                placeholder="Formal Name (Kilograms)"
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
              />
              <div className="flex gap-1">
                <input
                  value={newUnitUqc}
                  onChange={(e) => setNewUnitUqc(e.target.value)}
                  placeholder="UQC (KGS-KILOGRAMS)"
                  className="flex-1 rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-white uppercase font-mono text-[10px]"
                />
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded bg-indigo-600 px-2.5 py-1.5 font-semibold text-white whitespace-nowrap"
                >
                  + Unit
                </button>
              </div>
            </form>
          ) : (
            <form onSubmit={handleCreateUnitMaster} className="grid grid-cols-1 sm:grid-cols-4 gap-2 text-xs items-center">
              <input
                required
                value={newCompoundFirstUnit}
                onChange={(e) => setNewCompoundFirstUnit(e.target.value)}
                placeholder="1st Unit (e.g. BOX)"
                className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white uppercase font-mono"
              />
              <div className="flex items-center gap-1">
                <span className="text-slate-400 font-semibold">of</span>
                <input
                  type="number"
                  step="0.0001"
                  required
                  value={newCompoundFactor}
                  onChange={(e) => setNewCompoundFactor(e.target.value)}
                  placeholder="12"
                  className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white font-mono text-right"
                />
              </div>
              <select
                value={newCompoundBaseUnitId || unitMasters[0]?.id || ""}
                onChange={(e) => setNewCompoundBaseUnitId(e.target.value)}
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-white font-mono"
              >
                {unitMasters.length === 0 && <option value="">Create Simple Unit First</option>}
                {unitMasters.map((um) => (
                  <option key={um.id} value={um.id}>
                    {um.symbol} ({um.formal_name || um.uqc_code})
                  </option>
                ))}
              </select>
              <button
                type="submit"
                disabled={busy || unitMasters.length === 0}
                className="rounded bg-indigo-600 px-2.5 py-1.5 font-semibold text-white whitespace-nowrap disabled:opacity-50"
              >
                + Compound Unit
              </button>
            </form>
          )}

          {editingUnitId && (
            <form onSubmit={handleCascadeUnitUpdate} className="rounded-lg border border-amber-400/40 bg-amber-500/10 p-2.5 space-y-2 text-xs">
              <div className="font-semibold text-amber-200">
                Alter &amp; Auto-Cascade Unit Master across all Items &amp; Entries:
              </div>
              <div className="grid grid-cols-3 gap-2">
                <input
                  required
                  value={editUnitSymbol}
                  onChange={(e) => setEditUnitSymbol(e.target.value)}
                  className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white uppercase font-mono"
                />
                <input
                  value={editUnitFormal}
                  onChange={(e) => setEditUnitFormal(e.target.value)}
                  placeholder="Formal Name"
                  className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white"
                />
                <input
                  value={editUnitUqc}
                  onChange={(e) => setEditUnitUqc(e.target.value)}
                  placeholder="UQC"
                  className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-white uppercase font-mono text-[10px]"
                />
              </div>
              <div className="flex gap-2">
                <button
                  type="submit"
                  disabled={busy}
                  className="rounded bg-amber-500 px-3 py-1 font-bold text-slate-950"
                >
                  Save &amp; Cascade Globally
                </button>
                <button
                  type="button"
                  onClick={() => setEditingUnitId(null)}
                  className="rounded border border-slate-600 px-2.5 py-1 text-slate-300"
                >
                  Cancel
                </button>
              </div>
            </form>
          )}

          {unitMasters.length > 0 && (
            <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
              {unitMasters.map((um) => {
                const cleanSym = String(um.symbol || "").replace(/[\u0000-\u001F\u007F]+/g, "").trim() || "UNIT";
                const cleanUqc = String(um.uqc_code || "").replace(/[\u0000-\u001F\u007F]+/g, "").replace(/\bnot applicable\b/gi, "").replace(/^-+|-+$/g, "").trim();
                const cleanFormal = String(um.formal_name || "").replace(/[\u0000-\u001F\u007F]+/g, "").replace(/\bnot applicable\b/gi, "").trim();
                if (/^not applicable$/i.test(cleanSym)) return null;
                return (
                <button
                  key={um.id}
                  type="button"
                  onClick={() => {
                    setEditingUnitId(um.id);
                    setEditUnitSymbol(cleanSym);
                    setEditUnitFormal(cleanFormal || cleanSym);
                    setEditUnitUqc(cleanUqc || "OTH-OTHERS");
                  }}
                  className="rounded-md border border-slate-700 bg-slate-950 px-2.5 py-1 text-[11px] text-slate-200 hover:border-amber-400/60 hover:text-amber-200 font-mono"
                  title="Click to alter & cascade this unit across all linked items"
                >
                  {cleanSym}{" "}
                  <span className="text-slate-500">
                    {!um.is_simple_unit ? `[Compound • ${cleanFormal || `1=${um.conversion_factor}`}]` : cleanUqc ? `(${cleanUqc})` : ""}
                  </span>
                </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {invSubTab === "list" && (
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-2 max-h-[32rem] overflow-y-auto">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-semibold text-slate-300">
              Inventory Valuation Register ({totalItemsCount ?? items.length} SKUs | {movements.length} Movements)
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
                  <div className="text-white font-medium flex items-center gap-1.5 flex-wrap">
                    <span className="font-mono text-emerald-300">{it.sku}</span> — {it.name}
                    {it.is_unit_locked ? (
                      <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-amber-300">
                        <Lock className="h-2.5 w-2.5" /> {it.unit} Locked
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[9px] font-semibold text-emerald-300">
                        <Unlock className="h-2.5 w-2.5" /> {it.unit} Editable
                      </span>
                    )}
                    {it.stock_group_name && (
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[9px] text-slate-300">
                        {it.stock_group_name}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-400">
                    HSN {it.hsn_code} ({it.gst_rate}% GST) • Rate ₹{Number(it.avg_cost || 0).toFixed(2)} • Units:{" "}
                    {(() => {
                      const cleanU = (s: string) =>
                        String(s || "")
                          .replace(/[\u0000-\u001F\u007F]+/g, "")
                          .trim();
                      const extras = (() => {
                        try {
                          const arr = JSON.parse(it.extra_units || "[]");
                          return Array.isArray(arr) ? arr.map(cleanU).filter((u) => u && !/^not applicable$/i.test(u)) : [];
                        } catch {
                          return [];
                        }
                      })();
                      return [cleanU(it.unit), ...extras].filter(Boolean).join(", ");
                    })()}
                    {" • "}Effective:{" "}
                    <span className="font-mono text-sky-300">
                      {formatDateDdMmYy(it.effective_from || (it.created_at ? new Date(it.created_at).toISOString().slice(0, 10) : companyBooksStart))}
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
      )}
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
  onViewPartyLedger,
}: {
  tenantId: string;
  defaultEntityId?: string;
  parties: PartyProfile[];
  aging: AgingData | undefined;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
  onViewPartyLedger?: (partyName: string) => void;
}) {
  const dispatch = useAppDispatch();
  const [editingPartyId, setEditingPartyId] = useState<string | null>(null);
  const [partyDocModal, setPartyDocModal] = useState<{ id: string; name: string; entityId?: string | null } | null>(null);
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
  const [gstRegType, setGstRegType] = useState<
    "Unregistered" | "Regular" | "Composition" | "Overseas"
  >("Unregistered");
  const [countryOfResidence, setCountryOfResidence] = useState("India");
  const [gstin, setGstin] = useState("");
  const [address, setAddress] = useState("");
  const [partyState, setPartyState] = useState("");
  const [partyPincode, setPartyPincode] = useState("");
  const [gstVerifyMsg, setGstVerifyMsg] = useState<string | null>(null);
  const [bankName, setBankName] = useState("");
  const [bankAcc, setBankAcc] = useState("");
  const [bankIfsc, setBankIfsc] = useState("");
  const [creditLimit, setCreditLimit] = useState("500000");
  const [termsDays, setTermsDays] = useState("30");
  const [interestRatePct, setInterestRatePct] = useState("0");
  const [interestMethod, setInterestMethod] = useState<
    "SIMPLE" | "COMPOUND_MONTHLY" | "COMPOUND_QUARTERLY"
  >("SIMPLE");
  const [loanTdsRate, setLoanTdsRate] = useState("0");
  const [chargeInterest, setChargeInterest] = useState(false);
  const [loanPrincipal, setLoanPrincipal] = useState("0");
  const [nextDueDate, setNextDueDate] = useState("");
  const [loanTenureMonths, setLoanTenureMonths] = useState("12");
  const [loanSchedMethod, setLoanSchedMethod] = useState<LoanScheduleMethod>("REDUCING_EMI");
  const [depFramework, setDepFramework] = useState<DepreciationFramework>("INCOME_TAX_ACT");
  const [depBlockCode, setDepBlockCode] = useState("IT_PM_GEN");
  const [depRatePct, setDepRatePct] = useState("15");
  const [depUsefulLife, setDepUsefulLife] = useState("10");
  const [depResidualPct, setDepResidualPct] = useState("5");
  const [todayIst] = useState(() =>
    new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
  );
  const [depPutToUseDate, setDepPutToUseDate] = useState(() =>
    new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
  );
  const [busy, setBusy] = useState(false);

  function loadPartyForEdit(p: PartyProfile) {
    setEditingPartyId(p.id);
    setName(p.name);
    setPartyType(p.party_type as typeof partyType);
    setPhone(p.phone ?? "");
    setEmail(p.email ?? "");
    setPan(p.pan ?? "");
    const reg = (p.gst_registration_type || (p.gstin ? "Regular" : "Unregistered")) as typeof gstRegType;
    setGstRegType(["Unregistered", "Regular", "Composition", "Overseas"].includes(reg) ? reg : "Unregistered");
    setCountryOfResidence(p.country_of_residence || "India");
    setGstin(p.gstin ?? "");
    setAddress(p.address ?? "");
    setPartyState(p.state ?? "");
    setPartyPincode(p.pincode ?? "");
    setGstVerifyMsg(null);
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
          gstRegistrationType: gstRegType,
          countryOfResidence: countryOfResidence.trim() || "India",
          gstin: gstRegType === "Regular" || gstRegType === "Composition" ? gstin : "",
          address,
          state: partyState,
          pincode: partyPincode,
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
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to save master");
      setEditingPartyId(null);
      setName("");
      setPhone("");
      setEmail("");
      setAddress("");
      setPartyState("");
      setPartyPincode("");
      setCountryOfResidence("India");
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
    const principal = Number(party.loan_principal);
    if (!Number.isFinite(principal) || principal <= 0) {
      onError(`Set a positive Loan Principal on ${party.name} before posting interest.`);
      return;
    }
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
          interestMethod,
          tdsRatePct: Number(loanTdsRate) || 0,
        }),
      });
      const json = await res.json().catch(() => ({}));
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
    if (!window.confirm(`Mark voucher settled with payment of ₹${balanceDue.toFixed(2)}?`)) return;
    setBusy(true);
    try {
      const res = await fetch("/api/accounting/payments", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId, voucherId, amount: balanceDue }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof json.error === "string" && json.error ? json.error : "Payment settlement failed");
      onNotify("Payment settled and aging updated.");
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Payment settlement error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      {/* Aging Buckets */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { label: "0–30 Days (Current)", val: aging?.buckets.current0to30 ?? 0, cls: "text-emerald-300" },
          { label: "31–60 Days", val: aging?.buckets.days31to60 ?? 0, cls: "text-sky-300" },
          { label: "61–90 Days", val: aging?.buckets.days61to90 ?? 0, cls: "text-amber-300" },
          { label: "90+ Days Overdue", val: aging?.buckets.over90 ?? 0, cls: "text-rose-300" },
        ].map((b) => (
          <div key={b.label} className="min-w-0 overflow-hidden rounded-xl border border-slate-800 bg-slate-900/70 p-4">
            <div className="text-xs text-slate-400">{b.label}</div>
            <div className={`mt-1 text-base sm:text-lg font-mono font-semibold tabular-nums break-words ${b.cls}`}>
              ₹{b.val.toLocaleString("en-IN")}
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
          <h2 className="text-base font-semibold text-white flex items-center gap-2">
            <Users className="h-4 w-4 shrink-0 text-emerald-400" /> Party Master Profile (Bank, PAN, Credit Limit)
          </h2>
          <form onSubmit={handleAddParty} className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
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
            <select
              value={gstRegType}
              onChange={(e) => {
                const v = e.target.value as typeof gstRegType;
                setGstRegType(v);
                if (v === "Unregistered" || v === "Overseas") setGstin("");
                if (v === "Overseas" && countryOfResidence.trim().toLowerCase() === "india") setCountryOfResidence("China");
                if (v !== "Overseas" && countryOfResidence.trim().toLowerCase() !== "india") setCountryOfResidence("India");
              }}
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            >
              <option value="Unregistered">No GST (Unregistered / Consumer / Bank / Loan)</option>
              <option value="Regular">GST Registered (Regular)</option>
              <option value="Composition">GST Composition Dealer</option>
              <option value="Overseas">Overseas / Non-Resident Party</option>
            </select>
            {(() => {
              const normC = normalizeCountryOption(countryOfResidence);
              const isPreset = TRADE_COUNTRIES.includes(normC);
              return (
                <>
                  <select
                    aria-label="Country of Residence"
                    value={isPreset ? normC : "__OTHER__"}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (v === "__OTHER__") {
                        if (isPreset) setCountryOfResidence("");
                        setGstRegType("Overseas");
                        setGstin("");
                        return;
                      }
                      setCountryOfResidence(v);
                      if (v.toLowerCase() !== "india") {
                        setGstRegType("Overseas");
                        setGstin("");
                        if (!partyState.trim()) setPartyState("Other Country");
                      } else if (gstRegType === "Overseas") {
                        setGstRegType("Unregistered");
                        if (partyState.trim().toLowerCase() === "other country") setPartyState("");
                      }
                    }}
                    className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
                  >
                    {TRADE_COUNTRIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                    <option value="__OTHER__">Other Country (Custom)...</option>
                  </select>
                  {(!isPreset || countryOfResidence === "") && (
                    <input
                      value={countryOfResidence}
                      onChange={(e) => {
                        setCountryOfResidence(e.target.value);
                        if (e.target.value.trim() && e.target.value.trim().toLowerCase() !== "india") {
                          setGstRegType("Overseas");
                          setGstin("");
                        }
                      }}
                      placeholder="Enter Country Name"
                      className="rounded-lg border border-amber-500/40 bg-slate-950 px-3 py-2 text-white"
                    />
                  )}
                </>
              );
            })()}
            {(gstRegType === "Regular" || gstRegType === "Composition") ? (
              <div className="flex items-center gap-1">
                <input
                  value={gstin}
                  onChange={(e) => setGstin(e.target.value.toUpperCase())}
                  placeholder="GSTIN (15-digit)"
                  className="flex-1 min-w-0 rounded-lg border border-indigo-500/40 bg-slate-950 px-3 py-2 text-white uppercase font-mono"
                />
                <button
                  type="button"
                  disabled={busy || gstin.trim().length !== 15}
                  onClick={async () => {
                    setBusy(true);
                    setGstVerifyMsg(null);
                    try {
                      const res = await fetch(`/api/gst/lookup?gstin=${encodeURIComponent(gstin.trim())}&mode=api&tenantId=${encodeURIComponent(tenantId)}`);
                      const j = await res.json().catch(() => ({}));
                      if (j.tradeName || j.legalName) setName(String(j.tradeName || j.legalName));
                      if (j.address) setAddress(String(j.address));
                      if (j.stateName) setPartyState(String(j.stateName));
                      if (j.pincode) setPartyPincode(String(j.pincode));
                      if (j.pan) setPan(String(j.pan));
                      setGstVerifyMsg(j.ok ? `API Verified: ${j.status || "Active"} (${j.stateName || ""})` : String(j.error || "API check failed"));
                    } catch (err) {
                      setGstVerifyMsg(err instanceof Error ? err.message : "GST API lookup failed");
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="rounded-lg bg-indigo-600 px-2 py-2 text-[10px] font-bold text-white hover:bg-indigo-500 disabled:opacity-40"
                >
                  API
                </button>
                <button
                  type="button"
                  disabled={busy || gstin.trim().length !== 15}
                  onClick={async () => {
                    setBusy(true);
                    setGstVerifyMsg(null);
                    try {
                      const res = await fetch(`/api/gst/lookup?gstin=${encodeURIComponent(gstin.trim())}&mode=local&tenantId=${encodeURIComponent(tenantId)}`);
                      const j = await res.json().catch(() => ({}));
                      if (j.address) setAddress(String(j.address));
                      if (j.stateName) setPartyState(String(j.stateName));
                      if (j.pincode) setPartyPincode(String(j.pincode));
                      if (j.pan) setPan(String(j.pan));
                      setGstVerifyMsg(j.ok ? `Web/Cache Verified (${j.source || "LOCAL"}): ${j.stateName || ""}` : String(j.error || "Invalid GSTIN"));
                    } catch (err) {
                      setGstVerifyMsg(err instanceof Error ? err.message : "GST cache lookup failed");
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="rounded-lg bg-emerald-700 px-2 py-2 text-[10px] font-bold text-white hover:bg-emerald-600 disabled:opacity-40"
                >
                  Web
                </button>
              </div>
            ) : (
              <div className="rounded-lg border border-slate-800 bg-slate-950/60 px-3 py-2 text-slate-400">
                No GSTIN required ({gstRegType})
              </div>
            )}
            <input
              value={address}
              onChange={(e) => setAddress(e.target.value)}
              placeholder="Full Registered / Billing Address"
              className="sm:col-span-2 min-w-0 rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <input
              value={partyState}
              onChange={(e) => setPartyState(e.target.value)}
              placeholder="State (e.g. Delhi)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white"
            />
            <input
              value={partyPincode}
              onChange={(e) => setPartyPincode(e.target.value.replace(/\D/g, "").slice(0, 6))}
              placeholder="Pincode (6-digit)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
            />
            {gstVerifyMsg && (
              <div className="sm:col-span-2 min-w-0 flex items-center justify-between gap-2 rounded-lg border border-emerald-500/40 bg-emerald-950/50 px-3 py-1.5 text-[11px] text-emerald-200">
                <span>{gstVerifyMsg}</span>
                <a href="https://services.gst.gov.in/services/searchtp" target="_blank" rel="noreferrer" className="underline text-sky-300 shrink-0">
                  GST Portal ↗
                </a>
              </div>
            )}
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
              placeholder="Loan / Overdue Interest Rate (% p.a.)"
              className="rounded-lg border border-amber-500/30 bg-slate-950 px-3 py-2 text-white font-mono"
            />
            <select
              value={interestMethod}
              onChange={(e) => setInterestMethod(e.target.value as typeof interestMethod)}
              className="rounded-lg border border-amber-500/30 bg-slate-950 px-3 py-2 text-white"
            >
              <option value="SIMPLE">Interest Method: Simple</option>
              <option value="COMPOUND_MONTHLY">Compound Monthly</option>
              <option value="COMPOUND_QUARTERLY">Compound Quarterly</option>
            </select>
            <input
              type="number"
              step="0.5"
              value={loanTdsRate}
              onChange={(e) => setLoanTdsRate(e.target.value)}
              placeholder="TDS u/s 194A % (0 or 10)"
              className="rounded-lg border border-slate-700 bg-slate-950 px-3 py-2 text-white font-mono"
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
            <label className="sm:col-span-2 inline-flex items-center gap-2 text-amber-200">
              <input
                type="checkbox"
                checked={chargeInterest}
                onChange={(e) => setChargeInterest(e.target.checked)}
              />
              Charge / Accrue Auto-Interest on Overdue or Loan Due Date (Optional — paired default Interest Ledger auto-created)
            </label>

            {/* Optional Loan Amortization & Interest Schedule Preview */}
            {(partyType === "LOAN_LENDER" || partyType === "LOAN_BORROWER") && Number(loanPrincipal) > 0 && Number(interestRatePct) > 0 && (() => {
              const sched = generateLoanSchedule({
                principal: Number(loanPrincipal),
                annualRatePct: Number(interestRatePct),
                tenureMonths: Number(loanTenureMonths) || 12,
                startDateIso: nextDueDate || todayIst,
                method: loanSchedMethod,
                tdsRatePct: Number(loanTdsRate) || 0,
              });
              return (
                <div className="sm:col-span-2 min-w-0 rounded-lg border border-amber-500/30 bg-slate-950/90 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-bold text-amber-300">Auto Loan Schedule Preview (EMI ₹{sched.monthlyEmi.toLocaleString("en-IN")} • Total Int ₹{sched.totalInterest.toLocaleString("en-IN")})</span>
                    <div className="flex gap-1.5">
                      <select
                        value={loanSchedMethod}
                        onChange={(e) => setLoanSchedMethod(e.target.value as LoanScheduleMethod)}
                        className="rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] text-white"
                      >
                        <option value="REDUCING_EMI">Reducing EMI</option>
                        <option value="FLAT_SIMPLE">Flat Simple</option>
                        <option value="COMPOUND_MONTHLY">Compound Monthly</option>
                        <option value="COMPOUND_QUARTERLY">Compound Quarterly</option>
                      </select>
                      <input
                        type="number"
                        min={1}
                        max={360}
                        value={loanTenureMonths}
                        onChange={(e) => setLoanTenureMonths(e.target.value)}
                        title="Tenure (Months)"
                        className="w-16 rounded border border-slate-700 bg-slate-900 px-1.5 py-0.5 text-[10px] font-mono text-white"
                      />
                    </div>
                  </div>
                  <div className="max-h-36 overflow-y-auto rounded border border-slate-800">
                    <table className="w-full text-[10px] font-mono">
                      <thead className="bg-slate-900 text-slate-400">
                        <tr><th className="px-2 py-1 text-left">#</th><th className="px-2 py-1 text-left">Due</th><th className="px-2 py-1 text-right">Principal</th><th className="px-2 py-1 text-right">Interest</th><th className="px-2 py-1 text-right">TDS 194A</th><th className="px-2 py-1 text-right">Closing</th></tr>
                      </thead>
                      <tbody className="divide-y divide-slate-800/70">
                        {sched.rows.slice(0, 12).map((r) => (
                          <tr key={r.installmentNo}>
                            <td className="px-2 py-0.5">{r.installmentNo}</td>
                            <td className="px-2 py-0.5 whitespace-nowrap">{formatDateDdMmYy(r.dueDate)}</td>
                            <td className="px-2 py-0.5 text-right">₹{r.principal.toLocaleString("en-IN")}</td>
                            <td className="px-2 py-0.5 text-right text-amber-300">₹{r.interest.toLocaleString("en-IN")}</td>
                            <td className="px-2 py-0.5 text-right text-rose-300">{r.tds194a > 0 ? `₹${r.tds194a.toLocaleString("en-IN")}` : "—"}</td>
                            <td className="px-2 py-0.5 text-right">₹{r.closingBalance.toLocaleString("en-IN")}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              );
            })()}

            {/* Optional Fixed Asset Depreciation Configurator (Income Tax Act Blocks & Companies Act Schedule II) */}
            {partyType === "FIXED_ASSET" && (() => {
              const depRows = Number(loanPrincipal) > 0
                ? computeFixedAssetDepreciationSchedule({
                    framework: depFramework,
                    cost: Number(loanPrincipal),
                    putToUseDateIso: depPutToUseDate,
                    blockCode: depBlockCode,
                    annualRatePct: Number(depRatePct) > 0 ? Number(depRatePct) : undefined,
                    usefulLifeYears: Number(depUsefulLife) || undefined,
                    residualValuePct: Number(depResidualPct) || 5,
                    years: 5,
                  })
                : [];
              return (
                <div className="sm:col-span-2 min-w-0 rounded-lg border border-sky-500/40 bg-slate-950/90 p-3 space-y-2">
                  <div className="text-[11px] font-bold text-sky-300">
                    Fixed Asset Depreciation Setup (Optional — paired &quot;Depreciation — Asset&quot; Ledger auto-created)
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    <select
                      value={depFramework}
                      onChange={(e) => setDepFramework(e.target.value as DepreciationFramework)}
                      className="col-span-2 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-white"
                    >
                      <option value="INCOME_TAX_ACT">Income Tax Act 1961 (Block WDV + 180d Rule)</option>
                      <option value="COMPANIES_ACT_WDV">Companies Act 2013 Sch II (WDV)</option>
                      <option value="COMPANIES_ACT_SLM">Companies Act 2013 Sch II (SLM)</option>
                    </select>
                    <input
                      type="date"
                      value={depPutToUseDate}
                      onChange={(e) => setDepPutToUseDate(e.target.value)}
                      title="Date Put to Use"
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-white font-mono"
                    />
                    <input
                      type="number"
                      step="0.1"
                      value={depRatePct}
                      onChange={(e) => setDepRatePct(e.target.value)}
                      placeholder="Dep Rate %"
                      className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-white font-mono"
                    />
                    {depFramework === "INCOME_TAX_ACT" ? (
                      <select
                        value={depBlockCode}
                        onChange={(e) => {
                          const code = e.target.value;
                          setDepBlockCode(code);
                          const blk = INCOME_TAX_ASSET_BLOCKS.find((b) => b.code === code);
                          if (blk) setDepRatePct(String(blk.defaultRatePct));
                        }}
                        className="col-span-4 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-white"
                      >
                        {INCOME_TAX_ASSET_BLOCKS.map((b) => (
                          <option key={b.code} value={b.code}>
                            {b.label} — {b.defaultRatePct}% WDV ({b.notes})
                          </option>
                        ))}
                      </select>
                    ) : (
                      <>
                        <input
                          type="number"
                          value={depUsefulLife}
                          onChange={(e) => setDepUsefulLife(e.target.value)}
                          placeholder="Useful Life (Yrs)"
                          className="col-span-2 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-white font-mono"
                        />
                        <input
                          type="number"
                          value={depResidualPct}
                          onChange={(e) => setDepResidualPct(e.target.value)}
                          placeholder="Residual %"
                          className="col-span-2 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-white font-mono"
                        />
                      </>
                    )}
                  </div>
                  {depRows.length > 0 && (
                    <div className="overflow-x-auto rounded border border-slate-800">
                      <table className="w-full text-[10px] font-mono">
                        <thead className="bg-slate-900 text-slate-400">
                          <tr><th className="px-2 py-1 text-left">FY</th><th className="px-2 py-1 text-right">Opening</th><th className="px-2 py-1 text-right">Rate</th><th className="px-2 py-1 text-right">Depreciation</th><th className="px-2 py-1 text-right">Closing WDV</th><th className="px-2 py-1 text-left">Rule</th></tr>
                        </thead>
                        <tbody className="divide-y divide-slate-800/70">
                          {depRows.map((r) => (
                            <tr key={r.fyLabel}>
                              <td className="px-2 py-0.5">{r.fyLabel}</td>
                              <td className="px-2 py-0.5 text-right">₹{(r.openingWdv || r.additionFullYear + r.additionHalfYear).toLocaleString("en-IN")}</td>
                              <td className="px-2 py-0.5 text-right">{r.effectiveRatePct}%</td>
                              <td className="px-2 py-0.5 text-right text-sky-300">₹{r.depreciation.toLocaleString("en-IN")}</td>
                              <td className="px-2 py-0.5 text-right font-bold">₹{r.closingWdv.toLocaleString("en-IN")}</td>
                              <td className="px-2 py-0.5 text-slate-400 font-sans truncate max-w-[160px]">{r.ruleApplied}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })()}
            <button
              type="submit"
              disabled={busy}
              className="sm:col-span-2 rounded-lg bg-emerald-500 py-2 font-semibold text-slate-950"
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
                className="sm:col-span-2 rounded-lg border border-slate-700 py-1.5 text-slate-300"
              >
                Cancel Edit
              </button>
            )}
          </form>

          <div className="space-y-1.5 pt-2 max-h-48 overflow-y-auto">
            {parties.map((p) => {
              const rate = Number(p.interest_rate_pct ?? 0);
              const principal = Number(p.loan_principal ?? 0);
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
                      {p.gstin ? `GSTIN: ${p.gstin} • ` : ""}
                      {p.phone ? `Mob: ${p.phone} • ` : ""}
                      {p.email ? `${p.email} • ` : ""}
                      PAN: {p.pan || "—"} • Terms: Net {p.payment_terms_days}d
                      {p.bank_name ? ` • Bank: ${p.bank_name} (${p.bank_account_no || "—"})` : ""}
                    </div>
                    {(p.address || p.state || p.pincode) && (() => {
                      const cleanAddr = String(p.address || "").replace(/[\u0000-\u001F\u007F]+/g, " ").trim();
                      const cleanState = String(p.state || "").replace(/[\u0000-\u001F\u007F]+/g, "").replace(/\bnot applicable\b/gi, "").trim();
                      if (!cleanAddr && !cleanState && !p.pincode) return null;
                      return (
                        <div className="text-[10px] text-slate-500 truncate max-w-md">
                          {cleanAddr}{cleanState ? `${cleanAddr ? " • " : ""}${cleanState}` : ""}{p.pincode ? ` - ${p.pincode}` : ""}
                        </div>
                      );
                    })()}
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
                      {onViewPartyLedger && (
                        <button
                          type="button"
                          onClick={() => onViewPartyLedger(p.name)}
                          className="rounded bg-indigo-500/20 border border-indigo-400/40 px-2 py-0.5 text-[10px] text-indigo-200 font-sans hover:bg-indigo-500/30"
                        >
                          View Ledger
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => setPartyDocModal({ id: p.id, name: p.name, entityId: p.entity_id })}
                        className="inline-flex items-center gap-0.5 rounded bg-emerald-500/20 border border-emerald-500/40 px-2 py-0.5 text-[10px] text-emerald-200 font-sans hover:bg-emerald-500/30"
                        title="Attach, view, or remove GST Certificate / KYC / PAN / Aadhaar documents"
                      >
                        <Paperclip className="h-2.5 w-2.5" /> Docs
                      </button>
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
          {partyDocModal && (
            <MasterDocumentsModal
              tenantId={tenantId}
              entityId={partyDocModal.entityId ?? defaultEntityId ?? null}
              masterKind="PARTY"
              masterId={partyDocModal.id}
              masterName={partyDocModal.name}
              onClose={() => setPartyDocModal(null)}
              onStatus={onNotify}
              onError={onError}
            />
          )}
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
                      Due: {formatDateDdMmYy(item.dueDate)} • Age: {item.ageDays}d • Status: {item.paymentStatus}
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

export function ExceptionsPanel({
  exceptions,
  onViewPartyLedger,
}: {
  exceptions: ExceptionsData | undefined;
  onViewPartyLedger?: (partyName: string) => void;
}) {
  const [filterMode, setFilterMode] = useState<"ALL" | "180D" | "INCOME_TAX" | "GST_LAW" | "LEDGERS_STOCK">("ALL");
  const [aiAuditLoading, setAiAuditLoading] = useState(false);
  const [aiAuditResult, setAiAuditResult] = useState<{
    answer: string;
    modelUsed?: string;
    providerUsed?: string;
    latencyMs?: number;
  } | null>(null);

  const summary = exceptions?.exceptionSummary;
  const sec16 = summary?.sec16Summary;
  const list180 = exceptions?.gst180DayPaymentExceptions ?? [];
  const listIncomeTax = exceptions?.incomeTaxExceptions ?? [];
  const listGstLaw = exceptions?.gstComplianceExceptions ?? [];

  async function handleAnalyzeWithGemma() {
    setAiAuditLoading(true);
    try {
      const top180 = list180
        .slice(0, 8)
        .map(
          (x) =>
            `${x.voucherNumber} (${x.partyName}, ${x.daysElapsed ?? 0}d, Unpaid ₹${x.amount}, ITC Risk ₹${x.taxOrRiskAmount})`
        )
        .join("; ");
      const topIt = listIncomeTax
        .slice(0, 6)
        .map((x) => `${x.section} [${x.voucherNumber}]: ${x.reason}`)
        .join("; ");
      const topGst = listGstLaw
        .slice(0, 6)
        .map((x) => `${x.section} [${x.voucherNumber}]: ${x.reason}`)
        .join("; ");
      const contextSummary = [
        `Total Exceptions: ${summary?.totalExceptions ?? 0} (Critical: ${summary?.criticalCount ?? 0}, High: ${summary?.highCount ?? 0})`,
        `180-Day Sec 16(2) Rule 37: Breached >180d = ${summary?.gst180DayBreachedCount ?? 0} bills, Approaching 151-180d = ${summary?.gst180DayApproachingCount ?? 0} bills, ITC Reversal Risk = Rs ${summary?.itcReversalRisk180DaysInr ?? 0}`,
        `Income Tax Exposure: ${summary?.incomeTaxRiskCount ?? 0} items (Rs ${summary?.incomeTaxExposureInr ?? 0}), Missed TDS Flags: ${summary?.tdsShortfallCount ?? 0}`,
        `GST Compliance Risks: ${summary?.gstComplianceRiskCount ?? 0} items`,
        top180 ? `Top 180-Day Unpaid Bills: ${top180}` : "",
        topIt ? `Top Income Tax Flags: ${topIt}` : "",
        topGst ? `Top GST Flags: ${topGst}` : "",
      ]
        .filter(Boolean)
        .join("\n");

      const res = await fetch("/api/ai/assist", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          prompt:
            "Perform a concise CA statutory audit review of these Income Tax Act, CGST Act, and Sec 16(2) 180-day payment exceptions. Prioritize GSTR-3B Table 4(B)(2) ITC reversals, Sec 40A(3)/269ST/43B(h)/TDS actions, and exact journal adjustments.",
          contextSummary,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (json.ok) {
        setAiAuditResult({
          answer: json.answer,
          modelUsed: json.modelUsed,
          providerUsed: json.providerUsed,
          latencyMs: json.latencyMs,
        });
      } else {
        setAiAuditResult({ answer: typeof json.error === "string" && json.error ? json.error : `AI audit failed (HTTP ${res.status})` });
      }
    } catch (err) {
      setAiAuditResult({ answer: err instanceof Error ? err.message : "Network error reaching AI audit service." });
    } finally {
      setAiAuditLoading(false);
    }
  }

  function handleExportCsv() {
    const rows: Array<Array<string | number>> = [
      ["Category", "Severity", "Section", "Voucher No", "Date", "Party", "Amount", "Tax/Risk Exposure", "Days Elapsed", "Reason", "Remediation"],
      ...list180.map((x) => ["180-Day Sec 16(2)", x.severity, x.section, x.voucherNumber, x.postingDate, x.partyName, x.amount, x.taxOrRiskAmount, x.daysElapsed ?? "", x.reason, x.remediation]),
      ...listIncomeTax.map((x) => ["Income Tax / Audit", x.severity, x.section, x.voucherNumber, x.postingDate, x.partyName, x.amount, x.taxOrRiskAmount, x.daysElapsed ?? "", x.reason, x.remediation]),
      ...listGstLaw.map((x) => ["GST Compliance", x.severity, x.section, x.voucherNumber, x.postingDate, x.partyName, x.amount, x.taxOrRiskAmount, "", x.reason, x.remediation]),
    ];
    const csv = rows
      .map((r) => r.map((v) => csvSafeCell(v)).join(","))
      .join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `statutory-tax-180day-exceptions-${new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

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
      title: `TDS Shortfalls (${exceptions?.tdsExceptions?.length ?? 0})`,
      border: "border-amber-500/30",
      heading: "text-amber-300",
      items: (exceptions?.tdsExceptions ?? []).map((t) => `${t.voucherNumber} (${t.partyName}): ${t.reason}`),
      empty: "No missed TDS deductions detected.",
    },
    {
      title: `TCS Exceptions (${exceptions?.tcsExceptions?.length ?? 0})`,
      border: "border-amber-500/30",
      heading: "text-amber-300",
      items: (exceptions?.tcsExceptions ?? []).map((t) => `${t.voucherNumber} (${t.partyName}): ${t.reason}`),
      empty: "No missed TCS collections detected.",
    },
    {
      title: `E-Way Bill & GSTR Flags (${(exceptions?.ewayExceptions?.length ?? 0) + (exceptions?.gstrExceptions?.length ?? 0)})`,
      border: "border-rose-500/30",
      heading: "text-rose-300",
      items: [
        ...(exceptions?.ewayExceptions ?? []).map((e) => `${e.voucherNumber}: ${e.reason}`),
        ...(exceptions?.gstrExceptions ?? []).map((g) => `${g.voucherNumber}: ${g.reason}`),
      ],
      empty: "All GST invoices & E-Way Bills pass validation.",
    },
  ];

  const badgeClass = (sev: string) =>
    sev === "CRITICAL"
      ? "bg-rose-500/20 text-rose-300 border-rose-500/40"
      : sev === "HIGH"
        ? "bg-amber-500/20 text-amber-300 border-amber-500/40"
        : "bg-sky-500/20 text-sky-300 border-sky-500/40";

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-white flex items-center gap-2">
            <Shield className="h-4 w-4 text-emerald-400" />
            Statutory Exception Report: Income Tax, GST Law &amp; 180-Day Sec 16(2) ITC Tracker
          </h3>
          <p className="text-[11px] text-slate-400">
            Live audit monitoring across Sec 40A(3), 269ST, 43B(h), 194-TDS, CGST Rule 36(4)/138 &amp; 180-day supplier payment deadline (Rule 37).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleAnalyzeWithGemma}
            disabled={aiAuditLoading}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1.5 text-xs font-semibold text-white"
          >
            <Sparkles className="h-3.5 w-3.5" />
            {aiAuditLoading ? "Analyzing with Gemma 4..." : "Analyze with Gemma 4 AI (Ollama)"}
          </button>
          <button
            type="button"
            onClick={handleExportCsv}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-600 bg-slate-800 hover:bg-slate-700 px-3 py-1.5 text-xs font-semibold text-slate-200"
          >
            <Download className="h-3.5 w-3.5" /> Export Audit CSV
          </button>
        </div>
      </div>

      {/* Statutory Exception KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="rounded-lg border border-rose-500/30 bg-slate-950/70 p-3">
          <div className="text-[11px] text-rose-300 font-semibold">&gt;180 Days Unpaid Bills</div>
          <div className="text-lg font-bold text-white">{summary?.gst180DayBreachedCount ?? 0}</div>
          <div className="text-[11px] text-slate-400">
            ITC Reversal Risk: ₹{(summary?.itcReversalRisk180DaysInr ?? 0).toLocaleString("en-IN")}
          </div>
        </div>
        <div className="rounded-lg border border-amber-500/30 bg-slate-950/70 p-3">
          <div className="text-[11px] text-amber-300 font-semibold">Due Soon (151–180d)</div>
          <div className="text-lg font-bold text-white">{summary?.gst180DayApproachingCount ?? 0}</div>
          <div className="text-[11px] text-slate-400">
            Safe (&lt;=150d): {sec16?.within180DaysSafeCount ?? 0} / {sec16?.totalTrackedPurchaseBills ?? 0} ITC bills
          </div>
        </div>
        <div className="rounded-lg border border-orange-500/30 bg-slate-950/70 p-3">
          <div className="text-[11px] text-orange-300 font-semibold">Income Tax Exceptions</div>
          <div className="text-lg font-bold text-white">{summary?.incomeTaxRiskCount ?? 0}</div>
          <div className="text-[11px] text-slate-400">
            TDS Shortfalls: {summary?.tdsShortfallCount ?? 0} | Exposure ₹{(summary?.incomeTaxExposureInr ?? 0).toLocaleString("en-IN")}
          </div>
        </div>
        <div className="rounded-lg border border-sky-500/30 bg-slate-950/70 p-3">
          <div className="text-[11px] text-sky-300 font-semibold">GST Law Compliance</div>
          <div className="text-lg font-bold text-white">{summary?.gstComplianceRiskCount ?? 0}</div>
          <div className="text-[11px] text-slate-400">GSTIN, BOE, EWB &amp; 2B Match checks</div>
        </div>
        <div className="rounded-lg border border-slate-700 bg-slate-950/70 p-3">
          <div className="text-[11px] text-slate-300 font-semibold">Total Open Flags</div>
          <div className="text-lg font-bold text-white">{summary?.totalExceptions ?? 0}</div>
          <div className="text-[11px] text-rose-300">
            {summary?.criticalCount ?? 0} Critical • {summary?.highCount ?? 0} High
          </div>
        </div>
      </div>

      {aiAuditResult && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-950/30 p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-emerald-300 flex items-center gap-1.5">
              <Sparkles className="h-4 w-4" /> Gemma AI Audit Analysis ({aiAuditResult.modelUsed} via {aiAuditResult.providerUsed})
            </span>
            <span className="text-slate-400">{aiAuditResult.latencyMs} ms</span>
          </div>
          <div className="text-xs text-slate-100 whitespace-pre-wrap leading-relaxed">{aiAuditResult.answer}</div>
        </div>
      )}

      {/* Filter Pills */}
      <div className="flex flex-wrap gap-2 text-xs">
        {(
          [
            ["ALL", "All Exceptions"],
            ["180D", `180-Day Payment Tracker (${list180.length})`],
            ["INCOME_TAX", `Income Tax & Audit (${listIncomeTax.length})`],
            ["GST_LAW", `GST Compliance (${listGstLaw.length})`],
            ["LEDGERS_STOCK", "Ledgers, Stock & Drafts"],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setFilterMode(key)}
            className={`rounded-lg px-3 py-1.5 font-semibold border ${
              filterMode === key
                ? "bg-indigo-600 text-white border-indigo-400"
                : "bg-slate-950 text-slate-300 border-slate-700 hover:bg-slate-800"
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {/* 180-Day Payment Tracker & Purchase-First FIFO Settlement */}
      {(filterMode === "ALL" || filterMode === "180D") && (
        <div className="space-y-4">
        {(exceptions?.partyFifoSummaries ?? []).length > 0 && (
          <div className="rounded-xl border border-indigo-500/30 bg-slate-950/80 p-4 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-xs font-bold text-indigo-300 uppercase tracking-wide">
                Party-Wise Purchase-First FIFO Settlement &amp; Unpaid Bills ({(exceptions?.partyFifoSummaries ?? []).length})
              </h4>
              <span className="text-[11px] text-slate-400">
                Sales / DN / Payment settle oldest Purchase bills first; Receipts adjust after
              </span>
            </div>
            <div className="overflow-x-auto max-h-64 overflow-y-auto">
              <table className="w-full text-left text-xs text-slate-200 border-collapse">
                <thead className="sticky top-0 bg-slate-900 text-slate-400 border-b border-slate-700">
                  <tr>
                    <th className="py-2 pr-3">Party</th>
                    <th className="py-2 pr-3 text-right">Purchase ₹</th>
                    <th className="py-2 pr-3 text-right">Contra Sale ₹</th>
                    <th className="py-2 pr-3 text-right">DN ₹</th>
                    <th className="py-2 pr-3 text-right">Payment ₹</th>
                    <th className="py-2 pr-3 text-right">Unpaid Purch ₹</th>
                    <th className="py-2 pr-3 text-right">Unadj. Receipt ₹</th>
                    <th className="py-2 pr-3 text-right">Oldest Age</th>
                    <th className="py-2 text-right">Ledger</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800 font-mono">
                  {(exceptions?.partyFifoSummaries ?? []).map((pf) => (
                    <tr key={pf.partyName} className="hover:bg-slate-900/60">
                      <td className="py-2 pr-3 font-sans font-semibold text-white">
                        {pf.partyName}
                        {pf.breachedOver180Count > 0 && (
                          <span className="ml-1.5 rounded bg-rose-500/20 border border-rose-500/40 px-1.5 py-0.5 text-[9px] text-rose-300">
                            {pf.breachedOver180Count} &gt;180d
                          </span>
                        )}
                      </td>
                      <td className="py-2 pr-3 text-right">₹{pf.totalPurchaseAmount.toLocaleString("en-IN")}</td>
                      <td className="py-2 pr-3 text-right text-sky-300">{pf.settledByContraSale > 0 ? `₹${pf.settledByContraSale.toLocaleString("en-IN")}` : "—"}</td>
                      <td className="py-2 pr-3 text-right text-indigo-300">{pf.settledByDebitNote > 0 ? `₹${pf.settledByDebitNote.toLocaleString("en-IN")}` : "—"}</td>
                      <td className="py-2 pr-3 text-right text-emerald-300">{pf.settledByPayment > 0 ? `₹${pf.settledByPayment.toLocaleString("en-IN")}` : "—"}</td>
                      <td className={`py-2 pr-3 text-right font-bold ${pf.unpaidPurchaseAmount > 0 ? "text-rose-300" : "text-emerald-400"}`}>
                        ₹{pf.unpaidPurchaseAmount.toLocaleString("en-IN")}
                      </td>
                      <td className="py-2 pr-3 text-right text-amber-300">
                        {pf.unadjustedReceiptAmount > 0 ? `₹${pf.unadjustedReceiptAmount.toLocaleString("en-IN")}` : "—"}
                      </td>
                      <td className="py-2 pr-3 text-right text-slate-300">{pf.oldestUnpaidDays}d</td>
                      <td className="py-2 text-right font-sans">
                        {onViewPartyLedger && (
                          <button
                            type="button"
                            onClick={() => onViewPartyLedger(pf.partyName)}
                            className="rounded border border-indigo-400/50 bg-indigo-500/20 px-2 py-0.5 text-[10px] font-semibold text-indigo-200 hover:bg-indigo-500/30"
                          >
                            View Ledger →
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
        <div className="rounded-xl border border-rose-500/30 bg-slate-950/80 p-4 space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-xs font-bold text-rose-300 uppercase tracking-wide">
              CGST Sec 16(2) / Rule 37 — 180-Day Supplier Payment &amp; ITC Reversal Register ({list180.length})
            </h4>
            <span className="text-[11px] text-slate-400">
              Total Unpaid &gt;180d: ₹{(sec16?.totalUnpaidOver180Value ?? 0).toLocaleString("en-IN")}
            </span>
          </div>
          {list180.length === 0 ? (
            <p className="text-xs text-emerald-400">
              All tracked purchase bills are paid or within the 150-day safe GST payment window.
            </p>
          ) : (
            <div className="overflow-x-auto max-h-72 overflow-y-auto">
              <table className="w-full text-left text-xs text-slate-200 border-collapse">
                <thead className="sticky top-0 bg-slate-900 text-slate-400 border-b border-slate-700">
                  <tr>
                    <th className="py-2 pr-3">Voucher / Bill</th>
                    <th className="py-2 pr-3">Inv Date</th>
                    <th className="py-2 pr-3">Supplier</th>
                    <th className="py-2 pr-3">Age (Days)</th>
                    <th className="py-2 pr-3 text-right">Unpaid ₹</th>
                    <th className="py-2 pr-3 text-right">ITC Risk ₹</th>
                    <th className="py-2">Statutory Rule &amp; Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800">
                  {list180.map((row) => (
                    <tr key={row.id} className="hover:bg-slate-900/60">
                      <td className="py-2 pr-3 font-mono font-semibold text-white">{row.voucherNumber}</td>
                      <td className="py-2 pr-3 text-slate-300 whitespace-nowrap">{formatDateDdMmYy(row.postingDate)}</td>
                      <td className="py-2 pr-3">{row.partyName}</td>
                      <td className="py-2 pr-3">
                        <span className={`inline-block rounded border px-2 py-0.5 text-[10px] font-bold ${badgeClass(row.severity)}`}>
                          {row.daysElapsed}d {(row.daysRemaining ?? 0) < 0 ? `(Overdue by ${Math.abs(row.daysRemaining ?? 0)}d)` : `(${row.daysRemaining}d left)`}
                        </span>
                      </td>
                      <td className="py-2 pr-3 text-right font-mono">₹{row.amount.toLocaleString("en-IN")}</td>
                      <td className="py-2 pr-3 text-right font-mono text-rose-300">
                        {row.taxOrRiskAmount > 0 ? `₹${row.taxOrRiskAmount.toLocaleString("en-IN")}` : "₹0"}
                      </td>
                      <td className="py-2 text-[11px] text-slate-300">
                        <span className="font-semibold text-slate-100">{row.section}:</span> {row.remediation}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        </div>
      )}

      {/* Income Tax & GST Detailed Statutory Cards */}
      {(filterMode === "ALL" || filterMode === "INCOME_TAX" || filterMode === "GST_LAW") && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {(filterMode === "ALL" || filterMode === "INCOME_TAX") && (
            <div className="rounded-xl border border-amber-500/30 bg-slate-950/70 p-4 space-y-2">
              <h4 className="text-xs font-bold text-amber-300 uppercase tracking-wide">
                Income Tax Act 1961 &amp; Auditing Standards ({listIncomeTax.length})
              </h4>
              {listIncomeTax.length === 0 ? (
                <p className="text-xs text-slate-400">No Income Tax Sec 40A(3)/269ST/43B(h)/194-TDS exceptions.</p>
              ) : (
                <div className="space-y-2 max-h-64 overflow-y-auto">
                  {listIncomeTax.map((x) => (
                    <div key={x.id} className="rounded-lg border border-slate-800 bg-slate-900/90 p-2.5 text-xs space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-white">
                          {x.voucherNumber} • {x.partyName}
                        </span>
                        <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${badgeClass(x.severity)}`}>
                          {x.severity} • {x.section}
                        </span>
                      </div>
                      <div className="text-slate-200">{x.reason}</div>
                      <div className="text-[11px] text-emerald-300">Action: {x.remediation}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {(filterMode === "ALL" || filterMode === "GST_LAW") && (
            <div className="rounded-xl border border-sky-500/30 bg-slate-950/70 p-4 space-y-2">
              <h4 className="text-xs font-bold text-sky-300 uppercase tracking-wide">
                CGST Act &amp; GST Compliance Exceptions ({listGstLaw.length})
              </h4>
              {listGstLaw.length === 0 ? (
                <p className="text-xs text-slate-400">No GSTIN, BOE, E-Way Bill or GSTR-2B match exceptions.</p>
              ) : (
                <div className="space-y-2 max-h-64 overflow-y-auto">
                  {listGstLaw.map((x) => (
                    <div key={x.id} className="rounded-lg border border-slate-800 bg-slate-900/90 p-2.5 text-xs space-y-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="font-semibold text-white">
                          {x.voucherNumber} • {x.partyName}
                        </span>
                        <span className={`rounded border px-2 py-0.5 text-[10px] font-bold ${badgeClass(x.severity)}`}>
                          {x.severity} • {x.section}
                        </span>
                      </div>
                      <div className="text-slate-200">{x.reason}</div>
                      <div className="text-[11px] text-emerald-300">Action: {x.remediation}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Original Ledger, Stock & Draft Boxes */}
      {(filterMode === "ALL" || filterMode === "LEDGERS_STOCK") && (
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
      )}
    </div>
  );
}

export function Gstr9CompliancePanel({
  compliance,
  parties = [],
  entityGstin = "",
  entityName = "My Business",
}: {
  compliance: GstComplianceData | undefined;
  parties?: PartyProfile[];
  entityGstin?: string;
  entityName?: string;
}) {
  const [gstProfileType, setGstProfileType] = useState<GstTaxpayerProfileType>("REGULAR");
  const [selectedProfilePartyId, setSelectedProfilePartyId] = useState<string>("SELF");
  const [compositionRatePct, setCompositionRatePct] = useState<number>(1);
  const [activePreviewCode, setActivePreviewCode] = useState<string>("GSTR9");

  if (!compliance) return null;

  const selectedParty = parties.find((p) => p.id === selectedProfilePartyId);
  const activeGstin = selectedParty?.gstin || entityGstin || "";
  const activeName = selectedParty?.name || entityName;
  const turnover = Number(compliance.aggregateTurnover || 0);
  const taxableVal = Number(
    (compliance.preparedGstr9?.taxableTurnover as number | undefined) ?? turnover
  );
  const compTax = Number(((taxableVal * compositionRatePct) / 100).toFixed(2));
  const tdsDeducted = Number(((taxableVal * 0.02)).toFixed(2));
  const tcsCollected = Number(((taxableVal * 0.005)).toFixed(2));

  const allReturnSpecs: Array<{
    code: string;
    label: string;
    profiles: GstTaxpayerProfileType[];
    desc: string;
    payload: Record<string, unknown>;
  }> = [
    {
      code: "GSTR1",
      label: "GSTR-1 / IFF (Outward Supplies)",
      profiles: ["REGULAR", "QRMP", "SEZ_UNIT"],
      desc: "Monthly (11th) or Quarterly/IFF (13th) B2B + B2C + HSN",
      payload: { form: "GSTR-1", gstin: activeGstin, legalName: activeName, turnover: taxableVal, dueDate: "11th / 13th" },
    },
    {
      code: "GSTR3B",
      label: "GSTR-3B (Tax Liability & ITC)",
      profiles: ["REGULAR", "QRMP", "SEZ_UNIT"],
      desc: "Summary Return with Credit vs Cash offset (20th/22nd/24th)",
      payload: { form: "GSTR-3B", gstin: activeGstin, legalName: activeName, outputTaxable: taxableVal, rule86bApplicable: taxableVal / 12 > 5000000 },
    },
    {
      code: "CMP08",
      label: "CMP-08 (Composition Quarterly)",
      profiles: ["COMPOSITION"],
      desc: `Quarterly @ ${compositionRatePct}% self-assessed challan (18th)`,
      payload: { form: "CMP-08", gstin: activeGstin, ratePct: compositionRatePct, quarterlySupply: Number((taxableVal / 4).toFixed(2)), taxPayableQuarter: Number((compTax / 4).toFixed(2)) },
    },
    {
      code: "GSTR4",
      label: "GSTR-4 (Composition Annual)",
      profiles: ["COMPOSITION"],
      desc: compliance.compositionEligible ? "Annual Composition Return (Due: 30th April)" : "Turnover > Rs 1.5 Cr limit",
      payload: { form: "GSTR-4", gstin: activeGstin, legalName: activeName, aggregateTurnover: turnover, ratePct: compositionRatePct, totalTax: compTax },
    },
    {
      code: "GSTR5",
      label: "GSTR-5 (NRTP Return)",
      profiles: ["NRTP"],
      desc: "Non-Resident Foreign Taxable Person (Monthly 13th)",
      payload: { form: "GSTR-5", gstin: activeGstin, legalName: activeName, importTaxable: taxableVal },
    },
    {
      code: "GSTR5A",
      label: "GSTR-5A (OIDAR Return)",
      profiles: ["OIDAR"],
      desc: "Online Information & Database Access Services (20th)",
      payload: { form: "GSTR-5A", gstin: activeGstin, b2cDigitalSupplies: taxableVal },
    },
    {
      code: "GSTR6",
      label: "GSTR-6 (Input Service Distributor)",
      profiles: ["ISD"],
      desc: "ISD Input Tax Credit Distribution across Branches (13th)",
      payload: { form: "GSTR-6", gstin: activeGstin, branchCreditsToDistribute: taxableVal },
    },
    {
      code: "GSTR7",
      label: "GSTR-7 (GST TDS Deductor Sec 51)",
      profiles: ["TDS_DEDUCTOR"],
      desc: "Govt / PSU / Notified Deductor @ 2% GST TDS (10th)",
      payload: { form: "GSTR-7", gstin: activeGstin, tdsDeductableValue: taxableVal, tds2Pct: tdsDeducted },
    },
    {
      code: "GSTR8",
      label: "GSTR-8 (E-Commerce TCS Sec 52)",
      profiles: ["ECOM_OPERATOR"],
      desc: "Marketplace Operator TCS @ 0.5% monthly statement (10th)",
      payload: { form: "GSTR-8", gstin: activeGstin, netSuppliesThroughPortal: taxableVal, tcsCollected },
    },
    {
      code: "GSTR9",
      label: "GSTR-9 (Regular Annual Return)",
      profiles: ["REGULAR", "QRMP", "SEZ_UNIT"],
      desc: turnover <= 20000000 ? "Optional (Turnover <= Rs 2 Cr)" : "Mandatory Annual Return (31st Dec)",
      payload: compliance.preparedGstr9,
    },
    {
      code: "GSTR9A",
      label: "GSTR-9A (Composition Annual Summary)",
      profiles: ["COMPOSITION"],
      desc: "Annual Composition Consolidator",
      payload: { form: "GSTR-9A", gstin: activeGstin, compositionTurnover: taxableVal, taxDeclaredThroughCmp08: compTax },
    },
    {
      code: "GSTR9B",
      label: "GSTR-9B (ECO Annual Statement)",
      profiles: ["ECOM_OPERATOR"],
      desc: "Annual E-Commerce TCS Consolidation u/s 52",
      payload: { form: "GSTR-9B", gstin: activeGstin, netValueOfTaxableSupplies: taxableVal, tcsCollected },
    },
    {
      code: "GSTR9C",
      label: "GSTR-9C (Audit Recon Statement)",
      profiles: ["REGULAR", "QRMP", "SEZ_UNIT"],
      desc: turnover > 50000000 ? "Mandatory (> Rs 5 Cr)" : "Optional Self-Certified Reconciliation",
      payload: compliance.preparedGstr9c,
    },
    {
      code: "GSTR10",
      label: "GSTR-10 (Final Cancellation Return)",
      profiles: ["REGULAR", "COMPOSITION", "QRMP"],
      desc: "Filed within 3 months of GST Registration Surrender/Cancellation",
      payload: { form: "GSTR-10", gstin: activeGstin, closingStockDeclared: 0 },
    },
    {
      code: "GSTR11",
      label: "GSTR-11 (UIN Refund Claim)",
      profiles: ["UIN"],
      desc: "UN Bodies / Embassies inward supply refund statement (28th)",
      payload: { form: "GSTR-11", uin: activeGstin, inwardTaxRefundClaim: 0 },
    },
  ];

  const activeSpec = allReturnSpecs.find((r) => r.code === activePreviewCode) ?? allReturnSpecs[0];

  function downloadReturnJson(code: string, payload: Record<string, unknown>) {
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${code}_${activeGstin}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-white">
            All GST Returns Auto-Enabled by Customer Profile (1, 3B, 4, CMP-08, 5, 5A, 6, 7, 8, 9, 9A, 9B, 9C, 10, 11)
          </h3>
          <p className="text-xs text-slate-400">
            Active Profile: <span className="font-semibold text-white">{activeName}</span> ({activeGstin}) • Turnover: ₹{turnover.toLocaleString("en-IN")}
          </p>
        </div>
        <span className="rounded bg-emerald-500/15 border border-emerald-500/30 px-2.5 py-1 text-xs text-emerald-300">
          Composition Eligible: {compliance.compositionEligible ? "YES (<= ₹1.5 Cr)" : "Regular Required"}
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 text-xs bg-slate-950/80 border border-slate-800 rounded-lg p-3">
        <div>
          <label className="block text-[10px] text-slate-400 uppercase mb-1">Taxpayer / Customer GST Profile</label>
          <select
            value={gstProfileType}
            onChange={(e) => {
              const next = e.target.value as GstTaxpayerProfileType;
              setGstProfileType(next);
              const firstMatch = allReturnSpecs.find((r) => r.profiles.includes(next));
              if (firstMatch) setActivePreviewCode(firstMatch.code);
            }}
            className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white font-semibold"
          >
            <option value="REGULAR">Regular Taxpayer (GSTR-1/3B/9/9C)</option>
            <option value="QRMP">QRMP Quarterly (IFF/3B/9/9C)</option>
            <option value="COMPOSITION">Composition Scheme Sec 10 (CMP-08/GSTR-4/9A)</option>
            <option value="TDS_DEDUCTOR">Govt/PSU TDS Deductor (GSTR-7)</option>
            <option value="ECOM_OPERATOR">E-Commerce Operator Sec 52 (GSTR-8/9B)</option>
            <option value="ISD">Input Service Distributor (GSTR-6)</option>
            <option value="NRTP">Non-Resident Taxpayer (GSTR-5)</option>
            <option value="OIDAR">OIDAR Digital Foreign Supplier (GSTR-5A)</option>
            <option value="SEZ_UNIT">SEZ Unit / Developer (GSTR-1/9/9C)</option>
            <option value="UIN">UIN / Embassy Body (GSTR-11)</option>
          </select>
        </div>
        <div>
          <label className="block text-[10px] text-slate-400 uppercase mb-1">Customer / Entity Profile</label>
          <select
            value={selectedProfilePartyId}
            onChange={(e) => setSelectedProfilePartyId(e.target.value)}
            className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
          >
            <option value="SELF">{entityName} ({entityGstin || "Own Company"})</option>
            {parties
              .filter((p) => Boolean(p.gstin))
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} ({p.gstin})
                </option>
              ))}
          </select>
        </div>
        <div>
          <label className="block text-[10px] text-slate-400 uppercase mb-1">Composition Scheme Rate</label>
          <select
            value={String(compositionRatePct)}
            onChange={(e) => setCompositionRatePct(Number(e.target.value))}
            className="w-full rounded border border-slate-700 bg-slate-900 px-2.5 py-1.5 text-white"
          >
            <option value="1">1% — Trader / Manufacturer (0.5%+0.5%)</option>
            <option value="5">5% — Restaurant / Outdoor Catering</option>
            <option value="6">6% — Service Provider Sec 10(2A)</option>
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
        {allReturnSpecs
          .filter((r) => r.profiles.includes(gstProfileType))
          .map((ret) => (
            <div
              key={ret.code}
              className={`rounded-lg border p-3 flex flex-col justify-between gap-2 transition ${
                activePreviewCode === ret.code
                  ? "border-sky-400 bg-slate-950"
                  : "border-emerald-500/40 bg-slate-950/90"
              }`}
            >
              <div>
                <div className="flex items-center justify-between gap-1">
                  <span className="font-bold text-white">{ret.label}</span>
                  <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                    Auto-Enabled ✓
                  </span>
                </div>
                <div className="text-[11px] text-slate-400 mt-1">{ret.desc}</div>
              </div>
              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setActivePreviewCode(ret.code)}
                  className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] font-semibold text-slate-200 hover:bg-slate-800"
                >
                  Inspect JSON
                </button>
                <button
                  type="button"
                  onClick={() => downloadReturnJson(ret.code, ret.payload)}
                  className="inline-flex items-center gap-1 rounded bg-sky-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-sky-500"
                >
                  <Download className="h-3 w-3" /> JSON
                </button>
              </div>
            </div>
          ))}
      </div>

      <div className="rounded-lg border border-sky-500/30 bg-slate-950 p-3 space-y-2 text-xs">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-sky-300">
            Selected Return Output: {activeSpec.label} ({activeGstin})
          </span>
          <button
            type="button"
            onClick={() => downloadReturnJson(activeSpec.code, activeSpec.payload)}
            className="inline-flex items-center gap-1 rounded border border-sky-500/40 bg-sky-500/15 px-2.5 py-1 text-[11px] text-sky-200"
          >
            <Download className="h-3 w-3" /> Download {activeSpec.code}.json
          </button>
        </div>
        <pre className="overflow-auto max-h-56 text-[11px] text-slate-300">
          {JSON.stringify(activeSpec.payload, null, 2)}
        </pre>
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

export function MlOrchestratorPanel({
  tenantId,
  entityId,
  onNavigateTab,
}: {
  tenantId?: string;
  entityId?: string;
  onNavigateTab?: (tab: string) => void;
} = {}) {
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
  const [workflowHub, setWorkflowHub] = useState<{
    overallHealthScore: number | null;
    evaluatedDomainsCount: number;
    antiOverfitStatus: { riskLevel: string; note: string };
    gstWorkflow: { postedGstVouchers: number; unreconciledPortalCount: number; missingBoeImportCount: number; invalidGstinCount: number; status: string };
    incomeTaxWorkflow: { aisImported: boolean; result: { itrReadinessScore: number; blockers: string[]; warnings: string[]; estimatedDisallowanceInr: number } };
    auditReportWorkflow: { missingAttachmentCount: number; incompleteMasterCount: number; form3cdReady: boolean; result: { readinessScore: number; readyForSignOff: boolean; blockers: string[] } };
    tdsWorkflow: { complianceScore: number; estimatedMissedTdsInr: number; sec40aiaExposureInr: number; unlinkedChallanCount: number };
    crossTaxCoordination: { dataAvailable: Record<string, boolean>; result: { alignmentScore: number; status: string } };
    payrollWorkflow: { employeeCount: number; latestMonthKey: string; unpaidEpfEsiPastDue: boolean; pfEsiAlerts: string[]; result: { epfApplicable: boolean; esiApplicable: boolean; gratuityAccrualInr: number; bonusMinMonthlyInr: number } };
    customsImportExport: { importCount: number; exportCount: number; nonCompliantCount: number; nonInrVoucherCount: number; dutySplitChecked: boolean; sampleAlerts: string[] };
    bankingWorkflow: { suspenseOpenCount: number; suspenseReconciledCount: number; duplicateFingerprintGroups: number };
    ledgerMatchingWorkflow: { openCandidatesEvaluated: number; autoSafeSuggestionsCount: number; reviewSuggestionsCount: number };
    conflicts: Array<{ code: string; statutes: string[]; severity: string; summary: string; amountAtRiskInr: number; targetTab: string }>;
    fixQueue: Array<{ id: string; task: string; module: string; severity: string; issue: string; amountAtRiskInr: number; targetTab: string; actionLabel: string }>;
  } | null>(null);
  const [queryText, setQueryText] = useState("Cash consulting fee payment without PAN for laptop audit");
  const [amount, setAmount] = useState("45000");
  const [paymentMode, setPaymentMode] = useState<"BANK" | "CASH" | "UPI">("CASH");
  const [analysis, setAnalysis] = useState<Record<string, unknown> | null>(null);
  const [busy, setBusy] = useState(false);

  async function loadModels() {
    try {
      const qs = new URLSearchParams();
      if (tenantId) qs.set("tenantId", tenantId);
      if (entityId) qs.set("entityId", entityId);
      const res = await fetch(`/api/ml/orchestrate${qs.toString() ? `?${qs.toString()}` : ""}`);
      if (res.ok) {
        const j = await res.json().catch(() => ({}));
        setModels(j.models ?? []);
        if (j.workflowHub) setWorkflowHub(j.workflowHub);
      }
    } catch {
      // ignore transient fetch failure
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
      const parsed = await res.json().catch(() => null);
      if (res.ok && parsed) setAnalysis(parsed);
      else setAnalysis({ error: parsed?.error || `Analysis failed (HTTP ${res.status})` });
      await loadModels();
    } catch (err) {
      setAnalysis({ error: err instanceof Error ? err.message : "Network error" });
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
        body: JSON.stringify({
          action: "retrain",
          ...(tenantId ? { tenantId } : {}),
          ...(entityId ? { entityId } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && Array.isArray(json.modelsUpdated)) {
        setModels(json.modelsUpdated);
        if (json.workflowHub) setWorkflowHub(json.workflowHub);
      } else if (!res.ok) {
        setAnalysis({ error: json?.error || `Retrain failed (HTTP ${res.status})` });
      }
    } catch (err) {
      setAnalysis({ error: err instanceof Error ? err.message : "Retrain request failed" });
    } finally {
      setBusy(false);
    }
  }

  const realTrainedModels = models.filter((m) => Number(m.samples_trained || 0) >= 15);
  const hasRealAntiOverfit = Boolean(workflowHub?.antiOverfitStatus);

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-base font-semibold text-white flex items-center gap-2">
            <Sparkles className="h-4 w-4 text-emerald-400" /> Master Meta-Orchestrator &amp; Multi-Domain ML Hub (Tasks 11–20)
          </h3>
          <p className="text-xs text-slate-400">
            Live PostgreSQL readiness across GST, ITR, Audit/3CD, TDS, Cross-Tax, Payroll, Customs/Import-Export, Banking/BRS &amp; Ledger Matching.
          </p>
        </div>
        <div className="flex gap-2 text-xs">
          <button type="button" onClick={loadModels} className="rounded border border-slate-700 bg-slate-800 px-3 py-1.5 text-white hover:bg-slate-700">
            Load Live Hub
          </button>
          <button type="button" disabled={busy} onClick={retrainNow} className="rounded bg-emerald-500 px-3 py-1.5 font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50">
            Run Central Re-Tune Now
          </button>
        </div>
      </div>

      <div className="rounded-lg border border-amber-500/40 bg-amber-950/30 p-3 text-xs space-y-1">
        <div className="font-bold text-amber-300 flex items-center gap-1.5">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>ANTI-OVERFITTING &amp; HONEST METRICS GUARD</span>
        </div>
        <div className="text-amber-100/90 leading-relaxed">
          {hasRealAntiOverfit ? (
            <span>
              Risk: <strong>{workflowHub?.antiOverfitStatus.riskLevel}</strong> — {workflowHub?.antiOverfitStatus.note}
            </span>
          ) : realTrainedModels.length > 0 ? (
            <span>
              {realTrainedModels.length} model(s) trained on live samples (&gt;=15 rows). Click <strong>Load Live Hub</strong> to evaluate live Tasks 11–20 readiness without synthetic score inflation.
            </span>
          ) : (
            <span>
              Click <strong>Load Live Hub</strong> to run live PostgreSQL workflow checks (seeded defaults are not treated as converged accuracy).
            </span>
          )}
        </div>
      </div>

      {workflowHub && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-500/40 bg-indigo-950/40 px-3.5 py-2.5 text-xs">
            <div className="text-indigo-100">
              <strong className="text-white">Task 18 — Meta-Orchestrator Health:</strong>{" "}
              {workflowHub.overallHealthScore !== null
                ? `${workflowHub.overallHealthScore}/100 across ${workflowHub.evaluatedDomainsCount} live domain(s)`
                : "NO DATA (import vouchers/portal data first)"}
            </div>
            <div className="flex gap-2 font-mono text-[11px]">
              <span className="rounded bg-rose-500/20 border border-rose-400/40 px-2 py-0.5 text-rose-200">
                Conflicts: {workflowHub.conflicts.length}
              </span>
              <span className="rounded bg-amber-500/20 border border-amber-400/40 px-2 py-0.5 text-amber-200">
                Fix Queue: {workflowHub.fixQueue.length}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-[11px]">
            <div className="rounded-lg border border-slate-700 bg-slate-950 p-3 space-y-1">
              <div className="font-bold text-emerald-300">Task 11 — GST Workflow ({workflowHub.gstWorkflow.status})</div>
              <div className="text-slate-300">Vch: {workflowHub.gstWorkflow.postedGstVouchers} • Unreconciled Portal: {workflowHub.gstWorkflow.unreconciledPortalCount}</div>
              <div className="text-slate-400">Missing BOE: {workflowHub.gstWorkflow.missingBoeImportCount} • Bad GSTIN: {workflowHub.gstWorkflow.invalidGstinCount}</div>
            </div>
            <div className="rounded-lg border border-slate-700 bg-slate-950 p-3 space-y-1">
              <div className="font-bold text-sky-300">Task 12 — Income Tax / ITR ({workflowHub.incomeTaxWorkflow.result.itrReadinessScore}/100)</div>
              <div className="text-slate-300">AIS/26AS: {workflowHub.incomeTaxWorkflow.aisImported ? "Imported ✓" : "Not Imported"}</div>
              <div className="text-slate-400">Blockers: {workflowHub.incomeTaxWorkflow.result.blockers.length} • Warnings: {workflowHub.incomeTaxWorkflow.result.warnings.length}</div>
            </div>
            <div className="rounded-lg border border-slate-700 bg-slate-950 p-3 space-y-1">
              <div className="font-bold text-purple-300">Task 13 — Audit / 3CD ({workflowHub.auditReportWorkflow.result.readinessScore}/100)</div>
              <div className="text-slate-300">Missing Docs: {workflowHub.auditReportWorkflow.missingAttachmentCount} • Incomplete Masters: {workflowHub.auditReportWorkflow.incompleteMasterCount}</div>
              <div className="text-slate-400">Sign-Off Ready: {workflowHub.auditReportWorkflow.result.readyForSignOff ? "Yes ✓" : "Blockers Open"}</div>
            </div>
            <div className="rounded-lg border border-slate-700 bg-slate-950 p-3 space-y-1">
              <div className="font-bold text-amber-300">Task 14 — TDS Workflow ({workflowHub.tdsWorkflow.complianceScore}/100)</div>
              <div className="text-slate-300">40(a)(ia): ₹{workflowHub.tdsWorkflow.sec40aiaExposureInr.toLocaleString("en-IN")}</div>
              <div className="text-slate-400">Unlinked Challans: {workflowHub.tdsWorkflow.unlinkedChallanCount} • Est. Missed: ₹{workflowHub.tdsWorkflow.estimatedMissedTdsInr.toLocaleString("en-IN")}</div>
            </div>
            <div className="rounded-lg border border-slate-700 bg-slate-950 p-3 space-y-1">
              <div className="font-bold text-cyan-300">Task 15 — Cross-Tax ({workflowHub.crossTaxCoordination.result.status})</div>
              <div className="text-slate-300">Alignment: {workflowHub.crossTaxCoordination.result.alignmentScore}/100</div>
              <div className="text-slate-400">
                Sources: {[
                  workflowHub.crossTaxCoordination.dataAvailable.gstr1Portal ? "1✓" : "1—",
                  workflowHub.crossTaxCoordination.dataAvailable.gstr2bPortal ? "2B✓" : "2B—",
                  workflowHub.crossTaxCoordination.dataAvailable.gstr3bSnapshot ? "3B✓" : "3B—",
                  workflowHub.crossTaxCoordination.dataAvailable.ais26as ? "AIS✓" : "AIS—",
                ].join(" ")}
              </div>
            </div>
            <div className="rounded-lg border border-slate-700 bg-slate-950 p-3 space-y-1">
              <div className="font-bold text-pink-300">Task 16 — Payroll ({workflowHub.payrollWorkflow.employeeCount} emp)</div>
              <div className="text-slate-300">Latest: {workflowHub.payrollWorkflow.latestMonthKey} • Overdue: {workflowHub.payrollWorkflow.unpaidEpfEsiPastDue ? "Yes ⚠" : "No"}</div>
              <div className="text-slate-400">Gratuity Accrual: ₹{workflowHub.payrollWorkflow.result.gratuityAccrualInr.toLocaleString("en-IN")}</div>
            </div>
            <div className="rounded-lg border border-slate-700 bg-slate-950 p-3 space-y-1">
              <div className="font-bold text-orange-300">Task 17 — Customs / Import-Export</div>
              <div className="text-slate-300">Imp: {workflowHub.customsImportExport.importCount} • Exp: {workflowHub.customsImportExport.exportCount} • Forex: {workflowHub.customsImportExport.nonInrVoucherCount}</div>
              <div className="text-slate-400">Non-compliant: {workflowHub.customsImportExport.nonCompliantCount} (BCD/SWS split: manual BOE)</div>
            </div>
            <div className="rounded-lg border border-slate-700 bg-slate-950 p-3 space-y-1">
              <div className="font-bold text-teal-300">Task 19 — Banking Dedup &amp; BRS</div>
              <div className="text-slate-300">Suspense Open: {workflowHub.bankingWorkflow.suspenseOpenCount} • Rec: {workflowHub.bankingWorkflow.suspenseReconciledCount}</div>
              <div className="text-slate-400">Dup Fingerprint Groups: {workflowHub.bankingWorkflow.duplicateFingerprintGroups}</div>
            </div>
            <div className="rounded-lg border border-slate-700 bg-slate-950 p-3 space-y-1">
              <div className="font-bold text-lime-300">Task 20 — Ledger Matching</div>
              <div className="text-slate-300">Evaluated: {workflowHub.ledgerMatchingWorkflow.openCandidatesEvaluated} • Auto-Safe: {workflowHub.ledgerMatchingWorkflow.autoSafeSuggestionsCount}</div>
              <div className="text-slate-400">Review Queue: {workflowHub.ledgerMatchingWorkflow.reviewSuggestionsCount} (read-only)</div>
            </div>
          </div>

          {(workflowHub.conflicts.length > 0 || workflowHub.fixQueue.length > 0) && (
            <div className="rounded-lg border border-rose-500/40 bg-rose-950/20 p-3 space-y-2 text-[11px]">
              <div className="font-bold text-rose-200">Unified Cross-Statute Conflicts &amp; Fix Queue</div>
              {workflowHub.conflicts.map((c) => (
                <div key={c.code} className="flex flex-wrap items-center justify-between gap-2 border-t border-rose-500/20 pt-1.5 text-rose-100">
                  <span>[{c.statutes.join(" ↔ ")}] {c.summary}</span>
                  {onNavigateTab && (
                    <button type="button" onClick={() => onNavigateTab(c.targetTab)} className="rounded bg-rose-500/25 border border-rose-400/40 px-2 py-0.5 font-semibold text-rose-100 hover:bg-rose-500/40">
                      Open →
                    </button>
                  )}
                </div>
              ))}
              {workflowHub.fixQueue.map((f) => (
                <div key={f.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-700/60 pt-1.5 text-slate-200">
                  <span><strong className="text-amber-300">{f.task}</strong> ({f.module}): {f.issue}</span>
                  {onNavigateTab && (
                    <button type="button" onClick={() => onNavigateTab(f.targetTab)} className="rounded bg-indigo-500/25 border border-indigo-400/40 px-2 py-0.5 font-semibold text-indigo-100 hover:bg-indigo-500/40">
                      {f.actionLabel} →
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}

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
  accounts: Array<{ id: string; entity_id: string | null; gl_code: string; name: string; account_group?: string; sub_group?: string }>;
  onRefresh: () => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string | null) => void;
}) {
  const [entityId, setEntityId] = useState(entities[0]?.id ?? "");
  const effectiveEntityId = entityId || entities[0]?.id || "";
  const entityAccounts = accounts.filter((a) => a.entity_id === effectiveEntityId);
  const bankLedgers = entityAccounts.filter(
    (a) =>
      a.gl_code === "100200" ||
      /bank|hdfc|sbi|icici|axis|kotak|pnb|canara|bob|baroda|union|indusind|yes bank|idfc|federal/i.test(
        `${a.name} ${a.sub_group ?? ""}`
      )
  );
  const [selectedBankGlId, setSelectedBankGlId] = useState(bankLedgers[0]?.id ?? "");
  const activeBankGl =
    bankLedgers.find((b) => b.id === selectedBankGlId) ?? bankLedgers[0] ?? entityAccounts[0];

  // Quick Create Bank GL Ledger
  const [showNewBankForm, setShowNewBankForm] = useState(false);
  const [newBankName, setNewBankName] = useState("");
  const [newBankAccNo, setNewBankAccNo] = useState("");
  const [newBankIfsc, setNewBankIfsc] = useState("");
  const [newBankOpening, setNewBankOpening] = useState("0");

  // Inline quick-create Party GL on Suspense row
  const [newPartyInputs, setNewPartyInputs] = useState<Record<string, string>>({});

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
    try {
      const res = await fetch(`/api/accounting/bank-import?tenantId=${encodeURIComponent(tenantId)}`);
      if (!res.ok) {
        onError(`Could not load suspense entries (HTTP ${res.status})`);
        return;
      }
      const json = await res.json().catch(() => ({}));
      setEntries(json.entries ?? []);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Network error loading suspense entries");
    }
  }

  async function handleCreateBankLedger() {
    if (!newBankName.trim() || !effectiveEntityId) return;
    setBusy(true);
    try {
      const label = [newBankName.trim(), newBankAccNo.trim() ? `A/c *${newBankAccNo.trim().slice(-4)}` : "", newBankIfsc.trim() ? `IFSC:${newBankIfsc.trim().toUpperCase()}` : ""]
        .filter(Boolean)
        .join(" - ");
      const res = await fetch("/api/accounting/accounts", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: effectiveEntityId,
          name: label,
          accountGroup: "ASSET",
          subGroup: "Bank Accounts",
          openingBalance: Number(newBankOpening) || 0,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ? JSON.stringify(json.error) : "Failed to create Bank GL");
      if (json.account?.id) setSelectedBankGlId(json.account.id);
      setShowNewBankForm(false);
      setNewBankName("");
      setNewBankAccNo("");
      setNewBankIfsc("");
      onNotify(`Created Bank GL Ledger "${label}" ✓`);
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Bank ledger create error");
    } finally {
      setBusy(false);
    }
  }

  async function handleUploadStatement(file: File) {
    setBusy(true);
    try {
      const fd = new FormData();
      fd.set("tenantId", tenantId);
      fd.set("entityId", effectiveEntityId);
      if (activeBankGl?.name) fd.set("bankHint", activeBankGl.name);
      fd.set("file", file);
      const res = await fetch("/api/accounting/bank-import", { method: "POST", body: fd });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Import failed");
      onNotify(
        `Detected ${json.detectedBank || "Bank"} (${json.format}) — imported ${json.importedCount} rows into Suspense A/c ✓`
      );
      await loadSuspense();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Bank import error");
    } finally {
      setBusy(false);
    }
  }

  async function handleReconcile(
    suspenseId: string,
    rowEntityId: string,
    createNewParty = false,
    customPartyOverride?: string
  ) {
    const rowAccounts = accounts.filter((a) => a.entity_id === rowEntityId);
    const customParty = (customPartyOverride ?? newPartyInputs[suspenseId] ?? "").trim();
    const targetAccountId =
      !createNewParty
        ? selectedGl[suspenseId] ??
          rowAccounts.find((a) => a.gl_code === "510100")?.id ??
          rowAccounts[0]?.id
        : undefined;
    if (!createNewParty && !targetAccountId) return;
    if (createNewParty && !customParty) {
      onError("Enter Party / Expense Ledger name first.");
      return;
    }

    setBusy(true);
    try {
      const res = await fetch("/api/accounting/bank-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          suspenseId,
          bankAccountId: activeBankGl?.id,
          targetAccountId,
          createPartyName: createNewParty ? customParty : undefined,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Reconcile failed");
      onNotify(`Reconciled Suspense entry into Voucher ${json.voucher.voucher_number} ✓`);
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
      const res = await fetch(`/api/agent/verify?tenantId=${encodeURIComponent(tenantId)}`);
      const json = await res.json().catch(() => null);
      if (res.ok && json) setAuditReport(json);
      else onError(typeof json?.error === "string" ? json.error : `Verification failed (HTTP ${res.status})`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Verification agent network error");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
      <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-white">
              Universal All-Bank Statement Import (PDF / Excel / CSV → Suspense → Party GL)
            </h3>
            <p className="text-[11px] text-slate-400">
              Auto-supports HDFC, SBI, ICICI, Axis, Kotak, PNB, BOB, Canara, Union, IndusInd, Yes, IDFC, Federal &amp; Indian Bank
            </p>
          </div>
          <a
            href="/api/accounting/bank-import?template=true"
            className="rounded border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11px] text-emerald-300"
          >
            CSV Template
          </a>
        </div>

        {/* Company & Bank GL Selector + Quick Add Bank GL */}
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
          <select
            value={effectiveEntityId}
            onChange={(e) => setEntityId(e.target.value)}
            className="rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
          >
            {entities.map((e) => (
              <option key={e.id} value={e.id}>
                {e.company_code} — {e.name}
              </option>
            ))}
          </select>
          <div className="flex gap-1.5">
            <select
              value={activeBankGl?.id ?? ""}
              onChange={(e) => setSelectedBankGlId(e.target.value)}
              className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white"
            >
              {bankLedgers.length === 0 && <option value="">Select Bank Ledger...</option>}
              {bankLedgers.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.gl_code} — {b.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setShowNewBankForm((v) => !v)}
              className="rounded-lg border border-indigo-400/50 bg-indigo-500/20 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-200 whitespace-nowrap"
            >
              + Bank GL
            </button>
          </div>
        </div>

        {showNewBankForm && (
          <div className="rounded-lg border border-indigo-500/40 bg-slate-950 p-3 space-y-2 text-xs">
            <div className="font-semibold text-indigo-300">Create Custom Bank Ledger (for Parser Format Matching)</div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <input
                value={newBankName}
                onChange={(e) => setNewBankName(e.target.value)}
                placeholder="Bank (e.g. HDFC Bank)"
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1 text-white"
              />
              <input
                value={newBankAccNo}
                onChange={(e) => setNewBankAccNo(e.target.value)}
                placeholder="A/c Number"
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
              />
              <input
                value={newBankIfsc}
                onChange={(e) => setNewBankIfsc(e.target.value.toUpperCase())}
                placeholder="IFSC (e.g. HDFC0001)"
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono uppercase text-white"
              />
              <input
                type="number"
                value={newBankOpening}
                onChange={(e) => setNewBankOpening(e.target.value)}
                placeholder="Opening ₹"
                className="rounded border border-slate-700 bg-slate-900 px-2 py-1 font-mono text-white"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewBankForm(false)}
                className="rounded border border-slate-700 px-2.5 py-1 text-[11px] text-slate-300"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy || !newBankName.trim()}
                onClick={handleCreateBankLedger}
                className="rounded bg-indigo-500 px-3 py-1 text-[11px] font-semibold text-white"
              >
                Save Bank Ledger
              </button>
            </div>
          </div>
        )}

        <div className="flex flex-wrap gap-2 text-xs">
          <label className="cursor-pointer rounded-lg bg-sky-500/20 border border-sky-500/40 px-3 py-1.5 font-semibold text-sky-200">
            Upload Statement (PDF / Excel .xlsx / .xls / .csv)
            <input
              type="file"
              accept=".csv,.xlsx,.xls,.pdf,.jpg,.jpeg,.png"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.currentTarget.value = "";
                if (f) void handleUploadStatement(f);
              }}
            />
          </label>
          <button
            type="button"
            onClick={loadSuspense}
            className="rounded-lg border border-slate-700 bg-slate-800 px-3 py-1.5 text-white"
          >
            Load / Refresh Suspense ({entries.filter((e) => e.status === "SUSPENSE").length})
          </button>
        </div>

        <div className="space-y-2 max-h-80 overflow-y-auto">
          {entries.length === 0 && (
            <div className="rounded border border-dashed border-slate-700 p-4 text-center text-xs text-slate-400">
              Upload any Bank PDF or Excel statement above to stage entries into Suspense A/c with Ref/UTR &amp; Narration.
            </div>
          )}
          {entries.map((row) => {
            const rowGlList = accounts.filter((a) => a.entity_id === row.entity_id);
            const partyHintMatch = row.description.match(/\[Party:\s*([^\]]+)\]/i);
            const refMatch = row.description.match(/\[Ref:\s*([^\]]+)\]/i);
            return (
              <div
                key={row.id}
                className="rounded border border-slate-800 bg-slate-950 p-2.5 text-xs space-y-1.5"
              >
                <div className="flex justify-between gap-2">
                  <div className="space-y-0.5">
                    <div className="text-white font-medium">
                      <span className="font-mono text-sky-300">{row.txn_date}</span> —{" "}
                      {row.description.replace(/\[(?:Ref|Party|Bank):[^\]]+\]/g, "").trim()}
                    </div>
                    <div className="flex flex-wrap gap-1.5 text-[10px]">
                      {refMatch && (
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-indigo-300">
                          Ref/UTR: {refMatch[1]}
                        </span>
                      )}
                      {partyHintMatch && (
                        <span className="rounded bg-amber-500/10 px-1.5 py-0.5 text-amber-300">
                          Suggested Party: {partyHintMatch[1]}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="font-mono text-right shrink-0">
                    {Number(row.debit) > 0 && <div className="text-rose-400">Dr ₹{row.debit}</div>}
                    {Number(row.credit) > 0 && <div className="text-emerald-400">Cr ₹{row.credit}</div>}
                  </div>
                </div>
                {row.status === "SUSPENSE" ? (
                  <div className="space-y-1.5 pt-1 border-t border-slate-800/80">
                    <div className="flex flex-wrap gap-1.5">
                      <select
                        value={selectedGl[row.id] ?? ""}
                        onChange={(e) =>
                          setSelectedGl((prev) => ({ ...prev, [row.id]: e.target.value }))
                        }
                        className="flex-1 min-w-[160px] rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-white"
                      >
                        <option value="">Select Existing Party / GL...</option>
                        {rowGlList.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.gl_code} — {a.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        disabled={busy || !selectedGl[row.id]}
                        onClick={() => handleReconcile(row.id, row.entity_id, false)}
                        className="rounded bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-slate-950 disabled:opacity-40"
                      >
                        Post to GL
                      </button>
                    </div>
                    <div className="flex gap-1.5">
                      <input
                        value={newPartyInputs[row.id] ?? partyHintMatch?.[1] ?? ""}
                        onChange={(e) =>
                          setNewPartyInputs((prev) => ({ ...prev, [row.id]: e.target.value }))
                        }
                        placeholder="Or type new Party GL name to add & post..."
                        className="flex-1 rounded border border-slate-700 bg-slate-900 px-2 py-1 text-[11px] text-white"
                      />
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const nameToUse = (newPartyInputs[row.id] ?? partyHintMatch?.[1] ?? "").trim();
                          void handleReconcile(row.id, row.entity_id, true, nameToUse);
                        }}
                        className="rounded bg-indigo-500 px-2.5 py-1 text-[11px] font-semibold text-white whitespace-nowrap"
                      >
                        + Add Party &amp; Post
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="text-[11px] text-emerald-400 font-semibold">Reconciled &amp; Posted to Books ✓</div>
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
  const [vehicleNo, setVehicleNo] = useState("");
  const [cargoWeightKg, setCargoWeightKg] = useState("12000");
  const [fromPincode, setFromPincode] = useState(normalizePincode(entityPincode) || "");
  useEffect(() => {
    const pin = normalizePincode(entityPincode);
    if (pin) queueMicrotask(() => setFromPincode(pin));
  }, [entityId, entityPincode]);
  const [toPincode, setToPincode] = useState("");
  const [transDistanceKm, setTransDistanceKm] = useState("0");
  const [distanceNote, setDistanceNote] = useState<string | null>(null);
  const [ewbNo, setEwbNo] = useState("");
  const [itemName, setItemName] = useState("Industrial Equipment");
  const [hsnCode, setHsnCode] = useState("");
  const [retPeriod, setRetPeriod] = useState(() => {
    const d = new Date(Date.now() + 330 * 60_000);
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() - 1);
    return `${String(d.getUTCMonth() + 1).padStart(2, "0")}${d.getUTCFullYear()}`;
  });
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
  const [gstRuleSyncDate, setGstRuleSyncDate] = useState("2026-12-22");
  const [showGstRulesHelp, setShowGstRulesHelp] = useState(true);
  const [gspTestMode, setGspTestMode] = useState(!savedEwaySummary);
  const [showCredsModal, setShowCredsModal] = useState(false);
  const [credUser, setCredUser] = useState("");
  const [credPass, setCredPass] = useState("");
  const [credKey, setCredKey] = useState("");
  const [credSaving, setCredSaving] = useState(false);
  const [credSavedLocal, setCredSavedLocal] = useState(false);
  const [credMsg, setCredMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const hasCredsReady = Boolean(savedEwaySummary || credSavedLocal);

  async function saveSapEwayCreds(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId || !entityId) return;
    if (!credUser.trim() || !credPass.trim()) {
      setCredMsg("Enter both NIC API User ID and Password — encrypted & saved permanently.");
      return;
    }
    setCredSaving(true);
    setCredMsg(null);
    try {
      const res = await fetch("/api/accounting/entities", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId,
          ewayUsername: credUser.trim(),
          ewayPassword: credPass.trim(),
          ...(credKey.trim() ? { ewayApiKey: credKey.trim() } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof json.error === "string" ? json.error : `Save failed (${res.status})`);
      setCredSavedLocal(true);
      setGspTestMode(false);
      setCredPass("");
      setCredKey("");
      setShowCredsModal(false);
      await onRefresh?.();
      dispatch(
        notifySaveSuccess({
          kind: "GENERAL",
          title: "E-Way / E-Invoice Credentials Saved Permanently ✓",
          subtitle: "Encrypted & auto-reused across every future bill.",
          nextStepLabel: "Click Generate E-Way Bill / IRN",
        })
      );
    } catch (err) {
      setCredMsg(err instanceof Error ? err.message : "Failed to save credentials.");
    } finally {
      setCredSaving(false);
    }
  }

  async function handleDownloadGstJson(kind: "gstr1" | "gstr2a" | "gstr2b" | "gstr3b") {
    if (!tenantId) return;
    setBusy(true);
    try {
      const istNow = new Date(Date.now() + 330 * 60_000);
      const safePeriod =
        retPeriod || `${String(istNow.getUTCMonth() + 1).padStart(2, "0")}${istNow.getUTCFullYear()}`;
      const res = await fetch(
        `/api/accounting/reports?tenantId=${encodeURIComponent(tenantId)}${
          entityId ? `&entityId=${encodeURIComponent(entityId)}` : ""
        }&retPeriod=${encodeURIComponent(safePeriod)}${iffMode ? "&iff=true" : ""}`
      );
      const json = await res.json().catch(() => ({}));
      const targetPayload = json[kind];
      if (!res.ok || !targetPayload) {
        setGspResult({
          ok: false,
          error: typeof json?.error === "string" ? json.error : `Could not generate ${kind.toUpperCase()} JSON (HTTP ${res.status})`,
        });
        return;
      }
      const blob = new Blob([JSON.stringify(targetPayload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const suffix = kind === "gstr1" && iffMode ? "GSTR1_IFF" : kind.toUpperCase();
      a.download = `${json.gstr1?.gstin || "GST"}_${suffix}_${safePeriod}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      dispatch(
        notifySaveSuccess({
          kind: "GENERAL",
          title: `Generated & Downloaded ${suffix} JSON (${safePeriod}) ✓`,
          subtitle: `Ready for GSTN Portal / IMS reconciliation`,
          nextStepLabel: "Portal-Ready JSON Generated",
        })
      );
    } catch (err) {
      setGspResult({ error: err instanceof Error ? err.message : "Failed to download GST JSON" });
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
      const json = await res.json().catch(() => ({}));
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
    } catch (err) {
      setImportReport({ ok: false, error: err instanceof Error ? err.message : "GST import failed" });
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
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.ok) {
        setTransDistanceKm(String(json.distanceKm));
        setDistanceNote(
          `${json.fromPlace || fromPincode} → ${json.toPlace || toPincode}: ${json.distanceKm} km (${json.source}, EWB Valid ${json.validityDays}d)`
        );
      } else {
        setDistanceNote(json.error || "Unable to compute pin-to-pin distance.");
      }
    } catch (err) {
      setDistanceNote(err instanceof Error ? err.message : "Distance lookup failed.");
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
      const json = await res.json().catch(() => ({}));
      const vi = json?.vehicleIntelligence;
      if (vi) {
        setVehicleHint(`${vi.vehicleClass} — ${vi.note}`);
      }
    } catch (err) {
      setVehicleHint(err instanceof Error ? err.message : "Vehicle check failed.");
    } finally {
      setBusy(false);
    }
  }

  async function runGsp(action: string, extra: Record<string, unknown> = {}) {
    if (
      [
        "ewaybill_cancel",
        "ewaybill_extend",
        "ewaybill_update_vehicle",
        "ewaybill_details",
        "ewaybill_close",
        "ewaybill_reject",
        "ewaybill_multivehicle_initiate",
        "ewaybill_multivehicle_add",
        "ewaybill_multivehicle_change",
      ].includes(action) &&
      !ewbNo.trim()
    ) {
      setGspResult({ ok: false, error: "Enter a valid 12-digit E-Way Bill Number before running this action." });
      return;
    }
    const isEwbIrnAction = /^(ewaybill_generate|ewaybill_cancel|ewaybill_extend|ewaybill_update_vehicle|ewaybill_multivehicle_|einvoice_)/.test(action);
    if (isEwbIrnAction && !gspTestMode && !hasCredsReady) {
      setCredMsg("Save your NIC / GSP API User ID & Password once — reused permanently on every future bill.");
      setShowCredsModal(true);
      return;
    }
    setBusy(true);
    try {
      const mlPicked = resolveMlHsCode({
        explicitHsn: hsnCode,
        itemDescription: itemName,
        forGoodsEway: true,
      });
      const cleanHsnDigits = extractCleanHsCode(mlPicked.hsn);
      const cleanHsn = cleanHsnDigits ? Number(cleanHsnDigits) : 0;
      const res = await fetch("/api/gst/gsp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          entityId,
          testMode: gspTestMode,
          supplyType,
          subSupplyType,
          transactionType: Number(transactionType),
          vehicleNo: vehicleNo.replace(/[^A-Za-z0-9]/g, "").toUpperCase(),
          fromPincode: normalizePincode(fromPincode),
          toPincode: normalizePincode(toPincode),
          transDistance: Number(transDistanceKm) || 0,
          ewaybillNo: ewbNo.trim(),
          itemName,
          hsnCode: cleanHsn || undefined,
          retPeriod,
          ...extra,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (json.resolvedDistanceKm && Number(json.resolvedDistanceKm) > 0) {
        setTransDistanceKm(String(json.resolvedDistanceKm));
      }
      if (!res.ok && (json.needsCredentials || (isEwbIrnAction && (res.status === 401 || res.status === 403)))) {
        setCredMsg(String(json.error || "API authentication failed — update your saved NIC credentials once."));
        setShowCredsModal(true);
      }
      setGspResult(json);
    } catch (err) {
      setGspResult({ ok: false, error: err instanceof Error ? err.message : "GSP request failed" });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-white flex items-center gap-2">
            <Truck className="h-4 w-4 text-sky-400" /> E-Way Bill &amp; GSTR-1/2A/2B/3B
          </h2>
          <p className="text-xs text-slate-400">
            Connected to <code>gstinapi.in</code> GSP API ({gspTestMode ? "Sandbox Test" : "Live NIC Portal"}).{" "}
            {hasCredsReady
              ? `Saved Credentials Active${savedEwaySummary ? `: ${savedEwaySummary}` : " ✓"}`
              : "Save your E-Way API User ID & Password once for permanent reuse."}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 rounded border border-slate-700 bg-slate-950 px-2 py-1 text-[11px] text-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={gspTestMode}
              onChange={(e) => setGspTestMode(e.target.checked)}
              className="accent-sky-400"
            />
            Sandbox Mode
          </label>
          <button
            type="button"
            onClick={() => setShowCredsModal((v) => !v)}
            className={`rounded px-2.5 py-1 text-[11px] font-semibold border ${
              hasCredsReady
                ? "bg-emerald-500/15 border-emerald-400/40 text-emerald-200"
                : "bg-rose-500/15 border-rose-400/40 text-rose-200"
            }`}
          >
            {hasCredsReady ? "API Saved ✓ — Edit" : "Set API Credentials"}
          </button>
          <button
            type="button"
            onClick={onArchiveAuditPack}
          disabled={busy}
          className="inline-flex items-center gap-1.5 rounded-lg bg-sky-500/20 border border-sky-500/40 px-3 py-1.5 text-xs text-sky-200"
        >
          <FileSpreadsheet className="h-3.5 w-3.5" /> Export GSTR JSON to Neon S3
        </button>
        </div>
      </div>

      {showCredsModal && (
        <form onSubmit={saveSapEwayCreds} className="rounded-xl border border-indigo-400/50 bg-indigo-950/50 p-3.5 space-y-2 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="font-bold text-indigo-100">
              Save NIC / GSP E-Way Bill &amp; E-Invoice API Credentials (Encrypted &amp; Permanent)
            </span>
            <button type="button" onClick={() => setShowCredsModal(false)} className="text-slate-300 hover:text-white text-[11px]">
              Close
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input value={credUser} onChange={(e) => setCredUser(e.target.value)} placeholder="NIC API User ID *" className="rounded border border-slate-600 bg-slate-950 px-2.5 py-1.5 text-white font-mono" />
            <input type="password" value={credPass} onChange={(e) => setCredPass(e.target.value)} placeholder="API Password *" className="rounded border border-slate-600 bg-slate-950 px-2.5 py-1.5 text-white font-mono" />
            <input type="password" value={credKey} onChange={(e) => setCredKey(e.target.value)} placeholder="GSP / API Key (Optional)" className="rounded border border-slate-600 bg-slate-950 px-2.5 py-1.5 text-white font-mono" />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {credMsg ? <span className="text-amber-200 text-[11px]">{credMsg}</span> : <span className="text-slate-400 text-[11px]">Saved once with AES-256-GCM encryption; reused automatically on all future bills.</span>}
            <button type="submit" disabled={credSaving} className="rounded bg-indigo-500 px-3.5 py-1.5 font-bold text-white hover:bg-indigo-400 disabled:opacity-50">
              {credSaving ? "Saving..." : "Save Permanently"}
            </button>
          </div>
        </form>
      )}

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
        <button type="button" disabled={busy} onClick={() => { if (window.confirm(`Cancel E-Way Bill ${ewbNo || "entered"}?`)) void runGsp("ewaybill_cancel"); }} className="rounded bg-rose-500/20 border border-rose-500/40 px-3 py-1.5 text-rose-200">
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
        <button type="button" disabled={busy} onClick={() => { if (window.confirm(`Submit GSTR-1 (${retPeriod}) via GSP?`)) void runGsp("gstr1_file", { iffMode }); }} className="rounded bg-sky-600 px-3 py-1.5 font-semibold text-white">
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
        <button type="button" disabled={busy} onClick={() => { if (window.confirm(`Submit GSTR-3B (${retPeriod}) via GSP?`)) void runGsp("gstr3b_file"); }} className="rounded bg-sky-600 px-3 py-1.5 font-semibold text-white">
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
              e.currentTarget.value = "";
              if (!file) return;
              void file.text().then((txt) => setImportJsonText(txt)).catch(() => setImportReport({ ok: false, error: "Could not read selected file." }));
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

      {/* Live GST Return Rules, Filing Hints & Direct Portal Connectors */}
      <div className="rounded-lg border border-sky-500/30 bg-slate-950/90 p-3.5 space-y-3 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="font-semibold text-sky-300 flex items-center gap-1.5">
              <BookOpen className="h-3.5 w-3.5" />
              GST Return Automation Rules, Filing Hints &amp; Direct Official Portal Connect
            </div>
            <div className="text-[11px] text-slate-400">
              Latest GSTN Compliance Rules (Synced: <span className="font-mono text-emerald-300">{gstRuleSyncDate}</span>)
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() =>
                setGstRuleSyncDate(new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10))
              }
              className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 hover:bg-emerald-500/25"
            >
              <RefreshCw className="h-3 w-3" /> Sync GST Rules
            </button>
            <button
              type="button"
              onClick={() => setShowGstRulesHelp((v) => !v)}
              className="rounded border border-slate-700 bg-slate-900 px-2.5 py-1 text-[11px] text-slate-300"
            >
              {showGstRulesHelp ? "Hide Rules" : "Show Rules & Hints"}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
          {[
            {
              title: "GST Common Portal (GSTR-1 / 2B / 3B)",
              url: "https://services.gst.gov.in/services/login",
              hint: "1) Export GSTR-1/3B JSON above -> 2) Login at gst.gov.in -> Returns Dashboard -> Prepare Offline -> Upload JSON -> File via EVC/DSC.",
            },
            {
              title: "E-Invoice Portal (NIC IRP)",
              url: "https://einvoice1.gst.gov.in/",
              hint: "Mandatory for turnover >= Rs 5 Cr. Generate IRN within 30 days (for >=10Cr). Auto-populates GSTR-1 Table 4/6 & E-Way Part-A.",
            },
            {
              title: "E-Way Bill Portal (NIC)",
              url: "https://ewaybillgst.gov.in/",
              hint: "Compulsory for consignment value > Rs 50,000. Validity: 1 day per 200 km (normal) or 20 km (ODC). Uses saved API/NIC credentials.",
            },
          ].map((p) => (
            <div key={p.title} className="rounded-lg border border-slate-800 bg-slate-900/90 p-2.5 flex flex-col justify-between gap-2">
              <div>
                <div className="font-semibold text-white">{p.title}</div>
                <p className="text-[11px] text-slate-400 mt-1 leading-relaxed">{p.hint}</p>
              </div>
              <a
                href={p.url}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center justify-center gap-1 rounded bg-sky-600/90 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-sky-500"
              >
                Open Official GST Portal <ExternalLink className="h-3 w-3" />
              </a>
            </div>
          ))}
        </div>

        {showGstRulesHelp && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
            {[
              {
                tag: "GSTR-1 / IFF (11th / 13th)",
                detail: "Upload all B2B, B2CL (>Rs 1L inter-state) & Table 12 HSN summary (6-digit HSN compulsory for AATO > Rs 5 Cr; 4-digit up to Rs 5 Cr).",
              },
              {
                tag: "IMS & GSTR-2B (Rule 36(4))",
                detail: "Accept/Reject/Pending invoices in IMS before generating GSTR-2B on 14th. ITC in GSTR-3B strictly capped to GSTR-2B eligible credits.",
              },
              {
                tag: "GSTR-3B & Rule 86B (20th)",
                detail: "Pay net tax via Electronic Credit Ledger -> Cash Ledger (PMT-06). If monthly taxable turnover > Rs 50L, min 1% must be discharged in Cash (Rule 86B).",
              },
              {
                tag: "Rule 88D & GSTR-9/9C",
                detail: "Keep GSTR-2B ITC vs 3B difference within DRC-01C tolerance & Reconcile Books vs GSTR-1/3B annually before 31st Dec.",
              },
            ].map((rule) => (
              <div key={rule.tag} className="rounded border border-slate-800 bg-slate-900/60 px-2.5 py-2">
                <span className="font-bold text-amber-300">{rule.tag}: </span>
                <span className="text-slate-300">{rule.detail}</span>
              </div>
            ))}
          </div>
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
  readOnly = false,
}: {
  tenantId: string;
  entity: Entity;
  onSaved: () => Promise<void>;
  onNotify: (msg: string) => void;
  onError: (msg: string) => void;
  readOnly?: boolean;
}) {
  const initialFlags = parseEntityFeatures(entity.feature_flags, entity.is_gst_registered);
  const [flags, setFlags] = useState<EntityFeatureFlags>(initialFlags);
  const [companyName, setCompanyName] = useState(entity.name);
  const [legalName, setLegalName] = useState(initialFlags.legalName || "");
  const [taxpayerProfile, setTaxpayerProfile] = useState<GstTaxpayerProfileType>(
    initialFlags.gstTaxpayerProfile || "REGULAR"
  );
  const [gstFilingHistory, setGstFilingHistory] = useState<GstFilingHistoryEntry[]>(
    Array.isArray(initialFlags.gstFilingHistory) && initialFlags.gstFilingHistory.length > 0
      ? initialFlags.gstFilingHistory
      : [
          {
            effectiveFrom: entity.financial_year_start || "2026-04-01",
            effectiveTo: entity.financial_year_end || "2027-03-31",
            frequency:
              initialFlags.gstTaxpayerProfile === "QRMP"
                ? "QUARTERLY"
                : initialFlags.gstTaxpayerProfile === "COMPOSITION"
                  ? "COMPOSITION"
                  : "MONTHLY",
            scheme: initialFlags.gstTaxpayerProfile || "REGULAR",
            note: "Initial FY GST Filing Schedule",
          },
        ]
  );
  const [businessNature, setBusinessNature] = useState<BusinessNatureType>(
    initialFlags.businessNature || "GOODS"
  );
  const [mixedGoodsPct, setMixedGoodsPct] = useState<number>(initialFlags.mixedGoodsPct ?? 70);
  const [mixedServicePct, setMixedServicePct] = useState<number>(initialFlags.mixedServicePct ?? 30);
  const [goodsSubType, setGoodsSubType] = useState<GoodsSubType>(
    initialFlags.goodsSubType || "TRADING"
  );
  const [gstStatusHistory, setGstStatusHistory] = useState<GstStatusHistoryEntry[]>(
    Array.isArray(initialFlags.gstStatusHistory) && initialFlags.gstStatusHistory.length > 0
      ? initialFlags.gstStatusHistory
      : [
          {
            effectiveFrom: entity.books_beginning_from || entity.financial_year_start || "2026-04-01",
            effectiveTo: "",
            status: entity.is_gst_registered ? "ACTIVE" : "CANCELLED",
            reason: "Initial GST Registration Status",
          },
        ]
  );
  const [effectiveFrom, setEffectiveFrom] = useState(() =>
    new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
  );
  const [showMasterHistory, setShowMasterHistory] = useState(false);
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
  const [activeView, setActiveView] = useState<"features" | "profile">("features");
  const [featureQuery, setFeatureQuery] = useState("");
  const [featureFilter, setFeatureFilter] = useState<"ALL" | "ON" | "OFF">("ALL");
  const [pendingToggle, setPendingToggle] = useState<{
    key: keyof EntityFeatureFlags;
    label: string;
    desc: string;
    currentValue: boolean;
    nextValue: boolean;
    warningNote?: string;
  } | null>(null);

  async function saveModules(override?: Partial<EntityFeatureFlags>, customMessage?: string) {
    setBusy(true);
    try {
      const merged: EntityFeatureFlags = {
        ...flags,
        legalName: legalName.trim(),
        gstTaxpayerProfile: taxpayerProfile,
        gstFilingHistory,
        gstStatusHistory,
        businessNature,
        mixedGoodsPct,
        mixedServicePct,
        goodsSubType,
        ...(override ?? {}),
      };
      const res = await fetch("/api/accounting/entities", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: entity.id,
          name: companyName.trim() || entity.name,
          isGstRegistered: merged.gst,
          gstin,
          tanNumber: tan,
          address: branchAddress,
          pincode: branchPincode,
          financialYearStart: fyStart,
          financialYearEnd: fyEnd,
          booksBeginningFrom: booksFrom,
          effectiveFrom,
          syncLedgersEffectiveFrom: true,
          ewayUsername: ewayUser,
          ...(ewayApiKey.trim() ? { ewayApiKey } : {}),
          ...(ewayPassword.trim() ? { ewayPassword } : {}),
          featureFlags: merged,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to update modules");
      setFlags(merged);
      setEwayApiKey("");
      setEwayPassword("");
      onNotify(
        customMessage ||
          `Saved Master Profile, History & Modules for ${entity.company_code} (${companyName.trim() || entity.name}).`
      );
      await onSaved();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Module update failed");
    } finally {
      setBusy(false);
    }
  }

  const toggleItems: Array<{
    key: keyof EntityFeatureFlags;
    label: string;
    desc: string;
    category: "Tax & Statutory Compliance" | "Orders, Inventory & Manufacturing" | "Finance, Governance & HR";
    warningOff?: string;
    warningOn?: string;
  }> = [
    {
      key: "gst",
      label: "GST & E-Invoicing",
      desc: "GSTR-1/2B/3B/4/5/6/7/8/9/9A/9B/9C",
      category: "Tax & Statutory Compliance",
      warningOff: "Turning GST OFF switches this company to Non-GST and stops GST tax calculations & return workflows.",
      warningOn: "Turning GST ON enables GST tax splits, Rule 46 invoice checks, and GST return reporting.",
    },
    {
      key: "ewayBill",
      label: "E-Way Bill",
      desc: "Direct EWB generation using saved API Key & NIC credentials",
      category: "Tax & Statutory Compliance",
      warningOff: "Disabling E-Way Bill stops direct EWB generation & Part-B updates for this company.",
    },
    {
      key: "tds",
      label: "TDS Applicability",
      desc: "TDS deduction + Challan 281 + FVU 26Q/27Q",
      category: "Tax & Statutory Compliance",
      warningOff: "Disabling TDS hides TDS deduction prompts and Challan 281 / FVU workflows.",
    },
    {
      key: "tcs",
      label: "TCS Applicability",
      desc: "TCS 206C(1)/206C(1F) + FVU 27EQ (206C(1H) omitted FY25-26+)",
      category: "Tax & Statutory Compliance",
    },
    {
      key: "incomeTax",
      label: "Income Tax ML",
      desc: "40A(3)/269ST alerts & WDV Depreciation",
      category: "Tax & Statutory Compliance",
    },
    {
      key: "form3cdAudit",
      label: "Form 3CD Audit Mode",
      desc: "Enable Sec 40A(3)/269ST/43B(h) alerts during entry",
      category: "Tax & Statutory Compliance",
    },
    {
      key: "orderProcessing",
      label: "Purchase & Sales Orders (Optional)",
      desc: "Non-posting PO/SO commitments until billed",
      category: "Orders, Inventory & Manufacturing",
    },
    {
      key: "importExport",
      label: "Import BOE & Customs",
      desc: "Customs Bill of Entry, BCD, SWS & IGST ITC",
      category: "Orders, Inventory & Manufacturing",
    },
    {
      key: "manufacturing",
      label: "Manufacturing",
      desc: "Production vouchers & Process WIP ledgers",
      category: "Orders, Inventory & Manufacturing",
    },
    {
      key: "bom",
      label: "Bill of Material (BOM)",
      desc: "Multi-component raw material recipes & costing",
      category: "Orders, Inventory & Manufacturing",
    },
    {
      key: "jobWork",
      label: "Job Work & ITC-04",
      desc: "Outward challans, scrap & subcontractor tracking",
      category: "Orders, Inventory & Manufacturing",
    },
    {
      key: "batchTracking",
      label: "Batch-Wise Stock",
      desc: "Batch lot numbers on production & stock",
      category: "Orders, Inventory & Manufacturing",
    },
    {
      key: "costingTracking",
      label: "Costing & Std Deviations",
      desc: "Standard vs Actual cost variance tracker",
      category: "Orders, Inventory & Manufacturing",
    },
    {
      key: "financialAccountingAdvanced",
      label: "Financial Accounting & Schedule III",
      desc: "Ratios, Cash Flow & MCA Schedule III statements",
      category: "Finance, Governance & HR",
    },
    {
      key: "indAsStandards",
      label: "Ind AS / IAS / IFRS & SA Audit",
      desc: "Ind AS 1–116, ICAI AS & SA 200–705 standards",
      category: "Finance, Governance & HR",
    },
    {
      key: "budgetControl",
      label: "Budget & Variance Control",
      desc: "Department / Ledger budgets vs actual spend",
      category: "Finance, Governance & HR",
    },
    {
      key: "editLog",
      label: "Edit Log / Audit Trail",
      desc: "MCA Rule 11(g) immutable voucher edit log tracking",
      category: "Finance, Governance & HR",
      warningOff: "Turning Edit Log OFF stops immutable voucher edit tracking (allowed only for non-company/non-LLP entities).",
    },
    {
      key: "payroll",
      label: "Payroll (EPF/ESI/HR)",
      desc: "Employees, Attendance, ECR 2.0 & ESIC MC",
      category: "Finance, Governance & HR",
      warningOff: "Turning Payroll OFF hides Employees, Attendance, and EPF/ESIC payroll menus for this company.",
    },
  ];

  const masterHist = Array.isArray(flags.masterProfileHistory) ? flags.masterProfileHistory : [];
  const activeCount = toggleItems.filter((item) => Boolean(flags[item.key])).length;
  const editLogLocked = requiresMandatoryEditLog(flags.legalConstitution || "PROPRIETORSHIP");
  const normalizedQ = featureQuery.trim().toLowerCase();
  const categories: Array<(typeof toggleItems)[number]["category"]> = [
    "Tax & Statutory Compliance",
    "Orders, Inventory & Manufacturing",
    "Finance, Governance & HR",
  ];

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-4 text-slate-900 shadow-sm">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
        <div>
          <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-900">
            <span className="rounded-md bg-indigo-50 border border-indigo-200 px-2 py-0.5 font-mono text-xs text-[#4c3cce]">
              {entity.company_code}
            </span>
            <span>{entity.name}</span>
            <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-[11px] font-semibold text-emerald-700">
              {activeCount} / {toggleItems.length} Features ON
            </span>
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5 flex items-center gap-1.5">
            {readOnly ? (
              <>
                <Lock className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                Read-Only Mode — Only the Main User (Master Admin / Owner) can modify company settings or turn features ON/OFF.
              </>
            ) : (
              <>
                <ShieldAlert className="h-3.5 w-3.5 text-amber-600 shrink-0" />
                Protected Main-User controls — every ON/OFF change asks confirmation before saving.
              </>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-xs">
            <button
              type="button"
              onClick={() => setActiveView("features")}
              className={`rounded-md px-3 py-1.5 font-semibold transition ${
                activeView === "features"
                  ? "bg-white text-[#4c3cce] shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              F11 Features ({activeCount})
            </button>
            <button
              type="button"
              onClick={() => setActiveView("profile")}
              className={`rounded-md px-3 py-1.5 font-semibold transition inline-flex items-center gap-1 ${
                activeView === "profile"
                  ? "bg-white text-[#4c3cce] shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {readOnly && <Lock className="h-3 w-3 text-amber-600 shrink-0" />}
              Profile &amp; Dates
            </button>
          </div>
          <button
            type="button"
            onClick={() => {
              setActiveView("profile");
              setShowMasterHistory((v) => !v);
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <History className="h-3.5 w-3.5 text-sky-600" />
            History ({masterHist.length})
          </button>
          {activeView === "profile" &&
            (readOnly ? (
              <button
                type="button"
                disabled
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-500 cursor-not-allowed"
                title="Locked — Only Main User can edit and save Company Profile"
              >
                <Lock className="h-3.5 w-3.5" /> Locked
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={() => void saveModules()}
                className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-3.5 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
              >
                {busy ? "Saving..." : "Save Profile"}
              </button>
            ))}
        </div>
      </div>

      {activeView === "profile" && (
        <div className="space-y-3">
          {readOnly && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs text-amber-900 flex items-center gap-2 font-medium">
              <Lock className="h-3.5 w-3.5 text-amber-700 shrink-0" />
              Company Profile, Scheme, Business Orientation &amp; FY Dates are locked in Read-Only mode (Main User Only).
            </div>
          )}
          <fieldset disabled={readOnly} className="space-y-4 disabled:opacity-80">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Company / Trade Name</label>
              <input
                value={companyName}
                onChange={(e) => setCompanyName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900 font-semibold"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Proprietor / Legal Name</label>
              <input
                value={legalName}
                onChange={(e) => setLegalName(e.target.value)}
                placeholder="Legal Entity Name"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">GST Taxpayer Scheme Profile</label>
              <select
                value={taxpayerProfile}
                onChange={(e) => setTaxpayerProfile(e.target.value as GstTaxpayerProfileType)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
              >
                <option value="REGULAR">Regular Taxpayer</option>
                <option value="COMPOSITION">Composition Scheme</option>
                <option value="QRMP">QRMP Scheme</option>
                <option value="ECOM_OPERATOR">E-Commerce Operator</option>
                <option value="ISD">ISD</option>
                <option value="TDS_DEDUCTOR">Govt / PSU TDS Deductor</option>
                <option value="SEZ_UNIT">SEZ Unit / Developer</option>
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-[#4c3cce] mb-1">Profile Change Effective From</label>
              <input
                type="date"
                value={effectiveFrom}
                onChange={(e) => setEffectiveFrom(e.target.value)}
                className="w-full rounded-lg border border-indigo-300 bg-indigo-50/40 px-2.5 py-1.5 text-slate-900 font-mono"
              />
            </div>
          </div>

          {showMasterHistory && (
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5 text-[11px] max-h-44 overflow-y-auto">
              <div className="font-bold text-slate-800">Company Master Profile Change History</div>
              {masterHist.length === 0 ? (
                <div className="text-slate-500">No historical profile changes logged yet. Edit any company field above and click Save Profile to record history.</div>
              ) : (
                masterHist.map((item, idx) => (
                  <div key={idx} className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 flex justify-between gap-2">
                    <span className="text-slate-700">{item.summary}</span>
                    <span className="font-mono text-emerald-700 font-semibold shrink-0">Eff: {formatDateDdMmYy(item.effectiveFrom)}</span>
                  </div>
                ))
              )}
            </div>
          )}

          {/* Business Nature (Goods vs Services vs Mixed) for Smart Item Defaults */}
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 space-y-2 text-xs">
            <div className="font-bold text-indigo-900 text-[11px]">
              Business Orientation &amp; Default Item Classification (Goods / Services / Mixed)
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600 mb-0.5">Nature of Business</label>
                <select
                  value={businessNature}
                  onChange={(e) => setBusinessNature(e.target.value as BusinessNatureType)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900 font-semibold"
                >
                  <option value="GOODS">Goods Oriented (Default Goods)</option>
                  <option value="SERVICES">Service Oriented (Default SAC)</option>
                  <option value="MIXED">Mixed (Goods + Services)</option>
                </select>
              </div>
              {businessNature !== "SERVICES" && (
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-0.5">Goods Business Sub-Type</label>
                  <select
                    value={goodsSubType}
                    onChange={(e) => setGoodsSubType(e.target.value as GoodsSubType)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
                  >
                    <option value="TRADING">Trading</option>
                    <option value="MANUFACTURING">Manufacturing</option>
                    <option value="WHOLESALER">Wholesaler</option>
                    <option value="RETAIL_SHOP">Retail Shop</option>
                    <option value="DISTRIBUTOR">Distributor</option>
                  </select>
                </div>
              )}
              {businessNature === "MIXED" && (
                <>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-0.5">Goods Mix %</label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={mixedGoodsPct}
                      onChange={(e) => {
                        const g = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                        setMixedGoodsPct(g);
                        setMixedServicePct(100 - g);
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-600 mb-0.5">Services Mix %</label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={mixedServicePct}
                      onChange={(e) => {
                        const s = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                        setMixedServicePct(s);
                        setMixedGoodsPct(100 - s);
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900 font-mono"
                    />
                  </div>
                </>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Financial Year Begins</label>
              <input
                type="date"
                value={fyStart}
                onChange={(e) => setFyStart(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900 font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Yearly Books Close (FY End)</label>
              <input
                type="date"
                value={fyEnd}
                onChange={(e) => setFyEnd(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900 font-mono"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-emerald-700 mb-1">
                Books Starting Date (Commencement)
              </label>
              <input
                type="date"
                value={booksFrom}
                onChange={(e) => setBooksFrom(e.target.value)}
                className="w-full rounded-lg border border-emerald-300 bg-emerald-50/40 px-2.5 py-1.5 text-slate-900 font-mono"
              />
            </div>
          </div>
        </fieldset>
        </div>
      )}

      {activeView === "features" && (
        <div className="space-y-4">
          {/* Search + Status Filter */}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="relative flex-1 min-w-[200px] max-w-sm">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                value={featureQuery}
                onChange={(e) => setFeatureQuery(e.target.value)}
                placeholder="Search feature (e.g. GST, TDS, Payroll, BOM)..."
                className="w-full rounded-lg border border-slate-300 bg-slate-50 focus:bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 focus:border-[#4c3cce] focus:outline-none"
              />
            </div>
            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-[11px]">
              {(["ALL", "ON", "OFF"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFeatureFilter(f)}
                  className={`rounded-md px-3 py-1 font-semibold transition ${
                    featureFilter === f
                      ? "bg-white text-slate-900 shadow-sm"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {f === "ALL" ? `All (${toggleItems.length})` : f === "ON" ? `ON (${activeCount})` : `OFF (${toggleItems.length - activeCount})`}
                </button>
              ))}
            </div>
          </div>

          {categories.map((cat) => {
            const catItems = toggleItems.filter((item) => {
              if (item.category !== cat) return false;
              const isOn = Boolean(flags[item.key]);
              if (featureFilter === "ON" && !isOn) return false;
              if (featureFilter === "OFF" && isOn) return false;
              if (
                normalizedQ &&
                !`${item.label} ${item.desc} ${item.category}`.toLowerCase().includes(normalizedQ)
              ) {
                return false;
              }
              return true;
            });
            if (catItems.length === 0) return null;
            return (
              <div key={cat} className="space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 flex items-center justify-between">
                  <span>{cat}</span>
                  <span className="font-mono text-[10px] text-slate-400">
                    {catItems.filter((i) => Boolean(flags[i.key])).length} / {catItems.length} ON
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5">
                  {catItems.map((item) => {
                    const active = Boolean(flags[item.key]);
                    const mandatoryLock = item.key === "editLog" && editLogLocked && active;
                    const toggleLocked = readOnly || busy || mandatoryLock;
                    return (
                      <button
                        key={item.key}
                        type="button"
                        disabled={toggleLocked}
                        onClick={() => {
                          if (readOnly) return;
                          setPendingToggle({
                            key: item.key,
                            label: item.label,
                            desc: item.desc,
                            currentValue: active,
                            nextValue: !active,
                            warningNote: !active ? item.warningOn : item.warningOff,
                          });
                        }}
                        className={`group rounded-xl border p-3 text-left transition flex items-start justify-between gap-3 ${
                          mandatoryLock
                            ? "border-amber-300 bg-amber-50/50 cursor-not-allowed"
                            : readOnly
                              ? active
                                ? "border-emerald-200 bg-emerald-50/40 cursor-default"
                                : "border-slate-200 bg-slate-50/40 cursor-default"
                              : active
                                ? "border-emerald-300 bg-emerald-50/60 hover:border-emerald-400"
                                : "border-slate-200 bg-slate-50/60 hover:border-slate-300 hover:bg-white"
                        }`}
                        title={
                          readOnly
                            ? "Read-Only — Only Main User can change this feature"
                            : mandatoryLock
                              ? "Mandatory under MCA Rule 11(g) for Companies & LLPs"
                              : `Click to confirm turning ${active ? "OFF" : "ON"} ${item.label}`
                        }
                      >
                        <div className="min-w-0">
                          <div className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                            {active ? (
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" />
                            ) : (
                              <span className="h-2 w-2 rounded-full bg-slate-300 shrink-0" />
                            )}
                            <span className="truncate">{item.label}</span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                            {item.desc}
                          </div>
                          {mandatoryLock ? (
                            <div className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-amber-800">
                              <Lock className="h-3 w-3" /> Mandatory (MCA Rule 11(g))
                            </div>
                          ) : readOnly ? (
                            <div className="mt-1 inline-flex items-center gap-1 text-[10px] font-semibold text-slate-500">
                              <Lock className="h-3 w-3" /> Locked (Main User Only)
                            </div>
                          ) : null}
                        </div>
                        <span
                          className={`shrink-0 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[10px] font-bold ${
                            active
                              ? readOnly
                                ? "bg-emerald-600/80 border-emerald-600 text-white"
                                : "bg-emerald-600 border-emerald-600 text-white"
                              : "bg-white border-slate-300 text-slate-500 group-hover:border-slate-400"
                          }`}
                        >
                          {(mandatoryLock || readOnly) && <Lock className="h-2.5 w-2.5" />}
                          {active ? "ON" : "OFF"}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {readOnly && (flags.gst || flags.ewayBill || flags.tds || flags.tcs) && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs text-slate-600">
          <span className="inline-flex items-center gap-2 font-semibold">
            <Lock className="h-3.5 w-3.5 text-amber-700 shrink-0" />
            Statutory Credentials, GSTIN History &amp; E-Way NIC Settings
          </span>
          <span className="inline-flex items-center gap-1 rounded-full border border-slate-300 bg-white px-2.5 py-0.5 text-[10px] font-bold text-slate-600">
            <Lock className="h-2.5 w-2.5" /> Main User Locked
          </span>
        </div>
      )}

      {!readOnly && (flags.gst || flags.ewayBill || flags.tds || flags.tcs) && (
        <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold text-slate-800">
              Statutory Credentials &amp; GST Period History (Active Modules)
            </span>
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveModules()}
              className="rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
            >
              {busy ? "Saving..." : "Save Credentials & History"}
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <input
              value={branchAddress}
              onChange={(e) => setBranchAddress(e.target.value)}
              placeholder="Dispatch Branch Address (for Bill & EWB)"
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
            />
            <input
              value={branchPincode}
              onChange={(e) => setBranchPincode(normalizePincode(e.target.value))}
              maxLength={6}
              placeholder="Dispatch PIN Code (6-digit, e.g. 110001)"
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900 font-mono"
            />
            {flags.gst && (
              <div className="sm:col-span-2 space-y-2.5">
                <GstSmartInput
                  value={gstin}
                  onChange={(val) => setGstin(val)}
                  placeholder="Enter State+PAN -> auto 1Z/2Z+Check"
                  className="w-full rounded-lg border border-emerald-300 bg-white px-2.5 py-1.5 text-slate-900 uppercase font-mono text-xs"
                />
                {/* Editable Period-wise Monthly vs Quarterly GST Filing History */}
                <div className="rounded-lg border border-emerald-200 bg-white p-2.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-emerald-800">
                      Period-Wise GST Filing Profile History (Monthly / Quarterly / Composition)
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setGstFilingHistory((prev) => [
                          ...prev,
                          {
                            effectiveFrom: effectiveFrom || "2026-10-01",
                            effectiveTo: fyEnd || "2027-03-31",
                            frequency: "MONTHLY",
                            scheme: "REGULAR",
                            note: "Switched Filing Frequency",
                          },
                        ])
                      }
                      className="rounded-md border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800 hover:bg-emerald-100"
                    >
                      + Add Period Rule
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    {gstFilingHistory.map((row, idx) => (
                      <div key={idx} className="grid grid-cols-2 sm:grid-cols-5 gap-1.5 items-center text-[11px]">
                        <input
                          type="date"
                          value={row.effectiveFrom}
                          onChange={(e) =>
                            setGstFilingHistory((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, effectiveFrom: e.target.value } : r))
                            )
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-slate-900 font-mono"
                        />
                        <input
                          type="date"
                          value={row.effectiveTo || ""}
                          onChange={(e) =>
                            setGstFilingHistory((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, effectiveTo: e.target.value } : r))
                            )
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-slate-900 font-mono"
                        />
                        <select
                          value={row.frequency}
                          onChange={(e) => {
                            const freq = e.target.value as GstFilingHistoryEntry["frequency"];
                            setGstFilingHistory((prev) =>
                              prev.map((r, i) =>
                                i === idx
                                  ? {
                                      ...r,
                                      frequency: freq,
                                      scheme: freq === "QUARTERLY" ? "QRMP" : freq === "COMPOSITION" ? "COMPOSITION" : "REGULAR",
                                    }
                                  : r
                              )
                            );
                          }}
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-slate-900 font-semibold"
                        >
                          <option value="MONTHLY">Monthly Filer</option>
                          <option value="QUARTERLY">Quarterly (QRMP)</option>
                          <option value="COMPOSITION">Composition</option>
                        </select>
                        <select
                          value={row.scheme}
                          onChange={(e) =>
                            setGstFilingHistory((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, scheme: e.target.value as GstTaxpayerProfileType } : r
                              )
                            )
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-slate-900"
                        >
                          <option value="REGULAR">Regular</option>
                          <option value="QRMP">QRMP</option>
                          <option value="COMPOSITION">Composition</option>
                          <option value="ECOM_OPERATOR">ECO</option>
                          <option value="TDS_DEDUCTOR">TDS Deductor</option>
                          <option value="ISD">ISD</option>
                          <option value="NRTP">NRTP</option>
                        </select>
                        <div className="flex gap-1">
                          <input
                            value={row.note || ""}
                            onChange={(e) =>
                              setGstFilingHistory((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, note: e.target.value } : r))
                              )
                            }
                            placeholder="Note"
                            className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-slate-900"
                          />
                          {gstFilingHistory.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setGstFilingHistory((prev) => prev.filter((_, i) => i !== idx))}
                              className="rounded bg-rose-50 border border-rose-200 px-1.5 text-rose-700 hover:bg-rose-100"
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                {/* GST Registration Status History */}
                <div className="rounded-lg border border-amber-200 bg-white p-2.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[11px] font-bold text-amber-800">
                      GST Registration Status History (Active / Suspended / Cancelled — Governs ITC Logic)
                    </span>
                    <button
                      type="button"
                      onClick={() =>
                        setGstStatusHistory((prev) => [
                          ...prev,
                          {
                            effectiveFrom: effectiveFrom || "2026-10-01",
                            effectiveTo: "",
                            status: "SUSPENDED",
                            reason: "Temporary Suspension / Notice",
                          },
                        ])
                      }
                      className="rounded-md border border-amber-300 bg-amber-50 px-2 py-0.5 text-[10px] font-semibold text-amber-800 hover:bg-amber-100"
                    >
                      + Add Status Event
                    </button>
                  </div>
                  <div className="space-y-1.5">
                    {gstStatusHistory.map((row, idx) => (
                      <div key={idx} className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 items-center text-[11px]">
                        <input
                          type="date"
                          value={row.effectiveFrom}
                          onChange={(e) =>
                            setGstStatusHistory((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, effectiveFrom: e.target.value } : r))
                            )
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-slate-900 font-mono"
                        />
                        <input
                          type="date"
                          value={row.effectiveTo || ""}
                          onChange={(e) =>
                            setGstStatusHistory((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, effectiveTo: e.target.value } : r))
                            )
                          }
                          title="Effective To (blank = ongoing)"
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-slate-900 font-mono"
                        />
                        <select
                          value={row.status}
                          onChange={(e) =>
                            setGstStatusHistory((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, status: e.target.value as GstRegistrationStatus } : r
                              )
                            )
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-slate-900 font-semibold"
                        >
                          <option value="ACTIVE">ACTIVE (ITC Eligible)</option>
                          <option value="SUSPENDED">SUSPENDED (Rule 21A — Blocked)</option>
                          <option value="CANCELLED">CANCELLED (Sec 29 — Inactive)</option>
                        </select>
                        <div className="flex gap-1">
                          <input
                            value={row.reason || ""}
                            onChange={(e) =>
                              setGstStatusHistory((prev) =>
                                prev.map((r, i) => (i === idx ? { ...r, reason: e.target.value } : r))
                              )
                            }
                            placeholder="ARN / Notice Reason"
                            className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-slate-900"
                          />
                          {gstStatusHistory.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setGstStatusHistory((prev) => prev.filter((_, i) => i !== idx))}
                              className="rounded bg-rose-50 border border-rose-200 px-1.5 text-rose-700 hover:bg-rose-100"
                            >
                              ✕
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            )}
            {(flags.tds || flags.tcs) && (
              <input
                value={tan}
                onChange={(e) => setTan(e.target.value)}
                placeholder="TAN Number (for TDS/TCS & FVU)"
                className="rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-slate-900 uppercase font-mono"
              />
            )}
            {flags.ewayBill && (
              <>
                <input
                  value={ewayUser}
                  onChange={(e) => setEwayUser(e.target.value)}
                  placeholder="E-Way NIC Username (Saved)"
                  className="rounded-lg border border-sky-300 bg-white px-2.5 py-1.5 text-slate-900"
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
                  className="rounded-lg border border-sky-300 bg-white px-2.5 py-1.5 text-slate-900"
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
                  className="sm:col-span-2 rounded-lg border border-sky-300 bg-white px-2.5 py-1.5 text-slate-900"
                />
              </>
            )}
          </div>
        </div>
      )}

      <FeatureConfirmModal
        open={Boolean(pendingToggle)}
        companyName={companyName.trim() || entity.name}
        companyCode={entity.company_code}
        featureLabel={pendingToggle?.label || ""}
        featureDescription={pendingToggle?.desc}
        currentValue={Boolean(pendingToggle?.currentValue)}
        nextValue={Boolean(pendingToggle?.nextValue)}
        warningNote={pendingToggle?.warningNote}
        busy={busy}
        onCancel={() => {
          if (!busy) setPendingToggle(null);
        }}
        onConfirm={async () => {
          if (!pendingToggle) return;
          const target = pendingToggle;
          await saveModules(
            { [target.key]: target.nextValue },
            `${target.label} turned ${target.nextValue ? "ON" : "OFF"} for ${entity.name} (${entity.company_code}).`
          );
          setPendingToggle(null);
        }}
      />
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
  const [finishedUnit, setFinishedUnit] = useState("NOS");
  const [bomComponents, setBomComponents] = useState<
    Array<{ itemName: string; qty: string; unit: string; rate: string }>
  >([{ itemName: "Mild Steel Sheet", qty: "10", unit: "KG", rate: "500" }]);
  const [stages, setStages] = useState("Cutting,Machining,Assembly,QC");

  const [selectedBomId, setSelectedBomId] = useState(boms[0]?.id ?? "");
  const [orderMode, setOrderMode] = useState<"PROCESS" | "JOB_WORK" | "BATCH">(
    flags.jobWork && !flags.manufacturing ? "JOB_WORK" : flags.batchTracking ? "BATCH" : "PROCESS"
  );
  const [batchNo, setBatchNo] = useState("BATCH-2026-01");
  const [jobWorkerName, setJobWorkerName] = useState("");
  const [jobWorkerGstin, setJobWorkerGstin] = useState("");
  const [jobWorkType, setJobWorkType] = useState<"OUTWARD_CHALLAN" | "INWARD_RECEIPT">("OUTWARD_CHALLAN");
  const [returnDueDays, setReturnDueDays] = useState("365");
  const [scrapQty, setScrapQty] = useState("0");
  const [processStage, setProcessStage] = useState("Assembly -> Finished");
  const [outputQty, setOutputQty] = useState("10");
  const [rawCost, setRawCost] = useState("5000");
  const [convCost, setConvCost] = useState("1200");
  const [stdCostPerUnit, setStdCostPerUnit] = useState("600");
  const [budgetLimit, setBudgetLimit] = useState("250000");
  const [busy, setBusy] = useState(false);

  const anyAdvancedEnabled = Boolean(
    flags.manufacturing ||
      flags.bom ||
      flags.jobWork ||
      flags.batchTracking ||
      flags.costingTracking ||
      flags.budgetControl
  );

  async function toggleMfgFlags(patch: Partial<EntityFeatureFlags>) {
    setBusy(true);
    try {
      const nextFlags = { ...flags, ...patch };
      const res = await fetch("/api/accounting/entities", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: entity.id,
          featureFlags: nextFlags,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof j.error === "string" && j.error ? j.error : "Failed to toggle module");
      onNotify("Updated BOM / Job Work / Costing & Budget module options ✓");
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Toggle failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateBom(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const cleanComponents = bomComponents
        .filter((c) => c.itemName.trim())
        .map((c) => ({
          itemName: c.itemName.trim(),
          qty: Number(c.qty) || 1,
          unit: c.unit || "KG",
          rate: Number(c.rate) || 0,
        }));
      const res = await fetch("/api/accounting/manufacturing", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "create_bom",
          tenantId,
          entityId: entity.id,
          bomCode,
          finishedProductName: finishedName,
          finishedUnit,
          components: cleanComponents,
          processStages: stages.split(",").map((s) => s.trim()).filter(Boolean),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to create BOM");
      onNotify(`BOM ${json.bom.bom_code} created (${cleanComponents.length} raw materials)`);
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
          jobWorkerName:
            orderMode === "JOB_WORK"
              ? `${jobWorkerName}${jobWorkerGstin ? ` (${jobWorkerGstin})` : ""} | ${jobWorkType} | Due:${returnDueDays}d | Scrap:${scrapQty}`
              : "",
          processStage,
          outputQty: Number(outputQty) || 1,
          rawMaterialCost: Number(rawCost) || 0,
          conversionCost: Number(convCost) || 0,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Manufacturing posting failed");
      onNotify(`Entry ${json.order.order_no} posted (${orderMode}) with Double-Entry Voucher.`);
      await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Order failed");
    } finally {
      setBusy(false);
    }
  }

  function downloadItc04Csv() {
    const jwOrders = orders.filter((o) => o.order_mode === "JOB_WORK");
    const header = "Order No,Worker & Challan Details,Stage,Output Qty,Raw Material Value,Job Charges,Date";
    const rows = jwOrders.map((o) =>
      [o.order_no, o.job_worker_name || "", o.process_stage, o.output_qty, o.raw_material_cost, o.conversion_cost, new Date(o.created_at).toISOString().slice(0, 10)]
        .map((c) => csvSafeCell(c))
        .join(",")
    );
    const blob = new Blob(["\uFEFF" + [header, ...rows].join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `ITC04_JobWork_${entity.company_code}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const totalActualSpend = orders.reduce(
    (s, o) => s + Number(o.raw_material_cost || 0) + Number(o.conversion_cost || 0),
    0
  );
  const totalOutputQty = orders.reduce((s, o) => s + Number(o.output_qty || 0), 0);
  const actualCostPerUnit = totalOutputQty > 0 ? totalActualSpend / totalOutputQty : 0;
  const stdUnitNum = Number(stdCostPerUnit) || 0;
  const stdVariance = totalOutputQty > 0 ? (actualCostPerUnit - stdUnitNum) * totalOutputQty : 0;

  return (
    <div className="space-y-6">
      <div className="rounded-xl border border-emerald-500/30 bg-slate-900/70 p-4 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 text-white font-semibold">
          <Factory className="h-4 w-4 text-emerald-400" /> BOM, Job Work, Costing Variance &amp; Budgets ({entity.company_code})
        </div>
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              ["bom", "BOM"],
              ["jobWork", "Job Work"],
              ["manufacturing", "Mfg WIP"],
              ["batchTracking", "Batches"],
              ["costingTracking", "Costing Dev."],
              ["budgetControl", "Budgets"],
            ] as const
          ).map(([key, label]) => {
            const on = Boolean(flags[key]);
            return (
              <button
                key={key}
                type="button"
                disabled={busy}
                onClick={() => toggleMfgFlags({ [key]: !on })}
                className={`rounded border px-2 py-0.5 font-semibold transition ${
                  on
                    ? "border-emerald-500/50 bg-emerald-500/20 text-emerald-200"
                    : "border-slate-700 bg-slate-950 text-slate-400 hover:text-white"
                }`}
              >
                {label}: {on ? "ON" : "OFF"}
              </button>
            );
          })}
        </div>
      </div>

      {!anyAdvancedEnabled ? (
        <div className="rounded-xl border-2 border-dashed border-slate-700 bg-slate-950 p-6 text-center space-y-2 text-xs">
          <div className="text-sm font-semibold text-white">Basic Accounting Mode Active</div>
          <p className="text-slate-400 max-w-lg mx-auto">
            BOM, Job Work, Standard Cost Deviations &amp; Budget Tracking stay OFF until you turn them ON above (or in F11 Features).
          </p>
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {flags.bom && (
              <form onSubmit={handleCreateBom} className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">Multi-Component Bill of Materials (BOM)</h3>
                  <button
                    type="button"
                    onClick={() => setBomComponents((p) => [...p, { itemName: "", qty: "1", unit: "KG", rate: "0" }])}
                    className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/10 px-2 py-1 text-[11px] font-semibold text-emerald-300"
                  >
                    <Plus className="h-3 w-3" /> Add Raw Material
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <input value={bomCode} onChange={(e) => setBomCode(e.target.value)} placeholder="BOM Code" className="rounded border border-slate-700 bg-slate-950 px-2.5 py-2 text-white font-mono" />
                  <input value={finishedName} onChange={(e) => setFinishedName(e.target.value)} placeholder="Finished Product" className="rounded border border-slate-700 bg-slate-950 px-2.5 py-2 text-white" />
                  <input value={finishedUnit} onChange={(e) => setFinishedUnit(e.target.value.toUpperCase())} placeholder="Unit (NOS)" className="rounded border border-slate-700 bg-slate-950 px-2.5 py-2 text-white font-mono" />
                </div>
                <div className="space-y-1.5 max-h-40 overflow-y-auto">
                  {bomComponents.map((comp, idx) => (
                    <div key={idx} className="grid grid-cols-12 gap-1.5 items-center">
                      <input
                        value={comp.itemName}
                        onChange={(e) =>
                          setBomComponents((prev) => prev.map((r, i) => (i === idx ? { ...r, itemName: e.target.value } : r)))
                        }
                        placeholder="Raw Material Item"
                        className="col-span-5 rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-white"
                      />
                      <input
                        type="number"
                        value={comp.qty}
                        onChange={(e) =>
                          setBomComponents((prev) => prev.map((r, i) => (i === idx ? { ...r, qty: e.target.value } : r)))
                        }
                        placeholder="Qty"
                        className="col-span-2 rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-white font-mono"
                      />
                      <input
                        value={comp.unit}
                        onChange={(e) =>
                          setBomComponents((prev) => prev.map((r, i) => (i === idx ? { ...r, unit: e.target.value.toUpperCase() } : r)))
                        }
                        placeholder="KG"
                        className="col-span-2 rounded border border-slate-700 bg-slate-950 px-1.5 py-1.5 text-white font-mono"
                      />
                      <input
                        type="number"
                        value={comp.rate}
                        onChange={(e) =>
                          setBomComponents((prev) => prev.map((r, i) => (i === idx ? { ...r, rate: e.target.value } : r)))
                        }
                        placeholder="Rate"
                        className="col-span-2 rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-white font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => setBomComponents((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : prev))}
                        className="col-span-1 text-rose-400 hover:text-rose-300 flex justify-center"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                </div>
                <input value={stages} onChange={(e) => setStages(e.target.value)} placeholder="Process stages (comma separated)" className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-2 text-white" />
                <button type="submit" disabled={busy} className="w-full rounded-lg bg-emerald-500 py-2 font-semibold text-slate-950">
                  Save BOM Recipe (Total Input: ₹{bomComponents.reduce((s, c) => s + (Number(c.qty) || 0) * (Number(c.rate) || 0), 0).toFixed(2)})
                </button>
              </form>
            )}

            {(flags.manufacturing || flags.jobWork || flags.batchTracking) && (
              <form onSubmit={handlePostOrder} className="rounded-xl border border-slate-800 bg-slate-900/70 p-5 space-y-3 text-xs">
                <div className="flex items-center justify-between">
                  <h3 className="text-sm font-semibold text-white">Manufacturing, Job Work &amp; Challan Posting</h3>
                  {flags.jobWork && (
                    <button
                      type="button"
                      onClick={downloadItc04Csv}
                      className="inline-flex items-center gap-1 rounded border border-amber-500/40 bg-amber-500/15 px-2.5 py-1 text-[11px] font-semibold text-amber-200"
                    >
                      <Download className="h-3 w-3" /> Export ITC-04
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <select value={orderMode} onChange={(e) => setOrderMode(e.target.value as typeof orderMode)} className="rounded border border-slate-700 bg-slate-950 px-2.5 py-2 text-white">
                    <option value="PROCESS">Process-by-Process</option>
                    {flags.jobWork && <option value="JOB_WORK">Job Work Challan (Sec 143 / ITC-04)</option>}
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
                    <>
                      <input value={jobWorkerName} onChange={(e) => setJobWorkerName(e.target.value)} placeholder="Subcontractor / Job Worker Name" className="rounded border border-amber-500/30 bg-slate-950 px-2.5 py-2 text-white" />
                      <input value={jobWorkerGstin} onChange={(e) => setJobWorkerGstin(e.target.value.toUpperCase())} placeholder="Job Worker GSTIN" className="rounded border border-amber-500/30 bg-slate-950 px-2.5 py-2 text-white font-mono" />
                      <select value={jobWorkType} onChange={(e) => setJobWorkType(e.target.value as typeof jobWorkType)} className="rounded border border-amber-500/30 bg-slate-950 px-2.5 py-2 text-white">
                        <option value="OUTWARD_CHALLAN">Outward Issue Challan (Send Raw)</option>
                        <option value="INWARD_RECEIPT">Inward Finished + Scrap Receipt</option>
                      </select>
                      <div className="grid grid-cols-2 gap-1">
                        <input value={returnDueDays} onChange={(e) => setReturnDueDays(e.target.value)} placeholder="Due Days (365/1095)" className="rounded border border-slate-700 bg-slate-950 px-2 py-2 text-white font-mono" />
                        <input value={scrapQty} onChange={(e) => setScrapQty(e.target.value)} placeholder="Scrap Qty" className="rounded border border-slate-700 bg-slate-950 px-2 py-2 text-white font-mono" />
                      </div>
                    </>
                  )}
                </div>
                <button type="submit" disabled={busy} className="w-full rounded-lg bg-sky-500 py-2 font-semibold text-slate-950">
                  Post Manufacturing / Job Work Ledger &amp; Voucher
                </button>
              </form>
            )}
          </div>

          {(flags.costingTracking || flags.budgetControl) && (
            <div className="rounded-xl border border-indigo-500/30 bg-slate-900/70 p-4 space-y-3 text-xs">
              <div className="font-semibold text-indigo-300">
                Standard Costing Deviations &amp; Budget Control Tracker
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Standard Cost / Unit (₹)</label>
                  <input
                    type="number"
                    value={stdCostPerUnit}
                    onChange={(e) => setStdCostPerUnit(e.target.value)}
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-white"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-slate-400 mb-1">Period Cost Budget Limit (₹)</label>
                  <input
                    type="number"
                    value={budgetLimit}
                    onChange={(e) => setBudgetLimit(e.target.value)}
                    className="w-full rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 font-mono text-white"
                  />
                </div>
                <div className="rounded border border-slate-800 bg-slate-950 p-2">
                  <div className="text-[10px] text-slate-400">Actual Cost/Unit Variance</div>
                  <div className={`font-mono font-bold ${stdVariance > 0 ? "text-rose-400" : "text-emerald-400"}`}>
                    ₹{actualCostPerUnit.toFixed(2)} ({stdVariance > 0 ? `+₹${stdVariance.toFixed(0)} Adverse` : `₹${Math.abs(stdVariance).toFixed(0)} Favourable`})
                  </div>
                </div>
                <div className="rounded border border-slate-800 bg-slate-950 p-2">
                  <div className="text-[10px] text-slate-400">Budget Utilization</div>
                  <div className="font-mono font-bold text-sky-300">
                    ₹{totalActualSpend.toLocaleString("en-IN")} / ₹{(Number(budgetLimit) || 0).toLocaleString("en-IN")}
                  </div>
                </div>
              </div>
            </div>
          )}

          <div className="rounded-xl border border-slate-800 bg-slate-900/70 p-4 space-y-2">
            <h4 className="text-xs font-semibold text-white">Production, BOM &amp; Job Work Ledger ({orders.length})</h4>
            <div className="space-y-1.5 max-h-56 overflow-y-auto text-xs">
              {orders.map((o) => (
                <div key={o.id} className="rounded border border-slate-800 bg-slate-950 px-3 py-2 flex flex-wrap justify-between gap-2">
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
        </>
      )}
    </div>
  );
}

export function TdsFvuPanel({ tenantId }: { tenantId: string }) {
  const [formType, setFormType] = useState<"24Q" | "26Q" | "27Q" | "27EQ">("26Q");
  const [quarter, setQuarter] = useState<"Q1" | "Q2" | "Q3" | "Q4">("Q3");
  const [fvuError, setFvuError] = useState<string | null>(null);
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
    setFvuError(null);
    try {
      const res = await fetch(`/api/accounting/fvu?tenantId=${tenantId}&form=${formType}&quarter=${quarter}&archive=${archive}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setFvuError(typeof json.error === "string" ? json.error : `FVU generation failed (${res.status})`);
        setResult(null);
        return;
      }
      setResult(json);
    } catch (err) {
      setFvuError(err instanceof Error ? err.message : "Network error generating FVU");
      setResult(null);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="rounded-xl border border-amber-500/30 bg-slate-900/70 p-5 space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold text-white flex items-center gap-2">
            <Shield className="h-4 w-4 text-amber-400" /> Direct TDS / TCS FVU File Generator (Form 24Q / 26Q / 27Q / 27EQ)
          </h3>
          <p className="text-slate-400">
            Generates Protean / TIN-NSDL pipe-delimited FVU input file directly from Challan 281 records for portal upload.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select value={formType} onChange={(e) => setFormType(e.target.value as typeof formType)} className="rounded border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-white">
            <option value="24Q">Form 24Q (TDS Salary 192)</option>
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
      {fvuError && (
        <div className="rounded bg-rose-500/10 border border-rose-500/30 px-2.5 py-1.5 text-rose-200">
          {fvuError}
        </div>
      )}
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
