"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { DocumentAuditPanel } from "@/components/DocumentAuditPanel";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Boxes,
  ChevronRight,
  Download,
  FileBarChart2,
  History,
  Home,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  TrendingDown,
  X,
} from "lucide-react";
import { downloadLedgerStatementPdf } from "@/lib/ledger-pdf";
import { cancelOrDeleteVoucher, type VoucherRowAction } from "@/lib/voucher-actions";
import { csvSafeCell } from "@/lib/csv-safe";
import { formatDateDdMmYy } from "@/lib/date-format";
import type { FifoDischargeSummary } from "@/lib/fifo-payment-discharge";

export type QuickReportMode =
  | "reports_home"
  | "all_ledgers"
  | "stock_summary_fast"
  | "negative_stock"
  | "exceptions_fast";

interface HomeStats {
  ledgers: { totalCount: number; cashBankCount: number; negCashBankCount: number };
  stock: { totalItems: number; inStockItems: number; negativeItems: number; zeroItems: number; avgValuation: number };
  vouchers: { totalAllTime: number; postedInPeriod: number };
  exceptions: {
    negativeStock: number;
    negativeLedgers: number;
    missingEway: number;
    missingGstin: number;
    missingSupplierInv: number;
    uncertainGst: number;
    docNotLinked?: number;
    optional: number;
    cancelled: number;
    postDated: number;
    draft: number;
    totalAlerts: number;
  };
}

interface LedgerMember {
  id: string;
  name: string;
  entityCode: string;
  entityName: string;
  parentGroupName: string;
  openingNet: number;
  periodDr: number;
  periodCr: number;
  closingNet: number;
  voucherCount: number;
}

interface LedgerRow {
  id: string;
  glCode: string;
  name: string;
  accountGroup: string;
  subGroup: string;
  parentGroupName: string;
  isBankAccount: boolean;
  entityId?: string;
  entityCode: string;
  entityName?: string;
  entityRole?: string;
  parentEntityName?: string;
  entityCodes?: string[];
  gstin?: string;
  gstinProtectedCollision?: boolean;
  gstinCollisionLabel?: string;
  isUnifiedGstin?: boolean;
  mergedCount?: number;
  aliasNames?: string[];
  members?: LedgerMember[];
  openingNet: number;
  openingDr: number;
  openingCr: number;
  periodDr: number;
  periodCr: number;
  closingNet: number;
  closingDr: number;
  closingCr: number;
  voucherCount: number;
  allTimeVoucherCount?: number;
  lastTxnDate?: string;
}

interface LedgerStmtRow {
  lineId: string;
  voucherId: string;
  postingDate: string;
  voucherNumber: string;
  voucherType: string;
  partyName: string;
  partyGstin?: string;
  gstReconStatus?: string;
  entityCode?: string;
  particulars?: string;
  narration: string;
  currencyCode?: string;
  exchangeRate?: number;
  forexAmount?: number;
  forexDerived?: boolean;
  forexDebit?: number;
  forexCredit?: number;
  runningForexBalance?: number;
  debit: number;
  credit: number;
  runningBalance: number;
  splitLines?: Array<{ accountName: string; debit: number; credit: number }>;
}

interface LedgerCurrencySummary {
  currencyCode: string;
  openingForex: number;
  periodFxDr: number;
  periodFxCr: number;
  closingForex: number;
  allTimeFxCount: number;
  fxCount: number;
  avgRate: number;
}

interface LedgerMonthSummaryRow {
  monthKey: string;
  monthLabel: string;
  openingNet: number;
  debit: number;
  credit: number;
  closingNet: number;
  fxOpeningNet?: number;
  fxDebit?: number;
  fxCredit?: number;
  fxClosingNet?: number;
  voucherCount: number;
}

interface LedgerPickerItem {
  id: string;
  name: string;
  glCode: string;
  groupName: string;
  entityCode: string;
  gstin: string;
}

interface StockRow {
  id: string;
  sku: string;
  name: string;
  hsnCode: string;
  gstRate: number;
  unit: string;
  stockGroupName: string;
  entityCode: string;
  qtyOnHand: number;
  avgCost: number;
  lastRate: number;
  effectiveRate: number;
  estValue: number;
  valueBasis: "AVG_COST" | "LAST_RATE" | "NO_RATE";
  reorderLevel: number;
  isNegative: boolean;
}

interface ExcStockDetail {
  groupKey?: string;
  groupPositiveQty?: number;
  groupNegativeQty?: number;
  groupNetQty?: number;
  hsnCode?: string;
  categoryName: string;
  stockGroupName: string;
  mainQty: number;
  unit: string;
  altQty: number | null;
  altUnit: string;
  avgSellingPrice: number;
  lastSellingPrice: number;
  avgCost: number;
  lastPurchaseCost: number;
  lastSellDate: string;
  lastPurDate: string;
}

interface ExcRow {
  id: string;
  kind: "VOUCHER" | "ITEM" | "LEDGER" | "PARTY" | "PARTY_GROUP";
  title: string;
  subText: string;
  entityCode: string;
  date: string;
  metric: string;
  amount: number;
  stockDetail?: ExcStockDetail;
}

const EXCEPTION_META: Array<{ key: string; group: "DOC" | "MASTER" | "TXN" | "STOCK" | "GST" | "TDS" | "ITAX"; label: string; desc: string; tone: "rose" | "amber" | "slate" }> = [
  // 1. Documentation Exceptions
  { key: "doc_not_linked", group: "DOC", label: "Document Not Linked", desc: "Purchase / Exp / CN / DN / JV missing attachment", tone: "rose" },
  { key: "msme_not_linked", group: "DOC", label: "MSME Not Linked", desc: "Indian vendors without Udyam / 43B(h) status", tone: "amber" },
  // 2. Master Exceptions
  { key: "invalid_gstin_format", group: "MASTER", label: "Invalid GSTIN / PAN-in-GSTIN", desc: "Bad checksum, 14-char typo, or PAN in GSTIN field", tone: "rose" },
  { key: "legacy_gst_ledgers", group: "MASTER", label: "Legacy GST Ledgers", desc: "Non-standard GST ledger names w/ posted lines", tone: "amber" },
  { key: "missing_hsn", group: "MASTER", label: "Missing HSN on Tax Item", desc: "GST rate > 0, blank HSN", tone: "amber" },
  { key: "negative_ledgers", group: "MASTER", label: "Negative Cash / Bank", desc: "Credit cash or bank balance", tone: "rose" },
  // 3. Transaction Exceptions
  { key: "dup_same_fy_serial", group: "TXN", label: "Same-FY Duplicate Serial#", desc: "SALES / CN / DN reused within same FY", tone: "rose" },
  { key: "duplicate_supplier_inv", group: "TXN", label: "Duplicate Supplier Inv#", desc: "Same party + invoice/BOE no. > 1", tone: "rose" },
  { key: "missing_supplier_inv", group: "TXN", label: "Missing Supplier Inv#", desc: "Purchase bills without ref no.", tone: "amber" },
  { key: "optional", group: "TXN", label: "Optional Vouchers", desc: "Not in financial totals", tone: "slate" },
  { key: "cancelled", group: "TXN", label: "Cancelled Vouchers", desc: "Voided entries", tone: "slate" },
  { key: "post_dated", group: "TXN", label: "Post-Dated Vouchers", desc: "Date after today", tone: "slate" },
  { key: "draft", group: "TXN", label: "Draft Vouchers", desc: "Unposted drafts", tone: "slate" },
  // 4. Negative Stock
  { key: "negative_stock", group: "STOCK", label: "Negative Stock", desc: "Inventory items with closing qty < 0", tone: "rose" },
  // 5. GST Compliance Mismatch
  { key: "overdue_180_fifo", group: "GST", label: "180d Overdue (Sec 16(2) FIFO)", desc: "PAN-level FIFO unpaid purchases >180d & Rule 37 ITC risk", tone: "rose" },
  { key: "gst_tax_mismatch", group: "GST", label: "GST Tax Split Mismatch", desc: "gst_amount ≠ CGST+SGST+IGST+Cess (>₹1)", tone: "rose" },
  { key: "missing_eway", group: "GST", label: "Missing e-Way Bill", desc: "Sales/Purchase ≥ ₹50,000", tone: "amber" },
  { key: "missing_gstin", group: "GST", label: "Missing Party GSTIN", desc: "Taxable GST bills without GSTIN", tone: "amber" },
  { key: "uncertain_gst", group: "GST", label: "Uncertain GST Recon", desc: "Needs GSTR-1 / 2B review", tone: "amber" },
  // 6. TDS Compliance Mismatch
  { key: "tds_missing_pan", group: "TDS", label: "TDS w/o PAN (Sec 206AA)", desc: "20% higher TDS risk — PAN missing", tone: "rose" },
  { key: "tds_high_val_review", group: "TDS", label: "Expense ≥ ₹30k No TDS", desc: "Check Sec 194C / 194J / 194I applicability", tone: "amber" },
  // 7. Income Tax Compliance Mismatch
  { key: "itax_cash_over_10k", group: "ITAX", label: "Cash > ₹10k (Sec 40A(3))", desc: "Disallowance risk on cash payments", tone: "rose" },
  { key: "itax_msme_45d_review", group: "ITAX", label: "MSME >45d (Sec 43B(h))", desc: "Micro/Small bills past 45 days", tone: "amber" },
];

const EXCEPTION_GROUPS: Array<{ id: "DOC" | "MASTER" | "TXN" | "STOCK" | "GST" | "TDS" | "ITAX"; title: string; subtitle: string; badgeClass: string }> = [
  { id: "DOC", title: "1. Documentation Exceptions", subtitle: "Missing supporting attachments & MSME vendor declarations", badgeClass: "bg-indigo-100 text-indigo-800 border-indigo-200" },
  { id: "MASTER", title: "2. Master Incorrect Exceptions", subtitle: "Invalid GSTIN / PAN-in-GSTIN, legacy GST ledgers, missing HSN & negative cash/bank", badgeClass: "bg-amber-100 text-amber-900 border-amber-200" },
  { id: "TXN", title: "3. Transaction Incorrect Exceptions", subtitle: "Same-FY duplicate serials, duplicate bills, missing ref# & status review", badgeClass: "bg-rose-100 text-rose-800 border-rose-200" },
  { id: "STOCK", title: "4. Negative Stock Exceptions", subtitle: "Items where closing stock balance went below zero", badgeClass: "bg-rose-100 text-rose-900 border-rose-300" },
  { id: "GST", title: "5. GST Compliance Mismatch", subtitle: "Sec 16(2) / Rule 37 180d FIFO, tax split mismatch, EWB, GSTIN & 2B recon", badgeClass: "bg-purple-100 text-purple-900 border-purple-200" },
  { id: "TDS", title: "6. TDS Compliance Mismatch", subtitle: "Sec 206AA missing PAN & high-value expense review (194C/J/I)", badgeClass: "bg-cyan-100 text-cyan-900 border-cyan-200" },
  { id: "ITAX", title: "7. Income Tax Compliance Mismatch", subtitle: "Sec 40A(3) cash payments > ₹10,000 & Sec 43B(h) Micro/Small > 45 days", badgeClass: "bg-emerald-100 text-emerald-900 border-emerald-200" },
];

const QUICK_LAUNCH_FULL_REPORTS = [
  { id: "trial_balance", label: "Trial Balance", group: "Core" },
  { id: "day_book", label: "Day Book", group: "Core" },
  { id: "outstandings", label: "Outstandings (Recv / Pay)", group: "Core" },
  { id: "reg_sales", label: "Sales Register", group: "Register" },
  { id: "reg_purchase", label: "Purchase Register", group: "Register" },
  { id: "reg_payment", label: "Payment Register", group: "Register" },
  { id: "reg_receipt", label: "Receipt Register", group: "Register" },
  { id: "stock_query", label: "Stock Query 360°", group: "Inventory" },
  { id: "gstr1", label: "GSTR-1 (4A–13)", group: "GST" },
  { id: "gstr3b", label: "GSTR-3B & ITC", group: "GST" },
  { id: "msme_annexure", label: "MSME Form 1 (45d)", group: "MSME" },
  { id: "data_analysis", label: "Data Analysis (15 Checks)", group: "Audit" },
];

