"use client";

import { useCallback, useEffect, useState } from "react";
import { csvSafeCell } from "@/lib/csv-safe";
import { ArrowLeft, ChevronRight, Download, ExternalLink, Layers, Menu, RefreshCw, X } from "lucide-react";
import { formatDateDdMmYy } from "@/lib/date-format";
import { downloadLedgerStatementPdf, downloadTabularReportPdf } from "@/lib/ledger-pdf";
import { cancelOrDeleteVoucher, type VoucherRowAction } from "@/lib/voucher-actions";
import { VoucherAlterationModal } from "./VoucherAlterationModal";

export interface DrilldownTarget {
  sourceReport: string;
  title: string;
  mode: "ACCOUNT" | "GROUP" | "VOUCHER_TYPE" | "CASH_FLOW" | "FUNDS_FLOW" | "PNL_SECTION" | "GST_MATRIX" | "PAYROLL" | "ALL";
  accountId?: string;
  accountName?: string;
  groupName?: string;
  voucherType?: string;
  supplyGeo?: string;
  gstRate?: number | string;
  fromDate?: string;
  toDate?: string;
  entityIds?: string[];
  summaryAmount?: number;
}

interface MonthRow {
  monthKey: string;
  monthLabel: string;
  openingBalance: number;
  debit: number;
  credit: number;
  netEffect: number;
  closingBalance: number;
  voucherCount: number;
  txnCount: number;
}

interface LedgerRow {
  accountId: string;
  accountName: string;
  glCode: string;
  debit: number;
  credit: number;
  netBalance: number;
  voucherCount: number;
}

interface VoucherLeg {
  accountId: string;
  accountName: string;
  glCode: string;
  debit: number;
  credit: number;
}

interface DrillVoucherRow {
  voucherId: string;
  voucherNumber: string;
  voucherType: string;
  voucherSubType: string;
  postingDate: string;
  partyName: string;
  narration: string;
  status: string;
  taxableAmount: number;
  gstAmount: number;
  totalAmount: number;
  debit: number;
  credit: number;
  netEffect: number;
  matchedLedgers: string[];
  effectSummary: string;
  allLegs: VoucherLeg[];
}

