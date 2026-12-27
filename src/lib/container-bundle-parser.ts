import { normalizePincode, extractPincodeFromText } from "./pincode-utils";
import type { NormalizedSheetLine, NormalizedVoucherDraft } from "./boe-sheet-importer";

export type ContainerDocRole =
  | "BOE"
  | "INVOICE"
  | "PACKING_LIST"
  | "SPREADSHEET"
  | "EWAY_JSON"
  | "OTHER";

export interface ParsedInvoicePdfData {
  invoiceNo: string;
  invoiceDate: string;
  exporterName: string;
  exporterAddress: string;
  countryOfOrigin: string;
  consigneeName: string;
  consigneeGstin: string;
  consigneeAddress: string;
  containerNo: string;
  blNo: string;
  portOfDischarge: string;
  finalDestination: string;
  cartons: number;
  grossWeightKg: number;
  currencyCode: string;
  totalAmountForex: number;
  items: Array<{
    sno: number;
    description: string;
    netWtKg: number;
    unit: string;
    qty: number;
    rateForex: number;
    amountForex: number;
  }>;
}

export interface ParsedPackingListPdfData {
  cartons: number;
  grossWeightKg: number;
  items: Array<{
    sno: number;
    mark: string;
    description: string;
    unit: string;
    netWtKg: number;
    cartons: number;
    billingQty: number;
    totalQty: number;
  }>;
}

export interface ParsedBoeItemDuty {
  itemSno: number;
  hsnCode: string;
  description: string;
  cQty: number;
  cUqc: string;
  sQty: number;
  sUqc: string;
  unitPriceForex: number;
  amountForex: number;
  assessableValueInr: number;
  totalDutyInr: number;
  bcdRate: number;
  bcdAmount: number;
  swsAmount: number;
  igstRate: number;
  igstAmount: number;
  caidcRate: number;
  caidcAmount: number;
  otherCustomDutyAmount: number;
}

export interface ParsedBoePdfData {
  portCode: string;
  boeNo: string;
  boeDate: string;
  importerName: string;
  importerGstin: string;
  supplierName: string;
  supplierAddress: string;
  countryOfOrigin: string;
  invoiceNo: string;
  invoiceDate: string;
  invoiceCurrency: string;
  invoiceAmountForex: number;
  exchangeRate: number;
  totalAssessableValueInr: number;
  bcdInr: number;
  swsInr: number;
  caidcOrOtherDutyInr: number;
  igstInr: number;
  fineInr: number;
  interestInr: number;
  penaltyInr: number;
  totalDutyInr: number;
  challanNo: string;
  blNo: string;
  containerNo: string;
  pkgCount: number;
  grossWeightKg: number;
  portHeaderAddress?: string;
  portPlace?: string;
  importerAddress?: string;
  itemHsnMatches: ParsedBoeItemDuty[];
}

export interface ContainerBundleDraft extends NormalizedVoucherDraft {
  exporterAddress?: string;
  countryOfOrigin?: string;
  consigneeName?: string;
  consigneeGstin?: string;
  consigneeAddress?: string;
  containerNo?: string;
  blNo?: string;
  portOfDischarge?: string;
  finalDestination?: string;
  portHeaderAddress?: string;
  portPlace?: string;
  rawBoeDescriptions?: string[];
  cartons?: number;
  grossWeightKg?: number;
  challanNo?: string;
  bcdInr?: number;
  swsInr?: number;
  caidcOrOtherDutyInr?: number;
  fineInr?: number;
  igstBreakdownByRate?: Array<{ gstRate: number; igstAmount: number }>;
}

