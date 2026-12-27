export type LawDomainId =
  | "GST"
  | "INCOME_TAX"
  | "CUSTOMS"
  | "LABOUR_EMPLOYEE"
  | "FACTORIES"
  | "COMPANIES_ACT"
  | "AS_IND_AS"
  | "COST_FINANCE";

export interface StatutoryRuleEntry {
  id: string;
  domain: LawDomainId;
  code: string;
  title: string;
  effectiveNote: string;
  summary: string;
  keyRequirements: string[];
  formsOrTables: string[];
  erpVerification: string;
}

export const LAW_DOMAIN_META: Record<LawDomainId, { label: string; short: string; colorClass: string }> = {
  GST: { label: "GST Act, Rules 2017 & Forms (2025-26 Updates)", short: "GST Law & Forms", colorClass: "bg-indigo-100 text-indigo-800 border-indigo-200" },
  INCOME_TAX: { label: "Income-tax Act, 2025 & Rules 2026 (w/ 1961 Map)", short: "Income Tax", colorClass: "bg-emerald-100 text-emerald-800 border-emerald-200" },
  CUSTOMS: { label: "Customs Act, 1962, Tariff & ICEGATE", short: "Customs Law", colorClass: "bg-sky-100 text-sky-800 border-sky-200" },
  LABOUR_EMPLOYEE: { label: "4 Labour Codes, EPF, ESI, Gratuity & Employee Laws", short: "Labour & Employee", colorClass: "bg-amber-100 text-amber-800 border-amber-200" },
  FACTORIES: { label: "Factories Act, 1948 & OSH Safety Code", short: "Factories Law", colorClass: "bg-orange-100 text-orange-800 border-orange-200" },
  COMPANIES_ACT: { label: "Companies Act, 2013 & Schedule III", short: "Companies Act", colorClass: "bg-violet-100 text-violet-800 border-violet-200" },
  AS_IND_AS: { label: "Accounting Standards (AS) & Ind AS", short: "AS / Ind AS", colorClass: "bg-slate-100 text-slate-800 border-slate-200" },
  COST_FINANCE: { label: "Cost Accounting & Financial Management", short: "Cost & Finance", colorClass: "bg-rose-100 text-rose-800 border-rose-200" },
};

