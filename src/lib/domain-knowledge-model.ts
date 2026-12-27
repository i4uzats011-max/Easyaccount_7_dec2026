export type KnowledgeDomainId =
  | "CUSTOMS"
  | "GST"
  | "INCOME_TAX"
  | "FOREX"
  | "BANKING"
  | "ACCOUNTING_STANDARDS"
  | "COMPANIES_ACT"
  | "PARTNERSHIP_ACT"
  | "ESI_EPF"
  | "GRATUITY"
  | "BONUS_ACT"
  | "FACTORIES_ACT"
  | "VEHICLE_LOGISTICS"
  | "STATISTICS";

export interface DomainKnowledgeRule {
  id: string;
  domain: KnowledgeDomainId;
  title: string;
  statutoryRef: string;
  whenApplies: string;
  doThis: string;
  avoidMistake: string;
  journalHint: string;
  keywords: string[];
}

export const ENTERPRISE_KNOWLEDGE_BASE: DomainKnowledgeRule[] = [
  // 1. CUSTOMS & IMPORTS
  {
    id: "CUST-01",
    domain: "CUSTOMS",
    title: "Customs Assessable Value, BCD/SWS vs Creditable IGST",
    statutoryRef: "Customs Act 1962 / Rule 36(1)(d) CGST / Ind AS 2",
    whenApplies: "All overseas import purchases via Bill of Entry (IMPG / ICEGATE).",
    doThis:
      "Record Bill of Entry No, BOE Date, Port Code & Assessable Value; capitalize Basic Customs Duty (BCD) & SWS (10% of BCD) into Purchase/Inventory Landed Cost, and claim ONLY IGST in GSTR-2B Part-A IMPG.",
    avoidMistake:
      "Never claim Input Tax Credit on BCD or Social Welfare Surcharge (SWS), and never claim Import IGST without entering the 7-digit BOE No & Port Code.",
    journalHint:
      "Dr Purchase/Stock (CIF + BCD + SWS) | Dr Input IGST Imports | Cr Overseas Supplier (USD/INR) & Customs Duty Payable.",
    keywords: ["import", "boe", "bill of entry", "customs", "port", "bcd", "sws", "igst", "icegate", "china", "impg"],
  },
  {
    id: "CUST-02",
    domain: "CUSTOMS",
    title: "CHA / Freight Forwarding vs Pure Agent Reimbursements",
    statutoryRef: "CGST Rule 33 (Pure Agent) / Income Tax Sec 194C",
    whenApplies: "GST Journals or Bills from Customs House Agents (DO, THC, CFS, Shipping Line charges).",
    doThis:
      "Check Sec 194C TDS (1%/2% > Rs 30,000) on agency/freight charges; separate pure-agent statutory reimbursements from taxable agency fees.",
    avoidMistake:
      "Avoid booking non-creditable shipping penalty/demurrage GST or missing TDS on CHA/GTA invoices > Rs 30,000.",
    journalHint: "Dr Customs Clearing/Freight (Expense) | Dr Input CGST/SGST or IGST | Cr CHA Creditor | Cr TDS Payable 194C.",
    keywords: ["cha", "do charges", "thc", "cfs", "freight", "clearing", "shipping", "demurrage", "detention"],
  },
  // 2. GST LAW
  {
    id: "GST-01",
    domain: "GST",
    title: "180-Day Supplier Payment & Rule 37 Proportionate ITC Reversal",
    statutoryRef: "CGST Act Sec 16(2) 2nd Proviso + Rule 37 + Sec 50(3)",
    whenApplies: "Any taxable B2B purchase/expense voucher remaining unpaid >150-180 days from supplier invoice date.",
    doThis:
      "Monitor ageing from Supplier Invoice Date; release supplier payment within 180 days, or reverse proportionate ITC in GSTR-3B Table 4(B)(2) + 18% p.a. interest (re-claim via Table 4(A)(5) once paid).",
    avoidMistake:
      "Do not ignore bills older than 180 days in Sundry Creditors—GST audit notices automatically impose ITC reversal + 18% interest.",
    journalHint: "Reversal: Dr Interest / ITC Reversal Suspense | Cr Electronic Credit Ledger (120100).",
    keywords: ["180", "rule 37", "sec 16", "unpaid", "creditor", "itc reversal", "purchase", "gstr-3b"],
  },
  {
    id: "GST-02",
    domain: "GST",
    title: "B2B GSTIN, Place of Supply (IGST vs CGST+SGST) & E-Way Bill",
    statutoryRef: "IGST Act Sec 10-13 / CGST Rule 36(4) / Rule 138",
    whenApplies: "Taxable Sales, Purchases, Credit/Debit Notes & Consignments > Rs 50,000.",
    doThis:
      "Match Place of Supply state code vs Supplier/Company state; verify 15-char GSTIN & GSTR-2B presence; attach E-Way Bill for goods movement > Rs 50,000.",
    avoidMistake:
      "Never charge GST if the entity is Non-GST Registered (violates Sec 32 CGST Act) or charge CGST+SGST on an interstate supply.",
    journalHint: "Intra-State: Output/Input CGST + SGST (50/50 split) | Inter-State: Output/Input IGST (100%).",
    keywords: ["gst", "gstin", "eway", "e-way", "pos", "place of supply", "igst", "cgst", "sgst", "rcm", "gstr-2b"],
  },
  // 3. INCOME TAX ACT 1961
  {
    id: "IT-01",
    domain: "INCOME_TAX",
    title: "Cash Expenditure Sec 40A(3) & Cash Receipt Sec 269ST Limits",
    statutoryRef: "Income Tax Act Sec 40A(3), Sec 269ST & Sec 271DA",
    whenApplies: "Cash expenses > Rs 10,000/day or Cash receipts >= Rs 2,00,000.",
    doThis:
      "Route vendor payments > Rs 10,000 and customer receipts >= Rs 2,00,000 strictly via NEFT / RTGS / IMPS / UPI / Account Payee Cheque.",
    avoidMistake:
      "Splitting a Rs 25,000 bill into three cash vouchers on the same day STILL violates Sec 40A(3) aggregate-per-day rule (100% disallowance in Form 3CD Clause 21(d)).",
    journalHint: "Use Bank Ledger (100200) instead of Cash Ledger (100100) for all payments > Rs 10,000 and receipts >= Rs 2,00,000.",
    keywords: ["cash", "40a(3)", "269st", "271da", "disallowance", "expense", "receipt", "payment", "petty"],
  },
  {
    id: "IT-02",
    domain: "INCOME_TAX",
    title: "TDS Sections (ITA 2025 Sec 393/394/397/399 | 1961: 194C/J/I/H/Q/T) & MSME Sec 37(2)(g)/43B(h)",
    statutoryRef: "Income-tax Act, 2025 (Sec 392-399, Sec 427, Sec 37(2)(g)) w.e.f. 01-Apr-2026 & Act 1961",
    whenApplies: "Contractor (>30k/1L: 1%/2%), Professional/Tech (>50k: 10%/2%), Rent (>50k/mo: 10%/2%), Commission (>20k: 2%), Partner (>20k u/s 194T: 10%), Goods (>50L: 0.1%), and Micro/Small MSME > 45 days.",
    doThis:
      "Deduct TDS at time of credit or payment (whichever is earlier), deposit via Challan 281 by 7th of next month (30-Apr for March); settle Udyam Micro/Small vendors within 45 days.",
    avoidMistake:
      "Missing TDS or invalid PAN triggers 20% Sec 397(2) [206AA] rate, 30% disallowance, and 1%/1.5% pm interest u/s 399 [201(1A)]; unpaid MSME bills disallow 100% until paid.",
    journalHint: "Dr Expense (Gross) | Cr Vendor (Net Payable) | Cr TDS Payable (Section Code).",
    keywords: ["tds", "194c", "194j", "194i", "194h", "194q", "194t", "393", "394", "397", "399", "427", "43b", "msme", "udyam", "challan", "3cd", "2025"],
  },
  {
    id: "IT-03",
    domain: "INCOME_TAX",
    title: "Income-tax Act, 2025 ('Tax Year' 2026-27 Transition & Section Consolidation)",
    statutoryRef: "Income-tax Act, 2025 (Effective 01-Apr-2026 replacing Act 1961)",
    whenApplies: "All transactions dated on or after 01-Apr-2026 ('Tax Year' concept replacing PY/AY).",
    doThis:
      "Map Cash > Rs 10k to Sec 36(4) [40A(3)], MSME 45-day rule to Sec 37(2)(g) [43B(h)], Resident TDS to Sec 393(1) tables, Non-Resident TDS to Sec 393(2), TCS to Sec 394, No-PAN 20% to Sec 397(2), Interest to Sec 399, Late Fee Rs 200/day to Sec 427.",
    avoidMistake:
      "Do not mix Tax Year >= 2026-27 filings with outdated pre-2024 194H 5% rate, old Rs 30k 194J / Rs 2.4L 194I thresholds, omitted TCS 206C(1H), or old 1% scrap TCS (revised to 2% u/s 394 w.e.f. 01-Apr-2026). GST 2.0 slabs (0%/5%/18%/40%) apply w.e.f. 22-Sep-2025.",
    journalHint: "Challan 281 Tax Head 0020 (Co)/0021 (Non-Co) + Nature Code (94C/94J/94I/94H/94Q/94T) -> Reconcile CSI -> Export RPU / FVU.",
    keywords: ["income tax act 2025", "tax year", "393", "397", "399", "427", "36(4)", "37(2)(g)", "form 140", "csi", "rpu", "fvu"],
  },
  // 4. FOREX & FOREIGN EXCHANGE
  {
    id: "FX-01",
    domain: "FOREX",
    title: "Multi-Currency Recognition & Period-End Revaluation",
    statutoryRef: "Ind AS 21 / AS 11 / FEMA Export-Import Rules",
    whenApplies: "Any USD/EUR/GBP/AED Purchase, Import, Export Sale or Foreign Remittance.",
    doThis:
      "Record original foreign currency amount ($/EUR) AND spot INR rate on date of transaction; book exchange gain/loss only on settlement or 31-Mar closing rate restatement.",
    avoidMistake:
      "Do not hard-overwrite historical invoice INR values when bank settlement rate differs—post the delta cleanly to Exchange Fluctuation Gain/Loss A/c.",
    journalHint: "Settlement Diff: Dr Vendor (Original INR) | Cr Bank (Paid INR) | Dr/Cr Forex Fluctuation Gain/Loss A/c.",
    keywords: ["forex", "usd", "eur", "currency", "exchange", "rate", "fluctuation", "remittance", "fema", "export", "swift"],
  },
  // 5. BANKING & LOAN SYSTEM
  {
    id: "BNK-01",
    domain: "BANKING",
    title: "BRS Clearance, Stale Cheques (>90d) & Loan Interest/Principal Split",
    statutoryRef: "RBI Payment Rules / Schedule III / Income Tax Sec 194A",
    whenApplies: "Bank Payments, Receipts, Contra Transfers, Auto-BRS Suspense, and Loan Ledgers.",
    doThis:
      "Maintain UTR/Cheque Instrument No + Banker Clearance Date; reverse un-encashed cheques >90 days old; split Loan EMI into Principal Liability + Interest Expense + TDS 194A.",
    avoidMistake: "Never post full EMI directly to Expense or leave suspense entries unreconciled at quarter-end.",
    journalHint: "Loan EMI: Dr Loan Liability (Principal) | Dr Interest Expense | Cr Bank | Cr TDS Payable 194A (if NBFC).",
    keywords: ["bank", "brs", "cheque", "utr", "neft", "rtgs", "imps", "upi", "loan", "emi", "interest", "contra", "suspense"],
  },
  // 6. ACCOUNTING STANDARDS (IND AS / AS / SA)
  {
    id: "AS-01",
    domain: "ACCOUNTING_STANDARDS",
    title: "Revenue Recognition, Inventory Valuation & PPE Capitalization",
    statutoryRef: "Ind AS 2 / 16 / 115 & ICAI AS 2 / 9 / 10",
    whenApplies: "Sales billing, Stock valuation at closing, Fixed Asset purchases (Machinery/Computers/Furniture).",
    doThis:
      "Recognize revenue on control transfer; value inventory at lower of Cost or NRV; capitalize Fixed Assets above materiality onto Balance Sheet and charge Schedule II / Sec 32 depreciation.",
    avoidMistake: "Never expense capital Machinery/IT Assets in Direct Purchases or book unbilled advance receipts as Sales revenue.",
    journalHint: "Asset: Dr Fixed Asset Block | Dr Input GST | Cr Vendor / Bank. Closing Dep: Dr Depreciation | Cr Accumulated Dep.",
    keywords: ["ind as", "as 2", "as 9", "as 10", "depreciation", "nrv", "fixed asset", "machinery", "laptop", "furniture"],
  },
  // 7. COMPANIES ACT 2013
  {
    id: "COMP-01",
    domain: "COMPANIES_ACT",
    title: "Holding-Subsidiary Sec 2(87), Ind AS 110 Consolidation & MCA Rule 11(g)",
    statutoryRef: "Companies Act 2013 Sec 2(87), 129(3), 185/186/188 & MCA Rule 11(g)",
    whenApplies: "Private Ltd, Public Ltd, OPC, LLP entities, Parent-Subsidiary links & Related-Party Transactions.",
    doThis:
      "Enforce immutable Edit Log (Rule 11(g)); isolate Subsidiary PAN/GST/Books/Mgmt while eliminating Inter-Company balances in Group Consolidation; verify Board Resolution & arm's-length interest >= G-Sec u/s 186/188.",
    avoidMistake: "Never disable Edit Log on Companies/LLPs, and never advance interest-free loans to directors/related entities u/s 185 without statutory exemption.",
    journalHint: "Inter-Co Transfer: Dr/Cr Inter-Co Current A/c (1901xx) in both entities so Group Consolidation eliminates cleanly to zero.",
    keywords: ["company", "companies act", "subsidiary", "holding", "edit log", "rule 11", "director", "loan", "185", "186", "188", "related party", "schedule iii"],
  },
  // 8. PARTNERSHIP & LLP TAX KNOWLEDGE
  {
    id: "PART-01",
    domain: "PARTNERSHIP_ACT",
    title: "Partner Remuneration Sec 40(b), 12% Interest Ceiling & Sec 194T TDS",
    statutoryRef: "Partnership Act 1932 / Income Tax Act Sec 40(b), 10(2A) & Sec 194T",
    whenApplies: "Partnership Firms & LLPs crediting partner salary, bonus, commission or capital interest.",
    doThis:
      "Verify Partnership Deed authorization before posting Partner Remuneration or Capital Interest; cap Interest at 12% p.a. simple; apply Book Profit slab limits u/s 40(b)(v) (90% on first Rs 6L or Rs 3L floor, 60% balance) & deduct TDS u/s 194T @ 10% above threshold.",
    avoidMistake: "Disallowance triggers if sleeping partners are paid remuneration or interest > 12% is debited without deed clause.",
    journalHint: "Dr Partner Remuneration / Interest Expense | Cr Partner Current / Capital A/c | Cr TDS Payable 194T.",
    keywords: ["partner", "partnership", "llp", "40(b)", "remuneration", "capital interest", "194t", "deed", "drawings"],
  },
  // 9. ESI & EPF REGULATIONS
  {
    id: "EPF-01",
    domain: "ESI_EPF",
    title: "EPF (12%+12% @15k Cap) & ESI (0.75%+3.25% <=21k Gross) Monthly ECR Due Dates",
    statutoryRef: "EPF & MP Act 1952 / ESI Act 1948 / Income Tax Sec 36(1)(va)",
    whenApplies: "Monthly payroll runs, employee salary deductions & statutory ECR challan deposits.",
    doThis:
      "Deduct Employee EPF 12% (capped Basic+DA Rs 15,000) & ESI 0.75% (Gross <= Rs 21,000); accrue Employer 12% EPF + Admin/EDLI (1%) & 3.25% ESI; deposit BOTH on or before 15th of next month.",
    avoidMistake: "Even a 1-day delay depositing Employee EPF/ESI share triggers permanent Income Tax disallowance u/s 36(1)(va) (Form 3CD Clause 20(b))!",
    journalHint: "Dr Salary Expense | Dr Employer EPF/ESI | Cr Net Salary Payable | Cr EPF Payable & ESI Payable.",
    keywords: ["epf", "pf", "esi", "esic", "payroll", "salary", "wages", "ecr", "uan", "36(1)(va)"],
  },
  // 10. GRATUITY ACT 1972
  {
    id: "GRAT-01",
    domain: "GRATUITY",
    title: "Gratuity Eligibility (5 Years), Formula (15/26) & Tax Exemption u/s 10(10)",
    statutoryRef: "Payment of Gratuity Act 1972 Sec 4 / AS 15 / Ind AS 19 / Sec 10(10) IT Act",
    whenApplies: "Organizations with >=10 employees; year-end actuarial provisioning or employee exit >= 5 years (or death/disablement).",
    doThis:
      "Compute payable Gratuity = (Last Drawn Basic + DA) x 15 / 26 x Completed Years (>6 months = 1 full year); exempt up to Rs 20,00,000 u/s 10(10); disallow unpaid gratuity provision u/s 40A(7) unless funded in approved Gratuity Trust.",
    avoidMistake: "Do not divide by 30 days instead of 26 working days, and never claim mere unapproved book provision as tax deduction u/s 40A(7).",
    journalHint: "Provision: Dr Gratuity Expense | Cr Gratuity Provision / Approved Gratuity Trust A/c.",
    keywords: ["gratuity", "15/26", "40a(7)", "10(10)", "5 years", "as 15", "ind as 19", "full and final", "exit"],
  },
  // 11. PAYMENT OF BONUS ACT 1965
  {
    id: "BON-01",
    domain: "BONUS_ACT",
    title: "Statutory Bonus (8.33% Min - 20% Max, Rs 7,000/Min Wage Cap) & Sec 43B(c)",
    statutoryRef: "Payment of Bonus Act 1965 Sec 10-12 / Income Tax Act Sec 36(1)(ii) & 43B(c)",
    whenApplies: "Establishments with >=20 employees for staff earning <= Rs 21,000/month with >=30 working days in FY.",
    doThis:
      "Accrue Statutory Bonus between 8.33% min and 20% max calculated on higher of Rs 7,000/month or State Minimum Wage; disburse within 8 months of FY close & before ITR due date for Sec 43B allowance.",
    avoidMistake: "Do not treat unpaid FY bonus provision as tax-deductible if paid after ITR filing due date (blocked by Sec 43B(c)).",
    journalHint: "Dr Statutory Bonus Expense | Cr Bonus Payable (Sec 43B). Reconcile payment proof before 3 CD filing.",
    keywords: ["bonus", "8.33%", "20%", "7000", "43b", "festival", "ex-gratia", "salary", "payroll"],
  },
  // 12. FACTORIES ACT 1948
  {
    id: "FACT-01",
    domain: "FACTORIES_ACT",
    title: "Factory Overtime (2x Wages Sec 59), Leave Encashment (Sec 79) & Welfare Limits",
    statutoryRef: "Factories Act 1948 Sec 2(m), Sec 59, Sec 79 / Income Tax Sec 43B(f)",
    whenApplies: "Manufacturing premises (>=10 workers with power or >=20 without power).",
    doThis:
      "Pay double-rate wages (2x ordinary rate) whenever worker hours exceed 9 hrs/day or 48 hrs/week (Sec 59); accrue Annual Leave (1 day per 20 worked if >=240 days/yr u/s 79); track Factory License renewal, Safety/PPE & Creche/Canteen compliance (>250 workers).",
    avoidMistake:
      "Never pay normal flat hourly rate for overtime above 48h/week, and note Leave Encashment provision is allowed in Income Tax ONLY on actual payment u/s 43B(f).",
    journalHint: "Dr Factory Wages (Overtime 2x) | Cr Wages Payable; Capitalize Factory Building/Machinery u/s 32.",
    keywords: ["factory", "factories act", "overtime", "2x", "sec 59", "leave encashment", "43b(f)", "manufacturing", "plant", "safety", "worker"],
  },
  // 13. COMMERCIAL VEHICLE WEIGHT, CBM DIMENSIONS & INSURANCE
  {
    id: "VEH-01",
    domain: "VEHICLE_LOGISTICS",
    title: "Vehicle Number Capacity (MT / CBM Dimensions), EWB Part-B & Insurance Check",
    statutoryRef: "Motor Vehicles Act Sec 113/194 / CGST Rule 138 Part-B / Marine-Transit Insurance",
    whenApplies: "All Sales/Purchase freight dispatches requiring truck/container planning, E-Way Bill Part-B & insurance validation.",
    doThis:
      "Validate standard RTO format (e.g. MH01AB1234), compare total cargo weight (kg/MT) and volume (CBM / LxWxH) against vehicle class ceiling, verify vehicle motor & transit insurance expiry BEFORE dispatch, and split Multi-Vehicle E-Way Bill when cargo exceeds truck capacity.",
    avoidMistake:
      "Do not dispatch overloaded vehicles (>rated MT or exceeding container CBM volume) or allow expired motor/transit insurance—risks Motor Vehicles Act heavy fine & transit claim rejection.",
    journalHint: "Check Vehicle Checker right inside ERP before generating E-Way Bill Part-B or GTA Consignment Note.",
    keywords: ["vehicle", "truck", "cbm", "cubic", "ton", "weight", "dimensions", "insurance", "eway", "part-b", "container", "trailer", "transport"],
  },
  // 14. STATISTICS & QUANTITATIVE AUDIT ANALYTICS
  {
    id: "STATS-01",
    domain: "STATISTICS",
    title: "Weighted Moving Average, Dispersion & Z-Score Rate / Unit Ratio Outlier Detection",
    statutoryRef: "ICAI SA 520 Analytical Procedures / Statistical Quality Control",
    whenApplies: "Purchase & Sales rate comparison, flexible alternate-unit weight/count ratios, and cost-price variance analysis.",
    doThis:
      "Compute mean, median, standard deviation (σ), IQR (Q3-Q1), Coefficient of Variation (CV%), weighted historical conversion average (sumAlt/sumPrimary), and flag transactions exceeding |Z| > 2.5σ before approval.",
    avoidMistake:
      "Never treat arithmetic unweighted averages or extreme unit-price typos (e.g. /KGS billed as /PCS = 20x jump) as normal cost—screen outliers statistically.",
    journalHint: "Flag high Z-score voucher rows for Maker-Checker review & display moving-average rate vs Last Purchase Cost (LPC).",
    keywords: ["statistics", "statistical", "z-score", "outlier", "average", "moving average", "median", "std", "deviation", "variance", "ratio", "cv"],
  },
  {
    id: "STATS-02",
    domain: "STATISTICS",
    title: "Benford's First-Digit Fraud Distribution & Cash/Revenue Trend Analytics",
    statutoryRef: "ICAI SA 240 / Forensic Accounting Statistics",
    whenApplies: "Full-ledger scrutiny across large voucher datasets (20,000+ transactions) for fabricated round figures or threshold splitting.",
    doThis:
      "Compare leading-digit empirical frequency of voucher amounts against Benford's Law expected distribution (30.1% for 1 down to 4.6% for 9) using Chi-Square & max-deviation screening.",
    avoidMistake:
      "Avoid approving repetitive just-below-threshold entries (e.g. Rs 9,900 cash splits) without running statistical frequency and Benford conformity checks.",
    journalHint: "Review flagged Chi-Square buckets inside Regulation & SA 240 Analytical Cockpit.",
    keywords: ["benford", "chi-square", "distribution", "regression", "trend", "forensic", "frequency", "statistics", "sa 520", "sa 240"],
  },
];

