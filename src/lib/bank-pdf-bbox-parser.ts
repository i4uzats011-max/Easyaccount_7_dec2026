import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export interface PositionedWord {
  page: number;
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  xCenter: number;
  yCenter: number;
  text: string;
}

export interface BankReconciliationCheck {
  openingBalance: number | null;
  closingBalance: number | null;
  computedClosingBalance: number | null;
  totalWithdrawals: number;
  totalDeposits: number;
  expectedWithdrawals: number | null;
  expectedDeposits: number | null;
  balanceVerified: boolean;
  difference: number | null;
  verifiedRows: number;
  totalRows: number;
}

export interface BboxParsedBankRow {
  slNo: string;
  tranId: string;
  txnDate: string;
  valueDate?: string;
  refNo: string;
  description: string;
  suggestedParty: string;
  debit: number;
  credit: number;
  balance: number | null;
  paymentMode: "NEFT" | "RTGS" | "IMPS" | "UPI" | "Cheque/DD" | "Cash" | "ACH/NACH" | "Bank Transfer";
  balanceVerified: boolean;
}

export interface BboxParseResult {
  headerText: string;
  footerText: string;
  rows: BboxParsedBankRow[];
  reconciliation: BankReconciliationCheck;
  method: "PDF_BBOX_LAYOUT" | "PDF_OCR_TSV" | "IMAGE_OCR_TSV";
  pagesScanned: number;
  detectedColumns?: string[];
  usedLineFallback?: boolean;
}

const MONTH_MAP: Record<string, string> = {
  jan: "01", january: "01", feb: "02", february: "02",
  mar: "03", march: "03", apr: "04", april: "04",
  may: "05", jun: "06", june: "06", jul: "07", july: "07",
  aug: "08", august: "08", sep: "09", sept: "09", september: "09",
  oct: "10", october: "10", nov: "11", november: "11",
  dec: "12", december: "12",
};

function decodeXmlEnt(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, d) => {
      const cp = Number(d);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
      const cp = parseInt(h, 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    });
}

/** Normalize broken PDF glyphs (replacement char / en-dash / non-breaking hyphen) into clean ASCII. */
export function cleanPdfGlyphs(text: string): string {
  return text
    .replace(/[\uFFFD\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, "-")
    .replace(/\u00A0/g, " ")
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, "")
    .trim();
}

function isValidUtcIso(y: number, m: number, d: number): boolean {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() + 1 === m && dt.getUTCDate() === d;
}

function normalizeDateToken(raw: string): string {
  const s = cleanPdfGlyphs(raw).replace(/\s+/g, "");
  if (!s) return "";
  const iso = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (iso) {
    const yr = Number(iso[1]);
    const mo = Number(iso[2]);
    const da = Number(iso[3]);
    if (isValidUtcIso(yr, mo, da)) {
      return `${iso[1]}-${iso[2].padStart(2, "0")}-${iso[3].padStart(2, "0")}`;
    }
  }
  const dmyNum = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (dmyNum) {
    const yr = dmyNum[3].length === 2 ? `20${dmyNum[3]}` : dmyNum[3];
    const mo = Number(dmyNum[2]);
    const da = Number(dmyNum[1]);
    if (isValidUtcIso(Number(yr), mo, da)) {
      return `${yr}-${dmyNum[2].padStart(2, "0")}-${dmyNum[1].padStart(2, "0")}`;
    }
  }
  const dmyText = s.match(/^(\d{1,2})[-/.]?([A-Za-z]{3,9})[-/.]?(\d{2,4})/);
  if (dmyText) {
    const m = MONTH_MAP[dmyText[2].toLowerCase()];
    if (m) {
      const yr = dmyText[3].length === 2 ? `20${dmyText[3]}` : dmyText[3];
      const da = Number(dmyText[1]);
      if (isValidUtcIso(Number(yr), Number(m), da)) {
        return `${yr}-${m}-${dmyText[1].padStart(2, "0")}`;
      }
    }
  }
  return "";
}

/** Stitch wrapped currency tokens like ["25,00,000", ".00"] or ["5,23,903.", "59"] or ["1,00,000", ".", "00"]. */
export function parseWrappedMoney(tokens: string[], allowSigned = false): number | null {
  if (tokens.length === 0) return null;
  const rawJoined = tokens.map((t) => cleanPdfGlyphs(t)).join(" ");
  const isDrSuffix = /\bDR\b\.?|(?:\d|\.)\s*DR\.?\s*$|\(\s*\d[\d,.]*\s*\)|^\s*-/i.test(rawJoined.trim());
  const isCrSuffix = /\bCR\b\.?|(?:\d|\.)\s*CR\.?\s*$/i.test(rawJoined.trim());
  const joined = rawJoined
    .replace(/\b(?:Rs\.?|INR)\b\.?/gi, "")
    .replace(/(?:^|\b|(?<=\d|\.))(?:\s*)(?:CR|DR)\.?(?=$|\s|\b)/gi, "")
    .replace(/[₹,\s()]/g, "");
  if (!joined || joined === "-" || joined === "." || !/\d/.test(joined)) return null;
  // Match canonical monetary amount (prefer ending .XX)
  const m = joined.match(/-?\d+\.\d{2}/) ?? joined.match(/-?\d+\.\d{1}/) ?? joined.match(/^-?\d+$/);
  if (!m) return null;
  const absVal = Math.abs(Number(m[0]));
  if (!Number.isFinite(absVal)) return null;
  const signedVal = allowSigned && isDrSuffix && !isCrSuffix ? -absVal : absVal;
  return Number(signedVal.toFixed(2));
}

