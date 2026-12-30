import zlib from "node:zlib";

export interface ParsedWorkbookSheet {
  name: string;
  target: string;
  rows: string[][];
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (m, hex) => {
      const cp = parseInt(hex, 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&#(\d+);/g, (m, dec) => {
      const cp = parseInt(dec, 10);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    })
    .replace(/&amp;/g, "&");
}

function stripTags(xml: string): string {
  return decodeXmlEntities(xml.replace(/<[^>]+>/g, ""));
}

function colLettersToIndex(colRef: string): number {
  let col = 0;
  for (let i = 0; i < colRef.length; i++) {
    const code = colRef.charCodeAt(i);
    if (code >= 65 && code <= 90) {
      col = col * 26 + (code - 64);
    }
  }
  return Math.max(0, col - 1);
}

/** Extract entries from an in-memory ZIP archive via Central Directory so data-descriptor flags (Excel XLSM) work cleanly. */
function readZipEntries(buffer: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  // Locate End of Central Directory (PK\x05\x06) scanning backwards from end
  const minOffset = Math.max(0, buffer.length - 65558);
  let eocdOffset = -1;
  for (let i = buffer.length - 22; i >= minOffset; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) return files;

  const cdEntries = buffer.readUInt16LE(eocdOffset + 10);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);
  let ptr = cdOffset;

  const MAX_ENTRY_BYTES = 64 * 1024 * 1024;
  const MAX_TOTAL_BYTES = 128 * 1024 * 1024;
  let totalUncompressed = 0;

  for (let e = 0; e < cdEntries && ptr + 46 <= buffer.length; e++) {
    if (buffer.readUInt32LE(ptr) !== 0x02014b50) break;
    const method = buffer.readUInt16LE(ptr + 10);
    const compSize = buffer.readUInt32LE(ptr + 20);
    const nameLen = buffer.readUInt16LE(ptr + 28);
    const extraLen = buffer.readUInt16LE(ptr + 30);
    const commentLen = buffer.readUInt16LE(ptr + 32);
    const localHeaderOffset = buffer.readUInt32LE(ptr + 42);
    if (ptr + 46 + nameLen > buffer.length) break;
    const fileName = buffer.toString("utf8", ptr + 46, ptr + 46 + nameLen);
    ptr += 46 + nameLen + extraLen + commentLen;

    if (
      fileName.endsWith("/") ||
      localHeaderOffset + 30 > buffer.length ||
      buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50 ||
      totalUncompressed >= MAX_TOTAL_BYTES
    ) {
      continue;
    }

    const lhNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    if (dataStart + compSize > buffer.length) continue;

    const slice = buffer.subarray(dataStart, dataStart + compSize);
    try {
      const remaining = Math.min(MAX_ENTRY_BYTES, MAX_TOTAL_BYTES - totalUncompressed);
      if (method === 0) {
        if (slice.length <= remaining) {
          totalUncompressed += slice.length;
          files.set(fileName, Buffer.from(slice));
        }
      } else if (method === 8) {
        const inflated = zlib.inflateRawSync(slice, { maxOutputLength: remaining });
        totalUncompressed += inflated.length;
        files.set(fileName, inflated);
      }
    } catch {
      // Skip unreadable or zip-bomb oversized entry rather than crashing process
    }
  }
  return files;
}

function parseSharedStrings(xml: string): string[] {
  const cleanXml = xml.replace(/<(\/?)[a-zA-Z0-9_-]+:/g, "<$1");
  const out: string[] = [];
  let pos = 0;
  while (pos < cleanXml.length) {
    const siStart = cleanXml.indexOf("<si", pos);
    if (siStart < 0) break;
    const chAfter = cleanXml.charCodeAt(siStart + 3);
    if (chAfter > 32 && chAfter !== 62 && chAfter !== 47) {
      pos = siStart + 3;
      continue;
    }
    const gt = cleanXml.indexOf(">", siStart + 3);
    if (gt < 0) break;
    if (cleanXml.charCodeAt(gt - 1) === 47) {
      out.push("");
      pos = gt + 1;
      continue;
    }
    const siEnd = cleanXml.indexOf("</si>", gt + 1);
    if (siEnd < 0) break;
    pos = siEnd + 5;

    const inner = cleanXml.slice(gt + 1, siEnd);
    const parts: string[] = [];
    let tPos = 0;
    while (tPos < inner.length) {
      const tStart = inner.indexOf("<t", tPos);
      if (tStart < 0) break;
      const tc = inner.charCodeAt(tStart + 2);
      if (tc > 32 && tc !== 62 && tc !== 47) {
        tPos = tStart + 2;
        continue;
      }
      const tGt = inner.indexOf(">", tStart + 2);
      if (tGt < 0) break;
      if (inner.charCodeAt(tGt - 1) === 47) {
        tPos = tGt + 1;
        continue;
      }
      const tEnd = inner.indexOf("</t>", tGt + 1);
      if (tEnd < 0) break;
      tPos = tEnd + 4;
      parts.push(decodeXmlEntities(inner.slice(tGt + 1, tEnd)));
    }
    out.push(parts.length > 0 ? parts.join("") : stripTags(inner));
  }
  return out;
}

