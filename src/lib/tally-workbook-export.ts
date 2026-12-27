/**
 * Zero-dependency Multi-Sheet OOXML (.xlsx) Builder for Tally V1/V2/V3 Import Workbook
 * Produces:
 *   - Sheet1: BOE & E-Way Header Summary
 *   - Sheet2: Standard 24-column Tally Import Worksheet layout
 */

export interface TallySheet2RowInput {
  itemNo: number;
  productName: string;
  productDesc: string;
  hsnCode: string;
  quantity: number;
  qtyUnit: string;
  altQty?: number;
  altUnit?: string;
  currencyCode?: string;
  exchangeRate?: number;
  rateForex?: number;
  amountForex?: number;
  basicAmountInr?: number;
  assessableValueInr: number;
  bcdAmountInr: number;
  swsAmountInr: number;
  caidcAmountInr?: number;
  otherCustomDutyInr?: number;
  taxableAmount: number;
  igstRate: number;
  godownName?: string;
}

export interface TallyWorkbookParams {
  docNo: string;
  invoiceNo?: string;
  docDateIso: string;
  partyName: string;
  portCode?: string;
  dispatchAddress?: string;
  consigneeName?: string;
  consigneeGstin?: string;
  consigneePincode?: string;
  currencyCode?: string;
  exchangeRate?: number;
  totalForex?: number;
  godownName?: string;
  transDistanceKm?: number;
  transporterName?: string;
  vehicleNo?: string;
  rows: TallySheet2RowInput[];
}

export const TALLY_SHEET2_HEADERS: readonly string[] = [
  "Date",
  "Invoice No.",
  "Party Name",
  "Sr.No.",
  "item Name",
  "UOM",
  "Quantity",
  "Unit Price USD",
  "Amount USD",
  "GST Rate",
  "half rate",
  "Assable Vlue",
  "GST",
  "HSN Code",
  "Total Amounts",
  "Godown",
  "BOE Ehanarate",
  "Rate out",
  "Rate in",
  "Amout out",
  "Amout in",
  "BCD",
  "Other Direct Expenrs",
  "any",
] as const;

type CellVal = string | number;

