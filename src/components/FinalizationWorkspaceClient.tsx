"use client";

import { useState } from "react";
import Link from "next/link";
import { ArrowLeft, Building2, FileSpreadsheet } from "lucide-react";
import { Schedule3NotesStudio } from "./Schedule3NotesStudio";

interface SimpleEntity {
  id: string;
  company_code: string;
  name: string;
  gstin: string | null;
}

export function FinalizationWorkspaceClient({
  tenantId,
  tenantName,
  entities,
  initialEntityId,
  initialFrom,
  initialTo,
}: {
  tenantId: string;
  tenantName: string;
  entities: SimpleEntity[];
  initialEntityId: string;
  initialFrom: string;
  initialTo: string;
}) {
  const [entityId, setEntityId] = useState(initialEntityId || "ALL");
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  return (
    <div className="min-h-screen bg-slate-100 flex flex-col">
      <header className="bg-[#1c1f2e] text-white px-4 py-3 flex flex-wrap items-center justify-between gap-3 shadow-md print:hidden">
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 rounded-lg bg-white/10 hover:bg-white/20 px-2.5 py-1.5 text-xs font-semibold"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Back to ERP
          </Link>
          <div className="flex items-center gap-2">
            <FileSpreadsheet className="h-5 w-5 text-emerald-300" />
            <div>
              <h1 className="text-sm font-bold leading-tight">Balance Sheet Finalization &amp; Notes Studio — {tenantName}</h1>
              <div className="text-[10px] text-slate-300">
                Separate dedicated workspace • Trial Balance Primary/Secondary Parent Mapper • Schedule III Div I &amp; II
              </div>
            </div>
          </div>
        </div>
        <div className="flex items-center gap-2 text-xs">
          <Building2 className="h-4 w-4 text-indigo-300" />
          <select
            value={entityId}
            onChange={(e) => setEntityId(e.target.value)}
            className="rounded-lg border border-slate-600 bg-slate-800 px-2.5 py-1.5 font-semibold text-white"
          >
            <option value="ALL">All Consolidated Companies ({entities.length})</option>
            {entities.map((e) => (
              <option key={e.id} value={e.id}>
                {e.company_code} — {e.name} {e.gstin ? `(${e.gstin})` : ""}
              </option>
            ))}
          </select>
        </div>
      </header>

      <main className="p-4 max-w-[1600px] w-full mx-auto space-y-3">
        {statusMsg && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-900 flex items-center justify-between print:hidden">
            <span>{statusMsg}</span>
            <button type="button" onClick={() => setStatusMsg(null)} aria-label="Dismiss status message" className="font-bold">×</button>
          </div>
        )}
        <Schedule3NotesStudio
          tenantId={tenantId}
          entityId={entityId}
          fromDate={initialFrom}
          toDate={initialTo}
          onStatus={setStatusMsg}
        />
      </main>
    </div>
  );
}
