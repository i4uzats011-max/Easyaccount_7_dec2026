import crypto from "node:crypto";
import { NextResponse } from "next/server";
import { requireSessionUser } from "@/lib/auth/server";
import { orchestrateComplianceIntelligence } from "@/lib/ml-orchestrator";
import {
  extractImageTextWithTesseract,
  extractPdfPagesWithOcr,
  extractWithDonutDocVqaFallback,
} from "@/lib/pdf-ocr-extractor";
import { verifyGstinChecksum } from "@/lib/gstin-utils";
import { auditParsedBillDocument } from "@/lib/document-entry-auditor";
import { detectServiceBillFromContent } from "@/lib/service-bill-detector";
import { runUnifiedItemAnomalyScan, runUnifiedOrchestrateInsight } from "@/lib/unified-ml-client";
import { classifyUniversalDocument, UNIVERSAL_FORMAT_TRAINING_MATRIX } from "@/lib/universal-document-ml";
import { and, eq, isNull, or } from "drizzle-orm";
import { db, entities, inventoryItems, partyProfiles } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { saveFileToVpsStorage } from "@/lib/byos";
import { filterAndRankFuzzyWithScores } from "@/lib/fuzzy-match";
import { matchContainerItemsToCatalog } from "@/lib/item-semantic-mapper";
import { lookupHsnByCode } from "@/lib/hsn-catalog";
import { mutateMlRegistryJsonLocked } from "@/lib/ml-registry-upsert";
import {
  buildComplianceFlags,
  markDuplicateInvoices,
  mergeMultiPageImageInvoices,
  parseExcelOrCsvInvoices,
  parseInvoiceTextSegment,
  resolveInvoiceCompanyAndType,
  splitPdfPagesIntoInvoices,
  type DetectedVoucherType,
  type ParsedBatchInvoice,
  type ParsedInvoiceItem,
} from "@/lib/multi-invoice-parser";
import { saveUnstructuredArchive } from "@/lib/unstructured-store";
import type { ImportArchiveDocument } from "@/lib/import-archive";
import { verifyGstinCacheFirst, type VerifiedGstinResult } from "@/lib/gstin-cache-verifier";
import { parseBoeOcrText } from "@/lib/container-bundle-parser";
import {
  classifyCustomsDocByText,
  computeCustomsVolumetricCost,
} from "@/lib/customs-doc-schemas-seed";
import { applyLearnedExtractionRules, loadDocumentLearnerState } from "@/lib/document-learning-ml";
import { getGstStateName } from "@/lib/gstin-utils";

interface VisionStructuredInvoice {
  voucherType?: string;
  docCategory?: string;
  pageNumber?: number;
  isContinuationPage?: boolean;
  sellerName?: string;
  sellerGstin?: string;
  buyerName?: string;
  buyerGstin?: string;
  partyName?: string;
  partyGstin?: string;
  supplierInvoiceNo?: string;
  originalInvoiceNo?: string;
  originalInvoiceDate?: string;
  invoiceDate?: string;
  dueDate?: string;
  placeOfSupply?: string;
  vehicleNo?: string;
  ewayBillNo?: string;
  ewayDate?: string;
  ewayValidUntil?: string;
  transporterName?: string;
  transporterId?: string;
  transportMode?: string;
  distanceKm?: number;
  irnNo?: string;
  irnAckNo?: string;
  irnAckDate?: string;
  taxableAmount?: number;
  cgstAmount?: number;
  sgstAmount?: number;
  igstAmount?: number;
  gstAmount?: number;
  freightAmount?: number;
  roundOff?: number;
  grandTotal?: number;
  items?: ParsedInvoiceItem[];
}

const VISION_INVOICE_PROMPT =
  "Extract this Indian GST invoice / Credit Note / Debit Note / Bill of Entry / E-Way Bill (printed, tilted phone photo, multi-page, or handwritten) as strict JSON ONLY (no markdown): {\"docCategory\":\"TAX_INVOICE|CREDIT_DEBIT_NOTE|EWAY_BILL_ONLY|CUSTOMS_BOE|LEDGER_STATEMENT\",\"voucherType\":\"SALES|PURCHASE|CREDIT_NOTE|DEBIT_NOTE|JOURNAL\",\"pageNumber\":1,\"isContinuationPage\":false,\"sellerName\":\"\",\"sellerGstin\":\"\",\"buyerName\":\"\",\"buyerGstin\":\"\",\"partyName\":\"\",\"partyGstin\":\"\",\"supplierInvoiceNo\":\"\",\"originalInvoiceNo\":\"\",\"originalInvoiceDate\":\"YYYY-MM-DD\",\"invoiceDate\":\"YYYY-MM-DD\",\"dueDate\":\"\",\"placeOfSupply\":\"\",\"vehicleNo\":\"\",\"ewayBillNo\":\"\",\"ewayDate\":\"YYYY-MM-DD\",\"ewayValidUntil\":\"YYYY-MM-DD\",\"transporterName\":\"\",\"transporterId\":\"\",\"transportMode\":\"Road|Rail|Air|Ship\",\"distanceKm\":0,\"irnNo\":\"\",\"irnAckNo\":\"\",\"irnAckDate\":\"\",\"taxableAmount\":0,\"cgstAmount\":0,\"sgstAmount\":0,\"igstAmount\":0,\"gstAmount\":0,\"freightAmount\":0,\"roundOff\":0,\"grandTotal\":0,\"items\":[{\"description\":\"\",\"hsnCode\":\"\",\"qty\":1,\"unit\":\"PCS\",\"rate\":0,\"gstRate\":18,\"taxableAmount\":0,\"taxAmount\":0,\"lineTotal\":0}]}. IMPORTANT: Read Credit Note No. even if heading says Tax Invoice. Read supplier & buyer GSTINs accurately (15 chars). Keep ALL line items separately in exact invoice order — DO NOT merge repeated identical items. Strip irrelevant row serial numbers (like '1.', 'Sr.2') from description while keeping model/size/grade specs. Capture E-Way Bill No, Date, Validity, Vehicle No, Transporter Name/ID & Distance accurately. Keep handwritten embedded qty/rate/freight accurately. Preserve exact pageNumber & set isContinuationPage=true for Page 2+. Read OUT PUT IGST / Igst / CGST / SGST even with spaces.";

async function tryOllamaVisionOcrImage(bytes: Uint8Array): Promise<VisionStructuredInvoice | null> {
  const ollamaUrl = (process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").trim().replace(/\/+$/, "");
  const visionModel = (process.env.OLLAMA_VISION_MODEL || process.env.OLLAMA_MODEL || "").trim();
  if (!visionModel) return null;
  try {
    const b64 = Buffer.from(bytes).toString("base64");
    const res = await fetch(`${ollamaUrl}/api/chat`, {
      method: "POST",
      signal: AbortSignal.timeout(70000),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: visionModel,
        messages: [{ role: "user", content: VISION_INVOICE_PROMPT, images: [b64] }],
        stream: false,
        think: false,
        options: { temperature: 0.05, num_predict: 1600 },
      }),
    });
    if (!res.ok) return null;
    const json = (await res.json().catch(() => ({}))) as { message?: { content?: string } };
    const content = (json.message?.content || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    const match = content.match(/\{[\s\S]*\}/);
    return match ? (JSON.parse(match[0]) as VisionStructuredInvoice) : null;
  } catch {
    return null;
  }
}

