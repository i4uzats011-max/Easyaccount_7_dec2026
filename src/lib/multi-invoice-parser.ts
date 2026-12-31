import { parseDelimitedRows } from "@/lib/boe-sheet-importer";
import { matchEntityByDocument, type MatchableEntity } from "@/lib/entity-matcher";
import { verifyGstinChecksum } from "@/lib/gstin-utils";
import { stripIrrelevantSerialPrefix } from "@/lib/item-spelling-normalizer";
import { readXlsxWorkbookFromBuffer } from "@/lib/xlsx-reader";
import type { PdfExtractedPage } from "@/lib/pdf-ocr-extractor";

export type DetectedVoucherType =
  | "SALES"
  | "PURCHASE"
  | "CREDIT_NOTE"
  | "DEBIT_NOTE"
  | "JOURNAL"
  | "PURCHASE_ORDER"
  | "PURCHASE_REQUISITION";

export interface ParsedInvoiceItem {
  description: string;
  hsnCode: string;
  qty: number;
  unit: string;
  altQty?: number;
  altUnit?: string;
  rate: number;
  gstRate: number;
  taxableAmount?: number;
  taxAmount?: number;
  lineTotal?: number;
}

export interface ParsedInvoiceEntityMatch {
  matchedEntityId: string;
  matchedEntityName: string;
  role: "ISSUER_SELLER" | "RECIPIENT_BUYER" | "UNRELATED";
  reason: string;
  label: string;
  ownershipMismatch: boolean;
  ownershipStatus?: "OWNED" | "SIBLING_MISMATCH" | "FOREIGN_UNRELATED" | "UNVERIFIED_MISSING_IDENTITY";
  shouldProcess?: boolean;
  recommendedVoucherType: DetectedVoucherType;
}

export type DetectedInvoiceLayoutFormat =
  | "TALLY_BOXED"
  | "MYBILLBOOK_MODERN"
  | "ZOHO_SAAS"
  | "THERMAL_POS"
  | "EXPORT_COMMERCIAL"
  | "HANDWRITTEN_BILLBOOK"
  | "EXCEL_REGISTER"
  | "GENERIC_GST";

export type DetectedDocumentCategory =
  | "TAX_INVOICE"
  | "CREDIT_DEBIT_NOTE"
  | "PURCHASE_ORDER"
  | "PURCHASE_REQUISITION"
  | "JOURNAL_SERVICE"
  | "EWAY_BILL_ONLY"
  | "CUSTOMS_BOE"
  | "LEDGER_STATEMENT"
  | "TRACKING_SHEET"
  | "QUOTATION_ESTIMATE"
  | "GST_CERTIFICATE";

export interface ParsedBatchInvoice {
  id: string;
  sourceFileName: string;
  pageRange: string;
  voucherType: DetectedVoucherType;
  docCategory?: DetectedDocumentCategory;
  detectedLayoutFormat?: DetectedInvoiceLayoutFormat;
  pageNumber?: number;
  isContinuationPage?: boolean;
  originalInvoiceNo?: string;
  originalInvoiceDate?: string;
  irnNo?: string;
  irnAckNo?: string;
  irnAckDate?: string;
  partyName: string;
  partyGstin: string;
  partyPan: string;
  sellerGstin: string;
  sellerName?: string;
  buyerName?: string;
  buyerGstin?: string;
  headerLines?: string[];
  invoiceNo: string;
  invoiceDate: string; // YYYY-MM-DD
  dueDate?: string;
  serviceFromDate?: string;
  serviceToDate?: string;
  placeOfSupply?: string;
  vehicleNo?: string;
  ewayBillNo?: string;
  ewayDate?: string;
  ewayValidUntil?: string;
  transporterId?: string;
  transporterName?: string;
  transMode?: string;
  distanceKm?: number;
  taxableAmount: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  gstAmount: number;
  freightAmount: number;
  roundOff: number;
  grandTotal: number;
  items: ParsedInvoiceItem[];
  confidencePct: number;
  isHandwrittenOrScanned: boolean;
  isDuplicate: boolean;
  duplicateReason?: string;
  contentHash?: string;
  gstComplianceFlags: string[];
  rawSnippet: string;
  entityMatch?: ParsedInvoiceEntityMatch | null;
  archiveId?: string | null;
  partyVerification?: {
    status:
      | "VERIFIED_GSTIN_DB"
      | "VERIFIED_GSTIN_CACHE"
      | "VERIFIED_GSTIN_API"
      | "VERIFIED_ENTITY_DB"
      | "VERIFIED_PARTY_NAME_DB"
      | "CHECKSUM_VALID_OFFLINE"
      | "INVALID_GSTIN"
      | "UNVERIFIED_NO_GSTIN"
      | "CREATE_NEW_PARTY";
    matchedPartyId?: string | null;
    matchedPartyName?: string;
    matchedPartyGstin?: string;
    matchScore?: number;
    legalName?: string;
    tradeName?: string;
    address?: string;
    stateName?: string;
    stateCode?: string;
    pincode?: string;
    note?: string;
  } | null;
  itemVerificationPlan?: Array<{
    lineIndex: number;
    rawDescription: string;
    hsnCode: string;
    qty: number;
    unit: string;
    rate: number;
    gstRate: number;
    matchedMasterItemId: string | null;
    matchedMasterItemName: string;
    matchedTallyOriginalName?: string;
    matchedMasterUnit: string;
    matchedMasterHsn: string;
    confidence: number;
    method: "EXACT" | "ALIAS_MEMORY" | "CODE_STRIPPED" | "SEMANTIC_FUZZY" | "AI_OLLAMA" | "NEW_ITEM";
    reviewStatus: "AUTO_LOCKED" | "NEEDS_VERIFY" | "CREATE_NEW";
    reason: string;
    hsnDescription?: string;
    hsnNameCheck?: "VERIFIED" | "CHECK_HSN_NAME" | "UNKNOWN_HSN";
  }>;
  gstinStateCheck?: {
    sellerStateCode: string;
    buyerStateCode: string;
    isInterState: boolean;
    supplierTaxMismatch: boolean;
    note?: string;
  } | null;
}

const GSTIN_RE = /\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/g;
const PAN_RE = /\b([A-Z]{5}[0-9]{4}[A-Z])\b/;

function repairOcrGstinCandidate(rawCompact: string): string {
  const c = rawCompact.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (c.length !== 15) return "";
  if (verifyGstinChecksum(c)) return c;
  // Repair common Tesseract/PDF OCR confusions strictly position-by-position
  const chars = c.split("");
  const toDigit = (ch: string) =>
    ch === "O" || ch === "Q" || ch === "D" ? "0" : ch === "I" || ch === "L" ? "1" : ch === "Z" ? "2" : ch === "S" ? "5" : ch === "B" ? "8" : ch;
  const toAlpha = (ch: string) =>
    ch === "0" ? "O" : ch === "1" ? "I" : ch === "2" ? "Z" : ch === "5" ? "S" : ch === "8" ? "B" : ch;
  // Positions 0-1: state digits
  chars[0] = toDigit(chars[0]);
  chars[1] = toDigit(chars[1]);
  // Positions 2-6: PAN alpha
  for (let i = 2; i <= 6; i++) chars[i] = toAlpha(chars[i]);
  // Positions 7-10: PAN digits
  for (let i = 7; i <= 10; i++) chars[i] = toDigit(chars[i]);
  // Position 11: PAN check alpha
  chars[11] = toAlpha(chars[11]);
  // Position 13: ALWAYS 'Z' in Indian GSTIN (commonly misread as '2')
  if (chars[13] === "2") chars[13] = "Z";
  const repaired = chars.join("");
  if (verifyGstinChecksum(repaired)) return repaired;
  // Try unambiguous single-char OCR-confusion repair on PAN/entity body (pos 2..12) BEFORE ever trusting a damaged check digit.
  // E.g. Tesseract often reads 'I' <-> 'L' inside the 5-letter PAN prefix.
  const BODY_CONFUSIONS: Record<string, string[]> = {
    I: ["L"], L: ["I"], O: ["Q", "D"], D: ["O"], Q: ["O"],
    B: ["P", "R"], P: ["B", "R"], R: ["B", "P"],
    U: ["V"], V: ["U"], G: ["C"], C: ["G"], M: ["N"], N: ["M"],
    "0": ["8", "6", "9"], "8": ["0", "6", "9"], "1": ["7"], "7": ["1"],
    "5": ["6"], "6": ["5", "8"], "2": ["7"],
  };
  const bodyMatches: string[] = [];
  for (let i = 2; i <= 12; i++) {
    const alts = BODY_CONFUSIONS[chars[i]];
    if (!alts) continue;
    for (const alt of alts) {
      const next = chars.slice();
      next[i] = alt;
      const cand = next.join("");
      if (/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(cand) && verifyGstinChecksum(cand)) {
        bodyMatches.push(cand);
      }
    }
  }
  if (bodyMatches.length === 1) return bodyMatches[0];
  // Check strict structural pattern even if OCR damaged check digit (still flagged invalid checksum later!)
  if (/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(repaired)) {
    return repaired;
  }
  return "";
}

/**
 * Extracts GSTINs even when PDFs/OCR insert spaces inside the 15-character code
 * (e.g. NIC E-Way Bills: "07AA T FC737 7H1ZT", "07AXK PT666 7M1ZF", "07IGUPK761 1D1Z2")
 * or misread position-14 'Z' as '2' (e.g. "07AADCE6513E122").
 */
function parseIndianWordsAmount(text: string): number {
  const m = text.match(/Amount\s+Chargeable\s*\(in\s*words\)[\s\S]{0,120}?\b(?:INR|Rs\.?|Rupees)\s+([A-Za-z\s\-]+?)\s+Only\b/i);
  if (!m) return 0;
  const words = m[1]
    .toLowerCase()
    .replace(/[^a-z\s]/g, " ")
    .split(/\s+/)
    .filter((w) => w && w !== "and");
  const UNITS: Record<string, number> = {
    zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
    ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
    seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fourty: 40,
    fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  };
  let total = 0;
  let cur = 0;
  let matched = 0;
  let paise = 0;
  let inPaise = false;
  for (const w of words) {
    if (w === "paise" || w === "paisa") {
      paise = cur;
      cur = 0;
      inPaise = true;
      continue;
    }
    if (UNITS[w] !== undefined) {
      cur += UNITS[w];
      matched++;
    } else if (w === "hundred" || w === "hundered") {
      cur = (cur || 1) * 100;
      matched++;
    } else if (w === "thousand" || w === "thousend") {
      total += (cur || 1) * 1000;
      cur = 0;
      matched++;
    } else if (w === "lakh" || w === "lac" || w === "lakhs" || w === "lacs") {
      total += (cur || 1) * 100000;
      cur = 0;
      matched++;
    } else if (w === "crore" || w === "crores") {
      total += (cur || 1) * 10000000;
      cur = 0;
      matched++;
    }
  }
  if (matched === 0) return 0;
  const val = inPaise ? total + paise / 100 + cur / 100 : total + cur;
  return val > 0 && val < 10_000_000_000 ? round2(val) : 0;
}

function repairGstinWithStateCode(gstin: string, stateCode: string): string {
  const clean = (gstin || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (clean.length === 15 && verifyGstinChecksum(clean)) return clean;
  if (/^\d{2}$/.test(stateCode) && clean.length === 15) {
    const withState = stateCode + clean.slice(2);
    if (verifyGstinChecksum(withState)) return withState;
    const repaired = repairOcrGstinCandidate(withState);
    if (repaired && verifyGstinChecksum(repaired)) return repaired;
  }
  // If OCR accidentally inserted 1 duplicate letter/digit in a 16-char GSTIN on a labeled line,
  // accept deletion ONLY when Mod-36 checksum passes strictly (and state matches if provided).
  if (clean.length === 16) {
    for (let i = 0; i < 16; i++) {
      const cand = clean.slice(0, i) + clean.slice(i + 1);
      const stCand = /^\d{2}$/.test(stateCode) && cand.slice(0, 2) !== stateCode ? stateCode + cand.slice(2) : cand;
      if (verifyGstinChecksum(stCand)) return stCand;
    }
  }
  return clean;
}

export function extractAllGstinsRobust(text: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (g: string) => {
    const clean = repairOcrGstinCandidate(g);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  };

  for (const m of (text || "").matchAll(GSTIN_RE)) {
    push(m[1]);
  }
  // Scan GST-labeled lines with internal whitespace collapsed + optional adjacent State Code check
  const lines = (text || "").split(/\r?\n/);
  for (let li = 0; li < lines.length; li++) {
    const rawLine = lines[li];
    if (!/\b(?:gst|gstin|uin)\b/i.test(rawLine)) continue;
    const nextCtx = lines.slice(li, li + 3).join(" ");
    const stateCode = nextCtx.match(/\bCode\s*[:\-;]?\s*(\d{2})\b/i)?.[1] || "";
    const afterLabel = rawLine.replace(/^.*?\b(?:gstin\/?uin|gstin\s*of\s*(?:supplier|recipient)|gst\s*no\.?|gstin|gst)\s*[:\-+;>]*\s*/i, "");
    const beforeComma = afterLabel.split(/[,;|]/)[0] || afterLabel;
    const compact = beforeComma.replace(/[\s_]+/g, "").toUpperCase();
    // Try 16-char OCR-insertion deletion first when checksum passes strictly
    for (let i = 0; i <= compact.length - 16; i++) {
      const slice16 = compact.slice(i, i + 16);
      const fixed16 = repairGstinWithStateCode(slice16, stateCode);
      if (fixed16.length === 15 && verifyGstinChecksum(fixed16)) {
        push(fixed16);
        break;
      }
    }
    // Try exact 15-char sliding window to handle trailing text on same line
    for (let i = 0; i <= compact.length - 15; i++) {
      const slice = compact.slice(i, i + 15);
      if (/^[0-9OSBQ]{2}[A-Z0-9]{10}[1-9A-Z][Z2][A-Z0-9]$/.test(slice)) {
        const fixedState = repairGstinWithStateCode(slice, stateCode);
        const repaired = verifyGstinChecksum(fixedState) ? fixedState : repairOcrGstinCandidate(fixedState);
        if (repaired) {
          push(repaired);
          break;
        }
      }
    }
  }
  // Always prioritize Mod-36 checksum-valid GSTINs over OCR-corrupted duplicates on the same bill
  return out.sort((a, b) => Number(verifyGstinChecksum(b)) - Number(verifyGstinChecksum(a)));
}

function parseNum(raw: string | number | undefined | null): number {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  const cleaned = String(raw ?? "")
    .replace(/[₹,\s]/g, "")
    .replace(/\/-$/, "")
    .trim();
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function round2(n: number): number {
  return Number((Number.isFinite(n) ? n : 0).toFixed(2));
}

function todayIstIso(): string {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}

function isValidUtcIso(yy: number, mm: number, dd: number): boolean {
  if (yy < 1990 || yy > 2100 || mm < 1 || mm > 12 || dd < 1 || dd > 31) return false;
  const d = new Date(Date.UTC(yy, mm - 1, dd));
  return d.getUTCFullYear() === yy && d.getUTCMonth() === mm - 1 && d.getUTCDate() === dd;
}

export function normalizeInvoiceDate(raw: string | undefined | null): string {
  const s = String(raw ?? "").trim();
  if (!s) return todayIstIso();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [, yy, mm, dd] = s.match(/^(\d{4})-(\d{2})-(\d{2})$/)!;
    if (isValidUtcIso(Number(yy), Number(mm), Number(dd))) {
      return s;
    }
    return todayIstIso();
  }
  // Excel serial date (days since 1899-12-30)
  if (/^\d{5}$/.test(s)) {
    const serial = Number(s);
    if (serial > 30000 && serial < 70000) {
      const dt = new Date(Date.UTC(1899, 11, 30) + serial * 86400000);
      return dt.toISOString().slice(0, 10);
    }
  }
  const dmy = s.match(/^(\d{1,2})[-/\.](\d{1,2})[-/\.](\d{2,4})$/);
  if (dmy) {
    const ddNum = Number(dmy[1]);
    const mmNum = Number(dmy[2]);
    const yyNum = Number(dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3]);
    if (isValidUtcIso(yyNum, mmNum, ddNum)) {
      return `${yyNum}-${String(mmNum).padStart(2, "0")}-${String(ddNum).padStart(2, "0")}`;
    }
  }
  const monthMap: Record<string, string> = {
    jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06",
    jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12",
  };
  const dMonY = s.match(/^(\d{1,2})[-/\s]([A-Za-z]{3})[a-z]*[-/\s](\d{2,4})$/);
  if (dMonY) {
    const m = monthMap[dMonY[2].toLowerCase()];
    if (m) {
      const da = Number(dMonY[1]);
      const yyNum = Number(dMonY[3].length === 2 ? `20${dMonY[3]}` : dMonY[3]);
      if (isValidUtcIso(yyNum, Number(m), da)) {
        return `${yyNum}-${m}-${String(da).padStart(2, "0")}`;
      }
    }
  }
  return todayIstIso();
}

const INV_NO_STOPWORDS =
  /^(date|dated|due|party|bill|ship|to|gstin|pan|vehicle|eway|place|original|duplicate|triplicate|copy|for|recipient|transporter|supplier|tax|invoice|details|summary|total|no|num|number|mode|terms|ref|reference|order|buyers|buyer|seller|state|code|ack|irn|hsn|sac|amount|qty|quantity|rate|page|of|cash|credit|debit|rs|inr)$/i;

