import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { inflateRawSync, inflateSync } from "node:zlib";
import {
  extractImageWordsViaTesseractTsv,
  extractPdfWordsViaPoppler,
  extractRichRefAndParty,
  extractScannedPdfWordsViaTesseractTsv,
  parseWordBoxesToBankStatement,
  type BankReconciliationCheck,
} from "@/lib/bank-pdf-bbox-parser";
import { extractPdfTextAndOcr } from "@/lib/pdf-ocr-extractor";
import { readXlsxWorkbookFromBuffer } from "@/lib/xlsx-reader";

const execFileAsync = promisify(execFile);

export type BankStatementFormat = "PDF" | "CSV_EXCEL" | "IMAGE" | "MT940" | "XML" | "JSON" | "TEXT";

export type BankPaymentMode =
  | "NEFT"
  | "RTGS"
  | "IMPS"
  | "UPI"
  | "Cheque/DD"
  | "Cash"
  | "ACH/NACH"
  | "Bank Transfer";

export interface ParsedBankTxn {
  txnDate: string;
  valueDate?: string;
  refNo: string;
  description: string;
  suggestedParty: string;
  debit: number;
  credit: number;
  paymentMode?: BankPaymentMode;
  detectedBank: string;
}

export interface ParsedBankStatementResult {
  bankName: string;
  format: BankStatementFormat;
  transactions: ParsedBankTxn[];
  detectedCompanyName: string;
  detectedGstin: string;
  detectedPan: string;
  detectedAccountNo: string;
  detectedIfsc: string;
  periodFrom: string;
  periodTo: string;
  openingBalance: number | null;
  closingBalance: number | null;
  usedOcr: boolean;
  warning?: string;
  rawHeaderSample: string;
  extractionMethod?: string;
  pagesScanned?: number;
  reconciliation?: BankReconciliationCheck;
  diagnostics?: string;
}

export interface KnownEntityHint {
  id: string;
  name: string;
  gstin?: string | null;
  pan?: string | null;
}

const MONTH_MAP: Record<string, string> = {
  jan: "01",
  january: "01",
  feb: "02",
  february: "02",
  mar: "03",
  march: "03",
  apr: "04",
  april: "04",
  may: "05",
  jun: "06",
  june: "06",
  jul: "07",
  july: "07",
  aug: "08",
  august: "08",
  sep: "09",
  sept: "09",
  september: "09",
  oct: "10",
  october: "10",
  nov: "11",
  november: "11",
  dec: "12",
  december: "12",
};

const MAX_PARSED_TXNS = 2000;

