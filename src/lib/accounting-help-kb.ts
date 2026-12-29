/**
 * Comprehensive Indian Accounting, TDS/TCS, Income-tax Act 2025 (with 1961 Map),
 * GST Law, Core Accounting & EasyAccount ERP Help Knowledge Base.
 *
 * Pure deterministic module (no DB writes, no hallucinations).
 * Powers SmartErpChatbot's Help Q&A, live TDS worked calculations,
 * and direct clickable route / tab navigation links.
 */

export interface AccountingHelpTopic {
  id: string;
  code: string;
  category: "TDS" | "TCS" | "INCOME_TAX" | "GST" | "ACCOUNTING" | "ERP_HELP";
  title: string;
  ita2025Map?: string;
  keywords: string[];
  codeAliases: string[]; // exact section codes like "194q", "194c"
  rateSummary?: string;
  thresholdSummary?: string;
  summaryEn: string;
  summaryHi: string;
  calculationFormula: string;
  workedExample: string;
  journalEntry?: string;
  dueDateAndPenalty?: string;
  keyRulesAndExemptions: string[];
  liveTdsCalc?: {
    rateIndPct: number;
    rateOtherPct: number;
    noPanRatePct: number;
    thresholdMode: "EXCESS_ONLY" | "FULL_IF_EXCEEDED" | "NONE";
    thresholdSingleInr: number;
    thresholdAnnualInr: number;
    note: string;
  };
  suggestedTab?: string;
  suggestedTabLabel?: string;
  suggestedUrl?: string;
  suggestedUrlLabel?: string;
}

export interface MatchedHelpCalculation {
  topicCode: string;
  amountInr: number;
  hasPan: boolean;
  isCompany: boolean;
  taxableBaseInr: number;
  appliedRatePct: number;
  tdsAmountInr: number;
  explanationEn: string;
  explanationHi: string;
}

export interface ErpNavSuggestion {
  label: string;
  actionType: "TAB" | "OPEN_URL";
  targetTab?: string;
  targetUrl?: string;
  matchRx: RegExp;
}

