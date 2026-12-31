"use client";

import { useCallback, useEffect, useState } from "react";
import { csvSafeCell } from "@/lib/csv-safe";
import { formatDateDdMmYy } from "@/lib/date-format";
import {
  AlertTriangle,
  Building2,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Filter,
  GitMerge,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from "lucide-react";
import type {
  ConsolidatedPanPartyRow,
  PanGstinBreakdownSlice,
  PanPartyStatementEntry,
  PanSubsidiarySlice,
  SameGstinMatchPreview,
} from "@/lib/pan-party-consolidation";
import type { FifoDischargeSummary } from "@/lib/fifo-payment-discharge";

function fmtInr(n: number): string {
  return Math.abs(n).toLocaleString("en-IN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function PanPartyConsolidationPanel({
  tenantId,
  selectedEntityId,
}: {
  tenantId: string;
  selectedEntityId?: string;
}) {
  const [search, setSearch] = useState("");
  const [onlyMulti, setOnlyMulti] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<{
    totalPartiesConsolidated: number;
    panMatchedGroups: number;
    multiSubsidiaryPartiesCount: number;
    totalGroupReceivable: number;
    totalGroupPayable: number;
    rows: ConsolidatedPanPartyRow[];
  } | null>(null);

  const [statementModal, setStatementModal] = useState<{
    groupKey: string;
    pan: string;
    canonicalName: string;
    gstins: string[];
    gstinBreakdown?: PanGstinBreakdownSlice[];
    subsidiaries: PanSubsidiarySlice[];
    openingBalance: number;
    closingBalance: number;
    fifoDischarge?: FifoDischargeSummary;
    entries: PanPartyStatementEntry[];
  } | null>(null);
  const [stmtGstinFilter, setStmtGstinFilter] = useState<string>("ALL");
  const [statementLoading, setStatementLoading] = useState(false);
  const [standardizeTarget, setStandardizeTarget] = useState<ConsolidatedPanPartyRow | null>(null);
  const [gstinModalOpen, setGstinModalOpen] = useState(false);
  const [gstinPreviewLoading, setGstinPreviewLoading] = useState(false);
  const [gstinPreview, setGstinPreview] = useState<SameGstinMatchPreview | null>(null);
  const [selectedGstins, setSelectedGstins] = useState<Record<string, boolean>>({});
  const [gstinOverrides, setGstinOverrides] = useState<Record<string, string>>({});
  const [gstinApplyBusy, setGstinApplyBusy] = useState(false);

  useEffect(() => {
    if (!standardizeTarget && !statementModal && !gstinModalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (standardizeTarget) setStandardizeTarget(null);
        else if (gstinModalOpen) setGstinModalOpen(false);
        else setStatementModal(null);
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [standardizeTarget, statementModal, gstinModalOpen]);
  const [selectedCanonicalName, setSelectedCanonicalName] = useState("");
  const [standardizeBusy, setStandardizeBusy] = useState(false);
  const [standardizeNotice, setStandardizeNotice] = useState<string | null>(null);

  async function openSameGstinMatcher() {
    if (!tenantId) return;
    setGstinModalOpen(true);
    setGstinPreviewLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        tenantId,
        mode: "gstin_match_preview",
      });
      const res = await fetch(`/api/accounting/pan-ledger?${qs.toString()}`, {
        cache: "no-store",
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Failed to scan same-GSTIN duplicates");
      setGstinPreview({
        totalGstinsScanned: Number(json.totalGstinsScanned || 0),
        safeClusters: Array.isArray(json.safeClusters) ? json.safeClusters : [],
        collisionClusters: Array.isArray(json.collisionClusters) ? json.collisionClusters : [],
        alreadyUniformCount: Number(json.alreadyUniformCount || 0),
      });
      const initialSel: Record<string, boolean> = {};
      const initialOvr: Record<string, string> = {};
      for (const c of (json.safeClusters ?? []) as SameGstinMatchPreview["safeClusters"]) {
        initialSel[c.gstin] = true;
        initialOvr[c.gstin] = c.suggestedCanonicalName;
      }
      setSelectedGstins(initialSel);
      setGstinOverrides(initialOvr);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load same-GSTIN preview");
      setGstinModalOpen(false);
    } finally {
      setGstinPreviewLoading(false);
    }
  }

  async function applySelectedSameGstinMatches() {
    const gstins = Object.entries(selectedGstins)
      .filter(([, checked]) => checked)
      .map(([g]) => g);
    if (gstins.length === 0) return;
    setGstinApplyBusy(true);
    setError(null);
    setStandardizeNotice(null);
    try {
      const res = await fetch("/api/accounting/pan-ledger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "match_same_gstin_names",
          tenantId,
          gstins,
          overrides: gstinOverrides,
          apply: true,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Same-GSTIN standardization failed");
      const t = json.totals ?? {};
      const skippedCount = Array.isArray(json.skippedCollisions) ? json.skippedCollisions.length : 0;
      setStandardizeNotice(
        `Matched ${t.gstinsApplied || 0} safe GSTIN cluster(s) across subsidiaries (${t.updatedPartyProfiles || 0} parties, ${t.updatedVouchers || 0} vouchers, ${t.updatedChartOfAccounts || 0} ledgers, ${t.updatedBillAllocations || 0} bills updated${skippedCount ? `; ${skippedCount} collision(s) protected` : ""}).`
      );
      setGstinModalOpen(false);
      await loadPanSummary();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to apply same-GSTIN matches");
    } finally {
      setGstinApplyBusy(false);
    }
  }

  async function handleStandardizeSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!standardizeTarget || !selectedCanonicalName.trim()) return;
    setStandardizeBusy(true);
    setError(null);
    setStandardizeNotice(null);
    try {
      const res = await fetch("/api/accounting/pan-ledger", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "standardize_name",
          tenantId,
          pan: standardizeTarget.pan,
          groupKey: standardizeTarget.groupKey,
          canonicalName: selectedCanonicalName.trim(),
          aliasNames: standardizeTarget.ledgerAliases,
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "Name standardization failed");
      setStandardizeNotice(
        `Standardized to "${json.canonicalName}" across subsidiaries (${json.updatedPartyProfiles} parties, ${json.updatedVouchers} vouchers, ${json.updatedChartOfAccounts} ledgers, ${json.updatedBillAllocations} bills updated).`
      );
      setStandardizeTarget(null);
      await loadPanSummary();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to standardize party name");
    } finally {
      setStandardizeBusy(false);
    }
  }

  const loadPanSummary = useCallback(async (signal?: AbortSignal) => {
    if (!tenantId) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({
        tenantId,
        onlyMultiSubsidiary: String(onlyMulti),
        limit: "5000",
      });
      if (search.trim()) qs.set("search", search.trim());
      if (selectedEntityId && selectedEntityId !== "ALL") qs.set("entityId", selectedEntityId);

      const res = await fetch(`/api/accounting/pan-ledger?${qs.toString()}`, {
        cache: "no-store",
        signal,
      });
      const json = await res.json().catch(() => ({}));
      if (signal?.aborted) return;
      if (!res.ok) throw new Error(json.error || "Failed to load PAN consolidated ledgers");
      setSummary(json);
    } catch (err) {
      if (signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
      setError(err instanceof Error ? err.message : "Failed to load PAN ledger data");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [tenantId, search, onlyMulti, selectedEntityId]);

  useEffect(() => {
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      void loadPanSummary(ctrl.signal);
    }, 180);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [loadPanSummary]);

  async function openCombinedStatement(row: ConsolidatedPanPartyRow) {
    setStatementLoading(true);
    try {
      const qs = new URLSearchParams({
        tenantId,
        mode: "statement",
        groupKey: row.groupKey,
      });
      if (row.pan) qs.set("pan", row.pan);
      const res = await fetch(`/api/accounting/pan-ledger?${qs.toString()}`, {
        cache: "no-store",
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok && json.statement) {
        setStmtGstinFilter("ALL");
        setStatementModal(json.statement);
      } else {
        setError(json.error || "Failed to load combined PAN party statement.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load combined PAN party statement.");
    } finally {
      setStatementLoading(false);
    }
  }

  function downloadStatementCsv() {
    if (!statementModal) return;
    const filtered =
      stmtGstinFilter === "ALL"
        ? statementModal.entries
        : statementModal.entries.filter((e) => (e.partyGstin || "UNREGISTERED") === stmtGstinFilter);
    const headers = [
      "Date",
      "Subsidiary",
      "Code",
      "Voucher No",
      "Type",
      "Ledger Name",
      "GSTIN",
      "Debit",
      "Credit",
      "Running Balance",
      "Dr/Cr",
      "FIFO Paid",
      "FIFO Unpaid",
      "Days Old",
      "Rule 37 ITC Risk",
      "Narration",
    ];
    const lines = [
      headers.join(","),
      ...filtered.map((e) => {
        const fb = statementModal.fifoDischarge?.byVoucherId?.[e.voucherId];
        return [
          e.postingDate,
          e.entityName,
          e.companyCode,
          e.voucherNumber,
          e.voucherType,
          e.partyNameInSub,
          e.partyGstin,
          e.debit.toFixed(2),
          e.credit.toFixed(2),
          Math.abs(e.runningBalance).toFixed(2),
          e.runningBalance >= 0 ? "Dr" : "Cr",
          fb ? fb.paidFifo.toFixed(2) : "",
          fb ? fb.unpaidFifo.toFixed(2) : "",
          fb ? String(fb.daysOld) : "",
          fb && fb.itcAtRisk > 0 ? fb.itcAtRisk.toFixed(2) : "",
          e.narration || "",
        ]
          .map(csvSafeCell)
          .join(",");
      }),
    ];
    const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `PAN_LEDGER_${statementModal.pan || statementModal.canonicalName.replace(/\W+/g, "_")}${stmtGstinFilter !== "ALL" ? `_${stmtGstinFilter}` : ""}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  const decisionBadge = (row: ConsolidatedPanPartyRow) => {
    if (row.decisionSignal === "STOP_HOLD_EXPOSURE") {
      return (
        <span className="inline-flex items-center gap-1 whitespace-nowrap rounded-full bg-rose-100 border border-rose-300 px-2 py-0.5 text-[10px] font-bold text-rose-800">
          <ShieldAlert className="h-3 w-3" /> {row.decisionLabel}
        </span>
      );
    }
    if (row.decisionSignal === "CAUTION_180_DAY_ITC") {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 border border-amber-300 px-2 py-0.5 text-[10px] font-bold text-amber-800">
          <AlertTriangle className="h-3 w-3" /> {row.decisionLabel}
        </span>
      );
    }
    if (row.decisionSignal === "MULTI_SUBSIDIARY_WATCH") {
      return (
        <span className="inline-flex items-center gap-1 rounded-full bg-indigo-100 border border-indigo-300 px-2 py-0.5 text-[10px] font-bold text-indigo-800">
          <Building2 className="h-3 w-3" /> {row.decisionLabel}
        </span>
      );
    }
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 border border-emerald-300 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
        <CheckCircle2 className="h-3 w-3" /> {row.decisionLabel}
      </span>
    );
  };

  return (
    <div className="bg-white border border-indigo-200 rounded-xl shadow-sm overflow-hidden space-y-0">
      <div className="p-4 border-b border-indigo-100 bg-gradient-to-r from-indigo-50/80 to-white flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <FileSpreadsheet className="h-4 w-4 shrink-0 text-[#4c3cce]" />
            <span>PAN-Based Cross-Subsidiary Party Consolidation &amp; Deal Decision Desk</span>
          </h2>
          <p className="text-xs text-slate-600">
            Automatically matches the same party across independent subsidiaries via the 10-character PAN inside GSTIN — aggregate Receivables, Payables, Receipts, Payments &amp; Credit Risk in one view.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void openSameGstinMatcher()}
            disabled={loading || gstinPreviewLoading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 px-3 py-1.5 text-xs font-semibold text-amber-900"
          >
            <GitMerge className="h-3.5 w-3.5" />
            Match Same-GSTIN Names
          </button>
          <button
            type="button"
            onClick={() => void loadPanSummary()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-white hover:bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-[#4c3cce]"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            Refresh PAN Matrix
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      {summary && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 p-4 bg-slate-50/70 border-b border-slate-200 text-xs">
          <div className="min-w-0 overflow-hidden rounded-lg border border-slate-200 bg-white p-2.5">
            <div className="text-[11px] text-slate-500">Unique Consolidated Parties</div>
            <div className="text-base font-bold text-slate-900 font-mono tabular-nums">
              {summary.totalPartiesConsolidated.toLocaleString("en-IN")}
            </div>
          </div>
          <div className="min-w-0 overflow-hidden rounded-lg border border-indigo-200 bg-white p-2.5">
            <div className="text-[11px] text-slate-500">Matched by 10-Char PAN</div>
            <div className="text-base font-bold text-[#4c3cce] font-mono tabular-nums">
              {summary.panMatchedGroups.toLocaleString("en-IN")}
            </div>
          </div>
          <div className="min-w-0 overflow-hidden rounded-lg border border-amber-200 bg-amber-50/40 p-2.5">
            <div className="text-[11px] text-amber-800 font-semibold">Shared Across 2+ Subsidiaries</div>
            <div className="text-base font-bold text-amber-900 font-mono tabular-nums">
              {summary.multiSubsidiaryPartiesCount.toLocaleString("en-IN")}
            </div>
          </div>
          <div className="min-w-0 overflow-hidden rounded-lg border border-emerald-200 bg-white p-2.5">
            <div className="text-[11px] text-slate-500">Group Total Receivable (Dr)</div>
            <div className="text-sm sm:text-base font-bold text-emerald-700 font-mono tabular-nums break-words">
              ₹{fmtInr(summary.totalGroupReceivable)}
            </div>
          </div>
          <div className="min-w-0 overflow-hidden rounded-lg border border-rose-200 bg-white p-2.5">
            <div className="text-[11px] text-slate-500">Group Total Payable (Cr)</div>
            <div className="text-sm sm:text-base font-bold text-rose-700 font-mono tabular-nums break-words">
              ₹{fmtInr(summary.totalGroupPayable)}
            </div>
          </div>
        </div>
      )}

      {/* Search & Multi-Subsidiary Filter */}
      <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs bg-white">
        <div className="relative flex-1 min-w-[240px]">
          <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-2.5" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search by PAN (e.g. AABCA1234F), GSTIN, Party Name, or Subsidiary..."
            className="w-full rounded-lg border border-slate-300 pl-8 pr-3 py-2 text-xs"
          />
        </div>
        <label className="inline-flex items-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-2 font-semibold text-[#4c3cce] cursor-pointer">
          <Filter className="h-3.5 w-3.5" />
          <input
            type="checkbox"
            checked={onlyMulti}
            onChange={(e) => setOnlyMulti(e.target.checked)}
          />
          Only Multi-Subsidiary Parties (2+ Companies)
        </label>
      </div>

      {error && (
        <div className="mx-4 mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
          {error}
        </div>
      )}
      {standardizeNotice && (
        <div className="mx-4 mt-3 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-800 flex items-center justify-between gap-2">
          <span>{standardizeNotice}</span>
          <button
            type="button"
            onClick={() => setStandardizeNotice(null)}
            className="text-emerald-700 hover:text-emerald-950 font-bold"
          >
            ×
          </button>
        </div>
      )}

      <div className="overflow-x-auto">
        <table className="w-full text-[11px]">
          <thead>
            <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-semibold text-left">
              <th className="py-2 px-2 sticky left-0 z-10 bg-slate-50 max-w-[185px]">PAN &amp; Party</th>
              <th className="py-2 px-2">Subsidiary Exposure</th>
              <th className="py-2 px-2 text-right whitespace-nowrap">Sales / Rcpt</th>
              <th className="py-2 px-2 text-right whitespace-nowrap">Purch / Pay</th>
              <th className="py-2 px-2 text-right whitespace-nowrap">Net Bal</th>
              <th className="py-2 px-2">Signal</th>
              <th className="py-2 px-2 text-right">Ledger</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {(summary?.rows ?? []).map((row) => (
              <tr key={row.groupKey} className="hover:bg-slate-50/80 align-top">
                <td className="py-2.5 px-2 space-y-1 sticky left-0 z-10 bg-white min-w-[145px] max-w-[185px] border-r border-slate-100 break-words">
                  <div className="font-bold text-slate-900">{row.canonicalName}</div>
                  <div className="flex flex-wrap gap-1">
                    {row.pan ? (
                      <span className="rounded bg-indigo-100 border border-indigo-200 px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#4c3cce]">
                        PAN: {row.pan}
                      </span>
                    ) : (
                      <span className="rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 text-[10px] text-slate-600">
                        Unregistered / No PAN
                      </span>
                    )}
                    {row.gstins.slice(0, 3).map((g) => (
                      <span
                        key={g}
                        className="rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-700"
                      >
                        {g}
                      </span>
                    ))}
                    {row.gstins.length > 3 && (
                      <span className="text-[10px] text-slate-500">+{row.gstins.length - 3} GSTINs</span>
                    )}
                  </div>
                  {row.ledgerAliases.length > 1 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                      <span className="rounded bg-amber-100 border border-amber-300 px-1.5 py-0.5 text-[10px] font-bold text-amber-900">
                        {row.ledgerAliases.length} Spellings
                      </span>
                      <span className="text-[10px] text-slate-600">
                        {row.ledgerAliases.join(" • ")}
                      </span>
                    </div>
                  )}
                </td>
                <td className="py-2.5 px-2">
                  <div className="space-y-1">
                    {row.subsidiaries.map((sub) => (
                      <div
                        key={sub.entityId}
                        className="flex items-center justify-between gap-1.5 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-[10px]"
                      >
                        <span className="font-semibold text-slate-800 truncate max-w-[120px]" title={sub.entityName}>
                          [{sub.companyCode}] {sub.entityName}
                        </span>
                        <span
                          className={`font-mono font-bold whitespace-nowrap ${
                            sub.netBalance >= 0 ? "text-emerald-700" : "text-rose-700"
                          }`}
                        >
                          ₹{fmtInr(sub.netBalance)} {sub.netBalance >= 0 ? "Dr" : "Cr"}
                        </span>
                      </div>
                    ))}
                  </div>
                </td>
                <td className="py-2.5 px-2 text-right font-mono text-[10.5px] whitespace-nowrap">
                  <div className="text-emerald-700 font-semibold">S: ₹{fmtInr(row.totalSales)}</div>
                  <div className="text-slate-500">R: ₹{fmtInr(row.totalReceipts)}</div>
                </td>
                <td className="py-2.5 px-2 text-right font-mono text-[10.5px] whitespace-nowrap">
                  <div className="text-rose-700 font-semibold">P: ₹{fmtInr(row.totalPurchases)}</div>
                  <div className="text-slate-500">Pay: ₹{fmtInr(row.totalPayments)}</div>
                </td>
                <td className="py-2.5 px-2 text-right font-mono whitespace-nowrap">
                  <div
                    className={`text-xs font-bold ${
                      row.combinedNetBalance >= 0 ? "text-emerald-700" : "text-rose-700"
                    }`}
                  >
                    ₹{fmtInr(row.combinedNetBalance)}
                  </div>
                  <div className="text-[10px] font-semibold text-slate-500">
                    {row.combinedNetBalance >= 0 ? "Dr (Collect)" : "Cr (Pay)"} • {row.totalVouchers} vch
                  </div>
                </td>
                <td className="py-2.5 px-2 space-y-1 max-w-[130px]">
                  {decisionBadge(row)}
                  <div className="text-[10px] text-slate-500 leading-snug break-words">{row.decisionReason}</div>
                </td>
                <td className="py-2.5 px-2 text-right">
                  <div className="flex flex-col items-end gap-1">
                    <button
                      type="button"
                      disabled={statementLoading}
                      onClick={() => void openCombinedStatement(row)}
                      className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-2 py-1 text-[10px] font-semibold text-white whitespace-nowrap"
                    >
                      Combined Ledger
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setStandardizeTarget(row);
                        setSelectedCanonicalName(row.canonicalName);
                      }}
                      className={`rounded-lg border px-2 py-0.5 text-[9.5px] font-semibold whitespace-nowrap ${
                        row.ledgerAliases.length > 1
                          ? "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
                          : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                      }`}
                    >
                      {row.ledgerAliases.length > 1 ? "Fix Spelling" : "Rename All"}
                    </button>
                  </div>
                </td>
              </tr>
            ))}
            {!loading && (summary?.rows?.length ?? 0) === 0 && (
              <tr>
                <td colSpan={7} className="py-8 text-center text-slate-500">
                  No party ledgers found yet for this filter. Once subsidiary vouchers are imported, matching PANs across companies appear here automatically.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Bank/Collision-Protected Same-GSTIN Name Matcher Modal */}
      {gstinModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Match Same-GSTIN Party Names Across Subsidiaries"
          className="fixed inset-0 z-[60] bg-slate-950/60 flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-5xl w-full max-h-[88vh] flex flex-col overflow-hidden text-xs">
            <div className="px-4 py-3 bg-[#1c1f2e] text-white flex items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold flex items-center gap-2">
                  <GitMerge className="h-4 w-4 text-amber-300" />
                  Same-GSTIN Name Matcher (All Subsidiaries)
                </h3>
                <div className="text-[11px] text-slate-300">
                  Matches spelling variants sharing the exact 15-character GSTIN across all companies. Bank &amp; multi-party collisions are automatically protected and never overwritten.
                </div>
              </div>
              <button
                type="button"
                onClick={() => setGstinModalOpen(false)}
                className="text-slate-300 hover:text-white p-1"
                aria-label="Close modal"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {gstinPreviewLoading ? (
              <div className="p-10 text-center text-slate-600 flex items-center justify-center gap-2">
                <RefreshCw className="h-4 w-4 animate-spin text-[#4c3cce]" />
                Scanning GSTINs across all subsidiaries &amp; protecting bank/vendor collisions...
              </div>
            ) : gstinPreview ? (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 p-3 bg-slate-50 border-b border-slate-200">
                  <div className="rounded-lg border border-slate-200 bg-white p-2">
                    <div className="text-[10px] text-slate-500">GSTINs Scanned</div>
                    <div className="text-sm font-bold font-mono text-slate-900">
                      {gstinPreview.totalGstinsScanned.toLocaleString("en-IN")}
                    </div>
                  </div>
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-2">
                    <div className="text-[10px] text-emerald-800 font-semibold">Safe Spelling Matches</div>
                    <div className="text-sm font-bold font-mono text-emerald-900">
                      {gstinPreview.safeClusters.length.toLocaleString("en-IN")}
                    </div>
                  </div>
                  <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-2">
                    <div className="text-[10px] text-amber-800 font-semibold">Protected Collisions</div>
                    <div className="text-sm font-bold font-mono text-amber-900">
                      {gstinPreview.collisionClusters.length.toLocaleString("en-IN")}
                    </div>
                  </div>
                  <div className="rounded-lg border border-slate-200 bg-white p-2">
                    <div className="text-[10px] text-slate-500">Already Uniform</div>
                    <div className="text-sm font-bold font-mono text-slate-700">
                      {gstinPreview.alreadyUniformCount.toLocaleString("en-IN")}
                    </div>
                  </div>
                </div>

                <div className="flex-1 overflow-auto p-4 space-y-5">
                  {/* Safe Clusters */}
                  <section className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h4 className="font-bold text-emerald-900 flex items-center gap-1.5">
                        <ShieldCheck className="h-4 w-4 text-emerald-600" />
                        Safe to Standardize ({gstinPreview.safeClusters.length})
                      </h4>
                      {gstinPreview.safeClusters.length > 0 && (
                        <div className="flex items-center gap-2 text-[11px]">
                          <button
                            type="button"
                            onClick={() => {
                              const next: Record<string, boolean> = {};
                              for (const c of gstinPreview.safeClusters) next[c.gstin] = true;
                              setSelectedGstins(next);
                            }}
                            className="text-[#4c3cce] hover:underline font-semibold"
                          >
                            Select All
                          </button>
                          <span className="text-slate-300">|</span>
                          <button
                            type="button"
                            onClick={() => setSelectedGstins({})}
                            className="text-slate-600 hover:underline font-semibold"
                          >
                            Clear
                          </button>
                        </div>
                      )}
                    </div>

                    {gstinPreview.safeClusters.length === 0 ? (
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50/40 p-3 text-emerald-800">
                        All safe same-GSTIN party names are already uniform across subsidiaries.
                      </div>
                    ) : (
                      <div className="space-y-2">
                        {gstinPreview.safeClusters.map((c) => {
                          const checked = Boolean(selectedGstins[c.gstin]);
                          const ovr = gstinOverrides[c.gstin] ?? c.suggestedCanonicalName;
                          return (
                            <div
                              key={c.gstin}
                              className={`rounded-xl border p-3 space-y-2 transition ${
                                checked ? "border-emerald-300 bg-emerald-50/20" : "border-slate-200 bg-white"
                              }`}
                            >
                              <div className="flex flex-wrap items-start justify-between gap-2">
                                <label className="flex items-center gap-2 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    onChange={(e) =>
                                      setSelectedGstins((prev) => ({
                                        ...prev,
                                        [c.gstin]: e.target.checked,
                                      }))
                                    }
                                  />
                                  <span className="font-mono font-bold text-[#4c3cce] bg-indigo-50 border border-indigo-200 rounded px-1.5 py-0.5">
                                    {c.gstin}
                                  </span>
                                  <span className="text-[11px] font-semibold text-slate-600">
                                    {c.entityCount} sub(s) • {c.totalVouchers.toLocaleString("en-IN")} vch
                                  </span>
                                  <span className="rounded bg-emerald-100 text-emerald-800 px-1.5 py-0.5 text-[10px] font-bold">
                                    {c.canonicalSource === "GSTIN_DIRECTORY_CACHE"
                                      ? "GSTIN Portal Cache"
                                      : "Best Clean Variant"}
                                  </span>
                                </label>
                                <div className="flex flex-wrap gap-1">
                                  {c.entityCodes.map((ec) => (
                                    <span
                                      key={ec}
                                      className="rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 font-mono text-[10px] text-slate-700"
                                    >
                                      {ec}
                                    </span>
                                  ))}
                                </div>
                              </div>

                              <div className="flex flex-wrap gap-1.5">
                                {c.variants.map((v) => (
                                  <button
                                    key={v.name}
                                    type="button"
                                    onClick={() =>
                                      setGstinOverrides((prev) => ({ ...prev, [c.gstin]: v.name }))
                                    }
                                    className="rounded-lg border border-slate-200 bg-white hover:border-indigo-300 px-2 py-0.5 text-[11px] text-slate-700"
                                    title="Click to use this exact spelling"
                                  >
                                    {v.name}{" "}
                                    <span className="text-slate-400 font-mono">({v.voucherCount})</span>
                                  </button>
                                ))}
                              </div>

                              <label className="block">
                                <span className="text-[10px] font-semibold text-slate-600">
                                  Exact Name to Apply Across Matching Subsidiaries
                                </span>
                                <input
                                  value={ovr}
                                  onChange={(e) =>
                                    setGstinOverrides((prev) => ({ ...prev, [c.gstin]: e.target.value }))
                                  }
                                  className="mt-1 w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-semibold"
                                />
                              </label>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </section>

                  {/* Protected Collisions (Read-Only) */}
                  {gstinPreview.collisionClusters.length > 0 && (
                    <section className="space-y-2">
                      <h4 className="font-bold text-amber-900 flex items-center gap-1.5">
                        <ShieldAlert className="h-4 w-4 text-amber-600" />
                        Protected Collision GSTINs — Auto-Skipped ({gstinPreview.collisionClusters.length})
                      </h4>
                      <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                        These GSTINs appear on bank charges, own subsidiary vouchers, or unrelated vendor names (commonly from legacy Tally XML exports). They are <strong>intentionally blocked</strong> from bulk renaming so no vendor ledger is corrupted.
                      </p>
                      <div className="space-y-2">
                        {gstinPreview.collisionClusters.map((c) => (
                          <div
                            key={c.gstin}
                            className="rounded-xl border border-amber-200 bg-amber-50/30 p-3 space-y-1.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-mono font-bold text-amber-950 bg-white border border-amber-300 rounded px-1.5 py-0.5">
                                  {c.gstin}
                                </span>
                                <span className="rounded bg-amber-200/80 text-amber-950 px-1.5 py-0.5 text-[10px] font-bold">
                                  {c.collisionLabel}
                                </span>
                              </div>
                              <span className="font-mono text-[10px] text-amber-900">
                                {c.distinctVariantCount} names • {c.totalVouchers.toLocaleString("en-IN")} vch
                              </span>
                            </div>
                            <div className="flex flex-wrap gap-1">
                              {c.variants.slice(0, 10).map((v) => (
                                <span
                                  key={v.name}
                                  className="rounded bg-white border border-amber-200 px-1.5 py-0.5 text-[10px] text-slate-700"
                                >
                                  {v.name} ({v.voucherCount})
                                </span>
                              ))}
                              {c.variants.length > 10 && (
                                <span className="text-[10px] text-amber-800 px-1 py-0.5">
                                  +{c.variants.length - 10} more
                                </span>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                </div>

                <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2">
                  <div className="text-[11px] text-slate-600">
                    Selected:{" "}
                    <strong>
                      {Object.values(selectedGstins).filter(Boolean).length}
                    </strong>{" "}
                    safe GSTIN cluster(s)
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setGstinModalOpen(false)}
                      className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700"
                    >
                      Close
                    </button>
                    <button
                      type="button"
                      disabled={
                        gstinApplyBusy ||
                        Object.values(selectedGstins).filter(Boolean).length === 0
                      }
                      onClick={() => void applySelectedSameGstinMatches()}
                      className="rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 px-4 py-1.5 font-semibold text-white"
                    >
                      {gstinApplyBusy
                        ? "Applying..."
                        : `Apply Selected Safe Matches (${Object.values(selectedGstins).filter(Boolean).length})`}
                    </button>
                  </div>
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}

      {/* Standardize Same-PAN Party Name Across All Subsidiaries Modal */}
      {standardizeTarget && (
        <div role="dialog" aria-modal="true" aria-label="Standardize Same-PAN Party Name" className="fixed inset-0 z-[60] bg-slate-950/60 flex items-center justify-center p-4">
          <form
            onSubmit={handleStandardizeSubmit}
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-lg w-full overflow-hidden text-xs"
          >
            <div className="px-4 py-3 bg-[#1c1f2e] text-white flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold">Standardize Same-PAN Party Name</h3>
                <div className="text-[11px] text-slate-300 font-mono">
                  {standardizeTarget.pan ? `PAN: ${standardizeTarget.pan}` : "Unregistered / Alias Merge"} •{" "}
                  {standardizeTarget.subsidiaries.length} Subsidiary(ies)
                </div>
              </div>
              <button
                type="button"
                onClick={() => setStandardizeTarget(null)}
                className="text-slate-300 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <p className="text-slate-600 leading-relaxed">
                Pick one exact spelling (e.g., <strong>Ram</strong> or <strong>Rama</strong>) or enter a corrected legal name. It will update atomically across all matching subsidiaries&apos; party profiles, vouchers, party ledgers, and bill allocations.
              </p>
              <div className="space-y-1.5">
                <div className="font-semibold text-slate-700">Detected Spellings Across Companies</div>
                <div className="flex flex-wrap gap-1.5">
                  {standardizeTarget.ledgerAliases.map((alias) => (
                    <button
                      key={alias}
                      type="button"
                      onClick={() => setSelectedCanonicalName(alias)}
                      className={`rounded-lg border px-2.5 py-1 font-semibold ${
                        selectedCanonicalName === alias
                          ? "border-[#4c3cce] bg-indigo-50 text-[#4c3cce]"
                          : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      {alias}
                    </button>
                  ))}
                </div>
              </div>
              <label className="block space-y-1">
                <span className="font-semibold text-slate-700">Canonical Party Name (Exact Spelling)</span>
                <input
                  required
                  minLength={2}
                  maxLength={160}
                  value={selectedCanonicalName}
                  onChange={(e) => setSelectedCanonicalName(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs font-semibold"
                />
              </label>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 space-y-1">
                <div className="font-semibold text-slate-700">Affected Subsidiaries</div>
                <div className="flex flex-wrap gap-1">
                  {standardizeTarget.subsidiaries.map((s) => (
                    <span
                      key={s.entityId}
                      className="rounded bg-white border border-slate-200 px-2 py-0.5 text-[10px] font-medium text-slate-700"
                    >
                      [{s.companyCode}] {s.entityName}
                    </span>
                  ))}
                </div>
              </div>
            </div>
            <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setStandardizeTarget(null)}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={standardizeBusy || selectedCanonicalName.trim().length < 2}
                className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] disabled:opacity-60 px-4 py-1.5 font-semibold text-white"
              >
                {standardizeBusy ? "Updating..." : "Apply Exact Name Everywhere"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Combined Cross-Subsidiary PAN Ledger Statement Modal */}
      {statementModal && (
        <div role="dialog" aria-modal="true" aria-label="Combined PAN Ledger Statement" className="fixed inset-0 z-50 bg-slate-950/60 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-6xl w-full max-h-[88vh] flex flex-col overflow-hidden">
            <div className="p-4 border-b border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2">
                  <h3 className="text-base font-bold text-slate-900">{statementModal.canonicalName}</h3>
                  {statementModal.pan && (
                    <span className="rounded bg-indigo-100 px-2 py-0.5 font-mono text-xs font-bold text-[#4c3cce]">
                      PAN: {statementModal.pan}
                    </span>
                  )}
                </div>
                <div className="text-xs text-slate-600 mt-0.5">
                  GSTINs: {statementModal.gstins.join(", ") || "Unregistered"} • Combined across{" "}
                  <strong>{statementModal.subsidiaries.length}</strong> subsidiary company(ies)
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={downloadStatementCsv}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 px-3 py-1.5 text-xs font-semibold text-slate-700"
                >
                  <Download className="h-3.5 w-3.5" /> Export CSV
                </button>
                <button
                  type="button"
                  onClick={() => setStatementModal(null)}
                  className="rounded-lg border border-slate-300 bg-white hover:bg-slate-100 p-1.5 text-slate-600"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {/* Per-Subsidiary Breakdown Cards */}
            <div className="p-3 border-b border-slate-200 bg-indigo-50/40 grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
              {statementModal.subsidiaries.map((s) => (
                <div key={s.entityId} className="rounded-lg border border-indigo-200 bg-white p-2 space-y-0.5">
                  <div className="font-bold text-slate-900">
                    [{s.companyCode}] {s.entityName}
                  </div>
                  <div className="text-[10.5px] text-slate-500 truncate">
                    Ledger(s): {s.partyLedgerNames.join(", ")}
                  </div>
                  <div className="flex items-center justify-between font-mono text-[10.5px] pt-1 border-t border-slate-100">
                    <span>Net Balance:</span>
                    <span className={`font-bold ${s.netBalance >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
                      ₹{fmtInr(s.netBalance)} {s.netBalance >= 0 ? "Dr" : "Cr"}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {/* GSTIN-wise Filter Pills (All GSTINs PAN Consolidated | Individual GSTIN) */}
            {statementModal.gstinBreakdown && statementModal.gstinBreakdown.length > 0 && (
              <div className="px-4 py-2 border-b border-slate-200 bg-white flex flex-wrap items-center gap-1.5 text-[11px]">
                <span className="font-bold text-slate-600 mr-1">Filter GSTIN:</span>
                <button
                  type="button"
                  onClick={() => setStmtGstinFilter("ALL")}
                  className={`rounded-full border px-2.5 py-0.5 font-semibold transition ${
                    stmtGstinFilter === "ALL"
                      ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                      : "bg-slate-50 text-slate-700 border-slate-300 hover:border-indigo-400"
                  }`}
                >
                  All GSTINs (PAN Consolidated) • {statementModal.entries.length}
                </button>
                {statementModal.gstinBreakdown.map((g) => (
                  <button
                    key={g.gstin}
                    type="button"
                    onClick={() => setStmtGstinFilter(g.gstin)}
                    className={`rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] font-semibold transition ${
                      stmtGstinFilter === g.gstin
                        ? "bg-emerald-600 text-white border-emerald-600"
                        : "bg-white text-slate-700 border-slate-300 hover:border-emerald-400"
                    }`}
                  >
                    {g.gstin} ({g.voucherCount}) • ₹{fmtInr(g.netBalance)} {g.netBalance >= 0 ? "Dr" : "Cr"}
                  </button>
                ))}
              </div>
            )}

            {/* PAN-Wide FIFO Payment Discharge & Rule 37 (>180d) Summary Bar */}
            {statementModal.fifoDischarge && statementModal.fifoDischarge.totalPurchased > 0 && (
              <div className="px-4 py-2 border-b border-slate-200 bg-slate-50/90 grid grid-cols-2 sm:grid-cols-5 gap-2 text-[10.5px]">
                <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                  <div className="text-slate-500">Total Purchased (PAN)</div>
                  <div className="font-mono font-bold text-slate-900">₹{fmtInr(statementModal.fifoDischarge.totalPurchased)}</div>
                </div>
                <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-2.5 py-1.5">
                  <div className="text-emerald-800">FIFO Paid Pool</div>
                  <div className="font-mono font-bold text-emerald-900">₹{fmtInr(statementModal.fifoDischarge.totalPaidPool)}</div>
                </div>
                <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                  <div className="text-slate-500">FIFO Unpaid Balance</div>
                  <div className="font-mono font-bold text-slate-900">₹{fmtInr(statementModal.fifoDischarge.totalUnpaidFifo)}</div>
                </div>
                <div className={`rounded-lg border px-2.5 py-1.5 ${statementModal.fifoDischarge.overdue180BillsCount > 0 ? "border-rose-300 bg-rose-50" : "border-slate-200 bg-white"}`}>
                  <div className={statementModal.fifoDischarge.overdue180BillsCount > 0 ? "text-rose-800 font-bold" : "text-slate-500"}>
                    &gt;180d Unpaid Bills
                  </div>
                  <div className={`font-mono font-bold ${statementModal.fifoDischarge.overdue180BillsCount > 0 ? "text-rose-700" : "text-slate-700"}`}>
                    {statementModal.fifoDischarge.overdue180BillsCount} • ₹{fmtInr(statementModal.fifoDischarge.overdue180Amount)}
                  </div>
                </div>
                <div className={`rounded-lg border px-2.5 py-1.5 ${statementModal.fifoDischarge.itcAtRisk180 > 0 ? "border-rose-400 bg-rose-100/80" : "border-slate-200 bg-white"}`}>
                  <div className={statementModal.fifoDischarge.itcAtRisk180 > 0 ? "text-rose-900 font-bold" : "text-slate-500"}>
                    Sec 16(2) / Rule 37 ITC Risk
                  </div>
                  <div className={`font-mono font-bold ${statementModal.fifoDischarge.itcAtRisk180 > 0 ? "text-rose-800" : "text-slate-700"}`}>
                    ₹{fmtInr(statementModal.fifoDischarge.itcAtRisk180)}
                  </div>
                </div>
              </div>
            )}

            <div className="flex-1 overflow-auto">
              <table className="w-full text-xs">
                <thead className="sticky top-0 bg-slate-100 border-b border-slate-200 text-slate-700 font-semibold text-left">
                  <tr>
                    <th className="py-2 px-3">Date</th>
                    <th className="py-2 px-3">Subsidiary</th>
                    <th className="py-2 px-3">Voucher No</th>
                    <th className="py-2 px-3">Type</th>
                    <th className="py-2 px-3">Party Ledger / GSTIN / FIFO</th>
                    <th className="py-2 px-3 text-right">Debit (₹)</th>
                    <th className="py-2 px-3 text-right">Credit (₹)</th>
                    <th className="py-2 px-3 text-right">Group Running Bal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr className="bg-amber-50/50 font-semibold">
                    <td colSpan={7} className="py-2 px-3 text-slate-700">
                      Combined Opening Balance Across {statementModal.subsidiaries.length} Subsidiary(ies)
                    </td>
                    <td className="py-2 px-3 text-right font-mono">
                      ₹{fmtInr(statementModal.openingBalance)}{" "}
                      {statementModal.openingBalance >= 0 ? "Dr" : "Cr"}
                    </td>
                  </tr>
                  {statementModal.entries
                    .filter((e) => stmtGstinFilter === "ALL" || (e.partyGstin || "UNREGISTERED") === stmtGstinFilter)
                    .map((e) => {
                      const fb = statementModal.fifoDischarge?.byVoucherId?.[e.voucherId];
                      return (
                        <tr
                          key={`${e.voucherId}_${e.entityId}`}
                          className={fb?.isOver180Days ? "bg-rose-50/70 hover:bg-rose-100/60" : "hover:bg-slate-50"}
                        >
                          <td className="py-2 px-3 font-mono">{formatDateDdMmYy(e.postingDate)}</td>
                          <td className="py-2 px-3 font-semibold text-[#4c3cce]">
                            [{e.companyCode}] {e.entityName}
                          </td>
                          <td className="py-2 px-3 font-mono">{e.voucherNumber}</td>
                          <td className="py-2 px-3">{e.voucherType}</td>
                          <td className="py-2 px-3">
                            <div className="font-medium text-slate-800">{e.partyNameInSub}</div>
                            <div className="flex flex-wrap items-center gap-1 mt-0.5">
                              {e.partyGstin && (
                                <span className="font-mono text-[10px] text-slate-500">{e.partyGstin}</span>
                              )}
                              {fb && (
                                fb.unpaidFifo <= 1 ? (
                                  <span className="rounded bg-emerald-100 px-1.5 py-0.2 text-[9.5px] font-bold text-emerald-800">
                                    FIFO Paid ✓
                                  </span>
                                ) : fb.isOver180Days ? (
                                  <span className="rounded bg-rose-200 px-1.5 py-0.2 text-[9.5px] font-bold text-rose-900">
                                    Unpaid ₹{fmtInr(fb.unpaidFifo)} • {fb.daysOld}d (&gt;180d{fb.itcAtRisk > 0 ? ` • ITC Risk ₹${fmtInr(fb.itcAtRisk)}` : ""})
                                  </span>
                                ) : (
                                  <span className="rounded bg-amber-100 px-1.5 py-0.2 text-[9.5px] font-semibold text-amber-900">
                                    FIFO Open ₹{fmtInr(fb.unpaidFifo)} • {fb.daysOld}d
                                  </span>
                                )
                              )}
                            </div>
                          </td>
                          <td className="py-2 px-3 text-right font-mono text-emerald-700">
                            {e.debit > 0 ? fmtInr(e.debit) : "—"}
                          </td>
                          <td className="py-2 px-3 text-right font-mono text-rose-700">
                            {e.credit > 0 ? fmtInr(e.credit) : "—"}
                          </td>
                          <td className="py-2 px-3 text-right font-mono font-bold">
                            ₹{fmtInr(e.runningBalance)} {e.runningBalance >= 0 ? "Dr" : "Cr"}
                          </td>
                        </tr>
                      );
                    })}
                </tbody>
              </table>
            </div>

            <div className="p-3 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-2 text-xs font-bold">
              <span>
                Entries Shown:{" "}
                {statementModal.entries.filter((e) => stmtGstinFilter === "ALL" || (e.partyGstin || "UNREGISTERED") === stmtGstinFilter).length}
                {stmtGstinFilter !== "ALL" ? ` (filtered: ${stmtGstinFilter})` : ""}
              </span>
              <span className={statementModal.closingBalance >= 0 ? "text-emerald-700" : "text-rose-700"}>
                Group Closing Balance: ₹{fmtInr(statementModal.closingBalance)}{" "}
                {statementModal.closingBalance >= 0 ? "Dr (Receivable)" : "Cr (Payable)"}
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
