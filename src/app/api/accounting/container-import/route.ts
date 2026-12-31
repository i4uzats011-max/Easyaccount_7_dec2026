import { NextResponse } from "next/server";
import { and, eq, ne } from "drizzle-orm";
import { db, entities, inventoryItems, vouchers } from "@/db";
import { evaluateDuplicatePurchaseRisk } from "@/lib/duplicate-purchase-guard";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import type { ImportArchiveDocument } from "@/lib/import-archive";
import { saveUnstructuredArchive } from "@/lib/unstructured-store";
import { runUnifiedItemAnomalyScan } from "@/lib/unified-ml-client";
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
import { matchEntityByDocument } from "@/lib/entity-matcher";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function xmlEsc(v: unknown): string {
  return String(v ?? "")
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "")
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
  caidcInr?: number;
  fineInr?: number;
  totalIgstInr: number;
}): string {
  const tallyDate = /^\d{4}-\d{2}-\d{2}/.test(params.boeDate)
    ? params.boeDate.slice(0, 10).replace(/-/g, "")
    : new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10).replace(/-/g, "");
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
      `   <TALLYMESSAGE xmlns:UDF="TallyUDF"><STOCKITEM NAME="${xmlEsc(l.tallyItemName)}" ACTION="Create"><NAME>${xmlEsc(l.tallyItemName)}</NAME><PARENT>Primary</PARENT><BASEUNITS>${xmlEsc(l.unit || "PCS")}</BASEUNITS>${l.hsnCode ? `<HSNDETAILS.LIST><APPLICABLEFROM>20200401</APPLICABLEFROM><HSNCODE>${xmlEsc(l.hsnCode)}</HSNCODE></HSNDETAILS.LIST>` : ""}<GSTDETAILS.LIST><APPLICABLEFROM>20200401</APPLICABLEFROM><STATEWISEDETAILS.LIST><STATENAME>&#4; Any</STATENAME><RATEDETAILS.LIST><GSTRATEDUTYHEAD>IGST</GSTRATEDUTYHEAD><GSTRATE>${(typeof l.gstRate === "number" && Number.isFinite(l.gstRate) ? l.gstRate : 0).toFixed(2)}</GSTRATE></RATEDETAILS.LIST></STATEWISEDETAILS.LIST></GSTDETAILS.LIST></STOCKITEM></TALLYMESSAGE>`
    );
  }
  const safeParty = params.partyName || "Import Supplier";
  out.push(
    `   <TALLYMESSAGE xmlns:UDF="TallyUDF"><LEDGER NAME="${xmlEsc(safeParty)}" ACTION="Create"><NAME>${xmlEsc(safeParty)}</NAME><PARENT>Sundry Creditors</PARENT>${params.partyGstin ? `<PARTYGSTIN>${xmlEsc(params.partyGstin)}</PARTYGSTIN>` : ""}</LEDGER></TALLYMESSAGE>`
  );
  const bcdInr = Number((params.bcdInr || 0).toFixed(2));
  const swsInr = Number((params.swsInr || 0).toFixed(2));
  const caidcInr = Number((params.caidcInr || 0).toFixed(2));
  const fineInr = Number((params.fineInr || 0).toFixed(2));
  const totalIgstInr = Number((params.totalIgstInr || 0).toFixed(2));
  const totalBasicInr = Number((params.totalBasicInr || 0).toFixed(2));
  const dutyTotal = Number((bcdInr + swsInr + caidcInr + fineInr + totalIgstInr).toFixed(2));
  const linesBasicSum = Number(
    params.lines.reduce((s, l) => s + Number(l.taxableAmount || 0), 0).toFixed(2)
  );
  const basicRoundDiff = Number((totalBasicInr - linesBasicSum).toFixed(2));
  out.push(
    `   <TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="Purchase" ACTION="Create" OBJVIEW="Invoice Voucher View">`,
    `    <DATE>${tallyDate}</DATE><EFFECTIVEDATE>${tallyDate}</EFFECTIVEDATE><VOUCHERTYPENAME>Purchase</VOUCHERTYPENAME>`,
    `    <PARTYLEDGERNAME>${xmlEsc(safeParty)}</PARTYLEDGERNAME>`,
    params.boeNo ? `    <BILLOFENTRYNO>${xmlEsc(params.boeNo)}</BILLOFENTRYNO>` : "",
    params.boeDate ? `    <BILLOFENTRYDATE>${tallyDate}</BILLOFENTRYDATE>` : "",
    params.portCode ? `    <PORTCODE>${xmlEsc(params.portCode)}</PORTCODE>` : "",
    `    <ALLLEDGERENTRIES.LIST><LEDGERNAME>${xmlEsc(safeParty)}</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><ISPARTYLEDGER>Yes</ISPARTYLEDGER><AMOUNT>${totalBasicInr.toFixed(2)}</AMOUNT></ALLLEDGERENTRIES.LIST>`,
    dutyTotal > 0
      ? `    <ALLLEDGERENTRIES.LIST><LEDGERNAME>Customs Duty Payable</LEDGERNAME><ISDEEMEDPOSITIVE>No</ISDEEMEDPOSITIVE><ISPARTYLEDGER>No</ISPARTYLEDGER><AMOUNT>${dutyTotal.toFixed(2)}</AMOUNT></ALLLEDGERENTRIES.LIST>`
      : "",
    bcdInr > 0
      ? `    <ALLLEDGERENTRIES.LIST><LEDGERNAME>Basic Customs Duty (BCD)</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><ISPARTYLEDGER>No</ISPARTYLEDGER><AMOUNT>-${bcdInr.toFixed(2)}</AMOUNT></ALLLEDGERENTRIES.LIST>`
      : "",
    swsInr > 0
      ? `    <ALLLEDGERENTRIES.LIST><LEDGERNAME>Social Welfare Surcharge (SWS)</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><ISPARTYLEDGER>No</ISPARTYLEDGER><AMOUNT>-${swsInr.toFixed(2)}</AMOUNT></ALLLEDGERENTRIES.LIST>`
      : "",
    caidcInr > 0
      ? `    <ALLLEDGERENTRIES.LIST><LEDGERNAME>CAIDC / Other Customs Duty</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><ISPARTYLEDGER>No</ISPARTYLEDGER><AMOUNT>-${caidcInr.toFixed(2)}</AMOUNT></ALLLEDGERENTRIES.LIST>`
      : "",
    fineInr > 0
      ? `    <ALLLEDGERENTRIES.LIST><LEDGERNAME>Customs Fine / Penalty</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><ISPARTYLEDGER>No</ISPARTYLEDGER><AMOUNT>-${fineInr.toFixed(2)}</AMOUNT></ALLLEDGERENTRIES.LIST>`
      : "",
    totalIgstInr > 0
      ? `    <ALLLEDGERENTRIES.LIST><LEDGERNAME>Input IGST (Import)</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><ISPARTYLEDGER>No</ISPARTYLEDGER><AMOUNT>-${totalIgstInr.toFixed(2)}</AMOUNT></ALLLEDGERENTRIES.LIST>`
      : "",
    Math.abs(basicRoundDiff) >= 0.01
      ? `    <ALLLEDGERENTRIES.LIST><LEDGERNAME>Round Off</LEDGERNAME><ISDEEMEDPOSITIVE>${basicRoundDiff > 0 ? "Yes" : "No"}</ISDEEMEDPOSITIVE><ISPARTYLEDGER>No</ISPARTYLEDGER><AMOUNT>${basicRoundDiff > 0 ? `-${basicRoundDiff.toFixed(2)}` : Math.abs(basicRoundDiff).toFixed(2)}</AMOUNT></ALLLEDGERENTRIES.LIST>`
      : ""
  );
  for (const l of params.lines) {
    const qty = Number(l.qty || 1);
    const val = Number(l.taxableAmount || 0);
    const rate = qty > 0 ? val / qty : val;
    const hasOverride = l.assessableValue > 0 && Math.abs(l.assessableValue - val) > 0.01;
    out.push(
      `    <ALLINVENTORYENTRIES.LIST><STOCKITEMNAME>${xmlEsc(l.tallyItemName)}</STOCKITEMNAME>${l.hsnCode ? `<GSTHSNNAME>${xmlEsc(l.hsnCode)}</GSTHSNNAME>` : ""}<ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE>${hasOverride ? `<ISGSTASSESSABLEVALUEOVERRIDDEN>Yes</ISGSTASSESSABLEVALUEOVERRIDDEN>` : ""}<RATE>${rate.toFixed(4)}/${xmlEsc(l.unit || "PCS")}</RATE><AMOUNT>-${val.toFixed(2)}</AMOUNT>${hasOverride ? `<GSTOVRDNASSESSABLEVALUE>-${l.assessableValue.toFixed(2)}</GSTOVRDNASSESSABLEVALUE>` : ""}<ACTUALQTY>${qty.toFixed(4)} ${xmlEsc(l.unit || "PCS")}</ACTUALQTY><BILLEDQTY>${qty.toFixed(4)} ${xmlEsc(l.unit || "PCS")}</BILLEDQTY><BATCHALLOCATIONS.LIST><GODOWNNAME>Main Location</GODOWNNAME><BATCHNAME>Primary Batch</BATCHNAME><AMOUNT>-${val.toFixed(2)}</AMOUNT><ACTUALQTY>${qty.toFixed(4)} ${xmlEsc(l.unit || "PCS")}</ACTUALQTY><BILLEDQTY>${qty.toFixed(4)} ${xmlEsc(l.unit || "PCS")}</BILLEDQTY></BATCHALLOCATIONS.LIST><ACCOUNTINGALLOCATIONS.LIST><LEDGERNAME>IMPORT PURCHASE</LEDGERNAME><ISDEEMEDPOSITIVE>Yes</ISDEEMEDPOSITIVE><ISPARTYLEDGER>No</ISPARTYLEDGER><AMOUNT>-${val.toFixed(2)}</AMOUNT></ACCOUNTINGALLOCATIONS.LIST></ALLINVENTORYENTRIES.LIST>`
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
  const totalBytes = uploaded.reduce((s, f) => s + f.size, 0);
  if (uploaded.length > 80 || totalBytes > 80 * 1024 * 1024) {
    return NextResponse.json(
      { error: "Upload exceeds maximum allowed batch limit (80 files / 80 MB)." },
      { status: 400 }
    );
  }

  const tenantId = typeof form?.get("tenantId") === "string" ? String(form.get("tenantId")).trim() : "";
  const requestedEntityId = typeof form?.get("entityId") === "string" ? String(form.get("entityId")).trim() : "";
  const batchMode = String(form?.get("mode") ?? "") === "batch";

  // Pre-load tenant entities so we can auto-detect which company owns the uploaded Invoice / BOE / PL
  let tenantEntities: Array<{
    id: string;
    name: string;
    gstin: string | null;
    address: string | null;
    pincode: string | null;
    feature_flags: string | null;
  }> = [];
  let hasTenantAccess = false;
  if (tenantId && UUID_RE.test(tenantId)) {
    try {
      const access = await ensureTenantAccess(tenantId, user.id, user.email);
      if (access) {
        hasTenantAccess = true;
        const allEnts = await db
          .select({
            id: entities.id,
            name: entities.name,
            gstin: entities.gstin,
            address: entities.address,
            pincode: entities.pincode,
            feature_flags: entities.feature_flags,
          })
          .from(entities)
          .where(eq(entities.tenant_id, tenantId));
        tenantEntities = access.permissions.entityId
          ? allEnts.filter((e) => e.id === access.permissions.entityId)
          : allEnts;
      }
    } catch {
      // Proceed gracefully with raw extracted names
    }
  }

  async function loadCatalogForEntity(targetEntityId: string) {
    let catalog: MasterCatalogCandidate[] = [];
    let savedAliases: ReturnType<typeof parseEntityFeatures>["supplierItemAliases"] = [];
    let entityMeta: {
      id?: string;
      name?: string | null;
      gstin?: string | null;
      address?: string | null;
      pincode?: string | null;
    } | null = null;
    if (!hasTenantAccess || !tenantId || !targetEntityId || targetEntityId === "ALL" || !UUID_RE.test(targetEntityId)) {
      return { catalog, savedAliases, entityMeta };
    }
    const ent = tenantEntities.find((e) => e.id === targetEntityId) || null;
    if (!ent) {
      return { catalog, savedAliases, entityMeta };
    }
    savedAliases = parseEntityFeatures(ent.feature_flags).supplierItemAliases || [];
    entityMeta = ent;
    try {
      catalog = await db
        .select({
          id: inventoryItems.id,
          name: inventoryItems.name,
          tally_original_name: inventoryItems.tally_original_name,
          sku: inventoryItems.sku,
          hsn_code: inventoryItems.hsn_code,
          unit: inventoryItems.unit,
          extra_units: inventoryItems.extra_units,
          gst_rate: inventoryItems.gst_rate,
        })
        .from(inventoryItems)
        .where(and(eq(inventoryItems.tenant_id, tenantId), eq(inventoryItems.entity_id, targetEntityId)))
        .limit(7000);
    } catch {
      catalog = [];
    }
    return { catalog, savedAliases, entityMeta };
  }

  // Batch Multi-Bill Mode (Rule #24): process 1 to 50+ bills independently with per-bill company auto-detection
  if (batchMode) {
    const allowedRequestedEntityId =
      requestedEntityId && tenantEntities.some((e) => e.id === requestedEntityId) ? requestedEntityId : "";
    const capFiles = uploaded.slice(0, 60);
    const defaultCat = await loadCatalogForEntity(allowedRequestedEntityId);
    const batchBills = [];
    const failedFiles: Array<{ fileName: string; error: string }> = [];
    for (const singleFile of capFiles) {
      let parsed: Awaited<ReturnType<typeof parseContainerFilesToBundle>>;
      try {
        parsed = await parseContainerFilesToBundle([singleFile]);
      } catch (err) {
        failedFiles.push({
          fileName: singleFile.name,
          error: err instanceof Error ? err.message : "Could not parse uploaded file",
        });
        continue;
      }
      const entHit = matchEntityByDocument({
        entities: tenantEntities,
        gstin: parsed.draft.consigneeGstin || parsed.boe?.importerGstin,
        name: parsed.draft.consigneeName || parsed.boe?.importerName,
      });
      const billCat =
        entHit && entHit.entity.id !== requestedEntityId
          ? await loadCatalogForEntity(entHit.entity.id)
          : defaultCat;
      const mappings: SemanticItemMappingResult[] =
        parsed.draft.lines.length > 0 && billCat.catalog.length > 0
          ? await matchContainerItemsToCatalog({
              items: parsed.draft.lines.map((l) => ({ itemName: l.itemName, hsnCode: l.hsnCode, unit: l.unit, altUnit: l.altUnit, gstRate: l.gstRate })),
              catalog: billCat.catalog,
              savedAliases: billCat.savedAliases,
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
      let archiveId: string | null = null;
      let archiveVectorInfo: { model: string; dims: number } | null = null;
      if (hasTenantAccess && tenantId) {
        try {
          await ensureErpSchemaReady();
          const bLines = parsed.draft.lines || [];
          const gstTaxableSum = Number(
            bLines
              .reduce(
                (s, l) =>
                  s +
                  (l.assessableValueInr || 0) +
                  (l.bcdAmountInr || 0) +
                  (l.swsAmountInr || 0) +
                  (l.caidcAmountInr || 0) +
                  (l.otherCustomDutyInr || 0),
                0
              )
              .toFixed(2)
          );
          const archiveDoc: ImportArchiveDocument = {
            schemaVersion: "1.0",
            referenceOnly: true,
            savedAt: new Date().toISOString(),
            source: "CONTAINER_IMPORT_API",
            docKind: "BATCH_BILL",
            company: {
              id: entHit?.entity.id || allowedRequestedEntityId || null,
              name: entHit?.entity.name || parsed.draft.consigneeName || "",
              gstin: entHit?.entity.gstin || parsed.draft.consigneeGstin || "",
              matchReason: entHit?.label || null,
            },
            boe: parsed.boe
              ? {
                  boeNo: parsed.boe.boeNo,
                  boeDate: parsed.boe.boeDate,
                  portCode: parsed.boe.portCode,
                  challanNo: parsed.boe.challanNo,
                  cbicRate: parsed.boe.exchangeRate,
                  supplierName: parsed.boe.supplierName,
                  importerName: parsed.boe.importerName,
                  importerGstin: parsed.boe.importerGstin,
                  importerAddress: parsed.boe.importerAddress,
                  totalAssessableValueInr: parsed.boe.totalAssessableValueInr,
                  bcdInr: parsed.boe.bcdInr,
                  swsInr: parsed.boe.swsInr,
                  caidcOrOtherDutyInr: parsed.boe.caidcOrOtherDutyInr,
                  fineInr: parsed.boe.fineInr,
                  totalIgstInr: parsed.boe.igstInr,
                  totalGstTaxableValueInr: gstTaxableSum,
                  totalDutyChallanInr: parsed.boe.totalDutyInr,
                  igstBreakdownByRate: parsed.draft.igstBreakdownByRate,
                }
              : null,
            invoice: parsed.invoice
              ? {
                  invoiceNo: parsed.invoice.invoiceNo,
                  invoiceDate: parsed.invoice.invoiceDate,
                  supplierName: parsed.invoice.exporterName,
                  exporterAddress: parsed.invoice.exporterAddress,
                  countryOfOrigin: parsed.invoice.countryOfOrigin,
                  consigneeName: parsed.invoice.consigneeName,
                  consigneeGstin: parsed.invoice.consigneeGstin,
                  consigneeAddress: parsed.invoice.consigneeAddress,
                  currencyCode: parsed.invoice.currencyCode,
                  exchangeRate: parsed.draft.exchangeRate,
                  totalForex: parsed.invoice.totalAmountForex,
                  totalBasicInr: parsed.draft.totalBasicInr,
                }
              : null,
            packingList: {
              containerNo: parsed.draft.containerNo,
              blNo: parsed.draft.blNo,
              portOfDischarge: parsed.draft.portOfDischarge,
              finalDestination: parsed.draft.finalDestination,
              cartons: parsed.draft.cartons,
              grossWeightKg: parsed.draft.grossWeightKg,
              fromPincode: parsed.draft.fromPincode,
              toPincode: parsed.draft.toPincode,
              distanceKm: parsed.draft.distanceKm,
            },
            items: bLines.map((l, idx) => ({
              sno: idx + 1,
              itemName: mappings[idx]?.matchedMasterItemName || l.itemName,
              rawBoeDescription: parsed.draft.rawBoeDescriptions?.[idx] || l.itemName,
              hsnCode: l.hsnCode,
              qty: l.qty,
              unit: l.unit,
              altQty: l.altQty || 0,
              altUnit: l.altUnit || "",
              rateForex: l.rateForex,
              amountForex: l.amountForex,
              txnAmountInr: l.basicAmountInr,
              boeAssessableValueInr: l.assessableValueInr || 0,
              bcdAmountInr: l.bcdAmountInr || 0,
              swsAmountInr: l.swsAmountInr || 0,
              caidcOrOtherDutyInr: (l.caidcAmountInr || 0) + (l.otherCustomDutyInr || 0),
              gstTaxableValueInr: Number(
                (
                  (l.assessableValueInr || 0) +
                  (l.bcdAmountInr || 0) +
                  (l.swsAmountInr || 0) +
                  (l.caidcAmountInr || 0) +
                  (l.otherCustomDutyInr || 0)
                ).toFixed(2)
              ),
              gstRate: l.gstRate,
              igstOrGstAmountInr: l.gstAmountInr,
              godownName: l.godownName,
            })),
            filesSummary: parsed.filesSummary,
          };
          const savedArc = await saveUnstructuredArchive({
            tenantId,
            entityId: entHit?.entity.id || allowedRequestedEntityId || null,
            docKind: "BATCH_BILL",
            docNumber: parsed.draft.boeOrShippingBillNo || parsed.draft.invoiceNo || singleFile.name,
            docDate: parsed.draft.postingDate || "",
            boeNo: parsed.draft.boeOrShippingBillNo || "",
            boeDate: parsed.draft.boeOrShippingBillDate || "",
            invoiceNo: parsed.draft.invoiceNo || "",
            invoiceDate: parsed.invoice?.invoiceDate || parsed.draft.postingDate || "",
            partyName: parsed.draft.partyName || "",
            currencyCode: parsed.draft.currencyCode || "INR",
            totalForex: Number(parsed.draft.totalForex || 0),
            totalBasicInr: Number(parsed.draft.totalBasicInr || 0),
            totalAssessableInr: Number(parsed.draft.totalAssessableInr || 0),
            totalGstTaxableInr: gstTaxableSum,
            totalIgstInr: Number(parsed.draft.totalIgstInr || 0),
            fileNames: [singleFile.name],
            archiveDoc,
            extraUnstructured: {
              storageStandard: "postgresql-jsonb+pgvector",
              source: "container-import-batch",
              rawBoeMeta: parsed.boe ?? null,
              rawInvoiceMeta: parsed.invoice ?? null,
              rawPackingMeta: parsed.packing ?? null,
              rawBoeDescriptions: parsed.draft.rawBoeDescriptions || [],
              itemMappings: mappings,
              filesSummary: parsed.filesSummary,
              matchedEntity: entHit ?? null,
            },
            boeDetails: {
              boeNo: parsed.boe?.boeNo || parsed.draft.boeOrShippingBillNo || "",
              boeDate: parsed.boe?.boeDate || parsed.draft.boeOrShippingBillDate || "",
              portCode: parsed.boe?.portCode || parsed.draft.portCode || "",
              challanNo: parsed.boe?.challanNo || "",
              cbicRate: Number(parsed.boe?.exchangeRate || parsed.draft.exchangeRate || 0),
              supplierName: parsed.boe?.supplierName || parsed.draft.partyName || "",
              importerName: parsed.boe?.importerName || parsed.draft.consigneeName || "",
              importerGstin: parsed.boe?.importerGstin || parsed.draft.consigneeGstin || "",
              totalAssessableInr: Number(parsed.draft.totalAssessableInr || 0),
              bcdInr: Number(parsed.boe?.bcdInr || 0),
              swsInr: Number(parsed.boe?.swsInr || 0),
              caidcInr: Number(parsed.boe?.caidcOrOtherDutyInr || 0),
              fineInr: Number(parsed.boe?.fineInr || 0),
              totalIgstInr: Number(parsed.draft.totalIgstInr || 0),
              totalGstTaxableInr: gstTaxableSum,
              totalDutyChallanInr: Number(parsed.boe?.totalDutyInr || 0),
              igstSlabs: parsed.draft.igstBreakdownByRate || [],
            },
            logistics: {
              invoiceNo: parsed.draft.invoiceNo || "",
              invoiceDate: parsed.invoice?.invoiceDate || parsed.draft.postingDate || "",
              supplierName: parsed.draft.partyName || "",
              countryOfOrigin: parsed.invoice?.countryOfOrigin || parsed.draft.countryOfOrigin || "",
              containerNo: parsed.draft.containerNo || "",
              blNo: parsed.draft.blNo || "",
              portOfDischarge: parsed.draft.portOfDischarge || "",
              finalDestination: parsed.draft.finalDestination || "",
              cartons: Math.round(Number(parsed.draft.cartons || 0)),
              grossWeightKg: Number(parsed.draft.grossWeightKg || 0),
              fromPincode: parsed.draft.fromPincode || "",
              toPincode: parsed.draft.toPincode || "",
              distanceKm: Math.round(Number(parsed.draft.distanceKm || 0)),
            },
            createdBy: user.email ?? user.id,
          });
          archiveId = savedArc.archiveId;
          archiveVectorInfo = {
            model: savedArc.storedWithPgVector ? `${savedArc.vector.model}+pgvector` : savedArc.vector.model,
            dims: savedArc.vector.dims,
          };
        } catch {
          // Reference JSON+vector archive failure never blocks bill parsing
        }
      }
      let duplicateCheck: ReturnType<typeof evaluateDuplicatePurchaseRisk> | null = null;
      if (hasTenantAccess && tenantId && (parsed.draft.boeOrShippingBillNo || parsed.draft.invoiceNo || parsed.draft.blNo)) {
        const chkEntId = entHit?.entity.id || allowedRequestedEntityId;
        if (chkEntId) {
          const peers = await db
            .select({
              id: vouchers.id,
              voucher_number: vouchers.voucher_number,
              voucher_type: vouchers.voucher_type,
              party_name: vouchers.party_name,
              party_gstin: vouchers.party_gstin,
              supplier_invoice_no: vouchers.supplier_invoice_no,
              supplier_invoice_date: vouchers.supplier_invoice_date,
              bill_of_entry_no: vouchers.bill_of_entry_no,
              bill_of_entry_date: vouchers.bill_of_entry_date,
              port_code: vouchers.port_code,
              bill_of_lading_no: vouchers.bill_of_lading_no,
              posting_date: vouchers.posting_date,
              total_amount: vouchers.total_amount,
              is_import: vouchers.is_import,
            })
            .from(vouchers)
            .where(and(eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, chkEntId), ne(vouchers.status, "CANCELLED")))
            .limit(1500)
            .catch(() => []);
          duplicateCheck = evaluateDuplicatePurchaseRisk(
            {
              voucherType: "PURCHASE",
              partyName: parsed.draft.partyName || "",
              partyGstin: "",
              supplierInvoiceNo: parsed.draft.invoiceNo || "",
              supplierInvoiceDate: parsed.invoice?.invoiceDate || parsed.draft.postingDate || "",
              postingDate: parsed.draft.postingDate || parsed.draft.boeOrShippingBillDate || "",
              grandTotal: Number(parsed.draft.totalBasicInr || 0) + Number(parsed.draft.totalIgstInr || 0),
              isImport: true,
              billOfEntryNo: parsed.boe?.boeNo || parsed.draft.boeOrShippingBillNo || "",
              billOfEntryDate: parsed.boe?.boeDate || parsed.draft.boeOrShippingBillDate || "",
              portCode: parsed.boe?.portCode || parsed.draft.portCode || "",
              billOfLadingNo: parsed.draft.blNo || "",
            },
            peers
          );
        }
      }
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
        archiveId,
        archiveVectorInfo,
        duplicateCheck: duplicateCheck?.isDuplicate ? duplicateCheck : null,
        matchedEntity: entHit
          ? { id: entHit.entity.id, name: entHit.entity.name, gstin: entHit.entity.gstin, reason: entHit.label }
          : null,
        draft: parsed.draft,
        itemMappings: mappings,
      });
    }
    return NextResponse.json({
      ok: true,
      mode: "batch",
      totalBills: batchBills.length,
      failedFiles,
      truncatedFrom: uploaded.length > 60 ? uploaded.length : 0,
      batchBills,
    });
  }

  let bundled: Awaited<ReturnType<typeof parseContainerFilesToBundle>>;
  try {
    bundled = await parseContainerFilesToBundle(uploaded);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? `Could not parse container bundle: ${err.message}` : "Could not parse uploaded container bundle files." },
      { status: 422 }
    );
  }
  const { draft, invoice, packing, boe, filesSummary, missingSignals } = bundled;
  // Auto-detect which company in this tenant owns the uploaded BOE / Invoice / Packing List
  const matchedEntHit = matchEntityByDocument({
    entities: tenantEntities,
    gstin: draft.consigneeGstin || boe?.importerGstin,
    name: draft.consigneeName || boe?.importerName,
  });
  const effectiveEntityId =
    matchedEntHit?.entity.id ||
    (requestedEntityId && requestedEntityId !== "ALL" && tenantEntities.some((e) => e.id === requestedEntityId)
      ? requestedEntityId
      : "");
  const { catalog, savedAliases, entityMeta } = await loadCatalogForEntity(effectiveEntityId);
  const matchedEntity = matchedEntHit
    ? {
        id: matchedEntHit.entity.id,
        name: matchedEntHit.entity.name,
        gstin: matchedEntHit.entity.gstin,
        reason: matchedEntHit.label,
      }
    : null;

  const itemMappings: SemanticItemMappingResult[] =
    draft.lines.length > 0 && catalog.length > 0
      ? await matchContainerItemsToCatalog({
          items: draft.lines.map((l) => ({ itemName: l.itemName, hsnCode: l.hsnCode, unit: l.unit, altUnit: l.altUnit, gstRate: l.gstRate })),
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

  // Separate duty ledgers double-entry preview (Tally XML BOE structure)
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
  const ewayValidation = validateNicBoeEwayJson(ewayJsonPayload, {
    totalAssessableInr: boe?.totalAssessableValueInr || draft.totalAssessableInr,
    bcdInr: boe?.bcdInr ?? draft.bcdInr,
    swsInr: boe?.swsInr ?? draft.swsInr,
    caidcOrOtherDutyInr: boe?.caidcOrOtherDutyInr ?? draft.caidcOrOtherDutyInr,
    totalIgstInr: boe?.igstInr || draft.totalIgstInr,
  });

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
        gstRate: typeof l.gstRate === "number" && Number.isFinite(l.gstRate) ? l.gstRate : 0,
        taxableAmount: l.basicAmountInr || l.assessableValueInr || 0,
        // Sec 3(7) Customs Tariff Act / TallyPrime Import XML: Taxable Value = AV + BCD + SWS (+ CAIDC/other duty)
        assessableValue: Number(
          (
            (l.assessableValueInr || 0) +
            (l.bcdAmountInr || 0) +
            (l.swsAmountInr || 0) +
            (l.caidcAmountInr || 0) +
            (l.otherCustomDutyInr || 0)
          ).toFixed(2)
        ),
      };
    }),
    totalBasicInr: draft.totalBasicInr,
    bcdInr: draft.bcdInr || 0,
    swsInr: draft.swsInr || 0,
    caidcInr: draft.caidcOrOtherDutyInr || 0,
    fineInr: draft.fineInr || 0,
    totalIgstInr: draft.totalIgstInr,
  });

  // Persist reference-only formatted JSON + Vector Embedding (strictly separate from ACID accounting tables!)
  let archiveId: string | null = null;
  let archiveVectorInfo: { model: string; dims: number } | null = null;
  let unifiedMlMeta: { frameworks: Record<string, unknown>; anomalies: unknown[] } | null = null;
  const gstTaxableTotalInr = Number(
    draft.lines
      .reduce(
        (s, l) =>
          s +
          (l.assessableValueInr || 0) +
          (l.bcdAmountInr || 0) +
          (l.swsAmountInr || 0) +
          (l.caidcAmountInr || 0) +
          (l.otherCustomDutyInr || 0),
        0
      )
      .toFixed(2)
  );
  if (hasTenantAccess && tenantId) {
    try {
      await ensureErpSchemaReady();
      const archiveDoc: ImportArchiveDocument = {
        schemaVersion: "1.0",
        referenceOnly: true,
        savedAt: new Date().toISOString(),
        source: "CONTAINER_IMPORT_API",
        docKind: "CONTAINER_BUNDLE",
        company: {
          id: effectiveEntityId || null,
          name: entityMeta?.name || draft.consigneeName || "",
          gstin: entityMeta?.gstin || draft.consigneeGstin || "",
          matchReason: matchedEntity?.reason || null,
        },
        boe: boe
          ? {
              boeNo: boe.boeNo,
              boeDate: boe.boeDate,
              portCode: boe.portCode,
              challanNo: boe.challanNo,
              cbicRate: boe.exchangeRate,
              supplierName: boe.supplierName,
              importerName: boe.importerName,
              importerGstin: boe.importerGstin,
              importerAddress: boe.importerAddress,
              totalAssessableValueInr: boe.totalAssessableValueInr,
              bcdInr: boe.bcdInr,
              swsInr: boe.swsInr,
              caidcOrOtherDutyInr: boe.caidcOrOtherDutyInr,
              fineInr: boe.fineInr,
              totalIgstInr: boe.igstInr,
              totalGstTaxableValueInr: gstTaxableTotalInr,
              totalDutyChallanInr: boe.totalDutyInr,
              igstBreakdownByRate: draft.igstBreakdownByRate,
            }
          : null,
        invoice: invoice
          ? {
              invoiceNo: invoice.invoiceNo,
              invoiceDate: invoice.invoiceDate,
              supplierName: invoice.exporterName,
              exporterAddress: invoice.exporterAddress,
              countryOfOrigin: invoice.countryOfOrigin,
              consigneeName: invoice.consigneeName,
              consigneeGstin: invoice.consigneeGstin,
              consigneeAddress: invoice.consigneeAddress,
              currencyCode: invoice.currencyCode,
              exchangeRate: draft.exchangeRate,
              totalForex: invoice.totalAmountForex,
              totalBasicInr: draft.totalBasicInr,
            }
          : null,
        packingList: {
          containerNo: draft.containerNo,
          blNo: draft.blNo,
          portOfDischarge: draft.portOfDischarge,
          finalDestination: draft.finalDestination,
          cartons: packing?.cartons || draft.cartons,
          grossWeightKg: packing?.grossWeightKg || draft.grossWeightKg,
          fromPincode: draft.fromPincode,
          toPincode: draft.toPincode,
          distanceKm: draft.distanceKm,
        },
        items: draft.lines.map((l, idx) => ({
          sno: idx + 1,
          itemName: itemMappings[idx]?.matchedMasterItemName || l.itemName,
          rawBoeDescription: draft.rawBoeDescriptions?.[idx] || l.itemName,
          hsnCode: l.hsnCode,
          qty: l.qty,
          unit: l.unit,
          altQty: l.altQty || 0,
          altUnit: l.altUnit || "",
          rateForex: l.rateForex,
          amountForex: l.amountForex,
          txnAmountInr: l.basicAmountInr,
          boeAssessableValueInr: l.assessableValueInr || 0,
          bcdAmountInr: l.bcdAmountInr || 0,
          swsAmountInr: l.swsAmountInr || 0,
          caidcOrOtherDutyInr: (l.caidcAmountInr || 0) + (l.otherCustomDutyInr || 0),
          gstTaxableValueInr: Number(
            (
              (l.assessableValueInr || 0) +
              (l.bcdAmountInr || 0) +
              (l.swsAmountInr || 0) +
              (l.caidcAmountInr || 0) +
              (l.otherCustomDutyInr || 0)
            ).toFixed(2)
          ),
          gstRate: l.gstRate,
          igstOrGstAmountInr: l.gstAmountInr,
          godownName: l.godownName,
        })),
        filesSummary,
      };
      const [savedArc, anomalyScan] = await Promise.all([
        saveUnstructuredArchive({
          tenantId,
          entityId: effectiveEntityId || null,
          docKind: "CONTAINER_BUNDLE",
          docNumber: draft.boeOrShippingBillNo || draft.invoiceNo || "",
          docDate: draft.postingDate || "",
          boeNo: draft.boeOrShippingBillNo || "",
          boeDate: boe?.boeDate || draft.boeOrShippingBillDate || "",
          invoiceNo: draft.invoiceNo || "",
          invoiceDate: invoice?.invoiceDate || draft.postingDate || "",
          partyName: draft.partyName || "",
          currencyCode: draft.currencyCode || "INR",
          totalForex: Number(draft.totalForex || 0),
          totalBasicInr: Number(draft.totalBasicInr || 0),
          totalAssessableInr: Number(draft.totalAssessableInr || 0),
          totalGstTaxableInr: gstTaxableTotalInr,
          totalIgstInr: Number(draft.totalIgstInr || 0),
          fileNames: filesSummary.map((f) => f.fileName),
          archiveDoc,
          extraUnstructured: {
            storageStandard: "postgresql-jsonb+pgvector",
            source: "container-import-bundle",
            rawBoeMeta: boe ?? null,
            rawInvoiceMeta: invoice ?? null,
            rawPackingMeta: packing ?? null,
            rawBoeDescriptions: draft.rawBoeDescriptions || [],
            itemMappings,
            filesSummary,
            matchedEntity,
          },
          boeDetails: {
            boeNo: boe?.boeNo || draft.boeOrShippingBillNo || "",
            boeDate: boe?.boeDate || draft.boeOrShippingBillDate || "",
            portCode: boe?.portCode || draft.portCode || "",
            challanNo: boe?.challanNo || "",
            cbicRate: Number(boe?.exchangeRate || draft.exchangeRate || 0),
            supplierName: boe?.supplierName || draft.partyName || "",
            importerName: boe?.importerName || draft.consigneeName || "",
            importerGstin: boe?.importerGstin || draft.consigneeGstin || "",
            totalAssessableInr: Number(boe?.totalAssessableValueInr || draft.totalAssessableInr || 0),
            bcdInr: Number(boe?.bcdInr || 0),
            swsInr: Number(boe?.swsInr || 0),
            caidcInr: Number(boe?.caidcOrOtherDutyInr || 0),
            fineInr: Number(boe?.fineInr || 0),
            totalIgstInr: Number(boe?.igstInr || draft.totalIgstInr || 0),
            totalGstTaxableInr: gstTaxableTotalInr,
            totalDutyChallanInr: Number(boe?.totalDutyInr || 0),
            igstSlabs: draft.igstBreakdownByRate || [],
          },
          logistics: {
            invoiceNo: draft.invoiceNo || "",
            invoiceDate: invoice?.invoiceDate || draft.postingDate || "",
            supplierName: draft.partyName || "",
            countryOfOrigin: invoice?.countryOfOrigin || draft.countryOfOrigin || "",
            containerNo: draft.containerNo || "",
            blNo: draft.blNo || "",
            portOfDischarge: draft.portOfDischarge || "",
            finalDestination: draft.finalDestination || "",
            cartons: Math.round(Number(packing?.cartons || draft.cartons || 0)),
            grossWeightKg: Number(packing?.grossWeightKg || draft.grossWeightKg || 0),
            fromPincode: draft.fromPincode || "",
            toPincode: draft.toPincode || "",
            distanceKm: Math.round(Number(draft.distanceKm || 0)),
          },
          createdBy: user.email ?? user.id,
        }),
        runUnifiedItemAnomalyScan(archiveDoc.items),
      ]);
      archiveId = savedArc.archiveId;
      if (anomalyScan) {
        unifiedMlMeta = {
          frameworks: anomalyScan.frameworks as unknown as Record<string, unknown>,
          anomalies: anomalyScan.anomalies,
        };
      }
      archiveVectorInfo = {
        model: `${savedArc.tfBundle.framework}${savedArc.storedWithPgVector ? " + pgvector" : ""} + PyTorch + sklearn (4 tensors)`,
        dims: savedArc.tfBundle.tensors.find((t) => t.aspect === "ITEMS_MATRIX")?.shape?.[0] || 1,
      };
    } catch {
      // Never block import parsing if reference JSON+vector archive fails
    }
  }

  let singleDuplicateCheck: ReturnType<typeof evaluateDuplicatePurchaseRisk> | null = null;
  if (hasTenantAccess && tenantId && effectiveEntityId && (boe?.boeNo || draft.boeOrShippingBillNo || draft.invoiceNo || draft.blNo)) {
    const peers = await db
      .select({
        id: vouchers.id,
        voucher_number: vouchers.voucher_number,
        voucher_type: vouchers.voucher_type,
        party_name: vouchers.party_name,
        party_gstin: vouchers.party_gstin,
        supplier_invoice_no: vouchers.supplier_invoice_no,
        supplier_invoice_date: vouchers.supplier_invoice_date,
        bill_of_entry_no: vouchers.bill_of_entry_no,
        bill_of_entry_date: vouchers.bill_of_entry_date,
        port_code: vouchers.port_code,
        bill_of_lading_no: vouchers.bill_of_lading_no,
        posting_date: vouchers.posting_date,
        total_amount: vouchers.total_amount,
        is_import: vouchers.is_import,
      })
      .from(vouchers)
      .where(and(eq(vouchers.tenant_id, tenantId), eq(vouchers.entity_id, effectiveEntityId), ne(vouchers.status, "CANCELLED")))
      .limit(1500)
      .catch(() => []);
    singleDuplicateCheck = evaluateDuplicatePurchaseRisk(
      {
        voucherType: "PURCHASE",
        partyName: draft.partyName || "",
        supplierInvoiceNo: draft.invoiceNo || "",
        supplierInvoiceDate: invoice?.invoiceDate || draft.postingDate || "",
        postingDate: draft.postingDate || draft.boeOrShippingBillDate || "",
        grandTotal: Number(draft.totalBasicInr || 0) + Number(draft.totalIgstInr || 0),
        isImport: true,
        billOfEntryNo: boe?.boeNo || draft.boeOrShippingBillNo || "",
        billOfEntryDate: boe?.boeDate || draft.boeOrShippingBillDate || "",
        portCode: boe?.portCode || draft.portCode || "",
        billOfLadingNo: draft.blNo || "",
      },
      peers
    );
  }

  return NextResponse.json({
    ok: true,
    duplicateCheck: singleDuplicateCheck?.isDuplicate ? singleDuplicateCheck : null,
    archiveId,
    archiveVectorInfo,
    unifiedMlMeta,
    matchedEntity,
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