function formatValidUtcIso(y: number, m: number, d: number): string {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return "";
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return "";
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

export function normalizeIndianBankDate(raw: string | number): string {
  if (typeof raw === "number" && raw > 30000 && raw < 80000) {
    const ms = Date.UTC(1899, 11, 30) + Math.round(raw) * 86400 * 1000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const n = Math.floor(Number(s));
    if (n > 35000 && n < 70000) {
      const ms = Date.UTC(1899, 11, 30) + n * 86400 * 1000;
      return new Date(ms).toISOString().slice(0, 10);
    }
  }
  const iso = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (iso) {
    return formatValidUtcIso(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  }
  const dmyNum = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (dmyNum) {
    const yr = Number(dmyNum[3].length === 2 ? `20${dmyNum[3]}` : dmyNum[3]);
    return formatValidUtcIso(yr, Number(dmyNum[2]), Number(dmyNum[1]));
  }
  const dmyText = s.match(/^(\d{1,2})[-/\s.]([A-Za-z]{3,9})[-/\s.,]?(\d{2,4})/);
  if (dmyText) {
    const m = MONTH_MAP[dmyText[2].toLowerCase()];
    if (m) {
      const yr = Number(dmyText[3].length === 2 ? `20${dmyText[3]}` : dmyText[3]);
      return formatValidUtcIso(yr, Number(m), Number(dmyText[1]));
    }
  }
  const mdyText = s.match(/^([A-Za-z]{3,9})[-/\s.](\d{1,2})[-/\s.,]+(\d{2,4})/);
  if (mdyText) {
    const m = MONTH_MAP[mdyText[1].toLowerCase()];
    if (m) {
      const yr = Number(mdyText[3].length === 2 ? `20${mdyText[3]}` : mdyText[3]);
      return formatValidUtcIso(yr, Number(m), Number(mdyText[2]));
    }
  }
  return "";
}

export function detectPaymentMode(narration: string): BankPaymentMode {
  const u = narration.toUpperCase();
  if (/\bUPI\b|\/UPI|@OK|@YBL|@IBL|@AXL|@PAYTM|GPAY|PHONEPE/.test(u)) return "UPI";
  if (/\bNEFT\b/.test(u)) return "NEFT";
  if (/\bRTGS\b/.test(u)) return "RTGS";
  if (/\bIMPS\b/.test(u)) return "IMPS";
  if (/\b(CHQ|CHEQUE|CLG|CTS|DD\b|DEMAND DRAFT)\b/.test(u)) return "Cheque/DD";
  if (/\b(ACH|NACH|ECS|MANDATE)\b/.test(u)) return "ACH/NACH";
  if (/\b(ATM|CASH DEP|CASH WDL|CASH WITHDRAWAL|CDM|SELF CASH|BY CASH|TO CASH)\b/.test(u)) return "Cash";
  return "Bank Transfer";
}

function cleanSuggestedPartyName(raw: string): string {
  if (!raw) return "";
  let s = raw
    .replace(/\[(?:Ref|Party|Bank):[^\]]+\]/gi, " ")
    .replace(/\b(?:CR|DR|INR|RS\.?|TRANSFER|TRF|TXN|REF|UTR|RRN|IMPS|NEFT|RTGS|UPI|IFT|CMS|INB|MOB|POS|ATM|CLG|BY|TO|FROM|THE|PAYMENT|RECEIPT|PAID|RECD|DEPOSIT|WITHDRAWAL)\b/gi, " ")
    .replace(/\b[A-Z]{4}0[A-Z0-9]{6}\b/g, " ") // IFSC
    .replace(/\b[A-Z]{4}\d{8,18}\b/g, " ") // UTR
    .replace(/\b\d{6,}\b/g, " ") // long account/txn numbers
    .replace(/[@][\w.-]+/g, " ") // UPI handles
    .replace(/[\/|\\_*#]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[-.,:;()]+|[-.,:;()]+$/g, "")
    .trim();
  // Strip dangling short trailing codes like "SBIN" / "HDFC" / "N"
  s = s.replace(/\s+(?:SBIN|HDFC|ICIC|UTIB|KKBK|BARB|CNRB|PUNB|UBIN|YESB|IDFB|FDRL|N|P|C|O)$/i, "").trim();
  if (s.length < 2 || /^\d+$/.test(s)) return "";
  return s.slice(0, 80);
}

export function extractBankRefAndParty(
  narration: string,
  explicitRef = ""
): { refNo: string; suggestedParty: string; paymentMode: BankPaymentMode } {
  // First apply rich Indian bank pattern extractor (ICICI GIB/ICEGATE/GST, Bill ID, INF/INFT, MMT/IMPS, RTGS-dash, RTGS-slash)
  const rich = extractRichRefAndParty(narration, explicitRef);
  if (rich.suggestedParty && rich.suggestedParty.length >= 2) {
    return rich;
  }
  const txt = `${explicitRef} ${narration}`.replace(/\s+/g, " ").trim();
  let refNo = rich.refNo || explicitRef.trim();
  if (/^0+$|^[-–—.]+$/.test(refNo)) refNo = "";

  if (!refNo) {
    const refPatterns = [
      /\b(?:UTR|RRN|CHQ|CHEQUE|REF|TXN)[:\s#/-]*([A-Z0-9]{6,22})\b/i,
      /\b((?:NEFT|RTGS|IMPS|IFT|ACH|NACH)[-/][A-Z0-9]{6,22})\b/i,
      /\bUPI\/(?:CR|DR|P2A|P2M)?\/?([0-9]{9,14})\b/i,
      /\b([A-Z]{4}[0-9]{10,16})\b/,
      /\b([0-9]{10,16})\b/,
    ];
    for (const re of refPatterns) {
      const m = txt.match(re);
      if (m?.[1]) {
        refNo = m[1].toUpperCase();
        break;
      }
    }
  }

  let candidate = "";
  const upiSlash = txt.match(/UPI[-/](?:CR|DR|P2A|P2M)?[-/]?[0-9]{6,}[-/]([A-Za-z][A-Za-z0-9 &._'-]{2,45})/i);
  const upiHandle = txt.match(/UPI[-/]([A-Za-z][A-Za-z0-9 &._'-]{2,40})[-/]/i);
  const neftSlash = txt.match(/(?:NEFT|RTGS|IMPS)[-/](?:CR|DR|IN|OUT)?[-/]?[A-Z0-9]{4,}[-/]([A-Za-z][A-Za-z0-9 &._'-]{2,50})/i);
  const neftSpace = txt.match(/(?:NEFT|RTGS|IMPS)\s+(?:CR|DR|IN|OUT)?\s*[A-Z0-9]{6,}\s+([A-Za-z][A-Za-z0-9 &._'-]{2,45})/i);
  const achMatch = txt.match(/(?:ACH|NACH|ECS)[-/ ](?:CR|DR|D|C)?[-/ ]?([A-Za-z][A-Za-z0-9 &._'-]{2,45})/i);
  const toByMatch = txt.match(/\b(?:TO TRANSFER|BY TRANSFER|TO CLG|BY CLG|TO|BY|PAID TO|RECD FROM|FROM)\s+[-/:]*\s*([A-Za-z][A-Za-z0-9 &._'-]{2,45})/i);

  if (upiSlash?.[1]) candidate = upiSlash[1];
  else if (neftSlash?.[1]) candidate = neftSlash[1];
  else if (neftSpace?.[1]) candidate = neftSpace[1];
  else if (achMatch?.[1]) candidate = achMatch[1];
  else if (toByMatch?.[1]) candidate = toByMatch[1];
  else if (upiHandle?.[1] && !/^(CR|DR|P2A|P2M|PAY)$/i.test(upiHandle[1])) candidate = upiHandle[1];

  const suggestedParty = cleanSuggestedPartyName(candidate);
  const paymentMode = detectPaymentMode(txt);

  return { refNo, suggestedParty, paymentMode };
}

export interface IndianBankFormatSpec {
  bankName: string;
  ifscPrefixes: string[];
  dateHeaders: string[];
  descHeaders: string[];
  refHeaders: string[];
  debitHeaders: string[];
  creditHeaders: string[];
  singleAmountHeaders?: string[];
  drCrHeaders?: string[];
  balanceHeaders: string[];
  notes: string;
}

/**
 * Researched native Excel/CSV/PDF header specifications across 19 major Indian banks
 * (public, private & small finance banks, plus merged legacy formats like OBC/Andhra/Corp/Syndicate/Allahabad).
 */
export const INDIAN_BANK_FORMAT_REGISTRY: IndianBankFormatSpec[] = [
  { bankName: "HDFC Bank", ifscPrefixes: ["HDFC0"], dateHeaders: ["Date", "Value Dt"], descHeaders: ["Narration"], refHeaders: ["Chq./Ref.No."], debitHeaders: ["Withdrawal Amt."], creditHeaders: ["Deposit Amt."], balanceHeaders: ["Closing Balance"], notes: "DD/MM/YY or DD/MM/YYYY; header often at row 21." },
  { bankName: "ICICI Bank", ifscPrefixes: ["ICIC0"], dateHeaders: ["Transaction Date", "Value Date"], descHeaders: ["Transaction Remarks", "Particulars"], refHeaders: ["Cheque Number", "Ref No"], debitHeaders: ["Withdrawal (Dr)", "Withdrawal Amt (INR)"], creditHeaders: ["Deposit (Cr)", "Deposit Amt (INR)"], balanceHeaders: ["Balance", "Balance (INR)"], notes: "Some e-statements list Deposit before Withdrawal; S No. column first." },
  { bankName: "Axis Bank", ifscPrefixes: ["UTIB0"], dateHeaders: ["Tran Date", "Txn Date", "Value Date"], descHeaders: ["Particulars"], refHeaders: ["Chq No", "Chq No / Ref No"], debitHeaders: ["Debit"], creditHeaders: ["Credit"], singleAmountHeaders: ["Amount"], drCrHeaders: ["Dr/Cr", "DR|CR"], balanceHeaders: ["Balance"], notes: "DD-MM-YYYY; includes Init. Br column; supports dual or Amount+Dr/Cr." },
  { bankName: "Kotak Mahindra Bank", ifscPrefixes: ["KKBK0"], dateHeaders: ["Transaction Date", "Value Date"], descHeaders: ["Description", "Narration"], refHeaders: ["Chq/Ref Number", "Chq / Ref No."], debitHeaders: ["Amount (Withdrawal)", "Debit"], creditHeaders: ["Amount (Deposit)", "Credit"], singleAmountHeaders: ["Amount"], drCrHeaders: ["Dr / Cr", "Dr/Cr"], balanceHeaders: ["Closing Balance", "Balance"], notes: "Supports both Amount (Withdrawal)/(Deposit) and Amount + Dr/Cr layouts." },
  { bankName: "State Bank of India (SBI)", ifscPrefixes: ["SBIN0"], dateHeaders: ["Txn Date", "Value Date"], descHeaders: ["Description"], refHeaders: ["Ref No./Cheque No."], debitHeaders: ["Debit"], creditHeaders: ["Credit"], balanceHeaders: ["Balance"], notes: "DD Mon YYYY (e.g. 01 Mar 2026) or DD/MM/YYYY; tab-delimited .xls/.tsv exports." },
  { bankName: "Punjab National Bank (PNB)", ifscPrefixes: ["PUNB0"], dateHeaders: ["Txn Date", "Transaction Date", "Value Date"], descHeaders: ["Description", "Narration"], refHeaders: ["Instrument / Cheque No.", "Cheque No."], debitHeaders: ["Withdrawal (Debit)", "Withdrawal"], creditHeaders: ["Deposit (Credit)", "Deposit"], singleAmountHeaders: ["Amount"], drCrHeaders: ["DR/CR"], balanceHeaders: ["Balance"], notes: "Includes OBC/United legacy single Amount + DR/CR indicator format." },
  { bankName: "Bank of Baroda (BOB)", ifscPrefixes: ["BARB0"], dateHeaders: ["TRAN DATE", "Transaction Date", "VALUE DATE"], descHeaders: ["NARRATION", "Particulars"], refHeaders: ["CHQ.NO.", "Cheque / Ref Number"], debitHeaders: ["WITHDRAWAL(DR)", "Withdrawal (Debit)"], creditHeaders: ["DEPOSIT(CR)", "Deposit (Credit)"], balanceHeaders: ["BALANCE(INR)", "Balance"], notes: "OpTransactionHistoryUX5: merged columns, header row 13, attached Cr/Dr, newest-first descending, .xls/.xlsx/XML2003." },
  { bankName: "Canara Bank", ifscPrefixes: ["CNRB0"], dateHeaders: ["Txn Date", "Value Date"], descHeaders: ["Description", "Narration"], refHeaders: ["Cheque No."], debitHeaders: ["Debit"], creditHeaders: ["Credit"], balanceHeaders: ["Balance"], notes: "Often includes Branch Code column; Syndicate Bank legacy compatible." },
  { bankName: "Union Bank of India", ifscPrefixes: ["UBIN0"], dateHeaders: ["Date", "Tran Date"], descHeaders: ["Remarks", "Description", "Particulars"], refHeaders: ["Transaction ID", "Tran Id"], debitHeaders: ["Debit Amount", "Debit"], creditHeaders: ["Credit Amount", "Credit"], singleAmountHeaders: ["Amount"], drCrHeaders: ["Dr/Cr", "Indicator"], balanceHeaders: ["Balance"], notes: "Supports Andhra/Corp legacy layouts & Transaction ID ref extraction." },
  { bankName: "IndusInd Bank", ifscPrefixes: ["INDB0"], dateHeaders: ["Date", "Txn Date"], descHeaders: ["Particulars", "Narration"], refHeaders: ["Chq. / Ref. No."], debitHeaders: ["Withdrawal"], creditHeaders: ["Deposit"], balanceHeaders: ["Balance"], notes: "Multi-line wrapped narrations across continuation rows stitched automatically." },
  { bankName: "Yes Bank", ifscPrefixes: ["YESB0"], dateHeaders: ["Transaction Date", "Value Date"], descHeaders: ["Narration", "Description"], refHeaders: ["Cheque / Ref Number"], debitHeaders: ["Debit"], creditHeaders: ["Credit"], balanceHeaders: ["Balance"], notes: "YES Online CSV/XLS exports." },
  { bankName: "IDFC First Bank", ifscPrefixes: ["IDFB0"], dateHeaders: ["Transaction Date", "Value Date"], descHeaders: ["Particulars", "Narration"], refHeaders: ["Cheque No. / Ref No."], debitHeaders: ["Debit"], creditHeaders: ["Credit"], balanceHeaders: ["Balance"], notes: "Clean split Transaction Date / Value Date / Debit / Credit columns." },
  { bankName: "Federal Bank", ifscPrefixes: ["FDRL0"], dateHeaders: ["Date", "Txn Date"], descHeaders: ["Narration", "Particulars"], refHeaders: ["Reference No."], debitHeaders: ["Debit (Payment)", "Debit"], creditHeaders: ["Credit (Receipt)", "Credit"], balanceHeaders: ["Balance"], notes: "FedNet / FedMobile exports." },
  { bankName: "Bank of India (BOI)", ifscPrefixes: ["BKID0"], dateHeaders: ["Posting Date", "Date"], descHeaders: ["Particulars"], refHeaders: ["Chq/Ref Number"], debitHeaders: ["Debit"], creditHeaders: ["Credit"], balanceHeaders: ["Balance"], notes: "StarToken / NetBanking PDF/CSV/XLS exports." },
  { bankName: "Indian Bank", ifscPrefixes: ["IDIB0", "ALLA0"], dateHeaders: ["Txn Date", "Value Date"], descHeaders: ["Description", "Particulars"], refHeaders: ["Ref/Cheque No."], debitHeaders: ["Debit"], creditHeaders: ["Credit"], balanceHeaders: ["Balance"], notes: "IndSMART / Allahabad Bank legacy compatible." },
  { bankName: "RBL Bank", ifscPrefixes: ["RATN0"], dateHeaders: ["Transaction Date", "Value Date"], descHeaders: ["Narration"], refHeaders: ["Cheque/Ref Number"], debitHeaders: ["Withdrawal (Dr)"], creditHeaders: ["Deposit (Cr)"], balanceHeaders: ["Closing Balance", "Balance"], notes: "RBL MyBank Excel/CSV exports." },
  { bankName: "IDBI Bank", ifscPrefixes: ["IBKL0"], dateHeaders: ["Posting Date", "Txn Date"], descHeaders: ["Transaction Particulars", "Particulars"], refHeaders: ["Document/Ref No.", "Doc No"], debitHeaders: ["Debit"], creditHeaders: ["Credit"], balanceHeaders: ["Balance"], notes: "IDBI NetBanking Excel/Text/PDF exports." },
  { bankName: "AU Small Finance Bank", ifscPrefixes: ["AUBL0"], dateHeaders: ["Date", "Txn Date"], descHeaders: ["Description"], refHeaders: ["Reference Number"], debitHeaders: ["Withdrawals", "Debit"], creditHeaders: ["Deposits", "Credit"], balanceHeaders: ["Balance"], notes: "AU 0101 XLS/CSV exports." },
  { bankName: "Bandhan Bank", ifscPrefixes: ["BDBL0"], dateHeaders: ["Transaction Date", "Date"], descHeaders: ["Description", "Narration"], refHeaders: ["Ref No."], debitHeaders: ["Debit", "Withdrawal"], creditHeaders: ["Credit", "Deposit"], balanceHeaders: ["Balance"], notes: "Standard Indian dual-column layout." },
];

const RBI_BANK_PATTERNS: Array<[string, RegExp]> = [
  ["State Bank of India (SBI)", /\bSTATE BANK OF INDIA\b|\bSBIN0|\bSBI\b/],
  ["Punjab National Bank (PNB)", /\bPUNJAB NATIONAL BANK\b|\bPUNJAB NATIONAL\b|\bPUNB0|\bPNB\b/],
  ["Bank of Baroda (BOB)", /\bBANK OF BARODA\b|\bBARB0|\bBOB\b/],
  ["Canara Bank", /\bCANARA BANK\b|\bCNRB0/],
  ["Union Bank of India", /\bUNION BANK OF INDIA\b|\bUNION BANK\b|\bUBIN0/],
  ["Central Bank of India", /\bCENTRAL BANK OF INDIA\b|\bCBIN0/],
  ["Bank of India (BOI)", /\bBANK OF INDIA\b|\bBKID0/],
  ["Indian Bank", /\bINDIAN BANK\b|\bIDIB0|\bALLA0/],
  ["Indian Overseas Bank (IOB)", /\bINDIAN OVERSEAS BANK\b|\bIOBA0|\bIOB\b/],
  ["UCO Bank", /\bUCO BANK\b|\bUCBA0/],
  ["Bank of Maharashtra", /\bBANK OF MAHARASHTRA\b|\bMAHB0/],
  ["Punjab & Sind Bank", /\bPUNJAB\s*(?:&|AND)\s*SIND BANK\b|\bPSIB0/],
  ["HDFC Bank", /\bHDFC BANK\b|\bHDFC\b|HDFC0/],
  ["ICICI Bank", /\bICICI BANK\b|\bICIC0/],
  ["Axis Bank", /\bAXIS BANK\b|\bUTIB0/],
  ["Kotak Mahindra Bank", /\bKOTAK MAHINDRA\b|\bKOTAK\b|\bKKBK0/],
  ["IndusInd Bank", /\bINDUSIND BANK\b|\bINDUSIND\b|\bINDB0/],
  ["Yes Bank", /\bYES BANK\b|\bYESB0/],
  ["IDFC First Bank", /\bIDFC FIRST\b|\bIDFC\b|\bIDFB0/],
  ["Federal Bank", /\bFEDERAL BANK\b|\bFDRL0/],
  ["South Indian Bank", /\bSOUTH INDIAN BANK\b|\bSIBL0/],
  ["Karnataka Bank", /\bKARNATAKA BANK\b|\bKARB0/],
  ["Karur Vysya Bank", /\bKARUR VYSYA\b|\bKVBL0/],
  ["City Union Bank", /\bCITY UNION BANK\b|\bCIUB0/],
  ["Tamilnad Mercantile Bank", /\bTAMILNAD MERCANTILE\b|\bTMBL0/],
  ["RBL Bank", /\bRBL BANK\b|\bRATNAKAR BANK\b|\bRATN0/],
  ["Bandhan Bank", /\bBANDHAN BANK\b|\bBDBL0/],
  ["DCB Bank", /\bDCB BANK\b|\bDCBL0/],
  ["Dhanlaxmi Bank", /\bDHANLAXMI BANK\b|\bDLXB0/],
  ["CSB Bank", /\bCSB BANK\b|\bCATHOLIC SYRIAN\b|\bCSBK0/],
  ["Jammu & Kashmir Bank", /\bJAMMU\s*(?:&|AND)\s*KASHMIR BANK\b|\bJ&K BANK\b|\bJAKA0/],
  ["IDBI Bank", /\bIDBI BANK\b|\bIBKL0/],
  ["AU Small Finance Bank", /\bAU SMALL FINANCE\b|\bAUBL0/],
  ["Equitas Small Finance Bank", /\bEQUITAS SMALL FINANCE\b|\bESFB0/],
  ["Ujjivan Small Finance Bank", /\bUJJIVAN SMALL FINANCE\b|\bUJVN0/],
  ["Jana Small Finance Bank", /\bJANA SMALL FINANCE\b|\bJSFB0/],
  ["Utkarsh Small Finance Bank", /\bUTKARSH SMALL FINANCE\b|\bUTKS0/],
  ["Suryoday Small Finance Bank", /\bSURYODAY SMALL FINANCE\b|\bSURY0/],
  ["ESAF Small Finance Bank", /\bESAF SMALL FINANCE\b|\bESMF0/],
  ["Airtel Payments Bank", /\bAIRTEL PAYMENTS BANK\b|\bAIRP0/],
  ["India Post Payments Bank", /\bINDIA POST PAYMENTS BANK\b|\bIPOS0/],
  ["Saraswat Co-op Bank", /\bSARASWAT\b|\bSRCB0/],
  ["Cosmos Co-op Bank", /\bCOSMOS\b|\bCOSB0/],
  ["DBS Bank India", /\bDBS BANK\b|\bDBSS0/],
  ["HSBC India", /\bHSBC\b|\bHSBC0/],
  ["Standard Chartered Bank", /\bSTANDARD CHARTERED\b|\bSCBL0/],
  ["Citibank India", /\bCITIBANK\b|\bCITI0/],
];

export function detectIndianBankName(text: string, hint = ""): string {
  const hay = `${text.slice(0, 5000)}\n${hint}`.toUpperCase();
  // Priority 1: explicit own-account IFSC label in header (avoids matching counterparty SBIN0/HDFC0 inside NEFT narrations!)
  const ownIfsc =
    hay.match(/\b(?:IFSC|IFS|RTGS\/NEFT\s*IFSC)(?:\s*CODE)?[\s:|\-]+([A-Z]{4}0[A-Z0-9]{6})\b/)?.[1] ??
    hay.slice(0, 600).match(/\b([A-Z]{4}0[A-Z0-9]{6})\b/)?.[1] ??
    "";
  if (ownIfsc) {
    const prefix5 = ownIfsc.slice(0, 5);
    const hit = INDIAN_BANK_FORMAT_REGISTRY.find((b) => b.ifscPrefixes.includes(prefix5));
    if (hit) return hit.bankName;
  }
  // Priority 2: explicit bank name in top 800 chars (before transaction rows) or hint
  const topHeader = `${text.slice(0, 800)}\n${hint}`.toUpperCase();
  for (const [name, re] of RBI_BANK_PATTERNS) {
    if (re.test(topHeader)) return name;
  }
  for (const [name, re] of RBI_BANK_PATTERNS) {
    if (re.test(hay)) return name;
  }
  return hint.trim() || "Universal Indian Bank";
}

function cleanHeaderValue(raw: string): string {
  return raw
    .replace(/^[\s:|\-–—]+/, "")
    .replace(/\s{2,}.*$/, "")
    .replace(/\s*[|]\s*.*$/, "")
    .replace(/\b(?:ACCOUNT\s*NO|A\/C\s*NO|CUST\s*ID|CUSTOMER\s*ID|STATEMENT|IFSC|BRANCH|ADDRESS|DATE|CURRENCY|NOMINATION|CKYC|MICR|EMAIL|PHONE|MOBILE|PAN|GSTIN)\b.*$/i, "")
    .trim()
    .slice(0, 120);
}

/**
 * Extracts Company / Account Holder Name, GSTIN, PAN, Account Number, IFSC,
 * statement period, and opening/closing balances from the top lines of a bank statement.
 */
export function extractStatementHeaderMetadata(
  headerText: string,
  knownEntities: KnownEntityHint[] = []
): {
  detectedCompanyName: string;
  detectedGstin: string;
  detectedPan: string;
  detectedAccountNo: string;
  detectedIfsc: string;
  periodFrom: string;
  periodTo: string;
  openingBalance: number | null;
  closingBalance: number | null;
} {
  const top = headerText.slice(0, 8000);
  const lines = top
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);

  // GSTIN & PAN
  const gstinMatch = top.match(/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/);
  const detectedGstin = gstinMatch?.[1] ?? "";
  let detectedPan = detectedGstin ? detectedGstin.slice(2, 12) : "";
  if (!detectedPan) {
    const panMatch = top.match(/\b(?:PAN(?:\s*NO\.?)?|INCOME\s*TAX\s*PAN)\s*[:\-]?\s*([A-Z]{5}[0-9]{4}[A-Z])\b/i);
    if (panMatch?.[1]) detectedPan = panMatch[1].toUpperCase();
  }

  // IFSC
  const ifscMatch =
    top.match(/\b(?:IFSC|IFS|RTGS\/NEFT\s*IFSC)(?:\s*CODE)?\s*[:\-]?\s*([A-Z]{4}0[A-Z0-9]{6})\b/i) ??
    top.match(/\b([A-Z]{4}0[A-Z0-9]{6})\b/);
  const detectedIfsc = ifscMatch?.[1]?.toUpperCase() ?? "";

  // Account number (supports merged-column Excel headers like "Account No: | 898XXXXXXXX541")
  const accMatch = top.match(
    /\b(?:ACCOUNT\s*(?:NO\.?|NUMBER)|A\/C\s*(?:NO\.?|NUMBER)|ACCT\.?\s*(?:NO\.?)?|CURRENT\s*A\/C|SAVINGS\s*A\/C)[\s:|\-]+([A-Z0-9*X\-]{6,22})/i
  );
  const detectedAccountNo = accMatch?.[1]?.replace(/^[-:|]+/, "").trim() ?? "";

  // Statement period
  let periodFrom = "";
  let periodTo = "";
  const rangeMatch = top.match(
    /(?:FROM|PERIOD|BETWEEN|STATEMENT\s*FROM)\s*[:\-]?\s*(\d{1,2}[-/\s.][A-Za-z0-9]{2,9}[-/\s.,]?\d{2,4}|\d{4}[-/]\d{1,2}[-/]\d{1,2})\s*(?:TO|[-–—]|AND)\s*(\d{1,2}[-/\s.][A-Za-z0-9]{2,9}[-/\s.,]?\d{2,4}|\d{4}[-/]\d{1,2}[-/]\d{1,2})/i
  );
  if (rangeMatch) {
    periodFrom = normalizeIndianBankDate(rangeMatch[1]);
    periodTo = normalizeIndianBankDate(rangeMatch[2]);
  }

  // Opening / Closing balances (preserve DR / negative sign for CC/OD accounts)
  const obMatch = top.match(/(?:OPENING\s*BALANCE|BALANCE\s*B\/F|OP\.?\s*BAL)[:\-\s]*(?:(?:Rs\.?|INR|₹)[:\-\s]*)?(-?\s*[0-9,]+\.[0-9]{2}(?:\s*(?:CR|DR|\(CR\)|\(DR\)))?)/i);
  const cbMatch = headerText.match(/(?:CLOSING\s*BALANCE|BALANCE\s*C\/F|CL\.?\s*BAL)[:\-\s]*(?:(?:Rs\.?|INR|₹)[:\-\s]*)?(-?\s*[0-9,]+\.[0-9]{2}(?:\s*(?:CR|DR|\(CR\)|\(DR\)))?)/i);
  const obParsed = obMatch ? parseSignedMoney(obMatch[1]) : { amount: 0, present: false };
  const cbParsed = cbMatch ? parseSignedMoney(cbMatch[1]) : { amount: 0, present: false };
  const openingBalance = obParsed.present ? obParsed.amount : null;
  const closingBalance = cbParsed.present ? cbParsed.amount : null;

  // Company / Account holder name extraction
  let detectedCompanyName = "";

  // Priority 1: explicit labeled field in statement header
  const labelPatterns = [
    /(?:ACCOUNT\s*HOLDER(?:\s*NAME)?|CUSTOMER\s*NAME|ACCOUNT\s*NAME|COMPANY\s*NAME|ENTITY\s*NAME|FIRM\s*NAME|A\/C\s*HOLDER|A\/C\s*NAME|HOLDER\s*NAME|NAME\s*OF\s*ACCOUNT)\s*[:\-|]\s*([^\n\r]+)/i,
    /^\s*(?:NAME|M\/S\.?)\s*[:\-|]\s*([^\n\r]+)/im,
    /^\s*(M\/S\.?\s+[A-Z][A-Za-z0-9 &.,()'-]{3,80})/im,
  ];
  for (const re of labelPatterns) {
    const m = top.match(re);
    if (m?.[1]) {
      const cleaned = cleanHeaderValue(m[1]);
      if (
        cleaned.length >= 3 &&
        !/^(bank|statement|date|page|account|summary|transaction|current|savings|branch|indian|hdfc|icici|sbi|axis|kotak|pnb|bob|canara|union)/i.test(
          cleaned
        )
      ) {
        detectedCompanyName = cleaned;
        break;
      }
    }
  }

  // Priority 2: check if any known tenant entity name or GSTIN appears verbatim inside header lines
  if (!detectedCompanyName && knownEntities.length > 0) {
    const topNorm = top.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ");
    if (detectedGstin) {
      const hit = knownEntities.find(
        (e) => (e.gstin || "").replace(/[^A-Z0-9]/gi, "").toUpperCase() === detectedGstin
      );
      if (hit) detectedCompanyName = hit.name;
    }
    if (!detectedCompanyName) {
      const candidates = [...knownEntities].sort((a, b) => b.name.length - a.name.length);
      for (const e of candidates) {
        const eNorm = e.name.toLowerCase().replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
        if (eNorm.length >= 4 && topNorm.includes(eNorm)) {
          detectedCompanyName = e.name;
          break;
        }
      }
    }
  }

  // Priority 3: scan for corporate suffix line (PVT LTD, LLP, ENTERPRISES, TRADERS, INDUSTRIES, etc.)
  if (!detectedCompanyName) {
    for (const line of lines.slice(0, 30)) {
      if (
        /\b(PVT\.?\s*LTD\.?|PRIVATE\s*LIMITED|LIMITED|LTD\.?|LLP|ENTERPRISES?|TRADERS?|TRADING|INDUSTRIES|EXPORTS?|IMPORTS?|CORPORATION|SERVICES|SOLUTIONS|ASSOCIATES|HOLDINGS?|GROUP)\b/i.test(
          line
        ) &&
        !/\b(BANK|BRANCH|LIMITED LIABILITY(?!\s+PARTNERSHIP)|RBI|NPCI|SEBI|INCOME TAX|GSTN|STATEMENT)\b/i.test(line) &&
        line.length >= 4 &&
        line.length <= 90
      ) {
        const cleaned = cleanHeaderValue(line);
        if (cleaned.length >= 4) {
          detectedCompanyName = cleaned;
          break;
        }
      }
    }
  }

  return {
    detectedCompanyName,
    detectedGstin,
    detectedPan,
    detectedAccountNo,
    detectedIfsc,
    periodFrom,
    periodTo,
    openingBalance,
    closingBalance,
  };
}

function parseCleanMoneyWithSide(val: string | undefined): { amount: number; side: "DR" | "CR" | "" } {
  if (!val) return { amount: 0, side: "" };
  const upper = val.toUpperCase();
  const isNeg = /^\s*[-–(]\s*(?:(?:Rs\.?|INR)\s*)?[₹\s]*\d/i.test(val);
  // Handle attached Cr/Dr suffixes like BOB " 8,09,193.57Cr" where \b fails between digit and letter
  const side: "DR" | "CR" | "" =
    /\bCR\b|\(CR\)|CREDIT|(?:\d|\.)\s*CR\.?\s*$/i.test(upper)
      ? "CR"
      : /\bDR\b|\(DR\)|DEBIT|(?:\d|\.)\s*DR\.?\s*$/i.test(upper) || isNeg
        ? "DR"
        : "";
  const cleaned = val
    .replace(/\((?:CR|DR)\)/gi, "")
    .replace(/\b(?:Rs\.?|INR|CREDIT|DEBIT)\b\.?/gi, "")
    .replace(/(?:^|\b|(?<=\d|\.))(?:\s*)(?:CR|DR)\.?(?=$|\s|\b)/gi, "")
    .replace(/[₹,\s()\-–+]/g, "")
    .trim();
  if (!cleaned || cleaned === "." || !/\d/.test(cleaned)) return { amount: 0, side };
  const n = Math.abs(Number(cleaned));
  return { amount: Number.isFinite(n) && n > 0 ? Number(n.toFixed(2)) : 0, side };
}

function parseCleanMoney(val: string | undefined): number {
  return parseCleanMoneyWithSide(val).amount;
}

function parseSignedMoney(val: string | undefined): { amount: number; present: boolean } {
  if (val === undefined || val === null) return { amount: 0, present: false };
  const raw = String(val).trim();
  if (!raw || /^[-–—.]+$/.test(raw)) return { amount: 0, present: false };
  const { amount, side } = parseCleanMoneyWithSide(raw);
  const hasZeroDigit = /\b0+(?:\.0+)?\b/.test(raw.replace(/,/g, ""));
  if (amount === 0 && !hasZeroDigit) return { amount: 0, present: false };
  return { amount: side === "DR" && amount > 0 ? -amount : amount, present: true };
}

function detectDelimiter(lines: string[]): string {
  const sample = lines.slice(0, 15).join("\n");
  const counts: Array<[string, number]> = [
    [",", (sample.match(/,/g) || []).length],
    ["\t", (sample.match(/\t/g) || []).length],
    ["|", (sample.match(/\|/g) || []).length],
    [";", (sample.match(/;/g) || []).length],
  ];
  counts.sort((a, b) => b[1] - a[1]);
  return counts[0][1] > 2 ? counts[0][0] : ",";
}

function splitDelimitedRecords(text: string, preferredDelim?: string): string[][] {
  const delim = preferredDelim || ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (!inQuotes && (ch === delim || (delim === "," && ch === "\t"))) {
      row.push(cur.trim());
      cur = "";
    } else if (!inQuotes && (ch === "\n" || ch === "\r")) {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cur.trim());
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
      cur = "";
    } else {
      cur += ch;
    }
  }
  row.push(cur.trim());
  if (row.some((c) => c !== "")) rows.push(row);
  return rows;
}

function extractXlsxGridFallback(buffer: Buffer): string[][] {
  const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 128 * 1024 * 1024;
  let totalUncompressed = 0;
  const entries = new Map<string, Buffer>();
  let pos = 0;
  while (pos + 30 < buffer.length) {
    if (buffer.readUInt32LE(pos) !== 0x04034b50) break;
    const method = buffer.readUInt16LE(pos + 8);
    const compSize = buffer.readUInt32LE(pos + 18);
    const nameLen = buffer.readUInt16LE(pos + 26);
    const extraLen = buffer.readUInt16LE(pos + 28);
    const nameStart = pos + 30;
    if (nameStart + nameLen > buffer.length) break;
    const dataStart = nameStart + nameLen + extraLen;
    const name = buffer.toString("utf8", nameStart, nameStart + nameLen);
    if (compSize > 0 && dataStart + compSize <= buffer.length && totalUncompressed < MAX_TOTAL_BYTES) {
      const slice = buffer.subarray(dataStart, dataStart + compSize);
      try {
        const remaining = Math.min(MAX_ENTRY_BYTES, MAX_TOTAL_BYTES - totalUncompressed);
        const inflated = method === 8 ? inflateRawSync(slice, { maxOutputLength: remaining }) : slice;
        if (inflated.length <= remaining) {
          totalUncompressed += inflated.length;
          entries.set(name, inflated);
        }
      } catch {
        // skip unreadable or zip-bomb oversized entry
      }
      pos = dataStart + compSize;
    } else {
      const nextSig = buffer.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]), nameStart + nameLen);
      if (nextSig < 0) break;
      pos = nextSig;
    }
  }

  const sharedStringsXml = entries.get("xl/sharedStrings.xml")?.toString("utf8") || "";
  const sharedStrings: string[] = [];
  if (sharedStringsXml) {
    for (const si of sharedStringsXml.match(/<si>[\s\S]*?<\/si>/g) || []) {
      const texts = Array.from(si.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)).map((m) =>
        m[1]
          .replace(/&amp;/g, "&")
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
          .replace(/&quot;/g, '"')
          .replace(/&apos;|&#39;/g, "'")
          .replace(/&#(\d+);/g, (_, d) => {
            const cp = Number(d);
            return cp >= 32 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
          })
      );
      sharedStrings.push(texts.join(""));
    }
  }

  const sheetKey =
    Array.from(entries.keys()).find((k) => /^xl\/worksheets\/sheet1\.xml$/i.test(k)) ||
    Array.from(entries.keys()).find((k) => /^xl\/worksheets\/sheet.*\.xml$/i.test(k));
  const sheetXml = sheetKey ? entries.get(sheetKey)?.toString("utf8") || "" : "";
  if (!sheetXml) return [];

  const grid: string[][] = [];
  for (const rowXml of sheetXml.match(/<row\b[^>]*>[\s\S]*?<\/row>/g) || []) {
    const rowCells: string[] = [];
    for (const cXml of rowXml.match(/<c\b[^>]*>[\s\S]*?<\/c>/g) || []) {
      const refMatch = cXml.match(/r="([A-Z]+)[0-9]+"/);
      let colIdx = rowCells.length;
      if (refMatch?.[1]) {
        colIdx = 0;
        for (const ch of refMatch[1]) colIdx = colIdx * 26 + (ch.charCodeAt(0) - 64);
        colIdx = Math.max(0, colIdx - 1);
      }
      while (rowCells.length < colIdx) rowCells.push("");
      const isShared = /t="s"/.test(cXml);
      const inlineText = cXml.match(/<is>[\s\S]*?<t[^>]*>([\s\S]*?)<\/t>[\s\S]*?<\/is>/)?.[1];
      const vText = cXml.match(/<v>([\s\S]*?)<\/v>/)?.[1] ?? "";
      let val = inlineText !== undefined ? inlineText : vText;
      if (isShared && vText !== "") val = sharedStrings[Number(vText)] ?? vText;
      rowCells[colIdx] = String(val || "")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;|&#39;/g, "'")
        .trim();
    }
    if (rowCells.some((c) => c !== "")) grid.push(rowCells);
  }
  return grid;
}

function extractPdfTextLines(buffer: Buffer): string[] {
  const latin = buffer.toString("latin1");
  const textChunks: string[] = [];
  const streamRegex = /<<([\s\S]*?)>>\s*stream\r?\n([\s\S]*?)\r?\nendstream/g;
  let match: RegExpExecArray | null;
  while ((match = streamRegex.exec(latin)) !== null) {
    const dict = match[1];
    const bodyLatin = match[2];
    let decoded = bodyLatin;
    if (/\/FlateDecode/.test(dict)) {
      try {
        decoded = inflateSync(Buffer.from(bodyLatin, "latin1"), { maxOutputLength: 32 * 1024 * 1024 }).toString("latin1");
      } catch {
        continue;
      }
    }
    if (/BT[\s\S]*?ET/.test(decoded) || /\([^\)]+\)\s*T[jJ]/i.test(decoded) || /\]\s*TJ/.test(decoded)) {
      const blocks = decoded.split(/\bBT\b[\s\S]{0,40}?|\bET\b/g);
      for (const block of blocks) {
        const linesInBlock = block.split(/\r?\n|\bT\*|\bT[dDm]\b/);
        let rowBuf = "";
        for (const seg of linesInBlock) {
          const literals = Array.from(seg.matchAll(/\(([^()\\]*(?:\\.[^()\\]*)*)\)/g)).map((m) =>
            m[1].replace(/\\([()\\])/g, "$1")
          );
          const lineText = literals.join(" ").replace(/\s+/g, " ").trim();
          if (!lineText) continue;
          if (/^\d{1,2}[-/\s][A-Za-z0-9]{2,4}[-/\s,]\d{2,4}/.test(lineText) && rowBuf) {
            textChunks.push(rowBuf);
            rowBuf = lineText;
          } else {
            rowBuf += (rowBuf ? " | " : "") + lineText;
          }
        }
        if (rowBuf) textChunks.push(rowBuf);
      }
    }
  }
  if (textChunks.length < 3) {
    const rawLines = latin.split(/\r?\n/).filter((l) => /\d{1,2}[-/][A-Za-z0-9]{2,3}[-/]\d{2,4}/.test(l));
    textChunks.push(...rawLines);
  }
  return textChunks.map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
}

function extractHtmlTableGrid(htmlText: string): string[][] {
  const rows: string[][] = [];
  for (const tr of htmlText.match(/<tr[^>]*>[\s\S]*?<\/tr>/gi) || []) {
    const cells = Array.from(tr.matchAll(/<t[dh][^>]*>([\s\S]*?)<\/t[dh]>/gi)).map((m) =>
      m[1]
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .replace(/&amp;/gi, "&")
        .replace(/&lt;/gi, "<")
        .replace(/&gt;/gi, ">")
        .replace(/\s+/g, " ")
        .trim()
    );
    if (cells.some(Boolean)) rows.push(cells);
  }
  return rows;
}

function extractExcel2003XmlGrid(xmlText: string): string[][] {
  const rows: string[][] = [];
  for (const rowXml of xmlText.match(/<(?:ss:)?Row\b[^>]*>[\s\S]*?<\/(?:ss:)?Row>/gi) || []) {
    const rowCells: string[] = [];
    let colCursor = 0;
    for (const cellXml of rowXml.match(/<(?:ss:)?Cell\b[^>]*?(?:\/>|>[\s\S]*?<\/(?:ss:)?Cell>)/gi) || []) {
      const idxM = cellXml.match(/ss:Index="(\d+)"/i);
      if (idxM) colCursor = Math.max(0, Number(idxM[1]) - 1);
      while (rowCells.length < colCursor) rowCells.push("");
      const dataM = cellXml.match(/<(?:ss:)?Data\b[^>]*>([\s\S]*?)<\/(?:ss:)?Data>/i);
      const val = (dataM?.[1] ?? "")
        .replace(/<[^>]+>/g, " ")
        .replace(/&amp;/g, "&")
        .replace(/&lt;/g, "<")
        .replace(/&gt;/g, ">")
        .replace(/&quot;/g, '"')
        .replace(/&apos;|&#39;/g, "'")
        .replace(/\s+/g, " ")
        .trim();
      rowCells[colCursor] = val;
      const mergeAcrossM = cellXml.match(/ss:MergeAcross="(\d+)"/i);
      colCursor += 1 + (mergeAcrossM ? Number(mergeAcrossM[1]) : 0);
    }
    if (rowCells.some(Boolean)) rows.push(rowCells);
  }
  return rows;
}

function isOle2CompoundFile(buffer: Buffer): boolean {
  return (
    buffer.length >= 8 &&
    buffer[0] === 0xd0 &&
    buffer[1] === 0xcf &&
    buffer[2] === 0x11 &&
    buffer[3] === 0xe0 &&
    buffer[4] === 0xa1 &&
    buffer[5] === 0xb1 &&
    buffer[6] === 0x1a &&
    buffer[7] === 0xe1
  );
}

async function readLegacyXlsSheetsViaXlrd(
  buffer: Buffer,
  fileName: string
): Promise<{ sheets: Array<{ name: string; rows: string[][] }>; error?: string }> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "bank-xls-"));
  const safeName = fileName.replace(/[^A-Za-z0-9._-]/g, "_") || "statement.xls";
  const xlsPath = path.join(/*turbopackIgnore: true*/ tmpDir, safeName.endsWith(".xls") ? safeName : `${safeName}.xls`);
  const pyScript = [
    "import json, sys, xlrd",
    "wb = xlrd.open_workbook(sys.argv[1], formatting_info=False)",
    "out = []",
    "for sh in wb.sheets():",
    "    rows = []",
    "    for r in range(sh.nrows):",
    "        vals = []",
    "        for c in range(sh.ncols):",
    "            cell = sh.cell(r, c)",
    "            if cell.ctype == xlrd.XL_CELL_EMPTY or cell.ctype == xlrd.XL_CELL_BLANK:",
    "                vals.append('')",
    "            elif cell.ctype == xlrd.XL_CELL_DATE:",
    "                try:",
    "                    dt = xlrd.xldate_as_tuple(cell.value, wb.datemode)",
    "                    vals.append(f'{dt[0]:04d}-{dt[1]:02d}-{dt[2]:02d}')",
    "                except Exception:",
    "                    vals.append(str(cell.value))",
    "            elif cell.ctype == xlrd.XL_CELL_NUMBER:",
    "                v = float(cell.value)",
    "                vals.append(f'{v:.2f}' if abs(v - round(v)) > 1e-6 else str(int(round(v))))",
    "            elif cell.ctype == xlrd.XL_CELL_BOOLEAN:",
    "                vals.append('TRUE' if cell.value else 'FALSE')",
    "            else:",
    "                vals.append(str(cell.value).strip())",
    "        if any(vals):",
    "            rows.append(vals)",
    "    out.append({'name': sh.name, 'rows': rows})",
    "print(json.dumps(out))",
  ].join("\n");
  try {
    await fs.writeFile(xlsPath, buffer);
    const { stdout } = await execFileAsync("python3", ["-c", pyScript, xlsPath], {
      timeout: 25000,
      maxBuffer: 16 * 1024 * 1024,
    });
    const parsed = JSON.parse(stdout || "[]") as Array<{ name: string; rows: string[][] }>;
    return { sheets: Array.isArray(parsed) ? parsed : [] };
  } catch (err) {
    return {
      sheets: [],
      error: err instanceof Error ? err.message.slice(0, 140) : "Legacy .xls reader failed",
    };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function isSummaryOrTotalRow(text: string): boolean {
  return /\b(opening\s*balance|closing\s*balance|total\s*debit|total\s*credit|statement\s*summary|carried\s*forward|brought\s*forward|grand\s*total|balance\s*b\/f|balance\s*c\/f)\b/i.test(
    text
  );
}

function parseTabularGrid(
  grid: string[][],
  bankName: string
): { txns: ParsedBankTxn[]; headerText: string; reconciliation?: BankReconciliationCheck } {
  const txns: ParsedBankTxn[] = [];
  let dateCol = -1;
  let valueDateCol = -1;
  let descCol = -1;
  let refCol = -1;
  let drCol = -1;
  let crCol = -1;
  let amtCol = -1;
  let typeCol = -1;
  let partyCol = -1;
  let balCol = -1;
  let headerRowIdx = -1;
  let prevBalance: number | null = null;
  let openingBalance: number | null = null;
  let closingBalance: number | null = null;
  let verifiedRows = 0;
  let totalDr = 0;
  let totalCr = 0;

  interface RawGridCandidate {
    txnDate: string;
    valueDate?: string;
    debit: number;
    credit: number;
    rowBalance: number;
    hasRowBalance: boolean;
    rawDesc: string;
    explicitParty: string;
    explicitRef: string;
    rowJoined: string;
  }
  const candidates: RawGridCandidate[] = [];

  for (let rIdx = 0; rIdx < grid.length; rIdx++) {
    const row = grid[rIdx];
    // Normalize embedded newlines/tabs/double-spaces in Excel headers (Kotak/ICICI/Axis/HDFC/IDFC)
    const lower = row.map((c) => (c ?? "").replace(/\s+/g, " ").toLowerCase().trim());

    if (
      dateCol < 0 &&
      lower.some(
        (c) =>
          c.includes("date") ||
          c.includes("txn dt") ||
          c.includes("tran dt") ||
          c.includes("value dt") ||
          c === "dt"
      ) &&
      lower.some(
        (c) =>
          c.includes("narration") ||
          c.includes("particular") ||
          c.includes("perticular") ||
          c.includes("description") ||
          c.includes("remark") ||
          c.includes("detail") ||
          c.includes("memo") ||
          c.includes("party") ||
          c.includes("debit") ||
          c.includes("credit") ||
          c.includes("withdrawal") ||
          c.includes("withdrawl") ||
          c.includes("deposit") ||
          c.includes("money out") ||
          c.includes("money in")
      )
    ) {
      headerRowIdx = rIdx;
      dateCol = lower.findIndex(
        (c) =>
          c.includes("txn date") ||
          c.includes("tran date") ||
          c.includes("transaction date") ||
          c.includes("posting date") ||
          c.includes("post date") ||
          c.includes("booking date") ||
          c.includes("entry date") ||
          c.includes("trn date") ||
          c.includes("trn. date") ||
          c.includes("trans date") ||
          c.includes("trans. date") ||
          c.includes("date of transaction") ||
          c.includes("txn_date") ||
          c === "date" ||
          (c.includes("date") && !c.includes("value date") && !c.includes("val dt")) ||
          c === "dt"
      );
      if (dateCol < 0) {
        dateCol = lower.findIndex((c) => c.includes("date") || c.includes("value dt"));
      }
      valueDateCol = lower.findIndex((c) => c.includes("value date") || c.includes("val dt"));
      descCol = lower.findIndex(
        (c) =>
          c.includes("transaction remark") ||
          c.includes("transaction particular") ||
          c.includes("txn remark") ||
          c.includes("tran particular") ||
          c.includes("narration") ||
          c.includes("particular") ||
          c.includes("perticular") ||
          c.includes("description") ||
          c.includes("remark") ||
          c.includes("detail") ||
          c.includes("memo") ||
          c.includes("history")
      );
      partyCol = lower.findIndex((c) => c.includes("party") || c.includes("beneficiary") || c.includes("payee") || c.includes("counterparty"));
      refCol = lower.findIndex(
        (c) =>
          c.includes("chq") ||
          c.includes("ref") ||
          c.includes("utr") ||
          c.includes("cheque") ||
          c.includes("instrument") ||
          c.includes("rrn") ||
          c.includes("transaction id") ||
          c.includes("tran id") ||
          c.includes("tran. id") ||
          c.includes("txnid") ||
          c.includes("document") ||
          c.includes("doc no") ||
          c.includes("doc. no")
      );
      const isNonAmountSideCol = (c: string) =>
        /\b(card|indicator|flag|mode|code|status)\b/.test(c) ||
        /debit\s*[/\\|\-]\s*credit|credit\s*[/\\|\-]\s*debit|dr\s*[/\\|\-]\s*cr|cr\s*[/\\|\-]\s*dr/.test(c) ||
        c === "type" ||
        c === "txn type" ||
        c === "d/c";
      drCol = lower.findIndex(
        (c) =>
          !isNonAmountSideCol(c) &&
          (c.includes("debit") ||
            c.includes("withdrawal") ||
            c.includes("withdrawl") ||
            c.includes("money out") ||
            c.includes("paid out") ||
            c.includes("outflow") ||
            c.includes("outward") ||
            c.includes("dr amt") ||
            c.includes("dr amount") ||
            c.includes("amt debit") ||
            /\bwdl\b/.test(c) ||
            c === "dr")
      );
      if (drCol < 0) {
        drCol = lower.findIndex(
          (c) => c.includes("payment") && !/\b(mode|ref|type|date|id|no|num|status|method|detail|remark|desc)\b/.test(c)
        );
      }
      crCol = lower.findIndex(
        (c) =>
          !isNonAmountSideCol(c) &&
          (c.includes("credit") ||
            c.includes("deposit") ||
            c.includes("money in") ||
            c.includes("paid in") ||
            c.includes("inflow") ||
            c.includes("inward") ||
            c.includes("cr amt") ||
            c.includes("cr amount") ||
            c.includes("amt credit") ||
            c === "cr")
      );
      if (crCol < 0) {
        crCol = lower.findIndex(
          (c) => c.includes("receipt") && !/\b(mode|ref|type|date|id|no|num|status|method|detail|remark|desc)\b/.test(c)
        );
      }
      amtCol = lower.findIndex(
        (c) =>
          c === "amount" ||
          c === "amt" ||
          c.includes("amount (inr)") ||
          c.includes("amount(inr)") ||
          c.includes("amount (rs)") ||
          c.includes("amount(rs)") ||
          c.includes("amount (dr/cr)") ||
          c.includes("txn amount") ||
          c.includes("txn amt") ||
          c.includes("tran amount") ||
          c.includes("tran amt") ||
          c.includes("transaction amount") ||
          c.includes("inr amount")
      );
      typeCol = lower.findIndex(
        (c) =>
          /dr\s*[/\\|\-]\s*cr|cr\s*[/\\|\-]\s*dr|debit\s*[/\\|\-]\s*credit|credit\s*[/\\|\-]\s*debit/.test(c) ||
          c.includes("indicator") ||
          c.includes("dr/cr ind") ||
          c.includes("cr/dr ind") ||
          c.includes("dr/cr flag") ||
          c.includes("cr/dr flag") ||
          c === "type" ||
          c === "d/c" ||
          c === "txn side" ||
          c.includes("txn type") ||
          c.includes("voucher_type")
      );
      balCol = lower.findIndex((c) => c.includes("balance") || c === "bal");
      continue;
    }

    const rowJoined = row.filter(Boolean).join(" ");
    if (isSummaryOrTotalRow(rowJoined)) {
      if (balCol >= 0) {
        const b = parseSignedMoney(row[balCol]);
        if (b.present) {
          if (/\b(opening\s*balance|brought\s*forward|balance\s*b\/f)\b/i.test(rowJoined)) {
            if (openingBalance === null) openingBalance = b.amount;
          } else if (/\b(closing\s*balance|carried\s*forward|balance\s*c\/f)\b/i.test(rowJoined)) {
            closingBalance = b.amount;
          }
        }
      }
      continue;
    }

    const dIdx = dateCol >= 0 ? dateCol : 0;
    const txnDate = normalizeIndianBankDate(row[dIdx] || "");
    if (!txnDate) {
      // Stitch wrapped multi-line narration continuation rows (common in IndusInd / HDFC / SBI Excel exports)
      if (
        headerRowIdx >= 0 &&
        candidates.length > 0 &&
        descCol >= 0 &&
        (row[descCol] || "").trim() &&
        (drCol < 0 || parseCleanMoney(row[drCol]) === 0) &&
        (crCol < 0 || parseCleanMoney(row[crCol]) === 0) &&
        (balCol < 0 || !parseSignedMoney(row[balCol]).present) &&
        !/^\s*\*+\s*$|end\s*of\s*statement|page\s+\d+|computer[\s-]*generated/i.test(rowJoined)
      ) {
        const extraLine = row[descCol].replace(/\s+/g, " ").trim();
        if (extraLine.length <= 200) {
          candidates[candidates.length - 1].rawDesc = `${candidates[candidates.length - 1].rawDesc} ${extraLine}`.trim();
        }
      }
      continue;
    }

    let debit = drCol >= 0 ? parseCleanMoney(row[drCol]) : 0;
    let credit = crCol >= 0 ? parseCleanMoney(row[crCol]) : 0;
    const balParsed = balCol >= 0 ? parseSignedMoney(row[balCol]) : { amount: 0, present: false };
    const rowBalance = balParsed.amount;
    const hasRowBalance = balParsed.present;

    if (debit === 0 && credit === 0 && amtCol >= 0) {
      const parsed = parseCleanMoneyWithSide(row[amtCol]);
      const drcr = typeCol >= 0 ? (row[typeCol] || "").toUpperCase() : parsed.side;
      if (parsed.amount > 0) {
        if (/\bCR\b|CREDIT|DEPOSIT|RECEIPT|SALES|\bC\b/i.test(drcr)) credit = parsed.amount;
        else if (/\bDR\b|DEBIT|WITHDRAW|PAYMENT|PURCHASE|\bD\b/i.test(drcr)) debit = parsed.amount;
        else if (/\b(CR|BY\s+|DEPOSIT|RECEIPT|NEFT[-\s]CR|IMPS[-\s]CR|UPI[-\s]CR)\b/i.test(rowJoined)) {
          credit = parsed.amount;
        } else {
          debit = parsed.amount;
        }
      }
    }

    if (debit === 0 && credit === 0 && drCol < 0 && crCol < 0) {
      const numericCols = row.slice(1).map(parseCleanMoney).filter((n) => n > 0);
      if (numericCols.length > 0) {
        const amt = numericCols[0];
        if (/\b(CR|CREDIT|BY\s+|DEPOSIT|RECEIPT)\b/i.test(rowJoined)) credit = amt;
        else debit = amt;
      }
    }

    if (debit === 0 && credit === 0) continue;

    candidates.push({
      txnDate,
      valueDate: valueDateCol >= 0 ? normalizeIndianBankDate(row[valueDateCol] || "") || undefined : undefined,
      debit,
      credit,
      rowBalance,
      hasRowBalance,
      rawDesc: descCol >= 0 ? row[descCol] || "" : row.slice(1, 3).join(" "),
      explicitParty: partyCol >= 0 ? (row[partyCol] || "").trim() : "",
      explicitRef: refCol >= 0 ? row[refCol] || "" : "",
      rowJoined,
    });
    if (candidates.length >= MAX_PARSED_TXNS) break;
  }

  // Detect descending (newest-first!) statements such as Bank of Baroda OpTransactionHistoryUX5
  let fwdScore = 0;
  let bwdScore = 0;
  for (let i = 0; i + 1 < candidates.length; i++) {
    const a = candidates[i];
    const b = candidates[i + 1];
    if (!a.hasRowBalance || !b.hasRowBalance) continue;
    const bAmt = Math.max(b.debit, b.credit);
    const aAmt = Math.max(a.debit, a.credit);
    if (Math.abs(a.rowBalance - bAmt - b.rowBalance) <= 0.05 || Math.abs(a.rowBalance + bAmt - b.rowBalance) <= 0.05) {
      fwdScore++;
    }
    if (Math.abs(a.rowBalance - a.credit + a.debit - b.rowBalance) <= 0.05 || Math.abs(a.rowBalance + aAmt - b.rowBalance) <= 0.05 || Math.abs(a.rowBalance - aAmt - b.rowBalance) <= 0.05) {
      bwdScore++;
    }
  }
  const isDescending =
    candidates.length >= 2 &&
    ((bwdScore > fwdScore && bwdScore >= 1) ||
      (bwdScore === fwdScore && candidates[0].txnDate > candidates[candidates.length - 1].txnDate));
  const ordered = isDescending ? [...candidates].reverse() : candidates;

  for (const row of ordered) {
    let { debit, credit } = row;
    if (row.hasRowBalance) {
      const amt = Math.max(debit, credit);
      if (prevBalance !== null && amt > 0) {
        const drDiff = Math.abs(prevBalance - amt - row.rowBalance);
        const crDiff = Math.abs(prevBalance + amt - row.rowBalance);
        if (drDiff <= 0.05 && drDiff <= crDiff) {
          debit = amt;
          credit = 0;
          verifiedRows++;
        } else if (crDiff <= 0.05 && crDiff < drDiff) {
          credit = amt;
          debit = 0;
          verifiedRows++;
        }
      } else if (openingBalance === null && amt > 0) {
        openingBalance =
          debit > 0
            ? Number((row.rowBalance + debit).toFixed(2))
            : Number((row.rowBalance - credit).toFixed(2));
        verifiedRows++;
      }
      prevBalance = row.rowBalance;
      closingBalance = row.rowBalance;
    }
    if (debit === 0 && credit === 0) continue;
    totalDr += debit;
    totalCr += credit;

    const { refNo, suggestedParty, paymentMode } = extractBankRefAndParty(row.rawDesc, row.explicitRef);
    const finalDesc = refNo && !row.rawDesc.includes(refNo) ? `${row.rawDesc} [Ref: ${refNo}]` : row.rawDesc;

    txns.push({
      txnDate: row.txnDate,
      valueDate: row.valueDate,
      refNo,
      description: finalDesc.trim() || `${bankName} Entry`,
      suggestedParty: row.explicitParty || suggestedParty,
      debit,
      credit,
      paymentMode,
      detectedBank: bankName,
    });
  }

  const headerRows = grid.slice(0, headerRowIdx >= 0 ? Math.min(headerRowIdx + 1, 35) : 25);
  const headerText = headerRows.map((r) => r.filter(Boolean).join(" | ")).join("\n");
  const totalDrFixed = Number(totalDr.toFixed(2));
  const totalCrFixed = Number(totalCr.toFixed(2));
  const computedClosing =
    openingBalance !== null ? Number((openingBalance - totalDrFixed + totalCrFixed).toFixed(2)) : null;
  const diff =
    computedClosing !== null && closingBalance !== null
      ? Number(Math.abs(computedClosing - closingBalance).toFixed(2))
      : null;
  const reconciliation: BankReconciliationCheck | undefined =
    balCol >= 0 && txns.length > 0
      ? {
          openingBalance,
          closingBalance,
          computedClosingBalance: computedClosing,
          totalWithdrawals: totalDrFixed,
          totalDeposits: totalCrFixed,
          expectedWithdrawals: null,
          expectedDeposits: null,
          balanceVerified: diff !== null ? diff <= 1.0 : verifiedRows >= txns.length * 0.9,
          difference: diff,
          verifiedRows,
          totalRows: txns.length,
        }
      : undefined;
  return { txns, headerText, reconciliation };
}

function parseMt940Statement(text: string, bankName: string): ParsedBankTxn[] {
  const txns: ParsedBankTxn[] = [];
  const blocks = text.split(/(?=:61:)/);
  for (const b of blocks) {
    const m61 = b.match(/^:61:(\d{6})(?:\d{4})?(C|D|RC|RD)[A-Z]?([0-9,]+(?:\.[0-9]{0,2})?)([A-Z0-9]{4})?([^\r\n]*)/);
    if (!m61) continue;
    const yy = Number(m61[1].slice(0, 2));
    const mm = m61[1].slice(2, 4);
    const dd = m61[1].slice(4, 6);
    if (Number(mm) < 1 || Number(mm) > 12 || Number(dd) < 1 || Number(dd) > 31) continue;
    const txnDate = formatValidUtcIso(yy >= 70 ? 1900 + yy : 2000 + yy, Number(mm), Number(dd));
    if (!txnDate) continue;
    const isCredit = m61[2] === "C" || m61[2] === "RD";
    const amt = Number(m61[3].replace(",", "."));
    if (!amt || !Number.isFinite(amt)) continue;
    const m86 = b.match(/:86:([\s\S]*?)(?=\r?\n:[0-9]{2}[A-Z]?:|$)/);
    const rawDesc = (m86?.[1] || m61[5] || "MT940 Entry").replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
    const { refNo, suggestedParty, paymentMode } = extractBankRefAndParty(rawDesc, (m61[5] || "").split("//")[0]);
    txns.push({
      txnDate,
      refNo,
      description: rawDesc,
      suggestedParty,
      debit: isCredit ? 0 : amt,
      credit: isCredit ? amt : 0,
      paymentMode,
      detectedBank: bankName,
    });
    if (txns.length >= MAX_PARSED_TXNS) break;
  }
  return txns;
}

function parseCamtXmlStatement(xml: string, bankName: string): ParsedBankTxn[] {
  const txns: ParsedBankTxn[] = [];
  const entries = xml.match(/<Ntry\b[^>]*>[\s\S]*?<\/Ntry>/gi) || [];
  for (const e of entries) {
    const amt = Number((e.match(/<Amt[^>]*>([\d.,]+)<\/Amt>/i)?.[1] || "0").replace(/,/g, ""));
    if (!Number.isFinite(amt) || amt <= 0) continue;
    const side = (e.match(/<CdtDbtInd>([^<]+)<\/CdtDbtInd>/i)?.[1] || "").toUpperCase();
    const dtRaw = e.match(/<BookgDt>[\s\S]*?<Dt>([^<]+)<\/Dt>/i)?.[1] || e.match(/<ValDt>[\s\S]*?<Dt>([^<]+)<\/Dt>/i)?.[1] || "";
    const txnDate = normalizeIndianBankDate(dtRaw);
    if (!txnDate) continue;
    const desc =
      (e.match(/<Ustrd>([\s\S]*?)<\/Ustrd>/i)?.[1] || e.match(/<AddtlNtryInf>([\s\S]*?)<\/AddtlNtryInf>/i)?.[1] || "").trim() ||
      "XML Bank Entry";
    const ref = e.match(/<AcctSvcrRef>([^<]+)<\/AcctSvcrRef>/i)?.[1] || "";
    const { refNo, suggestedParty, paymentMode } = extractBankRefAndParty(desc, ref);
    txns.push({
      txnDate,
      refNo,
      description: desc,
      suggestedParty,
      debit: side === "CRDT" ? 0 : amt,
      credit: side === "CRDT" ? amt : 0,
      paymentMode,
      detectedBank: bankName,
    });
    if (txns.length >= MAX_PARSED_TXNS) break;
  }
  return txns;
}

function parseJsonBankStatement(text: string, bankName: string): ParsedBankTxn[] {
  try {
    const parsed = JSON.parse(text) as unknown;
    const arr = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === "object"
        ? ((parsed as Record<string, unknown>).transactions as unknown[]) ||
          ((parsed as Record<string, unknown>).entries as unknown[]) ||
          ((parsed as Record<string, unknown>).data as unknown[]) ||
          []
        : [];
    if (!Array.isArray(arr)) return [];
    const txns: ParsedBankTxn[] = [];
    for (const item of arr) {
      if (!item || typeof item !== "object") continue;
      const o = item as Record<string, unknown>;
      const rawDate = String(o.txnDate ?? o.txn_date ?? o.date ?? o.valueDate ?? o.posting_date ?? "");
      const txnDate = normalizeIndianBankDate(rawDate);
      if (!txnDate) continue;
      let debit = parseCleanMoney(String(o.debit ?? o.withdrawal ?? o.dr ?? ""));
      let credit = parseCleanMoney(String(o.credit ?? o.deposit ?? o.cr ?? ""));
      if (debit === 0 && credit === 0 && o.amount !== undefined) {
        const amt = parseCleanMoney(String(o.amount));
        const t = String(o.type ?? o.txnType ?? o.drCr ?? "").toUpperCase();
        if (/CR|CREDIT|RECEIPT|IN|DEPOSIT/.test(t)) credit = amt;
        else debit = amt;
      }
      if (debit === 0 && credit === 0) continue;
      const desc = String(o.narration ?? o.description ?? o.particulars ?? o.remarks ?? "Bank Entry");
      const explicitParty = String(o.partyName ?? o.party_name ?? o.party ?? "").trim();
      const explicitRef = String(o.refNo ?? o.ref_no ?? o.utr ?? o.chequeNo ?? "").trim();
      const { refNo, suggestedParty, paymentMode } = extractBankRefAndParty(desc, explicitRef);
      txns.push({
        txnDate,
        refNo,
        description: desc,
        suggestedParty: explicitParty || suggestedParty,
        debit,
        credit,
        paymentMode,
        detectedBank: bankName,
      });
      if (txns.length >= MAX_PARSED_TXNS) break;
    }
    return txns;
  } catch {
    return [];
  }
}

/**
 * Parses `pdftotext -layout` lines using horizontal column positions for Debit / Credit / Balance when headers exist,
 * plus fallback line-level monetary regex for varied Indian bank PDFs.
 */
function parsePdfLayoutLines(lines: string[], bankName: string): ParsedBankTxn[] {
  const txns: ParsedBankTxn[] = [];
  let drPos = -1;
  let crPos = -1;
  let balPos = -1;

  for (const line of lines.slice(0, 60)) {
    const low = line.toLowerCase();
    if (/(date|txn\s*dt)/.test(low) && /(narration|particular|description|remark|detail)/.test(low)) {
      const drM = low.search(/\b(withdrawal|withdrawl|debit|paid out|dr\b)/);
      const crM = low.search(/\b(deposit|credit|paid in|cr\b)/);
      const blM = low.search(/\b(balance|closing bal)/);
      if (drM >= 0) drPos = drM;
      if (crM >= 0) crPos = crM;
      if (blM >= 0) balPos = blM;
      if (drPos >= 0 || crPos >= 0) break;
    }
  }

  let prevBalance: number | null = null;
  const dateAtStartRe = /^\s*(\d{1,2}[-/\s.][A-Za-z0-9]{2,9}[-/\s.,]?\d{2,4}|\d{4}[-/]\d{1,2}[-/]\d{1,2})/;

  // Stitch continuation narration lines onto previous dated row
  const mergedRows: Array<{ line: string; extra: string }> = [];
  for (const line of lines) {
    if (!line.trim()) continue;
    const dm = line.match(dateAtStartRe);
    if (dm && normalizeIndianBankDate(dm[1])) {
      mergedRows.push({ line, extra: "" });
    } else if (mergedRows.length > 0 && !isSummaryOrTotalRow(line) && !/^\s*page\s+\d+/i.test(line)) {
      // Only append short narration continuation lines without large trailing balances
      const hasMoney = /(?:[0-9]{1,3}(?:,[0-9]{2,3})+|[0-9]+)\.[0-9]{2}/.test(line);
      if (!hasMoney && line.trim().length <= 120) {
        mergedRows[mergedRows.length - 1].extra += " " + line.trim();
      }
    }
  }

  for (const { line, extra } of mergedRows) {
    if (isSummaryOrTotalRow(line)) continue;
    const dm = line.match(dateAtStartRe) ?? line.match(/(\d{1,2}[-/][A-Za-z0-9]{2,3}[-/]\d{2,4})/);
    if (!dm) continue;
    const txnDate = normalizeIndianBankDate(dm[1]);
    if (!txnDate) continue;

    const moneyMatches = Array.from(
      line.matchAll(/\b((?:[0-9]{1,3}(?:,[0-9]{2,3})+|[0-9]+)\.[0-9]{2})\b/g)
    ).map((m) => ({
      val: Number(m[1].replace(/,/g, "")),
      raw: m[1],
      pos: m.index ?? 0,
    }));
    if (moneyMatches.length === 0) continue;

    let debit = 0;
    let credit = 0;
    let rowBal: number | null = null;

    if (drPos >= 0 && crPos >= 0 && moneyMatches.length >= 1) {
      // Exclude balance column match (rightmost when close to balPos)
      const nonBal =
        balPos >= 0 && moneyMatches.length >= 2 && Math.abs(moneyMatches[moneyMatches.length - 1].pos - balPos) < 28
          ? ((rowBal = moneyMatches[moneyMatches.length - 1].val), moneyMatches.slice(0, -1))
          : moneyMatches.length >= 2
            ? ((rowBal = moneyMatches[moneyMatches.length - 1].val), moneyMatches.slice(0, -1))
            : moneyMatches;
      if (nonBal.length >= 2) {
        const lastAmt = nonBal[nonBal.length - 1].val;
        if (rowBal !== null && prevBalance !== null && Math.abs(prevBalance - lastAmt - rowBal) <= 0.05) {
          debit = lastAmt;
          credit = 0;
        } else if (rowBal !== null && prevBalance !== null && Math.abs(prevBalance + lastAmt - rowBal) <= 0.05) {
          debit = 0;
          credit = lastAmt;
        } else {
          debit = nonBal[0].val;
          credit = nonBal[1].val;
        }
      } else if (nonBal.length === 1) {
        const amt = nonBal[0].val;
        if (rowBal !== null && prevBalance !== null && Math.abs(prevBalance - amt - rowBal) <= 0.05) {
          debit = amt;
        } else if (rowBal !== null && prevBalance !== null && Math.abs(prevBalance + amt - rowBal) <= 0.05) {
          credit = amt;
        } else {
          const distDr = Math.abs(nonBal[0].pos - drPos);
          const distCr = Math.abs(nonBal[0].pos - crPos);
          if (distCr < distDr) credit = amt;
          else debit = amt;
        }
      }
    } else {
      const amts = moneyMatches.map((m) => m.val);
      const isCreditHint = /\b(CR|CREDIT|BY\s+|DEPOSIT|NEFT[-\s]CR|IMPS[-\s]CR|UPI[-\s]CR|RECEIPT|RECD|REFUND|INTEREST\s+PD)\b/i.test(
        `${line} ${extra}`
      );
      const isDebitHint = /\b(DR|DEBIT|TO\s+|WDL|WITHDRAWAL|NEFT[-\s]DR|IMPS[-\s]DR|UPI[-\s]DR|CHARGE|FEE|ATM)\b/i.test(
        `${line} ${extra}`
      );
      if (amts.length >= 2) {
        rowBal = amts[amts.length - 1];
        const txnAmt = amts.length >= 3 ? (amts[0] > 0 ? amts[0] : amts[1]) : amts[0];
        if (prevBalance !== null && Math.abs(rowBal - (prevBalance + txnAmt)) < 0.05) {
          credit = txnAmt;
        } else if (prevBalance !== null && Math.abs(rowBal - (prevBalance - txnAmt)) < 0.05) {
          debit = txnAmt;
        } else if (isCreditHint && !isDebitHint) {
          credit = txnAmt;
        } else {
          debit = txnAmt;
        }
      } else {
        if (isCreditHint && !isDebitHint) credit = amts[0];
        else debit = amts[0];
      }
    }

    if (rowBal !== null) prevBalance = rowBal;
    if (debit === 0 && credit === 0) continue;

    const cleanedNarr = `${line} ${extra}`
      .replace(dm[1], "")
      .replace(/\b(?:[0-9]{1,3}(?:,[0-9]{2,3})+|[0-9]+)\.[0-9]{2}\b/g, "")
      .replace(/\b(?:CR|DR)\b/g, " ")
      .replace(/\s*\|\s*/g, " ")
      .replace(/\s+/g, " ")
      .trim();

    const { refNo, suggestedParty, paymentMode } = extractBankRefAndParty(cleanedNarr);
    txns.push({
      txnDate,
      refNo,
      description: `${cleanedNarr}${refNo && !cleanedNarr.includes(refNo) ? ` [Ref: ${refNo}]` : ""}`.slice(0, 480),
      suggestedParty,
      debit,
      credit,
      paymentMode,
      detectedBank: bankName,
    });
    if (txns.length >= MAX_PARSED_TXNS) break;
  }
  return txns;
}

async function tryOcrImage(buffer: Buffer, fileName: string): Promise<{ text: string; ok: boolean }> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "bank-img-"));
  const safeName = fileName.replace(/[^A-Za-z0-9._-]/g, "_") || "statement.png";
  const imgPath = path.join(/*turbopackIgnore: true*/ tmpDir, safeName);
  try {
    await fs.writeFile(imgPath, buffer);
    const { stdout } = await execFileAsync("tesseract", [imgPath, "stdout", "-l", "eng", "--psm", "6"], {
      timeout: 20000,
      maxBuffer: 4 * 1024 * 1024,
    });
    return { text: stdout || "", ok: true };
  } catch {
    return { text: "", ok: false };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Synchronous universal Indian bank statement parser (kept 100% backward-compatible).
 */
export function parseUniversalIndianBankStatement(params: {
  fileName: string;
  buffer: Buffer;
  bankHint?: string;
  knownEntities?: KnownEntityHint[];
}): ParsedBankStatementResult {
  const { fileName, buffer, bankHint = "", knownEntities = [] } = params;
  const lowerName = fileName.toLowerCase();
  const isImage = /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(lowerName);
  const isPdf = lowerName.endsWith(".pdf") || buffer.subarray(0, 4).toString("latin1") === "%PDF";
  const isZip = buffer.length > 4 && buffer[0] === 0x50 && buffer[1] === 0x4b;
  const isXlsx = lowerName.endsWith(".xlsx") || lowerName.endsWith(".xlsm") || isZip;
  const isJson = lowerName.endsWith(".json");
  const isMt940 = /\.(mt940|sta|swift)$/i.test(lowerName);
  const isXml = lowerName.endsWith(".xml");

  const sampleText = buffer.toString("latin1", 0, Math.min(buffer.length, 8000));
  const fallbackBank = detectIndianBankName(sampleText, bankHint);

  const finish = (
    format: BankStatementFormat,
    bankName: string,
    transactions: ParsedBankTxn[],
    headerText: string,
    usedOcr = false,
    warning?: string
  ): ParsedBankStatementResult => {
    const meta = extractStatementHeaderMetadata(headerText, knownEntities);
    return {
      bankName,
      format,
      transactions,
      ...meta,
      usedOcr,
      warning,
      rawHeaderSample: headerText.slice(0, 1200),
    };
  };

  if (isXlsx) {
    const sheets = readXlsxWorkbookFromBuffer(buffer, MAX_PARSED_TXNS + 100);
    let bestTxns: ParsedBankTxn[] = [];
    let bestHeader = "";
    let bestBank = fallbackBank;
    let bestRecon: BankReconciliationCheck | undefined;
    for (const sh of sheets) {
      const topText = sh.rows.slice(0, 20).flat().join(" ");
      const bName = detectIndianBankName(topText, bankHint);
      const { txns, headerText, reconciliation } = parseTabularGrid(sh.rows, bName);
      if (txns.length > bestTxns.length || !bestHeader) {
        bestTxns = txns;
        bestHeader = headerText || topText;
        bestBank = bName;
        bestRecon = reconciliation;
      }
    }
    if (bestTxns.length === 0) {
      const grid = extractXlsxGridFallback(buffer);
      const topText = grid.slice(0, 20).flat().join(" ");
      const bName = detectIndianBankName(topText, bankHint);
      const { txns, headerText, reconciliation } = parseTabularGrid(grid, bName);
      bestTxns = txns;
      bestHeader = headerText || topText;
      bestBank = bName;
      bestRecon = reconciliation;
    }
    const base = finish("CSV_EXCEL", bestBank, bestTxns, bestHeader);
    return {
      ...base,
      extractionMethod: "EXCEL_MULTI_SHEET",
      reconciliation: bestRecon,
      openingBalance: bestRecon?.openingBalance ?? base.openingBalance,
      closingBalance: bestRecon?.closingBalance ?? base.closingBalance,
    };
  }

  if (isJson) {
    const txt = buffer.toString("utf8");
    const bName = detectIndianBankName(txt.slice(0, 4000), bankHint);
    return finish("JSON", bName, parseJsonBankStatement(txt, bName), txt.slice(0, 2500));
  }

  if (isPdf) {
    const lines = extractPdfTextLines(buffer);
    const headerText = lines.slice(0, 40).join("\n");
    const bName = detectIndianBankName(headerText, bankHint);
    const txns = parsePdfLayoutLines(lines, bName);
    return finish(
      "PDF",
      bName,
      txns,
      headerText,
      false,
      txns.length === 0 ? "No text transactions extracted from PDF. Scanned/encrypted PDFs may need Excel/CSV or OCR." : undefined
    );
  }

  if (isImage) {
    return finish(
      "IMAGE",
      fallbackBank,
      [],
      "",
      false,
      "Image uploaded. OCR runs on the server when Tesseract is installed; otherwise please upload Excel/CSV/PDF or add rows manually."
    );
  }

  const utfText = buffer.toString("utf8");
  if (isMt940 || /:61:\d{6}/.test(utfText)) {
    const bName = detectIndianBankName(utfText.slice(0, 4000), bankHint);
    return finish("MT940", bName, parseMt940Statement(utfText, bName), utfText.slice(0, 2500));
  }
  if (isXml || /<Ntry\b/i.test(utfText)) {
    const bName = detectIndianBankName(utfText.slice(0, 4000), bankHint);
    const camt = parseCamtXmlStatement(utfText, bName);
    if (camt.length > 0) return finish("XML", bName, camt, utfText.slice(0, 2500));
  }
  if (/progid="Excel\.Sheet"|<(?:ss:)?Workbook\b/i.test(utfText) && /<(?:ss:)?Row\b/i.test(utfText)) {
    const grid = extractExcel2003XmlGrid(utfText);
    const bName = detectIndianBankName(grid.slice(0, 25).flat().join(" "), bankHint);
    const { txns, headerText, reconciliation } = parseTabularGrid(grid, bName);
    const base = finish("CSV_EXCEL", bName, txns, headerText || grid.slice(0, 20).flat().join(" "));
    return {
      ...base,
      extractionMethod: "EXCEL_XML2003",
      reconciliation,
      openingBalance: reconciliation?.openingBalance ?? base.openingBalance,
      closingBalance: reconciliation?.closingBalance ?? base.closingBalance,
    };
  }
  if (/<tr[\s>]/i.test(utfText)) {
    const grid = extractHtmlTableGrid(utfText);
    const bName = detectIndianBankName(utfText.slice(0, 5000), bankHint);
    const { txns, headerText, reconciliation } = parseTabularGrid(grid, bName);
    const base = finish("CSV_EXCEL", bName, txns, headerText);
    return {
      ...base,
      reconciliation,
      openingBalance: reconciliation?.openingBalance ?? base.openingBalance,
      closingBalance: reconciliation?.closingBalance ?? base.closingBalance,
    };
  }

  const rawLines = utfText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const delim = detectDelimiter(rawLines);
  const grid = splitDelimitedRecords(utfText, delim);
  const bName = detectIndianBankName(utfText.slice(0, 5000), bankHint);
  const { txns, headerText, reconciliation } = parseTabularGrid(grid, bName);
  const format: BankStatementFormat = /\.(csv|tsv|xls)$/i.test(lowerName) ? "CSV_EXCEL" : "TEXT";
  const base = finish(
    format,
    bName,
    txns.length > 0 ? txns : parsePdfLayoutLines(rawLines, bName),
    headerText || rawLines.slice(0, 25).join("\n")
  );
  return {
    ...base,
    reconciliation: txns.length > 0 ? reconciliation : undefined,
    openingBalance: (txns.length > 0 ? reconciliation?.openingBalance : null) ?? base.openingBalance,
    closingBalance: (txns.length > 0 ? reconciliation?.closingBalance : null) ?? base.closingBalance,
  };
}

/**
 * Full async parser supporting Excel (.xlsx/.xlsm/.xls), CSV/TSV/TXT, PDF (with Poppler `pdftotext` + Tesseract OCR fallback),
 * Images (Tesseract OCR when available), MT940, CAMT XML, and JSON bank files.
 */
export async function parseAnyBankStatementFile(params: {
  fileName: string;
  buffer: Buffer;
  bankHint?: string;
  knownEntities?: KnownEntityHint[];
  password?: string;
}): Promise<ParsedBankStatementResult> {
  const { fileName, buffer, bankHint = "", knownEntities = [], password = "" } = params;
  const lowerName = fileName.toLowerCase();
  const isPdf = lowerName.endsWith(".pdf") || buffer.subarray(0, 4).toString("latin1") === "%PDF";
  const isImage = /\.(png|jpe?g|webp|bmp|tiff?)$/i.test(lowerName);

  if (isPdf) {
    const diagParts: string[] = [];
    // Priority 1: Coordinate-aware Poppler bbox-layout parser (handles ICICI/HDFC/SBI/Axis multi-line wrapped cells & exact running-balance verification!)
    try {
      const poppler = await extractPdfWordsViaPoppler(buffer, fileName, password);
      diagParts.push(`poppler:${poppler.words.length}w/${poppler.pages}p${poppler.error ? `(${poppler.error.slice(0, 60)})` : ""}`);
      if (poppler.error && /password|encrypted/i.test(poppler.error)) {
        return {
          bankName: bankHint.trim() || "Universal Indian Bank",
          format: "PDF",
          transactions: [],
          detectedCompanyName: "",
          detectedGstin: "",
          detectedPan: "",
          detectedAccountNo: "",
          detectedIfsc: "",
          periodFrom: "",
          periodTo: "",
          openingBalance: null,
          closingBalance: null,
          usedOcr: false,
          extractionMethod: "PDF_ENCRYPTED",
          diagnostics: diagParts.join(" | "),
          warning: "This PDF is password-protected. Enter the PDF password (usually PAN/DOB/CustID) and click Upload again.",
          rawHeaderSample: "",
        };
      }
      if (poppler.words.length >= 15) {
        const bbox = parseWordBoxesToBankStatement(poppler.words, "PDF_BBOX_LAYOUT", poppler.pages);
        diagParts.push(`bboxRows:${bbox.rows.length},cols:[${(bbox.detectedColumns ?? []).join(",")}]`);
        if (bbox.rows.length > 0) {
          const fullHeader = `${bbox.headerText}\n${bbox.footerText}`;
          const bName = detectIndianBankName(fullHeader, bankHint);
          const meta = extractStatementHeaderMetadata(fullHeader, knownEntities);
          return {
            bankName: bName,
            format: "PDF",
            transactions: bbox.rows.map((r) => ({
              txnDate: r.txnDate,
              valueDate: r.valueDate,
              refNo: r.refNo,
              description: r.description,
              suggestedParty: r.suggestedParty,
              debit: r.debit,
              credit: r.credit,
              paymentMode: r.paymentMode,
              detectedBank: bName,
            })),
            ...meta,
            openingBalance: bbox.reconciliation.openingBalance ?? meta.openingBalance,
            closingBalance: bbox.reconciliation.closingBalance ?? meta.closingBalance,
            usedOcr: false,
            extractionMethod: "PDF_BBOX_LAYOUT",
            pagesScanned: bbox.pagesScanned,
            reconciliation: bbox.reconciliation,
            diagnostics: diagParts.join(" | "),
            rawHeaderSample: bbox.headerText.slice(0, 1200),
          };
        }
      }

      // Priority 2: Scanned PDF (no digital text layer) -> pdftoppm (up to 40 pages) + Tesseract TSV bounding boxes!
      const scanned = await extractScannedPdfWordsViaTesseractTsv(buffer, fileName, 40, password);
      diagParts.push(`ocr:${scanned.words.length}w/${scanned.pages}p${scanned.error ? `(${scanned.error.slice(0, 60)})` : ""}`);
      if (scanned.words.length >= 15) {
        const bboxOcr = parseWordBoxesToBankStatement(scanned.words, "PDF_OCR_TSV", scanned.pages);
        diagParts.push(`ocrRows:${bboxOcr.rows.length},cols:[${(bboxOcr.detectedColumns ?? []).join(",")}]`);
        if (bboxOcr.rows.length > 0) {
          const fullHeader = `${bboxOcr.headerText}\n${bboxOcr.footerText}`;
          const bName = detectIndianBankName(fullHeader, bankHint);
          const meta = extractStatementHeaderMetadata(fullHeader, knownEntities);
          return {
            bankName: bName,
            format: "PDF",
            transactions: bboxOcr.rows.map((r) => ({
              txnDate: r.txnDate,
              valueDate: r.valueDate,
              refNo: r.refNo,
              description: r.description,
              suggestedParty: r.suggestedParty,
              debit: r.debit,
              credit: r.credit,
              paymentMode: r.paymentMode,
              detectedBank: bName,
            })),
            ...meta,
            openingBalance: bboxOcr.reconciliation.openingBalance ?? meta.openingBalance,
            closingBalance: bboxOcr.reconciliation.closingBalance ?? meta.closingBalance,
            usedOcr: true,
            extractionMethod: "PDF_OCR_TSV",
            pagesScanned: bboxOcr.pagesScanned,
            reconciliation: bboxOcr.reconciliation,
            diagnostics: diagParts.join(" | "),
            rawHeaderSample: bboxOcr.headerText.slice(0, 1200),
          };
        }
      }
    } catch (err) {
      diagParts.push(`err:${err instanceof Error ? err.message.slice(0, 80) : "unknown"}`);
    }

    const syncResult = parseUniversalIndianBankStatement({ fileName, buffer, bankHint, knownEntities });
    // Priority 3: Legacy pdftotext -layout / FlateDecode fallback
    try {
      const { text, usedOcr } = await extractPdfTextAndOcr(buffer, fileName);
      if (text && text.trim().length > 20) {
        const lines = text.split(/\r?\n/);
        const headerText = lines.slice(0, 50).join("\n");
        const bName = detectIndianBankName(headerText, bankHint);
        const layoutTxns = parsePdfLayoutLines(lines, bName);
        if (layoutTxns.length >= syncResult.transactions.length && layoutTxns.length > 0) {
          const meta = extractStatementHeaderMetadata(text, knownEntities);
          return {
            bankName: bName !== "Universal Indian Bank" ? bName : syncResult.bankName,
            format: "PDF",
            transactions: layoutTxns,
            ...meta,
            detectedCompanyName: meta.detectedCompanyName || syncResult.detectedCompanyName,
            detectedAccountNo: meta.detectedAccountNo || syncResult.detectedAccountNo,
            detectedIfsc: meta.detectedIfsc || syncResult.detectedIfsc,
            usedOcr,
            extractionMethod: usedOcr ? "PDF_OCR_LINES" : "PDF_TEXT_LINES",
            diagnostics: diagParts.join(" | "),
            rawHeaderSample: headerText.slice(0, 1200),
          };
        }
        if (syncResult.transactions.length > 0) {
          const meta = extractStatementHeaderMetadata(text, knownEntities);
          return {
            ...syncResult,
            detectedCompanyName: meta.detectedCompanyName || syncResult.detectedCompanyName,
            detectedGstin: meta.detectedGstin || syncResult.detectedGstin,
            detectedPan: meta.detectedPan || syncResult.detectedPan,
            detectedAccountNo: meta.detectedAccountNo || syncResult.detectedAccountNo,
            detectedIfsc: meta.detectedIfsc || syncResult.detectedIfsc,
            usedOcr,
            extractionMethod: "PDF_STREAM_FALLBACK",
            diagnostics: diagParts.join(" | "),
            warning: undefined,
          };
        }
      }
    } catch {
      // Fall through cleanly to syncResult
    }
    return {
      ...syncResult,
      diagnostics: diagParts.join(" | "),
      warning: `${syncResult.warning || "No transactions extracted."} [Debug: ${diagParts.join(" | ")}]`,
    };
  }

  if (isImage) {
    // Priority 1: Coordinate-aware Tesseract TSV bounding boxes for JPG/PNG/WEBP bank statements
    try {
      const imgTsv = await extractImageWordsViaTesseractTsv(buffer, fileName);
      if (imgTsv.words.length >= 10) {
        const bboxImg = parseWordBoxesToBankStatement(imgTsv.words, "IMAGE_OCR_TSV", imgTsv.pages);
        if (bboxImg.rows.length > 0) {
          const fullHeader = `${bboxImg.headerText}\n${bboxImg.footerText}`;
          const bName = detectIndianBankName(fullHeader, bankHint);
          const meta = extractStatementHeaderMetadata(fullHeader, knownEntities);
          return {
            bankName: bName,
            format: "IMAGE",
            transactions: bboxImg.rows.map((r) => ({
              txnDate: r.txnDate,
              valueDate: r.valueDate,
              refNo: r.refNo,
              description: r.description,
              suggestedParty: r.suggestedParty,
              debit: r.debit,
              credit: r.credit,
              paymentMode: r.paymentMode,
              detectedBank: bName,
            })),
            ...meta,
            openingBalance: bboxImg.reconciliation.openingBalance ?? meta.openingBalance,
            closingBalance: bboxImg.reconciliation.closingBalance ?? meta.closingBalance,
            usedOcr: true,
            extractionMethod: "IMAGE_OCR_TSV",
            pagesScanned: 1,
            reconciliation: bboxImg.reconciliation,
            rawHeaderSample: bboxImg.headerText.slice(0, 1200),
          };
        }
      }
    } catch {
      // fall through to plain text OCR
    }

    const ocr = await tryOcrImage(buffer, fileName);
    if (ocr.ok && ocr.text.trim().length > 10) {
      const lines = ocr.text.split(/\r?\n/);
      const bName = detectIndianBankName(ocr.text.slice(0, 4000), bankHint);
      const txns = parsePdfLayoutLines(lines, bName);
      const meta = extractStatementHeaderMetadata(ocr.text, knownEntities);
      return {
        bankName: bName,
        format: "IMAGE",
        transactions: txns,
        ...meta,
        usedOcr: true,
        warning:
          txns.length === 0
            ? "OCR ran on image, but no dated rows with amounts were clearly recognized. Please verify manually or upload Excel/CSV/PDF."
            : undefined,
        rawHeaderSample: ocr.text.slice(0, 1200),
      };
    }
    return {
      bankName: bankHint.trim() || "Universal Indian Bank",
      format: "IMAGE",
      transactions: [],
      detectedCompanyName: "",
      detectedGstin: "",
      detectedPan: "",
      detectedAccountNo: "",
      detectedIfsc: "",
      periodFrom: "",
      periodTo: "",
      openingBalance: null,
      closingBalance: null,
      usedOcr: false,
      warning:
        "Image received, but OCR engine (Tesseract) is not available on this host. Upload Excel/CSV/PDF or add entries manually below.",
      rawHeaderSample: "",
    };
  }

  if (isOle2CompoundFile(buffer)) {
    const xlsRes = await readLegacyXlsSheetsViaXlrd(buffer, fileName);
    let bestTxns: ParsedBankTxn[] = [];
    let bestHeader = "";
    let bestBank = detectIndianBankName(buffer.toString("latin1", 0, Math.min(buffer.length, 8000)), bankHint);
    let bestRecon: BankReconciliationCheck | undefined;
    for (const sh of xlsRes.sheets) {
      const topText = sh.rows.slice(0, 25).flat().join(" ");
      const bName = detectIndianBankName(topText, bankHint);
      const { txns, headerText, reconciliation } = parseTabularGrid(sh.rows, bName);
      if (txns.length > bestTxns.length || !bestHeader) {
        bestTxns = txns;
        bestHeader = headerText || topText;
        bestBank = bName;
        bestRecon = reconciliation;
      }
    }
    const meta = extractStatementHeaderMetadata(bestHeader, knownEntities);
    return {
      bankName: bestBank,
      format: "CSV_EXCEL",
      transactions: bestTxns,
      ...meta,
      openingBalance: bestRecon?.openingBalance ?? meta.openingBalance,
      closingBalance: bestRecon?.closingBalance ?? meta.closingBalance,
      usedOcr: false,
      extractionMethod: "EXCEL_XLS_BIFF",
      reconciliation: bestRecon,
      diagnostics: xlsRes.error ? `xls_err:${xlsRes.error}` : `xls_sheets:${xlsRes.sheets.length},rows:${bestTxns.length}`,
      warning:
        bestTxns.length === 0
          ? xlsRes.error
            ? `Could not parse legacy .xls file (${xlsRes.error}). Please re-save as .xlsx or CSV and upload again.`
            : "Legacy .xls workbook opened, but no bank transaction header row (Date / Narration / Debit / Credit) was recognized."
          : undefined,
      rawHeaderSample: bestHeader.slice(0, 1200),
    };
  }

  return parseUniversalIndianBankStatement({ fileName, buffer, bankHint, knownEntities });
}
