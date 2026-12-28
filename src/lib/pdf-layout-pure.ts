import zlib from "node:zlib";

interface PositionedRun {
  x: number;
  y: number;
  fontSize: number;
  text: string;
}

const MAX_INFLATE_PER_STREAM = 16 * 1024 * 1024;
const MAX_TOTAL_INFLATE = 48 * 1024 * 1024;

function decodeAscii85(raw: string): Buffer {
  const bytes: number[] = [];
  let group: number[] = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw.charCodeAt(i);
    // whitespace
    if (ch <= 32) continue;
    // leading '<~' ONLY at stream start (never skip '<' right before EOD '~>'!)
    if (bytes.length === 0 && group.length === 0 && ch === 60 && raw.charCodeAt(i + 1) === 126) {
      i++;
      continue;
    }
    // end-of-data '~>'
    if (ch === 126) break;
    if (ch === 122 && group.length === 0) {
      // 'z' shorthand for 4 zero bytes
      bytes.push(0, 0, 0, 0);
      continue;
    }
    if (ch < 33 || ch > 117) continue;
    group.push(ch - 33);
    if (group.length === 5) {
      let val = 0;
      for (const g of group) val = val * 85 + g;
      bytes.push((val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff);
      group = [];
    }
  }
  if (group.length > 1) {
    const pad = 5 - group.length;
    while (group.length < 5) group.push(84);
    let val = 0;
    for (const g of group) val = val * 85 + g;
    const tail = [(val >>> 24) & 0xff, (val >>> 16) & 0xff, (val >>> 8) & 0xff, val & 0xff];
    for (let k = 0; k < 4 - pad; k++) bytes.push(tail[k]);
  }
  return Buffer.from(bytes);
}

function decodeStreamBytes(dict: string, bodyLatin1: string, budget: { used: number }): Buffer | null {
  if (budget.used >= MAX_TOTAL_INFLATE) return null;
  const trimmed = bodyLatin1.replace(/^\r?\n/, "").replace(/\r?\n$/, "");
  const isA85 = /\/ASCII85Decode\b/.test(dict) || /\/A85\b/.test(dict);
  const isFlate = /\/FlateDecode\b/.test(dict) || /\/Fl\b/.test(dict);
  const isDct = /\/DCTDecode\b/.test(dict);
  const isImage = /\/Subtype\s*\/Image\b/.test(dict);
  if (isDct || isImage) return null;

  try {
    let data = isA85 ? decodeAscii85(trimmed) : Buffer.from(trimmed, "latin1");
    if (isFlate) {
      const cap = Math.min(MAX_INFLATE_PER_STREAM, MAX_TOTAL_INFLATE - budget.used);
      if (cap <= 0) return null;
      data = zlib.inflateSync(data, { maxOutputLength: cap });
    } else if (data.length > MAX_INFLATE_PER_STREAM) {
      return null;
    }
    budget.used += data.length;
    return data;
  } catch {
    return null;
  }
}

function parseToUnicodeCmap(cmapText: string): Map<number, string> {
  const map = new Map<number, string>();
  const hexToStr = (hex: string): string => {
    const clean = hex.replace(/\s+/g, "");
    if (!clean) return "";
    if (clean.length % 4 === 0 && clean.length >= 4) {
      let out = "";
      for (let i = 0; i < clean.length; i += 4) {
        const cp = parseInt(clean.slice(i, i + 4), 16);
        if (Number.isFinite(cp) && cp > 0) out += String.fromCharCode(cp);
      }
      return out;
    }
    const cp = parseInt(clean, 16);
    return Number.isFinite(cp) && cp > 0 ? String.fromCharCode(cp) : "";
  };

  for (const bm of cmapText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const row of bm[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const src = parseInt(row[1], 16);
      if (Number.isFinite(src)) map.set(src, hexToStr(row[2]));
    }
  }
  for (const rm of cmapText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    for (const row of rm[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const lo = parseInt(row[1], 16);
      const hi = parseInt(row[2], 16);
      const dstStart = parseInt(row[3], 16);
      if (Number.isFinite(lo) && Number.isFinite(hi) && Number.isFinite(dstStart) && hi >= lo && hi - lo < 4096) {
        for (let c = 0; c <= hi - lo; c++) {
          map.set(lo + c, String.fromCharCode(dstStart + c));
        }
      }
    }
  }
  return map;
}

function unescapePdfLiteral(raw: string): string {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch === "\\" && i + 1 < raw.length) {
      const nx = raw[++i];
      if (nx === "n") out += "\n";
      else if (nx === "r") out += "\r";
      else if (nx === "t") out += "\t";
      else if (nx === "b") out += "\b";
      else if (nx === "f") out += "\f";
      else if (nx === "(" || nx === ")" || nx === "\\") out += nx;
      else if (nx === "\r" || nx === "\n") {
        if (nx === "\r" && raw[i + 1] === "\n") i++;
      } else if (nx >= "0" && nx <= "7") {
        let oct = nx;
        if (raw[i + 1] >= "0" && raw[i + 1] <= "7") oct += raw[++i];
        if (raw[i + 1] >= "0" && raw[i + 1] <= "7") oct += raw[++i];
        out += String.fromCharCode(parseInt(oct, 8));
      } else {
        out += nx;
      }
    } else {
      out += ch;
    }
  }
  return out;
}

