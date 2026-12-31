/**
 * Multi-Format BOE Import Purchase & Export Sales Sheet / CSV / E-Way JSON Importer.
 * Supports commercial Excel/CSV shipment workbooks, EWAY_BILL.json,
 * packing/clearance registers, and standard Import/Export CSV templates.
 */

import { canonicalizeUnderscoreItemName } from "./unit-conversion";

export type SheetEntryMode = "IMPORT_PURCHASE" | "EXPORT_WPAY" | "EXPORT_WOPAY";

export interface NormalizedSheetLine {
  itemName: string;
  hsnCode: string;
  qty: number;
  unit: string;
  altQty: number;
  altUnit: string;
  rateForex: number;
  rateInr: number;
  amountForex: number;
  basicAmountInr: number;
  assessableValueInr: number;
  bcdAmountInr: number;
  swsAmountInr: number;
  caidcAmountInr?: number;
  otherCustomDutyInr?: number;
  hasExplicitBoeDuties?: boolean;
  customDutyPct: number;
  gstRate: number;
  gstAmountInr: number;
  godownName: string;
  rateUnitCode: string;
}

export interface NormalizedVoucherDraft {
  sourceFormat:
    | "STANDARD_BOE_EXPORT_SHEET"
    | "BOOK1_IMPORT_WORKBOOK"
    | "PDF_CONTAINER_BUNDLE"
    | "EWAY_BILL_JSON"
    | "WAREHOUSE_CLEARANCE_SHEET";
  entryMode: SheetEntryMode;
  voucherType: "PURCHASE" | "SALES";
  postingDate: string;
  invoiceNo: string;
  boeOrShippingBillNo: string;
  boeOrShippingBillDate: string;
  portCode: string;
  partyName: string;
  partyGstinOrLut: string;
  currencyCode: string;
  exchangeRate: number;
  cbicRate: number;
  freightInr: number;
  insuranceInr: number;
  fromPincode?: string;
  toPincode?: string;
  distanceKm?: number;
  transporterId?: string;
  transporterName?: string;
  transMode?: string;
  vehicleNo?: string;
  ewayBillNo?: string;
  ewayDate?: string;
  ewayValidUntil?: string;
  totalForex: number;
  totalBasicInr: number;
  totalAssessableInr: number;
  totalCustomDutyInr: number;
  totalIgstInr: number;
  lines: NormalizedSheetLine[];
  warnings: string[];
}

export function normalizeSheetUnit(raw: string): string {
  const s = (raw || "PCS").trim().toUpperCase();
  if (!s) return "PCS";
  if (s === "PC" || s === "PIECE" || s === "PIECES") return "PCS";
  if (s === "KG" || s === "KILOGRAM" || s === "KILOGRAMS") return "KGS";
  if (s === "NO" || s === "NOS." || s === "NUMBER") return "NOS";
  if (s === "DOZEN" || s === "DZN") return "DOZ";
  if (s === "CTN" || s === "CARTON" || s === "CARTONS" || s === "CRTN") return "CTN";
  if (s === "BOXES" || s === "BXS") return "BOX";
  return s.replace(/[^A-Z0-9]/g, "").slice(0, 8) || "PCS";
}

function todayIstIso(): string {
  return new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
}

function isValidUtcDate(y: number, m: number, d: number): boolean {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

/** Convert Excel serial date (e.g. 46019), DD/MM/YYYY, DD-MM-YYYY, or YYYY-MM-DD into YYYY-MM-DD. */
export function normalizeSheetDate(raw: unknown): string {
  const s = String(raw ?? "").trim();
  if (!s) return todayIstIso();
  const isoM = s.match(/^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/);
  if (isoM) {
    return isValidUtcDate(Number(isoM[1]), Number(isoM[2]), Number(isoM[3])) ? s : todayIstIso();
  }
  const dmy = s.match(/^(\d{1,2})[./-](\d{1,2})[./-](\d{2,4})$/);
  if (dmy) {
    let dNum = Number(dmy[1]);
    let mNum = Number(dmy[2]);
    if (mNum > 12 && dNum >= 1 && dNum <= 12) {
      // Swap obvious MM/DD/YYYY export dates safely
      const tmp = dNum;
      dNum = mNum;
      mNum = tmp;
    }
    const yr = Number(dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3]);
    if (isValidUtcDate(yr, mNum, dNum)) {
      const dd = String(dNum).padStart(2, "0");
      const mm = String(mNum).padStart(2, "0");
      return `${yr}-${mm}-${dd}`;
    }
  }
  const numVal = Number(s);
  if (Number.isFinite(numVal) && numVal > 30000 && numVal < 70000) {
    // Excel epoch 1899-12-30
    const ms = Date.UTC(1899, 11, 30) + Math.round(numVal) * 86400000;
    return new Date(ms).toISOString().slice(0, 10);
  }
  return todayIstIso();
}

