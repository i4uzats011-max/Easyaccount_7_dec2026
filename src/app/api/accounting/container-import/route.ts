import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, entities, inventoryItems } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { parseEntityFeatures } from "@/lib/features";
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
  type ContainerDocRole,
  type ParsedBoePdfData,
  type ParsedInvoicePdfData,
  type ParsedPackingListPdfData,
} from "@/lib/container-bundle-parser";
import {
  matchContainerItemsToCatalog,
  type MasterCatalogCandidate,
  type SemanticItemMappingResult,
} from "@/lib/item-semantic-mapper";
import { buildNicBoeEwayBillJson, validateNicBoeEwayJson } from "@/lib/eway-boe-json";

const execFileAsync = promisify(execFile);

function extractPdfStreamsFallback(buf: Buffer): string {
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

async function extractPdfTextAndOcr(buf: Buffer, fileName: string): Promise<{ text: string; usedOcr: boolean }> {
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

/**
 * Multi-Document Import Purchase Container Importer & Semantic Item Mapper.
 * Accepts BOE PDF + Commercial Invoice PDF + Packing List PDF + optional Excel/E-Way JSON,
 * builds an exact Tally-XML-verified Import Purchase draft, and semantically maps line items
 * (e.g. "AUTO PARTS-1234" -> "AUTO PARTS") against the tenant's live PostgreSQL item master.
 */
export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const form = await request.formData().catch(() => null);
  const uploaded = form ? form.getAll("files").filter((f): f is File => f instanceof File) : [];
  if (uploaded.length === 0) {
    return NextResponse.json(
      { error: "Select BOE PDF, Commercial Invoice PDF, Packing List PDF (or container folder files)." },
      { status: 400 }
    );
  }

  const tenantId = typeof form?.get("tenantId") === "string" ? String(form.get("tenantId")).trim() : "";
  const entityId = typeof form?.get("entityId") === "string" ? String(form.get("entityId")).trim() : "";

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

  // Load tenant entity item catalog & saved aliases for zero-mistake Semantic Item Mapping
  let catalog: MasterCatalogCandidate[] = [];
  let savedAliases: ReturnType<typeof parseEntityFeatures>["supplierItemAliases"] = [];
  let entityMeta: {
    name?: string | null;
    gstin?: string | null;
    address?: string | null;
    pincode?: string | null;
  } | null = null;

  if (tenantId && entityId) {
    try {
      const access = await ensureTenantAccess(tenantId, user.id, user.email);
      if (access) {
        const [ent] = await db
          .select({
            feature_flags: entities.feature_flags,
            name: entities.name,
            gstin: entities.gstin,
            address: entities.address,
            pincode: entities.pincode,
          })
          .from(entities)
          .where(and(eq(entities.id, entityId), eq(entities.tenant_id, tenantId)))
          .limit(1);
        savedAliases = parseEntityFeatures(ent?.feature_flags).supplierItemAliases || [];
        entityMeta = ent || null;

        const rows = await db
          .select({
            id: inventoryItems.id,
            name: inventoryItems.name,
            sku: inventoryItems.sku,
            hsn_code: inventoryItems.hsn_code,
            unit: inventoryItems.unit,
            gst_rate: inventoryItems.gst_rate,
          })
          .from(inventoryItems)
          .where(and(eq(inventoryItems.tenant_id, tenantId), eq(inventoryItems.entity_id, entityId)))
          .limit(7000);
        catalog = rows;
      }
    } catch {
      // Proceed gracefully with raw extracted names if DB catalog fetch unavailable
    }
  }

  const itemMappings: SemanticItemMappingResult[] =
    draft.lines.length > 0 && catalog.length > 0
      ? await matchContainerItemsToCatalog({
          items: draft.lines.map((l) => ({ itemName: l.itemName, hsnCode: l.hsnCode, unit: l.unit })),
          catalog,
          savedAliases,
          supplierName: draft.partyName,
          enableOllamaAssist: true,
        })
      : draft.lines.map((l) => ({
          rawItemName: l.itemName,
          strippedBaseName: l.itemName,
          hsnCode: l.hsnCode,
          unit: l.unit,
          matchedMasterItemId: null,
          matchedMasterItemName: l.itemName,
          matchedMasterUnit: l.unit,
          matchedMasterHsn: l.hsnCode,
          confidence: 0,
          method: "NEW_ITEM" as const,
          reviewStatus: "CREATE_NEW" as const,
          reason: "Ready to create or map in Studio",
          alternatives: [],
        }));

  const missingSignals: string[] = [];
  if (!boe && !spreadsheetDraft) missingSignals.push("No BOE PDF detected — HSN & Customs Duty estimated where missing.");
  if (!invoice && !spreadsheetDraft && !boe) missingSignals.push("No Commercial Invoice PDF detected — verify supplier & item USD rates.");

  // Exact Tally XML Double-Entry Blueprint Preview (matching Transactions.xml e.g. 5481375 / USI2140839)
  const dutyPayableCredit = Number(
    ((draft.bcdInr || 0) + (draft.swsInr || 0) + (draft.caidcOrOtherDutyInr || 0) + draft.totalIgstInr + (draft.fineInr || 0)).toFixed(2)
  );
  const tallyXmlBlueprint = {
    supplierCreditInr: draft.totalBasicInr,
    importPurchaseDebitInr: draft.totalBasicInr,
    bcdDebitInr: draft.bcdInr || 0,
    swsDebitInr: draft.swsInr || 0,
    otherDutyDebitInr: draft.caidcOrOtherDutyInr || 0,
    fineDebitInr: draft.fineInr || 0,
    igstBreakdownByRate: draft.igstBreakdownByRate || [{ gstRate: 18, igstAmount: draft.totalIgstInr }],
    dutyPayableCreditInr: dutyPayableCredit,
  };

  const ewayJsonPayload = buildNicBoeEwayBillJson({
    draft,
    itemNamesAndDescs: draft.lines.map((l, idx) => ({
      productName: itemMappings[idx]?.matchedMasterItemName || l.itemName,
      productDesc: draft.rawBoeDescriptions?.[idx] || l.itemName,
    })),
    userGstinOverride: draft.consigneeGstin || entityMeta?.gstin || undefined,
    entityNameOverride: draft.consigneeName || entityMeta?.name || undefined,
    entityAddressOverride: draft.consigneeAddress || entityMeta?.address || undefined,
    entityPincodeOverride: draft.toPincode || entityMeta?.pincode || undefined,
    preserveBoeIgstTotal: true,
  });
  const ewayValidation = validateNicBoeEwayJson(ewayJsonPayload);

  return NextResponse.json({
    ok: true,
    draft,
    itemMappings,
    tallyXmlBlueprint,
    ewayJsonPayload,
    ewayValidation,
    invoiceMeta: invoice
      ? {
          exporterName: invoice.exporterName,
          exporterAddress: invoice.exporterAddress,
          countryOfOrigin: invoice.countryOfOrigin,
          consigneeName: invoice.consigneeName,
          consigneeGstin: invoice.consigneeGstin,
          consigneeAddress: invoice.consigneeAddress,
          containerNo: invoice.containerNo,
          blNo: invoice.blNo,
          portOfDischarge: invoice.portOfDischarge,
          finalDestination: invoice.finalDestination,
          cartons: invoice.cartons,
          grossWeightKg: invoice.grossWeightKg,
        }
      : null,
    boeMeta: boe
      ? {
          portCode: boe.portCode,
          boeNo: boe.boeNo,
          boeDate: boe.boeDate,
          supplierName: boe.supplierName,
          challanNo: boe.challanNo,
          bcdInr: boe.bcdInr,
          swsInr: boe.swsInr,
          caidcOrOtherDutyInr: boe.caidcOrOtherDutyInr,
          igstInr: boe.igstInr,
          fineInr: boe.fineInr,
          totalDutyInr: boe.totalDutyInr,
          totalAssessableValueInr: boe.totalAssessableValueInr,
        }
      : null,
    filesSummary,
    missingSignals,
  });
}