export interface VehicleCapacityReport {
  vehicleNo: string;
  validFormat: boolean;
  rtoState?: string;
  rtoCode?: string;
  vehicleClass: string;
  estimatedPayloadKg: number;
  estimatedPayloadTons?: number;
  estimatedMaxCbm: number;
  typicalDimensionsFt: string;
  typicalDimensionsMeters: string;
  weightUtilizationPct?: number;
  cbmUtilizationPct?: number;
  multiVehicleSuggested: boolean;
  overVolumeSuggested: boolean;
  insuranceStatus: "ACTIVE" | "EXPIRING_SOON" | "EXPIRED" | "UNVERIFIED";
  insuranceMessage: string;
  note: string;
}

const VEHICLE_STATE_NAMES: Record<string, string> = {
  MH: "Maharashtra",
  DL: "Delhi",
  GJ: "Gujarat",
  KA: "Karnataka",
  TN: "Tamil Nadu",
  UP: "Uttar Pradesh",
  RJ: "Rajasthan",
  WB: "West Bengal",
  HR: "Haryana",
  TS: "Telangana",
  AP: "Andhra Pradesh",
  PB: "Punjab",
  MP: "Madhya Pradesh",
  CG: "Chhattisgarh",
  BR: "Bihar",
  OR: "Odisha",
  KL: "Kerala",
};

