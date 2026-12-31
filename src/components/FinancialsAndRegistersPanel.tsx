"use client";

import { useEffect, useMemo, useState } from "react";
import { buildSafeCsv } from "@/lib/csv-safe";
import { formatDateDdMmYy } from "@/lib/date-format";
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  Download,
  Eye,
  History,
  Lock,
  Package,
  Plus,
  RefreshCw,
  Scale,
  Search,
  TrendingUp,
  X,
} from "lucide-react";
import type { GranularPermissions } from "@/lib/rbac-permissions";
import { UniversalReportDrilldownModal, type DrilldownTarget } from "./UniversalReportDrilldownModal";
import { InterCompanyMirrorModal, type IcMirrorStatus } from "./InterCompanyMirrorModal";
import { cancelOrDeleteVoucher, type VoucherRowAction } from "@/lib/voucher-actions";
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
  totalInventoryValue?: number;
  movements: InventoryMovement[];
  netProfit?: number;
  revenue?: number;
  expenses?: number;
  cashClosing?: number;
  balanceSheetAssets?: Array<{ group: string; subGroup: string; name: string; amount: number }>;
  balanceSheetLiabilitiesAndEquity?: Array<{ group: string; subGroup: string; name: string; amount: number }>;
  trialBalance?: Array<{ accountId: string; code: string; name: string; group: string; subGroup: string; debit: number; credit: number; closing: number }>;
  editLogEnabled?: boolean;
  accessPermissions?: Partial<GranularPermissions>;
  activeRegTab?: RegisterSubTab;
  onChangeRegTab?: (tab: RegisterSubTab) => void;
  periodFrom?: string;
  periodTo?: string;
  onChangePeriod?: (from: string, to: string) => void;
  refreshSeq?: number;
  orderProcessingEnabled?: boolean;
  onViewLedgerAccount?: (accountName: string, accountId?: string) => void;
  onOpenVoucherId?: (voucherId: string) => void;
  onEditVoucher?: (v: Voucher) => void;
  onCreateNote?: (noteType: "CREDIT_NOTE" | "DEBIT_NOTE") => void;
  onCreatedVoucher?: () => void;
}

type FinancialSubTab = "cashflow" | "working_capital" | "pnl_bs" | "edit_log" | "standards";

