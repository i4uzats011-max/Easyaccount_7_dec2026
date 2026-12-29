"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2, ShieldAlert } from "lucide-react";
import { fmtInr, MonthlyBarChart } from "./DisplayReportsAccountingViews";
import { DualAnomalyMonitorPanel } from "./DualAnomalyMonitorPanel";
import { cancelOrDeleteVoucher, type VoucherRowAction } from "@/lib/voucher-actions";

export function InventoryAndAuditReportsRenderer({
  subReport,
  data,
  tenantId,
  hideValue,
  onSelectStockItem,
  onOpenVoucher,
  onRefresh,
  onStatus,
  onDrillDown,
}: {
  subReport: string;
  data: Record<string, unknown>;
  tenantId: string;
  hideValue: boolean;
  onSelectStockItem: (id: string, name: string) => void;
  onOpenVoucher: (voucherId: string, mode?: "view" | "alter") => void;
  onRefresh: () => void;
  onStatus: (msg: string) => void;
  onDrillDown?: (opts: { title: string; mode: "ACCOUNT" | "GROUP" | "VOUCHER_TYPE" | "ALL"; accountName?: string; accountId?: string; groupName?: string; voucherType?: string }) => void;
}) {
  const [selectedProcedure, setSelectedProcedure] = useState("coa_verification");
  const [auditNoteInput, setAuditNoteInput] = useState("");
  const [rowBusyId, setRowBusyId] = useState<string | null>(null);

  async function handleVoucherRowAction(action: VoucherRowAction, voucherId: string, voucherNo?: string) {
    if (!tenantId || !voucherId || rowBusyId) return;
    setRowBusyId(voucherId);
    try {
      const res = await cancelOrDeleteVoucher({ tenantId, voucherId, voucherNumber: voucherNo, action });
      if (res.ok) {
        onStatus(res.message);
        onRefresh();
      } else if (!res.aborted) {
        onStatus(`Error: ${res.error}`);
      }
    } finally {
      setRowBusyId(null);
    }
  }
  const [excTab, setExcTab] = useState<"optional" | "cancelled" | "postDated" | "negativeLedgers" | "negativeStock" | "overdueReceivables" | "overduePayables">("negativeStock");
  const [selectedStockMonth, setSelectedStockMonth] = useState<string | null>(null);
  const [activeStockItemName, setActiveStockItemName] = useState<string | null>(null);
  const [selectedGodown, setSelectedGodown] = useState<string | null>(null);
  const [showAltUnits, setShowAltUnits] = useState(true);
  const [stockSearch, setStockSearch] = useState("");
  const [stockPage, setStockPage] = useState(0);
  const [stockQuerySearch, setStockQuerySearch] = useState("");
  const STOCK_PAGE_SIZE = 50;

  async function mutateAudit(voucherIds: string[], auditStatus?: string, isManuallySampled?: boolean) {
    try {
      const res = await fetch("/api/accounting/display-reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "update_voucher_audit",
          tenantId,
          voucherIds,
          auditStatus,
          auditNote: auditNoteInput || undefined,
          isManuallySampled,
        }),
      });
      if (res.ok) {
        onStatus("Audit verification updated.");
        setAuditNoteInput("");
        onRefresh();
      } else {
        const j = await res.json().catch(() => ({}));
        onStatus(`Audit update failed (${res.status}): ${String(j.error || "Permission denied or error")}`);
      }
    } catch (err) {
      onStatus(`Audit update error: ${err instanceof Error ? err.message : "Network error"}`);
    }
  }

  if (subReport === "stock_items" || subReport === "stock_group_summary" || subReport === "stock_category_summary" || subReport === "godown_summary") {
    const items = (data.stockList as Array<Record<string, unknown>>) ?? [];
    const godowns = (data.godownSummaries as Array<{ godownName: string; itemCount: number; closingValue: number; totalQty?: number; itemKeys?: string[] }>) ?? [];
    const activeGodownObj = selectedGodown ? godowns.find((g) => g.godownName === selectedGodown) : null;
    const filteredByGodownItems = activeGodownObj?.itemKeys?.length
      ? items.filter((it) => activeGodownObj.itemKeys!.includes(String(it.id)) || activeGodownObj.itemKeys!.includes(String(it.name)))
      : items;
    const stkQ = stockSearch.trim().toLowerCase();
    const searchedStockItems = stkQ
      ? filteredByGodownItems.filter((it) => `${it.name || ""} ${it.hsnCode || ""} ${it.sku || ""}`.toLowerCase().includes(stkQ))
      : filteredByGodownItems;
    const totalStockPages = Math.max(1, Math.ceil(searchedStockItems.length / STOCK_PAGE_SIZE));
    const safeStockPage = Math.min(stockPage, totalStockPages - 1);
    const pagedStockItems = searchedStockItems.slice(safeStockPage * STOCK_PAGE_SIZE, (safeStockPage + 1) * STOCK_PAGE_SIZE);
    const monthly = (data.selectedItemMonthly as Array<Record<string, unknown>>) ?? [];
    const vchs = (data.selectedItemVouchers as Array<Record<string, unknown>>) ?? [];
    const monthIndexByShort: Record<string, string> = {
      Apr: "04", May: "05", Jun: "06", Jul: "07", Aug: "08", Sep: "09",
      Oct: "10", Nov: "11", Dec: "12", Jan: "01", Feb: "02", Mar: "03",
    };
    const filteredVchs = selectedStockMonth
      ? vchs.filter((v) => {
          const dt = String(v.date || "");
          const wantMm = monthIndexByShort[selectedStockMonth] || "";
          return wantMm ? dt.slice(5, 7) === wantMm : String(v.date || "").includes(selectedStockMonth);
        })
      : vchs;
    const totInQ = vchs.reduce((s, v) => s + Number(v.inQty || 0), 0);
    const totInV = vchs.reduce((s, v) => s + Number(v.inVal || 0), 0);
    const totOutQ = vchs.reduce((s, v) => s + Number(v.outQty || 0), 0);
    const totOutV = vchs.reduce((s, v) => s + Number(v.outVal || 0), 0);
    const avgBuyRate = totInQ > 0 ? totInV / totInQ : 0;
    const avgSellRate = totOutQ > 0 ? totOutV / totOutQ : 0;
    const grossMarginPct = avgSellRate > 0 && avgBuyRate > 0 ? ((avgSellRate - avgBuyRate) / avgSellRate) * 100 : 0;

    return (
      <div className="space-y-3">
        {/* Tally-Style Breadcrumb Trail */}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-1.5 text-[11px]">
          <div className="flex items-center gap-1.5 font-semibold text-slate-700">
            <button
              type="button"
              onClick={() => { setActiveStockItemName(null); setSelectedStockMonth(null); }}
              className="hover:text-[#4c3cce] underline-offset-2 hover:underline"
            >
              Stock Summary ({items.length} Items)
            </button>
            {activeStockItemName && (
              <>
                <span className="text-slate-400">→</span>
                <button
                  type="button"
                  onClick={() => setSelectedStockMonth(null)}
                  className="text-[#4c3cce] hover:underline"
                >
                  {activeStockItemName}
                </button>
              </>
            )}
            {selectedStockMonth && (
              <>
                <span className="text-slate-400">→</span>
                <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[#4c3cce] font-bold">
                  {selectedStockMonth} ({filteredVchs.length} entries)
                </span>
              </>
            )}
          </div>
          <span className="text-[10px] text-slate-500">Click or press Enter to drill down: Item → Month → Voucher</span>
        </div>

        {subReport === "godown_summary" && (
          <div className="space-y-2">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
              {godowns.map((g) => (
                <button
                  key={g.godownName}
                  type="button"
                  onClick={() => { setSelectedGodown((prev) => (prev === g.godownName ? null : g.godownName)); setStockPage(0); }}
                  className={`rounded-lg border p-2.5 text-left cursor-pointer transition ${
                    selectedGodown === g.godownName
                      ? "border-[#4c3cce] bg-indigo-50 ring-1 ring-indigo-300"
                      : "border-slate-200 bg-slate-50 hover:border-[#4c3cce] hover:bg-indigo-50/50"
                  }`}
                >
                  <div className="font-bold text-slate-900">{g.godownName}</div>
                  <div className="text-[11px] text-slate-600">{g.itemCount} items{typeof g.totalQty === "number" ? ` • ${g.totalQty} qty` : ""}</div>
                  <div className={`font-mono font-bold ${g.closingValue < 0 ? "text-rose-700" : "text-emerald-700"}`}>
                    {g.closingValue < 0 ? "(-)" : ""}₹{fmtInr(g.closingValue)}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-slate-600">
              Stock Summary ({searchedStockItems.length} Items • Page {safeStockPage + 1}/{totalStockPages})
            </span>
            <input
              value={stockSearch}
              onChange={(e) => { setStockSearch(e.target.value); setStockPage(0); }}
              placeholder="Search item / HSN / SKU..."
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] w-48"
            />
          </div>
          <div className="flex items-center gap-3">
            <div className="inline-flex items-center gap-1">
              <button type="button" disabled={safeStockPage <= 0} onClick={() => setStockPage((p) => Math.max(0, p - 1))} className="rounded border border-slate-300 bg-white px-2 py-0.5 disabled:opacity-40">← Prev</button>
              <button type="button" disabled={safeStockPage >= totalStockPages - 1} onClick={() => setStockPage((p) => Math.min(totalStockPages - 1, p + 1))} className="rounded border border-slate-300 bg-white px-2 py-0.5 disabled:opacity-40">Next →</button>
            </div>
            <label className="inline-flex items-center gap-1.5 font-semibold text-[#4c3cce] cursor-pointer">
              <input type="checkbox" checked={showAltUnits} onChange={(e) => setShowAltUnits(e.target.checked)} className="accent-[#4c3cce]" />
              Show Alt Units
            </label>
          </div>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-[11px]">
            <thead className="bg-slate-100 border-b border-slate-200 text-slate-700">
              <tr>
                <th rowSpan={2} className="py-1.5 px-2.5 text-left border-r border-slate-200">Item Name (HSN / GST%)</th>
                <th colSpan={hideValue ? 1 : 3} className="py-1 px-2 text-center bg-slate-200/70 border-r border-slate-300">Opening Balance</th>
                <th colSpan={hideValue ? 1 : 3} className="py-1 px-2 text-center bg-emerald-100/80 text-emerald-900 border-r border-slate-300">Inward (Purchase / In)</th>
                <th colSpan={hideValue ? 1 : 3} className="py-1 px-2 text-center bg-sky-100/80 text-sky-900 border-r border-slate-300">Outward (Sale / Out)</th>
                <th colSpan={hideValue ? 1 : 3} className="py-1 px-2 text-center bg-indigo-100/80 text-indigo-950">Closing Balance</th>
              </tr>
              <tr className="text-[10px] font-mono">
                <th className="py-1 px-1.5 text-right">Qty</th>
                {!hideValue && <th className="py-1 px-1.5 text-right">Rate</th>}
                {!hideValue && <th className="py-1 px-1.5 text-right border-r border-slate-300">Amt ₹</th>}
                <th className="py-1 px-1.5 text-right">Qty</th>
                {!hideValue && <th className="py-1 px-1.5 text-right">Rate</th>}
                {!hideValue && <th className="py-1 px-1.5 text-right border-r border-slate-300">Amt ₹</th>}
                <th className="py-1 px-1.5 text-right">Qty</th>
                {!hideValue && <th className="py-1 px-1.5 text-right">Rate</th>}
                {!hideValue && <th className="py-1 px-1.5 text-right border-r border-slate-300">Amt ₹</th>}
                <th className="py-1 px-1.5 text-right">Qty</th>
                {!hideValue && <th className="py-1 px-1.5 text-right">Rate</th>}
                {!hideValue && <th className="py-1 px-1.5 text-right">Amt ₹</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono">
              {pagedStockItems.map((it) => {
                const altU = String(it.altUnit || "");
                const selectThis = () => {
                  setActiveStockItemName(String(it.name));
                  setSelectedStockMonth(null);
                  onSelectStockItem(String(it.id), String(it.name));
                };
                return (
                  <tr
                    key={String(it.id)}
                    tabIndex={0}
                    onClick={selectThis}
                    onKeyDown={(e) => { if (e.key === "Enter") selectThis(); }}
                    className={`hover:bg-indigo-50/60 focus:bg-indigo-50 focus:outline-none cursor-pointer ${activeStockItemName === String(it.name) ? "bg-indigo-50/80 ring-1 ring-inset ring-indigo-300" : ""}`}
                  >
                    <td className="py-1.5 px-2.5 font-sans font-semibold text-slate-900 border-r border-slate-200 min-w-[160px]">
                      <div>{String(it.name)}</div>
                      <div className="text-[9px] text-slate-500 font-mono">
                        HSN {String(it.hsnCode || "—")} • {Number(it.gstRate || 0)}% • {String(it.unit)}{altU && showAltUnits ? ` / Alt: ${altU}` : ""}
                      </div>
                    </td>
                    <td className="py-1.5 px-1.5 text-right whitespace-nowrap">{Number(it.openingQty || 0) || "—"}</td>
                    {!hideValue && <td className="py-1.5 px-1.5 text-right text-slate-500">{Number(it.openingQty || 0) > 0 ? fmtInr(Number(it.openingRate || 0)) : "—"}</td>}
                    {!hideValue && <td className="py-1.5 px-1.5 text-right border-r border-slate-200">{Number(it.openingVal || 0) > 0 ? fmtInr(Number(it.openingVal || 0)) : "—"}</td>}
                    <td className="py-1.5 px-1.5 text-right text-emerald-800 whitespace-nowrap">
                      {Number(it.inwardQty || 0) || "—"}
                      {showAltUnits && Number(it.inwardAltQty || 0) > 0 && altU ? (
                        <div className={`text-[9px] inline-block mt-0.5 rounded px-1 ${it.inwardAltEstimated ? "bg-amber-100 border border-amber-300 text-amber-900 font-semibold" : "text-slate-500"}`} title={it.inwardAltEstimated ? "Contains system-estimated alternate quantity" : "Actual alternate quantity from bills"}>
                          {Number(it.inwardAltQty)} {altU}{it.inwardAltEstimated ? " (Est)" : ""}
                        </div>
                      ) : null}
                    </td>
                    {!hideValue && <td className="py-1.5 px-1.5 text-right text-slate-500">{Number(it.inwardQty || 0) > 0 ? fmtInr(Number(it.inwardEffRate || 0)) : "—"}</td>}
                    {!hideValue && <td className="py-1.5 px-1.5 text-right text-emerald-800 border-r border-slate-200">{Number(it.inwardVal || 0) > 0 ? fmtInr(Number(it.inwardVal || 0)) : "—"}</td>}
                    <td className="py-1.5 px-1.5 text-right text-sky-800 whitespace-nowrap">
                      {Number(it.outwardQty || 0) || "—"}
                      {showAltUnits && Number(it.outwardAltQty || 0) > 0 && altU ? (
                        <div className={`text-[9px] inline-block mt-0.5 rounded px-1 ${it.outwardAltEstimated ? "bg-amber-100 border border-amber-300 text-amber-900 font-semibold" : "text-slate-500"}`} title={it.outwardAltEstimated ? "Contains system-estimated alternate quantity" : "Actual alternate quantity from bills"}>
                          {Number(it.outwardAltQty)} {altU}{it.outwardAltEstimated ? " (Est)" : ""}
                        </div>
                      ) : null}
                    </td>
                    {!hideValue && <td className="py-1.5 px-1.5 text-right text-slate-500">{Number(it.outwardQty || 0) > 0 ? fmtInr(Number(it.outwardEffRate || 0)) : "—"}</td>}
                    {!hideValue && <td className="py-1.5 px-1.5 text-right text-sky-800 border-r border-slate-200">{Number(it.outwardVal || 0) > 0 ? fmtInr(Number(it.outwardVal || 0)) : "—"}</td>}
                    <td className={`py-1.5 px-1.5 text-right font-bold whitespace-nowrap ${Number(it.qtyOnHand) < 0 ? "text-rose-700" : "text-indigo-950"}`}>
                      {Number(it.qtyOnHand) < 0 ? `(-)${Math.abs(Number(it.qtyOnHand))}` : String(it.qtyOnHand)} {String(it.unit)}
                      {showAltUnits && Number(it.closingAltQty || 0) > 0 && altU ? (
                        <div className={`text-[9px] inline-block mt-0.5 rounded px-1 font-normal ${it.closingAltEstimated ? "bg-amber-100 border border-amber-300 text-amber-900 font-semibold" : "text-slate-500"}`} title={it.closingAltEstimated ? "Contains system-estimated alternate balance" : "Actual dual-unit closing balance"}>
                          {Number(it.closingAltQty)} {altU}{it.closingAltEstimated ? " (Est)" : ""}
                        </div>
                      ) : null}
                    </td>
                    {!hideValue && <td className="py-1.5 px-1.5 text-right text-slate-600">{fmtInr(Number(it.avgCost || 0))}</td>}
                    {!hideValue && (
                      <td className={`py-1.5 px-1.5 text-right font-bold ${Number(it.closingValue) < 0 ? "text-rose-700" : "text-slate-900"}`}>
                        {Number(it.closingValue) < 0 ? `(-)₹${fmtInr(Number(it.closingValue))}` : `₹${fmtInr(Number(it.closingValue))}`}
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
            {searchedStockItems.length > 0 && !hideValue && (
              <tfoot className="bg-slate-900 text-white font-mono font-bold">
                <tr>
                  <td className="py-2 px-2.5 font-sans" title="Quantities across items may span different units (PCS/KGS/MTR) — refer to Valuation ₹ for consolidated total">TOTAL ({searchedStockItems.length} Items • Mixed Units)</td>
                  <td className="py-2 px-1.5 text-right">{searchedStockItems.reduce((s, it) => s + Number(it.openingQty || 0), 0).toFixed(2)}</td>
                  <td />
                  <td className="py-2 px-1.5 text-right">₹{fmtInr(searchedStockItems.reduce((s, it) => s + Number(it.openingVal || 0), 0))}</td>
                  <td className="py-2 px-1.5 text-right">{searchedStockItems.reduce((s, it) => s + Number(it.inwardQty || 0), 0).toFixed(2)}</td>
                  <td />
                  <td className="py-2 px-1.5 text-right text-emerald-300">₹{fmtInr(searchedStockItems.reduce((s, it) => s + Number(it.inwardVal || 0), 0))}</td>
                  <td className="py-2 px-1.5 text-right">{searchedStockItems.reduce((s, it) => s + Number(it.outwardQty || 0), 0).toFixed(2)}</td>
                  <td />
                  <td className="py-2 px-1.5 text-right text-sky-300">₹{fmtInr(searchedStockItems.reduce((s, it) => s + Number(it.outwardVal || 0), 0))}</td>
                  <td className="py-2 px-1.5 text-right">{searchedStockItems.reduce((s, it) => s + Number(it.qtyOnHand || 0), 0).toFixed(2)}</td>
                  <td />
                  <td className="py-2 px-1.5 text-right">₹{fmtInr(searchedStockItems.reduce((s, it) => s + Number(it.closingValue || 0), 0))}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        {monthly.length > 0 && (
          <div className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/20 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="font-bold text-xs text-slate-900">
                Stock Item Monthly Summary — {activeStockItemName || "Selected Item"} (Click any Month to filter Voucher Entries)
              </div>
              {selectedStockMonth && (
                <button
                  type="button"
                  onClick={() => setSelectedStockMonth(null)}
                  className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Show All Months
                </button>
              )}
            </div>

            {/* Data Science Unit Economics KPI Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
              <div className="rounded-lg border border-emerald-200 bg-white px-2.5 py-1.5">
                <div className="text-[10px] text-slate-500">Total Inward (Purchase)</div>
                <div className="font-mono font-bold text-emerald-700">{totInQ.toFixed(2)} • ₹{fmtInr(totInV)}</div>
                <div className="text-[9px] text-slate-400">Avg Buy: ₹{fmtInr(avgBuyRate)}</div>
              </div>
              <div className="rounded-lg border border-sky-200 bg-white px-2.5 py-1.5">
                <div className="text-[10px] text-slate-500">Total Outward (Sale)</div>
                <div className="font-mono font-bold text-sky-700">{totOutQ.toFixed(2)} • ₹{fmtInr(totOutV)}</div>
                <div className="text-[9px] text-slate-400">Avg Sale: ₹{fmtInr(avgSellRate)}</div>
              </div>
              <div className="rounded-lg border border-indigo-200 bg-white px-2.5 py-1.5">
                <div className="text-[10px] text-slate-500">Est. Gross Margin</div>
                <div className={`font-mono font-bold ${grossMarginPct >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
                  {avgSellRate > 0 && avgBuyRate > 0 ? `${grossMarginPct.toFixed(1)}%` : "—"}
                </div>
                <div className="text-[9px] text-slate-400">Unit Spread: ₹{fmtInr(avgSellRate - avgBuyRate)}</div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5">
                <div className="text-[10px] text-slate-500">Stock Entries Found</div>
                <div className="font-mono font-bold text-slate-900">{vchs.length} Vouchers</div>
                <div className="text-[9px] text-slate-400">Click row below → Open Source</div>
              </div>
            </div>

            <MonthlyBarChart
              data={monthly}
              primaryKey="inQty"
              secondaryKey="outQty"
              primaryLabel="Inwards Qty"
              secondaryLabel="Outwards Qty"
              primaryColor="#10b981"
              secondaryColor="#2563eb"
            />

            {/* Level 2: Clickable Month-wise Summary Table */}
            <div className="overflow-x-auto bg-white rounded-lg border border-slate-200">
              <table className="w-full text-[11px] font-mono">
                <thead className="bg-slate-100 border-b text-slate-700">
                  <tr>
                    <th className="py-1.5 px-2.5 text-left">Month</th>
                    <th className="py-1.5 px-2 text-right">Inward Qty</th>
                    <th className="py-1.5 px-2 text-right">Inward Val ₹</th>
                    <th className="py-1.5 px-2 text-right">Outward Qty</th>
                    <th className="py-1.5 px-2 text-right">Outward Val ₹</th>
                    <th className="py-1.5 px-2 text-right">Closing Qty</th>
                    {!hideValue && <th className="py-1.5 px-2.5 text-right">Closing Val ₹</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {monthly.map((m, idx) => {
                    const mShort = String(m.short || "");
                    const hasAct = Number(m.inQty || 0) > 0 || Number(m.outQty || 0) > 0;
                    const isSel = selectedStockMonth === mShort;
                    const pick = () => setSelectedStockMonth(isSel ? null : mShort);
                    return (
                      <tr
                        key={idx}
                        tabIndex={0}
                        onClick={pick}
                        onKeyDown={(e) => { if (e.key === "Enter") pick(); }}
                        className={`cursor-pointer hover:bg-indigo-50/70 focus:bg-indigo-50 focus:outline-none ${isSel ? "bg-indigo-100/80 font-bold" : hasAct ? "" : "text-slate-400"}`}
                      >
                        <td className="py-1 px-2.5 font-sans font-semibold">{String(m.month || mShort)}</td>
                        <td className="py-1 px-2 text-right text-emerald-700">{Number(m.inQty || 0) > 0 ? Number(m.inQty).toFixed(2) : "—"}</td>
                        <td className="py-1 px-2 text-right text-emerald-700">{Number(m.inVal || 0) > 0 ? `₹${fmtInr(Number(m.inVal))}` : "—"}</td>
                        <td className="py-1 px-2 text-right text-rose-700">{Number(m.outQty || 0) > 0 ? Number(m.outQty).toFixed(2) : "—"}</td>
                        <td className="py-1 px-2 text-right text-rose-700">{Number(m.outVal || 0) > 0 ? `₹${fmtInr(Number(m.outVal))}` : "—"}</td>
                        <td className={`py-1 px-2 text-right font-bold ${Number(m.closeQty) < 0 ? "text-rose-700" : "text-slate-900"}`}>{Number(m.closeQty || 0).toFixed(2)}</td>
                        {!hideValue && <td className="py-1 px-2.5 text-right">₹{fmtInr(Number(m.closeVal || 0))}</td>}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Level 3: Item Ledger Voucher Entries -> Click/Enter opens Level 4 Source Voucher */}
            {filteredVchs.length > 0 && (
              <div className="overflow-x-auto bg-white rounded-lg border border-slate-200">
                <div className="bg-slate-50 border-b px-2.5 py-1.5 text-[11px] font-bold text-slate-700 flex justify-between">
                  <span>
                    Item Voucher Ledger ({selectedStockMonth ? `Month: ${selectedStockMonth}` : "All Months"}) — Exact Purchase &amp; Sale Dates
                  </span>
                  <span className="text-[10px] font-normal text-indigo-700">Click / Enter row → Opens Source Voucher</span>
                </div>
                <table className="w-full text-[11px] font-mono">
                  <thead className="bg-slate-50 border-b text-slate-600">
                    <tr>
                      <th className="py-1.5 px-2 text-left">Date</th>
                      <th className="py-1.5 px-2 text-left">Party / Particulars</th>
                      <th className="py-1.5 px-2 text-left">Type / Voucher #</th>
                      <th className="py-1.5 px-2 text-right">Rate ₹</th>
                      <th className="py-1.5 px-2 text-right">In Qty / Val</th>
                      <th className="py-1.5 px-2 text-right">Out Qty / Val</th>
                      <th className="py-1.5 px-2 text-right">Closing Qty</th>
                      <th className="py-1.5 px-2 text-right">Closing Val</th>
                      <th className="py-1.5 px-2 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredVchs.map((v, i) => (
                      <tr
                        key={i}
                        tabIndex={0}
                        onClick={() => onOpenVoucher(String(v.voucherId), "alter")}
                        onKeyDown={(e) => { if (e.key === "Enter") onOpenVoucher(String(v.voucherId), "alter"); }}
                        className="hover:bg-indigo-50/70 focus:bg-indigo-50 focus:outline-none cursor-pointer"
                      >
                        <td className="py-1 px-2 whitespace-nowrap">{String(v.date)}</td>
                        <td className="py-1 px-2 font-sans">{String(v.particulars)}</td>
                        <td className="py-1 px-2 text-[#4c3cce] font-semibold">{String(v.voucherType)} {String(v.voucherNo)}</td>
                        <td className="py-1 px-2 text-right">₹{fmtInr(Number(v.rate || 0))}</td>
                        <td className="py-1 px-2 text-right text-emerald-700">
                          {Number(v.inQty) > 0 ? `${String(v.inQty)} (₹${fmtInr(Number(v.inVal || 0))})` : ""}
                        </td>
                        <td className="py-1 px-2 text-right text-rose-700">
                          {Number(v.outQty) > 0 ? `${String(v.outQty)} (₹${fmtInr(Number(v.outVal || 0))})` : ""}
                        </td>
                        <td className={`py-1 px-2 text-right font-bold ${Number(v.closeQty) < 0 ? "text-rose-700" : ""}`}>{String(v.closeQty)}</td>
                        <td className="py-1 px-2 text-right">₹{fmtInr(Number(v.closeVal))}</td>
                        <td className="py-1 px-2 text-right whitespace-nowrap font-sans" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1">
                            <button type="button" onClick={() => onOpenVoucher(String(v.voucherId), "alter")} className="rounded border border-indigo-300 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce]">Alter</button>
                            <button type="button" disabled={rowBusyId === String(v.voucherId)} onClick={() => void handleVoucherRowAction("cancel", String(v.voucherId), String(v.voucherNo || ""))} className="rounded border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-900 disabled:opacity-40">Cancel</button>
                            <button type="button" disabled={rowBusyId === String(v.voucherId)} onClick={() => void handleVoucherRowAction("delete", String(v.voucherId), String(v.voucherNo || ""))} className="rounded border border-rose-300 bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-800 disabled:opacity-40">Del</button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  if (subReport === "stock_query") {
    const q = data.stockQuery360 as Record<string, unknown> | null;
    const items = (data.stockList as Array<Record<string, unknown>>) ?? [];
    const sqQ = stockQuerySearch.trim().toLowerCase();
    const matchedQueryItems = sqQ
      ? items.filter((it) => `${it.name || ""} ${it.hsnCode || ""} ${it.sku || ""}`.toLowerCase().includes(sqQ))
      : items;
    const cappedQueryItems = matchedQueryItems.slice(0, 150);
    if (q && q.id && !cappedQueryItems.some((it) => String(it.id) === String(q.id))) {
      const sel = items.find((it) => String(it.id) === String(q.id));
      if (sel) cappedQueryItems.unshift(sel);
    }
    if (!q) {
      return (
        <div className="space-y-2 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="font-semibold text-slate-700">Select a stock item to inspect full 360° Stock Query ({matchedQueryItems.length} of {items.length} items):</div>
            <input
              value={stockQuerySearch}
              onChange={(e) => setStockQuerySearch(e.target.value)}
              placeholder="Search item / HSN / SKU..."
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] w-56"
            />
          </div>
          {matchedQueryItems.length === 0 ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-amber-900">
              No stock items found matching filter. Ensure an item exists in Stock Master or clear the search box.
            </div>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {matchedQueryItems.slice(0, 60).map((it) => (
                <button
                  key={String(it.id)}
                  type="button"
                  onClick={() => onSelectStockItem(String(it.id), String(it.name))}
                  className="rounded-lg border border-slate-300 bg-white hover:border-[#4c3cce] px-2.5 py-1 font-semibold"
                >
                  {String(it.name)} ({String(it.qtyOnHand ?? 0)} {String(it.unit ?? "")})
                </button>
              ))}
            </div>
          )}
        </div>
      );
    }
    return (
      <div className="space-y-3 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <label className="font-semibold text-slate-600">Switch Item:</label>
          <input
            value={stockQuerySearch}
            onChange={(e) => setStockQuerySearch(e.target.value)}
            placeholder="Filter items..."
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] w-44"
          />
          <select
            value={String(q.id || "")}
            onChange={(e) => {
              const found = items.find((x) => String(x.id) === e.target.value);
              if (found) onSelectStockItem(String(found.id), String(found.name));
            }}
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 font-semibold max-w-sm"
          >
            {cappedQueryItems.map((it) => (
              <option key={String(it.id)} value={String(it.id)}>
                {String(it.name)} ({String(it.qtyOnHand ?? 0)} {String(it.unit ?? "")})
              </option>
            ))}
          </select>
          <span className="text-[10px] text-slate-500">Showing {cappedQueryItems.length}/{matchedQueryItems.length} matches</span>
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 rounded-xl border border-indigo-200 bg-indigo-50/40 p-3">
          <div><div className="text-[10px] text-slate-500">Item Name</div><div className="font-bold text-slate-900">{String(q.name)}</div></div>
          <div><div className="text-[10px] text-slate-500">Group / Category</div><div className="font-semibold">{String(q.groupName)} / {String(q.categoryName)}</div></div>
          <div><div className="text-[10px] text-slate-500">Closing Balance</div><div className="font-mono font-bold">{String(q.qtyOnHand)} {String(q.unit)} • ₹{fmtInr(Number(q.closingValue))}</div></div>
          <div><div className="text-[10px] text-slate-500">Cost / Selling / Method</div><div className="font-mono">₹{fmtInr(Number(q.avgCost))} / ₹{fmtInr(Number(q.stdSellingPrice))} • {String(q.costingMethod)}</div></div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-xl border border-slate-200 p-3 space-y-1">
            <div className="font-bold text-emerald-800">Purchases History (Last: {String(q.lastPurchDate || "—")} {String(q.lastPurchParty || "")})</div>
            {((q.purchases as Array<Record<string, unknown>>) ?? []).map((p, i) => (
              <div key={i} onClick={() => onOpenVoucher(String(p.voucherId))} className="flex justify-between font-mono text-[11px] py-1 border-b border-slate-100 cursor-pointer hover:text-[#4c3cce]">
                <span className="font-sans">{String(p.date)} {String(p.party)}</span>
                <span>{String(p.qty)} @ ₹{fmtInr(Number(p.rate))}</span>
              </div>
            ))}
          </div>
          <div className="rounded-xl border border-slate-200 p-3 space-y-1">
            <div className="font-bold text-sky-800">Sales History (Last: {String(q.lastSaleDate || "—")} {String(q.lastSaleParty || "")})</div>
            {((q.sales as Array<Record<string, unknown>>) ?? []).map((s, i) => (
              <div key={i} onClick={() => onOpenVoucher(String(s.voucherId))} className="flex justify-between font-mono text-[11px] py-1 border-b border-slate-100 cursor-pointer hover:text-[#4c3cce]">
                <span className="font-sans">{String(s.date)} {String(s.party)}</span>
                <span>{String(s.qty)} @ ₹{fmtInr(Number(s.rate))}</span>
              </div>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-xl border border-slate-200 p-3 space-y-1">
            <div className="font-bold text-slate-800">Godown / Batch Details</div>
            {((q.godowns as Array<{ godown: string; batch: string; qty: number }>) ?? []).map((g, i) => (
              <div key={i} className="flex justify-between font-mono text-[11px]">
                <span className="font-sans">{g.godown} ({g.batch})</span>
                <span className="font-bold">{g.qty} {String(q.unit)}</span>
              </div>
            ))}
          </div>
          <div className="rounded-xl border border-slate-200 p-3 space-y-1">
            <div className="font-bold text-slate-800">Items of Same Category</div>
            {((q.sameCategoryItems as Array<Record<string, unknown>>) ?? []).map((sc, i) => (
              <div key={i} onClick={() => onSelectStockItem(String(sc.id), String(sc.name))} className="flex justify-between font-mono text-[11px] cursor-pointer hover:text-[#4c3cce]">
                <span className="font-sans truncate">{String(sc.name)}</span>
                <span>{String(sc.qtyOnHand)} • ₹{fmtInr(Number(sc.avgCost))}</span>
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (subReport === "movement_analysis" || subReport === "ageing_analysis" || subReport === "cost_estimation") {
    const items = (data.stockList as Array<Record<string, unknown>>) ?? [];
    const stQ = stockSearch.trim().toLowerCase();
    const filteredItems = stQ
      ? items.filter((it) => `${it.name || ""} ${it.hsnCode || ""} ${it.sku || ""}`.toLowerCase().includes(stQ))
      : items;
    const totalPages = Math.max(1, Math.ceil(filteredItems.length / STOCK_PAGE_SIZE));
    const safePage = Math.min(stockPage, totalPages - 1);
    const pagedItems = filteredItems.slice(safePage * STOCK_PAGE_SIZE, (safePage + 1) * STOCK_PAGE_SIZE);
    const pagerBar = (
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-slate-600">
            Showing {pagedItems.length} of {filteredItems.length} items (Page {safePage + 1}/{totalPages})
          </span>
          <input
            value={stockSearch}
            onChange={(e) => { setStockSearch(e.target.value); setStockPage(0); }}
            placeholder="Search item / HSN / SKU..."
            className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px] w-48"
          />
        </div>
        <div className="inline-flex items-center gap-1">
          <button type="button" disabled={safePage <= 0} onClick={() => setStockPage((p) => Math.max(0, p - 1))} className="rounded border border-slate-300 bg-white px-2 py-0.5 disabled:opacity-40">← Prev</button>
          <button type="button" disabled={safePage >= totalPages - 1} onClick={() => setStockPage((p) => Math.min(totalPages - 1, p + 1))} className="rounded border border-slate-300 bg-white px-2 py-0.5 disabled:opacity-40">Next →</button>
        </div>
      </div>
    );
    if (subReport === "ageing_analysis") {
      return (
        <div className="space-y-2">
          {pagerBar}
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-[11px] font-mono">
              <thead className="bg-slate-100 border-b text-slate-700">
                <tr>
                  <th className="py-2 px-3 text-left font-sans">Particulars</th>
                  <th className="py-2 px-2 text-right">Total Qty</th>
                  <th className="py-2 px-2 text-right">&lt; 45 days</th>
                  <th className="py-2 px-2 text-right">45–90 days</th>
                  <th className="py-2 px-2 text-right">90–180 days</th>
                  <th className="py-2 px-2 text-right">&gt; 180 days</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {pagedItems.length === 0 ? (
                  <tr><td colSpan={6} className="py-6 text-center text-slate-400 font-sans">No stock items found in selected entity/period.</td></tr>
                ) : pagedItems.map((it) => {
                  const ag = (it.ageing as Record<string, number>) ?? {};
                  return (
                    <tr key={String(it.id)} onClick={() => onSelectStockItem(String(it.id), String(it.name))} className="hover:bg-slate-50 cursor-pointer">
                      <td className="py-1.5 px-3 font-sans font-semibold">{String(it.name)}</td>
                      <td className={`py-1.5 px-2 text-right font-bold ${Number(it.qtyOnHand) < 0 ? "text-rose-700" : ""}`}>{String(it.qtyOnHand)}</td>
                      <td className="py-1.5 px-2 text-right">{ag.b0Qty || 0}{!hideValue && ag.b0Val ? ` (₹${fmtInr(ag.b0Val)})` : ""}</td>
                      <td className="py-1.5 px-2 text-right">{ag.b1Qty || 0}{!hideValue && ag.b1Val ? ` (₹${fmtInr(ag.b1Val)})` : ""}</td>
                      <td className="py-1.5 px-2 text-right">{ag.b2Qty || 0}{!hideValue && ag.b2Val ? ` (₹${fmtInr(ag.b2Val)})` : ""}</td>
                      <td className="py-1.5 px-2 text-right text-amber-800">{ag.b3Qty || 0}{!hideValue && ag.b3Val ? ` (₹${fmtInr(ag.b3Val)})` : ""}</td>
                    </tr>
                  );
                })}
              </tbody>
              {filteredItems.length > 0 && (
                <tfoot className="bg-slate-900 text-white font-bold">
                  <tr>
                    <td className="py-2 px-3 font-sans" title="Quantities across items may span different units (PCS/KGS/MTR)">TOTAL ({filteredItems.length} Items • Mixed Units)</td>
                    <td className="py-2 px-2 text-right">{filteredItems.reduce((s, it) => s + Number(it.qtyOnHand || 0), 0).toFixed(2)}</td>
                    <td className="py-2 px-2 text-right">{filteredItems.reduce((s, it) => s + Number(((it.ageing as Record<string, number>)?.b0Qty) || 0), 0).toFixed(2)}</td>
                    <td className="py-2 px-2 text-right">{filteredItems.reduce((s, it) => s + Number(((it.ageing as Record<string, number>)?.b1Qty) || 0), 0).toFixed(2)}</td>
                    <td className="py-2 px-2 text-right">{filteredItems.reduce((s, it) => s + Number(((it.ageing as Record<string, number>)?.b2Qty) || 0), 0).toFixed(2)}</td>
                    <td className="py-2 px-2 text-right">{filteredItems.reduce((s, it) => s + Number(((it.ageing as Record<string, number>)?.b3Qty) || 0), 0).toFixed(2)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
      );
    }
    return (
      <div className="space-y-2">
        {pagerBar}
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-[11px] font-mono">
            <thead className="bg-slate-100 border-b text-slate-700">
              <tr>
                <th className="py-2 px-3 text-left font-sans">Item (HSN / GST%)</th>
                <th className="py-2 px-2 text-right">In Qty</th>
                <th className="py-2 px-2 text-right">In Eff. Rate</th>
                <th className="py-2 px-2 text-right">In Value (₹)</th>
                <th className="py-2 px-2 text-right">Out Qty</th>
                <th className="py-2 px-2 text-right">Out Eff. Rate</th>
                <th className="py-2 px-3 text-right">Out Value (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pagedItems.length === 0 ? (
                <tr><td colSpan={7} className="py-6 text-center text-slate-400 font-sans">No stock items found.</td></tr>
              ) : pagedItems.map((it) => (
                <tr key={String(it.id)} onClick={() => onSelectStockItem(String(it.id), String(it.name))} className="hover:bg-slate-50 cursor-pointer">
                  <td className="py-1.5 px-3 font-sans font-semibold">{String(it.name)} <span className="text-[10px] text-rose-700">{String(it.hsnCode)} • {String(it.gstRate)}%</span></td>
                  <td className="py-1.5 px-2 text-right">{String(it.inwardQty)}</td>
                  <td className="py-1.5 px-2 text-right">{fmtInr(Number(it.inwardEffRate))}</td>
                  <td className="py-1.5 px-2 text-right">{fmtInr(Number(it.inwardVal))}</td>
                  <td className="py-1.5 px-2 text-right">{String(it.outwardQty)}</td>
                  <td className="py-1.5 px-2 text-right">{fmtInr(Number(it.outwardEffRate))}</td>
                  <td className="py-1.5 px-3 text-right font-bold">{fmtInr(Number(it.outwardVal))}</td>
                </tr>
              ))}
            </tbody>
            {filteredItems.length > 0 && (
              <tfoot className="bg-slate-900 text-white font-bold">
                <tr>
                  <td className="py-2 px-3 font-sans">TOTAL ({filteredItems.length} Items)</td>
                  <td className="py-2 px-2 text-right">{filteredItems.reduce((s, it) => s + Number(it.inwardQty || 0), 0).toFixed(2)}</td>
                  <td />
                  <td className="py-2 px-2 text-right text-emerald-300">₹{fmtInr(filteredItems.reduce((s, it) => s + Number(it.inwardVal || 0), 0))}</td>
                  <td className="py-2 px-2 text-right">{filteredItems.reduce((s, it) => s + Number(it.outwardQty || 0), 0).toFixed(2)}</td>
                  <td />
                  <td className="py-2 px-3 text-right text-sky-300">₹{fmtInr(filteredItems.reduce((s, it) => s + Number(it.outwardVal || 0), 0))}</td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </div>
    );
  }

  if (subReport === "exceptions") {
    const counts = (data.counts as Record<string, number>) ?? {};
    const listMap: Record<typeof excTab, Array<Record<string, unknown>>> = {
      optional: (data.optionalVouchers as Array<Record<string, unknown>>) ?? [],
      cancelled: (data.cancelledVouchers as Array<Record<string, unknown>>) ?? [],
      postDated: (data.postDatedVouchers as Array<Record<string, unknown>>) ?? [],
      negativeLedgers: (data.negativeLedgers as Array<Record<string, unknown>>) ?? [],
      negativeStock: (data.negativeStock as Array<Record<string, unknown>>) ?? [],
      overdueReceivables: (data.overdueReceivables as Array<Record<string, unknown>>) ?? [],
      overduePayables: (data.overduePayables as Array<Record<string, unknown>>) ?? [],
    };
    const activeRows = listMap[excTab] ?? [];
    return (
      <div className="space-y-3">
        <div className="flex flex-wrap gap-1.5 text-[11px]">
          {[
            { k: "optional", label: `Optional (${counts.optional || 0})` },
            { k: "cancelled", label: `Cancelled (${counts.cancelled || 0})` },
            { k: "postDated", label: `Post-Dated (${counts.postDated || 0})` },
            { k: "negativeLedgers", label: `Negative Ledgers (${counts.negativeLedgers || 0})` },
            { k: "negativeStock", label: `Negative Stock (${counts.negativeStock || 0})` },
            { k: "overdueReceivables", label: `Overdue Recv (${counts.overdueReceivables || 0})` },
            { k: "overduePayables", label: `Overdue Pay (${counts.overduePayables || 0})` },
          ].map((b) => (
            <button
              key={b.k}
              type="button"
              onClick={() => setExcTab(b.k as typeof excTab)}
              className={`rounded-lg px-2.5 py-1.5 font-semibold border ${excTab === b.k ? "bg-rose-600 text-white border-rose-600" : "bg-white text-slate-700 border-slate-300"}`}
            >
              {b.label}
            </button>
          ))}
        </div>
        <div className="overflow-x-auto rounded-xl border border-slate-200">
          <table className="w-full text-xs">
            <tbody className="divide-y divide-slate-100">
              {activeRows.length === 0 ? (
                <tr><td colSpan={3} className="py-8 text-center text-slate-500"><div className="inline-flex items-center justify-center gap-1.5"><CheckCircle2 className="h-4 w-4 text-emerald-600" /> Zero exceptions found in this category.</div></td></tr>
              ) : (
                activeRows.map((r, i) => (
                  <tr
                    key={i}
                    onClick={() => {
                      if (excTab === "negativeStock") {
                        onSelectStockItem(String(r.id || ""), String(r.name || ""));
                      } else if (excTab === "negativeLedgers" && onDrillDown) {
                        onDrillDown({ title: String(r.name || "Ledger"), mode: "ACCOUNT", accountId: r.id ? String(r.id) : undefined, accountName: String(r.name || "") });
                      } else if (r.id) {
                        onOpenVoucher(String(r.id));
                      } else if (r.partyName && onDrillDown) {
                        onDrillDown({ title: String(r.partyName), mode: "ACCOUNT", accountName: String(r.partyName) });
                      }
                    }}
                    className="hover:bg-rose-50/40 cursor-pointer"
                  >
                    <td className="py-2 px-3 font-semibold underline decoration-rose-300 underline-offset-2">{String(r.partyName || r.name || r.voucherNumber)}</td>
                    <td className="py-2 px-3 font-mono text-[11px]">{String(r.postingDate || r.hsnCode || r.groupName || "")}</td>
                    <td className="py-2 px-3 text-right font-mono font-bold text-rose-700">
                      {r.totalAmount !== undefined ? `₹${fmtInr(Number(r.totalAmount))}` : r.qty !== undefined ? `${r.qty} ${String(r.unit || "")}` : `₹${fmtInr(Number(r.balance || 0))}`}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (subReport === "data_analysis") {
    const procedures = (data.procedures as Array<Record<string, unknown>>) ?? [];
    const active = procedures.find((p) => p.key === selectedProcedure) ?? procedures[0];
    return (
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
        <div className="rounded-xl border border-slate-200 overflow-hidden">
          <div className="px-3 py-2 bg-slate-100 font-bold text-slate-800">15 Data Analysis Audit Procedures</div>
          <div className="divide-y divide-slate-100 max-h-[420px] overflow-y-auto">
            {procedures.map((p) => (
              <button
                key={String(p.key)}
                type="button"
                onClick={() => setSelectedProcedure(String(p.key))}
                className={`w-full px-3 py-2 flex items-center justify-between text-left hover:bg-indigo-50/60 ${active?.key === p.key ? "bg-indigo-50 font-bold text-[#4c3cce]" : ""}`}
              >
                <span className="truncate">{String(p.title)}</span>
                <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px]">{String(p.count || 0)}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="md:col-span-2 rounded-xl border border-slate-200 p-3 space-y-2 overflow-auto max-h-[460px]">
          <div className="font-bold text-slate-900 flex items-center gap-1.5">
            <ShieldAlert className="h-4 w-4 text-[#4c3cce]" />
            {String(active?.title || "Select Procedure")}
          </div>
          {active?.key === "coa_verification" ? (
            <div className="space-y-2 text-[11px]">
              <div><strong>Accounts Squared-Off During Year:</strong> {((active.squaredOff as unknown[]) ?? []).length}</div>
              <div><strong>Not Used Ledgers:</strong> {((active.notUsed as unknown[]) ?? []).length}</div>
              <div><strong>Used Only in Current Year:</strong> {((active.usedOnlyCurrent as unknown[]) ?? []).length}</div>
            </div>
          ) : (
            <pre className="text-[11px] bg-slate-50 border border-slate-200 rounded-lg p-2.5 overflow-x-auto max-h-80">
              {JSON.stringify((active?.rows ?? active?.highest ?? []) as unknown[], null, 2)}
            </pre>
          )}
        </div>
      </div>
    );
  }

  // Voucher Verification
  const summary = (data.summary as Record<string, number>) ?? {};
  const vList = (data.vouchers as Array<Record<string, unknown>>) ?? [];
  return (
    <div className="space-y-4 text-xs">
      <DualAnomalyMonitorPanel
        tenantId={tenantId}
        role="AUDIT"
        onOpenVoucher={onOpenVoucher}
      />
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        {[
          { l: "Total Vouchers", v: summary.total || 0 },
          { l: "Sampled", v: `${summary.sampled || 0} (${summary.sampledPct || 0}%)` },
          { l: "Verified", v: summary.verified || 0 },
          { l: "Internal Obs Pending", v: summary.intPending || 0 },
          { l: "Altered / Re-verify", v: summary.altered || 0 },
        ].map((k) => (
          <div key={k.l} className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
            <div className="text-[10px] text-slate-500">{k.l}</div>
            <div className="font-mono text-sm font-bold">{k.v}</div>
          </div>
        ))}
      </div>
      <div className="flex items-center gap-2">
        <input
          value={auditNoteInput}
          onChange={(e) => setAuditNoteInput(e.target.value)}
          placeholder="Optional audit note before clicking Verify / Flag..."
          className="flex-1 rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
        />
      </div>
      <div className="overflow-x-auto rounded-xl border border-slate-200">
        <table className="w-full text-[11px]">
          <thead className="bg-slate-100 border-b text-slate-700">
            <tr>
              <th className="py-2 px-2 text-left">Date / No</th>
              <th className="py-2 px-2 text-left">Party / Type</th>
              <th className="py-2 px-2 text-right">Amount (₹)</th>
              <th className="py-2 px-2 text-left">Audit Status</th>
              <th className="py-2 px-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {vList.map((v) => (
              <tr key={String(v.id)} className="hover:bg-slate-50">
                <td
                  onClick={() => onOpenVoucher(String(v.id))}
                  className="py-1.5 px-2 font-mono text-[#4c3cce] hover:underline cursor-pointer"
                  title="Open Voucher"
                >
                  {String(v.postingDate)} • {String(v.voucherNumber)}
                </td>
                <td className="py-1.5 px-2 font-semibold">{String(v.partyName || v.voucherType)}</td>
                <td className="py-1.5 px-2 text-right font-mono">{fmtInr(Number(v.totalAmount))}</td>
                <td className="py-1.5 px-2">
                  <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${v.auditStatus === "VERIFIED" ? "bg-emerald-100 text-emerald-800" : v.auditStatus === "INTERNAL_OBS_PENDING" ? "bg-amber-100 text-amber-800" : "bg-slate-100 text-slate-600"}`}>
                    {String(v.auditStatus)}
                  </span>
                  {v.isManuallySampled ? <span className="ml-1 rounded bg-indigo-100 text-[#4c3cce] px-1 text-[9px] font-bold">SAMPLED</span> : null}
                </td>
                <td className="py-1.5 px-2 text-right whitespace-nowrap space-x-1">
                  <button type="button" onClick={() => onOpenVoucher(String(v.id), "alter")} className="rounded border border-indigo-300 bg-indigo-50 text-[#4c3cce] px-1.5 py-0.5 font-semibold">Alter</button>
                  <button type="button" onClick={() => void mutateAudit([String(v.id)], "VERIFIED")} className="rounded bg-emerald-600 text-white px-2 py-0.5 font-semibold">Verify</button>
                  <button type="button" onClick={() => void mutateAudit([String(v.id)], "INTERNAL_OBS_PENDING")} className="rounded bg-amber-500 text-white px-2 py-0.5 font-semibold">Obs</button>
                  <button type="button" onClick={() => void mutateAudit([String(v.id)], undefined, !v.isManuallySampled)} className="rounded border border-indigo-300 text-[#4c3cce] px-2 py-0.5 font-semibold">{v.isManuallySampled ? "Unsample" : "Sample"}</button>
                  <button type="button" disabled={rowBusyId === String(v.id)} onClick={() => void handleVoucherRowAction("cancel", String(v.id), String(v.voucherNumber || ""))} className="rounded border border-orange-300 bg-orange-50 text-orange-900 px-1.5 py-0.5 font-semibold disabled:opacity-40">Cancel</button>
                  <button type="button" disabled={rowBusyId === String(v.id)} onClick={() => void handleVoucherRowAction("delete", String(v.id), String(v.voucherNumber || ""))} className="rounded border border-rose-300 bg-rose-50 text-rose-800 px-1.5 py-0.5 font-semibold disabled:opacity-40">Del</button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {vList.length === 0 && (
        <div className="text-center text-slate-500 py-4 flex items-center justify-center gap-1"><AlertTriangle className="h-3.5 w-3.5" /> No vouchers found for selected period.</div>
      )}
    </div>
  );
}
