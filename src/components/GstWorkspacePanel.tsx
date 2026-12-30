"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Calendar,
  CheckCircle2,
  Download,
  ExternalLink,
  KeyRound,
  Lock,
  RefreshCw,
  ShieldCheck,
  Upload,
} from "lucide-react";
import type { Entity, GlAccount, PartyProfile, Voucher } from "@/db/schema";
import {
  parseEntityFeatures,
  resolveGstRegistrationStatusForDate,
  type GstTaxpayerProfileType,
} from "@/lib/features";
import {
  EWAY_DOC_TYPES,
  EWAY_SUB_SUPPLY_TYPES,
  EWAY_TRANS_MODES,
  EWAY_VEHICLE_TYPES,
  buildUniversalNicEwayBillJson,
} from "@/lib/eway-bill-catalog";
import {
  ALL_GST_RETURNS_CATALOG,
  buildGstr9And9c,
  simulateGstr3bSetOffAndAlerts,
} from "@/lib/gst-all-returns-engine";
import { buildConsolidatedGstPoolSummary } from "@/lib/tax-ledger-selector";
import { inferSupplyTypeFromHsnAndCompany } from "@/lib/hsn-catalog";
import { indianPincodeToState, isValidIndianPincode, normalizePincode } from "@/lib/pincode-utils";
import { hasRequiredEwayCreds, sanitizeNicDocNo, sanitizeNicVehicleNo, toDmyDateIst } from "@/lib/nic-eway-einvoice";
import type { GstComplianceData } from "./SapEnterprisePanels";
import { GstReconCockpit } from "./GstReconCockpit";
import { GstGstr1FilingWorkbench } from "./GstGstr1FilingWorkbench";
import { GstElectronicLedgersImportCard, type Gstr3bLite } from "./GstElectronicLedgersImportCard";
import { GstExtraReturnsReconPanel } from "./GstExtraReturnsReconPanel";
import type { ExtraGstReturnKey } from "@/lib/gst-extra-returns-recon";
import type { BooksMonthly3bSummary } from "@/lib/gst-summary-recon";
import type { ReconAlterHighlight } from "@/lib/gst-recon-ml";
import { GstPortalApiHub } from "./GstPortalApiHub";
import { GstHeadwiseLedgerReconMatrix, AllGstReturnsUnifiedMatrix } from "./GstAllReturnsAndLedgersMatrix";
import { GstSmartInput } from "./GstSmartInput";
import { UniversalReportDrilldownModal, type DrilldownTarget } from "./UniversalReportDrilldownModal";

export type GstSection =
  | "computation"
  | "returns"
  | "reconciliation"
  | "ledgers"
  | "portal_hub"
  | "eway"
  | "einvoice"
  | "verify_rules";

type FilingCycleMode = "MONTHLY" | "QUARTERLY" | "COMPOSITION" | "ANNUAL";
type ReturnSubTab = "iff" | "gstr1" | "gstr1a" | "gstr2" | "ims" | "gstr3b" | "gstr9" | "gstr9c" | "return_file" | "other_returns";
type ReconBranch = "RETURN_RECON" | "LEDGER_RECON";
type ReconSubTab =
  | "overview"
  | "gstr1_recon"
  | "gstr1a_recon"
  | "gstr2a_recon"
  | "gstr2b_recon"
  | "gstr3b_recon"
  | "gstr9_recon"
  | "ims_recon"
  | "other_returns_recon"
  | "cross_check";
type R1SubField = "summary" | "invoices" | "hsn_docs";
type ReconFilter =
  | "ALL"
  | "MATCHED"
  | "FORMAT_MATCH"
  | "MISMATCH"
  | "PORTAL_ONLY"
  | "BOOKS_ONLY"
  | "GSTIN_OR_SUSPENDED";
type LedgerSubTab = "CREDIT_LEDGER" | "CASH_LEDGER" | "LIABILITY_LEDGER";
type EwbSubTab = "generate" | "manage" | "queue_guide";
type EinvoiceSubTab = "generate" | "cancel";
type PeriodMode = "MONTH" | "QUARTER" | "FY" | "ALL_GST" | "CUSTOM";

interface PortalInvRow {
  inum: string;
  idt: string;
  ctin: string;
  val: number;
  txval: number;
  tax: number;
}

interface GstWorkspacePanelProps {
  tenantId: string;
  entities: Entity[];
  selectedEntityId: string;
  onSelectEntityId: (id: string) => void;
  vouchers: Voucher[];
  parties: PartyProfile[];
  accounts?: GlAccount[];
  compliance?: GstComplianceData;
  lastS3Url: string | null;
  activeSection?: GstSection;
  onChangeSection?: (sec: GstSection) => void;
  onArchiveAuditPack: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
  onOpenInStudio?: (voucherId: string, reconHighlight?: ReconAlterHighlight | null) => void;
}

