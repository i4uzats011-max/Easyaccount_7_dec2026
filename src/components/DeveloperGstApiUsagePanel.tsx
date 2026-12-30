"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  BarChart3,
  Coins,
  Download,
  IndianRupee,
  RefreshCw,
  Search,
  ShieldCheck,
  Users,
  Zap,
} from "lucide-react";

interface DayRow {
  date: string;
  label: string;
  liveCalls: number;
  cacheHits: number;
  errors: number;
  credits: number;
  costInr: number;
  savedInr: number;
  cumulativeCostInr: number;
}

interface UsageDashboardPayload {
  days: number;
  creditRateInr: number;
  totals: {
    liveCalls: number;
    cacheHits: number;
    sandboxCalls: number;
    errorCalls: number;
    billableCalls: number;
    totalCredits: number;
    totalCostInr: number;
    totalSavedCredits: number;
    totalSavedInr: number;
    todayCalls: number;
    todayCredits: number;
    todayCostInr: number;
    avgLatencyMs: number;
  };
  byDay: DayRow[];
  byTenant: Array<{
    tenantId: string;
    tenantName: string;
    liveCalls: number;
    cacheHits: number;
    errors: number;
    credits: number;
    costInr: number;
    savedInr: number;
    lastCallAt: string | null;
  }>;
  byUser: Array<{
    actorEmail: string;
    liveCalls: number;
    cacheHits: number;
    errors: number;
    credits: number;
    costInr: number;
    savedInr: number;
    lastCallAt: string | null;
  }>;
  byAction: Array<{
    actionName: string;
    samplePath: string;
    liveCalls: number;
    cacheHits: number;
    errors: number;
    avgLatencyMs: number;
    credits: number;
    costInr: number;
  }>;
  recentLogs: Array<{
    id: string;
    createdAt: string;
    tenantName: string;
    entityCode: string;
    actorEmail: string;
    actionName: string;
    apiPath: string;
    httpMethod: string;
    httpStatus: number;
    ok: boolean;
    isTestMode: boolean;
    isCacheHit: boolean;
    isBillable: boolean;
    creditsUsed: number;
    costInr: number;
    creditSource: string;
    attempts: number;
    latencyMs: number;
    targetRef: string;
    apiKeySource: string;
    errorMessage: string;
    sourceRoute: string;
  }>;
  creditSchedule: Array<{ category: string; credits: number; note: string }>;
}

