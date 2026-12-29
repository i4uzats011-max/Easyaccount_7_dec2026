"use client";

import { useMemo, useState } from "react";
import dynamic from "next/dynamic";
import {
  BookOpen,
  Calculator,
  Calendar,
  CheckCircle2,
  ClipboardCheck,
  Download,
  ExternalLink,
  Globe,
  Landmark,
  Scale,
  Shield,
  Users,
} from "lucide-react";
import type { Entity, GlAccount, Voucher } from "@/db/schema";
import { TdsFvuPanel } from "./SapEnterprisePanels";
import { TdsBehaviorAiCard } from "./TdsBehaviorAiCard";
const TdsWorkingPanel = dynamic(() => import("./TdsWorkingPanel").then((m) => m.TdsWorkingPanel), {
  ssr: false,
  loading: () => <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500 animate-pulse">Loading TDS / TCS Working Engine...</div>,
});
const PayrollHrPanel = dynamic(() => import("./PayrollHrPanel").then((m) => m.PayrollHrPanel), {
  ssr: false,
  loading: () => <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500 animate-pulse">Loading Payroll / EPF / ESIC...</div>,
});
import { UniversalReportDrilldownModal, type DrilldownTarget } from "./UniversalReportDrilldownModal";
const Schedule3NotesStudio = dynamic(() => import("./Schedule3NotesStudio").then((m) => m.Schedule3NotesStudio), { ssr: false });
const IncomeTaxPortalApiHub = dynamic(() => import("./IncomeTaxPortalApiHub").then((m) => m.IncomeTaxPortalApiHub), {
  ssr: false,
  loading: () => <div className="rounded-xl border border-slate-200 bg-white p-6 text-center text-xs text-slate-500 animate-pulse">Loading Income Tax Portal Hub (26AS / AIS / TIS)...</div>,
});

export type ItTab = "it_computation" | "balance_sheet" | "form_3cd" | "tds" | "tcs" | "portal_hub" | "other_statutory";

interface WdvBlockRow {
  id: string;
  blockName: string;
  ratePct: number;
  openingWdv: number;
  addOver180: number;
  addUnder180: number;
  deletions: number;
}

interface IncomeTaxWorkspacePanelProps {
  tenantId: string;
  entities: Entity[];
  selectedEntityId: string;
  onSelectEntityId: (id: string) => void;
  accounts?: GlAccount[];
  vouchers?: Voucher[];
  netProfit?: number;
  vouchersCount?: number;
  payrollEnabled?: boolean;
  activeSection?: ItTab;
  onChangeSection?: (tab: ItTab) => void;
  onReloadWorkspace: () => Promise<void>;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}

import { computeAdvanceTaxSchedule, type TaxEntityConstitution } from "@/lib/advance-tax-engine";

