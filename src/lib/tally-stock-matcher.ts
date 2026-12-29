/**
 * Universal Tally Stock Item Master Parser, HSN-Change-Tolerant Fuzzy Matcher,
 * and Import Purchase + Auto-StockItem TallyPrime XML Generator.
 *
 * Supports parsing 3 real-world Tally export formats:
 *   1. Clean CSV/TXT where Column 1 (or Col 2 after Sl.No) is `$Name` (+ Parent, BaseUnits, AdditionalUnits, optional HSN/GST)
 *   2. Raw 217-column Tally ODBC export (`Transactions.txt`, extracting Col[210]/Col[19] + HSN[211] + GST[212])
 *   3. TallyPrime `<STOCKITEM NAME="...">` XML master exports
 *
 * Zero server storage: runs purely on in-memory data provided in the current session.
 */

import { scoreFuzzyMatch, normalizeSearchText } from "./fuzzy-match";
import { normalizeItemForSemanticMatch } from "./item-semantic-mapper";
import { canonicalizeUnderscoreItemName, normalizeUnitSymbol } from "./unit-conversion";

export interface TallyMasterStockCandidate {
  id: string;
  name: string;
  parentGroup: string;
  baseUnit: string;
  additionalUnit: string;
  hsnCode: string;
  gstRate: number;
  sourceRow?: number;
}

export interface TallyMasterParseReport {
  format:
    | "MASTER_NAME_FIRST_CSV"
    | "MASTER_SLNO_CSV"
    | "TALLY_ODBC_217COL"
    | "TALLY_XML_STOCKITEM"
    | "EXCEL_LIST_OF_ITEMS"
    | "EXCEL_TALLY_SVNATURAL";
  totalRowsScanned: number;
  validNamedItems: number;
  skippedBlankNames: number;
  withHsnCount: number;
  withGstCount: number;
  withAltUnitCount?: number;
  stockGroups?: string[];
  ledgers?: string[];
  godowns?: string[];
  voucherTypes?: string[];
  recommendationNote: string;
  items: TallyMasterStockCandidate[];
}

export interface TallyStockMatchResult {
  matchedCandidate: TallyMasterStockCandidate | null;
  matchedName: string;
  confidence: number; // 0..100
  matchType: "EXACT_MASTER" | "UNIT_CANONICAL_MATCH" | "HSN_REPRESENTATIVE" | "FUZZY_MATCH" | "NEW_ITEM";
  createNewInXml: boolean;
  hsnChangedFromMaster: boolean;
  reason: string;
  alternatives: Array<{ name: string; baseUnit: string; hsnCode: string; parentGroup: string; score: number }>;
}

function stripIllegalXmlChars(s: string): string {
  // Remove XML 1.0 disallowed control chars (\x00-\x08, \x0B, \x0C, \x0E-\x1F), BOM/FFFE/FFFF, and replacement char \uFFFD
  return String(s ?? "").replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uFFFD\uFFFE\uFFFF]/g, "");
}

function isBinaryCorruptedText(s: string): boolean {
  if (!s) return false;
  if (/(?:PK\x03\x04|PK\\x03\\x04|_rels\/\.rels|\[Content_Types\]\.xml|xl\/workbook\.xml|xl\/sharedStrings)/i.test(s)) {
    return true;
  }
  const raw = String(s);
  const ctrlMatches = raw.match(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFD]/g);
  return Boolean(ctrlMatches && ctrlMatches.length >= 2);
}

function cleanTallyControlChars(s: string): string {
  const raw = String(s ?? "");
  if (isBinaryCorruptedText(raw)) return "";
  return stripIllegalXmlChars(raw)
    .replace(/_x00(?:0[0-9a-f]|1[0-9a-f])_/gi, " ")
    .replace(/&#4;/g, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizeSingleLine(s: string): string {
  return cleanTallyControlChars(s)
    .replace(/^(?:DECLARANT|IMPORTER\s*NAME\s*&?\s*ADDRESS)\b[\s:.\-]*/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function cleanGroupName(raw: string): string {
  if (isBinaryCorruptedText(raw)) return "Check";
  const cleaned = cleanTallyControlChars(raw);
  if (!cleaned || /^not applicable$/i.test(cleaned)) return "Primary";
  // Guard against stray corrupted strings pretending to be a Stock Group name
  if (cleaned.length > 80 && /[^A-Za-z0-9\s.,&()\-\/]/.test(cleaned)) return "Check";
  return cleaned;
}

function cleanUnitName(raw: string): string {
  const cleaned = cleanTallyControlChars(raw);
  if (!cleaned || /^not applicable$/i.test(cleaned)) return "";
  return normalizeUnitSymbol(cleaned);
}

function parseRfcCsvRecords(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let curRow: string[] = [];
  let cur = "";
  let inQ = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (ch === '"') {
      if (inQ && clean[i + 1] === '"') {
        cur += '"';
        i++;
      } else {
        inQ = !inQ;
      }
    } else if (ch === "," && !inQ) {
      curRow.push(cur);
      cur = "";
    } else if ((ch === "\n" || ch === "\r") && !inQ) {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      curRow.push(cur);
      cur = "";
      if (curRow.length > 1 || curRow[0] !== "") rows.push(curRow);
      curRow = [];
    } else {
      cur += ch;
    }
  }
  if (cur || curRow.length > 0) {
    curRow.push(cur);
    if (curRow.length > 1 || curRow[0] !== "") rows.push(curRow);
  }
  return rows;
}

/**
 * Decodes uploaded UTF-8 or UTF-16LE/BE Tally export buffers cleanly.
 */
export function decodeUploadedTextBytes(bytes: Uint8Array): string {
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder("utf-16le").decode(bytes);
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return new TextDecoder("utf-16be").decode(bytes);
  }
  return new TextDecoder("utf-8").decode(bytes);
}

/**
 * Shared tabular parser for Excel sheets (Master.xlsx "List of Stock Items", Tally.xlsx "SVNaturalLanguage"),
 * Clean CSV/TSV, and 217-col headerless Tally ODBC dumps.
 */
export function parseTallyMasterSheetRows(rows: string[][]): TallyMasterParseReport {
  if (!rows || rows.length === 0) {
    return {
      format: "MASTER_NAME_FIRST_CSV",
      totalRowsScanned: 0,
      validNamedItems: 0,
      skippedBlankNames: 0,
      withHsnCount: 0,
      withGstCount: 0,
      withAltUnitCount: 0,
      stockGroups: [],
      recommendationNote: "No tabular rows detected.",
      items: [],
    };
  }

  const maxCols = rows.reduce((mx, r) => Math.max(mx, r.length), 0);

  // Scan top 25 rows to find a real header row (handles Master.xlsx where Row 8 has headers!)
  let headerRowIdx = -1;
  for (let i = 0; i < Math.min(25, rows.length); i++) {
    const r = rows[i];
    const norm = r.map((c) => cleanTallyControlChars(c).toLowerCase().replace(/[^a-z0-9$]/g, ""));
    const hasNameCol = norm.some(
      (h) => h === "$name" || h === "name" || h === "nameofitem" || h === "itemname" || h === "stockitem"
    );
    const hasSecondaryCol = norm.some(
      (h) =>
        h === "under" ||
        h === "$parent" ||
        h === "parent" ||
        h === "units" ||
        h === "$baseunits" ||
        h === "baseunits" ||
        h === "$_hsncode" ||
        h === "hsncode"
    );
    if (hasNameCol && (hasSecondaryCol || norm[0] === "$name" || norm[0] === "name" || norm[0] === "itemname")) {
      headerRowIdx = i;
      break;
    }
  }

  // Case 1: Headered Tally SVNaturalLanguage Excel/CSV (e.g. Tally.xlsx with $Name, $_HSNCode, $BaseUnits, $AdditionalUnits, $Parent)
  if (headerRowIdx >= 0) {
    const hdrRaw = rows[headerRowIdx];
    const normH = hdrRaw.map((h) => cleanTallyControlChars(h).toLowerCase().replace(/[^a-z0-9$_]/g, ""));
    const isSvNatural = normH.some((h) => h === "$name") || maxCols >= 80;

    if (isSvNatural) {
      const findIndices = (targets: string[]) =>
        normH.map((h, idx) => (targets.includes(h) ? idx : -1)).filter((idx) => idx >= 0);

      const nameCols = findIndices(["$name", "name", "nameofitem", "itemname", "stockitem"]);
      const parentCols = findIndices(["$parent", "parent", "under", "group", "stockgroup"]);
      const unitCols = findIndices(["$baseunits", "baseunits", "units", "unit", "uom", "$vatbaseunit", "$extractedunit"]);
      const altUnitCols = findIndices(["$additionalunits", "additionalunits", "altunit", "altunits", "$gstconvunit"]);
      const hsnCols = findIndices(["$_hsncode", "$tempgsthsncode", "hsncode", "hsn"]);
      const gstCols = findIndices(["$_integratedtax", "$tempgstigstrate", "$tempgsttaxrate", "gstrate", "igst", "integratedtax"]);

      const cName = nameCols[0] ?? 0;
      const items: TallyMasterStockCandidate[] = [];
      const seen = new Set<string>();
      const groupSet = new Set<string>();
      let blankNames = 0;

      const pickFirst = (r: string[], cols: number[]) => {
        for (const idx of cols) {
          const v = cleanTallyControlChars(r[idx] || "");
          if (v) return v;
        }
        return "";
      };

      for (let i = headerRowIdx + 1; i < rows.length; i++) {
        const r = rows[i];
        if (!r || r.every((c) => !cleanTallyControlChars(c))) continue;
        const name = cleanTallyControlChars(r[cName] || "");
        if (!name) {
          blankNames++;
          continue;
        }
        const parentGroup = cleanGroupName(pickFirst(r, parentCols));
        const rawUnit = pickFirst(r, unitCols);
        const baseUnit = cleanUnitName(rawUnit) || "PCS";
        const additionalUnit = cleanUnitName(pickFirst(r, altUnitCols));
        const rawHsn = pickFirst(r, hsnCols);
        const hsnCode = rawHsn.replace(/\D/g, "").slice(0, 8);
        const rawGst = pickFirst(r, gstCols);
        const cleanedGst = rawGst.replace(/[^\d.]/g, "");
        const parsedGst = cleanedGst ? Number(cleanedGst) : Number.NaN;
        const gstRate =
          Number.isFinite(parsedGst) && parsedGst >= 0 && parsedGst <= 100
            ? parsedGst
            : /\b(?:exempt|nil|zero)\b/i.test(rawGst)
              ? 0
              : 18;

        const key = `${name.toUpperCase()}::${baseUnit}`;
        if (seen.has(key)) continue;
        seen.add(key);
        groupSet.add(parentGroup);

        items.push({
          id: `sv-${items.length + 1}`,
          name,
          parentGroup,
          baseUnit,
          additionalUnit: additionalUnit === baseUnit ? "" : additionalUnit,
          hsnCode,
          gstRate,
          sourceRow: i + 1,
        });
      }

      return {
        format: "EXCEL_TALLY_SVNATURAL",
        totalRowsScanned: Math.max(0, rows.length - headerRowIdx - 1),
        validNamedItems: items.length,
        skippedBlankNames: blankNames,
        withHsnCount: items.filter((i) => Boolean(i.hsnCode)).length,
        withGstCount: items.length,
        withAltUnitCount: items.filter((i) => Boolean(i.additionalUnit)).length,
        stockGroups: Array.from(groupSet).sort(),
        recommendationNote: `Loaded ${items.length.toLocaleString("en-IN")} Tally Stock Items (with HSN, GST % & Units) from Excel/SVNaturalLanguage sheet.`,
        items,
      };
    }

    // Case 2: Standard / "List of Stock Items" Excel sheet (e.g. Master.xlsx with Sl. No. | Name of Item | Under | Units | Opening Qty | Rate | per)
    const hdrClean = hdrRaw.map((h) => cleanTallyControlChars(h).toLowerCase().replace(/[^a-z0-9$]/g, ""));
    let cName = hdrClean.findIndex(
      (h) => h === "nameofitem" || h === "$name" || h === "name" || h === "itemname" || h === "stockitem"
    );
    let detectedFormat: TallyMasterParseReport["format"] = "MASTER_NAME_FIRST_CSV";
    if (cName < 0 && /sl|sr|sno|no/.test(hdrClean[0] || "")) cName = 1;
    if (cName < 0) cName = 0;

    if (hdrClean.some((h) => h === "nameofitem") && hdrClean.some((h) => h === "under")) {
      detectedFormat = "EXCEL_LIST_OF_ITEMS";
    } else if (cName >= 1) {
      detectedFormat = "MASTER_SLNO_CSV";
    }

    const fParent = hdrClean.findIndex((h) => h === "under" || h.includes("parent") || h.includes("group"));
    const fUnit = hdrClean.findIndex((h) => h === "units" || h.includes("baseunit") || h === "unit" || h === "uom" || h === "per");
    const fAlt = hdrClean.findIndex((h) => h.includes("additionalunit") || h.includes("altunit"));
    const fHsn = hdrClean.findIndex((h) => h.includes("hsn"));
    const fGst = hdrClean.findIndex((h) => h.includes("gst") || h.includes("tax"));

    const cParent = fParent >= 0 ? fParent : cName + 1;
    const cUnit = fUnit >= 0 ? fUnit : cName + 2;
    const cAltUnit = fAlt >= 0 ? fAlt : -1;
    const cHsn = fHsn >= 0 ? fHsn : -1;
    const cGst = fGst >= 0 ? fGst : -1;

    const items: TallyMasterStockCandidate[] = [];
    const seen = new Set<string>();
    const groupSet = new Set<string>();
    let blankNames = 0;

    for (let i = headerRowIdx + 1; i < rows.length; i++) {
      const r = rows[i];
      if (!r || r.every((c) => !cleanTallyControlChars(c))) continue;
      const name = cleanTallyControlChars(r[cName] || "");
      if (!name || /^grand total$/i.test(name) || /^total$/i.test(name)) {
        blankNames++;
        continue;
      }
      const parentGroup = cleanGroupName(r[cParent] || "");
      const baseUnit = cleanUnitName(r[cUnit] || "") || "PCS";
      const additionalUnit = cAltUnit >= 0 ? cleanUnitName(r[cAltUnit] || "") : "";
      const hsnCode = cHsn >= 0 ? (r[cHsn] || "").replace(/\D/g, "").slice(0, 8) : "";
      const rawGst = cGst >= 0 ? String(r[cGst] || "") : "";
      const cleanedGst = rawGst.replace(/[^\d.]/g, "");
      const parsedGst = cleanedGst ? Number(cleanedGst) : Number.NaN;
      const gstRate =
        cGst >= 0 && Number.isFinite(parsedGst) && parsedGst >= 0 && parsedGst <= 100
          ? parsedGst
          : /\b(?:exempt|nil|zero)\b/i.test(rawGst)
            ? 0
            : 18;

      const key = `${name.toUpperCase()}::${baseUnit}`;
      if (seen.has(key)) continue;
      seen.add(key);
      groupSet.add(parentGroup);

      items.push({
        id: `xl-${items.length + 1}`,
        name,
        parentGroup,
        baseUnit,
        additionalUnit: additionalUnit === baseUnit ? "" : additionalUnit,
        hsnCode,
        gstRate,
        sourceRow: i + 1,
      });
    }

    return {
      format: detectedFormat,
      totalRowsScanned: Math.max(0, rows.length - headerRowIdx - 1),
      validNamedItems: items.length,
      skippedBlankNames: blankNames,
      withHsnCount: items.filter((i) => Boolean(i.hsnCode)).length,
      withGstCount: items.length,
      withAltUnitCount: items.filter((i) => Boolean(i.additionalUnit)).length,
      stockGroups: Array.from(groupSet).sort(),
      recommendationNote:
        detectedFormat === "EXCEL_LIST_OF_ITEMS"
          ? `Loaded ${items.length.toLocaleString("en-IN")} Tally Stock Items + ${groupSet.size} Stock Groups from List of Stock Items Excel.`
          : `Loaded ${items.length.toLocaleString("en-IN")} unique Tally Stock Items with Name, Group & Base Unit.`,
      items,
    };
  }

  // Case 3: Headerless 217-column Tally ODBC export (like Transactions.txt)
  if (maxCols >= 100) {
    const items: TallyMasterStockCandidate[] = [];
    const seen = new Set<string>();
    const groupSet = new Set<string>();
    let blankNames = 0;
    let totalRows = 0;

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (r.every((c) => !c.trim())) continue;
      totalRows++;
      const name = cleanTallyControlChars(r[210] || r[19] || "");
      if (!name) {
        blankNames++;
        continue;
      }
      const parentGroup = cleanGroupName(r[5] || "");
      const baseUnit = cleanUnitName(r[28] || r[38] || "") || "PCS";
      const additionalUnit = cleanUnitName(r[29] || "");
      const hsnCode = (r[211] || "").replace(/\D/g, "").slice(0, 8);
      const gstRaw = String(r[212] ?? "").trim().replace(/%/g, "");
      const gstParsed = gstRaw === "" ? Number.NaN : Number(gstRaw);
      const gstRate = Number.isFinite(gstParsed) && gstParsed >= 0 && gstParsed <= 100 ? gstParsed : 18;
      const key = `${name.toUpperCase()}::${baseUnit}`;
      if (seen.has(key)) continue;
      seen.add(key);
      groupSet.add(parentGroup);
      items.push({
        id: `odbc-${i + 1}`,
        name,
        parentGroup,
        baseUnit,
        additionalUnit: additionalUnit === baseUnit ? "" : additionalUnit,
        hsnCode,
        gstRate,
        sourceRow: i + 1,
      });
    }

    return {
      format: "TALLY_ODBC_217COL",
      totalRowsScanned: totalRows,
      validNamedItems: items.length,
      skippedBlankNames: blankNames,
      withHsnCount: items.filter((i) => Boolean(i.hsnCode)).length,
      withGstCount: items.length,
      withAltUnitCount: items.filter((i) => Boolean(i.additionalUnit)).length,
      stockGroups: Array.from(groupSet).sort(),
      recommendationNote:
        blankNames > 0
          ? `Raw Tally ODBC dump has ${blankNames} rows with blank $Name. Upload Master.xlsx or Tally.xlsx for 100% item coverage.`
          : `Parsed ${items.length} named items + HSN from Tally ODBC export.`,
      items,
    };
  }

  // Case 4: Headerless CSV where Col 0 is $Name OR SlNo + Col 1 is $Name
  const firstDataRow = rows.find((r) => r.some((c) => c.trim())) || [];
  let cName = 0;
  let cParent = 1;
  let cUnit = 2;
  let cAltUnit = 3;
  let cHsn = 4;
  let cGst = 5;
  let detectedFormat: TallyMasterParseReport["format"] = "MASTER_NAME_FIRST_CSV";

  const c0IsSerial =
    rows.slice(0, Math.min(5, rows.length)).filter((r) => /^\d+$/.test((r[0] || "").trim())).length >=
    Math.min(3, rows.length);
  if (c0IsSerial && firstDataRow.length >= 4) {
    detectedFormat = "MASTER_SLNO_CSV";
    cName = 1;
    cParent = 2;
    cUnit = 3;
    cAltUnit = 4;
    cHsn = 5;
    cGst = 6;
  }

  const items: TallyMasterStockCandidate[] = [];
  const seen = new Set<string>();
  const groupSet = new Set<string>();
  let blankNames = 0;

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const name = cleanTallyControlChars(r[cName] || "");
    if (!name) {
      blankNames++;
      continue;
    }
    const parentGroup = cleanGroupName(r[cParent] || "");
    const baseUnit = cleanUnitName(r[cUnit] || "") || "PCS";
    const additionalUnit = cleanUnitName(r[cAltUnit] || "");
    const hsnCode = (r[cHsn] || "").replace(/\D/g, "").slice(0, 8);
    const gstRaw = String(r[cGst] ?? "").trim().replace(/%/g, "");
    const gstParsed = gstRaw === "" ? Number.NaN : Number(gstRaw);
    const gstRate = Number.isFinite(gstParsed) && gstParsed >= 0 && gstParsed <= 100 ? gstParsed : 18;

    const key = `${name.toUpperCase()}::${baseUnit}`;
    if (seen.has(key)) continue;
    seen.add(key);
    groupSet.add(parentGroup);

    items.push({
      id: `csv-${items.length + 1}`,
      name,
      parentGroup,
      baseUnit,
      additionalUnit: additionalUnit === baseUnit ? "" : additionalUnit,
      hsnCode,
      gstRate,
      sourceRow: i + 1,
    });
  }

  return {
    format: detectedFormat,
    totalRowsScanned: rows.length,
    validNamedItems: items.length,
    skippedBlankNames: blankNames,
    withHsnCount: items.filter((i) => Boolean(i.hsnCode)).length,
    withGstCount: items.filter((i) => Number.isFinite(i.gstRate)).length,
    withAltUnitCount: items.filter((i) => Boolean(i.additionalUnit)).length,
    stockGroups: Array.from(groupSet).sort(),
    recommendationNote:
      detectedFormat === "MASTER_NAME_FIRST_CSV"
        ? `Optimal format: Col 1 ($Name) loaded 100% cleanly (${items.length} unique Tally Stock Items).`
        : `Loaded ${items.length} unique Tally Stock Items with Name, Group & Base Unit.`,
    items,
  };
}

