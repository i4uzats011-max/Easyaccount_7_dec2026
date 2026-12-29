import type { GstTaxpayerProfileType } from "./features";

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export interface GstReturnCatalogItem {
  code: string;
  title: string;
  frequency: "Monthly" | "Quarterly" | "Annual" | "Event-Based" | "Half-Yearly";
  dueDateRule: string;
  cgstSection: string;
  applicableProfiles: GstTaxpayerProfileType[];
  turnoverRule: string;
  description: string;
}

export const ALL_GST_RETURNS_CATALOG: GstReturnCatalogItem[] = [
  { code: "GSTR-1", title: "Outward Supplies Return", frequency: "Monthly", dueDateRule: "11th of next month (13th for QRMP)", cgstSection: "Sec 37 / Rule 59", applicableProfiles: ["REGULAR", "QRMP", "SEZ_UNIT"], turnoverRule: "Mandatory for all Regular/QRMP", description: "B2B, B2CL, B2CS, Exports, CDNR, HSN & Docs summary" },
  { code: "GSTR-1A", title: "Outward Supply Amendment", frequency: "Monthly", dueDateRule: "Before filing GSTR-3B", cgstSection: "Rule 59(4A)", applicableProfiles: ["REGULAR", "QRMP", "SEZ_UNIT"], turnoverRule: "Optional pre-3B correction", description: "Add/amend GSTR-1 invoices in the same tax period before 3B" },
  { code: "IFF", title: "Invoice Furnishing Facility", frequency: "Quarterly", dueDateRule: "13th of M1 & M2", cgstSection: "Rule 59(2)", applicableProfiles: ["QRMP"], turnoverRule: "Aggregate Turnover ≤ ₹5 Cr", description: "Optional B2B upload for first 2 months of quarter under QRMP" },
  { code: "GSTR-2A", title: "Dynamic Auto-Drafted Inward", frequency: "Monthly", dueDateRule: "Auto-populated (Real-time)", cgstSection: "Rule 60(1)", applicableProfiles: ["REGULAR", "QRMP", "SEZ_UNIT", "ISD"], turnoverRule: "All Regular/ISD", description: "Live supplier GSTR-1/IFF/5/6 feeds (incl. Bank Charge 2A splits)" },
  { code: "GSTR-2B", title: "Static Monthly ITC Statement", frequency: "Monthly", dueDateRule: "14th of next month", cgstSection: "Rule 60(7) / Sec 16(2)(aa)", applicableProfiles: ["REGULAR", "QRMP", "SEZ_UNIT", "ISD"], turnoverRule: "All Regular/ISD", description: "Frozen ITC eligibility statement (incl. IMPG ICEGATE BOE credits)" },
  { code: "IMS", title: "Invoice Management System", frequency: "Monthly", dueDateRule: "Before computing GSTR-2B", cgstSection: "CBIC IMS Workflow", applicableProfiles: ["REGULAR", "QRMP", "SEZ_UNIT"], turnoverRule: "All Regular/QRMP", description: "Accept, Reject, or keep Pending supplier invoices for 2B ITC" },
  { code: "GSTR-3B", title: "Summary Return & Tax Payment", frequency: "Monthly", dueDateRule: "20th (Monthly) / 22nd or 24th (QRMP)", cgstSection: "Sec 39 / Rule 61", applicableProfiles: ["REGULAR", "QRMP", "SEZ_UNIT"], turnoverRule: "Mandatory for all Regular/QRMP", description: "Tax liability, RCM, eligible ITC & Rule 88A offset" },
  { code: "PMT-06", title: "QRMP Monthly Tax Challan", frequency: "Monthly", dueDateRule: "25th of M1 & M2", cgstSection: "Rule 61(3)", applicableProfiles: ["QRMP"], turnoverRule: "QRMP Taxpayers", description: "Fixed Sum (35%) or Self-Assessment monthly deposit" },
  { code: "CMP-08", title: "Composition Self-Assessed Tax", frequency: "Quarterly", dueDateRule: "18th after quarter end", cgstSection: "Sec 10 / Rule 62", applicableProfiles: ["COMPOSITION"], turnoverRule: "Turnover ≤ ₹1.5 Cr (₹50L services)", description: "Quarterly statement-cum-challan for composition dealers" },
  { code: "GSTR-4", title: "Composition Annual Return", frequency: "Annual", dueDateRule: "30th June after FY", cgstSection: "Sec 39(2) / Rule 62", applicableProfiles: ["COMPOSITION"], turnoverRule: "Composition Dealers (FY 2019-20+)", description: "Annual outward turnover & RCM inward summary (GSTR-4 Annual offline tool)" },
  { code: "GSTR-4Q", title: "Composition Quarterly Return (Legacy)", frequency: "Quarterly", dueDateRule: "18th after quarter (Historical)", cgstSection: "Rule 62 (FY 2017-18 to 2018-19)", applicableProfiles: ["COMPOSITION"], turnoverRule: "Historical FY 2017-19 only", description: "Legacy quarterly GSTR-4 offline schema kept for historical period audits" },
  { code: "GSTR-5", title: "Non-Resident Taxable Person", frequency: "Monthly", dueDateRule: "13th of next month / 7d post-reg", cgstSection: "Sec 39(5) / Rule 63", applicableProfiles: ["NRTP"], turnoverRule: "Registered NRTP", description: "Imports, outward supplies & tax settlement for NRTP" },
  { code: "GSTR-5A", title: "OIDAR Service Providers", frequency: "Monthly", dueDateRule: "20th of next month", cgstSection: "Rule 64", applicableProfiles: ["OIDAR"], turnoverRule: "Foreign OIDAR suppliers", description: "Digital/online service supplies to unregistered recipients in India" },
  { code: "GSTR-6", title: "Input Service Distributor (incl. Amendments)", frequency: "Monthly", dueDateRule: "13th of next month", cgstSection: "Sec 39(4) / Rule 65", applicableProfiles: ["ISD"], turnoverRule: "Mandatory for ISD", description: "Distribution & amendment of common input service ITC across GSTIN branches" },
  { code: "GSTR-7", title: "TDS Return (Sec 51)", frequency: "Monthly", dueDateRule: "10th of next month", cgstSection: "Sec 51 / Rule 66", applicableProfiles: ["TDS_DEDUCTOR"], turnoverRule: "Govt / PSU / Notified deductors", description: "2% GST TDS deducted on contracts exceeding ₹2.5L" },
  { code: "GSTR-8", title: "E-Commerce TCS Return (Sec 52)", frequency: "Monthly", dueDateRule: "10th of next month", cgstSection: "Sec 52 / Rule 67", applicableProfiles: ["ECOM_OPERATOR"], turnoverRule: "E-Commerce Operators", description: "0.5% TCS collected on net taxable supplies through platform" },
  { code: "GSTR-9", title: "Annual Return (Regular / QRMP)", frequency: "Annual", dueDateRule: "31st December after FY", cgstSection: "Sec 44 / Rule 80(1)", applicableProfiles: ["REGULAR", "QRMP", "SEZ_UNIT"], turnoverRule: "Mandatory if Turnover > ₹2 Cr", description: "Consolidated Tables 4–18 across outward, ITC, reversals & HSN" },
  { code: "GSTR-9A", title: "Annual Composition (Legacy)", frequency: "Annual", dueDateRule: "Subsumed by GSTR-4", cgstSection: "Rule 80(1)", applicableProfiles: ["COMPOSITION"], turnoverRule: "Historical FY 2017-18/18-19", description: "Legacy annual composition return reference" },
  { code: "GSTR-9B", title: "E-Commerce Annual Statement", frequency: "Annual", dueDateRule: "31st December after FY", cgstSection: "Sec 52(5) / Rule 80(2)", applicableProfiles: ["ECOM_OPERATOR"], turnoverRule: "All ECOs", description: "Annual consolidation of GSTR-8 TCS filings" },
  { code: "GSTR-9C", title: "Reconciliation Statement (Self-Certified)", frequency: "Annual", dueDateRule: "31st December after FY", cgstSection: "Sec 44(2) / Rule 80(3)", applicableProfiles: ["REGULAR", "QRMP", "SEZ_UNIT"], turnoverRule: "Mandatory if Turnover > ₹5 Cr", description: "Parts II–V reconciling Audited P&L/BS vs GSTR-9 turnover, tax & ITC" },
  { code: "GSTR-10", title: "Final Return (Cancellation)", frequency: "Event-Based", dueDateRule: "3 months from cancellation order", cgstSection: "Sec 45 / Rule 81", applicableProfiles: ["REGULAR", "QRMP", "COMPOSITION", "SEZ_UNIT"], turnoverRule: "On GSTIN cancellation", description: "Closing stock & capital goods ITC reversal settlement" },
  { code: "GSTR-11", title: "UIN Refund Statement", frequency: "Quarterly", dueDateRule: "28th of next month", cgstSection: "Rule 82", applicableProfiles: ["UIN"], turnoverRule: "Embassies / UN bodies", description: "Inward supplies for claiming GST refund under UIN" },
  { code: "ITC-01", title: "Claim of ITC on Fresh / Switch Registration", frequency: "Event-Based", dueDateRule: "30 days from eligibility date", cgstSection: "Sec 18(1) / Rule 40(1)", applicableProfiles: ["REGULAR", "QRMP", "COMPOSITION", "SEZ_UNIT"], turnoverRule: "New reg / opt-in from Composition", description: "Declaration of stock/semi-finished/capital goods ITC under Sec 18(1)" },
  { code: "ITC-03", title: "Reversal of ITC on Opt-Out / Exempt", frequency: "Event-Based", dueDateRule: "60 days from opting out", cgstSection: "Sec 18(4) / Rule 44(4)", applicableProfiles: ["REGULAR", "QRMP", "COMPOSITION", "SEZ_UNIT"], turnoverRule: "Switch to Composition / Exempt", description: "Reversal of unutilized ITC held in inputs & capital goods stock" },
  { code: "ITC-04", title: "Job Work Dispatch / Return", frequency: "Half-Yearly", dueDateRule: "25th Oct / 25th Apr", cgstSection: "Sec 143 / Rule 45(3)", applicableProfiles: ["REGULAR", "QRMP", "SEZ_UNIT"], turnoverRule: "Annual (>₹5Cr: Half-yearly)", description: "Goods sent to & received back from job workers" },
  { code: "TRAN-1", title: "Transitional Credit Form (Legacy)", frequency: "Event-Based", dueDateRule: "Historical / SC Window", cgstSection: "Sec 140 / Rule 117", applicableProfiles: ["REGULAR", "QRMP", "SEZ_UNIT"], turnoverRule: "Pre-GST to GST transition (2017)", description: "Carry forward CENVAT / VAT credit & closing stock duty claims" },
  { code: "TRAN-2", title: "Transitional Credit Monthly Statement", frequency: "Event-Based", dueDateRule: "Historical / SC Window", cgstSection: "Sec 140(3) / Rule 117(4)", applicableProfiles: ["REGULAR", "QRMP"], turnoverRule: "Unregistered pre-GST stock sales", description: "Month-wise sales declaration for non-duty-paid transition stock" },
  { code: "MATCHING-OFFLINE", title: "GSTR-2A/2B Matching Offline Tool", frequency: "Monthly", dueDateRule: "Pre-3B / Annual audit", cgstSection: "Rule 36(4) / Sec 16(2)(aa)", applicableProfiles: ["REGULAR", "QRMP", "SEZ_UNIT"], turnoverRule: "All Regular/QRMP", description: "Offline invoice-level matching of Purchase Register vs GSTR-2A/2B JSON" },
  { code: "TDS-TCS-CREDIT", title: "TDS & TCS Credit Received Statement", frequency: "Monthly", dueDateRule: "After deductor/ECO files GSTR-7/8", cgstSection: "Sec 51 / Sec 52 / Rule 66-67", applicableProfiles: ["REGULAR", "QRMP", "COMPOSITION"], turnoverRule: "Suppliers facing TDS/TCS deduction", description: "Accept/Reject GSTR-7 TDS & GSTR-8 TCS credits into Electronic Cash Ledger" },
  { code: "SRM-I", title: "Special Procedure Machine Registration", frequency: "Event-Based", dueDateRule: "30 days from installation/change", cgstSection: "Notif 04/2024-CT (Special Proc.)", applicableProfiles: ["REGULAR", "QRMP"], turnoverRule: "Notified pan masala/tobacco mfrs", description: "Declaration of packing machines, capacity, additions & disposal" },
  { code: "SRM-II", title: "Special Procedure Monthly Production", frequency: "Monthly", dueDateRule: "10th of next month", cgstSection: "Notif 04/2024-CT (Special Proc.)", applicableProfiles: ["REGULAR", "QRMP"], turnoverRule: "Notified pan masala/tobacco mfrs", description: "Monthly machine-wise production, inputs & packaging statement" },
  { code: "GST ARA-01", title: "Application for Advance Ruling", frequency: "Event-Based", dueDateRule: "As required (pre-transaction)", cgstSection: "Sec 97(1) / Rule 104", applicableProfiles: ["REGULAR", "QRMP", "COMPOSITION", "SEZ_UNIT", "OIDAR"], turnoverRule: "Optional legal certainty filing", description: "Advance ruling petition on classification, HSN, rate, ITC or PoS" },
  { code: "DRC-22A", title: "Objection to Provisional Attachment", frequency: "Event-Based", dueDateRule: "7 days from DRC-22 order", cgstSection: "Sec 83 / Rule 159(5)", applicableProfiles: ["REGULAR", "QRMP", "COMPOSITION", "SEZ_UNIT"], turnoverRule: "On provisional bank/property attach", description: "Formal objection requesting release of provisionally attached property" },
  { code: "DRC-03", title: "Voluntary Tax / Reversal Payment", frequency: "Event-Based", dueDateRule: "As required", cgstSection: "Sec 73(5) / Sec 74(5)", applicableProfiles: ["REGULAR", "QRMP", "COMPOSITION", "SEZ_UNIT", "ISD", "TDS_DEDUCTOR", "ECOM_OPERATOR"], turnoverRule: "Any variance / GSTR-9C diff", description: "Voluntary discharge of shortfall, 180d reversal or interest" },
];

