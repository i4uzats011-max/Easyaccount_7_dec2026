import Link from "next/link";
import { ArrowLeft, FileJson } from "lucide-react";
import { PublicBoeHomeSection } from "@/components/PublicBoeHomeSection";

export default function PublicBoeJsonPage() {
  return (
    <div className="min-h-screen bg-slate-100 text-slate-900 py-8 px-4">
      <div className="max-w-6xl mx-auto space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <FileJson className="h-5 w-5 text-[#4c3cce]" />
            <span className="font-bold text-slate-900">FinLedger EasyAccount — Public Utility</span>
          </div>
          <div className="flex items-center gap-2">
            <Link
              href="/"
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Home
            </Link>
            <Link
              href="/auth/sign-in"
              className="rounded-lg bg-[#4c3cce] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#3f31b8]"
            >
              Sign In to Full ERP
            </Link>
          </div>
        </div>
        <PublicBoeHomeSection />
      </div>
    </div>
  );
}
