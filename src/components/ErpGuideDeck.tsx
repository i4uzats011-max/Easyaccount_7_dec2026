"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  MessageSquare,
  Mic,
  MicOff,
  Pause,
  Play,
  Presentation,
  Printer,
  RotateCcw,
  Search,
  Send,
  Tag,
  Volume2,
  VolumeX,
} from "lucide-react";
import { TutorialModulePreview } from "@/components/TutorialModulePreview";
import tutorialManifest from "@/data/tutorial-manifest.json";

interface DemoRow {
  label: string;
  input: string;
  rule: string;
  output: string;
}

interface Slide {
  no: number;
  title: string;
  subtitle: string;
  durationSec: number;
  topicTag: string;
  keywords: string[];
  bullets: string[];
  demoTitle: string;
  demoRows: DemoRow[];
  flow: string[];
  warning?: string;
  narration: string;
  ctaLabel?: string;
  ctaHref?: string;
}

interface ModuleDeck {
  id: string;
  shortTitle: string;
  title: string;
  accent: string;
  slides: Slide[];
}

interface FlatSlide {
  flatIdx: number;
  moduleIdx: number;
  localIdx: number;
  module: ModuleDeck;
  slide: Slide;
  startSec: number;
  endSec: number;
}

const MODULE_DECKS: ModuleDeck[] = [
  {
    id: "overview",
    shortTitle: "Overview & Rules",
    title: "Module 1: System Overview, Architecture & Safety Laws",
    accent: "from-[#1c1f2e] to-[#4c3cce]",
    slides: [
      {
        no: 1,
        title: "Welcome to EasyAccount India ERP",
        subtitle: "Multi-Company Double-Entry Accounting, Inventory, GST, IT, TDS, EPFO/ESIC & MCA V3",
        durationSec: 20,
        topicTag: "ERP Overview",
        keywords: ["overview", "dashboard", "consolidation", "multi-company", "architecture"],
        bullets: [
          "Manage multiple linked companies, branches, and subsidiaries from one consolidated login.",
          "Isolated PostgreSQL ACID ledger with automated daily backup and strict tenant separation.",
          "Every report figure is traceable end-to-end — click any balance to drill down to its source voucher.",
        ],
        demoTitle: "Consolidated Demo Workspace (Sample Data)",
        demoRows: [
          { label: "HQ Entity (D01)", input: "Demo Group HQ Pvt Ltd (Non-GST)", rule: "Parent Consolidator", output: "Scope: Group Total" },
          { label: "Subsidiary A", input: "Acme Demo Traders Pvt Ltd (MH)", rule: "GSTIN: 27AAACA0000A1Z5", output: "Active GST Books" },
          { label: "Subsidiary B", input: "Beta Demo Exports LLP (DL)", rule: "GSTIN: 07AAACB0000B1Z5", output: "Active GST Books" },
        ],
        flow: ["Company Setup", "Masters", "Vouchers", "4-Level Reports", "Statutory Filing"],
        narration: "Is video module mein aap poore EasyAccount India ERP ka structure, multi-company consolidation aur security rules samjhenge. Yahan dikhaya gaya sara data sirf demo learning ke liye sample data hai.",
        ctaLabel: "Open ERP Dashboard",
        ctaHref: "/",
      },
      {
        no: 2,
        title: "Entry-First & AI Immutability Law",
        subtitle: "Confirmed user entries are permanently locked against AI changes",
        durationSec: 20,
        topicTag: "AI Immutability",
        keywords: ["yellow staging", "draft", "optional", "ai lock", "immutability", "entry-first"],
        bullets: [
          "AI and ML models ONLY highlight anomalies, validate HSN/GST, and stage suggestions.",
          "Unconfirmed AI/import drafts stay in YELLOW staging (DRAFT / OPTIONAL) and NEVER hit final reports.",
          "Only a human user can click Confirm, Modify, or Reject — once POSTED, AI cannot alter it.",
        ],
        demoTitle: "Staging vs Posted Book Impact (Sample Data)",
        demoRows: [
          { label: "Imported Bill #D-104", input: "OCR Draft ₹25,000.00", rule: "Status: DRAFT (Yellow)", output: "Excluded from BS & P&L" },
          { label: "Interest Suggestion", input: "Est. ₹1,850.00/mo", rule: "Status: Highlight Only", output: "Shown Separately" },
          { label: "User Confirmed #D-101", input: "Invoice ₹1,18,000.00", rule: "Status: POSTED (Locked)", output: "Included • AI Blocked" },
        ],
        flow: ["AI Parses / Flags", "Yellow DRAFT Hold", "Human Reviews", "Confirm → POSTED Lock"],
        warning: "WARNING: AI never auto-edits posted invoices. Always review yellow staging entries before closing a period.",
        narration: "Dhyan rakhein: Confirm ki gayi entry hamesha locked rehti hai. AI sirf anomaly highlight aur yellow draft suggest karti hai; bina user approval ke final report nahi badalti.",
      },
      {
        no: 3,
        title: "Multi-Entity Scope & New-Tab (↗) Multitasking",
        subtitle: "Work across Consolidated, Subsidiary, or Branch views simultaneously",
        durationSec: 18,
        topicTag: "New-Tab Multitask",
        keywords: ["new tab", "sidebar", "switcher", "consolidated", "workspace", "pdf"],
        bullets: [
          "Use the Company Switcher for Consolidated vs individual GSTIN subsidiary reporting.",
          "Click the ↗ icon next to ANY sidebar report to open it in a separate browser tab.",
          "Dedicated workspaces (/finalization, /guide) open full-screen with printable Company-Header PDFs.",
        ],
        demoTitle: "Parallel Tab Workflow Example (Sample Data)",
        demoRows: [
          { label: "Tab 1", input: "Trial Balance (Acme Demo)", rule: "URL ?tab=financials", output: "Live Dr/Cr Check" },
          { label: "Tab 2", input: "Schedule III Studio", rule: "URL /finalization", output: "FY Notes Mapping" },
          { label: "Tab 3", input: "GSTR-2B Reconciliation", rule: "URL ?tab=gst", output: "ITC Match vs Books" },
        ],
        flow: ["Pick Scope", "Click ↗ on Report", "Compare Side-by-Side", "Export PDF / CSV"],
        narration: "Aap kisi bhi report ke bagal bane arrow icon par click karke use alag browser tab mein khol sakte hain aur ek sath multiple reports compare kar sakte hain.",
      },
      {
        no: 4,
        title: "End-to-End Daily Closing Checklist",
        subtitle: "Recommended routine for accountants & CA teams",
        durationSec: 18,
        topicTag: "Daily Checklist",
        keywords: ["checklist", "closing", "dr cr", "routine", "audit"],
        bullets: [
          "Morning: Check Live Regulatory News & Dual PDF↔Entry Anomaly Queue.",
          "Daytime: Enter/import invoices, verify HSN/GST Override panel, reconcile bank statements.",
          "Period-End: Check Dr = Cr (0.00 diff), review Yellow DRAFTs, pull GSTR-2B/IMS, finalize & file.",
        ],
        demoTitle: "Daily Closing Gate Status (Sample Data)",
        demoRows: [
          { label: "Dr = Cr Equality", input: "Dr ₹50,00,000 | Cr ₹50,00,000", rule: "Diff === ₹0.00", output: "PASS (Balanced)" },
          { label: "Yellow DRAFT Queue", input: "3 pending demo bills", rule: "Must be 0 at close", output: "Review Needed" },
          { label: "Dual PDF Anomalies", input: "1 amt mismatch flag", rule: "User + Auditor Sign-off", output: "Verify Before File" },
        ],
        flow: ["News & Anomalies", "Entries & BRS", "Dr=Cr Audit", "GST/IT/TDS Prep", "Approve & File"],
        narration: "Is daily checklist se aapki books hamesha balanced, audit-ready, aur statutory compliant rehti hain.",
      },
    ],
  },
  {
    id: "masters",
    shortTitle: "Companies & Masters",
    title: "Module 2: Company Setup (F11), Ledgers & Opening Balances",
    accent: "from-slate-900 to-indigo-800",
    slides: [
      {
        no: 1,
        title: "Company Creation & F11 Feature Toggles",
        subtitle: "Configure GSTIN, PAN, TAN, Constitution & optional modules per entity",
        durationSec: 20,
        topicTag: "Company F11 Setup",
        keywords: ["company creation", "f11", "gstin", "non-gst", "constitution", "features"],
        bullets: [
          "Set exact Legal Constitution (Proprietorship, Partnership, LLP, Pvt Ltd, Public Ltd) for MCA/IT rules.",
          "Enable only needed modules: GST, Inventory, TDS/TCS, Payroll (EPF/ESIC), Manufacturing, Costing.",
          "Non-GST companies clearly display GST Status: NON-GST (N/A) — never misleading CANCELLED.",
        ],
        demoTitle: "Entity Master Configuration (Sample Data)",
        demoRows: [
          { label: "Demo Group HQ (D01)", input: "Unregistered / Non-GST", rule: "GST Toggle: OFF", output: "Badge: NON-GST (N/A)" },
          { label: "Acme Demo Traders", input: "27AAACA0000A1Z5 (Pvt Ltd)", rule: "GST + TDS + Inv: ON", output: "AOC-4 / MGT-7 Active" },
          { label: "Beta Demo LLP", input: "07AAACB0000B1Z5 (LLP)", rule: "GST + Payroll: ON", output: "Form 11 / 8 Active" },
        ],
        flow: ["Create Entity", "Set GSTIN / PAN / TAN", "Pick Constitution", "Toggle F11 Modules"],
        narration: "F11 Company Setup mein legal constitution sahi choose karein kyunki isi se MCA, Income Tax aur Non-GST badges automatically decide hote hain.",
        ctaLabel: "Open Entities (F11)",
        ctaHref: "/?tab=entities",
      },
      {
        no: 2,
        title: "Chart of Accounts & Opening Balance Matching",
        subtitle: "Strict Debit = Credit reconciliation with transparent discrepancy routing",
        durationSec: 20,
        topicTag: "Opening Diff",
        keywords: ["opening balance", "difference", "trial balance", "balance sheet", "chart of accounts"],
        bullets: [
          "Enter Opening Balances (Dr/Cr) directly during Ledger creation or bulk import.",
          "If total Opening Dr ≠ Opening Cr, the shortfall auto-routes to Difference in Opening Balances on the deficient side.",
          "Exact same difference amount appears in BOTH Trial Balance AND Balance Sheet.",
        ],
        demoTitle: "Opening Shortfall Auto-Routing (Sample Data)",
        demoRows: [
          { label: "Capital & Creditors", input: "Opening Cr = ₹5,00,000.00", rule: "Credit Side Total", output: "Cr ₹5,00,000.00" },
          { label: "Bank & Debtors", input: "Opening Dr = ₹4,50,000.00", rule: "Debit Side Total", output: "Dr ₹4,50,000.00" },
          { label: "Auto Diff Line", input: "Shortfall on Dr side", rule: "TB === BS Match", output: "Dr Diff: ₹50,000.00" },
        ],
        flow: ["Set Opening Dr/Cr", "Sum Check", "Shortfall Auto-Routed", "Matches TB & BS"],
        warning: "WARNING: Never force-zero an Opening Diff with fake entries — trace the real missing ledger balance.",
        narration: "Agar Opening Debit aur Credit barabar na hon, to kam wali side par Difference in Opening Balances dono Trial Balance aur Balance Sheet mein exact same amount dikhata hai.",
        ctaLabel: "Open Ledgers & Opening",
        ctaHref: "/?tab=master_ledger",
      },
      {
        no: 3,
        title: "Group of Company (Cross-Entity Party Consolidation)",
        subtitle: "Link related parties across subsidiaries even when PAN numbers differ",
        durationSec: 20,
        topicTag: "Group of Company",
        keywords: ["group of company", "lena dena", "consolidation", "related party", "inter-company"],
        bullets: [
          "Tag any party ledger with a common Group of Company name (e.g. Alpha Group).",
          "View combined Receivables & Payables across all linked subsidiaries in one report.",
          "Plan inter-company settlement entries clearly across receivable and payable entities.",
        ],
        demoTitle: "Cross-Entity Receivables & Payables Summary (Demo Data)",
        demoRows: [
          { label: "Acme Demo Traders", input: "Alpha Demo Sales (Dr)", rule: "Group: Alpha Group", output: "Receivable: ₹5,00,000 Dr" },
          { label: "Beta Demo LLP", input: "Alpha Demo Supply (Cr)", rule: "Group: Alpha Group", output: "Payable: ₹3,00,000 Cr" },
          { label: "Combined Group Net", input: "Dr ₹5L − Cr ₹3L", rule: "Net Group Position", output: "Net ₹2,00,000 Dr" },
        ],
        flow: ["Tag Group of Company", "Consolidate Entities", "View Balances", "Plan Settlement Entry"],
        narration: "Alag-alag PAN hone par bhi Group of Company tag se aap sabhi related partiyon ka ek sath lena aur dena dekh sakte hain.",
      },
      {
        no: 4,
        title: "Stock Items, Units, Alt Units & Main Location",
        subtitle: "HSN/SAC, GST%, AS-2 weighted avg cost & consolidated single godown",
        durationSec: 20,
        topicTag: "Stock Item Master",
        keywords: ["stock item", "units", "alt unit", "godown", "main location", "hsn", "as-2"],
        bullets: [
          "Configure Base Unit (PCS, KGS) + Alternate Unit (CTN, BOX) with conversion ratio.",
          "Tag HSN/SAC & default GST% on Item Master for automatic tax splitting during voucher entry.",
          "All multi-godowns are consolidated cleanly into single Main Location (original label kept in audit note).",
        ],
        demoTitle: "Item Master Setup Preview (Sample Data)",
        demoRows: [
          { label: "Sample Widget A", input: "HSN 8504 • GST 18%", rule: "1 CTN = 10 PCS", output: "Godown: Main Location" },
          { label: "Sample Bolt Kit B", input: "HSN 7318 • GST 18%", rule: "Base: KGS | Alt: BOX", output: "AS-2 Weighted Avg" },
          { label: "Demo Cable C", input: "HSN 8544 • GST 18%", rule: "Auto Tax Map ON", output: "Linked to Purchase/Sale" },
        ],
        flow: ["Create Unit/Alt Unit", "Add HSN & GST%", "Map Main Location", "Verify AS-2 Cost"],
        narration: "Item Master mein Base Unit, Alternate Unit, HSN aur default GST rate set karne se har voucher mein tax auto-split hota hai aur sabhi balances Main Location mein consolidated rehte hain.",
        ctaLabel: "Open Inventory Master",
        ctaHref: "/?tab=inventory",
      },
    ],
  },
  {
    id: "vouchers",
    shortTitle: "Vouchers & AI Import",
    title: "Module 3: Voucher Studio, Universal Parser & Anomaly Guard",
    accent: "from-indigo-950 to-sky-800",
    slides: [
      {
        no: 1,
        title: "Sales (F8), Purchase (F9) & Override Taxable Value",
        subtitle: "Auto item-wise GST check with full manual override control",
        durationSec: 22,
        topicTag: "Override GST",
        keywords: ["sales", "purchase", "f8", "f9", "override taxable", "cgst", "sgst", "igst"],
        bullets: [
          "System compares transactional value against item-wise HSN × GST% master calculation.",
          "If they differ, the Override Taxable Value panel shows exact difference & Reset to Transactional button.",
          "Automatic CGST/SGST (exact paisa split) vs IGST (inter-state/import) ledger splitting, plus OB52 Period Lock & Rule 11(g) SHA-256 edit log.",
        ],
        demoTitle: "Item-Wise GST Check & Override (Sample Data)",
        demoRows: [
          { label: "Sample Widget A", input: "100 PCS × ₹1,000 = ₹1,00,000", rule: "Intra-state @ 18%", output: "CGST ₹9,000 + SGST ₹9,000" },
          { label: "Freight Add-on", input: "Invoice ₹1,02,000 vs Calc ₹1,00,000", rule: "Diff ₹2,000 Detected", output: "Override Panel Shown" },
          { label: "Reset Option", input: "Click Reset to Transactional", rule: "Restores Invoice Base", output: "User Decides Final Tax" },
        ],
        flow: ["Pick Entity & Party", "Add Items/HSN", "Verify GST Split", "Override or Post"],
        narration: "Purchase ya Sales entry mein system item-wise GST calculate karke transactional value se compare karta hai; agar antar ho to Override Taxable Value panel mein manual control milta hai.",
        ctaLabel: "Open Voucher Studio",
        ctaHref: "/?tab=vouchers",
      },
      {
        no: 2,
        title: "Journal (F7), Payment, Receipt, Contra, CN & DN",
        subtitle: "Complete double-entry voucher suite with bill-by-bill tracking",
        durationSec: 20,
        topicTag: "Voucher Suite",
        keywords: ["journal", "payment", "receipt", "contra", "credit note", "debit note", "f7"],
        bullets: [
          "Full support for Sales/Purchase Credit Notes & Debit Notes (properly netted in GSTR-3B & GSTR-9!).",
          "Attach supporting PDFs directly to vouchers for audit trail & ML cross-verification.",
          "Every voucher enforces strict Dr === Cr equality before PostgreSQL commit.",
        ],
        demoTitle: "Credit Note Netting Demo (Sample Data)",
        demoRows: [
          { label: "Sales Invoice S-01", input: "Taxable ₹2,00,000", rule: "GST +18% (+₹36,000)", output: "Liability +₹36,000" },
          { label: "Credit Note CN-01", input: "Return ₹50,000", rule: "Signed −18% (−₹9,000)", output: "Liability −₹9,000" },
          { label: "Net GSTR-3B / 9", input: "Sales − Credit Note", rule: "Sec 34 Netting", output: "₹1,50,000 | GST ₹27,000" },
        ],
        flow: ["Select Voucher Type", "Debit = Credit Lines", "Attach PDF Bill", "Save & Lock"],
        narration: "Journal, Payment, Receipt, Contra aur Credit/Debit Notes sabhi strict double-entry check ke sath save hote hain aur Credit Note GST liability ko correctly reduce karta hai.",
      },
      {
        no: 3,
        title: "Universal Multi-ERP & Handwritten Document Parser",
        subtitle: "Ingest Tally, BUSY, SAP, Marg, Bank PDFs, Loan Statements & Handwritten Bills",
        durationSec: 22,
        topicTag: "Handwritten OCR",
        keywords: ["ocr", "handwritten", "tally", "busy", "sap", "marg", "pdf upload", "import", "overfit"],
        bullets: [
          "Trained across diverse ERP templates (Tally, BUSY, SAP, Marg, Zoho, Loan/Bank PDFs) with anti-overtrain guard.",
          "Local OCR reads scanned/handwritten bills and extracts Party, GSTIN, Date, HSN, Qty, Rate & Tax.",
          "All imported entries land strictly in YELLOW DRAFT staging for human review.",
        ],
        demoTitle: "Universal Document Parse Flow (Sample Data)",
        demoRows: [
          { label: "BUSY PDF Bill", input: "INV-D-209.pdf", rule: "ERP Template Match", output: "Yellow DRAFT Ready" },
          { label: "Handwritten Memo", input: "scan_bill_01.jpg", rule: "OCR Confidence 82%", output: "Flagged for Review" },
          { label: "Anti-Overfit Guard", input: "SHA-256 Dedupe + Split", rule: "Validation Cap", output: "No Overfitting" },
        ],
        flow: ["Upload PDF / XML / CSV", "OCR & Format Match", "Yellow DRAFT Hold", "User Confirm"],
        warning: "WARNING: Always verify OCR-read amounts from handwritten or blurry scans before clicking Confirm.",
        narration: "Tally, BUSY, SAP, Marg aur handwritten bills ko upload karte hi parser data nikal kar yellow DRAFT staging mein rakhta hai; anti-overfit guard learning ko balanced rakhta hai.",
      },
      {
        no: 4,
        title: "Dual User & Auditor PDF ↔ Entry Anomaly Monitor",
        subtitle: "Catch amount, GSTIN, tax rate, or date mismatches before filing",
        durationSec: 20,
        topicTag: "Dual Anomaly",
        keywords: ["anomaly", "pdf mismatch", "auditor", "exception report", "verify"],
        bullets: [
          "Compares attached source PDF facts against entered voucher fields automatically.",
          "Flags appear in BOTH the Creator's User Dashboard AND the Auditor Panel.",
          "Requires explicit verification sign-off from both sides to clear an exception.",
        ],
        demoTitle: "Dual Exception Report Example (Sample Data)",
        demoRows: [
          { label: "PDF Amount", input: "₹52,400.00 (Demo Bill)", rule: "Source Ground Truth", output: "Detected via OCR" },
          { label: "Entered Voucher", input: "₹54,200.00 (Transposed)", rule: "Diff = ₹1,800.00", output: "RED ANOMALY FLAG" },
          { label: "Resolution", input: "Creator Fix + Auditor OK", rule: "Dual Verification", output: "Exception Cleared" },
        ],
        flow: ["PDF vs Entry Check", "Flag Anomaly", "Creator Verifies", "Auditor Signs Off"],
        narration: "Agar PDF bill aur enter kiye gaye voucher mein koi antar ho, to exception report Creator aur Auditor dono panels mein dikhti hai jab tak dono verify na karein.",
      },
      {
        no: 5,
        title: "Multi-Invoice PDF Split, Handwritten & Excel Sales Queue",
        subtitle: "Upload 1 multi-invoice PDF, photo batch, or Excel sheet → unified yellow verify queue",
        durationSec: 22,
        topicTag: "Multi-Invoice Split",
        keywords: ["multi-invoice", "split pdf", "batch queue", "sales excel", "scanned bill", "gstr-2b"],
        bullets: [
          "Autonomously splits ONE PDF containing multiple Sales, Purchase, CN, DN or Journal bills by Invoice No., Date & Header.",
          "Reads .xlsx/.xlsm/.csv sales registers & groups multi-item rows by (Type + Invoice No + Date + Party) while flagging duplicates.",
          "ALL uploaded bills land in the Unified Yellow Verification Queue — click Open & Verify, inspect GST/2B flags, OK, and Save one by one.",
        ],
        demoTitle: "Multi-Invoice Split Queue (Sample Data)",
        demoRows: [
          { label: "batch.pdf (p.1)", input: "INV-D-501 • Buyer Demo A", rule: "Seller = Entity GSTIN", output: "SALES • ₹59,000 (Queue)" },
          { label: "batch.pdf (p.2)", input: "BILL-D-88 • Vendor Demo B", rule: "Buyer = Entity GSTIN", output: "PURCHASE • ₹23,600 (Queue)" },
          { label: "sales_reg.xlsx", input: "Rows 2–4 share INV-D-502", rule: "Auto-Grouped 3 Lines", output: "1 SALES • GST Checked" },
        ],
        flow: ["Upload PDF / Img / Excel", "Auto-Split & Detect Type", "Yellow Verify Queue", "Open, Check & OK"],
        warning: "WARNING: Handwritten cursive photos always show OCR warning — verify every digit, GSTIN & GST% before clicking Save.",
        narration: "Ek hi PDF mein multiple sales, purchase ya journal bills hon, ya Excel aur handwritten bill photos — system sabko alag-alag split karke ek Yellow Verification Queue mein rakhta hai jahan se aap har entry khol kar verify aur OK karte hain.",
        ctaLabel: "Open Batch Queue in Studio",
        ctaHref: "/?tab=vouchers",
      },
    ],
  },
  {
    id: "reports",
    shortTitle: "Core Reports & Drill",
    title: "Module 4: Financial Reports, Cash/Funds Flow & 4-Level Drill-Down",
    accent: "from-slate-900 to-emerald-800",
    slides: [
      {
        no: 1,
        title: "Full-Page 4-Level Drill-Down (Zero Popups)",
        subtitle: "Forward/Backward history stack + in-place period switcher",
        durationSec: 20,
        topicTag: "4-Level Drill",
        keywords: ["drill down", "back", "forward", "period", "pdf", "full page", "no popup"],
        bullets: [
          "Click any group, ledger, month, or total → opens dedicated full-page stage (← Back / Forward →).",
          "Change From–To, Prev/Next FY, or Prev/Next Month right inside the drill-down view.",
          "Click the green PDF button anywhere to export cleanly with Company Header.",
        ],
        demoTitle: "4-Level Navigation Stack (Sample Data)",
        demoRows: [
          { label: "Level 1 → 2", input: "P&L Purchase (₹12,00,000)", rule: "Full-Page Navigate", output: "Group / Vendor Summary" },
          { label: "Level 2 → 3", input: "Demo Vendor A (₹4,50,000)", rule: "In-Place Date Switch", output: "Apr–Mar Month Grid" },
          { label: "Level 3 → 4", input: "Oct 2026 (₹1,20,000)", rule: "← Back / Forward →", output: "Exact Voucher Entry" },
        ],
        flow: ["Report Figure", "Group Summary", "Month Breakdown", "Voucher List", "Source Entry"],
        narration: "Koi bhi report popup mein nahi khulti — har click full-page next stage par jata hai, jahan se aap period change karke Back aur Forward asaani se kar sakte hain.",
        ctaLabel: "Open Trial Balance",
        ctaHref: "/?tab=financials&report=trial_balance",
      },
      {
        no: 2,
        title: "Trial Balance, Balance Sheet & P&L Exact Matching",
        subtitle: "Signed balances — zero silent dropping of overdrafts or advances",
        durationSec: 20,
        topicTag: "BS & TB Accuracy",
        keywords: ["trial balance", "balance sheet", "profit and loss", "signed balance", "accuracy"],
        bullets: [
          "Both ASSET and LIABILITY/EQUITY accounts preserve signed netBalance (including Opening Balances).",
          "Negative/contra balances render cleanly as (-)₹... (e.g. customer advances or supplier debits).",
          "Exact Difference in Opening Balances matches Trial Balance, Balance Sheet, and PostgreSQL.",
        ],
        demoTitle: "Signed Balance Check (Sample Data)",
        demoRows: [
          { label: "Demo Supplier Adv", input: "Creditor w/ Dr Bal ₹25,000", rule: "Keep Signed Value", output: "Shown (-)₹25,000.00" },
          { label: "Demo Profit Vendor", input: "Vendor named 'AlphaProfit'", rule: "Exact Group Match", output: "NOT Treated as Net Profit" },
          { label: "TB === BS === DB", input: "Opening Diff ₹50,000 Dr", rule: "Zero Hidden Rounding", output: "100% Parity" },
        ],
        flow: ["Opening Dr/Cr", "+ Period Dr/Cr", "= Signed Closing", "BS === TB === DB"],
        narration: "Trial Balance, Balance Sheet aur Profit & Loss signed balances rakhte hain taaki advance ya overdraft kabhi silent drop na ho.",
      },
      {
        no: 3,
        title: "Cash Flow & Funds Flow Statements",
        subtitle: "Month-wise inflow/outflow with clickable PostgreSQL voucher drill-down",
        durationSec: 18,
        topicTag: "Cash & Funds Flow",
        keywords: ["cash flow", "funds flow", "inflow", "outflow", "working capital"],
        bullets: [
          "Click any month's Inflow, Outflow, or Net row to open its exact voucher list.",
          "Inline Cash Flow tab computes live Receipt/Payment figures directly from vouchers.",
          "Tracks Opening Cash/Bank, Operating Net, and Closing Cash/Bank across entities.",
        ],
        demoTitle: "Monthly Cash Flow Demo (Sample Data)",
        demoRows: [
          { label: "Oct 2026 Inflow", input: "Receipts ₹4,00,000", rule: "Click Cell → Vouchers", output: "14 Demo Receipts" },
          { label: "Oct 2026 Outflow", input: "Payments ₹2,80,000", rule: "Click Cell → Vouchers", output: "11 Demo Payments" },
          { label: "Net Cash Change", input: "In − Out", rule: "Closing Bank Update", output: "+₹1,20,000.00" },
        ],
        flow: ["Select FY / Entity", "Monthly In / Out", "Click Month Cell", "Inspect Vouchers"],
        narration: "Cash Flow aur Funds Flow mein har mahine ke Inflow aur Outflow amount par click karke aap seedhe underlying vouchers dekh sakte hain.",
        ctaLabel: "Open Cash Flow",
        ctaHref: "/?tab=financials&report=cash_flow",
      },
      {
        no: 4,
        title: "Day Book, Voucher Registers, Outstandings & Stats",
        subtitle: "Fast SQL-scoped loading with columnar F8 toggle & exports",
        durationSec: 18,
        topicTag: "Day Book & Reg",
        keywords: ["day book", "register", "sales register", "purchase register", "columnar", "f8", "export"],
        bullets: [
          "Day Book (voucherType=ALL) uses SQL date/type scoping and sliced child fetch for fast load.",
          "All 8 Registers: Sales, Purchase, Credit Note, Debit Note, Journal, Payment, Receipt, Contra.",
          "Columnar toggle (F8) adds GSTIN, PAN, Narration, Qty/Rate, and Gross Profit columns.",
        ],
        demoTitle: "Register View Preview (Sample Data)",
        demoRows: [
          { label: "Day Book (ALL)", input: "250 sliced rows/page", rule: "SQL Date + Type Scope", output: "Sub-second Render" },
          { label: "Columnar (F8)", input: "Toggle Extra Columns", rule: "GSTIN + HSN + Qty", output: "Ready for Audit" },
          { label: "Exports", input: "PDF / CSV / Tally XML", rule: "Company Header Auto", output: "Instant Download" },
        ],
        flow: ["SQL Date/Type Filter", "250-Row Stage", "Columnar Toggle", "Excel CSV / Tally XML"],
        narration: "Day Book aur sabhi 8 Voucher Registers fast SQL filtering ke sath khulte hain aur F8 Columnar view se GSTIN/PAN columns ek click mein dikhte hain.",
        ctaLabel: "Open Day Book",
        ctaHref: "/?tab=financials&report=day_book",
      },
    ],
  },
  {
    id: "inventory",
    shortTitle: "Inventory & Stock",
    title: "Module 5: Inventory Reports, Matrix & AS-2 Valuation",
    accent: "from-emerald-950 to-teal-700",
    slides: [
      {
        no: 1,
        title: "Stock Summary Matrix (Opening | Inward | Outward | Closing)",
        subtitle: "Quantity, Rate, Amount & Alternate Units with 50/page fast pagination",
        durationSec: 20,
        topicTag: "Stock Matrix",
        keywords: ["stock summary", "matrix", "opening", "inward", "outward", "closing", "alt unit"],
        bullets: [
          "Displays exact 4-block matrix: Opening, Inward (Purchase/In), Outward (Sale/Out), Closing.",
          "Toggle Show Alt Units to inspect secondary units (CTN/BOX/SET) alongside Base Units.",
          "Search by Item Name, HSN, or SKU with 50/page pagination and zero browser freeze.",
        ],
        demoTitle: "4-Block Matrix Row (Sample Data)",
        demoRows: [
          { label: "Opening", input: "20 PCS @ ₹500.00", rule: "Carry Forward", output: "₹10,000.00" },
          { label: "Inward / Outward", input: "+80 PCS | −60 PCS", rule: "Net Movement +20", output: "In ₹40k | Out ₹42k" },
          { label: "Closing + Alt", input: "40 PCS (4.0 CTN)", rule: "AS-2 Avg ₹500.00", output: "₹20,000.00" },
        ],
        flow: ["Opening Q/R/A", "+ Inward Q/R/A", "− Outward Q/R/A", "= Closing + Alt Unit"],
        narration: "Stock Summary matrix mein Opening, Inward, Outward aur Closing ke Qty, Rate aur Amount ke sath Alt Units bhi 50-per-page fast view mein dikhte hain.",
        ctaLabel: "Open Stock Summary",
        ctaHref: "/?tab=financials&report=stock_items",
      },
      {
        no: 2,
        title: "Stock Query 360°",
        subtitle: "Single-item purchase/sale history, godown/batch & margin analysis",
        durationSec: 18,
        topicTag: "Stock Query 360",
        keywords: ["stock query", "360", "last purchase", "margin", "history"],
        bullets: [
          "Live filter narrows catalog instantaneously to matching items.",
          "Shows Closing Qty, AS-2 Avg Cost, Last Purchase Date/Party, Sales History & Same-Category items.",
          "Click any purchase/sale line to jump straight to the source voucher.",
        ],
        demoTitle: "Item 360° Card (Sample Data)",
        demoRows: [
          { label: "Sample Widget A", input: "Closing: 40 PCS (4 CTN)", rule: "Main Location", output: "Value ₹20,000.00" },
          { label: "Last Purchase", input: "Demo Vendor A • ₹500/PCS", rule: "15-Nov-2026", output: "Click → Bill #P-204" },
          { label: "Last Sale", input: "Demo Buyer B • ₹700/PCS", rule: "Gross Margin 28.6%", output: "Click → Inv #S-511" },
        ],
        flow: ["Search Item", "View 360° Card", "Check Buy/Sell History", "Open Source Voucher"],
        narration: "Stock Query 360 se aap kisi bhi single item ki last purchase rate, sale margin aur godown detail ek screen par dekh sakte hain.",
      },
      {
        no: 3,
        title: "Movement Analysis, Cost Estimation & Stock Ageing",
        subtitle: "Dedicated paginated views for slow-moving & margin audits",
        durationSec: 18,
        topicTag: "Stock Ageing",
        keywords: ["movement analysis", "cost estimation", "stock ageing", "fifo", "slow moving"],
        bullets: [
          "Movement Analysis: In Qty / Effective Rate / Value vs Out Qty / Effective Rate / Value.",
          "Stock Ageing: Buckets <45d, 45–90d, 90–180d, >180d (FIFO remaining lot ageing).",
          "Cost Estimation: Inspect effective landed costs & HSN/GST% across every SKU.",
        ],
        demoTitle: "Ageing & Movement Demo (Sample Data)",
        demoRows: [
          { label: "<45 Days", input: "25 PCS (Fresh Lot)", rule: "FIFO Remaining", output: "₹12,500.00" },
          { label: "45–90 Days", input: "10 PCS (Normal)", rule: "Monitor Sales", output: "₹5,000.00" },
          { label: ">180 Days", input: "5 PCS (Slow Moving)", rule: "NRV / Discount Check", output: "₹2,500.00" },
        ],
        flow: ["Pick Report", "Search / Page (50)", "Spot Slow Stock", "Drill to Item"],
        narration: "Movement Analysis, Cost Estimation aur FIFO Stock Ageing reports slow-moving inventory aur landed cost audit ke liye sidebar mein seedhe available hain.",
      },
      {
        no: 4,
        title: "Godown Summary & Honest Data Quality Flags",
        subtitle: "Single consolidated Main Location with zero fake cost injection",
        durationSec: 18,
        topicTag: "Main Location",
        keywords: ["godown", "main location", "negative stock", "zero cost", "physical verification"],
        bullets: [
          "All legacy multi-godowns merged into Main Location (original branch/BOE label kept in audit note).",
          "Items with negative net qty or zero inward cost are honestly flagged (no invented rates).",
          "Physical stock reconciliation vouchers adjust real balances only under human approval.",
        ],
        demoTitle: "Data Quality Flags Demo (Sample Data)",
        demoRows: [
          { label: "Active Godown", input: "Main Location", rule: "Single Consolidated", output: "120 Demo SKUs" },
          { label: "Negative Qty Flag", input: "Sample Item X (−4 PCS)", rule: "Outward > Inward", output: "Flag: Verify Bill" },
          { label: "Zero Cost Flag", input: "Sample Item Y (₹0.00)", rule: "No Purchase Rate", output: "Add Opening Rate" },
        ],
        flow: ["Check Main Location", "Review Quality Flags", "Verify Physical Bill", "Approve Adj Voucher"],
        warning: "WARNING: Never inject fake purchase rates for zero-cost items; reconcile against real opening/purchase bills.",
        narration: "Sabhi multi-godown balances Main Location mein consolidated hain aur negative ya zero-cost items honestly flag hote hain.",
      },
    ],
  },
  {
    id: "finalization",
    shortTitle: "BS Finalization",
    title: "Module 6: Balance Sheet Finalization & Notes Studio (/finalization)",
    accent: "from-[#1c1f2e] to-violet-700",
    slides: [
      {
        no: 1,
        title: "Dedicated Separate Workspace (/finalization)",
        subtitle: "Purpose-built CA finalization screen — separate from daily bookkeeping",
        durationSec: 20,
        topicTag: "Finalization Studio",
        keywords: ["finalization", "balance sheet studio", "schedule iii", "div i", "div ii", "ind as"],
        bullets: [
          "Opens in its own browser tab (/finalization) for uncluttered year-end Balance Sheet preparation.",
          "Choose ANY period (Yearly FY 2024-25 to 2027-28, Monthly, or custom From–To dates).",
          "Switch seamlessly between Schedule III Div I (AS) and Div II (Ind AS) frameworks.",
        ],
        demoTitle: "Studio Period & Framework Selector (Sample Data)",
        demoRows: [
          { label: "Entity Scope", input: "Acme Demo Traders Pvt Ltd", rule: "Per-Entity or Consol.", output: "Isolated FY View" },
          { label: "Financial Year", input: "FY 2026-27 (Apr–Mar)", rule: "Or Custom From–To", output: "Trial Balance Loaded" },
          { label: "Framework", input: "Div I (AS) / Div II (Ind AS)", rule: "Schedule III Format", output: "Notes 1–14+ Ready" },
        ],
        flow: ["Open /finalization", "Select Entity & FY", "Choose AS / Ind AS", "Begin Mapping"],
        narration: "Balance Sheet Finalization ek bilkul alag workspace hai jo new tab mein khulta hai, jahan se aap AS ya Ind AS Schedule III notes aur balance sheet tayar kar sakte hain.",
        ctaLabel: "Launch Finalization Studio",
        ctaHref: "/finalization",
      },
      {
        no: 2,
        title: "Primary Parent → Secondary Parent(s) Trial Balance Flow",
        subtitle: "Exact hierarchy visibility with Dr/Cr balances & period transactions",
        durationSec: 20,
        topicTag: "TB Parent Mapping",
        keywords: ["primary parent", "secondary parent", "hierarchy", "trial balance mapper", "ledger"],
        bullets: [
          "Displays Primary Parent (root group) and Secondary Parent(s) (2nd, 3rd+ parent chain separated by ›).",
          "Shows separate Debit Bal ₹, Credit Bal ₹, and Period Txn Dr / Cr columns.",
          "Paginated 50/page with instant search across ledger names and parent chains.",
        ],
        demoTitle: "Trial Balance Mapper Columns (Sample Data)",
        demoRows: [
          { label: "Demo Vendor A", input: "Current Liabilities › Sundry Creditors › Import", rule: "Cr ₹1,50,000", output: "Txn Dr ₹50k / Cr ₹2L" },
          { label: "Demo Advance B", input: "Current Liabilities › Sundry Creditors", rule: "Dr ₹40,000 (Advance)", output: "Flag: Reclassify Asset" },
          { label: "Demo Bank OD", input: "Current Assets › Bank Accounts", rule: "Cr ₹75,000 (OD)", output: "Flag: Short-Term Borrow" },
        ],
        flow: ["Primary Parent", "Secondary Parent(s)", "Dr / Cr Bal", "Period Txn Dr/Cr"],
        narration: "Trial Balance Mapper har ledger ke Primary Parent, Secondary Parent chain, Debit/Credit balance aur period transactions ko saaf dikhata hai.",
      },
      {
        no: 3,
        title: "Year-Wise Custom Headings & Reporting-Only Mapping",
        subtitle: "PostgreSQL-persisted per (tenant, entity, FY) — GL Master stays untouched",
        durationSec: 20,
        topicTag: "Custom BS Headings",
        keywords: ["custom heading", "mapping", "copy prev fy", "reclassify", "asset", "liability"],
        bullets: [
          "Create custom FY headings (e.g. Advances to Suppliers, Security Deposits, Lease Liabilities).",
          "Re-map ANY ledger to a custom Notes group & Statement Side (Asset, Liability, Equity, P&L).",
          "ERP GL master accounts stay 100% UNCHANGED — click Copy Prev FY next year to reuse mappings!",
        ],
        demoTitle: "Reporting-Only Reclassification (Sample Data)",
        demoRows: [
          { label: "ERP GL Master", input: "Demo Advance B (Sundry Cr)", rule: "UNTOUCHED FOREVER", output: "Still Sundry Creditor" },
          { label: "FY 26-27 BS View", input: "Map → Advances to Suppliers", rule: "Side: Current Assets", output: "Shows on Asset Side" },
          { label: "FY 27-28 Setup", input: "Click 'Copy Prev FY'", rule: "One-Click Clone", output: "Saves Hours Each Year" },
        ],
        flow: ["Create Heading", "Map Note & Side", "Save in Postgres", "GL Master Untouched"],
        warning: "IMPORTANT: Mappings are strictly scoped per (tenant, entity, fy_label) — editing FY 26-27 never corrupts FY 25-26.",
        narration: "Aap kisi bhi ledger ko sirf us saal ki balance sheet reporting ke liye Asset ya Liability custom head mein map kar sakte hain; main ERP head bilkul change nahi hota.",
      },
      {
        no: 4,
        title: "Notes to Accounts (1–14+) & Final Mapped Balance Sheet",
        subtitle: "Printable Schedule III PDF + JSON export + MSME & Opening Diff disclosures",
        durationSec: 20,
        topicTag: "Notes 1-14 PDF",
        keywords: ["notes to accounts", "notes 1-14", "msme", "ageing", "pdf", "json", "aoc-4"],
        bullets: [
          "Auto-generates Note 1 (Policies), Notes 2–11 (BS + MSME/Receivable Ageing), Notes 12–13 (P&L), Note 14 (Related Party / Opening Diff), and Notes 15+ (Custom).",
          "Flags Opening Balance Diff, negative stock SKUs, and unposted DRAFT counts transparently.",
          "Export clean PDF (print button) or full JSON payload for CA review / AOC-4 drafting.",
        ],
        demoTitle: "Auto-Generated Note Schedule (Sample Data)",
        demoRows: [
          { label: "Note 5: Trade Pay", input: "MSME ≤45d: ₹80k | >45d: ₹20k", rule: "Sec 43B(h) Ready", output: "MSME-1 Input Exported" },
          { label: "Note 14: Diff/RP", input: "Opening Diff ₹50k Dr", rule: "Honest Disclosure", output: "Audit Note Appended" },
          { label: "Final Output", input: "Mapped BS + Notes 1–14+", rule: "Print / Export JSON", output: "Company Header PDF" },
        ],
        flow: ["Review Notes 1–14+", "Check Opening Diff", "Check Custom Notes", "Print PDF / JSON"],
        narration: "Re-mapping save karte hi Final Mapped Balance Sheet aur Notes 1 se 14+ automatically update ho jate hain aur PDF ya JSON mein export ho sakte hain.",
      },
    ],
  },
  {
    id: "gst",
    shortTitle: "GST (70 Live APIs)",
    title: "Module 7: GST Portal Automation (gstinapi.in v1.2.0)",
    accent: "from-indigo-950 to-[#4c3cce]",
    slides: [
      {
        no: 1,
        title: "OTP Connection & Live Cash / Credit Ledgers",
        subtitle: "Verified against official gstinapi.in OpenAPI v1.2.0 (70 endpoints)",
        durationSec: 22,
        topicTag: "Cash/Credit Ledger",
        keywords: ["gst api", "cash ledger", "credit ledger", "liability ledger", "otp", "notices", "gstinapi"],
        bullets: [
          "Connect any GSTIN via 6-hour GST Portal OTP session using server-side API key.",
          "Pull LIVE Electronic Cash & Credit Ledger balances directly via POST /v1/gstr3b/ledgers.",
          "Honest gap: Full Electronic Liability Ledger history & DRC/ASMT Notices are NOT in v1.2.0 (use direct GSP or Portal JSON).",
        ],
        demoTitle: "Live Portal Ledger Check (Sample Data)",
        demoRows: [
          { label: "Cash Ledger Bal", input: "POST /v1/gstr3b/ledgers", rule: "Supported via API", output: "IGST ₹5,000 | CGST ₹2,000" },
          { label: "Credit Ledger Bal", input: "ITC Electronic Bal", rule: "Compare vs ERP Books", output: "IGST ₹45,000 | CGST ₹12k" },
          { label: "Liability / Notices", input: "Full Stmt / DRC-01", rule: "Not in v1.2.0 Spec", output: "Upload Portal JSON" },
        ],
        flow: ["Connect 6h OTP", "Pull Cash/Credit Bal", "Compare vs Books", "Upload Liability JSON"],
        narration: "GST API key ke through aap Cash Ledger aur Credit Ledger ke live balances seedhe pull kar sakte hain. Liability Ledger full history aur Notices ke liye portal JSON upload ya direct GSP chahiye.",
        ctaLabel: "Open GST Compliances",
        ctaHref: "/?tab=gst",
      },
      {
        no: 2,
        title: "GSTR-1, GSTR-1A, GSTR-2A/2B & GSTR-3B Filing",
        subtitle: "Credit Notes properly netted per Section 34",
        durationSec: 22,
        topicTag: "GSTR-2B & Filing",
        keywords: ["gstr-1", "gstr-1a", "gstr-2a", "gstr-2b", "gstr-3b", "gstr-9", "filing", "evc"],
        bullets: [
          "Full endpoints for GSTR-1 (fetch/save/file), GSTR-1A (amend before 3B), and GSTR-3B (fetch/save/offset/evc-otp/file).",
          "GSTR-3B Table 3.1(a) and Annual GSTR-9 Helper match to the exact paisa (SALES + DN − CN).",
          "Async GSTR-2B reconciliation (/v1/gst/reconcile) + GSTR-2A dynamic fetch across B2B/CDN/ISD/IMPG.",
        ],
        demoTitle: "Exact Paisa Return Match (Sample Data)",
        demoRows: [
          { label: "GSTR-1 Outward", input: "Sales ₹10L − CN ₹1L", rule: "Portal Table 4/9B", output: "Taxable ₹9,00,000.00" },
          { label: "GSTR-3B === 9", input: "Table 3.1(a) Output", rule: "Exact Match @ 18%", output: "GST ₹1,62,000.00" },
          { label: "GSTR-2B Recon", input: "Portal ITC vs Books", rule: "Auto-Match Inv/GSTIN", output: "2B Match / Missing List" },
        ],
        flow: ["Compute Return", "Reconcile 2B", "Save & Preview", "Offset + EVC OTP File"],
        narration: "GSTR-1, 1A, 2A, 2B aur 3B ki preparation, reconciliation aur EVC OTP filing sab ek hi module se connect hai, aur Credit Note strictly net hota hai.",
      },
      {
        no: 3,
        title: "IMS, E-Invoice (IRN) & E-Way Bill Lifecycle",
        subtitle: "Accept/Reject/Pending IMS + IRN-to-EWB, PDF, Consolidated & Reject/Close",
        durationSec: 20,
        topicTag: "IMS & E-Way Bill",
        keywords: ["ims", "e-invoice", "irn", "e-way bill", "ewb", "consolidated", "transporter"],
        bullets: [
          "IMS (POST /v1/ims/fetch|save|reset): Accept, Reject, or keep Pending inward supplier invoices before GSTR-2B.",
          "E-Invoice: Generate IRN, Cancel (<24h), Fetch by IRN (/details) or Document (/by-document).",
          "E-Way Bill: Generate, from-irn, Update Vehicle/Transporter, Extend Validity, PDF, Consolidated, Reject, Close.",
        ],
        demoTitle: "IMS & EWB Flow (Sample Data)",
        demoRows: [
          { label: "IMS Action", input: "Demo Supplier Inv #88", rule: "No Receipt Yet", output: "Mark PENDING" },
          { label: "IRN → EWB", input: "Generate from IRN", rule: "Auto PIN Distance", output: "12-Digit EWB Active" },
          { label: "Vehicle Change", input: "HR00AA0001 → DL00BB0002", rule: "Part-B API Update", output: "PDF Re-Generated" },
        ],
        flow: ["Generate IRN", "EWB from IRN", "Track Transit", "IMS Action"],
        narration: "IMS mein supplier invoice ko Accept/Reject/Pending karne se lekar E-Invoice IRN aur E-Way Bill ki poori lifecycle yahin se manage hoti hai.",
      },
      {
        no: 4,
        title: "Extra Official APIs: Udyam, MCA CIN, HSN, PAN & Watchlists",
        subtitle: "Hidden official v1.2.0 utilities built into Other Utilities",
        durationSec: 18,
        topicTag: "Udyam & Watchlist",
        keywords: ["udyam", "msme", "mca cin", "hsn", "pan to gstin", "watchlist", "webhook"],
        bullets: [
          "GET /v1/udyam/{regNo}: Validate supplier MSME Udyam registration for Section 43B(h).",
          "GET /v1/company/{cin} & /search: Verify corporate CIN/LLP master data live.",
          "GET /v1/hsn/{code}, GET /v1/pan/{pan}/gstins, plus Watchlists & Webhooks for vendor compliance alerts.",
        ],
        demoTitle: "Extra Utility Lookups (Sample Data)",
        demoRows: [
          { label: "Udyam Lookup", input: "UDYAM-MH-00-0000001", rule: "Check MSME Class", output: "Micro / 45-Day Rule" },
          { label: "PAN → GSTINs", input: "AAACA0000A", rule: "Multi-State Check", output: "2 Active GSTINs" },
          { label: "Watchlist Alert", input: "Top 50 Demo Vendors", rule: "Webhook Monitor", output: "Alert on Cancellation" },
        ],
        flow: ["Verify GSTIN/PAN", "Check Udyam/CIN", "Lookup HSN", "Monitor Watchlist"],
        narration: "Documentation ke alawa official v1.2.0 spec ke Udyam, MCA CIN, HSN, PAN-to-GSTIN, Watchlists aur Webhooks bhi ab ERP mein integrated hain.",
      },
    ],
  },
  {
    id: "incometax_tds",
    shortTitle: "IT, 3CD & TDS",
    title: "Module 8: Income Tax (No-API), Form 3CD & TDS / TRACES",
    accent: "from-amber-900 to-rose-800",
    slides: [
      {
        no: 1,
        title: "Income Tax Computation & Sec 32 WDV Depreciation",
        subtitle: "115BAA, <₹400Cr, Firm/LLP 30%, & 115BAC slabs",
        durationSec: 20,
        topicTag: "Income Tax WDV",
        keywords: ["income tax", "wdv", "depreciation", "sec 32", "115baa", "115bac", "43b(h)"],
        bullets: [
          "Defaults cleanly to an active GST/PAN subsidiary (with one-click Switch → button if Non-GST HQ is selected).",
          "Interactive Sec 32 WDV Block table: additions ≥180 days claim full rate; <180 days claim 50% automatically.",
          "Flags Sec 40A(3) cash >₹10k, Sec 40(a)(ia) TDS default, and Sec 43B(h) MSME overdue items.",
        ],
        demoTitle: "WDV Depreciation Demo (Sample Data)",
        demoRows: [
          { label: "Block: Computers (40%)", input: "Opening ₹1,00,000", rule: "Full Year 40%", output: "Dep ₹40,000.00" },
          { label: "Add ≥180d (Jun)", input: "Laptop ₹60,000", rule: "Full Rate 40%", output: "Dep ₹24,000.00" },
          { label: "Add <180d (Dec)", input: "Printer ₹20,000", rule: "Half Rate 20%", output: "Dep ₹4,000.00" },
        ],
        flow: ["Select Subsidiary & AY", "Pick Tax Regime", "Verify WDV Dep", "Review Tax Liability"],
        narration: "Income Tax workspace Sec 32 WDV half-year rule, Sec 40A(3) cash limit aur Sec 43B(h) MSME disallowance ko automatically calculate karta hai.",
        ctaLabel: "Open Income Tax & 3CD",
        ctaHref: "/?tab=statutory",
      },
      {
        no: 2,
        title: "Without Income Tax API Key: What Can You Automate?",
        subtitle: "Zero-API-key official workflows vs Licensed Type-2 ERI",
        durationSec: 20,
        topicTag: "No-API Income Tax",
        keywords: ["no api", "eri", "form 3cd", "json draft", "ais", "26as", "challan 280"],
        bullets: [
          "WITHOUT API Key: In-app Form 3CD JSON Draft export (Clauses 18, 21, 26, 34, 40, 44), ITR prep data, Challan 280 tracking, AIS/26AS PDF upload & recon.",
          "WITH Type-2 ERI License (separate clientId/clientSecret): Live EriLoginService, prefill JSON pull, ItrService /validate & /submit, and EVC.",
          "e-Proceedings / Tax Notices (139(9), 143(2)) require authenticated portal login (no open third-party API).",
        ],
        demoTitle: "Zero-API vs Licensed ERI Matrix (Sample Data)",
        demoRows: [
          { label: "Form 3CD Draft JSON", input: "PAN: AAACA0000A", rule: "No API Needed", output: "Export Offline JSON" },
          { label: "AIS / 26AS Match", input: "Upload Portal PDF", rule: "Local Parser Recon", output: "Mismatch Report" },
          { label: "Direct E-Filing", input: "Type-2 ERI License", rule: "Requires Govt Approval", output: "Future Optional Link" },
        ],
        flow: ["Prepare in ERP", "Add CA Clause Notes", "Export JSON Draft", "Upload / ERI Submit"],
        narration: "Bina Income Tax API key ke bhi Form 3CD JSON Draft, WDV schedules, Challan 280 aur AIS/26AS PDF reconciliation poora automate hota hai.",
      },
      {
        no: 3,
        title: "TDS & TCS Automation (Protean FVU & TRACES)",
        subtitle: "Forms 24Q, 26Q, 27Q & 27EQ + Dual-Track FVU Metadata",
        durationSec: 20,
        topicTag: "TDS FVU",
        keywords: ["tds", "tcs", "fvu", "traces", "24q", "26q", "27q", "csi", "challan 281"],
        bullets: [
          "Dual-track FVU version tracking: v1.1 (Form 138/140/144) & v9.5 (Form 24Q/26Q/27Q).",
          "Generate Protean/TIN-NSDL FVU input .txt files directly from booked Challan 281 & deductee vouchers.",
          "Reconcile TRACES Form 16/16A PDFs, Justification Reports & Sec 194C/194J/194I/194H/194Q/194T exceptions.",
        ],
        demoTitle: "TDS Working & FVU Output (Sample Data)",
        demoRows: [
          { label: "Demo Logistics (194C)", input: "Gross ₹85,000 (Co.)", rule: "Rate 2% • Valid PAN", output: "TDS ₹1,700.00" },
          { label: "Demo CA (194J)", input: "Gross ₹60,000", rule: "Rate 10% • Prof Fee", output: "TDS ₹6,000.00" },
          { label: "Demo Agent (No PAN)", input: "Gross ₹25,000 (194H)", rule: "Sec 206AA 20% Check", output: "Alert: Short Ded!" },
        ],
        flow: ["Book TDS Vouchers", "Pay Challan 281", "Export FVU .txt", "Validate & Upload TRACES"],
        narration: "TDS module Challan 281 aur deductee rows se Protean FVU text file banata hai aur Sec 206AA missing PAN ya short-deduction exceptions turant flag karta hai.",
      },
      {
        no: 4,
        title: "Yearly Schema Versioning (2025-26 → 2026-27+)",
        subtitle: "Stay updated whenever CBDT / GSTN / Protean update return formats",
        durationSec: 16,
        topicTag: "Schema Updates",
        keywords: ["schema", "version", "yearly", "cbdt", "cbic", "protean", "updates"],
        bullets: [
          "Tax slabs, GST 2.0 rates (0%/5%/18%/40% w.e.f. 22-Sep-2025), TCS 206C(1)/394 scrap 2% (01-Apr-2026; 206C(1H) omitted), and FVU versions are tagged per FY.",
          "Regulatory News Panel tracks CBDT, CBIC, Protean, and High Court/ITAT updates live.",
          "Real-only compliance: IRN and E-Way Bill numbers are saved exclusively from authentic IRP/GSP portal responses or explicit user entry.",
        ],
        demoTitle: "FY Schema Version Registry (Sample Data)",
        demoRows: [
          { label: "TDS FVU Track", input: "FY 2026-27", rule: "Dual Track Active", output: "v9.5 & v1.1 Tracked" },
          { label: "Schedule III", input: "Entity Constitution", rule: "FY-Bound Switch", output: "Div I AS / Div II Ind AS" },
          { label: "Return JSON", input: "GSTR / Form 3CD", rule: "Verify Portal Spec", output: "Pre-Upload Check" },
        ],
        flow: ["Monitor News", "Check Schema Ver", "Dry-Run Validate", "Submit on Portal"],
        narration: "Har saal CBDT, GSTN aur Protean ke schema update hone par version tags FY-wise alag maintain hote hain.",
      },
    ],
  },
  {
    id: "epfo_esic_mca",
    shortTitle: "EPFO, ESIC & MCA",
    title: "Module 9: EPFO ECR v2, ESIC Monthly Filing & MCA V3",
    accent: "from-teal-900 to-slate-800",
    slides: [
      {
        no: 1,
        title: "EPFO ECR v2 Exact File Specification (#~# 11 Fields)",
        subtitle: "Plain-text .txt upload format — zero header row",
        durationSec: 20,
        topicTag: "EPFO ECR v2",
        keywords: ["epfo", "ecr", "pf", "uan", "ncp", "11 field", "#~#"],
        bullets: [
          "Delimiter strictly #~# with exactly 11 fields per employee row in fixed order.",
          "Fields: UAN (12d) | Name | Gross Wages | EPF Wages | EPS Wages (cap ₹15k) | EDLI Wages | EE 12% | ER EPS 8.33% | ER Diff 3.67% | NCP Days | Refund of Advances.",
          "Due date: 15th of next month (alerts built into compliance calendar).",
        ],
        demoTitle: "ECR v2 Sample Row (Sample Data)",
        demoRows: [
          { label: "UAN / Name", input: "123456789012 | DEMO EMP A", rule: "12-Digit UAN Check", output: "Fields 1–2 Valid" },
          { label: "Wages (Gross/EPF)", input: "₹18,000 / ₹15,000", rule: "EPS Cap ₹15,000", output: "Fields 3–6 Valid" },
          { label: "PF Line Output", input: "EE ₹1,800 | EPS ₹1,250 | Diff ₹550", rule: "Delimiter: #~#", output: "123456789012#~#DEMO EMP A#~#..." },
        ],
        flow: ["Attendance & NCP", "Run Payroll", "Generate ECR .txt", "Upload EPFO Portal"],
        narration: "EPFO ECR v2 file bina header row ke exact 11 fields aur hash-tilde-hash delimiter mein export hoti hai jise aap seedhe EPFO portal par upload kar sakte hain.",
        ctaLabel: "Open Payroll & Filing",
        ctaHref: "/?tab=payroll",
      },
      {
        no: 2,
        title: "ESIC Monthly Contribution (6-Column Excel/CSV)",
        subtitle: "Zero-day reason codes & exact last working day validation",
        durationSec: 18,
        topicTag: "ESIC 6-Col",
        keywords: ["esic", "esi", "ip number", "reason code", "6 column", "excel"],
        bullets: [
          "Columns: (1) 10-digit IP Number | (2) IP Name | (3) Days Paid | (4) Total Monthly Wages | (5) Zero-Day Reason Code | (6) Last Working Day (DD/MM/YYYY).",
          "Reason codes: 0 Active/Paid, 1 Leave/WOP, 2 Left Service, 3 Retired, 4 Out of Coverage, 5 Expired.",
          "Leave Column 6 blank unless employee exited; upload directly to ESIC employer portal.",
        ],
        demoTitle: "ESIC 6-Column Demo Sheet (Sample Data)",
        demoRows: [
          { label: "DEMO EMP A", input: "IP 1100000001 | 26d | ₹16,000", rule: "Active Worker", output: "Code 0 | LWD Blank" },
          { label: "DEMO EMP B", input: "IP 1100000002 | 0d | ₹0", rule: "Left Service", output: "Code 2 | 30/11/2026" },
          { label: "DEMO EMP C", input: "IP 1100000003 | 0d | ₹0", rule: "On Leave / WOP", output: "Code 1 | LWD Blank" },
        ],
        flow: ["Validate IP Nos", "Round Days Up", "Assign Reason Code", "Upload ESIC Excel"],
        narration: "ESIC monthly return exact 6 columns aur zero-day reason code 0 se 5 validation ke sath generate hoti hai.",
      },
      {
        no: 3,
        title: "MCA V3 Profile-Aware Form Checker",
        subtitle: "Checks exact Companies Act / LLP Act forms based on entity constitution",
        durationSec: 20,
        topicTag: "MCA V3 Forms",
        keywords: ["mca", "v3", "aoc-4", "mgt-7", "dpt-3", "msme-1", "llp form 11", "dir-3 kyc"],
        bullets: [
          "Pvt Ltd / Public Ltd / OPC: AOC-4 / AOC-4 XBRL, MGT-7 / 7A, DPT-3, MSME-1, DIR-3 KYC.",
          "LLP: Form 11 (Annual Return), Form 8 (Statement of Accounts & Solvency), DIR-3 KYC.",
          "Proprietorship / Partnership: MCA AOC-4/MGT-7 marked N/A; focus shifts to IT 3CD / ITR limits.",
        ],
        demoTitle: "Constitution-Aware Applicability (Sample Data)",
        demoRows: [
          { label: "Acme Demo Pvt Ltd", input: "Pvt Ltd (CIN Verified)", rule: "Companies Act 2013", output: "AOC-4, MGT-7, DPT-3" },
          { label: "Beta Demo LLP", input: "LLP (LLPIN Verified)", rule: "LLP Act 2008", output: "Form 11 & Form 8" },
          { label: "Demo Proprietorship", input: "Individual / Prop", rule: "No MCA Filing", output: "Marked N/A" },
        ],
        flow: ["Check Constitution", "Verify CIN Live", "Prep Sch III / Notes", "Portal DSC Filing"],
        narration: "Company ki legal profile ke mutabik MCA V3 checker batata hai ki AOC-4, MGT-7, DPT-3, MSME-1 ya LLP Form 11/8 mein se kaunse forms applicable hain.",
      },
      {
        no: 4,
        title: "MCA V3 Automation Reality (API vs Web Form)",
        subtitle: "100% honest boundary — what works via API vs DSC login",
        durationSec: 18,
        topicTag: "MCA API Reality",
        keywords: ["mca api", "dsc", "web utility", "msme-1", "xbrl"],
        bullets: [
          "NO open public REST API exists for direct write-filing of AOC-4, MGT-7, DPT-3, or MSME-1.",
          "All V3 submissions require authenticated MCA V3 portal login, OTP/MFA, Excel utility uploads, and DSC signing.",
          "Our ERP automates preparation: Schedule III Notes 1–14+, MSME-1 45-day ageing, DPT-3 borrowings & live CIN verification.",
        ],
        demoTitle: "API vs Portal Boundary (Sample Data)",
        demoRows: [
          { label: "Verify CIN Master", input: "GET /v1/company/{cin}", rule: "Via API Key", output: "LIVE READ OK" },
          { label: "MSME >45d Schedule", input: "From /finalization Note 5", rule: "ERP Export", output: "Ready for MSME-1" },
          { label: "Submit AOC-4 / MGT-7", input: "MCA V3 Web + DSC", rule: "No Open Write API", output: "Manual DSC Sign" },
        ],
        flow: ["Prep in /finalization", "Export Tables/PDF", "Fill V3 Web Utility", "Affix DSC & Submit"],
        narration: "MCA V3 mein direct filing ka koi open API nahi hai — isliye hamara ERP live CIN verify aur saari working tables automate karta hai, final submission DSC ke sath portal par hota hai.",
      },
    ],
  },
  {
    id: "recon_ai",
    shortTitle: "Recon, AI & News",
    title: "Module 10: Bank/Ledger Recon, AI Copilot RAG & News",
    accent: "from-sky-900 to-[#4c3cce]",
    slides: [
      {
        no: 1,
        title: "Bank Reconciliation (BRS) & Statement Import",
        subtitle: "Upload bank PDF/CSV → parse → match → stage suspense → user confirms",
        durationSec: 20,
        topicTag: "Bank BRS",
        keywords: ["bank reconciliation", "brs", "bank statement", "pdf", "utr", "suspense"],
        bullets: [
          "Dedicated Cash, Bank & BRS workspace parses major Indian bank PDF/CSV statements.",
          "Matches existing Payment/Receipt/Contra entries and isolates unmatched items in suspense.",
          "Human confirms final postings — BRS matching learns party rules from verified approvals.",
        ],
        demoTitle: "Bank Statement Match Demo (Sample Data)",
        demoRows: [
          { label: "UTR #DEMO001", input: "Bank Cr ₹1,00,000 (10-Nov)", rule: "Books Receipt ₹1,00,000", output: "AUTO MATCHED" },
          { label: "UTR #DEMO002", input: "Bank Dr ₹18,500 (12-Nov)", rule: "No Entry in Books", output: "Yellow Suspense Draft" },
          { label: "Bank Charge", input: "Bank Dr ₹295.00 (15-Nov)", rule: "Suggest Bank Charges", output: "User Confirms" },
        ],
        flow: ["Upload Bank PDF/CSV", "Auto-Match UTR/Amt", "Review Suspense", "Confirm BRS"],
        narration: "Bank PDF ya CSV upload karte hi UTR aur amount match karke unmatched entries ko yellow suspense draft mein dikhaya jata hai.",
        ctaLabel: "Open Cash, Bank & BRS",
        ctaHref: "/?tab=bank",
      },
      {
        no: 2,
        title: "Party Ledger Reconciliation",
        subtitle: "Import supplier/customer ledger & highlight invoice/amount differences",
        durationSec: 18,
        topicTag: "Ledger Recon",
        keywords: ["ledger reconciliation", "party statement", "vendor recon", "difference"],
        bullets: [
          "Compare external vendor/buyer statements directly against ERP PostgreSQL ledger.",
          "Highlights missing invoices, TDS deduction timing gaps, and debit/credit note differences.",
          "Supports cross-company party reconciliation via Group of Company tag.",
        ],
        demoTitle: "Party Statement Gap Check (Sample Data)",
        demoRows: [
          { label: "Demo Vendor Statement", input: "Closing Cr ₹2,10,000", rule: "External Party Copy", output: "3 Invoices Listed" },
          { label: "ERP Book Ledger", input: "Closing Cr ₹2,00,000", rule: "Internal Books", output: "Gap: ₹10,000.00" },
          { label: "Root Cause", input: "TDS 194J Not Booked", rule: "Reconcile Alert", output: "Suggest Adj Journal" },
        ],
        flow: ["Import Party Ledger", "Normalize Inv #", "Isolate Diffs", "Post Adj Entry"],
        narration: "Party ledger import karke aap Vendor ya Customer ke statement ko apni books se match karke missing bill ya TDS gap pakad sakte hain.",
      },
      {
        no: 3,
        title: "Multi-Lingual AI Copilot (RAG + Live DB Facts)",
        subtitle: "Ask in Hindi, Hinglish, English — grounded in PostgreSQL + Ollama LLMs",
        durationSec: 20,
        topicTag: "AI Copilot",
        keywords: ["chatbot", "ai copilot", "rag", "ollama", "hindi", "hinglish", "ml stack"],
        bullets: [
          "Compact bottom-right Ask AI pill stays out of the way of tables & Apply buttons.",
          "Answers using live PostgreSQL facts (verified badges) + local Ollama synthesis.",
          "Honest ML stack: live TypeScript scoring + ml_model_registry + Tesseract OCR + Ollama, with optional Python TF archive tensors & offline PyTorch JSONL export.",
        ],
        demoTitle: "Verified Copilot Query Demo (Sample Data)",
        demoRows: [
          { label: "Query (Hinglish)", input: "'Alpha Group ka lena-dena batao'", rule: "Live SQL Lookup", output: "Net ₹2,00,000 Dr" },
          { label: "Query (English)", input: "'Is Debit = Credit balanced?'", rule: "Invariant Check", output: "Diff ₹0.00 (OK)" },
          { label: "Immutability", input: "'Edit posted bill #D-101'", rule: "Safety Block", output: "Refused • User Only" },
        ],
        flow: ["User Prompt", "RAG + SQL Facts", "Ollama Synthesis", "Verified Answer"],
        narration: "AI Copilot Hindi, Hinglish ya English mein live PostgreSQL facts se verified jawab deta hai aur koi bhi posted entry khud edit nahi karta.",
      },
      {
        no: 4,
        title: "Live Regulatory News & Continuous Verification",
        subtitle: "Track portal changes, court rulings & notifications on Dashboard",
        durationSec: 18,
        topicTag: "Regulatory News",
        keywords: ["news", "rss", "taxguru", "cbdt", "cbic", "mca", "court law", "itat"],
        bullets: [
          "Live TaxGuru RSS feed (clean HTML decoding) categorizes GST, IT, TDS, Customs, MCA & Court Law.",
          "Known feed gaps are shown transparently (no fake or fabricated headlines).",
          "Regulation Auditor cross-checks compliance rules continuously across domain models.",
        ],
        demoTitle: "News Filter Categories (Sample Data)",
        demoRows: [
          { label: "GST & Portal", input: "CBIC / GSTN Advisories", rule: "Live RSS Tag", output: "Quick Summary Card" },
          { label: "Income Tax / TDS", input: "CBDT / Protean FVU", rule: "Live RSS Tag", output: "Schema Change Alerts" },
          { label: "Court Law / MCA", input: "High Court / ITAT / V3", rule: "Live RSS Tag", output: "Case Reference Links" },
        ],
        flow: ["Fetch Live RSS", "Auto-Tag Category", "Filter on Dashboard", "Apply Rule Check"],
        narration: "Dashboard par Live Regulatory News panel GST, Income Tax, TDS, MCA aur Court Law ke latest updates category-wise dikhata hai. Academy ke is full walkthrough ko dekhne ke liye dhanyawad!",
      },
    ],
  },
];

