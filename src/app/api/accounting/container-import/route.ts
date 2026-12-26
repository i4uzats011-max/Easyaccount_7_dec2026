import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, entities, inventoryItems } from "@/db";
import {
  importArchiveBoeDetails,
  importArchiveItems,
  importArchiveLogistics,
  importArchiveTensors,
  importDocumentArchives,
} from "@/db/schema";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import {
  buildArchiveSearchableText,
  embedImportArchiveText,
  serializeImportArchive,
  type ImportArchiveDocument,
} from "@/lib/import-archive";
import { generateMultiTableTensors } from "@/lib/tf-archive-client";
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
  if (tenantId) {
    try {
      const access = await ensureTenantAccess(tenantId, user.id, user.email);
      if (access) {
        hasTenantAccess = true;
        tenantEntities = await db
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
    if (!hasTenantAccess || !tenantId || !targetEntityId || targetEntityId === "ALL") {
      return { catalog, savedAliases, entityMeta };
    }
    const ent = tenantEntities.find((e) => e.id === targetEntityId) || null;
    if (ent) {
      savedAliases = parseEntityFeatures(ent.feature_flags).supplierItemAliases || [];
      entityMeta = ent;
    }
    try {
      catalog = await db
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
        .where(and(eq(inventoryItems.tenant_id, tenantId), eq(inventoryItems.entity_id, targetEntityId)))
        .limit(7000);
    } catch {
      catalog = [];
    }
    return { catalog, savedAliases, entityMeta };
  }

  // Batch Multi-Bill Mode (Rule #24): process 1 to 50+ bills independently with per-bill company auto-detection
  if (batchMode) {
    const capFiles = uploaded.slice(0, 60);
    const defaultCat = await loadCatalogForEntity(requestedEntityId);
    const batchBills = [];
    for (const singleFile of capFiles) {
      const parsed = await parseContainerFilesToBundle([singleFile]);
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
              items: parsed.draft.lines.map((l) => ({ itemName: l.itemName, hsnCode: l.hsnCode, unit: l.unit })),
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
              id: entHit?.entity.id || (requestedEntityId !== "ALL" ? requestedEntityId : null),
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
          const searchTxt = buildArchiveSearchableText(archiveDoc);
          const vector = await embedImportArchiveText(searchTxt);
          archiveDoc.vector = vector;
          archiveVectorInfo = { model: vector.model, dims: vector.dims };
          const [saved] = await db
            .insert(importDocumentArchives)
            .values({
              tenant_id: tenantId,
              entity_id: entHit?.entity.id || (requestedEntityId !== "ALL" && requestedEntityId ? requestedEntityId : null),
              doc_kind: "BATCH_BILL",
              doc_number: parsed.draft.boeOrShippingBillNo || parsed.draft.invoiceNo || singleFile.name,
              doc_date: parsed.draft.postingDate || "",
              boe_no: parsed.draft.boeOrShippingBillNo || "",
              boe_date: parsed.draft.boeOrShippingBillDate || "",
              invoice_no: parsed.draft.invoiceNo || "",
              invoice_date: parsed.invoice?.invoiceDate || parsed.draft.postingDate || "",
              party_name: parsed.draft.partyName || "",
              currency_code: parsed.draft.currencyCode || "INR",
              total_forex: Number(parsed.draft.totalForex || 0).toFixed(4),
              total_basic_inr: Number(parsed.draft.totalBasicInr || 0).toFixed(2),
              total_assessable_inr: Number(parsed.draft.totalAssessableInr || 0).toFixed(2),
              total_gst_taxable_inr: gstTaxableSum.toFixed(2),
              total_igst_inr: Number(parsed.draft.totalIgstInr || 0).toFixed(2),
              file_names_json: JSON.stringify([singleFile.name]),
              searchable_text: searchTxt,
              embedding_model: vector.model,
              embedding_dims: vector.dims,
              embedding_json: JSON.stringify(vector.values),
              payload_json: serializeImportArchive(archiveDoc),
              created_by: user.email ?? user.id,
            })
            .returning({ id: importDocumentArchives.id });
          archiveId = saved?.id ?? null;
          if (archiveId) {
            const tfBundle = await generateMultiTableTensors(archiveDoc);
            await Promise.all([
              db.insert(importArchiveBoeDetails).values({
                archive_id: archiveId,
                tenant_id: tenantId,
                boe_no: parsed.boe?.boeNo || parsed.draft.boeOrShippingBillNo || "",
                boe_date: parsed.boe?.boeDate || parsed.draft.boeOrShippingBillDate || "",
                port_code: parsed.boe?.portCode || parsed.draft.portCode || "",
                challan_no: parsed.boe?.challanNo || "",
                cbic_rate: Number(parsed.boe?.exchangeRate || parsed.draft.exchangeRate || 0).toFixed(6),
                supplier_name: parsed.boe?.supplierName || parsed.draft.partyName || "",
                importer_name: parsed.boe?.importerName || parsed.draft.consigneeName || "",
                importer_gstin: parsed.boe?.importerGstin || parsed.draft.consigneeGstin || "",
                total_assessable_inr: Number(parsed.draft.totalAssessableInr || 0).toFixed(2),
                bcd_inr: Number(parsed.boe?.bcdInr || 0).toFixed(2),
                sws_inr: Number(parsed.boe?.swsInr || 0).toFixed(2),
                caidc_inr: Number(parsed.boe?.caidcOrOtherDutyInr || 0).toFixed(2),
                fine_inr: Number(parsed.boe?.fineInr || 0).toFixed(2),
                total_igst_inr: Number(parsed.draft.totalIgstInr || 0).toFixed(2),
                total_gst_taxable_inr: gstTaxableSum.toFixed(2),
                total_duty_challan_inr: Number(parsed.boe?.totalDutyInr || 0).toFixed(2),
                igst_slabs_json: JSON.stringify(parsed.draft.igstBreakdownByRate || []),
              }),
              db.insert(importArchiveLogistics).values({
                archive_id: archiveId,
                tenant_id: tenantId,
                invoice_no: parsed.draft.invoiceNo || "",
                invoice_date: parsed.invoice?.invoiceDate || parsed.draft.postingDate || "",
                supplier_name: parsed.draft.partyName || "",
                country_of_origin: parsed.invoice?.countryOfOrigin || parsed.draft.countryOfOrigin || "",
                container_no: parsed.draft.containerNo || "",
                bl_no: parsed.draft.blNo || "",
                port_of_discharge: parsed.draft.portOfDischarge || "",
                final_destination: parsed.draft.finalDestination || "",
                cartons: Math.round(Number(parsed.draft.cartons || 0)),
                gross_weight_kg: Number(parsed.draft.grossWeightKg || 0).toFixed(3),
                from_pincode: parsed.draft.fromPincode || "",
                to_pincode: parsed.draft.toPincode || "",
                distance_km: Math.round(Number(parsed.draft.distanceKm || 0)),
              }),
              archiveDoc.items.length > 0
                ? db.insert(importArchiveItems).values(
                    archiveDoc.items.map((it) => ({
                      archive_id: archiveId!,
                      tenant_id: tenantId,
                      sno: it.sno,
                      item_name: it.itemName,
                      raw_boe_description: it.rawBoeDescription || "",
                      hsn_code: it.hsnCode,
                      qty: Number(it.qty || 0).toFixed(4),
                      unit: it.unit,
                      alt_qty: Number(it.altQty || 0).toFixed(4),
                      alt_unit: it.altUnit || "",
                      rate_forex: Number(it.rateForex || 0).toFixed(6),
                      amount_forex: Number(it.amountForex || 0).toFixed(4),
                      txn_amount_inr: Number(it.txnAmountInr || 0).toFixed(2),
                      boe_assessable_inr: Number(it.boeAssessableValueInr || 0).toFixed(2),
                      bcd_inr: Number(it.bcdAmountInr || 0).toFixed(2),
                      sws_inr: Number(it.swsAmountInr || 0).toFixed(2),
                      caidc_inr: Number(it.caidcOrOtherDutyInr || 0).toFixed(2),
                      gst_taxable_inr: Number(it.gstTaxableValueInr || 0).toFixed(2),
                      gst_rate: Number(it.gstRate || 0).toFixed(2),
                      igst_inr: Number(it.igstOrGstAmountInr || 0).toFixed(2),
                      godown_name: it.godownName || "Main Location",
                    }))
                  )
                : Promise.resolve(),
              db.insert(importArchiveTensors).values(
                tfBundle.tensors.map((t) => ({
                  archive_id: archiveId!,
                  tenant_id: tenantId,
                  aspect: t.aspect,
                  framework: t.framework,
                  dtype: t.dtype,
                  shape_json: JSON.stringify(t.shape),
                  tensor_values_json: JSON.stringify(t.values),
                }))
              ),
            ]);
          }
        } catch {
          // Reference JSON+vector archive failure never blocks bill parsing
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
      truncatedFrom: uploaded.length > 60 ? uploaded.length : 0,
      batchBills,
    });
  }

  const { draft, invoice, packing, boe, filesSummary, missingSignals } = await parseContainerFilesToBundle(uploaded);
  // Auto-detect which company in this tenant owns the uploaded BOE / Invoice / Packing List
  const matchedEntHit = matchEntityByDocument({
    entities: tenantEntities,
    gstin: draft.consigneeGstin || boe?.importerGstin,
    name: draft.consigneeName || boe?.importerName,
  });
  const effectiveEntityId = matchedEntHit?.entity.id || (requestedEntityId !== "ALL" ? requestedEntityId : "");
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
      const searchTxt = buildArchiveSearchableText(archiveDoc);
      const vector = await embedImportArchiveText(searchTxt);
      archiveDoc.vector = vector;
      archiveVectorInfo = { model: vector.model, dims: vector.dims };
      const [saved] = await db
        .insert(importDocumentArchives)
        .values({
          tenant_id: tenantId,
          entity_id: effectiveEntityId || null,
          doc_kind: "CONTAINER_BUNDLE",
          doc_number: draft.boeOrShippingBillNo || draft.invoiceNo || "",
          doc_date: draft.postingDate || "",
          boe_no: draft.boeOrShippingBillNo || "",
          boe_date: boe?.boeDate || draft.boeOrShippingBillDate || "",
          invoice_no: draft.invoiceNo || "",
          invoice_date: invoice?.invoiceDate || draft.postingDate || "",
          party_name: draft.partyName || "",
          currency_code: draft.currencyCode || "INR",
          total_forex: Number(draft.totalForex || 0).toFixed(4),
          total_basic_inr: Number(draft.totalBasicInr || 0).toFixed(2),
          total_assessable_inr: Number(draft.totalAssessableInr || 0).toFixed(2),
          total_gst_taxable_inr: gstTaxableTotalInr.toFixed(2),
          total_igst_inr: Number(draft.totalIgstInr || 0).toFixed(2),
          file_names_json: JSON.stringify(filesSummary.map((f) => f.fileName)),
          searchable_text: searchTxt,
          embedding_model: vector.model,
          embedding_dims: vector.dims,
          embedding_json: JSON.stringify(vector.values),
          payload_json: serializeImportArchive(archiveDoc),
          created_by: user.email ?? user.id,
        })
        .returning({ id: importDocumentArchives.id });
      archiveId = saved?.id ?? null;
      if (archiveId) {
        const [tfBundle, anomalyScan] = await Promise.all([
          generateMultiTableTensors(archiveDoc),
          runUnifiedItemAnomalyScan(archiveDoc.items),
        ]);
        if (anomalyScan) {
          unifiedMlMeta = {
            frameworks: anomalyScan.frameworks as unknown as Record<string, unknown>,
            anomalies: anomalyScan.anomalies,
          };
        }
        archiveVectorInfo = {
          model: `${tfBundle.framework} + PyTorch + sklearn (4 tensors)`,
          dims: tfBundle.tensors.find((t) => t.aspect === "ITEMS_MATRIX")?.shape?.[0] || 1,
        };
        await Promise.all([
          db.insert(importArchiveBoeDetails).values({
            archive_id: archiveId,
            tenant_id: tenantId,
            boe_no: boe?.boeNo || draft.boeOrShippingBillNo || "",
            boe_date: boe?.boeDate || draft.boeOrShippingBillDate || "",
            port_code: boe?.portCode || draft.portCode || "",
            challan_no: boe?.challanNo || "",
            cbic_rate: Number(boe?.exchangeRate || draft.exchangeRate || 0).toFixed(6),
            supplier_name: boe?.supplierName || draft.partyName || "",
            importer_name: boe?.importerName || draft.consigneeName || "",
            importer_gstin: boe?.importerGstin || draft.consigneeGstin || "",
            total_assessable_inr: Number(boe?.totalAssessableValueInr || draft.totalAssessableInr || 0).toFixed(2),
            bcd_inr: Number(boe?.bcdInr || 0).toFixed(2),
            sws_inr: Number(boe?.swsInr || 0).toFixed(2),
            caidc_inr: Number(boe?.caidcOrOtherDutyInr || 0).toFixed(2),
            fine_inr: Number(boe?.fineInr || 0).toFixed(2),
            total_igst_inr: Number(boe?.igstInr || draft.totalIgstInr || 0).toFixed(2),
            total_gst_taxable_inr: gstTaxableTotalInr.toFixed(2),
            total_duty_challan_inr: Number(boe?.totalDutyInr || 0).toFixed(2),
            igst_slabs_json: JSON.stringify(draft.igstBreakdownByRate || []),
          }),
          db.insert(importArchiveLogistics).values({
            archive_id: archiveId,
            tenant_id: tenantId,
            invoice_no: draft.invoiceNo || "",
            invoice_date: invoice?.invoiceDate || draft.postingDate || "",
            supplier_name: draft.partyName || "",
            country_of_origin: invoice?.countryOfOrigin || draft.countryOfOrigin || "",
            container_no: draft.containerNo || "",
            bl_no: draft.blNo || "",
            port_of_discharge: draft.portOfDischarge || "",
            final_destination: draft.finalDestination || "",
            cartons: Math.round(Number(packing?.cartons || draft.cartons || 0)),
            gross_weight_kg: Number(packing?.grossWeightKg || draft.grossWeightKg || 0).toFixed(3),
            from_pincode: draft.fromPincode || "",
            to_pincode: draft.toPincode || "",
            distance_km: Math.round(Number(draft.distanceKm || 0)),
          }),
          archiveDoc.items.length > 0
            ? db.insert(importArchiveItems).values(
                archiveDoc.items.map((it) => ({
                  archive_id: archiveId!,
                  tenant_id: tenantId,
                  sno: it.sno,
                  item_name: it.itemName,
                  raw_boe_description: it.rawBoeDescription || "",
                  hsn_code: it.hsnCode,
                  qty: Number(it.qty || 0).toFixed(4),
                  unit: it.unit,
                  alt_qty: Number(it.altQty || 0).toFixed(4),
                  alt_unit: it.altUnit || "",
                  rate_forex: Number(it.rateForex || 0).toFixed(6),
                  amount_forex: Number(it.amountForex || 0).toFixed(4),
                  txn_amount_inr: Number(it.txnAmountInr || 0).toFixed(2),
                  boe_assessable_inr: Number(it.boeAssessableValueInr || 0).toFixed(2),
                  bcd_inr: Number(it.bcdAmountInr || 0).toFixed(2),
                  sws_inr: Number(it.swsAmountInr || 0).toFixed(2),
                  caidc_inr: Number(it.caidcOrOtherDutyInr || 0).toFixed(2),
                  gst_taxable_inr: Number(it.gstTaxableValueInr || 0).toFixed(2),
                  gst_rate: Number(it.gstRate || 0).toFixed(2),
                  igst_inr: Number(it.igstOrGstAmountInr || 0).toFixed(2),
                  godown_name: it.godownName || "Main Location",
                }))
              )
            : Promise.resolve(),
          db.insert(importArchiveTensors).values(
            tfBundle.tensors.map((t) => ({
              archive_id: archiveId!,
              tenant_id: tenantId,
              aspect: t.aspect,
              framework: t.framework,
              dtype: t.dtype,
              shape_json: JSON.stringify(t.shape),
              tensor_values_json: JSON.stringify(t.values),
            }))
          ),
        ]);
      }
    } catch {
      // Never block import parsing if reference JSON+vector archive fails
    }
  }

  return NextResponse.json({
    ok: true,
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
