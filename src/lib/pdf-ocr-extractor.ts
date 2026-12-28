import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { readXlsxWorkbookFromBuffer } from "@/lib/xlsx-reader";
import {
  parseDelimitedRows,
  parseEwayBillJsonText,
  parseTabularSheetRows,
  type NormalizedVoucherDraft,
} from "@/lib/boe-sheet-importer";
import {
  buildContainerBundleDraft,
  classifyContainerFileRole,
  parseBoeOcrText,
  parseCommercialInvoiceText,
  parsePackingListText,
  type ContainerBundleDraft,
  type ContainerDocRole,
  type ParsedBoePdfData,
  type ParsedInvoicePdfData,
  type ParsedPackingListPdfData,
} from "@/lib/container-bundle-parser";
import { extractPdfLayoutPagesPureNode } from "@/lib/pdf-layout-pure";

const execFileAsync = promisify(execFile);

export function extractPdfStreamsFallback(buf: Buffer): string {
  const b = buf.toString("latin1");
  const out: string[] = [];
  let totalDecoded = 0;
  for (const m of b.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    if (totalDecoded >= 64 * 1024 * 1024) break;
    try {
      const uBuf = zlib.inflateSync(Buffer.from(m[1], "latin1"), { maxOutputLength: 32 * 1024 * 1024 });
      totalDecoded += uBuf.length;
      const u = uBuf.toString("latin1");
      for (const s of u.matchAll(/\[([^\]]+)\]\s*TJ|\(([^()]*)\)\s*Tj/g)) {
        const raw = s[1] || s[2] || "";
        const pieces = [...raw.matchAll(/\(([^()]*)\)/g)].map((x) => x[1]).join("");
        const clean = (pieces || raw).replace(/\\([()\\])/g, "$1");
        if (clean.trim()) out.push(clean);
      }
    } catch {
      // non-deflate stream
    }
  }
  return out.join(" ").replace(/\s+/g, " ").trim();
}

export async function extractPdfTextAndOcr(
  buf: Buffer,
  fileName: string,
  maxPages = 120
): Promise<{ text: string; usedOcr: boolean }> {
  const res = await extractPdfPagesWithOcr(buf, fileName, maxPages);
  return { text: res.pages.map((p) => p.text).join("\n\f\n").trim(), usedOcr: res.usedOcr };
}

export interface PdfExtractedPage {
  pageNo: number;
  text: string;
  usedOcr: boolean;
}

/**
 * Extracts text per page while preserving form-feed (`\f`) page boundaries so
 * multi-invoice PDFs can be split accurately into individual vouchers.
 * Any sparse/scanned page (<180 meaningful chars) automatically triggers per-page Tesseract OCR.
 */
