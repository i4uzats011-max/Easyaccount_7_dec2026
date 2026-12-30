"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, ChevronDown, ChevronUp, RefreshCw, Trash2, Upload } from "lucide-react";
import type {
  GstElectronicLedgerType,
  GstImportedLedgerEntry,
  GstMonthlyPortalSnapshot,
  GstTaxHeadMatrix,
} from "@/lib/gst-portal-hub";

interface Gstr3bLite {
  retPeriod: string;
  outwardTaxTotal: number;
  itcNetTotal: number;
  taxPaidItcTotal: number;
  taxPaidCashTotal: number;
}

interface GstElectronicLedgersImportCardProps {
  tenantId: string;
  entityId: string;
  activePeriod: string;
  gstr3bSummaries: Gstr3bLite[];
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}

const LEDGER_SPECS: Array<{
  type: GstElectronicLedgerType;
  label: string;
  short: string;
  cls: string;
}> = [
  { type: "CREDIT", label: "Credit Ledger (PMT-02)", short: "Credit", cls: "border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100" },
  { type: "CASH", label: "Cash Ledger (PMT-05)", short: "Cash", cls: "border-sky-300 bg-sky-50 text-sky-900 hover:bg-sky-100" },
  { type: "LIABILITY", label: "Liability Register (PMT-01)", short: "Liability", cls: "border-amber-300 bg-amber-50 text-amber-950 hover:bg-amber-100" },
  { type: "REVERSAL", label: "Reversal / Reclaim (4B2)", short: "Reversal", cls: "border-purple-300 bg-purple-50 text-purple-900 hover:bg-purple-100" },
  { type: "RCM", label: "RCM Statement (Sec 9(3))", short: "RCM", cls: "border-indigo-300 bg-indigo-50 text-indigo-900 hover:bg-indigo-100" },
];

function headSum(h?: GstTaxHeadMatrix): number {
  if (!h) return 0;
  return Number(((h.igst || 0) + (h.cgst || 0) + (h.sgst || 0) + (h.cess || 0)).toFixed(2));
}