function decodePdfHexString(hexRaw: string, globalCmap: Map<number, string>): string {
  const hex = hexRaw.replace(/\s+/g, "");
  if (!hex) return "";
  if (/^FEFF/i.test(hex)) {
    let out = "";
    for (let i = 4; i + 3 < hex.length; i += 4) {
      out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
    }
    return out;
  }
  // Try 2-byte CMap first (common in Excel/ReportLab CID subsets)
  if (globalCmap.size > 0 && hex.length >= 4 && hex.length % 4 === 0) {
    let mapped = "";
    let hits = 0;
    for (let i = 0; i < hex.length; i += 4) {
      const code = parseInt(hex.slice(i, i + 4), 16);
      const val = globalCmap.get(code);
      if (val !== undefined) {
        mapped += val;
        hits++;
      } else {
        mapped += String.fromCharCode(code);
      }
    }
    if (hits > 0) return mapped;
  }
  if (globalCmap.size > 0 && hex.length % 2 === 0) {
    let mapped = "";
    let hits = 0;
    for (let i = 0; i < hex.length; i += 2) {
      const code = parseInt(hex.slice(i, i + 2), 16);
      const val = globalCmap.get(code);
      if (val !== undefined) {
        mapped += val;
        hits++;
      } else {
        mapped += String.fromCharCode(code);
      }
    }
    if (hits > 0) return mapped;
  }
  let out = "";
  for (let i = 0; i + 1 < hex.length; i += 2) {
    const code = parseInt(hex.slice(i, i + 2), 16);
    if (code >= 32 && code <= 126) out += String.fromCharCode(code);
    else if (code === 0) continue;
    else out += String.fromCharCode(code);
  }
  return out;
}

type Matrix6 = [number, number, number, number, number, number];

function mulMat(a: Matrix6, b: Matrix6): Matrix6 {
  return [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4],
    a[4] * b[1] + a[5] * b[3] + b[5],
  ];
}

