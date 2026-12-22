"use client";

import { useMemo, useState } from "react";
import {
  Activity,
  BookOpen,
  ClipboardList,
  Download,
  History,
  Package,
  TrendingUp,
} from "lucide-react";
import type { Entity, GlAccount, InventoryItem, InventoryMovement, Voucher } from "@/db/schema";

interface FinancialsAndRegistersPanelProps {
  mode: "financials" | "registers" | "stock_costing";
  entities: Entity[];
  selectedEntityId: string;
  onSelectEntityId: (id: string) => void;
  vouchers: Voucher[];
  accounts: GlAccount[];
  items: InventoryItem[];
  movements: InventoryMovement[];
  netProfit?: number;
  revenue?: number;
  expenses?: number;
  cashClosing?: number;
  editLogEnabled?: boolean;
}

type FinancialSubTab = "cashflow" | "working_capital" | "pnl_bs" | "edit_log";
type RegisterSubTab = "purchase" | "sales" | "journal" | "credit_note" | "debit_note" | "stock";

function fmt(n: number) {
  return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function downloadCsv(filename: string, headers: string[], rows: Array<Array<string | number>>) {
  const esc = (v: string | number) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const csv = [headers.map(esc).join(","), ...rows.map((r) => r.map(esc).join(","))].join("\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function FinancialsAndRegistersPanel({
  mode,
  entities,
  selectedEntityId,
  onSelectEntityId,
  vouchers,
  accounts,
  items,
  movements,
  netProfit = 0,
  revenue = 0,
  expenses = 0,
  cashClosing = 0,
  editLogEnabled = true,
}: FinancialsAndRegistersPanelProps) {
  const [finTab, setFinTab] = useState<FinancialSubTab>("cashflow");
  const [regTab, setRegTab] = useState<RegisterSubTab>("purchase");
  const [regSearch, setRegSearch] = useState("");

  const entityVouchers = useMemo(() => {
    if (!selectedEntityId || selectedEntityId === "ALL") return vouchers;
    return vouchers.filter((v) => v.entity_id === selectedEntityId);
  }, [vouchers, selectedEntityId]);

  const entityItems = useMemo(() => {
    if (!selectedEntityId || selectedEntityId === "ALL") return items;
    return items.filter((i) => i.entity_id === selectedEntityId);
  }, [items, selectedEntityId]);

  const entityMovements = useMemo(() => {
    if (!selectedEntityId || selectedEntityId === "ALL") return movements;
    return movements.filter((m) => m.entity_id === selectedEntityId);
  }, [movements, selectedEntityId]);

  const finStats = useMemo(() => {
    const salesTotal = entityVouchers.filter((v) => v.voucher_type === "SALES").reduce((s, v) => s + Number(v.total_amount || 0), 0);
    const purchTotal = entityVouchers.filter((v) => v.voucher_type === "PURCHASE").reduce((s, v) => s + Number(v.total_amount || 0), 0);
    const receivables = entityVouchers
      .filter((v) => v.voucher_type === "SALES")
      .reduce((s, v) => s + Math.max(0, Number(v.total_amount || 0) - Number(v.paid_amount || 0)), 0);
    const payables = entityVouchers
      .filter((v) => v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE")
      .reduce((s, v) => s + Math.max(0, Number(v.total_amount || 0) - Number(v.paid_amount || 0)), 0);
    const stockValuation = entityItems.reduce((s, i) => s + Number(i.qty_on_hand || 0) * Number(i.avg_cost || 0), 0);
    const bankOpening = accounts
      .filter((a) => (!selectedEntityId || selectedEntityId === "ALL" || a.entity_id === selectedEntityId) && a.account_group === "ASSET" && /bank|cash/i.test(`${a.name} ${a.sub_group ?? ""}`))
      .reduce((s, a) => s + Number(a.opening_balance || 0), 0);

    const operatingInflow = salesTotal - receivables;
    const operatingOutflow = purchTotal - payables;
    const netOperatingCash = operatingInflow - operatingOutflow;
    const workingCapital = receivables + stockValuation + Math.max(0, bankOpening + cashClosing) - payables;
    const currentRatio = payables > 0 ? (receivables + stockValuation + Math.max(0, bankOpening + cashClosing)) / payables : 2.5;
    const dsoDays = salesTotal > 0 ? Math.round((receivables / salesTotal) * 365) : 0;
    const dpoDays = purchTotal > 0 ? Math.round((payables / purchTotal) * 365) : 0;

    return {
      salesTotal,
      purchTotal,
      receivables,
      payables,
      stockValuation,
      bankOpening,
      operatingInflow,
      operatingOutflow,
      netOperatingCash,
      workingCapital,
      currentRatio,
      dsoDays,
      dpoDays,
    };
  }, [entityVouchers, entityItems, accounts, selectedEntityId, cashClosing]);

  const regFiltered = useMemo(() => {
    const q = regSearch.trim().toLowerCase();
    const matchQ = (v: Voucher) =>
      !q ||
      v.voucher_number.toLowerCase().includes(q) ||
      (v.party_name || "").toLowerCase().includes(q) ||
      (v.narration || "").toLowerCase().includes(q) ||
      (v.supplier_invoice_no || "").toLowerCase().includes(q);

    if (regTab === "purchase") return entityVouchers.filter((v) => v.voucher_type === "PURCHASE" && matchQ(v));
    if (regTab === "sales") return entityVouchers.filter((v) => v.voucher_type === "SALES" && matchQ(v));
    if (regTab === "journal") return entityVouchers.filter((v) => ["JOURNAL", "BANK", "EXPENSE", "CONTRA"].includes(v.voucher_type) && matchQ(v));
    if (regTab === "credit_note") {
      return entityVouchers.filter(
        (v) => (v.voucher_type === "CREDIT_NOTE" || /credit\s*note|\bcn\b/i.test(`${v.voucher_number} ${v.narration}`)) && matchQ(v)
      );
    }
    if (regTab === "debit_note") {
      return entityVouchers.filter(
        (v) => (v.voucher_type === "DEBIT_NOTE" || /debit\s*note|\bdn\b/i.test(`${v.voucher_number} ${v.narration}`)) && matchQ(v)
      );
    }
    return [];
  }, [entityVouchers, regTab, regSearch]);

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            {mode === "financials" && <TrendingUp className="h-4 w-4 text-[#4c3cce]" />}
            {mode === "registers" && <ClipboardList className="h-4 w-4 text-[#4c3cce]" />}
            {mode === "stock_costing" && <Package className="h-4 w-4 text-[#4c3cce]" />}
            {mode === "financials"
              ? "Financials — Cash Flow, Working Capital & Edit Log"
              : mode === "registers"
                ? "Statutory & Day-Book Registers (Purchase / Sales / JV / CN / DN / Stock)"
                : "Stock Analysis, Movement & Costing"}
          </h2>
          <p className="text-xs text-slate-500">
            {mode === "financials"
              ? "Indirect & Operating Cash Flow • Working Capital Ratios • P&L • MCA Rule 11(g) Audit Edit Log"
              : mode === "registers"
                ? "Instant filterable registers with Party Bill Date, Voucher No, GST Breakup & Excel/CSV Export"
                : "Item-wise Inward/Outward Velocity, Closing Valuation, Costing Deviations & Margin Analysis"}
          </p>
        </div>
        <select
          value={selectedEntityId}
          onChange={(e) => onSelectEntityId(e.target.value)}
          className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-800"
        >
          <option value="ALL">All Linked Companies ({entities.length})</option>
          {entities.map((e) => (
            <option key={e.id} value={e.id}>
              {e.company_code} — {e.name}
            </option>
          ))}
        </select>
      </div>

      {/* ==================== 1. FINANCIALS HUB ==================== */}
      {mode === "financials" && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-2 shadow-sm flex flex-wrap gap-1.5 text-xs">
            {(
              [
                ["cashflow", "Cash Flow Statement", Activity],
                ["working_capital", "Working Capital & Ratios", TrendingUp],
                ["pnl_bs", "Profit & Loss Snapshot", BookOpen],
                ["edit_log", "Audit Edit Log (Rule 11(g))", History],
              ] as const
            ).map(([id, label, Icon]) => (
              <button
                key={id}
                type="button"
                onClick={() => setFinTab(id)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 font-semibold transition ${
                  finTab === id ? "bg-[#4c3cce] text-white shadow-sm" : "text-slate-600 hover:bg-slate-100"
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
                {label}
              </button>
            ))}
          </div>

          {finTab === "cashflow" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5">
                  <div className="text-[10px] font-bold text-emerald-700 uppercase">Cash Inflow (Collected)</div>
                  <div className="text-lg font-extrabold font-mono text-emerald-800 mt-1">₹{fmt(finStats.operatingInflow)}</div>
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50/70 p-3.5">
                  <div className="text-[10px] font-bold text-rose-700 uppercase">Cash Outflow (Paid)</div>
                  <div className="text-lg font-extrabold font-mono text-rose-800 mt-1">₹{fmt(finStats.operatingOutflow)}</div>
                </div>
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5">
                  <div className="text-[10px] font-bold text-[#4c3cce] uppercase">Net Operating Cash Flow</div>
                  <div className="text-lg font-extrabold font-mono text-[#4c3cce] mt-1">₹{fmt(finStats.netOperatingCash)}</div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                  <div className="text-[10px] font-bold text-slate-500 uppercase">Closing Cash &amp; Bank</div>
                  <div className="text-lg font-extrabold font-mono text-slate-900 mt-1">₹{fmt(finStats.bankOpening + cashClosing)}</div>
                </div>
              </div>
            </div>
          )}

          {finTab === "working_capital" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm grid grid-cols-1 sm:grid-cols-5 gap-3 text-xs">
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5">
                <div className="text-[10px] font-bold text-[#4c3cce] uppercase">Net Working Capital</div>
                <div className="text-lg font-extrabold font-mono text-[#4c3cce] mt-1">₹{fmt(finStats.workingCapital)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Current Ratio</div>
                <div className="text-lg font-extrabold font-mono text-slate-900 mt-1">{finStats.currentRatio.toFixed(2)}x</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Debtors Days (DSO)</div>
                <div className="text-lg font-extrabold font-mono text-slate-900 mt-1">{finStats.dsoDays} Days</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Creditors Days (DPO)</div>
                <div className="text-lg font-extrabold font-mono text-slate-900 mt-1">{finStats.dpoDays} Days</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Stock in Hand</div>
                <div className="text-lg font-extrabold font-mono text-slate-900 mt-1">₹{fmt(finStats.stockValuation)}</div>
              </div>
            </div>
          )}

          {finTab === "pnl_bs" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Total Revenue / Sales</div>
                <div className="text-xl font-extrabold font-mono text-slate-900 mt-1">₹{fmt(revenue)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Total Direct &amp; Indirect Expenses</div>
                <div className="text-xl font-extrabold font-mono text-rose-700 mt-1">₹{fmt(expenses)}</div>
              </div>
              <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                <div className="text-[10px] font-bold text-emerald-700 uppercase">Net Profit / (Loss)</div>
                <div className="text-xl font-extrabold font-mono text-emerald-800 mt-1">₹{fmt(netProfit)}</div>
              </div>
            </div>
          )}

          {finTab === "edit_log" && (
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-3 text-xs">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">MCA Rule 11(g) Audit Trail &amp; Edit Log</h3>
                  <p className="text-slate-500">
                    Status: {editLogEnabled ? "ACTIVE — Every Voucher Creation & Alteration Timestamped" : "Optional Edit Log OFF (Turn ON in F11 Features)"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    downloadCsv(
                      "audit-edit-log.csv",
                      ["Voucher No", "Type", "Posting Date", "Party", "Amount", "Status", "Created By", "Timestamp"],
                      entityVouchers.map((v) => [
                        v.voucher_number,
                        v.voucher_type,
                        v.posting_date,
                        v.party_name || "",
                        v.total_amount,
                        v.status,
                        v.created_by || "system",
                        v.created_at ? new Date(v.created_at).toISOString() : "",
                      ])
                    )
                  }
                  className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white"
                >
                  <Download className="h-3.5 w-3.5" /> Export Audit Log CSV
                </button>
              </div>
              <div className="overflow-x-auto border border-slate-200 rounded-xl max-h-80">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                    <tr>
                      <th className="px-3 py-2">Voucher No.</th>
                      <th className="px-3 py-2">Type</th>
                      <th className="px-3 py-2">Party</th>
                      <th className="px-3 py-2 text-right">Amount ₹</th>
                      <th className="px-3 py-2">User / Actor</th>
                      <th className="px-3 py-2">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {entityVouchers.slice(0, 50).map((v) => (
                      <tr key={v.id} className="hover:bg-slate-50">
                        <td className="px-3 py-2 font-mono font-bold text-[#4c3cce]">{v.voucher_number}</td>
                        <td className="px-3 py-2 font-semibold">{v.voucher_type}</td>
                        <td className="px-3 py-2">{v.party_name || "—"}</td>
                        <td className="px-3 py-2 text-right font-mono">₹{fmt(Number(v.total_amount || 0))}</td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-600">{v.created_by || "system"}</td>
                        <td className="px-3 py-2 font-mono text-[11px] text-slate-500">
                          {v.created_at ? new Date(v.created_at).toLocaleString("en-IN") : v.posting_date}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ==================== 2. ALL REGISTERS ==================== */}
      {mode === "registers" && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-xl p-3 shadow-sm flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ["purchase", "Purchase Register"],
                  ["sales", "Sales Register"],
                  ["journal", "Journal & Bank Register"],
                  ["credit_note", "Credit Note Register"],
                  ["debit_note", "Debit Note Register"],
                  ["stock", "Stock Register"],
                ] as const
              ).map(([id, label]) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => setRegTab(id)}
                  className={`rounded-lg px-3 py-1.5 font-semibold transition ${
                    regTab === id ? "bg-[#4c3cce] text-white" : "text-slate-600 hover:bg-slate-100"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="flex gap-2">
              <input
                value={regSearch}
                onChange={(e) => setRegSearch(e.target.value)}
                placeholder="Search party, bill no..."
                className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
              />
              <button
                type="button"
                onClick={() =>
                  regTab === "stock"
                    ? downloadCsv(
                        "stock-register.csv",
                        ["SKU", "Item Name", "HSN", "Qty On Hand", "Unit", "Avg Cost", "Valuation"],
                        entityItems.map((i) => [
                          i.sku,
                          i.name,
                          i.hsn_code,
                          i.qty_on_hand,
                          i.unit,
                          i.avg_cost,
                          (Number(i.qty_on_hand || 0) * Number(i.avg_cost || 0)).toFixed(2),
                        ])
                      )
                    : downloadCsv(
                        `${regTab}-register.csv`,
                        ["Date", "Voucher No", "Party Bill No", "Party", "GSTIN", "Taxable", "GST", "Total"],
                        regFiltered.map((v) => [
                          v.posting_date,
                          v.voucher_number,
                          v.supplier_invoice_no || "",
                          v.party_name || "",
                          v.party_gstin || "",
                          v.taxable_amount,
                          v.gst_amount,
                          v.total_amount,
                        ])
                      )
                }
                className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 font-semibold text-white"
              >
                <Download className="h-3.5 w-3.5" /> Export CSV
              </button>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-hidden">
            {regTab === "stock" ? (
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                  <tr>
                    <th className="px-4 py-2.5">SKU Code</th>
                    <th className="px-4 py-2.5">Stock Item</th>
                    <th className="px-4 py-2.5">HSN</th>
                    <th className="px-4 py-2.5 text-right">Closing Qty</th>
                    <th className="px-4 py-2.5 text-right">Std / Avg Cost ₹</th>
                    <th className="px-4 py-2.5 text-right">Closing Value ₹</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {entityItems.map((it) => (
                    <tr key={it.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-mono font-bold text-[#4c3cce]">{it.sku}</td>
                      <td className="px-4 py-2.5 font-semibold text-slate-900">{it.name}</td>
                      <td className="px-4 py-2.5 font-mono text-slate-600">{it.hsn_code} ({it.gst_rate}%)</td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold">{it.qty_on_hand} {it.unit}</td>
                      <td className="px-4 py-2.5 text-right font-mono">₹{fmt(Number(it.avg_cost || 0))}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold">₹{fmt(Number(it.qty_on_hand || 0) * Number(it.avg_cost || 0))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                  <tr>
                    <th className="px-4 py-2.5">Date</th>
                    <th className="px-4 py-2.5">Voucher / Bill No.</th>
                    <th className="px-4 py-2.5">Party Name</th>
                    <th className="px-4 py-2.5">GSTIN</th>
                    <th className="px-4 py-2.5 text-right">Taxable ₹</th>
                    <th className="px-4 py-2.5 text-right">GST ₹</th>
                    <th className="px-4 py-2.5 text-right">Net Total ₹</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {regFiltered.length === 0 ? (
                    <tr><td colSpan={7} className="px-4 py-6 text-center text-slate-400">No entries match this register yet.</td></tr>
                  ) : (
                    regFiltered.map((v) => (
                      <tr key={v.id} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 font-mono text-slate-600">{v.supplier_invoice_date || v.posting_date}</td>
                        <td className="px-4 py-2.5 font-mono font-bold text-[#4c3cce]">
                          {v.voucher_number} {v.supplier_invoice_no ? `(${v.supplier_invoice_no})` : ""}
                        </td>
                        <td className="px-4 py-2.5 font-semibold text-slate-900">{v.party_name || "Cash / Internal"}</td>
                        <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500">{v.party_gstin || "—"}</td>
                        <td className="px-4 py-2.5 text-right font-mono">₹{fmt(Number(v.taxable_amount || 0))}</td>
                        <td className="px-4 py-2.5 text-right font-mono">₹{fmt(Number(v.gst_amount || 0))}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold">₹{fmt(Number(v.total_amount || 0))}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}

      {/* ==================== 3. STOCK ANALYSIS & COSTING ==================== */}
      {mode === "stock_costing" && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5">
              <div className="text-[10px] font-bold text-[#4c3cce] uppercase">Total Stock Valuation</div>
              <div className="text-lg font-extrabold font-mono text-[#4c3cce] mt-1">₹{fmt(finStats.stockValuation)}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <div className="text-[10px] font-bold text-slate-500 uppercase">Active SKUs</div>
              <div className="text-lg font-extrabold font-mono text-slate-900 mt-1">{entityItems.length}</div>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3.5">
              <div className="text-[10px] font-bold text-emerald-700 uppercase">Inward Movements</div>
              <div className="text-lg font-extrabold font-mono text-emerald-800 mt-1">
                {entityMovements.filter((m) => m.movement_type === "INWARD").length}
              </div>
            </div>
            <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3.5">
              <div className="text-[10px] font-bold text-amber-800 uppercase">Outward Movements</div>
              <div className="text-lg font-extrabold font-mono text-amber-900 mt-1">
                {entityMovements.filter((m) => m.movement_type === "OUTWARD").length}
              </div>
            </div>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                <tr>
                  <th className="px-4 py-2.5">SKU / Item</th>
                  <th className="px-4 py-2.5 text-right">Inward Qty</th>
                  <th className="px-4 py-2.5 text-right">Outward Consumed</th>
                  <th className="px-4 py-2.5 text-right">Closing Qty</th>
                  <th className="px-4 py-2.5 text-right">Avg / Std Cost ₹</th>
                  <th className="px-4 py-2.5 text-right">Closing Stock ₹</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {entityItems.map((it) => {
                  const inQty = entityMovements.filter((m) => m.item_id === it.id && m.movement_type === "INWARD").reduce((s, m) => s + Number(m.qty || 0), 0);
                  const outQty = entityMovements.filter((m) => m.item_id === it.id && m.movement_type === "OUTWARD").reduce((s, m) => s + Number(m.qty || 0), 0);
                  return (
                    <tr key={it.id} className="hover:bg-slate-50">
                      <td className="px-4 py-2.5 font-semibold text-slate-900">
                        <span className="font-mono text-[#4c3cce] mr-1.5">{it.sku}</span> {it.name}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-emerald-700">{inQty} {it.unit}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-rose-700">{outQty} {it.unit}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-semibold">{it.qty_on_hand} {it.unit}</td>
                      <td className="px-4 py-2.5 text-right font-mono">₹{fmt(Number(it.avg_cost || 0))}</td>
                      <td className="px-4 py-2.5 text-right font-mono font-bold">₹{fmt(Number(it.qty_on_hand || 0) * Number(it.avg_cost || 0))}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