function fmt(n: number) {
  return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function downloadJsonFile(filename: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Parses standard GSTN / gstinapi.in B2B / GSTR-2A / GSTR-2B / GSTR-1 invoice payloads cleanly. */
function extractPortalInvoices(rawJsonText: string): PortalInvRow[] {
  if (!rawJsonText.trim()) return [];
  try {
    const parsed = JSON.parse(rawJsonText) as Record<string, unknown>;
    const rootData = (parsed.data as Record<string, unknown>) ?? parsed;
    const docData = (rootData.docdata as Record<string, unknown>) ?? rootData;
    const candidateArrays: Array<Array<Record<string, unknown>>> = [];
    if (Array.isArray(parsed.b2b)) candidateArrays.push(parsed.b2b as Array<Record<string, unknown>>);
    if (Array.isArray(rootData.b2b)) candidateArrays.push(rootData.b2b as Array<Record<string, unknown>>);
    if (Array.isArray(docData.b2b)) candidateArrays.push(docData.b2b as Array<Record<string, unknown>>);
    if (Array.isArray(parsed.cdn)) candidateArrays.push(parsed.cdn as Array<Record<string, unknown>>);

    const out: PortalInvRow[] = [];
    const seen = new Set<string>();
    for (const grpArr of candidateArrays) {
      for (const grp of grpArr) {
        const ctin = String(grp.ctin || "").trim().toUpperCase();
        const invs = Array.isArray(grp.inv) ? (grp.inv as Array<Record<string, unknown>>) : Array.isArray(grp.nt) ? (grp.nt as Array<Record<string, unknown>>) : [];
        for (const inv of invs) {
          const inum = String(inv.inum || inv.nt_num || "").trim().toUpperCase();
          if (!inum) continue;
          const key = `${ctin}:${inum}`;
          if (seen.has(key)) continue;
          seen.add(key);

          const itms = Array.isArray(inv.itms) ? (inv.itms as Array<Record<string, unknown>>) : [];
          let txval = Number(inv.txval || 0);
          let tax = Number(inv.iamt || 0) + Number(inv.camt || 0) + Number(inv.samt || 0);
          if (itms.length > 0 && txval === 0) {
            for (const it of itms) {
              const det = (it.itm_det as Record<string, unknown>) ?? it;
              txval += Number(det.txval || 0);
              tax += Number(det.iamt || 0) + Number(det.camt || 0) + Number(det.samt || 0);
            }
          }
          const val = Number(inv.val || txval + tax);
          if (txval === 0 && val > 0) txval = val - tax;
          out.push({ inum, idt: String(inv.idt || inv.nt_dt || ""), ctin, val, txval, tax });
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function GstWorkspacePanel({
  tenantId,
  entities,
  selectedEntityId,
  onSelectEntityId,
  vouchers,
  parties,
  accounts = [],
  lastS3Url,
  activeSection,
  onChangeSection,
  onArchiveAuditPack,
  onRefresh,
  onStatus,
  onError,
  onOpenInStudio,
}: GstWorkspacePanelProps) {
  const currentEntity = useMemo(
    () => entities.find((e) => e.id === selectedEntityId) ?? entities[0] ?? null,
    [entities, selectedEntityId]
  );

  const [internalSection, setInternalSection] = useState<GstSection>("reconciliation");
  const section = activeSection ?? internalSection;
  const setSection = (next: GstSection) => {
    setInternalSection(next);
    onChangeSection?.(next);
  };

  // Dedicated non-overlapping Sub-Tabs inside each Section
  const [returnTab, setReturnTab] = useState<ReturnSubTab>("gstr1");
  const [reconBranch, setReconBranch] = useState<ReconBranch>(
    section === "ledgers" ? "LEDGER_RECON" : "RETURN_RECON"
  );
  const [reconTab, setReconTab] = useState<ReconSubTab>("gstr2b_recon");
  const [r1SubField, setR1SubField] = useState<R1SubField>("invoices");
  const [reconFilter, setReconFilter] = useState<ReconFilter>("ALL");
  const [gstr2aTable, setGstr2aTable] = useState<string>("b2b");
  const [ledgerTab, setLedgerTab] = useState<LedgerSubTab>("CREDIT_LEDGER");
  const [ledger3bSummaries, setLedger3bSummaries] = useState<Gstr3bLite[]>([]);
  const [ledgerBooksMonthly, setLedgerBooksMonthly] = useState<BooksMonthly3bSummary[]>([]);
  const [ledgerCached3bCount, setLedgerCached3bCount] = useState(0);
  const [extraReturnFocus, setExtraReturnFocus] = useState<ExtraGstReturnKey>("GSTR6");
  const [ewbSubTab, setEwbSubTab] = useState<EwbSubTab>("generate");
  const [einvoiceSubTab, setEinvoiceSubTab] = useState<EinvoiceSubTab>("generate");
  const [ewbNoInput, setEwbNoInput] = useState("");
  const [irnCancelInput, setIrnCancelInput] = useState("");
  const [toolPrompt, setToolPrompt] = useState<{
    action: "udyam_verify" | "company_cin_verify" | "hsn_lookup";
    label: string;
    field: "regNo" | "cin" | "code";
    placeholder: string;
  } | null>(null);
  const [toolPromptValue, setToolPromptValue] = useState("");
  const [imsDecisions, setImsDecisions] = useState<Record<string, "ACCEPT" | "REJECT" | "PENDING">>({});

  // Period / Custom Date Filter (Default ALL_GST since 2017-04-01 so every historical voucher shows immediately!)
  const [nowDate] = useState(() => new Date(Date.now() + 330 * 60_000));
  const currentFyStartYr = nowDate.getUTCMonth() >= 3 ? nowDate.getUTCFullYear() : nowDate.getUTCFullYear() - 1;
  const currentYm = `${nowDate.getUTCFullYear()}-${String(nowDate.getUTCMonth() + 1).padStart(2, "0")}`;
  const currentQ: "Q1" | "Q2" | "Q3" | "Q4" =
    nowDate.getUTCMonth() >= 3 && nowDate.getUTCMonth() <= 5
      ? "Q1"
      : nowDate.getUTCMonth() >= 6 && nowDate.getUTCMonth() <= 8
        ? "Q2"
        : nowDate.getUTCMonth() >= 9 && nowDate.getUTCMonth() <= 11
          ? "Q3"
          : "Q4";
  const [periodMode, setPeriodMode] = useState<PeriodMode>("FY");
  const [selectedFyStart, setSelectedFyStart] = useState<number>(currentFyStartYr);
  const [selectedMonth, setSelectedMonth] = useState(currentYm);
  const [selectedQuarter, setSelectedQuarter] = useState<"Q1" | "Q2" | "Q3" | "Q4">(currentQ);
  const [fromDate, setFromDate] = useState(`${currentFyStartYr}-04-01`);
  const [toDate, setToDate] = useState(`${currentFyStartYr + 1}-03-31`);
  const [livePeriodVouchers, setLivePeriodVouchers] = useState<Voucher[] | null>(null);
  const [loadingPeriodVouchers, setLoadingPeriodVouchers] = useState(false);

  const resolvedRange = useMemo(() => {
    const fallbackFyStart = nowDate.getUTCMonth() >= 3 ? nowDate.getUTCFullYear() : nowDate.getUTCFullYear() - 1;
    if (periodMode === "ALL_GST") {
      return { from: "2017-04-01", to: `${fallbackFyStart + 1}-03-31`, retPeriod: `03${fallbackFyStart + 1}` };
    }
    if (periodMode === "CUSTOM") {
      const f = fromDate || "2017-04-01";
      const t = toDate || f;
      const [y, m] = t.split("-");
      return { from: f, to: t, retPeriod: `${(m || String(nowDate.getUTCMonth() + 1)).padStart(2, "0")}${y || String(nowDate.getUTCFullYear())}` };
    }
    if (periodMode === "FY") {
      return {
        from: `${selectedFyStart}-04-01`,
        to: `${selectedFyStart + 1}-03-31`,
        retPeriod: `03${selectedFyStart + 1}`,
      };
    }
    if (periodMode === "QUARTER") {
      const qMap: Record<"Q1" | "Q2" | "Q3" | "Q4", { from: string; to: string; retPeriod: string }> = {
        Q1: { from: `${selectedFyStart}-04-01`, to: `${selectedFyStart}-06-30`, retPeriod: `06${selectedFyStart}` },
        Q2: { from: `${selectedFyStart}-07-01`, to: `${selectedFyStart}-09-30`, retPeriod: `09${selectedFyStart}` },
        Q3: { from: `${selectedFyStart}-10-01`, to: `${selectedFyStart}-12-31`, retPeriod: `12${selectedFyStart}` },
        Q4: { from: `${selectedFyStart + 1}-01-01`, to: `${selectedFyStart + 1}-03-31`, retPeriod: `03${selectedFyStart + 1}` },
      };
      return qMap[selectedQuarter];
    }
    const [yrStr, moStr] = (selectedMonth || currentYm).split("-");
    const yr = Number(yrStr) || nowDate.getUTCFullYear();
    const mo = Number(moStr) || (nowDate.getUTCMonth() + 1);
    const lastDay = new Date(Date.UTC(yr, mo, 0)).getUTCDate();
    return {
      from: `${yrStr}-${String(mo).padStart(2, "0")}-01`,
      to: `${yrStr}-${String(mo).padStart(2, "0")}-${String(lastDay).padStart(2, "0")}`,
      retPeriod: `${String(mo).padStart(2, "0")}${yrStr}`,
    };
  }, [periodMode, selectedFyStart, selectedMonth, selectedQuarter, fromDate, toDate, currentYm, nowDate]);

  useEffect(() => {
    if (section !== "ledgers" || !tenantId || !currentEntity?.id) return;
    let cancelled = false;
    const todayCap = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const effTo = resolvedRange.to > todayCap ? todayCap : resolvedRange.to;
    const qs = new URLSearchParams({
      tenantId,
      entityId: currentEntity.id,
      returnType: "GSTR3B",
      from: resolvedRange.from,
      to: effTo,
    });
    fetch(`/api/gst/reconciliation?${qs.toString()}`)
      .then((r) => r.json().catch(() => ({})).then((j) => ({ ok: r.ok, j })))
      .then(({ ok, j }) => {
        if (cancelled || !ok) return;
        if (Array.isArray(j.gstr3bSummaries)) setLedger3bSummaries(j.gstr3bSummaries);
        if (Array.isArray(j.booksMonthlySummary)) setLedgerBooksMonthly(j.booksMonthlySummary);
        if (Array.isArray(j.staticCacheStatus?.GSTR3B)) setLedgerCached3bCount(j.staticCacheStatus.GSTR3B.length);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [section, tenantId, currentEntity?.id, resolvedRange.from, resolvedRange.to]);

  // Fetch REAL SQL vouchers for selected entity + date range (eliminates 250-row bootstrap cap!)
  useEffect(() => {
    if (!tenantId) return;
    let cancelled = false;
    const qs = new URLSearchParams({
      tenantId,
      from: resolvedRange.from,
      to: resolvedRange.to,
      limit: "5000",
    });
    if (currentEntity?.id) qs.set("entityId", currentEntity.id);
    const t = setTimeout(() => {
      if (cancelled) return;
      setLoadingPeriodVouchers(true);
      fetch(`/api/accounting/vouchers?${qs.toString()}`, { cache: "no-store" })
        .then((res) => (res.ok ? res.json().catch(() => null) : null))
        .then((json) => {
          if (cancelled || !json) return;
          if (Array.isArray(json.vouchers)) setLivePeriodVouchers(json.vouchers as Voucher[]);
        })
        .catch(() => {})
        .finally(() => {
          if (!cancelled) setLoadingPeriodVouchers(false);
        });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [tenantId, currentEntity?.id, resolvedRange.from, resolvedRange.to]);

  const retPeriod = resolvedRange.retPeriod;
  const [iffMode, setIffMode] = useState(false);
  const [testMode, setTestMode] = useState(false); // Uses live server GSTIN_API_KEY by default!
  const [busy, setBusy] = useState(false);
  const [showRawDebug, setShowRawDebug] = useState(false);
  const [drillTarget, setDrillTarget] = useState<DrilldownTarget | null>(null);
  const [apiFeedback, setApiFeedback] = useState<Record<string, unknown> | null>(null);

  // gstinapi.in Official OTP Session & NIC Credential Modal
  const [showOtpModal, setShowOtpModal] = useState(false);
  const [gstPortalUsername, setGstPortalUsername] = useState("");
  const [savedUsernameNotice, setSavedUsernameNotice] = useState<string | null>(null);
  const [gstOtpInput, setGstOtpInput] = useState("");
  const [otpRequested, setOtpRequested] = useState(false);
  const [portalSessionActive, setPortalSessionActive] = useState(false);

  const [showNicModal, setShowNicModal] = useState(false);

  useEffect(() => {
    if (!showOtpModal && !showNicModal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (showOtpModal) setShowOtpModal(false);
        else setShowNicModal(false);
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [showOtpModal, showNicModal]);
  const [nicUsername, setNicUsername] = useState(currentEntity?.eway_username ?? "");
  const [nicPassword, setNicPassword] = useState("");
  const [nicApiKey, setNicApiKey] = useState("");
  const [itcCompareCsv, setItcCompareCsv] = useState("");

  // Separate States per Return & Ledger (ZERO overlap!)
  const [portalGstr1Json, setPortalGstr1Json] = useState("");
  const [gstr1History, setGstr1History] = useState<Record<string, unknown> | null>(null);
  const [portalGstr2aJson, setPortalGstr2aJson] = useState("");
  const [portalGstr2bJson, setPortalGstr2bJson] = useState("");
  const [autoPostMissing, setAutoPostMissing] = useState(false);
  const [gstr2bImportSummary, setGstr2bImportSummary] = useState<Record<string, unknown> | null>(null);

  // Separate Ledger Portal Balance Inputs
  const [portalCreditBal, setPortalCreditBal] = useState("");
  const [portalCashBal, setPortalCashBal] = useState("");
  const [portalLiabBal, setPortalLiabBal] = useState("");
  const [ledgerJsonText, setLedgerJsonText] = useState("");
  const [ledgerImportResult, setLedgerImportResult] = useState<Record<string, unknown> | null>(null);

  const entityFeatures = useMemo(
    () => parseEntityFeatures(currentEntity?.feature_flags, currentEntity?.is_gst_registered),
    [currentEntity]
  );

  const isNonGstEntity = Boolean(currentEntity && !currentEntity.is_gst_registered && !(currentEntity.gstin || "").trim());
  const activeGstStatus = useMemo(
    () => (isNonGstEntity ? "NON-GST" : resolveGstRegistrationStatusForDate(entityFeatures, resolvedRange.to)),
    [isNonGstEntity, entityFeatures, resolvedRange.to]
  );

  const autoFilingFreq: FilingCycleMode = useMemo(() => {
    const hist = entityFeatures.gstFilingHistory ?? [];
    for (const row of hist) {
      if (row.effectiveFrom <= resolvedRange.to && (!row.effectiveTo || row.effectiveTo >= resolvedRange.from)) {
        return row.frequency;
      }
    }
    if (entityFeatures.gstTaxpayerProfile === "QRMP") return "QUARTERLY";
    if (entityFeatures.gstTaxpayerProfile === "COMPOSITION") return "COMPOSITION";
    return "MONTHLY";
  }, [entityFeatures, resolvedRange.from, resolvedRange.to]);

  const [filingCycleOverride, setFilingCycleOverride] = useState<FilingCycleMode | null>(null);
  const filingCycle: FilingCycleMode = filingCycleOverride ?? autoFilingFreq;

  const [taxpayerProfile, setTaxpayerProfile] = useState<GstTaxpayerProfileType>(
    () => entityFeatures.gstTaxpayerProfile || "REGULAR"
  );
  const [compRatePct] = useState(1);

  // E-Way Bill / Verification
  const [supplyType, setSupplyType] = useState<"O" | "I">("O");
  const [transactionType, setTransactionType] = useState<"1" | "2" | "3" | "4">("1");
  const [ewbSubSupplyType, setEwbSubSupplyType] = useState<number>(1);
  const [ewbSubSupplyDesc, setEwbSubSupplyDesc] = useState("");
  const [ewbDocType, setEwbDocType] = useState<string>("INV");
  const [ewbTransMode, setEwbTransMode] = useState<number>(1);
  const [ewbVehicleType, setEwbVehicleType] = useState<"R" | "O">("R");
  const [ewbDocNo, setEwbDocNo] = useState("INV-001");
  const [ewbTaxableVal, setEwbTaxableVal] = useState("50000");
  const [ewbGstRate, setEwbGstRate] = useState("18");
  const [fromPincode, setFromPincode] = useState(normalizePincode(currentEntity?.pincode) || "");
  const [toPincode, setToPincode] = useState("");
  const [distanceKm, setDistanceKm] = useState("0");
  const [vehicleNo, setVehicleNo] = useState("");
  const [ewbTransporterId, setEwbTransporterId] = useState("");
  const [ewbTransporterName, setEwbTransporterName] = useState("");
  const [ewbPartAOnly, setEwbPartAOnly] = useState(false);
  const [hsnCode, setHsnCode] = useState("");
  const [itemName, setItemName] = useState("Goods / Equipment");
  const [gstinVerifyInput, setGstinVerifyInput] = useState("");
  const [gstinVerifyResult, setGstinVerifyResult] = useState<Record<string, unknown> | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      const f = parseEntityFeatures(currentEntity?.feature_flags, currentEntity?.is_gst_registered);
      setGstPortalUsername(f.gstPortalUsername || "");
      setNicUsername(currentEntity?.eway_username ?? "");
      setFromPincode(normalizePincode(currentEntity?.pincode) || "");
      setApiFeedback(null);
      setGstinVerifyResult(null);
      setPortalGstr1Json("");
      setGstr1History(null);
      setPortalGstr2aJson("");
      setPortalGstr2bJson("");
      setGstr2bImportSummary(null);
      setLedgerImportResult(null);
      setLivePeriodVouchers(null);
      setPortalSessionActive(false);
      setOtpRequested(false);
      setFilingCycleOverride(null);
      setTaxpayerProfile(f.gstTaxpayerProfile || "REGULAR");
      setImsDecisions({});
    }, 0);
    return () => clearTimeout(t);
  }, [currentEntity?.id, currentEntity?.eway_username, currentEntity?.pincode, currentEntity?.feature_flags, currentEntity?.is_gst_registered]);

  // Period-Filtered Books Vouchers (ALL statuses included for Pre-Filing Missing Bills Audit!)
  const allEntityPeriodVouchers = useMemo(() => {
    const source = livePeriodVouchers ?? vouchers;
    const byEntity = currentEntity ? source.filter((v) => v.entity_id === currentEntity.id) : source;
    return byEntity.filter((v) => {
      const isOutward =
        v.voucher_type === "SALES" ||
        v.voucher_type === "CREDIT_NOTE" ||
        (v.voucher_type === "DEBIT_NOTE" && (v as { note_direction?: string }).note_direction === "OUTWARD");
      // For outward returns (GSTR-1/1A), posting_date is our tax invoice date (ignore stale Tally supplier_invoice_date!)
      const d = (isOutward ? v.posting_date || v.supplier_invoice_date : v.supplier_invoice_date || v.posting_date || "").slice(0, 10);
      return (!resolvedRange.from || d >= resolvedRange.from) && (!resolvedRange.to || d <= resolvedRange.to);
    });
  }, [livePeriodVouchers, vouchers, currentEntity, resolvedRange.from, resolvedRange.to]);

  const entityVouchers = useMemo(
    () => allEntityPeriodVouchers.filter((v) => !v.status || v.status === "POSTED"),
    [allEntityPeriodVouchers]
  );

  const salesVouchers = useMemo(() => entityVouchers.filter((v) => v.voucher_type === "SALES"), [entityVouchers]);
  const amendmentVouchers = useMemo(
    () => entityVouchers.filter((v) => ["CREDIT_NOTE", "DEBIT_NOTE"].includes(v.voucher_type) || /credit note|debit note|amend/i.test(`${v.voucher_number} ${v.narration}`)),
    [entityVouchers]
  );
  const purchaseVouchers = useMemo(
    () => entityVouchers.filter((v) => v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE"),
    [entityVouchers]
  );

  const compStats = useMemo(() => {
    const outTaxable = salesVouchers.reduce((s, v) => s + Number(v.taxable_amount || 0), 0);
    const outGst = salesVouchers.reduce((s, v) => s + Number(v.gst_amount || 0), 0);
    const inTaxable = purchaseVouchers.reduce((s, v) => s + Number(v.taxable_amount || 0), 0);
    const inGst = purchaseVouchers.reduce((s, v) => s + Number(v.gst_amount || 0), 0);

    const ownState = (currentEntity?.gstin || currentEntity?.state_code || "07").slice(0, 2);
    const isExp = (v: Voucher) => {
      const sec = (v.gst_return_section || "").toUpperCase();
      return (
        sec === "EXPWP" ||
        sec === "EXPWOP" ||
        sec === "EXP" ||
        (v.country_of_residence && !["", "india", "in"].includes(v.country_of_residence.trim().toLowerCase())) ||
        (v.gst_registration_type || "").toLowerCase().includes("export")
      );
    };
    let outIgst = 0, outCgst = 0, outSgst = 0;
    let outZeroRatedTaxable = 0, outZeroRatedIgst = 0, expWpayCount = 0, expWopayCount = 0;
    for (const v of salesVouchers) {
      const g = Number(v.gst_amount || 0);
      const tx = Number(v.taxable_amount || 0);
      const pg = (v.party_gstin || "").trim();
      const vI = Number(v.igst_amount || 0);
      const vC = Number(v.cgst_amount || 0);
      const vS = Number(v.sgst_amount || 0);
      if (isExp(v)) {
        outZeroRatedTaxable += tx;
        outZeroRatedIgst += g;
        outIgst += g;
        if (g > 0 || (v.gst_return_section || "").toUpperCase() === "EXPWP") expWpayCount += 1;
        else expWopayCount += 1;
      } else if (vI > 0 || vC > 0 || vS > 0) {
        outIgst += vI;
        outCgst += vC;
        outSgst += vS;
      } else if (pg.length >= 2 && pg.slice(0, 2) !== ownState) {
        outIgst += g;
      } else {
        outCgst += g / 2;
        outSgst += g / 2;
      }
    }

    let inIgst = 0, inCgst = 0, inSgst = 0, inImpgTaxable = 0, inImpgIgst = 0, impgCount = 0;
    for (const v of purchaseVouchers) {
      const isItcEligible = v.is_eligible_for_itc !== false;
      const g = Number(v.gst_amount || 0);
      const tx = Number(v.taxable_amount || 0);
      const pg = (v.party_gstin || "").trim();
      const vI = Number(v.igst_amount || 0);
      const vC = Number(v.cgst_amount || 0);
      const vS = Number(v.sgst_amount || 0);
      if (v.is_import || Boolean(v.bill_of_entry_no) || (v.gst_return_section || "").toUpperCase() === "IMPG") {
        if (isItcEligible) inIgst += vI > 0 || vC > 0 || vS > 0 ? vI : g;
        inImpgIgst += vI > 0 || vC > 0 || vS > 0 ? vI : g;
        inImpgTaxable += tx;
        impgCount += 1;
      } else if (!isItcEligible) {
        continue;
      } else if (vI > 0 || vC > 0 || vS > 0) {
        inIgst += vI;
        inCgst += vC;
        inSgst += vS;
      } else if (pg.length >= 2 && pg.slice(0, 2) !== ownState) {
        inIgst += g;
      } else {
        inCgst += g / 2;
        inSgst += g / 2;
      }
    }

    const rcmGst = purchaseVouchers
      .filter((v) => Boolean(v.is_rcm))
      .reduce((s, v) => s + Number(v.gst_amount || 0), 0);
    const setOffSim = simulateGstr3bSetOffAndAlerts({
      outIgst,
      outCgst,
      outSgst,
      rcmGst,
      inIgst,
      inCgst,
      inSgst,
    });
    const cashIgst = setOffSim.cashPayableIgst;
    const cashCgst = setOffSim.cashPayableCgst;
    const cashSgst = setOffSim.cashPayableSgst;

    const hsnMap = new Map<
      string,
      { hsn: string; supplyClass: "Goods" | "Services"; count: number; taxable: number; igst: number; cgst: number; sgst: number }
    >();
    for (const v of salesVouchers) {
      const m = (v.narration || "").match(/hsn[:\s-]*(\d{4,8})/i);
      const hsn = m ? m[1] : "UNSPECIFIED";
      const supplyClass = m ? inferSupplyTypeFromHsnAndCompany(hsn, entityFeatures) : (entityFeatures.businessNature === "SERVICES" ? "Services" : "Goods");
      const row = hsnMap.get(hsn) ?? { hsn, supplyClass, count: 0, taxable: 0, igst: 0, cgst: 0, sgst: 0 };
      const pg = (v.party_gstin || "").trim();
      const g = Number(v.gst_amount || 0);
      row.count += 1;
      row.taxable += Number(v.taxable_amount || 0);
      if (isExp(v) || Number(v.igst_amount || 0) > 0 || (pg.length >= 2 && pg.slice(0, 2) !== ownState)) row.igst += g;
      else {
        row.cgst += g / 2;
        row.sgst += g / 2;
      }
      hsnMap.set(hsn, row);
    }

    // Credit Ledger Bifurcation: Goods Inputs vs Input Services (SAC 99xx) vs Capital Goods + Status Eligibility Check
    let itcGoods = 0;
    let itcServices = 0;
    let itcCapitalGoods = 0;
    let itcBlockedSuspended = 0;
    const creditLedgerEntries: Array<{
      voucherNo: string;
      date: string;
      party: string;
      category: "GOODS" | "SERVICES" | "CAPITAL_GOODS";
      taxable: number;
      gst: number;
      statusOnDate: ReturnType<typeof resolveGstRegistrationStatusForDate>;
      eligible: boolean;
    }> = [];
    for (const v of purchaseVouchers) {
      const narr = `${v.narration || ""} ${v.party_name || ""}`.toLowerCase();
      const hsnM = (v.narration || "").match(/hsn[:\s-]*(\d{4,8})/i);
      const vDate = (v.supplier_invoice_date || v.posting_date || "").slice(0, 10);
      const vStatus = resolveGstRegistrationStatusForDate(entityFeatures, vDate);
      const gAmt = Number(v.gst_amount || 0);
      let category: "GOODS" | "SERVICES" | "CAPITAL_GOODS" = "GOODS";
      if (/capital|machinery|plant|equipment|fixed asset|laptop|vehicle/i.test(narr)) {
        category = "CAPITAL_GOODS";
      } else if (
        inferSupplyTypeFromHsnAndCompany(hsnM?.[1] || "", entityFeatures) === "Services" ||
        /\bservice|consult|audit|freight|rent|saas|subscription|transport\b/i.test(narr)
      ) {
        category = "SERVICES";
      }
      const eligible = vStatus === "ACTIVE" && v.is_eligible_for_itc !== false;
      if (!eligible) {
        itcBlockedSuspended += gAmt;
      } else if (category === "CAPITAL_GOODS") {
        itcCapitalGoods += gAmt;
      } else if (category === "SERVICES") {
        itcServices += gAmt;
      } else {
        itcGoods += gAmt;
      }
      creditLedgerEntries.push({
        voucherNo: v.voucher_number,
        date: vDate,
        party: v.party_name || "Vendor",
        category,
        taxable: Number(v.taxable_amount || 0),
        gst: gAmt,
        statusOnDate: vStatus,
        eligible,
      });
    }

    return {
      outTaxable,
      outGst,
      outIgst,
      outCgst,
      outSgst,
      outZeroRatedTaxable,
      outZeroRatedIgst,
      expWpayCount,
      expWopayCount,
      inTaxable,
      inGst,
      inIgst,
      inCgst,
      inSgst,
      inImpgTaxable,
      inImpgIgst,
      impgCount,
      itcGoods,
      itcServices,
      itcCapitalGoods,
      itcBlockedSuspended,
      creditLedgerEntries,
      netPayable: outGst - Math.max(0, itcGoods + itcServices + itcCapitalGoods),
      cashIgst,
      cashCgst,
      cashSgst,
      b2bCount: salesVouchers.filter((v) => (v.party_gstin || "").trim().length === 15).length,
      b2cCount: salesVouchers.filter((v) => (v.party_gstin || "").trim().length !== 15 && !isExp(v)).length,
      exportCount: expWpayCount + expWopayCount,
      hsnSummary: Array.from(hsnMap.values()),
    };
  }, [salesVouchers, purchaseVouchers, currentEntity, entityFeatures]);

  // TallyPrime / Busy / SAP Style Multi-Bucket Books vs Portal Match Builder
  const buildReconRows = useCallback((booksList: Voucher[], portalText: string) => {
    const normInvKey = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^0+/, "");
    const portalRows = extractPortalInvoices(portalText);
    const portalByInum = new Map(portalRows.map((r) => [r.inum, r]));
    const portalByFuzzy = new Map(portalRows.map((r) => [normInvKey(r.inum), r]));
    const matchedKeys = new Set<string>();
    const rows: Array<{
      invNo: string;
      date: string;
      party: string;
      gstin: string;
      booksAmt: number;
      portalAmt: number;
      diff: number;
      reason: string;
      status: Exclude<ReconFilter, "ALL">;
    }> = [];

    for (const v of booksList) {
      const invKey = (v.supplier_invoice_no || v.voucher_number || "").trim().toUpperCase();
      const altKey = v.voucher_number.trim().toUpperCase();
      const exactHit = portalByInum.get(invKey) ?? portalByInum.get(altKey);
      const fuzzyHit = !exactHit
        ? portalByFuzzy.get(normInvKey(invKey)) ?? portalByFuzzy.get(normInvKey(altKey))
        : undefined;
      const hit = exactHit ?? fuzzyHit;
      if (hit) matchedKeys.add(hit.inum);

      const vDate = (v.supplier_invoice_date || v.posting_date || "").slice(0, 10);
      const vGstStatus = resolveGstRegistrationStatusForDate(entityFeatures, vDate);
      const bAmt = Number(v.total_amount || 0);
      const pAmt = hit?.val ?? 0;
      const diff = hit ? Number((bAmt - pAmt).toFixed(2)) : 0;
      const partyGstin = (v.party_gstin || "").trim().toUpperCase();

      let status: Exclude<ReconFilter, "ALL"> = "BOOKS_ONLY";
      let reason = "Supplier not reported in GSTR";

      if (vGstStatus !== "ACTIVE" || (hit && partyGstin && hit.ctin && partyGstin !== hit.ctin)) {
        status = "GSTIN_OR_SUSPENDED";
        reason =
          vGstStatus !== "ACTIVE"
            ? `Company GST ${vGstStatus} on ${vDate} (Sec 16 Blocked)`
            : `GSTIN Differs (Books ${partyGstin} ≠ Portal ${hit?.ctin})`;
      } else if (!hit) {
        status = "BOOKS_ONLY";
        reason = "In Books Only (Missing in GSTR)";
      } else if (Math.abs(diff) > 1) {
        status = "MISMATCH";
        reason = `Value / Tax Diff ₹${fmt(Math.abs(diff))}`;
      } else if (!exactHit && fuzzyHit) {
        status = "FORMAT_MATCH";
        reason = `Potential Match (F8: Format/Zero Diff vs ${fuzzyHit.inum})`;
      } else {
        status = "MATCHED";
        reason = "Exact GSTIN, Invoice & Tax Match ✓";
      }

      rows.push({
        invNo: v.supplier_invoice_no || v.voucher_number,
        date: vDate,
        party: v.party_name || "Party",
        gstin: partyGstin || "Unregistered",
        booksAmt: bAmt,
        portalAmt: pAmt,
        diff,
        reason,
        status,
      });
    }
    for (const p of portalRows) {
      if (!matchedKeys.has(p.inum)) {
        rows.push({
          invNo: p.inum,
          date: p.idt,
          party: "Portal Supplier",
          gstin: p.ctin,
          booksAmt: 0,
          portalAmt: p.val,
          diff: Number((-p.val).toFixed(2)),
          reason: "Available in Portal Only (Enter Bill or Reject in IMS)",
          status: "PORTAL_ONLY",
        });
      }
    }
    return {
      rows,
      portalLoadedCount: portalRows.length,
      matched: rows.filter((r) => r.status === "MATCHED").length,
      formatMatched: rows.filter((r) => r.status === "FORMAT_MATCH").length,
      mismatched: rows.filter((r) => r.status === "MISMATCH").length,
      booksOnly: rows.filter((r) => r.status === "BOOKS_ONLY").length,
      portalOnly: rows.filter((r) => r.status === "PORTAL_ONLY").length,
      blockedOrGstin: rows.filter((r) => r.status === "GSTIN_OR_SUSPENDED").length,
    };
  }, [entityFeatures]);

  const r1Recon = useMemo(() => buildReconRows(salesVouchers, portalGstr1Json), [buildReconRows, salesVouchers, portalGstr1Json]);
  const r2aRecon = useMemo(() => buildReconRows(purchaseVouchers, portalGstr2aJson), [buildReconRows, purchaseVouchers, portalGstr2aJson]);
  const r2bRecon = useMemo(() => buildReconRows(purchaseVouchers, portalGstr2bJson), [buildReconRows, purchaseVouchers, portalGstr2bJson]);

  const cleanBooksGstr1Json = useMemo(() => {
    const r2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100;
    const toPortalDate = (iso: string) => {
      const d = (iso || "").slice(0, 10);
      return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split("-").reverse().join("-") : d;
    };
    const ownGstin = (currentEntity?.gstin || "").trim().toUpperCase();
    const ownState = ownGstin.slice(0, 2);
    const resolvePos = (v: typeof salesVouchers[number], partyGstin: string) => {
      const m = String(v.place_of_supply || "").trim().match(/^(\d{2})/);
      if (m) return m[1];
      if (/^\d{2}/.test(partyGstin)) return partyGstin.slice(0, 2);
      return /^\d{2}$/.test(ownState) ? ownState : "07";
    };
    const buildItm = (v: typeof salesVouchers[number], pos: string) => {
      const txval = r2(Number(v.taxable_amount || 0));
      const gstTotal = r2(Number(v.gst_amount || 0));
      const expI = r2(Number(v.igst_amount || 0));
      const expC = r2(Number(v.cgst_amount || 0));
      const expS = r2(Number(v.sgst_amount || 0));
      const csamt = r2(Number(v.cess_amount || 0));
      const rawGstRate = (v as { gst_rate?: string | number | null }).gst_rate;
      const rt =
        rawGstRate != null && Number.isFinite(Number(rawGstRate))
          ? Number(rawGstRate)
          : txval > 0
            ? Math.round(((expI + expC + expS || gstTotal) / txval) * 100)
            : 0;
      const num = Math.max(1, Math.round(rt * 100) + 1);
      const isInter = expI > 0 || (expC === 0 && expS === 0 && ownState && pos && ownState !== pos);
      if (isInter) {
        return [{ num, itm_det: { rt, txval, iamt: expI > 0 ? expI : gstTotal, csamt } }];
      }
      const camt = expC > 0 || expS > 0 ? expC : r2(gstTotal / 2);
      const samt = expC > 0 || expS > 0 ? expS : r2(gstTotal - camt);
      return [{ num, itm_det: { rt, txval, camt, samt, csamt } }];
    };

    const b2bMap = new Map<string, Array<Record<string, unknown>>>();
    const b2clMap = new Map<string, Array<Record<string, unknown>>>();
    const b2csMap = new Map<string, { sply_ty: "INTER" | "INTRA"; pos: string; rt: number; txval: number; iamt?: number; camt?: number; samt?: number; csamt: number }>();
    const cdnrMap = new Map<string, Array<Record<string, unknown>>>();
    const cdnurList: Array<Record<string, unknown>> = [];
    const expWpay: Array<Record<string, unknown>> = [];
    const expWopay: Array<Record<string, unknown>> = [];
    let nilInterReg = 0, nilIntraReg = 0, nilInterUnreg = 0, nilIntraUnreg = 0;
    let exptInterReg = 0, exptIntraReg = 0, exptInterUnreg = 0, exptIntraUnreg = 0;
    let ngsupInterReg = 0, ngsupIntraReg = 0, ngsupInterUnreg = 0, ngsupIntraUnreg = 0;

    for (const v of salesVouchers) {
      const sec = (v.gst_return_section || "").toUpperCase();
      if (sec === "EXCLUDED") continue;
      const isExp =
        sec === "EXPWP" ||
        sec === "EXPWOP" ||
        sec === "EXP" ||
        (v.country_of_residence && !["", "india", "in"].includes(v.country_of_residence.trim().toLowerCase())) ||
        (v.gst_registration_type || "").toLowerCase().includes("export");
      const idt = toPortalDate(v.posting_date || v.supplier_invoice_date);
      const val = r2(Number(v.total_amount || 0));
      if (isExp) {
        const txval = r2(Number(v.taxable_amount || 0));
        const gAmt = r2(Number(v.igst_amount || v.gst_amount || 0));
        const rawExpRate = (v as { gst_rate?: string | number | null }).gst_rate;
        const rt = rawExpRate != null ? Number(rawExpRate) : txval > 0 ? Math.round((gAmt / txval) * 100) : 0;
        const row = {
          inum: v.voucher_number,
          idt,
          val,
          sbpcode: (v.port_code || "").toUpperCase(),
          sbnum: v.shipping_bill_no || v.bill_of_lading_no || v.bill_of_entry_no || v.voucher_number,
          sbdt: toPortalDate(v.bill_of_lading_date || v.bill_of_entry_date || v.posting_date),
          itms: [{ txval, rt: gAmt > 0 ? rt : 0, iamt: gAmt, csamt: 0 }],
        };
        if (gAmt > 0 || sec === "EXPWP") expWpay.push(row);
        else expWopay.push(row);
        continue;
      }
      const g = (v.party_gstin || "").trim().toUpperCase();
      const pos = resolvePos(v, g);
      const isInter = Boolean(ownState && pos && ownState !== pos);
      const txOnly = r2(Number(v.taxable_amount || 0));
      const gstOnly = r2(Number(v.gst_amount || 0));
      if (gstOnly === 0 && txOnly > 0 && /NIL|EXEMPT|NON/i.test(sec)) {
        const isReg = g.length === 15;
        if (sec.includes("NON")) {
          if (isInter && isReg) ngsupInterReg = r2(ngsupInterReg + txOnly);
          else if (!isInter && isReg) ngsupIntraReg = r2(ngsupIntraReg + txOnly);
          else if (isInter) ngsupInterUnreg = r2(ngsupInterUnreg + txOnly);
          else ngsupIntraUnreg = r2(ngsupIntraUnreg + txOnly);
        } else if (sec.includes("EXEMPT")) {
          if (isInter && isReg) exptInterReg = r2(exptInterReg + txOnly);
          else if (!isInter && isReg) exptIntraReg = r2(exptIntraReg + txOnly);
          else if (isInter) exptInterUnreg = r2(exptInterUnreg + txOnly);
          else exptIntraUnreg = r2(exptIntraUnreg + txOnly);
        } else {
          if (isInter && isReg) nilInterReg = r2(nilInterReg + txOnly);
          else if (!isInter && isReg) nilIntraReg = r2(nilIntraReg + txOnly);
          else if (isInter) nilInterUnreg = r2(nilInterUnreg + txOnly);
          else nilIntraUnreg = r2(nilIntraUnreg + txOnly);
        }
        continue;
      }
      const itms = buildItm(v, pos);
      const det = itms[0].itm_det as { rt: number; txval: number; iamt?: number; camt?: number; samt?: number; csamt: number };
      if (g.length === 15) {
        const invTyp = sec === "SEZWP" ? "SEWP" : sec === "SEZWOP" ? "SEWOP" : sec === "DE" || sec === "DEEMED" ? "DE" : "R";
        const list = b2bMap.get(g) ?? [];
        list.push({
          inum: v.voucher_number,
          idt,
          val,
          pos,
          rchrg: v.is_rcm ? "Y" : "N",
          inv_typ: invTyp,
          itms,
        });
        b2bMap.set(g, list);
      } else if (ownState && pos && ownState !== pos && val > ((v.posting_date || "") < "2024-11-01" ? 250000 : 100000)) {
        const list = b2clMap.get(pos) ?? [];
        list.push({ inum: v.voucher_number, idt, val, itms: [{ num: itms[0].num, itm_det: { rt: det.rt, txval: det.txval, iamt: det.iamt ?? 0, csamt: det.csamt } }] });
        b2clMap.set(pos, list);
      } else {
        const sply_ty: "INTER" | "INTRA" = ownState && pos && ownState !== pos ? "INTER" : "INTRA";
        const key = `${sply_ty}:${pos}:${det.rt}`;
        const cur = b2csMap.get(key) ?? { sply_ty, pos, rt: det.rt, txval: 0, csamt: 0, ...(sply_ty === "INTER" ? { iamt: 0 } : { camt: 0, samt: 0 }) };
        cur.txval = r2(cur.txval + det.txval);
        cur.csamt = r2(cur.csamt + det.csamt);
        if (sply_ty === "INTER") cur.iamt = r2((cur.iamt || 0) + (det.iamt || 0));
        else {
          cur.camt = r2((cur.camt || 0) + (det.camt || 0));
          cur.samt = r2((cur.samt || 0) + (det.samt || 0));
        }
        b2csMap.set(key, cur);
      }
    }

    for (const n of entityVouchers) {
      if (n.voucher_type !== "CREDIT_NOTE" && !(n.voucher_type === "DEBIT_NOTE" && (n as { note_direction?: string }).note_direction === "OUTWARD")) continue;
      if ((n.gst_return_section || "").toUpperCase() === "EXCLUDED") continue;
      const g = (n.party_gstin || "").trim().toUpperCase();
      const pos = resolvePos(n, g);
      const itms = buildItm(n, pos);
      const ntObj = {
        nt_num: n.voucher_number,
        nt_dt: toPortalDate(n.posting_date || n.supplier_invoice_date),
        ntty: n.voucher_type === "CREDIT_NOTE" ? "C" : "D",
        val: r2(Number(n.total_amount || 0)),
        pos,
        rchrg: n.is_rcm ? "Y" : "N",
        inv_typ: "R",
        itms,
      };
      if (g.length === 15) {
        const list = cdnrMap.get(g) ?? [];
        list.push(ntObj);
        cdnrMap.set(g, list);
      } else {
        cdnurList.push({ typ: ownState && pos && ownState !== pos ? "B2CL" : "EXPWOP", nt_num: ntObj.nt_num, nt_dt: ntObj.nt_dt, ntty: ntObj.ntty, val: ntObj.val, pos: ntObj.pos, itms: ntObj.itms });
      }
    }

    const b2b = Array.from(b2bMap.entries()).map(([ctin, inv]) => ({ ctin, inv }));
    const cdnr = Array.from(cdnrMap.entries()).map(([ctin, nt]) => ({ ctin, nt }));
    const hasNil =
      nilInterReg + nilIntraReg + nilInterUnreg + nilIntraUnreg +
      exptInterReg + exptIntraReg + exptInterUnreg + exptIntraUnreg +
      ngsupInterReg + ngsupIntraReg + ngsupInterUnreg + ngsupIntraUnreg > 0;
    const nilInv = [
      { sply_ty: "INTRB2B", nil_amt: nilIntraReg, expt_amt: exptIntraReg, ngsup_amt: ngsupIntraReg },
      { sply_ty: "INTRAB2C", nil_amt: nilIntraUnreg, expt_amt: exptIntraUnreg, ngsup_amt: ngsupIntraUnreg },
      { sply_ty: "INTERB2B", nil_amt: nilInterReg, expt_amt: exptInterReg, ngsup_amt: ngsupInterReg },
      { sply_ty: "INTERB2C", nil_amt: nilInterUnreg, expt_amt: exptInterUnreg, ngsup_amt: ngsupInterUnreg },
    ];
    const docNums = salesVouchers.map((v) => v.voucher_number).filter(Boolean).sort();
    const docCancelled = allEntityPeriodVouchers.filter((v) => v.voucher_type === "SALES" && v.status === "CANCELLED").length;
    const docIssue = docNums.length > 0 ? {
      doc_det: [{
        doc_num: 1,
        docs: [{ num: 1, from: docNums[0], to: docNums[docNums.length - 1], totnum: docNums.length + docCancelled, cancel: docCancelled, net_issue: docNums.length }],
      }],
    } : undefined;
    // Strict GST Portal Offline Tool GST3.2 JSON schema (directly uploadable on gst.gov.in)
    if (iffMode) {
      return {
        gstin: ownGstin,
        fp: retPeriod,
        version: "GST3.2",
        hash: "hash",
        b2b,
        ...(cdnr.length > 0 ? { cdnr } : {}),
      };
    }
    return {
      gstin: ownGstin,
      fp: retPeriod,
      version: "GST3.2",
      hash: "hash",
      b2b,
      ...(b2clMap.size > 0 ? { b2cl: Array.from(b2clMap.entries()).map(([pos, inv]) => ({ pos, inv })) } : {}),
      ...(b2csMap.size > 0 ? { b2cs: Array.from(b2csMap.values()) } : {}),
      ...(cdnr.length > 0 ? { cdnr } : {}),
      ...(cdnurList.length > 0 ? { cdnur: cdnurList } : {}),
      ...(expWpay.length > 0 || expWopay.length > 0
        ? {
            exp: [
              ...(expWpay.length > 0 ? [{ exp_typ: "WPAY", inv: expWpay }] : []),
              ...(expWopay.length > 0 ? [{ exp_typ: "WOPAY", inv: expWopay }] : []),
            ],
          }
        : {}),
      ...(hasNil ? { nil: { inv: nilInv } } : {}),
      ...(compStats.hsnSummary.length > 0 ? { hsn: { data: compStats.hsnSummary } } : {}),
      ...(docIssue ? { doc_issue: docIssue } : {}),
    };
  }, [salesVouchers, entityVouchers, allEntityPeriodVouchers, currentEntity, retPeriod, iffMode, compStats]);

  async function callGsp(action: string, extra?: Record<string, unknown>) {
    if (!currentEntity) return null;
    const isEwayOrIrnAction = /^(ewaybill_generate|ewaybill_cancel|ewaybill_update_vehicle|ewaybill_extend|ewaybill_from_irn|einvoice_generate|einvoice_cancel)$/.test(
      action
    );
    if (isEwayOrIrnAction && !testMode && !hasRequiredEwayCreds(currentEntity)) {
      setNicUsername(currentEntity.eway_username ?? "");
      setShowNicModal(true);
      onStatus("Save your NIC / GSP API User ID & Password once — reused permanently on every future E-Way Bill & E-Invoice.");
      return null;
    }
    const persistVoucherId = typeof extra?.voucherId === "string" ? extra.voucherId : "";
    const wantErrorDetail = extra?._wantErrorDetail === true;
    const reqExtra = { ...extra };
    delete reqExtra.voucherId;
    delete reqExtra._wantErrorDetail;
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/gst/gsp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action,
          tenantId,
          entityId: currentEntity.id,
          retPeriod,
          fy: `${selectedFyStart}-${String((selectedFyStart + 1) % 100).padStart(2, "0")}`,
          testMode,
          gstin: currentEntity.gstin || "",
          supplyType,
          transactionType,
          fromPincode: normalizePincode(fromPincode),
          toPincode: normalizePincode(toPincode),
          transDistance: Number(distanceKm) || 0,
          vehicleNo: sanitizeNicVehicleNo(vehicleNo),
          itemName,
          hsnCode,
          iffMode,
          ...reqExtra,
        }),
      });
      const json = await res.json().catch(() => ({}));
      setApiFeedback(json);
      if (!res.ok) {
        const msg = String(json.error || json.gspResponse?.error || json.gspResponse?.message || `gstinapi.in responded ${res.status}`);
        if (json.needsCredentials || (isEwayOrIrnAction && /cred|auth|password|username|api\s*key|unauthoriz|login|401|403/i.test(msg))) {
          setNicUsername(currentEntity.eway_username ?? "");
          setShowNicModal(true);
        } else if (res.status === 401 || /otp|not connected|session expired/i.test(msg)) {
          setShowOtpModal(true);
        }
        if (wantErrorDetail) {
          onError(msg);
          return { __gspError: msg, __gspStatus: res.status };
        }
        throw new Error(msg);
      }

      if (action === "gst_connect_request_otp") {
        setOtpRequested(true);
        const savedName = typeof json.savedGstPortalUsername === "string" ? json.savedGstPortalUsername : gstPortalUsername.trim();
        if (savedName) {
          setSavedUsernameNotice(`Username "${savedName}" saved permanently for ${currentEntity.name}.`);
          void onRefresh();
        }
        onStatus("OTP sent to GST registered mobile/email & username saved permanently ✓");
      } else if (action === "gst_connect_verify_otp") {
        setPortalSessionActive(true);
        setShowOtpModal(false);
        setGstOtpInput("");
        onStatus("GST Portal OTP Verified! Connected (set 30 days on gst.gov.in API Access for uninterrupted multi-period sync) ✓");
        if (typeof window !== "undefined") {
          window.dispatchEvent(new CustomEvent("erp:gst-otp-verified"));
        }
      } else if (action === "gstr2a_fetch" || action === "gstr2a_fetch_all") {
        setPortalGstr2aJson(JSON.stringify(json.gspResponse ?? json, null, 2));
        onStatus(`Fetched GSTR-2A from Portal (${retPeriod}) ✓`);
      } else if (action === "gstr2b_fetch" || action === "gstr2b_generate") {
        setPortalGstr2bJson(JSON.stringify(json.gspResponse ?? json, null, 2));
        onStatus(`Fetched GSTR-2B from Portal (${retPeriod}) ✓`);
      } else if (action === "gstin_returns_history" || action === "gstr1_fetch") {
        setGstr1History(json);
        onStatus(`Fetched Official Return Filing History for ${currentEntity.gstin} ✓`);
      } else if (action === "ewaybill_generate") {
        onStatus(`E-Way Bill ${json.ewayBillNo || "generated"} (${testMode ? "Sandbox" : "Live NIC"}) ✓`);
      } else if (action === "einvoice_generate") {
        if (persistVoucherId && json.irnNo) {
          const patchRes = await fetch("/api/accounting/vouchers", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              voucherId: persistVoucherId,
              tenantId,
              irnNo: String(json.irnNo),
              irnAckNo: String(json.ackNo || ""),
              irnAckDate: String(json.ackDt || ""),
              irnSignedQr: String(json.signedQr || ""),
              ...(json.ewbNo ? { ewayBillNo: String(json.ewbNo) } : {}),
            }),
          });
          if (patchRes.ok) {
            await onRefresh();
          } else {
            onError(`IRN ${json.irnNo} generated on IRP, but saving to voucher failed (HTTP ${patchRes.status}).`);
          }
        }
        onStatus(`E-Invoice IRN ${json.irnNo ? String(json.irnNo).slice(0, 12) + "…" : "generated"} (${testMode ? "Sandbox" : "Live IRP"}) ✓`);
      } else {
        onStatus(`Completed ${action} ✓`);
      }
      return json;
    } catch (err) {
      onError(err instanceof Error ? err.message : "GST API call failed");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function runImportReconcile(
    kind: string,
    jsonText: string,
    postMissing: boolean,
    setOut: (d: Record<string, unknown>) => void
  ) {
    if (!currentEntity || !jsonText.trim()) return;
    setBusy(true);
    onError(null);
    try {
      const trimmed = jsonText.trim();
      let parsedPayload: unknown;
      if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
        parsedPayload = JSON.parse(trimmed);
      } else {
        const lines = trimmed.split(/\r?\n/).filter((l) => l.trim());
        const splitCsv = (line: string): string[] => {
          const out: string[] = [];
          let cur = "";
          let inQuotes = false;
          for (let i = 0; i < line.length; i++) {
            const ch = line[i];
            if (ch === '"' && line[i + 1] === '"') {
              cur += '"';
              i += 1;
            } else if (ch === '"') {
              inQuotes = !inQuotes;
            } else if (ch === "," && !inQuotes) {
              out.push(cur.trim());
              cur = "";
            } else {
              cur += ch;
            }
          }
          out.push(cur.trim());
          return out;
        };
        const headers = splitCsv(lines[0] || "");
        const rows = lines.slice(1).map((line) => {
          const cols = splitCsv(line);
          const obj: Record<string, string> = {};
          headers.forEach((h, i) => { obj[h || `col${i}`] = cols[i] ?? ""; });
          return obj;
        });
        parsedPayload = { format: "CSV", period: retPeriod, ledgerType: kind, rows };
      }
      const res = await fetch("/api/gst/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: currentEntity.id,
          importType: kind,
          returnPeriod: retPeriod,
          postMissingToBooks: postMissing,
          payload: parsedPayload,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "GST Import / Reconciliation failed");
      setOut(json);
      onStatus(`Reconciled ${kind} (${json.matchedCount ?? 0} matched, ${json.importedVouchersCount ?? 0} posted) ✓`);
      if (postMissing) await onRefresh();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Reconciliation error");
    } finally {
      setBusy(false);
    }
  }

  const consolidatedPool = useMemo(() => {
    const entAccs = accounts.filter((a) => !currentEntity || a.entity_id === currentEntity.id);
    return buildConsolidatedGstPoolSummary(entAccs);
  }, [accounts, currentEntity]);

  const portalCrossCheck = useMemo(() => {
    const r1 = extractPortalInvoices(portalGstr1Json);
    const r2a = extractPortalInvoices(portalGstr2aJson);
    const r2b = extractPortalInvoices(portalGstr2bJson);
    const sumTax = (arr: PortalInvRow[]) => Number(arr.reduce((s, x) => s + x.tax, 0).toFixed(2));
    const r2aMap = new Map(r2a.map((x) => [`${x.ctin}::${x.inum}`.toUpperCase(), x]));
    const r2bMap = new Map(r2b.map((x) => [`${x.ctin}::${x.inum}`.toUpperCase(), x]));
    let match2a2b = 0;
    let onlyIn2a = 0;
    let onlyIn2b = 0;
    let diff2a2b = 0;
    for (const [k, row] of r2aMap.entries()) {
      const b = r2bMap.get(k);
      if (!b) onlyIn2a += 1;
      else if (Math.abs(row.tax - b.tax) <= 1) match2a2b += 1;
      else diff2a2b += 1;
    }
    for (const k of r2bMap.keys()) {
      if (!r2aMap.has(k)) onlyIn2b += 1;
    }
    const tax1 = sumTax(r1);
    const tax2a = sumTax(r2a);
    const tax2b = sumTax(r2b);
    const booksItc = Number(compStats.inGst.toFixed(2));
    return {
      r1Count: r1.length,
      r2aCount: r2a.length,
      r2bCount: r2b.length,
      match2a2b,
      onlyIn2a,
      onlyIn2b,
      diff2a2b,
      tax1,
      tax2a,
      tax2b,
      booksItc,
      var3bVs2b: Number((booksItc - tax2b).toFixed(2)),
    };
  }, [portalGstr1Json, portalGstr2aJson, portalGstr2bJson, compStats.inGst]);

  async function handleSaveGstPortalUsername() {
    if (!currentEntity || !gstPortalUsername.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/accounting/entities", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: currentEntity.id,
          featureFlags: { gstPortalUsername: gstPortalUsername.trim() },
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof json.error === "string" && json.error ? json.error : "Failed to save GST Portal Username");
      setSavedUsernameNotice(`Username "${gstPortalUsername.trim()}" saved permanently for ${currentEntity.name}.`);
      await onRefresh();
      onStatus(`Saved GST Portal Username (${gstPortalUsername.trim()}) permanently for ${currentEntity.name} ✓`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveNicCreds(e: React.FormEvent) {
    e.preventDefault();
    if (!currentEntity || !nicUsername.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/accounting/entities", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: currentEntity.id,
          ewayUsername: nicUsername.trim(),
          ...(nicPassword.trim() ? { ewayPassword: nicPassword.trim() } : {}),
          ...(nicApiKey.trim() ? { ewayApiKey: nicApiKey.trim() } : {}),
          featureFlags: { ewaySandboxMode: testMode },
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(typeof json.error === "string" && json.error ? json.error : "Failed to save NIC credentials");
      setShowNicModal(false);
      setNicPassword("");
      setNicApiKey("");
      await onRefresh();
      onStatus("Saved encrypted E-Way Bill / E-Invoice API Profile ✓");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleLookupGstin(mode: "local" | "api") {
    const clean = gstinVerifyInput.trim().toUpperCase();
    if (!clean) return;
    setBusy(true);
    onError(null);
    try {
      const res = await fetch(`/api/gst/lookup?gstin=${encodeURIComponent(clean)}&mode=${mode}&tenantId=${encodeURIComponent(tenantId)}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || `GSTIN lookup failed (HTTP ${res.status})`);
      setGstinVerifyResult(json);
    } catch (err) {
      onError(err instanceof Error ? err.message : "GSTIN lookup failed");
    } finally {
      setBusy(false);
    }
  }

  const renderReconTable = (data: ReturnType<typeof buildReconRows>, emptyHint: string) => {
    const visible = data.rows.filter((r) => reconFilter === "ALL" || r.status === reconFilter);
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5 text-[11px]">
            {(
              [
                ["ALL", `All (${data.rows.length})`],
                ["MATCHED", `Exact Match (${data.matched})`],
                ["FORMAT_MATCH", `Potential F8 (${data.formatMatched})`],
                ["MISMATCH", `Value/Tax Diff (${data.mismatched})`],
                ["PORTAL_ONLY", `Portal Only (${data.portalOnly})`],
                ["BOOKS_ONLY", `Books Only (${data.booksOnly})`],
                ["GSTIN_OR_SUSPENDED", `GSTIN/Blocked (${data.blockedOrGstin})`],
              ] as const
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                onClick={() => setReconFilter(k)}
                className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                  reconFilter === k ? "bg-[#4c3cce] text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {lbl}
              </button>
            ))}
          </div>
          <span className="text-[11px] font-mono text-slate-500">
            Portal Invoices Loaded: <strong className="text-[#4c3cce]">{data.portalLoadedCount}</strong>
          </span>
        </div>
        <div className="overflow-x-auto border border-slate-200 rounded-xl">
          <table className="w-full text-xs text-left">
            <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
              <tr>
                <th className="px-3 py-2.5">Invoice / Bill No.</th>
                <th className="px-3 py-2.5">Date</th>
                <th className="px-3 py-2.5">Party &amp; GSTIN</th>
                <th className="px-3 py-2.5 text-right">Books ₹</th>
                <th className="px-3 py-2.5 text-right">Portal ₹</th>
                <th className="px-3 py-2.5 text-right">Diff ₹</th>
                <th className="px-3 py-2.5 text-center">Recon Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visible.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-6 text-center text-slate-400">
                    {emptyHint}
                  </td>
                </tr>
              ) : (
                visible.map((r, i) => (
                  <tr key={`${r.invNo}-${i}`} className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-mono font-bold text-[#4c3cce]">{r.invNo}</td>
                    <td className="px-3 py-2 font-mono text-slate-600">{r.date}</td>
                    <td className="px-3 py-2 font-semibold">
                      {r.party} <span className="font-mono text-[10px] text-slate-500">{r.gstin}</span>
                    </td>
                    <td className="px-3 py-2 text-right font-mono">₹{fmt(r.booksAmt)}</td>
                    <td className="px-3 py-2 text-right font-mono">{r.portalAmt > 0 ? `₹${fmt(r.portalAmt)}` : "—"}</td>
                    <td className="px-3 py-2 text-right font-mono font-bold">{data.portalLoadedCount > 0 ? `₹${fmt(r.diff)}` : "—"}</td>
                    <td className="px-3 py-2 text-center">
                      <span
                        title={r.reason}
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          r.status === "MATCHED"
                            ? "bg-emerald-100 text-emerald-800"
                            : r.status === "FORMAT_MATCH"
                              ? "bg-sky-100 text-sky-800"
                              : r.status === "PORTAL_ONLY"
                                ? "bg-amber-100 text-amber-800"
                                : r.status === "MISMATCH" || r.status === "GSTIN_OR_SUSPENDED"
                                  ? "bg-rose-100 text-rose-800"
                                  : "bg-indigo-50 text-[#4c3cce]"
                        }`}
                      >
                        {r.status === "MATCHED"
                          ? "MATCHED ✓"
                          : r.status === "FORMAT_MATCH"
                            ? "POTENTIAL MATCH (F8)"
                            : r.status === "GSTIN_OR_SUSPENDED"
                              ? "GSTIN / BLOCKED"
                              : r.status === "MISMATCH"
                                ? "VALUE MISMATCH"
                                : r.status === "PORTAL_ONLY"
                                  ? "MISSING IN BOOKS"
                                  : data.portalLoadedCount > 0
                                    ? "NOT IN PORTAL"
                                    : "BOOKS READY"}
                      </span>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {/* Unified Header + gstinapi.in OTP Auth + Period Range Bar */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex flex-wrap items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[#4c3cce]" />
              <span>GST Compliances ({currentEntity?.company_code || "HQ"})</span>
              <a
                href={`/?tab=gst&gstTab=${encodeURIComponent(section)}&entityId=${encodeURIComponent(currentEntity?.id || "ALL")}`}
                target="_blank"
                rel="noopener noreferrer"
                title="Open GST Compliances in a New Browser Tab / Window"
                aria-label="Open GST Compliances in New Tab"
                className="inline-flex items-center gap-1 rounded-md border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-[#4c3cce] hover:bg-indigo-100"
              >
                Open in New Tab ↗
              </a>
            </h2>
            <p className="text-xs text-slate-500">
              Period: <span className="font-mono font-bold text-slate-800">{resolvedRange.from}</span> to{" "}
              <span className="font-mono font-bold text-slate-800">{resolvedRange.to}</span> (GSTR Period{" "}
              <span className="font-mono font-bold text-[#4c3cce]">{retPeriod}</span>) •{" "}
              {loadingPeriodVouchers ? "Loading DB vouchers..." : `${salesVouchers.length} Sales / ${purchaseVouchers.length} Purchases`}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <select
              value={currentEntity?.id || ""}
              onChange={(e) => onSelectEntityId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 font-semibold text-slate-800"
            >
              {entities.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.company_code} — {e.name} ({e.gstin || "No GSTIN"})
                </option>
              ))}
            </select>

            <button
              type="button"
              onClick={() => setTestMode((v) => !v)}
              className={`rounded-lg border px-2.5 py-1.5 font-semibold ${
                testMode
                  ? "border-amber-300 bg-amber-50 text-amber-900"
                  : "border-emerald-200 bg-emerald-50 text-emerald-800"
              }`}
              title="Toggle Live gstinapi.in Portal Calls vs Free Sandbox Test Data"
            >
              {testMode ? "Sandbox Test Mode" : "Live API Key Active ✓"}
            </button>

            <span
              className={`rounded-lg border px-2.5 py-1.5 font-bold ${
                activeGstStatus === "ACTIVE"
                  ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                  : activeGstStatus === "NON-GST"
                    ? "border-slate-300 bg-slate-100 text-slate-700"
                    : "border-rose-300 bg-rose-50 text-rose-800"
              }`}
              title={activeGstStatus === "NON-GST" ? "This entity is not GST registered — pick a GSTIN subsidiary from the dropdown" : "Resolved from Company GST Registration Status History for Period End Date"}
            >
              GST Status: {activeGstStatus === "NON-GST" ? "NON-GST (N/A)" : activeGstStatus}
            </span>
            <button
              type="button"
              onClick={() => {
                setGstPortalUsername(entityFeatures.gstPortalUsername || "");
                setShowOtpModal(true);
              }}
              className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 font-semibold ${
                portalSessionActive
                  ? "border-emerald-300 bg-emerald-600 text-white"
                  : "border-indigo-200 bg-indigo-50 text-[#4c3cce] hover:bg-indigo-100"
              }`}
            >
              <KeyRound className="h-3.5 w-3.5" />
              {portalSessionActive ? "Portal OTP Connected (6h) ✓" : "Connect GST Portal (OTP)"}
            </button>
          </div>
        </div>

        {/* Period Picker Row */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 text-xs">
          <span className="inline-flex items-center gap-1 font-bold text-slate-600">
            <Calendar className="h-3.5 w-3.5 text-[#4c3cce]" /> Period:
          </span>
          {(
            [
              ["ALL_GST", "Since 01-Apr-2017 (All)"],
              ["FY", "By FY"],
              ["QUARTER", "Quarterly"],
              ["MONTH", "Monthly"],
              ["CUSTOM", "From – To Dates"],
            ] as const
          ).map(([id, lbl]) => (
            <button
              key={id}
              type="button"
              onClick={() => setPeriodMode(id)}
              className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                periodMode === id ? "bg-[#4c3cce] text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              {lbl}
            </button>
          ))}
          {(periodMode === "FY" || periodMode === "QUARTER") && (
            <select
              value={selectedFyStart}
              onChange={(e) => setSelectedFyStart(Number(e.target.value))}
              className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 font-mono font-semibold"
            >
              {Array.from({ length: Math.max(10, currentFyStartYr - 2016) }, (_, i) => 2017 + i).map((y) => (
                <option key={y} value={y}>
                  FY {y}-{String(y + 1).slice(2)}
                </option>
              ))}
            </select>
          )}
          {periodMode === "MONTH" && (
            <input type="month" value={selectedMonth} onChange={(e) => setSelectedMonth(e.target.value)} className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 font-mono font-semibold" />
          )}
          {periodMode === "QUARTER" && (
            <select value={selectedQuarter} onChange={(e) => setSelectedQuarter(e.target.value as "Q1" | "Q2" | "Q3" | "Q4")} className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 font-semibold">
              <option value="Q1">Q1 (Apr–Jun)</option>
              <option value="Q2">Q2 (Jul–Sep)</option>
              <option value="Q3">Q3 (Oct–Dec)</option>
              <option value="Q4">Q4 (Jan–Mar)</option>
            </select>
          )}
          {periodMode === "CUSTOM" && (
            <div className="flex items-center gap-1.5">
              <input type="date" value={fromDate} onChange={(e) => setFromDate(e.target.value)} className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-1 font-mono" />
              <span className="text-slate-400">to</span>
              <input type="date" value={toDate} onChange={(e) => setToDate(e.target.value)} className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-1 font-mono" />
            </div>
          )}
        </div>
      </div>

      {/* GST Portal 1-Step OTP Connection Modal (Per Official gstinapi.in Docs) */}
      {showOtpModal && (
        <div role="dialog" aria-modal="true" aria-label="Connect GST Portal via OTP" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" onClick={() => setShowOtpModal(false)}>
          <div onClick={(e) => e.stopPropagation()} className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl space-y-4 text-xs">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Lock className="h-4 w-4 text-[#4c3cce]" />
                  Connect GST Portal via OTP (gstinapi.in)
                </h3>
                <p className="text-slate-500 mt-0.5">
                  Enable <strong>30 days</strong> API Access on <code className="font-mono">services.gst.gov.in</code> first so your GST Portal OTP connection stays valid without throwing an expiry-duration error (Server API Key already active).
                </p>
              </div>
              <button type="button" onClick={() => setShowOtpModal(false)} className="text-slate-400 font-bold">✕</button>
            </div>
            <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-3 text-[11px] text-slate-700 space-y-1">
              <div>1. On <span className="font-mono font-semibold">services.gst.gov.in</span> &gt; View Profile &gt; Manage API Access &gt; Enable API Request = <strong className="text-[#4c3cce]">Yes</strong> &gt; Duration = <strong className="text-rose-700">30 days</strong> (<u>NOT</u> 6 hours!).</div>
              <div className="text-[10px] text-amber-900">Choosing 6 hours causes GSTN error: <em>&ldquo;user expiry Duration is less than or equal to auth token expiry duration&rdquo;</em>.</div>
              <div>2. Company GSTIN: <span className="font-mono font-bold">{currentEntity?.gstin || "Not Set"}</span></div>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block font-semibold text-slate-700 mb-1">GST Portal Username *</label>
                <div className="flex gap-2">
                  <input
                    value={gstPortalUsername}
                    onChange={(e) => setGstPortalUsername(e.target.value)}
                    placeholder="Enter gst.gov.in login username"
                    className="flex-1 rounded-lg border border-slate-300 px-3 py-2 font-mono"
                  />
                  <button
                    type="button"
                    disabled={busy || !gstPortalUsername.trim()}
                    onClick={() => void handleSaveGstPortalUsername()}
                    className="rounded-lg border border-slate-300 px-2.5 py-2 font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap disabled:opacity-50"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    disabled={busy || !gstPortalUsername.trim()}
                    onClick={() => callGsp("gst_connect_request_otp", { gstUsername: gstPortalUsername.trim() })}
                    className="rounded-lg bg-[#4c3cce] px-3 py-2 font-semibold text-white whitespace-nowrap disabled:opacity-50"
                  >
                    Send OTP
                  </button>
                </div>
                {(savedUsernameNotice || entityFeatures.gstPortalUsername) && (
                  <div className="mt-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-[10.5px] font-semibold text-emerald-800">
                    ✓ {savedUsernameNotice || `Saved permanently for ${currentEntity?.name || "this company"}: ${entityFeatures.gstPortalUsername}`}
                  </div>
                )}
              </div>
              {otpRequested && (
                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Enter 6-Digit GST Portal OTP *</label>
                  <div className="flex gap-2">
                    <input
                      value={gstOtpInput}
                      onChange={(e) => setGstOtpInput(e.target.value.replace(/\D/g, "").slice(0, 6))}
                      placeholder="123456"
                      className="flex-1 rounded-lg border border-slate-300 px-3 py-2 font-mono text-center text-sm tracking-widest"
                    />
                    <button
                      type="button"
                      disabled={busy || gstOtpInput.length < 4}
                      onClick={() => callGsp("gst_connect_verify_otp", { otp: gstOtpInput })}
                      className="rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white disabled:opacity-50"
                    >
                      Verify &amp; Connect
                    </button>
                  </div>
                </div>
              )}
            </div>
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 space-y-1.5">
              <div className="text-[10px] font-bold uppercase text-slate-600">
                Period-Wise Import ({retPeriod})
              </div>
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ["gstr1_fetch", "GSTR-1"],
                    ["gstr2a_fetch", "GSTR-2A"],
                    ["gstr2b_fetch", "GSTR-2B"],
                    ["gstr3b_fetch", "GSTR-3B"],
                    ["gst_ledgers_fetch", "Ledgers"],
                  ] as const
                ).map(([act, lbl]) => (
                  <button
                    key={act}
                    type="button"
                    disabled={busy}
                    onClick={() => void callGsp(act)}
                    className="rounded border border-indigo-200 bg-white px-2.5 py-1 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-50 disabled:opacity-50"
                  >
                    Import {lbl}
                  </button>
                ))}
              </div>
            </div>
            <div className="flex justify-between items-center pt-2 border-t border-slate-100">
              <button
                type="button"
                onClick={() => {
                  setTestMode(true);
                  setShowOtpModal(false);
                  onStatus("Switched to Sandbox Test Mode (Free API Schema Testing) ✓");
                }}
                className="text-[#4c3cce] font-semibold hover:underline"
              >
                Use Sandbox Test Mode Instead
              </button>
              <button type="button" onClick={() => setShowOtpModal(false)} className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold text-slate-600">
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {/* NIC E-Way Bill / E-Invoice IRP Credentials Modal */}
      {showNicModal && (
        <div role="dialog" aria-modal="true" aria-label="E-Way Bill API Profile" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4" onClick={() => setShowNicModal(false)}>
          <form onSubmit={handleSaveNicCreds} onClick={(e) => e.stopPropagation()} className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl space-y-3 text-xs">
            <h3 className="text-sm font-bold text-slate-900">E-Way Bill / E-Invoice API Profile (Encrypted)</h3>
            <p className="text-slate-500">Saved per entity with AES-256-GCM encryption on server. Create API User on ewaybillgst.gov.in / einvoice1.gst.gov.in under your GSP.</p>
            <input required value={nicUsername} onChange={(e) => setNicUsername(e.target.value)} placeholder="E-Way Bill API Username / ID" className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
            <input type="password" value={nicPassword} onChange={(e) => setNicPassword(e.target.value)} placeholder={currentEntity?.eway_password_enc ? "API Password (Saved — leave blank to keep)" : "E-Way Bill API Password"} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
            <input type="password" value={nicApiKey} onChange={(e) => setNicApiKey(e.target.value)} placeholder={currentEntity?.eway_api_key_enc ? "GSP / API Key (Saved — leave blank to keep)" : "GSP / Client API Key (Optional)"} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
            <label className="flex items-center gap-2 text-[11px] font-semibold text-slate-700 cursor-pointer">
              <input type="checkbox" checked={testMode} onChange={(e) => setTestMode(e.target.checked)} className="accent-[#4c3cce]" />
              Sandbox Test Mode (Uncheck for Live NIC Portal)
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowNicModal(false)} className="rounded-lg border border-slate-300 px-3 py-1.5 font-semibold">Cancel</button>
              <button type="submit" disabled={busy} className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white">Save Encrypted Profile</button>
            </div>
          </form>
        </div>
      )}

      {/* ==================== 1. COMPUTATION (GSTR-3B WORKING + RULE 88A + ITC BIFURCATION) ==================== */}
      {section === "computation" && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                GST Computation (Formatted GSTR-3B Working &amp; Rule 88A Offset) — {retPeriod}
              </h3>
              <p className="text-xs text-slate-500">
                Executive GSTR-3B Liability Working: Outward Tax (3.1) − Categorized Input Credit (Goods / Service / Capital Goods) = Net Cash PMT-06.
              </p>
            </div>
            <button
              type="button"
              onClick={() =>
                downloadJsonFile(`GST_COMPUTATION_3B_${currentEntity?.gstin || "CO"}_${retPeriod}.json`, {
                  retPeriod,
                  table31_outward: { taxable: compStats.outTaxable, igst: compStats.outIgst, cgst: compStats.outCgst, sgst: compStats.outSgst },
                  table4_itc: {
                    goodsInputs: compStats.itcGoods,
                    inputServices: compStats.itcServices,
                    capitalGoods: compStats.itcCapitalGoods,
                    blockedSuspended: compStats.itcBlockedSuspended,
                  },
                  rule88aCashPayable: { igst: compStats.cashIgst, cgst: compStats.cashCgst, sgst: compStats.cashSgst },
                })
              }
              className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 text-xs font-semibold text-white"
            >
              <Download className="h-3.5 w-3.5" /> Export Computation Sheet
            </button>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
            <div className="rounded-xl border border-rose-200 bg-rose-50/60 p-3.5">
              <div className="text-[10px] font-bold text-rose-700 uppercase">GSTR-3B Table 3.1 Output</div>
              <div className="text-lg font-extrabold font-mono text-slate-900 mt-1">₹{fmt(compStats.outGst)}</div>
              <div className="text-[10px] text-slate-600">
                Taxable ₹{fmt(compStats.outTaxable)} • 3.1(b) Exports: ₹{fmt(compStats.outZeroRatedTaxable)}
              </div>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-3.5">
              <div className="text-[10px] font-bold text-emerald-700 uppercase">Eligible ITC (4A)</div>
              <div className="text-lg font-extrabold font-mono text-emerald-800 mt-1">
                ₹{fmt(compStats.itcGoods + compStats.itcServices + compStats.itcCapitalGoods)}
              </div>
              <div className="text-[10px] text-slate-600">
                4(A)(1) IMPG BOE ({compStats.impgCount}): ₹{fmt(compStats.inImpgIgst)} • OTH G: ₹{fmt(compStats.itcGoods)}
              </div>
            </div>
            <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3.5">
              <div className="text-[10px] font-bold text-amber-800 uppercase">Blocked / Suspended</div>
              <div className="text-lg font-extrabold font-mono text-amber-900 mt-1">₹{fmt(compStats.itcBlockedSuspended)}</div>
              <div className="text-[10px] text-slate-600">Status: {activeGstStatus}</div>
            </div>
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5">
              <div className="text-[10px] font-bold text-[#4c3cce] uppercase">{compStats.netPayable >= 0 ? "Net Cash Payable" : "Excess Credit Balance"}</div>
              <div className="text-lg font-extrabold font-mono text-[#4c3cce] mt-1">₹{fmt(Math.abs(compStats.netPayable))}</div>
              <div className="text-[10px] text-slate-600">Rule 88A Cross-Utilized</div>
            </div>
          </div>
          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                <tr>
                  <th className="px-4 py-2.5">Head</th>
                  <th className="px-4 py-2.5 text-right">Output ₹</th>
                  <th className="px-4 py-2.5 text-right">Input Credit ₹</th>
                  <th className="px-4 py-2.5 text-right">Cash After Rule 88A ₹</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono">
                <tr><td className="px-4 py-2.5 font-sans font-semibold">IGST</td><td className="px-4 py-2.5 text-right">₹{fmt(compStats.outIgst)}</td><td className="px-4 py-2.5 text-right text-emerald-700">₹{fmt(compStats.inIgst)}</td><td className="px-4 py-2.5 text-right font-bold text-[#4c3cce]">₹{fmt(compStats.cashIgst)}</td></tr>
                <tr><td className="px-4 py-2.5 font-sans font-semibold">CGST</td><td className="px-4 py-2.5 text-right">₹{fmt(compStats.outCgst)}</td><td className="px-4 py-2.5 text-right text-emerald-700">₹{fmt(compStats.inCgst)}</td><td className="px-4 py-2.5 text-right font-bold text-[#4c3cce]">₹{fmt(compStats.cashCgst)}</td></tr>
                <tr><td className="px-4 py-2.5 font-sans font-semibold">SGST</td><td className="px-4 py-2.5 text-right">₹{fmt(compStats.outSgst)}</td><td className="px-4 py-2.5 text-right text-emerald-700">₹{fmt(compStats.inSgst)}</td><td className="px-4 py-2.5 text-right font-bold text-[#4c3cce]">₹{fmt(compStats.cashSgst)}</td></tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== 2. GST RETURN FILING (CYCLE-AWARE: MONTHLY / QUARTERLY / COMPOSITION / ANNUAL) ==================== */}
      {section === "returns" && (() => {
        const availableTabs: Array<{ id: ReturnSubTab; lbl: string }> =
          filingCycle === "MONTHLY"
            ? [
                { id: "gstr1", lbl: "GSTR-1 (Sales)" },
                { id: "gstr1a", lbl: "GSTR-1A (Amendments)" },
                { id: "gstr2", lbl: "GSTR-2A / 2B (Inward)" },
                { id: "ims", lbl: "IMS Actions" },
                { id: "gstr3b", lbl: "GSTR-3B (Tax & Sim)" },
                { id: "gstr9", lbl: "GSTR-9 Annual" },
                { id: "gstr9c", lbl: "GSTR-9C Recon" },
                { id: "return_file", lbl: "Save & File API" },
                { id: "other_returns", lbl: "All Profile Returns" },
              ]
            : filingCycle === "QUARTERLY"
              ? [
                  { id: "iff", lbl: "IFF (M1/M2 B2B)" },
                  { id: "gstr1", lbl: "GSTR-1 (Quarterly)" },
                  { id: "gstr1a", lbl: "GSTR-1A (Amendments)" },
                  { id: "gstr2", lbl: "GSTR-2B (QRMP ITC)" },
                  { id: "ims", lbl: "IMS Actions" },
                  { id: "gstr3b", lbl: "PMT-06 / 3B (Sim)" },
                  { id: "gstr9", lbl: "GSTR-9 Annual" },
                  { id: "gstr9c", lbl: "GSTR-9C Recon" },
                  { id: "return_file", lbl: "Save & File API" },
                  { id: "other_returns", lbl: "All Profile Returns" },
                ]
              : filingCycle === "COMPOSITION"
                ? [{ id: "other_returns", lbl: "CMP-08 / GSTR-4 / All Returns" }]
                : [
                    { id: "gstr9", lbl: "GSTR-9 Annual Return" },
                    { id: "gstr9c", lbl: "GSTR-9C Audit Recon" },
                    { id: "other_returns", lbl: "All Profile Returns" },
                  ];

        const activeReturnTab = availableTabs.some((t) => t.id === returnTab)
          ? returnTab
          : availableTabs[0].id;

        return (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 shadow-sm text-xs">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-bold text-slate-600 mr-1">Filing Frequency:</span>
              {(
                [
                  ["MONTHLY", "Monthly Regular"],
                  ["QUARTERLY", "Quarterly (QRMP / IFF)"],
                  ["COMPOSITION", "Composition (CMP-08/4)"],
                  ["ANNUAL", "Annual (9 / 9C)"],
                ] as const
              ).map(([cid, clbl]) => (
                <button
                  key={cid}
                  type="button"
                  onClick={() => {
                    setFilingCycleOverride(cid);
                    setTaxpayerProfile(cid === "QUARTERLY" ? "QRMP" : cid === "COMPOSITION" ? "COMPOSITION" : "REGULAR");
                  }}
                  className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                    filingCycle === cid ? "bg-[#4c3cce] text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {clbl}
                </button>
              ))}
            </div>
            <span className="text-[11px] font-semibold text-emerald-700 bg-emerald-50 border border-emerald-200 rounded-full px-2.5 py-0.5">
              Period Profile Auto-Detected: {autoFilingFreq}
            </span>
          </div>

          <div className="flex flex-wrap gap-2 bg-slate-100 p-1.5 rounded-xl border border-slate-200 w-fit text-xs">
            {availableTabs.map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setReturnTab(t.id)}
                className={`rounded-lg px-3.5 py-1.5 font-semibold transition ${activeReturnTab === t.id ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600"}`}
              >
                {t.lbl}
              </button>
            ))}
          </div>

          {(activeReturnTab === "gstr1" || activeReturnTab === "iff" || activeReturnTab === "gstr1a") && (
            <GstGstr1FilingWorkbench
              mode={activeReturnTab === "gstr1a" ? "GSTR1A" : activeReturnTab === "iff" ? "IFF" : "GSTR1"}
              gstin={currentEntity?.gstin || ""}
              retPeriod={retPeriod}
              periodLabel={`${resolvedRange.from} → ${resolvedRange.to}`}
              allPeriodVouchers={allEntityPeriodVouchers}
              salesVouchers={salesVouchers}
              amendmentVouchers={amendmentVouchers}
              hsnSummary={compStats.hsnSummary}
              iffMode={iffMode}
              onToggleIffMode={setIffMode}
              jsonPayload={cleanBooksGstr1Json as Record<string, unknown>}
              busy={busy}
              onDownloadJson={downloadJsonFile}
              onCallGsp={callGsp}
              onOpenInStudio={onOpenInStudio ? (voucherId) => onOpenInStudio(voucherId, null) : undefined}
            />
          )}

          {activeReturnTab === "gstr2" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">GSTR-2A / 2B Inward ITC Register ({retPeriod})</h3>
                  <p className="text-slate-500">{purchaseVouchers.length} Purchase Bills • Eligible ITC ₹{fmt(compStats.itcGoods + compStats.itcServices + compStats.itcCapitalGoods)}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={busy} onClick={() => callGsp("gstr2a_fetch", { table: "b2b" })} className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce]">
                    Fetch GSTR-2A (API)
                  </button>
                  <button type="button" disabled={busy} onClick={() => callGsp("gstr2b_fetch")} className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white">
                    Fetch GSTR-2B (API)
                  </button>
                </div>
              </div>
              {renderReconTable(r2bRecon, "No purchase bills recorded in this period.")}
            </div>
          )}

          {activeReturnTab === "ims" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">GSTN Invoice Management System (IMS) Actions ({retPeriod})</h3>
                  <p className="text-slate-500">Accept, Reject, or Keep Pending supplier inward invoices before GSTR-2B generation.</p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    downloadJsonFile(`IMS_ACTIONS_${currentEntity?.gstin || "CO"}_${retPeriod}.json`, {
                      gstin: currentEntity?.gstin,
                      ret_period: retPeriod,
                      decisions: purchaseVouchers.map((v) => ({
                        invNo: v.supplier_invoice_no || v.voucher_number,
                        supplierGstin: v.party_gstin,
                        action: imsDecisions[v.id] || "ACCEPT",
                        itc: Number(v.gst_amount || 0),
                      })),
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white"
                >
                  <Download className="h-3.5 w-3.5" /> Export IMS Payload JSON
                </button>
              </div>
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                    <tr>
                      <th className="px-3 py-2">Supplier Bill #</th>
                      <th className="px-3 py-2">Supplier &amp; GSTIN</th>
                      <th className="px-3 py-2 text-right">Taxable ₹</th>
                      <th className="px-3 py-2 text-right">ITC ₹</th>
                      <th className="px-3 py-2 text-center">IMS Decision</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {purchaseVouchers.length === 0 ? (
                      <tr><td colSpan={5} className="px-4 py-5 text-center text-slate-400">No supplier invoices in this period.</td></tr>
                    ) : (
                      purchaseVouchers.map((v) => {
                        const dec = imsDecisions[v.id] || "ACCEPT";
                        return (
                          <tr key={v.id}>
                            <td className="px-3 py-2 font-mono font-bold text-[#4c3cce]">{v.supplier_invoice_no || v.voucher_number}</td>
                            <td className="px-3 py-2">{v.party_name} <span className="font-mono text-[10px] text-slate-500">{v.party_gstin}</span></td>
                            <td className="px-3 py-2 text-right font-mono">₹{fmt(Number(v.taxable_amount || 0))}</td>
                            <td className="px-3 py-2 text-right font-mono font-bold text-emerald-700">₹{fmt(Number(v.gst_amount || 0))}</td>
                            <td className="px-3 py-2 text-center space-x-1">
                              {(["ACCEPT", "PENDING", "REJECT"] as const).map((opt) => (
                                <button
                                  key={opt}
                                  type="button"
                                  onClick={() => setImsDecisions((prev) => ({ ...prev, [v.id]: opt }))}
                                  className={`rounded px-2 py-0.5 text-[10px] font-bold border ${
                                    dec === opt
                                      ? opt === "ACCEPT"
                                        ? "bg-emerald-600 text-white border-emerald-600"
                                        : opt === "REJECT"
                                          ? "bg-rose-600 text-white border-rose-600"
                                          : "bg-amber-500 text-white border-amber-500"
                                      : "bg-white text-slate-600 border-slate-200"
                                  }`}
                                >
                                  {opt}
                                </button>
                              ))}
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

          {activeReturnTab === "gstr3b" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    {filingCycle === "QUARTERLY" ? "GSTR-3B (Quarterly) / PMT-06 Challan Summary" : "GSTR-3B Monthly Summary"} ({retPeriod})
                  </h3>
                  <p className="text-slate-500">Table 3.1 Output Liability vs Table 4 Eligible ITC (Goods / Service / Capital)</p>
                </div>
                <div className="flex gap-2">
                  <button type="button" onClick={() => downloadJsonFile(`GSTR3B_${currentEntity?.gstin || "CO"}_${retPeriod}.json`, { gstin: currentEntity?.gstin, ret_period: retPeriod, sup_details: { osup_det: { txval: compStats.outTaxable, gst: compStats.outGst } }, itc_elg: { itc_goods: compStats.itcGoods, itc_services: compStats.itcServices, itc_capital_goods: compStats.itcCapitalGoods, itc_net: compStats.itcGoods + compStats.itcServices + compStats.itcCapitalGoods } })} className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white">
                    <Download className="h-3.5 w-3.5" /> Download 3B JSON
                  </button>
                  <button type="button" disabled={busy} onClick={() => callGsp("gstr3b_save", { payload: { outGst: compStats.outGst, inGst: compStats.itcGoods + compStats.itcServices + compStats.itcCapitalGoods } })} className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 font-semibold text-emerald-800">
                    Save 3B via API
                  </button>
                </div>
              </div>
              <table className="w-full text-xs text-left border border-slate-200 rounded-xl overflow-hidden">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                  <tr><th className="px-3 py-2.5">Table</th><th className="px-3 py-2.5 text-right">Taxable ₹</th><th className="px-3 py-2.5 text-right">Tax / ITC ₹</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr><td className="px-3 py-2.5 font-semibold">3.1(a) Outward Taxable Supplies</td><td className="px-3 py-2.5 text-right font-mono">₹{fmt(compStats.outTaxable)}</td><td className="px-3 py-2.5 text-right font-mono font-bold text-rose-700">₹{fmt(compStats.outGst)}</td></tr>
                  <tr><td className="px-3 py-2.5 font-semibold">4(A) Eligible Input Tax Credit (Goods + Service + Capital)</td><td className="px-3 py-2.5 text-right font-mono">₹{fmt(compStats.inTaxable)}</td><td className="px-3 py-2.5 text-right font-mono font-bold text-emerald-700">₹{fmt(compStats.itcGoods + compStats.itcServices + compStats.itcCapitalGoods)}</td></tr>
                  {compStats.itcBlockedSuspended > 0 && (
                    <tr className="bg-rose-50"><td className="px-3 py-2 font-semibold text-rose-700">4(D) Blocked / Suspended-Period Ineligible ITC</td><td className="px-3 py-2 text-right">—</td><td className="px-3 py-2 text-right font-mono font-bold text-rose-700">₹{fmt(compStats.itcBlockedSuspended)}</td></tr>
                  )}
                  <tr className="bg-indigo-50/70"><td className="px-3 py-2.5 font-bold text-[#4c3cce]">Net Payable / Excess ITC</td><td className="px-3 py-2.5 text-right">—</td><td className="px-3 py-2.5 text-right font-mono font-extrabold text-[#4c3cce]">₹{fmt(Math.abs(compStats.netPayable))}</td></tr>
                </tbody>
              </table>
            </div>
          )}

          {activeReturnTab === "return_file" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="font-bold text-slate-900 text-sm">GSTR-1 Save &amp; File (gstinapi.in)</div>
                <div className="text-slate-600">{salesVouchers.length} Invoices • ₹{fmt(compStats.outTaxable)}</div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => setReturnTab("gstr1")} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700">Audit Missing Bills</button>
                  <button type="button" disabled={busy} onClick={() => callGsp("gstr1_save", { payload: cleanBooksGstr1Json })} className="rounded-lg border border-indigo-200 bg-white px-3 py-1.5 font-semibold text-[#4c3cce]">1. Save GSTR-1</button>
                  <button type="button" disabled={busy} onClick={() => { if (window.confirm(`File GSTR-1 for ${retPeriod} via EVC OTP?`)) void callGsp("gstr1_file", { payload: cleanBooksGstr1Json }); }} className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white">2. File via EVC OTP</button>
                </div>
              </div>
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-4 space-y-3">
                <div className="font-bold text-slate-900 text-sm">GSTR-1A Amendments Save &amp; File</div>
                <div className="text-slate-600">{amendmentVouchers.length} CN/DN/1A Amendments</div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => setReturnTab("gstr1a")} className="rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 font-semibold text-[#4c3cce]">Open 1A Workbench</button>
                  <button type="button" disabled={busy} onClick={() => callGsp("gstr1a_save", { payload: cleanBooksGstr1Json })} className="rounded-lg border border-emerald-300 bg-white px-3 py-1.5 font-semibold text-emerald-800">1. Save 1A</button>
                  <button type="button" disabled={busy} onClick={() => { if (window.confirm(`File GSTR-1A for ${retPeriod}?`)) void callGsp("gstr1a_file", { summary: cleanBooksGstr1Json }); }} className="rounded-lg bg-indigo-700 px-3 py-1.5 font-semibold text-white">2. File 1A</button>
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
                <div className="font-bold text-slate-900 text-sm">GSTR-3B Save, Offset &amp; File (gstinapi.in)</div>
                <div className="text-slate-600">Net Tax: ₹{fmt(Math.max(0, compStats.netPayable))}</div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={busy} onClick={() => callGsp("gstr3b_save", { payload: { outGst: compStats.outGst, inGst: compStats.itcGoods + compStats.itcServices + compStats.itcCapitalGoods } })} className="rounded-lg border border-indigo-200 bg-white px-3 py-1.5 font-semibold text-[#4c3cce]">1. Save 3B</button>
                  <button type="button" disabled={busy} onClick={() => callGsp("gstr3b_offset")} className="rounded-lg border border-emerald-300 bg-white px-3 py-1.5 font-semibold text-emerald-700">2. Offset ITC/Cash</button>
                  <button type="button" disabled={busy} onClick={() => callGsp("gstr3b_evc_otp")} className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 font-semibold text-amber-800">3. EVC OTP</button>
                  <button type="button" disabled={busy} onClick={() => { if (window.confirm(`File GSTR-3B for ${retPeriod}? This submits a statutory return.`)) void callGsp("gstr3b_file"); }} className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white">4. File 3B</button>
                </div>
              </div>
            </div>
          )}

          {activeReturnTab === "gstr9" && (() => {
            const ann = buildGstr9And9c({ vouchers: entityVouchers });
            const g9 = ann.gstr9;
            return (
              <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">GSTR-9 Annual Return (Tables 4–8) — {resolvedRange.from} to {resolvedRange.to}</h3>
                    <p className="text-[11px] text-slate-500">
                      Aggregate Turnover: <strong>₹{fmt(g9.annualTurnover)}</strong> •{" "}
                      <span className={g9.mandatory ? "font-bold text-rose-700" : "font-bold text-emerald-700"}>
                        {g9.mandatory ? "Mandatory (> ₹2 Cr)" : "Optional (≤ ₹2 Cr turnover exemption)"}
                      </span>{" "}
                      • Due: 31st Dec after FY
                    </p>
                  </div>
                  <button type="button" onClick={() => downloadJsonFile(`GSTR9_${retPeriod}.json`, g9)} className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white">
                    <Download className="h-3.5 w-3.5" /> Export GSTR-9 JSON
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <div className="rounded-xl border border-slate-200 p-3 space-y-1.5">
                    <div className="font-bold text-slate-800 border-b pb-1">Table 4 — Outward &amp; Inward Tax Payable (Click row to drill)</div>
                    <button type="button" onClick={() => setDrillTarget({ sourceReport: "GSTR-9 Table 4A", title: "B2C Outward Sales", mode: "VOUCHER_TYPE", voucherType: "SALES", fromDate: resolvedRange.from, toDate: resolvedRange.to, entityIds: currentEntity ? [currentEntity.id] : [] })} className="w-full flex justify-between rounded px-1 py-0.5 hover:bg-indigo-50 cursor-pointer text-left"><span className="underline decoration-indigo-300 underline-offset-2">4A B2C Supplies</span><span className="font-mono">₹{fmt(g9.table4.b2cTaxable)}</span></button>
                    <button type="button" onClick={() => setDrillTarget({ sourceReport: "GSTR-9 Table 4B", title: "B2B Outward Sales", mode: "VOUCHER_TYPE", voucherType: "SALES", fromDate: resolvedRange.from, toDate: resolvedRange.to, entityIds: currentEntity ? [currentEntity.id] : [] })} className="w-full flex justify-between rounded px-1 py-0.5 hover:bg-indigo-50 cursor-pointer text-left"><span className="underline decoration-indigo-300 underline-offset-2">4B B2B Supplies</span><span className="font-mono">₹{fmt(g9.table4.b2bTaxable)}</span></button>
                    <button type="button" onClick={() => setDrillTarget({ sourceReport: "GSTR-9 Table 4G", title: "RCM Inward Supplies", mode: "VOUCHER_TYPE", voucherType: "PURCHASE", fromDate: resolvedRange.from, toDate: resolvedRange.to, entityIds: currentEntity ? [currentEntity.id] : [] })} className="w-full flex justify-between rounded px-1 py-0.5 hover:bg-indigo-50 cursor-pointer text-left"><span className="underline decoration-indigo-300 underline-offset-2">4G RCM Inward Supplies</span><span className="font-mono">₹{fmt(g9.table4.rcmTaxable)}</span></button>
                    <button type="button" onClick={() => setDrillTarget({ sourceReport: "GSTR-9 Table 4I", title: "Credit Notes (Sales Return / Value Adj)", mode: "VOUCHER_TYPE", voucherType: "CREDIT_NOTE", fromDate: resolvedRange.from, toDate: resolvedRange.to, entityIds: currentEntity ? [currentEntity.id] : [] })} className="w-full flex justify-between rounded px-1 py-0.5 hover:bg-rose-50 text-rose-700 cursor-pointer text-left"><span className="underline decoration-rose-300 underline-offset-2">4I Credit Notes (Less)</span><span className="font-mono">-₹{fmt(g9.table4.creditNotesTaxable)}</span></button>
                    <button type="button" onClick={() => setDrillTarget({ sourceReport: "GSTR-9 Table 4N", title: "Output Liability Ledgers", mode: "GROUP", groupName: "Duties & Taxes", fromDate: resolvedRange.from, toDate: resolvedRange.to, entityIds: currentEntity ? [currentEntity.id] : [] })} className="w-full flex justify-between font-bold border-t pt-1 hover:bg-indigo-50 rounded px-1 cursor-pointer text-left"><span className="underline decoration-indigo-300 underline-offset-2">4N Total Taxable / GST</span><span className="font-mono text-[#4c3cce]">₹{fmt(g9.table4.totalTaxable)} / ₹{fmt(g9.table4.totalGst)}</span></button>
                    <div className="text-[10px] font-mono text-slate-500">CGST ₹{fmt(g9.table4.cgst)} • SGST ₹{fmt(g9.table4.sgst)} • IGST ₹{fmt(g9.table4.igst)}</div>
                  </div>
                  <div className="rounded-xl border border-slate-200 p-3 space-y-1.5">
                    <div className="font-bold text-slate-800 border-b pb-1">Tables 5–8 — Exempt, ITC Availed &amp; 2B Match (Click row to drill)</div>
                    <button type="button" onClick={() => setDrillTarget({ sourceReport: "GSTR-9 Table 5", title: "Exempt / Nil / Non-GST Sales", mode: "VOUCHER_TYPE", voucherType: "SALES", fromDate: resolvedRange.from, toDate: resolvedRange.to, entityIds: currentEntity ? [currentEntity.id] : [] })} className="w-full flex justify-between rounded px-1 py-0.5 hover:bg-indigo-50 cursor-pointer text-left"><span className="underline decoration-indigo-300 underline-offset-2">Table 5 — Exempt / Nil / Non-GST</span><span className="font-mono">₹{fmt(g9.table5.exemptNilNonGstTaxable)}</span></button>
                    <button type="button" onClick={() => setDrillTarget({ sourceReport: "GSTR-9 Table 6B", title: "Regular ITC (Purchases)", mode: "VOUCHER_TYPE", voucherType: "PURCHASE", fromDate: resolvedRange.from, toDate: resolvedRange.to, entityIds: currentEntity ? [currentEntity.id] : [] })} className="w-full flex justify-between rounded px-1 py-0.5 hover:bg-emerald-50 cursor-pointer text-left"><span className="underline decoration-emerald-300 underline-offset-2">Table 6B — Regular ITC Availed</span><span className="font-mono">₹{fmt(g9.table6.regularItc)}</span></button>
                    <button type="button" onClick={() => setDrillTarget({ sourceReport: "GSTR-9 Table 6E", title: "Import (IMPG) IGST ITC", mode: "GST_MATRIX", voucherType: "PURCHASE", supplyGeo: "Import (IMPG)", fromDate: resolvedRange.from, toDate: resolvedRange.to, entityIds: currentEntity ? [currentEntity.id] : [] })} className="w-full flex justify-between rounded px-1 py-0.5 hover:bg-emerald-50 cursor-pointer text-left"><span className="underline decoration-emerald-300 underline-offset-2">Table 6E — Import (IMPG) IGST</span><span className="font-mono">₹{fmt(g9.table6.importImpgIgst)}</span></button>
                    <button type="button" onClick={() => setDrillTarget({ sourceReport: "GSTR-9 Table 7A", title: "Rule 37 (180d) Creditors", mode: "GROUP", groupName: "Sundry Creditors", fromDate: resolvedRange.from, toDate: resolvedRange.to, entityIds: currentEntity ? [currentEntity.id] : [] })} className="w-full flex justify-between rounded px-1 py-0.5 hover:bg-amber-50 text-amber-700 cursor-pointer text-left"><span className="underline decoration-amber-300 underline-offset-2">Table 7A — Rule 37 (180d) Reversal</span><span className="font-mono">₹{fmt(g9.table7.rule37Reversal180d)}</span></button>
                    <button type="button" onClick={() => setDrillTarget({ sourceReport: "GSTR-9 Table 8A", title: "2B / Credit Ledger Drill-Down", mode: "VOUCHER_TYPE", voucherType: "PURCHASE", fromDate: resolvedRange.from, toDate: resolvedRange.to, entityIds: currentEntity ? [currentEntity.id] : [] })} className="w-full flex justify-between font-bold border-t pt-1 hover:bg-emerald-50 rounded px-1 cursor-pointer text-left"><span className="underline decoration-emerald-300 underline-offset-2">Table 8A (2B Matched) vs Books</span><span className={`font-mono ${Math.abs(g9.table8.diff2bVsBooks) < 1 ? "text-emerald-700" : "text-rose-700"}`}>₹{fmt(g9.table8.itcPer2bMatched)} (Δ ₹{fmt(g9.table8.diff2bVsBooks)})</span></button>
                  </div>
                </div>
              </div>
            );
          })()}

          {activeReturnTab === "gstr9c" && (() => {
            const ann = buildGstr9And9c({ vouchers: entityVouchers });
            const c = ann.gstr9c;
            const sim3b = simulateGstr3bSetOffAndAlerts({
              outIgst: ann.gstr9.table4.igst,
              outCgst: ann.gstr9.table4.cgst,
              outSgst: ann.gstr9.table4.sgst,
              rcmGst: ann.gstr9c.part3TaxPaidRecon.rcmPayable,
              inIgst: compStats.inIgst,
              inCgst: compStats.inCgst,
              inSgst: compStats.inSgst,
            });
            return (
              <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">GSTR-9C Self-Certified Reconciliation Statement (Parts II–V)</h3>
                    <p className="text-[11px] text-slate-500">
                      <span className={c.mandatory ? "font-bold text-rose-700" : "font-bold text-emerald-700"}>
                        {c.mandatory ? "Mandatory (> ₹5 Cr Turnover — Sec 44 / Rule 80(3))" : "Exempt / Optional (≤ ₹5 Cr Turnover)"}
                      </span>{" "}
                      • Due: 31st Dec after FY
                    </p>
                  </div>
                  <button type="button" onClick={() => downloadJsonFile(`GSTR9C_${retPeriod}.json`, { gstr9c: c, rule88aSimulation: sim3b })} className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white">
                    <Download className="h-3.5 w-3.5" /> Export GSTR-9C JSON
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  <button type="button" onClick={() => setDrillTarget({ sourceReport: "GSTR-9C Part II", title: "Sales / Turnover Recon", mode: "VOUCHER_TYPE", voucherType: "SALES", fromDate: resolvedRange.from, toDate: resolvedRange.to, entityIds: currentEntity ? [currentEntity.id] : [] })} className="rounded-xl border border-slate-200 bg-slate-50 hover:border-[#4c3cce] p-3 space-y-1 text-left cursor-pointer">
                    <div className="font-bold text-slate-800 underline decoration-indigo-300 underline-offset-2">Part II — Turnover Recon ↗</div>
                    <div className="flex justify-between"><span>Audited P&amp;L</span><span className="font-mono">₹{fmt(c.part2TurnoverRecon.auditedFinancialsTurnover)}</span></div>
                    <div className="flex justify-between"><span>GSTR-9 Turnover</span><span className="font-mono">₹{fmt(c.part2TurnoverRecon.gstr9Turnover)}</span></div>
                    <div className={`font-bold font-mono pt-1 border-t ${c.part2TurnoverRecon.reconciled ? "text-emerald-700" : "text-rose-700"}`}>
                      {c.part2TurnoverRecon.reconciled ? "Reconciled ✓" : `Diff: ₹${fmt(c.part2TurnoverRecon.unreconciledDiff)}`}
                    </div>
                  </button>
                  <button type="button" onClick={() => setDrillTarget({ sourceReport: "GSTR-9C Part III", title: "Duties & Taxes Payable / Paid", mode: "GROUP", groupName: "Duties & Taxes", fromDate: resolvedRange.from, toDate: resolvedRange.to, entityIds: currentEntity ? [currentEntity.id] : [] })} className="rounded-xl border border-slate-200 bg-slate-50 hover:border-[#4c3cce] p-3 space-y-1 text-left cursor-pointer">
                    <div className="font-bold text-slate-800 underline decoration-indigo-300 underline-offset-2">Part III — Tax Paid &amp; Rule 88A Sim ↗</div>
                    <div className="flex justify-between"><span>Tax Payable (9)</span><span className="font-mono">₹{fmt(c.part3TaxPaidRecon.payablePerGstr9)}</span></div>
                    <div className="flex justify-between"><span>Sim Cash Payable</span><span className="font-mono text-amber-700">₹{fmt(sim3b.totalCashPayable)}</span></div>
                    <div className="flex justify-between"><span>Sim Closing ITC</span><span className="font-mono text-emerald-700">₹{fmt(sim3b.totalClosingItc)}</span></div>
                  </button>
                  <button type="button" onClick={() => setDrillTarget({ sourceReport: "GSTR-9C Part IV", title: "ITC per Audited Books (Purchases)", mode: "VOUCHER_TYPE", voucherType: "PURCHASE", fromDate: resolvedRange.from, toDate: resolvedRange.to, entityIds: currentEntity ? [currentEntity.id] : [] })} className="rounded-xl border border-slate-200 bg-slate-50 hover:border-[#4c3cce] p-3 space-y-1 text-left cursor-pointer">
                    <div className="font-bold text-slate-800 underline decoration-indigo-300 underline-offset-2">Part IV &amp; V — ITC &amp; DRC-03 ↗</div>
                    <div className="flex justify-between"><span>ITC per Books</span><span className="font-mono">₹{fmt(c.part4ItcRecon.itcPerAuditedBooks)}</span></div>
                    <div className="flex justify-between"><span>ITC per GSTR-9</span><span className="font-mono">₹{fmt(c.part4ItcRecon.itcPerGstr9Table7)}</span></div>
                    <div className={`font-bold font-mono pt-1 border-t ${c.part5RecommendedDrc03 > 0 ? "text-amber-700" : "text-emerald-700"}`}>
                      DRC-03 Suggested: ₹{fmt(c.part5RecommendedDrc03)}
                    </div>
                  </button>
                </div>
                <div className="space-y-1">
                  {sim3b.alerts.map((al, i) => (
                    <div key={i} className={`rounded-lg border px-3 py-1.5 text-[11px] font-semibold ${al.severity === "CRITICAL" ? "border-rose-300 bg-rose-50 text-rose-800" : al.severity === "WARNING" ? "border-amber-300 bg-amber-50 text-amber-900" : "border-emerald-300 bg-emerald-50 text-emerald-800"}`}>
                      {al.message}
                    </div>
                  ))}
                </div>
              </div>
            );
          })()}

          {activeReturnTab === "other_returns" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    All GST Returns by Company Profile ({ALL_GST_RETURNS_CATALOG.filter((r) => r.applicableProfiles.includes(taxpayerProfile)).length} applicable of {ALL_GST_RETURNS_CATALOG.length} statutory forms)
                  </h3>
                  <p className="text-[11px] text-slate-500">Dynamically filtered for your company&apos;s GST taxpayer registration profile — due dates, sections, and live JSON export.</p>
                </div>
                <select value={taxpayerProfile} onChange={(e) => setTaxpayerProfile(e.target.value as GstTaxpayerProfileType)} className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 font-semibold">
                  <option value="REGULAR">Regular Taxpayer (GSTR-1/2B/3B/9/9C/ITC-04)</option>
                  <option value="QRMP">QRMP (IFF / PMT-06 / 1 / 3B / 9 / 9C)</option>
                  <option value="COMPOSITION">Composition (CMP-08 / GSTR-4 / 9A)</option>
                  <option value="TDS_DEDUCTOR">TDS Deductor Sec 51 (GSTR-7)</option>
                  <option value="ECOM_OPERATOR">E-Commerce Operator (GSTR-8 / 9B)</option>
                  <option value="ISD">Input Service Distributor (GSTR-6)</option>
                  <option value="NRTP">Non-Resident Taxable Person (GSTR-5)</option>
                  <option value="OIDAR">OIDAR Provider (GSTR-5A)</option>
                  <option value="SEZ_UNIT">SEZ Unit / Developer</option>
                  <option value="UIN">UIN Embassy / UN Body (GSTR-11)</option>
                </select>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {ALL_GST_RETURNS_CATALOG.filter((r) => r.applicableProfiles.includes(taxpayerProfile)).map((r) => {
                  const estVal =
                    r.code === "CMP-08" ? (compStats.outTaxable * compRatePct) / 400
                      : r.code === "GSTR-4" ? (compStats.outTaxable * compRatePct) / 100
                      : r.code === "GSTR-7" ? compStats.outTaxable * 0.02
                      : r.code === "GSTR-8" ? compStats.outTaxable * 0.005
                      : r.code === "GSTR-6" || r.code === "GSTR-2A" || r.code === "GSTR-2B" ? compStats.inGst
                      : r.code === "GSTR-9C" ? compStats.outTaxable
                      : compStats.outGst;
                  return (
                    <div key={r.code} className="rounded-xl border border-slate-200 bg-slate-50 p-3 flex flex-col justify-between gap-2">
                      <div>
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-mono font-extrabold text-[#4c3cce]">{r.code}</span>
                          <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[9px] font-bold text-indigo-800">{r.frequency}</span>
                        </div>
                        <div className="font-bold text-slate-900 mt-0.5">{r.title}</div>
                        <div className="text-[10px] text-slate-600 mt-0.5">{r.description}</div>
                        <div className="text-[10px] text-slate-500 mt-1">{r.cgstSection} • Due: <strong>{r.dueDateRule}</strong></div>
                        <div className="text-[10px] text-emerald-700 font-semibold">{r.turnoverRule}</div>
                      </div>
                      <div className="flex items-center justify-between pt-2 border-t border-slate-200">
                        <span className="font-mono font-bold text-slate-900">₹{fmt(estVal)}</span>
                        <div className="flex gap-1">
                          {r.code === "GSTR-9" && (
                            <button type="button" onClick={() => setReturnTab("gstr9")} className="rounded bg-[#4c3cce] px-2 py-1 text-[10px] font-semibold text-white">Open 9</button>
                          )}
                          {r.code === "GSTR-9C" && (
                            <button type="button" onClick={() => setReturnTab("gstr9c")} className="rounded bg-[#4c3cce] px-2 py-1 text-[10px] font-semibold text-white">Open 9C</button>
                          )}
                          <button type="button" onClick={() => downloadJsonFile(`${r.code}_${retPeriod}.json`, { form: r.code, profile: taxpayerProfile, period: retPeriod, section: r.cgstSection, estValue: estVal })} className="rounded border border-indigo-200 bg-white px-2.5 py-1 text-[10px] font-semibold text-[#4c3cce]">
                            JSON
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
        );
      })()}

      {/* ==================== 3. UNIFIED GST RECONCILIATION (RETURN RECON + LEDGER RECON) ==================== */}
      {(section === "reconciliation" || section === "ledgers") && (() => {
        const activeBranch: ReconBranch = section === "ledgers" ? "LEDGER_RECON" : reconBranch;
        return (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 shadow-sm text-xs">
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setReconBranch("RETURN_RECON");
                  if (section === "ledgers") setSection("reconciliation");
                }}
                className={`rounded-lg px-3.5 py-1.5 font-bold transition ${
                  activeBranch === "RETURN_RECON" ? "bg-[#4c3cce] text-white" : "bg-slate-100 text-slate-700"
                }`}
              >
                Return Reconciliation (1 / 1A / 2A / 2B / 3B / IMS)
              </button>
              <button
                type="button"
                onClick={() => {
                  setReconBranch("LEDGER_RECON");
                  if (section === "reconciliation") setSection("ledgers");
                }}
                className={`rounded-lg px-3.5 py-1.5 font-bold transition ${
                  activeBranch === "LEDGER_RECON" ? "bg-[#4c3cce] text-white" : "bg-slate-100 text-slate-700"
                }`}
              >
                Ledger Reconciliation (Credit / Cash / Liability)
              </button>
            </div>
            <span className="text-[11px] font-semibold text-slate-500">
              Books vs Portal Match • Period {retPeriod}
            </span>
          </div>

          {activeBranch === "RETURN_RECON" && (
          <div className="space-y-3">
            {/* Clean Return-Wise Reconciliation Tab Bar (ONE focused return at a time — zero vertical clutter!) */}
            <div className="flex flex-wrap items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-100/90 p-1.5 text-xs">
              {(
                [
                  ["overview", "Overview Matrix", "All Returns"],
                  ["gstr1_recon", "GSTR-1", "Outward"],
                  ["gstr1a_recon", "GSTR-1A", "Amend"],
                  ["gstr2a_recon", "GSTR-2A", "Dynamic"],
                  ["gstr2b_recon", "GSTR-2B", "Static ITC"],
                  ["gstr3b_recon", "GSTR-3B", "Net Tax"],
                  ["gstr9_recon", "GSTR-9 / 9C", "Annual"],
                  ["ims_recon", "IMS", "Actions"],
                  ["other_returns_recon", "Other Returns", "4/5/6/7/8/10/11/ITC-04"],
                  ["cross_check", "2A ↔ 2B ↔ 3B", "Cross-Check"],
                ] as const
              ).map(([id, label, hint]) => {
                const active = reconTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      setReconTab(id);
                      setReconFilter("ALL");
                    }}
                    className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 font-bold transition whitespace-nowrap ${
                      active
                        ? "bg-[#1c1f2e] text-white shadow-sm"
                        : "bg-white/80 text-slate-700 border border-slate-200/80 hover:bg-white hover:text-[#4c3cce]"
                    }`}
                  >
                    <span>{label}</span>
                    <span className={`text-[9.5px] font-medium ${active ? "text-indigo-200" : "text-slate-400"}`}>
                      {hint}
                    </span>
                  </button>
                );
              })}
            </div>

            {/* OVERVIEW TAB: Unified Matrix ONLY */}
            {reconTab === "overview" && (
              <AllGstReturnsUnifiedMatrix
                vouchers={livePeriodVouchers ?? vouchers}
                retPeriod={retPeriod}
                taxpayerProfile={entityFeatures.gstTaxpayerProfile || "REGULAR"}
                onOpenRecon={(code) => {
                  const map: Record<string, ReconSubTab> = {
                    "GSTR-1": "gstr1_recon",
                    "GSTR-1A": "gstr1a_recon",
                    "IFF": "gstr1_recon",
                    "GSTR-2A": "gstr2a_recon",
                    "GSTR-2B": "gstr2b_recon",
                    "IMS": "ims_recon",
                    "GSTR-3B": "gstr3b_recon",
                    "GSTR-9": "gstr9_recon",
                    "GSTR-9C": "gstr9_recon",
                  };
                  const extraMap: Record<string, ExtraGstReturnKey> = {
                    "CMP-08": "CMP08",
                    "GSTR-4": "GSTR4",
                    "GSTR-4Q": "GSTR4",
                    "GSTR-5": "GSTR5",
                    "GSTR-5A": "GSTR5A",
                    "GSTR-6": "GSTR6",
                    "GSTR-7": "GSTR7",
                    "GSTR-8": "GSTR8",
                    "GSTR-10": "GSTR10",
                    "GSTR-11": "GSTR11",
                    "ITC-04": "ITC04",
                  };
                  if (extraMap[code]) {
                    setExtraReturnFocus(extraMap[code]);
                    setReconTab("other_returns_recon");
                    return;
                  }
                  setReconTab(map[code] || "gstr2b_recon");
                }}
                onOpenFiling={(code) => {
                  if (code === "PMT-06" || code === "DRC-03") {
                    setSection("portal_hub");
                    return;
                  }
                  setSection("returns");
                  const map: Record<string, ReturnSubTab> = {
                    "IFF": "iff",
                    "GSTR-1": "gstr1",
                    "GSTR-1A": "gstr1",
                    "GSTR-2A": "gstr2",
                    "GSTR-2B": "gstr2",
                    "IMS": "ims",
                    "GSTR-3B": "gstr3b",
                    "GSTR-9": "gstr9",
                    "GSTR-9C": "gstr9c",
                  };
                  setReturnTab(map[code] || "other_returns");
                }}
              />
            )}

            {/* CROSS-CHECK TAB: Portal 2A ↔ 2B & 3B ↔ 2B + ITC Comparison Sheet + Notice Risk */}
            {reconTab === "cross_check" && (
              <div className="space-y-3">
                <div className="rounded-xl border border-indigo-200 bg-white p-4 shadow-sm text-xs space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <div className="font-bold text-slate-900">
                        Portal 2A ↔ 2B &amp; 3B ↔ 2B Reconciliation + ITC Comparison Sheet ({retPeriod})
                      </div>
                      <div className="text-[11px] text-slate-500">
                        Import Portal GSTR-2A, GSTR-2B, or ITC Comparison CSV/JSON to detect timing differences &amp; Table 4 ITC variances automatically.
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      <label className="cursor-pointer rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100">
                        Upload 2A JSON
                        <input type="file" accept=".json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.currentTarget.value = ""; if (f) void f.text().then(setPortalGstr2aJson).catch(() => onError("Could not read GSTR-2A file.")); }} />
                      </label>
                      <label className="cursor-pointer rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 font-semibold text-slate-700 hover:bg-slate-100">
                        Upload 2B JSON
                        <input type="file" accept=".json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.currentTarget.value = ""; if (f) void f.text().then(setPortalGstr2bJson).catch(() => onError("Could not read GSTR-2B file.")); }} />
                      </label>
                      <label className="cursor-pointer rounded-lg border border-indigo-300 bg-indigo-50 px-2.5 py-1 font-semibold text-[#4c3cce] hover:bg-indigo-100">
                        Upload ITC Comp CSV
                        <input type="file" accept=".csv,.txt" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.currentTarget.value = ""; if (f) void f.text().then((t) => { setItcCompareCsv(t); onStatus(`Loaded ITC Comparison Sheet (${t.split(/\r?\n/).filter(Boolean).length} rows)`); }).catch(() => onError("Could not read ITC Comparison CSV.")); }} />
                      </label>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2">
                      <div className="text-[10px] font-bold text-slate-500 uppercase">2A Invoices / Tax</div>
                      <div className="font-mono font-bold text-slate-900">{portalCrossCheck.r2aCount} • ₹{fmt(portalCrossCheck.tax2a)}</div>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2">
                      <div className="text-[10px] font-bold text-slate-500 uppercase">2B Invoices / Tax</div>
                      <div className="font-mono font-bold text-slate-900">{portalCrossCheck.r2bCount} • ₹{fmt(portalCrossCheck.tax2b)}</div>
                    </div>
                    <div className={`rounded-lg border p-2 ${portalCrossCheck.r2aCount === 0 && portalCrossCheck.r2bCount === 0 ? "border-slate-200 bg-slate-50" : portalCrossCheck.diff2a2b === 0 ? "border-emerald-200 bg-emerald-50" : "border-amber-200 bg-amber-50"}`}>
                      <div className={`text-[10px] font-bold uppercase ${portalCrossCheck.r2aCount === 0 && portalCrossCheck.r2bCount === 0 ? "text-slate-500" : "text-emerald-700"}`}>2A ↔ 2B Match</div>
                      <div className="font-mono font-bold text-slate-900">
                        {portalCrossCheck.r2aCount === 0 && portalCrossCheck.r2bCount === 0
                          ? "— (Load 2A/2B)"
                          : `${portalCrossCheck.match2a2b} matched • ${portalCrossCheck.diff2a2b} diff`}
                      </div>
                    </div>
                    <div className="rounded-lg border border-amber-200 bg-amber-50 p-2">
                      <div className="text-[10px] font-bold text-amber-700 uppercase">Only 2A / Only 2B</div>
                      <div className="font-mono font-bold text-amber-900">{portalCrossCheck.onlyIn2a} / {portalCrossCheck.onlyIn2b}</div>
                    </div>
                    <div className={`rounded-lg border p-2 ${portalCrossCheck.r2bCount === 0 ? "border-slate-200 bg-slate-50" : Math.abs(portalCrossCheck.var3bVs2b) <= 1 ? "border-emerald-200 bg-emerald-50" : "border-rose-200 bg-rose-50"}`}>
                      <div className="text-[10px] font-bold text-slate-600 uppercase">3B/Books − 2B Var</div>
                      <div className="font-mono font-bold text-slate-900">
                        {portalCrossCheck.r2bCount === 0 ? "— (Load 2B)" : `₹${fmt(portalCrossCheck.var3bVs2b)}`}
                      </div>
                    </div>
                  </div>
                  {itcCompareCsv && (
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] font-semibold text-emerald-900">
                      ITC Comparison Sheet loaded ({itcCompareCsv.split(/\r?\n/).filter(Boolean).length} lines). Open Executive Analytics → ITC Comparison for month-by-month reconciliation.
                    </div>
                  )}
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-slate-900">Notice Risk Check (DRC-01B / DRC-01C)</h3>
                    <button type="button" disabled={busy} onClick={() => callGsp("gstin_returns_history")} className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white">
                      Verify 3B Filing Status
                    </button>
                  </div>
                  <table className="w-full text-xs text-left border border-slate-200 rounded-xl overflow-hidden">
                    <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                      <tr><th className="px-4 py-2.5">Comparison Head</th><th className="px-4 py-2.5 text-right">Books ₹</th><th className="px-4 py-2.5 text-right">GSTR-1 / 2B ₹</th><th className="px-4 py-2.5 text-center">Notice Risk Check</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono">
                      <tr>
                        <td className="px-4 py-2.5 font-sans font-semibold">Outward Liability (3.1 vs GSTR-1)</td>
                        <td className="px-4 py-2.5 text-right">₹{fmt(compStats.outGst)}</td>
                        <td className="px-4 py-2.5 text-right">{portalCrossCheck.r1Count > 0 ? `₹${fmt(portalCrossCheck.tax1)}` : "—"}</td>
                        <td className="px-4 py-2.5 text-center font-sans">
                          {portalCrossCheck.r1Count === 0 ? (
                            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-bold text-slate-600">LOAD GSTR-1 JSON</span>
                          ) : Math.abs(compStats.outGst - portalCrossCheck.tax1) <= 1 ? (
                            <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800">ALIGNED (NO DRC-01B) ✓</span>
                          ) : (
                            <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-[10px] font-bold text-rose-800">DIFF ₹{fmt(Math.abs(compStats.outGst - portalCrossCheck.tax1))}</span>
                          )}
                        </td>
                      </tr>
                      <tr>
                        <td className="px-4 py-2.5 font-sans font-semibold">Input ITC Claim (4(A) vs GSTR-2B)</td>
                        <td className="px-4 py-2.5 text-right text-emerald-700">₹{fmt(compStats.itcGoods + compStats.itcServices + compStats.itcCapitalGoods)}</td>
                        <td className="px-4 py-2.5 text-right">{portalCrossCheck.r2bCount > 0 ? `₹${fmt(portalCrossCheck.tax2b)}` : "—"}</td>
                        <td className="px-4 py-2.5 text-center font-sans">
                          {portalCrossCheck.r2bCount === 0 ? (
                            <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-bold text-slate-600">LOAD 2B TO CHECK</span>
                          ) : Math.abs((compStats.itcGoods + compStats.itcServices + compStats.itcCapitalGoods) - portalCrossCheck.tax2b) <= 1 ? (
                            <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800">ALIGNED (NO DRC-01C) ✓</span>
                          ) : (
                            <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-bold text-amber-900">DIFF ₹{fmt(Math.abs((compStats.itcGoods + compStats.itcServices + compStats.itcCapitalGoods) - portalCrossCheck.tax2b))}</span>
                          )}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            {/* RETURN-SPECIFIC RECON COCKPIT (Single Return at a Time — Zero Duplicate Tabs!) */}
            {currentEntity &&
              (reconTab === "gstr1_recon" ||
                reconTab === "gstr1a_recon" ||
                reconTab === "gstr2a_recon" ||
                reconTab === "gstr2b_recon" ||
                reconTab === "gstr3b_recon" ||
                reconTab === "gstr9_recon") && (
                <GstReconCockpit
                  tenantId={tenantId}
                  entityId={currentEntity.id}
                  entityName={currentEntity.name}
                  gstin={currentEntity.gstin}
                  fromDate={resolvedRange.from}
                  toDate={resolvedRange.to}
                  retPeriod={retPeriod}
                  onRefreshWorkspace={onRefresh}
                  onStatus={onStatus}
                  onError={onError}
                  onCallGsp={callGsp}
                  onOpenInStudio={onOpenInStudio}
                  onOpenOtp={() => {
                    setSavedUsernameNotice(null);
                    setGstPortalUsername(entityFeatures.gstPortalUsername || "");
                    setShowOtpModal(true);
                  }}
                  onOpenApiSetup={() => {
                    setNicUsername(currentEntity.eway_username ?? "");
                    setShowNicModal(true);
                  }}
                  savedGstPortalUsername={entityFeatures.gstPortalUsername || ""}
                  gstRegistrationDate={entityFeatures.gstRegistrationDate || ""}
                  testMode={testMode}
                  hideReturnTabs
                  controlledReturnType={
                    reconTab === "gstr1_recon"
                      ? "GSTR1"
                      : reconTab === "gstr1a_recon"
                        ? "GSTR1A"
                        : reconTab === "gstr2a_recon"
                          ? "GSTR2A"
                          : reconTab === "gstr3b_recon"
                            ? "GSTR3B"
                            : reconTab === "gstr9_recon"
                              ? "GSTR9_9C"
                              : "GSTR2B"
                  }
                  onReturnTypeChange={(next) => {
                    const m: Record<string, ReconSubTab> = {
                      GSTR1: "gstr1_recon",
                      GSTR1A: "gstr1a_recon",
                      GSTR2A: "gstr2a_recon",
                      GSTR2B: "gstr2b_recon",
                      GSTR3B: "gstr3b_recon",
                      GSTR9_9C: "gstr9_recon",
                    };
                    if (m[next]) setReconTab(m[next]);
                  }}
                />
              )}

            {/* OTHER STATUTORY RETURNS TAB: Official sequential table-by-table recon for ALL 10 remaining returns */}
            {reconTab === "other_returns_recon" && currentEntity && (
              <GstExtraReturnsReconPanel
                key={extraReturnFocus}
                tenantId={tenantId}
                entityId={currentEntity.id}
                retPeriod={retPeriod}
                taxpayerProfile={entityFeatures.gstTaxpayerProfile || "REGULAR"}
                vouchers={livePeriodVouchers ?? vouchers}
                initialReturn={extraReturnFocus}
                onStatus={onStatus}
                onError={onError}
              />
            )}

            {/* IMS TAB: Dedicated Invoice Management Check */}
            {reconTab === "ims_recon" && (
              <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-3 text-xs">
                <h3 className="text-sm font-bold text-slate-900">IMS Supplier Action Summary ({retPeriod})</h3>
                <p className="text-slate-500">
                  Accepted: {purchaseVouchers.filter((v) => (imsDecisions[v.id] || "ACCEPT") === "ACCEPT").length} • Pending:{" "}
                  {purchaseVouchers.filter((v) => imsDecisions[v.id] === "PENDING").length} • Rejected:{" "}
                  {purchaseVouchers.filter((v) => imsDecisions[v.id] === "REJECT").length}
                </p>
                {renderReconTable(r2bRecon, "No inward supplier bills to verify under IMS.")}
              </div>
            )}

            {/* Compact Collapsible Direct GSP Quick Tool ONLY for the Active Return (No Duplicate 6-Tab Bar!) */}
            {(reconTab === "gstr1_recon" || reconTab === "gstr1a_recon" || reconTab === "gstr2a_recon" || reconTab === "gstr2b_recon" || reconTab === "gstr3b_recon") && (
          <details className="rounded-xl border border-slate-200 bg-white/80 p-3 text-xs">
            <summary className="cursor-pointer font-bold text-slate-700">
              Quick Direct GSP / Offline JSON Tool ({reconTab.replace("_recon", "").toUpperCase()})
            </summary>
          <div className="space-y-4 pt-3">

          {/* 3A. GSTR-1 RECON ONLY */}
          {reconTab === "gstr1_recon" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">GSTR-1 Books vs Portal Reconciliation ({retPeriod})</h3>
                  <p className="text-slate-500">Compare Sales Register against GSTN Filing Status &amp; ARNs via <code className="font-mono text-[11px] bg-slate-100 px-1 rounded">GET /v1/gstin/{'{gstin}'}/returns</code> or uploaded GSTR-1 JSON.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={busy} onClick={() => callGsp("gstin_returns_history")} className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white">
                    <RefreshCw className="h-3.5 w-3.5" /> Fetch Filed Returns (API)
                  </button>
                  <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 font-semibold">
                    <Upload className="h-3.5 w-3.5 text-[#4c3cce]" /> Upload GSTR-1.json
                    <input type="file" accept=".json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.currentTarget.value = ""; if (f) void f.text().then(setPortalGstr1Json).catch(() => onError("Could not read GSTR-1 JSON.")); }} />
                  </label>
                </div>
              </div>

              {/* Sub-fields inside GSTR-1 Reconciliation */}
              <div className="flex gap-1.5 border-b border-slate-200 pb-2">
                {(
                  [
                    ["summary", "GSTR-1 Filing & ARN Summary"],
                    ["invoices", "Invoice-by-Invoice (Books vs Portal)"],
                    ["hsn_docs", "HSN (Table 12) & Docs (Table 13)"],
                  ] as const
                ).map(([id, lbl]) => (
                  <button key={id} type="button" onClick={() => setR1SubField(id)} className={`rounded-md px-3 py-1 font-semibold ${r1SubField === id ? "bg-indigo-50 text-[#4c3cce]" : "text-slate-500"}`}>
                    {lbl}
                  </button>
                ))}
              </div>

              {r1SubField === "summary" && (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                      <div className="text-[10px] font-bold text-slate-500 uppercase">Books Sales ({salesVouchers.length})</div>
                      <div className="text-lg font-extrabold font-mono text-slate-900">₹{fmt(compStats.outTaxable)}</div>
                    </div>
                    <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-3.5">
                      <div className="text-[10px] font-bold text-[#4c3cce] uppercase">Portal History</div>
                      <div className="text-lg font-extrabold text-[#4c3cce]">{gstr1History ? "Synced ✓" : "Click Fetch Returns"}</div>
                    </div>
                    <div className="rounded-xl border border-amber-200 bg-amber-50 p-3.5">
                      <div className="text-[10px] font-bold text-amber-800 uppercase">1 vs 3B Difference</div>
                      <div className="text-lg font-extrabold font-mono text-amber-900">—</div>
                      <div className="text-[10px] font-semibold text-amber-800/80 mt-0.5">Sync GSTR-1 &amp; 3B portal data</div>
                    </div>
                  </div>
                  {gstr1History && (
                    <pre className="max-h-48 overflow-auto rounded-lg border border-slate-200 bg-slate-50 p-3 font-mono text-[11px]">{JSON.stringify(gstr1History.returnsHistory ?? gstr1History, null, 2)}</pre>
                  )}
                </div>
              )}

              {r1SubField === "invoices" && renderReconTable(r1Recon, "No sales invoices in this period.")}

              {r1SubField === "hsn_docs" && (
                <table className="w-full text-xs text-left border border-slate-200 rounded-xl overflow-hidden">
                  <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                    <tr><th className="px-3 py-2">HSN/SAC Code</th><th className="px-3 py-2">Auto Type</th><th className="px-3 py-2 text-right">Invoices</th><th className="px-3 py-2 text-right">Taxable ₹</th><th className="px-3 py-2 text-right">IGST ₹</th><th className="px-3 py-2 text-right">CGST+SGST ₹</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {compStats.hsnSummary.map((h) => (
                      <tr key={h.hsn}>
                        <td className="px-3 py-2 font-bold text-[#4c3cce]">{h.hsn}</td>
                        <td className="px-3 py-2 font-sans text-[11px]">
                          <span className={`rounded px-2 py-0.5 font-semibold ${h.supplyClass === "Services" ? "bg-purple-50 text-purple-700" : "bg-emerald-50 text-emerald-700"}`}>
                            {h.supplyClass === "Services" ? "Service (SAC)" : "Goods (HSN)"}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right">{h.count}</td>
                        <td className="px-3 py-2 text-right">₹{fmt(h.taxable)}</td>
                        <td className="px-3 py-2 text-right">₹{fmt(h.igst)}</td>
                        <td className="px-3 py-2 text-right">₹{fmt(h.cgst + h.sgst)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
          )}

          {/* 3B. GSTR-1A RECON ONLY */}
          {reconTab === "gstr1a_recon" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-3 text-xs">
              <h3 className="text-sm font-bold text-slate-900">GSTR-1A Sales Amendments / Credit-Debit Note Recon ({retPeriod})</h3>
              <p className="text-slate-500">Tracks Sales Credit/Debit Notes &amp; post-GSTR-1 outward amendments before GSTR-3B filing.</p>
              {amendmentVouchers.length === 0 ? (
                <div className="rounded-lg border border-dashed border-slate-200 p-6 text-center text-slate-400">
                  Zero Credit/Debit Note amendments in period {resolvedRange.from} to {resolvedRange.to} ✓
                </div>
              ) : (
                renderReconTable(buildReconRows(amendmentVouchers, portalGstr1Json), "No amendments.")
              )}
            </div>
          )}

          {/* 3C. GSTR-2A RECON ONLY */}
          {reconTab === "gstr2a_recon" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">GSTR-2A Dynamic ITC Reconciliation (Purchase Books vs Portal 2A)</h3>
                  <p className="text-slate-500">Live fetch via <code className="font-mono text-[11px] bg-slate-100 px-1 rounded">POST /v1/gstr2a/fetch</code> across B2B, CDNR, IMPG, ISD &amp; TCS/TDS tables.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <select value={gstr2aTable} onChange={(e) => setGstr2aTable(e.target.value)} className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 font-semibold">
                    {["b2b", "b2ba", "cdn", "cdna", "impg", "impgsez", "isd", "tcs", "tds"].map((t) => (
                      <option key={t} value={t}>Table: {t.toUpperCase()}</option>
                    ))}
                  </select>
                  <button type="button" disabled={busy} onClick={() => callGsp("gstr2a_fetch", { table: gstr2aTable })} className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white">
                    <RefreshCw className="h-3.5 w-3.5" /> Fetch 2A ({gstr2aTable.toUpperCase()})
                  </button>
                  <button type="button" disabled={busy} onClick={() => callGsp("gstr2a_fetch_all")} className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce]">
                    Fetch All Tables
                  </button>
                  <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 font-semibold">
                    <Upload className="h-3.5 w-3.5 text-[#4c3cce]" /> Upload 2A.json
                    <input type="file" accept=".json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.currentTarget.value = ""; if (f) void f.text().then(setPortalGstr2aJson).catch(() => onError("Could not read GSTR-2A JSON.")); }} />
                  </label>
                </div>
              </div>
              {renderReconTable(r2aRecon, "Click Fetch 2A or Upload GSTR-2A JSON to compare with Purchase Books.")}
            </div>
          )}

          {/* 3D. GSTR-2B RECON ONLY */}
          {reconTab === "gstr2b_recon" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">GSTR-2B Static ITC Reconciliation (Purchase Books vs Portal 2B)</h3>
                  <p className="text-slate-500">Fetch via <code className="font-mono text-[11px] bg-slate-100 px-1 rounded">POST /v1/gstr2b/fetch</code>, regenerate on demand, match vendor bills &amp; auto-post missing purchases.</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={busy} onClick={() => callGsp("gstr2b_fetch")} className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white">
                    <RefreshCw className="h-3.5 w-3.5" /> Fetch GSTR-2B via API
                  </button>
                  <button type="button" disabled={busy} onClick={() => callGsp("gstr2b_generate")} className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce]">
                    Generate Fresh 2B
                  </button>
                  <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 font-semibold">
                    <Upload className="h-3.5 w-3.5 text-[#4c3cce]" /> Upload 2B.json
                    <input type="file" accept=".json" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.currentTarget.value = ""; if (f) void f.text().then(setPortalGstr2bJson).catch(() => onError("Could not read GSTR-2B JSON.")); }} />
                  </label>
                  <button
                    type="button"
                    disabled={busy || !portalGstr2bJson.trim()}
                    onClick={() => runImportReconcile("GSTR2B", portalGstr2bJson, autoPostMissing, setGstr2bImportSummary)}
                    className="rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white disabled:opacity-50"
                  >
                    Reconcile &amp; Sync
                  </button>
                </div>
              </div>
              <label className="flex items-center gap-2 font-medium text-slate-700 cursor-pointer">
                <input type="checkbox" checked={autoPostMissing} onChange={(e) => setAutoPostMissing(e.target.checked)} />
                Auto-post portal supplier bills missing in Purchase Books
              </label>
              {renderReconTable(r2bRecon, "Click Fetch GSTR-2B via API or Upload GSTR-2B JSON to reconcile ITC.")}
              {gstr2bImportSummary && (
                <pre className="max-h-40 overflow-auto rounded-lg border border-emerald-200 bg-emerald-50 p-3 font-mono text-[11px]">{JSON.stringify(gstr2bImportSummary, null, 2)}</pre>
              )}
            </div>
          )}

          {/* 3E. GSTR-3B RECON ONLY */}
          {reconTab === "gstr3b_recon" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">GSTR-3B 3-Way Reconciliation (Books vs GSTR-1/2B vs 3B Filed)</h3>
                  <p className="text-slate-500">Ensures Table 3.1 Sales match GSTR-1 and Table 4 ITC matches GSTR-2B (avoiding DRC-01B/DRC-01C notices).</p>
                </div>
                <button type="button" disabled={busy} onClick={() => callGsp("gstin_returns_history")} className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white">
                  Verify 3B Filing Status
                </button>
              </div>
              <table className="w-full text-xs text-left border border-slate-200 rounded-xl overflow-hidden">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                  <tr><th className="px-4 py-2.5">Comparison Head</th><th className="px-4 py-2.5 text-right">Books ₹</th><th className="px-4 py-2.5 text-right">GSTR-1 / 2B ₹</th><th className="px-4 py-2.5 text-center">Notice Risk Check</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono">
                  <tr>
                    <td className="px-4 py-2.5 font-sans font-semibold">Outward Liability (3.1 vs GSTR-1)</td>
                    <td className="px-4 py-2.5 text-right">₹{fmt(compStats.outGst)}</td>
                    <td className="px-4 py-2.5 text-right">{portalCrossCheck.r1Count > 0 ? `₹${fmt(portalCrossCheck.tax1)}` : "—"}</td>
                    <td className="px-4 py-2.5 text-center font-sans">
                      {portalCrossCheck.r1Count === 0 ? (
                        <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-bold text-slate-600">LOAD GSTR-1 JSON</span>
                      ) : Math.abs(compStats.outGst - portalCrossCheck.tax1) <= 1 ? (
                        <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800">ALIGNED (NO DRC-01B) ✓</span>
                      ) : (
                        <span className="rounded-full bg-rose-100 px-2.5 py-0.5 text-[10px] font-bold text-rose-800">DIFF ₹{fmt(Math.abs(compStats.outGst - portalCrossCheck.tax1))}</span>
                      )}
                    </td>
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-sans font-semibold">Input ITC Claim (4(A) vs GSTR-2B)</td>
                    <td className="px-4 py-2.5 text-right text-emerald-700">₹{fmt(compStats.itcGoods + compStats.itcServices + compStats.itcCapitalGoods)}</td>
                    <td className="px-4 py-2.5 text-right">{portalCrossCheck.r2bCount > 0 ? `₹${fmt(portalCrossCheck.tax2b)}` : "—"}</td>
                    <td className="px-4 py-2.5 text-center font-sans">
                      {portalCrossCheck.r2bCount === 0 ? (
                        <span className="rounded-full bg-slate-100 px-2.5 py-0.5 text-[10px] font-bold text-slate-600">LOAD 2B TO CHECK</span>
                      ) : Math.abs((compStats.itcGoods + compStats.itcServices + compStats.itcCapitalGoods) - portalCrossCheck.tax2b) <= 1 ? (
                        <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800">ALIGNED (NO DRC-01C) ✓</span>
                      ) : (
                        <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-bold text-amber-900">DIFF ₹{fmt(Math.abs((compStats.itcGoods + compStats.itcServices + compStats.itcCapitalGoods) - portalCrossCheck.tax2b))}</span>
                      )}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
          )}
          </div>
          </details>
            )}
        </div>
          )}

          {/* ==================== LEDGER RECONCILIATION (DEDICATED MAIN-TREE PAGE: ALL 5 ELECTRONIC LEDGERS) ==================== */}
          {activeBranch === "LEDGER_RECON" && (
        <div className="space-y-4">
        {currentEntity && (
          <GstElectronicLedgersImportCard
            tenantId={tenantId}
            entityId={currentEntity.id}
            activePeriod={retPeriod}
            gstr3bSummaries={ledger3bSummaries}
            booksMonthlySummary={ledgerBooksMonthly}
            cachedGstr3bCount={ledgerCached3bCount}
            onCallGsp={callGsp}
            onStatus={onStatus}
            onError={onError}
          />
        )}
        <GstHeadwiseLedgerReconMatrix
          tenantId={tenantId}
          entityId={currentEntity?.id}
          vouchers={livePeriodVouchers ?? vouchers}
          entityGstin={currentEntity?.gstin}
          retPeriod={retPeriod}
          itcGoods={compStats.itcGoods}
          itcServices={compStats.itcServices}
          itcCapitalGoods={compStats.itcCapitalGoods}
          itcBlockedSuspended={compStats.itcBlockedSuspended}
          portalCreditBal={portalCreditBal}
          portalCashBal={portalCashBal}
          portalLiabBal={portalLiabBal}
          portalGstr1Json={portalGstr1Json}
          portalGstr2bJson={portalGstr2bJson}
          onNavigateApiHub={() => setSection("portal_hub")}
        />
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">GST Electronic Ledger Reconciliation (Books GL vs GST Portal)</h3>
              <p className="text-slate-500">Reconcile Credit Ledger (Goods / Service / Capital Bifurcation), Cash Ledger (PMT-06), and Liability Ledger.</p>
            </div>
            <div className="flex flex-wrap gap-1.5 bg-slate-100 p-1 rounded-lg">
              {(
                [
                  ["CREDIT_LEDGER", "Credit Ledger (Goods / Svc / Cap)"],
                  ["CASH_LEDGER", "Cash Ledger (PMT-06)"],
                  ["LIABILITY_LEDGER", "Liability Ledger"],
                ] as const
              ).map(([id, lbl]) => (
                <button key={id} type="button" onClick={() => setLedgerTab(id)} className={`rounded-md px-3 py-1.5 font-semibold ${ledgerTab === id ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600"}`}>
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          {ledgerTab === "CREDIT_LEDGER" && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                  <div className="text-[10px] font-bold text-emerald-700 uppercase">1. Inputs (Goods) ITC</div>
                  <div className="text-base font-extrabold font-mono text-emerald-900 mt-0.5">₹{fmt(compStats.itcGoods)}</div>
                </div>
                <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-3">
                  <div className="text-[10px] font-bold text-[#4c3cce] uppercase">2. Input Services ITC</div>
                  <div className="text-base font-extrabold font-mono text-slate-900 mt-0.5">₹{fmt(compStats.itcServices)}</div>
                </div>
                <div className="rounded-xl border border-sky-200 bg-sky-50 p-3">
                  <div className="text-[10px] font-bold text-sky-700 uppercase">3. Capital Goods ITC</div>
                  <div className="text-base font-extrabold font-mono text-slate-900 mt-0.5">₹{fmt(compStats.itcCapitalGoods)}</div>
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-3">
                  <div className="text-[10px] font-bold text-rose-700 uppercase">Blocked (Suspended/Cancel)</div>
                  <div className="text-base font-extrabold font-mono text-rose-900 mt-0.5">₹{fmt(compStats.itcBlockedSuspended)}</div>
                </div>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() =>
                    downloadJsonFile(`CREDIT_LEDGER_TOTAL_${currentEntity?.gstin || "CO"}_${retPeriod}.json`, {
                      gstin: currentEntity?.gstin,
                      period: retPeriod,
                      totalEligibleItc: compStats.itcGoods + compStats.itcServices + compStats.itcCapitalGoods,
                      goodsInputsItc: compStats.itcGoods,
                      inputServicesItc: compStats.itcServices,
                      capitalGoodsItc: compStats.itcCapitalGoods,
                      blockedSuspendedItc: compStats.itcBlockedSuspended,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white"
                >
                  <Download className="h-3.5 w-3.5" /> Download Total Credit JSON
                </button>
                <button
                  type="button"
                  onClick={() =>
                    downloadJsonFile(`CREDIT_LEDGER_CATEGORY_WISE_${currentEntity?.gstin || "CO"}_${retPeriod}.json`, {
                      goodsInputs: compStats.creditLedgerEntries.filter((e) => e.category === "GOODS"),
                      inputServices: compStats.creditLedgerEntries.filter((e) => e.category === "SERVICES"),
                      capitalGoods: compStats.creditLedgerEntries.filter((e) => e.category === "CAPITAL_GOODS"),
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce]"
                >
                  <Download className="h-3.5 w-3.5" /> Download Category-Wise (Goods / Svc / Capital)
                </button>
              </div>
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-slate-900">
                {ledgerTab === "CREDIT_LEDGER"
                  ? `Electronic Credit Ledger (Eligible ITC: ₹${fmt(compStats.itcGoods + compStats.itcServices + compStats.itcCapitalGoods)})`
                  : ledgerTab === "CASH_LEDGER"
                    ? `Electronic Cash Ledger (Books Net Cash: ₹${fmt(Math.max(0, compStats.netPayable))})`
                    : `Electronic Liability Register (Books Output: ₹${fmt(compStats.outGst)})`}
              </div>
              <button type="button" disabled={busy} onClick={() => callGsp("gstr3b_ledgers", { retPeriod })} className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-3 py-1.5 font-semibold text-white">
                Pull Live Cash &amp; Credit Ledgers (API)
              </button>
            </div>
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 px-3 py-2 text-[11px] text-indigo-950">
              Official <code className="font-mono">gstinapi.in v1.2.0</code> supports live <strong>Cash &amp; Credit Ledger balances</strong> (<code className="font-mono">POST /v1/gstr3b/ledgers</code>, requires 6h OTP session in Live mode). Full Electronic Liability Ledger history &amp; DRC/ASMT Notices are not in <code className="font-mono">gstinapi.in</code> — upload Portal JSON below or connect direct GSTN GSP.
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Portal Closing Balance (₹)</label>
                <input
                  type="number"
                  value={ledgerTab === "CREDIT_LEDGER" ? portalCreditBal : ledgerTab === "CASH_LEDGER" ? portalCashBal : portalLiabBal}
                  onChange={(e) => {
                    if (ledgerTab === "CREDIT_LEDGER") setPortalCreditBal(e.target.value);
                    else if (ledgerTab === "CASH_LEDGER") setPortalCashBal(e.target.value);
                    else setPortalLiabBal(e.target.value);
                  }}
                  placeholder="Enter portal balance or upload JSON below"
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono"
                />
              </div>
              <div className="rounded-lg border border-slate-200 bg-white p-3">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Books GL Balance</div>
                <div className="text-base font-extrabold font-mono text-slate-900 mt-0.5">
                  ₹{fmt(ledgerTab === "CREDIT_LEDGER" ? (compStats.itcGoods + compStats.itcServices + compStats.itcCapitalGoods) : ledgerTab === "CASH_LEDGER" ? Math.max(0, compStats.netPayable) : compStats.outGst)}
                </div>
              </div>
              <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-3">
                <div className="text-[10px] font-bold text-[#4c3cce] uppercase">Variance (Books − Portal)</div>
                <div className="text-base font-extrabold font-mono text-[#4c3cce] mt-0.5">
                  ₹
                  {fmt(
                    (ledgerTab === "CREDIT_LEDGER" ? (compStats.itcGoods + compStats.itcServices + compStats.itcCapitalGoods) : ledgerTab === "CASH_LEDGER" ? Math.max(0, compStats.netPayable) : compStats.outGst) -
                      (Number(ledgerTab === "CREDIT_LEDGER" ? portalCreditBal : ledgerTab === "CASH_LEDGER" ? portalCashBal : portalLiabBal) || 0)
                  )}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap gap-2 items-center pt-1">
              <label className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold">
                <Upload className="h-3.5 w-3.5 text-[#4c3cce]" /> Upload Portal Ledger JSON / CSV
                <input type="file" accept=".json,.csv" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; e.currentTarget.value = ""; if (f) void f.text().then(setLedgerJsonText).catch(() => onError("Could not read portal ledger file.")); }} />
              </label>
              <button
                type="button"
                disabled={busy || !ledgerJsonText.trim()}
                onClick={() => runImportReconcile(ledgerTab, ledgerJsonText, true, setLedgerImportResult)}
                className="rounded-lg bg-[#4c3cce] px-3.5 py-1.5 font-semibold text-white disabled:opacity-50"
              >
                Import &amp; Sync {ledgerTab.replace("_", " ")} to GL
              </button>
            </div>
            {ledgerImportResult && (
              <pre className="max-h-36 overflow-auto rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 font-mono text-[11px]">{JSON.stringify(ledgerImportResult, null, 2)}</pre>
            )}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3 pt-2 border-t border-slate-200">
              <div className="rounded-lg border border-emerald-200 bg-white p-3 space-y-1.5">
                <div className="text-[11px] font-bold text-emerald-800 uppercase">
                  Consolidated Credit Ledger Pool — Input ITC ({consolidatedPool.creditLedgers.length} slab ledgers)
                </div>
                <div className="flex flex-wrap gap-1">
                  {consolidatedPool.creditLedgers.length > 0 ? (
                    consolidatedPool.creditLedgers.map((l) => (
                      <span key={l.accountId} className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-mono text-emerald-900">
                        {l.name}
                      </span>
                    ))
                  ) : (
                    <span className="text-[10px] text-slate-400">No Input ITC slab ledgers yet (auto-created on GST purchase/import)</span>
                  )}
                </div>
              </div>
              <div className="rounded-lg border border-indigo-200 bg-white p-3 space-y-1.5">
                <div className="text-[11px] font-bold text-[#4c3cce] uppercase">
                  Consolidated Liability Ledger Pool — Output GST ({consolidatedPool.liabilityLedgers.length} slab ledgers)
                </div>
                <div className="flex flex-wrap gap-1">
                  {consolidatedPool.liabilityLedgers.length > 0 ? (
                    consolidatedPool.liabilityLedgers.map((l) => (
                      <span key={l.accountId} className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-mono text-indigo-900">
                        {l.name}
                      </span>
                    ))
                  ) : (
                    <span className="text-[10px] text-slate-400">No Output GST slab ledgers yet (auto-created on GST sales)</span>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
        </div>
          )}
        </div>
        );
      })()}

      {/* ==================== 5. E-WAY BILL (3 ORGANIZED SUB-TABS) ==================== */}
      {section === "eway" && (() => {
        const todayIst = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
        const ewbEligibleAll = [...salesVouchers, ...purchaseVouchers];
        const ewbAllWithNo = ewbEligibleAll.filter((v) => String(v.eway_bill_no || "").trim().length >= 8);
        const todayDocs = ewbEligibleAll.filter((v) => String(v.posting_date || "").slice(0, 10) === todayIst);
        const todayEwbDone = todayDocs.filter((v) => String(v.eway_bill_no || "").trim().length >= 8);
        const todayPending = todayDocs.filter((v) => Number(v.total_amount || 0) > 50000 && !String(v.eway_bill_no || "").trim());
        const allForEntity = (livePeriodVouchers ?? vouchers).filter((v) => !currentEntity || v.entity_id === currentEntity.id);
        const todayCancelled = allForEntity.filter(
          (v) =>
            ["SALES", "PURCHASE", "EXPENSE"].includes(v.voucher_type) &&
            String(v.posting_date || "").slice(0, 10) === todayIst &&
            String(v.status || "").toUpperCase() === "CANCELLED"
        );
        const latestEwbDate = ewbAllWithNo.map((v) => String(v.posting_date || "").slice(0, 10)).sort().at(-1) || "";
        const previewRows = todayDocs.length > 0 ? todayDocs.slice(0, 8) : ewbAllWithNo.filter((v) => String(v.posting_date || "").slice(0, 10) === latestEwbDate).slice(0, 6);
        return (
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-slate-900">
                Today&apos;s E-Way Bill Status ({todayIst} IST)
                {todayDocs.length === 0 && latestEwbDate && (
                  <span className="ml-2 font-normal text-[11px] text-slate-600">
                    • No entries on {todayIst} yet (Latest EWB date: <strong className="font-mono">{latestEwbDate}</strong>)
                  </span>
                )}
              </div>
              <span className="rounded-full bg-white border border-indigo-200 px-2.5 py-0.5 text-[10px] font-bold text-[#4c3cce]">
                Period Total EWB: {ewbAllWithNo.length} / {ewbEligibleAll.length} docs
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                <div className="text-[10px] font-bold uppercase text-slate-500">Docs Today</div>
                <div className="font-mono text-base font-extrabold text-slate-900">{todayDocs.length}</div>
              </div>
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-2.5 py-1.5">
                <div className="text-[10px] font-bold uppercase text-emerald-700">EWB Generated Today</div>
                <div className="font-mono text-base font-extrabold text-emerald-900">{todayEwbDone.length}</div>
              </div>
              <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-2.5 py-1.5">
                <div className="text-[10px] font-bold uppercase text-amber-800">Pending (&gt; ₹50k)</div>
                <div className="font-mono text-base font-extrabold text-amber-900">{todayPending.length}</div>
              </div>
              <div className="rounded-lg border border-rose-200 bg-rose-50/60 px-2.5 py-1.5">
                <div className="text-[10px] font-bold uppercase text-rose-700">Cancelled Today</div>
                <div className="font-mono text-base font-extrabold text-rose-900">{todayCancelled.length}</div>
              </div>
            </div>
            {previewRows.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {previewRows.map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    onClick={() => {
                      if (v.eway_bill_no) {
                        setEwbNoInput(String(v.eway_bill_no).replace(/\D/g, ""));
                        setEwbSubTab("manage");
                      }
                    }}
                    className="rounded-md border border-slate-200 bg-white px-2 py-0.5 font-mono text-[10px] hover:border-[#4c3cce]"
                  >
                    <strong>{v.voucher_number}</strong> • {v.eway_bill_no ? `EWB ${v.eway_bill_no}` : "Pending"} ({String(v.posting_date || "").slice(0, 10)})
                  </button>
                ))}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">E-Way Bill Workspace (gstinapi.in) — {resolvedRange.from} to {resolvedRange.to}</h3>
              <p className="text-slate-500">Outward &amp; Inward Supplies • All 4 Dispatch Combinations • Manage Active EWBs &amp; Rule 138 Consignment Queue.</p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <a
                href={`/api/gst/eway-period-json?tenantId=${encodeURIComponent(tenantId)}&entityId=${encodeURIComponent(selectedEntityId || "ALL")}&from=${encodeURIComponent(resolvedRange.from)}&to=${encodeURIComponent(resolvedRange.to)}&scope=ALL`}
                className="rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1.5 font-semibold text-emerald-900"
                title="Download period-wise NIC E-Way Bill JSON (v1.0.0621) for all Sales/Purchase/Import entries"
              >
                Period E-Way JSON (All)
              </a>
              <a
                href={`/api/gst/eway-period-json?tenantId=${encodeURIComponent(tenantId)}&entityId=${encodeURIComponent(selectedEntityId || "ALL")}&from=${encodeURIComponent(resolvedRange.from)}&to=${encodeURIComponent(resolvedRange.to)}&scope=IMPORT`}
                className="rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 px-2.5 py-1.5 font-semibold text-amber-950"
                title="Download period-wise Import BOE E-Way Bill JSON (v1.0.0621) with ERP Item Name + BOE Description"
              >
                Import BOE E-Way JSON
              </a>
              <button type="button" onClick={() => { setNicUsername(currentEntity?.eway_username ?? ""); setShowNicModal(true); }} className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce]">
                E-Way API Profile ({currentEntity?.eway_username ? `${currentEntity.eway_username} • ${testMode ? "Sandbox" : "Live"} ✓` : "Setup ID/Pass"})
              </button>
            </div>
          </div>
          <div className="flex flex-wrap gap-2 bg-slate-100 p-1 rounded-lg w-fit">
            {(
              [
                ["generate", "1. Generate EWB (4 Combinations)"],
                ["manage", "2. Manage EWB (Details / Vehicle / Extend / Cancel)"],
                ["queue_guide", "3. Consignments (> ₹50k) & Rule 138"],
              ] as const
            ).map(([id, lbl]) => (
              <button key={id} type="button" onClick={() => setEwbSubTab(id)} className={`rounded-md px-3 py-1.5 font-semibold ${ewbSubTab === id ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600"}`}>
                {lbl}
              </button>
            ))}
          </div>

          {ewbSubTab === "generate" && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <select value={supplyType} onChange={(e) => setSupplyType(e.target.value as "O" | "I")} className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-semibold">
                  <option value="O">Outward (Sales / Export / Challan EWB)</option>
                  <option value="I">Inward (Purchase / Import / Return EWB)</option>
                </select>
                <select
                  value={ewbSubSupplyType}
                  onChange={(e) => {
                    const id = Number(e.target.value);
                    setEwbSubSupplyType(id);
                    const def = EWAY_SUB_SUPPLY_TYPES.find((s) => s.id === id);
                    if (def) setEwbDocType(def.defaultDoc);
                  }}
                  className="rounded-lg border border-indigo-300 bg-indigo-50/40 px-2.5 py-1.5 font-semibold text-indigo-950"
                >
                  {EWAY_SUB_SUPPLY_TYPES.map((st) => (
                    <option key={st.id} value={st.id}>
                      {st.id}. {st.label} ({st.supplies.join("/")})
                    </option>
                  ))}
                </select>
                <select value={ewbDocType} onChange={(e) => setEwbDocType(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-semibold">
                  {EWAY_DOC_TYPES.map((dt) => (
                    <option key={dt.code} value={dt.code}>
                      {dt.code} — {dt.label}
                    </option>
                  ))}
                </select>
                <select value={transactionType} onChange={(e) => setTransactionType(e.target.value as typeof transactionType)} className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-semibold">
                  <option value="1">1 — Regular (Bill From = Dispatch, Bill To = Ship)</option>
                  <option value="2">2 — Bill To / Ship To (Consignee ≠ Buyer)</option>
                  <option value="3">3 — Bill From / Dispatch From (Godown Dispatch)</option>
                  <option value="4">4 — Combined 4-Party (Bill+Dispatch &amp; Bill+Ship)</option>
                </select>
                <select
                  value={ewbPartAOnly ? 0 : ewbTransMode}
                  onChange={(e) => {
                    const next = Number(e.target.value);
                    if (next === 0) {
                      setEwbPartAOnly(true);
                    } else {
                      setEwbPartAOnly(false);
                      setEwbTransMode(next);
                    }
                  }}
                  className={`rounded-lg border px-2.5 py-1.5 font-semibold ${
                    ewbPartAOnly ? "border-emerald-400 bg-emerald-50 text-emerald-950" : "border-slate-300"
                  }`}
                >
                  <option value={0}>♦ Not Applicable (Part-A Only — Trans ID)</option>
                  {EWAY_TRANS_MODES.map((tm) => (
                    <option key={tm.id} value={tm.id}>
                      Mode: {tm.label}
                    </option>
                  ))}
                </select>
                <select value={ewbVehicleType} disabled={ewbPartAOnly} onChange={(e) => setEwbVehicleType(e.target.value as "R" | "O")} className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-semibold disabled:bg-slate-100 disabled:text-slate-400">
                  {EWAY_VEHICLE_TYPES.map((vt) => (
                    <option key={vt.code} value={vt.code}>
                      Cargo: {vt.label}
                    </option>
                  ))}
                </select>
                <input value={ewbDocNo} onChange={(e) => setEwbDocNo(e.target.value)} placeholder="Doc / Invoice / Challan / BOE #" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
                <input
                  value={ewbTransporterId}
                  maxLength={15}
                  onChange={(e) => {
                    const next = e.target.value.toUpperCase();
                    setEwbTransporterId(next);
                    if (next.trim().length === 15) {
                      void fetch(`/api/gst/lookup?gstin=${encodeURIComponent(next.trim())}&mode=local&tenantId=${encodeURIComponent(tenantId)}`)
                        .then((r) => r.json().catch(() => null))
                        .then((j) => {
                          if (j && String(j.source || "").toUpperCase().includes("CACHE")) {
                            const nm = String(j.tradeName || j.legalName || "").trim();
                            if (nm) setEwbTransporterName(nm);
                          }
                        })
                        .catch(() => {});
                    }
                  }}
                  placeholder={ewbPartAOnly ? "Transporter ID / GSTIN (Required *)" : "Transporter ID / GSTIN (Auto-fills from DB Cache)"}
                  className={`rounded-lg border px-2.5 py-1.5 font-mono uppercase ${ewbPartAOnly && !ewbTransporterId.trim() ? "border-amber-400 bg-amber-50/40" : "border-slate-300"}`}
                />
                <input value={ewbTransporterName} onChange={(e) => setEwbTransporterName(e.target.value)} placeholder="Transporter Name (Optional)" className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
                <input value={vehicleNo} disabled={ewbPartAOnly} onChange={(e) => setVehicleNo(e.target.value.toUpperCase())} placeholder={ewbPartAOnly ? "Disabled — Part-A Only (Trans ID)" : "Vehicle No (optional w/ Trans ID)"} className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono uppercase disabled:bg-slate-100 disabled:text-slate-400" />
                <label className="sm:col-span-3 inline-flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-1.5 text-[11px] font-semibold text-emerald-950 cursor-pointer">
                  <input type="checkbox" checked={ewbPartAOnly} onChange={(e) => setEwbPartAOnly(e.target.checked)} className="accent-emerald-600" />
                  Generate without Vehicle No. (Part-A Only — via Transporter ID; omits transMode to prevent NIC Error 303)
                </label>
                <input value={hsnCode} onChange={(e) => setHsnCode(e.target.value.replace(/\D/g, "").slice(0, 8))} placeholder="HSN Code" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
                <input value={fromPincode} onChange={(e) => setFromPincode(normalizePincode(e.target.value))} placeholder="From PIN" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
                <input value={toPincode} onChange={(e) => setToPincode(normalizePincode(e.target.value))} placeholder="To PIN" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
                <input value={distanceKm} onChange={(e) => setDistanceKm(e.target.value.replace(/\D/g, ""))} placeholder="Distance (km, 0=auto)" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
                <input value={itemName} onChange={(e) => setItemName(e.target.value)} placeholder="Goods Item Description" className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
                <input type="number" value={ewbTaxableVal} onChange={(e) => setEwbTaxableVal(e.target.value)} placeholder="Taxable / Consignment Value ₹" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
                <input type="number" value={ewbGstRate} onChange={(e) => setEwbGstRate(e.target.value)} placeholder="GST % (0 for Bill of Supply)" disabled={ewbDocType === "BIL"} className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono disabled:bg-slate-100" />
                {ewbSubSupplyType === 8 && (
                  <input value={ewbSubSupplyDesc} onChange={(e) => setEwbSubSupplyDesc(e.target.value)} placeholder="Specify Sub-Supply Reason (Mandatory for Others)" className="sm:col-span-3 rounded-lg border border-amber-300 bg-amber-50/40 px-2.5 py-1.5" />
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy || !isValidIndianPincode(fromPincode) || !isValidIndianPincode(toPincode)} onClick={() => { const isPartA = ewbPartAOnly || Boolean(ewbTransporterId.trim() && !sanitizeNicVehicleNo(vehicleNo) && ewbTransMode === 1); callGsp("ewaybill_generate", { subSupplyType: ewbSubSupplyType, subSupplyDesc: ewbSubSupplyDesc, docType: ewbDocType, partAOnly: isPartA, transMode: isPartA ? "" : ewbTransMode, vehicleNo: isPartA ? "" : sanitizeNicVehicleNo(vehicleNo), ...(isPartA || !sanitizeNicVehicleNo(vehicleNo) ? {} : { vehicleType: ewbVehicleType }), transporterId: ewbTransporterId.trim().toUpperCase(), transporterName: ewbTransporterName.trim(), docNo: sanitizeNicDocNo(ewbDocNo) || ewbDocNo, taxableAmount: Number(ewbTaxableVal || 0), gstRate: ewbDocType === "BIL" ? 0 : Number(ewbGstRate || 0) }); }} className="rounded-lg bg-[#4c3cce] px-4 py-2 font-semibold text-white">
                  {ewbPartAOnly ? "Generate Part-A E-Way Bill" : "Generate E-Way Bill"}
                </button>
                <button type="button" disabled={busy || !isValidIndianPincode(fromPincode) || !isValidIndianPincode(toPincode)} onClick={() => { const isPartA = ewbPartAOnly || Boolean(ewbTransporterId.trim() && !sanitizeNicVehicleNo(vehicleNo) && ewbTransMode === 1); callGsp("ewaybill_validate", { subSupplyType: ewbSubSupplyType, docType: ewbDocType, partAOnly: isPartA, transMode: isPartA ? "" : ewbTransMode, vehicleNo: isPartA ? "" : sanitizeNicVehicleNo(vehicleNo), transporterId: ewbTransporterId.trim().toUpperCase(), vehicleType: ewbVehicleType }); }} className="rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2 font-semibold text-emerald-800">
                  Validate Payload Only
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const fromSt = Number((currentEntity?.gstin || "07").slice(0, 2)) || 7;
                    const rate = ewbDocType === "BIL" ? 0 : Number(ewbGstRate || 0);
                    const payload = buildUniversalNicEwayBillJson({
                      userGstin: currentEntity?.gstin || "URP",
                      supplyType,
                      subSupplyType: ewbSubSupplyType,
                      subSupplyDesc: ewbSubSupplyDesc,
                      docType: ewbDocType,
                      docNo: ewbDocNo || "DOC-001",
                      docDateIso: new Date(Date.now() + 5.5 * 3600 * 1000).toISOString().slice(0, 10),
                      transType: Number(transactionType),
                      fromGstin: ewbSubSupplyType === 2 ? "URP" : currentEntity?.gstin || "URP",
                      fromName: currentEntity?.name || "Consignor",
                      fromAddr1: currentEntity?.address || "",
                      fromPlace: currentEntity?.branch_name || indianPincodeToState(fromPincode)?.stateName || "",
                      fromPincode: Number(fromPincode || 0),
                      fromStateCode: fromSt,
                      toGstin: ewbSubSupplyType === 3 ? "URP" : "",
                      toName: "Consignee / Recipient",
                      toAddr1: "",
                      toPlace: indianPincodeToState(toPincode)?.stateName || "",
                      toPincode: Number(toPincode || 0),
                      toStateCode: indianPincodeToState(toPincode)?.stateCode ?? fromSt,
                      transMode: ewbTransMode,
                      transDistanceKm: Number(distanceKm || 0),
                      transporterId: ewbTransporterId.trim().toUpperCase(),
                      transporterName: ewbTransporterName.trim(),
                      vehicleNo: ewbPartAOnly ? "" : sanitizeNicVehicleNo(vehicleNo),
                      vehicleType: ewbVehicleType,
                      items: [{ name: itemName || "Goods", hsnCode: hsnCode || "", qty: 1, unit: "PCS", taxableAmount: Number(ewbTaxableVal || 0), igstRate: rate }],
                    });
                    downloadJsonFile(`NIC_EWB_${ewbDocType}_${ewbSubSupplyType}_${retPeriod}.json`, payload);
                  }}
                  className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-indigo-50 px-3.5 py-2 font-semibold text-[#4c3cce]"
                >
                  <Download className="h-3.5 w-3.5" /> Download Universal NIC JSON ({ewbDocType})
                </button>
                <button type="button" onClick={() => downloadJsonFile(`EWB_${retPeriod}.json`, [...salesVouchers, ...purchaseVouchers])} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3.5 py-2 font-semibold text-slate-700">
                  <Download className="h-3.5 w-3.5" /> Download Period JSON
                </button>
              </div>
            </div>
          )}

          {ewbSubTab === "manage" && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <input value={ewbNoInput} onChange={(e) => setEwbNoInput(e.target.value.replace(/\D/g, ""))} placeholder="Enter 12-digit E-Way Bill No." className="rounded-lg border border-slate-300 px-3 py-2 font-mono font-bold" />
                <input value={vehicleNo} onChange={(e) => setVehicleNo(e.target.value.toUpperCase())} placeholder="New Vehicle No. (for Part-B)" className="rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase" />
              </div>
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={busy || !ewbNoInput} onClick={() => callGsp("ewaybill_details", { ewaybillNo: ewbNoInput })} className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white">Fetch EWB Details</button>
                <button type="button" disabled={busy || !ewbNoInput} onClick={() => callGsp("ewaybill_lookup", { ewaybillNo: ewbNoInput, docNo: sanitizeNicDocNo(ewbDocNo) || ewbDocNo })} className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce]">Lookup Status</button>
                <button type="button" disabled={busy || !ewbNoInput} onClick={() => callGsp("ewaybill_update_vehicle", { ewaybillNo: ewbNoInput, vehicleNo: sanitizeNicVehicleNo(vehicleNo) })} className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 font-semibold text-amber-800">Update Part-B Vehicle</button>
                <button type="button" disabled={busy || !ewbNoInput} onClick={() => callGsp("ewaybill_pdf", { ewaybillNo: ewbNoInput, printType: "detailed" })} className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 font-semibold text-emerald-900">Official NIC PDF</button>
                <button type="button" disabled={busy || !ewbNoInput} onClick={() => callGsp("ewaybill_extend", { ewaybillNo: ewbNoInput, vehicleNo: sanitizeNicVehicleNo(vehicleNo), fromPincode: normalizePincode(fromPincode || currentEntity?.pincode), remainingDistance: Number(distanceKm || 100), consignmentStatus: sanitizeNicVehicleNo(vehicleNo) ? "M" : "T", transitType: "R", extensionReasonCode: 4, extensionRemark: "Transit delay extension" })} className="rounded-lg border border-sky-300 bg-sky-50 px-3 py-1.5 font-semibold text-sky-800">Extend Validity</button>
                <button type="button" disabled={busy || !ewbNoInput} onClick={() => { if (window.confirm(`Cancel E-Way Bill ${ewbNoInput}? Cancellation is irreversible.`)) void callGsp("ewaybill_cancel", { ewaybillNo: ewbNoInput, cancelReasonCode: "3", cancelRemark: "Data entry mistake" }); }} className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-1.5 font-semibold text-rose-700">Cancel EWB (&lt;24h)</button>
              </div>
            </div>
          )}

          {ewbSubTab === "queue_guide" && (
            <div className="space-y-3">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-700">
                <strong>Rule 138 Quick Guide:</strong> Mandatory for goods consignment value &gt; ₹50,000 (1 Day per 200 km normal cargo; 20 km ODC). Services (SAC 99xxxx) exempt unless carrying physical equipment.
              </div>
              <div className="overflow-x-auto border border-slate-200 rounded-xl">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                    <tr><th className="px-3 py-2">Voucher #</th><th className="px-3 py-2">Type</th><th className="px-3 py-2">Party</th><th className="px-3 py-2 text-right">Value ₹</th><th className="px-3 py-2 text-right">Status</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {[...salesVouchers, ...purchaseVouchers]
                      .filter((v) => Number(v.total_amount || 0) > 50000)
                      .map((v) => (
                        <tr key={v.id}>
                          <td className="px-3 py-2 font-mono font-bold text-[#4c3cce]">{v.voucher_number}</td>
                          <td className="px-3 py-2">{v.voucher_type}</td>
                          <td className="px-3 py-2">{v.party_name}</td>
                          <td className="px-3 py-2 text-right font-mono font-bold">₹{fmt(Number(v.total_amount || 0))}</td>
                          <td className="px-3 py-2 text-right">{v.eway_bill_no || "Ready for Part-A/B"}</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
        );
      })()}

      {/* ==================== 6. E-INVOICING (IRN: GENERATE + CANCEL) ==================== */}
      {section === "einvoice" && (() => {
        const todayIst = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
        const allIrnDone = salesVouchers.filter((v) => String(v.irn_no || "").trim().length >= 16);
        const todaySales = salesVouchers.filter((v) => String(v.posting_date || "").slice(0, 10) === todayIst);
        const todayIrnDone = todaySales.filter((v) => String(v.irn_no || "").trim().length >= 16);
        const todayIrnPending = todaySales.filter((v) => !String(v.irn_no || "").trim() && String(v.party_gstin || "").trim().length === 15);
        const allSalesForEntity = (livePeriodVouchers ?? vouchers).filter(
          (v) => (!currentEntity || v.entity_id === currentEntity.id) && v.voucher_type === "SALES"
        );
        const todayIrnCancelled = allSalesForEntity.filter(
          (v) =>
            String(v.posting_date || "").slice(0, 10) === todayIst &&
            String(v.status || "").toUpperCase() === "CANCELLED"
        );
        const latestIrnDate = allIrnDone.map((v) => String(v.posting_date || "").slice(0, 10)).sort().at(-1) || "";
        return (
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
          <div className="rounded-xl border border-emerald-200 bg-emerald-50/40 p-3 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-slate-900">
                Today&apos;s E-Invoice (IRN) Status ({todayIst} IST)
                {todaySales.length === 0 && latestIrnDate && (
                  <span className="ml-2 font-normal text-[11px] text-slate-600">
                    • No sales invoices on {todayIst} yet (Latest IRN date: <strong className="font-mono">{latestIrnDate}</strong>)
                  </span>
                )}
              </div>
              <span className="rounded-full bg-white border border-emerald-200 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800">
                Period Total IRN: {allIrnDone.length} / {salesVouchers.length} sales
              </span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
              <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                <div className="text-[10px] font-bold uppercase text-slate-500">Sales Today</div>
                <div className="font-mono text-base font-extrabold text-slate-900">{todaySales.length}</div>
              </div>
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-2.5 py-1.5">
                <div className="text-[10px] font-bold uppercase text-emerald-700">IRN Generated Today</div>
                <div className="font-mono text-base font-extrabold text-emerald-900">{todayIrnDone.length}</div>
              </div>
              <div className="rounded-lg border border-amber-200 bg-amber-50/60 px-2.5 py-1.5">
                <div className="text-[10px] font-bold uppercase text-amber-800">Pending B2B IRN</div>
                <div className="font-mono text-base font-extrabold text-amber-900">{todayIrnPending.length}</div>
              </div>
              <div className="rounded-lg border border-rose-200 bg-rose-50/60 px-2.5 py-1.5">
                <div className="text-[10px] font-bold uppercase text-rose-700">Cancelled Today</div>
                <div className="font-mono text-base font-extrabold text-rose-900">{todayIrnCancelled.length}</div>
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">E-Invoicing (<code className="font-mono text-xs bg-slate-100 px-1 rounded">POST /v1/einvoice</code>) — {resolvedRange.from} to {resolvedRange.to}</h3>
              <p className="text-slate-500">Official gstinapi.in IRP v1.1 Endpoint for IRN Generation, Signed QR &amp; Cancellation (&lt;24h).</p>
            </div>
            <div className="flex gap-2 items-center">
              <div className="flex gap-1 bg-slate-100 p-1 rounded-lg">
                <button type="button" onClick={() => setEinvoiceSubTab("generate")} className={`rounded px-2.5 py-1 font-semibold ${einvoiceSubTab === "generate" ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600"}`}>Generate IRN</button>
                <button type="button" onClick={() => setEinvoiceSubTab("cancel")} className={`rounded px-2.5 py-1 font-semibold ${einvoiceSubTab === "cancel" ? "bg-white text-rose-700 shadow-sm" : "text-slate-600"}`}>Cancel IRN (&lt;24h)</button>
              </div>
              <button type="button" onClick={() => setShowNicModal(true)} className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce]">
                NIC IRP Credentials ({currentEntity?.eway_username ? "Set ✓" : "Setup"})
              </button>
            </div>
          </div>

          {einvoiceSubTab === "cancel" ? (
            <div className="flex flex-wrap gap-2 items-center rounded-xl border border-rose-200 bg-rose-50/50 p-4">
              <input
                value={irnCancelInput}
                onChange={(e) => setIrnCancelInput(e.target.value.trim())}
                placeholder="Paste 64-char IRN Hash to Cancel (within 24 hours of generation)..."
                className="flex-1 min-w-[260px] rounded-lg border border-rose-300 bg-white px-3 py-2 font-mono text-xs"
              />
              <button
                type="button"
                disabled={busy || irnCancelInput.length < 16}
                onClick={() => { if (window.confirm(`Cancel IRN ${irnCancelInput.slice(0, 12)}... on IRP? This cannot be undone.`)) void callGsp("einvoice_cancel", { irn: irnCancelInput, cancelReasonCode: "1", cancelRemark: "Wrong entry" }); }}
                className="rounded-lg bg-rose-600 px-4 py-2 font-semibold text-white disabled:opacity-50"
              >
                Cancel IRN on IRP
              </button>
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                  <tr><th className="px-3 py-2">Invoice</th><th className="px-3 py-2">Date</th><th className="px-3 py-2">Buyer &amp; GSTIN</th><th className="px-3 py-2 text-right">Total ₹</th><th className="px-3 py-2 text-right">Action</th></tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {salesVouchers.length === 0 ? (
                    <tr><td colSpan={5} className="px-4 py-5 text-center text-slate-400">No sales invoices in selected period.</td></tr>
                  ) : (
                    salesVouchers.map((v) => (
                      <tr key={v.id} className="hover:bg-slate-50">
                        <td className="px-3 py-2 font-mono font-bold text-[#4c3cce]">{v.voucher_number}</td>
                        <td className="px-3 py-2 font-mono">{v.posting_date}</td>
                        <td className="px-3 py-2 font-semibold">{v.party_name} <span className="font-mono text-[10px] text-slate-500">{v.party_gstin}</span></td>
                        <td className="px-3 py-2 text-right font-mono font-bold">₹{fmt(Number(v.total_amount || 0))}</td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              const buyer = parties.find(
                                (p) =>
                                  (v.party_gstin && p.gstin?.toUpperCase() === v.party_gstin.toUpperCase()) ||
                                  p.name.trim().toLowerCase() === v.party_name.trim().toLowerCase()
                              );
                              const taxAmt = Number(v.taxable_amount || 0);
                              const gstAmt = Number(v.gst_amount || 0);
                              const impliedRate = taxAmt > 0 ? Number(((gstAmt / taxAmt) * 100).toFixed(2)) : 0;
                              void callGsp("einvoice_generate", {
                                voucherId: v.id,
                                docType: v.voucher_type === "CREDIT_NOTE" ? "CRN" : v.voucher_type === "DEBIT_NOTE" ? "DBN" : "INV",
                                docNo: sanitizeNicDocNo(v.voucher_number) || v.voucher_number,
                                docDate: toDmyDateIst(v.posting_date),
                                fromTrdName: currentEntity?.name || "",
                                fromAddr1: currentEntity?.address || "",
                                fromPlace: currentEntity?.branch_name || indianPincodeToState(currentEntity?.pincode || fromPincode)?.stateName || "",
                                fromPincode: normalizePincode(v.from_pincode || currentEntity?.pincode || fromPincode),
                                toGstin: v.party_gstin || buyer?.gstin || "",
                                toTrdName: v.party_name,
                                toAddr1: buyer?.address || "",
                                toPlace: buyer?.state || v.place_of_supply || "",
                                toPincode: normalizePincode(v.to_pincode || buyer?.pincode || toPincode),
                                taxableAmount: taxAmt,
                                gstRate: impliedRate,
                                totInvValue: Number(v.total_amount || 0),
                              });
                            }}
                            className="rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                          >
                            {v.irn_no ? "IRN Saved ✓" : "Generate IRN"}
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          )}
        </div>
        );
      })()}

      {/* ==================== 6B. PORTAL API HUB (NOTICES | ALL 6 LEDGERS | CHALLANS | REFUNDS) ==================== */}
      {section === "portal_hub" && (
        <GstPortalApiHub
          tenantId={tenantId}
          entity={currentEntity}
          vouchers={livePeriodVouchers ?? vouchers}
          retPeriod={retPeriod}
          testMode={testMode}
          onCallGsp={callGsp}
          onStatus={onStatus}
          onError={onError}
        />
      )}

      {/* ==================== 7. OTHER UTILITIES ==================== */}
      {section === "verify_rules" && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-3">
            <h3 className="text-sm font-bold text-slate-900">GSTIN Verification (<code className="font-mono text-xs bg-slate-100 px-1 rounded">GET /v1/gstin/{'{gstin}'}</code>)</h3>
            <div className="flex gap-2">
              <div className="flex-1">
                <GstSmartInput value={gstinVerifyInput} knownParties={parties} onChange={(v) => setGstinVerifyInput(v)} placeholder="Type State+PAN (auto 1Z/2Z+Check)" className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono uppercase text-xs" />
              </div>
              <button type="button" disabled={busy} onClick={() => handleLookupGstin("api")} className="rounded-lg bg-[#4c3cce] px-3 py-2 font-semibold text-white">Verify Live</button>
            </div>
            {gstinVerifyResult && (
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1">
                <div className="font-bold">{String(gstinVerifyResult.tradeName || gstinVerifyResult.legalName || gstinVerifyInput)}</div>
                <div className="text-slate-600">{String(gstinVerifyResult.address || "")}</div>
                <div className="text-emerald-700 font-semibold">{String(gstinVerifyResult.status || gstinVerifyResult.error || "")}</div>
              </div>
            )}
          </div>
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-2.5">
            <h3 className="text-sm font-bold text-slate-900">Extra Official gstinapi.in v1.2.0 Tools (70-Endpoint Spec)</h3>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              <button type="button" disabled={busy} onClick={() => callGsp("gstin_complete_profile", { gstin: gstinVerifyInput || currentEntity?.gstin })} className="rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-2 font-semibold text-[#4c3cce] text-left">
                Complete Profile Bundle
              </button>
              <button type="button" disabled={busy} onClick={() => callGsp("pan_gstins", { pan: currentEntity?.pan_number || (currentEntity?.gstin || "").slice(2, 12) })} className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 font-semibold text-slate-800 text-left">
                PAN → All GSTINs
              </button>
              <button type="button" disabled={busy} onClick={() => callGsp("api_stats")} className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 font-semibold text-slate-800 text-left">
                API Quota / Usage
              </button>
              <button type="button" disabled={busy} onClick={() => callGsp("watchlists_list")} className="rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-2 font-semibold text-emerald-900 text-left">
                Vendor Watchlists
              </button>
              <button type="button" disabled={busy} onClick={() => callGsp("ims_fetch", { retPeriod, endpoint: "invoices", section: "B2B" })} className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-2 font-semibold text-sky-900 text-left">
                Fetch IMS Invoices
              </button>
              <button type="button" disabled={busy} onClick={() => callGsp("gstr1a_fetch", { retPeriod, table: "b2b" })} className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 font-semibold text-amber-900 text-left">
                Fetch GSTR-1A
              </button>
              <button type="button" disabled={busy} onClick={() => {
                setToolPrompt({ action: "udyam_verify", label: "Verify Udyam MSME Registration No.", field: "regNo", placeholder: "e.g. UDYAM-DL-01-0001234" });
                setToolPromptValue("");
              }} className="rounded-lg border border-purple-200 bg-purple-50 px-2.5 py-2 font-semibold text-purple-900 text-left">
                Verify Udyam MSME
              </button>
              <button type="button" disabled={busy} onClick={() => {
                setToolPrompt({ action: "company_cin_verify", label: "Verify MCA CIN", field: "cin", placeholder: "e.g. U72900DL2020PTC123456" });
                setToolPromptValue("");
              }} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-semibold text-slate-900 text-left">
                Verify MCA CIN
              </button>
              <button type="button" disabled={busy} onClick={() => {
                setToolPrompt({ action: "hsn_lookup", label: "Lookup HSN / SAC Code", field: "code", placeholder: "e.g. 8471" });
                setToolPromptValue("");
              }} className="rounded-lg border border-slate-300 bg-white px-2.5 py-2 font-semibold text-slate-900 text-left">
                Lookup HSN / SAC
              </button>
            </div>
            {toolPrompt && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const val = toolPromptValue.trim();
                  if (!val) return;
                  void callGsp(toolPrompt.action, { [toolPrompt.field]: val });
                  setToolPrompt(null);
                  setToolPromptValue("");
                }}
                className="flex flex-wrap items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 p-2.5"
              >
                <span className="text-[11px] font-semibold text-slate-800">{toolPrompt.label}</span>
                <input
                  autoFocus
                  value={toolPromptValue}
                  onChange={(e) => setToolPromptValue(e.target.value.toUpperCase())}
                  placeholder={toolPrompt.placeholder}
                  className="flex-1 min-w-[180px] rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase text-[11px]"
                />
                <button
                  type="submit"
                  disabled={busy || !toolPromptValue.trim()}
                  className="rounded bg-[#4c3cce] px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
                >
                  Run Lookup
                </button>
                <button
                  type="button"
                  onClick={() => { setToolPrompt(null); setToolPromptValue(""); }}
                  className="rounded border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-600"
                >
                  Cancel
                </button>
              </form>
            )}
            <div className="pt-2 border-t border-slate-100 flex flex-wrap gap-2">
              {[
                { name: "GST Portal", url: "https://services.gst.gov.in/services/login" },
                { name: "E-Invoice IRP", url: "https://einvoice1.gst.gov.in/" },
                { name: "E-Way Bill", url: "https://ewaybillgst.gov.in/" },
                { name: "MCA V3", url: "https://www.mca.gov.in/" },
              ].map((p) => (
                <a key={p.name} href={p.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-2 py-1 text-[10px] font-semibold text-[#4c3cce]">
                  {p.name} <ExternalLink className="h-2.5 w-2.5" />
                </a>
              ))}
              <button type="button" disabled={busy} onClick={onArchiveAuditPack} className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-white px-2 py-1 text-[10px] font-semibold text-[#4c3cce]">
                <Download className="h-3 w-3" /> Archive S3 GST Pack {lastS3Url ? "(Saved ✓)" : ""}
              </button>
            </div>
          </div>
        </div>
      )}

      {apiFeedback && (() => {
        const isApiErr = Boolean(
          apiFeedback.ok === false ||
            (typeof apiFeedback.error === "string" && apiFeedback.error.trim().length > 0) ||
            (apiFeedback.error && typeof apiFeedback.error === "object")
        );
        return (
          <div className={`rounded-xl border p-3 text-xs ${isApiErr ? "bg-rose-50 border-rose-300" : "bg-white border-slate-200"}`}>
            <div className="flex items-center justify-between gap-2">
              <span className={`font-semibold flex items-center gap-1.5 ${isApiErr ? "text-rose-800" : "text-emerald-700"}`}>
                {isApiErr ? <AlertTriangle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
                {isApiErr
                  ? `API Error: ${String(
                      typeof apiFeedback.error === "string"
                        ? apiFeedback.error
                        : (apiFeedback.gspResponse as Record<string, unknown> | undefined)?.message || "Request failed"
                    )}`
                  : "Latest API Response Ready"}
              </span>
              <button type="button" onClick={() => setShowRawDebug((v) => !v)} className="text-[#4c3cce] font-semibold hover:underline shrink-0">
                {showRawDebug ? "Hide API JSON" : "View API JSON"}
              </button>
            </div>
            {showRawDebug && (
              <pre className={`mt-2 max-h-48 overflow-auto rounded-lg bg-slate-900 p-3 text-[11px] ${isApiErr ? "text-rose-300" : "text-emerald-300"}`}>
                {JSON.stringify(apiFeedback, null, 2)}
              </pre>
            )}
          </div>
        );
      })()}
      <UniversalReportDrilldownModal
        tenantId={tenantId}
        target={drillTarget}
        onClose={() => setDrillTarget(null)}
      />
    </div>
  );
}