function fmt(n: number) {
  return Math.abs(Number(n || 0)).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtDrCr(n: number) {
  if (Math.abs(n) < 0.005) return "₹0.00";
  return `₹${fmt(n)} ${n >= 0 ? "Dr" : "Cr"}`;
}

export interface DrilldownNewEntryOpts {
  voucherType: string;
  entityId?: string;
  ledgerId?: string;
  ledgerName?: string;
  postingDate?: string;
}

export function UniversalReportDrilldownModal({
  tenantId,
  target,
  onClose,
  onOpenVoucherId,
  onVoucherMutated,
  onAddEntry,
}: {
  tenantId: string;
  target: DrilldownTarget | null;
  onClose: () => void;
  onOpenVoucherId?: (voucherId: string) => void;
  onVoucherMutated?: (msg: string) => void;
  onAddEntry?: (opts: DrilldownNewEntryOpts) => void;
}) {
  const [stack, setStack] = useState<Array<{ target: DrilldownTarget; month?: string; monthLabel?: string }>>([]);
  const [forwardStack, setForwardStack] = useState<Array<{ target: DrilldownTarget; month?: string; monthLabel?: string }>>([]);
  const [activeTab, setActiveTab] = useState<"months" | "ledgers">("months");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [expandedVoucherId, setExpandedVoucherId] = useState<string | null>(null);
  const [busyVoucherId, setBusyVoucherId] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [inlineAlterVoucherId, setInlineAlterVoucherId] = useState<string | null>(null);

  const openVoucherForAlter = useCallback(
    (voucherId: string) => {
      if (onOpenVoucherId) {
        onOpenVoucherId(voucherId);
        onClose();
      } else if (typeof window !== "undefined") {
        onClose();
        window.dispatchEvent(
          new CustomEvent("erp:open-voucher-in-studio", { detail: { voucherId } })
        );
      } else {
        setInlineAlterVoucherId(voucherId);
      }
    },
    [onOpenVoucherId, onClose]
  );

  const [monthSummary, setMonthSummary] = useState<{
    isInventoryFlow?: boolean;
    openingBalance: number;
    totalDebit: number;
    totalCredit: number;
    closingBalance: number;
    totalVouchers: number;
    availableRange?: { minDate: string; maxDate: string; totalCount: number } | null;
    monthlyRows: MonthRow[];
    ledgerBreakdown: LedgerRow[];
  } | null>(null);

  const [monthVouchers, setMonthVouchers] = useState<{
    month: string;
    monthLabel: string;
    totalDebit: number;
    totalCredit: number;
    voucherCount: number;
    vouchers: DrillVoucherRow[];
  } | null>(null);

  const [overrideFrom, setOverrideFrom] = useState<string>("");
  const [overrideTo, setOverrideTo] = useState<string>("");
  const [customVoucherRange, setCustomVoucherRange] = useState(false);

  useEffect(() => {
    queueMicrotask(() => {
      if (target) {
        setStack([{ target }]);
        setForwardStack([]);
        setOverrideFrom(target.fromDate || "");
        setOverrideTo(target.toDate || "");
        setActiveTab("months");
        setSelectedIdx(0);
        setExpandedVoucherId(null);
      } else {
        setStack([]);
        setForwardStack([]);
      }
    });
  }, [target]);

  const [todayIst] = useState(() => new Date(Date.now() + 330 * 60_000));
  const currentFrame = stack[stack.length - 1] ?? null;

  const triggerAddEntry = useCallback(
    (voucherType: string) => {
      if (!voucherType || !currentFrame) return;
      const singleEntityId =
        currentFrame.target.entityIds && currentFrame.target.entityIds.length === 1
          ? currentFrame.target.entityIds[0]
          : undefined;
      const opts: DrilldownNewEntryOpts = {
        voucherType,
        entityId: singleEntityId,
        ledgerId: currentFrame.target.accountId,
        ledgerName: currentFrame.target.accountName || (currentFrame.target.mode === "ACCOUNT" ? currentFrame.target.title : undefined),
        postingDate: currentFrame.month ? `${currentFrame.month}-01` : undefined,
      };
      onClose();
      if (onAddEntry) {
        onAddEntry(opts);
      } else if (typeof window !== "undefined") {
        window.dispatchEvent(new CustomEvent("erp:open-new-entry", { detail: opts }));
      }
    },
    [currentFrame, onAddEntry, onClose]
  );

  const shiftMonthKey = (ym: string, delta: number): string => {
    const [yy, mm] = ym.split("-").map(Number);
    if (!yy || !mm) return ym;
    const d = new Date(Date.UTC(yy, mm - 1 + delta, 1));
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
  };

  const formatYmLabel = (ym: string): string => {
    const [yy, mm] = ym.split("-").map(Number);
    const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return yy && mm >= 1 && mm <= 12 ? `${names[mm - 1]} ${yy}` : ym;
  };

  const stepCurrentMonth = (delta: number) => {
    if (!currentFrame?.month) return;
    const nextYm = shiftMonthKey(currentFrame.month, delta);
    const nextLbl = formatYmLabel(nextYm);
    setStack((prev) =>
      prev.map((fr, idx) =>
        idx === prev.length - 1 ? { ...fr, month: nextYm, monthLabel: nextLbl } : fr
      )
    );
    setExpandedVoucherId(null);
  };

  const shiftRangeYear = (delta: number) => {
    const defSy = todayIst.getUTCMonth() >= 3 ? todayIst.getUTCFullYear() : todayIst.getUTCFullYear() - 1;
    const f = overrideFrom || currentFrame?.target.fromDate || `${defSy}-04-01`;
    const t = overrideTo || currentFrame?.target.toDate || `${defSy + 1}-03-31`;
    const shiftDate = (iso: string) => {
      const yr = Number(iso.slice(0, 4)) + delta;
      const mm = Number(iso.slice(5, 7));
      const dd = Number(iso.slice(8, 10));
      if (!yr || !mm || !dd) return `${yr}${iso.slice(4)}`;
      const maxDay = new Date(Date.UTC(yr, mm, 0)).getUTCDate();
      return `${yr}-${String(mm).padStart(2, "0")}-${String(Math.min(dd, maxDay)).padStart(2, "0")}`;
    };
    setOverrideFrom(shiftDate(f));
    setOverrideTo(shiftDate(t));
  };

  const fetchFrame = useCallback(async (signal?: AbortSignal) => {
    if (!currentFrame || !tenantId) return;
    setLoading(true);
    setError(null);
    try {
      const t = currentFrame.target;
      const qs = new URLSearchParams({ tenantId, mode: t.mode });
      if (t.accountId) qs.set("accountId", t.accountId);
      if (t.accountName) qs.set("accountName", t.accountName);
      if (t.groupName) qs.set("groupName", t.groupName);
      if (t.voucherType) qs.set("voucherType", t.voucherType);
      if (t.supplyGeo) qs.set("supplyGeo", t.supplyGeo);
      if (t.gstRate !== undefined && t.gstRate !== "") qs.set("gstRate", String(t.gstRate));
      const effFrom = overrideFrom || t.fromDate || "";
      const effTo = overrideTo || t.toDate || "";
      const useCustomVouchers = customVoucherRange && Boolean(effFrom || effTo);
      if (effFrom && (!currentFrame.month || useCustomVouchers)) qs.set("fromDate", effFrom);
      if (effTo && (!currentFrame.month || useCustomVouchers)) qs.set("toDate", effTo);
      if (t.entityIds && t.entityIds.length > 0) {
        const cleanEntityIds = t.entityIds.filter((id) => Boolean(id) && id.toUpperCase() !== "ALL");
        if (cleanEntityIds.length > 0) qs.set("entityIds", cleanEntityIds.join(","));
      }
      if (useCustomVouchers) {
        qs.set("view", "vouchers");
      } else if (currentFrame.month) {
        qs.set("month", currentFrame.month);
      }

      const res = await fetch(`/api/accounting/report-drilldown?${qs.toString()}`, { cache: "no-store", signal });
      const rawText = await res.text();
      if (signal?.aborted) return;
      let json: Record<string, unknown> | null = null;
      try {
        json = rawText ? (JSON.parse(rawText) as Record<string, unknown>) : null;
      } catch {
        json = null;
      }
      if (!res.ok || !json) {
        throw new Error(String(json?.error || `Drill-down request failed (HTTP ${res.status})`));
      }
      if (json.level === "MONTH_VOUCHERS") {
        setMonthVouchers(json as unknown as NonNullable<typeof monthVouchers>);
        setMonthSummary(null);
      } else {
        setMonthSummary(json as unknown as NonNullable<typeof monthSummary>);
        setMonthVouchers(null);
      }
      setSelectedIdx(0);
    } catch (err) {
      if (signal?.aborted || (err instanceof DOMException && err.name === "AbortError")) return;
      setError(err instanceof Error ? err.message : "Failed to load drill-down");
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [currentFrame, tenantId, overrideFrom, overrideTo, customVoucherRange]);

  useEffect(() => {
    const ctrl = new AbortController();
    const id = setTimeout(() => {
      void fetchFrame(ctrl.signal);
    }, 0);
    return () => {
      clearTimeout(id);
      ctrl.abort();
    };
  }, [fetchFrame]);

  const goBack = useCallback(() => {
    if (stack.length > 1) {
      const popped = stack[stack.length - 1];
      setForwardStack((prev) => [popped, ...prev]);
      setStack((prev) => prev.slice(0, -1));
      setExpandedVoucherId(null);
    } else {
      onClose();
    }
  }, [stack, onClose]);

  const goForward = useCallback(() => {
    if (forwardStack.length === 0) return;
    const nextFrame = forwardStack[0];
    setForwardStack((prev) => prev.slice(1));
    setStack((prev) => [...prev, nextFrame]);
    setExpandedVoucherId(null);
  }, [forwardStack]);

  const drillIntoMonth = useCallback(
    (m: MonthRow) => {
      if (!currentFrame) return;
      setForwardStack([]);
      setStack((prev) => [...prev, { target: currentFrame.target, month: m.monthKey, monthLabel: m.monthLabel }]);
      setExpandedVoucherId(null);
    },
    [currentFrame]
  );

  const drillIntoLedger = useCallback(
    (l: LedgerRow) => {
      if (!currentFrame) return;
      setForwardStack([]);
      setStack((prev) => [
        ...prev,
        {
          target: {
            ...currentFrame.target,
            title: l.accountName,
            mode: "ACCOUNT",
            accountId: l.accountId,
            accountName: l.accountName,
            groupName: undefined,
          },
        },
      ]);
      setActiveTab("months");
      setExpandedVoucherId(null);
    },
    [currentFrame]
  );

  useEffect(() => {
    if (!currentFrame) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        goBack();
        return;
      }
      if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        goForward();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        goBack();
        return;
      }
      const listLen = monthVouchers
        ? monthVouchers.vouchers.length
        : activeTab === "months"
          ? monthSummary?.monthlyRows.length ?? 0
          : monthSummary?.ledgerBreakdown.length ?? 0;
      if (listLen === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSelectedIdx((i) => Math.min(listLen - 1, i + 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setSelectedIdx((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter") {
        e.preventDefault();
        if (monthVouchers) {
          const v = monthVouchers.vouchers[selectedIdx];
          if (v) {
            openVoucherForAlter(v.voucherId);
          }
        } else if (activeTab === "months" && monthSummary?.monthlyRows[selectedIdx]) {
          drillIntoMonth(monthSummary.monthlyRows[selectedIdx]);
        } else if (activeTab === "ledgers" && monthSummary?.ledgerBreakdown[selectedIdx]) {
          drillIntoLedger(monthSummary.ledgerBreakdown[selectedIdx]);
        }
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [currentFrame, goBack, goForward, monthVouchers, monthSummary, activeTab, selectedIdx, drillIntoMonth, drillIntoLedger, openVoucherForAlter]);

  if (!target || !currentFrame) return null;

  const exportCsv = () => {
    const rows: string[] = [];
    if (monthVouchers) {
      rows.push("Date,Voucher No,Type,Party,Debit,Credit,Accounting Effect,Narration");
      for (const v of monthVouchers.vouchers) {
        rows.push(
          [v.postingDate, v.voucherNumber, v.voucherType, v.partyName, v.debit.toFixed(2), v.credit.toFixed(2), v.effectSummary, v.narration]
            .map(csvSafeCell)
            .join(",")
        );
      }
    } else if (monthSummary) {
      if (monthSummary.isInventoryFlow) {
        rows.push("Month,Vouchers,Inward Cost,Outward Bill Value,Gross Diff (In - Out)");
        for (const m of monthSummary.monthlyRows) {
          rows.push(
            [m.monthLabel, m.voucherCount, m.debit, m.credit, m.netEffect]
              .map(csvSafeCell)
              .join(",")
          );
        }
      } else {
        rows.push("Month,Vouchers,Opening,Debit,Credit,Closing");
        for (const m of monthSummary.monthlyRows) {
          rows.push(
            [m.monthLabel, m.voucherCount, m.openingBalance, m.debit, m.credit, m.closingBalance]
              .map(csvSafeCell)
              .join(",")
          );
        }
      }
    }
    const blob = new Blob(["\uFEFF" + rows.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `drilldown_${currentFrame.target.title.replace(/[^a-z0-9]/gi, "_")}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const printReportPdf = () => {
    const periodTxt = currentFrame.monthLabel || `${overrideFrom || currentFrame.target.fromDate || ""} to ${overrideTo || currentFrame.target.toDate || ""}`;
    if (monthVouchers && monthVouchers.vouchers.length > 0) {
      downloadLedgerStatementPdf({
        companyName: currentFrame.target.sourceReport || "EasyAccount ERP",
        ledgerName: currentFrame.target.title,
        periodLabel: periodTxt || "All Dates",
        openingBalance: monthSummary?.openingBalance ?? 0,
        rows: monthVouchers.vouchers.map((v) => ({
          date: v.postingDate,
          voucherNo: v.voucherNumber,
          voucherType: v.voucherType,
          particulars: v.partyName || v.effectSummary || "",
          debit: v.debit,
          credit: v.credit,
          narration: v.narration || "",
        })),
      });
      return;
    }
    if (monthSummary && monthSummary.monthlyRows.length > 0) {
      downloadTabularReportPdf({
        companyName: currentFrame.target.sourceReport || "EasyAccount ERP",
        reportTitle: `${currentFrame.target.title} — Monthly Summary`,
        periodLabel: periodTxt || "All Dates",
        headers: monthSummary.isInventoryFlow
          ? ["Month", "Vouchers", "Inward Cost", "Outward Bill Value", "Gross Diff"]
          : ["Month", "Vouchers", "Opening", "Debit (Rs.)", "Credit (Rs.)", "Closing"],
        rows: monthSummary.monthlyRows.map((m) =>
          monthSummary.isInventoryFlow
            ? [m.monthLabel, m.voucherCount, m.debit, m.credit, m.netEffect]
            : [m.monthLabel, m.voucherCount, m.openingBalance, m.debit, m.credit, m.closingBalance]
        ),
        landscape: false,
      });
      return;
    }
    if (typeof window === "undefined") return;
    const prevTitle = document.title;
    document.title = `${currentFrame.target.sourceReport} - ${currentFrame.target.title} (${periodTxt})`;
    window.print();
    setTimeout(() => { document.title = prevTitle; }, 400);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[#fafbfe] text-xs overflow-hidden print:static print:inset-auto print:overflow-visible print:bg-white"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full h-full flex flex-col overflow-hidden print:h-auto print:overflow-visible">
        {/* Print-Only Company Header */}
        <div className="hidden print:block border-b-2 border-slate-900 pb-2 mb-3 px-4 pt-2">
          <div className="text-base font-extrabold text-slate-900">{currentFrame.target.sourceReport} — {currentFrame.target.title}</div>
          <div className="text-[11px] text-slate-700">
            Period: {currentFrame.monthLabel || `${overrideFrom || currentFrame.target.fromDate || "All"} → ${overrideTo || currentFrame.target.toDate || "All"}`} • Generated: {new Date().toLocaleString("en-IN")} • Live PostgreSQL Double-Entry Books
          </div>
        </div>
        {/* Full-Page Next-Stage Header + Breadcrumbs */}
        <div className="bg-[#1c1f2e] text-white px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-2 shrink-0 border-b border-indigo-900 print:hidden">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1 text-[10px] text-indigo-200 font-semibold">
              <Layers className="h-3.5 w-3.5 text-indigo-300" />
              <span>{currentFrame.target.sourceReport}</span>
              {stack.map((fr, idx) => (
                <span key={idx} className="inline-flex items-center gap-1">
                  <ChevronRight className="h-3 w-3 text-slate-400" />
                  <button
                    type="button"
                    onClick={() => setStack((prev) => prev.slice(0, idx + 1))}
                    className={`hover:underline ${idx === stack.length - 1 ? "text-white font-bold" : "text-indigo-200"}`}
                  >
                    {fr.monthLabel ? `${fr.target.title} (${fr.monthLabel})` : fr.target.title}
                  </button>
                </span>
              ))}
            </div>
            <div className="text-sm sm:text-base font-bold truncate mt-0.5">
              {currentFrame.monthLabel
                ? `${currentFrame.target.title} — ${currentFrame.monthLabel} Transactions & Dr/Cr Effect`
                : `${currentFrame.target.title} — Month-Wise Summary (Enter / Click to Drill)`}
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent("erp:toggle-menu"))}
              className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/60 bg-indigo-500/20 hover:bg-indigo-500/35 px-2.5 py-1.5 text-[11px] font-bold text-indigo-100"
              title="Show Navigation Menu"
            >
              <Menu className="h-3.5 w-3.5" /> Menu
            </button>
            <select
              defaultValue=""
              onChange={(e) => {
                const vt = e.target.value;
                e.target.value = "";
                if (vt) triggerAddEntry(vt);
              }}
              aria-label="Add or enter voucher from drilldown"
              className="rounded-lg bg-emerald-500 hover:bg-emerald-400 px-2.5 py-1.5 text-[11px] font-bold text-slate-950 cursor-pointer"
              title="Create / Enter any voucher type directly from this drill-down"
            >
              <option value="">+ Add Entry ▾</option>
              <option value="SALES">Sales Invoice</option>
              <option value="PURCHASE">Purchase Bill</option>
              <option value="PAYMENT">Payment (Bank)</option>
              <option value="RECEIPT">Receipt (Bank)</option>
              <option value="CASH_PAYMENT">Cash Payment</option>
              <option value="CASH_RECEIPT">Cash Receipt</option>
              <option value="CONTRA">Contra (Transfer)</option>
              <option value="JOURNAL">Journal Entry</option>
              <option value="CREDIT_NOTE">Credit Note</option>
              <option value="DEBIT_NOTE">Debit Note</option>
            </select>
            <button type="button" onClick={goBack} className="inline-flex items-center gap-1 rounded-lg bg-white/10 hover:bg-white/20 px-2.5 py-1.5 font-semibold" title="Back (Alt+Left / Esc)">
              <ArrowLeft className="h-3.5 w-3.5" /> {stack.length > 1 ? "Back" : "Return to Report"}
            </button>
            <button
              type="button"
              disabled={forwardStack.length === 0}
              onClick={goForward}
              className="inline-flex items-center gap-1 rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-35 px-2.5 py-1.5 font-semibold"
              title="Forward (Alt+Right)"
            >
              Forward →
            </button>
            <button type="button" onClick={exportCsv} className="inline-flex items-center gap-1 rounded-lg bg-white/10 hover:bg-white/20 px-2.5 py-1.5 font-semibold">
              <Download className="h-3.5 w-3.5" /> CSV
            </button>
            <button type="button" onClick={printReportPdf} className="inline-flex items-center gap-1 rounded-lg bg-emerald-500/80 hover:bg-emerald-500 px-2.5 py-1.5 font-semibold text-white">
              <Download className="h-3.5 w-3.5" /> PDF
            </button>
            <button type="button" onClick={() => void fetchFrame()} className="rounded-lg bg-white/10 hover:bg-white/20 p-1.5" title="Refresh">
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`} />
            </button>
            <button type="button" onClick={onClose} aria-label="Close report drilldown" className="rounded-lg bg-white/10 hover:bg-white/20 p-1.5" title="Close (Esc)">
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* In-Place Period / Month Stepper Bar (with Custom Range everywhere!) */}
        <div className="bg-white border-b border-slate-200 px-4 sm:px-6 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0">
          {currentFrame.month ? (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => { setCustomVoucherRange(false); stepCurrentMonth(-1); }}
                className="rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1 font-semibold text-[#4c3cce]"
              >
                ← Prev Month
              </button>
              <span className="font-bold text-slate-900 px-1.5">
                {customVoucherRange ? `${overrideFrom || "..."} → ${overrideTo || "..."}` : currentFrame.monthLabel}
              </span>
              <button
                type="button"
                onClick={() => { setCustomVoucherRange(false); stepCurrentMonth(1); }}
                className="rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 px-2.5 py-1 font-semibold text-[#4c3cce]"
              >
                Next Month →
              </button>
              <span className="h-4 w-px bg-slate-200 mx-0.5 hidden sm:inline-block" />
              <label className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600">
                From
                <input
                  type="date"
                  value={overrideFrom}
                  onChange={(e) => { setOverrideFrom(e.target.value); setCustomVoucherRange(true); }}
                  className="rounded border border-slate-300 px-2 py-0.5 font-mono text-[11px]"
                />
              </label>
              <label className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600">
                To
                <input
                  type="date"
                  value={overrideTo}
                  onChange={(e) => { setOverrideTo(e.target.value); setCustomVoucherRange(true); }}
                  className="rounded border border-slate-300 px-2 py-0.5 font-mono text-[11px]"
                />
              </label>
              {(() => {
                const curSy = todayIst.getUTCMonth() >= 3 ? todayIst.getUTCFullYear() : todayIst.getUTCFullYear() - 1;
                const prevSy = curSy - 1;
                return (
                  <>
                    <button
                      type="button"
                      onClick={() => { setOverrideFrom(`${prevSy}-04-01`); setOverrideTo(`${curSy}-03-31`); setCustomVoucherRange(true); }}
                      className="rounded border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 px-2 py-1 text-[10px] font-semibold text-[#4c3cce]"
                    >
                      FY {String(prevSy).slice(-2)}-{String(curSy).slice(-2)}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setOverrideFrom(`${curSy}-04-01`); setOverrideTo(`${curSy + 1}-03-31`); setCustomVoucherRange(true); }}
                      className="rounded border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 px-2 py-1 text-[10px] font-semibold text-[#4c3cce]"
                    >
                      FY {String(curSy).slice(-2)}-{String(curSy + 1).slice(-2)}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setOverrideFrom("2017-07-01"); setOverrideTo(`${curSy + 1}-03-31`); setCustomVoucherRange(true); }}
                      className="rounded border border-slate-300 bg-white hover:bg-slate-50 px-2 py-1 text-[10px] font-semibold text-slate-700"
                    >
                      All Years
                    </button>
                  </>
                );
              })()}
              {customVoucherRange && (
                <button
                  type="button"
                  onClick={() => setCustomVoucherRange(false)}
                  className="rounded border border-amber-300 bg-amber-50 hover:bg-amber-100 px-2 py-1 text-[10px] font-semibold text-amber-900"
                >
                  Reset Month
                </button>
              )}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => shiftRangeYear(-1)}
                className="rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 px-2 py-1 font-semibold text-slate-700"
              >
                ← Prev FY
              </button>
              <label className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600">
                From
                <input
                  type="date"
                  value={overrideFrom}
                  onChange={(e) => setOverrideFrom(e.target.value)}
                  className="rounded border border-slate-300 px-2 py-0.5 font-mono text-[11px]"
                />
              </label>
              <label className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-600">
                To
                <input
                  type="date"
                  value={overrideTo}
                  onChange={(e) => setOverrideTo(e.target.value)}
                  className="rounded border border-slate-300 px-2 py-0.5 font-mono text-[11px]"
                />
              </label>
              <button
                type="button"
                onClick={() => shiftRangeYear(1)}
                className="rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 px-2 py-1 font-semibold text-slate-700"
              >
                Next FY →
              </button>
              {(() => {
                const curSy = todayIst.getUTCMonth() >= 3 ? todayIst.getUTCFullYear() : todayIst.getUTCFullYear() - 1;
                const prevSy = curSy - 1;
                return (
                  <>
                    <button
                      type="button"
                      onClick={() => { setOverrideFrom(`${prevSy}-04-01`); setOverrideTo(`${curSy}-03-31`); }}
                      className="rounded border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 px-2 py-1 text-[10px] font-semibold text-[#4c3cce]"
                    >
                      FY {String(prevSy).slice(-2)}-{String(curSy).slice(-2)}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setOverrideFrom(`${curSy}-04-01`); setOverrideTo(`${curSy + 1}-03-31`); }}
                      className="rounded border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 px-2 py-1 text-[10px] font-semibold text-[#4c3cce]"
                    >
                      FY {String(curSy).slice(-2)}-{String(curSy + 1).slice(-2)}
                    </button>
                    <button
                      type="button"
                      onClick={() => { setOverrideFrom("2017-07-01"); setOverrideTo(`${curSy + 1}-03-31`); }}
                      className="rounded border border-slate-300 bg-white hover:bg-slate-50 px-2 py-1 text-[10px] font-semibold text-slate-700"
                    >
                      All Years
                    </button>
                  </>
                );
              })()}
            </div>
          )}
          <span className="text-[10px] text-slate-500">
            Full-Page Stage View • Change period directly in-place • Keyboard: ↑/↓ Enter Esc
          </span>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-auto p-4 sm:p-6 space-y-3">
          {error && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-rose-800 font-semibold">{error}</div>
          )}

          {loading && !monthSummary && !monthVouchers && (
            <div className="py-10 text-center text-slate-500 font-semibold">Loading live PostgreSQL drill-down...</div>
          )}

          {/* LEVEL 2: MONTH-WISE SUMMARY (+ LEDGER BREAKDOWN FOR GROUPS) */}
          {monthSummary && (
            <>
              <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-5 gap-2">
                <div className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <div className="text-[10px] font-bold uppercase text-slate-500">
                    {monthSummary.isInventoryFlow ? "Valuation Basis" : "Opening Bal"}
                  </div>
                  <div className="font-mono text-[11px] sm:text-xs font-bold tabular-nums break-words text-slate-900 mt-0.5">
                    {monthSummary.isInventoryFlow ? "Qty × Avg Cost" : fmtDrCr(monthSummary.openingBalance)}
                  </div>
                </div>
                <div className="min-w-0 rounded-lg border border-sky-200 bg-sky-50 p-2.5">
                  <div className="text-[10px] font-bold uppercase text-sky-700">
                    {monthSummary.isInventoryFlow ? "Inward (Cost Flow)" : "Total Debit"}
                  </div>
                  <div className="font-mono text-[11px] sm:text-xs font-bold tabular-nums break-words text-sky-900 mt-0.5">₹{fmt(monthSummary.totalDebit)}</div>
                </div>
                <div className="min-w-0 rounded-lg border border-emerald-200 bg-emerald-50 p-2.5">
                  <div className="text-[10px] font-bold uppercase text-emerald-700">
                    {monthSummary.isInventoryFlow ? "Outward (Bill Value)" : "Total Credit"}
                  </div>
                  <div className="font-mono text-[11px] sm:text-xs font-bold tabular-nums break-words text-emerald-900 mt-0.5">₹{fmt(monthSummary.totalCredit)}</div>
                </div>
                <div className="min-w-0 rounded-lg border border-indigo-200 bg-indigo-50 p-2.5">
                  <div className="text-[10px] font-bold uppercase text-[#4c3cce]">
                    {monthSummary.isInventoryFlow ? "Master Stock Value" : "Closing Bal"}
                  </div>
                  <div className="font-mono text-[11px] sm:text-xs font-bold tabular-nums break-words text-[#4c3cce] mt-0.5">
                    {monthSummary.isInventoryFlow ? `₹${fmt(monthSummary.closingBalance)}` : fmtDrCr(monthSummary.closingBalance)}
                  </div>
                </div>
                <div className="min-w-0 rounded-lg border border-slate-200 bg-slate-50 p-2.5">
                  <div className="text-[10px] font-bold uppercase text-slate-500">Vouchers</div>
                  <div className="font-mono text-[11px] sm:text-xs font-bold tabular-nums break-words text-slate-900 mt-0.5">{monthSummary.totalVouchers}</div>
                </div>
              </div>
              {monthSummary.isInventoryFlow && (
                <div className="rounded-lg border border-sky-200 bg-sky-50/80 px-3 py-1.5 text-[11px] text-sky-900">
                  Historical <strong>Outward</strong> movement values reflect sales bill amounts rather than FIFO/avg cost. Master Stock Value reconciles 1:1 with Trading A/c &amp; Balance Sheet using <code>inventory_items (qty_on_hand × avg_cost)</code>.
                </div>
              )}

              {monthSummary.ledgerBreakdown.length > 1 && (
                <div className="flex items-center gap-2 bg-slate-100 p-1 rounded-lg w-fit">
                  <button
                    type="button"
                    onClick={() => { setActiveTab("months"); setSelectedIdx(0); }}
                    className={`rounded-md px-3 py-1 font-semibold ${activeTab === "months" ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600"}`}
                  >
                    Month-Wise ({monthSummary.monthlyRows.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => { setActiveTab("ledgers"); setSelectedIdx(0); }}
                    className={`rounded-md px-3 py-1 font-semibold ${activeTab === "ledgers" ? "bg-white text-[#4c3cce] shadow-sm" : "text-slate-600"}`}
                  >
                    {monthSummary.isInventoryFlow ? `SKUs in Group (${monthSummary.ledgerBreakdown.length})` : `Ledgers in Group (${monthSummary.ledgerBreakdown.length})`}
                  </button>
                </div>
              )}

              {activeTab === "months" ? (
                <div className="border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2 text-left font-bold">Month</th>
                        <th className="px-2 py-2 text-right font-bold">Vouchers</th>
                        {!monthSummary.isInventoryFlow && <th className="px-3 py-2 text-right font-bold">Opening (₹)</th>}
                        <th className="px-3 py-2 text-right font-bold">{monthSummary.isInventoryFlow ? "Inward Cost (₹)" : "Debit (₹)"}</th>
                        <th className="px-3 py-2 text-right font-bold">{monthSummary.isInventoryFlow ? "Outward Bill (₹)" : "Credit (₹)"}</th>
                        <th className="px-3 py-2 text-right font-bold">{monthSummary.isInventoryFlow ? "In − Out Flow (₹)" : "Closing (₹)"}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {monthSummary.monthlyRows.length === 0 ? (
                        <tr>
                          <td colSpan={monthSummary.isInventoryFlow ? 5 : 6} className="px-4 py-8 text-center text-slate-500 space-y-2">
                            <div>No posted transactions found for this item in the selected period.</div>
                            {monthSummary.availableRange && monthSummary.availableRange.totalCount > 0 && (
                              <div className="inline-flex flex-wrap items-center justify-center gap-2 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-[11px] text-indigo-950">
                                <span>
                                  <strong>{monthSummary.availableRange.totalCount.toLocaleString("en-IN")}</strong> posted transaction(s) exist between{" "}
                                  <strong className="font-mono">{monthSummary.availableRange.minDate}</strong> and{" "}
                                  <strong className="font-mono">{monthSummary.availableRange.maxDate}</strong>.
                                </span>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setOverrideFrom(monthSummary.availableRange!.minDate);
                                    setOverrideTo(monthSummary.availableRange!.maxDate);
                                  }}
                                  className="rounded-md bg-[#4c3cce] px-2.5 py-1 text-[10px] font-bold text-white hover:bg-[#3f31b8]"
                                >
                                  View All Entries ({monthSummary.availableRange.totalCount})
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ) : (
                        monthSummary.monthlyRows.map((m, idx) => (
                          <tr
                            key={m.monthKey}
                            onClick={() => drillIntoMonth(m)}
                            onMouseEnter={() => setSelectedIdx(idx)}
                            className={`cursor-pointer transition ${
                              idx === selectedIdx ? "bg-indigo-100 text-indigo-950 font-semibold" : "hover:bg-indigo-50/60"
                            }`}
                          >
                            <td className="px-3 py-2 font-semibold flex items-center gap-1.5">
                              <ChevronRight className="h-3.5 w-3.5 text-[#4c3cce]" />
                              {m.monthLabel}
                            </td>
                            <td className="px-2 py-2 text-right font-mono">{m.voucherCount}</td>
                            {!monthSummary.isInventoryFlow && (
                              <td className="px-3 py-2 text-right font-mono">{fmtDrCr(m.openingBalance)}</td>
                            )}
                            <td className="px-3 py-2 text-right font-mono text-sky-800">{m.debit > 0 ? `₹${fmt(m.debit)}` : "—"}</td>
                            <td className="px-3 py-2 text-right font-mono text-emerald-800">{m.credit > 0 ? `₹${fmt(m.credit)}` : "—"}</td>
                            <td className="px-3 py-2 text-right font-mono font-bold">
                              {monthSummary.isInventoryFlow
                                ? `${m.netEffect < 0 ? "−" : ""}₹${fmt(m.netEffect)}`
                                : fmtDrCr(m.closingBalance)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                    {monthSummary.monthlyRows.length > 0 && (
                      <tfoot className="bg-slate-900 text-white font-mono font-bold">
                        <tr>
                          <td className="px-3 py-2 font-sans">TOTAL ({monthSummary.monthlyRows.length} Months)</td>
                          <td className="px-2 py-2 text-right">{monthSummary.totalVouchers}</td>
                          {!monthSummary.isInventoryFlow && (
                            <td className="px-3 py-2 text-right">{fmtDrCr(monthSummary.openingBalance)}</td>
                          )}
                          <td className="px-3 py-2 text-right">₹{fmt(monthSummary.totalDebit)}</td>
                          <td className="px-3 py-2 text-right">₹{fmt(monthSummary.totalCredit)}</td>
                          <td className="px-3 py-2 text-right">
                            {monthSummary.isInventoryFlow
                              ? `Stock ₹${fmt(monthSummary.closingBalance)}`
                              : fmtDrCr(monthSummary.closingBalance)}
                          </td>
                        </tr>
                      </tfoot>
                    )}
                  </table>
                </div>
              ) : (
                <div className="border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                      <tr>
                        <th className="px-3 py-2 text-left font-bold">{monthSummary.isInventoryFlow ? "SKU" : "GL Code"}</th>
                        <th className="px-3 py-2 text-left font-bold">{monthSummary.isInventoryFlow ? "Item Name" : "Ledger Name (Enter to view Months)"}</th>
                        <th className="px-2 py-2 text-right font-bold">Vouchers</th>
                        <th className="px-3 py-2 text-right font-bold">{monthSummary.isInventoryFlow ? "Inward Cost (₹)" : "Debit (₹)"}</th>
                        <th className="px-3 py-2 text-right font-bold">{monthSummary.isInventoryFlow ? "Outward Bill (₹)" : "Credit (₹)"}</th>
                        <th className="px-3 py-2 text-right font-bold">{monthSummary.isInventoryFlow ? "Stock Value (₹)" : "Net (₹)"}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {monthSummary.ledgerBreakdown.map((l, idx) => (
                        <tr
                          key={l.accountId}
                          onClick={() => { if (!monthSummary.isInventoryFlow) drillIntoLedger(l); }}
                          onMouseEnter={() => setSelectedIdx(idx)}
                          className={`${monthSummary.isInventoryFlow ? "hover:bg-slate-50" : "cursor-pointer hover:bg-indigo-50/60"} ${
                            idx === selectedIdx ? "bg-indigo-100 text-indigo-950 font-semibold" : ""
                          }`}
                        >
                          <td className="px-3 py-2 font-mono text-slate-500">{l.glCode}</td>
                          <td className="px-3 py-2 font-semibold flex items-center gap-1">
                            {!monthSummary.isInventoryFlow && <ChevronRight className="h-3.5 w-3.5 text-[#4c3cce]" />} {l.accountName}
                          </td>
                          <td className="px-2 py-2 text-right font-mono">{l.voucherCount}</td>
                          <td className="px-3 py-2 text-right font-mono">{l.debit > 0 ? `₹${fmt(l.debit)}` : "—"}</td>
                          <td className="px-3 py-2 text-right font-mono">{l.credit > 0 ? `₹${fmt(l.credit)}` : "—"}</td>
                          <td className="px-3 py-2 text-right font-mono font-bold">
                            {monthSummary.isInventoryFlow ? `₹${fmt(l.netBalance)}` : fmtDrCr(l.netBalance)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          )}

          {/* LEVEL 3: MONTH VOUCHERS + ACCOUNTING Dr/Cr EFFECT + OPEN SOURCE VOUCHER */}
          {monthVouchers && (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50/70 px-3 py-2">
                <div className="font-bold text-indigo-950">
                  {monthVouchers.monthLabel}: {monthVouchers.voucherCount} Vouchers • Debit ₹{fmt(monthVouchers.totalDebit)} • Credit ₹{fmt(monthVouchers.totalCredit)}
                </div>
                <div className="text-[10px] font-semibold text-indigo-800">
                  Click / Enter on any voucher to open source voucher in Studio (Alt: click &quot;Show Effect&quot; for full Dr/Cr legs)
                </div>
              </div>
              {actionMsg && (
                <div
                  className={`rounded-lg border px-3 py-1.5 text-[11px] flex items-center justify-between ${
                    actionMsg.kind === "err"
                      ? "bg-rose-50 border-rose-200 text-rose-800"
                      : "bg-emerald-50 border-emerald-200 text-emerald-800"
                  }`}
                >
                  <span>{actionMsg.text}</span>
                  <button type="button" onClick={() => setActionMsg(null)} className="font-bold">×</button>
                </div>
              )}
              <div className="border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-100 text-slate-700 border-b border-slate-200">
                    <tr>
                      <th className="px-2.5 py-2 text-left font-bold">Date</th>
                      <th className="px-2.5 py-2 text-left font-bold">Voucher No</th>
                      <th className="px-2 py-2 text-left font-bold">Type</th>
                      <th className="px-2.5 py-2 text-left font-bold">Party &amp; Accounting Effect (Dr ⇄ Cr)</th>
                      <th className="px-2.5 py-2 text-right font-bold">Debit (₹)</th>
                      <th className="px-2.5 py-2 text-right font-bold">Credit (₹)</th>
                      <th className="px-2.5 py-2 text-right font-bold">Source</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {monthVouchers.vouchers.length === 0 ? (
                      <tr>
                        <td colSpan={7} className="px-4 py-8 text-center text-slate-500">No vouchers in this month.</td>
                      </tr>
                    ) : (
                      monthVouchers.vouchers.map((v, idx) => {
                        const isExpanded = expandedVoucherId === v.voucherId;
                        const isUnconfirmed = v.status === "DRAFT" || v.status === "OPTIONAL";
                        return (
                          <tr
                            key={v.voucherId}
                            onMouseEnter={() => setSelectedIdx(idx)}
                            className={`transition ${
                              isUnconfirmed
                                ? "bg-yellow-100/90 border-l-4 border-l-yellow-500 hover:bg-yellow-100"
                                : idx === selectedIdx
                                  ? "bg-indigo-50/90"
                                  : "hover:bg-slate-50"
                            }`}
                          >
                            <td className="px-2.5 py-2 font-mono whitespace-nowrap align-top">{formatDateDdMmYy(v.postingDate)}</td>
                            <td className="px-2.5 py-2 font-mono font-bold text-[#4c3cce] whitespace-nowrap align-top">{v.voucherNumber}</td>
                            <td className="px-2 py-2 align-top space-y-1">
                              <span className="rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 text-[10px] font-bold text-slate-700 whitespace-nowrap">
                                {v.voucherType}
                              </span>
                              {isUnconfirmed && (
                                <div className="rounded bg-yellow-300 border border-yellow-500 px-1 py-0.5 text-[9px] font-bold text-amber-950 whitespace-nowrap">
                                  {v.status} — Hold
                                </div>
                              )}
                            </td>
                            <td className="px-2.5 py-2 align-top">
                              <div className="font-semibold text-slate-900">{v.partyName || v.matchedLedgers.join(", ") || "—"}</div>
                              {v.effectSummary && (
                                <div className="text-[10px] font-mono text-indigo-800 mt-0.5">{v.effectSummary}</div>
                              )}
                              {v.narration && (
                                <div className="text-[10px] text-slate-500 mt-0.5 line-clamp-1">{v.narration}</div>
                              )}
                              {isExpanded && v.allLegs.length > 0 && (
                                <div className="mt-1.5 rounded border border-indigo-200 bg-white p-2 space-y-0.5">
                                  <div className="text-[10px] font-bold text-slate-600 uppercase">Full Journal Effect (Double-Entry)</div>
                                  {v.allLegs.map((leg, li) => (
                                    <div key={li} className="flex justify-between gap-2 font-mono text-[10px]">
                                      <span className="truncate">{leg.glCode ? `${leg.glCode} ` : ""}{leg.accountName}</span>
                                      <span>
                                        {leg.debit > 0 ? <span className="text-sky-800">Dr ₹{fmt(leg.debit)}</span> : null}
                                        {leg.credit > 0 ? <span className="text-emerald-800">Cr ₹{fmt(leg.credit)}</span> : null}
                                      </span>
                                    </div>
                                  ))}
                                </div>
                              )}
                              <button
                                type="button"
                                onClick={(e) => { e.stopPropagation(); setExpandedVoucherId(isExpanded ? null : v.voucherId); }}
                                className="text-[10px] font-semibold text-[#4c3cce] hover:underline mt-0.5"
                              >
                                {isExpanded ? "Hide Dr/Cr Legs" : `Show All ${v.allLegs.length} Dr/Cr Legs`}
                              </button>
                            </td>
                            <td className="px-2.5 py-2 text-right font-mono align-top text-sky-900">{v.debit > 0 ? `₹${fmt(v.debit)}` : "—"}</td>
                            <td className="px-2.5 py-2 text-right font-mono align-top text-emerald-900">{v.credit > 0 ? `₹${fmt(v.credit)}` : "—"}</td>
                            <td className="px-2.5 py-2 text-right align-top whitespace-nowrap">
                              <div className="inline-flex flex-wrap items-center justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                                <button
                                  type="button"
                                  onClick={() => openVoucherForAlter(v.voucherId)}
                                  className="inline-flex items-center gap-1 rounded-md bg-[#4c3cce] text-white px-2 py-1 text-[10px] font-bold hover:bg-[#3f31b8] whitespace-nowrap"
                                  title="Alter / edit voucher"
                                >
                                  Alter <ExternalLink className="h-3 w-3" />
                                </button>
                                {v.status !== "CANCELLED" && (
                                  <button
                                    type="button"
                                    disabled={busyVoucherId === v.voucherId}
                                    onClick={async () => {
                                      setBusyVoucherId(v.voucherId);
                                      setActionMsg(null);
                                      try {
                                        const res = await cancelOrDeleteVoucher({
                                          tenantId,
                                          voucherId: v.voucherId,
                                          voucherNumber: v.voucherNumber,
                                          action: "cancel" as VoucherRowAction,
                                        });
                                        if (res.ok) {
                                          setActionMsg({ kind: "ok", text: res.message });
                                          onVoucherMutated?.(res.message);
                                          await fetchFrame();
                                        } else if (!res.aborted) {
                                          setActionMsg({ kind: "err", text: res.error });
                                        }
                                      } finally {
                                        setBusyVoucherId(null);
                                      }
                                    }}
                                    title="Cancel voucher (sets CANCELLED, keeps serial for GSTR-1 Table 13)"
                                    className="rounded-md border border-amber-300 bg-amber-50 hover:bg-amber-100 px-1.5 py-1 text-[10px] font-bold text-amber-900 disabled:opacity-40"
                                  >
                                    Cancel
                                  </button>
                                )}
                                <button
                                  type="button"
                                  disabled={busyVoucherId === v.voucherId}
                                  onClick={async () => {
                                    setBusyVoucherId(v.voucherId);
                                    setActionMsg(null);
                                    try {
                                      const res = await cancelOrDeleteVoucher({
                                        tenantId,
                                        voucherId: v.voucherId,
                                        voucherNumber: v.voucherNumber,
                                        action: "delete" as VoucherRowAction,
                                      });
                                      if (res.ok) {
                                        setActionMsg({ kind: "ok", text: res.message });
                                        onVoucherMutated?.(res.message);
                                        await fetchFrame();
                                      } else if (!res.aborted) {
                                        setActionMsg({ kind: "err", text: res.error });
                                      }
                                    } finally {
                                      setBusyVoucherId(null);
                                    }
                                  }}
                                  title="Permanently delete voucher (requires Delete permission)"
                                  className="rounded-md border border-rose-300 bg-rose-50 hover:bg-rose-100 px-1.5 py-1 text-[10px] font-bold text-rose-800 disabled:opacity-40"
                                >
                                  Del
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                  {monthVouchers.vouchers.length > 0 && (
                    <tfoot className="bg-slate-900 text-white font-mono font-bold">
                      <tr>
                        <td colSpan={4} className="px-2.5 py-2 font-sans">TOTAL ({monthVouchers.voucherCount} Vouchers)</td>
                        <td className="px-2.5 py-2 text-right">₹{fmt(monthVouchers.totalDebit)}</td>
                        <td className="px-2.5 py-2 text-right">₹{fmt(monthVouchers.totalCredit)}</td>
                        <td />
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
            </>
          )}
        </div>

        <div className="bg-slate-50 border-t border-slate-200 px-4 py-1.5 text-[10px] text-slate-500 flex items-center justify-between shrink-0">
          <span>Keyboard: <strong>↑ / ↓</strong> Navigate • <strong>Enter</strong> Drill Down / Alter Voucher • <strong>Esc</strong> Back</span>
          <span>Live PostgreSQL Double-Entry Source</span>
        </div>
      </div>
      {inlineAlterVoucherId && (
        <VoucherAlterationModal
          tenantId={tenantId}
          voucherId={inlineAlterVoucherId}
          initialMode="alter"
          onClose={() => setInlineAlterVoucherId(null)}
          onOpenInStudio={(vid) => {
            setInlineAlterVoucherId(null);
            openVoucherForAlter(vid);
          }}
          onMutated={(msg) => {
            setActionMsg({ kind: "ok", text: msg });
            onVoucherMutated?.(msg);
            void fetchFrame();
          }}
        />
      )}
    </div>
  );
}