export function evaluateVehicleCapacityAndInsurance(
  rawVehicleNo?: string,
  cargoWeightKg?: number,
  cargoCbm?: number,
  insuranceExpiryDate?: string
): VehicleCapacityReport | null {
  const v = (rawVehicleNo ?? "").replace(/[\s-]/g, "").toUpperCase();
  if (!v) return null;

  let insuranceStatus: VehicleCapacityReport["insuranceStatus"] = "UNVERIFIED";
  let insuranceMessage = "Enter Vehicle Insurance Expiry Date to verify policy cover before dispatch.";
  if (insuranceExpiryDate && /^\d{4}-\d{2}-\d{2}$/.test(insuranceExpiryDate.trim())) {
    const cleanExp = insuranceExpiryDate.trim();
    const [ey, em, ed] = cleanExp.split("-").map(Number);
    const expDt = new Date(Date.UTC(ey, em - 1, ed));
    const isValidExp = expDt.getUTCFullYear() === ey && expDt.getUTCMonth() === em - 1 && expDt.getUTCDate() === ed;
    if (isValidExp) {
      const expMs = expDt.getTime();
      const istNow = new Date(Date.now() + 330 * 60_000);
      const istTodayMs = Date.UTC(istNow.getUTCFullYear(), istNow.getUTCMonth(), istNow.getUTCDate());
      const daysLeft = Math.floor((expMs - istTodayMs) / 86400000);
      if (daysLeft < 0) {
        insuranceStatus = "EXPIRED";
        insuranceMessage = `EXPIRED ${Math.abs(daysLeft)} days ago (${cleanExp})! Renew Third-Party / Transit Policy before dispatch.`;
      } else if (daysLeft <= 15) {
        insuranceStatus = "EXPIRING_SOON";
        insuranceMessage = `Expiring in ${daysLeft} day(s) (${cleanExp}) — Schedule renewal now.`;
      } else {
        insuranceStatus = "ACTIVE";
        insuranceMessage = `Active Cover (${daysLeft} days remaining until ${cleanExp}).`;
      }
    }
  }

  const rtoMatch = /^([A-Z]{2})([0-9]{1,2})([A-Z]{0,3})([0-9]{4})$/.exec(v);
  if (!rtoMatch) {
    return {
      vehicleNo: v,
      validFormat: false,
      vehicleClass: "Invalid / Temporary Format",
      estimatedPayloadKg: 0,
      estimatedMaxCbm: 0,
      typicalDimensionsFt: "N/A",
      typicalDimensionsMeters: "N/A",
      multiVehicleSuggested: false,
      overVolumeSuggested: false,
      insuranceStatus,
      insuranceMessage,
      note: "Enter standard Indian RTO number e.g. MH01AB1234 or DL01GC4521 for E-Way Bill Part-B.",
    };
  }

  const [, st, rto, series] = rtoMatch;
  let vehicleClass = "Medium Canter / 17ft-19ft Truck (6-Wheeler)";
  let maxPayloadKg = 9000;
  let maxCbm = 28;
  let dimFt = "17ft L x 7ft W x 7ft H (~833 cft)";
  let dimM = "5.2m x 2.1m x 2.1m";

  if (series.startsWith("G") || series.startsWith("T") || series.startsWith("C")) {
    vehicleClass = "Heavy Commercial Carrier / 32ft-40ft Trailer (10-18 Wheeler)";
    maxPayloadKg = 21000;
    maxCbm = 67;
    dimFt = "32ft-40ft L x 8ft W x 8.5ft H (~2,366 cft)";
    dimM = "12.0m x 2.4m x 2.6m";
  } else if (series.startsWith("L") || series.startsWith("M") || Number(rtoMatch[4]) < 2000) {
    vehicleClass = "Light Commercial Vehicle / Pickup (LCV 8ft-14ft)";
    maxPayloadKg = 2500;
    maxCbm = 9;
    dimFt = "9ft L x 5ft W x 5.5ft H (~318 cft)";
    dimM = "2.7m x 1.5m x 1.7m";
  }

  const weight = Number(cargoWeightKg ?? 0);
  const cbm = Number(cargoCbm ?? 0);
  const multiVehicleSuggested = weight > maxPayloadKg && maxPayloadKg > 0;
  const overVolumeSuggested = cbm > maxCbm && maxCbm > 0;
  const weightPct = weight > 0 ? Number(((weight / maxPayloadKg) * 100).toFixed(1)) : 0;
  const cbmPct = cbm > 0 ? Number(((cbm / maxCbm) * 100).toFixed(1)) : 0;

  return {
    vehicleNo: v,
    validFormat: true,
    rtoState: VEHICLE_STATE_NAMES[st] ?? `State ${st}`,
    rtoCode: `${st}-${rto}`,
    vehicleClass,
    estimatedPayloadKg: maxPayloadKg,
    estimatedPayloadTons: Number((maxPayloadKg / 1000).toFixed(2)),
    estimatedMaxCbm: maxCbm,
    typicalDimensionsFt: dimFt,
    typicalDimensionsMeters: dimM,
    weightUtilizationPct: weightPct,
    cbmUtilizationPct: cbmPct,
    multiVehicleSuggested,
    overVolumeSuggested,
    insuranceStatus,
    insuranceMessage,
    note:
      multiVehicleSuggested || overVolumeSuggested
        ? `Capacity Alert: Cargo (${weight} kg / ${cbm} CBM) exceeds rated ${maxPayloadKg} kg (${maxCbm} CBM) -> Multi-Vehicle EWB split recommended!`
        : `Valid Part-B vehicle (${VEHICLE_STATE_NAMES[st] ?? st}) — Rated ${(maxPayloadKg / 1000).toFixed(1)} MT (${maxCbm} CBM, ${dimFt}).`,
  };
}