function safeNum(val: unknown): number {
  const s = String(val ?? "").trim();
  if (!s || s.startsWith("#")) return 0;
  const cleaned = s.replace(/[₹$€£,\s]/g, "");
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : 0;
}

/** Parse dual quantity text like "100pcs=1258kgs" or "100000pcs=330kgs". */
function parseCompoundQty(raw: string, fallbackUnit: string): { qty: number; unit: string; altQty: number; altUnit: string } {
  const txt = (raw || "").trim();
  const dual = txt.match(/(\d+(?:\.\d+)?)\s*([a-zA-Z]+)\s*=\s*(\d+(?:\.\d+)?)\s*([a-zA-Z]+)/);
  if (dual) {
    return {
      qty: Number(dual[1]) || 0,
      unit: normalizeSheetUnit(dual[2]),
      altQty: Number(dual[3]) || 0,
      altUnit: normalizeSheetUnit(dual[4]),
    };
  }
  const single = txt.match(/(\d+(?:\.\d+)?)\s*([a-zA-Z]*)/);
  return {
    qty: single ? Number(single[1]) || 0 : 0,
    unit: normalizeSheetUnit(single?.[2] || fallbackUnit),
    altQty: 0,
    altUnit: "",
  };
}

/** Parse combined Book1 forex+INR strings like "10.00$= ₹912.5/pcs" or "1000$@₹91.25/$=91250". */
function parseBook1RateExpr(raw: string): { forexVal: number; exchangeRate: number; inrVal: number } {
  const txt = (raw || "").trim();
  const atMatch = txt.match(/(\d+(?:\.\d+)?)\s*[$€£¥]?\s*@\s*₹?\s*(\d+(?:\.\d+)?)\s*(?:\/\s*[$€£¥])?\s*=\s*₹?\s*(\d+(?:\.\d+)?)/i);
  if (atMatch) {
    return {
      forexVal: Number(atMatch[1]) || 0,
      exchangeRate: Number(atMatch[2]) || 0,
      inrVal: Number(atMatch[3]) || 0,
    };
  }
  const eqMatch = txt.match(/(\d+(?:\.\d+)?)\s*[$€£¥]\s*=\s*₹?\s*(\d+(?:\.\d+)?)/i);
  if (eqMatch) {
    return {
      forexVal: Number(eqMatch[1]) || 0,
      exchangeRate: 0,
      inrVal: Number(eqMatch[2]) || 0,
    };
  }
  const plain = safeNum(txt);
  return { forexVal: plain, exchangeRate: 0, inrVal: 0 };
}

/** Parse CSV or TSV (Excel copy-paste) safely handling quoted commas/newlines. */
export function parseDelimitedRows(text: string): string[][] {
  const clean = text.replace(/\r\n/g, "\n").replace(/\r/g, "\n").trim();
  if (!clean) return [];
  const firstLine = clean.split("\n")[0] ?? "";
  const tabCount = (firstLine.match(/\t/g) || []).length;
  const commaCount = (firstLine.match(/,/g) || []).length;
  const sep = tabCount > commaCount ? "\t" : ",";

  if (sep === "\t") {
    return clean
      .split("\n")
      .map((line) => line.split("\t").map((c) => c.trim().replace(/^"|"$/g, "")))
      .filter((r) => r.some((c) => c !== ""));
  }

  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field.trim());
      field = "";
    } else if (ch === "\n") {
      row.push(field.trim());
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some((c) => c !== "")) rows.push(row);
  return rows;
}