function fmtInr(n: number): string {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtIstTime(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Date(d.getTime() + 5.5 * 3600 * 1000).toISOString().replace("T", " ").slice(0, 19);
}

export function DeveloperGstApiUsagePanel() {
  const [days, setDays] = useState(30);
  const [creditRate, setCreditRate] = useState("0.50");
  const [metric, setMetric] = useState<"cost" | "credits" | "calls">("cost");
  const [billableOnly, setBillableOnly] = useState(false);
  const [search, setSearch] = useState("");
  const [tenantFilter, setTenantFilter] = useState("");
  const [actorFilter, setActorFilter] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<UsageDashboardPayload | null>(null);
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);
  const [showTariff, setShowTariff] = useState(false);

  const numericRate = useMemo(() => {
    const n = Number(creditRate);
    return Number.isFinite(n) && n > 0 ? n : 0.5;
  }, [creditRate]);

  const buildQs = useCallback(
    (extra?: Record<string, string>) => {
      const qs = new URLSearchParams({
        days: String(days),
        rate: String(numericRate),
        limit: "200",
      });
      if (billableOnly) qs.set("billableOnly", "true");
      if (search.trim()) qs.set("search", search.trim());
      if (tenantFilter) qs.set("tenantId", tenantFilter);
      if (actorFilter) qs.set("actorEmail", actorFilter);
      if (extra) {
        for (const [k, v] of Object.entries(extra)) qs.set(k, v);
      }
      return qs.toString();
    },
    [days, numericRate, billableOnly, search, tenantFilter, actorFilter]
  );

  const loadUsage = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/developer/gst-api-usage?${buildQs()}`, { cache: "no-store" });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(String(json.error || `HTTP ${res.status}`));
      setData(json as UsageDashboardPayload);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load GST API usage");
    } finally {
      setLoading(false);
    }
  }, [buildQs]);

  useEffect(() => {
    const t = setTimeout(() => {
      void loadUsage();
    }, 120);
    return () => clearTimeout(t);
  }, [loadUsage]);

  const chartSeries = useMemo(() => {
    if (!data?.byDay?.length) return { maxBar: 1, maxCum: 1, rows: [] as DayRow[] };
    const rows = data.byDay;
    const vals = rows.map((r) => (metric === "cost" ? r.costInr : metric === "credits" ? r.credits : r.liveCalls + r.cacheHits));
    const maxBar = Math.max(1, ...vals);
    const maxCum = Math.max(1, ...rows.map((r) => r.cumulativeCostInr));
    return { maxBar, maxCum, rows };
  }, [data, metric]);

  const maxActionCredits = useMemo(() => Math.max(1, ...(data?.byAction ?? []).map((a) => a.credits || a.liveCalls || 0)), [data]);
  const maxTenantCredits = useMemo(() => Math.max(1, ...(data?.byTenant ?? []).map((t) => t.credits || t.liveCalls || 0)), [data]);
  const maxUserCredits = useMemo(() => Math.max(1, ...(data?.byUser ?? []).map((u) => u.credits || u.liveCalls || 0)), [data]);

  const svgW = 860;
  const svgH = 220;
  const padL = 48;
  const padR = 52;
  const padT = 18;
  const padB = 28;
  const plotW = svgW - padL - padR;
  const plotH = svgH - padT - padB;
  const nDays = Math.max(1, chartSeries.rows.length);
  const stepW = plotW / nDays;
  const barW = Math.max(3, Math.min(26, stepW * 0.62));

  const hoveredRow = hoveredIdx !== null ? chartSeries.rows[hoveredIdx] ?? null : null;

  return (
    <section className="bg-white border border-indigo-200 rounded-2xl shadow-sm overflow-hidden text-xs">
      {/* Header */}
      <div className="bg-gradient-to-r from-[#1c1f2e] via-[#272b42] to-[#302b63] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold flex items-center gap-2">
            <BarChart3 className="h-4 w-4 text-amber-300" />
            GST / GSP API Credits &amp; Cost Meter (gstinapi.in)
            <span className="rounded-full bg-amber-400/20 border border-amber-300/40 px-2 py-0.5 text-[10px] font-mono text-amber-200">
              ₹{numericRate.toFixed(2)} / Credit
            </span>
          </h3>
          <p className="text-[11px] text-slate-300">
            Official credit-based billing tracker — Business Pack ₹999 / 2,000 credits (₹0.50/credit). Tracks live calls, DB cache savings, per-tenant &amp; per-user spend.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1 rounded-lg bg-white/10 border border-white/20 px-2 py-1 text-[10.5px]">
            <span className="text-slate-300">₹/Cr:</span>
            <input
              type="number"
              step="0.05"
              min="0.05"
              value={creditRate}
              onChange={(e) => setCreditRate(e.target.value)}
              className="w-14 rounded bg-slate-900/70 px-1.5 py-0.5 font-mono text-amber-200 outline-none"
              aria-label="Cost per API credit in INR"
            />
          </label>
          <select
            value={days}
            onChange={(e) => setDays(Number(e.target.value))}
            className="rounded-lg bg-white/10 border border-white/20 px-2 py-1 text-[11px] font-semibold text-white"
            aria-label="Time window"
          >
            <option value={7} className="text-slate-900">Last 7 Days</option>
            <option value={14} className="text-slate-900">Last 14 Days</option>
            <option value={30} className="text-slate-900">Last 30 Days</option>
            <option value={90} className="text-slate-900">Last 90 Days</option>
          </select>
          <button
            type="button"
            onClick={() => setShowTariff((v) => !v)}
            className="rounded-lg bg-white/10 hover:bg-white/20 border border-white/20 px-2.5 py-1 text-[11px] font-semibold"
          >
            Credit Tariff {showTariff ? "▲" : "▼"}
          </button>
          <a
            href={`/api/developer/gst-api-usage?${buildQs({ exportCsv: "true", limit: "500" })}`}
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-2.5 py-1 text-[11px] font-bold text-white"
          >
            <Download className="h-3.5 w-3.5" /> CSV
          </a>
          <button
            type="button"
            onClick={() => void loadUsage()}
            disabled={loading}
            className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-2.5 py-1 text-[11px] font-bold text-white"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
        </div>
      </div>

      {/* Collapsible Official gstinapi.in Credit Schedule */}
      {showTariff && data?.creditSchedule && (
        <div className="bg-amber-50/70 border-b border-amber-200 px-4 py-2.5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-[10.5px]">
          {data.creditSchedule.map((row) => (
            <div key={row.category} className="rounded-lg border border-amber-200 bg-white px-2.5 py-1.5 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <div className="font-bold text-slate-900 truncate">{row.category}</div>
                <div className="text-[10px] text-slate-500 truncate">{row.note}</div>
              </div>
              <div className="text-right shrink-0 font-mono">
                <div className="font-black text-[#4c3cce]">{row.credits} cr</div>
                <div className="text-[10px] text-emerald-700">₹{fmtInr(row.credits * numericRate)}</div>
              </div>
            </div>
          ))}
        </div>
      )}

      {error && (
        <div className="mx-4 mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800 font-semibold">
          {error}
        </div>
      )}

      {/* 6 KPI Summary Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 p-4 bg-slate-50/70 border-b border-slate-200">
        <div className="rounded-xl border border-slate-200 bg-white p-2.5">
          <div className="text-[10px] font-bold uppercase text-slate-500 flex items-center gap-1">
            <Zap className="h-3 w-3 text-[#4c3cce]" /> Live Calls
          </div>
          <div className="text-lg font-black font-mono text-slate-900 mt-0.5">
            {(data?.totals.liveCalls ?? 0).toLocaleString("en-IN")}
          </div>
          <div className="text-[10px] text-slate-500">Billable: {data?.totals.billableCalls ?? 0}</div>
        </div>
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-2.5">
          <div className="text-[10px] font-bold uppercase text-indigo-800 flex items-center gap-1">
            <Coins className="h-3 w-3 text-[#4c3cce]" /> Credits Used
          </div>
          <div className="text-lg font-black font-mono text-[#4c3cce] mt-0.5">
            {(data?.totals.totalCredits ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}
          </div>
          <div className="text-[10px] text-indigo-700">Last {days}d window</div>
        </div>
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-2.5">
          <div className="text-[10px] font-bold uppercase text-amber-900 flex items-center gap-1">
            <IndianRupee className="h-3 w-3 text-amber-700" /> Total Cost
          </div>
          <div className="text-lg font-black font-mono text-amber-950 mt-0.5">
            ₹{fmtInr(data?.totals.totalCostInr ?? 0)}
          </div>
          <div className="text-[10px] text-amber-800">@ ₹{numericRate.toFixed(2)} / credit</div>
        </div>
        <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-2.5">
          <div className="text-[10px] font-bold uppercase text-emerald-800 flex items-center gap-1">
            <ShieldCheck className="h-3 w-3 text-emerald-700" /> Cache Saved
          </div>
          <div className="text-lg font-black font-mono text-emerald-800 mt-0.5">
            ₹{fmtInr(data?.totals.totalSavedInr ?? 0)}
          </div>
          <div className="text-[10px] text-emerald-700">{data?.totals.cacheHits ?? 0} free DB hit(s)</div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-2.5">
          <div className="text-[10px] font-bold uppercase text-slate-500 flex items-center gap-1">
            <Activity className="h-3 w-3 text-cyan-600" /> Today (IST)
          </div>
          <div className="text-lg font-black font-mono text-slate-900 mt-0.5">
            ₹{fmtInr(data?.totals.todayCostInr ?? 0)}
          </div>
          <div className="text-[10px] text-slate-500">
            {data?.totals.todayCalls ?? 0} calls • {data?.totals.todayCredits ?? 0} cr
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-2.5">
          <div className="text-[10px] font-bold uppercase text-slate-500">Latency / Errors</div>
          <div className="text-lg font-black font-mono text-slate-900 mt-0.5">
            {data?.totals.avgLatencyMs ?? 0}ms
          </div>
          <div className={`text-[10px] font-semibold ${(data?.totals.errorCalls ?? 0) > 0 ? "text-rose-700" : "text-emerald-700"}`}>
            {data?.totals.errorCalls ?? 0} error • {data?.totals.sandboxCalls ?? 0} sandbox
          </div>
        </div>
      </div>

      {/* Day-Wise Graphic SVG Chart */}
      <div className="p-4 border-b border-slate-200 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="font-bold text-slate-900">
              Day-Wise GST API Usage &amp; Cumulative Cost Trend ({days} Days IST)
            </h4>
            <div className="text-[10.5px] text-slate-500">
              Hover any day bar for exact credits, ₹ spend, cache savings &amp; errors. Dashed amber curve = cumulative cost (₹).
            </div>
          </div>
          <div className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-[10.5px]">
            {(["cost", "credits", "calls"] as const).map((m) => (
              <button
                key={m}
                type="button"
                onClick={() => setMetric(m)}
                className={`rounded-md px-2.5 py-1 font-bold capitalize transition ${
                  metric === m ? "bg-[#4c3cce] text-white" : "text-slate-600 hover:bg-white"
                }`}
              >
                {m === "cost" ? "Cost (₹)" : m === "credits" ? "Credits" : "Calls"}
              </button>
            ))}
          </div>
        </div>

        <div className="relative rounded-xl border border-slate-200 bg-gradient-to-b from-slate-50/60 to-white p-2 overflow-x-auto">
          <svg viewBox={`0 0 ${svgW} ${svgH}`} className="w-full min-w-[600px] h-[220px] select-none" role="img" aria-label="Day-wise GST API cost and usage chart">
            {/* Horizontal gridlines */}
            {[0, 0.25, 0.5, 0.75, 1].map((t) => {
              const y = padT + plotH * (1 - t);
              const leftVal = metric === "cost" ? `₹${(chartSeries.maxBar * t).toFixed(chartSeries.maxBar < 10 ? 1 : 0)}` : `${Math.round(chartSeries.maxBar * t)}`;
              const rightVal = `₹${(chartSeries.maxCum * t).toFixed(chartSeries.maxCum < 10 ? 1 : 0)}`;
              return (
                <g key={t}>
                  <line x1={padL} y1={y} x2={svgW - padR} y2={y} stroke="#e2e8f0" strokeDasharray={t === 0 ? undefined : "3 3"} />
                  <text x={padL - 6} y={y + 3} textAnchor="end" fontSize="9.5" fill="#64748b" fontFamily="monospace">
                    {leftVal}
                  </text>
                  <text x={svgW - padR + 6} y={y + 3} textAnchor="start" fontSize="9.5" fill="#b45309" fontFamily="monospace">
                    {rightVal}
                  </text>
                </g>
              );
            })}

            {/* Day bars */}
            {chartSeries.rows.map((r, idx) => {
              const xCenter = padL + stepW * idx + stepW / 2;
              const liveVal = metric === "cost" ? r.costInr : metric === "credits" ? r.credits : r.liveCalls;
              const liveH = Math.max(liveVal > 0 ? 3 : 0, (liveVal / chartSeries.maxBar) * plotH);
              const cacheH = metric === "calls" ? Math.max(r.cacheHits > 0 ? 2 : 0, (r.cacheHits / chartSeries.maxBar) * plotH) : 0;
              const isHover = hoveredIdx === idx;
              const showLabel = nDays <= 14 || idx % Math.ceil(nDays / 10) === 0 || idx === nDays - 1;
              return (
                <g
                  key={r.date}
                  onMouseEnter={() => setHoveredIdx(idx)}
                  onMouseLeave={() => setHoveredIdx(null)}
                  className="cursor-pointer"
                >
                  <rect x={padL + stepW * idx} y={padT} width={stepW} height={plotH} fill={isHover ? "#eef2ff" : "transparent"} />
                  {liveH > 0 && (
                    <rect
                      x={xCenter - barW / 2}
                      y={padT + plotH - liveH}
                      width={barW}
                      height={liveH}
                      rx={2}
                      fill={r.errors > 0 && liveVal === 0 ? "#e11d48" : isHover ? "#3730a3" : "#4c3cce"}
                    />
                  )}
                  {cacheH > 0 && (
                    <rect
                      x={xCenter - barW / 2}
                      y={padT + plotH - liveH - cacheH}
                      width={barW}
                      height={cacheH}
                      rx={2}
                      fill="#10b981"
                    />
                  )}
                  {r.errors > 0 && (
                    <circle cx={xCenter} cy={padT + plotH - liveH - cacheH - 4} r={2.6} fill="#e11d48" />
                  )}
                  {showLabel && (
                    <text x={xCenter} y={svgH - 8} textAnchor="middle" fontSize="9.5" fill={isHover ? "#1e1b4b" : "#64748b"} fontFamily="monospace">
                      {r.label}
                    </text>
                  )}
                </g>
              );
            })}

            {/* Cumulative Cost Line */}
            {chartSeries.rows.length > 1 && (
              <polyline
                fill="none"
                stroke="#d97706"
                strokeWidth="2"
                strokeDasharray="4 3"
                points={chartSeries.rows
                  .map((r, idx) => {
                    const x = padL + stepW * idx + stepW / 2;
                    const y = padT + plotH - (r.cumulativeCostInr / chartSeries.maxCum) * plotH;
                    return `${x},${y}`;
                  })
                  .join(" ")}
              />
            )}
          </svg>

          {hoveredRow && (
            <div className="absolute top-3 left-14 rounded-lg border border-indigo-200 bg-white/95 backdrop-blur shadow-md px-3 py-1.5 text-[10.5px] pointer-events-none">
              <div className="font-mono font-bold text-slate-900">{hoveredRow.date} (IST)</div>
              <div className="text-indigo-800">
                Live: <strong>{hoveredRow.liveCalls}</strong> • Credits: <strong>{hoveredRow.credits}</strong> • Cost: <strong>₹{fmtInr(hoveredRow.costInr)}</strong>
              </div>
              <div className="text-emerald-700">
                Cache Hits: <strong>{hoveredRow.cacheHits}</strong> (Saved ₹{fmtInr(hoveredRow.savedInr)}) • Cum: ₹{fmtInr(hoveredRow.cumulativeCostInr)}
                {hoveredRow.errors > 0 ? <span className="text-rose-700 ml-1.5">• {hoveredRow.errors} err</span> : null}
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-4 px-2 pt-1 text-[10px] text-slate-600">
            <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-[#4c3cce]" /> Live Billable</span>
            {metric === "calls" && <span className="inline-flex items-center gap-1"><span className="h-2.5 w-2.5 rounded-sm bg-emerald-500" /> Free DB Cache</span>}
            <span className="inline-flex items-center gap-1"><span className="h-0.5 w-4 border-t-2 border-dashed border-amber-600" /> Cumulative ₹</span>
            <span className="inline-flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-rose-600" /> Has Errors</span>
          </div>
        </div>
      </div>

      {/* 3 Breakdown Graphic Bar Cards: By Action | By Tenant | By User */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 p-4 bg-slate-50/50 border-b border-slate-200">
        <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
          <div className="font-bold text-slate-900 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5"><Zap className="h-3.5 w-3.5 text-[#4c3cce]" /> By API Action / Endpoint</span>
            <span className="text-[10px] text-slate-500">Credits • ₹</span>
          </div>
          {(data?.byAction?.length ?? 0) === 0 ? (
            <div className="py-5 text-center text-slate-400">No GST API calls logged yet in this window.</div>
          ) : (
            <div className="space-y-1.5">
              {data!.byAction.slice(0, 8).map((a) => {
                const pct = Math.min(100, Math.round(((a.credits || a.liveCalls) / maxActionCredits) * 100));
                return (
                  <div key={a.actionName} className="space-y-0.5">
                    <div className="flex items-center justify-between text-[10.5px]">
                      <span className="font-mono font-semibold text-slate-800 truncate max-w-[165px]" title={a.samplePath}>{a.actionName}</span>
                      <span className="font-mono text-slate-700 shrink-0">{a.credits} cr • <strong>₹{fmtInr(a.costInr)}</strong></span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                      <div className="h-full rounded-full bg-[#4c3cce]" style={{ width: `${Math.max(4, pct)}%` }} />
                    </div>
                    <div className="text-[9.5px] text-slate-400">
                      {a.liveCalls} live • {a.cacheHits} cache • avg {a.avgLatencyMs}ms{a.errors > 0 ? ` • ${a.errors} err` : ""}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
          <div className="font-bold text-slate-900 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5"><Coins className="h-3.5 w-3.5 text-amber-600" /> By Tenant / Company</span>
            {tenantFilter && (
              <button type="button" onClick={() => setTenantFilter("")} className="text-[10px] text-rose-600 hover:underline">Clear</button>
            )}
          </div>
          {(data?.byTenant?.length ?? 0) === 0 ? (
            <div className="py-5 text-center text-slate-400">No tenant usage recorded yet.</div>
          ) : (
            <div className="space-y-1.5">
              {data!.byTenant.slice(0, 8).map((t) => {
                const pct = Math.min(100, Math.round(((t.credits || t.liveCalls) / maxTenantCredits) * 100));
                return (
                  <button
                    key={t.tenantId}
                    type="button"
                    onClick={() => setTenantFilter(t.tenantId === "unscoped" ? "" : t.tenantId === tenantFilter ? "" : t.tenantId)}
                    className={`w-full text-left rounded-lg px-1.5 py-1 transition ${tenantFilter === t.tenantId ? "bg-amber-50 ring-1 ring-amber-300" : "hover:bg-slate-50"}`}
                  >
                    <div className="flex items-center justify-between text-[10.5px]">
                      <span className="font-semibold text-slate-800 truncate max-w-[160px]">{t.tenantName}</span>
                      <span className="font-mono text-slate-700 shrink-0">{t.credits} cr • <strong>₹{fmtInr(t.costInr)}</strong></span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden mt-0.5">
                      <div className="h-full rounded-full bg-amber-500" style={{ width: `${Math.max(4, pct)}%` }} />
                    </div>
                    <div className="text-[9.5px] text-slate-400">
                      {t.liveCalls} live • {t.cacheHits} cache (saved ₹{fmtInr(t.savedInr)})
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
          <div className="font-bold text-slate-900 flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5"><Users className="h-3.5 w-3.5 text-emerald-600" /> By User Account</span>
            {actorFilter && (
              <button type="button" onClick={() => setActorFilter("")} className="text-[10px] text-rose-600 hover:underline">Clear</button>
            )}
          </div>
          {(data?.byUser?.length ?? 0) === 0 ? (
            <div className="py-5 text-center text-slate-400">No user usage recorded yet.</div>
          ) : (
            <div className="space-y-1.5">
              {data!.byUser.slice(0, 8).map((u) => {
                const pct = Math.min(100, Math.round(((u.credits || u.liveCalls) / maxUserCredits) * 100));
                return (
                  <button
                    key={u.actorEmail}
                    type="button"
                    onClick={() => setActorFilter(u.actorEmail === actorFilter ? "" : u.actorEmail)}
                    className={`w-full text-left rounded-lg px-1.5 py-1 transition ${actorFilter === u.actorEmail ? "bg-emerald-50 ring-1 ring-emerald-300" : "hover:bg-slate-50"}`}
                  >
                    <div className="flex items-center justify-between text-[10.5px]">
                      <span className="font-mono text-slate-800 truncate max-w-[165px]">{u.actorEmail}</span>
                      <span className="font-mono text-slate-700 shrink-0">{u.credits} cr • <strong>₹{fmtInr(u.costInr)}</strong></span>
                    </div>
                    <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden mt-0.5">
                      <div className="h-full rounded-full bg-emerald-500" style={{ width: `${Math.max(4, pct)}%` }} />
                    </div>
                    <div className="text-[9.5px] text-slate-400">
                      {u.liveCalls} live • {u.cacheHits} cache (saved ₹{fmtInr(u.savedInr)})
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {/* Call-by-Call Developer Audit Table */}
      <div className="p-4 space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="font-bold text-slate-900">
            Developer GST API Call Ledger ({data?.recentLogs?.length ?? 0} recent rows)
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2 top-1.5" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search GSTIN, user, tenant, endpoint..."
                className="rounded-lg border border-slate-300 pl-7 pr-2.5 py-1 text-[11px] w-56"
              />
            </div>
            <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 font-semibold text-slate-700 cursor-pointer text-[11px]">
              <input type="checkbox" checked={billableOnly} onChange={(e) => setBillableOnly(e.target.checked)} />
              Billable Only
            </label>
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200 max-h-[380px] overflow-y-auto">
          <table className="w-full text-[11px]">
            <thead className="sticky top-0 bg-slate-100 border-b border-slate-200 text-slate-700 text-left">
              <tr>
                <th className="py-2 px-2.5">Time (IST)</th>
                <th className="py-2 px-2">Tenant / Co.</th>
                <th className="py-2 px-2">User</th>
                <th className="py-2 px-2">Action / Endpoint</th>
                <th className="py-2 px-2">Target Ref</th>
                <th className="py-2 px-2 text-center">Mode</th>
                <th className="py-2 px-2 text-center">HTTP / ms</th>
                <th className="py-2 px-2 text-right font-mono">Credits</th>
                <th className="py-2 px-2.5 text-right font-mono">Cost (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(data?.recentLogs?.length ?? 0) === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-slate-400">
                    No GST API calls recorded yet. Next live GSTIN Lookup, E-Way Bill, IRN, or GSTR call will appear here automatically.
                  </td>
                </tr>
              ) : (
                data!.recentLogs.map((l) => (
                  <tr key={l.id} className={l.isCacheHit ? "bg-emerald-50/30" : !l.ok && !l.isTestMode ? "bg-rose-50/40" : "hover:bg-slate-50"}>
                    <td className="py-1.5 px-2.5 font-mono text-[10px] text-slate-600 whitespace-nowrap">{fmtIstTime(l.createdAt)}</td>
                    <td className="py-1.5 px-2">
                      <div className="font-semibold text-slate-800 truncate max-w-[140px]">{l.tenantName}</div>
                      {l.entityCode && <div className="text-[9.5px] font-mono text-slate-400">{l.entityCode}</div>}
                    </td>
                    <td className="py-1.5 px-2 font-mono text-[10px] text-slate-700 truncate max-w-[130px]">{l.actorEmail || "—"}</td>
                    <td className="py-1.5 px-2">
                      <div className="font-semibold text-slate-900">{l.actionName}</div>
                      <div className="font-mono text-[9.5px] text-slate-400 truncate max-w-[200px]" title={l.apiPath}>
                        {l.httpMethod} {l.apiPath}
                      </div>
                      {l.errorMessage && <div className="text-[9.5px] text-rose-600 truncate max-w-[200px]">{l.errorMessage}</div>}
                    </td>
                    <td className="py-1.5 px-2 font-mono text-[10px] text-slate-700 whitespace-nowrap">{l.targetRef || "—"}</td>
                    <td className="py-1.5 px-2 text-center whitespace-nowrap">
                      {l.isCacheHit ? (
                        <span className="rounded bg-emerald-100 text-emerald-800 px-1.5 py-0.5 text-[9.5px] font-bold">CACHE</span>
                      ) : l.isTestMode ? (
                        <span className="rounded bg-slate-200 text-slate-700 px-1.5 py-0.5 text-[9.5px] font-bold">SANDBOX</span>
                      ) : (
                        <span className="rounded bg-indigo-100 text-indigo-800 px-1.5 py-0.5 text-[9.5px] font-bold">
                          LIVE{l.apiKeySource === "TENANT_CUSTOM" ? "*" : ""}
                        </span>
                      )}
                    </td>
                    <td className="py-1.5 px-2 text-center font-mono text-[10px] whitespace-nowrap">
                      <span className={l.ok ? "text-emerald-700 font-bold" : "text-rose-700 font-bold"}>{l.httpStatus || "—"}</span>
                      <span className="text-slate-400"> / {l.latencyMs}ms</span>
                    </td>
                    <td className="py-1.5 px-2 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                      {l.creditsUsed.toFixed(l.creditsUsed % 1 === 0 ? 0 : 2)}
                      {l.creditSource.startsWith("PROVIDER") && (
                        <span className="ml-0.5 text-[9px] text-emerald-600" title="Exact credit reported by gstinapi.in">✓</span>
                      )}
                    </td>
                    <td className={`py-1.5 px-2.5 text-right font-mono font-bold whitespace-nowrap ${l.costInr > 0 ? "text-amber-800" : "text-emerald-700"}`}>
                      ₹{fmtInr(l.costInr)}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </section>
  );
}