function parseContentStreamToRuns(
  content: string,
  globalCmap: Map<number, string>,
  fontNameCmaps?: Map<string, Map<number, string>>
): PositionedRun[] {
  const runs: PositionedRun[] = [];
  const gStack: Matrix6[] = [];
  let ctm: Matrix6 = [1, 0, 0, 1, 0, 0];
  let tm: Matrix6 = [1, 0, 0, 1, 0, 0];
  let tlm: Matrix6 = [1, 0, 0, 1, 0, 0];
  let leading = 0;
  let fontSize = 8;
  let activeFontName = "";
  let lastNameToken = "";
  let inText = false;

  const mapLiteralWithFontCmap = (s: string): string => {
    const fMap = activeFontName && fontNameCmaps ? fontNameCmaps.get(activeFontName) : undefined;
    if (!fMap || fMap.size === 0) return s;
    let out = "";
    for (let k = 0; k < s.length; k++) {
      const code = s.charCodeAt(k);
      const mapped = fMap.get(code);
      out += mapped !== undefined ? mapped : s[k];
    }
    return out;
  };

  const nums: number[] = [];
  const emitText = (txt: string) => {
    const clean = txt.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
    if (!clean.trim()) return;
    const trm = mulMat(tm, ctm);
    const x = trm[4];
    const y = trm[5];
    const effFs = Math.max(4, Math.min(36, Math.abs(fontSize * (Math.hypot(trm[0], trm[1]) || 1))));
    runs.push({ x, y, fontSize: effFs, text: clean });
    // Advance tm.x approximately so consecutive Tj calls on same line stay ordered
    tm[4] += clean.length * effFs * 0.48;
  };

  let i = 0;
  const len = content.length;
  const readLiteral = (): string => {
    let depth = 1;
    let buf = "";
    i++; // skip '('
    while (i < len && depth > 0) {
      const ch = content[i];
      if (ch === "\\" && i + 1 < len) {
        buf += ch + content[i + 1];
        i += 2;
      } else if (ch === "(") {
        depth++;
        buf += ch;
        i++;
      } else if (ch === ")") {
        depth--;
        if (depth > 0) buf += ch;
        i++;
      } else {
        buf += ch;
        i++;
      }
    }
    return mapLiteralWithFontCmap(unescapePdfLiteral(buf));
  };
  const readHex = (): string => {
    i++; // skip '<'
    const end = content.indexOf(">", i);
    if (end < 0) {
      i = len;
      return "";
    }
    const raw = content.slice(i, end);
    i = end + 1;
    return decodePdfHexString(raw, globalCmap);
  };
  const pendingStrings: string[] = [];

  while (i < len) {
    const ch = content.charCodeAt(i);
    if (ch <= 32) {
      i++;
      continue;
    }
    // Comment
    if (ch === 37) {
      while (i < len && content.charCodeAt(i) !== 10 && content.charCodeAt(i) !== 13) i++;
      continue;
    }
    // Literal string
    if (ch === 40) {
      pendingStrings.push(readLiteral());
      continue;
    }
    // Hex string or dict '<<'
    if (ch === 60) {
      if (content.charCodeAt(i + 1) === 60) {
        // skip dict << ... >>
        let depth = 1;
        i += 2;
        while (i < len && depth > 0) {
          if (content[i] === "<" && content[i + 1] === "<") {
            depth++;
            i += 2;
          } else if (content[i] === ">" && content[i + 1] === ">") {
            depth--;
            i += 2;
          } else {
            i++;
          }
        }
        continue;
      }
      pendingStrings.push(readHex());
      continue;
    }
    // TJ array
    if (ch === 91) {
      i++;
      let arrText = "";
      while (i < len && content.charCodeAt(i) !== 93) {
        const ac = content.charCodeAt(i);
        if (ac <= 32) {
          i++;
        } else if (ac === 40) {
          arrText += readLiteral();
        } else if (ac === 60) {
          arrText += readHex();
        } else if (ac === 45 || (ac >= 48 && ac <= 57) || ac === 46) {
          const st = i;
          i++;
          while (i < len && ((content.charCodeAt(i) >= 48 && content.charCodeAt(i) <= 57) || content[i] === ".")) i++;
          const kern = Number(content.slice(st, i));
          if (Number.isFinite(kern) && kern < -160) arrText += " ";
        } else {
          i++;
        }
      }
      if (i < len) i++; // skip ']'
      pendingStrings.push(arrText);
      continue;
    }
    // Name '/...'
    if (ch === 47) {
      i++;
      const nSt = i;
      while (i < len && content.charCodeAt(i) > 32 && !"()<>[]{}/%".includes(content[i])) i++;
      lastNameToken = content.slice(nSt, i);
      continue;
    }
    // Number
    if (ch === 45 || ch === 43 || ch === 46 || (ch >= 48 && ch <= 57)) {
      const st = i;
      i++;
      while (i < len && ((content.charCodeAt(i) >= 48 && content.charCodeAt(i) <= 57) || content[i] === ".")) i++;
      const n = Number(content.slice(st, i));
      if (Number.isFinite(n)) nums.push(n);
      continue;
    }
    // Operator word (strictly advance on stray delimiters so malformed streams can never loop)
    const st = i;
    while (i < len && content.charCodeAt(i) > 32 && !"()<>[]{}/%".includes(content[i])) i++;
    if (i === st) {
      i++;
      continue;
    }
    const op = content.slice(st, i);

    if (op === "q") {
      gStack.push([...ctm]);
      nums.length = 0;
    } else if (op === "Q") {
      ctm = gStack.pop() ?? [1, 0, 0, 1, 0, 0];
      nums.length = 0;
    } else if (op === "cm" && nums.length >= 6) {
      const m6 = nums.slice(-6) as Matrix6;
      ctm = mulMat(m6, ctm);
      nums.length = 0;
    } else if (op === "BT") {
      inText = true;
      tm = [1, 0, 0, 1, 0, 0];
      tlm = [1, 0, 0, 1, 0, 0];
      nums.length = 0;
      pendingStrings.length = 0;
    } else if (op === "ET") {
      inText = false;
      nums.length = 0;
      pendingStrings.length = 0;
    } else if (op === "Tf" && nums.length >= 1) {
      fontSize = Math.abs(nums[nums.length - 1]) || 8;
      if (lastNameToken) activeFontName = lastNameToken;
      nums.length = 0;
    } else if (op === "TL" && nums.length >= 1) {
      leading = nums[nums.length - 1];
      nums.length = 0;
    } else if (op === "Tm" && nums.length >= 6) {
      tm = nums.slice(-6) as Matrix6;
      tlm = [...tm];
      nums.length = 0;
    } else if ((op === "Td" || op === "TD") && nums.length >= 2) {
      const tx = nums[nums.length - 2];
      const ty = nums[nums.length - 1];
      if (op === "TD") leading = -ty;
      tlm = mulMat([1, 0, 0, 1, tx, ty], tlm);
      tm = [...tlm];
      nums.length = 0;
    } else if (op === "T*") {
      tlm = mulMat([1, 0, 0, 1, 0, -leading], tlm);
      tm = [...tlm];
      nums.length = 0;
    } else if ((op === "Tj" || op === "TJ") && inText) {
      const str = pendingStrings.join("");
      pendingStrings.length = 0;
      if (str) emitText(str);
      nums.length = 0;
    } else if (op === "'" && inText) {
      tlm = mulMat([1, 0, 0, 1, 0, -leading], tlm);
      tm = [...tlm];
      const str = pendingStrings.join("");
      pendingStrings.length = 0;
      if (str) emitText(str);
      nums.length = 0;
    } else if (op === '"' && inText) {
      tlm = mulMat([1, 0, 0, 1, 0, -leading], tlm);
      tm = [...tlm];
      const str = pendingStrings.join("");
      pendingStrings.length = 0;
      if (str) emitText(str);
      nums.length = 0;
    } else {
      nums.length = 0;
      if (op !== "re" && op !== "m" && op !== "l" && op !== "c" && op !== "S" && op !== "s" && op !== "f" && op !== "f*" && op !== "B*" && op !== "W*") {
        pendingStrings.length = 0;
      }
    }
  }
  return runs;
}

