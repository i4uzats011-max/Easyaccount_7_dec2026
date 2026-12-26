/**
 * A-to-Z ERP Reporting Directory & Form 3CD Clause-by-Clause Coverage Catalog
 * Unifies Accounting, Inventory, GST, Income Tax (Form 3CD), TDS/TCS, Payroll, and Forensic/Audit reports.
 */

export type ReportDirectoryCategory =
  | "ACCOUNTING"
  | "INVENTORY"
  | "GST"
  | "INCOME_TAX_3CD"
  | "TDS_TCS"
  | "PAYROLL"
  | "AUDIT_ALERTS";

export interface A2ZReportEntry {
  id: string;
  title: string;
  category: ReportDirectoryCategory;
  lawOrStandard: string;
  frequency: "Live" | "Monthly" | "Quarterly" | "Annual";
  drillDownDepth: string;
  target:
    | { kind: "display"; reportId: string }
    | { kind: "mode"; mode: "classic" | "executive" | "budgets" }
    | { kind: "tab"; tab: "gst" | "statutory" | "payroll" | "bank" | "master_ledger" | "exceptions" };
}

export const A2Z_REPORTS_CATALOG: A2ZReportEntry[] = [
  // ACCOUNTING (Core Financial Statements & Books)
  { id: "tb", title: "Trial Balance (Tree Rollup)", category: "ACCOUNTING", lawOrStandard: "Double Entry / Ind AS", frequency: "Live", drillDownDepth: "Group → Ledger → Month → Voucher", target: { kind: "display", reportId: "trial_balance" } },
  { id: "bs", title: "Balance Sheet (T-Format / Sch III)", category: "ACCOUNTING", lawOrStandard: "Companies Act Sch III", frequency: "Live", drillDownDepth: "Group → Ledger → Drill-Down", target: { kind: "mode", mode: "classic" } },
  { id: "pnl", title: "Trading & Profit & Loss A/c (+ Rate × Geo Matrix)", category: "ACCOUNTING", lawOrStandard: "Sch III / Ind AS 1", frequency: "Live", drillDownDepth: "Local/IGST/Import/Export × GST %", target: { kind: "mode", mode: "classic" } },
  { id: "cf", title: "Cash Flow Statement", category: "ACCOUNTING", lawOrStandard: "Ind AS 7 / AS 3", frequency: "Live", drillDownDepth: "Operating / Investing / Financing", target: { kind: "display", reportId: "cash_flow" } },
  { id: "ff", title: "Funds Flow Statement", category: "ACCOUNTING", lawOrStandard: "Working Capital Mgmt", frequency: "Live", drillDownDepth: "Sources vs Applications", target: { kind: "display", reportId: "funds_flow" } },
  { id: "daybook", title: "Day Book (All Vouchers)", category: "ACCOUNTING", lawOrStandard: "MCA Rule 11(g)", frequency: "Live", drillDownDepth: "Date → Voucher → Edit Log", target: { kind: "display", reportId: "day_book" } },
  { id: "acct_books", title: "Ledger & Group Books (+ Nature Pivot)", category: "ACCOUNTING", lawOrStandard: "Tally / SAP FBL3N", frequency: "Live", drillDownDepth: "Pivot Nature % → Entry → Source", target: { kind: "display", reportId: "account_books" } },
  { id: "outstandings", title: "Outstandings (AR / AP Ageing)", category: "ACCOUNTING", lawOrStandard: "Sec 16(2) / 43B(h)", frequency: "Live", drillDownDepth: "Party → Bill → FIFO Set-off", target: { kind: "display", reportId: "outstandings" } },
  { id: "ratios", title: "Ratio Analysis Suite (25+ Ratios, 6 Categories)", category: "ACCOUNTING", lawOrStandard: "P&L / BS / CF / Loan / Mgmt", frequency: "Live", drillDownDepth: "GP, EBITDA, DSCR, ICR, CCC, BEP", target: { kind: "mode", mode: "executive" } },
  { id: "forecast", title: "AI Predictive Cash Flow & Working Capital", category: "ACCOUNTING", lawOrStandard: "OLS Trend + AR/AP Schedule", frequency: "Live", drillDownDepth: "30d / 60d / 90d / 6m Scenarios", target: { kind: "mode", mode: "executive" } },
  { id: "forex", title: "Multi-Currency Forex Revaluation", category: "ACCOUNTING", lawOrStandard: "Ind AS 21 / AS 11", frequency: "Live", drillDownDepth: "Spot Mark-to-Market → JV Draft", target: { kind: "mode", mode: "executive" } },
  { id: "reg_all", title: "Sales / Purchase / Journal / Payment / Receipt / Contra Registers", category: "ACCOUNTING", lawOrStandard: "Statutory Books", frequency: "Monthly", drillDownDepth: "Month → Voucher → Source", target: { kind: "display", reportId: "reg_sales" } },
  { id: "master_recon", title: "Cross-Company Master Ledger & AI Statement Recon", category: "ACCOUNTING", lawOrStandard: "PAN Consolidation", frequency: "Live", drillDownDepth: "Upload PDF/Excel/JPG → Mirror Dr/Cr", target: { kind: "tab", tab: "master_ledger" } },

  // INVENTORY
  { id: "stk_sum", title: "Stock Summary (4-Level Drill-Down + ABC Pareto)", category: "INVENTORY", lawOrStandard: "Ind AS 2 / AS 2", frequency: "Live", drillDownDepth: "Item → Month → Buy/Sale → Voucher", target: { kind: "display", reportId: "stock_items" } },
  { id: "stk_val", title: "Inventory Valuation (FIFO vs LIFO vs Weighted Avg)", category: "INVENTORY", lawOrStandard: "Ind AS 2", frequency: "Live", drillDownDepth: "Side-by-side Closing & COGS", target: { kind: "mode", mode: "executive" } },
  { id: "stk_q360", title: "Stock Query 360°", category: "INVENTORY", lawOrStandard: "Tally / MMBE", frequency: "Live", drillDownDepth: "Last Purchase / Sale / Godown", target: { kind: "display", reportId: "stock_query" } },
  { id: "stk_age", title: "Stock Ageing & Slow-Moving Analysis", category: "INVENTORY", lawOrStandard: "Working Capital", frequency: "Live", drillDownDepth: "Age Buckets → SKU", target: { kind: "display", reportId: "ageing_analysis" } },
  { id: "gdn_sum", title: "Godown / Warehouse Summary", category: "INVENTORY", lawOrStandard: "Multi-Location Stock", frequency: "Live", drillDownDepth: "Godown → Item → Qty/Value", target: { kind: "display", reportId: "godown_summary" } },

  // GST (ALL RETURNS & RECON)
  { id: "gstr1", title: "GSTR-1 & GSTR-1A / IFF (Outward Supplies)", category: "GST", lawOrStandard: "CGST Sec 37 / Rule 59", frequency: "Monthly", drillDownDepth: "B2B/B2CL/B2CS/CDNR/HSN", target: { kind: "display", reportId: "gstr1" } },
  { id: "gstr2", title: "GSTR-2A / 2B & IMS Reconciliation", category: "GST", lawOrStandard: "Rule 60 / Sec 16(2)(aa)", frequency: "Monthly", drillDownDepth: "Matched (Green) / Mismatch / Missing", target: { kind: "display", reportId: "gst_recon" } },
  { id: "gstr3b", title: "GSTR-3B & Rule 88A Set-Off Simulator", category: "GST", lawOrStandard: "Sec 39 / Rule 88A", frequency: "Monthly", drillDownDepth: "Offset Matrix + Late Fee/Interest", target: { kind: "display", reportId: "gstr3b" } },
  { id: "gstr9", title: "GSTR-9 Annual Return (Tables 4–8)", category: "GST", lawOrStandard: "Sec 44 / Rule 80(1)", frequency: "Annual", drillDownDepth: "> ₹2 Cr Threshold + JSON", target: { kind: "tab", tab: "gst" } },
  { id: "gstr9c", title: "GSTR-9C Reconciliation Statement (Parts II–V)", category: "GST", lawOrStandard: "Sec 44(2) / Rule 80(3)", frequency: "Annual", drillDownDepth: "Books vs 9 Turnover/ITC + DRC-03", target: { kind: "tab", tab: "gst" } },
  { id: "gst_all", title: "All 23 GST Returns by Company Profile (CMP-08, 4, 5, 5A, 6, 7, 8, 9B, 10, 11, ITC-04)", category: "GST", lawOrStandard: "CGST Rules", frequency: "Monthly", drillDownDepth: "Auto-filtered by Taxpayer Profile", target: { kind: "tab", tab: "gst" } },
  { id: "gst_cmp", title: "GST Portal ITC & Liability Comparison Sheet", category: "GST", lawOrStandard: "Credit (Pur) vs Liab (Sale)", frequency: "Monthly", drillDownDepth: "Month × Books vs 1/2A/2B/3B", target: { kind: "mode", mode: "executive" } },
  { id: "gst_cndn", title: "Credit / Debit Note Engine (Return vs Value Reduction)", category: "GST", lawOrStandard: "CGST Sec 34", frequency: "Live", drillDownDepth: "Auto Credit/Liability Ledger Split", target: { kind: "mode", mode: "executive" } },
  { id: "ewb", title: "Universal E-Way Bill (12 Sub-Supply Types incl. SKD/CKD, BIL, CHL, BOE)", category: "GST", lawOrStandard: "Rule 138", frequency: "Live", drillDownDepth: "Part-A/B + NIC JSON Export", target: { kind: "tab", tab: "gst" } },
  { id: "bk_2a", title: "GSTR-2A ↔ Bank Charges Auto-Split & Recon", category: "GST", lawOrStandard: "SAC 997159", frequency: "Live", drillDownDepth: "Dynamic Taxable Override + Green", target: { kind: "tab", tab: "bank" } },

  // INCOME TAX & FORM 3CD CLAUSE-BY-CLAUSE
  { id: "it_comp", title: "Income Tax Computation (1961 / ITA 2025 Transition)", category: "INCOME_TAX_3CD", lawOrStandard: "115BAA / 115BAC", frequency: "Annual", drillDownDepth: "Gross Total Income → Tax Payable", target: { kind: "tab", tab: "statutory" } },
  { id: "it_adv", title: "Advance Tax Schedule (15/45/75/100% + Sec 234B/234C)", category: "INCOME_TAX_3CD", lawOrStandard: "Sec 208–211", frequency: "Quarterly", drillDownDepth: "Q1–Q4 Shortfall & Interest", target: { kind: "mode", mode: "executive" } },
  { id: "it_dep", title: "Depreciation Schedule — IT Act Block WDV (180d Rule) & Co. Act Sch II", category: "INCOME_TAX_3CD", lawOrStandard: "Sec 32 / Sch II", frequency: "Annual", drillDownDepth: "Block-Wise Opening/Add/Disposal/WDV", target: { kind: "tab", tab: "statutory" } },
  { id: "it_3cd", title: "Form 3CD Tax Audit Report (All Clauses incl. 21(d), 22, 26, 31, 34, 44)", category: "INCOME_TAX_3CD", lawOrStandard: "Sec 44AB / Rule 6G", frequency: "Annual", drillDownDepth: "Clause → Flagged Vouchers", target: { kind: "tab", tab: "statutory" } },
  { id: "it_msme", title: "MSME Form 1 & Sec 43B(h) 45-Day Unpaid Creditors", category: "INCOME_TAX_3CD", lawOrStandard: "Sec 43B(h)", frequency: "Quarterly", drillDownDepth: "PAN-wise >45d Ageing", target: { kind: "display", reportId: "msme_annexure" } },

  // TDS & TCS
  { id: "tds_ch", title: "TDS Monthly Challan Predictor & BSR Auto-Post (26Q/24Q/27Q/27EQ)", category: "TDS_TCS", lawOrStandard: "Sec 192–195 / 206C", frequency: "Monthly", drillDownDepth: "Approve Party → BSR → Auto Ledger Post", target: { kind: "mode", mode: "executive" } },
  { id: "tds_26q", title: "TDS Returns (26Q Resident, 24Q Salary, 27Q Foreign, 27EQ TCS)", category: "TDS_TCS", lawOrStandard: "TRACES / RPU / FVU", frequency: "Quarterly", drillDownDepth: "PAN Valid / 206AA 20% Check", target: { kind: "tab", tab: "statutory" } },

  // PAYROLL
  { id: "pay_run", title: "Salary Register, Payslips, EPFO ECR & ESIC Filing", category: "PAYROLL", lawOrStandard: "EPF / ESIC / PT / Sec 192", frequency: "Monthly", drillDownDepth: "Employee → Attendance → P&L Cost", target: { kind: "tab", tab: "payroll" } },

  // AUDIT & ALERTS
  { id: "aud_rf", title: "Tax Audit Red-Flag Scanner (40A(3), 269SS/T, 269ST, Dup, Sunday JV)", category: "AUDIT_ALERTS", lawOrStandard: "SA 240 / 3CD", frequency: "Live", drillDownDepth: "Flag → Open Source Voucher", target: { kind: "mode", mode: "executive" } },
  { id: "aud_ben", title: "Benford's Law & Z-Score Statistical Outlier Audit", category: "AUDIT_ALERTS", lawOrStandard: "Forensic Data Science", frequency: "Live", drillDownDepth: "Digit MAD % + Extreme Vouchers", target: { kind: "mode", mode: "executive" } },
  { id: "aud_exc", title: "180-Day Sec 16(2) Purchase-First FIFO Exception Report", category: "AUDIT_ALERTS", lawOrStandard: "Rule 37 CGST", frequency: "Live", drillDownDepth: "Party FIFO → View Ledger", target: { kind: "tab", tab: "exceptions" } },
  { id: "aud_log", title: "Tamper-Evident PostgreSQL Audit Log (SHA-256 Chain Verifier)", category: "AUDIT_ALERTS", lawOrStandard: "MCA Rule 11(g)", frequency: "Live", drillDownDepth: "Seq → Actor → Hash Check", target: { kind: "mode", mode: "executive" } },
  { id: "aud_rules", title: "Regulatory Rule Update Queue (Confirm Before Apply)", category: "AUDIT_ALERTS", lawOrStandard: "CBDT / CBIC / TRACES", frequency: "Live", drillDownDepth: "Old vs New Diff → Approve / Reject", target: { kind: "mode", mode: "executive" } },
];

