import Link from "next/link";
import { ArrowLeft, BookOpen, Calculator, FileQuestion, LogIn } from "lucide-react";

export default function NotFound() {
  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
      <div className="max-w-lg w-full rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden">
        <div className="bg-[#1c1f2e] px-6 py-4 text-white flex items-center gap-3">
          <div className="h-10 w-10 rounded-xl bg-white/10 flex items-center justify-center shrink-0">
            <FileQuestion className="h-5 w-5 text-amber-300" />
          </div>
          <div>
            <p className="text-[11px] font-mono uppercase tracking-wider text-indigo-300">HTTP 404 • Page Not Found</p>
            <h1 className="text-base font-bold leading-tight">EasyAccount ERP</h1>
          </div>
        </div>
        <div className="p-6 space-y-5">
          <div className="space-y-1.5">
            <h2 className="text-lg font-bold text-slate-900">Yeh page available nahi hai</h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              The link you opened may have moved, expired, or been mistyped. Jump back to your ERP workspace or open one of the free statutory utilities below.
            </p>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
            <Link
              href="/"
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#4c3cce] px-4 py-2.5 font-bold text-white hover:bg-[#3f31b8] transition"
            >
              <ArrowLeft className="h-3.5 w-3.5" /> Open ERP Dashboard
            </Link>
            <Link
              href="/auth/sign-in"
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-4 py-2.5 font-semibold text-slate-700 hover:bg-slate-50 transition"
            >
              <LogIn className="h-3.5 w-3.5" /> Sign In
            </Link>
            <Link
              href="/guide"
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-indigo-200 bg-indigo-50/70 px-4 py-2.5 font-semibold text-[#4c3cce] hover:bg-indigo-100 transition"
            >
              <BookOpen className="h-3.5 w-3.5" /> User Guide &amp; Tutorials
            </Link>
            <Link
              href="/utilities/tds-working"
              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-emerald-200 bg-emerald-50/70 px-4 py-2.5 font-semibold text-emerald-800 hover:bg-emerald-100 transition"
            >
              <Calculator className="h-3.5 w-3.5" /> Free TDS Working Tool
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}