export const STATUTORY_KNOWLEDGE_BASE: StatutoryRuleEntry[] = [
  // ================= GST ACT, RULES & ALL FORMS =================
  {
    id: "gst-gstr1-1a",
    domain: "GST",
    code: "GSTR-1 / 1A",
    title: "Outward Supplies, Amendments & Table 12 HSN Phase-3",
    effectiveNote: "CGST Rule 59 • Phase-3 HSN Active",
    summary: "Monthly (11th) or QRMP (13th) return for outward supplies; GSTR-1A allows same-period amendments before GSTR-3B filing without waiting for next month.",
    keyRequirements: [
      "Table 12 HSN/SAC mandatory from dropdown: 4 digits (AATO <= ₹5 Cr), 6 digits (AATO > ₹5 Cr).",
      "B2B (4A/4B/6B/6C), Exports (6A), B2CL (5A: inter-state unregistered > ₹1L w.e.f. 01-Nov-2024, Notif. 12/2024-CT), B2CS (7), Exempt/Nil (8), CDNR/CDNUR (9B), Advances (11A/11B), Docs Issued (13).",
      "GST 2.0 slabs (Notif. 09/2025-IT(Rate), w.e.f. 22-Sep-2025): 0%, 3% (bullion/jewellery), 5%, 18%, 40% (sin/luxury); verify legacy 12%/28% only on pre-reform invoices.",
      "Portal validates B2B/B2C totals against Table 12 HSN summary values.",
    ],
    formsOrTables: ["GSTR-1", "GSTR-1A", "IFF", "Table 12 HSN", "Table 13 Docs"],
    erpVerification: "Use Display Reports → GSTR-1 (4A–13 & HSN Table 12) and GST Utilities → Map UoM-UQC / Validate GSTIN.",
  },
  {
    id: "gst-ims-2b",
    domain: "GST",
    code: "IMS / 2A / 2B",
    title: "Invoice Management System (IMS) & Sec 16(2)(aa) ITC Matching",
    effectiveNote: "Rule 36(4) & IMS Active (2025-26)",
    summary: "Recipients Accept, Reject, or Keep Pending supplier invoices on IMS. No action by the 14th of succeeding month triggers Deemed Acceptance into GSTR-2B.",
    keyRequirements: [
      "ITC claimed in GSTR-3B must match eligible credits reflecting in GSTR-2B.",
      "Pending records stay excluded from GSTR-2B until accepted in a later cycle.",
      "Verify supplier filing status & reverse ITC on credit notes / RCM / blocked Sec 17(5) credits.",
    ],
    formsOrTables: ["IMS Dashboard", "GSTR-2A", "GSTR-2B", "Rule 36(4)"],
    erpVerification: "Run GSTR-1 / 2A / 2B & IMS Summary with date-wise period filters before locking GSTR-3B.",
  },
  {
    id: "gst-3b-pmt",
    domain: "GST",
    code: "GSTR-3B / PMT",
    title: "Summary Return, Tax Set-Off & Electronic Challan",
    effectiveNote: "Rule 61 & Rule 88A/88B",
    summary: "Self-assessed summary return (20th monthly / 22nd or 24th QRMP). IGST ITC must be exhausted first before CGST/SGST set-off (Sec 49A/49B).",
    keyRequirements: [
      "Tables: 3.1(a)–(e) Outward/RCM, 3.2 Inter-State Unreg/Comp/UIN, 4(A)–(D) ITC Available/Reversed/Ineligible, 5 Exempt, 6.1 Payment.",
      "Interest u/s 50 applies on net cash liability for delayed filing (Rule 88B).",
      "Reconcile CPIN, CIN, BRN/UTR & Banker's Date on PMT-06/PMT-09 challans.",
    ],
    formsOrTables: ["GSTR-3B", "PMT-06", "PMT-09", "DRC-03"],
    erpVerification: "Reconcile via GSTR-3B & GST Challan Reconciliation (CPIN/CIN/BRN).",
  },
  {
    id: "gst-9-9c",
    domain: "GST",
    code: "GSTR-9 / 9C",
    title: "Annual Return & Self-Certified Reconciliation Statement",
    effectiveNote: "Notif. 15/2025-CT (FY 2025-26+)",
    summary: "GSTR-9 mandatory for AATO > ₹2 Cr (optional up to ₹2 Cr). GSTR-9C reconciliation statement mandatory for AATO > ₹5 Cr (self-certified).",
    keyRequirements: [
      "All monthly/quarterly GSTR-1 and GSTR-3B must be filed before GSTR-9 unlocks.",
      "Table 8A auto-populates considering IMS actions; Table 17 pulls outward HSN.",
      "Table 18 (Inward HSN) and 9C Table 14 (Expense-wise ITC) continue optional; pay shortfalls via DRC-03.",
    ],
    formsOrTables: ["GSTR-9", "GSTR-9C", "DRC-03", "Table 8A", "Table 17"],
    erpVerification: "Cross-check via GST Annual Computation (GSTR-9) across all 12 FY months.",
  },
  {
    id: "gst-other-forms",
    domain: "GST",
    code: "REG / RFD / ITC",
    title: "Registration, Refunds, Composition, Job Work & Special Returns",
    effectiveNote: "CGST Rules 8–97 & 138",
    summary: "Complete lifecycle forms beyond monthly returns covering registration, exports/refunds, composition dealers, ISD, TDS/TCS, job work & e-Way Bills.",
    keyRequirements: [
      "Registration: REG-01 (New), REG-06 (Certificate), REG-14 (Amendment), REG-16 (Cancellation).",
      "Refunds & Exports: RFD-01 (Refund claim — 2-yr limit; Inverted Duty Rule 89(5) amended per Notif. 14/2022-CT deducts proportionate input-service credit), RFD-11 (LUT for zero-rated supply without IGST).",
      "Special Returns: GSTR-4 / CMP-02 & 08 (Composition), GSTR-5 (NRTP), GSTR-6 (ISD), GSTR-7 (TDS), GSTR-8 (TCS), GSTR-10 (Final), GSTR-11 (UIN), ITC-04 (Job Work).",
      "Rule 138 e-Way Bill: Mandatory when consignment value > ₹50,000 (state threshold applies); update Part B transporter/vehicle.",
    ],
    formsOrTables: ["REG-01/06/14/16", "RFD-01", "RFD-11 LUT", "CMP-08", "GSTR-4/5/6/7/8/10/11", "ITC-04", "EWB-01"],
    erpVerification: "Use Multi-State GST Registrations Master for multiple GSTINs per company + e-Way Bill Missing/Part B Audit.",
  },

  // ================= INCOME TAX ACT 2025 & RULES 2026 =================
  {
    id: "it-2025-framework",
    domain: "INCOME_TAX",
    code: "IT Act 2025",
    title: "Income-tax Act, 2025 & Rules, 2026 (eff. 1-Apr-2026)",
    effectiveNote: "In Force: April 1, 2026 • CBDT Rules Notified Mar 20, 2026",
    summary: "Replaces the 1961 Act with simplified language, unified 'Tax Year' concept, and sequentially renumbered electronic forms (Form 1–190).",
    keyRequirements: [
      "Tax Audit Report mapping: Legacy Forms 3CA/3CB/3CD → Form 26 (Rules 2026).",
      "Rent Paid Declaration: Legacy Form 10BA → Form 31; AIS / 26AS modernized → Form 168.",
      "Always verify CBDT transitional mapping for prior AYs (1961 Act) vs Tax Year 2026-27+ (2025 Act).",
    ],
    formsOrTables: ["ITR-1 to ITR-7", "Form 26 (ex-3CD)", "Form 31 (ex-10BA)", "Form 168 (ex-26AS/AIS)", "15CA/15CB"],
    erpVerification: "Run Trial Balance, P&L, Balance Sheet & Voucher Verification before compiling tax audit schedules.",
  },
  {
    id: "it-tds-43bh",
    domain: "INCOME_TAX",
    code: "TDS / 43B(h)",
    title: "TDS/TCS Withholding, Corporate Rates & MSME Sec 43B(h)",
    effectiveNote: "Monthly Deposit: 7th • Sec 43B(h) Active",
    summary: "Enforces timely deduction/deposit of TDS (194C, 194J, 194I, 194H, 194Q, 194T, 195), TCS (206C(1)/394), quarterly returns (24Q/26Q/27Q/27EQ), and MSME Micro/Small 45-day disallowance.",
    keyRequirements: [
      "Key Finance Act 2024-25 & ITA 2025 rates/thresholds: 194H 2% (≥ ₹20k), 194J 2%/10% (≥ ₹50k), 194I 2%/10% (≥ ₹50k/mo, ₹6L/yr equiv.), 194T 10% (≥ ₹20k partner pay), 194Q 0.1% (> ₹50L, No-PAN 5% cap).",
      "TCS: Scrap u/s 206C(1) / ITA 2025 Sec 394 is 2% w.e.f. 01-Apr-2026 (was 1%); Sec 206C(1H) on sale of goods omitted w.e.f. 01-Apr-2025.",
      "Disallowance if Micro/Small Enterprise dues remain unpaid beyond 15 days (no agreement) or 45 days (written agreement).",
      "Applies to Traders only if registered for retail/wholesale under UDYAM; Manufacturing & Services covered.",
      "Higher corporate regime checks (115BAA 22% / 115BAB 15% + surcharge/cess).",
    ],
    formsOrTables: ["24Q (Salary)", "26Q (Non-Salary)", "27Q (Foreign)", "27EQ (TCS)", "Form 16 / 16A", "MSME Form 1"],
    erpVerification: "Check Display Reports → MSME Form 1 Annexure (45-day PAN-wise View) & Update Party MSME Details.",
  },

  // ================= CUSTOMS LAW =================
  {
    id: "customs-boe-igcr",
    domain: "CUSTOMS",
    code: "Customs 1962",
    title: "Bill of Entry, Valuation, Duties & ICEGATE Section 153(1)(ca)",
    effectiveNote: "CBIC Inst. 30/2026-Customs Active",
    summary: "Governs imports/exports valuation (Sec 14), advance Bill of Entry filing (Sec 46), duties (BCD + SWS + IGST + Comp Cess), IGCR concessions & SWIFT 2.0.",
    keyRequirements: [
      "Advance BoE (Sec 46) for sea cargo before day preceding arrival (₹5,000/day late fee thereafter).",
      "CBIC Instruction 30/2026: SCNs, Orders-in-Original & Appeals mandatorily uploaded on ICEGATE with DIN.",
      "IGCR IIN continues across financial years without yearly regeneration; SWIFT 2.0 integrates FSSAI/CDSCO/PQ/WCCB.",
      "Track landed cost allocation (Ocean Freight, CHA, Insurance, Demurrage, BCD, SWS) vs creditable IGST.",
    ],
    formsOrTables: ["Bill of Entry (BoE)", "Shipping Bill", "IGCR-3 Monthly", "RoDTEP", "Drawback", "Bond/BG"],
    erpVerification: "Use Godown BoE references, Foreign Currency rates in vouchers & landed cost valuation checks.",
  },

  // ================= EMPLOYEE & LABOUR LAWS =================
  {
    id: "labour-4-codes",
    domain: "LABOUR_EMPLOYEE",
    code: "4 Labour Codes",
    title: "Wages, Social Security, IR & OSH Codes (Central Rules May 2026)",
    effectiveNote: "Codes Effective Nov 21, 2025 • Final Rules May 8, 2026",
    summary: "Consolidates 29 central labour laws. Enforces 50% Wage Rule, wider EPF/Gratuity base, FTE 1-year gratuity, 7th-of-month wage payment & 2-day F&F.",
    keyRequirements: [
      "50% Wage Rule: Basic + DA (+ retaining allowance) >= 50% of CTC; excess allowances added back to Wages.",
      "EPF (20+ staff): 12% Employee + 12% Employer (8.33% EPS capped, 3.67% EPF) + 0.5% EDLI + 0.5% Admin.",
      "ESI (10+ staff): 0.75% Employee + 3.25% Employer up to wage ceiling (₹21,000/month).",
      "Gratuity: Permanent after 5 yrs; Fixed-Term Employees (FTE) pro-rata after 1 yr.",
      "Mandatory appointment letters, wages paid by 7th of next month, Full & Final exit dues within 2 working days.",
    ],
    formsOrTables: ["EPF ECR", "Form 11 KYC", "ESI Half-Yearly", "Gratuity Form I/F", "Bonus Form C/D", "PT Return"],
    erpVerification: "Cross-check payroll registers in Payroll & HR module against 50% wage floor & EPF/ESI due dates.",
  },

  // ================= FACTORIES ACT =================
  {
    id: "factories-osh",
    domain: "FACTORIES",
    code: "Factories / OSH",
    title: "Factories Act, 1948 & OSH Working Conditions Code Compliance",
    effectiveNote: "Health, Safety, Welfare & Overtime",
    summary: "Governs industrial licensing, working hours, overtime, safety audits, hazardous processes & worker welfare facilities.",
    keyRequirements: [
      "Registration threshold: 10+ with power / 20+ without power (1948 Act); harmonized to 20/40 under OSH Code.",
      "Max 48 hrs/week, 9 hrs/day; overtime wages at 2x ordinary rate with employee consent & quarterly caps.",
      "Welfare: First-aid boxes, drinking water, canteen (250+ workers), creche (30+ women / 50+ under OSH), safety officer (1000+).",
      "Maintain Adult Worker Register, Overtime Register, Accident Notice & Annual Return (Form 22).",
    ],
    formsOrTables: ["Factory Licence", "Form 22 Annual", "Overtime Register", "Safety Audit", "Annual Health Check"],
    erpVerification: "Audit attendance/overtime hours and manufacturing cost centers for statutory compliance.",
  },

  // ================= COMPANIES ACT 2013 =================
  {
    id: "companies-act-2013",
    domain: "COMPANIES_ACT",
    code: "Co. Act / ICSI",
    title: "Companies Act 2013, Schedule III, ICSI Secretarial Standards & SEBI/FEMA",
    effectiveNote: "Sec 128, 129, 134, 185–188, 204 • SS-1/SS-2 • CARO 2020",
    summary: "Mandatory double-entry accrual books, uneditable audit trail/edit log, CFS consolidation, related-party disclosures & ICSI corporate governance/secretarial framework.",
    keyRequirements: [
      "Rule 11(g): Daily backup & persistent Edit Log tracking every voucher creation, edit, cancellation & deletion.",
      "Sec 129(3) CFS: Holding + Subsidiary consolidation eliminating inter-company balances/transactions.",
      "Schedule III disclosures: MSME ageing, Trade Recv/Payable ageing (<6m, 6m–1y, 1–2y, 2–3y, >3y), CWIP, ratios (>25% variance).",
      "ICSI Pillars: Secretarial Standards SS-1 (Board Meetings) & SS-2 (General Meetings), MR-3 Secretarial Audit, SEBI (LODR/ICDR/SAST), FEMA, Competition Act, IBC, Registers (MBP-1, MGT-1).",
      "Filings: AOC-4, MGT-7/7A, ADT-1, DIR-3 KYC, MSME Form 1 (half-yearly overdue >45 days), DPT-3, CHG-1/CHG-4.",
    ],
    formsOrTables: ["Schedule III Div I/II", "AOC-4 / MGT-7", "MR-3 / SS-1 & SS-2", "CARO 2020", "DPT-3 / CHG-1", "MSME Form 1"],
    erpVerification: "Use Multi-Company Consolidation (F3), Alt+Q Edit Log, Outstandings Ageing & Data Analysis (15 Audit Checks).",
  },

  // ================= AS & IND AS =================
  {
    id: "as-indas",
    domain: "AS_IND_AS",
    code: "AS / Ind AS",
    title: "Core Indian Accounting Standards & Ind AS Mapping",
    effectiveNote: "ICAI Standards • Valuation & Presentation",
    summary: "Ensures consistent recognition, measurement & disclosure across standalone and holding/subsidiary financial statements.",
    keyRequirements: [
      "AS 2 / Ind AS 2: Inventories valued at lower of Cost (FIFO / Weighted Avg) or Net Realizable Value (NRV).",
      "AS 9 / Ind AS 115: Revenue recognized on transfer of risk/control (not merely cash receipt).",
      "AS 10 / Ind AS 16: PPE capitalization, component depreciation, impairment (AS 28 / Ind AS 36).",
      "AS 11 / Ind AS 21: Foreign currency monetary items revalued at closing rate; FX gain/loss recognized.",
      "AS 21 / Ind AS 110: Consolidation of subsidiaries & elimination of unrealized inter-company profit.",
      "AS 22 / Ind AS 12: Deferred tax assets/liabilities; Ind AS 116: Right-of-use Lease accounting.",
    ],
    formsOrTables: ["AS 2 / Ind AS 2", "AS 9 / Ind AS 115", "AS 10 / Ind AS 16", "AS 11 / Ind AS 21", "AS 21 / Ind AS 110", "Ind AS 116"],
    erpVerification: "Compare Inventory Valuation methods (Avg/LPC/Std) & check FX / Asset additions in Data Analysis.",
  },
  {
    id: "icai-standards-audit",
    domain: "AS_IND_AS",
    code: "ICAI / SA / CARO",
    title: "ICAI Framework: Auditing Standards (SA 200–720), CARO 2020 & Code of Ethics",
    effectiveNote: "Financial Reporting • Audit • Corporate Laws • Tax • Ethics",
    summary: "Cross-verifies books using ICAI's core curriculum pillars: Accounting/Ind AS, Standards on Auditing (SAs), ICDS, Guidance Notes, CARO 2020 & Corporate/Allied Laws (FEMA, IBC, SEBI).",
    keyRequirements: [
      "Audit Trail & Evidence: SA 230 Documentation, SA 315/330 Risk & Controls, SA 500 Audit Evidence, SA 505 External Confirmations, SA 520 Analytical Procedures.",
      "Sampling & Fraud: SA 530 Audit Sampling (linked to Voucher Verification), SA 240 Fraud Indicators (holiday/round/high-low/repeated txns).",
      "CARO 2020 & ICFR: Fixed asset register & physical verification, inventory discrepancies >=10%, statutory dues >6 months, Sec 185/186 loans, title deeds.",
      "Related Parties & Going Concern: SA 550 / AS 18 / Ind AS 24 RPT disclosures, SA 570 Going Concern, SA 700/705 Audit Opinion.",
      "Tax & Allied Laws: Income Computation & Disclosure Standards (ICDS I–X), FEMA (import/export FX realization), Insolvency & Bankruptcy Code (IBC), Ethics.",
      "Level Mapping: Foundation/CPT (Double Entry, BRS, Trial Balance, Depreciation, Bills, Inventory) → Intermediate (AS, Costing, FM, Direct/Indirect Tax, Audit, Corp Law) → Final (Ind AS CFS, AFM, Audit/CARO/Ethics, DT & IDT, IBS).",
    ],
    formsOrTables: ["SA 200–720", "CARO 2020", "ICDS I–X", "ICFR / IFC", "Guidance Notes", "FEMA / IBC"],
    erpVerification: "Run Data Analysis (15 Audit Procedures), Voucher Verification & Sampling, Outstandings Confirmations & PAN Consolidation.",
  },
  {
    id: "tally-xml-migration-spec",
    domain: "COST_FINANCE",
    code: "XML Migration Spec",
    title: "Tally-Compatible XML Import/Export Specification (Masters-First + BoE/Forex)",
    effectiveNote: "Round-Trip Migration • Pass-1 Masters → Pass-2 Vouchers",
    summary: "Ensures every downloaded Sales, Purchase, Import BoE, Payment, Receipt, Contra & Journal XML re-imports cleanly into external accounting software.",
    keyRequirements: [
      "Sign convention: Debit = negative (-AMOUNT), ISDEEMEDPOSITIVE=Yes; Credit = positive (+AMOUNT), ISDEEMEDPOSITIVE=No.",
      "Pass-1 Masters first (Groups, Ledgers, Units, Godowns, Stock Items, Voucher Types) before Pass-2 Vouchers so transactions never fail.",
      "Import BoE Purchase: keep Transactional Value (<AMOUNT> with FX rate e.g. $ @ ₹84.95) separate from Customs Assessable/Taxable Value (<GSTOVRDNASSESSABLEVALUE> + <ISGSTASSESSABLEVALUEOVERRIDDEN>Yes).",
      "Always include <PORTCODE>, <BILLOFENTRYNO>, <BILLOFENTRYDATE>, <COUNTRYOFRESIDENCE>, <GSTHSNNAME>, dual <ACTUALQTY>/<BILLEDQTY> & <BATCHALLOCATIONS.LIST>.",
      "PAN 4th character auto-detects constitution: C=Company (Edit Log mandatory), P=Proprietorship, F=Firm/LLP, H=HUF, T=Trust, J=AJP.",
    ],
    formsOrTables: ["ENVELOPE/IMPORTDATA", "ALLLEDGERENTRIES.LIST", "ALLINVENTORYENTRIES.LIST", "BILLALLOCATIONS.LIST", "BATCHALLOCATIONS.LIST"],
    erpVerification: "Export via Bulk XML Import/Export or Utilities -> Tally XML; verify 0 imbalanced vouchers before importing.",
  },

  // ================= COST ACCOUNTING & FINANCIAL MANAGEMENT =================
  {
    id: "cost-fin-mgmt",
    domain: "COST_FINANCE",
    code: "Cost & FM",
    title: "Cost Sheet, Valuation, Working Capital & Financial Ratios",
    effectiveNote: "ICMAI CAS & Management Decision Checks",
    summary: "Connects inventory movement, manufacturing BOM, pricing margins, funds flow & liquidity/solvency KPIs.",
    keyRequirements: [
      "Cost Sheet flow: Prime Cost (DM + DL + DE) → Factory Cost (+ Factory OH, ± WIP) → Cost of Production → COGS (± FG) → Cost of Sales (+ Admin/S&D OH).",
      "Valuation Methods: Weighted Average, FIFO, Standard Cost Variance, Last Purchase Cost (LPC), NRV check (AS 2 / Ind AS 2).",
      "Marginal / CVP: Contribution (Sales − Variable Cost), P/V Ratio, Break-Even Point (Fixed Cost / P/V), Margin of Safety.",
      "Working Capital & Ratios: Current Ratio (1.5–2.0x), Quick Ratio, CCC (DIO + DSO − DPO), Debt-to-Equity, DSCR, ROCE, ROE.",
    ],
    formsOrTables: ["Cost Sheet", "Cash Flow", "Funds Flow", "Ageing Buckets", "Movement Analysis", "CRA-4 Cost Audit"],
    erpVerification: "Review Cash Flow, Funds Flow, Columnar Show Profit (F7), Movement Analysis & Stock Query 360°.",
  },
  {
    id: "cost-centers-budgets",
    domain: "COST_FINANCE",
    code: "CC / Budget / CAS",
    title: "Cost Categories, Cost Centers, Classes, Budget Control & CAS-1–24",
    effectiveNote: "Auto-Allocation, Variance & Standards",
    summary: "Structured dimensional cost tracking across Departments/Projects/Branches with pre-defined percentage classes, budgets vs actuals & ICMAI Cost Accounting Standards.",
    keyRequirements: [
      "Hierarchy: Cost Category (e.g. Branch / Project / Dept) → Cost Center (e.g. Sales, Factory A) → Cost Center Class (% auto-split during voucher entry).",
      "Budget Management: Period budgets on Account Groups & Ledgers (e.g. Indirect Expenses); monitor Actual vs Budget Variance % & alerts.",
      "Costing Systems: Job/Batch Costing, Contract Costing, Process Costing (Normal/Abnormal Loss), Operating/Service Costing, Activity-Based Costing (ABC).",
      "Standard Costing Variances: Material (Price/Usage/Mix/Yield), Labour (Rate/Efficiency/Idle Time), Overhead (Spending/Volume/Capacity).",
      "Key CAS: CAS-1 Classification, CAS-4 Captive Consumption, CAS-6 Material, CAS-7 Employee Cost, CAS-10 Direct Exp, CAS-22 Mfg Cost.",
    ],
    formsOrTables: ["Cost Center Summary", "Budget Variance", "BOM / Job Cost", "Process Loss", "CRA-1 Cost Records"],
    erpVerification: "Assign Cost Centers & Manufacturing BOMs in EasyAccount ERP; verify indirect expense variance via Trial Balance / P&L / Monthly Registers.",
  },
];