function parseWorksheetRows(xml: string, sharedStrings: string[], maxRows = 400): string[][] {
  const cleanXml = xml.replace(/<(\/?)[a-zA-Z0-9_-]+:/g, "<$1");
  const rows: string[][] = [];
  const maxScannedRows = Math.max(maxRows * 12, 5000);
  let pos = 0;
  let scannedRows = 0;

  while (rows.length < maxRows && scannedRows < maxScannedRows && pos < cleanXml.length) {
    const rowStart = cleanXml.indexOf("<row", pos);
    if (rowStart < 0) break;
    const chAfter = cleanXml.charCodeAt(rowStart + 4);
    if (chAfter > 32 && chAfter !== 62 && chAfter !== 47) {
      pos = rowStart + 4;
      continue;
    }
    const gt = cleanXml.indexOf(">", rowStart + 4);
    if (gt < 0) break;
    scannedRows++;
    if (cleanXml.charCodeAt(gt - 1) === 47) {
      pos = gt + 1;
      continue;
    }
    const rowEnd = cleanXml.indexOf("</row>", gt + 1);
    if (rowEnd < 0) break;
    pos = rowEnd + 6;

    const rowInner = cleanXml.slice(gt + 1, rowEnd);
    const rowVals: string[] = [];
    let cPos = 0;
    let fallbackCol = 0;
    while (cPos < rowInner.length) {
      const cStart = rowInner.indexOf("<c", cPos);
      if (cStart < 0) break;
      const cNext = rowInner.charCodeAt(cStart + 2);
      if (cNext > 32 && cNext !== 62 && cNext !== 47) {
        cPos = cStart + 2;
        continue;
      }
      const cGt = rowInner.indexOf(">", cStart + 2);
      if (cGt < 0) break;
      const attrs = rowInner.slice(cStart + 2, cGt);
      if (rowInner.charCodeAt(cGt - 1) === 47) {
        // Self-closing empty <c .../> cell: advance cursor and preserve explicit column ref (e.g. D2)
        const emptyRef = attrs.match(/\br="([A-Za-z]+)\d+"/);
        fallbackCol = emptyRef ? colLettersToIndex(emptyRef[1].toUpperCase()) + 1 : fallbackCol + 1;
        cPos = cGt + 1;
        continue;
      }
      const cEnd = rowInner.indexOf("</c>", cGt + 1);
      if (cEnd < 0) break;
      cPos = cEnd + 4;

      const cellBody = rowInner.slice(cGt + 1, cEnd);
      const refMatch = attrs.match(/\br="([A-Za-z]+)\d+"/);
      const colIdx = refMatch ? colLettersToIndex(refMatch[1].toUpperCase()) : fallbackCol;
      fallbackCol = colIdx + 1;
      const typeMatch = attrs.match(/\bt="([^"]+)"/);
      const cellType = typeMatch ? typeMatch[1] : "";

      let val = "";
      if (cellType === "inlineStr") {
        const isMatch = cellBody.match(/<is\b[^>]*>([\s\S]*?)<\/is>/);
        val = isMatch ? stripTags(isMatch[1]) : "";
      } else {
        const vMatch = cellBody.match(/<v\b[^>]*>([\s\S]*?)<\/v>/);
        const rawV = vMatch ? decodeXmlEntities(vMatch[1]) : "";
        if (cellType === "s" && rawV !== "") {
          const sIdx = Number(rawV);
          val = Number.isInteger(sIdx) && sIdx >= 0 && sIdx < sharedStrings.length ? sharedStrings[sIdx] : "";
        } else if (cellType === "b") {
          val = rawV === "1" ? "TRUE" : "FALSE";
        } else {
          val = rawV;
        }
      }

      while (rowVals.length <= colIdx) rowVals.push("");
      rowVals[colIdx] = val.trim();
    }
    if (rowVals.some((c) => c !== "")) {
      rows.push(rowVals);
    }
  }
  return rows;
}

/** Zero-dependency .xlsx / .xlsm workbook reader for Node API routes and offline scripts. */
export function readXlsxWorkbookFromBuffer(buffer: Buffer, maxRowsPerSheet = 400): ParsedWorkbookSheet[] {
  const entries = readZipEntries(buffer);
  const wbBuf = entries.get("xl/workbook.xml");
  if (!wbBuf) return [];

  const relsBuf = entries.get("xl/_rels/workbook.xml.rels");
  const ssBuf = entries.get("xl/sharedStrings.xml");
  const sharedStrings = ssBuf ? parseSharedStrings(ssBuf.toString("utf8")) : [];

  const relMap = new Map<string, string>();
  if (relsBuf) {
    const relsXml = relsBuf.toString("utf8");
    const relRx = /<Relationship\b([^>]+)\/?>/g;
    let rm: RegExpExecArray | null;
    while ((rm = relRx.exec(relsXml)) !== null) {
      const attrs = rm[1];
      const idM = attrs.match(/\bId="([^"]+)"/);
      const tgtM = attrs.match(/\bTarget="([^"]+)"/);
      if (idM && tgtM) {
        const clean = tgtM[1].replace(/^\/+/, "").replace(/^(\.\.\/)+/, "");
        relMap.set(idM[1], clean.startsWith("xl/") ? clean : `xl/${clean}`);
      }
    }
  }

  const wbXml = wbBuf.toString("utf8").replace(/<(\/?)[a-zA-Z0-9_-]+:/g, "<$1");
  const sheets: ParsedWorkbookSheet[] = [];
  const shRx = /<sheet\b([^>]+)\/?>/g;
  let sm: RegExpExecArray | null;
  while ((sm = shRx.exec(wbXml)) !== null) {
    const attrs = sm[1];
    const nameM = attrs.match(/\bname="([^"]+)"/);
    const ridM = attrs.match(/\br:id="([^"]+)"/) ?? attrs.match(/\bid="([^"]+)"/);
    const target = (ridM && relMap.get(ridM[1])) || "";
    const shBuf = target ? entries.get(target) : undefined;
    if (!shBuf) continue;
    const rows = parseWorksheetRows(shBuf.toString("utf8"), sharedStrings, maxRowsPerSheet);
    sheets.push({
      name: nameM ? decodeXmlEntities(nameM[1]) : target,
      target,
      rows,
    });
  }
  return sheets;
}