function fmt(n: number) {
  return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>) {
  const csv = buildSafeCsv(headers, rows);
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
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
  totalInventoryValue,
  movements,
  netProfit = 0,
  revenue = 0,
  expenses = 0,
  cashClosing = 0,
  balanceSheetAssets = [],
  balanceSheetLiabilitiesAndEquity = [],
  trialBalance = [],
  editLogEnabled = true,
  accessPermissions,
  activeRegTab,
  onChangeRegTab,
  periodFrom,
  periodTo,
  onChangePeriod,
  refreshSeq = 0,
  orderProcessingEnabled = false,
  onOpenVoucherId,
  onEditVoucher,
  onCreateNote,
  onCreatedVoucher,
}: FinancialsAndRegistersPanelProps) {
  const canViewBs = accessPermissions?.canViewBalanceSheet !== false;
  const canViewPnl = accessPermissions?.canViewPnl !== false;
  const canViewCf = accessPermissions?.canViewCashFlow !== false;
  const canViewAudit = accessPermissions?.canViewAuditLog !== false;
  const canCreateMirror = accessPermissions?.canCreate !== false && !accessPermissions?.entityId;
  const [mirrorModalVoucherId, setMirrorModalVoucherId] = useState<string | null>(null);
  const [finTab, setFinTab] = useState<FinancialSubTab>(() =>
    accessPermissions?.canViewPnl === false && accessPermissions?.canViewBalanceSheet === false
      ? accessPermissions?.canViewCashFlow !== false
        ? "cashflow"
        : "working_capital"
      : "pnl_bs"
  );

  // Permanent MCA Rule 11(g) Audit Edit Log & Deleted History state
  interface PermanentAuditRow {
    id?: string;
    timestamp?: string;
    created_at?: string;
    actorEmail?: string;
    actor_email?: string;
    action?: string;
    resourceType?: string;
    resource_type?: string;
    resourceId?: string;
    resource_id?: string;
    voucherNumber?: string;
    voucher_number?: string;
    partyName?: string;
    party_name?: string;
    totalAmount?: number | string;
    total_amount?: number | string;
    summary?: string;
    before?: Record<string, unknown> | null;
    after?: Record<string, unknown> | null;
    before_jsonb?: Record<string, unknown> | null;
    after_jsonb?: Record<string, unknown> | null;
    entryHash?: string;
    entry_hash?: string;
  }
  const [auditRows, setAuditRows] = useState<PermanentAuditRow[]>([]);
  const [auditMeta, setAuditMeta] = useState<{
    loading: boolean;
    error: string | null;
    deletedCount: number;
    alteredCount: number;
    chainIntact: boolean;
    permanentStorageActive: boolean;
  }>({ loading: false, error: null, deletedCount: 0, alteredCount: 0, chainIntact: true, permanentStorageActive: true });
  const [auditFilter, setAuditFilter] = useState<"ALL" | "CREATED" | "ALTERED" | "DELETED" | "USERS">("ALL");
  const [auditSearch, setAuditSearch] = useState("");
  const [auditExpandedKey, setAuditExpandedKey] = useState<string | null>(null);
  const [auditReloadSeq, setAuditReloadSeq] = useState(0);

  useEffect(() => {
    if (mode !== "financials" || finTab !== "edit_log" || !tenantId || !canViewAudit) return;
    let cancelled = false;
    queueMicrotask(() => setAuditMeta((m) => ({ ...m, loading: true, error: null })));
    const sp = new URLSearchParams({ tenantId, limit: "500" });
    if (auditFilter === "DELETED") sp.set("deletedOnly", "1");
    if (auditSearch.trim()) sp.set("q", auditSearch.trim());
    fetch(`/api/accounting/audit-log?${sp.toString()}`, { cache: "no-store" })
      .then((r) => r.json().then((j) => ({ ok: r.ok, j })))
      .then(({ ok, j }) => {
        if (cancelled) return;
        if (!ok || !j) {
          setAuditMeta((m) => ({ ...m, loading: false, error: String(j?.error || "Failed to load audit log.") }));
          return;
        }
        setAuditRows(Array.isArray(j.entries) ? j.entries : []);
        setAuditMeta({
          loading: false,
          error: null,
          deletedCount: Number(j.deletedCount || 0),
          alteredCount: Number(j.alteredCount || 0),
          chainIntact: j.chainIntegrity?.valid !== false,
          permanentStorageActive: Boolean(j.permanentStorageActive ?? true),
        });
      })
      .catch(() => {
        if (!cancelled) setAuditMeta((m) => ({ ...m, loading: false, error: "Network error loading audit log." }));
      });
    return () => {
      cancelled = true;
    };
  }, [mode, finTab, tenantId, auditFilter, auditSearch, auditReloadSeq, canViewAudit]);
  const [drillTarget, setDrillTarget] = useState<DrilldownTarget | null>(null);
  const [bsShowOpening, setBsShowOpening] = useState(false);
  const [bsShowTxns, setBsShowTxns] = useState(true);
  const [bsShowClosing, setBsShowClosing] = useState(true);
  const [bsActionErr, setBsActionErr] = useState<string | null>(null);
  const [regActionMsg, setRegActionMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [regBusyId, setRegBusyId] = useState<string | null>(null);

  const handleRegisterVoucherAction = async (
    action: VoucherRowAction,
    voucherId: string,
    voucherNumber?: string,
    closeDrill?: boolean
  ) => {
    if (!tenantId || !voucherId || regBusyId) return;
    setRegBusyId(voucherId);
    setRegActionMsg(null);
    try {
      const res = await cancelOrDeleteVoucher({ tenantId, voucherId, voucherNumber, action });
      if (res.ok) {
        setRegActionMsg({ kind: "ok", text: res.message });
        if (closeDrill) setDrillVoucher(null);
        setRegRefreshSeq((s) => s + 1);
        if (onCreatedVoucher) onCreatedVoucher();
      } else if (!res.aborted) {
        setRegActionMsg({ kind: "err", text: res.error });
      }
    } finally {
      setRegBusyId(null);
    }
  };
  const [selectedCostItemId, setSelectedCostItemId] = useState<string | null>(null);
  const [internalRegTab, setInternalRegTab] = useState<RegisterSubTab>("all");
  const regTab = activeRegTab ?? internalRegTab;
  const setRegTab = (tab: RegisterSubTab) => {
    if (onChangeRegTab) onChangeRegTab(tab);
    else setInternalRegTab(tab);
  };
  const [regSearch, setRegSearch] = useState("");
  const [regSubFilter, setRegSubFilter] = useState<RegisterSubFilter>("");
  const [regMonth, setRegMonth] = useState("");
  const [localFrom, setLocalFrom] = useState(() => {
    const now = new Date(Date.now() + 330 * 60_000);
    const sy = now.getUTCMonth() >= 3 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
    return `${sy}-04-01`;
  });
  const [localTo, setLocalTo] = useState(() => {
    const now = new Date(Date.now() + 330 * 60_000);
    const sy = now.getUTCMonth() >= 3 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
    return `${sy + 1}-03-31`;
  });
  const activePeriodFrom = periodFrom ?? localFrom;
  const activePeriodTo = periodTo ?? localTo;
  const applyPeriod = (nextFrom: string, nextTo: string) => {
    setLocalFrom(nextFrom);
    setLocalTo(nextTo);
    setRegMonth("");
    setRegPage(1);
    onChangePeriod?.(nextFrom, nextTo);
  };
  const [regPage, setRegPage] = useState(1);
  const [regRefreshSeq, setRegRefreshSeq] = useState(0);
  const [serverRows, setServerRows] = useState<Array<Voucher & { ic_mirror_status?: IcMirrorStatus | null }> | null>(null);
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
  const [physDate, setPhysDate] = useState(() => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10));
  const [physItemId, setPhysItemId] = useState("");
  const [physGodown, setPhysGodown] = useState("Main Location");
  const [physBatch, setPhysBatch] = useState("Physical Verification");
  const [physCountedQty, setPhysCountedQty] = useState("");
  const [physNote, setPhysNote] = useState("");
  const [physBusy, setPhysBusy] = useState(false);
  const [physMsg, setPhysMsg] = useState<string | null>(null);

  // Optional Order Register entry state (Purchase Order / Sales Order)
  const [ordDate, setOrdDate] = useState(() => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10));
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
    ic_mirror_status?: IcMirrorStatus | null;
  } | null>(null);

  useEffect(() => {
    if (!drillVoucher) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setDrillVoucher(null);
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [drillVoucher]);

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
    if (regMonth && /^(?:19|20)\d{2}-(?:0[1-9]|1[0-2])$/.test(regMonth)) {
      const [yy, mm] = regMonth.split("-").map(Number);
      const lastDay = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
      qs.set("from", `${regMonth}-01`);
      qs.set("to", `${regMonth}-${String(lastDay).padStart(2, "0")}`);
    } else if (activePeriodFrom || activePeriodTo) {
      if (activePeriodFrom) qs.set("from", activePeriodFrom);
      if (activePeriodTo) qs.set("to", activePeriodTo);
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
  }, [tenantId, mode, regTab, regPage, regSubFilter, regMonth, activePeriodFrom, activePeriodTo, regRefreshSeq, refreshSeq, selectedEntityId, regSearch]);

  async function openVoucherDrilldown(voucherId: string) {
    if (!tenantId) return;
    try {
      const res = await fetch(
        `/api/accounting/vouchers?tenantId=${encodeURIComponent(tenantId)}&voucherId=${encodeURIComponent(voucherId)}`
      );
      if (!res.ok) {
        setBsActionErr(`Could not load voucher details (HTTP ${res.status}).`);
        return;
      }
      const json = await res.json().catch(() => ({}));
      if (json.voucher) setDrillVoucher(json);
    } catch {
      // ignore transient network failure on read-only drilldown
    }
  }

  const entityVouchers = useMemo(() => {
    return vouchers.filter((v) => {
      if (selectedEntityId && selectedEntityId !== "ALL" && v.entity_id !== selectedEntityId) return false;
      if (activePeriodFrom && String(v.posting_date || "") < activePeriodFrom) return false;
      if (activePeriodTo && String(v.posting_date || "") > activePeriodTo) return false;
      return true;
    });
  }, [vouchers, selectedEntityId, activePeriodFrom, activePeriodTo]);

  const entityItems = useMemo(() => {
    if (!selectedEntityId || selectedEntityId === "ALL") return items;
    return items.filter((i) => i.entity_id === selectedEntityId);
  }, [items, selectedEntityId]);

  const entityMovements = useMemo(() => {
    if (!selectedEntityId || selectedEntityId === "ALL") return movements;
    return movements.filter((m) => m.entity_id === selectedEntityId);
  }, [movements, selectedEntityId]);

  const finStats = useMemo(() => {
    const postedV = entityVouchers.filter((v) => !v.status || v.status === "POSTED");
    const hasTb = trialBalance.length > 0;
    const salesTotal = hasTb && revenue > 0
      ? revenue
      : postedV.filter((v) => v.voucher_type === "SALES").reduce((s, v) => s + Number(v.total_amount || 0), 0);
    const purchTotal = hasTb
      ? Math.max(
          0,
          trialBalance
            .filter(
              (r) =>
                /expense/i.test(r.group) &&
                /purchase|direct\s*exp|direct\s*cost|cogs|raw\s*material|freight|customs|clearing|wages|manufacturing/i.test(
                  `${r.subGroup} ${r.name}`
                )
            )
            .reduce((s, r) => s + (Number(r.debit || 0) - Number(r.credit || 0)), 0)
        )
      : postedV.filter((v) => v.voucher_type === "PURCHASE").reduce((s, v) => s + Number(v.total_amount || 0), 0);

    let receivables = 0;
    let payables = 0;
    if (hasTb) {
      for (const r of trialBalance) {
        const sub = (r.subGroup || "").toLowerCase();
        const code = r.code || "";
        const net = Number(r.closing || 0);
        if (sub.includes("debtor") || code.startsWith("1101") || code.startsWith("1102")) {
          if (net > 0) receivables += net;
          else payables += Math.abs(net);
        } else if (sub.includes("creditor") || code.startsWith("2001") || code.startsWith("2002")) {
          if (net < 0) payables += Math.abs(net);
          else receivables += net;
        }
      }
      receivables = Number(receivables.toFixed(2));
      payables = Number(payables.toFixed(2));
    } else {
      receivables = postedV
        .filter((v) => v.voucher_type === "SALES")
        .reduce((s, v) => s + Math.max(0, Number(v.total_amount || 0) - Number(v.paid_amount || 0)), 0);
      payables = postedV
        .filter((v) => v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE")
        .reduce((s, v) => s + Math.max(0, Number(v.total_amount || 0) - Number(v.paid_amount || 0)), 0);
    }

    const stockValuation =
      typeof totalInventoryValue === "number"
        ? totalInventoryValue
        : entityItems.reduce((s, i) => s + Math.max(0, Number(i.qty_on_hand || 0) * Number(i.avg_cost || 0)), 0);
    const bankOpening = accounts
      .filter((a) => (!selectedEntityId || selectedEntityId === "ALL" || a.entity_id === selectedEntityId) && a.account_group === "ASSET" && /bank|cash/i.test(`${a.name} ${a.sub_group ?? ""}`))
      .reduce(
        (s, a) => {
          const rawOp = Number(a.opening_balance || 0);
          return s + (rawOp < 0 ? rawOp : a.opening_balance_type === "CR" ? -rawOp : rawOp);
        },
        0
      );

    const operatingInflow = Math.max(0, salesTotal - receivables);
    const operatingOutflow = Math.max(0, purchTotal - payables);
    const netOperatingCash = operatingInflow - operatingOutflow;
    const cashPos = Math.max(0, bankOpening + cashClosing);
    const currentAssets = receivables + stockValuation + cashPos;
    const workingCapital = currentAssets - payables;
    const currentRatio = payables > 0 ? currentAssets / payables : 0;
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
  }, [entityVouchers, entityItems, totalInventoryValue, trialBalance, revenue, accounts, selectedEntityId, cashClosing]);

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
      return entityVouchers.filter((v) => v.voucher_type === "CREDIT_NOTE" && matchAll(v));
    }
    if (regTab === "debit_note") {
      return entityVouchers.filter((v) => v.voucher_type === "DEBIT_NOTE" && matchAll(v));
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
    } catch (err) {
      setPhysMsg(`Error: ${err instanceof Error ? err.message : "Network error"}`);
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
    } catch (err) {
      setOrdMsg(`Error: ${err instanceof Error ? err.message : "Network error"}`);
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
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-2 py-1 text-[11px] font-mono">
            <span className="font-sans font-semibold text-slate-500">Period:</span>
            <input
              type="date"
              value={activePeriodFrom}
              onChange={(e) => applyPeriod(e.target.value, activePeriodTo)}
              className="bg-transparent outline-none"
            />
            <span className="text-slate-400">–</span>
            <input
              type="date"
              value={activePeriodTo}
              onChange={(e) => applyPeriod(activePeriodFrom, e.target.value)}
              className="bg-transparent outline-none"
            />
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
      </div>

      {/* ==================== 1. FINANCIALS HUB ==================== */}
      {mode === "financials" && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-2 shadow-sm flex flex-wrap gap-1.5 text-xs">
            {(
              [
                ...(canViewCf ? [["cashflow", "Cash Flow Statement", Activity] as const] : []),
                ["working_capital", "Working Capital & Ratios", TrendingUp] as const,
                ...(canViewPnl || canViewBs ? [["pnl_bs", canViewPnl && canViewBs ? "P&L & Balance Sheet" : canViewPnl ? "Profit & Loss Snapshot" : "Balance Sheet Snapshot", BookOpen] as const] : []),
                ["standards", "Ind AS / IAS / Costing Standards", Scale] as const,
                ...(canViewAudit ? [["edit_log", "Edit Log & Deleted History", History] as const] : []),
              ]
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

          {finTab === "cashflow" && (() => {
            const liveInflow = finStats.operatingInflow > 0
              ? finStats.operatingInflow
              : entityVouchers.filter((v) => (!v.status || v.status === "POSTED") && (v.voucher_type === "RECEIPT" || (v.voucher_type === "SALES" && Number(v.paid_amount || 0) > 0))).reduce((s, v) => s + (v.voucher_type === "RECEIPT" ? Number(v.total_amount || 0) : Number(v.paid_amount || 0)), 0);
            const liveOutflow = finStats.operatingOutflow > 0
              ? finStats.operatingOutflow
              : entityVouchers.filter((v) => (!v.status || v.status === "POSTED") && (v.voucher_type === "PAYMENT" || ((v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") && Number(v.paid_amount || 0) > 0))).reduce((s, v) => s + (v.voucher_type === "PAYMENT" ? Number(v.total_amount || 0) : Number(v.paid_amount || 0)), 0);
            const liveNet = liveInflow - liveOutflow;
            return (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5 min-w-0">
                  <div className="text-[10px] font-bold text-emerald-700 uppercase">Cash Inflow (Collected)</div>
                  <div className="text-sm sm:text-base font-extrabold font-mono text-emerald-800 mt-1 break-all">₹{fmt(liveInflow)}</div>
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3.5 min-w-0">
                  <div className="text-[10px] font-bold text-rose-700 uppercase">Cash Outflow (Paid)</div>
                  <div className="text-sm sm:text-base font-extrabold font-mono text-rose-800 mt-1 break-all">₹{fmt(liveOutflow)}</div>
                </div>
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 min-w-0">
                  <div className="text-[10px] font-bold text-[#4c3cce] uppercase">Net Operating Cash Flow</div>
                  <div className="text-sm sm:text-base font-extrabold font-mono text-[#4c3cce] mt-1 break-all">{liveNet < 0 ? "-" : ""}₹{fmt(Math.abs(liveNet))}</div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 min-w-0">
                  <div className="text-[10px] font-bold text-slate-500 uppercase">Closing Cash &amp; Bank</div>
                  <div className="text-sm sm:text-base font-extrabold font-mono text-slate-900 mt-1 break-all">₹{fmt(finStats.bankOpening + cashClosing)}</div>
                </div>
              </div>
              <div className="text-[11px] text-slate-500">
                Tip: Open <b>Menu → Financials &amp; Cash Flow → Cash Flow Statement</b> for the full April–March monthly breakdown with 4-level PostgreSQL drill-down.
              </div>
            </div>
            );
          })()}

          {finTab === "working_capital" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 text-xs">
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 min-w-0">
                <div className="text-[10px] font-bold text-[#4c3cce] uppercase">Net Working Capital</div>
                <div className="text-sm sm:text-base font-extrabold font-mono text-[#4c3cce] mt-1 break-all">₹{fmt(finStats.workingCapital)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 min-w-0">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Current Ratio</div>
                <div className="text-sm sm:text-base font-extrabold font-mono text-slate-900 mt-1 break-all">{finStats.currentRatio.toFixed(2)}x</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 min-w-0">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Debtors Days (DSO)</div>
                <div className="text-sm sm:text-base font-extrabold font-mono text-slate-900 mt-1 break-all">{finStats.dsoDays} Days</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 min-w-0">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Creditors Days (DPO)</div>
                <div className="text-sm sm:text-base font-extrabold font-mono text-slate-900 mt-1 break-all">{finStats.dpoDays} Days</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 min-w-0">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Stock in Hand</div>
                <div className="text-sm sm:text-base font-extrabold font-mono text-slate-900 mt-1 break-all">₹{fmt(finStats.stockValuation)}</div>
              </div>
            </div>
          )}

          {finTab === "pnl_bs" && (() => {
            const directIncome = trialBalance.filter((r) => /revenue|income/i.test(r.group) && /sales|direct|trading|turnover/i.test(r.subGroup));
            const indirectIncome = trialBalance.filter((r) => /revenue|income/i.test(r.group) && !/sales|direct|trading|turnover/i.test(r.subGroup));
            const directExp = trialBalance.filter((r) => /expense/i.test(r.group) && /direct|purchase|cogs|manufacturing|freight|wages/i.test(r.subGroup));
            const indirectExp = trialBalance.filter((r) => /expense/i.test(r.group) && !/direct|purchase|cogs|manufacturing|freight|wages/i.test(r.subGroup));
            const sumDr = (rows: typeof trialBalance) => rows.reduce((s, r) => s + (r.debit - r.credit), 0);
            const sumCr = (rows: typeof trialBalance) => rows.reduce((s, r) => s + (r.credit - r.debit), 0);
            const totDirectInc = sumCr(directIncome);
            const totIndirectInc = sumCr(indirectIncome);
            const totDirectExp = sumDr(directExp);
            const totIndirectExp = sumDr(indirectExp);
            const grossProfit = totDirectInc - totDirectExp;
            const computedNetProfit = trialBalance.length > 0 ? grossProfit + totIndirectInc - totIndirectExp : netProfit;
            const totalAssets = balanceSheetAssets.reduce((s, a) => s + a.amount, 0);
            const totalLiabEqRaw = balanceSheetLiabilitiesAndEquity.reduce((s, l) => s + l.amount, 0);
            const hasNetProfitRow = balanceSheetLiabilitiesAndEquity.some(
              (l) =>
                /equity|capital/i.test(l.group) &&
                /^profit\s*&\s*loss(\s*a\/?c(count)?)?$|^current\s*period\s*(net\s*)?(profit|loss)/i.test(l.name.trim()) &&
                Math.abs(l.amount) > 0.01
            );
            const totalLiabEq = hasNetProfitRow ? totalLiabEqRaw : totalLiabEqRaw + computedNetProfit;
            const bsDiff = Math.round((totalAssets - totalLiabEq) * 100) / 100;
            const isBalanced = Math.abs(bsDiff) < 1;
            const diffOnAssets = bsDiff < -0.01;
            const diffOnLiab = bsDiff > 0.01;
            const diffAbs = Math.abs(bsDiff);
            const matchedTotalAssets = diffOnAssets ? totalAssets + diffAbs : totalAssets;
            const matchedTotalLiabEq = diffOnLiab ? totalLiabEq + diffAbs : totalLiabEq;
            const createDiffLedger = async () => {
              const targetEnt = selectedEntityId && selectedEntityId !== "ALL" ? selectedEntityId : entities[0]?.id;
              if (!tenantId || !targetEnt) return;
              setBsActionErr(null);
              try {
                const res = await fetch("/api/accounting/accounts", {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({
                    tenantId,
                    entityId: targetEnt,
                    name: "Difference in Opening Balances",
                    glCode: "DIFF-OP",
                    accountGroup: diffOnAssets ? "ASSET" : "LIABILITY",
                    subGroup: "Suspense A/c",
                    openingBalance: diffAbs,
                    openingBalanceType: diffOnAssets ? "DR" : "CR",
                  }),
                });
                if (res.ok) onCreatedVoucher?.();
                else {
                  const j = await res.json().catch(() => ({}));
                  setBsActionErr(typeof j.error === "string" && j.error ? j.error : "Could not create Difference in Opening Balances ledger.");
                }
              } catch (err) {
                setBsActionErr(err instanceof Error ? err.message : "Network error creating ledger.");
              }
            };
            const groupRows = (rows: Array<{ group: string; subGroup: string; name: string; amount: number }>) => {
              const m = new Map<string, Array<{ name: string; amount: number }>>();
              for (const r of rows) {
                const k = r.subGroup || r.group || "Other";
                if (!m.has(k)) m.set(k, []);
                m.get(k)!.push({ name: r.name, amount: r.amount });
              }
              return Array.from(m.entries());
            };
            const liabGroups = groupRows(balanceSheetLiabilitiesAndEquity);
            const assetGroups = groupRows(balanceSheetAssets);
            return (
              <div className="space-y-4 text-xs">
                {/* Summary KPI Strip */}
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm min-w-0">
                    <div className="text-[10px] font-bold text-slate-500 uppercase">Revenue / Sales</div>
                    <div className="text-sm sm:text-base font-extrabold font-mono text-slate-900 mt-1 break-all">₹{fmt(revenue)}</div>
                  </div>
                  <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm min-w-0">
                    <div className="text-[10px] font-bold text-slate-500 uppercase">Total Expenses</div>
                    <div className="text-sm sm:text-base font-extrabold font-mono text-rose-700 mt-1 break-all">₹{fmt(expenses)}</div>
                  </div>
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5 shadow-sm min-w-0">
                    <div className="text-[10px] font-bold text-emerald-700 uppercase">Net Profit / (Loss)</div>
                    <div className="text-sm sm:text-base font-extrabold font-mono text-emerald-800 mt-1 break-all">₹{fmt(computedNetProfit)}</div>
                  </div>
                  <div className={`rounded-xl border p-3.5 shadow-sm min-w-0 ${isBalanced ? "border-emerald-300 bg-emerald-50" : "border-amber-300 bg-amber-50"}`}>
                    <div className="text-[10px] font-bold uppercase text-slate-600">Balance Sheet Check</div>
                    <div className={`text-sm font-extrabold mt-1 flex items-center gap-1.5 break-all ${isBalanced ? "text-emerald-800" : "text-amber-800"}`}>
                      <CheckCircle2 className="h-4 w-4 shrink-0" />
                      {isBalanced ? "Balanced ✓" : `Diff ₹${fmt(bsDiff)}`}
                    </div>
                  </div>
                </div>
                {bsActionErr && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
                    <span>{bsActionErr}</span>
                    <button type="button" onClick={() => setBsActionErr(null)} className="font-semibold underline shrink-0">Dismiss</button>
                  </div>
                )}

                {/* Trading & Profit and Loss Account (T-Format) */}
                <div id="pnl-account-section" className="scroll-mt-4 bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">Trading &amp; Profit and Loss Account (T-Format)</h3>
                      <p className="text-[11px] text-slate-500">Period: {activePeriodFrom} to {activePeriodTo} • Schedule III / Tally Compatible</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => downloadCsv(
                        `PnL_${activePeriodFrom}_${activePeriodTo}.csv`,
                        ["Side", "Category", "Particulars", "Amount"],
                        [
                          ...directExp.map((r) => ["Dr", "Direct Expense", r.name, Math.max(0, r.debit - r.credit)]),
                          ...directIncome.map((r) => ["Cr", "Direct Income", r.name, Math.max(0, r.credit - r.debit)]),
                          ...indirectExp.map((r) => ["Dr", "Indirect Expense", r.name, Math.max(0, r.debit - r.credit)]),
                          ...indirectIncome.map((r) => ["Cr", "Indirect Income", r.name, Math.max(0, r.credit - r.debit)]),
                          [computedNetProfit >= 0 ? "Dr" : "Cr", "Result", "Net Profit / (Loss)", Math.abs(computedNetProfit)],
                        ]
                      )}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Download className="h-3.5 w-3.5" /> Export P&amp;L CSV
                    </button>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-200">
                    {/* Debit Side (Expenses) */}
                    <div className="p-4 space-y-2">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-rose-700 border-b border-rose-100 pb-1">
                        Dr. — Expenses &amp; Direct Costs
                      </div>
                      {directExp.length > 0 && (
                        <div className="space-y-1">
                          <button
                            type="button"
                            onClick={() => setDrillTarget({ sourceReport: "Profit & Loss A/c", title: "Direct Expenses / COGS", mode: "PNL_SECTION", groupName: "direct_expenses", fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                            className="w-full text-left text-[11px] font-bold text-slate-800 hover:text-[#4c3cce] underline decoration-indigo-300 underline-offset-2 cursor-pointer"
                          >
                            Direct Expenses / COGS
                          </button>
                          {directExp.map((r) => (
                            <button
                              key={r.accountId}
                              type="button"
                              onClick={() => setDrillTarget({ sourceReport: "Profit & Loss A/c", title: r.name, mode: "ACCOUNT", accountId: r.accountId, accountName: r.name, fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                              className="w-full flex justify-between gap-2 pl-2 pr-1 py-0.5 rounded text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce] cursor-pointer text-left"
                            >
                              <span className="truncate">{r.name}</span>
                              <span className="font-mono shrink-0">₹{fmt(Math.max(0, r.debit - r.credit))}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => setDrillTarget({ sourceReport: "Trading A/c", title: grossProfit >= 0 ? "Gross Profit c/d" : "Gross Loss", mode: "PNL_SECTION", groupName: "ALL_PNL", fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                        className="w-full flex justify-between font-bold text-slate-900 border-t border-slate-100 pt-1 hover:text-[#4c3cce] cursor-pointer text-left"
                      >
                        <span>{grossProfit >= 0 ? "Gross Profit c/d" : "Gross Loss (see Cr.)"}</span>
                        <span className="font-mono">{grossProfit >= 0 ? `₹${fmt(grossProfit)}` : "—"}</span>
                      </button>
                      {indirectExp.length > 0 && (
                        <div className="space-y-1 pt-2 border-t border-slate-100">
                          <button
                            type="button"
                            onClick={() => setDrillTarget({ sourceReport: "Profit & Loss A/c", title: "Indirect Expenses", mode: "PNL_SECTION", groupName: "indirect_expenses", fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                            className="w-full text-left text-[11px] font-bold text-slate-800 hover:text-[#4c3cce] underline decoration-indigo-300 underline-offset-2 cursor-pointer"
                          >
                            Indirect Expenses
                          </button>
                          {indirectExp.map((r) => (
                            <button
                              key={r.accountId}
                              type="button"
                              onClick={() => setDrillTarget({ sourceReport: "Profit & Loss A/c", title: r.name, mode: "ACCOUNT", accountId: r.accountId, accountName: r.name, fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                              className="w-full flex justify-between gap-2 pl-2 pr-1 py-0.5 rounded text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce] cursor-pointer text-left"
                            >
                              <span className="truncate">{r.name}</span>
                              <span className="font-mono shrink-0">₹{fmt(Math.max(0, r.debit - r.credit))}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      {directExp.length === 0 && indirectExp.length === 0 && (
                        <button
                          type="button"
                          onClick={() => setDrillTarget({ sourceReport: "Profit & Loss A/c", title: "Total Expenses", mode: "PNL_SECTION", groupName: "indirect_expenses", fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                          className="w-full flex justify-between text-slate-600 hover:text-[#4c3cce] cursor-pointer text-left"
                        >
                          <span>Total Direct &amp; Indirect Expenses</span>
                          <span className="font-mono">₹{fmt(expenses)}</span>
                        </button>
                      )}
                      {computedNetProfit >= 0 && (
                        <button
                          type="button"
                          onClick={() => setDrillTarget({ sourceReport: "Profit & Loss A/c", title: "Net Profit (All Income & Expense)", mode: "PNL_SECTION", groupName: "ALL_PNL", fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                          className="w-full flex justify-between font-extrabold text-emerald-800 bg-emerald-50 rounded px-2 py-1.5 border border-emerald-200 hover:bg-emerald-100 cursor-pointer text-left"
                        >
                          <span>Net Profit transferred to Balance Sheet</span>
                          <span className="font-mono">₹{fmt(computedNetProfit)}</span>
                        </button>
                      )}
                    </div>
                    {/* Credit Side (Income) */}
                    <div className="p-4 space-y-2">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 border-b border-emerald-100 pb-1">
                        Cr. — Revenue &amp; Incomes
                      </div>
                      {directIncome.length > 0 && (
                        <div className="space-y-1">
                          <button
                            type="button"
                            onClick={() => setDrillTarget({ sourceReport: "Profit & Loss A/c", title: "Sales / Direct Income", mode: "PNL_SECTION", groupName: "direct_income", fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                            className="w-full text-left text-[11px] font-bold text-slate-800 hover:text-[#4c3cce] underline decoration-emerald-300 underline-offset-2 cursor-pointer"
                          >
                            Sales / Direct Income
                          </button>
                          {directIncome.map((r) => (
                            <button
                              key={r.accountId}
                              type="button"
                              onClick={() => setDrillTarget({ sourceReport: "Profit & Loss A/c", title: r.name, mode: "ACCOUNT", accountId: r.accountId, accountName: r.name, fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                              className="w-full flex justify-between gap-2 pl-2 pr-1 py-0.5 rounded text-slate-700 hover:bg-emerald-50 hover:text-emerald-900 cursor-pointer text-left"
                            >
                              <span className="truncate">{r.name}</span>
                              <span className="font-mono shrink-0">₹{fmt(Math.max(0, r.credit - r.debit))}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      {grossProfit < 0 && (
                        <button
                          type="button"
                          onClick={() => setDrillTarget({ sourceReport: "Trading A/c", title: "Gross Loss c/d", mode: "PNL_SECTION", groupName: "ALL_PNL", fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                          className="w-full flex justify-between font-bold text-rose-700 border-t border-slate-100 pt-1 hover:underline cursor-pointer text-left"
                        >
                          <span>Gross Loss c/d</span>
                          <span className="font-mono">₹{fmt(Math.abs(grossProfit))}</span>
                        </button>
                      )}
                      {indirectIncome.length > 0 && (
                        <div className="space-y-1 pt-2 border-t border-slate-100">
                          <button
                            type="button"
                            onClick={() => setDrillTarget({ sourceReport: "Profit & Loss A/c", title: "Indirect Incomes", mode: "PNL_SECTION", groupName: "indirect_income", fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                            className="w-full text-left text-[11px] font-bold text-slate-800 hover:text-[#4c3cce] underline decoration-emerald-300 underline-offset-2 cursor-pointer"
                          >
                            Indirect Incomes
                          </button>
                          {indirectIncome.map((r) => (
                            <button
                              key={r.accountId}
                              type="button"
                              onClick={() => setDrillTarget({ sourceReport: "Profit & Loss A/c", title: r.name, mode: "ACCOUNT", accountId: r.accountId, accountName: r.name, fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                              className="w-full flex justify-between gap-2 pl-2 pr-1 py-0.5 rounded text-slate-700 hover:bg-emerald-50 hover:text-emerald-900 cursor-pointer text-left"
                            >
                              <span className="truncate">{r.name}</span>
                              <span className="font-mono shrink-0">₹{fmt(Math.max(0, r.credit - r.debit))}</span>
                            </button>
                          ))}
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => setDrillTarget({ sourceReport: "Trading A/c — Closing Stock", title: "Stock-in-Hand / Inventory", mode: "GROUP", groupName: "Stock-in-Hand", fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                        className="w-full flex justify-between font-semibold text-sky-900 bg-sky-50 hover:bg-sky-100 rounded px-2 py-1 border border-sky-200 cursor-pointer text-left"
                      >
                        <span className="underline decoration-sky-400 underline-offset-2">Closing Stock (Click to Drill Opening / In / Out / Closing)</span>
                        <span className="font-mono">₹{fmt(finStats.stockValuation)}</span>
                      </button>
                      {directIncome.length === 0 && indirectIncome.length === 0 && (
                        <button
                          type="button"
                          onClick={() => setDrillTarget({ sourceReport: "Profit & Loss A/c", title: "Total Revenue / Sales", mode: "VOUCHER_TYPE", voucherType: "SALES", fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                          className="w-full flex justify-between text-slate-600 hover:text-[#4c3cce] cursor-pointer text-left"
                        >
                          <span>Total Revenue / Sales</span>
                          <span className="font-mono">₹{fmt(revenue)}</span>
                        </button>
                      )}
                      {computedNetProfit < 0 && (
                        <button
                          type="button"
                          onClick={() => setDrillTarget({ sourceReport: "Profit & Loss A/c", title: "Net Loss (All Income & Expense)", mode: "PNL_SECTION", groupName: "ALL_PNL", fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                          className="w-full flex justify-between font-extrabold text-rose-800 bg-rose-50 rounded px-2 py-1.5 border border-rose-200 hover:bg-rose-100 cursor-pointer text-left"
                        >
                          <span>Net Loss transferred to Balance Sheet</span>
                          <span className="font-mono">₹{fmt(Math.abs(computedNetProfit))}</span>
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 divide-x divide-slate-200 bg-slate-900 text-white font-mono font-bold text-xs px-4 py-2">
                    <div className="flex justify-between pr-4">
                      <span>Total Dr.</span>
                      <span>₹{fmt(totDirectExp + totIndirectExp + Math.max(0, computedNetProfit) || expenses + Math.max(0, netProfit))}</span>
                    </div>
                    <div className="flex justify-between pl-4">
                      <span>Total Cr.</span>
                      <span>₹{fmt(totDirectInc + totIndirectInc + Math.max(0, -computedNetProfit) || revenue + Math.max(0, -netProfit))}</span>
                    </div>
                  </div>
                </div>

                {/* GST Rate × Geography Drill-Down Matrix (Local / Inter-State / Import / Export) + Payroll Summary */}
                {(() => {
                  const active = entityVouchers.filter((v) => !v.status || v.status === "POSTED");
                  const bucketOf = (v: Voucher): { geo: string; rate: string } => {
                    const tx = Math.abs(Number(v.taxable_amount || 0));
                    const gst = Math.abs(Number(v.gst_amount || 0) || Number(v.cgst_amount || 0) + Number(v.sgst_amount || 0) + Number(v.igst_amount || 0));
                    const rawRate = tx > 0 ? Math.round((gst / tx) * 100) : 0;
                    const snapRates = [0, 3, 5, 12, 18, 28, 40];
                    const snapped = snapRates.reduce((best, r) => (Math.abs(r - rawRate) < Math.abs(best - rawRate) ? r : best), 0);
                    const isImp = Boolean(v.is_import) || v.gst_return_section === "IMPG" || Boolean(v.bill_of_entry_no);
                    const isExp = /export|sez/i.test(`${v.gst_return_section || ""} ${v.voucher_sub_type || ""}`);
                    const isInter = Number(v.igst_amount || 0) > 0;
                    const geo = isImp ? "Import (IMPG)" : isExp ? "Export / SEZ" : isInter ? "Outside State (IGST)" : "Local (Intra-State)";
                    return { geo, rate: `${snapped}%` };
                  };
                  const agg = (kind: "PURCHASE" | "SALES") => {
                    const map = new Map<string, { geo: string; rate: string; count: number; taxable: number; gst: number }>();
                    for (const v of active) {
                      if (v.voucher_type !== kind) continue;
                      const { geo, rate } = bucketOf(v);
                      const k = `${geo}::${rate}`;
                      const cur = map.get(k) ?? { geo, rate, count: 0, taxable: 0, gst: 0 };
                      cur.count += 1;
                      cur.taxable += Math.abs(Number(v.taxable_amount || v.total_amount || 0));
                      cur.gst += Math.abs(Number(v.gst_amount || 0) || Number(v.cgst_amount || 0) + Number(v.sgst_amount || 0) + Number(v.igst_amount || 0));
                      map.set(k, cur);
                    }
                    return Array.from(map.values()).sort((a, b) => a.geo.localeCompare(b.geo) || parseInt(b.rate) - parseInt(a.rate));
                  };
                  const purMatrix = agg("PURCHASE");
                  const salMatrix = agg("SALES");
                  const payrollTotal = active
                    .filter((v) => v.voucher_type === "PAYROLL" || /salary|payroll|wages|epf|esic/i.test(`${v.voucher_sub_type || ""} ${v.narration || ""}`))
                    .reduce((s, v) => s + Math.abs(Number(v.total_amount || 0)), 0);
                  return (
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto shadow-sm">
                        <div className="px-4 py-2 bg-slate-50 border-b font-bold text-slate-900">Purchase Drill-Down (Local / Inter-State / Import × GST Rate)</div>
                        <table className="w-full text-[11px] font-mono">
                          <thead className="bg-slate-50 text-slate-600 border-b"><tr><th className="px-3 py-1.5 text-left">Supply Type</th><th className="px-2 py-1.5 text-center">Rate</th><th className="px-2 py-1.5 text-right">Bills</th><th className="px-2 py-1.5 text-right">Taxable ₹</th><th className="px-3 py-1.5 text-right">Credit ITC ₹</th></tr></thead>
                          <tbody className="divide-y divide-slate-100">
                            {purMatrix.length === 0 ? <tr><td colSpan={5} className="px-3 py-3 text-center text-slate-400 font-sans">No purchases in period.</td></tr> : purMatrix.map((r) => (
                              <tr
                                key={`${r.geo}-${r.rate}`}
                                onClick={() => setDrillTarget({ sourceReport: "P&L — Purchase Matrix", title: `Purchase: ${r.geo} @ ${r.rate}`, mode: "GST_MATRIX", voucherType: "PURCHASE", supplyGeo: r.geo, gstRate: r.rate, fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                                className="hover:bg-indigo-100/70 cursor-pointer"
                              >
                                <td className="px-3 py-1 font-sans font-semibold underline decoration-indigo-300 underline-offset-2">{r.geo}</td>
                                <td className="px-2 py-1 text-center"><span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce]">{r.rate}</span></td>
                                <td className="px-2 py-1 text-right">{r.count}</td>
                                <td className="px-2 py-1 text-right">₹{fmt(r.taxable)}</td>
                                <td className="px-3 py-1 text-right text-emerald-700 font-bold">₹{fmt(r.gst)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto shadow-sm">
                        <div className="px-4 py-2 bg-slate-50 border-b font-bold text-slate-900">Sales Drill-Down (Local / Inter-State / Export × GST Rate)</div>
                        <table className="w-full text-[11px] font-mono">
                          <thead className="bg-slate-50 text-slate-600 border-b"><tr><th className="px-3 py-1.5 text-left">Supply Type</th><th className="px-2 py-1.5 text-center">Rate</th><th className="px-2 py-1.5 text-right">Bills</th><th className="px-2 py-1.5 text-right">Taxable ₹</th><th className="px-3 py-1.5 text-right">Liability ₹</th></tr></thead>
                          <tbody className="divide-y divide-slate-100">
                            {salMatrix.length === 0 ? <tr><td colSpan={5} className="px-3 py-3 text-center text-slate-400 font-sans">No sales in period.</td></tr> : salMatrix.map((r) => (
                              <tr
                                key={`${r.geo}-${r.rate}`}
                                onClick={() => setDrillTarget({ sourceReport: "P&L — Sales Matrix", title: `Sales: ${r.geo} @ ${r.rate}`, mode: "GST_MATRIX", voucherType: "SALES", supplyGeo: r.geo, gstRate: r.rate, fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                                className="hover:bg-indigo-100/70 cursor-pointer"
                              >
                                <td className="px-3 py-1 font-sans font-semibold underline decoration-amber-400 underline-offset-2">{r.geo}</td>
                                <td className="px-2 py-1 text-center"><span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">{r.rate}</span></td>
                                <td className="px-2 py-1 text-right">{r.count}</td>
                                <td className="px-2 py-1 text-right">₹{fmt(r.taxable)}</td>
                                <td className="px-3 py-1 text-right text-rose-700 font-bold">₹{fmt(r.gst)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {payrollTotal > 0 && (
                        <button
                          type="button"
                          onClick={() => setDrillTarget({ sourceReport: "Profit & Loss A/c", title: "Payroll / Salaries & Statutory Expenses", mode: "PAYROLL", fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                          className="md:col-span-2 rounded-xl border border-indigo-200 bg-indigo-50/50 hover:bg-indigo-100/70 px-4 py-2.5 flex justify-between items-center text-xs cursor-pointer text-left"
                        >
                          <span className="font-bold text-indigo-950 underline decoration-indigo-300 underline-offset-2">Payroll / Employee Salaries &amp; Statutory Expenses Included in P&amp;L</span>
                          <span className="font-mono font-extrabold text-[#4c3cce]">₹{fmt(payrollTotal)}</span>
                        </button>
                      )}
                    </div>
                  );
                })()}

                {/* Proper Balance Sheet (T-Format / Schedule III Groups) */}
                <div id="balance-sheet-section" className="scroll-mt-4 bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">Balance Sheet (as at {activePeriodTo})</h3>
                      <p className="text-[11px] text-slate-500">Liabilities &amp; Equity vs Assets • Click any Group or Account for Month-Wise → Voucher Drill-Down</p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-semibold">
                        <label className="inline-flex items-center gap-1 cursor-pointer">
                          <input type="checkbox" checked={bsShowOpening} onChange={(e) => setBsShowOpening(e.target.checked)} className="accent-[#4c3cce]" />
                          Opening
                        </label>
                        <label className="inline-flex items-center gap-1 cursor-pointer">
                          <input type="checkbox" checked={bsShowTxns} onChange={(e) => setBsShowTxns(e.target.checked)} className="accent-[#4c3cce]" />
                          Dr/Cr Txn
                        </label>
                        <label className="inline-flex items-center gap-1 cursor-pointer">
                          <input type="checkbox" checked={bsShowClosing} onChange={(e) => setBsShowClosing(e.target.checked)} className="accent-[#4c3cce]" />
                          Closing
                        </label>
                      </div>
                      <button
                      type="button"
                      onClick={() => downloadCsv(
                        `BalanceSheet_${activePeriodTo}.csv`,
                        ["Side", "Group", "Account", "Amount"],
                        [
                          ...balanceSheetLiabilitiesAndEquity.map((r) => ["Liabilities & Equity", r.subGroup, r.name, r.amount]),
                          ...(!hasNetProfitRow ? [["Liabilities & Equity", "Profit & Loss A/c", "Current Period Net Profit/(Loss)", computedNetProfit]] : []),
                          ...balanceSheetAssets.map((r) => ["Assets", r.subGroup, r.name, r.amount]),
                        ]
                      )}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <Download className="h-3.5 w-3.5" /> Export BS CSV
                    </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x divide-slate-200">
                    {/* Liabilities & Equity */}
                    <div className="p-4 space-y-3">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-indigo-700 border-b border-indigo-100 pb-1">
                        Liabilities &amp; Capital / Equity
                      </div>
                      {liabGroups.length === 0 && (
                        <div className="text-slate-500 italic">No posted liability/equity balances in this period.</div>
                      )}
                      {liabGroups.map(([sub, rows]) => {
                        const subTot = rows.reduce((s, r) => s + r.amount, 0);
                        return (
                          <div key={sub} className="space-y-1">
                            <button
                              type="button"
                              onClick={() => setDrillTarget({ sourceReport: "Balance Sheet", title: sub, mode: "GROUP", groupName: sub, fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                              className="w-full flex justify-between font-bold text-slate-800 bg-slate-50 hover:bg-indigo-50 hover:text-[#4c3cce] px-2 py-1 rounded cursor-pointer text-left"
                            >
                              <span className="underline decoration-indigo-300 underline-offset-2">{sub}</span>
                              <span className="font-mono">₹{fmt(subTot)}</span>
                            </button>
                            {rows.map((r) => {
                              const tbRow = trialBalance.find((t) => t.name === r.name);
                              const drVal = Number(tbRow?.debit || 0);
                              const crVal = Number(tbRow?.credit || 0);
                              const clVal = Number(tbRow?.closing ?? r.amount);
                              const opVal = Number((clVal - drVal + crVal).toFixed(2));
                              return (
                                <button
                                  key={`${sub}-${r.name}`}
                                  type="button"
                                  onClick={() => setDrillTarget({ sourceReport: "Balance Sheet", title: r.name, mode: "ACCOUNT", accountName: r.name, fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                                  className="w-full flex flex-wrap justify-between gap-2 pl-4 pr-1 py-0.5 rounded text-slate-600 hover:bg-indigo-50 hover:text-[#4c3cce] text-left cursor-pointer"
                                >
                                  <span className="truncate">{r.name}</span>
                                  <span className="font-mono shrink-0 flex items-center gap-2 text-[10px]">
                                    {bsShowOpening && <span className="text-slate-500">Op: ₹{fmt(Math.abs(opVal))}{opVal >= 0 ? "Dr" : "Cr"}</span>}
                                    {bsShowTxns && (drVal > 0 || crVal > 0) && (
                                      <span className="text-sky-700">Dr ₹{fmt(drVal)} / <span className="text-emerald-700">Cr ₹{fmt(crVal)}</span></span>
                                    )}
                                    {bsShowClosing && <span className={`text-xs font-semibold ${r.amount < 0 ? "text-rose-700" : "text-slate-900"}`}>{r.amount < 0 ? `(-)₹${fmt(Math.abs(r.amount))}` : `₹${fmt(r.amount)}`}</span>}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        );
                      })}
                      {!hasNetProfitRow && (
                        <button
                          type="button"
                          onClick={() => setDrillTarget({ sourceReport: "Balance Sheet", title: "Profit & Loss A/c (Current Period)", mode: "PNL_SECTION", groupName: "ALL_PNL", fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                          className="w-full flex justify-between font-bold text-emerald-800 bg-emerald-50 hover:bg-emerald-100 px-2 py-1 rounded border border-emerald-200 cursor-pointer text-left"
                        >
                          <span className="underline decoration-emerald-400 underline-offset-2">Profit &amp; Loss A/c (Current Period)</span>
                          <span className="font-mono">₹{fmt(computedNetProfit)}</span>
                        </button>
                      )}
                      {diffOnLiab && (
                        <div className="flex flex-wrap items-center justify-between gap-2 font-bold text-amber-900 bg-amber-50 px-2 py-1.5 rounded border border-amber-300">
                          <span>Difference in Opening Balances (Cr)</span>
                          <span className="flex items-center gap-2 font-mono">
                            ₹{fmt(diffAbs)}
                            <button type="button" onClick={() => void createDiffLedger()} className="rounded bg-amber-600 px-1.5 py-0.5 text-[9px] font-sans font-bold text-white hover:bg-amber-700">
                              Save Ledger
                            </button>
                          </span>
                        </div>
                      )}
                    </div>
                    {/* Assets */}
                    <div className="p-4 space-y-3">
                      <div className="text-[10px] font-bold uppercase tracking-wider text-sky-700 border-b border-sky-100 pb-1">
                        Assets
                      </div>
                      {assetGroups.length === 0 && (
                        <div className="text-slate-500 italic">No posted asset balances in this period.</div>
                      )}
                      {assetGroups.map(([sub, rows]) => {
                        const subTot = rows.reduce((s, r) => s + r.amount, 0);
                        return (
                          <div key={sub} className="space-y-1">
                            <button
                              type="button"
                              onClick={() => setDrillTarget({ sourceReport: "Balance Sheet", title: sub, mode: "GROUP", groupName: sub, fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                              className="w-full flex justify-between font-bold text-slate-800 bg-slate-50 hover:bg-sky-50 hover:text-sky-900 px-2 py-1 rounded cursor-pointer text-left"
                            >
                              <span className="underline decoration-sky-300 underline-offset-2">{sub}</span>
                              <span className="font-mono">₹{fmt(subTot)}</span>
                            </button>
                            {rows.map((r) => {
                              const tbRow = trialBalance.find((t) => t.name === r.name);
                              const drVal = Number(tbRow?.debit || 0);
                              const crVal = Number(tbRow?.credit || 0);
                              const clVal = Number(tbRow?.closing ?? r.amount);
                              const opVal = Number((clVal - drVal + crVal).toFixed(2));
                              return (
                                <button
                                  key={`${sub}-${r.name}`}
                                  type="button"
                                  onClick={() => setDrillTarget({ sourceReport: "Balance Sheet", title: r.name, mode: "ACCOUNT", accountName: r.name, fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                                  className="w-full flex flex-wrap justify-between gap-2 pl-4 pr-1 py-0.5 rounded text-slate-600 hover:bg-indigo-50 hover:text-[#4c3cce] text-left cursor-pointer"
                                >
                                  <span className="truncate">{r.name}</span>
                                  <span className="font-mono shrink-0 flex items-center gap-2 text-[10px]">
                                    {bsShowOpening && <span className="text-slate-500">Op: ₹{fmt(Math.abs(opVal))}{opVal >= 0 ? "Dr" : "Cr"}</span>}
                                    {bsShowTxns && (drVal > 0 || crVal > 0) && (
                                      <span className="text-sky-700">Dr ₹{fmt(drVal)} / <span className="text-emerald-700">Cr ₹{fmt(crVal)}</span></span>
                                    )}
                                    {bsShowClosing && <span className={`text-xs font-semibold ${r.amount < 0 ? "text-rose-700" : "text-slate-900"}`}>{r.amount < 0 ? `(-)₹${fmt(Math.abs(r.amount))}` : `₹${fmt(r.amount)}`}</span>}
                                  </span>
                                </button>
                              );
                            })}
                          </div>
                        );
                      })}
                      {diffOnAssets && (
                        <div className="flex flex-wrap items-center justify-between gap-2 font-bold text-amber-900 bg-amber-50 px-2 py-1.5 rounded border border-amber-300">
                          <span>Difference in Opening Balances (Dr)</span>
                          <span className="flex items-center gap-2 font-mono">
                            ₹{fmt(diffAbs)}
                            <button type="button" onClick={() => void createDiffLedger()} className="rounded bg-amber-600 px-1.5 py-0.5 text-[9px] font-sans font-bold text-white hover:bg-amber-700">
                              Save Ledger
                            </button>
                          </span>
                        </div>
                      )}
                      <button
                        type="button"
                        onClick={() => setDrillTarget({ sourceReport: "Balance Sheet — Closing Stock", title: "Stock-in-Hand / Inventory", mode: "GROUP", groupName: "Stock-in-Hand", fromDate: activePeriodFrom, toDate: activePeriodTo, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
                        className="w-full flex justify-between items-center text-[11px] font-semibold text-sky-900 bg-sky-50 hover:bg-sky-100 border border-sky-200 px-2 py-1.5 rounded cursor-pointer text-left"
                      >
                        <span className="underline decoration-sky-400 underline-offset-2">Inspect Closing Stock Calculation (Inward / Outward / Master Value)</span>
                        <span className="font-mono text-[10px]">₹{fmt(finStats.stockValuation)} • Drill →</span>
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 divide-x divide-slate-200 bg-slate-900 text-white font-mono font-bold text-xs px-4 py-2">
                    <div className="flex justify-between pr-4">
                      <span>Total Liabilities &amp; Equity</span>
                      <span>₹{fmt(matchedTotalLiabEq)}</span>
                    </div>
                    <div className="flex justify-between pl-4">
                      <span>Total Assets</span>
                      <span>₹{fmt(matchedTotalAssets)}</span>
                    </div>
                  </div>
                  {/* Read-only System-Highlighted Advisory (AI NEVER modifies confirmed user entries!) */}
                  {(() => {
                    const unconfirmedVch = entityVouchers.filter((v) => v.status === "DRAFT" || v.status === "OPTIONAL");
                    const unconfirmedAmt = unconfirmedVch.reduce((s, v) => s + Number(v.total_amount || 0), 0);
                    const estMsmeInterest = Number(
                      entityVouchers
                        .filter((v) => (!v.status || v.status === "POSTED") && (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") && Number(v.paid_amount || 0) < Number(v.total_amount || 0))
                        .reduce((s, v) => {
                          const t = new Date(v.posting_date).getTime();
                          if (!Number.isFinite(t)) return s;
                          const age = Math.max(0, Math.floor((Date.now() - t) / 86400000));
                          if (age <= 45) return s;
                          const unpaid = Math.max(0, Number(v.total_amount || 0) - Number(v.paid_amount || 0));
                          return s + (unpaid * 0.195 * (age - 45)) / 365;
                        }, 0)
                        .toFixed(2)
                    );
                    const estRecvInterest = Number(
                      entityVouchers
                        .filter((v) => (!v.status || v.status === "POSTED") && v.voucher_type === "SALES" && Number(v.paid_amount || 0) < Number(v.total_amount || 0))
                        .reduce((s, v) => {
                          const t = new Date(v.posting_date).getTime();
                          if (!Number.isFinite(t)) return s;
                          const age = Math.max(0, Math.floor((Date.now() - t) / 86400000));
                          if (age <= 45) return s;
                          const unpaid = Math.max(0, Number(v.total_amount || 0) - Number(v.paid_amount || 0));
                          return s + (unpaid * 0.18 * (age - 45)) / 365;
                        }, 0)
                        .toFixed(2)
                    );
                    return (
                      <div className="border-t border-yellow-300 bg-yellow-50/90 px-4 py-2.5 space-y-1.5 text-[11px] text-amber-950">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="rounded-full bg-slate-900 text-white px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide">
                              🔒 AI Highlight-Only (Confirmed Entries Locked)
                            </span>
                            <span className="font-semibold">
                              System Highlighted / Unconfirmed Staging — NOT included in Actual Books above:
                            </span>
                          </div>
                          {unconfirmedVch.length > 0 ? (
                            <span className="rounded border border-yellow-400 bg-yellow-200/80 px-2 py-0.5 font-mono font-bold text-amber-950">
                              {unconfirmedVch.length} Draft/Optional Hold Entries • ₹{fmt(unconfirmedAmt)} (Excluded until User Confirms)
                            </span>
                          ) : (
                            <span className="rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                              0 Unconfirmed Hold Entries
                            </span>
                          )}
                        </div>
                        <div className="font-mono text-[10px] flex flex-wrap gap-3">
                          <span className="rounded border border-yellow-400 bg-yellow-100 px-2 py-0.5 text-amber-950">
                            MSME / Overdue Payable Est. Int (~19.5% p.a.): <b>₹{fmt(estMsmeInterest)}</b> (Unposted)
                          </span>
                          <span className="rounded border border-yellow-400 bg-yellow-100 px-2 py-0.5 text-amber-950">
                            Overdue Recv Est. Int (~18% p.a.): <b>₹{fmt(estRecvInterest)}</b> (Unposted)
                          </span>
                        </div>
                        {unconfirmedVch.length > 0 && (
                          <div className="pt-1 space-y-1 max-h-40 overflow-y-auto">
                            {unconfirmedVch.slice(0, 12).map((uv) => (
                              <div key={uv.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-yellow-400 bg-yellow-100 px-2.5 py-1 text-[10px]">
                                <span className="font-semibold text-amber-950">
                                  <span className="rounded bg-yellow-300 px-1 py-0.5 mr-1 font-mono text-[9px]">{uv.status}</span>
                                  {uv.voucher_number} • {formatDateDdMmYy(uv.posting_date)} • {uv.party_name || uv.voucher_type} — <span className="font-mono">₹{fmt(Number(uv.total_amount || 0))}</span>
                                </span>
                                <span className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      if (!tenantId || !window.confirm(`Post ${uv.voucher_number} to official books?`)) return;
                                      setBsActionErr(null);
                                      try {
                                        const r = await fetch("/api/accounting/vouchers", {
                                          method: "PATCH",
                                          headers: { "Content-Type": "application/json" },
                                          body: JSON.stringify({ tenantId, voucherId: uv.id, status: "POSTED" }),
                                        });
                                        if (!r.ok) {
                                          const j = await r.json().catch(() => ({}));
                                          setBsActionErr(typeof j.error === "string" && j.error ? j.error : `Could not confirm ${uv.voucher_number}.`);
                                          return;
                                        }
                                        setRegRefreshSeq((s) => s + 1);
                                        if (onCreatedVoucher) onCreatedVoucher();
                                        else window.location.reload();
                                      } catch (err) {
                                        setBsActionErr(err instanceof Error ? err.message : "Network error confirming voucher.");
                                      }
                                    }}
                                    className="rounded bg-emerald-600 hover:bg-emerald-700 px-2 py-0.5 font-bold text-white"
                                  >
                                    Confirm
                                  </button>
                                  {onOpenVoucherId && (
                                    <button
                                      type="button"
                                      onClick={() => onOpenVoucherId(uv.id)}
                                      className="rounded border border-amber-500 bg-white hover:bg-amber-50 px-2 py-0.5 font-semibold text-amber-950"
                                    >
                                      Modify
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      if (!tenantId || !window.confirm(`Cancel/reject ${uv.voucher_number}?`)) return;
                                      setBsActionErr(null);
                                      try {
                                        const r = await fetch("/api/accounting/vouchers", {
                                          method: "PATCH",
                                          headers: { "Content-Type": "application/json" },
                                          body: JSON.stringify({ tenantId, voucherId: uv.id, status: "CANCELLED" }),
                                        });
                                        if (!r.ok) {
                                          const j = await r.json().catch(() => ({}));
                                          setBsActionErr(typeof j.error === "string" && j.error ? j.error : `Could not cancel ${uv.voucher_number}.`);
                                          return;
                                        }
                                        setRegRefreshSeq((s) => s + 1);
                                        if (onCreatedVoucher) onCreatedVoucher();
                                        else window.location.reload();
                                      } catch (err) {
                                        setBsActionErr(err instanceof Error ? err.message : "Network error cancelling voucher.");
                                      }
                                    }}
                                    className="rounded bg-rose-600 hover:bg-rose-700 px-2 py-0.5 font-bold text-white"
                                  >
                                    Reject
                                  </button>
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>
              </div>
            );
          })()}

          {finTab === "standards" && (() => {
            const activeEntity = entities.find((e) => e.id === selectedEntityId) ?? entities[0];
            const flags = parseEntityFeatures(activeEntity?.feature_flags, activeEntity?.is_gst_registered);
            const mandatoryLog = requiresMandatoryEditLog(flags.legalConstitution);
            const postedVch = entityVouchers.filter((v) => !v.status || v.status === "POSTED");
            const stdAccounts = activeEntity ? accounts.filter((a) => a.entity_id === activeEntity.id) : accounts;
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
              loanLedgersCount: stdAccounts.filter((a) => /loan/i.test(`${a.name} ${a.sub_group}`)).length,
              activeAutoInterestLoansCount: stdAccounts.filter((a) => /int\.\)/i.test(a.name)).length,
              bankLedgersCount: stdAccounts.filter((a) => a.is_bank_account || /bank/i.test(`${a.name} ${a.sub_group}`)).length,
              creditNotesCount: postedVch.filter((v) => v.voucher_type === "CREDIT_NOTE").length,
              uncertainGstCount: postedVch.filter((v) => v.gst_recon_status === "UNCERTAIN").length,
              overdue90PlusAmount: Number(
                postedVch
                  .filter((v) => v.voucher_type === "SALES" && Number(v.paid_amount || 0) < Number(v.total_amount || 0))
                  .reduce((s, v) => {
                    const t = new Date(v.posting_date).getTime();
                    if (!Number.isFinite(t)) return s;
                    const age = Math.max(0, Math.floor((Date.now() - t) / 86400000));
                    return age > 90 ? s + Math.max(0, Number(v.total_amount || 0) - Number(v.paid_amount || 0)) : s;
                  }, 0)
                  .toFixed(2)
              ),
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

          {finTab === "edit_log" && !canViewAudit && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-5 text-xs text-amber-900">
              Audit Edit Log &amp; Deleted History is restricted for your user profile. Ask your Admin to enable <strong>Edit Log &amp; Deleted History</strong> rights.
            </div>
          )}

          {finTab === "edit_log" && canViewAudit && (() => {
            const norm = auditRows.map((r, i) => {
              const action = String(r.action || "").toUpperCase();
              const ts = r.timestamp || r.created_at || "";
              const actor = r.actorEmail || r.actor_email || "system";
              const vch = r.voucherNumber || r.voucher_number || "";
              const party = r.partyName || r.party_name || "";
              const total = Number(r.totalAmount ?? r.total_amount ?? 0);
              const before = r.before ?? r.before_jsonb ?? null;
              const after = r.after ?? r.after_jsonb ?? null;
              const key = r.id || `${action}-${ts}-${i}`;
              const hash = r.entryHash || r.entry_hash || "";
              return { key, action, ts, actor, vch, party, total, summary: r.summary || "", before, after, hash, resType: r.resourceType || r.resource_type || "" };
            });
            const filtered = norm.filter((r) => {
              if (auditFilter === "CREATED" && !/CREATED|ENDORSED/.test(r.action)) return false;
              if (auditFilter === "ALTERED" && !/ALTERED|UPDATED|CANCELLED|RESTORED|STATUS_CHANGED/.test(r.action)) return false;
              if (auditFilter === "DELETED" && !/DELETED/.test(r.action)) return false;
              if (auditFilter === "USERS" && !/USER_|MEMBER_/.test(r.action)) return false;
              return true;
            });
            return (
              <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-bold text-slate-900">Permanent Edit Log &amp; Deleted History (MCA Rule 11(g))</h3>
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold border ${auditMeta.chainIntact ? "bg-emerald-50 border-emerald-200 text-emerald-800" : "bg-rose-50 border-rose-200 text-rose-800"}`}>
                        {auditMeta.chainIntact ? "SHA-256 Chain Intact" : "Chain Check Alert"}
                      </span>
                      {auditMeta.permanentStorageActive && (
                        <span className="rounded-full px-2 py-0.5 text-[10px] font-bold border bg-indigo-50 border-indigo-200 text-indigo-800">
                          Unlimited Archive Active
                        </span>
                      )}
                    </div>
                    <p className="text-slate-500 mt-0.5">
                      Status: {editLogEnabled ? "ACTIVE" : "Mandatory archive active"} — Every creation, alteration, user-rights change &amp; full deleted voucher snapshot is saved permanently.
                      {" "}Altered: <strong>{auditMeta.alteredCount}</strong> • Deleted History: <strong className="text-rose-700">{auditMeta.deletedCount}</strong>
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setAuditReloadSeq((s) => s + 1)}
                      className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${auditMeta.loading ? "animate-spin" : ""}`} /> Refresh
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        downloadCsv(
                          "permanent-audit-edit-log.csv",
                          ["Timestamp", "Action", "Voucher No", "Party", "Amount", "Actor Email", "Summary", "SHA-256"],
                          filtered.map((r) => [
                            r.ts,
                            r.action,
                            r.vch,
                            r.party,
                            r.total.toFixed(2),
                            r.actor,
                            r.summary,
                            r.hash,
                          ])
                        )
                      }
                      className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white"
                    >
                      <Download className="h-3.5 w-3.5" /> Export CSV
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap gap-1.5">
                    {(
                      [
                        ["ALL", "All"],
                        ["CREATED", "Created / Endorsed"],
                        ["ALTERED", "Altered / Cancelled"],
                        ["DELETED", `Deleted History (${auditMeta.deletedCount})`],
                        ["USERS", "Users & Rights"],
                      ] as const
                    ).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => setAuditFilter(id)}
                        className={`rounded-full border px-3 py-1 text-[11px] font-semibold transition ${
                          auditFilter === id
                            ? id === "DELETED"
                              ? "border-rose-500 bg-rose-600 text-white"
                              : "border-[#4c3cce] bg-[#4c3cce] text-white"
                            : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="relative w-full sm:w-64">
                    <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2" />
                    <input
                      value={auditSearch}
                      onChange={(e) => setAuditSearch(e.target.value)}
                      placeholder="Filter voucher, party, user..."
                      className="w-full rounded-lg border border-slate-300 pl-8 pr-2.5 py-1.5 text-xs focus:outline-none focus:border-[#4c3cce]"
                    />
                  </div>
                </div>

                {auditMeta.error && (
                  <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">{auditMeta.error}</div>
                )}

                <div className="overflow-x-auto border border-slate-200 rounded-xl max-h-[420px]">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] sticky top-0 z-10">
                      <tr>
                        <th className="px-3 py-2">Action</th>
                        <th className="px-3 py-2">Voucher / Ref</th>
                        <th className="px-3 py-2">Party / Summary</th>
                        <th className="px-3 py-2 text-right">Amount ₹</th>
                        <th className="px-3 py-2">Actor (User ID)</th>
                        <th className="px-3 py-2">Timestamp</th>
                        <th className="px-3 py-2 text-right">Snapshot</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {auditMeta.loading && filtered.length === 0 && (
                        <tr>
                          <td colSpan={7} className="px-3 py-6 text-center text-slate-500">Loading permanent audit trail...</td>
                        </tr>
                      )}
                      {!auditMeta.loading && filtered.length === 0 && (
                        <tr>
                          <td colSpan={7} className="px-3 py-6 text-center text-slate-500">
                            No matching audit records found for this filter.
                          </td>
                        </tr>
                      )}
                      {filtered.map((r) => {
                        const isDel = /DELETED/.test(r.action);
                        const isAlt = /ALTERED|UPDATED|CANCELLED/.test(r.action);
                        const isOpen = auditExpandedKey === r.key;
                        const badgeCls = isDel
                          ? "bg-rose-50 border-rose-200 text-rose-800"
                          : isAlt
                            ? "bg-amber-50 border-amber-200 text-amber-900"
                            : /USER_/.test(r.action)
                              ? "bg-sky-50 border-sky-200 text-sky-900"
                              : "bg-emerald-50 border-emerald-200 text-emerald-800";
                        return (
                          <tr key={r.key} className={isDel ? "bg-rose-50/30 hover:bg-rose-50/60" : "hover:bg-slate-50"}>
                            <td className="px-3 py-2 align-top">
                              <span className={`inline-block rounded border px-1.5 py-0.5 text-[10px] font-bold ${badgeCls}`}>
                                {r.action}
                              </span>
                            </td>
                            <td className="px-3 py-2 font-mono font-bold text-[#4c3cce] align-top">{r.vch || r.resType || "—"}</td>
                            <td className="px-3 py-2 align-top max-w-xs">
                              <div className="font-semibold text-slate-900 truncate">{r.party || r.summary || "—"}</div>
                              {r.party && r.summary && (
                                <div className="text-[10.5px] text-slate-500 line-clamp-1">{r.summary}</div>
                              )}
                              {isOpen && (
                                <div className="mt-2 rounded-lg border border-slate-300 bg-slate-950 text-slate-100 p-2.5 text-[10px] font-mono overflow-x-auto max-h-60 space-y-2">
                                  {r.before && (
                                    <div>
                                      <div className="text-rose-300 font-bold uppercase mb-0.5">
                                        {isDel ? "Full Deleted Snapshot (Preserved Forever)" : "Before"}
                                      </div>
                                      <pre className="whitespace-pre-wrap break-words">{JSON.stringify(r.before, null, 2)}</pre>
                                    </div>
                                  )}
                                  {r.after && (
                                    <div>
                                      <div className="text-emerald-300 font-bold uppercase mb-0.5">After</div>
                                      <pre className="whitespace-pre-wrap break-words">{JSON.stringify(r.after, null, 2)}</pre>
                                    </div>
                                  )}
                                  {r.hash && <div className="text-slate-400">SHA-256: {r.hash}</div>}
                                </div>
                              )}
                            </td>
                            <td className="px-3 py-2 text-right font-mono align-top">
                              {r.total > 0 ? `₹${fmt(r.total)}` : "—"}
                            </td>
                            <td className="px-3 py-2 font-mono text-[11px] text-slate-700 align-top">{r.actor}</td>
                            <td className="px-3 py-2 font-mono text-[11px] text-slate-500 align-top whitespace-nowrap">
                              {r.ts ? new Date(r.ts).toLocaleString("en-IN") : "—"}
                            </td>
                            <td className="px-3 py-2 text-right align-top">
                              {(r.before || r.after) ? (
                                <button
                                  type="button"
                                  onClick={() => setAuditExpandedKey(isOpen ? null : r.key)}
                                  className="inline-flex items-center gap-0.5 rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                                >
                                  {isOpen ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                                  {isOpen ? "Hide" : "View"}
                                </button>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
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
                {regTab === "sales" && (
                  <button
                    type="button"
                    onClick={() => {
                      if (typeof window !== "undefined") {
                        window.dispatchEvent(
                          new CustomEvent("erp:open-new-entry", {
                            detail: {
                              voucherType: "SALES",
                              entityId: selectedEntityId && selectedEntityId !== "ALL" ? selectedEntityId : undefined,
                            },
                          })
                        );
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white shadow-xs whitespace-nowrap"
                    title="Create a new Sales Invoice directly from Sales Register"
                  >
                    <Plus className="h-3.5 w-3.5" /> New Sales Invoice
                  </button>
                )}
                {regTab === "purchase" && (
                  <button
                    type="button"
                    onClick={() => {
                      if (typeof window !== "undefined") {
                        window.dispatchEvent(
                          new CustomEvent("erp:open-new-entry", {
                            detail: {
                              voucherType: "PURCHASE",
                              entityId: selectedEntityId && selectedEntityId !== "ALL" ? selectedEntityId : undefined,
                            },
                          })
                        );
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-3 py-1.5 text-xs font-bold text-white shadow-xs whitespace-nowrap"
                    title="Create a new Purchase Bill directly from Purchase Register"
                  >
                    <Plus className="h-3.5 w-3.5" /> New Purchase Bill
                  </button>
                )}
                {regTab === "payment" && (
                  <button
                    type="button"
                    onClick={() => {
                      if (typeof window !== "undefined") {
                        window.dispatchEvent(
                          new CustomEvent("erp:open-new-entry", {
                            detail: {
                              voucherType: "PAYMENT",
                              entityId: selectedEntityId && selectedEntityId !== "ALL" ? selectedEntityId : undefined,
                            },
                          })
                        );
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-rose-600 hover:bg-rose-700 px-3 py-1.5 text-xs font-bold text-white shadow-xs whitespace-nowrap"
                    title="Record a new Bank/Cash Payment directly from Payment Register"
                  >
                    <Plus className="h-3.5 w-3.5" /> New Payment
                  </button>
                )}
                {regTab === "receipt" && (
                  <button
                    type="button"
                    onClick={() => {
                      if (typeof window !== "undefined") {
                        window.dispatchEvent(
                          new CustomEvent("erp:open-new-entry", {
                            detail: {
                              voucherType: "RECEIPT",
                              entityId: selectedEntityId && selectedEntityId !== "ALL" ? selectedEntityId : undefined,
                            },
                          })
                        );
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 px-3 py-1.5 text-xs font-bold text-white shadow-xs whitespace-nowrap"
                    title="Record a new Bank/Cash Receipt directly from Receipt Register"
                  >
                    <Plus className="h-3.5 w-3.5" /> New Receipt
                  </button>
                )}
                {regTab === "journal" && (
                  <button
                    type="button"
                    onClick={() => {
                      if (typeof window !== "undefined") {
                        window.dispatchEvent(
                          new CustomEvent("erp:open-new-entry", {
                            detail: {
                              voucherType: "JOURNAL",
                              entityId: selectedEntityId && selectedEntityId !== "ALL" ? selectedEntityId : undefined,
                            },
                          })
                        );
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-3 py-1.5 text-xs font-bold text-white shadow-xs whitespace-nowrap"
                    title="Create a new Journal Voucher directly from Journal Register"
                  >
                    <Plus className="h-3.5 w-3.5" /> New Journal
                  </button>
                )}
                {regTab === "contra" && (
                  <button
                    type="button"
                    onClick={() => {
                      if (typeof window !== "undefined") {
                        window.dispatchEvent(
                          new CustomEvent("erp:open-new-entry", {
                            detail: { voucherType: "CONTRA" },
                          })
                        );
                      }
                    }}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-3 py-1.5 text-xs font-bold text-white shadow-xs whitespace-nowrap"
                    title="Create Bank-to-Bank or Cash ↔ Bank Contra Transfer within the same company"
                  >
                    ⇄ + New Contra Transfer
                  </button>
                )}
                <input
                  value={regSearch}
                  onChange={(e) => {
                    setRegSearch(e.target.value);
                    setRegPage(1);
                  }}
                  placeholder="Search party, bill, BOE, GSTIN..."
                  className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                />
                {onCreateNote && (regTab === "credit_note" || regTab === "debit_note") && (
                  <button
                    type="button"
                    onClick={() => onCreateNote(regTab === "credit_note" ? "CREDIT_NOTE" : "DEBIT_NOTE")}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white hover:bg-[#3f31b8]"
                  >
                    <Plus className="h-3.5 w-3.5" /> New {regTab === "credit_note" ? "Credit Note" : "Debit Note"}
                  </button>
                )}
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
                {onCreateNote && (regTab === "credit_note" || regTab === "debit_note") && (
                  <button
                    type="button"
                    onClick={() => onCreateNote(regTab === "credit_note" ? "CREDIT_NOTE" : "DEBIT_NOTE")}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white hover:bg-[#3f31b8]"
                  >
                    <Plus className="h-3.5 w-3.5" /> New {regTab === "credit_note" ? "Credit Note" : "Debit Note"}
                  </button>
                )}
                {tenantId && ["all", "purchase", "sales", "credit_note", "debit_note"].includes(regTab) && (
                  <a
                    href={`/api/gst/eway-period-json?tenantId=${encodeURIComponent(tenantId)}${
                      selectedEntityId && selectedEntityId !== "ALL"
                        ? `&entityId=${encodeURIComponent(selectedEntityId)}`
                        : ""
                    }&from=${encodeURIComponent(periodFrom || "")}&to=${encodeURIComponent(periodTo || "")}&scope=${encodeURIComponent(
                      regSubFilter === "IMPORT_BOE"
                        ? "IMPORT"
                        : regTab === "purchase" || regTab === "debit_note"
                          ? "PURCHASE"
                          : regTab === "sales" || regTab === "credit_note"
                            ? "SALES"
                            : "ALL"
                    )}`}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-400 bg-amber-50 hover:bg-amber-100 px-3 py-1.5 font-bold text-amber-950"
                    title="Download period-wise NIC E-Way Bill Bulk Upload JSON (v1.0.0621) with ERP Item Name + BOE Description"
                  >
                    <Download className="h-3.5 w-3.5" /> E-Way JSON
                  </a>
                )}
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
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 pt-1 text-[11px]">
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
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end">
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
                      {entityItems
                        .filter((it, idx) => idx < 150 || it.id === selectedPhysItem?.id)
                        .map((it) => (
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
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2.5 items-end">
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

          {regActionMsg && (
            <div
              className={`rounded-lg border px-3 py-1.5 text-xs flex items-center justify-between ${
                regActionMsg.kind === "err"
                  ? "bg-rose-50 border-rose-200 text-rose-800"
                  : "bg-emerald-50 border-emerald-200 text-emerald-800"
              }`}
            >
              <span>{regActionMsg.text}</span>
              <button type="button" onClick={() => setRegActionMsg(null)} className="font-bold">×</button>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-x-auto">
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
                    <tr><td colSpan={9} className="px-4 py-6 text-center text-slate-400">No entries match this register yet.</td></tr>
                  ) : (
                    regFiltered.map((v) => {
                      const isCancelled = v.status === "CANCELLED" || v.status === "OPTIONAL";
                      return (
                      <tr key={v.id} className={`hover:bg-slate-50 ${isCancelled ? "opacity-60 bg-rose-50/40" : ""}`}>
                        <td className="px-4 py-2.5 font-mono text-slate-600">{formatDateDdMmYy(v.supplier_invoice_date || v.posting_date)}</td>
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
                            {(() => {
                              const icSt = (v as Voucher & { ic_mirror_status?: IcMirrorStatus | null }).ic_mirror_status;
                              if (!icSt) return null;
                              if (icSt.state === "IS_MIRROR") {
                                return (
                                  <span
                                    className="inline-flex items-center gap-0.5 rounded bg-slate-100 border border-slate-300 px-1.5 py-0.2 text-[9px] font-semibold text-slate-700"
                                    title="This entry was auto-mirrored from a sibling subsidiary"
                                  >
                                    <ArrowLeftRight className="h-2.5 w-2.5" /> Mirrored Entry
                                  </span>
                                );
                              }
                              if (icSt.state === "MIRRORED") {
                                return (
                                  <span
                                    className="inline-flex items-center gap-0.5 rounded bg-emerald-100 border border-emerald-300 px-1.5 py-0.2 text-[9px] font-bold text-emerald-800"
                                    title={`Mirrored in ${icSt.targetEntityCode || "subsidiary"}${icSt.mirrorVoucherNumber ? ` as ${icSt.mirrorVoucherNumber}` : ""}`}
                                  >
                                    <CheckCircle2 className="h-2.5 w-2.5" /> Mirrored ✓{icSt.targetEntityCode ? ` → ${icSt.targetEntityCode}` : ""}
                                  </span>
                                );
                              }
                              if (icSt.state === "PENDING_EWB_IRN") {
                                const missingLabel = (icSt.missingDocs || ["EWB/IRN"]).join(" + ");
                                return (
                                  <button
                                    type="button"
                                    onClick={() => setMirrorModalVoucherId(v.id)}
                                    className="inline-flex items-center gap-0.5 rounded bg-amber-50 border border-amber-300 px-1.5 py-0.2 text-[9px] font-bold text-amber-900 hover:bg-amber-100"
                                    title={`Inter-company mirror to ${icSt.targetEntityCode || "subsidiary"} held until ${missingLabel} completed`}
                                  >
                                    <ArrowLeftRight className="h-2.5 w-2.5" /> Mirror Hold ({missingLabel})
                                  </button>
                                );
                              }
                              return canCreateMirror && tenantId ? (
                                <button
                                  type="button"
                                  onClick={() => setMirrorModalVoucherId(v.id)}
                                  className="inline-flex items-center gap-0.5 rounded bg-indigo-600 hover:bg-indigo-700 px-1.5 py-0.2 text-[9px] font-bold text-white shadow-sm"
                                  title={`Pass mirror entry to ${icSt.targetEntityName || icSt.targetEntityCode || "sibling subsidiary"}`}
                                >
                                  <ArrowLeftRight className="h-2.5 w-2.5" /> Pass Mirror → {icSt.targetEntityCode || "Sub"}
                                </button>
                              ) : (
                                <span
                                  className="inline-flex items-center gap-0.5 rounded bg-slate-100 border border-slate-300 px-1.5 py-0.2 text-[9px] font-semibold text-slate-500"
                                  title="Multi-branch create access required to pass inter-company mirror"
                                >
                                  <Lock className="h-2.5 w-2.5" /> Mirror Locked
                                </span>
                              );
                            })()}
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
                            {onEditVoucher && (v.voucher_type === "SALES" || v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE" || v.voucher_type === "JOURNAL" || v.voucher_type === "CREDIT_NOTE" || v.voucher_type === "DEBIT_NOTE") && (
                              <button
                                type="button"
                                onClick={() => onEditVoucher(v)}
                                title="Open in Alter Mode (Edit in Invoice Studio)"
                                className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 hover:bg-amber-100"
                              >
                                Alter
                              </button>
                            )}
                            {tenantId && v.status !== "CANCELLED" && (
                              <button
                                type="button"
                                disabled={regBusyId === v.id}
                                onClick={() => void handleRegisterVoucherAction("cancel", v.id, v.voucher_number)}
                                title="Cancel voucher (sets CANCELLED, keeps serial for GSTR-1 Table 13)"
                                className="rounded border border-orange-300 bg-orange-50 px-1.5 py-0.5 text-[10px] font-semibold text-orange-900 hover:bg-orange-100 disabled:opacity-40"
                              >
                                Cancel
                              </button>
                            )}
                            {tenantId && (
                              <button
                                type="button"
                                disabled={regBusyId === v.id}
                                onClick={() => void handleRegisterVoucherAction("delete", v.id, v.voucher_number)}
                                title="Permanently delete voucher (requires Delete permission)"
                                className="rounded border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-[10px] font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-40"
                              >
                                Del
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
                  const inQty = entityMovements
                    .filter((m) => m.item_id === it.id)
                    .reduce((s, m) => {
                      if (m.movement_type === "INWARD" || m.movement_type === "TRANSFER_IN") return s + Number(m.qty || 0);
                      if (m.movement_type === "PHYSICAL_ADJUST" && Number(m.batch_phys_diff || 0) > 0) return s + Number(m.batch_phys_diff || 0);
                      return s;
                    }, 0);
                  const outQty = entityMovements
                    .filter((m) => m.item_id === it.id)
                    .reduce((s, m) => {
                      if (m.movement_type === "OUTWARD" || m.movement_type === "TRANSFER_OUT") return s + Number(m.qty || 0);
                      if (m.movement_type === "PHYSICAL_ADJUST" && Number(m.batch_phys_diff || 0) < 0) return s + Math.abs(Number(m.batch_phys_diff || 0));
                      return s;
                    }, 0);
                  return (
                    <tr
                      key={it.id}
                      tabIndex={0}
                      onClick={() => setSelectedCostItemId((prev) => (prev === it.id ? null : it.id))}
                      onKeyDown={(e) => { if (e.key === "Enter") setSelectedCostItemId((prev) => (prev === it.id ? null : it.id)); }}
                      className={`hover:bg-indigo-50/60 cursor-pointer ${selectedCostItemId === it.id ? "bg-indigo-50" : ""}`}
                    >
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
          {selectedCostItemId && (() => {
            const it = entityItems.find((x) => x.id === selectedCostItemId);
            if (!it) return null;
            const itemMoves = entityMovements
              .filter((m) => m.item_id === it.id)
              .sort((a, b) => String(a.movement_date || "").localeCompare(String(b.movement_date || "")));
            let run = 0;
            return (
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/30 p-4 space-y-2">
                <div className="flex items-center justify-between">
                  <div className="font-bold text-slate-900 text-xs">
                    Item Movement Ledger — {it.sku} {it.name} ({itemMoves.length} movements)
                  </div>
                  <button
                    type="button"
                    onClick={() => setSelectedCostItemId(null)}
                    className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold"
                  >
                    Close
                  </button>
                </div>
                <div className="overflow-x-auto bg-white rounded-lg border border-slate-200">
                  <table className="w-full text-[11px] font-mono">
                    <thead className="bg-slate-50 text-slate-600 border-b">
                      <tr>
                        <th className="px-2.5 py-1.5 text-left">Date</th>
                        <th className="px-2.5 py-1.5 text-left">Type / Godown</th>
                        <th className="px-2.5 py-1.5 text-right">Inward</th>
                        <th className="px-2.5 py-1.5 text-right">Outward</th>
                        <th className="px-2.5 py-1.5 text-right">Unit Cost ₹</th>
                        <th className="px-2.5 py-1.5 text-right">Running Qty</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {itemMoves.length === 0 ? (
                        <tr><td colSpan={6} className="px-3 py-3 text-center text-slate-400 font-sans">No stock movements recorded for this item in selected period.</td></tr>
                      ) : itemMoves.map((m) => {
                        const rawQ = Number(m.qty || 0);
                        const isPhys = m.movement_type === "PHYSICAL_ADJUST";
                        const physDiff = Number(m.batch_phys_diff || 0);
                        const isIn = isPhys ? physDiff >= 0 : (m.movement_type === "INWARD" || m.movement_type === "TRANSFER_IN");
                        const q = isPhys ? Math.abs(physDiff) : rawQ;
                        run += isIn ? q : -q;
                        return (
                          <tr
                            key={m.id}
                            onClick={() => { if (m.voucher_id) void openVoucherDrilldown(m.voucher_id); }}
                            className={m.voucher_id ? "cursor-pointer hover:bg-indigo-50" : ""}
                          >
                            <td className="px-2.5 py-1">{String(m.movement_date || "").slice(0, 10)}</td>
                            <td className="px-2.5 py-1 font-sans">{m.movement_type} • {m.godown_name || "Main Location"}{isPhys ? ` (Counted: ${rawQ})` : ""}</td>
                            <td className="px-2.5 py-1 text-right text-emerald-700">{isIn && q > 0 ? `${q} ${m.unit_code || it.unit}` : ""}</td>
                            <td className="px-2.5 py-1 text-right text-rose-700">{!isIn && q > 0 ? `${q} ${m.unit_code || it.unit}` : ""}</td>
                            <td className="px-2.5 py-1 text-right">₹{fmt(Number(m.unit_cost || 0))}</td>
                            <td className={`px-2.5 py-1 text-right font-bold ${run < 0 ? "text-rose-700" : ""}`}>{run.toFixed(4)} {it.unit}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
        </div>
      )}
      {/* Voucher Full Drilldown Modal (Journal + Inventory + Bill + Bank Allocations) */}
      {drillVoucher && (
        <div role="dialog" aria-modal="true" aria-label="Voucher Drilldown" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-3xl max-h-[85vh] overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl space-y-4 text-xs">
            <div className="flex items-center justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  {drillVoucher.voucher.voucher_type} — {drillVoucher.voucher.voucher_number}
                </h3>
                <p className="text-slate-500">
                  {formatDateDdMmYy(drillVoucher.voucher.posting_date)} • {drillVoucher.voucher.party_name || "Internal"} • Status:{" "}
                  <strong className="text-slate-800">{drillVoucher.voucher.status}</strong>
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {tenantId && drillVoucher.ic_mirror_status && (() => {
                  const icSt = drillVoucher.ic_mirror_status;
                  if (icSt.state === "IS_MIRROR") {
                    return (
                      <span className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700">
                        <ArrowLeftRight className="h-3.5 w-3.5" /> Mirrored Entry
                      </span>
                    );
                  }
                  if (icSt.state === "MIRRORED") {
                    return (
                      <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-bold text-emerald-800">
                        <CheckCircle2 className="h-3.5 w-3.5" /> Mirrored ✓{icSt.targetEntityCode ? ` → ${icSt.targetEntityCode}` : ""}
                      </span>
                    );
                  }
                  if (icSt.state === "PENDING_EWB_IRN") {
                    return (
                      <button
                        type="button"
                        onClick={() => setMirrorModalVoucherId(drillVoucher.voucher.id)}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 px-2.5 py-1.5 text-[11px] font-bold text-amber-900"
                      >
                        <ArrowLeftRight className="h-3.5 w-3.5" /> Mirror Hold ({(icSt.missingDocs || ["EWB/IRN"]).join(" + ")})
                      </button>
                    );
                  }
                  return canCreateMirror ? (
                    <button
                      type="button"
                      onClick={() => setMirrorModalVoucherId(drillVoucher.voucher.id)}
                      className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 hover:bg-indigo-700 px-2.5 py-1.5 text-[11px] font-bold text-white"
                    >
                      <ArrowLeftRight className="h-3.5 w-3.5" /> Pass Mirror → {icSt.targetEntityCode || "Sub"}
                    </button>
                  ) : (
                    <span className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-100 px-2.5 py-1.5 text-[11px] font-semibold text-slate-500">
                      <Lock className="h-3.5 w-3.5" /> Mirror Locked
                    </span>
                  );
                })()}
                {tenantId && drillVoucher.voucher.status !== "CANCELLED" && (
                  <button
                    type="button"
                    disabled={regBusyId === drillVoucher.voucher.id}
                    onClick={() => void handleRegisterVoucherAction("cancel", drillVoucher.voucher.id, drillVoucher.voucher.voucher_number, true)}
                    className="rounded-lg border border-orange-300 bg-orange-50 px-2.5 py-1.5 font-semibold text-orange-900 hover:bg-orange-100 disabled:opacity-40"
                  >
                    Cancel Entry
                  </button>
                )}
                {tenantId && (
                  <button
                    type="button"
                    disabled={regBusyId === drillVoucher.voucher.id}
                    onClick={() => void handleRegisterVoucherAction("delete", drillVoucher.voucher.id, drillVoucher.voucher.voucher_number, true)}
                    className="rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1.5 font-semibold text-rose-800 hover:bg-rose-100 disabled:opacity-40"
                  >
                    Delete Entry
                  </button>
                )}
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
      <UniversalReportDrilldownModal
        tenantId={tenantId || ""}
        target={drillTarget}
        onClose={() => setDrillTarget(null)}
        onOpenVoucherId={(vid) => {
          if (onOpenVoucherId) onOpenVoucherId(vid);
          else void openVoucherDrilldown(vid);
        }}
        onVoucherMutated={(msg) => {
          setRegActionMsg({ kind: "ok", text: msg });
          setRegRefreshSeq((s) => s + 1);
          if (onCreatedVoucher) onCreatedVoucher();
        }}
      />
      {mirrorModalVoucherId && tenantId && (
        <InterCompanyMirrorModal
          tenantId={tenantId}
          sourceVoucherId={mirrorModalVoucherId}
          mode="manual"
          onClose={() => setMirrorModalVoucherId(null)}
          onMirrored={(_res, msg) => {
            setRegActionMsg({ kind: "ok", text: msg });
            setRegRefreshSeq((s) => s + 1);
            if (drillVoucher && drillVoucher.voucher.id === mirrorModalVoucherId) {
              void openVoucherDrilldown(mirrorModalVoucherId);
            }
            if (onCreatedVoucher) onCreatedVoucher();
          }}
        />
      )}
    </div>
  );
}