/**
 * Merges multiple uploaded Tally Master catalogs (e.g. Master.xlsx Stock Groups + Tally.xlsx HSN/GST/Units)
 * into one unified high-fidelity Stock Master in memory.
 */
export function mergeTallyMasterCatalogs(
  catalogs: TallyMasterStockCandidate[][]
): TallyMasterStockCandidate[] {
  const byKey = new Map<string, TallyMasterStockCandidate>();
  const byNameOnly = new Map<string, string>();

  const isGenericGroup = (g: string) => !g || /^primary$/i.test(g) || /^not applicable$/i.test(g);

  for (const list of catalogs) {
    for (const item of list) {
      const cleanName = cleanTallyControlChars(item.name);
      if (!cleanName) continue;
      const unit = cleanUnitName(item.baseUnit) || "PCS";
      const exactKey = `${cleanName.toUpperCase()}::${unit}`;
      const fallbackKey = byNameOnly.get(cleanName.toUpperCase());
      const targetKey = byKey.has(exactKey)
        ? exactKey
        : fallbackKey && byKey.has(fallbackKey)
          ? fallbackKey
          : exactKey;

      const prev = byKey.get(targetKey);
      if (!prev) {
        const next: TallyMasterStockCandidate = {
          ...item,
          id: `merged-${byKey.size + 1}`,
          name: cleanName,
          parentGroup: cleanGroupName(item.parentGroup),
          baseUnit: unit,
          additionalUnit: cleanUnitName(item.additionalUnit) === unit ? "" : cleanUnitName(item.additionalUnit),
          hsnCode: (item.hsnCode || "").replace(/\D/g, "").slice(0, 8),
          gstRate: Number.isFinite(item.gstRate) ? item.gstRate : 18,
        };
        byKey.set(exactKey, next);
        if (!byNameOnly.has(cleanName.toUpperCase())) {
          byNameOnly.set(cleanName.toUpperCase(), exactKey);
        }
      } else {
        const nextGroup = cleanGroupName(item.parentGroup);
        const mergedGroup =
          isGenericGroup(prev.parentGroup) && !isGenericGroup(nextGroup)
            ? nextGroup
            : !isGenericGroup(prev.parentGroup) && prev.parentGroup === "Check" && !isGenericGroup(nextGroup) && nextGroup !== "Check"
              ? nextGroup
              : prev.parentGroup;
        const mergedHsn = (item.hsnCode || "").replace(/\D/g, "").slice(0, 8) || prev.hsnCode;
        const mergedAlt = cleanUnitName(item.additionalUnit) || prev.additionalUnit;
        byKey.set(targetKey, {
          ...prev,
          parentGroup: mergedGroup,
          hsnCode: mergedHsn,
          gstRate: item.hsnCode ? item.gstRate : prev.gstRate,
          additionalUnit: mergedAlt === prev.baseUnit ? "" : mergedAlt,
        });
      }
    }
  }

  return Array.from(byKey.values());
}

/**
 * Parses Clean `$Name`-first CSV, `SlNo,$Name,...` CSV, 217-col Tally ODBC (`Transactions.txt`), or Tally XML.
 */
export function parseTallyMasterUploadText(text: string): TallyMasterParseReport {
  const trimmed = (text || "").trim();
  if (!trimmed) {
    return {
      format: "MASTER_NAME_FIRST_CSV",
      totalRowsScanned: 0,
      validNamedItems: 0,
      skippedBlankNames: 0,
      withHsnCount: 0,
      withGstCount: 0,
      withAltUnitCount: 0,
      stockGroups: [],
      recommendationNote: "Empty file.",
      items: [],
    };
  }

  // Reject binary ZIP/.xlsx/BIFF/.pdf payloads so compressed bytes can never poison tabular CSV columns
  if (
    trimmed.startsWith("PK\u0003\u0004") ||
    trimmed.startsWith("%PDF-") ||
    isBinaryCorruptedText(trimmed.slice(0, 4096))
  ) {
    return {
      format: "EXCEL_LIST_OF_ITEMS",
      totalRowsScanned: 0,
      validNamedItems: 0,
      skippedBlankNames: 0,
      withHsnCount: 0,
      withGstCount: 0,
      withAltUnitCount: 0,
      stockGroups: [],
      recommendationNote: "Binary workbook detected — please upload via the Excel (.xlsx/.xlsm) parser.",
      items: [],
    };
  }

  // Format 3: Tally XML with <STOCKITEM> / <LEDGER> / <GODOWN> / <VOUCHERTYPE> / <VOUCHER>
  if (/<(?:STOCKITEM|LEDGER|LEDGERNAME|VOUCHERTYPE|VOUCHERTYPENAME|GODOWN|VOUCHER)\b/i.test(trimmed)) {
    const items: TallyMasterStockCandidate[] = [];
    const seen = new Set<string>();
    const groupSet = new Set<string>();
    const ledgerSet = new Set<string>();
    const godownSet = new Set<string>();
    const vchTypeSet = new Set<string>();
    const rx = /<STOCKITEM\b[^>]*NAME="([^"]+)"[^>]*>([\s\S]*?)<\/STOCKITEM>/gi;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(trimmed)) !== null) {
      const name = cleanTallyControlChars(decodeXmlEntitiesSimple(m[1]));
      if (!name) continue;
      const body = m[2];
      const parentGroup = cleanGroupName(/<PARENT>([^<]*)<\/PARENT>/i.exec(body)?.[1] || "Primary");
      const baseUnit = cleanUnitName(/<BASEUNITS>([^<]*)<\/BASEUNITS>/i.exec(body)?.[1] || "") || "PCS";
      const additionalUnit = cleanUnitName(/<ADDITIONALUNITS>([^<]*)<\/ADDITIONALUNITS>/i.exec(body)?.[1] || "");
      const hsnCode = (/<HSNCODE>([^<]*)<\/HSNCODE>/i.exec(body)?.[1] || "").replace(/\D/g, "").slice(0, 8);
      const igstM = /<GSTRATEDUTYHEAD>IGST<\/GSTRATEDUTYHEAD>[\s\S]{0,120}?<GSTRATE>\s*([0-9.]+)/i.exec(body);
      const gstRate = igstM ? Number(igstM[1]) : 18;
      const key = `${name.toUpperCase()}::${baseUnit}`;
      if (seen.has(key)) continue;
      seen.add(key);
      groupSet.add(parentGroup);
      items.push({
        id: `tally-xml-${items.length + 1}`,
        name,
        parentGroup,
        baseUnit,
        additionalUnit: additionalUnit === baseUnit ? "" : additionalUnit,
        hsnCode,
        gstRate: Number.isFinite(gstRate) ? gstRate : 18,
      });
    }
    for (const lm of trimmed.matchAll(/<LEDGER\b[^>]*NAME="([^"]+)"/gi)) {
      const nm = cleanTallyControlChars(decodeXmlEntitiesSimple(lm[1]));
      if (nm) ledgerSet.add(nm);
    }
    for (const lnm of trimmed.matchAll(/<LEDGERNAME>([^<]+)<\/LEDGERNAME>/gi)) {
      const nm = cleanTallyControlChars(decodeXmlEntitiesSimple(lnm[1]));
      if (nm) ledgerSet.add(nm);
    }
    for (const gm of trimmed.matchAll(/<GODOWN\b[^>]*NAME="([^"]+)"/gi)) {
      const nm = cleanTallyControlChars(decodeXmlEntitiesSimple(gm[1]));
      if (nm) godownSet.add(nm);
    }
    for (const gnm of trimmed.matchAll(/<GODOWNNAME>([^<]+)<\/GODOWNNAME>/gi)) {
      const nm = cleanTallyControlChars(decodeXmlEntitiesSimple(gnm[1]));
      if (nm) godownSet.add(nm);
    }
    for (const vm of trimmed.matchAll(/<VOUCHERTYPE\b[^>]*NAME="([^"]+)"/gi)) {
      const nm = cleanTallyControlChars(decodeXmlEntitiesSimple(vm[1]));
      if (nm) vchTypeSet.add(nm);
    }
    for (const vnm of trimmed.matchAll(/<VOUCHERTYPENAME>([^<]+)<\/VOUCHERTYPENAME>/gi)) {
      const nm = cleanTallyControlChars(decodeXmlEntitiesSimple(vnm[1]));
      if (nm) vchTypeSet.add(nm);
    }
    const ledgerList = Array.from(ledgerSet).sort();
    const godownList = Array.from(godownSet).sort();
    const vchTypeList = Array.from(vchTypeSet).sort();
    return {
      format: "TALLY_XML_STOCKITEM",
      totalRowsScanned: items.length || ledgerList.length,
      validNamedItems: items.length,
      skippedBlankNames: 0,
      withHsnCount: items.filter((i) => Boolean(i.hsnCode)).length,
      withGstCount: items.length,
      withAltUnitCount: items.filter((i) => Boolean(i.additionalUnit)).length,
      stockGroups: Array.from(groupSet).sort(),
      ledgers: ledgerList,
      godowns: godownList,
      voucherTypes: vchTypeList,
      recommendationNote:
        items.length > 0
          ? `Parsed ${items.length} <STOCKITEM> & ${ledgerList.length} <LEDGER> records from Tally XML.`
          : `Parsed ${ledgerList.length} Tally <LEDGER> masters directly from XML.`,
      items,
    };
  }

  // Tabular CSV / TSV / 217-col ODBC export
  return parseTallyMasterSheetRows(parseRfcCsvRecords(trimmed));
}

