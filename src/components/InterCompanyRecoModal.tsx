"use client";

import { useEffect, useMemo, useState } from "react";
import { formatDateDdMmYy } from "@/lib/date-format";
import { AlertTriangle, CheckCircle2, Download, GitCompare, Loader2, PlusCircle, RefreshCw, Search, X } from "lucide-react";

interface RecoSide {
  opening: number;
  periodDr: number;
  periodCr: number;
  closing: number;
  voucherCount: number;
  lastDate: string;
  ledgerCount: number;
  ledgers: Array<{ id: string; name: string; closingNet: number; voucherCount: number }>;
}

interface RecoPair {
  pairKey: string;
  entityA: { id: string; code: string; name: string; role: string; gstin: string };
  entityB: { id: string; code: string; name: string; role: string; gstin: string };
  matchMethods: string[];
  a: RecoSide;
  b: RecoSide;
  variance: number;
  absVariance: number;
  status: "MATCHED" | "MISMATCHED" | "ONE_SIDED" | "ZERO";
}

interface PairDiffVoucher {
  voucherId: string;
  postingDate: string;
  voucherNumber: string;
  voucherType: string;
  refNo: string;
  narration: string;
  debit: number;
  credit: number;
  net: number;
  matched: boolean;
  matchedWith: string;
}

