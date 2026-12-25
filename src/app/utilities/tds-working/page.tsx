import Link from "next/link";
import { ArrowLeft, FileJson, Landmark } from "lucide-react";
import { TdsWorkingPanel } from "@/components/TdsWorkingPanel";

export default function PublicTdsWorkingPage() {
  return (
    <div className="min-h-screen bg-slate-100 text-slate-900 py-8 px-4">
      <div id="public-tds-working" className="max-w-6xl mx-auto space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Landmark className="h-5 w-5 text-emerald-600" />
            <span className="font-bold text-slate-900">FinLedger EasyAccount — Public TDS Working &amp; FVU/RPU Utility (Stateless)</span>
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
              <FileJson className="h-3.5 w-3.5" /> Switch to E-Way JSON
            </Link>
            <Link
              href="/auth/sign-in"
              className="rounded-lg bg-[#4c3cce] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#3f31b8]"
            >
              Sign In to Full ERP
            </Link>
          </div>
        </div>
        <TdsWorkingPanel publicMode />
      </div>
    </div>
  );
}