/**
 * Matches BOE/Invoice lines against Tally Master candidates prioritizing:
 *   1. Exact / canonical Name + compatible Base Unit (prevents unit conflict like PCS vs KGS)
 *   2. Token + fuzzy string similarity (tolerating historical HSN changes across dates!)
 *   3. Returns top 5 alternatives so operator can verify in 1 click.
 */
export function matchBoeLinesToTallyMaster(
  lines: Array<{ itemName: string; hsnCode?: string; unit?: string }>,
  masterCatalog: TallyMasterStockCandidate[],
  thresholdPct = 70
): TallyStockMatchResult[] {
  if (masterCatalog.length === 0) {
    return lines.map(() => ({
      matchedCandidate: null,
      matchedName: "",
      confidence: 0,
      matchType: "NEW_ITEM",
      createNewInXml: true,
      hsnChangedFromMaster: false,
      reason: "Upload Tally Master (.csv/.txt/.xml) to match existing items",
      alternatives: [],
    }));
  }

  // Pre-build lookup maps for instant exact, stripped, token, and same-HSN matches across 6,200+ items
  const exactByUpper = new Map<string, TallyMasterStockCandidate[]>();
  const strippedByKey = new Map<string, TallyMasterStockCandidate[]>();
  const tokenIndex = new Map<string, TallyMasterStockCandidate[]>();
  const byHsnExact = new Map<string, TallyMasterStockCandidate[]>();
  const byHsn6 = new Map<string, TallyMasterStockCandidate[]>();

  for (const cand of masterCatalog) {
    const up = cand.name.trim().toUpperCase();
    const arrE = exactByUpper.get(up) || [];
    arrE.push(cand);
    exactByUpper.set(up, arrE);

    const candHsn = (cand.hsnCode || "").replace(/\D/g, "");
    if (candHsn.length >= 4) {
      const arrH = byHsnExact.get(candHsn) || [];
      arrH.push(cand);
      byHsnExact.set(candHsn, arrH);
    }
    if (candHsn.length >= 6) {
      const h6 = candHsn.slice(0, 6);
      const arrH6 = byHsn6.get(h6) || [];
      arrH6.push(cand);
      byHsn6.set(h6, arrH6);
    }

    const sem = normalizeItemForSemanticMatch(cand.name);
    if (sem.strippedBase) {
      const arrS = strippedByKey.get(sem.strippedBase) || [];
      arrS.push(cand);
      strippedByKey.set(sem.strippedBase, arrS);
    }
    for (const tok of sem.tokens) {
      if (tok.length < 3) continue;
      const arrT = tokenIndex.get(tok) || [];
      if (arrT.length < 180) {
        arrT.push(cand);
        tokenIndex.set(tok, arrT);
      }
    }
  }

  return lines.map((line) => {
    const rawName = (line.itemName || "").trim();
    const boeUnit = normalizeUnitSymbol(line.unit || "PCS");
    const boeHsn = (line.hsnCode || "").replace(/\D/g, "");
    const qUp = rawName.toUpperCase();
    const qSem = normalizeItemForSemanticMatch(rawName);
    const qNorm = normalizeSearchText(canonicalizeUnderscoreItemName(rawName));

    // Step 1: Direct Exact Match ONLY wins unconditionally if unit is also compatible!
    // Otherwise let Step 2 check unit-specific variants (e.g. ALUMINIUM PROFILE_ in KGS vs PCS).
    const exactPool = exactByUpper.get(qUp);
    const exactWithUnit = exactPool?.find(
      (c) => c.baseUnit === boeUnit || c.additionalUnit === boeUnit
    );
    const strippedPool = qSem.strippedBase ? strippedByKey.get(qSem.strippedBase) : undefined;
    const strippedWithUnit = strippedPool?.find(
      (c) => c.baseUnit === boeUnit || c.additionalUnit === boeUnit
    );

    if (exactWithUnit) {
      const hsnChanged = Boolean(
        boeHsn.length >= 4 && exactWithUnit.hsnCode.length >= 4 && exactWithUnit.hsnCode.slice(0, 6) !== boeHsn.slice(0, 6)
      );
      return {
        matchedCandidate: exactWithUnit,
        matchedName: exactWithUnit.name,
        confidence: 100,
        matchType: "EXACT_MASTER",
        createNewInXml: false,
        hsnChangedFromMaster: hsnChanged,
        reason: hsnChanged
          ? `Exact Name + ${exactWithUnit.baseUnit} match (reuses Tally item; BOE HSN ${boeHsn} updates dated HSN ${exactWithUnit.hsnCode})`
          : `Exact Tally Master match (${exactWithUnit.baseUnit})`,
        alternatives: (strippedPool || exactPool || []).slice(0, 5).map((c) => ({
          name: c.name,
          baseUnit: c.baseUnit,
          hsnCode: c.hsnCode,
          parentGroup: c.parentGroup,
          score: c.id === exactWithUnit.id ? 100 : 94,
        })),
      };
    }

    if (strippedWithUnit) {
      const hsnChanged = Boolean(
        boeHsn.length >= 4 && strippedWithUnit.hsnCode.length >= 4 && strippedWithUnit.hsnCode.slice(0, 6) !== boeHsn.slice(0, 6)
      );
      return {
        matchedCandidate: strippedWithUnit,
        matchedName: strippedWithUnit.name,
        confidence: 98,
        matchType: "UNIT_CANONICAL_MATCH",
        createNewInXml: false,
        hsnChangedFromMaster: hsnChanged,
        reason: `Unit-compatible Tally variant "${strippedWithUnit.name}" (${strippedWithUnit.baseUnit}) — avoids unit mismatch & duplicates`,
        alternatives: (strippedPool || []).slice(0, 5).map((c) => ({
          name: c.name,
          baseUnit: c.baseUnit,
          hsnCode: c.hsnCode,
          parentGroup: c.parentGroup,
          score: c.baseUnit === boeUnit ? 98 : 90,
        })),
      };
    }

    // Step 2 fallback: exact or canonical match even if unit differs
    if (exactPool?.[0] || strippedPool?.[0]) {
      const best = exactPool?.[0] || strippedPool![0];
      const hsnChanged = Boolean(
        boeHsn.length >= 4 && best.hsnCode.length >= 4 && best.hsnCode.slice(0, 6) !== boeHsn.slice(0, 6)
      );
      return {
        matchedCandidate: best,
        matchedName: best.name,
        confidence: exactPool?.[0] ? 95 : 91,
        matchType: exactPool?.[0] ? "EXACT_MASTER" : "UNIT_CANONICAL_MATCH",
        createNewInXml: false,
        hsnChangedFromMaster: hsnChanged,
        reason: `Matched base name "${best.name}" (Master unit ${best.baseUnit} vs BOE ${boeUnit})`,
        alternatives: (strippedPool || exactPool || []).slice(0, 5).map((c) => ({
          name: c.name,
          baseUnit: c.baseUnit,
          hsnCode: c.hsnCode,
          parentGroup: c.parentGroup,
          score: 91,
        })),
      };
    }

    // Step 3: Narrow candidate pool via token inverted index + same-HSN candidates
    const shortlistMap = new Map<string, TallyMasterStockCandidate>();
    for (const tok of qSem.tokens) {
      const hits = tokenIndex.get(tok);
      if (!hits) continue;
      for (const h of hits) shortlistMap.set(h.id, h);
    }
    const exactHsnHits = boeHsn.length >= 4 ? byHsnExact.get(boeHsn) || [] : [];
    const hsn6Hits = boeHsn.length >= 6 ? byHsn6.get(boeHsn.slice(0, 6)) || [] : [];
    for (const h of exactHsnHits) shortlistMap.set(h.id, h);
    for (const h of hsn6Hits) shortlistMap.set(h.id, h);

    const pool =
      shortlistMap.size > 0
        ? Array.from(shortlistMap.values())
        : masterCatalog.slice(0, Math.min(masterCatalog.length, 400));

    const qTokenSet = new Set(qSem.tokens);
    const scored = pool.map((cand) => {
      const cSem = normalizeItemForSemanticMatch(cand.name);
      const fuzzyRaw = scoreFuzzyMatch(qSem.strippedBase || qNorm, [cSem.strippedBase || cand.name, cand.name]);
      let score = Math.min(82, Math.round((fuzzyRaw / 1040) * 82));

      let inter = 0;
      for (const t of qTokenSet) {
        if (cSem.tokens.includes(t)) inter++;
      }
      if (qTokenSet.size > 0 && cSem.tokens.length > 0) {
        const jaccard = inter / Math.max(qTokenSet.size, cSem.tokens.length);
        if (jaccard >= 0.8) score = Math.max(score, 88);
        else if (jaccard >= 0.55) score = Math.max(score, 76);
      }

      // Compatible Base Unit boost (+6), mismatch penalty (-5)
      const unitCompatible = cand.baseUnit === boeUnit || cand.additionalUnit === boeUnit;
      if (unitCompatible) score = Math.min(96, score + 6);
      else score = Math.max(0, score - 5);

      const exactHsnSame = Boolean(boeHsn.length >= 6 && cand.hsnCode === boeHsn);
      const hsn6Same = Boolean(boeHsn.length >= 6 && cand.hsnCode.slice(0, 6) === boeHsn.slice(0, 6));
      if (exactHsnSame && score >= 40) score = Math.min(97, score + 10);
      else if (hsn6Same && score >= 45) score = Math.min(95, score + 5);

      return { cand, score, inter, unitCompatible, exactHsnSame, hsn6Same };
    });

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if (Number(b.exactHsnSame) !== Number(a.exactHsnSame)) return Number(b.exactHsnSame) - Number(a.exactHsnSame);
      if (Number(b.unitCompatible) !== Number(a.unitCompatible)) return Number(b.unitCompatible) - Number(a.unitCompatible);
      return a.cand.name.length - b.cand.name.length;
    });
    const top = scored[0];
    const alts = scored.slice(0, 5).map((s) => ({
      name: s.cand.name,
      baseUnit: s.cand.baseUnit,
      hsnCode: s.cand.hsnCode,
      parentGroup: s.cand.parentGroup,
      score: s.score,
    }));

    if (top && top.score >= thresholdPct) {
      const hsnChanged = Boolean(
        boeHsn.length >= 4 && top.cand.hsnCode.length >= 4 && top.cand.hsnCode.slice(0, 6) !== boeHsn.slice(0, 6)
      );
      return {
        matchedCandidate: top.cand,
        matchedName: top.cand.name,
        confidence: top.score,
        matchType: "FUZZY_MATCH",
        createNewInXml: false,
        hsnChangedFromMaster: hsnChanged,
        reason: hsnChanged
          ? `Fuzzy ${top.score}% (${top.cand.baseUnit}) — reuses Tally item; applies BOE HSN ${boeHsn} (was ${top.cand.hsnCode})`
          : `Fuzzy ${top.score}% match (${top.cand.baseUnit}) — reuses existing Tally StockItem`,
        alternatives: alts,
      };
    }

    // Rule 1 (User explicit rule): In the same HSN, if any existing Tally item can represent this line, DO NOT create a new item!
    const exactHsnCompat = scored.find((s) => s.exactHsnSame && s.unitCompatible);
    const hsn6SemanticCompat = scored.find((s) => s.hsn6Same && s.unitCompatible && (s.inter >= 1 || s.score >= 45));
    const hsnRep = exactHsnCompat || hsn6SemanticCompat;
    if (hsnRep) {
      return {
        matchedCandidate: hsnRep.cand,
        matchedName: hsnRep.cand.name,
        confidence: Math.max(exactHsnCompat ? 78 : 74, hsnRep.score),
        matchType: "HSN_REPRESENTATIVE",
        createNewInXml: false,
        hsnChangedFromMaster: false,
        reason: exactHsnCompat
          ? `Same HSN ${boeHsn} representative "${hsnRep.cand.name}" (${hsnRep.cand.baseUnit}) — no new StockItem created`
          : `Same HSN heading ${boeHsn.slice(0, 6)} representative "${hsnRep.cand.name}" (${hsnRep.cand.baseUnit}) — reused`,
        alternatives: alts,
      };
    }

    return {
      matchedCandidate: top?.cand ?? null,
      matchedName: rawName,
      confidence: top?.score ?? 0,
      matchType: "NEW_ITEM",
      createNewInXml: true,
      hsnChangedFromMaster: false,
      reason: `No matching StockItem or same-HSN (${boeHsn || "N/A"}) representative in Master — will create <STOCKITEM> in Master XML`,
      alternatives: alts,
    };
  });
}

