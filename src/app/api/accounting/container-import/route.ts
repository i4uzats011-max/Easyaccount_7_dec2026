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
import { stripSpecialCharsClean } from "@/lib/unit-conversion";

function xmlEsc(v: unknown): string {
  return String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function buildQuickTallyImportXml(params: {
  companyName: string;
  partyName: string;
  partyGstin: string;
  boeNo: string;
  boeDate: string;
  portCode: string;
  lines: Array<{
    tallyItemName: string;
    isNewItem: boolean;
    hsnCode: string;
    unit: string;
    qty: number;
    gstRate: number;
    taxableAmount: number;
    assessableValue: number;
  }>;
  totalBasicInr: number;
  bcdInr: number;
  swsInr: number;
  totalIgstInr: number;
}): string {
  const tallyDate = /^\d{4}-\d{2}-\d{2}/.test(params.boeDate)
    ? params.boeDate.slice(0, 10).replace(/-/g, "")
    : new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const createdNames = new Set<string>();
  const out: string[] = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<ENVELOPE>`,
    ` <HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER>`,
    ` <BODY><IMPORTDATA>`,
    `  <REQUESTDESC><REPORTNAME>All Masters</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>${xmlEsc(params.companyName)}</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC>`,
    `  <REQUESTDATA>`,
  ];
  for (const l of params.lines) {
    if (!l.isNewItem || !l.tallyItemName.trim()) continue;
    const key = l.tallyItemName.trim().toLowerCase();
    if (createdNames.has(key)) continue;
    createdNames.add(key);
    out.push(
      `   <TALLYMESSAGE xmlns:UDF="TallyUDF"><STOCKITEM NAME="${xmlEsc(l.tallyItemName)}" ACTION="Create"><NAME>${xmlEsc(l.tallyItemName)}</NAME><PARENT>Primary</PARENT><BASEUNITS>${xmlEsc(l.unit || "PCS")}</BASEUNITS><HSNDETAILS.LIST><APPLICABLEFROM>20200401</APPLICABLEFROM><HSNCODE>${xmlEsc(l.hsnCode || "8471")}</HSNCODE></HSNDETAILS.LIST><GSTDETAILS.LIST><APPLICABLEFROM>20200401</APPLICABLEFROM><STATEWISEDETAILS.LIST><STATENAME>&#4; Any</STATENAME><RATEDETAILS.LIST><GSTRATEDUTYHEAD>IGST</GSTRATEDUTYHEAD><GSTRATE>${Number(l.gstRate || 18).toFixed(2)}</GSTRATE></RATEDETAILS.LIST></STATEWISEDETAILS.LIST></GSTDETAILS.LIST></STOCKITEM></TALLYMESSAGE>`
    );
  }
  const safeParty = params.partyName || "Import Supplier";
  out.push(
    `   <TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="${xmlEsc(safeParty)}" ACTION="Create"><NAME>${xmlEsc(safeParty)}</NAME><PARENT>Sundry Creditors</PARENT>${params.partyGstin ? `<PARTYGSTIN>${xmlEsc(params.partyGstin)}</PARTYGSTIN>` : ""}</LEDGER></TALLYMESSAGE>`
  );
  const dutyTotal = Number((params.bcdInr + params.swsInr + params.totalIgstInr).toFixed(2));
  out.push(
    `   <TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="Purchase" ACTION="Create" OBJVIEW="Invoice Voucher View">`,
    `    <DATE>${tallyDate}</DATE><EFFECTIVEDATE>${tallyDate}</EFFECTIVEDATE><VOUCHERTYPENAME>Purchase</VOUCHERTYPENAME>`,
    `    <PARTYLEDGERNAME>${xmlEsc(safeParty)}</PARTYLEDGERNAME>`,
    params.boeNo ? `    <BILLOFENTRYNO>${xmlEsc(params.boeNo)}</BILLOFENTRYNO>` : "",
    params.boeDate ? `    <BILLOFENTRYDATE>${tallyDate}</BILLOFENTRYDATE>` : "",
    params.portCode ? `    <PORTCODE>${xmlEsc(params.portCode)}</PORTCODE>` : "",
    `    <ALLLEDGERENTRIES.LIST><LEDGERNAME>${xmlEsc(safeParty)}</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><ISPARTYLEDGER>Yes</ISPARTYLEDGER><AMOUNT>${Number(params.totalBasicInr).toFixed(2)}</AMOUNT></ALLLEDGERENTRIES.LIST>`,
    dutyTotal > 0
      ? `    <ALLLEDGERENTRIES.LIST><LEDGERNAME>Customs Duty Payable</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><ISPARTYLEDGER>No</ISPARTYLEDGER><AMOUNT>${dutyTotal.toFixed(2)}</AMOUNT></ALLLEDGERENTRIES.LIST>`
      : ""
  );
  for (const l of params.lines) {
    const qty = Number(l.qty || 1);
    const val = Number(l.taxableAmount || 0);
    const rate = qty > 0 ? val / qty : val;
    const hasOverride = l.assessableValue > 0 && Math.abs(l.assessableValue - val) > 0.01;
    out.push(
      `    <ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>${xmlEsc(l.tallyItemName)}</STOCKITEMNAME><GSTHSNNAME>${xmlEsc(l.hsnCode || "8471")}</GSTHSNNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>${hasOverride ? `<ISGSTASSESSABLEVALUEOVERRIDDEN>Yes</ISGSTASSESSABLEVALUEOVERRIDDEN>` : ""}<RATE>${rate.toFixed(4)}/${xmlEsc(l.unit || "PCS")}</RATE><AMOUNT>-${val.toFixed(2)}</AMOUNT>${hasOverride ? `<GSTOVRDNASSESSABLEVALUE>-${l.assessableValue.toFixed(2)}</GSTOVRDNASSESSABLEVALUE>` : ""}<ACTUALQTY>${qty.toFixed(4)} ${xmlEsc(l.unit || "PCS")}</ACTUALQTY><BILLEDQTY>${qty.toFixed(4)} ${xmlEsc(l.unit || "PCS")}</BILLEDQTY><BATCHALLOCATIONS.LIST><GODOWNNAME>Main Location</GODOWNNAME><BATCHNAME>Primary Batch</BATCHNAME><AMOUNT>-${val.toFixed(2)}</AMOUNT><ACTUALQTY>${qty.toFixed(4)} ${xmlEsc(l.unit || "PCS")}</ACTUALQTY><BILLEDQTY>${qty.toFixed(4)} ${xmlEsc(l.unit || "PCS")}</BILLEDQTY></BATCHALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>`
    );
  }
  out.push(`   </VOUCHER></TALLYMESSAGE>`, `  </REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>`);
  return out.filter(Boolean).join("\n");
}

