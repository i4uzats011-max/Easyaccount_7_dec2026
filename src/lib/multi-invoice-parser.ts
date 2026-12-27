import { parseDelimitedRows } from "@/lib/boe-sheet-importer";
import { matchEntityByDocument, type MatchableEntity } from "@/lib/entity-matcher";
import { verifyGstinChecksum } from "@/lib/gstin-utils";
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
  rate: number;
  gstRate: number;
  taxableAmount?: number;
  taxAmount?: number;
  lineTotal?: number;
}

export interface ParsedInvoiceEntityMatch {
  matchedEntityId: string;
  matchedEntityName: string;
  role: "ISSUER_SELLER" | "RECIPIENT_BUYER";
  reason: string;
  label: string;
  ownershipMismatch: boolean;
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

export interface ParsedBatchInvoice {
  id: string;
  sourceFileName: string;
  pageRange: string;
  voucherType: DetectedVoucherType;
  detectedLayoutFormat?: DetectedInvoiceLayoutFormat;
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
  gstComplianceFlags: string[];
  rawSnippet: string;
  entityMatch?: ParsedInvoiceEntityMatch | null;
  archiveId?: string | null;
}

const GSTIN_RE = /\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/g;
const PAN_RE = /\b([A-Z]{5}[0-9]{4}[A-Z])\b/;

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
  // Avoid matching standalone pure dates like 12/12/2026 or 2026-12-12
  if (/^\d{1,2}[-/.]\d{1,2}[-/.]\d{2,4}$/.test(c) || /^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(c)) return false;
  // Avoid matching 15-char GSTIN or 10-char phone numbers mistaken as invoice no
  if (/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/i.test(c)) return false;
  if (/^\d{10,12}$/.test(c)) return false;
  return /^[A-Z0-9][A-Z0-9/\-_.]*$/i.test(c);
}

