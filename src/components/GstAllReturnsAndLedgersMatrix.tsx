"use client";

import { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileCheck2,
  Scale,
  ShieldAlert,
} from "lucide-react";
import { csvSafeCell } from "@/lib/csv-safe";
import {
  ALL_GST_RETURNS_CATALOG,
  buildGstr9And9c,
  simulateGstr3bSetOffAndAlerts,
} from "@/lib/gst-all-returns-engine";
import {
  computeBooksSixGstLedgers,
  emptyPortalHubStore,
  scanBooksForNoticeRisks,
  type VoucherLikeForGstHub,
} from "@/lib/gst-portal-hub";

function fmt(n: number): string {
  return (Number(n) || 0).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

interface HeadRow {
  igst: string;
  cgst: string;
  sgst: string;
  cess: string;
}

const ZERO_HEAD: HeadRow = { igst: "", cgst: "", sgst: "", cess: "" };

/**
 * Head-wise (IGST / CGST / SGST / Cess) Books vs GST Portal Ledger Reconciliation Matrix.
 * Covers Electronic Credit Ledger (Goods/Svc/Cap + RCM + Reversal/Reclaim),
 * Electronic Cash Ledger (PMT-06 / PMT-09), and Electronic Liability Register (Part I + Part II).
 */
export function GstHeadwiseLedgerReconMatrix({
  vouchers,
  entityGstin,
  retPeriod,
  itcGoods,
  itcServices,
  itcCapitalGoods,
  itcBlockedSuspended,
  portalCreditBal,
  portalCashBal,
  portalLiabBal,
  onNavigateApiHub,
}: {
  vouchers: Array<VoucherLikeForGstHub & { voucher_number?: string; party_gstin?: string | null; eway_bill_no?: string | null; payment_status?: string | null }>;
  entityGstin?: string | null;
  retPeriod: string;
  itcGoods: number;
  itcServices: number;
  itcCapitalGoods: number;
  itcBlockedSuspended: number;
  portalCreditBal?: string;
  portalCashBal?: string;
  portalLiabBal?: string;
  onNavigateApiHub?: () => void;
}) {
  const [portalHeads, setPortalHeads] = useState<{
    CREDIT: HeadRow;
    CASH: HeadRow;
    LIABILITY: HeadRow;
  }>({
    CREDIT: { ...ZERO_HEAD },
    CASH: { ...ZERO_HEAD },
    LIABILITY: { ...ZERO_HEAD },
  });

  const sixLedgers = useMemo(
    () => computeBooksSixGstLedgers(vouchers, emptyPortalHubStore()),
    [vouchers]
  );

  const r3bSim = useMemo(
    () =>
      simulateGstr3bSetOffAndAlerts({
        outIgst: sixLedgers.creditLedger.igst > 0 ? sixLedgers.cashLedgerEstimate.igst + sixLedgers.creditLedger.igst : sixLedgers.cashLedgerEstimate.igst,
        outCgst: sixLedgers.creditLedger.cgst > 0 ? sixLedgers.cashLedgerEstimate.cgst + sixLedgers.creditLedger.cgst : sixLedgers.cashLedgerEstimate.cgst,
        outSgst: sixLedgers.creditLedger.sgst > 0 ? sixLedgers.cashLedgerEstimate.sgst + sixLedgers.creditLedger.sgst : sixLedgers.cashLedgerEstimate.sgst,
        rcmGst: sixLedgers.rcmStatement.rcmLiabilityTotal,
        inIgst: sixLedgers.creditLedger.igst,
        inCgst: sixLedgers.creditLedger.cgst,
        inSgst: sixLedgers.creditLedger.sgst,
      }),
    [sixLedgers]
  );

  const noticeRisks = useMemo(() => scanBooksForNoticeRisks(vouchers), [vouchers]);

  const rows = useMemo(() => {
    const num = (v: string) => {
      const n = Number(v);
      return Number.isFinite(n) ? n : 0;
    };
    const fallbackCredit = Number(portalCreditBal || 0) || 0;
    const fallbackCash = Number(portalCashBal || 0) || 0;
    const fallbackLiab = Number(portalLiabBal || 0) || 0;

    return [
      {
        key: "CREDIT" as const,
        label: "Electronic Credit Ledger (Eligible ITC)",
        note: "Inputs + Input Services + Capital Goods + RCM ITC (excl. Blocked Sec 17(5))",
        books: {
          igst: sixLedgers.creditLedger.igst,
          cgst: sixLedgers.creditLedger.cgst,
          sgst: sixLedgers.creditLedger.sgst,
          cess: sixLedgers.creditLedger.cess,
        },
        portalTotalOverride: fallbackCredit,
      },
      {
        key: "CASH" as const,
        label: "Electronic Cash Ledger (PMT-06 / PMT-09)",
        note: "Net Cash Tax + 100% Cash RCM Liability (Sec 49(4))",
        books: {
          igst: sixLedgers.cashLedgerEstimate.igst + sixLedgers.rcmStatement.rcmIgst,
          cgst: sixLedgers.cashLedgerEstimate.cgst + sixLedgers.rcmStatement.rcmCgst,
          sgst: sixLedgers.cashLedgerEstimate.sgst + sixLedgers.rcmStatement.rcmSgst,
          cess: sixLedgers.cashLedgerEstimate.cess,
        },
        portalTotalOverride: fallbackCash,
      },
      {
        key: "LIABILITY" as const,
        label: "Electronic Liability Register (Part I + II)",
        note: `Part I Return: Rs.${fmt(sixLedgers.liabilityRegister.part1ReturnOutput)} • Part II Demand/DRC: Rs.${fmt(sixLedgers.liabilityRegister.part2OpenNoticesDemand)}`,
        books: {
          igst: Math.max(0, r3bSim.outIgst),
          cgst: Math.max(0, r3bSim.outCgst),
          sgst: Math.max(0, r3bSim.outSgst),
          cess: 0,
        },
        portalTotalOverride: fallbackLiab,
      },
    ].map((item) => {
      const p = portalHeads[item.key];
      const hasHeadInput = Boolean(p.igst || p.cgst || p.sgst || p.cess);
      const pIgst = num(p.igst);
      const pCgst = num(p.cgst);
      const pSgst = num(p.sgst);
      const pCess = num(p.cess);
      const booksTotal = item.books.igst + item.books.cgst + item.books.sgst + item.books.cess;
      const portalTotal = hasHeadInput ? pIgst + pCgst + pSgst + pCess : item.portalTotalOverride;
      const variance = booksTotal - portalTotal;
      return { ...item, pIgst, pCgst, pSgst, pCess, booksTotal, portalTotal, variance, hasHeadInput };
    });
  }, [sixLedgers, r3bSim, portalHeads, portalCreditBal, portalCashBal, portalLiabBal]);

  function exportCsv() {
    const header = ["Ledger", "Books IGST", "Books CGST", "Books SGST", "Books Cess", "Books Total", "Portal IGST", "Portal CGST", "Portal SGST", "Portal Cess", "Portal Total", "Variance (Books-Portal)"];
    const body = rows.map((r) => [
      r.label,
      r.books.igst.toFixed(2),
      r.books.cgst.toFixed(2),
      r.books.sgst.toFixed(2),
      r.books.cess.toFixed(2),
      r.booksTotal.toFixed(2),
      r.pIgst.toFixed(2),
      r.pCgst.toFixed(2),
      r.pSgst.toFixed(2),
      r.pCess.toFixed(2),
      r.portalTotal.toFixed(2),
      r.variance.toFixed(2),
    ]);
    const csv = "\uFEFF" + [header, ...body].map((row) => row.map(csvSafeCell).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `GST_Electronic_Ledgers_Recon_${entityGstin || "CO"}_${retPeriod}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  return (
    <div className="rounded-xl border border-indigo-200 bg-white p-4 shadow-sm space-y-4 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="font-bold text-slate-900 flex items-center gap-1.5">
            <Scale className="h-4 w-4 text-[#4c3cce]" />
            Head-Wise Electronic Ledger Matrix (IGST / CGST / SGST / Cess) — Period {retPeriod}
          </h4>
          <p className="text-[11px] text-slate-500">
            Reconcile Books GL vs GST Portal side-by-side for Credit, Cash (PMT-06/PMT-09), Liability (Part I/II), Reversal-Reclaim &amp; Negative Liability.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={exportCsv}
            className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-2.5 py-1.5 font-semibold text-emerald-800"
          >
            <Download className="h-3.5 w-3.5" /> Export Matrix CSV
          </button>
          {onNavigateApiHub && (
            <button
              type="button"
              onClick={onNavigateApiHub}
              className="rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-3 py-1.5 font-semibold text-white"
            >
              Open PMT-06 / PMT-09 / DRC-03 Hub
            </button>
          )}
        </div>
      </div>

      {/* Sub-ledger quick cards */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-2.5 text-[11px]">
        <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 p-2.5">
          <div className="font-bold text-emerald-800 uppercase text-[10px]">Goods ITC</div>
          <div className="font-mono font-extrabold text-emerald-950 text-sm">₹{fmt(itcGoods)}</div>
        </div>
        <div className="rounded-lg border border-indigo-200 bg-indigo-50/70 p-2.5">
          <div className="font-bold text-[#4c3cce] uppercase text-[10px]">Services ITC</div>
          <div className="font-mono font-extrabold text-slate-900 text-sm">₹{fmt(itcServices)}</div>
        </div>
        <div className="rounded-lg border border-sky-200 bg-sky-50/70 p-2.5">
          <div className="font-bold text-sky-800 uppercase text-[10px]">Capital Goods ITC</div>
          <div className="font-mono font-extrabold text-slate-900 text-sm">₹{fmt(itcCapitalGoods)}</div>
        </div>
        <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-2.5">
          <div className="font-bold text-amber-800 uppercase text-[10px]">RCM Cash Liab.</div>
          <div className="font-mono font-extrabold text-amber-950 text-sm">₹{fmt(sixLedgers.rcmStatement.rcmLiabilityTotal)}</div>
        </div>
        <div className="rounded-lg border border-rose-200 bg-rose-50/70 p-2.5">
          <div className="font-bold text-rose-800 uppercase text-[10px]">Blocked 17(5)/Susp.</div>
          <div className="font-mono font-extrabold text-rose-950 text-sm">₹{fmt(itcBlockedSuspended)}</div>
        </div>
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5">
          <div className="font-bold text-slate-700 uppercase text-[10px]">Neg. Liab. CarryFwd</div>
          <div className="font-mono font-extrabold text-slate-900 text-sm">₹{fmt(sixLedgers.negativeLiabilityStatement.carryForwardNegative)}</div>
        </div>
      </div>

      {/* Head-wise editable comparison table */}
      <div className="overflow-x-auto rounded-lg border border-slate-200">
        <table className="w-full text-[11px] min-w-[780px]">
          <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
            <tr>
              <th className="py-2 px-2.5 text-left">Electronic Ledger</th>
              <th className="py-2 px-2 text-right">Source</th>
              <th className="py-2 px-2 text-right">IGST (₹)</th>
              <th className="py-2 px-2 text-right">CGST (₹)</th>
              <th className="py-2 px-2 text-right">SGST (₹)</th>
              <th className="py-2 px-2 text-right">Cess (₹)</th>
              <th className="py-2 px-2 text-right">Total (₹)</th>
              <th className="py-2 px-2 text-right">Status / Diff</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {rows.map((r) => {
              const matched = r.portalTotal > 0 && Math.abs(r.variance) <= 1.0;
              return [
                <tr key={`${r.key}_books`} className="bg-white">
                  <td rowSpan={2} className="py-2 px-2.5 align-top border-r border-slate-100">
                    <div className="font-bold text-slate-900">{r.label}</div>
                    <div className="text-[10px] text-slate-500 mt-0.5">{r.note}</div>
                  </td>
                  <td className="py-1.5 px-2 text-right font-semibold text-slate-600">Books GL</td>
                  <td className="py-1.5 px-2 text-right font-mono">{fmt(r.books.igst)}</td>
                  <td className="py-1.5 px-2 text-right font-mono">{fmt(r.books.cgst)}</td>
                  <td className="py-1.5 px-2 text-right font-mono">{fmt(r.books.sgst)}</td>
                  <td className="py-1.5 px-2 text-right font-mono">{fmt(r.books.cess)}</td>
                  <td className="py-1.5 px-2 text-right font-mono font-bold text-slate-900">{fmt(r.booksTotal)}</td>
                  <td rowSpan={2} className="py-2 px-2 text-right align-middle border-l border-slate-100">
                    {r.portalTotal <= 0 ? (
                      <span className="inline-flex items-center rounded-full border border-slate-200 bg-slate-50 px-2 py-0.5 text-[10px] font-semibold text-slate-500">
                        Enter Portal
                      </span>
                    ) : matched ? (
                      <span className="inline-flex items-center gap-1 rounded-full border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800">
                        <CheckCircle2 className="h-3 w-3" /> Matched
                      </span>
                    ) : (
                      <div className="space-y-0.5">
                        <span className="inline-flex items-center gap-1 rounded-full border border-rose-300 bg-rose-50 px-2 py-0.5 text-[10px] font-bold text-rose-800">
                          <AlertTriangle className="h-3 w-3" /> Diff
                        </span>
                        <div className="font-mono text-[10px] font-bold text-rose-700">
                          {r.variance >= 0 ? "+" : ""}₹{fmt(r.variance)}
                        </div>
                      </div>
                    )}
                  </td>
                </tr>,
                <tr key={`${r.key}_portal`} className="bg-indigo-50/30">
                  <td className="py-1.5 px-2 text-right font-semibold text-[#4c3cce]">GST Portal</td>
                  {(["igst", "cgst", "sgst", "cess"] as const).map((head) => (
                    <td key={head} className="py-1 px-1.5 text-right">
                      <input
                        type="number"
                        value={portalHeads[r.key][head]}
                        onChange={(e) =>
                          setPortalHeads((prev) => ({
                            ...prev,
                            [r.key]: { ...prev[r.key], [head]: e.target.value },
                          }))
                        }
                        placeholder="0.00"
                        className="w-20 rounded border border-indigo-200 bg-white px-1.5 py-0.5 text-right font-mono text-[11px]"
                      />
                    </td>
                  ))}
                  <td className="py-1.5 px-2 text-right font-mono font-bold text-[#4c3cce]">
                    {fmt(r.portalTotal)}
                  </td>
                </tr>,
              ];
            })}
          </tbody>
        </table>
      </div>

      {/* Notice risk summary footer */}
      {noticeRisks.length > 0 && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-amber-950">
          <div className="flex items-center gap-1.5 font-semibold">
            <ShieldAlert className="h-4 w-4 text-amber-700 shrink-0" />
            <span>
              {noticeRisks.length} proactive GST notice trigger(s) detected in Books (ASMT-10 / DRC-01C / Rule 37 / Rule 138) — resolve before filing.
            </span>
          </div>
          {onNavigateApiHub && (
            <button
              type="button"
              onClick={onNavigateApiHub}
              className="rounded border border-amber-400 bg-white px-2 py-0.5 font-bold text-amber-900 hover:bg-amber-100"
            >
              Inspect Notices →
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * Unified Filing + Reconciliation Matrix covering all GST returns
 * (GSTR-1, 1A, IFF, 2A, 2B, IMS, 3B, PMT-06, CMP-08, 4, 5, 5A, 6, 7, 8, 9, 9B, 9C, 10, 11, ITC-04, DRC-03).
 */
export function AllGstReturnsUnifiedMatrix({
  vouchers,
  retPeriod,
  onOpenFiling,
  onOpenRecon,
}: {
  vouchers: Array<{
    voucher_type: string;
    taxable_amount?: string | number | null;
    assessable_value?: string | number | null;
    bill_of_entry_no?: string | null;
    gst_amount?: string | number | null;
    cgst_amount?: string | number | null;
    sgst_amount?: string | number | null;
    igst_amount?: string | number | null;
    is_import?: boolean | null;
    is_rcm?: boolean | null;
    is_eligible_for_itc?: boolean | null;
    party_gstin?: string | null;
    gst_recon_status?: string | null;
    gst_return_section?: string | null;
    status?: string | null;
  }>;
  retPeriod: string;
  onOpenFiling: (code: string) => void;
  onOpenRecon: (code: string) => void;
}) {
  const [freqFilter, setFreqFilter] = useState<"ALL" | "Monthly" | "Quarterly" | "Annual" | "Event-Based">("ALL");

  const stats = useMemo(() => {
    const g9 = buildGstr9And9c({ vouchers });
    const posted = vouchers.filter((v) => !v.status || v.status === "POSTED");
    const salesCnt = posted.filter((v) => v.voucher_type === "SALES").length;
    const purchCnt = posted.filter((v) => v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE").length;
    const noteCnt = posted.filter((v) => v.voucher_type === "CREDIT_NOTE" || v.voucher_type === "DEBIT_NOTE").length;
    const rcmCnt = posted.filter((v) => Boolean(v.is_rcm)).length;
    const reconMatched = posted.filter((v) =>
      /^(MATCHED|RECONCILED|AUTO_MATCHED|ACCEPTED)$/i.test(String(v.gst_recon_status || ""))
    ).length;
    return { g9, salesCnt, purchCnt, noteCnt, rcmCnt, reconMatched };
  }, [vouchers]);

  const filtered = useMemo(
    () =>
      ALL_GST_RETURNS_CATALOG.filter((item) =>
        freqFilter === "ALL" ? true : item.frequency === freqFilter
      ),
    [freqFilter]
  );

  const getReadiness = (code: string): { status: string; cls: string; detail: string } => {
    if (["GSTR-1", "GSTR-1A", "IFF"].includes(code)) {
      return {
        status: stats.salesCnt + stats.noteCnt > 0 ? "Ready to File" : "Nil / Idle",
        cls: stats.salesCnt > 0 ? "bg-emerald-50 text-emerald-800 border-emerald-200" : "bg-slate-50 text-slate-600 border-slate-200",
        detail: `${stats.salesCnt} sales • ${stats.noteCnt} CN/DN`,
      };
    }
    if (["GSTR-2A", "GSTR-2B", "IMS"].includes(code)) {
      return {
        status: stats.purchCnt > 0 ? `${stats.reconMatched}/${stats.purchCnt} Matched` : "No Inward",
        cls: stats.purchCnt > 0 && stats.reconMatched < stats.purchCnt
          ? "bg-amber-50 text-amber-800 border-amber-200"
          : "bg-emerald-50 text-emerald-800 border-emerald-200",
        detail: `${stats.purchCnt} purchase/expense bills`,
      };
    }
    if (code === "GSTR-3B") {
      return {
        status: "Rule 88A Ready",
        cls: "bg-indigo-50 text-[#4c3cce] border-indigo-200",
        detail: `${stats.rcmCnt} RCM • Turnover ₹${fmt(stats.g9.gstr9.annualTurnover)}`,
      };
    }
    if (code === "GSTR-9") {
      return {
        status: stats.g9.gstr9.mandatory ? "Mandatory (>₹2Cr)" : "Optional (≤₹2Cr)",
        cls: stats.g9.gstr9.mandatory ? "bg-rose-50 text-rose-800 border-rose-200" : "bg-slate-50 text-slate-600 border-slate-200",
        detail: `Table 4 ₹${fmt(stats.g9.gstr9.table4.totalTaxable)}`,
      };
    }
    if (code === "GSTR-9C") {
      return {
        status: stats.g9.gstr9c.mandatory ? "Mandatory (>₹5Cr)" : "Optional (≤₹5Cr)",
        cls: stats.g9.gstr9c.mandatory ? "bg-rose-50 text-rose-800 border-rose-200" : "bg-slate-50 text-slate-600 border-slate-200",
        detail: `Diff ₹${fmt(stats.g9.gstr9c.part2TurnoverRecon.unreconciledDiff)}`,
      };
    }
    return {
      status: "Supported",
      cls: "bg-slate-50 text-slate-600 border-slate-200",
      detail: "Filing & Recon Ready",
    };
  };

  return (
    <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm space-y-3 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 className="font-bold text-slate-900 flex items-center gap-1.5">
            <FileCheck2 className="h-4 w-4 text-[#4c3cce]" />
            All GST Returns — Unified Filing &amp; Reconciliation Matrix ({ALL_GST_RETURNS_CATALOG.length} Returns • {retPeriod})
          </h4>
          <p className="text-[11px] text-slate-500">
            Single cockpit for GSTR-1, 1A, IFF, 2A, 2B, IMS, 3B, 4, 5, 6, 7, 8, 9, 9C, 10, 11, CMP-08, PMT-06, ITC-04 &amp; DRC-03.
          </p>
        </div>
        <div className="flex flex-wrap gap-1">
          {(["ALL", "Monthly", "Quarterly", "Annual", "Event-Based"] as const).map((f) => (
            <button
              key={f}
              type="button"
              onClick={() => setFreqFilter(f)}
              className={`rounded-full border px-2.5 py-0.5 text-[10px] font-bold ${
                freqFilter === f ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-white border-slate-300 text-slate-600"
              }`}
            >
              {f}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto rounded-lg border border-slate-200 max-h-[380px] overflow-y-auto">
        <table className="w-full text-[11px] min-w-[760px]">
          <thead className="sticky top-0 bg-slate-100 text-slate-700 border-b border-slate-200">
            <tr>
              <th className="py-2 px-2.5 text-left">Return</th>
              <th className="py-2 px-2 text-left">Frequency / Due Rule</th>
              <th className="py-2 px-2 text-left">Section</th>
              <th className="py-2 px-2 text-left">Books Readiness</th>
              <th className="py-2 px-2.5 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.map((item) => {
              const rd = getReadiness(item.code);
              return (
                <tr key={item.code} className="hover:bg-indigo-50/30">
                  <td className="py-2 px-2.5">
                    <div className="font-bold text-slate-900">{item.code} <span className="font-normal text-slate-500">— {item.title}</span></div>
                    <div className="text-[10px] text-slate-500">{item.description}</div>
                  </td>
                  <td className="py-2 px-2 whitespace-nowrap">
                    <span className="font-semibold text-slate-800">{item.frequency}</span>
                    <div className="text-[10px] text-slate-500">{item.dueDateRule}</div>
                  </td>
                  <td className="py-2 px-2 font-mono text-[10px] text-slate-600 whitespace-nowrap">{item.cgstSection}</td>
                  <td className="py-2 px-2">
                    <span className={`inline-block rounded-full border px-2 py-0.5 text-[10px] font-bold ${rd.cls}`}>
                      {rd.status}
                    </span>
                    <div className="text-[10px] text-slate-500 mt-0.5">{rd.detail}</div>
                  </td>
                  <td className="py-2 px-2.5 text-right whitespace-nowrap space-x-1.5">
                    <button
                      type="button"
                      onClick={() => onOpenRecon(item.code)}
                      className="rounded border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 px-2 py-0.5 text-[10px] font-bold text-[#4c3cce]"
                    >
                      Reconcile
                    </button>
                    <button
                      type="button"
                      onClick={() => onOpenFiling(item.code)}
                      className="rounded border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 px-2 py-0.5 text-[10px] font-bold text-emerald-800"
                    >
                      File / Prep
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