function layoutRunsToText(runs: PositionedRun[]): string {
  if (runs.length === 0) return "";
  // Filter out floating digital-signature watermark boxes only when they sit alone
  const sorted = [...runs].sort((a, b) => b.y - a.y || a.x - b.x);
  const rows: Array<{ y: number; runs: PositionedRun[] }> = [];
  for (const r of sorted) {
    const tol = Math.max(2.0, Math.min(4.0, r.fontSize * 0.35));
    const existing = rows.find((row) => Math.abs(row.y - r.y) <= tol);
    if (existing) {
      existing.runs.push(r);
    } else {
      rows.push({ y: r.y, runs: [r] });
    }
  }
  rows.sort((a, b) => b.y - a.y);

  const lines: string[] = [];
  for (const row of rows) {
    row.runs.sort((a, b) => a.x - b.x);
    let line = "";
    let prevRightX = 0;
    let prevRightCol = 0;
    for (const r of row.runs) {
      const txt = r.text.trim();
      if (!txt) continue;
      // Scale x points (~30..580) onto a ~165-char layout grid matching pdftotext -layout column spacing
      const startCol = Math.max(0, Math.round((r.x - 24) / 3.4));
      const estWidth = Math.max(txt.length * r.fontSize * 0.48, r.fontSize * 0.35);
      if (line.length === 0) {
        line = " ".repeat(Math.min(20, startCol)) + txt;
        prevRightCol = line.length;
        prevRightX = r.x + estWidth;
      } else {
        const ptGap = r.x - prevRightX;
        const fs = Math.max(5, Math.min(18, r.fontSize || 8));
        // Keep tight-kerning / single-glyph PDF runs (e.g. NIC E-Way Bill "G"+"S"+"T"+"I"+"N") joined without fake spaces!
        let sep = "";
        if (txt.length <= 2 && ptGap < fs * 0.32 && prevRightX > 0 && r.x >= prevRightX - fs * 0.45) {
          sep = "";
        } else if (ptGap < fs * 0.22 && r.x >= prevRightX - fs * 0.45) {
          sep = "";
        } else if (ptGap < fs * 0.95) {
          sep = " ";
        } else {
          const gap = Math.max(startCol - prevRightCol, ptGap > fs * 1.8 ? 2 : 1);
          sep = " ".repeat(Math.min(120, gap));
        }
        line += sep + txt;
        prevRightCol = line.length;
        prevRightX = Math.max(prevRightX, r.x + estWidth);
      }
    }
    if (line.trim()) lines.push(line.replace(/\s+$/, ""));
  }
  return lines.join("\n");
}

