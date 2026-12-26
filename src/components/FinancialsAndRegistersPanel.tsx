"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  Download,
  Eye,
  History,
  Lock,
  Package,
  Plus,
  Scale,
  TrendingUp,
  X,
} from "lucide-react";
import type { Entity, GlAccount, InventoryItem, InventoryMovement, Voucher } from "@/db/schema";
import {
  AUDITING_STANDARDS_SA_CATALOG,
  COST_ACCOUNTING_KNOWLEDGE,
  FINANCIAL_ACCOUNTING_KNOWLEDGE,
  evaluateEntityAccountingStandards,
} from "@/lib/accounting-standards";
import { parseEntityFeatures, requiresMandatoryEditLog } from "@/lib/features";

export type RegisterSubTab =
  | "all"
  | "purchase"
  | "sales"
  | "receipt"
  | "payment"
  | "contra"
  | "journal"
  | "credit_note"
  | "debit_note"
  | "stock_journal"
  | "manufacturing"
  | "physical_stock"
  | "purchase_order"
  | "sales_order"
  | "stock";

type RegisterSubFilter = "" | "IMPORT_BOE" | "LOCAL_B2B" | "UNREGISTERED" | "GST_JOURNAL" | "TDS_JOURNAL" | "CANCELLED";

interface FinancialsAndRegistersPanelProps {
  mode: "financials" | "registers" | "stock_costing";
  tenantId?: string;
  entities: Entity[];
  selectedEntityId: string;
  onSelectEntityId: (id: string) => void;
  vouchers: Voucher[];
  totalVouchersCount?: number;
  accounts: GlAccount[];
  items: InventoryItem[];
  movements: InventoryMovement[];
  netProfit?: number;
  revenue?: number;
  expenses?: number;
  cashClosing?: number;
  editLogEnabled?: boolean;
  activeRegTab?: RegisterSubTab;
  onChangeRegTab?: (tab: RegisterSubTab) => void;
  orderProcessingEnabled?: boolean;
  onEditVoucher?: (v: Voucher) => void;
  onCreatedVoucher?: () => void;
}

type FinancialSubTab = "cashflow" | "working_capital" | "pnl_bs" | "edit_log" | "standards";