export async function extractPdfPagesWithOcr(
  buf: Buffer,
  fileName: string,
  maxPages = 16
): Promise<{ pages: PdfExtractedPage[]; usedOcr: boolean; totalPagesDetected: number }> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "erp-pdf-"));
  const safePdfName = fileName.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "") || "document.pdf";
  const pdfPath = path.join(/*turbopackIgnore: true*/ tmpDir, safePdfName);
  try {
    await fs.writeFile(pdfPath, buf);
    let rawStdout = "";
    try {
      const { stdout } = await execFileAsync("pdftotext", ["-layout", pdfPath, "-"], {
        timeout: 18000,
        maxBuffer: 10 * 1024 * 1024,
      });
      rawStdout = stdout || "";
    } catch {
      const purePages = extractPdfLayoutPagesPureNode(buf, maxPages);
      rawStdout = purePages.length > 0 ? purePages.join("\f") : extractPdfStreamsFallback(buf);
    }

    const rawPages = rawStdout.split("\f");
    // pdftotext appends a trailing empty entry after the final \f
    if (rawPages.length > 1 && rawPages[rawPages.length - 1].trim() === "") {
      rawPages.pop();
    }

    const totalPagesDetected = Math.max(1, Math.min(maxPages, rawPages.length || 1));
    let anyOcr = false;
    let ocrPagesRun = 0;
    const pages: PdfExtractedPage[] = [];

    for (let i = 0; i < totalPagesDetected; i++) {
      const pText = rawPages[i] ?? "";
      const meaningfulLen = pText.replace(/Signature Not Verified|CENTRAL BOARD|CUSTOMS|\s+/gi, "").length;
      if (meaningfulLen < 180 && ocrPagesRun < 12) {
        ocrPagesRun++;
        try {
          const prefix = path.join(tmpDir, `pg_${i + 1}`);
          await execFileAsync(
            "pdftoppm",
            ["-png", "-f", String(i + 1), "-l", String(i + 1), "-r", "180", pdfPath, prefix],
            { timeout: 20000 }
          );
          const pngFile = (await fs.readdir(tmpDir)).find((n) => n.startsWith(`pg_${i + 1}-`) && n.endsWith(".png"));
          if (pngFile) {
            const { stdout } = await execFileAsync(
              "tesseract",
              [path.join(tmpDir, pngFile), "stdout", "-l", "eng", "--psm", "6"],
              { timeout: 18000, maxBuffer: 2 * 1024 * 1024 }
            ).catch(() => ({ stdout: "" }));
            if (stdout && stdout.trim().length > pText.trim().length) {
              pages.push({ pageNo: i + 1, text: stdout.trim(), usedOcr: true });
              anyOcr = true;
              continue;
            }
          }
        } catch {
          // pdftoppm/tesseract unavailable in this runtime
        }
      }
      pages.push({ pageNo: i + 1, text: pText, usedOcr: false });
    }

    return { pages, usedOcr: anyOcr, totalPagesDetected };
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

/**
 * Local Tesseract OCR helper for uploaded standalone images (JPG/PNG/WEBP),
 * including printed billbooks and handwritten sales bills.
 */
export async function extractImageTextWithTesseract(buf: Buffer, fileName: string): Promise<string> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "erp-img-"));
  const safeName = fileName.replace(/[^A-Za-z0-9._-]/g, "_").replace(/^\.+/, "") || "bill.jpg";
  const imgPath = path.join(/*turbopackIgnore: true*/ tmpDir, safeName);
  try {
    await fs.writeFile(imgPath, buf);
    // Prefer isolated OpenCV preprocessing + multi-PSM Tesseract pipeline when installed on VPS
    const venvPy = process.env.ML_PYTHON_BIN || "/opt/myaccount-ml-venv/bin/python";
    const prepScript = path.join(process.cwd(), "ml", "invoice_pytorch", "ocr_preprocess.py");
    try {
      await fs.access(venvPy);
      await fs.access(prepScript);
      const { stdout: pyOut } = await execFileAsync(venvPy, [prepScript, imgPath], {
        timeout: 45000,
        maxBuffer: 4 * 1024 * 1024,
      });
      const parsed = JSON.parse((pyOut || "{}").trim()) as { text?: string };
      if (parsed.text && parsed.text.trim().length >= 30) {
        return parsed.text.trim();
      }
    } catch {
      // fall through cleanly to direct Tesseract CLI
    }
    const { stdout } = await execFileAsync("tesseract", [imgPath, "stdout", "-l", "eng", "--oem", "1", "--psm", "6"], {
      timeout: 22000,
      maxBuffer: 2 * 1024 * 1024,
    });
    return (stdout || "").trim();
  } catch {
    return "";
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
  }
}