export function queryAccountantPreventiveKnowledge(input: {
  domain?: KnowledgeDomainId | "ALL";
  voucherType?: string;
  narration?: string;
  isImport?: boolean;
  currencyCode?: string;
  isCash?: boolean;
  amount?: number;
  search?: string;
}): DomainKnowledgeRule[] {
  const txt = `${input.narration || ""} ${input.search || ""} ${input.voucherType || ""}`.toLowerCase();
  const scored = ENTERPRISE_KNOWLEDGE_BASE.filter(
    (r) => !input.domain || input.domain === "ALL" || r.domain === input.domain
  )
    .map((rule) => {
      let score = 1;
      for (const kw of rule.keywords) {
        if (txt.includes(kw)) score += 3;
      }
      if (rule.domain === "CUSTOMS" && input.isImport) score += 8;
      if (rule.domain === "FOREX" && input.currencyCode && input.currencyCode !== "INR") score += 8;
      if (rule.id === "IT-01" && input.isCash && (input.amount ?? 0) > 10000) score += 10;
      if (rule.id === "GST-01" && input.voucherType === "PURCHASE") score += 4;
      if (rule.id === "GST-02" && (input.voucherType === "SALES" || input.voucherType === "PURCHASE")) score += 4;
      if (
        rule.domain === "BANKING" &&
        (input.voucherType === "BANK" ||
          input.voucherType === "PAYMENT" ||
          input.voucherType === "RECEIPT" ||
          input.voucherType === "CONTRA")
      ) {
        score += 5;
      }
  if (
    (rule.domain === "ESI_EPF" || rule.domain === "GRATUITY" || rule.domain === "BONUS_ACT") &&
    input.voucherType === "PAYROLL"
  ) {
    score += 6;
  }
  return { rule, score };
    })
    .sort((a, b) => b.score - a.score);

  return scored.map((s) => s.rule);
}

