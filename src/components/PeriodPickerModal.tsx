"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Calendar, X } from "lucide-react";
import {
  formatDateDdMmYy,
  formatDateLongDdMmmYyyy,
  parseSmartPeriodDate,
} from "@/lib/date-format";

interface PeriodPickerModalProps {
  open: boolean;
  currentFrom: string;
  currentTo: string;
  currentAllDates?: boolean;
  allowAllDates?: boolean;
  onClose: () => void;
  onApply: (period: { from: string; to: string; allDates?: boolean }) => void;
}

function getMonthBoundsIso(offsetMonths: number): { from: string; to: string; label: string } {
  const ist = new Date(Date.now() + 330 * 60_000);
  const base = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() + offsetMonths, 1));
  const y = base.getUTCFullYear();
  const m = base.getUTCMonth() + 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, "0");
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return {
    from: `${y}-${mm}-01`,
    to: `${y}-${mm}-${String(last).padStart(2, "0")}`,
    label: `${months[m - 1]} ${String(y).slice(-2)}`,
  };
}

export function PeriodPickerModal({
  open,
  currentFrom,
  currentTo,
  currentAllDates = false,
  allowAllDates = true,
  onClose,
  onApply,
}: PeriodPickerModalProps) {
  const [fromText, setFromText] = useState("");
  const [toText, setToText] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const fromInputRef = useRef<HTMLInputElement | null>(null);
  const toInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) return;
    setFromText(formatDateDdMmYy(currentFrom || "2026-04-01"));
    setToText(formatDateDdMmYy(currentTo || "2027-03-31"));
    setErr(null);
    const t = setTimeout(() => {
      fromInputRef.current?.focus();
      fromInputRef.current?.select();
    }, 10);
    return () => clearTimeout(t);
  }, [open, currentFrom, currentTo]);

  // Capture Escape FIRST so overlays underneath (Ledger Statement / Reports / Studio) never close along with F2 dialog
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      } else if (e.key === "F2") {
        e.preventDefault();
        e.stopImmediatePropagation();
        fromInputRef.current?.focus();
        fromInputRef.current?.select();
      }
    };
    window.addEventListener("keydown", onKey, { capture: true });
    return () => window.removeEventListener("keydown", onKey, { capture: true });
  }, [open, onClose]);

  const parsedFrom = useMemo(() => parseSmartPeriodDate(fromText, "from"), [fromText]);
  const parsedTo = useMemo(() => {
    const trimmed = toText.trim();
    if (!trimmed && parsedFrom?.isMonthShorthand) {
      return parseSmartPeriodDate(fromText, "to");
    }
    return parseSmartPeriodDate(trimmed, "to");
  }, [toText, fromText, parsedFrom]);

  const quickPresets = useMemo(() => {
    const thisM = getMonthBoundsIso(0);
    const lastM = getMonthBoundsIso(-1);
    return [
      { label: `This Month (${thisM.label})`, f: thisM.from, t: thisM.to },
      { label: `Last Month (${lastM.label})`, f: lastM.from, t: lastM.to },
      { label: "FY 26-27", f: "2026-04-01", t: "2027-03-31" },
      { label: "FY 25-26", f: "2025-04-01", t: "2026-03-31" },
      { label: "FY 24-25", f: "2024-04-01", t: "2025-03-31" },
      { label: "FY 23-24", f: "2023-04-01", t: "2024-03-31" },
      { label: "FY 22-23", f: "2022-04-01", t: "2023-03-31" },
      { label: "FY 21-22", f: "2021-04-01", t: "2022-03-31" },
      { label: "25–27 (2Y)", f: "2025-04-01", t: "2027-03-31" },
    ];
  }, []);

  if (!open) return null;

  const submitPeriod = () => {
    const pf = parseSmartPeriodDate(fromText, "from");
    if (!pf) {
      setErr('Invalid From date. Example: "AP 21" (01-04-21), "01-04-21", "FY 21-22".');
      fromInputRef.current?.focus();
      return;
    }
    const rawTo = toText.trim();
    const pt = rawTo
      ? parseSmartPeriodDate(rawTo, "to")
      : pf.isMonthShorthand
        ? parseSmartPeriodDate(fromText, "to")
        : parseSmartPeriodDate(currentTo || pf.iso, "to");
    if (!pt) {
      setErr('Invalid To date. Example: "AP 21" (30-04-21), "30-04-21", "FY 21-22".');
      toInputRef.current?.focus();
      return;
    }
    const finalFrom = pf.iso <= pt.iso ? pf.iso : pt.iso;
    const finalTo = pf.iso <= pt.iso ? pt.iso : pf.iso;
    setErr(null);
    onApply({ from: finalFrom, to: finalTo, allDates: false });
    onClose();
  };

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Change Period (F2)"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-2xl border border-indigo-300 bg-white shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between bg-[#1c1f2e] px-4 py-3 text-white">
          <div className="flex items-center gap-2">
            <Calendar className="h-4 w-4 text-amber-300" />
            <div>
              <h2 className="text-sm font-bold leading-tight">
                Change Period <kbd className="ml-1 rounded bg-white/15 px-1.5 py-0.5 text-[10px] font-mono text-amber-200">F2</kbd>
              </h2>
              <p className="text-[11px] text-slate-300">
                Type shorthand like <span className="font-mono text-amber-200">AP 21</span> → Start <span className="font-mono">01-04-21</span>, End <span className="font-mono">30-04-21</span>
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-300 hover:bg-white/10 hover:text-white"
            aria-label="Close period picker"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Inputs */}
        <div className="p-4 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1">
              <label htmlFor="f2-period-from" className="block text-[11px] font-bold text-slate-700">
                From (Start = 1st of month)
              </label>
              <input
                ref={fromInputRef}
                id="f2-period-from"
                type="text"
                value={fromText}
                onChange={(e) => { setFromText(e.target.value); setErr(null); }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    toInputRef.current?.focus();
                    toInputRef.current?.select();
                  }
                }}
                placeholder="AP 21 or 01-04-21"
                className="w-full rounded-lg border border-indigo-300 bg-indigo-50/40 px-3 py-2 font-mono text-sm font-bold text-slate-900 uppercase outline-none focus:border-[#4c3cce] focus:bg-white focus:ring-2 focus:ring-indigo-200"
              />
              <div className={`text-[11px] font-mono ${parsedFrom ? "text-emerald-700 font-semibold" : "text-slate-400"}`}>
                {parsedFrom
                  ? `→ ${formatDateDdMmYy(parsedFrom.iso)} (${formatDateLongDdMmmYyyy(parsedFrom.iso)})`
                  : "Examples: AP 21 • FE 24 • 01-04-21 • FY 21-22"}
              </div>
            </div>

            <div className="space-y-1">
              <label htmlFor="f2-period-to" className="block text-[11px] font-bold text-slate-700">
                To (End = Last day of month)
              </label>
              <input
                ref={toInputRef}
                id="f2-period-to"
                type="text"
                value={toText}
                onChange={(e) => { setToText(e.target.value); setErr(null); }}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    submitPeriod();
                  }
                }}
                placeholder={parsedFrom?.isMonthShorthand ? fromText.toUpperCase() : "AP 21 or 30-04-21"}
                className="w-full rounded-lg border border-indigo-300 bg-indigo-50/40 px-3 py-2 font-mono text-sm font-bold text-slate-900 uppercase outline-none focus:border-[#4c3cce] focus:bg-white focus:ring-2 focus:ring-indigo-200"
              />
              <div className={`text-[11px] font-mono ${parsedTo ? "text-emerald-700 font-semibold" : "text-slate-400"}`}>
                {parsedTo
                  ? `→ ${formatDateDdMmYy(parsedTo.iso)} (${formatDateLongDdMmmYyyy(parsedTo.iso)})`
                  : "Examples: AP 21 • DE 26 • 30-04-21 • FY 25-26"}
              </div>
            </div>
          </div>

          {err && (
            <div className="rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-800">
              {err}
            </div>
          )}

          {/* Quick Presets */}
          <div className="space-y-1.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500">Quick Periods</div>
            <div className="flex flex-wrap gap-1.5">
              {allowAllDates && (
                <button
                  type="button"
                  onClick={() => {
                    onApply({ from: currentFrom || "2020-04-01", to: currentTo || "2027-03-31", allDates: true });
                    onClose();
                  }}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-bold transition ${
                    currentAllDates
                      ? "bg-emerald-700 text-white border-emerald-700"
                      : "bg-emerald-50 text-emerald-800 border-emerald-300 hover:bg-emerald-100"
                  }`}
                >
                  All Dates (From Start)
                </button>
              )}
              {quickPresets.map((p) => {
                const active = !currentAllDates && parsedFrom?.iso === p.f && parsedTo?.iso === p.t;
                return (
                  <button
                    key={p.label}
                    type="button"
                    onClick={() => {
                      onApply({ from: p.f, to: p.t, allDates: false });
                      onClose();
                    }}
                    className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                      active
                        ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                        : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-indigo-50 hover:border-indigo-300"
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Actions */}
          <div className="flex items-center justify-between pt-2 border-t border-slate-200">
            <div className="text-[10px] text-slate-500">
              <kbd className="rounded border border-slate-300 bg-slate-100 px-1 py-0.5 font-mono">Enter</kbd> next/apply •{" "}
              <kbd className="rounded border border-slate-300 bg-slate-100 px-1 py-0.5 font-mono">Esc</kbd> close
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={submitPeriod}
                className="rounded-lg bg-[#4c3cce] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#3f31b8] shadow-sm"
              >
                Apply Period
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
