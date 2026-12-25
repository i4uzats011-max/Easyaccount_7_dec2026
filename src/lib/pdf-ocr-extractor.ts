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

const execFileAsync = promisify(execFile);

export function extractPdfStreamsFallback(buf: Buffer): string {
  const b = buf.toString("latin1");
  const out: string[] = [];
  for (const m of b.matchAll(/stream\r?\n([\s\S]*?)\r?\nendstream/g)) {
    try {
      const u = zlib.inflateSync(Buffer.from(m[1], "latin1")).toString("latin1");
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

export async function extractPdfTextAndOcr(buf: Buffer, fileName: string): Promise<{ text: string; usedOcr: boolean }> {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "erp-pdf-"));
  const pdfPath = path.join(tmpDir, fileName.replace(/[^A-Za-z0-9._-]/g, "_"));
  try {
    await fs.writeFile(pdfPath, buf);
    let text = "";
    try {
      const { stdout } = await execFileAsync("pdftotext", ["-layout", pdfPath, "-"], {
        timeout: 12000,
        maxBuffer: 6 * 1024 * 1024,
      });
      text = stdout || "";
    } catch {
      text = extractPdfStreamsFallback(buf);
    }

    // Scanned BOE PDFs (no embedded text layer) -> render up to 8 pages via Poppler + OCR via Tesseract
    const meaningfulLen = text.replace(/Signature Not Verified|CENTRAL BOARD|CUSTOMS|\s+/gi, "").length;
    if (meaningfulLen < 300) {
      try {
        const prefix = path.join(tmpDir, "pg");
        await execFileAsync("pdftoppm", ["-png", "-f", "1", "-l", "8", "-r", "180", pdfPath, prefix], {
          timeout: 30000,
        });
        const entries = (await fs.readdir(tmpDir)).filter((n) => n.startsWith("pg") && n.endsWith(".png")).sort();
        const ocrParts: string[] = [];
        for (const pg of entries) {
          const { stdout } = await execFileAsync(
            "tesseract",
            [path.join(tmpDir, pg), "stdout", "-l", "eng", "--psm", "6"],
            { timeout: 15000, maxBuffer: 2 * 1024 * 1024 }
          ).catch(() => ({ stdout: "" }));
          if (stdout) ocrParts.push(stdout);
        }
        const ocrText = ocrParts.join("\n").trim();
        if (ocrText.length > text.length) {
          return { text: ocrText, usedOcr: true };
        }
      } catch {
        // pdftoppm/tesseract not available locally
      }
    }
    return { text, usedOcr: false };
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