export interface StatisticalSummary {
  count: number;
  mean: number;
  median: number;
  stdDev: number;
  cvPct: number;
  min: number;
  max: number;
  q1: number;
  q3: number;
  iqr: number;
}

export function computeStatisticalSummary(values: number[]): StatisticalSummary {
  const clean = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  const n = clean.length;
  if (n === 0) {
    return { count: 0, mean: 0, median: 0, stdDev: 0, cvPct: 0, min: 0, max: 0, q1: 0, q3: 0, iqr: 0 };
  }
  const sum = clean.reduce((s, v) => s + v, 0);
  const mean = sum / n;
  const percentile = (p: number) => {
    if (n === 1) return clean[0];
    const idx = p * (n - 1);
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    return lo === hi ? clean[lo] : clean[lo] + (clean[hi] - clean[lo]) * (idx - lo);
  };
  const median = percentile(0.5);
  const q1 = percentile(0.25);
  const q3 = percentile(0.75);
  const variance = clean.reduce((s, v) => s + (v - mean) ** 2, 0) / n;
  const stdDev = Math.sqrt(variance);
  const cvPct = Math.abs(mean) > 1e-9 ? Number(((stdDev / Math.abs(mean)) * 100).toFixed(2)) : 0;

  return {
    count: n,
    mean: Number(mean.toFixed(4)),
    median: Number(median.toFixed(4)),
    stdDev: Number(stdDev.toFixed(4)),
    cvPct,
    min: clean[0],
    max: clean[n - 1],
    q1: Number(q1.toFixed(4)),
    q3: Number(q3.toFixed(4)),
    iqr: Number((q3 - q1).toFixed(4)),
  };
}

