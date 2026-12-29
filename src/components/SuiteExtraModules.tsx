"use client";

import { useState } from "react";
import {
  AlertTriangle,
  Archive,
  CheckCircle2,
  Download,
  ExternalLink,
  FolderLock,
  HardDrive,
  History,
  ShieldCheck,
  Trash2,
} from "lucide-react";
import type {
  CompanyApplicability,
  DmsDocRecord,
  ServiceTaxRecord,
  VatReturnRecord,
} from "@/lib/compliance-suite";

function fmt(n: number) {
  return (Number(n) || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function downloadJson(filename: string, data: unknown) {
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

export interface StorageStats {
  totalVouchers: number;
  totalParties: number;
  totalAttachments: number;
  attachmentsBytes: number;
  dmsRecords: number;
  rocRecords: number;
  vatRecords: number;
  serviceTaxRecords: number;
  tasksCount: number;
}

export interface AuditChecksSummary {
  openTasks: number;
  sftTriggers: number;
  sftExposure: number;
  partiesMissingTaxId: number;
  pendingRoc: number;
  openVat: number;
  openServiceTax: number;
}

interface ExtraTabBaseProps {
  tenantId: string;
  entityName: string;
  busy: boolean;
  setBusy: (v: boolean) => void;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}

// ==================== 1. DMS — CLIENT DOCUMENT VAULT ====================
export function DmsVaultPanel({
  tenantId,
  entityName,
  busy,
  setBusy,
  onStatus,
  onError,
  docs,
  onUpdated,
}: ExtraTabBaseProps & { docs: DmsDocRecord[]; onUpdated: (next: DmsDocRecord[]) => void }) {
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState<DmsDocRecord["category"]>("ITR");
  const [fy, setFy] = useState("2025-26");
  const [refNo, setRefNo] = useState("");
  const [fileUrl, setFileUrl] = useState("");
  const [tags, setTags] = useState("");
  const [notes, setNotes] = useState("");
  const [filterCat, setFilterCat] = useState("ALL");

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_dms_doc",
          tenantId,
          title: title.trim(),
          category,
          fy,
          refNo,
          fileUrl,
          tags,
          notes,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "DMS save failed");
      onUpdated(Array.isArray(json.store?.dmsDocs) ? json.store.dmsDocs : []);
      setTitle("");
      setRefNo("");
      setFileUrl("");
      setTags("");
      setNotes("");
      onStatus(`DMS document saved for ${entityName}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "DMS save failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_dms_doc", tenantId, id }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Delete failed");
      onUpdated(Array.isArray(json.store?.dmsDocs) ? json.store.dmsDocs : []);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setBusy(false);
    }
  }

  const visible = docs.filter((d) => filterCat === "ALL" || d.category === filterCat);

  return (
    <div className="space-y-4">
      <form onSubmit={handleAdd} className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="font-bold text-slate-900 flex items-center gap-1.5 text-sm">
              <FolderLock className="h-4 w-4 text-[#4c3cce]" />
              DMS — Client Document Vault ({docs.length} indexed)
            </h4>
            <p className="text-[11px] text-slate-500">Index acknowledgements, notices, audited BS, KYC, BOE/SB links &amp; Drive URLs by FY &amp; category.</p>
          </div>
          <button type="button" onClick={() => downloadJson(`DMS_Index_${entityName.replace(/\W+/g, "_")}.json`, docs)} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold">
            <Download className="h-3.5 w-3.5" /> Export Index
          </button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2">
          <input value={title} onChange={(e) => setTitle(e.target.value)} required placeholder="Document Title (e.g. ITR-V Ack)" className="lg:col-span-2 rounded-lg border border-slate-300 px-2.5 py-1.5" />
          <select value={category} onChange={(e) => setCategory(e.target.value as DmsDocRecord["category"])} aria-label="DMS category" className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-semibold">
            {["ITR", "GST", "TDS", "AUDIT", "ROC", "CUSTOMS", "BANK", "KYC", "OTHER"].map((c) => <option key={c} value={c}>{c}</option>)}
          </select>
          <input value={fy} onChange={(e) => setFy(e.target.value)} placeholder="FY 2025-26" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
          <input value={refNo} onChange={(e) => setRefNo(e.target.value)} placeholder="Ack / DIN / Ref No" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
          <button type="submit" disabled={busy} className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-bold text-white hover:bg-[#3f31b8]">Save to Vault</button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <input value={fileUrl} onChange={(e) => setFileUrl(e.target.value)} placeholder="File URL (https://drive... or /api/byos/file/...)" className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
          <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="Tags (e.g. signed, udin, original)" className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Notes..." className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
        </div>
      </form>

      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
        <div className="flex flex-wrap gap-1.5">
          {["ALL", "ITR", "GST", "TDS", "AUDIT", "ROC", "CUSTOMS", "BANK", "KYC", "OTHER"].map((c) => (
            <button key={c} type="button" onClick={() => setFilterCat(c)} className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${filterCat === c ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-slate-50 text-slate-600 border-slate-200"}`}>
              {c}
            </button>
          ))}
        </div>
        <div className="overflow-x-auto rounded-lg border border-slate-200">
          <table className="w-full text-[11px]">
            <thead className="bg-slate-50 border-b text-left text-slate-600">
              <tr>
                <th className="py-1.5 px-2.5">Cat / FY</th>
                <th className="py-1.5 px-2.5">Title &amp; Notes</th>
                <th className="py-1.5 px-2.5">Ref No</th>
                <th className="py-1.5 px-2.5">Link</th>
                <th className="py-1.5 px-2.5 text-right"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {visible.map((d) => (
                <tr key={d.id}>
                  <td className="py-1.5 px-2.5 whitespace-nowrap">
                    <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce] mr-1">{d.category}</span>
                    <span className="font-mono text-slate-600">{d.fy}</span>
                  </td>
                  <td className="py-1.5 px-2.5">
                    <div className="font-semibold text-slate-900">{d.title}</div>
                    {(d.tags || d.notes) && <div className="text-[10px] text-slate-500">{[d.tags, d.notes].filter(Boolean).join(" • ")}</div>}
                  </td>
                  <td className="py-1.5 px-2.5 font-mono text-slate-700">{d.refNo || "—"}</td>
                  <td className="py-1.5 px-2.5">
                    {d.fileUrl ? (
                      <a href={d.fileUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-semibold text-[#4c3cce] hover:underline">
                        Open <ExternalLink className="h-3 w-3" />
                      </a>
                    ) : "—"}
                  </td>
                  <td className="py-1.5 px-2.5 text-right">
                    <button type="button" onClick={() => void handleDelete(d.id)} aria-label="Delete DMS document" className="text-slate-400 hover:text-rose-600">
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </td>
                </tr>
              ))}
              {visible.length === 0 && <tr><td colSpan={5} className="py-6 text-center text-slate-400">No documents indexed in this category yet.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

// ==================== 2. CHK — UNIFIED AUDIT VERIFIER HUB ====================
export function AuditVerifierChkPanel({
  audit,
  applicability,
  totalAssets,
  totalLiabilities,
  totalEquity,
  onJump,
}: {
  audit: AuditChecksSummary | null;
  applicability: CompanyApplicability;
  totalAssets: number;
  totalLiabilities: number;
  totalEquity: number;
  onJump: (target: "gst" | "itr" | "tasks" | "sft" | "roc" | "vat" | "serve" | "parties") => void;
}) {
  const bsDiff = Math.abs(totalAssets - (totalLiabilities + totalEquity));
  const items: Array<{ label: string; ok: boolean; value: string; note: string; action?: () => void }> = [
    {
      label: "Balance Sheet Equation (Assets = Liab + Equity)",
      ok: bsDiff < 1,
      value: bsDiff < 1 ? "BALANCED" : `Diff ₹${fmt(bsDiff)}`,
      note: "Verified from live Trial Balance totals.",
      action: () => onJump("itr"),
    },
    {
      label: "MCA Rule 11(g) Edit Log Compliance",
      ok: true,
      value: applicability.editLogMandatory ? "MANDATORY LOCKED ON" : "ACTIVE (OPT-IN)",
      note: `${applicability.constitution} • ${applicability.applicableItrForm}`,
    },
    {
      label: "SFT Form 61A High-Value Cash Triggers",
      ok: (audit?.sftTriggers || 0) === 0,
      value: `${audit?.sftTriggers || 0} flags (₹${fmt(audit?.sftExposure || 0)})`,
      note: "Rule 114E cash ≥ ₹2L / aggregate ≥ ₹10L scanner.",
      action: () => onJump("sft"),
    },
    {
      label: "Parties Missing Both GSTIN & PAN",
      ok: (audit?.partiesMissingTaxId || 0) === 0,
      value: `${audit?.partiesMissingTaxId || 0} parties`,
      note: "Check Sec 194Q/206C/GSTR-1 completeness.",
      action: () => onJump("parties"),
    },
    {
      label: "Open Compliance Calendar Tasks",
      ok: (audit?.openTasks || 0) === 0,
      value: `${audit?.openTasks || 0} open`,
      note: "GST/ITR/TDS/Audit/ROC due-date tracker.",
      action: () => onJump("tasks"),
    },
    {
      label: "Pending ROC / MCA Filings",
      ok: !applicability.applicableServices.roc || (audit?.pendingRoc || 0) === 0,
      value: applicability.applicableServices.roc ? `${audit?.pendingRoc || 0} pending` : "N/A for profile",
      note: "AOC-4, MGT-7/7A, DIR-3 KYC, ADT-1, DPT-3, MSME-1.",
      action: () => onJump("roc"),
    },
    {
      label: "Open Legacy VAT / Service Tax Cases",
      ok: (audit?.openVat || 0) + (audit?.openServiceTax || 0) === 0,
      value: `VAT: ${audit?.openVat || 0} • ST-3: ${audit?.openServiceTax || 0}`,
      note: "Pre-GST / non-GST arrears & assessments.",
      action: () => onJump("vat"),
    },
  ];

  const passCnt = items.filter((i) => i.ok).length;

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="font-bold text-slate-900 flex items-center gap-1.5 text-sm">
            <ShieldCheck className="h-4 w-4 text-[#4c3cce]" />
            Chk — Unified Audit &amp; Compliance Health Verifier
          </h4>
          <p className="text-[11px] text-slate-500">Live multi-module audit status: <strong>{passCnt}/{items.length}</strong> checks clean.</p>
        </div>
        <button type="button" onClick={() => onJump("gst")} className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-1.5 font-bold text-[#4c3cce]">
          Open GST Exceptions →
        </button>
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
        {items.map((it) => (
          <div key={it.label} className={`rounded-xl border p-3 flex items-start justify-between gap-2 ${it.ok ? "border-emerald-200 bg-emerald-50/40" : "border-amber-200 bg-amber-50/50"}`}>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 font-bold text-slate-900 text-xs">
                {it.ok ? <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0" /> : <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0" />}
                <span className="truncate">{it.label}</span>
              </div>
              <div className="mt-1 text-[11px] font-mono font-bold text-slate-800">{it.value}</div>
              <div className="text-[10px] text-slate-500">{it.note}</div>
            </div>
            {it.action && (
              <button type="button" onClick={it.action} className="shrink-0 rounded border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-50">
                Open →
              </button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

// ==================== 3. VAT — LEGACY STATE VAT / NON-GST GOODS ====================
export function LegacyVatPanel({
  tenantId,
  busy,
  setBusy,
  onStatus,
  onError,
  records,
  onUpdated,
}: ExtraTabBaseProps & { records: VatReturnRecord[]; onUpdated: (next: VatReturnRecord[]) => void }) {
  const [stateName, setStateName] = useState("Delhi");
  const [returnType, setReturnType] = useState<VatReturnRecord["returnType"]>("DVAT-16");
  const [period, setPeriod] = useState("FY 2025-26");
  const [grossTurnover, setGrossTurnover] = useState(0);
  const [taxableTurnover, setTaxableTurnover] = useState(0);
  const [outputVat, setOutputVat] = useState(0);
  const [inputVatCredit, setInputVatCredit] = useState(0);
  const [status, setStatus] = useState<VatReturnRecord["status"]>("PENDING");
  const [remarks, setRemarks] = useState("");

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_vat_return",
          tenantId,
          stateName,
          returnType,
          period,
          grossTurnover,
          taxableTurnover,
          outputVat,
          inputVatCredit,
          status,
          remarks,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "VAT save failed");
      onUpdated(Array.isArray(json.store?.vatReturns) ? json.store.vatReturns : []);
      setRemarks("");
      onStatus(`State VAT ${returnType} (${period}) saved.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "VAT save failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_vat_return", tenantId, id }),
      });
      const json = await res.json();
      if (res.ok) onUpdated(Array.isArray(json.store?.vatReturns) ? json.store.vatReturns : []);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={handleSave} className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="font-bold text-slate-900 flex items-center gap-1.5 text-sm">
              <History className="h-4 w-4 text-orange-600" />
              VAT — Legacy State VAT / CST &amp; Non-GST Goods Register
            </h4>
            <p className="text-[11px] text-slate-500">For Petroleum/Diesel/Liquor, non-GST goods, and pre-GST VAT assessments (DVAT-16, VAT-200, CST-I).</p>
          </div>
          <button type="button" onClick={() => downloadJson("Legacy_VAT_Returns.json", records)} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold">
            <Download className="h-3.5 w-3.5" /> Export JSON
          </button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2">
          <input value={stateName} onChange={(e) => setStateName(e.target.value)} placeholder="State" className="rounded-lg border border-slate-300 px-2 py-1.5" />
          <select value={returnType} onChange={(e) => setReturnType(e.target.value as VatReturnRecord["returnType"])} aria-label="VAT return type" className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono font-bold">
            {["DVAT-16", "VAT-200", "FORM-231", "CST-I", "ASSESSMENT", "OTHER"].map((t) => <option key={t} value={t}>{t}</option>)}
          </select>
          <input value={period} onChange={(e) => setPeriod(e.target.value)} placeholder="Period" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
          <input type="number" value={grossTurnover} onChange={(e) => setGrossTurnover(Number(e.target.value) || 0)} placeholder="Gross TO" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
          <input type="number" value={taxableTurnover} onChange={(e) => setTaxableTurnover(Number(e.target.value) || 0)} placeholder="Taxable" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
          <input type="number" value={outputVat} onChange={(e) => setOutputVat(Number(e.target.value) || 0)} placeholder="Out VAT" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
          <input type="number" value={inputVatCredit} onChange={(e) => setInputVatCredit(Number(e.target.value) || 0)} placeholder="ITC" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
          <button type="submit" disabled={busy} className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-bold text-white">Save VAT</button>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
          <select value={status} onChange={(e) => setStatus(e.target.value as VatReturnRecord["status"])} aria-label="VAT status" className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-semibold">
            {["PENDING", "DRAFT", "FILED", "APPEAL"].map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
          <input value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Assessment order / commodity / C-Form note..." className="sm:col-span-2 rounded-lg border border-slate-300 px-2.5 py-1.5" />
        </div>
      </form>
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm overflow-x-auto">
        <table className="w-full text-[11px]">
          <thead className="bg-slate-50 border-b text-left text-slate-600">
            <tr><th className="py-1.5 px-2">State / Form</th><th className="py-1.5 px-2">Period</th><th className="py-1.5 px-2 text-right">Out VAT</th><th className="py-1.5 px-2 text-right">ITC</th><th className="py-1.5 px-2 text-right">Net Payable</th><th className="py-1.5 px-2">Status</th><th className="py-1.5 px-2"></th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {records.map((r) => (
              <tr key={r.id}>
                <td className="py-1.5 px-2 font-bold">{r.stateName} <span className="font-mono text-[#4c3cce]">{r.returnType}</span></td>
                <td className="py-1.5 px-2 font-mono">{r.period}</td>
                <td className="py-1.5 px-2 text-right font-mono">₹{fmt(r.outputVat)}</td>
                <td className="py-1.5 px-2 text-right font-mono">₹{fmt(r.inputVatCredit)}</td>
                <td className="py-1.5 px-2 text-right font-mono font-bold">₹{fmt(r.netPayable)}</td>
                <td className="py-1.5 px-2"><span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">{r.status}</span></td>
                <td className="py-1.5 px-2 text-right"><button type="button" onClick={() => void handleDelete(r.id)} aria-label="Delete VAT record" className="text-slate-400 hover:text-rose-600"><Trash2 className="h-3.5 w-3.5" /></button></td>
              </tr>
            ))}
            {records.length === 0 && <tr><td colSpan={7} className="py-6 text-center text-slate-400">No State VAT / non-GST return records logged yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ==================== 4. SERVE — LEGACY SERVICE TAX (ST-3) ====================
export function LegacyServiceTaxPanel({
  tenantId,
  busy,
  setBusy,
  onStatus,
  onError,
  records,
  onUpdated,
}: ExtraTabBaseProps & { records: ServiceTaxRecord[]; onUpdated: (next: ServiceTaxRecord[]) => void }) {
  const [stcNumber, setStcNumber] = useState("");
  const [period, setPeriod] = useState("Oct 2016 - Mar 2017");
  const [serviceCategory, setServiceCategory] = useState("Works Contract / General Service");
  const [taxableValue, setTaxableValue] = useState(0);
  const [serviceTaxAmount, setServiceTaxAmount] = useState(0);
  const [cenvatCredit, setCenvatCredit] = useState(0);
  const [interestPenalty, setInterestPenalty] = useState(0);
  const [noticeRef, setNoticeRef] = useState("");
  const [status, setStatus] = useState<ServiceTaxRecord["status"]>("OPEN");
  const [remarks, setRemarks] = useState("");

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "upsert_service_tax",
          tenantId,
          stcNumber,
          period,
          serviceCategory,
          taxableValue,
          serviceTaxAmount,
          cenvatCredit,
          interestPenalty,
          noticeRef,
          status,
          remarks,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Service Tax save failed");
      onUpdated(Array.isArray(json.store?.serviceTaxReturns) ? json.store.serviceTaxReturns : []);
      setNoticeRef("");
      setRemarks("");
      onStatus(`Service Tax ST-3 (${period}) saved.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Service Tax save failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: string) {
    setBusy(true);
    try {
      const res = await fetch("/api/compliance/suite", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_service_tax", tenantId, id }),
      });
      const json = await res.json();
      if (res.ok) onUpdated(Array.isArray(json.store?.serviceTaxReturns) ? json.store.serviceTaxReturns : []);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <form onSubmit={handleSave} className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="font-bold text-slate-900 flex items-center gap-1.5 text-sm">
              <Archive className="h-4 w-4 text-amber-600" />
              Serve — Legacy Service Tax (ST-3) &amp; SVLDRS Arrears Tracker
            </h4>
            <p className="text-[11px] text-slate-500">Track pre-July 2017 ST-3 returns, CENVAT credit, SCN adjudication, CESTAT appeals &amp; SVLDRS closure.</p>
          </div>
          <button type="button" onClick={() => downloadJson("Legacy_ServiceTax_ST3.json", records)} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold">
            <Download className="h-3.5 w-3.5" /> Export JSON
          </button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-2">
          <input value={stcNumber} onChange={(e) => setStcNumber(e.target.value)} placeholder="STC Reg No." className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono uppercase" />
          <input value={period} onChange={(e) => setPeriod(e.target.value)} placeholder="Half-Year Period" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
          <input value={serviceCategory} onChange={(e) => setServiceCategory(e.target.value)} placeholder="Service Category" className="rounded-lg border border-slate-300 px-2 py-1.5" />
          <input type="number" value={taxableValue} onChange={(e) => setTaxableValue(Number(e.target.value) || 0)} placeholder="Taxable Val" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
          <input type="number" value={serviceTaxAmount} onChange={(e) => setServiceTaxAmount(Number(e.target.value) || 0)} placeholder="ST + Cess" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
          <button type="submit" disabled={busy} className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-bold text-white">Save ST-3</button>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <input type="number" value={cenvatCredit} onChange={(e) => setCenvatCredit(Number(e.target.value) || 0)} placeholder="CENVAT Credit" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
          <input type="number" value={interestPenalty} onChange={(e) => setInterestPenalty(Number(e.target.value) || 0)} placeholder="Interest/Penalty" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
          <input value={noticeRef} onChange={(e) => setNoticeRef(e.target.value)} placeholder="SCN / SVLDRS Ref" className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
          <select value={status} onChange={(e) => setStatus(e.target.value as ServiceTaxRecord["status"])} aria-label="Service tax status" className="rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-semibold">
            {["OPEN", "FILED", "SVLDRS_CLOSED", "APPEAL"].map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <input value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Hearing date / appeal notes..." className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5" />
      </form>
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm overflow-x-auto">
        <table className="w-full text-[11px]">
          <thead className="bg-slate-50 border-b text-left text-slate-600">
            <tr><th className="py-1.5 px-2">STC / Period</th><th className="py-1.5 px-2">Service</th><th className="py-1.5 px-2 text-right">ST + Cess</th><th className="py-1.5 px-2 text-right">CENVAT</th><th className="py-1.5 px-2">Notice Ref</th><th className="py-1.5 px-2">Status</th><th className="py-1.5 px-2"></th></tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {records.map((r) => (
              <tr key={r.id}>
                <td className="py-1.5 px-2 font-mono"><div className="font-bold">{r.stcNumber || "—"}</div><div className="text-[10px] text-slate-500">{r.period}</div></td>
                <td className="py-1.5 px-2">{r.serviceCategory}</td>
                <td className="py-1.5 px-2 text-right font-mono font-bold">₹{fmt(r.serviceTaxAmount)}</td>
                <td className="py-1.5 px-2 text-right font-mono">₹{fmt(r.cenvatCredit)}</td>
                <td className="py-1.5 px-2 font-mono">{r.noticeRef || "—"}</td>
                <td className="py-1.5 px-2"><span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">{r.status}</span></td>
                <td className="py-1.5 px-2 text-right"><button type="button" onClick={() => void handleDelete(r.id)} aria-label="Delete ST-3 record" className="text-slate-400 hover:text-rose-600"><Trash2 className="h-3.5 w-3.5" /></button></td>
              </tr>
            ))}
            {records.length === 0 && <tr><td colSpan={7} className="py-6 text-center text-slate-400">No legacy Service Tax (ST-3) records logged yet.</td></tr>}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ==================== 5. SPACE — CLOUD STORAGE & COMPLIANCE BACKUP ====================
export function CloudSpacePanel({
  entityName,
  stats,
  fullBackupPayload,
  onOpenByos,
}: {
  entityName: string;
  stats: StorageStats | null;
  fullBackupPayload: unknown;
  onOpenByos: () => void;
}) {
  const mb = ((stats?.attachmentsBytes || 0) / (1024 * 1024)).toFixed(2);
  const cards = [
    ["Posted & Draft Vouchers", String(stats?.totalVouchers ?? 0)],
    ["Party / Ledger Profiles", String(stats?.totalParties ?? 0)],
    ["Bill Attachments", `${stats?.totalAttachments ?? 0} (${mb} MB)`],
    ["DMS Vault Indexed", String(stats?.dmsRecords ?? 0)],
    ["ROC / MCA Filings", String(stats?.rocRecords ?? 0)],
    ["Compliance Tasks", String(stats?.tasksCount ?? 0)],
    ["Legacy VAT Records", String(stats?.vatRecords ?? 0)],
    ["Legacy ST-3 Records", String(stats?.serviceTaxRecords ?? 0)],
  ];

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="font-bold text-slate-900 flex items-center gap-1.5 text-sm">
            <HardDrive className="h-4 w-4 text-cyan-600" />
            Space — Workspace Storage, BYOS Cloud Drive &amp; Compliance Backup
          </h4>
          <p className="text-[11px] text-slate-500">Live PostgreSQL + VPS attachment footprint for <strong>{entityName}</strong>.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={() => downloadJson(`EasyAccount_Compliance_Backup_${entityName.replace(/\W+/g, "_")}.json`, fullBackupPayload)} className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-bold text-white">
            <Download className="h-3.5 w-3.5" /> Export Full JSON Backup
          </button>
          <button type="button" onClick={onOpenByos} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700">
            Connect BYOS / Drive →
          </button>
        </div>
      </div>
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        {cards.map(([lbl, val]) => (
          <div key={lbl} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <div className="text-[10px] font-semibold text-slate-500">{lbl}</div>
            <div className="mt-1 text-sm font-extrabold font-mono text-slate-900">{val}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
