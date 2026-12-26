import Link from "next/link";
import { ArrowLeft, FileCode2, FileJson, Landmark } from "lucide-react";
import { UtilitiesPanel } from "@/components/UtilitiesPanel";

export default function PublicTallyXmlPage() {
  return (
    <div className="min-h-screen bg-slate-100 text-slate-900 py-8 px-4">
      <div id="public-tally-xml" className="max-w-6xl mx-auto space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <FileCode2 className="h-5 w-5 text-violet-700" />
            <span className="font-bold text-slate-900">
              FinLedger EasyAccount — Tally Import Purchase XML + E-Way JSON Utility (Stateless)
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Home
            </Link>
            <Link
              href="/utilities/boe-json"
              className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-bold text-[#4c3cce] hover:bg-indigo-100"
            >
              <FileJson className="h-3.5 w-3.5" /> Switch to BOE E-Way JSON
            </Link>
            <Link
              href="/utilities/tds-working"
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100"
            >
              <Landmark className="h-3.5 w-3.5" /> TDS Working
            </Link>
            <Link
              href="/auth/sign-in"
              className="rounded-lg bg-[#4c3cce] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#3f31b8]"
            >
              Sign In to Full ERP
            </Link>
          </div>
        </div>
        <UtilitiesPanel publicMode defaultTool="tally_xml" />
      </div>
    </div>
  );
}