function fmtInr(n: number | undefined | null): string {
  return Math.abs(Number(n || 0)).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function currencySymbol(code?: string | null): string {
  const c = (code || "INR").toUpperCase();
  if (c === "INR") return "₹";
  if (c === "USD") return "$";
  if (c === "EUR") return "€";
  if (c === "GBP") return "£";
  if (c === "CNY" || c === "JPY" || c === "RMB") return "¥";
  return `${c} `;
}

function fmtMoney(n: number | undefined | null, code?: string | null): string {
  const c = (code || "INR").toUpperCase();
  return Math.abs(Number(n || 0)).toLocaleString(c === "INR" ? "en-IN" : "en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function fmtCurSigned(n: number | undefined | null, code?: string | null): string {
  const v = Number(n || 0);
  const c = (code || "INR").toUpperCase();
  const sym = currencySymbol(c);
  if (Math.abs(v) < 0.005) return `${sym}0.00`;
  return `${sym}${fmtMoney(v, c)} ${v >= 0 ? "Dr" : "Cr"}`;
}

function fmtCount(n: number | undefined | null): string {
  return Number(n || 0).toLocaleString("en-IN");
}

function useDebounced<T>(val: T, delay = 250): T {
  const [deb, setDeb] = useState(val);
  useEffect(() => {
    const t = setTimeout(() => setDeb(val), delay);
    return () => clearTimeout(t);
  }, [val, delay]);
  return deb;
}

export function QuickReportsHome({
  mode,
  tenantId,
  entityScopeIds,
  fromDate,
  toDate,
  includeOptional,
  onChangeMode,
  onChangePeriod,
  onOpenPeriodPicker,
  periodApplySeq,
  periodAllDatesSignal,
  onOpenLegacyReport,
  onOpenVoucher,
  onOpenStockQuery,
  onMakeEntryFromLedger,
  onOpenSubCoReco,
  onVoucherChanged,
}: {
  mode: QuickReportMode;
  tenantId: string;
  entityScopeIds: string[];
  fromDate: string;
  toDate: string;
  includeOptional: boolean;
  onChangeMode: (next: QuickReportMode) => void;
  onChangePeriod?: (from: string, to: string, allDates?: boolean) => void;
  onOpenPeriodPicker?: () => void;
  periodApplySeq?: number;
  periodAllDatesSignal?: boolean;
  onOpenLegacyReport: (reportId: string) => void;
  onOpenVoucher: (voucherId: string, mode?: "view" | "alter") => void;
  onOpenStockQuery: (itemId: string, itemName: string) => void;
  onMakeEntryFromLedger?: (opts: { voucherType: string; entityId?: string; entityCode?: string; ledgerId?: string; ledgerName?: string; narration?: string }) => void;
  onOpenSubCoReco?: () => void;
  onVoucherChanged?: (msg: string) => void;
}) {
  const entityParam = entityScopeIds.length > 0 ? entityScopeIds.join(",") : "";

  const [homeStats, setHomeStats] = useState<HomeStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadMs, setLoadMs] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const [vchBusyId, setVchBusyId] = useState<string | null>(null);
  const [vchModalMsg, setVchModalMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const handleRowVoucherAction = useCallback(
    async (action: VoucherRowAction, voucherId: string, voucherNumber?: string) => {
      if (!tenantId || !voucherId || vchBusyId) return;
      setVchBusyId(voucherId);
      setVchModalMsg(null);
      setError(null);
      try {
        const res = await cancelOrDeleteVoucher({ tenantId, voucherId, voucherNumber, action });
        if (res.ok) {
          setVchModalMsg({ kind: "ok", text: res.message });
          setRefreshTick((n) => n + 1);
          onVoucherChanged?.(res.message);
        } else if (!res.aborted) {
          setVchModalMsg({ kind: "err", text: res.error });
          setError(res.error);
        }
      } finally {
        setVchBusyId(null);
      }
    },
    [tenantId, vchBusyId, onVoucherChanged]
  );

  // All Ledgers state
  const [ledSearch, setLedSearch] = useState("");
  const debLedSearch = useDebounced(ledSearch);
  const [ledGroupFilter, setLedGroupFilter] = useState("ALL");
  const [ledParentGroup, setLedParentGroup] = useState("ALL");
  const [ledNonZeroOnly, setLedNonZeroOnly] = useState(false);
  const [ledGroupByGstin, setLedGroupByGstin] = useState(true);
  const [ledSort, setLedSort] = useState("name_asc");
  const [ledPage, setLedPage] = useState(1);
  const [ledPageSize, setLedPageSize] = useState(50);
  const [ledFocusIdx, setLedFocusIdx] = useState(0);
  const [stmtPageSize, setStmtPageSize] = useState(250000);
  const [stmtAllDates, setStmtAllDates] = useState(false);
  const lastPeriodSeqRef = useRef<number | undefined>(periodApplySeq);
  const modeHistoryRef = useRef<QuickReportMode[]>([mode]);
  useEffect(() => {
    const h = modeHistoryRef.current;
    if (h[h.length - 1] !== mode) {
      modeHistoryRef.current = [...h, mode].slice(-12);
    }
  }, [mode]);
  useEffect(() => {
    if (periodApplySeq === undefined || periodApplySeq === lastPeriodSeqRef.current) return;
    lastPeriodSeqRef.current = periodApplySeq;
    queueMicrotask(() => {
      setStmtLocalFrom(null);
      setStmtLocalTo(null);
      setStmtAllDates(Boolean(periodAllDatesSignal));
      setStmtPage(1);
    });
  }, [periodApplySeq, periodAllDatesSignal]);
  const [stmtFxOnly, setStmtFxOnly] = useState(false);
  const [stmtCurrencyMode, setStmtCurrencyMode] = useState<"INR" | "FOREX" | "BOTH">("INR");
  const [stmtCurrencyFilter, setStmtCurrencyFilter] = useState<string>("ALL");
  // Alt+H Ledger History Modal state (Party-Wise, Voucher-Wise, Master Audit)
  const [histTarget, setHistTarget] = useState<{ ids: string; name: string; entityName?: string; groupName?: string } | null>(null);
  const [histTab, setHistTab] = useState<"party" | "voucher" | "audit">("party");
  const [histSearch, setHistSearch] = useState("");
  const debHistSearch = useDebounced(histSearch, 200);
  const [histPage, setHistPage] = useState(1);
  const [histPageSize, setHistPageSize] = useState(50);
  const [histLoading, setHistLoading] = useState(false);
  const [histData, setHistData] = useState<{
    ledger: { id: string; name: string; parentGroupName: string; entityCode: string; entityName: string; entityRole: string; parentEntityName: string };
    summary: { firstDate: string; lastDate: string; totalVouchers: number; postedVouchers: number; cancelledVouchers: number; optionalVouchers: number; uniqueParties: number; totalDr: number; totalCr: number };
    partyTotalCount: number;
    parties: Array<{ partyName: string; partyGstin: string; voucherCount: number; firstDate: string; lastDate: string; totalDr: number; totalCr: number; netDrCr: number }>;
    voucherTotalCount: number;
    vouchers: Array<{ voucherId: string; postingDate: string; voucherNumber: string; voucherType: string; status: string; partyName: string; partyGstin: string; entityCode: string; entityName: string; currencyCode?: string; exchangeRate?: number; forexAmount?: number; debit: number; credit: number; narration: string }>;
  } | null>(null);
  const [histAuditEntries, setHistAuditEntries] = useState<Array<{ id?: string; timestamp?: string; actorEmail?: string; action?: string; summary?: string; before?: Record<string, unknown>; after?: Record<string, unknown> }>>([]);
  const [histAuditLoading, setHistAuditLoading] = useState(false);
  const [ledData, setLedData] = useState<{
    totalCount: number;
    summary: {
      matchedCount: number;
      rawLedgerCount?: number;
      unifiedGstinGroups?: number;
      protectedCollisionCount?: number;
      totalPeriodDr: number;
      totalPeriodCr: number;
      totalClosingDr: number;
      totalClosingCr: number;
    };
    groups: Array<{ name: string; count: number }>;
    rows: LedgerRow[];
  } | null>(null);
  const [unifiedBreakdownRow, setUnifiedBreakdownRow] = useState<LedgerRow | null>(null);
  const [gstAbcOpen, setGstAbcOpen] = useState(false);
  const [gstAbcLoading, setGstAbcLoading] = useState(false);
  const [gstAbcBusy, setGstAbcBusy] = useState(false);
  const [gstAbcData, setGstAbcData] = useState<{
    summary: { totalGstLedgers: number; highConfidence: number; ambiguousDirection: number; alreadyStandard: number; needsRename: number };
    autoSelectTest: { expectedCanonical: string; score: number; matched: { id: string; name: string; entityCode: string } | null } | null;
    rows: Array<{
      id: string;
      entityCode: string;
      currentName: string;
      tallyOriginalName: string;
      subGroup: string;
      bucketA: string | null;
      headB: string | null;
      rateC: string;
      canonicalName: string;
      ambiguousDirection: boolean;
      confidence: string;
      alreadyStandard: boolean;
    }>;
  } | null>(null);
  const [gstTestPurpose, setGstTestPurpose] = useState<"GSTR1" | "GSTR2B" | "GSTR2A" | "IMPORT">("GSTR1");
  const [gstTestHead, setGstTestHead] = useState<"CGST" | "SGST" | "IGST" | "CESS">("CGST");
  const [gstTestRate, setGstTestRate] = useState("9");
  const [gstIncludeAmbig, setGstIncludeAmbig] = useState(false);
  const [gstAbcMsg, setGstAbcMsg] = useState<string | null>(null);

  // Inline Ledger Statement drawer (TallyPrime-inspired F1 Detailed, F4 Switcher, inline period & bottom totals)
  const [stmtLedgerId, setStmtLedgerId] = useState<string | null>(null);
  const [stmtPage, setStmtPage] = useState(1);
  const [stmtLoading, setStmtLoading] = useState(false);
  const [stmtDetailed, setStmtDetailed] = useState(false);
  const [stmtShowNarration, setStmtShowNarration] = useState(false);
  const [stmtShowRunning, setStmtShowRunning] = useState(true);
  const [stmtViewTab, setStmtViewTab] = useState<"vouchers" | "months">("vouchers");
  const [stmtVType, setStmtVType] = useState("ALL");
  const [stmtGstinFilter, setStmtGstinFilter] = useState("ALL");
  const [stmtSearch, setStmtSearch] = useState("");
  const debStmtSearch = useDebounced(stmtSearch, 250);
  const [stmtRowIdx, setStmtRowIdx] = useState(0);
  const [stmtLocalFrom, setStmtLocalFrom] = useState<string | null>(null);
  const [stmtLocalTo, setStmtLocalTo] = useState<string | null>(null);
  const stmtFrom = stmtLocalFrom ?? fromDate;
  const stmtTo = stmtLocalTo ?? toDate;
  const [f4Open, setF4Open] = useState(false);
  const [f4Search, setF4Search] = useState("");
  const debF4Search = useDebounced(f4Search, 180);
  const [f4Items, setF4Items] = useState<LedgerPickerItem[]>([]);
  const [f4Total, setF4Total] = useState(0);
  const [f4Idx, setF4Idx] = useState(0);
  const [f4Loading, setF4Loading] = useState(false);
  const [stmtData, setStmtData] = useState<{
    isCombined?: boolean;
    currencyFilter?: string;
    currencyMode?: "INR" | "FOREX" | "BOTH";
    availableCurrencies?: string[];
    currencySummary?: LedgerCurrencySummary[];
    activeFxSummary?: LedgerCurrencySummary | null;
    period?: { from: string; to: string };
    availableRange?: { minDate: string; maxDate: string; totalCount: number } | null;
    ledger: { id: string; name: string; glCode: string; gstin?: string; parentGroupName: string; entityId?: string; entityCode: string; entityName?: string };
    summary: { openingNet: number; periodDr: number; periodCr: number; closingNet: number; fxLineCount?: number };
    voucherTypeCounts?: Record<string, number>;
    allTypesCount?: number;
    gstinFilter?: string;
    availableGstins?: Array<{ gstin: string; count: number; debit: number; credit: number }>;
    unregGstinCount?: number;
    allGstinsCount?: number;
    monthlySummary?: LedgerMonthSummaryRow[];
    totalCount: number;
    rows: LedgerStmtRow[];
  } | null>(null);

  // Stock Summary / Negative Stock state
  const [stkSearch, setStkSearch] = useState("");
  const debStkSearch = useDebounced(stkSearch);
  const [stkGroup, setStkGroup] = useState("ALL");
  const [stkHideZero, setStkHideZero] = useState(false);
  const [stkSortAll, setStkSortAll] = useState("name_asc");
  const [stkSortNeg, setStkSortNeg] = useState("qty_asc");
  const stkSort = mode === "negative_stock" ? stkSortNeg : stkSortAll;
  const setStkSort = (v: string) => {
    if (mode === "negative_stock") setStkSortNeg(v);
    else setStkSortAll(v);
  };
  const [stkPage, setStkPage] = useState(1);
  const [stkData, setStkData] = useState<{
    totalCount: number;
    summary: { totalItems: number; positiveItems: number; negativeItems: number; zeroItems: number; totalQty: number; negativeQty: number; avgValuation: number };
    stockGroups: Array<{ name: string; count: number; negativeCount: number }>;
    rows: StockRow[];
  } | null>(null);

  // Exceptions state
  const [excCounts, setExcCounts] = useState<Record<string, number> | null>(null);
  const [excTotalAlerts, setExcTotalAlerts] = useState(0);
  const [excOverdue180Meta, setExcOverdue180Meta] = useState<{ totalOverdueAmount: number; totalItcAtRisk: number } | null>(null);
  const [excCategory, setExcCategory] = useState("doc_not_linked");
  const [excGroupTab, setExcGroupTab] = useState<"DOC" | "MASTER" | "TXN" | "STOCK" | "GST" | "TDS" | "ITAX">("DOC");
  const [excViewMode, setExcViewMode] = useState<"voucher" | "party">("voucher");
  const [excVchType, setExcVchType] = useState("ALL");
  const [excStockCat, setExcStockCat] = useState("ALL");
  const [excStockGroupBy, setExcStockGroupBy] = useState<"category" | "hsn2" | "hsn4" | "hsn6" | "hsn8">("hsn4");
  const [excSearch, setExcSearch] = useState("");
  const debExcSearch = useDebounced(excSearch);
  const [excPage, setExcPage] = useState(1);
  const [excDetailLoading, setExcDetailLoading] = useState(false);
  const [excDetail, setExcDetail] = useState<{ totalCount: number; stockCategories?: Array<{ name: string; count: number }>; rows: ExcRow[] } | null>(null);

  // 1-Click PAN Consolidated (All GSTINs) + FIFO Payment Discharge modal inside Ledger view
  const [panStmtModal, setPanStmtModal] = useState<{
    groupKey: string;
    pan: string;
    canonicalName: string;
    gstins: string[];
    gstinBreakdown?: Array<{ gstin: string; voucherCount: number; totalDebit: number; totalCredit: number; netBalance: number }>;
    subsidiaries: Array<{ entityId: string; entityName: string; companyCode: string; partyLedgerNames: string[]; netBalance: number }>;
    openingBalance: number;
    closingBalance: number;
    fifoDischarge?: FifoDischargeSummary;
    entries: Array<{
      voucherId: string;
      entityId: string;
      entityName: string;
      companyCode: string;
      voucherNumber: string;
      voucherType: string;
      postingDate: string;
      partyNameInSub: string;
      partyGstin: string;
      debit: number;
      credit: number;
      runningBalance: number;
      narration: string;
    }>;
  } | null>(null);
  const [panStmtLoading, setPanStmtLoading] = useState(false);
  const [panStmtError, setPanStmtError] = useState<string | null>(null);
  const [panStmtGstinFilter, setPanStmtGstinFilter] = useState("ALL");

  async function openPanConsolidatedFromLedger(opts: { gstin?: string; partyName: string }) {
    if (!tenantId) return;
    setPanStmtLoading(true);
    setPanStmtError(null);
    setPanStmtGstinFilter("ALL");
    try {
      const g = (opts.gstin || "").trim().toUpperCase();
      const pan = g.length === 15 ? g.slice(2, 12) : "";
      const qs = new URLSearchParams({ tenantId, mode: "statement" });
      if (/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(pan)) qs.set("pan", pan);
      else qs.set("partyName", opts.partyName);
      const res = await fetch(`/api/accounting/pan-ledger?${qs.toString()}`, { cache: "no-store" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok || !json.statement) throw new Error(json.error || "PAN-consolidated ledger not found for this party.");
      setPanStmtModal(json.statement);
    } catch (err) {
      setPanStmtError(err instanceof Error ? err.message : "Failed to load PAN consolidated ledger.");
    } finally {
      setPanStmtLoading(false);
    }
  }

  const buildQs = useCallback(
    (extra: Record<string, string | number | boolean>) => {
      const qs = new URLSearchParams({
        tenantId,
        from: fromDate,
        to: toDate,
        includeOptional: String(includeOptional),
      });
      if (entityParam) qs.set("entityIds", entityParam);
      for (const [k, v] of Object.entries(extra)) {
        if (v !== "" && v !== undefined && v !== null) qs.set(k, String(v));
      }
      return qs.toString();
    },
    [tenantId, fromDate, toDate, includeOptional, entityParam]
  );

  // Fetch main view data with AbortController (async tick avoids sync setState-in-effect lint & double render)
  useEffect(() => {
    if (!tenantId) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      const t0 = performance.now();
      setLoading(true);
      setError(null);

      const apiMode =
        mode === "reports_home"
          ? "home"
          : mode === "all_ledgers"
            ? "all_ledgers"
            : mode === "negative_stock"
              ? "negative_stock"
              : mode === "stock_summary_fast"
                ? "stock_summary"
                : "exceptions_summary";

      const extra: Record<string, string | number | boolean> = { mode: apiMode };
      if (apiMode === "all_ledgers") {
        extra.page = ledPage;
        extra.pageSize = ledPageSize;
        extra.search = debLedSearch;
        extra.groupFilter = ledGroupFilter;
        extra.parentGroup = ledParentGroup;
        extra.nonZeroOnly = ledNonZeroOnly;
        extra.groupByGstin = ledGroupByGstin;
        extra.sort = ledSort;
      } else if (apiMode === "stock_summary" || apiMode === "negative_stock") {
        extra.page = stkPage;
        extra.pageSize = 50;
        extra.search = debStkSearch;
        extra.stockGroup = stkGroup;
        extra.hideZero = stkHideZero;
        extra.sort = stkSort;
        extra.negativeOnly = mode === "negative_stock";
      }

      fetch(`/api/accounting/quick-reports?${buildQs(extra)}`, { cache: "no-store", signal: ctrl.signal })
        .then(async (res) => {
          const j = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(String(j.error || `HTTP ${res.status}`));
          return j;
        })
        .then((j) => {
          if (ctrl.signal.aborted) return;
          setLoadMs(Math.round(performance.now() - t0));
          if (apiMode === "home") setHomeStats(j as HomeStats);
          else if (apiMode === "all_ledgers") setLedData(j);
          else if (apiMode === "stock_summary" || apiMode === "negative_stock") setStkData(j);
          else if (apiMode === "exceptions_summary") {
            setExcCounts(j.counts || {});
            setExcTotalAlerts(Number(j.totalAlerts || 0));
            if (j.overdue180Meta) {
              setExcOverdue180Meta({
                totalOverdueAmount: Number(j.overdue180Meta.totalOverdueAmount || 0),
                totalItcAtRisk: Number(j.overdue180Meta.totalItcAtRisk || 0),
              });
            }
          }
        })
        .catch((err) => {
          if (ctrl.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
          setError(err instanceof Error ? err.message : "Failed to load quick report");
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setLoading(false);
        });
    }, 0);

    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [
    mode,
    tenantId,
    buildQs,
    refreshTick,
    ledPage,
    ledPageSize,
    debLedSearch,
    ledGroupFilter,
    ledParentGroup,
    ledNonZeroOnly,
    ledGroupByGstin,
    ledSort,
    stkPage,
    debStkSearch,
    stkGroup,
    stkHideZero,
    stkSort,
  ]);

  // Lazy-fetch selected exception category rows
  useEffect(() => {
    if (mode !== "exceptions_fast" || !tenantId) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setExcDetailLoading(true);
      fetch(
        `/api/accounting/quick-reports?${buildQs({
          mode: "exceptions_detail",
          category: excCategory,
          view: excViewMode,
          vchType: excVchType,
          stockCat: excStockCat,
          stockGroupBy: excStockGroupBy,
          search: debExcSearch,
          page: excPage,
          pageSize: 50,
        })}`,
        { cache: "no-store", signal: ctrl.signal }
      )
        .then(async (res) => {
          const j = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(String(j.error || `HTTP ${res.status}`));
          return j;
        })
        .then((j) => {
          if (!ctrl.signal.aborted) {
            setExcDetail({
              totalCount: Number(j.totalCount || 0),
              stockCategories: Array.isArray(j.stockCategories) ? j.stockCategories : undefined,
              rows: j.rows || [],
            });
          }
        })
        .catch((err) => {
          if (ctrl.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
          setError(err instanceof Error ? err.message : "Failed to load exception rows");
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setExcDetailLoading(false);
        });
    }, 0);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [mode, tenantId, buildQs, excCategory, excViewMode, excVchType, excStockCat, excStockGroupBy, debExcSearch, excPage, refreshTick]);

  // Lazy-fetch single or combined-GSTIN ledger statement (supports F1 Detailed, Month-Wise, Vch Type & Search)
  useEffect(() => {
    if (!stmtLedgerId || !tenantId) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setStmtLoading(true);
      const isMulti = stmtLedgerId.includes(",");
      fetch(
        `/api/accounting/quick-reports?${buildQs({
          mode: "ledger_statement",
          ...(isMulti ? { ledgerIds: stmtLedgerId } : { ledgerId: stmtLedgerId }),
          from: stmtFrom,
          to: stmtTo,
          ...(stmtAllDates ? { allDates: true } : {}),
          ...(stmtFxOnly ? { fxOnly: true } : {}),
          ...(stmtCurrencyFilter !== "ALL" ? { currency: stmtCurrencyFilter } : {}),
          currencyMode: stmtCurrencyMode,
          detailed: stmtDetailed,
          voucherType: stmtVType,
          ...(stmtGstinFilter !== "ALL" ? { gstin: stmtGstinFilter } : {}),
          search: debStmtSearch,
          page: stmtPage,
          pageSize: stmtPageSize,
        })}`,
        { cache: "no-store", signal: ctrl.signal }
      )
        .then(async (res) => {
          const j = await res.json().catch(() => ({}));
          if (!res.ok) throw new Error(String(j.error || `HTTP ${res.status}`));
          return j;
        })
        .then((j) => {
          if (!ctrl.signal.aborted) {
            setStmtData(j);
            setStmtRowIdx(0);
          }
        })
        .catch((err) => {
          if (ctrl.signal.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
          setError(err instanceof Error ? err.message : "Failed to load ledger statement");
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setStmtLoading(false);
        });
    }, 0);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [stmtLedgerId, stmtPage, stmtPageSize, stmtFrom, stmtTo, stmtAllDates, stmtFxOnly, stmtCurrencyFilter, stmtCurrencyMode, stmtDetailed, stmtVType, stmtGstinFilter, debStmtSearch, tenantId, buildQs, refreshTick]);

  // GST A+B+C Infrastructure preview + live auto-select test
  useEffect(() => {
    if (!gstAbcOpen || !tenantId) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setGstAbcLoading(true);
      const qs = new URLSearchParams({
        tenantId,
        purpose: gstTestPurpose,
        head: gstTestHead,
        rate: gstTestRate,
      });
      if (entityScopeIds.length === 1) qs.set("entityId", entityScopeIds[0]);
      fetch(`/api/accounting/gst-ledger-abc?${qs.toString()}`, { cache: "no-store", signal: ctrl.signal })
        .then((r) => r.json())
        .then((j) => {
          if (!ctrl.signal.aborted && j.ok) setGstAbcData(j);
        })
        .catch(() => {})
        .finally(() => {
          if (!ctrl.signal.aborted) setGstAbcLoading(false);
        });
    }, 0);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [gstAbcOpen, tenantId, entityScopeIds, gstTestPurpose, gstTestHead, gstTestRate, refreshTick]);

  // Fast F4 Switch Ledger fuzzy picker
  useEffect(() => {
    if (!stmtLedgerId || !f4Open || !tenantId) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setF4Loading(true);
      fetch(
        `/api/accounting/quick-reports?${buildQs({
          mode: "ledger_picker",
          search: debF4Search,
        })}`,
        { cache: "no-store", signal: ctrl.signal }
      )
        .then((r) => r.json())
        .then((j) => {
          if (ctrl.signal.aborted) return;
          setF4Items(Array.isArray(j.rows) ? j.rows : []);
          setF4Total(Number(j.totalCount || 0));
          setF4Idx(0);
        })
        .catch(() => {})
        .finally(() => {
          if (!ctrl.signal.aborted) setF4Loading(false);
        });
    }, 0);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [stmtLedgerId, f4Open, debF4Search, tenantId, buildQs]);

  // Lazy-fetch Alt+H Ledger History (Party-Wise + Voucher-Wise)
  useEffect(() => {
    if (!histTarget || !tenantId) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setHistLoading(true);
      const isMulti = histTarget.ids.includes(",");
      fetch(
        `/api/accounting/quick-reports?${buildQs({
          mode: "ledger_history",
          ...(isMulti ? { ledgerIds: histTarget.ids } : { ledgerId: histTarget.ids }),
          view: histTab === "voucher" ? "voucher" : "party",
          search: debHistSearch,
          page: histPage,
          pageSize: histPageSize,
        })}`,
        { cache: "no-store", signal: ctrl.signal }
      )
        .then(async (r) => {
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(String(j.error || `HTTP ${r.status}`));
          return j;
        })
        .then((j) => {
          if (!ctrl.signal.aborted) setHistData(j);
        })
        .catch(() => {})
        .finally(() => {
          if (!ctrl.signal.aborted) setHistLoading(false);
        });
    }, 0);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [histTarget, histTab, debHistSearch, histPage, histPageSize, tenantId, buildQs, refreshTick]);

  // Lazy-fetch Master Audit Log for Alt+H Master Audit tab
  useEffect(() => {
    if (!histTarget || histTab !== "audit" || !tenantId) return;
    const firstId = histTarget.ids.split(",")[0]?.trim();
    if (!firstId) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setHistAuditLoading(true);
      fetch(`/api/accounting/audit-log?tenantId=${encodeURIComponent(tenantId)}&resourceId=${encodeURIComponent(firstId)}&resourceType=chart_of_accounts`, { cache: "no-store", signal: ctrl.signal })
        .then((r) => r.json())
        .then((j) => {
          if (!ctrl.signal.aborted) setHistAuditEntries(Array.isArray(j.entries) ? j.entries : []);
        })
        .catch(() => {
          if (!ctrl.signal.aborted) setHistAuditEntries([]);
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setHistAuditLoading(false);
        });
    }, 0);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [histTarget, histTab, tenantId]);

  const hasOtherOpenDialog = (excludeLabels: string[]) => {
    const dialogs = document.querySelectorAll('[role="dialog"][aria-modal="true"]');
    for (let i = 0; i < dialogs.length; i++) {
      const label = dialogs[i].getAttribute("aria-label") || "";
      if (!excludeLabels.includes(label)) return true;
    }
    return false;
  };

  // Alt+H shortcut on All Ledgers screen (opens Party/Voucher/Master History of hovered/focused row)
  useEffect(() => {
    if (!panStmtModal) return;
    const onPanEsc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (hasOtherOpenDialog(["Ledger Vouchers", "Ledger History", "PAN Consolidated Ledger Statement", "Unified Same-GSTIN Ledger Breakdown", "GST Ledger A+B+C Rules"])) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        setPanStmtModal(null);
      }
    };
    window.addEventListener("keydown", onPanEsc, { capture: true });
    return () => window.removeEventListener("keydown", onPanEsc, { capture: true });
  }, [panStmtModal]);

  // Step-by-step Escape inside QuickReportsHome sub-modes (e.g., All Ledgers -> Reporting Home -> bubbles to App -> Dashboard)
  useEffect(() => {
    if (stmtLedgerId || histTarget || panStmtModal) return;
    const onModeEsc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (hasOtherOpenDialog(["Unified Same-GSTIN Ledger Breakdown", "GST Ledger A+B+C Rules"])) return;
      if (unifiedBreakdownRow) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setUnifiedBreakdownRow(null);
        return;
      }
      if (gstAbcOpen) {
        e.preventDefault();
        e.stopImmediatePropagation();
        setGstAbcOpen(false);
        return;
      }
      const tag = (document.activeElement?.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const h = modeHistoryRef.current;
      if (h.length > 1) {
        e.preventDefault();
        e.stopImmediatePropagation();
        const next = h.slice(0, -1);
        modeHistoryRef.current = next;
        onChangeMode(next[next.length - 1]);
      }
    };
    window.addEventListener("keydown", onModeEsc, { capture: true });
    return () => window.removeEventListener("keydown", onModeEsc, { capture: true });
  }, [stmtLedgerId, histTarget, panStmtModal, unifiedBreakdownRow, gstAbcOpen, onChangeMode]);

  useEffect(() => {
    if (mode !== "all_ledgers" && !stmtLedgerId && !histTarget) return;
    const onGlobalAltH = (e: KeyboardEvent) => {
      if (e.key === "Escape" && histTarget) {
        if (hasOtherOpenDialog(["Ledger Vouchers", "Ledger History", "Unified Same-GSTIN Ledger Breakdown", "GST Ledger A+B+C Rules"])) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        setHistTarget(null);
        return;
      }
      if (e.altKey && (e.key === "h" || e.key === "H")) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (stmtLedgerId && stmtData) {
          setHistTarget({ ids: stmtLedgerId, name: stmtData.ledger.name, entityName: stmtData.ledger.entityName, groupName: stmtData.ledger.parentGroupName });
          setHistTab("party");
          setHistPage(1);
          setHistSearch("");
          return;
        }
        const rows = ledData?.rows || [];
        const chosen = rows[ledFocusIdx] || rows[0];
        if (chosen) {
          const ids = chosen.isUnifiedGstin && chosen.members?.length ? chosen.members.map((m) => m.id).join(",") : chosen.id;
          setHistTarget({ ids, name: chosen.name, entityName: chosen.entityName || chosen.entityCode, groupName: chosen.parentGroupName });
          setHistTab("party");
          setHistPage(1);
          setHistSearch("");
        }
      }
    };
    window.addEventListener("keydown", onGlobalAltH, { capture: true });
    return () => window.removeEventListener("keydown", onGlobalAltH, { capture: true });
  }, [mode, stmtLedgerId, stmtData, ledData, ledFocusIdx, histTarget]);

  // Keyboard shortcuts inside Ledger Vouchers modal: F1 Detailed, F4 Switch Ledger, Up/Down + Enter, Esc close
  useEffect(() => {
    if (!stmtLedgerId) return;
    const onKey = (e: KeyboardEvent) => {
      const targetEl = e.target as HTMLElement | null;
      const inInput = targetEl && ["INPUT", "TEXTAREA", "SELECT"].includes(targetEl.tagName);
      if (e.key === "Escape") {
        if (histTarget || panStmtModal) return;
        if (hasOtherOpenDialog(["Ledger Vouchers", "Unified Same-GSTIN Ledger Breakdown", "GST Ledger A+B+C Rules"])) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (f4Open) {
          setF4Open(false);
        } else {
          setStmtLedgerId(null);
          setStmtData(null);
          setStmtLocalFrom(null);
          setStmtLocalTo(null);
          setStmtVType("ALL");
          setStmtGstinFilter("ALL");
          setStmtSearch("");
        }
        return;
      }
      if (e.key === "F1") {
        e.preventDefault();
        setStmtDetailed((v) => !v);
      } else if (e.key === "F4") {
        e.preventDefault();
        setF4Open((v) => !v);
      } else if (!f4Open && !inInput && stmtViewTab === "vouchers" && stmtData?.rows?.length) {
        if (e.key === "ArrowDown") {
          e.preventDefault();
          setStmtRowIdx((i) => Math.min(stmtData.rows.length - 1, i + 1));
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          setStmtRowIdx((i) => Math.max(0, i - 1));
        } else if (e.key === "Enter" && stmtData.rows[stmtRowIdx]) {
          e.preventDefault();
          onOpenVoucher(stmtData.rows[stmtRowIdx].voucherId, "alter");
        }
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [stmtLedgerId, histTarget, panStmtModal, f4Open, stmtViewTab, stmtData, stmtRowIdx, onOpenVoucher]);

  const openCsv = (extra: Record<string, string | number | boolean>) => {
    window.open(`/api/accounting/quick-reports?${buildQs({ ...extra, exportCsv: true })}`, "_blank");
  };

  const openXls = (extra: Record<string, string | number | boolean>) => {
    window.open(`/api/accounting/quick-reports?${buildQs({ ...extra, exportXls: true })}`, "_blank");
  };

  const renderPager = (
    page: number,
    total: number,
    onSet: (p: number) => void,
    pageSize = 50,
    onSetPageSize?: (sz: number) => void,
    allowAllOption = false
  ) => {
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safe = Math.min(page, totalPages);
    const start = total === 0 ? 0 : (safe - 1) * pageSize + 1;
    const end = Math.min(total, safe * pageSize);
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 bg-slate-50 border border-slate-200 rounded-lg px-3 py-1.5">
        <span>
          Showing <strong>{fmtCount(start)}–{fmtCount(end)}</strong> of <strong>{fmtCount(total)}</strong> rows
          {loadMs !== null ? <span className="ml-2 text-emerald-700 font-mono">• {loadMs}ms SQL</span> : null}
        </span>
        <div className="flex flex-wrap items-center gap-1.5">
          {onSetPageSize && (
            <select
              value={pageSize}
              onChange={(e) => { onSetPageSize(Number(e.target.value)); onSet(1); }}
              className="rounded border border-slate-300 bg-white px-1.5 py-0.5 font-semibold text-slate-700"
              aria-label="Rows per page"
            >
              <option value={50}>50 / page</option>
              <option value={100}>100 / page</option>
              <option value={250}>250 / page</option>
              <option value={500}>500 / page</option>
              {allowAllOption && (
                <option value={250000}>All (Full Period)</option>
              )}
            </select>
          )}
          <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={safe <= 1}
            onClick={() => onSet(1)}
            className="rounded border border-slate-300 bg-white px-2 py-0.5 font-semibold disabled:opacity-40"
          >
            First
          </button>
          <button
            type="button"
            disabled={safe <= 1}
            onClick={() => onSet(safe - 1)}
            className="rounded border border-slate-300 bg-white px-2 py-0.5 font-semibold inline-flex items-center gap-0.5 disabled:opacity-40"
          >
            <ArrowLeft className="h-3 w-3" /> Prev
          </button>
          <span className="px-2 font-mono font-bold text-slate-800">
            {safe} / {totalPages}
          </span>
          <button
            type="button"
            disabled={safe >= totalPages}
            onClick={() => onSet(safe + 1)}
            className="rounded border border-slate-300 bg-white px-2 py-0.5 font-semibold inline-flex items-center gap-0.5 disabled:opacity-40"
          >
            Next <ArrowRight className="h-3 w-3" />
          </button>
          <button
            type="button"
            disabled={safe >= totalPages}
            onClick={() => onSet(totalPages)}
            className="rounded border border-slate-300 bg-white px-2 py-0.5 font-semibold disabled:opacity-40"
          >
            Last
          </button>
          </div>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-3 text-xs">
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800 flex items-center justify-between">
          <span>{error}</span>
          <button type="button" onClick={() => setError(null)} className="font-bold">×</button>
        </div>
      )}

      {/* ── VIEW 1: REPORTING HOME ── */}
      {mode === "reports_home" && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-base font-extrabold text-slate-900 flex items-center gap-2">
                <Home className="h-4 w-4 text-[#4c3cce]" /> Reporting Home — Fast SQL Workspace
              </h3>
              <p className="text-[11px] text-slate-500">
                Server-side aggregated &amp; paginated (50 rows/page) so heavy databases open instantly without browser freeze.
              </p>
            </div>
            <button
              type="button"
              onClick={() => setRefreshTick((n) => n + 1)}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              Refresh KPIs {loadMs !== null ? `(${loadMs}ms)` : ""}
            </button>
          </div>

          {/* 4 Big 1-Click Core Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
            <button
              type="button"
              onClick={() => onChangeMode("all_ledgers")}
              className="text-left rounded-2xl border-2 border-indigo-200 bg-gradient-to-br from-indigo-50 to-white p-4 hover:border-[#4c3cce] hover:shadow-md transition group"
            >
              <div className="flex items-center justify-between">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-[#4c3cce] text-white">
                  <BookOpen className="h-5 w-5" />
                </span>
                <ChevronRight className="h-4 w-4 text-indigo-400 group-hover:translate-x-0.5 transition" />
              </div>
              <div className="mt-3 text-sm font-extrabold text-slate-900">All Ledgers</div>
              <div className="mt-1 text-2xl font-black font-mono text-[#4c3cce]">
                {homeStats ? fmtCount(homeStats.ledgers.totalCount) : "—"}
              </div>
              <div className="mt-1 text-[11px] text-slate-600">
                {homeStats
                  ? `${fmtCount(homeStats.ledgers.cashBankCount)} Cash/Bank • Fast Dr/Cr closing`
                  : loading ? "Loading live count..." : "Opening + Period + Closing balances"}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onChangeMode("stock_summary_fast")}
              className="text-left rounded-2xl border-2 border-emerald-200 bg-gradient-to-br from-emerald-50 to-white p-4 hover:border-emerald-600 hover:shadow-md transition group"
            >
              <div className="flex items-center justify-between">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-600 text-white">
                  <Boxes className="h-5 w-5" />
                </span>
                <ChevronRight className="h-4 w-4 text-emerald-500 group-hover:translate-x-0.5 transition" />
              </div>
              <div className="mt-3 text-sm font-extrabold text-slate-900">Stock Summary</div>
              <div className="mt-1 text-2xl font-black font-mono text-emerald-700">
                {homeStats ? fmtCount(homeStats.stock.totalItems) : "—"}
              </div>
              <div className="mt-1 text-[11px] text-slate-600">
                {homeStats
                  ? `${fmtCount(homeStats.stock.inStockItems)} in stock • ${fmtCount(homeStats.stock.zeroItems)} zero`
                  : loading ? "Loading live count..." : "Paginated item master & rates"}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onChangeMode("negative_stock")}
              className="text-left rounded-2xl border-2 border-rose-200 bg-gradient-to-br from-rose-50 to-white p-4 hover:border-rose-600 hover:shadow-md transition group"
            >
              <div className="flex items-center justify-between">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-rose-600 text-white">
                  <TrendingDown className="h-5 w-5" />
                </span>
                <ChevronRight className="h-4 w-4 text-rose-500 group-hover:translate-x-0.5 transition" />
              </div>
              <div className="mt-3 text-sm font-extrabold text-slate-900">Negative Stock</div>
              <div className="mt-1 text-2xl font-black font-mono text-rose-700">
                {homeStats ? fmtCount(homeStats.stock.negativeItems) : "—"}
              </div>
              <div className="mt-1 text-[11px] text-slate-600">
                {homeStats
                  ? homeStats.stock.negativeItems > 0
                    ? "Items with Qty < 0 — click to inspect"
                    : "All items are non-negative"
                  : loading ? "Checking stock..." : "Instant Qty < 0 filter"}
              </div>
            </button>

            <button
              type="button"
              onClick={() => onChangeMode("exceptions_fast")}
              className="text-left rounded-2xl border-2 border-amber-200 bg-gradient-to-br from-amber-50 to-white p-4 hover:border-amber-600 hover:shadow-md transition group"
            >
              <div className="flex items-center justify-between">
                <span className="inline-flex h-9 w-9 items-center justify-center rounded-xl bg-amber-600 text-white">
                  <ShieldAlert className="h-5 w-5" />
                </span>
                <ChevronRight className="h-4 w-4 text-amber-500 group-hover:translate-x-0.5 transition" />
              </div>
              <div className="mt-3 text-sm font-extrabold text-slate-900">Exception Report</div>
              <div className="mt-1 text-2xl font-black font-mono text-amber-700">
                {homeStats ? fmtCount(homeStats.exceptions.totalAlerts) : "—"}
              </div>
              <div className="mt-1 text-[11px] text-slate-600">
                {homeStats
                  ? `${fmtCount(homeStats.exceptions.missingEway)} e-Way • ${fmtCount(homeStats.exceptions.missingGstin)} GSTIN • ${fmtCount(homeStats.exceptions.negativeLedgers)} Cash/Bank`
                  : loading ? "Scanning SQL counts..." : "Lazy per-category audit checks"}
              </div>
            </button>
          </div>

          {/* Live Health Breakdown Row */}
          {homeStats && (
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2">
              {[
                { label: "Total Vouchers", val: homeStats.vouchers.totalAllTime, color: "text-slate-900" },
                { label: "Posted in Period", val: homeStats.vouchers.postedInPeriod, color: "text-[#4c3cce]" },
                { label: "Missing e-Way", val: homeStats.exceptions.missingEway, color: homeStats.exceptions.missingEway > 0 ? "text-amber-700" : "text-emerald-700" },
                { label: "Missing GSTIN", val: homeStats.exceptions.missingGstin, color: homeStats.exceptions.missingGstin > 0 ? "text-amber-700" : "text-emerald-700" },
                { label: "Doc Not Linked", val: homeStats.exceptions.docNotLinked ?? 0, color: (homeStats.exceptions.docNotLinked ?? 0) > 0 ? "text-rose-700" : "text-emerald-700" },
                { label: "Uncertain GST", val: homeStats.exceptions.uncertainGst, color: homeStats.exceptions.uncertainGst > 0 ? "text-rose-700" : "text-emerald-700" },
                { label: "Neg. Cash/Bank", val: homeStats.exceptions.negativeLedgers, color: homeStats.exceptions.negativeLedgers > 0 ? "text-rose-700" : "text-emerald-700" },
              ].map((k) => (
                <div key={k.label} className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                  <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">{k.label}</div>
                  <div className={`text-base font-black font-mono ${k.color}`}>{fmtCount(k.val)}</div>
                </div>
              ))}
            </div>
          )}

          {/* Other Full Reports Quick-Launch */}
          <div className="rounded-2xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
                <FileBarChart2 className="h-3.5 w-3.5 text-[#4c3cce]" /> All Statutory, Register &amp; Statement Reports
              </span>
              <span className="text-[10px] text-slate-500">Click to open full report engine</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
              {QUICK_LAUNCH_FULL_REPORTS.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => onOpenLegacyReport(r.id)}
                  className="flex items-center justify-between rounded-xl border border-slate-200 bg-white px-3 py-2 text-left hover:border-indigo-300 hover:bg-indigo-50/50 transition"
                >
                  <div>
                    <div className="font-bold text-slate-800 text-[11px]">{r.label}</div>
                    <div className="text-[9px] uppercase text-slate-400 font-semibold">{r.group}</div>
                  </div>
                  <ChevronRight className="h-3.5 w-3.5 text-slate-400" />
                </button>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* ── VIEW 2: ALL LEDGERS (FAST SQL PAGINATED) ── */}
      {mode === "all_ledgers" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-slate-900">All Ledgers — Fast Closing Balance Directory</h3>
              <p className="text-[11px] text-slate-500">
                Period {formatDateDdMmYy(fromDate)} → {formatDateDdMmYy(toDate)}. Click any ledger row to open its paginated SQL statement.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {onOpenSubCoReco && (
                <button
                  type="button"
                  onClick={onOpenSubCoReco}
                  className="inline-flex items-center gap-1 rounded-lg border border-amber-400 bg-amber-50 px-2.5 py-1.5 font-bold text-amber-900 hover:bg-amber-100"
                  title="Match & Reconcile All Subsidiary Inter-Company Ledgers"
                >
                  ⇄ Sub-Co Reco
                </button>
              )}
              <button
                type="button"
                onClick={() => { setGstAbcMsg(null); setGstAbcOpen(true); }}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 py-1.5 font-bold text-[#4c3cce] hover:bg-indigo-100"
                title="Standardize GST Ledgers using A (Liability/Credit) + B (CGST/SGST/IGST) + C (Rate%)"
              >
                GST A+B+C Rules
              </button>
              <button
                type="button"
                onClick={() =>
                  openXls({
                    mode: "all_ledgers",
                    search: debLedSearch,
                    groupFilter: ledGroupFilter,
                    parentGroup: ledParentGroup,
                    nonZeroOnly: ledNonZeroOnly,
                    groupByGstin: ledGroupByGstin,
                    sort: ledSort,
                  })
                }
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-400 bg-emerald-600 px-2.5 py-1.5 font-semibold text-white hover:bg-emerald-700"
              >
                <Download className="h-3.5 w-3.5" /> Excel
              </button>
              <button
                type="button"
                onClick={() =>
                  openCsv({
                    mode: "all_ledgers",
                    search: debLedSearch,
                    groupFilter: ledGroupFilter,
                    parentGroup: ledParentGroup,
                    nonZeroOnly: ledNonZeroOnly,
                    groupByGstin: ledGroupByGstin,
                    sort: ledSort,
                  })
                }
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 font-semibold text-emerald-800 hover:bg-emerald-100"
              >
                <Download className="h-3.5 w-3.5" /> CSV
              </button>
              <button
                type="button"
                onClick={() => setRefreshTick((n) => n + 1)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {/* Filters */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2" />
              <input
                value={ledSearch}
                onChange={(e) => { setLedSearch(e.target.value); setLedPage(1); }}
                placeholder="Fuzzy search by ledger name, alias, GSTIN, initials, GL code, group..."
                className="w-full rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs"
              />
            </div>
            <select
              value={ledGroupFilter}
              onChange={(e) => { setLedGroupFilter(e.target.value); setLedParentGroup("ALL"); setLedPage(1); }}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700"
            >
              <option value="ALL">All Types</option>
              <option value="CASH_BANK">Cash &amp; Bank</option>
              <option value="SUNDRY_DEBTORS">Sundry Debtors</option>
              <option value="SUNDRY_CREDITORS">Sundry Creditors</option>
              <option value="DUTIES_TAXES">Duties &amp; Taxes</option>
              <option value="ASSETS">Assets</option>
              <option value="LIABILITIES">Liabilities &amp; Equity</option>
              <option value="INCOME">Income / Revenue</option>
              <option value="EXPENSES">Expenses</option>
            </select>
            {ledData?.groups && ledData.groups.length > 0 && (
              <select
                value={ledParentGroup}
                onChange={(e) => { setLedParentGroup(e.target.value); setLedPage(1); }}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 max-w-[200px]"
              >
                <option value="ALL">All Tally Groups</option>
                {ledData.groups.map((g) => (
                  <option key={g.name} value={g.name}>
                    {g.name} ({g.count})
                  </option>
                ))}
              </select>
            )}
            <select
              value={ledSort}
              onChange={(e) => { setLedSort(e.target.value); setLedPage(1); }}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700"
            >
              <option value="name_asc">Name A → Z</option>
              <option value="name_desc">Name Z → A</option>
              <option value="closing_desc">Highest Balance</option>
              <option value="dr_desc">Highest Period Dr</option>
              <option value="cr_desc">Highest Period Cr</option>
            </select>
            <label className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 py-1.5 font-bold text-[#4c3cce] cursor-pointer" title="Unifies duplicate ledgers sharing the same GSTIN/PAN strictly WITHIN the same subsidiary company (never mixes independent subsidiaries!)">
              <input
                type="checkbox"
                checked={ledGroupByGstin}
                onChange={(e) => { setLedGroupByGstin(e.target.checked); setLedPage(1); }}
              />
              Same Co. • Same PAN/GSTIN = Unified
            </label>
            <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={ledNonZeroOnly}
                onChange={(e) => { setLedNonZeroOnly(e.target.checked); setLedPage(1); }}
              />
              Non-Zero Only
            </label>
          </div>

          {/* KPI Strip */}
          {ledData?.summary && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                <div className="text-[10px] font-bold uppercase text-slate-500">Matched Ledgers</div>
                <div className="text-sm font-black font-mono text-slate-900">
                  {fmtCount(ledData.summary.matchedCount)}
                  {ledGroupByGstin && ledData.summary.unifiedGstinGroups ? (
                    <span className="ml-1.5 text-[10px] font-semibold text-[#4c3cce]">
                      ({ledData.summary.unifiedGstinGroups} GSTIN unified)
                    </span>
                  ) : null}
                </div>
              </div>
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 px-3 py-2">
                <div className="text-[10px] font-bold uppercase text-indigo-700">Period Dr</div>
                <div className="text-sm font-black font-mono text-[#4c3cce]">₹{fmtInr(ledData.summary.totalPeriodDr)}</div>
              </div>
              <div className="rounded-xl border border-sky-200 bg-sky-50/50 px-3 py-2">
                <div className="text-[10px] font-bold uppercase text-sky-700">Period Cr</div>
                <div className="text-sm font-black font-mono text-sky-700">₹{fmtInr(ledData.summary.totalPeriodCr)}</div>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 px-3 py-2">
                <div className="text-[10px] font-bold uppercase text-emerald-700">Closing Dr / Cr</div>
                <div className="text-[11px] font-bold font-mono text-emerald-800">
                  Dr ₹{fmtInr(ledData.summary.totalClosingDr)} • Cr ₹{fmtInr(ledData.summary.totalClosingCr)}
                </div>
              </div>
            </div>
          )}

          {renderPager(ledPage, ledData?.totalCount || 0, setLedPage, ledPageSize, setLedPageSize)}

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                <tr>
                  <th className="py-2 px-3 text-left">Ledger Name</th>
                  <th className="py-2 px-2 text-left">Company Name (Subsidiary)</th>
                  <th className="py-2 px-2 text-left">Group Name</th>
                  <th className="py-2 px-2 text-right font-mono">Opening Balance</th>
                  <th className="py-2 px-2 text-right font-mono">Transactions (Dr / Cr)</th>
                  <th className="py-2 px-3 text-right font-mono">Closing Balance</th>
                  <th className="py-2 px-2 text-center font-mono">History (Alt+H)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading && !ledData ? (
                  <tr><td colSpan={7} className="py-8 text-center text-slate-500"><Loader2 className="h-4 w-4 animate-spin inline mr-1.5" />Loading ledgers from SQL...</td></tr>
                ) : (ledData?.rows?.length || 0) === 0 ? (
                  <tr><td colSpan={7} className="py-8 text-center text-slate-400">No ledgers matched your filters.</td></tr>
                ) : (
                  ledData!.rows.map((r, rIdx) => (
                    <tr
                      key={r.id}
                      onMouseEnter={() => setLedFocusIdx(rIdx)}
                      onClick={() => {
                        if (r.isUnifiedGstin && r.members && r.members.length > 1) {
                          setUnifiedBreakdownRow(r);
                        } else {
                          setStmtLedgerId(r.id);
                          setStmtPage(1);
                        }
                      }}
                      className={`cursor-pointer ${rIdx === ledFocusIdx ? "ring-1 ring-inset ring-indigo-300" : ""} ${r.isUnifiedGstin ? "bg-indigo-50/25 hover:bg-indigo-50/70" : "hover:bg-indigo-50/60"}`}
                    >
                      <td className="py-1.5 px-3 font-semibold text-slate-900">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="underline decoration-indigo-200 underline-offset-2">{r.name}</span>
                          {r.isUnifiedGstin && (
                            <span
                              title={`Same-company duplicate ledgers unified inside ${r.entityCode} (never crosses subsidiaries)`}
                              className="inline-flex items-center gap-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-900 px-1.5 py-0.5 text-[9px] font-bold"
                            >
                              ★ Same-Co ×{r.mergedCount}
                            </span>
                          )}
                          {r.gstinProtectedCollision && (
                            <span
                              title={r.gstinCollisionLabel || "Bank/shared GSTIN collision — kept separate"}
                              className="rounded-full bg-amber-100 border border-amber-300 text-amber-900 px-1.5 py-0.5 text-[9px] font-semibold"
                            >
                              Protected
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[10px] font-mono text-slate-400">
                          {r.gstin ? <span className="text-emerald-700 font-semibold">{r.gstin}</span> : null}
                          {r.glCode ? <span>{r.glCode}</span> : null}
                          {r.aliasNames && r.aliasNames.length > 0 ? (
                            <span className="font-sans text-indigo-600 truncate max-w-[260px]">
                              Aliases: {r.aliasNames.join(", ")}
                            </span>
                          ) : null}
                        </div>
                      </td>
                      <td className="py-1.5 px-2 text-slate-700 max-w-[220px]">
                        <div className="font-semibold text-[11px] truncate" title={r.entityName || r.entityCode}>
                          {r.entityName || r.entityCode}
                        </div>
                        <div className="flex flex-wrap items-center gap-1 text-[9px] text-slate-500">
                          <span className="font-mono text-slate-600">{r.entityCode}</span>
                          {r.entityRole === "SUBSIDIARY" && (
                            <span className="rounded bg-indigo-50 border border-indigo-200 px-1 py-0 text-[#4c3cce] font-bold">
                              Sub{r.parentEntityName ? ` · ${r.parentEntityName.replace(" (HQ - Non-GST)", "")}` : ""}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-1.5 px-2 text-slate-600 truncate max-w-[160px]">{r.parentGroupName}</td>
                      <td className="py-1.5 px-2 text-right font-mono text-slate-700 whitespace-nowrap">
                        {Math.abs(r.openingNet) > 0.005
                          ? `${fmtInr(r.openingNet)} ${r.openingNet >= 0 ? "Dr" : "Cr"}`
                          : "—"}
                      </td>
                      <td className="py-1.5 px-2 text-right font-mono whitespace-nowrap">
                        <div className="text-[10px]">
                          <span className="text-indigo-800">{r.periodDr > 0 ? `Dr ${fmtInr(r.periodDr)}` : "Dr —"}</span>
                          <span className="text-slate-300 mx-1">|</span>
                          <span className="text-sky-800">{r.periodCr > 0 ? `Cr ${fmtInr(r.periodCr)}` : "Cr —"}</span>
                        </div>
                        <div className="text-[9px] text-slate-500">
                          {r.voucherCount} vch
                          {r.voucherCount === 0 && (r.allTimeVoucherCount ?? 0) > 0 && (
                            <span className="ml-1 text-amber-700" title={`Active earlier: ${r.lastTxnDate}`}>
                              ({r.allTimeVoucherCount} all-time · {r.lastTxnDate?.slice(0, 7)})
                            </span>
                          )}
                        </div>
                      </td>
                      <td
                        className={`py-1.5 px-3 text-right font-mono font-bold whitespace-nowrap ${
                          r.closingNet < -0.005 ? "text-rose-700" : r.closingNet > 0.005 ? "text-emerald-800" : "text-slate-400"
                        }`}
                      >
                        {Math.abs(r.closingNet) > 0.005
                          ? `₹${fmtInr(r.closingNet)} ${r.closingNet >= 0 ? "Dr" : "Cr"}`
                          : "0.00"}
                      </td>
                      <td className="py-1.5 px-2 text-center whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                        {onMakeEntryFromLedger && (
                          <select
                            defaultValue=""
                            onClick={(e) => e.stopPropagation()}
                            onChange={(e) => {
                              const vt = e.target.value;
                              e.target.value = "";
                              if (!vt) return;
                              const firstId = r.isUnifiedGstin && r.members?.length ? r.members[0].id : r.id;
                              onMakeEntryFromLedger({
                                voucherType: vt,
                                entityId: r.entityId,
                                entityCode: r.entityCode,
                                ledgerId: firstId,
                                ledgerName: r.name,
                              });
                            }}
                            aria-label={`Make entry for ${r.name}`}
                            className="rounded-md border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-1.5 py-1 text-[10px] font-bold text-emerald-900 cursor-pointer"
                            title="Make any type of entry directly from this ledger"
                          >
                            <option value="">+ Entry</option>
                            <option value="SALES">Sales</option>
                            <option value="PURCHASE">Purchase</option>
                            <option value="PAYMENT">Payment (Bank)</option>
                            <option value="RECEIPT">Receipt (Bank)</option>
                            <option value="CASH_PAYMENT">Cash Payment</option>
                            <option value="CASH_RECEIPT">Cash Receipt</option>
                            <option value="CONTRA">Contra (Transfer)</option>
                            <option value="JOURNAL">Journal</option>
                            <option value="CREDIT_NOTE">Credit Note</option>
                            <option value="DEBIT_NOTE">Debit Note</option>
                          </select>
                        )}
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            const ids = r.isUnifiedGstin && r.members?.length ? r.members.map((m) => m.id).join(",") : r.id;
                            setHistTarget({ ids, name: r.name, entityName: r.entityName || r.entityCode, groupName: r.parentGroupName });
                            setHistTab("party");
                            setHistPage(1);
                            setHistSearch("");
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 hover:bg-[#4c3cce] hover:text-white px-2 py-1 text-[10px] font-bold text-[#4c3cce] transition"
                          title="Party-wise, Voucher-wise & Master History (Alt+H)"
                        >
                          <History className="h-3 w-3" /> Alt+H
                        </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── VIEW 3 & 4: STOCK SUMMARY & NEGATIVE STOCK (FAST SQL PAGINATED) ── */}
      {(mode === "stock_summary_fast" || mode === "negative_stock") && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className={`text-sm font-extrabold flex items-center gap-1.5 ${mode === "negative_stock" ? "text-rose-700" : "text-slate-900"}`}>
                {mode === "negative_stock" ? (
                  <>
                    <AlertTriangle className="h-4 w-4" /> Negative Stock Alert Report (Qty &lt; 0)
                  </>
                ) : (
                  <>
                    <Boxes className="h-4 w-4 text-emerald-700" /> Stock Summary — Fast Item Catalog
                  </>
                )}
              </h3>
              <p className="text-[11px] text-slate-500">
                Paginated 50 items/page with live SQL counts. Click any item to open Stock Query 360°.
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => { setStkPage(1); onChangeMode(mode === "negative_stock" ? "stock_summary_fast" : "negative_stock"); }}
                className={`rounded-lg border px-2.5 py-1.5 font-bold ${
                  mode === "negative_stock"
                    ? "border-emerald-300 bg-emerald-50 text-emerald-800"
                    : "border-rose-300 bg-rose-50 text-rose-700"
                }`}
              >
                {mode === "negative_stock" ? "Show All Stock" : "Only Negative Stock"}
              </button>
              <button
                type="button"
                onClick={() =>
                  openCsv({
                    mode: mode === "negative_stock" ? "negative_stock" : "stock_summary",
                    search: debStkSearch,
                    stockGroup: stkGroup,
                    hideZero: stkHideZero,
                    sort: stkSort,
                    negativeOnly: mode === "negative_stock",
                  })
                }
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 font-semibold text-emerald-800 hover:bg-emerald-100"
              >
                <Download className="h-3.5 w-3.5" /> CSV
              </button>
              <button
                type="button"
                onClick={() => setRefreshTick((n) => n + 1)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2" />
              <input
                value={stkSearch}
                onChange={(e) => { setStkSearch(e.target.value); setStkPage(1); }}
                placeholder="Search item name, SKU, HSN, stock group..."
                className="w-full rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs"
              />
            </div>
            {stkData?.stockGroups && stkData.stockGroups.length > 0 && (
              <select
                value={stkGroup}
                onChange={(e) => { setStkGroup(e.target.value); setStkPage(1); }}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 max-w-[220px]"
              >
                <option value="ALL">All Stock Groups</option>
                {stkData.stockGroups.map((g) => (
                  <option key={g.name} value={g.name}>
                    {g.name} ({mode === "negative_stock" ? `${g.negativeCount} neg` : g.count})
                  </option>
                ))}
              </select>
            )}
            <select
              value={stkSort}
              onChange={(e) => { setStkSort(e.target.value); setStkPage(1); }}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700"
            >
              <option value="qty_asc">Most Negative First</option>
              <option value="qty_desc">Highest Qty First</option>
              <option value="name_asc">Name A → Z</option>
              <option value="name_desc">Name Z → A</option>
              <option value="val_desc">Highest Value First</option>
            </select>
            {mode !== "negative_stock" && (
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 cursor-pointer">
                <input type="checkbox" checked={stkHideZero} onChange={(e) => { setStkHideZero(e.target.checked); setStkPage(1); }} />
                Hide Zero Qty
              </label>
            )}
          </div>

          {stkData?.summary && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2">
              <div className="rounded-xl border border-slate-200 bg-slate-50 px-3 py-2">
                <div className="text-[10px] font-bold uppercase text-slate-500">Total Stock Items</div>
                <div className="text-sm font-black font-mono text-slate-900">{fmtCount(stkData.summary.totalItems)}</div>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 px-3 py-2">
                <div className="text-[10px] font-bold uppercase text-emerald-700">In Stock (&gt; 0)</div>
                <div className="text-sm font-black font-mono text-emerald-700">{fmtCount(stkData.summary.positiveItems)}</div>
              </div>
              <div className="rounded-xl border border-rose-200 bg-rose-50/70 px-3 py-2">
                <div className="text-[10px] font-bold uppercase text-rose-700">Negative Stock (&lt; 0)</div>
                <div className="text-sm font-black font-mono text-rose-700">{fmtCount(stkData.summary.negativeItems)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-white px-3 py-2">
                <div className="text-[10px] font-bold uppercase text-slate-500">Zero Stock (= 0)</div>
                <div className="text-sm font-black font-mono text-slate-700">{fmtCount(stkData.summary.zeroItems)}</div>
              </div>
            </div>
          )}

          {renderPager(stkPage, stkData?.totalCount || 0, setStkPage)}

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                <tr>
                  <th className="py-2 px-3 text-left">Item Name / SKU</th>
                  <th className="py-2 px-2 text-left">Group</th>
                  <th className="py-2 px-2 text-center">HSN / GST</th>
                  <th className="py-2 px-2 text-center">Co.</th>
                  <th className="py-2 px-2 text-right font-mono">Qty On Hand</th>
                  <th className="py-2 px-2 text-right font-mono">Rate (Avg / Last)</th>
                  <th className="py-2 px-3 text-right font-mono">Est. Value</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading && !stkData ? (
                  <tr><td colSpan={7} className="py-8 text-center text-slate-500"><Loader2 className="h-4 w-4 animate-spin inline mr-1.5" />Loading stock items...</td></tr>
                ) : (stkData?.rows?.length || 0) === 0 ? (
                  <tr><td colSpan={7} className="py-8 text-center text-slate-400">No items match the current filter.</td></tr>
                ) : (
                  stkData!.rows.map((it) => (
                    <tr
                      key={it.id}
                      onClick={() => onOpenStockQuery(it.id, it.name)}
                      className={`cursor-pointer ${it.isNegative ? "bg-rose-50/40 hover:bg-rose-50" : "hover:bg-indigo-50/50"}`}
                    >
                      <td className="py-1.5 px-3 font-semibold text-slate-900">
                        <div>{it.name}</div>
                        <div className="text-[10px] font-mono text-slate-400">{it.sku}</div>
                      </td>
                      <td className="py-1.5 px-2 text-slate-600 truncate max-w-[160px]">{it.stockGroupName}</td>
                      <td className="py-1.5 px-2 text-center font-mono text-[10px] text-slate-600">
                        {it.hsnCode || "—"} • {it.gstRate}%
                      </td>
                      <td className="py-1.5 px-2 text-center font-mono text-[10px] text-slate-500">{it.entityCode}</td>
                      <td className={`py-1.5 px-2 text-right font-mono font-bold whitespace-nowrap ${it.isNegative ? "text-rose-700" : it.qtyOnHand === 0 ? "text-slate-400" : "text-emerald-800"}`}>
                        {it.qtyOnHand.toLocaleString("en-IN", { maximumFractionDigits: 3 })} {it.unit}
                      </td>
                      <td className="py-1.5 px-2 text-right font-mono text-slate-700 whitespace-nowrap">
                        {it.effectiveRate > 0 ? (
                          <span>
                            ₹{fmtInr(it.effectiveRate)}{" "}
                            <span className="text-[9px] text-slate-400">{it.valueBasis === "AVG_COST" ? "AVG" : "LAST"}</span>
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className={`py-1.5 px-3 text-right font-mono font-semibold whitespace-nowrap ${it.estValue < 0 ? "text-rose-700" : "text-slate-800"}`}>
                        {it.effectiveRate > 0 ? `₹${fmtInr(it.estValue)}${it.estValue < 0 ? " (-)" : ""}` : "—"}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ── VIEW 5: EXCEPTION REPORT (FAST SQL COUNTS + LAZY CATEGORY TABLE) ── */}
      {mode === "exceptions_fast" && (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-1.5">
                <ShieldAlert className="h-4 w-4 text-amber-600" /> Exception Report — Fast SQL Audit ({fmtCount(excTotalAlerts)} Alerts)
              </h3>
              <p className="text-[11px] text-slate-500">
                All counts computed inside PostgreSQL without downloading 57k+ vouchers. Click any tile to load its 50-row page.
              </p>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => openCsv({ mode: "exceptions_detail", category: excCategory, view: excViewMode, vchType: excVchType, stockCat: excStockCat, stockGroupBy: excStockGroupBy, search: debExcSearch })}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 font-semibold text-emerald-800 hover:bg-emerald-100"
              >
                <Download className="h-3.5 w-3.5" /> CSV
              </button>
              <button
                type="button"
                onClick={() => onOpenLegacyReport("data_analysis")}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
              >
                15-Check Deep Audit →
              </button>
              <button
                type="button"
                onClick={() => setRefreshTick((n) => n + 1)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${loading || excDetailLoading ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {/* Clean 7-Tab Navigation (One Focused Domain at a Time — Zero Visual Clutter) */}
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-100/80 p-1.5">
            {EXCEPTION_GROUPS.map((grp) => {
              const items = EXCEPTION_META.filter((m) => m.group === grp.id);
              const grpTotal = excCounts ? items.reduce((s, m) => s + Number(excCounts[m.key] ?? 0), 0) : null;
              const isTabActive = excGroupTab === grp.id;
              const shortLabel = grp.title.replace(/^\d+\.\s*/, "").replace(/\s+Exceptions$/, "").replace(/\s+Incorrect$/, "").replace(/\s+Compliance Mismatch$/, " Compliance");
              return (
                <button
                  key={grp.id}
                  type="button"
                  onClick={() => {
                    setExcGroupTab(grp.id);
                    const firstNonZero = items.find((m) => Number(excCounts?.[m.key] ?? 0) > 0) || items[0];
                    if (firstNonZero) {
                      setExcCategory(firstNonZero.key);
                      setExcPage(1);
                    }
                  }}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-bold transition whitespace-nowrap ${
                    isTabActive
                      ? "bg-[#1c1f2e] text-white shadow-sm"
                      : "bg-white/70 text-slate-700 hover:bg-white border border-slate-200/80"
                  }`}
                >
                  <span>{shortLabel}</span>
                  <span
                    className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none ${
                      isTabActive
                        ? "bg-white/20 text-white"
                        : (grpTotal ?? 0) > 0
                          ? "bg-rose-100 text-rose-800"
                          : "bg-emerald-100 text-emerald-800"
                    }`}
                  >
                    {grpTotal === null ? "—" : fmtCount(grpTotal)}
                  </span>
                </button>
              );
            })}
          </div>

          {/* Active Tab Sub-Checks (Compact Single Row) */}
          {(() => {
            const activeGrp = EXCEPTION_GROUPS.find((g) => g.id === excGroupTab) || EXCEPTION_GROUPS[0];
            const items = EXCEPTION_META.filter((m) => m.group === activeGrp.id);
            const activeItem = items.find((m) => m.key === excCategory) || items[0];
            return (
              <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="text-xs font-extrabold text-slate-900">{activeGrp.title}</div>
                    <div className="text-[11px] text-slate-500">{activeGrp.subtitle}</div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {items.map((m) => {
                      const cnt = excCounts ? excCounts[m.key] ?? 0 : null;
                      const active = excCategory === m.key;
                      return (
                        <button
                          key={m.key}
                          type="button"
                          onClick={() => { setExcCategory(m.key); setExcPage(1); }}
                          className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                            active
                              ? m.tone === "rose"
                                ? "bg-rose-600 text-white border-rose-600 shadow-sm"
                                : m.tone === "amber"
                                  ? "bg-amber-600 text-white border-amber-600 shadow-sm"
                                  : "bg-slate-800 text-white border-slate-800 shadow-sm"
                              : "bg-slate-50 text-slate-700 border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/40"
                          }`}
                        >
                          <span>{m.label}</span>
                          <span
                            className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] leading-none font-bold ${
                              active
                                ? "bg-white/25 text-white"
                                : (cnt ?? 0) === 0
                                  ? "bg-emerald-100 text-emerald-800"
                                  : m.tone === "rose"
                                    ? "bg-rose-100 text-rose-800"
                                    : "bg-amber-100 text-amber-900"
                            }`}
                          >
                            {cnt === null ? "—" : fmtCount(cnt)}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
                {activeItem && (
                  <div className="rounded-lg border border-indigo-100 bg-indigo-50/40 px-3 py-1.5 text-[11px] text-slate-700 flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <strong className="text-slate-900">{activeItem.label}:</strong> {activeItem.desc}.{" "}
                      <span className="text-slate-500">Click any row below to open, verify, and fix it directly.</span>
                    </span>
                  </div>
                )}
              </div>
            );
          })()}

          {/* Conditional Details: Rule 37 Banner ONLY on 180d Overdue; 3-Bucket Doc Audit ONLY on Documentation Tab */}
          {excCategory === "overdue_180_fifo" && excOverdue180Meta && (
            <div className="rounded-xl border border-rose-300 bg-rose-50 px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div>
                <div className="font-extrabold text-rose-900">
                  CGST Section 16(2) / Rule 37 — 180-Day Overdue Payment (PAN-Level FIFO)
                </div>
                <div className="text-[11px] text-rose-800">
                  Domestic GST purchases matched oldest-first across ALL GSTINs sharing the same 10-char PAN against Payment / Debit Note / Bank / Journal debits. Foreign BOE imports &amp; RCM supplies are excluded.
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-3 font-mono">
                <div className="rounded-lg border border-rose-200 bg-white px-2.5 py-1">
                  <span className="text-[10px] text-slate-500 block">Unpaid &gt;180d (FIFO)</span>
                  <span className="font-black text-rose-700">₹{fmtInr(excOverdue180Meta.totalOverdueAmount)}</span>
                </div>
                <div className="rounded-lg border border-rose-400 bg-rose-100 px-2.5 py-1">
                  <span className="text-[10px] text-rose-800 block font-sans font-bold">Rule 37 ITC at Risk</span>
                  <span className="font-black text-rose-900">₹{fmtInr(excOverdue180Meta.totalItcAtRisk)}</span>
                </div>
              </div>
            </div>
          )}

          {excGroupTab === "DOC" && (
            <DocumentAuditPanel
              tenantId={tenantId}
              buildQs={buildQs}
              onOpenVoucher={onOpenVoucher}
              refreshTick={refreshTick}
            />
          )}

          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex items-center rounded-lg border border-slate-300 bg-slate-100 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => { setExcViewMode("voucher"); setExcPage(1); }}
                className={`rounded-md px-2.5 py-1 font-bold transition whitespace-nowrap ${
                  excViewMode === "voucher" ? "bg-[#4c3cce] text-white shadow-sm" : "text-slate-700 hover:bg-white"
                }`}
              >
                Voucher-wise
              </button>
              <button
                type="button"
                onClick={() => { setExcViewMode("party"); setExcPage(1); }}
                className={`rounded-md px-2.5 py-1 font-bold transition whitespace-nowrap ${
                  excViewMode === "party" ? "bg-[#4c3cce] text-white shadow-sm" : "text-slate-700 hover:bg-white"
                }`}
              >
                Party-wise
              </button>
            </div>
            {excCategory === "negative_stock" && (
              <div className="inline-flex items-center rounded-lg border border-indigo-300 bg-indigo-50/70 p-0.5 text-[10.5px]">
                {(
                  [
                    ["category", "Category"],
                    ["hsn2", "HSN 2d"],
                    ["hsn4", "HSN 4d"],
                    ["hsn6", "HSN 6d"],
                    ["hsn8", "HSN 8d"],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => {
                      setExcStockGroupBy(k);
                      setExcStockCat("ALL");
                      setExcPage(1);
                    }}
                    className={`rounded-md px-2 py-1 font-bold transition whitespace-nowrap ${
                      excStockGroupBy === k
                        ? "bg-indigo-700 text-white shadow-sm"
                        : "text-indigo-900 hover:bg-white"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            )}
            {excCategory === "negative_stock" && (excDetail?.stockCategories?.length ?? 0) > 0 && (
              <select
                value={excStockCat}
                onChange={(e) => { setExcStockCat(e.target.value); setExcPage(1); }}
                aria-label="Filter negative stock by group"
                className="rounded-lg border border-rose-300 bg-rose-50/70 px-2.5 py-1.5 text-[11px] font-semibold text-rose-900 max-w-[210px]"
              >
                <option value="ALL">
                  {excStockGroupBy === "category"
                    ? `All Categories (${excDetail?.stockCategories?.length})`
                    : `All ${excStockGroupBy.toUpperCase()} Groups (${excDetail?.stockCategories?.length})`}
                </option>
                {excDetail!.stockCategories!.map((c) => (
                  <option key={c.name} value={c.name}>
                    {c.name} ({c.count})
                  </option>
                ))}
              </select>
            )}
            <select
              value={excVchType}
              onChange={(e) => { setExcVchType(e.target.value); setExcPage(1); }}
              aria-label="Filter exceptions by voucher type"
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700"
            >
              <option value="ALL">All Voucher Types</option>
              <option value="PURCHASE">PURCHASE</option>
              <option value="SALES">SALES</option>
              <option value="CREDIT_NOTE">CREDIT_NOTE</option>
              <option value="DEBIT_NOTE">DEBIT_NOTE</option>
              <option value="PAYMENT">PAYMENT</option>
              <option value="RECEIPT">RECEIPT</option>
              <option value="EXPENSE">EXPENSE</option>
              <option value="JOURNAL">JOURNAL</option>
              <option value="CONTRA">CONTRA</option>
              <option value="BANK">BANK</option>
            </select>
            <div className="relative flex-1 min-w-[200px]">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2" />
              <input
                value={excSearch}
                onChange={(e) => { setExcSearch(e.target.value); setExcPage(1); }}
                placeholder={`Search party, voucher no, GSTIN inside "${EXCEPTION_META.find((x) => x.key === excCategory)?.label || excCategory}"...`}
                className="w-full rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs"
              />
            </div>
            {(excSearch || excVchType !== "ALL") && (
              <button
                type="button"
                onClick={() => { setExcSearch(""); setExcVchType("ALL"); setExcPage(1); }}
                className="rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
              >
                Clear Filters
              </button>
            )}
          </div>

          {renderPager(excPage, excDetail?.totalCount || 0, setExcPage)}

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
            {excCategory === "negative_stock" ? (
              <table className="w-full text-[11px]">
                <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                  <tr>
                    <th className="py-2 px-3 text-left">Item Name</th>
                    <th className="py-2 px-2 text-left">{excStockGroupBy === "category" ? "Category / Co." : "HSN / Category / Co."}</th>
                    <th className="py-2 px-2 text-right font-mono">Main Qty</th>
                    <th className="py-2 px-2 text-right font-mono">Alt Qty</th>
                    <th className="py-2 px-2 text-right font-mono">Avg Sell (₹)</th>
                    <th className="py-2 px-2 text-right font-mono">Last Sell (₹)</th>
                    <th className="py-2 px-2 text-right font-mono">Avg Cost (₹)</th>
                    <th className="py-2 px-3 text-right font-mono">Last Pur (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {excDetailLoading && !excDetail ? (
                    <tr><td colSpan={8} className="py-8 text-center text-slate-500"><Loader2 className="h-4 w-4 animate-spin inline mr-1.5" />Loading negative stock matrix...</td></tr>
                  ) : (excDetail?.rows?.length || 0) === 0 ? (
                    <tr><td colSpan={8} className="py-8 text-center text-emerald-700 font-semibold">Zero negative stock items found.</td></tr>
                  ) : (
                    (() => {
                      const out: React.ReactNode[] = [];
                      let lastGrp = "";
                      const grpPrefix =
                        excStockGroupBy === "category"
                          ? "Category"
                          : excStockGroupBy === "hsn2"
                            ? "HSN (2-Digit)"
                            : excStockGroupBy === "hsn6"
                              ? "HSN (6-Digit)"
                              : excStockGroupBy === "hsn8"
                                ? "HSN (8-Digit)"
                                : "HSN (4-Digit)";
                      excDetail!.rows.forEach((r, i) => {
                        const sd = r.stockDetail;
                        const grpKey = sd?.groupKey || sd?.categoryName || "NO_HSN";
                        if (grpKey !== lastGrp) {
                          lastGrp = grpKey;
                          const posPool = sd?.groupPositiveQty ?? 0;
                          const negSum = sd?.groupNegativeQty ?? 0;
                          const netSum = sd?.groupNetQty ?? 0;
                          out.push(
                            <tr key={`grp-${grpKey}-${i}`} className="bg-indigo-50/85 border-t-2 border-indigo-200">
                              <td colSpan={8} className="py-1.5 px-3 text-[10.5px]">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                  <span className="font-extrabold text-indigo-950 uppercase tracking-wide">
                                    {grpPrefix}: <span className="font-mono">{grpKey}</span>
                                  </span>
                                  <div className="flex flex-wrap items-center gap-2 font-mono text-[10px]">
                                    <span className="rounded bg-emerald-100 border border-emerald-300 px-2 py-0.5 font-bold text-emerald-900">
                                      Pos Stock (Set-off Pool): +{posPool.toLocaleString("en-IN", { maximumFractionDigits: 3 })}
                                    </span>
                                    <span className="rounded bg-rose-100 border border-rose-300 px-2 py-0.5 font-bold text-rose-900">
                                      Neg: {negSum.toLocaleString("en-IN", { maximumFractionDigits: 3 })}
                                    </span>
                                    <span className={`rounded border px-2 py-0.5 font-bold ${netSum >= 0 ? "bg-slate-100 border-slate-300 text-slate-900" : "bg-rose-200/70 border-rose-400 text-rose-950"}`}>
                                      Net: {netSum > 0 ? "+" : ""}{netSum.toLocaleString("en-IN", { maximumFractionDigits: 3 })}
                                    </span>
                                  </div>
                                </div>
                              </td>
                            </tr>
                          );
                        }
                        const mainNeg = (sd?.mainQty ?? r.amount) < -0.0001;
                        const altNeg = sd?.altQty !== null && sd?.altQty !== undefined && sd.altQty < -0.0001;
                        out.push(
                          <tr
                            key={`${r.id}-${i}`}
                            onClick={() => onOpenStockQuery(r.id, r.title)}
                            className="hover:bg-rose-50/50 cursor-pointer"
                          >
                            <td className="py-1.5 px-3 font-semibold text-slate-900 underline decoration-rose-200 underline-offset-2">{r.title}</td>
                            <td className="py-1.5 px-2 text-[10px] text-slate-500 whitespace-nowrap">
                              {sd?.hsnCode ? <span className="font-mono text-indigo-800 mr-1">{sd.hsnCode}</span> : null}
                              {sd?.categoryName ? <span className="mr-1">{sd.categoryName}</span> : null}
                              <span className="text-slate-400">• {r.entityCode}</span>
                            </td>
                            <td className={`py-1.5 px-2 text-right font-mono whitespace-nowrap font-bold ${mainNeg ? "bg-rose-100/80 text-rose-800" : "text-emerald-700"}`}>
                              {(sd?.mainQty ?? r.amount).toLocaleString("en-IN", { maximumFractionDigits: 3 })} {sd?.unit || ""}
                            </td>
                            <td className={`py-1.5 px-2 text-right font-mono whitespace-nowrap font-bold ${altNeg ? "bg-rose-100/80 text-rose-800" : sd?.altQty !== null && sd?.altQty !== undefined ? "text-emerald-700" : "text-slate-400"}`}>
                              {sd?.altQty !== null && sd?.altQty !== undefined
                                ? `${sd.altQty.toLocaleString("en-IN", { maximumFractionDigits: 3 })} ${sd.altUnit || ""}`
                                : "—"}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono text-slate-800 whitespace-nowrap">
                              {sd && sd.avgSellingPrice > 0 ? `₹${fmtInr(sd.avgSellingPrice)}` : "—"}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono text-slate-800 whitespace-nowrap">
                              {sd && sd.lastSellingPrice > 0 ? `₹${fmtInr(sd.lastSellingPrice)}` : "—"}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono text-slate-800 whitespace-nowrap">
                              {sd && sd.avgCost > 0 ? `₹${fmtInr(sd.avgCost)}` : "—"}
                            </td>
                            <td className="py-1.5 px-3 text-right font-mono text-slate-800 whitespace-nowrap">
                              {sd && sd.lastPurchaseCost > 0 ? `₹${fmtInr(sd.lastPurchaseCost)}` : "—"}
                            </td>
                          </tr>
                        );
                      });
                      return out;
                    })()
                  )}
                </tbody>
              </table>
            ) : (
            <table className="w-full text-[11px]">
              <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                <tr>
                  <th className="py-2 px-3 text-left">Particulars</th>
                  <th className="py-2 px-2 text-left">Details</th>
                  <th className="py-2 px-2 text-center">Co.</th>
                  <th className="py-2 px-2 text-center font-mono">Date</th>
                  <th className="py-2 px-3 text-right font-mono">Amount / Qty</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {excDetailLoading && !excDetail ? (
                  <tr><td colSpan={5} className="py-8 text-center text-slate-500"><Loader2 className="h-4 w-4 animate-spin inline mr-1.5" />Loading category rows...</td></tr>
                ) : (excDetail?.rows?.length || 0) === 0 ? (
                  <tr><td colSpan={5} className="py-8 text-center text-emerald-700 font-semibold">Zero exceptions found in this category.</td></tr>
                ) : (
                  excDetail!.rows.map((r, i) => (
                    <tr
                      key={`${r.id}-${i}`}
                      onClick={() => {
                        if (r.kind === "PARTY_GROUP") {
                          setExcViewMode("voucher");
                          setExcSearch(r.title === "Unassigned" ? "" : r.title);
                          setExcPage(1);
                        } else if (r.kind === "ITEM") onOpenStockQuery(r.id, r.title);
                        else if (r.kind === "LEDGER") { setStmtLedgerId(r.id); setStmtPage(1); }
                        else if (r.kind === "PARTY") onOpenLegacyReport("msme_update");
                        else if (r.id) onOpenVoucher(r.id, "alter");
                      }}
                      className="hover:bg-rose-50/40 cursor-pointer"
                    >
                      <td className="py-1.5 px-3 font-semibold text-slate-900 underline decoration-rose-200 underline-offset-2">{r.title}</td>
                      <td className="py-1.5 px-2 text-slate-600">{r.subText}</td>
                      <td className="py-1.5 px-2 text-center font-mono text-[10px] text-slate-500">{r.entityCode}</td>
                      <td className="py-1.5 px-2 text-center font-mono text-slate-600 whitespace-nowrap">{formatDateDdMmYy(r.date, "—")}</td>
                      <td className="py-1.5 px-3 text-right font-mono font-bold text-rose-700 whitespace-nowrap">{r.metric}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
            )}
          </div>
        </div>
      )}

      {/* ── GST LEDGER A+B+C INFRASTRUCTURE & AUTO-SELECT CONSOLE ── */}
      {gstAbcOpen && (
        <div role="dialog" aria-modal="true" aria-label="GST Ledger A+B+C Rules" className="fixed inset-0 z-[72] flex items-center justify-center bg-slate-950/55 p-3">
          <div className="w-full max-w-5xl max-h-[90vh] bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden text-xs">
            <div className="bg-[#1c1f2e] text-white px-4 py-3 flex items-center justify-between gap-2">
              <div>
                <div className="font-bold text-sm">GST Ledger A + B + C Normalization &amp; Auto-Select</div>
                <div className="text-[10px] text-slate-300 font-mono">
                  A = GST Liability (GSTR-1) / GST Credit (2A &amp; 2B) • B = CGST / SGST / IGST / CESS • C = Rate% • Original Tally name preserved
                </div>
              </div>
              <button type="button" onClick={() => setGstAbcOpen(false)} className="text-slate-300 hover:text-white">
                <X className="h-4 w-4" />
              </button>
            </div>

            {gstAbcMsg && (
              <div className="mx-4 mt-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-emerald-800 font-semibold">
                {gstAbcMsg}
              </div>
            )}

            {/* Live Auto-Select Tester */}
            <div className="px-4 py-2.5 bg-indigo-50/70 border-b border-indigo-200 flex flex-wrap items-center gap-2">
              <span className="font-bold text-[#4c3cce]">Auto-Select Tester:</span>
              <select value={gstTestPurpose} onChange={(e) => setGstTestPurpose(e.target.value as typeof gstTestPurpose)} className="rounded border border-indigo-200 bg-white px-2 py-1 font-semibold">
                <option value="GSTR1">A: GST Liability (GSTR-1)</option>
                <option value="GSTR2B">A: GST Credit (GSTR-2B)</option>
                <option value="GSTR2A">A: GST Credit (GSTR-2A)</option>
                <option value="IMPORT">A: GST Credit (Import IGST)</option>
              </select>
              <select value={gstTestHead} onChange={(e) => setGstTestHead(e.target.value as typeof gstTestHead)} className="rounded border border-indigo-200 bg-white px-2 py-1 font-semibold">
                <option value="CGST">B: CGST</option>
                <option value="SGST">B: SGST</option>
                <option value="IGST">B: IGST</option>
                <option value="CESS">B: CESS</option>
              </select>
              <select value={gstTestRate} onChange={(e) => setGstTestRate(e.target.value)} className="rounded border border-indigo-200 bg-white px-2 py-1 font-mono font-semibold">
                {["0", "1.5", "2.5", "3", "5", "6", "9", "12", "14", "18", "28", "40"].map((r) => (
                  <option key={r} value={r}>C: {r}%</option>
                ))}
              </select>
              <span className="ml-auto font-mono text-[11px] bg-white border border-indigo-200 rounded px-2.5 py-1">
                Target: <strong className="text-[#4c3cce]">{gstAbcData?.autoSelectTest?.expectedCanonical || "—"}</strong>
                {" → "}
                {gstAbcData?.autoSelectTest?.matched ? (
                  <span className="text-emerald-700 font-bold">
                    {gstAbcData.autoSelectTest.matched.name} ({gstAbcData.autoSelectTest.matched.entityCode})
                  </span>
                ) : (
                  <span className="text-amber-700 font-semibold">No exact ledger yet</span>
                )}
              </span>
            </div>

            {gstAbcData && (
              <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap gap-3 text-[11px]">
                  <span>Total: <strong className="font-mono">{gstAbcData.summary.totalGstLedgers}</strong></span>
                  <span className="text-emerald-700">Already Standard: <strong className="font-mono">{gstAbcData.summary.alreadyStandard}</strong></span>
                  <span className="text-indigo-700">Needs Rename: <strong className="font-mono">{gstAbcData.summary.needsRename}</strong></span>
                  <span className="text-amber-700">Ambiguous (Review): <strong className="font-mono">{gstAbcData.summary.ambiguousDirection}</strong></span>
                </div>
                <div className="flex items-center gap-2">
                  <label className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-700 cursor-pointer">
                    <input type="checkbox" checked={gstIncludeAmbig} onChange={(e) => setGstIncludeAmbig(e.target.checked)} />
                    Include Ambiguous
                  </label>
                  <button
                    type="button"
                    disabled={gstAbcBusy}
                    onClick={async () => {
                      setGstAbcBusy(true);
                      setGstAbcMsg(null);
                      try {
                        const res = await fetch("/api/accounting/gst-ledger-abc", {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            tenantId,
                            entityId: entityScopeIds.length === 1 ? entityScopeIds[0] : null,
                            includeAmbiguous: gstIncludeAmbig,
                            renameNames: true,
                          }),
                        });
                        const j = await res.json().catch(() => ({}));
                        if (!res.ok) throw new Error(String(j.error || "Standardization failed"));
                        setGstAbcMsg(`Done: standardized ${j.updatedMeta} GST ledgers (renamed ${j.renamed}, skipped ambiguous ${j.skippedAmbiguous}).`);
                        setRefreshTick((n) => n + 1);
                      } catch (err) {
                        setGstAbcMsg(`Error: ${err instanceof Error ? err.message : "Failed"}`);
                      } finally {
                        setGstAbcBusy(false);
                      }
                    }}
                    className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] disabled:opacity-50 px-3 py-1.5 font-bold text-white"
                  >
                    {gstAbcBusy ? "Applying..." : "Apply A+B+C to DB"}
                  </button>
                </div>
              </div>
            )}

            <div className="flex-1 overflow-y-auto p-3">
              {gstAbcLoading && !gstAbcData ? (
                <div className="py-10 text-center text-slate-500"><Loader2 className="h-5 w-5 animate-spin inline mr-2" />Scanning GST ledgers...</div>
              ) : (
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-[11px]">
                    <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                      <tr>
                        <th className="py-2 px-2 text-center">Co.</th>
                        <th className="py-2 px-2 text-left">Current / Tally Original</th>
                        <th className="py-2 px-2 text-left">A (Purpose)</th>
                        <th className="py-2 px-2 text-center">B</th>
                        <th className="py-2 px-2 text-center font-mono">C</th>
                        <th className="py-2 px-2 text-left">Canonical A+B+C Name</th>
                        <th className="py-2 px-2 text-center">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(gstAbcData?.rows ?? []).slice(0, 200).map((r) => (
                        <tr key={r.id} className={r.ambiguousDirection ? "bg-amber-50/40" : r.alreadyStandard ? "bg-emerald-50/20" : ""}>
                          <td className="py-1.5 px-2 text-center font-mono text-[10px] text-slate-500">{r.entityCode}</td>
                          <td className="py-1.5 px-2">
                            <div className="font-semibold text-slate-900">{r.currentName}</div>
                            {r.tallyOriginalName !== r.currentName && (
                              <div className="text-[10px] text-slate-400">Orig: {r.tallyOriginalName}</div>
                            )}
                          </td>
                          <td className="py-1.5 px-2 font-semibold text-indigo-800">{r.bucketA}</td>
                          <td className="py-1.5 px-2 text-center font-mono font-bold">{r.headB || "—"}</td>
                          <td className="py-1.5 px-2 text-center font-mono">{r.rateC || "—"}</td>
                          <td className="py-1.5 px-2 font-bold text-slate-900">{r.canonicalName}</td>
                          <td className="py-1.5 px-2 text-center">
                            {r.alreadyStandard ? (
                              <span className="rounded-full bg-emerald-100 text-emerald-800 px-2 py-0.5 text-[10px] font-bold">Standard</span>
                            ) : r.ambiguousDirection ? (
                              <span className="rounded-full bg-amber-100 text-amber-900 px-2 py-0.5 text-[10px] font-bold">Review</span>
                            ) : (
                              <span className="rounded-full bg-indigo-100 text-[#4c3cce] px-2 py-0.5 text-[10px] font-bold">Ready</span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── UNIFIED SAME-GSTIN CROSS-COMPANY BREAKDOWN MODAL ── */}
      {unifiedBreakdownRow && (
        <div role="dialog" aria-modal="true" aria-label="Unified Same-GSTIN Ledger Breakdown" className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/50 p-3">
          <div className="w-full max-w-4xl max-h-[88vh] bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden text-xs">
            <div className="bg-[#1c1f2e] text-white px-4 py-3 flex items-center justify-between gap-2">
              <div>
                <div className="font-bold text-sm flex items-center gap-2">
                  <span>{unifiedBreakdownRow.name}</span>
                  <span className="rounded-full bg-amber-400 text-slate-950 font-bold px-2 py-0.5 text-[10px]">★ Unified GSTIN</span>
                </div>
                <div className="text-[10px] text-emerald-300 font-mono">
                  GSTIN: {unifiedBreakdownRow.gstin} • {unifiedBreakdownRow.mergedCount} ledgers across {unifiedBreakdownRow.entityCodes?.join(", ")}
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  const ids = (unifiedBreakdownRow.members ?? []).map((m) => m.id).join(",");
                  if (ids) {
                    setStmtLedgerId(ids);
                    setStmtPage(1);
                    setStmtViewTab("vouchers");
                  }
                }}
                className="ml-auto rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-3 py-1.5 text-[11px] font-bold text-white"
              >
                View Combined Statement ({unifiedBreakdownRow.mergedCount} Co.)
              </button>
              <button type="button" onClick={() => setUnifiedBreakdownRow(null)} className="text-slate-300 hover:text-white pl-2">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 px-4 py-2.5 bg-indigo-50/50 border-b border-indigo-200">
              <div>
                <div className="text-[10px] uppercase font-bold text-slate-500">Combined Opening</div>
                <div className="font-mono font-bold text-slate-900">₹{fmtInr(unifiedBreakdownRow.openingNet)} {unifiedBreakdownRow.openingNet >= 0 ? "Dr" : "Cr"}</div>
              </div>
              <div>
                <div className="text-[10px] uppercase font-bold text-indigo-700">Combined Dr</div>
                <div className="font-mono font-bold text-[#4c3cce]">₹{fmtInr(unifiedBreakdownRow.periodDr)}</div>
              </div>
              <div>
                <div className="text-[10px] uppercase font-bold text-sky-700">Combined Cr</div>
                <div className="font-mono font-bold text-sky-700">₹{fmtInr(unifiedBreakdownRow.periodCr)}</div>
              </div>
              <div>
                <div className="text-[10px] uppercase font-bold text-emerald-700">Combined Closing</div>
                <div className="font-mono font-black text-emerald-800">₹{fmtInr(unifiedBreakdownRow.closingNet)} {unifiedBreakdownRow.closingNet >= 0 ? "Dr" : "Cr"}</div>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto p-3">
              <div className="text-[11px] text-slate-500 mb-2">Click any company ledger row below to open its full paginated SQL statement.</div>
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-[11px]">
                  <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                    <tr>
                      <th className="py-2 px-3 text-left">Company</th>
                      <th className="py-2 px-2 text-left">Ledger Name</th>
                      <th className="py-2 px-2 text-left">Group</th>
                      <th className="py-2 px-2 text-right font-mono">Opening</th>
                      <th className="py-2 px-2 text-right font-mono">Period Dr</th>
                      <th className="py-2 px-2 text-right font-mono">Period Cr</th>
                      <th className="py-2 px-3 text-right font-mono">Closing</th>
                      <th className="py-2 px-2 text-right font-mono">Vch</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(unifiedBreakdownRow.members ?? []).map((m) => (
                      <tr
                        key={m.id}
                        onClick={() => {
                          setStmtLedgerId(m.id);
                          setStmtPage(1);
                        }}
                        className="hover:bg-indigo-50/60 cursor-pointer"
                      >
                        <td className="py-1.5 px-3 font-mono font-bold text-[#4c3cce]">{m.entityCode}</td>
                        <td className="py-1.5 px-2 font-semibold text-slate-900 underline decoration-indigo-200 underline-offset-2">{m.name}</td>
                        <td className="py-1.5 px-2 text-slate-600">{m.parentGroupName}</td>
                        <td className="py-1.5 px-2 text-right font-mono">{Math.abs(m.openingNet) > 0.005 ? `${fmtInr(m.openingNet)} ${m.openingNet >= 0 ? "Dr" : "Cr"}` : "—"}</td>
                        <td className="py-1.5 px-2 text-right font-mono text-indigo-800">{m.periodDr > 0 ? fmtInr(m.periodDr) : "—"}</td>
                        <td className="py-1.5 px-2 text-right font-mono text-sky-800">{m.periodCr > 0 ? fmtInr(m.periodCr) : "—"}</td>
                        <td className={`py-1.5 px-3 text-right font-mono font-bold ${m.closingNet < -0.005 ? "text-rose-700" : "text-emerald-800"}`}>
                          {Math.abs(m.closingNet) > 0.005 ? `₹${fmtInr(m.closingNet)} ${m.closingNet >= 0 ? "Dr" : "Cr"}` : "0.00"}
                        </td>
                        <td className="py-1.5 px-2 text-right font-mono text-slate-500">{m.voucherCount}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── INLINE FAST SQL LEDGER VOUCHERS MODAL (F1 Detailed • F4 Switch Ledger • Period • Running Bal • Totals Footer) ── */}
      {stmtLedgerId && (
        <div role="dialog" aria-modal="true" aria-label="Ledger Vouchers" className="fixed inset-0 z-[75] flex flex-col bg-white">
          <div className="relative w-full h-full bg-white flex flex-col overflow-hidden text-xs">
            {/* Top Ribbon */}
            <div className="bg-[#1c1f2e] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-bold text-sm flex flex-wrap items-center gap-2">
                  <span>{stmtData?.ledger.name || "Loading ledger..."}</span>
                  {stmtData?.ledger.entityCode ? (
                    <span className="rounded bg-indigo-500/30 border border-indigo-400/40 px-1.5 py-0.5 text-[10px] font-mono">
                      {stmtData.ledger.entityCode}
                    </span>
                  ) : null}
                  {stmtData?.ledger.gstin ? (
                    <span className="rounded bg-emerald-500/20 border border-emerald-400/40 px-1.5 py-0.5 text-[10px] font-mono text-emerald-300">
                      {stmtData.ledger.gstin}
                    </span>
                  ) : null}
                </div>
                <div className="text-[10px] text-slate-300 font-mono">
                  {stmtData?.ledger.parentGroupName} •{" "}
                  {stmtAllDates ? (
                    <span className="text-emerald-300 font-bold">
                      All Dates: {formatDateDdMmYy(stmtData?.period?.from, "Start")} → {formatDateDdMmYy(stmtData?.period?.to, "Latest")}
                    </span>
                  ) : (
                    <span>
                      Period: {formatDateDdMmYy(stmtData?.period?.from || stmtFrom)} → {formatDateDdMmYy(stmtData?.period?.to || stmtTo)}
                    </span>
                  )}{" "}
                  • F1: Detailed/Condensed • F4: Switch Ledger • Esc: Back
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {onMakeEntryFromLedger && stmtData && (
                  <select
                    defaultValue=""
                    onChange={(e) => {
                      const vt = e.target.value;
                      e.target.value = "";
                      if (!vt) return;
                      onMakeEntryFromLedger({
                        voucherType: vt,
                        entityId: stmtData.ledger.entityId,
                        entityCode: stmtData.ledger.entityCode,
                        ledgerId: stmtLedgerId.split(",")[0],
                        ledgerName: stmtData.ledger.name,
                      });
                    }}
                    aria-label="Make entry from ledger statement"
                    className="rounded-lg bg-emerald-500 hover:bg-emerald-400 px-2 py-1 text-[11px] font-bold text-slate-950 cursor-pointer"
                  >
                    <option value="">+ Make Entry ▾</option>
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
                )}
                <button
                  type="button"
                  disabled={panStmtLoading || !stmtData}
                  onClick={() => {
                    if (!stmtData) return;
                    void openPanConsolidatedFromLedger({
                      gstin: stmtData.ledger.gstin,
                      partyName: stmtData.ledger.name,
                    });
                  }}
                  className="rounded-lg bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 px-2.5 py-1 text-[11px] font-bold text-slate-950 inline-flex items-center gap-1"
                  title="Aggregate ALL GSTINs & Subsidiaries sharing this 10-char PAN with FIFO payment discharge"
                >
                  {panStmtLoading ? "Loading PAN..." : "PAN All-GSTINs + FIFO"}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (!stmtData) return;
                    setHistTarget({ ids: stmtLedgerId, name: stmtData.ledger.name, entityName: stmtData.ledger.entityName, groupName: stmtData.ledger.parentGroupName });
                    setHistTab("party");
                    setHistPage(1);
                    setHistSearch("");
                  }}
                  className="rounded-lg bg-amber-500 hover:bg-amber-400 px-2.5 py-1 text-[11px] font-bold text-slate-950 inline-flex items-center gap-1"
                  title="Party-wise, Voucher-wise & Master History (Alt+H)"
                >
                  <History className="h-3 w-3" /> Alt+H History
                </button>
                <button
                  type="button"
                  onClick={() => setF4Open((v) => !v)}
                  className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-2.5 py-1 text-[11px] font-bold text-white"
                  title="Switch Ledger instantaneously (F4)"
                >
                  F4: Switch Ledger
                </button>
                <button
                  type="button"
                  onClick={() => setStmtDetailed((v) => !v)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold ${
                    stmtDetailed
                      ? "bg-amber-400 text-slate-950 border-amber-300"
                      : "bg-slate-800 text-slate-100 border-slate-600 hover:bg-slate-700"
                  }`}
                  title="Toggle Detailed split-ledger view (F1)"
                >
                  F1: {stmtDetailed ? "Condensed" : "Detailed"}
                </button>
                <button
                  type="button"
                  disabled={!stmtData || stmtData.rows.length === 0}
                  onClick={() => {
                    if (!stmtData) return;
                    const fxSummary = stmtData.activeFxSummary;
                    const useFxPdf = stmtCurrencyMode === "FOREX" && Boolean(fxSummary);
                    downloadLedgerStatementPdf({
                      companyName: stmtData.ledger.entityName || stmtData.ledger.entityCode || "EasyAccount ERP",
                      gstin: stmtData.ledger.gstin || null,
                      ledgerName: stmtData.ledger.name,
                      periodLabel: `${formatDateDdMmYy(stmtData.period?.from || stmtFrom)} to ${formatDateDdMmYy(stmtData.period?.to || stmtTo)}`,
                      currencyCode: useFxPdf ? fxSummary!.currencyCode : "INR",
                      openingBalance: useFxPdf ? fxSummary!.openingForex : stmtData.summary.openingNet,
                      closingBalance: useFxPdf ? fxSummary!.closingForex : stmtData.summary.closingNet,
                      rows: stmtData.rows.map((row) => ({
                        date: formatDateDdMmYy(row.postingDate),
                        voucherNo: row.voucherNumber,
                        voucherType: row.voucherType,
                        particulars: row.particulars || row.partyName || "",
                        debit: useFxPdf ? Number(row.forexDebit || 0) : row.debit,
                        credit: useFxPdf ? Number(row.forexCredit || 0) : row.credit,
                        narration:
                          row.currencyCode && row.currencyCode !== "INR" && (stmtCurrencyMode !== "INR" || row.forexAmount)
                            ? `[${row.currencyCode} ${fmtMoney(row.forexAmount, row.currencyCode)} @ Rs.${Number(row.exchangeRate || 1).toFixed(2)}] ${row.narration || ""}`
                            : row.narration || "",
                      })),
                    });
                  }}
                  className="rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 px-2.5 py-1 text-[11px] font-semibold text-white inline-flex items-center gap-1"
                  title="Download real A4 Ledger Statement PDF"
                >
                  <Download className="h-3 w-3" /> PDF{stmtCurrencyMode === "FOREX" && stmtData?.activeFxSummary ? ` (${stmtData.activeFxSummary.currencyCode})` : ""}
                </button>
                <button
                  type="button"
                  onClick={() =>
                    openXls({
                      mode: "ledger_statement",
                      ...(stmtLedgerId.includes(",") ? { ledgerIds: stmtLedgerId } : { ledgerId: stmtLedgerId }),
                      from: stmtFrom,
                      to: stmtTo,
                      ...(stmtAllDates ? { allDates: true } : {}),
                      ...(stmtFxOnly ? { fxOnly: true } : {}),
                      ...(stmtCurrencyFilter !== "ALL" ? { currency: stmtCurrencyFilter } : {}),
                      currencyMode: stmtCurrencyMode,
                      voucherType: stmtVType,
                      ...(stmtGstinFilter !== "ALL" ? { gstin: stmtGstinFilter } : {}),
                      search: debStmtSearch,
                    })
                  }
                  className="rounded-lg bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-white inline-flex items-center gap-1"
                  title="Download FULL end-to-end ledger as Excel (.xls)"
                >
                  <Download className="h-3 w-3" /> Excel (Full)
                </button>
                <button
                  type="button"
                  onClick={() =>
                    openCsv({
                      mode: "ledger_statement",
                      ...(stmtLedgerId.includes(",") ? { ledgerIds: stmtLedgerId } : { ledgerId: stmtLedgerId }),
                      from: stmtFrom,
                      to: stmtTo,
                      ...(stmtAllDates ? { allDates: true } : {}),
                      ...(stmtFxOnly ? { fxOnly: true } : {}),
                      ...(stmtCurrencyFilter !== "ALL" ? { currency: stmtCurrencyFilter } : {}),
                      currencyMode: stmtCurrencyMode,
                      voucherType: stmtVType,
                      ...(stmtGstinFilter !== "ALL" ? { gstin: stmtGstinFilter } : {}),
                      search: debStmtSearch,
                    })
                  }
                  className="rounded-lg bg-emerald-700 hover:bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white inline-flex items-center gap-1"
                  title="Download FULL end-to-end ledger as CSV"
                >
                  <Download className="h-3 w-3" /> CSV (Full)
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setF4Open(false);
                    setStmtLedgerId(null);
                    setStmtData(null);
                    setStmtLocalFrom(null);
                    setStmtLocalTo(null);
                    setStmtCurrencyFilter("ALL");
                  }}
                  className="rounded border border-slate-500 px-2 py-0.5 text-[11px] font-semibold text-slate-100 hover:bg-white/10 inline-flex items-center gap-1"
                  title="Back (Esc)"
                >
                  ← Back (Esc)
                </button>
              </div>
            </div>

            {/* Period + View Controls Bar */}
            <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-slate-600">Period:</span>
                {onOpenPeriodPicker && (
                  <button
                    type="button"
                    onClick={onOpenPeriodPicker}
                    className="rounded border border-indigo-400 bg-[#4c3cce] px-2 py-0.5 font-bold text-white hover:bg-[#3f31b8] inline-flex items-center gap-1 shadow-xs"
                    title='Open Smart Period Picker (F2) — e.g. type "AP 21" for 01-04-21 to 30-04-21'
                  >
                    <kbd className="rounded bg-white/20 px-1 text-[9.5px] font-mono">F2</kbd>
                    <span>{stmtAllDates ? "All Dates" : `${formatDateDdMmYy(stmtFrom)} – ${formatDateDdMmYy(stmtTo)}`}</span>
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setStmtAllDates(true);
                    setStmtLocalFrom(null);
                    setStmtLocalTo(null);
                    setStmtPage(1);
                    onChangePeriod?.(stmtFrom, stmtTo, true);
                  }}
                  className={`rounded border px-2 py-0.5 font-bold ${
                    stmtAllDates
                      ? "bg-emerald-700 text-white border-emerald-700"
                      : "bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100"
                  }`}
                >
                  All Dates (From Start)
                </button>
                <input
                  type="date"
                  value={stmtAllDates && stmtData?.period?.from ? stmtData.period.from : stmtFrom}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextVal)) return;
                    setStmtAllDates(false);
                    setStmtLocalFrom(nextVal);
                    setStmtPage(1);
                    onChangePeriod?.(nextVal, stmtTo, false);
                  }}
                  className="rounded border border-slate-300 bg-white px-2 py-0.5 font-mono text-[11px]"
                />
                <span className="text-slate-400">–</span>
                <input
                  type="date"
                  value={stmtAllDates && stmtData?.period?.to ? stmtData.period.to : stmtTo}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    if (!/^\d{4}-\d{2}-\d{2}$/.test(nextVal)) return;
                    setStmtAllDates(false);
                    setStmtLocalTo(nextVal);
                    setStmtPage(1);
                    onChangePeriod?.(stmtFrom, nextVal, false);
                  }}
                  className="rounded border border-slate-300 bg-white px-2 py-0.5 font-mono text-[11px]"
                />
                {[
                  { label: "FY 26-27", f: "2026-04-01", t: "2027-03-31" },
                  { label: "FY 25-26", f: "2025-04-01", t: "2026-03-31" },
                  { label: "25–27 (2Y)", f: "2025-04-01", t: "2027-03-31" },
                ].map((p) => (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      setStmtAllDates(false);
                      setStmtLocalFrom(p.f);
                      setStmtLocalTo(p.t);
                      setStmtPage(1);
                      onChangePeriod?.(p.f, p.t, false);
                    }}
                    className={`rounded border px-2 py-0.5 font-semibold ${
                      !stmtAllDates && stmtFrom === p.f && stmtTo === p.t
                        ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                        : "bg-white text-slate-700 border-slate-300 hover:bg-indigo-50"
                    }`}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <div className="inline-flex rounded-lg border border-slate-300 overflow-hidden bg-white">
                  <button
                    type="button"
                    onClick={() => setStmtViewTab("vouchers")}
                    className={`px-2.5 py-0.5 font-bold ${stmtViewTab === "vouchers" ? "bg-[#1c1f2e] text-white" : "text-slate-600 hover:bg-slate-50"}`}
                  >
                    Vouchers ({fmtCount(stmtData?.totalCount || 0)})
                  </button>
                  <button
                    type="button"
                    onClick={() => setStmtViewTab("months")}
                    className={`px-2.5 py-0.5 font-bold ${stmtViewTab === "months" ? "bg-[#1c1f2e] text-white" : "text-slate-600 hover:bg-slate-50"}`}
                  >
                    Month-Wise ({stmtData?.monthlySummary?.length || 0})
                  </button>
                </div>
                <label className="inline-flex items-center gap-1 cursor-pointer font-semibold text-slate-700">
                  <input type="checkbox" checked={stmtShowNarration} onChange={(e) => setStmtShowNarration(e.target.checked)} />
                  Narrations
                </label>
                <label className="inline-flex items-center gap-1 cursor-pointer font-semibold text-slate-700">
                  <input type="checkbox" checked={stmtShowRunning} onChange={(e) => setStmtShowRunning(e.target.checked)} />
                  Running Bal
                </label>
              </div>
            </div>

            {/* Dynamic Voucher Type Filter Chips (ONLY active types in period + exact counts) + In-Ledger Search Bar */}
            <div className="px-4 py-1.5 bg-white border-b border-slate-200 flex flex-wrap items-center gap-1.5 text-[10px]">
              {(() => {
                const counts = stmtData?.voucherTypeCounts || {};
                const allCnt =
                  typeof stmtData?.allTypesCount === "number"
                    ? stmtData.allTypesCount
                    : Object.values(counts).reduce((s, n) => s + Number(n || 0), 0);
                const canonicalOrder = [
                  "SALES",
                  "PURCHASE",
                  "RECEIPT",
                  "PAYMENT",
                  "JOURNAL",
                  "CONTRA",
                  "CREDIT_NOTE",
                  "DEBIT_NOTE",
                  "OPENING",
                  "PHYSICAL_STOCK",
                  "STOCK_JOURNAL",
                  "MANUFACTURING",
                  "PAYROLL",
                ];
                const extraTypes = Object.keys(counts).filter((k) => !canonicalOrder.includes(k) && counts[k] > 0).sort();
                const activeTypes = [...canonicalOrder, ...extraTypes].filter(
                  (vt) => (counts[vt] || 0) > 0 || stmtVType === vt
                );
                return (
                  <>
                    <button
                      type="button"
                      onClick={() => { setStmtVType("ALL"); setStmtPage(1); }}
                      className={`rounded-full border px-2.5 py-0.5 font-bold transition ${
                        stmtVType === "ALL"
                          ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                          : "bg-slate-50 text-slate-700 border-slate-200 hover:border-indigo-300"
                      }`}
                    >
                      All Types{stmtData ? ` (${fmtCount(allCnt)})` : ""}
                    </button>
                    {activeTypes.map((vt) => {
                      const cnt = counts[vt] || 0;
                      return (
                        <button
                          key={vt}
                          type="button"
                          onClick={() => { setStmtVType(vt); setStmtPage(1); }}
                          className={`rounded-full border px-2.5 py-0.5 font-bold transition inline-flex items-center gap-1 ${
                            stmtVType === vt
                              ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                              : "bg-slate-50 text-slate-700 border-slate-200 hover:border-indigo-300"
                          }`}
                        >
                          <span>{vt.replace(/_/g, " ")}</span>
                          <span
                            className={`rounded-full px-1.5 py-[1px] font-mono text-[9.5px] ${
                              stmtVType === vt ? "bg-white/20 text-white" : "bg-indigo-50 text-[#4c3cce]"
                            }`}
                          >
                            {fmtCount(cnt)}
                          </span>
                        </button>
                      );
                    })}
                  </>
                );
              })()}
                <select
                  value={stmtGstinFilter}
                  aria-label="Filter ledger by GSTIN"
                  onChange={(e) => { setStmtGstinFilter(e.target.value); setStmtPage(1); }}
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-mono font-bold transition ${
                    stmtGstinFilter !== "ALL"
                      ? "border-emerald-600 bg-emerald-600 text-white"
                      : "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100"
                  }`}
                  title="Filter transactions (Sales, Purchase, Journal, etc.) by party GSTIN"
                >
                  <option value="ALL">All GSTINs ({fmtCount(stmtData?.allGstinsCount || 0)})</option>
                  {(stmtData?.availableGstins || []).map((g) => (
                    <option key={g.gstin} value={g.gstin}>
                      {g.gstin} ({fmtCount(g.count)})
                    </option>
                  ))}
                  {(stmtData?.unregGstinCount || 0) > 0 && (
                    <option value="UNREG">No GSTIN / Unreg ({fmtCount(stmtData?.unregGstinCount || 0)})</option>
                  )}
                </select>
              {(stmtFxOnly || (stmtData?.summary.fxLineCount ?? 0) > 0 || (stmtData?.availableCurrencies?.length ?? 0) > 0) && (
                <button
                  type="button"
                  onClick={() => { setStmtFxOnly((v) => !v); setStmtPage(1); }}
                  className={`rounded-full border px-2 py-0.5 font-bold transition ${
                    stmtFxOnly
                      ? "bg-amber-500 text-slate-950 border-amber-500"
                      : "bg-amber-50 text-amber-900 border-amber-300 hover:bg-amber-100"
                  }`}
                  title="Show only foreign-currency (USD / EUR / GBP / CNY / AED) entries"
                >
                  FX Only{stmtData?.summary.fxLineCount ? ` (${fmtCount(stmtData.summary.fxLineCount)})` : ""}
                </button>
              )}
              <div className="inline-flex items-center rounded-full border border-indigo-300 bg-indigo-50/70 p-0.5 text-[10px] font-bold">
                {(["INR", "FOREX", "BOTH"] as const).map((cm) => {
                  const primaryFx = stmtData?.activeFxSummary?.currencyCode || stmtData?.availableCurrencies?.[0] || "FX";
                  const label = cm === "INR" ? "₹ INR" : cm === "FOREX" ? `🌐 ${primaryFx}` : `₹+${primaryFx}`;
                  return (
                    <button
                      key={cm}
                      type="button"
                      onClick={() => {
                        setStmtCurrencyMode(cm);
                        if (cm === "FOREX" && stmtCurrencyFilter === "INR") setStmtCurrencyFilter("ALL");
                        if (cm === "INR" && stmtCurrencyFilter !== "ALL" && stmtCurrencyFilter !== "INR") {
                          setStmtCurrencyFilter("ALL");
                        }
                        setStmtPage(1);
                      }}
                      className={`rounded-full px-2 py-0.5 transition ${
                        stmtCurrencyMode === cm
                          ? "bg-[#4c3cce] text-white shadow-sm"
                          : "text-indigo-900 hover:bg-indigo-100"
                      }`}
                      title={
                        cm === "INR"
                          ? "View Ledger in Base Currency (INR ₹)"
                          : cm === "FOREX"
                            ? "View Ledger purely in Other / Foreign Currency"
                            : "View INR and Foreign Currency side-by-side"
                      }
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
              <select
                value={stmtCurrencyFilter}
                aria-label="Filter ledger by currency"
                onChange={(e) => {
                  const val = e.target.value;
                  setStmtCurrencyFilter(val);
                  if (val !== "ALL" && val !== "INR" && stmtCurrencyMode === "INR") {
                    setStmtCurrencyMode("FOREX");
                  } else if (val === "INR") {
                    setStmtCurrencyMode("INR");
                  }
                  setStmtPage(1);
                }}
                className="rounded-full border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-bold text-slate-800"
                title="Select specific currency to view this ledger in"
              >
                <option value="ALL">All Currencies</option>
                <option value="INR">INR (₹)</option>
                {Array.from(new Set([...(stmtData?.availableCurrencies || []), "USD", "CNY", "EUR", "GBP", "AED", "JPY", "SGD"])).map((cur) => {
                  const hit = stmtData?.currencySummary?.find((c) => c.currencyCode === cur);
                  return (
                    <option key={cur} value={cur}>
                      {cur} ({currencySymbol(cur).trim()}){hit ? ` — ${hit.allTimeFxCount}` : ""}
                    </option>
                  );
                })}
              </select>
              <div className="relative ml-auto min-w-[200px] flex-1 max-w-[280px]">
                <Search className="h-3 w-3 text-slate-400 absolute left-2 top-1.5" />
                <input
                  value={stmtSearch}
                  onChange={(e) => { setStmtSearch(e.target.value); setStmtPage(1); }}
                  placeholder="Filter vch no, party, narration..."
                  className="w-full rounded-lg border border-slate-300 pl-6 pr-6 py-0.5 text-[11px]"
                />
                {stmtSearch && (
                  <button type="button" onClick={() => { setStmtSearch(""); setStmtPage(1); }} className="absolute right-1.5 top-1 text-slate-400 hover:text-slate-700">
                    <X className="h-3 w-3" />
                  </button>
                )}
              </div>
            </div>

            {/* F4 Floating Fuzzy Switch-Ledger Picker */}
            {f4Open && (
              <div className="absolute right-4 top-14 z-30 w-full max-w-md rounded-xl border-2 border-[#4c3cce] bg-white shadow-2xl overflow-hidden">
                <div className="px-3 py-2 bg-indigo-50 border-b border-indigo-200 flex items-center justify-between gap-2">
                  <span className="font-bold text-[#4c3cce] text-[11px]">Name of Ledger — Fuzzy Switch ({f4Total})</span>
                  <button type="button" onClick={() => setF4Open(false)} className="text-slate-500 hover:text-slate-800">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                <div className="p-2 border-b border-slate-200">
                  <input
                    autoFocus
                    value={f4Search}
                    onChange={(e) => setF4Search(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setF4Idx((i) => Math.min(f4Items.length - 1, i + 1));
                      } else if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setF4Idx((i) => Math.max(0, i - 1));
                      } else if (e.key === "Enter" && f4Items[f4Idx]) {
                        e.preventDefault();
                        setStmtLedgerId(f4Items[f4Idx].id);
                        setStmtCurrencyFilter("ALL");
                        setStmtPage(1);
                        setF4Open(false);
                        setF4Search("");
                      }
                    }}
                    placeholder="Type ledger name, typo, initials, GSTIN..."
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs focus:border-[#4c3cce] outline-none"
                  />
                </div>
                <div className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                  {f4Loading && f4Items.length === 0 ? (
                    <div className="py-6 text-center text-slate-500">Searching...</div>
                  ) : f4Items.length === 0 ? (
                    <div className="py-6 text-center text-slate-400">No ledgers match &ldquo;{f4Search}&rdquo;.</div>
                  ) : (
                    f4Items.map((it, idx) => (
                      <button
                        key={it.id}
                        type="button"
                        onClick={() => {
                          setStmtLedgerId(it.id);
                          setStmtCurrencyFilter("ALL");
                          setStmtPage(1);
                          setF4Open(false);
                          setF4Search("");
                        }}
                        className={`w-full px-3 py-1.5 text-left flex items-center justify-between gap-2 ${
                          idx === f4Idx ? "bg-[#4c3cce] text-white" : "hover:bg-indigo-50"
                        }`}
                      >
                        <div className="min-w-0">
                          <div className="font-semibold truncate">{it.name}</div>
                          <div className={`text-[10px] truncate ${idx === f4Idx ? "text-indigo-100" : "text-slate-500"}`}>
                            {it.groupName}{it.gstin ? ` • ${it.gstin}` : ""}
                          </div>
                        </div>
                        <span className={`text-[10px] font-mono shrink-0 ${idx === f4Idx ? "text-indigo-100" : "text-slate-400"}`}>
                          {it.entityCode}
                        </span>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* Main Scrollable Voucher / Month-Wise Table */}
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {stmtLoading && !stmtData ? (
                <div className="py-10 text-center text-slate-500"><Loader2 className="h-5 w-5 animate-spin inline mr-2" />Loading ledger vouchers...</div>
              ) : stmtData && stmtViewTab === "months" ? (() => {
                const fxSum = stmtData.activeFxSummary;
                const showPureFx = stmtCurrencyMode === "FOREX" && Boolean(fxSum);
                const showBothFx = stmtCurrencyMode === "BOTH" && Boolean(fxSum);
                const fc = fxSum?.currencyCode || "USD";
                return (
                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-[11px]">
                    <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                      <tr>
                        <th className="py-2 px-3 text-left">Month</th>
                        <th className="py-2 px-2 text-right font-mono">Vouchers</th>
                        <th className="py-2 px-2 text-right font-mono">Opening{showPureFx ? ` (${fc})` : ""}</th>
                        <th className="py-2 px-2 text-right font-mono">Debit{showPureFx ? ` (${fc})` : ""}</th>
                        <th className="py-2 px-2 text-right font-mono">Credit{showPureFx ? ` (${fc})` : ""}</th>
                        <th className="py-2 px-3 text-right font-mono">Closing Balance{showPureFx ? ` (${fc})` : ""}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {(stmtData.monthlySummary ?? []).length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-8 text-center text-slate-400 space-y-2">
                            <div>No monthly activity in {stmtFrom} → {stmtTo}.</div>
                            {stmtData.availableRange && (
                              <button
                                type="button"
                                onClick={() => {
                                  setStmtAllDates(false);
                                  setStmtLocalFrom(stmtData.availableRange!.minDate);
                                  setStmtLocalTo(stmtData.availableRange!.maxDate);
                                  setStmtPage(1);
                                }}
                                className="rounded-lg bg-[#4c3cce] px-3 py-1 text-[11px] font-bold text-white"
                              >
                                View All {stmtData.availableRange.totalCount} Entries ({formatDateDdMmYy(stmtData.availableRange.minDate)} → {formatDateDdMmYy(stmtData.availableRange.maxDate)})
                              </button>
                            )}
                          </td>
                        </tr>
                      ) : (
                        (stmtData.monthlySummary ?? []).map((m) => (
                          <tr
                            key={m.monthKey}
                            onClick={() => {
                              const [yy, mm] = m.monthKey.split("-").map(Number);
                              const lastD = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
                              setStmtAllDates(false);
                              setStmtLocalFrom(`${m.monthKey}-01`);
                              setStmtLocalTo(`${m.monthKey}-${String(lastD).padStart(2, "0")}`);
                              setStmtPage(1);
                              setStmtViewTab("vouchers");
                            }}
                            className="hover:bg-indigo-50/60 cursor-pointer"
                          >
                            <td className="py-1.5 px-3 font-semibold text-slate-900 flex items-center gap-1">
                              <ChevronRight className="h-3.5 w-3.5 text-[#4c3cce]" /> {m.monthLabel}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono text-slate-600">{m.voucherCount}</td>
                            <td className="py-1.5 px-2 text-right font-mono">
                              {showPureFx ? fmtCurSigned(m.fxOpeningNet || 0, fc) : `${fmtInr(m.openingNet)} ${m.openingNet >= 0 ? "Dr" : "Cr"}`}
                              {showBothFx && <div className="text-[9px] text-amber-800">{fmtCurSigned(m.fxOpeningNet || 0, fc)}</div>}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono text-indigo-800">
                              {showPureFx
                                ? ((m.fxDebit || 0) > 0 ? `${currencySymbol(fc)}${fmtMoney(m.fxDebit, fc)}` : "—")
                                : (m.debit > 0 ? fmtInr(m.debit) : "—")}
                              {showBothFx && (m.fxDebit || 0) > 0 && <div className="text-[9px] text-amber-800">{currencySymbol(fc)}{fmtMoney(m.fxDebit, fc)}</div>}
                            </td>
                            <td className="py-1.5 px-2 text-right font-mono text-sky-800">
                              {showPureFx
                                ? ((m.fxCredit || 0) > 0 ? `${currencySymbol(fc)}${fmtMoney(m.fxCredit, fc)}` : "—")
                                : (m.credit > 0 ? fmtInr(m.credit) : "—")}
                              {showBothFx && (m.fxCredit || 0) > 0 && <div className="text-[9px] text-amber-800">{currencySymbol(fc)}{fmtMoney(m.fxCredit, fc)}</div>}
                            </td>
                            <td className="py-1.5 px-3 text-right font-mono font-bold">
                              {showPureFx ? fmtCurSigned(m.fxClosingNet || 0, fc) : `${fmtInr(m.closingNet)} ${m.closingNet >= 0 ? "Dr" : "Cr"}`}
                              {showBothFx && <div className="text-[9px] text-amber-800 font-semibold">{fmtCurSigned(m.fxClosingNet || 0, fc)}</div>}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
                );
              })() : stmtData ? (() => {
                const fxSum = stmtData.activeFxSummary;
                const isFxMode = stmtCurrencyMode === "FOREX";
                const isBothMode = stmtCurrencyMode === "BOTH";
                const pureFxHdr = isFxMode && Boolean(fxSum);
                const fc = fxSum?.currencyCode || "";
                const hasAnyFx = (stmtData.availableCurrencies?.length || 0) > 0;
                return (
                <>
                  {isFxMode && !hasAnyFx && (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-900">
                      No foreign-currency entries found in this ledger yet — showing INR values. Record an Import Purchase / Export / FX voucher to see live multi-currency balances.
                    </div>
                  )}
                  {isFxMode && hasAnyFx && !fxSum && (stmtData.currencySummary?.length || 0) > 1 && (
                    <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 text-[11px] text-indigo-900 flex flex-wrap items-center gap-2">
                      <span className="font-bold">Multiple currencies found:</span>
                      {(stmtData.currencySummary || []).map((cs) => (
                        <button
                          key={cs.currencyCode}
                          type="button"
                          onClick={() => { setStmtCurrencyFilter(cs.currencyCode); setStmtPage(1); }}
                          className="rounded-full border border-indigo-300 bg-white px-2 py-0.5 font-mono font-bold hover:bg-indigo-100"
                        >
                          {cs.currencyCode}: Cl {fmtCurSigned(cs.closingForex, cs.currencyCode)}
                        </button>
                      ))}
                    </div>
                  )}
                  {renderPager(stmtPage, stmtData.totalCount, setStmtPage, stmtPageSize, setStmtPageSize, true)}
                  {stmtData.totalCount > stmtData.rows.length && (
                    <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-[11px] text-amber-900 flex flex-wrap items-center justify-between gap-2">
                      <span>
                        Showing <strong>{fmtCount(stmtData.rows.length)}</strong> of <strong>{fmtCount(stmtData.totalCount)}</strong> entries in this period. Select <strong>All (Full Period)</strong> to view all entries or use Export Excel for complete data.
                      </span>
                      {stmtPageSize < 250000 && (
                        <button
                          type="button"
                          onClick={() => { setStmtPageSize(250000); setStmtPage(1); }}
                          className="rounded bg-amber-700 px-2.5 py-0.5 font-bold text-white hover:bg-amber-800"
                        >
                          Load Full Period
                        </button>
                      )}
                    </div>
                  )}
                  {vchModalMsg && (
                    <div
                      className={`rounded-lg border px-3 py-1.5 text-[11px] flex items-center justify-between ${
                        vchModalMsg.kind === "err"
                          ? "bg-rose-50 border-rose-200 text-rose-800"
                          : "bg-emerald-50 border-emerald-200 text-emerald-800"
                      }`}
                    >
                      <span>{vchModalMsg.text}</span>
                      <button type="button" onClick={() => setVchModalMsg(null)} className="font-bold">×</button>
                    </div>
                  )}
                  <div className="overflow-x-auto rounded-xl border border-slate-200">
                    <table className="w-full text-[11px]">
                      <thead className="bg-slate-100 border-b border-slate-200 text-slate-700 sticky top-0">
                        <tr>
                          <th className="py-2 px-2.5 text-left font-mono">Date</th>
                          {stmtData.isCombined && <th className="py-2 px-2 text-center font-mono">Co.</th>}
                          <th className="py-2 px-2 text-left">Particulars</th>
                          <th className="py-2 px-2 text-left">Vch Type</th>
                          <th className="py-2 px-2 text-left font-mono">Vch No.</th>
                          <th className="py-2 px-2 text-right font-mono">Debit{pureFxHdr ? ` (${fc})` : isBothMode ? " (₹ / FX)" : ""}</th>
                          <th className="py-2 px-2 text-right font-mono">Credit{pureFxHdr ? ` (${fc})` : isBothMode ? " (₹ / FX)" : ""}</th>
                          {stmtShowRunning && <th className="py-2 px-2.5 text-right font-mono">Balance{pureFxHdr ? ` (${fc})` : isBothMode ? " (₹ / FX)" : ""}</th>}
                          <th className="py-2 px-2 text-right font-mono whitespace-nowrap">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {/* Opening Balance top row */}
                        <tr className="bg-amber-50/60 font-semibold">
                          <td className="py-1.5 px-2.5 font-mono text-slate-600">{formatDateDdMmYy(stmtData.period?.from || stmtFrom)}</td>
                          {stmtData.isCombined && <td />}
                          <td className="py-1.5 px-2 text-slate-900 italic" colSpan={3}>Opening Balance</td>
                          <td className="py-1.5 px-2 text-right font-mono text-indigo-800 whitespace-nowrap">
                            {pureFxHdr
                              ? (fxSum!.openingForex > 0.0001 ? `${currencySymbol(fc)}${fmtMoney(fxSum!.openingForex, fc)}` : "")
                              : (stmtData.summary.openingNet > 0.005 ? fmtInr(stmtData.summary.openingNet) : "")}
                            {isBothMode && fxSum && fxSum.openingForex > 0.0001 && (
                              <div className="text-[9px] text-amber-800">{currencySymbol(fc)}{fmtMoney(fxSum.openingForex, fc)}</div>
                            )}
                          </td>
                          <td className="py-1.5 px-2 text-right font-mono text-sky-800 whitespace-nowrap">
                            {pureFxHdr
                              ? (fxSum!.openingForex < -0.0001 ? `${currencySymbol(fc)}${fmtMoney(fxSum!.openingForex, fc)}` : "")
                              : (stmtData.summary.openingNet < -0.005 ? fmtInr(stmtData.summary.openingNet) : "")}
                            {isBothMode && fxSum && fxSum.openingForex < -0.0001 && (
                              <div className="text-[9px] text-amber-800">{currencySymbol(fc)}{fmtMoney(fxSum.openingForex, fc)}</div>
                            )}
                          </td>
                          {stmtShowRunning && (
                            <td className="py-1.5 px-2.5 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                              {pureFxHdr
                                ? fmtCurSigned(fxSum!.openingForex, fc)
                                : `${fmtInr(stmtData.summary.openingNet)} ${stmtData.summary.openingNet >= 0 ? "Dr" : "Cr"}`}
                              {isBothMode && fxSum && (
                                <div className="text-[9px] text-amber-800 font-semibold">{fmtCurSigned(fxSum.openingForex, fc)}</div>
                              )}
                            </td>
                          )}
                          <td />
                        </tr>

                        {stmtData.rows.length === 0 ? (
                          <tr>
                            <td colSpan={(stmtShowRunning ? 8 : 7) + (stmtData.isCombined ? 1 : 0)} className="py-8 text-center text-slate-400 space-y-2">
                              <div>No posted entries match {formatDateDdMmYy(stmtData.period?.from || stmtFrom)} → {formatDateDdMmYy(stmtData.period?.to || stmtTo)}{stmtVType !== "ALL" ? ` (${stmtVType})` : ""}{stmtCurrencyFilter !== "ALL" ? ` [${stmtCurrencyFilter}]` : ""}.</div>
                              {stmtData.availableRange && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setStmtAllDates(false);
                                    setStmtLocalFrom(stmtData.availableRange!.minDate);
                                    setStmtLocalTo(stmtData.availableRange!.maxDate);
                                    setStmtVType("ALL");
                                    setStmtGstinFilter("ALL");
                                    setStmtCurrencyFilter("ALL");
                                    setStmtSearch("");
                                    setStmtPage(1);
                                  }}
                                  className="rounded-lg bg-[#4c3cce] px-3 py-1 text-[11px] font-bold text-white hover:bg-[#3f31b8]"
                                >
                                  View All {stmtData.availableRange.totalCount} Entries ({formatDateDdMmYy(stmtData.availableRange.minDate)} → {formatDateDdMmYy(stmtData.availableRange.maxDate)})
                                </button>
                              )}
                            </td>
                          </tr>
                        ) : (
                          stmtData.rows.map((ln, idx) => {
                            const rowIsFx = Boolean(ln.currencyCode && ln.currencyCode !== "INR");
                            const rowCur = ln.currencyCode || "INR";
                            const rowFxDr = Number(ln.forexDebit || 0);
                            const rowFxCr = Number(ln.forexCredit || 0);
                            const rowRunFx = Number(ln.runningForexBalance || 0);
                            const isRec =
                              ln.gstReconStatus === "RECONCILED" || ln.gstReconStatus === "MATCHED";
                            return (
                            <tr
                              key={ln.lineId}
                              onClick={() => onOpenVoucher(ln.voucherId, "alter")}
                              onMouseEnter={() => setStmtRowIdx(idx)}
                              className={`cursor-pointer align-top ${
                                idx === stmtRowIdx
                                  ? "bg-indigo-100/75"
                                  : isRec
                                    ? "bg-emerald-50/50 hover:bg-emerald-100/60"
                                    : "hover:bg-indigo-50/60"
                              }`}
                            >
                              <td className="py-1.5 px-2.5 font-mono whitespace-nowrap">{formatDateDdMmYy(ln.postingDate)}</td>
                              {stmtData.isCombined && (
                                <td className="py-1.5 px-2 text-center font-mono text-[10px] font-bold text-[#4c3cce] whitespace-nowrap">
                                  {ln.entityCode}
                                </td>
                              )}
                              <td className="py-1.5 px-2 text-slate-900 max-w-[340px]">
                                <div className="font-semibold truncate">
                                  {stmtDetailed && ln.splitLines && ln.splitLines.length > 1
                                    ? "(as per details)"
                                    : ln.particulars || ln.partyName || "—"}
                                </div>
                                {ln.partyGstin && ln.partyGstin.length === 15 && ((stmtData.availableGstins?.length || 0) > 1 || stmtGstinFilter !== "ALL") && (
                                  <div className="text-[9.5px] font-mono text-emerald-700 font-semibold">
                                    GSTIN: {ln.partyGstin}
                                  </div>
                                )}
                                {stmtDetailed && ln.splitLines && ln.splitLines.length > 0 && (
                                  <div className="mt-1 space-y-0.5 pl-2 border-l-2 border-indigo-200 text-[10px]">
                                    {ln.splitLines.map((sp, si) => (
                                      <div key={si} className="flex items-center justify-between gap-2 text-slate-600">
                                        <span className="truncate">{sp.accountName}</span>
                                        <span className="font-mono whitespace-nowrap">
                                          {sp.debit > 0 ? `${fmtInr(sp.debit)} Dr` : `${fmtInr(sp.credit)} Cr`}
                                        </span>
                                      </div>
                                    ))}
                                  </div>
                                )}
                                {stmtShowNarration && ln.narration && (
                                  <div className="mt-0.5 text-[10px] text-slate-500 italic line-clamp-2">
                                    {ln.narration}
                                  </div>
                                )}
                              </td>
                              <td className="py-1.5 px-2 whitespace-nowrap font-medium text-slate-700">
                                <span>{ln.voucherType}</span>
                                {isRec && (
                                  <span className="ml-1.5 inline-flex items-center rounded-full border border-emerald-400 bg-emerald-600 px-1.5 py-0 text-[9px] font-bold text-white">
                                    ✓ Reconciled
                                  </span>
                                )}
                              </td>
                              <td className="py-1.5 px-2 whitespace-nowrap font-mono text-slate-500">{ln.voucherNumber}</td>
                              <td className="py-1.5 px-2 text-right font-mono text-indigo-800 whitespace-nowrap">
                                {isFxMode && rowIsFx ? (
                                  rowFxDr > 0 ? (
                                    <>
                                      <div className="font-bold text-amber-950">{currencySymbol(rowCur)}{fmtMoney(rowFxDr, rowCur)}</div>
                                      <div className="text-[9px] text-slate-500" title={ln.forexDerived ? "Computed from INR ÷ exchange rate" : "Posted forex amount"}>
                                        @ ₹{Number(ln.exchangeRate || 1).toFixed(2)}{ln.forexDerived ? " *" : ""}
                                      </div>
                                    </>
                                  ) : ""
                                ) : (
                                  <>
                                    <div>{ln.debit > 0 ? fmtInr(ln.debit) : ""}</div>
                                    {ln.debit > 0 && rowIsFx && (
                                      <div className="text-[9px] text-amber-800 font-bold bg-amber-50 border border-amber-200 rounded px-1 inline-block mt-0.5" title={ln.forexDerived ? "Computed from INR ÷ exchange rate" : "Posted forex amount"}>
                                        {currencySymbol(rowCur)}{fmtMoney(rowFxDr || ln.forexAmount, rowCur)} @ ₹{Number(ln.exchangeRate || 1).toFixed(2)}
                                      </div>
                                    )}
                                  </>
                                )}
                              </td>
                              <td className="py-1.5 px-2 text-right font-mono text-sky-800 whitespace-nowrap">
                                {isFxMode && rowIsFx ? (
                                  rowFxCr > 0 ? (
                                    <>
                                      <div className="font-bold text-amber-950">{currencySymbol(rowCur)}{fmtMoney(rowFxCr, rowCur)}</div>
                                      <div className="text-[9px] text-slate-500" title={ln.forexDerived ? "Computed from INR ÷ exchange rate" : "Posted forex amount"}>
                                        @ ₹{Number(ln.exchangeRate || 1).toFixed(2)}{ln.forexDerived ? " *" : ""}
                                      </div>
                                    </>
                                  ) : ""
                                ) : (
                                  <>
                                    <div>{ln.credit > 0 ? fmtInr(ln.credit) : ""}</div>
                                    {ln.credit > 0 && rowIsFx && (
                                      <div className="text-[9px] text-amber-800 font-bold bg-amber-50 border border-amber-200 rounded px-1 inline-block mt-0.5" title={ln.forexDerived ? "Computed from INR ÷ exchange rate" : "Posted forex amount"}>
                                        {currencySymbol(rowCur)}{fmtMoney(rowFxCr || ln.forexAmount, rowCur)} @ ₹{Number(ln.exchangeRate || 1).toFixed(2)}
                                      </div>
                                    )}
                                  </>
                                )}
                              </td>
                              {stmtShowRunning && (
                                <td className="py-1.5 px-2.5 text-right font-mono font-bold whitespace-nowrap">
                                  {isFxMode && rowIsFx ? (
                                    <span className="text-amber-950">{fmtCurSigned(rowRunFx, rowCur)}</span>
                                  ) : (
                                    <>
                                      <div>{fmtInr(ln.runningBalance)} {ln.runningBalance >= 0 ? "Dr" : "Cr"}</div>
                                      {isBothMode && rowIsFx && (
                                        <div className="text-[9px] text-amber-800 font-bold">{fmtCurSigned(rowRunFx, rowCur)}</div>
                                      )}
                                    </>
                                  )}
                                </td>
                              )}
                              <td className="py-1.5 px-2 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => onOpenVoucher(ln.voucherId, "alter")}
                                    title="Alter / edit voucher"
                                    className="rounded border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce]"
                                  >
                                    Alter
                                  </button>
                                  <button
                                    type="button"
                                    disabled={vchBusyId === ln.voucherId}
                                    onClick={() => void handleRowVoucherAction("cancel", ln.voucherId, ln.voucherNumber)}
                                    title="Cancel voucher (sets CANCELLED, keeps serial for GSTR-1 Table 13)"
                                    className="rounded border border-amber-300 bg-amber-50 hover:bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 disabled:opacity-40"
                                  >
                                    Cancel
                                  </button>
                                  <button
                                    type="button"
                                    disabled={vchBusyId === ln.voucherId}
                                    onClick={() => void handleRowVoucherAction("delete", ln.voucherId, ln.voucherNumber)}
                                    title="Permanently delete voucher (requires Delete permission)"
                                    className="rounded border border-rose-300 bg-rose-50 hover:bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800 disabled:opacity-40"
                                  >
                                    Del
                                  </button>
                                </div>
                              </td>
                            </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
                );
              })() : null}
            </div>

            {/* Always-Visible Tally-Style Bottom Totals Footer (INR + Foreign Currency) */}
            {stmtData && (
              <div className="border-t-2 border-slate-300 bg-slate-100 px-4 py-2 space-y-1.5 text-[11px] font-mono">
                {!(stmtCurrencyMode === "FOREX" && stmtData.activeFxSummary) && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div className="flex items-center justify-between sm:justify-start sm:gap-3">
                      <span className="font-sans font-bold text-slate-600">Opening Balance:</span>
                      <span className="font-bold text-slate-900">
                        ₹{fmtInr(stmtData.summary.openingNet)} {stmtData.summary.openingNet >= 0 ? "Dr" : "Cr"}
                      </span>
                    </div>
                    <div className="flex items-center justify-between sm:justify-center sm:gap-4">
                      <span className="font-sans font-bold text-slate-600">Current Total:</span>
                      <span className="text-indigo-800 font-bold">Dr ₹{fmtInr(stmtData.summary.periodDr)}</span>
                      <span className="text-sky-800 font-bold">Cr ₹{fmtInr(stmtData.summary.periodCr)}</span>
                    </div>
                    <div className="flex items-center justify-between sm:justify-end sm:gap-3">
                      <span className="font-sans font-bold text-slate-700">Closing Balance:</span>
                      <span className={`font-black text-xs ${stmtData.summary.closingNet < -0.005 ? "text-rose-700" : "text-emerald-800"}`}>
                        ₹{fmtInr(stmtData.summary.closingNet)} {stmtData.summary.closingNet >= 0 ? "Dr" : "Cr"}
                      </span>
                    </div>
                  </div>
                )}
                {(stmtCurrencyMode !== "INR" || (stmtData.currencySummary?.length || 0) > 0) &&
                  (stmtData.activeFxSummary ? [stmtData.activeFxSummary] : stmtData.currencySummary || []).map((cs) => (
                    <div
                      key={cs.currencyCode}
                      className={`grid grid-cols-1 sm:grid-cols-3 gap-2 ${
                        stmtCurrencyMode === "FOREX" && stmtData.activeFxSummary
                          ? "text-amber-950"
                          : "pt-1 border-t border-amber-200/80 text-amber-900 text-[10px]"
                      }`}
                    >
                      <div className="flex items-center justify-between sm:justify-start sm:gap-3">
                        <span className="font-sans font-bold">Opening ({cs.currencyCode}):</span>
                        <span className="font-bold">{fmtCurSigned(cs.openingForex, cs.currencyCode)}</span>
                      </div>
                      <div className="flex items-center justify-between sm:justify-center sm:gap-4">
                        <span className="font-sans font-bold">Total ({cs.currencyCode}):</span>
                        <span className="font-bold">Dr {currencySymbol(cs.currencyCode)}{fmtMoney(cs.periodFxDr, cs.currencyCode)}</span>
                        <span className="font-bold">Cr {currencySymbol(cs.currencyCode)}{fmtMoney(cs.periodFxCr, cs.currencyCode)}</span>
                        <span className="font-sans text-[9px] text-amber-700">avg ₹{cs.avgRate.toFixed(2)}</span>
                      </div>
                      <div className="flex items-center justify-between sm:justify-end sm:gap-3">
                        <span className="font-sans font-bold">Closing ({cs.currencyCode}):</span>
                        <span className={`font-black ${stmtCurrencyMode === "FOREX" ? "text-xs" : ""} ${cs.closingForex < -0.0001 ? "text-rose-700" : "text-emerald-800"}`}>
                          {fmtCurSigned(cs.closingForex, cs.currencyCode)}
                        </span>
                      </div>
                    </div>
                  ))}
              </div>
            )}
          </div>
        </div>
      )}
      {/* ── ALT+H LEDGER HISTORY MODAL (PARTY-WISE • VOUCHER-WISE • MASTER AUDIT) ── */}
      {histTarget && (
        <div role="dialog" aria-modal="true" aria-label="Ledger History" className="fixed inset-0 z-[85] flex items-center justify-center bg-slate-950/60 p-2 sm:p-4">
          <div className="w-full max-w-6xl max-h-[92vh] bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden text-xs">
            <div className="bg-[#1c1f2e] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-bold text-sm flex flex-wrap items-center gap-2">
                  <History className="h-4 w-4 text-amber-400" />
                  <span>{histData?.ledger.name || histTarget.name} — History (Alt+H)</span>
                  {(histData?.ledger.entityRole === "SUBSIDIARY") && (
                    <span className="rounded bg-indigo-500/40 border border-indigo-300/40 px-1.5 py-0.5 text-[10px] font-bold">
                      Subsidiary{histData.ledger.parentEntityName ? ` of ${histData.ledger.parentEntityName.replace(" (HQ - Non-GST)", "")}` : ""}
                    </span>
                  )}
                </div>
                <div className="text-[10px] text-slate-300 font-mono">
                  {histData?.ledger.entityName || histTarget.entityName || ""} • {histData?.ledger.parentGroupName || histTarget.groupName || ""}
                  {histData?.summary?.firstDate ? ` • Span: ${histData.summary.firstDate} → ${histData.summary.lastDate}` : ""}
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {histTab !== "audit" && (
                  <>
                    <button
                      type="button"
                      onClick={() =>
                        openXls({
                          mode: "ledger_history",
                          ...(histTarget.ids.includes(",") ? { ledgerIds: histTarget.ids } : { ledgerId: histTarget.ids }),
                          view: histTab,
                          search: debHistSearch,
                        })
                      }
                      className="rounded-lg bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-[11px] font-semibold text-white inline-flex items-center gap-1"
                    >
                      <Download className="h-3 w-3" /> Excel
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        openCsv({
                          mode: "ledger_history",
                          ...(histTarget.ids.includes(",") ? { ledgerIds: histTarget.ids } : { ledgerId: histTarget.ids }),
                          view: histTab,
                          search: debHistSearch,
                        })
                      }
                      className="rounded-lg bg-emerald-700 hover:bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white inline-flex items-center gap-1"
                    >
                      <Download className="h-3 w-3" /> CSV
                    </button>
                  </>
                )}
                <button type="button" onClick={() => setHistTarget(null)} className="text-slate-300 hover:text-white pl-1" title="Close (Esc)">
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {histData?.summary && (
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 px-4 py-2 bg-indigo-50/50 border-b border-indigo-200 text-[11px]">
                <div><span className="text-[10px] font-bold uppercase text-slate-500 block">Unique Parties</span><strong className="font-mono">{fmtCount(histData.summary.uniqueParties)}</strong></div>
                <div><span className="text-[10px] font-bold uppercase text-slate-500 block">Total Vouchers</span><strong className="font-mono">{fmtCount(histData.summary.totalVouchers)}</strong> <span className="text-[9px] text-slate-500">({histData.summary.postedVouchers}P/{histData.summary.cancelledVouchers}C/{histData.summary.optionalVouchers}O)</span></div>
                <div><span className="text-[10px] font-bold uppercase text-indigo-700 block">All-Time Debit</span><strong className="font-mono text-[#4c3cce]">₹{fmtInr(histData.summary.totalDr)}</strong></div>
                <div><span className="text-[10px] font-bold uppercase text-sky-700 block">All-Time Credit</span><strong className="font-mono text-sky-700">₹{fmtInr(histData.summary.totalCr)}</strong></div>
                <div><span className="text-[10px] font-bold uppercase text-slate-500 block">Date Span</span><strong className="font-mono text-[10px]">{histData.summary.firstDate || "—"} → {histData.summary.lastDate || "—"}</strong></div>
              </div>
            )}

            <div className="px-4 py-2 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex rounded-lg border border-slate-300 bg-slate-100 p-0.5 text-[11px] font-bold">
                <button type="button" onClick={() => { setHistTab("party"); setHistPage(1); }} className={`rounded-md px-3 py-1 ${histTab === "party" ? "bg-[#4c3cce] text-white" : "text-slate-700"}`}>
                  Party-Wise ({fmtCount(histData?.partyTotalCount || 0)})
                </button>
                <button type="button" onClick={() => { setHistTab("voucher"); setHistPage(1); }} className={`rounded-md px-3 py-1 ${histTab === "voucher" ? "bg-[#4c3cce] text-white" : "text-slate-700"}`}>
                  Voucher-Wise ({fmtCount(histData?.voucherTotalCount || 0)})
                </button>
                <button type="button" onClick={() => setHistTab("audit")} className={`rounded-md px-3 py-1 ${histTab === "audit" ? "bg-[#4c3cce] text-white" : "text-slate-700"}`}>
                  Master Audit Log
                </button>
              </div>
              {histTab !== "audit" && (
                <div className="relative min-w-[200px]">
                  <Search className="h-3 w-3 text-slate-400 absolute left-2 top-1.5" />
                  <input
                    value={histSearch}
                    onChange={(e) => { setHistSearch(e.target.value); setHistPage(1); }}
                    placeholder={histTab === "party" ? "Search party or GSTIN..." : "Search voucher no, party, narration..."}
                    className="w-full rounded-lg border border-slate-300 pl-6 pr-2 py-1 text-[11px]"
                  />
                </div>
              )}
            </div>

            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {histTab === "party" ? (
                <>
                  {renderPager(histPage, histData?.partyTotalCount || 0, setHistPage, histPageSize, setHistPageSize, true)}
                  <div className="overflow-x-auto rounded-xl border border-slate-200">
                    <table className="w-full text-[11px]">
                      <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                        <tr>
                          <th className="py-2 px-3 text-left">Party / Counterparty</th>
                          <th className="py-2 px-2 text-left font-mono">GSTIN</th>
                          <th className="py-2 px-2 text-right font-mono">Vouchers</th>
                          <th className="py-2 px-2 text-left font-mono">First Date</th>
                          <th className="py-2 px-2 text-left font-mono">Last Date</th>
                          <th className="py-2 px-2 text-right font-mono">Total Dr</th>
                          <th className="py-2 px-2 text-right font-mono">Total Cr</th>
                          <th className="py-2 px-3 text-right font-mono">Net Dr/Cr</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {histLoading && !histData ? (
                          <tr><td colSpan={8} className="py-8 text-center text-slate-500"><Loader2 className="h-4 w-4 animate-spin inline mr-1.5" />Loading party-wise history...</td></tr>
                        ) : (histData?.parties?.length || 0) === 0 ? (
                          <tr><td colSpan={8} className="py-8 text-center text-slate-400">No party transactions found for this ledger.</td></tr>
                        ) : (
                          histData!.parties.map((p, pi) => (
                            <tr
                              key={`${p.partyName}-${pi}`}
                              onClick={() => { setHistTab("voucher"); setHistSearch(p.partyName); setHistPage(1); }}
                              className="hover:bg-indigo-50/70 cursor-pointer"
                              title="Click to see this party's vouchers"
                            >
                              <td className="py-1.5 px-3 font-semibold text-slate-900 underline decoration-indigo-200 underline-offset-2">{p.partyName}</td>
                              <td className="py-1.5 px-2 font-mono text-[10px] text-emerald-700">{p.partyGstin || "—"}</td>
                              <td className="py-1.5 px-2 text-right font-mono">{p.voucherCount}</td>
                              <td className="py-1.5 px-2 font-mono text-slate-600">{p.firstDate}</td>
                              <td className="py-1.5 px-2 font-mono text-slate-600">{p.lastDate}</td>
                              <td className="py-1.5 px-2 text-right font-mono text-indigo-800">{p.totalDr > 0 ? fmtInr(p.totalDr) : "—"}</td>
                              <td className="py-1.5 px-2 text-right font-mono text-sky-800">{p.totalCr > 0 ? fmtInr(p.totalCr) : "—"}</td>
                              <td className={`py-1.5 px-3 text-right font-mono font-bold ${p.netDrCr < -0.005 ? "text-rose-700" : "text-emerald-800"}`}>
                                {Math.abs(p.netDrCr) > 0.005 ? `₹${fmtInr(p.netDrCr)} ${p.netDrCr >= 0 ? "Dr" : "Cr"}` : "0.00"}
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : histTab === "voucher" ? (
                <>
                  {renderPager(histPage, histData?.voucherTotalCount || 0, setHistPage, histPageSize, setHistPageSize, true)}
                  {vchModalMsg && (
                    <div
                      className={`rounded-lg border px-3 py-1.5 text-[11px] flex items-center justify-between ${
                        vchModalMsg.kind === "err"
                          ? "bg-rose-50 border-rose-200 text-rose-800"
                          : "bg-emerald-50 border-emerald-200 text-emerald-800"
                      }`}
                    >
                      <span>{vchModalMsg.text}</span>
                      <button type="button" onClick={() => setVchModalMsg(null)} className="font-bold">×</button>
                    </div>
                  )}
                  <div className="overflow-x-auto rounded-xl border border-slate-200">
                    <table className="w-full text-[11px]">
                      <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                        <tr>
                          <th className="py-2 px-2.5 text-left font-mono">Date</th>
                          <th className="py-2 px-2 text-left font-mono">Voucher No</th>
                          <th className="py-2 px-2 text-left">Type</th>
                          <th className="py-2 px-2 text-center">Status</th>
                          <th className="py-2 px-2 text-left">Party</th>
                          <th className="py-2 px-2 text-right font-mono">Debit</th>
                          <th className="py-2 px-2 text-right font-mono">Credit</th>
                          <th className="py-2 px-2 text-left">Narration</th>
                          <th className="py-2 px-2 text-right font-mono whitespace-nowrap">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {histLoading && !histData ? (
                          <tr><td colSpan={9} className="py-8 text-center text-slate-500"><Loader2 className="h-4 w-4 animate-spin inline mr-1.5" />Loading voucher-wise history...</td></tr>
                        ) : (histData?.vouchers?.length || 0) === 0 ? (
                          <tr><td colSpan={9} className="py-8 text-center text-slate-400">No vouchers matched.</td></tr>
                        ) : (
                          histData!.vouchers.map((v) => (
                            <tr key={v.voucherId} onClick={() => onOpenVoucher(v.voucherId, "alter")} className="hover:bg-indigo-50/70 cursor-pointer">
                              <td className="py-1.5 px-2.5 font-mono whitespace-nowrap">{formatDateDdMmYy(v.postingDate)}</td>
                              <td className="py-1.5 px-2 font-mono font-bold text-[#4c3cce] whitespace-nowrap">{v.voucherNumber}</td>
                              <td className="py-1.5 px-2 whitespace-nowrap">{v.voucherType}</td>
                              <td className="py-1.5 px-2 text-center whitespace-nowrap">
                                <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${v.status === "POSTED" ? "bg-emerald-100 text-emerald-800" : v.status === "CANCELLED" ? "bg-rose-100 text-rose-800" : "bg-amber-100 text-amber-800"}`}>
                                  {v.status}
                                </span>
                              </td>
                              <td className="py-1.5 px-2 font-semibold text-slate-800 max-w-[200px] truncate">{v.partyName || "—"}</td>
                              <td className="py-1.5 px-2 text-right font-mono text-indigo-800 whitespace-nowrap">
                                <div>{v.debit > 0 ? fmtInr(v.debit) : "—"}</div>
                                {v.debit > 0 && v.currencyCode && v.currencyCode !== "INR" && (
                                  <div className="text-[9px] text-amber-800 font-bold">
                                    {v.currencyCode} {Math.abs(v.forexAmount || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} @ ₹{Number(v.exchangeRate || 1).toFixed(2)}
                                  </div>
                                )}
                              </td>
                              <td className="py-1.5 px-2 text-right font-mono text-sky-800 whitespace-nowrap">
                                <div>{v.credit > 0 ? fmtInr(v.credit) : "—"}</div>
                                {v.credit > 0 && v.currencyCode && v.currencyCode !== "INR" && (
                                  <div className="text-[9px] text-amber-800 font-bold">
                                    {v.currencyCode} {Math.abs(v.forexAmount || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} @ ₹{Number(v.exchangeRate || 1).toFixed(2)}
                                  </div>
                                )}
                              </td>
                              <td className="py-1.5 px-2 text-slate-500 max-w-[220px] truncate">{v.narration}</td>
                              <td className="py-1.5 px-2 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                                <div className="inline-flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => onOpenVoucher(v.voucherId, "alter")}
                                    title="Alter / edit voucher"
                                    className="rounded border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce]"
                                  >
                                    Alter
                                  </button>
                                  {v.status !== "CANCELLED" && (
                                    <button
                                      type="button"
                                      disabled={vchBusyId === v.voucherId}
                                      onClick={() => void handleRowVoucherAction("cancel", v.voucherId, v.voucherNumber)}
                                      title="Cancel voucher (sets CANCELLED, keeps serial for GSTR-1 Table 13)"
                                      className="rounded border border-amber-300 bg-amber-50 hover:bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 disabled:opacity-40"
                                    >
                                      Cancel
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    disabled={vchBusyId === v.voucherId}
                                    onClick={() => void handleRowVoucherAction("delete", v.voucherId, v.voucherNumber)}
                                    title="Permanently delete voucher (requires Delete permission)"
                                    className="rounded border border-rose-300 bg-rose-50 hover:bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800 disabled:opacity-40"
                                  >
                                    Del
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                <div className="space-y-2">
                  {histAuditLoading ? (
                    <div className="py-8 text-center text-slate-500"><Loader2 className="h-4 w-4 animate-spin inline mr-1.5" />Loading master audit trail...</div>
                  ) : histAuditEntries.length === 0 ? (
                    <div className="py-8 text-center text-slate-400">No master edits recorded yet for this ledger (all edits are tamper-evident logged here).</div>
                  ) : (
                    histAuditEntries.map((ev, ei) => (
                      <div key={ev.id || ei} className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="font-bold text-slate-900">{ev.action}</span>
                          <span className="font-mono text-[10px] text-slate-500">{ev.timestamp} • {ev.actorEmail}</span>
                        </div>
                        <div className="text-slate-700">{ev.summary}</div>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── PAN ERROR TOAST IF LOOKUP FAILED ── */}
      {panStmtError && !panStmtModal && (
        <div role="alert" className="fixed bottom-4 right-4 z-[90] rounded-xl border border-rose-300 bg-rose-50 px-4 py-2.5 text-xs font-semibold text-rose-800 shadow-lg flex items-center gap-2">
          <span>{panStmtError}</span>
          <button type="button" onClick={() => setPanStmtError(null)} className="text-rose-600 hover:text-rose-900">
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* ── FULL-SCREEN PAN-CONSOLIDATED (ALL GSTINs) + FIFO PAYMENT DISCHARGE MODAL ── */}
      {panStmtModal && (
        <div role="dialog" aria-modal="true" aria-label="PAN Consolidated Ledger Statement" className="fixed inset-0 z-[85] flex flex-col bg-white text-xs">
          <div className="bg-[#1c1f2e] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <div className="font-bold text-sm flex flex-wrap items-center gap-2">
                <span>{panStmtModal.canonicalName}</span>
                {panStmtModal.pan && (
                  <span className="rounded bg-cyan-500/25 border border-cyan-400/50 px-2 py-0.5 font-mono text-[10.5px] text-cyan-200">
                    PAN: {panStmtModal.pan}
                  </span>
                )}
                <span className="rounded bg-indigo-500/30 border border-indigo-400/40 px-2 py-0.5 text-[10px]">
                  {panStmtModal.subsidiaries.length} Subsidiary(ies) • {panStmtModal.gstins.length || 1} GSTIN(s)
                </span>
              </div>
              <div className="text-[10px] text-slate-300 font-mono">
                GSTINs: {panStmtModal.gstins.join(", ") || "Unregistered"} • PAN-wide FIFO Payment Discharge &amp; Rule 37 (&gt;180d) Check
              </div>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const filtered = panStmtModal.entries.filter(
                    (e) => panStmtGstinFilter === "ALL" || (e.partyGstin || "UNREGISTERED") === panStmtGstinFilter
                  );
                  const headers = ["Date", "Subsidiary", "Voucher No", "Type", "Party Ledger", "GSTIN", "Debit", "Credit", "Running Bal", "FIFO Paid", "FIFO Unpaid", "Days Old", "Rule 37 ITC Risk"];
                  const lines = [
                    headers.join(","),
                    ...filtered.map((e) => {
                      const fb = panStmtModal.fifoDischarge?.byVoucherId?.[e.voucherId];
                      return [
                        e.postingDate,
                        `[${e.companyCode}] ${e.entityName}`,
                        e.voucherNumber,
                        e.voucherType,
                        e.partyNameInSub,
                        e.partyGstin,
                        e.debit.toFixed(2),
                        e.credit.toFixed(2),
                        `${Math.abs(e.runningBalance).toFixed(2)} ${e.runningBalance >= 0 ? "Dr" : "Cr"}`,
                        fb ? fb.paidFifo.toFixed(2) : "",
                        fb ? fb.unpaidFifo.toFixed(2) : "",
                        fb ? String(fb.daysOld) : "",
                        fb && fb.itcAtRisk > 0 ? fb.itcAtRisk.toFixed(2) : "",
                      ].map(csvSafeCell).join(",");
                    }),
                  ];
                  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = `PAN_FIFO_${panStmtModal.pan || panStmtModal.canonicalName.replace(/\W+/g, "_")}${panStmtGstinFilter !== "ALL" ? `_${panStmtGstinFilter}` : ""}.csv`;
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  setTimeout(() => URL.revokeObjectURL(url), 1000);
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-3 py-1 text-[11px] font-bold text-white"
              >
                <Download className="h-3.5 w-3.5" /> CSV
              </button>
              <button
                type="button"
                onClick={() => setPanStmtModal(null)}
                className="inline-flex items-center gap-1 rounded-lg bg-slate-700 hover:bg-slate-600 px-3 py-1 text-[11px] font-bold text-white"
              >
                <X className="h-3.5 w-3.5" /> Back
              </button>
            </div>
          </div>

          {panStmtModal.gstinBreakdown && panStmtModal.gstinBreakdown.length > 0 && (
            <div className="px-4 py-2 border-b border-slate-200 bg-white flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="font-bold text-slate-600 mr-1">Filter GSTIN:</span>
              <button
                type="button"
                onClick={() => setPanStmtGstinFilter("ALL")}
                className={`rounded-full border px-2.5 py-0.5 font-semibold transition ${
                  panStmtGstinFilter === "ALL"
                    ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                    : "bg-slate-50 text-slate-700 border-slate-300 hover:border-indigo-400"
                }`}
              >
                All GSTINs (PAN Consolidated) • {panStmtModal.entries.length}
              </button>
              {panStmtModal.gstinBreakdown.map((g) => (
                <button
                  key={g.gstin}
                  type="button"
                  onClick={() => setPanStmtGstinFilter(g.gstin)}
                  className={`rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] font-semibold transition ${
                    panStmtGstinFilter === g.gstin
                      ? "bg-emerald-600 text-white border-emerald-600"
                      : "bg-white text-slate-700 border-slate-300 hover:border-emerald-400"
                  }`}
                >
                  {g.gstin} ({g.voucherCount}) • ₹{fmtInr(g.netBalance)} {g.netBalance >= 0 ? "Dr" : "Cr"}
                </button>
              ))}
            </div>
          )}

          {panStmtModal.fifoDischarge && panStmtModal.fifoDischarge.totalPurchased > 0 && (
            <div className="px-4 py-2 border-b border-slate-200 bg-slate-50 grid grid-cols-2 sm:grid-cols-5 gap-2 text-[10.5px]">
              <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                <div className="text-slate-500">Total Purchased (PAN)</div>
                <div className="font-mono font-bold text-slate-900">₹{fmtInr(panStmtModal.fifoDischarge.totalPurchased)}</div>
              </div>
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-2.5 py-1.5">
                <div className="text-emerald-800">FIFO Paid Pool</div>
                <div className="font-mono font-bold text-emerald-900">₹{fmtInr(panStmtModal.fifoDischarge.totalPaidPool)}</div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                <div className="text-slate-500">FIFO Unpaid Balance</div>
                <div className="font-mono font-bold text-slate-900">₹{fmtInr(panStmtModal.fifoDischarge.totalUnpaidFifo)}</div>
              </div>
              <div className={`rounded-lg border px-2.5 py-1.5 ${panStmtModal.fifoDischarge.overdue180BillsCount > 0 ? "border-rose-300 bg-rose-50" : "border-slate-200 bg-white"}`}>
                <div className={panStmtModal.fifoDischarge.overdue180BillsCount > 0 ? "text-rose-800 font-bold" : "text-slate-500"}>
                  &gt;180d Unpaid Bills
                </div>
                <div className={`font-mono font-bold ${panStmtModal.fifoDischarge.overdue180BillsCount > 0 ? "text-rose-700" : "text-slate-700"}`}>
                  {panStmtModal.fifoDischarge.overdue180BillsCount} • ₹{fmtInr(panStmtModal.fifoDischarge.overdue180Amount)}
                </div>
              </div>
              <div className={`rounded-lg border px-2.5 py-1.5 ${panStmtModal.fifoDischarge.itcAtRisk180 > 0 ? "border-rose-400 bg-rose-100/80" : "border-slate-200 bg-white"}`}>
                <div className={panStmtModal.fifoDischarge.itcAtRisk180 > 0 ? "text-rose-900 font-bold" : "text-slate-500"}>
                  Sec 16(2) / Rule 37 ITC Risk
                </div>
                <div className={`font-mono font-bold ${panStmtModal.fifoDischarge.itcAtRisk180 > 0 ? "text-rose-800" : "text-slate-700"}`}>
                  ₹{fmtInr(panStmtModal.fifoDischarge.itcAtRisk180)}
                </div>
              </div>
            </div>
          )}

          <div className="flex-1 overflow-auto">
            <table className="w-full text-xs">
              <thead className="sticky top-0 bg-slate-100 border-b border-slate-200 text-slate-700 font-semibold text-left">
                <tr>
                  <th className="py-2 px-3">Date</th>
                  <th className="py-2 px-3">Subsidiary</th>
                  <th className="py-2 px-3">Voucher No</th>
                  <th className="py-2 px-3">Type</th>
                  <th className="py-2 px-3">Party Ledger / GSTIN / FIFO Status</th>
                  <th className="py-2 px-3 text-right">Debit (₹)</th>
                  <th className="py-2 px-3 text-right">Credit (₹)</th>
                  <th className="py-2 px-3 text-right">PAN Running Bal</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                <tr className="bg-amber-50/50 font-semibold">
                  <td colSpan={7} className="py-2 px-3 text-slate-700">
                    Combined Opening Balance Across {panStmtModal.subsidiaries.length} Subsidiary(ies)
                  </td>
                  <td className="py-2 px-3 text-right font-mono">
                    ₹{fmtInr(panStmtModal.openingBalance)} {panStmtModal.openingBalance >= 0 ? "Dr" : "Cr"}
                  </td>
                </tr>
                {panStmtModal.entries
                  .filter((e) => panStmtGstinFilter === "ALL" || (e.partyGstin || "UNREGISTERED") === panStmtGstinFilter)
                  .map((e) => {
                    const fb = panStmtModal.fifoDischarge?.byVoucherId?.[e.voucherId];
                    return (
                      <tr
                        key={`${e.voucherId}_${e.entityId}`}
                        onClick={() => e.voucherId && onOpenVoucher(e.voucherId, "alter")}
                        className={`cursor-pointer ${fb?.isOver180Days ? "bg-rose-50/75 hover:bg-rose-100/70" : "hover:bg-indigo-50/40"}`}
                      >
                        <td className="py-2 px-3 font-mono whitespace-nowrap">{formatDateDdMmYy(e.postingDate)}</td>
                        <td className="py-2 px-3 font-semibold text-[#4c3cce] whitespace-nowrap">[{e.companyCode}] {e.entityName}</td>
                        <td className="py-2 px-3 font-mono whitespace-nowrap underline decoration-indigo-200">{e.voucherNumber}</td>
                        <td className="py-2 px-3 whitespace-nowrap">{e.voucherType}</td>
                        <td className="py-2 px-3">
                          <div className="font-medium text-slate-800">{e.partyNameInSub}</div>
                          <div className="flex flex-wrap items-center gap-1 mt-0.5">
                            {e.partyGstin && <span className="font-mono text-[10px] text-slate-500">{e.partyGstin}</span>}
                            {fb && (
                              fb.unpaidFifo <= 1 ? (
                                <span className="rounded bg-emerald-100 px-1.5 py-0.2 text-[9.5px] font-bold text-emerald-800">FIFO Paid ✓</span>
                              ) : fb.isOver180Days ? (
                                <span className="rounded bg-rose-200 px-1.5 py-0.2 text-[9.5px] font-bold text-rose-900">
                                  Unpaid ₹{fmtInr(fb.unpaidFifo)} • {fb.daysOld}d (&gt;180d{fb.itcAtRisk > 0 ? ` • ITC Risk ₹${fmtInr(fb.itcAtRisk)}` : ""})
                                </span>
                              ) : (
                                <span className="rounded bg-amber-100 px-1.5 py-0.2 text-[9.5px] font-semibold text-amber-900">
                                  FIFO Open ₹{fmtInr(fb.unpaidFifo)} • {fb.daysOld}d
                                </span>
                              )
                            )}
                          </div>
                        </td>
                        <td className="py-2 px-3 text-right font-mono text-emerald-700 whitespace-nowrap">{e.debit > 0 ? fmtInr(e.debit) : "—"}</td>
                        <td className="py-2 px-3 text-right font-mono text-rose-700 whitespace-nowrap">{e.credit > 0 ? fmtInr(e.credit) : "—"}</td>
                        <td className="py-2 px-3 text-right font-mono font-bold whitespace-nowrap">
                          ₹{fmtInr(e.runningBalance)} {e.runningBalance >= 0 ? "Dr" : "Cr"}
                        </td>
                      </tr>
                    );
                  })}
              </tbody>
            </table>
          </div>

          <div className="p-3 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
            <span>
              Entries Shown: {panStmtModal.entries.filter((e) => panStmtGstinFilter === "ALL" || (e.partyGstin || "UNREGISTERED") === panStmtGstinFilter).length}
              {panStmtGstinFilter !== "ALL" ? ` (filtered: ${panStmtGstinFilter})` : " (All GSTINs)"}
            </span>
            <span className={panStmtModal.closingBalance >= 0 ? "text-emerald-700" : "text-rose-700"}>
              Group Closing Balance: ₹{fmtInr(panStmtModal.closingBalance)} {panStmtModal.closingBalance >= 0 ? "Dr (Receivable)" : "Cr (Payable)"}
            </span>
          </div>
        </div>
      )}
    </div>
  );
}