export function detectZScoreOutliers<T>(
  rows: T[],
  valueFn: (row: T) => number,
  zThreshold = 2.5
): { summary: StatisticalSummary; outliers: Array<{ row: T; value: number; zScore: number }> } {
  const vals = rows.map(valueFn).filter((v) => Number.isFinite(v));
  const summary = computeStatisticalSummary(vals);
  if (summary.count < 3 || summary.stdDev <= 1e-9) {
    return { summary, outliers: [] };
  }
  const outliers: Array<{ row: T; value: number; zScore: number }> = [];
  for (const r of rows) {
    const val = valueFn(r);
    if (!Number.isFinite(val)) continue;
    const z = Math.abs((val - summary.mean) / summary.stdDev);
    if (z >= zThreshold) {
      outliers.push({ row: r, value: val, zScore: Number(z.toFixed(2)) });
    }
  }
  return { summary, outliers };
}

const BENFORD_EXPECTED: Record<number, number> = {
  1: 0.30103,
  2: 0.17609,
  3: 0.12494,
  4: 0.09691,
  5: 0.07918,
  6: 0.06695,
  7: 0.05799,
  8: 0.05115,
  9: 0.04576,
};

export function evaluateBenfordFirstDigit(amounts: number[]): {
  sampleSize: number;
  chiSquareStat: number;
  maxDeviationPct: number;
  conformant: boolean;
} {
  const counts = new Map<number, number>();
  let sampleSize = 0;
  for (const amt of amounts) {
    const abs = Math.abs(amt);
    if (!Number.isFinite(abs) || abs < 1) continue;
    const firstChar = String(abs).replace(/^0+\.?0*/, "")[0];
    const digit = Number(firstChar);
    if (digit >= 1 && digit <= 9) {
      counts.set(digit, (counts.get(digit) ?? 0) + 1);
      sampleSize++;
    }
  }
  if (sampleSize < 25) {
    return { sampleSize, chiSquareStat: 0, maxDeviationPct: 0, conformant: true };
  }
  let chiSquare = 0;
  let maxDev = 0;
  for (let d = 1; d <= 9; d++) {
    const obs = counts.get(d) ?? 0;
    const exp = BENFORD_EXPECTED[d] * sampleSize;
    chiSquare += ((obs - exp) ** 2) / Math.max(1, exp);
    const devPct = Math.abs(obs / sampleSize - BENFORD_EXPECTED[d]) * 100;
    if (devPct > maxDev) maxDev = devPct;
  }
  return {
    sampleSize,
    chiSquareStat: Number(chiSquare.toFixed(2)),
    maxDeviationPct: Number(maxDev.toFixed(2)),
    // Critical chi-square (df=8, alpha=0.01) ~20.09; relaxed tolerance for ERP batch uniformity
    conformant: chiSquare <= 40 || maxDev <= 12,
  };
}
