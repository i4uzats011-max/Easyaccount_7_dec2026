"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import {
  Archive,
  ArrowLeftRight,
  Building2,
  Calculator,
  CalendarCheck2,
  CheckCircle2,
  Copy,
  Download,
  FileCode2,
  FileWarning,
  FolderLock,
  HardDrive,
  History,
  Landmark,
  Layers,
  Mail,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type { Entity, Voucher } from "@/db/schema";
import { parseEntityFeatures } from "@/lib/features";
import {
  CLIENT_LETTER_TEMPLATES,
  COMPLIANCE_SERVICE_CATALOG,
  DEFAULT_COMPLIANCE_PROFILE,
  ROC_FORMS_CATALOG,
  buildCmaForm1To5WorkbookXml,
  buildXbrlTaxonomyPayload,
  computeCmaProjection,
  computeCompanyProfileApplicability,
  renderClientLetter,
  type ClientTaskRecord,
  type CmaInput,
  type ComplianceServiceKey,
  type ComplianceSuiteProfile,
  type DashboardMode,
  type DataTransferReceipt,
  type DmsDocRecord,
  type LauncherTileKey,
  type RocFilingRecord,
  type ServiceTaxRecord,
  type SftCandidateRow,
  type VatReturnRecord,
} from "@/lib/compliance-suite";
import {
  AuditVerifierChkPanel,
  CloudSpacePanel,
  DmsVaultPanel,
  LegacyServiceTaxPanel,
  LegacyVatPanel,
  type AuditChecksSummary,
  type StorageStats,
} from "./SuiteExtraModules";
import { TaxPracticeWorkbench } from "./TaxPracticeWorkbench";
import { PracticeHomeShell, type PracticeSetupConfig } from "./PracticeHomeShell";
import type { AssesseeClientRecord, EProceedingRecord } from "@/lib/tax-workbench";

export type SuiteTab = "home" | "clients" | "roc" | "cma" | "sft" | "xbrl" | "tasks" | "letters" | "dms" | "chk" | "vat" | "serve" | "space";

