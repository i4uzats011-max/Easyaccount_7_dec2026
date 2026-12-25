import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, entities, inventoryItems } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { parseEntityFeatures } from "@/lib/features";
import { parseContainerFilesToBundle } from "@/lib/pdf-ocr-extractor";
import {
  matchContainerItemsToCatalog,
  type MasterCatalogCandidate,
  type SemanticItemMappingResult,
} from "@/lib/item-semantic-mapper";
import { buildNicBoeEwayBillJson, validateNicBoeEwayJson } from "@/lib/eway-boe-json";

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

  const { draft, invoice, boe, filesSummary, missingSignals } = await parseContainerFilesToBundle(uploaded);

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