function quickExtractInvoiceNo(text: string): string {
  const patterns: RegExp[] = [
    // 1. Standard inline (excluding Shipping Bill / E-Way Bill): "Invoice No.: ABC/26-27/042", "Tax Inv # 095", "Supplier Inv No: 123"
    /(?<!shipping\s+)(?<!e-?way\s+)\b(?:supplier\s+inv(?:oice)?|tax\s+invoice|tax\s+inv\.?|invoice|inv\.?|bill|cash\s*memo|credit\s*note|debit\s*note|vch\.?|voucher|doc\.?|ref\.?|memo|challan)(?:\s*\/\s*(?:bill|inv\.?|ref\.?))?\s*(?:no\.?|num\.?|number|#|id)?\s*[:\-.#]\s*([A-Z0-9][A-Z0-9/\-_.]{0,31})/gi,
    // 2. Inline without colon: "Invoice No 706" or "Bill No 123/A" or "Supplier Ref 44/26-27"
    /(?<!shipping\s+)(?<!e-?way\s+)\b(?:invoice|inv\.?|bill|credit\s*note|debit\s*note|vch\.?|voucher|doc\.?|supplier\s+ref\.?|challan)\s*(?:no\.?|num\.?|number|#)\s+([A-Z0-9][A-Z0-9/\-_.]{0,31})/gi,
    // 3. Tally / BUSY / myBillBook stacked table header:
    //    "Invoice No.      Dated\n   INV/26-27/0042   12-Dec-2026"
    /\b(?:invoice|inv\.?|bill|credit\s*note|debit\s*note|vch\.?|voucher|doc\.?)\s*(?:no\.?|num\.?|number|#)?[^\r\n]{0,50}\r?\n\s*([A-Z0-9][A-Z0-9/\-_.]{0,31})/gi,
    // 4. Label followed by 1 skipped line (e.g. "(Original)" / "Dated") then value
    /\b(?:invoice|inv\.?|bill)\s*(?:no\.?|number|#)\s*[:\-.]?\s*\r?\n[^\r\n]{0,50}\r?\n\s*([A-Z0-9][A-Z0-9/\-_.]{0,31})/gi,
    // 5. Prefix slash/hyphen pattern with optional FY ("TC/26-27/080", "2026-27/014", "INV-001", "FY26/42")
    /\b((?:INV|SI|TAX|SL|SALE|BILL|TI|CN|DN|GST|EX|EXP|RET|PUR|PO|SO|DC|FY\d{2}|20\d{2}-\d{2}|\d{2}-\d{2})[/\-_][A-Z0-9/\-_.]{1,24})/gi,
  ];

  for (const re of patterns) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const cand = (m[1] || "").trim().replace(/^[#:\-.]+/, "").replace(/[,;:.]+$/, "");
      if (isPlausibleInvoiceNo(cand)) {
        return cand;
      }
    }
  }

  // 6. Excel/key-value line fallback: "Bill Number\t42" or "Invoice No | 42"
  const kvMatch = text.match(/(?:invoice|inv|bill)[\s_]*(?:no|num|number)[\t|:]+\s*([A-Z0-9][A-Z0-9/\-_.]{0,31})/i);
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
  /^(?:invoice|tax\s*invoice|bill\s*of\s*supply|retail\s*invoice|cash\s*memo|cash\s*bill|proforma\s*invoice|commercial\s*invoice|credit\s*note|debit\s*note|journal\s*voucher|sales\s*receipt|estimate|quotation|sold\s*to|bill(?:ed)?\s*to|ship\s*to|invoice\s*to|original\s*for\s*recipient|duplicate\s*for\s*transporter|triplicate\s*for\s*supplier|page\s*\d+|no\.?\s*\d+|gstin\b|pan\b|cin\b|udyam\b|msme\b|mobile\b|mob\b|ph\.?\b|phone\b|tel\b|email\b|e-?mail\b|web\b|www\.|http|invoice\s*no|inv\.?\s*no|bill\s*no|date\b|due\s*date|place\s*of\s*supply|reverse\s*charge|vehicle\b|e-?way\b|s\.?\s*no|sr\.?\s*no|no\.?\s*items)/i;

function extractHeaderSellerBlock(text: string): {
  name: string;
  gstin: string;
  headerLines: string[];
} {
  const cutoffMatch = text.match(
    /(?:^|\r?\n)\s*(?:bill(?:ed)?\s*to|sold\s*to|invoice\s*to|buyer(?:\s*details|\s*\(bill\s*to\))?|consignee(?:\s*\(ship\s*to\))?|ship\s*to|party\s*details|customer\s*details|recipient|to\s*:)\b/i
  );
  const topBlock = cutoffMatch && typeof cutoffMatch.index === "number"
    ? text.slice(0, cutoffMatch.index)
    : text.split(/\r?\n/).slice(0, 18).join("\n");

  const rawLines = topBlock
    .split(/\r?\n/)
    .map((l) => l.split(/\s{4,}/)[0]?.trim() || "")
    .filter((l) => l.length >= 2);

  const headerLines = rawLines.slice(0, 12);
  const gstins = [...topBlock.matchAll(GSTIN_RE)].map((m) => m[1].toUpperCase());
  const fromMatch = topBlock.match(/(?:^|\r?\n)\s*(?:supplier|seller|from)\s*[:\-]\s*([A-Za-z0-9&.,'()\-\s]{2,80})/i);

  let name = fromMatch?.[1]?.split(/\r?\n|\s{3,}/)[0]?.trim() || "";
  if (!name) {
    const candidate = rawLines.find((l) => {
      if (HEADER_NOISE_RE.test(l)) return false;
      if (/^[0-9\s\-/.,:₹]+$/.test(l)) return false;
      if (l.length < 3 || l.length > 90) return false;
      if (/@/.test(l)) return false;
      return /[A-Za-z]{2,}/.test(l);
    });
    name = (candidate || "").replace(/^M\/s\.?\s*/i, "").trim();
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
  if (!chosen) return invoice;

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
      recommendedVoucherType,
    },
  };
}

function extractBillToBlock(text: string): { name: string; gstin: string; pan: string; placeOfSupply: string } {
  const billToMatch = text.match(
    /(?:Bill(?:ed)?\s*To|Buyer\s*(?:\(\s*Bill\s*To\s*\)|Details)?|Customer\s*Details|Sold\s*To|Invoice\s*To|Recipient\s*Details|Name\s*(?:&|and)\s*Address\s*of\s*(?:Buyer|Recipient|Customer))\s*[:\-]?\s*(?:Ship\s*To[^\n]*)?\r?\n?([\s\S]{5,520}?)(?=\r?\n\s*(?:No\.?\s+Items|S\.?\s*No|Sr\.?\s*No|Sl\.?\s*No|QUANTITY\s+RATE|PARTICULARS|SUB\s*TOTAL|SUBTOTAL|Taxable\s*Amount|Description|Item\s*Name|Product|\d{1,2}[.)]?\s{2,}))/i
  );
  const block = billToMatch ? billToMatch[1] : "";
  const lines = block
    .split(/\r?\n/)
    .map((l) => l.split(/\s{4,}/)[0]?.trim() || "")
    .filter((l) => l && !/^(bill(?:ed)?\s*to|ship\s*to|buyer(?:\s*details|\s*\(bill\s*to\))?|customer\s*details|consignee|sold\s*to|invoice\s*to)$/i.test(l));

  // Fallback for printed/handwritten billbooks ("M/s. ...", "Party: ...", "Client: ...")
  let name = "";
  if (lines.length > 0 && !/^(gstin|pan|place|address|c\/o|phone|mob|email|date|inv)/i.test(lines[0])) {
    name = lines[0].replace(/^(?:M\/s\.?|Party\s*[:\-]|Customer\s*[:\-]|Name\s*[:\-]|Client\s*[:\-])\s*/i, "").trim();
  } else {
    const msMatch = text.match(/(?:M\/s\.?|Buyer\s*[:\-]|Bill(?:ed)?\s*To\s*[:\-]|Party\s*Name\s*[:\-])\s*([A-Za-z0-9&.,'()\-\s]{2,70})/i);
    if (msMatch) name = msMatch[1].split(/\r?\n|\s{3,}|GSTIN|Phone|Mob|Date/i)[0].trim();
  }

  const gstins = [...block.matchAll(GSTIN_RE)].map((m) => m[1].toUpperCase());
  const gstin = gstins[0] || "";
  const panMatch = block.match(/PAN\s*(?:Number|No\.?)?\s*[:\-]?\s*([A-Z]{5}[0-9]{4}[A-Z])/i);
  const pan = (panMatch?.[1] || (gstin ? gstin.slice(2, 12) : "")).toUpperCase();
  const posMatch = text.match(/(?:Place\s*of\s*Supply|POS)\s*[:\-]?\s*([A-Za-z0-9\s\-()]{2,40})/i);
  const placeOfSupply = posMatch ? posMatch[1].split(/\r?\n|\s{3,}|Ship\s*To/i)[0].trim() : "";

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
    /^(subtotal|sub\s*total|total|taxable|grand\s*total|g\.?\s*total|balance|received|previous|current|items|description|particulars|amount\s*in\s*words|bank\s*details|gstin|round\s*off|cgst|sgst|igst|freight|discount)/i.test(
      desc.trim()
    );

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].replace(/\s*\|\s*/g, "   ").trim();
    if (!line || line.length < 6) continue;

    // Pattern 1: myBillBook / Vyapar / Busy row:
    // "1   packing material   39239090   2967 PCS   26   13,885.56   91,027.56"
    const mMyBill = line.match(
      /^\d{1,3}[.)]?\s+([A-Za-z0-9][A-Za-z0-9\s\-/&,.()]{1,65}?)\s+(\d{4,8})\s+([\d,.]+)\s*(PCS|NOS|KGS|KG|BOX|CTN|MTR|LTR|SET|PKT|BAG|UNT|UNIT|DOZ|GRS|PAC|BTL|CAN|DRM|ROL|SQF|SQM|RMT|GMS|QTL|TON|MT|HRS|HR|MON|DAY|JOB|LOT)?\s+([\d,.]+)(?:\s+([\d,.]+)(?:\s*\(?(\d{1,2}(?:\.\d{1,2})?)%?\)?)?)?\s+([\d,.]+)(?:\/-)?$/i
    );
    if (mMyBill) {
      const desc = mMyBill[1].trim();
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

    // Pattern 1b: Export/GST row with explicit GST% BEFORE taxAmt ("1  Fabric  5208  200 MTR  12.00  0%  0.00  2400.00")
    const mUnitPct = line.match(
      /^\d{1,3}[.)]?\s+([A-Za-z0-9][A-Za-z0-9\s\-/&,.()]{1,65}?)\s+(\d{4,8})\s+([\d,.]+)\s*(PCS|NOS|KGS|KG|BOX|CTN|MTR|LTR|SET|PKT|BAG|UNT|UNIT|DOZ|GRS|PAC|BTL|CAN|DRM|ROL|SQF|SQM|RMT|GMS|QTL|TON|MT|HRS|HR|MON|DAY|JOB|LOT)\s+([\d,.]+)\s+(\d{1,2}(?:\.\d{1,2})?)\s*%(?:\s+([\d,.]+))?\s+([\d,.]+)(?:\/-)?$/i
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

    // Pattern 2: Tally Prime GST invoice row with repeated "per" unit & optional discount %:
    // "1  Steel Pipe  7306  10 NOS  500.00  NOS  5%  4,750.00" OR "1  Steel Pipe  7306  10 NOS  500.00  NOS  5,000.00"
    const mTally = line.match(
      /^\d{1,3}[.)]?\s+([A-Za-z0-9][A-Za-z0-9\s\-/&,.()]{1,60}?)\s+(\d{4,8})\s+([\d,.]+)\s+(PCS|NOS|KGS|KG|BOX|CTN|MTR|LTR|SET|PKT|BAG|UNT|UNIT|DOZ|GRS|PAC|BTL|CAN|DRM|ROL|SQF|SQM|RMT|GMS|QTL|TON|MT|HRS|HR|MON|DAY|JOB|LOT)\s+([\d,.]+)\s+(?:PCS|NOS|KGS|KG|BOX|CTN|MTR|LTR|SET|PKT|BAG|UNT|UNIT|DOZ|GRS|PAC|BTL|CAN|DRM|ROL|SQF|SQM|RMT|GMS|QTL|TON|MT|HRS|HR|MON|DAY|JOB|LOT)(?:\s+([\d.]+)\s*%)?\s+([\d,.]+)(?:\/-)?$/i
    );
    if (mTally) {
      const desc = mTally[1].trim();
      if (isHeaderOrTotalLine(desc)) continue;
      const qty = numFn(mTally[3]) || 1;
      const rate = numFn(mTally[5]);
      const discPct = mTally[6] ? numFn(mTally[6]) : 0;
      const taxable = numFn(mTally[7]) || round2(qty * rate * (1 - discPct / 100));
      if (rate > 0 || taxable > 0) {
        items.push({
          description: desc,
          hsnCode: mTally[2],
          qty,
          unit: mTally[4].toUpperCase(),
          rate,
          gstRate: 18,
          taxableAmount: round2(taxable),
          taxAmount: 0,
          lineTotal: round2(taxable),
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
  const segments: Array<{ startPage: number; endPage: number; invNo: string; text: string; usedOcr: boolean }> = [];

  for (const page of pages) {
    const t = page.text || "";
    const trimmed = t.trim();
    if (!trimmed) continue;
    const invNo = quickExtractInvoiceNo(t);
    const isNewDocHeader = /\b(TAX\s+INVOICE|RETAIL\s+INVOICE|COMMERCIAL\s+INVOICE|PROFORMA\s+INVOICE|BILL\s+OF\s+SUPPLY|CASH\s+MEMO|CREDIT\s+NOTE|DEBIT\s+NOTE|JOURNAL\s+VOUCHER|PURCHASE\s+ORDER|PURCHASE\s+REQUISITION|PURCHASE\s+REQUIREMENT|ORIGINAL\s+FOR\s+RECIPIENT)\b/i.test(t);
    const isContinuationCopy = /\b(DUPLICATE\s+FOR\s+TRANSPORTER|TRIPLICATE\s+FOR\s+SUPPLIER|PAGE\s*[2-9]\s*OF\s*\d+)\b/i.test(t);

    if (segments.length === 0) {
      segments.push({ startPage: page.pageNo, endPage: page.pageNo, invNo, text: t, usedOcr: page.usedOcr });
      continue;
    }

    const prev = segments[segments.length - 1];
    const sameInv = Boolean(invNo && prev.invNo && invNo.toUpperCase() === prev.invNo.toUpperCase());
    const diffInv = Boolean(invNo && prev.invNo && invNo.toUpperCase() !== prev.invNo.toUpperCase());

    if (diffInv || (isNewDocHeader && !isContinuationCopy && !sameInv)) {
      segments.push({ startPage: page.pageNo, endPage: page.pageNo, invNo, text: t, usedOcr: page.usedOcr });
    } else {
      prev.endPage = page.pageNo;
      prev.text = `${prev.text}\n${t}`;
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
    const expectedGrand = round2(inv.taxableAmount + inv.gstAmount + inv.freightAmount + inv.roundOff);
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
  const allGstins = [...text.matchAll(GSTIN_RE)].map((m) => m[1].toUpperCase());
  const headerSeller = extractHeaderSellerBlock(text);
  const sellerName = headerSeller.name || "";
  const billTo = extractBillToBlock(text);
  const buyerName = billTo.name || "";
  const rawSellerGstin = (headerSeller.gstin || allGstins[0] || "").toUpperCase();
  const rawBuyerGstin = (billTo.gstin || (allGstins[1] && allGstins[1] !== rawSellerGstin ? allGstins[1] : "")).toUpperCase();

  const voucherType: DetectedVoucherType =
    vs?.voucherType &&
    ["SALES", "PURCHASE", "CREDIT_NOTE", "DEBIT_NOTE", "JOURNAL", "PURCHASE_ORDER", "PURCHASE_REQUISITION"].includes(
      vs.voucherType.toUpperCase()
    )
      ? (vs.voucherType.toUpperCase() as DetectedVoucherType)
      : detectVoucherType(
          text,
          (vs?.sellerGstin || rawSellerGstin).toUpperCase(),
          rawBuyerGstin,
          opts.entityGstin,
          opts.voucherTypeHint
        );

  const isPurchaseSide = voucherType === "PURCHASE" || voucherType === "DEBIT_NOTE";
  const sellerGstin = (
    vs?.sellerGstin ||
    (isPurchaseSide ? vs?.partyGstin : "") ||
    rawSellerGstin
  ).toUpperCase();
  const buyerGstin = (
    (!isPurchaseSide ? vs?.partyGstin : "") ||
    rawBuyerGstin
  ).toUpperCase();

  // For SALES invoices, counterparty is Buyer (Bill To). For PURCHASE, counterparty is Seller (header/From).
  let partyName = (vs?.partyName || "").trim();
  let partyGstin = (vs?.partyGstin || "").toUpperCase();
  if (!partyName) {
    if (voucherType === "SALES" || voucherType === "CREDIT_NOTE") {
      partyName = buyerName;
    } else {
      partyName = sellerName || buyerName;
    }
  }
  if (!partyGstin) {
    partyGstin = voucherType === "SALES" || voucherType === "CREDIT_NOTE" ? buyerGstin : sellerGstin;
  }
  const panFromText = text.match(PAN_RE)?.[1] || "";
  const partyPan = partyGstin.length >= 12 ? partyGstin.slice(2, 12) : billTo.pan || panFromText;

  const invoiceNo = (vs?.supplierInvoiceNo || quickExtractInvoiceNo(text) || "").trim();
  const invDateMatch =
    text.match(/(?:invoice\s*date|inv\.?\s*date|bill\s*date|dated|date)\s*[:\-.]?\s*\r?\n?\s*(\d{1,2}[-/.\s](?:\d{1,2}|[A-Za-z]{3,9})[-/.\s](?:20)?\d{2}|20\d{2}[-/]\d{2}[-/]\d{2})/i) ||
    text.match(/\b(\d{1,2}[-/][A-Za-z]{3}[-/](?:20)?\d{2}|\d{1,2}[-/]\d{1,2}[-/](?:20)?\d{2}|20\d{2}[-/]\d{2}[-/]\d{2})\b/);
  const invoiceDate = normalizeInvoiceDate(vs?.invoiceDate || invDateMatch?.[1] || "");

  const dueDateMatch = text.match(/Due\s*Date\s*[:\-.]?\s*\r?\n?\s*(\d{1,2}[-/.\s](?:\d{1,2}|[A-Za-z]{3,9})[-/.\s](?:20)?\d{2}|20\d{2}[-/]\d{2}[-/]\d{2})/i);
  const dueDate = dueDateMatch ? normalizeInvoiceDate(dueDateMatch[1]) : undefined;

  // Service / Billing Period extraction (e.g., "Service Period: 01-Apr-2026 to 30-Apr-2026", "Billing Period: 01/11/2026 - 30/11/2026")
  const svcPeriodMatch = text.match(
    /(?:service\s*period|billing\s*period|for\s+the\s+period|period\s*covered|subscription\s*period|rental\s*period|amc\s*period)\s*[:\-.]?\s*(?:from\s*)?(\d{1,2}[-/.\s](?:\d{1,2}|[A-Za-z]{3,9})[-/.\s](?:20)?\d{2}|20\d{2}[-/]\d{2}[-/]\d{2})\s*(?:to|–|—|-|till|until)\s*(\d{1,2}[-/.\s](?:\d{1,2}|[A-Za-z]{3,9})[-/.\s](?:20)?\d{2}|20\d{2}[-/]\d{2}[-/]\d{2})/i
  );
  const serviceFromDate = svcPeriodMatch ? normalizeInvoiceDate(svcPeriodMatch[1]) : undefined;
  const serviceToDate = svcPeriodMatch ? normalizeInvoiceDate(svcPeriodMatch[2]) : undefined;

  // Handle common typo "Vehichle No." in myBillBook PDFs
  const vehMatch = text.match(/Vehic(?:h)?le\s*No\.?\s*[:\-.]?\s*\r?\n?\s*([A-Z]{2}\s*\d{1,2}\s*[A-Z]{0,3}\s*\d{4})/i);
  const vehicleNo = (vs?.vehicleNo || vehMatch?.[1] || "").replace(/\s+/g, "").toUpperCase() || undefined;
  const ewbMatch = text.match(/E-?\s*way\s*Bill(?:\s*No\.?)?\s*[:\-.]?\s*\r?\n?\s*(\d{12})/i);
  const ewayBillNo = (vs?.ewayBillNo || ewbMatch?.[1] || "").trim() || undefined;

  const grabAmt = (re: RegExp): number => {
    const m = text.match(re);
    return m ? (opts.usedOcr || opts.isImage ? parseOcrNum(m[1]) : parseNum(m[1])) : 0;
  };

  const items = Array.isArray(vs?.items) && vs!.items!.length > 0 ? vs!.items! : extractLineItemsFromText(text, Boolean(opts.usedOcr || opts.isImage));
  const itemsTaxableSum = round2(items.reduce((s, it) => s + (it.taxableAmount ?? it.qty * it.rate), 0));
  const itemsTaxSum = round2(items.reduce((s, it) => s + (it.taxAmount ?? ((it.qty * it.rate) * (it.gstRate || 0)) / 100), 0));

  const taxableDeclared =
    vs?.taxableAmount ||
    grabAmt(/(?:Taxable\s*(?:Amount|Value)|Total\s*(?:Amount\s*)?Before\s*(?:GST|Tax)|Sub\s*-?\s*Total)\s*[:\-()]*\s*(?:(?:Rs\.?|INR|[₹£$])\s*[:\-()]*\s*)?([\d,]+(?:\.\d{1,2})?)(?:\/-)?/i);
  const cgstAmount = round2(vs?.cgstAmount ?? grabAmt(/(?:\(\+\)\s*)?CGST(?:\s*(?:\(\s*@?\s*\d+(?:\.\d+)?\s*%\s*\)|@?\s*\d+(?:\.\d+)?\s*%))?\s*[:\-()]*\s*(?:(?:Rs\.?|INR|₹)\s*[:\-()]*\s*)?([\d,]+(?:\.\d{1,2})?)(?![%\d]|\.\d)(?:\/-)?/i));
  const sgstAmount = round2(vs?.sgstAmount ?? grabAmt(/(?:\(\+\)\s*)?SGST(?:\s*(?:\(\s*@?\s*\d+(?:\.\d+)?\s*%\s*\)|@?\s*\d+(?:\.\d+)?\s*%))?\s*[:\-()]*\s*(?:(?:Rs\.?|INR|₹)\s*[:\-()]*\s*)?([\d,]+(?:\.\d{1,2})?)(?![%\d]|\.\d)(?:\/-)?/i));
  const igstAmount = round2(vs?.igstAmount ?? grabAmt(/(?:\(\+\)\s*)?IGST(?:\s*(?:\(\s*@?\s*\d+(?:\.\d+)?\s*%\s*\)|@?\s*\d+(?:\.\d+)?\s*%))?\s*[:\-()]*\s*(?:(?:Rs\.?|INR|₹)\s*[:\-()]*\s*)?([\d,]+(?:\.\d{1,2})?)(?![%\d]|\.\d)(?:\/-)?/i));
  const vatAmount = round2(grabAmt(/\bVAT(?:\s*(?:\(\s*@?\s*\d+(?:\.\d+)?\s*%\s*\)|@?\s*\d+(?:\.\d+)?\s*%))?\s*[:\-()]*\s*(?:(?:Rs\.?|INR|[₹£$])\s*[:\-()]*\s*)?([\d,]+(?:\.\d{1,2})?)(?![%\d]|\.\d)(?:\/-)?/i));
  const freightAmount = round2(vs?.freightAmount ?? grabAmt(/Freight\s*[:\-()]*\s*(?:(?:Rs\.?|INR|₹)\s*[:\-()]*\s*)?([\d,]+(?:\.\d{1,2})?)(?:\/-)?/i));
  const roundOffMatch = text.match(/Round\s*Off\s*[:.]?\s*(?:(\(\s*-\s*\)|-)\s*)?(?:(?:Rs\.?|INR|₹)\s*)?(-?[\d,]+(?:\.\d{1,2})?)\s*(\(-\)|-\))?/i);
  const roundOffRaw = roundOffMatch ? parseNum(roundOffMatch[2]) : 0;
  const roundOffNeg = Boolean(roundOffMatch && (roundOffMatch[1] || roundOffMatch[3]));
  const roundOff = round2(vs?.roundOff ?? (roundOffNeg && roundOffRaw > 0 ? -roundOffRaw : roundOffRaw));
  const totalDeclared =
    vs?.grandTotal ||
    grabAmt(/(?:Grand\s*Total|G\.?\s*Total|Total\s*Amount\s*After\s*(?:GST|Tax)|Net\s*Total|Net\s*Payable|Invoice\s*Total|Amount\s*Payable|Balance\s*Due|Total\s*Rs\.?)\s*[:\-()]*\s*(?:(?:Rs\.?|INR|[₹£$])\s*[:\-()]*\s*)?([\d,]+(?:\.\d{1,2})?)(?:\/-)?/i) ||
    grabAmt(/(?:^|\r?\n)\s*(?:TOTAL|Total\s*Amount)\s*[:\-()]*\s*(?:(?:Rs\.?|INR|[₹£$])\s*[:\-()]*\s*)?([\d,]+(?:\.\d{1,2})?)(?:\/-)?/i);

  const taxableAmount = round2(taxableDeclared || itemsTaxableSum);
  const gstAmount = round2(vs?.gstAmount ?? (cgstAmount + sgstAmount + igstAmount + vatAmount || itemsTaxSum));
  const grandTotal = round2(totalDeclared || taxableAmount + gstAmount + freightAmount + roundOff);

  const isHandwrittenOrScanned = Boolean(
    opts.isImage || (opts.usedOcr && items.length === 0) || (opts.usedOcr && /\b(CASH\s*MEMO|E\.\s*&\s*O\.\s*E\.?)\b/i.test(text))
  );
  const detectedLayoutFormat = detectLayoutFormatFromText(text, isHandwrittenOrScanned);
  const confidencePct = vs
    ? 86
    : isHandwrittenOrScanned
      ? items.length > 0 ? 64 : 48
      : Math.min(96, 55 + (invoiceNo ? 10 : 0) + (partyName ? 10 : 0) + (items.length > 0 ? 15 : 0) + (grandTotal > 0 ? 6 : 0));

  const base: Omit<ParsedBatchInvoice, "gstComplianceFlags"> = {
    id: opts.id,
    sourceFileName: opts.sourceFileName,
    pageRange: opts.pageRange,
    voucherType,
    detectedLayoutFormat,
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
    taxableAmount,
    cgstAmount,
    sgstAmount,
    igstAmount,
    gstAmount,
    freightAmount,
    roundOff,
    grandTotal,
    items,
    confidencePct,
    isHandwrittenOrScanned,
    isDuplicate: false,
    rawSnippet: text.replace(/\s+/g, " ").trim().slice(0, 420),
  };

  return { ...base, gstComplianceFlags: buildComplianceFlags(base) };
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
  const cInv = findCol(headers, [/invoice\s*(no|num|#)|inv\.?\s*no|bill\s*(no|#)|vch\.?\s*no|doc\s*no/]);
  const cDate = findCol(headers, [/invoice\s*date|bill\s*date|vch\s*date|\bdate\b/]);
  const cType = findCol(headers, [/voucher\s*type|vch\.?\s*type|\btype\b|txn\s*type/]);
  const cParty = findCol(headers, [/party\s*name|customer|buyer|supplier|bill\s*to|particulars|ledger/]);
  const cGstin = findCol(headers, [/gstin|uin|gst\s*no/]);
  const cPos = findCol(headers, [/place\s*of\s*supply|\bpos\b|\bstate\b/]);
  const cItem = findCol(headers, [/item\s*name|item\s*desc|description|product|\bitem\b/]);
  const cHsn = findCol(headers, [/hsn|sac/]);
  const cQty = findCol(headers, [/qty|quantity/]);
  const cUnit = findCol(headers, [/unit|uqc/]);
  const cRate = findCol(headers, [/\brate\b|price/]);
  const cTaxable = findCol(headers, [/taxable|sub\s*total|assessable/]);
  const cGstPct = findCol(headers, [/gst\s*%|tax\s*%|tax\s*rate|gst\s*rate/]);
  const cCgst = findCol(headers, [/cgst.*(?:amt|amount|inr|val)|^cgst$/, /cgst(?!.*(?:%|rate|pct|percent))/]);
  const cSgst = findCol(headers, [/sgst.*(?:amt|amount|inr|val)|^sgst$/, /sgst(?!.*(?:%|rate|pct|percent))/]);
  const cIgst = findCol(headers, [/igst.*(?:amt|amount|inr|val)|^igst$/, /igst(?!.*(?:%|rate|pct|percent))/]);
  const cTax = findCol(headers, [/total\s*tax|tax\s*amt|gst\s*amt/]);
  const cTotal = findCol(headers, [
    /grand\s*total|invoice\s*val|total\s*amount|net\s*amount/,
    /^(?!.*sub\s*-?\s*total)(?!.*total\s*(?:tax|gst|qty)).*\btotal\b/,
  ]);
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
    const cgst = cCgst >= 0 ? parseNum(row[cCgst]) : 0;
    const sgst = cSgst >= 0 ? parseNum(row[cSgst]) : 0;
    const igst = cIgst >= 0 ? parseNum(row[cIgst]) : 0;
    const lineTax = round2(cgst + sgst + igst || (cTax >= 0 ? parseNum(row[cTax]) : 0));
    const lineTaxable = round2(taxable || qty * rate);
    const lineTotal = round2((cTotal >= 0 ? parseNum(row[cTotal]) : 0) || lineTaxable + lineTax);
    const rawGstCell = cGstPct >= 0 ? String(row[cGstPct] ?? "").trim() : "";
    const parsedGstPct = rawGstCell !== "" ? parseNum(rawGstCell.replace(/%/g, "")) : Number.NaN;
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
        roundOff: 0,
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

  return Array.from(groups.values()).map((inv) => ({
    ...inv,
    gstComplianceFlags: buildComplianceFlags(inv),
  }));
}

export function markDuplicateInvoices(
  invoices: ParsedBatchInvoice[],
  existingBillNos: string[] = []
): ParsedBatchInvoice[] {
  const seen = new Set(existingBillNos.map((n) => n.trim().toUpperCase()).filter(Boolean));
  return invoices.map((inv) => {
    const key = inv.invoiceNo ? inv.invoiceNo.trim().toUpperCase() : "";
    const partyKey = `${(inv.partyGstin || inv.partyName).trim().toUpperCase()}::${key}`;
    const isDup = Boolean(key && (seen.has(key) || seen.has(partyKey)));
    if (key) {
      seen.add(partyKey);
    }
    if (!isDup) return inv;
    const next = { ...inv, isDuplicate: true };
    next.gstComplianceFlags = buildComplianceFlags(next);
    return next;
  });
}
