import Link from "next/link";
import { ArrowRight, FileCode2, FileJson, Landmark, ShieldCheck } from "lucide-react";

/**
 * Compact Public Compliance Options displayed on the Homepage (/):
 * Users choose E-Way Bill JSON Generation, Tally XML + Excel Master, or TDS Working.
 * Stateless processing — zero user documents or tax records are retained on the server.
 */
export function PublicBoeHomeSection() {
  return (
    <section id="public-utilities" className="w-full space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 px-1">
        <div>
          <h2 className="text-lg font-bold text-white flex items-center gap-2">
            Free Public Accounting Utilities
            <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/40 bg-emerald-500/15 px-2.5 py-0.5 text-[10px] font-bold text-emerald-300">
              <ShieldCheck className="h-3 w-3" /> NO LOGIN • ZERO SERVER DATA STORED
            </span>
          </h2>
          <p className="text-xs text-slate-400">
            Select an option below to open the full workspace. Download/resume your session or keep your Excel Master in browser memory anytime.
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        <Link
          id="public-boe-json"
          href="/utilities/boe-json"
          className="group rounded-2xl border border-indigo-500/35 bg-slate-900/90 p-5 hover:border-indigo-400 hover:bg-slate-900 transition shadow-xl flex flex-col justify-between gap-4"
        >
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-500/20 border border-indigo-400/30 text-indigo-300">
                <FileJson className="h-5 w-5" />
              </span>
              <span className="rounded-full bg-indigo-500/20 border border-indigo-400/30 px-2.5 py-0.5 text-[10px] font-mono font-bold text-indigo-200">
                NIC v1.0.0621
              </span>
            </div>
            <h3 className="text-base font-bold text-white group-hover:text-indigo-200">
              1. E-Way Bill JSON Generation (Make Your JSON)
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Upload Bill of Entry (BOE PDF), Invoice &amp; Packing List → auto-extract item duties (BCD+SWS+CAIDC/SG), 4 NIC Modes (Regular, Bill-Ship, Dispatch, Combine), PIN→State &amp; Road Distance → Download portal JSON + CSV.
            </p>
          </div>
          <div className="inline-flex items-center gap-1.5 text-xs font-bold text-indigo-300 group-hover:translate-x-0.5 transition">
            Open E-Way Bill JSON Workspace <ArrowRight className="h-4 w-4" />
          </div>
        </Link>

        <Link
          id="public-tally-xml"
          href="/utilities/tally-xml"
          className="group rounded-2xl border border-violet-500/35 bg-slate-900/90 p-5 hover:border-violet-400 hover:bg-slate-900 transition shadow-xl flex flex-col justify-between gap-4"
        >
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-violet-500/20 border border-violet-400/30 text-violet-300">
                <FileCode2 className="h-5 w-5" />
              </span>
              <span className="rounded-full bg-violet-500/20 border border-violet-400/30 px-2.5 py-0.5 text-[10px] font-mono font-bold text-violet-200">
                EXCEL → TALLY XML
              </span>
            </div>
            <h3 className="text-base font-bold text-white group-hover:text-violet-200">
              2. Tally Import Purchase XML (Excel Master → 1→5)
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Upload Excel Stock Master once (persists in memory until cleared) → upload BOE, Packing List &amp; Invoice → auto-match or create new StockItems (Alt Unit: KGS) → Download Tally XML, E-Way JSON, or Both.
            </p>
          </div>
          <div className="inline-flex items-center gap-1.5 text-xs font-bold text-violet-300 group-hover:translate-x-0.5 transition">
            Open Tally XML Workspace <ArrowRight className="h-4 w-4" />
          </div>
        </Link>

        <Link
          id="public-tds-working"
          href="/utilities/tds-working"
          className="group rounded-2xl border border-emerald-500/35 bg-slate-900/90 p-5 hover:border-emerald-400 hover:bg-slate-900 transition shadow-xl flex flex-col justify-between gap-4"
        >
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="inline-flex h-10 w-10 items-center justify-center rounded-xl bg-emerald-500/20 border border-emerald-400/30 text-emerald-300">
                <Landmark className="h-5 w-5" />
              </span>
              <span className="rounded-full bg-emerald-500/20 border border-emerald-400/30 px-2.5 py-0.5 text-[10px] font-mono font-bold text-emerald-200">
                INCOME-TAX ACT 2025 + 1961
              </span>
            </div>
            <h3 className="text-base font-bold text-white group-hover:text-emerald-200">
              3. TDS Working — Challan 281, CSI &amp; NSDL RPU / FVU
            </h3>
            <p className="text-xs text-slate-300 leading-relaxed">
              Upload TDS Excel/CSV sheet → updated Sec 393/397(2)/399/427 (194C/J/I/H/Q/T/206AA) audit, exact Challan 281 guidance, <code className="bg-slate-800/80 px-1 rounded font-mono text-emerald-200">.csi</code> OLTAS matching → Download NSDL FVU Input <code className="bg-slate-800/80 px-1 rounded font-mono text-emerald-200">.txt</code> &amp; Pre-filled RPU Excel CSVs.
            </p>
          </div>
          <div className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-300 group-hover:translate-x-0.5 transition">
            Open TDS Working Workspace <ArrowRight className="h-4 w-4" />
          </div>
        </Link>
      </div>
    </section>
  );
}