function fmt(n: number) {
  return (Number(n) || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function downloadFile(filename: string, content: string, mime = "application/json") {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface ComplianceSuiteHubProps {
  tenantId: string;
  entity: Entity | null;
  vouchers: Voucher[];
  totalRevenue?: number;
  totalExpenses?: number;
  totalAssets?: number;
  totalLiabilities?: number;
  totalEquity?: number;
  netProfit?: number;
  initialSubTab?: SuiteTab;
  onNavigateModule: (moduleKey: ComplianceServiceKey | "payroll" | "bank" | "parties" | "resources") => void;
  onProfileChange?: (profile: ComplianceSuiteProfile) => void;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}

export function ComplianceSuiteHub({
  tenantId,
  entity,
  vouchers,
  totalRevenue = 0,
  totalExpenses = 0,
  totalAssets = 0,
  totalLiabilities = 0,
  totalEquity = 0,
  netProfit = 0,
  initialSubTab,
  onNavigateModule,
  onProfileChange,
  onStatus,
  onError,
}: ComplianceSuiteHubProps) {
  const [subTab, setSubTab] = useState<SuiteTab>(initialSubTab || "home");
  useEffect(() => {
    if (initialSubTab) setSubTab(initialSubTab);
  }, [initialSubTab]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [profile, setProfile] = useState<ComplianceSuiteProfile>(DEFAULT_COMPLIANCE_PROFILE);
  const [rocFilings, setRocFilings] = useState<RocFilingRecord[]>([]);
  const [transfers, setTransfers] = useState<DataTransferReceipt[]>([]);
  const [tasks, setTasks] = useState<ClientTaskRecord[]>([]);
  const [dmsDocs, setDmsDocs] = useState<DmsDocRecord[]>([]);
  const [vatReturns, setVatReturns] = useState<VatReturnRecord[]>([]);
  const [serviceTaxReturns, setServiceTaxReturns] = useState<ServiceTaxRecord[]>([]);
  const [assessees, setAssessees] = useState<AssesseeClientRecord[]>([]);
  const [activeClientId, setActiveClientId] = useState<string>("");
  const activeClient = useMemo(
    () => assessees.find((a) => a.id === activeClientId) || null,
    [assessees, activeClientId]
  );
  const effectiveEntityName = activeClient?.name || entity?.name || "Company Name";
  const effectivePan = activeClient?.pan || entity?.pan_number || "PAN_PENDING";
  const [eProceedings, setEProceedings] = useState<EProceedingRecord[]>([]);
  const [practiceSetup, setPracticeSetup] = useState<PracticeSetupConfig>({
    defaultYear: "AY_2026_27",
    auditorFirm: "",
    auditorMemNo: "",
    auditorFrn: "",
    trpName: "",
    trpId: "",
    officeEmail: "",
    officePhone: "",
  });
  const [storageStats, setStorageStats] = useState<StorageStats | null>(null);
  const [auditChecks, setAuditChecks] = useState<AuditChecksSummary | null>(null);
  const [sftRows, setSftRows] = useState<SftCandidateRow[]>([]);
  const [sftExposure, setSftExposure] = useState(0);
  const [scannedCount, setScannedCount] = useState(0);

  // Tasks & Statutory Calendar form
  const [taskFilter, setTaskFilter] = useState<"ALL" | "OPEN" | "IN_PROGRESS" | "DONE">("ALL");
  const [taskTitle, setTaskTitle] = useState("");
  const [taskCategory, setTaskCategory] = useState<ClientTaskRecord["category"]>("GST");
  const [taskDueDate, setTaskDueDate] = useState("2026-10-31");
  const [taskAssignee, setTaskAssignee] = useState("CA Team");
  const [taskPriority, setTaskPriority] = useState<ClientTaskRecord["priority"]>("HIGH");
  const [taskRemarks, setTaskRemarks] = useState("");

  // Client Letters state
  const [selectedLetterId, setSelectedLetterId] = useState<string>(CLIENT_LETTER_TEMPLATES[0].id);
  const [letterFy, setLetterFy] = useState("2025-26");
  const [letterSubject, setLetterSubject] = useState("");
  const [letterBody, setLetterBody] = useState("");
  const [copiedLetter, setCopiedLetter] = useState(false);

  // Authenticated Data Transfer form
  const [txSource, setTxSource] = useState<"ERP_BOOKS" | ComplianceServiceKey>("ERP_BOOKS");
  const [txTarget, setTxTarget] = useState<ComplianceServiceKey>("gst");

  // ROC Filing form
  const [rocFormCode, setRocFormCode] = useState("AOC-4");
  const [rocFy, setRocFy] = useState("2025-26");
  const [rocDueDate, setRocDueDate] = useState("2026-10-30");
  const [rocSrn, setRocSrn] = useState("");
  const [rocStatus, setRocStatus] = useState<RocFilingRecord["status"]>("PENDING");
  const [rocRemarks, setRocRemarks] = useState("");

  // CMA Data form (pre-filled from live books when > 0)
  const [cmaInput, setCmaInput] = useState<CmaInput>(() => ({
    baseYearLabel: "2025-26",
    revenue: Math.max(0, Number(totalRevenue.toFixed(2))) || 5000000,
    cogs: Math.max(0, Number((totalExpenses * 0.7).toFixed(2))) || 3000000,
    opex: Math.max(0, Number((totalExpenses * 0.3).toFixed(2))) || 1000000,
    depreciation: 200000,
    interest: 120000,
    taxRatePct: 25,
    currentAssets: Math.max(0, Number((totalAssets * 0.6).toFixed(2))) || 2000000,
    currentLiabilitiesExclBank: Math.max(0, Number((totalLiabilities * 0.4).toFixed(2))) || 800000,
    termDebt: Math.max(0, Number((totalLiabilities * 0.3).toFixed(2))) || 1000000,
    netWorth: Math.max(100000, Number(totalEquity.toFixed(2))) || 1500000,
    revenueGrowthPct: 15,
    workingCapitalReqPct: 25,
  }));

  // XBRL Config
  const [xbrlStd, setXbrlStd] = useState<"IND_AS" | "ICAI_AS">("ICAI_AS");
  const [xbrlCin, setXbrlCin] = useState(entity?.pan_number || "");
  const [xbrlFy, setXbrlFy] = useState("2026-03-31");

  const cmaRows = useMemo(() => computeCmaProjection(cmaInput), [cmaInput]);
  const entityFeatures = useMemo(() => parseEntityFeatures(entity?.feature_flags), [entity?.feature_flags]);
  const applicability = useMemo(
    () =>
      computeCompanyProfileApplicability({
        constitution: entityFeatures.legalConstitution || "PROPRIETORSHIP",
        isGstRegistered: Boolean(entity?.is_gst_registered),
        tdsEnabled: Boolean(entityFeatures.tds),
        importExportEnabled: Boolean(entityFeatures.importExport),
      }),
    [entityFeatures.legalConstitution, entityFeatures.tds, entityFeatures.importExport, entity?.is_gst_registered]
  );
  const xbrlPreview = useMemo(
    () =>
      buildXbrlTaxonomyPayload({
        entityName: entity?.name || "Company",
        cinOrPan: xbrlCin || entity?.pan_number || "PENDING_CIN",
        fyLabel: xbrlFy,
        standard: xbrlStd,
        assetsTotal: totalAssets,
        liabilitiesTotal: totalLiabilities,
        equityTotal: totalEquity,
        revenueTotal: totalRevenue,
        netProfit,
      }),
    [entity?.name, entity?.pan_number, xbrlCin, xbrlFy, xbrlStd, totalAssets, totalLiabilities, totalEquity, totalRevenue, netProfit]
  );

  const loadSuite = useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    try {
      const ent = entity?.id ? `&entityId=${encodeURIComponent(entity.id)}` : "";
      const res = await fetch(`/api/compliance/suite?tenantId=${encodeURIComponent(tenantId)}${ent}`);
      const json = await res.json();
      if (res.ok && json.store) {
        if (json.store.profile) {
          setProfile(json.store.profile);
          onProfileChange?.(json.store.profile);
        }
        setRocFilings(Array.isArray(json.store.rocFilings) ? json.store.rocFilings : []);
        setTransfers(Array.isArray(json.store.transfers) ? json.store.transfers : []);
        setTasks(Array.isArray(json.store.tasks) ? json.store.tasks : []);
        setDmsDocs(Array.isArray(json.store.dmsDocs) ? json.store.dmsDocs : []);
        setVatReturns(Array.isArray(json.store.vatReturns) ? json.store.vatReturns : []);
        setServiceTaxReturns(Array.isArray(json.store.serviceTaxReturns) ? json.store.serviceTaxReturns : []);
        setAssessees(Array.isArray(json.store.assessees) ? json.store.assessees : []);
        setEProceedings(Array.isArray(json.store.eProceedings) ? json.store.eProceedings : []);
        if (json.store.practiceSetup) setPracticeSetup(json.store.practiceSetup);
        if (json.storageStats) setStorageStats(json.storageStats);
        if (json.auditChecks) setAuditChecks(json.auditChecks);
        setSftRows(Array.isArray(json.sft?.rows) ? json.sft.rows : []);
        setSftExposure(Number(json.sft?.totalExposure || 0));
        setScannedCount(Number(json.postedVouchersScanned || 0));
      }
    } catch {
      // keep existing state
    } finally {
      setLoading(false);
    }
  }, [tenantId, entity?.id, onProfileChange]);

  useEffect(() => {
    void loadSuite();
  }, [loadSuite]);

  useEffect(() => {
    const tpl = CLIENT_LETTER_TEMPLATES.find((t) => t.id === selectedLetterId) || CLIENT_LETTER_TEMPLATES[0];
    const rendered = renderClientLetter(tpl, {
      entityName: effectiveEntityName,
      pan: effectivePan,
      gstin: entity?.gstin || "UNREGISTERED",
      fy: letterFy,
    });
    setLetterSubject(rendered.subject);
    setLetterBody(rendered.body);
  }, [selectedLetterId, letterFy, effectiveEntityName, effectivePan, entity?.gstin]);

  async function handleSaveTask(e: React.FormEvent) {
    e.preventDefault();
    if (!taskTitle.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_task",
          tenantId,
          title: activeClient ? `[${activeClient.codeNo}] ${taskTitle.trim()}` : taskTitle.trim(),
          category: taskCategory,
          dueDate: taskDueDate,
          assignee: taskAssignee,
          priority: taskPriority,
          status: "OPEN",
          remarks: taskRemarks,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to save task");
      setTasks(Array.isArray(json.store?.tasks) ? json.store.tasks : []);
      setTaskTitle("");
      setTaskRemarks("");
      onStatus(`Task "${taskTitle.trim()}" saved.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save task");
    } finally {
      setBusy(false);
    }
  }

  async function handleCycleTaskStatus(t: ClientTaskRecord) {
    const nextStatus: ClientTaskRecord["status"] =
      t.status === "OPEN" ? "IN_PROGRESS" : t.status === "IN_PROGRESS" ? "DONE" : "OPEN";
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_task",
          tenantId,
          id: t.id,
          title: t.title,
          category: t.category,
          dueDate: t.dueDate,
          assignee: t.assignee,
          priority: t.priority,
          status: nextStatus,
          remarks: t.remarks,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Update failed");
      setTasks(Array.isArray(json.store?.tasks) ? json.store.tasks : []);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Update failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteTask(id: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_task", tenantId, id }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Delete failed");
      setTasks(Array.isArray(json.store?.tasks) ? json.store.tasks : []);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleSeedCalendar() {
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "seed_statutory_calendar",
          tenantId,
          fyStartYear: 2026,
          constitution: applicability.constitution,
          isGstRegistered: applicability.isGstRegistered,
          tdsEnabled: applicability.tdsEnabled,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Calendar seed failed");
      setTasks(Array.isArray(json.store?.tasks) ? json.store.tasks : []);
      onStatus(`FY 2026-27 Statutory Calendar loaded for ${applicability.constitution} (${applicability.applicableItrForm}).`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Calendar seed failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyLetter() {
    try {
      await navigator.clipboard.writeText(`Subject: ${letterSubject}\n\n${letterBody}`);
      setCopiedLetter(true);
      onStatus("Client letter copied to clipboard.");
      setTimeout(() => setCopiedLetter(false), 1800);
    } catch {
      onError("Clipboard copy failed — use Download .txt instead.");
    }
  }

  async function saveProfile(nextMode: DashboardMode, nextServices: ComplianceServiceKey[]) {
    if (nextServices.length === 0) {
      onError("Select at least one service for this workspace profile.");
      return;
    }
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_profile",
          tenantId,
          mode: nextMode,
          services: nextServices,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Failed to save profile");
      setProfile(json.store.profile);
      onProfileChange?.(json.store.profile);
      onStatus(`Workspace profile saved: ${nextMode === "COMPLIANCE_SUITE" ? "Standalone Compliance Suite" : "Full ERP"} (${nextServices.length} modules enabled).`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save profile");
    } finally {
      setBusy(false);
    }
  }

  function toggleService(key: ComplianceServiceKey) {
    const exists = profile.services.includes(key);
    const next = exists ? profile.services.filter((k) => k !== key) : [...profile.services, key];
    if (next.length === 0) return;
    void saveProfile(profile.mode, next);
  }

  async function handleAuthenticatedTransfer() {
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "authenticated_transfer",
          tenantId,
          entityId: entity?.id || "",
          sourceModule: txSource,
          targetModule: txTarget,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Transfer failed");
      setTransfers(Array.isArray(json.store?.transfers) ? json.store.transfers : []);
      onStatus(`Authenticated Transfer complete (${json.receipt.checksumSha256}): ${json.receipt.summary}`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Transfer failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveRoc(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_roc_filing",
          tenantId,
          formCode: rocFormCode,
          fy: rocFy,
          dueDate: rocDueDate,
          srn: rocSrn,
          status: rocStatus,
          remarks: rocRemarks,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "ROC save failed");
      setRocFilings(Array.isArray(json.store?.rocFilings) ? json.store.rocFilings : []);
      setRocSrn("");
      setRocRemarks("");
      onStatus(`ROC ${rocFormCode} (${rocFy}) saved & audit-logged.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "ROC save failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteRoc(id: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_roc_filing", tenantId, id }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Delete failed");
      setRocFilings(Array.isArray(json.store?.rocFilings) ? json.store.rocFilings : []);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveCma() {
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_cma_projection",
          tenantId,
          entityId: entity?.id || "",
          input: cmaInput,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "CMA save failed");
      onStatus(`CMA 5-year bank projection saved (${json.snapshot.id}).`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "CMA save failed");
    } finally {
      setBusy(false);
    }
  }

  const enabledCatalog = COMPLIANCE_SERVICE_CATALOG.filter((s) => profile.services.includes(s.key));

  return (
    <div className="space-y-4 pb-24 text-xs">
      {/* Header & Mode Switcher */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 text-[#4c3cce]" />
              CA Compliance Suite &amp; Service Profile Hub
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Entity: <strong className="text-slate-700">{effectiveEntityName}</strong> •{" "}
              <span className="font-semibold text-[#4c3cce]">{applicability.summaryNote}</span>
              {applicability.editLogMandatory ? " • 🔒 Rule 11(g) Edit Log Mandatory" : ""}
            </p>
            {assessees.length > 0 && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="font-semibold text-slate-500">Active Client Context:</span>
                <select
                  value={activeClientId}
                  onChange={(e) => setActiveClientId(e.target.value)}
                  aria-label="Select active client"
                  className="rounded-lg border border-indigo-200 bg-indigo-50/70 px-2 py-0.5 font-semibold text-[#4c3cce]"
                >
                  <option value="">Default Company ({entity?.name || "Workspace"})</option>
                  {assessees.filter((a) => !a.isDeactive).map((a) => (
                    <option key={a.id} value={a.id}>#{a.codeNo} — {a.name} ({a.clientGroup})</option>
                  ))}
                </select>
                {activeClient && (
                  <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                    Auto-fills Letters, Tasks &amp; DMS
                  </span>
                )}
              </div>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveProfile("FULL_ERP", profile.services)}
              className={`rounded-lg px-3 py-1.5 font-bold border transition ${
                profile.mode === "FULL_ERP"
                  ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                  : "bg-slate-50 text-slate-700 border-slate-300"
              }`}
            >
              Full ERP Mode
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => void saveProfile("COMPLIANCE_SUITE", profile.services)}
              className={`rounded-lg px-3 py-1.5 font-bold border transition ${
                profile.mode === "COMPLIANCE_SUITE"
                  ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                  : "bg-slate-50 text-slate-700 border-slate-300"
              }`}
            >
              Compliance Suite Only
            </button>
            <button
              type="button"
              onClick={() => void loadSuite()}
              disabled={loading}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700"
            >
              <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} /> Sync
            </button>
          </div>
        </div>

        {/* Service Profile Selector Chips */}
        <div className="flex flex-wrap gap-1.5 pt-1">
          {COMPLIANCE_SERVICE_CATALOG.map((svc) => {
            const on = profile.services.includes(svc.key);
            return (
              <button
                key={svc.key}
                type="button"
                disabled={busy}
                onClick={() => toggleService(svc.key)}
                title={svc.description}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-bold transition ${
                  on
                    ? "border-indigo-300 bg-indigo-50 text-[#4c3cce]"
                    : "border-slate-200 bg-slate-50 text-slate-400 line-through"
                }`}
              >
                <CheckCircle2 className={`h-3 w-3 ${on ? "text-emerald-600" : "text-slate-300"}`} />
                {svc.shortLabel}
              </button>
            );
          })}
        </div>

        {/* Sub-Tabs */}
        <div className="flex flex-wrap gap-1.5 bg-slate-100 p-1 rounded-lg">
          {(
            [
              ["home", "17-App Launcher", ArrowLeftRight],
              ["clients", `Client Desk (${assessees.length})`, ShieldCheck],
              ["tasks", `Tasks (${tasks.length})`, CalendarCheck2],
              ["letters", "Letters", Mail],
              ["dms", `DMS (${dmsDocs.length})`, FolderLock],
              ["chk", "Chk Verifier", ShieldCheck],
              ["roc", `ROC (${rocFilings.length})`, Building2],
              ["cma", "CMA", Calculator],
              ["sft", `SFT (${sftRows.length})`, FileWarning],
              ["xbrl", "XBRL", FileCode2],
              ["vat", `VAT (${vatReturns.length})`, History],
              ["serve", `Serve ST-3 (${serviceTaxReturns.length})`, Archive],
              ["space", "Space", HardDrive],
            ] as const
          ).map(([id, lbl, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubTab(id)}
              className={`inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 font-semibold transition ${
                subTab === id ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Icon className="h-3.5 w-3.5 shrink-0" />
              <span>{lbl}</span>
            </button>
          ))}
        </div>
      </div>

      {/* ==================== HOME & AUTHENTICATED DATA TRANSFER ==================== */}
      {subTab === "home" && (
        <div className="space-y-4">
          <PracticeHomeShell
            tenantId={tenantId}
            applicability={applicability}
            assesseesCount={assessees.length}
            tasks={tasks}
            practiceSetup={practiceSetup}
            busy={busy}
            setBusy={setBusy}
            onSelectTile={(tile: LauncherTileKey) => {
              if (tile === "roc" || tile === "cma" || tile === "sft" || tile === "xbrl" || tile === "dms" || tile === "chk" || tile === "vat" || tile === "serve" || tile === "space") {
                setSubTab(tile);
              } else if (tile === "tax" || tile === "as26") {
                onNavigateModule("itr");
              } else if (tile === "tds") {
                onNavigateModule("tds");
              } else if (tile === "gst") {
                onNavigateModule("gst");
              } else if (tile === "bal") {
                onNavigateModule("audit");
              } else if (tile === "pay") {
                onNavigateModule("payroll");
              } else if (tile === "brs") {
                onNavigateModule("bank");
              } else {
                onNavigateModule("erp");
              }
            }}
            onOpenTab={(t) => setSubTab(t)}
            onNavigateModule={onNavigateModule}
            onSetupSaved={setPracticeSetup}
            onStatus={onStatus}
            onError={onError}
          />

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {enabledCatalog.map((svc) => {
              const isApp = applicability.applicableServices[svc.key];
              return (
              <div key={svc.key} className={`bg-white border rounded-xl p-4 shadow-sm flex flex-col justify-between gap-3 ${isApp ? "border-slate-200" : "border-slate-200/70 bg-slate-50/70 opacity-75"}`}>
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-slate-900 text-xs">{svc.label}</span>
                    <div className="flex items-center gap-1 shrink-0">
                      <span className={`rounded px-1.5 py-0.5 text-[9px] font-bold border ${isApp ? "bg-emerald-50 border-emerald-200 text-emerald-700" : "bg-slate-100 border-slate-200 text-slate-500"}`}>
                        {isApp ? "APPLICABLE" : "N/A"}
                      </span>
                      <span className="rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 text-[9px] font-bold text-[#4c3cce]">
                        {svc.badge}
                      </span>
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-500 mt-1">{svc.description}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (svc.key === "roc" || svc.key === "cma" || svc.key === "sft" || svc.key === "xbrl") {
                      setSubTab(svc.key);
                    } else {
                      onNavigateModule(svc.key);
                    }
                  }}
                  className="self-start rounded-lg bg-[#4c3cce] px-3 py-1.5 text-[11px] font-bold text-white hover:bg-[#3f31b8]"
                >
                  Open {svc.shortLabel} →
                </button>
              </div>
              );
            })}
          </div>

          {/* Authenticated Inter-Module Data Transfer Bridge */}
          <div className="bg-white border border-indigo-200 rounded-xl p-4 shadow-sm space-y-3">
            <div>
              <h4 className="font-bold text-slate-900 flex items-center gap-1.5">
                <ArrowLeftRight className="h-4 w-4 text-[#4c3cce]" />
                Authenticated Inter-Module Data Transfer Bridge (SHA-256 Receipt + Audit Log)
              </h4>
              <p className="text-[11px] text-slate-500">
                Requires authenticated session + posting permission. Every pull/push generates a SHA-256 checksum receipt &amp; logs in the tamper-evident audit trail ({vouchers.length} vouchers in scope).
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={txSource}
                onChange={(e) => setTxSource(e.target.value as typeof txSource)}
                aria-label="Source module"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold"
              >
                <option value="ERP_BOOKS">ERP Books (Posted Vouchers)</option>
                {COMPLIANCE_SERVICE_CATALOG.map((s) => (
                  <option key={s.key} value={s.key}>{s.shortLabel} Module</option>
                ))}
              </select>
              <span className="font-bold text-slate-400">→</span>
              <select
                value={txTarget}
                onChange={(e) => setTxTarget(e.target.value as ComplianceServiceKey)}
                aria-label="Target module"
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold"
              >
                {COMPLIANCE_SERVICE_CATALOG.map((s) => (
                  <option key={s.key} value={s.key}>{s.shortLabel} Module</option>
                ))}
              </select>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleAuthenticatedTransfer()}
                className="rounded-lg bg-emerald-600 px-3.5 py-1.5 font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                {busy ? "Signing..." : "Execute Authenticated Transfer"}
              </button>
            </div>
            {transfers.length > 0 && (
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-[11px]">
                  <thead className="bg-slate-50 border-b text-slate-600 text-left">
                    <tr>
                      <th className="py-1.5 px-2.5">Time</th>
                      <th className="py-1.5 px-2.5">Route</th>
                      <th className="py-1.5 px-2.5 text-right">Records</th>
                      <th className="py-1.5 px-2.5">SHA-256 Receipt</th>
                      <th className="py-1.5 px-2.5">Actor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {transfers.slice(0, 10).map((t) => (
                      <tr key={t.id}>
                        <td className="py-1.5 px-2.5 text-[10px]">{new Date(t.transferredAt).toLocaleString("en-IN")}</td>
                        <td className="py-1.5 px-2.5 font-bold text-[#4c3cce]">{t.sourceModule} → {t.targetModule.toUpperCase()}</td>
                        <td className="py-1.5 px-2.5 text-right">{t.recordCount}</td>
                        <td className="py-1.5 px-2.5 text-emerald-700">{t.checksumSha256}</td>
                        <td className="py-1.5 px-2.5 font-sans text-slate-600">{t.initiatedBy}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ==================== ROC / MCA COMPLIANCE ==================== */}
      {subTab === "roc" && (
        <div className="space-y-4">
          <form onSubmit={handleSaveRoc} className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
            <h4 className="font-bold text-slate-900">Record ROC / MCA Filing (AOC-4, MGT-7/7A, DIR-3 KYC, ADT-1, DPT-3, MSME-1)</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2">
              <select value={rocFormCode} onChange={(e) => setRocFormCode(e.target.value)} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono font-bold">
                {ROC_FORMS_CATALOG.map((f) => <option key={f.code} value={f.code}>{f.code}</option>)}
              </select>
              <input value={rocFy} onChange={(e) => setRocFy(e.target.value)} placeholder="FY (2025-26)" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <input type="date" value={rocDueDate} onChange={(e) => setRocDueDate(e.target.value)} aria-label="ROC Due Date" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
              <input value={rocSrn} onChange={(e) => setRocSrn(e.target.value)} placeholder="MCA SRN (optional)" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono uppercase" />
              <select value={rocStatus} onChange={(e) => setRocStatus(e.target.value as RocFilingRecord["status"])} className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-semibold">
                <option value="PENDING">PENDING</option>
                <option value="DRAFT">DRAFT</option>
                <option value="FILED">FILED</option>
                <option value="LATE_FEE">LATE_FEE</option>
              </select>
              <button type="submit" disabled={busy} className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-bold text-white hover:bg-[#3f31b8]">
                Save ROC Filing
              </button>
            </div>
            <input value={rocRemarks} onChange={(e) => setRocRemarks(e.target.value)} placeholder="Remarks (AGM date, DIN, auditor firm, MSME overdue note...)" className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5" />
          </form>

          {rocFilings.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead className="bg-slate-100 border-b text-left text-slate-700">
                  <tr>
                    <th className="py-1.5 px-2">Form</th>
                    <th className="py-1.5 px-2">FY</th>
                    <th className="py-1.5 px-2">Due Date</th>
                    <th className="py-1.5 px-2">SRN</th>
                    <th className="py-1.5 px-2">Status</th>
                    <th className="py-1.5 px-2">Remarks</th>
                    <th className="py-1.5 px-2 text-right"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {rocFilings.map((r) => (
                    <tr key={r.id}>
                      <td className="py-1.5 px-2 font-mono font-bold text-[#4c3cce]">{r.formCode}</td>
                      <td className="py-1.5 px-2 font-mono">{r.fy}</td>
                      <td className="py-1.5 px-2 font-mono whitespace-nowrap">{formatDateDdMmYy(r.dueDate)}</td>
                      <td className="py-1.5 px-2 font-mono">{r.srn || "—"}</td>
                      <td className="py-1.5 px-2"><span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${r.status === "FILED" ? "bg-emerald-100 text-emerald-800" : r.status === "LATE_FEE" ? "bg-red-100 text-red-800" : "bg-amber-100 text-amber-800"}`}>{r.status}</span></td>
                      <td className="py-1.5 px-2 text-slate-600">{r.remarks}</td>
                      <td className="py-1.5 px-2 text-right">
                        <button type="button" onClick={() => void handleDeleteRoc(r.id)} aria-label="Delete ROC filing" className="text-slate-400 hover:text-rose-600">
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm overflow-x-auto">
            <h4 className="font-bold text-slate-900 mb-2">Complete MCA / ROC Forms Reference (Companies Act, 2013)</h4>
            <table className="w-full text-[11px]">
              <thead className="bg-slate-50 border-b text-left text-slate-600">
                <tr>
                  <th className="py-1.5 px-2">Form</th>
                  <th className="py-1.5 px-2">Section</th>
                  <th className="py-1.5 px-2">Due Date Rule</th>
                  <th className="py-1.5 px-2">Applicability</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {ROC_FORMS_CATALOG.map((f) => (
                  <tr key={f.code}>
                    <td className="py-1.5 px-2 font-mono font-bold text-[#4c3cce] whitespace-nowrap">{f.code}</td>
                    <td className="py-1.5 px-2 font-mono text-slate-600 whitespace-nowrap">{f.section}</td>
                    <td className="py-1.5 px-2 whitespace-nowrap">{f.dueDateRule}</td>
                    <td className="py-1.5 px-2 text-slate-700">{f.title} — {f.applicability}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== CMA DATA (BANK LOAN PROJECTION) ==================== */}
      {subTab === "cma" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-bold text-slate-900 text-sm">CMA Data — 5-Year Projected P&amp;L, MPBF Method II &amp; DSCR (Bank Loan Appraisal)</h4>
              <p className="text-[11px] text-slate-500">Tandon Committee MPBF Method II: 75% of Current Assets minus Other Current Liabilities.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" disabled={busy} onClick={() => void handleSaveCma()} className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-bold text-white">
                Save Projection
              </button>
              <button
                type="button"
                onClick={() =>
                  downloadFile(
                    `CMA_Form_I_to_V_${cmaInput.baseYearLabel}.xls`,
                    buildCmaForm1To5WorkbookXml({
                      entityName: entity?.name || "Company",
                      panOrGstin: entity?.gstin || entity?.pan_number || "PENDING",
                      input: cmaInput,
                      rows: cmaRows,
                    }),
                    "application/vnd.ms-excel;charset=utf-8"
                  )
                }
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-700"
              >
                <Download className="h-3.5 w-3.5" /> Form I–V Excel (.xls)
              </button>
              <button type="button" onClick={() => downloadFile(`CMA_${cmaInput.baseYearLabel}.json`, JSON.stringify({ input: cmaInput, projection: cmaRows }, null, 2))} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold">
                <Download className="h-3.5 w-3.5" /> Export JSON
              </button>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-[11px]">
            {(
              [
                ["revenue", "Base Revenue ₹"],
                ["cogs", "COGS ₹"],
                ["opex", "OpEx ₹"],
                ["depreciation", "Depreciation ₹"],
                ["interest", "Interest ₹"],
                ["revenueGrowthPct", "Growth %/yr"],
                ["currentAssets", "Current Assets ₹"],
                ["currentLiabilitiesExclBank", "Other CL ₹"],
                ["termDebt", "Term Debt ₹"],
                ["netWorth", "Net Worth ₹"],
                ["taxRatePct", "Tax Rate %"],
              ] as const
            ).map(([field, lbl]) => (
              <label key={field} className="block">
                <span className="text-[10px] font-semibold text-slate-500">{lbl}</span>
                <input
                  type="number"
                  value={cmaInput[field]}
                  onChange={(e) => setCmaInput((prev) => ({ ...prev, [field]: Number(e.target.value) || 0 }))}
                  className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1 font-mono font-bold"
                />
              </label>
            ))}
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full text-[11px] font-mono">
              <thead className="bg-slate-100 border-b text-slate-700 text-right">
                <tr>
                  <th className="py-2 px-2.5 text-left font-sans">Year</th>
                  <th className="py-2 px-2.5">Revenue</th>
                  <th className="py-2 px-2.5">EBITDA</th>
                  <th className="py-2 px-2.5">PAT</th>
                  <th className="py-2 px-2.5">MPBF I</th>
                  <th className="py-2 px-2.5">MPBF II</th>
                  <th className="py-2 px-2.5">Fund Surp.</th>
                  <th className="py-2 px-2.5">BEP Rev</th>
                  <th className="py-2 px-2.5">Curr. Ratio</th>
                  <th className="py-2 px-2.5">DSCR</th>
                  <th className="py-2 px-2.5">D/E</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-right">
                {cmaRows.map((row) => (
                  <tr key={row.yearLabel}>
                    <td className="py-1.5 px-2.5 text-left font-sans font-bold text-slate-900">{row.yearLabel}</td>
                    <td className="py-1.5 px-2.5">₹{fmt(row.revenue)}</td>
                    <td className="py-1.5 px-2.5 text-emerald-700 font-bold">₹{fmt(row.ebitda)}</td>
                    <td className="py-1.5 px-2.5 font-bold">₹{fmt(row.pat)}</td>
                    <td className="py-1.5 px-2.5 text-indigo-700 font-semibold">₹{fmt(row.mpbfMethod1)}</td>
                    <td className="py-1.5 px-2.5 text-[#4c3cce] font-bold">₹{fmt(row.mpbfMethod2)}</td>
                    <td className={`py-1.5 px-2.5 font-semibold ${row.netFundSurplus >= 0 ? "text-emerald-700" : "text-rose-700"}`}>₹{fmt(row.netFundSurplus)}</td>
                    <td className="py-1.5 px-2.5 text-slate-600">₹{fmt(row.breakevenRevenue)}</td>
                    <td className={`py-1.5 px-2.5 font-bold ${row.currentRatio >= 1.33 ? "text-emerald-700" : "text-amber-700"}`}>{row.currentRatio.toFixed(2)}x</td>
                    <td className={`py-1.5 px-2.5 font-bold ${row.dscr >= 1.5 ? "text-emerald-700" : "text-amber-700"}`}>{row.dscr.toFixed(2)}x</td>
                    <td className="py-1.5 px-2.5">{row.debtEquityRatio.toFixed(2)}x</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {/* +/-10% Revenue Stress-Test Sensitivity Strip */}
          {(() => {
            const down = computeCmaProjection({ ...cmaInput, revenue: cmaInput.revenue * 0.9 })[0];
            const up = computeCmaProjection({ ...cmaInput, revenue: cmaInput.revenue * 1.1 })[0];
            const base = cmaRows[0];
            return (
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] font-mono">
                <div className="rounded-lg border border-rose-200 bg-rose-50/60 px-3 py-2">
                  <div className="font-sans text-[10px] font-bold text-rose-700">Sensitivity: −10% Revenue</div>
                  <div>PAT: <strong>₹{fmt(down?.pat ?? 0)}</strong> • DSCR: <strong>{(down?.dscr ?? 0).toFixed(2)}x</strong></div>
                </div>
                <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 px-3 py-2">
                  <div className="font-sans text-[10px] font-bold text-[#4c3cce]">Base Case (Year 1)</div>
                  <div>PAT: <strong>₹{fmt(base?.pat ?? 0)}</strong> • DSCR: <strong>{(base?.dscr ?? 0).toFixed(2)}x</strong></div>
                </div>
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-3 py-2">
                  <div className="font-sans text-[10px] font-bold text-emerald-700">Sensitivity: +10% Revenue</div>
                  <div>PAT: <strong>₹{fmt(up?.pat ?? 0)}</strong> • DSCR: <strong>{(up?.dscr ?? 0).toFixed(2)}x</strong></div>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* ==================== SFT (FORM 61A) SCANNER ==================== */}
      {subTab === "sft" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-bold text-slate-900 text-sm">SFT (Form 61A) — High-Value Cash &amp; Transaction Scanner (Sec 285BA)</h4>
              <p className="text-[11px] text-slate-500">
                Scanned <strong>{scannedCount}</strong> posted vouchers • Exposure: <strong>₹{fmt(sftExposure)}</strong> (Rule 114E cash ≥ ₹2,00,000 / aggregate ≥ ₹10,00,000).
              </p>
            </div>
            <button type="button" onClick={() => downloadFile("SFT_Form61A_Draft.json", JSON.stringify({ entity: entity?.name, scannedCount, totalExposure: sftExposure, rows: sftRows }, null, 2))} className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-bold text-[#4c3cce]">
              <Download className="h-3.5 w-3.5" /> Download 61A Draft JSON
            </button>
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-100 border-b text-left text-slate-700">
                <tr>
                  <th className="py-1.5 px-2.5">Code</th>
                  <th className="py-1.5 px-2.5">Voucher / Date</th>
                  <th className="py-1.5 px-2.5">Party</th>
                  <th className="py-1.5 px-2.5 text-right">Amount ₹</th>
                  <th className="py-1.5 px-2.5">Rule</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {sftRows.map((r, i) => (
                  <tr key={`${r.voucherId}_${i}`}>
                    <td className="py-1.5 px-2.5 font-mono font-bold text-rose-700">{r.sftCode}</td>
                    <td className="py-1.5 px-2.5 font-mono">{r.voucherType} {r.voucherNo} ({formatDateDdMmYy(r.postingDate)})</td>
                    <td className="py-1.5 px-2.5 font-semibold">{r.partyName}</td>
                    <td className="py-1.5 px-2.5 text-right font-mono font-bold">₹{fmt(r.amount)}</td>
                    <td className="py-1.5 px-2.5 text-slate-600">{r.rule}</td>
                  </tr>
                ))}
                {sftRows.length === 0 && (
                  <tr><td colSpan={5} className="py-6 text-center text-slate-400">No high-value Sec 285BA cash triggers found in scanned posted vouchers.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== XBRL (SCH-III / IND AS) ==================== */}
      {subTab === "xbrl" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
                <Landmark className="h-4 w-4 text-[#4c3cce]" />
                XBRL Taxonomy Instance Blueprint (Schedule III / Ind AS)
              </h4>
              <p className="text-[11px] text-slate-500">Clean-room blueprint exporter; validate final XML inside official MCA XBRL Validation Tool before uploading AOC-4 XBRL.</p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={() => downloadFile(`XBRL_${xbrlStd}_${xbrlFy}.xml`, xbrlPreview.xml, "application/xml")} className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-bold text-white">
                <Download className="h-3.5 w-3.5" /> Export XBRL .xml
              </button>
              <button type="button" onClick={() => downloadFile(`XBRL_${xbrlStd}_${xbrlFy}.json`, JSON.stringify(xbrlPreview.json, null, 2))} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold">
                <Download className="h-3.5 w-3.5" /> Export .json
              </button>
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <select value={xbrlStd} onChange={(e) => setXbrlStd(e.target.value as "IND_AS" | "ICAI_AS")} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold">
              <option value="ICAI_AS">I-GAAP (Sch-III Div I)</option>
              <option value="IND_AS">Ind AS (Sch-III Div II)</option>
            </select>
            <input value={xbrlCin} onChange={(e) => setXbrlCin(e.target.value.toUpperCase())} placeholder="CIN / PAN Identifier" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
            <input type="date" value={xbrlFy} onChange={(e) => setXbrlFy(e.target.value)} aria-label="XBRL FY End Date" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
          </div>
          <div className="flex flex-wrap gap-2 text-[11px] font-mono">
            <span className="rounded bg-slate-100 px-2.5 py-1">Assets: <strong>₹{fmt(totalAssets)}</strong></span>
            <span className="rounded bg-slate-100 px-2.5 py-1">Liab: <strong>₹{fmt(totalLiabilities)}</strong></span>
            <span className="rounded bg-slate-100 px-2.5 py-1">Equity: <strong>₹{fmt(totalEquity)}</strong></span>
            <span className="rounded bg-slate-100 px-2.5 py-1">Revenue: <strong>₹{fmt(totalRevenue)}</strong></span>
            <span className="rounded bg-slate-100 px-2.5 py-1">PAT: <strong>₹{fmt(netProfit)}</strong></span>
            <span className={`rounded px-2.5 py-1 font-bold flex items-center gap-1 ${Boolean(xbrlPreview.json.balanced) ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-900"}`}>
              <Layers className="h-3 w-3" /> {Boolean(xbrlPreview.json.balanced) ? "BS Balanced" : "Check BS Diff"}
            </span>
          </div>
          <pre className="max-h-60 overflow-auto rounded-lg bg-slate-950 p-3 text-[10px] font-mono text-emerald-300">
            {xbrlPreview.xml}
          </pre>
        </div>
      )}

      {/* ==================== TASKS & STATUTORY COMPLIANCE CALENDAR ==================== */}
      {subTab === "tasks" && (
        <div className="space-y-4">
          <form onSubmit={handleSaveTask} className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="font-bold text-slate-900 flex items-center gap-1.5">
                  <CalendarCheck2 className="h-4 w-4 text-[#4c3cce]" />
                  Client Tasks &amp; Statutory Compliance Calendar
                </h4>
                <p className="text-[11px] text-slate-500">Track GST, ITR, TDS, Audit, ROC &amp; SFT due dates without leaving the suite.</p>
              </div>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleSeedCalendar()}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-bold text-[#4c3cce] hover:bg-indigo-100 disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" /> Load {applicability.constitution} Calendar
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2">
              <input value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} placeholder="Task title (e.g. GSTR-3B Oct Filing)" required className="lg:col-span-2 rounded-lg border border-slate-300 px-2.5 py-1.5" />
              <select value={taskCategory} onChange={(e) => setTaskCategory(e.target.value as ClientTaskRecord["category"])} aria-label="Task category" className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-semibold">
                {["GST", "ITR", "TDS", "AUDIT", "ROC", "SFT", "CLIENT"].map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <input type="date" value={taskDueDate} onChange={(e) => setTaskDueDate(e.target.value)} aria-label="Task due date" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
              <select value={taskPriority} onChange={(e) => setTaskPriority(e.target.value as ClientTaskRecord["priority"])} aria-label="Task priority" className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-semibold">
                <option value="HIGH">HIGH</option>
                <option value="MEDIUM">MEDIUM</option>
                <option value="LOW">LOW</option>
              </select>
              <button type="submit" disabled={busy} className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-bold text-white hover:bg-[#3f31b8] disabled:opacity-50">
                Add Task
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input value={taskAssignee} onChange={(e) => setTaskAssignee(e.target.value)} placeholder="Assignee (CA Team / Partner)" className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
              <input value={taskRemarks} onChange={(e) => setTaskRemarks(e.target.value)} placeholder="Remarks / portal notes..." className="sm:col-span-2 rounded-lg border border-slate-300 px-2.5 py-1.5" />
            </div>
          </form>

          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {(["ALL", "OPEN", "IN_PROGRESS", "DONE"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setTaskFilter(f)}
                    className={`rounded-full border px-2.5 py-1 text-[10px] font-bold transition ${
                      taskFilter === f ? "border-[#4c3cce] bg-[#4c3cce] text-white" : "border-slate-200 bg-slate-50 text-slate-600"
                    }`}
                  >
                    {f.replace("_", " ")} ({f === "ALL" ? tasks.length : tasks.filter((x) => x.status === f).length})
                  </button>
                ))}
              </div>
              <span className="text-[10px] text-slate-500">Click status badge to cycle OPEN → IN PROGRESS → DONE</span>
            </div>
            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-[11px]">
                <thead className="bg-slate-50 border-b text-left text-slate-600">
                  <tr>
                    <th className="py-1.5 px-2.5">Due Date</th>
                    <th className="py-1.5 px-2.5">Cat</th>
                    <th className="py-1.5 px-2.5">Task</th>
                    <th className="py-1.5 px-2.5">Assignee</th>
                    <th className="py-1.5 px-2.5">Status</th>
                    <th className="py-1.5 px-2.5 text-right"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {tasks
                    .filter((t) => taskFilter === "ALL" || t.status === taskFilter)
                    .map((t) => (
                      <tr key={t.id} className={t.status === "DONE" ? "opacity-60" : ""}>
                        <td className="py-1.5 px-2.5 font-mono whitespace-nowrap">{formatDateDdMmYy(t.dueDate)}</td>
                        <td className="py-1.5 px-2.5"><span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce]">{t.category}</span></td>
                        <td className="py-1.5 px-2.5">
                          <div className={`font-semibold ${t.status === "DONE" ? "line-through text-slate-400" : "text-slate-900"}`}>{t.title}</div>
                          {t.remarks && <div className="text-[10px] text-slate-500">{t.remarks}</div>}
                        </td>
                        <td className="py-1.5 px-2.5 text-slate-600 whitespace-nowrap">{t.assignee}</td>
                        <td className="py-1.5 px-2.5 whitespace-nowrap">
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => void handleCycleTaskStatus(t)}
                            className={`rounded px-2 py-0.5 text-[10px] font-bold ${
                              t.status === "DONE"
                                ? "bg-emerald-100 text-emerald-800"
                                : t.status === "IN_PROGRESS"
                                  ? "bg-sky-100 text-sky-800"
                                  : "bg-amber-100 text-amber-800"
                            }`}
                          >
                            {t.status.replace("_", " ")}
                          </button>
                        </td>
                        <td className="py-1.5 px-2.5 text-right">
                          <button type="button" onClick={() => void handleDeleteTask(t.id)} aria-label="Delete task" className="text-slate-400 hover:text-rose-600">
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  {tasks.filter((t) => taskFilter === "ALL" || t.status === taskFilter).length === 0 && (
                    <tr><td colSpan={6} className="py-6 text-center text-slate-400">No tasks in this view. Add a task or click &ldquo;Load FY 2026-27 Calendar (14)&rdquo;.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================== CLIENT LETTER TEMPLATES ==================== */}
      {subTab === "letters" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-bold text-slate-900 flex items-center gap-1.5">
                <Mail className="h-4 w-4 text-[#4c3cce]" />
                Client Letter Templates ({CLIENT_LETTER_TEMPLATES.length} Ready Drafts)
              </h4>
              <p className="text-[11px] text-slate-500">Auto-filled from active company profile ({entity?.name || "Company"} • PAN: {entity?.pan_number || "PENDING"}).</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input value={letterFy} onChange={(e) => setLetterFy(e.target.value)} placeholder="FY 2025-26" aria-label="Financial year" className="w-28 rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold" />
              <button type="button" onClick={() => void handleCopyLetter()} className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-bold text-white hover:bg-[#3f31b8]">
                <Copy className="h-3.5 w-3.5" /> {copiedLetter ? "Copied!" : "Copy Letter"}
              </button>
              <button type="button" onClick={() => downloadFile(`${selectedLetterId}_${letterFy}.txt`, `Subject: ${letterSubject}\n\n${letterBody}`, "text/plain;charset=utf-8")} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold">
                <Download className="h-3.5 w-3.5" /> Download .txt
              </button>
            </div>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {CLIENT_LETTER_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                onClick={() => setSelectedLetterId(tpl.id)}
                className={`rounded-lg border px-2.5 py-1.5 text-[11px] font-semibold transition ${
                  selectedLetterId === tpl.id
                    ? "border-[#4c3cce] bg-indigo-50 text-[#4c3cce]"
                    : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                }`}
              >
                <span className="mr-1 rounded bg-slate-100 px-1 py-0.5 text-[9px] font-bold text-slate-500">{tpl.category}</span>
                {tpl.title}
              </button>
            ))}
          </div>

          <label className="block">
            <span className="text-[10px] font-semibold text-slate-500">Subject</span>
            <input value={letterSubject} onChange={(e) => setLetterSubject(e.target.value)} className="mt-0.5 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-semibold text-slate-900" />
          </label>
          <label className="block">
            <span className="text-[10px] font-semibold text-slate-500">Editable Letter Body</span>
            <textarea rows={12} value={letterBody} onChange={(e) => setLetterBody(e.target.value)} className="mt-0.5 w-full rounded-lg border border-slate-300 p-3 font-sans text-xs leading-relaxed text-slate-800" />
          </label>
        </div>
      )}

      {/* ==================== MULTI-CLIENT CA PRACTICE DESK ==================== */}
      {subTab === "clients" && (
        <TaxPracticeWorkbench
          tenantId={tenantId}
          assessees={assessees}
          eProceedings={eProceedings}
          busy={busy}
          setBusy={setBusy}
          onAssesseesUpdated={setAssessees}
          onEProceedingsUpdated={setEProceedings}
          onOpenCalendar={() => setSubTab("tasks")}
          onOpenLetters={() => setSubTab("letters")}
          onOpenComputation={(kind) => {
            if (kind === "roc" || kind === "cma" || kind === "sft" || kind === "dms") setSubTab(kind);
            else if (kind === "as26") onNavigateModule("itr");
            else if (kind === "bank") onNavigateModule("bank");
            else onNavigateModule(kind);
          }}
          onStatus={onStatus}
          onError={onError}
        />
      )}

      {/* ==================== 5 NEW MODULES: DMS, CHK, VAT, SERVE, SPACE ==================== */}
      {subTab === "dms" && (
        <DmsVaultPanel
          tenantId={tenantId}
          entityName={effectiveEntityName}
          busy={busy}
          setBusy={setBusy}
          onStatus={onStatus}
          onError={onError}
          docs={dmsDocs}
          onUpdated={setDmsDocs}
        />
      )}

      {subTab === "chk" && (
        <AuditVerifierChkPanel
          audit={auditChecks}
          applicability={applicability}
          totalAssets={totalAssets}
          totalLiabilities={totalLiabilities}
          totalEquity={totalEquity}
          onJump={(target) => {
            if (target === "gst") onNavigateModule("gst");
            else if (target === "itr") onNavigateModule("itr");
            else if (target === "parties") onNavigateModule("parties");
            else setSubTab(target);
          }}
        />
      )}

      {subTab === "vat" && (
        <LegacyVatPanel
          tenantId={tenantId}
          entityName={entity?.name || "Company"}
          busy={busy}
          setBusy={setBusy}
          onStatus={onStatus}
          onError={onError}
          records={vatReturns}
          onUpdated={setVatReturns}
        />
      )}

      {subTab === "serve" && (
        <LegacyServiceTaxPanel
          tenantId={tenantId}
          entityName={entity?.name || "Company"}
          busy={busy}
          setBusy={setBusy}
          onStatus={onStatus}
          onError={onError}
          records={serviceTaxReturns}
          onUpdated={setServiceTaxReturns}
        />
      )}

      {subTab === "space" && (
        <CloudSpacePanel
          entityName={effectiveEntityName}
          stats={storageStats}
          fullBackupPayload={{
            exportedAt: new Date().toISOString(),
            entity: entity?.name,
            profile,
            tasks,
            rocFilings,
            dmsDocs,
            vatReturns,
            serviceTaxReturns,
            transfers,
          }}
          onOpenByos={() => onNavigateModule("resources")}
        />
      )}
    </div>
  );
}