function escXml(v: unknown): string {
  return stripIllegalXmlChars(String(v ?? ""))
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function isoToYmd(iso: string): string {
  const m = (iso || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return "20260401";
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1900 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > 31) return "20260401";
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return "20260401";
  return `${m[1]}${m[2]}${m[3]}`;
}

function fmtSym(code: string): string {
  const c = (code || "USD").trim().toUpperCase();
  switch (c) {
    case "USD":
    case "AUD":
    case "CAD":
    case "SGD":
    case "HKD":
      return c === "USD" ? "$" : c;
    case "EUR":
      return "€";
    case "GBP":
      return "£";
    case "CNY":
    case "JPY":
      return "¥";
    case "INR":
      return "₹";
    default:
      return c || "$";
  }
}

export interface TallyXmlPurchaseLineInput {
  productName: string;
  productDesc: string;
  hsnCode: string;
  quantity: number;
  qtyUnit: string;
  altQty?: number;
  altUnit?: string;
  altDenominator?: number;
  altConversion?: number;
  rateForex?: number;
  amountForex?: number;
  basicAmountInr: number;
  assessableValueInr: number;
  bcdAmountInr: number;
  swsAmountInr: number;
  caidcAmountInr?: number;
  otherCustomDutyInr?: number;
  taxableAmount: number;
  igstRate: number;
  godownName?: string;
  createNewStockItem?: boolean;
  stockGroupParent?: string;
}

export interface TallySampleVoucherTemplate {
  sourceFileName: string;
  parsedAtIso: string;
  companyName: string;
  voucherTypeName: string;
  numberingStyle: string;
  buyerName: string;
  buyerGstin: string;
  buyerState: string;
  buyerPincode: string;
  purchaseLedgerName: string;
  igstLedgerPrefix: string;
  igstLedgersByRate: Record<string, string>;
  bcdLedgerName: string;
  swsLedgerName: string;
  otherCustomDutyLedgerName: string;
  dutyPayableLedgerName: string;
  godownName: string;
  unitStyleMap: Record<string, string>;
  usesForexAmounts: boolean;
  baseCurrencySymbol: string;
  baseCurrencyName?: string;
  foreignCurrencySymbol?: string;
  detectedCurrencyCode?: string;
  foreignCurrencyFormalName?: string;
  sampleRateExample?: string;
  sampleAmountExample?: string;
  dutyUsesAddlAllocType: boolean;
  includeBillAllocations: boolean;
  vatDutyPaid: boolean;
  detectedLedgersSummary: string[];
  allLedgerNames?: string[];
  partyLedgerNames?: string[];
  voucherTypes?: string[];
}

function decodeXmlEntitiesSimple(s: string): string {
  return String(s ?? "")
    .replace(/&#4;/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">");
}

function parseTemplateInrAmount(raw: string): number {
  const s = decodeXmlEntitiesSimple(raw).trim();
  if (!s) return 0;
  if (s.includes("=")) {
    const rhs = s.split("=").pop() || "";
    const num = Number(rhs.replace(/[^0-9.-]/g, ""));
    return Number.isFinite(num) ? num : 0;
  }
  const num = Number(s.replace(/[^0-9.-]/g, ""));
  return Number.isFinite(num) ? num : 0;
}

/**
 * Parses any exported Tally Purchase XML file (e.g. `Sample_Purchase_Import.xml` or `Transactions.xml` excerpt)
 * to extract the exact ledger naming conventions, unit casing, allocation style, and voucher headers
 * used by that company in TallyPrime.
 */
export function parseTallySampleVoucherXml(
  xmlText: string,
  sourceFileName = "sample_purchase.xml"
): TallySampleVoucherTemplate | null {
  const raw = String(xmlText ?? "");
  if (!raw.trim() || isBinaryCorruptedText(raw.slice(0, 4096))) return null;

  const vchMatches = [...raw.matchAll(/<VOUCHER\b([^>]*)>([\s\S]*?)<\/VOUCHER>/gi)];
  if (vchMatches.length === 0) return null;

  const tagVal = (block: string, tag: string) =>
    cleanTallyControlChars(
      decodeXmlEntitiesSimple(
        block.match(new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i"))?.[1] || ""
      )
    );

  // Prefer the newest Purchase voucher (with Bill of Entry if present)
  const purchaseVchs = vchMatches.filter(
    (m) => /VCHTYPE="Purchase"/i.test(m[1]) || /<VOUCHERTYPENAME>\s*Purchase\s*<\/VOUCHERTYPENAME>/i.test(m[2])
  );
  const pickNewestVoucher = (list: RegExpMatchArray[]) => {
    if (list.length === 0) return undefined;
    let best = list[list.length - 1];
    let bestDate = tagVal(best[2], "DATE");
    for (const m of list) {
      const d = tagVal(m[2], "DATE");
      if (d && d >= bestDate) {
        best = m;
        bestDate = d;
      }
    }
    return best;
  };
  const purchaseWithBoe = purchaseVchs.filter((m) => /<BILLOFENTRYNO>/i.test(m[2]));
  const chosen =
    pickNewestVoucher(purchaseWithBoe) ||
    pickNewestVoucher(purchaseVchs) ||
    vchMatches[vchMatches.length - 1];
  const vchAttrs = chosen[1] || "";
  const vchBody = chosen[2] || "";

  const companyName = normalizeSingleLine(
    tagVal(raw, "SVCURRENTCOMPANY") || tagVal(raw, "REMOTECMPNAME") || tagVal(vchBody, "BASICBUYERNAME")
  );
  const voucherTypeName =
    cleanTallyControlChars(
      decodeXmlEntitiesSimple(vchAttrs.match(/VCHTYPE="([^"]+)"/i)?.[1] || "")
    ) ||
    tagVal(vchBody, "VOUCHERTYPENAME") ||
    "Purchase";
  const numberingStyle = tagVal(vchBody, "NUMBERINGSTYLE") || "Manual";
  const buyerName = normalizeSingleLine(tagVal(vchBody, "BASICBUYERNAME") || tagVal(vchBody, "CONSIGNEEMAILINGNAME"));
  const buyerGstin = cleanTallyControlChars(tagVal(vchBody, "CMPGSTIN") || tagVal(vchBody, "CONSIGNEEGSTIN")).toUpperCase();
  const buyerState = normalizeSingleLine(tagVal(vchBody, "CMPGSTSTATE") || tagVal(vchBody, "CONSIGNEESTATENAME"));
  const buyerPincode = cleanTallyControlChars(tagVal(vchBody, "CONSIGNEEPINCODE"));
  const vatDutyPaid = !/^No$/i.test(tagVal(vchBody, "ISVATDUTYPAID") || "Yes");

  // Extract Inventory allocations: Purchase ledger, Godown, Unit casing, Currency symbol style
  let purchaseLedgerName = "";
  let godownName = "";
  let usesForexAmounts = false;
  let baseCurrencySymbol = "?";
  let baseCurrencyName = "INR";
  let foreignCurrencySymbol = "$";
  let detectedCurrencyCode = "USD";
  let foreignCurrencyFormalName = "USD";
  let sampleRateExample = "";
  let sampleAmountExample = "";
  const unitStyleMap: Record<string, string> = {};

  const symToCode = (sym: string): string => {
    const clean = (sym || "").trim();
    if (clean === "€") return "EUR";
    if (clean === "£") return "GBP";
    if (clean === "¥") return "CNY";
    if (clean === "$") return "USD";
    if (/^[A-Za-z]{2,4}$/.test(clean)) return clean.toUpperCase();
    return "USD";
  };

  // Inspect explicit <CURRENCY NAME="..."> definitions if present in exported Tally XML
  for (const cm of raw.matchAll(/<CURRENCY\b[^>]*NAME="([^"]+)"[^>]*>([\s\S]*?)<\/CURRENCY>/gi)) {
    const cSym = cleanTallyControlChars(decodeXmlEntitiesSimple(cm[1]));
    const cBody = cm[2] || "";
    const mail = cleanTallyControlChars(tagVal(cBody, "MAILINGNAME") || tagVal(cBody, "EXPANDEDSYMBOL")).toUpperCase();
    if (!cSym) continue;
    if (mail === "INR" || mail === "RS" || cSym === "?" || cSym === "₹") {
      baseCurrencySymbol = cSym;
      if (mail) baseCurrencyName = mail;
    } else {
      foreignCurrencySymbol = cSym;
      foreignCurrencyFormalName = mail === "UDS" ? "USD" : mail || symToCode(cSym);
      detectedCurrencyCode = /^[A-Z]{3}$/.test(foreignCurrencyFormalName) ? foreignCurrencyFormalName : symToCode(cSym);
      usesForexAmounts = true;
    }
  }

  const scanVchs = [
    chosen,
    ...(purchaseVchs.length > 0 ? purchaseVchs : vchMatches).filter((m) => m !== chosen),
  ];

  // Extract Inventory allocations across scanned Purchase vouchers
  for (const vm of scanVchs) {
    const invList = [
      ...vm[2].matchAll(/<ALLINVENTORYENTRIES\.LIST>([\s\S]*?)<\/ALLINVENTORYENTRIES\.LIST>/gi),
    ].map((m) => m[1]);
    for (const inv of invList) {
      if (!purchaseLedgerName) {
        const acctBlock =
          inv.match(/<ACCOUNTINGALLOCATIONS\.LIST>([\s\S]*?)<\/ACCOUNTINGALLOCATIONS\.LIST>/i)?.[1] || "";
        const pl = tagVal(acctBlock, "LEDGERNAME");
        if (pl) purchaseLedgerName = pl;
      }
      if (!godownName) {
        const gd = tagVal(inv, "GODOWNNAME");
        if (gd) godownName = gd;
      }
      const qtyRaw = tagVal(inv, "ACTUALQTY") || tagVal(inv, "BILLEDQTY");
      for (const um of qtyRaw.matchAll(/\b([A-Za-z]{2,8})\b/g)) {
        const tok = um[1];
        if (!unitStyleMap[tok.toUpperCase()]) unitStyleMap[tok.toUpperCase()] = tok;
      }
      const invRate = tagVal(inv, "RATE");
      if (!sampleRateExample && invRate) sampleRateExample = invRate;
      const invAmt = tagVal(inv, "AMOUNT");
      if (!sampleAmountExample && invAmt) sampleAmountExample = invAmt;
      if (!usesForexAmounts && invAmt.includes("@") && invAmt.includes("=")) {
        usesForexAmounts = true;
        const lhsSymM = invAmt.match(/-?\d[\d.,]*\s*([^\d\s@]{1,4})\s*@/);
        if (lhsSymM && lhsSymM[1]) {
          foreignCurrencySymbol = lhsSymM[1].trim();
          detectedCurrencyCode = symToCode(foreignCurrencySymbol);
          if (!foreignCurrencyFormalName || foreignCurrencyFormalName === "USD") {
            foreignCurrencyFormalName = detectedCurrencyCode;
          }
        }
        const rhsSymM = invAmt.match(/=\s*-?\s*([^\d\s.-]{1,3})/);
        if (rhsSymM && rhsSymM[1]) baseCurrencySymbol = rhsSymM[1];
      }
    }
  }

  // Extract Ledger entries across ALL scanned Purchase vouchers: IGST slabs, BCD, SWS, Duty Payable, Parties
  let bcdLedgerName = "";
  let swsLedgerName = "";
  let otherCustomDutyLedgerName = "";
  let dutyPayableLedgerName = "";
  let dutyUsesAddlAllocType = false;
  let includeBillAllocations = true;
  let billAllocChecked = false;
  const igstLedgersByRate: Record<string, string> = {};
  const igstRateScore: Record<string, number> = {};
  let igstLedgerPrefix = "";
  const detectedLedgersSummary: string[] = [];
  const partyLedgersSet = new Set<string>();

  const igstNamePriority = (name: string): number => {
    const low = name.toLowerCase();
    if (/^input\s*igst\b/.test(low)) return 4;
    if (/\binput\b.*\bi\s*gst(?:\b|\d|%)/.test(low)) return 3;
    if (/\bi\s*gst(?:\b|\d|%)/.test(low) && !/\b(credit|rcm|rev|adj)\b/.test(low)) return 2;
    return 1;
  };

  if (purchaseLedgerName) detectedLedgersSummary.push(`Purchase: ${purchaseLedgerName}`);

  for (const vm of scanVchs) {
    const vParty = tagVal(vm[2], "PARTYLEDGERNAME") || tagVal(vm[2], "PARTYNAME");
    if (vParty) partyLedgersSet.add(vParty);
    const vLeBlocks = [...vm[2].matchAll(/<LEDGERENTRIES\.LIST>([\s\S]*?)<\/LEDGERENTRIES\.LIST>/gi)].map(
      (m) => m[1]
    );
    for (const le of vLeBlocks) {
      const ledgerName = tagVal(le, "LEDGERNAME");
      if (!ledgerName) continue;
      const isParty = /^Yes$/i.test(tagVal(le, "ISPARTYLEDGER"));
      const amtNum = parseTemplateInrAmount(tagVal(le, "AMOUNT"));
      const rateTaxRaw = tagVal(le, "RATEOFINVOICETAX");
      const hasAddl = /<ADDLALLOCTYPE>\s*[^<]+<\/ADDLALLOCTYPE>/i.test(le);

      if (isParty) {
        partyLedgersSet.add(ledgerName);
        if (!billAllocChecked) {
          const billBlock = le.match(/<BILLALLOCATIONS\.LIST>([\s\S]*?)<\/BILLALLOCATIONS\.LIST>/i)?.[1] || "";
          includeBillAllocations = /<BILLTYPE>/i.test(billBlock);
          billAllocChecked = true;
        }
        const partyAmtRaw = tagVal(le, "AMOUNT");
        if (!sampleAmountExample && partyAmtRaw) sampleAmountExample = partyAmtRaw;
        if (!usesForexAmounts && partyAmtRaw.includes("@") && partyAmtRaw.includes("=")) {
          usesForexAmounts = true;
          const lhsSymM = partyAmtRaw.match(/-?\d[\d.,]*\s*([^\d\s@]{1,4})\s*@/);
          if (lhsSymM && lhsSymM[1]) {
            foreignCurrencySymbol = lhsSymM[1].trim();
            detectedCurrencyCode = symToCode(foreignCurrencySymbol);
          }
          const rhsSymM = partyAmtRaw.match(/=\s*-?\s*([^\d\s.-]{1,3})/);
          if (rhsSymM && rhsSymM[1]) baseCurrencySymbol = rhsSymM[1];
        }
        continue;
      }

      if (/\bi\s*gst(?:\b|\d|%)/i.test(ledgerName) || Boolean(rateTaxRaw)) {
        const rateFromName = ledgerName.match(/(\d+(?:\.\d+)?)\s*%/)?.[1];
        const rateNum = Number(rateTaxRaw || rateFromName || 0);
        const prio = igstNamePriority(ledgerName);
        if (rateNum > 0) {
          const key = String(rateNum);
          if (!igstLedgersByRate[key] || prio > (igstRateScore[key] || 0)) {
            igstLedgersByRate[key] = ledgerName;
            igstRateScore[key] = prio;
          }
        }
        if (!igstLedgerPrefix && prio >= 2) {
          const prefix = ledgerName.replace(/\s*\d+(?:\.\d+)?\s*%.*$/, "").trim();
          if (prefix) igstLedgerPrefix = prefix;
        }
        continue;
      }

      if (amtNum > 0 && !/round\s*off/i.test(ledgerName)) {
        if (!dutyPayableLedgerName || /duty|payable/i.test(ledgerName)) {
          dutyPayableLedgerName = ledgerName;
        }
        if (!detectedLedgersSummary.includes(`Payable: ${ledgerName}`)) {
          detectedLedgersSummary.push(`Payable: ${ledgerName}`);
        }
        continue;
      }

      if (amtNum < 0) {
        if (hasAddl) dutyUsesAddlAllocType = true;
        if (/\bbcd\b|basic\s*custom/i.test(ledgerName)) {
          if (!bcdLedgerName) bcdLedgerName = ledgerName;
        } else if (/\bsws\b|social\s*welfare/i.test(ledgerName)) {
          if (!swsLedgerName) swsLedgerName = ledgerName;
        } else if (!/round\s*off|fine/i.test(ledgerName) && !otherCustomDutyLedgerName) {
          otherCustomDutyLedgerName = ledgerName;
        }
        if (!detectedLedgersSummary.includes(`Duty: ${ledgerName}`)) {
          detectedLedgersSummary.push(`Duty: ${ledgerName}`);
        }
      }
    }
  }

  for (const [, igstName] of Object.entries(igstLedgersByRate).sort((a, b) => Number(a[0]) - Number(b[0]))) {
    if (!detectedLedgersSummary.includes(`Tax: ${igstName}`)) {
      detectedLedgersSummary.push(`Tax: ${igstName}`);
    }
  }
  if (!igstLedgerPrefix) {
    const firstIgst = Object.values(igstLedgersByRate)[0];
    if (firstIgst) igstLedgerPrefix = firstIgst.replace(/\s*\d+(?:\.\d+)?\s*%.*$/, "").trim();
  }

  const allLedgersSet = new Set<string>();
  const vchTypesSet = new Set<string>();
  for (const lm of raw.matchAll(/<LEDGER\b[^>]*NAME="([^"]+)"/gi)) {
    const nm = cleanTallyControlChars(decodeXmlEntitiesSimple(lm[1]));
    if (nm) allLedgersSet.add(nm);
  }
  for (const lnm of raw.matchAll(/<LEDGERNAME>([^<]+)<\/LEDGERNAME>/gi)) {
    const nm = cleanTallyControlChars(decodeXmlEntitiesSimple(lnm[1]));
    if (nm) allLedgersSet.add(nm);
  }
  if (voucherTypeName) vchTypesSet.add(voucherTypeName);
  for (const vm of raw.matchAll(/<VOUCHERTYPE\b[^>]*NAME="([^"]+)"/gi)) {
    const nm = cleanTallyControlChars(decodeXmlEntitiesSimple(vm[1]));
    if (nm) vchTypesSet.add(nm);
  }

  return {
    sourceFileName,
    parsedAtIso: new Date().toISOString(),
    companyName,
    voucherTypeName,
    numberingStyle,
    buyerName,
    buyerGstin,
    buyerState,
    buyerPincode,
    purchaseLedgerName: purchaseLedgerName || "IMPORT PURCHASE",
    igstLedgerPrefix: igstLedgerPrefix || "INPUT IGST",
    igstLedgersByRate,
    bcdLedgerName: bcdLedgerName || "BCD",
    swsLedgerName: swsLedgerName || "SWS",
    otherCustomDutyLedgerName: otherCustomDutyLedgerName || "CUSTOM DUTY OTHER",
    dutyPayableLedgerName: dutyPayableLedgerName || "DUTY PAYABLE",
    godownName: godownName || "Main Location",
    unitStyleMap,
    usesForexAmounts,
    baseCurrencySymbol,
    baseCurrencyName,
    foreignCurrencySymbol: usesForexAmounts ? foreignCurrencySymbol : undefined,
    detectedCurrencyCode: usesForexAmounts ? detectedCurrencyCode : "INR",
    foreignCurrencyFormalName: usesForexAmounts ? foreignCurrencyFormalName : undefined,
    sampleRateExample,
    sampleAmountExample,
    dutyUsesAddlAllocType,
    includeBillAllocations,
    vatDutyPaid,
    detectedLedgersSummary,
    allLedgerNames: Array.from(allLedgersSet).sort(),
    partyLedgerNames: Array.from(partyLedgersSet).sort(),
    voucherTypes: Array.from(vchTypesSet).sort(),
  };
}

