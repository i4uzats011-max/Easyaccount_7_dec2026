import { parseDelimitedRows } from "@/lib/boe-sheet-importer";
import { readXlsxWorkbookFromBuffer } from "@/lib/xlsx-reader";
import type { PdfExtractedPage } from "@/lib/pdf-ocr-extractor";

export type DetectedVoucherType =
  | "SALES"
  | "PURCHASE"
  | "CREDIT_NOTE"
  | "DEBIT_NOTE"
  | "JOURNAL";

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

export interface ParsedBatchInvoice {
  id: string;
  sourceFileName: string;
  pageRange: string;
  voucherType: DetectedVoucherType;
  partyName: string;
  partyGstin: string;
  partyPan: string;
  sellerGstin: string;
  invoiceNo: string;
  invoiceDate: string; // YYYY-MM-DD
  dueDate?: string;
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

export function normalizeInvoiceDate(raw: string | undefined | null): string {
  const s = String(raw ?? "").trim();
  if (!s) return new Date().toISOString().slice(0, 10);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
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
    const dd = dmy[1].padStart(2, "0");
    const mm = dmy[2].padStart(2, "0");
    const yy = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
    if (Number(mm) >= 1 && Number(mm) <= 12 && Number(dd) >= 1 && Number(dd) <= 31) {
      return `${yy}-${mm}-${dd}`;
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
      const yy = dMonY[3].length === 2 ? `20${dMonY[3]}` : dMonY[3];
      return `${yy}-${m}-${dMonY[1].padStart(2, "0")}`;
    }
  }
  return new Date().toISOString().slice(0, 10);
}

const INV_NO_STOPWORDS = /^(date|due|party|bill|ship|to|gstin|pan|vehicle|eway|place|original|duplicate|triplicate|copy|for|recipient|transporter|supplier|tax|invoice|details|summary|total|no|num|number)$/i;