function finalizeDraftTotals(draft: NormalizedVoucherDraft): NormalizedVoucherDraft {
  draft.totalForex = Number(draft.lines.reduce((s, l) => s + l.amountForex, 0).toFixed(4));
  draft.totalBasicInr = Number(draft.lines.reduce((s, l) => s + l.basicAmountInr, 0).toFixed(2));
  draft.totalAssessableInr = Number(draft.lines.reduce((s, l) => s + l.assessableValueInr, 0).toFixed(2));
  draft.totalCustomDutyInr = Number(
    draft.lines
      .reduce(
        (s, l) =>
          s + l.bcdAmountInr + l.swsAmountInr + (l.caidcAmountInr || 0) + (l.otherCustomDutyInr || 0),
        0
      )
      .toFixed(2)
  );
  draft.totalIgstInr = Number(draft.lines.reduce((s, l) => s + l.gstAmountInr, 0).toFixed(2));
  return draft;
}

/** Sanitize raw unescaped ASCII control characters inside JSON string literals (seen in 10/322 real EWAY_BILL.json exports). */
function sanitizeJsonControlChars(raw: string): string {
  const s = (raw || "").replace(/^\uFEFF/, "");
  let out = "";
  let inStr = false;
  let esc = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const code = s.charCodeAt(i);
    if (inStr) {
      if (esc) {
        out += ch;
        esc = false;
      } else if (ch === "\\") {
        out += ch;
        esc = true;
      } else if (ch === '"') {
        out += ch;
        inStr = false;
      } else if (code < 0x20) {
        out += " ";
      } else {
        out += ch;
      }
    } else {
      if (ch === '"') inStr = true;
      out += ch;
    }
  }
  return out;
}

