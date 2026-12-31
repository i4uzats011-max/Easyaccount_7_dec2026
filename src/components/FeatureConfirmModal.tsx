"use client";

import { useEffect, useState } from "react";
import { ShieldAlert, ShieldCheck, X } from "lucide-react";

export interface FeatureConfirmModalProps {
  open: boolean;
  companyName: string;
  companyCode?: string;
  featureLabel: string;
  featureDescription?: string;
  currentValue: boolean;
  nextValue: boolean;
  warningNote?: string;
  busy?: boolean;
  onCancel: () => void;
  onConfirm: () => void | Promise<void>;
}

export function FeatureConfirmModal({
  open,
  companyName,
  companyCode,
  featureLabel,
  featureDescription,
  currentValue,
  nextValue,
  warningNote,
  busy = false,
  onCancel,
  onConfirm,
}: FeatureConfirmModalProps) {
  const [typedText, setTypedText] = useState("");

  useEffect(() => {
    if (!open) return;
    queueMicrotask(() => setTypedText(""));
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !busy) {
        onCancel();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onCancel, featureLabel, nextValue]);

  if (!open) return null;

  const turningOff = currentValue && !nextValue;
  const normalized = typedText.trim().toUpperCase();
  const isConfirmedYes = normalized === "YES";
  const isTypedNo = normalized === "NO";

  return (
    <div
      className="fixed inset-0 z-[120] flex items-center justify-center bg-slate-950/60 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="feature-confirm-modal-title"
      onClick={() => {
        if (!busy) onCancel();
      }}
    >
      <div
        className="w-full max-w-md rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden text-slate-900"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className={`px-5 py-4 flex items-start justify-between gap-3 border-b ${
            turningOff
              ? "bg-rose-50 border-rose-200"
              : "bg-emerald-50 border-emerald-200"
          }`}
        >
          <div className="flex items-start gap-3">
            <div
              className={`rounded-xl p-2 shrink-0 ${
                turningOff
                  ? "bg-rose-100 text-rose-700"
                  : "bg-emerald-100 text-emerald-700"
              }`}
            >
              {turningOff ? (
                <ShieldAlert className="h-5 w-5" />
              ) : (
                <ShieldCheck className="h-5 w-5" />
              )}
            </div>
            <div>
              <h3
                id="feature-confirm-modal-title"
                className="text-sm font-bold text-slate-900"
              >
                {turningOff ? "Confirm Turn OFF Feature" : "Confirm Turn ON Feature"}
              </h3>
              <p className="text-[11px] text-slate-600 mt-0.5">
                Main User safety lock — type YES to confirm
              </p>
            </div>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded-lg p-1 text-slate-500 hover:bg-white/80 hover:text-slate-800 disabled:opacity-50"
            aria-label="Close confirmation dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="p-5 space-y-3.5 text-xs">
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5 space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Company
              </span>
              <span className="font-bold text-slate-900">
                {companyName}
                {companyCode ? (
                  <span className="ml-1.5 font-mono text-[11px] text-[#4c3cce]">
                    ({companyCode})
                  </span>
                ) : null}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Feature
              </span>
              <span className="font-bold text-slate-900">{featureLabel}</span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-2">
              <span className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Change
              </span>
              <span
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] font-bold font-mono ${
                  turningOff
                    ? "bg-rose-100 border-rose-300 text-rose-800"
                    : "bg-emerald-100 border-emerald-300 text-emerald-800"
                }`}
              >
                {currentValue ? "ON" : "OFF"} → {nextValue ? "ON" : "OFF"}
              </span>
            </div>
          </div>

          <p className="text-slate-700 leading-relaxed">
            Turning a module{" "}
            <strong className={turningOff ? "text-rose-700" : "text-emerald-700"}>
              {nextValue ? "ON" : "OFF"}
            </strong>{" "}
            changes live accounting, GST, and reporting behavior for{" "}
            <strong>{companyName}</strong>.
          </p>

          {featureDescription && (
            <div className="text-[11px] text-slate-500">{featureDescription}</div>
          )}

          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-950 leading-snug">
            <strong>Accounting Glitch Warning:</strong> Turning any module{" "}
            {nextValue ? "ON" : "OFF"} can cause accounting, GST, or reporting glitches
            if historical vouchers depend on it. Make sure you are the Main User and
            intend this change for <strong>{companyName}</strong>.
            {warningNote ? <div className="mt-1 text-amber-900">{warningNote}</div> : null}
          </div>

          <div className="space-y-1.5 pt-1">
            <label
              htmlFor="feature-confirm-input"
              className="block text-[11px] font-bold text-slate-800"
            >
              Type <span className="font-mono text-emerald-700">YES</span> to confirm (or{" "}
              <span className="font-mono text-slate-500">NO</span> to cancel):
            </label>
            <input
              id="feature-confirm-input"
              type="text"
              autoFocus
              disabled={busy}
              value={typedText}
              onChange={(e) => setTypedText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !busy) {
                  if (isConfirmedYes) {
                    e.preventDefault();
                    void onConfirm();
                  } else if (isTypedNo) {
                    e.preventDefault();
                    onCancel();
                  }
                }
              }}
              placeholder="Type YES or NO"
              autoComplete="off"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-xs font-bold uppercase tracking-wider text-slate-900 focus:border-[#4c3cce] focus:outline-none focus:ring-2 focus:ring-[#4c3cce]/20"
            />
            {isTypedNo && (
              <p className="text-[11px] text-slate-600">
                Press Enter or click <strong>Cancel (NO)</strong> — no change will be made.
              </p>
            )}
          </div>
        </div>

        <div className="px-5 py-3.5 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={onCancel}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100 disabled:opacity-50"
          >
            Cancel (NO)
          </button>
          <button
            type="button"
            disabled={busy || !isConfirmedYes}
            onClick={() => void onConfirm()}
            className={`rounded-lg px-4 py-2 text-xs font-bold text-white shadow-sm disabled:opacity-40 disabled:cursor-not-allowed ${
              turningOff
                ? "bg-rose-600 hover:bg-rose-700"
                : "bg-emerald-600 hover:bg-emerald-700"
            }`}
          >
            {busy
              ? "Updating..."
              : turningOff
                ? "OK — Turn OFF"
                : "OK — Turn ON"}
          </button>
        </div>
      </div>
    </div>
  );
}
