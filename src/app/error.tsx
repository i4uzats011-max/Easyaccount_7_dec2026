"use client";

import { useEffect } from "react";
import { RefreshCw, AlertTriangle } from "lucide-react";

export default function GlobalRouteError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const msg = error?.message || "Unexpected client chunk or render error";
  const isStaleChunkOrDeployment =
    /ChunkLoadError|Loading chunk|Cannot access .* before initialization|Failed to fetch dynamically imported module|Unexpected token/i.test(
      msg
    );

  useEffect(() => {
    // Auto-reload once cleanly if a browser tab held stale chunk hashes right after a server rebuild
    if (isStaleChunkOrDeployment && typeof window !== "undefined") {
      const key = "erp_chunk_auto_reloaded";
      const prev = window.sessionStorage.getItem(key);
      if (!prev) {
        window.sessionStorage.setItem(key, String(Date.now()));
        window.location.replace(`${window.location.pathname}?refresh=${Date.now()}`);
      }
    }
  }, [isStaleChunkOrDeployment]);

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="max-w-md w-full bg-white rounded-2xl border border-slate-200 shadow-lg p-6 text-center space-y-4">
        <div className="mx-auto w-12 h-12 rounded-full bg-amber-100 text-amber-700 flex items-center justify-center">
          <AlertTriangle className="h-6 w-6" />
        </div>
        <h2 className="text-lg font-bold text-slate-900">
          {isStaleChunkOrDeployment
            ? "New ERP Update Available — Reloading Clean Version"
            : "Something went wrong loading this screen"}
        </h2>
        <p className="text-xs text-slate-600 leading-relaxed">
          {isStaleChunkOrDeployment
            ? "सर्वर पर नया अपडेट डिप्लॉय हुआ है। कृपया नीचे दिए गए Reload बटन पर क्लिक करें ताकि नया वर्ज़न साफ लोड हो जाए।"
            : msg}
        </p>
        <div className="flex items-center justify-center gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => {
              if (typeof window !== "undefined") {
                window.sessionStorage.removeItem("erp_chunk_auto_reloaded");
                window.location.replace(`${window.location.pathname}?refresh=${Date.now()}`);
              }
            }}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-4 py-2 text-xs font-bold text-white hover:bg-[#3f31b8]"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Hard Reload Latest Version
          </button>
          <button
            type="button"
            onClick={() => reset()}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            Retry View
          </button>
        </div>
      </div>
    </div>
  );
}
