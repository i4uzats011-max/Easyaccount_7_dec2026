"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import {
  AlertTriangle,
  Banknote,
  Copy,
  Download,
  ExternalLink,
  FileWarning,
  Landmark,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type { Entity, Voucher } from "@/db/schema";
import {
  IT_PORTAL_API_MATRIX,
  emptyItPortalHubStore,
  parseAisTis26AsText,
  scanBooksForItNoticeRisks,
  type ItChallanRecord,
  type ItNoticeFormType,
  type ItNoticeRecord,
  type ItPortalHubStore,
  type ItReplyTone,
  type ItReturnTrackerRecord,
} from "@/lib/income-tax-portal-hub";

type SubTab = "notices" | "challans" | "returns" | "schemas" | "apis";

function fmt(n: number) {
  return (Number(n) || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function downloadJson(name: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function getDefaultAssessmentYear(): string {
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
  const sy = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  return `${sy + 1}-${String((sy + 2) % 100).padStart(2, "0")}`;
}

export function IncomeTaxPortalApiHub({
  tenantId,
  entity,
  vouchers,
  periodLabel,
  onStatus,
  onError,
}: {
  tenantId: string;
  entity: Entity | null;
  vouchers: Voucher[];
  periodLabel?: string;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}) {
  const entityId = entity?.id || "";
  const pan = entity?.pan_number || "";
  const [subTab, setSubTab] = useState<SubTab>("notices");
  const [store, setStore] = useState<ItPortalHubStore>(emptyItPortalHubStore);
  const [mlSamples, setMlSamples] = useState(0);
  const [busy, setBusy] = useState(false);

  // Notice Form
  const [defaultAy] = useState(getDefaultAssessmentYear);
  const [nDin, setNDin] = useState("");
  const [nForm, setNForm] = useState<ItNoticeFormType>("143(1)");
  const [nAy, setNAy] = useState(() => defaultAy);
  const [nDue, setNDue] = useState(() => new Date(Date.now() + 5.5 * 3600 * 1000 + 15 * 86400000).toISOString().slice(0, 10));
  const [nTax, setNTax] = useState("");
  const [nInt, setNInt] = useState("");
  const [nPen, setNPen] = useState("");
  const [nSubj, setNSubj] = useState("");

  // ML Reply Modal
  const [replyTarget, setReplyTarget] = useState<(Partial<ItNoticeRecord> & { formType: ItNoticeFormType; din: string }) | null>(null);
  const [replyTone, setReplyTone] = useState<ItReplyTone>("LEGAL_DETAILED");
  const [replyUseLlm, setReplyUseLlm] = useState(false);
  const [replyLoading, setReplyLoading] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [replySections, setReplySections] = useState<string[]>([]);
  const [replyAnnexures, setReplyAnnexures] = useState<string[]>([]);
  const [replyEngine, setReplyEngine] = useState("");

  // Challan 280 / 281 Form
  const [chType, setChType] = useState<"280" | "281">("280");
  const [chHead, setChHead] = useState<ItChallanRecord["minorHead"]>("100_ADVANCE_TAX");
  const [chAy, setChAy] = useState(() => defaultAy);
  const [chTax, setChTax] = useState("");
  const [chInt, setChInt] = useState("");
  const [chPen, setChPen] = useState("");

  // Versioned ITD Forms & Schemas (PostgreSQL JSONB — Old + New, Standalone Suite Ready)
  type ItdSchemaRow = {
    schema_key: string;
    form_code: string;
    category: string;
    suite_group: string;
    standalone_eligible: boolean;
    version: string;
    status: "ACTIVE" | "LEGACY";
    effective_from: string;
    effective_to: string;
    title: string;
    source: string;
    schema_jsonb: { applicableTo?: string; keyFields?: string[]; sections?: string[]; notes?: string };
  };
  const [itdSchemas, setItdSchemas] = useState<ItdSchemaRow[]>([]);
  const [itdSchemasLoading, setItdSchemasLoading] = useState(false);
  const [itdStatusFilter, setItdStatusFilter] = useState<"ALL" | "ACTIVE" | "LEGACY">("ALL");
  const [itdCatFilter, setItdCatFilter] = useState<string>("ALL");

  const loadItdSchemas = useCallback(async () => {
    setItdSchemasLoading(true);
    try {
      const res = await fetch("/api/incometax/schemas");
      const json = await res.json();
      if (res.ok && Array.isArray(json.schemas)) setItdSchemas(json.schemas);
    } catch {
      // keep previous state
    } finally {
      setItdSchemasLoading(false);
    }
  }, []);

  useEffect(() => {
    if (subTab === "schemas" && itdSchemas.length === 0) void loadItdSchemas();
  }, [subTab, itdSchemas.length, loadItdSchemas]);
  const [chBsr, setChBsr] = useState("");
  const [chCin, setChCin] = useState("");

  // Return / Refund Tracker
  const [rtForm, setRtForm] = useState<ItReturnTrackerRecord["formCode"]>("ITR-6");
  const [rtAy, setRtAy] = useState(() => defaultAy);
  const [rtAck, setRtAck] = useState("");
  const [rtStatus, setRtStatus] = useState<ItReturnTrackerRecord["status"]>("DRAFT");
  const [rtRefund, setRtRefund] = useState("");

  useEffect(() => {
    if (!tenantId || !entityId) return;
    let cancelled = false;
    const ctrl = new AbortController();
    queueMicrotask(() => {
      if (!cancelled) {
        setStore(emptyItPortalHubStore());
        setMlSamples(0);
      }
    });
    fetch(`/api/incometax/portal-hub?tenantId=${encodeURIComponent(tenantId)}&entityId=${encodeURIComponent(entityId)}`, {
      cache: "no-store",
      signal: ctrl.signal,
    })
      .then((r) => (r.ok ? r.json().catch(() => null) : null))
      .then((j: { ok?: boolean; store?: ItPortalHubStore; mlSamplesTrained?: number } | null) => {
        if (!cancelled && j?.ok && j.store) {
          setStore(j.store);
          if (typeof j.mlSamplesTrained === "number") setMlSamples(j.mlSamplesTrained);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
      ctrl.abort();
    };
  }, [tenantId, entityId]);

  useEffect(() => {
    if (!replyTarget) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        ev.stopPropagation();
        ev.stopImmediatePropagation();
        setReplyTarget(null);
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [replyTarget]);

  const mutate = useCallback(
    async (payload: Record<string, unknown>, okMsg: string) => {
      if (!tenantId || !entityId) return false;
      setBusy(true);
      onError(null);
      try {
        const res = await fetch("/api/incometax/portal-hub", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ tenantId, entityId, ...payload }),
        });
        const j = (await res.json().catch(() => ({}))) as { ok?: boolean; store?: ItPortalHubStore; mlSamplesTrained?: number; error?: string };
        if (!res.ok || !j.ok) {
          onError(j.error || `Failed (${res.status})`);
          return false;
        }
        if (j.store) setStore(j.store);
        if (typeof j.mlSamplesTrained === "number") setMlSamples(j.mlSamplesTrained);
        onStatus(okMsg);
        return true;
      } catch (e) {
        onError(e instanceof Error ? e.message : "Network error");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [tenantId, entityId, onError, onStatus]
  );

  const generateReply = useCallback(
    async (
      target: Partial<ItNoticeRecord> & { formType: ItNoticeFormType; din: string },
      toneOverride?: ItReplyTone,
      useLlmOverride?: boolean
    ) => {
      if (!tenantId || !entityId) return;
      setReplyTarget(target);
      setReplyLoading(true);
      onError(null);
      try {
        const res = await fetch("/api/incometax/portal-hub", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            action: "generate_reply",
            tenantId,
            entityId,
            tone: toneOverride ?? replyTone,
            useLlm: useLlmOverride ?? replyUseLlm,
            notice: {
              formType: target.formType,
              din: target.din,
              assessmentYear: target.assessmentYear || defaultAy,
              taxDemand: Number(target.taxDemand || 0),
              interestDemand: Number(target.interestDemand || 0),
              penaltyDemand: Number(target.penaltyDemand || 0),
              dueDate: target.dueDate,
              subject: target.subject || "",
            },
          }),
        });
        const j = await res.json().catch(() => ({}));
        if (!res.ok || !j.ok || !j.draft) {
          onError(j.error || "Could not draft Income Tax reply");
          return;
        }
        setReplyText(j.draft.replyText);
        setReplySections(j.draft.sectionsCited || []);
        setReplyAnnexures(j.draft.annexureChecklist || []);
        setReplyEngine(j.draft.engineUsed || "");
        if (typeof j.mlSamplesTrained === "number") setMlSamples(j.mlSamplesTrained);
      } catch (e) {
        onError(e instanceof Error ? e.message : "Network error");
      } finally {
        setReplyLoading(false);
      }
    },
    [tenantId, entityId, replyTone, replyUseLlm, defaultAy, onError]
  );

  const entityVouchers = useMemo(() => vouchers.filter((v) => !entityId || v.entity_id === entityId), [vouchers, entityId]);
  const itRisks = useMemo(() => scanBooksForItNoticeRisks(entityVouchers), [entityVouchers]);
  const booksTurnover = useMemo(
    () =>
      Math.max(
        0,
        entityVouchers.reduce((s, v) => {
          if (v.status && v.status !== "POSTED") return s;
          const val = Math.abs(Number(v.taxable_amount || v.total_amount || 0));
          if (v.voucher_type === "SALES") return s + val;
          if (v.voucher_type === "CREDIT_NOTE") return s - val;
          return s;
        }, 0)
      ),
    [entityVouchers]
  );
  const booksTds = useMemo(
    () => entityVouchers.filter((v) => !v.status || v.status === "POSTED").reduce((s, v) => s + Number(v.tds_amount || 0), 0),
    [entityVouchers]
  );

  const handleAisUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    const text = await file.text().catch(() => "");
    const parsed = parseAisTis26AsText(text);
    if (!parsed) {
      onError("Uploaded AIS/TIS/26AS file did not contain recognizable income or TDS columns.");
      return;
    }
    void mutate(
      { action: "save_ais_summary", ...parsed },
      `Imported ${file.name} (${parsed.sourceLabel}) — TDS ₹${fmt(parsed.totalTdsCredit)} ✓`
    );
  };

  return (
    <div className="space-y-4 pb-24 text-xs">
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <ShieldCheck className="h-4 w-4 shrink-0 text-[#4c3cce]" />
              Income Tax &amp; TRACES Portal Hub — Notices, ML Replies, Challans &amp; AIS/26AS
            </h3>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Entity: <strong>{entity?.name || "Select Company"}</strong> (PAN: <span className="font-mono">{pan || "—"}</span>) • Self-Learning ML Samples: <strong>{mlSamples}</strong>
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <a href="https://eportal.incometax.gov.in/" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 text-[11px] font-semibold text-[#4c3cce]">
              e-Filing Portal <ExternalLink className="h-3 w-3" />
            </a>
            <a href="https://www.tdscpc.gov.in/" target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700">
              TRACES <ExternalLink className="h-3 w-3" />
            </a>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 bg-slate-100 p-1 rounded-lg">
          {(
            [
              ["notices", `Notices & ML Replies (${store.notices.length})`, FileWarning],
              ["challans", `Challans 280/281 & AIS/26AS (${store.challans.length})`, Banknote],
              ["returns", `ITR / 3CD / Refunds (${store.returns.length})`, Landmark],
              ["schemas", `All ITD Forms & Schemas (${itdSchemas.length || 51})`, ShieldCheck],
              ["apis", "API Capability Matrix", ShieldCheck],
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

      {subTab === "notices" && (
        <div className="space-y-4">
          {/* Risk Scanner */}
          <div className="bg-white border border-amber-200 rounded-xl p-4 shadow-sm space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="font-bold text-slate-900 flex items-center gap-1.5">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
                  Proactive IT &amp; Form 3CD Notice-Risk Scanner (POSTED Books)
                </h4>
                <p className="text-[11px] text-slate-500">Flags Sec 40A(3), 269SS/269T, 269ST &amp; 43B(h) MSME &gt;45d triggers before CPC/NaFAC notices arrive.</p>
              </div>
              <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-bold ${itRisks.length > 0 ? "bg-amber-100 text-amber-900" : "bg-emerald-100 text-emerald-800"}`}>
                {itRisks.length > 0 ? `${itRisks.length} Risk Trigger${itRisks.length === 1 ? "" : "s"}` : "Clean Books ✓"}
              </span>
            </div>
            {itRisks.length > 0 && (
              <div className="overflow-x-auto max-h-56">
                <table className="w-full text-[11px]">
                  <thead className="bg-amber-50/70 text-amber-950">
                    <tr>
                      <th className="py-1.5 px-2 text-left">Section / Form</th>
                      <th className="py-1.5 px-2 text-left">Voucher</th>
                      <th className="py-1.5 px-2 text-left">Risk</th>
                      <th className="py-1.5 px-2 text-right">Exposure ₹</th>
                      <th className="py-1.5 px-2 text-center">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {itRisks.map((rk) => (
                      <tr key={rk.id} className="border-t border-slate-100">
                        <td className="py-1.5 px-2 font-mono font-bold">
                          <span className={`rounded px-1.5 py-0.5 text-[10px] ${rk.severity === "HIGH" ? "bg-rose-100 text-rose-800" : "bg-amber-100 text-amber-900"}`}>{rk.likelyForm}</span>
                          <div className="text-[9px] text-slate-500">{rk.section}</div>
                        </td>
                        <td className="py-1.5 px-2 font-mono">{rk.voucherNumber}<div className="text-[9px] text-slate-400">{rk.date}</div></td>
                        <td className="py-1.5 px-2 text-slate-700">{rk.summary}</td>
                        <td className="py-1.5 px-2 text-right font-mono font-bold">₹{fmt(rk.exposureAmount)}</td>
                        <td className="py-1.5 px-2 text-center">
                          <div className="inline-flex flex-wrap gap-1 justify-center">
                            <button type="button" onClick={() => { setNDin(`RISK-${rk.voucherNumber}`); setNForm(rk.likelyForm); setNTax(String(rk.exposureAmount)); setNSubj(rk.summary.slice(0, 140)); onStatus(`Prefilled ${rk.likelyForm} notice form`); }} className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-[#4c3cce]">Track</button>
                            <button type="button" onClick={() => void generateReply({ formType: rk.likelyForm, din: `RISK-${rk.voucherNumber}`, assessmentYear: nAy, taxDemand: rk.exposureAmount, subject: rk.summary })} className="inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-800"><Sparkles className="h-2.5 w-2.5" /> ML Reply</button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Add Notice */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void mutate(
                { action: "upsert_notice", notice: { din: nDin, formType: nForm, assessmentYear: nAy, dueDate: nDue, taxDemand: Number(nTax || 0), interestDemand: Number(nInt || 0), penaltyDemand: Number(nPen || 0), subject: nSubj, status: "OPEN", source: "MANUAL" } },
                `Notice ${nDin} saved ✓`
              ).then((ok) => { if (ok) { setNDin(""); setNTax(""); setNInt(""); setNPen(""); setNSubj(""); } });
            }}
            className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5"
          >
            <h4 className="font-bold text-slate-900">Log Income Tax / TRACES Notice or Demand Order</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              <input required value={nDin} onChange={(e) => setNDin(e.target.value)} placeholder="DIN / Notice Ref *" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <select value={nForm} onChange={(e) => setNForm(e.target.value as ItNoticeFormType)} className="rounded-lg border border-slate-300 px-2 py-1.5 bg-white font-semibold">
                {["143(1)", "143(2)", "142(1)", "148A(b)", "148", "154", "156", "245", "270A", "271AAC", "TRACES_200A", "TDS_201", "OTHER"].map((f) => <option key={f} value={f}>{f}</option>)}
              </select>
              <input value={nAy} onChange={(e) => setNAy(e.target.value)} placeholder="AY (e.g. 2027-28)" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <input type="date" value={nDue} onChange={(e) => setNDue(e.target.value)} aria-label="IT Notice Due Date" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <input type="number" min={0} value={nTax} onChange={(e) => setNTax(e.target.value)} placeholder="Tax Demand ₹" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <input type="number" min={0} value={nInt} onChange={(e) => setNInt(e.target.value)} placeholder="Interest ₹" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <input type="number" min={0} value={nPen} onChange={(e) => setNPen(e.target.value)} placeholder="Penalty ₹" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <input value={nSubj} onChange={(e) => setNSubj(e.target.value)} placeholder="Subject / Issue" className="rounded-lg border border-slate-300 px-2.5 py-1.5" />
            </div>
            <button type="submit" disabled={busy} className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white disabled:opacity-50">Save Notice</button>
          </form>

          {/* Notice Table */}
          <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-50 text-slate-600">
                <tr>
                  <th className="py-2 px-3 text-left">Section / DIN</th>
                  <th className="py-2 px-2 text-left">AY</th>
                  <th className="py-2 px-2 text-left">Subject</th>
                  <th className="py-2 px-2 text-right">Total Demand</th>
                  <th className="py-2 px-2 text-center">Due</th>
                  <th className="py-2 px-2 text-center">Status</th>
                  <th className="py-2 px-2 text-center">Actions</th>
                </tr>
              </thead>
              <tbody>
                {store.notices.length === 0 ? (
                  <tr><td colSpan={7} className="py-6 text-center text-slate-400">No IT/TRACES notices logged yet. Use the form above or click ML Reply on any Risk Trigger.</td></tr>
                ) : (
                  store.notices.map((n) => (
                    <tr key={n.id} className="border-t border-slate-100">
                      <td className="py-2 px-3 font-mono font-bold">{n.formType} <span className="text-[#4c3cce]">{n.din}</span></td>
                      <td className="py-2 px-2 font-mono">{n.assessmentYear}</td>
                      <td className="py-2 px-2">{n.subject}</td>
                      <td className="py-2 px-2 text-right font-mono font-bold">₹{fmt(n.taxDemand + n.interestDemand + n.penaltyDemand)}</td>
                      <td className="py-2 px-2 text-center font-mono whitespace-nowrap">{formatDateDdMmYy(n.dueDate)}</td>
                      <td className="py-2 px-2 text-center font-bold">{n.status}</td>
                      <td className="py-2 px-2 text-center">
                        <div className="inline-flex gap-1 items-center">
                          <button type="button" onClick={() => n.replyDraft ? (setReplyTarget(n), setReplyText(n.replyDraft), setReplySections([]), setReplyAnnexures([]), setReplyEngine("Saved Draft")) : void generateReply(n)} className="inline-flex items-center gap-1 rounded bg-emerald-600 px-2 py-0.5 text-[10px] font-semibold text-white">
                            <Sparkles className="h-2.5 w-2.5" /> {n.replyDraft ? "View Reply" : "ML Reply"}
                          </button>
                          <button type="button" aria-label={`Delete notice ${n.din}`} onClick={() => { if (!window.confirm(`Delete notice ${n.din}?`)) return; void mutate({ action: "delete_notice", id: n.id }, "Notice deleted"); }} className="text-rose-500 p-0.5"><Trash2 className="h-3.5 w-3.5" /></button>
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

      {subTab === "challans" && (
        <div className="space-y-4">
          {/* AIS / TIS / 26AS Reconciliation */}
          <div className="bg-white border border-indigo-200 rounded-xl p-4 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="font-bold text-slate-900">AIS / TIS / Form 26AS vs Books Reconciliation</h4>
                <p className="text-[11px] text-slate-500">Upload exported JSON/CSV from incometax.gov.in or TRACES to compare gross turnover &amp; TDS credit.</p>
              </div>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce]">
                <Download className="h-3.5 w-3.5 rotate-180" /> Upload AIS/26AS JSON or CSV
                <input type="file" accept=".json,.csv,.tsv,.txt" onChange={(e) => void handleAisUpload(e)} aria-label="Upload AIS TIS 26AS file" className="hidden" />
              </label>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 font-mono text-[11px]">
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5"><div className="text-[10px] font-sans text-slate-500">Books Sales ({periodLabel || "POSTED"})</div><div className="font-bold text-slate-900">₹{fmt(booksTurnover)}</div></div>
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5"><div className="text-[10px] font-sans text-slate-500">AIS/26AS Gross Reported</div><div className="font-bold text-[#4c3cce]">{store.aisImported ? `₹${fmt(store.aisImported.totalIncomeReported)}` : "— (Upload AIS)"}</div></div>
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5"><div className="text-[10px] font-sans text-slate-500">Books TDS ({periodLabel || "POSTED"})</div><div className="font-bold text-slate-900">₹{fmt(booksTds)}</div></div>
              <div className="rounded-lg bg-slate-50 border border-slate-200 p-2.5"><div className="text-[10px] font-sans text-slate-500">26AS TDS Credit</div><div className="font-bold text-emerald-700">{store.aisImported ? `₹${fmt(store.aisImported.totalTdsCredit)}` : "— (Upload 26AS)"}</div></div>
            </div>
          </div>

          {/* Challan 280 / 281 Builder */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5">
            <h4 className="font-bold text-slate-900">Challan 280 (Advance / Self-Assessment) &amp; Challan 281 (TDS/TCS) Vault</h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              <select value={chType} onChange={(e) => setChType(e.target.value as "280" | "281")} className="rounded-lg border border-slate-300 px-2 py-1.5 bg-white font-semibold"><option value="280">Challan 280 (IT)</option><option value="281">Challan 281 (TDS/TCS)</option></select>
              <select value={chHead} onChange={(e) => setChHead(e.target.value as ItChallanRecord["minorHead"])} className="rounded-lg border border-slate-300 px-2 py-1.5 bg-white"><option value="100_ADVANCE_TAX">100 Advance Tax</option><option value="300_SELF_ASSESSMENT">300 Self-Assessment</option><option value="400_REGULAR_DEMAND">400 Regular Demand</option><option value="200_TDS_PAYABLE">200 TDS Payable</option><option value="400_TDS_DEMAND">400 TDS Demand</option></select>
              <input value={chAy} onChange={(e) => setChAy(e.target.value)} placeholder="AY (2027-28)" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <input type="number" min={0} value={chTax} onChange={(e) => setChTax(e.target.value)} placeholder="Tax ₹" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <input type="number" min={0} value={chInt} onChange={(e) => setChInt(e.target.value)} placeholder="Interest ₹" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <input type="number" min={0} value={chPen} onChange={(e) => setChPen(e.target.value)} placeholder="Penalty/Fee ₹" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <input value={chBsr} onChange={(e) => setChBsr(e.target.value)} placeholder="BSR Code (Opt)" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
              <input value={chCin} onChange={(e) => setChCin(e.target.value)} placeholder="CIN / CRN (Opt)" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
            </div>
            <button type="button" disabled={busy || Number(chTax || 0) + Number(chInt || 0) + Number(chPen || 0) <= 0} onClick={() => void mutate({ action: "save_challan", challan: { challanType: chType, minorHead: chHead, assessmentYear: chAy, taxAmount: Math.max(0, Number(chTax || 0)), interest: Math.max(0, Number(chInt || 0)), penalty: Math.max(0, Number(chPen || 0)), bsrCode: chBsr, cin: chCin, status: chCin ? "PAID" : "DRAFT" } }, `Challan ${chType} saved ✓`).then((ok) => { if (ok) { setChTax(""); setChInt(""); setChPen(""); setChCin(""); } })} className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white disabled:opacity-50">Save Challan Draft</button>
            {store.challans.length > 0 && (
              <div className="space-y-1 pt-2 border-t border-slate-100">
                {store.challans.slice(0, 8).map((c) => (
                  <div key={c.id} className="flex flex-wrap justify-between items-center bg-slate-50 px-3 py-1.5 rounded font-mono text-[11px]">
                    <span><strong>CH-{c.challanType}</strong> • {c.minorHead} • AY {c.assessmentYear} • ₹{fmt(c.totalAmount)} ({c.status})</span>
                    <button type="button" onClick={() => downloadJson(`CHALLAN_${c.challanType}_${c.id}.json`, c)} className="text-[#4c3cce] font-sans font-semibold hover:underline">JSON</button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {subTab === "returns" && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
          <h4 className="font-bold text-slate-900">ITR / Form 3CD / TDS Return &amp; Refund Status Tracker</h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
            <select value={rtForm} onChange={(e) => setRtForm(e.target.value as ItReturnTrackerRecord["formCode"])} className="rounded-lg border border-slate-300 px-2 py-1.5 bg-white font-semibold">
              {["ITR-1", "ITR-2", "ITR-3", "ITR-4", "ITR-5", "ITR-6", "ITR-7", "FORM-3CD", "24Q", "26Q", "27Q", "27EQ"].map((f) => <option key={f} value={f}>{f}</option>)}
            </select>
            <input value={rtAy} onChange={(e) => setRtAy(e.target.value)} placeholder="AY (2027-28)" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
            <input value={rtAck} onChange={(e) => setRtAck(e.target.value)} placeholder="Ack / Token No" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
            <select value={rtStatus} onChange={(e) => setRtStatus(e.target.value as ItReturnTrackerRecord["status"])} className="rounded-lg border border-slate-300 px-2 py-1.5 bg-white">
              {["DRAFT", "FILED", "E_VERIFIED", "PROCESSED_143_1", "REFUND_ISSUED", "DEFECTIVE_139_9"].map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
            <input type="number" min={0} value={rtRefund} onChange={(e) => setRtRefund(e.target.value)} placeholder="Refund ₹ (Opt)" className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono" />
          </div>
          <button type="button" disabled={busy} onClick={() => void mutate({ action: "save_return", returnRec: { formCode: rtForm, assessmentYear: rtAy, ackNo: rtAck, status: rtStatus, refundClaimed: Number(rtRefund || 0) } }, `${rtForm} tracker updated ✓`).then((ok) => { if (ok) { setRtAck(""); setRtRefund(""); } })} className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white">Add Return / Refund Entry</button>
          {store.returns.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-[11px]">
                <thead className="bg-slate-50 text-slate-600"><tr><th className="py-1.5 px-2 text-left">Form</th><th className="py-1.5 px-2 text-left">AY</th><th className="py-1.5 px-2 text-left">Ack / Token</th><th className="py-1.5 px-2 text-center">Stage</th><th className="py-1.5 px-2 text-right">Refund ₹</th></tr></thead>
                <tbody>
                  {store.returns.map((r) => (
                    <tr key={r.id} className="border-t border-slate-100 font-mono"><td className="py-1.5 px-2 font-bold">{r.formCode}</td><td className="py-1.5 px-2">{r.assessmentYear}</td><td className="py-1.5 px-2">{r.ackNo || "Pending"}</td><td className="py-1.5 px-2 text-center font-sans font-semibold">{r.status}</td><td className="py-1.5 px-2 text-right">₹{fmt(r.refundClaimed)}</td></tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {subTab === "apis" && (
        <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-x-auto">
          <table className="w-full text-[11px]">
            <thead className="bg-slate-50 text-slate-600"><tr><th className="py-2 px-3 text-left">Module</th><th className="py-2 px-2 text-left">Capability</th><th className="py-2 px-2 text-center">Coverage</th><th className="py-2 px-2 text-left">Honest Provider Note</th></tr></thead>
            <tbody>
              {IT_PORTAL_API_MATRIX.map((row) => (
                <tr key={row.module} className="border-t border-slate-100">
                  <td className="py-2 px-3 font-bold text-slate-900">{row.module}</td>
                  <td className="py-2 px-2 text-slate-700">{row.capability}</td>
                  <td className="py-2 px-2 text-center"><span className={`rounded-full px-2 py-0.5 text-[9px] font-bold ${row.status === "LIVE_READY" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>{row.status === "LIVE_READY" ? "LIVE ✓" : "ERI BRIDGE"}</span></td>
                  <td className="py-2 px-2 text-slate-500 font-mono text-[10px]">{row.note}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ==================== ALL ITD FORMS & VERSIONED SCHEMAS (JSONB — STANDALONE READY) ==================== */}
      {subTab === "schemas" && (() => {
        const filtered = itdSchemas.filter((s) => {
          if (itdStatusFilter !== "ALL" && s.status !== itdStatusFilter) return false;
          if (itdCatFilter !== "ALL" && s.category !== itdCatFilter) return false;
          return true;
        });
        return (
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="font-bold text-slate-900 text-sm">
                  All Income Tax Returns, Audits, TDS/TCS &amp; Statutory Forms (PostgreSQL JSONB — Old + New Retained)
                </h4>
                <p className="text-[11px] text-slate-500">
                  Tagged with <strong>Standalone Ready</strong> &amp; suite groups (<code>ITR_SUITE</code>, <code>TDS_SUITE</code>, <code>AUDIT_SUITE</code>, <code>COMMON</code>) for future non-ERP Compliance Profiles. Tagged <strong>PORTAL_BLUEPRINT</strong>; official signed ITD JSON schemas append via Master Admin POST /api/incometax/schemas.
                </p>
              </div>
              <button
                type="button"
                onClick={() => void loadItdSchemas()}
                disabled={itdSchemasLoading}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700"
              >
                <RefreshCw className={`h-3 w-3 ${itdSchemasLoading ? "animate-spin" : ""}`} /> Refresh
              </button>
            </div>
            <div className="flex flex-wrap gap-2 items-center">
              {(["ALL", "ACTIVE", "LEGACY"] as const).map((st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setItdStatusFilter(st)}
                  className={`rounded-md px-2.5 py-1 text-[11px] font-bold border ${
                    itdStatusFilter === st
                      ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                      : "bg-slate-50 text-slate-700 border-slate-200"
                  }`}
                >
                  {st}
                </button>
              ))}
              <select
                value={itdCatFilter}
                onChange={(e) => setItdCatFilter(e.target.value)}
                aria-label="Filter ITD form category"
                className="rounded-md border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold"
              >
                <option value="ALL">All Categories</option>
                <option value="ITR">ITR (1–7, ITR-U)</option>
                <option value="TAX_AUDIT">Tax Audit (3CA/3CB/3CEB/29B/10B)</option>
                <option value="TDS_TCS">TDS/TCS (24Q/26Q/27Q/27EQ/26QB-QE)</option>
                <option value="STATUTORY_FORM">Statutory (10-IEA/10-IC/10E/15CA-CB/67)</option>
                <option value="STATEMENT">Statements (26AS/AIS/TIS/10BD/SFT)</option>
                <option value="CHALLAN">Challans (280 / 281)</option>
                <option value="APPEAL">Appeals (Form 35 / 36)</option>
              </select>
              <span className="ml-auto font-mono text-[11px] text-slate-500">
                Showing {filtered.length} of {itdSchemas.length} versioned ITD forms
              </span>
            </div>
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-[11px]">
                <thead className="bg-slate-100 border-b text-slate-700 text-left">
                  <tr>
                    <th className="py-2 px-2.5">Form</th>
                    <th className="py-2 px-2.5">Suite / Ver.</th>
                    <th className="py-2 px-2.5">Period</th>
                    <th className="py-2 px-2.5">Status</th>
                    <th className="py-2 px-2.5">Title, Applicability &amp; Sections</th>
                    <th className="py-2 px-2.5 text-right">JSON</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filtered.map((s) => (
                    <tr key={s.schema_key} className="hover:bg-slate-50 align-top">
                      <td className="py-2 px-2.5 font-mono font-bold text-[#4c3cce] whitespace-nowrap">{s.form_code}</td>
                      <td className="py-2 px-2.5 whitespace-nowrap">
                        <div className="font-mono text-[10px] font-bold text-slate-700">{s.suite_group}</div>
                        <div className="font-mono text-[9px] text-slate-500">{s.version}</div>
                      </td>
                      <td className="py-2 px-2.5 font-mono text-[10px] text-slate-600 whitespace-nowrap">
                        {formatDateDdMmYy(s.effective_from)} → {s.effective_to ? formatDateDdMmYy(s.effective_to) : "Present"}
                      </td>
                      <td className="py-2 px-2.5 whitespace-nowrap">
                        <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          s.status === "ACTIVE" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
                        }`}>
                          {s.status}
                        </span>
                      </td>
                      <td className="py-2 px-2.5">
                        <div className="font-semibold text-slate-900">{s.title}</div>
                        {s.schema_jsonb?.applicableTo && (
                          <div className="text-[10px] text-indigo-700">{s.schema_jsonb.applicableTo}</div>
                        )}
                        <div className="text-[10px] text-slate-500 mt-0.5">{s.schema_jsonb?.notes}</div>
                        {Array.isArray(s.schema_jsonb?.sections) && s.schema_jsonb.sections.length > 0 && (
                          <div className="mt-1 flex flex-wrap gap-1">
                            {s.schema_jsonb.sections.slice(0, 6).map((sec) => (
                              <span key={sec} className="rounded bg-slate-100 border border-slate-200 px-1 py-0.5 font-mono text-[9px] text-slate-700">
                                {sec}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="py-2 px-2.5 text-right whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => downloadJson(`${s.schema_key.replace(/[:/\s]+/g, "_")}.json`, s)}
                          className="inline-flex items-center gap-1 rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                        >
                          <Download className="h-3 w-3" /> JSON
                        </button>
                      </td>
                    </tr>
                  ))}
                  {filtered.length === 0 && (
                    <tr>
                      <td colSpan={6} className="py-6 text-center text-slate-400">
                        {itdSchemasLoading ? "Loading versioned ITD forms & schemas from PostgreSQL JSONB..." : "No forms match selected filter."}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        );
      })()}

      {/* ML IT Notice Reply Modal */}
      {replyTarget && (
        <div role="dialog" aria-modal="true" aria-label="ML Income Tax Notice Reply Studio" className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-3 sm:p-6" onClick={(e) => { if (e.target === e.currentTarget) setReplyTarget(null); }}>
          <div className="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
            <div className="sticky top-0 flex flex-wrap items-center justify-between gap-2 border-b bg-indigo-50/95 px-4 py-3">
              <div>
                <h4 className="text-sm font-bold text-slate-900 flex items-center gap-1.5"><Sparkles className="h-4 w-4 text-[#4c3cce]" /> ML Income Tax Reply Studio — u/s {replyTarget.formType} ({replyTarget.din})</h4>
                <p className="text-[11px] text-slate-600">{replyEngine || "IT_LOCAL_ML_ENGINE"} • Trained Samples: {mlSamples}</p>
              </div>
              <button type="button" aria-label="Close IT Notice Reply Studio" onClick={() => setReplyTarget(null)} className="rounded-lg border border-slate-300 bg-white p-1.5"><X className="h-4 w-4" /></button>
            </div>
            <div className="p-4 space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <select value={replyTone} onChange={(e) => { const t = e.target.value as ItReplyTone; setReplyTone(t); void generateReply(replyTarget, t, replyUseLlm); }} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-semibold">
                  <option value="LEGAL_DETAILED">Detailed Legal Defense</option>
                  <option value="CONCISE">Concise e-Filing Reply</option>
                  <option value="RECTIFICATION_154">Sec 154 Rectification</option>
                </select>
                <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold"><input type="checkbox" checked={replyUseLlm} onChange={(e) => setReplyUseLlm(e.target.checked)} className="accent-[#4c3cce]" /> Polish via Local Ollama CA AI</label>
                <button type="button" disabled={replyLoading} onClick={() => void generateReply(replyTarget, replyTone, replyUseLlm)} className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white"><RefreshCw className={`h-3 w-3 ${replyLoading ? "animate-spin" : ""}`} /> Regenerate</button>
              </div>
              {replySections.length > 0 && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
                  <div className="rounded-lg border border-indigo-200 bg-indigo-50/50 p-2.5"><div className="font-bold text-[#4c3cce] mb-1">Sections Cited</div><ul className="list-disc pl-4 space-y-0.5">{replySections.map((s) => <li key={s}>{s}</li>)}</ul></div>
                  <div className="rounded-lg border border-amber-200 bg-amber-50/50 p-2.5"><div className="font-bold text-amber-900 mb-1">Annexures</div><ul className="list-disc pl-4 space-y-0.5">{replyAnnexures.map((a) => <li key={a}>{a}</li>)}</ul></div>
                </div>
              )}
              <textarea rows={14} value={replyText} onChange={(e) => setReplyText(e.target.value)} className="w-full rounded-xl border border-slate-300 bg-slate-50/50 p-3 font-mono text-[11px] leading-relaxed" />
              <div className="flex flex-wrap justify-between gap-2 pt-2 border-t border-slate-100">
                <div className="flex gap-2">
                  <button type="button" onClick={() => { if (navigator.clipboard?.writeText) { navigator.clipboard.writeText(replyText).then(() => onStatus("IT reply copied ✓"), () => onError("Clipboard permission denied")); } else { onError("Clipboard unavailable"); } }} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold"><Copy className="h-3.5 w-3.5" /> Copy</button>
                  <button type="button" onClick={() => { const b = new Blob([replyText], { type: "text/plain" }); const u = URL.createObjectURL(b); const a = document.createElement("a"); a.href = u; a.download = `IT_REPLY_${replyTarget.din.replace(/[^a-zA-Z0-9_-]/g, "_")}.txt`; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 1000); }} className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold"><Download className="h-3.5 w-3.5" /> Download .txt</button>
                </div>
                <div className="flex gap-2">
                  <button type="button" disabled={busy} onClick={() => void mutate({ action: "save_reply_feedback", noticeId: replyTarget.id || "", formType: replyTarget.formType, subject: replyTarget.subject || "", tone: replyTone, outcome: "DRAFT_SAVED", replyText }, "IT Reply saved & ML trained ✓")} className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce]">Save Draft &amp; Train ML</button>
                  <button type="button" disabled={busy} onClick={() => void mutate({ action: "save_reply_feedback", noticeId: replyTarget.id || "", formType: replyTarget.formType, subject: replyTarget.subject || "", tone: replyTone, outcome: "REPLIED", replyText }, "Marked REPLIED & ML trained ✓")} className="rounded-lg bg-emerald-600 px-3.5 py-1.5 font-semibold text-white">Mark REPLIED &amp; Train ML ✓</button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