export const ACCOUNTING_HELP_KB: AccountingHelpTopic[] = [
  {
    id: "tds-194q",
    code: "Sec 194Q",
    category: "TDS",
    title: "TDS on Purchase of Goods > ₹50 Lakhs",
    ita2025Map: "ITA 2025 Sec 393(1) [1961: Sec 194Q]",
    codeAliases: ["194q", "sec 194q", "section 194q", "393 goods"],
    keywords: ["purchase of goods", "50 lakh", "50l", "buyer turnover", "10 crore", "goods tds", "0.1%", "tcs 206c(1h)", "194q vs 206c"],
    rateSummary: "0.1% (No-PAN u/s 206AA / 397(2): 5%)",
    thresholdSummary: "₹50,00,000 per seller per FY (Buyer preceding-FY turnover > ₹10 Cr)",
    summaryEn:
      "Applies when a **buyer** (whose business turnover exceeded **₹10 Crore** in the preceding financial year) purchases goods worth **more than ₹50,00,000** from a single **resident seller** in a Financial Year. Deduct TDS at **0.1%** ONLY on the **excess amount above ₹50,00,000** (NOT on the full value). Note: **TCS u/s 206C(1H)** on sale of goods is **omitted w.e.f. 01-Apr-2025**.",
    summaryHi:
      "**Sec 194Q** तब लागू होता है जब **खरीदार (Buyer)** का पिछले साल का टर्नओवर **₹10 करोड़ से अधिक** हो और वह किसी एक **निवासी विक्रेता (Resident Seller)** से एक वित्तीय वर्ष में **₹50,00,000 से ज्यादा** का माल खरीदता है। TDS **0.1%** सिर्फ **₹50 लाख से ऊपर की अतिरिक्त राशि (Excess)** पर कटता है (पूरी राशि पर नहीं)। ध्यान दें: **TCS 206C(1H)** `01-Apr-2025` से समाप्त (omitted) हो चुका है।",
    calculationFormula: "TDS u/s 194Q = (Total FY Purchase from Seller − ₹50,00,000) × 0.1%  [If No PAN: × 5%]",
    workedExample:
      "Suppose FY taxable purchases from Vendor A = **₹80,00,000** (GST shown separately on invoice):\n• Exempt threshold: **₹50,00,000**\n• Excess taxable base: ₹80,00,000 − ₹50,00,000 = **₹30,00,000**\n• TDS @ 0.1% = **₹3,000** (or **₹1,50,000** @ 5% if Vendor PAN missing!)",
    journalEntry:
      "Purchase A/c Dr ₹80,00,000 + Input GST Dr | To Vendor A/c Cr ₹(Gross − ₹3,000) | To TDS Payable 194Q Cr ₹3,000",
    dueDateAndPenalty:
      "Deposit: **7th of next month** (30 Apr for March) via Challan **ITNS 281** (Code `94Q`). Quarterly Return: **Form 26Q** (31 Jul / 31 Oct / 31 Jan / 31 May). Default: **1% pm** late deduction / **1.5% pm** late deposit interest u/s 201(1A), **₹200/day** fee u/s 234E, and **30% expense disallowance** u/s 40(a)(ia).",
    keyRulesAndExemptions: [
      "GST component is **excluded** from ₹50L limit & TDS calculation if shown separately on invoice (CBDT Circular 13/2021).",
      "On **advance payment**, TDS is deducted on the entire amount exceeding ₹50L (inclusive of GST until invoice is split).",
      "Not applicable on **Import of Goods** (Customs/BOE applies instead) or transactions already covered under another TDS/TCS section (except omitted 206C(1H)).",
      "Triggers at earlier of **Credit to vendor account** or **Payment**.",
      "Purchase returns reduce gross credit only if refunded/adjusted before TDS is booked.",
    ],
    liveTdsCalc: {
      rateIndPct: 0.1,
      rateOtherPct: 0.1,
      noPanRatePct: 5,
      thresholdMode: "EXCESS_ONLY",
      thresholdSingleInr: 0,
      thresholdAnnualInr: 5000000,
      note: "Calculated on excess above ₹50,00,000 threshold (excl. GST when shown separately).",
    },
    suggestedTab: "statutory",
    suggestedTabLabel: "Open Income Tax, 3CD & TDS",
    suggestedUrl: "/utilities/tds-working",
    suggestedUrlLabel: "Open TDS Working Calculator",
  },
  {
    id: "tds-194c",
    code: "Sec 194C",
    category: "TDS",
    title: "TDS on Contractors, Sub-Contractors, Freight (GTA) & Job Work",
    ita2025Map: "ITA 2025 Sec 393(1) Sl. 6(i) [1961: Sec 194C]",
    codeAliases: ["194c", "sec 194c", "section 194c", "94c"],
    keywords: ["contractor", "sub-contractor", "freight", "gta", "transport", "job work", "labour", "security", "housekeeping", "courier", "packing", "1%", "2%", "30000", "1 lakh"],
    rateSummary: "1% (Individual / HUF — PAN 4th char 'P'/'H') | 2% (Company / Firm / LLP / AOP) | No-PAN: 20%",
    thresholdSummary: "Single bill > ₹30,000 OR Annual aggregate > ₹1,00,000 per contractor per FY",
    summaryEn:
      "Applies to any **work contract** (including labour supply, GTA freight/logistics, job work, catering, security, housekeeping, advertising, printing, AMC with labour). Rate depends on the **4th character of the payee's PAN**: `'P'`/`'H'` = **1%**, all others (`'C'`, `'F'`, `'T'`, etc.) = **2%**, Missing PAN = **20%**.",
    summaryHi:
      "**Sec 194C** किसी भी **वर्क कॉन्ट्रैक्ट** (लेबर, GTA भाड़ा/ट्रांसपोर्ट, जॉब वर्क, सिक्योरिटी, हाउसकीपिंग, पैकिंग, एडवरटाइजिंग, प्रिंटिंग) पर लागू होता है। रेट **PAN के 4वें अक्षर** से तय होता है: `'P'` (Individual) या `'H'` (HUF) = **1%**, Company/Firm/LLP (`'C'`, `'F'`) = **2%**, और बिना PAN = **20%**। सीमा: सिंगल बिल **> ₹30,000** या साल भर में कुल **> ₹1,00,000**।",
    calculationFormula: "If Single Bill > ₹30,000 OR FY Aggregate > ₹1,00,000 → TDS = Taxable Base (excl. GST) × 1% (Ind/HUF) or 2% (Others)  [No PAN: 20%]",
    workedExample:
      "• **Individual Transporter (PAN `ABCPX1234Z`), Bill = ₹45,000** (> ₹30k): 1% × ₹45,000 = **₹450**.\n• **Pvt Ltd Logistics Co (PAN `AAACL1234K`), 4 bills of ₹28,000 each (= ₹1,12,000 > ₹1L):** Once FY total crosses ₹1,00,000, TDS @ 2% applies on the **entire ₹1,12,000** = **₹2,240**!",
    journalEntry:
      "Freight / Contractor Exp Dr ₹45,000 | To Vendor A/c Cr ₹44,550 | To TDS Payable 194C Cr ₹450",
    dueDateAndPenalty:
      "Deposit: **7th of next month** (30 Apr for March), Challan **ITNS 281** (Code `94C`). Return: **Form 26Q**. Penalty: 1%/1.5% pm u/s 201(1A), ₹200/day u/s 234E, **30% disallowance** u/s 40(a)(ia).",
    keyRulesAndExemptions: [
      "**GTA Exemption u/s 194C(6):** NO TDS if transporter owns **≤ 10 goods carriages** at any time during the FY AND gives a signed **declaration + valid PAN**.",
      "Once annual total crosses **₹1,00,000**, TDS applies on the **entire cumulative amount** (including earlier bills under ₹30,000) — unlike 194Q which is only on excess!",
      "Exclude **GST** if shown separately on invoice (Circular 23/2017).",
      "Does NOT cover purely **professional/technical services** (those fall under **194J**).",
    ],
    liveTdsCalc: {
      rateIndPct: 1,
      rateOtherPct: 2,
      noPanRatePct: 20,
      thresholdMode: "FULL_IF_EXCEEDED",
      thresholdSingleInr: 30000,
      thresholdAnnualInr: 100000,
      note: "Rate 1% for Individual/HUF (PAN 4th char P/H) and 2% for Co/Firm/LLP. Once threshold breached, TDS applies on FULL value.",
    },
    suggestedTab: "statutory",
    suggestedTabLabel: "Open Income Tax, 3CD & TDS",
    suggestedUrl: "/utilities/tds-working",
    suggestedUrlLabel: "Open TDS Working Calculator",
  },
  {
    id: "tds-194j",
    code: "Sec 194J",
    category: "TDS",
    title: "TDS on Professional Fees, Technical Services, Audit, Legal & Director Fees",
    ita2025Map: "ITA 2025 Sec 393(1) Sl. 6(iii) [1961: Sec 194J]",
    codeAliases: ["194j", "194j(a)", "194j(b)", "194j(ba)", "sec 194j", "section 194j", "94j"],
    keywords: ["professional", "technical", "audit fee", "ca fee", "legal", "advocate", "consultant", "software", "director", "sitting fee", "royalty", "call centre", "50000"],
    rateSummary: "194J(a) Technical / Call Centre: 2% | 194J(b) Professional / Legal / Audit / Director: 10% | No-PAN: 20%",
    thresholdSummary: "₹50,000 per FY per category (w.e.f. 01-Apr-2025; was ₹30,000). ₹0 threshold for Director fees!",
    summaryEn:
      "Covers **194J(a)** (Technical services, call centres, film royalty — **2%**) and **194J(b)** (CA/Audit, legal, consultancy, medical, architecture, interior design, accounting — **10%**). Threshold raised to **₹50,000/yr** w.e.f. 01-Apr-2025 per separate nature. **Director remuneration / sitting fees** have **NO threshold** (10% from ₹1).",
    summaryHi:
      "**194J(a)** (टेक्निकल सर्विसेज, कॉल सेंटर, फिल्म रॉयल्टी) पर **2%**, और **194J(b)** (CA/ऑडिट, लीगल, कंसल्टेंसी, मेडिकल, आर्किटेक्ट) पर **10%** TDS कटता है। सीमा **01-Apr-2025** से **₹50,000/वर्ष** (पहले ₹30,000) है। **डायरेक्टर सिटिंग फीस** पर कोई सीमा नहीं (₹1 से 10%)।",
    calculationFormula: "If FY Total > ₹50,000 (or > ₹0 for Director) → TDS = Base (excl. GST) × 2% (Tech) or 10% (Prof) [No-PAN: 20%]",
    workedExample:
      "• CA Audit Bill = **₹75,000 + 18% GST (₹13,500)** → TDS u/s 194J(b) @ 10% on ₹75,000 = **₹7,500** (Vendor payable = ₹81,000).\n• Director Sitting Fee = **₹20,000** → No threshold! TDS @ 10% = **₹2,000**.",
    dueDateAndPenalty:
      "Deposit: **7th of next month** (ITNS 281 Code `94J`), Form **26Q**. Exclude GST shown separately.",
    keyRulesAndExemptions: [
      "Thresholds apply **separately** to Professional, Technical, Royalty, and Non-compete fees.",
      "Director fees (not in employer-employee capacity) attract **10% TDS with ₹0 limit**.",
      "Finance Act 2025 raised annual limit from ₹30,000 to **₹50,000** w.e.f. 01-Apr-2025.",
    ],
    liveTdsCalc: {
      rateIndPct: 10,
      rateOtherPct: 10,
      noPanRatePct: 20,
      thresholdMode: "FULL_IF_EXCEEDED",
      thresholdSingleInr: 0,
      thresholdAnnualInr: 50000,
      note: "10% for Professional/Audit/Legal/Director (194J(b)); use 2% for purely Technical services (194J(a)).",
    },
    suggestedTab: "statutory",
    suggestedTabLabel: "Open Income Tax, 3CD & TDS",
    suggestedUrl: "/utilities/tds-working",
    suggestedUrlLabel: "Open TDS Working Calculator",
  },
  {
    id: "tds-194i",
    code: "Sec 194I",
    category: "TDS",
    title: "TDS on Rent (Plant/Machinery 2% & Land/Building/Godown 10%)",
    ita2025Map: "ITA 2025 Sec 393(1) Sl. 2(ii) [1961: Sec 194I]",
    codeAliases: ["194i", "194i(a)", "194i(b)", "sec 194i", "section 194i", "94i"],
    keywords: ["rent", "godown", "warehouse", "office rent", "lease", "plant rent", "machinery rent", "600000", "50000 per month"],
    rateSummary: "194I(a) Plant/Machinery/Equipment: 2% | 194I(b) Land/Building/Furniture: 10% | No-PAN: 20%",
    thresholdSummary: "₹50,000 per month or part of a month (w.e.f. 01-Apr-2025; previously ₹2,40,000/yr)",
    summaryEn:
      "Deduct TDS on rent if payment exceeds **₹50,000 per month or part of a month** (Finance Act 2025 amendment w.e.f. 01-Apr-2025; ~₹6,00,000/yr annualized). Rate: **2%** for machinery/equipment, **10%** for land/building/office/godown.",
    summaryHi:
      "**01-Apr-2025** से किराये (Rent) पर TDS तभी कटेगा जब किराया **₹50,000 प्रति माह या माह के भाग** से अधिक हो। प्लांट/मशीनरी पर **2%**, और जमीन/बिल्डिंग/ऑफिस/गोदाम पर **10%** (बिना PAN **20%**)।",
    calculationFormula: "Monthly Rent > ₹50,000 → TDS = Monthly Rent (excl. GST) × 2% (Machinery) or 10% (Building)",
    workedExample:
      "Office Rent = **₹65,000/month + GST** → > ₹50,000/mo threshold → TDS u/s 194I(b) @ 10% = **₹6,500/month**.",
    dueDateAndPenalty: "Deposit: **7th of next month** (ITNS 281 Code `94I`), Form **26Q**.",
    keyRulesAndExemptions: [
      "GST on commercial rent is excluded from TDS base if shown separately.",
      "Refundable security deposit does not attract TDS.",
      "Co-owners share threshold individually based on each owner's separate rent share.",
    ],
    liveTdsCalc: {
      rateIndPct: 10,
      rateOtherPct: 10,
      noPanRatePct: 20,
      thresholdMode: "FULL_IF_EXCEEDED",
      thresholdSingleInr: 50000,
      thresholdAnnualInr: 600000,
      note: "10% for Building/Land/Godown (194I(b)); 2% for Plant & Machinery (194I(a)). Threshold ₹50,000/month.",
    },
    suggestedTab: "statutory",
    suggestedTabLabel: "Open Income Tax, 3CD & TDS",
    suggestedUrl: "/utilities/tds-working",
    suggestedUrlLabel: "Open TDS Working Calculator",
  },
  {
    id: "tds-194h",
    code: "Sec 194H",
    category: "TDS",
    title: "TDS on Commission & Brokerage",
    ita2025Map: "ITA 2025 Sec 393(1) Sl. 1(ii) [1961: Sec 194H]",
    codeAliases: ["194h", "sec 194h", "section 194h", "94h"],
    keywords: ["commission", "brokerage", "agent fee", "referral fee", "20000"],
    rateSummary: "2% (reduced from 5% w.e.f. 01-Oct-2024) | No-PAN: 20%",
    thresholdSummary: "₹20,000 per FY (raised from ₹15,000 w.e.f. 01-Apr-2025)",
    summaryEn:
      "TDS at **2%** on sales commission, brokerage, or agent incentive exceeding **₹20,000/yr** (w.e.f. 01-Apr-2025). Prior rate of 5% was cut to **2%** w.e.f. 01-Oct-2024.",
    summaryHi:
      "कमीशन/ब्रोकरेज/एजेंट फीस पर **2% TDS** (`01-Oct-2024` से 5% की जगह 2%), सीमा **₹20,000/वर्ष** (`01-Apr-2025` से)। बिना PAN **20%**।",
    calculationFormula: "If FY Commission > ₹20,000 → TDS = Commission (excl. GST) × 2%",
    workedExample: "Agent Commission = **₹35,000** → TDS u/s 194H @ 2% = **₹700**.",
    dueDateAndPenalty: "Deposit: **7th of next month** (ITNS 281 Code `94H`), Form **26Q**.",
    keyRulesAndExemptions: [
      "Trade discounts shown on invoice are NOT commission.",
      "Does not apply to insurance commission (covered by 194D) or professional fees (194J).",
    ],
    liveTdsCalc: {
      rateIndPct: 2,
      rateOtherPct: 2,
      noPanRatePct: 20,
      thresholdMode: "FULL_IF_EXCEEDED",
      thresholdSingleInr: 0,
      thresholdAnnualInr: 20000,
      note: "Updated Finance (No. 2) Act 2024 rate: 2% (not old 5%); threshold ₹20,000/yr.",
    },
    suggestedTab: "statutory",
    suggestedTabLabel: "Open Income Tax, 3CD & TDS",
    suggestedUrl: "/utilities/tds-working",
    suggestedUrlLabel: "Open TDS Working Calculator",
  },
  {
    id: "tds-194a",
    code: "Sec 194A",
    category: "TDS",
    title: "TDS on Interest (Other Than Securities / Unsecured Loans)",
    ita2025Map: "ITA 2025 Sec 393(1) Sl. 5 [1961: Sec 194A]",
    codeAliases: ["194a", "sec 194a", "section 194a", "94a"],
    keywords: ["interest tds", "unsecured loan", "fd interest", "nbfc interest", "10000"],
    rateSummary: "10% | No-PAN: 20%",
    thresholdSummary: "₹10,000/yr (Non-bank lenders / Others w.e.f. 01-Apr-2025); ₹50k/₹1L for Banks & Sr. Citizens",
    summaryEn:
      "Applies to interest paid on **unsecured loans, ICDs, NBFC loans, and deposits**. Rate **10%** once interest exceeds **₹10,000/yr** (non-bank). Bank loans & firm interest to partners (**194T**) are excluded from 194A.",
    summaryHi:
      "अनसिक्योर्ड लोन/NBFC/डिपॉज़िट ब्याज पर **10% TDS** (सीमा **₹10,000/वर्ष** `01-Apr-2025` से)। बैंक लोन के ब्याज पर 194A लागू नहीं होता। पार्टनर के ब्याज पर अब **Sec 194T** लागू होता है।",
    calculationFormula: "If Non-Bank Interest > ₹10,000/yr → TDS = Interest × 10% [No-PAN: 20%]",
    workedExample: "Unsecured Loan Interest = **₹1,20,000/yr** → TDS u/s 194A @ 10% = **₹12,000**.",
    dueDateAndPenalty: "Deposit: **7th of next month** (ITNS 281 Code `94A`), Form **26Q**.",
    keyRulesAndExemptions: [
      "Interest paid to scheduled Banks/LIC/Financial Corporations is exempt.",
      "Interest paid by a firm to a partner is covered by **Sec 194T** (not 194A).",
    ],
    liveTdsCalc: {
      rateIndPct: 10,
      rateOtherPct: 10,
      noPanRatePct: 20,
      thresholdMode: "FULL_IF_EXCEEDED",
      thresholdSingleInr: 0,
      thresholdAnnualInr: 10000,
      note: "Applies to non-bank unsecured loan/NBFC interest > ₹10,000/yr.",
    },
    suggestedTab: "statutory",
    suggestedTabLabel: "Open Income Tax, 3CD & TDS",
  },
  {
    id: "tds-194t",
    code: "Sec 194T",
    category: "TDS",
    title: "TDS on Partner Salary, Remuneration, Commission, Bonus or Interest",
    ita2025Map: "ITA 2025 Sec 393(1) [1961: Sec 194T, w.e.f. 01-Apr-2025]",
    codeAliases: ["194t", "sec 194t", "section 194t", "94t"],
    keywords: ["partner salary", "partner remuneration", "partner interest", "llp partner", "partnership firm"],
    rateSummary: "10% | No-PAN: 20%",
    thresholdSummary: "₹20,000 per FY aggregate per partner (w.e.f. 01-Apr-2025)",
    summaryEn:
      "Introduced w.e.f. **01-Apr-2025**: Partnership firms and LLPs must deduct **10% TDS** on salary, remuneration, bonus, commission, or interest paid/credited to partners exceeding **₹20,000/yr**.",
    summaryHi:
      "**01-Apr-2025** से लागू: पार्टनरशिप फर्म या LLP द्वारा पार्टनर को दी गई **सैलरी, रेम्यूनरेशन, बोनस, कमीशन या ब्याज** ₹20,000/वर्ष से ऊपर होने पर **10% TDS** काटना अनिवार्य है।",
    calculationFormula: "If Partner Payment/Credit > ₹20,000/yr → TDS = Total × 10%",
    workedExample: "LLP Partner Remuneration = **₹3,00,000/yr** → TDS u/s 194T @ 10% = **₹30,000**.",
    dueDateAndPenalty: "Deposit: **7th of next month** (ITNS 281 Code `94T`), Form **26Q**.",
    keyRulesAndExemptions: ["Profit share exempt u/s 10(2A) and capital withdrawal are NOT covered by 194T."],
    liveTdsCalc: {
      rateIndPct: 10,
      rateOtherPct: 10,
      noPanRatePct: 20,
      thresholdMode: "FULL_IF_EXCEEDED",
      thresholdSingleInr: 0,
      thresholdAnnualInr: 20000,
      note: "Applicable to partnership firms & LLPs w.e.f. 01-Apr-2025.",
    },
    suggestedTab: "statutory",
    suggestedTabLabel: "Open Income Tax, 3CD & TDS",
  },
  {
    id: "tds-195-192-206c",
    code: "Sec 195 / 192 / 206C(1)",
    category: "TCS",
    title: "Foreign Remittance (195), Salary (192), TCS on Scrap (206C(1)) & No-PAN (206AA)",
    ita2025Map: "ITA 2025 Sec 393(2), Sec 392, Sec 394 & Sec 397(2)",
    codeAliases: ["195", "192", "206c", "206c(1)", "206c(1h)", "206aa", "201(1a)", "234e", "394", "397", "194m", "194o"],
    keywords: ["foreign remittance", "27q", "15ca", "15cb", "dtaa", "salary tds", "24q", "scrap tcs", "27eq", "missing pan", "20%", "late deduction", "late deposit", "interest tds", "late fee", "200 per day"],
    rateSummary: "195: DTAA/20%+SC+Cess | 192: Slab (₹12L 87A rebate) | Scrap TCS 206C(1): 2% (w.e.f. 01-Apr-2026) | No-PAN: 20% (5% for 194Q/194O)",
    thresholdSummary: "195: ₹0 | 192: ₹4L basic exemption (New Regime) | 206C(1) Scrap: ₹0",
    summaryEn:
      "• **Sec 195 (Form 27Q):** TDS on foreign service/royalty/interest remittances (check **Form 15CA/15CB** & DTAA w/ TRC + Form 10F).\n• **Sec 192 (Form 24Q):** Monthly average slab TDS on salary (New Regime default: ₹4L exempt, ₹12L Sec 87A rebate).\n• **TCS 206C(1) / ITA 2025 Sec 394 (Form 27EQ):** Scrap TCS raised from 1% to **2% w.e.f. 01-Apr-2026**; **206C(1H)** on goods **omitted w.e.f. 01-Apr-2025**.\n• **Sec 206AA:** Missing/invalid PAN triggers **20% TDS** (capped at **5%** for 194Q/194O).\n• **Sec 201(1A):** **1%/month** (late deduction) & **1.5%/month** (late deposit).\n• **Sec 234E:** **₹200/day** late return filing fee (max = TDS amount).",
    summaryHi:
      "• **Sec 195 (Form 27Q):** विदेशी पेमेंट (सॉफ्टवेयर/कंसल्टिंग/रॉयल्टी) पर **15CA/15CB** और DTAA रेट से TDS।\n• **Sec 192 (Form 24Q):** सैलरी TDS (न्यू रिजीम: ₹4L छूट + ₹12L तक 87A रिबेट)।\n• **TCS 206C(1) / Sec 394 (Form 27EQ):** स्क्रैप पर TCS `01-Apr-2026` से **2%** (पहले 1%); **206C(1H)** `01-Apr-2025` से बंद।\n• **Sec 206AA:** बिना PAN **20%** (194Q/194O में **5%**)।\n• **Sec 201(1A) ब्याज:** देर से कटने पर **1%/माह**, देर से जमा करने पर **1.5%/माह**।\n• **Sec 234E:** रिटर्न लेट होने पर **₹200/दिन** फीस।",
    calculationFormula: "Interest 201(1A) = TDS × 1% × months (late deduction) + TDS × 1.5% × months (late deposit; part of month = full month)",
    workedExample: "TDS ₹10,000 due on 7 May deposited on 12 Jun → 2 months (May + Jun part) × 1.5% = **₹300 interest**.",
    keyRulesAndExemptions: [
      "Always treat **part of a month as a full month** for Sec 201(1A) interest.",
      "File 24Q/26Q/27Q by **31 Jul (Q1), 31 Oct (Q2), 31 Jan (Q3), 31 May (Q4)**; 27EQ due 15 days earlier (15 Jul/15 Oct/15 Jan/15 May).",
    ],
    suggestedTab: "statutory",
    suggestedTabLabel: "Open Income Tax, 3CD & TDS",
    suggestedUrl: "/utilities/tds-working",
    suggestedUrlLabel: "Open TDS/TCS Working & FVU",
  },
  {
    id: "it-43bh-40a3-269",
    code: "Sec 43B(h) / 40A(3) / 40(a)(ia) / 269SS-T-ST",
    category: "INCOME_TAX",
    title: "Key Income Tax Disallowances, MSME 45-Day Rule & Cash Limits",
    ita2025Map: "ITA 2025 (eff. 01-Apr-2026: 3CD → Form 26, 26AS/AIS → Form 168)",
    codeAliases: ["43b", "43b(h)", "40a(3)", "40a3", "40(a)(ia)", "269st", "269ss", "269t", "form 26", "form 168", "sec 32", "ita 2025"],
    keywords: ["msme", "45 days", "15 days", "udyam", "cash limit", "10000", "2 lakh", "20000", "loan cash", "disallowance", "30%", "depreciation", "wdv", "3cd"],
    summaryEn:
      "• **Sec 43B(h) (MSME):** Dues to registered **Micro/Small** manufacturers/service providers must be paid within **15 days** (no written agreement) or **45 days** (with agreement). Late unpaid dues at year-end are **100% disallowed** until actually paid! **Traders (NIC 45/46/47) are EXEMPT** from 43B(h).\n• **Sec 40A(3):** Cash expense > **₹10,000** in a single day to one person = **100% disallowed** (₹35,000 for GTA transport).\n• **Sec 40(a)(ia):** Failure to deduct/deposit TDS = **30% expense disallowance**.\n• **Sec 269ST:** Receiving **₹2,00,000+** in cash = **100% penalty u/s 271DA**.\n• **Sec 269SS / 269T:** Accepting or repaying loans/deposits **≥ ₹20,000 in cash** = 100% penalty.\n• **Income-tax Act, 2025 (w.e.f. 01-Apr-2026):** Tax Audit Form 3CD → **Form 26**, AIS/26AS → **Form 168**.",
    summaryHi:
      "• **Sec 43B(h) (MSME):** Micro/Small मैन्युफैक्चरर/सर्विस वेंडर का पेमेंट **15 दिन** (बिना एग्रीमेंट) या **45 दिन** (लिखित एग्रीमेंट) में करना जरूरी है, वरना साल के अंत में **100% खर्च अस्वीकृत (disallowed)**। **Traders पर लागू नहीं**।\n• **Sec 40A(3):** एक दिन में एक पार्टी को **₹10,000 से अधिक कैश खर्च** = 100% disallowed (GTA के लिए ₹35,000)।\n• **Sec 40(a)(ia):** TDS न काटने पर खर्च का **30% disallowed**।\n• **Sec 269ST:** **₹2,00,000+** कैश रिसीप्ट पर **100% पेनल्टी**।\n• **Sec 269SS/269T:** **₹20,000+** कैश लोन लेने या चुकाने पर 100% पेनल्टी।",
    calculationFormula: "40(a)(ia) Disallowance = Expense × 30% | 40A(3) Disallowance = Cash Payment × 100% (if > ₹10,000/day)",
    workedExample: "Unpaid Micro Enterprise service bill of ₹2,00,000 aged 52 days on 31 Mar → **₹2,00,000 added back** to taxable income u/s 43B(h) (allowed in year of payment).",
    keyRulesAndExemptions: [
      "Always verify **Udyam Registration Certificate** & **Activity Type** (Manufacturing/Services vs Trading) in Party Master.",
      "Sec 32 WDV Depreciation: **Plant & Machinery 15%**, **Computers/Software 40%**, **Furniture 10%**, **Building 10%** (half rate if put to use < 180 days).",
    ],
    suggestedTab: "statutory",
    suggestedTabLabel: "Open Income Tax, 3CD & MSME Report",
  },
  {
    id: "gst-core-rules",
    code: "GST Core (16(2), 17(5), RCM, EWB, GST 2.0)",
    category: "GST",
    title: "GST Rules: 180-Day ITC, Blocked Credit, RCM, E-Way Bill, GST 2.0 Slabs & Set-Off",
    codeAliases: ["16(2)", "rule 37", "17(5)", "rule 138", "rule 88a", "sec 34", "gst 2.0", "rcm", "eway", "e-way"],
    keywords: ["180 day", "itc reversal", "blocked credit", "reverse charge", "gta rcm", "e-way bill", "part a", "part b", "transporter id", "gst rate", "28%", "12%", "40%", "5%", "18%", "set off", "credit note", "debit note", "gstr-1", "gstr-2b", "gstr-3b", "ims", "place of supply"],
    rateSummary: "GST 2.0 (w.e.f. 22-Sep-2025): 0%, 3% (Gold), 5% (Merit), 18% (Std), 40% (Rare/Demerit)",
    thresholdSummary: "E-Way Bill: Consignment > ₹50,000 | B2CL: Inter-state Unreg > ₹1,00,000",
    summaryEn:
      "• **Sec 16(2) / Rule 37 (180-Day Rule):** Pay supplier (taxable + GST) within **180 days** of invoice date; otherwise reverse proportionate ITC in GSTR-3B + interest u/s 50 (reclaim upon payment!).\n• **Sec 17(5) Blocked ITC:** No ITC on motor vehicles (≤13 seats, unless resale/transport), food/beverages, club/health, personal use, construction of immovable property.\n• **RCM (Sec 9(3)):** Recipient pays GST in **cash** on GTA (5% RCM), legal advocate fees, director sitting fees, import of services (18%), sponsorship — then claims ITC if eligible.\n• **Rule 138 E-Way Bill:** Mandatory > **₹50,000**. **Part-A Only** allowed with Transporter ID (no vehicle number required until Part-B!).\n• **Rule 88A ITC Set-Off Order:** Exhaust **IGST ITC completely first** (IGST → CGST/SGST) before touching CGST or SGST credits; **CGST ≠ SGST** cross-utilization is NOT allowed!\n• **GST 2.0 (Notif. 09/2025-CT(Rate), w.e.f. 22-Sep-2025):** Standard slabs simplified to **0%, 3%, 5%, 18%, 40%** (legacy 12%/28% apply only to pre-reform bills).",
    summaryHi:
      "• **Sec 16(2) Rule 37 (180 दिन):** इनवॉइस डेट से **180 दिन** में सप्लायर पेमेंट न हो तो ITC रिवर्स करना होगा (+ ब्याज; बाद में पेमेंट पर फिर क्लेम कर सकते हैं)।\n• **Sec 17(5) Blocked Credit:** कार/मोटर वाहन, खाना-पीना, पर्सनल खर्च, बिल्डिंग निर्माण पर ITC नहीं मिलता।\n• **RCM (Sec 9(3)):** GTA (5%), वकील फीस, डायरेक्टर सिटिंग फीस, इम्पोर्ट सर्विस पर प्राप्तकर्ता खुद **कैश में GST** भरता है।\n• **Rule 138 E-Way Bill:** **₹50,000+** पर अनिवार्य। बिना वाहन नंबर के सिर्फ **Transporter ID** से **Part-A E-Way Bill** बन सकता है।\n• **Rule 88A सेट-ऑफ नियम:** पहले **IGST ITC पूरा खत्म** करें; CGST का उपयोग SGST के लिए नहीं हो सकता।\n• **GST 2.0 (22-Sep-2025 से):** मुख्य स्लैब **0%, 3%, 5%, 18%, 40%** हैं (12%/28% सिर्फ पुरानी एंट्रीज़ में)।",
    calculationFormula: "180-Day ITC Reversal = GST on Bill × (Unpaid Amount ÷ Total Bill Value)",
    workedExample: "Purchase Bill ₹1,18,000 (GST ₹18,000), ₹59,000 unpaid past 180 days → Reverse **₹9,000 ITC** u/s 16(2) Rule 37.",
    keyRulesAndExemptions: [
      "Keep **CGST === SGST** always equal on intra-state supplies (rounded symmetrically).",
      "In EasyAccount ERP, outward tax ledgers use **`GST Liability`** prefix and inward 2A/2B ITC ledgers use **`GST Credit`** prefix.",
      "Credit Note / Debit Note (Sec 34) linked to original invoice via `PrecDocDtls` for e-Invoice IRP v1.1.",
    ],
    suggestedTab: "gst",
    suggestedTabLabel: "Open GST Compliances & Recon Hub",
  },
  {
    id: "acc-core-basics",
    code: "Accounting Core",
    category: "ACCOUNTING",
    title: "Golden Rules, BRS, Dual Currency (AS-11), BOE Landed Cost & Financial Statements",
    codeAliases: ["golden rules", "brs", "as 11", "as-11", "as 2", "cogs", "trial balance", "balance sheet"],
    keywords: ["double entry", "debit credit", "personal real nominal", "bank reconciliation", "forex", "exchange rate", "landed cost", "bill of entry", "prepaid", "accrual", "gross profit", "net profit", "current ratio", "working capital", "journal entry"],
    summaryEn:
      "• **3 Golden Rules of Double Entry:**\n  1. **Personal A/c:** Debit the receiver, Credit the giver.\n  2. **Real A/c:** Debit what comes in, Credit what goes out.\n  3. **Nominal A/c:** Debit all expenses & losses, Credit all incomes & gains.\n• **BRS (Bank Reconciliation Statement):** Reconciles Cash Book bank balance vs Bank Statement (timing gaps: cheques issued not presented, deposits not cleared, bank charges w/ GST).\n• **AS-11 Dual Currency:** Record foreign invoice at transaction-date spot rate (₹/USD); revalue closing unpaid monetary balances at year-end rate — FX gain/loss hits P&L.\n• **Import BOE (AS-2 vs GST):** **BCD + SWS + Freight/CHA** add to **inventory landed cost**; **IGST** paid at customs is **refundable/creditable ITC** (NOT cost!). Match IMPG strictly on **BOE No., BOE Date, Port Code, Taxable Value & IGST**.\n• **COGS & Margins:** COGS = Opening Stock + Direct Purchases + Direct Expenses − Closing Stock; Gross Profit = Sales − COGS; Net Profit = GP − Indirect Expenses.",
    summaryHi:
      "• **डबल-एंट्री के 3 गोल्डन नियम:**\n  1. **Personal:** पाने वाले को Dr, देने वाले को Cr।\n  2. **Real:** आने वाली वस्तु Dr, जाने वाली Cr।\n  3. **Nominal:** सभी खर्च/हानि Dr, सभी आय/लाभ Cr।\n• **BRS:** बुक बैलेंस और बैंक स्टेटमेंट का मिलान (चेक क्लियरिंग, बैंक चार्जेज़ + GST)।\n• **AS-11 ड्यूल करेंसी:** विदेशी इनवॉइस को स्पॉट रेट पर बुक करें और क्लोज़िंग बैलेंस को रीवैल्यू करें।\n• **इम्पोर्ट BOE:** **BCD/SWS/फ्रेट** माल की कीमत (Cost) में जुड़ते हैं, लेकिन **IGST** इनपुट टैक्स क्रेडिट (ITC) है।",
    calculationFormula: "Balance Sheet Check: Assets = Liabilities + Equity + Net Profit  |  Current Ratio = Current Assets ÷ Current Liabilities",
    workedExample: "Import USD 10,000 @ ₹85 = ₹8,50,000 | Assessable Value ₹8,60,000 | BCD 10% ₹86,000 (Cost) | IGST 18% ₹1,70,280 (ITC Credit, NOT Cost).",
    keyRulesAndExemptions: [
      "Sales / Credit Note / Debit Note **cannot reuse the same Invoice Number** within the same entity & FY.",
      "Purchase / Expense / Journal / Payment share one inward bill check: Same Party + Inv No + Date = **Blocked**; different date = **Warning + Confirm popup**.",
      "Same 10-char PAN across multiple GSTINs consolidates into one **Master PAN Ledger** view automatically.",
    ],
    suggestedTab: "financials",
    suggestedTabLabel: "Open Financials, TB, P&L & BS",
  },
  {
    id: "erp-howto-guide",
    code: "EasyAccount Help",
    category: "ERP_HELP",
    title: "How to Use EasyAccount ERP: Entries, PDFs, Bank GST, E-Way Bill & Recon",
    codeAliases: ["help", "guide", "how to", "kaise banaye", "tutorial"],
    keywords: ["create invoice", "sales entry", "purchase entry", "bank charges", "duplicate", "alter", "cancel", "delete", "multi gstin", "ledger pdf", "download pdf", "e-invoice", "eway bill", "msme report", "smart paste", "escape"],
    summaryEn:
      "• **Sales / Export / Purchase / CN / DN:** Open **Create / Edit Voucher**. Domestic & Export popups collect Bill To, Ship To, Dispatch From (auto-filled from active company), Order/PO & Table 6A Export Shipping Bill/LUT details.\n• **Bank Charges with GST & Dual Currency:** Open **Cash, Bank & BRS → Easy Bank Entry**, toggle **GST Split**, pick `Bank Charges`, choose currency (USD/EUR/GBP) & AS-11 rate.\n• **E-Way Bill Without Vehicle No:** Enter **Transporter ID** and leave Vehicle No blank for valid NIC **Part-A Only** draft/JSON.\n• **Alter / Cancel / Delete:** Click any entry in Recent Transactions or Ledger → **Alter Mode** (red highlights mark exact failing fields + auto-expand sections!). Press **Esc** to go back/close.\n• **Live Multi-User Sync:** Changes by other users auto-sync silently every **10 seconds** (and on tab focus).\n• **Ask This Chatbot for Instant PDFs:** Type e.g. `\"<Party Name> ka ledger PDF do\"` or `\"TDS report de do\"`!",
    summaryHi:
      "• **सेल्स / परचेज़ / CN / DN:** **Create / Edit Voucher** खोलें। Dispatch From अपने आप कंपनी एड्रेस से भर जाता है।\n• **बैंक चार्जेज़ + GST व ड्यूल करेंसी:** **Cash, Bank & BRS → Easy Bank Entry** में GST स्प्लिट व USD/EUR रेट भरें।\n• **बिना वाहन नंबर E-Way Bill:** सिर्फ **Transporter ID** डालकर **Part-A Only** JSON/ड्राफ्ट बनाएं।\n• **Alter / Cancel / Delete:** किसी भी एंट्री पर क्लिक करें; गलती होने पर वही फ़ील्ड लाल हाईलाइट होगा और **Esc** से बंद कर सकते हैं।\n• **इस चैटबॉट से PDF डाउनलोड:** जैसे लिखें `\"Precise Solutions ka ledger PDF chahiye\"` या `\"TDS report de do\"`।",
    calculationFormula: "Quick Commands:  '<Party> ledger PDF'  |  'TDS report'  |  '194Q on 80 lakh'  |  '194C on 45000'  |  'Dr = Cr check'",
    workedExample: "Type: **`194Q calculation for 85 lakh without pan`** or **`HDFC Bank ledger PDF chahiye`**.",
    keyRulesAndExemptions: [
      "Multiple GSTINs, Trade Names & Addresses for one Party stay grouped under a single **PAN** ledger.",
      "MSME Verification supports authorized `gstinapi.in` lookup (`Verify MSME`) + 1-click Portal shortcut + Smart Paste.",
    ],
    suggestedUrl: "/guide",
    suggestedUrlLabel: "Open Full ERP User Guide",
  },
];