function detectModeFromRemarks(raw: string): BboxParsedBankRow["paymentMode"] {
  const u = raw.toUpperCase();
  if (/\bUPI\b|\/UPI|@OK|@YBL|@IBL|@AXL|@PAYTM|GPAY|PHONEPE/.test(u)) return "UPI";
  if (/\bNEFT\b/.test(u)) return "NEFT";
  if (/\bRTGS\b/.test(u)) return "RTGS";
  if (/\bIMPS\b|\bMMT\/IMPS/.test(u)) return "IMPS";
  if (/\b(CHQ|CHEQUE|CLG|CTS|DD\b|DEMAND DRAFT)\b/.test(u)) return "Cheque/DD";
  if (/\b(ACH|NACH|ECS|MANDATE)\b/.test(u)) return "ACH/NACH";
  if (/\b(ATM|CASH DEP|CASH WDL|CASH WITHDRAWAL|CDM|SELF CASH|BY CASH|TO CASH)\b/.test(u)) return "Cash";
  return "Bank Transfer";
}

/**
 * Reconstruct wrapped bank remarks cleanly:
 * - Joins mid-word line breaks inside Indian bank identifiers (e.g. "ICICR4202612" + "0100520850",
 *   "ACMEOVERSE" + "AS" -> "ACMEOVERSEAS", "GLOBALTRAD" + "INGCO" -> "GLOBALTRADINGCO")
 * - Preserves spaces between regular English words ("S V" + "OVERSEAS INC", "CMA CGM" + "AGENCIES")
 */
export function stitchRemarkLines(lines: string[]): string {
  const cleaned = lines.map((l) => cleanPdfGlyphs(l).replace(/\s+/g, " ").trim()).filter(Boolean);
  if (cleaned.length === 0) return "";
  let out = cleaned[0];
  for (let i = 1; i < cleaned.length; i++) {
    const next = cleaned[i];
    const prevEndsSlashOrDash = /[\/\-:\[]$/.test(out);
    const nextStartsSlashOrDashOrDot = /^[\/\-:\]\.,]/.test(next);
    const prevLastTok = (out.split(/\s+/).pop() || "");
    const nextFirstTok = (next.split(/\s+/)[0] || "");
    const midCodeBreak =
      (/[\/\-][A-Z0-9]{1,}$/i.test(prevLastTok) && /^[A-Z0-9]{2,}/i.test(nextFirstTok) && !/^(AND|THE|FOR|INC|PVT|LTD|LLP|BANK|PRIVATE|LIMITED|INDIA|ENTERPRISES|OVERSEAS|TRADING|LOGISTICS|COMPANY|STORES|TRADERS|EXPORTS|IMPORTS|SOLUTIONS|DEVELOPERS|COMPONENTS|ACCESSORIES|INTERNATIONAL|AGENCIES)$/i.test(nextFirstTok)) ||
      (/[A-Z0-9]{6,}$/i.test(prevLastTok) && /^[A-Z0-9]{2,}/i.test(nextFirstTok) && !/^(AND|THE|FOR|INC|PVT|LTD|LLP|BANK|PRIVATE|LIMITED|INDIA|ENTERPRISES|OVERSEAS|TRADING|LOGISTICS|COMPANY|STORES|TRADERS|EXPORTS|IMPORTS|SOLUTIONS|DEVELOPERS|COMPONENTS|ACCESSORIES|INTERNATIONAL|AGENCIES)$/i.test(nextFirstTok)) ||
      (/\d$/.test(prevLastTok) && /^\d/.test(nextFirstTok));

    if (prevEndsSlashOrDash || nextStartsSlashOrDashOrDot || midCodeBreak) {
      out += next;
    } else {
      out += ` ${next}`;
    }
  }
  return out.replace(/-{2,}/g, "-").replace(/\s+/g, " ").trim();
}

/**
 * Rich Indian bank narration parser handling ICICI, HDFC, SBI, Axis, Kotak, PNB, BOB, Canara, etc.
 * Extracts clean UTR/Ref No and accurate counterparty name without bank boilerplate.
 */