function quickExtractInvoiceNo(text: string): string {
  // Handle both inline ("Inv. No. : 095") and myBillBook stacked layout ("Invoice No.\n706")
  // Require explicit No./Num/Number/# token so "TAX INVOICE\nORIGINAL FOR RECIPIENT" never matches!
  const stacked = text.match(/\b(?:invoice|inv\.?|bill|credit\s*note|debit\s*note|vch\.?|voucher|doc\.?)\s*(?:no\.?|num\.?|number|#)\s*[:\-.]?\s*\r?\n\s*([A-Z0-9][A-Z0-9/\-_]{0,24})/i);
  if (stacked && !INV_NO_STOPWORDS.test(stacked[1])) {
    return stacked[1].trim();
  }
  const inline = text.match(/\b(?:invoice|inv\.?|bill|credit\s*note|debit\s*note|vch\.?|voucher|doc\.?)\s*(?:no\.?|num\.?|number|#)\s*[:\-.]?\s*([A-Z0-9][A-Z0-9/\-_]{0,24})/i);
  if (inline && !INV_NO_STOPWORDS.test(inline[1])) {
    return inline[1].trim();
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
  if (/\b(JOURNAL\s*VOUCHER|SERVICE\s*INVOICE|CONSULTANCY\s*FEE|AUDIT\s*FEE|LEGAL\s*FEE|RETAINER\s*FEE)\b/.test(upper) && !/\b(QTY\.?|QUANTITY|HSN\s*NO)\b/.test(upper)) {
    return "JOURNAL";
  }

  const normEntity = (entityGstin || "").trim().toUpperCase();
  if (normEntity && normEntity.length === 15) {
    if (sellerGstin && sellerGstin === normEntity) return "SALES";
    if (buyerGstin && buyerGstin === normEntity) return "PURCHASE";
  }

  const hint = (voucherTypeHint || "").toUpperCase();
  if (hint === "SALES" || hint === "PURCHASE" || hint === "CREDIT_NOTE" || hint === "DEBIT_NOTE" || hint === "JOURNAL") {
    return hint;
  }

  if (/\b(ORIGINAL\s+FOR\s+RECIPIENT|BILL\s+TO|SHIP\s+TO|OUTWARD\s+SUPPLY)\b/.test(upper) && !/\b(SUPPLIER\s+INVOICE|PURCHASE\s+ORDER)\b/.test(upper)) {
    return "SALES";
  }
  return "PURCHASE";
}

function extractBillToBlock(text: string): { name: string; gstin: string; pan: string; placeOfSupply: string } {
  const billToMatch = text.match(/Bill\s*To\s*(?:Ship\s*To[^\n]*)?\r?\n([\s\S]{10,480}?)(?=\r?\n\s*(?:No\.?\s+Items|S\.?\s*No|Sr\.?\s*No|PARTICULARS|SUBTOTAL|Taxable\s*Amount|Description))/i);
  const block = billToMatch ? billToMatch[1] : "";
  const lines = block
    .split(/\r?\n/)
    .map((l) => l.split(/\s{4,}/)[0]?.trim() || "")
    .filter((l) => l && !/^(bill\s*to|ship\s*to|buyer\s*details)$/i.test(l));

  // Fallback for printed billbooks ("M/s. ...")
  let name = "";
  if (lines.length > 0 && !/^(gstin|pan|place|address|c\/o)/i.test(lines[0])) {
    name = lines[0].replace(/^M\/s\.?\s*/i, "").trim();
  } else {
    const msMatch = text.match(/M\/s\.?\s*([A-Za-z0-9&.,'()\-\s]{2,65})/i);
    if (msMatch) name = msMatch[1].split(/\r?\n|\s{3,}/)[0].trim();
  }

  const gstins = [...block.matchAll(GSTIN_RE)].map((m) => m[1].toUpperCase());
  const gstin = gstins[0] || "";
  const panMatch = block.match(/PAN\s*(?:Number|No\.?)?\s*[:\-]?\s*([A-Z]{5}[0-9]{4}[A-Z])/i);
  const pan = (panMatch?.[1] || (gstin ? gstin.slice(2, 12) : "")).toUpperCase();
  const posMatch = text.match(/Place\s*of\s*Supply\s*[:\-]?\s*([A-Za-z0-9\s\-()]{2,40})/i);
  const placeOfSupply = posMatch ? posMatch[1].split(/\r?\n|\s{3,}|Ship\s*To/i)[0].trim() : "";

  return { name, gstin, pan, placeOfSupply };
}

function extractLineItemsFromText(text: string): ParsedInvoiceItem[] {
  const items: ParsedInvoiceItem[] = [];
  const lines = text.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line || line.length < 8) continue;

    // Pattern 1: myBillBook / Tally / Vyapar row:
    // "1   packing material   39239090   2967 PCS   26   13,885.56   91,027.56"
    // Optional next line "(18%)"
    const mMyBill = line.match(
      /^\d{1,3}\s+([A-Za-z0-9][A-Za-z0-9\s\-/&,.()]{1,65}?)\s+(\d{4,8})\s+([\d,.]+)\s*(PCS|NOS|KGS|KG|BOX|CTN|MTR|LTR|SET|PKT|BAG|UNT|UNIT|DOZ|ROL|SQF|GMS|MT)?\s+([\d,.]+)(?:\s+([\d,.]+)(?:\s*\(?(\d{1,2}(?:\.\d{1,2})?)%?\)?)?)?\s+([\d,.]+)$/i
    );
    if (mMyBill) {
      const desc = mMyBill[1].trim();
      if (/^(subtotal|total|taxable|grand\s*total|items|description)/i.test(desc)) continue;
      const qty = parseNum(mMyBill[3]) || 1;
      const rate = parseNum(mMyBill[5]);
      const taxAmt = mMyBill[6] ? parseNum(mMyBill[6]) : 0;
      const lineTotal = parseNum(mMyBill[8]);
      let gstRate = mMyBill[7] ? parseNum(mMyBill[7]) : 0;
      if (!gstRate && i + 1 < lines.length) {
        const nextPct = lines[i + 1].match(/\(?\s*(\d{1,2}(?:\.\d{1,2})?)\s*%\s*\)?/);
        if (nextPct) gstRate = parseNum(nextPct[1]);
      }
      const taxable = round2(qty * rate);
      if (!gstRate && taxAmt > 0 && taxable > 0) {
        gstRate = [0, 5, 12, 18, 28].reduce(
          (best, r) => (Math.abs(r - (taxAmt / taxable) * 100) < Math.abs(best - (taxAmt / taxable) * 100) ? r : best),
          18
        );
      }
      if (rate > 0 || lineTotal > 0) {
        items.push({
          description: desc,
          hsnCode: mMyBill[2],
          qty,
          unit: (mMyBill[4] || "PCS").toUpperCase(),
          rate,
          gstRate: gstRate || 18,
          taxableAmount: taxable,
          taxAmount: round2(taxAmt || (taxable * (gstRate || 18)) / 100),
          lineTotal: round2(lineTotal || taxable + taxAmt),
        });
        continue;
      }
    }

    // Pattern 2: Compact tabular row without trailing tax column
    const mBasic = line.match(
      /^(?:\d{1,3}\s+)?([A-Za-z][A-Za-z0-9\s\-/&,.]{2,50}?)\s+(?:(\d{4,8})\s+)?([\d,.]+)\s+(PCS|NOS|KGS|KG|BOX|CTN|MTR|LTR|SET|PKT|BAG)\s+([\d,.]+)(?:\s+(\d{1,2})%?)?(?:\s+([\d,.]+))?$/i
    );
    if (mBasic) {
      const desc = mBasic[1].trim();
      if (/^(subtotal|total|taxable|grand\s*total|balance|received|previous|current)/i.test(desc)) continue;
      const qty = parseNum(mBasic[3]) || 1;
      const rate = parseNum(mBasic[5]);
      if (rate > 0) {
        const gstRate = mBasic[6] ? parseNum(mBasic[6]) : 18;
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
          lineTotal: mBasic[7] ? parseNum(mBasic[7]) : round2(taxable * (1 + gstRate / 100)),
        });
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
    const isNewDocHeader = /\b(TAX\s+INVOICE|BILL\s+OF\s+SUPPLY|CREDIT\s+NOTE|DEBIT\s+NOTE|JOURNAL\s+VOUCHER|ORIGINAL\s+FOR\s+RECIPIENT)\b/i.test(t);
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
  if (inv.voucherType === "SALES" && inv.grandTotal > 250000 && !inv.partyGstin) {
    flags.push("B2C Large check: >₹2.5L without Buyer GSTIN");
  }
  if (inv.partyGstin && !/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(inv.partyGstin)) {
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
  const counterpartyState = inv.voucherType === "PURCHASE" || inv.voucherType === "DEBIT_NOTE" ? inv.sellerGstin.slice(0, 2) : inv.partyGstin.slice(0, 2);
  const selfState = inv.voucherType === "PURCHASE" || inv.voucherType === "DEBIT_NOTE" ? "" : inv.sellerGstin.slice(0, 2);
  if (selfState && counterpartyState && selfState !== counterpartyState) {
    if (inv.cgstAmount > 0 || inv.sgstAmount > 0) flags.push("Inter-state GSTINs but CGST/SGST present (expect IGST)");
  } else if (selfState && counterpartyState && selfState === counterpartyState) {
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
  const sellerGstin = (vs?.sellerGstin || allGstins[0] || "").toUpperCase();
  const billTo = extractBillToBlock(text);
  const buyerGstin = (vs?.partyGstin || billTo.gstin || allGstins[1] || "").toUpperCase();

  const voucherType: DetectedVoucherType =
    vs?.voucherType && ["SALES", "PURCHASE", "CREDIT_NOTE", "DEBIT_NOTE", "JOURNAL"].includes(vs.voucherType.toUpperCase())
      ? (vs.voucherType.toUpperCase() as DetectedVoucherType)
      : detectVoucherType(text, sellerGstin, buyerGstin, opts.entityGstin, opts.voucherTypeHint);

  // For SALES invoices, counterparty is Buyer (Bill To). For PURCHASE, counterparty is Seller (header/From).
  let partyName = (vs?.partyName || "").trim();
  let partyGstin = (vs?.partyGstin || "").toUpperCase();
  if (!partyName) {
    if (voucherType === "SALES" || voucherType === "CREDIT_NOTE") {
      partyName = billTo.name;
    } else {
      const topLines = text
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !/^(tax\s*invoice|original\s*for|page\s*\d|gstin|pan)/i.test(l));
      const fromMatch = text.match(/(?:^|\r?\n)\s*(?:supplier|seller|from)\s*[:\-]\s*([A-Za-z0-9&.,'()\-\s]{2,65})/i);
      partyName = (fromMatch?.[1]?.split(/\r?\n|\s{3,}/)[0] || topLines[0] || billTo.name || "").trim();
    }
  }
  if (!partyGstin) {
    partyGstin = voucherType === "SALES" || voucherType === "CREDIT_NOTE" ? buyerGstin : sellerGstin;
  }
  const panFromText = text.match(PAN_RE)?.[1] || "";
  const partyPan = partyGstin ? partyGstin.slice(2, 12) : billTo.pan || panFromText;

  const invoiceNo = (vs?.supplierInvoiceNo || quickExtractInvoiceNo(text) || "").trim();
  const invDateMatch =
    text.match(/(?:invoice\s*date|inv\.?\s*date|date)\s*[:\-.]?\s*\r?\n?\s*(\d{1,2}[-/\.]\d{1,2}[-/\.]20\d{2}|20\d{2}[-/]\d{2}[-/]\d{2})/i) ||
    text.match(/\b(\d{1,2}[-/]\d{1,2}[-/]20\d{2}|20\d{2}[-/]\d{2}[-/]\d{2})\b/);
  const invoiceDate = normalizeInvoiceDate(vs?.invoiceDate || invDateMatch?.[1] || "");

  const dueDateMatch = text.match(/Due\s*Date\s*[:\-.]?\s*\r?\n?\s*(\d{1,2}[-/]\d{1,2}[-/]20\d{2}|20\d{2}[-/]\d{2}[-/]\d{2})/i);
  const dueDate = dueDateMatch ? normalizeInvoiceDate(dueDateMatch[1]) : undefined;

  // Handle common typo "Vehichle No." in myBillBook PDFs
  const vehMatch = text.match(/Vehic(?:h)?le\s*No\.?\s*[:\-.]?\s*\r?\n?\s*([A-Z]{2}\s*\d{1,2}\s*[A-Z]{0,3}\s*\d{4})/i);
  const vehicleNo = (vs?.vehicleNo || vehMatch?.[1] || "").replace(/\s+/g, "").toUpperCase() || undefined;
  const ewbMatch = text.match(/E-?\s*way\s*Bill(?:\s*No\.?)?\s*[:\-.]?\s*\r?\n?\s*(\d{12})/i);
  const ewayBillNo = (vs?.ewayBillNo || ewbMatch?.[1] || "").trim() || undefined;

  const grabAmt = (re: RegExp): number => {
    const m = text.match(re);
    return m ? parseNum(m[1]) : 0;
  };

  const items = Array.isArray(vs?.items) && vs!.items!.length > 0 ? vs!.items! : extractLineItemsFromText(text);
  const itemsTaxableSum = round2(items.reduce((s, it) => s + (it.taxableAmount ?? it.qty * it.rate), 0));
  const itemsTaxSum = round2(items.reduce((s, it) => s + (it.taxAmount ?? ((it.qty * it.rate) * (it.gstRate || 0)) / 100), 0));

  const taxableDeclared = vs?.taxableAmount || grabAmt(/(?:Taxable\s*Amount|Total\s*Amount\s*Before\s*Tax)\s*[:\-₹Rs.]*\s*([\d,]+(?:\.\d{1,2})?)/i);
  const cgstAmount = round2(vs?.cgstAmount ?? grabAmt(/CGST\s*(?:@?\s*[\d.]+%?)?\s*[:\-₹Rs.]*\s*([\d,]+(?:\.\d{1,2})?)/i));
  const sgstAmount = round2(vs?.sgstAmount ?? grabAmt(/SGST\s*(?:@?\s*[\d.]+%?)?\s*[:\-₹Rs.]*\s*([\d,]+(?:\.\d{1,2})?)/i));
  const igstAmount = round2(vs?.igstAmount ?? grabAmt(/IGST\s*(?:@?\s*[\d.]+%?)?\s*[:\-₹Rs.]*\s*([\d,]+(?:\.\d{1,2})?)/i));
  const freightAmount = round2(vs?.freightAmount ?? grabAmt(/Freight\s*[:\-₹Rs.]*\s*([\d,]+(?:\.\d{1,2})?)/i));
  const roundOffMatch = text.match(/Round\s*Off\s*[:\-₹Rs.]*\s*(-?[\d,]+(?:\.\d{1,2})?)/i);
  const roundOff = round2(vs?.roundOff ?? (roundOffMatch ? parseNum(roundOffMatch[1]) : 0));
  const totalDeclared = vs?.grandTotal || grabAmt(/(?:Grand\s*Total|Total\s*Amount|Net\s*Total|Invoice\s*Total)\s*[:\-₹Rs.]*\s*([\d,]+(?:\.\d{1,2})?)/i);

  const taxableAmount = round2(taxableDeclared || itemsTaxableSum);
  const gstAmount = round2(vs?.gstAmount ?? (cgstAmount + sgstAmount + igstAmount || itemsTaxSum));
  const grandTotal = round2(totalDeclared || taxableAmount + gstAmount + freightAmount + roundOff);

  const isHandwrittenOrScanned = Boolean(opts.isImage || (opts.usedOcr && items.length === 0));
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
    partyName,
    partyGstin,
    partyPan,
    sellerGstin,
    invoiceNo,
    invoiceDate,
    dueDate,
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
  const cCgst = findCol(headers, [/cgst/]);
  const cSgst = findCol(headers, [/sgst/]);
  const cIgst = findCol(headers, [/igst/]);
  const cTax = findCol(headers, [/total\s*tax|tax\s*amt|gst\s*amt/]);
  const cTotal = findCol(headers, [/grand\s*total|invoice\s*val|total\s*amount|\btotal\b|net\s*amount/]);
  const cVeh = findCol(headers, [/vehic|truck/]);

  const groups = new Map<string, ParsedBatchInvoice>();
  const defaultType: DetectedVoucherType =
    opts.voucherTypeHint && ["SALES", "PURCHASE", "CREDIT_NOTE", "DEBIT_NOTE", "JOURNAL"].includes(opts.voucherTypeHint.toUpperCase())
      ? (opts.voucherTypeHint.toUpperCase() as DetectedVoucherType)
      : "SALES";

  for (let r = headerIdx + 1; r < rows.length && groups.size < 250; r++) {
    const row = rows[r];
    if (!row || row.every((c) => !String(c || "").trim())) continue;
    const invNo = cInv >= 0 ? String(row[cInv] || "").trim() : "";
    const party = cParty >= 0 ? String(row[cParty] || "").trim() : "";
    if (!invNo && !party) continue;
    if (/^(total|grand\s*total|sub\s*total)$/i.test(party) || /^(total|grand\s*total)$/i.test(invNo)) continue;

    const rawType = cType >= 0 ? String(row[cType] || "").toUpperCase() : "";
    let vType: DetectedVoucherType = defaultType;
    if (/CREDIT\s*NOTE|SALES\s*RETURN|CN/.test(rawType)) vType = "CREDIT_NOTE";
    else if (/DEBIT\s*NOTE|PURCHASE\s*RETURN|DN/.test(rawType)) vType = "DEBIT_NOTE";
    else if (/JOURNAL|\bJV\b/.test(rawType)) vType = "JOURNAL";
    else if (/PURCH/.test(rawType)) vType = "PURCHASE";
    else if (/SALE/.test(rawType)) vType = "SALES";

    const invDate = normalizeInvoiceDate(cDate >= 0 ? row[cDate] : "");
    const key = `${vType}|${invNo || `ROW_${r}`}|${invDate}|${party.toUpperCase()}`;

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
    const gstRate = cGstPct >= 0 && parseNum(row[cGstPct]) >= 0
      ? parseNum(row[cGstPct])
      : lineTaxable > 0 && lineTax > 0
        ? [0, 5, 12, 18, 28].reduce(
            (best, rt) => (Math.abs(rt - (lineTax / lineTaxable) * 100) < Math.abs(best - (lineTax / lineTaxable) * 100) ? rt : best),
            18
          )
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
    const partyKey = `${inv.partyGstin || inv.partyName.toUpperCase()}::${key}`;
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
