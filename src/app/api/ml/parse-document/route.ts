import { NextResponse } from "next/server";
import { requireSessionUser } from "@/lib/auth/server";
import { orchestrateComplianceIntelligence } from "@/lib/ml-orchestrator";
import {
  extractImageTextWithTesseract,
  extractPdfPagesWithOcr,
} from "@/lib/pdf-ocr-extractor";
import { auditParsedBillDocument } from "@/lib/document-entry-auditor";
import { detectServiceBillFromContent } from "@/lib/service-bill-detector";
import { runUnifiedItemAnomalyScan, runUnifiedOrchestrateInsight } from "@/lib/unified-ml-client";
import { classifyUniversalDocument, UNIVERSAL_FORMAT_TRAINING_MATRIX } from "@/lib/universal-document-ml";
import { eq } from "drizzle-orm";
import { db, entities } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import {
  markDuplicateInvoices,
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
import { applyLearnedExtractionRules, loadDocumentLearnerState } from "@/lib/document-learning-ml";

interface VisionStructuredInvoice {
  voucherType?: string;
  partyName?: string;
  partyGstin?: string;
  sellerGstin?: string;
  supplierInvoiceNo?: string;
  invoiceDate?: string;
  placeOfSupply?: string;
  vehicleNo?: string;
  ewayBillNo?: string;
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

async function tryVisionOcrImage(bytes: Uint8Array, mime: string): Promise<{
  text: string;
  structured: VisionStructuredInvoice | null;
  note: string | null;
}> {
  const baseUrl = process.env.NEON_AI_GATEWAY_BASE_URL;
  const token = process.env.NEON_AI_GATEWAY_TOKEN;
  if (!baseUrl || !token) {
    return { text: "", structured: null, note: null };
  }
  const b64 = Buffer.from(bytes).toString("base64");
  const aiRes = await fetch(`${baseUrl}/v1/chat/completions`, {
    method: "POST",
    signal: AbortSignal.timeout(25000),
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model: "gpt-5-mini",
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: "Extract Indian GST invoice (printed or handwritten) as strict JSON ONLY: {\"voucherType\":\"SALES|PURCHASE|CREDIT_NOTE|DEBIT_NOTE|JOURNAL\",\"partyName\":\"\",\"partyGstin\":\"\",\"sellerGstin\":\"\",\"supplierInvoiceNo\":\"\",\"invoiceDate\":\"YYYY-MM-DD\",\"placeOfSupply\":\"\",\"vehicleNo\":\"\",\"ewayBillNo\":\"\",\"taxableAmount\":0,\"cgstAmount\":0,\"sgstAmount\":0,\"igstAmount\":0,\"gstAmount\":0,\"freightAmount\":0,\"roundOff\":0,\"grandTotal\":0,\"items\":[{\"description\":\"\",\"hsnCode\":\"\",\"qty\":1,\"unit\":\"PCS\",\"rate\":0,\"gstRate\":18}]}",
            },
            { type: "image_url", image_url: { url: `data:${mime};base64,${b64}` } },
          ],
        },
      ],
    }),
  }).catch(() => null);

  if (!aiRes?.ok) {
    return { text: "", structured: null, note: "Vision AI Gateway unavailable — fell back to local OCR." };
  }
  const aiJson = (await aiRes.json().catch(() => ({}))) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const content = aiJson.choices?.[0]?.message?.content ?? "";
  const match = content.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      return { text: content, structured: JSON.parse(match[0]) as VisionStructuredInvoice, note: "Vision AI parsed scanned/handwritten bill — verify all digits in Yellow Staging." };
    } catch {
      return { text: content, structured: null, note: null };
    }
  }
  return { text: content, structured: null, note: null };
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
  const filesToProcess = allFiles.slice(0, 20);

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
        pageRange: "image",
        text: imgText,
        usedOcr: true,
        isImage: true,
        entityGstin: effectiveEntityGstin,
        voucherTypeHint,
        visionStructured: vision.structured,
      });
      const resolvedImgInv =
        tenantEntities.length > 0
          ? resolveInvoiceCompanyAndType({ invoice: rawImgInv, entities: tenantEntities, selectedEntityId: entityId || null })
          : rawImgInv;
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
      segments.forEach((seg, si) => {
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
        const resolvedSegInv =
          tenantEntities.length > 0
            ? resolveInvoiceCompanyAndType({ invoice: rawSegInv, entities: tenantEntities, selectedEntityId: entityId || null })
            : rawSegInv;
        rawTextByInvoiceId.set(segId, String(seg.text || "").slice(0, 120000));
        batchInvoices.push(resolvedSegInv);
      });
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

  const invoices = markDuplicateInvoices(batchInvoices, existingBillNos);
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

  // Apply online self-learning layout-anchor rules across all 8 document types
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

  // Auto-verify extracted Party GSTIN (DB party_profiles -> entities -> gstin_directory_cache -> paid API only on miss + save forever!)
  const verifiedGstinMap = new Map<string, VerifiedGstinResult>();
  const uniquePartyGstins = Array.from(
    new Set(
      invoices
        .map((inv) => (inv.partyGstin || "").trim().toUpperCase())
        .filter((g) => g.length === 15)
    )
  ).slice(0, 10);
  if (uniquePartyGstins.length > 0) {
    await Promise.all(
      uniquePartyGstins.map(async (g) => {
        const res = await verifyGstinCacheFirst({
          gstin: g,
          tenantId: canPersistArchive && tenantId ? tenantId : undefined,
          allowPaidApi: canPersistArchive,
        });
        verifiedGstinMap.set(g, res);
      })
    );
    for (const inv of invoices) {
      const g = (inv.partyGstin || "").trim().toUpperCase();
      const v = g ? verifiedGstinMap.get(g) : undefined;
      if (v && v.ok) {
        if ((!inv.partyName || inv.partyName.length < 3) && (v.tradeName || v.legalName)) {
          inv.partyName = v.tradeName || v.legalName;
        }
        if (!inv.placeOfSupply && v.stateName) {
          inv.placeOfSupply = v.stateName;
        }
      }
    }
  }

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
