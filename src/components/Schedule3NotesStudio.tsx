"use client";

import { useCallback, useEffect, useState } from "react";
import { CheckCircle2, Copy, Download, ExternalLink, FileText, Plus, Printer, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { csvSafeCell } from "@/lib/csv-safe";

interface NoteLine { label: string; amount: number; subGroup?: string; detail?: string }
interface NoteBlock {
  noteNo: number;
  title: string;
  category: string;
  standardRef: string;
  total: number | null;
  narrative?: string;
  lines: NoteLine[];
  ageing?: Array<{ bucket: string; amount: number; count: number }>;
  flags?: string[];
}
interface CustomHeading {
  id: string;
  fyLabel: string;
  sectionType: "EQUITY_LIAB" | "ASSETS" | "PNL_INCOME" | "PNL_EXPENSE";
  noteNo: number;
  headingName: string;
  displayOrder: number;
  mappedCount: number;
  totalAmount: number;
}
type StatementSide = "" | "ASSET" | "LIABILITY" | "EQUITY" | "PNL_INCOME" | "PNL_EXPENSE";
interface LedgerMapRow {
  accountId: string;
  accountName: string;
  entityCode?: string;
  glCode: string;
  erpGroup: string;
  erpSubGroup: string;
  primaryParent: string;
  secondaryParents: string;
  openingSignedDr: number;
  periodDr: number;
  periodCr: number;
  debitBalance: number;
  creditBalance: number;
  netBalanceDr: number;
  mappedHeadingId: string | null;
  mappedHeadingName: string | null;
  statementSide: StatementSide;
  noteRemark: string;
}
interface FinalBsRow { label: string; noteNo: number; sectionType: "EQUITY_LIAB" | "ASSETS"; amount: number; isCustom: boolean }
interface Sch3Payload {
  ok: boolean;
  fyLabel: string;
  framework: string;
  entityScope: { companyName: string; gstin: string; pan: string; periodFrom: string; periodTo: string };
  balanceSheetSummary: {
    equityAndLiabilities: number;
    assets: number;
    netProfit: number;
    openingBalanceDiffDrShortfall: number;
    openingBalanceDiffCrShortfall?: number;
    isMatched: boolean;
  };
  finalBalanceSheet: { equityAndLiabilitiesRows: FinalBsRow[]; assetsRows: FinalBsRow[] };
  notes: NoteBlock[];
  customHeadings: CustomHeading[];
  ledgerMappings: LedgerMapRow[];
  returnFilingReadiness: {
    gstApiEndpointsAvailable: string[];
    gstApiNotInProviderSpec: string[];
    incomeTaxEriCapabilities: string[];
    incomeTaxRequiresLicense: string[];
    draftChecklist: Array<{ id: string; form: string; status: string; detail: string }>;
  };
}

function fmt(n: number) {
  return Math.abs(Number(n || 0)).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function Schedule3NotesStudio({
  tenantId,
  entityId,
  fromDate,
  toDate,
  showOpenNewTab = false,
  onStatus,
}: {
  tenantId: string;
  entityId: string;
  fromDate: string;
  toDate: string;
  showOpenNewTab?: boolean;
  onStatus?: (msg: string) => void;
}) {
  const [defaultFyStartYr] = useState(() => {
    const d = new Date(Date.now() + 330 * 60_000);
    return d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
  });
  const [framework, setFramework] = useState<"AS" | "IND_AS">("AS");
  const [fyLabel, setFyLabel] = useState(`${defaultFyStartYr}-${String((defaultFyStartYr + 1) % 100).padStart(2, "0")}`);
  const [periodFrom, setPeriodFrom] = useState(fromDate || `${defaultFyStartYr}-04-01`);
  const [periodTo, setPeriodTo] = useState(toDate || `${defaultFyStartYr + 1}-03-31`);
  const [viewTab, setViewTab] = useState<"mapper" | "balance_sheet" | "pnl" | "notes" | "index" | "readiness">("mapper");
  const [data, setData] = useState<Sch3Payload | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const [newHeadingName, setNewHeadingName] = useState("");
  const [newSectionType, setNewSectionType] = useState<CustomHeading["sectionType"]>("ASSETS");
  const [newNoteNo, setNewNoteNo] = useState(15);
  const [ledgerSearch, setLedgerSearch] = useState("");
  const [mapPage, setMapPage] = useState(0);
  const MAP_PAGE = 50;

  const load = useCallback(async () => {
    if (!tenantId) return;
    setLoading(true);
    setErr(null);
    try {
      const qs = new URLSearchParams({
        tenantId,
        entityId: entityId || "ALL",
        from: periodFrom,
        to: periodTo,
        framework,
        fyLabel,
      });
      const res = await fetch(`/api/accounting/schedule3-notes?${qs.toString()}`, { cache: "no-store" });
      const json = (await res.json().catch(() => ({}))) as Sch3Payload & { error?: string };
      if (!res.ok) throw new Error(json.error || `HTTP ${res.status}`);
      setData(json);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to load Schedule III studio");
    } finally {
      setLoading(false);
    }
  }, [tenantId, entityId, periodFrom, periodTo, framework, fyLabel]);

  useEffect(() => {
    const t = setTimeout(() => {
      void load();
    }, 0);
    return () => clearTimeout(t);
  }, [load]);

  async function mutate(payload: Record<string, unknown>, okMsg: string): Promise<boolean> {
    try {
      const res = await fetch("/api/accounting/schedule3-notes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tenantId, entityId: entityId && entityId !== "ALL" ? entityId : null, fyLabel, ...payload }),
      });
      if (res.ok) {
        onStatus?.(okMsg);
        await load();
        return true;
      }
      const j = await res.json().catch(() => ({}));
      setErr(typeof j.error === "string" ? j.error : "Save failed");
      return false;
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Network error while saving");
      return false;
    }
  }

  const filteredLedgers = (data?.ledgerMappings ?? []).filter((r) => {
    const q = ledgerSearch.trim().toLowerCase();
    return !q || `${r.accountName} ${r.entityCode || ""} ${r.primaryParent} ${r.secondaryParents} ${r.erpSubGroup} ${r.mappedHeadingName || ""}`.toLowerCase().includes(q);
  });
  const totalMapPages = Math.max(1, Math.ceil(filteredLedgers.length / MAP_PAGE));
  const safeMapPage = Math.min(mapPage, totalMapPages - 1);
  const pagedLedgers = filteredLedgers.slice(safeMapPage * MAP_PAGE, (safeMapPage + 1) * MAP_PAGE);

  const openNewTabHref = `/finalization?tenantId=${encodeURIComponent(tenantId)}&entityId=${encodeURIComponent(entityId || "ALL")}&from=${encodeURIComponent(periodFrom)}&to=${encodeURIComponent(periodTo)}`;

  return (
    <div className="bg-white border border-slate-200 rounded-xl shadow-sm p-4 space-y-4 text-xs text-slate-900">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <FileText className="h-4 w-4 text-[#4c3cce]" />
            Balance Sheet Finalization, Parent-Flow Trial Balance Mapper &amp; Notes (FY {fyLabel})
          </h3>
          <p className="text-[11px] text-slate-500">
            Reporting-view ONLY — GL master heads stay 100% untouched. Map any ledger by Primary/Secondary Parent → Notes Group → Asset / Liability / P&amp;L.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 print:hidden">
          {showOpenNewTab && (
            <a
              href={openNewTabHref}
              target="_blank"
              rel="noreferrer"
              className="rounded-lg border border-indigo-300 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1 font-semibold text-[#4c3cce] inline-flex items-center gap-1"
            >
              Open Full Studio <ExternalLink className="h-3 w-3" />
            </a>
          )}
          <select value={fyLabel} onChange={(e) => setFyLabel(e.target.value)} className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-1 font-mono font-semibold">
            {["2024-25", "2025-26", "2026-27", "2027-28"].map((fy) => (
              <option key={fy} value={fy}>FY {fy}</option>
            ))}
          </select>
          <input type="date" value={periodFrom} onChange={(e) => setPeriodFrom(e.target.value)} className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-1 font-mono text-[11px]" />
          <input type="date" value={periodTo} onChange={(e) => setPeriodTo(e.target.value)} className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-1 font-mono text-[11px]" />
          <select value={framework} onChange={(e) => setFramework(e.target.value as "AS" | "IND_AS")} className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-1 font-semibold">
            <option value="AS">Div I (AS)</option>
            <option value="IND_AS">Div II (Ind AS)</option>
          </select>
          <button type="button" onClick={() => void load()} className="rounded-lg border border-slate-300 bg-white px-2 py-1 inline-flex items-center gap-1">
            <RefreshCw className={`h-3 w-3 ${loading ? "animate-spin" : ""}`} /> Refresh
          </button>
          <button type="button" onClick={() => window.print()} className="rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 font-semibold text-emerald-800 inline-flex items-center gap-1">
            <Printer className="h-3 w-3" /> PDF
          </button>
          <button
            type="button"
            disabled={!data}
            onClick={() => {
              if (!data) return;
              const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
              const url = URL.createObjectURL(blob);
              const a = document.createElement("a");
              a.href = url;
              a.download = `Finalization_SchIII_${fyLabel}.json`;
              document.body.appendChild(a);
              a.click();
              a.remove();
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            }}
            className="rounded-lg bg-[#4c3cce] px-2.5 py-1 font-semibold text-white inline-flex items-center gap-1 disabled:opacity-50"
          >
            <Download className="h-3 w-3" /> JSON
          </button>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5 print:hidden">
        {[
          { id: "mapper", label: `Trial Balance Mapper (${data?.ledgerMappings.length ?? 0} ledgers)` },
          { id: "balance_sheet", label: "Final Balance Sheet (Mapped)" },
          { id: "pnl", label: "Profit & Loss Summary" },
          { id: "index", label: `Notes Index (${data?.notes.length ?? 0})` },
          { id: "notes", label: `Notes to Accounts (${data?.notes.length ?? 0})` },
          { id: "readiness", label: "Return Filing API Readiness (GST + ERI)" },
        ].map((b) => (
          <button
            key={b.id}
            type="button"
            onClick={() => setViewTab(b.id as typeof viewTab)}
            className={`rounded-lg border px-3 py-1.5 font-semibold ${viewTab === b.id ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-slate-50 text-slate-700 border-slate-200"}`}
          >
            {b.label}
          </button>
        ))}
      </div>

      {err && <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800">{err}</div>}

      {data && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 min-w-0">
            <div className="text-[10px] font-bold uppercase text-slate-600">Equity &amp; Liabilities</div>
            <div className="font-mono font-extrabold text-sm text-slate-900 mt-0.5 tabular-nums">₹{fmt(data.balanceSheetSummary.equityAndLiabilities)}</div>
          </div>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 min-w-0">
            <div className="text-[10px] font-bold uppercase text-slate-600">Total Assets</div>
            <div className="font-mono font-extrabold text-sm text-slate-900 mt-0.5 tabular-nums">₹{fmt(data.balanceSheetSummary.assets)}</div>
          </div>
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3 min-w-0">
            <div className="text-[10px] font-bold uppercase text-emerald-800">Net Profit / (Loss)</div>
            <div className="font-mono font-extrabold text-sm text-emerald-900 mt-0.5 tabular-nums">{data.balanceSheetSummary.netProfit < 0 ? "-" : ""}₹{fmt(data.balanceSheetSummary.netProfit)}</div>
          </div>
          <div className={`rounded-lg border p-3 min-w-0 ${data.balanceSheetSummary.isMatched ? "border-emerald-300 bg-emerald-50" : "border-amber-300 bg-amber-50"}`}>
            <div className="text-[10px] font-bold uppercase text-slate-700">Opening Balance Diff</div>
            <div className={`font-mono font-extrabold text-sm mt-0.5 tabular-nums ${data.balanceSheetSummary.isMatched ? "text-emerald-900" : "text-amber-950"}`}>
              {data.balanceSheetSummary.isMatched
                ? "Matched ✓"
                : data.balanceSheetSummary.openingBalanceDiffDrShortfall > 0
                  ? `Dr Short ₹${fmt(data.balanceSheetSummary.openingBalanceDiffDrShortfall)}`
                  : (data.balanceSheetSummary.openingBalanceDiffCrShortfall ?? 0) > 0
                    ? `Cr Short ₹${fmt(data.balanceSheetSummary.openingBalanceDiffCrShortfall ?? 0)}`
                    : `Diff ₹${fmt(Math.abs(data.balanceSheetSummary.equityAndLiabilities - data.balanceSheetSummary.assets))}`}
            </div>
          </div>
        </div>
      )}

      {/* TAB 1: TRIAL BALANCE PARENT-FLOW MAPPER */}
      {data && viewTab === "mapper" && (
        <div className="space-y-4">
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/50 p-3 flex flex-wrap items-end gap-2">
            <label className="space-y-1 flex-1 min-w-[200px]">
              <span className="font-bold text-slate-700">Create Custom Notes of Account Heading (FY {fyLabel})</span>
              <input
                value={newHeadingName}
                onChange={(e) => setNewHeadingName(e.target.value)}
                placeholder="e.g. Advances to Suppliers / Security Deposits"
                className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
              />
            </label>
            <label className="space-y-1">
              <span className="font-bold text-slate-700">Statement Side</span>
              <select value={newSectionType} onChange={(e) => setNewSectionType(e.target.value as CustomHeading["sectionType"])} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5">
                <option value="ASSETS">Assets / Advances</option>
                <option value="EQUITY_LIAB">Equity &amp; Liabilities</option>
                <option value="PNL_INCOME">P&amp;L Income</option>
                <option value="PNL_EXPENSE">P&amp;L Expense</option>
              </select>
            </label>
            <label className="space-y-1">
              <span className="font-bold text-slate-700">Note #</span>
              <input type="number" min={1} value={newNoteNo} onChange={(e) => setNewNoteNo(Math.max(1, Number(e.target.value) || 15))} className="w-16 rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono" />
            </label>
            <button
              type="button"
              disabled={!newHeadingName.trim()}
              onClick={() => {
                const name = newHeadingName.trim();
                void mutate(
                  { action: "create_heading", sectionType: newSectionType, noteNo: newNoteNo, headingName: name },
                  `Added custom heading "${name}" for FY ${fyLabel}.`
                ).then((ok) => {
                  if (ok) setNewHeadingName("");
                });
              }}
              className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" /> Add Heading
            </button>
            <button
              type="button"
              onClick={() => {
                const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
                const fallbackFy = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
                const startY = Number(fyLabel.slice(0, 4)) || fallbackFy;
                const prevFy = `${startY - 1}-${String(startY).slice(-2)}`;
                void mutate({ action: "clone_from_prev_fy", sourceFy: prevFy, targetFy: fyLabel }, `Cloned FY ${prevFy} headings & mappings into FY ${fyLabel}.`);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700"
            >
              <Copy className="h-3.5 w-3.5" /> Copy Prev FY
            </button>
          </div>

          {data.customHeadings.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              {data.customHeadings.map((ch) => (
                <div key={ch.id} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 flex items-start justify-between gap-2">
                  <div>
                    <div className="font-bold text-slate-900">Note {ch.noteNo}: {ch.headingName}</div>
                    <div className="text-[10px] text-slate-500">{ch.sectionType} • {ch.mappedCount} ledgers</div>
                    <div className="font-mono font-bold text-[#4c3cce] mt-0.5">{ch.totalAmount < 0 ? "(-)" : ""}₹{fmt(ch.totalAmount)}</div>
                  </div>
                  <button
                    type="button"
                    aria-label={`Delete custom heading ${ch.headingName}`}
                    onClick={() => {
                      if (typeof window !== "undefined" && !window.confirm(`Delete custom heading "Note ${ch.noteNo}: ${ch.headingName}"?`)) return;
                      void mutate({ action: "delete_heading", headingId: ch.id }, "Deleted custom heading.");
                    }}
                    className="text-rose-600 hover:bg-rose-50 rounded p-1"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
            <input
              value={ledgerSearch}
              onChange={(e) => { setLedgerSearch(e.target.value); setMapPage(0); }}
              placeholder="Search ledger, Primary Parent, Secondary Parent..."
              className="w-full sm:w-80 rounded-lg border border-slate-300 bg-white px-3 py-1.5"
            />
            <div className="flex items-center gap-2">
              <span className="text-slate-600 font-semibold">Page {safeMapPage + 1}/{totalMapPages} ({filteredLedgers.length} ledgers)</span>
              <button type="button" disabled={safeMapPage <= 0} onClick={() => setMapPage((p) => Math.max(0, p - 1))} className="rounded border border-slate-300 bg-white px-2 py-0.5 disabled:opacity-40">← Prev</button>
              <button type="button" disabled={safeMapPage >= totalMapPages - 1} onClick={() => setMapPage((p) => Math.min(totalMapPages - 1, p + 1))} className="rounded border border-slate-300 bg-white px-2 py-0.5 disabled:opacity-40">Next →</button>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 max-h-[540px] overflow-y-auto">
            <table className="w-full text-[11px]">
              <thead className="bg-slate-100 border-b text-slate-700 sticky top-0 z-10">
                <tr>
                  <th className="py-2 px-2.5 text-left">Ledger Name</th>
                  <th className="py-2 px-2 text-left">Primary Parent</th>
                  <th className="py-2 px-2 text-left">Secondary Parent(s)</th>
                  <th className="py-2 px-2 text-right">Debit Bal ₹</th>
                  <th className="py-2 px-2 text-right">Credit Bal ₹</th>
                  <th className="py-2 px-2 text-right">Period Txn Dr/Cr</th>
                  <th className="py-2 px-2 text-left">Notes of Account Group</th>
                  <th className="py-2 px-2 text-left">Statement Side</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedLedgers.map((row) => (
                  <tr key={row.accountId} className={row.mappedHeadingId || row.statementSide ? "bg-indigo-50/40" : "hover:bg-slate-50"}>
                    <td className="py-1.5 px-2.5 font-semibold text-slate-900">
                      <span className="inline-flex flex-wrap items-center gap-1.5">
                        <span>{row.accountName}</span>
                        {data.entityScope.gstin === "CONSOLIDATED" && row.entityCode && (
                          <span className="rounded bg-slate-100 border border-slate-200 px-1 py-0.5 font-mono text-[9px] font-bold text-slate-600">
                            {row.entityCode}
                          </span>
                        )}
                      </span>
                    </td>
                    <td className="py-1.5 px-2 text-slate-700 font-medium">{row.primaryParent}</td>
                    <td className="py-1.5 px-2 text-slate-500 text-[10px]">{row.secondaryParents || "—"}</td>
                    <td className="py-1.5 px-2 text-right font-mono">{row.debitBalance > 0 ? fmt(row.debitBalance) : "—"}</td>
                    <td className="py-1.5 px-2 text-right font-mono">{row.creditBalance > 0 ? fmt(row.creditBalance) : "—"}</td>
                    <td className="py-1.5 px-2 text-right font-mono text-[10px] whitespace-nowrap">
                      <span className="text-sky-700">{row.periodDr > 0 ? `Dr ${fmt(row.periodDr)}` : "—"}</span>
                      <span className="text-slate-300 mx-1">/</span>
                      <span className="text-emerald-700">{row.periodCr > 0 ? `Cr ${fmt(row.periodCr)}` : "—"}</span>
                    </td>
                    <td className="py-1.5 px-2">
                      <select
                        value={row.mappedHeadingId || ""}
                        onChange={(e) => {
                          const hid = e.target.value;
                          void mutate(
                            { action: "map_ledger", accountId: row.accountId, headingId: hid || null, statementSide: row.statementSide },
                            `Updated Notes group for ${row.accountName} (FY ${fyLabel} view only).`
                          );
                        }}
                        className="rounded border border-slate-300 bg-white px-1.5 py-1 text-[10px] max-w-[170px]"
                      >
                        <option value="">ERP Default</option>
                        {data.customHeadings.map((ch) => (
                          <option key={ch.id} value={ch.id}>Note {ch.noteNo}: {ch.headingName}</option>
                        ))}
                      </select>
                    </td>
                    <td className="py-1.5 px-2">
                      <select
                        value={row.statementSide}
                        onChange={(e) => {
                          const side = e.target.value as StatementSide;
                          void mutate(
                            { action: "map_ledger", accountId: row.accountId, headingId: row.mappedHeadingId, statementSide: side },
                            `Mapped ${row.accountName} → ${side || "ERP Default"} (GL master untouched).`
                          );
                        }}
                        className="rounded border border-slate-300 bg-white px-1.5 py-1 text-[10px]"
                      >
                        <option value="">Default ({row.erpGroup})</option>
                        <option value="ASSET">Asset Side</option>
                        <option value="LIABILITY">Liability Side</option>
                        <option value="EQUITY">Equity / Capital</option>
                        <option value="PNL_INCOME">P&amp;L Income</option>
                        <option value="PNL_EXPENSE">P&amp;L Expense</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 2: FINAL MAPPED BALANCE SHEET */}
      {data && viewTab === "balance_sheet" && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="rounded-xl border border-slate-200 overflow-hidden">
            <div className="bg-[#1c1f2e] text-white px-3 py-2 font-bold">I. Equity &amp; Liabilities (FY {fyLabel})</div>
            <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <tbody className="divide-y divide-slate-100">
                {data.finalBalanceSheet.equityAndLiabilitiesRows.map((r, i) => (
                  <tr key={i} className={r.isCustom ? "bg-indigo-50/40" : ""}>
                    <td className="py-2 px-3 font-semibold">{r.label} {r.isCustom && <span className="ml-1 rounded bg-indigo-100 px-1 text-[9px] text-[#4c3cce]">Custom</span>}</td>
                    <td className="py-2 px-2 text-center font-mono text-slate-500">Note {r.noteNo}</td>
                    <td className="py-2 px-3 text-right font-mono font-bold">{r.amount < 0 ? "(-)" : ""}₹{fmt(r.amount)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot className="bg-slate-900 text-white font-mono font-bold">
                <tr>
                  <td colSpan={2} className="py-2 px-3 font-sans">TOTAL EQUITY &amp; LIABILITIES</td>
                  <td className="py-2 px-3 text-right">₹{fmt(data.balanceSheetSummary.equityAndLiabilities)}</td>
                </tr>
              </tfoot>
            </table>
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 overflow-hidden">
            <div className="bg-[#1c1f2e] text-white px-3 py-2 font-bold">II. Assets (FY {fyLabel})</div>
            <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <tbody className="divide-y divide-slate-100">
                {data.finalBalanceSheet.assetsRows.map((r, i) => (
                  <tr key={i} className={r.isCustom ? "bg-indigo-50/40" : ""}>
                    <td className="py-2 px-3 font-semibold">{r.label} {r.isCustom && <span className="ml-1 rounded bg-indigo-100 px-1 text-[9px] text-[#4c3cce]">Custom</span>}</td>
                    <td className="py-2 px-2 text-center font-mono text-slate-500">Note {r.noteNo}</td>
                    <td className="py-2 px-3 text-right font-mono font-bold">{r.amount < 0 ? "(-)" : ""}₹{fmt(r.amount)}</td>
                  </tr>
                ))}
                {!data.balanceSheetSummary.isMatched && data.balanceSheetSummary.openingBalanceDiffDrShortfall > 0 && (
                  <tr className="bg-amber-50 text-amber-900">
                    <td className="py-2 px-3 font-bold">Difference in Opening Balances (Dr)</td>
                    <td className="py-2 px-2 text-center font-mono">Note 14</td>
                    <td className="py-2 px-3 text-right font-mono font-bold">₹{fmt(data.balanceSheetSummary.openingBalanceDiffDrShortfall)}</td>
                  </tr>
                )}
              </tbody>
              <tfoot className="bg-slate-900 text-white font-mono font-bold">
                <tr>
                  <td colSpan={2} className="py-2 px-3 font-sans">TOTAL ASSETS</td>
                  <td className="py-2 px-3 text-right">₹{fmt(data.balanceSheetSummary.assets + data.balanceSheetSummary.openingBalanceDiffDrShortfall)}</td>
                </tr>
              </tfoot>
            </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB: PROFIT & LOSS STATEMENT (MAPPED + DEFAULT P&L LEDGERS) */}
      {data && viewTab === "pnl" && (() => {
        const incRows = data.ledgerMappings.filter(
          (r) => r.statementSide === "PNL_INCOME" || (!r.statementSide && r.erpGroup === "REVENUE")
        );
        const expRows = data.ledgerMappings.filter(
          (r) => r.statementSide === "PNL_EXPENSE" || (!r.statementSide && r.erpGroup === "EXPENSE")
        );
        // Signed balances preserve contra-revenue (Sales Returns/CN) and contra-expense (Purchase Returns/Rebates)
        const totalInc = incRows.reduce((s, r) => s + (r.creditBalance - r.debitBalance), 0);
        const totalExp = expRows.reduce((s, r) => s + (r.debitBalance - r.creditBalance), 0);
        const netDiff = totalInc - totalExp;
        return (
          <div className="space-y-3">
            <div className="flex items-center justify-end print:hidden">
              <button
                type="button"
                onClick={() => {
                  const hdr = ["Side", "Ledger Name", "Primary Parent", "Amount (INR)"].map(csvSafeCell).join(",");
                  const incCsv = incRows.map((r) => ["INCOME", r.accountName, r.primaryParent, (r.creditBalance - r.debitBalance).toFixed(2)].map(csvSafeCell).join(","));
                  const expCsv = expRows.map((r) => ["EXPENSE", r.accountName, r.primaryParent, (r.debitBalance - r.creditBalance).toFixed(2)].map(csvSafeCell).join(","));
                  const foot = ["NET_SURPLUS", `Net Surplus / (Deficit) FY ${fyLabel}`, "", netDiff.toFixed(2)].map(csvSafeCell).join(",");
                  const blob = new Blob([[hdr, ...incCsv, ...expCsv, foot].join("\n")], { type: "text/csv;charset=utf-8" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = `Profit_Loss_Summary_FY_${fyLabel}.csv`;
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  setTimeout(() => URL.revokeObjectURL(url), 1000);
                  onStatus?.(`Exported P&L Summary CSV (FY ${fyLabel}) ✓`);
                }}
                className="rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700"
              >
                Export P&amp;L CSV ↓
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-3">
                <div className="text-[10px] font-bold uppercase text-emerald-700">Total P&amp;L Income (Period)</div>
                <div className="font-mono font-extrabold text-sm text-emerald-900 mt-0.5 tabular-nums">₹{fmt(totalInc)}</div>
              </div>
              <div className="rounded-lg border border-rose-200 bg-rose-50 p-3">
                <div className="text-[10px] font-bold uppercase text-rose-700">Total P&amp;L Expenses (Period)</div>
                <div className="font-mono font-extrabold text-sm text-rose-900 mt-0.5 tabular-nums">₹{fmt(totalExp)}</div>
              </div>
              <div className="rounded-lg border border-indigo-200 bg-indigo-50 p-3">
                <div className="text-[10px] font-bold uppercase text-[#4c3cce]">Net Surplus / (Deficit)</div>
                <div className="font-mono font-extrabold text-sm text-[#4c3cce] mt-0.5 tabular-nums">{netDiff < 0 ? "(-)" : ""}₹{fmt(netDiff)}</div>
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <div className="bg-emerald-900 text-white px-3 py-2 font-bold">Income Ledgers ({incRows.length})</div>
                <div className="max-h-96 overflow-y-auto divide-y divide-slate-100 text-[11px]">
                  {incRows.length === 0 ? <div className="p-4 text-slate-400">No income ledgers found.</div> : incRows.map((r) => (
                    <div key={r.accountId} className="px-3 py-1.5 flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-slate-800">{r.accountName}</span>
                      <span className="font-mono font-semibold text-emerald-800 shrink-0">₹{fmt(r.creditBalance - r.debitBalance)}</span>
                    </div>
                  ))}
                </div>
              </div>
              <div className="rounded-xl border border-slate-200 overflow-hidden">
                <div className="bg-rose-900 text-white px-3 py-2 font-bold">Expense Ledgers ({expRows.length})</div>
                <div className="max-h-96 overflow-y-auto divide-y divide-slate-100 text-[11px]">
                  {expRows.length === 0 ? <div className="p-4 text-slate-400">No expense ledgers found.</div> : expRows.map((r) => (
                    <div key={r.accountId} className="px-3 py-1.5 flex items-center justify-between gap-2">
                      <span className="truncate font-medium text-slate-800">{r.accountName}</span>
                      <span className="font-mono font-semibold text-rose-800 shrink-0">₹{fmt(r.debitBalance - r.creditBalance)}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* TAB: NOTES INDEX / TABLE OF CONTENTS */}
      {data && viewTab === "index" && (
        <div className="rounded-xl border border-slate-200 overflow-hidden">
          <div className="bg-[#1c1f2e] text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2">
            <span className="font-bold">Financial Statements &amp; Notes to Accounts — Index (FY {fyLabel})</span>
            <div className="flex items-center gap-2">
              <span className="text-[10px] font-mono text-indigo-200">{framework === "IND_AS" ? "Schedule III Div II (Ind AS)" : "Schedule III Div I (AS)"}</span>
              <button
                type="button"
                onClick={() => {
                  const hdr = ["Note #", "Title", "Category", "AS / Ind AS Ref", "Amount (INR)"].map(csvSafeCell).join(",");
                  const rows = data.notes.map((n) =>
                    [`Note ${n.noteNo}`, n.title, n.category, n.standardRef, n.total !== null ? n.total.toFixed(2) : "Policy"].map(csvSafeCell).join(",")
                  );
                  const blob = new Blob([[hdr, ...rows].join("\n")], { type: "text/csv;charset=utf-8" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = `Notes_Index_FY_${fyLabel}.csv`;
                  document.body.appendChild(a);
                  a.click();
                  a.remove();
                  setTimeout(() => URL.revokeObjectURL(url), 1000);
                  onStatus?.(`Exported Notes Index CSV (FY ${fyLabel}) ✓`);
                }}
                className="rounded border border-white/25 bg-white/10 hover:bg-white/20 px-2 py-0.5 text-[10px] font-semibold print:hidden"
              >
                Export CSV ↓
              </button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 text-[10px] uppercase">
                <tr>
                  <th className="py-2 px-3 text-left">Note #</th>
                  <th className="py-2 px-3 text-left">Schedule / Disclosure Title</th>
                  <th className="py-2 px-3 text-left">Category</th>
                  <th className="py-2 px-3 text-left">AS / Ind AS Ref</th>
                  <th className="py-2 px-3 text-right">Amount (₹)</th>
                  <th className="py-2 px-3 text-right print:hidden">Jump</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.notes.map((n) => (
                  <tr key={`idx-${n.noteNo}-${n.title}`} className="hover:bg-indigo-50/40">
                    <td className="py-2 px-3 font-mono font-bold text-[#4c3cce]">Note {n.noteNo}</td>
                    <td className="py-2 px-3 font-semibold text-slate-900">{n.title}</td>
                    <td className="py-2 px-3 text-slate-600">{n.category}</td>
                    <td className="py-2 px-3 font-mono text-[10px] text-slate-500">{n.standardRef}</td>
                    <td className="py-2 px-3 text-right font-mono font-bold">{n.total !== null ? `${n.total < 0 ? "(-)" : ""}₹${fmt(n.total)}` : "Policy"}</td>
                    <td className="py-2 px-3 text-right print:hidden">
                      <button
                        type="button"
                        onClick={() => {
                          setViewTab("notes");
                          setTimeout(() => document.getElementById(`sch3-note-${n.noteNo}`)?.scrollIntoView({ behavior: "smooth", block: "start" }), 60);
                        }}
                        className="rounded border border-indigo-300 bg-indigo-50 px-2 py-0.5 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                      >
                        Open →
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* TAB 3: NOTES TO ACCOUNTS (1–14+) */}
      {data && viewTab === "notes" && (
        <div className="space-y-2.5">
          {data.notes.map((n) => (
            <div id={`sch3-note-${n.noteNo}`} key={`${n.noteNo}-${n.title}`} className="rounded-xl border border-slate-200 overflow-hidden">
              <div className="bg-slate-100 px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                <div className="font-bold text-slate-900">
                  Note {n.noteNo}: {n.title}{" "}
                  <span className="ml-1 rounded bg-white border border-slate-200 px-1.5 py-0.5 text-[10px] font-mono text-slate-600">{n.standardRef}</span>
                </div>
                {n.total !== null && (
                  <div className="font-mono font-extrabold text-slate-900">{n.total < 0 ? "(-)" : ""}₹{fmt(n.total)}</div>
                )}
              </div>
              <div className="p-3 space-y-1.5">
                {n.narrative && <p className="text-[11px] text-slate-600">{n.narrative}</p>}
                {n.flags && n.flags.length > 0 && (
                  <div className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[10px] text-amber-900 space-y-0.5">
                    {n.flags.map((f, i) => <div key={i}>• {f}</div>)}
                  </div>
                )}
                {n.lines.length > 0 && (
                  <div className="divide-y divide-slate-100 font-mono text-[11px]">
                    {n.lines.map((l, i) => (
                      <div key={i} className="py-1 flex flex-wrap items-center justify-between gap-2">
                        <span className="font-sans text-slate-800">
                          {l.label}
                          {l.subGroup && <span className="ml-1.5 text-[10px] text-slate-400">({l.subGroup})</span>}
                          {l.detail && <div className="text-[10px] text-slate-500">{l.detail}</div>}
                        </span>
                        <span className={l.amount < 0 ? "text-rose-700 font-semibold" : "font-semibold"}>
                          {l.amount === 0 && l.detail ? "Policy" : `${l.amount < 0 ? "(-)" : ""}₹${fmt(l.amount)}`}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
                {n.ageing && n.ageing.length > 0 && (
                  <div className="pt-2 flex flex-wrap gap-2 text-[10px] font-mono">
                    {n.ageing.map((ag) => (
                      <span key={ag.bucket} className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 text-indigo-900">
                        {ag.bucket}: {ag.count} bills • ₹{fmt(ag.amount)}
                      </span>
                    ))}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* TAB 4: OFFICIAL RETURN FILING API READINESS */}
      {data && viewTab === "readiness" && (
        <div className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/50 p-3 space-y-1.5">
              <div className="font-bold text-emerald-900 flex items-center gap-1.5">
                <ShieldCheck className="h-4 w-4" /> gstinapi.in v1.2.0 Official Endpoints Wired (70-Endpoint Spec)
              </div>
              {data.returnFilingReadiness.gstApiEndpointsAvailable.map((s) => (
                <div key={s} className="text-[11px] text-emerald-950">✓ {s}</div>
              ))}
            </div>
            <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3 space-y-1.5">
              <div className="font-bold text-amber-900">Not in gstinapi.in v1.2.0 / Requires Direct License</div>
              {data.returnFilingReadiness.gstApiNotInProviderSpec.map((s) => (
                <div key={s} className="text-[11px] text-amber-950">• {s}</div>
              ))}
              <div className="pt-2 border-t border-amber-200 font-bold text-slate-900">Income Tax / ERI Portal</div>
              {data.returnFilingReadiness.incomeTaxRequiresLicense.map((s) => (
                <div key={s} className="text-[11px] text-slate-800">• {s}</div>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {data.returnFilingReadiness.draftChecklist.map((c) => (
              <div key={c.id} className="rounded-lg border border-slate-200 p-2.5 flex items-start gap-2">
                <CheckCircle2 className={`h-4 w-4 shrink-0 mt-0.5 ${c.status === "READY" ? "text-emerald-600" : c.status === "NEEDS_REVIEW" ? "text-amber-600" : "text-slate-400"}`} />
                <div>
                  <div className="font-bold text-slate-900">{c.form} <span className="text-[9px] font-mono px-1 rounded bg-slate-100">{c.status}</span></div>
                  <div className="text-[10px] text-slate-600">{c.detail}</div>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