export const FORM_3CD_CLAUSES_SUMMARY = [
  { clause: "Cl. 18", title: "Particulars of Depreciation (IT Act Block WDV & 180d Rule)", mappedTo: "Depreciation Schedule (`asset-loan-schedules.ts`)" },
  { clause: "Cl. 21(b)", title: "Amounts inadmissible u/s 40(a)(ia) (TDS default — 30% disallowance)", mappedTo: "TDS Predictor + Exceptions Report" },
  { clause: "Cl. 21(d)", title: "Cash Payments > ₹10,000 u/s 40A(3)", mappedTo: "Tax Audit Red-Flag Scanner" },
  { clause: "Cl. 22", title: "Interest inadmissible u/s 23 of MSMED Act / 43B(h) > 45d", mappedTo: "MSME Form 1 + 43B(h) Scanner" },
  { clause: "Cl. 26", title: "Sums covered u/s 43B (GST, PF, ESI, Bonus unpaid by due date)", mappedTo: "GST 3B + Payroll Statutory" },
  { clause: "Cl. 31(a)-(c)", title: "Loans/Deposits ≥ ₹20,000 in Cash (Sec 269SS / 269T)", mappedTo: "Tax Audit Red-Flag Scanner" },
  { clause: "Cl. 34(a)-(c)", title: "TDS/TCS Compliance (26Q/24Q/27Q/27EQ, Sec 201(1A), 234E)", mappedTo: "TDS Challan Confirm & PAN Validator" },
  { clause: "Cl. 35", title: "Quantitative Details of Principal Stock Items", mappedTo: "4-Level Stock Summary Drill-Down" },
  { clause: "Cl. 44", title: "Break-up of Total Expenditure (GST Registered vs Exempt vs Non-GST)", mappedTo: "P&L Rate × Geo Matrix + GSTR-9" },
];