function fmtTime(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

export function ErpGuideDeck({
  initialModuleId,
  initialTopic,
}: {
  initialModuleId?: string;
  initialTopic?: string;
}) {
  const { flatSlides, totalDurationSec, moduleMeta } = useMemo(() => {
    let cursor = 0;
    const list: FlatSlide[] = [];
    const meta: Array<{ id: string; startIdx: number; startSec: number; durationSec: number }> = [];
    MODULE_DECKS.forEach((mod, mIdx) => {
      const mStartIdx = list.length;
      const mStartSec = cursor;
      mod.slides.forEach((sl, sIdx) => {
        list.push({
          flatIdx: list.length,
          moduleIdx: mIdx,
          localIdx: sIdx,
          module: mod,
          slide: sl,
          startSec: cursor,
          endSec: cursor + sl.durationSec,
        });
        cursor += sl.durationSec;
      });
      meta.push({
        id: mod.id,
        startIdx: mStartIdx,
        startSec: mStartSec,
        durationSec: cursor - mStartSec,
      });
    });
    return { flatSlides: list, totalDurationSec: cursor, moduleMeta: meta };
  }, []);

  const initialIdx = useMemo(() => {
    if (initialTopic) {
      const q = initialTopic.trim().toLowerCase();
      const hit = flatSlides.find(
        (fs) =>
          fs.slide.topicTag.toLowerCase().includes(q) ||
          fs.slide.title.toLowerCase().includes(q) ||
          fs.slide.keywords.some((k) => k.toLowerCase().includes(q))
      );
      if (hit) return hit.flatIdx;
    }
    if (initialModuleId) {
      const m = moduleMeta.find((x) => x.id === initialModuleId);
      if (m) return m.startIdx;
    }
    return 0;
  }, [flatSlides, moduleMeta, initialModuleId, initialTopic]);

  const [elapsedSec, setElapsedSec] = useState<number>(() => flatSlides[initialIdx]?.startSec ?? 0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<number>(1);
  const [voiceOn, setVoiceOn] = useState(true);
  const [voiceLang, setVoiceLang] = useState<"hi-IN" | "en-IN">("hi-IN");
  const [topicQuery, setTopicQuery] = useState(initialTopic ?? "");
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [qaInput, setQaInput] = useState("");
  const [qaAnswer, setQaAnswer] = useState<{
    question: string;
    answer: string;
    flatIdx: number;
    timeLabel: string;
    topicTag: string;
    modelBadge?: string;
  } | null>(null);
  const [qaBusy, setQaBusy] = useState(false);
  const [micListening, setMicListening] = useState(false);
  const lastSpokenIdxRef = useRef<number>(-1);

  const currentItem = useMemo(() => {
    const found = flatSlides.find((fs) => elapsedSec >= fs.startSec && elapsedSec < fs.endSec);
    return found ?? flatSlides[flatSlides.length - 1];
  }, [flatSlides, elapsedSec]);

  const deck = currentItem.module;
  const slide = currentItem.slide;
  const slideElapsed = Math.max(0, Math.min(slide.durationSec, elapsedSec - currentItem.startSec));
  const slidePct = slide.durationSec > 0 ? Math.min(100, (slideElapsed / slide.durationSec) * 100) : 0;
  const globalPct = totalDurationSec > 0 ? Math.min(100, (elapsedSec / totalDurationSec) * 100) : 0;

  const stopSpeech = useCallback(() => {
    if (typeof window !== "undefined" && "speechSynthesis" in window) {
      try {
        window.speechSynthesis.cancel();
      } catch {
        // ignore unsupported speech cancel errors
      }
    }
  }, []);

  const speakSlide = useCallback(
    (text: string) => {
      if (typeof window === "undefined" || !("speechSynthesis" in window)) return;
      try {
        window.speechSynthesis.cancel();
        const utter = new SpeechSynthesisUtterance(text);
        const voices = window.speechSynthesis.getVoices?.() ?? [];
        const preferred =
          voices.find((v) => v.lang.toLowerCase() === voiceLang.toLowerCase()) ||
          voices.find((v) => v.lang.toLowerCase().startsWith(voiceLang.slice(0, 2).toLowerCase())) ||
          voices.find((v) => /india|hindi|en-in|hi-in/i.test(`${v.name} ${v.lang}`));
        if (preferred) utter.voice = preferred;
        utter.lang = voiceLang;
        utter.rate = Math.max(0.75, Math.min(1.8, speed));
        utter.pitch = 1.0;
        window.speechSynthesis.speak(utter);
      } catch {
        // gracefully ignore browser TTS errors
      }
    },
    [speed, voiceLang]
  );

  const jumpToFlatIdx = useCallback(
    (idx: number) => {
      const clamped = Math.max(0, Math.min(flatSlides.length - 1, idx));
      setElapsedSec(flatSlides[clamped].startSec);
      lastSpokenIdxRef.current = -1;
    },
    [flatSlides]
  );

  // Smooth video playhead ticker
  useEffect(() => {
    if (!playing) return;
    const id = window.setInterval(() => {
      setElapsedSec((prev) => {
        const next = prev + 0.25 * speed;
        if (next >= totalDurationSec) {
          setPlaying(false);
          return totalDurationSec - 0.01;
        }
        return next;
      });
    }, 250);
    return () => window.clearInterval(id);
  }, [playing, speed, totalDurationSec]);

  // Trigger optional browser narration cleanly on slide change while Voice is enabled
  useEffect(() => {
    if (!voiceOn || !playing) {
      if (!playing) stopSpeech();
      return;
    }
    if (lastSpokenIdxRef.current !== currentItem.flatIdx) {
      lastSpokenIdxRef.current = currentItem.flatIdx;
      speakSlide(`${slide.title}. ${slide.narration}`);
    }
  }, [voiceOn, playing, currentItem.flatIdx, slide.title, slide.narration, speakSlide, stopSpeech]);

  useEffect(() => {
    return () => stopSpeech();
  }, [stopSpeech]);

  // Keyboard shortcuts (ignored while typing inside topic search input)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.key === "ArrowRight") jumpToFlatIdx(currentItem.flatIdx + 1);
      else if (e.key === "ArrowLeft") jumpToFlatIdx(currentItem.flatIdx - 1);
      else if (e.key === " ") {
        e.preventDefault();
        setPlaying((v) => !v);
      } else if (e.key.toLowerCase() === "m") {
        setVoiceOn((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [currentItem.flatIdx, jumpToFlatIdx]);

  const featuredTags = useMemo(
    () => [
      "Opening Diff",
      "Group of Company",
      "Override GST",
      "Handwritten OCR",
      "Dual Anomaly",
      "Multi-Invoice Split",
      "4-Level Drill",
      "Cash & Funds Flow",
      "Stock Matrix",
      "TB Parent Mapping",
      "Cash/Credit Ledger",
      "GSTR-2B & Filing",
      "IMS & E-Way Bill",
      "No-API Income Tax",
      "TDS FVU",
      "EPFO ECR v2",
      "ESIC 6-Col",
      "MCA V3 Forms",
      "Bank BRS",
      "Ledger Recon",
      "AI Copilot",
    ],
    []
  );

  const filteredChapters = useMemo(() => {
    const q = (selectedTag ?? topicQuery).trim().toLowerCase();
    if (!q) return flatSlides;
    return flatSlides.filter(
      (fs) =>
        fs.slide.topicTag.toLowerCase().includes(q) ||
        fs.slide.title.toLowerCase().includes(q) ||
        fs.slide.subtitle.toLowerCase().includes(q) ||
        fs.module.shortTitle.toLowerCase().includes(q) ||
        fs.slide.keywords.some((k) => k.toLowerCase().includes(q))
    );
  }, [flatSlides, selectedTag, topicQuery]);

  const handleScrubClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    setElapsedSec(ratio * totalDurationSec);
    lastSpokenIdxRef.current = -1;
  };

  // Interactive Academy Voice Q&A matcher (100% client-side, instant, zero API latency, dummy-data safe)
  const answerAcademyQuestion = useCallback(
    (rawQ: string) => {
      const q = rawQ.trim();
      if (!q) return;
      const lower = q.toLowerCase();

      // Hinglish & domain synonym expansion
      const synonymGroups: Array<[RegExp, string[]]> = [
        [/\b(dozen|darjan|doz|gross|gros|grs|kg|kgs|pcs|piece|unit|convert|conversion|scientific|sqft|inch)\b/i, ["stock", "units", "alt", "unit", "matrix"]],
        [/\b(fark|diff|difference|opening|match|balance\s*sheet|bs|tb)\b/i, ["opening", "difference", "trial", "balance"]],
        [/\b(split|multi|batch|handwritten|photo|scan|excel|xlsx|pdf)\b/i, ["multi-invoice", "split", "ocr", "handwritten"]],
        [/\b(tds|tcs|fvu|traces|24q|26q|challan\s*281)\b/i, ["tds", "fvu", "traces"]],
        [/\b(epf|epfo|pf|ecr|uan|ncp)\b/i, ["epfo", "ecr", "uan"]],
        [/\b(esi|esic|ip\s*number)\b/i, ["esic", "reason", "code"]],
        [/\b(mca|aoc|mgt|dpt|msme|llp|cin)\b/i, ["mca", "v3", "aoc-4"]],
        [/\b(credit\s*ledger|cash\s*ledger|liability|notice|gst\s*api|otp)\b/i, ["cash", "credit", "ledger", "gst", "api"]],
        [/\b(2b|2a|3b|gstr|ims|irn|eway|e-way)\b/i, ["gstr-2b", "ims", "e-way", "filing"]],
        [/\b(bank|brs|statement|utr|suspense)\b/i, ["bank", "brs", "statement"]],
        [/\b(lena|dena|group\s*of\s*company|related|consolidation)\b/i, ["group", "company", "lena", "dena"]],
        [/\b(finalization|notes|schedule|mapping|primary\s*parent)\b/i, ["finalization", "parent", "mapping", "notes"]],
        [/\b(ai|lock|draft|yellow|confirm|change|modify|immutable)\b/i, ["yellow", "staging", "draft", "immutability"]],
      ];
      const expandedTokens = new Set(
        lower
          .replace(/[^a-z0-9\s\-]/g, " ")
          .split(/\s+/)
          .filter((t) => t.length >= 2)
      );
      for (const [re, words] of synonymGroups) {
        if (re.test(lower)) words.forEach((w) => expandedTokens.add(w));
      }

      let best = flatSlides[0];
      let bestScore = -1;
      for (const fs of flatSlides) {
        const hay = `${fs.slide.title} ${fs.slide.subtitle} ${fs.slide.topicTag} ${fs.slide.keywords.join(" ")} ${fs.slide.bullets.join(" ")} ${fs.slide.narration}`.toLowerCase();
        let score = 0;
        for (const tok of expandedTokens) {
          if (fs.slide.topicTag.toLowerCase().includes(tok)) score += 6;
          else if (fs.slide.title.toLowerCase().includes(tok)) score += 4;
          else if (fs.slide.keywords.some((k) => k.toLowerCase().includes(tok))) score += 3;
          else if (hay.includes(tok)) score += 1;
        }
        if (score > bestScore) {
          bestScore = score;
          best = fs;
        }
      }

      // Build crisp spoken answer grounded strictly in slide rules + scientific unit rule
      let spokenAnswer = `${best.slide.title}. ${best.slide.narration} Key steps: ${best.slide.flow.join(", ")}.`;
      if (/dozen|darjan|doz|gross|kg|pcs|unit|convert/i.test(lower)) {
        spokenAnswer =
          "Global Scientific & Dual-Unit Rule: 1 Dozen = 12 PCS, 1 Gross = 12 Dozen = 144 PCS. Agar item DOZ mein bana hai aur aap 1 PCS dalte hain, to system auto 0.0833 DOZ deduct karta hai. PCS aur KGS jaise dual-unit items mein configured ya historical average ratio se dono units automatically adjust hote hain.";
      } else if (/liability\s*ledger|notice|drc|asmt/i.test(lower)) {
        spokenAnswer =
          "GST API key v1.2.0 se Cash aur Credit Ledger balances live pull hote hain (POST /v1/gstr3b/ledgers). Full Electronic Liability Ledger statement aur DRC/ASMT notices v1.2.0 API mein nahi hain — iske liye Portal JSON upload ya direct GSP chahiye.";
      } else if (/no.?api|income\s*tax|without\s*api/i.test(lower)) {
        spokenAnswer =
          "Bina Income Tax API key ke aap Form 3CD Draft JSON, WDV Depreciation, Challan 280 tracking aur AIS/26AS PDF reconciliation poora automate kar sakte hain. Live portal submit ke liye Type-2 ERI license alag se lagta hai.";
      }

      setPlaying(false);
      jumpToFlatIdx(best.flatIdx);
      setQaAnswer({
        question: q,
        answer: spokenAnswer,
        flatIdx: best.flatIdx,
        timeLabel: fmtTime(best.startSec),
        topicTag: best.slide.topicTag,
        modelBadge: "academy_qa_ml (Instant)",
      });
      if (voiceOn) {
        lastSpokenIdxRef.current = best.flatIdx;
        speakSlide(spokenAnswer);
      }

      // Enhance via server-side `academy_qa_ml` (Ollama synthesis + ml_model_registry telemetry)
      setQaBusy(true);
      void fetch("/api/ml/academy-qa", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: q,
          lang: voiceLang,
          topics: flatSlides.map((fs) => ({
            flatIdx: fs.flatIdx,
            topicTag: fs.slide.topicTag,
            title: fs.slide.title,
            subtitle: fs.slide.subtitle,
            bullets: fs.slide.bullets,
            narration: fs.slide.narration,
            timeLabel: fmtTime(fs.startSec),
            keywords: fs.slide.keywords,
          })),
        }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((ml) => {
          if (!ml?.ok || !ml.answer) return;
          if (typeof ml.flatIdx === "number" && ml.flatIdx !== best.flatIdx) {
            jumpToFlatIdx(ml.flatIdx);
          }
          setQaAnswer({
            question: q,
            answer: String(ml.answer),
            flatIdx: typeof ml.flatIdx === "number" ? ml.flatIdx : best.flatIdx,
            timeLabel: String(ml.timeLabel || fmtTime(best.startSec)),
            topicTag: String(ml.topicTag || best.slide.topicTag),
            modelBadge: `${ml.modelKey} • ${ml.synthesisMode} (${ml.confidence}%)`,
          });
          if (voiceOn && ml.synthesisMode === "OLLAMA_LOCAL_LLM") {
            speakSlide(String(ml.answer));
          }
        })
        .catch(() => {
          // instant deterministic answer already displayed & spoken
        })
        .finally(() => setQaBusy(false));
    },
    [flatSlides, jumpToFlatIdx, speakSlide, voiceLang, voiceOn]
  );

  const handleVoiceMic = () => {
    if (typeof window === "undefined") return;
    const w = window as unknown as {
      SpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        maxAlternatives: number;
        onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
      webkitSpeechRecognition?: new () => {
        lang: string;
        interimResults: boolean;
        maxAlternatives: number;
        onresult: ((ev: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
        onerror: (() => void) | null;
        onend: (() => void) | null;
        start: () => void;
        stop: () => void;
      };
    };
    const Rec = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Rec) {
      setQaAnswer({
        question: "Voice Input",
        answer: "Browser voice microphone is not supported in this browser — type your question above and the Voice Assistant will speak the answer and jump to the exact timestamp!",
        flatIdx: currentItem.flatIdx,
        timeLabel: fmtTime(currentItem.startSec),
        topicTag: currentItem.slide.topicTag,
      });
      return;
    }
    const rec = new Rec();
    rec.lang = voiceLang;
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    setMicListening(true);
    rec.onresult = (ev) => {
      const text = ev.results?.[0]?.[0]?.transcript || "";
      setQaInput(text);
      setMicListening(false);
      if (text) answerAcademyQuestion(text);
    };
    rec.onerror = () => setMicListening(false);
    rec.onend = () => setMicListening(false);
    try {
      rec.start();
    } catch {
      setMicListening(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-950 text-white flex flex-col">
      {/* Top Academy Bar */}
      <header className="px-4 py-2.5 border-b border-white/10 bg-[#1c1f2e] flex flex-wrap items-center justify-between gap-2 text-xs print:hidden">
        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            href="/"
            className="inline-flex items-center gap-1 rounded-lg bg-white/10 hover:bg-white/20 px-2.5 py-1.5 font-semibold"
          >
            <ArrowLeft className="h-3.5 w-3.5" /> Home / Dashboard
          </Link>
          <div className="flex items-center gap-2 font-bold">
            <Presentation className="h-4 w-4 text-emerald-300" />
            <span>EasyAccount ERP Video PPT Academy</span>
            <span className="rounded-full bg-emerald-500/20 border border-emerald-400/30 px-2 py-0.5 text-[10px] font-mono text-emerald-200">
              {MODULE_DECKS.length} Modules • {flatSlides.length} Topics • {fmtTime(totalDurationSec)}
            </span>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span
            className="rounded-full bg-emerald-500/15 border border-emerald-400/40 px-2.5 py-1 text-[10px] font-mono font-bold text-emerald-200"
            title={`Auto-synced via npm run refresh:tutorials at ${tutorialManifest.generatedAt}`}
          >
            AUTO-SYNCED: {tutorialManifest.liveCodebaseStats.apiRoutes} APIs • {tutorialManifest.liveCodebaseStats.invoiceTemplates} Templates
          </span>
          <span className="rounded-full bg-amber-500/20 border border-amber-300/40 px-2.5 py-1 text-[10px] font-mono font-bold text-amber-200">
            SAMPLE DATA DEMO
          </span>
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1 rounded-lg border border-white/20 bg-white/5 hover:bg-white/10 px-2.5 py-1.5 font-semibold"
          >
            <Printer className="h-3.5 w-3.5" /> Print / PDF
          </button>
        </div>
      </header>

      {/* Topic Search & Tag Jump Bar */}
      <div className="border-b border-white/10 bg-slate-900/90 px-4 py-2.5 print:hidden">
        <div className="max-w-[1600px] mx-auto space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 min-w-[240px] max-w-md">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={topicQuery}
                onChange={(e) => {
                  setTopicQuery(e.target.value);
                  setSelectedTag(null);
                }}
                placeholder="Topic seekho... (e.g. TDS FVU, Opening Diff, GSTR-2B, Bank BRS, ECR v2)"
                className="w-full rounded-lg border border-white/15 bg-slate-950 pl-8 pr-3 py-1.5 text-xs text-white placeholder:text-slate-400 focus:outline-none focus:border-indigo-400"
              />
            </div>
            {(selectedTag || topicQuery) && (
              <button
                type="button"
                onClick={() => {
                  setSelectedTag(null);
                  setTopicQuery("");
                }}
                className="rounded-lg border border-white/15 bg-white/5 hover:bg-white/15 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200"
              >
                Clear Filter ({filteredChapters.length})
              </button>
            )}
            <div className="text-[11px] text-slate-400 font-mono ml-auto hidden sm:block">
              Click any topic tag below to jump directly to its video timestamp
            </div>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {featuredTags.map((tag) => {
              const active = selectedTag === tag;
              const target = flatSlides.find((fs) => fs.slide.topicTag === tag);
              return (
                <button
                  key={tag}
                  type="button"
                  onClick={() => {
                    if (active) {
                      setSelectedTag(null);
                    } else {
                      setSelectedTag(tag);
                      setTopicQuery("");
                      if (target) jumpToFlatIdx(target.flatIdx);
                    }
                  }}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-semibold border transition ${
                    active
                      ? "bg-emerald-500 text-slate-950 border-emerald-300 font-bold"
                      : "bg-white/5 text-slate-200 border-white/10 hover:bg-[#4c3cce]/60 hover:border-indigo-400/50"
                  }`}
                >
                  <Tag className="h-2.5 w-2.5" />
                  <span>{tag}</span>
                  {target && (
                    <span className={`font-mono ${active ? "text-slate-900" : "text-emerald-300"}`}>
                      {fmtTime(target.startSec)}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* Main Layout: Left Timestamped Chapters Sidebar + Right Video Stage */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-[310px_minmax(0,1fr)] max-w-[1600px] w-full mx-auto">
        {/* Timestamped Modules & Video Chapter Index */}
        <aside className="border-r border-white/10 bg-slate-900/70 p-3 space-y-3 overflow-y-auto max-h-[calc(100vh-140px)] print:hidden">
          <div className="space-y-1">
            <div className="px-2 text-[10px] font-bold uppercase tracking-wider text-indigo-300 flex items-center gap-1.5">
              <BookOpen className="h-3.5 w-3.5" /> Modules ({MODULE_DECKS.length})
            </div>
            <div className="grid grid-cols-2 gap-1">
              {MODULE_DECKS.map((m, idx) => {
                const meta = moduleMeta[idx];
                const isCur = idx === currentItem.moduleIdx;
                return (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => jumpToFlatIdx(meta.startIdx)}
                    className={`text-left rounded-lg px-2 py-1.5 text-[10px] transition border ${
                      isCur
                        ? "bg-[#4c3cce] border-indigo-400 text-white font-bold"
                        : "bg-white/5 border-white/5 text-slate-300 hover:bg-white/10"
                    }`}
                  >
                    <div className="truncate">{idx + 1}. {m.shortTitle}</div>
                    <div className="font-mono text-[9px] text-emerald-300 mt-0.5">
                      {fmtTime(meta.startSec)} • {fmtTime(meta.durationSec)}
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-1">
            <div className="px-2 text-[10px] font-bold uppercase tracking-wider text-emerald-300 flex items-center justify-between">
              <span className="flex items-center gap-1">
                <Clock className="h-3.5 w-3.5" /> Video Chapters ({filteredChapters.length})
              </span>
              <span className="font-mono text-slate-400">MM:SS</span>
            </div>
            <div className="space-y-1">
              {filteredChapters.length === 0 ? (
                <div className="rounded-lg border border-white/10 bg-black/20 p-3 text-[11px] text-slate-400 text-center">
                  No matching topic tag found. Clear search to view all {flatSlides.length} chapters.
                </div>
              ) : (
                filteredChapters.map((fs) => {
                  const isActive = fs.flatIdx === currentItem.flatIdx;
                  return (
                    <button
                      key={fs.flatIdx}
                      type="button"
                      onClick={() => jumpToFlatIdx(fs.flatIdx)}
                      className={`w-full text-left rounded-lg px-2.5 py-2 text-[11px] transition border flex items-start gap-2 ${
                        isActive
                          ? "bg-emerald-500/20 border-emerald-400/50 text-white font-semibold"
                          : "bg-white/5 border-white/5 text-slate-300 hover:bg-white/10"
                      }`}
                    >
                      <span className={`font-mono text-[10px] px-1.5 py-0.5 rounded shrink-0 ${
                        isActive ? "bg-emerald-400 text-slate-950 font-bold" : "bg-black/40 text-emerald-300"
                      }`}>
                        {fmtTime(fs.startSec)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="truncate">{fs.slide.title}</div>
                        <div className="flex items-center gap-1.5 mt-0.5 text-[9px] text-slate-400">
                          <span className="rounded bg-white/10 px-1.5 py-0.5 text-indigo-200">{fs.slide.topicTag}</span>
                          <span>M{fs.moduleIdx + 1}.{fs.localIdx + 1}</span>
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </aside>

        {/* Cinema Video Presentation Stage */}
        <main className="p-3 sm:p-6 flex flex-col gap-3 min-w-0">
          <div className="w-full rounded-2xl border border-white/15 bg-black shadow-2xl overflow-hidden flex flex-col">
            {/* Video Frame Top Progress Indicator (Per-Slide) */}
            <div className="h-1 bg-white/10 w-full print:hidden">
              <div
                className="h-full bg-emerald-400 transition-[width] duration-200"
                style={{ width: `${slidePct}%` }}
              />
            </div>

            {/* 16:9 Cinema Slide Frame */}
            <div className={`bg-gradient-to-br ${deck.accent} p-5 sm:p-8 space-y-4 min-h-[470px] flex flex-col justify-between`}>
              <div className="space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-full bg-white/15 border border-white/20 px-3 py-1 text-[10px] font-mono font-bold tracking-wide">
                      {deck.title} • {currentItem.localIdx + 1}/{deck.slides.length}
                    </span>
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-400/20 border border-emerald-300/40 px-2.5 py-1 text-[10px] font-bold text-emerald-200">
                      <Tag className="h-3 w-3" /> {slide.topicTag}
                    </span>
                  </div>
                  <div className="flex items-center gap-2 text-[10px] font-mono text-white/80">
                    <span className="rounded bg-black/40 px-2 py-0.5 text-amber-200 font-bold">
                      SAMPLE DATA ONLY
                    </span>
                    <span>
                      {fmtTime(currentItem.startSec)} – {fmtTime(currentItem.endSec)}
                    </span>
                  </div>
                </div>

                <div>
                  <h1 className="text-xl sm:text-3xl font-extrabold leading-tight tracking-tight">{slide.title}</h1>
                  <p className="mt-1 text-xs sm:text-sm text-white/85">{slide.subtitle}</p>
                </div>

                {/* Animated Workflow Pipeline Strip */}
                <div className="flex flex-wrap items-center gap-1.5">
                  {slide.flow.map((step, i) => (
                    <div key={step} className="flex items-center gap-1.5">
                      <div
                        className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                          playing && Math.floor((slidePct / 100) * slide.flow.length) === i
                            ? "bg-emerald-400 text-slate-950 border-emerald-200 shadow-lg"
                            : "bg-black/30 border-white/20 text-white"
                        }`}
                      >
                        {i + 1}. {step}
                      </div>
                      {i < slide.flow.length - 1 && <span className="text-emerald-300 font-bold text-xs">→</span>}
                    </div>
                  ))}
                </div>

                {/* Split Frame: Bullet Rules (Left) + Distinct Module UI Mockup & Demo Table (Right) */}
                <div className="grid grid-cols-1 xl:grid-cols-[1.02fr_1.08fr] gap-4 items-start">
                  <ul className="space-y-2 text-xs sm:text-sm text-white/95">
                    {slide.bullets.map((b, i) => (
                      <li
                        key={i}
                        className="flex items-start gap-2.5 bg-black/25 border border-white/10 rounded-xl px-3.5 py-2.5"
                      >
                        <span className="mt-0.5 h-5 w-5 rounded-full bg-emerald-400/25 border border-emerald-300/40 text-emerald-200 text-[11px] font-bold flex items-center justify-center shrink-0">
                          {i + 1}
                        </span>
                        <span>{b}</span>
                      </li>
                    ))}
                  </ul>

                  <div className="space-y-3">
                    <TutorialModulePreview
                      moduleId={deck.id}
                      slideIdx={currentItem.localIdx}
                      activeStepIdx={Math.floor((slidePct / 100) * 3)}
                    />
                    <div className="rounded-xl border border-indigo-200/30 bg-slate-950/75 overflow-hidden shadow-lg">
                    <div className="px-3 py-2 bg-black/50 border-b border-white/10 flex items-center justify-between text-[10px] font-bold uppercase tracking-wide">
                      <span className="text-emerald-300">{slide.demoTitle}</span>
                      <span className="text-amber-300 font-mono">SYNTHETIC DEMO</span>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-[11px] text-left">
                        <thead className="bg-white/5 text-slate-300 border-b border-white/10">
                          <tr>
                            <th className="px-2.5 py-1.5 font-semibold">Step / Item</th>
                            <th className="px-2.5 py-1.5 font-semibold">Input</th>
                            <th className="px-2.5 py-1.5 font-semibold">Rule</th>
                            <th className="px-2.5 py-1.5 font-semibold text-emerald-300">Output</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-white/10 font-mono text-[10px]">
                          {slide.demoRows.map((row) => (
                            <tr key={row.label} className="hover:bg-white/5">
                              <td className="px-2.5 py-2 font-sans font-semibold text-white">{row.label}</td>
                              <td className="px-2.5 py-2 text-slate-200">{row.input}</td>
                              <td className="px-2.5 py-2 text-indigo-200">{row.rule}</td>
                              <td className="px-2.5 py-2 text-emerald-300 font-bold">{row.output}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                  </div>
                </div>

                {slide.warning && (
                  <div className="rounded-xl bg-amber-500/20 border border-amber-300/40 px-3.5 py-2 text-xs font-semibold text-amber-100">
                    {slide.warning}
                  </div>
                )}
              </div>

              {/* Video Subtitle / Caption Overlay */}
              <div className="rounded-xl bg-black/60 border border-white/15 px-4 py-2.5 flex items-start justify-between gap-3">
                <div className="flex items-start gap-2 text-xs sm:text-sm text-emerald-100">
                  <Volume2 className="h-4 w-4 shrink-0 mt-0.5 text-emerald-300" />
                  <div>
                    <span className="text-[10px] font-mono uppercase text-emerald-300 mr-2">CC</span>
                    {slide.narration}
                  </div>
                </div>
                {slide.ctaHref && (
                  <a
                    href={slide.ctaHref}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-500 hover:bg-emerald-400 text-slate-950 px-3 py-1.5 text-[11px] font-extrabold shrink-0 print:hidden"
                  >
                    {slide.ctaLabel} <ExternalLink className="h-3 w-3" />
                  </a>
                )}
              </div>
            </div>

            {/* Video Player Scrubber & Control Bar */}
            <div className="bg-[#121520] border-t border-white/10 px-4 py-3 space-y-2.5 print:hidden">
              {/* Clickable Global Timeline Scrubber with Module Markers */}
              <div
                onClick={handleScrubClick}
                role="slider"
                aria-label="Academy video timeline scrubber"
                aria-valuemin={0}
                aria-valuemax={totalDurationSec}
                aria-valuenow={Math.floor(elapsedSec)}
                tabIndex={0}
                className="relative h-2.5 w-full rounded-full bg-white/15 cursor-pointer group"
              >
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#4c3cce] via-indigo-400 to-emerald-400 transition-[width] duration-150"
                  style={{ width: `${globalPct}%` }}
                />
                {moduleMeta.map((m, idx) => (
                  <div
                    key={m.id}
                    title={`Module ${idx + 1} (${fmtTime(m.startSec)})`}
                    className="absolute top-0 bottom-0 w-0.5 bg-black/80"
                    style={{ left: `${(m.startSec / totalDurationSec) * 100}%` }}
                  />
                ))}
                <div
                  className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 h-3.5 w-3.5 rounded-full bg-white border-2 border-emerald-400 shadow"
                  style={{ left: `${globalPct}%` }}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      const restart = elapsedSec >= totalDurationSec - 0.5;
                      const nextPlay = !playing;
                      if (restart) setElapsedSec(0);
                      setPlaying(nextPlay);
                      if (nextPlay && voiceOn) {
                        // Unlock browser Web Speech API directly inside user click gesture
                        const targetSlide = restart ? flatSlides[0].slide : slide;
                        lastSpokenIdxRef.current = restart ? 0 : currentItem.flatIdx;
                        speakSlide(`${targetSlide.title}. ${targetSlide.narration}`);
                      } else if (!nextPlay) {
                        stopSpeech();
                      }
                    }}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] hover:bg-[#3f31b8] px-3.5 py-1.5 font-bold"
                  >
                    {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                    {playing ? "Pause" : "Play w/ Voice"}
                  </button>
                  <button
                    type="button"
                    disabled={currentItem.flatIdx <= 0}
                    onClick={() => jumpToFlatIdx(currentItem.flatIdx - 1)}
                    className="rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-40 px-2.5 py-1.5 font-semibold"
                    title="Previous Chapter (←)"
                  >
                    <ChevronLeft className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    disabled={currentItem.flatIdx >= flatSlides.length - 1}
                    onClick={() => jumpToFlatIdx(currentItem.flatIdx + 1)}
                    className="rounded-lg bg-white/10 hover:bg-white/20 disabled:opacity-40 px-2.5 py-1.5 font-semibold"
                    title="Next Chapter (→)"
                  >
                    <ChevronRight className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setPlaying(false);
                      jumpToFlatIdx(0);
                    }}
                    className="rounded-lg bg-white/5 hover:bg-white/15 px-2 py-1.5 text-slate-300"
                    title="Restart from 00:00"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                  </button>
                  <span className="font-mono text-[11px] text-emerald-300 px-1.5">
                    {fmtTime(elapsedSec)} <span className="text-slate-400">/ {fmtTime(totalDurationSec)}</span>
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="inline-flex rounded-lg border border-white/15 overflow-hidden text-[10px] font-mono">
                    {[0.75, 1, 1.5, 2].map((sp) => (
                      <button
                        key={sp}
                        type="button"
                        onClick={() => setSpeed(sp)}
                        className={`px-2 py-1 font-bold ${
                          speed === sp ? "bg-emerald-500 text-slate-950" : "bg-white/5 text-slate-300 hover:bg-white/15"
                        }`}
                      >
                        {sp}x
                      </button>
                    ))}
                  </div>
                  <select
                    value={voiceLang}
                    onChange={(e) => {
                      const next = e.target.value as "hi-IN" | "en-IN";
                      setVoiceLang(next);
                      lastSpokenIdxRef.current = -1;
                    }}
                    aria-label="Voice Narration Language"
                    className="rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-[10px] font-mono text-white"
                  >
                    <option value="hi-IN" className="bg-slate-900">HI-IN Voice</option>
                    <option value="en-IN" className="bg-slate-900">EN-IN Voice</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => {
                      const next = !voiceOn;
                      setVoiceOn(next);
                      if (!next) {
                        stopSpeech();
                      } else {
                        lastSpokenIdxRef.current = currentItem.flatIdx;
                        speakSlide(`${slide.title}. ${slide.narration}`);
                      }
                    }}
                    className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold ${
                      voiceOn
                        ? "bg-emerald-500/20 border-emerald-400/50 text-emerald-200"
                        : "bg-white/5 border-white/15 text-slate-300 hover:bg-white/15"
                    }`}
                    title="Browser Speech Narration (Key: M)"
                  >
                    {voiceOn ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
                    {voiceOn ? "Voice On" : "Voice Muted"}
                  </button>
                  <span className="hidden xl:inline text-[10px] text-slate-400 font-mono">
                    Space=Play • ←/→=Chapter • M=Voice
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Current Module Chapter Pills */}
          <div className="flex flex-wrap justify-between items-center gap-2 print:hidden">
            <div className="flex flex-wrap gap-1.5">
              {flatSlides
                .filter((fs) => fs.moduleIdx === currentItem.moduleIdx)
                .map((fs) => (
                  <button
                    key={fs.flatIdx}
                    type="button"
                    onClick={() => jumpToFlatIdx(fs.flatIdx)}
                    className={`rounded-lg px-3 py-1.5 text-[11px] font-semibold border transition flex items-center gap-1.5 ${
                      fs.flatIdx === currentItem.flatIdx
                        ? "bg-[#4c3cce] border-indigo-400 text-white"
                        : "bg-white/5 border-white/10 text-slate-300 hover:bg-white/10"
                    }`}
                  >
                    <span className="font-mono text-[10px] text-emerald-300">{fmtTime(fs.startSec)}</span>
                    <span>{fs.slide.topicTag}</span>
                  </button>
                ))}
            </div>
            <div className="text-[11px] text-slate-400">
              Topic {currentItem.flatIdx + 1} of {flatSlides.length} • Note: Real PostgreSQL books remain untouched.
            </div>
          </div>

          {/* Interactive Voice Q&A Assistant Bar */}
          <section className="rounded-2xl border border-indigo-400/30 bg-[#151828] p-4 space-y-3 print:hidden">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-white">
                <MessageSquare className="h-4 w-4 text-emerald-300" />
                <span>Ask the PPT Voice Assistant (Questions → Spoken Answer + Timestamp Jump)</span>
              </div>
              <div className="flex flex-wrap gap-1">
                {[
                  "1 PCS in DOZ item?",
                  "Multi-Invoice PDF split?",
                  "Cash & Credit Ledger API?",
                  "Opening Diff kyu hai?",
                  "EPFO ECR v2 format?",
                ].map((sampleQ) => (
                  <button
                    key={sampleQ}
                    type="button"
                    onClick={() => {
                      setQaInput(sampleQ);
                      answerAcademyQuestion(sampleQ);
                    }}
                    className="rounded-full border border-white/15 bg-white/5 hover:bg-[#4c3cce]/60 px-2.5 py-0.5 text-[10px] text-indigo-100"
                  >
                    {sampleQ}
                  </button>
                ))}
              </div>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                answerAcademyQuestion(qaInput);
              }}
              className="flex flex-wrap sm:flex-nowrap items-center gap-2"
            >
              <input
                type="text"
                value={qaInput}
                onChange={(e) => setQaInput(e.target.value)}
                placeholder="Sawaal poochein (Hindi / Hinglish / English) — e.g. 'PCS ko KGS ya DOZ mein kaise convert kare?'"
                className="flex-1 min-w-[220px] rounded-xl border border-white/15 bg-slate-950 px-3.5 py-2 text-xs text-white placeholder:text-slate-400 focus:outline-none focus:border-emerald-400"
              />
              <button
                type="button"
                onClick={handleVoiceMic}
                className={`inline-flex items-center gap-1 rounded-xl border px-3 py-2 text-xs font-bold shrink-0 ${
                  micListening
                    ? "bg-rose-600 border-rose-400 text-white animate-pulse"
                    : "bg-white/10 border-white/20 text-white hover:bg-white/20"
                }`}
                title="Speak your question via microphone"
              >
                {micListening ? <MicOff className="h-3.5 w-3.5" /> : <Mic className="h-3.5 w-3.5" />}
                {micListening ? "Listening..." : "Speak"}
              </button>
              <button
                type="submit"
                disabled={qaBusy}
                className="inline-flex items-center gap-1 rounded-xl bg-emerald-500 hover:bg-emerald-400 disabled:opacity-60 text-slate-950 px-4 py-2 text-xs font-extrabold shrink-0"
              >
                <Send className="h-3.5 w-3.5" /> {qaBusy ? "Thinking..." : "Ask & Speak"}
              </button>
            </form>
            {qaAnswer && (
              <div className="rounded-xl border border-emerald-400/35 bg-emerald-950/40 px-4 py-3 text-xs space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-emerald-300">Q: {qaAnswer.question}</span>
                  <div className="flex flex-wrap items-center gap-2">
                    {qaAnswer.modelBadge && (
                      <span className="rounded bg-indigo-500/30 border border-indigo-300/40 px-2 py-0.5 font-mono text-[9px] text-indigo-100">
                        {qaAnswer.modelBadge}
                      </span>
                    )}
                    <span className="rounded bg-black/40 px-2 py-0.5 font-mono text-[10px] text-emerald-200">
                      Jumped to {qaAnswer.timeLabel} • {qaAnswer.topicTag}
                    </span>
                    <button
                      type="button"
                      onClick={() => speakSlide(qaAnswer.answer)}
                      className="inline-flex items-center gap-1 rounded bg-white/10 hover:bg-white/20 px-2 py-0.5 text-[10px] font-semibold text-white"
                    >
                      <Volume2 className="h-3 w-3" /> Replay Voice
                    </button>
                  </div>
                </div>
                <p className="text-slate-100 leading-relaxed">{qaAnswer.answer}</p>
              </div>
            )}
          </section>
        </main>
      </div>
    </div>
  );
}