/** Parse NIC E-Way Bill JSON (`EWAY_BILL.json`) directly into Import Purchase / Outward draft(s). */
export function parseEwayBillJsonText(rawText: string): NormalizedVoucherDraft[] {
  const parsed = JSON.parse(sanitizeJsonControlChars(rawText)) as {
    billLists?: Array<{
      userGstin?: string;
      supplyType?: string;
      subSupplyType?: number;
      docType?: string;
      docNo?: string;
      docDate?: string;
      fromTrdName?: string;
      fromAddr1?: string;
      fromPlace?: string;
      fromPincode?: number | string;
      toTrdName?: string;
      toPincode?: number | string;
      totalValue?: number;
      igstValue?: number;
      OthValue?: number;
      totInvValue?: number;
      transDistance?: number | string;
      transMode?: string | number;
      transporterId?: string;
      transporterName?: string;
      vehicleNo?: string;
      ewbNo?: string | number;
      ewayBillNo?: string | number;
      ewbDate?: string;
      ewayDate?: string;
      validUpto?: string;
      ewayValidUntil?: string;
      itemList?: Array<{
        productName?: string;
        productDesc?: string;
        hsnCode?: string | number;
        quantity?: number;
        qtyUnit?: string;
        taxableAmount?: number;
        igstRate?: number;
        cgstRate?: number;
        sgstRate?: number;
      }>;
    }>;
  };
  const list = Array.isArray(parsed?.billLists) ? parsed.billLists : [];
  return list.map((b) => {
    const isInwardImport = b.supplyType === "I" || b.docType === "BOE" || Number(b.subSupplyType) === 2;
    const isExportOutward = b.supplyType === "O" && Number(b.subSupplyType) === 3;
    const portHint =
      (b.fromAddr1 || "").match(/ICD\s+([A-Z0-9]+)/i)?.[0]?.toUpperCase() ||
      (b.fromPlace || "").toUpperCase().slice(0, 12) ||
      "";
    const lines: NormalizedSheetLine[] = (b.itemList ?? []).map((it) => {
      const qty = Math.max(0.0001, Number(it.quantity || 1));
      const taxable = Number(it.taxableAmount || 0);
      const rawGst =
        it.igstRate !== undefined && it.igstRate !== null
          ? Number(it.igstRate)
          : it.cgstRate !== undefined || it.sgstRate !== undefined
            ? Number(it.cgstRate ?? 0) + Number(it.sgstRate ?? 0)
            : Number.NaN;
      const gstRate = Number.isFinite(rawGst) && rawGst >= 0 ? rawGst : 18;
      const unit = normalizeSheetUnit(String(it.qtyUnit || "PCS"));
      const rateInr = Number((taxable / qty).toFixed(4));
      return {
        itemName: canonicalizeUnderscoreItemName(it.productName || it.productDesc || "Imported Item") || "Imported Item",
        hsnCode: String(it.hsnCode || ""),
        qty,
        unit,
        altQty: 0,
        altUnit: "",
        rateForex: rateInr,
        rateInr,
        amountForex: taxable,
        basicAmountInr: taxable,
        assessableValueInr: taxable,
        bcdAmountInr: 0,
        swsAmountInr: 0,
        customDutyPct: 0,
        gstRate,
        gstAmountInr: Number(((taxable * gstRate) / 100).toFixed(2)),
        godownName: "Main Location",
        rateUnitCode: unit,
      };
    });
    const draft: NormalizedVoucherDraft = {
      sourceFormat: "EWAY_BILL_JSON",
      entryMode: isExportOutward ? "EXPORT_WPAY" : "IMPORT_PURCHASE",
      voucherType: isExportOutward ? "SALES" : "PURCHASE",
      postingDate: normalizeSheetDate(b.docDate),
      invoiceNo: String(b.docNo || ""),
      boeOrShippingBillNo: isInwardImport ? String(b.docNo || "") : "",
      boeOrShippingBillDate: normalizeSheetDate(b.docDate),
      portCode: portHint,
      partyName: (isInwardImport ? b.fromTrdName : b.toTrdName) || "Overseas Supplier",
      partyGstinOrLut: "URP",
      currencyCode: "INR",
      exchangeRate: 1,
      cbicRate: 1,
      freightInr: 0,
      insuranceInr: 0,
      fromPincode: b.fromPincode ? String(b.fromPincode) : undefined,
      toPincode: b.toPincode ? String(b.toPincode) : undefined,
      distanceKm: b.transDistance ? Number(b.transDistance) : undefined,
      transporterId: b.transporterId || undefined,
      transporterName: b.transporterName || undefined,
      transMode:
        b.transMode === "1" || b.transMode === 1
          ? "Road"
          : b.transMode === "2" || b.transMode === 2
            ? "Rail"
            : b.transMode === "3" || b.transMode === 3
              ? "Air"
              : b.transMode === "4" || b.transMode === 4
                ? "Ship"
                : b.transMode
                  ? String(b.transMode)
                  : undefined,
      vehicleNo: b.vehicleNo || undefined,
      ewayBillNo: b.ewbNo || b.ewayBillNo ? String(b.ewbNo || b.ewayBillNo).replace(/\D/g, "").slice(0, 12) : undefined,
      ewayDate: b.ewbDate || b.ewayDate ? normalizeSheetDate(b.ewbDate || b.ewayDate) : undefined,
      ewayValidUntil: b.validUpto || b.ewayValidUntil ? String(b.validUpto || b.ewayValidUntil).trim() : undefined,
      totalForex: 0,
      totalBasicInr: 0,
      totalAssessableInr: 0,
      totalCustomDutyInr: 0,
      totalIgstInr: 0,
      lines,
      warnings: isInwardImport
        ? ["Loaded from NIC EWAY_BILL.json (INR Assessable Values). Switch Currency to USD & enter Forex ExRate if commercial invoice USD breakdown is needed."]
        : [],
    };
    const finalized = finalizeDraftTotals(draft);
    if (typeof b.igstValue === "number" && Number.isFinite(b.igstValue) && b.igstValue > 0) {
      finalized.totalIgstInr = Number(b.igstValue.toFixed(2));
    }
    return finalized;
  });
}

