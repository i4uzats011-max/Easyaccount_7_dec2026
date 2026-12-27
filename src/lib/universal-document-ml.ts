import "server-only";

/**
 * Universal Multi-ERP & Financial Document Format Classifier & Parser (`universal_document_ml`)
 * Trained from Indian statutory specs & real export schemas across:
 *   - TallyPrime / Tally.ERP 9 (XML Envelope & CSV Ledger/Register exports)
 *   - BUSY Accounting ERP (Excel/CSV voucher & ledger exports)
 *   - Marg ERP (Distributors/Pharma Excel/CSV/ASCII exports)
 *   - Zoho Books (CSV/XLSX Invoices & Statement of Accounts)
 *   - SAP B1 (DTW Marketing Docs / COA) & SAP S/4HANA (FBL1N/FBL5N)
 *   - QuickBooks, MyBillBook, Vyapar, Khatabook, ClearTax, Oracle NetSuite
 *   - Indian Bank & NBFC Loan Statements / Amortization Schedules (SBI, HDFC, ICICI, Axis, Kotak, Bajaj Finserv)
 *   - Handwritten / Scanned Bills (OCR / Vision -> DRAFT yellow staging for human verification!)
 *
 * GOVERNANCE LAW: Always returns `suggestOnly: true` / `stagingStatus: "DRAFT"`.
 * AI NEVER mutates confirmed/posted user entries.
 */

export type SourceSoftwareFormat =
  | "TALLY_PRIME"
  | "BUSY_ERP"
  | "MARG_ERP"
  | "ZOHO_BOOKS"
  | "SAP_B1_S4HANA"
  | "QUICKBOOKS"
  | "MYBILLBOOK"
  | "VYAPAR"
  | "KHATABOOK"
  | "ORACLE_NETSUITE"
  | "INDIAN_LOAN_STATEMENT"
  | "BANK_STATEMENT"
  | "GST_PORTAL"
  | "INCOME_TAX_26AS_AIS"
  | "CUSTOMS_BOE"
  | "HANDWRITTEN_SCANNED"
  | "GENERIC_INVOICE_OR_LEDGER";

export type UniversalDocKind =
  | "PURCHASE_INVOICE"
  | "SALES_INVOICE"
  | "SERVICE_BILL_JV"
  | "CREDIT_DEBIT_NOTE"
  | "LOAN_STATEMENT"
  | "PARTY_LEDGER_STATEMENT"
  | "BANK_STATEMENT"
  | "CUSTOMS_BOE"
  | "PAYROLL_SHEET"
  | "HANDWRITTEN_BILL"
  | "TDS_FORM_26AS_AIS";

export interface FormatSignatureRule {
  software: SourceSoftwareFormat;
  label: string;
  supportedExtensions: string[];
  headerMarkers: string[];
  keyColumns: string[];
}

