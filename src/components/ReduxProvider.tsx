"use client";

import { useEffect, type ReactNode } from "react";
import { Provider } from "react-redux";
import { ArrowRight, CheckCircle2, X } from "lucide-react";
import { dismissSaveToast } from "@/store/erpSlice";
import { store, useAppDispatch, useAppSelector } from "@/store";

function GlobalSaveToastOverlay() {
  const dispatch = useAppDispatch();
  const toast = useAppSelector((s) => s.erp.saveToast);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => {
      dispatch(dismissSaveToast());
    }, 5500);
    return () => window.clearTimeout(timer);
  }, [toast, dispatch]);

  if (!toast) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-5 right-5 z-[100] max-w-md w-[calc(100vw-2.5rem)] rounded-2xl border border-emerald-300 bg-white p-4 shadow-2xl ring-4 ring-emerald-500/15 text-slate-900 animate-in fade-in slide-in-from-bottom-3 duration-200"
    >
      <div className="flex items-start gap-3">
        <div className="shrink-0 h-9 w-9 rounded-full bg-emerald-100 text-emerald-700 flex items-center justify-center">
          <CheckCircle2 className="h-5 w-5" />
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-extrabold uppercase tracking-wider text-emerald-700">
              Saved Successfully ✓
            </span>
            <button
              type="button"
              onClick={() => dispatch(dismissSaveToast())}
              className="text-slate-400 hover:text-slate-700 p-0.5"
              aria-label="Close save notification"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="text-sm font-bold text-slate-900 truncate mt-0.5">{toast.title}</div>
          {toast.subtitle && (
            <div className="text-xs text-slate-600 mt-0.5">{toast.subtitle}</div>
          )}
          {toast.nextStepLabel && (
            <div className="mt-1.5 inline-flex items-center gap-1 rounded-md bg-emerald-50 border border-emerald-200 px-2 py-0.5 text-[11px] font-semibold text-emerald-800">
              <ArrowRight className="h-3 w-3" /> {toast.nextStepLabel}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

export function ReduxProvider({ children }: { children: ReactNode }) {
  return (
    <Provider store={store}>
      {children}
      <GlobalSaveToastOverlay />
    </Provider>
  );
}
