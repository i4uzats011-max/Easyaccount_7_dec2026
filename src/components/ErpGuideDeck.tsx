"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Pause,
  Play,
  Presentation,
  Volume2,
} from "lucide-react";

interface Slide {
  no: number;
  title: string;
  subtitle: string;
  badge: string;
  accent: string;
  bullets: string[];
  visualFlow: string[];
  speakerNote: string;
  ctaLabel?: string;
  ctaHref?: string;
}

const SLIDES: Slide[] = [
  {
    no: 1,
    title: "EasyAccount India ERP — Complete End-to-End Walkthrough",
    subtitle: "Multi-Company Accounting • Inventory • GST • Income Tax • TDS • EPFO/ESIC • MCA V3",
    badge: "SLIDE 1 • OVERVIEW",
    accent: "from-[#1c1f2e] to-[#4c3cce]",
    bullets: [
      "13 Linked Companies / Subsidiaries ek hi Consolidated workspace mein — Company, Branch, aur Consolidated view switch karein.",
      "Entry-First & AI Immutability Rule: Confirm/Post hui entry AI kabhi change nahi kar sakti; sabhi ML suggestions yellow DRAFT staging mein rehte hain.",
      "Har report, return, aur figure par 4-level PostgreSQL drill-down (Group → Ledger → Month → Source Voucher) + Company-Header PDF export.",
    ],
    visualFlow: ["Company Setup (F11)", "Masters & Ledgers", "Vouchers (Entry-First)", "4-Level Reports", "Statutory Filing"],
    speakerNote: "Namaste! Yeh interactive deck aapko EasyAccount India ERP mein company setup se lekar Balance Sheet Finalization aur GST/IT/TDS/EPFO/MCA filing tak poora end-to-end flow sikhayega.",
    ctaLabel: "Open ERP Dashboard",
    ctaHref: "/",
  },
  {
    no: 2,
    title: "Step 1: Company Setup (F11), Ledgers & Group of Company",
    subtitle: "Multi-GSTIN hierarchy, Opening Balances & cross-entity corporate grouping",
    badge: "SLIDE 2 • MASTERS",
    accent: "from-slate-900 to-indigo-800",
    bullets: [
      "Entities / Companies (F11) mein GSTIN, PAN, TAN, Business Nature, aur GST/Payroll/Manufacturing toggles enable karein.",
      "Master Ledger mein 'Group of Company' field tag karke alag-alag PAN wali 12 companiyon ke cross-entity lena-dena consolidate karein.",
      "Opening Balance discrepancy automatically 'Difference in Opening Balances' ledger par dikhti hai — Debit = Credit hamesha transparent.",
    ],
    visualFlow: ["Create Entity", "Set GSTIN / PAN / TAN", "Add Ledgers & Opening", "Tag Group of Company"],
    speakerNote: "Pehle Entities/Companies mein company toggles set karein, phir ledgers aur opening balances daalein. Agar debit aur credit match na ho to system automatically difference ko alag side par highlight karega.",
    ctaLabel: "Go to Masters & Ledgers",
    ctaHref: "/?tab=entities",
  },
  {
    no: 3,
    title: "Step 2: Smart Voucher Entry & Universal Document Parser",
    subtitle: "Sales (F5), Purchase (F9), Journal (F7), Payment/Receipt & Handwritten/Multi-ERP Imports",
    badge: "SLIDE 3 • TRANSACTIONS",
    accent: "from-indigo-950 to-sky-800",
    bullets: [
      "Purchase entry mein HSN & GST% master se auto-calculate hota hai; mismatch hone par Override Taxable Value panel aur 'Reset to Transactional' milta hai.",
      "Tally, BUSY, SAP, Marg, Bank Statement PDF, ya handwritten bills upload karein — parsed draft pehle yellow staging mein rukta hai jab tak user Confirm na kare.",
      "PDF ↔ Entry Anomaly Monitor User panel aur Audit panel dono par dual sign-off ke sath mismatch dikhata hai.",
    ],
    visualFlow: ["Upload / Manual Entry", "Auto GST & HSN Check", "Yellow DRAFT Hold", "User Confirm → POSTED"],
    speakerNote: "Jab bhi invoice upload ya voucher entry karte hain, system sirf highlight aur suggest karta hai. Final posting hamesha user ke confirmation ke baad hi hoti hai.",
    ctaLabel: "Open Voucher Studio",
    ctaHref: "/?tab=vouchers",
  },
  {
    no: 4,
    title: "Step 3: Universal Full-Page 4-Level Report Drill-Down",
    subtitle: "Zero popups • Forward/Backward history stack • In-place period switcher • New-Tab (↗) launch",
    badge: "SLIDE 4 • REPORTS",
    accent: "from-slate-900 to-emerald-800",
    bullets: [
      "Trial Balance, Balance Sheet, P&L, Cash Flow, Funds Flow, Day Book, aur Registers sab par click karte hi full-page drill-down khulta hai.",
      "Har stage par ← Back / Forward → stack aur From–To / FY / Month quick buttons milte hain.",
      "Sidebar ke kisi bhi report ke bagal ↗ button daba kar us report ko alag browser tab mein khol sakte hain.",
    ],
    visualFlow: ["BS / P&L / Cash Flow", "Group Summary", "Ledger Monthly", "Voucher Register", "Source Entry"],
    speakerNote: "Koi bhi figure click karein — popup nahi, seedha full-page next stage khulega jahan aap period badal sakte hain, Back/Forward ja sakte hain, ya PDF download kar sakte hain.",
    ctaLabel: "Open Financials & Cash Flow",
    ctaHref: "/?tab=financials&report=trial_balance",
  },
  {
    no: 5,
    title: "Step 4: Inventory Matrix & Main Location Godown",
    subtitle: "20,855+ SKUs with 50/page fast pagination, AS-2 Weighted Avg Cost & Alt Units",
    badge: "SLIDE 5 • INVENTORY",
    accent: "from-emerald-950 to-teal-700",
    bullets: [
      "Stock Summary matrix: Opening | Inward (Purchase/In) | Outward (Sale/Out) | Closing — sab mein Qty, Rate, Amount aur Alt Units.",
      "Stock Query 360°, Movement Analysis, Cost Estimation, Stock Ageing Analysis — sab 50/page paginated aur searchable (zero browser freeze).",
      "Saare multi-godowns consolidated karke single 'Main Location' par rakhe gaye hain; negative qty aur zero-cost items honestly flag hote hain.",
    ],
    visualFlow: ["Opening (Q/R/A)", "+ Inward (Q/R/A)", "− Outward (Q/R/A)", "= Closing (Alt Units)"],
    speakerNote: "Stock Summary aur saari inventory reports fast 50-row pagination ke saath chalti hain. Kisi bhi item par click karke uski purchase, sale aur batch history dekhein.",
    ctaLabel: "Open Stock Summary",
    ctaHref: "/?tab=financials&report=stock_items",
  },
  {
    no: 6,
    title: "Step 5: Dedicated Balance Sheet Finalization & Notes Studio",
    subtitle: "Separate /finalization workspace • Primary/Secondary Parent TB Mapper • Schedule III Div I & II",
    badge: "SLIDE 6 • FINALIZATION",
    accent: "from-[#1c1f2e] to-violet-700",
    bullets: [
      "Poora alag tab (/finalization): FY ya custom period ka Trial Balance apne Primary Parent aur Secondary Parent(s) chain ke saath dekhein.",
      "Custom FY Headings banayein (e.g. Advances to Suppliers, Security Deposits) aur kisi bhi ledger ko Note Group + Asset/Liability/P&L side par map karein.",
      "GL Master heads 100% untouched rehte hain — mapping sirf us saal ki reporting view & Schedule III Notes 1–14+ ke liye hoti hai.",
    ],
    visualFlow: ["Pick FY / Dates", "Primary & Secondary Parents", "Map Note & Side", "PDF / JSON Sch III"],
    speakerNote: "Finalization Studio mein aap har saal ke liye apni balance sheet headings alag rakh sakte hain. Isse ERP ke asli account heads bilkul change nahi hote.",
    ctaLabel: "Launch Finalization Studio",
    ctaHref: "/finalization",
  },
  {
    no: 7,
    title: "Step 6: GST Portal Automation (gstinapi.in v1.2.0 — 70 APIs)",
    subtitle: "Live Electronic Cash & Credit Ledgers, GSTR-1/1A/2A/2B/3B, IMS, Watchlists & E-Way/IRN",
    badge: "SLIDE 7 • GST PORTAL",
    accent: "from-indigo-950 to-[#4c3cce]",
    bullets: [
      "API Key se live supported: Electronic Cash & Credit Ledger balances (POST /v1/gstr3b/ledgers), GSTR-1/1A/3B fetch-save-file, IMS accept/reject/reset, aur server GSTR-2B reconcile.",
      "Extra Official APIs wired: Udyam MSME Verify, MCA CIN Search/Verify, HSN/SAC Lookup, PAN→GSTIN list, E-Way Bill from IRN / PDF / Consolidated, aur Vendor Watchlists/Webhooks.",
      "Honest Gap: Full Liability Ledger history aur DRC/ASMT Notices gstinapi.in v1.2.0 spec mein nahi hain — inke liye direct GSTN GSP ya Portal JSON upload use karein.",
    ],
    visualFlow: ["6h OTP Connect", "Pull Cash/Credit Ledger", "IMS & 2B Recon", "Save & EVC File 1/1A/3B"],
    speakerNote: "GST API key se aap Cash aur Credit ledger balances directly pull kar sakte hain, GSTR-1, 1A, 3B file kar sakte hain, aur IMS invoices accept/reject kar sakte hain.",
    ctaLabel: "Open GST Compliances",
    ctaHref: "/?tab=gst",
  },
  {
    no: 8,
    title: "Step 7: 5-Portal Statutory Automation Matrix",
    subtitle: "Income Tax (No-API) • TDS/TRACES • EPFO ECR v2 • ESIC • MCA V3",
    badge: "SLIDE 8 • ALL PORTALS",
    accent: "from-amber-900 to-rose-800",
    bullets: [
      "Income Tax (No API Key): In-app ITR-3/4/5/6 & Form 3CD JSON Draft, Sec 32 WDV schedule, Challan 280 check (live submit ke liye Type-2 ERI license required).",
      "TDS / TRACES: Protean FVU .txt (24Q/26Q/27Q/27EQ), CSI Challan matching, Form 16/16A verification aur 206AB/PAN checks.",
      "EPFO & ESIC: Exact 11-field '#~#' EPFO ECR v2 .txt file & 6-column ESIC monthly contribution Excel/CSV generator (15th due-date alerts).",
      "MCA V3: Live CIN/Company verification via gstinapi.in (/v1/company/{cin}) + AOC-4/Schedule III, MGT-7, MSME-1, DPT-3 prep packs.",
    ],
    visualFlow: ["GST (Live API)", "ITR/3CD (JSON Draft)", "TDS FVU .txt", "EPFO #~# + ESIC", "MCA CIN + AOC-4"],
    speakerNote: "Har portal ki official specification ke hisaab se system ya to live API chalata hai ya validated portal-ready upload file (.txt, .json, .xlsx) banata hai.",
    ctaLabel: "Open Income Tax & 3CD",
    ctaHref: "/?tab=statutory",
  },
  {
    no: 9,
    title: "Step 8: Bank & Ledger Reconciliation + ML Guard",
    subtitle: "Automated bank PDF parsing, inter-company balance settlement & dual anomaly sign-off",
    badge: "SLIDE 9 • RECONCILIATION",
    accent: "from-sky-900 to-emerald-800",
    bullets: [
      "Bank Reconciliation tab mein PDF/CSV bank statement upload karke auto-matching, BRS aur suspense voucher staging chalayein.",
      "Ledger Reconciliation mein party ledger import karke books vs party statement match karein.",
      "Continuous Dr=Cr verification + dual User/Audit PDF-to-Entry Anomaly Monitor zero silent errors ensure karta hai.",
    ],
    visualFlow: ["Upload Bank/Party PDF", "Match Existing Entries", "Highlight Diffs", "User Confirm BRS"],
    speakerNote: "Bank statement aur party ledger upload karke reconciliation seconds mein complete karein. Har difference clearly highlight hota hai.",
    ctaLabel: "Open Cash, Bank & BRS",
    ctaHref: "/?tab=bank",
  },
  {
    no: 10,
    title: "Step 9: AI Copilot RAG, Live Regulatory News & Daily Workflow",
    subtitle: "Multi-lingual Hindi/English/Hinglish Q&A grounded in live PostgreSQL facts",
    badge: "SLIDE 10 • AI & NEWS",
    accent: "from-slate-950 to-[#4c3cce]",
    bullets: [
      "Floating 'Ask AI' button ya AI Copilot tab se Hindi/Hinglish/English mein poochein: 'Mohan Group ka lena-dena batao' ya 'Is Debit = Credit balanced?'.",
      "Dashboard par live TaxGuru RSS news panel GST Portal, Income Tax, Customs, Companies Act aur Court-Law updates dikhata hai.",
      "Daily Checklist: Check Anomaly Queue → Verify Yellow DRAFTs → Pull Live 2B/IMS → Reconcile BRS → Review Finalization Notes → Export/File Returns.",
    ],
    visualFlow: ["Ask AI (Live DB)", "Read Live Tax News", "Verify Drafts", "Approve & File"],
    speakerNote: "Yeh aapka daily workflow hai. Koi bhi sawaal seedha chatbot se poochein aur latest tax news dashboard par track karein.",
    ctaLabel: "Back to Dashboard",
    ctaHref: "/",
  },
];

