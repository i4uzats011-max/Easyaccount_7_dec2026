"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { csvSafeCell } from "@/lib/csv-safe";
import {
  BookOpen,
  Boxes,
  Building2,
  Calendar,
  ChevronDown,
  ChevronRight,
  Download,
  FileBarChart2,
  Filter,
  Folder,
  FolderOpen,
  Home,
  Layers,
  RefreshCw,
  RotateCcw,
  Save,
  Scale,
  ShieldAlert,
  ShieldCheck,
  Sliders,
  TrendingDown,
  X,
} from "lucide-react";
import type { Entity } from "@/db/schema";
import {
  LAW_DOMAIN_META,
  STATUTORY_KNOWLEDGE_BASE,
  type LawDomainId,
} from "@/lib/statutory-knowledge-base";
import {
  AccountingReportsRenderer,
  DEFAULT_COLUMNAR_CONFIG,
  type ColumnarConfig,
} from "./DisplayReportsAccountingViews";
import { InventoryAndAuditReportsRenderer } from "./DisplayReportsInventoryAndAuditViews";
import {
  ExchangeHubModal,
  StatutoryReportsRenderer,
} from "./DisplayReportsStatutoryAndExchangeViews";
import { VoucherAlterationModal } from "./VoucherAlterationModal";
import { UniversalReportDrilldownModal, type DrilldownTarget } from "./UniversalReportDrilldownModal";
import { QuickReportsHome, type QuickReportMode } from "./QuickReportsHome";
import { downloadTabularReportPdf } from "@/lib/ledger-pdf";
import { formatDateDdMmYy } from "@/lib/date-format";

const QUICK_MODE_IDS = new Set<string>([
  "reports_home",
  "all_ledgers",
  "stock_summary_fast",
  "negative_stock",
  "exceptions_fast",
]);

interface ReportNavEntry {
  id: string;
  label: string;
  category: "ACCOUNTING" | "INVENTORY" | "STATUTORY" | "AUDIT";
  subGroup: string;
  apiMode: string;
  voucherType?: string;
}

const REPORT_MENU: ReportNavEntry[] = [
  // Fast SQL Quick Access (Instant, paginated 50/page)
  { id: "reports_home", label: "Reporting Home (Fast)", category: "ACCOUNTING", subGroup: "Quick Access (Fast)", apiMode: "quick_reports" },
  { id: "all_ledgers", label: "All Ledgers (Fast)", category: "ACCOUNTING", subGroup: "Quick Access (Fast)", apiMode: "quick_reports" },
  { id: "stock_summary_fast", label: "Stock Summary (Fast)", category: "INVENTORY", subGroup: "Quick Access (Fast)", apiMode: "quick_reports" },
  { id: "negative_stock", label: "Negative Stock (Qty < 0)", category: "INVENTORY", subGroup: "Quick Access (Fast)", apiMode: "quick_reports" },
  { id: "exceptions_fast", label: "Exception Report (Fast)", category: "AUDIT", subGroup: "Quick Access (Fast)", apiMode: "quick_reports" },
  // Accounting -> Core Statements
  { id: "trial_balance", label: "Trial Balance", category: "ACCOUNTING", subGroup: "Core Statements", apiMode: "trial_balance" },
  { id: "day_book", label: "Day Book", category: "ACCOUNTING", subGroup: "Core Statements", apiMode: "register_columnar", voucherType: "ALL" },
  { id: "cash_flow", label: "Cash Flow", category: "ACCOUNTING", subGroup: "Core Statements", apiMode: "cash_flow" },
  { id: "funds_flow", label: "Funds Flow", category: "ACCOUNTING", subGroup: "Core Statements", apiMode: "funds_flow" },
  // Accounting -> Account Books
  { id: "account_books", label: "Cash / Bank, Ledger & Group", category: "ACCOUNTING", subGroup: "Account Books", apiMode: "account_books" },
  // Accounting -> Voucher Registers
  { id: "reg_sales", label: "Sales Register", category: "ACCOUNTING", subGroup: "Voucher Registers", apiMode: "register_monthly", voucherType: "SALES" },
  { id: "reg_purchase", label: "Purchase Register", category: "ACCOUNTING", subGroup: "Voucher Registers", apiMode: "register_monthly", voucherType: "PURCHASE" },
  { id: "reg_credit_note", label: "Credit Note Register", category: "ACCOUNTING", subGroup: "Voucher Registers", apiMode: "register_monthly", voucherType: "CREDIT_NOTE" },
  { id: "reg_debit_note", label: "Debit Note Register", category: "ACCOUNTING", subGroup: "Voucher Registers", apiMode: "register_monthly", voucherType: "DEBIT_NOTE" },
  { id: "reg_cash_book", label: "Cash Book", category: "ACCOUNTING", subGroup: "Voucher Registers", apiMode: "register_columnar", voucherType: "CASH_BOOK" },
  { id: "reg_payment", label: "Payment Register", category: "ACCOUNTING", subGroup: "Voucher Registers", apiMode: "register_monthly", voucherType: "PAYMENT" },
  { id: "reg_receipt", label: "Receipt Register", category: "ACCOUNTING", subGroup: "Voucher Registers", apiMode: "register_monthly", voucherType: "RECEIPT" },
  { id: "reg_contra", label: "Contra Register", category: "ACCOUNTING", subGroup: "Voucher Registers", apiMode: "register_monthly", voucherType: "CONTRA" },
  { id: "reg_journal", label: "Journal Register", category: "ACCOUNTING", subGroup: "Voucher Registers", apiMode: "register_monthly", voucherType: "JOURNAL" },
  // Accounting -> Outstandings & Statistics
  { id: "outstandings", label: "Outstandings (Recv / Pay / Group)", category: "ACCOUNTING", subGroup: "Outstandings & Stats", apiMode: "outstandings" },
  { id: "statistics", label: "Statistics (Vouchers & Masters)", category: "ACCOUNTING", subGroup: "Outstandings & Stats", apiMode: "statistics" },
  // Inventory -> Inventory Books
  { id: "stock_items", label: "Stock Items (GST/HSN/LPC)", category: "INVENTORY", subGroup: "Inventory Books", apiMode: "inventory_books" },
  { id: "godown_summary", label: "Godown Summary", category: "INVENTORY", subGroup: "Inventory Books", apiMode: "inventory_books" },
  { id: "stock_group_summary", label: "Stock Group Summary", category: "INVENTORY", subGroup: "Inventory Books", apiMode: "inventory_books" },
  { id: "stock_category_summary", label: "Stock Category Summary", category: "INVENTORY", subGroup: "Inventory Books", apiMode: "inventory_books" },
  // Inventory -> Statements of Inventory
  { id: "stock_query", label: "Stock Query 360°", category: "INVENTORY", subGroup: "Statements of Inventory", apiMode: "inventory_statements" },
  { id: "movement_analysis", label: "Movement Analysis", category: "INVENTORY", subGroup: "Statements of Inventory", apiMode: "inventory_statements" },
  { id: "ageing_analysis", label: "Stock Ageing Analysis", category: "INVENTORY", subGroup: "Statements of Inventory", apiMode: "inventory_statements" },
  { id: "cost_estimation", label: "Cost Estimation", category: "INVENTORY", subGroup: "Statements of Inventory", apiMode: "inventory_statements" },
  // Statutory -> GST Returns & Recon
  { id: "gstr1", label: "GSTR-1 (4A–13 & HSN)", category: "STATUTORY", subGroup: "GST Reports", apiMode: "gst_suite" },
  { id: "gstr3b", label: "GSTR-3B (3.1a–6.1 & ITC)", category: "STATUTORY", subGroup: "GST Reports", apiMode: "gst_suite" },
  { id: "annual_computation", label: "Annual Computation (GSTR-9)", category: "STATUTORY", subGroup: "GST Reports", apiMode: "gst_suite" },
  { id: "gst_recon", label: "GSTR-1 / 2A / 2B & IMS Recon", category: "STATUTORY", subGroup: "GST Reports", apiMode: "gst_suite" },
  { id: "gst_challan_recon", label: "GST Challan Recon (CPIN/CIN)", category: "STATUTORY", subGroup: "GST Reports", apiMode: "gst_suite" },
  { id: "eway_bill", label: "e-Way Bill (Missing / Part B)", category: "STATUTORY", subGroup: "GST Reports", apiMode: "gst_suite" },
  { id: "gst_utilities", label: "GST Utilities (Rate/UQC/GSTIN)", category: "STATUTORY", subGroup: "GST Reports", apiMode: "gst_suite" },
  // Statutory -> MSME Compliance
  { id: "msme_annexure", label: "MSME Form 1 (45d PAN-wise)", category: "STATUTORY", subGroup: "MSME (Sec 43B(h))", apiMode: "msme_suite" },
  { id: "msme_update", label: "Update Party MSME Details", category: "STATUTORY", subGroup: "MSME (Sec 43B(h))", apiMode: "msme_suite" },
  // Exceptions & Audit
  { id: "exceptions", label: "Exception Reports", category: "AUDIT", subGroup: "Audit & Verification", apiMode: "exceptions" },
  { id: "data_analysis", label: "Data Analysis (15 Checks)", category: "AUDIT", subGroup: "Audit & Verification", apiMode: "data_analysis" },
  { id: "voucher_verification", label: "Voucher Verification", category: "AUDIT", subGroup: "Audit & Verification", apiMode: "voucher_verification" },
];

