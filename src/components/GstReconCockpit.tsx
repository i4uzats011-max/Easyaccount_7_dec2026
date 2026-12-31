"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  Calendar,
  CheckCircle2,
  CloudDownload,
  Download,
  FileCheck2,
  Filter,
  HelpCircle,
  KeyRound,
  Layers,
  Loader2,
  Menu,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Square,
  Upload,
  Wrench,
} from "lucide-react";
import { cancelOrDeleteVoucher, type VoucherRowAction } from "@/lib/voucher-actions";
import { VoucherAlterationModal } from "./VoucherAlterationModal";
import { GstMlExceptionsPanel } from "./GstMlExceptionsPanel";
import {
  GstGstr1SummaryReconCard,
  type Gstr1ExtraTablesPayload,
} from "./GstGstr1SummaryReconCard";
import { GstGstr9And9cTables } from "./GstGstr9And9cTables";
import { reconcileDocSummaries, reconcileHsnSummaries } from "@/lib/gst-summary-recon";
import {
  predictReconFieldsToHighlight,
  type ReconAlterHighlight,
} from "@/lib/gst-recon-ml";
import { csvSafeCell } from "@/lib/csv-safe";
import { formatDateDdMmYy } from "@/lib/date-format";

function suggestGstSyncFix(note: string, period: string): string {
  const s = (note || "").toLowerCase();
  if (
    s.includes("no document found") ||
    s.includes("do not have any records in gstr-2b") ||
    s.includes("no records found")
  ) {
    return "Normal NIL / Zero-invoice month (no outward sales or inward bills on GSTN for this period, e.g. just after registration). Safe to ignore — no action needed.";
  }
  if (s.includes("deactivat")) {
    return "Your GSP API provider account (or client subscription) is DEACTIVATED at the provider (check API Key Profile / Sandbox / WhiteBooks / MasterGST billing & account status). Reactivate it, or upload official Portal JSON via 'Import JSON'.";
  }
  if (s.includes("doesnt match with session") || s.includes("doesn't match with session")) {
    return "Active OTP session belongs to a DIFFERENT GSTIN. Click 'Connect OTP' for this exact company GSTIN, verify OTP, then retry.";
  }
  if (s.includes("invalid return period")) {
    const mm = Number(period.slice(0, 2));
    const yy = Number(period.slice(2, 6));
    const now = new Date(Date.now() + 5.5 * 3600 * 1000);
    const nowIdx = now.getUTCFullYear() * 12 + now.getUTCMonth();
    const pIdx = yy * 12 + (mm - 1);
    if (pIdx > nowIdx) return "Future month — GST return is not open for filing/download yet.";
    if (nowIdx - pIdx > 35) return "Older than 3 years / outside live GSTN API window — upload Portal JSON manually if needed.";
    return "Return not filed / not available on GSTN API for this period (or wrong GSTIN OTP session). Upload Portal JSON if filed.";
  }
  if (s.includes("table (must be one of")) {
    return "Fixed in server update (defaults to 'summary'). Hard refresh (Ctrl+Shift+R) and retry.";
  }
  if (s.includes("no b2b/cdnr/impg invoice rows")) {
    return "Zero invoice rows returned for this period (NIL return, not filed, or session GSTIN mismatch).";
  }
  if (s.includes("expiry duration") || s.includes("api access is not available") || s.includes("auth4033")) {
    return "On gst.gov.in → View Profile → Manage API Access → Enable API Request = Yes → set Session Duration to 30 days (NOT 6 hours!), Confirm, then click Connect OTP again.";
  }
  if (s.includes("before 082020") || s.includes("august 2020")) {
    return "GSTR-2B launched in August 2020 (082020) — periods before 082020 do not exist on GSTN. Use GSTR-2A for 072017–072020.";
  }
  if (s.includes("otp") || s.includes("session") || s.includes("unauthoriz")) {
    return "Reconnect GST Portal OTP via 'Connect OTP' (ensure gst.gov.in API Access Duration is set to 30 days).";
  }
  return "Review reason or upload official Portal JSON via 'Import JSON'.";
}
import {
  MISMATCH_CATEGORY_META,
  MISMATCH_CATEGORY_ORDER,
  type GstReconItemRow,
  type GstReconSummaryReport,
  type Gstr9And9cSummary,
  type GstReturnKind,
  type MismatchCategory,
  type ReconBucket,
} from "@/lib/gst-recon";
import {
  idxToMmYyyy,
  isoToGstDmy,
  minGstPeriodIdxFor,
  mmYyyyToIdx,
  parseGstDateToIso,
} from "@/lib/gst-reg-date";

interface GstReconCockpitProps {
  tenantId: string;
  entityId: string;
  entityName: string;
  gstin?: string | null;
  fromDate: string;
  toDate: string;
  retPeriod: string;
  onRefreshWorkspace: () => Promise<void>;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
  onCallGsp: (action: string, extra?: Record<string, unknown>) => Promise<Record<string, unknown> | null | void>;
  onOpenInStudio?: (voucherId: string, reconHighlight?: ReconAlterHighlight | null) => void;
  onOpenOtp?: () => void;
  onOpenApiSetup?: () => void;
  savedGstPortalUsername?: string;
  gstRegistrationDate?: string;
  testMode?: boolean;
  initialReturnType?: GstReturnKind;
  controlledReturnType?: GstReturnKind | "GSTR9_9C";
  onReturnTypeChange?: (next: GstReturnKind | "GSTR9_9C") => void;
  hideReturnTabs?: boolean;
}

function isoToMmYyyy(iso: string): string {
  const m = (iso || "").match(/^(\d{4})-(\d{2})-\d{2}$/);
  return m ? `${m[2]}${m[1]}` : "";
}

function isoToDmy(iso: string): string {
  return formatDateDdMmYy(iso);
}

function monthEndIso(yy: number, mm: number): string {
  const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
  return `${yy}-${String(mm).padStart(2, "0")}-${String(last).padStart(2, "0")}`;
}

function mmYyyyToLabel(mmYyyy: string): string {
  if (!/^\d{6}$/.test(mmYyyy)) return "";
  const mm = Number(mmYyyy.slice(0, 2));
  const yy = Number(mmYyyy.slice(2, 6));
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return mm >= 1 && mm <= 12 ? `${names[mm - 1]} ${yy}` : "";
}