export async function parseContainerFilesToBundle(uploaded: File[]): Promise<{
  draft: ContainerBundleDraft;
  invoice: ParsedInvoicePdfData | null;
  packing: ParsedPackingListPdfData | null;
  boe: ParsedBoePdfData | null;
  filesSummary: Array<{ fileName: string; role: ContainerDocRole; sizeBytes: number; summary: string }>;
  missingSignals: string[];
}> {
  let invoice: ParsedInvoicePdfData | null = null;
  let packing: ParsedPackingListPdfData | null = null;
  let boe: ParsedBoePdfData | null = null;
  let spreadsheetDraft: NormalizedVoucherDraft | null = null;
  let ewayDraft: NormalizedVoucherDraft | null = null;

  const filesSummary: Array<{
    fileName: string;
    role: ContainerDocRole;
    sizeBytes: number;
    summary: string;
  }> = [];

  for (const file of uploaded) {
    const lower = file.name.toLowerCase();
    const buf = Buffer.from(await file.arrayBuffer());
    let role = classifyContainerFileRole(file.name);
    let summaryNote = "";

    if (role === "EWAY_JSON") {
      try {
        const drafts = parseEwayBillJsonText(buf.toString("utf8"));
        if (drafts[0]) ewayDraft = drafts[0];
        summaryNote = ewayDraft ? `E-Way BOE ${ewayDraft.boeOrShippingBillNo} (${ewayDraft.distanceKm} km)` : "JSON read";
      } catch {
        summaryNote = "JSON skipped";
      }
    } else if (role === "SPREADSHEET") {
      try {
        if (lower.endsWith(".xlsx") || lower.endsWith(".xlsm")) {
          const sheets = readXlsxWorkbookFromBuffer(buf, 500);
          for (const sh of sheets) {
            const parsed = parseTabularSheetRows(sh.rows);
            if (parsed[0] && parsed[0].lines.length > 0) {
              if (!spreadsheetDraft || /book1|final/i.test(lower)) spreadsheetDraft = parsed[0];
              break;
            }
          }
        } else {
          const parsed = parseTabularSheetRows(parseDelimitedRows(buf.toString("utf8")));
          if (parsed[0]) spreadsheetDraft = parsed[0];
        }
        summaryNote = spreadsheetDraft
          ? `${spreadsheetDraft.lines.length} items (${spreadsheetDraft.currencyCode} ${spreadsheetDraft.totalForex})`
          : "Workbook read";
      } catch {
        summaryNote = "Workbook skipped";
      }
    } else if (lower.endsWith(".pdf")) {
      const { text, usedOcr } = await extractPdfTextAndOcr(buf, file.name);
      role = classifyContainerFileRole(file.name, text);
      if (role === "BOE") {
        boe = parseBoeOcrText(text);
        summaryNote = `BE ${boe.boeNo || "parsed"} (${boe.portCode}) • AV ₹${boe.totalAssessableValueInr} • BCD ₹${boe.bcdInr} • IGST ₹${boe.igstInr}${usedOcr ? " [OCR]" : ""}`;
      } else if (role === "INVOICE") {
        invoice = parseCommercialInvoiceText(text);
        summaryNote = `Inv ${invoice.invoiceNo || "parsed"} • ${invoice.items.length} items • ${invoice.currencyCode} ${invoice.totalAmountForex}`;
      } else if (role === "PACKING_LIST") {
        packing = parsePackingListText(text);
        summaryNote = `${packing.items.length} rows • ${packing.cartons || 0} CTN • Gross ${packing.grossWeightKg || 0} kg`;
      } else {
        summaryNote = "Supporting PDF (Auto-Attached)";
      }
    } else {
      summaryNote = "Supporting Attachment";
    }

    filesSummary.push({
      fileName: file.name,
      role,
      sizeBytes: file.size,
      summary: summaryNote,
    });
  }

  const draft = buildContainerBundleDraft({
    invoice,
    packing,
    boe,
    spreadsheetDraft,
    ewayDraft,
  });

  const missingSignals: string[] = [];
  if (!boe && !spreadsheetDraft) missingSignals.push("No BOE PDF detected — HSN & Customs Duty estimated where missing.");
  if (!invoice && !spreadsheetDraft && !boe) missingSignals.push("No Commercial Invoice PDF detected — verify supplier & item USD rates.");

  return { draft, invoice, packing, boe, filesSummary, missingSignals };
}