function escapeXmlText(s: string): string {
  return String(s ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]+/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function colLetters(zeroIdx: number): string {
  let n = zeroIdx;
  let out = "";
  while (n >= 0) {
    out = String.fromCharCode((n % 26) + 65) + out;
    n = Math.floor(n / 26) - 1;
  }
  return out;
}

function currencySymbol(code: string): string {
  switch ((code || "USD").trim().toUpperCase()) {
    case "EUR":
      return "€";
    case "GBP":
      return "£";
    case "CNY":
    case "JPY":
      return "¥";
    case "AED":
      return "AED ";
    case "INR":
      return "₹";
    default:
      return "$";
  }
}

function fmtTrim(n: number, maxDecimals = 4): string {
  if (!Number.isFinite(n)) return "0";
  return Number(n.toFixed(maxDecimals)).toString();
}

export function formatIsoToShortDashDate(iso: string): string {
  const m = (iso || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso || "";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const mon = months[Math.max(0, Math.min(11, Number(m[2]) - 1))] || "Jan";
  return `${m[3]}-${mon}-${m[1].slice(2)}`;
}

export function buildTallySheet2Rows(params: TallyWorkbookParams): CellVal[][] {
  const curCode = (params.currencyCode || "USD").trim().toUpperCase();
  const sym = currencySymbol(curCode);
  const defaultExRate = Number(params.exchangeRate || 1) || 1;
  const invDisplay = (params.invoiceNo || params.docNo || "").trim();
  const dateDisplay = formatIsoToShortDashDate(params.docDateIso);
  const totalForexComputed =
    params.totalForex && params.totalForex > 0
      ? params.totalForex
      : params.rows.reduce((s, r) => {
          const rEx = Number(r.exchangeRate || defaultExRate) || 1;
          const basicInr = r.basicAmountInr ?? r.assessableValueInr ?? 0;
          const amtFx = r.amountForex && r.amountForex > 0 ? r.amountForex : rEx > 0 ? basicInr / rEx : 0;
          return s + amtFx;
        }, 0);

  const grid: CellVal[][] = [[...TALLY_SHEET2_HEADERS]];

  params.rows.forEach((r, idx) => {
    const qty = Number(r.quantity || 0);
    const uom = (r.qtyUnit || "PCS").trim().toLowerCase();
    const altQty = Number(r.altQty || 0);
    const altUom = (r.altUnit || "").trim().toLowerCase();
    const exRate = Number(r.exchangeRate || defaultExRate) || 1;
    const basicInr =
      r.basicAmountInr && r.basicAmountInr > 0
        ? r.basicAmountInr
        : r.assessableValueInr > 0
          ? r.assessableValueInr
          : r.taxableAmount;
    const amtFx =
      r.amountForex && r.amountForex > 0
        ? r.amountForex
        : exRate > 0 && curCode !== "INR"
          ? basicInr / exRate
          : basicInr;
    const rateFx =
      r.rateForex && r.rateForex > 0 ? r.rateForex : qty > 0 ? amtFx / qty : 0;
    const rateInr = qty > 0 ? basicInr / qty : 0;
    const rateOut = qty > 0 ? r.taxableAmount / qty : 0;
    const halfRate = Number((Number(r.igstRate || 0) / 2).toFixed(2));
    const gstAmt = Number(((r.taxableAmount * Number(r.igstRate || 0)) / 100).toFixed(2));
    const otherExp = Number(
      (
        Number(r.swsAmountInr || 0) +
        Number(r.caidcAmountInr || 0) +
        Number(r.otherCustomDutyInr || 0)
      ).toFixed(2)
    );

    const qtyCell = altQty > 0 && altUom ? `${fmtTrim(qty)}${uom}=${fmtTrim(altQty)}${altUom}` : fmtTrim(qty);
    const unitPriceExpr =
      curCode !== "INR"
        ? `${rateFx.toFixed(rateFx >= 0.01 ? 2 : 6)}${sym}= ₹${fmtTrim(rateInr, 4)}/${uom}`
        : `₹${fmtTrim(rateInr, 4)}/${uom}`;
    const amtExpr =
      curCode !== "INR"
        ? `${fmtTrim(amtFx, 4)}${sym}@₹${fmtTrim(exRate, 4)}/${sym}=${fmtTrim(basicInr, 2)}`
        : `₹${fmtTrim(basicInr, 2)}`;

    const godown = (r.godownName || params.godownName || "Main Location").trim();
    const hsnVal = (r.hsnCode || "").replace(/\D/g, "");
    const descExtra =
      r.productDesc && r.productDesc.trim().toUpperCase() !== r.productName.trim().toUpperCase()
        ? r.productDesc.trim()
        : "";

    grid.push([
      idx === 0 ? dateDisplay : "",
      idx === 0 ? invDisplay : "",
      idx === 0 ? (params.partyName || "").trim() : "",
      r.itemNo || idx + 1,
      r.productName.trim(),
      uom,
      qtyCell,
      unitPriceExpr,
      amtExpr,
      Number(r.igstRate || 0),
      halfRate,
      Number(r.taxableAmount.toFixed(2)),
      gstAmt,
      hsnVal ? Number(hsnVal) : "",
      Number(totalForexComputed.toFixed(4)),
      godown,
      altUom,
      Number(rateOut.toFixed(6)),
      Number(rateInr.toFixed(6)),
      Number(basicInr.toFixed(2)),
      Number(r.taxableAmount.toFixed(2)),
      Number(Number(r.bcdAmountInr || 0).toFixed(2)),
      otherExp > 0 ? otherExp : "",
      descExtra,
    ]);
  });

  return grid;
}

function buildWorksheetXml(rows: CellVal[][], boldHeader = true): string {
  const rowXml: string[] = [];
  rows.forEach((cols, rIdx) => {
    const rNum = rIdx + 1;
    const cells: string[] = [];
    cols.forEach((v, cIdx) => {
      if (v === "" || v === null || v === undefined) return;
      const ref = `${colLetters(cIdx)}${rNum}`;
      const styleAttr = boldHeader && rIdx === 0 ? ` s="1"` : "";
      if (typeof v === "number" && Number.isFinite(v)) {
        cells.push(`<c r="${ref}"${styleAttr}><v>${v}</v></c>`);
      } else {
        cells.push(`<c r="${ref}" t="inlineStr"${styleAttr}><is><t>${escapeXmlText(String(v))}</t></is></c>`);
      }
    });
    if (cells.length > 0) {
      rowXml.push(`<row r="${rNum}">${cells.join("")}</row>`);
    }
  });
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<sheetData>${rowXml.join("")}</sheetData>` +
    `</worksheet>`
  );
}

// Precomputed CRC32 table for browser & Node compatible ZIP store output
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    t[i] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function createStoredZip(entries: Array<{ name: string; content: string }>): Uint8Array {
  const encoder = new TextEncoder();
  const localParts: Uint8Array[] = [];
  const centralParts: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const dataBytes = encoder.encode(entry.content);
    const crc = crc32(dataBytes);
    const size = dataBytes.length;

    const lfh = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(lfh.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); // UTF-8 filename flag
    lv.setUint16(8, 0, true); // Store
    lv.setUint16(10, 0, true);
    lv.setUint16(12, 0x5421, true);
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    lfh.set(nameBytes, 30);

    localParts.push(lfh, dataBytes);

    const cdh = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cdh.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x5421, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cdh.set(nameBytes, 46);
    centralParts.push(cdh);

    offset += lfh.length + size;
  }

  const cdSize = centralParts.reduce((s, p) => s + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);

  const totalLen = offset + cdSize + eocd.length;
  const finalBuf = new Uint8Array(totalLen);
  let cursor = 0;
  for (const p of localParts) {
    finalBuf.set(p, cursor);
    cursor += p.length;
  }
  for (const p of centralParts) {
    finalBuf.set(p, cursor);
    cursor += p.length;
  }
  finalBuf.set(eocd, cursor);
  return finalBuf;
}

/**
 * Generates a valid Multi-Sheet OOXML Workbook (.xlsx):
 *   - `Sheet1`: BOE / Purchase & E-Way Header Summary
 *   - `Sheet2`: Exact 24-Column Tally Import Format (`V1/V2/V3` Sheet 2)
 */
export function buildTallyImportWorkbookXlsx(params: TallyWorkbookParams): Uint8Array {
  const sheet2Grid = buildTallySheet2Rows(params);
  const sumAv = params.rows.reduce((s, r) => s + Number(r.assessableValueInr || 0), 0);
  const sumBcd = params.rows.reduce((s, r) => s + Number(r.bcdAmountInr || 0), 0);
  const sumSws = params.rows.reduce((s, r) => s + Number(r.swsAmountInr || 0), 0);
  const sumTax = params.rows.reduce((s, r) => s + Number(r.taxableAmount || 0), 0);
  const sumIgst = params.rows.reduce(
    (s, r) => s + Number(((r.taxableAmount * Number(r.igstRate || 0)) / 100).toFixed(2)),
    0
  );

  const sheet1Grid: CellVal[][] = [
    [
      "Field",
      "Value",
      "Summary Metric",
      "Amount",
    ],
    ["BOE No.", params.docNo || "", "Total Forex", Number((params.totalForex || 0).toFixed(4))],
    ["Invoice No.", params.invoiceNo || params.docNo || "", "Exchange Rate", Number(params.exchangeRate || 1)],
    ["Date", formatIsoToShortDashDate(params.docDateIso), "Total Assessable Value (INR)", Number(sumAv.toFixed(2))],
    ["Supplier / Party Name", params.partyName || "", "Total BCD (INR)", Number(sumBcd.toFixed(2))],
    ["Currency", (params.currencyCode || "USD").toUpperCase(), "Total SWS (INR)", Number(sumSws.toFixed(2))],
    ["Port / Dispatch From", `${params.portCode || ""} ${params.dispatchAddress || ""}`.trim(), "Total Taxable Value (INR)", Number(sumTax.toFixed(2))],
    ["Consignee / Buyer", params.consigneeName || "", "Total IGST (INR)", Number(sumIgst.toFixed(2))],
    ["Consignee GSTIN", params.consigneeGstin || "", "Total Invoice + Tax Value (INR)", Number((sumTax + sumIgst).toFixed(2))],
    ["Delivery PIN / Godown", `${params.consigneePincode || ""} / ${params.godownName || "Main Location"}`, "Road Distance (km)", Number(params.transDistanceKm || 0)],
    ["Transporter / Vehicle", `${params.transporterName || ""} ${params.vehicleNo || ""}`.trim(), "Sheet 2 Item Count", params.rows.length],
  ];

  const contentTypes =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/worksheets/sheet2.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>` +
    `<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>` +
    `</Types>`;

  const rootRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>` +
    `</Relationships>`;

  const workbookXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    `<bookViews><workbookView activeTab="1"/></bookViews>` +
    `<sheets>` +
    `<sheet name="Sheet1" sheetId="1" r:id="rId1"/>` +
    `<sheet name="Sheet2" sheetId="2" r:id="rId2"/>` +
    `</sheets>` +
    `</workbook>`;

  const workbookRels =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>` +
    `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet2.xml"/>` +
    `<Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>` +
    `</Relationships>`;

  const stylesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">` +
    `<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>` +
    `<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>` +
    `<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>` +
    `<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>` +
    `<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>` +
    `</styleSheet>`;

  return createStoredZip([
    { name: "[Content_Types].xml", content: contentTypes },
    { name: "_rels/.rels", content: rootRels },
    { name: "xl/workbook.xml", content: workbookXml },
    { name: "xl/_rels/workbook.xml.rels", content: workbookRels },
    { name: "xl/styles.xml", content: stylesXml },
    { name: "xl/worksheets/sheet1.xml", content: buildWorksheetXml(sheet1Grid, true) },
    { name: "xl/worksheets/sheet2.xml", content: buildWorksheetXml(sheet2Grid, true) },
  ]);
}