function validUtcIso(y: number, mo: number, d: number): string {
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return "";
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return "";
  return `${String(y).padStart(4, "0")}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function toIsoDate(raw: string): string {
  const s = (raw || "").trim();
  const isoM = s.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoM) return validUtcIso(Number(isoM[1]), Number(isoM[2]), Number(isoM[3]));
  const dmy = s.match(/\b(\d{1,2})[\/\-](\d{1,2})[\/\-](20\d{2})\b/);
  if (dmy) {
    return validUtcIso(Number(dmy[3]), Number(dmy[2]), Number(dmy[1]));
  }
  const monMap: Record<string, string> = {
    JAN: "01", FEB: "02", MAR: "03", APR: "04", MAY: "05", JUN: "06",
    JUL: "07", AUG: "08", SEP: "09", OCT: "10", NOV: "11", DEC: "12",
  };
  const dMonY = s.match(/\b(\d{1,2})[\/\-]([A-Za-z]{3})[\/\-](\d{2,4})\b/);
  if (dMonY) {
    const mm = monMap[dMonY[2].toUpperCase()];
    const dd = Number(dMonY[1]);
    if (mm) {
      const yy = Number(dMonY[3].length === 2 ? `20${dMonY[3]}` : dMonY[3]);
      return validUtcIso(yy, Number(mm), dd);
    }
  }
  return "";
}

function numVal(raw: string | undefined): number {
  if (!raw) return 0;
  const cleaned = raw.replace(/,/g, "").replace(/[^\d.-]/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

export function classifyContainerFileRole(fileName: string, textSample = ""): ContainerDocRole {
  const lower = fileName.toLowerCase();
  if (lower.endsWith(".xlsx") || lower.endsWith(".xlsm") || lower.endsWith(".csv") || lower.endsWith(".tsv")) {
    return "SPREADSHEET";
  }
  if (lower.endsWith(".json")) {
    return "EWAY_JSON";
  }
  if (
    /\b(pl|packing[\s_-]*list|pack)\b/i.test(lower) ||
    /DETAILED PACKING LIST/i.test(textSample)
  ) {
    return "PACKING_LIST";
  }
  if (
    /\b(be|boe)\b/i.test(lower) ||
    /^\d{6,8}\s*[-_]/i.test(lower) ||
    /BILL OF ENTRY|PART - I - BILL OF ENTRY|TOT\.?ASS VAL/i.test(textSample)
  ) {
    return "BOE";
  }
  if (
    /\b(in|inv|invoice)\b/i.test(lower) ||
    /COMMERCIAL INVOICE/i.test(textSample)
  ) {
    return "INVOICE";
  }
  return "OTHER";
}

export function parseCommercialInvoiceText(layoutText: string): ParsedInvoicePdfData {
  const lines = layoutText.split(/\r?\n/);
  const full = layoutText;

  const invNo =
    full.match(/Invoice\s*No\.?\s*[:\-]?\s*([A-Z0-9\/\-]{4,28})/i)?.[1]?.trim() || "";
  const rawDate =
    full.match(/Invoice\s*No[\s\S]{0,140}?Date\s*[:\-]?\s*(\d{1,2}[\/\-]\d{1,2}[\/\-]20\d{2}|20\d{2}-\d{2}-\d{2})/i)?.[1] ||
    full.match(/\b(\d{2}[\/\-]\d{2}[\/\-]20\d{2})\b/)?.[1] ||
    "";
  const invoiceDate =
    toIsoDate(rawDate) || new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

  const containerNo =
    full.match(/Container\s*No\.?\s*[:\-]?\s*([A-Z]{4}\d{7})/i)?.[1]?.toUpperCase() ||
    full.match(/\b([A-Z]{4}\d{7})\b/)?.[1]?.toUpperCase() ||
    "";
  const blNo =
    full.match(/BL\s*No\.?\s*[:\-]?\s*(?:\r?\n\s*)?([A-Z0-9\/\-]{5,24})/i)?.[1]?.trim() || "";
  const portOfDischarge =
    full.match(/Port of Discharg\w*\s+([A-Za-z0-9,\s.\-]{3,40}?)(?:\r?\n|$)/i)?.[1]?.trim() || "";
  const finalDest =
    full.match(/Final Destination\s+([A-Za-z0-9,\s()\-]{3,50}?)(?:\s{2,}|GROSS|\r?\n|$)/i)?.[1]?.trim() || "";
  const countryOfOrigin =
    full.match(/Country of Origi\w*\s+([A-Za-z\s]{3,25}?)(?:\s{2,}|Pre Carriage|\r?\n|$)/i)?.[1]?.trim().toUpperCase() ||
    "CHINA";

  const cartons = numVal(full.match(/Number of Cartons\s*[:\-]?\s*(\d+)/i)?.[1]);
  const grossWeightKg = numVal(full.match(/GROSS WEIGHT\s*[:\-]?\s*([\d,.]+)/i)?.[1]);

  let exporterName = "";
  const exporterAddrParts: string[] = [];
  let consigneeName = "";
  const consigneeAddrParts: string[] = [];
  let consigneeGstin = "";

  let inExporter = false;
  let inConsignee = false;
  for (const ln of lines) {
    const t = ln.trim();
    if (/^EXPORTER\s*:/i.test(t)) {
      inExporter = true;
      inConsignee = false;
      const rawNm = t.replace(/^EXPORTER\s*:\s*/i, "").split(/\s{3,}|Invoice No/i)[0].trim();
      // Ignore pure non-ASCII company title if English name follows on next line
      if (rawNm && /[A-Za-z]{3,}/.test(rawNm)) exporterName = rawNm;
      continue;
    }
    if (/^CONSIGNEE\s*:/i.test(t)) {
      inExporter = false;
      inConsignee = true;
      const nm = t.replace(/^CONSIGNEE\s*:\s*/i, "").split(/\s{3,}|BL No/i)[0].trim();
      if (nm) consigneeName = nm;
      continue;
    }
    if (/^GST(?:IN)?\s*:/i.test(t)) {
      const gm = t.match(/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/);
      if (gm) consigneeGstin = gm[1];
      inConsignee = false;
      continue;
    }
    if (/^(Payment Terms|Country of Origi|S\.NO\.)/i.test(t)) {
      inExporter = false;
      inConsignee = false;
      continue;
    }
    if (inExporter) {
      const seg = t.split(/\s{4,}|Date\s+\d|Container No|BL No/i)[0].trim();
      if (!exporterName && seg && !/^ADD\s*:/i.test(seg) && /[A-Za-z]{3,}/.test(seg)) {
        exporterName = seg;
      } else {
        const cleanAddr = seg.replace(/^ADD\s*:\s*/i, "").trim();
        if (cleanAddr) exporterAddrParts.push(cleanAddr);
      }
    }
    if (inConsignee) {
      const seg = t.split(/\s{4,}|BL No|Vassel|Vessel|NGP|Port of/i)[0].trim();
      if (seg) consigneeAddrParts.push(seg);
    }
  }

  let currencyCode = "USD";
  if (/\bEUR\b|€/.test(full)) currencyCode = "EUR";
  else if (/\bGBP\b|£/.test(full)) currencyCode = "GBP";
  else if (/\bCNY\b|\bRMB\b/.test(full)) currencyCode = "CNY";
  else if (/\bAED\b/.test(full)) currencyCode = "AED";

  const items: ParsedInvoicePdfData["items"] = [];
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    // Typical column line: "   1   FOOD PAN   3491.60   PCS   7902.00   0.300   2370.60"
    const m = ln.match(
      /^\s*(\d{1,3})\s{2,}(.+?)\s{2,}([\d,.]+)\s+([A-Za-z.]{2,8})\s+([\d,.]+)\s+([\d,.]+)\s+([\d,.]+)\s*$/
    );
    if (m) {
      let desc = m[2].replace(/\s+/g, " ").trim();
      // Check next line for wrapped product description tail (without starting serial/total)
      const nextLn = lines[i + 1] || "";
      const cont = nextLn.match(/^\s{6,55}([A-Za-z][A-Za-z0-9\s\-()\/]{1,40})\s*$/);
      if (cont && !/CARTOON|TOTAL|Declaration|STAMP|SUBTOTAL/i.test(cont[1])) {
        desc = `${desc} ${cont[1].trim()}`.replace(/\s+/g, " ");
      }
      items.push({
        sno: Number(m[1]),
        description: desc,
        netWtKg: numVal(m[3]),
        unit: m[4].replace(/\./g, "").toUpperCase(),
        qty: numVal(m[5]),
        rateForex: numVal(m[6]),
        amountForex: numVal(m[7]),
      });
    }
  }

  const totalAmountForex =
    Number(items.reduce((s, x) => s + x.amountForex, 0).toFixed(2)) ||
    numVal(full.match(/(?:CARTOON AS PER PACKING LIST|TOTAL)\s+([\d,.]+)\s*$/im)?.[1]);

  return {
    invoiceNo: invNo,
    invoiceDate,
    exporterName: exporterName || "Overseas Supplier",
    exporterAddress: exporterAddrParts.join(", "),
    countryOfOrigin,
    consigneeName,
    consigneeGstin,
    consigneeAddress: consigneeAddrParts.join(", "),
    containerNo,
    blNo,
    portOfDischarge,
    finalDestination: finalDest,
    cartons,
    grossWeightKg,
    currencyCode,
    totalAmountForex,
    items,
  };
}

export function parsePackingListText(layoutText: string): ParsedPackingListPdfData {
  const lines = layoutText.split(/\r?\n/);
  const full = layoutText;
  const cartons = numVal(full.match(/Number of Cartons\s*[:\-]?\s*(\d+)/i)?.[1]);
  const grossWeightKg = numVal(full.match(/GROSS WEIGHT\s*[:\-]?\s*([\d,.]+)/i)?.[1]);
  const items: ParsedPackingListPdfData["items"] = [];

  for (const ln of lines) {
    // Pattern: "  1   KLT   FOOD PAN   PCS   3491.60   115   7902.00   7902" or "  1   MK   BEARING   KGS   9600.00   8 PLT   9600.00   12095"
    const m = ln.match(
      /^\s*(\d{1,3})\s+(?:([A-Za-z0-9\-/]{1,18})\s{2,})?(.+?)\s{2,}([A-Za-z.]{2,8})\s+([\d,.]+)\s+(\d+(?:\.\d+)?(?:\s*[A-Za-z]{2,5})?)\s+([\d,.]+)(?:\s+([\d,.]+))?\s*$/
    );
    if (m) {
      items.push({
        sno: Number(m[1]),
        mark: (m[2] || "").trim(),
        description: m[3].replace(/\s+/g, " ").trim(),
        unit: m[4].replace(/\./g, "").toUpperCase(),
        netWtKg: numVal(m[5]),
        cartons: numVal(m[6]),
        billingQty: numVal(m[7]),
        totalQty: numVal(m[8] || m[7]),
      });
    }
  }

  return { cartons, grossWeightKg, items };
}

function parseBoePart2Items(text: string): Array<{
  sno: number;
  cth: string;
  description: string;
  unitPriceForex: number;
  qty: number;
  uqc: string;
  amountForex: number;
}> {
  const out: Array<{
    sno: number;
    cth: string;
    description: string;
    unitPriceForex: number;
    qty: number;
    uqc: string;
    amountForex: number;
  }> = [];
  const p2Idx = text.search(/PART\s*-\s*II\s*-\s*INVOICE/i);
  const p3Idx = text.search(/PART\s*-\s*III\s*-\s*DUTIES/i);
  const slice = p2Idx !== -1 ? text.slice(p2Idx, p3Idx > p2Idx ? p3Idx : undefined) : text;
  const lines = slice.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    // e.g. "  1   73239390   FOOD PAN   .300000   7902.000000   PCS   2370.60"
    const m = lines[i].match(
      /^\s*(\d{1,3})\s+(\d{8})\s+(.+?)\s{2,}([\d,.]*\d)\s+([\d,.]+)\s+([A-Z]{2,6})\s+([\d,.]+)\s*$/i
    );
    if (m) {
      let desc = m[3].replace(/\s+/g, " ").trim();
      const next = lines[i + 1]?.trim() || "";
      if (next && !/^\d/.test(next) && !/^(SS|SE|ED|AS|CO|PY|GLOSSARY|Page)/i.test(next) && next.length <= 45) {
        desc = `${desc} ${next}`.replace(/\s+/g, " ");
      }
      out.push({
        sno: Number(m[1]),
        cth: m[2],
        description: desc,
        unitPriceForex: numVal(m[4]),
        qty: numVal(m[5]),
        uqc: m[6].toUpperCase(),
        amountForex: numVal(m[7]),
      });
    }
  }
  return out;
}

function parseNumericTokensWithX(line: string): Array<{ x: number; midX: number; val: number }> {
  const out: Array<{ x: number; midX: number; val: number }> = [];
  for (const m of line.matchAll(/\d[\d,]*\.?\d*|\.\d+/g)) {
    if (m.index === undefined) continue;
    const val = numVal(m[0]);
    out.push({
      x: m.index,
      midX: m.index + m[0].length / 2,
      val,
    });
  }
  return out;
}

function assignRowValuesByHeaderColumns(
  line: string,
  colOffsets: Array<{ key: string; pos: number }>
): Record<string, number> {
  const result: Record<string, number> = {};
  if (!line || colOffsets.length === 0) return result;
  const tokens = parseNumericTokensWithX(line);
  // Strip leading non-data token if it's just label text; header positions start well right of margin (> 14)
  const firstHeaderPos = colOffsets[0].pos;
  for (const tok of tokens) {
    if (tok.midX < firstHeaderPos - 8) continue;
    let bestKey = colOffsets[0].key;
    let bestDist = Infinity;
    for (let k = 0; k < colOffsets.length; k++) {
      const dist = Math.abs(tok.midX - (colOffsets[k].pos + 3));
      if (dist < bestDist) {
        bestDist = dist;
        bestKey = colOffsets[k].key;
      }
    }
    if (bestDist <= 22 && result[bestKey] === undefined) {
      result[bestKey] = tok.val;
    }
  }
  return result;
}

function parseBoePart3Duties(text: string): ParsedBoeItemDuty[] {
  const p3Idx = text.search(/PART\s*-\s*III\s*-\s*DUTIES/i);
  if (p3Idx === -1) return [];
  const slice = text.slice(p3Idx);
  const lines = slice.split(/\r?\n/);
  const items: ParsedBoeItemDuty[] = [];

  for (let i = 0; i < lines.length; i++) {
    const hdr = lines[i].match(/^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{8})\s+\S+\s+(.+?)(?:\s{3,}[YN\s]{3,}|$)/i);
    if (!hdr) continue;

    const itemSno = Number(hdr[2]);
    const hsnCode = hdr[3];
    const description = hdr[4].replace(/\s+/g, " ").trim();

    let cQty = 0, cUqc = "PCS", sQty = 0, sUqc = "KGS";
    let assessableValueInr = 0, totalDutyInr = 0;
    let bcdRate = 0, bcdAmount = 0, swsRate = 0, swsAmount = 0, igstRate = 18, igstAmount = 0;
    let caidcRate = 0, caidcAmount = 0, otherCustomDutyAmount = 0;

    let activeTable: "NONE" | "B_ITEM" | "C_OTHER" = "NONE";
    let bColOffsets: Array<{ key: string; pos: number }> = [];
    let cColOffsets: Array<{ key: string; pos: number }> = [];

    // Scan up to 75 lines until next Part-III item header (`1.INVSNO 2.ITEMSN` or next `inv item CTH`)
    for (let j = i + 1; j < Math.min(lines.length, i + 75); j++) {
      const l = lines[j];
      if (/1\.INVSNO\s+2\.ITEMSN/i.test(l)) break;
      if (j > i + 4 && /^\s*(\d{1,3})\s+(\d{1,3})\s+(\d{8})\s+\S+\s+/i.test(l)) break;

      if (/11\.UPI\s+12\.COO\s+13\.C\.QTY/i.test(l) && lines[j + 1]) {
        const vals = lines[j + 1].trim().split(/\s+/);
        // Example: ".3 CN 7902 PCS 3491.6 KGS S N N GNX100"
        if (vals.length >= 6 && /^[\d.]/.test(vals[2])) {
          cQty = numVal(vals[2]);
          cUqc = (vals[3] || "PCS").toUpperCase();
          if (/^[\d.]/.test(vals[4])) {
            sQty = numVal(vals[4]);
            sUqc = (vals[5] || "KGS").toUpperCase();
          }
        }
      }
      if (/29\.ASSESS VALUE\s+30\.\s*TOTAL DUTY/i.test(l) && lines[j + 1]) {
        const tailNums = (lines[j + 1].match(/\d[\d,]*\.?\d*/g) || []).map((x) => numVal(x));
        if (tailNums.length >= 2) {
          assessableValueInr = tailNums[tailNums.length - 2];
          totalDutyInr = tailNums[tailNums.length - 1];
        }
      }

      if (/1\.\s*BCD\b/i.test(l) && /3\.\s*SWS\b/i.test(l)) {
        activeTable = "B_ITEM";
        bColOffsets = [
          { key: "BCD", pos: l.search(/1\.\s*BCD/i) },
          { key: "CVD05", pos: l.search(/2\.\s*CVD/i) },
          { key: "SWS", pos: l.search(/3\.\s*SWS/i) },
          { key: "SAD", pos: l.search(/4\.\s*SAD/i) },
          { key: "IGST", pos: l.search(/5\.\s*IGST/i) },
          { key: "GCESS", pos: l.search(/6\.\s*G\.\s*CESS/i) },
          { key: "ADD", pos: l.search(/7\.\s*ADD/i) },
          { key: "CVD", pos: l.search(/8\.\s*CVD/i) },
          { key: "SG", pos: l.search(/9\.\s*SG/i) },
          { key: "TVAL", pos: l.search(/10\.\s*T\.\s*VAL/i) },
        ].filter((c) => c.pos >= 0);
        continue;
      }
      if (/5\.\s*CAIDC\b/i.test(l) || /1\.\s*SP\s*EXD/i.test(l)) {
        activeTable = "C_OTHER";
        cColOffsets = [
          { key: "SPEXD", pos: l.search(/1\.\s*SP\s*EXD/i) },
          { key: "CHCESS", pos: l.search(/2\.\s*CHCESS/i) },
          { key: "TTA", pos: l.search(/3\.\s*TTA/i) },
          { key: "CESS", pos: l.search(/4\.\s*CESS/i) },
          { key: "CAIDC", pos: l.search(/5\.\s*CAIDC/i) },
          { key: "EAIDC", pos: l.search(/6\.\s*EAIDC/i) },
          { key: "CUSEDC", pos: l.search(/7\.\s*CUS\s*EDC/i) },
          { key: "CUSHEC", pos: l.search(/8\.\s*CUS\s*HEC/i) },
          { key: "NCD", pos: l.search(/9\.\s*NCD/i) },
          { key: "AGGR", pos: l.search(/10\.\s*AGGR/i) },
        ].filter((c) => c.pos >= 0);
        continue;
      }
      if (/1\.\s*OTHCUS/i.test(l)) {
        activeTable = "NONE";
        continue;
      }

      const isRateRow = /(?:^|\s)Rate\s+[\d.]/i.test(l);
      const isAmtRow = /(?:^|\s)Amount\s+[\d.]/i.test(l);

      if (activeTable === "B_ITEM" && isRateRow) {
        const mappedRates = assignRowValuesByHeaderColumns(l, bColOffsets);
        if (mappedRates.BCD !== undefined) {
          bcdRate = mappedRates.BCD;
        } else {
          const rNums = parseNumericTokensWithX(l).map((t) => t.val);
          if (rNums.length >= 1) bcdRate = rNums[0];
        }
        if (mappedRates.SWS !== undefined) swsRate = mappedRates.SWS;
        if (mappedRates.IGST !== undefined && mappedRates.IGST > 0) {
          igstRate = mappedRates.IGST;
        } else {
          const rNums = parseNumericTokensWithX(l).map((t) => t.val);
          const gstCand = rNums.find((r, idx) => idx >= 1 && [3, 5, 12, 18, 28, 40].includes(r));
          if (gstCand !== undefined) igstRate = gstCand;
        }
      } else if (activeTable === "B_ITEM" && isAmtRow) {
        const mappedAmts = assignRowValuesByHeaderColumns(l, bColOffsets);
        if (mappedAmts.BCD !== undefined || mappedAmts.IGST !== undefined) {
          bcdAmount = mappedAmts.BCD ?? 0;
          swsAmount = mappedAmts.SWS ?? 0;
          igstAmount = mappedAmts.IGST ?? 0;
          otherCustomDutyAmount = Number(
            (
              otherCustomDutyAmount +
              (mappedAmts.CVD05 ?? 0) +
              (mappedAmts.SAD ?? 0) +
              (mappedAmts.GCESS ?? 0) +
              (mappedAmts.ADD ?? 0) +
              (mappedAmts.CVD ?? 0) +
              (mappedAmts.SG ?? 0)
            ).toFixed(2)
          );
        } else {
          const aNums = parseNumericTokensWithX(l).map((t) => t.val);
          if (aNums.length >= 3) {
            bcdAmount = aNums[0];
            swsAmount = aNums[1] > 0 && aNums[1] <= aNums[0] * 0.2 ? aNums[1] : 0;
            igstAmount = aNums[1] > aNums[0] * 0.2 ? aNums[1] : aNums[2];
          }
        }
      } else if (activeTable === "C_OTHER" && isRateRow) {
        const mappedRates = assignRowValuesByHeaderColumns(l, cColOffsets);
        if (mappedRates.CAIDC !== undefined) caidcRate = mappedRates.CAIDC;
      } else if (activeTable === "C_OTHER" && isAmtRow) {
        const mappedAmts = assignRowValuesByHeaderColumns(l, cColOffsets);
        if (mappedAmts.CAIDC !== undefined) caidcAmount = mappedAmts.CAIDC;
        const cExtra =
          (mappedAmts.SPEXD ?? 0) +
          (mappedAmts.CHCESS ?? 0) +
          (mappedAmts.TTA ?? 0) +
          (mappedAmts.CESS ?? 0) +
          (mappedAmts.EAIDC ?? 0) +
          (mappedAmts.CUSEDC ?? 0) +
          (mappedAmts.CUSHEC ?? 0) +
          (mappedAmts.NCD ?? 0);
        if (cExtra > 0) {
          otherCustomDutyAmount = Number((otherCustomDutyAmount + cExtra).toFixed(2));
        }
      }
    }

    // Refine ICEGATE 1-decimal truncated BCD/SWS/IGST amounts against exact rate * assessable value when consistent
    if (assessableValueInr > 0 && bcdRate > 0) {
      const calcBcd = Number(((assessableValueInr * bcdRate) / 100).toFixed(2));
      if (bcdAmount === 0 || Math.abs(calcBcd - bcdAmount) <= 0.25) {
        bcdAmount = calcBcd;
      }
      const effSwsRate = swsRate > 0 ? swsRate : (swsAmount > 0 ? 10 : 0);
      if (effSwsRate > 0) {
        const calcSws = Number(((bcdAmount * effSwsRate) / 100).toFixed(2));
        if (swsAmount === 0 || Math.abs(calcSws - swsAmount) <= 0.25) {
          swsAmount = calcSws;
        }
      }
    }
    if (
      totalDutyInr > 0 &&
      igstAmount > 0 &&
      otherCustomDutyAmount === 0 &&
      totalDutyInr - igstAmount - (bcdAmount + swsAmount + caidcAmount) > 0.25
    ) {
      otherCustomDutyAmount = Number(
        Math.max(0, totalDutyInr - igstAmount - bcdAmount - swsAmount - caidcAmount).toFixed(2)
      );
    }
    if (assessableValueInr > 0 && igstRate > 0) {
      const calcTaxBase = Number(
        (assessableValueInr + bcdAmount + swsAmount + caidcAmount + otherCustomDutyAmount).toFixed(2)
      );
      const calcIgst = Number(((calcTaxBase * igstRate) / 100).toFixed(2));
      if (igstAmount === 0 || Math.abs(calcIgst - igstAmount) <= 0.35) {
        igstAmount = calcIgst;
      }
    }

    items.push({
      itemSno,
      hsnCode,
      description,
      cQty,
      cUqc,
      sQty,
      sUqc,
      unitPriceForex: 0,
      amountForex: 0,
      assessableValueInr,
      totalDutyInr,
      bcdRate,
      bcdAmount,
      swsAmount,
      igstRate,
      igstAmount,
      caidcRate,
      caidcAmount,
      otherCustomDutyAmount,
    });
  }
  return items;
}

export function parseBoeOcrText(ocrText: string): ParsedBoePdfData {
  const text = ocrText || "";
  const beHdr =
    text.match(/\b(IN[A-Z0-9]{3,4})\s+\|?\s*(\d{6,8})\s*[|\s_]+(\d{1,2}[\/\-]\d{1,2}[\/\-]20\d{2})/i) ||
    text.match(/BE\s*No[\s\S]{0,80}?\b(IN[A-Z0-9]{3,4})\s+(\d{6,8})\s+(\d{2}[\/\-]\d{2}[\/\-]20\d{2})/i);

  const portCode = (beHdr?.[1] || text.match(/\b(IN[A-Z]{3}\d)\b/)?.[1] || "INCML6").toUpperCase();
  const boeNo = beHdr?.[2] || text.match(/\bBE0?(\d{7})/)?.[1] || text.match(/E-Way[^\d]*(\d{7})/)?.[1] || "";
  const boeDate = toIsoDate(beHdr?.[3] || "") || "";

  const gstin = text.match(/\b([0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z])\b/)?.[1] || "";
  const fxMatch =
    text.match(/[17lI]\s*(USD|EUR|GBP|CNY|AED)\s*[=\-]\s*([\d,.]+)\s*INR/i) ||
    text.match(/(USD|EUR|GBP|CNY|AED)\s*=\s*([\d,.]+)/i);
  const invoiceCurrency = (fxMatch?.[1] || "USD").toUpperCase();
  const exchangeRate = numVal(fxMatch?.[2]);

  // Duties line near "1.BCD ... 3.SWS ... 7.IGST ... 18.TOT.ASS VAL" and "14.TOTAL DUTY ... 15.INT 16.PNLTY 17.FINE"
  let totalAssessableValueInr = 0;
  let totalDutyInr = 0;
  let bcdInr = 0;
  let swsInr = 0;
  let igstInr = 0;
  let fineInr = 0;
  let interestInr = 0;
  let penaltyInr = 0;

  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const ln = lines[i];
    if (/1\.BCD[\s\S]*18\.TOT\.?ASS/i.test(ln)) {
      const block =
        lines
          .slice(i + 1, i + 12)
          .find((l) => (l.match(/\d[\d,]*(?:\.\d{1,2})?/g) || []).length >= 3) || "";
      const nums = (block.match(/\d[\d,]*(?:\.\d{1,2})?/g) || []).map((x) => numVal(x));
      if (nums.length >= 4) {
        totalAssessableValueInr = nums[nums.length - 1];
        bcdInr = nums[0];
        if (nums.length >= 7) {
          swsInr = nums[2];
          // G.CESS sits between IGST and TOT.ASS VAL (usually 0)
          igstInr = nums[nums.length - 2] === 0 ? nums[nums.length - 3] : nums[nums.length - 2];
        } else {
          igstInr = nums[nums.length - 2];
          swsInr = nums.length >= 5 ? nums[1] : 0;
        }
      }
    }
    if (/14\.TOTAL DUTY[\s\S]*19\.TOT\.\s*AMOUNT/i.test(ln)) {
      const block = lines.slice(i + 1, i + 12).find((l) => /\d{3,}/.test(l)) || "";
      const nums = (block.match(/\d[\d,]*(?:\.\d{1,2})?/g) || []).map((x) => numVal(x));
      if (nums.length >= 1) {
        totalDutyInr = nums[0];
        if (nums.length >= 5) {
          interestInr = nums[1];
          penaltyInr = nums[2];
          fineInr = nums[3];
        }
      }
    }
  }

  if (!totalAssessableValueInr) {
    const avm = text.match(/TOT\.?ASS\s*VAL[\s\S]{0,160}?([\d,]{4,}(?:\.\d{1,2})?)/);
    if (avm) totalAssessableValueInr = numVal(avm[1]);
  }

  // Extract Port Header only when it is an actual ICD/Port location (never ICEGATE table header noise like "PORT : Nos 1 20 1 BILL OF")
  let portHeaderAddress: string | undefined;
  const portCandMatches = [
    ...text.matchAll(/PORT\s*[:\-]\s*([^\r\n]{6,115})/gi),
    ...text.matchAll(/\b(ICD\s+[A-Z][A-Z0-9\s,.\-\/()]{4,95})/gi),
  ];
  for (const m of portCandMatches) {
    const cleaned = m[1].replace(/^PORT\s*[:\-]\s*/i, "").replace(/\s+/g, " ").trim();
    if (/BILL\s+OF|HOME\s+CONSUMPTION|^Nos\b|ITEMSN|INVSNO|PACK\s+LIST|S\.\s*NO/i.test(cleaned)) {
      continue;
    }
    if (
      /\b(?:ICD|CFS|PORT|NHAVA|MUNDRA|KATHUWAS|TUGHLAKABAD|DADRI|GARHI|PIPAVAV|ALWAR|RAJASTHAN|GUJARAT|MAHARASHTRA|DELHI|MUMBAI|CHENNAI|KOLKATA)\b/i.test(
        cleaned
      ) &&
      cleaned.replace(/[^A-Z]/gi, "").length >= 6
    ) {
      portHeaderAddress = `PORT : ${cleaned}`;
      break;
    }
  }
  const portPlaceMatch = portHeaderAddress?.match(/(?:ICD|PORT)\s+([A-Z][A-Z]{2,24})/i);
  const portPlace = portPlaceMatch?.[1]?.trim();

  const impBlockM = text.match(/1\.IMPORTER NAME & ADDRESS([\s\S]{0,260}?)(?:\n\s*2\.|\n\s*3\.SUPPLIER|$)/i);
  const impLines = (impBlockM?.[1] || "")
    .split(/\r?\n/)
    .map((l) => l.replace(/[|_]+/g, " ").replace(/\s+/g, " ").trim())
    .filter(
      (l) =>
        l.length > 2 &&
        !/^(?:1\.IMPORTER|DECLARANT|CHA|IMPORTER\s*NAME|CONSIGNEE|IEC\s*NO)\b/i.test(l)
    );
  const impFallbackM = text.match(/1\.IMPORTER NAME & ADDRESS[\s\S]{0,120}?\n\s*(?:DECLARANT\s*\n\s*)?([A-Z][A-Z0-9\s.&()\-]{3,60})/);
  const importerName = (impLines[0] || impFallbackM?.[1] || "")
    .replace(/^DECLARANT\b[\s:.\-]*/i, "")
    .replace(/\s+/g, " ")
    .trim();
  const importerAddress = impLines.slice(1, 5).join(", ").replace(/\s+/g, " ").trim();

  let supplierName = "";
  const supMatch = text.match(/3\.SUPPLIER NAME & ADDRESS[\s\S]{0,100}?\n\s*([A-Z][A-Z0-9\s.,&()\-']{3,65})/);
  if (supMatch) supplierName = supMatch[1].trim().replace(/,\s*$/, "");

  const part2Items = parseBoePart2Items(text);
  const part3Items = parseBoePart3Duties(text);

  // Merge Part-II prices/quantities into Part-III duties
  const mergedItems: ParsedBoeItemDuty[] =
    part3Items.length > 0
      ? part3Items.map((p3) => {
          const p2 = part2Items.find((x) => x.sno === p3.itemSno && x.cth === p3.hsnCode) ||
            part2Items.find((x) => x.sno === p3.itemSno);
          return {
            ...p3,
            description: p2?.description || p3.description,
            unitPriceForex: p2?.unitPriceForex || 0,
            amountForex: p2?.amountForex || 0,
            cQty: p3.cQty || p2?.qty || 0,
            cUqc: p3.cUqc || p2?.uqc || "PCS",
          };
        })
      : part2Items.map((p2) => ({
          itemSno: p2.sno,
          hsnCode: p2.cth,
          description: p2.description,
          cQty: p2.qty,
          cUqc: p2.uqc,
          sQty: 0,
          sUqc: "KGS",
          unitPriceForex: p2.unitPriceForex,
          amountForex: p2.amountForex,
          assessableValueInr: exchangeRate > 0 ? Number((p2.amountForex * exchangeRate).toFixed(2)) : 0,
          totalDutyInr: 0,
          bcdRate: 10,
          bcdAmount: 0,
          swsAmount: 0,
          igstRate: 18,
          igstAmount: 0,
          caidcRate: 0,
          caidcAmount: 0,
          otherCustomDutyAmount: 0,
        }));

  // Compute residual other duty (e.g. CAIDC / ADD / SG / Health Cess when present in BOE Part-I / Part-III)
  const caidcFromPart3 = Number(
    mergedItems.reduce((s, x) => s + x.caidcAmount + x.otherCustomDutyAmount, 0).toFixed(2)
  );
  const declaredSum = bcdInr + swsInr + igstInr;
  const residualDuty = totalDutyInr > declaredSum + 1 ? Number((totalDutyInr - declaredSum).toFixed(2)) : 0;
  const caidcOrOtherDutyInr = caidcFromPart3 > 0 ? caidcFromPart3 : residualDuty;

  const pkgM = text.match(/PKG\s*\|?\s*(\d{1,5})\s*\|?\s*G\.?WT\s*\(KGS\)\s*\|?\s*([\d,.]+)/i);
  const challanM = text.match(/CHALLAN\s*NO[\s\S]{0,80}?\b(20\d{8})\b/i) || text.match(/\b(20\d{8})\b/);
  const blM = text.match(/HAWB\s*NO[\s\S]{0,120}?\b([A-Z]{2,4}\d{6,10})\b/i);
  const invM =
    text.match(/INVOICE\s*DETAILS\s*-\s*SUMMARY#[\s\S]{0,120}?\b([A-Z0-9\/\-]{5,20})\s+[\d,.]+\s+(USD|EUR|GBP|CNY|AED)/i) ||
    text.match(/\b(USI[\dA-Z]{4,14})\b/i);

  const invSumAmt = Number(mergedItems.reduce((s, x) => s + x.amountForex, 0).toFixed(2));

  return {
    portCode,
    boeNo,
    boeDate,
    importerName,
    importerGstin: gstin,
    supplierName,
    supplierAddress: "",
    countryOfOrigin: /CHINA/i.test(text) ? "CHINA" : "",
    invoiceNo: invM?.[1]?.toUpperCase() || "",
    invoiceDate: "",
    invoiceCurrency,
    invoiceAmountForex: invSumAmt || numVal(text.match(/1\.INV VALUE[\s\S]{0,80}?\b([\d,.]+)\b/i)?.[1]),
    exchangeRate,
    totalAssessableValueInr,
    bcdInr,
    swsInr,
    caidcOrOtherDutyInr,
    igstInr,
    fineInr,
    interestInr,
    penaltyInr,
    totalDutyInr,
    challanNo: challanM?.[1] || "",
    blNo: blM?.[1]?.toUpperCase() || "",
    containerNo: text.match(/\b([A-Z]{4}\d{7})\b/)?.[1]?.toUpperCase() || "",
    pkgCount: numVal(pkgM?.[1]),
    grossWeightKg: numVal(pkgM?.[2]),
    portHeaderAddress,
    portPlace,
    importerAddress,
    itemHsnMatches: mergedItems,
  };
}

const GENERIC_DESC_STOPWORDS = new Set([
  "part",
  "parts",
  "plastic",
  "metal",
  "steel",
  "iron",
  "new",
  "item",
  "items",
  "for",
  "with",
  "and",
  "the",
  "of",
  "set",
  "pcs",
  "kgs",
  "assorted",
]);

function matchBestHsnForItem(
  itemName: string,
  sno: number,
  hsnList: ParsedBoeItemDuty[]
): ParsedBoeItemDuty | null {
  const bySno = hsnList.find((h) => h.itemSno === sno);
  const norm = itemName.toLowerCase().replace(/[^a-z0-9 ]/g, " ").trim();
  const words = norm
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !GENERIC_DESC_STOPWORDS.has(w));
  if (bySno) {
    const hn = bySno.description.toLowerCase();
    if (words.length === 0 || words.some((w) => hn.includes(w))) return bySno;
  }
  let best: ParsedBoeItemDuty | null = null;
  let bestScore = 0;
  for (const h of hsnList) {
    const hn = h.description.toLowerCase();
    if (hn === norm || hn.includes(norm) || norm.includes(hn)) return h;
    const hits = words.filter((w) => hn.includes(w)).length;
    if (hits > bestScore) {
      bestScore = hits;
      best = h;
    }
  }
  // Only match across different S.No rows when a strong multi-word or high-ratio match exists (never over a single generic material word)
  if (best && (bestScore >= 2 || (words.length === 1 && bestScore === 1 && Math.abs(best.itemSno - sno) <= 2))) {
    return best;
  }
  return bySno || null;
}

export function buildContainerBundleDraft(params: {
  invoice?: ParsedInvoicePdfData | null;
  packing?: ParsedPackingListPdfData | null;
  boe?: ParsedBoePdfData | null;
  spreadsheetDraft?: NormalizedVoucherDraft | null;
  ewayDraft?: NormalizedVoucherDraft | null;
}): ContainerBundleDraft {
  const { invoice, packing, boe, spreadsheetDraft, ewayDraft } = params;
  const baseSheet = spreadsheetDraft || ewayDraft || null;

  const exRate = boe?.exchangeRate || baseSheet?.exchangeRate || 85.5;
  const currencyCode = invoice?.currencyCode || boe?.invoiceCurrency || baseSheet?.currencyCode || "USD";
  const partyName =
    invoice?.exporterName || boe?.supplierName || baseSheet?.partyName || "Overseas Supplier";
  const invoiceNo = invoice?.invoiceNo || boe?.invoiceNo || baseSheet?.invoiceNo || "";
  const boeNo = boe?.boeNo || baseSheet?.boeOrShippingBillNo || ewayDraft?.boeOrShippingBillNo || "";
  const boeDate = boe?.boeDate || baseSheet?.boeOrShippingBillDate || "";
  const portCode = boe?.portCode || baseSheet?.portCode || ewayDraft?.portCode || "INCML6";
  const postingDate =
    boeDate ||
    invoice?.invoiceDate ||
    baseSheet?.postingDate ||
    new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);

  const lines: NormalizedSheetLine[] = [];
  const rawBoeDescriptions: string[] = [];
  const totalInvForexRef =
    invoice?.totalAmountForex ||
    boe?.invoiceAmountForex ||
    baseSheet?.totalForex ||
    0;

  if (invoice && invoice.items.length > 0) {
    for (let idx = 0; idx < invoice.items.length; idx++) {
      const it = invoice.items[idx];
      const normDesc = it.description.toLowerCase().replace(/[^a-z0-9]/g, "");
      const plMatch =
        packing?.items.find((p) => {
          const pNorm = p.description.toLowerCase().replace(/[^a-z0-9]/g, "");
          return pNorm === normDesc || (p.sno === it.sno && (pNorm.includes(normDesc.slice(0, 6)) || normDesc.includes(pNorm.slice(0, 6))));
        }) ||
        packing?.items.find((p) => p.description.toLowerCase().includes(it.description.toLowerCase().slice(0, 10))) ||
        packing?.items.find((p) => p.sno === it.sno);

      const hsnMatch = boe ? matchBestHsnForItem(it.description, it.sno, boe.itemHsnMatches) : null;
      const netWtKg = it.netWtKg || plMatch?.netWtKg || hsnMatch?.sQty || 0;
      const totalPcsFromPl = plMatch?.totalQty || 0;

      // Tally XML Dual-Unit Rule:
      // - If billed in PCS/DOZ -> Alt Unit is KGS (Net Wt), OR if DOZ and PL has PCS -> PCS/KGS
      // - If billed in KGS -> Alt Unit is PCS from Packing List TOTAL QTY IN PCS!
      let altQty: number | undefined;
      let altUnit: string | undefined;
      if (it.unit !== "KGS" && netWtKg > 0) {
        altQty = netWtKg;
        altUnit = "KGS";
      } else if (it.unit === "KGS" && totalPcsFromPl > 0) {
        altQty = totalPcsFromPl;
        altUnit = "PCS";
      }

      const basicInr = Number((it.amountForex * exRate).toFixed(2));
      const share = totalInvForexRef > 0 ? it.amountForex / totalInvForexRef : 0;
      const hsnAvMatchesLine =
        Boolean(hsnMatch) &&
        (hsnMatch!.assessableValueInr || 0) > 0 &&
        (hsnMatch!.itemSno === it.sno || Math.abs((hsnMatch!.amountForex || 0) - it.amountForex) <= Math.max(5, it.amountForex * 0.25));
      const allocAv = hsnAvMatchesLine
        ? hsnMatch!.assessableValueInr
        : boe?.totalAssessableValueInr
          ? Number((boe.totalAssessableValueInr * share).toFixed(2))
          : basicInr;
      const hasExplicitBoe =
        Boolean(hsnMatch) &&
        ((hsnMatch!.bcdAmount || 0) > 0 ||
          (hsnMatch!.swsAmount || 0) > 0 ||
          (hsnMatch!.caidcAmount || 0) > 0 ||
          (hsnMatch!.otherCustomDutyAmount || 0) > 0 ||
          (hsnMatch!.igstAmount || 0) > 0 ||
          (hsnMatch!.totalDutyInr || 0) > 0);
      const itemDuty = hasExplicitBoe
        ? Number(
            (
              (hsnMatch!.bcdAmount || 0) +
              (hsnMatch!.swsAmount || 0) +
              (hsnMatch!.caidcAmount || 0) +
              (hsnMatch!.otherCustomDutyAmount || 0)
            ).toFixed(2)
          )
        : boe
          ? Number(((boe.bcdInr + boe.swsInr + boe.caidcOrOtherDutyInr) * share).toFixed(2))
          : Number((allocAv * 0.11).toFixed(2));
      const igstRate = hsnMatch?.igstRate ?? 18;
      const explicitZeroIgst =
        Boolean(hsnMatch) &&
        typeof hsnMatch!.igstRate === "number" &&
        Number.isFinite(hsnMatch!.igstRate) &&
        hsnMatch!.igstRate === 0 &&
        (hsnMatch!.igstAmount || 0) === 0;
      const allocIgst = explicitZeroIgst
        ? 0
        : hsnMatch?.igstAmount ||
          (boe?.igstInr
            ? Number((boe.igstInr * share).toFixed(2))
            : Number((((allocAv + itemDuty) * igstRate) / 100).toFixed(2)));

      lines.push({
        itemName: it.description,
        hsnCode: hsnMatch?.hsnCode || "",
        qty: it.qty,
        unit: it.unit || "PCS",
        altQty: altQty || 0,
        altUnit: altUnit || "",
        rateForex: it.rateForex,
        rateInr: Number((it.rateForex * exRate).toFixed(4)),
        rateUnitCode: it.unit || "PCS",
        amountForex: it.amountForex,
        basicAmountInr: basicInr,
        assessableValueInr: allocAv,
        bcdAmountInr: hsnMatch?.bcdAmount || 0,
        swsAmountInr: hsnMatch?.swsAmount || 0,
        caidcAmountInr: hsnMatch?.caidcAmount || 0,
        otherCustomDutyInr: hsnMatch?.otherCustomDutyAmount || 0,
        hasExplicitBoeDuties: hasExplicitBoe,
        customDutyPct: hsnMatch?.bcdRate ?? 10,
        gstRate: igstRate,
        gstAmountInr: allocIgst,
        godownName: "Main Location",
      });
      rawBoeDescriptions.push((hsnMatch?.description || it.description || "").trim());
    }
  } else if (boe && boe.itemHsnMatches.length > 0 && !baseSheet) {
    for (const h of boe.itemHsnMatches) {
      const qty = h.cQty || 1;
      const rateFx = h.unitPriceForex || (qty > 0 && h.amountForex > 0 ? Number((h.amountForex / qty).toFixed(4)) : 0);
      const amtFx = h.amountForex || Number((rateFx * qty).toFixed(2));
      // Keep Transaction Value (Forex * ExRate) strictly separate from Customs Assessable Value
      const basicInr =
        amtFx > 0 && exRate > 0 ? Number((amtFx * exRate).toFixed(2)) : h.assessableValueInr;
      const avInr = h.assessableValueInr || basicInr;
      const explicitZeroBcd = typeof h.bcdRate === "number" && Number.isFinite(h.bcdRate) && h.bcdRate === 0 && h.bcdAmount === 0;
      const resolvedBcdRate = explicitZeroBcd ? 0 : h.bcdRate || 10;
      const explicitZeroIgst = typeof h.igstRate === "number" && Number.isFinite(h.igstRate) && h.igstRate === 0 && h.igstAmount === 0;
      const resolvedIgstRate = explicitZeroIgst ? 0 : h.igstRate || 18;
      lines.push({
        itemName: h.description,
        hsnCode: h.hsnCode,
        qty,
        unit: h.cUqc || "PCS",
        altQty: h.sQty > 0 && h.cUqc !== h.sUqc ? h.sQty : 0,
        altUnit: h.sQty > 0 && h.cUqc !== h.sUqc ? h.sUqc : "",
        rateForex: rateFx,
        rateInr: Number((rateFx * exRate).toFixed(4)),
        rateUnitCode: h.cUqc || "PCS",
        amountForex: amtFx,
        basicAmountInr: basicInr,
        assessableValueInr: avInr,
        bcdAmountInr: h.bcdAmount,
        swsAmountInr: h.swsAmount,
        caidcAmountInr: h.caidcAmount || 0,
        otherCustomDutyInr: h.otherCustomDutyAmount || 0,
        hasExplicitBoeDuties: true,
        customDutyPct: resolvedBcdRate,
        gstRate: resolvedIgstRate,
        gstAmountInr: explicitZeroIgst
          ? 0
          : h.igstAmount ||
            Number(
              (
                ((avInr + h.bcdAmount + h.swsAmount + (h.caidcAmount || 0) + (h.otherCustomDutyAmount || 0)) *
                  resolvedIgstRate) /
                100
              ).toFixed(2)
            ),
        godownName: "Main Location",
      });
      rawBoeDescriptions.push((h.description || "").trim());
    }
  } else if (baseSheet && baseSheet.lines.length > 0) {
    for (let idx = 0; idx < baseSheet.lines.length; idx++) {
      const sl = baseSheet.lines[idx];
      const hsnMatch = boe ? matchBestHsnForItem(sl.itemName, idx + 1, boe.itemHsnMatches) : null;
      lines.push({
        ...sl,
        hsnCode: sl.hsnCode || hsnMatch?.hsnCode || "",
        gstRate: hsnMatch && typeof hsnMatch.igstRate === "number" && Number.isFinite(hsnMatch.igstRate) ? hsnMatch.igstRate : sl.gstRate,
      });
      rawBoeDescriptions.push((hsnMatch?.description || sl.itemName || "").trim());
    }
  }

  // Group IGST breakdown by slab rate for exact XML slab posting (`INPUT IGST 18%`, `INPUT IGST 5%`, `INPUT IGST 40%`, etc.)
  const igstSlabMap = new Map<number, number>();
  for (const l of lines) {
    const rate = typeof l.gstRate === "number" && Number.isFinite(l.gstRate) ? l.gstRate : 18;
    if (l.gstAmountInr > 0) {
      igstSlabMap.set(rate, Number(((igstSlabMap.get(rate) || 0) + l.gstAmountInr).toFixed(2)));
    }
  }
  const igstBreakdownByRate = Array.from(igstSlabMap.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([gstRate, igstAmount]) => ({ gstRate, igstAmount }));
  // Reconcile minor per-line rounding drift (<= ₹1.00) onto the largest IGST slab so slabs match BOE Part-I challan exactly
  if (boe?.igstInr && boe.igstInr > 0 && igstBreakdownByRate.length > 0) {
    const slabSum = Number(igstBreakdownByRate.reduce((s, x) => s + x.igstAmount, 0).toFixed(2));
    const diff = Number((boe.igstInr - slabSum).toFixed(2));
    if (Math.abs(diff) > 0 && Math.abs(diff) <= 1.0) {
      let maxIdx = 0;
      for (let k = 1; k < igstBreakdownByRate.length; k++) {
        if (igstBreakdownByRate[k].igstAmount > igstBreakdownByRate[maxIdx].igstAmount) maxIdx = k;
      }
      igstBreakdownByRate[maxIdx] = {
        ...igstBreakdownByRate[maxIdx],
        igstAmount: Number((igstBreakdownByRate[maxIdx].igstAmount + diff).toFixed(2)),
      };
    }
  }

  const totalForex =
    invoice?.totalAmountForex ||
    Number(lines.reduce((s, l) => s + l.amountForex, 0).toFixed(2));
  const totalBasicInr =
    Number(lines.reduce((s, l) => s + l.basicAmountInr, 0).toFixed(2)) ||
    Number((totalForex * exRate).toFixed(2));
  const totalAssessableInr =
    boe?.totalAssessableValueInr ||
    baseSheet?.totalAssessableInr ||
    totalBasicInr;

  const bcdInr = boe?.bcdInr || 0;
  const swsInr = boe?.swsInr || 0;
  const caidcOrOtherDutyInr = boe?.caidcOrOtherDutyInr || 0;
  const fineInr = (boe?.fineInr || 0) + (boe?.penaltyInr || 0) + (boe?.interestInr || 0);
  const totalDutyInr =
    boe && (bcdInr > 0 || swsInr > 0 || caidcOrOtherDutyInr > 0)
      ? Number((bcdInr + swsInr + caidcOrOtherDutyInr).toFixed(2))
      : baseSheet?.totalCustomDutyInr ||
        Number(
          lines
            .reduce(
              (s, l) =>
                s + l.bcdAmountInr + l.swsAmountInr + (l.caidcAmountInr || 0) + (l.otherCustomDutyInr || 0),
              0
            )
            .toFixed(2)
        );
  const totalIgstInr =
    boe?.igstInr ||
    baseSheet?.totalIgstInr ||
    Number(lines.reduce((s, l) => s + l.gstAmountInr, 0).toFixed(2));

  const PORT_DEFAULT_PINS: Record<string, string> = {
    INCML6: "301704",
    INNSA1: "400707",
    INMUN1: "370421",
    INTKD6: "110020",
    INDEL4: "110037",
    INDAD6: "201306",
    INGGN6: "122505",
    INPAV1: "365560",
    INBOM1: "400001",
    INMAA1: "600001",
    INCCU1: "700001",
  };
  const consigneePin = normalizePincode(
    extractPincodeFromText(invoice?.consigneeAddress || boe?.importerAddress || "") || ewayDraft?.toPincode || ""
  );
  const resolvedFromPin = normalizePincode(
    ewayDraft?.fromPincode || baseSheet?.fromPincode || PORT_DEFAULT_PINS[portCode.toUpperCase()] || ""
  );

  return {
    entryMode: "IMPORT_PURCHASE",
    voucherType: "PURCHASE",
    sourceFormat: "BOOK1_IMPORT_WORKBOOK",
    postingDate,
    invoiceNo,
    boeOrShippingBillNo: boeNo,
    boeOrShippingBillDate: boeDate,
    portCode,
    partyName,
    partyGstinOrLut: boe?.importerGstin || invoice?.consigneeGstin || "",
    currencyCode,
    exchangeRate: exRate,
    cbicRate: exRate,
    totalForex,
    totalBasicInr,
    totalAssessableInr,
    freightInr: baseSheet?.freightInr || 0,
    insuranceInr: baseSheet?.insuranceInr || 0,
    totalCustomDutyInr: totalDutyInr,
    totalIgstInr,
    fromPincode: resolvedFromPin,
    toPincode: consigneePin,
    distanceKm: ewayDraft?.distanceKm || baseSheet?.distanceKm || 0,
    exporterAddress: invoice?.exporterAddress || boe?.supplierAddress || "",
    countryOfOrigin: invoice?.countryOfOrigin || boe?.countryOfOrigin || "CHINA",
    consigneeName: invoice?.consigneeName || boe?.importerName || "",
    consigneeGstin: invoice?.consigneeGstin || boe?.importerGstin || "",
    consigneeAddress: invoice?.consigneeAddress || boe?.importerAddress || "",
    containerNo: invoice?.containerNo || boe?.containerNo || "",
    blNo: invoice?.blNo || boe?.blNo || "",
    portOfDischarge: invoice?.portOfDischarge || "",
    finalDestination: invoice?.finalDestination || "",
    portHeaderAddress: boe?.portHeaderAddress,
    portPlace: boe?.portPlace,
    rawBoeDescriptions,
    cartons: invoice?.cartons || packing?.cartons || boe?.pkgCount || 0,
    grossWeightKg: invoice?.grossWeightKg || packing?.grossWeightKg || boe?.grossWeightKg || 0,
    challanNo: boe?.challanNo || "",
    bcdInr,
    swsInr,
    caidcOrOtherDutyInr,
    fineInr,
    igstBreakdownByRate,
    warnings: [],
    lines,
  };
}
