"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  FolderOpen,
  Landmark,
  Plus,
  Redo2,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  Undo2,
  Upload,
} from "lucide-react";
import {
  evaluateTdsWorkingWorkspace,
  generateSampleTdsCsv,
  normalizePan,
  TDS_ACT_KNOWLEDGE_META,
  TDS_SECTION_RULES,
  type ParsedCsiSummary,
  type TdsEvaluationResult,
  type TdsFormType,
  type TdsQuarter,
  type TdsWorkingInputRow,
} from "@/lib/tds-working-engine";
import { extractPanFromGstin } from "@/lib/gstin-utils";

interface TdsWorkingPanelProps {
  publicMode?: boolean;
  defaultTan?: string;
  defaultPan?: string;
  defaultGstin?: string;
  defaultName?: string;
  onStatus?: (msg: string) => void;
  onError?: (msg: string | null) => void;
}

const STATIC_TDS_DEFAULTS = {
  todayIso: "",
  curFy: "2026-27",
  fyOpts: ["2026-27", "2025-26", "2024-25"],
  curQuarter: "Q3" as TdsQuarter,
};

function getIstDefaults() {
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
  const m = ist.getUTCMonth();
  const sy = m >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  const qtr: TdsQuarter = m >= 3 && m <= 5 ? "Q1" : m >= 6 && m <= 8 ? "Q2" : m >= 9 && m <= 11 ? "Q3" : "Q4";
  const fyOpts = [sy, sy - 1, sy - 2].map((y) => `${y}-${String((y + 1) % 100).padStart(2, "0")}`);
  return {
    todayIso: ist.toISOString().slice(0, 10),
    curFy: fyOpts[0],
    fyOpts,
    curQuarter: qtr,
  };
}

const EMPTY_ROW = (idx: number, seed = "init", todayIso = ""): TdsWorkingInputRow => {
  return {
    id: `tds_row_${idx}_${seed}`,
    deducteeName: "",
    pan: "",
    sectionCode: "194C",
    paymentDate: todayIso,
    deductionDate: todayIso,
    grossAmount: 0,
    deductedTds: 0,
    bsrCode: "",
    challanNo: "",
  };
};

const DEMO_ROWS: TdsWorkingInputRow[] = [
  {
    id: "demo_1",
    deducteeName: "DEMO LOGISTICS PVT LTD",
    pan: "AAACA0001A",
    sectionCode: "194C",
    paymentDate: "2026-12-10",
    deductionDate: "2026-12-10",
    grossAmount: 85000,
    deductedTds: 1700,
    depositDate: "2027-01-05",
    bsrCode: "0510001",
    challanNo: "00142",
  },
  {
    id: "demo_2",
    deducteeName: "DEMO CA ASSOCIATES",
    pan: "AAACA0002B",
    sectionCode: "194J(b)",
    paymentDate: "2026-12-15",
    deductionDate: "2026-12-15",
    grossAmount: 60000,
    deductedTds: 6000,
    depositDate: "2027-01-05",
    bsrCode: "0510001",
    challanNo: "00142",
  },
  {
    id: "demo_3",
    deducteeName: "DEMO WAREHOUSE LLP",
    pan: "AAACA0003C",
    sectionCode: "194I(b)",
    paymentDate: "2026-12-05",
    deductionDate: "2026-12-05",
    grossAmount: 75000,
    deductedTds: 7500,
  },
  {
    id: "demo_4",
    deducteeName: "UNREGISTERED BROKER (MISSING PAN DEMO)",
    pan: "",
    sectionCode: "194H",
    paymentDate: "2026-12-18",
    deductionDate: "2026-12-18",
    grossAmount: 25000,
    deductedTds: 500,
  },
];

