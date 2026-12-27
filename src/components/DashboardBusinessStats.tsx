"use client";

import { useMemo } from "react";
import { Activity, BarChart3, PieChart, TrendingUp, Users } from "lucide-react";
import type { PartyProfile, Voucher } from "@/db/schema";

function fmtShort(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1e7) return `₹${(n / 1e7).toFixed(2)}Cr`;
  if (abs >= 1e5) return `₹${(n / 1e5).toFixed(2)}L`;
  if (abs >= 1e3) return `₹${(n / 1e3).toFixed(1)}k`;
  return `₹${n.toFixed(0)}`;
}

function fmtInr(n: number): string {
  return (Number.isFinite(n) ? n : 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function DashboardBusinessStats({
  vouchers,
  parties,
  totalVouchersCount,
  totalPartiesCount,
  totalJournalsCount,
  totalBankTurnover,
  itemCount,
  ledgerCount,
  netProfit,
  fyRevenue,
  onOpenPartyLedger,
  onNavigateTab,
}: {
  vouchers: Voucher[];
  parties: PartyProfile[];
  totalVouchersCount?: number;
  totalPartiesCount?: number;
  totalJournalsCount?: number;
  totalBankTurnover?: number;
  itemCount: number;
  ledgerCount: number;
  netProfit: number;
  /** Full-FY GL revenue matching `netProfit`; prevents dividing full-FY profit by the loaded sample slice. */
  fyRevenue?: number;
  onOpenPartyLedger: (partyName: string) => void;
  onNavigateTab: (tab: "sales_list" | "purchases_list" | "parties" | "inventory" | "bank" | "financials" | "news") => void;
}) {
  const stats = useMemo(() => {
    const posted = vouchers.filter((v) => !v.status || v.status === "POSTED");
    const byMonth = new Map<string, { sales: number; purchase: number; count: number }>();
    const byType = new Map<string, { count: number; value: number }>();
    const topCust = new Map<string, number>();
    const topVend = new Map<string, number>();
    let salesGross = 0;
    let salesTaxable = 0;
    let salesPaid = 0;
    let purchGross = 0;
    let purchPaid = 0;
    let bankFlows = 0;
    let journalCount = 0;

    for (const v of posted) {
      const amt = Number(v.total_amount || 0);
      const paid = Number(v.paid_amount || 0);
      const mk = (v.posting_date || "").slice(0, 7);
      const vt = (v.voucher_type || "OTHER").toUpperCase();

      const tRec = byType.get(vt) || { count: 0, value: 0 };
      tRec.count += 1;
      tRec.value += amt;
      byType.set(vt, tRec);

      if (mk && /^\d{4}-\d{2}$/.test(mk)) {
        const mRec = byMonth.get(mk) || { sales: 0, purchase: 0, count: 0 };
        mRec.count += 1;
        if (vt === "SALES") mRec.sales += amt;
        if (vt === "PURCHASE" || vt === "EXPENSE") mRec.purchase += amt;
        byMonth.set(mk, mRec);
      }

      if (vt === "SALES") {
        salesGross += amt;
        salesTaxable += Number(v.taxable_amount || 0) > 0 ? Number(v.taxable_amount) : amt;
        salesPaid += Math.min(amt, paid);
        const pn = (v.party_name || "").trim();
        if (pn && !/^cash/i.test(pn)) topCust.set(pn, (topCust.get(pn) || 0) + amt);
      } else if (vt === "CREDIT_NOTE") {
        const cnTax = Number(v.taxable_amount || 0) > 0 ? Number(v.taxable_amount) : amt;
        salesGross -= amt;
        salesTaxable -= cnTax;
      } else if (vt === "PURCHASE" || vt === "EXPENSE") {
        purchGross += amt;
        purchPaid += Math.min(amt, paid);
        const pn = (v.party_name || "").trim();
        if (pn) topVend.set(pn, (topVend.get(pn) || 0) + amt);
      } else if (vt === "RECEIPT" || vt === "PAYMENT" || vt === "CONTRA" || vt === "BANK") {
        bankFlows += amt;
      } else if (vt === "JOURNAL") {
        journalCount += 1;
      }
    }

    const months = Array.from(byMonth.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .slice(-8)
      .map(([mk, val]) => ({ mk, ...val }));
    const maxMonthVal = Math.max(1, ...months.flatMap((m) => [m.sales, m.purchase]));

    const voucherMix = Array.from(byType.entries())
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 6)
      .map(([type, info]) => ({ type, ...info }));
    const maxMixCount = Math.max(1, ...voucherMix.map((x) => x.count));

    const customers = Array.from(topCust.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, total]) => ({ name, total }));
    const vendors = Array.from(topVend.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([name, total]) => ({ name, total }));

    const netSalesGross = Math.max(0, salesGross);
    const netSalesTaxable = Math.max(0, salesTaxable);
    const collectionRate = netSalesGross > 0 ? Math.min(100, (salesPaid / netSalesGross) * 100) : 0;
    const payoutRate = purchGross > 0 ? Math.min(100, (purchPaid / purchGross) * 100) : 0;
    const marginBase = typeof fyRevenue === "number" ? fyRevenue : netSalesTaxable;
    const marginPct = marginBase > 0 ? (netProfit / marginBase) * 100 : 0;

    return {
      postedCount: posted.length,
      months,
      maxMonthVal,
      voucherMix,
      maxMixCount,
      customers,
      vendors,
      salesGross: netSalesGross,
      purchGross,
      bankFlows,
      journalCount,
      collectionRate,
      payoutRate,
      marginBase,
      marginPct,
      custMax: Math.max(1, customers[0]?.total || 1),
      vendMax: Math.max(1, vendors[0]?.total || 1),
    };
  }, [vouchers, netProfit, fyRevenue]);

  const loadedCaption =
    totalVouchersCount && totalVouchersCount > stats.postedCount
      ? `Based on ${stats.postedCount} loaded posted entries of ${totalVouchersCount.toLocaleString("en-IN")} total`
      : `Live across ${stats.postedCount} posted entries`;

  return (
    <div className="space-y-4">
      {/* Compact Business Health Strip */}
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Activity className="h-4 w-4 text-[#4c3cce] shrink-0" />
            <h3 className="text-sm font-bold text-slate-900">Business Statistics &amp; Transaction Analytics</h3>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            <span className="text-slate-500">{loadedCaption}</span>
            <button
              type="button"
              onClick={() => onNavigateTab("news")}
              className="rounded-full border border-indigo-200 bg-indigo-50 px-2.5 py-0.5 font-semibold text-[#4c3cce] hover:bg-indigo-100"
            >
              Regulatory News Tab →
            </button>
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
          <button type="button" onClick={() => onNavigateTab("parties")} className="rounded-lg border border-slate-200 bg-slate-50 hover:border-[#4c3cce] p-2.5 text-left min-w-0">
            <div className="text-[10px] font-semibold text-slate-500 uppercase">Parties</div>
            <div className="text-base font-extrabold font-mono text-slate-900 tabular-nums">{(totalPartiesCount ?? parties.length).toLocaleString("en-IN")}</div>
          </button>
          <button type="button" onClick={() => onNavigateTab("inventory")} className="rounded-lg border border-slate-200 bg-slate-50 hover:border-[#4c3cce] p-2.5 text-left min-w-0">
            <div className="text-[10px] font-semibold text-slate-500 uppercase">Stock Items</div>
            <div className="text-base font-extrabold font-mono text-slate-900 tabular-nums">{itemCount.toLocaleString("en-IN")}</div>
          </button>
          <button type="button" onClick={() => onNavigateTab("financials")} className="rounded-lg border border-slate-200 bg-slate-50 hover:border-[#4c3cce] p-2.5 text-left min-w-0">
            <div className="text-[10px] font-semibold text-slate-500 uppercase">GL Ledgers</div>
            <div className="text-base font-extrabold font-mono text-slate-900 tabular-nums">{ledgerCount.toLocaleString("en-IN")}</div>
          </button>
          <button type="button" onClick={() => onNavigateTab("bank")} className="rounded-lg border border-slate-200 bg-slate-50 hover:border-[#4c3cce] p-2.5 text-left min-w-0">
            <div className="text-[10px] font-semibold text-slate-500 uppercase">Bank Turnover</div>
            <div className="text-base font-extrabold font-mono text-emerald-700 tabular-nums">{fmtShort(totalBankTurnover ?? stats.bankFlows)}</div>
          </button>
          <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 min-w-0">
            <div className="text-[10px] font-semibold text-slate-500 uppercase">Journal Entries</div>
            <div className="text-base font-extrabold font-mono text-slate-900 tabular-nums">{(totalJournalsCount ?? stats.journalCount).toLocaleString("en-IN")}</div>
          </div>
          <div
            className="rounded-lg border border-indigo-200 bg-indigo-50/70 p-2.5 min-w-0"
            title={
              typeof fyRevenue === "number"
                ? `Full-FY Net Profit (₹${fmtInr(netProfit)}) ÷ Full-FY GL Revenue (₹${fmtInr(fyRevenue)})`
                : `Net Profit ÷ Loaded Sales Taxable (₹${fmtInr(stats.marginBase)})`
            }
          >
            <div className="text-[10px] font-semibold text-[#4c3cce] uppercase">FY Net Margin</div>
            <div className={`text-base font-extrabold font-mono tabular-nums ${stats.marginPct >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
              {stats.marginBase > 0 ? `${stats.marginPct.toFixed(1)}%` : "—"}
            </div>
          </div>
        </div>
      </div>

      {/* Monthly Sales vs Purchase + Voucher Mix */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <BarChart3 className="h-4 w-4 text-[#4c3cce] shrink-0" /> Monthly Sales vs Purchase Trend
            </h4>
            <div className="flex items-center gap-2 text-[10px] font-semibold">
              <span className="inline-flex items-center gap-1 text-emerald-700"><span className="h-2 w-2 rounded-sm bg-emerald-500" /> Sales</span>
              <span className="inline-flex items-center gap-1 text-amber-700"><span className="h-2 w-2 rounded-sm bg-amber-500" /> Purchase</span>
            </div>
          </div>
          {stats.months.length === 0 ? (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-500">
              No posted monthly vouchers yet. Post Sales or Purchase entries to unlock trend bars.
            </div>
          ) : (
            <div className="grid grid-cols-4 sm:grid-cols-8 gap-2 items-end h-36 pt-3">
              {stats.months.map((m) => {
                const sH = Math.max(m.sales > 0 ? 4 : 0, Math.round((m.sales / stats.maxMonthVal) * 100));
                const pH = Math.max(m.purchase > 0 ? 4 : 0, Math.round((m.purchase / stats.maxMonthVal) * 100));
                return (
                  <div key={m.mk} className="flex flex-col items-center gap-1 h-full justify-end min-w-0" title={`${m.mk}: Sales ₹${fmtInr(m.sales)} | Purchase ₹${fmtInr(m.purchase)}`}>
                    <div className="w-full flex items-end justify-center gap-0.5 h-24">
                      <div className="w-2.5 sm:w-3 rounded-t bg-emerald-500" style={{ height: `${sH}%` }} />
                      <div className="w-2.5 sm:w-3 rounded-t bg-amber-500" style={{ height: `${pH}%` }} />
                    </div>
                    <span className="text-[9px] font-mono text-slate-500 truncate w-full text-center">{m.mk.slice(2)}</span>
                  </div>
                );
              })}
            </div>
          )}
          <div className="grid grid-cols-2 gap-2 pt-2 border-t border-slate-100 text-[11px]">
            <div>
              <div className="text-slate-500">Receivable Collected</div>
              <div className="mt-1 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                <div className="h-full bg-emerald-500" style={{ width: `${stats.collectionRate}%` }} />
              </div>
              <div className="mt-0.5 font-mono font-semibold text-emerald-700">{stats.collectionRate.toFixed(1)}%</div>
            </div>
            <div>
              <div className="text-slate-500">Payables Settled</div>
              <div className="mt-1 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                <div className="h-full bg-amber-500" style={{ width: `${stats.payoutRate}%` }} />
              </div>
              <div className="mt-0.5 font-mono font-semibold text-amber-700">{stats.payoutRate.toFixed(1)}%</div>
            </div>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
              <PieChart className="h-4 w-4 text-[#4c3cce] shrink-0" /> Voucher Type Distribution
            </h4>
            <button type="button" onClick={() => onNavigateTab("financials")} className="text-[11px] font-semibold text-[#4c3cce] hover:underline">
              Full Reports →
            </button>
          </div>
          {stats.voucherMix.length === 0 ? (
            <div className="rounded-lg border border-slate-200 bg-slate-50 p-6 text-center text-xs text-slate-500">
              No posted vouchers found for this entity filter.
            </div>
          ) : (
            <div className="space-y-2 text-xs">
              {stats.voucherMix.map((vm) => (
                <div key={vm.type} className="space-y-0.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-800">{vm.type.replace(/_/g, " ")}</span>
                    <span className="font-mono text-[11px] text-slate-600 tabular-nums">
                      {vm.count} • {fmtShort(vm.value)}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                    <div
                      className="h-full rounded-full bg-[#4c3cce]"
                      style={{ width: `${Math.max(4, Math.round((vm.count / stats.maxMixCount) * 100))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Top 5 Customers & Top 5 Vendors */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5 min-w-0">
          <h4 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
            <TrendingUp className="h-4 w-4 text-emerald-600 shrink-0" /> Top Customers by Billed Sales
          </h4>
          {stats.customers.length === 0 ? (
            <div className="text-xs text-slate-400 py-3">No sales parties recorded yet.</div>
          ) : (
            <div className="space-y-2 text-xs">
              {stats.customers.map((c) => (
                <button
                  key={c.name}
                  type="button"
                  onClick={() => onOpenPartyLedger(c.name)}
                  className="w-full text-left space-y-0.5 hover:bg-emerald-50/50 rounded p-1 transition"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-800 truncate">{c.name}</span>
                    <span className="font-mono text-[11px] font-bold text-emerald-700 shrink-0 tabular-nums">{fmtShort(c.total)}</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                    <div className="h-full rounded-full bg-emerald-500" style={{ width: `${Math.max(5, Math.round((c.total / stats.custMax) * 100))}%` }} />
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-2.5 min-w-0">
          <h4 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
            <Users className="h-4 w-4 text-amber-600 shrink-0" /> Top Vendors by Purchase Spend
          </h4>
          {stats.vendors.length === 0 ? (
            <div className="text-xs text-slate-400 py-3">No vendor bills recorded yet.</div>
          ) : (
            <div className="space-y-2 text-xs">
              {stats.vendors.map((v) => (
                <button
                  key={v.name}
                  type="button"
                  onClick={() => onOpenPartyLedger(v.name)}
                  className="w-full text-left space-y-0.5 hover:bg-amber-50/50 rounded p-1 transition"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-slate-800 truncate">{v.name}</span>
                    <span className="font-mono text-[11px] font-bold text-amber-700 shrink-0 tabular-nums">{fmtShort(v.total)}</span>
                  </div>
                  <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                    <div className="h-full rounded-full bg-amber-500" style={{ width: `${Math.max(5, Math.round((v.total / stats.vendMax) * 100))}%` }} />
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