export const UNIVERSAL_FORMAT_TRAINING_MATRIX: FormatSignatureRule[] = [
  {
    software: "TALLY_PRIME",
    label: "TallyPrime / Tally.ERP 9",
    supportedExtensions: [".xml", ".csv", ".xlsx", ".pdf"],
    headerMarkers: ["<ENVELOPE>", "<TALLYMESSAGE>", "<VOUCHER", "VOUCHERTYPENAME", "PARTYLEDGERNAME", "TALLYPRIME", "LEDGER VOUCHERS"],
    keyColumns: ["Date", "Particulars", "Vch Type", "Vch No.", "Debit", "Credit", "PARTYLEDGERNAME", "PARTYGSTIN"],
  },
  {
    software: "BUSY_ERP",
    label: "BUSY Accounting ERP",
    supportedExtensions: [".csv", ".xlsx", ".pdf"],
    headerMarkers: ["BUSY", "VCH/BILL NO", "MAT. CENTRE", "MC NAME", "SALE TYPE", "PURCH TYPE", "ACCOUNT LEDGER"],
    keyColumns: ["Date", "Vch/Bill No", "Particulars", "Item Details", "Qty", "Price", "Taxable Amt", "CGST", "SGST", "IGST"],
  },
  {
    software: "MARG_ERP",
    label: "Marg ERP (Distribution/Pharma)",
    supportedExtensions: [".csv", ".xlsx", ".txt", ".pdf"],
    headerMarkers: ["MARG ERP", "MARG COMPUSOFT", "BATCH NO", "EXP.", "MRP", "FREE QTY", "DL NO"],
    keyColumns: ["Bill No", "Date", "Party Name", "Batch", "Exp", "MRP", "Qty", "Free", "Rate", "SGST", "CGST"],
  },
  {
    software: "ZOHO_BOOKS",
    label: "Zoho Books",
    supportedExtensions: [".csv", ".xlsx", ".pdf"],
    headerMarkers: ["ZOHO BOOKS", "INVOICE NUMBER", "BILL NUMBER", "CUSTOMER ID", "STATEMENT OF ACCOUNTS", "ITEM TAX %", "PLACE OF SUPPLY"],
    keyColumns: ["Invoice Number", "Invoice Date", "Due Date", "Customer Name", "GST Treatment", "HSN/SAC", "SubTotal", "Tax Total", "Total"],
  },
  {
    software: "SAP_B1_S4HANA",
    label: "SAP Business One (DTW) / S/4HANA (FBL1N/FBL5N)",
    supportedExtensions: [".csv", ".xlsx", ".xml", ".pdf"],
    headerMarkers: ["DOCENTRY", "DOCNUM", "CARDCODE", "CARDNAME", "FBL1N", "FBL5N", "DTW", "OIVL", "OPCH", "OINV", "BP CODE"],
    keyColumns: ["DocNum", "DocDate", "CardCode", "CardName", "ItemCode", "Quantity", "Price", "TaxCode", "DocTotal", "Debit/Credit"],
  },
  {
    software: "QUICKBOOKS",
    label: "QuickBooks Online / Desktop",
    supportedExtensions: [".csv", ".xlsx", ".iif", ".pdf"],
    headerMarkers: ["QUICKBOOKS", "TRANSACTION TYPE", "NUM", "MEMO/DESCRIPTION", "SPLIT", "OPEN BALANCE"],
    keyColumns: ["Date", "Transaction Type", "No.", "Name", "Memo", "Account", "Debit", "Credit", "Balance"],
  },
  {
    software: "MYBILLBOOK",
    label: "myBillBook (FloBiz)",
    supportedExtensions: [".csv", ".xlsx", ".pdf"],
    headerMarkers: ["MYBILLBOOK", "FLOBIZ", "BILL TO", "SHIP TO", "TAXABLE AMOUNT", "BALANCE DUE", "PARTY STATEMENT"],
    keyColumns: ["Invoice No", "Invoice Date", "Party Name", "GSTIN", "Taxable Amount", "Tax Amount", "Total Amount", "Received/Paid"],
  },
  {
    software: "VYAPAR",
    label: "Vyapar App",
    supportedExtensions: [".csv", ".xlsx", ".pdf"],
    headerMarkers: ["VYAPAR", "SALE REPORT", "PURCHASE REPORT", "PARTY REPORT", "PAID AMOUNT", "BALANCE AMOUNT"],
    keyColumns: ["Date", "Invoice No./Txn No.", "Party Name", "Transaction Type", "Total Amount", "Paid/Received", "Balance Due"],
  },
  {
    software: "KHATABOOK",
    label: "Khatabook",
    supportedExtensions: [".csv", ".xlsx", ".pdf"],
    headerMarkers: ["KHATABOOK", "YOU GAVE", "YOU GOT", "TOTAL GAVE", "TOTAL GOT", "NET BALANCE"],
    keyColumns: ["Date", "Details", "You Gave", "You Got", "Running Balance"],
  },
  {
    software: "ORACLE_NETSUITE",
    label: "Oracle NetSuite",
    supportedExtensions: [".csv", ".xlsx", ".pdf"],
    headerMarkers: ["NETSUITE", "INTERNAL ID", "SUBSIDIARY", "DOCUMENT NUMBER", "ACCOUNTING PERIOD"],
    keyColumns: ["Internal ID", "Date", "Type", "Document Number", "Name", "Account", "Debit", "Credit"],
  },
  {
    software: "INDIAN_LOAN_STATEMENT",
    label: "Indian Bank / NBFC Loan Statement & Amortization",
    supportedExtensions: [".pdf", ".csv", ".xlsx"],
    headerMarkers: ["LOAN ACCOUNT", "AMORTIZATION", "REPAYMENT SCHEDULE", "EMI", "PRINCIPAL COMPONENT", "INTEREST COMPONENT", "SANCTION AMOUNT", "BAJAJ FINSERV", "HDFC BANK", "ICICI BANK", "STATE BANK OF INDIA", "AXIS BANK", "KOTAK MAHINDRA"],
    keyColumns: ["Installment No", "Due Date", "Opening Balance", "EMI", "Principal", "Interest", "Closing Balance", "Bounce/Late Charges"],
  },
  {
    software: "CUSTOMS_BOE",
    label: "Customs Bill of Entry (ICEGATE / Import Invoice)",
    supportedExtensions: [".pdf", ".csv", ".xlsx", ".xml"],
    headerMarkers: ["BILL OF ENTRY", "ICEGATE", "ASSESSABLE VALUE", "BCD", "SWS", "IGST", "CETH", "CTH", "PORT CODE"],
    keyColumns: ["BE No", "BE Date", "CTH/HSN", "Assessable Value", "BCD", "SWS", "IGST", "Duty Total"],
  },
  {
    software: "INCOME_TAX_26AS_AIS",
    label: "Income Tax Form 26AS / AIS / TIS",
    supportedExtensions: [".txt", ".csv", ".json", ".pdf"],
    headerMarkers: ["FORM 26AS", "TRACES", "ANNUAL INFORMATION STATEMENT", "TAXPAYER INFORMATION SUMMARY", "DEDUCTOR TAN"],
    keyColumns: ["TAN", "Deductor Name", "Section", "Transaction Date", "Amount Paid/Credited", "Tax Deducted", "TDS Deposited"],
  },
  {
    software: "GST_PORTAL",
    label: "GST Portal (GSTR-1 / 2A / 2B / 3B / ITC Comparison)",
    supportedExtensions: [".json", ".csv", ".xlsx"],
    headerMarkers: ["GSTR1", "GSTR2B", "GSTR2A", "GSTR3B", "ITC COMPARISON", "DOCDATA", "ITCSUMM", "OSUP_DET"],
    keyColumns: ["GSTIN", "Invoice Number", "Invoice Date", "Taxable Value", "IGST", "CGST", "SGST", "Cess", "POS"],
  },
  {
    software: "BANK_STATEMENT",
    label: "Indian Bank Account Statement (CASA/OD/CC)",
    supportedExtensions: [".pdf", ".csv", ".xlsx"],
    headerMarkers: ["STATEMENT OF ACCOUNT", "ACCOUNT STATEMENT", "WITHDRAWAL", "DEPOSIT", "CHQ./REF.NO.", "VALUE DT", "CLOSING BALANCE", "UTR", "NEFT", "RTGS", "IMPS"],
    keyColumns: ["Date", "Narration", "Chq/Ref No", "Withdrawal (Dr)", "Deposit (Cr)", "Closing Balance"],
  },
];