export function ErpGuideDeck() {
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(false);

  const slide = SLIDES[idx];

  useEffect(() => {
    if (!playing) return;
    const t = setInterval(() => {
      setIdx((p) => (p + 1) % SLIDES.length);
    }, 6500);
    return () => clearInterval(t);
  }, [playing]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") setIdx((p) => Math.min(SLIDES.length - 1, p + 1));
      else if (e.key === "ArrowLeft") setIdx((p) => Math.max(0, p - 1));
      else if (e.key === " ") {
        e.preventDefault();
        setPlaying((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="min-h-screen bg-slate-950 text-white flex flex-col">
      <header className="px-4 py-3 border-b border-white/10 bg-[#1c1f2e] flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-3">
          <Link href="/" className="inline-flex items-center gap-1 rounded-lg bg-white/10 hover:bg-white/20 px-2.5 py-1.5 font-semibold">
            <ArrowLeft className="h-3.5 w-3.5" /> Back to Dashboard
          </Link>
          <div className="flex items-center gap-2 font-bold">
            <Presentation className="h-4 w-4 text-emerald-300" />
            <span>EasyAccount ERP — Interactive PPT Training Deck ({idx + 1}/{SLIDES.length})</span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setPlaying((v) => !v)}
            className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-3 py-1.5 font-semibold"
          >
            {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            {playing ? "Pause Video Mode" : "Auto-Play Slides"}
          </button>
          <button
            type="button"
            onClick={() => window.print()}
            className="rounded-lg border border-white/20 bg-white/5 hover:bg-white/10 px-2.5 py-1.5 font-semibold"
          >
            Print / PDF Deck
          </button>
        </div>
      </header>

      <main className="flex-1 flex flex-col items-center justify-center p-4 sm:p-8 max-w-6xl w-full mx-auto gap-5">
        <div className={`w-full rounded-3xl bg-gradient-to-br ${slide.accent} border border-white/15 shadow-2xl p-6 sm:p-10 space-y-6`}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="rounded-full bg-white/15 border border-white/20 px-3 py-1 text-[11px] font-mono font-bold tracking-wide">
              {slide.badge}
            </span>
            <span className="text-[11px] text-white/70 font-mono">Use ← / → keys or Space to Play/Pause</span>
          </div>

          <div>
            <h1 className="text-2xl sm:text-4xl font-extrabold leading-tight">{slide.title}</h1>
            <p className="mt-2 text-sm sm:text-base text-white/80">{slide.subtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {slide.visualFlow.map((step, i) => (
              <div key={step} className="flex items-center gap-2">
                <div className="rounded-xl bg-black/30 border border-white/20 px-3 py-1.5 text-xs font-semibold">
                  {i + 1}. {step}
                </div>
                {i < slide.visualFlow.length - 1 && <span className="text-emerald-300 font-bold">→</span>}
              </div>
            ))}
          </div>

          <ul className="space-y-3 text-sm sm:text-base text-white/95">
            {slide.bullets.map((b, i) => (
              <li key={i} className="flex items-start gap-2.5 bg-white/5 border border-white/10 rounded-xl px-4 py-3">
                <span className="mt-0.5 h-5 w-5 rounded-full bg-emerald-400/25 border border-emerald-300/40 text-emerald-200 text-xs font-bold flex items-center justify-center shrink-0">
                  {i + 1}
                </span>
                <span>{b}</span>
              </li>
            ))}
          </ul>

          <div className="rounded-xl bg-black/30 border border-white/15 px-4 py-3 flex items-start gap-2.5 text-xs sm:text-sm text-emerald-100">
            <Volume2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-300" />
            <div><span className="font-bold text-white">Walkthrough Narration:</span> {slide.speakerNote}</div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={idx <= 0}
                onClick={() => setIdx((p) => Math.max(0, p - 1))}
                className="inline-flex items-center gap-1 rounded-xl bg-white/10 hover:bg-white/20 disabled:opacity-40 px-4 py-2 text-xs font-bold"
              >
                <ChevronLeft className="h-4 w-4" /> Prev Slide
              </button>
              <button
                type="button"
                disabled={idx >= SLIDES.length - 1}
                onClick={() => setIdx((p) => Math.min(SLIDES.length - 1, p + 1))}
                className="inline-flex items-center gap-1 rounded-xl bg-white/10 hover:bg-white/20 disabled:opacity-40 px-4 py-2 text-xs font-bold"
              >
                Next Slide <ChevronRight className="h-4 w-4" />
              </button>
            </div>
            {slide.ctaHref && (
              <a
                href={slide.ctaHref}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 px-4 py-2 text-xs font-extrabold"
              >
                {slide.ctaLabel} <ExternalLink className="h-3.5 w-3.5" />
              </a>
            )}
          </div>
        </div>

        {/* Slide Thumbnails Strip */}
        <div className="flex flex-wrap justify-center gap-1.5 w-full">
          {SLIDES.map((s, i) => (
            <button
              key={s.no}
              type="button"
              onClick={() => setIdx(i)}
              className={`rounded-lg px-2.5 py-1.5 text-[11px] font-semibold border transition ${
                i === idx
                  ? "bg-[#4c3cce] border-indigo-400 text-white"
                  : "bg-white/5 border-white/10 text-slate-300 hover:bg-white/10"
              }`}
            >
              {s.no}. {s.badge.split("•")[1]?.trim()}
            </button>
          ))}
        </div>
      </main>
    </div>
  );
}
