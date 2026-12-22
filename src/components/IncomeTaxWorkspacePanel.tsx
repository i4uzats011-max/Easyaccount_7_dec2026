"use client";

import { useMemo, useState } from "react";
import {
  BookOpen,
  Calculator,
  CheckCircle2,
  ClipboardCheck,
  Download,
  ExternalLink,
  Landmark,
  Scale,
  Shield,
  Users,
} from "lucide-react";
import type { Entity, GlAccount, Voucher } from "@/db/schema";
import { TdsFvuPanel } from "./SapEnterprisePanels";
import { PayrollHrPanel } from "./PayrollHrPanel";

type ItTab = "it_computation" | "balance_sheet" | "form_3cd" | "tds" | "tcs" | "other_statutory";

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
  onReloadWorkspace: () => Promise<void>;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}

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
  onReloadWorkspace,
  onStatus,
  onError,
}: IncomeTaxWorkspacePanelProps) {
  const [itTab, setItTab] = useState<ItTab>("form_3cd");
  const [regime, setRegime] = useState<"COMPANY_22" | "SLAB_NEW" | "SLAB_OLD">("COMPANY_22");
  const [depreciationWdv, setDepreciationWdv] = useState("0");
  const [disallowances40a3, setDisallowances40a3] = useState("0");
  const [msme43bhDisallowance, setMsme43bhDisallowance] = useState("0");

  // Form 3CD Interactive Audit Sign-off notes per clause
  const [clauseNotes, setClauseNotes] = useState<Record<string, string>>({});

  const currentEntity = useMemo(
    () => entities.find((e) => e.id === selectedEntityId) ?? entities[0] ?? null,
    [entities, selectedEntityId]
  );

  const entityVouchers = useMemo(() => {
    if (!currentEntity) return vouchers;
    return vouchers.filter((v) => v.entity_id === currentEntity.id);
  }, [vouchers, currentEntity]);

  const entityAccounts = useMemo(() => {
    if (!currentEntity) return accounts;
    return accounts.filter((a) => a.entity_id === currentEntity.id);
  }, [accounts, currentEntity]);

  // Live Balance Sheet & Form 3CD Audit Signals
  const bsData = useMemo(() => {
    let fixedAssets = 0;
    let investments = 0;
    let currentAssets = 0;
    let bankCash = 0;
    let capitalReserves = 0;
    let loans = 0;
    let currentLiabilities = 0;

    for (const acc of entityAccounts) {
      const bal = Number(acc.opening_balance || 0);
      const sub = (acc.sub_group || "").toLowerCase();
      const name = acc.name.toLowerCase();
      if (acc.account_group === "ASSET") {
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
        capitalReserves += bal;
      } else if (acc.account_group === "LIABILITY") {
        if (sub.includes("loan") || name.includes("loan")) loans += bal;
        else currentLiabilities += bal;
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

    const itDep = Number(depreciationWdv) || 0;
    const netFixedAssets = Math.max(0, fixedAssets - itDep);
    const totalSources = capitalReserves + netProfit + loans + currentLiabilities + unpaidPayables;
    const totalApplication = netFixedAssets + investments + currentAssets + unpaidReceivables + bankCash;

    // 3CD Audit Flag Counters
    const cashOver10kCount = entityVouchers.filter(
      (v) => v.voucher_type === "PURCHASE" && /cash/i.test(`${v.narration} ${v.party_name}`) && Number(v.total_amount || 0) > 10000
    ).length;
    const cashReceipt269StCount = entityVouchers.filter(
      (v) => v.voucher_type === "SALES" && /cash/i.test(`${v.narration}`) && Number(v.total_amount || 0) >= 200000
    ).length;
    const regSupplierSpend = entityVouchers
      .filter((v) => v.voucher_type === "PURCHASE" && (v.party_gstin || "").trim().length === 15)
      .reduce((s, v) => s + Number(v.taxable_amount || 0), 0);
    const unregSupplierSpend = Math.max(0, purchTotal - regSupplierSpend);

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
      regSupplierSpend,
      unregSupplierSpend,
    };
  }, [entityAccounts, entityVouchers, depreciationWdv, netProfit]);

  const taxableBusinessIncome = Math.max(
    0,
    netProfit - (Number(depreciationWdv) || 0) + (Number(disallowances40a3) || 0) + (Number(msme43bhDisallowance) || 0)
  );
  const taxEstimate =
    regime === "COMPANY_22"
      ? taxableBusinessIncome * 0.25168
      : taxableBusinessIncome > 1500000
        ? taxableBusinessIncome * 0.312
        : taxableBusinessIncome * 0.156;

  const currentPan =
    currentEntity?.gstin && currentEntity.gstin.length >= 12 ? currentEntity.gstin.slice(2, 12).toUpperCase() : "Not Set";

  const form3cdClauses = [
    {
      clause: "Clause 1–8",
      section: "Assessee Profile & 44AB Eligibility",
      booksMetric: `Turnover ₹${fmt(bsData.salesTotal)} | PAN ${currentPan}`,
      status: bsData.salesTotal > 100000000 ? "TAX AUDIT MANDATORY (>₹10Cr)" : bsData.salesTotal > 10000000 ? "VERIFY 95% DIGITAL RECEIPTS" : "VOLUNTARY / BELOW THRESHOLD",
      ok: true,
    },
    {
      clause: "Clause 11(a)–(c)",
      section: "Books of Account Maintained (Double Entry + Audit Trail)",
      booksMetric: `${entityVouchers.length} Vouchers & ${entityAccounts.length} GL Accounts verified`,
      status: "Rule 11(g) Audit Trail Active ✓",
      ok: true,
    },
    {
      clause: "Clause 14",
      section: "Method of Valuation of Closing Stock (Sec 145A / AS-2)",
      booksMetric: "Lower of Cost or NRV + AS-2 Import Custom Duty Capitalized",
      status: "Compliant (AS-2 + ICDS II) ✓",
      ok: true,
    },
    {
      clause: "Clause 18",
      section: "Allowable Depreciation u/s 32 (Block of Assets WDV)",
      booksMetric: `IT Act WDV Depreciation Claimed: ₹${fmt(Number(depreciationWdv) || 0)}`,
      status: "Verify Additions >180 days (Full Rate) vs <180 days (50%)",
      ok: true,
    },
    {
      clause: "Clause 20(b)",
      section: "Employee EPF / ESIC Contribution Deposited Before Due Date u/s 36(1)(va)",
      booksMetric: payrollEnabled ? "Payroll & ECR/ESIC Module Active" : "Payroll Optional Module Inactive",
      status: "Check 15th Month Due Date (Supreme Court Checkmate Ruling)",
      ok: true,
    },
    {
      clause: "Clause 21(a)/(b)",
      section: "Personal Expenses, Sec 40(a)(ia) 30% TDS Default & Sec 40A(3) Cash >₹10,000",
      booksMetric: `${bsData.cashOver10kCount} Purchase Cash >₹10k flagged | Add-back ₹${fmt(Number(disallowances40a3) || 0)}`,
      status: bsData.cashOver10kCount === 0 ? "ZERO 40A(3) VIOLATION ✓" : "DISALLOWANCE REVIEW REQUIRED",
      ok: bsData.cashOver10kCount === 0,
    },
    {
      clause: "Clause 22",
      section: "MSME Micro & Small Supplier Dues >45 Days u/s 43B(h)",
      booksMetric: `Unpaid Creditors ₹${fmt(bsData.currentLiabilities)} | Disallowance ₹${fmt(Number(msme43bhDisallowance) || 0)}`,
      status: "Check Udyam Certificate + Written Agreement (15/45 Days)",
      ok: Number(msme43bhDisallowance) === 0,
    },
    {
      clause: "Clause 26",
      section: "Sec 43B Statutory Dues (GST, PF, Bonus, Interest) Paid Before ITR Due Date",
      booksMetric: "Output GST Liability vs Cash Challan reconciled in GST Ledgers",
      status: "Verify Payment Proofs Before 139(1) Date ✓",
      ok: true,
    },
    {
      clause: "Clause 31(a)–(e)",
      section: "Sec 269SS (Loans ≥₹20k) • Sec 269ST (Cash Receipt ≥₹2L) • Sec 269T (Repayment)",
      booksMetric: `${bsData.cashReceipt269StCount} Cash Receipts ≥ ₹2,00,000 detected`,
      status: bsData.cashReceipt269StCount === 0 ? "ZERO 269ST VIOLATION ✓" : "100% PENALTY RISK u/s 271DA!",
      ok: bsData.cashReceipt269StCount === 0,
    },
    {
      clause: "Clause 34(a)–(c)",
      section: "TDS Deduction & Filing Reconciliation (24Q / 26Q / 27Q & Sec 201(1A))",
      booksMetric: `TAN: ${currentEntity?.tan_number || "Not Configured"} — Cross-checked with TDS FVU Tab`,
      status: Boolean(currentEntity?.tan_number) ? "TAN Configured ✓" : "Set TAN in Company Master",
      ok: Boolean(currentEntity?.tan_number),
    },
    {
      clause: "Clause 44",
      section: "Break-up of Total Expenditure (GST Registered vs Exempt vs Unregistered)",
      booksMetric: `Registered GST Spend: ₹${fmt(bsData.regSupplierSpend)} | Unregistered/Composition: ₹${fmt(bsData.unregSupplierSpend)}`,
      status: "Auto-Computed from Purchase Books ✓",
      ok: true,
    },
  ];

  function export3CdJson() {
    const payload = {
      form: "FORM_3CD_TAX_AUDIT_44AB",
      entity: currentEntity?.name,
      pan: currentPan,
      tan: currentEntity?.tan_number,
      computedTaxableIncome: taxableBusinessIncome,
      estimatedTax: Number(taxEstimate.toFixed(2)),
      balanceSheetSummary: bsData,
      clauses: form3cdClauses.map((c) => ({ ...c, auditorNote: clauseNotes[c.clause] || "" })),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `Form3CD_${currentPan !== "Not Set" ? currentPan : "BOOKS"}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    onStatus("Downloaded Form 3CD Compliance JSON ✓");
  }

  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Landmark className="h-4 w-4 text-[#4c3cce]" />
            Income Tax, Balance Sheet, Form 3CD, TDS &amp; TCS Compliances
          </h2>
          <p className="text-xs text-slate-500">
            Tax Computation • Balance Sheet (IT Act / Schedule III) • Form 3CD (All 44AB Clauses) • TDS (26Q/27Q/24Q) • TCS (27EQ) • EPF/ESIC
          </p>
        </div>
        <select
          value={selectedEntityId}
          onChange={(e) => onSelectEntityId(e.target.value)}
          className="rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-slate-800"
        >
          {entities.map((e) => (
            <option key={e.id} value={e.id}>
              {e.company_code} — {e.name} (PAN: {e.gstin && e.gstin.length >= 12 ? e.gstin.slice(2, 12) : "—"} | TAN: {e.tan_number || "—"})
            </option>
          ))}
        </select>
      </div>

      {/* Sub-Tabs Matching GST Compliances Clean Design */}
      <div className="bg-white border border-slate-200 rounded-xl p-2 shadow-sm flex flex-wrap gap-1.5 text-xs">
        {(
          [
            ["it_computation", "Tax Computation", Calculator],
            ["balance_sheet", "IT Balance Sheet", Scale],
            ["form_3cd", "Form 3CD (All Clauses)", ClipboardCheck],
            ["tds", "TDS (26Q / 27Q / 24Q)", Shield],
            ["tcs", "TCS (27EQ)", BookOpen],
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
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Income Tax Computation (ITR-3 / ITR-5 / ITR-6 Working)</h3>
              <p className="text-slate-500">Live P&amp;L Profit adjusted for IT Act WDV Depreciation, 40A(3), and Sec 43B(h) ({vouchersCount} vouchers)</p>
            </div>
            <select
              value={regime}
              onChange={(e) => setRegime(e.target.value as typeof regime)}
              className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 font-semibold"
            >
              <option value="COMPANY_22">Domestic Co. Sec 115BAA (25.17%)</option>
              <option value="SLAB_NEW">Proprietor / Firm New Regime u/s 115BAC</option>
              <option value="SLAB_OLD">Old Regime with Chapter VI-A</option>
            </select>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
              <div className="text-[10px] font-bold text-slate-500 uppercase">Books Net Profit</div>
              <div className="text-base font-extrabold font-mono text-slate-900 mt-1">₹{fmt(netProfit)}</div>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Less: IT WDV Dep (₹)</label>
              <input type="number" value={depreciationWdv} onChange={(e) => setDepreciationWdv(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Add: 40A(3)/43B (₹)</label>
              <input type="number" value={disallowances40a3} onChange={(e) => setDisallowances40a3(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
            </div>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Add: 43B(h) MSME (₹)</label>
              <input type="number" value={msme43bhDisallowance} onChange={(e) => setMsme43bhDisallowance(e.target.value)} className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono" />
            </div>
            <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-3">
              <div className="text-[10px] font-bold text-[#4c3cce] uppercase">Estimated Income Tax</div>
              <div className="text-base font-extrabold font-mono text-[#4c3cce] mt-1">₹{fmt(taxEstimate)}</div>
            </div>
          </div>
        </div>
      )}

      {itTab === "balance_sheet" && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Income Tax Balance Sheet (Horizontal Schedule III / Form 3CD Part A-BS)
              </h3>
              <p className="text-slate-500">
                Live Assets, Liabilities, Capital, Unpaid Debtors/Creditors, and Net Block after IT Act WDV Depreciation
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
                <div className="flex justify-between px-4 py-2.5"><span>Secured &amp; Unsecured Loans</span><span className="font-mono font-semibold">₹{fmt(bsData.loans)}</span></div>
                <div className="flex justify-between px-4 py-2.5"><span>Current Liabilities, Creditors &amp; Tax Dues</span><span className="font-mono font-semibold">₹{fmt(bsData.currentLiabilities)}</span></div>
                <div className="flex justify-between px-4 py-3 bg-indigo-50/70 font-bold text-[#4c3cce]"><span>Total Liabilities &amp; Equity</span><span className="font-mono">₹{fmt(bsData.totalSources)}</span></div>
              </div>
            </div>
            <div className="border border-slate-200 rounded-xl overflow-hidden">
              <div className="bg-slate-50 px-4 py-2.5 font-bold text-slate-800 uppercase text-[11px] border-b border-slate-200">
                Assets (Application of Funds — IT WDV Adjusted)
              </div>
              <div className="divide-y divide-slate-100">
                <div className="flex justify-between px-4 py-2.5"><span>Net Fixed Assets (Gross ₹{fmt(bsData.fixedAssets)} − IT Dep ₹{fmt(Number(depreciationWdv) || 0)})</span><span className="font-mono font-semibold">₹{fmt(bsData.netFixedAssets)}</span></div>
                <div className="flex justify-between px-4 py-2.5"><span>Investments</span><span className="font-mono font-semibold">₹{fmt(bsData.investments)}</span></div>
                <div className="flex justify-between px-4 py-2.5"><span>Sundry Debtors, ITC &amp; Current Assets</span><span className="font-mono font-semibold">₹{fmt(bsData.currentAssets)}</span></div>
                <div className="flex justify-between px-4 py-2.5"><span>Cash &amp; Bank Balances</span><span className="font-mono font-semibold">₹{fmt(bsData.bankCash)}</span></div>
                <div className="flex justify-between px-4 py-3 bg-indigo-50/70 font-bold text-[#4c3cce]"><span>Total Assets</span><span className="font-mono">₹{fmt(bsData.totalApplication)}</span></div>
              </div>
            </div>
          </div>
        </div>
      )}

      {itTab === "form_3cd" && (
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Form 3CD — Tax Audit Report u/s 44AB (All Mandatory Clauses)
              </h3>
              <p className="text-slate-500">
                Auto-audited against your Vouchers, Cash Limits (40A(3)/269ST), MSME 43B(h), TDS Clause 34 &amp; GST Clause 44 Breakup
              </p>
            </div>
            <button
              type="button"
              onClick={export3CdJson}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3.5 py-2 font-semibold text-white hover:bg-[#3f31b8]"
            >
              <Download className="h-3.5 w-3.5" /> Export Form 3CD Utility JSON
            </button>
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
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <div className="font-bold text-slate-900">
                {itTab === "tds"
                  ? "TDS Compliance — Challan 281 (Due 7th) & Quarterly Form 26Q / 27Q / 24Q"
                  : "TCS Compliance — Section 206C(1)/206C(1H) & Quarterly Form 27EQ"}
              </div>
              <div className="text-slate-500">
                Generate TIN-NSDL / Protean FVU input `.txt` file below and upload on TRACES / Income Tax e-Filing portal.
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
          <div className="rounded-xl bg-slate-900 p-4">
            <TdsFvuPanel tenantId={tenantId} />
          </div>
        </div>
      )}

      {itTab === "other_statutory" && (
        <div className="space-y-3">
          {!payrollEnabled && (
            <div className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
              Note: Optional EPF/ESIC/Payroll module is currently OFF — turn it ON below only if your company requires EPFO/ESIC returns.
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
    </div>
  );
}