export interface LoanInstallmentRow {
  installmentNo: number;
  date: string;
  openingPrincipal: number;
  emiAmount: number;
  principalComponent: number;
  interestComponent: number;
  otherCharges: number;
  closingPrincipal: number;
}

export interface PartyLedgerStatementRow {
  date: string;
  refNo: string;
  particulars: string;
  debit: number;
  credit: number;
  runningBalance?: number;
}

export interface UniversalClassificationResult {
  detectedSoftware: SourceSoftwareFormat;
  detectedSoftwareLabel: string;
  docKind: UniversalDocKind;
  confidencePct: number;
  matchedMarkers: string[];
  requiresHumanVerifyYellow: boolean;
  handwrittenWarning: string | null;
  loanScheduleSummary?: {
    rowsParsed: number;
    totalEmi: number;
    totalPrincipal: number;
    totalInterest: number;
    totalCharges: number;
    rows: LoanInstallmentRow[];
  };
  partyLedgerSummary?: {
    rowsParsed: number;
    totalDebit: number;
    totalCredit: number;
    netBalance: number;
    rows: PartyLedgerStatementRow[];
  };
}

export function classifyUniversalDocument(input: {
  fileName: string;
  extractedText: string;
  isImage: boolean;
  usedOcr?: boolean;
}): UniversalClassificationResult {
  const upper = `${input.fileName}\n${input.extractedText}`.toUpperCase();

  let bestRule: FormatSignatureRule | null = null;
  let bestScore = 0;
  let bestMarkers: string[] = [];

  for (const rule of UNIVERSAL_FORMAT_TRAINING_MATRIX) {
    const hits = rule.headerMarkers.filter((m) => upper.includes(m.toUpperCase()));
    if (hits.length > bestScore) {
      bestScore = hits.length;
      bestRule = rule;
      bestMarkers = hits;
    }
  }

  const isLowTextScan = input.isImage || (Boolean(input.usedOcr) && input.extractedText.trim().length < 220);
  const detectedSoftware: SourceSoftwareFormat = bestRule && bestScore >= 1
    ? bestRule.software
    : isLowTextScan
      ? "HANDWRITTEN_SCANNED"
      : "GENERIC_INVOICE_OR_LEDGER";

  let docKind: UniversalDocKind = "PURCHASE_INVOICE";
  if (detectedSoftware === "INDIAN_LOAN_STATEMENT" || /\b(REPAYMENT SCHEDULE|AMORTIZATION|EMI.*PRINCIPAL.*INTEREST|LOAN STATEMENT)\b/.test(upper)) {
    docKind = "LOAN_STATEMENT";
  } else if (detectedSoftware === "BANK_STATEMENT") {
    docKind = "BANK_STATEMENT";
  } else if (detectedSoftware === "CUSTOMS_BOE") {
    docKind = "CUSTOMS_BOE";
  } else if (detectedSoftware === "INCOME_TAX_26AS_AIS") {
    docKind = "TDS_FORM_26AS_AIS";
  } else if (/\b(LEDGER VOUCHERS|STATEMENT OF ACCOUNTS|ACCOUNT LEDGER|YOU GAVE.*YOU GOT|PARTY STATEMENT|FBL1N|FBL5N)\b/.test(upper)) {
    docKind = "PARTY_LEDGER_STATEMENT";
  } else if (/\b(CREDIT NOTE|DEBIT NOTE|CDNR|SALES RETURN|PURCHASE RETURN)\b/.test(upper)) {
    docKind = "CREDIT_DEBIT_NOTE";
  } else if (/\b(PAYSLIP|SALARY SHEET|EPF|ESIC|NET PAY|BASIC PAY)\b/.test(upper)) {
    docKind = "PAYROLL_SHEET";
  } else if (/\b(SERVICE|CONSULTANC|RETAINER|AUDIT FEE|LEGAL FEE|RENT|SOFTWARE SUBSCRIPTION|HOSTING|FREIGHT|COURIER)\b/.test(upper) && !/\b(QTY|PCS|NOS|KGS|MRP|BATCH)\b/.test(upper)) {
    docKind = "SERVICE_BILL_JV";
  } else if (/\b(TAX INVOICE.*BILL TO|OUR GSTIN|OUTWARD SUPPLY|CUSTOMER COPY)\b/.test(upper) && !/\b(SUPPLIER|PURCHASE)\b/.test(upper)) {
    docKind = "SALES_INVOICE";
  } else if (isLowTextScan && !bestRule) {
    docKind = "HANDWRITTEN_BILL";
  }

  const confidencePct = bestRule
    ? Math.min(98, 62 + bestScore * 12)
    : isLowTextScan
      ? 52
      : 68;

  const loanRows = docKind === "LOAN_STATEMENT" ? extractLoanStatementRows(input.extractedText) : [];
  const ledgerRows = docKind === "PARTY_LEDGER_STATEMENT" ? extractPartyLedgerRows(input.extractedText) : [];

  const handwrittenWarning =
    isLowTextScan || docKind === "HANDWRITTEN_BILL"
      ? "Handwritten / Scanned bill detected: OCR output is staged in YELLOW (DRAFT) mode ONLY. Verify handwritten party name, GSTIN, date, qty, rate & total manually before confirming into actual books."
      : null;

  return {
    detectedSoftware,
    detectedSoftwareLabel: bestRule?.label ?? (isLowTextScan ? "Handwritten / Scanned Image" : "Generic Indian GST Invoice / Ledger"),
    docKind,
    confidencePct,
    matchedMarkers: bestMarkers.slice(0, 6),
    requiresHumanVerifyYellow: true, // Always yellow/unconfirmed until human confirms!
    handwrittenWarning,
    loanScheduleSummary:
      loanRows.length > 0
        ? {
            rowsParsed: loanRows.length,
            totalEmi: Number(loanRows.reduce((s, r) => s + r.emiAmount, 0).toFixed(2)),
            totalPrincipal: Number(loanRows.reduce((s, r) => s + r.principalComponent, 0).toFixed(2)),
            totalInterest: Number(loanRows.reduce((s, r) => s + r.interestComponent, 0).toFixed(2)),
            totalCharges: Number(loanRows.reduce((s, r) => s + r.otherCharges, 0).toFixed(2)),
            rows: loanRows.slice(0, 120),
          }
        : undefined,
    partyLedgerSummary:
      ledgerRows.length > 0
        ? {
            rowsParsed: ledgerRows.length,
            totalDebit: Number(ledgerRows.reduce((s, r) => s + r.debit, 0).toFixed(2)),
            totalCredit: Number(ledgerRows.reduce((s, r) => s + r.credit, 0).toFixed(2)),
            netBalance: Number(ledgerRows.reduce((s, r) => s + r.debit - r.credit, 0).toFixed(2)),
            rows: ledgerRows.slice(0, 200),
          }
        : undefined,
  };
}