function normColName(h: string): string {
  return (h || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/** Auto-detect and parse any 2D tabular grid (Standard Template, Commercial Workbook, Clearance Sheet) into clean drafts. */
export function parseTabularSheetRows(rows: string[][]): NormalizedVoucherDraft[] {
  if (rows.length < 2) return [];
  // Find best header row in first 6 rows
  let hdrIdx = 0;
  for (let i = 0; i < Math.min(6, rows.length); i++) {
    const joined = rows[i].map(normColName).join("|");
    if (
      joined.includes("itemname") ||
      joined.includes("invoiceno") ||
      joined.includes("productname") ||
      joined.includes("assablevlue") ||
      joined.includes("clerencerate") ||
      joined.includes("clearancerate")
    ) {
      hdrIdx = i;
      break;
    }
  }

  const rawHdrs = rows[hdrIdx].map((h) => String(h || "").trim().toLowerCase());
  const hdrs = rawHdrs.map(normColName);
  const colIdx = (...aliases: string[]) => {
    for (const al of aliases) {
      const exact = hdrs.findIndex((h) => h === al);
      if (exact >= 0) return exact;
    }
    for (const al of aliases) {
      const idx = hdrs.findIndex((h) => h.includes(al));
      if (idx >= 0) return idx;
    }
    return -1;
  };
  const colIdxSafe = (aliases: string[], excludeTokens: string[], rejectPctSymbol = false) => {
    const isAllowed = (i: number) => {
      if (rejectPctSymbol && rawHdrs[i]?.includes("%")) return false;
      const h = hdrs[i] || "";
      return !excludeTokens.some((tok) => h.includes(tok));
    };
    for (const al of aliases) {
      const exact = hdrs.findIndex((h, i) => h === al && isAllowed(i));
      if (exact >= 0) return exact;
    }
    for (const al of aliases) {
      const idx = hdrs.findIndex((h, i) => h.includes(al) && isAllowed(i));
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const joinedHdr = hdrs.join("|");
  const isBook1 =
    joinedHdr.includes("unitpriceusd") ||
    joinedHdr.includes("assablevlue") ||
    joinedHdr.includes("boeehanarate") ||
    joinedHdr.includes("amoutin");
  const isWarehouseClearance =
    joinedHdr.includes("clerencerate") ||
    joinedHdr.includes("clearancerate") ||
    (joinedHdr.includes("billing") && joinedHdr.includes("uqc"));

  const cMode = colIdx("entrymode", "mode", "transactiontype", "type");
  const cDate = colIdx("date", "invoicedate", "postingdate");
  const cInv = colIdx("invoiceno", "invno", "billno", "receipt");
  const cBoe = colIdx("boesbno", "boeno", "billofentry", "shippingbillno", "sbno");
  const cBoeDt = colIdx("boesbdate", "boedate", "sbdate");
  const cPort = colIdx("portcode", "port");
  const cParty = colIdxSafe(["partyname", "supplier", "buyer", "customer", "mark"], ["remark", "remarks"]);
  const cGstin = colIdx("partygstin", "lut", "gstin");
  const cCur = colIdxSafe(["currencycode", "currency", "cur"], ["security", "current"]);
  const cExRate = colIdx("exchangerate", "exrate", "fxrate");
  const cCbic = colIdx("cbicrate", "customsrate");
  const cFreight = colIdx("freightinr", "freight");
  const cIns = colIdx("insuranceinr", "insurance");
  const cItem = colIdx("itemname", "productname", "item", "description");
  const cHsn = colIdx("hsncode", "hsn", "hsnsac");
  const cQty = colIdx("quantity", "qty");
  const cUom = colIdx("unit", "uom", "uqc");
  const cAltQty = colIdx("altqty", "weightqty", "net", "billing");
  const cAltUom = colIdx("altunit", "altuom", "boeehanarate", "weightunit");
  const cRateFx = colIdxSafe(
    ["rateforex", "unitpriceusd", "perunit", "clerencerate", "clearancerate", "rate"],
    ["gst", "igst", "cgst", "sgst", "tax", "bcd", "sws", "duty", "exchange", "exrate", "fxrate", "cbic", "customs"],
    true
  );
  const cAmtFx = colIdxSafe(
    ["amountforex", "amountusd", "amtsusd", "amount"],
    ["igst", "cgst", "sgst", "gst", "tax", "bcd", "sws", "duty", "assessable", "basic", "inr"],
    true
  );
  const cGstPct = colIdxSafe(
    ["gstrate", "igstpct", "igstrate", "gstpct", "gstpercent", "igst"],
    ["inr", "amt", "amount", "val", "value", "gstin"]
  );
  const cAssVal = colIdx("assessableinr", "assessablevalue", "assablevlue", "amoutin", "taxable");
  const cGstAmt = colIdxSafe(
    ["igstinr", "gstamt", "gstamount", "igstamt", "igstamount", "gst", "igst"],
    ["rate", "pct", "percent", "gstin"],
    true
  );
  const cBasicInr = colIdx("amoutout", "basicinr");
  const cBcdAmt = colIdxSafe(["bcdinr", "bcdamt", "bcdamount", "bcd", "customduty"], ["pct", "percent", "rate"], true);
  const cBcdPct =
    colIdx("bcdpct", "bcdpercent", "bcdrate") >= 0
      ? colIdx("bcdpct", "bcdpercent", "bcdrate")
      : hdrs.findIndex((h, i) => h.includes("bcd") && rawHdrs[i]?.includes("%"));
  const cSwsPct =
    colIdx("swspct", "swspercent", "swsrate") >= 0
      ? colIdx("swspct", "swspercent", "swsrate")
      : hdrs.findIndex((h, i) => h.includes("sws") && rawHdrs[i]?.includes("%"));
  const cGodown = colIdx("godown", "warehouse");

  if (cItem < 0) return [];

  const groups = new Map<string, NormalizedVoucherDraft>();
  let carryDate = todayIstIso();
  let carryInv = `IMP-${todayIstIso().slice(5, 10).replace("-", "")}`;
  let carryBoe = "";
  let carryBoeDt = "";
  let carryPort = "";
  let carryParty = "Overseas Supplier";
  let carryMode: SheetEntryMode = "IMPORT_PURCHASE";
  let carryCur = "USD";
  let carryEx = 85.5;
  let carryCbic = 85.5;
  let carryFreight = 0;
  let carryIns = 0;
  let carryGstin = "URP";

  for (let r = hdrIdx + 1; r < rows.length; r++) {
    const row = rows[r];
    const rawItemName = (row[cItem] ?? "").trim();
    const itemName = canonicalizeUnderscoreItemName(rawItemName) || rawItemName;
    if (!itemName || /^total$/i.test(itemName)) continue;

    if (cMode >= 0 && row[cMode]?.trim()) {
      const m = row[cMode].trim().toUpperCase();
      if (m.includes("EXPORT") && m.includes("IGST")) carryMode = "EXPORT_WPAY";
      else if (m.includes("WPAY") && !m.includes("WOPAY")) carryMode = "EXPORT_WPAY";
      else if (m.includes("EXPORT") || m.includes("LUT") || m.includes("WOPAY")) carryMode = "EXPORT_WOPAY";
      else carryMode = "IMPORT_PURCHASE";
    }
    if (cDate >= 0 && row[cDate]?.trim()) carryDate = normalizeSheetDate(row[cDate]);
    if (cInv >= 0 && row[cInv]?.trim()) carryInv = row[cInv].trim();
    if (cBoe >= 0 && row[cBoe]?.trim()) carryBoe = row[cBoe].trim();
    if (cBoeDt >= 0 && row[cBoeDt]?.trim()) carryBoeDt = normalizeSheetDate(row[cBoeDt]);
    if (cPort >= 0 && row[cPort]?.trim()) carryPort = row[cPort].trim().toUpperCase();
    if (cParty >= 0 && row[cParty]?.trim()) carryParty = row[cParty].trim();
    if (cGstin >= 0 && row[cGstin]?.trim()) carryGstin = row[cGstin].trim().toUpperCase();
    if (cCur >= 0 && row[cCur]?.trim()) carryCur = row[cCur].trim().toUpperCase();
    if (cExRate >= 0 && safeNum(row[cExRate]) > 0) carryEx = safeNum(row[cExRate]);
    if (cCbic >= 0 && safeNum(row[cCbic]) > 0) carryCbic = safeNum(row[cCbic]);
    if (cFreight >= 0 && row[cFreight]?.trim()) carryFreight = safeNum(row[cFreight]);
    if (cIns >= 0 && row[cIns]?.trim()) carryIns = safeNum(row[cIns]);

    const rawUom = cUom >= 0 ? row[cUom] ?? "PCS" : "PCS";
    const parsedQty = parseCompoundQty(cQty >= 0 ? row[cQty] ?? "1" : "1", rawUom);
    const qty = parsedQty.qty || 1;
    let unit = parsedQty.unit;
    let altQty = parsedQty.altQty || (cAltQty >= 0 ? safeNum(row[cAltQty]) : 0);
    let altUnit = parsedQty.altUnit || (cAltUom >= 0 && row[cAltUom] ? normalizeSheetUnit(row[cAltUom]) : "");

    if (isWarehouseClearance) {
      const billingQty = cAltQty >= 0 ? safeNum(row[cAltQty]) : 0;
      const uqc = normalizeSheetUnit(rawUom);
      if (billingQty > 0 && billingQty !== qty) {
        altQty = billingQty;
        altUnit = uqc;
        unit = "PCS";
      } else {
        unit = uqc;
      }
    }

    const parsedRate = parseBook1RateExpr(cRateFx >= 0 ? row[cRateFx] ?? "0" : "0");
    const parsedAmt = parseBook1RateExpr(cAmtFx >= 0 ? row[cAmtFx] ?? "0" : "0");

    const rowExRate = parsedAmt.exchangeRate || carryEx || 85.5;
    if (parsedAmt.exchangeRate > 0) {
      carryEx = parsedAmt.exchangeRate;
      carryCbic = parsedAmt.exchangeRate;
    }

    const amountForex =
      parsedAmt.forexVal > 0
        ? parsedAmt.forexVal
        : Number(((parsedRate.forexVal || 0) * qty).toFixed(4));
    const rateForex =
      parsedRate.forexVal > 0
        ? parsedRate.forexVal
        : qty > 0
          ? Number((amountForex / qty).toFixed(6))
          : 0;

    const basicInr =
      (cBasicInr >= 0 ? safeNum(row[cBasicInr]) : 0) ||
      parsedAmt.inrVal ||
      Number((amountForex * rowExRate).toFixed(2));
    const rateInr =
      parsedRate.inrVal || (qty > 0 ? Number((basicInr / qty).toFixed(4)) : 0);

    const assValCol = cAssVal >= 0 ? safeNum(row[cAssVal]) : 0;
    const bcdPctVal = cBcdPct >= 0 ? safeNum(row[cBcdPct]) : 0;
    const swsPctVal =
      cSwsPct >= 0 && String(row[cSwsPct] ?? "").trim() !== "" ? safeNum(row[cSwsPct]) : 10;
    const explicitBcd = cBcdAmt >= 0 ? safeNum(row[cBcdAmt]) : 0;
    // Book1.xlsx "Assable Vlue" column already represents full Customs GST Taxable Value (AV + BCD + SWS + CAIDC).
    // Never multiply bcdPctVal on top of it (would cause tax-on-tax!).
    const isBook1PreTaxedAssVal = isBook1 && assValCol > 0 && explicitBcd <= 0 && bcdPctVal <= 0;

    const assessableValueInr =
      assValCol > 0
        ? assValCol
        : Number(
            (
              basicInr +
              (bcdPctVal > 0 ? basicInr * (bcdPctVal / 100) * (1 + Math.max(0, swsPctVal) / 100) : explicitBcd)
            ).toFixed(2)
          );

    const bcdPlusSwsTotal = isBook1PreTaxedAssVal
      ? 0
      : explicitBcd > 0
        ? explicitBcd
        : Math.max(0, Number((assessableValueInr - basicInr).toFixed(2)));
    const bcdBase = assValCol > 0 ? assValCol : basicInr;
    const bcdAmountInr = isBook1PreTaxedAssVal
      ? 0
      : bcdPctVal > 0
        ? Number((bcdBase * (bcdPctVal / 100)).toFixed(2))
        : Number((bcdPlusSwsTotal / (1 + Math.max(0, swsPctVal) / 100)).toFixed(2));
    const swsAmountInr = isBook1PreTaxedAssVal
      ? 0
      : bcdPctVal > 0 && explicitBcd <= 0
        ? Number((bcdAmountInr * (Math.max(0, swsPctVal) / 100)).toFixed(2))
        : Math.max(0, Number((bcdPlusSwsTotal - bcdAmountInr).toFixed(2)));

    const gstRate =
      carryMode === "EXPORT_WOPAY"
        ? 0
        : cGstPct >= 0 && String(row[cGstPct] ?? "").trim() !== ""
          ? safeNum(row[cGstPct])
          : 18;
    const gstAmountInr =
      (cGstAmt >= 0 && safeNum(row[cGstAmt]) > 0)
        ? safeNum(row[cGstAmt])
        : Number(((assessableValueInr * gstRate) / 100).toFixed(2));

    const key = `${carryMode}::${carryInv}::${carryParty}::${carryDate}`;
    const existing =
      groups.get(key) ??
      {
        sourceFormat: isBook1
          ? "BOOK1_IMPORT_WORKBOOK"
          : isWarehouseClearance
            ? "WAREHOUSE_CLEARANCE_SHEET"
            : "STANDARD_BOE_EXPORT_SHEET",
        entryMode: carryMode,
        voucherType: carryMode === "IMPORT_PURCHASE" ? "PURCHASE" : "SALES",
        postingDate: carryDate,
        invoiceNo: carryInv,
        boeOrShippingBillNo: carryBoe,
        boeOrShippingBillDate: carryBoeDt || carryDate,
        portCode: carryPort,
        partyName: carryParty,
        partyGstinOrLut: carryGstin,
        currencyCode: carryCur,
        exchangeRate: rowExRate,
        cbicRate: carryCbic || rowExRate,
        freightInr: carryFreight,
        insuranceInr: carryIns,
        totalForex: 0,
        totalBasicInr: 0,
        totalAssessableInr: 0,
        totalCustomDutyInr: 0,
        totalIgstInr: 0,
        lines: [],
        warnings: [],
      };

    existing.lines.push({
      itemName,
      hsnCode: (cHsn >= 0 ? row[cHsn] : "")?.replace(/\D/g, "").slice(0, 8) || "",
      qty,
      unit,
      altQty,
      altUnit: altUnit && altUnit !== unit ? altUnit : "",
      rateForex,
      rateInr,
      amountForex,
      basicAmountInr: basicInr,
      assessableValueInr,
      bcdAmountInr,
      swsAmountInr,
      customDutyPct: basicInr > 0 ? Number(((bcdAmountInr / basicInr) * 100).toFixed(2)) : bcdPctVal,
      gstRate,
      gstAmountInr,
      godownName: (cGodown >= 0 ? row[cGodown] : "")?.trim() || "Main Location",
      rateUnitCode: isWarehouseClearance && altUnit ? altUnit : unit,
    });
    groups.set(key, existing);
  }

  return Array.from(groups.values()).map(finalizeDraftTotals);
}

/** Generate clean, Excel-friendly CSV templates for Import Purchases (BOE) and Export Sales (GSTR-1 Table 6A). */
export function generateEasySheetTemplateCsv(kind: "IMPORT_PURCHASE" | "EXPORT_SALE"): string {
  if (kind === "EXPORT_SALE") {
    return [
      "Entry Mode,Date,Invoice No,BOE / SB No,BOE / SB Date,Port Code,Party Name,Party GSTIN / LUT,Currency,Exchange Rate,CBIC Rate,Freight INR,Insurance INR,Item Name,HSN Code,Qty,Unit,Alt Qty,Alt Unit,Rate Forex,GST Rate,Assessable INR,IGST INR,Godown",
      "EXPORT_WOPAY,2026-12-24,EXP-001,SB-8841201,2026-12-24,INNSA1,ACME GLOBAL IMPORTS LLC,LUT-AD070426001,USD,85.50,85.50,0,0,BIKE SWITCH,85365090,1000,PCS,44.10,KGS,1.25,0,106875.00,0,Main Location",
      "EXPORT_WPAY,2026-12-24,EXP-002,SB-8841209,2026-12-24,INNSA1,EURO AUTO GMBH,EXPWP,EUR,92.00,92.00,0,0,CAR CAMERA,85258900,500,PCS,125,KGS,4.50,18,207000.00,37260.00,Main Location",
    ].join("\n");
  }
  return [
    "Entry Mode,Date,Invoice No,BOE / SB No,BOE / SB Date,Port Code,Party Name,Party GSTIN / LUT,Currency,Exchange Rate,CBIC Rate,Freight INR,Insurance INR,BCD %,SWS %,IGST %,Item Name,HSN Code,Qty,Unit,Alt Qty,Alt Unit,Rate Forex,Assessable INR,IGST INR,Godown",
    "IMPORT_PURCHASE,2026-01-15,EX-IMP-2026-001,1234567,2026-01-15,INNSA1,GLOBAL IMPORTS LTD,URP,USD,85.50,85.50,0,0,15,10,18,INDUSTRIAL ACCESSORY A,42022290,500,PCS,210,KGS,1.250000,53437.50,9618.75,Main Location",
    "IMPORT_PURCHASE,2026-01-15,EX-IMP-2026-001,1234567,2026-01-15,INNSA1,GLOBAL IMPORTS LTD,URP,USD,85.50,85.50,0,0,10,10,18,OPTICAL SENSOR B,85258900,800,PCS,320.5,KGS,2.100000,143640.00,25855.20,Main Location",
  ].join("\n");
}
