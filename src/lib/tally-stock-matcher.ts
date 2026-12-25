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
  format: "MASTER_NAME_FIRST_CSV" | "MASTER_SLNO_CSV" | "TALLY_ODBC_217COL" | "TALLY_XML_STOCKITEM";
  totalRowsScanned: number;
  validNamedItems: number;
  skippedBlankNames: number;
  withHsnCount: number;
  withGstCount: number;
  recommendationNote: string;
  items: TallyMasterStockCandidate[];
}

export interface TallyStockMatchResult {
  matchedCandidate: TallyMasterStockCandidate | null;
  matchedName: string;
  confidence: number; // 0..100
  matchType: "EXACT_MASTER" | "UNIT_CANONICAL_MATCH" | "FUZZY_MATCH" | "NEW_ITEM";
  createNewInXml: boolean;
  hsnChangedFromMaster: boolean;
  reason: string;
  alternatives: Array<{ name: string; baseUnit: string; hsnCode: string; parentGroup: string; score: number }>;
}

function cleanTallyControlChars(s: string): string {
  return String(s ?? "")
    .replace(/\u0004/g, "")
    .replace(/&#4;/g, "")
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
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
 * Parses Clean `$Name`-first CSV, `SlNo,$Name,...` CSV, 217-col Tally ODBC (`Transactions.txt`), or Tally XML.
 */
export function parseTallyMasterUploadText(text: string): TallyMasterParseReport {
  const trimmed = text.trim();
  if (!trimmed) {
    return {
      format: "MASTER_NAME_FIRST_CSV",
      totalRowsScanned: 0,
      validNamedItems: 0,
      skippedBlankNames: 0,
      withHsnCount: 0,
      withGstCount: 0,
      recommendationNote: "Empty file.",
      items: [],
    };
  }

  // Format 3: Tally XML with <STOCKITEM>
  if (/<STOCKITEM\b/i.test(trimmed)) {
    const items: TallyMasterStockCandidate[] = [];
    const seen = new Set<string>();
    const rx = /<STOCKITEM\b[^>]*NAME="([^"]+)"[^>]*>([\s\S]*?)<\/STOCKITEM>/gi;
    let m: RegExpExecArray | null;
    while ((m = rx.exec(trimmed)) !== null) {
      const name = cleanTallyControlChars(
        m[1]
          .replace(/&amp;/g, "&")
          .replace(/&apos;/g, "'")
          .replace(/&quot;/g, '"')
          .replace(/&lt;/g, "<")
          .replace(/&gt;/g, ">")
      );
      if (!name) continue;
      const body = m[2];
      const parentGroup = cleanTallyControlChars(/<PARENT>([^<]*)<\/PARENT>/i.exec(body)?.[1] || "Primary") || "Primary";
      const baseUnit = normalizeUnitSymbol(/<BASEUNITS>([^<]*)<\/BASEUNITS>/i.exec(body)?.[1] || "PCS");
      const additionalUnitRaw = cleanTallyControlChars(/<ADDITIONALUNITS>([^<]*)<\/ADDITIONALUNITS>/i.exec(body)?.[1] || "");
      const additionalUnit = /not applicable/i.test(additionalUnitRaw) ? "" : normalizeUnitSymbol(additionalUnitRaw);
      const hsnCode = (/<HSNCODE>([^<]*)<\/HSNCODE>/i.exec(body)?.[1] || "").replace(/\D/g, "").slice(0, 8);
      const igstM = /<GSTRATEDUTYHEAD>IGST<\/GSTRATEDUTYHEAD>[\s\S]{0,120}?<GSTRATE>\s*([0-9.]+)/i.exec(body);
      const gstRate = igstM ? Number(igstM[1]) : 18;
      const key = name.toUpperCase();
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({
        id: `tally-xml-${items.length + 1}`,
        name,
        parentGroup,
        baseUnit,
        additionalUnit,
        hsnCode,
        gstRate: Number.isFinite(gstRate) ? gstRate : 18,
      });
    }
    return {
      format: "TALLY_XML_STOCKITEM",
      totalRowsScanned: items.length,
      validNamedItems: items.length,
      skippedBlankNames: 0,
      withHsnCount: items.filter((i) => Boolean(i.hsnCode)).length,
      withGstCount: items.length,
      recommendationNote: `Parsed ${items.length} <STOCKITEM> records directly from Tally XML.`,
      items,
    };
  }

  // Tabular CSV / TSV / 217-col ODBC export
  const rows = parseRfcCsvRecords(trimmed);
  if (rows.length === 0) {
    return {
      format: "MASTER_NAME_FIRST_CSV",
      totalRowsScanned: 0,
      validNamedItems: 0,
      skippedBlankNames: 0,
      withHsnCount: 0,
      withGstCount: 0,
      recommendationNote: "No tabular rows detected.",
      items: [],
    };
  }

  const maxCols = rows.reduce((mx, r) => Math.max(mx, r.length), 0);

  // Format 2: Raw 217-column Tally ODBC export (like Desktop/Transactions.txt)
  if (maxCols >= 100) {
    const items: TallyMasterStockCandidate[] = [];
    const seen = new Set<string>();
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
      const parentGroup = cleanTallyControlChars(r[5] || "Primary") || "Primary";
      const baseUnit = normalizeUnitSymbol(cleanTallyControlChars(r[28] || r[38] || "PCS"));
      const altRaw = cleanTallyControlChars(r[29] || "");
      const additionalUnit = /not applicable/i.test(altRaw) ? "" : normalizeUnitSymbol(altRaw);
      const hsnCode = (r[211] || "").replace(/\D/g, "").slice(0, 8);
      const gstRate = Number(r[212] || 18) || 18;
      const key = `${name.toUpperCase()}::${baseUnit}`;
      if (seen.has(key)) continue;
      seen.add(key);
      items.push({
        id: `odbc-${i + 1}`,
        name,
        parentGroup,
        baseUnit,
        additionalUnit,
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
      recommendationNote:
        blankNames > 0
          ? `Raw Tally ODBC dump has ${blankNames} rows with blank $Name (col 211). Tip: Export Master CSV with Column 1 = $Name for 100% item coverage.`
          : `Parsed ${items.length} named items + HSN from Tally ODBC export.`,
      items,
    };
  }

  // Format 1A / 1B: Clean CSV where Col 0 is $Name OR SlNo + Col 1 is $Name
  const firstDataRow = rows.find((r) => r.some((c) => c.trim())) || [];
  const hasHeader =
    /^(item\s*name|\$?name|stock\s*item|sl\.?\s*no|sr\.?\s*no|s\.?\s*no)/i.test(
      (firstDataRow[0] || "").trim()
    ) ||
    /^(\$?name|item\s*name|stock\s*item)/i.test((firstDataRow[1] || "").trim());

  let startIdx = 0;
  let cName = 0;
  let cParent = 1;
  let cUnit = 2;
  let cAltUnit = 3;
  let cHsn = 4;
  let cGst = 5;
  let detectedFormat: TallyMasterParseReport["format"] = "MASTER_NAME_FIRST_CSV";

  if (hasHeader) {
    startIdx = rows.indexOf(firstDataRow) + 1;
    const normH = firstDataRow.map((h) => h.toLowerCase().replace(/[^a-z0-9$]/g, ""));
    const fName = normH.findIndex((h) => h === "$name" || h === "name" || h === "itemname" || h === "stockitem");
    if (fName >= 0) {
      cName = fName;
      if (fName >= 1) detectedFormat = "MASTER_SLNO_CSV";
    } else if (/sl|sr|sno|no/.test(normH[0] || "")) {
      cName = 1;
      detectedFormat = "MASTER_SLNO_CSV";
    }
    const fParent = normH.findIndex((h) => h.includes("parent") || h.includes("group"));
    const fUnit = normH.findIndex((h) => h.includes("baseunit") || h === "unit" || h === "uom");
    const fAlt = normH.findIndex((h) => h.includes("additionalunit") || h.includes("altunit"));
    const fHsn = normH.findIndex((h) => h.includes("hsn"));
    const fGst = normH.findIndex((h) => h.includes("gst") || h.includes("tax"));
    cParent = fParent >= 0 ? fParent : cName + 1;
    cUnit = fUnit >= 0 ? fUnit : cName + 2;
    cAltUnit = fAlt >= 0 ? fAlt : cName + 3;
    cHsn = fHsn >= 0 ? fHsn : cName + 4;
    cGst = fGst >= 0 ? fGst : cName + 5;
  } else {
    // Check if col 0 is serial integer (1, 2, 3...) as in pasted `1,"HOOK WALL...",...`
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
  }

  const items: TallyMasterStockCandidate[] = [];
  const seen = new Set<string>();
  let blankNames = 0;

  for (let i = startIdx; i < rows.length; i++) {
    const r = rows[i];
    const name = cleanTallyControlChars(r[cName] || "");
    if (!name) {
      blankNames++;
      continue;
    }
    const parentGroup = cleanTallyControlChars(r[cParent] || "Primary") || "Primary";
    const baseUnit = normalizeUnitSymbol(cleanTallyControlChars(r[cUnit] || "PCS"));
    const altRaw = cleanTallyControlChars(r[cAltUnit] || "");
    const additionalUnit =
      /not applicable/i.test(altRaw) || !altRaw ? "" : normalizeUnitSymbol(altRaw);
    const hsnCode = (r[cHsn] || "").replace(/\D/g, "").slice(0, 8);
    const gstRate = Number(r[cGst] || 18) || 18;

    const key = `${name.toUpperCase()}::${baseUnit}`;
    if (seen.has(key)) continue;
    seen.add(key);

    items.push({
      id: `csv-${items.length + 1}`,
      name,
      parentGroup: /not applicable/i.test(parentGroup) ? "Primary" : parentGroup,
      baseUnit,
      additionalUnit,
      hsnCode,
      gstRate,
      sourceRow: i + 1,
    });
  }

  return {
    format: detectedFormat,
    totalRowsScanned: rows.length - startIdx,
    validNamedItems: items.length,
    skippedBlankNames: blankNames,
    withHsnCount: items.filter((i) => Boolean(i.hsnCode)).length,
    withGstCount: items.filter((i) => Number.isFinite(i.gstRate)).length,
    recommendationNote:
      detectedFormat === "MASTER_NAME_FIRST_CSV"
        ? `Optimal format: Col 1 ($Name) loaded 100% cleanly (${items.length} unique Tally Stock Items).`
        : `Loaded ${items.length} unique Tally Stock Items with Name, Group & Base Unit.`,
    items,
  };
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

  // Pre-build lookup maps for instant exact & stripped matches across 6,200+ items
  const exactByUpper = new Map<string, TallyMasterStockCandidate[]>();
  const strippedByKey = new Map<string, TallyMasterStockCandidate[]>();
  const tokenIndex = new Map<string, TallyMasterStockCandidate[]>();

  for (const cand of masterCatalog) {
    const up = cand.name.trim().toUpperCase();
    const arrE = exactByUpper.get(up) || [];
    arrE.push(cand);
    exactByUpper.set(up, arrE);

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

    // Step 3: Narrow candidate pool via token inverted index + score top matches cleanly
    const shortlistMap = new Map<string, TallyMasterStockCandidate>();
    for (const tok of qSem.tokens) {
      const hits = tokenIndex.get(tok);
      if (!hits) continue;
      for (const h of hits) shortlistMap.set(h.id, h);
    }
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
      if (cand.baseUnit === boeUnit) score = Math.min(96, score + 6);
      else score = Math.max(0, score - 5);

      // Same 4-digit HSN adds gentle bonus (+4), NEVER disqualifies if HSN changed!
      if (boeHsn.length >= 4 && cand.hsnCode.startsWith(boeHsn.slice(0, 4)) && score >= 50) {
        score = Math.min(97, score + 4);
      }
      return { cand, score };
    });

    scored.sort((a, b) => b.score - a.score);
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

    return {
      matchedCandidate: top?.cand ?? null,
      matchedName: rawName,
      confidence: top?.score ?? 0,
      matchType: "NEW_ITEM",
      createNewInXml: true,
      hsnChangedFromMaster: false,
      reason: `No close Tally Master match (>=${thresholdPct}%) — will auto-create <STOCKITEM> in XML`,
      alternatives: alts,
    };
  });
}