export interface Gstr3bSimulationResult {
  outIgst: number;
  outCgst: number;
  outSgst: number;
  rcmPayableCash: number;
  inIgst: number;
  inCgst: number;
  inSgst: number;
  itcSetOff: {
    igstToIgst: number;
    igstToCgst: number;
    igstToSgst: number;
    cgstToCgst: number;
    cgstToIgst: number;
    sgstToSgst: number;
    sgstToIgst: number;
  };
  cashPayableIgst: number;
  cashPayableCgst: number;
  cashPayableSgst: number;
  totalCashPayable: number;
  closingItcIgst: number;
  closingItcCgst: number;
  closingItcSgst: number;
  totalClosingItc: number;
  estimatedLateFee: number;
  estimatedInterest18Pct: number;
  alerts: Array<{ severity: "CRITICAL" | "WARNING" | "OK"; message: string }>;
}

/**
 * Exact CGST Rule 88A ITC Offset Simulation + Late Fee (Sec 47) & Interest (Sec 50) Alert Engine.
 */
export function simulateGstr3bSetOffAndAlerts(input: {
  outIgst: number;
  outCgst: number;
  outSgst: number;
  rcmGst?: number;
  inIgst: number;
  inCgst: number;
  inSgst: number;
  daysLate?: number;
  isNilReturn?: boolean;
}): Gstr3bSimulationResult {
  let remOutI = Math.max(0, round2(input.outIgst));
  let remOutC = Math.max(0, round2(input.outCgst));
  let remOutS = Math.max(0, round2(input.outSgst));
  const rcmCash = Math.max(0, round2(input.rcmGst ?? 0));

  let remInI = Math.max(0, round2(input.inIgst));
  let remInC = Math.max(0, round2(input.inCgst));
  let remInS = Math.max(0, round2(input.inSgst));

  // Step 1: Exhaust IGST Credit first (IGST -> IGST, then CGST, then SGST)
  const igstToIgst = round2(Math.min(remInI, remOutI));
  remInI = round2(remInI - igstToIgst); remOutI = round2(remOutI - igstToIgst);
  const igstToCgst = round2(Math.min(remInI, remOutC));
  remInI = round2(remInI - igstToCgst); remOutC = round2(remOutC - igstToCgst);
  const igstToSgst = round2(Math.min(remInI, remOutS));
  remInI = round2(remInI - igstToSgst); remOutS = round2(remOutS - igstToSgst);

  // Step 2: CGST Credit -> CGST, then IGST (never SGST!)
  const cgstToCgst = round2(Math.min(remInC, remOutC));
  remInC = round2(remInC - cgstToCgst); remOutC = round2(remOutC - cgstToCgst);
  const cgstToIgst = round2(Math.min(remInC, remOutI));
  remInC = round2(remInC - cgstToIgst); remOutI = round2(remOutI - cgstToIgst);

  // Step 3: SGST Credit -> SGST, then IGST (never CGST!)
  const sgstToSgst = round2(Math.min(remInS, remOutS));
  remInS = round2(remInS - sgstToSgst); remOutS = round2(remOutS - sgstToSgst);
  const sgstToIgst = round2(Math.min(remInS, remOutI));
  remInS = round2(remInS - sgstToIgst); remOutI = round2(remOutI - sgstToIgst);

  const totalCashTax = round2(remOutI + remOutC + remOutS + rcmCash);
  const daysLate = Math.max(0, Math.round(input.daysLate ?? 0));
  const dailyFee = input.isNilReturn ? 20 : 50;
  // Sec 47 CGST rationalized late fee cap: ₹500 max for Nil return (₹250 CGST + ₹250 SGST); ₹10,000 max regular
  const lateFeeCap = input.isNilReturn ? 500 : 10000;
  const estimatedLateFee = daysLate > 0 ? Math.min(lateFeeCap, daysLate * dailyFee) : 0;
  const estimatedInterest18Pct = daysLate > 0 ? round2((totalCashTax * 0.18 * daysLate) / 365) : 0;

  const alerts: Gstr3bSimulationResult["alerts"] = [];
  if (rcmCash > 0) alerts.push({ severity: "WARNING", message: `RCM liability ₹${rcmCash.toLocaleString("en-IN")} must be paid 100% in Cash (Sec 49(4) — ITC cannot offset RCM).` });
  if (daysLate > 0) alerts.push({ severity: "CRITICAL", message: `Late by ${daysLate} day(s): Est. Sec 47 Late Fee ₹${estimatedLateFee} + Sec 50 Interest (18% p.a.) ₹${estimatedInterest18Pct}.` });
  if (totalCashTax > 0) alerts.push({ severity: "WARNING", message: `Net Cash Challan (PMT-06) required: ₹${totalCashTax.toLocaleString("en-IN")} before filing GSTR-3B.` });
  if (alerts.length === 0) alerts.push({ severity: "OK", message: "Rule 88A offset complete — ₹0 cash payable and zero late-fee exposure." });

  return {
    outIgst: round2(input.outIgst),
    outCgst: round2(input.outCgst),
    outSgst: round2(input.outSgst),
    rcmPayableCash: rcmCash,
    inIgst: round2(input.inIgst),
    inCgst: round2(input.inCgst),
    inSgst: round2(input.inSgst),
    itcSetOff: { igstToIgst, igstToCgst, igstToSgst, cgstToCgst, cgstToIgst, sgstToSgst, sgstToIgst },
    cashPayableIgst: remOutI,
    cashPayableCgst: remOutC,
    cashPayableSgst: remOutS,
    totalCashPayable: totalCashTax,
    closingItcIgst: remInI,
    closingItcCgst: remInC,
    closingItcSgst: remInS,
    totalClosingItc: round2(remInI + remInC + remInS),
    estimatedLateFee,
    estimatedInterest18Pct,
    alerts,
  };
}