function isPlausibleInvoiceNo(candidate: string): boolean {
  const c = candidate.trim().replace(/^[#:\-.]+/, "").replace(/[,;:.]+$/, "");
  if (!c || c.length < 1 || c.length > 32) return false;
  if (INV_NO_STOPWORDS.test(c)) return false;
  // Must contain at least one digit (avoids matching words like "DATED", "INVOICE", "TERMS")
  if (!/\d/.test(c)) return false;
  // Avoid matching standalone pure calendar dates (DD-MM-YYYY where MM<=12 & DD<=31),
  // while ALLOWING Indian FY invoice numbers like "26-27/1420", "26-27/1956", "25-26/8141"!
  const dateLikeM = c.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (dateLikeM && Number(dateLikeM[1]) >= 1 && Number(dateLikeM[1]) <= 31 && Number(dateLikeM[2]) >= 1 && Number(dateLikeM[2]) <= 12) {
    return false;
  }
  if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(c)) return false;
  if (/^\d{1,2}[-/.][A-Za-z]{3,9}[-/.]\d{2,4}$/i.test(c)) return false;
  // Avoid matching numbered section headings ("2.Transaction", "1.e-Invoice")
  if (/^\d{1,2}\.[A-Za-z]{3,}/i.test(c)) return false;
  // Avoid matching 15-char GSTIN, IRN hashes, 12-digit E-Way bill numbers, state codes ("07-Delhi"), or 10-digit phone numbers
  if (/^[0-9]{2}-[A-Za-z]{3,}$/i.test(c)) return false;
  if (/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i.test(c)) return false;
  if (/^[0-9a-f]{20,}$/i.test(c)) return false;
  if (/^\d{10,16}$/.test(c)) return false;
  return /^[A-Z0-9][A-Z0-9/\-_.]*$/i.test(c);
}

function isStandaloneEwayBillText(text: string, sourceFileName = ""): boolean {
  const head = (text || "").slice(0, 1200);
  if (
    /\b(?:TAX\s+INVOICE|BILL\s+OF\s+SUPPLY|CREDIT\s+NOTE|DEBIT\s+NOTE)\b/i.test(head) &&
    /\b(?:Amount\s+Chargeable|Sl\s+Description|Buyer\s*\(Bill\s*to\)|HSN\/SAC\s+Total|Description\s+of\s+Goods)\b/i.test(text)
  ) {
    return false;
  }
  if (
    /\b1\.\s*e-?\s*W\s*a\s*y\s*Bill\s*Details\b|\be-?\s*W\s*a\s*y\s*Bill\s*System\b|\b2\.\s*Address\s*Details\b|(?:\bPart\s*-\s*A\b[\s\S]{0,400}\bGSTIN\s+of\s+Supplier\b)|(?:\be-?\s*W\s*a\s*y\s*Bill\s*No\s*[:\-])|\bDoc\s+Details\b[\s\S]{0,200}\bTransporter\b/i.test(
      text
    )
  ) {
    return true;
  }
  // Scanned NIC E-Way Bills where OCR garbled "e-Way Bill" heading slightly
  if (
    sourceFileName &&
    /(?:^|[\s_\-])e[\s\-]*way(?:\s*bill)?(?:[\s_\-\.]|$)/i.test(sourceFileName) &&
    !/\btax\s+invoice\b|\bamount\s+chargeable\b/i.test(text || "")
  ) {
    return true;
  }
  return false;
}

function isCustomsBoeText(text: string): boolean {
  const upper = (text || "").toUpperCase();
  const hits = [
    /\bBILL\s+OF\s+ENTRY\b/.test(upper),
    /\bICEGATE\b/.test(upper),
    /\bPORT\s+CODE\b/.test(upper),
    /\bASSESSABLE\s+VALUE\b|\bASS\.?\s*VALUE\b/.test(upper),
    /\bBE\s*NO\b|\bB\/E\s*NO\b/.test(upper),
    /\bCTH\b|\bCETH\b/.test(upper),
    /\bBCD\b/.test(upper) && /\bSWS\b/.test(upper),
  ].filter(Boolean).length;
  return hits >= 3;
}

function isGstRegistrationCertText(text: string): boolean {
  return /\bFORM\s+GST\s+REG[-\s]*06\b|\bRegistration\s+Certificate\b[\s\S]{0,260}\bRegistration\s+Number\b/i.test(text || "");
}

function isQuotationEstimateText(text: string): boolean {
  const head = (text || "").slice(0, 1400);
  if (/\bTAX\s+INVOICE\b/i.test(head) && !/\bPROFORMA\b/i.test(head)) return false;
  return /\b(?:ESTIMATE\s*[,/]\s*QUOTATION|QUOTATION|PROFORMA\s+INVOICE|REVISE(?:D)?\s+QUOTATION|COSTING\s+DETAILS)\b/i.test(head);
}

function isPartyLedgerStatementText(text: string): boolean {
  const head = (text || "").slice(0, 2200);
  if (/\b(?:TAX\s+INVOICE|CREDIT\s+NOTE\s*NO|DEBIT\s+NOTE\s*NO|BILL\s+OF\s+ENTRY|e-?\s*W\s*a\s*y\s*Bill\s*No|HSN\/SAC\s+Quantity|Description\s+of\s+Goods)\b/i.test(head)) {
    return false;
  }
  const hasLedgerMarker = /\b(?:Ledger\s+Account|Ledger\s+Vouchers|Statement\s+of\s+Accounts?|Account\s+Statement|Sundry\s+Creditors|Sundry\s+Debtors|Account\s+Ledger)\b/i.test(text);
  const hasBalMarker = /\b(?:Opening\s+Balance|Closing\s+Balance|Vch\s+Type|Carried\s+Over|Brought\s+Forward|YOU\s+GAVE|YOU\s+GOT)\b/i.test(text);
  const hasDrCrCols = /\bDebit\b/i.test(text) && /\bCredit\b/i.test(text);
  return (hasLedgerMarker && (hasBalMarker || hasDrCrCols)) || (hasBalMarker && hasDrCrCols && /\bParticulars\b/i.test(text));
}

function extractEwayBillFields(text: string): {
  docNo: string;
  docDate: string;
  sellerGstin: string;
  sellerName: string;
  buyerGstin: string;
  buyerName: string;
  ewayBillNo: string;
  ewayDate: string;
  ewayValidUntil: string;
  vehicleNo: string;
  transporterId: string;
  transporterName: string;
  transMode: string;
  distanceKm: number;
  valueOfGoods: number;
  hsnCode: string;
} {
  const ewbNoM = text.match(/e-?\s*W\s*a\s*y\s*Bill\s*No\.?\s*[:\-]?\s*([0-9][0-9\s]{10,18})/i);
  const ewayBillNo = (ewbNoM?.[1] || "").replace(/\D/g, "").slice(0, 12);
  const ewbDateM = text.match(/(?:e-?\s*Way\s*Bill\s*Date|Generated\s*Date|EWB\s*Date)\s*[:\-]?\s*(\d{1,2}[-/][A-Za-z0-9]{2,3}[-/]\d{2,4})/i);
  const ewayDate = ewbDateM ? normalizeInvoiceDate(ewbDateM[1]) : "";
  const validM = text.match(/(?:Valid\s*Upto|Valid\s*Until|Validity)\s*[:\-]?\s*(\d{1,2}[-/][A-Za-z0-9]{2,3}[-/]\d{2,4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?(?:\s*[AP]M)?)?)/i);
  const ewayValidUntil = validM ? validM[1].trim() : "";
  const transIdM = text.match(/Transporter\s*ID\s*[:\-]?\s*([0-9A-Z]{10,15})/i);
  const transporterId = transIdM ? transIdM[1].trim().toUpperCase() : "";
  const transNameM = text.match(/Transporter\s*Name\s*[:\-]?\s*([^\r\n,|]{2,80})/i);
  const transporterName = transNameM ? cleanEwbNameInline(transNameM[1]) : "";
  const modeM = text.match(/(?:Mode\s*of\s*Transport|Transport\s*Mode|\bMode\b)\s*[:\-]?\s*(Road|Rail|Air|Ship)/i);
  const transMode = modeM ? modeM[1].charAt(0).toUpperCase() + modeM[1].slice(1).toLowerCase() : "";
  const distM = text.match(/(?:Approx\.?\s*)?Distance\s*(?:\(in\s*KM\)|km)?\s*[:\-]?\s*(\d{1,5})\s*(?:km)?/i);
  const distanceKm = distM ? Number(distM[1]) : 0;
  function cleanEwbNameInline(s: string) {
    return s.replace(/\s{2,}/g, " ").trim();
  }
  const docNoM =
    text.match(/Document\s+No\.?\s*[:\-]?\s*([A-Z0-9][A-Z0-9/\-_]{1,31})/i) ||
    text.match(/Doc\s+No\.?\s*[:\-]\s*(?:Tax\s*Invoice|Invoice|Bill|Credit\s*Note|Debit\s*Note|Challan)?\s*[-–:]?\s*([A-Z0-9][A-Z0-9/\-_]{1,31})/i);
  const docNo = docNoM && isPlausibleInvoiceNo(docNoM[1]) ? docNoM[1].trim() : "";
  const docDtM = text.match(/(?:Document\s+Date|Doc\s+Date|^Date\s*:)\s*[:\-]?\s*(\d{1,2}[-/][A-Za-z0-9]{2,3}[-/]\d{2,4})/im);
  const docDate = docDtM ? normalizeInvoiceDate(docDtM[1]) : "";

  const cleanEwbName = (s: string) =>
    s
      .replace(/^\s*,\s*/, "")
      .replace(/\s{2,}/g, " ")
      .replace(/\b([A-Z])\s+(?=[A-Z]{2,}\b)/g, "$1")
      .trim();

  const supLine = text.match(/GSTIN\s+of\s+Supplier\s+([^\r\n]+)/i)?.[1] || "";
  const recLine = text.match(/GSTIN\s+of\s+Recipient\s+([^\r\n]+)/i)?.[1] || "";
  const supGstins = extractAllGstinsRobust(supLine ? `GSTIN ${supLine}` : "");
  const recGstins = extractAllGstinsRobust(recLine ? `GSTIN ${recLine}` : "");
  const sellerName = supLine.includes(",") ? cleanEwbName(supLine.split(",").slice(1).join(",")) : "";
  const buyerName = recLine.includes(",") ? cleanEwbName(recLine.split(",").slice(1).join(",")) : "";

  const vehM = text.match(/\b([A-Z]{2}\s*\d{1,2}\s*[A-Z]{1,3}\s*\d{4})\b/);
  const vehicleNo = vehM ? vehM[1].replace(/\s+/g, "").toUpperCase() : "";
  const valM = text.match(/Value\s+of\s+Goods\s+([\d,]+(?:\.\d{1,2})?)/i);
  const valueOfGoods = valM ? parseNum(valM[1]) : 0;
  const hsnM = text.match(/HSN\s+Code\s+(\d{4,8})\b/i);
  const hsnCode = hsnM?.[1] || "";

  // Fallback for "2. Address Details / From ... To" NIC E-Way PDF format
  const fallbackGstins = extractAllGstinsRobust(text);
  const sellerGstin = supGstins[0] || fallbackGstins[0] || "";
  const buyerGstin = recGstins[0] || fallbackGstins.find((g) => g !== sellerGstin) || "";

  return { docNo, docDate, sellerGstin, sellerName, buyerGstin, buyerName, ewayBillNo, ewayDate, ewayValidUntil, vehicleNo, transporterId, transporterName, transMode, distanceKm, valueOfGoods, hsnCode };
}

function quickExtractInvoiceNo(text: string): string {
  // 0a. E-Way Bill Document Details ("Document No.   CI/15/25-26", "Doc No. : Tax Invoice - ASAT/25-26/137")
  const ewbDocM = text.match(/(?:Document\s+Details|Doc\s+No\.?)\s*[:\-]\s*(?:Tax\s*Invoice|Invoice|Bill|Credit\s*Note|Debit\s*Note|Delivery\s*Challan|Challan)\s*[-–:]\s*([A-Z0-9][A-Z0-9/\-_.]{0,31}?)(?:\s*[-–]\s*\d{1,2}[\/\-]\d{1,2}[\/\-]20\d{2}|\s|$|\r?\n)/i);
  if (ewbDocM && isPlausibleInvoiceNo(ewbDocM[1])) return ewbDocM[1].trim();
  const ewbDocNoLine = text.match(/(?:^|\r?\n)\s*Document\s+No\.?\s*[:\-]?\s+([A-Z0-9][A-Z0-9/\-_.]{1,31})/i);
  if (ewbDocNoLine && isPlausibleInvoiceNo(ewbDocNoLine[1])) return ewbDocNoLine[1].trim();

  // 0a-CN. Explicit Credit Note No. / Debit Note No. ALWAYS beats Original Invoice No. (pick right column when beside seller address!)
  const cnHdrIdx = text.search(/\b(?:Credit\s*Note|Debit\s*Note)\s*No\.?/i);
  if (cnHdrIdx >= 0) {
    const cnInline = text.slice(cnHdrIdx, cnHdrIdx + 80).match(/\b(?:Credit\s*Note|Debit\s*Note)\s*No\.?\s*[:\-#]\s*([A-Z0-9][A-Z0-9/\-_]{0,31})\b/i);
    if (cnInline && isPlausibleInvoiceNo(cnInline[1]) && !/^20\d{2}$/.test(cnInline[1])) {
      return cnInline[1].trim();
    }
    const cnWin = text.slice(cnHdrIdx, cnHdrIdx + 360).split(/\r?\n/).slice(1, 5);
    for (const wl of cnWin) {
      const cols = wl.split(/\s{2,}/).map((s) => s.trim()).filter(Boolean);
      const candCols = cols.length >= 2 ? cols.slice(1) : cols;
      const first = (candCols[0] || "").split(/\s+/)[0] || "";
      if (isPlausibleInvoiceNo(first) && !/^20\d{2}$/.test(first) && (cols.length >= 2 || /\d{1,2}[-/][A-Za-z0-9]{2,3}[-/]\d{2,4}/.test(wl) || /^[A-Z0-9/\-_]+$/.test(wl.trim()))) {
        return first.trim();
      }
    }
  }

  // 0b. Explicit "Supplier Invoice No. & Date. CI/14/25-26 dt. 24-Apr-25" ALWAYS beats internal Tally voucher no.!
  const supInvM = text.match(/Supplier\s+Inv(?:oice)?\s*No\.?\s*(?:&|and)?\s*Date\.?[\s\S]{0,140}?\b([A-Z0-9][A-Z0-9/\-_]{1,28})\s+dt\.?\s+\d{1,2}[-/][A-Za-z0-9]{2,3}[-/]\d{2,4}/i);
  if (supInvM && isPlausibleInvoiceNo(supInvM[1])) return supInvM[1].trim();

  // 0c. Tally boxed e-Invoice layout: "Invoice No." / "Credit Note No." / "Debit Note No."
  const refDtM = text.match(/Reference\s+No\.?\s*&?\s*Date\.?[\s\S]{0,120}?\b([A-Z0-9][A-Z0-9/\-_]{1,28})\s+dt\.?\s+\d{1,2}[-/][A-Za-z0-9]{2,3}[-/]\d{2,4}/i);
  if (refDtM && isPlausibleInvoiceNo(refDtM[1])) return refDtM[1].trim();

  // 0d. Compact no-space labels from OCR/PDF exports ("InvoiceNo\n342800800" or OCR "Invoke No.")
  const compactInvNo = text.match(/(?:^|\r?\n)[\s|•'"_=\-~]{0,4}(?:Tax\s*)?(?:Invo(?:ice|ke|lce)|Inv|Bill|Credit\s*Note|Debit\s*Note)\s*No\.?\s*[:\-]?\s*\r?\n\s*[:\-]?\s*([A-Z0-9][A-Z0-9/\-_]{0,31})(?:\s|$)/i);
  if (compactInvNo && isPlausibleInvoiceNo(compactInvNo[1])) {
    return compactInvNo[1].trim();
  }

  // 0e. OCR-spaced FY invoice number (e.g. "NTI 7160 26-27" where thin diagonal '/' became spaces)
  const spacedFyM = text.match(/\b([A-Z]{2,6})\s+(\d{2,6})\s+(\d{2}-\d{2})\b/);
  if (spacedFyM) {
    const joined = `${spacedFyM[1]}/${spacedFyM[2]}/${spacedFyM[3]}`;
    if (isPlausibleInvoiceNo(joined)) return joined;
  }

  const tallyHdrIdx = text.search(/\b(?:Invo(?:ice|ke|lce)\s*No\.?|InvoiceNo\.?|Credit\s*Note\s*No\.?|Debit\s*Note\s*No\.?|Voucher\s*No\.?)\b/i);
  if (tallyHdrIdx >= 0) {
    const winLines = text.slice(tallyHdrIdx, tallyHdrIdx + 900).split(/\r?\n/).slice(1, 8);
    for (const wl of winLines) {
      // Check explicit FY slash token anywhere on the line first (also matches "26-27/1420", "26-27/1956", "26-27/1030"!)
      const fyTok = wl.match(/\b([A-Z0-9]{2,8}\/\d{2}-\d{2}\/[A-Z0-9]{1,10}|\d{4}-\d{2}\/[A-Z0-9]{1,10}|\d{2}-\d{2}\/\d{1,6}|[A-Z]{2,5}\/\d{1,5}\/\d{2}-\d{2})\b/);
      if (fyTok && isPlausibleInvoiceNo(fyTok[1])) {
        return fyTok[1].trim();
      }
      // Check middle/right column tokens (after 2+ spaces) first to avoid street numbers,
      // AND allow clean left-column invoice numbers like "TC/64   16/11/2026" when accompanied by a date column!
      const cols = wl.split(/\s{2,}/).map((s) => s.trim()).filter(Boolean);
      const rightCols = cols.length >= 2 ? cols.slice(1) : cols;
      for (const col of rightCols) {
        const firstTok = col.split(/\s+/)[0] || "";
        if (/[\/\-]/.test(firstTok) && isPlausibleInvoiceNo(firstTok)) {
          return firstTok.trim();
        }
      }
      if (cols.length >= 2) {
        const leftTok = (cols[0] || "").split(/\s+/)[0] || "";
        if (/^[A-Z]{1,6}[\/\-]\d{1,6}(?:[\/\-][A-Z0-9]{1,8})?$/i.test(leftTok) && isPlausibleInvoiceNo(leftTok)) {
          return leftTok.trim();
        }
      }
      // Also accept plain numeric invoice/CN number (e.g. "22   19-Aug-25", "1250   27-Aug-26", "3   31-Oct-25") in right columns
      if (rightCols.length >= 1) {
        const plainNumTok = rightCols.find((c) => /^\d{1,7}$/.test(c.split(/\s+/)[0] || "") && !/^20\d{2}$/.test(c.split(/\s+/)[0] || ""));
        if (plainNumTok && /\d{1,2}[-/][A-Za-z0-9]{2,3}[-/]\d{2,4}/.test(wl)) {
          return plainNumTok.split(/\s+/)[0].trim();
        }
      }
      // Tally wrapped address + Invoice No. + [optional 12-digit E-Way Bill No.] + Dated on same line
      // e.g. "17TH floor, Flat 1716 ... sec A1-A4, 374 731703270893 28-Dec-26"
      //   or "GROUND FLOOR, KH. NO. 76 BACK 34 26-Nov-25"
      //   or "... JJ COLONY 106     3-Oct-23"
      const tallyAddrEwbDateM = wl.match(
        /\s+([A-Z0-9][A-Z0-9/\-_]{0,24})(?:\s+\d{12})?\s+\d{1,2}[-/][A-Za-z0-9]{2,3}[-/]\d{2,4}\s*$/i
      );
      if (
        tallyAddrEwbDateM &&
        !/^(?:19|20)\d{2}$/.test(tallyAddrEwbDateM[1]) &&
        !/^\d{6}$/.test(tallyAddrEwbDateM[1]) &&
        isPlausibleInvoiceNo(tallyAddrEwbDateM[1])
      ) {
        return tallyAddrEwbDateM[1].trim();
      }
      if (cols.length >= 2 && /\d{1,2}[-/][A-Za-z0-9]{2,3}[-/]\d{2,4}/.test(rightCols[rightCols.length - 1] || "")) {
        const leftTailM = (cols[0] || "").match(/\s+([A-Z0-9][A-Z0-9/\-_]{0,18})$/i);
        if (leftTailM && /\d/.test(leftTailM[1]) && !/^(?:19|20)\d{2}$/.test(leftTailM[1]) && !/^\d{6}$/.test(leftTailM[1]) && isPlausibleInvoiceNo(leftTailM[1])) {
          return leftTailM[1].trim();
        }
      }
      const dtInline = wl.match(/\b([A-Z0-9][A-Z0-9/\-_]{1,28})\s+dt\.?\s+\d/i);
      if (dtInline && isPlausibleInvoiceNo(dtInline[1])) return dtInline[1].trim();
    }
  }

  // 0f. Explicit inline "Invoice No.: VALUE" anywhere BEFORE sanitizing lines that share a row with GSTIN/Phone/State!
  const explicitInlineInvM = text.match(
    /(?<!shipping\s+)(?<!e-?way\s+)(?<!original\s+)\b(?:Tax\s+)?Invo(?:ice|ke|lce)\s*(?:No\.?|Num\.?|Number|#)\s*[:\-]\s*([A-Z0-9][A-Z0-9/\-_.]{0,31})(?=\s|$|\r?\n|,|\|)/i
  );
  if (explicitInlineInvM && isPlausibleInvoiceNo(explicitInlineInvM[1]) && !/^(?:date|dated|dt|ack|irn|eway)$/i.test(explicitInlineInvM[1])) {
    return explicitInlineInvM[1].trim();
  }

  // Strip e-Way Bill No. / Ack No. / IRN / State Code / Type of Invoice lines before generic invoice-no regexes
  const sanitized = text.replace(
    /^.*(?:type\s*of\s*invoice|e-?\s*w\s*a\s*y\s*bill\s*no|ack\s*no|acknowledgement\s*no|irn\s*[:\-]|shipping\s*bill|state\s*name|phone|mob(?:ile)?|tel|gstin|cin|pan\s*no|cb\s*code|iec\/br|original\s+invoice\s+no).*$/gim,
    ""
  );

  const patterns: RegExp[] = [
    // 1. Standard inline: "Invoice No.: ABC/26-27/042", "Tax Inv # 095", "Supplier Inv No: 123"
    /(?<!shipping\s+)(?<!e-?way\s+)(?<!type\s+of\s+)\b(?:supplier\s+inv(?:oice)?|tax\s+invoice|tax\s+inv\.?|invoice|inv\.?|bill|cash\s*memo|credit\s*note|debit\s*note|vch\.?|voucher|doc\.?|ref\.?|memo|challan)(?:\s*\/\s*(?:bill|inv\.?|ref\.?))?\s*(?:no\.?|num\.?|number|#|id)?\s*[:\-.#]\s*([A-Z0-9][A-Z0-9/\-_.]{0,31})/gi,
    // 2. Inline without colon: "Invoice No 706", "Bill No 917", "Credit Note No 3"
    /(?<!shipping\s+)(?<!e-?way\s+)\b(?:invoice|inv\.?|bill|credit\s*note|debit\s*note|vch\.?|voucher|doc\.?|supplier\s+ref\.?|challan)\s*(?:no\.?|num\.?|number|#)\s+([A-Z0-9][A-Z0-9/\-_.]{0,31})/gi,
    // 3. Stacked table header: "Invoice No.   Dated\n   INV/26-27/0042   12-Dec-2026"
    /\b(?:invoice|inv\.?|bill|credit\s*note|debit\s*note|vch\.?|voucher|doc\.?)\s*(?:no\.?|num\.?|number|#)?[^\r\n]{0,50}\r?\n\s*([A-Z0-9][A-Z0-9/\-_.]{0,31})/gi,
    // 4. Label followed by 1 skipped line then value
    /\b(?:invoice|inv\.?|bill)\s*(?:no\.?|number|#)\s*[:\-.]?\s*\r?\n[^\r\n]{0,50}\r?\n\s*([A-Z0-9][A-Z0-9/\-_.]{0,31})/gi,
    // 5. Prefix slash/hyphen pattern with optional FY ("UKC/25-26/85", "CI/15/25-26", "NTI/5236/26-27")
    /\b((?:[A-Z]{2,5}\/\d{1,5}\/\d{2}-\d{2}|[A-Z]{2,5}\/\d{2}-\d{2}\/\d{1,5}|INV|SI|TAX|SL|SALE|BILL|TI|CN|DN|GST|EX|EXP|RET|PUR|PO|SO|DC|FY\d{2}|20\d{2}-\d{2}|\d{2}-\d{2})[/\-_][A-Z0-9/\-_.]{1,24})/gi,
    /\b([A-Z]{2,6}\/\d{2}-\d{2}\/[A-Z0-9]{1,10})\b/g,
  ];

  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(sanitized)) !== null) {
      const cand = (m[1] || "").trim().replace(/^[#:\-.]+/, "").replace(/[,;:.]+$/, "");
      if (isPlausibleInvoiceNo(cand)) {
        return cand;
      }
    }
  }

  // 6. Excel/key-value line fallback
  const kvMatch = sanitized.match(/(?:invoice|inv|bill)[\s_]*(?:no|num|number)[\t|:]+\s*([A-Z0-9][A-Z0-9/\-_.]{0,31})/i);
  if (kvMatch && isPlausibleInvoiceNo(kvMatch[1])) {
    return kvMatch[1].trim();
  }

  return "";
}

function detectVoucherType(
  text: string,
  sellerGstin: string,
  buyerGstin: string,
  entityGstin?: string,
  voucherTypeHint?: string
): DetectedVoucherType {
  const upper = text.toUpperCase();
  if (/\b(CREDIT\s*NOTE|SALES\s*RETURN|CDNR)\b/.test(upper)) return "CREDIT_NOTE";
  if (/\b(DEBIT\s*NOTE|PURCHASE\s*RETURN)\b/.test(upper)) return "DEBIT_NOTE";
  if (/\b(PURCHASE\s*REQUISITION|PURCHASE\s*REQUIREMENT|MATERIAL\s*INDENT)\b/.test(upper)) return "PURCHASE_REQUISITION";
  if (/\b(PURCHASE\s*ORDER)\b/.test(upper) && !/\b(TAX\s*INVOICE|COMMERCIAL\s*INVOICE|BILL\s*OF\s*SUPPLY)\b/.test(upper)) return "PURCHASE_ORDER";
  if (/\b(JOURNAL\s*VOUCHER|SERVICE\s*INVOICE|CONSULTANCY\s*FEE|AUDIT\s*FEE|LEGAL\s*FEE|RETAINER\s*FEE)\b/.test(upper) && !/\b(QTY\.?|QUANTITY|HSN\s*NO)\b/.test(upper)) {
    return "JOURNAL";
  }

  const normEntity = (entityGstin || "").trim().toUpperCase();
  if (normEntity && normEntity.length === 15) {
    if (sellerGstin && sellerGstin === normEntity) return "SALES";
    if (buyerGstin && buyerGstin === normEntity) return "PURCHASE";
  }

  const hint = (voucherTypeHint || "").toUpperCase();
  if (
    hint === "SALES" ||
    hint === "PURCHASE" ||
    hint === "CREDIT_NOTE" ||
    hint === "DEBIT_NOTE" ||
    hint === "JOURNAL" ||
    hint === "PURCHASE_ORDER" ||
    hint === "PURCHASE_REQUISITION"
  ) {
    return hint;
  }

  if (/\b(ORIGINAL\s+FOR\s+RECIPIENT|BILL\s+TO|SHIP\s+TO|OUTWARD\s+SUPPLY)\b/.test(upper) && !/\b(SUPPLIER\s+INVOICE|PURCHASE\s+ORDER)\b/.test(upper)) {
    return "SALES";
  }
  return "PURCHASE";
}

const HEADER_NOISE_RE =
  /^(?:invoice|tax\s*invoice|bill\s*of\s*supply|retail\s*invoice|cash\s*memo|cash\s*bill|proforma\s*invoice|commercial\s*invoice|credit\s*note|debit\s*note|journal\s*voucher|sales\s*receipt|estimate|quotation|sold\s*to|bill(?:ed)?\s*to|ship\s*to|invoice\s*to|o?riginal\s*(?:copy|for\s*recipien\w*)|d?uplicate\s*(?:copy|for\s*transport\w*)|t?riplicate\s*(?:copy|for\s*suppl\w*)|e-?w\s*ay\s*bill|e-?invoice|p[\s\-]*invoice|irn\b|ack\s*no|ack\s*date|acknowledgement|unique\s*no|part\s*-\s*a|generated\s*by|valid\s*(?:from|upto|until)|government\s*of\s*india|form\s*gst|transport\b|terms\s*of\s*delivery|mode\/terms|delivery\s*note|reference\s*no|dispatch\s*doc|despatch\s*doc|dispatched\s*through|despatch\s*through|buyer'?s?\s*order|order\s*no|destination\b|station\b|credit\s*period|p\.?\s*o\.?\s*no|dt\.?\s+\d|type\s*of\s*invoice|page\s*\d+|no\.?\s*\d+|gstin\b|pan\b|cin\b|udyam\b|msme\b|mobile\b|mob\b|ph\.?\b|phone\b|tel\b|email\b|e-?mail\b|web\b|www\.|http|i?n?vo(?:ice|ke|lce)\s*no|t?a?vo(?:ice|ke)\s*no|inv\.?\s*no|bill\s*no|date\b|due\s*date|place\s*of\s*supply|reverse\s*charge|vehicle\b|e-?way\b|s\.?\s*no|sr\.?\s*no|no\.?\s*items)/i;

function isHexHashOrNoiseLine(l: string): boolean {
  const t = l.replace(/^[\s'"‘’“”`•|]+/, "").trim();
  if (!t || t.length < 3 || t.length > 90) return true;
  if (HEADER_NOISE_RE.test(t)) return true;
  if (/^[0-9\s\-/.,:₹]+$/.test(t)) return true;
  if (/^[0-9a-f\-]{12,}$/i.test(t)) return true;
  if (/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i.test(t)) return true;
  // Reject street/address lines mistaken as company names (e.g. "D-25, Sector-9, Noida-201301")
  if (/\b(?:sector[\s\-]*\d|plot\s*no|kh\.?\s*no|ground\s*floor|back\s*portion|village\s+|opp\.?\s*bank|railway\s*road|near\s+[a-z]+\s+bhawan)\b/i.test(t)) return true;
  if (/^[A-Z]?\-?\d{1,4}\s*[,/]\s*/.test(t) && /\b\d{6}\b/.test(t)) return true;
  if (/@/.test(t)) return true;
  return !/[A-Za-z]{2,}/.test(t);
}

function extractHeaderSellerBlock(text: string): {
  name: string;
  gstin: string;
  headerLines: string[];
} {
  // Handle Tally Purchase Voucher print format where "Supplier (Bill from)" sits BELOW the buyer header!
  const billFromMatch = text.match(/(?:^|\r?\n)\s*Supplier\s*\(\s*Bill\s*from\s*\)\s*\r?\n([\s\S]{3,320}?)(?=\r?\n\s*(?:Sl\.?\s|\bDescription\s+of\s+Goods\b|\bBuyer\b|\bConsignee\b))/i);
  if (billFromMatch) {
    const bfLines = billFromMatch[1]
      .split(/\r?\n/)
      .map((l) => l.trim().split(/\s{4,}/)[0]?.trim() || "")
      .filter((l) => l.length >= 2 && !isHexHashOrNoiseLine(l) && !/^State\s*Name/i.test(l));
    const bfGstins = extractAllGstinsRobust(billFromMatch[1]);
    return {
      name: (bfLines[0] || "").replace(/^M\/s\.?\s*/i, "").trim(),
      gstin: bfGstins[0] || "",
      headerLines: bfLines.slice(0, 8),
    };
  }

  const cutoffMatch = text.match(
    /(?:^|\r?\n)[\s|•'"_=\-~x*]*?(?:bill(?:ed)?\s*to\b|sold\s*to\b|invoice\s*to\b|buyer\b(?!'?s?\s*order)(?:\s*details|\s*\(bill\s*to\))?|consignee(?:\s*\(ship\s*to\))?|ship(?:ped)?\s*to\b|party\s*details|customer\s*details|recipient|detail\s*of\s*receiver|to\s*:)/i
  );
  let topBlock = cutoffMatch && typeof cutoffMatch.index === "number"
    ? text.slice(0, cutoffMatch.index)
    : text.split(/\r?\n/).slice(0, 24).join("\n");

  // Drop table/background OCR garbage ABOVE "Tax Invoice" / "Credit Note" / "Debit Note" heading!
  const headingMatch = topBlock.match(/\b(?:Tax\s*Invoice|Credit\s*Note|Debit\s*Note|Bill\s*of\s*Supply|Commercial\s*Invoice)\b/i);
  if (headingMatch && typeof headingMatch.index === "number" && headingMatch.index > 0) {
    const afterHdg = topBlock.slice(headingMatch.index + headingMatch[0].length);
    if (/[A-Za-z]{4,}/.test(afterHdg)) {
      topBlock = afterHdg;
    }
  }

  const rawLines = topBlock
    .split(/\r?\n/)
    .map((l) =>
      (l.replace(/^[\s|•'"_=\-~`()\[\]{}.,;:/\\]+/, "").split(/\s{2,}/)[0] || "")
        .replace(/\s+(?:Invoice|Inv\.?|Bill|Credit\s*Note|Debit\s*Note|Invo(?:ke|lce))\s*No\.?.*$/i, "")
        .replace(/\s+Dated\b.*$/i, "")
        .replace(/[\s|._\-]+$/, "")
        .trim()
    )
    .filter((l) => l.length >= 2);

  const headerLines = rawLines.slice(0, 14);
  const gstins = extractAllGstinsRobust(topBlock);
  const fromMatch = topBlock.match(/(?:^|\r?\n)\s*(?:supplier|seller|from)\s*[:\-]\s*([A-Za-z0-9&.,'()\-\s]{2,80})/i);

  const isWeakOcrName = (s: string) =>
    !s ||
    s.length < 4 ||
    /^[a-z\s]{1,10}$/.test(s) || // e.g. "aes", "i ae" table smudges
    !/[A-Za-z]{3,}/.test(s) ||
    isHexHashOrNoiseLine(s);

  let name = fromMatch?.[1]?.split(/\r?\n|\s{3,}/)[0]?.trim() || "";
  if (isWeakOcrName(name)) {
    const candidate = rawLines.find((l) => !isWeakOcrName(l) && !/^(?:ORIGINAL|DUPLICATE|TRIPLICATE|RECIPIENT|TRANSPORTER|JAI\s+SHREE)/i.test(l));
    name = (candidate || "").replace(/^M\/s\.?\s*/i, "").trim();
  }
  // Prefer clean Tally signatory ("for Noida Tool Industries", "for SHREE SHYAM TRADING COMPANY") when header is weak or OCR-garbled/truncated!
  const sigAll = [...text.matchAll(/\bfor\s+([A-Z][A-Za-z0-9&.,'()\- ]{3,65}?)(?:\s{3,}|\r?\n|$)/g)];
  const goodSig = sigAll
    .map((m) => m[1].replace(/[\s|._\-'"`]+$/g, "").trim())
    .find(
      (s) =>
        s.length >= 5 &&
        !/\b(?:recipient|transporter|supplier|buyers?|office|use|computer\s*generated|authorised|signatory)\b/i.test(s)
    );
  if (goodSig && (isWeakOcrName(name) || /['®™*!?]/.test(name) || (goodSig.length > name.length + 2 && goodSig.toLowerCase().startsWith(name.toLowerCase().slice(0, 6))))) {
    name = goodSig;
  }

  return { name, gstin: gstins[0] || "", headerLines };
}

/**
 * Matches an uploaded invoice's header/seller block AND buyer/bill-to block against all
 * companies (entities) in the tenant.
 * - Header/seller matches selected company -> SALES invoice (party = buyer).
 * - Buyer/consignee matches selected company -> PURCHASE invoice (party = seller).
 * - Matches a different sibling company -> flags `ownershipMismatch: true` and recommends that company.
 */
export function resolveInvoiceCompanyAndType<T extends MatchableEntity>(params: {
  invoice: ParsedBatchInvoice;
  entities: T[];
  selectedEntityId?: string | null;
}): ParsedBatchInvoice {
  const { invoice, entities, selectedEntityId } = params;
  if (!entities || entities.length === 0) return invoice;

  const selectedEntity = selectedEntityId
    ? entities.find((e) => e.id === selectedEntityId) || null
    : null;

  const sellerGstin = (invoice.sellerGstin || "").trim().toUpperCase();
  const sellerName = (invoice.sellerName || "").trim();
  const buyerGstin = (invoice.buyerGstin || "").trim().toUpperCase();
  const buyerName = (invoice.buyerName || "").trim();

  const headerSearchEntities = selectedEntity ? [selectedEntity] : entities;
  const sellerHitSelected = selectedEntity
    ? matchEntityByDocument({ entities: headerSearchEntities, gstin: sellerGstin, name: sellerName })
    : null;
  const buyerHitSelected =
    selectedEntity && !sellerHitSelected
      ? matchEntityByDocument({ entities: headerSearchEntities, gstin: buyerGstin, name: buyerName })
      : null;

  // Fallback: check top header lines in case OCR/layout put company name on line 2-3
  const sellerHeaderFallbackHit =
    selectedEntity && !sellerHitSelected && !buyerHitSelected && invoice.headerLines?.length
      ? invoice.headerLines
          .slice(0, 6)
          .map((hl) => matchEntityByDocument({ entities: headerSearchEntities, name: hl }))
          .find(Boolean) || null
      : null;

  const sellerHitAny =
    sellerHitSelected ||
    sellerHeaderFallbackHit ||
    matchEntityByDocument({ entities, gstin: sellerGstin, name: sellerName }) ||
    (invoice.headerLines?.length
      ? invoice.headerLines
          .slice(0, 6)
          .map((hl) => matchEntityByDocument({ entities, name: hl }))
          .find(Boolean) || null
      : null);

  const buyerHitAny =
    buyerHitSelected ||
    (!sellerHitAny ? matchEntityByDocument({ entities, gstin: buyerGstin, name: buyerName }) : null);

  const chosen = sellerHitSelected || sellerHeaderFallbackHit || buyerHitSelected || sellerHitAny || buyerHitAny;
  const nonInvoiceCat = ["GST_CERTIFICATE", "QUOTATION_ESTIMATE", "LEDGER_STATEMENT", "TRACKING_SHEET", "EWAY_BILL_ONLY"].includes(
    invoice.docCategory || ""
  );
  if (!chosen) {
    if (!selectedEntity) return invoice;
    const hasDocIdentity = Boolean(sellerGstin || buyerGstin || sellerName.length >= 3 || buyerName.length >= 3);
    const foreignReason = hasDocIdentity
      ? `Bill does NOT belong to active profile "${selectedEntity.name}"${selectedEntity.gstin ? ` (${selectedEntity.gstin})` : ""} — Seller: "${sellerName || sellerGstin || "—"}", Buyer: "${buyerName || buyerGstin || "—"}"`
      : `Could not verify Seller/Buyer identity against "${selectedEntity.name}" — manual check required before processing`;
    const flagMsg = hasDocIdentity
      ? `Company mismatch (FOREIGN): ${foreignReason}`
      : `Unverified ownership: ${foreignReason}`;
    return {
      ...invoice,
      gstComplianceFlags: [flagMsg, ...invoice.gstComplianceFlags.filter((f) => !f.startsWith("Company mismatch") && !f.startsWith("Unverified ownership"))],
      entityMatch: {
        matchedEntityId: "",
        matchedEntityName: "",
        role: "UNRELATED",
        reason: foreignReason,
        label: hasDocIdentity ? "NOT_THIS_COMPANY" : "UNVERIFIED_IDENTITY",
        ownershipMismatch: hasDocIdentity,
        ownershipStatus: hasDocIdentity ? "FOREIGN_UNRELATED" : "UNVERIFIED_MISSING_IDENTITY",
        shouldProcess: false,
        recommendedVoucherType: invoice.voucherType,
      },
    };
  }

  const role: "ISSUER_SELLER" | "RECIPIENT_BUYER" =
    chosen === sellerHitSelected || chosen === sellerHeaderFallbackHit || chosen === sellerHitAny
      ? "ISSUER_SELLER"
      : "RECIPIENT_BUYER";

  const isSpecialDoc =
    invoice.voucherType === "CREDIT_NOTE" ||
    invoice.voucherType === "DEBIT_NOTE" ||
    invoice.voucherType === "JOURNAL" ||
    invoice.voucherType === "PURCHASE_ORDER" ||
    invoice.voucherType === "PURCHASE_REQUISITION";

  const recommendedVoucherType: DetectedVoucherType = isSpecialDoc
    ? invoice.voucherType
    : role === "ISSUER_SELLER"
      ? "SALES"
      : "PURCHASE";

  const ownershipMismatch = Boolean(selectedEntityId && chosen.entity.id !== selectedEntityId);
  const nextVoucherType = isSpecialDoc ? invoice.voucherType : recommendedVoucherType;

  // Ensure counterparty is NEVER our own company once header ownership is resolved!
  let nextPartyName = invoice.partyName;
  let nextPartyGstin = invoice.partyGstin;
  if (role === "ISSUER_SELLER") {
    if (buyerName) nextPartyName = buyerName;
    if (buyerGstin) nextPartyGstin = buyerGstin;
  } else {
    if (sellerName) nextPartyName = sellerName;
    if (sellerGstin) nextPartyGstin = sellerGstin;
  }
  const nextPan = nextPartyGstin ? nextPartyGstin.slice(2, 12) : invoice.partyPan;

  const extraFlags: string[] = [];
  if (ownershipMismatch) {
    extraFlags.push(
      `Company mismatch: Header matches "${chosen.entity.name}" (${role === "ISSUER_SELLER" ? "SALES" : "PURCHASE"}) — switch company before saving`
    );
  }

  return {
    ...invoice,
    voucherType: nextVoucherType,
    partyName: nextPartyName,
    partyGstin: nextPartyGstin,
    partyPan: nextPan,
    gstComplianceFlags: [...extraFlags, ...invoice.gstComplianceFlags.filter((f) => !f.startsWith("Company mismatch:"))],
    entityMatch: {
      matchedEntityId: chosen.entity.id,
      matchedEntityName: chosen.entity.name,
      role,
      reason: chosen.reason,
      label: chosen.label,
      ownershipMismatch,
      ownershipStatus: ownershipMismatch ? "SIBLING_MISMATCH" : "OWNED",
      shouldProcess: !ownershipMismatch && !nonInvoiceCat,
      recommendedVoucherType,
    },
  };
}

function extractBillToBlock(text: string): { name: string; gstin: string; pan: string; placeOfSupply: string } {
  const RIGHT_COL_NOISE_RE =
    /^(?:terms\s*of\s*delivery|delivery\s*note(?:\s*date)?|dispatch\s*doc(?:\s*no\.?)?|despatch\s*doc(?:\s*no\.?)?|dispatched\s*through|despatch\s*through|destination|buyer'?s?\s*order\s*no\.?|order\s*no\.?|p\.?\s*o\.?\s*no\.?|mode\/terms\s*of\s*payment|reference\s*no\.?|other\s*references?|supplier'?s?\s*ref\.?|dated\b|e-?way\s*bill|motor\s*vehicle|vehicle\s*no\.?|bill\s*of\s*lading|state\s*name|type\s*of\s*invoice|challan\s*no|document\s*details|transaction\s*type|generated\s*by|valid\s*(?:from|upto)|gr\/rr\s*no|station\b|self\b|ship(?:ped)?\s*to\b)/i;

  // Handle Tally Purchase Voucher print format where Buyer is printed at the TOP before "Supplier (Bill from)"!
  const supBillFromIdx = text.search(/(?:^|\r?\n)\s*Supplier\s*\(\s*Bill\s*from\s*\)/i);
  if (supBillFromIdx > 0) {
    const buyerTop = text.slice(0, supBillFromIdx);
    const btLines = buyerTop
      .split(/\r?\n/)
      .map((l) => l.trim().split(/\s{4,}/)[0]?.trim() || "")
      .filter((l) => l.length >= 2 && !isHexHashOrNoiseLine(l) && !/^(?:state\s*name|gstin|e-?mail|phone|mob)/i.test(l));
    const btGstins = extractAllGstinsRobust(buyerTop);
    const posM = buyerTop.match(/State\s*Name\s*[:\-]\s*([A-Za-z\s]{3,28}(?:,\s*Code\s*:\s*\d{2})?)/i);
    return {
      name: (btLines[0] || "").replace(/^M\/s\.?\s*/i, "").trim(),
      gstin: btGstins[0] || "",
      pan: btGstins[0] ? btGstins[0].slice(2, 12) : "",
      placeOfSupply: posM?.[1]?.trim() || "",
    };
  }

  // Prefer explicit "Buyer (Bill to)" / "BillTo" / "Billed to :" / "Detail of Receiver(Billing Address)" block — tolerant of leading OCR border noise!
  const buyerMatch = text.match(
    /(?:^|\r?\n)[\s|•'"_=\-~x*mojf]{0,5}(?:Buyer\b(?!'?s?\s*Order)(?:\s*\(\s*Bill?\s*to\s*\)|\s*Details)?|Bill(?:ed)?\s*To|Detail\s*of\s*Receiver\s*(?:\(\s*Billing\s*Address\s*\))?|Customer\s*Details|Sold\s*To|Invoice\s*To|Recipient\s*Details|Name\s*(?:&|and)\s*Address\s*of\s*(?:Buyer|Recipient|Customer))\s*[:\-|]?\s*(?:(?:Ship(?:ped)?\s*To|Terms\s*of\s*Delivery|SELF)[^\n]*)?\r?\n?([\s\S]{5,720}?)(?=\r?\n[\s|•'"_=\-~]{0,4}(?:Sl\.?\s*\n?\s*No\.?|S\.?\s*N\.?\s+Description|Sl\s+Description|#\s+Item|No\.?\s+Items|S\.?\s*No|Sr\.?\s*No|QUANTITY\s+RATE|PARTICULARS|SUB\s*TOTAL|SUBTOTAL|Taxable\s*Amount|Description\s*of\s*Goods|Item\s*Name|Product|ACK\s*No|\d{1,2}[.)|]?\s{2,}))/i
  );
  // Fallback: standalone "To" column on NIC E-Way Bill PDFs
  const ewayToMatch = !buyerMatch && isStandaloneEwayBillText(text)
    ? text.match(/(?:^|\r?\n)\s*From\s{6,}To\s*\r?\n([\s\S]{10,420}?)(?=\r?\n\s*(?:::?\s*Dispatch\s*From|Dispatch\s*From|3\.\s*Goods\s*Details))/i)
    : null;
  const block = buyerMatch ? buyerMatch[1] : "";
  const rawBlockLines = block.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const hasLeftColumnLines = rawBlockLines.some((l) => (l.match(/^\s*/)?.[0].length || 0) <= 10);
  const lines = rawBlockLines
    .filter((l) => !hasLeftColumnLines || (l.match(/^\s*/)?.[0].length || 0) <= 14)
    .map((l) =>
      (l.replace(/^[\s|•'"_=\-~`()\[\]{}.,;:/\\+]+/, "").split(/\s{4,}/)[0] || "")
        .replace(/[\s|._\-]+$/, "")
        .trim()
    )
    .filter(
      (l) =>
        l &&
        l.length >= 2 &&
        !/^(?:[a-z]{1,2}\s+)?(bill(?:ed)?\s*to|ship(?:ped)?\s*to|buyer(?:\s*details|\s*\(bill?\s*to\))?|customer\s*details|consignee(?:\s*\(ship\s*to\))?|sold\s*to|invoice\s*to|self)$/i.test(l) &&
        !RIGHT_COL_NOISE_RE.test(l) &&
        !/^(gstin|uin|pan|place|address|c\/o|phone|mob|contact|email|date|inv|state\s*name|code\s*:|ack\s*no|irn\b)/i.test(l) &&
        !/^[0-9\s\-/.,:₹]+$/.test(l)
    );

  // Fallback for printed/handwritten billbooks or NIC E-Way "To" right column
  let name = "";
  if (lines.length > 0) {
    name = lines[0].replace(/^(?:M\/s\.?|Party\s*[:\-]|Customer\s*[:\-]|Name\s*[:\-]|Client\s*[:\-])\s*/i, "").trim();
  } else if (ewayToMatch) {
    const eRows = ewayToMatch[1].split(/\r?\n/).map((l) => l.split(/\s{4,}/).filter(Boolean));
    for (const cols of eRows) {
      if (cols.length >= 2) {
        const right = cols[cols.length - 1].trim();
        if (right && !/^(GSTIN|DELHI|MAHARASHTRA|GUJARAT|HARYANA|UTTAR|PUNJAB|RAJASTHAN|\d)/i.test(right)) {
          name = right;
          break;
        }
      }
    }
  } else {
    const msMatch = text.match(/(?:M\/s\.?|Buyer\b(?!'?s?\s*Order)\s*[:\-]|Bill(?:ed)?\s*To\s*[:\-]|Party\s*Name\s*[:\-])\s*([A-Za-z0-9&.,'()\-\s]{2,70})/i);
    if (msMatch) {
      const cand = msMatch[1].split(/\r?\n|\s{3,}|GSTIN|Phone|Mob|Date/i)[0].trim();
      if (!RIGHT_COL_NOISE_RE.test(cand) && !isHexHashOrNoiseLine(cand)) name = cand;
    }
  }

  const gstins = extractAllGstinsRobust(block);
  const ewayGstins = ewayToMatch ? extractAllGstinsRobust(ewayToMatch[1]) : [];
  const gstin = gstins[0] || ewayGstins[ewayGstins.length - 1] || "";
  const panMatch = block.match(/PAN\s*(?:Number|No\.?)?\s*[:\-]?\s*([A-Z]{5}[0-9]{4}[A-Z])/i);
  const pan = (panMatch?.[1] || (gstin ? gstin.slice(2, 12) : "")).toUpperCase();
  const posMatch =
    text.match(/(?:Place\s*of\s*Supply|PlaceofSupply|POS)\s*[:\-]?\s*([A-Za-z0-9\s\-()]{2,40})/i) ||
    block.match(/State\s*Name\s*[:\-]\s*([A-Za-z\s]{3,28}(?:,\s*Code\s*:\s*\d{2})?)/i);
  const placeOfSupply = posMatch ? posMatch[1].split(/\r?\n|\s{3,}|Ship\s*To|Terms\s*of/i)[0].trim() : "";

  return { name, gstin, pan, placeOfSupply };
}

function parseOcrNum(raw: string | number | undefined | null): number {
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : 0;
  const cleaned = String(raw ?? "")
    .replace(/^[₹Rs.\s]+/i, "")
    .replace(/\/-$/, "")
    .replace(/[Oo](?=\d|\.|,)/g, "0")
    .replace(/(?<=\d)[Oo]/g, "0")
    .replace(/[lI](?=\d{1,})/g, "1")
    .replace(/(?<=\d)[lI]/g, "1")
    .replace(/[,\s]/g, "")
    .trim();
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

function detectLayoutFormatFromText(text: string, isHandwrittenOrScanned: boolean): DetectedInvoiceLayoutFormat {
  if (
    isHandwrittenOrScanned ||
    (/\bCASH\s*MEMO\b/i.test(text) && !/\bIRN\b/i.test(text)) ||
    (/\bE\.\s*&\s*O\.\s*E\.?\b/i.test(text) && !/\b(IRN|GSTIN|TAX\s+INVOICE)\b/i.test(text))
  ) {
    return "HANDWRITTEN_BILLBOOK";
  }
  if (/\b(PORT\s*OF\s*LOADING|SHIPPING\s*BILL|BILL\s*OF\s*LADING|INCOTERMS|COMMERCIAL\s*INVOICE|LUT\s*ARN)\b/i.test(text)) {
    return "EXPORT_COMMERCIAL";
  }
  if (/\b(QUANTITY\s+RATE\s+PER\s+AMOUNT|ACKNOWLEDGEMENT\s*NO|SUBJECT\s+TO\s+.*\s+JURISDICTION|DECLARED\s+THAT\s+THIS\s+INVOICE\s+SHOWS)\b/i.test(text)) {
    return "TALLY_BOXED";
  }
  if (/\b(THANK\s+YOU\s+FOR\s+YOUR\s+BUSINESS|BALANCE\s+DUE|SUB\s*TOTAL.*IGST|SAC)\b/i.test(text)) {
    return "ZOHO_SAAS";
  }
  if (/\b(POS|THANK\s+YOU\s+VISIT\s+AGAIN|CASHIER|TOKEN\s*NO)\b/i.test(text) || /\b\d+\s*[xX@]\s*[\d,.]+\s+[\d,.]+/.test(text)) {
    return "THERMAL_POS";
  }
  if (/\b(ORIGINAL\s+FOR\s+RECIPIENT|BANK\s+DETAILS|SCAN\s+TO\s+PAY|MYBILLBOOK|VYAPAR)\b/i.test(text)) {
    return "MYBILLBOOK_MODERN";
  }
  return "GENERIC_GST";
}

function extractLineItemsFromText(text: string, isOcr = false): ParsedInvoiceItem[] {
  const items: ParsedInvoiceItem[] = [];
  const lines = text.split(/\r?\n/);
  const numFn = isOcr ? parseOcrNum : parseNum;

  const isHeaderOrTotalLine = (desc: string) =>
    /^(?:[Il1|]{0,2}(?:igst|cgst|sgst|utgst)|cgs\b|sgs\b|out\s*put\s*(?:igst|cgst|sgst)|in\s*put\s*(?:igst|cgst|sgst)|subtotal|sub\s*total|total|taxable|grand\s*total|g\.?\s*total|balance|received|previous|current|items|description|particulars|amount\s*in\s*words|bank\s*details|gstin|round\s*off|freight|discount|less\b|add\b|terme?\b)/i.test(
      desc.trim()
    );

  const cleanItemDesc = (s: string) =>
    stripIrrelevantSerialPrefix(
      s
        .replace(/\(\s*(?:HSN|SAC)(?:\s*CODE)?\s*[:\-]?\s*$/i, "")
        .replace(/\s*\(\s*$/, "")
        .trim()
    ).cleaned;

  for (let i = 0; i < lines.length; i++) {
    let line = lines[i].replace(/\s*\|\s*/g, "   ").trim();
    if (isOcr) {
      // General OCR table-border & glyph cleanup (keeps digital PDF parsing 100% untouched!)
      line = line
        .replace(/^[\s"'`_~—\-•:;()\[\]{}.]+/, "")
        .replace(/[\s"'`_~—\-:;()\[\]{}.|]+$/, "")
        .replace(/[\[\]{}|°;*^~]+/g, " ")
        .replace(/([0-9])\)/g, "$1 ")
        .replace(/§(?=\d)/g, "5")
        .replace(/(\d+),(\d{2})\s+(PCS|PES|NOS|BOX|B0X|60X|MTR|SQF|SAF|SOF|KG|KGS|SET|ROLL)/gi, "$1.$2 $3")
        .replace(/\bPES\b/gi, "Pcs")
        .replace(/\b(?:SAF|SOF|SQF)['’"]*/gi, "sqf")
        .replace(/\b(?:B0X|60X)\b/gi, "BOX")
        .replace(/^(\d{1,2})\s*\/\s*([A-Za-z0-9"])/, "$1 $2")
        .replace(/\s{2,}/g, "   ")
        .trim();
    }
    if (!line || line.length < 6) continue;

    // Pattern 1f (Tally standard GST row — BEFORE mMyBill so 2-rate "Rate (Incl. of Tax) | Rate | per | Amount" never misreads Rate Incl. as Taxable Rate!):
    // Examples:
    //   "1  Tin shed remove and reinstall  40410386  798.0000 sqf  6.02  sqf  4,800.00"
    //   "1  Tin shed remove and reinstall  40410386  798.0000 sqf  118.00  100.00  sqf  79,800.00"
    //   "1  Chain Block  84312010  1.00 Pcs  10,500.00  Pcs  10,500.00"
    const mTallyPer = line.match(
      /^(?:(?!\d{1,3}\s*(?:INCH|IN|MM|CM|FT|MTR|ML|LTR|GM|GMS|KG|KGS|MT|WATT|VOLT|AMP|HP|GB|TB|MB|HZ|VA|KVA|KW|AH|CC|PLY|GSM|PIN|CORE|PORT|WAY|STEP|DEG|CBM|SQF|SQM|YR|YRS|")\b)\d{1,3}\s*[.)]?\s+)?([A-Za-z0-9][A-Za-z0-9\s\-/&,.()_#@*+:''"]{1,75}?)\s+(\d{3,8})\)?\s+([\d,.]+)\s*(PCS|NOS?|KGS|KG|BOX|BOXES|CTN|CARTON|CARTOON|MTR|LTR|SET|SETS|PACK|PACKS|PKT|PKTS|BAG|BAGS|UNT|UNIT|UNITS|DOZ|D0Z|DZN|GRS|PAC|BTL|BOTTLE|CAN|DRM|DRUM|TIN|TUBE|JAR|CASE|CASES|STRIP|STRIPS|SHEET|SHEETS|ROL|ROLL|ROLLS|SQF|SQFT|SQM|SQMTR|RMT|RFT|RUN|RUN_?FT|R_?FT|FOOT_RUN|CBM|CFT|CUM|GMS|QTL|TON|MT|MTS|HRS|HR|MON|DAY|JOB|LOT|PAIR|PAIRS|BKT|BDL|BUN|BUNDLE)['’"]?\.?\s+(?:(?:₹|Rs\.?)\s*)?([\d,.]+)(?:\s+(?:(?:₹|Rs\.?)\s*)?([\d,.]+))?\s+(PCS|NOS?|KGS|KG|BOX|BOXES|CTN|CARTON|CARTOON|MTR|LTR|SET|SETS|PACK|PACKS|PKT|PKTS|BAG|BAGS|UNT|UNIT|UNITS|DOZ|D0Z|DZN|GRS|PAC|BTL|BOTTLE|CAN|DRM|DRUM|TIN|TUBE|JAR|CASE|CASES|STRIP|STRIPS|SHEET|SHEETS|ROL|ROLL|ROLLS|SQF|SQFT|SQM|SQMTR|RMT|RFT|RUN|RUN_?FT|R_?FT|FOOT_RUN|CBM|CFT|CUM|GMS|QTL|TON|MT|MTS|HRS|HR|MON|DAY|JOB|LOT|PAIR|PAIRS|BKT|BDL|BUN|BUNDLE)['’"]?\.?\s+(?:(?:₹|Rs\.?)\s*)?([\d,.]+)(?:\/-)?$/i
    );
    if (mTallyPer) {
      const desc = cleanItemDesc(mTallyPer[1]);
      if (!isHeaderOrTotalLine(desc)) {
        const qty = numFn(mTallyPer[3]) || 1;
        const rate1 = numFn(mTallyPer[5]);
        const rate2 = mTallyPer[6] ? numFn(mTallyPer[6]) : 0;
        // When 2 rates appear (Rate Incl. of Tax | Rate | per | Amount), rightmost rate (rate2) is the taxable base rate!
        const rate = rate2 > 0 ? rate2 : rate1;
        const lineAmt = numFn(mTallyPer[8]);
        const taxable = lineAmt > 0 && Math.abs(qty * rate - lineAmt) <= Math.max(10, lineAmt * 0.05) ? round2(lineAmt) : round2(lineAmt || qty * rate);
        // Reject garbage OCR where amount is completely nonsensical vs qty*rate (keep only if no rate or reasonable ratio)
        const reasonable = rate <= 0 || lineAmt <= 0 || Math.abs(qty * rate - lineAmt) <= Math.max(25, Math.max(qty * rate, lineAmt) * 0.15);
        if ((rate > 0 || lineAmt > 0) && reasonable) {
          let gstRate = 0;
          if (i + 1 < lines.length) {
            const nextPct = lines[i + 1].match(/\(?\s*(\d{1,2}(?:\.\d{1,2})?)\s*%\s*\)?/);
            if (nextPct) gstRate = numFn(nextPct[1]);
          }
          // If 2-rate column (rate1 > rate2), exact GST% is mathematically derivable: ((rate1/rate2)-1)*100!
          if (!gstRate && rate1 > rate2 && rate2 > 0) {
            const impliedPct = ((rate1 / rate2) - 1) * 100;
            const snapped = [0, 3, 5, 12, 18, 28, 40].find((s) => Math.abs(s - impliedPct) <= 0.8);
            if (snapped !== undefined) gstRate = snapped;
          }
          const resolvedGstRate = gstRate || 18;
          items.push({
            description: desc,
            hsnCode: mTallyPer[2],
            qty,
            unit: (mTallyPer[4] || mTallyPer[7] || "PCS").toUpperCase().replace(/^D0Z$/, "DOZ"),
            rate,
            gstRate: resolvedGstRate,
            taxableAmount: taxable,
            taxAmount: round2((taxable * resolvedGstRate) / 100),
            lineTotal: round2(taxable + (taxable * resolvedGstRate) / 100),
          });
          continue;
        }
      }
    }

    // Pattern 1: myBillBook / Vyapar / Busy row (supports "1 ." spacing, inch quotes `"`, ₹ before rate/amount & trailing unit dot "Pcs."):
    const mMyBill = line.match(
      /^(?:(?!\d{1,3}\s*(?:INCH|IN|MM|CM|FT|MTR|ML|LTR|GM|GMS|KG|KGS|MT|WATT|VOLT|AMP|HP|GB|TB|MB|HZ|VA|KVA|KW|AH|CC|PLY|GSM|PIN|CORE|PORT|WAY|STEP|DEG|CBM|SQF|SQM|YR|YRS|")\b)\d{1,3}\s*[.)]?\s+)?([A-Za-z0-9][A-Za-z0-9\s\-/&,.()_#@*+:''"]{1,75}?)\s+(\d{3,8})\)?\s+([\d,.]+)\s*(PCS|NOS?|KGS|KG|BOX|BOXES|CTN|CARTON|CARTOON|MTR|LTR|SET|SETS|PACK|PACKS|PKT|PKTS|BAG|BAGS|UNT|UNIT|UNITS|DOZ|D0Z|DZN|GRS|PAC|BTL|BOTTLE|CAN|DRM|DRUM|TIN|TUBE|JAR|CASE|CASES|STRIP|STRIPS|SHEET|SHEETS|ROL|ROLL|ROLLS|SQF|SQFT|SQM|SQMTR|RMT|RFT|RUN|CBM|CFT|CUM|GMS|QTL|TON|MT|HRS|HR|MON|DAY|JOB|LOT|PAIR|PAIRS|BKT|BDL|BUN|BUNDLE|FOOT_RUN)\.?\s+(?:₹|Rs\.?\s*)?([\d,.]+)(?:\s+([\d,.]+)(?:\s*\(?(\d{1,2}(?:\.\d{1,2})?)%?\)?)?)?\s+(?:₹|Rs\.?\s*)?([\d,.]+)(?:\/-)?$/i
    );
    if (mMyBill) {
      const desc = cleanItemDesc(mMyBill[1]);
      if (isHeaderOrTotalLine(desc)) continue;
      const qty = numFn(mMyBill[3]) || 1;
      const rate = numFn(mMyBill[5]);
      const taxAmt = mMyBill[6] ? numFn(mMyBill[6]) : 0;
      const lineTotal = numFn(mMyBill[8]);
      let gstRate = mMyBill[7] ? numFn(mMyBill[7]) : 0;
      let nextLineHadExplicitPct = false;
      if (!mMyBill[7] && i + 1 < lines.length) {
        const nextPct = lines[i + 1].match(/\(?\s*(\d{1,2}(?:\.\d{1,2})?)\s*%\s*\)?/);
        if (nextPct) {
          gstRate = numFn(nextPct[1]);
          nextLineHadExplicitPct = true;
        }
      }
      const taxable = round2(qty * rate);
      if (!gstRate && taxAmt > 0 && taxable > 0) {
        gstRate = [0, 3, 5, 12, 18, 28, 40].reduce(
          (best, r) => (Math.abs(r - (taxAmt / taxable) * 100) < Math.abs(best - (taxAmt / taxable) * 100) ? r : best),
          18
        );
      }
      const explicitZeroRate =
        (mMyBill[7] !== undefined && numFn(mMyBill[7]) === 0) ||
        (nextLineHadExplicitPct && gstRate === 0) ||
        (taxAmt === 0 && lineTotal > 0 && taxable > 0 && Math.abs(lineTotal - taxable) <= 1);
      const resolvedGstRate = explicitZeroRate ? 0 : gstRate || 18;
      if (rate > 0 || lineTotal > 0) {
        items.push({
          description: desc,
          hsnCode: mMyBill[2],
          qty,
          unit: (mMyBill[4] || "PCS").toUpperCase(),
          rate,
          gstRate: resolvedGstRate,
          taxableAmount: taxable,
          taxAmount: round2(explicitZeroRate ? 0 : taxAmt || (taxable * resolvedGstRate) / 100),
          lineTotal: round2(lineTotal || taxable + taxAmt),
        });
        continue;
      }
    }

    // Pattern 1c: BUSY / Vyapar / myBillBook "S.N. | [Description] | HSN | Qty | Unit | [₹]Price | [IGST Rate | IGST Amt] | [₹]Amount"
    // Also supports wrapped description line directly below row (e.g. "2   9988   88  Pcs  ₹ 15.00  ₹ 1,320.00\n   (HALL)")
    const mBusy = line.match(
      /^\d{1,3}\s*[.)]?\s+([A-Za-z0-9][A-Za-z0-9\s\-/&,.()_#@*+:']{0,75}?)?\s*(\d{4,8})\s+([\d,.]+)\s*(PCS|NOS?|KGS|KG|BOX|BOXES|CTN|CARTON|CARTOON|MTR|LTR|SET|SETS|PACK|PACKS|PKT|PKTS|BAG|BAGS|UNT|UNIT|UNITS|DOZ|D0Z|DZN|GRS|PAC|BTL|BOTTLE|CAN|DRM|DRUM|TIN|TUBE|JAR|CASE|CASES|STRIP|STRIPS|SHEET|SHEETS|ROL|ROLL|ROLLS|PAIR|PAIRS|BKT|BDL|BUN|BUNDLE|SQF|SQFT|SQM|RMT|RFT|MT|MTS|TON|QTL|GMS)\.?\s+(?:(?:₹|Rs\.?)\s*)?([\d,.]+)(?:\s+(\d{1,2}(?:\.\d{1,2})?)\s*%\s+(?:(?:₹|Rs\.?)\s*)?([\d,.]+))?\s+(?:(?:₹|Rs\.?)\s*)?([\d,.]+)(?:\/-)?$/i
    );
    if (mBusy) {
      let desc = (mBusy[1] || "").trim();
      const nextLn = (lines[i + 1] || "").trim();
      if (
        nextLn &&
        nextLn.length >= 2 &&
        nextLn.length <= 42 &&
        !/^\d{1,3}\s+[A-Za-z0-9]/.test(nextLn) &&
        !/(?:CGST|SGST|IGST|UTGST|OUT\s*PUT|IN\s*PUT|ROUND\s*OFF|TOTAL|SUB\s*TOTAL|FREIGHT|AMOUNT\s*IN\s*WORDS|INVOICE\s*AMOUNT|PAYMENT|CREDIT|TAX\s*\(|₹)/i.test(nextLn) &&
        !/^[\d,.\s]+$/.test(nextLn)
      ) {
        desc = desc ? `${desc} ${nextLn}`.trim() : nextLn;
        i += 1;
      }
      if (!desc) desc = `HSN ${mBusy[2]} Item`;
      if (!isHeaderOrTotalLine(desc)) {
        const qty = numFn(mBusy[3]) || 1;
        const rate = numFn(mBusy[5]);
        const gstRate = mBusy[6] !== undefined ? numFn(mBusy[6]) : 18;
        const lineAmt = numFn(mBusy[8]);
        const taxAmt = mBusy[7] !== undefined ? numFn(mBusy[7]) : 0;
        const taxable = round2(qty * rate);
        if (rate > 0 || lineAmt > 0) {
          items.push({
            description: desc,
            hsnCode: mBusy[2],
            qty,
            unit: mBusy[4].toUpperCase().replace(/^D0Z$/, "DOZ"),
            rate,
            gstRate,
            taxableAmount: Math.abs(taxable - lineAmt) <= Math.max(5, taxable * 0.02) ? round2(lineAmt) : taxable,
            taxAmount: taxAmt > 0 ? round2(taxAmt) : round2((taxable * gstRate) / 100),
            lineTotal: taxAmt > 0 ? round2(lineAmt) : round2(taxable + (taxable * gstRate) / 100),
          });
          continue;
        }
      }
    }

    // Pattern 1e: Indian GST "S.N. | Description | HSN | Qty | Rate | per(Unit) | Amount" ("1 MS Pipe 3x1.5 11 length   7306   201.4   69.5   kg   13,997.30")
    const mRatePerAmt = line.match(
      /^(?:(?!\d{1,3}\s*(?:INCH|IN|MM|CM|FT|MTR|ML|LTR|GM|GMS|KG|KGS|MT|WATT|VOLT|AMP|HP|GB|TB|MB|HZ|VA|KVA|KW|AH|CC|PLY|GSM|PIN|CORE|PORT|WAY|STEP|DEG|CBM|SQF|SQM|YR|YRS|")\b)\d{1,3}\s*[.)]?\s+)?([A-Za-z0-9][A-Za-z0-9\s\-/&,.()_#@*+:''"]{1,75}?)\s+(\d{3,8})\)?\s+([\d,.]+)\s+(?:(?:₹|Rs\.?)\s*)?([\d,.]+)\s+(PCS|NOS?|KGS|KG|BOX|BOXES|CTN|CARTON|CARTOON|MTR|LTR|SET|SETS|PACK|PACKS|PKT|PKTS|BAG|BAGS|UNT|UNIT|UNITS|DOZ|D0Z|DZN|GRS|PAC|BTL|BOTTLE|CAN|DRM|DRUM|TIN|TUBE|JAR|CASE|CASES|STRIP|STRIPS|SHEET|SHEETS|ROL|ROLL|ROLLS|SQF|SQFT|SQM|SQMTR|RMT|RFT|RUN|CBM|CFT|CUM|GMS|QTL|TON|MT|MTS|HRS|HR|MON|DAY|JOB|LOT|PAIR|PAIRS|BKT|BDL|BUN|BUNDLE|FOOT_RUN|RUN_?FT|R_?FT)\.?\s+(?:(?:₹|Rs\.?)\s*)?([\d,.]+)(?:\/-)?$/i
    );
    if (mRatePerAmt) {
      const desc = cleanItemDesc(mRatePerAmt[1]);
      if (!isHeaderOrTotalLine(desc)) {
        const qty = numFn(mRatePerAmt[3]) || 1;
        const rate = numFn(mRatePerAmt[4]);
        const taxable = numFn(mRatePerAmt[6]) || round2(qty * rate);
        if (rate > 0 || taxable > 0) {
          items.push({
            description: desc,
            hsnCode: mRatePerAmt[2],
            qty,
            unit: mRatePerAmt[5].toUpperCase().replace(/^D0Z$/, "DOZ"),
            rate,
            gstRate: 18,
            taxableAmount: round2(taxable),
            taxAmount: 0,
            lineTotal: round2(taxable),
          });
          continue;
        }
      }
    }

    // Pattern 1d: Vyapar wrapped row (Price on line i, "(5.0%) 1,56,825.90" on line i+1; handles ₹ or '!' subset glyph):
    // "1   CLOTH PATCHES   62099090   24893   Pcs   ₹6.00"
    const mVyapar = line.match(
      /^\d{1,3}\s*[.)]?\s+([A-Za-z0-9][A-Za-z0-9\s\-/&,.()_#@*+:']{1,75}?)\s+(\d{4,8})\s+([\d,.]+)\s*(PCS|NOS?|KGS|KG|BOX|BOXES|CTN|CARTON|CARTOON|MTR|LTR|SET|SETS|PACK|PACKS|PKT|PKTS|BAG|BAGS|UNT|UNIT|UNITS|DOZ|D0Z|DZN|GRS|PAC|BTL|BOTTLE|CAN|DRM|DRUM|TIN|TUBE|JAR|CASE|CASES|STRIP|STRIPS|SHEET|SHEETS|ROL|ROLL|ROLLS|PAIR|PAIRS)\.?\s+(?:₹|!|Rs\.?\s*)?([\d,.]+)(?:\/-)?$/i
    );
    if (mVyapar) {
      const desc = mVyapar[1].trim();
      const nextLn = (lines[i + 1] || "").trim();
      const nxM = nextLn.match(/^\(\s*(\d{1,2}(?:\.\d{1,2})?)\s*%\s*\)\s+(?:₹|!|Rs\.?\s*)?([\d,]+(?:\.\d{1,2})?)/);
      if (!isHeaderOrTotalLine(desc) && nxM) {
        const qty = numFn(mVyapar[3]) || 1;
        const rate = numFn(mVyapar[5]);
        const gstRate = numFn(nxM[1]);
        const lineTotal = numFn(nxM[2]);
        const taxable = round2(qty * rate);
        if (rate > 0 && lineTotal > 0) {
          items.push({
            description: desc,
            hsnCode: mVyapar[2],
            qty,
            unit: mVyapar[4].toUpperCase().replace(/^D0Z$/, "DOZ"),
            rate,
            gstRate,
            taxableAmount: taxable,
            taxAmount: round2((taxable * gstRate) / 100),
            lineTotal: round2(lineTotal),
          });
          i += 1;
          continue;
        }
      }
    }

    // Pattern 1b: Export/GST row with explicit GST% BEFORE taxAmt ("1  Fabric  5208  200 MTR  12.00  0%  0.00  2400.00")
    const mUnitPct = line.match(
      /^\d{1,3}[.)]?\s+([A-Za-z0-9][A-Za-z0-9\s\-/&,.()]{1,65}?)\s+(\d{4,8})\s+([\d,.]+)\s*(PCS|NOS?|KGS|KG|BOX|CTN|MTR|LTR|SET|PKT|BAG|UNT|UNIT|DOZ|GRS|PAC|BTL|CAN|DRM|ROL|SQF|SQM|RMT|GMS|QTL|TON|MT|HRS|HR|MON|DAY|JOB|LOT)\s+([\d,.]+)\s+(\d{1,2}(?:\.\d{1,2})?)\s*%(?:\s+([\d,.]+))?\s+([\d,.]+)(?:\/-)?$/i
    );
    if (mUnitPct) {
      const desc = mUnitPct[1].trim();
      if (isHeaderOrTotalLine(desc)) continue;
      const qty = numFn(mUnitPct[3]) || 1;
      const rate = numFn(mUnitPct[5]);
      const gstRate = numFn(mUnitPct[6]);
      const taxable = round2(qty * rate);
      const taxAmt = mUnitPct[7] ? numFn(mUnitPct[7]) : round2((taxable * gstRate) / 100);
      const lineTotal = numFn(mUnitPct[8]) || round2(taxable + taxAmt);
      if (rate > 0 || lineTotal > 0) {
        items.push({
          description: desc,
          hsnCode: mUnitPct[2],
          qty,
          unit: mUnitPct[4].toUpperCase(),
          rate,
          gstRate,
          taxableAmount: taxable,
          taxAmount: round2(taxAmt),
          lineTotal: round2(lineTotal),
        });
        continue;
      }
    }

    // Pattern 2: Tally Prime & BUSY GST invoice row with optional GST Rate column ("28 %"), optional repeated "per" unit & optional discount %:
    // "1  BIKE GOOGLE MASK  87141090  28 %  2,778.0000 pcs  13.05  pcs  36,252.90"
    // "1  ARTIFICAL NAILS   39269099  8,000.00 PACK  50.00 PACK  4,00,000.00"
    // Pattern 2: Tally Prime & BUSY GST invoice row with optional GST Rate column ("28 %"), optional "Rate (Incl. of Tax)" column, custom units ("foot_run"), repeated "per" unit & optional discount %:
    // "1  Iron metal sheet installation with  73082022  14,000.0000 SQFT  42.14  35.71  SQFT  5,00,000.00"
    // "2  Watter Gutter  9988  66.0000 foot_run  590.00  500.00  foot_run  33,000.00"
    const mTally = line.match(
      /^(?:(?!\d{1,3}\s*(?:INCH|IN|MM|CM|FT|MTR|ML|LTR|GM|GMS|KG|KGS|MT|WATT|VOLT|AMP|HP|GB|TB|MB|HZ|VA|KVA|KW|AH|CC|PLY|GSM|PIN|CORE|PORT|WAY|STEP|DEG|CBM|SQF|SQM|YR|YRS|")\b)\d{1,3}\s*[.)]?\s+)?([A-Za-z0-9][A-Za-z0-9\s\-/&,.()_#@*+:''"]{1,75}?)\s+(\d{3,8})\)?\s+(?:(\d{1,2}(?:\.\d{1,2})?)\s*%\s+)?([\d,.]+)\s*(PCS|NOS?|KGS|KG|BOX|BOXES|CTN|CARTON|CARTOON|MTR|LTR|SET|SETS|PACK|PACKS|PKT|PKTS|BAG|BAGS|UNT|UNIT|UNITS|DOZ|D0Z|DZN|GRS|PAC|BTL|BOTTLE|CAN|DRM|DRUM|TIN|TUBE|JAR|CASE|CASES|STRIP|STRIPS|SHEET|SHEETS|ROL|ROLL|ROLLS|SQF|SQFT|SQM|SQMTR|RMT|RFT|RUN|CBM|CFT|CUM|GMS|QTL|TON|MT|MTS|HRS|HR|MON|DAY|JOB|LOT|PAIR|PAIRS|BKT|BDL|BUN|BUNDLE|FOOT_RUN|RUN_?FT|R_?FT)\.?\s+(?:[\d,.]+\s+)?([\d,.]+)\s+(?:PCS|NOS?|KGS|KG|BOX|BOXES|CTN|CARTON|CARTOON|MTR|LTR|SET|SETS|PACK|PACKS|PKT|PKTS|BAG|BAGS|UNT|UNIT|UNITS|DOZ|D0Z|DZN|GRS|PAC|BTL|BOTTLE|CAN|DRM|DRUM|TIN|TUBE|JAR|CASE|CASES|STRIP|STRIPS|SHEET|SHEETS|ROL|ROLL|ROLLS|SQF|SQFT|SQM|SQMTR|RMT|RFT|RUN|CBM|CFT|CUM|GMS|QTL|TON|MT|MTS|HRS|HR|MON|DAY|JOB|LOT|PAIR|PAIRS|BKT|BDL|BUN|BUNDLE|FOOT_RUN|RUN_?FT|R_?FT)\.?(?:\s+([\d.]+)\s*%)?\s+(?:₹|Rs\.?\s*)?([\d,.]+)(?:\/-)?$/i
    );
    if (mTally) {
      let desc = cleanItemDesc(mTally[1]);
      if (isHeaderOrTotalLine(desc)) continue;
      // Absorb wrapped sub-description line directly below item row ("Size 19'x42'", "3 Ton 6mtr", "10 No", "26mm", "1.5mmx3 Core", "With Dhaga")
      const nextLn = (lines[i + 1] || "").trim();
      if (
        nextLn &&
        nextLn.length >= 2 &&
        nextLn.length <= 42 &&
        !/^\d{1,3}\s+[A-Za-z]/.test(nextLn) &&
        !/(?:CGST|SGST|IGST|UTGST|OUT\s*PUT|IN\s*PUT|ROUND\s*OFF|TOTAL|SUB\s*TOTAL|FREIGHT|₹)/i.test(nextLn) &&
        !/^[\d,.\s]+$/.test(nextLn)
      ) {
        desc = `${desc} ${nextLn}`.trim();
        i += 1;
      }
      const gstFromCol = mTally[3] !== undefined ? numFn(mTally[3]) : null;
      const qty = numFn(mTally[4]) || 1;
      const rate = numFn(mTally[6]);
      const discPct = mTally[7] ? numFn(mTally[7]) : 0;
      const taxable = numFn(mTally[8]) || round2(qty * rate * (1 - discPct / 100));
      if (rate > 0 || taxable > 0) {
        items.push({
          description: desc,
          hsnCode: mTally[2],
          qty,
          unit: mTally[5].toUpperCase().replace(/^D0Z$/, "DOZ"),
          rate,
          gstRate: gstFromCol !== null ? gstFromCol : 18,
          taxableAmount: round2(taxable),
          taxAmount: gstFromCol !== null ? round2((taxable * gstFromCol) / 100) : 0,
          lineTotal: gstFromCol !== null ? round2(taxable * (1 + gstFromCol / 100)) : round2(taxable),
        });
        continue;
      }
    }

    // Pattern 2c: Tally Purchase Voucher / Invoice row WITHOUT separate HSN column (HSN embedded in desc or wrapped on line i+1!):
    // "1 BACK COVER (39269099) D0Z  7,000.00 DOZ  50.00 DOZ  3,50,000.00"
    // "2 SELFIE STICK AND MOBILE STAND (  191.00 DOZ  95.00 DOZ  18,145.00\n   39269099)"
    const mTallyNoHsn = line.match(
      /^\d{1,3}\s*[.)]?\s+([A-Za-z0-9][A-Za-z0-9\s\-/&,.()_#@*+:''"]{1,85}?)\s+([\d,.]+)\s*(PCS|NOS|KGS|KG|BOX|BOXES|CTN|CARTON|CARTOON|MTR|LTR|SET|SETS|PACK|PACKS|PKT|PKTS|BAG|BAGS|UNT|UNIT|UNITS|DOZ|D0Z|DZN|GRS|PAC|BTL|BOTTLE|CAN|DRM|DRUM|TIN|TUBE|JAR|CASE|CASES|STRIP|STRIPS|SHEET|SHEETS|ROL|ROLL|ROLLS|SQF|SQFT|SQM|SQMTR|RMT|RFT|CBM|CFT|CUM|GMS|QTL|TON|MT|HRS|HR|MON|DAY|JOB|LOT|PAIR|PAIRS|BKT|BDL|BUN|BUNDLE)\.?\s+([\d,.]+)\s+(?:PCS|NOS|KGS|KG|BOX|BOXES|CTN|CARTON|CARTOON|MTR|LTR|SET|SETS|PACK|PACKS|PKT|PKTS|BAG|BAGS|UNT|UNIT|UNITS|DOZ|D0Z|DZN|GRS|PAC|BTL|BOTTLE|CAN|DRM|DRUM|TIN|TUBE|JAR|CASE|CASES|STRIP|STRIPS|SHEET|SHEETS|ROL|ROLL|ROLLS|SQF|SQFT|SQM|SQMTR|RMT|RFT|CBM|CFT|CUM|GMS|QTL|TON|MT|HRS|HR|MON|DAY|JOB|LOT|PAIR|PAIRS|BKT|BDL|BUN|BUNDLE)\.?\s+(?:₹|Rs\.?\s*)?([\d,.]+)(?:\/-)?$/i
    );
    if (mTallyNoHsn) {
      let desc = mTallyNoHsn[1].replace(/\s+(?:D0Z|DOZ|PCS|NOS|KGS|BOX|MTR)$/i, "").trim();
      if (!isHeaderOrTotalLine(desc)) {
        let embeddedHsn = desc.match(/\(\s*(\d{4,8})\s*\)?\s*$/)?.[1] || "";
        desc = desc.replace(/\(\s*\d{4,8}\s*\)?\s*$/, "").replace(/\(\s*$/, "").trim();
        // Check next line for wrapped HSN like "39269099)" or sub-description like "Size 19'x42'" / "10 No" / "26mm"
        const nextLn = (lines[i + 1] || "").trim();
        if (!embeddedHsn && /^\(?\s*(\d{4,8})\s*\)?$/.test(nextLn)) {
          embeddedHsn = nextLn.replace(/\D/g, "");
          i += 1;
        } else if (
          nextLn &&
          nextLn.length >= 2 &&
          nextLn.length <= 42 &&
          !/^\d{1,3}\s+[A-Za-z]/.test(nextLn) &&
          !/(?:CGST|SGST|IGST|UTGST|OUT\s*PUT|IN\s*PUT|ROUND\s*OFF|TOTAL|SUB\s*TOTAL|FREIGHT|₹)/i.test(nextLn) &&
          !/^[\d,.\s]+$/.test(nextLn)
        ) {
          desc = `${desc} ${nextLn}`.trim();
          i += 1;
        }
        const qty = numFn(mTallyNoHsn[2]) || 1;
        const rate = numFn(mTallyNoHsn[4]);
        const taxable = numFn(mTallyNoHsn[5]) || round2(qty * rate);
        if (rate > 0 || taxable > 0) {
          items.push({
            description: desc,
            hsnCode: embeddedHsn,
            qty,
            unit: mTallyNoHsn[3].toUpperCase().replace(/^D0Z$/, "DOZ"),
            rate,
            gstRate: 18,
            taxableAmount: round2(taxable),
            taxAmount: 0,
            lineTotal: round2(taxable),
          });
          continue;
        }
      }
    }

    // Pattern 1g: Foreign USD Commercial Import Invoice ("1  ITEM DESC  KGS  26694.00  $ 1.10  $ 29,363.40")
    const mUsdComm = line.match(
      /^\d{1,3}\s*[.)]?\s+([A-Za-z][A-Za-z0-9\s\-/&,.()]{2,95}?)\s+(KGS|KG|PCS|NOS?|CTN|CARTONS?|SETS?|BOX|MTR|SQM|PCS\.?|UNIT|UNITS|DOZ|PRS|PAIRS?)\s+([\d,.]+)\s+(?:US\s*)?\$\s*([\d,.]+)\s+(?:US\s*)?\$\s*([\d,.]+)$/i
    );
    if (mUsdComm && !isHeaderOrTotalLine(mUsdComm[1])) {
      const qty = numFn(mUsdComm[3]) || 1;
      const rate = numFn(mUsdComm[4]);
      const amt = numFn(mUsdComm[5]) || round2(qty * rate);
      if (amt > 0) {
        items.push({
          description: mUsdComm[1].trim(),
          hsnCode: "",
          qty,
          unit: mUsdComm[2].toUpperCase().replace(/\.$/, ""),
          rate,
          gstRate: 0,
          taxableAmount: round2(amt),
          taxAmount: 0,
          lineTotal: round2(amt),
        });
        continue;
      }
    }

    // Pattern 2d: Handwritten billbook with embedded qty + HSN + slash-paise rate ("148-100 kg 16m   7214   54/20   8027")
    const mHandEmbedded = line.match(
      /^([A-Za-z0-9][A-Za-z0-9\s\-/.']{2,52}?)\s+(\d{4,8})\s+([\d,]+(?:[./][\d]{1,2})?)\s+([\d,]+(?:\.\d{1,2})?)(?:\/-)?$/
    );
    if (mHandEmbedded) {
      const descRaw = mHandEmbedded[1].trim();
      const hsn = mHandEmbedded[2];
      const rateRaw = mHandEmbedded[3].replace("/", ".");
      const rate = numFn(rateRaw);
      const amt = numFn(mHandEmbedded[4]);
      const embQtyM = descRaw.match(/(\d{1,6}(?:[-.]\d{1,3})?)\s*(kg|kgs|pcs|nos|mtr|box|bag|qtl|ton|mt|ltr|sqf|sqft|roll|set)\b/i);
      if (!isHeaderOrTotalLine(descRaw) && rate > 0 && amt > 0) {
        const parsedEmbQty = embQtyM ? Number(embQtyM[1].replace("-", ".")) : 0;
        const qty = parsedEmbQty > 0 && Math.abs(parsedEmbQty * rate - amt) <= Math.max(25, amt * 0.1)
          ? parsedEmbQty
          : round2(amt / rate) || 1;
        items.push({
          description: descRaw,
          hsnCode: hsn,
          qty,
          unit: (embQtyM?.[2] || "PCS").toUpperCase().replace(/^KG$/, "KGS"),
          rate,
          gstRate: 18,
          taxableAmount: round2(amt),
          taxAmount: 0,
          lineTotal: round2(amt),
        });
        continue;
      }
    }

    // Pattern 2e: Steel/Pipe/Industrial invoice with Size + PCS/AltQty + QTY + UNIT + Price + Amount
    // e.g. "1. STEEL TUBE SECTION  73066100  150X150  15.00  1,020.00  Kgs.  71.00  72,420.00"
    const mSteel = line.match(
      /^\d{1,3}\s*[.)]\s*([A-Za-z][A-Za-z0-9\s\-/&,.()]{2,60}?)\s+(\d{4,8})\s+([A-Za-z0-9xX*./-]{2,20})\s+([\d,.]+)\s+([\d,.]+)\s*(PCS|NOS?|KGS|KG|MT|MTS|MTR|TON|QTL|BOX|SET|BUNDLE|BDL)\.?\s+(?:₹|Rs\.?\s*)?([\d,.]+)\s+(?:₹|Rs\.?\s*)?([\d,.]+)$/i
    );
    if (mSteel) {
      const desc = `${mSteel[1].trim()} ${mSteel[3].trim()}`.trim();
      if (!isHeaderOrTotalLine(desc)) {
        const altQtyCand = numFn(mSteel[4]) || 0;
        const qty = numFn(mSteel[5]) || 1;
        const primaryUnit = mSteel[6].toUpperCase().replace(/^KG$/, "KGS").replace(/^NO$/, "NOS");
        const hdrAltMatch = text.match(/\b(PCS|NOS|PCE?|BOX|CTN|BDL|BUNDLE|SET|COIL|SHEET|BAR|LENGTH|LEN)\s+QTY\.?\s+UNIT\b/i);
        const steelAltUnit = (hdrAltMatch?.[1] || "PCS")
          .toUpperCase()
          .replace(/^PCE?$/, "PCS")
          .replace(/^NO$/, "NOS")
          .replace(/^LEN$/, "LENGTH");
        const rate = numFn(mSteel[7]);
        const taxable = numFn(mSteel[8]) || round2(qty * rate);
        if (rate > 0 || taxable > 0) {
          items.push({
            description: desc,
            hsnCode: mSteel[2],
            qty,
            unit: primaryUnit,
            ...(altQtyCand > 0 && steelAltUnit !== primaryUnit
              ? { altQty: altQtyCand, altUnit: steelAltUnit }
              : {}),
            rate,
            gstRate: 18,
            taxableAmount: round2(taxable),
            taxAmount: 0,
            lineTotal: round2(taxable),
          });
          continue;
        }
      }
    }

    // Pattern 2f: Qty-less value-only line item (standard on GST Credit/Debit Notes & Service Bills):
    // "1 Mild Steel Tube (Assorted Size)-73066100   73066100   8,175.00"
    const mValueOnly = line.match(
      /^\d{1,3}\s*[.)]?\s+([A-Za-z][A-Za-z0-9\s\-/&,.()]{2,80}?)\s+(\d{4,8})\s+(?:(?:₹|Rs\.?)\s*)?([\d,]+\.\d{2})(?:\/-)?$/
    );
    if (mValueOnly) {
      const desc = mValueOnly[1].trim();
      const hsn = mValueOnly[2];
      const taxable = numFn(mValueOnly[3]);
      if (!isHeaderOrTotalLine(desc) && taxable > 0 && !/(?:CGST|SGST|IGST|UTGST|ROUND\s*OFF|TOTAL|SUB\s*TOTAL)/i.test(desc)) {
        items.push({
          description: desc,
          hsnCode: hsn,
          qty: 1,
          unit: hsn.startsWith("99") ? "NOS" : "PCS",
          rate: round2(taxable),
          gstRate: 18,
          taxableAmount: round2(taxable),
          taxAmount: 0,
          lineTotal: round2(taxable),
        });
        continue;
      }
    }

    // Pattern 2b: NIC E-Way Bill "3. Goods Details" row (single or wrapped):
    // "87141090   BIKE GOOGLE MASK & BIKE GOOGLE MASK   2,778 PCS   36,252.90   14+14"
    // "39269099   & BACK COVER   424080.00   9.000+9.000+NE+NE+0.00"
    const mEwbItem = line.match(
      /^(\d{4,8})\s+([A-Za-z0-9&][A-Za-z0-9\s\-/&,.()]{1,75}?)\s+(?:([\d,.]+)\s+(PCS|NOS|KGS|KG|DOZ|DZN|SET|BOX|CTN|MTR|LTR|BAG|PKT|PAIR|ROL|UNT)\s+)?([\d,]+(?:\.\d{1,2}))\s+(\d+(?:\.\d+)?)\s*\+\s*(\d+(?:\.\d+)?)(?:\s*\+\s*(\d+(?:\.\d+)?|NE))?/i
    );
    if (mEwbItem) {
      const hsn = mEwbItem[1];
      const desc = mEwbItem[2].replace(/^&\s*/, "").trim();
      const qty = mEwbItem[3] ? numFn(mEwbItem[3]) || 1 : 1;
      const unit = (mEwbItem[4] || "PCS").toUpperCase();
      const taxable = numFn(mEwbItem[5]);
      const cRate = numFn(mEwbItem[6]);
      const sRate = numFn(mEwbItem[7]);
      const iRate = mEwbItem[8] && mEwbItem[8] !== "NE" ? numFn(mEwbItem[8]) : 0;
      const gstRate = iRate > 0 ? iRate : cRate + sRate;
      if (taxable > 0 && desc.length >= 2 && !isHeaderOrTotalLine(desc)) {
        items.push({
          description: desc,
          hsnCode: hsn,
          qty,
          unit,
          rate: qty > 0 ? round2(taxable / qty) : taxable,
          gstRate,
          taxableAmount: round2(taxable),
          taxAmount: round2((taxable * gstRate) / 100),
          lineTotal: round2(taxable * (1 + gstRate / 100)),
        });
        continue;
      }
    }

    // Pattern 2g: Modern SaaS / EasyAccount PDF row ("1  PORTABLE AIR COOLER  2 PCS  Rs.3,830.08  Rs.7,660.16  18%  Rs.9,038.99" + optional next line "HSN/SAC: 84796000")
    const mModernSaas = line.match(
      /^\d{1,3}\s*[.)]?\s+([A-Za-z][A-Za-z0-9\s\-/&,.()]{2,70}?)\s+([\d,.]+)\s+(PCS|NOS?|KGS|KG|BOX|CTN|MTR|LTR|SET|PKT|BAG|UNT|UNIT|UNITS|DOZ|ROL|PAIR|SQF|SQFT|SQM|RUN|MT|TON|QTL|GMS)\.?\s+(?:Rs\.?|INR|₹)\s*([\d,.]+)\s+(?:Rs\.?|INR|₹)\s*([\d,.]+)\s+(\d{1,2}(?:\.\d{1,2})?)\s*%\s+(?:Rs\.?|INR|₹)\s*([\d,.]+)$/i
    );
    if (mModernSaas) {
      const desc = cleanItemDesc(mModernSaas[1]);
      if (!isHeaderOrTotalLine(desc)) {
        let nextHsn = "";
        if (i + 1 < lines.length) {
          const hm = lines[i + 1].match(/\b(?:HSN\/SAC|HSN|SAC)\s*[:\-]?\s*(\d{3,8})\b/i);
          if (hm) nextHsn = hm[1];
        }
        const qty = numFn(mModernSaas[2]) || 1;
        const rate = numFn(mModernSaas[4]);
        const taxable = numFn(mModernSaas[5]) || round2(qty * rate);
        const gstRate = numFn(mModernSaas[6]);
        const lineTotal = numFn(mModernSaas[7]) || round2(taxable * (1 + gstRate / 100));
        items.push({
          description: desc,
          hsnCode: nextHsn,
          qty,
          unit: mModernSaas[3].toUpperCase().replace(/^KG$/, "KGS").replace(/^NO$/, "NOS"),
          rate,
          gstRate,
          taxableAmount: round2(taxable),
          taxAmount: round2(Math.max(0, lineTotal - taxable)),
          lineTotal: round2(lineTotal),
        });
        continue;
      }
    }

    // Pattern 3: Zoho / SAP / SaaS / Service invoice row (no unit column, SAC/HSN + qty + rate + GST% + total):
    // "1  Cloud Hosting Service  998314  1.00  10,000.00  18%  1,800.00  11,800.00"
    const mSaas = line.match(
      /^(?:\d{1,3}[.)]?\s+)?([A-Za-z][A-Za-z0-9\s\-/&,.()]{2,60}?)\s+(\d{4,8})\s+([\d,.]+)\s+([\d,.]+)\s+(\d{1,2}(?:\.\d{1,2})?)\s*%(?:\s+([\d,.]+))?\s+([\d,.]+)$/i
    );
    if (mSaas) {
      const desc = mSaas[1].trim();
      if (isHeaderOrTotalLine(desc)) continue;
      const qty = numFn(mSaas[3]) || 1;
      const rate = numFn(mSaas[4]);
      const gstRate = numFn(mSaas[5]);
      const taxable = round2(qty * rate);
      const taxAmt = mSaas[6] ? numFn(mSaas[6]) : round2((taxable * gstRate) / 100);
      const lineTotal = numFn(mSaas[7]) || round2(taxable + taxAmt);
      if (rate > 0 || lineTotal > 0) {
        items.push({
          description: desc,
          hsnCode: mSaas[2],
          qty,
          unit: mSaas[2].startsWith("99") ? "NOS" : "PCS",
          rate,
          gstRate,
          taxableAmount: taxable,
          taxAmount: round2(taxAmt),
          lineTotal: round2(lineTotal),
        });
        continue;
      }
    }

    // Pattern 4: Thermal 80mm POS receipt row: "Milk 1L  2 x 60.00  120.00" or "Tea  3 @ 25  75/-"
    const mPos = line.match(
      /^(?:\d{1,2}[.)]?\s+)?([A-Za-z][A-Za-z0-9\s\-/&,.()]{1,40}?)\s+([\d.]+)\s*[xX@×]\s*([\d,.]+)\s+(?:₹|Rs\.?)?\s*([\d,.]+)(?:\/-)?$/i
    );
    if (mPos) {
      const desc = mPos[1].trim();
      if (isHeaderOrTotalLine(desc)) continue;
      const qty = numFn(mPos[2]) || 1;
      const rate = numFn(mPos[3]);
      const lineTotal = numFn(mPos[4]) || round2(qty * rate);
      if (rate > 0 && Math.abs(qty * rate - lineTotal) <= Math.max(5, lineTotal * 0.35)) {
        items.push({
          description: desc,
          hsnCode: "",
          qty,
          unit: "PCS",
          rate,
          gstRate: 0,
          taxableAmount: round2(lineTotal),
          taxAmount: 0,
          lineTotal: round2(lineTotal),
        });
        continue;
      }
    }

    // Pattern 5: Compact tabular row with unit
    const mBasic = line.match(
      /^(?:\d{1,3}[.)]?\s+)?([A-Za-z][A-Za-z0-9\s\-/&,.]{2,50}?)\s+(?:(\d{4,8})\s+)?([\d,.]+)\s+(PCS|NOS|KGS|KG|BOX|CTN|MTR|LTR|SET|PKT|BAG|DOZ|ROL|PAIR)\s+([\d,.]+)(?:\/-)?(?:\s+(\d{1,2})%?)?(?:\s+([\d,.]+)(?:\/-)?)?$/i
    );
    if (mBasic) {
      const desc = mBasic[1].trim();
      if (isHeaderOrTotalLine(desc)) continue;
      const qty = numFn(mBasic[3]) || 1;
      const rate = numFn(mBasic[5]);
      if (rate > 0) {
        const gstRate = mBasic[6] ? numFn(mBasic[6]) : 18;
        const taxable = round2(qty * rate);
        items.push({
          description: desc,
          hsnCode: mBasic[2] || "",
          qty,
          unit: mBasic[4].toUpperCase(),
          rate,
          gstRate,
          taxableAmount: taxable,
          taxAmount: round2((taxable * gstRate) / 100),
          lineTotal: mBasic[7] ? numFn(mBasic[7]) : round2(taxable * (1 + gstRate / 100)),
        });
        continue;
      }
    }

    // Pattern 6: Handwritten / Cash Memo / Carbon-Copy Billbook row (no HSN, no unit, optional "Rs." / "/-" / split "Rs. | P."):
    // "1  Cotton Shirt  5  450  2250/-" or "Painting Work  2  1500/-  3000" or "Door Frame  4  250  1000  -"
    const mHand = line.match(
      /^(?:(\d{1,2})[.)]?\s+)?([A-Za-z][A-Za-z0-9\s\-/&,.()]{2,48}?)\s{2,}([\d,.OlI]{1,8})(?:\s+(?:XL|XXL|L|M|S|\d{1,2}x\d{1,2}|\d{2}))?\s+(?:₹|Rs\.?\s*|£|\$)?([\d,.OlI]{1,12})(?:\/-|\s*-)?\s+(?:₹|Rs\.?\s*|£|\$)?([\d,.OlI]{1,14})(?:\/-|\s*-|\s+00)?$/i
    );
    if (mHand) {
      const desc = mHand[2].trim();
      if (isHeaderOrTotalLine(desc)) continue;
      const qty = parseOcrNum(mHand[3]);
      const rate = parseOcrNum(mHand[4]);
      const amt = parseOcrNum(mHand[5]);
      if (qty > 0 && rate > 0 && amt > 0 && Math.abs(qty * rate - amt) <= Math.max(5, amt * 0.08)) {
        items.push({
          description: desc,
          hsnCode: "",
          qty,
          unit: "PCS",
          rate,
          gstRate: 0,
          taxableAmount: round2(amt),
          taxAmount: 0,
          lineTotal: round2(amt),
        });
        continue;
      }
    }

    // Pattern 7: UK/Commonwealth tradesman/service pad or simple 2-column invoice ("Plumbing Repair   450.00")
    const mTwoCol = line.match(
      /^(?:(\d{1,2})[.)]?\s+)?([A-Za-z][A-Za-z0-9\s\-/&,.()]{3,52}?)\s{3,}(?:₹|Rs\.?\s*|£|\$)?([\d,.]{2,12})(?:\/-)?$/i
    );
    if (mTwoCol && !/\b(date|inv|bill|no\.?|gstin|pan|phone|mob|tel|code|pin|zip|vat|acc|ifsc)\b/i.test(mTwoCol[2])) {
      const desc = mTwoCol[2].trim();
      if (!isHeaderOrTotalLine(desc)) {
        const amt = numFn(mTwoCol[3]);
        if (amt > 0 && amt < 100000000) {
          items.push({
            description: desc,
            hsnCode: "",
            qty: 1,
            unit: "NOS",
            rate: amt,
            gstRate: 0,
            taxableAmount: round2(amt),
            taxAmount: 0,
            lineTotal: round2(amt),
          });
        }
      }
    }

    if (items.length >= 60) break;
  }

  // Also handle Pattern 2c `mTallyNoHsn` & Pattern 2 `mTally` for `Rate (Incl. of Tax)` + `Rate` already updated!
  // Let's re-check `mTally` group indices:
  // mTally[1]=desc, mTally[2]=hsn, mTally[3]=gstFromCol, mTally[4]=qty, mTally[5]=unit, mTally[6]=rate, mTally[7]=discPct, mTally[8]=taxable
  return items;
}

export interface PdfInvoiceSegment {
  pageRange: string;
  text: string;
  usedOcr: boolean;
}

/**
 * Splits a multi-page PDF into distinct invoice segments.
 * - Different Invoice No. / Doc No. => ALWAYS split into a separate voucher!
 * - Repeated "TAX INVOICE" / "CREDIT NOTE" / "DEBIT NOTE" / "ORIGINAL FOR RECIPIENT"
 *   with blank or changed party/date => split!
 * - "DUPLICATE FOR TRANSPORTER" / "Page 2 of 2" with SAME Invoice No. => keep merged!
 */
export function splitPdfPagesIntoInvoices(pages: PdfExtractedPage[]): PdfInvoiceSegment[] {
  if (pages.length === 0) return [];
  const segments: Array<{ startPage: number; endPage: number; invNo: string; text: string; usedOcr: boolean; isEwayOnly: boolean }> = [];

  for (const page of pages) {
    const t = page.text || "";
    const trimmed = t.trim();
    if (!trimmed) continue;
    const invNo = quickExtractInvoiceNo(t);
    const ewayOnly = isStandaloneEwayBillText(t);
    const isNewDocHeader = !ewayOnly && /\b(TAX\s+INVOICE|RETAIL\s+INVOICE|COMMERCIAL\s+INVOICE|PROFORMA\s+INVOICE|BILL\s+OF\s+SUPPLY|CASH\s+MEMO|CREDIT\s+NOTE|DEBIT\s+NOTE|JOURNAL\s+VOUCHER|PURCHASE\s+ORDER|PURCHASE\s+REQUISITION|PURCHASE\s+REQUIREMENT|ORIGINAL\s+FOR\s+RECIPIENT)\b/i.test(t);
    const isContinuationCopy = /\b(DUPLICATE\s+FOR\s+TRANSPORTER|TRIPLICATE\s+FOR\s+SUPPLIER|PAGE\s*[2-9]\s*OF\s*\d+)\b/i.test(t);
    const prevContinues = Boolean(
      segments.length > 0 && /continued\s+to\s+page\s+(?:number|no\.?)\s*\d+/i.test(segments[segments.length - 1].text)
    );

    if (segments.length === 0) {
      segments.push({ startPage: page.pageNo, endPage: page.pageNo, invNo, text: t, usedOcr: page.usedOcr, isEwayOnly: ewayOnly });
      continue;
    }

    const prev = segments[segments.length - 1];
    const sameInv = Boolean(invNo && prev.invNo && invNo.toUpperCase() === prev.invNo.toUpperCase());
    const diffInv = Boolean(invNo && prev.invNo && invNo.toUpperCase() !== prev.invNo.toUpperCase());
    const prevIsSparseCover =
      prev.text.replace(/\s+/g, " ").trim().length < 480 &&
      !/\b(?:Total|Amount\s+Chargeable|Grand\s+Total|HSN\/SAC)\b/i.test(prev.text) &&
      !prev.invNo;

    // Keep cover/IRN/buyer-only Page 1 merged with Page 2 (fixes Credit Note Printing.pdf & Credit Note_4.pdf!)
    if (prevIsSparseCover && !ewayOnly) {
      prev.endPage = page.pageNo;
      prev.text = `${prev.text}\n${t}`;
      prev.usedOcr = prev.usedOcr || page.usedOcr;
      if (invNo) prev.invNo = invNo;
      continue;
    }

    // Paired E-Way Bill + Tax Invoice (in EITHER page order!) stay combined so Tax Invoice owns numbers
    // while E-Way Bill supplies vehicleNo & ewayBillNo!
    if ((prev.isEwayOnly && isNewDocHeader && (sameInv || !invNo || !prev.invNo)) || (ewayOnly && !prev.isEwayOnly && (sameInv || !invNo || !prev.invNo))) {
      prev.endPage = page.pageNo;
      // Put Tax Invoice FIRST so header/items/totals come from the actual invoice, never from the E-Way summary
      prev.text = prev.isEwayOnly ? `${t}\n\f\n${prev.text}` : `${prev.text}\n\f\n${t}`;
      prev.isEwayOnly = false;
      prev.usedOcr = prev.usedOcr || page.usedOcr;
      if (invNo && (!prev.invNo || prev.invNo.length < invNo.length)) prev.invNo = invNo;
      continue;
    }

    if (!prevContinues && (diffInv || (isNewDocHeader && !isContinuationCopy && !sameInv))) {
      segments.push({ startPage: page.pageNo, endPage: page.pageNo, invNo, text: t, usedOcr: page.usedOcr, isEwayOnly: ewayOnly });
    } else {
      prev.endPage = page.pageNo;
      // Avoid duplicating tax/item lines when Page 2 is an attached Duplicate/Triplicate copy of the same invoice,
      // while ALWAYS keeping actual multi-page invoice continuation pages ("continued to page number 2")!
      if (prevContinues || !isContinuationCopy) {
        prev.text = `${prev.text}\n${t}`;
      }
      prev.usedOcr = prev.usedOcr || page.usedOcr;
      if (!prev.invNo && invNo) prev.invNo = invNo;
    }
  }

  return segments.map((s) => ({
    pageRange: s.startPage === s.endPage ? `p.${s.startPage}` : `p.${s.startPage}-${s.endPage}`,
    text: s.text,
    usedOcr: s.usedOcr,
  }));
}

export function buildComplianceFlags(inv: Omit<ParsedBatchInvoice, "gstComplianceFlags">): string[] {
  const flags: string[] = [];
  if (!inv.invoiceNo) flags.push("Missing Invoice/Bill No.");
  if (!inv.partyName) flags.push("Missing Party Name — verify manually");
  const b2clThreshold = inv.invoiceDate && inv.invoiceDate < "2024-11-01" ? 250000 : 100000;
  if (inv.voucherType === "SALES" && inv.grandTotal > b2clThreshold && !inv.partyGstin) {
    flags.push(
      `B2C Large check: >₹${b2clThreshold === 250000 ? "2.5L" : "1L"} without Buyer GSTIN (inter-state GSTR-1 Table 5A)`
    );
  }
  if (inv.partyGstin && !verifyGstinChecksum(inv.partyGstin)) {
    flags.push("Invalid Party GSTIN checksum/format");
  }
  if (inv.items.some((it) => !it.hsnCode)) {
    flags.push("Missing HSN/SAC on one or more line items");
  }
  const taxSum = round2(inv.cgstAmount + inv.sgstAmount + inv.igstAmount);
  if (taxSum > 0 && inv.gstAmount > 0 && Math.abs(taxSum - inv.gstAmount) > 2) {
    flags.push(`Tax breakup diff: ₹${round2(Math.abs(taxSum - inv.gstAmount))}`);
  }
  if (inv.taxableAmount > 0 && inv.gstAmount >= 0 && inv.grandTotal > 0) {
    const freightAlreadyInTaxable =
      inv.freightAmount > 0 &&
      inv.items.length > 0 &&
      Math.abs(inv.taxableAmount - (round2(inv.items.reduce((s, it) => s + (it.taxableAmount ?? it.qty * it.rate), 0)) + inv.freightAmount)) <= 2;
    const expectedGrand = round2(inv.taxableAmount + inv.gstAmount + (freightAlreadyInTaxable ? 0 : inv.freightAmount) + inv.roundOff);
    if (Math.abs(expectedGrand - inv.grandTotal) > 3) {
      flags.push(`Total math check: expected ₹${expectedGrand.toFixed(2)} vs ₹${inv.grandTotal.toFixed(2)}`);
    }
  }
  const counterpartyState =
    inv.voucherType === "PURCHASE" || inv.voucherType === "DEBIT_NOTE"
      ? (inv.sellerGstin || "").slice(0, 2)
      : (inv.partyGstin || "").slice(0, 2);
  const selfState =
    inv.voucherType === "PURCHASE" || inv.voucherType === "DEBIT_NOTE"
      ? (inv.buyerGstin || "").slice(0, 2)
      : (inv.sellerGstin || "").slice(0, 2);
  if (selfState.length === 2 && counterpartyState.length === 2 && selfState !== counterpartyState) {
    if (inv.cgstAmount > 0 || inv.sgstAmount > 0) flags.push("Inter-state GSTINs but CGST/SGST present (expect IGST)");
  } else if (selfState.length === 2 && counterpartyState.length === 2 && selfState === counterpartyState) {
    if (inv.igstAmount > 0) flags.push("Intra-state GSTINs but IGST present (expect CGST+SGST)");
  }
  if (inv.isHandwrittenOrScanned) {
    flags.push("Handwritten/Scanned OCR — verify all digits before Confirm");
  }
  if (inv.isDuplicate) {
    flags.push("Possible duplicate Invoice No.");
  }
  return flags;
}

export function parseInvoiceTextSegment(opts: {
  id: string;
  sourceFileName: string;
  pageRange: string;
  text: string;
  usedOcr: boolean;
  isImage?: boolean;
  entityGstin?: string;
  voucherTypeHint?: string;
  visionStructured?: {
    voucherType?: string;
    partyName?: string;
    partyGstin?: string;
    sellerGstin?: string;
    supplierInvoiceNo?: string;
    invoiceDate?: string;
    placeOfSupply?: string;
    vehicleNo?: string;
    ewayBillNo?: string;
    taxableAmount?: number;
    cgstAmount?: number;
    sgstAmount?: number;
    igstAmount?: number;
    gstAmount?: number;
    freightAmount?: number;
    roundOff?: number;
    grandTotal?: number;
    items?: ParsedInvoiceItem[];
  } | null;
}): ParsedBatchInvoice {
  const { text } = opts;
  const vs = opts.visionStructured;
  // When a Tax Invoice is paired with an appended E-Way Bill page (separated by \f),
  // extract header/items/taxes strictly from the Tax Invoice section to avoid double-counting taxes & items!
  const fPages = text.split("\f");
  const invoiceOnlyText =
    fPages.length > 1
      ? fPages.filter((pg) => !isStandaloneEwayBillText(pg)).join("\n") || fPages[0]
      : text;
  const isGstCert = isGstRegistrationCertText(text);
  const isCustomBoe = !isGstCert && isCustomsBoeText(text);
  const isLedger = !isGstCert && !isCustomBoe && isPartyLedgerStatementText(text);
  const isQuotation = !isGstCert && !isCustomBoe && !isLedger && isQuotationEstimateText(text);
  const isEwayOnly = !isGstCert && !isCustomBoe && !isLedger && !isQuotation && isStandaloneEwayBillText(text, opts.sourceFileName);
  const isShippingDoc =
    !isGstCert &&
    !isCustomBoe &&
    !isLedger &&
    !isQuotation &&
    !isEwayOnly &&
    !/\btax\s+invoice\b|\bcommercial\s+invoice\b/i.test(text) &&
    (/\b(?:detailed\s+)?packing\s+list\b|\bbill\s+of\s+lading\b|\bsea\s+waybill\b|\bair\s+waybill\b|\bnotify\s+party\b[\s\S]{0,400}\b(?:vessel|container\s*no|port\s*of\s*loading)\b/i.test(
      text
    ) ||
      (/(?:^|[\s_\-])(?:bol|bl)(?:[\s_\-\.]|$)|packing\s*list/i.test(opts.sourceFileName) &&
        !/\b(?:cgst|sgst|igst)\b/i.test(text)));
  const ewayExtracted = isEwayOnly ? extractEwayBillFields(text) : null;

  const allGstins = extractAllGstinsRobust(invoiceOnlyText);
  const headerSeller = isEwayOnly
    ? { name: ewayExtracted?.sellerName || "", gstin: ewayExtracted?.sellerGstin || "", headerLines: [] }
    : isCustomBoe
      ? {
          name: (() => {
            const pcM = text.match(/\bPort\s*Code\b[\s\S]{0,80}?\r?\n\s*([A-Z]{2,6}\d[A-Z0-9]{0,2})/i);
            return pcM ? `Customs BOE (${pcM[1].toUpperCase()})` : "Customs Bill of Entry";
          })(),
          gstin: allGstins[0] || "",
          headerLines: [],
        }
      : extractHeaderSellerBlock(invoiceOnlyText);
  const sellerName = headerSeller.name || "";
  const billTo = isEwayOnly
    ? { name: ewayExtracted?.buyerName || "", gstin: ewayExtracted?.buyerGstin || "", pan: (ewayExtracted?.buyerGstin || "").slice(2, 12), placeOfSupply: "" }
    : extractBillToBlock(invoiceOnlyText);
  const buyerName = billTo.name || "";
  const rawBuyerGstin = (billTo.gstin || "").toUpperCase();
  const rawSellerGstin = (
    headerSeller.gstin ||
    allGstins.find((g) => g !== rawBuyerGstin) ||
    ""
  ).toUpperCase();
  const resolvedBuyerGstin = (
    rawBuyerGstin ||
    allGstins.find((g) => g !== rawSellerGstin) ||
    ""
  ).toUpperCase();

  const docCategory: DetectedDocumentCategory = isGstCert
    ? "GST_CERTIFICATE"
    : isCustomBoe
      ? "CUSTOMS_BOE"
      : isLedger
        ? "LEDGER_STATEMENT"
        : isQuotation
          ? "QUOTATION_ESTIMATE"
          : isEwayOnly
            ? "EWAY_BILL_ONLY"
            : isShippingDoc
              ? "TRACKING_SHEET"
              : "TAX_INVOICE";

  const voucherType: DetectedVoucherType =
    vs?.voucherType &&
    ["SALES", "PURCHASE", "CREDIT_NOTE", "DEBIT_NOTE", "JOURNAL", "PURCHASE_ORDER", "PURCHASE_REQUISITION"].includes(
      vs.voucherType.toUpperCase()
    )
      ? (vs.voucherType.toUpperCase() as DetectedVoucherType)
      : isLedger
        ? "JOURNAL"
        : detectVoucherType(
            invoiceOnlyText,
            (vs?.sellerGstin || rawSellerGstin).toUpperCase(),
            resolvedBuyerGstin,
            opts.entityGstin,
            opts.voucherTypeHint
          );

  const resolvedDocCategory: DetectedDocumentCategory =
    docCategory !== "TAX_INVOICE"
      ? docCategory
      : voucherType === "CREDIT_NOTE" || voucherType === "DEBIT_NOTE"
        ? "CREDIT_DEBIT_NOTE"
        : voucherType === "PURCHASE_ORDER"
          ? "PURCHASE_ORDER"
          : voucherType === "PURCHASE_REQUISITION"
            ? "PURCHASE_REQUISITION"
            : voucherType === "JOURNAL"
              ? "JOURNAL_SERVICE"
              : "TAX_INVOICE";

  const isPurchaseSide = voucherType === "PURCHASE" || voucherType === "DEBIT_NOTE";
  const sellerGstin = (
    vs?.sellerGstin ||
    (isPurchaseSide ? vs?.partyGstin : "") ||
    rawSellerGstin
  ).toUpperCase();
  const buyerGstin = (
    (vs as { buyerGstin?: string } | null | undefined)?.buyerGstin ||
    (!isPurchaseSide ? vs?.partyGstin : "") ||
    resolvedBuyerGstin
  ).toUpperCase();

  // For SALES/CREDIT_NOTE, counterparty is Buyer (Bill To). For PURCHASE/DEBIT_NOTE, counterparty is Seller (header/Supplier Bill from).
  // Never leave partyName empty when the opposite side was clearly extracted (prevents OCR gaps from wiping party info).
  let partyName = (vs?.partyName || "").trim();
  let partyGstin = (vs?.partyGstin || "").toUpperCase();
  if (!partyName) {
    if (voucherType === "SALES" || voucherType === "CREDIT_NOTE") {
      partyName = buyerName || sellerName;
    } else {
      partyName = sellerName || buyerName;
    }
  }
  if (!partyGstin) {
    partyGstin = voucherType === "SALES" || voucherType === "CREDIT_NOTE" ? buyerGstin : sellerGstin;
  }
  const panFromText = invoiceOnlyText.match(PAN_RE)?.[1] || "";
  const partyPan = partyGstin.length >= 12 ? partyGstin.slice(2, 12) : billTo.pan || panFromText;

  const boeNoM = isCustomBoe
    ? text.match(/\bPort\s*Code\s+BE\s*No\s+BE\s*Date[\s\S]{0,60}?\r?\n\s*[A-Z0-9]{4,8}\s+(\d{5,10})\s+(\d{2}\/\d{2}\/\d{4})/i)
    : null;
  const invoiceNo = (
    vs?.supplierInvoiceNo ||
    boeNoM?.[1] ||
    ewayExtracted?.docNo ||
    quickExtractInvoiceNo(invoiceOnlyText) ||
    quickExtractInvoiceNo(text) ||
    ""
  )
    .replace(/[_\s.,;|]+$/g, "")
    .trim();
  const invDateMatch =
    invoiceOnlyText.match(/(?:Supplier\s+Inv(?:oice)?\s*No\.?\s*&?\s*Date\.?|Reference\s+No\.?\s*&?\s*Date\.?)[\s\S]{0,100}?dt\.?\s+(\d{1,2}[-/\s](?:\d{1,2}|[A-Za-z]{3,9})[-/\s](?:20)?\d{2})/i) ||
    invoiceOnlyText.match(/(?:invoice\s*date|invoicedate|inv\.?\s*date|bill\s*date|dated|date)\s*[:\-.]?\s*\r?\n?\s*[:\-]?\s*(\d{1,2}[-/.\s](?:\d{1,2}|[A-Za-z]{3,9})[-/.\s](?:20)?\d{2}|20\d{2}[-/]\d{2}[-/]\d{2})/i) ||
    invoiceOnlyText.match(/\b(\d{1,2}[-/][A-Za-z]{3}[-/](?:20)?\d{2}|\d{1,2}[-/]\d{1,2}[-/](?:20)?\d{2}|20\d{2}[-/]\d{2}[-/]\d{2})\b/);
  // Clipped-year recovery (e.g. OCR read "22-May-" on invoice "NTI/1584/26-27") — derive exact year from FY in invoiceNo!
  let clippedDateRaw = "";
  if (!invDateMatch) {
    const clipM = invoiceOnlyText.match(/\b(\d{1,2})[-/](Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[-/]?(?:\s|$)/i);
    const fyM = invoiceNo.match(/\b(20)?(\d{2})[-/](\d{2})\b/);
    if (clipM && fyM) {
      const mIdx = ["jan","feb","mar","apr","may","jun","jul","aug","sep","oct","nov","dec"].indexOf(clipM[2].toLowerCase()) + 1;
      const y1 = 2000 + Number(fyM[2]);
      const y2 = 2000 + Number(fyM[3]);
      if (Math.abs(y2 - y1) === 1 && y1 >= 2017 && y1 <= 2035) {
        const yr = mIdx >= 4 ? y1 : y2;
        clippedDateRaw = `${clipM[1]}-${clipM[2]}-${yr}`;
      }
    }
  }
  const parsedInvDate = normalizeInvoiceDate(vs?.invoiceDate || boeNoM?.[2] || ewayExtracted?.docDate || invDateMatch?.[1] || clippedDateRaw || "");
  const curMaxYr = new Date().getUTCFullYear() + 1;
  const parsedYr = Number(parsedInvDate.slice(0, 4));
  const invoiceDate = parsedYr >= 2017 && parsedYr <= curMaxYr ? parsedInvDate : new Date().toISOString().slice(0, 10);

  const origInvM = invoiceOnlyText.match(
    /Original\s+Invoice\s+No\.?\s*(?:&|and)?\s*Date\.?[\s\S]{0,80}?\b([A-Z0-9][A-Z0-9/\-_]{0,28})\s+dt\.?\s*(\d{1,2}[-/\s][A-Za-z0-9]{2,3}[-/\s](?:20)?\d{2})/i
  );
  const originalInvoiceNo = (vs as { originalInvoiceNo?: string } | null | undefined)?.originalInvoiceNo || origInvM?.[1]?.trim() || undefined;
  const originalInvoiceDate =
    (vs as { originalInvoiceDate?: string } | null | undefined)?.originalInvoiceDate ||
    (origInvM?.[2] ? normalizeInvoiceDate(origInvM[2]) : undefined);

  // Tally wraps 64-char hex IRN across two lines with a trailing hyphen (e.g. "c296...bde-\na992...43a5")
  const irnM = invoiceOnlyText.match(/\bIRN\s*[:\-]?\s*([0-9a-f]{20,64}(?:\s*-\s*\r?\n\s*[0-9a-f]{6,44}|\s+[0-9a-f]{8,44})?)/i);
  const irnRawClean = irnM?.[1] ? irnM[1].replace(/[-\s]+/g, "").toLowerCase() : "";
  const ackM = invoiceOnlyText.match(/\bAck\.?\s*No\.?\s*[:\-]?\s*(\d{10,20})/i);
  const ackDtM = invoiceOnlyText.match(/\bAck\.?\s*Date\s*[:\-]?\s*(\d{1,2}[-/\s][A-Za-z0-9]{2,3}[-/\s](?:20)?\d{2})/i);
  const irnNo =
    (vs as { irnNo?: string } | null | undefined)?.irnNo ||
    (irnRawClean.length >= 32 ? irnRawClean.slice(0, 64) : undefined);
  const irnAckNo = (vs as { irnAckNo?: string } | null | undefined)?.irnAckNo || ackM?.[1] || undefined;
  const irnAckDate =
    (vs as { irnAckDate?: string } | null | undefined)?.irnAckDate ||
    (ackDtM?.[1] ? normalizeInvoiceDate(ackDtM[1]) : undefined);

  const pageNoM = invoiceOnlyText.match(/\(?\s*Page\s*(?:No\.?|Number)?\s*(\d{1,2})\s*\)?/i);
  const pageNumber =
    Number((vs as { pageNumber?: number } | null | undefined)?.pageNumber) ||
    (pageNoM ? Number(pageNoM[1]) : undefined);
  const isContinuationPage = Boolean(
    (vs as { isContinuationPage?: boolean } | null | undefined)?.isContinuationPage ||
      (pageNumber && pageNumber >= 2) ||
      /\bTax\s+Invoice\s*\(\s*Page\s*[2-9]/i.test(invoiceOnlyText)
  );

  const dueDateMatch = invoiceOnlyText.match(/Due\s*Date\s*[:\-.]?\s*\r?\n?\s*(\d{1,2}[-/.\s](?:\d{1,2}|[A-Za-z]{3,9})[-/.\s](?:20)?\d{2}|20\d{2}[-/]\d{2}[-/]\d{2})/i);
  const dueDate = dueDateMatch ? normalizeInvoiceDate(dueDateMatch[1]) : undefined;

  // Service / Billing Period extraction
  const svcPeriodMatch = invoiceOnlyText.match(
    /(?:service\s*period|billing\s*period|for\s+the\s+period|period\s*covered|subscription\s*period|rental\s*period|amc\s*period)\s*[:\-.]?\s*(?:from\s*)?(\d{1,2}[-/.\s](?:\d{1,2}|[A-Za-z]{3,9})[-/.\s](?:20)?\d{2}|20\d{2}[-/]\d{2}[-/]\d{2})\s*(?:to|–|—|-|till|until)\s*(\d{1,2}[-/.\s](?:\d{1,2}|[A-Za-z]{3,9})[-/.\s](?:20)?\d{2}|20\d{2}[-/]\d{2}[-/]\d{2})/i
  );
  const serviceFromDate = svcPeriodMatch ? normalizeInvoiceDate(svcPeriodMatch[1]) : undefined;
  const serviceToDate = svcPeriodMatch ? normalizeInvoiceDate(svcPeriodMatch[2]) : undefined;

  // Pull vehicleNo & ewayBillNo from full text (handles Tally 2-column grid where value is 1–2 lines below label!)
  const vehDirectMatch = text.match(/(?:Motor\s+)?Vehic(?:h)?le\s*No\.?\s*[:\-.]?\s*\r?\n?\s*([A-Z]{2}\s*\d{1,2}\s*[A-Z]{0,3}\s*\d{4})/i);
  const vehGridIdx = text.search(/Motor\s+Vehicle\s*No\.?|Bill\s+of\s+Lading\/LR-RR\s*No\.?/i);
  const vehGridMatch =
    !vehDirectMatch && vehGridIdx >= 0
      ? text.slice(vehGridIdx, vehGridIdx + 220).match(/\b([A-Z]{2}\s*\d{1,2}\s*[A-Z]{1,3}\s*\d{4})\b/)
      : null;
  const vehicleNo =
    (vs?.vehicleNo || ewayExtracted?.vehicleNo || vehDirectMatch?.[1] || vehGridMatch?.[1] || "")
      .replace(/\s+/g, "")
      .toUpperCase() || undefined;
  const ewbDirectMatch = text.match(/E-?\s*w\s*a\s*y\s*Bill(?:\s*No\.?)?\s*[:\-.]?\s*\r?\n?\s*(\d{4}\s*\d{4}\s*\d{4}|\d{12})/i);
  const ewbGridIdx = text.search(/e-?\s*W\s*a\s*y\s*Bill\s*No\.?/i);
  const ewbGridMatch =
    !ewbDirectMatch && ewbGridIdx >= 0
      ? text.slice(ewbGridIdx, ewbGridIdx + 180).match(/(?<!\d)(\d{4}\s*\d{4}\s*\d{4})(?!\d)/)
      : null;
  const ewayBillNo =
    (vs?.ewayBillNo || ewayExtracted?.ewayBillNo || (ewbDirectMatch?.[1] || ewbGridMatch?.[1] || "").replace(/\s+/g, "")).trim() ||
    undefined;
  const ewbDtRaw = (vs as { ewayDate?: string } | undefined)?.ewayDate || ewayExtracted?.ewayDate || text.match(/(?:e-?\s*Way\s*Bill\s*Date|EWB\s*Date)\s*[:\-]?\s*(\d{1,2}[-/][A-Za-z0-9]{2,3}[-/]\d{2,4})/i)?.[1] || "";
  const ewayDate = ewbDtRaw ? normalizeInvoiceDate(ewbDtRaw) || undefined : undefined;
  const ewayValidUntil =
    ((vs as { ewayValidUntil?: string } | undefined)?.ewayValidUntil || ewayExtracted?.ewayValidUntil || text.match(/(?:Valid\s*Upto|Valid\s*Until)\s*[:\-]?\s*(\d{1,2}[-/][A-Za-z0-9]{2,3}[-/]\d{2,4}(?:\s+\d{1,2}:\d{2})?)/i)?.[1] || "").trim() ||
    undefined;
  const transporterId =
    ((vs as { transporterId?: string } | undefined)?.transporterId || ewayExtracted?.transporterId || text.match(/Transporter\s*ID\s*[:\-]?\s*([0-9A-Z]{10,15})/i)?.[1] || "").trim().toUpperCase() ||
    undefined;
  const transporterName =
    ((vs as { transporterName?: string } | undefined)?.transporterName || ewayExtracted?.transporterName || text.match(/(?:Transporter\s*Name|Dispatched\s*through)\s*[:\-]?\s*([^\r\n,|]{2,80})/i)?.[1] || "").trim() ||
    undefined;
  const rawMode =
    ((vs as { transportMode?: string; transMode?: string } | undefined)?.transportMode || (vs as { transMode?: string } | undefined)?.transMode || ewayExtracted?.transMode || text.match(/(?:Mode\s*of\s*Transport|Transport\s*Mode)\s*[:\-]?\s*(Road|Rail|Air|Ship)/i)?.[1] || "").trim();
  const transMode = rawMode ? rawMode.charAt(0).toUpperCase() + rawMode.slice(1).toLowerCase() : undefined;
  const rawDist =
    Number((vs as { distanceKm?: number | string } | undefined)?.distanceKm || ewayExtracted?.distanceKm || text.match(/(?:Approx\.?\s*)?Distance\s*(?:\(in\s*KM\)|km)?\s*[:\-]?\s*(\d{1,5})/i)?.[1] || 0);
  const distanceKm = Number.isFinite(rawDist) && rawDist > 0 ? rawDist : undefined;

  const numParse = opts.usedOcr || opts.isImage ? parseOcrNum : parseNum;
  const grabAmt = (re: RegExp, src = invoiceOnlyText): number => {
    const m = src.match(re);
    return m ? numParse(m[1]) : 0;
  };

  // Sum all Tally/GST tax lines cleanly (ignores spaced rate tokens like "14   %" and picks end-of-line INR value!)
  const invLines = invoiceOnlyText.split(/\r?\n/);
  const sumTaxLines = (headRe: RegExp): number => {
    let sum = 0;
    let found = false;
    for (const ln of invLines) {
      if (!headRe.test(ln)) continue;
      // Ignore HSN summary table header rows
      if (/\b(?:HSN\/SAC|Rate\s+Amount|Tax\s+Rate|Tot\.?\s*Tax'ble)\b/i.test(ln)) continue;
      // Exclude trailing percentage tokens ("14 %", "9%") and read the rightmost currency amount on the line
      const cleaned = ln.replace(/\b\d{1,2}(?:\.\d{1,2})?\s*%/g, " ");
      const amtMatches = [...cleaned.matchAll(/(?:₹|Rs\.?\s*|INR\s*)?([\d,]+(?:\.\d{1,2}))(?!\d)/gi)];
      if (amtMatches.length > 0) {
        const val = numParse(amtMatches[amtMatches.length - 1][1]);
        if (val > 0 && val < 10_000_000_000) {
          sum += val;
          found = true;
        }
      }
    }
    return found ? round2(sum) : 0;
  };

  const items = Array.isArray(vs?.items) && vs!.items!.length > 0 ? vs!.items! : extractLineItemsFromText(invoiceOnlyText, Boolean(opts.usedOcr || opts.isImage));
  const itemsTaxableSum = round2(items.reduce((s, it) => s + (it.taxableAmount ?? it.qty * it.rate), 0));
  const itemsTaxSum = round2(items.reduce((s, it) => s + (it.taxAmount ?? ((it.qty * it.rate) * (it.gstRate || 0)) / 100), 0));

  // Cut off HSN/SAC Summary table below "Amount Chargeable (in words)" or "HSN/SAC Taxable/Total" when reading bottom Tax & Total rows
  const bodyEndIdx = invoiceOnlyText.search(/Amount\s+Chargeable\s*\(in\s*words\)|HSN\/SAC\s+(?:Total|Taxable)|Tax\s+Amount\s*\(in\s*words\)/i);
  const bodyText = bodyEndIdx > 200 ? invoiceOnlyText.slice(0, bodyEndIdx) : invoiceOnlyText;
  const bodyLines = bodyText.split(/\r?\n/);

  const sumTaxLinesBody = (headRe: RegExp): number => {
    let sum = 0;
    let found = false;
    for (const ln of bodyLines) {
      if (!headRe.test(ln)) continue;
      if (/\b(?:HSN\/SAC|Rate\s+Amount|Tax\s+Rate|Tot\.?\s*Tax'ble)\b/i.test(ln)) continue;
      const cleaned = ln.replace(/\b\d{1,2}(?:\.\d{1,2})?\s*%/g, " ");
      const amtMatches = [...cleaned.matchAll(/([\d,]+(?:\.\d{1,2}))(?!\d)/g)];
      if (amtMatches.length > 0) {
        const val = numParse(amtMatches[amtMatches.length - 1][1]);
        if (val > 0 && val < 10_000_000_000) {
          sum += val;
          found = true;
        }
      }
    }
    return found ? round2(sum) : 0;
  };

  // HSN/SAC Summary Total row fallback:
  //   Tally: "Total  11,566.54  41,309.04  5,783.27  5,783.27" (taxAmt < taxable)
  //   BUSY:  "Total  18,71,959.56  168476.36  168476.36  3,36,952.72" (first num IS taxable!)
  const isOcrLike = Boolean(opts.usedOcr || opts.isImage);
  let tallySubtotal = 0;
  const taxHeadGuardRe = isOcrLike
    ? /(?:OUTPUT|INPUT)?\s*(?:CGST|SGST|UTGST|IGST|lIgst|CGS\b|SGS\b)\b/i
    : /(?:OUTPUT|INPUT)?\s*(?:CGST|SGST|UTGST|IGST)\b/i;
  for (let li = 0; li < bodyLines.length; li++) {
    if (taxHeadGuardRe.test(bodyLines[li]) && li > 0) {
      const prevRaw = bodyLines[li - 1].replace(/^[\s|•'"_.,;:()\[\]{}]+|[\s|•'"_.,;:()\[\]{}]+$/g, "").trim();
      // Never treat the previous CGST/SGST/IGST/Round-off/item line's value as subtotal!
      if (/(?:CGST|SGST|UTGST|IGST|CGS\b|ROUND\s*OFF|TCS|FREIGHT|DISCOUNT|SQF|PCS|NOS|BOX|MTR|KGS?)/i.test(prevRaw)) continue;
      const sm = prevRaw.match(/^(?:₹|Rs\.?\s*)?([\d,]+\.\d{2})$/);
      if (sm) {
        tallySubtotal = numParse(sm[1]);
        break;
      }
    }
  }
  let hsnTaxable = 0;
  const hsnIdx = invoiceOnlyText.search(/HSN\/SAC[\s\S]{0,120}(?:Taxable|Total\s+Tax)/i);
  if (hsnIdx >= 0) {
    const hsnSlice = invoiceOnlyText.slice(hsnIdx, hsnIdx + 1200);
    const hsnHdrLine = hsnSlice.split(/\r?\n/).slice(0, 3).join(" ");
    const hsnTotRe = isOcrLike
      ? /^[^\n0-9A-Za-z]{0,20}\bTotal[\s:|\]]+([\d,]+\.\d{2})[\s,;|\]_]+([\d,]+\.\d{2})/im
      : /^\s*Total\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})/im;
    const hsnTotM = hsnSlice.match(hsnTotRe);
    if (hsnTotM) {
      const n1 = numParse(hsnTotM[1]);
      const n2 = numParse(hsnTotM[2]);
      // Tally puts Total Tax before Taxable Value (n1 < n2); BUSY puts Taxable Amt first (n1 > n2)
      hsnTaxable = /Taxable\s*Amt/i.test(hsnHdrLine) || n1 > n2 * 1.5 ? n1 : n2;
    }
  }

  const cgstBody = sumTaxLinesBody(
    isOcrLike
      ? /(?:^\s*[\s|•'"_—\-]*(?:OUT(?:\s*PUT)?|IN(?:\s*PUT)?|CREDIT|DEBIT|ADD|LESS)?\s*[:\-]?\s*(?:\(\+\)\s*)?(?:C\.?\s*GST|CGS\b|CENTRAL\s*(?:TAX|GST))\b)/i
      : /(?:^\s*(?:OUT(?:\s*PUT)?|IN(?:\s*PUT)?|CREDIT|DEBIT|ADD|LESS)?\s*[:\-]?\s*(?:\(\+\)\s*)?(?:C\.?\s*GST|CENTRAL\s*(?:TAX|GST))\b)/i
  );
  const sgstBody = sumTaxLinesBody(
    isOcrLike
      ? /(?:^\s*[\s|•'"_—\-]*(?:OUT(?:\s*PUT)?|IN(?:\s*PUT)?|CREDIT|DEBIT|ADD|LESS)?\s*[:\-]?\s*(?:\(\+\)\s*)?(?:S\.?\s*GST|SGS\b|UT\.?\s*GST|STATE\s*(?:TAX|GST))\b)/i
      : /(?:^\s*(?:OUT(?:\s*PUT)?|IN(?:\s*PUT)?|CREDIT|DEBIT|ADD|LESS)?\s*[:\-]?\s*(?:\(\+\)\s*)?(?:S\.?\s*GST|UT\.?\s*GST|STATE\s*(?:TAX|GST))\b)/i
  );
  const igstBody = sumTaxLinesBody(
    isOcrLike
      ? /(?:^\s*[\s|•'"_—\-]*(?:OUT(?:\s*PUT)?|IN(?:\s*PUT)?|CREDIT|DEBIT|ADD|LESS)?\s*[:\-]?\s*(?:\(\+\)\s*)?(?:[Il1]\.?\s*GST|INTEGRATED\s*(?:TAX|GST))\b)/i
      : /(?:^\s*(?:OUT(?:\s*PUT)?|IN(?:\s*PUT)?|CREDIT|DEBIT|ADD|LESS)?\s*[:\-]?\s*(?:\(\+\)\s*)?(?:I\.?\s*GST|INTEGRATED\s*(?:TAX|GST))\b)/i
  );

  const genericTaxLine = grabAmt(/\bTax\s*\(\s*\d{1,2}(?:\.\d{1,2})?\s*%\s*\)\s*(?:(?:₹|Rs\.?)\s*)?([\d,]+(?:\.\d{1,2})?)/i, invoiceOnlyText);
  const sCodePre = rawSellerGstin.length >= 2 && /^\d{2}/.test(rawSellerGstin) ? rawSellerGstin.slice(0, 2) : "";
  const bCodePre = resolvedBuyerGstin.length >= 2 && /^\d{2}/.test(resolvedBuyerGstin) ? resolvedBuyerGstin.slice(0, 2) : "";
  const posCodePre = billTo.placeOfSupply?.match(/\b(\d{2})\b/)?.[1] || "";
  const isInterPre = sCodePre && (bCodePre || posCodePre) ? sCodePre !== (posCodePre || bCodePre) : false;

  const rawCgstAmt = round2(
    vs?.cgstAmount ?? (cgstBody || sumTaxLines(/\bCGST\s*Amt\b/i) || grabAmt(/(?:\(\+\)\s*)?CGST(?:\s*(?:\(\s*@?\s*\d+(?:\.\d+)?\s*%\s*\)|@?\s*\d+(?:\.\d+)?\s*%))?\s*[:\-()]*\s*(?:(?:Rs\.?|INR|₹)\s*[:\-()]*\s*)?([\d,]+(?:\.\d{1,2})?)(?!\s*%)(?:\/-)?/i))
  );
  const rawSgstAmt = round2(
    vs?.sgstAmount ?? (sgstBody || sumTaxLines(/\bSGST\s*Amt\b/i) || grabAmt(/(?:\(\+\)\s*)?(?:SGST|UTGST)(?:\s*(?:\(\s*@?\s*\d+(?:\.\d+)?\s*%\s*\)|@?\s*\d+(?:\.\d+)?\s*%))?\s*[:\-()]*\s*(?:(?:Rs\.?|INR|₹)\s*[:\-()]*\s*)?([\d,]+(?:\.\d{1,2})?)(?!\s*%)(?:\/-)?/i))
  );
  const rawIgstAmt = round2(
    vs?.igstAmount ?? (igstBody || sumTaxLines(/\bIGST\s*Amt\b/i) || grabAmt(/(?:\(\+\)\s*)?IGST(?:\s*(?:\(\s*@?\s*\d+(?:\.\d+)?\s*%\s*\)|@?\s*\d+(?:\.\d+)?\s*%))?\s*[:\-()]*\s*(?:(?:Rs\.?|INR|₹)\s*[:\-()]*\s*)?([\d,]+(?:\.\d{1,2})?)(?!\s*%)(?:\/-)?/i))
  );
  const needGenericSplit = rawCgstAmt === 0 && rawSgstAmt === 0 && rawIgstAmt === 0 && genericTaxLine > 0;
  let cgstAmount = needGenericSplit && !isInterPre ? round2(genericTaxLine / 2) : rawCgstAmt;
  let sgstAmount = needGenericSplit && !isInterPre ? round2(genericTaxLine - cgstAmount) : rawSgstAmt;
  const igstAmount = needGenericSplit && isInterPre ? round2(genericTaxLine) : rawIgstAmt;
  const vatAmount = round2(grabAmt(/\bVAT(?:\s*(?:\(\s*@?\s*\d+(?:\.\d+)?\s*%\s*\)|@?\s*\d+(?:\.\d+)?\s*%))?\s*[:\-()]*\s*(?:(?:Rs\.?|INR|[₹£$])\s*[:\-()]*\s*)?([\d,]+\.\d{1,2})(?!\s*%)(?:\/-)?/i));
  const extraAddChargesSum = (() => {
    let total = 0;
    const addRe = /^\s*(?:Add\s*[:\-]?\s*)?(?:Freight(?:\s+on\s+(?:Sales|Purchase))?|Loading|Unloading|Packing(?:\s*(?:&|and)\s*Forwarding)?|P\s*&\s*F|Forwarding|Cartage|Handling|Labour|Coolie|Delivery\s*Charges?|Other\s*Charges?)(?:\s*Charges?)?(?:\s+\d{1,2}(?:\.\d{1,2})?\s*%)?\s*[:\-()]*\s*(?:(?:Rs\.?|INR|₹)\s*[:\-()]*\s*)?([\d,]+(?:\.\d{1,2})?)(?:\/-)?\s*$/i;
    for (const ln of bodyLines) {
      const m = ln.match(addRe);
      if (m) total += numParse(m[1]);
    }
    return round2(total);
  })();
  const freightAmount = round2(
    vs?.freightAmount ??
      (extraAddChargesSum ||
        grabAmt(/(?:^|\s)Freight(?:\s*Charges?)?\s*[:\-()]*\s*(?:(?:Rs\.?|INR|₹)\s*[:\-()]*\s*)?([\d,]+(?:\.\d{1,2})?)(?:\/-)?/i, bodyText))
  );
  const roundOffMatch = bodyText.match(/Round\s*Off\s*[:.]?\s*(?:(\(\s*-\s*\)|-)\s*)?(?:(?:Rs\.?|INR|₹)\s*)?(-?[\d,]+(?:\.\d{1,2})?)\s*(\(-\)|-\))?/i);
  const roundOffRaw = roundOffMatch ? parseNum(roundOffMatch[2]) : 0;
  const roundOffNeg = Boolean(roundOffMatch && (roundOffMatch[1] || roundOffMatch[3]));
  const roundOff = round2(vs?.roundOff ?? (roundOffNeg && roundOffRaw > 0 ? -roundOffRaw : roundOffRaw));

  // Total extraction: on Tally lines like "Total   2,880.0000 pcs   ₹ 52,876.00" (or OCR "%5,664.00" / "= 94,164.00" / "oo Total ...")
  let tallyGrandTotal = 0;
  for (let li = bodyLines.length - 1; li >= 0; li--) {
    const ln = bodyLines[li].replace(/^[\s|•'"_=\-~o]+/, "").trim();
    if (/^(?:Grand\s*)?Total\b/i.test(ln) && !/Total\s*(?:Qty|Quantity|Items|HSN|Tax|Amount\s*\(in)/i.test(ln)) {
      const rupeeAll = [...ln.matchAll(/(?:₹|Rs\.?|INR|[%¥€]|=\s*)\s*([\d,]+(?:\.\d{1,2})?)/gi)];
      if (rupeeAll.length > 1) continue; // skip multi-column HSN/SAC summary total rows
      if (rupeeAll.length === 1) {
        const val = numParse(rupeeAll[0][1]);
        if (val > 0) {
          tallyGrandTotal = val;
          break;
        }
      }
      const tailM = [...ln.matchAll(/([\d,]+\.\d{2})(?!\d)/g)];
      if (tailM.length > 0) {
        tallyGrandTotal = numParse(tailM[tailM.length - 1][1]);
        break;
      }
    }
  }
  const wordsGrandTotal = parseIndianWordsAmount(invoiceOnlyText);
  const totalDeclared =
    vs?.grandTotal ||
    tallyGrandTotal ||
    wordsGrandTotal ||
    grabAmt(/(?:Grand\s*Total|G\.?\s*Total|Total\s*Amount\s*After\s*(?:GST|Tax)|Net\s*Total|Net\s*Payable|Invoice\s*Total|Total\s*Inv(?:oice)?\s*Amt|Amount\s*Payable|Balance\s*Due|Total\s*Rs\.?)\s*[:\-()]*\s*(?:(?:Rs\.?|INR|[₹£$%=])\s*[:\-()]*\s*)?([\d,]+(?:\.\d{1,2})?)(?:\/-)?/i, invoiceOnlyText);

  // CGST == SGST statutory recovery (Indian GST law): if OCR occluded one half label (e.g. thumb shadow over "SGST 945.00"),
  // recover the twin when Grand Total (from words, declared total, or ₹/=/% row) mathematically confirms taxable + 2 * halfTax === total!
  const wordsHintForTax = parseIndianWordsAmount(invoiceOnlyText);
  const bodyTotHint = (() => {
    for (let li = bodyLines.length - 1; li >= 0; li--) {
      const m = bodyLines[li].match(/(?:₹|Rs\.?|INR|[%¥€=]|\[e)\s*([\d,]+\.\d{2})/i);
      if (m) {
        const val = numParse(m[1]);
        if (val > 0) return val;
      }
    }
    return 0;
  })();
  const refTotForTax = wordsHintForTax || bodyTotHint;
  const taxCheckBase = round2(hsnTaxable || itemsTaxableSum);
  if (igstAmount === 0 && taxCheckBase > 0 && refTotForTax > taxCheckBase) {
    if (cgstAmount > 0 && sgstAmount === 0 && Math.abs(refTotForTax - (taxCheckBase + 2 * cgstAmount)) <= 3.5) {
      sgstAmount = cgstAmount;
    } else if (sgstAmount > 0 && cgstAmount === 0 && Math.abs(refTotForTax - (taxCheckBase + 2 * sgstAmount)) <= 3.5) {
      cgstAmount = sgstAmount;
    }
  }
  const gstAmount = round2(vs?.gstAmount ?? (cgstAmount + sgstAmount + igstAmount + vatAmount || genericTaxLine || itemsTaxSum));
  const rawTaxableDeclared =
    vs?.taxableAmount ||
    (tallySubtotal && tallySubtotal !== cgstAmount && tallySubtotal !== sgstAmount && tallySubtotal !== igstAmount ? tallySubtotal : 0) ||
    hsnTaxable ||
    grabAmt(/(?:Taxable\s*(?:Amount|Value)|Total\s*(?:Amount\s*)?Before\s*(?:GST|Tax)|Tot\.?\s*Tax'?(?:a)?ble\s*Amt|Sub\s*-?\s*Total)\s*[:\-()]*\s*(?:(?:Rs\.?|INR|[₹£$])\s*[:\-()]*\s*)?([\d,]+(?:\.\d{1,2})?)(?:\/-)?/i, invoiceOnlyText);

  let taxableAmount = round2(rawTaxableDeclared || itemsTaxableSum);
  // Avoid double-counting freight when Sub Total already includes freight (e.g., Goods 8027 + Freight 150 = Sub Total 8177, GST 1472, Total 9649)
  const freightIncludedInTaxable =
    freightAmount > 0 &&
    itemsTaxableSum > 0 &&
    Math.abs(taxableAmount - (itemsTaxableSum + freightAmount)) <= 2;
  const effectiveFreight = freightIncludedInTaxable ? 0 : freightAmount;
  let grandTotal = round2(totalDeclared || taxableAmount + gstAmount + effectiveFreight + roundOff);
  // Mathematical reconciliation for an unlabeled/misc pre-tax charge line between subtotal & GST (e.g. "Trest  20,529.00")
  let resolvedFreight = round2(freightAmount);
  if (
    resolvedFreight === 0 &&
    totalDeclared > 0 &&
    taxableAmount > 0 &&
    gstAmount > 0 &&
    totalDeclared > taxableAmount + gstAmount + roundOff + 3
  ) {
    const residual = round2(totalDeclared - (taxableAmount + gstAmount + roundOff));
    for (const ln of bodyLines) {
      if (/(?:cgst|sgst|igst|utgst|cess|total|sub\s*total|round\s*off|hsn|sac|taxable)/i.test(ln)) continue;
      const amtMs = [...ln.matchAll(/([\d,]+\.\d{2})(?!\d)/g)];
      if (amtMs.length !== 1) continue;
      const val = numParse(amtMs[0][1]);
      if (val > 0 && Math.abs(val - residual) <= 1.5) {
        resolvedFreight = round2(val);
        break;
      }
    }
  }
  // Avoid double-counting an unlabeled pre-tax residual charge line (e.g. "Trest  20,529.00") as BOTH a line item AND freightAmount
  if (resolvedFreight > 0 && items.length > 1 && taxableAmount > 0) {
    const residualMatchIdx = items.findIndex(
      (it) =>
        !it.hsnCode &&
        it.gstRate === 0 &&
        Math.abs((it.taxableAmount ?? it.qty * it.rate) - resolvedFreight) <= 1.5
    );
    if (
      residualMatchIdx >= 0 &&
      Math.abs(itemsTaxableSum - resolvedFreight - taxableAmount) <= 2.5
    ) {
      items.splice(residualMatchIdx, 1);
    }
  }
  if (
    totalDeclared &&
    freightIncludedInTaxable &&
    Math.abs(totalDeclared - (taxableAmount + gstAmount + freightAmount + roundOff)) <= 2
  ) {
    // Declared total matched adding freight separately — keep freight intact
  } else if (
    !totalDeclared &&
    freightAmount > 0 &&
    taxableAmount > itemsTaxableSum &&
    Math.abs(taxableAmount - (itemsTaxableSum + freightAmount)) <= 2
  ) {
    grandTotal = round2(taxableAmount + gstAmount + roundOff);
  }
  if (taxableAmount === 0 && grandTotal > gstAmount && gstAmount > 0) {
    taxableAmount = round2(grandTotal - gstAmount - freightAmount - roundOff);
  }
  // Universal sanity guard: reject absurd OCR garbage lines/taxable values exceeding declared grand total (e.g. phone/PIN misread as 98,00,000)
  if (totalDeclared > 0 && taxableAmount > totalDeclared * 1.15) {
    const cleanItemsSum = round2(
      items
        .filter((it) => (it.taxableAmount ?? it.qty * it.rate) <= totalDeclared * 1.05)
        .reduce((s, it) => s + (it.taxableAmount ?? it.qty * it.rate), 0)
    );
    if (hsnTaxable > 0 && hsnTaxable <= totalDeclared * 1.05) {
      taxableAmount = round2(hsnTaxable);
    } else if (cleanItemsSum > 0 && cleanItemsSum <= totalDeclared * 1.05) {
      taxableAmount = cleanItemsSum;
    } else if (gstAmount > 0 && totalDeclared > gstAmount) {
      taxableAmount = round2(totalDeclared - gstAmount - effectiveFreight - roundOff);
    } else {
      taxableAmount = 0;
    }
  }
  // Drop impossible OCR-corrupted single line items whose taxable exceeds grandTotal by >15%
  const safeItems = totalDeclared > 0 && items.some((it) => (it.taxableAmount ?? it.qty * it.rate) > totalDeclared * 1.15)
    ? items.filter((it) => (it.taxableAmount ?? it.qty * it.rate) <= totalDeclared * 1.15)
    : items;
  if (safeItems.length !== items.length) {
    items.length = 0;
    items.push(...safeItems);
  }
  // Sanity-check: if HSN Summary or Amount-in-Words gives real bill total when grandTotal accidentally grabbed only GST/tax
  if (wordsGrandTotal > gstAmount && Math.abs(grandTotal - gstAmount) <= 2) {
    grandTotal = wordsGrandTotal;
    if (taxableAmount === 0 && gstAmount > 0) {
      taxableAmount = round2(grandTotal - gstAmount - freightAmount - roundOff);
    }
  } else if (hsnTaxable > 0 && grandTotal > 0 && Math.abs(grandTotal - gstAmount) <= 2 && Math.abs(hsnTaxable - gstAmount) > 10) {
    taxableAmount = round2(hsnTaxable);
    grandTotal = round2(taxableAmount + gstAmount + freightAmount + roundOff);
  }
  // If words total matches taxable + gst + roundOff closely while OCR grandTotal was distorted, prefer words total!
  if (wordsGrandTotal > 0 && Math.abs(wordsGrandTotal - grandTotal) > 3.5) {
    const expSum = taxableAmount + gstAmount + effectiveFreight + roundOff;
    if (taxableAmount > 0 && Math.abs(wordsGrandTotal - expSum) <= 3.5) {
      grandTotal = wordsGrandTotal;
    } else if (taxableAmount === 0 && gstAmount > 0 && wordsGrandTotal > gstAmount * 1.1) {
      grandTotal = wordsGrandTotal;
      taxableAmount = round2(grandTotal - gstAmount - effectiveFreight - roundOff);
    }
  }
  // Sanity-check: if tallySubtotal accidentally grabbed CGST/line-item while grandTotal - gst matches HSN Summary
  if (
    grandTotal > 0 &&
    gstAmount > 0 &&
    Math.abs(taxableAmount + gstAmount + freightAmount + roundOff - grandTotal) > Math.max(5, grandTotal * 0.02)
  ) {
    const impliedTaxable = round2(grandTotal - gstAmount - freightAmount - roundOff);
    if (
      impliedTaxable > 0 &&
      ((hsnTaxable > 0 && Math.abs(hsnTaxable - impliedTaxable) <= 5) ||
        (itemsTaxableSum > 0 && Math.abs(itemsTaxableSum - impliedTaxable) <= 5) ||
        (rawTaxableDeclared > 0 && (rawTaxableDeclared === cgstAmount || rawTaxableDeclared === sgstAmount)))
    ) {
      taxableAmount = impliedTaxable;
    }
  }

  const isHandwrittenOrScanned = Boolean(
    opts.isImage || (opts.usedOcr && items.length === 0) || (opts.usedOcr && /\b(CASH\s*MEMO|E\.\s*&\s*O\.\s*E\.?)\b/i.test(text))
  );
  const detectedLayoutFormat = detectLayoutFormatFromText(text, isHandwrittenOrScanned);
  const confidencePct = vs
    ? 86
    : isHandwrittenOrScanned
      ? items.length > 0 ? 64 : 48
      : Math.min(96, 55 + (invoiceNo ? 10 : 0) + (partyName ? 10 : 0) + (items.length > 0 ? 15 : 0) + (grandTotal > 0 ? 6 : 0));

  // Derive authoritative place of supply state from GSTIN prefix if present (prevents supplier-side state typos!)
  const sellerStateCode = sellerGstin.length >= 2 && /^\d{2}/.test(sellerGstin) ? sellerGstin.slice(0, 2) : "";
  const buyerStateCode = buyerGstin.length >= 2 && /^\d{2}/.test(buyerGstin) ? buyerGstin.slice(0, 2) : "";
  const isInterStateByGstin =
    sellerStateCode.length === 2 && buyerStateCode.length === 2 ? sellerStateCode !== buyerStateCode : igstAmount > 0;
  const supplierTaxMismatch =
    sellerStateCode.length === 2 && buyerStateCode.length === 2
      ? (isInterStateByGstin && (cgstAmount > 0 || sgstAmount > 0)) || (!isInterStateByGstin && igstAmount > 0)
      : false;
  const gstinStateCheck =
    sellerStateCode || buyerStateCode
      ? {
          sellerStateCode,
          buyerStateCode,
          isInterState: isInterStateByGstin,
          supplierTaxMismatch,
          note: supplierTaxMismatch
            ? isInterStateByGstin
              ? `Inter-state GSTINs (${sellerStateCode} -> ${buyerStateCode}) but supplier charged CGST/SGST instead of IGST`
              : `Intra-state GSTINs (${sellerStateCode} = ${buyerStateCode}) but supplier charged IGST instead of CGST+SGST`
            : undefined,
        }
      : null;

  const base: Omit<ParsedBatchInvoice, "gstComplianceFlags"> = {
    id: opts.id,
    sourceFileName: opts.sourceFileName,
    pageRange: opts.pageRange,
    voucherType,
    docCategory: resolvedDocCategory,
    detectedLayoutFormat,
    pageNumber,
    isContinuationPage,
    originalInvoiceNo,
    originalInvoiceDate,
    irnNo,
    irnAckNo,
    irnAckDate,
    partyName,
    partyGstin,
    partyPan,
    sellerGstin,
    sellerName,
    buyerName,
    buyerGstin,
    headerLines: headerSeller.headerLines,
    invoiceNo,
    invoiceDate,
    dueDate,
    serviceFromDate,
    serviceToDate,
    placeOfSupply: vs?.placeOfSupply || billTo.placeOfSupply || undefined,
    vehicleNo,
    ewayBillNo,
    ewayDate,
    ewayValidUntil,
    transporterId,
    transporterName,
    transMode,
    distanceKm,
    taxableAmount: isEwayOnly && ewayExtracted?.valueOfGoods && taxableAmount === 0 ? ewayExtracted.valueOfGoods : taxableAmount,
    cgstAmount,
    sgstAmount,
    igstAmount,
    gstAmount,
    freightAmount: resolvedFreight,
    roundOff,
    grandTotal: isEwayOnly && ewayExtracted?.valueOfGoods && grandTotal === 0 ? ewayExtracted.valueOfGoods : grandTotal,
    items,
    confidencePct,
    isHandwrittenOrScanned,
    isDuplicate: false,
    gstinStateCheck,
    rawSnippet: text.replace(/\s+/g, " ").trim().slice(0, 420),
  };

  const docFlags = buildComplianceFlags(base);
  if (resolvedDocCategory === "GST_CERTIFICATE") {
    docFlags.unshift("GST Registration Certificate (REG-06) — use for Party/Company GST verification, NOT as an invoice");
  } else if (resolvedDocCategory === "QUOTATION_ESTIMATE") {
    docFlags.unshift("Quotation / Estimate / Proforma detected — do NOT post as GST Tax Invoice");
  } else if (resolvedDocCategory === "CUSTOMS_BOE") {
    docFlags.unshift("Customs Bill of Entry (BOE) detected — use Container/BOE Import Wizard for BCD+SWS+IGST landed cost");
  } else if (resolvedDocCategory === "LEDGER_STATEMENT") {
    docFlags.unshift("Party Ledger Statement detected (NOT a single invoice) — do NOT post as Purchase/Sales voucher");
  } else if (resolvedDocCategory === "EWAY_BILL_ONLY") {
    docFlags.unshift("Standalone E-Way Bill — upload paired Tax Invoice PDF for full line-item & tax breakup");
  }
  return { ...base, gstComplianceFlags: docFlags };
}

function findCol(headers: string[], patterns: RegExp[]): number {
  for (const p of patterns) {
    const idx = headers.findIndex((h) => p.test(h));
    if (idx >= 0) return idx;
  }
  return -1;
}

/**
 * Parses Excel (`.xlsx`/`.xlsm`) or CSV/TSV sales/purchase registers from any ERP
 * (Tally, BUSY, Marg, Zoho, myBillBook, Vyapar, custom Excel templates) and groups
 * multi-line item rows into separate invoices by `(VoucherType + InvoiceNo + Date + Party)`.
 */
export function parseExcelOrCsvInvoices(opts: {
  buf: Buffer;
  fileName: string;
  voucherTypeHint?: string;
}): ParsedBatchInvoice[] {
  const lower = opts.fileName.toLowerCase();
  let rows: string[][] = [];
  if (lower.endsWith(".xlsx") || lower.endsWith(".xlsm")) {
    const sheets = readXlsxWorkbookFromBuffer(opts.buf, 2000);
    // Pick the sheet with the most non-empty rows
    sheets.sort((a, b) => b.rows.length - a.rows.length);
    rows = sheets[0]?.rows ?? [];
  } else {
    rows = parseDelimitedRows(opts.buf.toString("utf8"));
  }
  if (rows.length < 2) return [];

  // Find header row within top 12 rows
  let headerIdx = 0;
  let bestScore = -1;
  for (let r = 0; r < Math.min(12, rows.length); r++) {
    const joined = rows[r].map((c) => String(c || "").toLowerCase()).join(" ");
    let score = 0;
    if (/inv|bill|vch|doc\s*no/.test(joined)) score += 2;
    if (/date/.test(joined)) score += 2;
    if (/party|customer|buyer|supplier|ledger|name/.test(joined)) score += 2;
    if (/gstin|taxable|total|amount|qty|item|hsn/.test(joined)) score += 2;
    if (score > bestScore) {
      bestScore = score;
      headerIdx = r;
    }
  }

  const headers = rows[headerIdx].map((c) => String(c || "").trim().toLowerCase());
  const cInv = findCol(headers, [/invoice\s*(no|num|number|#)|inv\.?\s*no|bill\s*(no|#)|(?:voucher|vch)\.?\s*(no|num|number|#)|^voucher$|^vch$|doc\s*no|cheque\s*no|ref\.?\s*no/]);
  const cDate = findCol(headers, [/invoice\s*date|bill\s*date|vch\s*date|\bdate\b/]);
  const cType = findCol(headers, [/voucher\s*type|vch\.?\s*type|\bvouchertype\b|\btype\b|txn\s*type/]);
  const cParty = findCol(headers, [/party\s*name|\bpartyname\b|receiver\s*name|recipient\s*name|customer|buyer|supplier|importer\s*name|bill\s*to|particulars|ledger|^name$/]);
  let cGstin = findCol(headers, [/gstin|uin|gst\s*no/]);
  if (cGstin < 0) {
    const sampleRows = rows.slice(headerIdx + 1, headerIdx + 7).filter((rw) => rw && rw.length > 0);
    for (let ci = 0; ci < headers.length && sampleRows.length > 0; ci++) {
      if (ci === cParty || ci === cInv) continue;
      const nonEmpty = sampleRows.map((rw) => String(rw[ci] || "").trim().toUpperCase()).filter(Boolean);
      const gstHits = nonEmpty.filter((v) => /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v));
      if (nonEmpty.length > 0 && gstHits.length / nonEmpty.length >= 0.5) {
        cGstin = ci;
        break;
      }
    }
  }
  const cPos = findCol(headers, [/place\s*of\s*supply|\bpos\b|\bstate\b/]);
  const cItem = findCol(headers, [/item\s*name|item\s*desc|description|product|\bitem\b/]);
  const cHsn = findCol(headers, [/hsn|sac/]);
  const cQty = findCol(headers, [/qty|quantity/]);
  const cUnit = findCol(headers, [/unit|uqc/]);
  const isGstr1B2bSheet = headers.some((h) => /gstin\/uin\s+of\s+recipient|receiver\s+name/i.test(h));
  const cGstPct = findCol(
    headers,
    isGstr1B2bSheet
      ? [/^rate$/, /gst\s*%|gst\s*rate/, /^(?!.*applicable).*tax\s*(?:%|rate)/]
      : [/gst\s*%|gst\s*rate/, /^(?!.*applicable).*tax\s*(?:%|rate)/]
  );
  const cRate = findCol(headers, isGstr1B2bSheet ? [/unit\s*price|item\s*rate/] : [/\brate\b|price/]);
  const cTaxable = findCol(headers, [/taxable|sub\s*total|assessable|^sales$|^purchases?$/]);
  const isTaxPctOnlyCol = (h: string) => /gst\s*%|gst\s*rate|tax\s*%|tax\s*rate|\bpct\b/i.test(h);
  const cgstCols = headers.map((h, i) => (/cgst/i.test(h) && !isTaxPctOnlyCol(h) ? i : -1)).filter((i) => i >= 0);
  const sgstCols = headers.map((h, i) => (/(?:sgst|utgst)/i.test(h) && !isTaxPctOnlyCol(h) ? i : -1)).filter((i) => i >= 0);
  const igstCols = headers.map((h, i) => (/igst/i.test(h) && !isTaxPctOnlyCol(h) ? i : -1)).filter((i) => i >= 0);
  const cCgst = cgstCols[0] ?? -1;
  const cSgst = sgstCols[0] ?? -1;
  const cIgst = igstCols[0] ?? -1;
  const cTax = findCol(headers, [/total\s*tax|tax\s*amt|gst\s*amt/]);
  const cTotal = findCol(headers, [
    /grand\s*total|gross\s*total|invoice\s*val|invo?ice\s*amount|total\s*amount|net\s*amount/,
    /^(?!.*sub\s*-?\s*total)(?!.*total\s*(?:tax|gst|qty)).*\btotal\b/,
    /^amount$/,
  ]);
  const isReceiptRegisterSheet =
    !isGstr1B2bSheet &&
    headers.some((h) => /cashledger|bankledger|cash\s*ledger|bank\s*ledger/i.test(h)) &&
    rows.slice(headerIdx + 1, headerIdx + 6).some((rw) => /receipt|payment|contra/i.test(String(cType >= 0 ? rw[cType] : "")));
  const isTrackingSheet =
    headers.some((h) => /container\s*no|bol\s*no|shipping\s*line|stock\s*status|warehouse\s*entry|volume\/m|weight\/kg|\bcbm\b|gross\s*w(?:eigh)?t|net\s*w(?:eigh)?t/i.test(h)) ||
    (!isGstr1B2bSheet && !isReceiptRegisterSheet && cTotal < 0 && cTaxable < 0 && cTax < 0);
  if (isTrackingSheet) {
    // Non-invoice warehouse/packing/container sheets: emit 1 clean TRACKING_SHEET summary instead of dozens of bogus ZERO_TOTAL invoices
    const dataRows = Math.max(0, rows.length - headerIdx - 1);
    return [
      {
        id: `xl_track_1`,
        sourceFileName: opts.fileName,
        pageRange: `${dataRows} rows`,
        voucherType: "JOURNAL",
        docCategory: "TRACKING_SHEET",
        detectedLayoutFormat: "EXCEL_REGISTER",
        partyName: opts.fileName.replace(/\.[^.]+$/, ""),
        partyGstin: "",
        partyPan: "",
        sellerGstin: "",
        invoiceNo: "",
        invoiceDate: "",
        taxableAmount: 0,
        cgstAmount: 0,
        sgstAmount: 0,
        igstAmount: 0,
        gstAmount: 0,
        freightAmount: 0,
        roundOff: 0,
        grandTotal: 0,
        items: [],
        confidencePct: 90,
        isHandwrittenOrScanned: false,
        isDuplicate: false,
        gstComplianceFlags: [`Warehouse/Packing/Tracking sheet (${dataRows} rows) — skipped from invoice entry to prevent garbage vouchers`],
        rawSnippet: headers.slice(0, 8).join(" | ").slice(0, 280),
      },
    ];
  }
  const cVeh = findCol(headers, [/vehic|truck/]);

  const groups = new Map<string, ParsedBatchInvoice>();
  const defaultType: DetectedVoucherType =
    opts.voucherTypeHint &&
    ["SALES", "PURCHASE", "CREDIT_NOTE", "DEBIT_NOTE", "JOURNAL", "PURCHASE_ORDER", "PURCHASE_REQUISITION"].includes(
      opts.voucherTypeHint.toUpperCase()
    )
      ? (opts.voucherTypeHint.toUpperCase() as DetectedVoucherType)
      : "SALES";

  for (let r = headerIdx + 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row.every((c) => !String(c || "").trim())) continue;
    const invNo = cInv >= 0 ? String(row[cInv] || "").trim() : "";
    const party = cParty >= 0 ? String(row[cParty] || "").trim() : "";
    if (!invNo && !party) continue;
    if (/^(total|grand\s*total|sub\s*total)$/i.test(party) || /^(total|grand\s*total)$/i.test(invNo)) continue;

    const rawType = cType >= 0 ? String(row[cType] || "").toUpperCase() : "";
    let vType: DetectedVoucherType = defaultType;
    if (/CREDIT\s*NOTE|SALES\s*RETURN|\bCN\b/.test(rawType)) vType = "CREDIT_NOTE";
    else if (/DEBIT\s*NOTE|PURCHASE\s*RETURN|\bDN\b/.test(rawType)) vType = "DEBIT_NOTE";
    else if (/REQUISITION|REQUIREMENT|INDENT|\bPR\b/.test(rawType)) vType = "PURCHASE_REQUISITION";
    else if (/PURCHASE\s*ORDER|\bPO\b/.test(rawType)) vType = "PURCHASE_ORDER";
    else if (/JOURNAL|\bJV\b/.test(rawType)) vType = "JOURNAL";
    else if (/PURCH/.test(rawType)) vType = "PURCHASE";
    else if (/SALE/.test(rawType)) vType = "SALES";

    const invDate = normalizeInvoiceDate(cDate >= 0 ? row[cDate] : "");
    const key = `${vType}|${invNo || `ROW_${r}`}|${invDate}|${party.toUpperCase()}`;
    if (groups.size >= 250 && !groups.has(key)) continue;

    const gstin = cGstin >= 0 ? String(row[cGstin] || "").trim().toUpperCase() : "";
    const qty = cQty >= 0 ? parseNum(row[cQty]) || 1 : 1;
    const taxable = cTaxable >= 0 ? parseNum(row[cTaxable]) : 0;
    const rate = cRate >= 0 ? parseNum(row[cRate]) : taxable && qty ? round2(taxable / qty) : 0;
    const rawGstCell = cGstPct >= 0 ? String(row[cGstPct] ?? "").trim() : "";
    const parsedGstPct = rawGstCell !== "" ? parseNum(rawGstCell.replace(/%/g, "")) : Number.NaN;
    let cgst = round2(cgstCols.reduce((s, ci) => s + parseNum(row[ci]), 0));
    let sgst = round2(sgstCols.reduce((s, ci) => s + parseNum(row[ci]), 0));
    const igst = round2(igstCols.reduce((s, ci) => s + parseNum(row[ci]), 0));
    let lineTax = round2(cgst + sgst + igst || (cTax >= 0 ? parseNum(row[cTax]) : 0));
    const lineTaxable = round2(taxable || qty * rate);
    const declaredTotal = cTotal >= 0 ? parseNum(row[cTotal]) : 0;
    // Official GSTR-1/IFF B2B CSV omits tax amount columns (gives Taxable Value + Rate + Invoice Value): derive tax cleanly!
    if (lineTax === 0 && lineTaxable > 0 && Number.isFinite(parsedGstPct) && parsedGstPct > 0) {
      const calcTax = round2((lineTaxable * parsedGstPct) / 100);
      const diffOk = declaredTotal <= 0 || Math.abs(lineTaxable + calcTax - declaredTotal) <= 3.5;
      if (diffOk) {
        lineTax = calcTax;
        if (isGstr1B2bSheet) {
          const half = round2(lineTax / 2);
          cgst = half;
          sgst = round2(lineTax - half);
        }
      }
    }
    const lineTotal = round2(declaredTotal || lineTaxable + lineTax);
    const derivedRoundOff =
      declaredTotal > 0 && lineTaxable > 0 && Math.abs(lineTotal - (lineTaxable + lineTax)) <= 1.5
        ? round2(lineTotal - (lineTaxable + lineTax))
        : 0;
    const hasTaxCols = cCgst >= 0 || cSgst >= 0 || cIgst >= 0 || cTax >= 0;
    const explicitZeroTax =
      lineTax === 0 &&
      ((lineTaxable > 0 && lineTotal > 0 && Math.abs(lineTotal - lineTaxable) <= 1) || hasTaxCols);
    const gstRate =
      Number.isFinite(parsedGstPct) && parsedGstPct >= 0 && parsedGstPct <= 40
        ? parsedGstPct
        : lineTaxable > 0 && lineTax > 0
          ? [0, 3, 5, 12, 18, 28, 40].reduce(
              (best, rt) => (Math.abs(rt - (lineTax / lineTaxable) * 100) < Math.abs(best - (lineTax / lineTaxable) * 100) ? rt : best),
              18
            )
          : explicitZeroTax
            ? 0
            : 18;

    const item: ParsedInvoiceItem = {
      description: (cItem >= 0 ? String(row[cItem] || "").trim() : "") || `${party || "Sheet"} Supply`,
      hsnCode: cHsn >= 0 ? String(row[cHsn] || "").replace(/\D/g, "") : "",
      qty,
      unit: (cUnit >= 0 ? String(row[cUnit] || "").trim().toUpperCase() : "") || "PCS",
      rate,
      gstRate,
      taxableAmount: lineTaxable,
      taxAmount: lineTax,
      lineTotal,
    };

    const existing = groups.get(key);
    if (existing) {
      existing.items.push(item);
      existing.taxableAmount = round2(existing.taxableAmount + lineTaxable);
      existing.cgstAmount = round2(existing.cgstAmount + cgst);
      existing.sgstAmount = round2(existing.sgstAmount + sgst);
      existing.igstAmount = round2(existing.igstAmount + igst);
      existing.gstAmount = round2(existing.gstAmount + lineTax);
      existing.grandTotal = round2(existing.grandTotal + lineTotal);
    } else {
      const base: Omit<ParsedBatchInvoice, "gstComplianceFlags"> = {
        id: `xl_${groups.size + 1}_${r}`,
        sourceFileName: opts.fileName,
        pageRange: `row ${r + 1}`,
        voucherType: vType,
        detectedLayoutFormat: "EXCEL_REGISTER",
        partyName: party,
        partyGstin: gstin,
        partyPan: gstin.length >= 12 ? gstin.slice(2, 12) : "",
        sellerGstin: "",
        invoiceNo: invNo,
        invoiceDate: invDate,
        placeOfSupply: cPos >= 0 ? String(row[cPos] || "").trim() || undefined : undefined,
        vehicleNo: cVeh >= 0 ? String(row[cVeh] || "").trim().toUpperCase() || undefined : undefined,
        taxableAmount: lineTaxable,
        cgstAmount: round2(cgst),
        sgstAmount: round2(sgst),
        igstAmount: round2(igst),
        gstAmount: round2(lineTax),
        freightAmount: 0,
        roundOff: derivedRoundOff,
        grandTotal: lineTotal,
        items: [item],
        confidencePct: 92,
        isHandwrittenOrScanned: false,
        isDuplicate: false,
        rawSnippet: row.slice(0, 8).join(" | ").slice(0, 280),
      };
      groups.set(key, { ...base, gstComplianceFlags: [] });
    }
  }

  return Array.from(groups.values()).map((inv) => {
    const flags = buildComplianceFlags(inv);
    if (isTrackingSheet) {
      flags.unshift("Container/Import Tracking Sheet detected — verify supplier & use BOE/Import Wizard for item-wise entry");
    }
    return {
      ...inv,
      docCategory: isTrackingSheet ? "TRACKING_SHEET" : isReceiptRegisterSheet ? "LEDGER_STATEMENT" : "TAX_INVOICE",
      gstComplianceFlags: flags,
    };
  });
}

/**
 * Merges multi-page uploaded images belonging to the same invoice
 * (e.g. "NTI/7642/26-27" Page 1 + "Tax Invoice(Page 2)" with Round Off & Grand Total).
 */
export function mergeMultiPageImageInvoices(invoices: ParsedBatchInvoice[]): ParsedBatchInvoice[] {
  const out: ParsedBatchInvoice[] = [];
  const byInvKey = new Map<string, number>();

  for (const inv of invoices) {
    const normInv = (inv.invoiceNo || "").trim().toUpperCase();
    const normSeller = (inv.sellerGstin || inv.partyGstin || inv.sellerName || inv.partyName || "").trim().toUpperCase();
    const mergeKey = normInv && normSeller ? `${normSeller}::${normInv}::${inv.invoiceDate || ""}` : "";
    const existingIdx = mergeKey ? byInvKey.get(mergeKey) : undefined;

    if (existingIdx !== undefined) {
      const target = out[existingIdx];
      const sameSourceFile = Boolean(
        target.sourceFileName &&
          inv.sourceFileName &&
          target.sourceFileName.toLowerCase() === inv.sourceFileName.toLowerCase()
      );
      const bothImages =
        /\.(?:jpe?g|png|webp|bmp|tiff?)$/i.test(target.sourceFileName || "") &&
        /\.(?:jpe?g|png|webp|bmp|tiff?)$/i.test(inv.sourceFileName || "");
      const isContinuationMerge =
        (sameSourceFile || bothImages) &&
        Boolean(
          inv.isContinuationPage ||
            target.isContinuationPage ||
            (inv.items.length === 0 && inv.grandTotal > 0 && target.items.length > 0) ||
            (target.items.length === 0 && target.grandTotal > 0 && inv.items.length > 0)
        );
      if (isContinuationMerge) {
        // Task 4: NEVER deduplicate or collapse repeated identical item lines inside the same invoice!
        // Only skip inv.items if the entire page is an exact duplicate re-upload of target.items.
        const itemSig = (it: ParsedInvoiceItem) =>
          `${(it.description || "").trim().toLowerCase()}|${it.hsnCode || ""}|${it.qty}|${it.rate}|${it.taxableAmount ?? round2(it.qty * it.rate)}`;
        const isExactDuplicatePage =
          target.items.length > 0 &&
          target.items.length === inv.items.length &&
          target.items.every((it, idx) => itemSig(it) === itemSig(inv.items[idx]));
        const mergedItems: ParsedInvoiceItem[] = isExactDuplicatePage
          ? [...target.items]
          : [...target.items, ...inv.items];
        const mergedTaxable = Math.max(target.taxableAmount, inv.taxableAmount);
        const mergedCgst = Math.max(target.cgstAmount, inv.cgstAmount);
        const mergedSgst = Math.max(target.sgstAmount, inv.sgstAmount);
        const mergedIgst = Math.max(target.igstAmount, inv.igstAmount);
        const mergedGst = Math.max(target.gstAmount, inv.gstAmount, round2(mergedCgst + mergedSgst + mergedIgst));
        const mergedFreight = Math.max(target.freightAmount, inv.freightAmount);
        const mergedRoundOff = target.roundOff !== 0 ? target.roundOff : inv.roundOff;
        // Prefer the summary/continuation page's explicit rounded Grand Total over Page 1's unrounded subtotal+GST!
        const computedMergedTotal = round2(mergedTaxable + mergedGst + (target.freightAmount && mergedItems.reduce((s, x) => s + (x.taxableAmount || 0), 0) < mergedTaxable ? 0 : mergedFreight) + mergedRoundOff);
        const page2ExplicitTotal = inv.items.length === 0 && inv.grandTotal > 0 ? inv.grandTotal : 0;
        const page1ExplicitTotal = target.items.length === 0 && target.grandTotal > 0 ? target.grandTotal : 0;
        const mergedGrand =
          page2ExplicitTotal || page1ExplicitTotal || (Math.abs(inv.grandTotal - computedMergedTotal) <= 2 ? inv.grandTotal : Math.abs(target.grandTotal - computedMergedTotal) <= 2 ? target.grandTotal : Math.max(target.grandTotal, inv.grandTotal));
        const merged: ParsedBatchInvoice = {
          ...target,
          pageRange: `${target.pageRange} + ${inv.pageRange}`,
          sourceFileName: target.sourceFileName,
          partyName: target.partyName || inv.partyName,
          partyGstin: target.partyGstin || inv.partyGstin,
          sellerGstin: target.sellerGstin || inv.sellerGstin,
          buyerGstin: target.buyerGstin || inv.buyerGstin,
          sellerName: target.sellerName || inv.sellerName,
          buyerName: target.buyerName || inv.buyerName,
          irnNo: target.irnNo || inv.irnNo,
          irnAckNo: target.irnAckNo || inv.irnAckNo,
          irnAckDate: target.irnAckDate || inv.irnAckDate,
          taxableAmount: mergedTaxable,
          cgstAmount: mergedCgst,
          sgstAmount: mergedSgst,
          igstAmount: mergedIgst,
          gstAmount: mergedGst,
          freightAmount: mergedFreight,
          roundOff: mergedRoundOff,
          grandTotal: mergedGrand,
          items: mergedItems,
          isContinuationPage: false,
          confidencePct: Math.max(target.confidencePct, inv.confidencePct),
        };
        merged.gstComplianceFlags = buildComplianceFlags(merged);
        out[existingIdx] = merged;
        continue;
      }
    }

    if (mergeKey && !byInvKey.has(mergeKey)) {
      byInvKey.set(mergeKey, out.length);
    }
    out.push(inv);
  }
  return out;
}

export function markDuplicateInvoices(
  invoices: ParsedBatchInvoice[],
  existingBillNos: string[] = []
): ParsedBatchInvoice[] {
  const seenScoped = new Set<string>();
  const seenUnscoped = new Set<string>();
  for (const raw of existingBillNos) {
    const clean = String(raw || "").trim().toUpperCase();
    if (!clean) continue;
    if (clean.includes("::")) seenScoped.add(clean);
    else seenUnscoped.add(clean);
  }
  const seenFingerprints = new Set<string>();
  const seenHashes = new Set<string>();

  return invoices.map((inv) => {
    const key = inv.invoiceNo ? inv.invoiceNo.trim().toUpperCase() : "";
    const gstinKey = inv.partyGstin ? `${inv.partyGstin.trim().toUpperCase()}::${key}` : "";
    const nameKey = inv.partyName ? `${inv.partyName.trim().toUpperCase()}::${key}` : "";
    const partyKey = gstinKey || nameKey || `UNKNOWN::${key}`;
    const fingerprint =
      inv.grandTotal > 0 && inv.invoiceDate
        ? `${inv.voucherType}::${(inv.partyGstin || inv.partyName).trim().toUpperCase()}::${inv.invoiceDate}::${inv.grandTotal.toFixed(2)}::${inv.items.length}`
        : "";
    let dupReason = "";
    if (inv.contentHash && seenHashes.has(inv.contentHash)) {
      dupReason = "Identical file uploaded twice";
    } else if (key && ((gstinKey && seenScoped.has(gstinKey)) || (nameKey && seenScoped.has(nameKey)))) {
      dupReason = "Same Party + Invoice/Note No. already exists in company vouchers";
    } else if (key && !inv.partyGstin && !inv.partyName && seenUnscoped.has(key)) {
      dupReason = "Invoice No. already exists in company vouchers";
    } else if (key && (seenScoped.has(partyKey) || (gstinKey && seenScoped.has(gstinKey)))) {
      dupReason = "Duplicate Invoice/Note No. for same party in batch";
    } else if (fingerprint && seenFingerprints.has(fingerprint)) {
      dupReason = "Identical Party + Date + Total + Item count in batch";
    }
    if (inv.contentHash) seenHashes.add(inv.contentHash);
    if (key) {
      if (gstinKey) seenScoped.add(gstinKey);
      if (nameKey) seenScoped.add(nameKey);
      seenScoped.add(partyKey);
    }
    if (fingerprint) seenFingerprints.add(fingerprint);
    if (!dupReason) return inv;
    const next = { ...inv, isDuplicate: true, duplicateReason: dupReason };
    next.gstComplianceFlags = buildComplianceFlags(next);
    return next;
  });
}