function escXml(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function isoToYmd(iso: string): string {
  const m = (iso || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}${m[2]}${m[3]}` : "20260401";
}

function fmtSym(code: string): string {
  switch ((code || "USD").toUpperCase()) {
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
      return "$";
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
  buyerName: string;
  buyerGstin: string;
  buyerAddress1?: string;
  buyerAddress2?: string;
  buyerStateName?: string;
  buyerPincode?: string;
  currencyCode?: string;
  exchangeRate?: number;
  purchaseLedgerName?: string;
  bcdLedgerName?: string;
  swsLedgerName?: string;
  otherCustomDutyLedgerName?: string;
  dutyPayableLedgerName?: string;
  narration?: string;
  lines: TallyXmlPurchaseLineInput[];
}

/**
 * Generates a TallyPrime-compatible Import Purchase XML `<ENVELOPE>` containing:
 *   1. `<STOCKITEM ACTION="Create">` ONLY for lines flagged `createNewStockItem: true` (prevents duplicates!)
 *   2. Balanced `<VOUCHER VCHTYPE="Purchase" ACTION="Create" OBJVIEW="Invoice Voucher View">`
 *      modeled directly after real Utrakshi Import Purchase XML (`USI3834033`).
 */
export function buildTallyImportPurchaseXml(params: TallyXmlPurchaseBuildParams): string {
  const company = params.companyName?.trim() || "";
  const vchType = params.voucherTypeName?.trim() || "Purchase";
  const vDate = isoToYmd(params.voucherDateIso);
  const boeDate = isoToYmd(params.boeDateIso || params.voucherDateIso);
  const curCode = (params.currencyCode || "USD").trim().toUpperCase();
  const sym = fmtSym(curCode);
  const exRate = Number(params.exchangeRate || 1) || 1;
  const purLedger = params.purchaseLedgerName?.trim() || "IMPORT PURCHASE";
  const bcdLedger = params.bcdLedgerName?.trim() || "BCD";
  const swsLedger = params.swsLedgerName?.trim() || "SWS 10% NEW";
  const addlDutyLedger = params.otherCustomDutyLedgerName?.trim() || "CUSTOM DUTY OTHER";
  const dutyPayLedger = params.dutyPayableLedgerName?.trim() || "DUTY PAYABLE";
  const stateName = params.buyerStateName?.trim() || "Delhi";

  const chunks: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<ENVELOPE>`,
    ` <HEADER>`,
    `  <TALLYREQUEST>Import Data</TALLYREQUEST>`,
    ` </HEADER>`,
    ` <BODY>`,
    `  <IMPORTDATA>`,
    `   <REQUESTDESC>`,
    `    <REPORTNAME>Vouchers</REPORTNAME>`,
    `    <STATICVARIABLES>`,
    ...(company ? [`     <SVCURRENTCOMPANY>${escXml(company)}</SVCURRENTCOMPANY>`] : []),
    `    </STATICVARIABLES>`,
    `   </REQUESTDESC>`,
    `   <REQUESTDATA>`,
  ];

  // 1. Auto-create ONLY truly unmatched Stock Items (deduplicated)
  const createdNames = new Set<string>();
  for (const l of params.lines) {
    const nm = l.productName.trim();
    if (!nm || !l.createNewStockItem || createdNames.has(nm.toUpperCase())) continue;
    createdNames.add(nm.toUpperCase());
    const uom = (l.qtyUnit || "PCS").toUpperCase();
    const altUom = (l.altUnit || "").toUpperCase();
    const hsn = (l.hsnCode || "").replace(/\D/g, "");
    const igst = Number(l.igstRate || 0);
    const half = Number((igst / 2).toFixed(2));

    chunks.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF">`);
    chunks.push(`     <STOCKITEM NAME="${escXml(nm)}" ACTION="Create">`);
    chunks.push(`      <NAME>${escXml(nm)}</NAME>`);
    chunks.push(`      <PARENT>${escXml(l.stockGroupParent || "Check")}</PARENT>`);
    chunks.push(`      <CATEGORY>&#4; Not Applicable</CATEGORY>`);
    chunks.push(`      <DESCRIPTION>${escXml(l.productDesc || nm)}</DESCRIPTION>`);
    chunks.push(`      <BASEUNITS>${escXml(uom)}</BASEUNITS>`);
    chunks.push(
      `      <ADDITIONALUNITS>${altUom ? escXml(altUom) : "&#4; Not Applicable"}</ADDITIONALUNITS>`
    );
    chunks.push(`      <ISCOSTCENTRESON>No</ISCOSTCENTRESON>`);
    chunks.push(`      <ISBATCHWISEON>No</ISBATCHWISEON>`);
    if (hsn) {
      chunks.push(`      <HSNDETAILS.LIST>`);
      chunks.push(`       <APPLICABLEFROM>${vDate}</APPLICABLEFROM>`);
      chunks.push(`       <HSNCODE>${escXml(hsn)}</HSNCODE>`);
      chunks.push(`       <HSN>${escXml(l.productDesc || nm)}</HSN>`);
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
    chunks.push(`      <LANGUAGENAME.LIST><NAME.LIST TYPE="String"><NAME>${escXml(nm)}</NAME></NAME.LIST><LANGUAGEID> 1033</LANGUAGEID></LANGUAGENAME.LIST>`);
    chunks.push(`     </STOCKITEM>`);
    chunks.push(`    </TALLYMESSAGE>`);
  }

  // Compute balanced totals across all lines
  let totalBasicInr = 0;
  let totalBasicFx = 0;
  let totalBcd = 0;
  let totalSws = 0;
  let totalAddlCustoms = 0;
  const igstByRate = new Map<number, number>();

  const linePayloads = params.lines.map((l) => {
    const basicInr = Number((l.basicAmountInr || l.assessableValueInr || 0).toFixed(2));
    const amtFx =
      l.amountForex && l.amountForex > 0
        ? l.amountForex
        : curCode !== "INR" && exRate > 0
          ? basicInr / exRate
          : basicInr;
    const rateFx = l.rateForex && l.rateForex > 0 ? l.rateForex : l.quantity > 0 ? amtFx / l.quantity : 0;
    const rateInr = l.quantity > 0 ? basicInr / l.quantity : 0;
    const igstRate = Number(l.igstRate || 0);
    const lineIgst = Number(((l.taxableAmount * igstRate) / 100).toFixed(2));

    totalBasicInr += basicInr;
    totalBasicFx += amtFx;
    totalBcd += Number(l.bcdAmountInr || 0);
    totalSws += Number(l.swsAmountInr || 0);
    totalAddlCustoms += Number(l.caidcAmountInr || 0) + Number(l.otherCustomDutyInr || 0);
    igstByRate.set(igstRate, (igstByRate.get(igstRate) || 0) + lineIgst);

    return { line: l, basicInr, amtFx, rateFx, rateInr, lineIgst };
  });

  totalBasicInr = Number(totalBasicInr.toFixed(2));
  totalBcd = Number(totalBcd.toFixed(2));
  totalSws = Number(totalSws.toFixed(2));
  totalAddlCustoms = Number(totalAddlCustoms.toFixed(2));
  const totalIgst = Number(
    Array.from(igstByRate.values())
      .reduce((s, v) => s + v, 0)
      .toFixed(2)
  );
  const totalDutyPayable = Number((totalBcd + totalSws + totalAddlCustoms + totalIgst).toFixed(2));

  // 2. Import Purchase Voucher XML (strictly matching real Utrakshi Import Purchase schema)
  chunks.push(`    <TALLYMESSAGE xmlns:UDF="TallyUDF">`);
  chunks.push(`     <VOUCHER VCHTYPE="${escXml(vchType)}" ACTION="Create" OBJVIEW="Invoice Voucher View">`);
  chunks.push(`      <DATE>${vDate}</DATE>`);
  chunks.push(`      <EFFECTIVEDATE>${vDate}</EFFECTIVEDATE>`);
  chunks.push(`      <REFERENCEDATE>${boeDate}</REFERENCEDATE>`);
  chunks.push(`      <VCHSTATUSDATE>${vDate}</VCHSTATUSDATE>`);
  chunks.push(`      <VOUCHERTYPENAME>${escXml(vchType)}</VOUCHERTYPENAME>`);
  chunks.push(`      <VOUCHERNUMBER>${escXml(params.invoiceNo || params.boeNo)}</VOUCHERNUMBER>`);
  chunks.push(`      <REFERENCE>${escXml(params.boeNo || params.invoiceNo)}</REFERENCE>`);
  if (params.portCode) chunks.push(`      <PORTCODE>${escXml(params.portCode)}</PORTCODE>`);
  if (params.boeNo) {
    chunks.push(`      <BILLOFENTRYNO>${escXml(params.boeNo)}</BILLOFENTRYNO>`);
    chunks.push(`      <BILLOFENTRYDATE>${boeDate}</BILLOFENTRYDATE>`);
  }
  chunks.push(`      <COUNTRYOFRESIDENCE>${escXml(params.supplierCountry || "China")}</COUNTRYOFRESIDENCE>`);
  chunks.push(`      <PLACEOFSUPPLY>${escXml(stateName)}</PLACEOFSUPPLY>`);
  chunks.push(`      <PARTYNAME>${escXml(params.partyName)}</PARTYNAME>`);
  chunks.push(`      <PARTYLEDGERNAME>${escXml(params.partyName)}</PARTYLEDGERNAME>`);
  chunks.push(`      <PARTYMAILINGNAME>${escXml(params.partyName)}</PARTYMAILINGNAME>`);
  chunks.push(`      <BASICBASEPARTYNAME>${escXml(params.partyName)}</BASICBASEPARTYNAME>`);
  chunks.push(`      <BASICBUYERNAME>${escXml(params.buyerName)}</BASICBUYERNAME>`);
  if (params.buyerGstin) {
    chunks.push(`      <CMPGSTIN>${escXml(params.buyerGstin)}</CMPGSTIN>`);
    chunks.push(`      <CONSIGNEEGSTIN>${escXml(params.buyerGstin)}</CONSIGNEEGSTIN>`);
  }
  chunks.push(`      <CONSIGNEEMAILINGNAME>${escXml(params.buyerName)}</CONSIGNEEMAILINGNAME>`);
  if (params.buyerPincode) chunks.push(`      <CONSIGNEEPINCODE>${escXml(params.buyerPincode)}</CONSIGNEEPINCODE>`);
  chunks.push(`      <CONSIGNEESTATENAME>${escXml(stateName)}</CONSIGNEESTATENAME>`);
  chunks.push(`      <CMPGSTSTATE>${escXml(stateName)}</CMPGSTSTATE>`);
  chunks.push(`      <CONSIGNEECOUNTRYNAME>India</CONSIGNEECOUNTRYNAME>`);
  chunks.push(`      <VCHENTRYMODE>Item Invoice</VCHENTRYMODE>`);
  chunks.push(`      <PERSISTEDVIEW>Invoice Voucher View</PERSISTEDVIEW>`);
  chunks.push(`      <ISGSTOVERRIDDEN>Yes</ISGSTOVERRIDDEN>`);
  chunks.push(`      <ISELIGIBLEFORITC>Yes</ISELIGIBLEFORITC>`);
  chunks.push(`      <ISBOENOTAPPLICABLE>No</ISBOENOTAPPLICABLE>`);
  chunks.push(`      <ISCANCELLED>No</ISCANCELLED>`);
  chunks.push(`      <ISOPTIONAL>No</ISOPTIONAL>`);
  if (params.narration) chunks.push(`      <NARRATION>${escXml(params.narration)}</NARRATION>`);

  // Item Inventory Entries (debit = negative in Tally)
  for (const { line: l, basicInr, amtFx, rateFx, rateInr } of linePayloads) {
    const nm = l.productName.trim();
    const uom = (l.qtyUnit || "PCS").toUpperCase();
    const altSuffix =
      l.altQty && l.altQty > 0 && l.altUnit
        ? ` = ${Number(l.altQty).toFixed(4)} ${l.altUnit.toUpperCase()}`
        : "";
    const qtyStr = ` ${Number(l.quantity || 0).toFixed(4)} ${uom}${altSuffix}`;
    const rateStr =
      curCode !== "INR"
        ? `${rateFx.toFixed(4)} ${sym} = ₹ ${rateInr.toFixed(4)}/${uom}`
        : `${rateInr.toFixed(4)}/${uom}`;
    const amtStr =
      curCode !== "INR"
        ? `-${amtFx.toFixed(4)} ${sym} @ ₹ ${exRate.toFixed(4)}/ ${sym} = -₹ ${basicInr.toFixed(2)}`
        : `-${basicInr.toFixed(2)}`;
    const hsn = (l.hsnCode || "").replace(/\D/g, "");
    const igst = Number(l.igstRate || 0);
    const half = Number((igst / 2).toFixed(2));
    const godown = (l.godownName || "Main Location").trim();

    chunks.push(`      <ALLINVENTORYENTRIES.LIST>`);
    chunks.push(`       <STOCKITEMNAME>${escXml(nm)}</STOCKITEMNAME>`);
    if (l.productDesc && l.productDesc.trim() !== nm) {
      chunks.push(`       <BASICUSERDESCRIPTION.LIST TYPE="String"><BASICUSERDESCRIPTION>${escXml(l.productDesc.trim())}</BASICUSERDESCRIPTION></BASICUSERDESCRIPTION.LIST>`);
    }
    chunks.push(`       <GSTOVRDNTAXABILITY>Taxable</GSTOVRDNTAXABILITY>`);
    chunks.push(`       <GSTSOURCETYPE>Stock Item</GSTSOURCETYPE>`);
    chunks.push(`       <GSTITEMSOURCE>${escXml(nm)}</GSTITEMSOURCE>`);
    chunks.push(`       <HSNSOURCETYPE>Specify Details Here</HSNSOURCETYPE>`);
    chunks.push(`       <GSTOVRDNTYPEOFSUPPLY>Goods</GSTOVRDNTYPEOFSUPPLY>`);
    if (hsn) chunks.push(`       <GSTHSNNAME>${escXml(hsn)}</GSTHSNNAME>`);
    chunks.push(`       <GSTHSNDESCRIPTION>${escXml(l.productDesc || nm)}</GSTHSNDESCRIPTION>`);
    chunks.push(`       <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>`);
    chunks.push(`       <ISGSTASSESSABLEVALUEOVERRIDDEN>Yes</ISGSTASSESSABLEVALUEOVERRIDDEN>`);
    chunks.push(`       <RATE>${escXml(rateStr)}</RATE>`);
    chunks.push(`       <AMOUNT>${escXml(amtStr)}</AMOUNT>`);
    chunks.push(`       <GSTOVRDNASSESSABLEVALUE>-${Number(l.taxableAmount || 0).toFixed(2)}</GSTOVRDNASSESSABLEVALUE>`);
    chunks.push(`       <ACTUALQTY>${escXml(qtyStr)}</ACTUALQTY>`);
    chunks.push(`       <BILLEDQTY>${escXml(qtyStr)}</BILLEDQTY>`);
    chunks.push(`       <BATCHALLOCATIONS.LIST>`);
    chunks.push(`        <GODOWNNAME>${escXml(godown)}</GODOWNNAME>`);
    chunks.push(`        <BATCHNAME>Primary Batch</BATCHNAME>`);
    chunks.push(`        <AMOUNT>${escXml(amtStr)}</AMOUNT>`);
    chunks.push(`        <ACTUALQTY>${escXml(qtyStr)}</ACTUALQTY>`);
    chunks.push(`        <BILLEDQTY>${escXml(qtyStr)}</BILLEDQTY>`);
    chunks.push(`       </BATCHALLOCATIONS.LIST>`);
    chunks.push(`       <ACCOUNTINGALLOCATIONS.LIST>`);
    chunks.push(`        <LEDGERNAME>${escXml(purLedger)}</LEDGERNAME>`);
    chunks.push(`        <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>`);
    chunks.push(`        <AMOUNT>${escXml(amtStr)}</AMOUNT>`);
    chunks.push(`       </ACCOUNTINGALLOCATIONS.LIST>`);
    chunks.push(`       <RATEDETAILS.LIST><GSTRATEDUTYHEAD>CGST</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE> ${half}</GSTRATE></RATEDETAILS.LIST>`);
    chunks.push(`       <RATEDETAILS.LIST><GSTRATEDUTYHEAD>SGST/UTGST</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE> ${half}</GSTRATE></RATEDETAILS.LIST>`);
    chunks.push(`       <RATEDETAILS.LIST><GSTRATEDUTYHEAD>IGST</GSTRATEDUTYHEAD><GSTRATEVALUATIONTYPE>Based on Value</GSTRATEVALUATIONTYPE><GSTRATE> ${igst}</GSTRATE></RATEDETAILS.LIST>`);
    chunks.push(`      </ALLINVENTORYENTRIES.LIST>`);
  }

  // Balanced Accounting Ledger Entries (Credit > 0, Debit < 0)
  // A. Party Supplier Credit
  const partyAmtStr =
    curCode !== "INR"
      ? `${totalBasicFx.toFixed(4)} ${sym} @ ₹ ${exRate.toFixed(4)}/ ${sym} = ₹ ${totalBasicInr.toFixed(2)}`
      : `${totalBasicInr.toFixed(2)}`;
  chunks.push(`      <LEDGERENTRIES.LIST>`);
  chunks.push(`       <LEDGERNAME>${escXml(params.partyName)}</LEDGERNAME>`);
  chunks.push(`       <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>`);
  chunks.push(`       <ISPARTYLEDGER>Yes</ISPARTYLEDGER>`);
  chunks.push(`       <AMOUNT>${escXml(partyAmtStr)}</AMOUNT>`);
  chunks.push(`       <BILLALLOCATIONS.LIST>`);
  chunks.push(`        <NAME>${escXml(params.invoiceNo || params.boeNo)}</NAME>`);
  chunks.push(`        <BILLTYPE>New Ref</BILLTYPE>`);
  chunks.push(`        <AMOUNT>${escXml(partyAmtStr)}</AMOUNT>`);
  chunks.push(`       </BILLALLOCATIONS.LIST>`);
  chunks.push(`      </LEDGERENTRIES.LIST>`);

  // B. Input IGST Ledgers grouped by GST Rate (Debit)
  for (const [ratePct, amt] of igstByRate.entries()) {
    if (amt <= 0) continue;
    const ledgerNm = ratePct > 0 ? `INPUT IGST ${ratePct}%` : "INPUT IGST";
    chunks.push(`      <LEDGERENTRIES.LIST>`);
    chunks.push(`       <RATEOFINVOICETAX.LIST TYPE="Number"><RATEOFINVOICETAX> ${ratePct}</RATEOFINVOICETAX></RATEOFINVOICETAX.LIST>`);
    chunks.push(`       <LEDGERNAME>${escXml(ledgerNm)}</LEDGERNAME>`);
    chunks.push(`       <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>`);
    chunks.push(`       <ISPARTYLEDGER>No</ISPARTYLEDGER>`);
    chunks.push(`       <AMOUNT>-${amt.toFixed(2)}</AMOUNT>`);
    chunks.push(`      </LEDGERENTRIES.LIST>`);
  }

  // C. BCD & SWS & Other Customs Duty (Appropriate by Value -> adds onto landed item cost in Tally!)
  if (totalBcd > 0) {
    chunks.push(`      <LEDGERENTRIES.LIST>`);
    chunks.push(`       <ADDLALLOCTYPE>Appropriate by Value</ADDLALLOCTYPE>`);
    chunks.push(`       <LEDGERNAME>${escXml(bcdLedger)}</LEDGERNAME>`);
    chunks.push(`       <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>`);
    chunks.push(`       <ISPARTYLEDGER>No</ISPARTYLEDGER>`);
    chunks.push(`       <AMOUNT>-${totalBcd.toFixed(2)}</AMOUNT>`);
    chunks.push(`      </LEDGERENTRIES.LIST>`);
  }
  if (totalSws > 0) {
    chunks.push(`      <LEDGERENTRIES.LIST>`);
    chunks.push(`       <ADDLALLOCTYPE>Appropriate by Value</ADDLALLOCTYPE>`);
    chunks.push(`       <LEDGERNAME>${escXml(swsLedger)}</LEDGERNAME>`);
    chunks.push(`       <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>`);
    chunks.push(`       <ISPARTYLEDGER>No</ISPARTYLEDGER>`);
    chunks.push(`       <AMOUNT>-${totalSws.toFixed(2)}</AMOUNT>`);
    chunks.push(`      </LEDGERENTRIES.LIST>`);
  }
  if (totalAddlCustoms > 0) {
    chunks.push(`      <LEDGERENTRIES.LIST>`);
    chunks.push(`       <ADDLALLOCTYPE>Appropriate by Value</ADDLALLOCTYPE>`);
    chunks.push(`       <LEDGERNAME>${escXml(addlDutyLedger)}</LEDGERNAME>`);
    chunks.push(`       <ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>`);
    chunks.push(`       <ISPARTYLEDGER>No</ISPARTYLEDGER>`);
    chunks.push(`       <AMOUNT>-${totalAddlCustoms.toFixed(2)}</AMOUNT>`);
    chunks.push(`      </LEDGERENTRIES.LIST>`);
  }

  // D. DUTY PAYABLE Credit balancing all customs duties + IGST
  if (totalDutyPayable > 0) {
    chunks.push(`      <LEDGERENTRIES.LIST>`);
    chunks.push(`       <LEDGERNAME>${escXml(dutyPayLedger)}</LEDGERNAME>`);
    chunks.push(`       <ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE>`);
    chunks.push(`       <ISPARTYLEDGER>No</ISPARTYLEDGER>`);
    chunks.push(`       <AMOUNT>${totalDutyPayable.toFixed(2)}</AMOUNT>`);
    chunks.push(`      </LEDGERENTRIES.LIST>`);
  }

  chunks.push(`     </VOUCHER>`);
  chunks.push(`    </TALLYMESSAGE>`);
  chunks.push(`   </REQUESTDATA>`);
  chunks.push(`  </IMPORTDATA>`);
  chunks.push(` </BODY>`);
  chunks.push(`</ENVELOPE>`);

  return chunks.join("\n");
}
