"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { matchEntityByDocument } from "@/lib/entity-matcher";
import { csvSafeCell } from "@/lib/csv-safe";
import { formatDateDdMmYy, formatDateTimeDdMmYyIst } from "@/lib/date-format";
import { PeriodPickerModal } from "@/components/PeriodPickerModal";
import { cancelOrDeleteVoucher, type VoucherRowAction } from "@/lib/voucher-actions";
import type { ReconAlterHighlight } from "@/lib/gst-recon-ml";
import type { SealedLiveQuery } from "@neon/realtime/client";
import {
  Activity,
  AlertTriangle,
  ArrowLeftRight,
  BookOpen,
  Briefcase,
  Building2,
  CheckCircle2,
  Cloud,
  Code2,
  Database,
  Eye,
  Factory,
  FolderOpen,
  Landmark,
  Layers,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Newspaper,
  Package,
  Paperclip,
  Plus,
  Receipt,
  RefreshCw,
  Search,
  Settings2,
  ShieldAlert,
  ShieldCheck,
  ShoppingBag,
  Sliders,
  Sparkles,
  Star,
  TrendingUp,
  Upload,
  Users,
  Wallet,
  Wrench,
  X,
} from "lucide-react";
import type {
  AccountGroup,
  CloudStorageConnection,
  CostCenter,
  Entity,
  GlAccount,
  Godown,
  InventoryItem,
  InventoryMovement,
  JournalLine,
  ManufacturingBom,
  ManufacturingOrder,
  PartyProfile,
  PayrollRun,
  StockCategory,
  StockGroup,
  TdsChallan,
  Tenant,
  TenantMember,
  UnitMaster,
  Voucher,
  VoucherAttachment,
  VoucherInventoryLine,
  VoucherTypeMaster,
} from "@/db/schema";
import { authClient } from "@/lib/auth/client";
import { ChangePasswordControl } from "@/components/ChangePasswordModal";
import { VoucherAlterationModal } from "@/components/VoucherAlterationModal";
import { UserAccessManagerCard } from "@/components/UserAccessManagerCard";
import { FeatureConfirmModal } from "@/components/FeatureConfirmModal";
import { MASTER_DOC_PRESET_LABELS, MasterDocumentsModal } from "@/components/MasterDocumentsModal";
import {
  parseEntityFeatures,
  requiresMandatoryEditLog,
  type LegalConstitutionType,
} from "@/lib/features";
import { generateEasySheetTemplateCsv, type NormalizedVoucherDraft } from "@/lib/boe-sheet-importer";
import { pickBestTaxLedgerId } from "@/lib/tax-ledger-selector";
import { extractPanFromGstin } from "@/lib/gstin-utils";
import { fuzzyScoreText } from "@/lib/fuzzy-ledger-search";
import { formatApiError, parseApiFieldErrors } from "@/lib/format-error";
import {
  COMPLIANCE_SERVICE_CATALOG,
  DEFAULT_COMPLIANCE_PROFILE,
  computeCompanyProfileApplicability,
  type ComplianceServiceKey,
  type ComplianceSuiteProfile,
  type DashboardMode,
  type LauncherTileKey,
} from "@/lib/compliance-suite";
import { useAppDispatch } from "@/store";
import { notifySaveSuccess } from "@/store/erpSlice";
const TabLoadingCard = () => (
  <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-xs text-slate-500 shadow-sm animate-pulse">
    Loading module...
  </div>
);

const AdminControlPanel = dynamic(() => import("./AdminControlPanel").then((m) => m.AdminControlPanel), { ssr: false, loading: TabLoadingCard });
const BulkXmlImportCard = dynamic(() => import("./BulkXmlImportCard").then((m) => m.BulkXmlImportCard), { ssr: false, loading: TabLoadingCard });
const CorporateHierarchyPanel = dynamic(() => import("./CorporateHierarchyPanel").then((m) => m.CorporateHierarchyPanel), { ssr: false, loading: TabLoadingCard });
import type { EntityRoleType } from "./CorporateHierarchyPanel";
const BudgetsAndCostClassesPanel = dynamic(() => import("./BudgetsAndCostClassesPanel").then((m) => m.BudgetsAndCostClassesPanel), { ssr: false, loading: TabLoadingCard });
const DeveloperPortalPanel = dynamic(() => import("./DeveloperPortalPanel").then((m) => m.DeveloperPortalPanel), { ssr: false, loading: TabLoadingCard });
const DisplayMoreReportsPanel = dynamic(() => import("./DisplayMoreReportsPanel").then((m) => m.DisplayMoreReportsPanel), { ssr: false, loading: TabLoadingCard });
const EntityGstRegistrationsPanel = dynamic(() => import("./EntityGstRegistrationsPanel").then((m) => m.EntityGstRegistrationsPanel), { ssr: false, loading: TabLoadingCard });
const KmpMasterPanel = dynamic(() => import("./KmpMasterPanel").then((m) => m.KmpMasterPanel), { ssr: false, loading: TabLoadingCard });
const ExecutiveAnalyticsPanel = dynamic(() => import("./ExecutiveAnalyticsPanel").then((m) => m.ExecutiveAnalyticsPanel), { ssr: false, loading: TabLoadingCard });
const FinancialsAndRegistersPanel = dynamic(() => import("./FinancialsAndRegistersPanel").then((m) => m.FinancialsAndRegistersPanel), { ssr: false, loading: TabLoadingCard });
import type { RegisterSubTab } from "./FinancialsAndRegistersPanel";
import { GstSmartInput } from "./GstSmartInput";
import { GstSmartPasteBox } from "./GstSmartPasteBox";
const GstWorkspacePanel = dynamic(() => import("./GstWorkspacePanel").then((m) => m.GstWorkspacePanel), { ssr: false, loading: TabLoadingCard });
import type { GstSection } from "./GstWorkspacePanel";
const IncomeTaxWorkspacePanel = dynamic(() => import("./IncomeTaxWorkspacePanel").then((m) => m.IncomeTaxWorkspacePanel), { ssr: false, loading: TabLoadingCard });
import type { ItTab } from "./IncomeTaxWorkspacePanel";
const InvoiceDesignerPanel = dynamic(() => import("./InvoiceDesignerPanel").then((m) => m.InvoiceDesignerPanel), { ssr: false, loading: TabLoadingCard });
const UtilitiesPanel = dynamic(() => import("./UtilitiesPanel").then((m) => m.UtilitiesPanel), { ssr: false, loading: TabLoadingCard });
const ComplianceSuiteHub = dynamic(() => import("./ComplianceSuiteHub").then((m) => m.ComplianceSuiteHub), { ssr: false, loading: TabLoadingCard });
import type { SuiteTab } from "./ComplianceSuiteHub";
import { SuiteAppLauncher } from "./SuiteAppLauncher";
import { LiveVouchersFeed } from "./LiveVouchersFeed";
const LedgerReconcilePanel = dynamic(() => import("./LedgerReconcilePanel").then((m) => m.LedgerReconcilePanel), { ssr: false, loading: TabLoadingCard });
const PanPartyConsolidationPanel = dynamic(() => import("./PanPartyConsolidationPanel").then((m) => m.PanPartyConsolidationPanel), { ssr: false, loading: TabLoadingCard });
const PayrollHrPanel = dynamic(() => import("./PayrollHrPanel").then((m) => m.PayrollHrPanel), { ssr: false, loading: TabLoadingCard });
import type { PayrollTab } from "./PayrollHrPanel";
import {
  AccountantKnowledgeCoachPanel,
  ContextualKnowledgeBar,
  EnterpriseComplianceSuite,
  RegulationAuditorPanel,
} from "./RegulationAndComplianceSuite";
const BankStatementImportWizard = dynamic(() => import("./BankStatementImportWizard").then((m) => m.BankStatementImportWizard), { ssr: false, loading: TabLoadingCard });
const GstJournalPaymentConfigModal = dynamic(() => import("./GstJournalPaymentConfigModal").then((m) => m.GstJournalPaymentConfigModal), { ssr: false });
import { getGstStateName } from "@/lib/gstin-utils";
import { classifyLedgerTransactionNature, computeLedgerNaturePivot } from "@/lib/ledger-pivot";
import {
  applyPartyToGstConfig,
  createDefaultGstConfig,
  isGstinApplicableForRegType,
  matchPartyLedgerAccountId,
  normalizePartyRegType,
  type GstComputedEntry,
  type GstEntryConfig,
} from "@/lib/gst-journal-payment";
const SalesInvoiceStudio = dynamic(() => import("./SalesInvoiceStudio").then((m) => m.SalesInvoiceStudio), { ssr: false, loading: TabLoadingCard });
const SmartErpChatbot = dynamic(() => import("./SmartErpChatbot").then((m) => m.SmartErpChatbot), { ssr: false });
const QuickBankEntryModal = dynamic(() => import("./QuickBankEntryModal").then((m) => m.QuickBankEntryModal), { ssr: false });
const InterCompanyRecoModal = dynamic(() => import("./InterCompanyRecoModal").then((m) => m.InterCompanyRecoModal), { ssr: false });
const DualAnomalyMonitorPanel = dynamic(() => import("./DualAnomalyMonitorPanel").then((m) => m.DualAnomalyMonitorPanel), { ssr: false, loading: TabLoadingCard });
const RegulatoryNewsPanel = dynamic(() => import("./RegulatoryNewsPanel").then((m) => m.RegulatoryNewsPanel), { ssr: false, loading: TabLoadingCard });
const DashboardBusinessStats = dynamic(() => import("./DashboardBusinessStats").then((m) => m.DashboardBusinessStats), { ssr: false, loading: TabLoadingCard });
const ResourceManagementPanel = dynamic(() => import("./ResourceManagementPanel").then((m) => m.ResourceManagementPanel), { ssr: false, loading: TabLoadingCard });
import {
  BankSuspenseAndVerifierPanel,
  BranchComparisonPanel,
  BusinessChartsPanel,
  EntityModulesConfigCard,
  ExceptionsPanel,
  InventoryPanel,
  ManufacturingPanel,
  MlOrchestratorPanel,
  PartiesAgingPanel,
  type AgingData,
  type BranchStatement,
  type ExceptionsData,
  type GstComplianceData,
} from "./SapEnterprisePanels";

type TabId =
  | "dashboard"
  | "vouchers"
  | "sales_list"
  | "purchases_list"
  | "parties"
  | "inventory"
  | "bank"
  | "financials"
  | "registers"
  | "stock_costing"
  | "accounting"
  | "master_ledger"
  | "invoice_design"
  | "entities"
  | "manufacturing"
  | "gst"
  | "statutory"
  | "compliance_suite"
  | "payroll"
  | "byos"
  | "ml"
  | "ai"
  | "admin"
  | "developer"
  | "resources"
  | "news"
  | "utilities";

interface WorkspacePayload {
  user: { id: string; email?: string | null; name?: string | null };
  tenants: Tenant[];
  activeTenant: Tenant | null;
  access?: {
    role: string;
    permissions: Partial<import("@/lib/rbac-permissions").GranularPermissions> & {
      entityId: string | null;
      canCreate: boolean;
      canPost: boolean;
      canDelete: boolean;
      canViewConsolidated: boolean;
    };
  };
  workspace: {
    entities: Entity[];
    members: TenantMember[];
    accountGroups?: AccountGroup[];
    chartOfAccounts: GlAccount[];
    costCenters: CostCenter[];
    unitMasters?: UnitMaster[];
    godowns?: Godown[];
    stockGroups?: StockGroup[];
    stockCategories?: StockCategory[];
    voucherTypes?: VoucherTypeMaster[];
    vouchers: Voucher[];
    totalVouchersCount?: number;
    totalJournalsCount?: number;
    totalBankTurnover?: number;
    journalLines: JournalLine[];
    voucherInventoryLines?: VoucherInventoryLine[];
    attachments: VoucherAttachment[];
    tdsChallans: TdsChallan[];
    payrollRuns: PayrollRun[];
    inventoryItems?: InventoryItem[];
    totalItemsCount?: number;
    inventoryMovements?: InventoryMovement[];
    partyProfiles?: PartyProfile[];
    totalPartiesCount?: number;
    manufacturingBoms?: ManufacturingBom[];
    manufacturingOrders?: ManufacturingOrder[];
  } | null;
  financials: {
    trialBalance: Array<{
      accountId: string;
      entityId: string | null;
      glCode: string;
      name: string;
      accountGroup: string;
      subGroup: string;
      totalDebit: number;
      totalCredit: number;
      netBalance: number;
    }>;
    manufacturingAccount?: {
      rawMaterialConsumed: number;
      jobWorkAndConversion: number;
      costOfProduction: number;
    };
    tradingAccount?: {
      salesRevenue: number;
      directPurchases: number;
      costOfProduction: number;
      closingStock: number;
      grossProfit: number;
    };
    pnl: { revenue: number; expenses: number; operatingExpenses?: number; netProfit: number };
    balanceSheet: { assets: number; liabilitiesAndEquity: number };
    cashFlow?: {
      operatingCashFlow: number;
      investingCashFlow: number;
      financingCashFlow: number;
      netCashClosing: number;
    };
    branchStatements?: BranchStatement[];
    aging?: AgingData;
    inventorySummary?: { totalSkus: number; totalValuation: number; lowStockCount: number };
    exceptions?: ExceptionsData;
    gstCompliance?: GstComplianceData;
    totals: { totalDebit: number; totalCredit: number };
  } | null;
}

interface Props {
  initialData: WorkspacePayload;
  initialSealedVouchers: SealedLiveQuery<Voucher> | null;
}

function fmt(n: number) {
  return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function SapErpApp({ initialData, initialSealedVouchers }: Props) {
  const dispatch = useAppDispatch();
  const [data, setData] = useState<WorkspacePayload>(initialData);
  const [sealedVouchers, setSealedVouchers] = useState<SealedLiveQuery<Voucher> | null>(
    initialSealedVouchers
  );
  const [activeTab, setActiveTab] = useState<TabId>("dashboard");
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [menuSearchQuery, setMenuSearchQuery] = useState("");
  const [showFavoritesMenu, setShowFavoritesMenu] = useState(false);
  const [navFavStats, setNavFavStats] = useState<
    Record<string, { label: string; tabId: TabId; subKey?: string; count: number; pinned?: boolean }>
  >({});
  const NAV_FAV_STORAGE_KEY = "erp_nav_fav_stats_v1";
  const saveNavFavStats = useCallback(
    (next: Record<string, { label: string; tabId: TabId; subKey?: string; count: number; pinned?: boolean }>) => {
      setNavFavStats(next);
      try {
        window.localStorage.setItem(NAV_FAV_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Ignore storage quota / privacy mode errors
      }
    },
    []
  );
  const recordNavClick = useCallback(
    (key: string, label: string, tabId: TabId, subKey?: string) => {
      if (tabId === "dashboard" && !subKey) return;
      setNavFavStats((prev) => {
        const existing = prev[key];
        const next = {
          ...prev,
          [key]: {
            label,
            tabId,
            ...(subKey ? { subKey } : {}),
            count: (existing?.count ?? 0) + 1,
            ...(existing?.pinned ? { pinned: true } : {}),
          },
        };
        try {
          window.localStorage.setItem(NAV_FAV_STORAGE_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage errors
        }
        return next;
      });
    },
    []
  );
  const togglePinFavorite = useCallback(
    (key: string, label: string, tabId: TabId, subKey?: string) => {
      setNavFavStats((prev) => {
        const existing = prev[key];
        const nextPinned = !existing?.pinned;
        const next = {
          ...prev,
          [key]: {
            label,
            tabId,
            ...(subKey ? { subKey } : {}),
            count: existing?.count ?? 0,
            pinned: nextPinned,
          },
        };
        try {
          window.localStorage.setItem(NAV_FAV_STORAGE_KEY, JSON.stringify(next));
        } catch {
          // Ignore storage errors
        }
        return next;
      });
    },
    []
  );
  useEffect(() => {
    const timer = window.setTimeout(() => {
      try {
        const raw = window.localStorage.getItem(NAV_FAV_STORAGE_KEY);
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && typeof parsed === "object") setNavFavStats(parsed);
        }
      } catch {
        // Ignore corrupt localStorage payload
      }
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);
  const sortedFavorites = useMemo(
    () =>
      Object.entries(navFavStats)
        .filter(([, v]) => v && (v.pinned || v.count > 0))
        .sort((a, b) => Number(Boolean(b[1].pinned)) - Number(Boolean(a[1].pinned)) || b[1].count - a[1].count || a[1].label.localeCompare(b[1].label))
        .slice(0, 12),
    [navFavStats]
  );
  const [selectedEntityId, setSelectedEntityId] = useState<string>("ALL");
  const [selectedVoucher, setSelectedVoucher] = useState<Voucher | null>(
    initialData.workspace?.vouchers[0] ?? null
  );
  const [pendingContainerBundle, setPendingContainerBundle] = useState<{
    token: number;
    draft: import("@/lib/container-bundle-parser").ContainerBundleDraft;
    itemMappings: import("@/lib/item-semantic-mapper").SemanticItemMappingResult[];
    files: File[];
    masterAutoMap: boolean;
  } | null>(null);
  const [gstSubSection, setGstSubSection] = useState<GstSection>("returns");
  const [itSubSection, setItSubSection] = useState<ItTab>("form_3cd");
  const [payrollSubSection, setPayrollSubSection] = useState<PayrollTab>("employees");
  const [multiQueueToken, setMultiQueueToken] = useState(0);
  const [regSubSection, setRegSubSection] = useState<RegisterSubTab>("all");
  const [reportsViewMode, setReportsViewMode] = useState<"hub" | "classic" | "budgets" | "executive">("hub");
  const [displayReportId, setDisplayReportId] = useState<string>("reports_home");
  const [reportFromDate, setReportFromDate] = useState<string>("2026-04-01");
  const [reportToDate, setReportToDate] = useState<string>("2027-03-31");
  const [showPeriodModal, setShowPeriodModal] = useState(false);
  const [periodApplySeq, setPeriodApplySeq] = useState(0);
  const [periodAllDatesSignal, setPeriodAllDatesSignal] = useState(false);
  const [workspaceRefreshSeq, setWorkspaceRefreshSeq] = useState<number>(0);
  const [complianceProfile, setComplianceProfile] = useState<ComplianceSuiteProfile>(DEFAULT_COMPLIANCE_PROFILE);
  const [openTasksCount, setOpenTasksCount] = useState(0);
  const [profileDrawerOpen, setProfileDrawerOpen] = useState(false);
  const [profileBusy, setProfileBusy] = useState(false);
  const [showDashAnalytics, setShowDashAnalytics] = useState(false);
  const [showDashAnomaly, setShowDashAnomaly] = useState(false);
  const [showDashAcademy, setShowDashAcademy] = useState(false);
  const [showDashLauncher, setShowDashLauncher] = useState(false);
  const [suiteSubTab, setSuiteSubTab] = useState<SuiteTab>("home");
  function openLauncherTile(tile: LauncherTileKey) {
    if (tile === "roc" || tile === "cma" || tile === "sft" || tile === "xbrl" || tile === "dms" || tile === "chk" || tile === "vat" || tile === "serve" || tile === "space") {
      setSuiteSubTab(tile);
      setActiveTab("compliance_suite");
    } else if (tile === "tax" || tile === "as26") {
      setItSubSection("it_computation");
      setActiveTab("statutory");
    } else if (tile === "tds") {
      setItSubSection("tds");
      setActiveTab("statutory");
    } else if (tile === "gst") {
      setActiveTab("gst");
    } else if (tile === "bal") {
      setItSubSection("balance_sheet");
      setActiveTab("statutory");
    } else if (tile === "pay") {
      setActiveTab("payroll");
    } else if (tile === "brs") {
      setActiveTab("bank");
    } else {
      setActiveTab("vouchers");
    }
  }
  useEffect(() => {
    const tid = data.activeTenant?.id;
    if (!tid) return;
    let alive = true;
    fetch(`/api/compliance/suite?tenantId=${encodeURIComponent(tid)}&profileOnly=1`)
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!alive || !j?.ok) return;
        if (j.profile?.mode) setComplianceProfile(j.profile);
        setOpenTasksCount(Number(j.openTasksCount || 0));
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [data.activeTenant?.id]);
  async function updateDashboardProfile(nextMode: DashboardMode, nextServices: ComplianceServiceKey[]) {
    const tid = data.activeTenant?.id;
    if (!tid || nextServices.length === 0) return;
    setProfileBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_profile", tenantId: tid, mode: nextMode, services: nextServices }),
      });
      const json = await res.json();
      if (res.ok && json?.store?.profile) {
        setComplianceProfile(json.store.profile);
      }
    } catch {
      // ignore transient error
    } finally {
      setProfileBusy(false);
    }
  }
  useEffect(() => {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    const t = sp.get("tab") as TabId | null;
    const rep = sp.get("report");
    const gt = sp.get("gstTab") as GstSection | null;
    const itT = sp.get("itTab") as ItTab | null;
    const prT = sp.get("payrollTab") as PayrollTab | null;
    const eid = sp.get("entityId");
    const allowed: TabId[] = ["dashboard", "vouchers", "sales_list", "purchases_list", "parties", "inventory", "bank", "financials", "registers", "stock_costing", "accounting", "master_ledger", "invoice_design", "entities", "manufacturing", "gst", "statutory", "payroll", "resources", "news", "compliance_suite"];
    const allowedGst: GstSection[] = ["returns", "reconciliation", "portal_hub", "ledgers", "computation", "eway", "einvoice", "verify_rules"];
    const allowedIt: ItTab[] = ["it_computation", "balance_sheet", "form_3cd", "tds", "tcs", "portal_hub", "other_statutory"];
    const allowedPayroll: PayrollTab[] = ["employees", "attendance", "payroll", "filing", "rules"];
    if (!t && !rep && !gt && !itT && !prT && !eid) return;
    const id = setTimeout(() => {
      if (t && allowed.includes(t)) setActiveTab(t);
      if (gt && allowedGst.includes(gt)) setGstSubSection(gt);
      if (itT && allowedIt.includes(itT)) setItSubSection(itT);
      if (prT && allowedPayroll.includes(prT)) setPayrollSubSection(prT);
      if (eid && (eid === "ALL" || /^[0-9a-f-]{36}$/i.test(eid))) setSelectedEntityId(eid);
      if (rep) {
        setReportsViewMode("hub");
        setDisplayReportId(rep);
      }
    }, 0);
    return () => clearTimeout(id);
  }, []);
  const [openReportTreeGroups, setOpenReportTreeGroups] = useState<Set<string>>(
    () => new Set(["Quick Access (Fast)", "Core Statements", "Registers", "Inventory", "Statutory", "Audit"])
  );
  const [bank2aMatches, setBank2aMatches] = useState<Array<{
    matchKey: string;
    bankVoucherNo: string;
    bankDate: string;
    bankGrossAmount: number;
    gstr2aVoucherNo: string;
    supplierName: string;
    taxableAmount: number;
    bankChargesExpenseAmount: number;
    nonTaxableDiff: number;
    cgstAmount: number;
    sgstAmount: number;
    igstAmount: number;
    isInterState: boolean;
    proposedEntrySummary: string;
  }> | null>(null);
  const [bank2aOverrides, setBank2aOverrides] = useState<Record<string, string>>({});
  const [bank2aBusy, setBank2aBusy] = useState(false);
  const [statusBanner, setStatusBanner] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [showQuickBankModal, setShowQuickBankModal] = useState(false);
  const [bankEntryPreset, setBankEntryPreset] = useState<{ entryMode?: "PAYMENT" | "RECEIPT" | "CONTRA"; contraType?: "BANK_TO_BANK" | "CASH_TO_BANK" | "BANK_TO_CASH" | "CASH_TO_CASH"; entityId?: string; counterpartyAccountId?: string; narration?: string; defaultPaymentMode?: string } | null>(null);
  const [showSubCoRecoModal, setShowSubCoRecoModal] = useState(false);
  const [busy, setBusy] = useState(false);

  const openEntryFromContext = useCallback((opts: {
    voucherType: string;
    entityId?: string;
    entityCode?: string;
    ledgerId?: string;
    ledgerName?: string;
    narration?: string;
    postingDate?: string;
  }) => {
    const vt = (opts.voucherType || "SALES").toUpperCase();
    if (
      vt === "PAYMENT" ||
      vt === "RECEIPT" ||
      vt === "CONTRA" ||
      vt === "BANK" ||
      vt === "CASH_PAYMENT" ||
      vt === "CASH_RECEIPT"
    ) {
      const isCash = vt === "CASH_PAYMENT" || vt === "CASH_RECEIPT";
      setBankEntryPreset({
        entryMode:
          vt === "RECEIPT" || vt === "CASH_RECEIPT"
            ? "RECEIPT"
            : vt === "CONTRA"
              ? "CONTRA"
              : "PAYMENT",
        entityId: opts.entityId,
        counterpartyAccountId: opts.ledgerId,
        narration: opts.narration,
        defaultPaymentMode: isCash ? "Cash" : undefined,
      });
      setShowQuickBankModal(true);
      return;
    }
    setAlteringVoucher(null);
    if (opts.entityId) setVoucherEntityId(opts.entityId);
    if (opts.postingDate && /^\d{4}-\d{2}-\d{2}$/.test(opts.postingDate)) {
      setPostingDate(opts.postingDate);
    }
    if (opts.ledgerId) {
      if (vt === "SALES" || vt === "CREDIT_NOTE") setDebitAccountId(opts.ledgerId);
      else if (vt === "PURCHASE" || vt === "DEBIT_NOTE") setCreditAccountId(opts.ledgerId);
      else setDebitAccountId(opts.ledgerId);
    }
    if (opts.ledgerName) setPartyName(opts.ledgerName);
    if (opts.narration) setNarration(opts.narration);
    if (vt === "SALES" || vt === "PURCHASE" || vt === "JOURNAL" || vt === "CREDIT_NOTE" || vt === "DEBIT_NOTE") {
      setVoucherType(vt);
    }
    setActiveTab("vouchers");
  }, []);

  // Global listener so ANY drill-down modal (GST, IT, Payroll, Executive, BS/P&L, Registers) can add/enter any voucher
  useEffect(() => {
    const handler = (ev: Event) => {
      const detail = (ev as CustomEvent<{
        voucherType?: string;
        entityId?: string;
        ledgerId?: string;
        ledgerName?: string;
        postingDate?: string;
      }>).detail;
      if (detail?.voucherType) {
        openEntryFromContext({
          voucherType: detail.voucherType,
          entityId: detail.entityId,
          ledgerId: detail.ledgerId,
          ledgerName: detail.ledgerName,
          postingDate: detail.postingDate,
        });
      }
    };
    window.addEventListener("erp:open-new-entry", handler);
    return () => window.removeEventListener("erp:open-new-entry", handler);
  }, [openEntryFromContext]);

  // Auto-dismiss entry-saved confirmation toast after 9s (user can also dismiss anytime)
  useEffect(() => {
    if (!statusBanner) return;
    const t = setTimeout(() => setStatusBanner(null), 9000);
    return () => clearTimeout(t);
  }, [statusBanner]);

  // Onboarding
  const [orgName, setOrgName] = useState("");
  const [orgLegalName, setOrgLegalName] = useState("");
  const [orgCode, setOrgCode] = useState("1000");
  const [orgPan, setOrgPan] = useState("");
  const [firstBranchName, setFirstBranchName] = useState("Main Business");
  const [firstAddress, setFirstAddress] = useState("");
  const [firstPincode, setFirstPincode] = useState("");
  const [firstBranchGst, setFirstBranchGst] = useState(false);
  const [firstGstin, setFirstGstin] = useState("");
  const [firstWorkspaceMode, setFirstWorkspaceMode] = useState<DashboardMode>("FULL_ERP");
  const [firstServices, setFirstServices] = useState<ComplianceServiceKey[]>(DEFAULT_COMPLIANCE_PROFILE.services);
  const [signupPrefilledNote, setSignupPrefilledNote] = useState(false);
  useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = window.localStorage.getItem("ea_pending_signup_profile");
      if (!raw) return;
      const parsed = JSON.parse(raw) as { mode?: DashboardMode; services?: ComplianceServiceKey[] };
      const validKeys = new Set<ComplianceServiceKey>(DEFAULT_COMPLIANCE_PROFILE.services);
      const svcs = Array.isArray(parsed.services)
        ? parsed.services.filter((k): k is ComplianceServiceKey => validKeys.has(k))
        : [];
      if (svcs.length > 0 && (parsed.mode === "FULL_ERP" || parsed.mode === "COMPLIANCE_SUITE")) {
        const id = window.setTimeout(() => {
          setFirstWorkspaceMode(parsed.mode!);
          setFirstServices(svcs);
          setFirstFeatures((p) => ({
            ...p,
            inventory: svcs.includes("erp"),
            tds: svcs.includes("tds"),
            financialAccountingAdvanced: svcs.includes("audit") || svcs.includes("cma"),
          }));
          setSignupPrefilledNote(true);
        }, 0);
        return () => window.clearTimeout(id);
      }
    } catch {
      // ignore invalid storage payload
    }
  }, []);
  const [firstConstitution, setFirstConstitution] = useState<LegalConstitutionType>("PROPRIETORSHIP");
  const [firstFeatures, setFirstFeatures] = useState({
    inventory: true,
    tds: false,
    tcs: false,
    payroll: false,
    importExport: false,
    manufacturing: false,
    costingTracking: false,
    financialAccountingAdvanced: false,
    indAsStandards: false,
    orderProcessing: false,
  });
  const [firstCurrencyCode, setFirstCurrencyCode] = useState("INR");
  const [firstCurrencySymbol, setFirstCurrencySymbol] = useState("₹");
  const [firstCurrencyName, setFirstCurrencyName] = useState("Indian Rupee");
  const [firstFyStart, setFirstFyStart] = useState("2026-04-01");
  const [firstFyEnd, setFirstFyEnd] = useState("2027-03-31");
  const [firstBooksFrom, setFirstBooksFrom] = useState("2026-04-01");
  const [authorizeSupportCoAdmin, setAuthorizeSupportCoAdmin] = useState(false);
  const [supportCoAdminEmail, setSupportCoAdminEmail] = useState("");
  const [supportCoAdminRole, setSupportCoAdminRole] = useState<"MASTER_ADMIN" | "AUDITOR">("MASTER_ADMIN");

  // New Company / Linked Branch
  const [newCoCode, setNewCoCode] = useState("CO02");
  const [newCoName, setNewCoName] = useState("");
  const [newCoLegalName, setNewCoLegalName] = useState("");
  const [newBranchName, setNewBranchName] = useState("Branch 2");
  const [newEntityRole, setNewEntityRole] = useState<EntityRoleType>("STANDALONE");
  const [newParentEntityId, setNewParentEntityId] = useState("");
  const [newPanNumber, setNewPanNumber] = useState("");
  const [newManagerEmail, setNewManagerEmail] = useState("");
  const [newCoAddress, setNewCoAddress] = useState("");
  const [newCoPincode, setNewCoPincode] = useState("");
  const [newIsGst, setNewIsGst] = useState(false);
  const [newGstin, setNewGstin] = useState("");
  const [newTan, setNewTan] = useState("");
  const [newConstitution, setNewConstitution] = useState<LegalConstitutionType>("PROPRIETORSHIP");
  const [newModules, setNewModules] = useState({
    inventory: true,
    tds: false,
    tcs: false,
    payroll: false,
    importExport: false,
    manufacturing: false,
    costingTracking: false,
    financialAccountingAdvanced: false,
    indAsStandards: false,
    orderProcessing: false,
  });
  const [newCurrencyCode, setNewCurrencyCode] = useState("INR");
  const [newCurrencySymbol, setNewCurrencySymbol] = useState("₹");
  const [newCurrencyName, setNewCurrencyName] = useState("Indian Rupee");
  const [newCoFyStart, setNewCoFyStart] = useState("2026-04-01");
  const [newCoFyEnd, setNewCoFyEnd] = useState("2027-03-31");
  const [newCoBooksFrom, setNewCoBooksFrom] = useState("2026-04-01");

  // Edit Company Master
  const [editingEntityId, setEditingEntityId] = useState<string | null>(null);
  const [editCoCode, setEditCoCode] = useState("");
  const [editCoName, setEditCoName] = useState("");
  const [editCoLegalName, setEditCoLegalName] = useState("");
  const [editBranchName, setEditBranchName] = useState("");
  const [editCoAddress, setEditCoAddress] = useState("");
  const [editCoPincode, setEditCoPincode] = useState("");
  const [editIsGst, setEditIsGst] = useState(true);
  const [editGstin, setEditGstin] = useState("");
  const [editTan, setEditTan] = useState("");
  const [editCurrencyCode, setEditCurrencyCode] = useState("INR");
  const [editCurrencySymbol, setEditCurrencySymbol] = useState("₹");
  const [editCurrencyName, setEditCurrencyName] = useState("Indian Rupee");
  const [editFyStart, setEditFyStart] = useState("2026-04-01");
  const [editFyEnd, setEditFyEnd] = useState("2027-03-31");
  const [editBooksFrom, setEditBooksFrom] = useState("2026-04-01");
  const [editBooksLockedUntil, setEditBooksLockedUntil] = useState("");
  const [editSyncLedgersEffective, setEditSyncLedgersEffective] = useState(true);
  const [entitiesSubTab, setEntitiesSubTab] = useState<"features" | "group" | "imports" | "users">("features");
  const [manageEntityId, setManageEntityId] = useState<string>("");
  const [manageEntitySearch, setManageEntitySearch] = useState<string>("");
  const [showAddCompanyDrawer, setShowAddCompanyDrawer] = useState<boolean>(false);
  const [pendingGstToggleEntity, setPendingGstToggleEntity] = useState<Entity | null>(null);

  // RBAC
  const [memberEmail, setMemberEmail] = useState("");
  const [memberRole, setMemberRole] = useState<
    "MASTER_ADMIN" | "BRANCH_MANAGER" | "DATA_ENTRY" | "AUDITOR"
  >("DATA_ENTRY");
  const [memberEntityId, setMemberEntityId] = useState<string>("");

  // Voucher Entry States (Quick Payment/Bank/Inter-Branch/Expense + Invoice Studio)
  const [voucherType, setVoucherType] = useState<
    "SALES" | "PURCHASE" | "CREDIT_NOTE" | "DEBIT_NOTE" | "BANK" | "PAYMENT" | "RECEIPT" | "JOURNAL" | "EXPENSE" | "INTER_BRANCH" | "PAYROLL" | "MANUFACTURING"
  >("SALES");
  const [voucherEntityId, setVoucherEntityId] = useState<string>(
    () =>
      initialData.workspace?.entities.find((e) => e.is_gst_registered && (e.gstin || "").trim())?.id ??
      initialData.workspace?.entities[0]?.id ??
      ""
  );
  useEffect(() => {
    const eid = new URLSearchParams(window.location.search).get("entityId");
    if (eid && /^[0-9a-f-]{36}$/i.test(eid)) {
      const id = setTimeout(() => setVoucherEntityId(eid), 0);
      return () => clearTimeout(id);
    }
  }, []);
  const [counterpartyEntityId, setCounterpartyEntityId] = useState<string>("");
  const [postingDate, setPostingDate] = useState<string>(() =>
    new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
  );
  const [partyName, setPartyName] = useState("");
  const [taxableAmount, setTaxableAmount] = useState("1000");
  const [narration, setNarration] = useState("");
  const [debitAccountId, setDebitAccountId] = useState("");
  const [creditAccountId, setCreditAccountId] = useState("");
  const [payGstMode, setPayGstMode] = useState<"NON_GST" | "GST">("NON_GST");
  const [payGstModalOpen, setPayGstModalOpen] = useState(false);
  const [payGstConfig, setPayGstConfig] = useState<GstEntryConfig | null>(null);
  const [payGstApplied, setPayGstApplied] = useState<GstComputedEntry | null>(null);
  const [payPartyDropdownOpen, setPayPartyDropdownOpen] = useState(false);
  const [payCurrencyCode, setPayCurrencyCode] = useState("INR");
  const [payExchangeRate, setPayExchangeRate] = useState("1");
  const [payForexAmount, setPayForexAmount] = useState("");
  const [payFxLoading, setPayFxLoading] = useState(false);
  const [payBillRefNo, setPayBillRefNo] = useState("");
  const [recentInspectModal, setRecentInspectModal] = useState<{ voucherId: string; mode: "view" | "alter" } | null>(null);
  const [alteringVoucher, setAlteringVoucher] = useState<Voucher | null>(null);
  const [fetchedAlterInvLines, setFetchedAlterInvLines] = useState<VoucherInventoryLine[]>([]);
  const [fetchedAlterJournalLines, setFetchedAlterJournalLines] = useState<JournalLine[]>([]);
  const [listVouchers, setListVouchers] = useState<
    Array<
      Voucher & {
        inventory_summary?: {
          lineCount: number;
          sampleItems: string[];
          altUnits: string[];
          primaryUnits: string[];
        };
      }
    > | null
  >(null);
  const [listMeta, setListMeta] = useState<{ totalCount: number; totalPages: number; page: number }>({
    totalCount: 0,
    totalPages: 1,
    page: 1,
  });
  const [listPage, setListPage] = useState(1);
  const [listSelectedIdx, setListSelectedIdx] = useState(0);
  const [ledgerSelectedIdx, setLedgerSelectedIdx] = useState(0);
  const [listLoading, setListLoading] = useState(false);

  // Additional Ledger Create/Edit directly in Accounting tab
  const [editingLedgerId, setEditingLedgerId] = useState<string | null>(null);
  const [ledgerName, setLedgerName] = useState("");
  const [ledgerCode, setLedgerCode] = useState("");
  const [ledgerGroup, setLedgerGroup] = useState<"ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE">("EXPENSE");
  const [ledgerSubGroup, setLedgerSubGroup] = useState("Indirect Expenses");
  const [ledgerEffectiveFrom, setLedgerEffectiveFrom] = useState("2026-04-01");
  const [ledgerGroupOfCompany, setLedgerGroupOfCompany] = useState("");
  const [groupOfCompanyTags, setGroupOfCompanyTags] = useState<Record<string, string>>({});
  const [pendingLedgerDocs, setPendingLedgerDocs] = useState<Array<{ docLabel: string; file: File }>>([]);
  const [pendingDocLabel, setPendingDocLabel] = useState<string>("GST Certificate");
  const [ledgerDocModal, setLedgerDocModal] = useState<{ kind: "LEDGER" | "PARTY"; id: string; name: string } | null>(null);

  useEffect(() => {
    const tId = data.activeTenant?.id;
    if (!tId) return;
    fetch(`/api/accounting/group-of-company?tenantId=${encodeURIComponent(tId)}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (j?.ok && j.tags) setGroupOfCompanyTags(j.tags as Record<string, string>);
      })
      .catch(() => {});
  }, [data.activeTenant?.id]);

  // Search filters
  const [listSearch, setListSearch] = useState("");
  const [partyFilterLedger, setPartyFilterLedger] = useState<string>("");
  const [reconAlterHighlight, setReconAlterHighlight] = useState<ReconAlterHighlight | null>(null);

  const openVoucherInStudio = useCallback(
    async (v: Voucher) => {
      const tId = data.activeTenant?.id;
      setSelectedVoucher(v);
      // Payment / Receipt / Contra / Bank vouchers use the Payment/Receipt alteration modal (not Sales/Purchase Invoice Studio)
      if (["PAYMENT", "RECEIPT", "CONTRA", "BANK"].includes(String(v.voucher_type || "").toUpperCase())) {
        setRecentInspectModal({ voucherId: v.id, mode: "alter" });
        return;
      }
      if (activeTab !== "vouchers") {
        prevTabForStudioRef.current = activeTab;
      }
      setVoucherEntityId(v.entity_id);
      const mappedType: "SALES" | "PURCHASE" | "CREDIT_NOTE" | "DEBIT_NOTE" | "JOURNAL" | "MANUFACTURING" =
        v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE"
          ? "PURCHASE"
          : v.voucher_type === "CREDIT_NOTE"
            ? "CREDIT_NOTE"
            : v.voucher_type === "DEBIT_NOTE"
              ? "DEBIT_NOTE"
              : v.voucher_type === "JOURNAL"
                ? "JOURNAL"
                : v.voucher_type === "MANUFACTURING"
                  ? "MANUFACTURING"
                  : "SALES";
      setVoucherType(mappedType);
      const localInv = (data.workspace?.voucherInventoryLines ?? []).filter((l) => l.voucher_id === v.id);
      const localJl = (data.workspace?.journalLines ?? []).filter((l) => l.voucher_id === v.id);
      setFetchedAlterInvLines(localInv);
      setFetchedAlterJournalLines(localJl);
      setAlteringVoucher(v);
      setActiveTab("vouchers");
      if (!tId) return;
      try {
        const res = await fetch(
          `/api/accounting/vouchers?tenantId=${encodeURIComponent(tId)}&voucherId=${encodeURIComponent(v.id)}`,
          { cache: "no-store" }
        );
        if (!res.ok) return;
        const json = await res.json().catch(() => ({}));
        if (Array.isArray(json.inventoryLines)) {
          setFetchedAlterInvLines(json.inventoryLines as VoucherInventoryLine[]);
        }
        if (Array.isArray(json.journalLines)) {
          setFetchedAlterJournalLines(json.journalLines as JournalLine[]);
        }
      } catch {
        // fallback to cached lines
      }
    },
    [activeTab, data.activeTenant?.id, data.workspace?.voucherInventoryLines, data.workspace?.journalLines]
  );

  const openVoucherByIdInStudio = useCallback(
    (vid: string, reconHighlight?: ReconAlterHighlight | null) => {
      if (!vid) return;
      setReconAlterHighlight(reconHighlight ?? null);
      const hit =
        (data.workspace?.vouchers ?? []).find((v) => v.id === vid) ??
        (listVouchers ?? []).find((v) => v.id === vid);
      if (hit) {
        void openVoucherInStudio(hit);
        return;
      }
      const tId = data.activeTenant?.id;
      if (!tId) return;
      void fetch(
        `/api/accounting/vouchers?tenantId=${encodeURIComponent(tId)}&voucherId=${encodeURIComponent(vid)}`,
        { cache: "no-store" }
      )
        .then((r) => (r.ok ? r.json().catch(() => null) : null))
        .then((j) => {
          if (j?.voucher) void openVoucherInStudio(j.voucher as Voucher);
        })
        .catch(() => {});
    },
    [data.activeTenant?.id, data.workspace?.vouchers, listVouchers, openVoucherInStudio]
  );

  useEffect(() => {
    const handler = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{ voucherId?: string; reconHighlight?: ReconAlterHighlight | null }>
      ).detail;
      if (detail?.voucherId) openVoucherByIdInStudio(detail.voucherId, detail.reconHighlight ?? null);
    };
    window.addEventListener("erp:open-voucher-in-studio", handler);
    return () => window.removeEventListener("erp:open-voucher-in-studio", handler);
  }, [openVoucherByIdInStudio]);

  // Server-side paginated Sales & Purchase list loader (covers all 20,000+ vouchers & Stock Item summaries)
  useEffect(() => {
    const tId = data.activeTenant?.id;
    if (!tId || (activeTab !== "sales_list" && activeTab !== "purchases_list")) return;
    let cancelled = false;
    const qs = new URLSearchParams({
      tenantId: tId,
      voucherType: activeTab === "sales_list" ? "SALES" : "PURCHASE",
      page: String(listPage),
      limit: "50",
    });
    if (selectedEntityId && selectedEntityId !== "ALL") qs.set("entityId", selectedEntityId);
    if (listSearch.trim()) qs.set("search", listSearch.trim());
    const timer = setTimeout(() => {
      setListLoading(true);
      fetch(`/api/accounting/vouchers?${qs.toString()}`, { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((json) => {
          if (cancelled || !json) return;
          setListVouchers(json.vouchers ?? []);
          setListMeta({
            totalCount: Number(json.totalCount ?? 0),
            totalPages: Number(json.totalPages ?? 1),
            page: Number(json.page ?? listPage),
          });
          setListLoading(false);
        })
        .catch(() => {
          if (!cancelled) setListLoading(false);
        });
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [data.activeTenant?.id, activeTab, listPage, selectedEntityId, listSearch]);

  // BYOS / Cloud / GST Lookup / AI
  const [byosProviders, setByosProviders] = useState<
    Array<{
      provider: "GOOGLE_DRIVE" | "ONEDRIVE" | "DROPBOX" | "VPS_SERVER";
      label: string;
      oauthConfigured: boolean;
      connection: Partial<CloudStorageConnection> | null;
    }>
  >([]);
  const [shareDocName, setShareDocName] = useState("");
  const [shareDocUrl, setShareDocUrl] = useState("");
  const [shareDocProvider, setShareDocProvider] = useState<
    "VPS_SERVER" | "GOOGLE_DRIVE" | "ONEDRIVE" | "DROPBOX" | "SHARE_URL"
  >("VPS_SERVER");
  const [byosDirectFiles, setByosDirectFiles] = useState<FileList | null>(null);
  const [gstinInlineNote, setGstinInlineNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [fnResult, setFnResult] = useState<Record<string, unknown> | null>(null);
  const [s3Objects, setS3Objects] = useState<Array<{ key: string; size: number; lastModified: string | null }>>([]);
  const [lastS3Url, setLastS3Url] = useState<string | null>(null);
  const tabHistoryRef = useRef<TabId[]>(["dashboard"]);
  const lastTrackedTabRef = useRef<TabId>("dashboard");
  const prevTabForStudioRef = useRef<TabId>("dashboard");
  const [ledgerViewer, setLedgerViewer] = useState<{
    kind: "PARTY" | "LEDGER";
    name: string;
    partyName?: string;
    accountId?: string;
  } | null>(null);
  const [ledgerFilterType, setLedgerFilterType] = useState<string>("ALL");
  const [ledgerFilterNature, setLedgerFilterNature] = useState<string>("");
  const [ledgerFilterFrom, setLedgerFilterFrom] = useState<string>("");
  const [ledgerFilterTo, setLedgerFilterTo] = useState<string>("");
  const [ledgerFilterSearch, setLedgerFilterSearch] = useState<string>("");
  const [ledgerViewerData, setLedgerViewerData] = useState<Array<{
    id?: string;
    voucherId?: string;
    entityId?: string;
    voucherNo: string;
    voucherType: string;
    voucherSubType?: string | null;
    postingDate: string;
    partyName: string;
    totalAmount: string;
    currencyCode: string;
    exchangeRate: string;
    forexAmount: string;
    debit: string;
    credit: string;
    hasLedgerLine?: boolean;
    gstReconStatus?: string | null;
    gstFilingStatus?: string | null;
    description?: string;
    note?: string;
    status?: string;
  }>>([]);
  const [ledgerViewerLoading, setLedgerViewerLoading] = useState(false);
  const [ledgerViewerTick, setLedgerViewerTick] = useState(0);
  const [ledgerViewerBusyId, setLedgerViewerBusyId] = useState<string | null>(null);
  const [ledgerViewerActionMsg, setLedgerViewerActionMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const openPartyLedgerViewer = (targetPartyName: string, explicitAccountId?: string) => {
    const clean = targetPartyName.trim();
    if (!clean) return;
    const matchedProfile = (data.workspace?.partyProfiles ?? []).find(
      (p) => p.name.trim().toLowerCase() === clean.toLowerCase()
    );
    const resolvedAccountId =
      explicitAccountId ||
      matchPartyLedgerAccountId(entityAccounts, clean, {
        partyCode: matchedProfile?.party_code,
        tallyOriginalName: matchedProfile?.tally_original_name,
        preferredRole: "ANY",
      }) ||
      matchPartyLedgerAccountId(data.workspace?.chartOfAccounts ?? [], clean, {
        partyCode: matchedProfile?.party_code,
        tallyOriginalName: matchedProfile?.tally_original_name,
        preferredRole: "ANY",
      }) ||
      undefined;
    setLedgerFilterType("ALL");
    setLedgerFilterNature("");
    setLedgerFilterFrom("");
    setLedgerFilterTo("");
    setLedgerFilterSearch("");
    setLedgerViewer({
      kind: "PARTY",
      name: clean,
      partyName: clean,
      accountId: resolvedAccountId,
    });
  };

  useEffect(() => {
    const tId = data.activeTenant?.id;
    if (!ledgerViewer || !tId) {
      queueMicrotask(() => setLedgerViewerData([]));
      return;
    }
    let cancelled = false;
    queueMicrotask(() => setLedgerViewerLoading(true));
    const qs = new URLSearchParams({
      tenantId: tId,
      historyKind: ledgerViewer.kind,
      historyName: ledgerViewer.name,
      limit: "25000",
    });
    if (ledgerViewer.accountId) qs.set("historyAccountId", ledgerViewer.accountId);
    if (selectedEntityId && selectedEntityId !== "ALL") qs.set("entityId", selectedEntityId);
    if (/^\d{4}-\d{2}-\d{2}$/.test(ledgerFilterFrom)) qs.set("fromDate", ledgerFilterFrom);
    if (/^\d{4}-\d{2}-\d{2}$/.test(ledgerFilterTo)) qs.set("toDate", ledgerFilterTo);
    fetch(`/api/accounting/vouchers?${qs.toString()}`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (cancelled) return;
        setLedgerViewerData(Array.isArray(json?.entries) ? json.entries : []);
      })
      .catch(() => {
        if (!cancelled) setLedgerViewerData([]);
      })
      .finally(() => {
        if (!cancelled) setLedgerViewerLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ledgerViewer, data.activeTenant?.id, selectedEntityId, ledgerViewerTick, ledgerFilterFrom, ledgerFilterTo]);

  useEffect(() => {
    const onToggleMenu = () => setSidebarOpen((v) => !v);
    window.addEventListener("erp:toggle-menu", onToggleMenu);
    return () => window.removeEventListener("erp:toggle-menu", onToggleMenu);
  }, []);

  useEffect(() => {
    if (activeTab === lastTrackedTabRef.current) return;
    if (activeTab === "vouchers") {
      prevTabForStudioRef.current = lastTrackedTabRef.current;
    }
    lastTrackedTabRef.current = activeTab;
    const h = tabHistoryRef.current;
    if (h[h.length - 1] !== activeTab) {
      tabHistoryRef.current = [...h, activeTab].slice(-25);
    }
    // Auto-hide menu when entering any working section; restore on Dashboard overview
    if (activeTab === "dashboard") {
      setSidebarOpen(true);
    } else {
      setSidebarOpen(false);
    }
    setMobileMenuOpen(false);
    setListSelectedIdx(0);
  }, [activeTab]);

  const stepBackTab = useCallback(() => {
    const h = tabHistoryRef.current;
    if (h.length > 1) {
      const nextHistory = h.slice(0, -1);
      const target = nextHistory[nextHistory.length - 1] ?? "dashboard";
      tabHistoryRef.current = nextHistory;
      lastTrackedTabRef.current = target;
      setActiveTab(target);
      return;
    }
    tabHistoryRef.current = ["dashboard"];
    lastTrackedTabRef.current = "dashboard";
    setActiveTab("dashboard");
  }, []);

  const [showGatewaySearch, setShowGatewaySearch] = useState(false);
  const [gatewayQuery, setGatewayQuery] = useState("");
  const [fuzzyBusy, setFuzzyBusy] = useState(false);
  const [endorsingKey, setEndorsingKey] = useState<string | null>(null);
  const [fuzzyRes, setFuzzyRes] = useState<{
    latencyMs: number;
    engine: string;
    ledgers: Array<{ id: string; entity_id: string | null; company_code: string | null; name: string; gl_code: string | null; account_group: string; sub_group: string | null; scorePct: number; inActiveEntity: boolean }>;
    parties: Array<{ id: string; entity_id: string | null; company_code: string | null; name: string; gstin: string | null; party_type: string | null; scorePct: number; inActiveEntity: boolean }>;
    items: Array<{ id: string; entity_id: string | null; company_code: string | null; name: string; sku: string | null; hsn_code: string | null; qty: number; unit: string | null; gst_rate: string | null; scorePct: number; inActiveEntity: boolean }>;
    vouchers: Array<{ id: string; entity_id: string | null; company_code: string | null; voucher_number: string; voucher_type: string; posting_date: string; party_name: string | null; total_amount: number; status: string; scorePct: number }>;
  } | null>(null);

  useEffect(() => {
    const tid = data.activeTenant?.id;
    const q = gatewayQuery.trim();
    if (!showGatewaySearch || !tid || q.length < 2) {
      setFuzzyRes(null);
      setFuzzyBusy(false);
      return;
    }
    const ctrl = new AbortController();
    const activeEnt = selectedEntityId && selectedEntityId !== "ALL" ? selectedEntityId : voucherEntityId || "";
    const timer = setTimeout(() => {
      setFuzzyBusy(true);
      const sp = new URLSearchParams({ tenantId: tid, q, includeSiblings: "1" });
      if (activeEnt) sp.set("activeEntityId", activeEnt);
      fetch(`/api/accounting/fuzzy-search?${sp.toString()}`, { signal: ctrl.signal, cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((j) => {
          if (j?.ok) {
            setFuzzyRes({
              latencyMs: Number(j.latencyMs || 0),
              engine: String(j.engine || "pg_trgm"),
              ledgers: Array.isArray(j.ledgers) ? j.ledgers : [],
              parties: Array.isArray(j.parties) ? j.parties : [],
              items: Array.isArray(j.items) ? j.items : [],
              vouchers: Array.isArray(j.vouchers) ? j.vouchers : [],
            });
          }
        })
        .catch(() => {})
        .finally(() => setFuzzyBusy(false));
    }, 180);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [showGatewaySearch, gatewayQuery, data.activeTenant?.id, selectedEntityId, voucherEntityId]);

  const handleEndorseMaster = async (kind: "LEDGER" | "ITEM", sourceId: string, name: string) => {
    const tid = data.activeTenant?.id;
    const targetEntityId =
      selectedEntityId && selectedEntityId !== "ALL"
        ? selectedEntityId
        : currentVoucherEntity?.id || entities[0]?.id || "";
    if (!tid || !targetEntityId) {
      setErrorBanner("Select a target company first to endorse this master.");
      return;
    }
    setEndorsingKey(`${kind}:${sourceId}`);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/accounting/endorse-master", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId: tid, targetEntityId, kind, sourceId }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok || !j?.ok) {
        setErrorBanner(formatApiError(j, "Failed to endorse master."));
        return;
      }
      const targetName = j.targetCompanyCode || entityMap.get(targetEntityId)?.company_code || "active company";
      setStatusBanner(
        j.alreadyExists
          ? `${kind === "LEDGER" ? "Ledger" : "Item"} "${name}" already exists in ${targetName}.`
          : `Endorsed ${kind === "LEDGER" ? "Ledger" : "Item"} "${name}" into ${targetName} (same tenant).`
      );
      await reloadWorkspace(tid, selectedEntityId, reportFromDate, reportToDate);
      if (kind === "LEDGER" && j.master?.id) {
        setLedgerViewer({ kind: "LEDGER", name, accountId: String(j.master.id) });
        setShowGatewaySearch(false);
        setGatewayQuery("");
      }
    } catch (e) {
      setErrorBanner(e instanceof Error ? e.message : "Network error endorsing master.");
    } finally {
      setEndorsingKey(null);
    }
  };
  const [ledgerMasterSearch, setLedgerMasterSearch] = useState("");
  const [showEditLogModal, setShowEditLogModal] = useState(false);
  const [editLogTargetVoucher, setEditLogTargetVoucher] = useState<Voucher | null>(null);
  const [sheetImportBusy, setSheetImportBusy] = useState(false);
  const [sheetImportFileName, setSheetImportFileName] = useState("");
  const [sheetImportDrafts, setSheetImportDrafts] = useState<NormalizedVoucherDraft[]>([]);

  const entities = useMemo(() => data.workspace?.entities ?? [], [data.workspace]);
  const entityMap = useMemo(() => new Map(entities.map((e) => [e.id, e])), [entities]);
  const currentVoucherEntity = useMemo(
    () => entities.find((e) => e.id === voucherEntityId) ?? entities[0] ?? null,
    [entities, voucherEntityId]
  );
  // eslint-disable-next-line react-hooks/preserve-manual-memoization -- preserves O(n) ledger filter memo inside large shell
  const entityAccounts = useMemo(() => {
    const all = data.workspace?.chartOfAccounts ?? [];
    if (!currentVoucherEntity) return all;
    return all.filter((a) => a.entity_id === currentVoucherEntity.id);
  }, [data.workspace, currentVoucherEntity]);

  useEffect(() => {
    if (entities.length > 0 && !entities.some((e) => e.id === voucherEntityId)) {
      const nextId =
        entities.find((e) => e.is_gst_registered && (e.gstin || "").trim())?.id ??
        entities[0].id;
      queueMicrotask(() => setVoucherEntityId(nextId));
    }
  }, [entities, voucherEntityId]);

  useEffect(() => {
    if (entityAccounts.length >= 2) {
      const isTaxOrSales = (a: (typeof entityAccounts)[number]) =>
        /\b(sales|output\s*(cgst|sgst|igst|utgst|cess)|duties\s*&?\s*tax)\b/i.test(`${a.name} ${a.sub_group || ""}`);
      const bankOrCash =
        entityAccounts.find((a) => a.is_bank_account) ||
        entityAccounts.find((a) => a.account_group === "ASSET" && /\b(bank|hdfc|icici|sbi|axis|kotak|yes bank|pnb|bob|cash)\b/i.test(`${a.name} ${a.parent_group_name || ""}`));
      const partyOrExp =
        entityAccounts.find((a) => !isTaxOrSales(a) && a.id !== bankOrCash?.id && /bank\s*charges?/i.test(a.name)) ||
        entityAccounts.find((a) => !isTaxOrSales(a) && a.id !== bankOrCash?.id && a.account_group === "EXPENSE") ||
        entityAccounts.find((a) => !isTaxOrSales(a) && a.id !== bankOrCash?.id && /creditor|supplier|payable/i.test(`${a.parent_group_name || ""} ${a.sub_group || ""}`)) ||
        entityAccounts.find((a) => !isTaxOrSales(a) && a.id !== bankOrCash?.id);
      const preferredDr = partyOrExp?.id || entityAccounts[0].id;
      const preferredCr = (bankOrCash && bankOrCash.id !== preferredDr ? bankOrCash.id : entityAccounts.find((a) => a.id !== preferredDr)?.id) || entityAccounts[1].id;
      const nextDr = !entityAccounts.some((a) => a.id === debitAccountId) ? preferredDr : null;
      const nextCr = !entityAccounts.some((a) => a.id === creditAccountId) ? preferredCr : null;
      if (nextDr || nextCr) {
        queueMicrotask(() => {
          if (nextDr) setDebitAccountId(nextDr);
          if (nextCr) setCreditAccountId(nextCr);
        });
      }
    }
  }, [entityAccounts, debitAccountId, creditAccountId]);

  const reloadWorkspace = useCallback(
    async (tenantId?: string, entityFilter?: string, fromOverride?: string, toOverride?: string) => {
      const tId = tenantId ?? data.activeTenant?.id;
      const eId = entityFilter ?? selectedEntityId;
      const params = new URLSearchParams();
      if (tId) params.set("tenantId", tId);
      if (eId && eId !== "ALL") params.set("entityId", eId);
      if (fromOverride) params.set("fromDate", fromOverride);
      if (toOverride) params.set("toDate", toOverride);

      const [res, liveRes] = await Promise.all([
        fetch(`/api/accounting/bootstrap?${params.toString()}`, { cache: "no-store" }),
        tId
          ? fetch("/api/accounting/live", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ tenantId: tId }),
            }).catch(() => null)
          : Promise.resolve(null),
      ]);
      if (!res.ok) return;
      const next = (await res.json().catch(() => null)) as WorkspacePayload | null;
      if (!next) return;
      setData(next);
      setWorkspaceRefreshSeq((s) => s + 1);

      if (liveRes && liveRes.ok) {
        const liveJson = await liveRes.json().catch(() => null);
        if (liveJson) setSealedVouchers(liveJson);
      } else if (next.activeTenant && next.activeTenant.id !== tId) {
        fetch("/api/accounting/live", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tenantId: next.activeTenant.id }),
        })
          .then((r) => (r.ok ? r.json().catch(() => null) : null))
          .then((j) => j && setSealedVouchers(j))
          .catch(() => {});
      }
    },
    [data.activeTenant?.id, selectedEntityId]
  );

  // Defer secondary BYOS/Storage fetches so initial ERP workspace hydration stays snappy
  useEffect(() => {
    const tid = data.activeTenant?.id;
    if (!tid) return;
    const timer = setTimeout(() => {
      fetch(`/api/byos/connections?tenantId=${tid}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((b) => b && setByosProviders(b.providers ?? []))
        .catch(() => {});
      fetch(`/api/accounting/storage?tenantId=${tid}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((s) => s && setS3Objects(s.objects ?? []))
        .catch(() => {});
    }, 800);
    return () => clearTimeout(timer);
  }, [data.activeTenant?.id]);

  // Real-time cross-user Master & Voucher sync (works on local VPS PostgreSQL + Cloud!)
  const liveSigRef = useRef<{ tenantId: string; sig: string }>({ tenantId: "", sig: "" });
  useEffect(() => {
    const tid = data.activeTenant?.id;
    if (!tid) return;
    let active = true;
    const checkLive = async () => {
      if (!active || document.visibilityState !== "visible") return;
      try {
        const r = await fetch(`/api/accounting/live?tenantId=${encodeURIComponent(tid)}`, { cache: "no-store" });
        if (!r.ok || !active) return;
        const j = (await r.json().catch(() => null)) as { ok?: boolean; sig?: string } | null;
        const nextSig = j?.sig || "";
        if (!nextSig) return;
        if (liveSigRef.current.tenantId !== tid || !liveSigRef.current.sig) {
          liveSigRef.current = { tenantId: tid, sig: nextSig };
          return;
        }
        if (liveSigRef.current.sig !== nextSig) {
          liveSigRef.current = { tenantId: tid, sig: nextSig };
          await reloadWorkspace(tid);
        }
      } catch {
        // Ignore transient offline hiccup
      }
    };
    void checkLive();
    const interval = setInterval(() => void checkLive(), 10000);
    const onFocusOrVis = () => {
      if (document.visibilityState === "visible") void checkLive();
    };
    window.addEventListener("focus", onFocusOrVis);
    document.addEventListener("visibilitychange", onFocusOrVis);
    return () => {
      active = false;
      clearInterval(interval);
      window.removeEventListener("focus", onFocusOrVis);
      document.removeEventListener("visibilitychange", onFocusOrVis);
    };
  }, [data.activeTenant?.id, reloadWorkspace]);

  // Dashboard Metrics
  const kpi = useMemo(() => {
    const vouchers = data.workspace?.vouchers ?? [];
    const salesTotal = vouchers
      .filter((v) => v.voucher_type === "SALES")
      .reduce((s, v) => s + Number(v.total_amount || 0), 0);
    const purchaseTotal = vouchers
      .filter((v) => v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE")
      .reduce((s, v) => s + Number(v.total_amount || 0), 0);
    const openItems = data.financials?.aging?.openItems ?? [];
    const toCollect =
      openItems
        .filter((o) => o.voucherType === "SALES")
        .reduce((s, o) => s + o.balanceDue, 0) || salesTotal;
    const toPay =
      openItems
        .filter((o) => o.voucherType === "PURCHASE" || o.voucherType === "EXPENSE")
        .reduce((s, o) => s + o.balanceDue, 0) || purchaseTotal;
    const cashClosing = data.financials?.cashFlow?.netCashClosing ?? 0;
    const outputGst = vouchers
      .filter((v) => v.voucher_type === "SALES")
      .reduce((s, v) => s + Number(v.gst_amount || 0), 0);
    const inputGst = vouchers
      .filter((v) => v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE")
      .reduce((s, v) => s + Number(v.gst_amount || 0), 0);
    return {
      salesTotal,
      purchaseTotal,
      toCollect,
      toPay,
      cashClosing,
      outputGst,
      inputGst,
      netGstPayable: outputGst - inputGst,
    };
  }, [data.workspace?.vouchers, data.financials]);

  // Combined Party Ledger across all linked companies & linked Group Ledgers (Master Company View)
  const combinedPartySummary = useMemo(() => {
    const vouchers = data.workspace?.vouchers ?? [];
    const partyMetaByName = new Map<string, { partyCode: string; groupLedgerName: string }>();
    for (const p of data.workspace?.partyProfiles ?? []) {
      const k = p.name.trim().toLowerCase();
      if (!partyMetaByName.has(k)) {
        partyMetaByName.set(k, {
          partyCode: p.party_code || p.name,
          groupLedgerName: p.group_ledger_name || "",
        });
      }
    }

    const map = new Map<
      string,
      {
        partyName: string;
        partyCode: string;
        groupLedgerName: string;
        totalSales: number;
        totalPurchases: number;
        netReceivable: number;
        companies: Set<string>;
        count: number;
      }
    >();
    for (const v of vouchers) {
      const name = (v.party_name || "Cash / General").trim();
      const meta = partyMetaByName.get(name.toLowerCase());
      const row = map.get(name) ?? {
        partyName: name,
        partyCode: meta?.partyCode || name,
        groupLedgerName: meta?.groupLedgerName || "",
        totalSales: 0,
        totalPurchases: 0,
        netReceivable: 0,
        companies: new Set<string>(),
        count: 0,
      };
      const amt = Number(v.total_amount || 0);
      if (v.voucher_type === "SALES") {
        row.totalSales += amt;
        row.netReceivable += amt;
      } else if (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") {
        row.totalPurchases += amt;
        row.netReceivable -= amt;
      }
      const ent = entityMap.get(v.entity_id);
      if (ent) row.companies.add(ent.name);
      row.count += 1;
      map.set(name, row);
    }
    return Array.from(map.values()).sort((a, b) => Math.abs(b.netReceivable) - Math.abs(a.netReceivable));
  }, [data.workspace?.vouchers, data.workspace?.partyProfiles, entityMap]);

  const linkedGroupSummary = useMemo(() => {
    const groups = new Map<
      string,
      {
        groupName: string;
        ledgers: string[];
        totalSales: number;
        totalPurchases: number;
        netReceivable: number;
      }
    >();
    for (const row of combinedPartySummary) {
      if (!row.groupLedgerName) continue;
      const key = row.groupLedgerName.trim();
      const existing = groups.get(key) ?? {
        groupName: key,
        ledgers: [],
        totalSales: 0,
        totalPurchases: 0,
        netReceivable: 0,
      };
      existing.ledgers.push(row.partyName);
      existing.totalSales += row.totalSales;
      existing.totalPurchases += row.totalPurchases;
      existing.netReceivable += row.netReceivable;
      groups.set(key, existing);
    }
    return Array.from(groups.values());
  }, [combinedPartySummary]);

  async function handleCreateTenant(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/accounting/bootstrap", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: orgName,
          legalName: orgLegalName,
          code: orgCode,
          pan: orgPan,
          initialEntityName: firstBranchName.trim() ? `${orgName} (${firstBranchName.trim()})` : orgName,
          initialBranchName: firstBranchName,
          address: firstAddress,
          pincode: firstPincode,
          isGstRegistered: firstBranchGst,
          enableTds: firstFeatures.tds,
          enableTcs: firstFeatures.tcs,
          legalConstitution: firstConstitution,
          selectedFeatures: {
            ...firstFeatures,
            editLog: requiresMandatoryEditLog(firstConstitution) ? true : true,
          },
          gstin: firstBranchGst ? firstGstin : "",
          booksBeginningFrom: firstBooksFrom || firstFyStart,
          financialYearStart: firstFyStart,
          financialYearEnd: firstFyEnd,
          primaryCurrency: {
            code: firstCurrencyCode.trim().toUpperCase() || "INR",
            symbol: firstCurrencySymbol.trim() || "₹",
            name: firstCurrencyName.trim() || "Indian Rupee",
          },
          supportCoAdminConsent: authorizeSupportCoAdmin,
          supportCoAdminEmail: authorizeSupportCoAdmin ? supportCoAdminEmail.trim().toLowerCase() : "",
          supportCoAdminRole,
          workspaceMode: firstWorkspaceMode,
          enabledServices: firstServices,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to create business");
      setComplianceProfile({ mode: firstWorkspaceMode, services: firstServices, updatedAt: new Date().toISOString() });
      try {
        window.localStorage.removeItem("ea_pending_signup_profile");
      } catch {
        // ignore
      }
      setSignupPrefilledNote(false);
      setOrgName("");
      setOrgLegalName("");
      setFirstAddress("");
      setFirstPincode("");
      setAuthorizeSupportCoAdmin(false);
      setSupportCoAdminEmail("");
      setStatusBanner(`Created Business "${json.tenant.name}"!`);
      await reloadWorkspace(json.tenant.id, "ALL");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Error");
    } finally {
      setBusy(false);
    }
  }

  async function handleAutoFetchGstinForOnboarding(
    gstinVal: string,
    mode: "local" | "api" = "local"
  ) {
    const cleanGstin = gstinVal.trim().toUpperCase();
    if (!cleanGstin) return;
    if (cleanGstin.length >= 12) setOrgPan(cleanGstin.slice(2, 12));
    setFirstBranchGst(false);
    setBusy(true);
    setErrorBanner(null);
    setGstinInlineNote(null);
    try {
      const tParam = data.activeTenant?.id ? `&tenantId=${encodeURIComponent(data.activeTenant.id)}` : "";
      const res = await fetch(
        `/api/gst/lookup?gstin=${encodeURIComponent(cleanGstin)}&mode=${mode}${tParam}`
      );
      const json = await res.json().catch(() => ({}));
      if (json.pan) setOrgPan(String(json.pan));
      if (json.stateName) setFirstBranchName(String(json.stateName));

      if (json.ok) {
        const companyName = String(json.tradeName || json.legalName || "").trim();
        const personName = String(json.legalName || "").trim();
        if (companyName) setOrgName(companyName);
        if (personName) setOrgLegalName(personName);
        if (json.address) setFirstAddress(String(json.address));
        if (json.pincode) setFirstPincode(String(json.pincode));

        const src = String(json.source || "").toUpperCase();
        if (companyName) {
          const msg = `${src.includes("CACHE") ? "Auto-Fetch (Cache)" : "API Key Verified"}: ${companyName}${personName && personName !== companyName ? ` (Prop/Legal: ${personName})` : ""}`;
          setStatusBanner(msg);
          setGstinInlineNote({ ok: true, text: msg });
        } else {
          const msg =
            String(json.captchaNote || "") ||
            `PAN (${json.pan || cleanGstin.slice(2, 12)}) & State (${json.stateName || "Valid"}) decoded at ₹0. Click "API Key" once to fetch & permanently cache Trade Name and Address.`;
          setStatusBanner(msg);
          setGstinInlineNote({ ok: true, text: msg });
        }
      } else {
        const errMsg = String(json.error || "GSTIN lookup failed");
        setErrorBanner(errMsg);
        setGstinInlineNote({ ok: false, text: errMsg });
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "GSTIN lookup request failed";
      setErrorBanner(errMsg);
      setGstinInlineNote({ ok: false, text: errMsg });
    } finally {
      setBusy(false);
    }
  }

  async function handleAutoFetchGstinForNewEntity(
    gstinVal: string,
    mode: "local" | "api" = "local"
  ) {
    const cleanGstin = gstinVal.trim().toUpperCase();
    if (!cleanGstin) return;
    setNewIsGst(false);
    setBusy(true);
    setErrorBanner(null);
    setGstinInlineNote(null);
    try {
      const tParam = data.activeTenant?.id ? `&tenantId=${encodeURIComponent(data.activeTenant.id)}` : "";
      const res = await fetch(
        `/api/gst/lookup?gstin=${encodeURIComponent(cleanGstin)}&mode=${mode}${tParam}`
      );
      const json = await res.json().catch(() => ({}));
      if (json.stateName) setNewBranchName(String(json.stateName));
      if (json.ok) {
        const companyName = String(json.tradeName || json.legalName || "").trim();
        const personName = String(json.legalName || "").trim();
        if (companyName) setNewCoName(companyName);
        if (personName) setNewCoLegalName(personName);
        if (json.address) setNewCoAddress(String(json.address));
        if (json.pincode) setNewCoPincode(String(json.pincode));

        if (companyName) {
          const msg = `Auto-filled Linked Company (${mode === "api" ? "API Key" : "Cache"}): ${companyName}${personName && personName !== companyName ? ` (Prop/Legal: ${personName})` : ""}`;
          setStatusBanner(msg);
          setGstinInlineNote({ ok: true, text: msg });
        } else {
          const msg = `PAN (${json.pan || cleanGstin.slice(2, 12)}) & State (${json.stateName || "Valid"}) decoded at ₹0. Click "API Key" once to fetch full Trade Name & Address.`;
          setStatusBanner(msg);
          setGstinInlineNote({ ok: true, text: msg });
        }
      } else {
        const errMsg = String(json.error || "GSTIN lookup failed");
        setErrorBanner(errMsg);
        setGstinInlineNote({ ok: false, text: errMsg });
      }
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "GSTIN lookup request failed";
      setErrorBanner(errMsg);
      setGstinInlineNote({ ok: false, text: errMsg });
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateEntity(e: React.FormEvent) {
    e.preventDefault();
    if (!data.activeTenant) return;
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/accounting/entities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: data.activeTenant.id,
          parentEntityId:
            newEntityRole === "STANDALONE" || newEntityRole === "PARENT_HOLDING"
              ? null
              : newParentEntityId || null,
          entityRole: newEntityRole,
          panNumber: newPanNumber.trim().toUpperCase(),
          managerEmail: newManagerEmail.trim(),
          companyCode: newCoCode,
          name: newCoName,
          legalName: newCoLegalName,
          branchName: newBranchName,
          address: newCoAddress,
          pincode: newCoPincode,
          isGstRegistered: newIsGst,
          enableTds: newModules.tds,
          enableTcs: newModules.tcs,
          legalConstitution: newConstitution,
          selectedFeatures: {
            ...newModules,
            editLog: requiresMandatoryEditLog(newConstitution) ? true : true,
          },
          gstin: newIsGst ? newGstin : "",
          tanNumber: newModules.tds ? newTan : "",
          booksBeginningFrom: newCoBooksFrom || newCoFyStart,
          financialYearStart: newCoFyStart,
          financialYearEnd: newCoFyEnd,
          primaryCurrency: {
            code: newCurrencyCode.trim().toUpperCase() || "INR",
            symbol: newCurrencySymbol.trim() || "₹",
            name: newCurrencyName.trim() || "Indian Rupee",
          },
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to add company");
      setNewCoName("");
      setNewCoLegalName("");
      setNewCoAddress("");
      setNewCoPincode("");
      setNewPanNumber("");
      setNewManagerEmail("");
      const nextCount = entities.length + 1;
      const coMsg =
        newEntityRole === "STANDALONE"
          ? `Added independent company "${json.entity.name}"! Link to a parent/subsidiary anytime if needed.`
          : `Added "${json.entity.name}" (${newEntityRole})! Inter-company accounts configured across ${nextCount} entities.`;
      setStatusBanner(coMsg);
      dispatch(
        notifySaveSuccess({
          kind: "COMPANY",
          title: `Company "${json.entity.name}" Created ✓`,
          subtitle: `Code: ${json.entity.company_code} • Role: ${json.entity.entity_role || newEntityRole}`,
          nextStepLabel: newEntityRole === "STANDALONE" ? "Independent Books Ready" : "Corporate Hierarchy Linked",
        })
      );
      await reloadWorkspace(data.activeTenant.id, "ALL");
      setSelectedEntityId("ALL");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Error");
    } finally {
      setBusy(false);
    }
  }

  async function handleLinkHierarchy(payload: {
    childEntityId: string;
    parentEntityId: string | null;
    entityRole: EntityRoleType;
    panNumber?: string;
    relationshipNote?: string;
  }) {
    if (!data.activeTenant) return;
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/accounting/entities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "link_hierarchy",
          tenantId: data.activeTenant.id,
          ...payload,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to update hierarchy link");
      setStatusBanner(
        `Updated corporate link for "${json.entity?.name || "Company"}" -> ${payload.entityRole}.`
      );
      await reloadWorkspace();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Hierarchy link failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleLinkTenants(payload: {
    childTenantId: string;
    parentTenantId: string | null;
    relationshipRole: "STANDALONE" | "PARENT_HOLDING" | "SUBSIDIARY" | "MAIN_BRANCH";
  }) {
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/accounting/entities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "link_tenants", ...payload }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to link organizations");
      setStatusBanner(`Updated group organization link (${payload.relationshipRole}).`);
      await reloadWorkspace();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Organization link failed");
    } finally {
      setBusy(false);
    }
  }

  function openEditEntity(ent: Entity) {
    if (editingEntityId === ent.id) {
      setEditingEntityId(null);
      return;
    }
    const flags = parseEntityFeatures(ent.feature_flags, ent.is_gst_registered);
    setEditingEntityId(ent.id);
    setEditCoCode(ent.company_code || "");
    setEditCoName(ent.name || "");
    setEditCoLegalName(flags.legalName || "");
    setEditBranchName(ent.branch_name || "");
    setEditCoAddress(ent.address || "");
    setEditCoPincode(ent.pincode || "");
    setEditIsGst(Boolean(ent.is_gst_registered));
    setEditGstin(ent.gstin || "");
    setEditTan(ent.tan_number || "");
    setEditCurrencyCode(flags.primaryCurrency?.code ?? "INR");
    setEditCurrencySymbol(flags.primaryCurrency?.symbol ?? "₹");
    setEditCurrencyName(flags.primaryCurrency?.name ?? "Indian Rupee");
    setEditFyStart(ent.financial_year_start || "2026-04-01");
    setEditFyEnd(ent.financial_year_end || "2027-03-31");
    setEditBooksFrom(ent.books_beginning_from || ent.financial_year_start || "2026-04-01");
    setEditBooksLockedUntil(flags.booksLockedUntil || "");
    setEditSyncLedgersEffective(true);
  }

  async function handleSaveEditEntity(e: React.FormEvent) {
    e.preventDefault();
    if (!data.activeTenant || !editingEntityId) return;
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/accounting/entities", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: data.activeTenant.id,
          entityId: editingEntityId,
          companyCode: editCoCode,
          name: editCoName,
          branchName: editBranchName,
          address: editCoAddress,
          pincode: editCoPincode,
          isGstRegistered: editIsGst,
          gstin: editGstin,
          tanNumber: editTan,
          financialYearStart: editFyStart,
          financialYearEnd: editFyEnd,
          booksBeginningFrom: editBooksFrom,
          syncLedgersEffectiveFrom: editSyncLedgersEffective,
          featureFlags: {
            legalName: editCoLegalName,
            booksLockedUntil: editBooksLockedUntil.trim(),
            primaryCurrency: {
              code: editCurrencyCode.trim().toUpperCase() || "INR",
              symbol: editCurrencySymbol.trim() || "₹",
              name: editCurrencyName.trim() || "Indian Rupee",
            },
          },
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to update Company Master");
      const syncedCount = Number(json.syncedLedgersCount || 0);
      const editMsg = `Updated Company Master "${editCoName}" (FY ${editFyStart} to ${editFyEnd}, Books From ${editBooksFrom})${
        syncedCount > 0 ? ` • Auto-synced ${syncedCount} ledgers' default effective date.` : ""
      }`;
      setStatusBanner(editMsg);
      dispatch(
        notifySaveSuccess({
          kind: "COMPANY",
          title: `Company Master "${editCoName}" Saved ✓`,
          subtitle: `FY: ${editFyStart} → ${editFyEnd} • Books From: ${editBooksFrom}${
            syncedCount > 0 ? ` (${syncedCount} ledgers synced)` : ""
          }`,
          nextStepLabel: "Updated Company Settings Active",
        })
      );
      setEditingEntityId(null);
      await reloadWorkspace();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Failed to update Company Master");
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleGst(entity: Entity) {
    if (!data.activeTenant) return;
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/accounting/entities", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: data.activeTenant.id,
          entityId: entity.id,
          isGstRegistered: !entity.is_gst_registered,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorBanner(typeof json.error === "string" && json.error ? json.error : `Failed to update GST status (HTTP ${res.status})`);
        return;
      }
      setStatusBanner(
        `Updated "${entity.name}" to ${!entity.is_gst_registered ? "GST Registered" : "Non-GST"}`
      );
      await reloadWorkspace();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Network error updating GST status");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateAdditionalLedger(e: React.FormEvent) {
    e.preventDefault();
    if (!data.activeTenant || !currentVoucherEntity || !ledgerName.trim()) return;
    setBusy(true);
    setErrorBanner(null);
    const defaultBooksDate = currentVoucherEntity.books_beginning_from || data.activeTenant.books_beginning_from || "2026-04-01";
    try {
      const isEdit = Boolean(editingLedgerId);
      const res = await fetch("/api/accounting/accounts", {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isEdit ? { accountId: editingLedgerId } : {}),
          tenantId: data.activeTenant.id,
          entityId: currentVoucherEntity.id,
          name: ledgerName.trim(),
          glCode: ledgerCode.trim() || undefined,
          accountGroup: ledgerGroup,
          subGroup: ledgerSubGroup.trim() || "Other",
          effectiveFrom: ledgerEffectiveFrom || defaultBooksDate,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to save ledger");
      // Persist optional Group of Company tag (links parties across different PANs/subsidiaries)
      const gName = ledgerGroupOfCompany.trim();
      if (json.account?.id && (gName || groupOfCompanyTags[json.account.id] || groupOfCompanyTags[json.account.name.trim().toLowerCase()])) {
        await fetch("/api/accounting/group-of-company", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenantId: data.activeTenant.id,
            accountId: json.account.id,
            groupOfCompany: gName,
          }),
        }).catch(() => {});
        setGroupOfCompanyTags((prev) => {
          const next = { ...prev };
          if (gName) next[json.account.id] = gName;
          else delete next[json.account.id];
          return next;
        });
      }
      setEditingLedgerId(null);
      let uploadedDocCount = 0;
      if (json.account?.id && pendingLedgerDocs.length > 0) {
        for (const item of pendingLedgerDocs) {
          const fd = new FormData();
          fd.append("tenantId", data.activeTenant.id);
          fd.append("entityId", currentVoucherEntity.id);
          fd.append("masterKind", "LEDGER");
          fd.append("masterId", json.account.id);
          fd.append("docLabel", item.docLabel || "KYC Document");
          fd.append("file", item.file);
          const docRes = await fetch("/api/accounting/master-docs", { method: "POST", body: fd }).catch(() => null);
          if (docRes?.ok) uploadedDocCount += 1;
        }
        setPendingLedgerDocs([]);
      }
      setLedgerName("");
      setLedgerCode("");
      setLedgerGroupOfCompany("");
      setLedgerEffectiveFrom(defaultBooksDate);
      const ledgerMsg = `${isEdit ? "Updated" : "Created"} Ledger "${json.account.name}" (${json.account.gl_code}) • Effective: ${formatDateDdMmYy(json.account.effective_from || defaultBooksDate)}${uploadedDocCount > 0 ? ` • ${uploadedDocCount} doc(s) attached ✓` : ""}`;
      setStatusBanner(ledgerMsg);
      dispatch(
        notifySaveSuccess({
          kind: "LEDGER",
          title: `Ledger "${json.account.name}" Saved ✓`,
          subtitle: `Code: ${json.account.gl_code} • Effective: ${formatDateDdMmYy(json.account.effective_from || defaultBooksDate)}`,
          nextStepLabel: "Ready for Voucher & Reporting",
        })
      );
      await reloadWorkspace();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Ledger save failed");
    } finally {
      setBusy(false);
    }
  }

  function openPayGstConfig(
    presetNature?:
      | "GST_EXPENSE_PAYMENT"
      | "BANK_CHARGES_PAYMENT"
      | "PURCHASE_TAX_INVOICE_PAY"
      | "IMPORT_DUTY_PAYMENT"
  ) {
    setPayGstMode("GST");
    if (voucherType === "BANK" || voucherType === "EXPENSE" || voucherType === "RECEIPT") {
      setVoucherType("PAYMENT");
    }
    const matchedParty = partyName.trim()
      ? (data.workspace?.partyProfiles ?? []).find(
          (p) => p.name.trim().toLowerCase() === partyName.trim().toLowerCase()
        ) ?? null
      : null;
    setPayGstConfig((prev) => {
      if (prev && (!presetNature || prev.nature === presetNature)) return prev;
      return createDefaultGstConfig({
        mode: "PAYMENT",
        accounts: entityAccounts,
        entityGstin: currentVoucherEntity?.gstin,
        entityState: currentVoucherEntity?.state_code ? getGstStateName(currentVoucherEntity.state_code) : null,
        postingDate,
        initialNature: presetNature ?? "GST_EXPENSE_PAYMENT",
        initialParty: matchedParty,
        initialPartyName: partyName,
        initialAmount: taxableAmount,
        initialNarration: narration,
      });
    });
    setPayGstModalOpen(true);
  }

  async function fetchPayAs11Rate(targetCurr: string, targetDate: string) {
    if (!targetCurr || targetCurr === "INR") {
      setPayExchangeRate("1");
      return;
    }
    setPayFxLoading(true);
    try {
      const qs = new URLSearchParams({
        from: targetCurr,
        to: "INR",
        date: targetDate || postingDate,
      });
      if (data.activeTenant?.id) qs.set("tenantId", data.activeTenant.id);
      const res = await fetch(`/api/forex/as11-rate?${qs.toString()}`);
      const json = await res.json().catch(() => ({}));
      if (res.ok && Number(json.rate) > 0) {
        const rateStr = Number(json.rate).toFixed(4);
        setPayExchangeRate(rateStr);
        const fxAmt = Number(payForexAmount);
        if (fxAmt > 0 && !(payGstMode === "GST" && payGstApplied)) {
          setTaxableAmount((fxAmt * Number(json.rate)).toFixed(2));
        }
        setStatusBanner(`AS-11 spot rate fetched: 1 ${targetCurr} = ₹${rateStr} (${json.effectiveRateDate || targetDate})`);
      }
    } catch {
      // keep manual rate
    } finally {
      setPayFxLoading(false);
    }
  }

  async function handleQuickVoucherPost(e: React.FormEvent) {
    e.preventDefault();
    if (!data.activeTenant || !currentVoucherEntity) return;
    const gstMeta = payGstMode === "GST" ? payGstApplied : null;
    if (!gstMeta && (!debitAccountId || !creditAccountId)) return;
    setBusy(true);
    setErrorBanner(null);
    const fxCurr = payCurrencyCode.trim().toUpperCase() || "INR";
    const isFx = fxCurr !== "INR";
    const fxRate = isFx ? Math.max(0.0001, Number(payExchangeRate) || 1) : 1;
    const enteredFxAmt = isFx ? Math.max(0, Number(payForexAmount) || 0) : 0;
    const total = gstMeta
      ? gstMeta.totalDebit
      : isFx && enteredFxAmt > 0
        ? Number((enteredFxAmt * fxRate).toFixed(2))
        : Math.max(0, Number(taxableAmount) || 0);
    const resolvedFxAmt = isFx ? (enteredFxAmt > 0 ? enteredFxAmt : Number((total / fxRate).toFixed(4))) : 0;
    const fxTag = isFx ? ` [${fxCurr} ${resolvedFxAmt.toFixed(2)} @ ₹${fxRate.toFixed(4)}]` : "";
    const effectiveVoucherType = gstMeta ? "PAYMENT" : voucherType;
    try {
      const res = await fetch("/api/accounting/vouchers", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId: data.activeTenant.id,
          entityId: currentVoucherEntity.id,
          counterpartyEntityId:
            effectiveVoucherType === "INTER_BRANCH" && counterpartyEntityId ? counterpartyEntityId : null,
          voucherType: effectiveVoucherType,
          postingDate,
          paymentTermsDays: 30,
          currencyCode: fxCurr,
          exchangeRate: fxRate,
          forexAmount: resolvedFxAmt,
          narration: `${narration || gstMeta?.autoNarration || ""}${fxTag}`.trim(),
          partyName: (gstMeta ? payGstConfig?.partyName?.trim() : "") || partyName || effectiveVoucherType,
          ...(gstMeta
            ? {
                voucherSubType: gstMeta.voucherSubType,
                partyGstin: isGstinApplicableForRegType(gstMeta.gstRegistrationType)
                  ? payGstConfig?.partyGstin?.trim() || ""
                  : "",
                placeOfSupply: payGstConfig?.placeOfSupply || "",
                supplierInvoiceNo: payGstConfig?.referenceNo?.trim() || "",
                supplierInvoiceDate: payGstConfig?.referenceDate || postingDate,
                gstRegistrationType: gstMeta.gstRegistrationType,
                countryOfResidence: gstMeta.countryOfResidence,
                paymentTermsDays: gstMeta.paymentTermsDays,
                taxableAmount: gstMeta.taxableAmount,
                gstAmount: gstMeta.gstAmount,
                igstAmount: gstMeta.igstAmount,
                cgstAmount: gstMeta.cgstAmount,
                sgstAmount: gstMeta.sgstAmount,
                cessAmount: gstMeta.cessAmount,
                isImport: gstMeta.isImport,
                billOfEntryNo: gstMeta.isImport ? payGstConfig?.billOfEntryNo?.trim() || "" : "",
                billOfEntryDate: gstMeta.isImport ? payGstConfig?.billOfEntryDate || "" : "",
                portCode: gstMeta.isImport ? payGstConfig?.portCode?.trim().toUpperCase() || "" : "",
                assessableValue: gstMeta.assessableValue,
                isRcm: gstMeta.isRcm,
                isEligibleForItc: gstMeta.isImport || payGstConfig?.isEligibleForItc !== false,
                gstReturnSection: gstMeta.gstReturnSection,
                ...(gstMeta.billAllocations.length > 0
                  ? { billAllocations: gstMeta.billAllocations }
                  : {}),
                lines: gstMeta.lines.map((l) => ({
                  accountId: l.accountId,
                  debit: l.debit,
                  credit: l.credit,
                  hsnCode: l.hsnCode,
                  gstRate: l.gstRate,
                  isRcm: l.isRcm,
                  isPartyLedger: l.isPartyLedger,
                  currencyCode: fxCurr,
                  exchangeRate: fxRate,
                  forexAmount: isFx ? Number(((Math.max(l.debit, l.credit)) / fxRate).toFixed(4)) : 0,
                  itemDescription: l.itemDescription,
                  description: l.description,
                })),
              }
            : (() => {
                const matchedPayParty = partyName.trim()
                  ? (data.workspace?.partyProfiles ?? []).find(
                      (p) => p.name.trim().toLowerCase() === partyName.trim().toLowerCase()
                    )
                  : undefined;
                const reg = matchedPayParty
                  ? normalizePartyRegType(
                      matchedPayParty.gst_registration_type,
                      matchedPayParty.gstin,
                      matchedPayParty.country_of_residence
                    )
                  : "Unregistered";
                return {
                  partyGstin: matchedPayParty && isGstinApplicableForRegType(reg) ? (matchedPayParty.gstin || "").trim().toUpperCase() : "",
                  gstRegistrationType: reg,
                  placeOfSupply: matchedPayParty?.state || "",
                  countryOfResidence: matchedPayParty?.country_of_residence || "India",
                  ...(payBillRefNo.trim()
                    ? {
                        supplierInvoiceNo: payBillRefNo.trim(),
                        supplierInvoiceDate: postingDate,
                        billAllocations: [
                          {
                            accountId: effectiveVoucherType === "RECEIPT" ? creditAccountId : debitAccountId,
                            partyName: partyName || effectiveVoucherType,
                            billName: payBillRefNo.trim(),
                            billType: "Agst Ref" as const,
                            billDate: postingDate,
                            amount: total,
                            drCr: (effectiveVoucherType === "RECEIPT" ? "CR" : "DR") as "DR" | "CR",
                          },
                        ],
                      }
                    : {}),
                  taxableAmount: total,
                  gstAmount: 0,
                  lines: [
                    {
                      accountId: debitAccountId,
                      debit: total,
                      credit: 0,
                      currencyCode: fxCurr,
                      exchangeRate: fxRate,
                      forexAmount: resolvedFxAmt,
                      description: `${effectiveVoucherType}: ${narration || partyName}${fxTag}`,
                    },
                    {
                      accountId: creditAccountId,
                      debit: 0,
                      credit: total,
                      currencyCode: fxCurr,
                      exchangeRate: fxRate,
                      forexAmount: resolvedFxAmt,
                      description: `Offset (${effectiveVoucherType})${fxTag}`,
                    },
                  ],
                };
              })()),
          tdsAmount: 0,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Voucher failed");
      setNarration("");
      setPayGstApplied(null);
      setPayGstConfig(null);
      setPayGstMode("NON_GST");
      setPayForexAmount("");
      setPayBillRefNo("");
      setStatusBanner(`Your entry has been saved successfully ✓ — ${gstMeta ? (gstMeta.isImport ? "Import GST " : "GST ") : ""}${json.voucher.voucher_number} (₹${fmt(total)}${fxTag})`);
      await reloadWorkspace();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Voucher error");
    } finally {
      setBusy(false);
    }
  }

  async function handleConnectByos(provider: "GOOGLE_DRIVE" | "ONEDRIVE" | "DROPBOX" | "VPS_SERVER") {
    if (!data.activeTenant) return;
    if (provider === "VPS_SERVER") {
      setShareDocProvider("VPS_SERVER");
      setStatusBanner("VPS Server Storage is always active — upload Sales/Purchase/JV files directly below.");
      return;
    }
    try {
      const res = await fetch("/api/byos/connections", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId: data.activeTenant.id, provider, mode: "oauth_url" }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorBanner(json.error ?? `Cloud storage connection failed (HTTP ${res.status})`);
        return;
      }
      if (json.authUrl) {
        window.location.assign(json.authUrl);
      } else {
        const saveRes = await fetch("/api/byos/connections", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenantId: data.activeTenant.id,
            provider,
            mode: "save_folder",
            rootFolderPath: "/Accounting_Docs/FY_2026-27",
          }),
        });
        if (!saveRes.ok) {
          const sj = await saveRes.json().catch(() => ({}));
          setErrorBanner(sj.error ?? `Could not configure ${provider} folder (HTTP ${saveRes.status})`);
          return;
        }
        setStatusBanner(json.message ?? `${provider} folder configured.`);
        await reloadWorkspace();
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Network error connecting cloud storage");
    }
  }

  async function handleAttachToSelected(e: React.FormEvent) {
    e.preventDefault();
    if (!data.activeTenant || !selectedVoucher) return;
    const hasFiles = Boolean(byosDirectFiles && byosDirectFiles.length > 0 && shareDocProvider !== "SHARE_URL");
    if (!hasFiles && (!shareDocName || !shareDocUrl)) return;
    setBusy(true);
    try {
      if (hasFiles && byosDirectFiles) {
        const fd = new FormData();
        fd.set("tenantId", data.activeTenant.id);
        fd.set("entityId", selectedVoucher.entity_id);
        fd.set("voucherId", selectedVoucher.id);
        fd.set("provider", shareDocProvider);
        Array.from(byosDirectFiles).forEach((f) => fd.append("files", f));
        const res = await fetch("/api/byos/attach", { method: "POST", body: fd });
        const err = res.ok ? null : await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(typeof err?.error === "string" ? err.error : "Upload failed");
        setByosDirectFiles(null);
        setStatusBanner(`Uploaded file(s) to ${shareDocProvider} for ${selectedVoucher.voucher_number}`);
      } else {
        const res = await fetch("/api/byos/attach", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenantId: data.activeTenant.id,
            entityId: selectedVoucher.entity_id,
            voucherId: selectedVoucher.id,
            attachments: [{ provider: shareDocProvider, fileName: shareDocName, webViewLink: shareDocUrl }],
          }),
        });
        if (!res.ok) throw new Error("Failed to attach link");
        setShareDocName("");
        setShareDocUrl("");
        setStatusBanner(`Attached ${shareDocProvider} link to ${selectedVoucher.voucher_number}`);
      }
      await reloadWorkspace();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Attach failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleAssignMember(e: React.FormEvent) {
    e.preventDefault();
    if (!data.activeTenant) return;
    setBusy(true);
    try {
      const isMasterOrMgr = memberRole === "MASTER_ADMIN" || memberRole === "BRANCH_MANAGER";
      const res = await fetch("/api/accounting/entities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "assign_member",
          tenantId: data.activeTenant.id,
          entityId: memberEntityId || null,
          userEmail: memberEmail.trim().toLowerCase(),
          role: memberRole,
          canCreateVoucher: memberRole !== "AUDITOR",
          canPostVoucher: isMasterOrMgr,
          canDeleteVoucher: memberRole === "MASTER_ADMIN",
          canViewConsolidated: memberRole === "MASTER_ADMIN" || memberRole === "AUDITOR",
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to invite user");
      setMemberEmail("");
      setStatusBanner(`Assigned ${memberRole} access to ${json.member.user_email}`);
      await reloadWorkspace();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "RBAC error");
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeMember(memberId: string, memberEmailLabel: string) {
    if (!data.activeTenant) return;
    if (!window.confirm(`Revoke workspace access for ${memberEmailLabel}?`)) return;
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch("/api/accounting/entities", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "revoke_member",
          tenantId: data.activeTenant.id,
          memberId,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error ?? "Failed to revoke access");
      setStatusBanner(`Revoked workspace access for ${memberEmailLabel}`);
      await reloadWorkspace();
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Revoke RBAC error");
    } finally {
      setBusy(false);
    }
  }

  async function handleRunLedgerFunction() {
    if (!data.activeTenant) return;
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch(`/api/accounting/ledger-engine?tenantId=${encodeURIComponent(data.activeTenant.id)}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorBanner(typeof json.error === "string" && json.error ? json.error : `Ledger engine refresh failed (HTTP ${res.status})`);
        return;
      }
      setFnResult(json);
      setStatusBanner("Consolidated Master Ledger refreshed via Neon Function!");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Network error refreshing Master Ledger");
    } finally {
      setBusy(false);
    }
  }

  async function handleArchiveAuditPack() {
    if (!data.activeTenant) return;
    setBusy(true);
    setErrorBanner(null);
    try {
      const res = await fetch(`/api/accounting/reports?tenantId=${encodeURIComponent(data.activeTenant.id)}&archive=true`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        setErrorBanner(json.error ?? `Archive failed (HTTP ${res.status})`);
        return;
      }
      if (json.archivedAsset?.viewUrl) {
        setLastS3Url(json.archivedAsset.viewUrl);
        setStatusBanner(`Archived Audit Pack (${json.archivedAsset.key})`);
        await reloadWorkspace();
      }
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Network error archiving audit pack");
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOut() {
    try {
      await authClient.signOut();
    } catch {
      // proceed to sign-in redirect even if session cleanup returns transient error
    }
    // Intentional full reload after sign-out so Redux/React state is purged completely
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.assign("/auth/sign-in");
  }

  const tenantModuleSummary = useMemo(() => {
    const list = entities.map((e) => parseEntityFeatures(e.feature_flags, e.is_gst_registered));
    return {
      gst: list.some((f) => f.gst || f.ewayBill),
      statutory: list.some((f) => f.tds || f.tcs || f.incomeTax || f.form3cdAudit),
      form3cdAudit: list.some((f) => f.form3cdAudit),
      editLog: list.some((f) => f.editLog),
      payroll: list.some((f) => f.payroll),
      orderProcessing: list.some((f) => f.orderProcessing),
      costingOrBudget: list.some((f) => f.costingTracking || f.budgetControl),
      manufacturing: list.some(
        (f) => f.manufacturing || f.bom || f.jobWork || f.batchTracking || f.costingTracking || f.budgetControl
      ),
    };
  }, [entities]);

  const currentEntityFlags = useMemo(
    () =>
      currentVoucherEntity
        ? parseEntityFeatures(currentVoucherEntity.feature_flags, currentVoucherEntity.is_gst_registered)
        : null,
    [currentVoucherEntity]
  );

  const selectedAttachments = useMemo(() => {
    if (!selectedVoucher) return [];
    return (data.workspace?.attachments ?? []).filter((a) => a.voucher_id === selectedVoucher.id);
  }, [data.workspace, selectedVoucher]);

  const isMainUser =
    data.access?.role === "MASTER_ADMIN" ||
    Boolean(data.activeTenant?.owner_user_id && data.activeTenant.owner_user_id === data.user?.id);

  const navSections: Array<{
    title: string;
    items: Array<{ id: TabId; label: string; icon: typeof LayoutDashboard }>;
  }> = [
    {
      title: "1. DASHBOARD",
      items: [
        { id: "dashboard", label: "Dashboard & KPIs", icon: LayoutDashboard },
      ],
    },
    {
      title: "2. MASTER CREATION",
      items: [
        { id: "entities", label: "Companies & F11", icon: Building2 },
        { id: "parties", label: "Parties & Vendors", icon: Users },
        { id: "inventory", label: "Items, Units & Stock", icon: Package },
        { id: "accounting", label: "Ledgers & Opening", icon: BookOpen },
        { id: "invoice_design", label: "Invoice Design & Logo", icon: Sparkles },
      ],
    },
    {
      title: "3. TRANSACTION",
      items: [
        { id: "vouchers", label: "Create / Edit Voucher", icon: Plus },
        { id: "sales_list", label: "Sales Invoices", icon: Receipt },
        { id: "purchases_list", label: "Purchase Bills", icon: ShoppingBag },
        { id: "bank", label: "Cash, Bank & BRS", icon: Wallet },
        { id: "resources", label: "Resource Management", icon: Briefcase },
        { id: "byos", label: "Google Drive & Cloud", icon: Cloud },
      ],
    },
    {
      title: "4. REPORTING & VERIFIER",
      items: [
        { id: "financials", label: "Financials & Cash Flow", icon: TrendingUp },
        { id: "stock_costing", label: "Stock Analysis & Costing", icon: Activity },
        { id: "master_ledger", label: "Party Ledger & Master Books", icon: Layers },
        ...(tenantModuleSummary.gst ? [{ id: "gst" as const, label: "GST Compliances", icon: ShieldCheck }] : []),
        ...(tenantModuleSummary.statutory ? [{ id: "statutory" as const, label: "Income Tax, 3CD & TDS", icon: Landmark }] : []),
        { id: "compliance_suite", label: "CA Suite (ROC / CMA / XBRL)", icon: Layers },
        ...(tenantModuleSummary.payroll ? [{ id: "payroll" as const, label: "Employees, ESI/EPF & Payroll", icon: Users }] : []),
        ...(tenantModuleSummary.manufacturing ? [{ id: "manufacturing" as const, label: "BOM, Job Work & Costing", icon: Factory }] : []),
        { id: "ai", label: "AI Copilot & ML", icon: Sparkles },
        ...(data.access?.role === "MASTER_ADMIN" ? [{ id: "admin" as const, label: "Admin Control", icon: Sliders }] : []),
        { id: "developer", label: "4-ERP Verifier & Dev", icon: Code2 },
      ],
    },
    {
      title: "5. UTILITIES",
      items: [
        { id: "news", label: "Regulatory & Tax News", icon: Newspaper },
        { id: "utilities", label: "Utilities & BOE JSON", icon: Wrench },
      ],
    },
  ];

  const openCreateInvoice = useCallback(
    (type: "SALES" | "PURCHASE" | "JOURNAL" | "MANUFACTURING" = "SALES") => {
      setAlteringVoucher(null);
      setVoucherType(type);
      setActiveTab("vouchers");
      setMobileMenuOpen(false);
    },
    []
  );

  // Global Tally/SAP Keyboard Shortcuts (Alt+G Go-To, Alt+Q Voucher Edit Log, F5 Sales, F9 Purchase, F7 Journal, Esc)
  useEffect(() => {
    function onGlobalKeyDown(e: KeyboardEvent) {
      if (e.altKey && e.key.toLowerCase() === "g") {
        e.preventDefault();
        setGatewayQuery("");
        setShowGatewaySearch((v) => !v);
        return;
      }
      if (e.altKey && e.key.toLowerCase() === "d") {
        e.preventDefault();
        setReportsViewMode("hub");
        setActiveTab("financials");
        return;
      }
      if (e.altKey && e.key.toLowerCase() === "q") {
        e.preventDefault();
        const target = alteringVoucher ?? selectedVoucher ?? data.workspace?.vouchers[0] ?? null;
        if (target) {
          setEditLogTargetVoucher(target);
          setShowEditLogModal(true);
        }
        return;
      }
      if (e.key === "F2" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        setShowPeriodModal(true);
        return;
      }
      if (e.defaultPrevented) return;
      if (e.key === "Escape" && (mobileMenuOpen || (activeTab !== "dashboard" && sidebarOpen))) {
        e.preventDefault();
        setMobileMenuOpen(false);
        if (activeTab !== "dashboard") setSidebarOpen(false);
        return;
      }
      if (e.key === "Escape" && document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (e.key === "Escape" && showPeriodModal) {
        e.preventDefault();
        setShowPeriodModal(false);
        return;
      }
      if (ledgerViewer) {
        const tagL = (document.activeElement?.tagName || "").toUpperCase();
        if (e.key === "Escape") {
          e.preventDefault();
          setLedgerViewer(null);
          return;
        }
        if (tagL !== "INPUT" && tagL !== "TEXTAREA" && tagL !== "SELECT" && tagL !== "BUTTON" && tagL !== "A") {
          const domRows = document.querySelectorAll<HTMLElement>("[data-ledger-row-idx]");
          if (domRows.length > 0 && e.key === "ArrowDown") {
            e.preventDefault();
            setLedgerSelectedIdx((prev) => {
              const next = Math.min(domRows.length - 1, prev + 1);
              domRows[next]?.scrollIntoView({ block: "nearest" });
              return next;
            });
            return;
          }
          if (domRows.length > 0 && e.key === "ArrowUp") {
            e.preventDefault();
            setLedgerSelectedIdx((prev) => {
              const next = Math.max(0, prev - 1);
              domRows[next]?.scrollIntoView({ block: "nearest" });
              return next;
            });
            return;
          }
          if (domRows.length > 0 && e.key === "Enter") {
            const btn = domRows[Math.min(ledgerSelectedIdx, domRows.length - 1)]?.querySelector<HTMLButtonElement>("[data-ledger-alter-btn]");
            if (btn) {
              e.preventDefault();
              btn.click();
            }
            return;
          }
        }
      }
      if (e.key === "Escape" && showEditLogModal) {
        e.preventDefault();
        setShowEditLogModal(false);
        return;
      }
      if (e.key === "Escape" && showGatewaySearch) {
        e.preventDefault();
        setShowGatewaySearch(false);
        return;
      }
      if (e.key === "Escape" && showSubCoRecoModal) {
        e.preventDefault();
        setShowSubCoRecoModal(false);
        return;
      }
      if (activeTab === "vouchers") return;
      const tag = (document.activeElement?.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        if (e.key === "Escape") {
          (document.activeElement as HTMLElement | null)?.blur();
        }
        return;
      }
      if ((activeTab === "sales_list" || activeTab === "purchases_list") && tag !== "BUTTON" && tag !== "A") {
        const listRows = document.querySelectorAll<HTMLElement>("[data-voucher-list-idx]");
        if (listRows.length > 0 && e.key === "ArrowDown") {
          e.preventDefault();
          setListSelectedIdx((prev) => {
            const next = Math.min(listRows.length - 1, prev + 1);
            listRows[next]?.scrollIntoView({ block: "nearest" });
            return next;
          });
          return;
        }
        if (listRows.length > 0 && e.key === "ArrowUp") {
          e.preventDefault();
          setListSelectedIdx((prev) => {
            const next = Math.max(0, prev - 1);
            listRows[next]?.scrollIntoView({ block: "nearest" });
            return next;
          });
          return;
        }
        if (listRows.length > 0 && e.key === "Enter") {
          const idx = Math.min(listSelectedIdx, listRows.length - 1);
          const trigger = listRows[idx]?.querySelector<HTMLButtonElement>("[data-voucher-enter-btn]");
          if (trigger) {
            e.preventDefault();
            trigger.click();
          }
          return;
        }
      }
      if (e.key === "Escape") {
        if (activeTab !== "dashboard") {
          e.preventDefault();
          stepBackTab();
        }
        return;
      }
      if (e.key === "F5") {
        e.preventDefault();
        openCreateInvoice("SALES");
      } else if (e.key === "F9") {
        e.preventDefault();
        openCreateInvoice("PURCHASE");
      } else if (e.key === "F7") {
        e.preventDefault();
        openCreateInvoice("JOURNAL");
      }
    }
    window.addEventListener("keydown", onGlobalKeyDown);
    return () => window.removeEventListener("keydown", onGlobalKeyDown);
  }, [activeTab, sidebarOpen, mobileMenuOpen, listSelectedIdx, ledgerSelectedIdx, showPeriodModal, showGatewaySearch, showEditLogModal, showSubCoRecoModal, ledgerViewer, stepBackTab, alteringVoucher, selectedVoucher, data.workspace, openCreateInvoice]);

  if (!data.activeTenant) {
    return (
      <div className="min-h-screen bg-[#f5f7fb] flex flex-col">
        <header className="bg-white border-b border-slate-200 px-6 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-[#4c3cce] text-white font-extrabold flex items-center justify-center text-sm shadow-sm">
              EA
            </div>
            <div>
              <div className="font-bold text-slate-900">EasyAccount Cloud ERP</div>
              <div className="text-[11px] text-slate-500">Multi-Company GST &amp; Non-GST Billing + Google Drive BYOS</div>
            </div>
          </div>
          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
          >
            <LogOut className="h-3.5 w-3.5" /> Sign Out
          </button>
        </header>

        <main className="flex-1 flex items-center justify-center p-6">
          <div className="w-full max-w-xl bg-white rounded-2xl border border-slate-200 p-8 shadow-sm">
            <h2 className="text-xl font-bold text-slate-900">Create Your Business Account</h2>
            <p className="mt-1 text-xs text-slate-500">
              Start with your first GST or Non-GST company. You can add unlimited linked companies anytime and get an automatic Master Consolidated Ledger.
            </p>
            {statusBanner && (
              <div className="mt-3 rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs font-medium text-emerald-800">
                {statusBanner}
              </div>
            )}
            {errorBanner && (
              <div className="mt-3 rounded-lg bg-rose-50 border border-rose-200 px-3 py-2 text-xs text-rose-700">
                {formatApiError(errorBanner, "Unexpected error")}
              </div>
            )}
            <form onSubmit={handleCreateTenant} className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-2 text-xs text-slate-900">
              {/* Step 0: Pre-select Exact Workspace Mode & Services (e.g. ITR Only, GST+ITR, CA Suite, Full ERP) */}
              <div className="sm:col-span-2 rounded-xl border border-slate-200 bg-slate-50/90 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="font-bold text-slate-900 text-xs">
                    Step 0: Choose Services for This Profile (Change anytime later)
                    {signupPrefilledNote && (
                      <span className="ml-2 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">
                        Pre-selected from Sign-Up
                      </span>
                    )}
                  </label>
                  <span className="rounded-full bg-indigo-50 border border-indigo-200 px-2 py-0.5 text-[10px] font-bold text-[#4c3cce]">
                    {firstWorkspaceMode === "COMPLIANCE_SUITE" ? "Compliance Suite Only" : "Full ERP"} • {firstServices.length}/9
                  </span>
                </div>
                <div className="flex flex-wrap gap-1.5 text-[11px]">
                  {(
                    [
                      ["ERP Only", "FULL_ERP", ["erp", "gst", "audit"]],
                      ["Non-ERP / CA Suite", "COMPLIANCE_SUITE", ["gst", "itr", "tds", "audit", "roc", "cma", "sft", "xbrl"]],
                      ["Both (ERP + CA Suite)", "FULL_ERP", DEFAULT_COMPLIANCE_PROFILE.services],
                      ["ITR Only", "COMPLIANCE_SUITE", ["itr"]],
                      ["GST Only", "COMPLIANCE_SUITE", ["gst"]],
                      ["Tax + TDS", "COMPLIANCE_SUITE", ["gst", "itr", "tds"]],
                    ] as Array<[string, DashboardMode, ComplianceServiceKey[]]>
                  ).map(([lbl, m, svcs]) => {
                    const active =
                      firstWorkspaceMode === m &&
                      firstServices.length === svcs.length &&
                      svcs.every((k) => firstServices.includes(k));
                    return (
                      <button
                        key={lbl}
                        type="button"
                        onClick={() => {
                          setFirstWorkspaceMode(m);
                          setFirstServices([...svcs]);
                          setFirstFeatures((p) => ({
                            ...p,
                            inventory: svcs.includes("erp"),
                            tds: svcs.includes("tds"),
                            financialAccountingAdvanced: svcs.includes("audit") || svcs.includes("cma"),
                          }));
                        }}
                        className={`rounded-lg border px-2.5 py-1 font-semibold transition ${
                          active
                            ? "bg-[#4c3cce] text-white border-[#4c3cce] shadow-sm"
                            : "bg-white text-slate-700 border-slate-300 hover:border-[#4c3cce]"
                        }`}
                      >
                        {lbl}
                      </button>
                    );
                  })}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {COMPLIANCE_SERVICE_CATALOG.map((svc) => {
                    const on = firstServices.includes(svc.key);
                    return (
                      <button
                        key={svc.key}
                        type="button"
                        onClick={() => {
                          const next = on ? firstServices.filter((k) => k !== svc.key) : [...firstServices, svc.key];
                          if (next.length === 0) return;
                          setFirstServices(next);
                          setFirstWorkspaceMode(next.includes("erp") ? "FULL_ERP" : "COMPLIANCE_SUITE");
                        }}
                        title={svc.description}
                        className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition ${
                          on
                            ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                            : "border-slate-200 bg-white text-slate-400 line-through"
                        }`}
                      >
                        {svc.shortLabel}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Step 1: Always Ask GST Registration Status First */}
              <div className="sm:col-span-2 rounded-xl border border-indigo-200 bg-indigo-50/60 p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="font-bold text-slate-800 text-xs">
                    Step 1: Is this business GST registered?
                  </label>
                  <div className="flex gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setFirstBranchGst(false);
                        setFirstGstin("");
                        setGstinInlineNote(null);
                      }}
                      className={`rounded-lg px-3 py-1.5 font-semibold border transition ${
                        !firstBranchGst
                          ? "bg-slate-900 text-white border-slate-900 shadow-sm"
                          : "bg-white text-slate-700 border-slate-300 hover:bg-slate-50"
                      }`}
                    >
                      No — Non-GST Business
                    </button>
                    <button
                      type="button"
                      onClick={() => setFirstBranchGst(true)}
                      className={`rounded-lg px-3 py-1.5 font-semibold border transition ${
                        firstBranchGst
                          ? "bg-[#4c3cce] text-white border-[#4c3cce] shadow-sm"
                          : "bg-white text-slate-700 border-slate-300 hover:bg-slate-50"
                      }`}
                    >
                      Yes — Have GSTIN (Auto-Prefill)
                    </button>
                  </div>
                </div>
                {/* Constitution + Modular Opt-In Architecture */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-indigo-200/70">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">
                      Entity Constitution (Legal Structure)
                    </label>
                    <select
                      value={firstConstitution}
                      onChange={(e) => {
                        const c = e.target.value as LegalConstitutionType;
                        setFirstConstitution(c);
                        if (requiresMandatoryEditLog(c)) {
                          setFirstFeatures((p) => ({ ...p, indAsStandards: true, financialAccountingAdvanced: true }));
                        }
                      }}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-900"
                    >
                      <option value="PROPRIETORSHIP">Sole Proprietorship / MSME</option>
                      <option value="PARTNERSHIP">Partnership Firm</option>
                      <option value="LLP">LLP (Limited Liability Partnership — Edit Log Mandatory)</option>
                      <option value="PRIVATE_LIMITED">Private Limited (Pvt Ltd — Edit Log Mandatory)</option>
                      <option value="PUBLIC_LIMITED">Public Limited Co (Edit Log Mandatory)</option>
                      <option value="OPC">One Person Company (OPC — Edit Log Mandatory)</option>
                    </select>
                  </div>
                  <div className="flex items-end">
                    <div
                      className={`w-full rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold ${
                        requiresMandatoryEditLog(firstConstitution)
                          ? "bg-amber-50 border-amber-300 text-amber-900"
                          : "bg-emerald-50 border-emerald-200 text-emerald-800"
                      }`}
                    >
                      {requiresMandatoryEditLog(firstConstitution)
                        ? "🔒 MCA Rule 11(g) Audit Trail / Edit Log: MANDATORY & LOCKED ON for Companies / LLPs"
                        : "✓ Basic Statutory Books Active (Advanced modules opt-in below, toggle anytime in F11)"}
                    </div>
                  </div>
                </div>
                <div className="pt-1">
                  <div className="text-[11px] font-semibold text-slate-600 mb-1.5">
                    Select Modules to Enable Right Now (Can toggle ON/OFF anytime later):
                  </div>
                  <div className="flex flex-wrap gap-2 text-[11px]">
                    {(
                      [
                        ["inventory", "Inventory & Godowns"],
                        ["costingTracking", "Cost Accounting & Variances"],
                        ["financialAccountingAdvanced", "Financial Accounting (Ratios & Sched III)"],
                        ["indAsStandards", "Ind AS / IAS / IFRS Standards"],
                        ["tds", "TDS Compliance"],
                        ["tcs", "TCS"],
                        ["importExport", "Import/Export & Forex"],
                        ["payroll", "Payroll & HR"],
                        ["manufacturing", "Manufacturing BOM"],
                        ["orderProcessing", "Purchase & Sales Orders (Optional)"],
                      ] as Array<[keyof typeof firstFeatures, string]>
                    ).map(([k, lbl]) => (
                      <label
                        key={k}
                        className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 cursor-pointer font-medium ${
                          firstFeatures[k]
                            ? "bg-white border-[#4c3cce] text-[#4c3cce] shadow-xs"
                            : "bg-slate-50 border-slate-200 text-slate-600"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={firstFeatures[k]}
                          onChange={(e) => setFirstFeatures((p) => ({ ...p, [k]: e.target.checked }))}
                        />
                        {lbl}
                      </label>
                    ))}
                  </div>
                </div>
                {firstBranchGst && (
                  <div className="space-y-1.5 pt-2 border-t border-indigo-200/70">
                    <label className="block font-semibold text-slate-700">
                      Enter GSTIN to Auto-Prefill Company Details (Trade Name, Legal Name, PAN, Address &amp; PIN)
                    </label>
                    <div className="flex flex-wrap items-start gap-2">
                      <div className="flex-1 min-w-[200px]">
                        <GstSmartInput
                          value={firstGstin}
                          onChange={(val, meta) => {
                            setFirstGstin(val);
                            if (meta?.pan && !orgPan) setOrgPan(meta.pan);
                            if (meta?.stateName && !firstBranchName) setFirstBranchName(meta.stateName);
                            if (val.length === 15) {
                              void handleAutoFetchGstinForOnboarding(val, "local");
                            }
                          }}
                          placeholder="Enter 15-digit GSTIN (e.g. 07ABCDE1234F1Z5)"
                          className="w-full rounded-lg border border-indigo-300 bg-white px-3 py-2 text-sm font-semibold uppercase font-mono text-slate-900"
                        />
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleAutoFetchGstinForOnboarding(firstGstin, "local")}
                        className="rounded-lg border border-[#4c3cce]/30 bg-white px-3.5 py-2 font-semibold text-[#4c3cce] hover:bg-indigo-100"
                        title="Free DB Cache + PAN/State Agent (₹0 API cost)"
                      >
                        Auto-Fetch
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleAutoFetchGstinForOnboarding(firstGstin, "api")}
                        className="rounded-lg bg-[#4c3cce] px-3.5 py-2 font-semibold text-white hover:bg-[#3f31b8]"
                        title="Fetch live Trade Name, Proprietor, Address & PIN using GSTIN API"
                      >
                        Live GST API
                      </button>
                    </div>
                    {gstinInlineNote && (
                      <div
                        className={`rounded-lg border px-2.5 py-1.5 text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                          gstinInlineNote.ok
                            ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                            : "bg-rose-50 border-rose-200 text-rose-700"
                        }`}
                      >
                        <span>{gstinInlineNote.text}</span>
                        <a
                          href="https://services.gst.gov.in/services/searchtp"
                          target="_blank"
                          rel="noreferrer"
                          className="underline font-semibold text-[#4c3cce]"
                        >
                          GST Portal Check ↗
                        </a>
                      </div>
                    )}
                    <GstSmartPasteBox
                      gstin={firstGstin}
                      compact
                      onParsed={(p) => {
                        if (p.gstin) setFirstGstin(p.gstin);
                        if (p.tradeName) setOrgName(p.tradeName);
                        if (p.legalName) setOrgLegalName(p.legalName);
                        if (p.pan) setOrgPan(p.pan);
                        if (p.stateName) setFirstBranchName(p.stateName);
                        if (p.address) setFirstAddress(p.address);
                        if (p.pincode) setFirstPincode(p.pincode);
                      }}
                      onStatus={setStatusBanner}
                    />
                  </div>
                )}
              </div>

              <div className="sm:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">
                  Business / Company Name (Trade Name) *
                </label>
                <input
                  required
                  value={orgName}
                  onChange={(e) => setOrgName(e.target.value)}
                  placeholder="e.g. Acme Trading Pvt Ltd"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">
                  Proprietor / Authorized Person Name (Legal Name)
                </label>
                <input
                  value={orgLegalName}
                  onChange={(e) => setOrgLegalName(e.target.value)}
                  placeholder="e.g. Authorized Signatory"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">Business Code</label>
                <input
                  value={orgCode}
                  onChange={(e) => setOrgCode(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono font-semibold text-slate-900"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-700 mb-1">PAN Number</label>
                <input
                  value={orgPan}
                  onChange={(e) => setOrgPan(e.target.value.toUpperCase())}
                  placeholder="AAACR1234F"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono font-semibold uppercase text-slate-900"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block font-semibold text-slate-700 mb-1">Branch / State Location</label>
                <input
                  value={firstBranchName}
                  onChange={(e) => setFirstBranchName(e.target.value)}
                  placeholder="Main Business / Delhi"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900"
                />
              </div>
              <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-700 mb-1">
                    Registered Business Address (For Invoice &amp; E-Way Bill)
                  </label>
                  <input
                    value={firstAddress}
                    onChange={(e) => setFirstAddress(e.target.value)}
                    placeholder="Plot / Building, Street, Sector, City"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">PIN Code</label>
                  <input
                    value={firstPincode}
                    onChange={(e) => setFirstPincode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    placeholder="110039"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono font-semibold text-slate-900"
                  />
                </div>
              </div>
              <div className="sm:col-span-2 grid grid-cols-3 gap-2">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Primary Currency</label>
                  <select
                    value={firstCurrencyCode}
                    onChange={(e) => {
                      const map: Record<string, { symbol: string; name: string }> = {
                        INR: { symbol: "₹", name: "Indian Rupee" },
                        USD: { symbol: "$", name: "US Dollar" },
                        EUR: { symbol: "€", name: "Euro" },
                        GBP: { symbol: "£", name: "British Pound" },
                        AED: { symbol: "AED", name: "UAE Dirham" },
                      };
                      const c = e.target.value;
                      setFirstCurrencyCode(c);
                      if (map[c]) {
                        setFirstCurrencySymbol(map[c].symbol);
                        setFirstCurrencyName(map[c].name);
                      }
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900"
                  >
                    <option value="INR">INR (₹) — Indian Rupee</option>
                    <option value="USD">USD ($) — US Dollar</option>
                    <option value="EUR">EUR (€) — Euro</option>
                    <option value="GBP">GBP (£) — British Pound</option>
                    <option value="AED">AED — UAE Dirham</option>
                    <option value="CUSTOM">Custom Currency...</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Currency Code</label>
                  <input
                    value={firstCurrencyCode}
                    onChange={(e) => setFirstCurrencyCode(e.target.value.toUpperCase())}
                    placeholder="INR"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-mono font-semibold uppercase text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Symbol</label>
                  <input
                    value={firstCurrencySymbol}
                    onChange={(e) => setFirstCurrencySymbol(e.target.value)}
                    placeholder="₹"
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-semibold text-slate-900"
                  />
                </div>
              </div>
              <div className="sm:col-span-2 grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Financial Year Begins From
                  </label>
                  <input
                    type="date"
                    value={firstFyStart}
                    onChange={(e) => {
                      const val = e.target.value;
                      setFirstFyStart(val);
                      setFirstBooksFrom(val);
                      if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
                        const dt = new Date(`${val}T00:00:00Z`);
                        dt.setUTCFullYear(dt.getUTCFullYear() + 1);
                        dt.setUTCDate(dt.getUTCDate() - 1);
                        setFirstFyEnd(dt.toISOString().slice(0, 10));
                      }
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono font-semibold text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Yearly Books Close (FY End)
                  </label>
                  <input
                    type="date"
                    value={firstFyEnd}
                    onChange={(e) => setFirstFyEnd(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono font-semibold text-slate-900"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">
                    Books Commencement Date
                  </label>
                  <input
                    type="date"
                    value={firstBooksFrom}
                    onChange={(e) => setFirstBooksFrom(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-mono font-semibold text-slate-900"
                  />
                </div>
              </div>
              <div className="sm:col-span-2 rounded-xl border border-slate-200 bg-slate-50/90 p-3.5 space-y-2.5">
                <label className="flex items-start gap-2 cursor-pointer text-xs font-semibold text-slate-800">
                  <input
                    type="checkbox"
                    checked={authorizeSupportCoAdmin}
                    onChange={(e) => setAuthorizeSupportCoAdmin(e.target.checked)}
                    className="mt-0.5"
                  />
                  <span>
                    Optional: Authorize Support / Co-Admin Email (RBAC Delegation)
                    <span className="block font-normal text-[11px] text-slate-500 mt-0.5">
                      Consent-based access only. They sign in with their own account (passwords are never shared) and you can revoke access anytime under Team Access.
                    </span>
                  </span>
                </label>
                {authorizeSupportCoAdmin && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
                    <div className="sm:col-span-2">
                      <label className="block font-semibold text-slate-700 mb-1">
                        Authorized Support / Co-Admin Email
                      </label>
                      <input
                        required
                        type="email"
                        value={supportCoAdminEmail}
                        onChange={(e) => setSupportCoAdminEmail(e.target.value)}
                        placeholder="support-admin@company.com"
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Delegated Role</label>
                      <select
                        value={supportCoAdminRole}
                        onChange={(e) => setSupportCoAdminRole(e.target.value as "MASTER_ADMIN" | "AUDITOR")}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900"
                      >
                        <option value="MASTER_ADMIN">MASTER_ADMIN (Co-Admin)</option>
                        <option value="AUDITOR">AUDITOR (Read &amp; Audit)</option>
                      </select>
                    </div>
                  </div>
                )}
              </div>
              <div className="sm:col-span-2">
                <button
                  disabled={busy}
                  type="submit"
                  className="w-full rounded-xl bg-[#4c3cce] py-2.5 text-sm font-semibold text-white hover:bg-[#3f31b8]"
                >
                  {busy ? "Setting up your workspace..." : "Get Started"}
                </button>
              </div>
            </form>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#f5f7fb] text-slate-800 flex">
      {/* Backdrop when slide-over Menu Drawer is open over a full-page section or on mobile */}
      {(mobileMenuOpen || (activeTab !== "dashboard" && sidebarOpen)) && (
        <div
          className="fixed inset-0 z-[75] bg-slate-950/45 backdrop-blur-[1px]"
          onClick={() => {
            setMobileMenuOpen(false);
            if (activeTab !== "dashboard") setSidebarOpen(false);
          }}
        />
      )}

      {/* LEFT SIDEBAR — Docked on Dashboard; Auto-Hidden Slide-Over Drawer in Every Working Section */}
      <aside
        className={`fixed inset-y-0 left-0 z-[80] w-64 bg-[#1c1f2e] text-slate-200 flex flex-col transition-transform duration-200 shadow-2xl ${
          activeTab === "dashboard"
            ? mobileMenuOpen
              ? "translate-x-0"
              : sidebarOpen
                ? "-translate-x-full lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 lg:shadow-none shrink-0"
                : "-translate-x-full lg:hidden"
            : sidebarOpen || mobileMenuOpen
              ? "translate-x-0"
              : "-translate-x-full pointer-events-none"
        }`}
      >
        {/* Brand + Business Switcher */}
        <div className="p-4 border-b border-white/10 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2.5">
              <div className="h-8 w-8 rounded-lg bg-[#5c4ee5] flex items-center justify-center font-extrabold text-white text-xs shadow">
                EA
              </div>
              <div>
                <div className="text-sm font-bold text-white leading-tight">EasyAccount</div>
                <div className="text-[10px] text-indigo-300">GST • Accounting • Compliance</div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => {
                setMobileMenuOpen(false);
                if (activeTab !== "dashboard") setSidebarOpen(false);
              }}
              className={`${activeTab === "dashboard" ? "lg:hidden" : ""} text-slate-400 hover:text-white`}
              title="Hide Menu (Esc)"
            >
              <X className="h-5 w-5" />
            </button>
          </div>

          {/* Active Company / Auto Master Consolidated Switcher */}
          <div className="space-y-1">
            <select
              value={selectedEntityId}
              onChange={(e) => {
                const nextId = e.target.value;
                setSelectedEntityId(nextId);
                if (nextId !== "ALL") setVoucherEntityId(nextId);
                reloadWorkspace(data.activeTenant?.id, nextId);
              }}
              className="w-full rounded-lg bg-white/10 border border-white/15 px-2.5 py-2 text-xs font-semibold text-white focus:outline-none"
            >
              <option value="ALL" className="text-slate-900 font-bold">
                Master Consolidated ({entities.length} Linked Companies)
              </option>
              {[...entities]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((ent) => {
                  const tag = ent.is_gst_registered ? "GST" : "Non-GST";
                  const cleanLabel = new RegExp(`\\(${tag}\\)\\s*$`, "i").test(ent.name) || /\(HQ\s*-\s*Non-GST\)/i.test(ent.name)
                    ? ent.name
                    : `${ent.name} (${tag})`;
                  return (
                    <option key={ent.id} value={ent.id} className="text-slate-900">
                      {cleanLabel}
                    </option>
                  );
                })}
            </select>
            {entities.length >= 2 && (
              <div className="flex flex-wrap items-center justify-between gap-1 text-[10px] text-emerald-300 px-1 leading-tight">
                <span className="truncate">Auto Master Active</span>
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab("master_ledger");
                    setSidebarOpen(false);
                    setMobileMenuOpen(false);
                  }}
                  className="underline font-semibold whitespace-nowrap shrink-0"
                >
                  Combined Ledger
                </button>
              </div>
            )}
          </div>

          {/* Primary Create Sales Invoice CTA */}
          <button
            type="button"
            onClick={() => openCreateInvoice("SALES")}
            className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#5c4ee5] hover:bg-[#4c3cce] py-2.5 px-3 text-xs font-bold text-white shadow-md transition"
          >
            <Plus className="h-4 w-4" /> Create Sales Invoice
          </button>
        </div>

        {/* Menu Search + Alt+G Shortcut + Clickable Favorites Menu */}
        <div className="px-3 pt-2.5 pb-2 border-b border-white/10 space-y-1.5 shrink-0">
          <div className="flex items-center gap-1.5">
            <div className="relative flex-1 min-w-0">
              <Search className="h-3.5 w-3.5 text-indigo-300 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={menuSearchQuery}
                onChange={(e) => setMenuSearchQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && menuSearchQuery.trim()) {
                    setGatewayQuery(menuSearchQuery.trim());
                    setShowGatewaySearch(true);
                    if (activeTab !== "dashboard") setSidebarOpen(false);
                    setMobileMenuOpen(false);
                  }
                }}
                placeholder="Menu search..."
                aria-label="Search menu options"
                className="w-full rounded-lg bg-white/10 border border-white/15 pl-8 pr-6 py-1.5 text-xs text-white placeholder:text-slate-400 focus:outline-none focus:border-indigo-400"
              />
              {menuSearchQuery && (
                <button
                  type="button"
                  onClick={() => setMenuSearchQuery("")}
                  aria-label="Clear menu search"
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              )}
            </div>
            <button
              type="button"
              onClick={() => {
                setGatewayQuery(menuSearchQuery.trim());
                setShowGatewaySearch(true);
                if (activeTab !== "dashboard") setSidebarOpen(false);
                setMobileMenuOpen(false);
              }}
              title="Open Global Search (Alt+G)"
              className="shrink-0 rounded-lg border border-indigo-400/50 bg-[#5c4ee5]/30 hover:bg-[#5c4ee5]/60 px-2 py-1.5 text-[10px] font-mono font-bold text-indigo-100"
            >
              Alt+G
            </button>
          </div>
          <div>
            <button
              type="button"
              onClick={() => setShowFavoritesMenu((v) => !v)}
              className={`w-full flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-semibold border transition ${
                showFavoritesMenu
                  ? "bg-amber-400/20 border-amber-400/50 text-amber-200"
                  : "bg-white/5 border-white/10 text-slate-200 hover:bg-white/10"
              }`}
              title="Frequently used & pinned menus"
            >
              <span className="inline-flex items-center gap-1.5">
                <Star className="h-3.5 w-3.5 text-amber-400" />
                Favorites
              </span>
              <span className="inline-flex items-center gap-1 text-[10px] font-mono text-amber-300">
                {sortedFavorites.length > 0 ? sortedFavorites.length : "0"} {showFavoritesMenu ? "▾" : "▸"}
              </span>
            </button>
            {showFavoritesMenu && (
              <div className="mt-1 max-h-44 overflow-y-auto rounded-lg border border-amber-400/25 bg-black/25 p-1 space-y-0.5">
                {sortedFavorites.length === 0 ? (
                  <div className="px-2 py-1.5 text-[10px] text-slate-400">
                    Jis menu par baar-baar click karenge, woh yahan automatic aa jayega (ya ★ se pin karein).
                  </div>
                ) : (
                  sortedFavorites.map(([favKey, fav]) => (
                    <div key={favKey} className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          if (favKey === "special:exceptions_hub") {
                            setGstSubSection("reconciliation");
                            setActiveTab("gst");
                            if (typeof window !== "undefined") {
                              (window as unknown as { __erpPendingExceptionsTab?: string }).__erpPendingExceptionsTab = "UNIFIED";
                              window.dispatchEvent(new CustomEvent("erp:open-exceptions-hub"));
                            }
                          } else if (fav.tabId === "gst" && fav.subKey) {
                            setGstSubSection(fav.subKey as GstSection);
                            setActiveTab("gst");
                          } else if (fav.tabId === "statutory" && fav.subKey) {
                            setItSubSection(fav.subKey as ItTab);
                            setActiveTab("statutory");
                          } else if (fav.tabId === "payroll" && fav.subKey) {
                            setPayrollSubSection(fav.subKey as PayrollTab);
                            setActiveTab("payroll");
                          } else if (fav.tabId === "financials" && fav.subKey) {
                            setReportsViewMode("hub");
                            setDisplayReportId(fav.subKey);
                            setActiveTab("financials");
                          } else {
                            setActiveTab(fav.tabId);
                          }
                          recordNavClick(favKey, fav.label, fav.tabId, fav.subKey);
                          setMobileMenuOpen(false);
                          if (fav.tabId !== "dashboard") setSidebarOpen(false);
                        }}
                        className="flex-1 min-w-0 flex items-center justify-between gap-1.5 rounded-md px-2 py-1 text-left text-[11px] text-slate-100 hover:bg-white/10"
                      >
                        <span className="truncate">{fav.label}</span>
                        <span className="shrink-0 text-[9.5px] font-mono text-amber-300/90">
                          {fav.count > 0 ? `${fav.count}×` : "pin"}
                        </span>
                      </button>
                      <button
                        type="button"
                        onClick={() => togglePinFavorite(favKey, fav.label, fav.tabId, fav.subKey)}
                        title={fav.pinned ? "Unpin favorite" : "Pin favorite"}
                        className={`shrink-0 rounded p-0.5 ${fav.pinned ? "text-amber-400" : "text-slate-500 hover:text-amber-300"}`}
                      >
                        <Star className="h-3 w-3" />
                      </button>
                    </div>
                  ))
                )}
                {sortedFavorites.length > 0 && (
                  <button
                    type="button"
                    onClick={() => saveNavFavStats({})}
                    className="w-full text-right px-2 py-0.5 text-[9.5px] text-slate-400 hover:text-rose-300"
                  >
                    Reset history
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Navigation Links */}
        <nav className="flex-1 overflow-y-auto px-3 py-3 space-y-5">
          {navSections
            .map((sec) => {
              const qMenu = menuSearchQuery.trim().toLowerCase();
              if (!qMenu) return sec;
              return {
                ...sec,
                items: sec.items.filter(
                  (it) =>
                    it.label.toLowerCase().includes(qMenu) ||
                    sec.title.toLowerCase().includes(qMenu) ||
                    (it.id === "gst" && "exceptions gstr eway einvoice portal recon".includes(qMenu)) ||
                    (it.id === "financials" && "report exception negative stock trial balance sheet pnl".includes(qMenu)) ||
                    (it.id === "ai" && "ml orchestrator chatbot".includes(qMenu))
                ),
              };
            })
            .filter((sec) => sec.items.length > 0)
            .map((sec) => (
            <div key={sec.title} className="space-y-1">
              <div className="px-2.5 text-[10px] font-bold tracking-wider text-slate-400">
                {sec.title}
              </div>
              {sec.items.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                const subMenus: Record<string, Array<{ key: string; label: string; run: () => void; activeSub: boolean }>> = {
                  gst: [
                    { key: "returns", label: "Return Filing (M / Q / Annual / IMS)", run: () => setGstSubSection("returns"), activeSub: gstSubSection === "returns" },
                    { key: "reconciliation", label: "GST Return Reconciliation", run: () => setGstSubSection("reconciliation" as const), activeSub: gstSubSection === "reconciliation" },
                    { key: "ledgers", label: "GST Ledger Reconciliation", run: () => setGstSubSection("ledgers" as const), activeSub: gstSubSection === "ledgers" },
                    { key: "portal_hub", label: "Portal API Hub (Notices / Ledgers / Challans / Refunds)", run: () => setGstSubSection("portal_hub"), activeSub: gstSubSection === "portal_hub" },
                    { key: "computation", label: "GST Computation", run: () => setGstSubSection("computation"), activeSub: gstSubSection === "computation" },
                    { key: "eway", label: "E-Way Bill", run: () => setGstSubSection("eway"), activeSub: gstSubSection === "eway" },
                    { key: "einvoice", label: "E-Invoicing (IRN)", run: () => setGstSubSection("einvoice"), activeSub: gstSubSection === "einvoice" },
                    { key: "verify_rules", label: "Other Utilities", run: () => setGstSubSection("verify_rules"), activeSub: gstSubSection === "verify_rules" },
                  ],
                  statutory: [
                    { key: "it_computation", label: "Tax Computation", run: () => setItSubSection("it_computation"), activeSub: itSubSection === "it_computation" },
                    { key: "balance_sheet", label: "IT Balance Sheet & WDV", run: () => setItSubSection("balance_sheet"), activeSub: itSubSection === "balance_sheet" },
                    { key: "form_3cd", label: "Form 3CD (All Clauses)", run: () => setItSubSection("form_3cd"), activeSub: itSubSection === "form_3cd" },
                    { key: "tds", label: "TDS (26Q/27Q/24Q)", run: () => setItSubSection("tds"), activeSub: itSubSection === "tds" },
                    { key: "tcs", label: "TCS (27EQ)", run: () => setItSubSection("tcs"), activeSub: itSubSection === "tcs" },
                    { key: "portal_hub", label: "IT Portal Hub & ML Replies", run: () => setItSubSection("portal_hub"), activeSub: itSubSection === "portal_hub" },
                    { key: "other_statutory", label: "Other (EPF / ESIC / PT)", run: () => setItSubSection("other_statutory"), activeSub: itSubSection === "other_statutory" },
                  ],
                  payroll: [
                    { key: "employees", label: "Employees & KYC", run: () => setPayrollSubSection("employees"), activeSub: payrollSubSection === "employees" },
                    { key: "attendance", label: "Attendance Register", run: () => setPayrollSubSection("attendance"), activeSub: payrollSubSection === "attendance" },
                    { key: "payroll", label: "Payroll Run & Payslips", run: () => setPayrollSubSection("payroll"), activeSub: payrollSubSection === "payroll" },
                    { key: "filing", label: "EPFO ECR & ESIC Filing", run: () => setPayrollSubSection("filing"), activeSub: payrollSubSection === "filing" },
                    { key: "rules", label: "EPF/ESIC Rules & Setup", run: () => setPayrollSubSection("rules"), activeSub: payrollSubSection === "rules" },
                  ],
                };
                const reportTreeGroups: Array<{
                  group: string;
                  items: Array<{ key: string; label: string; run: () => void; activeSub: boolean }>;
                }> = item.id === "financials"
                  ? [
                      {
                        group: "Quick Access (Fast)",
                        items: [
                          { key: "reports_home", label: "Reporting Home", run: () => { setReportsViewMode("hub"); setDisplayReportId("reports_home"); }, activeSub: reportsViewMode === "hub" && displayReportId === "reports_home" },
                          { key: "all_ledgers", label: "All Ledgers (Fast)", run: () => { setReportsViewMode("hub"); setDisplayReportId("all_ledgers"); }, activeSub: reportsViewMode === "hub" && displayReportId === "all_ledgers" },
                          { key: "stock_summary_fast", label: "Stock Summary (Fast)", run: () => { setReportsViewMode("hub"); setDisplayReportId("stock_summary_fast"); }, activeSub: reportsViewMode === "hub" && displayReportId === "stock_summary_fast" },
                          { key: "negative_stock", label: "Negative Stock (Qty < 0)", run: () => { setReportsViewMode("hub"); setDisplayReportId("negative_stock"); }, activeSub: reportsViewMode === "hub" && displayReportId === "negative_stock" },
                          { key: "exceptions_fast", label: "Exception Report (Fast)", run: () => { setReportsViewMode("hub"); setDisplayReportId("exceptions_fast"); }, activeSub: reportsViewMode === "hub" && displayReportId === "exceptions_fast" },
                        ],
                      },
                      {
                        group: "Core Statements",
                        items: [
                          { key: "trial_balance", label: "Trial Balance", run: () => { setReportsViewMode("hub"); setDisplayReportId("trial_balance"); }, activeSub: reportsViewMode === "hub" && displayReportId === "trial_balance" },
                          ...(data.access?.permissions?.canViewBalanceSheet !== false
                            ? [
                                { key: "balance_sheet", label: "Balance Sheet", run: () => { setReportsViewMode("classic"); setTimeout(() => document.getElementById("balance-sheet-section")?.scrollIntoView({ behavior: "smooth", block: "start" }), 80); }, activeSub: reportsViewMode === "classic" },
                                { key: "finalization_tab", label: "BS Finalization & Notes ↗", run: () => { if (typeof window !== "undefined") window.open(`/finalization?tenantId=${encodeURIComponent(data.activeTenant?.id || "")}&entityId=${encodeURIComponent(selectedEntityId || "ALL")}`, "_blank", "noopener,noreferrer"); }, activeSub: false },
                              ]
                            : []),
                          ...(data.access?.permissions?.canViewPnl !== false
                            ? [{ key: "pnl_account", label: "Profit & Loss A/c", run: () => { setReportsViewMode("classic"); setTimeout(() => document.getElementById("pnl-account-section")?.scrollIntoView({ behavior: "smooth", block: "start" }), 80); }, activeSub: reportsViewMode === "classic" }]
                            : []),
                          ...(data.access?.permissions?.canViewCashFlow !== false
                            ? [
                                { key: "cash_flow", label: "Cash Flow Statement", run: () => { setReportsViewMode("hub"); setDisplayReportId("cash_flow"); }, activeSub: reportsViewMode === "hub" && displayReportId === "cash_flow" },
                                { key: "funds_flow", label: "Funds Flow Statement", run: () => { setReportsViewMode("hub"); setDisplayReportId("funds_flow"); }, activeSub: reportsViewMode === "hub" && displayReportId === "funds_flow" },
                              ]
                            : []),
                          { key: "executive", label: "Executive Analytics & Audit", run: () => setReportsViewMode("executive"), activeSub: reportsViewMode === "executive" },
                          { key: "day_book", label: "Day Book", run: () => { setReportsViewMode("hub"); setDisplayReportId("day_book"); }, activeSub: reportsViewMode === "hub" && displayReportId === "day_book" },
                          { key: "account_books", label: "Ledger & Group Books", run: () => { setReportsViewMode("hub"); setDisplayReportId("account_books"); }, activeSub: reportsViewMode === "hub" && displayReportId === "account_books" },
                          { key: "outstandings", label: "Outstandings (Recv / Pay)", run: () => { setReportsViewMode("hub"); setDisplayReportId("outstandings"); }, activeSub: reportsViewMode === "hub" && displayReportId === "outstandings" },
                          ...(tenantModuleSummary.costingOrBudget
                            ? [{ key: "budgets", label: "Budgets & Cost Classes", run: () => setReportsViewMode("budgets"), activeSub: reportsViewMode === "budgets" }]
                            : []),
                        ],
                      },
                      {
                        group: "Registers",
                        items: [
                          { key: "reg_sales", label: "Sales Register", run: () => { setReportsViewMode("hub"); setDisplayReportId("reg_sales"); }, activeSub: reportsViewMode === "hub" && displayReportId === "reg_sales" },
                          { key: "reg_purchase", label: "Purchase Register", run: () => { setReportsViewMode("hub"); setDisplayReportId("reg_purchase"); }, activeSub: reportsViewMode === "hub" && displayReportId === "reg_purchase" },
                          { key: "reg_credit_note", label: "Credit Note Register", run: () => { setReportsViewMode("hub"); setDisplayReportId("reg_credit_note"); }, activeSub: reportsViewMode === "hub" && displayReportId === "reg_credit_note" },
                          { key: "reg_debit_note", label: "Debit Note Register", run: () => { setReportsViewMode("hub"); setDisplayReportId("reg_debit_note"); }, activeSub: reportsViewMode === "hub" && displayReportId === "reg_debit_note" },
                          { key: "reg_journal", label: "Journal Register", run: () => { setReportsViewMode("hub"); setDisplayReportId("reg_journal"); }, activeSub: reportsViewMode === "hub" && displayReportId === "reg_journal" },
                          { key: "reg_cash_book", label: "Cash Book", run: () => { setReportsViewMode("hub"); setDisplayReportId("reg_cash_book"); }, activeSub: reportsViewMode === "hub" && displayReportId === "reg_cash_book" },
                          { key: "reg_payment", label: "Payment Register", run: () => { setReportsViewMode("hub"); setDisplayReportId("reg_payment"); }, activeSub: reportsViewMode === "hub" && displayReportId === "reg_payment" },
                          { key: "reg_receipt", label: "Receipt Register", run: () => { setReportsViewMode("hub"); setDisplayReportId("reg_receipt"); }, activeSub: reportsViewMode === "hub" && displayReportId === "reg_receipt" },
                          { key: "reg_contra", label: "Contra Register", run: () => { setReportsViewMode("hub"); setDisplayReportId("reg_contra"); }, activeSub: reportsViewMode === "hub" && displayReportId === "reg_contra" },
                        ],
                      },
                      {
                        group: "Inventory",
                        items: [
                          { key: "stock_items", label: "Stock Items & Summary", run: () => { setReportsViewMode("hub"); setDisplayReportId("stock_items"); }, activeSub: reportsViewMode === "hub" && displayReportId === "stock_items" },
                          { key: "stock_query", label: "Stock Query 360°", run: () => { setReportsViewMode("hub"); setDisplayReportId("stock_query"); }, activeSub: reportsViewMode === "hub" && displayReportId === "stock_query" },
                          { key: "movement_analysis", label: "Movement Analysis", run: () => { setReportsViewMode("hub"); setDisplayReportId("movement_analysis"); }, activeSub: reportsViewMode === "hub" && displayReportId === "movement_analysis" },
                          { key: "ageing_analysis", label: "Stock Ageing Analysis", run: () => { setReportsViewMode("hub"); setDisplayReportId("ageing_analysis"); }, activeSub: reportsViewMode === "hub" && displayReportId === "ageing_analysis" },
                          { key: "cost_estimation", label: "Cost Estimation", run: () => { setReportsViewMode("hub"); setDisplayReportId("cost_estimation"); }, activeSub: reportsViewMode === "hub" && displayReportId === "cost_estimation" },
                          { key: "godown_summary", label: "Godown Summary", run: () => { setReportsViewMode("hub"); setDisplayReportId("godown_summary"); }, activeSub: reportsViewMode === "hub" && displayReportId === "godown_summary" },
                        ],
                      },
                      {
                        group: "Statutory",
                        items: [
                          { key: "gstr1", label: "GSTR-1 (4A–13)", run: () => { setReportsViewMode("hub"); setDisplayReportId("gstr1"); }, activeSub: reportsViewMode === "hub" && displayReportId === "gstr1" },
                          { key: "gstr3b", label: "GSTR-3B & ITC", run: () => { setReportsViewMode("hub"); setDisplayReportId("gstr3b"); }, activeSub: reportsViewMode === "hub" && displayReportId === "gstr3b" },
                          { key: "gst_recon", label: "2A / 2B & IMS Recon", run: () => { setReportsViewMode("hub"); setDisplayReportId("gst_recon"); }, activeSub: reportsViewMode === "hub" && displayReportId === "gst_recon" },
                          { key: "annual_computation", label: "Annual GSTR-9 Helper", run: () => { setReportsViewMode("hub"); setDisplayReportId("annual_computation"); }, activeSub: reportsViewMode === "hub" && displayReportId === "annual_computation" },
                          { key: "gst_utilities", label: "GST Utilities (Rate/UQC/GSTIN)", run: () => { setReportsViewMode("hub"); setDisplayReportId("gst_utilities"); }, activeSub: reportsViewMode === "hub" && displayReportId === "gst_utilities" },
                          { key: "msme_annexure", label: "MSME Form 1 (45d)", run: () => { setReportsViewMode("hub"); setDisplayReportId("msme_annexure"); }, activeSub: reportsViewMode === "hub" && displayReportId === "msme_annexure" },
                        ],
                      },
                      {
                        group: "Audit",
                        items: [
                          { key: "exceptions", label: "Exception Reports", run: () => { setReportsViewMode("hub"); setDisplayReportId("exceptions"); }, activeSub: reportsViewMode === "hub" && displayReportId === "exceptions" },
                          { key: "data_analysis", label: "Data Analysis (15 Checks)", run: () => { setReportsViewMode("hub"); setDisplayReportId("data_analysis"); }, activeSub: reportsViewMode === "hub" && displayReportId === "data_analysis" },
                          { key: "voucher_verification", label: "Voucher Verification", run: () => { setReportsViewMode("hub"); setDisplayReportId("voucher_verification"); }, activeSub: reportsViewMode === "hub" && displayReportId === "voucher_verification" },
                        ],
                      },
                    ]
                  : [];
                const children = subMenus[item.id];
                return (
                  <div key={item.id} className="space-y-0.5">
                    <div className="flex items-center gap-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          recordNavClick(`tab:${item.id}`, item.label, item.id);
                          setActiveTab(item.id);
                          setMobileMenuOpen(false);
                          if (item.id !== "dashboard") setSidebarOpen(false);
                        }}
                        className={`flex-1 min-w-0 flex items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-xs font-medium transition ${
                          active
                            ? "bg-white/15 text-white font-semibold border-l-2 border-[#7c6ef6]"
                            : "text-slate-300 hover:bg-white/5 hover:text-white"
                        }`}
                      >
                        <span className="flex items-center gap-2.5 truncate">
                          <Icon className="h-4 w-4 shrink-0 text-indigo-300" />
                          <span className="truncate">{item.label}</span>
                        </span>
                        {item.id === "entities" && !isMainUser && (
                          <Lock
                            className="h-3 w-3 shrink-0 text-amber-300/90"
                            aria-label="Read-Only — Main User Only"
                          />
                        )}
                        {(children || reportTreeGroups.length > 0) && (
                          <span className="text-[10px] text-indigo-300 shrink-0">{active ? "▾" : "▸"}</span>
                        )}
                      </button>
                      {item.id !== "dashboard" && (
                        <button
                          type="button"
                          onClick={() => togglePinFavorite(`tab:${item.id}`, item.label, item.id)}
                          title={navFavStats[`tab:${item.id}`]?.pinned ? "Unpin from Favorites" : "Pin to Favorites"}
                          aria-label={`Toggle favorite for ${item.label}`}
                          className={`rounded-md p-1.5 shrink-0 transition ${
                            navFavStats[`tab:${item.id}`]?.pinned
                              ? "text-amber-400 hover:bg-white/10"
                              : "text-slate-500 hover:text-amber-300 hover:bg-white/10"
                          }`}
                        >
                          <Star className="h-3 w-3" />
                        </button>
                      )}
                      {(item.id === "gst" || item.id === "statutory" || item.id === "payroll" || item.id === "resources" || item.id === "news") && (
                        <a
                          href={
                            item.id === "gst"
                              ? `/?tab=gst&gstTab=${encodeURIComponent(gstSubSection)}&entityId=${encodeURIComponent(selectedEntityId || "ALL")}`
                              : item.id === "statutory"
                                ? `/?tab=statutory&itTab=${encodeURIComponent(itSubSection)}&entityId=${encodeURIComponent(selectedEntityId || "ALL")}`
                                : item.id === "payroll"
                                  ? `/?tab=payroll&payrollTab=${encodeURIComponent(payrollSubSection)}&entityId=${encodeURIComponent(selectedEntityId || "ALL")}`
                                  : `/?tab=${item.id}&entityId=${encodeURIComponent(selectedEntityId || "ALL")}`
                          }
                          target="_blank"
                          rel="noopener noreferrer"
                          title={`Open ${item.label} in New Tab`}
                          aria-label={`Open ${item.label} in New Tab`}
                          className="rounded-md px-1.5 py-2 text-[11px] font-bold text-indigo-300 hover:bg-white/10 hover:text-white shrink-0"
                        >
                          ↗
                        </a>
                      )}
                    </div>
                    {reportTreeGroups.length > 0 && active && (
                      <div className="ml-3 pl-2 border-l border-white/15 space-y-1 py-1">
                        {reportTreeGroups.map((tg) => {
                          const isGrpOpen = openReportTreeGroups.has(tg.group);
                          return (
                            <div key={tg.group} className="space-y-0.5">
                              <button
                                type="button"
                                onClick={() =>
                                  setOpenReportTreeGroups((prev) => {
                                    const next = new Set(prev);
                                    if (next.has(tg.group)) next.delete(tg.group);
                                    else next.add(tg.group);
                                    return next;
                                  })
                                }
                                className="w-full flex items-center justify-between px-2 py-1 rounded text-[10px] font-bold uppercase tracking-wider text-indigo-200 hover:bg-white/5"
                              >
                                <span>{tg.group}</span>
                                <span>{isGrpOpen ? "▾" : "▸"}</span>
                              </button>
                              {isGrpOpen && (
                                <div className="ml-2 pl-2 border-l border-white/10 space-y-0.5">
                                  {tg.items.map((sub) => (
                                    <div key={sub.key} className="flex items-center gap-0.5">
                                      <button
                                        type="button"
                                          onClick={() => {
                                            sub.run();
                                            recordNavClick(`${item.id}:${sub.key}`, sub.label, item.id, sub.key);
                                            setActiveTab(item.id);
                                            setMobileMenuOpen(false);
                                            setSidebarOpen(false);
                                          }}
                                        className={`flex-1 text-left rounded-md px-2 py-1 text-[11px] transition truncate ${
                                          sub.activeSub
                                            ? "bg-[#5c4ee5] text-white font-semibold"
                                            : "text-slate-300 hover:bg-white/5 hover:text-white"
                                        }`}
                                      >
                                        {sub.label}
                                      </button>
                                      {sub.key !== "finalization_tab" && !["balance_sheet", "pnl_account", "executive", "budgets"].includes(sub.key) && (
                                        <a
                                          href={`/?tab=financials&report=${encodeURIComponent(sub.key)}`}
                                          target="_blank"
                                          rel="noreferrer"
                                          title={`Open ${sub.label} in New Tab`}
                                          className="rounded px-1 py-0.5 text-[10px] text-slate-400 hover:bg-white/10 hover:text-white shrink-0"
                                        >
                                          ↗
                                        </a>
                                      )}
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {children && active && (
                      <div className="ml-4 pl-2.5 border-l border-white/15 space-y-0.5 py-0.5">
                        {children.map((sub) => (
                          <div key={sub.key} className="flex items-center gap-0.5">
                            <button
                              type="button"
                              onClick={() => {
                                sub.run();
                                recordNavClick(`${item.id}:${sub.key}`, sub.label, item.id, sub.key);
                                setActiveTab(item.id);
                                setMobileMenuOpen(false);
                                setSidebarOpen(false);
                              }}
                              className={`flex-1 min-w-0 text-left rounded-md px-2.5 py-1.5 text-[11px] transition truncate ${
                                sub.activeSub
                                  ? "bg-[#5c4ee5] text-white font-semibold"
                                  : "text-slate-300 hover:bg-white/5 hover:text-white"
                              }`}
                            >
                              {sub.label}
                            </button>
                            {(item.id === "gst" || item.id === "statutory" || item.id === "payroll") && (
                              <a
                                href={
                                  item.id === "gst"
                                    ? `/?tab=gst&gstTab=${encodeURIComponent(sub.key)}&entityId=${encodeURIComponent(selectedEntityId || "ALL")}`
                                    : item.id === "statutory"
                                      ? `/?tab=statutory&itTab=${encodeURIComponent(sub.key)}&entityId=${encodeURIComponent(selectedEntityId || "ALL")}`
                                      : `/?tab=payroll&payrollTab=${encodeURIComponent(sub.key)}&entityId=${encodeURIComponent(selectedEntityId || "ALL")}`
                                }
                                target="_blank"
                                rel="noopener noreferrer"
                                title={`Open ${sub.label} in New Tab`}
                                aria-label={`Open ${sub.label} in New Tab`}
                                className="rounded px-1 py-1 text-[10px] text-slate-400 hover:bg-white/10 hover:text-white shrink-0"
                              >
                                ↗
                              </a>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
          {menuSearchQuery.trim() && (
            <button
              type="button"
              onClick={() => {
                setGatewayQuery(menuSearchQuery.trim());
                setShowGatewaySearch(true);
                if (activeTab !== "dashboard") setSidebarOpen(false);
                setMobileMenuOpen(false);
              }}
              className="w-full rounded-lg border border-indigo-400/40 bg-[#5c4ee5]/25 hover:bg-[#5c4ee5]/45 px-2.5 py-2 text-[11px] font-semibold text-indigo-100 text-left"
            >
              Search &ldquo;{menuSearchQuery.trim()}&rdquo; across all ledgers, parties &amp; options (Alt+G) →
            </button>
          )}
        </nav>

        {/* Bottom Postgres & User Info */}
        <div className="p-3 border-t border-white/10 text-[11px] text-slate-400 space-y-1.5">
          <div className="flex items-center justify-between">
            <span>Database</span>
            <span className="text-emerald-400 font-semibold flex items-center gap-1">
              <Database className="h-3 w-3" /> Postgres Live
            </span>
          </div>
          <div className="truncate text-slate-300">{data.user.email}</div>
        </div>
      </aside>

      {/* MAIN CONTENT SHELL */}
      <div className="flex-1 flex flex-col min-w-0 max-w-full overflow-x-clip">
        {/* Top Clean White Header */}
        <header className="bg-white border-b border-slate-200 px-3 sm:px-4 lg:px-6 py-2 sm:py-3 flex flex-wrap items-center justify-between gap-2 sm:gap-3 sticky top-0 z-20">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => {
                if (activeTab !== "dashboard") {
                  setSidebarOpen((v) => !v);
                  setMobileMenuOpen(false);
                } else {
                  setMobileMenuOpen(true);
                }
              }}
              className={`${activeTab === "dashboard" ? "lg:hidden " : ""}inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold transition ${
                sidebarOpen
                  ? "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                  : "border-[#4c3cce] bg-indigo-50 text-[#4c3cce] hover:bg-indigo-100 shadow-xs"
              }`}
              title={sidebarOpen ? "Hide Menu for Full-Page View" : "Show Menu to Navigate"}
            >
              <Menu className="h-4 w-4 text-[#4c3cce]" />
              <span>{sidebarOpen ? "Hide Menu" : "Menu"}</span>
            </button>
            {activeTab === "dashboard" && (
              <button
                type="button"
                onClick={() => setSidebarOpen((v) => !v)}
                className="hidden lg:inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 px-2.5 py-1.5 text-xs font-semibold text-slate-700"
                title={sidebarOpen ? "Hide Sidebar for Full Width" : "Show Sidebar"}
              >
                <Menu className="h-4 w-4 text-[#4c3cce]" />
                {sidebarOpen ? "Hide Menu" : "Show Menu"}
              </button>
            )}
            {activeTab !== "dashboard" && (
              <button
                type="button"
                onClick={stepBackTab}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 px-2.5 py-1.5 text-xs font-bold text-slate-700"
                title="Go Back (Esc)"
              >
                ← Back <kbd className="hidden sm:inline rounded bg-slate-100 border border-slate-300 px-1 py-0 text-[9.5px] font-mono text-slate-500">Esc</kbd>
              </button>
            )}
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-base font-bold text-slate-900">
                  {selectedEntityId === "ALL"
                    ? `${data.activeTenant.name} — Master Consolidated`
                    : entityMap.get(selectedEntityId)?.name ?? data.activeTenant.name}
                </h1>
                <span className="rounded-full bg-indigo-50 border border-indigo-200 px-2 py-0.5 text-[10px] font-semibold text-[#4c3cce]">
                  {selectedEntityId === "ALL"
                    ? `${entities.length} Linked Companies`
                    : entityMap.get(selectedEntityId)?.is_gst_registered
                      ? "GST Company"
                      : "Non-GST Company"}
                </span>
              </div>
              <p className="text-[11px] text-slate-500">
                {(data.activeTenant.fiscal_year || "FY 2026-27").startsWith("FY")
                  ? data.activeTenant.fiscal_year
                  : `FY ${data.activeTenant.fiscal_year || "2026-27"}`}{" "}
                • Indian GST • Double-Entry • F5 Sale / F9 Purchase / Alt+G Go-To
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setGatewayQuery("");
                setShowGatewaySearch(true);
              }}
              className="inline-flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-indigo-100"
              title="Search Any Option, Report, or Module (Alt+G)"
            >
              <Search className="h-3.5 w-3.5 text-[#4c3cce]" />
              <span className="hidden sm:inline">Search / Go To...</span>
              <span className="sm:hidden">Search</span>
              <kbd className="hidden md:inline rounded bg-white px-1.5 py-0.5 text-[10px] font-mono text-[#4c3cce] border border-indigo-200">
                Alt+G
              </kbd>
            </button>
            {data.tenants.length > 1 && (
              <select
                value={data.activeTenant.id}
                onChange={(e) => reloadWorkspace(e.target.value, "ALL")}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium"
              >
                {data.tenants.map((t) => (
                  <option key={t.id} value={t.id}>
                    Group: {t.name}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={() => setShowPeriodModal(true)}
              className="hidden sm:inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-indigo-50 hover:border-[#4c3cce] transition"
              title='Change Period (F2) — e.g. type "AP 21" for 01-04-21 to 30-04-21'
            >
              <kbd className="rounded bg-indigo-50 border border-indigo-200 px-1 py-0.5 text-[9.5px] font-mono text-[#4c3cce]">F2</kbd>
              <span className="font-mono text-[11px]">
                {periodAllDatesSignal ? "All Dates" : `${formatDateDdMmYy(reportFromDate)} – ${formatDateDdMmYy(reportToDate)}`}
              </span>
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab("financials");
                setReportsViewMode("hub");
                setDisplayReportId("all_ledgers");
              }}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                activeTab === "financials" && reportsViewMode === "hub" && displayReportId === "all_ledgers"
                  ? "border-[#4c3cce] bg-[#4c3cce] text-white shadow-sm"
                  : "border-indigo-200 bg-indigo-50 text-[#4c3cce] hover:bg-indigo-100"
              }`}
              title="Open Fast Fuzzy Ledger Directory (All Ledgers)"
            >
              <BookOpen className="h-3.5 w-3.5" />
              <span>Ledgers</span>
            </button>
            <button
              type="button"
              onClick={() => setShowSubCoRecoModal(true)}
              className="hidden md:inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-bold text-amber-900 hover:bg-amber-100"
              title="Match & Reconcile All Subsidiary Inter-Company Ledgers"
            >
              ⇄ Sub-Co Reco
            </button>
            <button
              type="button"
              onClick={() => {
                setBankEntryPreset({ entryMode: "CONTRA", contraType: "BANK_TO_BANK", defaultPaymentMode: "NEFT" });
                setShowQuickBankModal(true);
              }}
              className="hidden sm:inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 py-1.5 text-xs font-bold text-[#4c3cce] hover:bg-indigo-100"
              title="Bank-to-Bank / Cash Contra Transfer within the same company"
            >
              ⇄ Contra
            </button>
            <button
              type="button"
              onClick={() => { setBankEntryPreset(null); setShowQuickBankModal(true); }}
              className="hidden sm:inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
              title="Easy Bank / Cash Book Entry — Payment / Receipt / Contra"
            >
              + Bank / Cash
            </button>
            <button
              type="button"
              onClick={() => openCreateInvoice("PURCHASE")}
              className="hidden sm:inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              + Purchase Bill
            </button>
            <button
              type="button"
              onClick={() => setActiveTab("developer")}
              className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                activeTab === "developer"
                  ? "border-[#4c3cce] bg-indigo-50 text-[#4c3cce]"
                  : "border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
              title="Open Developer Portal"
            >
              <Code2 className="h-3.5 w-3.5 text-[#4c3cce]" />
              <span className="hidden sm:inline">Dev</span>
            </button>
            <button
              type="button"
              onClick={() => reloadWorkspace()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
              title="Refresh Data"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <ChangePasswordControl />
            <button
              type="button"
              onClick={handleSignOut}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              <LogOut className="h-3.5 w-3.5" /> Sign Out
            </button>
          </div>
        </header>

        {/* Status / Error Alerts */}
        {(statusBanner || errorBanner) && (
          <div className="px-4 lg:px-6 pt-3 space-y-2">
            {statusBanner && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800 flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                  {statusBanner}
                </span>
                <button type="button" onClick={() => setStatusBanner(null)} className="text-emerald-600 font-bold">
                  ✕
                </button>
              </div>
            )}
            {errorBanner && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-800 flex items-center justify-between">
                <span className="flex items-center gap-2">
                  <AlertTriangle className="h-4 w-4 text-rose-600" />
                  {formatApiError(errorBanner, "Unexpected error")}
                </span>
                <button type="button" onClick={() => setErrorBanner(null)} className="text-rose-600 font-bold">
                  ✕
                </button>
              </div>
            )}
          </div>
        )}

        {/* 4-Stage ERP Workflow Progress Stepper (Dashboard -> Master Creation -> Transaction -> Reporting) */}
        {activeTab === "dashboard" && (
        <div className="bg-white border-b border-slate-200 px-4 lg:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              {
                num: 1,
                label: "1. Dashboard",
                targetTab: "dashboard" as TabId,
                active: activeTab === "dashboard",
              },
              {
                num: 2,
                label: "2. Master Creation",
                targetTab: "inventory" as TabId,
                active: ["entities", "parties", "inventory", "accounting", "invoice_design"].includes(activeTab),
              },
              {
                num: 3,
                label: "3. Transaction",
                targetTab: "purchases_list" as TabId,
                active: ["vouchers", "sales_list", "purchases_list", "bank", "byos"].includes(activeTab),
              },
              {
                num: 4,
                label: "4. Reporting & Verifier",
                targetTab: "registers" as TabId,
                active: [
                  "financials",
                  "registers",
                  "stock_costing",
                  "master_ledger",
                  "gst",
                  "statutory",
                  "payroll",
                  "manufacturing",
                  "ai",
                  "admin",
                  "developer",
                ].includes(activeTab),
              },
            ].map((st, idx) => (
              <div key={st.num} className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setActiveTab(st.targetTab)}
                  className={`rounded-full px-3 py-1 font-semibold transition ${
                    st.active
                      ? "bg-[#4c3cce] text-white shadow-sm"
                      : "bg-slate-100 text-slate-600 hover:bg-indigo-50 hover:text-[#4c3cce]"
                  }`}
                >
                  {st.label}
                </button>
                {idx < 3 && <span className="hidden sm:inline text-slate-300 font-bold">→</span>}
              </div>
            ))}
          </div>
          <span className="text-[11px] font-medium text-slate-500 hidden md:inline">
            SAP • Busy • Tally • Zoho 4-Stage Flow
          </span>
        </div>
        )}

        {/* Knowledge-Guided Preventive Tip Strip */}
        {activeTab === "dashboard" && (
          <ContextualKnowledgeBar
            activeTab={activeTab}
            onOpenFullCoach={() => setActiveTab("ai")}
          />
        )}

        {/* MAIN WORKSPACE CONTENT */}
        <main className={`flex-1 pb-24 ${activeTab === "dashboard" ? "p-4 lg:p-6 space-y-6" : "p-2 sm:p-3 lg:p-4 space-y-3"}`}>
          {/* ===================== 1. DASHBOARD ===================== */}
          {activeTab === "dashboard" && (
            <div className="space-y-4">
              {/* Compact, Non-Bulky Service-Profile & Mode Bar (System-Wise Loading) */}
              <div className="bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 shadow-sm space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2 min-w-0">
                    <span className="inline-flex items-center gap-1.5 rounded-full bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 text-[11px] font-bold text-[#4c3cce]">
                      <Layers className="h-3 w-3" />
                      {complianceProfile.mode === "COMPLIANCE_SUITE" ? "Compliance Suite Mode" : "Full ERP Mode"}
                    </span>
                    <span className="text-[11px] text-slate-500">
                      {complianceProfile.services.length}/{COMPLIANCE_SERVICE_CATALOG.length} active
                      {openTasksCount > 0 ? ` • ${openTasksCount} open tasks` : ""}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setShowDashLauncher((v) => !v)}
                      className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                        showDashLauncher ? "border-[#4c3cce] bg-indigo-50 text-[#4c3cce]" : "border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-700"
                      }`}
                    >
                      {showDashLauncher ? "Hide 17 Apps ▴" : "17 Apps Grid ▾"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setProfileDrawerOpen((v) => !v)}
                      className="rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-700"
                    >
                      {profileDrawerOpen ? "Hide Modules ▴" : "Select Modules ▾"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSuiteSubTab("clients");
                        setActiveTab("compliance_suite");
                      }}
                      className="rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1 text-[11px] font-bold text-emerald-800"
                    >
                      Client Desk →
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSuiteSubTab("home");
                        setActiveTab("compliance_suite");
                      }}
                      className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-2.5 py-1 text-[11px] font-bold text-white"
                    >
                      CA Suite →
                    </button>
                  </div>
                </div>
                {profileDrawerOpen && (
                  <div className="pt-2 border-t border-slate-100 space-y-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                      <button
                        type="button"
                        disabled={profileBusy}
                        onClick={() => void updateDashboardProfile("FULL_ERP", complianceProfile.services)}
                        className={`rounded-md px-2.5 py-1 font-bold border ${
                          complianceProfile.mode === "FULL_ERP" ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white text-slate-600 border-slate-200"
                        }`}
                      >
                        Full ERP
                      </button>
                      <button
                        type="button"
                        disabled={profileBusy}
                        onClick={() => void updateDashboardProfile("COMPLIANCE_SUITE", complianceProfile.services)}
                        className={`rounded-md px-2.5 py-1 font-bold border ${
                          complianceProfile.mode === "COMPLIANCE_SUITE" ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white text-slate-600 border-slate-200"
                        }`}
                      >
                        Compliance Suite Only
                      </button>
                      <span className="text-[10px] text-slate-400 ml-1">Choose only what you need — keeps dashboard fast &amp; light.</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {COMPLIANCE_SERVICE_CATALOG.map((svc) => {
                        const on = complianceProfile.services.includes(svc.key);
                        return (
                          <button
                            key={svc.key}
                            type="button"
                            disabled={profileBusy}
                            onClick={() => {
                              const next = on
                                ? complianceProfile.services.filter((k) => k !== svc.key)
                                : [...complianceProfile.services, svc.key];
                              if (next.length === 0) return;
                              void updateDashboardProfile(complianceProfile.mode, next);
                            }}
                            title={svc.description}
                            className={`rounded-full border px-2.5 py-0.5 text-[11px] font-semibold transition ${
                              on ? "border-indigo-300 bg-indigo-50 text-[#4c3cce]" : "border-slate-200 bg-slate-50 text-slate-400 line-through"
                            }`}
                          >
                            {svc.shortLabel}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              {showDashLauncher && (() => {
                const actEnt = entities.find((e) => e.id === voucherEntityId) ?? entities[0] ?? null;
                const ef = parseEntityFeatures(actEnt?.feature_flags);
                const appInfo = computeCompanyProfileApplicability({
                  constitution: ef.legalConstitution || "PROPRIETORSHIP",
                  isGstRegistered: Boolean(actEnt?.is_gst_registered),
                  tdsEnabled: Boolean(ef.tds),
                  importExportEnabled: Boolean(ef.importExport),
                });
                return (
                  <div className="bg-white border border-slate-200 rounded-xl p-3 shadow-sm space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="font-bold text-slate-900">17-App ERP &amp; Compliance Suite Launcher</span>
                      <span className="text-slate-500">{appInfo.summaryNote}</span>
                    </div>
                    <SuiteAppLauncher applicability={appInfo} compact onSelectTile={openLauncherTile} />
                  </div>
                );
              })()}

              {complianceProfile.mode === "COMPLIANCE_SUITE" ? (
                <div className="space-y-3">
                  {(() => {
                    const actEnt = entities.find((e) => e.id === voucherEntityId) ?? entities[0] ?? null;
                    const ef = parseEntityFeatures(actEnt?.feature_flags);
                    const appInfo = computeCompanyProfileApplicability({
                      constitution: ef.legalConstitution || "PROPRIETORSHIP",
                      isGstRegistered: Boolean(actEnt?.is_gst_registered),
                      tdsEnabled: Boolean(ef.tds),
                      importExportEnabled: Boolean(ef.importExport),
                    });
                    return (
                      <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-sm space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-bold text-slate-900">Your Compliance &amp; Multi-Client Launcher</span>
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="text-[11px] text-[#4c3cce] font-semibold">{appInfo.summaryNote}</span>
                            <button
                              type="button"
                              onClick={() => {
                                setSuiteSubTab("clients");
                                setActiveTab("compliance_suite");
                              }}
                              className="rounded-lg bg-emerald-600 hover:bg-emerald-700 px-2.5 py-1 text-[11px] font-bold text-white"
                            >
                              Open Multi-Client Desk (Tax/TDS/Bal/ROC/CMA/SFT) →
                            </button>
                          </div>
                        </div>
                        <SuiteAppLauncher applicability={appInfo} onSelectTile={openLauncherTile} />
                      </div>
                    );
                  })()}
                </div>
              ) : (
              <>
              {/* Top 4 Zoho + Tally + GST Pulse KPI Cards */}
              <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm min-w-0">
                  <div className="text-xs font-semibold text-emerald-700 flex items-center justify-between gap-2">
                    <span>To Collect (Receivables)</span>
                    <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] shrink-0">SALES</span>
                  </div>
                  <div className="mt-2 text-lg sm:text-xl font-extrabold font-mono text-slate-900 break-all">
                    ₹{fmt(kpi.toCollect)}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    Total Sales Billed: ₹{fmt(kpi.salesTotal)}
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm min-w-0">
                  <div className="text-xs font-semibold text-rose-700 flex items-center justify-between gap-2">
                    <span>To Pay (Payables)</span>
                    <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[10px] shrink-0">PURCHASE</span>
                  </div>
                  <div className="mt-2 text-lg sm:text-xl font-extrabold font-mono text-slate-900 break-all">
                    ₹{fmt(kpi.toPay)}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    Purchases &amp; Expenses: ₹{fmt(kpi.purchaseTotal)}
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm min-w-0">
                  <div className="text-xs font-semibold text-[#4c3cce] flex items-center justify-between gap-2">
                    <span>Cash &amp; Bank / Net Profit</span>
                    <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] shrink-0">BOOKS</span>
                  </div>
                  <div className="mt-2 text-lg sm:text-xl font-extrabold font-mono text-slate-900 break-all">
                    ₹{fmt(kpi.cashClosing)}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500">
                    Net Profit (Full FY): ₹{fmt(data.financials?.pnl.netProfit ?? 0)} •{" "}
                    {data.workspace?.totalVouchersCount && data.workspace.totalVouchersCount > (data.workspace?.vouchers.length ?? 0)
                      ? `Loaded ${data.workspace?.vouchers.length ?? 0} of ${data.workspace.totalVouchersCount.toLocaleString("en-IN")} Vouchers`
                      : `${data.workspace?.vouchers.length ?? 0} Vouchers`}
                  </div>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm min-w-0">
                  <div className="text-xs font-semibold text-sky-700 flex items-center justify-between gap-2">
                    <span>Indian GST &amp; Audit Position</span>
                    <span className="rounded-full bg-sky-50 px-2 py-0.5 text-[10px] shrink-0">GSTIN</span>
                  </div>
                  <div className="mt-2 text-lg sm:text-xl font-extrabold font-mono text-slate-900 break-all">
                    {kpi.netGstPayable >= 0 ? `₹${fmt(kpi.netGstPayable)}` : `ITC ₹${fmt(Math.abs(kpi.netGstPayable))}`}
                  </div>
                  <div className="mt-1 text-[11px] text-slate-500 flex items-center justify-between gap-2">
                    <span>Out: ₹{fmt(kpi.outputGst)} • ITC: ₹{fmt(kpi.inputGst)}</span>
                    {tenantModuleSummary.gst && (
                      <button type="button" onClick={() => setActiveTab("gst")} className="text-[#4c3cce] font-semibold hover:underline shrink-0">
                        Returns →
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Clean Gateway Action Strip — Strictly Core Accounting + Enabled Opt-In Modules */}
              <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="text-xs font-bold text-slate-800 uppercase tracking-wide">
                    Gateway of EasyAccount — Core Books (Simple Mode)
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab("entities")}
                    className="text-[11px] font-semibold text-[#4c3cce] hover:underline"
                  >
                    {isMainUser ? "Manage Companies & F11 Toggles →" : "View Companies & F11 (Read-Only) →"}
                  </button>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 text-xs">
                  <button
                    type="button"
                    onClick={() => openCreateInvoice("SALES")}
                    className="border border-slate-200 hover:border-[#4c3cce] bg-slate-50/70 hover:bg-indigo-50/40 rounded-xl p-3 text-left font-semibold text-slate-800 flex items-center justify-between"
                  >
                    <span className="flex items-center gap-2">
                      <Plus className="h-4 w-4 text-[#4c3cce]" /> Sales Invoice
                    </span>
                    <kbd className="rounded bg-white px-1.5 py-0.5 text-[10px] font-mono border border-slate-200">F5</kbd>
                  </button>
                  <button
                    type="button"
                    onClick={() => openCreateInvoice("PURCHASE")}
                    className="border border-slate-200 hover:border-[#4c3cce] bg-slate-50/70 hover:bg-amber-50/40 rounded-xl p-3 text-left font-semibold text-slate-800 flex items-center justify-between"
                  >
                    <span className="flex items-center gap-2">
                      <ShoppingBag className="h-4 w-4 text-amber-600" /> Purchase Bill
                    </span>
                    <kbd className="rounded bg-white px-1.5 py-0.5 text-[10px] font-mono border border-slate-200">F9</kbd>
                  </button>
                  <button
                    type="button"
                    onClick={() => openCreateInvoice("JOURNAL")}
                    className="border border-slate-200 hover:border-[#4c3cce] bg-slate-50/70 hover:bg-indigo-50/40 rounded-xl p-3 text-left font-semibold text-slate-800 flex items-center justify-between"
                  >
                    <span className="flex items-center gap-2">
                      <BookOpen className="h-4 w-4 text-[#4c3cce]" /> Journal Entry
                    </span>
                    <kbd className="rounded bg-white px-1.5 py-0.5 text-[10px] font-mono border border-slate-200">F7</kbd>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab("bank")}
                    className="border border-slate-200 hover:border-[#4c3cce] bg-slate-50/70 hover:bg-emerald-50/40 rounded-xl p-3 text-left font-semibold text-slate-800 flex items-center justify-between"
                  >
                    <span className="flex items-center gap-2">
                      <Wallet className="h-4 w-4 text-emerald-600" /> Bank &amp; Receipt
                    </span>
                    <span className="text-[10px] text-slate-400">Contra</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab("utilities")}
                    className="border border-indigo-200 hover:border-[#4c3cce] bg-indigo-50/70 hover:bg-indigo-100/70 rounded-xl p-3 text-left font-semibold text-[#4c3cce] flex items-center justify-between"
                  >
                    <span className="flex items-center gap-2">
                      <Wrench className="h-4 w-4 text-[#4c3cce]" /> Make BOE JSON
                    </span>
                    <span className="rounded bg-white px-1.5 py-0.5 text-[10px] font-mono border border-indigo-200">EWB</span>
                  </button>
                </div>

                {(tenantModuleSummary.gst || tenantModuleSummary.payroll || tenantModuleSummary.manufacturing || tenantModuleSummary.statutory) && (
                  <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="text-slate-400 font-semibold">Enabled F11 Modules:</span>
                    {tenantModuleSummary.gst && (
                      <button type="button" onClick={() => setActiveTab("gst")} className="rounded-full bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 font-semibold text-[#4c3cce]">
                        GST Returns &amp; E-Way Bill
                      </button>
                    )}
                    {tenantModuleSummary.payroll && (
                      <button type="button" onClick={() => setActiveTab("payroll")} className="rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 font-semibold text-emerald-800">
                        Employees, Attendance &amp; EPF/ESIC
                      </button>
                    )}
                    {tenantModuleSummary.manufacturing && (
                      <button type="button" onClick={() => setActiveTab("manufacturing")} className="rounded-full bg-amber-50 border border-amber-200 px-2.5 py-0.5 font-semibold text-amber-800">
                        BOM, Job Work &amp; Costing
                      </button>
                    )}
                    {tenantModuleSummary.statutory && (
                      <button type="button" onClick={() => setActiveTab("statutory")} className="rounded-full bg-slate-100 border border-slate-300 px-2.5 py-0.5 font-semibold text-slate-700">
                        TDS 26Q / 27Q &amp; FVU
                      </button>
                    )}
                  </div>
                )}
              </div>

              {/* Consolidated Master Company Card */}
              <div className="bg-gradient-to-r from-[#4c3cce] to-indigo-600 rounded-xl p-4 text-white shadow-sm flex flex-wrap items-center justify-between gap-4">
                <div className="space-y-0.5">
                  <div className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider">
                    <Layers className="h-3 w-3" /> Master Consolidated Company • {entities.length} Linked
                  </div>
                  <p className="text-xs text-indigo-100">
                    {entities.filter((e) => e.is_gst_registered).length} GST •{" "}
                    {entities.filter((e) => !e.is_gst_registered).length} Non-GST companies auto-consolidated into Balance Sheet, P&amp;L &amp; Party Ledgers.
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setActiveTab("master_ledger")}
                    className="rounded-lg bg-white px-3.5 py-1.5 text-xs font-bold text-[#4c3cce] hover:bg-indigo-50"
                  >
                    Combined Ledger &amp; Statements
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveTab("entities")}
                    className="rounded-lg border border-white/30 bg-white/10 px-3 py-1.5 text-xs font-semibold text-white hover:bg-white/20"
                  >
                    {isMainUser ? "F11 Modules / + Company" : "View Companies & F11"}
                  </button>
                </div>
              </div>

              {/* Recent Transactions Table */}
              <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
                <div className="px-5 py-3.5 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-slate-900">Recent Transactions</h3>
                  <button
                    type="button"
                    onClick={() => setActiveTab("sales_list")}
                    className="text-xs font-semibold text-[#4c3cce] hover:underline"
                  >
                    View All Invoices →
                  </button>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold text-left">
                        <th className="py-2.5 px-4">Date</th>
                        <th className="py-2.5 px-4">Number</th>
                        <th className="py-2.5 px-4">Party Name</th>
                        <th className="py-2.5 px-4">Company</th>
                        <th className="py-2.5 px-4">Type</th>
                        <th className="py-2.5 px-4 text-right">Amount</th>
                        <th className="py-2.5 px-4 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(data.workspace?.vouchers ?? []).slice(0, 12).map((v) => {
                        const ent = entityMap.get(v.entity_id);
                        const entTag = ent?.is_gst_registered ? "GST" : "Non-GST";
                        const entLabel = ent
                          ? /\(HQ\s*-\s*Non-GST\)/i.test(ent.name) || new RegExp(`\\(${entTag}\\)\\s*$`, "i").test(ent.name)
                            ? ent.name
                            : `${ent.name} (${entTag})`
                          : "Company";
                        const cleanParty = (v.party_name || v.narration || "General")
                          .replace(/^(\d{2}\/\d{2}\/\d{4}\s+)+/, "")
                          .replace(/\s+\d+\.\d{2}\s+\d+\.\d{2}\s*$/, "")
                          .trim();
                        return (
                          <tr key={v.id} className="hover:bg-slate-50">
                            <td className="py-2.5 px-3 font-mono text-slate-600 whitespace-nowrap">{formatDateDdMmYy(v.posting_date)}</td>
                            <td className="py-2.5 px-3 font-mono font-bold text-[#4c3cce] whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => setRecentInspectModal({ voucherId: v.id, mode: "view" })}
                                className="hover:underline"
                                title="Open Voucher (Read-Only)"
                              >
                                {v.voucher_number}
                              </button>
                            </td>
                            <td className="py-2.5 px-3 font-semibold text-slate-900 max-w-xs truncate" title={v.party_name || v.narration || ""}>
                              {v.party_name ? (
                                <button
                                  type="button"
                                  onClick={() => setLedgerViewer({ kind: "PARTY", name: v.party_name || "" })}
                                  className="text-left hover:text-[#4c3cce] hover:underline truncate max-w-full"
                                  title="Open Complete Party Ledger Statement"
                                >
                                  {cleanParty || v.party_name}
                                </button>
                              ) : (
                                cleanParty
                              )}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <span className="rounded bg-slate-100 px-2 py-0.5 text-[10.5px] font-medium text-slate-700 whitespace-nowrap">
                                {entLabel}
                              </span>
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap text-[11px] font-semibold text-slate-700">{v.voucher_type}</td>
                            <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                              {v.currency_code && v.currency_code !== "INR" && Number(v.forex_amount || 0) !== 0 && (
                                <div className="text-[10px] font-bold text-[#4c3cce]">
                                  {v.currency_code} {fmt(Math.abs(Number(v.forex_amount || 0)))}
                                </div>
                              )}
                              ₹{fmt(Number(v.total_amount))}
                            </td>
                            <td className="py-2.5 px-3 text-right whitespace-nowrap">
                              <div className="inline-flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => setRecentInspectModal({ voucherId: v.id, mode: "view" })}
                                  className="rounded border border-slate-300 bg-white px-2 py-1 text-[10.5px] font-semibold text-slate-700 hover:bg-slate-100"
                                  title="Read-Only View (Esc to close)"
                                >
                                  View
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setRecentInspectModal({ voucherId: v.id, mode: "alter" })}
                                  className="rounded border border-amber-400 bg-amber-50 px-2 py-1 text-[10.5px] font-bold text-amber-950 hover:bg-amber-100"
                                  title="Alter, Cancel, Duplicate, or Delete Voucher"
                                >
                                  Alter
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                      {(data.workspace?.vouchers ?? []).length === 0 && (
                        <tr>
                          <td colSpan={7} className="py-8 text-center text-slate-400">
                            No transactions yet. Click &quot;+ Create Sales Invoice&quot; on the left to get started!
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* System-Wise On-Demand Panels (Load Only When Opened to Keep Dashboard Fast & Light) */}
              <div className="bg-white border border-slate-200 rounded-xl p-3 shadow-sm flex flex-wrap items-center justify-between gap-2 text-xs">
                <span className="text-[11px] font-semibold text-slate-500">On-Demand Panels (click to load):</span>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setShowDashAnalytics((v) => !v)}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                      showDashAnalytics ? "border-[#4c3cce] bg-indigo-50 text-[#4c3cce]" : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {showDashAnalytics ? "Hide Analytics ▴" : "Analytics & Charts ▾"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowDashAnomaly((v) => !v)}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                      showDashAnomaly ? "border-[#4c3cce] bg-indigo-50 text-[#4c3cce]" : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {showDashAnomaly ? "Hide Anomaly Monitor ▴" : "Anomaly Monitor ▾"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowDashAcademy((v) => !v)}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                      showDashAcademy ? "border-[#4c3cce] bg-indigo-50 text-[#4c3cce]" : "border-slate-200 bg-slate-50 text-slate-700 hover:bg-slate-100"
                    }`}
                  >
                    {showDashAcademy ? "Hide Video Academy ▴" : "Video Academy (10 Modules) ▾"}
                  </button>
                </div>
              </div>

              {showDashAnomaly && data.activeTenant && (
                <DualAnomalyMonitorPanel
                  tenantId={data.activeTenant.id}
                  role="USER"
                  compact={true}
                  onOpenVoucher={(voucherId) => {
                    const match = data.workspace?.vouchers.find((v) => v.id === voucherId);
                    if (match) void openVoucherInStudio(match);
                  }}
                />
              )}

              {showDashAnalytics && (
                <DashboardBusinessStats
                  vouchers={data.workspace?.vouchers ?? []}
                  parties={data.workspace?.partyProfiles ?? []}
                  totalVouchersCount={data.workspace?.totalVouchersCount}
                  totalPartiesCount={data.workspace?.totalPartiesCount}
                  totalJournalsCount={data.workspace?.totalJournalsCount}
                  totalBankTurnover={data.workspace?.totalBankTurnover}
                  itemCount={data.workspace?.totalItemsCount ?? (data.workspace?.inventoryItems?.length ?? 0)}
                  ledgerCount={data.financials?.trialBalance?.length ?? 0}
                  netProfit={data.financials?.pnl.netProfit ?? 0}
                  fyRevenue={data.financials?.pnl.revenue ?? 0}
                  onOpenPartyLedger={(partyName) => setLedgerViewer({ kind: "PARTY", name: partyName })}
                  onNavigateTab={(t) => setActiveTab(t)}
                />
              )}

              {showDashAcademy && (
                <div className="rounded-xl bg-gradient-to-r from-[#1c1f2e] via-indigo-950 to-[#4c3cce] text-white p-4 shadow-sm space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="text-xs font-bold flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-emerald-400/20 border border-emerald-300/40 px-2 py-0.5 text-[10px] font-mono text-emerald-200">
                          VIDEO PPT ACADEMY • 10 MODULES • 41 TOPICS
                        </span>
                        <span>End-to-End Working, Reporting &amp; Filing Tutorials (Sample Data)</span>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <a href="/guide" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 px-3 py-1.5 text-xs font-extrabold">
                        Play Video Academy ↗
                      </a>
                      <a href={`/finalization?tenantId=${encodeURIComponent(data.activeTenant?.id || "")}&entityId=${encodeURIComponent(selectedEntityId || "ALL")}`} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1.5 rounded-lg bg-white/15 hover:bg-white/25 border border-white/25 text-white px-3 py-1.5 text-xs font-bold">
                        BS Finalization Studio ↗
                      </a>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2 text-[11px]">
                    {[
                      ["overview", "1. Overview & Rules", "00:00"],
                      ["masters", "2. Companies & Masters", "01:16"],
                      ["vouchers", "3. Vouchers & AI Import", "02:36"],
                      ["reports", "4. Core Reports & Drill", "04:22"],
                      ["inventory", "5. Inventory & Matrix", "05:38"],
                      ["finalization", "6. BS Finalization", "06:52"],
                      ["gst", "7. GST (70 Live APIs)", "08:12"],
                      ["incometax_tds", "8. IT, 3CD & TDS", "09:34"],
                      ["epfo_esic_mca", "9. EPFO, ESIC & MCA", "10:50"],
                      ["recon_ai", "10. Recon, AI & News", "12:06"],
                    ].map(([id, label, ts]) => (
                      <a key={id} href={`/guide?module=${encodeURIComponent(id)}`} target="_blank" rel="noreferrer" className="rounded-lg border border-white/15 bg-white/10 hover:bg-white/20 px-2.5 py-1.5 font-semibold text-white truncate flex items-center justify-between gap-1">
                        <span className="truncate">{label}</span>
                        <span className="font-mono text-[9px] text-emerald-300 shrink-0">{ts} ↗</span>
                      </a>
                    ))}
                  </div>
                </div>
              )}
              </>
              )}
            </div>
          )}

          {/* ===================== 2. CREATE / EDIT INVOICE STUDIO ===================== */}
          {activeTab === "vouchers" && (
            <div className="space-y-3">
              {currentEntityFlags?.form3cdAudit && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-bold">Form 3CD Compliance Mode Active ({currentVoucherEntity?.company_code}):</span>{" "}
                    Cash expense &gt;₹10,000 triggers Sec 40A(3) disallowance • Loans/Repayments ≥₹20,000 require Banking channel (Sec 269SS/269T) • Cash receipt ≥₹2L barred u/s 269ST • MSME Dues 45d u/s 43B(h).
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTab("statutory")}
                    className="rounded-lg bg-amber-900 px-2.5 py-1 text-[11px] font-semibold text-white whitespace-nowrap"
                  >
                    Open 3CD Checklist
                  </button>
                </div>
              )}
              <SalesInvoiceStudio
              tenantId={data.activeTenant.id}
              entities={entities}
              selectedEntityId={voucherEntityId}
              onSelectEntityId={setVoucherEntityId}
              canManageCompanyFeatures={isMainUser}
              voucherType={
                voucherType === "SALES" ||
                voucherType === "PURCHASE" ||
                voucherType === "CREDIT_NOTE" ||
                voucherType === "DEBIT_NOTE" ||
                voucherType === "JOURNAL" ||
                voucherType === "MANUFACTURING"
                  ? voucherType
                  : "SALES"
              }
              onSwitchVoucherType={(next) => {
                if (next === "PAYROLL") {
                  setActiveTab("payroll");
                } else if (next === "BANK" || next === "EXPENSE" || next === "INTER_BRANCH") {
                  setVoucherType(next);
                  setActiveTab("bank");
                } else {
                  setVoucherType(next);
                }
              }}
              accounts={entityAccounts}
              trialBalance={data.financials?.trialBalance ?? []}
              parties={data.workspace?.partyProfiles ?? []}
              inventoryItems={data.workspace?.inventoryItems ?? []}
              allVouchers={data.workspace?.vouchers ?? []}
              allJournalLines={data.workspace?.journalLines ?? []}
              allInventoryLines={data.workspace?.voucherInventoryLines ?? []}
              lastPostedVoucher={data.workspace?.vouchers[0] ?? null}
              alteringVoucher={alteringVoucher}
              reconHighlight={reconAlterHighlight}
              onClearReconHighlight={() => setReconAlterHighlight(null)}
              alteringLines={
                fetchedAlterJournalLines.length > 0
                  ? fetchedAlterJournalLines
                  : (data.workspace?.journalLines ?? []).filter(
                      (l) => l.voucher_id === alteringVoucher?.id
                    )
              }
              alteringInventoryLines={
                fetchedAlterInvLines.length > 0
                  ? fetchedAlterInvLines
                  : (data.workspace?.voucherInventoryLines ?? []).filter(
                      (l) => l.voucher_id === alteringVoucher?.id
                    )
              }
              onCancelAlter={() => {
                setAlteringVoucher(null);
                setReconAlterHighlight(null);
                setFetchedAlterInvLines([]);
                setFetchedAlterJournalLines([]);
              }}
              onViewLedger={(accountId, name) => {
                setLedgerFilterType("ALL");
                setLedgerFilterFrom("");
                setLedgerFilterTo("");
                setLedgerFilterSearch("");
                setLedgerViewer({ kind: "LEDGER", name, accountId });
              }}
              onViewPartyLedger={openPartyLedgerViewer}
              onStepBack={() => {
                setAlteringVoucher(null);
                setReconAlterHighlight(null);
                setFetchedAlterInvLines([]);
                setFetchedAlterJournalLines([]);
                const fallbackTab: TabId =
                  voucherType === "PURCHASE" ? "purchases_list" : voucherType === "SALES" ? "sales_list" : "dashboard";
                if (tabHistoryRef.current.length > 1) {
                  stepBackTab();
                } else {
                  setActiveTab(prevTabForStudioRef.current !== "vouchers" ? prevTabForStudioRef.current : fallbackTab);
                }
              }}
              onOpenVoucherById={(vid) => {
                const hit =
                  (data.workspace?.vouchers ?? []).find((x) => x.id === vid) ??
                  (listVouchers ?? []).find((x) => x.id === vid) ??
                  null;
                if (hit) {
                  void openVoucherInStudio(hit);
                  return;
                }
                const tId = data.activeTenant?.id;
                if (!tId) return;
                fetch(`/api/accounting/vouchers?tenantId=${encodeURIComponent(tId)}&voucherId=${encodeURIComponent(vid)}`, { cache: "no-store" })
                  .then((r) => (r.ok ? r.json() : null))
                  .then((json) => {
                    if (json?.voucher) void openVoucherInStudio(json.voucher as Voucher);
                  })
                  .catch(() => {});
              }}
              pendingContainerBundle={pendingContainerBundle}
              initialMultiQueueToken={multiQueueToken}
              onConsumePendingBundle={() => setPendingContainerBundle(null)}
              onReloadWorkspace={reloadWorkspace}
              onStatus={setStatusBanner}
              onError={setErrorBanner}
            />
            </div>
          )}

          {/* ===================== 3. SALES & PURCHASE LISTS ===================== */}
          {(activeTab === "sales_list" || activeTab === "purchases_list") && (
            <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
              <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    {activeTab === "sales_list" ? "Sales Invoices" : "Purchase Bills & Expenses"}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {selectedEntityId === "ALL"
                      ? "Showing combined entries across all linked companies"
                      : `Filtered to ${entityMap.get(selectedEntityId)?.name ?? "Selected Company"}`}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    value={listSearch}
                    onChange={(e) => {
                      setListSearch(e.target.value);
                      setListPage(1);
                    }}
                    placeholder="Search invoice # or party..."
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={() => {
                      openCreateInvoice(activeTab === "sales_list" ? "SALES" : "PURCHASE");
                      setMultiQueueToken((n) => n + 1);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-2 text-xs font-semibold text-[#4c3cce] hover:bg-indigo-100"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Bulk Upload Bills (Draft Queue)
                  </button>
                  <button
                    type="button"
                    onClick={() => openCreateInvoice(activeTab === "sales_list" ? "SALES" : "PURCHASE")}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#3f31b8]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    {activeTab === "sales_list" ? "Create Sales Invoice" : "Create Purchase Bill"}
                  </button>
                </div>
              </div>

              <div className="px-4 py-2 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
                <span className="flex flex-wrap items-center gap-2">
                  <span>
                    {listLoading
                      ? "Loading all vouchers from PostgreSQL..."
                      : `Showing ${(listVouchers ?? []).length} entries on page ${listMeta.page} of ${listMeta.totalPages} (${listMeta.totalCount.toLocaleString("en-IN")} total)`}
                  </span>
                  <span className="hidden sm:inline rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 text-[10px] font-mono text-[#4c3cce]">
                    ↑/↓ Select • Enter Open • Esc Back
                  </span>
                </span>
                {listMeta.totalPages > 1 && (
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={listPage <= 1 || listLoading}
                      onClick={() => setListPage((p) => Math.max(1, p - 1))}
                      className="rounded border border-slate-300 bg-white px-2 py-0.5 font-semibold disabled:opacity-40"
                    >
                      Prev
                    </button>
                    <span className="font-mono font-bold">
                      {listPage}/{listMeta.totalPages}
                    </span>
                    <button
                      type="button"
                      disabled={listPage >= listMeta.totalPages || listLoading}
                      onClick={() => setListPage((p) => Math.min(listMeta.totalPages, p + 1))}
                      className="rounded border border-slate-300 bg-white px-2 py-0.5 font-semibold disabled:opacity-40"
                    >
                      Next
                    </button>
                  </div>
                )}
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-500 font-semibold text-left">
                      <th className="py-2.5 px-4 whitespace-nowrap min-w-[140px]">{activeTab === "purchases_list" ? "Entry / Party Date" : "Date"}</th>
                      <th className="py-2.5 px-4">{activeTab === "purchases_list" ? "Voucher / Bill No" : "Invoice No"}</th>
                      <th className="py-2.5 px-4">Party Name</th>
                      <th className="py-2.5 px-4">Stock Items &amp; Alt Units</th>
                      <th className="py-2.5 px-4">Company</th>
                      <th className="py-2.5 px-4 text-right">Taxable</th>
                      <th className="py-2.5 px-4 text-right">GST</th>
                      <th className="py-2.5 px-4 text-right">Total ₹</th>
                      <th className="py-2.5 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(listVouchers ??
                      (data.workspace?.vouchers ?? [])
                        .filter((v) =>
                          activeTab === "sales_list"
                            ? v.voucher_type === "SALES"
                            : v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE"
                        )
                        .filter(
                          (v) =>
                            !listSearch.trim() ||
                            v.voucher_number.toLowerCase().includes(listSearch.toLowerCase()) ||
                            (v.party_name || "").toLowerCase().includes(listSearch.toLowerCase())
                        )
                        .map((v) => ({ ...v, inventory_summary: undefined })))
                      .map((v, rowIdx) => {
                        const invSum = v.inventory_summary;
                        const isFocused = rowIdx === listSelectedIdx;
                        return (
                          <tr
                            key={v.id}
                            data-voucher-list-idx={rowIdx}
                            onClick={() => setListSelectedIdx(rowIdx)}
                            onDoubleClick={() => void openVoucherInStudio(v)}
                            className={`cursor-pointer ${isFocused ? "bg-indigo-50/70 ring-2 ring-inset ring-[#4c3cce]" : "hover:bg-slate-50"}`}
                          >
                            <td className="py-2.5 px-4 font-mono whitespace-nowrap">
                              <div>{formatDateDdMmYy(v.posting_date)}</div>
                              {activeTab === "purchases_list" && (
                                <div className="text-[10px] text-[#4c3cce]">
                                  Party Date: {formatDateDdMmYy(v.supplier_invoice_date || v.posting_date)}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-4 font-mono font-bold text-[#4c3cce]">
                              <div>{v.voucher_number}</div>
                              {activeTab === "purchases_list" && v.supplier_invoice_no && (
                                <div className="text-[10px] font-normal text-slate-500">
                                  Bill: {v.supplier_invoice_no}
                                </div>
                              )}
                              {v.currency_code && v.currency_code !== "INR" && (
                                <div className="mt-0.5 inline-flex flex-wrap items-center gap-1 rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce]">
                                  {v.currency_code} {fmt(Math.abs(Number(v.forex_amount || 0)))} @ ₹{Number(v.exchange_rate || 1).toFixed(2)}
                                </div>
                              )}
                              {v.bill_of_entry_no && (
                                <div className="text-[10px] font-semibold text-amber-800">
                                  BOE: {v.bill_of_entry_no}
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-4 font-semibold text-slate-900">
                              {v.party_name ? (
                                <button
                                  type="button"
                                  onClick={() => setLedgerViewer({ kind: "PARTY", name: v.party_name || "" })}
                                  className="text-left hover:text-[#4c3cce] hover:underline"
                                  title="Open Complete Party Ledger Statement"
                                >
                                  {v.party_name}
                                </button>
                              ) : (
                                "Cash"
                              )}
                            </td>
                            <td className="py-2.5 px-4 text-[11px] max-w-[240px]">
                              {invSum && invSum.lineCount > 0 ? (
                                <div className="space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-1">
                                    <span className="rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce]">
                                      {invSum.lineCount} {invSum.lineCount === 1 ? "Item" : "Items"}
                                    </span>
                                    {(invSum.primaryUnits.length > 0 || invSum.altUnits.length > 0) && (
                                      <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[10px] font-mono font-semibold text-emerald-700">
                                        {Array.from(new Set([...invSum.primaryUnits, ...invSum.altUnits])).join(" / ")}
                                      </span>
                                    )}
                                  </div>
                                  {invSum.sampleItems.length > 0 && (
                                    <div className="text-[10px] text-slate-500 truncate" title={invSum.sampleItems.join(", ")}>
                                      {invSum.sampleItems.join(", ")}
                                    </div>
                                  )}
                                </div>
                              ) : (
                                <span className="text-[10px] text-slate-400">Accounting / Service</span>
                              )}
                            </td>
                            <td className="py-2.5 px-4 text-slate-600">{entityMap.get(v.entity_id)?.name ?? "Company"}</td>
                            <td className="py-2.5 px-4 text-right font-mono">₹{fmt(Number(v.taxable_amount))}</td>
                            <td className="py-2.5 px-4 text-right font-mono">₹{fmt(Number(v.gst_amount))}</td>
                            <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-900">
                              {v.currency_code && v.currency_code !== "INR" && Number(v.forex_amount || 0) !== 0 && (
                                <div className="text-[10px] font-bold text-[#4c3cce]">
                                  {v.currency_code} {fmt(Math.abs(Number(v.forex_amount || 0)))}
                                </div>
                              )}
                              ₹{fmt(Number(v.total_amount))}
                            </td>
                            <td className="py-2.5 px-4 text-right space-x-1 whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => void openVoucherInStudio(v)}
                                title="Inspect Stock Items & Edit in Studio"
                                className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
                              >
                                Inspect / Edit
                              </button>
                              <button
                                type="button"
                                data-ledger-alter-btn="1"
                                onClick={() => {
                                  setSelectedVoucher(v);
                                  setEditLogTargetVoucher(v);
                                  setShowEditLogModal(true);
                                }}
                                title="View Audit Trail & Edit Log (Alt+Q)"
                                className="rounded border border-indigo-200 bg-indigo-50 px-2 py-1 font-semibold text-[#4c3cce] hover:bg-indigo-100"
                              >
                                Alt+Q Log
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* ===================== 4. MASTER COMBINED LEDGER (AUTO CONSOLIDATED COMPANY) ===================== */}
          {activeTab === "master_ledger" && (
            <div className="space-y-6">
              {data.activeTenant && (
                <PanPartyConsolidationPanel
                  tenantId={data.activeTenant.id}
                  selectedEntityId={selectedEntityId}
                />
              )}
              {data.activeTenant && (
                <LedgerReconcilePanel
                  tenantId={data.activeTenant.id}
                  entities={entities}
                  defaultEntityId={selectedEntityId}
                  accounts={data.workspace?.chartOfAccounts ?? []}
                  parties={data.workspace?.partyProfiles ?? []}
                  defaultMode="PARTY_LEDGER"
                />
              )}
              {/* Combined Party Ledger Across Linked Companies */}
              <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
                <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      Master Company — Combined Party Ledger ({entities.length} Linked Companies)
                    </h2>
                    <p className="text-xs text-slate-500">
                      Automatically aggregates every customer &amp; supplier balance across all GST and Non-GST companies in your group.
                    </p>
                  </div>
                  <input
                    value={partyFilterLedger}
                    onChange={(e) => setPartyFilterLedger(e.target.value)}
                    placeholder="Filter party, ID, or group..."
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                </div>
                {linkedGroupSummary.length > 0 && (
                  <div className="bg-indigo-50/60 border-b border-indigo-200 px-5 py-3">
                    <div className="text-[11px] font-bold uppercase tracking-wide text-[#4c3cce] mb-2">
                      Linked Party Group Consolidation (Independent Sub-Ledgers Combined)
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-2.5">
                      {linkedGroupSummary.map((g) => (
                        <div key={g.groupName} className="rounded-lg border border-indigo-200 bg-white px-3 py-2 text-xs">
                          <div className="font-bold text-slate-900">{g.groupName}</div>
                          <div className="text-[10px] text-slate-500 mt-0.5">
                            Linked Ledgers ({g.ledgers.length}): {g.ledgers.join(", ")}
                          </div>
                          <div className="mt-1 flex items-center justify-between font-mono text-[11px]">
                            <span className="text-emerald-700">Sales ₹{fmt(g.totalSales)}</span>
                            <span className="font-bold text-slate-900">
                              Net ₹{fmt(Math.abs(g.netReceivable))} {g.netReceivable >= 0 ? "Dr" : "Cr"}
                            </span>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold text-left">
                        <th className="py-2.5 px-4">Party Name / Unique ID</th>
                        <th className="py-2.5 px-4">Linked Companies Used</th>
                        <th className="py-2.5 px-4 text-right">Entries</th>
                        <th className="py-2.5 px-4 text-right">Combined Sales</th>
                        <th className="py-2.5 px-4 text-right">Combined Purchases</th>
                        <th className="py-2.5 px-4 text-right">Combined Net Balance</th>
                        <th className="py-2.5 px-4 text-right">Ledger Statement</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {combinedPartySummary
                        .filter(
                          (r) =>
                            !partyFilterLedger.trim() ||
                            r.partyName.toLowerCase().includes(partyFilterLedger.trim().toLowerCase()) ||
                            r.partyCode.toLowerCase().includes(partyFilterLedger.trim().toLowerCase()) ||
                            r.groupLedgerName.toLowerCase().includes(partyFilterLedger.trim().toLowerCase())
                        )
                        .map((r) => (
                          <tr key={`${r.partyName}_${r.partyCode}`} className="hover:bg-slate-50">
                            <td className="py-2.5 px-4 font-bold text-slate-900">
                              <div>{r.partyName}</div>
                              <div className="flex flex-wrap gap-1 mt-0.5 font-normal">
                                {r.partyCode && r.partyCode !== r.partyName && (
                                  <span className="rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                                    ID: {r.partyCode}
                                  </span>
                                )}
                                {r.groupLedgerName && (
                                  <span className="rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 text-[10px] text-[#4c3cce]">
                                    Group: {r.groupLedgerName}
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 px-4">
                              <div className="flex flex-wrap gap-1">
                                {Array.from(r.companies).map((cn) => (
                                  <span
                                    key={cn}
                                    className="rounded bg-indigo-50 text-[#4c3cce] px-2 py-0.5 text-[10px] font-semibold"
                                  >
                                    {cn}
                                  </span>
                                ))}
                              </div>
                            </td>
                            <td className="py-2.5 px-4 text-right font-mono">{r.count}</td>
                            <td className="py-2.5 px-4 text-right font-mono text-emerald-700">₹{fmt(r.totalSales)}</td>
                            <td className="py-2.5 px-4 text-right font-mono text-rose-700">₹{fmt(r.totalPurchases)}</td>
                            <td className="py-2.5 px-4 text-right font-mono font-bold text-slate-900">
                              ₹{fmt(Math.abs(r.netReceivable))} {r.netReceivable >= 0 ? "Dr (To Collect)" : "Cr (To Pay)"}
                            </td>
                            <td className="py-2.5 px-4 text-right">
                              <button
                                type="button"
                                onClick={() => setLedgerViewer({ kind: "PARTY", name: r.partyName })}
                                className="rounded border border-indigo-200 bg-indigo-50 px-2 py-1 text-[11px] font-semibold text-[#4c3cce] hover:bg-indigo-100"
                              >
                                View Ledger
                              </button>
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Balance Sheet, Trading/P&L, Cash Flow & Financial Ratios Summary */}
              {data.financials && (() => {
                const f = data.financials;
                const rev = f.pnl.revenue || 0;
                const assets = f.balanceSheet.assets || 0;
                const liabEq = f.balanceSheet.liabilitiesAndEquity || 0;
                const currAssets = f.trialBalance
                  .filter((r) => r.accountGroup === "ASSET")
                  .reduce((s, r) => s + Math.max(0, r.netBalance), 0);
                const currLiab = f.trialBalance
                  .filter((r) => r.accountGroup === "LIABILITY")
                  .reduce((s, r) => s + Math.max(0, r.totalCredit - r.totalDebit), 0);
                const equity = f.trialBalance
                  .filter((r) => r.accountGroup === "EQUITY")
                  .reduce((s, r) => s + Math.max(0, r.totalCredit - r.totalDebit), 0);
                const currentRatio = currLiab > 0 ? (currAssets / currLiab).toFixed(2) : "∞";
                const debtEquity = equity > 0 ? (currLiab / equity).toFixed(2) : "0.00";
                const grossMarginPct = rev > 0 ? (((f.tradingAccount?.grossProfit ?? 0) / rev) * 100).toFixed(1) : "0.0";
                const netMarginPct = rev > 0 ? ((f.pnl.netProfit / rev) * 100).toFixed(1) : "0.0";
                const invList = data.workspace?.inventoryItems ?? [];
                const movList = data.workspace?.inventoryMovements ?? [];
                const hsnSummaryMap = new Map<string, { hsn: string; lines: number; taxable: number; gst: number }>();
                for (const l of data.workspace?.journalLines ?? []) {
                  const h = (l.hsn_code || "").trim();
                  if (!h) continue;
                  const val = Math.max(Number(l.credit) || 0, Number(l.debit) || 0);
                  const rt = Number(l.gst_rate || 0);
                  const prev = hsnSummaryMap.get(h) ?? { hsn: h, lines: 0, taxable: 0, gst: 0 };
                  prev.lines += 1;
                  prev.taxable += val;
                  prev.gst += (val * rt) / 100;
                  hsnSummaryMap.set(h, prev);
                }
                return (
                  <div className="space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3 text-xs">
                      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-1">
                        <div className="text-[11px] font-bold uppercase text-[#4c3cce]">Balance Sheet</div>
                        <div className="flex justify-between"><span>Total Assets:</span><strong className="font-mono">₹{fmt(assets)}</strong></div>
                        <div className="flex justify-between"><span>Liabilities + Equity:</span><strong className="font-mono">₹{fmt(liabEq)}</strong></div>
                        <div className="flex justify-between"><span>Closing Stock:</span><strong className="font-mono text-emerald-700">₹{fmt(f.tradingAccount?.closingStock ?? 0)}</strong></div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-1">
                        <div className="text-[11px] font-bold uppercase text-emerald-700">Trading &amp; P&amp;L</div>
                        <div className="flex justify-between"><span>Sales Revenue:</span><strong className="font-mono">₹{fmt(f.tradingAccount?.salesRevenue ?? rev)}</strong></div>
                        <div className="flex justify-between"><span>Direct Purchases:</span><strong className="font-mono">₹{fmt(f.tradingAccount?.directPurchases ?? 0)}</strong></div>
                        <div className="flex justify-between"><span>Gross / Net Profit:</span><strong className="font-mono text-emerald-700">₹{fmt(f.tradingAccount?.grossProfit ?? 0)} / ₹{fmt(f.pnl.netProfit)}</strong></div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-1">
                        <div className="text-[11px] font-bold uppercase text-sky-700">Cash Flow Statement</div>
                        <div className="flex justify-between"><span>Operating Cash:</span><strong className="font-mono">₹{fmt(f.cashFlow?.operatingCashFlow ?? 0)}</strong></div>
                        <div className="flex justify-between"><span>Investing / Financing:</span><strong className="font-mono">₹{fmt(f.cashFlow?.investingCashFlow ?? 0)} / ₹{fmt(f.cashFlow?.financingCashFlow ?? 0)}</strong></div>
                        <div className="flex justify-between"><span>Net Cash Closing:</span><strong className="font-mono text-sky-700">₹{fmt(f.cashFlow?.netCashClosing ?? 0)}</strong></div>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-1">
                        <div className="text-[11px] font-bold uppercase text-amber-700">Financial Ratios</div>
                        <div className="flex justify-between"><span>Current Ratio / Debt-Eq:</span><strong className="font-mono">{currentRatio}x / {debtEquity}</strong></div>
                        <div className="flex justify-between"><span>Gross Margin / Net Margin:</span><strong className="font-mono">{grossMarginPct}% / {netMarginPct}%</strong></div>
                        <div className="flex justify-between"><span>Working Capital:</span><strong className="font-mono text-amber-700">₹{fmt(currAssets - currLiab)}</strong></div>
                      </div>
                    </div>

                    {/* Stock Movement Analysis, Stock Ledger & HSN Summary */}
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2">
                        <h3 className="text-sm font-bold text-slate-900">
                          Stock Management, Stock Ledger &amp; Movement Analysis ({invList.length} SKUs | {movList.length} Movements)
                        </h3>
                        <div className="overflow-x-auto max-h-56 overflow-y-auto">
                          <table className="w-full text-[11px]">
                            <thead className="bg-slate-50 border-b text-slate-500 text-left">
                              <tr>
                                <th className="py-1.5 px-2">SKU / Item</th>
                                <th className="py-1.5 px-2 text-right">Inward</th>
                                <th className="py-1.5 px-2 text-right">Outward</th>
                                <th className="py-1.5 px-2 text-right">Closing</th>
                                <th className="py-1.5 px-2 text-right">Value (₹)</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {invList.map((it) => {
                                const itemMovs = movList.filter((m) => m.item_id === it.id);
                                const inQty = itemMovs.filter((m) => m.movement_type === "INWARD").reduce((s, m) => s + Number(m.qty), 0);
                                const outQty = itemMovs.filter((m) => m.movement_type === "OUTWARD").reduce((s, m) => s + Number(m.qty), 0);
                                return (
                                  <tr key={it.id}>
                                    <td className="py-1.5 px-2 font-semibold text-slate-900">
                                      {it.name} <span className="font-mono text-[10px] text-slate-500">({it.sku})</span>
                                    </td>
                                    <td className="py-1.5 px-2 text-right font-mono text-emerald-700">+{inQty}</td>
                                    <td className="py-1.5 px-2 text-right font-mono text-rose-700">-{outQty}</td>
                                    <td className="py-1.5 px-2 text-right font-mono font-bold">{Number(it.qty_on_hand)} {it.unit}</td>
                                    <td className="py-1.5 px-2 text-right font-mono">₹{fmt(Number(it.qty_on_hand) * Number(it.avg_cost))}</td>
                                  </tr>
                                );
                              })}
                              {invList.length === 0 && (
                                <tr><td colSpan={5} className="py-4 text-center text-slate-400">No stock SKUs yet.</td></tr>
                              )}
                            </tbody>
                          </table>
                        </div>
                      </div>

                      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2">
                        <h3 className="text-sm font-bold text-slate-900">
                          HSN Summary Report ({hsnSummaryMap.size} HSN Codes)
                        </h3>
                        <div className="overflow-x-auto max-h-56 overflow-y-auto">
                          <table className="w-full text-[11px]">
                            <thead className="bg-slate-50 border-b text-slate-500 text-left">
                              <tr>
                                <th className="py-1.5 px-2">HSN/SAC</th>
                                <th className="py-1.5 px-2 text-right">Entries</th>
                                <th className="py-1.5 px-2 text-right">Taxable Value (₹)</th>
                                <th className="py-1.5 px-2 text-right">Est. GST (₹)</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {Array.from(hsnSummaryMap.values()).map((h) => (
                                <tr key={h.hsn}>
                                  <td className="py-1.5 px-2 font-mono font-bold text-[#4c3cce]">{h.hsn}</td>
                                  <td className="py-1.5 px-2 text-right font-mono">{h.lines}</td>
                                  <td className="py-1.5 px-2 text-right font-mono">₹{fmt(h.taxable)}</td>
                                  <td className="py-1.5 px-2 text-right font-mono font-semibold text-emerald-700">₹{fmt(h.gst)}</td>
                                </tr>
                              ))}
                              {hsnSummaryMap.size === 0 && (
                                <tr><td colSpan={4} className="py-4 text-center text-slate-400">No HSN-tagged voucher lines yet.</td></tr>
                              )}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* Consolidated GL Trial Balance + Neon Function Engine */}
              {/* GSTR-2A Auto-Reconciliation & Dynamic Taxable Adjustment for Bank Charges */}
              <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-emerald-950 flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-emerald-700" />
                      GSTR-2A ↔ Bank Charges Auto-Reconcile &amp; Split
                    </div>
                    <p className="text-[11px] text-emerald-900/80">
                      Matches unsplit Bank Charges with GSTR-2A GST entries on the same date (±5d). Locks exact 2A CGST/SGST/IGST, puts remaining bank debit into Bank Charges Expense, and lets you adjust Taxable Value so both Bank &amp; GST match 100%.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={bank2aBusy}
                      onClick={async () => {
                        if (!data.activeTenant) return;
                        setBank2aBusy(true);
                        setErrorBanner(null);
                        try {
                          const res = await fetch("/api/gst/bank-charges-autofix", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              tenantId: data.activeTenant.id,
                              entityId: currentVoucherEntity?.id,
                              action: "preview",
                            }),
                          });
                          const j = await res.json().catch(() => ({}));
                          if (!res.ok) throw new Error(j.error || "2A Bank Charges scan failed");
                          setBank2aMatches(j.matches ?? []);
                          setStatusBanner(`Found ${(j.matches ?? []).length} Bank Charge(s) matching GSTR-2A entries.`);
                        } catch (err) {
                          setErrorBanner(err instanceof Error ? err.message : "Scan failed");
                        } finally {
                          setBank2aBusy(false);
                        }
                      }}
                      className="rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white px-3 py-1.5 font-semibold disabled:opacity-50"
                    >
                      {bank2aBusy ? "Scanning..." : "Scan 2A Bank Charges"}
                    </button>
                    {bank2aMatches && bank2aMatches.length > 0 && (
                      <button
                        type="button"
                        disabled={bank2aBusy}
                        onClick={async () => {
                          if (!data.activeTenant) return;
                          setBank2aBusy(true);
                          setErrorBanner(null);
                          try {
                            const overrides: Record<string, number> = {};
                            for (const [k, v] of Object.entries(bank2aOverrides)) {
                              const num = Number(v);
                              if (Number.isFinite(num) && num >= 0) overrides[k] = num;
                            }
                            const res = await fetch("/api/gst/bank-charges-autofix", {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({
                                tenantId: data.activeTenant.id,
                                entityId: currentVoucherEntity?.id,
                                action: "apply",
                                taxableOverrides: overrides,
                              }),
                            });
                            const j = await res.json().catch(() => ({}));
                            if (!res.ok) throw new Error(j.error || "Auto-split failed");
                            setStatusBanner(`Auto-corrected ${j.appliedCount ?? 0} Bank Charge entry(ies) with GSTR-2A GST breakup (Reconciled ✓ Green)!`);
                            setBank2aMatches([]);
                            setBank2aOverrides({});
                            await reloadWorkspace();
                          } catch (err) {
                            setErrorBanner(err instanceof Error ? err.message : "Apply failed");
                          } finally {
                            setBank2aBusy(false);
                          }
                        }}
                        className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] text-white px-3 py-1.5 font-semibold disabled:opacity-50"
                      >
                        Auto-Split &amp; Reconcile All ({bank2aMatches.length})
                      </button>
                    )}
                  </div>
                </div>
                {bank2aMatches && bank2aMatches.length > 0 && (
                  <div className="overflow-x-auto bg-white rounded-lg border border-emerald-200">
                    <table className="w-full text-[11px]">
                      <thead className="bg-emerald-100/70 text-emerald-950 border-b border-emerald-200">
                        <tr>
                          <th className="py-1.5 px-2 text-left">Bank Entry</th>
                          <th className="py-1.5 px-2 text-left">2A Entry</th>
                          <th className="py-1.5 px-2 text-right">Bank Debit ₹</th>
                          <th className="py-1.5 px-2 text-right">Fixed GST (2A)</th>
                          <th className="py-1.5 px-2 text-right">Bank Chg Dr ₹</th>
                          <th className="py-1.5 px-2 text-right">Taxable Value ₹</th>
                          <th className="py-1.5 px-2 text-right">Diff ₹</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono">
                        {bank2aMatches.map((m) => {
                          const effTax = Number(bank2aOverrides[m.matchKey] ?? m.taxableAmount);
                          const diff = Number((m.bankChargesExpenseAmount - effTax).toFixed(2));
                          return (
                            <tr key={m.matchKey}>
                              <td className="py-1.5 px-2 font-sans">
                                <div className="font-semibold text-slate-900">{m.bankVoucherNo}</div>
                                <div className="text-[10px] text-slate-500">{m.bankDate}</div>
                              </td>
                              <td className="py-1.5 px-2 font-sans">
                                <div className="font-semibold text-emerald-800">{m.gstr2aVoucherNo}</div>
                                <div className="text-[10px] text-slate-500">{m.supplierName}</div>
                              </td>
                              <td className="py-1.5 px-2 text-right font-bold">₹{fmt(m.bankGrossAmount)}</td>
                              <td className="py-1.5 px-2 text-right text-indigo-700">
                                {m.isInterState ? `IGST ₹${fmt(m.igstAmount)}` : `C ₹${fmt(m.cgstAmount)} + S ₹${fmt(m.sgstAmount)}`}
                              </td>
                              <td className="py-1.5 px-2 text-right font-bold text-slate-900">₹{fmt(m.bankChargesExpenseAmount)}</td>
                              <td className="py-1.5 px-2 text-right">
                                <input
                                  type="number"
                                  step="0.01"
                                  value={bank2aOverrides[m.matchKey] ?? String(m.taxableAmount)}
                                  onChange={(e) => setBank2aOverrides((prev) => ({ ...prev, [m.matchKey]: e.target.value }))}
                                  className="w-24 rounded border border-emerald-300 px-1.5 py-0.5 text-right font-mono"
                                />
                              </td>
                              <td className="py-1.5 px-2 text-right text-amber-700">
                                {Math.abs(diff) >= 0.01 ? `₹${fmt(diff)}` : "0.00"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Master Consolidated Trial Balance (All Companies)
                    </h3>
                    <p className="text-xs text-slate-500">
                      Combined Debit: ₹{fmt(data.financials?.totals.totalDebit ?? 0)} | Combined Credit: ₹
                      {fmt(data.financials?.totals.totalCredit ?? 0)}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleRunLedgerFunction}
                      className="rounded-lg border border-[#4c3cce]/30 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-[#4c3cce]"
                    >
                      Run Live Ledger Function
                    </button>
                    <a
                      href={`/api/accounting/reports?tenantId=${data.activeTenant.id}&format=csv`}
                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                    >
                      Export CSV
                    </a>
                  </div>
                </div>

                {fnResult && (
                  <pre className="rounded-lg bg-slate-900 p-3 text-[11px] text-emerald-300 max-h-40 overflow-auto">
                    {JSON.stringify(fnResult, null, 2)}
                  </pre>
                )}

                <div className="overflow-x-auto max-h-72 overflow-y-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                      <tr>
                        <th className="py-2 px-3">Code</th>
                        <th className="py-2 px-3">Ledger Name</th>
                        <th className="py-2 px-3">Group</th>
                        <th className="py-2 px-3 text-right">Debit</th>
                        <th className="py-2 px-3 text-right">Credit</th>
                        <th className="py-2 px-3 text-right">Net Balance</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(data.financials?.trialBalance ?? []).map((row) => (
                        <tr key={row.accountId} className="hover:bg-slate-50">
                          <td className="py-2 px-3 font-mono text-indigo-700">{row.glCode}</td>
                          <td className="py-2 px-3 font-semibold text-slate-900">{row.name}</td>
                          <td className="py-2 px-3 text-slate-500">{row.accountGroup}</td>
                          <td className="py-2 px-3 text-right font-mono">{row.totalDebit.toFixed(2)}</td>
                          <td className="py-2 px-3 text-right font-mono">{row.totalCredit.toFixed(2)}</td>
                          <td className="py-2 px-3 text-right font-mono font-bold">{row.netBalance.toFixed(2)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="rounded-xl bg-slate-900 p-4">
                <BranchComparisonPanel branches={data.financials?.branchStatements ?? []} />
                <div className="mt-4">
                  <BusinessChartsPanel branches={data.financials?.branchStatements ?? []} aging={data.financials?.aging} />
                </div>
              </div>
            </div>
          )}

          {/* ===================== 5. ADDITIONAL LEDGERS & JOURNAL ===================== */}
          {activeTab === "accounting" && (
            <div className="space-y-6">
              {/* GSTR-2A Auto-Reconciliation & Dynamic Taxable Adjustment for Bank Charges */}
              <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-emerald-950 flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-emerald-700" />
                      GSTR-2A ↔ Bank Charges Auto-Reconcile &amp; Split
                    </div>
                    <p className="text-[11px] text-emerald-900/80">
                      Matches unsplit Bank Charges with GSTR-2A GST entries on the same date (±5d). Locks exact 2A CGST/SGST/IGST, puts remaining bank debit into Bank Charges Expense, and lets you adjust Taxable Value so both Bank &amp; GST match 100%.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={bank2aBusy}
                      onClick={async () => {
                        if (!data.activeTenant) return;
                        setBank2aBusy(true);
                        setErrorBanner(null);
                        try {
                          const res = await fetch("/api/gst/bank-charges-autofix", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              tenantId: data.activeTenant.id,
                              entityId: currentVoucherEntity?.id,
                              action: "preview",
                            }),
                          });
                          const j = await res.json().catch(() => ({}));
                          if (!res.ok) throw new Error(j.error || "2A Bank Charges scan failed");
                          setBank2aMatches(j.matches ?? []);
                          setStatusBanner(`Found ${(j.matches ?? []).length} Bank Charge(s) matching GSTR-2A entries.`);
                        } catch (err) {
                          setErrorBanner(err instanceof Error ? err.message : "Scan failed");
                        } finally {
                          setBank2aBusy(false);
                        }
                      }}
                      className="rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white px-3 py-1.5 font-semibold disabled:opacity-50"
                    >
                      {bank2aBusy ? "Scanning..." : "Scan 2A Bank Charges"}
                    </button>
                    {bank2aMatches && bank2aMatches.length > 0 && (
                      <button
                        type="button"
                        disabled={bank2aBusy}
                        onClick={async () => {
                          if (!data.activeTenant) return;
                          setBank2aBusy(true);
                          setErrorBanner(null);
                          try {
                            const overrides: Record<string, number> = {};
                            for (const [k, v] of Object.entries(bank2aOverrides)) {
                              const num = Number(v);
                              if (Number.isFinite(num) && num >= 0) overrides[k] = num;
                            }
                            const res = await fetch("/api/gst/bank-charges-autofix", {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({
                                tenantId: data.activeTenant.id,
                                entityId: currentVoucherEntity?.id,
                                action: "apply",
                                taxableOverrides: overrides,
                              }),
                            });
                            const j = await res.json().catch(() => ({}));
                            if (!res.ok) throw new Error(j.error || "Auto-split failed");
                            setStatusBanner(`Auto-corrected ${j.appliedCount ?? 0} Bank Charge entry(ies) with GSTR-2A GST breakup (Reconciled ✓ Green)!`);
                            setBank2aMatches([]);
                            setBank2aOverrides({});
                            await reloadWorkspace();
                          } catch (err) {
                            setErrorBanner(err instanceof Error ? err.message : "Apply failed");
                          } finally {
                            setBank2aBusy(false);
                          }
                        }}
                        className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] text-white px-3 py-1.5 font-semibold disabled:opacity-50"
                      >
                        Auto-Split &amp; Reconcile All ({bank2aMatches.length})
                      </button>
                    )}
                  </div>
                </div>
                {bank2aMatches && bank2aMatches.length > 0 && (
                  <div className="overflow-x-auto bg-white rounded-lg border border-emerald-200">
                    <table className="w-full text-[11px]">
                      <thead className="bg-emerald-100/70 text-emerald-950 border-b border-emerald-200">
                        <tr>
                          <th className="py-1.5 px-2 text-left">Bank Entry</th>
                          <th className="py-1.5 px-2 text-left">2A Entry</th>
                          <th className="py-1.5 px-2 text-right">Bank Debit ₹</th>
                          <th className="py-1.5 px-2 text-right">Fixed GST (2A)</th>
                          <th className="py-1.5 px-2 text-right">Bank Chg Dr ₹</th>
                          <th className="py-1.5 px-2 text-right">Taxable Value ₹</th>
                          <th className="py-1.5 px-2 text-right">Diff ₹</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono">
                        {bank2aMatches.map((m) => {
                          const effTax = Number(bank2aOverrides[m.matchKey] ?? m.taxableAmount);
                          const diff = Number((m.bankChargesExpenseAmount - effTax).toFixed(2));
                          return (
                            <tr key={m.matchKey}>
                              <td className="py-1.5 px-2 font-sans">
                                <div className="font-semibold text-slate-900">{m.bankVoucherNo}</div>
                                <div className="text-[10px] text-slate-500">{m.bankDate}</div>
                              </td>
                              <td className="py-1.5 px-2 font-sans">
                                <div className="font-semibold text-emerald-800">{m.gstr2aVoucherNo}</div>
                                <div className="text-[10px] text-slate-500">{m.supplierName}</div>
                              </td>
                              <td className="py-1.5 px-2 text-right font-bold">₹{fmt(m.bankGrossAmount)}</td>
                              <td className="py-1.5 px-2 text-right text-indigo-700">
                                {m.isInterState ? `IGST ₹${fmt(m.igstAmount)}` : `C ₹${fmt(m.cgstAmount)} + S ₹${fmt(m.sgstAmount)}`}
                              </td>
                              <td className="py-1.5 px-2 text-right font-bold text-slate-900">₹{fmt(m.bankChargesExpenseAmount)}</td>
                              <td className="py-1.5 px-2 text-right">
                                <input
                                  type="number"
                                  step="0.01"
                                  value={bank2aOverrides[m.matchKey] ?? String(m.taxableAmount)}
                                  onChange={(e) => setBank2aOverrides((prev) => ({ ...prev, [m.matchKey]: e.target.value }))}
                                  className="w-24 rounded border border-emerald-300 px-1.5 py-0.5 text-right font-mono"
                                />
                              </td>
                              <td className="py-1.5 px-2 text-right text-amber-700">
                                {Math.abs(diff) >= 0.01 ? `₹${fmt(diff)}` : "0.00"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-slate-900">
                      Additional Ledgers &amp; Chart of Accounts
                    </h2>
                    <p className="text-xs text-slate-500">
                      Create custom ledgers (Freight, Packaging, Commission, Discount, Bank, Expense) usable in Sales Invoices &amp; Journals.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => openCreateInvoice("JOURNAL")}
                    className="rounded-lg bg-[#4c3cce] px-3.5 py-2 text-xs font-semibold text-white"
                  >
                    + Create Journal Entry (Dr/Cr)
                  </button>
                </div>

                <form onSubmit={handleCreateAdditionalLedger} className="grid grid-cols-1 sm:grid-cols-7 gap-2 text-xs items-end">
                  <div className="sm:col-span-2">
                    <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                      {editingLedgerId ? "Editing Ledger Name *" : "New Ledger Name *"}
                    </label>
                    <input
                      required
                      value={ledgerName}
                      onChange={(e) => setLedgerName(e.target.value)}
                      placeholder="e.g. Shipping Charges"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">Group</label>
                    <select
                      value={ledgerGroup}
                      onChange={(e) => setLedgerGroup(e.target.value as typeof ledgerGroup)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                    >
                      <option value="EXPENSE">Expense / Cost</option>
                      <option value="REVENUE">Income / Revenue</option>
                      <option value="ASSET">Asset / Bank</option>
                      <option value="LIABILITY">Liability / Tax</option>
                      <option value="EQUITY">Capital / Equity</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">Sub-Group</label>
                    <input
                      value={ledgerSubGroup}
                      onChange={(e) => setLedgerSubGroup(e.target.value)}
                      placeholder="Sub-Group"
                      className="w-full rounded-lg border border-slate-300 px-3 py-2"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-indigo-700 mb-0.5" title="Consolidate party balances across subsidiaries even with different PANs">
                      Group of Company
                    </label>
                    <input
                      value={ledgerGroupOfCompany}
                      onChange={(e) => setLedgerGroupOfCompany(e.target.value)}
                      placeholder="e.g. Alpha Group"
                      className="w-full rounded-lg border border-indigo-200 bg-indigo-50/40 px-2.5 py-2"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                      Effective From
                    </label>
                    <input
                      type="date"
                      value={ledgerEffectiveFrom}
                      onChange={(e) => setLedgerEffectiveFrom(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2 py-2 font-mono"
                    />
                  </div>
                  <div className="flex gap-1">
                    <button
                      type="submit"
                      disabled={busy}
                      className="flex-1 rounded-lg bg-[#4c3cce] text-white font-semibold px-3 py-2"
                    >
                      {editingLedgerId ? "Update" : "+ Add Ledger"}
                    </button>
                    {editingLedgerId && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingLedgerId(null);
                          setLedgerName("");
                          setLedgerCode("");
                          setLedgerGroupOfCompany("");
                          setLedgerEffectiveFrom(currentVoucherEntity?.books_beginning_from || "2026-04-01");
                        }}
                        className="rounded-lg border border-slate-300 px-2 py-2 text-slate-600"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                  <div className="sm:col-span-6 rounded-lg border border-indigo-200/80 bg-indigo-50/40 px-3 py-2 flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="inline-flex items-center gap-1 font-bold text-[#4c3cce]">
                      <Paperclip className="h-3.5 w-3.5" /> Attach KYC / GST / PAN / Aadhaar (Optional — Unlimited):
                    </span>
                    <select
                      value={pendingDocLabel}
                      onChange={(e) => setPendingDocLabel(e.target.value)}
                      className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold"
                    >
                      {MASTER_DOC_PRESET_LABELS.map((lbl) => (
                        <option key={lbl} value={lbl}>
                          {lbl}
                        </option>
                      ))}
                      <option value="Other Document">Other Document</option>
                    </select>
                    <input
                      type="file"
                      multiple
                      accept=".pdf,.png,.jpg,.jpeg,.webp,.gif,.doc,.docx,.xls,.xlsx,.csv,.txt,.xml,.json"
                      onChange={(e) => {
                        const list = Array.from(e.target.files ?? []);
                        if (list.length > 0) {
                          setPendingLedgerDocs((prev) => [
                            ...prev,
                            ...list.map((file) => ({ docLabel: pendingDocLabel, file })),
                          ]);
                          e.target.value = "";
                        }
                      }}
                      className="text-[11px] max-w-[210px]"
                    />
                    {pendingLedgerDocs.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5 w-full pt-1">
                        {pendingLedgerDocs.map((d, idx) => (
                          <span
                            key={`${d.file.name}-${idx}`}
                            className="inline-flex items-center gap-1 rounded-full bg-white border border-indigo-200 px-2 py-0.5 text-[10px] font-semibold text-indigo-900"
                          >
                            {d.docLabel}: {d.file.name}
                            <button
                              type="button"
                              onClick={() => setPendingLedgerDocs((prev) => prev.filter((_, i) => i !== idx))}
                              className="text-rose-600 hover:text-rose-800"
                              title="Remove queued file"
                            >
                              ✕
                            </button>
                          </span>
                        ))}
                      </div>
                    )}
                    {editingLedgerId && (
                      <button
                        type="button"
                        onClick={() =>
                          setLedgerDocModal({
                            kind: "LEDGER",
                            id: editingLedgerId,
                            name: ledgerName || "Ledger",
                          })
                        }
                        className="ml-auto inline-flex items-center gap-1 rounded border border-[#4c3cce] bg-white px-2.5 py-1 text-[10.5px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                      >
                        <Paperclip className="h-3 w-3" /> Manage Saved Docs
                      </button>
                    )}
                  </div>
                </form>

                <div className="mb-2 flex flex-wrap items-center gap-2">
                  <div className="relative flex-1 min-w-[220px]">
                    <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2" />
                    <input
                      value={ledgerMasterSearch}
                      onChange={(e) => setLedgerMasterSearch(e.target.value)}
                      placeholder="Fuzzy search any ledger by name, typo, initials, GL code, or group..."
                      className="w-full rounded-lg border border-slate-300 bg-white pl-8 pr-7 py-1.5 text-xs"
                    />
                    {ledgerMasterSearch && (
                      <button
                        type="button"
                        onClick={() => setLedgerMasterSearch("")}
                        title="Clear search"
                        className="absolute right-2 top-1.5 text-slate-400 hover:text-slate-700"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab("financials");
                      setReportsViewMode("hub");
                      setDisplayReportId("all_ledgers");
                    }}
                    className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-xs font-bold text-[#4c3cce] hover:bg-indigo-100"
                  >
                    Open Unified All Ledgers (GSTIN / F1 / F4) →
                  </button>
                </div>

                <div className="overflow-x-auto max-h-72 overflow-y-auto border border-slate-200 rounded-lg">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-500 text-left">
                      <tr>
                        <th className="py-2 px-3">GL Code</th>
                        <th className="py-2 px-3">Ledger Name</th>
                        <th className="py-2 px-3">Group</th>
                        <th className="py-2 px-3">Sub-Group</th>
                        <th className="py-2 px-3">Group of Co</th>
                        <th className="py-2 px-3">Effective From</th>
                        <th className="py-2 px-3 text-right">Edit</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(() => {
                        const q = ledgerMasterSearch.trim();
                        const filtered = q
                          ? entityAccounts
                              .map((a) => ({
                                a,
                                s: fuzzyScoreText(q, a.name, `${a.gl_code || ""} ${a.sub_group || ""} ${a.account_group || ""}`),
                              }))
                              .filter((x) => x.s > 0)
                              .sort((x, y) => y.s - x.s || x.a.name.localeCompare(y.a.name))
                              .map((x) => x.a)
                          : entityAccounts;
                        if (filtered.length === 0) {
                          return (
                            <tr>
                              <td colSpan={7} className="py-6 text-center text-slate-400">
                                No ledgers match &ldquo;{q}&rdquo;.
                              </td>
                            </tr>
                          );
                        }
                        return filtered.slice(0, 120).map((a) => {
                        const grpCo = groupOfCompanyTags[a.id] || groupOfCompanyTags[a.name.trim().toLowerCase()] || "";
                        return (
                        <tr key={a.id} className="hover:bg-slate-50">
                          <td className="py-2 px-3 font-mono text-[#4c3cce]">{a.gl_code}</td>
                          <td className="py-2 px-3 font-semibold text-slate-900">{a.name}</td>
                          <td className="py-2 px-3">{a.account_group}</td>
                          <td className="py-2 px-3 text-slate-500">{a.sub_group}</td>
                          <td className="py-2 px-3">
                            {grpCo ? (
                              <span className="rounded-full bg-indigo-50 border border-indigo-200 px-2 py-0.5 text-[10px] font-semibold text-[#4c3cce]">
                                {grpCo}
                              </span>
                            ) : (
                              <span className="text-slate-300">—</span>
                            )}
                          </td>
                          <td className="py-2 px-3 font-mono text-slate-600">
                            {formatDateDdMmYy(a.effective_from || (a.created_at ? new Date(a.created_at).toISOString().slice(0, 10) : "2026-04-01"))}
                          </td>
                          <td className="py-2 px-3 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                onClick={() => setLedgerViewer({ kind: "LEDGER", name: a.name, accountId: a.id })}
                                className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-semibold text-[#4c3cce] hover:bg-indigo-100"
                              >
                                View Ledger
                              </button>
                              <button
                                type="button"
                                onClick={() => setLedgerDocModal({ kind: "LEDGER", id: a.id, name: a.name })}
                                className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 font-semibold text-emerald-800 hover:bg-emerald-100"
                                title="Attach, view, or remove KYC / GST / PAN / Aadhaar documents anytime"
                              >
                                <Paperclip className="h-3 w-3" /> Docs
                              </button>
                              <button
                                type="button"
                                data-ledger-alter-btn="1"
                                onClick={() => {
                                  setEditingLedgerId(a.id);
                                  setLedgerName(a.name);
                                  setLedgerCode(a.gl_code);
                                  setLedgerGroup(a.account_group as typeof ledgerGroup);
                                  setLedgerSubGroup(a.sub_group || "General");
                                  setLedgerGroupOfCompany(grpCo);
                                  setLedgerEffectiveFrom(
                                    a.effective_from ||
                                      (a.created_at ? new Date(a.created_at).toISOString().slice(0, 10) : "2026-04-01")
                                  );
                                }}
                                className="rounded border border-slate-300 px-2 py-0.5 font-semibold text-slate-700 hover:bg-slate-100"
                              >
                                Edit
                              </button>
                            </div>
                          </td>
                        </tr>
                        );
                        });
                      })()}
                    </tbody>
                  </table>
                  {entityAccounts.length > 120 && (
                    <div className="px-3 py-1.5 bg-amber-50 border-t border-amber-200 text-[11px] text-amber-900 font-medium">
                      Showing first 120 of {entityAccounts.length.toLocaleString("en-IN")} ledgers for instant rendering. Open <strong>Reports → All Ledgers (Fast)</strong> for full search &amp; pagination across all ledgers.
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-xl bg-white border border-slate-200 p-4 shadow-sm">
                <DualAnomalyMonitorPanel
                  tenantId={data.activeTenant.id}
                  role="AUDIT"
                  onOpenVoucher={(voucherId) => {
                    const match = data.workspace?.vouchers.find((v) => v.id === voucherId);
                    if (match) void openVoucherInStudio(match);
                  }}
                />
              </div>

              <div className="rounded-xl bg-slate-900 p-4 space-y-6">
                <ExceptionsPanel
                  exceptions={data.financials?.exceptions}
                  onViewPartyLedger={(name) => openPartyLedgerViewer(name)}
                />
                <EnterpriseComplianceSuite
                  tenantId={data.activeTenant.id}
                  selectedEntityId={selectedEntityId}
                  onChanged={() => void reloadWorkspace()}
                />
              </div>
            </div>
          )}

          {/* ===================== 6. CASH, BANK & INTER-COMPANY TRANSFERS ===================== */}
          {activeTab === "bank" && (
            <div className="space-y-6">
              <BankStatementImportWizard
                tenantId={data.activeTenant.id}
                entities={entities}
                defaultEntityId={currentVoucherEntity?.id}
                accounts={data.workspace?.chartOfAccounts ?? []}
                onRefresh={() => reloadWorkspace()}
                onNotify={setStatusBanner}
                onError={setErrorBanner}
              />

              <LedgerReconcilePanel
                tenantId={data.activeTenant.id}
                entities={entities}
                defaultEntityId={currentVoucherEntity?.id || selectedEntityId}
                accounts={data.workspace?.chartOfAccounts ?? []}
                parties={data.workspace?.partyProfiles ?? []}
                defaultMode="BANK"
              />

              {/* GSTR-2A Auto-Reconciliation & Dynamic Taxable Adjustment for Bank Charges */}
              <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-emerald-950 flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-emerald-700" />
                      GSTR-2A ↔ Bank Charges Auto-Reconcile &amp; Split
                    </div>
                    <p className="text-[11px] text-emerald-900/80">
                      Matches unsplit Bank Charges with GSTR-2A GST entries on the same date (±5d). Locks exact 2A CGST/SGST/IGST, puts remaining bank debit into Bank Charges Expense, and lets you adjust Taxable Value so both Bank &amp; GST match 100%.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={bank2aBusy}
                      onClick={async () => {
                        if (!data.activeTenant) return;
                        setBank2aBusy(true);
                        setErrorBanner(null);
                        try {
                          const res = await fetch("/api/gst/bank-charges-autofix", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              tenantId: data.activeTenant.id,
                              entityId: currentVoucherEntity?.id,
                              action: "preview",
                            }),
                          });
                          const j = await res.json().catch(() => ({}));
                          if (!res.ok) throw new Error(j.error || "2A Bank Charges scan failed");
                          setBank2aMatches(j.matches ?? []);
                          setStatusBanner(`Found ${(j.matches ?? []).length} Bank Charge(s) matching GSTR-2A entries.`);
                        } catch (err) {
                          setErrorBanner(err instanceof Error ? err.message : "Scan failed");
                        } finally {
                          setBank2aBusy(false);
                        }
                      }}
                      className="rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white px-3 py-1.5 font-semibold disabled:opacity-50"
                    >
                      {bank2aBusy ? "Scanning..." : "Scan 2A Bank Charges"}
                    </button>
                    {bank2aMatches && bank2aMatches.length > 0 && (
                      <button
                        type="button"
                        disabled={bank2aBusy}
                        onClick={async () => {
                          if (!data.activeTenant) return;
                          setBank2aBusy(true);
                          setErrorBanner(null);
                          try {
                            const overrides: Record<string, number> = {};
                            for (const [k, v] of Object.entries(bank2aOverrides)) {
                              const num = Number(v);
                              if (Number.isFinite(num) && num >= 0) overrides[k] = num;
                            }
                            const res = await fetch("/api/gst/bank-charges-autofix", {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({
                                tenantId: data.activeTenant.id,
                                entityId: currentVoucherEntity?.id,
                                action: "apply",
                                taxableOverrides: overrides,
                              }),
                            });
                            const j = await res.json().catch(() => ({}));
                            if (!res.ok) throw new Error(j.error || "Auto-split failed");
                            setStatusBanner(`Auto-corrected ${j.appliedCount ?? 0} Bank Charge entry(ies) with GSTR-2A GST breakup (Reconciled ✓ Green)!`);
                            setBank2aMatches([]);
                            setBank2aOverrides({});
                            await reloadWorkspace();
                          } catch (err) {
                            setErrorBanner(err instanceof Error ? err.message : "Apply failed");
                          } finally {
                            setBank2aBusy(false);
                          }
                        }}
                        className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] text-white px-3 py-1.5 font-semibold disabled:opacity-50"
                      >
                        Auto-Split &amp; Reconcile All ({bank2aMatches.length})
                      </button>
                    )}
                  </div>
                </div>
                {bank2aMatches && bank2aMatches.length > 0 && (
                  <div className="overflow-x-auto bg-white rounded-lg border border-emerald-200">
                    <table className="w-full text-[11px]">
                      <thead className="bg-emerald-100/70 text-emerald-950 border-b border-emerald-200">
                        <tr>
                          <th className="py-1.5 px-2 text-left">Bank Entry</th>
                          <th className="py-1.5 px-2 text-left">2A Entry</th>
                          <th className="py-1.5 px-2 text-right">Bank Debit ₹</th>
                          <th className="py-1.5 px-2 text-right">Fixed GST (2A)</th>
                          <th className="py-1.5 px-2 text-right">Bank Chg Dr ₹</th>
                          <th className="py-1.5 px-2 text-right">Taxable Value ₹</th>
                          <th className="py-1.5 px-2 text-right">Diff ₹</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono">
                        {bank2aMatches.map((m) => {
                          const effTax = Number(bank2aOverrides[m.matchKey] ?? m.taxableAmount);
                          const diff = Number((m.bankChargesExpenseAmount - effTax).toFixed(2));
                          return (
                            <tr key={m.matchKey}>
                              <td className="py-1.5 px-2 font-sans">
                                <div className="font-semibold text-slate-900">{m.bankVoucherNo}</div>
                                <div className="text-[10px] text-slate-500">{m.bankDate}</div>
                              </td>
                              <td className="py-1.5 px-2 font-sans">
                                <div className="font-semibold text-emerald-800">{m.gstr2aVoucherNo}</div>
                                <div className="text-[10px] text-slate-500">{m.supplierName}</div>
                              </td>
                              <td className="py-1.5 px-2 text-right font-bold">₹{fmt(m.bankGrossAmount)}</td>
                              <td className="py-1.5 px-2 text-right text-indigo-700">
                                {m.isInterState ? `IGST ₹${fmt(m.igstAmount)}` : `C ₹${fmt(m.cgstAmount)} + S ₹${fmt(m.sgstAmount)}`}
                              </td>
                              <td className="py-1.5 px-2 text-right font-bold text-slate-900">₹{fmt(m.bankChargesExpenseAmount)}</td>
                              <td className="py-1.5 px-2 text-right">
                                <input
                                  type="number"
                                  step="0.01"
                                  value={bank2aOverrides[m.matchKey] ?? String(m.taxableAmount)}
                                  onChange={(e) => setBank2aOverrides((prev) => ({ ...prev, [m.matchKey]: e.target.value }))}
                                  className="w-24 rounded border border-emerald-300 px-1.5 py-0.5 text-right font-mono"
                                />
                              </td>
                              <td className="py-1.5 px-2 text-right text-amber-700">
                                {Math.abs(diff) >= 0.01 ? `₹${fmt(diff)}` : "0.00"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                      <ArrowLeftRight className="h-4 w-4 text-[#4c3cce]" /> Cash, Bank, Payment &amp; Inter-Company Transfer
                    </h2>
                    <p className="text-xs text-slate-500">
                      Post Non-GST or GST payments, Import BOE / ICEGATE IGST duty, receipts, expenses, or inter-company transfers.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold">
                      <button
                        type="button"
                        onClick={() => {
                          setPayGstMode("NON_GST");
                          setPayGstApplied(null);
                        }}
                        className={`rounded-md px-2.5 py-1 transition ${
                          payGstMode === "NON_GST" ? "bg-slate-800 text-white shadow-sm" : "text-slate-600 hover:bg-white"
                        }`}
                      >
                        Non-GST
                      </button>
                      <button
                        type="button"
                        onClick={() => openPayGstConfig("GST_EXPENSE_PAYMENT")}
                        className={`rounded-md px-2.5 py-1 transition ${
                          payGstMode === "GST" &&
                          !payGstApplied?.isImport &&
                          payGstApplied?.spec.id !== "BANK_CHARGES_PAYMENT" &&
                          payGstApplied?.spec.id !== "PURCHASE_TAX_INVOICE_PAY" &&
                          payGstApplied?.spec.id !== "SALES_TAX_INVOICE_PAY"
                            ? "bg-[#4c3cce] text-white shadow-sm"
                            : "text-[#4c3cce] hover:bg-indigo-50"
                        }`}
                      >
                        GST Payment
                      </button>
                      <button
                        type="button"
                        onClick={() => openPayGstConfig("BANK_CHARGES_PAYMENT")}
                        className={`rounded-md px-2.5 py-1 transition ${
                          payGstMode === "GST" && payGstApplied?.spec.id === "BANK_CHARGES_PAYMENT"
                            ? "bg-sky-700 text-white shadow-sm"
                            : "text-sky-800 hover:bg-sky-50"
                        }`}
                      >
                        Bank Charges
                      </button>
                      <button
                        type="button"
                        onClick={() => openPayGstConfig("PURCHASE_TAX_INVOICE_PAY")}
                        className={`rounded-md px-2.5 py-1 transition ${
                          payGstMode === "GST" &&
                          (payGstApplied?.spec.id === "PURCHASE_TAX_INVOICE_PAY" || payGstApplied?.spec.id === "SALES_TAX_INVOICE_PAY")
                            ? "bg-emerald-600 text-white shadow-sm"
                            : "text-emerald-700 hover:bg-emerald-50"
                        }`}
                      >
                        Tax Invoice
                      </button>
                      <button
                        type="button"
                        onClick={() => openPayGstConfig("IMPORT_DUTY_PAYMENT")}
                        className={`rounded-md px-2.5 py-1 transition ${
                          payGstMode === "GST" && payGstApplied?.isImport
                            ? "bg-amber-500 text-white shadow-sm"
                            : "text-amber-700 hover:bg-amber-50"
                        }`}
                      >
                        Import (IMPG)
                      </button>
                    </div>
                    {payGstMode === "GST" && (
                      <button
                        type="button"
                        onClick={() => openPayGstConfig()}
                        className="inline-flex items-center gap-1 rounded-lg border border-[#4c3cce] bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-[#4c3cce] hover:bg-indigo-100"
                      >
                        <Settings2 className="h-3.5 w-3.5" />
                        GST Config
                      </button>
                    )}
                  </div>
                </div>

                {payGstMode === "GST" && payGstApplied && (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50/60 px-3 py-2 text-[11px] text-slate-800">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className={`rounded-full px-2 py-0.5 font-bold ${payGstApplied.isImport ? "bg-amber-200 text-amber-950" : "bg-[#4c3cce] text-white"}`}>
                        {payGstApplied.spec.shortLabel}
                      </span>
                      {payGstConfig?.partyName && (
                        <span>Party: <strong>{payGstConfig.partyName}</strong> ({payGstApplied.gstRegistrationType})</span>
                      )}
                      <span>HSN/SAC: <strong className="font-mono">{payGstConfig?.hsnSac || "—"}</strong></span>
                      <span>Rate: <strong>{payGstApplied.gstRate}%</strong></span>
                      <span>Taxable: <strong>₹{fmt(payGstApplied.taxableAmount)}</strong></span>
                      {payGstApplied.effectiveSupplyMode === "INTRA" ? (
                        <span>CGST: <strong>₹{fmt(payGstApplied.cgstAmount)}</strong> • SGST: <strong>₹{fmt(payGstApplied.sgstAmount)}</strong></span>
                      ) : (
                        <span>IGST: <strong>₹{fmt(payGstApplied.igstAmount)}</strong></span>
                      )}
                      {payGstApplied.isImport && payGstConfig?.billOfEntryNo && (
                        <span>BOE: <strong className="font-mono">{payGstConfig.billOfEntryNo}</strong>{payGstConfig.portCode ? ` (${payGstConfig.portCode})` : ""}</span>
                      )}
                      <span>Total: <strong className="text-[#4c3cce]">₹{fmt(payGstApplied.totalDebit)}</strong></span>
                    </div>
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={() => openPayGstConfig()} className="font-semibold text-[#4c3cce] hover:underline">
                        Edit Popup
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setPayGstApplied(null);
                          setPayGstMode("NON_GST");
                        }}
                        className="font-semibold text-rose-600 hover:underline"
                      >
                        Clear GST
                      </button>
                    </div>
                  </div>
                )}

                <form onSubmit={handleQuickVoucherPost} className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Company</label>
                    <select
                      value={voucherEntityId}
                      onChange={(e) => setVoucherEntityId(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                    >
                      {entities.map((ent) => (
                        <option key={ent.id} value={ent.id}>
                          {ent.name} ({ent.is_gst_registered ? "GST" : "Non-GST"})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Entry Type</label>
                    <select
                      value={voucherType}
                      onChange={(e) => setVoucherType(e.target.value as typeof voucherType)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                    >
                      <option value="BANK">Bank Payment / Receipt</option>
                      <option value="PAYMENT">Payment (GST / Non-GST / Import)</option>
                      <option value="RECEIPT">Receipt</option>
                      <option value="EXPENSE">Cash / Office Expense</option>
                      <option value="INTER_BRANCH">Inter-Company Link Transfer</option>
                      <option value="PAYROLL">Salary / Payroll</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Date</label>
                    <input
                      type="date"
                      value={postingDate}
                      onChange={(e) => setPostingDate(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono"
                    />
                  </div>
                  {voucherType === "INTER_BRANCH" && (
                    <div className="sm:col-span-3">
                      <label className="block font-semibold text-[#4c3cce] mb-1">
                        Destination Linked Company (Auto-mirrors entry in Target Company!)
                      </label>
                      <select
                        value={counterpartyEntityId}
                        onChange={(e) => setCounterpartyEntityId(e.target.value)}
                        className="w-full rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-2 font-semibold"
                      >
                        <option value="">Select linked target company...</option>
                        {entities
                          .filter((e) => e.id !== voucherEntityId)
                          .map((ent) => (
                            <option key={ent.id} value={ent.id}>
                              {ent.name} ({ent.company_code})
                            </option>
                          ))}
                      </select>
                    </div>
                  )}
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Debit Ledger (To)</label>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={debitAccountId}
                        onChange={(e) => setDebitAccountId(e.target.value)}
                        className="flex-1 min-w-0 rounded-lg border border-slate-300 px-2.5 py-2"
                      >
                        {entityAccounts
                          .filter((a, idx) => idx < 600 || a.id === debitAccountId)
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          const acc = entityAccounts.find((a) => a.id === debitAccountId) ?? entityAccounts[0];
                          if (acc) setLedgerViewer({ kind: "LEDGER", name: acc.name, accountId: acc.id });
                        }}
                        title="See Debit Ledger Statement"
                        className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-2 text-[11px] font-semibold text-[#4c3cce] hover:bg-indigo-100"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        <span>Ledger</span>
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Credit Ledger (From)</label>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={creditAccountId}
                        onChange={(e) => setCreditAccountId(e.target.value)}
                        className="flex-1 min-w-0 rounded-lg border border-slate-300 px-2.5 py-2"
                      >
                        {entityAccounts
                          .filter((a, idx) => idx < 600 || a.id === creditAccountId)
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name}
                            </option>
                          ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => {
                          const acc = entityAccounts.find((a) => a.id === creditAccountId) ?? entityAccounts[0];
                          if (acc) setLedgerViewer({ kind: "LEDGER", name: acc.name, accountId: acc.id });
                        }}
                        title="See Credit Ledger Statement"
                        className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-2 text-[11px] font-semibold text-[#4c3cce] hover:bg-indigo-100"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        <span>Ledger</span>
                      </button>
                    </div>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">
                      {payGstMode === "GST" && payGstApplied ? "Total Payable (₹)" : "Amount (₹ INR)"}
                    </label>
                    <input
                      required
                      type="number"
                      step="0.01"
                      value={payGstMode === "GST" && payGstApplied ? String(payGstApplied.totalDebit) : taxableAmount}
                      readOnly={Boolean(payGstMode === "GST" && payGstApplied)}
                      onChange={(e) => {
                        const val = e.target.value;
                        setTaxableAmount(val);
                        if (payCurrencyCode !== "INR") {
                          const r = Math.max(0.0001, Number(payExchangeRate) || 1);
                          const num = Number(val) || 0;
                          setPayForexAmount(num > 0 ? (num / r).toFixed(2) : "");
                        }
                      }}
                      className={`w-full rounded-lg border px-3 py-2 text-right font-mono font-bold ${
                        payGstMode === "GST" && payGstApplied
                          ? "border-indigo-300 bg-indigo-50/50 text-[#4c3cce]"
                          : "border-slate-300"
                      }`}
                    />
                  </div>
                  {/* Dual Currency Payment Strip (USD / EUR / GBP / AED / CNY / SGD / JPY ↔ INR) */}
                  <div className="sm:col-span-3 rounded-lg border border-amber-200 bg-amber-50/50 px-3 py-2 flex flex-wrap items-end gap-2">
                    <div>
                      <label className="block text-[10px] font-bold uppercase text-amber-900 mb-0.5">Currency</label>
                      <select
                        value={payCurrencyCode}
                        onChange={(e) => {
                          const code = e.target.value;
                          setPayCurrencyCode(code);
                          const defaults: Record<string, number> = {
                            INR: 1,
                            USD: 87.5,
                            EUR: 93.0,
                            GBP: 109.0,
                            AED: 23.8,
                            CNY: 12.0,
                            SGD: 64.5,
                            JPY: 0.58,
                          };
                          const r = defaults[code] ?? 1;
                          setPayExchangeRate(String(r));
                          if (code === "INR") {
                            setPayForexAmount("");
                          } else {
                            const fx = Number(payForexAmount);
                            if (fx > 0 && !(payGstMode === "GST" && payGstApplied)) {
                              setTaxableAmount((fx * r).toFixed(2));
                            } else {
                              const curInr = Number(taxableAmount) || 0;
                              if (curInr > 0) setPayForexAmount((curInr / r).toFixed(2));
                            }
                            void fetchPayAs11Rate(code, postingDate);
                          }
                        }}
                        className="rounded-lg border border-amber-300 bg-white px-2 py-1.5 text-xs font-bold text-slate-900"
                      >
                        <option value="INR">₹ INR (Local)</option>
                        <option value="USD">$ USD</option>
                        <option value="EUR">€ EUR</option>
                        <option value="GBP">£ GBP</option>
                        <option value="AED">AED</option>
                        <option value="CNY">¥ CNY</option>
                        <option value="SGD">S$ SGD</option>
                        <option value="JPY">¥ JPY</option>
                      </select>
                    </div>
                    {payCurrencyCode !== "INR" && (
                      <>
                        <div>
                          <label className="block text-[10px] font-bold uppercase text-amber-900 mb-0.5">
                            Amount ({payCurrencyCode})
                          </label>
                          <input
                            type="number"
                            step="0.01"
                            min="0"
                            placeholder="0.00"
                            value={payForexAmount}
                            onChange={(e) => {
                              const v = e.target.value;
                              setPayForexAmount(v);
                              const fx = Number(v) || 0;
                              const r = Math.max(0.0001, Number(payExchangeRate) || 1);
                              if (!(payGstMode === "GST" && payGstApplied) && fx >= 0) {
                                setTaxableAmount((fx * r).toFixed(2));
                              }
                            }}
                            className="w-32 rounded-lg border border-amber-400 bg-white px-2 py-1.5 text-right font-mono text-xs font-bold text-slate-900"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold uppercase text-amber-900 mb-0.5">
                            Exch Rate (1 {payCurrencyCode} = ₹)
                          </label>
                          <input
                            type="number"
                            step="0.0001"
                            min="0.0001"
                            value={payExchangeRate}
                            onChange={(e) => {
                              const v = e.target.value;
                              setPayExchangeRate(v);
                              const r = Math.max(0.0001, Number(v) || 1);
                              const fx = Number(payForexAmount) || 0;
                              if (!(payGstMode === "GST" && payGstApplied) && fx > 0) {
                                setTaxableAmount((fx * r).toFixed(2));
                              }
                            }}
                            className="w-28 rounded-lg border border-amber-400 bg-white px-2 py-1.5 text-right font-mono text-xs font-bold text-slate-900"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={payFxLoading}
                          onClick={() => void fetchPayAs11Rate(payCurrencyCode, postingDate)}
                          className="rounded-lg border border-amber-400 bg-amber-100 hover:bg-amber-200 px-2.5 py-1.5 text-[11px] font-bold text-amber-950 disabled:opacity-50"
                        >
                          {payFxLoading ? "Fetching..." : "Fetch AS-11"}
                        </button>
                        <div className="ml-auto text-[11px] font-mono font-bold text-indigo-900">
                          {payCurrencyCode} {(Number(payForexAmount) || 0).toFixed(2)} × ₹{(Number(payExchangeRate) || 1).toFixed(4)} = ₹
                          {fmt(
                            payGstMode === "GST" && payGstApplied
                              ? payGstApplied.totalDebit
                              : (Number(payForexAmount) || 0) * (Number(payExchangeRate) || 1)
                          )}
                        </div>
                      </>
                    )}
                    {payCurrencyCode === "INR" && (
                      <div className="text-[10.5px] text-amber-900/80 pb-1.5">
                        Paying an overseas party in USD / EUR / GBP? Switch Currency to enable Dual Currency (Forex + INR + AS-11 rate).
                      </div>
                    )}
                  </div>
                  <div className="sm:col-span-2 flex flex-wrap items-center gap-1.5">
                    <div className="relative flex-1 min-w-[200px]">
                      <input
                        value={partyName}
                        onFocus={() => setPayPartyDropdownOpen(true)}
                        onBlur={() => setTimeout(() => setPayPartyDropdownOpen(false), 180)}
                        onChange={(e) => {
                          setPartyName(e.target.value);
                          setPayPartyDropdownOpen(true);
                        }}
                        placeholder="Party Master / Description (Search by Name, GSTIN, PAN)"
                        className="w-full rounded-lg border border-slate-300 px-3 py-2"
                      />
                      {payPartyDropdownOpen &&
                        (() => {
                          const q = partyName.trim();
                          const pool = data.workspace?.partyProfiles ?? [];
                          const hits = q
                            ? pool
                                .map((p) => ({
                                  p,
                                  score: fuzzyScoreText(
                                    q,
                                    p.name,
                                    `${p.gstin || ""} ${p.pan || ""} ${p.state || ""} ${p.party_code || ""}`
                                  ),
                                }))
                                .filter((x) => x.score > 0)
                                .sort((a, b) => b.score - a.score || a.p.name.localeCompare(b.p.name))
                                .slice(0, 10)
                                .map((x) => x.p)
                            : pool.slice(0, 10);
                          if (hits.length === 0) return null;
                          return (
                            <div className="absolute z-40 mt-1 w-full rounded-xl border border-slate-200 bg-white shadow-xl max-h-52 overflow-y-auto">
                              {hits.map((p) => {
                                const pReg = normalizePartyRegType(p.gst_registration_type, p.gstin, p.country_of_residence);
                                return (
                                  <div
                                    key={p.id}
                                    role="option"
                                    aria-selected={false}
                                    onMouseDown={(e) => {
                                      e.preventDefault();
                                      setPartyName(p.name);
                                      const matchedId = matchPartyLedgerAccountId(entityAccounts, p.name, {
                                        partyCode: p.party_code,
                                        tallyOriginalName: p.tally_original_name,
                                        preferredRole: "CREDITOR",
                                      });
                                      if (matchedId && payGstMode !== "GST") setDebitAccountId(matchedId);
                                      if (
                                        p.country_of_residence &&
                                        p.country_of_residence.trim().toLowerCase() !== "india" &&
                                        payCurrencyCode === "INR"
                                      ) {
                                        setPayCurrencyCode("USD");
                                        setPayExchangeRate("87.5");
                                        void fetchPayAs11Rate("USD", postingDate);
                                      }
                                      setPayGstConfig((prev) =>
                                        prev
                                          ? applyPartyToGstConfig({
                                              config: prev,
                                              party: p,
                                              accounts: entityAccounts,
                                              entityGstin: currentVoucherEntity?.gstin,
                                              entityState: currentVoucherEntity?.state_code ? getGstStateName(currentVoucherEntity.state_code) : null,
                                            })
                                          : prev
                                      );
                                      setPayPartyDropdownOpen(false);
                                    }}
                                    className="w-full px-3 py-1.5 text-left hover:bg-indigo-50 border-b border-slate-100 last:border-b-0 cursor-pointer flex items-center justify-between gap-2"
                                  >
                                    <div className="min-w-0 flex-1">
                                      <div className="flex items-center justify-between gap-2">
                                        <span className="font-semibold text-slate-900 truncate">{p.name}</span>
                                        <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold text-slate-700">
                                          {pReg}
                                        </span>
                                      </div>
                                      <div className="text-[10px] text-slate-500 font-mono">
                                        {p.gstin ? `GSTIN: ${p.gstin}` : "No GSTIN"}
                                        {p.state ? ` • ${p.state}` : ""}
                                      </div>
                                    </div>
                                    <button
                                      type="button"
                                      onMouseDown={(e) => {
                                        e.preventDefault();
                                        e.stopPropagation();
                                        openPartyLedgerViewer(p.name);
                                      }}
                                      title={`See Party Ledger: ${p.name}`}
                                      className="shrink-0 inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-1 text-[10px] font-semibold text-emerald-800 hover:bg-emerald-100"
                                    >
                                      <Eye className="h-3 w-3" />
                                      Ledger
                                    </button>
                                  </div>
                                );
                              })}
                            </div>
                          );
                        })()}
                    </div>
                    {partyName.trim() && (
                      <button
                        type="button"
                        onClick={() => openPartyLedgerViewer(partyName, payGstConfig?.partyLedgerId || undefined)}
                        title={`View Party Ledger: ${partyName.trim()}`}
                        className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-2 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        <span>Ledger</span>
                      </button>
                    )}
                    <input
                      value={payBillRefNo}
                      onChange={(e) => setPayBillRefNo(e.target.value)}
                      placeholder="Invoice / Bill Ref No. (Optional)"
                      title="Optional Invoice / Bill Reference Number (Agst Ref) for Payment or Receipt"
                      className="w-48 shrink-0 rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-mono text-xs"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="rounded-lg bg-[#4c3cce] text-white font-semibold py-2 px-4 hover:bg-[#3f31b8] disabled:opacity-50"
                  >
                    {payGstMode === "GST" && payGstApplied
                      ? payGstApplied.isImport
                        ? "Post Import GST Payment"
                        : "Post GST Payment"
                      : "Post Entry"}
                  </button>
                </form>
                {payGstConfig && (
                  <GstJournalPaymentConfigModal
                    open={payGstModalOpen}
                    mode="PAYMENT"
                    config={payGstConfig}
                    accounts={entityAccounts}
                    parties={data.workspace?.partyProfiles ?? []}
                    tenantId={data.activeTenant.id}
                    entityId={currentVoucherEntity?.id}
                    entityName={currentVoucherEntity?.name}
                    entityGstin={currentVoucherEntity?.gstin}
                    entityState={currentVoucherEntity?.state_code ? getGstStateName(currentVoucherEntity.state_code) : null}
                    isGstRegistered={Boolean(currentVoucherEntity?.is_gst_registered)}
                    onChange={setPayGstConfig}
                    onClose={() => setPayGstModalOpen(false)}
                    onViewLedger={(accountId, name) => {
                      setLedgerFilterType("ALL");
                      setLedgerFilterFrom("");
                      setLedgerFilterTo("");
                      setLedgerFilterSearch("");
                      setLedgerViewer({ kind: "LEDGER", name, accountId });
                    }}
                    onViewPartyLedger={openPartyLedgerViewer}
                    onReloadWorkspace={reloadWorkspace}
                    onApply={(cfg, comp) => {
                      setPayGstConfig(cfg);
                      setPayGstApplied(comp);
                      setPayGstMode("GST");
                      setVoucherType("PAYMENT");
                      if (cfg.partyName) setPartyName(cfg.partyName);
                      if (cfg.primaryLedgerId) setDebitAccountId(cfg.primaryLedgerId);
                      if (cfg.offsetLedgerId) setCreditAccountId(cfg.offsetLedgerId);
                      setTaxableAmount(String(comp.totalDebit));
                      setNarration(cfg.narration.trim() || comp.autoNarration);
                      setPayGstModalOpen(false);
                      setStatusBanner(
                        `Configured ${comp.spec.shortLabel} (${comp.lines.length} balanced lines, Total ₹${fmt(comp.totalDebit)}). Click Post GST Payment to save!`
                      );
                    }}
                  />
                )}
              </div>

              <div className="rounded-xl bg-slate-900 p-4">
                <BankSuspenseAndVerifierPanel
                  tenantId={data.activeTenant.id}
                  entities={entities}
                  accounts={data.workspace?.chartOfAccounts ?? []}
                  onRefresh={() => reloadWorkspace()}
                  onNotify={setStatusBanner}
                  onError={setErrorBanner}
                />
              </div>
            </div>
          )}

          {/* ===================== 7. PARTIES, ITEMS, MANUFACTURING, GST, STATUTORY ===================== */}
          {activeTab === "parties" && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-200 bg-indigo-50 px-4 py-3 text-xs">
                <span className="font-semibold text-indigo-950">
                  Want to inspect one Party across all Subsidiaries by 10-char PAN (e.g. combining linked entities together)?
                </span>
                <button
                  type="button"
                  onClick={() => setActiveTab("master_ledger")}
                  className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white hover:bg-[#3f31b8]"
                >
                  Open PAN Cross-Subsidiary Ledger →
                </button>
              </div>
              <div className="rounded-xl bg-slate-900 p-4">
                <PartiesAgingPanel
                  tenantId={data.activeTenant.id}
                  defaultEntityId={currentVoucherEntity?.id}
                  parties={data.workspace?.partyProfiles ?? []}
                  aging={data.financials?.aging}
                  onRefresh={() => reloadWorkspace()}
                  onNotify={setStatusBanner}
                  onError={setErrorBanner}
                  onViewPartyLedger={(name) => openPartyLedgerViewer(name)}
                />
              </div>
            </div>
          )}

          {activeTab === "inventory" && (
            <div className="space-y-4">
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => openCreateInvoice("MANUFACTURING")}
                  className="rounded-lg bg-[#4c3cce] px-3.5 py-2 text-xs font-semibold text-white"
                >
                  Open Stock Transfer Entry
                </button>
              </div>
              <div className="rounded-xl bg-slate-900 p-4">
                <InventoryPanel
                  tenantId={data.activeTenant.id}
                  entities={entities}
                  items={data.workspace?.inventoryItems ?? []}
                  movements={data.workspace?.inventoryMovements ?? []}
                  unitMasters={data.workspace?.unitMasters ?? []}
                  godowns={data.workspace?.godowns ?? []}
                  stockGroups={data.workspace?.stockGroups ?? []}
                  totalItemsCount={data.workspace?.totalItemsCount}
                  companyBooksStart={
                    currentVoucherEntity?.books_beginning_from ||
                    data.activeTenant.books_beginning_from ||
                    "2026-04-01"
                  }
                  onRefresh={() => reloadWorkspace()}
                  onNotify={setStatusBanner}
                  onError={setErrorBanner}
                />
              </div>
            </div>
          )}

          {activeTab === "manufacturing" && currentVoucherEntity && (
            <div className="rounded-xl bg-slate-900 p-4">
              <ManufacturingPanel
                tenantId={data.activeTenant.id}
                entity={currentVoucherEntity}
                boms={data.workspace?.manufacturingBoms ?? []}
                orders={data.workspace?.manufacturingOrders ?? []}
                onRefresh={() => reloadWorkspace()}
                onNotify={setStatusBanner}
                onError={setErrorBanner}
              />
            </div>
          )}

          {activeTab === "gst" && (
            <GstWorkspacePanel
              tenantId={data.activeTenant.id}
              entities={entities}
              selectedEntityId={voucherEntityId}
              onSelectEntityId={setVoucherEntityId}
              vouchers={data.workspace?.vouchers ?? []}
              parties={data.workspace?.partyProfiles ?? []}
              accounts={data.workspace?.chartOfAccounts ?? []}
              compliance={data.financials?.gstCompliance}
              lastS3Url={lastS3Url}
              activeSection={gstSubSection}
              onChangeSection={setGstSubSection}
              onArchiveAuditPack={handleArchiveAuditPack}
              onRefresh={() => reloadWorkspace()}
              onStatus={setStatusBanner}
              onError={setErrorBanner}
              onOpenInStudio={openVoucherByIdInStudio}
            />
          )}

          {activeTab === "compliance_suite" && (() => {
            const tb = data.financials?.trialBalance ?? [];
            const assetsTotal = tb
              .filter((r) => r.accountGroup === "ASSET")
              .reduce((s, r) => s + Math.max(0, Number(r.netBalance || 0)), 0);
            const liabTotal = tb
              .filter((r) => r.accountGroup === "LIABILITY")
              .reduce((s, r) => s + Math.abs(Number(r.netBalance || 0)), 0);
            const eqTotal = tb
              .filter((r) => r.accountGroup === "EQUITY")
              .reduce((s, r) => s + Math.abs(Number(r.netBalance || 0)), 0);
            return (
              <ComplianceSuiteHub
                tenantId={data.activeTenant.id}
                entity={entities.find((e) => e.id === voucherEntityId) ?? entities[0] ?? null}
                vouchers={data.workspace?.vouchers ?? []}
                totalRevenue={data.financials?.pnl?.revenue ?? 0}
                totalExpenses={data.financials?.pnl?.expenses ?? 0}
                totalAssets={assetsTotal}
                totalLiabilities={liabTotal}
                totalEquity={eqTotal}
                netProfit={data.financials?.pnl?.netProfit ?? 0}
                initialSubTab={suiteSubTab}
                onNavigateModule={(modKey) => {
                  if (modKey === "erp") setActiveTab("vouchers");
                  else if (modKey === "gst") setActiveTab("gst");
                  else if (modKey === "payroll") setActiveTab("payroll");
                  else if (modKey === "bank") setActiveTab("bank");
                  else if (modKey === "parties") setActiveTab("parties");
                  else if (modKey === "resources") setActiveTab("resources");
                  else if (modKey === "itr") {
                    setItSubSection("it_computation");
                    setActiveTab("statutory");
                  } else if (modKey === "tds") {
                    setItSubSection("tds");
                    setActiveTab("statutory");
                  } else if (modKey === "audit") {
                    setItSubSection("balance_sheet");
                    setActiveTab("statutory");
                  }
                }}
                onProfileChange={(p) => setComplianceProfile(p)}
                onStatus={setStatusBanner}
                onError={setErrorBanner}
              />
            );
          })()}

          {activeTab === "statutory" && (
            <IncomeTaxWorkspacePanel
              tenantId={data.activeTenant.id}
              entities={entities}
              selectedEntityId={voucherEntityId}
              onSelectEntityId={setVoucherEntityId}
              accounts={data.workspace?.chartOfAccounts ?? []}
              vouchers={data.workspace?.vouchers ?? []}
              netProfit={data.financials?.pnl?.netProfit ?? 0}
              vouchersCount={data.workspace?.vouchers.length ?? 0}
              payrollEnabled={tenantModuleSummary.payroll}
              activeSection={itSubSection}
              onChangeSection={setItSubSection}
              onReloadWorkspace={reloadWorkspace}
              onStatus={setStatusBanner}
              onError={setErrorBanner}
            />
          )}

          {(activeTab === "financials" || activeTab === "registers" || activeTab === "stock_costing") && (
            <div className="space-y-4">
              {activeTab === "financials" && reportsViewMode === "hub" ? (
                <DisplayMoreReportsPanel
                  tenantId={data.activeTenant.id}
                  entities={entities}
                  selectedEntityId={selectedEntityId}
                  initialReportId={displayReportId}
                  periodFrom={reportFromDate}
                  periodTo={reportToDate}
                  embeddedInMainTree={true}
                  onChangePeriod={(f, t) => {
                    setReportFromDate(f);
                    setReportToDate(t);
                    setPeriodAllDatesSignal(false);
                  }}
                  onOpenPeriodPicker={() => setShowPeriodModal(true)}
                  periodApplySeq={periodApplySeq}
                  periodAllDatesSignal={periodAllDatesSignal}
                  onNavigateTab={(t) => setActiveTab(t)}
                  onOpenSubCoReco={() => setShowSubCoRecoModal(true)}
                  onVoucherChanged={(msg) => {
                    setStatusBanner(msg);
                    void reloadWorkspace();
                  }}
                  onMakeEntryFromLedger={openEntryFromContext}
                  onOpenInStudio={(vid) => {
                    const hit = (data.workspace?.vouchers ?? []).find((v) => v.id === vid);
                    if (hit) {
                      void openVoucherInStudio(hit);
                    } else {
                      void fetch(
                        `/api/accounting/vouchers?tenantId=${encodeURIComponent(data.activeTenant!.id)}&voucherId=${encodeURIComponent(vid)}`,
                        { cache: "no-store" }
                      )
                        .then((r) => (r.ok ? r.json().catch(() => null) : null))
                        .then((j) => {
                          if (j?.voucher) void openVoucherInStudio(j.voucher as Voucher);
                        })
                        .catch(() => {});
                    }
                  }}
                />
              ) : activeTab === "financials" && reportsViewMode === "executive" ? (
                <ExecutiveAnalyticsPanel
                  tenantId={data.activeTenant.id}
                  accounts={data.workspace?.chartOfAccounts ?? []}
                  trialBalance={data.financials?.trialBalance ?? []}
                  inventoryValuation={data.financials?.inventorySummary?.totalValuation}
                  vouchers={data.workspace?.vouchers ?? []}
                  items={data.workspace?.inventoryItems ?? []}
                  movements={data.workspace?.inventoryMovements ?? []}
                  revenue={data.financials?.pnl?.revenue ?? 0}
                  expenses={data.financials?.pnl?.expenses ?? 0}
                  cashClosing={data.financials?.cashFlow?.netCashClosing ?? 0}
                  onOpenVoucher={(v) => { void openVoucherInStudio(v); }}
                />
              ) : activeTab === "financials" && reportsViewMode === "budgets" && tenantModuleSummary.costingOrBudget ? (
                <BudgetsAndCostClassesPanel
                  tenantId={data.activeTenant.id}
                  entities={entities}
                  selectedEntityId={selectedEntityId}
                />
              ) : (
                <FinancialsAndRegistersPanel
                  mode={activeTab}
                  tenantId={data.activeTenant.id}
                  entities={entities}
                  selectedEntityId={selectedEntityId}
                  refreshSeq={workspaceRefreshSeq}
                  periodFrom={reportFromDate}
                  periodTo={reportToDate}
                  onChangePeriod={(f, t) => {
                    setReportFromDate(f);
                    setReportToDate(t);
                    void reloadWorkspace(data.activeTenant?.id, selectedEntityId, f, t);
                  }}
                  onSelectEntityId={(id) => {
                    setSelectedEntityId(id);
                    if (id !== "ALL") setVoucherEntityId(id);
                    void reloadWorkspace(data.activeTenant?.id, id, reportFromDate, reportToDate);
                  }}
                  vouchers={data.workspace?.vouchers ?? []}
                  totalVouchersCount={data.workspace?.totalVouchersCount}
                  accounts={data.workspace?.chartOfAccounts ?? []}
                  items={data.workspace?.inventoryItems ?? []}
                  totalInventoryValue={data.financials?.inventorySummary?.totalValuation}
                  movements={data.workspace?.inventoryMovements ?? []}
                  netProfit={data.financials?.pnl?.netProfit ?? 0}
                  revenue={data.financials?.pnl?.revenue ?? 0}
                  expenses={data.financials?.pnl?.expenses ?? 0}
                  cashClosing={data.financials?.cashFlow?.netCashClosing ?? 0}
                  balanceSheetAssets={(data.financials?.trialBalance ?? [])
                    .filter((r) => /asset/i.test(r.accountGroup) && Math.abs(Number(r.netBalance || 0)) > 0.005)
                    .map((r) => ({ group: r.accountGroup, subGroup: r.subGroup || r.accountGroup, name: r.name, amount: Number(r.netBalance || 0) }))}
                  balanceSheetLiabilitiesAndEquity={(data.financials?.trialBalance ?? [])
                    .filter((r) => /liab|equity|capital/i.test(r.accountGroup) && Math.abs(Number(r.netBalance || 0)) > 0.005)
                    .map((r) => ({ group: r.accountGroup, subGroup: r.subGroup || r.accountGroup, name: r.name, amount: -Number(r.netBalance || 0) }))}
                  trialBalance={(data.financials?.trialBalance ?? []).map((r) => ({
                    accountId: r.accountId,
                    code: r.glCode,
                    name: r.name,
                    group: r.accountGroup,
                    subGroup: r.subGroup,
                    debit: Number(r.totalDebit || 0),
                    credit: Number(r.totalCredit || 0),
                    closing: Number(r.netBalance || 0),
                  }))}
                  editLogEnabled={tenantModuleSummary.editLog}
                  accessPermissions={data.access?.permissions}
                  activeRegTab={regSubSection}
                  onChangeRegTab={setRegSubSection}
                  orderProcessingEnabled={tenantModuleSummary.orderProcessing}
                  onViewLedgerAccount={(accName, accId) => openPartyLedgerViewer(accName, accId)}
                  onOpenVoucherId={(vid) => {
                    const hit = (data.workspace?.vouchers ?? []).find((v) => v.id === vid);
                    if (hit) {
                      void openVoucherInStudio(hit);
                    } else {
                      void fetch(
                        `/api/accounting/vouchers?tenantId=${encodeURIComponent(data.activeTenant!.id)}&voucherId=${encodeURIComponent(vid)}`,
                        { cache: "no-store" }
                      )
                        .then((r) => (r.ok ? r.json().catch(() => null) : null))
                        .then((j) => {
                          if (j?.voucher) void openVoucherInStudio(j.voucher as Voucher);
                        })
                        .catch(() => {});
                    }
                  }}
                  onEditVoucher={(v) => {
                    void openVoucherInStudio(v);
                  }}
                  onCreateNote={(noteType) => {
                    setAlteringVoucher(null);
                    setFetchedAlterInvLines([]);
                    setFetchedAlterJournalLines([]);
                    if (selectedEntityId && selectedEntityId !== "ALL") setVoucherEntityId(selectedEntityId);
                    setVoucherType(noteType);
                    setActiveTab("vouchers");
                  }}
                  onCreatedVoucher={() => {
                    if (data.activeTenant) {
                      void reloadWorkspace(data.activeTenant.id, selectedEntityId);
                    }
                  }}
                />
              )}
            </div>
          )}

          {activeTab === "payroll" && (
            <PayrollHrPanel
              tenantId={data.activeTenant.id}
              entities={entities}
              selectedEntityId={voucherEntityId}
              onSelectEntityId={setVoucherEntityId}
              activeSubTab={payrollSubSection}
              onChangeSubTab={setPayrollSubSection}
              onReloadWorkspace={reloadWorkspace}
              onStatus={setStatusBanner}
              onError={setErrorBanner}
            />
          )}

          {activeTab === "resources" && (
            <ResourceManagementPanel
              tenantId={data.activeTenant.id}
              entities={entities}
              selectedEntityId={voucherEntityId}
              onSelectEntityId={setVoucherEntityId}
              onStatus={setStatusBanner}
              onError={setErrorBanner}
            />
          )}

          {activeTab === "news" && (
            <div className="space-y-4 pb-28">
              <RegulatoryNewsPanel fullPage showOpenNewTab entityId={selectedEntityId || "ALL"} />
            </div>
          )}

          {/* ===================== 8. COMPANIES & F11 (EDIT: MAIN USER ONLY, VIEW: READ-ONLY FOR OTHERS) ===================== */}
          {activeTab === "entities" && (() => {
            const effectiveEntitiesSubTab =
              !isMainUser && (entitiesSubTab === "imports" || entitiesSubTab === "users")
                ? "features"
                : entitiesSubTab;
            const resolvedManageEntity =
              entities.find((e) => e.id === manageEntityId) ??
              entities.find((e) => e.id === selectedEntityId) ??
              entities[0] ??
              null;
            const manageQueryNorm = manageEntitySearch.trim().toLowerCase();
            const filteredManageEntities = entities.filter((ent) => {
              if (!manageQueryNorm) return true;
              return `${ent.name} ${ent.company_code} ${ent.gstin || ""} ${ent.branch_name || ""}`
                .toLowerCase()
                .includes(manageQueryNorm);
            });
            const F11_COUNT_KEYS: Array<keyof ReturnType<typeof parseEntityFeatures>> = [
              "gst",
              "ewayBill",
              "tds",
              "tcs",
              "incomeTax",
              "form3cdAudit",
              "orderProcessing",
              "importExport",
              "manufacturing",
              "bom",
              "jobWork",
              "batchTracking",
              "costingTracking",
              "financialAccountingAdvanced",
              "indAsStandards",
              "budgetControl",
              "editLog",
              "payroll",
            ];
            return (
            <div className="space-y-4 pb-16">
              {/* Header Bar */}
              <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-sm space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-bold text-slate-900">
                        Companies &amp; F11 Feature Settings
                      </h2>
                      {isMainUser ? (
                        <span className="inline-flex items-center gap-1 rounded-full bg-indigo-50 border border-indigo-200 px-2.5 py-0.5 text-[10px] font-bold text-[#4c3cce]">
                          <Lock className="h-2.5 w-2.5" /> Main User Controls
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-300 px-2.5 py-0.5 text-[10px] font-bold text-amber-800">
                          <Eye className="h-2.5 w-2.5" /> Read-Only Mode
                        </span>
                      )}
                      <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-700">
                        {entities.length} {entities.length === 1 ? "Company" : "Companies"}
                      </span>
                    </div>
                    <p className="text-xs text-slate-500 mt-0.5">
                      {isMainUser
                        ? "Select a company below to inspect or safely toggle its F11 modules. Every ON/OFF switch requires confirmation."
                        : "You can view all company details and enabled F11 features in Read-Only mode. Only the Main User (Master Admin / Owner) can make changes."}
                    </p>
                  </div>
                  {isMainUser ? (
                    <div className="flex flex-wrap gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => setEntitiesSubTab("imports")}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        <Upload className="h-3.5 w-3.5 text-[#4c3cce]" /> Import XML / Sheet
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setShowAddCompanyDrawer((v) => !v);
                          setEntitiesSubTab("features");
                        }}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3.5 py-2 font-semibold text-white hover:bg-[#3f31b8]"
                      >
                        <Plus className="h-3.5 w-3.5" /> {showAddCompanyDrawer ? "Close Add Form" : "Add Company"}
                      </button>
                    </div>
                  ) : (
                    <div className="flex flex-wrap gap-2 text-xs">
                      <button
                        type="button"
                        disabled
                        title="Locked — Only Main User can import XML or sheets"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 font-semibold text-slate-500 cursor-not-allowed"
                      >
                        <Lock className="h-3.5 w-3.5" /> Import XML / Sheet
                      </button>
                      <button
                        type="button"
                        disabled
                        title="Locked — Only Main User can add a new company"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-slate-100 px-3.5 py-2 font-semibold text-slate-500 cursor-not-allowed"
                      >
                        <Lock className="h-3.5 w-3.5" /> Add Company
                      </button>
                    </div>
                  )}
                </div>

                {/* Clean Sub-Navigation Tabs */}
                <div className="flex flex-wrap gap-1.5 border-t border-slate-100 pt-3 text-xs">
                  {(
                    [
                      ["features", isMainUser ? "Select Company & F11 Features" : "Company & F11 Features (View)"],
                      ["group", isMainUser ? "Group, GSTINs & KMP" : "Group, GSTINs & KMP (View)"],
                      ["imports", "XML & Sheet Imports"],
                      ["users", "Users & Access"],
                    ] as const
                  ).map(([id, label]) => {
                    const lockedTab = !isMainUser && (id === "imports" || id === "users");
                    return (
                      <button
                        key={id}
                        type="button"
                        disabled={lockedTab}
                        onClick={() => {
                          if (!lockedTab) setEntitiesSubTab(id);
                        }}
                        title={lockedTab ? "Locked — Main User Only" : undefined}
                        className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 font-semibold border transition ${
                          lockedTab
                            ? "bg-slate-100 text-slate-400 border-slate-200 cursor-not-allowed"
                            : effectiveEntitiesSubTab === id
                              ? "bg-[#4c3cce] text-white border-[#4c3cce] shadow-sm"
                              : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-indigo-50 hover:text-[#4c3cce]"
                        }`}
                      >
                        {lockedTab && <Lock className="h-3 w-3 shrink-0" />}
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Collapsible Add Company Form */}
              {isMainUser && showAddCompanyDrawer && (
                <div className="bg-white border border-indigo-200 rounded-2xl p-5 shadow-sm space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-sm font-bold text-slate-900">Add New Company / Subsidiary / Branch</span>
                    <div className="flex flex-wrap gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setShowAddCompanyDrawer(false);
                          setEntitiesSubTab("imports");
                        }}
                        className="rounded-lg bg-indigo-50 border border-indigo-200 px-3 py-1 font-semibold text-[#4c3cce] hover:bg-indigo-100"
                      >
                        Or Auto-Create from Tally XML →
                      </button>
                      <button
                        type="button"
                        onClick={() => setShowAddCompanyDrawer(false)}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold text-slate-600 hover:bg-slate-50"
                      >
                        Close
                      </button>
                    </div>
                  </div>
                  <form onSubmit={handleCreateEntity} className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs border-t border-slate-100 pt-4 text-slate-900">
                  <div className="sm:col-span-3 rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-slate-800">
                      Step 1: Does this company/branch have GST registration?
                    </span>
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => {
                          setNewIsGst(false);
                          setNewGstin("");
                          setGstinInlineNote(null);
                        }}
                        className={`rounded-lg px-3 py-1.5 font-semibold border transition ${
                          !newIsGst
                            ? "bg-slate-900 text-white border-slate-900"
                            : "bg-white text-slate-700 border-slate-300"
                        }`}
                      >
                        No — Non-GST Company
                      </button>
                      <button
                        type="button"
                        onClick={() => setNewIsGst(true)}
                        className={`rounded-lg px-3 py-1.5 font-semibold border transition ${
                          newIsGst
                            ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                            : "bg-white text-slate-700 border-slate-300"
                        }`}
                      >
                        Yes — Have GSTIN (Auto-Prefill)
                      </button>
                    </div>
                    <div className="w-full pt-2 border-t border-indigo-200/70 grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <select
                        value={newConstitution}
                        onChange={(e) => setNewConstitution(e.target.value as LegalConstitutionType)}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-900"
                      >
                        <option value="PROPRIETORSHIP">Sole Proprietorship / MSME</option>
                        <option value="PARTNERSHIP">Partnership Firm</option>
                        <option value="LLP">LLP (Mandatory Edit Log ✓)</option>
                        <option value="PRIVATE_LIMITED">Private Limited (Mandatory Edit Log ✓)</option>
                        <option value="PUBLIC_LIMITED">Public Limited (Mandatory Edit Log ✓)</option>
                        <option value="OPC">One Person Company (Mandatory Edit Log ✓)</option>
                      </select>
                      <div className="flex flex-wrap gap-1.5">
                        {(
                          [
                            ["inventory", "Inventory"],
                            ["costingTracking", "Costing"],
                            ["indAsStandards", "Ind AS"],
                            ["tds", "TDS"],
                            ["importExport", "Import/FX"],
                            ["payroll", "Payroll"],
                            ["orderProcessing", "PO/SO Optional"],
                          ] as Array<[keyof typeof newModules, string]>
                        ).map(([k, lbl]) => (
                          <label key={k} className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-0.5 text-[11px] font-medium cursor-pointer">
                            <input
                              type="checkbox"
                              checked={newModules[k]}
                              onChange={(e) => setNewModules((p) => ({ ...p, [k]: e.target.checked }))}
                            />
                            {lbl}
                          </label>
                        ))}
                      </div>
                    </div>
                  </div>
                  {newIsGst && (
                    <div className="sm:col-span-3 space-y-1.5 rounded-lg border border-indigo-200 bg-white p-2.5">
                      <div className="flex flex-wrap items-start gap-2">
                        <div className="flex-1 min-w-[240px]">
                          <GstSmartInput
                            value={newGstin}
                            knownParties={data.workspace?.partyProfiles ?? []}
                            onChange={(val, meta) => {
                              setNewGstin(val);
                              const derivedPan = meta?.pan || extractPanFromGstin(val);
                              if (derivedPan) setNewPanNumber((prev) => prev || derivedPan);
                              if (meta?.stateName && !newBranchName) setNewBranchName(meta.stateName);
                              if (val.length === 15) {
                                void handleAutoFetchGstinForNewEntity(val, "local");
                              }
                            }}
                            placeholder="Enter GSTIN to Auto-Prefill Company Details"
                            className="w-full rounded-lg border border-indigo-300 bg-white px-3 py-2 font-mono font-semibold uppercase text-slate-900 text-xs"
                          />
                        </div>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleAutoFetchGstinForNewEntity(newGstin, "local")}
                          className="rounded-lg border border-[#4c3cce]/30 bg-indigo-50 px-3.5 py-2 font-semibold text-[#4c3cce] hover:bg-indigo-100"
                        >
                          Auto-Fetch
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleAutoFetchGstinForNewEntity(newGstin, "api")}
                          className="rounded-lg bg-[#4c3cce] px-3.5 py-2 font-semibold text-white hover:bg-[#3f31b8]"
                        >
                          Live GST API
                        </button>
                      </div>
                      {gstinInlineNote && (
                        <div
                          className={`rounded-lg border px-2.5 py-1.5 text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                            gstinInlineNote.ok
                              ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                              : "bg-rose-50 border-rose-200 text-rose-700"
                          }`}
                        >
                          <span>{gstinInlineNote.text}</span>
                          <a
                            href="https://services.gst.gov.in/services/searchtp"
                            target="_blank"
                            rel="noreferrer"
                            className="underline font-semibold text-[#4c3cce]"
                          >
                            GST Portal Check ↗
                          </a>
                        </div>
                      )}
                    </div>
                  )}
                  <input
                    required
                    value={newCoCode}
                    onChange={(e) => setNewCoCode(e.target.value.toUpperCase())}
                    placeholder="Company Code (CO02)"
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono font-semibold uppercase text-slate-900"
                  />
                  <input
                    required
                    value={newCoName}
                    onChange={(e) => setNewCoName(e.target.value)}
                    placeholder="Company / Trade Name (e.g. Acme Trading Pvt Ltd)"
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-900"
                  />
                  <input
                    value={newCoLegalName}
                    onChange={(e) => setNewCoLegalName(e.target.value)}
                    placeholder="Proprietor / Legal Person Name"
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 font-medium text-slate-900"
                  />
                  <input
                    value={newBranchName}
                    onChange={(e) => setNewBranchName(e.target.value)}
                    placeholder="Location / State"
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900"
                  />
                  {newModules.tds && (
                    <input
                      value={newTan}
                      onChange={(e) => setNewTan(e.target.value.toUpperCase())}
                      placeholder="TAN Number (Since TDS Enabled)"
                      className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono uppercase text-slate-900"
                    />
                  )}
                  <input
                    value={newCoAddress}
                    onChange={(e) => setNewCoAddress(e.target.value)}
                    placeholder="Registered Address (Street, Sector, City)"
                    className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900"
                  />
                  <input
                    value={newCoPincode}
                    onChange={(e) => setNewCoPincode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                    placeholder="PIN Code (6-digit)"
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-slate-900"
                  />
                  <div className="sm:col-span-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Financial Year Begins From
                      </label>
                      <input
                        type="date"
                        value={newCoFyStart}
                        onChange={(e) => {
                          const val = e.target.value;
                          setNewCoFyStart(val);
                          setNewCoBooksFrom(val);
                          if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
                            const dt = new Date(`${val}T00:00:00Z`);
                            dt.setUTCFullYear(dt.getUTCFullYear() + 1);
                            dt.setUTCDate(dt.getUTCDate() - 1);
                            setNewCoFyEnd(dt.toISOString().slice(0, 10));
                          }
                        }}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Yearly Books Close (FY End)
                      </label>
                      <input
                        type="date"
                        value={newCoFyEnd}
                        onChange={(e) => setNewCoFyEnd(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Books Commencement Date
                      </label>
                      <input
                        type="date"
                        value={newCoBooksFrom}
                        onChange={(e) => setNewCoBooksFrom(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-slate-900"
                      />
                    </div>
                  </div>
                  <div className="sm:col-span-3 grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <select
                      value={newCurrencyCode}
                      onChange={(e) => {
                        const map: Record<string, { symbol: string; name: string }> = {
                          INR: { symbol: "₹", name: "Indian Rupee" },
                          USD: { symbol: "$", name: "US Dollar" },
                          EUR: { symbol: "€", name: "Euro" },
                          GBP: { symbol: "£", name: "British Pound" },
                          AED: { symbol: "AED", name: "UAE Dirham" },
                        };
                        const c = e.target.value;
                        setNewCurrencyCode(c);
                        if (map[c]) {
                          setNewCurrencySymbol(map[c].symbol);
                          setNewCurrencyName(map[c].name);
                        }
                      }}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 font-semibold text-slate-900"
                    >
                      <option value="INR">Primary Currency: INR (₹)</option>
                      <option value="USD">Primary Currency: USD ($)</option>
                      <option value="EUR">Primary Currency: EUR (€)</option>
                      <option value="GBP">Primary Currency: GBP (£)</option>
                      <option value="AED">Primary Currency: AED</option>
                      <option value="CUSTOM">Custom Primary Currency...</option>
                    </select>
                    <input
                      value={newCurrencyCode}
                      onChange={(e) => setNewCurrencyCode(e.target.value.toUpperCase())}
                      placeholder="Currency Code (INR / USD)"
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono uppercase text-slate-900"
                    />
                    <input
                      value={newCurrencySymbol}
                      onChange={(e) => setNewCurrencySymbol(e.target.value)}
                      placeholder="Symbol (₹ / $)"
                      className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-slate-900"
                    />
                  </div>
                  <div className="sm:col-span-3 rounded-xl border border-slate-200 bg-slate-50 p-3 grid grid-cols-1 sm:grid-cols-4 gap-2">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Corporate Role (Linking Optional)
                      </label>
                      <select
                        value={newEntityRole}
                        onChange={(e) => setNewEntityRole(e.target.value as EntityRoleType)}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-900"
                      >
                        <option value="STANDALONE">Standalone / Independent (Default)</option>
                        <option value="SUBSIDIARY">Subsidiary Co (Own PAN, GST &amp; Books)</option>
                        <option value="MAIN_BRANCH">Main Branch (Under Co / Subsidiary)</option>
                        <option value="BRANCH">Regional / State Branch</option>
                        <option value="PARENT_HOLDING">Parent Holding Company</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Parent Company / Subsidiary (Optional)
                      </label>
                      <select
                        value={newParentEntityId}
                        onChange={(e) => setNewParentEntityId(e.target.value)}
                        disabled={newEntityRole === "STANDALONE" || newEntityRole === "PARENT_HOLDING"}
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900 disabled:bg-slate-100"
                      >
                        <option value="">None (Keep Standalone)</option>
                        {entities.map((ent) => (
                          <option key={ent.id} value={ent.id}>
                            {ent.name} ({ent.entity_role || "STANDALONE"})
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Own PAN Number (Optional)
                      </label>
                      <input
                        value={newPanNumber}
                        onChange={(e) => setNewPanNumber(e.target.value.toUpperCase().slice(0, 10))}
                        placeholder="e.g. AABCU1234F"
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Dedicated Manager Email (Optional)
                      </label>
                      <input
                        type="email"
                        value={newManagerEmail}
                        onChange={(e) => setNewManagerEmail(e.target.value)}
                        placeholder="manager@subsidiary.in"
                        className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
                      />
                    </div>
                  </div>
                  <button
                    type="submit"
                    disabled={busy}
                    className="sm:col-span-3 rounded-lg bg-[#4c3cce] py-2.5 text-xs font-semibold text-white hover:bg-[#3f31b8]"
                  >
                    + Create Company / Subsidiary / Branch (Link Optionally)
                  </button>
                </form>
                </div>
              )}

              {/* SUB-TAB 1: SELECT COMPANY -> SHOW PROFILE & SAFE F11 FEATURES */}
              {effectiveEntitiesSubTab === "features" && (
                <div className="space-y-4">
                  {/* Step 1: Select Company */}
                  <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                          Step 1 — Select Company to View &amp; Manage Features
                        </h3>
                        <p className="text-[11px] text-slate-500">
                          Click any company card (or pick from the dropdown) to load only its F11 features and master details below.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        {entities.length > 3 && (
                          <div className="relative">
                            <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              value={manageEntitySearch}
                              onChange={(e) => setManageEntitySearch(e.target.value)}
                              placeholder="Search company..."
                              className="rounded-lg border border-slate-300 bg-slate-50 focus:bg-white pl-8 pr-3 py-1.5 text-xs text-slate-900 focus:border-[#4c3cce] focus:outline-none"
                            />
                          </div>
                        )}
                        <select
                          value={resolvedManageEntity?.id ?? ""}
                          onChange={(e) => {
                            setManageEntityId(e.target.value);
                            setEditingEntityId(null);
                          }}
                          className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-800 text-xs"
                        >
                          {entities.map((ent) => (
                            <option key={ent.id} value={ent.id}>
                              {ent.name} ({ent.company_code}) — {ent.is_gst_registered ? "GST" : "Non-GST"}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-2.5">
                      {filteredManageEntities.map((ent) => {
                        const entFlags = parseEntityFeatures(ent.feature_flags, ent.is_gst_registered);
                        const onCount = F11_COUNT_KEYS.filter((k) => Boolean(entFlags[k])).length;
                        const isSelected = resolvedManageEntity?.id === ent.id;
                        const isLocked = Boolean(
                          entFlags.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(entFlags.booksLockedUntil)
                        );
                        return (
                          <button
                            key={ent.id}
                            type="button"
                            onClick={() => {
                              setManageEntityId(ent.id);
                              setEditingEntityId(null);
                            }}
                            className={`rounded-xl border p-3 text-left transition ${
                              isSelected
                                ? "border-[#4c3cce] bg-indigo-50/70 ring-2 ring-[#4c3cce]/20 shadow-sm"
                                : "border-slate-200 bg-slate-50/60 hover:border-indigo-300 hover:bg-white"
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0">
                                <div className="text-xs font-bold text-slate-900 truncate">
                                  {ent.name}
                                </div>
                                <div className="text-[11px] text-slate-500 font-mono truncate">
                                  {ent.company_code} • {ent.is_gst_registered ? ent.gstin || "GST Active" : "Non-GST"}
                                </div>
                              </div>
                              <span
                                className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold font-mono border ${
                                  isSelected
                                    ? "bg-[#4c3cce] border-[#4c3cce] text-white"
                                    : "bg-white border-slate-200 text-slate-600"
                                }`}
                              >
                                {onCount}/18 ON
                              </span>
                            </div>
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10px] text-slate-500">
                              <span>{ent.branch_name || "Main Branch"}</span>
                              {isLocked && (
                                <span className="inline-flex items-center gap-0.5 rounded bg-rose-50 border border-rose-200 px-1.5 py-0.5 font-mono font-bold text-rose-700">
                                  <Lock className="h-2.5 w-2.5" /> Locked {entFlags.booksLockedUntil}
                                </span>
                              )}
                            </div>
                          </button>
                        );
                      })}
                      {filteredManageEntities.length === 0 && (
                        <div className="sm:col-span-2 xl:col-span-3 rounded-xl border border-dashed border-slate-300 p-4 text-center text-xs text-slate-500">
                          No companies match &ldquo;{manageEntitySearch}&rdquo;.
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Step 2: Selected Company Summary + Edit + Safe F11 Features */}
                  {resolvedManageEntity && (() => {
                    const ent = resolvedManageEntity;
                    const entFlags = parseEntityFeatures(ent.feature_flags, ent.is_gst_registered);
                    return (
                    <div key={ent.id} className="space-y-4">
                      <div className="rounded-2xl border border-slate-200 bg-white p-4 sm:p-5 space-y-3 shadow-sm">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-slate-900">
                              <span>{ent.name}</span>
                              <span className="font-mono text-xs text-[#4c3cce] bg-indigo-50 border border-indigo-200 rounded px-1.5 py-0.5">
                                {ent.company_code}
                              </span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-bold border ${
                                  ent.is_gst_registered
                                    ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                                    : "bg-slate-100 border-slate-300 text-slate-600"
                                }`}
                              >
                                {ent.is_gst_registered ? `GSTIN: ${ent.gstin || "Active"}` : "Non-GST"}
                              </span>
                            </div>
                            <div className="text-xs text-slate-600 mt-1">
                              Branch: {ent.branch_name} • Currency: {entFlags.primaryCurrency?.code ?? "INR"} ({entFlags.primaryCurrency?.symbol ?? "₹"})
                              {entFlags.legalName ? ` • Legal/Prop: ${entFlags.legalName}` : ""}
                            </div>
                            {(ent.address || ent.pincode) && (
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                Address: {ent.address}{ent.pincode ? ` - ${ent.pincode}` : ""}
                              </div>
                            )}
                            <div className="text-[11px] text-slate-500 mt-0.5 font-mono">
                              FY: {ent.financial_year_start || "2026-04-01"} → {ent.financial_year_end || "2027-03-31"} • Books Commencement:{" "}
                              <span className="font-bold text-indigo-700">
                                {ent.books_beginning_from || ent.financial_year_start || "2026-04-01"}
                              </span>
                              {entFlags.booksLockedUntil && /^\d{4}-\d{2}-\d{2}$/.test(entFlags.booksLockedUntil) && (
                                <span className="ml-2 inline-flex items-center gap-1 rounded-md border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-700">
                                  🔒 Frozen up to {entFlags.booksLockedUntil} (OB52)
                                </span>
                              )}
                            </div>
                          </div>
                          <div className="flex flex-wrap gap-2">
                            {isMainUser ? (
                              <>
                                <button
                                  type="button"
                                  onClick={() => openEditEntity(ent)}
                                  className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-[#4c3cce] hover:bg-indigo-100"
                                >
                                  {editingEntityId === ent.id ? "Close Edit" : "Edit Company Master"}
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => setPendingGstToggleEntity(ent)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                                  title="Asks confirmation before switching GST status"
                                >
                                  <ShieldAlert className="h-3.5 w-3.5" />
                                  Switch to {ent.is_gst_registered ? "Non-GST" : "GST"}
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  type="button"
                                  disabled
                                  title="Locked — Only Main User can edit Company Master"
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-500 cursor-not-allowed"
                                >
                                  <Lock className="h-3.5 w-3.5" /> Edit Company Master
                                </button>
                                <button
                                  type="button"
                                  disabled
                                  title="Locked — Only Main User can switch GST registration"
                                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-500 cursor-not-allowed"
                                >
                                  <Lock className="h-3.5 w-3.5" /> Switch to {ent.is_gst_registered ? "Non-GST" : "GST"}
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => {
                                setVoucherEntityId(ent.id);
                                openCreateInvoice("SALES");
                              }}
                              className="rounded-lg bg-[#4c3cce] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#3f31b8]"
                            >
                              New Bill
                            </button>
                          </div>
                        </div>

                        {isMainUser && editingEntityId === ent.id && (
                        <form
                          onSubmit={handleSaveEditEntity}
                          className="rounded-xl border border-indigo-200 bg-white p-4 space-y-3 text-xs text-slate-900 shadow-sm"
                        >
                          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                            <span className="font-bold text-indigo-900">
                              Edit Company Master — {ent.name} ({ent.company_code})
                            </span>
                            <span className="text-[11px] text-slate-500">
                              Note: Books Commencement can differ from Financial Year (e.g. FY 1 Apr–31 Mar, Books from 1 Dec)
                            </span>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Company Code</label>
                              <input
                                required
                                value={editCoCode}
                                onChange={(e) => setEditCoCode(e.target.value.toUpperCase())}
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono font-semibold uppercase text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Business / Trade Name</label>
                              <input
                                required
                                value={editCoName}
                                onChange={(e) => setEditCoName(e.target.value)}
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Proprietor / Legal Name</label>
                              <input
                                value={editCoLegalName}
                                onChange={(e) => setEditCoLegalName(e.target.value)}
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Location / State</label>
                              <input
                                value={editBranchName}
                                onChange={(e) => setEditBranchName(e.target.value)}
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-600 mb-1">GST Registration</label>
                              <select
                                value={editIsGst ? "YES" : "NO"}
                                onChange={(e) => setEditIsGst(e.target.value === "YES")}
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-900"
                              >
                                <option value="YES">GST Registered</option>
                                <option value="NO">Non-GST Business</option>
                              </select>
                            </div>
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-600 mb-1">TAN Number</label>
                              <input
                                value={editTan}
                                onChange={(e) => setEditTan(e.target.value.toUpperCase())}
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase text-slate-900"
                              />
                            </div>
                            {editIsGst && (
                              <div className="sm:col-span-3 space-y-1.5">
                                <label className="block text-[11px] font-semibold text-slate-600">GSTIN</label>
                                <input
                                  value={editGstin}
                                  onChange={(e) => setEditGstin(e.target.value.toUpperCase())}
                                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono font-semibold uppercase text-slate-900"
                                />
                                <GstSmartPasteBox
                                  gstin={editGstin}
                                  compact
                                  onParsed={(p) => {
                                    if (p.gstin) setEditGstin(p.gstin);
                                    if (p.tradeName) setEditCoName(p.tradeName);
                                    if (p.legalName) setEditCoLegalName(p.legalName);
                                    if (p.stateName) setEditBranchName(p.stateName);
                                    if (p.address) setEditCoAddress(p.address);
                                    if (p.pincode) setEditCoPincode(p.pincode);
                                  }}
                                  onStatus={setStatusBanner}
                                />
                              </div>
                            )}
                            <div className="sm:col-span-2">
                              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Registered Address</label>
                              <input
                                value={editCoAddress}
                                onChange={(e) => setEditCoAddress(e.target.value)}
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-600 mb-1">PIN Code</label>
                              <input
                                value={editCoPincode}
                                onChange={(e) => setEditCoPincode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                                Financial Year Start (e.g. 1 Apr)
                              </label>
                              <input
                                type="date"
                                value={editFyStart}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setEditFyStart(val);
                                  if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
                                    const dt = new Date(`${val}T00:00:00Z`);
                                    dt.setUTCFullYear(dt.getUTCFullYear() + 1);
                                    dt.setUTCDate(dt.getUTCDate() - 1);
                                    setEditFyEnd(dt.toISOString().slice(0, 10));
                                  }
                                }}
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                                Yearly Books Close (FY End, e.g. 31 Mar)
                              </label>
                              <input
                                type="date"
                                value={editFyEnd}
                                onChange={(e) => setEditFyEnd(e.target.value)}
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-semibold text-indigo-700 mb-1">
                                Books Commencement Date (e.g. 1 Dec)
                              </label>
                              <input
                                type="date"
                                value={editBooksFrom}
                                onChange={(e) => setEditBooksFrom(e.target.value)}
                                className="w-full rounded-lg border border-indigo-300 bg-indigo-50/40 px-2.5 py-1.5 font-mono font-semibold text-slate-900"
                              />
                            </div>
                            <div className="sm:col-span-3 rounded-lg border border-rose-200 bg-rose-50/60 p-2.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div>
                                  <label className="block text-[11px] font-bold text-rose-900">
                                    🔒 Period Lock Date — SAP OB52 (Freeze Audited / Filed Books)
                                  </label>
                                  <p className="text-[10px] text-rose-700">
                                    Blocks posting, financial editing, or deleting vouchers dated on or before this date (post-dispatch E-Way Part-B updates remain allowed).
                                  </p>
                                </div>
                                <div className="flex items-center gap-2">
                                  <input
                                    type="date"
                                    value={editBooksLockedUntil}
                                    onChange={(e) => setEditBooksLockedUntil(e.target.value)}
                                    className="rounded-lg border border-rose-300 bg-white px-2.5 py-1 font-mono text-xs font-semibold text-rose-900"
                                  />
                                  {editBooksLockedUntil && (
                                    <button
                                      type="button"
                                      onClick={() => setEditBooksLockedUntil("")}
                                      className="rounded-lg border border-rose-300 bg-white px-2 py-1 text-[10px] font-bold text-rose-700 hover:bg-rose-100"
                                    >
                                      Unlock All
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Primary Currency Code</label>
                              <input
                                value={editCurrencyCode}
                                onChange={(e) => setEditCurrencyCode(e.target.value.toUpperCase())}
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase text-slate-900"
                              />
                            </div>
                            <div>
                              <label className="block text-[11px] font-semibold text-slate-600 mb-1">Currency Symbol</label>
                              <input
                                value={editCurrencySymbol}
                                onChange={(e) => setEditCurrencySymbol(e.target.value)}
                                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
                              />
                            </div>
                            <label className="flex items-center gap-2 pt-4 text-[11px] font-semibold text-slate-700 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={editSyncLedgersEffective}
                                onChange={(e) => setEditSyncLedgersEffective(e.target.checked)}
                                className="rounded border-slate-300 text-[#4c3cce]"
                              />
                              Auto-sync Ledgers&apos; default effective date to Books Commencement Date
                            </label>
                          </div>
                          <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                            <button
                              type="button"
                              onClick={() => setEditingEntityId(null)}
                              className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold text-slate-700"
                            >
                              Cancel
                            </button>
                            <button
                              type="submit"
                              disabled={busy}
                              className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white hover:bg-[#3f31b8]"
                            >
                              {busy ? "Saving..." : "Save Company Master"}
                            </button>
                          </div>
                        </form>
                      )}
                      </div>

                      <EntityModulesConfigCard
                        key={ent.id}
                        tenantId={data.activeTenant!.id}
                        entity={ent}
                        readOnly={!isMainUser}
                        onSaved={() => reloadWorkspace()}
                        onNotify={setStatusBanner}
                        onError={setErrorBanner}
                      />
                    </div>
                  );
                  })()}
                </div>
              )}

              {/* SUB-TAB 2: GROUP HIERARCHY, MULTI-STATE GSTINS & KMP */}
              {effectiveEntitiesSubTab === "group" && (
                <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-5">
                  {!isMainUser && (
                    <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 flex items-center gap-2">
                      <Lock className="h-4 w-4 shrink-0 text-amber-700" />
                      <span>
                        <strong>Read-Only View:</strong> You can browse Group hierarchy, GST registrations, and KMP records below. Only the Main User (Master Admin / Owner) can save or modify them.
                      </span>
                    </div>
                  )}
                  <fieldset disabled={!isMainUser} className="space-y-5 disabled:opacity-85">
                  <CorporateHierarchyPanel
                    activeTenant={data.activeTenant}
                    allTenants={data.tenants}
                    entities={entities}
                    members={data.workspace?.members ?? []}
                    branchStatements={data.financials?.branchStatements ?? []}
                    onLinkHierarchy={handleLinkHierarchy}
                    onLinkTenants={handleLinkTenants}
                    onSelectEntity={(eid) => {
                      setSelectedEntityId(eid);
                      if (eid !== "ALL") setVoucherEntityId(eid);
                      setActiveTab("dashboard");
                    }}
                    onWorkspaceReload={() => void reloadWorkspace()}
                    busy={busy}
                  />
                  <EntityGstRegistrationsPanel
                    tenantId={data.activeTenant.id}
                    entities={entities}
                    defaultEntityId={resolvedManageEntity?.id ?? selectedEntityId}
                    onReloadWorkspace={() => void reloadWorkspace(data.activeTenant?.id, selectedEntityId)}
                  />
                  <KmpMasterPanel
                    tenantId={data.activeTenant.id}
                    entities={entities}
                    selectedEntityId={resolvedManageEntity?.id ?? selectedEntityId}
                    onStatus={(m) => setStatusBanner(m)}
                    onError={(m) => setErrorBanner(m)}
                  />
                  </fieldset>
                </div>
              )}

              {/* SUB-TAB 3: XML & SHEET IMPORTS */}
              {isMainUser && effectiveEntitiesSubTab === "imports" && (
                <div className="space-y-4">
              {/* Option B: 2-Phase Background Tally XML Import/Export & Single-Godown Merge */}
              {data.activeTenant && (
                <BulkXmlImportCard
                  tenantId={data.activeTenant.id}
                  entities={entities}
                  currentEntityId={currentVoucherEntity?.id}
                  onReloadWorkspace={() => reloadWorkspace()}
                  onNotify={setStatusBanner}
                  onError={setErrorBanner}
                />
              )}

              {/* Easy Multi-Format Import Purchase (BOE / USI Workbooks / EWAY_BILL.json) & Export Sales Sheet Hub */}
              {data.activeTenant && (
                <div className="bg-white border border-amber-200 rounded-xl p-5 shadow-sm space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">
                        Import Purchase (BOE) &amp; Export Sales Sheet Importer (.xlsx / .xlsm / .csv / EWAY_BILL.json)
                      </h3>
                      <p className="text-xs text-slate-500">
                        Upload your shipment workbooks (<code>.xlsx</code>, <code>.xlsm</code>, <code>.csv</code>), NIC <code>EWAY_BILL.json</code>, or our Standard CSV Templates to auto-post FX → INR entries into PostgreSQL &amp; GSTR-1 / 2B / 3B.
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          const csv = generateEasySheetTemplateCsv("IMPORT_PURCHASE");
                          const blob = new Blob([csv], { type: "text/csv" });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement("a");
                          a.href = url;
                          a.download = "IMPORT_PURCHASE_BOE_TEMPLATE.csv";
                          document.body.appendChild(a);
                          a.click();
                          a.remove();
                          setTimeout(() => URL.revokeObjectURL(url), 1000);
                        }}
                        className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 font-semibold text-amber-900 hover:bg-amber-100"
                      >
                        Import BOE CSV ↓
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const csv = generateEasySheetTemplateCsv("EXPORT_SALE");
                          const blob = new Blob([csv], { type: "text/csv" });
                          const url = URL.createObjectURL(blob);
                          const a = document.createElement("a");
                          a.href = url;
                          a.download = "EXPORT_SALES_6A_TEMPLATE.csv";
                          document.body.appendChild(a);
                          a.click();
                          a.remove();
                          setTimeout(() => URL.revokeObjectURL(url), 1000);
                        }}
                        className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 font-semibold text-emerald-900 hover:bg-emerald-100"
                      >
                        Export Sales 6A CSV ↓
                      </button>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-xs border-t border-slate-100 pt-3">
                    <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-indigo-300 bg-indigo-50 px-3.5 py-2 font-semibold text-[#4c3cce] hover:bg-indigo-100">
                      <span>{sheetImportBusy ? "Parsing Sheet..." : sheetImportFileName ? `File: ${sheetImportFileName}` : "Upload .xlsx / .xlsm / .csv / EWAY_BILL.json"}</span>
                      <input
                        type="file"
                        accept=".xlsx,.xlsm,.csv,.tsv,.json,.txt"
                        className="hidden"
                        disabled={sheetImportBusy}
                        onChange={async (e) => {
                          const f = e.target.files?.[0];
                          e.currentTarget.value = "";
                          if (!f) return;
                          setSheetImportBusy(true);
                          setErrorBanner(null);
                          try {
                            const fd = new FormData();
                            fd.set("file", f);
                            const res = await fetch("/api/accounting/sheet-import", { method: "POST", body: fd });
                            const json = await res.json().catch(() => ({}));
                            if (!res.ok) throw new Error(json.error || "Failed parsing sheet");
                            setSheetImportFileName(f.name);
                            setSheetImportDrafts(json.drafts || []);
                            setStatusBanner(`Parsed ${json.draftsCount || 0} draft(s) & ${json.totalLineItems || 0} item lines from "${f.name}" ✓`);
                          } catch (err) {
                            setErrorBanner(err instanceof Error ? err.message : "Sheet parse error");
                          } finally {
                            setSheetImportBusy(false);
                          }
                        }}
                      />
                    </label>
                    {sheetImportDrafts.length > 0 && (
                      <button
                        type="button"
                        disabled={sheetImportBusy}
                        onClick={async () => {
                          const targetE = currentVoucherEntity?.id;
                          if (!targetE || !data.activeTenant) return;
                          const mainAccs = entityAccounts.length > 0 ? entityAccounts : data.workspace?.chartOfAccounts ?? [];
                          const purAcc = mainAccs.find((a) => a.account_group === "EXPENSE")?.id ?? mainAccs[0]?.id;
                          const revAcc = mainAccs.find((a) => a.account_group === "REVENUE")?.id ?? mainAccs[0]?.id;
                          const partyGl = mainAccs.find((a) => a.account_group === "LIABILITY")?.id ?? mainAccs[0]?.id;
                          const partyArGl = mainAccs.find((a) => a.account_group === "ASSET")?.id ?? mainAccs[0]?.id;
                          const fallbackTaxGl = mainAccs.find((a) => a.name.toLowerCase().includes("igst") || a.name.toLowerCase().includes("gst"))?.id ?? purAcc;
                          if (!purAcc || !partyGl) return;
                          setSheetImportBusy(true);
                          setErrorBanner(null);
                          try {
                            let posted = 0;
                            for (const d of sheetImportDrafts) {
                              if (d.lines.length === 0) continue;
                              const isSale = d.voucherType === "SALES";
                              const fx = d.currencyCode !== "INR" ? d.exchangeRate || 85.5 : 1;
                              const mainAmt = Number((isSale ? d.totalBasicInr : d.totalAssessableInr).toFixed(2));
                              const gstAmt = Number(d.totalIgstInr.toFixed(2));
                              const partyAmt = Number((mainAmt + gstAmt).toFixed(2));
                              const mainLedger = isSale ? revAcc || purAcc : purAcc;
                              const counterLedger = isSale ? partyArGl || partyGl : partyGl;
                              const taxGl =
                                pickBestTaxLedgerId({
                                  accounts: mainAccs,
                                  isSales: isSale,
                                  isImport: !isSale,
                                  isInterState: true,
                                  head: "IGST",
                                }) || fallbackTaxGl;
                              const res = await fetch("/api/accounting/vouchers", {
                                method: "POST",
                                headers: { "Content-Type": "application/json" },
                                body: JSON.stringify({
                                  tenantId: data.activeTenant.id,
                                  entityId: targetE,
                                  voucherType: d.voucherType,
                                  voucherPrefix: isSale ? "EXP" : "IMP",
                                  voucherNumber: d.invoiceNo || undefined,
                                  postingDate: d.postingDate,
                                  effectiveDate: d.postingDate,
                                  supplierInvoiceNo: !isSale ? d.invoiceNo : "",
                                  supplierInvoiceDate: !isSale ? d.boeOrShippingBillDate || d.postingDate : "",
                                  partyName: d.partyName,
                                  partyGstin: "",
                                  taxableAmount: mainAmt,
                                  gstAmount: gstAmt,
                                  igstAmount: gstAmt,
                                  isImport: !isSale,
                                  billOfEntryNo: !isSale ? d.boeOrShippingBillNo : "",
                                  billOfEntryDate: !isSale ? d.boeOrShippingBillDate : "",
                                  billOfLadingNo: isSale ? d.boeOrShippingBillNo : "",
                                  billOfLadingDate: isSale ? d.boeOrShippingBillDate : "",
                                  portCode: d.portCode,
                                  countryOfResidence: "Overseas",
                                  gstRegistrationType: d.entryMode === "IMPORT_PURCHASE" ? "Import (BOE)" : d.entryMode === "EXPORT_WPAY" ? "Export With IGST (WPAY)" : "Export Without IGST (LUT / WOPAY)",
                                  gstReturnSection: d.entryMode === "IMPORT_PURCHASE" ? "IMPG" : d.entryMode === "EXPORT_WPAY" ? "EXPWP" : "EXPWOP",
                                  assessableValue: mainAmt,
                                  currencyCode: d.currencyCode,
                                  exchangeRate: fx,
                                  forexAmount: d.totalForex,
                                  narration: `Data Ops Sheet Import (${d.sourceFormat}): ${d.invoiceNo} | ${d.currencyCode} ${d.totalForex.toFixed(2)} @ ₹${fx}`,
                                  lines: [
                                    { accountId: mainLedger, debit: isSale ? 0 : mainAmt, credit: isSale ? mainAmt : 0, description: d.entryMode },
                                    ...(gstAmt > 0 ? [{ accountId: taxGl || mainLedger, debit: isSale ? 0 : gstAmt, credit: isSale ? gstAmt : 0, description: "IGST (Import 4A1 / Export WPAY)" }] : []),
                                    { accountId: counterLedger, debit: isSale ? partyAmt : 0, credit: isSale ? 0 : partyAmt, isPartyLedger: true, description: d.partyName },
                                  ],
                                  inventoryLines: d.lines.map((l) => ({
                                    itemName: l.itemName,
                                    godownName: l.godownName || "Main Location",
                                    entryDirection: isSale ? "OUT" : "IN",
                                    hsnCode: l.hsnCode || "",
                                    gstRate: l.gstRate,
                                    qty: l.qty,
                                    billedQty: l.qty,
                                    unitCode: l.unit,
                                    altQty: l.altQty || 0,
                                    altUnitCode: l.altUnit || "",
                                    rate: d.currencyCode === "INR" ? l.rateInr : l.rateForex,
                                    rateUnitCode: l.rateUnitCode || l.unit,
                                    taxableAmount: l.assessableValueInr || l.basicAmountInr,
                                    assessableValue: l.assessableValueInr || l.basicAmountInr,
                                    currencyCode: d.currencyCode,
                                    exchangeRate: fx,
                                    forexAmount: l.amountForex,
                                  })),
                                }),
                              });
                              const j = await res.json().catch(() => ({}));
                              if (!res.ok) throw new Error(j.error || `Failed ${d.invoiceNo}`);
                              posted++;
                            }
                            setSheetImportDrafts([]);
                            setStatusBanner(`Auto-Posted ${posted} Import/Export Voucher(s) from "${sheetImportFileName}" to PostgreSQL ✓`);
                            await reloadWorkspace();
                          } catch (err) {
                            setErrorBanner(err instanceof Error ? err.message : "Auto-post error");
                          } finally {
                            setSheetImportBusy(false);
                          }
                        }}
                        className="rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                      >
                        Auto-Post {sheetImportDrafts.length} Parsed Voucher(s) ✓
                      </button>
                    )}
                  </div>

                  {sheetImportDrafts.length > 0 && (
                    <div className="space-y-1.5 text-xs">
                      {sheetImportDrafts.map((d, i) => (
                        <div key={i} className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 flex flex-wrap items-center justify-between gap-2 font-mono">
                          <span>
                            <strong>{d.entryMode}</strong> | {d.partyName} | Inv {d.invoiceNo} {d.boeOrShippingBillNo ? `| ${d.voucherType === "PURCHASE" ? "BOE" : "SB"} ${d.boeOrShippingBillNo}` : ""}
                          </span>
                          <span className="text-[#4c3cce] font-bold">
                            {d.lines.length} items • {d.currencyCode} {d.totalForex.toFixed(2)} @ ₹{d.exchangeRate} = Basic ₹{d.totalBasicInr.toFixed(2)} • Assessable ₹{d.totalAssessableInr.toFixed(2)} • IGST ₹{d.totalIgstInr.toFixed(2)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
                </div>
              )}

              {/* SUB-TAB 4: MULTI-USER LOGIN & RBAC */}
              {isMainUser && effectiveEntitiesSubTab === "users" && (
              <UserAccessManagerCard
                tenantId={data.activeTenant.id}
                entities={entities}
                canManage={
                  data.access?.role === "MASTER_ADMIN" ||
                  Boolean(data.access?.permissions?.canManageUsers)
                }
                onStatus={(m) => {
                  setStatusBanner(m);
                  if (data.activeTenant?.id) void reloadWorkspace(data.activeTenant.id, selectedEntityId, reportFromDate, reportToDate);
                }}
                onError={(m) => setErrorBanner(m)}
              />
              )}

              <FeatureConfirmModal
                open={Boolean(pendingGstToggleEntity)}
                companyName={pendingGstToggleEntity?.name || ""}
                companyCode={pendingGstToggleEntity?.company_code}
                featureLabel="GST Registration"
                featureDescription="Switches this company between GST Registered and Non-GST status."
                currentValue={Boolean(pendingGstToggleEntity?.is_gst_registered)}
                nextValue={!pendingGstToggleEntity?.is_gst_registered}
                warningNote={
                  pendingGstToggleEntity?.is_gst_registered
                    ? "Switching to Non-GST stops GST tax calculations and GST return reporting for this company."
                    : "Switching to GST enables tax invoices, CGST/SGST/IGST splits, and Rule 46 compliance checks."
                }
                busy={busy}
                onCancel={() => {
                  if (!busy) setPendingGstToggleEntity(null);
                }}
                onConfirm={async () => {
                  if (!pendingGstToggleEntity) return;
                  const target = pendingGstToggleEntity;
                  await handleToggleGst(target);
                  setPendingGstToggleEntity(null);
                }}
              />
            </div>
            );
          })()}

          {/* ===================== 9. GOOGLE DRIVE BYOS & CLOUD VAULT ===================== */}
          {activeTab === "byos" && (
            <div className="space-y-6">
              {/* GSTR-2A Auto-Reconciliation & Dynamic Taxable Adjustment for Bank Charges */}
              <div className="bg-emerald-50/70 border border-emerald-200 rounded-xl p-4 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-emerald-950 flex items-center gap-2">
                      <ShieldCheck className="h-4 w-4 text-emerald-700" />
                      GSTR-2A ↔ Bank Charges Auto-Reconcile &amp; Split
                    </div>
                    <p className="text-[11px] text-emerald-900/80">
                      Matches unsplit Bank Charges with GSTR-2A GST entries on the same date (±5d). Locks exact 2A CGST/SGST/IGST, puts remaining bank debit into Bank Charges Expense, and lets you adjust Taxable Value so both Bank &amp; GST match 100%.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={bank2aBusy}
                      onClick={async () => {
                        if (!data.activeTenant) return;
                        setBank2aBusy(true);
                        setErrorBanner(null);
                        try {
                          const res = await fetch("/api/gst/bank-charges-autofix", {
                            method: "POST",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              tenantId: data.activeTenant.id,
                              entityId: currentVoucherEntity?.id,
                              action: "preview",
                            }),
                          });
                          const j = await res.json().catch(() => ({}));
                          if (!res.ok) throw new Error(j.error || "2A Bank Charges scan failed");
                          setBank2aMatches(j.matches ?? []);
                          setStatusBanner(`Found ${(j.matches ?? []).length} Bank Charge(s) matching GSTR-2A entries.`);
                        } catch (err) {
                          setErrorBanner(err instanceof Error ? err.message : "Scan failed");
                        } finally {
                          setBank2aBusy(false);
                        }
                      }}
                      className="rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white px-3 py-1.5 font-semibold disabled:opacity-50"
                    >
                      {bank2aBusy ? "Scanning..." : "Scan 2A Bank Charges"}
                    </button>
                    {bank2aMatches && bank2aMatches.length > 0 && (
                      <button
                        type="button"
                        disabled={bank2aBusy}
                        onClick={async () => {
                          if (!data.activeTenant) return;
                          setBank2aBusy(true);
                          setErrorBanner(null);
                          try {
                            const overrides: Record<string, number> = {};
                            for (const [k, v] of Object.entries(bank2aOverrides)) {
                              const num = Number(v);
                              if (Number.isFinite(num) && num >= 0) overrides[k] = num;
                            }
                            const res = await fetch("/api/gst/bank-charges-autofix", {
                              method: "POST",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({
                                tenantId: data.activeTenant.id,
                                entityId: currentVoucherEntity?.id,
                                action: "apply",
                                taxableOverrides: overrides,
                              }),
                            });
                            const j = await res.json().catch(() => ({}));
                            if (!res.ok) throw new Error(j.error || "Auto-split failed");
                            setStatusBanner(`Auto-corrected ${j.appliedCount ?? 0} Bank Charge entry(ies) with GSTR-2A GST breakup (Reconciled ✓ Green)!`);
                            setBank2aMatches([]);
                            setBank2aOverrides({});
                            await reloadWorkspace();
                          } catch (err) {
                            setErrorBanner(err instanceof Error ? err.message : "Apply failed");
                          } finally {
                            setBank2aBusy(false);
                          }
                        }}
                        className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] text-white px-3 py-1.5 font-semibold disabled:opacity-50"
                      >
                        Auto-Split &amp; Reconcile All ({bank2aMatches.length})
                      </button>
                    )}
                  </div>
                </div>
                {bank2aMatches && bank2aMatches.length > 0 && (
                  <div className="overflow-x-auto bg-white rounded-lg border border-emerald-200">
                    <table className="w-full text-[11px]">
                      <thead className="bg-emerald-100/70 text-emerald-950 border-b border-emerald-200">
                        <tr>
                          <th className="py-1.5 px-2 text-left">Bank Entry</th>
                          <th className="py-1.5 px-2 text-left">2A Entry</th>
                          <th className="py-1.5 px-2 text-right">Bank Debit ₹</th>
                          <th className="py-1.5 px-2 text-right">Fixed GST (2A)</th>
                          <th className="py-1.5 px-2 text-right">Bank Chg Dr ₹</th>
                          <th className="py-1.5 px-2 text-right">Taxable Value ₹</th>
                          <th className="py-1.5 px-2 text-right">Diff ₹</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100 font-mono">
                        {bank2aMatches.map((m) => {
                          const effTax = Number(bank2aOverrides[m.matchKey] ?? m.taxableAmount);
                          const diff = Number((m.bankChargesExpenseAmount - effTax).toFixed(2));
                          return (
                            <tr key={m.matchKey}>
                              <td className="py-1.5 px-2 font-sans">
                                <div className="font-semibold text-slate-900">{m.bankVoucherNo}</div>
                                <div className="text-[10px] text-slate-500">{m.bankDate}</div>
                              </td>
                              <td className="py-1.5 px-2 font-sans">
                                <div className="font-semibold text-emerald-800">{m.gstr2aVoucherNo}</div>
                                <div className="text-[10px] text-slate-500">{m.supplierName}</div>
                              </td>
                              <td className="py-1.5 px-2 text-right font-bold">₹{fmt(m.bankGrossAmount)}</td>
                              <td className="py-1.5 px-2 text-right text-indigo-700">
                                {m.isInterState ? `IGST ₹${fmt(m.igstAmount)}` : `C ₹${fmt(m.cgstAmount)} + S ₹${fmt(m.sgstAmount)}`}
                              </td>
                              <td className="py-1.5 px-2 text-right font-bold text-slate-900">₹{fmt(m.bankChargesExpenseAmount)}</td>
                              <td className="py-1.5 px-2 text-right">
                                <input
                                  type="number"
                                  step="0.01"
                                  value={bank2aOverrides[m.matchKey] ?? String(m.taxableAmount)}
                                  onChange={(e) => setBank2aOverrides((prev) => ({ ...prev, [m.matchKey]: e.target.value }))}
                                  className="w-24 rounded border border-emerald-300 px-1.5 py-0.5 text-right font-mono"
                                />
                              </td>
                              <td className="py-1.5 px-2 text-right text-amber-700">
                                {Math.abs(diff) >= 0.01 ? `₹${fmt(diff)}` : "0.00"}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Google Drive, OneDrive &amp; VPS Server Document Vault (BYOS)
                  </h2>
                  <p className="text-xs text-slate-500">
                    Connect Google Drive / OneDrive / Dropbox OR save Sales, Purchase &amp; Journal attachments directly on your VPS Server.
                  </p>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                  {(
                    [
                      ["VPS_SERVER", "VPS Server (Local Vault)"],
                      ["GOOGLE_DRIVE", "Google Drive"],
                      ["ONEDRIVE", "Microsoft OneDrive"],
                      ["DROPBOX", "Dropbox"],
                    ] as const
                  ).map(([pid, label]) => {
                    const info = byosProviders.find((p) => p.provider === pid);
                    const connected = pid === "VPS_SERVER" || info?.connection?.status === "CONNECTED";
                    return (
                      <div key={pid} className="rounded-xl border border-slate-200 p-4 space-y-2 bg-slate-50/50">
                        <div className="flex items-center justify-between gap-1">
                          <span className="text-xs font-bold text-slate-900">{label}</span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              connected ? "bg-emerald-100 text-emerald-700" : "bg-amber-100 text-amber-700"
                            }`}
                          >
                            {pid === "VPS_SERVER" ? "Ready ✓" : connected ? "Connected" : "Connect"}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => handleConnectByos(pid)}
                          className={`w-full rounded-lg py-2 text-xs font-semibold text-white ${
                            pid === "VPS_SERVER"
                              ? "bg-emerald-600 hover:bg-emerald-700"
                              : "bg-[#4c3cce] hover:bg-[#3f31b8]"
                          }`}
                        >
                          {pid === "VPS_SERVER"
                            ? "Use VPS Storage"
                            : connected
                              ? `Reconnect ${label}`
                              : `Connect ${label} OAuth`}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Voucher Cloud Attachments Preview */}
              <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm grid grid-cols-1 lg:grid-cols-2 gap-5">
                <div className="space-y-2">
                  <h3 className="text-sm font-bold text-slate-900">Select Voucher to Attach Cloud File</h3>
                  <div className="max-h-60 overflow-y-auto space-y-1">
                    {(data.workspace?.vouchers ?? []).slice(0, 20).map((v) => (
                      <button
                        key={v.id}
                        type="button"
                        onClick={() => setSelectedVoucher(v)}
                        className={`w-full text-left px-3 py-2 rounded-lg text-xs border flex justify-between ${
                          selectedVoucher?.id === v.id
                            ? "border-[#4c3cce] bg-indigo-50 font-semibold"
                            : "border-slate-200 hover:bg-slate-50"
                        }`}
                      >
                        <span>
                          {v.voucher_number} — {v.party_name || v.voucher_type}
                        </span>
                        <span className="font-mono">₹{fmt(Number(v.total_amount))}</span>
                      </button>
                    ))}
                  </div>
                </div>

                <div className="space-y-3">
                  <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                    <FolderOpen className="h-4 w-4 text-[#4c3cce]" /> Attached Links (
                    {selectedVoucher?.voucher_number ?? "None"})
                  </h3>
                  {selectedAttachments.map((att) => (
                    <div key={att.id} className="rounded-lg border border-slate-200 p-2.5 text-xs flex justify-between">
                      <span className="font-semibold">{att.file_name}</span>
                      <a href={att.web_view_link} target="_blank" rel="noreferrer" className="text-[#4c3cce] underline">
                        Open in {att.provider}
                      </a>
                    </div>
                  ))}
                  {selectedVoucher && (
                    <form onSubmit={handleAttachToSelected} className="space-y-2 pt-2 border-t border-slate-100 text-xs">
                      <div className="flex flex-wrap gap-2">
                        <select
                          value={shareDocProvider}
                          onChange={(e) => setShareDocProvider(e.target.value as typeof shareDocProvider)}
                          className="rounded-lg border border-slate-300 px-2 py-1.5 font-semibold"
                        >
                          <option value="VPS_SERVER">VPS Server (Local Vault ✓)</option>
                          <option value="GOOGLE_DRIVE">Google Drive</option>
                          <option value="ONEDRIVE">OneDrive</option>
                          <option value="DROPBOX">Dropbox</option>
                          <option value="SHARE_URL">Direct Share URL</option>
                        </select>
                        {shareDocProvider !== "SHARE_URL" && (
                          <input
                            type="file"
                            multiple
                            onChange={(e) => setByosDirectFiles(e.target.files)}
                            className="flex-1 text-xs"
                          />
                        )}
                      </div>
                      <div className="flex gap-2">
                        <input
                          value={shareDocName}
                          onChange={(e) => setShareDocName(e.target.value)}
                          placeholder="Or Link Label (Bill Copy.pdf)"
                          className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5"
                        />
                        <input
                          value={shareDocUrl}
                          onChange={(e) => setShareDocUrl(e.target.value)}
                          placeholder="https://drive.google.com/... or OneDrive URL"
                          className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5"
                        />
                      </div>
                      <button type="submit" disabled={busy} className="rounded-lg bg-[#4c3cce] text-white px-4 py-1.5 font-semibold">
                        Upload File / Save {shareDocProvider === "VPS_SERVER" ? "on VPS Server" : "Cloud Link"}
                      </button>
                    </form>
                  )}
                  <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
                    <span className="text-slate-500">Audit Exports ({s3Objects.length})</span>
                    <button type="button" onClick={handleArchiveAuditPack} className="text-[#4c3cce] font-semibold underline">
                      Archive Audit Snapshot
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* ===================== 10. AI COPILOT & ML + ADMIN ===================== */}
          {activeTab === "ai" && (
            <div className="space-y-6">
              <SmartErpChatbot
                mode="embedded"
                tenantId={data.activeTenant.id}
                tenantName={data.activeTenant.name}
                entityId={selectedEntityId}
                entityLabel={
                  selectedEntityId === "ALL"
                    ? `${data.activeTenant.name} — All ${entities.length} Entities`
                    : (entityMap.get(selectedEntityId)?.name ?? data.activeTenant.name)
                }
                onNavigateTab={(t) => setActiveTab(t as TabId)}
              />
              <div className="rounded-xl bg-slate-900 p-4 space-y-6">
                <AccountantKnowledgeCoachPanel />
                <RegulationAuditorPanel tenantId={data.activeTenant.id} />
                <MlOrchestratorPanel
                  tenantId={data.activeTenant.id}
                  entityId={selectedEntityId}
                  onNavigateTab={(t) => setActiveTab(t as TabId)}
                />
              </div>
            </div>
          )}

          {activeTab === "admin" && (
            <div className="rounded-xl bg-slate-900 p-4">
              <AdminControlPanel
                tenantId={data.activeTenant.id}
                onWorkspaceRefresh={() => reloadWorkspace()}
                onNotify={setStatusBanner}
                onError={setErrorBanner}
              />
            </div>
          )}

          {activeTab === "invoice_design" && (
            <InvoiceDesignerPanel
              tenantId={data.activeTenant.id}
              entities={entities}
              selectedEntityId={voucherEntityId}
              onSelectEntityId={setVoucherEntityId}
              onReloadWorkspace={reloadWorkspace}
              onStatus={setStatusBanner}
              onError={setErrorBanner}
            />
          )}

          {activeTab === "developer" && (
            <DeveloperPortalPanel
              tenantId={data.activeTenant.id}
              onWorkspaceRefresh={() => reloadWorkspace()}
              onNotify={setStatusBanner}
              onError={setErrorBanner}
            />
          )}

          {activeTab === "utilities" && (
            <UtilitiesPanel
              tenantId={data.activeTenant.id}
              entities={entities}
              selectedEntityId={voucherEntityId}
              onSelectEntityId={setVoucherEntityId}
              inventoryItems={data.workspace?.inventoryItems ?? []}
              onOpenCreatePurchaseWithBundle={({ draft, itemMappings, files, masterAutoMap }) => {
                const entHit = matchEntityByDocument({
                  entities,
                  gstin: draft.consigneeGstin,
                  name: draft.consigneeName,
                });
                if (entHit) {
                  setVoucherEntityId(entHit.entity.id);
                }
                setAlteringVoucher(null);
                setFetchedAlterInvLines([]);
                setFetchedAlterJournalLines([]);
                setVoucherType("PURCHASE");
                setPendingContainerBundle({
                  token: Date.now(),
                  draft,
                  itemMappings,
                  files,
                  masterAutoMap,
                });
                setActiveTab("vouchers");
              }}
              onStatus={setStatusBanner}
              onError={setErrorBanner}
            />
          )}

          {/* Realtime Live Voucher Sync Footer Widget */}
          {sealedVouchers && activeTab === "dashboard" && (
            <div className="rounded-xl bg-slate-900 p-4">
              <LiveVouchersFeed
                tenantId={data.activeTenant.id}
                initialVouchers={data.workspace?.vouchers ?? []}
                sealedQuery={sealedVouchers}
                onSelectVoucher={(v) => {
                  setSelectedVoucher(v);
                  setActiveTab("sales_list");
                }}
              />
            </div>
          )}
        </main>
      </div>

      {/* Alt+Q Selected Voucher Audit Trail & Edit Log Modal */}
      {showEditLogModal && editLogTargetVoucher && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4"
          onClick={() => setShowEditLogModal(false)}
        >
          <div
            className="w-full max-w-2xl rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between bg-[#4c3cce] px-4 py-3 text-white">
              <div>
                <div className="font-bold text-sm">
                  MCA Rule 11(g) Audit Trail &amp; Edit Log — {editLogTargetVoucher.voucher_number} (Alt+Q)
                </div>
                <div className="text-[11px] opacity-90">
                  {editLogTargetVoucher.voucher_type} • Party: {editLogTargetVoucher.party_name || "Cash"} • Posting:{" "}
                  {formatDateDdMmYy(editLogTargetVoucher.posting_date)}
                </div>
              </div>
              <button type="button" onClick={() => setShowEditLogModal(false)} className="rounded p-1 hover:bg-white/20">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 max-h-[75vh] overflow-y-auto">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <div className="text-[10px] text-slate-500 uppercase">Status</div>
                  <div className="font-bold text-slate-900">{editLogTargetVoucher.status}</div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <div className="text-[10px] text-slate-500 uppercase">Created By</div>
                  <div className="font-bold text-slate-900">{editLogTargetVoucher.created_by || "operator"}</div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <div className="text-[10px] text-slate-500 uppercase">Timestamp</div>
                  <div className="font-mono text-[11px] text-slate-900">
                    {editLogTargetVoucher.created_at
                      ? formatDateTimeDdMmYyIst(editLogTargetVoucher.created_at)
                      : editLogTargetVoucher.posting_date}
                  </div>
                </div>
                <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-2.5">
                  <div className="text-[10px] text-[#4c3cce] uppercase">Total Amount</div>
                  <div className="font-mono font-bold text-[#4c3cce]">
                    ₹{fmt(Number(editLogTargetVoucher.total_amount || 0))}
                  </div>
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <div className="font-bold text-slate-700 mb-1">Narration &amp; Statutory Metadata</div>
                <div className="text-slate-700">
                  {editLogTargetVoucher.narration || "Standard double-entry voucher posting"}
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 overflow-hidden">
                <table className="w-full text-left text-[11px]">
                  <thead className="bg-slate-100 text-slate-600 uppercase text-[10px]">
                    <tr>
                      <th className="px-3 py-2">GL / Description</th>
                      <th className="px-3 py-2">HSN/SAC</th>
                      <th className="px-3 py-2 text-right">GST %</th>
                      <th className="px-3 py-2 text-right">Debit ₹</th>
                      <th className="px-3 py-2 text-right">Credit ₹</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {(data.workspace?.journalLines ?? [])
                      .filter((l) => l.voucher_id === editLogTargetVoucher.id)
                      .map((l) => (
                        <tr key={l.id}>
                          <td className="px-3 py-1.5 font-sans text-slate-800">{l.description || "Ledger Entry"}</td>
                          <td className="px-3 py-1.5 text-[#4c3cce]">{l.hsn_code || "—"}</td>
                          <td className="px-3 py-1.5 text-right">{Number(l.gst_rate || 0)}%</td>
                          <td className="px-3 py-1.5 text-right">{fmt(Number(l.debit || 0))}</td>
                          <td className="px-3 py-1.5 text-right">{fmt(Number(l.credit || 0))}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Ledger / Party Statement Modal */}
      {ledgerViewer && (() => {
        const isParty = ledgerViewer.kind === "PARTY";
        const effectivePartyName = ledgerViewer.partyName || (isParty ? ledgerViewer.name : "");
        const matchedProfile = effectivePartyName
          ? (data.workspace?.partyProfiles ?? []).find(
              (p) => p.name.trim().toLowerCase() === effectivePartyName.trim().toLowerCase()
            ) ?? null
          : null;
        const resolvedToggleAccountId =
          ledgerViewer.accountId ||
          (effectivePartyName
            ? matchPartyLedgerAccountId(data.workspace?.chartOfAccounts ?? [], effectivePartyName, {
                partyCode: matchedProfile?.party_code,
                tallyOriginalName: matchedProfile?.tally_original_name,
                preferredRole: "ANY",
              })
            : "");
        const qSearch = ledgerFilterSearch.trim();
        const isRowGstReconciled = (r: { gstReconStatus?: string | null; gstFilingStatus?: string | null }) =>
          ["MATCHED", "RECONCILED", "AUTO_MATCHED", "ACCEPTED"].includes(
            String(r.gstReconStatus || "").toUpperCase()
          ) || String(r.gstFilingStatus || "").toUpperCase() === "FILED";
        const baseFiltered = ledgerViewerData.filter((row) => {
          if (ledgerFilterType !== "ALL" && row.voucherType !== ledgerFilterType) return false;
          if (ledgerFilterFrom && String(row.postingDate || "") < ledgerFilterFrom) return false;
          if (ledgerFilterTo && String(row.postingDate || "") > ledgerFilterTo) return false;
          if (qSearch) {
            const hay = `${row.voucherNo || ""} ${row.voucherType || ""} ${row.partyName || ""} ${row.note || ""} ${row.description || ""}`;
            if (fuzzyScoreText(qSearch, row.partyName || "", hay) <= 0) return false;
          }
          return true;
        });
        const computeDrCr = (row: (typeof ledgerViewerData)[number]) => {
          const lineDr = Number(row.debit || 0);
          const lineCr = Number(row.credit || 0);
          const useRealGlLine = !isParty || row.hasLedgerLine || lineDr > 0 || lineCr > 0;
          const isDebitVoucher =
            row.voucherType === "SALES" || row.voucherType === "DEBIT_NOTE" || row.voucherType === "PAYMENT";
          return {
            dr: useRealGlLine ? lineDr : isDebitVoucher ? Number(row.totalAmount || 0) : 0,
            cr: useRealGlLine ? lineCr : !isDebitVoucher ? Number(row.totalAmount || 0) : 0,
            useRealGlLine,
          };
        };
        const pivot = computeLedgerNaturePivot(
          baseFiltered.map((r) => {
            const { dr, cr } = computeDrCr(r);
            return {
              voucherType: r.voucherType,
              voucherSubType: r.voucherSubType,
              postingDate: r.postingDate,
              partyName: r.partyName,
              note: r.note,
              description: r.description,
              dr,
              cr,
            };
          })
        );
        const partyFifo = effectivePartyName
          ? (data.financials?.exceptions?.partyFifoSummaries ?? []).find(
              (f) => f.partyName.trim().toLowerCase() === effectivePartyName.trim().toLowerCase()
            ) ?? null
          : null;
        const filteredRows = ledgerFilterNature
          ? baseFiltered.filter((r) => {
              const { dr, cr } = computeDrCr(r);
              return (
                classifyLedgerTransactionNature({
                  voucherType: r.voucherType,
                  voucherSubType: r.voucherSubType,
                  note: r.note,
                  description: r.description,
                  dr,
                  cr,
                }) === ledgerFilterNature
              );
            })
          : baseFiltered;
        const chronological = [...filteredRows].sort((a, b) =>
          String(a.postingDate || "").localeCompare(String(b.postingDate || ""))
        );
        let running = 0;
        let totalDr = 0;
        let totalCr = 0;
        const rowsWithBal = chronological.map((row) => {
          const { dr, cr, useRealGlLine } = computeDrCr(row);
          totalDr += dr;
          totalCr += cr;
          running += dr - cr;
          return { ...row, dr, cr, running, useRealGlLine, gstOk: isRowGstReconciled(row) };
        });
        const displayRows = [...rowsWithBal].reverse();
        const closingBal = totalDr - totalCr;
        const pRegBadge = matchedProfile
          ? normalizePartyRegType(
              matchedProfile.gst_registration_type,
              matchedProfile.gstin,
              matchedProfile.country_of_residence
            )
          : "";
        return (
          <div
            className="fixed inset-0 z-[70] flex flex-col bg-white"
            onClick={() => setLedgerViewer(null)}
          >
            <div
              className="w-full h-full bg-white flex flex-col overflow-hidden text-xs"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="bg-slate-900 px-5 py-3.5 text-white flex flex-wrap items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-bold text-sm flex flex-wrap items-center gap-2">
                    <span>
                      {isParty ? "Party Ledger Statement" : "Account Ledger Statement"} — {ledgerViewer.name}
                    </span>
                    {matchedProfile && (
                      <span className="rounded-full bg-emerald-500/20 border border-emerald-400/50 px-2 py-0.5 text-[10px] font-bold text-emerald-200">
                        {pRegBadge}
                      </span>
                    )}
                  </div>
                  <div className="text-[11px] text-slate-300 font-mono mt-0.5">
                    {ledgerViewerLoading
                      ? "Loading live PostgreSQL transactions..."
                      : `${rowsWithBal.length} Vouchers • Total Dr: ₹${fmt(totalDr)} • Total Cr: ₹${fmt(totalCr)} • Closing: ₹${fmt(Math.abs(closingBal))} ${closingBal >= 0 ? "Dr" : "Cr"}`}
                  </div>
                  {matchedProfile && (
                    <div className="text-[10px] text-slate-300 mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5">
                      {matchedProfile.gstin && <span className="font-mono">GSTIN: {matchedProfile.gstin}</span>}
                      {matchedProfile.pan && <span className="font-mono">PAN: {matchedProfile.pan}</span>}
                      {matchedProfile.state && <span>{matchedProfile.state}</span>}
                      {matchedProfile.payment_terms_days > 0 && <span>{matchedProfile.payment_terms_days}d terms</span>}
                      {matchedProfile.address && <span className="truncate max-w-xs">{matchedProfile.address}</span>}
                    </div>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => window.dispatchEvent(new CustomEvent("erp:toggle-menu"))}
                    className="inline-flex items-center gap-1 rounded border border-indigo-400/60 bg-indigo-500/20 px-2.5 py-1 text-[11px] font-bold text-indigo-100 hover:bg-indigo-500/35"
                    title="Show Navigation Menu"
                  >
                    <Menu className="h-3.5 w-3.5" /> Menu
                  </button>
                  <select
                    defaultValue=""
                    onChange={(e) => {
                      const vt = e.target.value;
                      e.target.value = "";
                      if (!vt) return;
                      const entId = selectedEntityId && selectedEntityId !== "ALL" ? selectedEntityId : undefined;
                      const lId = resolvedToggleAccountId || ledgerViewer.accountId || undefined;
                      const lName = effectivePartyName || ledgerViewer.name;
                      setLedgerViewer(null);
                      if (vt === "PAYMENT" || vt === "RECEIPT" || vt === "CONTRA" || vt === "CASH_PAYMENT" || vt === "CASH_RECEIPT") {
                        const isCash = vt === "CASH_PAYMENT" || vt === "CASH_RECEIPT";
                        setBankEntryPreset({
                          entryMode: vt === "RECEIPT" || vt === "CASH_RECEIPT" ? "RECEIPT" : vt === "CONTRA" ? "CONTRA" : "PAYMENT",
                          entityId: entId,
                          counterpartyAccountId: lId,
                          defaultPaymentMode: isCash ? "Cash" : undefined,
                        });
                        setShowQuickBankModal(true);
                        return;
                      }
                      setAlteringVoucher(null);
                      if (entId) setVoucherEntityId(entId);
                      if (lId) {
                        if (vt === "SALES" || vt === "CREDIT_NOTE") setDebitAccountId(lId);
                        else if (vt === "PURCHASE" || vt === "DEBIT_NOTE") setCreditAccountId(lId);
                        else setDebitAccountId(lId);
                      }
                      if (lName) setPartyName(lName);
                      if (vt === "SALES" || vt === "PURCHASE" || vt === "JOURNAL" || vt === "CREDIT_NOTE" || vt === "DEBIT_NOTE") {
                        setVoucherType(vt);
                      }
                      setActiveTab("vouchers");
                    }}
                    aria-label="Create entry from ledger"
                    className="rounded bg-emerald-500 hover:bg-emerald-400 px-2 py-1 text-[11px] font-bold text-slate-950 cursor-pointer"
                  >
                    <option value="">+ Create Entry ▾</option>
                    <option value="SALES">Sales Invoice</option>
                    <option value="PURCHASE">Purchase Bill</option>
                    <option value="PAYMENT">Payment (Bank)</option>
                    <option value="RECEIPT">Receipt (Bank)</option>
                    <option value="CASH_PAYMENT">Cash Payment</option>
                    <option value="CASH_RECEIPT">Cash Receipt</option>
                    <option value="CONTRA">Contra (Transfer)</option>
                    <option value="JOURNAL">Journal Entry</option>
                    <option value="CREDIT_NOTE">Credit Note</option>
                    <option value="DEBIT_NOTE">Debit Note</option>
                  </select>
                  {effectivePartyName && resolvedToggleAccountId && (
                    <div className="inline-flex rounded-lg border border-slate-600 bg-slate-800 p-0.5 text-[10px] font-semibold">
                      <button
                        type="button"
                        onClick={() =>
                          setLedgerViewer({
                            kind: "PARTY",
                            name: effectivePartyName,
                            partyName: effectivePartyName,
                            accountId: resolvedToggleAccountId,
                          })
                        }
                        className={`rounded px-2 py-1 ${isParty ? "bg-[#5c4ee5] text-white" : "text-slate-300 hover:bg-white/10"}`}
                      >
                        All Party Vouchers
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          const accName =
                            (data.workspace?.chartOfAccounts ?? []).find((a) => a.id === resolvedToggleAccountId)?.name ||
                            effectivePartyName;
                          setLedgerViewer({
                            kind: "LEDGER",
                            name: accName,
                            partyName: effectivePartyName,
                            accountId: resolvedToggleAccountId,
                          });
                        }}
                        className={`rounded px-2 py-1 ${!isParty ? "bg-[#5c4ee5] text-white" : "text-slate-300 hover:bg-white/10"}`}
                      >
                        GL Account Lines
                      </button>
                    </div>
                  )}
                  {isParty && (
                    <button
                      type="button"
                      onClick={() => {
                        setLedgerViewer(null);
                        setActiveTab("master_ledger");
                      }}
                      className="rounded bg-[#5c4ee5] px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-[#4c3cce]"
                    >
                      PAN Multi-Subsidiary View
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setLedgerViewer(null)}
                    className="rounded border border-slate-600 px-2.5 py-1 text-[11px] font-semibold hover:bg-white/10"
                  >
                    ← Back (Esc)
                  </button>
                </div>
              </div>
              {/* Filter Bar */}
              <div className="bg-slate-50 border-b border-slate-200 px-4 py-2 flex flex-wrap items-center gap-2 text-[11px]">
                <div className="inline-flex flex-wrap rounded-lg border border-slate-200 bg-white p-0.5">
                  {["ALL", "SALES", "PURCHASE", "JOURNAL", "PAYMENT", "RECEIPT"].map((vt) => (
                    <button
                      key={vt}
                      type="button"
                      onClick={() => setLedgerFilterType(vt)}
                      className={`rounded px-2 py-0.5 font-semibold ${
                        ledgerFilterType === vt ? "bg-[#4c3cce] text-white" : "text-slate-600 hover:bg-slate-100"
                      }`}
                    >
                      {vt === "ALL" ? "All" : vt.slice(0, 1) + vt.slice(1).toLowerCase()}
                    </button>
                  ))}
                </div>
                <input
                  type="date"
                  value={ledgerFilterFrom}
                  onChange={(e) => setLedgerFilterFrom(e.target.value)}
                  className="rounded border border-slate-300 bg-white px-2 py-0.5 font-mono"
                  title="From Date"
                />
                <span className="text-slate-400">to</span>
                <input
                  type="date"
                  value={ledgerFilterTo}
                  onChange={(e) => setLedgerFilterTo(e.target.value)}
                  className="rounded border border-slate-300 bg-white px-2 py-0.5 font-mono"
                  title="To Date"
                />
                <input
                  value={ledgerFilterSearch}
                  onChange={(e) => setLedgerFilterSearch(e.target.value)}
                  placeholder="Search Voucher No / Narration..."
                  className="flex-1 min-w-[160px] rounded border border-slate-300 bg-white px-2.5 py-0.5"
                />
                {(ledgerFilterType !== "ALL" || ledgerFilterFrom || ledgerFilterTo || ledgerFilterSearch) && (
                  <button
                    type="button"
                    onClick={() => {
                      setLedgerFilterType("ALL");
                      setLedgerFilterFrom("");
                      setLedgerFilterTo("");
                      setLedgerFilterSearch("");
                    }}
                    className="font-semibold text-rose-600 hover:underline"
                  >
                    Reset
                  </button>
                )}
              </div>
              <div className="flex-1 min-h-0 overflow-y-auto p-4 space-y-3">
                {ledgerViewerActionMsg && (
                  <div
                    className={`rounded-lg border px-3 py-1.5 text-[11px] flex items-center justify-between ${
                      ledgerViewerActionMsg.kind === "err"
                        ? "bg-rose-50 border-rose-200 text-rose-800"
                        : "bg-emerald-50 border-emerald-200 text-emerald-800"
                    }`}
                  >
                    <span>{ledgerViewerActionMsg.text}</span>
                    <button type="button" onClick={() => setLedgerViewerActionMsg(null)} className="font-bold">×</button>
                  </div>
                )}
                {/* Party FIFO 180-Day Summary Strip */}
                {partyFifo && (
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                    <span className="font-bold text-indigo-950">
                      FIFO 180-Day Settlement: Purchase ₹{fmt(partyFifo.totalPurchaseAmount)}
                      {partyFifo.settledByContraSale > 0 ? ` • Sale Offset ₹${fmt(partyFifo.settledByContraSale)}` : ""}
                      {partyFifo.settledByPayment > 0 ? ` • Paid ₹${fmt(partyFifo.settledByPayment)}` : ""}
                      {partyFifo.unadjustedReceiptAmount > 0 ? ` • Unadj. Receipt ₹${fmt(partyFifo.unadjustedReceiptAmount)}` : ""}
                    </span>
                    <span className={`font-bold ${partyFifo.breachedOver180Count > 0 ? "text-rose-700" : partyFifo.unpaidPurchaseAmount > 0 ? "text-amber-800" : "text-emerald-700"}`}>
                      Unpaid Purchase: ₹{fmt(partyFifo.unpaidPurchaseAmount)}
                      {partyFifo.oldestUnpaidDays > 0 ? ` (Oldest ${partyFifo.oldestUnpaidDays}d)` : ""}
                    </span>
                  </div>
                )}

                {/* Transaction-Nature Pivot Table (Amount & %) */}
                {pivot.rows.length > 0 && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <span className="font-bold text-slate-800">
                        Transaction Nature Pivot ({pivot.totalCount} entries • Click row to filter)
                      </span>
                      <div className="flex items-center gap-2">
                        {ledgerFilterNature && (
                          <button
                            type="button"
                            onClick={() => setLedgerFilterNature("")}
                            className="text-rose-600 font-semibold hover:underline"
                          >
                            Clear filter: {ledgerFilterNature} ×
                          </button>
                        )}
                        <span className="inline-flex items-center gap-1 rounded bg-emerald-100 border border-emerald-300 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                          Green = GST Reconciled
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            const hdr = ["Date", "Voucher No", "Type", "Particulars", "GST Recon", "Debit", "Credit", "Balance"];
                            const esc = (x: unknown) => csvSafeCell(x);
                            const csv = [
                              hdr.map(esc).join(","),
                              ...rowsWithBal.map((r) => [
                                r.postingDate,
                                r.voucherNo,
                                r.voucherType,
                                r.partyName || r.note || r.description || "",
                                r.gstOk ? "RECONCILED" : "PENDING",
                                r.dr.toFixed(2),
                                r.cr.toFixed(2),
                                `${Math.abs(r.running).toFixed(2)} ${r.running >= 0 ? "Dr" : "Cr"}`,
                              ].map(esc).join(",")),
                            ].join("\n");
                            const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
                            const url = URL.createObjectURL(blob);
                            const a = document.createElement("a");
                            a.href = url;
                            a.download = `Ledger_${ledgerViewer.name.replace(/[^a-zA-Z0-9]+/g, "_")}.csv`;
                            document.body.appendChild(a);
                            a.click();
                            a.remove();
                            setTimeout(() => URL.revokeObjectURL(url), 1000);
                          }}
                          className="rounded border border-emerald-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-emerald-800 hover:bg-emerald-50"
                        >
                          Export CSV
                        </button>
                      </div>
                    </div>
                    <div className="overflow-x-auto bg-white rounded-lg border border-slate-200">
                      <table className="w-full text-[11px]">
                        <thead className="bg-slate-100 text-slate-600 border-b border-slate-200">
                          <tr>
                            <th className="py-1.5 px-2.5 text-left">Nature of Transaction</th>
                            <th className="py-1.5 px-2 text-right">Count</th>
                            <th className="py-1.5 px-2 text-right">Debit (₹)</th>
                            <th className="py-1.5 px-2 text-right">Credit (₹)</th>
                            <th className="py-1.5 px-2 text-right">Share (%)</th>
                            <th className="py-1.5 px-2.5 w-32">Distribution</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 font-mono">
                          {pivot.rows.map((pr) => {
                            const activeNature = ledgerFilterNature === pr.nature;
                            return (
                              <tr
                                key={pr.nature}
                                onClick={() => setLedgerFilterNature((prev) => (prev === pr.nature ? "" : pr.nature))}
                                className={`cursor-pointer ${activeNature ? "bg-indigo-100 font-bold" : "hover:bg-indigo-50/50"}`}
                              >
                                <td className="py-1 px-2.5 font-sans font-semibold text-slate-800">{pr.nature}</td>
                                <td className="py-1 px-2 text-right">{pr.count}</td>
                                <td className="py-1 px-2 text-right text-emerald-700">{pr.debit > 0 ? `₹${fmt(pr.debit)}` : "—"}</td>
                                <td className="py-1 px-2 text-right text-rose-700">{pr.credit > 0 ? `₹${fmt(pr.credit)}` : "—"}</td>
                                <td className="py-1 px-2 text-right font-semibold text-[#4c3cce]">{pr.pctOfTotal.toFixed(1)}%</td>
                                <td className="py-1 px-2.5">
                                  <div className="h-2 w-full rounded-full bg-slate-100 overflow-hidden">
                                    <div
                                      className="h-full bg-[#4c3cce]"
                                      style={{ width: `${Math.min(100, Math.max(2, pr.pctOfTotal))}%` }}
                                    />
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {displayRows.length === 0 && !ledgerViewerLoading ? (
                  <div className="py-10 text-center text-slate-500">
                    No posted vouchers found for {ledgerViewer.name}.
                  </div>
                ) : (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 text-left">
                        <th className="py-2 px-3">Date</th>
                        <th className="py-2 px-3">Voucher No</th>
                        <th className="py-2 px-3">Type</th>
                        <th className="py-2 px-3">Particulars / Narration</th>
                        <th className="py-2 px-3 text-right">Debit (₹)</th>
                        <th className="py-2 px-3 text-right">Credit (₹)</th>
                        <th className="py-2 px-3 text-right">Balance</th>
                        <th className="py-2 px-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {displayRows.map((row, i) => {
                        const targetVchId = row.voucherId || row.id || "";
                        const rowEnt = row.entityId ? entityMap.get(row.entityId) : undefined;
                        const isRowSel = i === ledgerSelectedIdx;
                        return (
                        <tr
                          key={`${targetVchId}_${i}`}
                          data-ledger-row-idx={i}
                          onClick={() => setLedgerSelectedIdx(i)}
                          className={`cursor-pointer ${
                            isRowSel
                              ? "bg-indigo-50 ring-2 ring-inset ring-[#4c3cce]"
                              : row.gstOk
                                ? "bg-emerald-50/90 hover:bg-emerald-100/80 border-l-4 border-l-emerald-500"
                                : "hover:bg-slate-50"
                          }`}
                        >
                          <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">{formatDateDdMmYy(row.postingDate)}</td>
                          <td className="py-2 px-3 font-mono font-bold text-[#4c3cce]">
                            <div>{row.voucherNo}</div>
                            {rowEnt && (
                              <div className="text-[10px] font-normal text-slate-500">[{rowEnt.company_code}]</div>
                            )}
                          </td>
                          <td className="py-2 px-3">
                            <div>{row.voucherType}</div>
                            {row.status === "CANCELLED" && (
                              <span className="inline-block mt-0.5 rounded bg-rose-100 px-1.5 py-0.5 text-[9px] font-bold text-rose-800">
                                CANCELLED
                              </span>
                            )}
                            {row.gstOk && (
                              <span className="inline-block mt-0.5 rounded bg-emerald-600 px-1.5 py-0.5 text-[9px] font-bold text-white">
                                GST Reconciled ✓
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-slate-700">
                            {row.partyName || row.note || row.description || "Ledger Entry"}
                            {Number(row.forexAmount || 0) > 0 && row.currencyCode && row.currencyCode !== "INR" && (
                              <span className="ml-1.5 rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 font-mono text-[10px] text-[#4c3cce]">
                                {row.currencyCode} {fmt(Number(row.forexAmount))} @ ₹{row.exchangeRate}
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 text-right font-mono text-emerald-700">
                            {row.dr > 0 ? `₹${fmt(row.dr)}` : "—"}
                          </td>
                          <td className="py-2 px-3 text-right font-mono text-rose-700">
                            {row.cr > 0 ? `₹${fmt(row.cr)}` : "—"}
                          </td>
                          <td className="py-2 px-3 text-right font-mono font-bold text-slate-900">
                            ₹{fmt(Math.abs(row.running))} {row.running >= 0 ? "Dr" : "Cr"}
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
                              <button
                                type="button"
                                data-ledger-alter-btn="1"
                                onClick={() => {
                                  const v =
                                    (data.workspace?.vouchers ?? []).find((x) => x.id === targetVchId) ??
                                    (listVouchers ?? []).find((x) => x.id === targetVchId) ??
                                    null;
                                  setLedgerViewer(null);
                                  if (v) {
                                    void openVoucherInStudio(v);
                                  } else if (targetVchId) {
                                    const tId = data.activeTenant?.id;
                                    if (tId) {
                                      fetch(`/api/accounting/vouchers?tenantId=${encodeURIComponent(tId)}&voucherId=${encodeURIComponent(targetVchId)}`, { cache: "no-store" })
                                        .then((r) => (r.ok ? r.json() : null))
                                        .then((j) => {
                                          if (j?.voucher) void openVoucherInStudio(j.voucher as Voucher);
                                        })
                                        .catch(() => {});
                                    }
                                  }
                                }}
                                className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-semibold text-[#4c3cce] hover:bg-indigo-100"
                              >
                                Alter →
                              </button>
                              {data.activeTenant?.id && targetVchId && row.status !== "CANCELLED" && (
                                <button
                                  type="button"
                                  disabled={ledgerViewerBusyId === targetVchId}
                                  onClick={async () => {
                                    const tId = data.activeTenant?.id;
                                    if (!tId) return;
                                    setLedgerViewerBusyId(targetVchId);
                                    setLedgerViewerActionMsg(null);
                                    try {
                                      const res = await cancelOrDeleteVoucher({
                                        tenantId: tId,
                                        voucherId: targetVchId,
                                        voucherNumber: row.voucherNo,
                                        action: "cancel" as VoucherRowAction,
                                      });
                                      if (res.ok) {
                                        setLedgerViewerActionMsg({ kind: "ok", text: res.message });
                                        setStatusBanner(res.message);
                                        setLedgerViewerTick((n) => n + 1);
                                        void reloadWorkspace();
                                      } else if (!res.aborted) {
                                        setLedgerViewerActionMsg({ kind: "err", text: res.error });
                                      }
                                    } finally {
                                      setLedgerViewerBusyId(null);
                                    }
                                  }}
                                  title="Cancel voucher (sets CANCELLED, keeps serial for GSTR-1 Table 13)"
                                  className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 hover:bg-amber-100 disabled:opacity-40"
                                >
                                  Cancel
                                </button>
                              )}
                              {data.activeTenant?.id && targetVchId && (
                                <button
                                  type="button"
                                  disabled={ledgerViewerBusyId === targetVchId}
                                  onClick={async () => {
                                    const tId = data.activeTenant?.id;
                                    if (!tId) return;
                                    setLedgerViewerBusyId(targetVchId);
                                    setLedgerViewerActionMsg(null);
                                    try {
                                      const res = await cancelOrDeleteVoucher({
                                        tenantId: tId,
                                        voucherId: targetVchId,
                                        voucherNumber: row.voucherNo,
                                        action: "delete" as VoucherRowAction,
                                      });
                                      if (res.ok) {
                                        setLedgerViewerActionMsg({ kind: "ok", text: res.message });
                                        setStatusBanner(res.message);
                                        setLedgerViewerTick((n) => n + 1);
                                        void reloadWorkspace();
                                      } else if (!res.aborted) {
                                        setLedgerViewerActionMsg({ kind: "err", text: res.error });
                                      }
                                    } finally {
                                      setLedgerViewerBusyId(null);
                                    }
                                  }}
                                  title="Permanently delete voucher (requires Delete permission)"
                                  className="rounded border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-800 hover:bg-rose-100 disabled:opacity-40"
                                >
                                  Del
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                )}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Tally Alt+G / SAP Command Palette Modal */}
      {showGatewaySearch && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Go To Command Palette"
          className="fixed inset-0 z-[90] flex items-start justify-center bg-slate-950/60 p-4 pt-20"
          onClick={() => setShowGatewaySearch(false)}
        >
          <div
            className="w-full max-w-lg rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden text-xs"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2 border-b border-slate-200 px-4 py-3">
              <Search className="h-4 w-4 text-[#4c3cce]" />
              <input
                autoFocus
                value={gatewayQuery}
                onChange={(e) => setGatewayQuery(e.target.value)}
                placeholder="Go To module, report, voucher or F11 setting (e.g. Sales, GSTR-9, Balance Sheet, Payroll, BOM)..."
                className="flex-1 bg-transparent text-sm text-slate-900 focus:outline-none"
              />
              <kbd className="rounded border border-slate-200 px-1.5 py-0.5 text-[10px] font-mono text-slate-400">
                ESC
              </kbd>
            </div>
            <div className="max-h-96 overflow-y-auto divide-y divide-slate-100">
              {/* Live PostgreSQL pg_trgm Fuzzy Search (Ledgers, Parties, Stock Items, Vouchers) + Same-Tenant Endorsement */}
              {gatewayQuery.trim().length >= 2 && (() => {
                const q = gatewayQuery.trim();
                const allAccs = data.workspace?.chartOfAccounts ?? [];
                const activeEnt = selectedEntityId && selectedEntityId !== "ALL" ? selectedEntityId : "";
                const localHits = allAccs
                  .map((a) => ({
                    a,
                    s: fuzzyScoreText(q, a.name, `${a.gl_code || ""} ${a.sub_group || ""} ${a.parent_group_name || ""} ${a.account_group || ""}`),
                  }))
                  .filter((x) => x.s > 0)
                  .sort((x, y) => y.s - x.s || x.a.name.localeCompare(y.a.name))
                  .slice(0, 8);
                const ledgers = fuzzyRes?.ledgers?.length
                  ? fuzzyRes.ledgers
                  : localHits.map(({ a, s }) => ({
                      id: a.id,
                      entity_id: a.entity_id,
                      company_code: a.entity_id ? entityMap.get(a.entity_id)?.company_code || null : null,
                      name: a.name,
                      gl_code: a.gl_code,
                      account_group: a.account_group,
                      sub_group: a.sub_group,
                      scorePct: Math.min(100, Math.round(s)),
                      inActiveEntity: !activeEnt || a.entity_id === activeEnt,
                    }));
                const parties = fuzzyRes?.parties ?? [];
                const items = fuzzyRes?.items ?? [];
                const vouchers = fuzzyRes?.vouchers ?? [];
                return (
                  <div className="divide-y divide-slate-100">
                    <div className="bg-slate-900 text-white px-4 py-1.5 text-[10px] font-semibold flex items-center justify-between">
                      <span>
                        pg_trgm Typo-Tolerant Search {fuzzyRes ? `• ${fuzzyRes.latencyMs}ms` : ""}
                        {fuzzyBusy ? " • Searching..." : ""}
                      </span>
                      <span className="text-slate-300">
                        <span className="text-emerald-300">● Active Co.</span> • <span className="text-slate-400">● Sibling (Click Endorse)</span> • <span className="text-rose-300">● Neg Stock</span>
                      </span>
                    </div>

                    {ledgers.length > 0 && (
                      <div className="bg-indigo-50/30">
                        <div className="px-4 py-1 text-[10px] font-bold uppercase tracking-wider text-[#4c3cce] flex items-center justify-between">
                          <span>Ledgers ({ledgers.length})</span>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveTab("financials");
                              setReportsViewMode("hub");
                              setDisplayReportId("all_ledgers");
                              setShowGatewaySearch(false);
                            }}
                            className="underline"
                          >
                            All Ledgers →
                          </button>
                        </div>
                        {ledgers.map((l) => {
                          const canEndorse = !l.inActiveEntity && Boolean(activeEnt);
                          const rowBusy = endorsingKey === `LEDGER:${l.id}`;
                          return (
                            <button
                              key={l.id}
                              type="button"
                              disabled={rowBusy}
                              onClick={() => {
                                if (canEndorse) {
                                  void handleEndorseMaster("LEDGER", l.id, l.name);
                                } else {
                                  setLedgerViewer({ kind: "LEDGER", name: l.name, accountId: l.id });
                                  setShowGatewaySearch(false);
                                  setGatewayQuery("");
                                }
                              }}
                              className="w-full px-4 py-2 text-left hover:bg-indigo-100/70 flex items-center justify-between gap-2 border-t border-indigo-100/50"
                            >
                              <div className="min-w-0">
                                <div className="font-bold text-slate-900 truncate flex items-center gap-1.5">
                                  <span className={`h-2 w-2 rounded-full shrink-0 ${l.inActiveEntity ? "bg-emerald-500" : "bg-slate-400"}`} />
                                  <span className="truncate">{l.name}</span>
                                </div>
                                <div className="text-[10px] text-slate-500 truncate pl-3.5">
                                  {l.sub_group || l.account_group}{l.gl_code ? ` • ${l.gl_code}` : ""} • {l.scorePct}% match
                                </div>
                              </div>
                              <span
                                className={`rounded border px-2 py-0.5 text-[10px] font-mono font-bold shrink-0 ${
                                  canEndorse
                                    ? "bg-slate-100 border-slate-300 text-slate-700"
                                    : "bg-emerald-50 border-emerald-200 text-emerald-800"
                                }`}
                              >
                                {rowBusy ? "Endorsing..." : canEndorse ? `${l.company_code || "Sibling"} • Endorse` : l.company_code || "ACTIVE"}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {items.length > 0 && (
                      <div className="bg-emerald-50/20">
                        <div className="px-4 py-1 text-[10px] font-bold uppercase tracking-wider text-emerald-800">
                          Stock Items ({items.length})
                        </div>
                        {items.map((it) => {
                          const canEndorse = !it.inActiveEntity && Boolean(activeEnt);
                          const effQty = it.inActiveEntity ? Number(it.qty || 0) : 0;
                          const badgeCls = !it.inActiveEntity || effQty === 0
                            ? "bg-slate-100 border-slate-300 text-slate-600"
                            : effQty < 0
                              ? "bg-rose-50 border-rose-300 text-rose-800"
                              : "bg-emerald-50 border-emerald-300 text-emerald-800";
                          const rowBusy = endorsingKey === `ITEM:${it.id}`;
                          return (
                            <button
                              key={it.id}
                              type="button"
                              disabled={rowBusy}
                              onClick={() => {
                                if (canEndorse) {
                                  void handleEndorseMaster("ITEM", it.id, it.name);
                                } else {
                                  setActiveTab("inventory");
                                  setShowGatewaySearch(false);
                                }
                              }}
                              className="w-full px-4 py-2 text-left hover:bg-emerald-50 flex items-center justify-between gap-2 border-t border-slate-100"
                            >
                              <div className="min-w-0">
                                <div className="font-bold text-slate-900 truncate">{it.name}</div>
                                <div className="text-[10px] text-slate-500 truncate">
                                  HSN: {it.hsn_code || "—"} • GST {Number(it.gst_rate || 0)}% • {it.scorePct}% match
                                </div>
                              </div>
                              <span className={`rounded border px-2 py-0.5 text-[10px] font-mono font-bold shrink-0 ${badgeCls}`}>
                                {rowBusy
                                  ? "Endorsing..."
                                  : canEndorse
                                    ? `0 ${it.unit || "PCS"} • Endorse (${it.company_code || "Grp"})`
                                    : `${effQty.toLocaleString("en-IN")} ${it.unit || "PCS"}`}
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {parties.length > 0 && (
                      <div className="bg-sky-50/20">
                        <div className="px-4 py-1 text-[10px] font-bold uppercase tracking-wider text-sky-800">
                          Parties ({parties.length})
                        </div>
                        {parties.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            onClick={() => {
                              openPartyLedgerViewer(p.name);
                              setShowGatewaySearch(false);
                              setGatewayQuery("");
                            }}
                            className="w-full px-4 py-2 text-left hover:bg-sky-50 flex items-center justify-between gap-2 border-t border-slate-100"
                          >
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900 truncate">{p.name}</div>
                              <div className="text-[10px] font-mono text-slate-500 truncate">
                                {p.gstin || "Unregistered"} • {p.party_type || "PARTY"} • {p.scorePct}% match
                              </div>
                            </div>
                            <span className="rounded bg-white border border-sky-200 px-2 py-0.5 text-[10px] font-mono text-sky-800 shrink-0">
                              {p.company_code || "PARTY"}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}

                    {vouchers.length > 0 && (
                      <div className="bg-amber-50/20">
                        <div className="px-4 py-1 text-[10px] font-bold uppercase tracking-wider text-amber-900">
                          Vouchers ({vouchers.length})
                        </div>
                        {vouchers.map((v) => (
                          <button
                            key={v.id}
                            type="button"
                            onClick={() => {
                              setRecentInspectModal({ voucherId: v.id, mode: "view" });
                              setShowGatewaySearch(false);
                            }}
                            className="w-full px-4 py-2 text-left hover:bg-amber-50 flex items-center justify-between gap-2 border-t border-slate-100"
                          >
                            <div className="min-w-0">
                              <div className="font-bold text-slate-900 truncate">
                                <span className="font-mono text-[#4c3cce]">{v.voucher_number}</span> • {v.party_name || v.voucher_type}
                              </div>
                              <div className="text-[10px] text-slate-500">
                                {v.voucher_type} • {formatDateDdMmYy(v.posting_date)} • {v.status} • {v.scorePct}% match
                              </div>
                            </div>
                            <span className="font-mono font-bold text-slate-900 shrink-0">
                              ₹{fmt(Number(v.total_amount || 0))}
                            </span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })()}
              {[
                {
                  label: "EXCEP • Unified Exceptions Hub (Docs, Negative Stock, Incomplete Masters, GST)",
                  group: "Exceptions Hub",
                  run: () => {
                    recordNavClick("special:exceptions_hub", "Unified Exceptions Hub", "gst");
                    setGstSubSection("reconciliation");
                    setActiveTab("gst");
                    if (typeof window !== "undefined") {
                      (window as unknown as { __erpPendingExceptionsTab?: string }).__erpPendingExceptionsTab = "UNIFIED";
                      window.dispatchEvent(new CustomEvent("erp:open-exceptions-hub"));
                    }
                  },
                },
                {
                  label: "DUP • Duplicate Transactions Exception Report (ML ≥90% Hard Block)",
                  group: "Exceptions Hub",
                  run: () => {
                    recordNavClick("special:duplicate_exceptions", "Duplicate Transactions (ML)", "gst");
                    setGstSubSection("reconciliation");
                    setActiveTab("gst");
                    if (typeof window !== "undefined") {
                      (window as unknown as { __erpPendingExceptionsTab?: string }).__erpPendingExceptionsTab = "DUPLICATES";
                      window.dispatchEvent(new CustomEvent("erp:open-exceptions-hub"));
                    }
                  },
                },
                { label: "EXCEP-RPT • Exception Reports (Display More Reports → Audit)", group: "Audit & Exceptions", run: () => { recordNavClick("financials:exceptions", "Exception Reports", "financials", "exceptions"); setActiveTab("financials"); setReportsViewMode("hub"); setDisplayReportId("exceptions"); } },
                { label: "ML-HUB • Master ML Workflow Orchestrator (GST / ITR / TDS / Audit / Payroll / Customs)", group: "AI & ML Hub", run: () => { recordNavClick("tab:ai", "AI Copilot & ML Hub", "ai"); setActiveTab("ai"); } },
                { label: "LEDGER • Open Fast All Ledgers (Same-GSTIN + Fuzzy + F1/F4)", group: "Quick Ledger", run: () => { setActiveTab("financials"); setReportsViewMode("hub"); setDisplayReportId("all_ledgers"); } },
                { label: "HOME • Reporting Home (All Ledgers, Stock, Negative Stock, Exceptions)", group: "Quick Reports", run: () => { setActiveTab("financials"); setReportsViewMode("hub"); setDisplayReportId("reports_home"); } },
                { label: "GST A+B+C • Liability (GSTR-1) / Credit (2A/2B) Auto-Map", group: "GST Ledgers", run: () => { setActiveTab("financials"); setReportsViewMode("hub"); setDisplayReportId("all_ledgers"); } },
                { label: "FB70 • Create Sales Invoice (F8)", group: "Core Voucher", run: () => openCreateInvoice("SALES") },
                { label: "FB60 • Create Purchase Bill / Import BOE (F9)", group: "Core Voucher", run: () => openCreateInvoice("PURCHASE") },
                { label: "FB50 • Journal Voucher Entry (F7)", group: "Core Voucher", run: () => openCreateInvoice("JOURNAL") },
                { label: "F-53 / F-28 • Cash & Bank Receipts / Payments (F5/F6)", group: "Core Books", run: () => setActiveTab("bank") },
                { label: "XD01 / XK01 • Parties Master (Customers & Vendors)", group: "Masters", run: () => setActiveTab("parties") },
                { label: "MM01 / MM60 • Items, SKU, HSN & Stock Valuation", group: "Masters", run: () => setActiveTab("inventory") },
                { label: "F.01 • Financials, Balance Sheet, P&L, Ratios & Edit Log", group: "Reports", run: () => setActiveTab("financials") },
                { label: "FB03 • All 15 Registers (Day Book / Purchase / Sales / JV / Pay / Rec / CN / DN)", group: "Registers", run: () => { setRegSubSection("all"); setActiveTab("registers"); } },
                { label: "MIRO • Purchase Register & BOE Imports", group: "Registers", run: () => { setRegSubSection("purchase"); setActiveTab("registers"); } },
                { label: "VF05 • Sales Register & E-Invoice", group: "Registers", run: () => { setRegSubSection("sales"); setActiveTab("registers"); } },
                { label: "FBL3N • Journal Register (GST / TDS / SA 240 Scrutiny)", group: "Registers", run: () => { setRegSubSection("journal"); setActiveTab("registers"); } },
                { label: "VF01 • Debit Note & Credit Note Registers", group: "Registers", run: () => { setRegSubSection("debit_note"); setActiveTab("registers"); } },
                { label: "ME21N / VA01 • Purchase Order & Sales Order Registers", group: "Orders (Optional)", run: () => { setRegSubSection("purchase_order"); setActiveTab("registers"); } },
                { label: "MI04 • Physical Stock Verification Entry (Alt+F7)", group: "Inventory Verification", run: () => { setRegSubSection("physical_stock"); setActiveTab("registers"); } },
                { label: "CK11N • Stock Analysis, Movement & Costing", group: "Stock & Cost", run: () => setActiveTab("stock_costing") },
                { label: "FS10N • Master Combined Ledger, Balance Sheet & P&L", group: "Reports", run: () => setActiveTab("master_ledger") },
                { label: "J1IG / GSTR • GST Compliances (R1/2B/3B Recon, E-Way, E-Inv)", group: "GST", run: () => setActiveTab("gst") },
                { label: "S_ALR • Income Tax, Form 3CD, Sec 32 WDV & TDS/TCS", group: "Income Tax", run: () => setActiveTab("statutory") },
                { label: "SE71 • Invoice Design, Header Logo & Signature Studio", group: "Invoice Format", run: () => setActiveTab("invoice_design") },
                { label: "Display More Reports Hub (33 Reports Tree — Alt+D)", group: "Reports Hub", run: () => { setReportsViewMode("hub"); setActiveTab("financials"); } },
                { label: "KP06 / KSB1 • Budgets & Cost Center Classes (Toggle-Gated)", group: "Cost & Budget", run: () => { setReportsViewMode("budgets"); setActiveTab("financials"); } },
                { label: "OB52 • Companies, Profile History & F11 Toggles", group: isMainUser ? "Setup (Main User)" : "Setup (Read-Only)", run: () => { setEntitiesSubTab("features"); setActiveTab("entities"); } },
                { label: "OX02 • Multi-State GSTIN & PAN/CIN Registrations Master", group: isMainUser ? "Companies & F11" : "Companies (Read-Only)", run: () => { setEntitiesSubTab("group"); setActiveTab("entities"); } },
                ...(isMainUser
                  ? [
                      { label: "Add Subsidiary / Holding / Branch from XML Auto-Create", group: "Companies & F11 (Main User)", run: () => { setEntitiesSubTab("imports"); setActiveTab("entities"); } },
                    ]
                  : []),
                { label: "PA30 / PC00 • Employees, Attendance, Payroll & EPFO ECR / ESIC", group: "Opt-In Module", run: () => setActiveTab("payroll") },
                { label: "CS01 / CO01 • BOM, Job Work (ITC-04), Manufacturing & Costing", group: "Opt-In Module", run: () => setActiveTab("manufacturing") },
                { label: "J1IN • TDS / FVU 26Q / 24Q / 27Q & Challan 281", group: "Opt-In Module", run: () => setActiveTab("statutory") },
                { label: "FIN • Schedule III BS Finalization Studio (/finalization)", group: "Finalization", run: () => { window.open("/finalization", "_blank", "noopener,noreferrer"); } },
                { label: "ACAD • Video Tutorial Academy (10 Modules, Sample Data)", group: "Training", run: () => { window.open("/guide", "_blank", "noopener,noreferrer"); } },
                { label: "SU01 • Developer Portal & Audit", group: "System", run: () => setActiveTab("developer") },
              ]
                .filter(
                  (c) =>
                    !gatewayQuery.trim() ||
                    c.label.toLowerCase().includes(gatewayQuery.toLowerCase()) ||
                    c.group.toLowerCase().includes(gatewayQuery.toLowerCase())
                )
                .map((c) => (
                  <button
                    key={c.label}
                    type="button"
                    onClick={() => {
                      c.run();
                      setShowGatewaySearch(false);
                    }}
                    className="w-full px-4 py-2.5 text-left hover:bg-indigo-50 flex items-center justify-between"
                  >
                    <span className="font-semibold text-slate-900">{c.label}</span>
                    <span className="rounded bg-slate-100 px-2 py-0.5 text-[10px] font-medium text-slate-600">
                      {c.group}
                    </span>
                  </button>
                ))}
            </div>
          </div>
        </div>
      )}

      {showQuickBankModal && (
        <QuickBankEntryModal
          open={showQuickBankModal}
          onClose={() => { setShowQuickBankModal(false); setBankEntryPreset(null); }}
          tenantId={data.activeTenant.id}
          entities={entities}
          defaultEntityId={selectedEntityId}
          accounts={data.workspace?.chartOfAccounts ?? []}
          preset={bankEntryPreset}
          onSaved={(msg) => {
            setStatusBanner(msg);
            setWorkspaceRefreshSeq((s) => s + 1);
          }}
          onReload={reloadWorkspace}
        />
      )}

      {showSubCoRecoModal && (
        <InterCompanyRecoModal
          open={showSubCoRecoModal}
          onClose={() => setShowSubCoRecoModal(false)}
          tenantId={data.activeTenant.id}
          onPassEntry={(opts) => {
            setAlteringVoucher(null);
            setVoucherEntityId(opts.entityId);
            if (opts.ledgerId) setDebitAccountId(opts.ledgerId);
            if (opts.ledgerName) setPartyName(opts.ledgerName);
            if (opts.narration) setNarration(opts.narration);
            setVoucherType(opts.voucherType);
            setActiveTab("vouchers");
          }}
        />
      )}

      <PeriodPickerModal
        open={showPeriodModal}
        currentFrom={ledgerViewer && ledgerFilterFrom ? ledgerFilterFrom : reportFromDate}
        currentTo={ledgerViewer && ledgerFilterTo ? ledgerFilterTo : reportToDate}
        currentAllDates={periodAllDatesSignal}
        allowAllDates={true}
        onClose={() => setShowPeriodModal(false)}
        onApply={({ from, to, allDates }) => {
          if (allDates) {
            setPeriodAllDatesSignal(true);
            setLedgerFilterFrom("");
            setLedgerFilterTo("");
            setPeriodApplySeq((n) => n + 1);
            setStatusBanner("Period set to All Dates (From Start).");
            return;
          }
          setPeriodAllDatesSignal(false);
          setReportFromDate(from);
          setReportToDate(to);
          if (ledgerViewer) {
            setLedgerFilterFrom(from);
            setLedgerFilterTo(to);
          }
          setPeriodApplySeq((n) => n + 1);
          setStatusBanner(`Period applied: ${formatDateDdMmYy(from)} → ${formatDateDdMmYy(to)} (Full end-to-end entries loaded).`);
          if (activeTab === "financials" || activeTab === "registers" || activeTab === "stock_costing" || activeTab === "dashboard") {
            void reloadWorkspace(data.activeTenant?.id, selectedEntityId, from, to);
          }
        }}
      />

      {/* Global Floating Entry-Saved Confirmation Card (visible even when scrolled down!) */}
      {statusBanner && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-[120] w-[92vw] max-w-lg rounded-2xl border-2 border-emerald-500 bg-emerald-600 text-white shadow-2xl px-4 py-3 flex items-center justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <CheckCircle2 className="h-5 w-5 text-emerald-100 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <div className="text-xs font-extrabold tracking-wide uppercase text-emerald-100">
                {/saved|posted|created|updated|altered|entry|voucher|recorded|imported|archived/i.test(statusBanner)
                  ? "Your entry has been saved successfully ✓"
                  : "✓ Done!"}
              </div>
              <div className="text-xs font-semibold leading-snug break-words">
                {statusBanner}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setStatusBanner(null)}
            className="shrink-0 rounded-lg bg-white/20 hover:bg-white/30 px-3 py-1.5 text-[11px] font-bold"
          >
            OK
          </button>
        </div>
      )}

      {/* Global Floating Error Banner (never hidden behind E-Way / Alter / Recon modals!) */}
      {errorBanner && (() => {
        const parsed = parseApiFieldErrors(errorBanner);
        return (
        <div
          role="alert"
          aria-live="assertive"
          className="fixed top-4 left-1/2 -translate-x-1/2 z-[140] w-[92vw] max-w-xl rounded-2xl border-2 border-rose-400 bg-rose-700 text-white shadow-2xl px-4 py-3 flex items-start justify-between gap-3"
        >
          <div className="flex items-start gap-2.5 min-w-0">
            <AlertTriangle className="h-5 w-5 text-rose-100 shrink-0 mt-0.5" />
            <div className="min-w-0 space-y-1">
              <div className="text-xs font-extrabold tracking-wide uppercase text-rose-100">
                Unsuccessful — Reason &amp; How to Fix
              </div>
              <div className="text-xs font-semibold leading-snug break-words">
                {parsed.message}
              </div>
              {parsed.fieldList.length > 0 && (
                <div className="flex flex-wrap gap-1 pt-0.5">
                  {parsed.fieldList.slice(0, 5).map((f) => (
                    <span
                      key={f}
                      className="rounded bg-white/20 border border-rose-200/50 px-1.5 py-0.5 font-mono text-[10px] font-bold"
                    >
                      Field: {f}
                    </span>
                  ))}
                </div>
              )}
              {parsed.fixHint && (
                <div className="text-[10.5px] text-rose-100/95">
                  Fix: {parsed.fixHint}
                </div>
              )}
            </div>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="shrink-0 rounded-lg bg-white/20 hover:bg-white/30 px-3 py-1.5 text-[11px] font-bold"
          >
            Close
          </button>
        </div>
        );
      })()}

      {ledgerDocModal && data.activeTenant && (
        <MasterDocumentsModal
          tenantId={data.activeTenant.id}
          entityId={currentVoucherEntity?.id ?? null}
          masterKind={ledgerDocModal.kind}
          masterId={ledgerDocModal.id}
          masterName={ledgerDocModal.name}
          onClose={() => setLedgerDocModal(null)}
          onStatus={(msg) => setStatusBanner(msg)}
          onError={(msg) => setErrorBanner(msg)}
        />
      )}

      {recentInspectModal && data.activeTenant && (
        <VoucherAlterationModal
          tenantId={data.activeTenant.id}
          voucherId={recentInspectModal.voucherId}
          initialMode={recentInspectModal.mode}
          onClose={() => setRecentInspectModal(null)}
          onMutated={(msg) => {
            setStatusBanner(msg);
            void reloadWorkspace();
          }}
          onOpenInStudio={(vid) => {
            setRecentInspectModal(null);
            openVoucherByIdInStudio(vid);
          }}
        />
      )}

      {activeTab !== "ai" && (
        <SmartErpChatbot
          mode="floating"
          tenantId={data.activeTenant.id}
          tenantName={
            selectedEntityId === "ALL"
              ? "Group"
              : (entityMap.get(selectedEntityId)?.name ?? data.activeTenant.name)
          }
          entityId={selectedEntityId}
          entityLabel={
            selectedEntityId === "ALL"
              ? `${data.activeTenant.name} — All ${entities.length} Entities`
              : (entityMap.get(selectedEntityId)?.name ?? data.activeTenant.name)
          }
          onNavigateTab={(t) => setActiveTab(t as TabId)}
        />
      )}
    </div>
  );
}