export const ERP_NAV_SUGGESTIONS: ErpNavSuggestion[] = [
  {
    label: "Open TDS Working & FVU Utility",
    actionType: "OPEN_URL",
    targetUrl: "/utilities/tds-working",
    matchRx: /\b(tds|26q|24q|27q|27eq|fvu|rpu|challan\s*281|csi|194[a-z]?|206c|201\(1a\)|234e)\b/i,
  },
  {
    label: "Open Income Tax, 3CD & TDS Tab",
    actionType: "TAB",
    targetTab: "statutory",
    matchRx: /\b(tds|tcs|income\s*tax|3cd|form\s*26|43b|40a\(3\)|269st|269ss|msme|audit|194[a-z]?)\b/i,
  },
  {
    label: "Open GST Compliances & Recon Hub",
    actionType: "TAB",
    targetTab: "gst",
    matchRx: /\b(gst|gstr|impg|boe|e-?way|ewb|e-?invoice|irn|itc|rcm|hsn|2b|2a|3b|16\(2\)|17\(5\)|rule\s*37)\b/i,
  },
  {
    label: "Open Party Ledger & Master Books",
    actionType: "TAB",
    targetTab: "master_ledger",
    matchRx: /\b(ledger|statement|pan\b|party|hisab|pdf|outstanding|receivable|payable)\b/i,
  },
  {
    label: "Open Financials, TB, P&L & Balance Sheet",
    actionType: "TAB",
    targetTab: "financials",
    matchRx: /\b(trial\s*balance|balance\s*sheet|p&l|profit|loss|cash\s*flow|funds\s*flow|ratio|cogs|golden\s*rule)\b/i,
  },
  {
    label: "Open Create / Edit Voucher",
    actionType: "TAB",
    targetTab: "vouchers",
    matchRx: /\b(voucher|invoice|sales|purchase|credit\s*note|debit\s*note|journal|entry|duplicate|alter)\b/i,
  },
  {
    label: "Open Cash, Bank & BRS",
    actionType: "TAB",
    targetTab: "bank",
    matchRx: /\b(bank|brs|payment|receipt|contra|bank\s*charge|utr|cheque|neft|rtgs)\b/i,
  },
  {
    label: "Open BOE JSON Utility",
    actionType: "OPEN_URL",
    targetUrl: "/utilities/boe-json",
    matchRx: /\b(boe\s*json|bill\s*of\s*entry\s*json|customs\s*json)\b/i,
  },
  {
    label: "Open Tally XML Utility",
    actionType: "OPEN_URL",
    targetUrl: "/utilities/tally-xml",
    matchRx: /\b(tally\s*xml|xml\s*export|xml\s*import)\b/i,
  },
  {
    label: "Open Inventory & Stock Master",
    actionType: "TAB",
    targetTab: "inventory",
    matchRx: /\b(stock|inventory|sku|item|godown|hsn|low\s*stock)\b/i,
  },
  {
    label: "Open Payroll & ESI/EPF",
    actionType: "TAB",
    targetTab: "payroll",
    matchRx: /\b(payroll|salary|epf|esi|esic|gratuity|bonus|192\b)\b/i,
  },
  {
    label: "Open Finalization Studio",
    actionType: "OPEN_URL",
    targetUrl: "/finalization",
    matchRx: /\b(finaliz|schedule\s*iii|audit\s*report|annual\s*accounts)\b/i,
  },
  {
    label: "Open Full ERP User Guide",
    actionType: "OPEN_URL",
    targetUrl: "/guide",
    matchRx: /\b(guide|help|tutorial|how\s*to|manual|kaise)\b/i,
  },
];