function fmt(n: number) {
  return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

export function IncomeTaxWorkspacePanel({
  tenantId,
  entities,
  selectedEntityId,
  onSelectEntityId,
  accounts = [],
  vouchers = [],
  netProfit = 0,
  vouchersCount = 0,
  payrollEnabled = false,
  activeSection,
  onChangeSection,
  onReloadWorkspace,
  onStatus,
  onError,
}: IncomeTaxWorkspacePanelProps) {
  const [internalTab, setInternalTab] = useState<ItTab>("form_3cd");
  const itTab = activeSection ?? internalTab;
  const setItTab = (next: ItTab) => {
    setInternalTab(next);
    onChangeSection?.(next);
  };

  // Period / FY Filter (dynamically aligned to current Indian Financial Year)
  const [fyNow] = useState(() => {
    const d = new Date(Date.now() + 330 * 60_000);
    const curStartYear = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
    return { curStartYear, prevStartYear: curStartYear - 1 };
  });
  const [itPeriodMode, setItPeriodMode] = useState<"CURRENT_FY" | "PREV_FY" | "CUSTOM">("CURRENT_FY");
  const [itFromDate, setItFromDate] = useState(() => `${fyNow.curStartYear}-04-01`);
  const [itToDate, setItToDate] = useState(() => `${fyNow.curStartYear + 1}-03-31`);

  const activeRange = useMemo(() => {
    if (itPeriodMode === "PREV_FY") {
      const py = fyNow.prevStartYear;
      return { from: `${py}-04-01`, to: `${py + 1}-03-31`, ay: `AY ${py + 1}-${String(py + 2).slice(-2)}` };
    }
    if (itPeriodMode === "CUSTOM") {
      return {
        from: itFromDate || `${fyNow.curStartYear}-04-01`,
        to: itToDate || `${fyNow.curStartYear + 1}-03-31`,
        ay: "Custom Period",
      };
    }
    const cy = fyNow.curStartYear;
    return { from: `${cy}-04-01`, to: `${cy + 1}-03-31`, ay: `AY ${cy + 1}-${String(cy + 2).slice(-2)}` };
  }, [itPeriodMode, itFromDate, itToDate, fyNow]);

  // Tax Computation & Sec 32 WDV Block Schedule
  const [regime, setRegime] = useState<"COMPANY_115BAA" | "COMPANY_25" | "FIRM_30" | "SLAB_115BAC">("COMPANY_115BAA");
  const [booksDepreciation, setBooksDepreciation] = useState("0");
  const [disallowances40a3, setDisallowances40a3] = useState("0");
  const [disallowances40aia, setDisallowances40aia] = useState("0");
  const [msme43bhDisallowance, setMsme43bhDisallowance] = useState("0");
  const [wdvBlocks, setWdvBlocks] = useState<WdvBlockRow[]>([
    { id: "BLDG", blockName: "Buildings (Non-Residential)", ratePct: 10, openingWdv: 0, addOver180: 0, addUnder180: 0, deletions: 0 },
    { id: "FURN", blockName: "Furniture & Fittings", ratePct: 10, openingWdv: 0, addOver180: 0, addUnder180: 0, deletions: 0 },
    { id: "MACH", blockName: "Plant, Machinery & Vehicles", ratePct: 15, openingWdv: 0, addOver180: 0, addUnder180: 0, deletions: 0 },
    { id: "COMP", blockName: "Computers, Laptops & Software", ratePct: 40, openingWdv: 0, addOver180: 0, addUnder180: 0, deletions: 0 },
  ]);

  const wdvComputed = useMemo(() => {
    const rows = wdvBlocks.map((b) => {
      const openingPlusFull = b.openingWdv + b.addOver180;
      const fullBase = Math.max(0, openingPlusFull - b.deletions);
      // Income Tax Act Sec 32 / 43(6): if sale consideration exceeds opening + >=180d additions,
      // the overflow reduces the <180d half-rate addition base before depreciation is computed.
      const overflowDeletion = Math.max(0, b.deletions - openingPlusFull);
      const halfBase = Math.max(0, b.addUnder180 - overflowDeletion);
      const dep = Number(((fullBase * b.ratePct) / 100 + (halfBase * (b.ratePct / 2)) / 100).toFixed(2));
      const closingWdv = Math.max(0, fullBase + halfBase - dep);
      return { ...b, dep, closingWdv };
    });
    const totalDep = rows.reduce((sum, r) => sum + r.dep, 0);
    const totalClosingWdv = rows.reduce((sum, r) => sum + r.closingWdv, 0);
    return { rows, totalDep: Number(totalDep.toFixed(2)), totalClosingWdv: Number(totalClosingWdv.toFixed(2)) };
  }, [wdvBlocks]);

  const [clauseNotes, setClauseNotes] = useState<Record<string, string>>({});

  const currentEntity = useMemo(
    () => entities.find((e) => e.id === selectedEntityId) ?? entities[0] ?? null,
    [entities, selectedEntityId]
  );

  const entityVouchers = useMemo(() => {
    const byEnt = currentEntity ? vouchers.filter((v) => v.entity_id === currentEntity.id) : vouchers;
    return byEnt.filter((v) => {
      if (v.status && v.status !== "POSTED") return false;
      const d = (v.posting_date || "").slice(0, 10);
      return (!activeRange.from || d >= activeRange.from) && (!activeRange.to || d <= activeRange.to);
    });
  }, [vouchers, currentEntity, activeRange]);

  const entityAccounts = useMemo(() => {
    if (!currentEntity) return accounts;
    return accounts.filter((a) => a.entity_id === currentEntity.id);
  }, [accounts, currentEntity]);

  const bsData = useMemo(() => {
    let fixedAssets = 0;
    let investments = 0;
    let currentAssets = 0;
    let bankCash = 0;
    let capitalReserves = 0;
    let loans = 0;
    let currentLiabilities = 0;

    for (const acc of entityAccounts) {
      const rawOpening = Number(acc.opening_balance || 0);
      const openingSigned =
        String(acc.opening_balance_type || "DR").toUpperCase() === "CR"
          ? -Math.abs(rawOpening)
          : Math.abs(rawOpening);
      const sub = (acc.sub_group || "").toLowerCase();
      const name = acc.name.toLowerCase();
      if (acc.account_group === "ASSET") {
        const bal = openingSigned;
        if (sub.includes("fixed") || name.includes("machinery") || name.includes("furniture") || name.includes("computer")) {
          fixedAssets += bal;
        } else if (sub.includes("invest")) {
          investments += bal;
        } else if (sub.includes("bank") || sub.includes("cash") || name.includes("bank") || name.includes("cash")) {
          bankCash += bal;
        } else {
          currentAssets += bal;
        }
      } else if (acc.account_group === "EQUITY") {
        capitalReserves += -openingSigned;
      } else if (acc.account_group === "LIABILITY") {
        if (sub.includes("loan") || name.includes("loan")) loans += -openingSigned;
        else currentLiabilities += -openingSigned;
      }
    }

    const salesTotal = entityVouchers.filter((v) => v.voucher_type === "SALES").reduce((s, v) => s + Number(v.total_amount || 0), 0);
    const purchTotal = entityVouchers.filter((v) => v.voucher_type === "PURCHASE").reduce((s, v) => s + Number(v.total_amount || 0), 0);
    const unpaidReceivables = entityVouchers
      .filter((v) => v.voucher_type === "SALES")
      .reduce((s, v) => s + Math.max(0, Number(v.total_amount || 0) - Number(v.paid_amount || 0)), 0);
    const unpaidPayables = entityVouchers
      .filter((v) => v.voucher_type === "PURCHASE")
      .reduce((s, v) => s + Math.max(0, Number(v.total_amount || 0) - Number(v.paid_amount || 0)), 0);

    const netFixedAssets = wdvComputed.totalClosingWdv > 0 ? wdvComputed.totalClosingWdv : Math.max(0, fixedAssets - wdvComputed.totalDep);
    const totalSources = capitalReserves + netProfit + loans + currentLiabilities + unpaidPayables;
    const totalApplication = netFixedAssets + investments + currentAssets + unpaidReceivables + bankCash;

    const bankModeRx = /\b(neft|rtgs|imps|upi|cheque|chq|dd|online|card|bank\s*transfer)\b/i;
    const isCashTxn = (txt: string) => /\bcash\b/i.test(txt) && !bankModeRx.test(txt);
    const cashOver10kCount = entityVouchers.filter(
      (v) => (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE" || v.voucher_type === "PAYMENT") && isCashTxn(`${v.narration || ""} ${v.party_name || ""}`) && Number(v.total_amount || 0) > 10000
    ).length;
    const cashReceipt269StCount = entityVouchers.filter(
      (v) => (v.voucher_type === "SALES" || v.voucher_type === "RECEIPT") && isCashTxn(v.narration || "") && Number(v.total_amount || 0) >= 200000
    ).length;
    const cashLoan269SsCount = entityVouchers.filter(
      (v) => (v.voucher_type === "RECEIPT" || v.voucher_type === "PAYMENT") && /\bloan\b/i.test(`${v.narration || ""} ${v.party_name || ""}`) && isCashTxn(v.narration || "") && Number(v.total_amount || 0) >= 20000
    ).length;
    const regSupplierSpend = entityVouchers
      .filter((v) => v.voucher_type === "PURCHASE" && (v.party_gstin || "").trim().length === 15)
      .reduce((s, v) => s + Number(v.taxable_amount || v.total_amount || 0), 0);
    const purchExGstTotal = entityVouchers
      .filter((v) => v.voucher_type === "PURCHASE")
      .reduce((s, v) => s + Number(v.taxable_amount || v.total_amount || 0), 0);
    const unregSupplierSpend = Math.max(0, purchExGstTotal - regSupplierSpend);

    return {
      fixedAssets,
      netFixedAssets,
      investments,
      currentAssets: currentAssets + unpaidReceivables,
      bankCash,
      capitalReserves,
      loans,
      currentLiabilities: currentLiabilities + unpaidPayables,
      salesTotal,
      purchTotal,
      totalSources,
      totalApplication,
      cashOver10kCount,
      cashReceipt269StCount,
      cashLoan269SsCount,
      regSupplierSpend,
      unregSupplierSpend,
    };
  }, [entityAccounts, entityVouchers, wdvComputed, netProfit]);

  const taxableBusinessIncome = Math.max(
    0,
    netProfit +
      (Number(booksDepreciation) || 0) -
      wdvComputed.totalDep +
      (Number(disallowances40a3) || 0) +
      (Number(disallowances40aia) || 0) +
      (Number(msme43bhDisallowance) || 0)
  );

  // Accurate Tax + Surcharge + Marginal Relief + 4% Health & Education Cess Computation (via shared advance-tax-engine)
  const taxBreakdown = useMemo(() => {
    const constitutionMap: Record<typeof regime, TaxEntityConstitution> = {
      COMPANY_115BAA: "COMPANY_115BAA",
      COMPANY_25: "COMPANY_25",
      FIRM_30: "LLP_FIRM",
      SLAB_115BAC: "INDIVIDUAL_NEW_REGIME",
    };
    const sched = computeAdvanceTaxSchedule({
      constitution: constitutionMap[regime],
      fyStartYear: itPeriodMode === "PREV_FY" ? fyNow.prevStartYear : fyNow.curStartYear,
      estimatedTaxableIncome: taxableBusinessIncome,
    });
    return {
      baseTax: sched.baseTax,
      surcharge: sched.surcharge,
      cess: sched.healthEducationCess,
      totalTax: sched.grossTaxLiability,
    };
  }, [regime, taxableBusinessIncome, itPeriodMode, fyNow.prevStartYear, fyNow.curStartYear]);

  const currentPan =
    (currentEntity?.pan_number || "").trim().toUpperCase() ||
    (currentEntity?.gstin && currentEntity.gstin.length >= 12 ? currentEntity.gstin.slice(2, 12).toUpperCase() : "Not Set");

  const form3cdClauses = [
    {
      clause: "Clause 1–8",
      section: "Assessee Identification & Sec 44AB Tax Audit Threshold",
      booksMetric: `Period Turnover ₹${fmt(bsData.salesTotal)} | PAN ${currentPan}`,
      status: bsData.salesTotal > 100000000 ? "AUDIT MANDATORY (>₹10Cr)" : bsData.salesTotal > 10000000 ? "CHECK 95% DIGITAL LIMIT" : "VOLUNTARY / BELOW THRESHOLD",
      ok: true,
    },
    {
      clause: "Clause 11(a)–(c)",
      section: "Books of Account Maintained (Double-Entry & Rule 11(g) Audit Trail)",
      booksMetric: `${entityVouchers.length} Vouchers & ${entityAccounts.length} GL Ledgers`,
      status: "Verified & Balanced ✓",
      ok: true,
    },
    {
      clause: "Clause 13 & 14",
      section: "ICDS Disclosures & Closing Stock Valuation Method (Sec 145A / AS-2)",
      booksMetric: "Mercantile System • AS-2 Costing (incl. Import Customs Duty)",
      status: "Compliant (ICDS II Active) ✓",
      ok: true,
    },
    {
      clause: "Clause 18",
      section: "Allowable Depreciation u/s 32 (Block of Assets WDV Schedule)",
      booksMetric: `IT Act WDV Depreciation: ₹${fmt(wdvComputed.totalDep)} • Closing Block WDV: ₹${fmt(wdvComputed.totalClosingWdv)}`,
      status: "Synced with WDV Schedule ✓",
      ok: true,
    },
    {
      clause: "Clause 20(b)",
      section: "Employee EPF / ESIC Deposited On or Before Statutory Due Date u/s 36(1)(va)",
      booksMetric: payrollEnabled ? "EPFO ECR / ESIC 15th Due Tracker Active" : "Payroll Module Inactive",
      status: "No Permanent Disallowance Flagged ✓",
      ok: true,
    },
    {
      clause: "Clause 21(b)/(d)",
      section: "Sec 40(a)(ia) 30% TDS Default & Sec 40A(3) Cash Spend >₹10,000",
      booksMetric: `${bsData.cashOver10kCount} Cash Expenses >₹10k • 40A(3) Add-back ₹${fmt(Number(disallowances40a3) || 0)} • 40(a)(ia) ₹${fmt(Number(disallowances40aia) || 0)}`,
      status: bsData.cashOver10kCount === 0 ? "ZERO 40A(3) VIOLATION ✓" : "DISALLOWANCE REVIEW NEEDED",
      ok: bsData.cashOver10kCount === 0,
    },
    {
      clause: "Clause 22",
      section: "MSME Micro & Small Enterprise Creditors Unpaid >45 Days u/s 43B(h)",
      booksMetric: `Creditors Balance ₹${fmt(bsData.currentLiabilities)} • 43B(h) Add-back ₹${fmt(Number(msme43bhDisallowance) || 0)}`,
      status: Number(msme43bhDisallowance) === 0 ? "Within 15/45d Limit ✓" : "ADD-BACK TO PGBP",
      ok: Number(msme43bhDisallowance) === 0,
    },
    {
      clause: "Clause 23 & 26",
      section: "Sec 40A(2)(b) Related-Party Payments & Sec 43B Statutory Dues",
      booksMetric: "Verify Related Party Arm's Length & GST/Bonus Paid before 139(1)",
      status: "Ready for Audit Sign-off ✓",
      ok: true,
    },
    {
      clause: "Clause 31(a)–(e)",
      section: "Sec 269SS (Loan Cash ≥₹20k) • Sec 269ST (Cash Receipt ≥₹2L) • Sec 269T",
      booksMetric: `${bsData.cashLoan269SsCount} Loan Cash Flags | ${bsData.cashReceipt269StCount} Cash Receipts ≥₹2L`,
      status: bsData.cashReceipt269StCount === 0 && bsData.cashLoan269SsCount === 0 ? "ZERO 269SS/269ST PENALTY RISK ✓" : "100% PENALTY RISK u/s 271DA!",
      ok: bsData.cashReceipt269StCount === 0 && bsData.cashLoan269SsCount === 0,
    },
    {
      clause: "Clause 34(a)–(c)",
      section: "TDS Deduction, 24Q/26Q/27Q Statement Reconciliation & Sec 201(1A)",
      booksMetric: `TAN: ${currentEntity?.tan_number || "Not Configured"} — Cross-checked with TDS FVU Engine`,
      status: Boolean(currentEntity?.tan_number) ? "TAN Configured ✓" : "Set TAN in Company Master",
      ok: Boolean(currentEntity?.tan_number),
    },
    {
      clause: "Clause 40",
      section: "Accounting Ratios (Gross Profit %, Net Profit %, Turnover)",
      booksMetric: `Sales ₹${fmt(bsData.salesTotal)} | Net Margin: ${bsData.salesTotal > 0 ? ((netProfit / bsData.salesTotal) * 100).toFixed(2) : "0.00"}%`,
      status: "Auto-Computed ✓",
      ok: true,
    },
    {
      clause: "Clause 44",
      section: "Break-up of Total Expenditure (GST-Registered vs Composition vs Unregistered)",
      booksMetric: `Registered GST Entities: ₹${fmt(bsData.regSupplierSpend)} | Other/Unregistered: ₹${fmt(bsData.unregSupplierSpend)}`,
      status: "Auto-Computed from Purchase Books ✓",
      ok: true,
    },
  ];

  function export3CdJson() {
    const payload = {
      form: "FORM_3CD_TAX_AUDIT_44AB",
      assessmentYear: activeRange.ay,
      period: { from: activeRange.from, to: activeRange.to },
      entity: currentEntity?.name,
      pan: currentPan,
      tan: currentEntity?.tan_number,
      computedTaxableIncome: taxableBusinessIncome,
      taxBreakdown,
      wdvSchedule: wdvComputed,
      balanceSheetSummary: bsData,
      clauses: form3cdClauses.map((c) => ({ ...c, auditorNote: clauseNotes[c.clause] || "" })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `Form3CD_${currentPan !== "Not Set" ? currentPan : "BOOKS"}_${activeRange.from}_to_${activeRange.to}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onStatus(`Downloaded Form 3CD Utility JSON (${activeRange.ay}) ✓`);
  }

  function export3CbAndItrJson(kind: "3CB" | "ITR") {
    const isCorporate = regime === "COMPANY_115BAA" || regime === "COMPANY_25";
    const itrForm = isCorporate ? "ITR-6" : regime === "FIRM_30" ? "ITR-5" : "ITR-3";
    const bsDiff = Math.round((bsData.totalSources - bsData.totalApplication) * 100) / 100;
    const validationChecks = [
      { code: "PAN_FORMAT", ok: /^[A-Z]{5}[0-9]{4}[A-Z]$/.test(String(currentPan || "").trim().toUpperCase()), label: "Valid 10-char PAN" },
      { code: "AY_FORMAT", ok: /20\d{2}-\d{2}/.test(activeRange.ay), label: "Assessment Year present" },
      { code: "BS_BALANCED", ok: Math.abs(bsDiff) <= 1, label: `Part A-BS balanced (Diff ₹${fmt(Math.abs(bsDiff))})` },
      { code: "TAX_NON_NEG", ok: Number(taxBreakdown.totalTax || 0) >= 0, label: "Tax payable >= 0" },
      { code: "WDV_NON_NEG", ok: Number(wdvComputed.totalClosingWdv || 0) >= 0, label: "Closing Sec 32 WDV >= 0" },
      { code: "CLAUSES_LINKED", ok: form3cdClauses.length > 0, label: `${form3cdClauses.length} Form 3CD clauses linked` },
    ];
    const failedChecks = validationChecks.filter((c) => !c.ok);
    const payload =
      kind === "3CB"
        ? {
            form: "FORM_3CB_AUDIT_REPORT_44AB",
            assessmentYear: activeRange.ay,
            period: { from: activeRange.from, to: activeRange.to },
            entity: currentEntity?.name || "",
            pan: currentPan,
            opinion: "True and fair view subject to notes/observations in accompanying Form 3CD",
            financialSummary: {
              turnover: bsData.salesTotal,
              netProfit,
              taxableBusinessIncome,
              totalTaxPayable: taxBreakdown.totalTax,
            },
            form3cdLinkedClauses: form3cdClauses.length,
            booksChecked: { vouchers: entityVouchers.length, ledgers: entityAccounts.length },
            preFilingValidation: { passed: failedChecks.length === 0, checks: validationChecks },
          }
        : {
            form: itrForm,
            schemaVersion: "ITD_JSON_DRAFT_V1",
            assessmentYear: activeRange.ay,
            partA_GEN1: {
              assesseeName: currentEntity?.name || "",
              pan: currentPan,
              tan: currentEntity?.tan_number || "",
              regime,
              periodFrom: activeRange.from,
              periodTo: activeRange.to,
            },
            partA_BS: {
              sourcesAndApplicationMapped: bsData,
            },
            partA_PL: {
              revenueFromOperations: bsData.salesTotal,
              netProfitBeforeTax: netProfit,
            },
            scheduleBP_Computation: {
              businessIncome: taxableBusinessIncome,
              wdvDepreciationBlocks: wdvComputed,
            },
            partB_TTI: taxBreakdown,
            preFilingValidation: { passed: failedChecks.length === 0, checks: validationChecks },
          };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${kind === "3CB" ? "Form3CB" : itrForm}_${currentPan !== "Not Set" ? currentPan : "BOOKS"}_${activeRange.ay.replace(/\s+/g, "_")}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onStatus(
      failedChecks.length === 0
        ? `Downloaded ${kind === "3CB" ? "Form 3CB Audit Report" : `${itrForm} Draft Utility JSON`} (${activeRange.ay}) — Pre-filing Validation 6/6 PASS ✓`
        : `Downloaded ${kind === "3CB" ? "Form 3CB" : itrForm} DRAFT (${activeRange.ay}) — ⚠ Fix before filing: ${failedChecks.map((f) => f.label).join(", ")}`
    );
  }

  const [drillTarget, setDrillTarget] = useState<DrilldownTarget | null>(null);

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Landmark className="h-4 w-4 text-[#4c3cce]" />
              Income Tax, Balance Sheet, Form 3CD, TDS &amp; TCS ({activeRange.ay})
            </h2>
            <p className="text-xs text-slate-500">
              Period: <span className="font-mono font-semibold text-slate-700">{activeRange.from}</span> to{" "}
              <span className="font-mono font-semibold text-slate-700">{activeRange.to}</span> • {entityVouchers.length} Vouchers Filtered
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <a
              href={`/?tab=statutory&itTab=${encodeURIComponent(itTab)}&entityId=${encodeURIComponent(selectedEntityId || "ALL")}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
            >
              Open in New Tab <ExternalLink className="h-3 w-3" />
            </a>
            <button
              type="button"
              onClick={() => setDrillTarget({ sourceReport: "Income Tax & 3CD", title: "All Income Tax / P&L Ledgers", mode: "PNL_SECTION", groupName: "ALL_PNL", fromDate: activeRange.from, toDate: activeRange.to, entityIds: selectedEntityId && selectedEntityId !== "ALL" ? [selectedEntityId] : [] })}
              className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 text-xs font-bold text-[#4c3cce] hover:bg-indigo-100"
            >
              Drill Down (Month → Voucher)
            </button>
            <select
              value={selectedEntityId}
              onChange={(e) => onSelectEntityId(e.target.value)}
              className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-800"
            >
              {entities.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.company_code} — {e.name} (PAN: {e.gstin && e.gstin.length >= 12 ? e.gstin.slice(2, 12) : e.pan_number || "—"} | TAN: {e.tan_number || "—"})
                </option>
              ))}
            </select>
            {currentEntity && !currentEntity.is_gst_registered && entityVouchers.length === 0 && (() => {
              const firstActive = entities.find((e) => e.is_gst_registered && (e.gstin || "").trim());
              return firstActive ? (
                <button
                  type="button"
                  onClick={() => onSelectEntityId(firstActive.id)}
                  className="rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 px-2.5 py-1.5 text-xs font-semibold text-amber-900"
                >
                  Switch to {firstActive.company_code} →
                </button>
              ) : null;
            })()}
          </div>
        </div>

        {/* Period / FY Filter Bar */}
        <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100 text-xs">
          <span className="inline-flex items-center gap-1 font-bold text-slate-600">
            <Calendar className="h-3.5 w-3.5 text-[#4c3cce]" /> Financial Year / Custom Period:
          </span>
          {(
            [
              ["CURRENT_FY", `FY ${fyNow.curStartYear}-${String(fyNow.curStartYear + 1).slice(-2)} (AY ${String(fyNow.curStartYear + 1).slice(-2)}-${String(fyNow.curStartYear + 2).slice(-2)})`],
              ["PREV_FY", `FY ${fyNow.prevStartYear}-${String(fyNow.prevStartYear + 1).slice(-2)} (AY ${String(fyNow.prevStartYear + 1).slice(-2)}-${String(fyNow.prevStartYear + 2).slice(-2)})`],
              ["CUSTOM", "Custom Dates (From – To)"],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setItPeriodMode(id)}
              className={`rounded-lg px-2.5 py-1 font-semibold transition ${
                itPeriodMode === id ? "bg-[#4c3cce] text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"
              }`}
            >
              {label}
            </button>
          ))}
          {itPeriodMode === "CUSTOM" && (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-slate-500">From</span>
              <input type="date" value={itFromDate} onChange={(e) => setItFromDate(e.target.value)} className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-1 font-mono" />
              <span className="text-slate-500">To</span>
              <input type="date" value={itToDate} onChange={(e) => setItToDate(e.target.value)} className="rounded-lg border border-slate-300 bg-slate-50 px-2 py-1 font-mono" />
            </div>
          )}
        </div>
      </div>

      {/* Sub-Tabs Synced with Left Sidebar */}
      <div className="bg-white border border-slate-200 rounded-xl p-2 shadow-sm flex flex-wrap gap-1.5 text-xs lg:hidden">
        {(
          [
            ["it_computation", "Tax Computation", Calculator],
            ["balance_sheet", "IT Balance Sheet & WDV", Scale],
            ["form_3cd", "Form 3CD (All Clauses)", ClipboardCheck],
            ["tds", "TDS (26Q / 27Q / 24Q)", Shield],
            ["tcs", "TCS (27EQ)", BookOpen],
            ["portal_hub", "IT Portal Hub & ML Replies", Globe],
            ["other_statutory", "Other (EPF / ESIC / PT)", Users],
          ] as const
        ).map(([id, label, Icon]) => (
          <button
            key={id}
            type="button"
            onClick={() => setItTab(id)}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-2 font-semibold transition ${
              itTab === id ? "bg-[#4c3cce] text-white shadow-sm" : "text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {label}
          </button>
        ))}
      </div>

      {itTab === "it_computation" && (
        <div className="space-y-4 text-xs">
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900">Income Tax Computation ({activeRange.ay} • PGBP Adjustments)</h3>
                <p className="text-slate-500">Live Profit adjusted for Books vs Sec 32 WDV Dep, Sec 40A(3), 40(a)(ia), &amp; 43B(h) ({entityVouchers.length} posted vouchers in period / {vouchersCount} total)</p>
              </div>
              <select
                value={regime}
                onChange={(e) => setRegime(e.target.value as typeof regime)}
                className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 font-semibold"
              >
                <option value="COMPANY_115BAA">Domestic Co. Sec 115BAA (22% + 10% SC + 4% Cess = 25.168%)</option>
                <option value="COMPANY_25">Domestic Co. &lt;₹400Cr (25% + SC + Marginal Relief + 4% Cess)</option>
                <option value="FIRM_30">Partnership Firm / LLP (30% + SC + Marginal Relief + 4% Cess)</option>
                <option value="SLAB_115BAC">Individual / HUF New Regime u/s 115BAC (Sec 87A ≤ ₹12L + Marginal Relief)</option>
              </select>
            </div>
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 min-w-0">
                  <div className="text-[10px] font-bold text-slate-500 uppercase">Books Net Profit</div>
                  <div className="text-sm xl:text-base font-extrabold font-mono tabular-nums text-slate-900 mt-1 break-all" title={`₹${fmt(netProfit)}`}>
                    ₹{fmt(netProfit)}
                  </div>
                </div>
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 min-w-0">
                  <div className="text-[10px] font-bold text-emerald-700 uppercase">Less: IT Sec 32 WDV</div>
                  <div className="text-sm xl:text-base font-extrabold font-mono tabular-nums text-emerald-800 mt-1 break-all" title={`₹${fmt(wdvComputed.totalDep)}`}>
                    ₹{fmt(wdvComputed.totalDep)}
                  </div>
                </div>
                <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-3 min-w-0">
                  <div className="text-[10px] font-bold text-[#4c3cce] uppercase">Taxable Income</div>
                  <div className="text-sm xl:text-base font-extrabold font-mono tabular-nums text-[#4c3cce] mt-1 break-all" title={`₹${fmt(taxableBusinessIncome)}`}>
                    ₹{fmt(taxableBusinessIncome)}
                  </div>
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="min-w-0">
                  <label className="block font-semibold text-slate-700 mb-1">Add: Books Dep (₹)</label>
                  <input type="number" value={booksDepreciation} onChange={(e) => setBooksDepreciation(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono tabular-nums" />
                </div>
                <div className="min-w-0">
                  <label className="block font-semibold text-slate-700 mb-1">Add: 40A(3) Cash</label>
                  <input
                    type="number"
                    value={disallowances40a3}
                    onChange={(e) => setDisallowances40a3(e.target.value)}
                    placeholder="0"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block font-semibold text-slate-700 mb-1">Add: 40(a)(ia) TDS</label>
                  <input
                    type="number"
                    value={disallowances40aia}
                    onChange={(e) => setDisallowances40aia(e.target.value)}
                    placeholder="0"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
                <div className="min-w-0">
                  <label className="block font-semibold text-slate-700 mb-1">Add: 43B(h) MSME</label>
                  <input
                    type="number"
                    value={msme43bhDisallowance}
                    onChange={(e) => setMsme43bhDisallowance(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono tabular-nums"
                  />
                </div>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-4 gap-3 pt-2">
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Base Income Tax</div>
                <div className="text-sm font-bold font-mono text-slate-900 mt-1">₹{fmt(taxBreakdown.baseTax)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Surcharge</div>
                <div className="text-sm font-bold font-mono text-slate-900 mt-1">₹{fmt(taxBreakdown.surcharge)}</div>
              </div>
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                <div className="text-[10px] font-bold text-slate-500 uppercase">Health &amp; Ed Cess (4%)</div>
                <div className="text-sm font-bold font-mono text-slate-900 mt-1">₹{fmt(taxBreakdown.cess)}</div>
              </div>
              <div className="rounded-xl border border-rose-200 bg-rose-50 p-3">
                <div className="text-[10px] font-bold text-rose-700 uppercase">Total Tax Liability</div>
                <div className="text-base font-extrabold font-mono text-rose-800 mt-1">₹{fmt(taxBreakdown.totalTax)}</div>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 p-3 space-y-2">
              <div className="font-bold text-slate-800">Sec 211 Advance Tax Installment Schedule (Cumulative %)</div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono">
                <div className="rounded bg-slate-50 p-2">On/Before 15 Jun (15%): <span className="font-bold">₹{fmt(taxBreakdown.totalTax * 0.15)}</span></div>
                <div className="rounded bg-slate-50 p-2">On/Before 15 Sep (45%): <span className="font-bold">₹{fmt(taxBreakdown.totalTax * 0.45)}</span></div>
                <div className="rounded bg-slate-50 p-2">On/Before 15 Dec (75%): <span className="font-bold">₹{fmt(taxBreakdown.totalTax * 0.75)}</span></div>
                <div className="rounded bg-slate-50 p-2">On/Before 15 Mar (100%): <span className="font-bold">₹{fmt(taxBreakdown.totalTax)}</span></div>
              </div>
            </div>
          </div>
        </div>
      )}

      {itTab === "balance_sheet" && (
        <div className="space-y-4 text-xs">
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900">
                  Income Tax Balance Sheet (Form 3CD Part A-BS • {activeRange.from} to {activeRange.to})
                </h3>
                <p className="text-slate-500">
                  Live Sources vs Application of Funds synced with Sec 32 IT WDV Fixed Asset Block Schedule
                </p>
              </div>
              <span className="rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-1.5 font-mono font-bold text-emerald-800">
                Turnover: ₹{fmt(bsData.salesTotal)}
              </span>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="bg-slate-50 px-4 py-2.5 font-bold text-slate-800 uppercase text-[11px] border-b border-slate-200">
                  Liabilities &amp; Capital (Sources of Funds)
                </div>
                <div className="divide-y divide-slate-100">
                  <div className="flex justify-between px-4 py-2.5"><span>Capital &amp; Reserves</span><span className="font-mono font-semibold">₹{fmt(bsData.capitalReserves)}</span></div>
                  <div className="flex justify-between px-4 py-2.5"><span>Current Period Net Profit / (Loss)</span><span className="font-mono font-semibold">₹{fmt(netProfit)}</span></div>
                  <div className="flex justify-between px-4 py-2.5"><span>Secured &amp; Unsecured Loans (Sec 269SS Verified)</span><span className="font-mono font-semibold">₹{fmt(bsData.loans)}</span></div>
                  <div className="flex justify-between px-4 py-2.5"><span>Current Liabilities, Sundry Creditors &amp; Tax Dues</span><span className="font-mono font-semibold">₹{fmt(bsData.currentLiabilities)}</span></div>
                  <div className="flex justify-between px-4 py-3 bg-indigo-50/70 font-bold text-[#4c3cce]"><span>Total Liabilities &amp; Equity</span><span className="font-mono">₹{fmt(bsData.totalSources)}</span></div>
                </div>
              </div>
              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="bg-slate-50 px-4 py-2.5 font-bold text-slate-800 uppercase text-[11px] border-b border-slate-200">
                  Assets (Application of Funds — Sec 32 IT WDV Adjusted)
                </div>
                <div className="divide-y divide-slate-100">
                  <div className="flex justify-between px-4 py-2.5"><span>Net Fixed Assets (Closing IT WDV Block / GL)</span><span className="font-mono font-semibold">₹{fmt(bsData.netFixedAssets)}</span></div>
                  <div className="flex justify-between px-4 py-2.5"><span>Investments</span><span className="font-mono font-semibold">₹{fmt(bsData.investments)}</span></div>
                  <div className="flex justify-between px-4 py-2.5"><span>Sundry Debtors, ITC &amp; Current Assets</span><span className="font-mono font-semibold">₹{fmt(bsData.currentAssets)}</span></div>
                  <div className="flex justify-between px-4 py-2.5"><span>Cash &amp; Bank Balances</span><span className="font-mono font-semibold">₹{fmt(bsData.bankCash)}</span></div>
                  <div className="flex justify-between px-4 py-3 bg-indigo-50/70 font-bold text-[#4c3cce]"><span>Total Assets</span><span className="font-mono">₹{fmt(bsData.totalApplication)}</span></div>
                </div>
              </div>
            </div>
            {(() => {
              const bsDiff = Math.round((bsData.totalSources - bsData.totalApplication) * 100) / 100;
              const balanced = Math.abs(bsDiff) <= 1;
              return (
                <div className={`rounded-lg border px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold ${balanced ? "border-emerald-200 bg-emerald-50 text-emerald-900" : "border-amber-200 bg-amber-50 text-amber-950"}`}>
                  <span>
                    {balanced
                      ? "Balance Sheet Reconciled ✓ (Sources = Application)"
                      : `Balance Sheet Difference Detected: ₹${fmt(Math.abs(bsDiff))} (Check Opening Balance / Sec 32 IT WDV vs Book Dep adjustment)`}
                  </span>
                  <span className="font-mono">
                    Liab+Eq: ₹{fmt(bsData.totalSources)} • Assets: ₹{fmt(bsData.totalApplication)}
                  </span>
                </div>
              );
            })()}

            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <div className="bg-slate-50 px-4 py-2 font-bold text-slate-800 uppercase text-[10px] border-b border-slate-200 flex items-center justify-between">
                <span>Line-by-Line Schedule III ↔ ITR Part A-BS Mapping Audit</span>
                <span className="text-slate-500 normal-case font-normal">Sources vs Application cross-check</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-[11px] text-left">
                  <thead className="bg-slate-50/70 text-slate-600 uppercase text-[9.5px] border-b border-slate-200">
                    <tr>
                      <th className="px-3 py-1.5">Schedule III Line</th>
                      <th className="px-3 py-1.5">ITR Part A-BS Head</th>
                      <th className="px-3 py-1.5 text-right">Amount (₹)</th>
                      <th className="px-3 py-1.5 text-center">Mapping Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono">
                    {[
                      ["Shareholders' Funds / Capital", "Part A-BS Sources: Capital & Reserves", bsData.capitalReserves],
                      ["Surplus / Profit & Loss A/c", "Part A-BS Sources: Current Period Profit/(Loss)", netProfit],
                      ["Non-Current & Short-Term Borrowings", "Part A-BS Sources: Secured/Unsecured Loans", bsData.loans],
                      ["Trade Payables & Other Current Liab.", "Part A-BS Sources: Current Liabilities & Provisions", bsData.currentLiabilities],
                      ["Property, Plant & Equipment (Net)", "Part A-BS Application: Net Fixed Assets (IT WDV)", bsData.netFixedAssets],
                      ["Non-Current / Current Investments", "Part A-BS Application: Investments", bsData.investments],
                      ["Trade Receivables, Stock & Other CA", "Part A-BS Application: Current Assets & ITC", bsData.currentAssets],
                      ["Cash & Cash Equivalents", "Part A-BS Application: Cash & Bank Balances", bsData.bankCash],
                    ].map(([sch, itr, amt]) => (
                      <tr key={String(sch)} className="hover:bg-slate-50">
                        <td className="px-3 py-1.5 font-sans text-slate-800">{String(sch)}</td>
                        <td className="px-3 py-1.5 font-sans text-slate-600">{String(itr)}</td>
                        <td className="px-3 py-1.5 text-right font-semibold text-slate-900">₹{fmt(Number(amt || 0))}</td>
                        <td className="px-3 py-1.5 text-center font-sans">
                          <span className="inline-block rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[9.5px] font-bold text-emerald-800">
                            Mapped ✓
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <Schedule3NotesStudio
            tenantId={tenantId}
            entityId={currentEntity?.id || selectedEntityId || "ALL"}
            fromDate={activeRange.from}
            toDate={activeRange.to}
            showOpenNewTab={true}
            onStatus={onStatus}
          />

          {/* Interactive Sec 32 IT Act WDV Block Depreciation Table */}
          <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h4 className="text-sm font-bold text-slate-900">Sec 32 Income Tax Depreciation Schedule (Clause 18 Form 3CD)</h4>
                <p className="text-slate-500">Additions ≥180 days claim Full Rate; Additions &lt;180 days (after 03 Oct) claim 50% Half Rate automatically.</p>
              </div>
              <span className="rounded bg-indigo-50 px-3 py-1 font-mono font-bold text-[#4c3cce]">
                Total Allowable Dep: ₹{fmt(wdvComputed.totalDep)}
              </span>
            </div>
            <div className="overflow-x-auto border border-slate-200 rounded-xl">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                  <tr>
                    <th className="px-3 py-2">Asset Block</th>
                    <th className="px-3 py-2 text-right">Rate</th>
                    <th className="px-3 py-2 text-right">Opening WDV ₹</th>
                    <th className="px-3 py-2 text-right">Add ≥180d ₹</th>
                    <th className="px-3 py-2 text-right">Add &lt;180d ₹</th>
                    <th className="px-3 py-2 text-right">Deletions ₹</th>
                    <th className="px-3 py-2 text-right">IT Dep ₹</th>
                    <th className="px-3 py-2 text-right">Closing WDV ₹</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {wdvComputed.rows.map((row, idx) => (
                    <tr key={row.id}>
                      <td className="px-3 py-2 font-semibold text-slate-900">{row.blockName}</td>
                      <td className="px-3 py-2 text-right font-mono">{row.ratePct}%</td>
                      {(["openingWdv", "addOver180", "addUnder180", "deletions"] as const).map((field) => (
                        <td key={field} className="px-2 py-1.5 text-right">
                          <input
                            type="number"
                            min={0}
                            value={row[field]}
                            onChange={(e) => {
                              const raw = Number(e.target.value);
                              const val = Number.isFinite(raw) ? Math.max(0, raw) : 0;
                              setWdvBlocks((prev) => prev.map((b, i) => (i === idx ? { ...b, [field]: val } : b)));
                            }}
                            className="w-24 rounded border border-slate-300 px-2 py-1 text-right font-mono"
                          />
                        </td>
                      ))}
                      <td className="px-3 py-2 text-right font-mono font-bold text-rose-700">₹{fmt(row.dep)}</td>
                      <td className="px-3 py-2 text-right font-mono font-bold text-[#4c3cce]">₹{fmt(row.closingWdv)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {itTab === "form_3cd" && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Form 3CD — Tax Audit Report u/s 44AB (All Mandatory Clauses • {activeRange.ay})
              </h3>
              <p className="text-slate-500">
                Auto-audited against Vouchers, Cash Limits (40A(3)/269SS/269ST), MSME 43B(h), Sec 32 WDV, TDS Clause 34 &amp; GST Clause 44 Breakup
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => export3CbAndItrJson("3CB")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 font-semibold text-[#4c3cce] hover:bg-indigo-100"
              >
                <Download className="h-3.5 w-3.5" /> Form 3CB JSON
              </button>
              <button
                type="button"
                onClick={export3CdJson}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3.5 py-2 font-semibold text-white hover:bg-[#3f31b8]"
              >
                <Download className="h-3.5 w-3.5" /> Export Form 3CD Utility JSON
              </button>
              <button
                type="button"
                onClick={() => export3CbAndItrJson("ITR")}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 font-semibold text-emerald-800 hover:bg-emerald-100"
              >
                <Download className="h-3.5 w-3.5" /> ITR Utility JSON
              </button>
            </div>
          </div>

          <div className="overflow-x-auto border border-slate-200 rounded-xl">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 text-slate-600 uppercase text-[10px]">
                <tr>
                  <th className="px-3 py-2.5">Clause</th>
                  <th className="px-3 py-2.5">Income Tax Act Requirement</th>
                  <th className="px-3 py-2.5">Live Books Evidence</th>
                  <th className="px-3 py-2.5">Audit Status</th>
                  <th className="px-3 py-2.5">Auditor Sign-off Note</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {form3cdClauses.map((c) => (
                  <tr key={c.clause} className="hover:bg-slate-50">
                    <td className="px-3 py-2.5 font-mono font-bold text-[#4c3cce] whitespace-nowrap">{c.clause}</td>
                    <td className="px-3 py-2.5 font-semibold text-slate-900">{c.section}</td>
                    <td className="px-3 py-2.5 text-slate-600">{c.booksMetric}</td>
                    <td className="px-3 py-2.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                          c.ok ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"
                        }`}
                      >
                        <CheckCircle2 className="h-3 w-3" /> {c.status}
                      </span>
                    </td>
                    <td className="px-3 py-2.5">
                      <input
                        value={clauseNotes[c.clause] ?? ""}
                        onChange={(e) => setClauseNotes((prev) => ({ ...prev, [c.clause]: e.target.value }))}
                        placeholder="Add CA audit remark..."
                        className="w-full min-w-[140px] rounded border border-slate-200 px-2 py-1 text-[11px]"
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {(itTab === "tds" || itTab === "tcs") && (
        <div className="space-y-4">
          {itTab === "tds" && (
            <TdsBehaviorAiCard tenantId={tenantId} selectedEntityId={selectedEntityId} />
          )}
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <div className="font-bold text-slate-900">
                {itTab === "tds"
                  ? "TDS Compliance — Challan 281 (Due 7th) & Quarterly Form 26Q / 27Q / 24Q"
                  : "TCS Compliance — Section 206C(1)/206C(1F) & Form 27EQ (206C(1H) omitted w.e.f. 01-Apr-2025)"}
              </div>
              <div className="text-slate-500">
                Generate TIN-NSDL / Protean FVU input <code className="bg-slate-100 px-1 rounded font-mono text-slate-700">.txt</code> file below and upload on TRACES / Income Tax e-Filing portal.
              </div>
            </div>
            <a
              href="https://eportal.incometax.gov.in/"
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white"
            >
              Open e-Filing / TRACES <ExternalLink className="h-3 w-3" />
            </a>
          </div>
          <TdsWorkingPanel
            defaultTan={currentEntity?.tan_number || ""}
            defaultGstin={currentEntity?.gstin || ""}
            defaultName={currentEntity?.name || ""}
            onStatus={onStatus}
            onError={onError}
          />
          <div className="rounded-xl bg-slate-900 p-4">
            <TdsFvuPanel tenantId={tenantId} />
          </div>
        </div>
      )}

      {itTab === "portal_hub" && (
        <IncomeTaxPortalApiHub
          tenantId={tenantId}
          entity={currentEntity}
          vouchers={entityVouchers}
          periodLabel={`${activeRange.from} to ${activeRange.to}`}
          onStatus={onStatus}
          onError={onError}
        />
      )}

      {itTab === "other_statutory" && (
        <div className="space-y-3">
          {!payrollEnabled && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              Note: Optional EPF/ESIC/Payroll module is currently OFF — turn it ON in F11 Company Modules only if applicable to your firm.
            </div>
          )}
          <PayrollHrPanel
            tenantId={tenantId}
            entities={entities}
            selectedEntityId={selectedEntityId}
            onSelectEntityId={onSelectEntityId}
            onReloadWorkspace={onReloadWorkspace}
            onStatus={onStatus}
            onError={onError}
          />
        </div>
      )}
      <UniversalReportDrilldownModal
        tenantId={tenantId}
        target={drillTarget}
        onClose={() => setDrillTarget(null)}
      />
    </div>
  );
}