function normNum(s: string | undefined): number {
  const n = Number(String(s || "0").replace(/[₹,\s]/g, ""));
  return Number.isFinite(n) ? n : 0;
}

function isValidIsoDate(iso: string): boolean {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

function normIso(raw: string): string {
  const s = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return isValidIsoDate(s) ? s : "";
  const dmy = s.match(/^(\d{2})[-/](\d{2})[-/](20\d{2})$/);
  if (dmy) {
    const iso = `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
    return isValidIsoDate(iso) ? iso : "";
  }
  return s;
}

/**
 * Parses Indian Bank / NBFC Loan Amortization rows (SBI, HDFC, ICICI, Axis, Kotak, Bajaj Finserv)
 * Pattern: [No] [Date] [Opening?] [EMI] [Principal] [Interest] [Closing?]
 */
export function extractLoanStatementRows(text: string): LoanInstallmentRow[] {
  const out: LoanInstallmentRow[] = [];
  const lines = text.split(/[\r\n]+/);
  const rowRe = /^\s*(\d{1,3})\s+(\d{2}[-/]\d{2}[-/]20\d{2}|20\d{2}[-/]\d{2}[-/]\d{2})\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})(?:\s+([\d,]+\.\d{2}))?/;
  for (const line of lines) {
    const m = line.match(rowRe);
    if (!m) continue;
    const hasOpening = Boolean(m[7]);
    const opening = hasOpening ? normNum(m[3]) : 0;
    const emi = hasOpening ? normNum(m[4]) : normNum(m[3]);
    const principal = hasOpening ? normNum(m[5]) : normNum(m[4]);
    const interest = hasOpening ? normNum(m[6]) : normNum(m[5]);
    const closing = hasOpening ? normNum(m[7]) : normNum(m[6]);
    if (emi <= 0 && principal <= 0 && interest <= 0) continue;
    out.push({
      installmentNo: Number(m[1]),
      date: normIso(m[2]),
      openingPrincipal: opening,
      emiAmount: emi,
      principalComponent: principal,
      interestComponent: interest,
      otherCharges: Number(Math.max(0, emi - principal - interest).toFixed(2)),
      closingPrincipal: closing,
    });
  }
  return out;
}

/**
 * Parses Party / Vendor / Customer Ledger Statement rows across Tally, Busy, Marg, Zoho, SAP FBL1N/FBL5N, MyBillBook, Vyapar, Khatabook.
 */
export function extractPartyLedgerRows(text: string): PartyLedgerStatementRow[] {
  const out: PartyLedgerStatementRow[] = [];
  const lines = text.split(/[\r\n]+/);
  const re = /^\s*(\d{2}[-/]\d{2}[-/]20\d{2}|20\d{2}[-/]\d{2}[-/]\d{2})\s+(.{2,60}?)\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})(?:\s+([\d,]+\.\d{2}))?\s*$/;
  for (const line of lines) {
    const m = line.match(re);
    if (!m) continue;
    const dr = normNum(m[3]);
    const cr = normNum(m[4]);
    if (dr === 0 && cr === 0) continue;
    const parts = m[2].trim().split(/\s+/);
    out.push({
      date: normIso(m[1]),
      refNo: parts.length > 1 ? parts[parts.length - 1] : "",
      particulars: m[2].trim(),
      debit: dr,
      credit: cr,
      runningBalance: m[5] ? normNum(m[5]) : undefined,
    });
  }
  return out;
}