export function matchAccountingHelpTopics(prompt: string, maxResults = 3): AccountingHelpTopic[] {
  const lower = prompt.toLowerCase();
  const scored: Array<{ topic: AccountingHelpTopic; score: number }> = [];

  for (const topic of ACCOUNTING_HELP_KB) {
    let score = 0;
    for (const alias of topic.codeAliases) {
      const rx = new RegExp(`(^|[^a-z0-9])${alias.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^a-z0-9]|$)`, "i");
      if (rx.test(lower)) score += 10;
    }
    for (const kw of topic.keywords) {
      if (lower.includes(kw.toLowerCase())) score += 3;
    }
    if (lower.includes(topic.code.toLowerCase())) score += 8;
    if (score > 0) scored.push({ topic, score });
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, maxResults)
    .map((s) => s.topic);
}

export function extractExplicitAmountInr(prompt: string): number | null {
  const cleaned = prompt.replace(/,/g, "");
  const m = cleaned.match(
    /(?:₹|rs\.?|inr|\bon\b|\bfor\b|\bamt\b|\bamount\b|\bbill\b|\bpurchase\b|\brent\b|\bof\b|\bpar\b|\bpe\b)\s*(\d+(?:\.\d+)?)\s*(k|thousand|l|lac|lakh|lakhs|cr|crore|crores)?\b/i
  );
  const m2 =
    m ||
    cleaned.match(/\b(\d+(?:\.\d+)?)\s*(l|lac|lakh|lakhs|cr|crore|crores|k|thousand)\b/i);
  if (!m2) return null;
  const val = Number(m2[1]);
  if (!Number.isFinite(val) || val <= 0) return null;
  const unit = (m2[2] || "").toLowerCase();
  if (unit === "k" || unit === "thousand") return Math.round(val * 1000);
  if (unit === "l" || unit === "lac" || unit === "lakh" || unit === "lakhs") return Math.round(val * 100000);
  if (unit === "cr" || unit === "crore" || unit === "crores") return Math.round(val * 10000000);
  return Math.round(val);
}