/**
 * Matches an extracted supplier/party name from an invoice or BOE against known Tally Ledger names
 * (e.g. from DayBook.xml or Tally Master XML) so small typos or truncations (e.g. "INDUTRY" vs "INDUSTRY")
 * are surfaced cleanly for one-click selection.
 */
export function matchTallyPartyLedgerName(
  extractedName: string,
  knownPartyLedgers: string[],
  fallbackAllLedgers: string[] = []
): {
  exactMatch: string | null;
  bestSuggestion: string | null;
  score: number;
  candidates: Array<{ name: string; score: number }>;
} {
  const pool = Array.from(
    new Set(
      [...knownPartyLedgers, ...fallbackAllLedgers]
        .map((s) => s.trim())
        .filter((s) => s.length >= 2)
    )
  );
  const targetRaw = (extractedName || "").trim();
  if (!targetRaw || pool.length === 0) {
    return { exactMatch: null, bestSuggestion: null, score: 0, candidates: [] };
  }
  const exact = pool.find((p) => p.toLowerCase() === targetRaw.toLowerCase());
  if (exact) {
    return { exactMatch: exact, bestSuggestion: exact, score: 100, candidates: [{ name: exact, score: 100 }] };
  }

  const normalizeCorp = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\b(co|ltd|limited|inc|corp|llc|pvt|private|company|impex|traders)\b/g, " ")
      .replace(/\s+/g, " ")
      .trim();

  const bigrams = (s: string) => {
    const clean = s.replace(/\s+/g, "");
    const out: string[] = [];
    for (let i = 0; i < clean.length - 1; i++) out.push(clean.slice(i, i + 2));
    return out;
  };
  const diceScore = (a: string, b: string) => {
    if (!a || !b) return 0;
    if (a === b) return 1;
    const ba = bigrams(a);
    const bb = bigrams(b);
    if (ba.length === 0 || bb.length === 0) return 0;
    const map = new Map<string, number>();
    for (const g of ba) map.set(g, (map.get(g) || 0) + 1);
    let hit = 0;
    for (const g of bb) {
      const cnt = map.get(g) || 0;
      if (cnt > 0) {
        hit++;
        map.set(g, cnt - 1);
      }
    }
    return (2 * hit) / (ba.length + bb.length);
  };

  const tNorm = normalizeCorp(targetRaw) || targetRaw.toLowerCase();
  const tTokens = new Set(tNorm.split(" ").filter((t) => t.length >= 2));
  const partySet = new Set(knownPartyLedgers.map((x) => x.toLowerCase()));

  const scored = pool
    .filter((name) => !/\b(?:i\s*gst|c\s*gst|s\s*gst|ut\s*gst|bcd|sws|duty\s*payable|import\s*purchase|round\s*off)\b/i.test(name))
    .map((name) => {
      const cNorm = normalizeCorp(name) || name.toLowerCase();
      const cTokens = new Set(cNorm.split(" ").filter((t) => t.length >= 2));
      let tokenOverlap = 0;
      if (tTokens.size > 0 && cTokens.size > 0) {
        let matched = 0;
        for (const t of tTokens) {
          if (cTokens.has(t)) matched++;
        }
        tokenOverlap = (2 * matched) / (tTokens.size + cTokens.size);
      }
      const charDice = diceScore(tNorm, cNorm);
      const isKnownPartyBonus = partySet.has(name.toLowerCase()) ? 0.04 : 0;
      const pct = Math.min(99, Math.round((tokenOverlap * 0.45 + charDice * 0.55 + isKnownPartyBonus) * 100));
      return { name, score: pct };
    })
    .filter((c) => c.score >= 45)
    .sort((a, b) => b.score - a.score)
    .slice(0, 6);

  const top = scored[0] || null;
  return {
    exactMatch: null,
    bestSuggestion: top && top.score >= 60 ? top.name : null,
    score: top?.score || 0,
    candidates: scored,
  };
}

export interface TallyXmlPurchaseBuildParams {
  companyName?: string;
  voucherTypeName?: string;
  voucherDateIso: string;
  invoiceNo: string;
  boeNo: string;
  boeDateIso?: string;
  portCode?: string;
  partyName: string;
  supplierCountry?: string;
  createSupplierLedgerInXml?: boolean;
  autoCreateRequiredLedgers?: boolean;
  supplierParentGroup?: string;
  buyerName: string;
  buyerGstin: string;
  buyerAddress1?: string;
  buyerAddress2?: string;
  buyerStateName?: string;
  buyerPincode?: string;
  currencyCode?: string;
  exchangeRate?: number;
  useForexAmounts?: boolean;
  baseCurrencySymbol?: string;
  purchaseLedgerName?: string;
  igstLedgerPrefix?: string;
  igstLedgersByRate?: Record<string, string>;
  bcdLedgerName?: string;
  swsLedgerName?: string;
  otherCustomDutyLedgerName?: string;
  fineLedgerName?: string;
  fineInr?: number;
  dutyPayableLedgerName?: string;
  dutyUsesAddlAllocType?: boolean;
  includeBillAllocations?: boolean;
  numberingStyle?: string;
  vatDutyPaid?: boolean;
  unitStyleMap?: Record<string, string>;
  sampleTemplate?: TallySampleVoucherTemplate | null;
  existingLedgerNames?: string[];
  narration?: string;
  xmlScope?: "combined" | "masters_only" | "vouchers_only";
  lines: TallyXmlPurchaseLineInput[];
}

function buildLedgerCreateMessage(opts: {
  name: string;
  parent: string;
  country?: string;
  billwise?: boolean;
  affectsStock?: boolean;
  taxType?: "GST" | "Others";
  gstDutyHead?: "IGST";
  rateOfTax?: number;
}): string[] {
  const nm = escXml(opts.name);
  const pr = escXml(opts.parent);
  const lines = [
    `    <TALLYMESSAGE xmlns:UDF="TallyUDF">`,
    `     <LEDGER NAME="${nm}" ACTION="Create">`,
    `      <NAME>${nm}</NAME>`,
    `      <PARENT>${pr}</PARENT>`,
  ];
  if (opts.country) lines.push(`      <COUNTRYOFRESIDENCE>${escXml(opts.country)}</COUNTRYOFRESIDENCE>`);
  lines.push(`      <ISBILLWISEON>${opts.billwise ? "Yes" : "No"}</ISBILLWISEON>`);
  lines.push(`      <ISCOSTCENTRESON>No</ISCOSTCENTRESON>`);
  lines.push(`      <AFFECTSSTOCK>${opts.affectsStock ? "Yes" : "No"}</AFFECTSSTOCK>`);
  if (opts.taxType === "GST") {
    lines.push(`      <TAXTYPE>GST</TAXTYPE>`);
    if (opts.gstDutyHead) lines.push(`      <GSTDUTYHEAD>${opts.gstDutyHead}</GSTDUTYHEAD>`);
    if (opts.rateOfTax !== undefined) lines.push(`      <RATEOFTAXCALCULATION> ${Number(opts.rateOfTax)}</RATEOFTAXCALCULATION>`);
  } else {
    lines.push(`      <TAXTYPE>Others</TAXTYPE>`);
  }
  lines.push(`      <GSTREGISTRATIONTYPE>${opts.country ? "&#4; Unknown" : "&#4; Not Applicable"}</GSTREGISTRATIONTYPE>`);
  lines.push(`      <LANGUAGENAME.LIST><NAME.LIST TYPE="String"><NAME>${nm}</NAME></NAME.LIST><LANGUAGEID> 1033</LANGUAGEID></LANGUAGENAME.LIST>`);
  lines.push(`     </LEDGER>`);
  lines.push(`    </TALLYMESSAGE>`);
  return lines;
}