function fmtInr(n: number) {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function GstElectronicLedgersImportCard({
  tenantId,
  entityId,
  activePeriod,
  gstr3bSummaries,
  onStatus,
  onError,
}: GstElectronicLedgersImportCardProps) {
  const [snapshots, setSnapshots] = useState<GstMonthlyPortalSnapshot[]>([]);
  const [entries, setEntries] = useState<GstImportedLedgerEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyType, setBusyType] = useState<GstElectronicLedgerType | null>(null);
  const [periodInput, setPeriodInput] = useState(() =>
    /^(0[1-9]|1[0-2])\d{4}$/.test(activePeriod) ? activePeriod : "122026"
  );
  const [expanded, setExpanded] = useState(false);
  const [activeLedgerFilter, setActiveLedgerFilter] = useState<GstElectronicLedgerType | "ALL">("ALL");
  const fileRefs = useRef<Record<string, HTMLInputElement | null>>({});

  useEffect(() => {
    if (/^(0[1-9]|1[0-2])\d{4}$/.test(activePeriod)) {
      setPeriodInput(activePeriod);
    }
  }, [activePeriod]);

  const loadHub = useCallback(async () => {
    if (!tenantId || !entityId) return;
    setLoading(true);
    try {
      const res = await fetch(
        `/api/gst/portal-hub?tenantId=${encodeURIComponent(tenantId)}&entityId=${encodeURIComponent(entityId)}`,
        { cache: "no-store" }
      );
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.store) {
        setSnapshots(Array.isArray(j.store.ledgerSnapshots) ? j.store.ledgerSnapshots : []);
        setEntries(Array.isArray(j.store.ledgerEntries) ? j.store.ledgerEntries : []);
      }
    } catch {
      // non-blocking
    } finally {
      setLoading(false);
    }
  }, [tenantId, entityId]);

  useEffect(() => {
    void loadHub();
  }, [loadHub]);

  async function handleFileSelect(ledgerType: GstElectronicLedgerType, file: File) {
    setBusyType(ledgerType);
    onError(null);
    try {
      const text = await file.text();
      const res = await fetch("/api/gst/portal-hub", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "import_electronic_ledger",
          tenantId,
          entityId,
          ledgerType,
          period: periodInput.replace(/\D/g, "").slice(0, 6),
          fileName: file.name,
          fileText: text,
        }),
      });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(j.error || `Failed to import ${ledgerType} ledger`);
      if (j.store) {
        setSnapshots(Array.isArray(j.store.ledgerSnapshots) ? j.store.ledgerSnapshots : []);
        setEntries(Array.isArray(j.store.ledgerEntries) ? j.store.ledgerEntries : []);
      }
      setExpanded(true);
      onStatus(
        `Imported ${j.importedCount} ${ledgerType} ledger row(s) for ${j.period} (Total: ₹${fmtInr(headSum(j.summaryMatrix))}) ✓`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Ledger import failed");
    } finally {
      setBusyType(null);
    }
  }

  async function handleDeleteLedgerPeriod(ledgerType: GstElectronicLedgerType, period: string) {
    setBusyType(ledgerType);
    try {
      const res = await fetch("/api/gst/portal-hub", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "delete_electronic_ledger_period", tenantId, entityId, ledgerType, period }),
      });
      const j = await res.json().catch(() => ({}));
      if (res.ok && j.store) {
        setSnapshots(Array.isArray(j.store.ledgerSnapshots) ? j.store.ledgerSnapshots : []);
        setEntries(Array.isArray(j.store.ledgerEntries) ? j.store.ledgerEntries : []);
        onStatus(`Cleared ${ledgerType} ledger import for ${period}.`);
      }
    } finally {
      setBusyType(null);
    }
  }

  const reconRows = useMemo(() => {
    const g3bMap = new Map(gstr3bSummaries.map((s) => [s.retPeriod, s]));
    const periods = new Set<string>();
    for (const s of snapshots) periods.add(s.period);
    for (const g of g3bMap.keys()) {
      if (snapshots.some((x) => x.period === g)) periods.add(g);
    }
    return Array.from(periods)
      .sort((a, b) => (b.slice(2) + b.slice(0, 2)).localeCompare(a.slice(2) + a.slice(0, 2)))
      .map((p) => {
        const snap = snapshots.find((s) => s.period === p);
        const g3b = g3bMap.get(p);
        const credImp = headSum(snap?.credit);
        const cashImp = headSum(snap?.cash);
        const liabImp = headSum(snap?.liability);
        const revImp = headSum(snap?.reversal);
        const rcmImp = headSum(snap?.rcm);
        return {
          period: p,
          credImp,
          cashImp,
          liabImp,
          revImp,
          rcmImp,
          g3bOut: g3b?.outwardTaxTotal ?? 0,
          g3bItc: g3b?.itcNetTotal ?? 0,
          g3bCash: g3b?.taxPaidCashTotal ?? 0,
          has3b: Boolean(g3b),
          source: snap?.portalSource ?? "MANUAL",
        };
      });
  }, [snapshots, gstr3bSummaries]);

  const filteredEntries = useMemo(
    () =>
      activeLedgerFilter === "ALL"
        ? entries
        : entries.filter((e) => e.ledgerType === activeLedgerFilter),
    [entries, activeLedgerFilter]
  );

  return (
    <div className="bg-white border border-indigo-200 rounded-xl shadow-sm overflow-hidden text-xs">
      <div className="bg-gradient-to-r from-[#1c1f2e] to-[#2e2a5c] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-bold text-sm flex items-center gap-1.5">
            GST Electronic Ledgers Import &amp; Portal Reconciliation (5 Ledgers)
          </div>
          <div className="text-[10.5px] text-indigo-200">
            Import official GSTN CSV / JSON separately for Credit, Cash, Liability, Reversal &amp; RCM — matched automatically against filed GSTR-3B
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          <label className="text-[10px] text-indigo-200">Period (MMYYYY):</label>
          <input
            value={periodInput}
            onChange={(e) => setPeriodInput(e.target.value.replace(/\D/g, "").slice(0, 6))}
            placeholder="122026"
            className="w-20 rounded border border-white/25 bg-white/10 px-2 py-1 font-mono text-[11px] font-bold text-white placeholder:text-indigo-200/70"
          />
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadHub()}
            className="rounded border border-white/25 bg-white/10 hover:bg-white/20 px-2 py-1 text-white"
            title="Refresh Imported Ledgers"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
          </button>
          <button
            type="button"
            onClick={() => setExpanded((p) => !p)}
            className="inline-flex items-center gap-1 rounded bg-white/15 hover:bg-white/25 px-2 py-1 font-semibold text-white"
          >
            {expanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
            {expanded ? "Hide" : `View (${reconRows.length})`}
          </button>
        </div>
      </div>

      {/* 5 Dedicated Upload Buttons */}
      <div className="p-3 bg-slate-50/70 border-b border-slate-200 flex flex-wrap items-center gap-2">
        {LEDGER_SPECS.map((spec) => (
          <div key={spec.type}>
            <input
              ref={(el) => {
                fileRefs.current[spec.type] = el;
              }}
              type="file"
              accept=".csv,.tsv,.json,.txt"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                if (f) void handleFileSelect(spec.type, f);
              }}
            />
            <button
              type="button"
              disabled={busyType !== null}
              onClick={() => fileRefs.current[spec.type]?.click()}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition disabled:opacity-50 ${spec.cls}`}
            >
              <Upload className="h-3 w-3" />
              {busyType === spec.type ? "Importing..." : `Import ${spec.label}`}
            </button>
          </div>
        ))}
      </div>

      {/* Imported Ledger vs Filed GSTR-3B Reconciliation Summary */}
      {(expanded || reconRows.length > 0) && (
        <div className="p-3 space-y-3">
          {reconRows.length === 0 ? (
            <div className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-3 text-center text-slate-500">
              No GST Electronic Ledgers imported yet — click any button above to upload your GSTN Portal CSV or JSON export.
            </div>
          ) : (
            <div className="overflow-x-auto max-h-60 rounded-lg border border-slate-200">
              <table className="w-full text-[11px] text-left">
                <thead className="bg-slate-50 text-[9.5px] uppercase text-slate-600 border-b border-slate-200 sticky top-0">
                  <tr>
                    <th className="px-2.5 py-1.5">Period</th>
                    <th className="px-2.5 py-1.5 text-right">Credit Imp.</th>
                    <th className="px-2.5 py-1.5 text-right">3B 4C ITC</th>
                    <th className="px-2.5 py-1.5 text-right">Cash Imp.</th>
                    <th className="px-2.5 py-1.5 text-right">3B 6.1 Cash</th>
                    <th className="px-2.5 py-1.5 text-right">Liab. Imp.</th>
                    <th className="px-2.5 py-1.5 text-right">3B 3.1 Out</th>
                    <th className="px-2.5 py-1.5 text-right">Reversal / RCM</th>
                    <th className="px-2.5 py-1.5">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {reconRows.map((r) => {
                    const outMatch = r.has3b && r.liabImp > 0 && Math.abs(r.liabImp - r.g3bOut) <= 10;
                    const cashMatch = r.has3b && r.cashImp > 0 && Math.abs(r.cashImp - r.g3bCash) <= 10;
                    return (
                      <tr key={r.period} className="hover:bg-indigo-50/40">
                        <td className="px-2.5 py-1.5 font-mono font-bold text-slate-900">{r.period}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-emerald-800">₹{fmtInr(r.credImp)}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-slate-600">{r.has3b ? `₹${fmtInr(r.g3bItc)}` : "—"}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-sky-800">₹{fmtInr(r.cashImp)}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-slate-600">{r.has3b ? `₹${fmtInr(r.g3bCash)}` : "—"}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-amber-900">₹{fmtInr(r.liabImp)}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-slate-600">{r.has3b ? `₹${fmtInr(r.g3bOut)}` : "—"}</td>
                        <td className="px-2.5 py-1.5 text-right font-mono text-[10px] text-purple-900">
                          Rev ₹{fmtInr(r.revImp)} • RCM ₹{fmtInr(r.rcmImp)}
                        </td>
                        <td className="px-2.5 py-1.5 whitespace-nowrap">
                          {outMatch || cashMatch ? (
                            <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-100 border border-emerald-300 px-2 py-0 text-[9.5px] font-bold text-emerald-900">
                              <CheckCircle2 className="h-2.5 w-2.5" /> Matched
                            </span>
                          ) : (
                            <span className="rounded-full bg-slate-100 border border-slate-300 px-2 py-0 text-[9.5px] font-bold text-slate-700">
                              Saved
                            </span>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {expanded && entries.length > 0 && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-1">
                  <button type="button" onClick={() => setActiveLedgerFilter("ALL")} className={`rounded px-2 py-0.5 text-[10px] font-bold border ${activeLedgerFilter === "ALL" ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white text-slate-700 border-slate-300"}`}>
                    All ({entries.length})
                  </button>
                  {LEDGER_SPECS.map((s) => {
                    const cnt = entries.filter((e) => e.ledgerType === s.type).length;
                    return (
                      <button key={s.type} type="button" onClick={() => setActiveLedgerFilter(s.type)} className={`rounded px-2 py-0.5 text-[10px] font-bold border ${activeLedgerFilter === s.type ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white text-slate-700 border-slate-300"}`}>
                        {s.short} ({cnt})
                      </button>
                    );
                  })}
                </div>
                {activeLedgerFilter !== "ALL" && (
                  <button
                    type="button"
                    onClick={() => void handleDeleteLedgerPeriod(activeLedgerFilter, periodInput)}
                    className="inline-flex items-center gap-1 rounded border border-rose-300 bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-800 hover:bg-rose-100"
                  >
                    <Trash2 className="h-2.5 w-2.5" /> Clear {activeLedgerFilter} ({periodInput})
                  </button>
                )}
              </div>
              <div className="overflow-x-auto max-h-60 rounded-lg border border-slate-200">
                <table className="w-full text-[10.5px] text-left">
                  <thead className="bg-slate-50 text-[9.5px] uppercase text-slate-600 border-b border-slate-200 sticky top-0">
                    <tr>
                      <th className="px-2 py-1">Ledger</th>
                      <th className="px-2 py-1">Period / Date</th>
                      <th className="px-2 py-1">Ref No.</th>
                      <th className="px-2 py-1">Description</th>
                      <th className="px-2 py-1">Dr/Cr</th>
                      <th className="px-2 py-1 text-right">IGST</th>
                      <th className="px-2 py-1 text-right">CGST</th>
                      <th className="px-2 py-1 text-right">SGST</th>
                      <th className="px-2 py-1 text-right">Total ₹</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredEntries.slice(0, 150).map((e) => (
                      <tr key={e.id} className="hover:bg-slate-50">
                        <td className="px-2 py-1 font-mono font-bold text-[#4c3cce]">{e.ledgerType}</td>
                        <td className="px-2 py-1 font-mono whitespace-nowrap">{e.period} {e.date ? `• ${e.date}` : ""}</td>
                        <td className="px-2 py-1 font-mono">{e.refNo || "—"}</td>
                        <td className="px-2 py-1 max-w-[240px] truncate">{e.description}</td>
                        <td className={`px-2 py-1 font-mono font-bold ${e.drCr === "DR" ? "text-rose-700" : e.drCr === "CR" ? "text-emerald-700" : "text-sky-700"}`}>{e.drCr}</td>
                        <td className="px-2 py-1 text-right font-mono">₹{fmtInr(e.igst)}</td>
                        <td className="px-2 py-1 text-right font-mono">₹{fmtInr(e.cgst)}</td>
                        <td className="px-2 py-1 text-right font-mono">₹{fmtInr(e.sgst)}</td>
                        <td className="px-2 py-1 text-right font-mono font-bold">₹{fmtInr(e.total)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