export function computeLiveTdsCalculation(
  topic: AccountingHelpTopic,
  prompt: string
): MatchedHelpCalculation | null {
  if (!topic.liveTdsCalc) return null;
  const amount = extractExplicitAmountInr(prompt);
  if (!amount || amount <= 0) return null;

  const lower = prompt.toLowerCase();
  const hasPan = !/(without\s*pan|no\s*pan|bina\s*pan|missing\s*pan|pan\s*nahi)/i.test(lower);
  const isCompany = /(company|pvt|ltd|llp|firm|corporate|private\s*limited)/i.test(lower) || !/(individual|huf|proprietor|single\s*person)/i.test(lower);
  const c = topic.liveTdsCalc;
  const baseRate = isCompany ? c.rateOtherPct : c.rateIndPct;
  const appliedRate = hasPan ? baseRate : c.noPanRatePct;
  const fmt = (n: number) => `₹${n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

  if (c.thresholdMode === "EXCESS_ONLY") {
    const taxableBase = Math.max(0, amount - c.thresholdAnnualInr);
    const tds = Number(((taxableBase * appliedRate) / 100).toFixed(2));
    return {
      topicCode: topic.code,
      amountInr: amount,
      hasPan,
      isCompany,
      taxableBaseInr: taxableBase,
      appliedRatePct: appliedRate,
      tdsAmountInr: tds,
      explanationEn:
        taxableBase <= 0
          ? `Live Calc (**${topic.code}** on ${fmt(amount)}): Below annual threshold **${fmt(c.thresholdAnnualInr)}** → **TDS = ₹0.00**.`
          : `Live Calc (**${topic.code}** on ${fmt(amount)}${hasPan ? "" : ", NO PAN"}): Excess over ${fmt(c.thresholdAnnualInr)} = **${fmt(taxableBase)}** × **${appliedRate}%** = **${fmt(tds)}**.`,
      explanationHi:
        taxableBase <= 0
          ? `लाइव गणना (**${topic.code}**, राशि ${fmt(amount)}): सीमा **${fmt(c.thresholdAnnualInr)}** से कम है → **TDS = ₹0.00**।`
          : `लाइव गणना (**${topic.code}**, राशि ${fmt(amount)}${hasPan ? "" : ", बिना PAN"}): ${fmt(c.thresholdAnnualInr)} से अतिरिक्त **${fmt(taxableBase)}** × **${appliedRate}%** = **${fmt(tds)}**।`,
    };
  }

  const exceedsSingle = c.thresholdSingleInr > 0 && amount > c.thresholdSingleInr;
  const exceedsAnnual = c.thresholdAnnualInr > 0 && amount > c.thresholdAnnualInr;
  const triggered = c.thresholdMode === "NONE" || exceedsSingle || exceedsAnnual;
  const tds = triggered ? Number(((amount * appliedRate) / 100).toFixed(2)) : 0;
  return {
    topicCode: topic.code,
    amountInr: amount,
    hasPan,
    isCompany,
    taxableBaseInr: triggered ? amount : 0,
    appliedRatePct: appliedRate,
    tdsAmountInr: tds,
    explanationEn: triggered
      ? `Live Calc (**${topic.code}** on ${fmt(amount)}, ${hasPan ? (isCompany ? "Co/Firm/LLP" : "Ind/HUF") : "NO PAN"}): **${fmt(amount)} × ${appliedRate}% = ${fmt(tds)}**.`
      : `Live Calc (**${topic.code}** on ${fmt(amount)}): Below single threshold (${fmt(c.thresholdSingleInr || c.thresholdAnnualInr)}) — TDS triggers only if FY aggregate exceeds **${fmt(c.thresholdAnnualInr)}** (then **${fmt((amount * appliedRate) / 100)}**).`,
    explanationHi: triggered
      ? `लाइव गणना (**${topic.code}**, राशि ${fmt(amount)}, ${hasPan ? (isCompany ? "कंपनी/फर्म/LLP" : "व्यक्तिगत/HUF") : "बिना PAN"}): **${fmt(amount)} × ${appliedRate}% = ${fmt(tds)}**।`
      : `लाइव गणना (**${topic.code}**, राशि ${fmt(amount)}): सिंगल सीमा (${fmt(c.thresholdSingleInr || c.thresholdAnnualInr)}) से कम — अगर सालाना कुल **${fmt(c.thresholdAnnualInr)}** से ऊपर हो जाए तभी TDS कटेगा।`,
  };
}

export function matchErpNavigationLinks(prompt: string, maxLinks = 4): ErpNavSuggestion[] {
  const out: ErpNavSuggestion[] = [];
  const seen = new Set<string>();
  for (const nav of ERP_NAV_SUGGESTIONS) {
    if (nav.matchRx.test(prompt)) {
      const k = nav.targetUrl || nav.targetTab || nav.label;
      if (!seen.has(k)) {
        seen.add(k);
        out.push(nav);
      }
    }
    if (out.length >= maxLinks) break;
  }
  return out;
}