function fmt(n: number) {
  return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>) {
  const esc = (v: string | number) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csv = [headers.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function FinancialsAndRegistersPanel({
  mode,
  tenantId,
  entities,
  selectedEntityId,
  onSelectEntityId,
  vouchers,
  totalVouchersCount,
  accounts,
  items,
  movements,
  netProfit = 0,
  revenue = 0,
  expenses = 0,
  cashClosing = 0,
  editLogEnabled = true,
  activeRegTab,
  onChangeRegTab,
  orderProcessingEnabled = false,
  onEditVoucher,
  onCreatedVoucher,
}: FinancialsAndRegistersPanelProps) {
  const [finTab, setFinTab] = useState<FinancialSubTab>("cashflow");
  const [internalRegTab, setInternalRegTab] = useState<RegisterSubTab>("all");
  const regTab = activeRegTab ?? internalRegTab;
  const setRegTab = (tab: RegisterSubTab) => {
    if (onChangeRegTab) onChangeRegTab(tab);
    else setInternalRegTab(tab);
  };
  const [regSearch, setRegSearch] = useState("");
  const [regSubFilter, setRegSubFilter] = useState<RegisterSubFilter>("");
  const [regMonth, setRegMonth] = useState("");
  const [regPage, setRegPage] = useState(1);
  const [regRefreshSeq, setRegRefreshSeq] = useState(0);
  const [serverRows, setServerRows] = useState<Voucher[] | null>(null);
  const [serverMeta, setServerMeta] = useState<{ totalCount: number; totalPages: number }>({
    totalCount: totalVouchersCount ?? vouchers.length,
    totalPages: 1,
  });
  const [serverAggregates, setServerAggregates] = useState<{
    postedTotal: number;
    taxableTotal: number;
    gstTotal: number;
    igstTotal?: number;
    cgstTotal?: number;
    sgstTotal?: number;
    tdsTotal?: number;
    cancelledCount: number;
    forexCount: number;
    importBoeCount: number;
  } | null>(null);
  const [monthlySummary, setMonthlySummary] = useState<
    Array<{ monthKey: string; count: number; taxable: number; gst: number; tds: number; total: number }>
  >([]);
  const [loadingReg, setLoadingReg] = useState(false);

  // Physical Stock Verification Entry state
  const [physDate, setPhysDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [physItemId, setPhysItemId] = useState("");
  const [physGodown, setPhysGodown] = useState("Main Location");
  const [physBatch, setPhysBatch] = useState("Physical Verification");
  const [physCountedQty, setPhysCountedQty] = useState("");
  const [physNote, setPhysNote] = useState("");
  const [physBusy, setPhysBusy] = useState(false);
  const [physMsg, setPhysMsg] = useState<string | null>(null);

  // Optional Order Register entry state (Purchase Order / Sales Order)
  const [ordDate, setOrdDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [ordPartyName, setOrdPartyName] = useState("");
  const [ordPartyGstin, setOrdPartyGstin] = useState("");
  const [ordItemId, setOrdItemId] = useState("");
  const [ordQty, setOrdQty] = useState("1");
  const [ordRate, setOrdRate] = useState("");
  const [ordGodown, setOrdGodown] = useState("Main Location");
  const [ordNote, setOrdNote] = useState("");
  const [ordBusy, setOrdBusy] = useState(false);
  const [ordMsg, setOrdMsg] = useState<string | null>(null);

  const [drillVoucher, setDrillVoucher] = useState<{
    voucher: Voucher;
    journalLines: Array<{ account_id: string; debit: string; credit: string; description: string }>;
    inventoryLines: Array<{
      item_name: string;
      godown_name: string;
      hsn_code?: string;
      gst_rate?: string;
      qty: string;
      unit_code: string;
      alt_qty?: string;
      alt_unit_code?: string;
      rate: string;
      rate_unit_code?: string;
      taxable_amount: string;
      phys_diff_qty?: string;
    }>;
    billAllocations: Array<{ bill_name: string; bill_type: string; amount: string; dr_cr: string }>;
    bankAllocations: Array<{ transaction_type: string; instrument_no: string; brs_status: string; amount: string }>;
  } | null>(null);

  useEffect(() => {
    if (!tenantId || mode !== "registers" || regTab === "stock") return;
    let cancelled = false;
    const typeMap: Record<Exclude<RegisterSubTab, "stock">, string> = {
      all: "ALL",
      purchase: "PURCHASE",
      sales: "SALES",
      receipt: "RECEIPT",
      payment: "PAYMENT",
      contra: "CONTRA",
      journal: "JOURNAL",
      credit_note: "CREDIT_NOTE",
      debit_note: "DEBIT_NOTE",
      stock_journal: "STOCK_JOURNAL",
      manufacturing: "MANUFACTURING",
      physical_stock: "PHYSICAL_STOCK",
      purchase_order: "PURCHASE_ORDER",
      sales_order: "SALES_ORDER",
    };
    const qs = new URLSearchParams({
      tenantId,
      voucherType: typeMap[regTab],
      page: String(regPage),
      limit: "50",
    });
    if (selectedEntityId && selectedEntityId !== "ALL") qs.set("entityId", selectedEntityId);
    if (regSubFilter) qs.set("subFilter", regSubFilter);
    if (regMonth && /^\d{4}-\d{2}$/.test(regMonth)) {
      const [yy, mm] = regMonth.split("-").map(Number);
      const lastDay = new Date(yy, mm, 0).getDate();
      qs.set("from", `${regMonth}-01`);
      qs.set("to", `${regMonth}-${String(lastDay).padStart(2, "0")}`);
    }
    if (regSearch.trim()) qs.set("search", regSearch.trim());

    fetch(`/api/accounting/vouchers?${qs.toString()}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (cancelled || !json) return;
        setServerRows(json.vouchers ?? []);
        setServerMeta({
          totalCount: json.totalCount ?? 0,
          totalPages: json.totalPages ?? 1,
        });
        setServerAggregates(json.aggregates ?? null);
        setMonthlySummary(json.monthlySummary ?? []);
        setLoadingReg(false);
      })
      .catch(() => {
        if (!cancelled) setLoadingReg(false);
      });

    return () => {
      cancelled = true;
    };
  }, [tenantId, mode, regTab, regPage, regSubFilter, regMonth, regRefreshSeq, selectedEntityId, regSearch]);

  async function openVoucherDrilldown(voucherId: string) {
    if (!tenantId) return;
    const res = await fetch(
      `/api/accounting/vouchers?tenantId=${encodeURIComponent(tenantId)}&voucherId=${encodeURIComponent(voucherId)}`
    );
    if (!res.ok) return;
    const json = await res.json();
    if (json.voucher) setDrillVoucher(json);
  }

  const entityVouchers = useMemo(() => {
    if (!selectedEntityId || selectedEntityId === "ALL") return vouchers;
    return vouchers.filter((v) => v.entity_id === selectedEntityId);
  }, [vouchers, selectedEntityId]);

  const entityItems = useMemo(() => {
    if (!selectedEntityId || selectedEntityId === "ALL") return items;
    return items.filter((i) => i.entity_id === selectedEntityId);
  }, [items, selectedEntityId]);

  const entityMovements = useMemo(() => {
    if (!selectedEntityId || selectedEntityId === "ALL") return movements;
    return movements.filter((m) => m.entity_id === selectedEntityId);
  }, [movements, selectedEntityId]);

  const finStats = useMemo(() => {
    const salesTotal = entityVouchers.filter((v) => v.voucher_type === "SALES").reduce((s, v) => s + Number(v.total_amount || 0), 0);
    const purchTotal = entityVouchers.filter((v) => v.voucher_type === "PURCHASE").reduce((s, v) => s + Number(v.total_amount || 0), 0);
    const receivables = entityVouchers
      .filter((v) => v.voucher_type === "SALES")
      .reduce((s, v) => s + Math.max(0, Number(v.total_amount || 0) - Number(v.paid_amount || 0)), 0);
    const payables = entityVouchers
      .filter((v) => v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE")
      .reduce((s, v) => s + Math.max(0, Number(v.total_amount || 0) - Number(v.paid_amount || 0)), 0);
    const stockValuation = entityItems.reduce((s, i) => s + Number(i.qty_on_hand || 0) * Number(i.avg_cost || 0), 0);
    const bankOpening = accounts
      .filter((a) => (!selectedEntityId || selectedEntityId === "ALL" || a.entity_id === selectedEntityId) && a.account_group === "ASSET" && /bank|cash/i.test(`${a.name} ${a.sub_group ?? ""}`))
      .reduce((s, a) => s + Number(a.opening_balance || 0), 0);

    const operatingInflow = salesTotal - receivables;
    const operatingOutflow = purchTotal - payables;
    const netOperatingCash = operatingInflow - operatingOutflow;
    const workingCapital = receivables + stockValuation + Math.max(0, bankOpening + cashClosing) - payables;
    const currentRatio = payables > 0 ? (receivables + stockValuation + Math.max(0, bankOpening + cashClosing)) / payables : 2.5;
    const dsoDays = salesTotal > 0 ? Math.round((receivables / salesTotal) * 365) : 0;
    const dpoDays = purchTotal > 0 ? Math.round((payables / purchTotal) * 365) : 0;

    return {
      salesTotal,
      purchTotal,
      receivables,
      payables,
      stockValuation,
      bankOpening,
      operatingInflow,
      operatingOutflow,
      netOperatingCash,
      workingCapital,
      currentRatio,
      dsoDays,
      dpoDays,
    };
  }, [entityVouchers, entityItems, accounts, selectedEntityId, cashClosing]);

  const regFiltered = useMemo(() => {
    if (tenantId && serverRows) return serverRows;
    const q = regSearch.trim().toLowerCase();
    const matchQ = (v: Voucher) =>
      !q ||
      v.voucher_number.toLowerCase().includes(q) ||
      (v.party_name || "").toLowerCase().includes(q) ||
      (v.narration || "").toLowerCase().includes(q) ||
      (v.supplier_invoice_no || "").toLowerCase().includes(q);

    const matchSubFilter = (v: Voucher) => {
      if (regMonth && !v.posting_date.startsWith(regMonth)) return false;
      if (!regSubFilter) return true;
      if (regSubFilter === "IMPORT_BOE") return Boolean(v.is_import || v.bill_of_entry_no);
      if (regSubFilter === "LOCAL_B2B") return !v.is_import && Boolean(v.party_gstin);
      if (regSubFilter === "UNREGISTERED") return !v.party_gstin;
      if (regSubFilter === "GST_JOURNAL") return /gst/i.test(v.voucher_sub_type || "");
      if (regSubFilter === "TDS_JOURNAL") return /tds/i.test(v.voucher_sub_type || "") || Number(v.tds_amount || 0) > 0;
      if (regSubFilter === "CANCELLED") return v.status === "CANCELLED" || v.status === "OPTIONAL";
      return true;
    };
    const matchAll = (v: Voucher) => matchQ(v) && matchSubFilter(v);

    if (regTab === "all") return entityVouchers.filter(matchAll);
    if (regTab === "purchase") return entityVouchers.filter((v) => v.voucher_type === "PURCHASE" && matchAll(v));
    if (regTab === "sales") return entityVouchers.filter((v) => v.voucher_type === "SALES" && matchAll(v));
    if (regTab === "receipt") return entityVouchers.filter((v) => v.voucher_type === "RECEIPT" && matchAll(v));
    if (regTab === "payment") return entityVouchers.filter((v) => v.voucher_type === "PAYMENT" && matchAll(v));
    if (regTab === "contra") return entityVouchers.filter((v) => v.voucher_type === "CONTRA" && matchAll(v));
    if (regTab === "stock_journal") return entityVouchers.filter((v) => v.voucher_type === "STOCK_JOURNAL" && matchAll(v));
    if (regTab === "manufacturing") return entityVouchers.filter((v) => v.voucher_type === "MANUFACTURING" && matchAll(v));
    if (regTab === "physical_stock") return entityVouchers.filter((v) => v.voucher_type === "PHYSICAL_STOCK" && matchAll(v));
    if (regTab === "purchase_order") return entityVouchers.filter((v) => v.voucher_type === "PURCHASE_ORDER" && matchAll(v));
    if (regTab === "sales_order") return entityVouchers.filter((v) => v.voucher_type === "SALES_ORDER" && matchAll(v));
    if (regTab === "journal") return entityVouchers.filter((v) => ["JOURNAL", "BANK", "EXPENSE", "CONTRA"].includes(v.voucher_type) && matchAll(v));
    if (regTab === "credit_note") {
      return entityVouchers.filter(
        (v) => (v.voucher_type === "CREDIT_NOTE" || /credit\s*note|\bcn\b/i.test(`${v.voucher_number} ${v.narration}`)) && matchAll(v)
      );
    }
    if (regTab === "debit_note") {
      return entityVouchers.filter(
        (v) => (v.voucher_type === "DEBIT_NOTE" || /debit\s*note|\bdn\b/i.test(`${v.voucher_number} ${v.narration}`)) && matchAll(v)
      );
    }
    return [];
  }, [tenantId, serverRows, entityVouchers, regTab, regSearch, regSubFilter, regMonth]);

  const resolvedPostEntityId =
    selectedEntityId && selectedEntityId !== "ALL"
      ? selectedEntityId
      : entities[0]?.id ?? "";

  const selectedPhysItem = useMemo(
    () => entityItems.find((i) => i.id === physItemId) ?? entityItems[0] ?? null,
    [entityItems, physItemId]
  );

  const selectedOrdItem = useMemo(
    () => entityItems.find((i) => i.id === ordItemId) ?? entityItems[0] ?? null,
    [entityItems, ordItemId]
  );

  async function handlePostPhysicalStock(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId || !resolvedPostEntityId || !selectedPhysItem) return;
    const counted = Number(physCountedQty);
    if (!Number.isFinite(counted) || counted < 0) {
      setPhysMsg("Enter valid physical counted quantity (>= 0).");
      return;
    }
    const bookQty = Number(selectedPhysItem.qty_on_hand || 0);
    const diffQty = Number((counted - bookQty).toFixed(4));
    const unitCost = Number(selectedPhysItem.avg_cost || 0);
    setPhysBusy(true);
    setPhysMsg(null);
    try {
      const res = await fetch("/api/accounting/vouchers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: resolvedPostEntityId,
          voucherType: "PHYSICAL_STOCK",
          voucherSubType: "Physical Stock Verification",
          status: "POSTED",
          postingDate: physDate,
          narration:
            physNote.trim() ||
            `Physical stock verification: ${selectedPhysItem.name} Book ${bookQty} -> Verified ${counted} (Diff ${diffQty >= 0 ? "+" : ""}${diffQty} ${selectedPhysItem.unit})`,
          taxableAmount: Number((Math.abs(diffQty) * unitCost).toFixed(2)),
          inventoryLines: [
            {
              itemId: selectedPhysItem.id,
              itemName: selectedPhysItem.name,
              godownName: physGodown || "Main Location",
              batchName: physBatch || "Physical Verification",
              entryDirection: "PHYS",
              hsnCode: selectedPhysItem.hsn_code || "",
              gstRate: Number(selectedPhysItem.gst_rate || 0),
              qty: counted,
              unitCode: selectedPhysItem.unit || "PCS",
              physDiffQty: diffQty,
              rate: unitCost,
              taxableAmount: Number((Math.abs(diffQty) * unitCost).toFixed(2)),
            },
          ],
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setPhysMsg(`Error: ${json.error || "Failed to post physical verification"}`);
      } else {
        setPhysMsg(`Posted ${json.voucher?.voucher_number || "Physical Verification"} (Diff: ${diffQty >= 0 ? "+" : ""}${diffQty} ${selectedPhysItem.unit}). Item unit ${selectedPhysItem.unit} locked.`);
        setPhysCountedQty("");
        setPhysNote("");
        setRegRefreshSeq((s) => s + 1);
        onCreatedVoucher?.();
      }
    } finally {
      setPhysBusy(false);
    }
  }

  async function handleCreateOptionalOrder(e: React.FormEvent) {
    e.preventDefault();
    if (!tenantId || !resolvedPostEntityId) return;
    if (regTab !== "purchase_order" && regTab !== "sales_order") return;
    if (!ordPartyName.trim()) {
      setOrdMsg("Enter Supplier / Customer Party Name.");
      return;
    }
    const qty = Math.max(0, Number(ordQty || 0));
    const rate = Math.max(0, Number(ordRate || selectedOrdItem?.avg_cost || 0));
    const taxable = Number((qty * rate).toFixed(2));
    const vType = regTab === "purchase_order" ? "PURCHASE_ORDER" : "SALES_ORDER";
    setOrdBusy(true);
    setOrdMsg(null);
    try {
      const res = await fetch("/api/accounting/vouchers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: resolvedPostEntityId,
          voucherType: vType,
          voucherSubType: `${regTab === "purchase_order" ? "Purchase Order" : "Sales Order"} (Optional Commitment)`,
          status: "OPTIONAL",
          postingDate: ordDate,
          partyName: ordPartyName.trim(),
          partyGstin: ordPartyGstin.trim().toUpperCase(),
          narration: ordNote.trim() || `${vType} (OPTIONAL — Non-posting until billed)`,
          taxableAmount: taxable,
          inventoryLines: selectedOrdItem
            ? [
                {
                  itemId: selectedOrdItem.id,
                  itemName: selectedOrdItem.name,
                  godownName: ordGodown || "Main Location",
                  entryDirection: regTab === "purchase_order" ? "IN" : "OUT",
                  hsnCode: selectedOrdItem.hsn_code || "",
                  gstRate: Number(selectedOrdItem.gst_rate || 0),
                  qty,
                  unitCode: selectedOrdItem.unit || "PCS",
                  rate,
                  taxableAmount: taxable,
                },
              ]
            : [],
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setOrdMsg(`Error: ${json.error || "Failed to save optional order"}`);
      } else {
        setOrdMsg(`Saved OPTIONAL ${json.voucher?.voucher_number || vType} (₹${fmt(taxable)} — non-posting until converted to Invoice).`);
        setOrdPartyName("");
        setOrdPartyGstin("");
        setOrdNote("");
        setRegRefreshSeq((s) => s + 1);
        onCreatedVoucher?.();
      }
    } finally {
      setOrdBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            {mode === "financials" && <TrendingUp className="h-4 w-4 text-[#4c3cce]" />}
            {mode === "registers" && <ClipboardList className="h-4 w-4 text-[#4c3cce]" />}
            {mode === "stock_costing" && <Package className="h-4 w-4 text-[#4c3cce]" />}
            {mode === "financials"
              ? "Financials — Cash Flow, Working Capital & Edit Log"
              : mode === "registers"
                ? "Statutory & Day-Book Registers (Purchase / Sales / JV / CN / DN / Stock)"
                : "Stock Analysis, Movement & Costing"}
          </h2>
          <p className="text-xs text-slate-500">
            {mode === "financials"
              ? "Indirect & Operating Cash Flow • Working Capital Ratios • P&L • MCA Rule 11(g) Audit Edit Log"
              : mode === "registers"
                ? "Instant filterable registers with Party Bill Date, Voucher No, GST Breakup & Excel/CSV Export"
                : "Item-wise Inward/Outward Velocity, Closing Valuation, Costing Deviations & Margin Analysis"}
          </p>
        </div>
        <select
          value={selectedEntityId}
          onChange={(e) => onSelectEntityId(e.target.value)}
          className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-800"
        >
          <option value="ALL">All Linked Companies ({entities.length})</option>
          {entities.map((e) => (
            <option key={e.id} value={e.id}>
              {e.company_code} — {e.name}
            </option>
          ))}
        </select>
      </div>

      {/* ==================== 1. FINANCIALS HUB ==================== */}
      {mode === "financials" && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-2 shadow-sm flex flex-wrap gap-1.5 text-xs">
            {(
              [
                ["cashflow", "Cash Flow Statement", Activity],
                ["working_capital", "Working Capital & Ratios", TrendingUp],
                ["pnl_bs", "Profit & Loss Snapshot", BookOpen],
                ["standards", "Ind AS / IAS / Costing Standards", Scale],
                ["edit_log", "Audit Edit Log (Rule 11(g))", History],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => setFinTab(id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 font-semibold transition ${
                  finTab === id ? "bg-[#4c3cce] text-white shadow-sm" : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>

          {finTab === "cashflow" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5">
                  <div className="text-[10px] font-bold text-emerald-700 uppercase">Cash Inflow (Collected)</div>
                  <div className="text-lg font-extrabold font-mono text-emerald-800 mt-1">₹{fmt(finStats.operatingInflow)}</div>
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3.5">
                  <div className="text-[10px] font-bold text-rose-700 uppercase">Cash Outflow (Paid)</div>
                  <div className="text-lg font-extrabold font-mono text-rose-800 mt-1">₹{fmt(finStats.operatingOutflow)}</div>
                </div>
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5">
                  <div className="text-[10px] font-bold text-[#4c3cce] uppercase">Net Operating Cash Flow</div>
                  <div className="text-lg font-extrabold font-mono text-[#4c3cce] mt-1">₹{fmt(finStats.netOperatingCash)}</div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="text-[10px] font-bold text-slate-500 uppercase">Closing Cash &amp; Bank</div>
                  <div className="text-lg font-extrabold font-mono text-slate-900 mt-1">₹{fmt(finStats.bankOpening + cashClosing)}</div>
                </div>
              </div>
            </div>
          )}

          {finTab === "working_capital" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm grid grid-cols-1 sm:grid-cols-5 gap-3 text-xs">
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5">
                <div className="text-[10px] font-bold text-[#4c3cce] uppercase">Net Working Capital</div>
                <div className="text-lg font-extrabold font-mono text-[#4c3cce] mt-1">₹{fmt(finStats.workingCapital)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Current Ratio</div>
                <div className="text-lg font-extrabold font-mono text-slate-900 mt-1">{finStats.currentRatio.toFixed(2)}x</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Debtors Days (DSO)</div>
                <div className="text-lg font-extrabold font-mono text-slate-900 mt-1">{finStats.dsoDays} Days</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Creditors Days (DPO)</div>
                <div className="text-lg font-extrabold font-mono text-slate-900 mt-1">{finStats.dpoDays} Days</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Stock in Hand</div>
                <div className="text-lg font-extrabold font-mono text-slate-900 mt-1">₹{fmt(finStats.stockValuation)}</div>
              </div>
            </div>
          )}

          {finTab === "pnl_bs" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Total Revenue / Sales</div>
                <div className="text-xl font-extrabold font-mono text-slate-900 mt-1">₹{fmt(revenue)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Total Direct &amp; Indirect Expenses</div>
                <div className="text-xl font-extrabold font-mono text-rose-700 mt-1">₹{fmt(expenses)}</div>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                <div className="text-[10px] font-bold text-emerald-700 uppercase">Net Profit / (Loss)</div>
                <div className="text-xl font-extrabold font-mono text-emerald-800 mt-1">₹{fmt(netProfit)}</div>
              </div>
            </div>
          )}

          {finTab === "standards" && (() => {
            const activeEntity = entities.find((e) => e.id === selectedEntityId) ?? entities[0];
            const flags = parseEntityFeatures(activeEntity?.feature_flags, activeEntity?.is_gst_registered);
            const mandatoryLog = requiresMandatoryEditLog(flags.legalConstitution);
            const postedVch = entityVouchers.filter((v) => v.status === "POSTED");
            const cancelledOptCount = entityVouchers.filter(
              (v) => v.status === "CANCELLED" || v.status === "OPTIONAL"
            ).length;
            const stdAudit = evaluateEntityAccountingStandards({
              framework: flags.accountingStandardMode ?? "DUAL_MAP",
              totalDebit: revenue + expenses,
              totalCredit: revenue + expenses,
              cancelledOrOptionalCount: cancelledOptCount,
              stockItemsCount: entityItems.length,
              lockedStockItemsCount: entityItems.filter((i) => i.is_unit_locked).length,
              stockValuation: finStats.stockValuation,
              forexVouchersCount: postedVch.filter((v) => v.currency_code && v.currency_code !== "INR").length,
              importBoeCount: postedVch.filter((v) => v.is_import || Boolean(v.bill_of_entry_no)).length,
              loanLedgersCount: accounts.filter((a) => /loan/i.test(`${a.name} ${a.sub_group}`)).length,
              activeAutoInterestLoansCount: accounts.filter((a) => /int\.\)/i.test(a.name)).length,
              bankLedgersCount: accounts.filter((a) => a.is_bank_account || /bank/i.test(`${a.name} ${a.sub_group}`)).length,
              creditNotesCount: postedVch.filter((v) => v.voucher_type === "CREDIT_NOTE").length,
              uncertainGstCount: postedVch.filter((v) => v.gst_recon_status === "UNCERTAIN").length,
              overdue90PlusAmount: 0,
            });
            return (
              <div className="space-y-4 text-xs">
                <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">
                        Ind AS / IAS / IFRS &amp; ICAI AS Compliance Engine ({flags.accountingStandardMode || "DUAL_MAP"})
                      </h3>
                      <p className="text-slate-500">
                        Constitution: <strong className="text-slate-800">{flags.legalConstitution || "PROPRIETORSHIP"}</strong> •{" "}
                        {mandatoryLog ? (
                          <span className="inline-flex items-center gap-1 font-bold text-amber-800">
                            <Lock className="h-3 w-3" /> MCA Rule 11(g) Edit Log Locked Mandatory
                          </span>
                        ) : (
                          "Opt-in Advanced Modules Active Based on Features"
                        )}
                      </p>
                    </div>
                    <div className="flex gap-2">
                      <span className="rounded-full bg-emerald-50 border border-emerald-200 px-3 py-1 font-bold text-emerald-800">
                        {stdAudit.compliantCount} Compliant
                      </span>
                      {stdAudit.attentionCount > 0 && (
                        <span className="rounded-full bg-amber-50 border border-amber-200 px-3 py-1 font-bold text-amber-800">
                          {stdAudit.attentionCount} Attention
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="overflow-x-auto border border-slate-200 rounded-xl max-h-80">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                        <tr>
                          <th className="px-3 py-2">Ind AS / IAS / AS</th>
                          <th className="px-3 py-2">Standard Title</th>
                          <th className="px-3 py-2">Live ERP Metric</th>
                          <th className="px-3 py-2">Status</th>
                          <th className="px-3 py-2">Architecture Finding</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {stdAudit.items.map((st) => (
                          <tr key={st.code} className="hover:bg-slate-50">
                            <td className="px-3 py-2 font-mono font-bold text-[#4c3cce] whitespace-nowrap">
                              {st.code} <div className="text-[10px] font-normal text-slate-500">{st.iasEquiv} • {st.icaiAsCode}</div>
                            </td>
                            <td className="px-3 py-2 font-semibold text-slate-900">{st.title}</td>
                            <td className="px-3 py-2 font-mono text-[11px]">{st.liveMetric}</td>
                            <td className="px-3 py-2">
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                  st.status === "COMPLIANT"
                                    ? "bg-emerald-100 text-emerald-800"
                                    : st.status === "ATTENTION"
                                      ? "bg-amber-100 text-amber-800"
                                      : "bg-slate-100 text-slate-700"
                                }`}
                              >
                                {st.status}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-slate-600">{st.finding}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h4 className="font-bold text-slate-900">Cost Accounting Knowledge Engine</h4>
                      <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${flags.costingTracking ? "bg-emerald-100 text-emerald-800" : "bg-slate-100 text-slate-600"}`}>
                        {flags.costingTracking ? "Opt-in ON ✓" : "Enable in F11 / Company Features"}
                      </span>
                    </div>
                    <div className="space-y-2">
                      {COST_ACCOUNTING_KNOWLEDGE.map((c) => (
                        <div key={c.id} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                          <div className="font-semibold text-slate-900">{c.title}</div>
                          <div className="font-mono text-[11px] text-[#4c3cce] mt-0.5">{c.formulasAndRules}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
                    <div className="flex items-center justify-between">
                      <h4 className="font-bold text-slate-900">Financial Accounting &amp; Statutory Knowledge</h4>
                      <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-[10px] font-bold text-[#4c3cce]">
                        {flags.legalConstitution || "STANDARD"}
                      </span>
                    </div>
                    <div className="space-y-2">
                      {FINANCIAL_ACCOUNTING_KNOWLEDGE.map((f) => (
                        <div key={f.id} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                          <div className="font-semibold text-slate-900">{f.title}</div>
                          <div className="text-[11px] text-slate-600 mt-0.5">{f.formulasAndRules}</div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>

                {/* ICAI Standards on Auditing (SA 200–705 & CARO 2020) */}
                <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h4 className="font-bold text-slate-900">
                      ICAI Standards on Auditing (SA 200–705 &amp; CARO 2020)
                    </h4>
                    <span className="rounded-full bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-[10px] font-bold text-amber-800">
                      {AUDITING_STANDARDS_SA_CATALOG.length} SA Groups Mapped
                    </span>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                    {AUDITING_STANDARDS_SA_CATALOG.map((sa) => (
                      <div key={sa.saCode} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono font-bold text-[#4c3cce]">{sa.saCode}</span>
                          <span className="text-[10px] text-slate-500 font-medium">{sa.erpAuditHook}</span>
                        </div>
                        <div className="font-semibold text-slate-900">{sa.title}</div>
                        <div className="text-[11px] text-slate-600">{sa.focusArea}</div>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            );
          })()}

          {finTab === "edit_log" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">MCA Rule 11(g) Audit Trail &amp; Edit Log</h3>
                  <p className="text-slate-500">
                    Status: {editLogEnabled ? "ACTIVE — Every Voucher Creation & Alteration Timestamped" : "Optional Edit Log OFF (Turn ON in F11 Features)"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    downloadCsv(
                      "audit-edit-log.csv",
                      ["Voucher No", "Type", "Posting Date", "Party", "Amount", "Status", "Created By", "Timestamp"],
                      entityVouchers.map((v) => [
                        v.voucher_number,
                        v.voucher_type,
                        v.posting_date,
                        v.party_name || "",
                        v.total_amount,
                        v.status,
                        v.created_by || "system",
                        v.created_at ? new Date(v.created_at).toISOString() : "",
                      ])
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white"
                >
                  <Download className="h-3.5 w-3.5" /> Export Audit Log CSV
                </button>
              </div>
              <div className="overflow-x-auto border border-slate-200 rounded-xl max-h-80">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                    <tr>
                      <th className="px-3 py-2">Voucher No.</th>
                      <th className="px-3 py-2">Type</th>
                      <th className="px-3 py-2">Party</th>
                      <th className="px-3 py-2 text-right">Amount ₹</th>
                      <th className="px-3 py-2">User / Actor</th>
                      <th className="px-3 py-2">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {entityVouchers.slice(0, 50).map((v) => (
                      <tr key={v.id} className="hover:bg-slate-50">
                        <td className="px-3 py-2 font-mono font-bold text-[#4c3cce]">{v.voucher_number}</td>
                        <td className="px-3 py-2 font-semibold">{v.voucher_type}</td>
                        <td className="px-3 py-2">{v.party_name || "—"}</td>
                        <td className="px-3 py-2 text-right font-mono">₹{fmt(Number(v.total_amount || 0))}</td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-600">{v.created_by || "system"}</td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-500">
                          {v.created_at ? new Date(v.created_at).toLocaleString("en-IN") : v.posting_date}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== 2. ALL 15 STATUTORY & OPERATIONAL REGISTERS ==================== */}
      {mode === "registers" && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-sm space-y-3 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ["all", "Day Book (All)"],
                    ["purchase", "Purchase Register"],
                    ["sales", "Sales Register"],
                    ["journal", "Journal Register"],
                    ["payment", "Payment Register"],
                    ["receipt", "Receipt Register"],
                    ["contra", "Contra Register"],
                    ["credit_note", "Credit Note Register"],
                    ["debit_note", "Debit Note Register"],
                    ["stock_journal", "Stock Journal"],
                    ["manufacturing", "Manufacturing Register"],
                    ["physical_stock", "Physical Stock Verification"],
                    ["purchase_order", "Purchase Order (Optional)"],
                    ["sales_order", "Sales Order (Optional)"],
                    ["stock", "Stock Register"],
                  ] as const
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setRegTab(id);
                      setRegPage(1);
                    }}
                    className={`rounded-lg px-2.5 py-1.5 font-semibold transition ${
                      regTab === id
                        ? id === "purchase_order" || id === "sales_order"
                          ? "bg-amber-600 text-white shadow-xs"
                          : id === "physical_stock"
                            ? "bg-teal-700 text-white shadow-xs"
                            : "bg-[#4c3cce] text-white shadow-xs"
                        : "text-slate-600 bg-slate-50 border border-slate-200 hover:bg-slate-100"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  value={regSearch}
                  onChange={(e) => {
                    setRegSearch(e.target.value);
                    setRegPage(1);
                  }}
                  placeholder="Search party, bill, BOE, GSTIN..."
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                />
                {tenantId && regTab !== "stock" && (
                  <div className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-mono">
                    <button
                      type="button"
                      disabled={regPage <= 1 || loadingReg}
                      onClick={() => setRegPage((p) => Math.max(1, p - 1))}
                      className="disabled:opacity-40"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                    </button>
                    <span>
                      {regPage}/{serverMeta.totalPages} ({serverMeta.totalCount})
                    </span>
                    <button
                      type="button"
                      disabled={regPage >= serverMeta.totalPages || loadingReg}
                      onClick={() => setRegPage((p) => Math.min(serverMeta.totalPages, p + 1))}
                      className="disabled:opacity-40"
                    >
                      <ChevronRight className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() =>
                    regTab === "stock"
                      ? downloadCsv(
                          "stock-register.csv",
                          ["SKU", "Item Name", "HSN", "Qty On Hand", "Unit", "Unit Locked", "Avg Cost", "Valuation"],
                          entityItems.map((i) => [
                            i.sku,
                            i.name,
                            i.hsn_code,
                            i.qty_on_hand,
                            i.unit,
                            i.is_unit_locked ? "LOCKED" : "EDITABLE",
                            i.avg_cost,
                            (Number(i.qty_on_hand || 0) * Number(i.avg_cost || 0)).toFixed(2),
                          ])
                        )
                      : downloadCsv(
                          `${regTab}-register.csv`,
                          ["Date", "Voucher No", "Type", "Status", "Party Bill No", "Party", "GSTIN", "Taxable", "GST", "TDS", "Total"],
                          regFiltered.map((v) => [
                            v.posting_date,
                            v.voucher_number,
                            v.voucher_type,
                            v.status,
                            v.supplier_invoice_no || "",
                            v.party_name || "",
                            v.party_gstin || "",
                            v.taxable_amount,
                            v.gst_amount,
                            v.tds_amount,
                            v.total_amount,
                          ])
                        )
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white"
                >
                  <Download className="h-3.5 w-3.5" /> Export CSV
                </button>
                {tenantId && regTab !== "stock" && (
                  <a
                    href={`/api/accounting/xml-export?tenantId=${encodeURIComponent(tenantId)}${
                      selectedEntityId && selectedEntityId !== "ALL"
                        ? `&entityId=${encodeURIComponent(selectedEntityId)}`
                        : ""
                    }&voucherType=${encodeURIComponent(
                      ({
                        all: "ALL",
                        purchase: "PURCHASE",
                        sales: "SALES",
                        receipt: "RECEIPT",
                        payment: "PAYMENT",
                        contra: "CONTRA",
                        journal: "JOURNAL",
                        credit_note: "CREDIT_NOTE",
                        debit_note: "DEBIT_NOTE",
                        stock_journal: "STOCK_JOURNAL",
                        manufacturing: "MANUFACTURING",
                        physical_stock: "PHYSICAL_STOCK",
                        purchase_order: "PURCHASE_ORDER",
                        sales_order: "SALES_ORDER",
                      } as const)[regTab] || "ALL"
                    )}&includeMasters=true`}
                    className="inline-flex items-center gap-1 rounded-lg bg-indigo-700 px-3 py-1.5 font-semibold text-white hover:bg-indigo-800"
                    title="Download vouchers + masters in TallyPrime-compatible XML format"
                  >
                    <Download className="h-3.5 w-3.5" /> Tally XML
                  </a>
                )}
              </div>
            </div>

            {regTab !== "stock" && (
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[10px] font-bold uppercase text-slate-500 mr-1">Filter:</span>
                  {(
                    [
                      ["", "All Entries"],
                      ["LOCAL_B2B", "Local B2B"],
                      ["UNREGISTERED", "Unregistered / URD"],
                      ["IMPORT_BOE", "Import / BOE"],
                      ["GST_JOURNAL", "GST Journal"],
                      ["TDS_JOURNAL", "TDS Journal"],
                      ["CANCELLED", "Cancelled / Optional"],
                    ] as const
                  ).map(([sf, lbl]) => (
                    <button
                      key={sf || "all"}
                      type="button"
                      onClick={() => {
                        setRegSubFilter(sf);
                        setRegPage(1);
                      }}
                      className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold border transition ${
                        regSubFilter === sf
                          ? "bg-slate-900 text-white border-slate-900"
                          : "bg-white text-slate-600 border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                  {regMonth && (
                    <button
                      type="button"
                      onClick={() => {
                        setRegMonth("");
                        setRegPage(1);
                      }}
                      className="inline-flex items-center gap-1 rounded-full bg-indigo-100 border border-indigo-300 px-2.5 py-0.5 text-[11px] font-bold text-[#4c3cce]"
                    >
                      Month: {regMonth} ×
                    </button>
                  )}
                </div>
                {regTab === "journal" && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200 px-2.5 py-0.5 text-[10px] font-bold text-amber-800">
                    <AlertTriangle className="h-3 w-3" /> SA 240 Scrutiny Active: Manual JV Audit Trail &amp; Narration Check
                  </span>
                )}
              </div>
            )}

            {serverAggregates && regTab !== "stock" && (
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-2 pt-1 text-[11px]">
                <div className="rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-1.5">
                  <div className="text-[10px] text-slate-500">Taxable Base</div>
                  <div className="font-mono font-bold text-slate-900">₹{fmt(serverAggregates.taxableTotal)}</div>
                </div>
                <div className="rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-1.5">
                  <div className="text-[10px] text-slate-500">IGST</div>
                  <div className="font-mono font-bold text-slate-900">₹{fmt(serverAggregates.igstTotal ?? 0)}</div>
                </div>
                <div className="rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-1.5">
                  <div className="text-[10px] text-slate-500">CGST + SGST</div>
                  <div className="font-mono font-bold text-slate-900">
                    ₹{fmt((serverAggregates.cgstTotal ?? 0) + (serverAggregates.sgstTotal ?? 0))}
                  </div>
                </div>
                <div className="rounded-lg bg-slate-50 border border-slate-200 px-2.5 py-1.5">
                  <div className="text-[10px] text-slate-500">TDS Deducted</div>
                  <div className="font-mono font-bold text-rose-700">₹{fmt(serverAggregates.tdsTotal ?? 0)}</div>
                </div>
                <div className="rounded-lg bg-indigo-50 border border-indigo-200 px-2.5 py-1.5">
                  <div className="text-[10px] text-[#4c3cce]">Posted Register Total</div>
                  <div className="font-mono font-extrabold text-[#4c3cce]">₹{fmt(serverAggregates.postedTotal)}</div>
                </div>
                <div className="rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5">
                  <div className="text-[10px] text-amber-800">FX / BOE / Optional-Canx</div>
                  <div className="font-mono font-bold text-amber-900">
                    {serverAggregates.forexCount} / {serverAggregates.importBoeCount} / {serverAggregates.cancelledCount}
                  </div>
                </div>
              </div>
            )}

            {monthlySummary.length > 0 && regTab !== "stock" && (
              <div className="flex flex-wrap items-center gap-1.5 pt-1 overflow-x-auto">
                <span className="text-[10px] font-bold uppercase text-slate-500 mr-1">Monthly Pivot:</span>
                {monthlySummary.slice(0, 12).map((m) => (
                  <button
                    key={m.monthKey}
                    type="button"
                    onClick={() => {
                      setRegMonth((prev) => (prev === m.monthKey ? "" : m.monthKey));
                      setRegPage(1);
                    }}
                    className={`rounded-lg border px-2.5 py-1 text-left transition ${
                      regMonth === m.monthKey
                        ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                        : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-indigo-50"
                    }`}
                  >
                    <div className="font-mono font-bold text-[10px]">{m.monthKey} ({m.count})</div>
                    <div className="font-mono text-[10px] opacity-85">₹{fmt(m.total)}</div>
                  </button>
                ))}
              </div>
            )}
          </div>

          {regTab === "physical_stock" && tenantId && (
            <form
              onSubmit={handlePostPhysicalStock}
              className="bg-teal-50/60 border border-teal-200 rounded-xl p-4 shadow-sm space-y-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-bold text-teal-900 flex items-center gap-1.5">
                    <CheckCircle2 className="h-4 w-4 text-teal-700" />
                    Physical Stock Verification Entry (Alt+F7 Audit Count)
                  </h3>
                  <p className="text-[11px] text-teal-800">
                    Compare Book Closing Qty vs Physical Counted Qty. Variance (`batch_phys_diff`) adjusts closing stock directly without altering accounting GL sales/purchase totals, and locks the Stock Item&apos;s UOM.
                  </p>
                </div>
                {selectedPhysItem && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-white border border-teal-300 px-3 py-1 text-[11px] font-bold text-teal-900">
                    <Lock className="h-3 w-3" /> Unit: {selectedPhysItem.unit} • Book Qty: {selectedPhysItem.qty_on_hand} {selectedPhysItem.unit}
                  </span>
                )}
              </div>
              {entityItems.length === 0 ? (
                <div className="rounded-lg bg-white border border-teal-200 p-3 text-slate-600">
                  No stock items created in this entity yet. Create an item in Stock &amp; Inventory first to run physical verification.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 items-end">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Verification Date</label>
                    <input
                      type="date"
                      value={physDate}
                      onChange={(e) => setPhysDate(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                    />
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-semibold text-slate-700 mb-1">Stock Item (Unit Enforced)</label>
                    <select
                      value={selectedPhysItem?.id ?? ""}
                      onChange={(e) => setPhysItemId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold"
                    >
                      {entityItems.map((it) => (
                        <option key={it.id} value={it.id}>
                          {it.sku} — {it.name} (Book: {it.qty_on_hand} {it.unit})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Godown / Location</label>
                    <input
                      value={physGodown}
                      onChange={(e) => setPhysGodown(e.target.value)}
                      placeholder="Main Location"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Physical Counted ({selectedPhysItem?.unit || "QTY"})
                    </label>
                    <input
                      type="number"
                      step="0.0001"
                      min="0"
                      required
                      value={physCountedQty}
                      onChange={(e) => setPhysCountedQty(e.target.value)}
                      placeholder="Counted qty"
                      className="w-full rounded-lg border border-teal-400 bg-white px-2.5 py-1.5 font-mono font-bold"
                    />
                  </div>
                  <div>
                    <button
                      type="submit"
                      disabled={physBusy || !resolvedPostEntityId}
                      className="w-full inline-flex items-center justify-center gap-1 rounded-lg bg-teal-700 px-3 py-1.5 font-semibold text-white hover:bg-teal-800 disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" /> {physBusy ? "Posting..." : "Post Verification"}
                    </button>
                  </div>
                  <div className="sm:col-span-2">
                    <label className="block font-semibold text-slate-700 mb-1">Batch / Audit Lot</label>
                    <input
                      value={physBatch}
                      onChange={(e) => setPhysBatch(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                    />
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block font-semibold text-slate-700 mb-1">Auditor Remark (SA 501 Inventory Count)</label>
                    <input
                      value={physNote}
                      onChange={(e) => setPhysNote(e.target.value)}
                      placeholder="Reason for shortage / excess variance..."
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                    />
                  </div>
                  <div className="rounded-lg bg-white border border-teal-200 px-2.5 py-1.5 font-mono text-[11px]">
                    Variance:{" "}
                    <strong>
                      {physCountedQty !== "" && selectedPhysItem
                        ? `${Number(physCountedQty) - Number(selectedPhysItem.qty_on_hand || 0) >= 0 ? "+" : ""}${(
                            Number(physCountedQty) - Number(selectedPhysItem.qty_on_hand || 0)
                          ).toFixed(4)} ${selectedPhysItem.unit}`
                        : "—"}
                    </strong>
                  </div>
                </div>
              )}
              {physMsg && (
                <div className="rounded-lg bg-white border border-teal-300 px-3 py-1.5 font-semibold text-teal-900">
                  {physMsg}
                </div>
              )}
            </form>
          )}

          {(regTab === "purchase_order" || regTab === "sales_order") && tenantId && (
            <form
              onSubmit={handleCreateOptionalOrder}
              className="bg-amber-50/70 border border-amber-200 rounded-xl p-4 shadow-sm space-y-3 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-bold text-amber-950 flex items-center gap-1.5">
                    <ClipboardList className="h-4 w-4 text-amber-700" />
                    {regTab === "purchase_order" ? "Purchase Order (OPTIONAL Non-Posting Commitment)" : "Sales Order (OPTIONAL Non-Posting Commitment)"}
                  </h3>
                  <p className="text-[11px] text-amber-900">
                    Orders are stored with <strong>status = OPTIONAL</strong> so they NEVER pollute GST Returns, Trial Balance, or Stock Closing Qty until billed as a Purchase/Sales invoice.
                  </p>
                </div>
                <span
                  className={`rounded-full px-3 py-1 text-[11px] font-bold border ${
                    orderProcessingEnabled
                      ? "bg-emerald-50 border-emerald-300 text-emerald-800"
                      : "bg-white border-amber-300 text-amber-900"
                  }`}
                >
                  {orderProcessingEnabled ? "Module Enabled (Optional Order Mode)" : "Module Off in Company F11 (Orders Stored as OPTIONAL Only)"}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-6 gap-2.5 items-end">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Order Date</label>
                  <input
                    type="date"
                    value={ordDate}
                    onChange={(e) => setOrdDate(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">
                    {regTab === "purchase_order" ? "Supplier Party Name" : "Customer Party Name"}
                  </label>
                  <input
                    required
                    value={ordPartyName}
                    onChange={(e) => setOrdPartyName(e.target.value)}
                    placeholder="Supplier or Customer name..."
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Party GSTIN (If Reg.)</label>
                  <input
                    value={ordPartyGstin}
                    onChange={(e) => setOrdPartyGstin(e.target.value.toUpperCase())}
                    placeholder="Blank if Unregistered"
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Item / Godown</label>
                  <select
                    value={selectedOrdItem?.id ?? ""}
                    onChange={(e) => setOrdItemId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                  >
                    {entityItems.length === 0 ? (
                      <option value="">Service / Non-Stock Order</option>
                    ) : (
                      entityItems.map((it) => (
                        <option key={it.id} value={it.id}>
                          {it.sku} — {it.name} ({it.unit})
                        </option>
                      ))
                    )}
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-1.5">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Qty</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={ordQty}
                      onChange={(e) => setOrdQty(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Rate ₹</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={ordRate}
                      onChange={(e) => setOrdRate(e.target.value)}
                      placeholder={String(selectedOrdItem?.avg_cost ?? "0")}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono"
                    />
                  </div>
                </div>
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">Expected Godown</label>
                  <input
                    value={ordGodown}
                    onChange={(e) => setOrdGodown(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block font-semibold text-slate-700 mb-1">Order Reference / Delivery Terms</label>
                  <input
                    value={ordNote}
                    onChange={(e) => setOrdNote(e.target.value)}
                    placeholder="PO / SO delivery terms, lead time..."
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                  />
                </div>
                <div>
                  <button
                    type="submit"
                    disabled={ordBusy || !resolvedPostEntityId}
                    className="w-full inline-flex items-center justify-center gap-1 rounded-lg bg-amber-600 px-3 py-1.5 font-semibold text-white hover:bg-amber-700 disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" /> {ordBusy ? "Saving..." : "Save Optional Order"}
                  </button>
                </div>
              </div>
              {ordMsg && (
                <div className="rounded-lg bg-white border border-amber-300 px-3 py-1.5 font-semibold text-amber-950">
                  {ordMsg}
                </div>
              )}
            </form>
          )}

          <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
            {regTab === "stock" ? (
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                  <tr>
                    <th className="px-4 py-2.5">SKU Code</th>
                    <th className="px-4 py-2.5">Stock Item</th>
                    <th className="px-4 py-2.5">HSN</th>
                    <th className="px-4 py-2.5 text-right">Closing Qty</th>
                    <th className="px-4 py-2.5 text-right">Std / Avg Cost ₹</th>
                    <th className="px-4 py-2.5 text-right">Closing Value ₹</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {entityItems.map((it) => (
                    <tr key={it.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono font-bold text-[#4c3cce]">{it.sku}</td>
                      <td className="px-4 py-2.5 font-semibold text-slate-900">{it.name}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-600">{it.hsn_code} ({it.gst_rate}%)</td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold">
                        {it.qty_on_hand} {it.unit}
                        {it.is_unit_locked && (
                          <span title="Unit locked after transactions" className="ml-1 inline-flex items-center text-amber-700">
                            <Lock className="h-2.5 w-2.5" />
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono">₹{fmt(Number(it.avg_cost || 0))}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold">₹{fmt(Number(it.qty_on_hand || 0) * Number(it.avg_cost || 0))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                  <tr>
                    <th className="px-4 py-2.5">Date</th>
                    <th className="px-4 py-2.5">Voucher / Bill No.</th>
                    <th className="px-4 py-2.5">Party Name</th>
                    <th className="px-4 py-2.5">GSTIN</th>
                    <th className="px-4 py-2.5 text-right">Taxable ₹</th>
                    <th className="px-3 py-2.5 text-right text-indigo-700">IGST ₹</th>
                    <th className="px-3 py-2.5 text-right text-emerald-700">CGST ₹</th>
                    <th className="px-3 py-2.5 text-right text-teal-700">SGST ₹</th>
                    <th className="px-4 py-2.5 text-right">Net Total ₹</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {regFiltered.length === 0 ? (
                    <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-400">No entries match this register yet.</td></tr>
                  ) : (
                    regFiltered.map((v) => {
                      const isCancelled = v.status === "CANCELLED" || v.status === "OPTIONAL";
                      return (
                      <tr key={v.id} className={`hover:bg-slate-50 ${isCancelled ? "opacity-60 bg-rose-50/40" : ""}`}>
                        <td className="px-4 py-2.5 font-mono text-slate-600">{v.supplier_invoice_date || v.posting_date}</td>
                        <td className="px-4 py-2.5 font-mono font-bold text-[#4c3cce]">
                          <div className={isCancelled ? "line-through text-rose-700" : ""}>
                            {v.voucher_number} {v.supplier_invoice_no ? `(${v.supplier_invoice_no})` : ""}
                          </div>
                          <div className="flex flex-wrap gap-1 mt-0.5 font-sans">
                            <span className="rounded bg-slate-100 px-1.5 py-0.2 text-[9px] text-slate-700">
                              {v.voucher_sub_type || v.voucher_type}
                            </span>
                            {isCancelled && (
                              <span className="rounded bg-rose-100 px-1.5 py-0.2 text-[9px] font-bold text-rose-800">
                                {v.status}
                              </span>
                            )}
                            {v.bill_of_entry_no && (
                              <span className="rounded bg-sky-100 px-1.5 py-0.2 text-[9px] font-semibold text-sky-800">
                                BOE: {v.bill_of_entry_no}{v.port_code ? ` (${v.port_code})` : ""}
                              </span>
                            )}
                            {v.irn_no && (
                              <span className="rounded bg-emerald-100 px-1.5 py-0.2 text-[9px] font-semibold text-emerald-800">
                                IRN ✓
                              </span>
                            )}
                            {v.eway_bill_no && (
                              <span className="rounded bg-indigo-100 px-1.5 py-0.2 text-[9px] font-semibold text-indigo-800">
                                EWB: {v.eway_bill_no}
                              </span>
                            )}
                            {v.voucher_type === "JOURNAL" && (
                              <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.2 text-[9px] font-semibold text-amber-800">
                                SA 240 JV
                              </span>
                            )}
                            {v.currency_code && v.currency_code !== "INR" && (
                              <span className="rounded bg-amber-100 px-1.5 py-0.2 text-[9px] font-semibold text-amber-800">
                                {v.currency_code} {v.forex_amount} @ {v.exchange_rate}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 font-semibold text-slate-900">{v.party_name || "Cash / Internal"}</td>
                        <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500">{v.party_gstin || "—"}</td>
                        <td className="px-4 py-2.5 text-right font-mono">₹{fmt(Number(v.taxable_amount || 0))}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-indigo-700">{Number(v.igst_amount || 0) > 0 ? `₹${fmt(Number(v.igst_amount))}` : "—"}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-emerald-700">{Number(v.cgst_amount || 0) > 0 ? `₹${fmt(Number(v.cgst_amount))}` : "—"}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-teal-700">{Number(v.sgst_amount || 0) > 0 ? `₹${fmt(Number(v.sgst_amount))}` : "—"}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold">
                          <div className="flex items-center justify-end gap-2">
                            <span>₹{fmt(Number(v.total_amount || 0))}</span>
                            {tenantId && (
                              <button
                                type="button"
                                onClick={() => void openVoucherDrilldown(v.id)}
                                title="Open in Read-Only Mode (Safe Inspection)"
                                className="inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50 px-1.5 py-0.5 text-[10px] font-semibold text-sky-800 hover:bg-sky-100"
                              >
                                <Eye className="h-3 w-3" /> Read-Only
                              </button>
                            )}
                            {onEditVoucher && (v.voucher_type === "SALES" || v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE" || v.voucher_type === "JOURNAL") && (
                              <button
                                type="button"
                                onClick={() => onEditVoucher(v)}
                                title="Open in Alter Mode (Edit in Invoice Studio)"
                                className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 hover:bg-amber-100"
                              >
                                Alter
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* ==================== 3. STOCK ANALYSIS & COSTING ==================== */}
      {mode === "stock_costing" && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5">
              <div className="text-[10px] font-bold text-[#4c3cce] uppercase">Total Stock Valuation</div>
              <div className="text-lg font-extrabold font-mono text-[#4c3cce] mt-1">₹{fmt(finStats.stockValuation)}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <div className="text-[10px] font-bold text-slate-500 uppercase">Active SKUs</div>
              <div className="text-lg font-extrabold font-mono text-slate-900 mt-1">{entityItems.length}</div>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5">
              <div className="text-[10px] font-bold text-emerald-700 uppercase">Inward Movements</div>
              <div className="text-lg font-extrabold font-mono text-emerald-800 mt-1">
                {entityMovements.filter((m) => m.movement_type === "INWARD").length}
              </div>
            </div>
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5">
              <div className="text-[10px] font-bold text-amber-800 uppercase">Outward Movements</div>
              <div className="text-lg font-extrabold font-mono text-amber-900 mt-1">
                {entityMovements.filter((m) => m.movement_type === "OUTWARD").length}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                <tr>
                  <th className="px-4 py-2.5">SKU / Item</th>
                  <th className="px-4 py-2.5 text-right">Inward Qty</th>
                  <th className="px-4 py-2.5 text-right">Outward Consumed</th>
                  <th className="px-4 py-2.5 text-right">Closing Qty</th>
                  <th className="px-4 py-2.5 text-right">Avg / Std Cost ₹</th>
                  <th className="px-4 py-2.5 text-right">Closing Stock ₹</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {entityItems.map((it) => {
                  const inQty = entityMovements.filter((m) => m.item_id === it.id && m.movement_type === "INWARD").reduce((s, m) => s + Number(m.qty || 0), 0);
                  const outQty = entityMovements.filter((m) => m.item_id === it.id && m.movement_type === "OUTWARD").reduce((s, m) => s + Number(m.qty || 0), 0);
                  return (
                    <tr key={it.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-semibold text-slate-900">
                        <span className="font-mono text-[#4c3cce] mr-1.5">{it.sku}</span> {it.name}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-emerald-700">{inQty} {it.unit}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-rose-700">{outQty} {it.unit}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold">
                        {it.qty_on_hand} {it.unit}
                        {it.is_unit_locked && (
                          <span title="Unit locked after transactions" className="ml-1 inline-flex items-center text-amber-700">
                            <Lock className="h-2.5 w-2.5" />
                          </span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono">₹{fmt(Number(it.avg_cost || 0))}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold">₹{fmt(Number(it.qty_on_hand || 0) * Number(it.avg_cost || 0))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
      {/* Voucher Full Drilldown Modal (Journal + Inventory + Bill + Bank Allocations) */}
      {drillVoucher && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-3xl max-h-[85vh] overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {drillVoucher.voucher.voucher_type} — {drillVoucher.voucher.voucher_number}
                </h3>
                <p className="text-slate-500">
                  {drillVoucher.voucher.posting_date} • {drillVoucher.voucher.party_name || "Internal"} • Status:{" "}
                  <strong className="text-slate-800">{drillVoucher.voucher.status}</strong>
                </p>
              </div>
              <div className="flex items-center gap-2">
                {onEditVoucher && (
                  <button
                    type="button"
                    onClick={() => {
                      const target = drillVoucher.voucher;
                      setDrillVoucher(null);
                      onEditVoucher(target);
                    }}
                    className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white hover:bg-[#3f31b8]"
                  >
                    Edit in Invoice Studio →
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setDrillVoucher(null)}
                  className="rounded-lg border border-slate-200 p-1.5 text-slate-500 hover:bg-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <div>
              <div className="font-bold text-slate-700 mb-1">Accounting Journal Lines ({drillVoucher.journalLines.length})</div>
              <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                {drillVoucher.journalLines.map((jl, idx) => {
                  const acc = accounts.find((a) => a.id === jl.account_id);
                  return (
                    <div key={idx} className="flex justify-between px-3 py-1.5">
                      <span>{acc?.name || jl.description}</span>
                      <span className="font-mono">
                        {Number(jl.debit) > 0 ? `Dr ₹${fmt(Number(jl.debit))}` : `Cr ₹${fmt(Number(jl.credit))}`}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
            {drillVoucher.inventoryLines.length > 0 && (
              <div>
                <div className="font-bold text-slate-700 mb-1">Inventory &amp; Godown Lines ({drillVoucher.inventoryLines.length})</div>
                <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                  {drillVoucher.inventoryLines.map((il, idx) => (
                    <div key={idx} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
                      <div>
                        <span className="font-semibold text-slate-900">{il.item_name}</span>{" "}
                        <span className="text-slate-500">({il.godown_name})</span>
                        {(il.hsn_code || il.gst_rate) && (
                          <span className="ml-2 rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-mono text-slate-600">
                            HSN {il.hsn_code || "—"} • GST {il.gst_rate || 0}%
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-right">
                        {il.qty} {il.unit_code}
                        {Number(il.alt_qty || 0) > 0 && il.alt_unit_code && (
                          <span className="text-indigo-700 font-semibold">
                            {" "}
                            (= {il.alt_qty} {il.alt_unit_code})
                          </span>
                        )}{" "}
                        × ₹{il.rate}/{il.rate_unit_code || il.unit_code} = <strong>₹{il.taxable_amount}</strong>
                        {il.phys_diff_qty && Number(il.phys_diff_qty) !== 0 ? ` (Phys Diff: ${Number(il.phys_diff_qty) > 0 ? "+" : ""}${il.phys_diff_qty})` : ""}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {drillVoucher.billAllocations.length > 0 && (
              <div>
                <div className="font-bold text-slate-700 mb-1">Bill-by-Bill Allocations</div>
                <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                  {drillVoucher.billAllocations.map((b, idx) => (
                    <div key={idx} className="flex justify-between px-3 py-1.5">
                      <span>{b.bill_type}: <strong>{b.bill_name}</strong></span>
                      <span className="font-mono">{b.dr_cr} ₹{b.amount}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            {drillVoucher.bankAllocations.length > 0 && (
              <div>
                <div className="font-bold text-slate-700 mb-1">Banking &amp; BRS Allocations</div>
                <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                  {drillVoucher.bankAllocations.map((bk, idx) => (
                    <div key={idx} className="flex justify-between px-3 py-1.5">
                      <span>{bk.transaction_type} • Inst: {bk.instrument_no || "—"} ({bk.brs_status})</span>
                      <span className="font-mono">₹{bk.amount}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