async function tryVisionOcrImage(bytes: Uint8Array, mime: string): Promise<{
  text: string;
  structured: VisionStructuredInvoice | null;
  note: string | null;
  provider?: "GEMINI_VISION" | "NEON_GATEWAY" | "OLLAMA_VISION" | "NONE";
}> {
  // 1. Optional direct Gemini Vision OCR (best accuracy & lowest cost for cursive handwritten Indian billbooks)
  const geminiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (geminiKey) {
    const geminiModel = (process.env.GEMINI_VISION_MODEL || "gemini-2.5-flash").trim();
    const b64 = Buffer.from(bytes).toString("base64");
    const gRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(geminiModel)}:generateContent`,
      {
        method: "POST",
        signal: AbortSignal.timeout(30000),
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": geminiKey,
        },
        body: JSON.stringify({
          contents: [
            {
              parts: [
                { text: VISION_INVOICE_PROMPT },
                { inlineData: { mimeType: mime, data: b64 } },
              ],
            },
          ],
          generationConfig: { temperature: 0 },
        }),
      }
    ).catch(() => null);
    if (gRes?.ok) {
      const gJson = (await gRes.json().catch(() => ({}))) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const content = gJson.candidates?.[0]?.content?.parts?.map((p) => p.text || "").join("") ?? "";
      const match = content.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          return {
            text: content,
            structured: JSON.parse(match[0]) as VisionStructuredInvoice,
            note: `Gemini Vision (${geminiModel}) parsed bill — verify GSTIN, Party, Items & totals before saving.`,
            provider: "GEMINI_VISION",
          };
        } catch {
          // fall through
        }
      }
    }
  }

  // 2. Neon AI Gateway Vision (use catalog model llama-4-maverick by default; capture exact 403 reason honestly)
  const baseUrl = process.env.NEON_AI_GATEWAY_BASE_URL;
  const token = process.env.NEON_AI_GATEWAY_TOKEN;
  let gatewayErrorNote = "";
  if (baseUrl && token) {
    const b64 = Buffer.from(bytes).toString("base64");
    const aiRes = await fetch(`${baseUrl}/v1/chat/completions`, {
      method: "POST",
      signal: AbortSignal.timeout(25000),
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: process.env.VISION_OCR_MODEL || "llama-4-maverick",
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: VISION_INVOICE_PROMPT },
              { type: "image_url", image_url: { url: `data:${mime};base64,${b64}` } },
            ],
          },
        ],
      }),
    }).catch(() => null);

    if (aiRes?.ok) {
      const aiJson = (await aiRes.json().catch(() => ({}))) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const content = aiJson.choices?.[0]?.message?.content ?? "";
      const match = content.match(/\{[\s\S]*\}/);
      if (match) {
        try {
          return {
            text: content,
            structured: JSON.parse(match[0]) as VisionStructuredInvoice,
            note: "Vision AI parsed bill — verify GSTIN, Party, Items & totals in Yellow Staging.",
            provider: "NEON_GATEWAY",
          };
        } catch {
          // fall through to Ollama Vision
        }
      }
    } else if (aiRes?.status === 403) {
      gatewayErrorNote =
        "Cloud Vision OCR unavailable (Neon AI Gateway HTTP 403: paid_plan_required). Printed bills use OpenCV + Tesseract; add GEMINI_API_KEY or enable Neon paid plan for cursive handwritten billbooks.";
    }
  }

  const ollamaStruct = await tryOllamaVisionOcrImage(bytes);
  if (ollamaStruct) {
    return {
      text: JSON.stringify(ollamaStruct),
      structured: ollamaStruct,
      note: "Local Ollama Vision parsed bill — verify digits in Yellow Staging.",
      provider: "OLLAMA_VISION",
    };
  }

  return {
    text: "",
    structured: null,
    note: gatewayErrorNote || (baseUrl && token ? "Vision AI unavailable — fell back to local OpenCV + Tesseract OCR." : null),
    provider: "NONE",
  };
}

/**
 * Multi-format & Multi-Invoice Document Reader:
 * - Single or batch PDF / Image (handwritten & printed) / Excel (.xlsx, .xlsm) / CSV / TSV
 * - Autonomously splits multi-invoice PDFs (multiple Sales/Purchase/CN/DN/Journal in ONE PDF)
 * - Groups multi-line Excel/CSV rows into distinct vouchers by (VoucherType + InvNo + Date + Party)
 * - Always returns `suggestOnly: true`, `stagingStatus: "DRAFT"`, `requiresHumanConfirmYellow: true`.
 */
export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const form = await request.formData().catch(() => null);
  if (!form) {
    return NextResponse.json({ error: "Upload PDF, image, Excel (.xlsx/.xlsm), or CSV invoice file(s)" }, { status: 400 });
  }

  const allFiles: File[] = [];
  const multi = form.getAll("files");
  for (const item of multi) {
    if (item instanceof File && item.size > 0) allFiles.push(item);
  }
  const single = form.get("file");
  if (single instanceof File && single.size > 0 && !allFiles.some((f) => f.name === single.name && f.size === single.size)) {
    allFiles.push(single);
  }
  if (allFiles.length === 0) {
    return NextResponse.json({ error: "Upload at least one PDF, image, Excel, or CSV file" }, { status: 400 });
  }
  const filesToProcess = allFiles.slice(0, 60);

  const entityGstin = String(form.get("entityGstin") || "").trim().toUpperCase();
  const voucherTypeHint = String(form.get("voucherTypeHint") || "").trim().toUpperCase();
  const tenantId = String(form.get("tenantId") || "").trim();
  const entityId = String(form.get("entityId") || "").trim();
  let tenantEntities: Array<{ id: string; name: string; gstin: string | null }> = [];
  let canPersistArchive = false;
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (tenantId && UUID_RE.test(tenantId)) {
    try {
      const access = await ensureTenantAccess(tenantId, user.id, user.email);
      if (access) {
        canPersistArchive = true;
        const allEntities = await db
          .select({ id: entities.id, name: entities.name, gstin: entities.gstin })
          .from(entities)
          .where(eq(entities.tenant_id, tenantId));
        tenantEntities = access.permissions.entityId
          ? allEntities.filter((e) => e.id === access.permissions.entityId)
          : allEntities;
      }
    } catch {
      canPersistArchive = false;
    }
  }
  const effectiveEntityGstin =
    entityGstin ||
    (entityId ? (tenantEntities.find((e) => e.id === entityId)?.gstin || "").trim().toUpperCase() : "");
  let existingBillNos: string[] = [];
  try {
    const rawExisting = form.get("existingBillNos");
    if (typeof rawExisting === "string" && rawExisting.trim()) {
      const parsed = JSON.parse(rawExisting);
      if (Array.isArray(parsed)) existingBillNos = parsed.map(String);
    }
  } catch {
    existingBillNos = [];
  }

  const stagedAttachmentByFileName = new Map<
    string,
    { fileId: string; relativePath: string; fileName: string; mimeType: string; fileSize: number; provider: "VPS_SERVER" }
  >();
  const contentHashByFileName = new Map<string, string>();
  const batchInvoices: ParsedBatchInvoice[] = [];
  const rawDocsForArchive: Array<{
    fileName: string;
    mimeType: string;
    fileSize: number;
    format: "IMAGE" | "EXCEL_CSV" | "PDF_TEXT" | "TEXT";
    parserMode: string;
    usedOcr: boolean;
    pages: Array<{ pageNo: number; text: string; usedOcr: boolean }>;
    rawText: string;
  }> = [];
  const rawTextByInvoiceId = new Map<string, string>();
  const notes: string[] = [];
  let primaryRawText = "";
  let primaryUsedOcr = false;
  let primaryIsImage = false;
  let primaryDetectedFormat: "IMAGE" | "EXCEL_CSV" | "PDF_TEXT" = "PDF_TEXT";
  let primaryParserMode: "TEXT_PDF_SPREADSHEET" | "VISION_AI_GATEWAY" | "LOCAL_TESSERACT_OCR" = "TEXT_PDF_SPREADSHEET";

  for (let fi = 0; fi < filesToProcess.length; fi++) {
    const file = filesToProcess[fi];
    if (file.size > 30 * 1024 * 1024) {
      return NextResponse.json(
        { error: `File "${file.name}" exceeds the 30 MB per-document upload limit.` },
        { status: 413 }
      );
    }
    const buf = Buffer.from(await file.arrayBuffer());
    const bytes = new Uint8Array(buf);
    const fileSha256 = crypto.createHash("sha256").update(buf).digest("hex");
    contentHashByFileName.set(file.name, fileSha256);

    // Persist EVERY uploaded bill file directly to VPS storage vault BEFORE parsing
    // so the voucher ALWAYS links & serves the original PDF/image even after page refresh!
    if (canPersistArchive && tenantId && (entityId || tenantEntities[0]?.id)) {
      const storageEntityId = entityId && UUID_RE.test(entityId) ? entityId : tenantEntities[0].id;
      try {
        const storedFile = await saveFileToVpsStorage({
          tenantId,
          entityId: storageEntityId,
          voucherId: `staging_${fileSha256.slice(0, 12)}`,
          fileName: file.name,
          bytes,
        });
        stagedAttachmentByFileName.set(file.name, {
          fileId: storedFile.fileId,
          relativePath: storedFile.relativePath,
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          fileSize: file.size,
          provider: "VPS_SERVER",
        });
      } catch {
        // Non-blocking: parsing continues even if local disk vault is read-only
      }
    }

    const lowerName = file.name.toLowerCase();
    const isImage = file.type.startsWith("image/") || /\.(png|jpe?g|webp)$/i.test(lowerName);
    const isExcelOrCsv =
      /\.(xlsx|xlsm|xls|csv|tsv)$/i.test(lowerName) ||
      file.type.includes("spreadsheet") ||
      file.type === "text/csv";
    const isPdf = lowerName.endsWith(".pdf") || file.type === "application/pdf";

    if (isExcelOrCsv) {
      if (fi === 0) primaryDetectedFormat = "EXCEL_CSV";
      try {
        const xlInvoices = parseExcelOrCsvInvoices({
          buf,
          fileName: file.name,
          voucherTypeHint,
        });
        if (xlInvoices.length > 0) {
          const resolvedXl = xlInvoices.map((inv) =>
            tenantEntities.length > 0
              ? resolveInvoiceCompanyAndType({ invoice: inv, entities: tenantEntities, selectedEntityId: entityId || null })
              : inv
          );
          batchInvoices.push(...resolvedXl);
          for (const inv of resolvedXl) {
            rawTextByInvoiceId.set(inv.id, inv.rawSnippet || "");
          }
          if (!primaryRawText) primaryRawText = resolvedXl[0].rawSnippet;
          rawDocsForArchive.push({
            fileName: file.name,
            mimeType: file.type || "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            fileSize: file.size,
            format: "EXCEL_CSV",
            parserMode: "TEXT_PDF_SPREADSHEET",
            usedOcr: false,
            pages: [{ pageNo: 1, text: resolvedXl.map((r) => r.rawSnippet).join("\n").slice(0, 60000), usedOcr: false }],
            rawText: resolvedXl.map((r) => r.rawSnippet).join("\n").slice(0, 120000),
          });
          notes.push(`${file.name}: split into ${resolvedXl.length} voucher(s) from spreadsheet.`);
        } else {
          notes.push(`${file.name}: no recognizable invoice rows found (check headers: Invoice No, Date, Party, Amount).`);
        }
      } catch {
        notes.push(`${file.name}: failed to parse workbook — save as .xlsx or .csv and retry.`);
      }
      continue;
    }

    if (isImage) {
      if (fi === 0) {
        primaryIsImage = true;
        primaryDetectedFormat = "IMAGE";
      }
      const mime = /^image\/(png|jpeg|jpg|webp|gif)$/i.test(file.type || "")
        ? file.type.toLowerCase() === "image/jpg"
          ? "image/jpeg"
          : file.type.toLowerCase()
        : "image/jpeg";
      const vision = await tryVisionOcrImage(bytes, mime);
      let imgText = vision.text;
      let usedLocalOcr = false;

      if (!vision.structured && imgText.trim().length < 25) {
        const localOcr = await extractImageTextWithTesseract(buf, file.name);
        if (localOcr) {
          imgText = localOcr;
          usedLocalOcr = true;
        }
      }

      if (fi === 0) {
        primaryParserMode = vision.structured ? "VISION_AI_GATEWAY" : "LOCAL_TESSERACT_OCR";
        primaryUsedOcr = true;
        primaryRawText = imgText;
      }

      if (vision.note) notes.push(`${file.name}: ${vision.note}`);
      else if (usedLocalOcr) {
        notes.push(`${file.name}: parsed via local Tesseract OCR — always verify handwritten cursive digits before Confirm.`);
      } else if (!vision.structured && !imgText) {
        notes.push(`${file.name}: OCR extracted no readable text (blurry/handwritten photo). Enter fields in Yellow Queue manually & attach image.`);
      }

      const imgId = `img_${fi + 1}_${Date.now()}`;
      const rawImgInv = parseInvoiceTextSegment({
        id: imgId,
        sourceFileName: file.name,
        pageRange: vision.structured?.pageNumber ? `img p.${vision.structured.pageNumber}` : "image",
        text: imgText,
        usedOcr: true,
        isImage: true,
        entityGstin: effectiveEntityGstin,
        voucherTypeHint,
        visionStructured: vision.structured,
      });
      rawImgInv.contentHash = fileSha256;
      const resolvedImgInv =
        tenantEntities.length > 0
          ? resolveInvoiceCompanyAndType({ invoice: rawImgInv, entities: tenantEntities, selectedEntityId: entityId || null })
          : rawImgInv;
      const needsDonutImg =
        !vision.structured &&
        resolvedImgInv.docCategory !== "LEDGER_STATEMENT" &&
        resolvedImgInv.docCategory !== "TRACKING_SHEET" &&
        (!resolvedImgInv.invoiceNo || !resolvedImgInv.invoiceDate || !resolvedImgInv.grandTotal || resolvedImgInv.grandTotal <= 0);
      if (needsDonutImg) {
        const donut = await extractWithDonutDocVqaFallback(buf, file.name, verifyGstinChecksum);
        if (donut) {
          const rescued: string[] = [];
          if (!resolvedImgInv.invoiceNo && donut.invoiceNo) {
            resolvedImgInv.invoiceNo = donut.invoiceNo;
            rescued.push("invoiceNo");
          }
          if (!resolvedImgInv.invoiceDate && donut.invoiceDate) {
            resolvedImgInv.invoiceDate = donut.invoiceDate;
            rescued.push("invoiceDate");
          }
          if ((!resolvedImgInv.grandTotal || resolvedImgInv.grandTotal <= 0) && donut.grandTotal > 0) {
            resolvedImgInv.grandTotal = donut.grandTotal;
            rescued.push("grandTotal");
          }
          if (!resolvedImgInv.partyGstin && donut.supplierGstinValid && donut.supplierGstin) {
            resolvedImgInv.partyGstin = donut.supplierGstin;
            rescued.push("partyGstin(Mod36✓)");
          }
          if (rescued.length > 0) {
            notes.push(
              `${file.name}: Donut DocVQA fallback rescued [${rescued.join(", ")}] in ${(donut.elapsedLoadS + donut.elapsedInferS).toFixed(1)}s (RSS ${Math.round(donut.peakRssMb)} MB) — verify before Confirm.`
            );
            if (fi === 0) primaryParserMode = "LOCAL_TESSERACT_OCR";
          }
        }
      }
      rawTextByInvoiceId.set(imgId, imgText.slice(0, 80000));
      rawDocsForArchive.push({
        fileName: file.name,
        mimeType: mime,
        fileSize: file.size,
        format: "IMAGE",
        parserMode: vision.structured ? "VISION_AI_GATEWAY" : "LOCAL_TESSERACT_OCR",
        usedOcr: true,
        pages: [{ pageNo: 1, text: imgText.slice(0, 80000), usedOcr: true }],
        rawText: imgText.slice(0, 120000),
      });
      batchInvoices.push(resolvedImgInv);
      continue;
    }

    if (isPdf) {
      if (fi === 0) primaryDetectedFormat = "PDF_TEXT";
      const pdfRes = await extractPdfPagesWithOcr(buf, file.name, 16).catch(() => ({
        pages: [{ pageNo: 1, text: "", usedOcr: false }],
        usedOcr: false,
        totalPagesDetected: 1,
      }));
      const segments = splitPdfPagesIntoInvoices(pdfRes.pages);
      if (fi === 0) {
        primaryUsedOcr = pdfRes.usedOcr;
        if (pdfRes.usedOcr) primaryParserMode = "LOCAL_TESSERACT_OCR";
        primaryRawText = segments[0]?.text || "";
      }
      if (segments.length > 1) {
        notes.push(`${file.name}: multi-invoice PDF auto-split into ${segments.length} separate vouchers across ${pdfRes.totalPagesDetected} page(s).`);
      } else if (pdfRes.usedOcr) {
        notes.push(`${file.name}: scanned PDF parsed via local Tesseract OCR — verify figures before Confirm.`);
      }
      rawDocsForArchive.push({
        fileName: file.name,
        mimeType: file.type || "application/pdf",
        fileSize: file.size,
        format: "PDF_TEXT",
        parserMode: pdfRes.usedOcr ? "LOCAL_TESSERACT_OCR" : "TEXT_PDF_SPREADSHEET",
        usedOcr: pdfRes.usedOcr,
        pages: pdfRes.pages.map((p) => ({
          pageNo: p.pageNo,
          text: String(p.text || "").slice(0, 40000),
          usedOcr: Boolean(p.usedOcr),
        })),
        rawText: pdfRes.pages.map((p) => `--- PAGE ${p.pageNo} ---\n${p.text || ""}`).join("\n\n").slice(0, 180000),
      });
      for (let si = 0; si < segments.length; si++) {
        const seg = segments[si];
        const segId = `pdf_${fi + 1}_${si + 1}_${Date.now()}`;
        const rawSegInv = parseInvoiceTextSegment({
          id: segId,
          sourceFileName: file.name,
          pageRange: seg.pageRange,
          text: seg.text,
          usedOcr: seg.usedOcr,
          isImage: false,
          entityGstin: effectiveEntityGstin,
          voucherTypeHint,
        });
        rawSegInv.contentHash = `${fileSha256}_${si}`;
        const resolvedSegInv =
          tenantEntities.length > 0
            ? resolveInvoiceCompanyAndType({ invoice: rawSegInv, entities: tenantEntities, selectedEntityId: entityId || null })
            : rawSegInv;
        const needsDonutPdf =
          segments.length === 1 &&
          resolvedSegInv.docCategory !== "LEDGER_STATEMENT" &&
          resolvedSegInv.docCategory !== "TRACKING_SHEET" &&
          resolvedSegInv.docCategory !== "EWAY_BILL_ONLY" &&
          (!resolvedSegInv.invoiceNo || !resolvedSegInv.invoiceDate || !resolvedSegInv.grandTotal || resolvedSegInv.grandTotal <= 0);
        if (needsDonutPdf) {
          const donut = await extractWithDonutDocVqaFallback(buf, file.name, verifyGstinChecksum);
          if (donut) {
            const rescued: string[] = [];
            if (!resolvedSegInv.invoiceNo && donut.invoiceNo) {
              resolvedSegInv.invoiceNo = donut.invoiceNo;
              rescued.push("invoiceNo");
            }
            if (!resolvedSegInv.invoiceDate && donut.invoiceDate) {
              resolvedSegInv.invoiceDate = donut.invoiceDate;
              rescued.push("invoiceDate");
            }
            if ((!resolvedSegInv.grandTotal || resolvedSegInv.grandTotal <= 0) && donut.grandTotal > 0) {
              resolvedSegInv.grandTotal = donut.grandTotal;
              rescued.push("grandTotal");
            }
            if (!resolvedSegInv.partyGstin && donut.supplierGstinValid && donut.supplierGstin) {
              resolvedSegInv.partyGstin = donut.supplierGstin;
              rescued.push("partyGstin(Mod36✓)");
            }
            if (rescued.length > 0) {
              notes.push(
                `${file.name}: Donut DocVQA fallback rescued [${rescued.join(", ")}] in ${(donut.elapsedLoadS + donut.elapsedInferS).toFixed(1)}s (RSS ${Math.round(donut.peakRssMb)} MB) — verify before Confirm.`
              );
            }
          }
        }
        rawTextByInvoiceId.set(segId, String(seg.text || "").slice(0, 120000));
        batchInvoices.push(resolvedSegInv);
      }
      continue;
    }

    // Fallback plain text / unknown
    const raw = new TextDecoder("utf8", { fatal: false }).decode(bytes);
    if (!primaryRawText) primaryRawText = raw.slice(0, 6000);
    const txtId = `txt_${fi + 1}_${Date.now()}`;
    const rawTxtInv = parseInvoiceTextSegment({
      id: txtId,
      sourceFileName: file.name,
      pageRange: "doc",
      text: raw.slice(0, 16000),
      usedOcr: false,
      entityGstin: effectiveEntityGstin,
      voucherTypeHint,
    });
    const resolvedTxtInv =
      tenantEntities.length > 0
        ? resolveInvoiceCompanyAndType({ invoice: rawTxtInv, entities: tenantEntities, selectedEntityId: entityId || null })
        : rawTxtInv;
    rawTextByInvoiceId.set(txtId, raw.slice(0, 120000));
    rawDocsForArchive.push({
      fileName: file.name,
      mimeType: file.type || "text/plain",
      fileSize: file.size,
      format: "TEXT",
      parserMode: "TEXT_PDF_SPREADSHEET",
      usedOcr: false,
      pages: [{ pageNo: 1, text: raw.slice(0, 80000), usedOcr: false }],
      rawText: raw.slice(0, 120000),
    });
    batchInvoices.push(resolvedTxtInv);
  }

  // Step 1: Merge multi-page image photos (e.g., Page 1 + Page 2 of same invoice), then mark duplicates (including exact SHA-256)
  const mergedBatch = mergeMultiPageImageInvoices(batchInvoices);
  const invoices = markDuplicateInvoices(mergedBatch, existingBillNos);
  const splitSummary: Record<DetectedVoucherType, number> = {
    SALES: 0,
    PURCHASE: 0,
    CREDIT_NOTE: 0,
    DEBIT_NOTE: 0,
    JOURNAL: 0,
    PURCHASE_ORDER: 0,
    PURCHASE_REQUISITION: 0,
  };
  for (const inv of invoices) {
    splitSummary[inv.voucherType] = (splitSummary[inv.voucherType] || 0) + 1;
  }

  // Step 2: Apply online self-learning layout-anchor rules BEFORE GST/Party/Item verification & audit
  let learnerAppliedCount = 0;
  try {
    const scopedTenantId = canPersistArchive && tenantId ? tenantId : undefined;
    const learnerState = await loadDocumentLearnerState(scopedTenantId);
    for (let idx = 0; idx < invoices.length; idx++) {
      const inv = invoices[idx];
      const segTxt = rawTextByInvoiceId.get(inv.id) || primaryRawText || "";
      const learned = applyLearnedExtractionRules({
        invoice: inv,
        rawText: segTxt,
        state: learnerState,
        tenantId: scopedTenantId,
      });
      if (learned.appliedRuleKey) {
        invoices[idx] = learned.invoice;
        learnerAppliedCount++;
      }
    }
  } catch {
    // Non-blocking ML enhancement
  }

  // Step 3: Load DB Party Profiles & Inventory Items for GSTIN-first -> Name-fallback Party verify & Item Verify/Auto-Create plan
  let dbParties: Array<{
    id: string;
    name: string;
    gstin: string | null;
    pan: string | null;
    address: string | null;
    state: string | null;
    pincode: string | null;
    entity_id: string | null;
  }> = [];
  let dbItems: Array<{
    id: string;
    name: string;
    tally_original_name: string | null;
    sku: string;
    hsn_code: string | null;
    unit: string;
    gst_rate: string;
    entity_id: string;
  }> = [];
  if (canPersistArchive && tenantId) {
    const targetEntId = entityId && entityId !== "ALL" && UUID_RE.test(entityId) ? entityId : null;
    try {
      const [pRows, iRows] = await Promise.all([
        db
          .select({
            id: partyProfiles.id,
            name: partyProfiles.name,
            gstin: partyProfiles.gstin,
            pan: partyProfiles.pan,
            address: partyProfiles.address,
            state: partyProfiles.state,
            pincode: partyProfiles.pincode,
            entity_id: partyProfiles.entity_id,
          })
          .from(partyProfiles)
          .where(
            targetEntId
              ? and(
                  eq(partyProfiles.tenant_id, tenantId),
                  or(eq(partyProfiles.entity_id, targetEntId), isNull(partyProfiles.entity_id))
                )
              : eq(partyProfiles.tenant_id, tenantId)
          )
          .limit(3000),
        db
          .select({
            id: inventoryItems.id,
            name: inventoryItems.name,
            tally_original_name: inventoryItems.tally_original_name,
            sku: inventoryItems.sku,
            hsn_code: inventoryItems.hsn_code,
            unit: inventoryItems.unit,
            gst_rate: inventoryItems.gst_rate,
            entity_id: inventoryItems.entity_id,
          })
          .from(inventoryItems)
          .where(
            targetEntId
              ? and(eq(inventoryItems.tenant_id, tenantId), eq(inventoryItems.entity_id, targetEntId))
              : eq(inventoryItems.tenant_id, tenantId)
          )
          .limit(4000),
      ]);
      dbParties = pRows;
      dbItems = iRows;
    } catch {
      // Non-blocking fallback
    }
  }

  // Step 4: Verify BOTH sellerGstin & buyerGstin FIRST (DB-first -> Cache -> API) & resolve Party (GSTIN-first, Name/PAN fallback when GSTIN missing!)
  const verifiedGstinMap = new Map<string, VerifiedGstinResult>();
  const allUniqueGstins = Array.from(
    new Set(
      invoices
        .flatMap((inv) => [inv.sellerGstin, inv.buyerGstin, inv.partyGstin])
        .map((g) => (g || "").trim().toUpperCase())
        .filter((g) => g.length === 15)
    )
  ).slice(0, 25);

  if (allUniqueGstins.length > 0) {
    await Promise.all(
      allUniqueGstins.map(async (g) => {
        const res = await verifyGstinCacheFirst({
          gstin: g,
          tenantId: canPersistArchive && tenantId ? tenantId : undefined,
          allowPaidApi: canPersistArchive,
        });
        verifiedGstinMap.set(g, res);
      })
    );
  }

  for (let i = 0; i < invoices.length; i++) {
    let inv = invoices[i];
    // Re-run entity match using verified GSTIN legal/trade names when OCR missed company name
    if (tenantEntities.length > 0) {
      const sv = inv.sellerGstin ? verifiedGstinMap.get(inv.sellerGstin.trim().toUpperCase()) : undefined;
      const bv = inv.buyerGstin ? verifiedGstinMap.get(inv.buyerGstin.trim().toUpperCase()) : undefined;
      if (sv?.ok && !inv.sellerName && (sv.tradeName || sv.legalName)) inv = { ...inv, sellerName: sv.tradeName || sv.legalName };
      if (bv?.ok && !inv.buyerName && (bv.tradeName || bv.legalName)) inv = { ...inv, buyerName: bv.tradeName || bv.legalName };
      inv = resolveInvoiceCompanyAndType({
        invoice: inv,
        entities: tenantEntities,
        selectedEntityId: entityId || null,
      });
    }

    const pg = (inv.partyGstin || "").trim().toUpperCase();
    const gv = pg ? verifiedGstinMap.get(pg) : undefined;
    const dbPartyByGstin = pg
      ? dbParties.find((p) => (p.gstin || "").trim().toUpperCase() === pg)
      : undefined;

    if (pg) {
      if (gv && !gv.ok) {
        inv.partyVerification = {
          status: "INVALID_GSTIN",
          note: gv.error || "GSTIN failed 15-char format/checksum check",
        };
      } else if (dbPartyByGstin) {
        inv.partyName = dbPartyByGstin.name || gv?.tradeName || gv?.legalName || inv.partyName;
        inv.placeOfSupply = inv.placeOfSupply || dbPartyByGstin.state || getGstStateName(pg.slice(0, 2)) || undefined;
        inv.partyVerification = {
          status: "VERIFIED_GSTIN_DB",
          matchedPartyId: dbPartyByGstin.id,
          matchedPartyName: dbPartyByGstin.name,
          matchedPartyGstin: pg,
          matchScore: 100,
          legalName: gv?.legalName || dbPartyByGstin.name,
          tradeName: gv?.tradeName || dbPartyByGstin.name,
          address: gv?.address || dbPartyByGstin.address || "",
          stateName: getGstStateName(pg.slice(0, 2)) || gv?.stateName || dbPartyByGstin.state || "",
          stateCode: pg.slice(0, 2),
          pincode: gv?.pincode || dbPartyByGstin.pincode || "",
          note: "Matched existing DB party by exact GSTIN",
        };
      } else if (gv?.ok) {
        if ((!inv.partyName || inv.partyName.length < 3) && (gv.tradeName || gv.legalName)) {
          inv.partyName = gv.tradeName || gv.legalName;
        }
        const authState = getGstStateName(pg.slice(0, 2)) || gv.stateName || "";
        if (authState) inv.placeOfSupply = authState;
        inv.partyVerification = {
          status:
            gv.source === "GSTIN_API_KEY_CACHED"
              ? "VERIFIED_GSTIN_API"
              : gv.source === "GSTIN_CACHE_DB"
                ? "VERIFIED_GSTIN_CACHE"
                : gv.source === "ENTITY_DB"
                  ? "VERIFIED_ENTITY_DB"
                  : "CHECKSUM_VALID_OFFLINE",
          matchedPartyId: null,
          matchedPartyName: gv.tradeName || gv.legalName || inv.partyName,
          matchedPartyGstin: pg,
          matchScore: gv.source === "ZERO_TOKEN_AGENT" ? 70 : 100,
          legalName: gv.legalName,
          tradeName: gv.tradeName,
          address: gv.address,
          stateName: authState,
          stateCode: pg.slice(0, 2),
          pincode: gv.pincode,
          note:
            gv.source === "ZERO_TOKEN_AGENT"
              ? "GSTIN checksum valid offline — confirm legal name & create Party"
              : `Verified via ${gv.source} — ready to create Party ledger`,
        };
      }
    } else if (inv.partyName && dbParties.length > 0) {
      // Missing GSTIN fallback: verify party strictly by PAN or exact/fuzzy name inside DB!
      const panMatch = inv.partyPan
        ? dbParties.find((p) => (p.pan || "").trim().toUpperCase() === inv.partyPan.toUpperCase())
        : undefined;
      const ranked = panMatch
        ? [{ item: panMatch, score: 1000 }]
        : filterAndRankFuzzyWithScores(dbParties, inv.partyName, (p) => [p.name, p.gstin || "", p.pan || ""]);
      const best = ranked[0];
      if (best && best.score >= 700) {
        inv.partyName = best.item.name;
        if (best.item.gstin && !inv.partyGstin) {
          inv.partyGstin = best.item.gstin.trim().toUpperCase();
          inv.partyPan = inv.partyGstin.slice(2, 12);
        }
        inv.partyVerification = {
          status: "VERIFIED_PARTY_NAME_DB",
          matchedPartyId: best.item.id,
          matchedPartyName: best.item.name,
          matchedPartyGstin: best.item.gstin || "",
          matchScore: Math.min(100, Math.round((best.score / 1040) * 100)),
          address: best.item.address || "",
          stateName: best.item.state || "",
          pincode: best.item.pincode || "",
          note: panMatch
            ? "No GSTIN on bill — matched existing DB party by PAN"
            : `No GSTIN on bill — matched existing DB party by name (${Math.round((best.score / 1040) * 100)}%)`,
        };
      } else {
        inv.partyVerification = {
          status: "CREATE_NEW_PARTY",
          matchedPartyId: null,
          matchedPartyName: inv.partyName,
          note: "No GSTIN & no close DB party match — create Unregistered/Regular Party before saving",
        };
      }
    } else {
      inv.partyVerification = {
        status: "UNVERIFIED_NO_GSTIN",
        matchedPartyId: null,
        note: "Neither GSTIN nor Party Name detected — verify manually",
      };
    }

    // Step 5: Verify ALL line items against company DB inventory catalog (semantic match + HSN/unit check + CREATE_NEW plan!)
    if (inv.items.length > 0 && inv.docCategory !== "LEDGER_STATEMENT" && inv.docCategory !== "CUSTOMS_BOE") {
      const targetEntityId =
        inv.entityMatch?.matchedEntityId ||
        (entityId && entityId !== "ALL" && UUID_RE.test(entityId) ? entityId : "");
      const entityCatalog = (targetEntityId ? dbItems.filter((it) => it.entity_id === targetEntityId) : dbItems).map(
        (it) => ({
          id: it.id,
          name: it.name,
          tally_original_name: it.tally_original_name || it.name,
          sku: it.sku,
          hsn_code: it.hsn_code || "",
          unit: it.unit,
          gst_rate: it.gst_rate,
        })
      );
      const enrichWithHsnVerify = (
        hsnCode: string,
        rawDesc: string
      ): { hsnDescription?: string; hsnNameCheck: "VERIFIED" | "CHECK_HSN_NAME" | "UNKNOWN_HSN" } => {
        const cleanHsn = (hsnCode || "").replace(/\D/g, "");
        if (cleanHsn.length < 2) return { hsnNameCheck: "UNKNOWN_HSN" };
        const info = lookupHsnByCode(cleanHsn);
        if (!info?.description) return { hsnNameCheck: "UNKNOWN_HSN" };
        const descWords = new Set(
          (info.description || "")
            .toLowerCase()
            .replace(/[^a-z0-9\s]/g, " ")
            .split(/\s+/)
            .filter((w) => w.length >= 3)
        );
        const itemWords = (rawDesc || "")
          .toLowerCase()
          .replace(/[^a-z0-9\s]/g, " ")
          .split(/\s+/)
          .filter((w) => w.length >= 3);
        const hasOverlap = itemWords.some(
          (w) => descWords.has(w) || [...descWords].some((d) => d.startsWith(w.slice(0, 4)) || w.startsWith(d.slice(0, 4)))
        );
        return {
          hsnDescription: info.description,
          hsnNameCheck: itemWords.length === 0 || hasOverlap ? "VERIFIED" : "CHECK_HSN_NAME",
        };
      };

      const hsnLearnEntries: Array<{ hsn: string; desc: string; gstRate: number; sampleName: string }> = [];
      if (entityCatalog.length > 0) {
        const mapped = await matchContainerItemsToCatalog({
          items: inv.items.map((it) => ({ itemName: it.description, hsnCode: it.hsnCode, unit: it.unit, gstRate: it.gstRate })),
          catalog: entityCatalog,
          supplierName: inv.sellerName || inv.partyName,
          enableOllamaAssist: false,
        });
        inv.itemVerificationPlan = mapped.map((m, lineIndex) => {
          const srcIt = inv.items[lineIndex];
          const finalHsn = srcIt.hsnCode || m.matchedMasterHsn || "";
          const hv = enrichWithHsnVerify(finalHsn, srcIt.description);
          if (finalHsn.replace(/\D/g, "").length >= 4 && hv.hsnDescription) {
            hsnLearnEntries.push({
              hsn: finalHsn.replace(/\D/g, ""),
              desc: hv.hsnDescription,
              gstRate: Number(srcIt.gstRate || 0),
              sampleName: (srcIt.description || "").slice(0, 80),
            });
          }
          return {
            lineIndex,
            rawDescription: srcIt.description,
            hsnCode: finalHsn,
            qty: srcIt.qty,
            unit: srcIt.unit || m.matchedMasterUnit || "PCS",
            rate: srcIt.rate,
            gstRate: srcIt.gstRate,
            matchedMasterItemId: m.matchedMasterItemId,
            matchedMasterItemName: m.matchedMasterItemName,
            matchedTallyOriginalName: m.matchedTallyOriginalName,
            matchedMasterUnit: m.matchedMasterUnit,
            matchedMasterHsn: m.matchedMasterHsn,
            confidence: m.confidence,
            method: m.method,
            reviewStatus: m.reviewStatus,
            reason:
              hv.hsnNameCheck === "CHECK_HSN_NAME" && hv.hsnDescription
                ? `${m.reason} | Verify HSN ${finalHsn}: "${hv.hsnDescription.slice(0, 48)}"`
                : m.reason,
            hsnDescription: hv.hsnDescription,
            hsnNameCheck: hv.hsnNameCheck,
          };
        });
      } else {
        inv.itemVerificationPlan = inv.items.map((srcIt, lineIndex) => {
          const hv = enrichWithHsnVerify(srcIt.hsnCode || "", srcIt.description);
          if ((srcIt.hsnCode || "").replace(/\D/g, "").length >= 4 && hv.hsnDescription) {
            hsnLearnEntries.push({
              hsn: (srcIt.hsnCode || "").replace(/\D/g, ""),
              desc: hv.hsnDescription,
              gstRate: Number(srcIt.gstRate || 0),
              sampleName: (srcIt.description || "").slice(0, 80),
            });
          }
          return {
            lineIndex,
            rawDescription: srcIt.description,
            hsnCode: srcIt.hsnCode || "",
            qty: srcIt.qty,
            unit: srcIt.unit || "PCS",
            rate: srcIt.rate,
            gstRate: srcIt.gstRate,
            matchedMasterItemId: null,
            matchedMasterItemName: srcIt.description,
            matchedMasterUnit: srcIt.unit || "PCS",
            matchedMasterHsn: srcIt.hsnCode || "",
            confidence: 0,
            method: "NEW_ITEM" as const,
            reviewStatus: "CREATE_NEW" as const,
            reason:
              hv.hsnNameCheck === "CHECK_HSN_NAME" && hv.hsnDescription
                ? `No existing stock items — create new | Verify HSN ${srcIt.hsnCode}: "${hv.hsnDescription.slice(0, 48)}"`
                : "No existing stock items in company — create new item",
            hsnDescription: hv.hsnDescription,
            hsnNameCheck: hv.hsnNameCheck,
          };
        });
      }
      if (hsnLearnEntries.length > 0 && canPersistArchive) {
        await mutateMlRegistryJsonLocked<Record<string, { desc: string; gstRate: number; samples: string[]; updatedAt: string }>, void>({
          modelKey: "global_hsn_directory_jsonb",
          tuningWindow: "GLOBAL_SUPPORTING_CACHE",
          defaultAccuracyScore: "1.0000",
          parse: (raw) => {
            try {
              const p = JSON.parse(raw || "{}");
              return p && typeof p === "object" ? p : {};
            } catch {
              return {};
            }
          },
          mutate: (cur) => {
            const next = { ...cur };
            const nowIso = new Date().toISOString();
            for (const e of hsnLearnEntries.slice(0, 20)) {
              const prev = next[e.hsn] || { desc: e.desc, gstRate: e.gstRate, samples: [], updatedAt: nowIso };
              const sampleClean = e.sampleName.trim();
              const samples = sampleClean && !prev.samples.includes(sampleClean)
                ? [sampleClean, ...prev.samples].slice(0, 12)
                : prev.samples;
              next[e.hsn] = { desc: e.desc || prev.desc, gstRate: e.gstRate || prev.gstRate, samples, updatedAt: nowIso };
            }
            return { next, samplesTrained: Object.keys(next).length, result: undefined };
          },
        }).catch(() => undefined);
      }
    }

    // Recompute compliance flags AFTER GSTIN, Party & Item resolution
    inv.gstComplianceFlags = buildComplianceFlags(inv);
    const customsMatch = classifyCustomsDocByText(primaryRawText, inv.sourceFileName || filesToProcess[0]?.name || "");
    if (inv.docCategory === "CUSTOMS_BOE" || (customsMatch && customsMatch.docCode.startsWith("BOE_"))) {
      const boe = parseBoeOcrText(primaryRawText);
      const boeWt = boe.grossWeightKg || boe.itemHsnMatches.reduce((s, x) => s + (x.cQty || 0), 0);
      const vol = computeCustomsVolumetricCost({
        totalDutyInr: boe.totalDutyInr,
        qtyKgs: boeWt,
        grossWeightKg: boe.grossWeightKg,
      });
      if (!inv.invoiceNo && boe.boeNo) inv.invoiceNo = boe.boeNo;
      if (!inv.invoiceDate && boe.boeDate) inv.invoiceDate = boe.boeDate;
      if (!inv.igstAmount && boe.igstInr > 0) inv.igstAmount = boe.igstInr;
      if (!inv.grandTotal && (boe.totalDutyInr > 0 || boe.totalAssessableValueInr > 0)) {
        inv.grandTotal = boe.totalDutyInr || boe.totalAssessableValueInr;
      }
      inv.docCategory = "CUSTOMS_BOE";
      inv.gstComplianceFlags.unshift(
        `${customsMatch?.label || "Customs Bill of Entry"} • Port=${boe.portCode || "?"} BE=${boe.boeNo || "?"} AV=₹${boe.totalAssessableValueInr.toFixed(0)} BCD=₹${boe.bcdInr.toFixed(0)} SWS=₹${boe.swsInr.toFixed(0)} IGST=₹${boe.igstInr.toFixed(0)} Duty/KG=₹${vol.costPerKg}`
      );
    } else if (customsMatch && customsMatch.docCode.startsWith("SHIPPING_BILL_")) {
      inv.gstComplianceFlags.unshift(
        `${customsMatch.label} detected — verify Port Code + 7-digit SB No. + LEO/EGM for GSTR-1 Table 6A & IGST/DBK/RoDTEP tracking`
      );
    } else if (customsMatch && customsMatch.isTrackingOnly) {
      inv.docCategory = "TRACKING_SHEET";
      inv.gstComplianceFlags.unshift(`${customsMatch.label} — tracking/compliance proof only (do NOT post as duplicate voucher)`);
    } else if (customsMatch) {
      inv.gstComplianceFlags.unshift(`${customsMatch.label} detected — reconcile against linked BOE / Shipping Bill`);
    } else if (inv.docCategory === "LEDGER_STATEMENT") {
      inv.gstComplianceFlags.unshift("Party Ledger Statement detected — do NOT post as single invoice voucher");
    } else if (inv.docCategory === "EWAY_BILL_ONLY") {
      inv.gstComplianceFlags.unshift("Standalone E-Way Bill — upload paired Tax Invoice PDF for item breakup");
    } else if (inv.docCategory === "TRACKING_SHEET") {
      inv.gstComplianceFlags.unshift("Container Tracking Sheet detected — use BOE/Import Wizard for item-wise entry");
    }
    invoices[i] = inv;
  }

  const primary = invoices[0] ?? null;
  const primaryItems = primary?.items ?? [];

  const [suggestion, unifiedMl, itemAnomalies] = await Promise.all([
    orchestrateComplianceIntelligence({
      itemOrNarration: `${filesToProcess[0].name} ${primaryRawText.slice(0, 400)}`,
      voucherType: primary?.voucherType === "SALES" ? "SALES" : "PURCHASE",
      amount: primary?.grandTotal ?? 0,
      hasPan: Boolean(primary?.partyPan || primary?.partyGstin),
      isGstEntity: true,
    }),
    runUnifiedOrchestrateInsight({
      itemOrNarration: `${filesToProcess[0].name} ${primaryRawText.slice(0, 400)}`,
      amount: primary?.grandTotal ?? 0,
      paymentMode: "BANK",
      isInterState: Boolean(primary?.igstAmount && primary.igstAmount > 0),
    }),
    runUnifiedItemAnomalyScan(
      primaryItems.map((it, idx) => ({
        sno: idx + 1,
        itemName: it.description,
        txnAmountInr: it.qty * it.rate,
        boeAssessableValueInr: it.qty * it.rate,
        gstTaxableValueInr: it.taxableAmount ?? it.qty * it.rate,
        gstRate: it.gstRate,
      }))
    ),
  ]);

  const universalDoc = classifyUniversalDocument({
    fileName: filesToProcess[0].name,
    extractedText: primaryRawText.slice(0, 12000),
    isImage: primaryIsImage,
    usedOcr: primaryUsedOcr,
  });

  // Non-blocking ML telemetry persisted to PostgreSQL ml_model_registry
  try {
    const metaJson = JSON.stringify({
      supportedSoftwares: UNIVERSAL_FORMAT_TRAINING_MATRIX.map((r) => r.software),
      lastSoftwareDetected: universalDoc.detectedSoftware,
      lastDocKind: universalDoc.docKind,
      lastFileName: filesToProcess[0].name,
      lastBatchCount: invoices.length,
      confidencePct: universalDoc.confidencePct,
      updatedAt: new Date().toISOString(),
    });
    const { upsertMlRegistryLocked } = await import("@/lib/ml-registry-upsert");
    const avgConfidence =
      invoices.length > 0
        ? Math.min(
            0.965,
            Math.max(
              0.4,
              invoices.reduce((s, iv) => s + Number(iv.confidencePct || 0), 0) / (invoices.length * 100)
            )
          )
        : 0.7;
    await upsertMlRegistryLocked({
      modelKey: "universal_document_ml",
      parametersJson: metaJson,
      accuracyScore: avgConfidence.toFixed(4),
      samplesTrained: invoices.length,
      incrementSamples: true,
      tuningWindow: "MULTI_ERP_INVOICE_LOAN_LEDGER_HANDWRITTEN",
    });
  } catch {
    // non-blocking telemetry
  }

  const billClassification = detectServiceBillFromContent({
    text: primaryRawText,
    fileName: filesToProcess[0].name,
    items: primaryItems,
  });

  // Step 6: Run audit strictly AFTER GSTIN, Party & Item resolution
  const entryAudit = auditParsedBillDocument({
    partyName: primary?.partyName || "",
    partyGstin: primary?.partyGstin || "",
    supplierInvoiceNo: primary?.invoiceNo || "",
    invoiceDate: primary?.invoiceDate || new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
    taxableAmount: primary?.taxableAmount ?? 0,
    gstAmount: primary?.gstAmount ?? 0,
    grandTotal: primary?.grandTotal ?? 0,
    billKind: billClassification.billKind,
    items: primaryItems,
  });

  // Persist EVERY uploaded PDF / image / Excel document's full NON-ACCOUNTING unstructured data
  // into PostgreSQL `jsonb` (`payload_jsonb`, `extra_unstructured_jsonb`) + `pgvector` embeddings
  // so nothing inside the uploaded PDF is ever dropped and ML models can train/improve later.
  let archiveId: string | null = null;
  let archiveVectorInfo: { model: string; dims: number; storedWithPgVector: boolean } | null = null;
  const archiveIdsByInvoiceId: Record<string, string> = {};
  if (canPersistArchive && tenantId && invoices.length > 0) {
    const docKindFor = (vt: DetectedVoucherType, isExcel: boolean): ImportArchiveDocument["docKind"] => {
      if (isExcel) return "EXCEL_BATCH";
      if (vt === "SALES") return "SALES_INVOICE_UPLOAD";
      if (vt === "CREDIT_NOTE") return "CREDIT_NOTE_UPLOAD";
      if (vt === "DEBIT_NOTE") return "DEBIT_NOTE_UPLOAD";
      if (vt === "JOURNAL") return "JOURNAL_UPLOAD";
      return "PURCHASE_INVOICE_UPLOAD";
    };
    const uploadedAt = new Date().toISOString();
    const maxArchiveCap = Math.min(invoices.length, 30);
    for (let i = 0; i < maxArchiveCap; i++) {
      const inv = invoices[i];
      const srcDoc = rawDocsForArchive.find((d) => d.fileName === inv.sourceFileName) || rawDocsForArchive[0];
      const targetEntityId =
        inv.entityMatch?.matchedEntityId ||
        (entityId && entityId !== "ALL" ? entityId : null);
      const targetEntityName =
        inv.entityMatch?.matchedEntityName ||
        tenantEntities.find((e) => e.id === targetEntityId)?.name ||
        "";
      const targetEntityGstin =
        tenantEntities.find((e) => e.id === targetEntityId)?.gstin || effectiveEntityGstin || "";
      const isExcel = srcDoc?.format === "EXCEL_CSV";
      const segRawText = rawTextByInvoiceId.get(inv.id) || srcDoc?.rawText || inv.rawSnippet || "";
      const docKind = docKindFor(inv.voucherType, Boolean(isExcel));
      const archiveDoc: ImportArchiveDocument = {
        schemaVersion: "2.0-jsonb-vector",
        referenceOnly: true,
        savedAt: uploadedAt,
        source: "PARSE_DOCUMENT_API",
        docKind,
        company: {
          id: targetEntityId,
          name: targetEntityName,
          gstin: targetEntityGstin || null,
          matchReason: inv.entityMatch ? `${inv.entityMatch.role}:${inv.entityMatch.reason}` : null,
        },
        voucher: {
          voucherType: inv.voucherType,
          voucherNumber: inv.invoiceNo || "",
          postingDate: inv.invoiceDate,
          dueDate: inv.dueDate || undefined,
          supplierInvoiceNo: inv.voucherType === "PURCHASE" ? inv.invoiceNo : "",
          currencyCode: "INR",
          exchangeRate: 1,
          narration: inv.rawSnippet,
        },
        invoice: {
          invoiceNo: inv.invoiceNo,
          invoiceDate: inv.invoiceDate,
          supplierName: inv.sellerName || (inv.voucherType === "PURCHASE" ? inv.partyName : targetEntityName),
          consigneeName: inv.buyerName || (inv.voucherType === "SALES" ? inv.partyName : targetEntityName),
          consigneeGstin: inv.buyerGstin || (inv.voucherType === "SALES" ? inv.partyGstin : targetEntityGstin),
          currencyCode: "INR",
          exchangeRate: 1,
          totalForex: inv.grandTotal,
          totalBasicInr: inv.taxableAmount,
        },
        items: inv.items.map((it, idx) => ({
          sno: idx + 1,
          itemName: it.description,
          hsnCode: it.hsnCode || "",
          qty: it.qty,
          unit: it.unit || "PCS",
          altQty: it.altQty || 0,
          altUnit: it.altUnit || "",
          rateForex: it.rate,
          amountForex: it.taxableAmount ?? it.qty * it.rate,
          txnAmountInr: it.taxableAmount ?? it.qty * it.rate,
          gstTaxableValueInr: it.taxableAmount ?? it.qty * it.rate,
          gstRate: it.gstRate,
          igstOrGstAmountInr: it.taxAmount ?? 0,
        })),
        filesSummary: srcDoc
          ? [{ fileName: srcDoc.fileName, role: docKind, sizeBytes: srcDoc.fileSize, summary: inv.pageRange }]
          : [{ fileName: inv.sourceFileName, role: docKind }],
      };
      const extraUnstructured: Record<string, unknown> = {
        storageStandard: "postgresql-jsonb+pgvector",
        uploadedAt,
        uploadedBy: user.email ?? user.id,
        sourceFileName: inv.sourceFileName,
        mimeType: srcDoc?.mimeType || "",
        fileSize: srcDoc?.fileSize || 0,
        pageRange: inv.pageRange,
        detectedFormat: srcDoc?.format || primaryDetectedFormat,
        parserMode: srcDoc?.parserMode || primaryParserMode,
        usedOcr: Boolean(srcDoc?.usedOcr || inv.isHandwrittenOrScanned),
        rawPageText: segRawText.slice(0, 120000),
        pages: i === 0 && srcDoc ? srcDoc.pages : undefined,
        headerLines: inv.headerLines ?? [],
        sellerName: inv.sellerName ?? "",
        sellerGstin: inv.sellerGstin ?? "",
        buyerName: inv.buyerName ?? "",
        buyerGstin: inv.buyerGstin ?? "",
        entityMatch: inv.entityMatch ?? null,
        partyGstinVerification: inv.partyGstin ? verifiedGstinMap.get(inv.partyGstin.trim().toUpperCase()) ?? null : null,
        partyVerification: inv.partyVerification ?? null,
        itemVerificationPlan: inv.itemVerificationPlan ?? [],
        stagedAttachment: stagedAttachmentByFileName.get(inv.sourceFileName) ?? null,
        parsedInvoiceSnapshot: inv,
        universalClassification: i === 0 ? universalDoc : undefined,
        serviceDetection: i === 0 ? billClassification : undefined,
        entryAudit: i === 0 ? entryAudit : undefined,
        mlOrchestration: i === 0 ? suggestion : undefined,
        unifiedMl: i === 0 ? { insight: unifiedMl, itemAnomalies } : undefined,
        notes,
        gstComplianceFlags: inv.gstComplianceFlags,
      };
      try {
        const stored = await saveUnstructuredArchive({
          tenantId,
          entityId: targetEntityId,
          docKind,
          docNumber: inv.invoiceNo || inv.sourceFileName,
          docDate: inv.invoiceDate || uploadedAt.slice(0, 10),
          invoiceNo: inv.invoiceNo || "",
          invoiceDate: inv.invoiceDate || "",
          partyName: inv.partyName || "",
          currencyCode: "INR",
          totalForex: inv.grandTotal,
          totalBasicInr: inv.taxableAmount,
          totalGstTaxableInr: inv.taxableAmount,
          totalIgstInr: inv.igstAmount,
          fileNames: [inv.sourceFileName],
          archiveDoc,
          extraUnstructured,
          extraSearchText: `${inv.headerLines?.join(" ") || ""} ${segRawText.slice(0, 4500)}`,
          createdBy: user.email ?? user.id,
        });
        if (stored.archiveId) {
          inv.archiveId = stored.archiveId;
          archiveIdsByInvoiceId[inv.id] = stored.archiveId;
          if (i === 0) {
            archiveId = stored.archiveId;
            archiveVectorInfo = {
              model: stored.vector.model,
              dims: stored.vector.dims,
              storedWithPgVector: stored.storedWithPgVector,
            };
          }
        }
      } catch {
        // Non-blocking: parsing still returns clean staging queue even if DB archive fails
      }
    }
  }

  return NextResponse.json({
    ok: true,
    suggestOnly: true,
    stagingStatus: "DRAFT",
    requiresHumanConfirmYellow: true,
    batchMode: invoices.length > 1 || filesToProcess.length > 1,
    totalFilesProcessed: filesToProcess.length,
    totalInvoicesDetected: invoices.length,
    splitSummary,
    archiveId,
    archiveIdsByInvoiceId,
    archiveVectorInfo,
    entityOwnershipSummary: primary?.entityMatch ?? null,
    partyGstinVerification: primary?.partyGstin
      ? verifiedGstinMap.get(primary.partyGstin.trim().toUpperCase()) ?? null
      : null,
    verifiedGstins: Object.fromEntries(verifiedGstinMap.entries()),
    learnerAppliedCount,
    invoices,
    notes,
    parserMode: primaryParserMode,
    detectedFormat: primaryDetectedFormat,
    universalClassification: universalDoc,
    visionNote: universalDoc.handwrittenWarning || notes[0] || null,
    fileName: filesToProcess[0].name,
    billKind: billClassification.billKind,
    serviceDetection: billClassification,
    entryAudit,
    recommendedVoucherType: primary?.voucherType || billClassification.recommendedVoucherType,
    recommendedSubType: billClassification.recommendedSubType,
    // Backwards-compatible primary invoice fields for single-file callers
    extracted: primary
      ? {
          voucherType: primary.voucherType,
          partyName: primary.partyName,
          partyGstin: primary.partyGstin,
          partyPan: primary.partyPan,
          sellerName: primary.sellerName || "",
          sellerGstin: primary.sellerGstin || "",
          buyerName: primary.buyerName || "",
          buyerGstin: primary.buyerGstin || "",
          entityMatch: primary.entityMatch ?? null,
          supplierInvoiceNo: primary.invoiceNo,
          suggestedAmount: primary.grandTotal,
          taxableAmount: primary.taxableAmount,
          gstAmount: primary.gstAmount,
          cgstAmount: primary.cgstAmount,
          sgstAmount: primary.sgstAmount,
          igstAmount: primary.igstAmount,
          detectedDate: primary.invoiceDate,
          placeOfSupply: primary.placeOfSupply,
          vehicleNo: primary.vehicleNo,
          ewayBillNo: primary.ewayBillNo,
          ewayDate: primary.ewayDate,
          ewayValidUntil: primary.ewayValidUntil,
          transporterId: primary.transporterId,
          transporterName: primary.transporterName,
          transMode: primary.transMode,
          distanceKm: primary.distanceKm,
          irnNo: primary.irnNo,
          irnAckNo: primary.irnAckNo,
          irnAckDate: primary.irnAckDate,
          items: primary.items,
          billKind: billClassification.billKind,
          suggestedTds: billClassification.suggestedTds,
          narrationPreview: `Mapped ${primary.voucherType} ${primary.invoiceNo ? `#${primary.invoiceNo}` : ""} from ${primary.sourceFileName} (${primary.pageRange}, ${primary.items.length} item${primary.items.length === 1 ? "" : "s"})`,
        }
      : {
          partyName: "",
          partyGstin: "",
          partyPan: "",
          supplierInvoiceNo: "",
          suggestedAmount: 0,
          taxableAmount: 0,
          gstAmount: 0,
          detectedDate: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
          items: [],
          billKind: billClassification.billKind,
          narrationPreview: `Uploaded ${filesToProcess[0].name}`,
        },
    mlOrchestration: suggestion,
    unifiedMl: { insight: unifiedMl, itemAnomalies },
  });
}