function fmtInr(n: number): string {
  return Math.abs(Number(n || 0)).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtDrCr(n: number): string {
  if (Math.abs(n) < 0.005) return "₹0.00";
  return `₹${fmtInr(n)} ${n >= 0 ? "Dr" : "Cr"}`;
}

export function InterCompanyRecoModal({
  open,
  onClose,
  tenantId,
  onPassEntry,
}: {
  open: boolean;
  onClose: () => void;
  tenantId: string;
  onPassEntry?: (opts: { voucherType: "JOURNAL" | "PAYMENT" | "RECEIPT"; entityId: string; ledgerId?: string; ledgerName?: string; narration?: string }) => void;
}) {
  const [from, setFrom] = useState("2017-07-01");
  const [to, setTo] = useState("2028-03-31");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<"ALL" | "MISMATCHED" | "ONE_SIDED" | "MATCHED" | "NON_ZERO">("ALL");
  const [search, setSearch] = useState("");
  const [tick, setTick] = useState(0);

  const [data, setData] = useState<{
    entityCount: number;
    summary: { totalPairs: number; matched: number; mismatched: number; oneSided: number; zero: number; totalAbsVariance: number };
    pairs: RecoPair[];
  } | null>(null);

  const [activePair, setActivePair] = useState<RecoPair | null>(null);
  const [pairLoading, setPairLoading] = useState(false);
  const [pairDiff, setPairDiff] = useState<{
    sideA: PairDiffVoucher[];
    sideB: PairDiffVoucher[];
    stats: { aTotal: number; bTotal: number; aUnmatched: number; bUnmatched: number; matchedPairs: number; aNetSum: number; bNetSum: number };
  } | null>(null);

  useEffect(() => {
    if (!open || !tenantId) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setLoading(true);
      setError(null);
      fetch(`/api/accounting/intercompany-reco?tenantId=${encodeURIComponent(tenantId)}&from=${from}&to=${to}`, {
        cache: "no-store",
        signal: ctrl.signal,
      })
        .then(async (r) => {
          const j = await r.json().catch(() => ({}));
          if (!r.ok) throw new Error(String(j.error || `HTTP ${r.status}`));
          return j;
        })
        .then((j) => {
          if (!ctrl.signal.aborted) setData(j);
        })
        .catch((err) => {
          if (!ctrl.signal.aborted && !(err instanceof DOMException && err.name === "AbortError")) {
            setError(err instanceof Error ? err.message : "Failed to load reconciliation");
          }
        })
        .finally(() => {
          if (!ctrl.signal.aborted) setLoading(false);
        });
    }, 0);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [open, tenantId, from, to, tick]);

  useEffect(() => {
    if (!open || !activePair || !tenantId) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setPairLoading(true);
      fetch(
        `/api/accounting/intercompany-reco?tenantId=${encodeURIComponent(tenantId)}&mode=pair_diff&entityA=${activePair.entityA.id}&entityB=${activePair.entityB.id}&from=${from}&to=${to}`,
        { cache: "no-store", signal: ctrl.signal }
      )
        .then((r) => r.json())
        .then((j) => {
          if (!ctrl.signal.aborted && j.ok) setPairDiff(j);
        })
        .catch(() => {})
        .finally(() => {
          if (!ctrl.signal.aborted) setPairLoading(false);
        });
    }, 0);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [open, activePair, tenantId, from, to]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (activePair) setActivePair(null);
        else onClose();
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [open, activePair, onClose]);

  const filteredPairs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.pairs || []).filter((p) => {
      if (filter === "NON_ZERO" && p.status === "ZERO") return false;
      if (["MISMATCHED", "ONE_SIDED", "MATCHED"].includes(filter) && p.status !== filter) return false;
      if (q) {
        const hay = `${p.entityA.name} ${p.entityA.code} ${p.entityB.name} ${p.entityB.code} ${p.a.ledgers.map((l) => l.name).join(" ")} ${p.b.ledgers.map((l) => l.name).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data, filter, search]);

  if (!open) return null;

  return (
    <div role="dialog" aria-modal="true" aria-label="Subsidiary Inter-Company Reconciliation" className="fixed inset-0 z-[90] flex items-center justify-center bg-slate-950/60 p-2 sm:p-4">
      <div className="w-full max-w-6xl max-h-[92vh] bg-white rounded-2xl shadow-2xl border border-slate-200 flex flex-col overflow-hidden text-xs">
        <div className="bg-[#1c1f2e] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <GitCompare className="h-4 w-4 text-amber-400" />
            <div>
              <div className="font-bold text-sm">
                {activePair
                  ? `${activePair.entityA.name} ⇄ ${activePair.entityB.name} (Voucher Reco)`
                  : "Subsidiary Inter-Company Ledger Reconciliation"}
              </div>
              <div className="text-[10px] text-slate-300 font-mono">
                Matches internal ledgers across all {data?.entityCount || 0} companies by exact GSTIN &amp; name • A Dr + B Cr should equal ₹0.00
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {activePair ? (
              <button type="button" onClick={() => { setActivePair(null); setPairDiff(null); }} className="rounded-lg bg-slate-700 hover:bg-slate-600 px-2.5 py-1 font-semibold">
                ← Back to All Pairs
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={() => window.open(`/api/accounting/intercompany-reco?tenantId=${encodeURIComponent(tenantId)}&from=${from}&to=${to}&exportXls=true`, "_blank")}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 font-semibold"
                >
                  <Download className="h-3.5 w-3.5" /> Excel (.xls)
                </button>
                <button
                  type="button"
                  onClick={() => window.open(`/api/accounting/intercompany-reco?tenantId=${encodeURIComponent(tenantId)}&from=${from}&to=${to}&exportCsv=true`, "_blank")}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-700 hover:bg-emerald-600 px-2.5 py-1 font-semibold"
                >
                  <Download className="h-3.5 w-3.5" /> CSV
                </button>
                <button type="button" onClick={() => setTick((n) => n + 1)} className="rounded-lg bg-slate-700 hover:bg-slate-600 p-1.5" title="Refresh">
                  <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
                </button>
              </>
            )}
            <button type="button" onClick={onClose} className="text-slate-300 hover:text-white pl-1" aria-label="Close">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Date range + KPIs */}
        {!activePair && (
          <>
            <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-slate-600">Period:</span>
                <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="rounded border border-slate-300 bg-white px-2 py-0.5 font-mono" />
                <span>→</span>
                <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="rounded border border-slate-300 bg-white px-2 py-0.5 font-mono" />
                <button type="button" onClick={() => { setFrom("2017-07-01"); setTo("2028-03-31"); }} className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-bold text-[#4c3cce]">All Years</button>
                <button type="button" onClick={() => { setFrom("2026-04-01"); setTo("2027-03-31"); }} className="rounded border border-slate-300 bg-white px-2 py-0.5 font-semibold">FY 26-27</button>
              </div>
              <div className="relative min-w-[200px]">
                <Search className="h-3 w-3 text-slate-400 absolute left-2 top-1.5" />
                <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search company or ledger..." className="w-full rounded-lg border border-slate-300 pl-6 pr-2 py-0.5 text-[11px]" />
              </div>
            </div>

            {data?.summary && (
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 px-4 py-2 bg-indigo-50/40 border-b border-indigo-100">
                <div className="rounded-lg border border-slate-200 bg-white px-3 py-1.5"><div className="text-[10px] font-bold text-slate-500 uppercase">Total Pairs</div><div className="text-sm font-black font-mono">{data.summary.totalPairs}</div></div>
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5"><div className="text-[10px] font-bold text-emerald-700 uppercase">Matched ✓</div><div className="text-sm font-black font-mono text-emerald-800">{data.summary.matched}</div></div>
                <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5"><div className="text-[10px] font-bold text-rose-700 uppercase">Mismatched</div><div className="text-sm font-black font-mono text-rose-800">{data.summary.mismatched}</div></div>
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5"><div className="text-[10px] font-bold text-amber-800 uppercase">One-Sided</div><div className="text-sm font-black font-mono text-amber-900">{data.summary.oneSided}</div></div>
                <div className="rounded-lg border border-indigo-200 bg-white px-3 py-1.5"><div className="text-[10px] font-bold text-indigo-700 uppercase">Total Abs Diff</div><div className="text-sm font-black font-mono text-[#4c3cce]">₹{fmtInr(data.summary.totalAbsVariance)}</div></div>
              </div>
            )}

            <div className="px-4 py-1.5 bg-white border-b border-slate-200 flex flex-wrap gap-1.5 text-[10px]">
              {(["ALL", "MISMATCHED", "ONE_SIDED", "MATCHED", "NON_ZERO"] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFilter(f)}
                  className={`rounded-full border px-2.5 py-0.5 font-bold ${filter === f ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-slate-50 text-slate-600 border-slate-200"}`}
                >
                  {f.replace("_", " ")}
                </button>
              ))}
            </div>
          </>
        )}

        <div className="flex-1 overflow-y-auto p-3 space-y-2">
          {error && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800 font-semibold">{error}</div>}

          {activePair ? (
            pairLoading || !pairDiff ? (
              <div className="py-10 text-center text-slate-500"><Loader2 className="h-5 w-5 animate-spin inline mr-2" />Comparing vouchers side-by-side...</div>
            ) : (
              <div className="space-y-3">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] bg-slate-50 border border-slate-200 rounded-xl p-2.5 font-mono">
                  <div><span className="text-slate-500 block font-sans text-[10px] font-bold">Matched Pairs</span><strong className="text-emerald-700">{pairDiff.stats.matchedPairs}</strong></div>
                  <div><span className="text-slate-500 block font-sans text-[10px] font-bold">Unmatched in {activePair.entityA.code}</span><strong className="text-rose-700">{pairDiff.stats.aUnmatched} / {pairDiff.stats.aTotal}</strong></div>
                  <div><span className="text-slate-500 block font-sans text-[10px] font-bold">Unmatched in {activePair.entityB.code}</span><strong className="text-rose-700">{pairDiff.stats.bUnmatched} / {pairDiff.stats.bTotal}</strong></div>
                  <div><span className="text-slate-500 block font-sans text-[10px] font-bold">Net Variance (A + B)</span><strong className="text-[#4c3cce]">{fmtDrCr(pairDiff.stats.aNetSum + pairDiff.stats.bNetSum)}</strong></div>
                </div>
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                  {[
                    { title: `${activePair.entityA.name} (${activePair.entityA.code})`, rows: pairDiff.sideA, entId: activePair.entityA.id },
                    { title: `${activePair.entityB.name} (${activePair.entityB.code})`, rows: pairDiff.sideB, entId: activePair.entityB.id },
                  ].map((side) => (
                    <div key={side.entId} className="border border-slate-200 rounded-xl overflow-hidden">
                      <div className="bg-slate-100 px-3 py-2 font-bold text-slate-800 flex items-center justify-between">
                        <span className="truncate">{side.title}</span>
                        <span className="text-[10px] font-mono text-slate-500">{side.rows.length} vch</span>
                      </div>
                      <div className="max-h-96 overflow-y-auto">
                        <table className="w-full text-[10px]">
                          <thead className="bg-slate-50 border-b border-slate-200 sticky top-0">
                            <tr><th className="py-1.5 px-2 text-left">Date</th><th className="py-1.5 px-2 text-left">Vch No</th><th className="py-1.5 px-2 text-right">Dr/Cr</th><th className="py-1.5 px-2 text-center">Reco</th></tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {side.rows.length === 0 ? (
                              <tr><td colSpan={4} className="py-6 text-center text-slate-400">No entries recorded on this side.</td></tr>
                            ) : side.rows.map((v) => (
                              <tr key={v.voucherId} className={v.matched ? "bg-emerald-50/40" : "bg-rose-50/60"}>
                                <td className="py-1.5 px-2 font-mono whitespace-nowrap">{formatDateDdMmYy(v.postingDate)}</td>
                                <td className="py-1.5 px-2"><div className="font-mono font-bold text-slate-900">{v.voucherNumber}</div><div className="text-[9px] text-slate-500">{v.voucherType}</div></td>
                                <td className="py-1.5 px-2 text-right font-mono whitespace-nowrap">{fmtDrCr(v.net)}</td>
                                <td className="py-1.5 px-2 text-center whitespace-nowrap">
                                  {v.matched ? <span className="rounded bg-emerald-100 text-emerald-800 px-1.5 py-0.5 font-bold">✓ Matched</span> : <span className="rounded bg-rose-100 text-rose-800 px-1.5 py-0.5 font-bold">Missing</span>}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )
          ) : loading && !data ? (
            <div className="py-10 text-center text-slate-500"><Loader2 className="h-5 w-5 animate-spin inline mr-2" />Scanning all subsidiary ledgers for inter-company matches...</div>
          ) : filteredPairs.length === 0 ? (
            <div className="py-10 text-center text-slate-400">No inter-company ledger pairs matched this filter.</div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-[11px]">
                <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
                  <tr>
                    <th className="py-2 px-3 text-left">Company A ↔ Company B</th>
                    <th className="py-2 px-2 text-left">Match</th>
                    <th className="py-2 px-2 text-right font-mono">A Closing</th>
                    <th className="py-2 px-2 text-right font-mono">B Closing</th>
                    <th className="py-2 px-2 text-right font-mono">Diff (A + B)</th>
                    <th className="py-2 px-2 text-center">Status</th>
                    <th className="py-2 px-2 text-center">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredPairs.map((p) => (
                    <tr key={p.pairKey} className="hover:bg-indigo-50/50">
                      <td className="py-2 px-3">
                        <div className="font-bold text-slate-900">
                          {p.entityA.name} <span className="font-mono text-[10px] text-slate-500">({p.entityA.code})</span>
                          <span className="mx-1.5 text-slate-400">⇄</span>
                          {p.entityB.name} <span className="font-mono text-[10px] text-slate-500">({p.entityB.code})</span>
                        </div>
                        <div className="text-[10px] text-slate-500 mt-0.5">
                          A ledgers: {p.a.ledgers.map((l) => l.name).join(", ") || "NONE"} ({p.a.voucherCount} vch) • B ledgers: {p.b.ledgers.map((l) => l.name).join(", ") || "NONE"} ({p.b.voucherCount} vch)
                        </div>
                      </td>
                      <td className="py-2 px-2 text-[9px] font-mono text-indigo-700">{p.matchMethods.join(", ")}</td>
                      <td className="py-2 px-2 text-right font-mono whitespace-nowrap">{p.a.ledgerCount > 0 ? fmtDrCr(p.a.closing) : <span className="text-amber-700 font-bold">Missing</span>}</td>
                      <td className="py-2 px-2 text-right font-mono whitespace-nowrap">{p.b.ledgerCount > 0 ? fmtDrCr(p.b.closing) : <span className="text-amber-700 font-bold">Missing</span>}</td>
                      <td className={`py-2 px-2 text-right font-mono font-bold whitespace-nowrap ${p.absVariance > 1 ? "text-rose-700" : "text-emerald-700"}`}>
                        ₹{fmtInr(p.variance)}
                      </td>
                      <td className="py-2 px-2 text-center whitespace-nowrap">
                        {p.status === "MATCHED" ? (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-100 text-emerald-800 px-2 py-0.5 text-[10px] font-bold"><CheckCircle2 className="h-3 w-3" /> Matched</span>
                        ) : p.status === "MISMATCHED" ? (
                          <span className="inline-flex items-center gap-0.5 rounded-full bg-rose-100 text-rose-800 px-2 py-0.5 text-[10px] font-bold"><AlertTriangle className="h-3 w-3" /> Diff</span>
                        ) : p.status === "ONE_SIDED" ? (
                          <span className="rounded-full bg-amber-100 text-amber-900 px-2 py-0.5 text-[10px] font-bold">One-Sided</span>
                        ) : (
                          <span className="rounded-full bg-slate-100 text-slate-500 px-2 py-0.5 text-[10px] font-bold">Zero</span>
                        )}
                      </td>
                      <td className="py-2 px-2 text-center whitespace-nowrap">
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => setActivePair(p)}
                            className="rounded-md border border-indigo-200 bg-indigo-50 hover:bg-[#4c3cce] hover:text-white px-2 py-1 text-[10px] font-bold text-[#4c3cce]"
                          >
                            Compare
                          </button>
                          {onPassEntry && p.status !== "MATCHED" && p.status !== "ZERO" && (
                            <button
                              type="button"
                              onClick={() => {
                                const targetEnt = p.b.ledgerCount === 0 ? p.entityB : p.entityA;
                                const targetLed = p.b.ledgerCount === 0 ? undefined : p.a.ledgers[0];
                                onPassEntry({
                                  voucherType: "JOURNAL",
                                  entityId: targetEnt.id,
                                  ledgerId: targetLed?.id,
                                  ledgerName: targetLed?.name || (p.b.ledgerCount === 0 ? p.entityA.name : p.entityB.name),
                                  narration: `Inter-company reco adjustment (${p.entityA.code} ⇄ ${p.entityB.code}, diff ₹${fmtInr(p.variance)})`,
                                });
                                onClose();
                              }}
                              className="inline-flex items-center gap-0.5 rounded-md border border-emerald-300 bg-emerald-50 hover:bg-emerald-600 hover:text-white px-2 py-1 text-[10px] font-bold text-emerald-800"
                              title="Pass adjustment entry"
                            >
                              <PlusCircle className="h-3 w-3" /> Fix
                            </button>
                          )}
                        </div>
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
  );
}
