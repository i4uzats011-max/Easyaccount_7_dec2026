"use client";

export interface ItemPriceTimelineEntry {
  date: string;
  voucherType: string;
  qty: number;
  rate: number;
  partyName: string;
}

export interface EntityTxRowLite {
  id: string;
  date: string;
  ref: string;
  dr: number;
  cr: number;
  amt: number;
  runningBalance: number;
  note: string;
}

function fmtInr(n: number): string {
  return Number(n || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * 3-Line Historical Item Price Statistics Chart (Alt+H):
 * - Selling Price (Emerald)
 * - Running Average Cost (Indigo)
 * - Last Purchase Price (Amber)
 */
function computeItemTimelinePoints(
  ordered: ItemPriceTimelineEntry[],
  fallbackAvgCost: number
) {
  let runQty = 0;
  let runVal = 0;
  let lastPurch = fallbackAvgCost > 0 ? fallbackAvgCost : 0;
  let lastSale = 0;

  return ordered.map((e) => {
    const isPurch = e.voucherType === "PURCHASE" || e.voucherType === "EXPENSE";
    const isSale = e.voucherType === "SALES";
    if (isPurch) {
      lastPurch = e.rate;
      runQty += Math.max(0, e.qty);
      runVal += Math.max(0, e.qty) * e.rate;
    }
    if (isSale) {
      lastSale = e.rate;
    }
    const avgCost = runQty > 0 ? runVal / runQty : fallbackAvgCost || lastPurch;
    return {
      date: e.date,
      sellingPrice: isSale ? e.rate : lastSale || null,
      avgCost: avgCost > 0 ? avgCost : null,
      lastPurchasePrice: lastPurch > 0 ? lastPurch : null,
    };
  });
}

export function ItemThreeLinePriceChart({
  entries,
  fallbackAvgCost = 0,
}: {
  entries: ItemPriceTimelineEntry[];
  fallbackAvgCost?: number;
}) {
  const ordered = [...entries]
    .filter((e) => e.rate > 0 && e.date)
    .sort((a, b) => a.date.localeCompare(b.date));

  if (ordered.length === 0) return null;

  const points = computeItemTimelinePoints(ordered, fallbackAvgCost);

  const allVals = points
    .flatMap((p) => [p.sellingPrice, p.avgCost, p.lastPurchasePrice])
    .filter((v): v is number => v !== null && v > 0);
  const minY = allVals.length ? Math.min(...allVals) * 0.9 : 0;
  const maxY = allVals.length ? Math.max(...allVals) * 1.1 : 100;
  const spanY = Math.max(1, maxY - minY);

  const W = 700;
  const H = 190;
  const PAD_L = 56;
  const PAD_R = 16;
  const PAD_T = 18;
  const PAD_B = 28;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;

  const xAt = (i: number) => (points.length === 1 ? PAD_L + plotW / 2 : PAD_L + (i * plotW) / (points.length - 1));
  const yAt = (v: number) => PAD_T + plotH - ((v - minY) / spanY) * plotH;

  const buildPath = (key: "sellingPrice" | "avgCost" | "lastPurchasePrice") => {
    const segs: string[] = [];
    let started = false;
    points.forEach((p, i) => {
      const val = p[key];
      if (val === null) return;
      segs.push(`${started ? "L" : "M"} ${xAt(i).toFixed(1)} ${yAt(val).toFixed(1)}`);
      started = true;
    });
    return segs.join(" ");
  };

  const salePath = buildPath("sellingPrice");
  const avgPath = buildPath("avgCost");
  const purchPath = buildPath("lastPurchasePrice");
  const labelStep = Math.max(1, Math.ceil(points.length / 8));

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
        <span className="font-bold text-slate-900">
          3-Line Price &amp; Cost Timeline (Selling vs Avg Cost vs Last Purchase)
        </span>
        <div className="flex flex-wrap items-center gap-3 text-[10px] font-semibold">
          <span className="inline-flex items-center gap-1 text-emerald-700">
            <span className="inline-block h-2 w-4 rounded bg-emerald-600" /> Selling Price
          </span>
          <span className="inline-flex items-center gap-1 text-[#4c3cce]">
            <span className="inline-block h-2 w-4 rounded bg-[#4c3cce]" /> Avg Cost
          </span>
          <span className="inline-flex items-center gap-1 text-amber-700">
            <span className="inline-block h-2 w-4 rounded bg-amber-500" /> Last Purchase
          </span>
        </div>
      </div>

      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-44 bg-slate-50/60 rounded-lg border border-slate-200">
        {[0, 0.25, 0.5, 0.75, 1].map((t) => {
          const y = PAD_T + t * plotH;
          const v = maxY - t * spanY;
          return (
            <g key={t}>
              <line x1={PAD_L} x2={W - PAD_R} y1={y} y2={y} stroke="#e2e8f0" strokeDasharray="3 3" />
              <text x={PAD_L - 6} y={y + 3} textAnchor="end" fontSize="9" fill="#64748b" fontFamily="monospace">
                ₹{Math.round(v).toLocaleString("en-IN")}
              </text>
            </g>
          );
        })}
        {avgPath && <path d={avgPath} fill="none" stroke="#4c3cce" strokeWidth="2.2" strokeDasharray="5 3" />}
        {purchPath && <path d={purchPath} fill="none" stroke="#d97706" strokeWidth="2.2" />}
        {salePath && <path d={salePath} fill="none" stroke="#059669" strokeWidth="2.5" />}
        {points.map((p, i) => {
          const cx = xAt(i);
          return (
            <g key={`${p.date}_${i}`}>
              {p.avgCost !== null && <circle cx={cx} cy={yAt(p.avgCost)} r="2.8" fill="#4c3cce" />}
              {p.lastPurchasePrice !== null && <circle cx={cx} cy={yAt(p.lastPurchasePrice)} r="2.8" fill="#d97706" />}
              {p.sellingPrice !== null && <circle cx={cx} cy={yAt(p.sellingPrice)} r="3.2" fill="#059669" />}
              {(i % labelStep === 0 || i === points.length - 1) && (
                <text x={cx} y={H - 8} textAnchor="middle" fontSize="8.5" fill="#475569" fontFamily="monospace">
                  {p.date.slice(2)}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/**
 * Party Alt+H Transaction Breakdown Pivot Table (% of Total Turnover Dr+Cr = 100%)
 * + Running Balance Line Graph (ups & downs over time).
 */
export function PartyPivotAndBalanceGraph({
  txRows,
}: {
  txRows: EntityTxRowLite[];
}) {
  if (txRows.length === 0) return null;

  const totalTurnover = txRows.reduce((s, r) => s + r.dr + r.cr, 0);
  const buckets = new Map<string, { label: string; count: number; dr: number; cr: number; total: number }>();
  const classify = (ref: string) => {
    const u = ref.toUpperCase();
    if (u.startsWith("SALES") || u.includes("INV")) return "Sales";
    if (u.startsWith("PURCHASE") || u.includes("PUR")) return "Purchase";
    if (u.startsWith("RECEIPT") || u.includes("RCPT")) return "Receipt (In)";
    if (u.startsWith("PAYMENT") || u.includes("PAY")) return "Payment (Out)";
    if (u.includes("CREDIT_NOTE") || u.includes("CREDIT NOTE")) return "Credit Note";
    if (u.includes("DEBIT_NOTE") || u.includes("DEBIT NOTE")) return "Debit Note";
    if (u.startsWith("JOURNAL") || u.includes("JV")) return "Journal / Adj";
    return "Other";
  };

  for (const r of txRows) {
    const label = classify(r.ref);
    const cur = buckets.get(label) ?? { label, count: 0, dr: 0, cr: 0, total: 0 };
    cur.count += 1;
    cur.dr += r.dr;
    cur.cr += r.cr;
    cur.total += r.dr + r.cr;
    buckets.set(label, cur);
  }
  const pivotRows = Array.from(buckets.values()).sort((a, b) => b.total - a.total);

  // Running Balance Line Graph
  const bals = txRows.map((r) => r.runningBalance);
  const minB = Math.min(0, ...bals);
  const maxB = Math.max(0, ...bals);
  const spanB = Math.max(100, maxB - minB);
  const W = 700;
  const H = 140;
  const PL = 64;
  const PR = 14;
  const PT = 14;
  const PB = 24;
  const pw = W - PL - PR;
  const ph = H - PT - PB;
  const xAt = (i: number) => (txRows.length === 1 ? PL + pw / 2 : PL + (i * pw) / (txRows.length - 1));
  const yAt = (v: number) => PT + ph - ((v - minB) / spanB) * ph;
  const zeroY = yAt(0);
  const linePath = txRows.map((r, i) => `${i === 0 ? "M" : "L"} ${xAt(i).toFixed(1)} ${yAt(r.runningBalance).toFixed(1)}`).join(" ");
  const step = Math.max(1, Math.ceil(txRows.length / 8));

  return (
    <div className="space-y-3">
      {/* Pivot Breakdown Table */}
      <div className="rounded-xl border border-indigo-200 overflow-hidden bg-white">
        <div className="px-3 py-1.5 bg-indigo-50 border-b border-indigo-200 flex items-center justify-between text-[11px] font-bold text-indigo-950">
          <span>Party Transaction Pivot Table (% of Total Turnover Dr + Cr = 100%)</span>
          <span className="font-mono text-[#4c3cce]">Total Activity: ₹{fmtInr(totalTurnover)}</span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-[10.5px] font-mono">
            <thead className="bg-slate-50 border-b text-slate-600 font-sans">
              <tr>
                <th className="py-1.5 px-2.5 text-left">Voucher Category</th>
                <th className="py-1.5 px-2 text-right">Count</th>
                <th className="py-1.5 px-2 text-right">Debit (₹)</th>
                <th className="py-1.5 px-2 text-right">Credit (₹)</th>
                <th className="py-1.5 px-2 text-right">Activity (₹)</th>
                <th className="py-1.5 px-2.5 text-right w-36">Share %</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {pivotRows.map((row) => {
                const pct = totalTurnover > 0 ? (row.total / totalTurnover) * 100 : 0;
                return (
                  <tr key={row.label}>
                    <td className="py-1.5 px-2.5 font-sans font-semibold text-slate-800">{row.label}</td>
                    <td className="py-1.5 px-2 text-right">{row.count}</td>
                    <td className="py-1.5 px-2 text-right text-emerald-700">{fmtInr(row.dr)}</td>
                    <td className="py-1.5 px-2 text-right text-amber-700">{fmtInr(row.cr)}</td>
                    <td className="py-1.5 px-2 text-right font-bold">{fmtInr(row.total)}</td>
                    <td className="py-1.5 px-2.5 text-right">
                      <div className="flex items-center justify-end gap-1.5">
                        <div className="w-16 h-2 rounded-full bg-slate-200 overflow-hidden">
                          <div className="h-full bg-[#4c3cce]" style={{ width: `${Math.min(100, pct)}%` }} />
                        </div>
                        <span className="font-bold text-[#4c3cce] w-11">{pct.toFixed(1)}%</span>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Running Balance Line Graph */}
      <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-1.5">
        <div className="flex items-center justify-between text-[11px]">
          <span className="font-bold text-slate-900">Running Balance Movement Graph (Dr + / Cr -)</span>
          <span className="font-mono text-[10px] text-slate-500">
            Min: ₹{fmtInr(Math.abs(minB))} • Max: ₹{fmtInr(Math.abs(maxB))}
          </span>
        </div>
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-36 bg-slate-50/60 rounded-lg border border-slate-200">
          <line x1={PL} x2={W - PR} y1={zeroY} y2={zeroY} stroke="#94a3b8" strokeDasharray="4 3" />
          <text x={PL - 6} y={zeroY + 3} textAnchor="end" fontSize="8.5" fill="#475569" fontFamily="monospace">₹0</text>
          <text x={PL - 6} y={PT + 6} textAnchor="end" fontSize="8.5" fill="#059669" fontFamily="monospace">
            {Math.round(maxB).toLocaleString("en-IN")}
          </text>
          <text x={PL - 6} y={H - PB} textAnchor="end" fontSize="8.5" fill="#d97706" fontFamily="monospace">
            {Math.round(minB).toLocaleString("en-IN")}
          </text>
          <path d={linePath} fill="none" stroke="#4c3cce" strokeWidth="2.4" />
          {txRows.map((r, i) => (
            <g key={r.id}>
              <circle
                cx={xAt(i)}
                cy={yAt(r.runningBalance)}
                r="3"
                fill={r.runningBalance >= 0 ? "#059669" : "#d97706"}
              />
              {(i % step === 0 || i === txRows.length - 1) && (
                <text x={xAt(i)} y={H - 6} textAnchor="middle" fontSize="8.5" fill="#64748b" fontFamily="monospace">
                  {r.date.slice(2, 10)}
                </text>
              )}
            </g>
          ))}
        </svg>
      </div>
    </div>
  );
}

/**
 * Expense / Ledger Alt+H Analytics:
 * - Month-by-Month Expense Bar Chart
 * - Payment Mode / Settlement Mix
 * - % of Overall Company Cost
 */
export function ExpenseMonthlyAndSharePanel({
  txRows,
  totalCompanyExpenses,
}: {
  txRows: EntityTxRowLite[];
  totalCompanyExpenses: number;
}) {
  if (txRows.length === 0) return null;

  const monthlyMap = new Map<string, number>();
  const modeMap = new Map<string, number>();
  let ledgerTotal = 0;

  for (const r of txRows) {
    const val = Math.max(0, r.dr - r.cr) || r.dr || r.amt;
    ledgerTotal += r.dr;
    const mk = r.date ? r.date.slice(0, 7) : "Other";
    monthlyMap.set(mk, (monthlyMap.get(mk) || 0) + val);

    const hay = `${r.ref} ${r.note}`.toUpperCase();
    const mode = /CASH/.test(hay)
      ? "Cash"
      : /NEFT|RTGS|IMPS|UPI|BANK|ICICI|HDFC|SBI|AXIS|CHEQUE|CHQ|PAYMENT/.test(hay)
        ? "Bank / NEFT / UPI"
        : /PURCHASE|CREDITOR|BILL/.test(hay)
          ? "Credit / Payable"
          : "Journal / Adjustment";
    modeMap.set(mode, (modeMap.get(mode) || 0) + r.dr);
  }

  const months = Array.from(monthlyMap.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  const maxM = Math.max(1, ...months.map((m) => m[1]));
  const costSharePct = totalCompanyExpenses > 0 ? (ledgerTotal / totalCompanyExpenses) * 100 : 0;
  const modes = Array.from(modeMap.entries()).sort((a, b) => b[1] - a[1]);

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
        <div className="rounded-xl border border-rose-200 bg-rose-50 p-3">
          <div className="text-[10px] font-bold uppercase text-rose-700">% of Overall Company Cost</div>
          <div className="text-lg font-extrabold font-mono text-rose-900">
            {totalCompanyExpenses > 0 ? `${costSharePct.toFixed(2)}%` : "—"}
          </div>
          <div className="text-[10px] text-slate-600">
            ₹{fmtInr(ledgerTotal)} of ₹{fmtInr(totalCompanyExpenses)} total cost
          </div>
        </div>
        <div className="sm:col-span-2 rounded-xl border border-slate-200 bg-white p-3">
          <div className="text-[10px] font-bold uppercase text-slate-600 mb-1.5">
            How It Was Paid / Recorded (Settlement Mix)
          </div>
          <div className="flex flex-wrap gap-2 text-[10.5px] font-mono">
            {modes.map(([m, amt]) => {
              const p = ledgerTotal > 0 ? (amt / ledgerTotal) * 100 : 0;
              return (
                <span key={m} className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1">
                  <strong className="font-sans text-slate-800">{m}:</strong> ₹{fmtInr(amt)} ({p.toFixed(1)}%)
                </span>
              );
            })}
          </div>
        </div>
      </div>

      {/* Month-by-Month Bar Chart */}
      <div className="rounded-xl border border-slate-200 bg-white p-3 space-y-1.5">
        <div className="text-[11px] font-bold text-slate-900">Month-by-Month Expense Trend</div>
        <svg viewBox="0 0 700 135" className="w-full h-32 bg-slate-50/60 rounded-lg border border-slate-200">
          {months.map(([mk, val], i) => {
            const bw = Math.min(48, Math.max(14, 580 / Math.max(1, months.length) - 8));
            const x = 44 + (i * 620) / Math.max(1, months.length);
            const h = Math.max(4, (val / maxM) * 90);
            const y = 104 - h;
            return (
              <g key={mk}>
                <rect x={x} y={y} width={bw} height={h} rx="4" fill="#4c3cce" fillOpacity="0.82" />
                <text x={x + bw / 2} y={Math.max(12, y - 4)} textAnchor="middle" fontSize="8" fill="#1e293b" fontFamily="monospace">
                  ₹{Math.round(val).toLocaleString("en-IN")}
                </text>
                <text x={x + bw / 2} y="120" textAnchor="middle" fontSize="8.5" fill="#475569" fontFamily="monospace">
                  {mk}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
}