/**
 * Multi-Document Import Purchase Container Importer & Semantic Item Mapper.
 * Accepts 1 BOE/Invoice/Packing List bundle OR batch of up to 50+ bills (`mode=batch`),
 * emits BOE item names strictly for NIC E-Way JSON (Rule #23),
 * and emits verbatim `tally_original_name` (or clean Pass-1 <STOCKITEM ACTION="Create">) for Tally XML (Rule #22).
 */
export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const form = await request.formData().catch(() => null);
  const uploaded = form ? form.getAll("files").filter((f): f is File => f instanceof File) : [];
  if (uploaded.length === 0) {
    return NextResponse.json(
      { error: "Select BOE PDF, Commercial Invoice PDF, Packing List PDF (or up to 50+ invoice bills)." },
      { status: 400 }
    );
  }

  const tenantId = typeof form?.get("tenantId") === "string" ? String(form.get("tenantId")).trim() : "";
  const entityId = typeof form?.get("entityId") === "string" ? String(form.get("entityId")).trim() : "";
  const batchMode = String(form?.get("mode") ?? "") === "batch";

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
            tally_original_name: inventoryItems.tally_original_name,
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

  // Batch Multi-Bill Mode (Rule #24): process 1 to 50+ bills independently with shared company item master matching
  if (batchMode) {
    const capFiles = uploaded.slice(0, 60);
    const batchBills = [];
    for (const singleFile of capFiles) {
      const parsed = await parseContainerFilesToBundle([singleFile]);
      const mappings: SemanticItemMappingResult[] =
        parsed.draft.lines.length > 0 && catalog.length > 0
          ? await matchContainerItemsToCatalog({
              items: parsed.draft.lines.map((l) => ({ itemName: l.itemName, hsnCode: l.hsnCode, unit: l.unit })),
              catalog,
              savedAliases,
              supplierName: parsed.draft.partyName,
              enableOllamaAssist: false,
            })
          : parsed.draft.lines.map((l) => ({
              rawItemName: l.itemName,
              strippedBaseName: stripSpecialCharsClean(l.itemName) || l.itemName,
              hsnCode: l.hsnCode,
              unit: l.unit,
              matchedMasterItemId: null,
              matchedMasterItemName: stripSpecialCharsClean(l.itemName) || l.itemName,
              matchedTallyOriginalName: l.itemName,
              matchedMasterUnit: l.unit,
              matchedMasterHsn: l.hsnCode,
              confidence: 0,
              method: "NEW_ITEM" as const,
              reviewStatus: "CREATE_NEW" as const,
              reason: "Ready to create new item in company master",
              alternatives: [],
            }));
      batchBills.push({
        fileName: singleFile.name,
        partyName: parsed.draft.partyName,
        invoiceNo: parsed.draft.invoiceNo || parsed.draft.boeOrShippingBillNo || "",
        invoiceDate: parsed.draft.postingDate || parsed.draft.boeOrShippingBillDate || "",
        totalBasicInr: parsed.draft.totalBasicInr,
        totalIgstInr: parsed.draft.totalIgstInr,
        linesCount: parsed.draft.lines.length,
        matchedCount: mappings.filter((m) => Boolean(m.matchedMasterItemId)).length,
        newItemsCount: mappings.filter((m) => !m.matchedMasterItemId).length,
        draft: parsed.draft,
        itemMappings: mappings,
      });
    }
    return NextResponse.json({
      ok: true,
      mode: "batch",
      totalBills: batchBills.length,
      truncatedFrom: uploaded.length > 60 ? uploaded.length : 0,
      batchBills,
    });
  }

  const { draft, invoice, boe, filesSummary, missingSignals } = await parseContainerFilesToBundle(uploaded);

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
          strippedBaseName: stripSpecialCharsClean(l.itemName) || l.itemName,
          hsnCode: l.hsnCode,
          unit: l.unit,
          matchedMasterItemId: null,
          matchedMasterItemName: stripSpecialCharsClean(l.itemName) || l.itemName,
          matchedTallyOriginalName: l.itemName,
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

  // Rule #23: E-Way Bill JSON STRICTLY uses BOE item description (never master-renamed Tally name)
  const ewayJsonPayload = buildNicBoeEwayBillJson({
    draft,
    itemNamesAndDescs: draft.lines.map((l, idx) => ({
      productName: draft.rawBoeDescriptions?.[idx] || l.itemName,
      productDesc: draft.rawBoeDescriptions?.[idx] || l.itemName,
    })),
    userGstinOverride: draft.consigneeGstin || entityMeta?.gstin || undefined,
    entityNameOverride: draft.consigneeName || entityMeta?.name || undefined,
    entityAddressOverride: draft.consigneeAddress || entityMeta?.address || undefined,
    entityPincodeOverride: draft.toPincode || entityMeta?.pincode || undefined,
    preserveBoeIgstTotal: true,
  });
  const ewayValidation = validateNicBoeEwayJson(ewayJsonPayload);

  // Rule #22 + #23: Tally XML uses verbatim `tally_original_name` when matched, else clean Pass-1 <STOCKITEM ACTION="Create">
  const tallyXmlPreview = buildQuickTallyImportXml({
    companyName: entityMeta?.name || draft.consigneeName || "EasyAccount Company",
    partyName: draft.partyName || "Import Supplier",
    partyGstin: "",
    boeNo: draft.boeOrShippingBillNo || "",
    boeDate: draft.boeOrShippingBillDate || "",
    portCode: draft.portCode || "",
    lines: draft.lines.map((l, idx) => {
      const m = itemMappings[idx];
      const matched = Boolean(m?.matchedMasterItemId);
      const tallyName = matched
        ? m?.matchedTallyOriginalName || m?.matchedMasterItemName || l.itemName
        : stripSpecialCharsClean(l.itemName) || l.itemName;
      return {
        tallyItemName: tallyName,
        isNewItem: !matched,
        hsnCode: l.hsnCode,
        unit: l.unit,
        qty: l.qty,
        gstRate: l.gstRate || 18,
        taxableAmount: l.basicAmountInr || l.assessableValueInr || 0,
        assessableValue: l.assessableValueInr || 0,
      };
    }),
    totalBasicInr: draft.totalBasicInr,
    bcdInr: draft.bcdInr || 0,
    swsInr: draft.swsInr || 0,
    totalIgstInr: draft.totalIgstInr,
  });

  return NextResponse.json({
    ok: true,
    draft,
    itemMappings,
    tallyXmlBlueprint,
    tallyXmlPreview,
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
