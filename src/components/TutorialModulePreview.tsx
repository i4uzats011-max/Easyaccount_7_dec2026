"use client";

import {
  AlertTriangle,
  Bot,
  Boxes,
  Building2,
  CheckCircle2,
  FileCheck2,
  FileSpreadsheet,
  Landmark,
  Layers,
  Lock,
  QrCode,
  ShieldCheck,
  TrendingUp,
  Truck,
  Users,
} from "lucide-react";

/**
 * Distinct, realistic, module-specific dummy-data UI screen previews for the Tutorial Video Academy.
 * Every module displays its actual ERP interface layout (100% synthetic demo data — ZERO real tenant data).
 * Automatically syncs step highlights with video playback progress.
 */
export function TutorialModulePreview({
  moduleId,
  slideIdx,
  activeStepIdx,
}: {
  moduleId: string;
  slideIdx: number;
  activeStepIdx: number;
}) {
  const pulse = (i: number) =>
    activeStepIdx === i
      ? "ring-2 ring-emerald-400 shadow-lg shadow-emerald-500/20 scale-[1.01]"
      : "border-white/10";

  const frameHeader = (urlPath: string, badge: string) => (
    <div className="flex items-center justify-between gap-2 bg-slate-900 border-b border-slate-700/80 px-3 py-1.5 text-[10px]">
      <div className="flex items-center gap-1.5 min-w-0">
        <span className="h-2 w-2 rounded-full bg-rose-400" />
        <span className="h-2 w-2 rounded-full bg-amber-400" />
        <span className="h-2 w-2 rounded-full bg-emerald-400" />
        <span className="ml-1.5 truncate rounded bg-slate-800 px-2 py-0.5 font-mono text-[9.5px] text-slate-300">
          erp.easyaccountindia.tech{urlPath}
        </span>
      </div>
      <span className="rounded bg-amber-400/20 border border-amber-300/40 px-1.5 py-0.5 font-mono text-[8.5px] font-bold text-amber-200 shrink-0">
        {badge}
      </span>
    </div>
  );

  switch (moduleId) {
    case "overview":
      return (
        <div className="rounded-xl border border-slate-700 bg-slate-950 overflow-hidden shadow-2xl">
          {frameHeader("/?scope=consolidated", "DEMO UI")}
          <div className="p-3 space-y-2.5 text-[10px]">
            <div className={`grid grid-cols-3 gap-2 rounded-lg border p-2 bg-slate-900/80 transition ${pulse(0)}`}>
              <div className="rounded bg-indigo-500/20 border border-indigo-400/30 p-2">
                <div className="text-indigo-200 font-semibold">Group Revenue</div>
                <div className="text-sm font-black font-mono text-white">₹1.42 Cr</div>
              </div>
              <div className="rounded bg-emerald-500/20 border border-emerald-400/30 p-2">
                <div className="text-emerald-200 font-semibold">Dr = Cr Check</div>
                <div className="text-sm font-black font-mono text-emerald-300">₹0.00 Diff ✓</div>
              </div>
              <div className="rounded bg-amber-500/20 border border-amber-400/30 p-2">
                <div className="text-amber-200 font-semibold">Yellow Drafts</div>
                <div className="text-sm font-black font-mono text-amber-300">3 Pending</div>
              </div>
            </div>
            <div className={`rounded-lg border p-2.5 bg-slate-900/80 space-y-1.5 transition ${pulse(1)}`}>
              <div className="flex items-center justify-between font-bold text-slate-200">
                <span className="inline-flex items-center gap-1"><Building2 className="h-3 w-3 text-indigo-300" /> Entity Switcher (Consolidated)</span>
                <span className="inline-flex items-center gap-1 text-emerald-300"><Lock className="h-3 w-3" /> Tenant Isolated</span>
              </div>
              <div className="grid grid-cols-3 gap-1.5 font-mono text-[9px]">
                <div className="rounded bg-slate-800 px-2 py-1 text-indigo-200">D01 HQ (Non-GST)</div>
                <div className="rounded bg-[#4c3cce]/40 border border-indigo-400/50 px-2 py-1 text-white">Acme Demo (MH) ✓</div>
                <div className="rounded bg-slate-800 px-2 py-1 text-slate-300">Beta Demo (DL)</div>
              </div>
            </div>
            <div className={`rounded-lg border p-2 bg-emerald-950/40 flex items-center justify-between text-emerald-200 transition ${pulse(2)}`}>
              <span className="inline-flex items-center gap-1 font-semibold"><ShieldCheck className="h-3.5 w-3.5" /> Anti-Bot Rate Limit • CSP • HSTS • robots.txt Active</span>
              <span className="font-mono text-[9px]">PostgreSQL 17</span>
            </div>
          </div>
        </div>
      );

    case "masters":
      return (
        <div className="rounded-xl border border-slate-700 bg-slate-950 overflow-hidden shadow-2xl">
          {frameHeader("/?tab=entities", "F11 SETUP")}
          <div className="p-3 space-y-2.5 text-[10px]">
            <div className={`rounded-lg border p-2.5 bg-slate-900 space-y-1.5 transition ${pulse(0)}`}>
              <div className="font-bold text-white flex justify-between">
                <span>F11 Feature Toggles (Per Subsidiary)</span>
                <span className="text-emerald-300 font-mono">Acme Demo Pvt Ltd</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[9px] font-bold">
                <div className="rounded bg-emerald-500/20 border border-emerald-400/40 px-2 py-1 text-emerald-200">GST: ON</div>
                <div className="rounded bg-emerald-500/20 border border-emerald-400/40 px-2 py-1 text-emerald-200">Payroll: ON</div>
                <div className="rounded bg-slate-800 border border-slate-600 px-2 py-1 text-slate-400">Multi-Curr: OFF</div>
                <div className="rounded bg-indigo-500/20 border border-indigo-400/40 px-2 py-1 text-indigo-200">BOM: ON</div>
              </div>
            </div>
            <div className={`rounded-lg border p-2.5 bg-slate-900 space-y-1 font-mono text-[9.5px] transition ${pulse(1)}`}>
              <div className="flex justify-between text-slate-300">
                <span>Opening Dr Total</span><span className="text-white">₹4,50,000.00</span>
              </div>
              <div className="flex justify-between text-slate-300">
                <span>Opening Cr Total</span><span className="text-white">₹5,00,000.00</span>
              </div>
              <div className="flex justify-between border-t border-slate-700 pt-1 text-amber-300 font-bold">
                <span>Diff in Opening Bal (TB = BS)</span><span>Dr ₹50,000.00</span>
              </div>
            </div>
            <div className={`rounded-lg border p-2 bg-slate-900 flex items-center justify-between text-[9.5px] transition ${pulse(2)}`}>
              <span className="text-slate-200 font-semibold">Alt Unit Mapping: <span className="font-mono text-indigo-300">1 CTN = 12 PCS</span></span>
              <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-sky-200 font-mono">HSN 39239090</span>
            </div>
          </div>
        </div>
      );

    case "vouchers":
      return (
        <div className="rounded-xl border border-slate-700 bg-slate-950 overflow-hidden shadow-2xl">
          {frameHeader("/?tab=sales_invoice", "STUDIO UI")}
          <div className="p-2.5 space-y-2 text-[9.5px]">
            <div className={`flex flex-wrap items-center justify-between gap-1 rounded-lg border bg-slate-900 px-2.5 py-1.5 transition ${pulse(0)}`}>
              <span className="font-bold text-white">F8 Sales • <span className="font-mono text-emerald-300">TC/080/26-27</span></span>
              <div className="flex gap-1 text-[8.5px] font-bold">
                <span className="rounded bg-[#4c3cce] px-1.5 py-0.5 text-white">Visual Preview</span>
                <span className="rounded bg-amber-400/20 border border-amber-400/50 px-1.5 py-0.5 text-amber-200 inline-flex items-center gap-0.5">
                  <Truck className="h-2.5 w-2.5" /> E-Way (Part-A/B)
                </span>
                <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-emerald-200 inline-flex items-center gap-0.5">
                  <Boxes className="h-2.5 w-2.5" /> Packing
                </span>
              </div>
            </div>
            <div className={`grid grid-cols-3 gap-1.5 rounded-lg border bg-white text-slate-900 p-2 transition ${pulse(1)}`}>
              <div className="rounded border border-indigo-200 bg-indigo-50/70 p-1.5">
                <div className="text-[8px] font-black text-[#4c3cce]">BILL TO</div>
                <div className="font-bold truncate">Demo Mart Pvt Ltd</div>
                <div className="font-mono text-[8px] text-slate-600">Ph: 98XXXXXX10</div>
              </div>
              <div className="rounded border border-emerald-200 bg-emerald-50/70 p-1.5">
                <div className="text-[8px] font-black text-emerald-800">SHIP TO</div>
                <div className="font-bold truncate">Noida Warehouse</div>
                <div className="font-mono text-[8px] text-slate-600">Driver: 98XXXXXX45</div>
              </div>
              <div className="rounded border border-amber-200 bg-amber-50/70 p-1.5">
                <div className="text-[8px] font-black text-amber-900">DISPATCH FROM</div>
                <div className="font-bold truncate">Okhla Unit-2</div>
                <div className="font-mono text-[8px] text-slate-600">PIN: 110020</div>
              </div>
            </div>
            <div className={`rounded-lg border bg-slate-900 px-2.5 py-1.5 flex items-center justify-between transition ${pulse(2)}`}>
              <div className="space-y-0.5">
                <div className="text-white font-bold">Bulk PDF/Photo/Excel → Yellow Staging Queue</div>
                <div className="text-[8.5px] text-slate-400">Auto-detects Bill No., DB-first GSTIN Verify &amp; Duplicates</div>
              </div>
              <div className="rounded bg-white p-1 shrink-0">
                <QrCode className="h-6 w-6 text-slate-900" />
              </div>
            </div>
          </div>
        </div>
      );

    case "reports":
      return (
        <div className="rounded-xl border border-slate-700 bg-slate-950 overflow-hidden shadow-2xl">
          {frameHeader("/?tab=financials", "4-LEVEL DRILL")}
          <div className="p-3 space-y-2 text-[10px]">
            <div className={`flex flex-wrap items-center gap-1 rounded-lg border bg-slate-900 px-2.5 py-1.5 font-mono text-[9px] text-indigo-200 transition ${pulse(0)}`}>
              <span className="text-white font-bold">Balance Sheet</span> → <span>Sundry Debtors</span> → <span>Demo Mart</span> → <span className="text-emerald-300 font-bold">INV #TC/080</span>
            </div>
            <div className={`grid grid-cols-2 gap-2 rounded-lg border bg-slate-900 p-2.5 font-mono text-[9.5px] transition ${pulse(1)}`}>
              <div>
                <div className="text-slate-400 text-[8.5px] font-sans">TOTAL ASSETS</div>
                <div className="text-white font-black text-sm">₹84,50,000.00</div>
              </div>
              <div>
                <div className="text-slate-400 text-[8.5px] font-sans">LIABILITIES + EQUITY</div>
                <div className="text-emerald-300 font-black text-sm">₹84,50,000.00</div>
              </div>
            </div>
            <div className={`rounded-lg border bg-emerald-950/40 px-2.5 py-1.5 flex items-center justify-between text-[9px] text-emerald-200 transition ${pulse(2)}`}>
              <span><FileCheck2 className="h-3 w-3 inline mr-1" />Company Header PDF • Excel • Tally XML Export</span>
              <span className="font-mono font-bold">BALANCED</span>
            </div>
          </div>
        </div>
      );

    case "inventory":
      return (
        <div className="rounded-xl border border-slate-700 bg-slate-950 overflow-hidden shadow-2xl">
          {frameHeader("/?tab=inventory", "ALT+H & PACKING")}
          <div className="p-3 space-y-2 text-[10px]">
            <div className={`rounded-lg border bg-slate-900 p-2.5 transition ${pulse(0)}`}>
              <div className="flex justify-between text-[9px] mb-1">
                <span className="font-bold text-white inline-flex items-center gap-1"><TrendingUp className="h-3 w-3 text-emerald-300" /> 3-Line Price History (Demo Item)</span>
                <span className="font-mono text-slate-400">Sale / Avg / Last Purch</span>
              </div>
              <svg viewBox="0 0 260 56" className="w-full h-14">
                <polyline fill="none" stroke="#34d399" strokeWidth="2.2" points="8,36 65,28 130,22 195,18 252,12" />
                <polyline fill="none" stroke="#818cf8" strokeWidth="2" strokeDasharray="4,3" points="8,42 65,38 130,34 195,30 252,26" />
                <polyline fill="none" stroke="#fbbf24" strokeWidth="1.8" points="8,48 65,44 130,39 195,36 252,32" />
              </svg>
            </div>
            <div className={`grid grid-cols-2 gap-2 font-mono text-[9px] transition ${pulse(1)}`}>
              <div className="rounded-lg border bg-slate-900 p-2">
                <div className="font-sans text-slate-400 text-[8.5px]">Main Location Stock</div>
                <div className="text-white font-bold text-xs">1,240 PCS</div>
                <div className="text-indigo-300">103.33 CTN</div>
              </div>
              <div className="rounded-lg border bg-slate-900 p-2">
                <div className="font-sans text-slate-400 text-[8.5px]">Nested Packing n×n×n</div>
                <div className="text-emerald-300 font-bold">500×46×400</div>
                <div className="text-slate-300">= 92,00,000 Pcs</div>
              </div>
            </div>
          </div>
        </div>
      );

    case "finalization":
      return (
        <div className="rounded-xl border border-slate-700 bg-slate-950 overflow-hidden shadow-2xl">
          {frameHeader("/finalization", "SCHEDULE III")}
          <div className="p-3 space-y-2 text-[9.5px]">
            <div className={`rounded-lg border bg-slate-900 overflow-hidden transition ${pulse(0)}`}>
              <div className="bg-indigo-950 px-2.5 py-1 font-bold text-indigo-100 flex justify-between">
                <span>Schedule III Div-II Notes Studio</span><span>FY 26-27 vs 25-26</span>
              </div>
              <div className="divide-y divide-slate-800 font-mono text-[9px]">
                <div className="flex justify-between px-2.5 py-1.5 text-slate-200"><span>Note 3: Share Capital</span><span>₹10,00,000 | ₹10,00,000</span></div>
                <div className="flex justify-between px-2.5 py-1.5 text-slate-200"><span>Note 8: Trade Payables (MSME)</span><span>₹4,20,000 | ₹3,80,000</span></div>
                <div className="flex justify-between px-2.5 py-1.5 text-emerald-300 font-bold"><span>Audit Lock Status</span><span>Signed &amp; Archived ✓</span></div>
              </div>
            </div>
            <div className={`rounded-lg border bg-amber-500/15 border-amber-400/40 px-2.5 py-1.5 text-amber-200 font-semibold transition ${pulse(1)}`}>
              <AlertTriangle className="h-3 w-3 inline mr-1" /> MSME Sec 43B(h) 45-Day Ageing Flagged Automatically
            </div>
          </div>
        </div>
      );

    case "gst":
      return (
        <div className="rounded-xl border border-slate-700 bg-slate-950 overflow-hidden shadow-2xl">
          {frameHeader("/?tab=gst", "GST + E-WAY")}
          <div className="p-3 space-y-2 text-[9.5px]">
            <div className={`grid grid-cols-3 gap-1.5 font-mono transition ${pulse(0)}`}>
              <div className="rounded-lg border border-emerald-400/30 bg-emerald-500/15 p-2">
                <div className="font-sans text-[8.5px] text-emerald-200">GSTR-2B Match</div>
                <div className="text-sm font-black text-emerald-300">94%</div>
              </div>
              <div className="rounded-lg border border-amber-400/30 bg-amber-500/15 p-2">
                <div className="font-sans text-[8.5px] text-amber-200">IMS Pending</div>
                <div className="text-sm font-black text-amber-300">2 Bills</div>
              </div>
              <div className="rounded-lg border border-indigo-400/30 bg-indigo-500/15 p-2">
                <div className="font-sans text-[8.5px] text-indigo-200">Rule 46 Check</div>
                <div className="text-sm font-black text-white">PASS</div>
              </div>
            </div>
            <div className={`rounded-lg border bg-slate-900 p-2 space-y-1 text-[9px] transition ${pulse(1)}`}>
              <div className="flex justify-between text-white font-bold">
                <span><Truck className="h-3 w-3 inline mr-1 text-amber-300" />E-Way Bill Part-A / Part-B + API Vault</span>
                <span className="font-mono text-emerald-300">Encrypted ✓</span>
              </div>
              <div className="font-mono text-slate-300">From: 110020 → To: 400001 (1,412 km • 8 Days Validity)</div>
            </div>
          </div>
        </div>
      );

    case "incometax_tds":
      return (
        <div className="rounded-xl border border-slate-700 bg-slate-950 overflow-hidden shadow-2xl">
          {frameHeader("/?tab=income_tax", "3CD & TDS")}
          <div className="p-3 space-y-2 text-[9.5px]">
            <div className={`rounded-lg border bg-slate-900 p-2.5 space-y-1 transition ${pulse(0)}`}>
              <div className="flex justify-between text-white font-bold">
                <span><Landmark className="h-3 w-3 inline mr-1 text-indigo-300" />Sec 32 WDV Depreciation Blocks</span>
                <span className="font-mono text-emerald-300">AY 2027-28</span>
              </div>
              <div className="grid grid-cols-3 gap-1 font-mono text-[8.5px] text-slate-300">
                <div className="rounded bg-slate-800 px-1.5 py-1">Plant 15%: ₹1.8L</div>
                <div className="rounded bg-slate-800 px-1.5 py-1">Comp 40%: ₹64K</div>
                <div className="rounded bg-slate-800 px-1.5 py-1">Furn 10%: ₹22K</div>
              </div>
            </div>
            <div className={`rounded-lg border bg-slate-900 p-2 flex justify-between items-center font-mono text-[9px] transition ${pulse(1)}`}>
              <span className="text-slate-200 font-sans font-bold">Form 3CD Clause 43B(h) + 40(a)(ia) + 26Q FVU</span>
              <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-emerald-300 font-bold">READY</span>
            </div>
          </div>
        </div>
      );

    case "epfo_esic_mca":
      return (
        <div className="rounded-xl border border-slate-700 bg-slate-950 overflow-hidden shadow-2xl">
          {frameHeader("/?tab=payroll", "EPF / ESIC")}
          <div className="p-3 space-y-2 text-[9.5px]">
            <div className={`rounded-lg border bg-slate-900 p-2.5 space-y-1.5 transition ${pulse(0)}`}>
              <div className="flex justify-between text-white font-bold">
                <span><Users className="h-3 w-3 inline mr-1 text-sky-300" />EPFO ECR 2.0 &amp; ESIC MC Calculator</span>
                <span className="font-mono text-emerald-300">Dr = Cr Tx</span>
              </div>
              <div className="grid grid-cols-2 gap-1.5 font-mono text-[8.5px]">
                <div className="rounded bg-indigo-500/15 border border-indigo-400/30 p-1.5 text-indigo-100">
                  EPF: 12% EE • 8.33% EPS • 3.67% EPF + 1% Admin/EDLI
                </div>
                <div className="rounded bg-sky-500/15 border border-sky-400/30 p-1.5 text-sky-100">
                  ESIC: 0.75% EE + 3.25% ER (≤ ₹21,000 Gross)
                </div>
              </div>
            </div>
            <div className={`rounded-lg border bg-black px-2.5 py-1.5 font-mono text-[8.5px] text-emerald-300 truncate transition ${pulse(1)}`}>
              100123456789#~#RAHUL SHARMA#~#18000#~#15000#~#15000#~#15000#~#1800#~#1250#~#550#~#0#~#0
            </div>
          </div>
        </div>
      );

    default:
      return (
        <div className="rounded-xl border border-slate-700 bg-slate-950 overflow-hidden shadow-2xl">
          {frameHeader("/?tab=bank_import", "BRS + AI ML")}
          <div className="p-3 space-y-2 text-[9.5px]">
            <div className={`rounded-lg border bg-slate-900 p-2.5 space-y-1 transition ${pulse(0)}`}>
              <div className="flex justify-between text-white font-bold">
                <span><Bot className="h-3 w-3 inline mr-1 text-emerald-300" />Self-Learning ML Pipeline (21 Voucher Types)</span>
                <span className="font-mono text-indigo-300">TF + PyTorch + SKL</span>
              </div>
              <div className="text-[8.5px] text-slate-300 font-mono">
                PostgreSQL 17: SQL (Core Books) + JSONB + pgvector 1.0.0
              </div>
            </div>
            <div className={`grid grid-cols-2 gap-1.5 text-[9px] transition ${pulse(1)}`}>
              <div className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 p-2 text-emerald-200 font-semibold">
                <CheckCircle2 className="h-3 w-3 inline mr-1" /> BRS Auto-Match 92%
              </div>
              <div className="rounded-lg border border-amber-400/30 bg-amber-500/10 p-2 text-amber-200 font-semibold">
                <Layers className="h-3 w-3 inline mr-1" /> Slide {slideIdx + 1} Live Sync
              </div>
            </div>
          </div>
        </div>
      );
  }
}

export function TutorialIconTag({ moduleId }: { moduleId: string }) {
  if (moduleId === "vouchers") return <FileSpreadsheet className="h-3 w-3" />;
  if (moduleId === "gst") return <Truck className="h-3 w-3" />;
  if (moduleId === "epfo_esic_mca") return <Users className="h-3 w-3" />;
  return <CheckCircle2 className="h-3 w-3" />;
}