function isRealIso(y: number, m: number, d: number): boolean {
  if (y < 2017 || y > 2035 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function parseFlexibleDateToIso(raw: string, edge: "start" | "end"): string | null {
  const s = (raw || "").trim();
  if (!s) return null;
  // YYYY-MM-DD or YYYY/MM/DD
  const ymd = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (ymd) {
    const y = Number(ymd[1]), m = Number(ymd[2]), d = Number(ymd[3]);
    return isRealIso(y, m, d) ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null;
  }
  // DD-MM-YYYY, DD/MM/YYYY, D-M-YY
  const dmy = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (dmy) {
    const d = Number(dmy[1]), m = Number(dmy[2]);
    let y = Number(dmy[3]);
    if (dmy[3].length === 2) y = y >= 70 ? 1900 + y : 2000 + y;
    return isRealIso(y, m, d) ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null;
  }
  // 8-digit DDMMYYYY
  if (/^\d{8}$/.test(s)) {
    const d = Number(s.slice(0, 2)), m = Number(s.slice(2, 4)), y = Number(s.slice(4, 8));
    return isRealIso(y, m, d) ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null;
  }
  // 6-digit MMYYYY
  if (/^\d{6}$/.test(s)) {
    const m = Number(s.slice(0, 2)), y = Number(s.slice(2, 6));
    if (y >= 2017 && y <= 2035 && m >= 1 && m <= 12) {
      return edge === "start" ? `${y}-${String(m).padStart(2, "0")}-01` : monthEndIso(y, m);
    }
    return null;
  }
  // Month name formats: "01 Apr 2026", "Apr-2026", "Apr 26"
  const months: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
  const dMonY = s.match(/^(\d{1,2})[\s-/]+([a-z]{3})[a-z]*[\s-/]+(\d{2}|\d{4})$/i);
  if (dMonY && months[dMonY[2].toLowerCase()]) {
    const d = Number(dMonY[1]), m = months[dMonY[2].toLowerCase()];
    const y = dMonY[3].length === 2 ? 2000 + Number(dMonY[3]) : Number(dMonY[3]);
    return isRealIso(y, m, d) ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}` : null;
  }
  const monY = s.match(/^([a-z]{3})[a-z]*[\s-/]+(\d{2}|\d{4})$/i);
  if (monY && months[monY[1].toLowerCase()]) {
    const m = months[monY[1].toLowerCase()];
    const y = monY[2].length === 2 ? 2000 + Number(monY[2]) : Number(monY[2]);
    if (y >= 2017 && y <= 2035) {
      return edge === "start" ? `${y}-${String(m).padStart(2, "0")}-01` : monthEndIso(y, m);
    }
  }
  return null;
}

function expandMmYyyyRange(fromStr: string, toStr: string, maxMonths = 36): string[] {
  const parse = (s: string) => {
    const clean = (s || "").replace(/\D/g, "");
    if (clean.length !== 6) return null;
    const mm = Number(clean.slice(0, 2));
    const yy = Number(clean.slice(2, 6));
    if (mm < 1 || mm > 12 || yy < 2017 || yy > 2035) return null;
    return { mm, yy, idx: yy * 12 + (mm - 1) };
  };
  const a = parse(fromStr);
  const b = parse(toStr);
  if (!a || !b) return [];
  const start = Math.min(a.idx, b.idx);
  const end = Math.min(Math.max(a.idx, b.idx), start + maxMonths - 1);
  const out: string[] = [];
  for (let i = start; i <= end; i += 1) {
    const y = Math.floor(i / 12);
    const m = (i % 12) + 1;
    out.push(`${String(m).padStart(2, "0")}${y}`);
  }
  return out;
}

function fmtInr(n: number) {
  return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const BUCKET_META: Record<
  ReconBucket,
  { label: string; badgeClass: string }
> = {
  RECONCILED: {
    label: "Matched ✓",
    badgeClass: "bg-emerald-100 text-emerald-800 border-emerald-200",
  },
  MISMATCHED: {
    label: "Tax Diff",
    badgeClass: "bg-rose-100 text-rose-800 border-rose-200",
  },
  BOOKS_ONLY: {
    label: "Only in Books",
    badgeClass: "bg-amber-100 text-amber-800 border-amber-200",
  },
  PORTAL_ONLY: {
    label: "Only on Portal",
    badgeClass: "bg-sky-100 text-sky-800 border-sky-200",
  },
  PERIOD_MISMATCH: {
    label: "Month Diff",
    badgeClass: "bg-purple-100 text-purple-800 border-purple-200",
  },
  UNCERTAIN: {
    label: "Needs Info",
    badgeClass: "bg-orange-100 text-orange-800 border-orange-300",
  },
  MASTER_CONFLICT: {
    label: "Master Issue",
    badgeClass: "bg-fuchsia-100 text-fuchsia-800 border-fuchsia-200",
  },
  EXCLUDED: {
    label: "Excluded",
    badgeClass: "bg-slate-100 text-slate-600 border-slate-200",
  },
};

export function GstReconCockpit({
  tenantId,
  entityId,
  entityName,
  gstin,
  fromDate,
  toDate,
  retPeriod,
  onRefreshWorkspace,
  onStatus,
  onError,
  onCallGsp,
  onOpenInStudio,
  onOpenOtp,
  onOpenApiSetup,
  savedGstPortalUsername = "",
  gstRegistrationDate = "",
  testMode = true,
  initialReturnType = "GSTR2B",
  controlledReturnType,
  onReturnTypeChange,
  hideReturnTabs = false,
}: GstReconCockpitProps) {
  const [entityRegDate, setEntityRegDate] = useState<string>(() => parseGstDateToIso(gstRegistrationDate) || "");
  const [editingRegDate, setEditingRegDate] = useState(false);
  const [regDateDraft, setRegDateDraft] = useState("");
  const [regDateBusy, setRegDateBusy] = useState(false);
  const [regClampNotice, setRegClampNotice] = useState<string | null>(null);
  const fromDatePickerRef = useRef<HTMLInputElement | null>(null);
  const toDatePickerRef = useRef<HTMLInputElement | null>(null);
  const regDatePickerRef = useRef<HTMLInputElement | null>(null);
  const openNativePicker = (el: HTMLInputElement | null) => {
    if (!el) return;
    try {
      if (typeof (el as HTMLInputElement & { showPicker?: () => void }).showPicker === "function") {
        (el as HTMLInputElement & { showPicker: () => void }).showPicker();
        return;
      }
    } catch {
      // Fallback below
    }
    el.focus();
    el.click();
  };
  useEffect(() => {
    const clean = parseGstDateToIso(gstRegistrationDate) || "";
    setEntityRegDate(clean);
  }, [gstRegistrationDate, entityId]);
  const [returnType, setReturnType] = useState<GstReturnKind | "GSTR9_9C">(
    controlledReturnType ?? initialReturnType
  );
  const [showInlineFilters, setShowInlineFilters] = useState(false);
  // Default TRUE so every official GSTN table (4A -> 4B -> 5 -> 6A -> 7 -> 8 -> 9A -> 9B -> 11 -> 12 HSN -> 13 Docs) shows in numerical order!
  const [showEmptySections, setShowEmptySections] = useState(true);
  const [summaryDrillTab, setSummaryDrillTab] = useState<"HSN" | "DOCS" | "NIL" | "TABLES" | null>(null);

  useEffect(() => {
    if (controlledReturnType && controlledReturnType !== returnType) {
      setReturnType(controlledReturnType);
      setSectionFilter("ALL");
      setCategoryFilter("ALL");
      setBucketFilter("ALL");
      setReconStage("summary");
      setSearchQuery("");
      setShowInlineFilters(false);
    }
  }, [controlledReturnType, returnType]);
  const [report, setReport] = useState<GstReconSummaryReport | null>(null);
  const [gstr9And9c, setGstr9And9c] = useState<Gstr9And9cSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [bucketFilter, setBucketFilter] = useState<ReconBucket | "ALL" | "NOT_MATCHED">("ALL");
  const [categoryFilter, setCategoryFilter] = useState<MismatchCategory | "ALL">("ALL");
  const [partySortMode, setPartySortMode] = useState<"MISMATCH" | "VARIANCE" | "TAX" | "NAME">("MISMATCH");
  const [sectionFilter, setSectionFilter] = useState<string>("ALL");
  const [reconStage, setReconStage] = useState<"periods" | "summary" | "party" | "voucher">("summary");
  const [selectedPartyLabel, setSelectedPartyLabel] = useState<string | null>(null);
  const [focusedRowIdx, setFocusedRowIdx] = useState<number>(0);
  const stageHistoryRef = useRef<
    Array<{
      stage: "periods" | "summary" | "party" | "voucher";
      sectionFilter: string;
      bucketFilter: ReconBucket | "ALL" | "NOT_MATCHED";
      categoryFilter: MismatchCategory | "ALL";
      searchQuery: string;
      registerViewMode: "party" | "voucher";
      selectedPartyLabel: string | null;
    }>
  >([]);
  const [periodFilter, setPeriodFilter] = useState<string>("ALL");
  const [allPeriodsMode, setAllPeriodsMode] = useState(false);
  const [customFrom, setCustomFrom] = useState<string | null>(null);
  const [customTo, setCustomTo] = useState<string | null>(null);
  const [customFromDraft, setCustomFromDraft] = useState<string>(() => fromDate);
  const [customToDraft, setCustomToDraft] = useState<string>(() =>
    toDate > new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10)
      ? new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10)
      : toDate
  );
  const todayIstClamp = useMemo(
    () => new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10),
    []
  );
  const effectiveFrom = customFrom ?? fromDate;
  const rawEffectiveTo = customTo ?? toDate;
  const effectiveTo = rawEffectiveTo > todayIstClamp ? todayIstClamp : rawEffectiveTo;

  useEffect(() => {
    if (customFrom === null && customTo === null) {
      setCustomFromDraft(fromDate);
      setCustomToDraft(toDate > todayIstClamp ? todayIstClamp : toDate);
      setPeriodFilter("ALL");
    }
  }, [fromDate, toDate, customFrom, customTo, todayIstClamp]);
  const [availablePeriods, setAvailablePeriods] = useState<string[]>([]);
  const [staticCacheStatus, setStaticCacheStatus] = useState<{ GSTR1: string[]; GSTR2B: string[]; GSTR3B: string[] }>({
    GSTR1: [],
    GSTR2B: [],
    GSTR3B: [],
  });
  const [forceRefetchStatic, setForceRefetchStatic] = useState(false);
  const [periodSyncScope, setPeriodSyncScope] = useState<"ACTIVE" | "ALL">("ACTIVE");
  const [periodSortDir, setPeriodSortDir] = useState<"ASC" | "DESC">("ASC");
  const [searchQuery, setSearchQuery] = useState("");
  const [showExchangeDrawer, setShowExchangeDrawer] = useState(false);
  const [exchangeCycle, setExchangeCycle] = useState<
    | "ALL"
    | "ALL_PLUS_LEDGERS"
    | "GSTR1"
    | "GSTR1_EXTRAS"
    | "GSTR1A"
    | "GSTR2A"
    | "GSTR2B"
    | "GSTR3B"
    | "LEDGERS"
    | "IMS"
  >("ALL");
  const [istPeriodDefaults] = useState(() => {
    const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
    const m = ist.getUTCMonth();
    const y = ist.getUTCFullYear();
    const d = ist.getUTCDate();
    const todayIso = `${y}-${String(m + 1).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
    const fyStartY = m >= 3 ? y : y - 1;
    const prevIdx = y * 12 + m - 2;
    const last3StartIso = `${Math.floor(prevIdx / 12)}-${String((prevIdx % 12) + 1).padStart(2, "0")}-01`;
    return {
      todayIso,
      currentMmYyyy: `${String(m + 1).padStart(2, "0")}${y}`,
      currentMonthStartIso: `${y}-${String(m + 1).padStart(2, "0")}-01`,
      currentMonthEndIso: todayIso,
      last3StartIso,
      currentFyStartIso: `${fyStartY}-04-01`,
      currentFyEndIso: `${fyStartY + 1}-03-31` > todayIso ? todayIso : `${fyStartY + 1}-03-31`,
      prevFyStartIso: `${fyStartY - 1}-04-01`,
      prevFyEndIso: `${fyStartY}-03-31`,
      currentFyStart: `04${fyStartY}`,
      currentFyEnd: `03${fyStartY + 1}`,
      prevFyStart: `04${fyStartY - 1}`,
      prevFyEnd: `03${fyStartY}`,
      fyStartY,
    };
  });
  const initFromIso = /^\d{4}-\d{2}-\d{2}$/.test(fromDate) ? fromDate : istPeriodDefaults.currentFyStartIso;
  const rawInitToIso = /^\d{4}-\d{2}-\d{2}$/.test(toDate) ? toDate : istPeriodDefaults.todayIso;
  const initToIso = rawInitToIso > istPeriodDefaults.todayIso ? istPeriodDefaults.todayIso : rawInitToIso;
  const [exchangeFromIso, setExchangeFromIso] = useState(initFromIso);
  const [exchangeToIso, setExchangeToIso] = useState(initToIso);
  const [exchangeFromText, setExchangeFromText] = useState(() => isoToDmy(initFromIso));
  const [exchangeToText, setExchangeToText] = useState(() => isoToDmy(initToIso));
  const [toClampNotice, setToClampNotice] = useState<string | null>(null);
  const exchangeFromPeriod = isoToMmYyyy(exchangeFromIso);
  const exchangeToPeriod = isoToMmYyyy(exchangeToIso);
  const fromTextValid = !exchangeFromText.trim() || Boolean(parseFlexibleDateToIso(exchangeFromText, "start"));
  const toTextValid = !exchangeToText.trim() || Boolean(parseFlexibleDateToIso(exchangeToText, "end"));
  const setExchangeDatePair = (fIso: string, tIso: string) => {
    const cappedT = tIso > istPeriodDefaults.todayIso ? istPeriodDefaults.todayIso : tIso;
    const finalF = fIso > cappedT ? cappedT : fIso;
    setToClampNotice(tIso > istPeriodDefaults.todayIso ? `End date capped to Today (${formatDateDdMmYy(istPeriodDefaults.todayIso)})` : null);
    setExchangeFromIso(finalF);
    setExchangeFromText(isoToDmy(finalF));
    setExchangeToIso(cappedT);
    setExchangeToText(isoToDmy(cappedT));
  };
  const [showApiPathGuide, setShowApiPathGuide] = useState(false);
  const [showMlExceptions, setShowMlExceptions] = useState(false);
  useEffect(() => {
    const openIfPending = () => {
      if (typeof window !== "undefined" && (window as unknown as { __erpPendingExceptionsTab?: string }).__erpPendingExceptionsTab) {
        setShowMlExceptions(true);
      }
    };
    const t = window.setTimeout(openIfPending, 0);
    window.addEventListener("erp:open-exceptions-hub", openIfPending);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener("erp:open-exceptions-hub", openIfPending);
    };
  }, []);
  const [bulkSyncing, setBulkSyncing] = useState(false);
  const [bulkProgressText, setBulkProgressText] = useState("");
  const [bulkProgressPct, setBulkProgressPct] = useState(0);
  const [bulkSubLabel, setBulkSubLabel] = useState("");
  const [bulkResults, setBulkResults] = useState<Array<{ period: string; action: string; ok: boolean; note: string }>>([]);
  const stopSyncRef = useRef(false);
  const pendingResumeSyncRef = useRef<{ periods: string[]; scope: typeof exchangeCycle } | null>(null);
  const [pendingResumeCount, setPendingResumeCount] = useState(0);
  // TallyPrime video view toggles: Party-wise (2-row Black/Blue) vs Voucher-wise (grouped categories)
  const [registerViewMode, setRegisterViewMode] = useState<"voucher" | "party">("voucher");
  const pushReconView = useCallback(() => {
    stageHistoryRef.current = [
      ...stageHistoryRef.current.slice(-20),
      {
        stage: reconStage,
        sectionFilter,
        bucketFilter,
        categoryFilter,
        searchQuery,
        registerViewMode,
        selectedPartyLabel,
      },
    ];
    setFocusedRowIdx(0);
  }, [reconStage, sectionFilter, bucketFilter, categoryFilter, searchQuery, registerViewMode, selectedPartyLabel]);
  const popReconView = useCallback(() => {
    if (summaryDrillTab !== null) {
      setSummaryDrillTab(null);
      return true;
    }
    const h = stageHistoryRef.current;
    if (h.length > 0) {
      const prev = h[h.length - 1];
      stageHistoryRef.current = h.slice(0, -1);
      setReconStage(prev.stage);
      setSectionFilter(prev.sectionFilter);
      setBucketFilter(prev.bucketFilter);
      setCategoryFilter(prev.categoryFilter);
      setSearchQuery(prev.searchQuery);
      setRegisterViewMode(prev.registerViewMode);
      setSelectedPartyLabel(prev.selectedPartyLabel);
      setFocusedRowIdx(0);
      return true;
    }
    if (reconStage === "voucher" && sectionFilter !== "ALL") {
      setReconStage("party");
      setRegisterViewMode("party");
      setSearchQuery("");
      setSelectedPartyLabel(null);
      setFocusedRowIdx(0);
      return true;
    }
    if (reconStage === "party" || reconStage === "voucher" || reconStage === "periods") {
      setReconStage("summary");
      setSectionFilter("ALL");
      setBucketFilter("ALL");
      setCategoryFilter("ALL");
      setSearchQuery("");
      setSelectedPartyLabel(null);
      setFocusedRowIdx(0);
      return true;
    }
    return false;
  }, [summaryDrillTab, reconStage, sectionFilter]);
  const [uncertainSubFilter, setUncertainSubFilter] = useState<"ALL" | "GSTIN" | "POS" | "BOE" | "MASTER" | "TAX">("ALL");
  const [statusModalRow, setStatusModalRow] = useState<GstReconItemRow | null>(null);
  const [effDateModalRow, setEffDateModalRow] = useState<GstReconItemRow | null>(null);
  const [effDateInput, setEffDateInput] = useState("");
  const [alterVoucherId, setAlterVoucherId] = useState<string | null>(null);
  const [alterModalMode, setAlterModalMode] = useState<"view" | "alter">("view");
  const [gstr3bSummaries, setGstr3bSummaries] = useState<
    Array<{
      retPeriod: string;
      fetchedAt: string;
      sha256: string;
      outwardTaxable: number;
      outwardIgst: number;
      outwardCgst: number;
      outwardSgst: number;
      outwardCess: number;
      outwardTaxTotal: number;
      rcmTaxTotal: number;
      itcAvlImpgIgst: number;
      itcAvlOtherTotal: number;
      itcRevTotal?: number;
      itcNetIgst: number;
      itcNetCgst: number;
      itcNetSgst: number;
      itcNetCess: number;
      itcNetTotal: number;
      taxPayableIgst: number;
      taxPayableCgst: number;
      taxPayableSgst: number;
      taxPaidItcTotal: number;
      taxPaidCashTotal: number;
    }>
  >([]);
  const [gstr1ExtraTables, setGstr1ExtraTables] = useState<Gstr1ExtraTablesPayload | null>(null);
  const openVoucherAlterInStudio = useCallback(
    (voucherId: string, row?: GstReconItemRow) => {
      const reconHighlight = row ? predictReconFieldsToHighlight(row) : null;
      if (onOpenInStudio) {
        onOpenInStudio(voucherId, reconHighlight);
      } else if (typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent("erp:open-voucher-in-studio", {
            detail: { voucherId, reconHighlight },
          })
        );
      } else {
        setAlterModalMode("alter");
        setAlterVoucherId(voucherId);
      }
    },
    [onOpenInStudio]
  );
  const [rowBusyId, setRowBusyId] = useState<string | null>(null);
  const [syncingVchStatuses, setSyncingVchStatuses] = useState(false);

  const effectiveMinMeta = useMemo(
    () => minGstPeriodIdxFor(exchangeCycle, entityRegDate),
    [exchangeCycle, entityRegDate]
  );

  // Keep exchangeFromIso clamped >= Reg Date and exchangeToIso strictly <= TODAY (IST)
  useEffect(() => {
    const minIso = effectiveMinMeta.minIsoDate;
    if (exchangeToIso && exchangeToIso > istPeriodDefaults.todayIso) {
      setExchangeToIso(istPeriodDefaults.todayIso);
      setExchangeToText(isoToDmy(istPeriodDefaults.todayIso));
      setToClampNotice(`End date capped to Today (${formatDateDdMmYy(istPeriodDefaults.todayIso)})`);
    }
    if (exchangeFromIso && exchangeFromIso < minIso) {
      setExchangeFromIso(minIso);
      setExchangeFromText(isoToDmy(minIso));
      if (exchangeToIso && exchangeToIso < minIso) {
        const endIsoRaw = monthEndIso(Number(minIso.slice(0, 4)), Number(minIso.slice(5, 7)));
        const endIso = endIsoRaw > istPeriodDefaults.todayIso ? istPeriodDefaults.todayIso : endIsoRaw;
        setExchangeToIso(endIso);
        setExchangeToText(isoToDmy(endIso));
      }
      if (effectiveMinMeta.source === "REG_DATE") {
        setRegClampNotice(`Start date locked to GST Registration Date (${isoToGstDmy(minIso)})`);
      }
    }
  }, [effectiveMinMeta.minIsoDate, effectiveMinMeta.source, exchangeFromIso, exchangeToIso, istPeriodDefaults.todayIso]);

  const plannedRangeMeta = useMemo(() => {
    const raw = expandMmYyyyRange(exchangeFromPeriod, exchangeToPeriod, 120);
    const nowIst = new Date(Date.now() + 5.5 * 3600 * 1000);
    const maxIdx = nowIst.getUTCFullYear() * 12 + nowIst.getUTCMonth(); // current IST month inclusive
    const launchIdx = exchangeCycle === "GSTR2B" ? 2020 * 12 + 7 : 2017 * 12 + 6;
    const regIsoClean = parseGstDateToIso(entityRegDate);
    const regIdx = regIsoClean ? Number(regIsoClean.slice(0, 4)) * 12 + (Number(regIsoClean.slice(5, 7)) - 1) : -1;
    const valid: string[] = [];
    let skippedPreLaunch = 0;
    let skippedBeforeRegDate = 0;
    let skippedFuture = 0;
    for (const p of raw) {
      const mm = Number(p.slice(0, 2));
      const yy = Number(p.slice(2, 6));
      const idx = yy * 12 + (mm - 1);
      if (idx < launchIdx) {
        skippedPreLaunch += 1;
        continue;
      }
      if (regIdx >= launchIdx && idx < regIdx) {
        skippedBeforeRegDate += 1;
        continue;
      }
      if (idx > maxIdx) {
        skippedFuture += 1;
        continue;
      }
      valid.push(p);
    }
    return { valid, skippedPreLaunch, skippedBeforeRegDate, skippedFuture };
  }, [exchangeFromPeriod, exchangeToPeriod, exchangeCycle, entityRegDate]);
  const plannedPeriods = plannedRangeMeta.valid;

  async function handleRefreshRegDate() {
    setRegDateBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/gst/reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "refresh_gst_reg_date", tenantId, entityId }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Could not fetch GST Registration Date");
      const clean = parseGstDateToIso(j.gstRegistrationDate);
      if (clean) {
        setEntityRegDate(clean);
        setRegClampNotice(null);
        onStatus(`GST Registration Date fetched & locked: ${isoToGstDmy(clean)} ✓`);
        await onRefreshWorkspace();
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to fetch GST Registration Date");
    } finally {
      setRegDateBusy(false);
    }
  }

  async function handleSaveRegDate() {
    const parsed = parseGstDateToIso(regDateDraft);
    if (!parsed) {
      onError("Enter a valid GST Registration Date on or after 01-07-2017 (DD-MM-YY or YYYY-MM-DD).");
      return;
    }
    setRegDateBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/gst/reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set_gst_reg_date", tenantId, entityId, gstRegistrationDate: parsed }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Could not save GST Registration Date");
      setEntityRegDate(parsed);
      setEditingRegDate(false);
      setRegClampNotice(null);
      onStatus(`GST Registration Date saved & locked: ${isoToGstDmy(parsed)} ✓`);
      await onRefreshWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save GST Registration Date");
    } finally {
      setRegDateBusy(false);
    }
  }

  async function runGspSyncForPeriods(
    periodsToSync: string[],
    cycleOverride?: typeof exchangeCycle
  ) {
    if (bulkSyncing) return;
    if (periodsToSync.length === 0) {
      onError("Enter valid From and To dates (e.g. 01-04-2026 to 31-12-2026).");
      return;
    }
    const effCycle = cycleOverride ?? exchangeCycle;
    const actionList: Array<{ act: string; label: string; cacheType?: GstReturnKind; extra?: Record<string, unknown> }> =
      effCycle === "ALL"
        ? [
            { act: "gstr1_fetch_all", label: "GSTR-1", cacheType: "GSTR1" },
            { act: "gstr2a_fetch_all", label: "GSTR-2A", cacheType: "GSTR2A" },
            { act: "gstr2b_fetch", label: "GSTR-2B", cacheType: "GSTR2B" },
            { act: "gstr3b_fetch", label: "GSTR-3B" },
          ]
        : effCycle === "ALL_PLUS_LEDGERS"
          ? [
              { act: "gstr1_fetch_all", label: "GSTR-1", cacheType: "GSTR1" },
              { act: "gstr2a_fetch_all", label: "GSTR-2A", cacheType: "GSTR2A" },
              { act: "gstr2b_fetch", label: "GSTR-2B", cacheType: "GSTR2B" },
              { act: "gstr3b_fetch", label: "GSTR-3B" },
              { act: "gst_ledgers_fetch", label: "Ledgers" },
            ]
          : effCycle === "GSTR1_EXTRAS"
            ? [{ act: "gstr1_fetch_extras", label: "GSTR-1 HSN/Docs/Nil" }]
            : effCycle === "GSTR1A"
              ? [{ act: "gstr1a_fetch_all", label: "GSTR-1A" }]
              : effCycle === "LEDGERS"
                ? [{ act: "gst_ledgers_fetch", label: "Cash/Credit Ledgers" }]
                : effCycle === "IMS"
                  ? [{ act: "ims_fetch", label: "IMS", extra: { rtnTyp: "GSTR2B" } }]
                  : effCycle === "GSTR2A"
                    ? [{ act: "gstr2a_fetch_all", label: "GSTR-2A", cacheType: "GSTR2A" }]
                    : effCycle === "GSTR2B"
                      ? [{ act: "gstr2b_fetch", label: "GSTR-2B", cacheType: "GSTR2B" }]
                      : effCycle === "GSTR3B"
                        ? [{ act: "gstr3b_fetch", label: "GSTR-3B" }]
                        : [{ act: "gstr1_fetch_all", label: "GSTR-1", cacheType: "GSTR1" }];

    stopSyncRef.current = false;
    setBulkSyncing(true);
    setBulkResults([]);
    onError(null);
    let okCount = 0;
    let skipCount = 0;
    let cachedCount = 0;
    let apiSavedCount = 0;
    const totalSteps = periodsToSync.length * actionList.length;
    let step = 0;
    let haltedReason = "";

    try {
      for (const p of periodsToSync) {
        if (stopSyncRef.current) {
          haltedReason = "Stopped by user.";
          break;
        }
        const mm = Number(p.slice(0, 2));
        const yy = Number(p.slice(2, 6));
        const fyStart = mm >= 4 ? yy : yy - 1;
        const fyStr = `${fyStart}-${String((fyStart + 1) % 100).padStart(2, "0")}`;
        for (const item of actionList) {
          if (stopSyncRef.current) {
            haltedReason = "Stopped by user.";
            break;
          }
          if (item.cacheType) {
            const pIdx = mmYyyyToIdx(p);
            const itemMin = minGstPeriodIdxFor(item.cacheType, entityRegDate);
            if (pIdx !== null && pIdx < itemMin.minIdx) {
              continue; // Skip before GST Registration Date or return launch date
            }
          }
          step += 1;
          setBulkProgressPct(Math.round((step / totalSteps) * 90));
          setBulkProgressText(`${item.label} — ${mmYyyyToLabel(p) || p} (${step}/${totalSteps})`);
          // Static-return API credit lock: GSTR-1, GSTR-2B, and GSTR-3B already saved & SHA-256 verified are SKIPPED unless user checks Force Re-fetch!
          // GSTR-2A is dynamic so it ALWAYS re-fetches live API.
          const staticKey =
            item.cacheType === "GSTR1"
              ? "GSTR1"
              : item.cacheType === "GSTR2B"
                ? "GSTR2B"
                : item.act === "gstr3b_fetch"
                  ? "GSTR3B"
                  : null;
          if (!forceRefetchStatic && staticKey && staticCacheStatus[staticKey].includes(p)) {
            okCount += 1;
            apiSavedCount += 1;
            setBulkResults((prev) => [
              ...prev,
              {
                period: p,
                action: item.label,
                ok: true,
                note: `✓ ${item.label} Processed — No new data found (SHA-256 intact, API call skipped)`,
              },
            ]);
            continue;
          }
          // Statutory GSTR-2B generation gate: GSTR-2B for MMYYYY generates on 14th of NEXT month!
          // Never call the paid API before it exists on GSTN.
          if (item.cacheType === "GSTR2B" && /^(0[1-9]|1[0-2])\d{4}$/.test(p)) {
            const pMm = Number(p.slice(0, 2));
            const pYy = Number(p.slice(2, 6));
            const nextY = pMm === 12 ? pYy + 1 : pYy;
            const nextM = pMm === 12 ? 1 : pMm + 1;
            const genIso = `${nextY}-${String(nextM).padStart(2, "0")}-14`;
            if (istPeriodDefaults.todayIso < genIso) {
              apiSavedCount += 1;
              setBulkResults((prev) => [
                ...prev,
                {
                  period: p,
                  action: item.label,
                  ok: true,
                  note: `⏳ Not generated yet (available from ${isoToDmy(genIso)}) — API call blocked to save credits`,
                },
              ]);
              continue;
            }
          }
          // Statutory GSTR-3B filing window gate: current unfinished month cannot be filed yet
          if (item.act === "gstr3b_fetch" && /^(0[1-9]|1[0-2])\d{4}$/.test(p)) {
            const pMm = Number(p.slice(0, 2));
            const pYy = Number(p.slice(2, 6));
            const mEndIso = monthEndIso(pYy, pMm);
            if (istPeriodDefaults.todayIso <= mEndIso) {
              apiSavedCount += 1;
              setBulkResults((prev) => [
                ...prev,
                {
                  period: p,
                  action: item.label,
                  ok: true,
                  note: `⏳ Month still active (GSTR-3B opens after ${isoToDmy(mEndIso)}) — API call blocked to save credits`,
                },
              ]);
              continue;
            }
          }

          setBulkSubLabel(
            item.act === "gstr2a_fetch_all"
              ? "B2B • B2BA • CDN • ISD • IMPG • IMPGSEZ"
              : item.act === "gstr1_fetch_all"
                ? "B2B • CDNR (9B) • B2CS • EXP (6A)"
                : testMode
                  ? "Sandbox Test Mode"
                  : "Live GSTN Portal"
          );
          const res = (await onCallGsp(item.act, { retPeriod: p, fy: fyStr, forceRefetch: forceRefetchStatic, _wantErrorDetail: true, ...(item.extra || {}) })) as Record<string, unknown> | null | undefined;
          const errMsg = res && typeof res.__gspError === "string" ? res.__gspError : "";
          const errStatus = res && typeof res.__gspStatus === "number" ? res.__gspStatus : 0;
          if (res && (res.apiCallSkipped === true || res.cached === true) && !errMsg) {
            okCount += 1;
            apiSavedCount += 1;
            setBulkResults((prev) => [
              ...prev,
              {
                period: p,
                action: item.label,
                ok: true,
                note: String(res.message || `✓ ${item.label} Processed — No new data found (API call skipped)`),
              },
            ]);
            continue;
          }
          if (!res || errMsg) {
            const detail = errMsg || "No response";
            const isAccountDeactivated = /deactivat|account\s+disabled|subscription\s+expired/i.test(detail);
            const isGstinSessionMismatch = /doesn'?t match with session|gstin.*session/i.test(detail);
            const isFatalAuth =
              isAccountDeactivated ||
              isGstinSessionMismatch ||
              errStatus === 401 ||
              errStatus === 403 ||
              /otp|not connected|session expired|invalid api key|token expired|unauthoriz/i.test(detail);
            skipCount += 1;
            setBulkResults((prev) => [...prev, { period: p, action: item.label, ok: false, note: detail }]);
            if (isFatalAuth) {
              const remainingPeriods = periodsToSync.slice(periodsToSync.indexOf(p));
              if (!isAccountDeactivated && remainingPeriods.length > 0) {
                pendingResumeSyncRef.current = { periods: remainingPeriods, scope: effCycle };
                setPendingResumeCount(remainingPeriods.length);
              }
              haltedReason = isAccountDeactivated
                ? `GSP Account Deactivated at ${p} (${item.label}): "${detail}" — Reactivate your gstinapi.in account/plan in API Key Profile, or upload offline Portal JSON via 'Import JSON'.`
                : isGstinSessionMismatch
                  ? `Stopped at ${p} (${item.label}): Active OTP session is for a different GSTIN — click 'Connect OTP' for ${gstin || entityName} first.`
                  : `Auth/OTP needed at ${p} (${item.label}): ${detail}`;
              if (!isAccountDeactivated && onOpenOtp && typeof window !== "undefined") {
                const openNow = window.confirm(
                  `${haltedReason}\n\nClick OK to open OTP verification popup now — after verifying OTP, syncing will automatically resume from ${p}.`
                );
                if (openNow) onOpenOtp();
              }
              break;
            }
            // Non-auth period error (e.g. old period >3y / not filed / no data) — skip cleanly and continue next month!
            continue;
          }
          okCount += 1;
          let note = testMode ? "Sandbox OK" : "Fetched OK";
          const dbSaved = res.dbSaved && typeof res.dbSaved === "object" ? (res.dbSaved as Record<string, unknown>) : null;
          const payload = res.gspResponse ?? res.results;
          if (!testMode && dbSaved?.summarySaved === true) {
            note = "Saved 3B Summary in DB ✓";
          } else if (!testMode && dbSaved?.persisted === true && dbSaved.table === "gst_portal_records") {
            const ins = Number(dbSaved.insertedCount || 0);
            if (ins > 0) cachedCount += ins;
            note = ins > 0 ? `Saved in DB (${ins} row(s))` : "Synced (0 invoice rows)";
          } else if (item.cacheType && payload && typeof payload === "object") {
            const cacheRes = await fetch("/api/gst/reconciliation", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                action: "import_portal_json",
                tenantId,
                entityId,
                returnType: item.cacheType,
                retPeriod: p,
                portalJson: JSON.stringify(payload),
              }),
            });
            const cj = await cacheRes.json().catch(() => ({}));
            if (cacheRes.ok) {
              const ins = Number(cj.insertedCount || 0);
              if (ins > 0) cachedCount += ins;
              note = ins > 0 ? `Cached ${ins} row(s)` : "Synced (0 invoice rows)";
            } else {
              note = `Fetched (cache skip: ${String(cj.error || cacheRes.status)})`;
            }
          }
          setBulkResults((prev) => [...prev, { period: p, action: item.label, ok: true, note }]);
        }
        if (haltedReason) break;
      }
      setBulkProgressText("Updating the GST status in the vouchers...");
      setBulkSubLabel("Syncing matched/mismatched status badges back into ERP books");
      setBulkProgressPct(95);
      await fetchReport();
      await onRefreshWorkspace();
      setBulkProgressPct(100);
      if (haltedReason) {
        onError(`${haltedReason} (Completed ${okCount}/${totalSteps} call(s), skipped ${skipCount}, cached ${cachedCount} portal row(s).)`);
      } else if (okCount === 0 && skipCount > 0) {
        onError(`Sync finished with 0/${totalSteps} successful calls (${skipCount} error/skipped). Check Sync Log CSV or use 'Import JSON'.`);
      } else {
        pendingResumeSyncRef.current = null;
        setPendingResumeCount(0);
        const labelPrefix = periodsToSync.length === 1 ? `Period ${mmYyyyToLabel(periodsToSync[0]) || periodsToSync[0]} sync done` : "Multi-period API sync done";
        onStatus(`${labelPrefix}: ${okCount}/${totalSteps} OK${apiSavedCount > 0 ? ` (${apiSavedCount} static API call(s) saved via cache)` : ""}${skipCount > 0 ? `, ${skipCount} skipped/no data` : ""}, cached ${cachedCount} portal row(s) ✓`);
      }
    } finally {
      setBulkSyncing(false);
      setBulkProgressText("");
      setBulkSubLabel("");
      setBulkProgressPct(0);
    }
  }

  // Auto-resume pending GSP sync as soon as OTP is verified in the modal
  useEffect(() => {
    const onOtpVerified = () => {
      const pending = pendingResumeSyncRef.current;
      if (!pending || pending.periods.length === 0) return;
      pendingResumeSyncRef.current = null;
      setPendingResumeCount(0);
      void runGspSyncForPeriods(pending.periods, pending.scope);
    };
    window.addEventListener("erp:gst-otp-verified", onOtpVerified);
    return () => window.removeEventListener("erp:gst-otp-verified", onOtpVerified);
  });

  async function runMultiPeriodApiImport() {
    await runGspSyncForPeriods(plannedPeriods, exchangeCycle);
  }

  async function fetchSinglePeriodData(periodMmYyyy: string) {
    if (returnType === "GSTR1A" && periodSyncScope === "ACTIVE") {
      setLoading(true);
      onError(null);
      try {
        const res = (await onCallGsp("gstr1a_fetch_all", { retPeriod: periodMmYyyy, _wantErrorDetail: true })) as Record<string, unknown> | null | undefined;
        if (!res || typeof res.__gspError === "string") {
          onError(String(res?.__gspError || "GSTR-1A fetch failed — try 'Import JSON' with official GSTR-1A JSON."));
          return;
        }
        onStatus(`GSTR-1A ${periodMmYyyy} fetched (all sections) ✓`);
        await fetchReport();
        await onRefreshWorkspace();
      } finally {
        setLoading(false);
      }
      return;
    }
    const targetCycle: "ALL" | "GSTR1" | "GSTR2A" | "GSTR2B" | "GSTR3B" =
      periodSyncScope === "ALL"
        ? "ALL"
        : returnType === "GSTR1"
          ? "GSTR1"
          : returnType === "GSTR2A"
            ? "GSTR2A"
            : returnType === "GSTR3B"
              ? "GSTR3B"
              : "GSTR2B";
    await runGspSyncForPeriods([periodMmYyyy], targetCycle);
  }

  async function syncAllVoucherStatuses() {
    if (!report || syncingVchStatuses) return;
    const updates = report.rows
      .filter((r) => Boolean(r.voucherId) && ["RECONCILED", "MISMATCHED", "PERIOD_MISMATCH", "BOOKS_ONLY"].includes(r.bucket))
      .map((r) => ({ voucherId: r.voucherId!, status: r.bucket }));
    if (updates.length === 0) {
      onStatus("No reconciled/mismatched voucher statuses to update yet.");
      return;
    }
    setSyncingVchStatuses(true);
    try {
      const res = await fetch("/api/gst/reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "sync_voucher_statuses", tenantId, entityId, updates }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Status sync failed");
      onStatus(`Updated GST status on ${j.updatedCount ?? updates.length} voucher(s) — Ledgers & Registers now show live GST Reconciled ✓ badges!`);
      await onRefreshWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Status sync error");
    } finally {
      setSyncingVchStatuses(false);
    }
  }

  async function handleSetEffectiveDate() {
    if (!effDateModalRow?.voucherId || !/^\d{4}-\d{2}-\d{2}$/.test(effDateInput)) return;
    setRowBusyId(effDateModalRow.voucherId);
    try {
      const res = await fetch("/api/gst/reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set_effective_date", tenantId, entityId, voucherId: effDateModalRow.voucherId, effectiveDate: effDateInput }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Failed to update Effective Date");
      onStatus(`Effective Date for ${effDateModalRow.voucherNumber} updated to ${effDateInput} ✓`);
      setEffDateModalRow(null);
      await fetchReport();
      await onRefreshWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Update failed");
    } finally {
      setRowBusyId(null);
    }
  }

  async function handleSetGstStatus(row: GstReconItemRow, nextStatus: string) {
    if (!row.voucherId) return;
    setRowBusyId(row.voucherId);
    try {
      const res = await fetch("/api/gst/reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "set_gst_status", tenantId, entityId, voucherId: row.voucherId, gstReconStatus: nextStatus }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || "Failed to update GST status");
      onStatus(`GST Status for ${row.voucherNumber} set to ${nextStatus} ✓`);
      setStatusModalRow(null);
      await fetchReport();
      await onRefreshWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Status update failed");
    } finally {
      setRowBusyId(null);
    }
  }

  async function handleVoucherCancelOrDel(row: GstReconItemRow, action: VoucherRowAction) {
    if (!row.voucherId) return;
    setRowBusyId(row.voucherId);
    try {
      const res = await cancelOrDeleteVoucher({ tenantId, voucherId: row.voucherId, voucherNumber: row.voucherNumber, action });
      if (res.ok) {
        onStatus(res.message);
        await fetchReport();
        await onRefreshWorkspace();
      } else if (!res.aborted) {
        onError(res.error);
      }
    } finally {
      setRowBusyId(null);
    }
  }

  const classifyUncertain = (r: GstReconItemRow): "GSTIN" | "POS" | "BOE" | "MASTER" | "TAX" => {
    const txt = `${r.reason || ""}`.toLowerCase();
    if (r.bucket === "MASTER_CONFLICT" || /master|mismatch between/i.test(txt)) return "MASTER";
    if (/boe|bill of entry|port/i.test(txt)) return "BOE";
    if (/gstin|registration/i.test(txt)) return "GSTIN";
    if (/place of supply|pos|state|taxability/i.test(txt)) return "POS";
    return "TAX";
  };
  const [editingUncertainRow, setEditingUncertainRow] = useState<GstReconItemRow | null>(null);
  const [fixGstin, setFixGstin] = useState("");
  const [fixPos, setFixPos] = useState("");
  const [fixBoeNo, setFixBoeNo] = useState("");
  const [fixPortCode, setFixPortCode] = useState("");

  const activeApiReturnType: GstReturnKind = returnType === "GSTR9_9C" ? "GSTR2B" : returnType;

  const fetchReport = useCallback(async () => {
    if (!tenantId || !entityId) return;
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        tenantId,
        entityId,
        returnType: activeApiReturnType,
      });
      if (allPeriodsMode) {
        qs.set("allPeriods", "1");
      } else {
        qs.set("from", effectiveFrom);
        qs.set("to", effectiveTo);
      }
      const res = await fetch(`/api/gst/reconciliation?${qs.toString()}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to load GST reconciliation");
      setReport(json.report);
      setGstr9And9c(json.gstr9And9c ?? null);
      if (Array.isArray(json.availablePeriods)) setAvailablePeriods(json.availablePeriods);
      if (Array.isArray(json.gstr3bSummaries)) setGstr3bSummaries(json.gstr3bSummaries);
      setGstr1ExtraTables(json.gstr1ExtraTables ?? null);
      if (json.staticCacheStatus && typeof json.staticCacheStatus === "object") {
        setStaticCacheStatus({
          GSTR1: Array.isArray(json.staticCacheStatus.GSTR1) ? json.staticCacheStatus.GSTR1 : [],
          GSTR2B: Array.isArray(json.staticCacheStatus.GSTR2B) ? json.staticCacheStatus.GSTR2B : [],
          GSTR3B: Array.isArray(json.staticCacheStatus.GSTR3B) ? json.staticCacheStatus.GSTR3B : [],
        });
      }
      if (typeof json.gstRegistrationDate === "string" && json.gstRegistrationDate) {
        setEntityRegDate(parseGstDateToIso(json.gstRegistrationDate) || "");
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "GST reconciliation load error");
    } finally {
      setLoading(false);
    }
  }, [tenantId, entityId, activeApiReturnType, effectiveFrom, effectiveTo, allPeriodsMode, onError]);

  useEffect(() => {
    if (!tenantId || !entityId) return;
    let cancelled = false;
    queueMicrotask(() => {
      if (!cancelled) {
        setReport(null);
        setGstr9And9c(null);
      }
    });
    const qs = new URLSearchParams({
      tenantId,
      entityId,
      returnType: activeApiReturnType,
    });
    if (allPeriodsMode) {
      qs.set("allPeriods", "1");
    } else {
      qs.set("from", effectiveFrom);
      qs.set("to", effectiveTo);
    }
    fetch(`/api/gst/reconciliation?${qs.toString()}`)
      .then((res) => res.json().catch(() => ({})).then((json) => ({ ok: res.ok, status: res.status, json })))
      .then(({ ok, status, json }) => {
        if (cancelled) return;
        if (ok) {
          setReport(json.report);
          setGstr9And9c(json.gstr9And9c ?? null);
          if (Array.isArray(json.availablePeriods)) setAvailablePeriods(json.availablePeriods);
          if (Array.isArray(json.gstr3bSummaries)) setGstr3bSummaries(json.gstr3bSummaries);
          setGstr1ExtraTables(json.gstr1ExtraTables ?? null);
      if (json.staticCacheStatus && typeof json.staticCacheStatus === "object") {
        setStaticCacheStatus({
          GSTR1: Array.isArray(json.staticCacheStatus.GSTR1) ? json.staticCacheStatus.GSTR1 : [],
          GSTR2B: Array.isArray(json.staticCacheStatus.GSTR2B) ? json.staticCacheStatus.GSTR2B : [],
          GSTR3B: Array.isArray(json.staticCacheStatus.GSTR3B) ? json.staticCacheStatus.GSTR3B : [],
        });
      }
          if (typeof json.gstRegistrationDate === "string" && json.gstRegistrationDate) {
            setEntityRegDate(parseGstDateToIso(json.gstRegistrationDate) || "");
          }
        } else {
          onError(typeof json.error === "string" ? json.error : `GST reconciliation failed (HTTP ${status})`);
        }
      })
      .catch((err) => {
        if (!cancelled) onError(err instanceof Error ? err.message : "GST reconciliation load error");
      });
    return () => {
      cancelled = true;
    };
  }, [tenantId, entityId, activeApiReturnType, effectiveFrom, effectiveTo, allPeriodsMode, onError]);

  const periodScopedRows = useMemo(() => {
    if (!report) return [];
    if (periodFilter !== "ALL") {
      return report.rows.filter(
        (r) => r.postingPeriod === periodFilter || r.portalPeriod === periodFilter
      );
    }
    if (allPeriodsMode) return report.rows;
    const f = /^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom) ? effectiveFrom : "";
    const t = /^\d{4}-\d{2}-\d{2}$/.test(effectiveTo) ? effectiveTo : "";
    if (!f || !t) return report.rows;
    const allowedMonths = new Set(expandMmYyyyRange(isoToMmYyyy(f), isoToMmYyyy(t), 120));
    return report.rows.filter((r) => {
      const invIso = parseFlexibleDateToIso(r.invoiceDate || "", "start");
      if (invIso) return invIso >= f && invIso <= t;
      const bOk = /^(0[1-9]|1[0-2])\d{4}$/.test(r.postingPeriod) && allowedMonths.has(r.postingPeriod);
      const pOk = /^(0[1-9]|1[0-2])\d{4}$/.test(r.portalPeriod) && allowedMonths.has(r.portalPeriod);
      return bOk || pOk;
    });
  }, [report, periodFilter, allPeriodsMode, effectiveFrom, effectiveTo]);

  const scopedSummary = useMemo(() => {
    let matched = 0, notMatched = 0, onlyBooks = 0, onlyPortal = 0, periodDiff = 0, uncertain = 0, masterConflict = 0;
    let booksCount = 0, booksTaxable = 0, booksIgst = 0, booksCgst = 0, booksSgst = 0, booksTax = 0;
    let portalCount = 0, portalTaxable = 0, portalIgst = 0, portalCgst = 0, portalSgst = 0, portalTax = 0;
    for (const r of periodScopedRows) {
      const includeBooks =
        (r.source === "BOOKS" || r.source === "BOTH") &&
        (periodFilter === "ALL" || r.postingPeriod === periodFilter);
      const includePortal =
        (r.source === "PORTAL" || r.source === "BOTH") &&
        (periodFilter === "ALL" || r.portalPeriod === periodFilter);
      if (includeBooks) {
        booksCount += 1;
        booksTaxable += r.booksTaxable;
        booksIgst += r.booksIgst;
        booksCgst += r.booksCgst;
        booksSgst += r.booksSgst;
        booksTax += r.booksTax;
      }
      if (includePortal) {
        portalCount += 1;
        portalTaxable += r.portalTaxable;
        portalIgst += r.portalIgst;
        portalCgst += r.portalCgst;
        portalSgst += r.portalSgst;
        portalTax += r.portalTax;
      }
      if (r.bucket === "RECONCILED") matched += 1;
      else if (r.bucket === "MISMATCHED") notMatched += 1;
      else if (r.bucket === "MASTER_CONFLICT") masterConflict += 1;
      else if (r.bucket === "PERIOD_MISMATCH") periodDiff += 1;
      else if (r.bucket === "BOOKS_ONLY") onlyBooks += 1;
      else if (r.bucket === "PORTAL_ONLY") onlyPortal += 1;
      else if (r.bucket === "UNCERTAIN") uncertain += 1;
    }
    return {
      matched,
      notMatched: notMatched + masterConflict,
      mismatchedOnly: notMatched,
      onlyBooks,
      onlyPortal,
      periodDiff,
      uncertain,
      masterConflict,
      booksCount,
      booksTaxable: Number(booksTaxable.toFixed(2)),
      booksIgst: Number(booksIgst.toFixed(2)),
      booksCgst: Number(booksCgst.toFixed(2)),
      booksSgst: Number(booksSgst.toFixed(2)),
      booksTax: Number(booksTax.toFixed(2)),
      portalCount,
      portalTaxable: Number(portalTaxable.toFixed(2)),
      portalIgst: Number(portalIgst.toFixed(2)),
      portalCgst: Number(portalCgst.toFixed(2)),
      portalSgst: Number(portalSgst.toFixed(2)),
      portalTax: Number(portalTax.toFixed(2)),
      varianceTax: Number((booksTax - portalTax).toFixed(2)),
    };
  }, [periodScopedRows, periodFilter]);

  const periodMatrix = useMemo(() => {
    const map = new Map<string, {
      period: string;
      label: string;
      matched: number;
      notMatched: number;
      onlyBooks: number;
      onlyPortal: number;
      periodDiff: number;
      uncertain: number;
      booksCount: number;
      booksTaxable: number;
      booksIgst: number;
      booksCgst: number;
      booksSgst: number;
      booksTax: number;
      portalCount: number;
      portalTaxable: number;
      portalIgst: number;
      portalCgst: number;
      portalSgst: number;
      portalTax: number;
    }>();
    const ensure = (p: string) => {
      const existing = map.get(p);
      if (existing) return existing;
      const created = {
        period: p,
        label: mmYyyyToLabel(p) || p,
        matched: 0, notMatched: 0, onlyBooks: 0, onlyPortal: 0, periodDiff: 0, uncertain: 0,
        booksCount: 0, booksTaxable: 0, booksIgst: 0, booksCgst: 0, booksSgst: 0, booksTax: 0,
        portalCount: 0, portalTaxable: 0, portalIgst: 0, portalCgst: 0, portalSgst: 0, portalTax: 0,
      };
      map.set(p, created);
      return created;
    };
    const allowedMonths =
      !allPeriodsMode && /^\d{4}-\d{2}-\d{2}$/.test(effectiveFrom) && /^\d{4}-\d{2}-\d{2}$/.test(effectiveTo)
        ? new Set(expandMmYyyyRange(isoToMmYyyy(effectiveFrom), isoToMmYyyy(effectiveTo), 120))
        : null;
    if (allPeriodsMode) {
      for (const p of availablePeriods) {
        if (/^(0[1-9]|1[0-2])\d{4}$/.test(p)) ensure(p);
      }
    } else if (allowedMonths) {
      for (const p of allowedMonths) ensure(p);
    }
    if (report) {
      for (const r of periodScopedRows) {
        const bPeriod = /^(0[1-9]|1[0-2])\d{4}$/.test(r.postingPeriod) ? r.postingPeriod : "";
        const pPeriod = /^(0[1-9]|1[0-2])\d{4}$/.test(r.portalPeriod) ? r.portalPeriod : "";
        const bAllowed = !allowedMonths || (bPeriod && allowedMonths.has(bPeriod));
        const pAllowed = !allowedMonths || (pPeriod && allowedMonths.has(pPeriod));
        const hasBooks = r.source === "BOOKS" || r.source === "BOTH";
        const hasPortal = r.source === "PORTAL" || r.source === "BOTH";
        if (hasBooks && bPeriod && bAllowed) {
          const m = ensure(bPeriod);
          m.booksCount += 1;
          m.booksTaxable += r.booksTaxable;
          m.booksIgst += r.booksIgst;
          m.booksCgst += r.booksCgst;
          m.booksSgst += r.booksSgst;
          m.booksTax += r.booksTax;
        }
        if (hasPortal && pPeriod && pAllowed) {
          const m = ensure(pPeriod);
          m.portalCount += 1;
          m.portalTaxable += r.portalTaxable;
          m.portalIgst += r.portalIgst;
          m.portalCgst += r.portalCgst;
          m.portalSgst += r.portalSgst;
          m.portalTax += r.portalTax;
        }
        const bucketPeriod = (bPeriod && bAllowed ? bPeriod : "") || (pPeriod && pAllowed ? pPeriod : "");
        if (bucketPeriod) {
          const m = ensure(bucketPeriod);
          if (r.bucket === "RECONCILED") m.matched += 1;
          else if (r.bucket === "MISMATCHED" || r.bucket === "MASTER_CONFLICT") m.notMatched += 1;
          else if (r.bucket === "PERIOD_MISMATCH") {
            m.periodDiff += 1;
            if (pPeriod && pPeriod !== bPeriod && pAllowed) ensure(pPeriod).periodDiff += 1;
          } else if (r.bucket === "BOOKS_ONLY") m.onlyBooks += 1;
          else if (r.bucket === "PORTAL_ONLY") m.onlyPortal += 1;
          else if (r.bucket === "UNCERTAIN") m.uncertain += 1;
        }
      }
    }
    return Array.from(map.values())
      .map((m) => ({
        ...m,
        booksTaxable: Number(m.booksTaxable.toFixed(2)),
        booksIgst: Number(m.booksIgst.toFixed(2)),
        booksCgst: Number(m.booksCgst.toFixed(2)),
        booksSgst: Number(m.booksSgst.toFixed(2)),
        booksTax: Number(m.booksTax.toFixed(2)),
        portalTaxable: Number(m.portalTaxable.toFixed(2)),
        portalIgst: Number(m.portalIgst.toFixed(2)),
        portalCgst: Number(m.portalCgst.toFixed(2)),
        portalSgst: Number(m.portalSgst.toFixed(2)),
        portalTax: Number(m.portalTax.toFixed(2)),
        diffTax: Number((m.booksTax - m.portalTax).toFixed(2)),
      }))
      .sort((a, b) => {
        const ka = Number(a.period.slice(2, 6)) * 12 + Number(a.period.slice(0, 2));
        const kb = Number(b.period.slice(2, 6)) * 12 + Number(b.period.slice(0, 2));
        return periodSortDir === "ASC" ? ka - kb : kb - ka;
      });
  }, [report, periodScopedRows, allPeriodsMode, availablePeriods, effectiveFrom, effectiveTo, periodSortDir]);

  const periodDropdownOptions = useMemo(() => {
    const s = new Set<string>(allPeriodsMode ? availablePeriods : []);
    for (const m of periodMatrix) s.add(m.period);
    return Array.from(s)
      .filter((p) => /^(0[1-9]|1[0-2])\d{4}$/.test(p))
      .sort((a, b) => {
        const ka = Number(a.slice(2, 6)) * 12 + Number(a.slice(0, 2));
        const kb = Number(b.slice(2, 6)) * 12 + Number(b.slice(0, 2));
        return ka - kb;
      });
  }, [allPeriodsMode, availablePeriods, periodMatrix]);

  function exportPeriodReconCsv(targetPeriod: string) {
    if (!report) return;
    const rows = targetPeriod === "ALL"
      ? periodScopedRows
      : report.rows.filter((r) => r.postingPeriod === targetPeriod || r.portalPeriod === targetPeriod);
    const lines = [
      [
        "Company", "GSTIN", "Return Type", "Filter Period", "Section", "Status", "Error Category",
        "Invoice Date", "Books Period", "Portal Period", "Voucher No", "Invoice No",
        "Party Name", "Party GSTIN", "POS", "BOE No", "Port Code",
        "Books Taxable", "Books IGST", "Books CGST", "Books SGST", "Books Tax",
        "Portal Taxable", "Portal IGST", "Portal CGST", "Portal SGST", "Portal Tax",
        "Variance Tax", "Reason", "Recommended Action",
      ].map(csvSafeCell).join(","),
      ...rows.map((r) =>
        [
          entityName, gstin || "", activeApiReturnType, targetPeriod === "ALL" ? (periodFilter === "ALL" ? "ALL_PERIODS" : periodFilter) : targetPeriod,
          r.section, r.bucket, MISMATCH_CATEGORY_META[r.mismatchCategory]?.label || r.mismatchCategory,
          r.invoiceDate, r.postingPeriod, r.portalPeriod,
          r.voucherNumber, r.invoiceNumber, r.partyName, r.partyGstin, r.placeOfSupply,
          r.boeNo, r.portCode,
          r.booksTaxable.toFixed(2), r.booksIgst.toFixed(2), r.booksCgst.toFixed(2), r.booksSgst.toFixed(2), r.booksTax.toFixed(2),
          r.portalTaxable.toFixed(2), r.portalIgst.toFixed(2), r.portalCgst.toFixed(2), r.portalSgst.toFixed(2), r.portalTax.toFixed(2),
          r.varianceTax.toFixed(2), r.reason, r.actionHint || "",
        ].map(csvSafeCell).join(",")
      ),
    ];
    const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const tag = targetPeriod === "ALL" ? (periodFilter === "ALL" ? "ALL_PERIODS" : periodFilter) : targetPeriod;
    a.download = `${activeApiReturnType}_recon_${tag}_${(gstin || entityName).replace(/[^a-zA-Z0-9]+/g, "_")}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const sectionScopedRows = useMemo(() => {
    if (sectionFilter === "ALL") return periodScopedRows;
    return periodScopedRows.filter((r) => r.section === sectionFilter);
  }, [periodScopedRows, sectionFilter]);

  const activeCategoryBreakdown = useMemo(() => {
    const accum = new Map<MismatchCategory, { count: number; taxImpact: number }>();
    for (const r of sectionScopedRows) {
      const cat = r.mismatchCategory || "ONLY_BOOKS";
      const cur = accum.get(cat) ?? { count: 0, taxImpact: 0 };
      cur.count += 1;
      cur.taxImpact += cat === "MATCHED" ? 0 : Math.abs(r.varianceTax || r.booksTax || r.portalTax);
      accum.set(cat, cur);
    }
    return MISMATCH_CATEGORY_ORDER.map((category) => ({
      category,
      ...MISMATCH_CATEGORY_META[category],
      count: accum.get(category)?.count || 0,
      taxImpact: Number((accum.get(category)?.taxImpact || 0).toFixed(2)),
    }));
  }, [sectionScopedRows]);

  const filteredRows = useMemo(() => {
    return sectionScopedRows.filter((r) => {
      if (categoryFilter !== "ALL" && r.mismatchCategory !== categoryFilter) {
        return false;
      }
      if (bucketFilter === "NOT_MATCHED") {
        if (r.bucket !== "MISMATCHED" && r.bucket !== "MASTER_CONFLICT") return false;
      } else if (bucketFilter !== "ALL" && r.bucket !== bucketFilter) {
        return false;
      }
      if (bucketFilter === "UNCERTAIN" && uncertainSubFilter !== "ALL" && classifyUncertain(r) !== uncertainSubFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const hay = `${r.voucherNumber} ${r.invoiceNumber} ${r.partyName} ${r.partyGstin} ${r.boeNo} ${r.portCode} ${r.mismatchCategory} ${r.reason}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sectionScopedRows, categoryFilter, bucketFilter, uncertainSubFilter, searchQuery]);

  // Clean GSTR-1 / 1A / 2A / 2B / 3B section matrix (Matched / Not Matched / Only Books / Only Portal + IGST/CGST/SGST)
  const sectionMatrix = useMemo(() => {
    if (!report) return [];
    const map = new Map<string, {
      code: string; title: string; matched: number; notMatched: number; periodDiff: number; onlyBooks: number; onlyPortal: number; uncertain: number;
      booksCount: number; booksTaxable: number; booksIgst: number; booksCgst: number; booksSgst: number; booksTax: number;
      portalCount: number; portalTaxable: number; portalIgst: number; portalCgst: number; portalSgst: number; portalTax: number;
      catCounts: Partial<Record<MismatchCategory, number>>;
    }>();
    for (const s of report.sections) {
      map.set(s.sectionCode, {
        code: s.sectionCode, title: s.sectionTitle, matched: 0, notMatched: 0, periodDiff: 0, onlyBooks: 0, onlyPortal: 0, uncertain: 0,
        booksCount: 0, booksTaxable: 0, booksIgst: 0, booksCgst: 0, booksSgst: 0, booksTax: 0,
        portalCount: 0, portalTaxable: 0, portalIgst: 0, portalCgst: 0, portalSgst: 0, portalTax: 0,
        catCounts: {},
      });
    }
    for (const r of periodScopedRows) {
      let hit = map.get(r.section);
      if (!hit) {
        hit = {
          code: r.section, title: r.section, matched: 0, notMatched: 0, periodDiff: 0, onlyBooks: 0, onlyPortal: 0, uncertain: 0,
          booksCount: 0, booksTaxable: 0, booksIgst: 0, booksCgst: 0, booksSgst: 0, booksTax: 0,
          portalCount: 0, portalTaxable: 0, portalIgst: 0, portalCgst: 0, portalSgst: 0, portalTax: 0,
          catCounts: {},
        };
        map.set(r.section, hit);
      }
      const rCat = r.mismatchCategory || "ONLY_BOOKS";
      hit.catCounts[rCat] = (hit.catCounts[rCat] || 0) + 1;
      const includeBooks =
        (r.source === "BOOKS" || r.source === "BOTH") &&
        (periodFilter === "ALL" || r.postingPeriod === periodFilter);
      const includePortal =
        (r.source === "PORTAL" || r.source === "BOTH") &&
        (periodFilter === "ALL" || r.portalPeriod === periodFilter);
      if (includeBooks) {
        hit.booksCount += 1;
        hit.booksTaxable += r.booksTaxable;
        hit.booksIgst += r.booksIgst;
        hit.booksCgst += r.booksCgst;
        hit.booksSgst += r.booksSgst;
        hit.booksTax += r.booksTax;
      }
      if (includePortal) {
        hit.portalCount += 1;
        hit.portalTaxable += r.portalTaxable;
        hit.portalIgst += r.portalIgst;
        hit.portalCgst += r.portalCgst;
        hit.portalSgst += r.portalSgst;
        hit.portalTax += r.portalTax;
      }
      if (r.bucket === "RECONCILED") hit.matched += 1;
      else if (r.bucket === "PERIOD_MISMATCH") hit.periodDiff += 1;
      else if (r.bucket === "MISMATCHED" || r.bucket === "MASTER_CONFLICT") hit.notMatched += 1;
      else if (r.bucket === "BOOKS_ONLY") hit.onlyBooks += 1;
      else if (r.bucket === "PORTAL_ONLY") hit.onlyPortal += 1;
      else if (r.bucket === "UNCERTAIN") hit.uncertain += 1;
    }
    return Array.from(map.values()).map((s) => ({
      ...s,
      booksTaxable: Number(s.booksTaxable.toFixed(2)),
      booksIgst: Number(s.booksIgst.toFixed(2)),
      booksCgst: Number(s.booksCgst.toFixed(2)),
      booksSgst: Number(s.booksSgst.toFixed(2)),
      booksTax: Number(s.booksTax.toFixed(2)),
      portalTaxable: Number(s.portalTaxable.toFixed(2)),
      portalIgst: Number(s.portalIgst.toFixed(2)),
      portalCgst: Number(s.portalCgst.toFixed(2)),
      portalSgst: Number(s.portalSgst.toFixed(2)),
      portalTax: Number(s.portalTax.toFixed(2)),
    }));
  }, [report, periodScopedRows, periodFilter]);

  // TallyPrime-style Party-wise 2-row summary (Black = Books, Blue Italic = Portal) + Mismatch Counts & Category Breakdown
  const partyRows = useMemo(() => {
    const map = new Map<string, {
      key: string;
      gstin: string;
      partyName: string;
      booksCount: number;
      booksTaxable: number;
      booksIgst: number;
      booksCgst: number;
      booksSgst: number;
      booksTax: number;
      portalCount: number;
      portalTaxable: number;
      portalIgst: number;
      portalCgst: number;
      portalSgst: number;
      portalTax: number;
      mismatchCount: number;
      periodDiffCount: number;
      onlyBooksCount: number;
      onlyPortalCount: number;
      matchedCount: number;
      varianceTax: number;
      catCounts: Partial<Record<MismatchCategory, number>>;
      specialBucket?: "PORTAL_ONLY" | "BOOKS_ONLY";
    }>();
    for (const r of filteredRows) {
      const isBoeRow = r.section === "IMPG" || r.section === "IMPGSEZ";
      let k = (r.partyGstin || r.partyName || "UNREGISTERED").toUpperCase();
      let displayName = r.partyName || "Unregistered Party";
      let displayGstin = r.partyGstin || "—";
      let specialBucket: "PORTAL_ONLY" | "BOOKS_ONLY" | undefined;
      // Separate unmapped Portal-only & Books-only BOEs clearly (Portal IMPG carries no supplier name!)
      if (isBoeRow && r.bucket === "PORTAL_ONLY") {
        k = "__PORTAL_ONLY_BOE__";
        displayName = "Only in Portal — Unbooked BOEs (No Party Name on Portal)";
        displayGstin = "PORTAL ONLY (BOE)";
        specialBucket = "PORTAL_ONLY";
      } else if (isBoeRow && r.bucket === "BOOKS_ONLY") {
        k = "__BOOKS_ONLY_BOE__";
        displayName = "Only in Books — Unmapped BOEs (BOE No. Not Found on Portal)";
        displayGstin = "BOOKS ONLY (BOE)";
        specialBucket = "BOOKS_ONLY";
      }
      const cur = map.get(k) ?? {
        key: k,
        gstin: displayGstin,
        partyName: displayName,
        booksCount: 0, booksTaxable: 0, booksIgst: 0, booksCgst: 0, booksSgst: 0, booksTax: 0,
        portalCount: 0, portalTaxable: 0, portalIgst: 0, portalCgst: 0, portalSgst: 0, portalTax: 0,
        mismatchCount: 0, periodDiffCount: 0, onlyBooksCount: 0, onlyPortalCount: 0, matchedCount: 0, varianceTax: 0, catCounts: {},
        specialBucket,
      };
      if ((r.source === "BOOKS" || r.source === "BOTH") && (periodFilter === "ALL" || r.postingPeriod === periodFilter)) {
        cur.booksCount += 1;
        cur.booksTaxable += r.booksTaxable;
        cur.booksIgst += r.booksIgst;
        cur.booksCgst += r.booksCgst;
        cur.booksSgst += r.booksSgst;
        cur.booksTax += r.booksTax;
      }
      if ((r.source === "PORTAL" || r.source === "BOTH") && (periodFilter === "ALL" || r.portalPeriod === periodFilter)) {
        cur.portalCount += 1;
        cur.portalTaxable += r.portalTaxable;
        cur.portalIgst += r.portalIgst;
        cur.portalCgst += r.portalCgst;
        cur.portalSgst += r.portalSgst;
        cur.portalTax += r.portalTax;
      }
      const cat = r.mismatchCategory || "ONLY_BOOKS";
      cur.catCounts[cat] = (cur.catCounts[cat] || 0) + 1;
      // Treat RECONCILED (including Rec · Inv Val where Taxable & GST match 100%) as OK, never red Err!
      if (r.bucket === "RECONCILED" || cat === "MATCHED" || cat === "INVOICE_VALUE_MISMATCH") {
        cur.matchedCount += 1;
      } else if (r.bucket === "PERIOD_MISMATCH") {
        cur.periodDiffCount += 1;
      } else if (r.bucket === "BOOKS_ONLY") {
        cur.onlyBooksCount += 1;
      } else if (r.bucket === "PORTAL_ONLY") {
        cur.onlyPortalCount += 1;
      } else {
        cur.mismatchCount += 1;
      }
      cur.varianceTax = Number((cur.booksTax - cur.portalTax).toFixed(2));
      map.set(k, cur);
    }
    return Array.from(map.values()).sort((a, b) => {
      // Pin Only Portal BOEs & Only Books BOEs right at the top when viewing IMPG/IMPGSEZ!
      const rank = (x: typeof a) => (x.specialBucket === "PORTAL_ONLY" ? 0 : x.specialBucket === "BOOKS_ONLY" ? 1 : 2);
      if (rank(a) !== rank(b)) return rank(a) - rank(b);
      if (partySortMode === "MISMATCH") {
        if (b.mismatchCount !== a.mismatchCount) return b.mismatchCount - a.mismatchCount;
        return Math.abs(b.varianceTax) - Math.abs(a.varianceTax);
      }
      if (partySortMode === "VARIANCE") return Math.abs(b.varianceTax) - Math.abs(a.varianceTax);
      if (partySortMode === "NAME") return a.partyName.localeCompare(b.partyName);
      return (b.booksTax + b.portalTax) - (a.booksTax + a.portalTax);
    });
  }, [filteredRows, periodFilter, partySortMode]);

  const uncertainTree = useMemo(() => {
    const out = { GSTIN: 0, POS: 0, BOE: 0, TAX: 0, MASTER: 0 };
    for (const r of periodScopedRows) {
      if (r.bucket === "UNCERTAIN" || r.bucket === "MASTER_CONFLICT") {
        out[classifyUncertain(r)] += 1;
      }
    }
    return out;
  }, [periodScopedRows]);

  async function handleUploadPortalJson(file: File) {
    setLoading(true);
    onError(null);
    try {
      const text = await file.text();
      const res = await fetch("/api/gst/reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "import_portal_json",
          tenantId,
          entityId,
          returnType: returnType === "GSTR9_9C" ? "GSTR9" : activeApiReturnType,
          retPeriod: periodFilter !== "ALL" ? periodFilter : (exchangeToPeriod || retPeriod),
          portalJson: text,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Portal JSON import failed");
      if (json.summarySaved) {
        onStatus(`Saved ${String(json.returnType || returnType)} official JSON snapshot (${String(json.retPeriod || "")}) in DB & locked SHA-256 ✓`);
      } else {
        onStatus(
          `Synced ${json.insertedCount} ${String(json.returnType || activeApiReturnType)} portal row(s) (${json.matchedCount} matched, ${json.portalOnlyCount} portal-only)${json.snapshotSaved ? " + raw summary tables (HSN/Doc/Nil) saved ✓" : " ✓"}`
        );
      }
      await fetchReport();
      await onRefreshWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Upload error");
    } finally {
      setLoading(false);
    }
  }

  async function handleResolveUncertain(markExcluded = false) {
    if (!editingUncertainRow?.voucherId) return;
    setLoading(true);
    onError(null);
    try {
      const res = await fetch("/api/gst/reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "resolve_uncertain",
          tenantId,
          entityId,
          voucherId: editingUncertainRow.voucherId,
          partyGstin: fixGstin,
          placeOfSupply: fixPos,
          billOfEntryNo: fixBoeNo,
          portCode: fixPortCode,
          markExcluded,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to update voucher");
      onStatus(
        markExcluded
          ? `Voucher ${editingUncertainRow.voucherNumber} cleanly excluded from return ✓`
          : `Fixed GST metadata on ${editingUncertainRow.voucherNumber} ✓`
      );
      setEditingUncertainRow(null);
      await fetchReport();
      await onRefreshWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Uncertain fix error");
    } finally {
      setLoading(false);
    }
  }

  async function handlePortalAcceptAndBook(row: GstReconItemRow, acceptAndCreateVoucher: boolean) {
    if (!row.portalRecordId) return;
    setLoading(true);
    onError(null);
    try {
      const res = await fetch("/api/gst/reconciliation", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_ims_action",
          tenantId,
          entityId,
          portalRecordId: row.portalRecordId,
          imsAction: "ACCEPT",
          acceptAndCreateVoucher,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Portal IMS action failed");
      onStatus(
        acceptAndCreateVoucher
          ? `Accepted & Auto-Booked Portal Invoice ${row.invoiceNumber} into Purchase Books ✓`
          : `Accepted Portal Invoice ${row.invoiceNumber} ✓`
      );
      await fetchReport();
      await onRefreshWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "IMS action failed");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"][aria-modal="true"]')) return;
      if (alterVoucherId || effDateModalRow || statusModalRow || bulkSyncing || showMlExceptions || showExchangeDrawer) return;
      const tag = (document.activeElement?.tagName || "").toUpperCase();
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") {
        if (e.key === "Escape") {
          (document.activeElement as HTMLElement | null)?.blur();
          e.preventDefault();
          e.stopImmediatePropagation();
        }
        return;
      }
      if (e.key === "Escape") {
        if (editingUncertainRow) {
          e.preventDefault();
          e.stopImmediatePropagation();
          setEditingUncertainRow(null);
          return;
        }
        if (popReconView()) {
          e.preventDefault();
          e.stopImmediatePropagation();
        }
        return;
      }
      if (tag === "BUTTON" || tag === "A") return;
      const rows = document.querySelectorAll<HTMLElement>("[data-recon-row-idx]");
      if (rows.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setFocusedRowIdx((prev) => {
          const next = Math.min(rows.length - 1, prev + 1);
          rows[next]?.scrollIntoView({ block: "nearest" });
          return next;
        });
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setFocusedRowIdx((prev) => {
          const next = Math.max(0, prev - 1);
          rows[next]?.scrollIntoView({ block: "nearest" });
          return next;
        });
      } else if (e.key === "Enter") {
        const target = rows[Math.min(focusedRowIdx, rows.length - 1)];
        if (target) {
          e.preventDefault();
          const btn = target.querySelector<HTMLElement>("[data-recon-enter-btn]");
          if (btn) btn.click();
          else target.click();
        }
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [
    alterVoucherId,
    effDateModalRow,
    statusModalRow,
    bulkSyncing,
    showMlExceptions,
    showExchangeDrawer,
    editingUncertainRow,
    focusedRowIdx,
    popReconView,
  ]);

  return (
    <div className="space-y-4">
      {/* Return Selector (or Focused Header when controlled by parent Return-Wise Tabs) + GST Exchange Bar */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
        {hideReturnTabs ? (
          <div className="min-w-0">
            <h3 className="text-sm font-extrabold text-slate-900 flex items-center gap-2">
              <span className="rounded-md bg-[#4c3cce] px-2 py-0.5 text-[11px] font-bold text-white">
                {returnType === "GSTR9_9C" ? "GSTR-9 / 9C" : returnType}
              </span>
              <span>
                {returnType === "GSTR1"
                  ? "Outward Supplies Reconciliation"
                  : returnType === "GSTR1A"
                    ? "Sales Amendments Reconciliation"
                    : returnType === "GSTR2A"
                      ? "Dynamic Supplier ITC Reconciliation"
                      : returnType === "GSTR2B"
                        ? "Static ITC Statement Reconciliation (Part A / B)"
                        : returnType === "GSTR3B"
                          ? "Net Tax Liability & 3-Way Reconciliation"
                          : "Annual Return & Audit Reconciliation"}
              </span>
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              {returnType === "GSTR1"
                ? "Sales Books vs Portal GSTR-1 (B2B, B2CL, B2CS, CDNR, EXP, HSN & Docs)."
                : returnType === "GSTR1A"
                  ? "Amendments & Credit/Debit Notes added after GSTR-1 before GSTR-3B."
                  : returnType === "GSTR2A"
                    ? "Live auto-drafted inward supplies from suppliers (including unfiled/late bills)."
                    : returnType === "GSTR2B"
                      ? "Locked monthly ITC statement used for GSTR-3B Table 4 claim & vendor follow-up."
                      : returnType === "GSTR3B"
                        ? "Books vs GSTR-1 / 2B vs filed GSTR-3B to prevent DRC-01B / DRC-01C notices."
                        : "Consolidated yearly outward, inward ITC & turnover summary (Table 4–14)."}
            </p>
          </div>
        ) : (
        <div className="flex flex-wrap items-center gap-1.5 bg-slate-100 p-1 rounded-xl border border-slate-200 text-xs">
          {(
            [
              ["GSTR1", "GSTR-1 (Outward)"],
              ["GSTR1A", "GSTR-1A (Amend)"],
              ["GSTR2A", "GSTR-2A (Dynamic)"],
              ["GSTR2B", "GSTR-2B (Part A / B)"],
              ["GSTR3B", "GSTR-3B (Net Tax)"],
              ["GSTR9_9C", "GSTR-9 / 9C Annual"],
            ] as Array<[GstReturnKind | "GSTR9_9C", string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => {
                setReturnType(id);
                onReturnTypeChange?.(id);
                setSectionFilter("ALL");
                setCategoryFilter("ALL");
                setBucketFilter("ALL");
                setReconStage("periods");
                setSearchQuery("");
              }}
              className={`rounded-lg px-3 py-1.5 font-semibold transition ${
                returnType === id
                  ? "bg-[#4c3cce] text-white shadow-sm"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        )}

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={() => setShowExchangeDrawer((s) => !s)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce] hover:bg-indigo-100"
          >
            <CloudDownload className="h-3.5 w-3.5" /> GST Exchange &amp; Range Sync
          </button>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700 hover:bg-slate-50">
            <Upload className="h-3.5 w-3.5 text-[#4c3cce]" /> Import {returnType} JSON
            <input
              type="file"
              accept=".json"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = "";
                if (file) void handleUploadPortalJson(file);
              }}
            />
          </label>
          <button
            type="button"
            disabled={loading}
            onClick={() => void fetchReport()}
            className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>
      </div>

      {/* Unified GST Exchange Config Drawer (Multi-Period API Downloader + Setup Path + OTP) */}
      {showExchangeDrawer && (
        <div className="rounded-xl border border-indigo-200 bg-gradient-to-r from-indigo-50/80 to-white p-4 shadow-sm space-y-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-bold text-slate-900 flex items-center gap-1.5">
                <ArrowRightLeft className="h-4 w-4 text-[#4c3cce]" /> Unified GST Exchange Workspace — {entityName} ({gstin || "GSTIN Pending"})
              </h4>
              <p className="text-slate-600">
                Download single or multi-period returns (up to 120 months — auto-skips pre-Aug 2020 for GSTR-2B) via GSP API and auto-save into Books vs Portal cache.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className={`rounded-full border px-2 py-0.5 font-bold ${testMode ? "bg-amber-50 border-amber-300 text-amber-900" : "bg-emerald-50 border-emerald-300 text-emerald-800"}`}>
                {testMode ? "Sandbox Test Mode" : "Live GSTN Mode"}
              </span>
              {savedGstPortalUsername ? (
                <span className="rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 font-mono font-bold text-emerald-800">
                  Saved ID: {savedGstPortalUsername}
                </span>
              ) : null}
              <span className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono font-bold ${entityRegDate ? "border-amber-300 bg-amber-50 text-amber-950" : "border-slate-300 bg-slate-50 text-slate-600"}`} title="GST API start date cannot precede this company's GST Registration Date">
                {entityRegDate ? `Reg. Date: ${isoToGstDmy(entityRegDate)} (Locked)` : "Reg. Date: Not Set"}
                <button
                  type="button"
                  disabled={regDateBusy}
                  onClick={() => void handleRefreshRegDate()}
                  className="ml-0.5 text-[#4c3cce] hover:underline disabled:opacity-40"
                  title="Fetch official GST Registration Date from GSTN API"
                >
                  {regDateBusy ? "..." : "↻"}
                </button>
                <button
                  type="button"
                  onClick={() => { setRegDateDraft(entityRegDate ? isoToGstDmy(entityRegDate) : ""); setEditingRegDate((v) => !v); }}
                  className="ml-0.5 text-slate-700 hover:underline"
                  title="Set or correct GST Registration Date manually"
                >
                  Edit
                </button>
              </span>
              {onOpenOtp && (
                <button
                  type="button"
                  onClick={onOpenOtp}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-white hover:bg-indigo-50 px-2.5 py-1 font-bold text-[#4c3cce]"
                >
                  <KeyRound className="h-3 w-3" /> {savedGstPortalUsername ? "Connect OTP" : "Save Username & OTP"}
                </button>
              )}
              {onOpenApiSetup && (
                <button
                  type="button"
                  onClick={onOpenApiSetup}
                  className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1 font-semibold text-slate-700"
                >
                  API Key Profile
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowApiPathGuide((v) => !v)}
                className="inline-flex items-center gap-1 rounded-lg border border-sky-300 bg-sky-50 hover:bg-sky-100 px-2.5 py-1 font-bold text-sky-900"
              >
                <HelpCircle className="h-3 w-3" /> Setup Path
              </button>
            </div>
          </div>

          {showApiPathGuide && (
            <div className="rounded-xl border border-sky-200 bg-sky-50/70 p-3 space-y-1.5 text-[11px] text-slate-800">
              <div className="font-bold text-sky-950">How to Set Up &amp; Use Multi-Period GST API Import (4-Step Path):</div>
              <ol className="list-decimal pl-5 space-y-1">
                <li><strong>Enable API Access on GST Portal (IMPORTANT: Choose 30 Days!):</strong> Go to <code className="font-mono bg-white px-1 rounded">services.gst.gov.in</code> → <strong>View Profile → Manage API Access → Enable API Request = Yes → Duration = <span className="text-rose-700 font-bold">30 days</span></strong> (do <u>not</u> pick 6 hours — choosing 6 hours triggers GSTN error <em>&ldquo;user expiry Duration is less than or equal to auth token expiry duration&rdquo;</em>!).</li>
                <li><strong>Save Username Permanently:</strong> Click <strong>Connect OTP</strong> above, enter your <code className="font-mono">gst.gov.in</code> username, and click <strong>Save</strong> (or <strong>Send OTP</strong> — it auto-saves permanently to PostgreSQL for <strong>{entityName}</strong>).</li>
                <li><strong>Optional Own GSP / NIC Key:</strong> Click <strong>API Key Profile</strong> to store encrypted NIC / GSP API User ID, Password &amp; Key (server-level <code className="font-mono">gstinapi.in</code> key is already configured).</li>
                <li><strong>Authenticate &amp; Sync Multi-Period:</strong> Verify 6-digit OTP (with <strong>30 days</strong> enabled on <code className="font-mono">gst.gov.in</code> so your API session stays valid for 30 days!), choose <strong>From Period → To Period</strong> &amp; <strong>Return Scope</strong>, then click <strong>Import API</strong>. Note: <strong>GSTR-2B starts Aug 2020 (082020)</strong>; use <strong>GSTR-2A</strong> for Jul 2017–Jul 2020.</li>
              </ol>
            </div>
          )}

          {editingRegDate && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 flex flex-wrap items-center gap-2 text-[11px]">
              <span className="font-bold text-amber-950">Lock GST API Start Date to Registration Date:</span>
              <div className="flex items-center rounded border border-amber-300 bg-white overflow-hidden">
                <input
                  type="text"
                  value={regDateDraft}
                  onChange={(e) => setRegDateDraft(e.target.value)}
                  placeholder="DD-MM-YY or YYYY-MM-DD"
                  className="px-2 py-1 font-mono text-xs w-36 outline-none bg-transparent"
                />
                <button
                  type="button"
                  onClick={() => openNativePicker(regDatePickerRef.current)}
                  className="relative px-2 py-1 text-amber-800 hover:bg-amber-100 border-l border-amber-200 cursor-pointer"
                  title="Pick GST Registration Date from calendar"
                >
                  <Calendar className="h-3.5 w-3.5" />
                  <input
                    ref={regDatePickerRef}
                    type="date"
                    min="2017-07-01"
                    max={istPeriodDefaults.currentMonthEndIso}
                    value={parseGstDateToIso(regDateDraft) || ""}
                    onChange={(e) => {
                      if (e.target.value) setRegDateDraft(isoToGstDmy(e.target.value));
                    }}
                    className="sr-only"
                    aria-label="Pick GST Registration Date"
                  />
                </button>
              </div>
              <button
                type="button"
                disabled={regDateBusy}
                onClick={() => void handleSaveRegDate()}
                className="rounded bg-amber-600 hover:bg-amber-700 px-2.5 py-1 font-bold text-white disabled:opacity-40"
              >
                {regDateBusy ? "Saving..." : "Save & Lock"}
              </button>
              <button
                type="button"
                onClick={() => setEditingRegDate(false)}
                className="rounded border border-slate-300 bg-white px-2 py-1 font-semibold text-slate-600"
              >
                Cancel
              </button>
            </div>
          )}

          {/* Quick Range Presets */}
          <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
            <span className="font-bold uppercase text-slate-500 mr-1">Range Presets:</span>
            {[
              { label: "Active Month", f: `${exchangeToIso.slice(0, 7)}-01`, t: monthEndIso(Number(exchangeToIso.slice(0, 4)) || istPeriodDefaults.fyStartY, Number(exchangeToIso.slice(5, 7)) || 12) },
              { label: "Last 3M", f: istPeriodDefaults.last3StartIso, t: istPeriodDefaults.todayIso },
              { label: `FY ${istPeriodDefaults.fyStartY}-${String((istPeriodDefaults.fyStartY + 1) % 100).padStart(2, "0")}`, f: istPeriodDefaults.currentFyStartIso, t: istPeriodDefaults.currentFyEndIso },
              { label: `FY ${istPeriodDefaults.fyStartY - 1}-${String(istPeriodDefaults.fyStartY % 100).padStart(2, "0")}`, f: istPeriodDefaults.prevFyStartIso, t: istPeriodDefaults.prevFyEndIso },
              { label: "All GSTR-2B", f: entityRegDate && entityRegDate > "2020-08-01" ? entityRegDate : "2020-08-01", t: istPeriodDefaults.todayIso },
              { label: "All Since Reg.", f: entityRegDate || "2017-07-01", t: istPeriodDefaults.todayIso },
            ].map((pr) => {
              const clampedF = pr.f < effectiveMinMeta.minIsoDate ? effectiveMinMeta.minIsoDate : pr.f;
              const rawT = pr.t < clampedF ? monthEndIso(Number(clampedF.slice(0, 4)), Number(clampedF.slice(5, 7))) : pr.t;
              const clampedT = rawT > istPeriodDefaults.todayIso ? istPeriodDefaults.todayIso : rawT;
              return (
              <button
                key={pr.label}
                type="button"
                onClick={() => { setRegClampNotice(null); setExchangeDatePair(clampedF, clampedT); }}
                className="rounded border border-slate-300 bg-white hover:bg-indigo-50 hover:border-indigo-300 px-2 py-0.5 font-semibold text-slate-700"
              >
                {pr.label} ({isoToDmy(clampedF)} → {isoToDmy(clampedT)})
              </button>
              );
            })}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2.5 items-start">
            <div>
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Return Scope</label>
              <select
                value={exchangeCycle}
                onChange={(e) => setExchangeCycle(e.target.value as typeof exchangeCycle)}
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold"
              >
                <option value="ALL">All Returns (1, 2A, 2B, 3B — Full Data)</option>
                <option value="ALL_PLUS_LEDGERS">All Returns + Cash/Credit Ledgers</option>
                <option value="GSTR1">GSTR-1 (All 12 Tables — Outward)</option>
                <option value="GSTR1_EXTRAS">GSTR-1 (HSN / Docs / Nil Only — Saves Credits)</option>
                <option value="GSTR1A">GSTR-1A (Amendments — All 12 Tables)</option>
                <option value="GSTR2A">GSTR-2A (Dynamic — incl. TDS/TCS/E-Com)</option>
                <option value="GSTR2B">GSTR-2B (Static ITC)</option>
                <option value="GSTR3B">GSTR-3B (Monthly Summary / Liability)</option>
                <option value="LEDGERS">Cash &amp; Credit Ledgers Only (PMT-05 / PMT-02)</option>
                <option value="IMS">IMS (Invoice Management System)</option>
              </select>
            </div>
            <div>
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">From Date (Type or Calendar)</label>
              <div className={`flex items-center rounded-lg border bg-white overflow-hidden ${fromTextValid ? "border-slate-300 focus-within:border-[#4c3cce]" : "border-rose-400 bg-rose-50/40"}`}>
                <input
                  type="text"
                  value={exchangeFromText}
                  onChange={(e) => {
                    const txt = e.target.value;
                    setExchangeFromText(txt);
                    setRegClampNotice(null);
                    const iso = parseFlexibleDateToIso(txt, "start");
                    if (iso && iso >= effectiveMinMeta.minIsoDate) setExchangeFromIso(iso);
                  }}
                  onBlur={() => {
                    const iso = parseFlexibleDateToIso(exchangeFromText, "start");
                    if (iso) {
                      if (iso < effectiveMinMeta.minIsoDate) {
                        const clamped = effectiveMinMeta.minIsoDate;
                        setExchangeFromIso(clamped);
                        setExchangeFromText(isoToDmy(clamped));
                        setRegClampNotice(
                          effectiveMinMeta.source === "REG_DATE"
                            ? `Clamped to GST Reg. Date (${isoToGstDmy(clamped)})`
                            : `Clamped to return launch (${idxToMmYyyy(effectiveMinMeta.minIdx)})`
                        );
                      } else {
                        setExchangeFromIso(iso);
                        setExchangeFromText(isoToDmy(iso));
                      }
                    }
                  }}
                  placeholder="DD-MM-YY (e.g. 01-04-26)"
                  className="w-full min-w-0 px-2.5 py-1.5 font-mono text-xs outline-none bg-transparent"
                />
                <button
                  type="button"
                  onClick={() => openNativePicker(fromDatePickerRef.current)}
                  className="relative inline-flex items-center gap-1 px-2 py-1.5 cursor-pointer text-[#4c3cce] hover:bg-indigo-50 border-l border-slate-200 shrink-0 text-[10px] font-bold"
                  title="Click to pick From Date from calendar"
                >
                  <Calendar className="h-3.5 w-3.5" />
                  <span>Pick</span>
                  <input
                    ref={fromDatePickerRef}
                    type="date"
                    min={effectiveMinMeta.minIsoDate}
                    max={istPeriodDefaults.currentMonthEndIso}
                    value={exchangeFromIso}
                    onChange={(e) => {
                      if (e.target.value) {
                        const rawIso = e.target.value;
                        const finalIso = rawIso < effectiveMinMeta.minIsoDate ? effectiveMinMeta.minIsoDate : rawIso;
                        setExchangeFromIso(finalIso);
                        setExchangeFromText(isoToDmy(finalIso));
                        setRegClampNotice(
                          rawIso < effectiveMinMeta.minIsoDate
                            ? `Clamped to GST Reg. Date (${isoToGstDmy(finalIso)})`
                            : null
                        );
                      }
                    }}
                    className="sr-only"
                    aria-label="Pick From Date from calendar"
                  />
                </button>
              </div>
              <div className="text-[10px] mt-0.5 font-mono space-y-0.5">
                <div className={regClampNotice ? "text-amber-700 font-semibold" : fromTextValid ? "text-slate-500" : "text-rose-600 font-semibold"}>
                  {regClampNotice || (fromTextValid ? `Period: ${exchangeFromPeriod} (${mmYyyyToLabel(exchangeFromPeriod)})` : "Use DD-MM-YY, 1-4-26, Apr-26, or Pick")}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1 text-[9.5px] text-amber-900">
                  <span>
                    {effectiveMinMeta.source === "REG_DATE"
                      ? `Min (Reg. Date): ${isoToGstDmy(effectiveMinMeta.minIsoDate)}`
                      : effectiveMinMeta.source === "GSTR2B_LAUNCH"
                        ? `Min (2B Launch): 01-08-2020`
                        : `Min (GST Launch): 01-07-2017`}
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setRegClampNotice(null);
                      setExchangeFromIso(effectiveMinMeta.minIsoDate);
                      setExchangeFromText(isoToDmy(effectiveMinMeta.minIsoDate));
                    }}
                    className="font-bold text-[#4c3cce] hover:underline"
                    title="Auto-fill start date to earliest allowed date"
                  >
                    Fill Earliest
                  </button>
                </div>
              </div>
            </div>
            <div>
              <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">To Date (Type or Calendar)</label>
              <div className={`flex items-center rounded-lg border bg-white overflow-hidden ${toTextValid ? "border-slate-300 focus-within:border-[#4c3cce]" : "border-rose-400 bg-rose-50/40"}`}>
                <input
                  type="text"
                  value={exchangeToText}
                  onChange={(e) => {
                    const txt = e.target.value;
                    setExchangeToText(txt);
                    setToClampNotice(null);
                    const iso = parseFlexibleDateToIso(txt, "end");
                    if (iso) {
                      if (iso > istPeriodDefaults.todayIso) {
                        setExchangeToIso(istPeriodDefaults.todayIso);
                        setToClampNotice(`End date capped to Today (${formatDateDdMmYy(istPeriodDefaults.todayIso)})`);
                      } else {
                        setExchangeToIso(iso);
                      }
                    }
                  }}
                  onBlur={() => {
                    const iso = parseFlexibleDateToIso(exchangeToText, "end");
                    if (iso) {
                      const capped = iso > istPeriodDefaults.todayIso ? istPeriodDefaults.todayIso : iso;
                      setToClampNotice(iso > istPeriodDefaults.todayIso ? `End date capped to Today (${formatDateDdMmYy(istPeriodDefaults.todayIso)})` : null);
                      setExchangeToIso(capped);
                      setExchangeToText(isoToDmy(capped));
                    }
                  }}
                  placeholder={`DD-MM-YY (max ${isoToDmy(istPeriodDefaults.todayIso)})`}
                  className="w-full min-w-0 px-2.5 py-1.5 font-mono text-xs outline-none bg-transparent"
                />
                <button
                  type="button"
                  onClick={() => openNativePicker(toDatePickerRef.current)}
                  className="relative inline-flex items-center gap-1 px-2 py-1.5 cursor-pointer text-[#4c3cce] hover:bg-indigo-50 border-l border-slate-200 shrink-0 text-[10px] font-bold"
                  title="Click to pick To Date from calendar (max Today)"
                >
                  <Calendar className="h-3.5 w-3.5" />
                  <span>Pick</span>
                  <input
                    ref={toDatePickerRef}
                    type="date"
                    min={effectiveMinMeta.minIsoDate}
                    max={istPeriodDefaults.todayIso}
                    value={exchangeToIso}
                    onChange={(e) => {
                      if (e.target.value) {
                        const capped = e.target.value > istPeriodDefaults.todayIso ? istPeriodDefaults.todayIso : e.target.value;
                        setToClampNotice(e.target.value > istPeriodDefaults.todayIso ? `End date capped to Today (${formatDateDdMmYy(istPeriodDefaults.todayIso)})` : null);
                        setExchangeToIso(capped);
                        setExchangeToText(isoToDmy(capped));
                      }
                    }}
                    className="sr-only"
                    aria-label="Pick To Date from calendar"
                  />
                </button>
              </div>
              <div className="text-[10px] mt-0.5 font-mono space-y-0.5">
                <div className={toClampNotice ? "text-amber-700 font-semibold" : toTextValid ? "text-slate-500" : "text-rose-600 font-semibold"}>
                  {toClampNotice || (toTextValid ? `Period: ${exchangeToPeriod} (${mmYyyyToLabel(exchangeToPeriod)})` : "Use DD-MM-YY, 30-12-26, Dec-26, or Pick")}
                </div>
                <div className="flex flex-wrap items-center justify-between gap-1 text-[9.5px] text-emerald-800">
                  <span>Max (Today): {isoToDmy(istPeriodDefaults.todayIso)}</span>
                  <button
                    type="button"
                    onClick={() => {
                      setToClampNotice(null);
                      setExchangeToIso(istPeriodDefaults.todayIso);
                      setExchangeToText(isoToDmy(istPeriodDefaults.todayIso));
                    }}
                    className="font-bold text-[#4c3cce] hover:underline"
                    title="Auto-fill end date to today"
                  >
                    Fill Today
                  </button>
                </div>
              </div>
            </div>
            <div className="sm:pt-5">
            {bulkSyncing ? (
              <button
                type="button"
                onClick={() => { stopSyncRef.current = true; }}
                className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 px-3 py-1.5 font-semibold text-white"
              >
                <Square className="h-3 w-3" /> Stop Sync
              </button>
            ) : (
              <div className="space-y-1">
                <button
                  type="button"
                  disabled={plannedPeriods.length === 0 || !fromTextValid || !toTextValid}
                  onClick={() => void runMultiPeriodApiImport()}
                  className="w-full rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] disabled:opacity-40 px-3 py-1.5 font-semibold text-white"
                >
                  Import API ({plannedPeriods.length}M)
                </button>
                <label className="flex items-center gap-1.5 text-[9.5px] font-semibold text-slate-700 cursor-pointer" title="If ANY single section is missing (like hsnsum or dociss), that return period auto-unlocks for full re-fetch automatically! Check to re-fetch even complete cached periods.">
                  <input
                    type="checkbox"
                    checked={forceRefetchStatic}
                    onChange={(e) => setForceRefetchStatic(e.target.checked)}
                  />
                  <span>Re-fetch Full Return (Ignore Cache)</span>
                </label>
                <div className="text-[9px] font-mono text-emerald-800 bg-emerald-50 border border-emerald-200 rounded px-1.5 py-0.5" title="A period counts as Complete/Cached ONLY when every required section is saved & verified">
                  Complete: R1({staticCacheStatus.GSTR1.length}) • 2B({staticCacheStatus.GSTR2B.length}) • 3B({staticCacheStatus.GSTR3B.length})
                </div>
                {pendingResumeCount > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      const pending = pendingResumeSyncRef.current;
                      if (!pending) return;
                      pendingResumeSyncRef.current = null;
                      setPendingResumeCount(0);
                      void runGspSyncForPeriods(pending.periods, pending.scope);
                    }}
                    className="w-full rounded-lg border border-amber-400 bg-amber-100 hover:bg-amber-200 px-2 py-1 text-[10.5px] font-bold text-amber-950"
                  >
                    ↻ Resume Sync ({pendingResumeCount}M left)
                  </button>
                )}
              </div>
            )}
            </div>
            <div className="sm:pt-5">
            <button
              type="button"
              disabled={bulkSyncing}
              onClick={() => void onCallGsp("gstr2b_generate", { retPeriod: exchangeToPeriod })}
              className="w-full rounded-lg border border-indigo-300 bg-white px-3 py-1.5 font-semibold text-[#4c3cce] disabled:opacity-40"
            >
              Recompute GSTR-2B
            </button>
            </div>
          </div>

          {(plannedRangeMeta.skippedPreLaunch > 0 || plannedRangeMeta.skippedBeforeRegDate > 0 || plannedRangeMeta.skippedFuture > 0) && (
            <div className="rounded-lg border border-amber-200 bg-amber-50/80 px-3 py-1.5 text-[11px] text-amber-950">
              Auto-clamped valid range: <strong>{plannedPeriods.length} month(s)</strong> will be fetched
              {plannedRangeMeta.skippedBeforeRegDate > 0 && entityRegDate && (
                <span>
                  {" "}• blocked <strong>{plannedRangeMeta.skippedBeforeRegDate}</strong> month(s) before <strong>GST Registration Date ({isoToGstDmy(entityRegDate)})</strong>
                </span>
              )}
              {plannedRangeMeta.skippedPreLaunch > 0 && (
                <span>
                  {" "}• skipped <strong>{plannedRangeMeta.skippedPreLaunch}</strong> pre-launch month(s)
                  {exchangeCycle === "GSTR2B" ? " before Aug 2020 (GSTR-2B launched 08/2020; use GSTR-2A for 07/2017–07/2020)" : " before Jul 2017 (GST rollout)"}
                </span>
              )}
              {plannedRangeMeta.skippedFuture > 0 && (
                <span> • skipped <strong>{plannedRangeMeta.skippedFuture}</strong> future month(s)</span>
              )}
              .
            </div>
          )}

          {bulkProgressText && (
            <div className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-[11px] font-semibold text-indigo-900 flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin" /> {bulkProgressText}
            </div>
          )}

          {bulkResults.length > 0 && (() => {
            const errRows = bulkResults.filter((r) => !r.ok);
            const exportLogCsv = (errorsOnly: boolean) => {
              const target = errorsOnly ? errRows : bulkResults;
              const lines = [
                ["Company", "GSTIN", "Period (MMYYYY)", "Month", "Return Type", "Status", "Exact Reason / Result", "Suggested Fix"].map(csvSafeCell).join(","),
                ...target.map((r) =>
                  [
                    entityName,
                    gstin || "",
                    r.period,
                    mmYyyyToLabel(r.period) || r.period,
                    r.action,
                    r.ok ? "OK" : "ERROR",
                    r.note,
                    r.ok ? "—" : suggestGstSyncFix(r.note, r.period),
                  ].map(csvSafeCell).join(",")
                ),
              ];
              const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8;" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = `gst_api_sync_${errorsOnly ? "errors" : "log"}_${(gstin || entityName).replace(/[^a-zA-Z0-9]+/g, "_")}.csv`;
              document.body.appendChild(a);
              a.click();
              a.remove();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            };
            return (
              <div className="space-y-1.5 pt-0.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
                  <span className="font-semibold text-slate-700">
                    Sync Log: <strong className="text-emerald-700">{bulkResults.length - errRows.length} OK</strong> · <strong className={errRows.length > 0 ? "text-rose-700" : "text-slate-500"}>{errRows.length} Error(s)</strong>
                  </span>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {errRows.length > 0 && (
                      <button
                        type="button"
                        onClick={() => exportLogCsv(true)}
                        className="inline-flex items-center gap-1 rounded border border-rose-300 bg-rose-50 hover:bg-rose-100 px-2 py-0.5 font-bold text-rose-800"
                      >
                        <Download className="h-3 w-3" /> Errors CSV ({errRows.length})
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => exportLogCsv(false)}
                      className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-2 py-0.5 font-bold text-emerald-800"
                    >
                      <Download className="h-3 w-3" /> Full Sync Log CSV
                    </button>
                  </div>
                </div>
                <div className="flex flex-wrap gap-1.5 max-h-24 overflow-y-auto">
              {bulkResults.map((br, bi) => (
                <span
                  key={`${br.period}-${br.action}-${bi}`}
                  title={br.note}
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-mono font-bold ${
                    br.ok
                      ? "bg-emerald-50 border-emerald-300 text-emerald-800"
                      : "bg-rose-50 border-rose-300 text-rose-800"
                  }`}
                >
                  {br.ok ? "✓" : "✗"} {br.period} {br.action} ({br.note})
                </span>
              ))}
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* GSTR-3B Official Portal Summary vs ERP Books Reconciliation (GSTR-3B has NO invoice rows on GSTN!) */}
      {returnType === "GSTR3B" && gstr3bSummaries.length > 0 && (() => {
        const p3b = gstr3bSummaries.reduce(
          (acc, s) => {
            acc.outTxbl += s.outwardTaxable;
            acc.outTax += s.outwardTaxTotal;
            acc.rcm += s.rcmTaxTotal;
            acc.impg += s.itcAvlImpgIgst;
            acc.rev += s.itcRevTotal ?? 0;
            acc.netItc += s.itcNetTotal;
            acc.paidItc += s.taxPaidItcTotal;
            acc.paidCash += s.taxPaidCashTotal;
            return acc;
          },
          { outTxbl: 0, outTax: 0, rcm: 0, impg: 0, rev: 0, netItc: 0, paidItc: 0, paidCash: 0 }
        );
        const bOutSec = sectionMatrix.filter((s) => ["B2B", "B2CS", "EXP", "B2CL"].includes(s.code));
        const bOutTxbl = bOutSec.reduce((a, s) => a + s.booksTaxable, 0);
        const bOutTax = bOutSec.reduce((a, s) => a + s.booksTax, 0);
        const bRcmTax = sectionMatrix.filter((s) => ["B2B_RCM", "RCM"].includes(s.code)).reduce((a, s) => a + s.booksTax, 0);
        const bImpgTax = sectionMatrix.filter((s) => s.code === "IMPG").reduce((a, s) => a + s.booksTax, 0);
        const bRevTax = sectionMatrix.filter((s) => s.code === "PARTB_REVERSAL").reduce((a, s) => a + s.booksTax, 0);
        const bItcNet = sectionMatrix.filter((s) => ["IMPG", "IMPGSEZ", "ISD"].includes(s.code)).reduce((a, s) => a + s.booksTax, 0);
        const rows3b = [
          { code: "3.1(a)/(b)", label: "Outward Taxable Supplies (Taxable Value)", books: bOutTxbl, portal: p3b.outTxbl },
          { code: "3.1 Tax", label: "Total Output Tax Payable", books: bOutTax, portal: p3b.outTax },
          { code: "3.1(d)", label: "Inward Supplies Liable to Reverse Charge (RCM)", books: bRcmTax, portal: p3b.rcm },
          { code: "4A(1)", label: "ITC Available — Import of Goods (IMPG BOE IGST)", books: bImpgTax, portal: p3b.impg },
          { code: "4B", label: "ITC Reversed / Ineligible ITC", books: bRevTax, portal: p3b.rev },
          { code: "4C", label: "Net ITC Available (Portal 4C vs Books IMPG/ISD)", books: bItcNet, portal: p3b.netItc },
          { code: "6.1 Paid", label: "Tax Paid via ITC / Cash (Portal Only)", books: null as number | null, portal: p3b.paidItc + p3b.paidCash },
        ];
        return (
        <div className="bg-white border border-indigo-200 rounded-xl shadow-sm overflow-hidden text-xs">
          <div className="bg-[#1c1f2e] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="font-bold text-sm">
                GSTR-3B Official Portal Summary vs ERP Books Reconciliation ({gstr3bSummaries.length} month{gstr3bSummaries.length === 1 ? "" : "s"} cached)
              </div>
              <div className="text-[10.5px] text-indigo-200">
                GSTR-3B is a monthly summary return (no invoice rows on GSTN) — Portal vs Books matching is reconciled here directly!
              </div>
            </div>
            <span className="rounded-full bg-emerald-500/20 border border-emerald-400/40 px-2.5 py-0.5 text-[10px] font-bold text-emerald-200">
              ✓ {gstr3bSummaries.length} Filed Snapshot(s) Loaded
            </span>
          </div>
          <div className="p-3 space-y-3">
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-[11px] text-left">
                <thead className="bg-slate-100 text-[9.5px] uppercase text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-2.5 py-1.5">Table</th>
                    <th className="px-2.5 py-1.5">GSTR-3B Particular</th>
                    <th className="px-2.5 py-1.5 text-right">ERP Books ₹</th>
                    <th className="px-2.5 py-1.5 text-right text-sky-700">Filed 3B Portal ₹</th>
                    <th className="px-2.5 py-1.5 text-right">Diff (Books − 3B)</th>
                    <th className="px-2.5 py-1.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rows3b.map((r) => {
                    const diff = r.books !== null ? r.books - r.portal : null;
                    const ok = diff !== null && Math.abs(diff) <= 10;
                    return (
                      <tr key={r.code} className={ok ? "bg-emerald-50/45" : "hover:bg-slate-50"}>
                        <td className="px-2.5 py-1.5 font-mono font-bold text-[#4c3cce] whitespace-nowrap">{r.code}</td>
                        <td className="px-2.5 py-1.5 font-semibold text-slate-900">{r.label}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono">{r.books !== null ? `₹${fmtInr(r.books)}` : "—"}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono font-semibold text-sky-900">₹{fmtInr(r.portal)}</td>
                        <td className={`px-2.5 py-1.5 text-right font-mono font-bold ${diff === null ? "text-slate-400" : ok ? "text-emerald-700" : "text-rose-700"}`}>
                          {diff !== null ? `₹${fmtInr(diff)}` : "—"}
                        </td>
                        <td className="px-2.5 py-1.5 whitespace-nowrap">
                          {diff === null ? (
                            <span className="rounded-full bg-sky-50 border border-sky-200 px-2 py-0.5 text-[9.5px] font-bold text-sky-800">Portal Filed</span>
                          ) : ok ? (
                            <span className="rounded-full bg-emerald-100 border border-emerald-300 px-2 py-0.5 text-[9.5px] font-bold text-emerald-900">✓ Reconciled</span>
                          ) : (
                            <span className="rounded-full bg-rose-100 border border-rose-300 px-2 py-0.5 text-[9.5px] font-bold text-rose-900">Diff</span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div className="overflow-x-auto max-h-52 rounded-lg border border-slate-200">
              <table className="w-full text-[10.5px] text-left">
                <thead className="bg-slate-50 text-[9px] uppercase text-slate-600 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="px-2.5 py-1.5">Month</th>
                    <th className="px-2 py-1.5 text-right">3.1(a) Out Txbl</th>
                    <th className="px-2 py-1.5 text-right">3.1 Output Tax</th>
                    <th className="px-2 py-1.5 text-right">3.1(d) RCM</th>
                    <th className="px-2 py-1.5 text-right">4A(1) IMPG</th>
                    <th className="px-2 py-1.5 text-right">4B Rev</th>
                    <th className="px-2 py-1.5 text-right">4C Net ITC</th>
                    <th className="px-2 py-1.5 text-right">6.1 Paid (ITC / Cash)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {gstr3bSummaries.map((s) => (
                    <tr key={s.retPeriod} className="hover:bg-indigo-50/40">
                      <td className="px-2.5 py-1 font-mono font-bold whitespace-nowrap">{mmYyyyToLabel(s.retPeriod) || s.retPeriod}</td>
                      <td className="px-2 py-1 text-right font-mono">₹{fmtInr(s.outwardTaxable)}</td>
                      <td className="px-2 py-1 text-right font-mono font-semibold text-slate-900">₹{fmtInr(s.outwardTaxTotal)}</td>
                      <td className="px-2 py-1 text-right font-mono">₹{fmtInr(s.rcmTaxTotal)}</td>
                      <td className="px-2 py-1 text-right font-mono text-sky-800">₹{fmtInr(s.itcAvlImpgIgst)}</td>
                      <td className="px-2 py-1 text-right font-mono text-purple-800">₹{fmtInr(s.itcRevTotal ?? 0)}</td>
                      <td className="px-2 py-1 text-right font-mono font-semibold text-emerald-800">₹{fmtInr(s.itcNetTotal)}</td>
                      <td className="px-2 py-1 text-right font-mono text-indigo-900">₹{fmtInr(s.taxPaidItcTotal)} / ₹{fmtInr(s.taxPaidCashTotal)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
        );
      })()}

      {/* GSTR-9 Official GSTN Portal View & GSTR-9C Offline Utility Excel Workbook Tabs */}
      {returnType === "GSTR9_9C" && gstr9And9c && (
        <GstGstr9And9cTables
          data={gstr9And9c}
          gstin={gstin}
          entityName={entityName}
          periodLabel={allPeriodsMode ? "All Periods" : `${isoToDmy(effectiveFrom)} → ${isoToDmy(effectiveTo)}`}
          booksHsn={gstr1ExtraTables?.booksHsn ?? []}
          reconRows={report?.rows}
          gstr3bAgg={gstr3bSummaries.reduce(
            (acc, s) => {
              acc.months += 1;
              acc.outwardTaxable += s.outwardTaxable;
              acc.outwardTaxTotal += s.outwardTaxTotal;
              acc.rcmTaxTotal += s.rcmTaxTotal;
              acc.itcImpg += s.itcAvlImpgIgst;
              acc.itcRev += s.itcRevTotal ?? 0;
              acc.itcNet += s.itcNetTotal;
              acc.paidItc += s.taxPaidItcTotal;
              acc.paidCash += s.taxPaidCashTotal;
              return acc;
            },
            { months: 0, outwardTaxable: 0, outwardTaxTotal: 0, rcmTaxTotal: 0, itcImpg: 0, itcRev: 0, itcNet: 0, paidItc: 0, paidCash: 0 }
          )}
        />
      )}

      {/* Clean 4-Stage TallyPrime Flow: Periods → Summary → Party-wise → Voucher-wise */}
      {returnType !== "GSTR9_9C" && report && (() => {
        const portalLoaded = scopedSummary.portalCount > 0;
        const notMatchedTotal = scopedSummary.notMatched;
        const uncertainTotal = scopedSummary.uncertain + scopedSummary.masterConflict;
        const activeSectionObj = sectionFilter !== "ALL" ? sectionMatrix.find((s) => s.code === sectionFilter) : null;
        const activePeriodLabel = periodFilter === "ALL"
          ? (allPeriodsMode ? "All Periods (All Records)" : `${isoToDmy(effectiveFrom)} → ${isoToDmy(effectiveTo)}`)
          : `${mmYyyyToLabel(periodFilter) || periodFilter} (${periodFilter})`;
        const totBooksIgst = scopedSummary.booksIgst;
        const totBooksCgst = scopedSummary.booksCgst;
        const totBooksSgst = scopedSummary.booksSgst;
        const totPortalIgst = scopedSummary.portalIgst;
        const totPortalCgst = scopedSummary.portalCgst;
        const totPortalSgst = scopedSummary.portalSgst;
        const isFullPageRecon = reconStage === "party" || reconStage === "voucher" || summaryDrillTab !== null;
        return (
        <div
          className={
            isFullPageRecon
              ? "fixed inset-0 z-[55] flex flex-col bg-[#f5f7fb] overflow-hidden"
              : "bg-white border border-slate-300 rounded-xl shadow-sm overflow-hidden"
          }
        >
          <div className="bg-[#1c1f2e] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs shrink-0">
            <div className="flex flex-wrap items-center gap-1.5 min-w-0">
              {isFullPageRecon && (
                <>
                  <button
                    type="button"
                    onClick={() => window.dispatchEvent(new CustomEvent("erp:toggle-menu"))}
                    className="inline-flex items-center gap-1 rounded border border-indigo-400/60 bg-indigo-500/20 hover:bg-indigo-500/35 px-2 py-1 text-[10.5px] font-bold text-indigo-100"
                    title="Show Navigation Menu"
                  >
                    <Menu className="h-3.5 w-3.5" /> Menu
                  </button>
                  <button
                    type="button"
                    onClick={() => popReconView()}
                    className="inline-flex items-center gap-1 rounded border border-white/30 bg-white/10 hover:bg-white/20 px-2.5 py-1 text-[10.5px] font-bold text-white"
                    title="Back one level (Esc)"
                  >
                    ← Back (Esc)
                  </button>
                  <span className="text-slate-500">|</span>
                </>
              )}
              <button type="button" onClick={() => { stageHistoryRef.current = []; setSummaryDrillTab(null); setSelectedPartyLabel(null); setFocusedRowIdx(0); setReconStage("summary"); setPeriodFilter("ALL"); setSectionFilter("ALL"); setCategoryFilter("ALL"); setBucketFilter("ALL"); setSearchQuery(""); }} className={`font-bold hover:underline ${reconStage === "summary" ? "text-amber-300" : "text-indigo-200"}`}>
                {returnType} — Section-Wise ({periodFilter === "ALL" ? activePeriodLabel : mmYyyyToLabel(periodFilter)})
              </button>
              <span className="text-slate-400">›</span>
              <button type="button" onClick={() => { pushReconView(); setSummaryDrillTab(null); setSelectedPartyLabel(null); setReconStage("periods"); setSectionFilter("ALL"); setCategoryFilter("ALL"); setBucketFilter("ALL"); setSearchQuery(""); }} className={`font-semibold hover:underline ${reconStage === "periods" ? "text-white" : "text-indigo-200"}`}>
                Months ({periodMatrix.length})
              </button>
              {activeSectionObj && (
                <>
                  <span className="text-slate-400">›</span>
                  <button type="button" onClick={() => { pushReconView(); setSummaryDrillTab(null); setSelectedPartyLabel(null); setReconStage("party"); setCategoryFilter("ALL"); setBucketFilter("ALL"); setSearchQuery(""); setRegisterViewMode("party"); }} className={`font-semibold hover:underline ${reconStage === "party" ? "text-white" : "text-indigo-200"}`}>
                    {activeSectionObj.title}
                  </button>
                </>
              )}
              {summaryDrillTab && (
                <>
                  <span className="text-slate-400">›</span>
                  <span className="font-semibold text-amber-200">
                    {summaryDrillTab === "HSN" ? "Table 12 — HSN Summary" : summaryDrillTab === "DOCS" ? "Table 13 — Documents Issued" : "Table 8 — Nil / Exempt"}
                  </span>
                </>
              )}
              {reconStage === "voucher" && (
                <>
                  <span className="text-slate-400">›</span>
                  <span className="font-semibold text-amber-200">
                    {selectedPartyLabel
                      ? selectedPartyLabel
                      : bucketFilter === "RECONCILED"
                        ? "Reconciled ✓"
                        : bucketFilter === "NOT_MATCHED"
                          ? "Mismatch"
                          : bucketFilter === "BOOKS_ONLY"
                            ? "Available Only in Book"
                            : bucketFilter === "PORTAL_ONLY"
                              ? "Available Only in Portal"
                              : bucketFilter === "PERIOD_MISMATCH"
                                ? "Period Diff"
                                : bucketFilter === "UNCERTAIN"
                                  ? "Uncertain (Needs Fix)"
                                  : "Voucher-wise"}
                  </span>
                </>
              )}
              <span className="hidden xl:inline ml-2 rounded bg-white/10 px-1.5 py-0.5 text-[9.5px] font-mono text-indigo-100">
                ↑/↓ Select • Enter Open • Esc Back
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
              {returnType === "GSTR1A" && (
                <button
                  type="button"
                  disabled={bulkSyncing}
                  onClick={() => {
                    const targetP = periodFilter !== "ALL" ? [periodFilter] : plannedPeriods;
                    void runGspSyncForPeriods(targetP, "GSTR1A");
                  }}
                  className="inline-flex items-center gap-1 rounded bg-emerald-500 hover:bg-emerald-400 px-2.5 py-1 font-bold text-slate-950 disabled:opacity-50"
                  title="Fetch live GSTR-1A amendment entries directly from GSTN Portal API"
                >
                  <CloudDownload className="h-3 w-3" /> Fetch GSTR-1A (API)
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setAllPeriodsMode((prev) => !prev);
                  setPeriodFilter("ALL");
                  setReconStage("summary");
                }}
                className={`rounded px-2 py-1 font-bold border transition ${allPeriodsMode ? "bg-sky-400 text-slate-950 border-sky-300" : "bg-white/10 text-sky-200 border-white/20 hover:bg-white/20"}`}
                title="Load and reconcile ALL records across every month & year in the database"
              >
                {allPeriodsMode ? "✓ All Periods Loaded" : "Load All Periods"}
              </button>
              <select
                value={periodFilter}
                onChange={(e) => {
                  const val = e.target.value;
                  setPeriodFilter(val);
                  if (val !== "ALL" && reconStage === "periods") setReconStage("summary");
                }}
                aria-label="Filter reconciliation by GST period"
                className="rounded border border-white/25 bg-slate-800 px-2 py-1 font-mono text-[10.5px] font-bold text-white"
              >
                <option value="ALL">All Periods ({periodDropdownOptions.length})</option>
                {periodDropdownOptions.map((p) => (
                  <option key={p} value={p}>{mmYyyyToLabel(p)} ({p})</option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setShowMlExceptions((v) => !v)}
                className={`inline-flex items-center gap-1 rounded px-2 py-1 font-bold transition ${
                  showMlExceptions ? "bg-amber-400 text-slate-950" : "bg-amber-500/90 hover:bg-amber-400 text-slate-950"
                }`}
                title="Open GST Reconciliation ML Model & Heading-Wise Exceptions Report"
              >
                <Sparkles className="h-3 w-3" /> ML Exceptions
              </button>
              <button
                type="button"
                onClick={() => exportPeriodReconCsv(periodFilter)}
                className="inline-flex items-center gap-1 rounded bg-white/15 hover:bg-white/25 px-2 py-1 font-semibold text-white"
                title="Download CSV for active period (or All Periods)"
              >
                <Download className="h-3 w-3" /> CSV
              </button>
              {uncertainTotal > 0 && (
                <button type="button" onClick={() => { setSectionFilter("ALL"); setBucketFilter("UNCERTAIN"); setReconStage("voucher"); setRegisterViewMode("voucher"); }} className="rounded bg-amber-500 hover:bg-amber-400 px-2 py-1 font-bold text-slate-950">
                  Uncertain ({uncertainTotal})
                </button>
              )}
              <button type="button" disabled={syncingVchStatuses} onClick={() => void syncAllVoucherStatuses()} className="rounded bg-white/15 hover:bg-white/25 px-2 py-1 font-semibold text-white disabled:opacity-40">
                {syncingVchStatuses ? "Syncing..." : "Sync Status"}
              </button>
              <button type="button" onClick={() => { if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("erp:open-new-entry", { detail: { voucherType: returnType === "GSTR1" || returnType === "GSTR1A" ? "SALES" : "PURCHASE", entityId } })); }} className="rounded bg-emerald-500 hover:bg-emerald-400 px-2 py-1 font-bold text-slate-950">
                + Add Vch
              </button>
            </div>
          </div>

          {/* Stage Switcher + Active Period Strip */}
          <div className="bg-slate-50 border-b border-slate-200 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-1">
              {([
                ["summary", "1. Section-Wise (Period)"],
                ["party", "2. Party-wise"],
                ["voucher", `3. Vouchers (${periodScopedRows.length})`],
                ["periods", `4. Month-Wise & Sync (${periodMatrix.length})`],
              ] as const).map(([st, lbl]) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => {
                    setReconStage(st);
                    if (st === "party") setRegisterViewMode("party");
                    if (st === "voucher") setRegisterViewMode("voucher");
                  }}
                  className={`rounded-lg px-2.5 py-1 font-bold border transition ${reconStage === st ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white text-slate-700 border-slate-300 hover:bg-indigo-50"}`}
                >
                  {lbl}
                </button>
              ))}
              {periodFilter !== "ALL" && (
                <button
                  type="button"
                  onClick={() => { setPeriodFilter("ALL"); setReconStage("summary"); }}
                  className="ml-1 rounded-full border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-0.5 text-[10.5px] font-bold text-[#4c3cce]"
                >
                  × Whole Period ({mmYyyyToLabel(periodFilter)})
                </button>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-2 text-[10.5px] text-slate-600">
              <span>Scope: <strong className="text-slate-900">{activePeriodLabel}</strong></span>
              <span>•</span>
              <span className="font-mono">Black = Books · <span className="text-sky-700 italic">Blue = Portal</span></span>
              {reconStage === "periods" && (
                <>
                  <span>•</span>
                  <label className="inline-flex items-center gap-1 font-semibold text-slate-700">
                    Get Data Scope:
                    <select
                      value={periodSyncScope}
                      onChange={(e) => setPeriodSyncScope(e.target.value as "ACTIVE" | "ALL")}
                      className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10.5px] font-bold text-[#4c3cce]"
                    >
                      <option value="ACTIVE">{returnType} Only</option>
                      <option value="ALL">All Returns (1, 2A, 2B, 3B — Full Data)</option>
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={() => setPeriodSortDir((d) => (d === "ASC" ? "DESC" : "ASC"))}
                    className="rounded border border-slate-300 bg-white hover:bg-slate-100 px-1.5 py-0.5 font-semibold"
                  >
                    Sort: {periodSortDir === "ASC" ? "Oldest ↑" : "Newest ↓"}
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Inline Custom Period Bar (Always 1-click accessible — no digging inside Exchange Drawer!) */}
          <div className="bg-indigo-50/45 border-b border-indigo-100 px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-bold text-indigo-950 uppercase tracking-wide flex items-center gap-1">
                <Calendar className="h-3 w-3 text-[#4c3cce]" /> Custom Period:
              </span>
              <input
                type="date"
                value={customFromDraft}
                onChange={(e) => { if (e.target.value) setCustomFromDraft(e.target.value); }}
                aria-label="Custom reconciliation start date"
                className="rounded border border-indigo-300 bg-white px-2 py-0.5 font-mono text-[10.5px] font-semibold"
              />
              <span className="text-slate-400">→</span>
                <input
                  type="date"
                  max={istPeriodDefaults.todayIso}
                  value={customToDraft}
                  onChange={(e) => {
                    if (!e.target.value) return;
                    setCustomToDraft(e.target.value > istPeriodDefaults.todayIso ? istPeriodDefaults.todayIso : e.target.value);
                  }}
                  aria-label="Custom reconciliation end date"
                  className="rounded border border-indigo-300 bg-white px-2 py-0.5 font-mono text-[10.5px] font-semibold"
                />
                <button
                  type="button"
                  onClick={() => {
                    if (!customFromDraft || !customToDraft) return;
                    const rawF = customFromDraft <= customToDraft ? customFromDraft : customToDraft;
                    const rawT = customFromDraft <= customToDraft ? customToDraft : customFromDraft;
                    const t = rawT > istPeriodDefaults.todayIso ? istPeriodDefaults.todayIso : rawT;
                    const f = rawF > t ? t : rawF;
                    setAllPeriodsMode(false);
                    setPeriodFilter("ALL");
                    setCustomFrom(f);
                    setCustomTo(t);
                    setCustomFromDraft(f);
                    setCustomToDraft(t);
                    setReconStage("summary");
                  }}
                className="rounded bg-[#4c3cce] hover:bg-[#3f31b8] px-2.5 py-0.5 font-bold text-white"
              >
                Apply
              </button>
              {(() => {
                const istNow = new Date(Date.now() + 5.5 * 3600 * 1000);
                const y = istNow.getUTCFullYear();
                const m = istNow.getUTCMonth() + 1;
                const fyStart = m >= 4 ? y : y - 1;
                const prevM = m === 1 ? 12 : m - 1;
                const prevMY = m === 1 ? y - 1 : y;
                const capToday = (iso: string) => (iso > istPeriodDefaults.todayIso ? istPeriodDefaults.todayIso : iso);
                const presets: Array<{ lbl: string; f: string; t: string }> = [
                  { lbl: "This M", f: `${y}-${String(m).padStart(2, "0")}-01`, t: capToday(monthEndIso(y, m)) },
                  { lbl: "Last M", f: `${prevMY}-${String(prevM).padStart(2, "0")}-01`, t: monthEndIso(prevMY, prevM) },
                  { lbl: "Q1", f: `${fyStart}-04-01`, t: capToday(`${fyStart}-06-30`) },
                  { lbl: "Q2", f: `${fyStart}-07-01`, t: capToday(`${fyStart}-09-30`) },
                  { lbl: "Q3", f: `${fyStart}-10-01`, t: capToday(`${fyStart}-12-31`) },
                  { lbl: "Q4", f: `${fyStart + 1}-01-01`, t: capToday(`${fyStart + 1}-03-31`) },
                  { lbl: `FY ${String(fyStart).slice(2)}-${String(fyStart + 1).slice(2)}`, f: `${fyStart}-04-01`, t: capToday(`${fyStart + 1}-03-31`) },
                  { lbl: `FY ${String(fyStart - 1).slice(2)}-${String(fyStart).slice(2)}`, f: `${fyStart - 1}-04-01`, t: `${fyStart}-03-31` },
                ].filter((pr) => pr.f <= istPeriodDefaults.todayIso);
                return presets.map((p) => {
                  const active = !allPeriodsMode && effectiveFrom === p.f && effectiveTo === p.t;
                  return (
                    <button
                      key={p.lbl}
                      type="button"
                      onClick={() => {
                        setAllPeriodsMode(false);
                        setPeriodFilter("ALL");
                        setCustomFrom(p.f);
                        setCustomTo(p.t);
                        setCustomFromDraft(p.f);
                        setCustomToDraft(p.t);
                        setReconStage("summary");
                      }}
                      className={`rounded border px-2 py-0.5 font-semibold transition ${
                        active
                          ? "bg-[#1c1f2e] text-white border-[#1c1f2e]"
                          : "bg-white text-slate-700 border-slate-300 hover:bg-indigo-100"
                      }`}
                    >
                      {p.lbl}
                    </button>
                  );
                });
              })()}
              {(customFrom !== null || customTo !== null) && (
                <button
                  type="button"
                  onClick={() => {
                    setCustomFrom(null);
                    setCustomTo(null);
                    setCustomFromDraft(fromDate);
                    setCustomToDraft(toDate);
                  }}
                  className="text-rose-700 font-semibold hover:underline ml-1"
                >
                  Reset
                </button>
              )}
            </div>
            <span className="font-mono text-[10px] font-bold text-indigo-900">
              {allPeriodsMode ? "ALL DATES" : `${isoToDmy(effectiveFrom)} → ${isoToDmy(effectiveTo)}`}
            </span>
          </div>

          <div className={isFullPageRecon ? "flex-1 min-h-0 overflow-auto p-3 sm:p-4 space-y-2.5 bg-[#f5f7fb]" : "p-3 space-y-2.5"}>
          {!portalLoaded && (
            <div className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-1.5 text-[11px] text-sky-950 flex flex-wrap items-center justify-between gap-2">
              <span>Portal data is not loaded yet for <strong>{activePeriodLabel}</strong> — click <strong>Get Data</strong> on any period row below, <strong>GST Exchange &amp; Range Sync</strong>, or <strong>Import JSON</strong>.</span>
              <button type="button" onClick={() => setShowExchangeDrawer(true)} className="rounded bg-[#4c3cce] px-2 py-0.5 text-[10px] font-bold text-white">Open Sync</button>
            </div>
          )}

          {reconStage === "periods" && (
            <div className="overflow-x-auto border border-slate-300 rounded-lg">
              <table className="w-full text-[11.5px] text-left">
                <thead className="bg-slate-100 text-slate-700 text-[10px] uppercase border-b border-slate-300">
                  <tr>
                    <th className="px-3 py-2">Period (Return Month)</th>
                    <th className="px-2 py-2 text-center text-emerald-800">Matched</th>
                    <th className="px-2 py-2 text-center text-rose-700">Not Matched</th>
                    <th className="px-2 py-2 text-center text-purple-800">Period Diff</th>
                    <th className="px-2 py-2 text-center text-amber-800">Only Books</th>
                    <th className="px-2 py-2 text-center text-sky-800">Only Portal</th>
                    <th className="px-2 py-2 text-right">Bills</th>
                    <th className="px-2.5 py-2 text-right">Taxable ₹</th>
                    <th className="px-2.5 py-2 text-right">Total Tax ₹</th>
                    <th className="px-2.5 py-2 text-right">Diff ₹</th>
                    <th className="px-3 py-2 text-right">Get Data / Export</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {periodMatrix.length === 0 ? (
                    <tr><td colSpan={11} className="px-4 py-8 text-center text-slate-400">No periods found for this range. Click <strong>Load All Periods</strong> or adjust the date filter.</td></tr>
                  ) : periodMatrix.map((pm, pmIdx) => {
                    const hasData = pm.booksCount > 0 || pm.portalCount > 0;
                    const isActive = periodFilter === pm.period;
                    const isFocused = pmIdx === focusedRowIdx;
                    const diffClass = pm.portalCount === 0 && pm.booksCount === 0
                      ? "text-slate-400"
                      : Math.abs(pm.diffTax) <= 1
                        ? "text-emerald-700"
                        : "text-rose-700";
                    return (
                      <tr
                        key={pm.period}
                        data-recon-row-idx={pmIdx}
                        onClick={() => {
                          pushReconView();
                          setPeriodFilter(pm.period);
                          setSectionFilter("ALL");
                          setCategoryFilter("ALL");
                          setBucketFilter("ALL");
                          setSelectedPartyLabel(null);
                          setReconStage("summary");
                        }}
                        className={`cursor-pointer align-middle transition ${isFocused ? "ring-2 ring-inset ring-[#4c3cce] bg-indigo-50/70" : isActive ? "bg-indigo-50 ring-1 ring-inset ring-indigo-300" : hasData ? "hover:bg-amber-50/70" : "opacity-60 hover:opacity-100 hover:bg-slate-50"}`}
                        title="Click row to open section-wise reconciliation for this period"
                      >
                        <td className="px-3 py-2 whitespace-nowrap">
                          <div className="font-bold text-slate-900 flex items-center gap-1.5">
                            <Calendar className="h-3.5 w-3.5 text-[#4c3cce] shrink-0" />
                            <span>{pm.label}</span>
                            <span className="font-mono text-[10px] text-slate-500">({pm.period})</span>
                          </div>
                          <div className="text-[10px] pl-5 text-sky-700 italic">
                            {pm.portalCount > 0 ? "Portal synced · Click for Summary →" : hasData ? "Awaiting Portal data · Click Get Data →" : "No Books or Portal rows yet"}
                          </div>
                        </td>
                        <td className="px-2 py-2 text-center" onClick={(e) => { if (pm.matched > 0) { e.stopPropagation(); setPeriodFilter(pm.period); setSectionFilter("ALL"); setBucketFilter("RECONCILED"); setReconStage("voucher"); setRegisterViewMode("voucher"); } }}>
                          {pm.matched > 0 ? <span className="rounded-full bg-emerald-100 border border-emerald-300 px-2 py-0.5 font-mono text-[10.5px] font-bold text-emerald-800 hover:bg-emerald-200">{pm.matched}</span> : <span className="text-slate-300">0</span>}
                        </td>
                        <td className="px-2 py-2 text-center" onClick={(e) => { if (pm.notMatched > 0) { e.stopPropagation(); setPeriodFilter(pm.period); setSectionFilter("ALL"); setBucketFilter("NOT_MATCHED"); setReconStage("voucher"); setRegisterViewMode("voucher"); } }}>
                          {pm.notMatched > 0 ? <span className="rounded-full bg-rose-100 border border-rose-300 px-2 py-0.5 font-mono text-[10.5px] font-bold text-rose-800 hover:bg-rose-200">{pm.notMatched}</span> : <span className="text-slate-300">0</span>}
                        </td>
                        <td className="px-2 py-2 text-center" onClick={(e) => { if (pm.periodDiff > 0) { e.stopPropagation(); setPeriodFilter(pm.period); setSectionFilter("ALL"); setBucketFilter("PERIOD_MISMATCH"); setReconStage("voucher"); setRegisterViewMode("voucher"); } }}>
                          {pm.periodDiff > 0 ? <span className="rounded-full bg-purple-100 border border-purple-300 px-2 py-0.5 font-mono text-[10.5px] font-bold text-purple-800 hover:bg-purple-200">{pm.periodDiff}</span> : <span className="text-slate-300">0</span>}
                        </td>
                        <td className="px-2 py-2 text-center" onClick={(e) => { if (pm.onlyBooks > 0) { e.stopPropagation(); setPeriodFilter(pm.period); setSectionFilter("ALL"); setBucketFilter("BOOKS_ONLY"); setReconStage("voucher"); setRegisterViewMode("voucher"); } }}>
                          {pm.onlyBooks > 0 ? <span className="rounded-full bg-amber-100 border border-amber-300 px-2 py-0.5 font-mono text-[10.5px] font-bold text-amber-900 hover:bg-amber-200">{pm.onlyBooks}</span> : <span className="text-slate-300">0</span>}
                        </td>
                        <td className="px-2 py-2 text-center" onClick={(e) => { if (pm.onlyPortal > 0) { e.stopPropagation(); setPeriodFilter(pm.period); setSectionFilter("ALL"); setBucketFilter("PORTAL_ONLY"); setReconStage("voucher"); setRegisterViewMode("voucher"); } }}>
                          {pm.onlyPortal > 0 ? <span className="rounded-full bg-sky-100 border border-sky-300 px-2 py-0.5 font-mono text-[10.5px] font-bold text-sky-900 hover:bg-sky-200">{pm.onlyPortal}</span> : <span className="text-slate-300">0</span>}
                        </td>
                        <td className="px-2 py-2 text-right font-mono whitespace-nowrap">
                          <div className="font-semibold text-slate-900">{pm.booksCount}</div>
                          <div className="text-sky-700 italic text-[10.5px]">{pm.portalCount}</div>
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono whitespace-nowrap">
                          <div className="text-slate-900">{pm.booksTaxable !== 0 ? `₹${fmtInr(pm.booksTaxable)}` : "—"}</div>
                          <div className="text-sky-700 italic text-[10.5px]">{pm.portalTaxable !== 0 ? `₹${fmtInr(pm.portalTaxable)}` : "—"}</div>
                        </td>
                        <td className="px-2.5 py-2 text-right font-mono font-bold whitespace-nowrap">
                          <div className="text-slate-900">₹{fmtInr(pm.booksTax)}</div>
                          <div className="text-sky-700 italic text-[10.5px]">₹{fmtInr(pm.portalTax)}</div>
                        </td>
                        <td className={`px-2.5 py-2 text-right font-mono font-bold whitespace-nowrap ${diffClass}`}>
                          {hasData ? `₹${fmtInr(Math.abs(pm.diffTax) < 0.005 ? 0 : pm.diffTax)}` : "—"}
                        </td>
                        <td className="px-3 py-2 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1">
                            {(() => {
                              const pIdx = mmYyyyToIdx(pm.period);
                              const rowMin = minGstPeriodIdxFor(periodSyncScope === "ALL" ? "GSTR1" : returnType, entityRegDate);
                              const isPreReg = pIdx !== null && pIdx < rowMin.minIdx;
                              if (isPreReg) {
                                return (
                                  <span
                                    className="inline-flex items-center rounded border border-amber-300 bg-amber-50 px-2 py-1 text-[10px] font-bold text-amber-900"
                                    title={rowMin.source === "REG_DATE" && entityRegDate ? `Before GST Registration Date (${isoToGstDmy(entityRegDate)})` : `Before return launch (${rowMin.minMmYyyy})`}
                                  >
                                    {rowMin.source === "REG_DATE" ? "Pre-Reg." : "Pre-Launch"}
                                  </span>
                                );
                              }
                              return (
                                <button
                                  type="button"
                                  disabled={bulkSyncing}
                                  onClick={() => void fetchSinglePeriodData(pm.period)}
                                  className="inline-flex items-center gap-1 rounded bg-[#4c3cce] hover:bg-[#3f31b8] disabled:opacity-40 px-2 py-1 text-[10px] font-bold text-white"
                                  title={`Download ${periodSyncScope === "ALL" ? "All Returns (1, 2A, 2B, 3B)" : returnType} from GST Portal API for ${pm.label}`}
                                >
                                  <CloudDownload className="h-3 w-3" /> Get Data
                                </button>
                              );
                            })()}
                            <button
                              type="button"
                              disabled={!hasData}
                              onClick={() => exportPeriodReconCsv(pm.period)}
                              className="inline-flex items-center gap-0.5 rounded border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-35 px-1.5 py-1 text-[10px] font-bold text-slate-700"
                              title={`Download CSV reconciliation for ${pm.label}`}
                            >
                              <Download className="h-2.5 w-2.5" /> CSV
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot className="bg-slate-100 border-t-2 border-slate-400 font-mono font-bold">
                  <tr>
                    <td className="px-3 py-2 font-sans">
                      <div className="text-slate-900">All Periods Total (Books)</div>
                      <div className="text-sky-700 italic text-[10.5px]">All Periods Total (Portal)</div>
                    </td>
                    <td className="px-2 py-2 text-center text-emerald-800">{report.triage.reconciled}</td>
                    <td className="px-2 py-2 text-center text-rose-700">{report.triage.mismatched + report.triage.masterConflict}</td>
                    <td className="px-2 py-2 text-center text-purple-800" title="Unique cross-period vouchers">{report.triage.periodMismatch}</td>
                    <td className="px-2 py-2 text-center text-amber-800">{report.triage.booksOnly}</td>
                    <td className="px-2 py-2 text-center text-sky-800">{report.triage.portalOnly}</td>
                    <td className="px-2 py-2 text-right">
                      <div className="text-slate-900">{report.totals.booksCount}</div>
                      <div className="text-sky-700 italic text-[10.5px]">{report.totals.portalCount}</div>
                    </td>
                    <td className="px-2.5 py-2 text-right">
                      <div className="text-slate-900">₹{fmtInr(report.totals.booksTaxable)}</div>
                      <div className="text-sky-700 italic text-[10.5px]">₹{fmtInr(report.totals.portalTaxable)}</div>
                    </td>
                    <td className="px-2.5 py-2 text-right">
                      <div className="text-slate-900">₹{fmtInr(report.totals.booksTax)}</div>
                      <div className="text-sky-700 italic text-[10.5px]">₹{fmtInr(report.totals.portalTax)}</div>
                    </td>
                    <td className={`px-2.5 py-2 text-right ${Math.abs(report.totals.varianceTax) <= 1 ? "text-emerald-700" : "text-rose-700"}`}>
                      ₹{fmtInr(report.totals.varianceTax)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <button
                        type="button"
                        onClick={() => exportPeriodReconCsv("ALL")}
                        className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-2 py-1 text-[10px] font-sans font-bold text-emerald-800"
                      >
                        <Download className="h-3 w-3" /> All Periods CSV
                      </button>
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          )}

          {/* Always-Visible Compact Section-Wise Strip (B2B / CDNR / IMPG / EXP / ...) + Toggleable Error Category Pills */}
          {report && (() => {
            const hasErrFilter = categoryFilter !== "ALL";
            const errExpanded = showInlineFilters || hasErrFilter;
            const visibleSections = sectionMatrix.filter((sec) => {
              const totalSecRows = sec.matched + sec.notMatched + sec.onlyBooks + sec.onlyPortal + sec.uncertain;
              return totalSecRows > 0 || sectionFilter === sec.code || showInlineFilters;
            });
            return (
            <div className="space-y-2 pb-2 border-b border-slate-200">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[10.5px]">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="font-bold uppercase text-slate-600 mr-0.5">Section-Wise ({returnType}):</span>
                  <button
                    type="button"
                    onClick={() => { setSectionFilter("ALL"); setCategoryFilter("ALL"); }}
                    className={`rounded-full border px-2.5 py-0.5 font-bold transition ${
                      sectionFilter === "ALL" ? "bg-[#1c1f2e] text-white border-[#1c1f2e]" : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"
                    }`}
                  >
                    All ({periodScopedRows.length})
                  </button>
                  {visibleSections.map((sec) => {
                    const totalSecRows = sec.matched + sec.notMatched + sec.onlyBooks + sec.onlyPortal + sec.uncertain;
                    const active = sectionFilter === sec.code;
                    return (
                      <button
                        key={sec.code}
                        type="button"
                        onClick={() => {
                          setSectionFilter(sec.code);
                          setCategoryFilter("ALL");
                          if (reconStage === "periods") setReconStage("summary");
                        }}
                        className={`rounded-full border px-2.5 py-0.5 font-bold transition ${
                          active
                            ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                            : totalSecRows > 0
                              ? "bg-indigo-50/80 text-indigo-950 border-indigo-200 hover:bg-indigo-100"
                              : "bg-slate-50 text-slate-400 border-slate-200 hover:text-slate-600"
                        }`}
                      >
                        {sec.code === "NIL" ? "EXEMPT / NIL" : sec.code.replace(/_/g, " ")} ({totalSecRows})
                        {sec.notMatched > 0 && <span className={`ml-1 rounded px-1 text-[9.5px] ${active ? "bg-rose-400/30 text-white" : "bg-rose-100 text-rose-800"}`}>{sec.notMatched}!</span>}
                      </button>
                    );
                  })}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {reconStage === "summary" && !summaryDrillTab && (() => {
                    const emptyCount = sectionMatrix.filter((s) => s.booksCount === 0 && s.portalCount === 0).length;
                    if (emptyCount === 0) return null;
                    return (
                      <button
                        type="button"
                        onClick={() => setShowEmptySections((v) => !v)}
                        className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 font-semibold transition ${
                          showEmptySections
                            ? "border-slate-500 bg-slate-700 text-white"
                            : "border-slate-300 bg-white text-slate-600 hover:bg-slate-100"
                        }`}
                      >
                        {showEmptySections ? `Hide Empty (${emptyCount})` : `Show Empty (${emptyCount})`}
                      </button>
                    );
                  })()}
                  <button
                    type="button"
                    onClick={() => setShowInlineFilters((v) => !v)}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 font-bold transition ${
                      errExpanded
                        ? "border-indigo-300 bg-indigo-50 text-[#4c3cce]"
                        : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                    }`}
                  >
                    <Filter className="h-3 w-3" />
                    {errExpanded ? "Hide Error Filters" : "Error Filters"}
                    {hasErrFilter && (
                      <span className="rounded-full bg-[#4c3cce] px-1.5 py-0 text-[9.5px] text-white">1</span>
                    )}
                  </button>
                  {(sectionFilter !== "ALL" || hasErrFilter) && (
                    <button
                      type="button"
                      onClick={() => { setSectionFilter("ALL"); setCategoryFilter("ALL"); }}
                      className="rounded-lg border border-rose-200 bg-rose-50 px-2 py-0.5 font-semibold text-rose-700 hover:bg-rose-100"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
              {errExpanded && (
              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                <span className="font-bold uppercase text-slate-500 mr-1">Error Category:</span>
                <button
                  type="button"
                  onClick={() => setCategoryFilter("ALL")}
                  className={`rounded-full border px-2 py-0.5 font-bold transition ${
                    categoryFilter === "ALL" ? "bg-slate-800 text-white border-slate-800" : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"
                  }`}
                >
                  All ({sectionScopedRows.length})
                </button>
                {activeCategoryBreakdown.map((cb) => {
                  if (cb.count === 0 && categoryFilter !== cb.category) return null;
                  const active = categoryFilter === cb.category;
                  return (
                    <button
                      key={cb.category}
                      type="button"
                      onClick={() => {
                        setCategoryFilter(cb.category);
                        setBucketFilter("ALL");
                        if (reconStage === "periods" || reconStage === "summary") {
                          setReconStage("party");
                          setRegisterViewMode("party");
                        }
                      }}
                      className={`rounded-full border px-2 py-0.5 font-bold transition ${
                        active ? "bg-[#4c3cce] text-white border-[#4c3cce]" : cb.pillClass
                      }`}
                      title={`${cb.label}${cb.taxImpact > 0 ? ` • Tax Impact: ₹${fmtInr(cb.taxImpact)}` : ""}`}
                    >
                      {cb.shortLabel}: {cb.count}
                      {cb.category !== "MATCHED" && cb.taxImpact > 0 && (
                        <span className="ml-1 opacity-80 font-mono">(₹{fmtInr(cb.taxImpact)})</span>
                      )}
                    </button>
                  );
                })}
              </div>
              )}
            </div>
            );
          })()}

          {reconStage === "summary" && !summaryDrillTab && (
            <div className="space-y-2">
              {/* End-to-End Sync Pipeline: Billing → Ledger → Reco → Return Filing */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10.5px]">
                <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                  <div className="font-bold text-slate-500 uppercase text-[9.5px]">1. Billing (Books)</div>
                  <div className="font-mono font-bold text-slate-900">{scopedSummary.booksCount} vch • ₹{fmtInr(scopedSummary.booksTax)}</div>
                </div>
                <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 px-2.5 py-1.5">
                  <div className="font-bold text-indigo-700 uppercase text-[9.5px]">2. Ledger Sync</div>
                  <div className="font-mono font-bold text-indigo-950">Taxable ₹{fmtInr(scopedSummary.booksTaxable)}</div>
                </div>
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 px-2.5 py-1.5">
                  <div className="font-bold text-emerald-700 uppercase text-[9.5px]">3. Portal Reco ({returnType})</div>
                  <div className="font-mono font-bold text-emerald-900">
                    {scopedSummary.booksCount > 0 ? Math.round((scopedSummary.matched / Math.max(1, scopedSummary.booksCount)) * 100) : 0}% matched ({scopedSummary.matched}/{scopedSummary.booksCount})
                  </div>
                </div>
                <div className={`rounded-lg border px-2.5 py-1.5 ${
                  portalLoaded && notMatchedTotal === 0 && scopedSummary.onlyBooks === 0 && scopedSummary.onlyPortal === 0
                    ? "border-emerald-400 bg-emerald-100/70"
                    : "border-amber-300 bg-amber-50/70"
                }`}>
                  <div className="font-bold text-slate-700 uppercase text-[9.5px]">4. Return Ready</div>
                  <div className="font-mono font-bold text-slate-900">
                    {portalLoaded && notMatchedTotal === 0 && scopedSummary.onlyBooks === 0 && scopedSummary.onlyPortal === 0
                      ? "✓ Ready to File"
                      : portalLoaded
                        ? `${notMatchedTotal + scopedSummary.onlyBooks + scopedSummary.onlyPortal} Action(s)`
                        : "Awaiting Portal Data"}
                  </div>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-lg border border-indigo-200 bg-indigo-50/50 px-3 py-1.5 text-[11px]">
                <span className="font-bold text-slate-700">Whole Period ({activePeriodLabel}):</span>
                <span className="font-mono text-slate-900">Books Tax <strong>₹{fmtInr(scopedSummary.booksTax)}</strong></span>
                <span className="font-mono text-sky-800">Portal Tax <strong>₹{fmtInr(scopedSummary.portalTax)}</strong></span>
                <span className={`font-mono font-bold ${Math.abs(scopedSummary.varianceTax) <= 1 ? "text-emerald-700" : "text-rose-700"}`}>
                  Diff ₹{fmtInr(Math.abs(scopedSummary.varianceTax) < 0.005 ? 0 : scopedSummary.varianceTax)}
                </span>
                <span className="ml-auto flex flex-wrap items-center gap-2 font-mono text-[10.5px]">
                  <span className="rounded-full bg-emerald-100 border border-emerald-300 px-2 py-0 text-emerald-900 font-bold">Matched {scopedSummary.matched}</span>
                  {notMatchedTotal > 0 && <span className="rounded-full bg-rose-100 border border-rose-300 px-2 py-0 text-rose-900 font-bold">Mismatch {notMatchedTotal}</span>}
                  {scopedSummary.periodDiff > 0 && <span className="rounded-full bg-purple-100 border border-purple-300 px-2 py-0 text-purple-900 font-bold">Period {scopedSummary.periodDiff}</span>}
                  {scopedSummary.onlyBooks > 0 && <span className="rounded-full bg-amber-100 border border-amber-300 px-2 py-0 text-amber-900 font-bold">Only Books {scopedSummary.onlyBooks}</span>}
                  {scopedSummary.onlyPortal > 0 && <span className="rounded-full bg-sky-100 border border-sky-300 px-2 py-0 text-sky-900 font-bold">Only Portal {scopedSummary.onlyPortal}</span>}
                </span>
              </div>
              <div className="rounded-md bg-slate-50 border border-slate-200 px-3 py-1 text-[10.5px] text-slate-700 flex flex-wrap items-center justify-between gap-2">
                <span>
                  <strong className="text-slate-900">Report Guide:</strong>{" "}
                  <span>Black = ERP Books</span> · <span className="text-sky-700 italic">Blue = GST Portal</span> ·{" "}
                  <span className="text-emerald-800 font-semibold">Green = Matched ✓</span> ·{" "}
                  <span className="text-rose-800 font-semibold">Red = Value/Tax Mismatch</span> ·{" "}
                  <span className="text-purple-800 font-semibold">Purple (P) = Period Diff Only</span>
                </span>
                <span className="text-[#4c3cce] font-semibold">Click any row or number badge to drill down to bill-level entries →</span>
              </div>
              <div className="overflow-x-auto border border-slate-300 rounded-lg">
              <table className="w-full text-[11.5px] text-left">
                <thead className="bg-slate-100 text-slate-700 text-[10px] uppercase border-b border-slate-300">
                  <tr>
                    <th className="px-3 py-2">Particulars ({returnType} Table / Section)</th>
                    <th className="px-2 py-2 text-center text-emerald-800">Matched</th>
                    <th className="px-2 py-2 text-center text-rose-700">Not Matched</th>
                    <th className="px-2 py-2 text-center text-amber-800">Only Books</th>
                    <th className="px-2 py-2 text-center text-sky-800">Only Portal</th>
                    <th className="px-2 py-2 text-right">Vch Count</th>
                    <th className="px-2.5 py-2 text-right">Taxable ₹</th>
                    <th className="px-2 py-2 text-right">IGST ₹</th>
                    <th className="px-2 py-2 text-right">CGST ₹</th>
                    <th className="px-2 py-2 text-right">SGST ₹</th>
                    <th className="px-3 py-2 text-right">Total Tax ₹</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {sectionMatrix
                    .filter((sec) => showEmptySections || sec.booksCount > 0 || sec.portalCount > 0 || sectionFilter === sec.code)
                    .map((sec, secIdx) => {
                    const hasData = sec.booksCount > 0 || sec.portalCount > 0;
                    const isFocused = secIdx === focusedRowIdx;
                    return (
                      <tr
                        key={sec.code}
                        data-recon-row-idx={secIdx}
                        onClick={() => {
                          if ((returnType === "GSTR1" || returnType === "GSTR1A") && sec.code === "NIL" && gstr1ExtraTables) {
                            setSummaryDrillTab("NIL");
                            return;
                          }
                          pushReconView();
                          setSectionFilter(sec.code);
                          setBucketFilter("ALL");
                          setSearchQuery("");
                          setSelectedPartyLabel(null);
                          setReconStage("party");
                          setRegisterViewMode("party");
                        }}
                        className={`cursor-pointer align-top transition ${
                          isFocused
                            ? "ring-2 ring-inset ring-[#4c3cce] bg-indigo-50/70"
                            : hasData && sec.matched > 0 && sec.notMatched === 0 && sec.periodDiff === 0 && sec.onlyBooks === 0 && sec.onlyPortal === 0 && sec.uncertain === 0
                              ? "bg-emerald-50/55 hover:bg-emerald-100/60"
                              : hasData
                                ? "hover:bg-amber-50/70"
                                : "opacity-65 hover:opacity-100 hover:bg-slate-50"
                        }`}
                        title={sec.code === "NIL" && (returnType === "GSTR1" || returnType === "GSTR1A") ? "Click to open Table 8 Nil / Exempt reconciliation below" : "Click row for Party-wise Books vs Portal summary"}
                      >
                        <td className="px-3 py-2">
                          <div className="font-bold text-slate-900 flex items-center gap-1.5"><Layers className="h-3.5 w-3.5 text-[#4c3cce] shrink-0" /><span>{sec.title}</span></div>
                          <div className="text-[10px] text-sky-700 italic pl-5">{hasData ? "Books (black) / Portal (blue) · Click for Party-wise →" : "No bills in this section"}</div>
                          {(() => {
                            const secCats = sec.catCounts;
                            const pills = MISMATCH_CATEGORY_ORDER.filter((c) => c !== "MATCHED" && (secCats[c] || 0) > 0);
                            if (pills.length === 0) return null;
                            return (
                              <div className="mt-1 pl-5 flex flex-wrap gap-1">
                                {pills.map((cat) => (
                                  <button
                                    key={cat}
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setSectionFilter(sec.code);
                                      setCategoryFilter(cat);
                                      setBucketFilter("ALL");
                                      setReconStage("party");
                                      setRegisterViewMode("party");
                                    }}
                                    className={`rounded border px-1.5 py-0 text-[9.5px] font-bold hover:opacity-80 ${MISMATCH_CATEGORY_META[cat].pillClass}`}
                                    title={`View ${MISMATCH_CATEGORY_META[cat].label} in ${sec.code}`}
                                  >
                                    {MISMATCH_CATEGORY_META[cat].shortLabel}: {secCats[cat]}
                                  </button>
                                ))}
                              </div>
                            );
                          })()}
                        </td>
                        <td className="px-2 py-2 text-center align-middle" onClick={(e) => { if (sec.matched > 0) { e.stopPropagation(); setSectionFilter(sec.code); setCategoryFilter("ALL"); setBucketFilter("RECONCILED"); setReconStage("voucher"); setRegisterViewMode("voucher"); } }}>
                          {sec.matched > 0 ? <span className="rounded-full bg-emerald-100 border border-emerald-300 px-2 py-0.5 font-mono text-[10.5px] font-bold text-emerald-800 hover:bg-emerald-200">{sec.matched}</span> : <span className="text-slate-300">0</span>}
                        </td>
                        <td className="px-2 py-2 text-center align-middle" onClick={(e) => { if (sec.notMatched > 0 || sec.periodDiff > 0) { e.stopPropagation(); setSectionFilter(sec.code); setCategoryFilter("ALL"); setBucketFilter(sec.notMatched > 0 ? "NOT_MATCHED" : "PERIOD_MISMATCH"); setReconStage("voucher"); setRegisterViewMode("voucher"); } }}>
                          <div className="inline-flex flex-wrap items-center justify-center gap-1">
                            {sec.notMatched > 0 ? <span className="rounded-full bg-rose-100 border border-rose-300 px-2 py-0.5 font-mono text-[10.5px] font-bold text-rose-800 hover:bg-rose-200" title="True Mismatches (Tax/Rate/Taxable/Master)">{sec.notMatched}</span> : sec.periodDiff === 0 ? <span className="text-slate-300">0</span> : null}
                            {sec.periodDiff > 0 && (
                              <span
                                onClick={(e) => { e.stopPropagation(); setSectionFilter(sec.code); setCategoryFilter("ALL"); setBucketFilter("PERIOD_MISMATCH"); setReconStage("voucher"); setRegisterViewMode("voucher"); }}
                                className="rounded-full bg-purple-100 border border-purple-300 px-1.5 py-0.5 font-mono text-[9.5px] font-bold text-purple-900 hover:bg-purple-200"
                                title="Period Difference only (values matched!)"
                              >
                                {sec.periodDiff}P
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-2 py-2 text-center align-middle" onClick={(e) => { if (sec.onlyBooks > 0) { e.stopPropagation(); setSectionFilter(sec.code); setCategoryFilter("ALL"); setBucketFilter("BOOKS_ONLY"); setReconStage("voucher"); setRegisterViewMode("voucher"); } }}>
                          {sec.onlyBooks > 0 ? <span className="rounded-full bg-amber-100 border border-amber-300 px-2 py-0.5 font-mono text-[10.5px] font-bold text-amber-900 hover:bg-amber-200">{sec.onlyBooks}</span> : <span className="text-slate-300">0</span>}
                        </td>
                        <td className="px-2 py-2 text-center align-middle" onClick={(e) => { if (sec.onlyPortal > 0) { e.stopPropagation(); setSectionFilter(sec.code); setCategoryFilter("ALL"); setBucketFilter("PORTAL_ONLY"); setReconStage("voucher"); setRegisterViewMode("voucher"); } }}>
                          {sec.onlyPortal > 0 ? <span className="rounded-full bg-sky-100 border border-sky-300 px-2 py-0.5 font-mono text-[10.5px] font-bold text-sky-900 hover:bg-sky-200">{sec.onlyPortal}</span> : <span className="text-slate-300">0</span>}
                        </td>
                        <td className="px-2 py-2 text-right font-mono whitespace-nowrap"><div className="font-semibold text-slate-900">{sec.booksCount}</div><div className="text-sky-700 italic text-[10.5px]">{sec.portalCount}</div></td>
                        <td className="px-2.5 py-2 text-right font-mono whitespace-nowrap"><div className="text-slate-900">{sec.booksTaxable !== 0 ? `₹${fmtInr(sec.booksTaxable)}` : "—"}</div><div className="text-sky-700 italic text-[10.5px]">{sec.portalTaxable !== 0 ? `₹${fmtInr(sec.portalTaxable)}` : "—"}</div></td>
                        <td className="px-2 py-2 text-right font-mono whitespace-nowrap"><div className="text-slate-900">{sec.booksIgst !== 0 ? `₹${fmtInr(sec.booksIgst)}` : "—"}</div><div className="text-sky-700 italic text-[10.5px]">{sec.portalIgst !== 0 ? `₹${fmtInr(sec.portalIgst)}` : "—"}</div></td>
                        <td className="px-2 py-2 text-right font-mono whitespace-nowrap"><div className="text-slate-900">{sec.booksCgst !== 0 ? `₹${fmtInr(sec.booksCgst)}` : "—"}</div><div className="text-sky-700 italic text-[10.5px]">{sec.portalCgst !== 0 ? `₹${fmtInr(sec.portalCgst)}` : "—"}</div></td>
                        <td className="px-2 py-2 text-right font-mono whitespace-nowrap"><div className="text-slate-900">{sec.booksSgst !== 0 ? `₹${fmtInr(sec.booksSgst)}` : "—"}</div><div className="text-sky-700 italic text-[10.5px]">{sec.portalSgst !== 0 ? `₹${fmtInr(sec.portalSgst)}` : "—"}</div></td>
                        <td className="px-3 py-2 text-right font-mono font-bold whitespace-nowrap"><div className="text-slate-900">₹{fmtInr(sec.booksTax)}</div><div className="text-sky-700 italic text-[10.5px]">₹{fmtInr(sec.portalTax)}</div></td>
                      </tr>
                    );
                  })}
                  {/* Inline Table 12 (HSN Summary) & Table 13 (Documents Issued) rows right inside GSTR-1 / 1A official numerical sequence! */}
                  {(returnType === "GSTR1" || returnType === "GSTR1A") && gstr1ExtraTables && (() => {
                    const hsnSynced = gstr1ExtraTables.portal.hsnRows.length > 0 || gstr1ExtraTables.portal.rawTableKeysFound.includes("hsn");
                    const docsSynced = gstr1ExtraTables.portal.docIssueRows.length > 0 || gstr1ExtraTables.portal.rawTableKeysFound.includes("doc_issue");
                    const hsnR = reconcileHsnSummaries(gstr1ExtraTables.booksHsn, gstr1ExtraTables.portal.hsnRows, hsnSynced);
                    const docR = reconcileDocSummaries(gstr1ExtraTables.booksDocSummary, gstr1ExtraTables.portal.docIssueRows, docsSynced);
                    const bHsnI = gstr1ExtraTables.booksHsn.reduce((s, r) => s + r.iamt, 0);
                    const bHsnC = gstr1ExtraTables.booksHsn.reduce((s, r) => s + r.camt, 0);
                    const bHsnS = gstr1ExtraTables.booksHsn.reduce((s, r) => s + r.samt, 0);
                    const pHsnI = gstr1ExtraTables.portal.hsnRows.reduce((s, r) => s + r.iamt, 0);
                    const pHsnC = gstr1ExtraTables.portal.hsnRows.reduce((s, r) => s + r.camt, 0);
                    const pHsnS = gstr1ExtraTables.portal.hsnRows.reduce((s, r) => s + r.samt, 0);
                    const docMatched = docR.filter((d) => d.status === "RECONCILED").length;
                    const docDiff = docR.filter((d) => ["NET_MISMATCH", "CANCEL_MISMATCH", "SEQUENCE_GAP"].includes(d.status)).length;
                    const docBooksNet = docR.reduce((s, d) => s + d.booksNet, 0);
                    const docPortalNet = docR.reduce((s, d) => s + d.portalNet, 0);
                    const docGaps = docR.reduce((s, d) => s + d.missingGapsCount, 0);
                    return (
                      <>
                        <tr
                          onClick={() => {
                            setSummaryDrillTab((prev) => {
                              const next = prev === "HSN" ? null : "HSN";
                              if (next) requestAnimationFrame(() => document.getElementById("gst-summary-drilldown-card")?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
                              return next;
                            });
                          }}
                          className={`cursor-pointer align-top transition hover:bg-indigo-50/70 ${summaryDrillTab === "HSN" ? "bg-indigo-50" : "bg-slate-50/40"}`}
                          title="Click to open Table 12 HSN row-by-row reconciliation below"
                        >
                          <td className="px-3 py-2">
                            <div className="font-bold text-slate-900 flex items-center gap-1.5">
                              <Layers className="h-3.5 w-3.5 text-[#4c3cce] shrink-0" />
                              <span>12 — HSN-Wise Summary of Outward Supplies</span>
                            </div>
                            <div className="text-[10px] text-sky-700 italic pl-5">
                              {hsnSynced ? "Books (black) / Portal (blue) · Click for HSN 3-pass Recon ↓" : "Portal hsnsum pending · Click to Sync or inspect Books HSN ↓"}
                            </div>
                          </td>
                          <td className="px-2 py-2 text-center align-middle">{hsnR.kpis.reconciled > 0 ? <span className="rounded-full bg-emerald-100 border border-emerald-300 px-2 py-0.5 font-mono text-[10.5px] font-bold text-emerald-800">{hsnR.kpis.reconciled}</span> : <span className="text-slate-300">0</span>}</td>
                          <td className="px-2 py-2 text-center align-middle">{hsnR.kpis.mismatched > 0 ? <span className="rounded-full bg-rose-100 border border-rose-300 px-2 py-0.5 font-mono text-[10.5px] font-bold text-rose-800">{hsnR.kpis.mismatched}</span> : <span className="text-slate-300">0</span>}</td>
                          <td className="px-2 py-2 text-center align-middle">{(hsnR.kpis.booksOnly + hsnR.kpis.pending) > 0 ? <span className="rounded-full bg-amber-100 border border-amber-300 px-2 py-0.5 font-mono text-[10.5px] font-bold text-amber-900">{hsnR.kpis.booksOnly + hsnR.kpis.pending}</span> : <span className="text-slate-300">0</span>}</td>
                          <td className="px-2 py-2 text-center align-middle">{hsnR.kpis.portalOnly > 0 ? <span className="rounded-full bg-sky-100 border border-sky-300 px-2 py-0.5 font-mono text-[10.5px] font-bold text-sky-900">{hsnR.kpis.portalOnly}</span> : <span className="text-slate-300">0</span>}</td>
                          <td className="px-2 py-2 text-right font-mono whitespace-nowrap"><div className="font-semibold text-slate-900">{gstr1ExtraTables.booksHsn.length}</div><div className="text-sky-700 italic text-[10.5px]">{hsnSynced ? gstr1ExtraTables.portal.hsnRows.length : "—"}</div></td>
                          <td className="px-2.5 py-2 text-right font-mono whitespace-nowrap"><div className="text-slate-900">₹{fmtInr(hsnR.kpis.booksTxval)}</div><div className="text-sky-700 italic text-[10.5px]">{hsnSynced ? `₹${fmtInr(hsnR.kpis.portalTxval)}` : "—"}</div></td>
                          <td className="px-2 py-2 text-right font-mono whitespace-nowrap"><div className="text-slate-900">₹{fmtInr(bHsnI)}</div><div className="text-sky-700 italic text-[10.5px]">{hsnSynced ? `₹${fmtInr(pHsnI)}` : "—"}</div></td>
                          <td className="px-2 py-2 text-right font-mono whitespace-nowrap"><div className="text-slate-900">₹{fmtInr(bHsnC)}</div><div className="text-sky-700 italic text-[10.5px]">{hsnSynced ? `₹${fmtInr(pHsnC)}` : "—"}</div></td>
                          <td className="px-2 py-2 text-right font-mono whitespace-nowrap"><div className="text-slate-900">₹{fmtInr(bHsnS)}</div><div className="text-sky-700 italic text-[10.5px]">{hsnSynced ? `₹${fmtInr(pHsnS)}` : "—"}</div></td>
                          <td className="px-3 py-2 text-right font-mono font-bold whitespace-nowrap"><div className="text-slate-900">₹{fmtInr(hsnR.kpis.booksTax)}</div><div className="text-sky-700 italic text-[10.5px]">{hsnSynced ? `₹${fmtInr(hsnR.kpis.portalTax)}` : "—"}</div></td>
                        </tr>
                        <tr
                          onClick={() => {
                            setSummaryDrillTab((prev) => {
                              const next = prev === "DOCS" ? null : "DOCS";
                              if (next) requestAnimationFrame(() => document.getElementById("gst-summary-drilldown-card")?.scrollIntoView({ behavior: "smooth", block: "nearest" }));
                              return next;
                            });
                          }}
                          className={`cursor-pointer align-top transition hover:bg-indigo-50/70 ${summaryDrillTab === "DOCS" ? "bg-indigo-50" : "bg-slate-50/40"}`}
                          title="Click to open Table 13 Documents Issued & Serial Gap Audit below"
                        >
                          <td className="px-3 py-2">
                            <div className="font-bold text-slate-900 flex items-center gap-1.5">
                              <Layers className="h-3.5 w-3.5 text-[#4c3cce] shrink-0" />
                              <span>13 — Documents Issued During Tax Period</span>
                            </div>
                            <div className="text-[10px] text-sky-700 italic pl-5">
                              {docGaps > 0 ? `⚠ ${docGaps} serial gap(s) in Books · Click to inspect ↓` : "Click for Table 13 Docs reconciliation ↓"}
                            </div>
                          </td>
                          <td className="px-2 py-2 text-center align-middle">{docMatched > 0 ? <span className="rounded-full bg-emerald-100 border border-emerald-300 px-2 py-0.5 font-mono text-[10.5px] font-bold text-emerald-800">{docMatched}</span> : <span className="text-slate-300">0</span>}</td>
                          <td className="px-2 py-2 text-center align-middle">{docDiff > 0 ? <span className="rounded-full bg-amber-100 border border-amber-300 px-2 py-0.5 font-mono text-[10.5px] font-bold text-amber-900">{docDiff}</span> : <span className="text-slate-300">0</span>}</td>
                          <td className="px-2 py-2 text-center align-middle"><span className="text-slate-300">—</span></td>
                          <td className="px-2 py-2 text-center align-middle"><span className="text-slate-300">—</span></td>
                          <td className="px-2 py-2 text-right font-mono whitespace-nowrap"><div className="font-semibold text-slate-900">{docBooksNet} net</div><div className="text-sky-700 italic text-[10.5px]">{docsSynced ? `${docPortalNet} net` : "—"}</div></td>
                          <td colSpan={5} className="px-3 py-2 text-right text-[10.5px] font-semibold text-slate-600">
                            {docsSynced ? "Compared vs Portal dociss" : "Portal dociss pending — click row to inspect Books series & Sync"}
                          </td>
                        </tr>
                      </>
                    );
                  })()}
                </tbody>
                <tfoot className="bg-slate-100 border-t-2 border-slate-400 font-mono font-bold">
                  <tr>
                    <td className="px-3 py-2 font-sans"><div className="text-slate-900">Total (Books)</div><div className="text-sky-700 italic text-[10.5px]">Total (Portal)</div></td>
                    <td className="px-2 py-2 text-center text-emerald-800">{scopedSummary.matched}</td>
                    <td className="px-2 py-2 text-center text-rose-700">{notMatchedTotal}{scopedSummary.periodDiff > 0 && <span className="ml-1 text-[10px] text-purple-800">{scopedSummary.periodDiff}P</span>}</td>
                    <td className="px-2 py-2 text-center text-amber-800">{scopedSummary.onlyBooks}</td>
                    <td className="px-2 py-2 text-center text-sky-800">{scopedSummary.onlyPortal}</td>
                    <td className="px-2 py-2 text-right"><div className="text-slate-900">{scopedSummary.booksCount}</div><div className="text-sky-700 italic text-[10.5px]">{scopedSummary.portalCount}</div></td>
                    <td className="px-2.5 py-2 text-right"><div className="text-slate-900">₹{fmtInr(scopedSummary.booksTaxable)}</div><div className="text-sky-700 italic text-[10.5px]">₹{fmtInr(scopedSummary.portalTaxable)}</div></td>
                    <td className="px-2 py-2 text-right"><div className="text-slate-900">₹{fmtInr(totBooksIgst)}</div><div className="text-sky-700 italic text-[10.5px]">₹{fmtInr(totPortalIgst)}</div></td>
                    <td className="px-2 py-2 text-right"><div className="text-slate-900">₹{fmtInr(totBooksCgst)}</div><div className="text-sky-700 italic text-[10.5px]">₹{fmtInr(totPortalCgst)}</div></td>
                    <td className="px-2 py-2 text-right"><div className="text-slate-900">₹{fmtInr(totBooksSgst)}</div><div className="text-sky-700 italic text-[10.5px]">₹{fmtInr(totPortalSgst)}</div></td>
                    <td className="px-3 py-2 text-right"><div className="text-slate-900">₹{fmtInr(scopedSummary.booksTax)}</div><div className="text-sky-700 italic text-[10.5px]">₹{fmtInr(scopedSummary.portalTax)}</div></td>
                  </tr>
                </tfoot>
              </table>
              </div>
            </div>
          )}

          {/* Full-page drilldown when user clicks Table 8 (Nil), Table 12 (HSN), or Table 13 (Docs) */}
          {(returnType === "GSTR1" || returnType === "GSTR1A") && gstr1ExtraTables && summaryDrillTab && (
            <div id="gst-summary-drilldown-card" className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setSummaryDrillTab(null)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1 text-xs font-bold text-slate-700 hover:bg-slate-100"
                >
                  ← Back to Summary (Esc)
                </button>
                <span className="text-xs font-bold text-[#4c3cce]">
                  Table {summaryDrillTab === "HSN" ? "12 (HSN Summary)" : summaryDrillTab === "DOCS" ? "13 (Documents Issued)" : "8 (Nil / Exempt)"} — Full-Page Reconciliation
                </span>
              </div>
              <GstGstr1SummaryReconCard
                returnType={returnType}
                data={gstr1ExtraTables}
                tenantId={tenantId}
                entityId={entityId}
                fromDate={effectiveFrom}
                toDate={effectiveTo}
                allPeriods={allPeriodsMode}
                initialTab={summaryDrillTab}
                onOpenAlterVoucher={(voucherId) => openVoucherAlterInStudio(voucherId)}
                syncBusy={bulkSyncing}
                onSyncPortalTables={() => {
                  setExchangeCycle("GSTR1_EXTRAS");
                  setShowExchangeDrawer(true);
                }}
              />
            </div>
          )}

          {!summaryDrillTab && reconStage !== "summary" && reconStage !== "periods" && (() => {
            const bCounts = {
              ALL: sectionScopedRows.length,
              RECONCILED: 0,
              NOT_MATCHED: 0,
              PERIOD_MISMATCH: 0,
              BOOKS_ONLY: 0,
              PORTAL_ONLY: 0,
              UNCERTAIN: 0,
            };
            for (const r of sectionScopedRows) {
              if (r.bucket === "RECONCILED") bCounts.RECONCILED += 1;
              if (r.bucket === "MISMATCHED" || r.bucket === "MASTER_CONFLICT") bCounts.NOT_MATCHED += 1;
              if (r.bucket === "PERIOD_MISMATCH") bCounts.PERIOD_MISMATCH += 1;
              if (r.bucket === "BOOKS_ONLY") bCounts.BOOKS_ONLY += 1;
              if (r.bucket === "PORTAL_ONLY") bCounts.PORTAL_ONLY += 1;
              if (r.bucket === "UNCERTAIN" || r.bucket === "MASTER_CONFLICT") bCounts.UNCERTAIN += 1;
            }
            const isBoeSection = sectionFilter === "IMPG" || sectionFilter === "IMPGSEZ";
            const totalPortalBoe = sectionScopedRows.filter((r) => r.source === "PORTAL" || r.source === "BOTH").length;
            return (
          <div className="space-y-2 text-xs">
            {isBoeSection && (
              <div className="rounded-xl border border-sky-300 bg-sky-50/70 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                <div className="text-[11px] text-sky-950 font-semibold">
                  <strong>BOE No. = Primary Match Key</strong> (GST Portal IMPG has no supplier name). Unmapped Portal &amp; Books BOEs are separated clearly below.
                </div>
                <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] font-bold">
                  <button type="button" onClick={() => { setBucketFilter("ALL"); setCategoryFilter("ALL"); setSearchQuery(""); setRegisterViewMode("party"); setReconStage("party"); }} className={`rounded-full px-2.5 py-1 border ${registerViewMode === "party" && bucketFilter === "ALL" ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white text-slate-800 border-slate-300 hover:bg-slate-50"}`}>Party-Wise</button>
                  <button type="button" onClick={() => { setBucketFilter("ALL"); setCategoryFilter("ALL"); setSearchQuery(""); setRegisterViewMode("voucher"); setReconStage("voucher"); }} className={`rounded-full px-2.5 py-1 border ${registerViewMode === "voucher" && bucketFilter === "ALL" ? "bg-sky-700 text-white border-sky-700" : "bg-white text-sky-900 border-sky-300 hover:bg-sky-100"}`}>All Portal BOEs ({totalPortalBoe})</button>
                  <button type="button" onClick={() => { setBucketFilter("PORTAL_ONLY"); setCategoryFilter("ALL"); setSearchQuery(""); setRegisterViewMode("voucher"); setReconStage("voucher"); }} className={`rounded-full px-2.5 py-1 border ${bucketFilter === "PORTAL_ONLY" ? "bg-sky-600 text-white border-sky-600" : "bg-sky-100 text-sky-950 border-sky-300 hover:bg-sky-200"}`}>Only Portal — Unbooked ({bCounts.PORTAL_ONLY})</button>
                  <button type="button" onClick={() => { setBucketFilter("BOOKS_ONLY"); setCategoryFilter("ALL"); setSearchQuery(""); setRegisterViewMode("voucher"); setReconStage("voucher"); }} className={`rounded-full px-2.5 py-1 border ${bucketFilter === "BOOKS_ONLY" ? "bg-amber-600 text-white border-amber-600" : "bg-amber-100 text-amber-950 border-amber-300 hover:bg-amber-200"}`}>Only Books — Unmapped ({bCounts.BOOKS_ONLY})</button>
                </div>
              </div>
            )}
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <button type="button" onClick={() => popReconView()} className="rounded-lg border border-slate-300 bg-slate-100 hover:bg-slate-200 px-2.5 py-1 font-bold text-slate-800">
                ← Back (Esc)
              </button>
              {([
                ["PORTAL_ONLY", `Only Portal (${bCounts.PORTAL_ONLY})`],
                ["BOOKS_ONLY", `Only Books (${bCounts.BOOKS_ONLY})`],
                ["NOT_MATCHED", `Mismatched (${bCounts.NOT_MATCHED})`],
                ["PERIOD_MISMATCH", `Period Diff (${bCounts.PERIOD_MISMATCH})`],
                ["UNCERTAIN", `Uncertain (${bCounts.UNCERTAIN})`],
                ["RECONCILED", `Reconciled ✓ (${bCounts.RECONCILED})`],
                ["ALL", `All (${bCounts.ALL})`],
              ] as const).map(([b, lbl]) => (
                <button key={b} type="button" onClick={() => { setBucketFilter(b); setReconStage("voucher"); setRegisterViewMode("voucher"); }} className={`rounded-full px-2.5 py-1 font-semibold border transition ${bucketFilter === b ? (b === "RECONCILED" ? "bg-emerald-600 text-white border-emerald-600" : b === "NOT_MATCHED" ? "bg-rose-600 text-white border-rose-600" : b === "PERIOD_MISMATCH" ? "bg-purple-600 text-white border-purple-600" : b === "PORTAL_ONLY" ? "bg-sky-600 text-white border-sky-600" : b === "BOOKS_ONLY" ? "bg-amber-600 text-white border-amber-600" : "bg-[#4c3cce] text-white border-[#4c3cce]") : "bg-white text-slate-700 border-slate-300 hover:bg-slate-50"}`}>
                  {lbl}
                </button>
              ))}
            </div>
            <div className="text-[11px] text-slate-500">Shown: <strong className="text-slate-900">{filteredRows.length}</strong> / {periodScopedRows.length} · All Active: <strong>{report.totalActiveVouchers}</strong> · Cancelled/Opt Excluded: <strong>{report.excludedCount}</strong></div>
          </div>
          </div>
            );
          })()}
          {/* Uncertain Fix Inline Modal */}
          {editingUncertainRow && (
            <div className="rounded-xl border border-orange-300 bg-orange-50/90 p-4 space-y-3 text-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="font-bold text-orange-950 flex items-center gap-1.5">
                  <Wrench className="h-4 w-4 text-orange-700" /> Quick Fix Uncertain Transaction:{" "}
                  <span className="font-mono">{editingUncertainRow.voucherNumber}</span> ({editingUncertainRow.partyName})
                </div>
                <span className="text-orange-800">{editingUncertainRow.reason}</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                <input
                  value={fixGstin}
                  onChange={(e) => setFixGstin(e.target.value)}
                  placeholder="Party GSTIN (e.g. 07ABCDE1234F1Z5)"
                  className="rounded-lg border border-orange-300 bg-white px-2.5 py-1.5 font-mono uppercase"
                />
                <input
                  value={fixPos}
                  onChange={(e) => setFixPos(e.target.value)}
                  placeholder="Place of Supply (e.g. Delhi)"
                  className="rounded-lg border border-orange-300 bg-white px-2.5 py-1.5"
                />
                <input
                  value={fixBoeNo}
                  onChange={(e) => setFixBoeNo(e.target.value)}
                  placeholder="BOE Number (if Import)"
                  className="rounded-lg border border-orange-300 bg-white px-2.5 py-1.5 font-mono"
                />
                <input
                  value={fixPortCode}
                  onChange={(e) => setFixPortCode(e.target.value)}
                  placeholder="Port Code (e.g. INDER6)"
                  className="rounded-lg border border-orange-300 bg-white px-2.5 py-1.5 font-mono uppercase"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void handleResolveUncertain(false)}
                  className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white"
                >
                  Save Fix &amp; Re-Include in {returnType}
                </button>
                <button
                  type="button"
                  disabled={loading}
                  onClick={() => void handleResolveUncertain(true)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700"
                >
                  Mark Non-GST / Exclude
                </button>
                <button
                  type="button"
                  onClick={() => setEditingUncertainRow(null)}
                  className="rounded-lg px-3 py-1.5 font-semibold text-slate-500"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {/* Categorized Uncertain Transactions Tree (TallyPrime frame_480s style) */}
          {(bucketFilter === "UNCERTAIN" || bucketFilter === "MASTER_CONFLICT") && (
            <div className="rounded-xl border border-amber-300 bg-amber-50/70 p-3 space-y-2 text-xs">
              <div className="font-bold text-amber-950">Uncertain Transactions (Corrections needed) — Click a category to narrow down:</div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
                <div className="rounded-lg bg-white border border-amber-200 p-2 space-y-1">
                  <div className="font-bold text-slate-700">Invalid or Missing Information</div>
                  {([
                    ["GSTIN", "GST Registration Details of the Party are invalid or missing", uncertainTree.GSTIN],
                    ["POS", "Taxability Type / Place of Supply is invalid or not specified", uncertainTree.POS],
                    ["BOE", "Import Bill of Entry (BOE) / Port Code is missing", uncertainTree.BOE],
                    ["TAX", "Applicable Tax Ledger / Other Info missing", uncertainTree.TAX],
                  ] as const).map(([k, lbl, cnt]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => { setBucketFilter("UNCERTAIN"); setUncertainSubFilter((prev) => (prev === k ? "ALL" : k)); }}
                      className={`w-full flex items-center justify-between rounded px-2 py-1 text-left ${uncertainSubFilter === k ? "bg-amber-200 font-bold text-amber-950" : "hover:bg-amber-50"}`}
                    >
                      <span>{lbl}</span>
                      <span className="font-mono font-bold">{cnt}</span>
                    </button>
                  ))}
                </div>
                <div className="rounded-lg bg-white border border-amber-200 p-2 space-y-1">
                  <div className="font-bold text-slate-700">Mismatch Between Masters &amp; Transactions</div>
                  <button
                    type="button"
                    onClick={() => { setBucketFilter("MASTER_CONFLICT"); setUncertainSubFilter("ALL"); }}
                    className={`w-full flex items-center justify-between rounded px-2 py-1 text-left ${bucketFilter === "MASTER_CONFLICT" ? "bg-fuchsia-100 font-bold text-fuchsia-950" : "hover:bg-amber-50"}`}
                  >
                    <span>Mismatch between Expected Tax / Party Master &amp; Voucher</span>
                    <span className="font-mono font-bold">{uncertainTree.MASTER}</span>
                  </button>
                  {uncertainSubFilter !== "ALL" && (
                    <button type="button" onClick={() => setUncertainSubFilter("ALL")} className="text-[10px] font-bold text-[#4c3cce] hover:underline px-2 pt-1">
                      Show All Uncertain Categories
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {!summaryDrillTab && reconStage !== "summary" && reconStage !== "periods" && (
          <>
          {/* TallyPrime F5 View Toggle (Party-wise 2-Row Black/Blue ↔ Grouped Voucher-wise) + Actions */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg border border-slate-300 bg-slate-100 p-0.5 text-[11px] font-bold">
                <button
                  type="button"
                  onClick={() => { setRegisterViewMode("party"); setReconStage("party"); }}
                  className={`rounded-md px-2.5 py-1 ${registerViewMode === "party" ? "bg-[#4c3cce] text-white" : "text-slate-700"}`}
                >
                  Party-wise (Books / Portal)
                </button>
                <button
                  type="button"
                  onClick={() => { setRegisterViewMode("voucher"); setReconStage("voucher"); }}
                  className={`rounded-md px-2.5 py-1 ${registerViewMode === "voucher" ? "bg-[#4c3cce] text-white" : "text-slate-700"}`}
                >
                  Voucher-wise (Grouped)
                </button>
              </div>
              <input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search Invoice No, Voucher No, Party, GSTIN, BOE, Port..."
                className="w-full sm:w-60 rounded-lg border border-slate-300 px-3 py-1 text-xs"
              />
              {registerViewMode === "party" && (
                <select
                  aria-label="Sort parties by mismatch"
                  value={partySortMode}
                  onChange={(e) => setPartySortMode(e.target.value as typeof partySortMode)}
                  className="rounded-lg border border-indigo-300 bg-indigo-50/60 px-2 py-1 text-[11px] font-bold text-indigo-950"
                >
                  <option value="MISMATCH">Sort: Most Mismatches ↓</option>
                  <option value="VARIANCE">Sort: Highest Diff ₹ ↓</option>
                  <option value="TAX">Sort: Highest Tax ₹ ↓</option>
                  <option value="NAME">Sort: Party Name A–Z</option>
                </select>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <button
                type="button"
                onClick={() => {
                  if (typeof window !== "undefined") {
                    window.dispatchEvent(new CustomEvent("erp:open-new-entry", { detail: { voucherType: returnType === "GSTR1" || returnType === "GSTR1A" ? "SALES" : "PURCHASE", entityId } }));
                  }
                }}
                className="rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1 font-bold text-emerald-900"
              >
                + Add Voucher (A)
              </button>
              <button
                type="button"
                disabled={syncingVchStatuses}
                onClick={() => void syncAllVoucherStatuses()}
                className="rounded-lg border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1 font-bold text-[#4c3cce] disabled:opacity-40"
                title="Write matched/mismatched status badges back onto ERP vouchers (like TallyPrime 'Updating GST status in vouchers')"
              >
                {syncingVchStatuses ? "Updating..." : "Sync Status to Vouchers"}
              </button>
              <span className="text-slate-500">
                {registerViewMode === "party" ? `${partyRows.length} parties` : `${Math.min(500, filteredRows.length)} / ${filteredRows.length} vch`}
              </span>
            </div>
          </div>

          {registerViewMode === "party" ? (
            <div className={isFullPageRecon ? "overflow-x-auto border border-slate-300 bg-white rounded-xl shadow-xs flex-1 min-h-0" : "overflow-x-auto border border-slate-200 rounded-xl max-h-[28rem]"}>
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] sticky top-0 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2">GSTIN (Black = Books · <span className="text-sky-700 italic">Blue = Portal</span>)</th>
                    <th className="px-3 py-2">Party Name &amp; Mismatch Categories</th>
                    <th className="px-2 py-2 text-center">Match / Issues (✓ ✗ P Bk Prt)</th>
                    <th className="px-2 py-2 text-right">Vch Cnt</th>
                    <th className="px-2.5 py-2 text-right">Taxable ₹</th>
                    <th className="px-2.5 py-2 text-right">IGST ₹</th>
                    <th className="px-2.5 py-2 text-right">CGST ₹</th>
                    <th className="px-2.5 py-2 text-right">SGST ₹</th>
                    <th className="px-3 py-2 text-right">Total Tax / Diff ₹</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {partyRows.length === 0 ? (
                    <tr><td colSpan={9} className="px-4 py-8 text-center text-slate-400">No parties match this filter.</td></tr>
                  ) : partyRows.map((p, pIdx) => {
                    const pMismatchPills = MISMATCH_CATEGORY_ORDER.filter((c) => c !== "MATCHED" && (p.catCounts[c] || 0) > 0);
                    const isFocused = pIdx === focusedRowIdx;
                    return (
                    <tr
                      key={p.key}
                      data-recon-row-idx={pIdx}
                      onClick={() => {
                        pushReconView();
                        if (p.specialBucket === "PORTAL_ONLY") {
                          setBucketFilter("PORTAL_ONLY");
                          setCategoryFilter("ALL");
                          setSearchQuery("");
                          setSelectedPartyLabel("Only in Portal — Unbooked BOEs");
                        } else if (p.specialBucket === "BOOKS_ONLY") {
                          setBucketFilter("BOOKS_ONLY");
                          setCategoryFilter("ALL");
                          setSearchQuery("");
                          setSelectedPartyLabel("Only in Books — Unmapped BOEs");
                        } else {
                          setSearchQuery(p.gstin !== "—" ? p.gstin : p.partyName);
                          setSelectedPartyLabel(p.partyName);
                        }
                        setRegisterViewMode("voucher");
                        setReconStage("voucher");
                      }}
                      className={`cursor-pointer align-top transition ${
                        isFocused
                          ? "ring-2 ring-inset ring-[#4c3cce] bg-indigo-50/80"
                          : p.specialBucket === "PORTAL_ONLY"
                            ? "bg-sky-50/70 hover:bg-sky-100/70 border-l-4 border-l-sky-500"
                            : p.specialBucket === "BOOKS_ONLY"
                              ? "bg-amber-50/70 hover:bg-amber-100/70 border-l-4 border-l-amber-500"
                              : p.mismatchCount === 0 && p.periodDiffCount === 0 && p.onlyBooksCount === 0 && p.onlyPortalCount === 0
                                ? "bg-emerald-50/50 hover:bg-emerald-100/60 border-l-4 border-l-emerald-500"
                                : "hover:bg-indigo-50/50"
                      }`}
                      title="Click to open this party's voucher-wise reconciliation"
                    >
                      <td className="px-3 py-1.5 font-mono text-[11px]">
                        <div className="font-bold text-slate-900">{p.gstin}</div>
                        <div className="text-sky-700 italic text-[10px]">
                          {p.specialBucket === "PORTAL_ONLY" ? "Unbooked on ERP" : p.specialBucket === "BOOKS_ONLY" ? "Missing on Portal" : "Books (blk) / Portal (blue)"}
                        </div>
                      </td>
                      <td className="px-3 py-1.5">
                        <div className="font-semibold text-slate-900">{p.partyName}</div>
                        {pMismatchPills.length > 0 ? (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {pMismatchPills.map((cat) => (
                              <button
                                key={cat}
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSearchQuery(p.gstin !== "—" ? p.gstin : p.partyName);
                                  setCategoryFilter(cat);
                                  setBucketFilter("ALL");
                                  setRegisterViewMode("voucher");
                                  setReconStage("voucher");
                                }}
                                className={`rounded border px-1.5 py-0 text-[9px] font-bold hover:opacity-80 ${MISMATCH_CATEGORY_META[cat].pillClass}`}
                              >
                                {MISMATCH_CATEGORY_META[cat].shortLabel}: {p.catCounts[cat]}
                              </button>
                            ))}
                          </div>
                        ) : (
                          <div className="text-[10px] text-emerald-700 font-semibold">All entries matched · Click for vouchers →</div>
                        )}
                      </td>
                      <td className="px-2 py-1.5 text-center font-mono whitespace-nowrap">
                        <div className="inline-flex flex-wrap justify-center gap-1 text-[10px] font-bold">
                          <span className={`rounded border px-1.5 py-0 ${p.matchedCount > 0 ? "bg-emerald-100 border-emerald-300 text-emerald-800" : "bg-slate-100 border-slate-200 text-slate-400"}`} title="Reconciled / Matched">✓ {p.matchedCount}</span>
                          {p.mismatchCount > 0 && <span className="rounded bg-rose-100 border border-rose-300 px-1.5 py-0 text-rose-800" title="Mismatched">✗ {p.mismatchCount}</span>}
                          {p.periodDiffCount > 0 && <span className="rounded bg-purple-100 border border-purple-300 px-1.5 py-0 text-purple-900" title="Period Diff">{p.periodDiffCount}P</span>}
                          {p.onlyBooksCount > 0 && <span className="rounded bg-amber-100 border border-amber-300 px-1.5 py-0 text-amber-900" title="Only in Books">Bk {p.onlyBooksCount}</span>}
                          {p.onlyPortalCount > 0 && <span className="rounded bg-sky-100 border border-sky-300 px-1.5 py-0 text-sky-900" title="Only in Portal">Prt {p.onlyPortalCount}</span>}
                        </div>
                      </td>
                      <td className="px-2 py-1.5 text-right font-mono">
                        <div className="text-slate-900">{p.booksCount}</div>
                        <div className="text-sky-700 italic">{p.portalCount}</div>
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono">
                        <div className="text-slate-900">₹{fmtInr(p.booksTaxable)}</div>
                        <div className="text-sky-700 italic">₹{fmtInr(p.portalTaxable)}</div>
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono">
                        <div className="text-slate-900">{p.booksIgst > 0 ? `₹${fmtInr(p.booksIgst)}` : "—"}</div>
                        <div className="text-sky-700 italic">{p.portalIgst > 0 ? `₹${fmtInr(p.portalIgst)}` : "—"}</div>
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono">
                        <div className="text-slate-900">{p.booksCgst > 0 ? `₹${fmtInr(p.booksCgst)}` : "—"}</div>
                        <div className="text-sky-700 italic">{p.portalCgst > 0 ? `₹${fmtInr(p.portalCgst)}` : "—"}</div>
                      </td>
                      <td className="px-2.5 py-1.5 text-right font-mono">
                        <div className="text-slate-900">{p.booksSgst > 0 ? `₹${fmtInr(p.booksSgst)}` : "—"}</div>
                        <div className="text-sky-700 italic">{p.portalSgst > 0 ? `₹${fmtInr(p.portalSgst)}` : "—"}</div>
                      </td>
                      <td className="px-3 py-1.5 text-right font-mono font-bold">
                        <div className="text-slate-900">₹{fmtInr(p.booksTax)}</div>
                        <div className="text-sky-700 italic">₹{fmtInr(p.portalTax)}</div>
                        {Math.abs(p.varianceTax) > 1 && (
                          <div className="text-[9.5px] text-rose-700">Diff ₹{fmtInr(p.varianceTax)}</div>
                        )}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
                <tfoot className="bg-slate-100 border-t-2 border-slate-300 font-mono font-bold">
                  <tr>
                    <td colSpan={2} className="px-3 py-2 font-sans">
                      <div className="text-slate-900">Total (Books)</div>
                      <div className="text-sky-700 italic">Total (Portal)</div>
                    </td>
                    <td className="px-2 py-2 text-center">
                      <div className="inline-flex flex-wrap justify-center gap-1 text-[9.5px] font-bold">
                        <span className="rounded bg-emerald-100 border border-emerald-300 px-1 text-emerald-800">✓ {partyRows.reduce((s, p) => s + p.matchedCount, 0)}</span>
                        <span className="rounded bg-rose-100 border border-rose-300 px-1 text-rose-800">✗ {partyRows.reduce((s, p) => s + p.mismatchCount, 0)}</span>
                        {partyRows.reduce((s, p) => s + p.periodDiffCount, 0) > 0 && (
                          <span className="rounded bg-purple-100 border border-purple-300 px-1 text-purple-900">{partyRows.reduce((s, p) => s + p.periodDiffCount, 0)}P</span>
                        )}
                        {partyRows.reduce((s, p) => s + p.onlyBooksCount, 0) > 0 && (
                          <span className="rounded bg-amber-100 border border-amber-300 px-1 text-amber-900">Bk {partyRows.reduce((s, p) => s + p.onlyBooksCount, 0)}</span>
                        )}
                        {partyRows.reduce((s, p) => s + p.onlyPortalCount, 0) > 0 && (
                          <span className="rounded bg-sky-100 border border-sky-300 px-1 text-sky-900">Prt {partyRows.reduce((s, p) => s + p.onlyPortalCount, 0)}</span>
                        )}
                      </div>
                    </td>
                    <td className="px-2 py-2 text-right"><div>{partyRows.reduce((s, p) => s + p.booksCount, 0)}</div><div className="text-sky-700 italic">{partyRows.reduce((s, p) => s + p.portalCount, 0)}</div></td>
                    <td className="px-2.5 py-2 text-right"><div>₹{fmtInr(partyRows.reduce((s, p) => s + p.booksTaxable, 0))}</div><div className="text-sky-700 italic">₹{fmtInr(partyRows.reduce((s, p) => s + p.portalTaxable, 0))}</div></td>
                    <td colSpan={3} />
                    <td className="px-3 py-2 text-right"><div>₹{fmtInr(partyRows.reduce((s, p) => s + p.booksTax, 0))}</div><div className="text-sky-700 italic">₹{fmtInr(partyRows.reduce((s, p) => s + p.portalTax, 0))}</div></td>
                  </tr>
                </tfoot>
              </table>
            </div>
          ) : (
          <div className={isFullPageRecon ? "overflow-x-auto border border-slate-300 bg-white rounded-xl shadow-xs flex-1 min-h-0" : "overflow-x-auto border border-slate-200 rounded-xl max-h-[28rem]"}>
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 uppercase text-[10px] sticky top-0 border-b border-slate-200">
                <tr>
                  <th className="px-2.5 py-2">Date / Period</th>
                  <th className="px-2.5 py-2">Particulars &amp; GSTIN</th>
                  <th className="px-2 py-2">Section / Port</th>
                  <th className="px-2 py-2">Vch / Doc / BOE No.</th>
                  <th className="px-2 py-2 text-right">Taxable ₹</th>
                  <th className="px-2 py-2 text-right">Tax (Books / <span className="text-sky-700 italic">Portal</span>)</th>
                  <th className="px-2 py-2 text-right">Diff ₹</th>
                  <th className="px-2.5 py-2 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                      No vouchers match the active filter.
                    </td>
                  </tr>
                ) : (
                  (() => {
                    // Exact user-requested drill-down order (top -> bottom):
                    // 1) Portal Only  2) Book Only  3) Mismatch (+ Period / Uncertain / Master)  4) Reconciled (Green, bottom)
                    const GROUPS: Array<{ bucket: ReconBucket; heading: string; cls: string }> = [
                      { bucket: "PORTAL_ONLY", heading: "1. Available Only on Portal (Not Booked in ERP)", cls: "bg-sky-100 text-sky-950" },
                      { bucket: "BOOKS_ONLY", heading: "2. Available Only in Books (Not Mapped / Missing on Portal)", cls: "bg-amber-100 text-amber-950" },
                      { bucket: "MISMATCHED", heading: "3. Mismatched (Books vs Portal Values — With Reason)", cls: "bg-rose-100 text-rose-950" },
                      { bucket: "PERIOD_MISMATCH", heading: "4. Mismatch in Return Period (Values Matched)", cls: "bg-purple-100 text-purple-950" },
                      { bucket: "UNCERTAIN", heading: "5. Uncertain Transactions (Corrections Needed)", cls: "bg-orange-100 text-orange-950" },
                      { bucket: "MASTER_CONFLICT", heading: "6. Master / Tax Conflicts", cls: "bg-fuchsia-100 text-fuchsia-950" },
                      { bucket: "RECONCILED", heading: "7. Reconciled — Matched ✓ (Books Black / Portal Blue)", cls: "bg-emerald-100 text-emerald-950" },
                    ];
                    const PER_GROUP_CAP = 250;
                    let flatVchIdx = 0;
                    return GROUPS.flatMap((g) => {
                      const allItems = filteredRows.filter((r) => r.bucket === g.bucket);
                      if (allItems.length === 0) return [];
                      const items = allItems.slice(0, PER_GROUP_CAP);
                      return [
                        <tr key={`grp-${g.bucket}`} className={`${g.cls} font-bold border-y border-slate-200`}>
                          <td colSpan={8} className="px-3 py-1.5 text-[11px]">
                            {g.heading}{" "}
                            <span className="font-mono opacity-80">
                              ({allItems.length > items.length ? `showing ${items.length} of ${allItems.length} — use Search/Filter` : allItems.length})
                            </span>
                          </td>
                        </tr>,
                        ...items.map((row) => {
                          const thisIdx = flatVchIdx++;
                          const isReconciled = row.bucket === "RECONCILED";
                          const isFocused = thisIdx === focusedRowIdx;
                          return (
                          <tr
                            key={row.id}
                            data-recon-row-idx={thisIdx}
                            onClick={() => setFocusedRowIdx(thisIdx)}
                            className={`${isFocused ? "ring-2 ring-inset ring-[#4c3cce] " : ""}${isReconciled ? "bg-emerald-50/90 hover:bg-emerald-100/80 border-l-4 border-l-emerald-600" : row.bucket === "PORTAL_ONLY" ? "bg-sky-50/50 hover:bg-sky-100/55 border-l-4 border-l-sky-500" : row.bucket === "BOOKS_ONLY" ? "bg-amber-50/50 hover:bg-amber-100/55 border-l-4 border-l-amber-500" : row.bucket === "PERIOD_MISMATCH" ? "bg-purple-50/45 hover:bg-purple-100/50 border-l-4 border-l-purple-500" : "bg-rose-50/30 hover:bg-rose-50/60 border-l-4 border-l-rose-400"} align-top`}
                          >
                            <td className="px-2.5 py-1.5 font-mono text-[11px] whitespace-nowrap">
                              <div className={isReconciled ? "text-emerald-950 font-semibold" : "text-slate-900"}>{row.invoiceDate ? formatDateDdMmYy(row.invoiceDate) : "—"}</div>
                              {row.source === "BOTH" && (
                                <div className="text-sky-700 italic text-[10px]">Prt: {row.portalPeriod || row.postingPeriod}</div>
                              )}
                            </td>
                            <td className="px-2.5 py-1.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className={`font-semibold ${isReconciled ? "text-emerald-950" : "text-slate-900"}`}>{row.partyName || "—"}</span>
                                {isReconciled && (
                                  <span className="inline-flex items-center rounded-full border border-emerald-500 bg-emerald-600 px-2 py-0 text-[9.5px] font-bold text-white shadow-xs">
                                    ✓ Reconciled
                                  </span>
                                )}
                              </div>
                              <div className="font-mono text-[10px] text-slate-600">{row.partyGstin || "—"}</div>
                              {row.source === "BOTH" && (
                                <div className="font-mono text-[10px] text-sky-700 italic">
                                  Portal: {row.boeNo ? `BOE ${row.boeNo}${row.portCode ? ` · ${row.portCode}` : ""}` : (row.invoiceNumber || row.voucherNumber || "Matched on Portal")}
                                  {row.portalPeriod ? ` · ${row.portalPeriod}` : ""}
                                </div>
                              )}
                              {row.reason && row.bucket !== "RECONCILED" && (
                                <div className="mt-0.5 space-y-0.5">
                                  <div className="flex flex-wrap items-center gap-1">
                                    <span className={`rounded border px-1.5 py-0 text-[9px] font-bold ${MISMATCH_CATEGORY_META[row.mismatchCategory]?.pillClass || "bg-slate-100 text-slate-700 border-slate-300"}`}>
                                      {MISMATCH_CATEGORY_META[row.mismatchCategory]?.label || row.mismatchCategory}
                                    </span>
                                    <span className="text-[10px] font-semibold text-amber-900">{row.reason}</span>
                                  </div>
                                  {row.actionHint && (
                                    <div className="text-[9.5px] text-indigo-800 bg-indigo-50/80 border border-indigo-200 rounded px-1.5 py-0.5 inline-block leading-tight">
                                      Action: {row.actionHint}
                                    </div>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="px-2 py-1.5 font-mono text-[10px]">
                              <div className="font-bold text-[#4c3cce]">{row.section}</div>
                              {row.portCode && <div className="text-sky-700">{row.portCode}</div>}
                            </td>
                            <td className="px-2 py-1.5 font-mono text-[11px] whitespace-nowrap">
                              <div className="font-bold text-slate-900">
                                {row.voucherNumber || row.invoiceNumber || row.boeNo || "—"}
                              </div>
                              {row.invoiceNumber && row.invoiceNumber !== row.voucherNumber && row.invoiceNumber !== row.boeNo && (
                                <div className="text-[10px] text-slate-600">Inv: {row.invoiceNumber}</div>
                              )}
                              {row.boeNo && (
                                <div className="text-[10px] text-sky-700 font-semibold italic">
                                  BOE: {row.boeNo}
                                </div>
                              )}
                            </td>
                            <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap">
                              <div className="text-slate-900">{row.source !== "PORTAL" ? `₹${fmtInr(row.booksTaxable)}` : "—"}</div>
                              {row.source !== "BOOKS" && <div className="text-sky-700 italic text-[10.5px]">₹{fmtInr(row.portalTaxable)}</div>}
                            </td>
                            <td className="px-2 py-1.5 text-right font-mono whitespace-nowrap">
                              <div className="text-slate-900">{row.source !== "PORTAL" ? `₹${fmtInr(row.booksTax)}` : "—"}</div>
                              {row.source !== "BOOKS" && <div className="text-sky-700 italic text-[10.5px]">₹{fmtInr(row.portalTax)}</div>}
                            </td>
                            <td className={`px-2 py-1.5 text-right font-mono font-bold whitespace-nowrap ${Math.abs(row.varianceTax) <= 1 ? "text-emerald-700" : "text-rose-700"}`}>
                              {row.source === "BOTH" ? `₹${fmtInr(row.varianceTax)}` : "—"}
                            </td>
                            <td className="px-2.5 py-1.5 text-right whitespace-nowrap">
                              <div className="inline-flex flex-wrap justify-end items-center gap-1">
                                {(row.bucket === "UNCERTAIN" || row.bucket === "MASTER_CONFLICT") && row.voucherId && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setEditingUncertainRow(row);
                                      setFixGstin(row.partyGstin);
                                      setFixPos(row.placeOfSupply);
                                      setFixBoeNo(row.boeNo);
                                      setFixPortCode(row.portCode);
                                    }}
                                    className="inline-flex items-center gap-0.5 rounded bg-orange-600 px-1.5 py-0.5 text-[10px] font-bold text-white"
                                  >
                                    <Wrench className="h-2.5 w-2.5" /> Fix
                                  </button>
                                )}
                                {row.bucket === "PORTAL_ONLY" && row.portalRecordId && (
                                  <button
                                    type="button"
                                    onClick={() => void handlePortalAcceptAndBook(row, true)}
                                    className="inline-flex items-center gap-0.5 rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold text-white"
                                  >
                                    <FileCheck2 className="h-2.5 w-2.5" /> Accept &amp; Book
                                  </button>
                                )}
                                {row.voucherId && (
                                  <>
                                    <button type="button" onClick={() => { setAlterModalMode("view"); setAlterVoucherId(row.voucherId!); }} className="rounded border border-slate-300 bg-slate-50 px-1.5 py-0.5 text-[10px] font-bold text-slate-700 hover:bg-slate-100" title="Read-Only Inspection">View</button>
                                    <button type="button" data-recon-enter-btn="1" onClick={() => openVoucherAlterInStudio(row.voucherId!, row)} className="rounded border border-indigo-300 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-100" title="Open Full Voucher Entry Studio (Alter Mode — ML highlights fields to fix)">Alter</button>
                                    <button type="button" onClick={() => { setEffDateModalRow(row); setEffDateInput(row.invoiceDate || ""); }} className="rounded border border-sky-300 bg-sky-50 px-1.5 py-0.5 text-[10px] font-bold text-sky-900" title="Set Effective Date for Return (L)">Eff Date</button>
                                    <button type="button" onClick={() => setStatusModalRow(row)} className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-bold text-slate-700" title="Set GST Status (S)">Status</button>
                                    <button type="button" disabled={rowBusyId === row.voucherId} onClick={() => void handleVoucherCancelOrDel(row, "cancel")} className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 disabled:opacity-40">Cancel</button>
                                    <button type="button" disabled={rowBusyId === row.voucherId} onClick={() => void handleVoucherCancelOrDel(row, "delete")} className="rounded border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-800 disabled:opacity-40">Del</button>
                                  </>
                                )}
                              </div>
                            </td>
                          </tr>
                          );
                        }),
                      ];
                    });
                  })()
                )}
              </tbody>
            </table>
          </div>
          )}
          </>
          )}
          </div>
        </div>
        );
      })()}

      {returnType !== "GSTR9_9C" && showMlExceptions && (
        <GstMlExceptionsPanel
          tenantId={tenantId}
          entityId={entityId}
          entityName={entityName}
          returnType={activeApiReturnType}
          fromDate={fromDate}
          toDate={toDate}
          allPeriodsMode={allPeriodsMode}
          onStatus={onStatus}
          onError={onError}
          onClose={() => setShowMlExceptions(false)}
        />
      )}

      {/* TallyPrime-style Centered Downloading & Reconciling Progress Modal */}
      {bulkSyncing && (
        <div role="dialog" aria-modal="true" aria-label="Downloading and Reconciling GST data" className="fixed inset-0 z-[98] flex items-center justify-center bg-slate-950/50 p-4">
          <div className="w-full max-w-md rounded-2xl border border-indigo-200 bg-white p-6 shadow-2xl text-center space-y-3">
            <h3 className="text-base font-extrabold italic text-slate-900">Downloading and Reconciling data</h3>
            <div className="text-xs font-semibold text-slate-700">{bulkProgressText || "Preparing for Exchange..."}</div>
            <div className="text-3xl font-black font-mono text-[#1e3a8a]">{bulkProgressPct}%</div>
            <div className="w-full h-3 rounded-full bg-slate-200 overflow-hidden">
              <div className="h-full bg-[#1e3a8a] transition-all duration-300" style={{ width: `${Math.max(3, bulkProgressPct)}%` }} />
            </div>
            <div className="text-[11px] italic font-semibold text-[#1e3a8a]">{bulkSubLabel || "B2B • B2BA • IMPG • IMPGSEZ"}</div>
            <button type="button" onClick={() => { stopSyncRef.current = true; }} className="mt-2 inline-flex items-center gap-1 rounded-lg bg-rose-600 hover:bg-rose-700 px-4 py-1.5 text-xs font-bold text-white">
              <Square className="h-3 w-3" /> Stop
            </button>
          </div>
        </div>
      )}

      {/* Set Effective Date for Return (L) Modal */}
      {effDateModalRow && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-[96] flex items-center justify-center bg-slate-950/55 p-4" onClick={() => setEffDateModalRow(null)}>
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl space-y-3 text-xs" onClick={(e) => e.stopPropagation()}>
            <h4 className="font-bold text-slate-900 flex items-center gap-1.5">
              <Calendar className="h-4 w-4 text-[#4c3cce]" /> Set Effective Date for Return
            </h4>
            <div className="text-slate-600">Voucher: <strong className="font-mono">{effDateModalRow.voucherNumber}</strong> ({effDateModalRow.partyName})</div>
            <input type="date" value={effDateInput} onChange={(e) => setEffDateInput(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEffDateModalRow(null)} className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold">Cancel</button>
              <button type="button" disabled={rowBusyId === effDateModalRow.voucherId} onClick={() => void handleSetEffectiveDate()} className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-bold text-white">Save Date</button>
            </div>
          </div>
        </div>
      )}

      {/* Set GST Status (S) Modal */}
      {statusModalRow && (
        <div role="dialog" aria-modal="true" className="fixed inset-0 z-[96] flex items-center justify-center bg-slate-950/55 p-4" onClick={() => setStatusModalRow(null)}>
          <div className="w-full max-w-sm rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl space-y-3 text-xs" onClick={(e) => e.stopPropagation()}>
            <h4 className="font-bold text-slate-900">Set GST Status — <span className="font-mono">{statusModalRow.voucherNumber}</span></h4>
            <div className="grid grid-cols-1 gap-1.5">
              {[
                ["RECONCILED", "Reconciled (Matched ✓)", "bg-emerald-50 border-emerald-300 text-emerald-900"],
                ["MISMATCHED", "Mismatched (Needs review)", "bg-rose-50 border-rose-300 text-rose-900"],
                ["PERIOD_MISMATCH", "Mismatch in Return Period", "bg-purple-50 border-purple-300 text-purple-900"],
                ["BOOKS_ONLY", "Available Only in Books", "bg-amber-50 border-amber-300 text-amber-900"],
                ["NOT_APPLICABLE", "Excluded / Non-GST", "bg-slate-50 border-slate-300 text-slate-700"],
              ].map(([st, lbl, cls]) => (
                <button
                  key={st}
                  type="button"
                  disabled={rowBusyId === statusModalRow.voucherId}
                  onClick={() => void handleSetGstStatus(statusModalRow, st)}
                  className={`rounded-lg border px-3 py-2 text-left font-bold hover:opacity-90 ${cls}`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="flex justify-end"><button type="button" onClick={() => setStatusModalRow(null)} className="rounded-lg border border-slate-300 px-3 py-1 font-semibold">Close</button></div>
          </div>
        </div>
      )}

      {alterVoucherId && (
        <VoucherAlterationModal
          tenantId={tenantId}
          voucherId={alterVoucherId}
          initialMode={alterModalMode}
          onClose={() => setAlterVoucherId(null)}
          onOpenInStudio={(vid) => {
            setAlterVoucherId(null);
            openVoucherAlterInStudio(vid);
          }}
          onMutated={(msg) => {
            onStatus(msg);
            void fetchReport();
            void onRefreshWorkspace();
          }}
        />
      )}
    </div>
  );
}