export function extractRichRefAndParty(
  remarks: string,
  explicitRef = ""
): { refNo: string; suggestedParty: string; paymentMode: BboxParsedBankRow["paymentMode"] } {
  const clean = cleanPdfGlyphs(remarks).replace(/\s+/g, " ").trim();
  const paymentMode = detectModeFromRemarks(clean);
  let refNo = cleanPdfGlyphs(explicitRef).trim();
  if (/^0+$|^[-–—.]+$/.test(refNo)) refNo = "";
  let suggestedParty = "";

  // 1. ICICI GIB statutory (ICEGATE / GST / Direct Tax)
  const gib = clean.match(/^GIB\/([A-Z0-9]+)\/([A-Z0-9 ]+?)(?:\/|$)/i);
  if (gib) {
    refNo = refNo || gib[1].toUpperCase();
    const kind = gib[2].trim().toUpperCase();
    suggestedParty = /ICEGATE/.test(kind) ? "ICEGATE Duty Payable" : /GST/.test(kind) ? "GST Electronic Cash Ledger" : kind;
    return { refNo, suggestedParty, paymentMode };
  }

  // 2. ICICI Bill ID: [6298NMDC0354827]:EXAMPLE INT L LOGISTICS
  const billId = clean.match(/Bill\s*ID\s*:\s*\[([A-Z0-9]+)\]\s*:\s*(.+)$/i);
  if (billId) {
    refNo = refNo || billId[1].toUpperCase();
    suggestedParty = billId[2].replace(/\s+/g, " ").trim().slice(0, 80);
    return { refNo, suggestedParty, paymentMode };
  }

  // 3. ICICI RTGS/ICICR.../IFSC/PARTY
  const rtgsSlash = clean.match(/^(?:RTGS|NEFT|IMPS)\/([A-Z0-9]+)\/[A-Z]{4}0[A-Z0-9]{6}\/(.+)$/i);
  if (rtgsSlash) {
    refNo = refNo || rtgsSlash[1].toUpperCase();
    suggestedParty = rtgsSlash[2].split("/")[0].trim();
  }

  // 4. ICICI RTGS-UTR-PARTY-ACCT-IFSC  OR  NEFT-UTR-PARTY-EXTRA-ACCT-IFSC
  if (!suggestedParty) {
    const rtgsDash = clean.match(/^(?:RTGS|NEFT|IMPS)-([A-Z0-9]{8,26})-([A-Za-z][A-Za-z0-9 &.,()']+?)(?:-\d|-[A-Z]{4}0|-0001|-ACCNEFT|-PAYMENT|-FAST|$)/i);
    if (rtgsDash) {
      refNo = refNo || rtgsDash[1].toUpperCase();
      suggestedParty = rtgsDash[2].trim();
    }
  }

  // 5. ICICI INF/INFT/<ref>/<optional memo>/<PARTY>
  if (!suggestedParty) {
    const inf = clean.match(/^INF\/INFT\/([0-9A-Z]+)\/(.+)$/i);
    if (inf) {
      refNo = refNo || inf[1].toUpperCase();
      const parts = inf[2].split("/").map((p) => p.trim()).filter(Boolean);
      // Take last meaningful non-memo part (skip "trfinfinity", "infinite", "Niltilltoday", "BULD...")
      const filtered = parts.filter((p) => !/^(trfinfinity|infinite|niltilltoday|buld\d+|transfer|payment)$/i.test(p));
      suggestedParty = (filtered[filtered.length - 1] || parts[parts.length - 1] || "").trim();
    }
  }

  // 6. ICICI MMT/IMPS/<rrn>/<memo>/<PARTY>/<IFSC or bank>
  if (!suggestedParty) {
    const mmt = clean.match(/^MMT\/IMPS\/([0-9]+)\/(.+)$/i);
    if (mmt) {
      refNo = refNo || mmt[1];
      const parts = mmt[2].split("/").map((p) => p.trim()).filter(Boolean);
      const meaningful = parts.filter(
        (p) =>
          !/^(imps|impstxn|payment|bill\s*payment|bill|transfer|ggz\d+|boe\s*no.*|coau\d+|txn)$/i.test(p) &&
          !/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(p) &&
          !/bank$/i.test(p) &&
          p.length >= 2
      );
      suggestedParty = (meaningful[0] || parts[0] || "").trim();
    }
  }

  // 7. BIL/ONL/<ref>/<desc>
  if (!suggestedParty) {
    const bil = clean.match(/^BIL\/(?:ONL|INFT)\/([A-Z0-9]+)\/(.+)$/i);
    if (bil) {
      refNo = refNo || bil[1].toUpperCase();
      suggestedParty = bil[2].trim();
    }
  }

  // 8. Generic UPI / NEFT / RTGS / TO / BY fallback
  if (!suggestedParty) {
    const upi = clean.match(/UPI\/(?:CR|DR|P2A|P2M)?\/?([0-9]{8,16})\/([^/]+)/i);
    if (upi) {
      refNo = refNo || upi[1];
      suggestedParty = upi[2].trim();
    } else {
      const m = clean.match(/\b(?:TO|BY|FROM|PAID TO|RECD FROM)\s+[:/-]*\s*([A-Za-z][A-Za-z0-9 &.,'-]{2,50})/i);
      if (m?.[1]) suggestedParty = m[1].trim();
    }
  }

  // Ref fallback
  if (!refNo) {
    const refPatterns = [
      /\b([A-Z]{4}R\d{10,20}|[A-Z]{4}[NHB]\d{10,20}|[A-Z]{4}0\d{10,16})\b/,
      /\b(?:UTR|RRN|CHQ|REF|TXN)[:\s#/-]*([A-Z0-9]{6,22})\b/i,
      /\b(\d{10,16})\b/,
    ];
    for (const re of refPatterns) {
      const m = clean.match(re);
      if (m?.[1]) {
        refNo = m[1].toUpperCase();
        break;
      }
    }
  }

  suggestedParty = suggestedParty
    .replace(/\b(?:ACCNEFTRECSEND|0001NEFT)\b.*$/i, "")
    .replace(/[-/:]\s*(?:NEFT|RTGS|IMPS|INFT)\b.*$/i, "")
    .replace(/\bVENDOR\s+\d+\b.*$/i, "")
    .replace(/^[-/:.,\s]+|[-/:.,\s]+$/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);

  return { refNo, suggestedParty, paymentMode };
}

/** Extract words with exact bounding boxes using Poppler `pdftotext -bbox-layout -nopgbrk`. */
export async function extractPdfWordsViaPoppler(
  buffer: Buffer,
  fileName: string,
  password?: string
): Promise<{ words: PositionedWord[]; pages: number; error?: string }> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "bank-pdf-"));
  const safeName = fileName.replace(/[^A-Za-z0-9._-]/g, "_") || "statement.pdf";
  const pdfPath = path.join(/*turbopackIgnore: true*/ tmpDir, safeName);
  try {
    await fs.writeFile(pdfPath, buffer);
    const args = ["-bbox-layout", "-nopgbrk"];
    if (password && password.trim()) args.push("-upw", password.trim());
    args.push(pdfPath, "-");
    const { stdout } = await execFileAsync("/usr/bin/pdftotext", args, {
      timeout: 30000,
      maxBuffer: 30 * 1024 * 1024,
    }).catch(() =>
      execFileAsync("pdftotext", args, {
        timeout: 30000,
        maxBuffer: 30 * 1024 * 1024,
      })
    );
    if (!stdout || !stdout.includes("<word")) return { words: [], pages: 0 };

    const words: PositionedWord[] = [];
    const pageRegex = /<page\b[^>]*>([\s\S]*?)<\/page>/g;
    let pageNo = 0;
    let pm: RegExpExecArray | null;
    while ((pm = pageRegex.exec(stdout)) !== null) {
      pageNo++;
      const pageXml = pm[1];
      const wordRx = /<word\b([^>]*)>([^<]*)<\/word>/g;
      let wm: RegExpExecArray | null;
      while ((wm = wordRx.exec(pageXml)) !== null) {
        const attrs = wm[1];
        const xMinM = attrs.match(/xMin="([0-9.]+)"/);
        const yMinM = attrs.match(/yMin="([0-9.]+)"/);
        const xMaxM = attrs.match(/xMax="([0-9.]+)"/);
        const yMaxM = attrs.match(/yMax="([0-9.]+)"/);
        if (!xMinM || !yMinM || !xMaxM || !yMaxM) continue;
        const text = cleanPdfGlyphs(decodeXmlEnt(wm[2]));
        if (!text) continue;
        const xMin = Number(xMinM[1]);
        const yMin = Number(yMinM[1]);
        const xMax = Number(xMaxM[1]);
        const yMax = Number(yMaxM[1]);
        words.push({
          page: pageNo,
          xMin,
          yMin,
          xMax,
          yMax,
          xCenter: (xMin + xMax) / 2,
          yCenter: (yMin + yMax) / 2,
          text,
        });
      }
    }
    return { words, pages: pageNo };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { words: [], pages: 0, error: msg.slice(0, 220) };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

function parseTesseractTsvToWords(tsv: string, pageNo: number): PositionedWord[] {
  const words: PositionedWord[] = [];
  const lines = tsv.split(/\r?\n/);
  for (let i = 1; i < lines.length; i++) {
    const parts = lines[i].split("\t");
    if (parts.length < 12) continue;
    const level = parts[0];
    if (level !== "5") continue; // word level
    const text = cleanPdfGlyphs(parts.slice(11).join("\t"));
    if (!text) continue;
    const left = Number(parts[6]);
    const top = Number(parts[7]);
    const width = Number(parts[8]);
    const height = Number(parts[9]);
    if (!Number.isFinite(left) || !Number.isFinite(top)) continue;
    words.push({
      page: pageNo,
      xMin: left,
      yMin: top,
      xMax: left + width,
      yMax: top + height,
      xCenter: left + width / 2,
      yCenter: top + height / 2,
      text,
    });
  }
  return words;
}

/** Extract words with bounding boxes from JPG/PNG/WEBP image via Tesseract TSV. */
export async function extractImageWordsViaTesseractTsv(
  buffer: Buffer,
  fileName: string
): Promise<{ words: PositionedWord[]; pages: number }> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "bank-img-"));
  const safeName = fileName.replace(/[^A-Za-z0-9._-]/g, "_") || "statement.png";
  const imgPath = path.join(/*turbopackIgnore: true*/ tmpDir, safeName);
  try {
    await fs.writeFile(imgPath, buffer);
    const { stdout } = await execFileAsync(
      "tesseract",
      [imgPath, "stdout", "-l", "eng", "--psm", "6", "tsv"],
      { timeout: 30000, maxBuffer: 12 * 1024 * 1024 }
    );
    const words = parseTesseractTsvToWords(stdout || "", 1);
    return { words, pages: words.length > 0 ? 1 : 0 };
  } catch {
    return { words: [], pages: 0 };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** OCR scanned multi-page PDF (up to 40 pages) using `pdftoppm` + `tesseract tsv`. */
export async function extractScannedPdfWordsViaTesseractTsv(
  buffer: Buffer,
  fileName: string,
  maxPages = 40,
  password?: string
): Promise<{ words: PositionedWord[]; pages: number; error?: string }> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "bank-ocr-"));
  const safeName = fileName.replace(/[^A-Za-z0-9._-]/g, "_") || "statement.pdf";
  const pdfPath = path.join(/*turbopackIgnore: true*/ tmpDir, safeName);
  try {
    await fs.writeFile(pdfPath, buffer);
    const prefix = path.join(/*turbopackIgnore: true*/ tmpDir, "pg");
    const ppmArgs = ["-png", "-f", "1", "-l", String(maxPages), "-r", "200"];
    if (password && password.trim()) ppmArgs.push("-upw", password.trim());
    ppmArgs.push(pdfPath, prefix);
    await execFileAsync("/usr/bin/pdftoppm", ppmArgs, { timeout: 90000 }).catch(() =>
      execFileAsync("pdftoppm", ppmArgs, { timeout: 90000 })
    );
    const pngs = (await fs.readdir(tmpDir)).filter((n) => n.startsWith("pg") && n.endsWith(".png")).sort();
    const allWords: PositionedWord[] = [];
    for (let i = 0; i < pngs.length; i++) {
      const pgPath = path.join(/*turbopackIgnore: true*/ tmpDir, pngs[i]);
      const { stdout } = await execFileAsync(
        "/usr/bin/tesseract",
        [pgPath, "stdout", "-l", "eng", "--psm", "6", "tsv"],
        { timeout: 30000, maxBuffer: 12 * 1024 * 1024 }
      ).catch(() =>
        execFileAsync("tesseract", [pgPath, "stdout", "-l", "eng", "--psm", "6", "tsv"], {
          timeout: 30000,
          maxBuffer: 12 * 1024 * 1024,
        }).catch(() => ({ stdout: "" }))
      );
      allWords.push(...parseTesseractTsvToWords(stdout || "", i + 1));
    }
    return { words: allWords, pages: pngs.length };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return { words: [], pages: 0, error: msg.slice(0, 220) };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

interface VisualLine {
  y: number;
  words: PositionedWord[];
  text: string;
}

function groupWordsIntoLines(words: PositionedWord[], yTolerance = 4.5): VisualLine[] {
  const sorted = [...words].sort((a, b) => a.yCenter - b.yCenter || a.xMin - b.xMin);
  const lines: VisualLine[] = [];
  for (const w of sorted) {
    const last = lines[lines.length - 1];
    if (last && Math.abs(last.y - w.yCenter) <= yTolerance) {
      last.words.push(w);
      last.y = last.words.reduce((s, x) => s + x.yCenter, 0) / last.words.length;
    } else {
      lines.push({ y: w.yCenter, words: [w], text: "" });
    }
  }
  for (const l of lines) {
    l.words.sort((a, b) => a.xMin - b.xMin);
    l.text = l.words.map((w) => w.text).join(" ");
  }
  return lines;
}

type ColKind = "slno" | "tranid" | "valuedate" | "txndate" | "posteddate" | "refno" | "remarks" | "debit" | "credit" | "balance";

interface DetectedCol {
  kind: ColKind;
  xMin: number;
  xMax: number;
  xCenter: number;
}

function classifyHeaderText(raw: string): ColKind | null {
  const s = raw.toLowerCase().replace(/[^a-z0-9/() ]/g, " ").replace(/\s+/g, " ").trim();
  if (/^(sl|s\.?\s*no|sr\.?\s*no|sl\s*no|sno)$/.test(s)) return "slno";
  if (/tran\s*id|txn\s*id/.test(s)) return "tranid";
  if (/value\s*date|val\s*dt/.test(s)) return "valuedate";
  if (/posted\s*date|post\s*date|transaction\s*posted/.test(s)) return "posteddate";
  if (/transaction\s*date|tran\s*date|txn\s*date|posting\s*date|^date$/.test(s)) return "txndate";
  if (/cheque|chq|ref\s*no|utr|instrument/.test(s)) return "refno";
  if (/remarks?|narration|particulars?|perticulars?|description|details?/.test(s)) return "remarks";
  if (/withdra|debit|\bdr\b|\bwdl\b|paid\s*out|money\s*out|outflow/.test(s)) return "debit";
  if (/deposit|credit|\bcr\b|paid\s*in|money\s*in|inflow/.test(s)) return "credit";
  if (/balance|\bbal\b/.test(s)) return "balance";
  return null;
}

function detectColumnsFromPageLines(lines: VisualLine[]): {
  cols: DetectedCol[];
  headerTopY: number;
  headerBottomY: number;
} | null {
  // Find anchor y-line containing both a date/remarks cue and debit/credit/balance cue
  for (let i = 0; i < Math.min(lines.length, 55); i++) {
    const windowLow = lines
      .slice(Math.max(0, i - 1), Math.min(lines.length, i + 4))
      .map((l) => l.text)
      .join(" ")
      .toLowerCase();
    const hasRemarks = /(remarks?|narration|particulars?|perticulars?|description|details?)/.test(windowLow);
    const hasMoneyCol = /(withdra|debit|deposit|credit)/.test(windowLow);
    const hasDate = /\bdate\b|\bdt\b/.test(windowLow);
    if (!hasRemarks || !hasMoneyCol || !hasDate) continue;

    // Collect header words spanning up to 52pt vertical band (handles 3-line wrapped headers like "Transaction\nPosted\nDate")
    const yBase = lines[i].y;
    const bandWords: PositionedWord[] = [];
    let maxHeaderY = yBase;
    for (let j = i; j < Math.min(lines.length, i + 8); j++) {
      const l = lines[j];
      if (l.y - yBase > 52) break;
      if (
        j > i &&
        (/\b\d{1,2}\/[A-Za-z0-9]{2,3}\/\d{2,4}\b/.test(l.text) ||
          /\b\d{1,2}-\d{1,2}-\d{2,4}\b/.test(l.text) ||
          /^\d{1,4}\s+[A-Z]\d{4,}/.test(l.text) ||
          /\b[0-9]{1,3}(?:,[0-9]{2,3})+\.[0-9]{2}\b/.test(l.text))
      ) {
        break;
      }
      bandWords.push(...l.words);
      maxHeaderY = Math.max(maxHeaderY, l.words.reduce((m, w) => Math.max(m, w.yMax), l.y));
    }

    // Strategy 1: Anchor each column directly by distinctive single keyword words (immune to tight borders!)
    const anchored: DetectedCol[] = [];
    const addAnchor = (kind: ColKind, rx: RegExp, excludeRx?: RegExp) => {
      if (anchored.some((c) => c.kind === kind)) return;
      const matches = bandWords.filter((w) => rx.test(w.text) && (!excludeRx || !excludeRx.test(w.text)));
      if (matches.length === 0) return;
      const xMin = Math.min(...matches.map((w) => w.xMin));
      const xMax = Math.max(...matches.map((w) => w.xMax));
      anchored.push({ kind, xMin, xMax, xCenter: (xMin + xMax) / 2 });
    };

    // Match each column independently so neighboring columns NEVER merge!
    const pickFirst = (kind: ColKind, rx: RegExp) => {
      if (anchored.some((c) => c.kind === kind)) return;
      const hit = bandWords.find((w) => rx.test(w.text));
      if (!hit) return;
      anchored.push({ kind, xMin: hit.xMin, xMax: hit.xMax, xCenter: hit.xCenter });
    };

    pickFirst("slno", /^(sl\.?|sr\.?|s\.?no)$/i);
    pickFirst("tranid", /^(tran|txn)$/i);
    // Find specific Date headers cleanly
    const valueW = bandWords.find((w) => /^value$/i.test(w.text));
    if (valueW) anchored.push({ kind: "valuedate", xMin: valueW.xMin, xMax: valueW.xMax, xCenter: valueW.xCenter });
    const postedW = bandWords.find((w) => /^posted$/i.test(w.text));
    if (postedW) anchored.push({ kind: "posteddate", xMin: postedW.xMin, xMax: postedW.xMax, xCenter: postedW.xCenter });
    // Remarks/Narration anchor
    pickFirst("remarks", /^(remarks?|narration|particulars?|perticulars?|description|details?)$/i);
    // Cheque / Ref anchor
    pickFirst("refno", /^(cheque|chq\.?|ref\.?|utr|instrument)$/i);
    // Money anchors (note ICICI splits "Withdra" + "wal" + "(Dr)" and "Deposit" + "(Cr)")
    addAnchor("debit", /^(withdra\w*|withdrawal|withdrawl|withdrawals|debit|wdl|\(dr\)|dr\.?)$/i);
    addAnchor("credit", /^(deposit\w*|deposits|credit|\(cr\)|cr\.?)$/i);
    addAnchor("balance", /^(balance\w*|bal\.?)$/i);

    // Date anchor (pick Date/Transaction word NOT overlapping valuedate/posteddate/remarks)
    const dateWords = bandWords.filter((w) => /^(date|dt\.?)$/i.test(w.text));
    for (const dw of dateWords) {
      const overlapsVal = anchored.some((c) => (c.kind === "valuedate" || c.kind === "posteddate") && Math.abs(c.xCenter - dw.xCenter) < 28);
      if (!overlapsVal) {
        anchored.push({ kind: "txndate", xMin: dw.xMin, xMax: dw.xMax, xCenter: dw.xCenter });
        break;
      }
    }
    if (!anchored.some((c) => c.kind === "txndate") && dateWords[0]) {
      anchored.push({ kind: "txndate", xMin: dateWords[0].xMin, xMax: dateWords[0].xMax, xCenter: dateWords[0].xCenter });
    }

    // Remove duplicate debit/credit spanning wide if mistakenly grabbed (keep tightest word per kind!)
    const validCols = anchored.filter((c) => c.xMax - c.xMin < 140);
    if (
      validCols.some((d) => d.kind === "remarks") &&
      (validCols.some((d) => d.kind === "debit") || validCols.some((d) => d.kind === "credit"))
    ) {
      validCols.sort((a, b) => a.xMin - b.xMin);
      return {
        cols: validCols,
        headerTopY: bandWords.reduce((m, w) => Math.min(m, w.yMin), yBase),
        headerBottomY: maxHeaderY,
      };
    }

    // Strategy 2: fallback tight-gap horizontal clustering (+1.5pt instead of +5pt!)
    const sortedX = [...bandWords].sort((a, b) => a.xMin - b.xMin);
    const clusters: Array<{ xMin: number; xMax: number; words: PositionedWord[] }> = [];
    for (const w of sortedX) {
      const hit = clusters.find((c) => w.xMin <= c.xMax + 1.5 && w.xMax >= c.xMin - 1.5);
      if (hit) {
        hit.words.push(w);
        hit.xMin = Math.min(hit.xMin, w.xMin);
        hit.xMax = Math.max(hit.xMax, w.xMax);
      } else {
        clusters.push({ xMin: w.xMin, xMax: w.xMax, words: [w] });
      }
    }
    const detected: DetectedCol[] = [];
    for (const cl of clusters) {
      const text = cl.words
        .sort((a, b) => a.yCenter - b.yCenter || a.xMin - b.xMin)
        .map((w) => w.text)
        .join(" ");
      const kind = classifyHeaderText(text);
      if (kind && !detected.some((d) => d.kind === kind)) {
        detected.push({ kind, xMin: cl.xMin, xMax: cl.xMax, xCenter: (cl.xMin + cl.xMax) / 2 });
      }
    }
    if (
      detected.some((d) => d.kind === "remarks") &&
      (detected.some((d) => d.kind === "debit") || detected.some((d) => d.kind === "credit"))
    ) {
      detected.sort((a, b) => a.xMin - b.xMin);
      return {
        cols: detected,
        headerTopY: bandWords.reduce((m, w) => Math.min(m, w.yMin), yBase),
        headerBottomY: maxHeaderY,
      };
    }
  }
  return null;
}

function buildColumnRanges(cols: DetectedCol[]): Array<DetectedCol & { rangeStart: number; rangeEnd: number }> {
  return cols.map((c, idx) => {
    const prev = cols[idx - 1];
    const next = cols[idx + 1];
    // For numeric columns right-aligned (debit/credit/balance), lean split slightly left of xMin
    const rangeStart = prev ? (prev.xMax + c.xMin) / 2 : 0;
    const rangeEnd = next ? (c.xMax + next.xMin) / 2 : 99999;
    return { ...c, rangeStart, rangeEnd };
  });
}

function assignWordToColumn(
  w: PositionedWord,
  ranges: Array<DetectedCol & { rangeStart: number; rangeEnd: number }>
): ColKind {
  // Check exact overlap first, else midpoint nearest
  for (const r of ranges) {
    if (w.xCenter >= r.rangeStart && w.xCenter < r.rangeEnd) return r.kind;
  }
  let best = ranges[0];
  let bestDist = Infinity;
  for (const r of ranges) {
    const d = Math.abs(w.xCenter - r.xCenter);
    if (d < bestDist) {
      bestDist = d;
      best = r;
    }
  }
  return best.kind;
}

function extractSummaryMoney(text: string, labelRe: RegExp): number | null {
  const m = text.match(labelRe);
  if (!m?.[1]) return null;
  const n = Number(m[1].replace(/,/g, ""));
  return Number.isFinite(n) ? Number(n.toFixed(2)) : null;
}

/**
 * Universal coordinate-aware bank statement reconstructor for Poppler bbox-layout XML & Tesseract TSV.
 * Handles wrapped multi-line decimals ("25,00,000\n.00"), wrapped dates ("01/Dec/20\n26"),
 * multi-line remarks, serial-numbered ICICI tables, and mathematically verifies every row via running balance.
 */
export function parseWordBoxesToBankStatement(
  words: PositionedWord[],
  method: BboxParseResult["method"],
  pagesScanned: number
): BboxParseResult {
  if (words.length === 0) {
    return {
      headerText: "",
      footerText: "",
      rows: [],
      reconciliation: {
        openingBalance: null, closingBalance: null, computedClosingBalance: null,
        totalWithdrawals: 0, totalDeposits: 0, expectedWithdrawals: null, expectedDeposits: null,
        balanceVerified: false, difference: null, verifiedRows: 0, totalRows: 0,
      },
      method,
      pagesScanned,
    };
  }

  const byPage = new Map<number, PositionedWord[]>();
  for (const w of words) {
    const list = byPage.get(w.page);
    if (list) list.push(w);
    else byPage.set(w.page, [w]);
  }
  const pageNums = Array.from(byPage.keys()).sort((a, b) => a - b);

  // Estimate vertical tolerance dynamically (PDF points ~4.5 vs 200-DPI OCR pixels ~12)
  const sampleHeights = words.slice(0, 120).map((w) => w.yMax - w.yMin).filter((h) => h > 0).sort((a, b) => a - b);
  const medianH = sampleHeights[Math.floor(sampleHeights.length / 2)] || 9;
  const yTol = Math.max(4, Math.min(18, medianH * 0.58));

  // Detect column layout from Page 1 (or first page with a header table)
  let headerMeta: ReturnType<typeof detectColumnsFromPageLines> = null;
  let headerPageNo = pageNums[0];
  let headerText = "";
  for (const pNo of pageNums.slice(0, 3)) {
    const pLines = groupWordsIntoLines(byPage.get(pNo)!, yTol);
    const det = detectColumnsFromPageLines(pLines);
    if (det) {
      headerMeta = det;
      headerPageNo = pNo;
      if (pNo === pageNums[0]) {
        headerText = pLines
          .filter((l) => l.y < det.headerTopY - 2)
          .map((l) => l.text)
          .join("\n");
      }
      break;
    }
  }

  if (!headerText) {
    headerText = groupWordsIntoLines(byPage.get(pageNums[0])!, yTol)
      .slice(0, 35)
      .map((l) => l.text)
      .join("\n");
  }

  const footerText = groupWordsIntoLines(byPage.get(pageNums[pageNums.length - 1])!, yTol)
    .slice(-50)
    .map((l) => l.text)
    .join("\n");

  const emptyRecon: BankReconciliationCheck = {
    openingBalance: extractSummaryMoney(headerText + "\n" + footerText, /(?:opening\s*bal(?:ance)?|balance\s*b\/f)[:\-\s]*(?:(?:Rs\.?|INR|₹)[:\-\s]*)?([0-9,]+\.[0-9]{2})/i),
    closingBalance: extractSummaryMoney(footerText, /(?:closing\s*bal(?:ance)?|balance\s*c\/f)[:\-\s]*(?:(?:Rs\.?|INR|₹)[:\-\s]*)?([0-9,]+\.[0-9]{2})/i),
    computedClosingBalance: null,
    totalWithdrawals: 0,
    totalDeposits: 0,
    expectedWithdrawals: extractSummaryMoney(footerText, /(?:withdraw(?:al|l)?s?|total\s*debit)[:\-\s]*(?:(?:Rs\.?|INR|₹)[:\-\s]*)?([0-9,]+\.[0-9]{2})/i),
    expectedDeposits: extractSummaryMoney(footerText, /(?:deposits?|total\s*credit)[:\-\s]*(?:(?:Rs\.?|INR|₹)[:\-\s]*)?([0-9,]+\.[0-9]{2})/i),
    balanceVerified: false,
    difference: null,
    verifiedRows: 0,
    totalRows: 0,
  };

  if (!headerMeta) {
    return { headerText, footerText, rows: [], reconciliation: emptyRecon, method, pagesScanned };
  }

  const ranges = buildColumnRanges(headerMeta.cols);
  const hasSlNo = ranges.some((r) => r.kind === "slno");

  type RawAcc = Record<ColKind, string[]> & { remarkLines: string[]; page: number };
  const makeAcc = (page: number): RawAcc => ({
    slno: [], tranid: [], valuedate: [], txndate: [], posteddate: [],
    refno: [], remarks: [], debit: [], credit: [], balance: [],
    remarkLines: [], page,
  });

  const accRows: RawAcc[] = [];
  let current: RawAcc | null = null;
  let lastSlNo = 0;

  for (const pNo of pageNums) {
    const pWords = byPage.get(pNo)!;
    const pLines = groupWordsIntoLines(pWords, yTol);

    // Check if this page repeats header
    const pageHeader = pNo === headerPageNo ? headerMeta : detectColumnsFromPageLines(pLines);
    const bodyStartY = pageHeader ? pageHeader.headerBottomY + 2 : 0;

    for (const line of pLines) {
      if (pNo < headerPageNo) continue;
      if (line.y <= bodyStartY) continue;
      const lineTxt = line.text.trim();
      if (!lineTxt) continue;
      // Stop / skip footer boilerplate lines
      if (/^(page\s+\d+\s+of\s+\d+|legends?\s+used|page\s+total|opening\s*bal|withdrawl?s?:|deposits?:|closing\s*bal|-+end\s+of\s+statement-+)/i.test(lineTxt)) {
        if (/^(page\s+total|legends?\s+used|-+end\s+of\s+statement-+)/i.test(lineTxt)) {
          if (current) { accRows.push(current); current = null; }
          break; // end of transactions on this page
        }
        continue;
      }

      // Bucket words on this visual line into columns
      const buckets = new Map<ColKind, string[]>();
      for (const w of line.words) {
        const k = assignWordToColumn(w, ranges);
        const arr = buckets.get(k);
        if (arr) arr.push(w.text);
        else buckets.set(k, [w.text]);
      }

      const slToken = (buckets.get("slno") || []).join("").replace(/[^\d]/g, "");
      const slNum = slToken ? Number(slToken) : 0;
      const isNewSlRow =
        hasSlNo &&
        slNum > 0 &&
        slNum > lastSlNo &&
        slNum <= lastSlNo + 10 &&
        (buckets.has("txndate") || buckets.has("valuedate") || buckets.has("tranid") || buckets.has("remarks") || buckets.has("debit") || buckets.has("credit"));

      const txnDateRaw = (buckets.get("txndate") || buckets.get("valuedate") || []).join("");
      const isNewDateRow = !hasSlNo && Boolean(normalizeDateToken(txnDateRaw));

      if (isNewSlRow || isNewDateRow) {
        if (current) accRows.push(current);
        current = makeAcc(pNo);
        if (slNum > 0) lastSlNo = slNum;
      } else if (!current) {
        continue;
      }

      for (const [k, toks] of buckets.entries()) {
        current[k].push(...toks);
        if (k === "remarks") current.remarkLines.push(toks.join(" "));
      }
    }
  }
  if (current) accRows.push(current);

  // Convert accumulated column buckets into clean typed bank rows
  const parsedRows: BboxParsedBankRow[] = [];
  for (const r of accRows) {
    const txnDate =
      normalizeDateToken(r.txndate.join("")) ||
      normalizeDateToken(r.valuedate.join("")) ||
      normalizeDateToken(r.posteddate.join(""));
    if (!txnDate) continue;

    const valueDate = normalizeDateToken(r.valuedate.join("")) || undefined;
    const remarks = stitchRemarkLines(r.remarkLines);
    const debitVal = parseWrappedMoney(r.debit) ?? 0;
    const creditVal = parseWrappedMoney(r.credit) ?? 0;
    const balanceVal = parseWrappedMoney(r.balance, true);
    const amount = debitVal > 0 ? debitVal : creditVal;
    if (amount <= 0) continue;

    const explicitRef = cleanPdfGlyphs(r.refno.join(" "));
    const { refNo, suggestedParty, paymentMode } = extractRichRefAndParty(remarks, explicitRef);
    const tranId = cleanPdfGlyphs(r.tranid.join("")).slice(0, 24);

    parsedRows.push({
      slNo: r.slno.join("").replace(/[^\d]/g, ""),
      tranId,
      txnDate,
      valueDate,
      refNo: refNo || tranId,
      description: remarks || `${suggestedParty || "Bank Entry"}`,
      suggestedParty,
      debit: debitVal,
      credit: creditVal,
      balance: balanceVal,
      paymentMode,
      balanceVerified: false,
    });
  }

  // Stage C: 100% Mathematical Running-Balance Verification & Auto-Correction
  // Support both ascending (oldest-first) AND descending (newest-first, e.g. Axis/Kotak/SBI mini-statements) order.
  const isDescending =
    parsedRows.length >= 2 &&
    parsedRows[0].txnDate > parsedRows[parsedRows.length - 1].txnDate;
  const chronoRows = isDescending ? [...parsedRows].reverse() : parsedRows;

  let openingBal = emptyRecon.openingBalance;
  const closingBal = emptyRecon.closingBalance;
  let prevBal: number | null = openingBal;

  // Infer opening balance from first chronological row if footer/header didn't print it
  if (prevBal === null && chronoRows.length > 0 && chronoRows[0].balance !== null) {
    const r0 = chronoRows[0];
    prevBal = r0.debit > 0 ? Number((r0.balance! + r0.debit).toFixed(2)) : Number((r0.balance! - r0.credit).toFixed(2));
    openingBal = prevBal;
  }

  let verifiedRows = 0;
  let totalDr = 0;
  let totalCr = 0;
  for (const row of chronoRows) {
    const amt = Math.max(row.debit, row.credit);
    if (prevBal !== null && row.balance !== null) {
      const drDiff = Math.abs(prevBal - amt - row.balance);
      const crDiff = Math.abs(prevBal + amt - row.balance);
      if (drDiff <= 0.05 && drDiff <= crDiff) {
        row.debit = amt;
        row.credit = 0;
        row.balanceVerified = true;
        verifiedRows++;
      } else if (crDiff <= 0.05 && crDiff < drDiff) {
        row.credit = amt;
        row.debit = 0;
        row.balanceVerified = true;
        verifiedRows++;
      }
      prevBal = row.balance;
    } else if (row.balance !== null) {
      prevBal = row.balance;
    }
    totalDr += row.debit;
    totalCr += row.credit;
  }

  totalDr = Number(totalDr.toFixed(2));
  totalCr = Number(totalCr.toFixed(2));
  const computedClosing =
    openingBal !== null ? Number((openingBal - totalDr + totalCr).toFixed(2)) : null;
  const diff =
    computedClosing !== null && closingBal !== null
      ? Number(Math.abs(computedClosing - closingBal).toFixed(2))
      : null;

  return {
    headerText,
    footerText,
    rows: parsedRows,
    reconciliation: {
      openingBalance: openingBal,
      closingBalance: closingBal,
      computedClosingBalance: computedClosing,
      totalWithdrawals: totalDr,
      totalDeposits: totalCr,
      expectedWithdrawals: emptyRecon.expectedWithdrawals,
      expectedDeposits: emptyRecon.expectedDeposits,
      balanceVerified: diff !== null ? diff <= 1.0 : parsedRows.length > 0 && verifiedRows >= parsedRows.length * 0.9,
      difference: diff,
      verifiedRows,
      totalRows: parsedRows.length,
    },
    method,
    pagesScanned,
    detectedColumns: headerMeta.cols.map((c) => c.kind),
  };
}
