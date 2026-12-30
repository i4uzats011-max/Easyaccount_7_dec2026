"use client";

import { useEffect, useState } from "react";
import { AlertTriangle, BrainCircuit, CheckCircle2, Eye, Pencil, RefreshCw, ShieldAlert } from "lucide-react";
import type { TdsBehaviorAnalysis } from "@/lib/tds-behavior-ai";
import { VoucherAlterationModal } from "./VoucherAlterationModal";

function fmt(n: number): string {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function getIstFyStartYear(): number {
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
  return ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
}

export function TdsBehaviorAiCard({
  tenantId,
  selectedEntityId,
}: {
  tenantId: string;
  selectedEntityId: string;
}) {
  const [fyStartYear] = useState(getIstFyStartYear);
  const fyOptions = [0, -1, -2].map((off) => {
    const sy = fyStartYear + off;
    return `${sy}-${String((sy + 1) % 100).padStart(2, "0")}`;
  });
  const [fy, setFy] = useState(() => fyOptions[0]);
  const [scanTick, setScanTick] = useState(0);
  const [data, setData] = useState<TdsBehaviorAnalysis | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [drill, setDrill] = useState<{ id: string; mode: "view" | "alter" } | null>(null);

  useEffect(() => {
    let cancelled = false;
    const t = setTimeout(() => {
      if (cancelled) return;
      setLoading(true);
      setError(null);
      fetch(
        `/api/ai/tds-behavior?tenantId=${encodeURIComponent(tenantId)}&entityId=${encodeURIComponent(selectedEntityId || "ALL")}&fy=${encodeURIComponent(fy)}`,
        { cache: "no-store" }
      )
        .then(async (res) => {
          const raw = await res.text();
          let json: Record<string, unknown> = {};
          try {
            json = raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
          } catch {
            throw new Error(`Invalid response (HTTP ${res.status})`);
          }
          if (!res.ok) throw new Error(String(json.error || "Failed to run TDS Behavior AI."));
          return json as unknown as TdsBehaviorAnalysis;
        })
        .then((payload) => {
          if (!cancelled) setData(payload);
        })
        .catch((err) => {
          if (!cancelled) setError(err instanceof Error ? err.message : "Network error");
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [tenantId, selectedEntityId, fy, scanTick]);

  const badgeClass =
    data?.riskBand === "EXCELLENT"
      ? "bg-emerald-100 text-emerald-900 border-emerald-300"
      : data?.riskBand === "MODERATE_RISK"
        ? "bg-amber-100 text-amber-900 border-amber-300"
        : "bg-rose-100 text-rose-900 border-rose-300";

  return (
    <div className="bg-white border border-indigo-200 rounded-xl p-4 shadow-sm space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="rounded-lg bg-[#4c3cce] p-1.5 text-white">
            <BrainCircuit className="h-4 w-4" />
          </span>
          <div>
            <div className="font-bold text-slate-900 flex items-center gap-2">
              Behavioral TDS Compliance AI Model
              {data && (
                <span className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${badgeClass}`}>
                  Score: {data.complianceScore}/100 • {data.riskBand.replace(/_/g, " ")}
                </span>
              )}
            </div>
            <div className="text-[11px] text-slate-500">
              Learns your vendor spending &amp; TDS deduction habits across 194C / 194J / 194I / 194H / 194Q / 194A, Sec 206AA PAN &amp; Sec 40(a)(ia) exposure.
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <select
            value={fy}
            onChange={(e) => setFy(e.target.value)}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold"
          >
            {fyOptions.map((opt) => (
              <option key={opt} value={opt}>FY {opt}</option>
            ))}
          </select>
          <button
            type="button"
            disabled={loading}
            onClick={() => setScanTick((n) => n + 1)}
            className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1.5 font-semibold text-[#4c3cce] hover:bg-indigo-100 disabled:opacity-50"
          >
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} /> Scan
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-700 font-medium">
          {error}
        </div>
      )}

      {loading && !data && (
        <div className="py-6 text-center text-slate-500 flex items-center justify-center gap-2">
          <RefreshCw className="h-4 w-4 animate-spin" /> Analyzing tenant vouchers, TDS ledgers &amp; vendor PAN patterns...
        </div>
      )}

      {data && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
              <div className="text-[10px] text-slate-500 uppercase font-semibold">TDS Payable (Books)</div>
              <div className="font-mono font-bold text-slate-900">₹{fmt(data.summary.totalTdsLedgerPayable)}</div>
              <div className="text-[10px] text-slate-500">Deposited Challans: ₹{fmt(data.summary.totalChallansDeposited)}</div>
            </div>
            <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-2.5">
              <div className="text-[10px] text-amber-800 uppercase font-semibold">Est. Missed TDS</div>
              <div className="font-mono font-bold text-amber-950">₹{fmt(data.summary.estimatedMissedTds)}</div>
              <div className="text-[10px] text-amber-800">{data.summary.missingPanVendors} Missing PAN (Sec 206AA)</div>
            </div>
            <div className="rounded-lg border border-rose-200 bg-rose-50/60 p-2.5">
              <div className="text-[10px] text-rose-800 uppercase font-semibold">Sec 40(a)(ia) 30% Risk</div>
              <div className="font-mono font-bold text-rose-950">₹{fmt(data.summary.sec40aiaExposure)}</div>
              <div className="text-[10px] text-rose-800">Potential Disallowance</div>
            </div>
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/50 p-2.5">
              <div className="text-[10px] text-[#4c3cce] uppercase font-semibold">Sec 201(1A) Interest/Mo</div>
              <div className="font-mono font-bold text-indigo-950">₹{fmt(data.summary.monthlyInterestRisk201_1A)}</div>
              <div className="text-[10px] text-slate-600">{data.vouchersAnalyzed} vch • {data.vendorsAnalyzed} vendors</div>
            </div>
          </div>

          {/* Behavioral Findings Strip */}
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 space-y-1">
            <div className="text-[10px] font-bold uppercase text-slate-600 flex items-center gap-1">
              <ShieldAlert className="h-3.5 w-3.5 text-[#4c3cce]" /> Learned Compliance Patterns ({data.fyLabel})
            </div>
            {data.behavioralPatterns.map((p, i) => (
              <div key={i} className="text-[11px] text-slate-700 flex items-start gap-1.5">
                {p.includes("Consistent Habit") ? (
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-600 shrink-0 mt-0.5" />
                )}
                <span>{p}</span>
              </div>
            ))}
          </div>

          {/* Vendor Alerts Drilldown */}
          {data.alerts.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-[11px]">
                <thead className="bg-slate-100 border-b text-slate-700">
                  <tr>
                    <th className="py-1.5 px-2 text-left">Vendor / Entity</th>
                    <th className="py-1.5 px-2 text-left">Sec / Conf.</th>
                    <th className="py-1.5 px-2 text-left">PAN Status</th>
                    <th className="py-1.5 px-2 text-right">FY Spend</th>
                    <th className="py-1.5 px-2 text-right">Shortfall</th>
                    <th className="py-1.5 px-2 text-right">Risk</th>
                    <th className="py-1.5 px-2 text-right">Sample Bill</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono">
                  {data.alerts.slice(0, 15).map((a) => (
                    <tr key={a.vendorKey} className="hover:bg-amber-50/30">
                      <td className="py-1.5 px-2 font-sans">
                        <div className="font-semibold text-slate-900">{a.vendorName}</div>
                        <div className="text-[10px] text-slate-500">{a.entityName} • {a.reason}</div>
                      </td>
                      <td className="py-1.5 px-2">
                        <span className="font-bold text-[#4c3cce]">{a.inferredSection}</span>
                        <div className="text-[9px] text-slate-500">{a.confidencePct}% AI conf.</div>
                      </td>
                      <td className="py-1.5 px-2">
                        {a.panMissing ? (
                          <span className="rounded bg-rose-100 text-rose-800 px-1.5 py-0.5 text-[9px] font-bold">MISSING 20%</span>
                        ) : (
                          <span className="text-emerald-800 font-semibold">{a.pan}</span>
                        )}
                      </td>
                      <td className="py-1.5 px-2 text-right">₹{fmt(a.fySpend)}</td>
                      <td className="py-1.5 px-2 text-right font-bold text-rose-700">₹{fmt(a.shortfallTds)}</td>
                      <td className="py-1.5 px-2 text-right">
                        <span
                          className={`rounded px-1.5 py-0.5 text-[9px] font-bold ${
                            a.severity === "CRITICAL"
                              ? "bg-rose-600 text-white"
                              : a.severity === "HIGH"
                                ? "bg-amber-500 text-slate-950"
                                : "bg-slate-200 text-slate-800"
                          }`}
                        >
                          {a.riskScore} {a.severity}
                        </span>
                      </td>
                      <td className="py-1.5 px-2 text-right whitespace-nowrap font-sans">
                        <button
                          type="button"
                          onClick={() => setDrill({ id: a.sampleVoucherId, mode: "view" })}
                          className="inline-flex items-center gap-0.5 rounded border border-sky-300 bg-sky-50 px-1.5 py-0.5 text-[10px] font-bold text-sky-900 mr-1"
                        >
                          <Eye className="h-2.5 w-2.5" /> View
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (typeof window !== "undefined") {
                              window.dispatchEvent(
                                new CustomEvent("erp:open-voucher-in-studio", {
                                  detail: { voucherId: a.sampleVoucherId },
                                })
                              );
                            } else {
                              setDrill({ id: a.sampleVoucherId, mode: "alter" });
                            }
                          }}
                          className="inline-flex items-center gap-0.5 rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-950"
                        >
                          <Pencil className="h-2.5 w-2.5" /> Alter
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {drill && (
        <VoucherAlterationModal
          tenantId={tenantId}
          voucherId={drill.id}
          initialMode={drill.mode}
          onClose={() => setDrill(null)}
          onOpenInStudio={(vid) => {
            setDrill(null);
            if (typeof window !== "undefined") {
              window.dispatchEvent(
                new CustomEvent("erp:open-voucher-in-studio", {
                  detail: { voucherId: vid },
                })
              );
            }
          }}
        />
      )}
    </div>
  );
}