/**
 * Pure-Node.js PDF text-layout extractor supporting:
 * - Both `/FlateDecode` AND ICEGATE's `[/ASCII85Decode /FlateDecode]` page streams
 * - `ToUnicode` CMap hex strings (Excel / ReportLab / iText PDFs)
 * - Exact X/Y coordinate row grouping & column spacing comparable to `pdftotext -layout`
 * Zero external binaries (`pdftotext`/`tesseract`) required.
 */
export function extractPdfLayoutPagesPureNode(buf: Buffer, maxPages = 120): string[] {
  const s = buf.toString("latin1");
  const budget = { used: 0 };
  const decodedStreams: Array<{ dict: string; text: string }> = [];
  const globalCmap = new Map<number, string>();
  const cmapByObjNum = new Map<number, Map<number, string>>();

  // Index Font object -> ToUnicode stream object number and Resource FontName -> Font object number
  const fontObjToCmapObj = new Map<number, number>();
  for (const fm of s.matchAll(/(\d+)\s+0\s+obj\s*<<([^>]*?\/ToUnicode\s+(\d+)\s+0\s+R[^>]*?)>>/g)) {
    const fObj = Number(fm[1]);
    const tuObj = Number(fm[3]);
    if (Number.isFinite(fObj) && Number.isFinite(tuObj)) fontObjToCmapObj.set(fObj, tuObj);
  }
  const fontNameToObjNum = new Map<string, number>();
  for (const rm of s.matchAll(/\/Font\s*<<([^>]+)>>/g)) {
    for (const pair of rm[1].matchAll(/\/([A-Za-z0-9_+\-]+)\s+(\d+)\s+0\s+R/g)) {
      const fObj = Number(pair[2]);
      if (fontObjToCmapObj.has(fObj) && !fontNameToObjNum.has(pair[1])) {
        fontNameToObjNum.set(pair[1], fObj);
      }
    }
  }

  for (const m of s.matchAll(/\bstream\r?\n/g)) {
    const st = m.index! + m[0].length;
    const end = s.indexOf("endstream", st);
    if (end <= st) continue;
    const prefix = s.slice(Math.max(0, m.index! - 1200), m.index!);
    const lastObj = prefix.lastIndexOf("obj");
    const dict = lastObj >= 0 ? prefix.slice(lastObj) : prefix;
    const objNumMatch = prefix.match(/(\d+)\s+0\s+obj\b(?![\s\S]*\b\d+\s+0\s+obj\b)/);
    const objNum = objNumMatch ? Number(objNumMatch[1]) : NaN;
    const rawBody = s.slice(st, end);
    const out = decodeStreamBytes(dict, rawBody, budget);
    if (!out) continue;
    const text = out.toString("latin1");
    if (text.includes("beginbfchar") || text.includes("beginbfrange")) {
      const sub = parseToUnicodeCmap(text);
      if (Number.isFinite(objNum) && sub.size > 0) cmapByObjNum.set(objNum, sub);
      for (const [k, v] of sub.entries()) {
        if (!globalCmap.has(k)) globalCmap.set(k, v);
      }
      continue;
    }
    if (text.includes("BT") && text.includes("ET") && (text.includes("Tj") || text.includes("TJ") || text.includes("'"))) {
      decodedStreams.push({ dict, text });
    }
  }

  const fontNameCmaps = new Map<string, Map<number, string>>();
  for (const [fName, fObj] of fontNameToObjNum.entries()) {
    const tuObj = fontObjToCmapObj.get(fObj);
    const cm = tuObj !== undefined ? cmapByObjNum.get(tuObj) : undefined;
    if (cm) fontNameCmaps.set(fName, cm);
  }

  const pages: string[] = [];
  for (const ds of decodedStreams) {
    if (pages.length >= maxPages) break;
    // Skip tiny digital signature stamp streams
    if (/Digitally signed by DS CENTRAL BOARD/i.test(ds.text) && ds.text.length < 1000) continue;
    const runs = parseContentStreamToRuns(ds.text, globalCmap, fontNameCmaps);
    const layout = layoutRunsToText(runs);
    if (layout.trim().length >= 20) pages.push(layout);
  }
  return pages;
}