export function DisplayMoreReportsPanel({
  tenantId,
  entities,
  selectedEntityId,
  initialReportId,
  periodFrom,
  periodTo,
  onChangePeriod,
  onOpenPeriodPicker,
  periodApplySeq,
  periodAllDatesSignal,
  embeddedInMainTree = false,
  onNavigateTab,
  onOpenInStudio,
  onMakeEntryFromLedger,
  onOpenSubCoReco,
  onVoucherChanged,
}: {
  tenantId: string;
  entities: Entity[];
  selectedEntityId?: string;
  initialReportId?: string;
  periodFrom?: string;
  periodTo?: string;
  onChangePeriod?: (from: string, to: string, allDates?: boolean) => void;
  onOpenPeriodPicker?: () => void;
  periodApplySeq?: number;
  periodAllDatesSignal?: boolean;
  embeddedInMainTree?: boolean;
  onNavigateTab?: (tab: "master_ledger" | "bank" | "gst" | "statutory" | "entities") => void;
  onOpenInStudio?: (voucherId: string) => void;
  onMakeEntryFromLedger?: (opts: { voucherType: string; entityId?: string; entityCode?: string; ledgerId?: string; ledgerName?: string; narration?: string }) => void;
  onOpenSubCoReco?: () => void;
  onVoucherChanged?: (msg: string) => void;
}) {
  const handleUnifiedOpenVoucher = (vid: string, mode?: "view" | "alter") => {
    if (mode === "alter" && onOpenInStudio) {
      setOpenVoucherId(null);
      onOpenInStudio(vid);
      return;
    }
    setOpenVoucherMode(mode === "alter" ? "alter" : "view");
    setOpenVoucherId(vid);
  };
  const [activeId, setActiveId] = useState<string>(initialReportId || "reports_home");
  const [drillTarget, setDrillTarget] = useState<DrilldownTarget | null>(null);
  const [apiModeOverride, setApiModeOverride] = useState<string | null>(null);
  const [voucherTypeOverride, setVoucherTypeOverride] = useState<string | null>(null);
  const [localFromDate, setLocalFromDate] = useState(() => {
    const now = new Date(Date.now() + 330 * 60_000);
    const sy = now.getUTCMonth() >= 3 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
    return `${sy}-04-01`;
  });
  const [localToDate, setLocalToDate] = useState(() => {
    const now = new Date(Date.now() + 330 * 60_000);
    const sy = now.getUTCMonth() >= 3 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
    return `${sy + 1}-03-31`;
  });
  const [todayIst] = useState(() => new Date(Date.now() + 330 * 60_000));
  const fromDate = periodFrom ?? localFromDate;
  const toDate = periodTo ?? localToDate;
  const setFromDate = (next: string) => {
    setLocalFromDate(next);
    onChangePeriod?.(next, toDate);
  };
  const setToDate = (next: string) => {
    setLocalToDate(next);
    onChangePeriod?.(fromDate, next);
  };
  const applyPeriodRange = (nextFrom: string, nextTo: string) => {
    setLocalFromDate(nextFrom);
    setLocalToDate(nextTo);
    onChangePeriod?.(nextFrom, nextTo);
  };
  const [search, setSearch] = useState("");
  const [liveRegHits, setLiveRegHits] = useState<Array<{
    id: string;
    voucher_number: string;
    voucher_type: string;
    posting_date: string;
    party_name: string;
    party_gstin?: string;
    supplier_invoice_no?: string;
    bill_of_entry_no?: string;
    eway_bill_no?: string;
    total_amount: string | number;
    status: string;
  }>>([]);
  const [liveRegSearching, setLiveRegSearching] = useState(false);
  const [entityScopeIds, setEntityScopeIds] = useState<string[]>(
    selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : []
  );
  // Mirror main-page selected company automatically instead of defaulting to All Consolidated
  useEffect(() => {
    const next = selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [];
    const t = setTimeout(() => {
      setEntityScopeIds((prev) => {
        if (prev.length === next.length && prev.every((id, i) => id === next[i])) return prev;
        return next;
      });
    }, 0);
    return () => clearTimeout(t);
  }, [selectedEntityId]);
  const [ledgerWise, setLedgerWise] = useState(false);
  const [showMonthly, setShowMonthly] = useState(false);
  const [columnarEnabled, setColumnarEnabled] = useState(false);
  const [columnarConfig, setColumnarConfig] = useState<ColumnarConfig>(DEFAULT_COLUMNAR_CONFIG);
  const [includeOptional, setIncludeOptional] = useState(false);
  const [hideValue, setHideValue] = useState(false);
  const [valuationMethod, setValuationMethod] = useState("AVG_COST");
  const [hiddenKeys, setHiddenKeys] = useState<Set<string>>(new Set());
  const [selectedGroupName] = useState("");
  const [selectedLedgerId] = useState("");
  const [selectedLedgerName] = useState("");
  const [selectedStockItemId, setSelectedStockItemId] = useState("");
  const [selectedStockItemName, setSelectedStockItemName] = useState("");
  const [outstandingsMode, setOutstandingsMode] = useState<"RECEIVABLE" | "PAYABLE" | "DEBTORS_GROUP" | "CREDITORS_GROUP" | "LEDGER">("RECEIVABLE");
  const [showCompanyPicker, setShowCompanyPicker] = useState(false);
  const [showExchangeModal, setShowExchangeModal] = useState(false);
  const [showLawDrawer, setShowLawDrawer] = useState(false);
  const [showF12Config, setShowF12Config] = useState(false);
  const [printStamp, setPrintStamp] = useState("");

  useEffect(() => {
    if (!showF12Config && !showLawDrawer) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (showF12Config) setShowF12Config(false);
        else setShowLawDrawer(false);
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [showF12Config, showLawDrawer]);

  const [lawDomainFilter, setLawDomainFilter] = useState<"ALL" | LawDomainId>("ALL");
  const [lawSearch, setLawSearch] = useState("");
  const [menuSearch, setMenuSearch] = useState("");
  const [openCategories, setOpenCategories] = useState<Set<string>>(
    () => new Set(["ACCOUNTING", "INVENTORY", "STATUTORY", "AUDIT"])
  );
  const [openSubGroups, setOpenSubGroups] = useState<Set<string>>(
    () => new Set(["Core Statements", "Account Books", "Voucher Registers", "Outstandings & Stats", "Inventory Books", "Statements of Inventory", "GST Reports", "MSME (Sec 43B(h))", "Audit & Verification"])
  );
  const [openVoucherId, setOpenVoucherId] = useState<string | null>(null);
  const [openVoucherMode, setOpenVoucherMode] = useState<"view" | "alter">("view");

  useEffect(() => {
    if (showF12Config || showLawDrawer || showExchangeModal || drillTarget || openVoucherId) return;
    if (activeId === "reports_home") return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      const tag = (document.activeElement?.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      e.preventDefault();
      e.stopImmediatePropagation();
      setActiveId("reports_home");
      setApiModeOverride(null);
      setVoucherTypeOverride(null);
    };
    window.addEventListener("keydown", onEsc, { capture: true });
    return () => window.removeEventListener("keydown", onEsc, { capture: true });
  }, [activeId, showF12Config, showLawDrawer, showExchangeModal, drillTarget, openVoucherId]);
  const isRegisterView = activeId === "day_book" || activeId.startsWith("reg_");
  const registerVoucherTypeMap: Record<string, string> = {
    reg_sales: "SALES",
    reg_purchase: "PURCHASE",
    reg_credit_note: "CREDIT_NOTE",
    reg_debit_note: "DEBIT_NOTE",
    reg_journal: "JOURNAL",
    reg_payment: "PAYMENT",
    reg_receipt: "RECEIPT",
    reg_contra: "CONTRA",
    reg_cash_book: "",
    day_book: "",
  };
  const activeRegVType = registerVoucherTypeMap[activeId] ?? "";

  useEffect(() => {
    const q = search.trim();
    if (!isRegisterView || q.length < 2 || !tenantId) {
      return;
    }
    let cancelled = false;
    const t = window.setTimeout(() => {
      setLiveRegSearching(true);
      const qs = new URLSearchParams({
        tenantId,
        search: q,
        limit: "5000",
      });
      if (activeRegVType) qs.set("voucherType", activeRegVType);
      if (entityScopeIds.length === 1) qs.set("entityId", entityScopeIds[0]);
      if (fromDate) qs.set("from", fromDate);
      if (toDate) qs.set("to", toDate);
      fetch(`/api/accounting/vouchers?${qs.toString()}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((json) => {
          if (cancelled) return;
          setLiveRegHits(Array.isArray(json?.rows) ? json.rows : Array.isArray(json?.vouchers) ? json.vouchers : []);
          setLiveRegSearching(false);
        })
        .catch(() => {
          if (!cancelled) {
            setLiveRegHits([]);
            setLiveRegSearching(false);
          }
        });
    }, 280);
    return () => {
      cancelled = true;
      window.clearTimeout(t);
    };
  }, [search, isRegisterView, tenantId, activeRegVType, entityScopeIds, fromDate, toDate]);

  useEffect(() => {
    if (!initialReportId) return;
    const target = REPORT_MENU.find((m) => m.id === initialReportId);
    if (!target) return;
    const t = setTimeout(() => {
      setActiveId(target.id);
      setApiModeOverride(null);
      setVoucherTypeOverride(null);
      setOpenCategories((prev) => {
        const next = new Set(prev);
        next.add(target.category);
        return next;
      });
      setOpenSubGroups((prev) => {
        const next = new Set(prev);
        next.add(target.subGroup);
        return next;
      });
    }, 0);
    return () => clearTimeout(t);
  }, [initialReportId]);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<Record<string, unknown>>({});
  const [refreshTick, setRefreshTick] = useState(0);

  const activeEntry = useMemo(
    () => REPORT_MENU.find((m) => m.id === activeId) ?? REPORT_MENU[0],
    [activeId]
  );
  const resolvedQuickMode: QuickReportMode | null =
    activeId === "exceptions"
      ? "exceptions_fast"
      : QUICK_MODE_IDS.has(activeId)
        ? (activeId as QuickReportMode)
        : null;
  const effectiveApiMode = apiModeOverride || activeEntry.apiMode;
  const effectiveVoucherType = voucherTypeOverride || activeEntry.voucherType || "ALL";
  const effectiveSubView =
    apiModeOverride === "register_columnar" || activeEntry.id === "reg_cash_book"
      ? "register_columnar"
      : activeEntry.id.startsWith("reg_")
        ? "register_monthly"
        : activeEntry.id;
  // Filter Cash/Bank, Account Groups & Ledgers purely client-side (0ms, zero DB spam while typing)
  const serverSearch = effectiveApiMode === "account_books" ? "" : search.trim();

  const fetchReport = useCallback(async (signal?: AbortSignal) => {
    if (!tenantId) return;
    if (resolvedQuickMode || effectiveApiMode === "quick_reports") {
      setLoading(false);
      setError(null);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        tenantId,
        mode: effectiveApiMode,
        from: fromDate,
        to: toDate,
        voucherType: effectiveVoucherType,
        valuationMethod,
        includeOptional: String(includeOptional),
      });
      if (entityScopeIds.length > 0) qs.set("entityIds", entityScopeIds.join(","));
      if (serverSearch) qs.set("search", serverSearch);
      if (selectedGroupName) qs.set("groupName", selectedGroupName);
      if (selectedLedgerId) qs.set("ledgerId", selectedLedgerId);
      if (selectedLedgerName) qs.set("ledgerName", selectedLedgerName);
      if (selectedStockItemId) qs.set("stockItemId", selectedStockItemId);
      if (selectedStockItemName) qs.set("stockItemName", selectedStockItemName);
      const res = await fetch(`/api/accounting/display-reports?${qs.toString()}`, { cache: "no-store", signal });
      const rawText = await res.text();
      if (signal?.aborted) return;
      let json: Record<string, unknown>;
      try {
        json = JSON.parse(rawText) as Record<string, unknown>;
      } catch {
        throw new Error(
          res.status === 502 || res.status === 504
            ? `Server busy / restarted while computing large report (HTTP ${res.status}). Click Retry.`
            : `HTTP ${res.status}: Non-JSON response from report engine.`
        );
      }
      if (!res.ok) throw new Error(String(json.error || "Failed to load report"));
      setData(json);
    } catch (err) {
      if (signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
      setError(err instanceof Error ? err.message : "Report fetch failed");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [
    tenantId,
    resolvedQuickMode,
    effectiveApiMode,
    effectiveVoucherType,
    fromDate,
    toDate,
    entityScopeIds,
    serverSearch,
    valuationMethod,
    includeOptional,
    selectedGroupName,
    selectedLedgerId,
    selectedLedgerName,
    selectedStockItemId,
    selectedStockItemName,
  ]);

  useEffect(() => {
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      void fetchReport(ctrl.signal);
    }, 300);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [fetchReport, refreshTick]);

  function selectReport(entry: ReportNavEntry) {
    setActiveId(entry.id);
    setApiModeOverride(null);
    setVoucherTypeOverride(null);
    setHiddenKeys(new Set());
    if (entry.id.startsWith("reg_")) {
      setColumnarEnabled(false);
    }
  }

  function handleSaveView() {
    try {
      const saved = {
        activeId,
        fromDate,
        toDate,
        ledgerWise,
        showMonthly,
        columnarConfig,
        valuationMethod,
      };
      localStorage.setItem(`finledger_saved_view_${tenantId}_${activeId}`, JSON.stringify(saved));
      setStatusMsg(`Saved view for "${activeEntry.label}".`);
    } catch {
      setStatusMsg("Unable to persist view in browser storage.");
    }
  }

  function handleDownloadPdf() {
    const coEnt = entityScopeIds.length === 1 ? entities.find((e) => e.id === entityScopeIds[0]) : undefined;
    const coName = coEnt?.name || "All Consolidated Companies";
    const firstArray = Object.values(data).find(
      (v): v is Array<Record<string, unknown>> =>
        Array.isArray(v) && v.length > 0 && typeof v[0] === "object" && v[0] !== null
    );
    if (firstArray && firstArray.length > 0) {
      const headers = Array.from(new Set(firstArray.flatMap((r) => Object.keys(r)))).filter(
        (k) => !/^(id|voucher_?id|entity_?id|tenant_?id|account_?id)$/i.test(k)
      ).slice(0, 10);
      if (headers.length > 0) {
        downloadTabularReportPdf({
          companyName: coName,
          gstin: coEnt?.gstin || null,
          reportTitle: activeEntry.label,
          periodLabel: `${formatDateDdMmYy(fromDate)} to ${formatDateDdMmYy(toDate)}`,
          headers: headers.map((h) => h.replace(/_/g, " ").toUpperCase()),
          rows: firstArray.map((r) =>
            headers.map((h) => {
              const val = r[h];
              if (typeof val === "number") return val;
              if (val === null || val === undefined) return "";
              return typeof val === "object" ? JSON.stringify(val) : String(val);
            })
          ),
        });
        setStatusMsg(`Downloaded A4 PDF for "${activeEntry.label}" (${firstArray.length} rows).`);
        return;
      }
    }
    if (typeof window === "undefined") return;
    const prev = document.title;
    document.title = `${coName} - ${activeEntry.label} (${formatDateDdMmYy(fromDate)} to ${formatDateDdMmYy(toDate)})`;
    setPrintStamp(new Date().toLocaleString("en-IN"));
    window.print();
    setTimeout(() => { document.title = prev; }, 400);
  }

  function handleExportCsv() {
    const firstArray = Object.values(data).find(
      (v): v is Array<Record<string, unknown>> =>
        Array.isArray(v) && v.length > 0 && typeof v[0] === "object" && v[0] !== null
    );
    if (!firstArray) {
      setStatusMsg("No tabular rows to export as Excel CSV (use Export JSON instead).");
      return;
    }
    const headers = Array.from(new Set(firstArray.flatMap((r) => Object.keys(r))));
    const csv =
      "\uFEFF" +
      [headers.map(csvSafeCell).join(","), ...firstArray.map((r) => headers.map((h) => csvSafeCell(r[h])).join(","))].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `EasyAccount_${activeEntry.id}_${fromDate}_to_${toDate}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatusMsg(`Exported Excel CSV for "${activeEntry.label}" (${formatDateDdMmYy(fromDate)} to ${formatDateDdMmYy(toDate)}).`);
  }

  function handleExportJson() {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `EasyAccount_${activeEntry.id}_${fromDate}_to_${toDate}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatusMsg(`Exported "${activeEntry.label}" JSON.`);
  }

  function handleExportTallyXml(includeMasters = true) {
    const qs = new URLSearchParams({
      tenantId,
      from: fromDate,
      to: toDate,
      includeMasters: String(includeMasters),
    });
    if (entityScopeIds.length === 1) qs.set("entityId", entityScopeIds[0]);
    if (effectiveVoucherType && effectiveVoucherType !== "ALL") qs.set("voucherType", effectiveVoucherType);
    window.open(`/api/accounting/xml-export?${qs.toString()}`, "_blank");
    setStatusMsg(`Downloading Tally-compatible XML (${effectiveVoucherType}, ${formatDateDdMmYy(fromDate)} → ${formatDateDdMmYy(toDate)}).`);
  }

  const categories: Array<{ key: ReportNavEntry["category"]; label: string; icon: typeof BookOpen }> = [
    { key: "ACCOUNTING", label: "Accounting", icon: BookOpen },
    { key: "INVENTORY", label: "Inventory", icon: Layers },
    { key: "STATUTORY", label: "Statutory (GST & MSME)", icon: ShieldCheck },
    { key: "AUDIT", label: "Exceptions & Audit", icon: ShieldAlert },
  ];

  const isInventoryOrAudit = activeEntry.category === "INVENTORY" || activeEntry.category === "AUDIT";
  const isStatutory = activeEntry.category === "STATUTORY";

  return (
    <div className="bg-white border border-slate-200 rounded-2xl shadow-sm overflow-hidden flex flex-col w-full max-w-full min-w-0">
      {/* Top Native EasyAccount Command Ribbon */}
      <div className="px-4 py-3 bg-[#1c1f2e] text-white flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2.5">
          <FileBarChart2 className="h-5 w-5 text-indigo-300" />
          <div>
            <h2 className="text-sm font-bold leading-tight">{activeEntry.label}</h2>
            <div className="text-[10px] text-slate-300 font-mono">
              {activeEntry.subGroup} • Period: {formatDateDdMmYy(fromDate)} → {formatDateDdMmYy(toDate)} • Scope:{" "}
              {entityScopeIds.length === 0
                ? `All ${entities.length} Company(ies)`
                : entityScopeIds.length === 1
                  ? (() => {
                      const match = entities.find((e) => e.id === entityScopeIds[0]);
                      return match ? `[${match.company_code}] ${match.name}` : "1 Selected";
                    })()
                  : `${entityScopeIds.length} Selected`}
            </div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {onOpenPeriodPicker && (
            <button
              type="button"
              onClick={onOpenPeriodPicker}
              className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-2 py-1 text-[11px] font-bold text-white border border-indigo-400"
              title='Change Period (F2) — e.g. type "AP 21" for 01-04-21 to 30-04-21'
            >
              <kbd className="rounded bg-white/20 px-1 text-[9.5px] font-mono">F2</kbd>
              <span>Period</span>
            </button>
          )}
          <div className="flex items-center gap-1 rounded-lg bg-slate-800 px-2 py-1 border border-slate-700">
            <Calendar className="h-3 w-3 text-indigo-300" />
            <input type="date" value={fromDate} onChange={(e) => { if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) setFromDate(e.target.value); }} className="bg-transparent text-[11px] font-mono text-white outline-none" title="From Date" />
            <span className="text-slate-400">–</span>
            <input type="date" value={toDate} onChange={(e) => { if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) setToDate(e.target.value); }} className="bg-transparent text-[11px] font-mono text-white outline-none" title="To Date" />
          </div>
          <button
            type="button"
            onClick={() => setShowCompanyPicker((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-800 hover:bg-slate-700 px-2.5 py-1.5 font-semibold"
          >
            <Building2 className="h-3.5 w-3.5" /> Company
          </button>
          {(isStatutory || activeEntry.category === "AUDIT") && (
            <>
              <button
                type="button"
                onClick={() => setShowLawDrawer(true)}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 hover:bg-emerald-600 px-2.5 py-1.5 font-semibold"
              >
                <Scale className="h-3.5 w-3.5" /> Laws
              </button>
              <button
                type="button"
                onClick={() => setShowExchangeModal(true)}
                className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-2.5 py-1.5 font-semibold"
              >
                <ShieldCheck className="h-3.5 w-3.5" /> GST Exchange
              </button>
            </>
          )}
          <button
            type="button"
            onClick={() => setRefreshTick((n) => n + 1)}
            className="inline-flex items-center gap-1 rounded-lg bg-slate-800 hover:bg-slate-700 px-2.5 py-1.5"
            title="Refresh Report"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
        </div>
      </div>

      {showCompanyPicker && (
        <div className="px-4 py-2.5 bg-indigo-50 border-b border-indigo-200 flex flex-wrap items-center gap-2 text-xs">
          <span className="font-bold text-slate-800">Per-Company / Subsidiary Scope:</span>
          <button
            type="button"
            onClick={() => setEntityScopeIds([])}
            className={`rounded px-2 py-0.5 border font-semibold ${entityScopeIds.length === 0 ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white border-slate-300"}`}
          >
            All Consolidated ({entities.length})
          </button>
          {entities.map((ent) => {
            const active = entityScopeIds.includes(ent.id);
            return (
              <button
                key={ent.id}
                type="button"
                onClick={() =>
                  setEntityScopeIds((prev) =>
                    prev.includes(ent.id) ? prev.filter((x) => x !== ent.id) : [...prev, ent.id]
                  )
                }
                className={`rounded px-2 py-0.5 border font-semibold ${active ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white border-slate-300"}`}
              >
                [{ent.company_code}] {ent.name} <span className="text-[9px] opacity-75">({ent.entity_role})</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Fast SQL Quick Reports Strip — Always 1-Click Accessible */}
      <div className="px-4 py-2 bg-gradient-to-r from-indigo-50 via-white to-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-1.5 text-[11px]">
        <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 mr-1">Quick View:</span>
        {(
          [
            { id: "reports_home", label: "Home", icon: Home, activeCls: "bg-[#1c1f2e] text-white border-[#1c1f2e]" },
            { id: "all_ledgers", label: "All Ledgers", icon: BookOpen, activeCls: "bg-[#4c3cce] text-white border-[#4c3cce]" },
            { id: "stock_summary_fast", label: "Stock Summary", icon: Boxes, activeCls: "bg-emerald-600 text-white border-emerald-600" },
            { id: "negative_stock", label: "Negative Stock", icon: TrendingDown, activeCls: "bg-rose-600 text-white border-rose-600" },
            { id: "exceptions_fast", label: "Exception Report", icon: ShieldAlert, activeCls: "bg-amber-600 text-white border-amber-600" },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const isAct = resolvedQuickMode === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setActiveId(tab.id);
                setApiModeOverride(null);
                setVoucherTypeOverride(null);
              }}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1 font-bold transition ${
                isAct
                  ? `${tab.activeCls} shadow-sm`
                  : "bg-white text-slate-700 border-slate-300 hover:border-indigo-400 hover:bg-indigo-50/50"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {tab.label}
            </button>
          );
        })}
        {!resolvedQuickMode && (
          <button
            type="button"
            onClick={() => {
              setActiveId("reports_home");
              setApiModeOverride(null);
              setVoucherTypeOverride(null);
            }}
            className="ml-auto text-[10px] font-semibold text-[#4c3cce] hover:underline"
          >
            ← Back to Fast Home
          </button>
        )}
      </div>

      {/* Dynamic Period Quick Selector Bar */}
      <div className="px-4 py-1.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-1.5 text-[10px]">
        <span className="font-bold text-slate-600 mr-1">Period:</span>
        {(() => {
          const yr = todayIst.getUTCFullYear();
          const mo = todayIst.getUTCMonth() + 1;
          const fyStart = mo >= 4 ? yr : yr - 1;
          const pad = (n: number) => String(n).padStart(2, "0");
          const lastDay = (y: number, m: number) => pad(new Date(Date.UTC(y, m, 0)).getUTCDate());
          const prevMoY = mo === 1 ? yr - 1 : yr;
          const prevMo = mo === 1 ? 12 : mo - 1;
          const presets = [
            { label: "Today", f: `${yr}-${pad(mo)}-${pad(todayIst.getUTCDate())}`, t: `${yr}-${pad(mo)}-${pad(todayIst.getUTCDate())}` },
            { label: "This Month", f: `${yr}-${pad(mo)}-01`, t: `${yr}-${pad(mo)}-${lastDay(yr, mo)}` },
            { label: "Last Month", f: `${prevMoY}-${pad(prevMo)}-01`, t: `${prevMoY}-${pad(prevMo)}-${lastDay(prevMoY, prevMo)}` },
            { label: "Q1 (Apr–Jun)", f: `${fyStart}-04-01`, t: `${fyStart}-06-30` },
            { label: "Q2 (Jul–Sep)", f: `${fyStart}-07-01`, t: `${fyStart}-09-30` },
            { label: "Q3 (Oct–Dec)", f: `${fyStart}-10-01`, t: `${fyStart}-12-31` },
            { label: "Q4 (Jan–Mar)", f: `${fyStart + 1}-01-01`, t: `${fyStart + 1}-03-31` },
            { label: `FY ${fyStart}-${String(fyStart + 1).slice(-2)}`, f: `${fyStart}-04-01`, t: `${fyStart + 1}-03-31` },
            { label: `FY ${fyStart - 1}-${String(fyStart).slice(-2)}`, f: `${fyStart - 1}-04-01`, t: `${fyStart}-03-31` },
            { label: "All Years", f: "2017-07-01", t: `${fyStart + 2}-03-31` },
          ];
          return presets.map((p) => {
            const activePreset = fromDate === p.f && toDate === p.t;
            return (
              <button
                key={p.label}
                type="button"
                onClick={() => applyPeriodRange(p.f, p.t)}
                className={`rounded border px-2 py-0.5 font-semibold transition ${
                  activePreset
                    ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                    : "border-slate-300 bg-white hover:bg-indigo-50 hover:border-indigo-300 text-slate-700"
                }`}
              >
                {p.label}
              </button>
            );
          });
        })()}
      </div>

      {statusMsg && (
        <div
          className={`mx-4 mt-2 rounded-lg border px-3 py-1.5 text-xs flex justify-between ${
            /fail|error|could not|unable/i.test(statusMsg)
              ? "bg-rose-50 border-rose-200 text-rose-800"
              : "bg-emerald-50 border-emerald-200 text-emerald-800"
          }`}
        >
          <span>{statusMsg}</span>
          <button type="button" onClick={() => setStatusMsg(null)} className="font-bold">×</button>
        </div>
      )}
      {error && (
        <div className="mx-4 mt-2 rounded-lg bg-rose-50 border border-rose-200 px-3 py-1.5 text-xs text-rose-800">
          {error}
        </div>
      )}

      {/* Clean Full-Width Report Stage (No awkward permanent right rail; no duplicate sidebar when embedded in main tree) */}
      <div className={embeddedInMainTree ? "w-full max-w-full min-w-0 min-h-[540px]" : "grid grid-cols-1 lg:grid-cols-[215px_minmax(0,1fr)] min-h-[580px] w-full max-w-full min-w-0"}>
        {/* Optional Inner Collapsible Report Tree (hidden when embedded in main navigation tree) */}
        {!embeddedInMainTree && (
        <aside className="min-w-0 border-r border-slate-200 bg-slate-50/80 p-2 space-y-2 overflow-y-auto max-h-[780px]">
          <div className="space-y-1.5 pb-1.5 border-b border-slate-200">
            <input
              value={menuSearch}
              onChange={(e) => setMenuSearch(e.target.value)}
              placeholder="Search 33 reports..."
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px]"
            />
            <div className="flex items-center justify-between text-[10px] font-semibold text-[#4c3cce] px-0.5">
              <button
                type="button"
                onClick={() => {
                  setOpenCategories(new Set(["ACCOUNTING", "INVENTORY", "STATUTORY", "AUDIT"]));
                  setOpenSubGroups(new Set(REPORT_MENU.map((m) => m.subGroup)));
                }}
                className="hover:underline"
              >
                Expand All
              </button>
              <button
                type="button"
                onClick={() => {
                  setOpenCategories(new Set([activeEntry.category]));
                  setOpenSubGroups(new Set([activeEntry.subGroup]));
                }}
                className="hover:underline"
              >
                Focus Active
              </button>
              <button
                type="button"
                onClick={() => setOpenSubGroups(new Set())}
                className="hover:underline text-slate-500"
              >
                Collapse
              </button>
            </div>
          </div>

          {onNavigateTab && (
            <div className="rounded-lg border border-indigo-200/80 bg-indigo-50/50 p-2 space-y-1">
              <div className="text-[9px] font-bold uppercase tracking-wider text-[#4c3cce]">
                Core Books &amp; Recon Shortcuts
              </div>
              {[
                { label: "Balance Sheet & P&L A/c", tab: "master_ledger" as const },
                { label: "Bank Reconciliation (BRS)", tab: "bank" as const },
                { label: "GST Return Filing & 2B/IMS", tab: "gst" as const },
                { label: "Income Tax / 3CD / TDS", tab: "statutory" as const },
                { label: "Entities / Multi-GSTIN / XML", tab: "entities" as const },
              ].map((lnk) => (
                <button
                  key={lnk.tab}
                  type="button"
                  onClick={() => onNavigateTab(lnk.tab)}
                  className="w-full text-left px-2 py-1 rounded text-[11px] font-semibold text-slate-800 bg-white border border-slate-200 hover:border-indigo-300 hover:text-[#4c3cce]"
                >
                  ↗ {lnk.label}
                </button>
              ))}
            </div>
          )}

          {categories.map((cat) => {
            const Icon = cat.icon;
            const q = menuSearch.trim().toLowerCase();
            const entries = REPORT_MENU.filter(
              (m) =>
                m.category === cat.key &&
                (!q || m.label.toLowerCase().includes(q) || m.subGroup.toLowerCase().includes(q))
            );
            if (entries.length === 0) return null;
            const isCatOpen = Boolean(q) || openCategories.has(cat.key);
            const subGroups = Array.from(new Set(entries.map((e) => e.subGroup)));
            return (
              <div key={cat.key} className="rounded-lg border border-slate-200/80 bg-white overflow-hidden">
                <button
                  type="button"
                  onClick={() =>
                    setOpenCategories((prev) => {
                      const next = new Set(prev);
                      if (next.has(cat.key)) next.delete(cat.key);
                      else next.add(cat.key);
                      return next;
                    })
                  }
                  className="w-full px-2 py-1.5 bg-slate-100/80 hover:bg-indigo-50/70 flex items-center justify-between text-[10px] font-bold uppercase tracking-wider text-slate-700"
                >
                  <span className="flex items-center gap-1.5">
                    {isCatOpen ? <ChevronDown className="h-3 w-3 text-[#4c3cce]" /> : <ChevronRight className="h-3 w-3 text-slate-400" />}
                    <Icon className="h-3 w-3 text-[#4c3cce]" />
                    {cat.label}
                  </span>
                  <span className="rounded bg-white border border-slate-200 px-1 text-[9px] font-mono text-slate-500">
                    {entries.length}
                  </span>
                </button>
                {isCatOpen && (
                  <div className="p-1.5 space-y-1">
                    {subGroups.map((sg) => {
                      const sgEntries = entries.filter((e) => e.subGroup === sg);
                      const isSgOpen = Boolean(q) || openSubGroups.has(sg);
                      return (
                        <div key={sg} className="space-y-0.5">
                          <button
                            type="button"
                            onClick={() =>
                              setOpenSubGroups((prev) => {
                                const next = new Set(prev);
                                if (next.has(sg)) next.delete(sg);
                                else next.add(sg);
                                return next;
                              })
                            }
                            className="w-full flex items-center justify-between px-1.5 py-1 rounded text-[10px] font-bold text-slate-600 hover:bg-slate-50"
                          >
                            <span className="flex items-center gap-1">
                              {isSgOpen ? (
                                <FolderOpen className="h-3 w-3 text-amber-500" />
                              ) : (
                                <Folder className="h-3 w-3 text-slate-400" />
                              )}
                              {sg}
                            </span>
                            <span className="text-[9px] font-mono text-slate-400">{sgEntries.length}</span>
                          </button>
                          {isSgOpen && (
                            <div className="pl-3 ml-2 border-l border-indigo-100 space-y-0.5">
                              {sgEntries.map((entry) => (
                                <button
                                  key={entry.id}
                                  type="button"
                                  onClick={() => selectReport(entry)}
                                  className={`w-full text-left px-2 py-1 rounded-md text-[11px] font-medium transition ${
                                    activeId === entry.id
                                      ? "bg-[#4c3cce] text-white font-semibold shadow-sm"
                                      : "text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
                                  }`}
                                >
                                  {entry.label}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </aside>
        )}

        {/* Main Report Stage */}
        <div className="min-w-0 max-w-full p-3 sm:p-4 space-y-3 overflow-x-auto">
          {resolvedQuickMode ? (
            <QuickReportsHome
              mode={resolvedQuickMode}
              tenantId={tenantId}
              entityScopeIds={entityScopeIds}
              fromDate={fromDate}
              toDate={toDate}
              includeOptional={includeOptional}
              onChangeMode={(next) => {
                setActiveId(next);
                setApiModeOverride(null);
                setVoucherTypeOverride(null);
              }}
              onChangePeriod={(f, t, allD) => {
                if (!allD) applyPeriodRange(f, t);
              }}
              onOpenPeriodPicker={onOpenPeriodPicker}
              periodApplySeq={periodApplySeq}
              periodAllDatesSignal={periodAllDatesSignal}
              onOpenLegacyReport={(reportId) => {
                setActiveId(reportId);
                setApiModeOverride(null);
                setVoucherTypeOverride(null);
              }}
              onOpenVoucher={(vid, mode) => handleUnifiedOpenVoucher(vid, mode)}
              onOpenStockQuery={(id, name) => {
                setSelectedStockItemId(id);
                setSelectedStockItemName(name);
                setActiveId("stock_query");
                setApiModeOverride(null);
                setVoucherTypeOverride(null);
              }}
              onMakeEntryFromLedger={onMakeEntryFromLedger}
              onOpenSubCoReco={onOpenSubCoReco}
              onVoucherChanged={(msg) => {
                setStatusMsg(msg);
                setRefreshTick((n) => n + 1);
                onVoucherChanged?.(msg);
              }}
            />
          ) : (
          <>
          {/* Unified Breadcrumb + Strictly Relevant Contextual Controls Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 border border-slate-200 rounded-xl px-3 py-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-1 font-semibold text-slate-500">
              <span className="text-slate-700">{categories.find((c) => c.key === activeEntry.category)?.label}</span>
              <ChevronRight className="h-3 w-3" />
              <span className="text-slate-700">{activeEntry.subGroup}</span>
              <ChevronRight className="h-3 w-3" />
              <span className="text-[#4c3cce] font-bold">{activeEntry.label}</span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 print:hidden">
            <button
              type="button"
              onClick={handleDownloadPdf}
              className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-800"
              title="Download real A4 PDF statement with Company Header & GSTIN"
            >
              <Download className="h-3 w-3" /> PDF
            </button>
              {(activeEntry.id === "trial_balance" || activeEntry.id === "account_books") && (
                <>
                  <button
                    type="button"
                    onClick={() => setLedgerWise((v) => !v)}
                    className={`rounded-md border px-2 py-1 font-semibold ${ledgerWise ? "bg-indigo-100 border-indigo-300 text-[#4c3cce]" : "bg-white border-slate-200 text-slate-700"}`}
                  >
                    {ledgerWise ? "Group-wise" : "Ledger-wise"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowMonthly((v) => !v)}
                    className={`rounded-md border px-2 py-1 font-semibold ${showMonthly ? "bg-indigo-100 border-indigo-300 text-[#4c3cce]" : "bg-white border-slate-200 text-slate-700"}`}
                  >
                    Monthly Dr/Cr
                  </button>
                </>
              )}
              {(activeEntry.id === "day_book" || activeEntry.id.startsWith("reg_")) && (
                <>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !columnarEnabled;
                      setColumnarEnabled(next);
                      if (activeEntry.id.startsWith("reg_")) {
                        setApiModeOverride(next ? "register_columnar" : null);
                      }
                    }}
                    className={`rounded-md border px-2 py-1 font-semibold ${columnarEnabled ? "bg-indigo-100 border-indigo-300 text-[#4c3cce]" : "bg-white border-slate-200 text-slate-700"}`}
                  >
                    Columnar
                  </button>
                  <button
                    type="button"
                    onClick={() => setColumnarConfig((c) => ({ ...c, showProfit: !c.showProfit }))}
                    className={`rounded-md border px-2 py-1 font-semibold ${columnarConfig.showProfit ? "bg-indigo-100 border-indigo-300 text-[#4c3cce]" : "bg-white border-slate-200 text-slate-700"}`}
                  >
                    Profit
                  </button>
                  <button
                    type="button"
                    onClick={() => setIncludeOptional((v) => !v)}
                    className={`rounded-md border px-2 py-1 font-semibold ${includeOptional ? "bg-amber-100 border-amber-300 text-amber-900" : "bg-white border-slate-200 text-slate-700"}`}
                  >
                    {includeOptional ? "Incl. Optional" : "Posted Only"}
                  </button>
                </>
              )}
              {activeEntry.category === "INVENTORY" && (
                <>
                  <button
                    type="button"
                    onClick={() => setHideValue((v) => !v)}
                    className={`rounded-md border px-2 py-1 font-semibold ${hideValue ? "bg-amber-100 border-amber-300 text-amber-900" : "bg-white border-slate-200 text-slate-700"}`}
                  >
                    {hideValue ? "Show Value" : "Hide Value"}
                  </button>
                  <select
                    value={valuationMethod}
                    onChange={(e) => setValuationMethod(e.target.value)}
                    className="rounded-md border border-slate-200 bg-white px-2 py-1 font-semibold text-slate-700"
                    title="Stock Valuation Method"
                  >
                    <option value="AVG_COST">Avg Cost</option>
                    <option value="LAST_PURCHASE">Last Purchase</option>
                    <option value="STANDARD_COST">Standard Cost</option>
                  </select>
                </>
              )}
              {hiddenKeys.size > 0 && (
                <button
                  type="button"
                  onClick={() => setHiddenKeys(new Set())}
                  className="rounded-md border border-slate-300 bg-white px-2 py-1 font-semibold text-slate-700 inline-flex items-center gap-1"
                >
                  <RotateCcw className="h-3 w-3" /> Restore ({hiddenKeys.size})
                </button>
              )}
              <button
                type="button"
                onClick={() =>
                  setDrillTarget({
                    sourceReport: activeEntry.label,
                    title:
                      activeEntry.id === "day_book"
                        ? "All Vouchers (Day Book)"
                        : activeEntry.id === "cash_flow"
                          ? "Cash & Bank Flow"
                          : activeEntry.id === "funds_flow"
                            ? "Funds Flow (Working Capital)"
                            : activeEntry.label,
                    mode:
                      activeEntry.id === "cash_flow"
                        ? "CASH_FLOW"
                        : activeEntry.id === "funds_flow"
                          ? "FUNDS_FLOW"
                          : activeEntry.voucherType
                            ? "VOUCHER_TYPE"
                            : "ALL",
                    voucherType: activeEntry.voucherType,
                    fromDate,
                    toDate,
                    entityIds: entityScopeIds,
                  })
                }
                className="rounded-md border border-indigo-300 bg-indigo-50 text-[#4c3cce] px-2 py-1 font-bold inline-flex items-center gap-1 hover:bg-indigo-100"
                title="4-Level Tally Drill-Down: Summary → Month-Wise → Vouchers & Dr/Cr Effect → Source Voucher"
              >
                <Layers className="h-3 w-3" /> Drill Down
              </button>
              <button
                type="button"
                onClick={handleExportCsv}
                className="rounded-md border border-emerald-200 bg-emerald-50 text-emerald-800 px-2 py-1 font-semibold inline-flex items-center gap-1 hover:bg-emerald-100"
              >
                <Download className="h-3 w-3" /> Excel CSV
              </button>
              <button
                type="button"
                onClick={() => handleExportTallyXml(true)}
                className="rounded-md border border-indigo-200 bg-indigo-50 text-[#4c3cce] px-2 py-1 font-semibold inline-flex items-center gap-1 hover:bg-indigo-100"
              >
                <Download className="h-3 w-3" /> Tally XML
              </button>
              <button
                type="button"
                onClick={() => setShowF12Config(true)}
                className="rounded-md border border-slate-300 bg-white text-slate-700 px-2 py-1 font-semibold inline-flex items-center gap-1 hover:bg-slate-100"
                title="Configure columns, save view & export JSON"
              >
                <Sliders className="h-3 w-3" /> Configure
              </button>
            </div>
          </div>
          <div className="w-full min-w-0 flex flex-wrap items-center gap-2 text-xs">
            <div className="relative flex-1 min-w-[200px]">
              <Filter className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2" />
              <input
                value={search}
                onChange={(e) => {
                  const nextVal = e.target.value;
                  setSearch(nextVal);
                  if (nextVal.trim().length < 2) setLiveRegHits([]);
                }}
                placeholder={
                  isRegisterView
                    ? "Search ANY detail: party, bill#, BOE#, EWB#, GSTIN, PAN, HSN, item, ₹ amount, date, narration..."
                    : "F: Apply Filter — Search ledger, party, voucher, GSTIN, PAN, HSN, item..."
                }
                className="w-full rounded-lg border border-slate-300 pl-8 pr-7 py-1.5 text-xs bg-white focus:outline-none focus:ring-2 focus:ring-indigo-300"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => {
                    setSearch("");
                    setLiveRegHits([]);
                  }}
                  title="Clear search"
                  className="absolute right-2 top-1.5 text-slate-400 hover:text-slate-700"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>
            {apiModeOverride === "register_columnar" && (
              <button
                type="button"
                onClick={() => {
                  setApiModeOverride(null);
                  setVoucherTypeOverride(null);
                }}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700"
              >
                ← Back to Monthly
              </button>
            )}
          </div>

          {/* Live Smart Fuzzy Search Hits across ALL Vouchers in this Register (even on Monthly Summary view!) */}
          {isRegisterView && search.trim().length >= 2 && (
            <div className="w-full min-w-0 rounded-xl border border-indigo-200 bg-indigo-50/35 overflow-hidden text-xs">
              <div className="px-3 py-2 bg-indigo-50 border-b border-indigo-200 flex flex-wrap items-center justify-between gap-2">
                <span className="font-bold text-indigo-950">
                  Matching {activeRegVType ? activeRegVType.replace(/_/g, " ") : "ALL"} Vouchers for &ldquo;{search.trim()}&rdquo;{" "}
                  ({liveRegSearching ? "searching..." : `${liveRegHits.length} found`})
                </span>
                <span className="text-[10px] text-indigo-800">
                  Matches: Party • GSTIN • Bill# • BOE# • EWB# • IRN • HSN • Item • ₹ Amount • Date • Narration (Fuzzy)
                </span>
              </div>
              <div className="overflow-x-auto max-h-72">
                <table className="w-full text-[11px] text-left">
                  <thead className="bg-white text-[10px] uppercase text-slate-500 border-b sticky top-0">
                    <tr>
                      <th className="px-2.5 py-1.5">Voucher #</th>
                      <th className="px-2.5 py-1.5">Date</th>
                      <th className="px-2.5 py-1.5">Type</th>
                      <th className="px-2.5 py-1.5">Party &amp; GSTIN</th>
                      <th className="px-2.5 py-1.5">Bill / BOE / EWB</th>
                      <th className="px-2.5 py-1.5 text-right">Amount ₹</th>
                      <th className="px-2.5 py-1.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 bg-white">
                    {liveRegSearching ? (
                      <tr><td colSpan={7} className="px-3 py-4 text-center text-slate-500">Searching PostgreSQL fuzzy index...</td></tr>
                    ) : liveRegHits.length === 0 ? (
                      <tr><td colSpan={7} className="px-3 py-4 text-center text-slate-500">No vouchers matched &ldquo;{search.trim()}&rdquo; in this period. Try changing period to &ldquo;All Years&rdquo;.</td></tr>
                    ) : (
                      liveRegHits.map((v) => (
                        <tr key={v.id} className="hover:bg-indigo-50/40">
                          <td className="px-2.5 py-1.5 font-mono font-bold text-slate-900 whitespace-nowrap">{v.voucher_number}</td>
                          <td className="px-2.5 py-1.5 font-mono whitespace-nowrap">{formatDateDdMmYy(v.posting_date)}</td>
                          <td className="px-2.5 py-1.5 font-mono text-[10px] text-indigo-800 whitespace-nowrap">{v.voucher_type}</td>
                          <td className="px-2.5 py-1.5">
                            <div className="font-semibold text-slate-900 truncate max-w-[210px]">{v.party_name || "—"}</div>
                            {v.party_gstin && <div className="font-mono text-[9.5px] text-slate-500">{v.party_gstin}</div>}
                          </td>
                          <td className="px-2.5 py-1.5 font-mono text-[10px] text-slate-700 whitespace-nowrap">
                            {v.supplier_invoice_no ? `Bill: ${v.supplier_invoice_no}` : ""}
                            {v.bill_of_entry_no ? `${v.supplier_invoice_no ? " • " : ""}BOE: ${v.bill_of_entry_no}` : ""}
                            {v.eway_bill_no ? ` • EWB: ${v.eway_bill_no}` : ""}
                            {!v.supplier_invoice_no && !v.bill_of_entry_no && !v.eway_bill_no ? "—" : ""}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono font-bold whitespace-nowrap">
                            ₹{Number(v.total_amount || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                          </td>
                          <td className="px-2.5 py-1.5 text-right whitespace-nowrap space-x-1">
                            <button
                              type="button"
                              onClick={() => handleUnifiedOpenVoucher(v.id, "view")}
                              className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-bold text-slate-700 hover:bg-slate-100"
                            >
                              View
                            </button>
                            <button
                              type="button"
                              onClick={() => handleUnifiedOpenVoucher(v.id, "alter")}
                              className="rounded border border-indigo-300 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                            >
                              Alter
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

          {/* Print-Only Company Header */}
          <div className="hidden print:block border-b-2 border-slate-900 pb-2 mb-3">
            <div className="text-base font-extrabold text-slate-900">
              {(entityScopeIds.length === 1 ? entities.find((e) => e.id === entityScopeIds[0])?.name : "") || "All Consolidated Companies"} — {activeEntry.label}
            </div>
            <div className="text-[11px] text-slate-700">
              Period: {formatDateDdMmYy(fromDate)} → {formatDateDdMmYy(toDate)}
              {entityScopeIds.length === 1 && entities.find((e) => e.id === entityScopeIds[0])?.gstin
                ? ` • GSTIN: ${entities.find((e) => e.id === entityScopeIds[0])?.gstin}`
                : ""}
              {printStamp ? ` • Printed: ${printStamp}` : ""}
            </div>
          </div>
          {!isInventoryOrAudit && !isStatutory && (
            <AccountingReportsRenderer
              subReport={effectiveSubView}
              data={data}
              searchQuery={search}
              ledgerWise={ledgerWise}
              showMonthly={showMonthly}
              columnarEnabled={columnarEnabled}
              columnarConfig={columnarConfig}
              onSetColumnarConfig={setColumnarConfig}
              onCloseColumnar={() => setRefreshTick((n) => n + 1)}
              hiddenKeys={hiddenKeys}
              onHideKey={(k) => setHiddenKeys((prev) => new Set([...prev, k]))}
              onOpenVoucher={(id, mode?: "view" | "alter") => handleUnifiedOpenVoucher(id, mode)}
              onDrillGroup={(grp) => {
                setDrillTarget({
                  sourceReport: activeEntry.label,
                  title: grp,
                  mode: activeEntry.id === "cash_flow" ? "CASH_FLOW" : activeEntry.id === "funds_flow" ? "FUNDS_FLOW" : "GROUP",
                  groupName: grp,
                  fromDate,
                  toDate,
                  entityIds: entityScopeIds,
                });
              }}
              onDrillLedger={(name, id) => {
                setDrillTarget({
                  sourceReport: activeEntry.label,
                  title: name,
                  mode: "ACCOUNT",
                  accountId: id || undefined,
                  accountName: name,
                  fromDate,
                  toDate,
                  entityIds: entityScopeIds,
                });
              }}
              onDrillRegisterMonth={(vType, monthIdx) => {
                const startY = Number(fromDate.slice(0, 4));
                const endY = Number(toDate.slice(0, 4));
                const isMultiYear = endY - startY > 1;
                const yr = isMultiYear
                  ? monthIdx >= 4
                    ? endY - 1
                    : endY
                  : monthIdx >= 4
                    ? startY
                    : endY;
                const mm = String(monthIdx).padStart(2, "0");
                const last = new Date(Date.UTC(yr, monthIdx, 0)).getUTCDate();
                setDrillTarget({
                  sourceReport: activeEntry.label,
                  title: `${vType} Register`,
                  mode: "VOUCHER_TYPE",
                  voucherType: vType,
                  fromDate: `${yr}-${mm}-01`,
                  toDate: `${yr}-${mm}-${String(last).padStart(2, "0")}`,
                  entityIds: entityScopeIds,
                });
              }}
              onDrillFlowMonth={(flowKind, monthIdx, flowDir, monthLabel) => {
                const startY = Number(fromDate.slice(0, 4));
                const endY = Number(toDate.slice(0, 4));
                const isMultiYear = endY - startY > 1;
                const yr = isMultiYear
                  ? monthIdx >= 4
                    ? endY - 1
                    : endY
                  : monthIdx >= 4
                    ? startY
                    : endY;
                const mm = String(monthIdx).padStart(2, "0");
                const last = new Date(Date.UTC(yr, monthIdx, 0)).getUTCDate();
                setDrillTarget({
                  sourceReport: activeEntry.label,
                  title: `${activeEntry.label} — ${monthLabel}${flowDir === "inflow" ? " (Inflow)" : flowDir === "outflow" ? " (Outflow)" : ""}`,
                  mode: flowKind,
                  groupName: flowDir === "inflow" ? "inflow" : flowDir === "outflow" ? "outflow" : undefined,
                  fromDate: `${yr}-${mm}-01`,
                  toDate: `${yr}-${mm}-${String(last).padStart(2, "0")}`,
                  entityIds: entityScopeIds,
                });
              }}
              onDrillStatType={(vType) => {
                setDrillTarget({
                  sourceReport: activeEntry.label,
                  title: `${vType} Vouchers`,
                  mode: "VOUCHER_TYPE",
                  voucherType: vType,
                  fromDate,
                  toDate,
                  entityIds: entityScopeIds,
                });
              }}
              outstandingsMode={outstandingsMode}
              onChangeOutstandingsMode={setOutstandingsMode}
              activeVoucherType={effectiveVoucherType}
              tenantId={tenantId}
              onVoucherMutated={(msg) => {
                setStatusMsg(msg);
                setRefreshTick((n) => n + 1);
                onVoucherChanged?.(msg);
              }}
            />
          )}

          {isInventoryOrAudit && (
            <InventoryAndAuditReportsRenderer
              subReport={activeEntry.id}
              data={data}
              tenantId={tenantId}
              hideValue={hideValue}
              onSelectStockItem={(id, name) => {
                setSelectedStockItemId(id);
                setSelectedStockItemName(name);
              }}
              onOpenVoucher={(id, mode?: "view" | "alter") => handleUnifiedOpenVoucher(id, mode)}
              onRefresh={() => setRefreshTick((n) => n + 1)}
              onStatus={(msg) => setStatusMsg(msg)}
              onDrillDown={(opts) =>
                setDrillTarget({
                  sourceReport: activeEntry.label,
                  fromDate,
                  toDate,
                  entityIds: entityScopeIds,
                  ...opts,
                })
              }
            />
          )}

          {isStatutory && (
            <StatutoryReportsRenderer
              subReport={activeEntry.id}
              data={data}
              tenantId={tenantId}
              onDrillDown={(opts) =>
                setDrillTarget({
                  sourceReport: activeEntry.label,
                  fromDate,
                  toDate,
                  entityIds: entityScopeIds,
                  ...opts,
                })
              }
              onOpenVoucher={(id, mode?: "view" | "alter") => handleUnifiedOpenVoucher(id, mode)}
              onRefresh={() => setRefreshTick((n) => n + 1)}
              onStatus={(msg) => setStatusMsg(msg)}
            />
          )}
          </>
          )}
        </div>
      </div>

      {showF12Config && (
        <div role="dialog" aria-modal="true" aria-label="Configure Report and Default Fields" className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/50 p-4">
          <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden text-xs">
            <div className="bg-[#1c1f2e] text-white px-4 py-3 flex items-center justify-between">
              <span className="font-bold">F12: Configure Report &amp; Default Fields</span>
              <button type="button" onClick={() => setShowF12Config(false)} className="text-slate-300 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-2.5">
              <div className="text-[10px] font-bold uppercase text-slate-500">Default ON (Shown Automatically)</div>
              {[
                ["Ledger-wise Trial Balance (F5)", ledgerWise, () => setLedgerWise((v) => !v)],
                ["Monthly Detail Rows (F6)", showMonthly, () => setShowMonthly((v) => !v)],
                ["Include Optional Vouchers (B)", includeOptional, () => setIncludeOptional((v) => !v)],
                ["Columnar Register Mode (F8)", columnarEnabled, () => {
                  const next = !columnarEnabled;
                  setColumnarEnabled(next);
                  if (activeEntry.id.startsWith("reg_")) {
                    setApiModeOverride(next ? "register_columnar" : null);
                  }
                }],
                ["Show Profit Column (F7)", columnarConfig.showProfit, () => setColumnarConfig((c) => ({ ...c, showProfit: !c.showProfit }))],
                ["Show Party GSTIN", columnarConfig.showGstin, () => setColumnarConfig((c) => ({ ...c, showGstin: !c.showGstin }))],
                ["Show Party PAN", columnarConfig.showPan, () => setColumnarConfig((c) => ({ ...c, showPan: !c.showPan }))],
                ["Show Address / Consignee", columnarConfig.showAddress, () => setColumnarConfig((c) => ({ ...c, showAddress: !c.showAddress }))],
                ["Show Narration", columnarConfig.showNarration, () => setColumnarConfig((c) => ({ ...c, showNarration: !c.showNarration }))],
                ["Hide Stock Value (F7)", hideValue, () => setHideValue((v) => !v)],
              ].map(([lbl, checked, toggle]) => (
                <label key={lbl as string} className="flex items-center justify-between rounded border border-slate-200 px-3 py-1.5 cursor-pointer hover:bg-slate-50">
                  <span className="font-medium text-slate-800">{lbl as string}</span>
                  <input type="checkbox" checked={checked as boolean} onChange={toggle as () => void} />
                </label>
              ))}
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5 text-[10px] text-slate-600">
                <strong>Voucher Entry Defaults:</strong> Date, Party, Live Current Balance, Item/HSN/GST%/LPC/Qty/Rate/Amount &amp; Narration are <strong>ON by default</strong>. Reference No., Due Date, Dispatch/Ship-To GSTIN, BCD/SWS/IGST Calculator &amp; Standard Rates are <strong>OFF/collapsible by default</strong>.
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="flex items-center gap-1.5">
                  <button type="button" onClick={handleSaveView} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-700 inline-flex items-center gap-1 hover:bg-slate-50">
                    <Save className="h-3 w-3" /> Save View
                  </button>
                  <button type="button" onClick={handleExportJson} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-700 inline-flex items-center gap-1 hover:bg-slate-50">
                    <Download className="h-3 w-3" /> Export JSON
                  </button>
                </div>
                <button type="button" onClick={() => setShowF12Config(false)} className="rounded-lg bg-[#4c3cce] text-white px-4 py-1.5 font-semibold">
                  Apply &amp; Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <UniversalReportDrilldownModal
        tenantId={tenantId}
        target={drillTarget}
        onClose={() => setDrillTarget(null)}
        onOpenVoucherId={(vid) => handleUnifiedOpenVoucher(vid, "alter")}
        onVoucherMutated={(msg) => {
          setStatusMsg(msg);
          setRefreshTick((n) => n + 1);
          onVoucherChanged?.(msg);
        }}
      />

      {openVoucherId && (
        <VoucherAlterationModal
          tenantId={tenantId}
          voucherId={openVoucherId}
          initialMode={openVoucherMode}
          onOpenInStudio={onOpenInStudio}
          onClose={() => setOpenVoucherId(null)}
          onMutated={(msg) => {
            setStatusMsg(msg);
            setRefreshTick((n) => n + 1);
            onVoucherChanged?.(msg);
          }}
        />
      )}

      {showExchangeModal && (
        <ExchangeHubModal
          tenantId={tenantId}
          retPeriod={`${fromDate.slice(5, 7)}${fromDate.slice(0, 4)}`}
          onClose={() => setShowExchangeModal(false)}
          onStatus={(msg) => setStatusMsg(msg)}
        />
      )}

      {showLawDrawer && (
        <div role="dialog" aria-modal="true" aria-label="Indian Statutory Law Library" className="fixed inset-0 z-[80] flex justify-end bg-slate-950/50">
          <div className="w-full max-w-2xl bg-white h-full shadow-2xl flex flex-col text-xs">
            <div className="bg-[#1c1f2e] text-white px-5 py-3.5 flex items-center justify-between">
              <div>
                <div className="font-bold text-sm flex items-center gap-2">
                  <Scale className="h-4 w-4 text-emerald-300" />
                  Indian Statutory Law, Forms &amp; Standards Library
                </div>
                <div className="text-[10px] text-slate-300">
                  GST Rules &amp; Forms • Income-tax Act 2025 / Rules 2026 • Customs Act 1962 • 4 Labour Codes • Factories Act • Companies Act • AS/Ind AS • Cost &amp; FM
                </div>
              </div>
              <button type="button" onClick={() => setShowLawDrawer(false)} className="text-slate-300 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-3 border-b border-slate-200 bg-slate-50 space-y-2">
              <input
                value={lawSearch}
                onChange={(e) => setLawSearch(e.target.value)}
                placeholder="Search GSTR-9C, RFD-01, Form 26, 43B(h), IGCR, 50% Wage Rule, Gratuity, Ind AS 115..."
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5"
              />
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setLawDomainFilter("ALL")}
                  className={`rounded-full px-2.5 py-0.5 border font-semibold ${lawDomainFilter === "ALL" ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white border-slate-300"}`}
                >
                  All Laws ({STATUTORY_KNOWLEDGE_BASE.length})
                </button>
                {(Object.keys(LAW_DOMAIN_META) as LawDomainId[]).map((k) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setLawDomainFilter(k)}
                    className={`rounded-full px-2.5 py-0.5 border font-semibold ${lawDomainFilter === k ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white border-slate-300"}`}
                  >
                    {LAW_DOMAIN_META[k].short}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {STATUTORY_KNOWLEDGE_BASE.filter((r) => {
                if (lawDomainFilter !== "ALL" && r.domain !== lawDomainFilter) return false;
                if (!lawSearch.trim()) return true;
                const q = lawSearch.toLowerCase();
                return (
                  r.title.toLowerCase().includes(q) ||
                  r.code.toLowerCase().includes(q) ||
                  r.summary.toLowerCase().includes(q) ||
                  r.keyRequirements.some((x) => x.toLowerCase().includes(q)) ||
                  r.formsOrTables.some((x) => x.toLowerCase().includes(q))
                );
              }).map((r) => (
                <div key={r.id} className="rounded-xl border border-slate-200 p-3.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-slate-900">{r.code} — {r.title}</div>
                    <span className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${LAW_DOMAIN_META[r.domain].colorClass}`}>
                      {LAW_DOMAIN_META[r.domain].short}
                    </span>
                  </div>
                  <div className="text-[10px] font-mono text-slate-500">{r.effectiveNote}</div>
                  <p className="text-slate-700">{r.summary}</p>
                  <ul className="list-disc pl-4 space-y-0.5 text-[11px] text-slate-700">
                    {r.keyRequirements.map((req, idx) => (
                      <li key={idx}>{req}</li>
                    ))}
                  </ul>
                  <div className="flex flex-wrap gap-1 pt-1">
                    {r.formsOrTables.map((f) => (
                      <span key={f} className="rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-slate-700">
                        {f}
                      </span>
                    ))}
                  </div>
                  <div className="rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-1.5 text-[11px] text-emerald-900 font-medium">
                    ERP Cross-Check: {r.erpVerification}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