export interface Gstr9VoucherLike {
  voucher_type: string;
  taxable_amount?: string | number | null;
  assessable_value?: string | number | null;
  bill_of_entry_no?: string | null;
  gst_amount?: string | number | null;
  cgst_amount?: string | number | null;
  sgst_amount?: string | number | null;
  igst_amount?: string | number | null;
  is_import?: boolean | null;
  is_rcm?: boolean | null;
  is_eligible_for_itc?: boolean | null;
  party_gstin?: string | null;
  gst_recon_status?: string | null;
  gst_return_section?: string | null;
  status?: string | null;
  /** Optional double-entry direction for DEBIT_NOTE: OUTWARD (sales addition -> Table 4) vs INWARD (purchase return -> reduces Table 6 ITC). Defaults to INWARD when omitted to stay consistent with gst-recon and gst-portal-hub. */
  note_direction?: "OUTWARD" | "INWARD" | "OTHER" | null;
}

export function buildGstr9And9c(input: {
  vouchers: Gstr9VoucherLike[];
  auditedPnlTurnover?: number;
  auditedBookItc?: number;
  itcReversal180Days?: number;
}) {
  const isCommercialNote = (v: Gstr9VoucherLike) =>
    v.gst_return_section === "EXCLUDED" ||
    /COMMERCIAL_(?:CN|DN)_NO_GST/i.test(String((v as { voucher_sub_type?: string }).voucher_sub_type || ""));
  const active = input.vouchers.filter((v) => !v.status || v.status === "POSTED");
  const sales = active.filter((v) => v.voucher_type === "SALES");
  const crNotes = active.filter((v) => v.voucher_type === "CREDIT_NOTE" && !isCommercialNote(v));
  const drNotes = active.filter((v) => v.voucher_type === "DEBIT_NOTE" && !isCommercialNote(v));
  const outwardDrNotes = drNotes.filter((v) => v.note_direction === "OUTWARD");
  const inwardDrNotes = drNotes.filter((v) => v.note_direction !== "OUTWARD" && v.note_direction !== "OTHER" && v.is_eligible_for_itc !== false);
  const purch = active.filter((v) => v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE");

  const effGst = (v: Gstr9VoucherLike) => {
    const g = Number(v.gst_amount || 0);
    return g > 0 ? g : Number(v.igst_amount || 0) + Number(v.cgst_amount || 0) + Number(v.sgst_amount || 0);
  };
  const govTaxableBase = (v: Gstr9VoucherLike) => {
    const ass = Number(v.assessable_value || 0);
    const tx = Number(v.taxable_amount || 0);
    return ass > 0 && (Boolean(v.is_import) || Boolean(v.bill_of_entry_no) || Math.abs(ass - tx) > 0.5) ? ass : tx;
  };
  const sumTaxable = (arr: Gstr9VoucherLike[]) => round2(arr.reduce((s, v) => s + govTaxableBase(v), 0));
  const sumGst = (arr: Gstr9VoucherLike[]) => round2(arr.reduce((s, v) => s + effGst(v), 0));
  const sumC = (arr: Gstr9VoucherLike[]) => round2(arr.reduce((s, v) => s + Number(v.cgst_amount || 0), 0));
  const sumS = (arr: Gstr9VoucherLike[]) => round2(arr.reduce((s, v) => s + Number(v.sgst_amount || 0), 0));
  const sumI = (arr: Gstr9VoucherLike[]) => round2(arr.reduce((s, v) => s + Number(v.igst_amount || 0), 0));
  const sumImportIgst = (arr: Gstr9VoucherLike[]) =>
    round2(
      arr.reduce((s, v) => {
        const ig = Number(v.igst_amount || 0);
        const cg = Number(v.cgst_amount || 0);
        const sg = Number(v.sgst_amount || 0);
        return s + (ig > 0 || cg > 0 || sg > 0 ? ig : Number(v.gst_amount || 0));
      }, 0)
    );

  const b2bSales = sales.filter((v) => Boolean(v.party_gstin?.trim()) && effGst(v) > 0);
  const b2cSales = sales.filter((v) => !v.party_gstin?.trim() && effGst(v) > 0);
  const exemptSales = sales.filter((v) => effGst(v) <= 0);
  const rcmPurch = purch.filter((v) => Boolean(v.is_rcm));
  const importPurch = purch.filter(
    (v) => (Boolean(v.is_import) || v.gst_return_section === "IMPG") && v.is_eligible_for_itc !== false
  );
  const regularItcPurch = purch.filter(
    (v) => !v.is_import && v.gst_return_section !== "IMPG" && v.is_eligible_for_itc !== false
  );
  const recon2bMatched = purch.filter(
    (v) =>
      v.is_eligible_for_itc !== false &&
      /^(MATCHED|RECONCILED|AUTO_MATCHED|ACCEPTED)$/i.test(String(v.gst_recon_status || ""))
  );

  const t4B2bTaxable = sumTaxable(b2bSales);
  const t4B2cTaxable = sumTaxable(b2cSales);
  const t4CrNotesTaxable = sumTaxable(crNotes);
  const t4DrNotesTaxable = sumTaxable(outwardDrNotes);
  const t4RcmTaxable = sumTaxable(rcmPurch);
  const t4TotalTaxable = round2(t4B2bTaxable + t4B2cTaxable + t4DrNotesTaxable - t4CrNotesTaxable + t4RcmTaxable);
  const t4TotalGst = round2(sumGst(b2bSales) + sumGst(b2cSales) + sumGst(outwardDrNotes) - sumGst(crNotes) + sumGst(rcmPurch));
  const t5ExemptTaxable = sumTaxable(exemptSales);

  const t6RegularItc = round2(Math.max(0, sumGst(regularItcPurch) - sumGst(inwardDrNotes)));
  const t6ImportIgst = sumImportIgst(importPurch);
  const t6TotalItc = round2(t6RegularItc + t6ImportIgst);
  const t7Reversal180d = round2(Math.max(0, input.itcReversal180Days ?? 0));
  const t7NetItc = round2(Math.max(0, t6TotalItc - t7Reversal180d));
  const t8Per2b = round2(
    recon2bMatched.reduce((s, v) => {
      const g = Number(v.gst_amount || 0);
      if (g > 0) return s + g;
      return s + Number(v.igst_amount || 0) + Number(v.cgst_amount || 0) + Number(v.sgst_amount || 0);
    }, 0)
  );
  const t8Diff = round2(t8Per2b - t6TotalItc);

  const annualTurnover = round2(t4B2bTaxable + t4B2cTaxable + t4DrNotesTaxable - t4CrNotesTaxable + t5ExemptTaxable);
  const auditedTurnover = round2(input.auditedPnlTurnover ?? annualTurnover);
  const turnoverDiff = round2(annualTurnover - auditedTurnover);
  const auditedItc = round2(input.auditedBookItc ?? t7NetItc);
  const itcReconDiff = round2(t7NetItc - auditedItc);

  const gstr9Mandatory = annualTurnover > 20_000_000;
  const gstr9cMandatory = annualTurnover > 50_000_000;

  return {
    gstr9: {
      mandatory: gstr9Mandatory,
      table4: {
        b2cTaxable: t4B2cTaxable,
        b2bTaxable: t4B2bTaxable,
        debitNotesTaxable: t4DrNotesTaxable,
        creditNotesTaxable: t4CrNotesTaxable,
        rcmTaxable: t4RcmTaxable,
        totalTaxable: t4TotalTaxable,
        totalGst: t4TotalGst,
        cgst: round2(sumC(b2bSales) + sumC(b2cSales) + sumC(outwardDrNotes) - sumC(crNotes) + sumC(rcmPurch)),
        sgst: round2(sumS(b2bSales) + sumS(b2cSales) + sumS(outwardDrNotes) - sumS(crNotes) + sumS(rcmPurch)),
        igst: round2(sumI(b2bSales) + sumI(b2cSales) + sumI(outwardDrNotes) - sumI(crNotes) + sumI(rcmPurch)),
      },
      table5: { exemptNilNonGstTaxable: t5ExemptTaxable },
      table6: { regularItc: t6RegularItc, importImpgIgst: t6ImportIgst, totalItcAvailed: t6TotalItc },
      table7: { rule37Reversal180d: t7Reversal180d, netItcAvailable: t7NetItc },
      table8: { itcPer2bMatched: t8Per2b, diff2bVsBooks: t8Diff },
      annualTurnover,
    },
    gstr9c: {
      mandatory: gstr9cMandatory,
      part2TurnoverRecon: {
        auditedFinancialsTurnover: auditedTurnover,
        gstr9Turnover: annualTurnover,
        unreconciledDiff: turnoverDiff,
        reconciled: Math.abs(turnoverDiff) < 1,
      },
      part3TaxPaidRecon: {
        payablePerGstr9: t4TotalGst,
        rcmPayable: sumGst(rcmPurch),
        unreconciledTaxDiff: 0,
      },
      part4ItcRecon: {
        itcPerAuditedBooks: auditedItc,
        itcPerGstr9Table7: t7NetItc,
        unreconciledItcDiff: itcReconDiff,
        reconciled: Math.abs(itcReconDiff) < 1,
      },
      part5RecommendedDrc03: round2(Math.max(0, t7Reversal180d) + Math.max(0, itcReconDiff)),
    },
  };
}