function fmtInr(n: number): string {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

interface TdsSnapshot {
  deductor: TdsEvaluationResult["deductor"];
  rows: TdsWorkingInputRow[];
  csiSummary: ParsedCsiSummary | null;
}

export function TdsWorkingPanel({
  publicMode = false,
  defaultTan = "",
  defaultPan = "",
  defaultGstin = "",
  defaultName = "",
  onStatus,
  onError,
}: TdsWorkingPanelProps) {
  const [stepTab, setStepTab] = useState<"working" | "challan" | "csi" | "rpu">("working");
  const [showActGuide, setShowActGuide] = useState(false);
  const [busy, setBusy] = useState(false);
  const [localStatus, setLocalStatus] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  const [istDefaults, setIstDefaults] = useState(STATIC_TDS_DEFAULTS);
  const [deductor, setDeductor] = useState<TdsEvaluationResult["deductor"]>(() => ({
    tan: defaultTan || "",
    pan: normalizePan(defaultPan) || extractPanFromGstin(defaultGstin) || "",
    name: defaultName || "",
    category: "COMPANY",
    financialYear: STATIC_TDS_DEFAULTS.curFy,
    quarter: STATIC_TDS_DEFAULTS.curQuarter,
    formType: "26Q",
    address: "",
    stateName: "",
    pincode: "",
    responsibleName: "",
    responsibleDesignation: "",
    email: "",
  }));
  const [rows, setRows] = useState<TdsWorkingInputRow[]>(() => [EMPTY_ROW(1, "init", "")]);
  const [csiSummary, setCsiSummary] = useState<ParsedCsiSummary | null>(null);
  const [asOfDate, setAsOfDate] = useState("");

  useEffect(() => {
    const next = getIstDefaults();
    queueMicrotask(() => {
      setIstDefaults(next);
      setDeductor((prev) => ({
        ...prev,
        financialYear: prev.financialYear === STATIC_TDS_DEFAULTS.curFy ? next.curFy : prev.financialYear,
        quarter: prev.quarter === STATIC_TDS_DEFAULTS.curQuarter ? next.curQuarter : prev.quarter,
      }));
      setAsOfDate((prev) => prev || next.todayIso);
      setRows((prev) =>
        prev.map((r) =>
          r.id === "tds_row_1_init" && !r.paymentDate && !r.deductionDate
            ? { ...r, paymentDate: next.todayIso, deductionDate: next.todayIso }
            : r
        )
      );
    });
  }, []);

  // Full Undo / Redo history stack
  const [undoStack, setUndoStack] = useState<TdsSnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<TdsSnapshot[]>([]);

  const sheetInputRef = useRef<HTMLInputElement | null>(null);
  const csiInputRef = useRef<HTMLInputElement | null>(null);
  const sessionInputRef = useRef<HTMLInputElement | null>(null);

  function notifyOk(msg: string) {
    setLocalStatus(msg);
    setLocalError(null);
    onStatus?.(msg);
  }
  function notifyErr(msg: string | null) {
    setLocalError(msg);
    if (msg) setLocalStatus(null);
    onError?.(msg);
  }

  function pushUndoSnapshot() {
    setUndoStack((prev) => [...prev.slice(-19), { deductor, rows, csiSummary }]);
    setRedoStack([]);
  }

  function handleUndo() {
    if (undoStack.length === 0) return;
    const prevSnap = undoStack[undoStack.length - 1];
    setRedoStack((r) => [...r, { deductor, rows, csiSummary }]);
    setUndoStack((u) => u.slice(0, -1));
    setDeductor(prevSnap.deductor);
    setRows(prevSnap.rows);
    setCsiSummary(prevSnap.csiSummary);
    notifyOk("Reverted to previous TDS Working state ✓");
  }

  function handleRedo() {
    if (redoStack.length === 0) return;
    const nextSnap = redoStack[redoStack.length - 1];
    setUndoStack((u) => [...u, { deductor, rows, csiSummary }]);
    setRedoStack((r) => r.slice(0, -1));
    setDeductor(nextSnap.deductor);
    setRows(nextSnap.rows);
    setCsiSummary(nextSnap.csiSummary);
    notifyOk("Restored forward TDS Working state ✓");
  }

  function handleClearAll() {
    pushUndoSnapshot();
    setRows([EMPTY_ROW(1, String(Date.now()), istDefaults.todayIso || getIstDefaults().todayIso)]);
    setCsiSummary(null);
    setStepTab("working");
    notifyOk("Cleared all TDS rows & CSI data — ready to start fresh (zero server storage) ✓");
  }

  const evaluation = useMemo(
    () =>
      evaluateTdsWorkingWorkspace({
        deductor,
        rows: rows.filter((r) => r.deducteeName.trim() || r.pan.trim() || r.grossAmount > 0 || rows.length === 1),
        csiSummary,
        asOfDate,
      }),
    [deductor, rows, csiSummary, asOfDate]
  );

  async function handleFilesUpload(fileList: FileList | null, target: "sheet" | "csi") {
    const files = Array.from(fileList || []).filter((f) => f.size > 0);
    if (files.length === 0) return;
    setBusy(true);
    notifyErr(null);
    try {
      const fd = new FormData();
      files.forEach((f) => fd.append("files", f));
      fd.set("deductorJson", JSON.stringify(deductor));
      fd.set("existingRowsJson", JSON.stringify(rows));
      const res = await fetch("/api/public/tds-working", { method: "POST", body: fd });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to parse uploaded TDS / CSI file");

      pushUndoSnapshot();
      if (target === "sheet" && Array.isArray(json.rows) && json.rows.length > 0) {
        setRows(
          json.rows.map((r: TdsWorkingInputRow) => ({
            id: r.id,
            deducteeName: r.deducteeName,
            pan: r.pan === "PANNOTAVBL" ? "" : r.pan,
            sectionCode: r.sectionCode,
            paymentDate: r.paymentDate,
            deductionDate: r.deductionDate,
            grossAmount: r.grossAmount,
            deductedTds: r.deductedTds,
            depositDate: r.depositDate,
            bsrCode: r.bsrCode,
            challanNo: r.challanNo,
            remarks: r.remarks,
          }))
        );
        notifyOk(`Loaded ${json.rows.length} deductee row(s) statelessly (zero saved on server) ✓`);
      }
      if (json.csiSummary) {
        setCsiSummary(json.csiSummary as ParsedCsiSummary);
        if (target === "csi") setStepTab("csi");
        notifyOk(`Processed CSI file "${json.csiSummary.fileName}" — matched against Challan 281 guidance ✓`);
      }
    } catch (err) {
      notifyErr(err instanceof Error ? err.message : "Could not process uploaded file");
    } finally {
      setBusy(false);
    }
  }

  function downloadBlob(content: string, filename: string, mime = "text/plain;charset=utf-8") {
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

  function handleExportSessionJson() {
    const payload = JSON.stringify(
      {
        schema: "EASYACCOUNT_TDS_WORKING_SESSION_V1",
        exportedAt: new Date().toISOString(),
        deductor,
        rows,
        csiSummary,
        asOfDate,
      },
      null,
      2
    );
    downloadBlob(payload, `TDS_WORKING_SESSION_${deductor.tan}_${deductor.quarter}.json`, "application/json;charset=utf-8");
    notifyOk("Downloaded local work session (.json) — zero data stored on server; re-upload anytime to resume ✓");
  }

  async function handleImportSessionJson(fileList: FileList | null) {
    const f = fileList?.[0];
    if (!f) return;
    try {
      const txt = await f.text();
      const parsed = JSON.parse(txt) as {
        schema?: string;
        deductor?: TdsEvaluationResult["deductor"];
        rows?: TdsWorkingInputRow[];
        csiSummary?: ParsedCsiSummary | null;
        asOfDate?: string;
      };
      if (parsed.schema !== "EASYACCOUNT_TDS_WORKING_SESSION_V1" || !Array.isArray(parsed.rows)) {
        throw new Error("Invalid TDS session JSON file.");
      }
      pushUndoSnapshot();
      if (parsed.deductor) setDeductor(parsed.deductor);
      setRows(parsed.rows);
      setCsiSummary(parsed.csiSummary ?? null);
      if (parsed.asOfDate) setAsOfDate(parsed.asOfDate);
      notifyOk(`Resumed ${parsed.rows.length} TDS row(s) from local file "${f.name}" ✓`);
    } catch (err) {
      notifyErr(err instanceof Error ? err.message : "Could not load saved session JSON");
    }
  }

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <div className="h-11 w-11 rounded-xl bg-emerald-600 text-white flex items-center justify-center shrink-0 shadow-sm">
            <Landmark className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold text-slate-900">
                TDS Working — Challan 281 Guidance, CSI &amp; NSDL RPU / FVU Utility
              </h2>
              <span className="rounded-full bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 text-[10px] font-bold text-emerald-800">
                {publicMode ? "STATELESS • ZERO DATA SAVED" : "INCOME TAX ACT 2025 + 1961 READY"}
              </span>
            </div>
            <p className="text-xs text-slate-600 mt-0.5">
              {TDS_ACT_KNOWLEDGE_META.taxYearLabel}. Upload Excel/CSV working &amp; OLTAS <code className="bg-slate-100 px-1 rounded">.csi</code> → check Sec 393/397(2)/399/427 (194C/J/I/H/Q/T/206AA) → get exact Challan 281 &amp; pre-filled RPU/FVU files.
            </p>
          </div>
        </div>

        {/* Undo / Redo / Reset / Local Save-Resume Toolbar */}
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <button
            type="button"
            disabled={undoStack.length === 0}
            onClick={handleUndo}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            <Undo2 className="h-3.5 w-3.5" /> Undo
          </button>
          <button
            type="button"
            disabled={redoStack.length === 0}
            onClick={handleRedo}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
          >
            <Redo2 className="h-3.5 w-3.5" /> Redo
          </button>
          <button
            type="button"
            onClick={() => {
              pushUndoSnapshot();
              setRows(DEMO_ROWS);
              notifyOk("Loaded Q3 sample working (Freight 194C, Audit 194J, Rent 194I, No-PAN 206AA) ✓");
            }}
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 font-bold text-[#4c3cce] hover:bg-indigo-100"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Demo Data
          </button>
          <button
            type="button"
            onClick={handleExportSessionJson}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-200 bg-emerald-50 px-2.5 py-1.5 font-bold text-emerald-800 hover:bg-emerald-100"
            title="Download work locally (no server save) so you can re-upload later"
          >
            <Save className="h-3.5 w-3.5" /> Save Work
          </button>
          <input
            ref={sessionInputRef}
            type="file"
            accept=".json"
            onChange={(e) => void handleImportSessionJson(e.target.files)}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => sessionInputRef.current?.click()}
            className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold text-slate-700 hover:bg-slate-50"
          >
            <FolderOpen className="h-3.5 w-3.5" /> Resume Work
          </button>
          <button
            type="button"
            onClick={handleClearAll}
            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 font-bold text-rose-700 hover:bg-rose-100"
          >
            <RotateCcw className="h-3.5 w-3.5" /> Clear All
          </button>
        </div>
      </div>

      {localStatus && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs font-semibold text-emerald-900">
          {localStatus}
        </div>
      )}
      {localError && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2 text-xs font-semibold text-rose-900">
          {localError}
        </div>
      )}

      {/* Upload Excel Working & CSI Bar */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <div className="rounded-2xl border-2 border-dashed border-emerald-300 bg-emerald-50/40 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5 text-xs">
            <div className="font-bold text-slate-900">Step 1: Upload TDS Excel / CSV Working</div>
            <div className="text-[11px] text-slate-600">
              Supports <code className="bg-white px-1 rounded">.xlsx .xlsm .csv</code> (Deductee, PAN or 15-digit GSTIN, Section, Gross, TDS, Date)
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <input
              ref={sheetInputRef}
              type="file"
              accept=".xlsx,.xlsm,.csv,.txt"
              onChange={(e) => void handleFilesUpload(e.target.files, "sheet")}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => downloadBlob(generateSampleTdsCsv(), "SAMPLE_TDS_WORKING_TEMPLATE.csv", "text/csv;charset=utf-8")}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Download className="h-3.5 w-3.5" /> Template CSV
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={() => sheetInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700"
            >
              <Upload className="h-3.5 w-3.5" /> {busy ? "Parsing..." : "Upload TDS Sheet"}
            </button>
          </div>
        </div>

        <div className="rounded-2xl border-2 border-dashed border-indigo-300 bg-indigo-50/40 p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5 text-xs">
            <div className="font-bold text-slate-900">Step 2: Upload TIN-NSDL / Protean <code className="rounded bg-slate-100 px-1 font-mono text-[11px]">.CSI</code> File</div>
            <div className="text-[11px] text-slate-600">
              Reconciles BSR Code, Date &amp; Challan Serial with Challan 281 before FVU/RPU generation
            </div>
          </div>
          <div>
            <input
              ref={csiInputRef}
              type="file"
              accept=".csi,.txt,.csv"
              onChange={(e) => void handleFilesUpload(e.target.files, "csi")}
              className="hidden"
            />
            <button
              type="button"
              disabled={busy}
              onClick={() => csiInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-4 py-2 text-xs font-bold text-white hover:bg-[#3f31b8]"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" /> {csiSummary ? `CSI: ${csiSummary.fileName}` : "Upload .CSI File"}
            </button>
          </div>
        </div>
      </div>

      {/* Deductor Profile Strip */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 grid grid-cols-2 sm:grid-cols-6 gap-2.5 text-xs">
        <label className="space-y-0.5">
          <span className="text-[10px] font-bold text-slate-500">TAN (10-Char)*</span>
          <input
            value={deductor.tan}
            maxLength={10}
            placeholder="e.g. DELA12345B"
            onChange={(e) => setDeductor((p) => ({ ...p, tan: e.target.value.toUpperCase() }))}
            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold uppercase"
          />
        </label>
        <label className="space-y-0.5">
          <span className="text-[10px] font-bold text-slate-500">Deductor PAN (or paste 15-char GSTIN)</span>
          <input
            value={deductor.pan}
            maxLength={15}
            placeholder="PAN or 15d GSTIN"
            onChange={(e) => {
              const raw = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
              const extracted = extractPanFromGstin(raw);
              setDeductor((p) => ({ ...p, pan: extracted || raw.slice(0, 10) }));
            }}
            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono uppercase"
          />
        </label>
        <label className="space-y-0.5 sm:col-span-2">
          <span className="text-[10px] font-bold text-slate-500">Deductor Legal Name</span>
          <input
            value={deductor.name}
            placeholder="Deductor Legal Name"
            onChange={(e) => setDeductor((p) => ({ ...p, name: e.target.value }))}
            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-semibold"
          />
        </label>
        <label className="space-y-0.5">
          <span className="text-[10px] font-bold text-slate-500">Form &amp; Quarter</span>
          <div className="flex gap-1">
            <select
              value={deductor.formType}
              onChange={(e) => setDeductor((p) => ({ ...p, formType: e.target.value as TdsFormType }))}
              className="w-1/2 rounded-lg border border-slate-300 px-1.5 py-1.5 font-bold"
            >
              <option value="26Q">26Q / F140</option>
              <option value="24Q">24Q</option>
              <option value="27Q">27Q</option>
              <option value="27EQ">27EQ</option>
            </select>
            <select
              value={deductor.quarter}
              onChange={(e) => setDeductor((p) => ({ ...p, quarter: e.target.value as TdsQuarter }))}
              className="w-1/2 rounded-lg border border-slate-300 px-1.5 py-1.5 font-bold"
            >
              <option value="Q1">Q1</option>
              <option value="Q2">Q2</option>
              <option value="Q3">Q3</option>
              <option value="Q4">Q4</option>
            </select>
          </div>
        </label>
        <label className="space-y-0.5">
          <span className="text-[10px] font-bold text-slate-500">Tax Year &amp; Filing Date</span>
          <div className="flex gap-1">
            <select
              value={deductor.financialYear}
              onChange={(e) => setDeductor((p) => ({ ...p, financialYear: e.target.value }))}
              className="w-1/2 rounded-lg border border-slate-300 px-1.5 py-1.5 font-mono font-bold"
            >
              {istDefaults.fyOpts.map((fyOpt) => (
                <option key={fyOpt} value={fyOpt}>
                  {fyOpt} {Number(fyOpt.slice(0, 4)) >= 2026 ? "(ITA25)" : ""}
                </option>
              ))}
            </select>
            <input
              type="date"
              value={asOfDate}
              onChange={(e) => setAsOfDate(e.target.value)}
              className="w-1/2 rounded-lg border border-slate-300 px-1 py-1.5 font-mono text-[10px]"
            />
          </div>
        </label>
      </div>

      {/* Live Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="text-[10px] font-bold uppercase text-slate-500">Gross Base ({evaluation.summary.rowCount} rows)</div>
          <div className="text-base font-bold font-mono text-slate-900">₹{fmtInr(evaluation.summary.totalGross)}</div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="text-[10px] font-bold uppercase text-slate-500">Law Expected TDS</div>
          <div className="text-base font-bold font-mono text-[#4c3cce]">₹{fmtInr(evaluation.summary.totalExpectedTds)}</div>
          <div className="text-[10px] text-rose-700 font-semibold">
            Shortfall: ₹{fmtInr(evaluation.summary.totalShortDeduction)} ({evaluation.summary.missingPanRows} No-PAN)
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="text-[10px] font-bold uppercase text-slate-500">Sec 399/201(1A) + 427/234E</div>
          <div className="text-base font-bold font-mono text-amber-700">
            ₹{fmtInr(evaluation.summary.totalInterest201_1A + evaluation.summary.totalFee234E)}
          </div>
          <div className="text-[10px] text-slate-500">
            Int ₹{fmtInr(evaluation.summary.totalInterest201_1A)} • Fee ₹{fmtInr(evaluation.summary.totalFee234E)}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-xl p-3">
          <div className="text-[10px] font-bold uppercase text-slate-500">Total Challan 281 Payable</div>
          <div className="text-base font-bold font-mono text-slate-900">₹{fmtInr(evaluation.summary.totalChallanPayable)}</div>
        </div>
        <div className="bg-emerald-50/50 border border-emerald-200 rounded-xl p-3">
          <div className="text-[10px] font-bold uppercase text-emerald-800">CSI Matched / Net Due</div>
          <div className="text-base font-bold font-mono text-emerald-950">₹{fmtInr(evaluation.summary.totalCsiDeposited)}</div>
          <div className="text-[10px] font-semibold text-amber-800">Balance Due: ₹{fmtInr(evaluation.summary.netBalanceDue)}</div>
        </div>
      </div>

      {/* 4 Guided Workflow Tabs */}
      <div className="flex flex-wrap items-center gap-2 bg-slate-100 p-1.5 rounded-xl border border-slate-200">
        {[
          ["working", `1. Working & ITA 2025 Audit (${rows.length})`, ShieldCheck],
          ["challan", `2. Challan 281 Guidance (${evaluation.challanGuidance.length})`, Landmark],
          ["csi", `3. CSI Root & Reconciliation`, CheckCircle2],
          ["rpu", `4. RPU Pre-fill & FVU .TXT`, ClipboardCheck],
        ].map(([k, lbl, IconComp]) => {
          const Icon = IconComp as typeof ShieldCheck;
          return (
            <button
              key={String(k)}
              type="button"
              onClick={() => setStepTab(k as typeof stepTab)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-bold transition ${
                stepTab === k ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <Icon className="h-3.5 w-3.5" />
              {String(lbl)}
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setShowActGuide((v) => !v)}
          className="ml-auto inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-white px-2.5 py-1 text-[11px] font-bold text-[#4c3cce]"
        >
          <BookOpen className="h-3.5 w-3.5" /> {showActGuide ? "Hide ITA 2025 Chart" : "ITA 2025 Section Map"}
        </button>
      </div>

      {showActGuide && (
        <div className="bg-white border border-indigo-200 rounded-xl p-4 space-y-2 text-xs">
          <div className="font-bold text-slate-900">
            Updated Income-tax Act, 2025 (Tax Year 2026-27) vs 1961 Section &amp; Rate Knowledge Table
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
            {TDS_SECTION_RULES.map((rule) => (
              <div key={rule.sectionCode} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 space-y-0.5">
                <div className="flex items-center justify-between font-bold text-[#4c3cce]">
                  <span>{rule.sectionCode} → {rule.ita2025Section}</span>
                  <span className="font-mono text-[10px] bg-indigo-100 px-1.5 py-0.5 rounded">Challan {rule.nsdlChallanCode}</span>
                </div>
                <div className="font-semibold text-slate-800">{rule.title}</div>
                <div className="text-[11px] text-slate-600">{rule.lawNote}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 1: Editable Deductee Working Grid + Instant Compliance Check */}
      {stepTab === "working" && (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
          <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
            <span className="text-xs font-bold text-slate-900">
              Deductee Sheet — Automatic 1%/2% (PAN 4th Char), No-PAN 20% Sec 397(2) &amp; Interest Sec 399 Check
            </span>
            <button
              type="button"
              onClick={() => {
                pushUndoSnapshot();
                setRows((prev) => [...prev, EMPTY_ROW(prev.length + 1, String(Date.now()), istDefaults.todayIso || getIstDefaults().todayIso)]);
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#3f31b8]"
            >
              <Plus className="h-3.5 w-3.5" /> Add Row
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-100 text-[10px] uppercase text-slate-600">
                <tr>
                  <th className="py-2 px-2 text-left">Deductee Name</th>
                  <th className="py-2 px-2 text-left w-28">PAN</th>
                  <th className="py-2 px-2 text-left w-28">Section</th>
                  <th className="py-2 px-2 text-left w-32">Deduction Date</th>
                  <th className="py-2 px-2 text-right w-28">Gross (₹)</th>
                  <th className="py-2 px-2 text-right w-24">Deducted TDS</th>
                  <th className="py-2 px-2 text-right w-28">Law Rate / Expected</th>
                  <th className="py-2 px-2 text-left min-w-[180px]">ITA 2025 Status / Warnings</th>
                  <th className="py-2 px-2 w-10"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {rows.map((r, idx) => {
                  const ev = evaluation.rows.find((er) => er.id === r.id);
                  return (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="p-2">
                        <input
                          value={r.deducteeName}
                          onChange={(e) =>
                            setRows((prev) => prev.map((x, i) => (i === idx ? { ...x, deducteeName: e.target.value } : x)))
                          }
                          placeholder="Party / Vendor Name"
                          className="w-full rounded border border-slate-300 px-2 py-1 font-semibold"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          value={r.pan}
                          maxLength={15}
                          onChange={(e) => {
                            const raw = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "");
                            const extracted = extractPanFromGstin(raw);
                            setRows((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, pan: extracted || raw.slice(0, 10) } : x))
                            );
                          }}
                          placeholder="PAN / 15d GSTIN"
                          className="w-full rounded border border-slate-300 px-2 py-1 font-mono uppercase"
                        />
                      </td>
                      <td className="p-2">
                        <select
                          value={r.sectionCode}
                          onChange={(e) =>
                            setRows((prev) => prev.map((x, i) => (i === idx ? { ...x, sectionCode: e.target.value } : x)))
                          }
                          className="w-full rounded border border-slate-300 px-1.5 py-1 font-bold"
                        >
                          {TDS_SECTION_RULES.map((s) => (
                            <option key={s.sectionCode} value={s.sectionCode}>
                              {s.sectionCode}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="p-2">
                        <input
                          type="date"
                          value={r.deductionDate}
                          onChange={(e) =>
                            setRows((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, deductionDate: e.target.value, paymentDate: e.target.value } : x))
                            )
                          }
                          className="w-full rounded border border-slate-300 px-1.5 py-1 font-mono"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          value={r.grossAmount || ""}
                          onChange={(e) =>
                            setRows((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, grossAmount: Number(e.target.value) || 0 } : x))
                            )
                          }
                          className="w-full rounded border border-slate-300 px-2 py-1 font-mono text-right"
                        />
                      </td>
                      <td className="p-2">
                        <input
                          type="number"
                          value={r.deductedTds || ""}
                          onChange={(e) =>
                            setRows((prev) =>
                              prev.map((x, i) => (i === idx ? { ...x, deductedTds: Number(e.target.value) || 0 } : x))
                            )
                          }
                          className="w-full rounded border border-slate-300 px-2 py-1 font-mono text-right"
                        />
                      </td>
                      <td className="p-2 text-right font-mono">
                        {ev ? (
                          <div>
                            <div className="font-bold text-[#4c3cce]">{ev.statutoryRatePct}% → ₹{fmtInr(ev.expectedTds)}</div>
                            <div className="text-[10px] text-slate-500">{ev.ita2025Section}</div>
                          </div>
                        ) : "—"}
                      </td>
                      <td className="p-2 text-[11px]">
                        {ev && ev.warnings.length > 0 ? (
                          <div className="text-rose-700 font-medium space-y-0.5">
                            {ev.warnings.map((w, wi) => (
                              <div key={wi} className="flex items-start gap-1">
                                <AlertTriangle className="h-3 w-3 shrink-0 mt-0.5" />
                                <span>{w}</span>
                              </div>
                            ))}
                          </div>
                        ) : ev ? (
                          <span className="inline-flex items-center gap-1 text-emerald-700 font-semibold">
                            <CheckCircle2 className="h-3.5 w-3.5" /> Compliant ({ev.deducteeType})
                          </span>
                        ) : (
                          <span className="text-slate-400">—</span>
                        )}
                      </td>
                      <td className="p-2 text-center">
                        <button
                          type="button"
                          onClick={() => {
                            pushUndoSnapshot();
                            setRows((prev) => (prev.length > 1 ? prev.filter((_, i) => i !== idx) : [EMPTY_ROW(1, String(Date.now()), istDefaults.todayIso || getIstDefaults().todayIso)]));
                          }}
                          className="text-rose-600 hover:text-rose-800"
                          title="Delete row"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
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

      {/* TAB 2: Exact Challan 281 Guidance */}
      {stepTab === "challan" && (
        <div className="space-y-3">
          {evaluation.challanGuidance.map((ch) => (
            <div key={ch.groupKey} className="bg-white border border-slate-200 rounded-2xl p-4 space-y-2.5 text-xs shadow-sm">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2">
                <div className="flex items-center gap-2">
                  <span className="rounded-lg bg-indigo-100 px-2.5 py-1 font-mono font-bold text-[#4c3cce]">
                    {ch.monthLabel} • Code {ch.nsdlSectionCode} ({ch.sectionLabel})
                  </span>
                  <span className="text-slate-600">Due Date: <strong>{formatDateDdMmYy(ch.dueDate)}</strong> • Minor Head {ch.minorHead}</span>
                </div>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold border ${
                    ch.csiStatus === "MATCHED"
                      ? "border-emerald-200 bg-emerald-50 text-emerald-800"
                      : "border-amber-200 bg-amber-50 text-amber-800"
                  }`}
                >
                  Payable: ₹{fmtInr(ch.totalChallanPayable)} ({ch.csiStatus})
                </span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-[11px] bg-slate-50 p-2.5 rounded-xl">
                <div>Principal TDS: <strong>₹{fmtInr(ch.tdsTaxAmount)}</strong></div>
                <div>Int (Sec 399/201(1A)): <strong>₹{fmtInr(ch.interestAmount)}</strong></div>
                <div>Fee (Sec 427/234E): <strong>₹{fmtInr(ch.lateFee234E)}</strong></div>
                <div>BSR / Challan No: <strong>{ch.bsrCode || "Pending"} / {ch.challanSerialNo || "Pending"}</strong></div>
              </div>
              <ol className="list-decimal pl-5 space-y-1 text-slate-700">
                {ch.stepByStepGuide.map((st, sIdx) => (
                  <li key={sIdx}>{st}</li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      )}

      {/* TAB 3: CSI File & Challan Reconciliation */}
      {stepTab === "csi" && (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-3 text-xs shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="font-bold text-slate-900">CSI (Challan Status Inquiry) Verification</h3>
              <p className="text-slate-600">
                Upload <code className="rounded bg-slate-100 px-1 font-mono">.csi</code> from Income Tax e-Filing / Protean OLTAS or enter your paid BSR Code + Challan Serial No. on Deductee rows.
              </p>
            </div>
            <button
              type="button"
              onClick={() => csiInputRef.current?.click()}
              className="rounded-lg bg-[#4c3cce] px-3.5 py-2 font-bold text-white"
            >
              Upload / Replace .CSI
            </button>
          </div>
          {csiSummary ? (
            <div className="space-y-2">
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 text-emerald-900">
                <strong>{csiSummary.fileName}</strong> ({csiSummary.format}): {csiSummary.notes.join(" ")}
              </div>
              {csiSummary.challans.length > 0 && (
                <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-xs">
                  <thead className="bg-slate-100 text-[10px] uppercase">
                    <tr>
                      <th className="p-2 text-left">BSR Code</th>
                      <th className="p-2 text-left">Deposit Date</th>
                      <th className="p-2 text-left">Challan Serial</th>
                      <th className="p-2 text-left">Section</th>
                      <th className="p-2 text-right">Total Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {csiSummary.challans.map((c, i) => (
                      <tr key={i} className="font-mono">
                        <td className="p-2">{c.bsrCode}</td>
                        <td className="p-2">{c.depositDate}</td>
                        <td className="p-2">{c.challanSerialNo}</td>
                        <td className="p-2">{c.sectionCode}</td>
                        <td className="p-2 text-right font-bold">₹{fmtInr(c.totalAmount)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              )}
            </div>
          ) : (
            <div className="text-slate-500 italic">No <code className="rounded bg-slate-100 px-1 font-mono">.csi</code> uploaded yet — use Step 2 above to attach your <code className="rounded bg-slate-100 px-1 font-mono">.csi</code> file.</div>
          )}
        </div>
      )}

      {/* TAB 4: RPU Pre-filled Excel Sheets & FVU Input .TXT */}
      {stepTab === "rpu" && (
        <div className="bg-white border border-slate-200 rounded-2xl p-5 space-y-4 text-xs shadow-sm">
          <div className="space-y-1">
            <h3 className="text-sm font-bold text-slate-900">
              Protean / TIN-NSDL RPU Pre-filled Import Pack &amp; FVU Input Statement (<code className="bg-slate-100 px-1 rounded font-mono text-slate-700">.txt</code>)
            </h3>
            <p className="text-slate-600">
              Per NSDL / Income Tax guidelines, final cryptographically signed <code className="bg-slate-100 px-1 rounded">.fvu</code> files are validated inside Protean&apos;s RPU/FVU Java Utility with your bank-issued <code className="bg-slate-100 px-1 rounded">.csi</code>. Download the pre-filled files below and import directly into RPU with one click!
            </p>
          </div>
          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() =>
                downloadBlob(
                  evaluation.fvuInputText,
                  evaluation.fvuFileName,
                  "text/plain;charset=utf-8"
                )
              }
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#4c3cce] px-4 py-2.5 font-bold text-white hover:bg-[#3f31b8]"
            >
              <Download className="h-4 w-4" /> Download {evaluation.fvuFileName} (NSDL FVU Input)
            </button>
            <button
              type="button"
              onClick={() =>
                downloadBlob(
                  evaluation.rpuChallanCsv,
                  `RPU_CHALLAN_${deductor.formType}_${deductor.quarter}.csv`,
                  "text/csv;charset=utf-8"
                )
              }
              className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 font-bold text-white hover:bg-emerald-700"
            >
              <FileSpreadsheet className="h-4 w-4" /> Download RPU Challan Sheet (.csv)
            </button>
            <button
              type="button"
              onClick={() =>
                downloadBlob(
                  evaluation.rpuDeducteeCsv,
                  `RPU_DEDUCTEE_${deductor.formType}_${deductor.quarter}.csv`,
                  "text/csv;charset=utf-8"
                )
              }
              className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-2.5 font-bold text-emerald-900 hover:bg-emerald-100"
            >
              <FileSpreadsheet className="h-4 w-4" /> Download RPU Deductee Sheet (.csv)
            </button>
          </div>
          <pre className="max-h-64 overflow-auto rounded-xl bg-slate-900 p-3.5 font-mono text-[11px] text-emerald-300">
            {evaluation.fvuInputText}
          </pre>
        </div>
      )}
    </div>
  );
}