/**
 * Generates a TallyPrime-compatible Import Purchase XML `<ENVELOPE>` containing:
 *   1. Missing dependency Masters (`<UNIT>`, `<STOCKGROUP>`, `<LEDGER>`) safely with `ACTION="Create"` (no overwrite if already present).
 *   2. `<STOCKITEM ACTION="Create">` ONLY for lines flagged `createNewStockItem: true` (prevents duplicates!)
 *      with default Alternative Unit = `KGS` and explicit `1 PCS = 1 KGS` (`<DENOMINATOR> 1</DENOMINATOR>` / `<CONVERSION> 1</CONVERSION>`).
 *   3. Strictly balanced `<VOUCHER VCHTYPE="Purchase" ACTION="Create" OBJVIEW="Invoice Voucher View">` with `<ISINVOICE>Yes</ISINVOICE>`,
 *      plain-INR default amounts (unless `useForexAmounts` is requested), and zero illegal XML/binary characters.
 */
export function buildTallyImportPurchaseXml(params: TallyXmlPurchaseBuildParams): string {
  const tpl = params.sampleTemplate ?? null;
  const company = normalizeSingleLine(params.companyName ?? "");
  const vchType = normalizeSingleLine(params.voucherTypeName || tpl?.voucherTypeName || "Purchase") || "Purchase";
  const vDate = isoToYmd(params.voucherDateIso);
  const boeDate = isoToYmd(params.boeDateIso || params.voucherDateIso);
  const curCode = (params.currencyCode || tpl?.detectedCurrencyCode || "USD").trim().toUpperCase();
  const sym =
    tpl?.foreignCurrencySymbol && curCode === (tpl?.detectedCurrencyCode || curCode)
      ? tpl.foreignCurrencySymbol
      : fmtSym(curCode);
  const baseSym = (params.baseCurrencySymbol || tpl?.baseCurrencySymbol || "?").trim() || "?";
  const exRate = Number(params.exchangeRate || 1) || 1;
  const useForex = Boolean(params.useForexAmounts ?? tpl?.usesForexAmounts ?? true) && curCode !== "INR";
  const purLedger = normalizeSingleLine(params.purchaseLedgerName || tpl?.purchaseLedgerName || "IMPORT PURCHASE") || "IMPORT PURCHASE";
  const igstPrefix = normalizeSingleLine(params.igstLedgerPrefix || tpl?.igstLedgerPrefix || "INPUT IGST") || "INPUT IGST";
  const igstRateMap = { ...(tpl?.igstLedgersByRate || {}), ...(params.igstLedgersByRate || {}) };
  const bcdLedger = normalizeSingleLine(params.bcdLedgerName || tpl?.bcdLedgerName || "BCD") || "BCD";
  const swsLedger = normalizeSingleLine(params.swsLedgerName || tpl?.swsLedgerName || "SWS 10% NEW") || "SWS 10% NEW";
  const addlDutyLedger = normalizeSingleLine(params.otherCustomDutyLedgerName || tpl?.otherCustomDutyLedgerName || "CUSTOM DUTY OTHER") || "CUSTOM DUTY OTHER";
  const fineLedger = normalizeSingleLine(params.fineLedgerName || "Fine") || "Fine";
  const dutyPayLedger = normalizeSingleLine(params.dutyPayableLedgerName || tpl?.dutyPayableLedgerName || "DUTY PAYABLE") || "DUTY PAYABLE";
  const dutyUseAddlAlloc = params.dutyUsesAddlAllocType ?? tpl?.dutyUsesAddlAllocType ?? true;
  const includeBillAllocs = params.includeBillAllocations ?? tpl?.includeBillAllocations ?? true;
  const numberingStyle = normalizeSingleLine(params.numberingStyle || tpl?.numberingStyle || "Manual") || "Manual";
  const vatDutyPaid = params.vatDutyPaid ?? tpl?.vatDutyPaid ?? true;
  const unitStyleMap = { ...(tpl?.unitStyleMap || {}), ...(params.unitStyleMap || {}) };
  const applyUnitStyle = (u: string) => unitStyleMap[u.toUpperCase()] || u;
  const resolveIgstLedger = (ratePct: number) =>
    igstRateMap[String(ratePct)] || (ratePct > 0 ? `${igstPrefix} ${ratePct}%` : igstPrefix);
  const stateName = normalizeSingleLine(params.buyerStateName || tpl?.buyerState || "");
  const partyName = normalizeSingleLine(params.partyName || "Overseas Supplier") || "Overseas Supplier";
  const buyerName = normalizeSingleLine(params.buyerName || tpl?.buyerName || company || "Importer") || "Importer";
  const invoiceNo = normalizeSingleLine(params.invoiceNo || params.boeNo || "INV") || "INV";
  const boeNo = normalizeSingleLine(params.boeNo || "");
  const portCode = normalizeSingleLine(params.portCode || "");
  const scope = params.xmlScope || "combined";
  const includeMasters = scope !== "vouchers_only";
  const includeVouchers = scope !== "masters_only";
  const autoLedgers = params.autoCreateRequiredLedgers !== false;
  const autoSupplier = params.createSupplierLedgerInXml !== false;

  const chunks: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<ENVELOPE>`,
    ` <HEADER>`,
    `  <TALLYREQUEST>Import Data</TALLYREQUEST>`,
    ` </HEADER>`,
    ` <BODY>`,
    `  <IMPORTDATA>`,
    `   <REQUESTDESC>`,
    `    <REPORTNAME>${scope === "masters_only" ? "All Masters" : "Vouchers"}</REPORTNAME>`,
    `    <STATICVARIABLES>`,
    ...(company ? [`     <SVCURRENTCOMPANY>${escXml(company)}</SVCURRENTCOMPANY>`] : []),
    `    </STATICVARIABLES>`,
    `   </REQUESTDESC>`,
    `   <REQUESTDATA>`,
  ];

  // Pre-compute penny-rounded voucher line payloads & totals first so required ledgers, units & groups are known
  let totalBasicInr = 0;
  let totalBasicFx = 0;
  let totalBcd = 0;
  let totalSws = 0;
  let totalAddlCustoms = 0;
  const igstByRate = new Map<number, number>();

  const linePayloads = params.lines.map((l) => {
    // Transaction Value (Purchase / Party Cr) is strictly independent of GST Taxable / Assessable Value
    const txnInrRaw = l.basicAmountInr > 0 ? l.basicAmountInr : l.assessableValueInr || 0;
    const basicInr = Number(Number(txnInrRaw).toFixed(2));
    const amtFxRaw =
      l.amountForex && l.amountForex > 0
        ? Number(l.amountForex)
        : curCode !== "INR" && exRate > 0
          ? basicInr / exRate
          : basicInr;
    const amtFx = Number(amtFxRaw.toFixed(4));
    const rateFx = l.rateForex && l.rateForex > 0 ? Number(l.rateForex) : l.quantity > 0 ? amtFx / l.quantity : 0;
    const rateInr = l.quantity > 0 ? basicInr / l.quantity : 0;
    const lineBcd = Number(Number(l.bcdAmountInr || 0).toFixed(2));
    const lineSws = Number(Number(l.swsAmountInr || 0).toFixed(2));
    const lineAddl = Number((Number(l.caidcAmountInr || 0) + Number(l.otherCustomDutyInr || 0)).toFixed(2));
    const igstRate = Number(l.igstRate || 0);
    const gstTaxableBase = Number((l.taxableAmount ?? l.assessableValueInr ?? basicInr).toFixed(2));
    const lineIgst = Number(((gstTaxableBase * igstRate) / 100).toFixed(2));

    totalBasicInr = Number((totalBasicInr + basicInr).toFixed(2));
    totalBasicFx = Number((totalBasicFx + amtFx).toFixed(4));
    totalBcd = Number((totalBcd + lineBcd).toFixed(2));
    totalSws = Number((totalSws + lineSws).toFixed(2));
    totalAddlCustoms = Number((totalAddlCustoms + lineAddl).toFixed(2));
    igstByRate.set(igstRate, Number(((igstByRate.get(igstRate) || 0) + lineIgst).toFixed(2)));

    return { line: l, basicInr, amtFx, rateFx, rateInr, lineIgst };
  });

  const totalIgst = Number(
    Array.from(igstByRate.values())
      .reduce((s, v) => s + v, 0)
      .toFixed(2)
  );
  const totalFine = Number(Math.max(0, Number(params.fineInr || 0)).toFixed(2));
  // Guarantee Dr === Cr to the exact paisa
  const totalDutyPayable = Number((totalBcd + totalSws + totalAddlCustoms + totalFine + totalIgst).toFixed(2));

  // Resolve clean Stock Item create list & units/groups needed
  const resolvedLines = linePayloads.map((p) => {
    const l = p.line;
    const nm = cleanTallyControlChars(l.productName);
    const desc = cleanTallyControlChars(l.productDesc || nm) || nm;
    const uom = cleanUnitName(l.qtyUnit || "PCS") || "PCS";
    const rawAlt = cleanTallyControlChars(l.altUnit ?? "").toUpperCase();
    const resolvedAlt =
      rawAlt === "NONE" || rawAlt === "NOT APPLICABLE"
        ? ""
        : rawAlt || (uom !== "KGS" ? "KGS" : "");
    const altUomRaw = resolvedAlt && resolvedAlt !== uom ? cleanUnitName(resolvedAlt) : "";
    const altUom = altUomRaw && altUomRaw !== uom ? altUomRaw : "";
    const styledUom = applyUnitStyle(uom);
    const styledAltUom = altUom ? applyUnitStyle(altUom) : "";
    const groupParent = cleanGroupName(l.stockGroupParent || "Check");
    return { ...p, nm, desc, uom: styledUom, altUom: styledAltUom, groupParent };
  });

  if (includeMasters) {
    const existingLedgerSet = new Set(
      [...(params.existingLedgerNames || []), ...(tpl?.allLedgerNames || [])]
        .map((s) => cleanTallyControlChars(s).trim().toUpperCase())
        .filter(Boolean)
    );
    const hasNewStockItems = resolvedLines.some((r) => Boolean(r.line.createNewStockItem));
    const pendingLedgers: Array<Parameters<typeof buildLedgerCreateMessage>[0]> = [];
    const seenPending = new Set<string>();
    const queueMissingLedger = (opts: Parameters<typeof buildLedgerCreateMessage>[0]) => {
      const k = opts.name.trim().toUpperCase();
      if (!k || seenPending.has(k) || existingLedgerSet.has(k)) return;
      seenPending.add(k);
      pendingLedgers.push(opts);
    };

    if (autoSupplier && partyName) {
      const cleanCountry = normalizeSingleLine(params.supplierCountry || "");
      queueMissingLedger({
        name: partyName,
        parent: params.supplierParentGroup?.trim() || "Sundry Creditors",
        ...(cleanCountry ? { country: cleanCountry } : {}),
        billwise: true,
      });
    }
    if (autoLedgers) {
      queueMissingLedger({ name: purLedger, parent: "Purchase Accounts", affectsStock: true });
      for (const [ratePct, amt] of igstByRate.entries()) {
        if (amt <= 0) continue;
        const ledgerNm = resolveIgstLedger(ratePct);
        queueMissingLedger({
          name: ledgerNm,
          parent: "Duties & Taxes",
          taxType: "GST",
          gstDutyHead: "IGST",
          rateOfTax: ratePct,
        });
      }
      if (totalBcd > 0) queueMissingLedger({ name: bcdLedger, parent: "Direct Expenses" });
      if (totalSws > 0) queueMissingLedger({ name: swsLedger, parent: "Direct Expenses" });
      if (totalAddlCustoms > 0) queueMissingLedger({ name: addlDutyLedger, parent: "Direct Expenses" });
      if (totalFine > 0) queueMissingLedger({ name: fineLedger, parent: "Indirect Expenses" });
      if (totalDutyPayable > 0) queueMissingLedger({ name: dutyPayLedger, parent: "Current Liabilities" });
    }

    const emitCompanySetup = hasNewStockItems || existingLedgerSet.size === 0;

    // 1.0 Ensure foreign Currency master (e.g. $ / USD) when creating masters for a forex transaction
    if (useForex && sym && (hasNewStockItems || pendingLedgers.length > 0 || existingLedgerSet.size === 0)) {
      chunks.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF">`);
      chunks.push(`     <CURRENCY NAME="${escXml(sym)}" ACTION="Create">`);
      chunks.push(`      <NAME>${escXml(sym)}</NAME>`);
      chunks.push(`      <MAILINGNAME>${escXml(curCode)}</MAILINGNAME>`);
      chunks.push(`      <ORIGINALNAME>${escXml(sym)}</ORIGINALNAME>`);
      chunks.push(`      <EXPANDEDSYMBOL>${escXml(curCode)}</EXPANDEDSYMBOL>`);
      chunks.push(`      <DECIMALSYMBOL>${curCode === "GBP" ? "pence" : "cent"}</DECIMALSYMBOL>`);
      chunks.push(`      <ISSUFFIX>Yes</ISSUFFIX>`);
      chunks.push(`      <HASSPACE>Yes</HASSPACE>`);
      chunks.push(`      <DECIMALPLACES> 4</DECIMALPLACES>`);
      chunks.push(`      <DECIMALPLACESFORPRINTING> 4</DECIMALPLACESFORPRINTING>`);
      chunks.push(`     </CURRENCY>`);
      chunks.push(`    </TALLYMESSAGE>`);
    }

    // 1A. Emit Simple Units only when new StockItems or fresh setup needs them
    if (emitCompanySetup && (autoLedgers || hasNewStockItems)) {
      const unitsNeeded = new Set<string>();
      for (const r of resolvedLines) {
        if (!hasNewStockItems || r.line.createNewStockItem) {
          if (r.uom) unitsNeeded.add(r.uom);
          if (r.altUom) unitsNeeded.add(r.altUom);
        }
      }
      for (const u of unitsNeeded) {
        chunks.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF">`);
        chunks.push(`     <UNIT NAME="${escXml(u)}" ACTION="Create">`);
        chunks.push(`      <NAME>${escXml(u)}</NAME>`);
        chunks.push(`      <ISSIMPLEUNIT>Yes</ISSIMPLEUNIT>`);
        chunks.push(`      <DECIMALPLACES> 4</DECIMALPLACES>`);
        chunks.push(`     </UNIT>`);
        chunks.push(`    </TALLYMESSAGE>`);
      }
    }

    // 1B. Ensure any custom non-Primary Stock Groups exist before creating StockItems
    if (hasNewStockItems) {
      const groupsNeeded = new Set<string>();
      for (const r of resolvedLines) {
        if (r.line.createNewStockItem && r.groupParent && !/^primary$/i.test(r.groupParent)) {
          groupsNeeded.add(r.groupParent);
        }
      }
      for (const grp of groupsNeeded) {
        chunks.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF">`);
        chunks.push(`     <STOCKGROUP NAME="${escXml(grp)}" ACTION="Create">`);
        chunks.push(`      <NAME>${escXml(grp)}</NAME>`);
        chunks.push(`      <PARENT/>`);
        chunks.push(`      <COSTINGMETHOD>Avg. Cost</COSTINGMETHOD>`);
        chunks.push(`      <VALUATIONMETHOD>Avg. Price</VALUATIONMETHOD>`);
        chunks.push(`      <BASEUNITS>${escXml(applyUnitStyle("PCS"))}</BASEUNITS>`);
        chunks.push(`      <ADDITIONALUNITS>${escXml(applyUnitStyle("KGS"))}</ADDITIONALUNITS>`);
        chunks.push(`      <DENOMINATOR> 1</DENOMINATOR>`);
        chunks.push(`      <CONVERSION> 1</CONVERSION>`);
        chunks.push(`      <LANGUAGENAME.LIST><NAME.LIST TYPE="String"><NAME>${escXml(grp)}</NAME></NAME.LIST><LANGUAGEID> 1033</LANGUAGEID></LANGUAGENAME.LIST>`);
        chunks.push(`     </STOCKGROUP>`);
        chunks.push(`    </TALLYMESSAGE>`);
      }
    }

    // 1C. Emit ONLY missing Suppliers / Tax / Duty Ledgers (skipping ledgers already confirmed in DayBook / Master XML)
    for (const ledgerOpts of pendingLedgers) {
      chunks.push(...buildLedgerCreateMessage(ledgerOpts));
    }

    // 2. Auto-create ONLY requested / unmatched Stock Items (deduplicated)
    // Default Alternative Unit is KGS whenever Base Unit != KGS (and ALWAYS emits 1 Base = 1 Alt e.g. 1 PCS = 1 KGS).
    const createdNames = new Set<string>();
    for (const r of resolvedLines) {
      const l = r.line;
      if (!r.nm || !l.createNewStockItem || createdNames.has(r.nm.toUpperCase())) continue;
      createdNames.add(r.nm.toUpperCase());
      const hsn = (l.hsnCode || "").replace(/\D/g, "");
      const igst = Number(l.igstRate || 0);
      const half = Number((igst / 2).toFixed(2));
      const den = Math.max(0.0001, Number(l.altDenominator || 1) || 1);
      const conv = Math.max(0.0001, Number(l.altConversion || 1) || 1);

      chunks.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF">`);
      chunks.push(`     <STOCKITEM NAME="${escXml(r.nm)}" ACTION="Create">`);
      chunks.push(`      <NAME>${escXml(r.nm)}</NAME>`);
      chunks.push(`      <PARENT>${escXml(r.groupParent || "Check")}</PARENT>`);
      chunks.push(`      <CATEGORY>&#4; Not Applicable</CATEGORY>`);
      chunks.push(`      <GSTAPPLICABLE>&#4; Applicable</GSTAPPLICABLE>`);
      chunks.push(`      <GSTTYPEOFSUPPLY>Goods</GSTTYPEOFSUPPLY>`);
      chunks.push(`      <COSTINGMETHOD>Avg. Cost</COSTINGMETHOD>`);
      chunks.push(`      <VALUATIONMETHOD>Avg. Price</VALUATIONMETHOD>`);
      chunks.push(`      <DESCRIPTION>${escXml(r.desc)}</DESCRIPTION>`);
      chunks.push(`      <BASEUNITS>${escXml(r.uom)}</BASEUNITS>`);
      chunks.push(
        `      <ADDITIONALUNITS>${r.altUom ? escXml(r.altUom) : "&#4; Not Applicable"}</ADDITIONALUNITS>`
      );
      if (r.altUom) {
        chunks.push(`      <DENOMINATOR> ${den}</DENOMINATOR>`);
        chunks.push(`      <CONVERSION> ${conv}</CONVERSION>`);
      }
      chunks.push(`      <ISCOSTCENTRESON>No</ISCOSTCENTRESON>`);
      chunks.push(`      <ISBATCHWISEON>No</ISBATCHWISEON>`);
      if (hsn) {
        chunks.push(`      <HSNDETAILS.LIST>`);
        chunks.push(`       <APPLICABLEFROM>${vDate}</APPLICABLEFROM>`);
        chunks.push(`       <HSNCODE>${escXml(hsn)}</HSNCODE>`);
        chunks.push(`       <HSN>${escXml(r.desc)}</HSN>`);
        chunks.push(`       <SRCOFHSNDETAILS>Specify Details Here</SRCOFHSNDETAILS>`);
        chunks.push(`      </HSNDETAILS.LIST>`);
      }
      chunks.push(`      <GSTDETAILS.LIST>`);
      chunks.push(`       <APPLICABLEFROM>${vDate}</APPLICABLEFROM>`);
      chunks.push(`       <SRCOFGSTDETAILS>Specify Details Here</SRCOFGSTDETAILS>`);
      chunks.push(`       <TAXABILITY>Taxable</TAXABILITY>`);
      chunks.push(`       <STATEWISEDETAILS.LIST>`);
      chunks.push(`        <STATENAME>&#4; Any</STATENAME>`);
      chunks.push(`        <RATEDETAILS.LIST><GSTRATEDUTYHEAD>CGST</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE> ${half}</GSTRATE></RATEDETAILS.LIST>`);
      chunks.push(`        <RATEDETAILS.LIST><GSTRATEDUTYHEAD>SGST/UTGST</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE> ${half}</GSTRATE></RATEDETAILS.LIST>`);
      chunks.push(`        <RATEDETAILS.LIST><GSTRATEDUTYHEAD>IGST</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE> ${igst}</GSTRATE></RATEDETAILS.LIST>`);
      chunks.push(`       </STATEWISEDETAILS.LIST>`);
      chunks.push(`      </GSTDETAILS.LIST>`);
      chunks.push(`      <LANGUAGENAME.LIST><NAME.LIST TYPE="String"><NAME>${escXml(r.nm)}</NAME></NAME.LIST><LANGUAGEID> 1033</LANGUAGEID></LANGUAGENAME.LIST>`);
      chunks.push(`     </STOCKITEM>`);
      chunks.push(`    </TALLYMESSAGE>`);
    }
  }

  if (includeVouchers) {
    // 3. Import Purchase Voucher XML (strictly matching TallyPrime Import Purchase schema)
    chunks.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF">`);
    chunks.push(`     <VOUCHER VCHTYPE="${escXml(vchType)}" ACTION="Create" OBJVIEW="Invoice Voucher View">`);
    chunks.push(`      <DATE>${vDate}</DATE>`);
    chunks.push(`      <EFFECTIVEDATE>${vDate}</EFFECTIVEDATE>`);
    chunks.push(`      <REFERENCEDATE>${boeDate}</REFERENCEDATE>`);
    chunks.push(`      <VCHSTATUSDATE>${vDate}</VCHSTATUSDATE>`);
    chunks.push(`      <OBJECTUPDATEACTION>Create</OBJECTUPDATEACTION>`);
    chunks.push(`      <VOUCHERTYPENAME>${escXml(vchType)}</VOUCHERTYPENAME>`);
    chunks.push(`      <VCHSTATUSVOUCHERTYPE>${escXml(vchType)}</VCHSTATUSVOUCHERTYPE>`);
    chunks.push(`      <VOUCHERNUMBER>${escXml(invoiceNo)}</VOUCHERNUMBER>`);
    chunks.push(`      <REFERENCE>${escXml(boeNo || invoiceNo)}</REFERENCE>`);
    chunks.push(`      <GSTREGISTRATIONTYPE>&#4; Unknown</GSTREGISTRATIONTYPE>`);
    chunks.push(`      <VATDEALERTYPE>Regular</VATDEALERTYPE>`);
    chunks.push(`      <CMPGSTREGISTRATIONTYPE>Regular</CMPGSTREGISTRATIONTYPE>`);
    chunks.push(`      <NUMBERINGSTYLE>${escXml(numberingStyle)}</NUMBERINGSTYLE>`);
    if (vatDutyPaid) chunks.push(`      <ISVATDUTYPAID>Yes</ISVATDUTYPAID>`);
    if (portCode) chunks.push(`      <PORTCODE>${escXml(portCode)}</PORTCODE>`);
    if (boeNo) {
      chunks.push(`      <BILLOFENTRYNO>${escXml(boeNo)}</BILLOFENTRYNO>`);
      chunks.push(`      <BILLOFENTRYDATE>${boeDate}</BILLOFENTRYDATE>`);
    }
    const cleanVoucherCountry = normalizeSingleLine(params.supplierCountry || "");
    if (cleanVoucherCountry) {
      chunks.push(`      <COUNTRYOFRESIDENCE>${escXml(cleanVoucherCountry)}</COUNTRYOFRESIDENCE>`);
    }
    if (stateName) {
      chunks.push(`      <PLACEOFSUPPLY>${escXml(stateName)}</PLACEOFSUPPLY>`);
    }
    chunks.push(`      <PARTYNAME>${escXml(partyName)}</PARTYNAME>`);
    chunks.push(`      <PARTYLEDGERNAME>${escXml(partyName)}</PARTYLEDGERNAME>`);
    chunks.push(`      <PARTYMAILINGNAME>${escXml(partyName)}</PARTYMAILINGNAME>`);
    chunks.push(`      <BASICBASEPARTYNAME>${escXml(partyName)}</BASICBASEPARTYNAME>`);
    chunks.push(`      <BASICBUYERNAME>${escXml(buyerName)}</BASICBUYERNAME>`);
    if (params.buyerGstin) {
      const cleanGstin = cleanTallyControlChars(params.buyerGstin).toUpperCase();
      chunks.push(`      <CMPGSTIN>${escXml(cleanGstin)}</CMPGSTIN>`);
      chunks.push(`      <CONSIGNEEGSTIN>${escXml(cleanGstin)}</CONSIGNEEGSTIN>`);
    }
    chunks.push(`      <CONSIGNEEMAILINGNAME>${escXml(buyerName)}</CONSIGNEEMAILINGNAME>`);
    if (params.buyerPincode) chunks.push(`      <CONSIGNEEPINCODE>${escXml(cleanTallyControlChars(params.buyerPincode))}</CONSIGNEEPINCODE>`);
    if (stateName) {
      chunks.push(`      <CONSIGNEESTATENAME>${escXml(stateName)}</CONSIGNEESTATENAME>`);
      chunks.push(`      <CMPGSTSTATE>${escXml(stateName)}</CMPGSTSTATE>`);
    }
    chunks.push(`      <CONSIGNEECOUNTRYNAME>India</CONSIGNEECOUNTRYNAME>`);
    chunks.push(`      <VCHENTRYMODE>Item Invoice</VCHENTRYMODE>`);
    chunks.push(`      <PERSISTEDVIEW>Invoice Voucher View</PERSISTEDVIEW>`);
    chunks.push(`      <ISINVOICE>Yes</ISINVOICE>`);
    chunks.push(`      <DIFFACTUALQTY>No</DIFFACTUALQTY>`);
    chunks.push(`      <ISDELETED>No</ISDELETED>`);
    chunks.push(`      <ISREVERSECHARGEAPPLICABLE>No</ISREVERSECHARGEAPPLICABLE>`);
    chunks.push(`      <ISGSTOVERRIDDEN>Yes</ISGSTOVERRIDDEN>`);
    chunks.push(`      <ISELIGIBLEFORITC>Yes</ISELIGIBLEFORITC>`);
    chunks.push(`      <ISBOENOTAPPLICABLE>No</ISBOENOTAPPLICABLE>`);
    chunks.push(`      <ISCANCELLED>No</ISCANCELLED>`);
    chunks.push(`      <ISOPTIONAL>No</ISOPTIONAL>`);
    if (params.narration) chunks.push(`      <NARRATION>${escXml(cleanTallyControlChars(params.narration))}</NARRATION>`);

    // Item Inventory Entries (debit = negative in Tally)
    for (const r of resolvedLines) {
      const { line: l, basicInr, amtFx, rateFx, rateInr, nm, desc, uom, altUom } = r;
      const altUnitForQty =
        altUom ||
        (l.altUnit && !/^(NONE|NOT APPLICABLE)$/i.test(l.altUnit)
          ? applyUnitStyle(cleanUnitName(l.altUnit))
          : "");
      const altQtyVal = l.altQty && l.altQty > 0 ? Number(l.altQty) : 0;
      const altSuffix =
        altQtyVal > 0 && altUnitForQty && altUnitForQty.toUpperCase() !== uom.toUpperCase()
          ? ` =  ${altQtyVal.toFixed(4)} ${altUnitForQty}`
          : "";
      const qtyStr = ` ${Number(l.quantity || 0).toFixed(4)} ${uom}${altSuffix}`;
      const lineExRate =
        amtFx > 0 && Math.abs(amtFx * exRate - basicInr) > 0.01 ? basicInr / amtFx : exRate;
      const rateStr = useForex
        ? `${rateFx.toFixed(4)} ${sym} = ${baseSym} ${rateInr.toFixed(4)}/${uom}`
        : `${rateInr.toFixed(4)}/${uom}`;
      const amtStr = useForex
        ? `-${amtFx.toFixed(4)} ${sym} @ ${baseSym} ${lineExRate.toFixed(4)}/ ${sym} = -${baseSym} ${basicInr.toFixed(2)}`
        : `-${basicInr.toFixed(2)}`;
      const hsn = (l.hsnCode || "").replace(/\D/g, "");
      const igst = Number(l.igstRate || 0);
      const half = Number((igst / 2).toFixed(2));
      const godown = normalizeSingleLine(l.godownName || tpl?.godownName || "Main Location") || "Main Location";

      chunks.push(`      <ALLINVENTORYENTRIES.LIST>`);
      chunks.push(`       <STOCKITEMNAME>${escXml(nm)}</STOCKITEMNAME>`);
      if (desc && desc !== nm) {
        chunks.push(`       <BASICUSERDESCRIPTION.LIST TYPE="String"><BASICUSERDESCRIPTION>${escXml(desc)}</BASICUSERDESCRIPTION></BASICUSERDESCRIPTION.LIST>`);
      }
      chunks.push(`       <GSTOVRDNTAXABILITY>Taxable</GSTOVRDNTAXABILITY>`);
      chunks.push(`       <GSTSOURCETYPE>Stock Item</GSTSOURCETYPE>`);
      chunks.push(`       <GSTITEMSOURCE>${escXml(nm)}</GSTITEMSOURCE>`);
      chunks.push(`       <HSNSOURCETYPE>Specify Details Here</HSNSOURCETYPE>`);
      chunks.push(`       <GSTOVRDNTYPEOFSUPPLY>Goods</GSTOVRDNTYPEOFSUPPLY>`);
      if (hsn) chunks.push(`       <GSTHSNNAME>${escXml(hsn)}</GSTHSNNAME>`);
      chunks.push(`       <GSTHSNDESCRIPTION>${escXml(desc)}</GSTHSNDESCRIPTION>`);
      chunks.push(`       <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>`);
      chunks.push(`       <ISLASTDEEMEDPOSITIVE>Yes</ISLASTDEEMEDPOSITIVE>`);
      chunks.push(`       <ISAUTONEGATE>No</ISAUTONEGATE>`);
      chunks.push(`       <ISGSTASSESSABLEVALUEOVERRIDDEN>Yes</ISGSTASSESSABLEVALUEOVERRIDDEN>`);
      chunks.push(`       <RATE>${escXml(rateStr)}</RATE>`);
      chunks.push(`       <AMOUNT>${escXml(amtStr)}</AMOUNT>`);
      chunks.push(`       <GSTOVRDNASSESSABLEVALUE>-${Number(l.taxableAmount || 0).toFixed(2)}</GSTOVRDNASSESSABLEVALUE>`);
      chunks.push(`       <ACTUALQTY>${escXml(qtyStr)}</ACTUALQTY>`);
      chunks.push(`       <BILLEDQTY>${escXml(qtyStr)}</BILLEDQTY>`);
      chunks.push(`       <BATCHALLOCATIONS.LIST>`);
      chunks.push(`        <GODOWNNAME>${escXml(godown)}</GODOWNNAME>`);
      chunks.push(`        <DESTINATIONGODOWNNAME>${escXml(godown)}</DESTINATIONGODOWNNAME>`);
      chunks.push(`        <BATCHNAME>Primary Batch</BATCHNAME>`);
      chunks.push(`        <AMOUNT>${escXml(amtStr)}</AMOUNT>`);
      chunks.push(`        <ACTUALQTY>${escXml(qtyStr)}</ACTUALQTY>`);
      chunks.push(`        <BILLEDQTY>${escXml(qtyStr)}</BILLEDQTY>`);
      chunks.push(`       </BATCHALLOCATIONS.LIST>`);
      chunks.push(`       <ACCOUNTINGALLOCATIONS.LIST>`);
      chunks.push(`        <LEDGERNAME>${escXml(purLedger)}</LEDGERNAME>`);
      chunks.push(`        <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>`);
      chunks.push(`        <ISPARTYLEDGER>No</ISPARTYLEDGER>`);
      chunks.push(`        <ISLASTDEEMEDPOSITIVE>Yes</ISLASTDEEMEDPOSITIVE>`);
      chunks.push(`        <AMOUNT>${escXml(amtStr)}</AMOUNT>`);
      chunks.push(`       </ACCOUNTINGALLOCATIONS.LIST>`);
      chunks.push(`       <RATEDETAILS.LIST><GSTRATEDUTYHEAD>CGST</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE> ${half}</GSTRATE></RATEDETAILS.LIST>`);
      chunks.push(`       <RATEDETAILS.LIST><GSTRATEDUTYHEAD>SGST/UTGST</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE> ${half}</GSTRATE></RATEDETAILS.LIST>`);
      chunks.push(`       <RATEDETAILS.LIST><GSTRATEDUTYHEAD>IGST</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE> ${igst}</GSTRATE></RATEDETAILS.LIST>`);
      chunks.push(`      </ALLINVENTORYENTRIES.LIST>`);
    }

    // Balanced Accounting Ledger Entries (Credit > 0, Debit < 0)
    // A. Party Supplier Credit
    const partyExRate =
      totalBasicFx > 0 && Math.abs(totalBasicFx * exRate - totalBasicInr) > 0.01
        ? totalBasicInr / totalBasicFx
        : exRate;
    const partyAmtStr = useForex
      ? `${totalBasicFx.toFixed(4)} ${sym} @ ${baseSym} ${partyExRate.toFixed(4)}/ ${sym} = ${baseSym} ${totalBasicInr.toFixed(2)}`
      : `${totalBasicInr.toFixed(2)}`;
    chunks.push(`      <LEDGERENTRIES.LIST>`);
    chunks.push(`       <LEDGERNAME>${escXml(partyName)}</LEDGERNAME>`);
    chunks.push(`       <GSTCLASS>&#4; Not Applicable</GSTCLASS>`);
    chunks.push(`       <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>`);
    chunks.push(`       <ISPARTYLEDGER>Yes</ISPARTYLEDGER>`);
    chunks.push(`       <ISLASTDEEMEDPOSITIVE>No</ISLASTDEEMEDPOSITIVE>`);
    chunks.push(`       <AMOUNT>${escXml(partyAmtStr)}</AMOUNT>`);
    if (includeBillAllocs) {
      chunks.push(`       <BILLALLOCATIONS.LIST>`);
      chunks.push(`        <NAME>${escXml(invoiceNo)}</NAME>`);
      chunks.push(`        <BILLTYPE>New Ref</BILLTYPE>`);
      chunks.push(`        <AMOUNT>${escXml(partyAmtStr)}</AMOUNT>`);
      chunks.push(`       </BILLALLOCATIONS.LIST>`);
    } else {
      chunks.push(`       <BILLALLOCATIONS.LIST>       </BILLALLOCATIONS.LIST>`);
    }
    chunks.push(`      </LEDGERENTRIES.LIST>`);

    // B. Input IGST Ledgers grouped by GST Rate (Debit)
    for (const [ratePct, amt] of igstByRate.entries()) {
      if (amt <= 0) continue;
      const ledgerNm = resolveIgstLedger(ratePct);
      chunks.push(`      <LEDGERENTRIES.LIST>`);
      chunks.push(`       <RATEOFINVOICETAX.LIST TYPE="Number"><RATEOFINVOICETAX> ${ratePct}</RATEOFINVOICETAX></RATEOFINVOICETAX.LIST>`);
      chunks.push(`       <LEDGERNAME>${escXml(ledgerNm)}</LEDGERNAME>`);
      chunks.push(`       <GSTCLASS>&#4; Not Applicable</GSTCLASS>`);
      chunks.push(`       <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>`);
      chunks.push(`       <ISPARTYLEDGER>No</ISPARTYLEDGER>`);
      chunks.push(`       <ISLASTDEEMEDPOSITIVE>Yes</ISLASTDEEMEDPOSITIVE>`);
      chunks.push(`       <AMOUNT>-${amt.toFixed(2)}</AMOUNT>`);
      chunks.push(`       <VATEXPAMOUNT>-${amt.toFixed(2)}</VATEXPAMOUNT>`);
      chunks.push(`      </LEDGERENTRIES.LIST>`);
    }

    // C. BCD & SWS & Other Customs Duty (optional Appropriate by Value matching company template)
    if (totalBcd > 0) {
      chunks.push(`      <LEDGERENTRIES.LIST>`);
      if (dutyUseAddlAlloc) chunks.push(`       <ADDLALLOCTYPE>Appropriate by Value</ADDLALLOCTYPE>`);
      chunks.push(`       <LEDGERNAME>${escXml(bcdLedger)}</LEDGERNAME>`);
      chunks.push(`       <GSTCLASS>&#4; Not Applicable</GSTCLASS>`);
      chunks.push(`       <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>`);
      chunks.push(`       <ISPARTYLEDGER>No</ISPARTYLEDGER>`);
      chunks.push(`       <ISLASTDEEMEDPOSITIVE>${dutyUseAddlAlloc ? "No" : "Yes"}</ISLASTDEEMEDPOSITIVE>`);
      chunks.push(`       <AMOUNT>-${totalBcd.toFixed(2)}</AMOUNT>`);
      if (!dutyUseAddlAlloc) chunks.push(`       <VATEXPAMOUNT>-${totalBcd.toFixed(2)}</VATEXPAMOUNT>`);
      chunks.push(`      </LEDGERENTRIES.LIST>`);
    }
    if (totalSws > 0) {
      chunks.push(`      <LEDGERENTRIES.LIST>`);
      if (dutyUseAddlAlloc) chunks.push(`       <ADDLALLOCTYPE>Appropriate by Value</ADDLALLOCTYPE>`);
      chunks.push(`       <LEDGERNAME>${escXml(swsLedger)}</LEDGERNAME>`);
      chunks.push(`       <GSTCLASS>&#4; Not Applicable</GSTCLASS>`);
      chunks.push(`       <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>`);
      chunks.push(`       <ISPARTYLEDGER>No</ISPARTYLEDGER>`);
      chunks.push(`       <ISLASTDEEMEDPOSITIVE>${dutyUseAddlAlloc ? "No" : "Yes"}</ISLASTDEEMEDPOSITIVE>`);
      chunks.push(`       <AMOUNT>-${totalSws.toFixed(2)}</AMOUNT>`);
      if (!dutyUseAddlAlloc) chunks.push(`       <VATEXPAMOUNT>-${totalSws.toFixed(2)}</VATEXPAMOUNT>`);
      chunks.push(`      </LEDGERENTRIES.LIST>`);
    }
    if (totalAddlCustoms > 0) {
      chunks.push(`      <LEDGERENTRIES.LIST>`);
      if (dutyUseAddlAlloc) chunks.push(`       <ADDLALLOCTYPE>Appropriate by Value</ADDLALLOCTYPE>`);
      chunks.push(`       <LEDGERNAME>${escXml(addlDutyLedger)}</LEDGERNAME>`);
      chunks.push(`       <GSTCLASS>&#4; Not Applicable</GSTCLASS>`);
      chunks.push(`       <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>`);
      chunks.push(`       <ISPARTYLEDGER>No</ISPARTYLEDGER>`);
      chunks.push(`       <ISLASTDEEMEDPOSITIVE>${dutyUseAddlAlloc ? "No" : "Yes"}</ISLASTDEEMEDPOSITIVE>`);
      chunks.push(`       <AMOUNT>-${totalAddlCustoms.toFixed(2)}</AMOUNT>`);
      if (!dutyUseAddlAlloc) chunks.push(`       <VATEXPAMOUNT>-${totalAddlCustoms.toFixed(2)}</VATEXPAMOUNT>`);
      chunks.push(`      </LEDGERENTRIES.LIST>`);
    }
    if (totalFine > 0) {
      chunks.push(`      <LEDGERENTRIES.LIST>`);
      chunks.push(`       <LEDGERNAME>${escXml(fineLedger)}</LEDGERNAME>`);
      chunks.push(`       <GSTCLASS>&#4; Not Applicable</GSTCLASS>`);
      chunks.push(`       <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>`);
      chunks.push(`       <ISPARTYLEDGER>No</ISPARTYLEDGER>`);
      chunks.push(`       <ISLASTDEEMEDPOSITIVE>Yes</ISLASTDEEMEDPOSITIVE>`);
      chunks.push(`       <AMOUNT>-${totalFine.toFixed(2)}</AMOUNT>`);
      chunks.push(`      </LEDGERENTRIES.LIST>`);
    }

    // D. DUTY PAYABLE Credit balancing all customs duties + IGST
    if (totalDutyPayable > 0) {
      chunks.push(`      <LEDGERENTRIES.LIST>`);
      chunks.push(`       <LEDGERNAME>${escXml(dutyPayLedger)}</LEDGERNAME>`);
      chunks.push(`       <GSTCLASS>&#4; Not Applicable</GSTCLASS>`);
      chunks.push(`       <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>`);
      chunks.push(`       <ISPARTYLEDGER>No</ISPARTYLEDGER>`);
      chunks.push(`       <ISLASTDEEMEDPOSITIVE>No</ISLASTDEEMEDPOSITIVE>`);
      chunks.push(`       <AMOUNT>${totalDutyPayable.toFixed(2)}</AMOUNT>`);
      chunks.push(`       <VATEXPAMOUNT>${totalDutyPayable.toFixed(2)}</VATEXPAMOUNT>`);
      chunks.push(`      </LEDGERENTRIES.LIST>`);
    }

    chunks.push(`     </VOUCHER>`);
    chunks.push(`    </TALLYMESSAGE>`);
  }

  chunks.push(`   </REQUESTDATA>`);
  chunks.push(`  </IMPORTDATA>`);
  chunks.push(` </BODY>`);
  chunks.push(`</ENVELOPE>`);

  return chunks.join("\n");
}
