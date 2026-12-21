"use client";

import { useState } from "react";
import { AlertTriangle, CheckCircle2 } from "lucide-react";
import { DeveloperPortalPanel } from "./DeveloperPortalPanel";

export function StandaloneDeveloperClient() {
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  return (
    <div className="space-y-4">
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs font-medium text-emerald-800 flex items-center justify-between">
          <span className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            {notice}
          </span>
          <button type="button" onClick={() => setNotice(null)} className="font-bold">
            ✕
          </button>
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-2.5 text-xs font-medium text-rose-800 flex items-center justify-between">
          <span className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-rose-600" />
            {error}
          </span>
          <button type="button" onClick={() => setError(null)} className="font-bold">
            ✕
          </button>
        </div>
      )}
      <DeveloperPortalPanel
        onWorkspaceRefresh={async () => {
          setNotice("Diagnostics refreshed.");
        }}
        onNotify={setNotice}
        onError={setError}
      />
    </div>
  );
}
