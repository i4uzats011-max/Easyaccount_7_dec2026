"use client";

import { useMemo, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import {
  Bell,
  BookOpen,
  Calculator,
  Download,
  Eye,
  EyeOff,
  FileWarning,
  Plus,
  Scale,
  Trash2,
  Upload,
  Users,
} from "lucide-react";
import { csvSafeCell } from "@/lib/csv-safe";
import {
  IT_ACT_1961_VS_2025_COMPARISON,
  READY_RECKONER_DATA,
  TAX_YEAR_OPTIONS,
  TDS_FORM_OPTIONS,
  TDS_QUARTERS,
  getAssesseeStatusForYear,
  maskPan,
  parseItrJsonOrXml,
  type AssesseeClientRecord,
  type AssesseeFilingStatus,
  type EProceedingRecord,
  type ParsedItrImportResult,
} from "@/lib/tax-workbench";

type DeskMode = "TAX" | "TDS" | "BAL" | "ROC" | "CMA" | "SFT" | "PAY" | "DMS" | "GST" | "AS26" | "BRS";
type DeskSubView = "register" | "eproceedings" | "reckoner" | "act_compare" | "import_itr";
type StatusTab = "ALL" | AssesseeFilingStatus;

const FY_MODE_OPTIONS = [
  { key: "FY_2022_23", label: "F.Y. 2022-23" },
  { key: "FY_2023_24", label: "F.Y. 2023-24" },
  { key: "FY_2024_25", label: "F.Y. 2024-25" },
  { key: "FY_2025_26", label: "F.Y. 2025-26" },
  { key: "FY_2026_27", label: "F.Y. 2026-27" },
  { key: "FY_2027_28", label: "F.Y. 2027-28" },
] as const;

function nextStatus(cur: AssesseeFilingStatus): AssesseeFilingStatus {
  return cur === "PENDING" ? "FILED" : cur === "FILED" ? "EVERIFY_PENDING" : "PENDING";
}

function statusBadge(s: AssesseeFilingStatus) {
  if (s === "FILED") return { label: "FILED", cls: "bg-emerald-100 text-emerald-800 border-emerald-200" };
  if (s === "EVERIFY_PENDING") return { label: "E-VERIFY PEND.", cls: "bg-sky-100 text-sky-800 border-sky-200" };
  return { label: "PENDING", cls: "bg-amber-100 text-amber-800 border-amber-200" };
}

interface TaxPracticeWorkbenchProps {
  tenantId: string;
  assessees: AssesseeClientRecord[];
  eProceedings: EProceedingRecord[];
  busy: boolean;
  setBusy: (v: boolean) => void;
  onAssesseesUpdated: (next: AssesseeClientRecord[]) => void;
  onEProceedingsUpdated: (next: EProceedingRecord[]) => void;
  onOpenCalendar: () => void;
  onOpenComputation: (kind: "itr" | "tds" | "audit" | "roc" | "cma" | "sft" | "payroll" | "dms" | "gst" | "as26" | "bank") => void;
  onOpenLetters: () => void;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
  defaultMode?: DeskMode;
}

export function TaxPracticeWorkbench({
  tenantId,
  assessees,
  eProceedings,
  busy,
  setBusy,
  onAssesseesUpdated,
  onEProceedingsUpdated,
  onOpenCalendar,
  onOpenComputation,
  onOpenLetters,
  onStatus,
  onError,
  defaultMode = "TAX",
}: TaxPracticeWorkbenchProps) {
  const [deskMode, setDeskMode] = useState<DeskMode>(defaultMode);
  const [subView, setSubView] = useState<DeskSubView>("register");
  const [yearKey, setYearKey] = useState<string>("AY_2026_27");
  const [tdsForm, setTdsForm] = useState<string>("26Q");
  const [tdsQuarter, setTdsQuarter] = useState<string>("Q3");

  const [statusTab, setStatusTab] = useState<StatusTab>("ALL");
  const [showDeactive, setShowDeactive] = useState(false);
  const [maskPanEnabled, setMaskPanEnabled] = useState(true);
  const [groupFilter, setGroupFilter] = useState("ALL");

  // Per-column inline filters
  const [fCode, setFCode] = useState("");
  const [fName, setFName] = useState("");
  const [fSign, setFSign] = useState("");
  const [fPan, setFPan] = useState("");
  const [fForm, setFForm] = useState("");

  // Add / Modify modal-inline form
  const [showForm, setShowForm] = useState(false);
  const [editId, setEditId] = useState<string | null>(null);
  const [cCode, setCCode] = useState("");
  const [cName, setCName] = useState("");
  const [cSign, setCSign] = useState("");
  const [cPan, setCPan] = useState("");
  const [cGroup, setCGroup] = useState("General");
  const [cMobile, setCMobile] = useState("");
  const [cEmail, setCEmail] = useState("");
  const [cConst, setCConst] = useState("INDIVIDUAL");
  const [cItrForm, setCItrForm] = useState("ITR-1");
  const [cDeactive, setCDeactive] = useState(false);
  const [cRemarks, setCRemarks] = useState("");

  // E-Proceeding form
  const [epClient, setEpClient] = useState("");
  const [epPan, setEpPan] = useState("");
  const [epSection, setEpSection] = useState<EProceedingRecord["section"]>("143(1)");
  const [epDin, setEpDin] = useState("");
  const [epDue, setEpDue] = useState("");
  const [epRemarks, setEpRemarks] = useState("");

  // ITR JSON/XML importer
  const [itrPaste, setItrPaste] = useState("");
  const [itrPreview, setItrPreview] = useState<ParsedItrImportResult | null>(null);

  const trackingKey =
    deskMode === "TDS"
      ? `TDS_${yearKey}_${tdsForm}_${tdsQuarter}`
      : deskMode === "TAX"
        ? yearKey
        : `${deskMode}_${yearKey}`;
  const periodOptions = deskMode === "TAX" || deskMode === "TDS" ? TAX_YEAR_OPTIONS : FY_MODE_OPTIONS;

  const groups = useMemo(() => {
    const set = new Set<string>();
    for (const a of assessees) if (a.clientGroup) set.add(a.clientGroup);
    return Array.from(set).sort();
  }, [assessees]);

  const counts = useMemo(() => {
    const base = assessees.filter((a) => (showDeactive ? true : !a.isDeactive));
    return {
      ALL: base.length,
      PENDING: base.filter((a) => getAssesseeStatusForYear(a, trackingKey) === "PENDING").length,
      FILED: base.filter((a) => getAssesseeStatusForYear(a, trackingKey) === "FILED").length,
      EVERIFY_PENDING: base.filter((a) => getAssesseeStatusForYear(a, trackingKey) === "EVERIFY_PENDING").length,
    };
  }, [assessees, showDeactive, trackingKey]);

  const filtered = useMemo(() => {
    return assessees.filter((a) => {
      if (!showDeactive && a.isDeactive) return false;
      if (groupFilter !== "ALL" && a.clientGroup !== groupFilter) return false;
      const st = getAssesseeStatusForYear(a, trackingKey);
      if (statusTab !== "ALL" && st !== statusTab) return false;
      if (fCode && !a.codeNo.toLowerCase().includes(fCode.toLowerCase())) return false;
      if (fName && !a.name.toLowerCase().includes(fName.toLowerCase())) return false;
      if (fSign && !a.signingPerson.toLowerCase().includes(fSign.toLowerCase())) return false;
      if (fPan) {
        const hay = maskPanEnabled ? maskPan(a.pan) : a.pan;
        if (!hay.toLowerCase().includes(fPan.toLowerCase()) && !a.pan.toLowerCase().includes(fPan.toLowerCase())) {
          return false;
        }
      }
      if (fForm && !a.itrForm.toLowerCase().includes(fForm.toLowerCase())) return false;
      return true;
    });
  }, [assessees, showDeactive, groupFilter, statusTab, trackingKey, fCode, fName, fSign, fPan, fForm, maskPanEnabled]);

  function openAdd() {
    setEditId(null);
    setCCode("");
    setCName("");
    setCSign("");
    setCPan("");
    setCGroup("General");
    setCMobile("");
    setCEmail("");
    setCConst("INDIVIDUAL");
    setCItrForm(deskMode === "TDS" ? tdsForm : "ITR-1");
    setCDeactive(false);
    setCRemarks("");
    setShowForm(true);
    setSubView("register");
  }

  function openModify(a: AssesseeClientRecord) {
    setEditId(a.id);
    setCCode(a.codeNo);
    setCName(a.name);
    setCSign(a.signingPerson);
    setCPan(a.pan);
    setCGroup(a.clientGroup);
    setCMobile(a.mobile);
    setCEmail(a.email);
    setCConst(a.constitution);
    setCItrForm(a.itrForm);
    setCDeactive(a.isDeactive);
    setCRemarks(a.remarks);
    setShowForm(true);
    setSubView("register");
  }

  async function saveClient(e: React.FormEvent) {
    e.preventDefault();
    if (!cName.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_assessee",
          tenantId,
          id: editId || undefined,
          codeNo: cCode,
          name: cName,
          signingPerson: cSign,
          pan: cPan,
          clientGroup: cGroup,
          mobile: cMobile,
          email: cEmail,
          constitution: cConst,
          itrForm: cItrForm,
          isDeactive: cDeactive,
          yearKey: trackingKey,
          filingStatus: editId ? getAssesseeStatusForYear(assessees.find((x) => x.id === editId)!, trackingKey) : "PENDING",
          remarks: cRemarks,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Client save failed");
      onAssesseesUpdated(Array.isArray(json.store?.assessees) ? json.store.assessees : []);
      setShowForm(false);
      onStatus(`Client "${cName.trim().toUpperCase()}" saved.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Client save failed");
    } finally {
      setBusy(false);
    }
  }

  async function cycleStatus(a: AssesseeClientRecord) {
    const cur = getAssesseeStatusForYear(a, trackingKey);
    const nxt = nextStatus(cur);
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_assessee_ay_status",
          tenantId,
          id: a.id,
          yearKey: trackingKey,
          filingStatus: nxt,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Status update failed");
      onAssesseesUpdated(Array.isArray(json.store?.assessees) ? json.store.assessees : []);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Status update failed");
    } finally {
      setBusy(false);
    }
  }

  async function deleteClient(id: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_assessee", tenantId, id }),
      });
      const json = await res.json();
      if (res.ok) onAssesseesUpdated(Array.isArray(json.store?.assessees) ? json.store.assessees : []);
    } finally {
      setBusy(false);
    }
  }

  async function saveEProceeding(e: React.FormEvent) {
    e.preventDefault();
    if (!epClient.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_eproceeding",
          tenantId,
          clientName: epClient,
          pan: epPan,
          section: epSection,
          din: epDin,
          ay: yearKey.replace(/^(AY|TY)_/, "").replace("_", "-"),
          dueDate: epDue,
          status: "OPEN",
          remarks: epRemarks,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Save failed");
      onEProceedingsUpdated(Array.isArray(json.store?.eProceedings) ? json.store.eProceedings : []);
      setEpClient("");
      setEpPan("");
      setEpDin("");
      setEpRemarks("");
      onStatus("E-Proceeding / Departmental notice saved.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Save failed");
    } finally {
      setBusy(false);
    }
  }

  async function deleteEProc(id: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_eproceeding", tenantId, id }),
      });
      const json = await res.json();
      if (res.ok) onEProceedingsUpdated(Array.isArray(json.store?.eProceedings) ? json.store.eProceedings : []);
    } finally {
      setBusy(false);
    }
  }

  async function commitItrImport() {
    if (!itrPreview) return;
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_assessee",
          tenantId,
          name: itrPreview.name,
          signingPerson: itrPreview.signingPerson,
          pan: itrPreview.pan,
          itrForm: itrPreview.itrForm,
          clientGroup: "ITR Import",
          yearKey,
          filingStatus: "FILED",
          remarks: `Imported ${itrPreview.format} (AY ${itrPreview.ay}) GTI=₹${itrPreview.grossTotalIncome} Ded=₹${itrPreview.totalDeductions} Tax=₹${itrPreview.taxPayable}`,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Import failed");
      onAssesseesUpdated(Array.isArray(json.store?.assessees) ? json.store.assessees : []);
      onStatus(`Imported ${itrPreview.name} (${itrPreview.itrForm}) into client register.`);
      setItrPreview(null);
      setItrPaste("");
      setSubView("register");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Import failed");
    } finally {
      setBusy(false);
    }
  }

  function exportCsv() {
    const hdr = ["CodeNo", "Name", "SigningPerson", "PAN", "Group", "Form", "Period", "Status"];
    const lines = [hdr.join(",")];
    for (const a of filtered) {
      const pVal = maskPanEnabled ? maskPan(a.pan) : a.pan;
      lines.push(
        [a.codeNo, a.name, a.signingPerson, pVal, a.clientGroup, a.itrForm, trackingKey, getAssesseeStatusForYear(a, trackingKey)]
          .map((c) => csvSafeCell(String(c ?? "")))
          .join(",")
      );
    }
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const el = document.createElement("a");
    el.href = url;
    el.download = `CA_Clients_${deskMode}_${trackingKey}.csv`;
    document.body.appendChild(el);
    el.click();
    el.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="space-y-3 text-xs">
      {/* Top Mode & Year Switcher */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-sm space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="font-bold text-slate-900 text-sm flex items-center gap-1.5">
              <Users className="h-4 w-4 text-[#4c3cce]" />
              Multi-Client Practice Workbench (Non-ERP / CA Desk)
            </h4>
            <div className="flex flex-wrap rounded-lg bg-slate-100 p-0.5 text-[11px] font-bold gap-0.5">
              {(
                [
                  ["TAX", "Tax (ITR)"],
                  ["TDS", "TDS / TCS"],
                  ["BAL", "Bal (BS)"],
                  ["ROC", "ROC / MCA"],
                  ["CMA", "CMA"],
                  ["SFT", "SFT 61A"],
                  ["PAY", "Payroll"],
                  ["DMS", "DMS"],
                  ["GST", "GST"],
                  ["AS26", "26AS"],
                  ["BRS", "BRS"],
                ] as const
              ).map(([m, lbl]) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setDeskMode(m);
                    if (m === "TAX" || m === "TDS" || m === "DMS" || m === "AS26") setYearKey("AY_2026_27");
                    else setYearKey("FY_2025_26");
                  }}
                  className={`rounded-md px-2.5 py-1 transition ${deskMode === m ? "bg-[#4c3cce] text-white" : "text-slate-600 hover:text-slate-900"}`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <button type="button" onClick={onOpenCalendar} className="inline-flex items-center gap-1 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 font-bold text-amber-800">
              <Bell className="h-3 w-3" /> Set Reminder / Calendar
            </button>
            {deskMode === "BAL" && (
              <a href="https://udin.icai.org/verify-udin" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1 font-bold text-emerald-800">
                Verify UDIN ↗
              </a>
            )}
            <button
              type="button"
              onClick={() =>
                onOpenComputation(
                  deskMode === "TDS"
                    ? "tds"
                    : deskMode === "BAL"
                      ? "audit"
                      : deskMode === "ROC"
                        ? "roc"
                        : deskMode === "CMA"
                          ? "cma"
                          : deskMode === "SFT"
                            ? "sft"
                            : deskMode === "PAY"
                              ? "payroll"
                              : deskMode === "DMS"
                                ? "dms"
                                : deskMode === "GST"
                                  ? "gst"
                                  : deskMode === "AS26"
                                    ? "as26"
                                    : deskMode === "BRS"
                                      ? "bank"
                                      : "itr"
                )
              }
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 font-bold text-[#4c3cce]"
            >
              <Calculator className="h-3 w-3" />{" "}
              {deskMode === "TDS"
                ? "TDS / FVU"
                : deskMode === "BAL"
                  ? "Balance Sheet & 3CD"
                  : deskMode === "ROC"
                    ? "Prepare ROC Forms / DIR-3 KYC"
                    : deskMode === "CMA"
                      ? "CMA Form I–V & FM Tools"
                      : deskMode === "SFT"
                        ? "SFT 61A Scanner"
                        : deskMode === "PAY"
                          ? "Payroll / Return & Challan"
                          : deskMode === "DMS"
                            ? "DMS Cloud Vault"
                            : deskMode === "GST"
                              ? "GST Returns & Recon"
                              : deskMode === "AS26"
                                ? "26AS / 168 & AIS / TIS"
                                : deskMode === "BRS"
                                  ? "Bank Reconciliation"
                                  : "Computation / Challan 280"}{" "}
              →
            </button>
          </div>
        </div>

        {/* Assessment Year / Tax Year / FY Radio Strip */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 text-[11px]">
          <span className="font-bold text-slate-500">Period:</span>
          {periodOptions.map((yr) => (
            <button
              key={yr.key}
              type="button"
              onClick={() => setYearKey(yr.key)}
              className={`rounded-full border px-2.5 py-0.5 font-semibold transition ${
                yearKey === yr.key ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-slate-50 text-slate-700 border-slate-200"
              }`}
            >
              {yr.label}
            </button>
          ))}
        </div>

        {deskMode === "TDS" && (
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <select value={tdsForm} onChange={(e) => setTdsForm(e.target.value)} aria-label="TDS form type" className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold">
              {TDS_FORM_OPTIONS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}
            </select>
            <span className="font-bold text-slate-500">Quarter:</span>
            {TDS_QUARTERS.map((q) => (
              <button
                key={q}
                type="button"
                onClick={() => setTdsQuarter(q)}
                className={`rounded-md border px-2 py-0.5 font-mono font-bold ${
                  tdsQuarter === q ? "bg-indigo-600 text-white border-indigo-600" : "bg-white text-slate-700 border-slate-300"
                }`}
              >
                {q}
              </button>
            ))}
          </div>
        )}

        {/* Sub-Utility Strip */}
        <div className="flex flex-wrap gap-1.5 bg-slate-100 p-1 rounded-lg">
          {(
            [
              ["register", `Client Register (${counts.ALL})`, Users],
              ["eproceedings", `E-Proceedings (${eProceedings.length})`, FileWarning],
              ["import_itr", "Import ITR JSON/XML", Upload],
              ["reckoner", "Ready Reckoner", BookOpen],
              ["act_compare", "1961 ↔ 2025 Act", Scale],
            ] as const
          ).map(([id, lbl, Icon]) => (
            <button
              key={id}
              type="button"
              onClick={() => setSubView(id)}
              className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-semibold transition ${
                subView === id ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Icon className="h-3.5 w-3.5" /> {lbl}
            </button>
          ))}
          <button type="button" onClick={onOpenLetters} className="inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-semibold text-slate-600 hover:text-[#4c3cce]">
            Departmental Letters →
          </button>
        </div>
      </div>

      {/* ==================== 1. MULTI-CLIENT REGISTER ==================== */}
      {subView === "register" && (
        <div className="space-y-3">
          <div className="bg-white border border-slate-200 rounded-xl p-3 shadow-sm space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {(
                  [
                    ["ALL", `All (${counts.ALL})`],
                    ["PENDING", `Pending (${counts.PENDING})`],
                    ["FILED", `Filed (${counts.FILED})`],
                    ["EVERIFY_PENDING", `E-Verification Pending (${counts.EVERIFY_PENDING})`],
                  ] as const
                ).map(([k, lbl]) => (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setStatusTab(k)}
                    className={`rounded-full border px-2.5 py-1 text-[11px] font-bold transition ${
                      statusTab === k ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-slate-50 text-slate-700 border-slate-200"
                    }`}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <label className="inline-flex items-center gap-1 font-semibold text-slate-700 cursor-pointer">
                  <input type="checkbox" checked={showDeactive} onChange={(e) => setShowDeactive(e.target.checked)} />
                  Deactive Party
                </label>
                <button type="button" onClick={() => setMaskPanEnabled((v) => !v)} className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 font-semibold text-slate-700">
                  {maskPanEnabled ? <Eye className="h-3 w-3" /> : <EyeOff className="h-3 w-3" />}
                  {maskPanEnabled ? "Masked PAN" : "Show PAN"}
                </button>
                <select value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)} aria-label="Filter by client group" className="rounded border border-slate-300 bg-white px-2 py-1 font-semibold">
                  <option value="ALL">All Groups</option>
                  {groups.map((g) => <option key={g} value={g}>{g}</option>)}
                </select>
                <button type="button" onClick={openAdd} className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-2.5 py-1 font-bold text-white">
                  <Plus className="h-3.5 w-3.5" /> ADD
                </button>
                <button type="button" onClick={exportCsv} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold">
                  <Download className="h-3 w-3" /> CSV
                </button>
              </div>
            </div>

            {showForm && (
              <form onSubmit={saveClient} className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 space-y-2">
                <div className="font-bold text-[#4c3cce]">{editId ? "Modify Client / Assessee" : "Add New Client / Assessee"}</div>
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
                  <input value={cCode} onChange={(e) => setCCode(e.target.value)} placeholder="CodeNo (auto)" className="rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
                  <input value={cName} onChange={(e) => setCName(e.target.value)} required placeholder="Assessee / Firm Name" className="lg:col-span-2 rounded border border-slate-300 bg-white px-2 py-1 font-semibold" />
                  <input value={cSign} onChange={(e) => setCSign(e.target.value)} placeholder="Father / Signing Person" className="rounded border border-slate-300 bg-white px-2 py-1" />
                  <input value={cPan} onChange={(e) => setCPan(e.target.value.toUpperCase())} placeholder="PAN (10 chars)" maxLength={10} className="rounded border border-slate-300 bg-white px-2 py-1 font-mono uppercase" />
                  <input value={cGroup} onChange={(e) => setCGroup(e.target.value)} placeholder="Group" className="rounded border border-slate-300 bg-white px-2 py-1" />
                  <input value={cItrForm} onChange={(e) => setCItrForm(e.target.value.toUpperCase())} placeholder="Form (ITR-1/26Q)" className="rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
                  <select value={cConst} onChange={(e) => setCConst(e.target.value)} aria-label="Assessee constitution" className="rounded border border-slate-300 bg-white px-2 py-1">
                    {["INDIVIDUAL", "HUF", "PROPRIETORSHIP", "PARTNERSHIP", "LLP", "PRIVATE_LIMITED", "PUBLIC_LIMITED", "TRUST"].map((c) => <option key={c} value={c}>{c}</option>)}
                  </select>
                  <input value={cMobile} onChange={(e) => setCMobile(e.target.value)} placeholder="Mobile" className="rounded border border-slate-300 bg-white px-2 py-1" />
                  <input value={cEmail} onChange={(e) => setCEmail(e.target.value)} placeholder="Email" className="rounded border border-slate-300 bg-white px-2 py-1" />
                  <label className="inline-flex items-center gap-1 px-1 text-[11px] font-semibold">
                    <input type="checkbox" checked={cDeactive} onChange={(e) => setCDeactive(e.target.checked)} /> Deactive
                  </label>
                  <div className="flex gap-1.5">
                    <button type="submit" disabled={busy} className="flex-1 rounded bg-[#4c3cce] px-2.5 py-1 font-bold text-white">Save</button>
                    <button type="button" onClick={() => setShowForm(false)} className="rounded border border-slate-300 bg-white px-2 py-1">Cancel</button>
                  </div>
                </div>
                <input value={cRemarks} onChange={(e) => setCRemarks(e.target.value)} placeholder="Client remarks..." className="w-full rounded border border-slate-300 bg-white px-2 py-1" />
              </form>
            )}

            <div className="overflow-x-auto rounded-lg border border-slate-200">
              <table className="w-full text-[11px]">
                <thead className="bg-slate-100 border-b text-left text-slate-700">
                  <tr>
                    <th className="py-1.5 px-2 w-20">CodeNo</th>
                    <th className="py-1.5 px-2">{deskMode === "GST" ? "Dealer's Name" : "Name"}</th>
                    <th className="py-1.5 px-2">{deskMode === "GST" ? "Contact Person" : "Father / Signing Person"}</th>
                    <th className="py-1.5 px-2 w-32">{deskMode === "GST" ? "GSTIN / PAN" : "PAN"}</th>
                    <th className="py-1.5 px-2 w-20">Form</th>
                    <th className="py-1.5 px-2 w-28">Status ({deskMode === "TDS" ? `${tdsForm} ${tdsQuarter}` : yearKey.replace(/^(AY|TY)_/, "").replace("_", "-")})</th>
                    <th className="py-1.5 px-2 text-right w-28">Actions</th>
                  </tr>
                  <tr className="bg-white border-b">
                    <th className="p-1"><input value={fCode} onChange={(e) => setFCode(e.target.value)} placeholder="Filter" className="w-full rounded border border-slate-200 px-1.5 py-0.5 font-normal font-mono" /></th>
                    <th className="p-1"><input value={fName} onChange={(e) => setFName(e.target.value)} placeholder="Search name..." className="w-full rounded border border-slate-200 px-1.5 py-0.5 font-normal" /></th>
                    <th className="p-1"><input value={fSign} onChange={(e) => setFSign(e.target.value)} placeholder="Filter signing..." className="w-full rounded border border-slate-200 px-1.5 py-0.5 font-normal" /></th>
                    <th className="p-1"><input value={fPan} onChange={(e) => setFPan(e.target.value)} placeholder="PAN..." className="w-full rounded border border-slate-200 px-1.5 py-0.5 font-normal font-mono" /></th>
                    <th className="p-1"><input value={fForm} onChange={(e) => setFForm(e.target.value)} placeholder="Form" className="w-full rounded border border-slate-200 px-1.5 py-0.5 font-normal font-mono" /></th>
                    <th className="p-1 text-[10px] font-normal text-slate-400">Click to cycle</th>
                    <th className="p-1 text-right"><button type="button" onClick={() => { setFCode(""); setFName(""); setFSign(""); setFPan(""); setFForm(""); setStatusTab("ALL"); setGroupFilter("ALL"); }} className="text-[10px] text-[#4c3cce] font-semibold hover:underline">ShowAll</button></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filtered.map((a) => {
                    const st = getAssesseeStatusForYear(a, trackingKey);
                    const b = statusBadge(st);
                    return (
                      <tr key={a.id} className={`hover:bg-indigo-50/40 ${a.isDeactive ? "opacity-55 bg-rose-50/30" : ""}`}>
                        <td className="py-1.5 px-2 font-mono font-bold text-slate-700">{a.codeNo}</td>
                        <td className="py-1.5 px-2">
                          <div className="font-bold text-slate-900">{a.name}</div>
                          <div className="text-[10px] text-slate-500">{a.clientGroup} • {a.constitution}</div>
                        </td>
                        <td className="py-1.5 px-2 text-slate-700">{a.signingPerson || "—"}</td>
                        <td className="py-1.5 px-2 font-mono text-slate-800">{maskPanEnabled ? maskPan(a.pan) : a.pan || "—"}</td>
                        <td className="py-1.5 px-2 font-mono text-[#4c3cce] font-semibold">{a.itrForm}</td>
                        <td className="py-1.5 px-2">
                          <button type="button" disabled={busy} onClick={() => void cycleStatus(a)} className={`rounded border px-1.5 py-0.5 text-[9px] font-bold ${b.cls}`}>
                            {b.label}
                          </button>
                        </td>
                        <td className="py-1.5 px-2 text-right space-x-2 whitespace-nowrap">
                          <button type="button" onClick={() => openModify(a)} className="text-[#4c3cce] font-semibold hover:underline">Modify</button>
                          <button type="button" onClick={() => void deleteClient(a.id)} aria-label="Delete client" className="text-slate-400 hover:text-rose-600 align-middle"><Trash2 className="h-3.5 w-3.5 inline" /></button>
                        </td>
                      </tr>
                    );
                  })}
                  {filtered.length === 0 && (
                    <tr><td colSpan={7} className="py-8 text-center text-slate-400">No clients match this filter yet. Click <strong>+ ADD</strong> or <strong>Import ITR JSON/XML</strong> to build your clean client register.</td></tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================== 2. E-PROCEEDINGS / NOTICES ==================== */}
      {subView === "eproceedings" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <h4 className="font-bold text-slate-900">E-Proceeding &amp; Departmental Notice Tracker (143(1), 143(2), 148, 154, 133(6))</h4>
          <form onSubmit={saveEProceeding} className="grid grid-cols-2 sm:grid-cols-6 gap-2">
            <input value={epClient} onChange={(e) => setEpClient(e.target.value)} required placeholder="Client Name" className="rounded border border-slate-300 px-2 py-1.5" />
            <input value={epPan} onChange={(e) => setEpPan(e.target.value.toUpperCase())} placeholder="PAN (masked on save)" maxLength={10} className="rounded border border-slate-300 px-2 py-1.5 font-mono uppercase" />
            <select value={epSection} onChange={(e) => setEpSection(e.target.value as EProceedingRecord["section"])} aria-label="Notice section" className="rounded border border-slate-300 bg-white px-2 py-1.5 font-mono">
              {["143(1)", "143(2)", "148", "142(1)", "154", "133(6)", "245", "OTHER"].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <input value={epDin} onChange={(e) => setEpDin(e.target.value.toUpperCase())} placeholder="DIN No." className="rounded border border-slate-300 px-2 py-1.5 font-mono" />
            <input type="date" value={epDue} onChange={(e) => setEpDue(e.target.value)} aria-label="Response due date" className="rounded border border-slate-300 px-2 py-1.5 font-mono" />
            <button type="submit" disabled={busy} className="rounded bg-[#4c3cce] px-3 py-1.5 font-bold text-white">Add Notice</button>
          </form>
          <input value={epRemarks} onChange={(e) => setEpRemarks(e.target.value)} placeholder="Brief remark / required reply documents..." className="w-full rounded border border-slate-300 px-2.5 py-1.5" />
          <div className="overflow-x-auto rounded border border-slate-200">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-50 border-b text-left text-slate-600">
                <tr><th className="py-1.5 px-2">Client / PAN</th><th className="py-1.5 px-2">Sec</th><th className="py-1.5 px-2">DIN</th><th className="py-1.5 px-2">Due</th><th className="py-1.5 px-2">Status</th><th className="py-1.5 px-2"></th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {eProceedings.map((ep) => (
                  <tr key={ep.id}>
                    <td className="py-1.5 px-2"><span className="font-bold">{ep.clientName}</span> <span className="font-mono text-slate-500">{ep.panMasked}</span></td>
                    <td className="py-1.5 px-2 font-mono font-bold text-[#4c3cce]">{ep.section}</td>
                    <td className="py-1.5 px-2 font-mono">{ep.din || "—"}</td>
                    <td className="py-1.5 px-2 font-mono whitespace-nowrap">{formatDateDdMmYy(ep.dueDate, "—")}</td>
                    <td className="py-1.5 px-2"><span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">{ep.status}</span></td>
                    <td className="py-1.5 px-2 text-right"><button type="button" onClick={() => void deleteEProc(ep.id)} aria-label="Delete notice" className="text-slate-400 hover:text-rose-600"><Trash2 className="h-3.5 w-3.5" /></button></td>
                  </tr>
                ))}
                {eProceedings.length === 0 && <tr><td colSpan={6} className="py-6 text-center text-slate-400">No active E-Proceedings logged.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ==================== 3. IMPORT ITR JSON / XML ==================== */}
      {subView === "import_itr" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <div>
            <h4 className="font-bold text-slate-900">Import Data From ITR JSON / XML (Zero Client Data Sent Externally)</h4>
            <p className="text-[11px] text-slate-500">Parsed locally inside your browser — upload an official ITD ITR JSON/XML or paste text to auto-populate the client register.</p>
          </div>
          <input
            type="file"
            accept=".json,.xml,.txt"
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              const txt = await file.text();
              setItrPaste(txt.slice(0, 80000));
              setItrPreview(parseItrJsonOrXml(txt));
            }}
            className="text-xs"
          />
          <textarea rows={5} value={itrPaste} onChange={(e) => { setItrPaste(e.target.value); setItrPreview(parseItrJsonOrXml(e.target.value)); }} placeholder="Paste ITR JSON or XML here..." className="w-full rounded border border-slate-300 p-2 font-mono text-[10px]" />
          {itrPreview && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-3 flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5 font-mono text-[11px]">
                <div className="font-sans font-bold text-emerald-900">{itrPreview.name} ({itrPreview.itrForm} • {itrPreview.format} • AY {itrPreview.ay})</div>
                <div>PAN: <strong>{maskPan(itrPreview.pan)}</strong> • GTI: <strong>₹{itrPreview.grossTotalIncome.toLocaleString("en-IN")}</strong> • Ded: <strong>₹{itrPreview.totalDeductions.toLocaleString("en-IN")}</strong> • Tax: <strong>₹{itrPreview.taxPayable.toLocaleString("en-IN")}</strong></div>
              </div>
              <button type="button" disabled={busy} onClick={() => void commitItrImport()} className="rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white">Add to Client Register</button>
            </div>
          )}
        </div>
      )}

      {/* ==================== 4. READY RECKONER ==================== */}
      {subView === "reckoner" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-bold text-slate-900">Income Tax Ready Reckoner</h4>
            <span className="text-[10px] text-slate-500">{READY_RECKONER_DATA.note}</span>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <table className="w-full text-[11px] border border-slate-200 rounded overflow-hidden">
              <thead className="bg-indigo-50 text-left text-[#4c3cce]"><tr><th className="py-1.5 px-2.5">New Regime Slabs (Default)</th><th className="py-1.5 px-2.5 text-right">Rate</th></tr></thead>
              <tbody className="divide-y divide-slate-100">{READY_RECKONER_DATA.newRegimeSlabs.map(([a, b]) => <tr key={a}><td className="py-1 px-2.5 font-mono">{a}</td><td className="py-1 px-2.5 text-right font-bold">{b}</td></tr>)}</tbody>
            </table>
            <table className="w-full text-[11px] border border-slate-200 rounded overflow-hidden">
              <thead className="bg-slate-100 text-left text-slate-700"><tr><th className="py-1.5 px-2.5">Old Regime Slabs (Opt-in)</th><th className="py-1.5 px-2.5 text-right">Rate</th></tr></thead>
              <tbody className="divide-y divide-slate-100">{READY_RECKONER_DATA.oldRegimeSlabs.map(([a, b]) => <tr key={a}><td className="py-1 px-2.5 font-mono">{a}</td><td className="py-1 px-2.5 text-right font-bold">{b}</td></tr>)}</tbody>
            </table>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {READY_RECKONER_DATA.highlights.map(([k, v]) => (
              <div key={k} className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2">
                <div className="text-[10px] font-bold text-slate-500">{k}</div>
                <div className="font-semibold text-slate-900">{v}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* ==================== 5. INCOME-TAX ACT 1961 <-> 2025 COMPARISON ==================== */}
      {subView === "act_compare" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
          <div>
            <h4 className="font-bold text-slate-900">Income-tax Act, 1961 ↔ Income-tax Act, 2025 (Tax Year Transition)</h4>
            <p className="text-[11px] text-slate-500">Quick reference cross-walk — confirm exact final notified section numbers against official ITD Act text before legal submission.</p>
          </div>
          <div className="overflow-x-auto rounded border border-slate-200">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-100 border-b text-left text-slate-700">
                <tr><th className="py-1.5 px-2.5">Topic</th><th className="py-1.5 px-2.5">1961 Act</th><th className="py-1.5 px-2.5">2025 Act / Tax Year Note</th></tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {IT_ACT_1961_VS_2025_COMPARISON.map((row) => (
                  <tr key={row.topic}>
                    <td className="py-1.5 px-2.5 font-bold text-slate-900">{row.topic}</td>
                    <td className="py-1.5 px-2.5 font-mono text-[#4c3cce]">{row.act1961}</td>
                    <td className="py-1.5 px-2.5 text-slate-700">{row.act2025Note}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
