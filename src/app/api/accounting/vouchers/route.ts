import { NextResponse, connection } from "next/server";
import { and, asc, desc, eq, gte, ilike, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import {
  bankAllocations,
  billAllocations,
  chartOfAccounts,
  db,
  entities,
  inventoryItems,
  inventoryMovements,
  journalLines,
  partyProfiles,
  payrollRuns,
  tdsChallans,
  unitMasters,
  voucherAttachments,
  voucherInventoryLines,
  vouchers,
} from "@/db";
import { importDocumentArchives } from "@/db/schema";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { generateUlid } from "@/lib/nanoid";
import { computePrepaidExpenseSplit } from "@/lib/prepaid-expense";
import {
  learnFromArchiveVoucherConfirmation,
  mapVoucherTypeToLearnableDocType,
  recordDocumentFeedbackSample,
} from "@/lib/document-learning-ml";
import {
  areUnitsCompatible,
  getStandardUnitConversionFactor,
  normalizeUnitSymbol,
  resolveDualUnitDeduction,
} from "@/lib/unit-conversion";
import { selectAdaptiveUnitRatioModel } from "@/lib/unit-ratio-ml";
import { requireSessionUser } from "@/lib/auth/server";
import { computePackingSummary, type PackingListData } from "@/lib/packing-list";
import { saveUnstructuredArchive } from "@/lib/unstructured-store";
import { parseEntityFeatures } from "@/lib/features";
import { computeIcMirrorStatuses, syncOrAutoMirrorAfterEwbIrn } from "@/lib/intercompany-mirror";
import { appendTamperEvidentAuditLog } from "@/lib/audit-edit-log";
import { evaluateDuplicatePurchaseRisk } from "@/lib/duplicate-purchase-guard";
import {
  DEFAULT_DUPLICATE_ML_WEIGHTS,
  scoreCandidateAgainstPeers,
  type DuplicateMlWeights,
} from "@/lib/duplicate-entry-ml";
import { mlModelRegistry } from "@/db";
import { predictNextInvoiceSeriesNumber } from "@/lib/invoice-series-agent";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const journalLineSchema = z.object({
  accountId: z.string().uuid(),
  costCenterId: z.string().uuid().nullable().optional(),
  debit: z.number().min(0),
  credit: z.number().min(0),
  hsnCode: z.string().max(16).optional().default(""),
  gstRate: z.number().min(0).max(40).optional().default(0),
  isRcm: z.boolean().optional().default(false),
  isPartyLedger: z.boolean().optional().default(false),
  currencyCode: z.string().max(8).optional().default("INR"),
  exchangeRate: z.number().positive().optional().default(1),
  forexAmount: z.number().optional().default(0),
  itemDescription: z.string().max(4000).optional().default(""),
  description: z.string().max(1000).optional().default(""),
});

const voucherInventoryLineSchema = z.object({
  itemId: z.string().uuid().nullable().optional(),
  accountingLedgerId: z.string().uuid().nullable().optional(),
  itemName: z.string().min(1).max(500),
  godownName: z.string().max(120).optional().default("Main Location"),
  destinationGodownName: z.string().max(120).optional().default(""),
  batchName: z.string().max(80).optional().default("Primary Batch"),
  entryDirection: z.enum(["IN", "OUT", "PHYS", "NONE"]).optional().default("OUT"),
  hsnCode: z.string().max(16).optional().default(""),
  gstRate: z.number().min(0).max(40).optional().default(0),
  qty: z.number().nonnegative().default(0),
  billedQty: z.number().nonnegative().optional(),
  unitCode: z.string().min(1).max(16).default("PCS"),
  altQty: z.number().nonnegative().optional().default(0),
  altUnitCode: z.string().max(16).optional().default(""),
  physDiffQty: z.number().optional().default(0),
  rate: z.number().min(0).default(0),
  rateUnitCode: z.string().max(16).optional().default(""),
  discountPct: z.number().min(0).max(100).optional().default(0),
  taxableAmount: z.number().default(0),
  assessableValue: z.number().optional().default(0),
  currencyCode: z.string().max(8).optional().default("INR"),
  exchangeRate: z.number().positive().optional().default(1),
  forexAmount: z.number().optional().default(0),
});

const billAllocationSchema = z.object({
  accountId: z.string().uuid().nullable().optional(),
  partyName: z.string().max(160).optional().default(""),
  billName: z.string().min(1).max(120),
  billType: z.enum(["New Ref", "Agst Ref", "Advance", "On Account"]).default("New Ref"),
  billDate: z.string().max(20).optional().default(""),
  dueDate: z.string().max(20).optional().default(""),
  amount: z.number().nonnegative().default(0),
  drCr: z.enum(["DR", "CR"]).default("DR"),
});

const bankAllocationSchema = z.object({
  bankAccountId: z.string().uuid().nullable().optional(),
  transactionType: z.string().max(48).optional().default("Bank Transfer"),
  paymentFavouring: z.string().max(160).optional().default(""),
  instrumentNo: z.string().max(48).optional().default(""),
  instrumentDate: z.string().max(20).optional().default(""),
  bankersDate: z.string().max(20).optional().default(""),
  utrRef: z.string().max(64).optional().default(""),
  brsStatus: z.enum(["Reconciled", "Pending"]).optional().default("Pending"),
  amount: z.number().nonnegative().default(0),
  drCr: z.enum(["DR", "CR"]).default("DR"),
});

const createVoucherSchema = z.object({
  tenantId: z.string().uuid(),
  entityId: z.string().uuid(),
  counterpartyEntityId: z.string().uuid().nullable().optional(),
  voucherType: z.enum([
    "SALES",
    "PURCHASE",
    "RECEIPT",
    "PAYMENT",
    "CONTRA",
    "JOURNAL",
    "CREDIT_NOTE",
    "DEBIT_NOTE",
    "STOCK_JOURNAL",
    "PHYSICAL_STOCK",
    "PURCHASE_ORDER",
    "SALES_ORDER",
    "BANK",
    "EXPENSE",
    "INTER_BRANCH",
    "PAYROLL",
    "MANUFACTURING",
  ]),
  voucherSubType: z.string().max(80).optional().default(""),
  status: z.enum(["POSTED", "DRAFT", "CANCELLED", "OPTIONAL"]).optional(),
  postingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  effectiveDate: z
    .string()
    .regex(/^(\d{4}-\d{2}-\d{2})?$/)
    .optional()
    .default(""),
  supplierInvoiceNo: z.string().max(64).optional().default(""),
  supplierInvoiceDate: z
    .string()
    .regex(/^(\d{4}-\d{2}-\d{2})?$/)
    .optional()
    .default(""),
  narration: z.string().max(8000).optional().default(""),
  partyName: z.string().max(300).optional().default(""),
  partyGstin: z.string().max(20).optional().default(""),
  placeOfSupply: z.string().max(80).optional().default(""),
  gstRegistrationType: z.string().max(40).optional().default("Regular"),
  gstTaxUnit: z.string().max(80).optional().default(""),
  taxableAmount: z.number().min(0).default(0),
  gstAmount: z.number().min(0).default(0),
  igstAmount: z.number().min(0).optional().default(0),
  cgstAmount: z.number().min(0).optional().default(0),
  sgstAmount: z.number().min(0).optional().default(0),
  cessAmount: z.number().min(0).optional().default(0),
  roundOffAmount: z.number().optional().default(0),
  tdsAmount: z.number().min(0).default(0),
  tdsSection: z.string().max(12).optional(),
  partyPan: z.string().max(12).optional(),
  paymentTermsDays: z.number().int().min(0).max(365).optional().default(0),
  dueDate: z.string().max(32).optional().default(""),
  voucherPrefix: z.string().max(24).optional(),
  voucherNumber: z.string().max(80).optional(),
  allowDuplicateBillDiffDate: z.boolean().optional().default(false),
  // Customs / Import BOE & Multi-Currency Forex
  isImport: z.boolean().optional().default(false),
  billOfEntryNo: z.string().max(64).optional().default(""),
  billOfEntryDate: z.string().max(20).optional().default(""),
  portCode: z.string().max(24).optional().default(""),
  billOfLadingNo: z.string().max(64).optional().default(""),
  billOfLadingDate: z.string().max(20).optional().default(""),
  countryOfResidence: z.string().max(64).optional().default("India"),
  assessableValue: z.number().min(0).optional().default(0),
  importArchiveId: z.string().uuid().nullable().optional(),
  customsMeta: z
    .object({
      portAddress: z.string().max(300).optional().default(""),
      portOfLoading: z.string().max(120).optional().default(""),
      challanNo: z.string().max(64).optional().default(""),
      boeType: z.string().max(12).optional().default("H"),
      igmNo: z.string().max(40).optional().default(""),
      oocNo: z.string().max(40).optional().default(""),
      oocDate: z.string().max(20).optional().default(""),
      chaName: z.string().max(120).optional().default(""),
      adCode: z.string().max(40).optional().default(""),
      containerNo: z.string().max(120).optional().default(""),
      countryOfOrigin: z.string().max(64).optional().default(""),
      bcdInr: z.number().min(0).optional().default(0),
      swsInr: z.number().min(0).optional().default(0),
      caidcInr: z.number().min(0).optional().default(0),
      fineInr: z.number().min(0).optional().default(0),
      igstInr: z.number().min(0).optional().default(0),
      cbicRate: z.number().min(0).optional().default(0),
    })
    .optional(),
  salesOrderMeta: z
    .object({
      buyerCountry: z.string().max(64).optional().default(""),
      poNo: z.string().max(64).optional().default(""),
      poDate: z.string().max(20).optional().default(""),
      eoNo: z.string().max(64).optional().default(""),
      eoDate: z.string().max(20).optional().default(""),
      deliveryNoteNo: z.string().max(64).optional().default(""),
      deliveryNoteDate: z.string().max(20).optional().default(""),
      dispatchDocNo: z.string().max(64).optional().default(""),
      paymentMode: z.string().max(48).optional().default(""),
      termsOfDelivery: z.string().max(80).optional().default(""),
      destination: z.string().max(120).optional().default(""),
      lrNo: z.string().max(64).optional().default(""),
      lrDate: z.string().max(20).optional().default(""),
      exportTreatment: z.enum(["LUT_ZERO", "WITH_IGST", "SEZWP", "SEZWOP"]).optional(),
      shippingBillNo: z.string().max(64).optional().default(""),
      shippingBillDate: z.string().max(20).optional().default(""),
      portCode: z.string().max(24).optional().default(""),
      portAddress: z.string().max(300).optional().default(""),
      portOfDischarge: z.string().max(120).optional().default(""),
      destinationCountry: z.string().max(64).optional().default(""),
      lutBondNo: z.string().max(64).optional().default(""),
      incoterms: z.string().max(24).optional().default(""),
      vesselFlightNo: z.string().max(80).optional().default(""),
      containerSealNo: z.string().max(120).optional().default(""),
      blAwbNo: z.string().max(64).optional().default(""),
      blAwbDate: z.string().max(20).optional().default(""),
      iecNo: z.string().max(40).optional().default(""),
    })
    .optional(),
  autoCreateMasters: z.boolean().optional().default(true),
  serviceFromDate: z
    .string()
    .regex(/^(\d{4}-\d{2}-\d{2})?$/)
    .optional()
    .default(""),
  serviceToDate: z
    .string()
    .regex(/^(\d{4}-\d{2}-\d{2})?$/)
    .optional()
    .default(""),
  packingList: z
    .object({
      enabled: z.boolean(),
      direction: z.enum(["DISPATCH", "RECEIVE"]),
      remarks: z.string().max(1000).optional().default(""),
      entries: z
        .array(
          z.object({
            id: z.string().max(80),
            invoiceRowId: z.string().max(80).optional(),
            itemName: z.string().max(300).optional().default(""),
            cartonRange: z.string().max(120).optional().default(""),
            locationBin: z.string().max(160).optional().default(""),
            levels: z
              .array(
                z.object({
                  label: z.string().max(60),
                  count: z.number().min(0),
                })
              )
              .min(1)
              .max(10),
            grossWeightKg: z.number().min(0).optional().default(0),
            netWeightKg: z.number().min(0).optional().default(0),
            cbm: z.number().min(0).optional().default(0),
            notes: z.string().max(500).optional().default(""),
          })
        )
        .max(200)
        .default([]),
    })
    .optional(),
  currencyCode: z.string().max(8).optional().default("INR"),
  exchangeRate: z.number().positive().optional().default(1),
  forexAmount: z.number().optional().default(0),
  isRcm: z.boolean().optional().default(false),
  isEligibleForItc: z.boolean().optional().default(true),
  isItcReversed: z.boolean().optional().default(false),
  itcReversalRule: z.string().max(40).optional().default(""),
  originalInvoiceNo: z.string().max(64).optional().default(""),
  originalInvoiceDate: z.string().max(20).optional().default(""),
  cnDnReason: z.string().max(120).optional().default(""),
  shippingBillNo: z.string().max(40).optional().default(""),
  shippingBillDate: z.string().max(20).optional().default(""),
  exportType: z.string().max(24).optional().default(""),
  ecomGstin: z.string().max(20).optional().default(""),
  gstReturnSection: z.string().max(24).optional().default(""),
  // Logistics / E-Way Bill & E-Invoice
  generateEwayBill: z.boolean().optional().default(false),
  ewayBillNo: z.string().max(32).optional().default(""),
  ewayDate: z.string().max(40).optional().default(""),
  ewayValidUntil: z.string().max(40).optional().default(""),
  ewayPartBUpdated: z.boolean().optional().default(false),
  ewayQrPayload: z.string().max(4000).optional().default(""),
  fromPincode: z.string().max(12).optional().default(""),
  toPincode: z.string().max(12).optional().default(""),
  distanceKm: z.number().int().min(0).max(50000).nullable().optional(),
  vehicleNo: z.string().max(32).optional().default(""),
  transporterName: z.string().max(120).optional().default(""),
  transporterId: z.string().max(32).optional().default(""),
  irnNo: z.string().max(100).optional().default(""),
  irnAckNo: z.string().max(40).optional().default(""),
  irnAckDate: z.string().max(40).optional().default(""),
  irnStatus: z.string().max(32).optional().default(""),
  irnSignedQr: z.string().max(250000).optional().default(""),
  payrollEmployee: z
    .object({
      employeeName: z.string().min(1),
      uanNumber: z.string().optional().default(""),
      monthLabel: z.string().min(4),
      grossSalary: z.number().positive(),
    })
    .optional(),
  lines: z.array(journalLineSchema).default([]),
  inventoryLines: z.array(voucherInventoryLineSchema).optional().default([]),
  billAllocations: z.array(billAllocationSchema).optional().default([]),
  bankAllocations: z.array(bankAllocationSchema).optional().default([]),
});

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const entityId = url.searchParams.get("entityId");
  const voucherId = url.searchParams.get("voucherId");

  if (!tenantId || !UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  if (entityId && entityId !== "ALL" && !UUID_RE.test(entityId)) {
    return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const branchEntityId = access.permissions.entityId;
  if (branchEntityId && entityId && entityId !== "ALL" && entityId !== branchEntityId) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }
  const scopedEntityId = branchEntityId || (entityId && entityId !== "ALL" ? entityId : null);

  await ensureErpSchemaReady();

  // Fast live per-entity invoice series predictor (works across all 57k+ vouchers even outside bootstrap's top-250 slice)
  if (url.searchParams.get("nextSeries") === "true" && scopedEntityId) {
    const vTypeParam = (url.searchParams.get("voucherType") || "SALES").toUpperCase();
    const prefixParam = url.searchParams.get("prefix") || (vTypeParam === "SALES" ? "INV" : "PUR");
    const sepRaw = url.searchParams.get("separator");
    const sepParam: "/" | "-" | "" = sepRaw === "/" ? "/" : sepRaw === "" ? "" : "-";
    const startNoParam = Math.max(1, Number(url.searchParams.get("startNumber") || 1) || 1);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(scopedEntityId)) {
      return NextResponse.json({ error: "Invalid entityId" }, { status: 400 });
    }
    const recentRows = await db
      .select({
        voucher_number: vouchers.voucher_number,
        voucher_type: vouchers.voucher_type,
        posting_date: vouchers.posting_date,
      })
      .from(vouchers)
      .where(
        and(
          eq(vouchers.tenant_id, tenantId),
          eq(vouchers.entity_id, scopedEntityId),
          eq(vouchers.voucher_type, vTypeParam),
          ne(vouchers.status, "CANCELLED")
        )
      )
      .orderBy(desc(vouchers.posting_date), desc(vouchers.created_at))
      .limit(80);
    const pred = predictNextInvoiceSeriesNumber({
      vouchers: recentRows,
      voucherType: vTypeParam,
      preferredPrefix: prefixParam,
      separator: sepParam,
      startNumber: startNoParam,
    });
    return NextResponse.json({ ok: true, entityId: scopedEntityId, voucherType: vTypeParam, ...pred });
  }

  // Single-voucher full inspection (drilldown)
  if (voucherId) {
    if (!UUID_RE.test(voucherId)) {
      return NextResponse.json({ error: "Valid voucherId UUID required" }, { status: 400 });
    }
    const [voucher] = await db
      .select()
      .from(vouchers)
      .where(and(eq(vouchers.tenant_id, tenantId), eq(vouchers.id, voucherId)))
      .limit(1);
    if (!voucher) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
    if (branchEntityId && voucher.entity_id !== branchEntityId) {
      return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
    }

    const [jLinesRaw, iLines, bills, banks, attachRows, accRows, archiveRows] = await Promise.all([
      db.select().from(journalLines).where(eq(journalLines.voucher_id, voucher.id)),
      db.select().from(voucherInventoryLines).where(eq(voucherInventoryLines.voucher_id, voucher.id)).orderBy(asc(voucherInventoryLines.line_no)),
      db.select().from(billAllocations).where(eq(billAllocations.voucher_id, voucher.id)),
      db.select().from(bankAllocations).where(eq(bankAllocations.voucher_id, voucher.id)),
      db
        .select({
          id: voucherAttachments.id,
          file_name: voucherAttachments.file_name,
          mime_type: voucherAttachments.mime_type,
          provider: voucherAttachments.provider,
          web_view_link: voucherAttachments.web_view_link,
        })
        .from(voucherAttachments)
        .where(and(eq(voucherAttachments.tenant_id, tenantId), eq(voucherAttachments.voucher_id, voucher.id))),
      db
        .select({ id: chartOfAccounts.id, name: chartOfAccounts.name })
        .from(chartOfAccounts)
        .where(and(eq(chartOfAccounts.tenant_id, tenantId), eq(chartOfAccounts.entity_id, voucher.entity_id))),
      db
        .select({
          id: importDocumentArchives.id,
          payload_jsonb: importDocumentArchives.payload_jsonb,
          extra_unstructured_jsonb: importDocumentArchives.extra_unstructured_jsonb,
        })
        .from(importDocumentArchives)
        .where(and(eq(importDocumentArchives.tenant_id, tenantId), eq(importDocumentArchives.voucher_id, voucher.id)))
        .limit(1),
    ]);
    const accNameMap = new Map(accRows.map((a) => [a.id, a.name]));
    const jLines = jLinesRaw.map((jl) => ({
      ...jl,
      account_name: accNameMap.get(jl.account_id) || jl.description || "",
    }));
    const arch = archiveRows[0];
    const customsMeta =
      arch?.extra_unstructured_jsonb?.customsMeta ||
      (arch?.payload_jsonb && typeof arch.payload_jsonb === "object"
        ? (arch.payload_jsonb as Record<string, unknown>).customsMeta
        : undefined) ||
      null;
    const salesOrderMeta =
      arch?.extra_unstructured_jsonb?.salesOrderMeta ||
      (arch?.payload_jsonb && typeof arch.payload_jsonb === "object"
        ? (arch.payload_jsonb as Record<string, unknown>).salesOrderMeta
        : undefined) ||
      null;

    const icMirrorStatusMap = await computeIcMirrorStatuses(tenantId, [voucher]).catch(() => new Map());

    return NextResponse.json({
      voucher,
      journalLines: jLines,
      inventoryLines: iLines,
      billAllocations: bills,
      bankAllocations: banks,
      attachments: attachRows,
      customsMeta,
      salesOrderMeta,
      ic_mirror_status: icMirrorStatusMap.get(voucher.id) ?? null,
    });
  }

  // Full historical Alt+H drilldown across ALL 20,000+ vouchers & inventory lines
  const historyKind = (url.searchParams.get("historyKind") || "").trim().toUpperCase();
  if (historyKind === "ITEM" || historyKind === "PARTY" || historyKind === "LEDGER") {
    const hName = (url.searchParams.get("historyName") || "").trim();
    const rawHAccountId = (url.searchParams.get("historyAccountId") || "").trim();
    const hAccountId = UUID_RE.test(rawHAccountId) ? rawHAccountId : "";
    if (historyKind === "ITEM" && hName) {
      const cleanLower = hName.toLowerCase();
      const baseCond = [
        eq(voucherInventoryLines.tenant_id, tenantId),
        eq(vouchers.status, "POSTED"),
      ];
      if (scopedEntityId) baseCond.push(eq(voucherInventoryLines.entity_id, scopedEntityId));
      let invHist = await db
        .select({
          lineId: voucherInventoryLines.id,
          voucherId: vouchers.id,
          voucherNo: vouchers.voucher_number,
          voucherType: vouchers.voucher_type,
          postingDate: vouchers.posting_date,
          partyName: vouchers.party_name,
          itemName: voucherInventoryLines.item_name,
          qty: voucherInventoryLines.qty,
          unitCode: voucherInventoryLines.unit_code,
          altQty: voucherInventoryLines.alt_qty,
          altUnitCode: voucherInventoryLines.alt_unit_code,
          rate: voucherInventoryLines.rate,
          rateUnitCode: voucherInventoryLines.rate_unit_code,
          discountPct: voucherInventoryLines.discount_pct,
          taxableAmount: voucherInventoryLines.taxable_amount,
          currencyCode: vouchers.currency_code,
          exchangeRate: vouchers.exchange_rate,
          forexAmount: voucherInventoryLines.forex_amount,
          gstRate: voucherInventoryLines.gst_rate,
          hsnCode: voucherInventoryLines.hsn_code,
        })
        .from(voucherInventoryLines)
        .innerJoin(vouchers, eq(voucherInventoryLines.voucher_id, vouchers.id))
        .where(and(...baseCond, sql`lower(trim(${voucherInventoryLines.item_name})) = ${cleanLower}`))
        .orderBy(desc(vouchers.posting_date), desc(vouchers.created_at))
        .limit(250);

      if (invHist.length === 0) {
        invHist = await db
          .select({
            lineId: voucherInventoryLines.id,
            voucherId: vouchers.id,
            voucherNo: vouchers.voucher_number,
            voucherType: vouchers.voucher_type,
            postingDate: vouchers.posting_date,
            partyName: vouchers.party_name,
            itemName: voucherInventoryLines.item_name,
            qty: voucherInventoryLines.qty,
            unitCode: voucherInventoryLines.unit_code,
            altQty: voucherInventoryLines.alt_qty,
            altUnitCode: voucherInventoryLines.alt_unit_code,
            rate: voucherInventoryLines.rate,
            rateUnitCode: voucherInventoryLines.rate_unit_code,
            discountPct: voucherInventoryLines.discount_pct,
            taxableAmount: voucherInventoryLines.taxable_amount,
            currencyCode: vouchers.currency_code,
            exchangeRate: vouchers.exchange_rate,
            forexAmount: voucherInventoryLines.forex_amount,
            gstRate: voucherInventoryLines.gst_rate,
            hsnCode: voucherInventoryLines.hsn_code,
          })
          .from(voucherInventoryLines)
          .innerJoin(vouchers, eq(voucherInventoryLines.voucher_id, vouchers.id))
          .where(and(...baseCond, ilike(voucherInventoryLines.item_name, `%${hName}%`)))
          .orderBy(desc(vouchers.posting_date), desc(vouchers.created_at))
          .limit(250);
      }

      const masterMatches = await db
        .select({
          id: inventoryItems.id,
          entity_id: inventoryItems.entity_id,
          name: inventoryItems.name,
          sku: inventoryItems.sku,
          unit: inventoryItems.unit,
          qty_on_hand: inventoryItems.qty_on_hand,
          avg_cost: inventoryItems.avg_cost,
          hsn_code: inventoryItems.hsn_code,
          gst_rate: inventoryItems.gst_rate,
          stock_category_name: inventoryItems.stock_category_name,
          stock_group_name: inventoryItems.stock_group_name,
        })
        .from(inventoryItems)
        .where(
          and(
            eq(inventoryItems.tenant_id, tenantId),
            ...(access.permissions.entityId ? [eq(inventoryItems.entity_id, access.permissions.entityId)] : []),
            sql`lower(trim(${inventoryItems.name})) = ${cleanLower}`
          )
        )
        .limit(40);

      // Cross-company Stock Availability for exact item + related HSN / Category / Group (honors branch restriction if any)
      const entRows = await db
        .select({ id: entities.id, name: entities.name, company_code: entities.company_code })
        .from(entities)
        .where(
          access.permissions.entityId
            ? and(eq(entities.tenant_id, tenantId), eq(entities.id, access.permissions.entityId))
            : eq(entities.tenant_id, tenantId)
        );
      const entLookup = new Map(entRows.map((e) => [e.id, e]));

      const rawParamHsn = (url.searchParams.get("hsnCode") || "").replace(/\D/g, "");
      const targetHsn = String(masterMatches[0]?.hsn_code || invHist[0]?.hsnCode || rawParamHsn || "").replace(/\D/g, "");
      const targetHsn4 = targetHsn.slice(0, 4);
      const targetCatRaw = String(masterMatches[0]?.stock_category_name || "").trim();
      const targetCat = targetCatRaw && targetCatRaw.toLowerCase() !== "primary" ? targetCatRaw.toLowerCase() : "";
      const targetGrpRaw = String(masterMatches[0]?.stock_group_name || "").trim();
      const targetGrp = targetGrpRaw && targetGrpRaw.toLowerCase() !== "primary" ? targetGrpRaw.toLowerCase() : "";

      const relOrConds = [sql`lower(trim(${inventoryItems.name})) = ${cleanLower}`];
      if (targetHsn4.length >= 4) {
        relOrConds.push(sql`regexp_replace(coalesce(${inventoryItems.hsn_code},''), '[^0-9]', '', 'g') LIKE ${targetHsn4 + "%"}`);
      }
      if (targetCat) {
        relOrConds.push(sql`lower(trim(coalesce(${inventoryItems.stock_category_name},''))) = ${targetCat}`);
      }
      if (targetGrp) {
        relOrConds.push(sql`lower(trim(coalesce(${inventoryItems.stock_group_name},''))) = ${targetGrp}`);
      }

      const relRows = await db
        .select({
          id: inventoryItems.id,
          entity_id: inventoryItems.entity_id,
          name: inventoryItems.name,
          sku: inventoryItems.sku,
          hsn_code: inventoryItems.hsn_code,
          stock_category_name: inventoryItems.stock_category_name,
          stock_group_name: inventoryItems.stock_group_name,
          unit: inventoryItems.unit,
          qty_on_hand: inventoryItems.qty_on_hand,
          avg_cost: inventoryItems.avg_cost,
          gst_rate: inventoryItems.gst_rate,
        })
        .from(inventoryItems)
        .where(
          and(
            eq(inventoryItems.tenant_id, tenantId),
            ...(access.permissions.entityId ? [eq(inventoryItems.entity_id, access.permissions.entityId)] : []),
            or(...relOrConds)
          )
        )
        .limit(250);

      const stockItems = relRows
        .map((it) => {
          const itHsnDigits = String(it.hsn_code || "").replace(/\D/g, "");
          const itCat = String(it.stock_category_name || "").trim().toLowerCase();
          const itGrp = String(it.stock_group_name || "").trim().toLowerCase();
          const matchKind: "EXACT_ITEM" | "SAME_HSN" | "SAME_CATEGORY" | "SAME_GROUP" =
            it.name.trim().toLowerCase() === cleanLower
              ? "EXACT_ITEM"
              : targetHsn4.length >= 4 && itHsnDigits.startsWith(targetHsn4)
                ? "SAME_HSN"
                : targetCat && itCat === targetCat
                  ? "SAME_CATEGORY"
                  : "SAME_GROUP";
          const ent = entLookup.get(it.entity_id);
          return {
            id: it.id,
            entity_id: it.entity_id,
            entity_name: ent?.name || "Company",
            company_code: ent?.company_code || "",
            name: it.name,
            sku: it.sku || "",
            hsn_code: it.hsn_code || "",
            stock_category_name: it.stock_category_name || "",
            stock_group_name: it.stock_group_name || "",
            unit: it.unit || "PCS",
            qty_on_hand: Number(it.qty_on_hand || 0),
            avg_cost: Number(it.avg_cost || 0),
            gst_rate: Number(it.gst_rate || 0),
            match_kind: matchKind,
          };
        })
        .sort((a, b) => {
          const rank = { EXACT_ITEM: 0, SAME_HSN: 1, SAME_CATEGORY: 2, SAME_GROUP: 3 };
          if (rank[a.match_kind] !== rank[b.match_kind]) return rank[a.match_kind] - rank[b.match_kind];
          if ((a.qty_on_hand > 0) !== (b.qty_on_hand > 0)) return a.qty_on_hand > 0 ? -1 : 1;
          return b.qty_on_hand - a.qty_on_hand || a.entity_name.localeCompare(b.entity_name);
        });

      const exactIds = masterMatches.map((m) => m.id);
      let godownBreakdown: Array<{ item_id: string; entity_name: string; godown_name: string; net_qty: number }> = [];
      if (exactIds.length > 0) {
        const gRes = await db
          .execute(
            sql`SELECT im.item_id, im.entity_id, COALESCE(NULLIF(TRIM(im.godown_name),''),'Main Location') AS godown_name,
                       SUM(CASE WHEN im.movement_type IN ('INWARD','TRANSFER_IN','PHYSICAL_ADJUST') THEN im.qty ELSE -im.qty END)::float8 AS net_qty
                FROM inventory_movements im
                WHERE im.tenant_id = ${tenantId}::uuid
                  AND im.item_id IN (${sql.join(exactIds.map((id) => sql`${id}::uuid`), sql`, `)})
                GROUP BY im.item_id, im.entity_id, 3
                ORDER BY net_qty DESC
                LIMIT 60`
          )
          .catch(() => ({ rows: [] }));
        const gRows = Array.isArray(gRes) ? gRes : (gRes as { rows?: Array<Record<string, unknown>> })?.rows ?? [];
        godownBreakdown = gRows.map((g) => ({
          item_id: String(g.item_id || ""),
          entity_name: entLookup.get(String(g.entity_id || ""))?.name || "Company",
          godown_name: String(g.godown_name || "Main Location"),
          net_qty: Number(Number(g.net_qty || 0).toFixed(4)),
        }));
      }

      return NextResponse.json({
        historyKind: "ITEM",
        historyName: hName,
        entries: invHist,
        masterMatches,
        stockAvailability: {
          targetHsn,
          targetHsn4,
          targetCategory: targetCatRaw,
          targetGroup: targetGrpRaw,
          items: stockItems,
          godownBreakdown,
        },
      });
    }

    const buildCrossCompanyBalances = async (opts: {
      targetName: string;
      knownGstin?: string;
    }) => {
      const entRows = await db
        .select({ id: entities.id, name: entities.name, company_code: entities.company_code, gstin: entities.gstin })
        .from(entities)
        .where(
          access.permissions.entityId
            ? and(eq(entities.tenant_id, tenantId), eq(entities.id, access.permissions.entityId))
            : eq(entities.tenant_id, tenantId)
        );
      const entLookup = new Map(entRows.map((e) => [e.id, e]));
      const cleanNm = opts.targetName.trim().toLowerCase();
      let targetGstin = String(opts.knownGstin || "").toUpperCase().trim();
      let targetPan = targetGstin.length >= 12 ? targetGstin.slice(2, 12) : "";

      if (!targetGstin && cleanNm) {
        const pSeed = await db
          .select({ gstin: partyProfiles.gstin, pan: partyProfiles.pan })
          .from(partyProfiles)
          .where(
            and(
              eq(partyProfiles.tenant_id, tenantId),
              sql`lower(trim(${partyProfiles.name})) = ${cleanNm}`
            )
          )
          .limit(5);
        for (const ps of pSeed) {
          const g = String(ps.gstin || "").toUpperCase().trim();
          const p = String(ps.pan || "").toUpperCase().trim();
          if (g.length === 15 && !targetGstin) targetGstin = g;
          if (p.length === 10 && !targetPan) targetPan = p;
        }
        if (!targetPan && targetGstin.length >= 12) targetPan = targetGstin.slice(2, 12);
      }

      // Match party profiles across ALL authorized companies by GSTIN / PAN / Name
      const matchPartyNames = new Set<string>([cleanNm]);
      const matchBasisByEntityName = new Map<string, "GSTIN" | "PAN" | "NAME">();
      if (targetGstin.length === 15 || targetPan.length === 10 || cleanNm) {
        const pOr = [sql`lower(trim(${partyProfiles.name})) = ${cleanNm}`];
        if (targetGstin.length === 15) pOr.push(sql`upper(trim(coalesce(${partyProfiles.gstin},''))) = ${targetGstin}`);
        if (targetPan.length === 10) {
          pOr.push(sql`upper(trim(coalesce(${partyProfiles.pan},''))) = ${targetPan}`);
          pOr.push(sql`substring(upper(trim(coalesce(${partyProfiles.gstin},''))) from 3 for 10) = ${targetPan}`);
        }
        const matchedParties = await db
          .select({
            entity_id: partyProfiles.entity_id,
            name: partyProfiles.name,
            gstin: partyProfiles.gstin,
            pan: partyProfiles.pan,
          })
          .from(partyProfiles)
          .where(
            and(
              eq(partyProfiles.tenant_id, tenantId),
              ...(access.permissions.entityId ? [eq(partyProfiles.entity_id, access.permissions.entityId)] : []),
              or(...pOr)
            )
          )
          .limit(100);
        for (const mp of matchedParties) {
          const nmLow = mp.name.trim().toLowerCase();
          if (nmLow) matchPartyNames.add(nmLow);
          const g = String(mp.gstin || "").toUpperCase().trim();
          const p = String(mp.pan || "").toUpperCase().trim();
          const basis: "GSTIN" | "PAN" | "NAME" =
            targetGstin.length === 15 && g === targetGstin
              ? "GSTIN"
              : targetPan.length === 10 && (p === targetPan || (g.length >= 12 && g.slice(2, 12) === targetPan))
                ? "PAN"
                : "NAME";
          const key = `${mp.entity_id}:${nmLow}`;
          const prev = matchBasisByEntityName.get(key);
          if (!prev || basis === "GSTIN" || (basis === "PAN" && prev === "NAME")) {
            matchBasisByEntityName.set(key, basis);
          }
        }
      }

      const nameArr = Array.from(matchPartyNames).filter(Boolean).slice(0, 60);
      if (nameArr.length === 0) {
        return { targetGstin, targetPan, totalDr: 0, totalCr: 0, netBalance: 0, netType: "DR" as const, items: [] };
      }

      const balRes = await db
        .execute(
          sql`SELECT c.id AS account_id,
                     c.entity_id,
                     c.name AS ledger_name,
                     COALESCE(c.opening_balance, 0)::float8 AS opening_balance,
                     COALESCE(NULLIF(UPPER(TRIM(c.opening_balance_type)), ''), 'DR') AS opening_type,
                     COUNT(DISTINCT v.id)::int AS txn_count,
                     COALESCE(SUM(jl.debit), 0)::float8 AS total_dr,
                     COALESCE(SUM(jl.credit), 0)::float8 AS total_cr,
                     MAX(v.posting_date) AS last_posting_date
              FROM chart_of_accounts c
              LEFT JOIN journal_lines jl ON jl.account_id = c.id AND jl.tenant_id = c.tenant_id
              LEFT JOIN vouchers v ON v.id = jl.voucher_id AND v.status = 'POSTED'
              WHERE c.tenant_id = ${tenantId}::uuid
                ${access.permissions.entityId ? sql`AND c.entity_id = ${access.permissions.entityId}::uuid` : sql``}
                AND (
                  LOWER(TRIM(c.name)) IN (${sql.join(nameArr.map((n) => sql`${n}`), sql`, `)})
                  OR LOWER(TRIM(COALESCE(c.tally_original_name, ''))) IN (${sql.join(nameArr.map((n) => sql`${n}`), sql`, `)})
                )
              GROUP BY c.id, c.entity_id, c.name, c.opening_balance, c.opening_balance_type
              ORDER BY c.entity_id, c.name`
        )
        .catch(() => ({ rows: [] }));

      const bRows = Array.isArray(balRes) ? balRes : (balRes as { rows?: Array<Record<string, unknown>> })?.rows ?? [];
      let grandDr = 0;
      let grandCr = 0;
      const items = bRows
        .map((r) => {
          const eid = String(r.entity_id || "");
          const ent = entLookup.get(eid);
          const lName = String(r.ledger_name || "");
          const opAmt = Number(r.opening_balance || 0);
          const opType = String(r.opening_type || "DR").toUpperCase() === "CR" ? "CR" : "DR";
          const opSigned = opType === "CR" ? -opAmt : opAmt;
          const dr = Number(r.total_dr || 0);
          const cr = Number(r.total_cr || 0);
          const netSigned = Number((opSigned + dr - cr).toFixed(2));
          grandDr += dr + (opType === "DR" ? opAmt : 0);
          grandCr += cr + (opType === "CR" ? opAmt : 0);
          return {
            account_id: String(r.account_id || ""),
            entity_id: eid,
            entity_name: ent?.name || "Consolidated / Master",
            company_code: ent?.company_code || "",
            ledger_name: lName,
            match_basis: matchBasisByEntityName.get(`${eid}:${lName.trim().toLowerCase()}`) || "NAME",
            opening_balance: Number(opAmt.toFixed(2)),
            opening_type: opType,
            txn_count: Number(r.txn_count || 0),
            total_dr: Number(dr.toFixed(2)),
            total_cr: Number(cr.toFixed(2)),
            net_balance: Number(Math.abs(netSigned).toFixed(2)),
            net_type: (netSigned >= 0 ? "DR" : "CR") as "DR" | "CR",
            net_signed: netSigned,
            last_posting_date: r.last_posting_date ? String(r.last_posting_date) : "",
          };
        })
        .sort((a, b) => b.net_balance - a.net_balance || a.entity_name.localeCompare(b.entity_name));

      const netTotalSigned = Number((grandDr - grandCr).toFixed(2));
      return {
        targetGstin,
        targetPan,
        totalDr: Number(grandDr.toFixed(2)),
        totalCr: Number(grandCr.toFixed(2)),
        netBalance: Number(Math.abs(netTotalSigned).toFixed(2)),
        netType: (netTotalSigned >= 0 ? "DR" : "CR") as "DR" | "CR",
        items,
      };
    };

    if (historyKind === "PARTY" && hName) {
      const hFrom = (url.searchParams.get("fromDate") || "").trim();
      const hTo = (url.searchParams.get("toDate") || "").trim();
      const hLimit = Math.min(250000, Math.max(100, Number(url.searchParams.get("limit") || "250000") || 250000));
      const partyCond = [
        eq(vouchers.tenant_id, tenantId),
        eq(vouchers.status, "POSTED"),
        sql`lower(trim(${vouchers.party_name})) = ${hName.toLowerCase()}`,
      ];
      if (scopedEntityId) partyCond.push(eq(vouchers.entity_id, scopedEntityId));
      if (/^\d{4}-\d{2}-\d{2}$/.test(hFrom)) partyCond.push(sql`${vouchers.posting_date} >= ${hFrom}`);
      if (/^\d{4}-\d{2}-\d{2}$/.test(hTo)) partyCond.push(sql`${vouchers.posting_date} <= ${hTo}`);
      const pRows = await db
        .select({
          id: vouchers.id,
          voucherId: vouchers.id,
          entityId: vouchers.entity_id,
          voucherNo: vouchers.voucher_number,
          voucherType: vouchers.voucher_type,
          postingDate: vouchers.posting_date,
          partyName: vouchers.party_name,
          partyGstin: vouchers.party_gstin,
          currencyCode: vouchers.currency_code,
          exchangeRate: vouchers.exchange_rate,
          forexAmount: vouchers.forex_amount,
          taxableAmount: vouchers.taxable_amount,
          gstAmount: vouchers.gst_amount,
          totalAmount: vouchers.total_amount,
          billOfEntryNo: vouchers.bill_of_entry_no,
          voucherSubType: vouchers.voucher_sub_type,
          gstReconStatus: vouchers.gst_recon_status,
          gstFilingStatus: vouchers.gst_filing_status,
          narration: vouchers.narration,
        })
        .from(vouchers)
        .where(and(...partyCond))
        .orderBy(desc(vouchers.posting_date), desc(vouchers.created_at))
        .limit(hLimit);

      // Attach exact Dr/Cr from the party's matched GL journal lines so JOURNAL/mixed vouchers never misclassify polarity
      const voucherIds = pRows.map((r) => r.voucherId);
      const glSums = new Map<string, { dr: number; cr: number; hasLine: boolean }>();
      if (voucherIds.length > 0) {
        const lowerName = hName.toLowerCase();
        const jlCond = [
          eq(journalLines.tenant_id, tenantId),
          inArray(journalLines.voucher_id, voucherIds),
          hAccountId
            ? eq(journalLines.account_id, hAccountId)
            : or(
                sql`lower(trim(${chartOfAccounts.name})) = ${lowerName}`,
                sql`lower(trim(${chartOfAccounts.tally_original_name})) = ${lowerName}`
              ),
        ];
        const matchedLines = await db
          .select({
            voucherId: journalLines.voucher_id,
            debit: journalLines.debit,
            credit: journalLines.credit,
          })
          .from(journalLines)
          .innerJoin(chartOfAccounts, eq(journalLines.account_id, chartOfAccounts.id))
          .where(and(...jlCond));
        for (const ml of matchedLines) {
          const prev = glSums.get(ml.voucherId) ?? { dr: 0, cr: 0, hasLine: false };
          prev.dr += Number(ml.debit || 0);
          prev.cr += Number(ml.credit || 0);
          prev.hasLine = true;
          glSums.set(ml.voucherId, prev);
        }
      }

      const enriched = pRows.map((r) => {
        const gs = glSums.get(r.voucherId);
        return {
          ...r,
          debit: gs?.hasLine ? gs.dr.toFixed(2) : "0.00",
          credit: gs?.hasLine ? gs.cr.toFixed(2) : "0.00",
          hasLedgerLine: Boolean(gs?.hasLine),
          description: r.narration || "",
        };
      });

      const knownGstin = pRows.find((r) => r.partyGstin && r.partyGstin.trim().length === 15)?.partyGstin || "";
      const companyBalances = await buildCrossCompanyBalances({ targetName: hName, knownGstin });

      return NextResponse.json({
        historyKind: "PARTY",
        historyName: hName,
        entries: enriched,
        companyBalances,
      });
    }

    if (historyKind === "LEDGER" && hAccountId) {
      if (!UUID_RE.test(hAccountId)) {
        return NextResponse.json({ error: "Valid historyAccountId UUID required" }, { status: 400 });
      }
      const hFrom = (url.searchParams.get("fromDate") || "").trim();
      const hTo = (url.searchParams.get("toDate") || "").trim();
      const hLimit = Math.min(250000, Math.max(100, Number(url.searchParams.get("limit") || "250000") || 250000));
      const jCond = [
        eq(journalLines.tenant_id, tenantId),
        eq(journalLines.account_id, hAccountId),
        eq(vouchers.status, "POSTED"),
      ];
      if (scopedEntityId) jCond.push(eq(journalLines.entity_id, scopedEntityId));
      if (/^\d{4}-\d{2}-\d{2}$/.test(hFrom)) jCond.push(sql`${vouchers.posting_date} >= ${hFrom}`);
      if (/^\d{4}-\d{2}-\d{2}$/.test(hTo)) jCond.push(sql`${vouchers.posting_date} <= ${hTo}`);
      const lRows = await db
        .select({
          id: journalLines.id,
          voucherId: vouchers.id,
          entityId: vouchers.entity_id,
          voucherNo: vouchers.voucher_number,
          voucherType: vouchers.voucher_type,
          postingDate: vouchers.posting_date,
          partyName: vouchers.party_name,
          currencyCode: vouchers.currency_code,
          exchangeRate: vouchers.exchange_rate,
          forexAmount: journalLines.forex_amount,
          debit: journalLines.debit,
          credit: journalLines.credit,
          voucherSubType: vouchers.voucher_sub_type,
          gstReconStatus: vouchers.gst_recon_status,
          gstFilingStatus: vouchers.gst_filing_status,
          note: journalLines.description,
        })
        .from(journalLines)
        .innerJoin(vouchers, eq(journalLines.voucher_id, vouchers.id))
        .where(and(...jCond))
        .orderBy(desc(vouchers.posting_date), desc(vouchers.created_at))
        .limit(hLimit);

      const companyBalances = hName
        ? await buildCrossCompanyBalances({ targetName: hName })
        : undefined;

      return NextResponse.json({
        historyKind: "LEDGER",
        historyName: hName,
        entries: lRows,
        companyBalances,
      });
    }
  }

  // Read-only live Duplicate Purchase / Import BOE pre-check endpoint
  if (url.searchParams.get("checkDup") === "1" && scopedEntityId) {
    const chkType = (url.searchParams.get("voucherType") || "PURCHASE").toUpperCase();
    const chkPostDt = (url.searchParams.get("postingDate") || new Date().toISOString().slice(0, 10)).slice(0, 10);
    const chkDtObj = new Date(`${chkPostDt}T00:00:00Z`);
    const chkFyStartYr = Number.isNaN(chkDtObj.getTime()) ? 2026 : chkDtObj.getUTCMonth() >= 3 ? chkDtObj.getUTCFullYear() : chkDtObj.getUTCFullYear() - 1;
    const chkPeers = await db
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
      .where(
        and(
          eq(vouchers.tenant_id, tenantId),
          eq(vouchers.entity_id, scopedEntityId),
          ne(vouchers.status, "CANCELLED"),
          gte(vouchers.posting_date, `${chkFyStartYr}-04-01`),
          lte(vouchers.posting_date, `${chkFyStartYr + 1}-03-31`)
        )
      );
    const verdict = evaluateDuplicatePurchaseRisk(
      {
        voucherType: chkType,
        partyName: url.searchParams.get("partyName") || "",
        partyGstin: url.searchParams.get("partyGstin") || "",
        supplierInvoiceNo: url.searchParams.get("supplierInvoiceNo") || "",
        supplierInvoiceDate: url.searchParams.get("supplierInvoiceDate") || "",
        postingDate: chkPostDt,
        grandTotal: Number(url.searchParams.get("grandTotal") || 0),
        isImport: url.searchParams.get("isImport") === "1",
        billOfEntryNo: url.searchParams.get("billOfEntryNo") || "",
        billOfEntryDate: url.searchParams.get("billOfEntryDate") || "",
        portCode: url.searchParams.get("portCode") || "",
        billOfLadingNo: url.searchParams.get("billOfLadingNo") || "",
        excludeVoucherId: url.searchParams.get("excludeVoucherId") || undefined,
      },
      chkPeers
    );
    return NextResponse.json({ ok: true, ...verdict });
  }

  // Server-side paginated register list (supports 20,000+ vouchers)
  const voucherType = (url.searchParams.get("voucherType") || "").trim().toUpperCase();
  const voucherSubType = (url.searchParams.get("voucherSubType") || "").trim();
  const subFilter = (url.searchParams.get("subFilter") || "").trim().toUpperCase();
  const status = (url.searchParams.get("status") || "").trim().toUpperCase();
  const from = (url.searchParams.get("from") || "").trim();
  const to = (url.searchParams.get("to") || "").trim();
  const search = (url.searchParams.get("search") || "").trim();
  const page = Math.max(1, Number(url.searchParams.get("page") || "1") || 1);
  const limit = Math.min(100000, Math.max(1, Number(url.searchParams.get("limit") || "50") || 50));

  const conditions = [eq(vouchers.tenant_id, tenantId)];
  if (scopedEntityId) conditions.push(eq(vouchers.entity_id, scopedEntityId));
  if (voucherType && voucherType !== "ALL") {
    conditions.push(eq(vouchers.voucher_type, voucherType));
  }
  if (voucherSubType && voucherSubType !== "ALL") {
    conditions.push(eq(vouchers.voucher_sub_type, voucherSubType));
  }
  if (status && status !== "ALL") {
    conditions.push(eq(vouchers.status, status));
  }
  if (subFilter === "IMPORT_BOE") {
    const boeCond = or(eq(vouchers.is_import, true), ne(vouchers.bill_of_entry_no, ""));
    if (boeCond) conditions.push(boeCond);
  } else if (subFilter === "LOCAL_B2B") {
    conditions.push(eq(vouchers.is_import, false), ne(vouchers.party_gstin, ""));
  } else if (subFilter === "UNREGISTERED") {
    conditions.push(eq(vouchers.party_gstin, ""));
  } else if (subFilter === "GST_JOURNAL") {
    conditions.push(ilike(vouchers.voucher_sub_type, "%GST%"));
  } else if (subFilter === "TDS_JOURNAL") {
    const tdsCond = or(ilike(vouchers.voucher_sub_type, "%TDS%"), sql`${vouchers.tds_amount} > 0`);
    if (tdsCond) conditions.push(tdsCond);
  } else if (subFilter === "CANCELLED") {
    conditions.push(inArray(vouchers.status, ["CANCELLED", "OPTIONAL"]));
  }
  if (from && /^\d{4}-\d{2}-\d{2}$/.test(from)) {
    conditions.push(gte(vouchers.posting_date, from));
  }
  if (to && /^\d{4}-\d{2}-\d{2}$/.test(to)) {
    conditions.push(lte(vouchers.posting_date, to));
  }
  if (search) {
    const qLower = search.toLowerCase();
    const pattern = `%${search}%`;
    const qCompact = qLower.replace(/[^a-z0-9]+/g, "");
    const qCompactLike = qCompact.length >= 2 ? `%${qCompact}%` : pattern;
    const qToks = qLower
      .split(/[^a-z0-9]+/)
      .map((t) => t.trim())
      .filter((t) => t.length >= 3)
      .slice(0, 4);
    const partyPhoneticCond =
      qToks.length > 0
        ? sql.join(
            qToks.map((tok) => {
              const maxDist = tok.length >= 6 ? 2 : 1;
              const tokLike = `%${tok}%`;
              const isAlpha = /[a-z]/.test(tok);
              const wordCond = isAlpha
                ? sql`(_w LIKE ${tokLike} OR (length(_w) >= 3 AND dmetaphone(_w) <> '' AND dmetaphone(_w) = dmetaphone(${tok})) OR (abs(length(_w) - ${tok.length}) <= ${maxDist} AND levenshtein(left(_w, 24), left(${tok}, 24)) <= ${maxDist}))`
                : sql`(_w LIKE ${tokLike} OR (abs(length(_w) - ${tok.length}) <= ${maxDist} AND levenshtein(left(_w, 24), left(${tok}, 24)) <= ${maxDist}))`;
              return sql`EXISTS (SELECT 1 FROM unnest(regexp_split_to_array(lower(COALESCE(${vouchers.party_name}, '')), '[^a-z0-9]+')) AS _w WHERE length(_w) >= 2 AND ${wordCond})`;
            }),
            sql` OR `
          )
        : null;
    const itemPhoneticCond =
      qToks.length > 0
        ? sql.join(
            qToks.map((tok) => {
              const maxDist = tok.length >= 6 ? 2 : 1;
              const tokLike = `%${tok}%`;
              const isAlpha = /[a-z]/.test(tok);
              const wordCond = isAlpha
                ? sql`(_w LIKE ${tokLike} OR (length(_w) >= 3 AND dmetaphone(_w) <> '' AND dmetaphone(_w) = dmetaphone(${tok})) OR (abs(length(_w) - ${tok.length}) <= ${maxDist} AND levenshtein(left(_w, 24), left(${tok}, 24)) <= ${maxDist}))`
                : sql`(_w LIKE ${tokLike} OR (abs(length(_w) - ${tok.length}) <= ${maxDist} AND levenshtein(left(_w, 24), left(${tok}, 24)) <= ${maxDist}))`;
              return sql`EXISTS (SELECT 1 FROM unnest(regexp_split_to_array(lower(COALESCE(vil.item_name, '')), '[^a-z0-9]+')) AS _w WHERE length(_w) >= 2 AND ${wordCond})`;
            }),
            sql` OR `
          )
        : null;
    const searchCond = or(
      ilike(vouchers.voucher_number, pattern),
      ilike(vouchers.party_name, pattern),
      ilike(vouchers.party_gstin, pattern),
      ilike(vouchers.supplier_invoice_no, pattern),
      ilike(vouchers.narration, pattern),
      ilike(vouchers.bill_of_entry_no, pattern),
      ilike(vouchers.bill_of_lading_no, pattern),
      ilike(vouchers.port_code, pattern),
      ilike(vouchers.eway_bill_no, pattern),
      ilike(vouchers.irn_no, pattern),
      ilike(vouchers.vehicle_no, pattern),
      ilike(vouchers.posting_date, pattern),
      sql`COALESCE(${vouchers.total_amount}::text, '') ILIKE ${pattern}`,
      sql`COALESCE(${vouchers.taxable_amount}::text, '') ILIKE ${pattern}`,
      sql`COALESCE(${vouchers.gst_amount}::text, '') ILIKE ${pattern}`,
      sql`(${qCompact.length >= 2} AND regexp_replace(lower(COALESCE(${vouchers.party_name}, '')), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})`,
      sql`(${qCompact.length >= 2} AND regexp_replace(lower(COALESCE(${vouchers.voucher_number}, '')), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})`,
      sql`(${qCompact.length >= 2} AND regexp_replace(lower(COALESCE(${vouchers.supplier_invoice_no}, '')), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})`,
      sql`(${qCompact.length >= 2} AND regexp_replace(lower(COALESCE(${vouchers.bill_of_entry_no}, '')), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})`,
      sql`COALESCE(${vouchers.party_name}, '') % ${qLower}`,
      sql`(${qLower.length >= 2} AND word_similarity(${qLower}, lower(COALESCE(${vouchers.party_name}, ''))) >= 0.28)`,
      partyPhoneticCond ?? undefined,
      sql`EXISTS (
        SELECT 1 FROM voucher_inventory_lines vil
        WHERE vil.voucher_id = ${vouchers.id}
          AND (
            COALESCE(vil.item_name, '') ILIKE ${pattern}
            OR COALESCE(vil.hsn_code, '') ILIKE ${pattern}
            OR (${qCompact.length >= 2} AND regexp_replace(lower(COALESCE(vil.item_name, '')), '[^a-z0-9]+', '', 'g') LIKE ${qCompactLike})
            OR COALESCE(vil.item_name, '') % ${qLower}
            OR (${qLower.length >= 2} AND word_similarity(${qLower}, lower(COALESCE(vil.item_name, ''))) >= 0.28)
            ${itemPhoneticCond ? sql`OR (${itemPhoneticCond})` : sql``}
          )
      )`
    );
    if (searchCond) conditions.push(searchCond);
  }

  const whereClause = and(...conditions);
  const monthExpr = sql<string>`left(${vouchers.posting_date}, 7)`;
  const [[agg], rows, monthlyRows] = await Promise.all([
    db
      .select({
        totalCount: sql<number>`count(*)::int`,
        postedTotal: sql<string>`coalesce(sum(CASE WHEN ${vouchers.status} = 'POSTED' THEN ${vouchers.total_amount} ELSE 0 END), 0)::text`,
        taxableTotal: sql<string>`coalesce(sum(CASE WHEN ${vouchers.status} = 'POSTED' THEN ${vouchers.taxable_amount} ELSE 0 END), 0)::text`,
        gstTotal: sql<string>`coalesce(sum(CASE WHEN ${vouchers.status} = 'POSTED' THEN ${vouchers.gst_amount} ELSE 0 END), 0)::text`,
        igstTotal: sql<string>`coalesce(sum(CASE WHEN ${vouchers.status} = 'POSTED' THEN ${vouchers.igst_amount} ELSE 0 END), 0)::text`,
        cgstTotal: sql<string>`coalesce(sum(CASE WHEN ${vouchers.status} = 'POSTED' THEN ${vouchers.cgst_amount} ELSE 0 END), 0)::text`,
        sgstTotal: sql<string>`coalesce(sum(CASE WHEN ${vouchers.status} = 'POSTED' THEN ${vouchers.sgst_amount} ELSE 0 END), 0)::text`,
        tdsTotal: sql<string>`coalesce(sum(CASE WHEN ${vouchers.status} = 'POSTED' THEN ${vouchers.tds_amount} ELSE 0 END), 0)::text`,
        cancelledCount: sql<number>`count(*) FILTER (WHERE ${vouchers.status} IN ('CANCELLED', 'OPTIONAL'))::int`,
        forexCount: sql<number>`count(*) FILTER (WHERE ${vouchers.currency_code} <> 'INR' AND ${vouchers.currency_code} <> '')::int`,
        importBoeCount: sql<number>`count(*) FILTER (WHERE ${vouchers.is_import} = true OR ${vouchers.bill_of_entry_no} <> '')::int`,
      })
      .from(vouchers)
      .where(whereClause),
    db
      .select()
      .from(vouchers)
      .where(whereClause)
      .orderBy(desc(vouchers.posting_date), desc(vouchers.created_at))
      .limit(limit)
      .offset((page - 1) * limit),
    db
      .select({
        monthKey: monthExpr,
        count: sql<number>`count(*)::int`,
        taxable: sql<string>`coalesce(sum(CASE WHEN ${vouchers.status} = 'POSTED' THEN ${vouchers.taxable_amount} ELSE 0 END), 0)::text`,
        gst: sql<string>`coalesce(sum(CASE WHEN ${vouchers.status} = 'POSTED' THEN ${vouchers.gst_amount} ELSE 0 END), 0)::text`,
        tds: sql<string>`coalesce(sum(CASE WHEN ${vouchers.status} = 'POSTED' THEN ${vouchers.tds_amount} ELSE 0 END), 0)::text`,
        total: sql<string>`coalesce(sum(CASE WHEN ${vouchers.status} = 'POSTED' THEN ${vouchers.total_amount} ELSE 0 END), 0)::text`,
      })
      .from(vouchers)
      .where(whereClause)
      .groupBy(monthExpr)
      .orderBy(desc(monthExpr))
      .limit(24),
  ]);

  const rowIds = rows.map((r) => r.id);
  const invSummaryMap = new Map<
    string,
    { lineCount: number; sampleItems: string[]; altUnits: string[]; primaryUnits: string[] }
  >();
  if (rowIds.length > 0) {
    const invMetaRows = await db
      .select({
        voucher_id: voucherInventoryLines.voucher_id,
        item_name: voucherInventoryLines.item_name,
        unit_code: voucherInventoryLines.unit_code,
        alt_unit_code: voucherInventoryLines.alt_unit_code,
      })
      .from(voucherInventoryLines)
      .where(inArray(voucherInventoryLines.voucher_id, rowIds))
      .catch(() => []);
    for (const r of invMetaRows) {
      if (!r.item_name?.trim()) continue;
      const entry = invSummaryMap.get(r.voucher_id) ?? {
        lineCount: 0,
        sampleItems: [],
        altUnits: [],
        primaryUnits: [],
      };
      entry.lineCount++;
      if (entry.sampleItems.length < 3 && !entry.sampleItems.includes(r.item_name)) {
        entry.sampleItems.push(r.item_name);
      }
      if (r.unit_code && !entry.primaryUnits.includes(r.unit_code)) entry.primaryUnits.push(r.unit_code);
      if (r.alt_unit_code && !entry.altUnits.includes(r.alt_unit_code)) entry.altUnits.push(r.alt_unit_code);
      invSummaryMap.set(r.voucher_id, entry);
    }
  }

  const icMirrorStatusMap = await computeIcMirrorStatuses(tenantId, rows).catch(() => new Map());

  const enrichedRows = rows.map((r) => ({
    ...r,
    inventory_summary: invSummaryMap.get(r.id) ?? {
      lineCount: 0,
      sampleItems: [],
      altUnits: [],
      primaryUnits: [],
    },
    ic_mirror_status: icMirrorStatusMap.get(r.id) ?? null,
  }));

  const totalCount = agg?.totalCount ?? 0;
  return NextResponse.json({
    vouchers: enrichedRows,
    totalCount,
    page,
    limit,
    totalPages: Math.max(1, Math.ceil(totalCount / limit)),
    aggregates: {
      postedTotal: Number(agg?.postedTotal ?? 0),
      taxableTotal: Number(agg?.taxableTotal ?? 0),
      gstTotal: Number(agg?.gstTotal ?? 0),
      igstTotal: Number(agg?.igstTotal ?? 0),
      cgstTotal: Number(agg?.cgstTotal ?? 0),
      sgstTotal: Number(agg?.sgstTotal ?? 0),
      tdsTotal: Number(agg?.tdsTotal ?? 0),
      cancelledCount: agg?.cancelledCount ?? 0,
      forexCount: agg?.forexCount ?? 0,
      importBoeCount: agg?.importBoeCount ?? 0,
    },
    monthlySummary: monthlyRows.map((m) => ({
      monthKey: m.monthKey,
      count: m.count,
      taxable: Number(m.taxable || 0),
      gst: Number(m.gst || 0),
      tds: Number(m.tds || 0),
      total: Number(m.total || 0),
    })),
  });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  await ensureErpSchemaReady();

  const body = await request.json().catch(() => null);
  const parsed = createVoucherSchema.safeParse(body);
  if (!parsed.success) {
    const summary = parsed.error.issues
      .slice(0, 4)
      .map((iss) => `${iss.path.length ? iss.path.join(".") : "payload"}: ${iss.message}`)
      .join(" | ");
    return NextResponse.json(
      {
        error: summary ? `Validation failed — ${summary}` : "Invalid voucher payload",
        details: parsed.error.flatten(),
      },
      { status: 400 }
    );
  }

  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "Permission denied for voucher creation" }, { status: 403 });
  }
  if (access.permissions.entityId && access.permissions.entityId !== d.entityId) {
    return NextResponse.json({ error: "User restricted to another branch" }, { status: 403 });
  }

  const isOrderVoucher = d.voucherType === "PURCHASE_ORDER" || d.voucherType === "SALES_ORDER";
  const requestedStatus = isOrderVoucher
    ? "OPTIONAL"
    : d.status ?? (access.permissions.canPost ? "POSTED" : "DRAFT");
  if (requestedStatus === "POSTED" && !access.permissions.canPost && access.role !== "MASTER_ADMIN") {
    return NextResponse.json(
      { error: "RBAC: posting authority required to create POSTED vouchers. Save as DRAFT instead." },
      { status: 403 }
    );
  }
  const resolvedStatus = requestedStatus;
  const isInventoryOnly =
    d.voucherType === "STOCK_JOURNAL" ||
    d.voucherType === "PHYSICAL_STOCK" ||
    isOrderVoucher ||
    (d.voucherType === "MANUFACTURING" && d.lines.length === 0 && d.inventoryLines.length > 0);
  const isNonPosting = resolvedStatus === "CANCELLED" || resolvedStatus === "OPTIONAL";

  const totalDebit = Number(d.lines.reduce((s, l) => s + l.debit, 0).toFixed(2));
  const totalCredit = Number(d.lines.reduce((s, l) => s + l.credit, 0).toFixed(2));
  if (!isInventoryOnly && !isNonPosting) {
    if (d.lines.length < 2 || totalDebit <= 0 || Math.abs(totalDebit - totalCredit) > 0.009) {
      return NextResponse.json(
        { error: `Double-entry imbalance: Debit (${totalDebit}) must equal Credit (${totalCredit})` },
        { status: 400 }
      );
    }
  } else if (d.lines.length > 0 && Math.abs(totalDebit - totalCredit) > 0.009) {
    return NextResponse.json(
      { error: `Double-entry imbalance: Debit (${totalDebit}) must equal Credit (${totalCredit})` },
      { status: 400 }
    );
  }

  const resolvedGstAmount =
    d.gstAmount > 0 ? d.gstAmount : d.igstAmount + d.cgstAmount + d.sgstAmount + d.cessAmount;

  const [entity] = await db
    .select()
    .from(entities)
    .where(and(eq(entities.id, d.entityId), eq(entities.tenant_id, d.tenantId)))
    .limit(1);
  if (!entity) return NextResponse.json({ error: "Entity not found" }, { status: 404 });

  // Tenant & entity isolation check for counterpartyEntityId and journal line accountIds
  if (d.counterpartyEntityId) {
    const [cpEnt] = await db
      .select({ id: entities.id })
      .from(entities)
      .where(and(eq(entities.id, d.counterpartyEntityId), eq(entities.tenant_id, d.tenantId)))
      .limit(1);
    if (!cpEnt) {
      return NextResponse.json({ error: "Counterparty entity not found in this tenant." }, { status: 404 });
    }
  }
  if (d.lines.length > 0) {
    const postAccIds = Array.from(new Set(d.lines.map((l) => l.accountId)));
    const validPostAccts = await db
      .select({ id: chartOfAccounts.id })
      .from(chartOfAccounts)
      .where(
        and(
          eq(chartOfAccounts.tenant_id, d.tenantId),
          eq(chartOfAccounts.entity_id, d.entityId),
          inArray(chartOfAccounts.id, postAccIds)
        )
      );
    const validPostSet = new Set(validPostAccts.map((a) => a.id));
    if (postAccIds.some((id) => !validPostSet.has(id))) {
      return NextResponse.json(
        { error: "One or more journal line ledgers do not belong to the selected company/tenant." },
        { status: 400 }
      );
    }
  }

  // SAP OB52 Books Period Lock: block posting into audited/frozen periods
  const entityFlags = parseEntityFeatures(entity.feature_flags, entity.is_gst_registered);
  if (
    entityFlags.booksLockedUntil &&
    /^\d{4}-\d{2}-\d{2}$/.test(entityFlags.booksLockedUntil) &&
    d.postingDate <= entityFlags.booksLockedUntil &&
    !isNonPosting
  ) {
    return NextResponse.json(
      {
        error: `SAP OB52 Period Lock: Books for ${entity.name} are frozen up to ${entityFlags.booksLockedUntil}. Update or unlock the Period Lock date in Company Setup (OB52) to post entries on/before this date.`,
      },
      { status: 403 }
    );
  }

  if (!entity.is_gst_registered && resolvedGstAmount > 0 && !isNonPosting) {
    return NextResponse.json(
      { error: "Non-GST entity cannot post GST tax amounts" },
      { status: 400 }
    );
  }

  // Strict Inventory Item Unit Lock Check: Reject any voucher item line whose unit violates the item's locked unit
  const itemIdsToCheck = Array.from(
    new Set(d.inventoryLines.map((l) => l.itemId).filter((id): id is string => Boolean(id)))
  );
  const linkedItemsMap = new Map<string, typeof inventoryItems.$inferSelect>();
  const crossEntityItemSources = new Map<string, typeof inventoryItems.$inferSelect>();
  if (itemIdsToCheck.length > 0) {
    const dbItems = await db
      .select()
      .from(inventoryItems)
      .where(and(eq(inventoryItems.tenant_id, d.tenantId), inArray(inventoryItems.id, itemIdsToCheck)));
    for (const it of dbItems) linkedItemsMap.set(it.id, it);

    for (const line of d.inventoryLines) {
      if (!line.itemId) continue;
      const item = linkedItemsMap.get(line.itemId);
      if (!item) {
        return NextResponse.json(
          { error: `Inventory item "${line.itemName}" not found in this tenant.` },
          { status: 404 }
        );
      }
      if (item.entity_id !== d.entityId) {
        // Cross-subsidiary item endorsement: allowed when autoCreateMasters is true — cloned cleanly into d.entityId inside tx!
        if (!d.autoCreateMasters) {
          return NextResponse.json(
            { error: `Inventory item "${line.itemName}" not found in selected entity.` },
            { status: 404 }
          );
        }
        crossEntityItemSources.set(item.id, item);
      }
      const reqUnit = line.unitCode.trim().toUpperCase();
      const baseUnit = item.unit.trim().toUpperCase();
      const extraUnits = (() => {
        try {
          return (JSON.parse(item.extra_units || "[]") as string[]).map((u) => u.trim().toUpperCase());
        } catch {
          return [];
        }
      })();
      const compat = areUnitsCompatible(reqUnit, baseUnit, extraUnits);
      if (!compat.compatible) {
        return NextResponse.json(
          {
            error: `Unit Locked: Item "${item.name}" (${item.sku}) allows entries ONLY in "${baseUnit}"${
              extraUnits.length ? ` (alt: ${extraUnits.join(", ")})` : ""
            } or any equivalent scientific unit (DOZ/GROSS/PAIR/SCORE, MG/GMS/OZ/LB/KGS/MT, ML/LTR/GAL/CBM, MM/CM/INCH/FT/YD/MTR/KM, SQFT/SQM/SQYD). Cannot post voucher line in "${reqUnit}".`,
          },
          { status: 400 }
        );
      }
    }
  }

  const fyStart = entity.financial_year_start || `${d.postingDate.slice(0, 4)}-04-01`;
  const fyEnd = entity.financial_year_end || `${Number(d.postingDate.slice(0, 4)) + 1}-03-31`;
  const inFyWindow =
    d.postingDate >= fyStart && d.postingDate <= fyEnd
      ? { start: fyStart, end: fyEnd }
      : (() => {
          const dt = new Date(`${d.postingDate}T00:00:00Z`);
          const yr = dt.getUTCMonth() >= 3 ? dt.getUTCFullYear() : dt.getUTCFullYear() - 1;
          return { start: `${yr}-04-01`, end: `${yr + 1}-03-31` };
        })();

  const cleanPrefix = (d.voucherPrefix ?? "").replace(/[^A-Za-z0-9/_-]/g, "").toUpperCase();
  const manualNo = (d.voucherNumber ?? "").trim().replace(/[^A-Za-z0-9/_-]/g, "");
  const voucherNumber =
    manualNo ||
    `${cleanPrefix || `${entity.company_code}-${d.voucherType.slice(0, 3)}`}-${Date.now()
      .toString()
      .slice(-6)}`;
  const resolvedSupplierDate =
    d.supplierInvoiceDate && /^\d{4}-\d{2}-\d{2}$/.test(d.supplierInvoiceDate)
      ? d.supplierInvoiceDate
      : d.voucherType === "PURCHASE" ||
          d.voucherType === "EXPENSE" ||
          d.voucherType === "DEBIT_NOTE" ||
          d.voucherType === "JOURNAL" ||
          d.voucherType === "PAYMENT"
        ? d.postingDate
        : "";

  const cleanSupplierBillNo = (d.supplierInvoiceNo ?? "").trim();
  const isOutwardUniqueNoType =
    d.voucherType === "SALES" || d.voucherType === "CREDIT_NOTE" || d.voucherType === "DEBIT_NOTE";
  const isInwardBillFamilyType =
    d.voucherType === "PURCHASE" ||
    d.voucherType === "EXPENSE" ||
    d.voucherType === "DEBIT_NOTE" ||
    d.voucherType === "JOURNAL" ||
    d.voucherType === "PAYMENT";

  const cleanBoeNo = (d.billOfEntryNo ?? "").trim();
  const cleanBlNo = (d.billOfLadingNo ?? "").trim();
  const shouldCheckInwardDup =
    isInwardBillFamilyType &&
    Boolean(cleanSupplierBillNo || cleanBoeNo || cleanBlNo || (d.partyName.trim() && totalDebit > 1));

  if (!isNonPosting && d.status !== "CANCELLED" && (isOutwardUniqueNoType || shouldCheckInwardDup)) {
    const fyRows = await db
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
      .where(
        and(
          eq(vouchers.tenant_id, d.tenantId),
          eq(vouchers.entity_id, d.entityId),
          ne(vouchers.status, "CANCELLED"),
          gte(vouchers.posting_date, inFyWindow.start),
          lte(vouchers.posting_date, inFyWindow.end)
        )
      );

    // Rule A: SALES, CREDIT_NOTE, DEBIT_NOTE — warn user on duplicate voucher_number; save if user confirms OK
    if (isOutwardUniqueNoType && voucherNumber.trim() && !d.allowDuplicateBillDiffDate) {
      const normVchNo = voucherNumber.trim().toLowerCase();
      const dupVch = fyRows.find(
        (r) => r.voucher_type === d.voucherType && (r.voucher_number || "").trim().toLowerCase() === normVchNo
      );
      if (dupVch) {
        return NextResponse.json(
          {
            error: `Duplicate ${d.voucherType.replace(/_/g, " ")} Number Warning: "${voucherNumber}" already exists in FY (${inFyWindow.start} to ${inFyWindow.end}) on ${dupVch.posting_date}${dupVch.party_name ? ` — ${dupVch.party_name}` : ""}. Click OK to save anyway.`,
            code: "DUPLICATE_VOUCHER_NUMBER",
            allowOverride: true,
            field: "voucherNumber",
            fields: ["voucherNumber"],
            existingVoucher: {
              voucherNumber: dupVch.voucher_number,
              voucherType: dupVch.voucher_type,
              postingDate: dupVch.posting_date,
              partyName: dupVch.party_name,
            },
          },
          { status: 409 }
        );
      }
    }

    // Rule B (Smart Multi-Layer Guard): Domestic Purchase/Expense/DN/JV/Payment + Import Purchase BOE/BL Guard
    if (shouldCheckInwardDup) {
      const dupVerdict = evaluateDuplicatePurchaseRisk(
        {
          voucherType: d.voucherType,
          partyName: d.partyName,
          partyGstin: d.partyGstin,
          supplierInvoiceNo: cleanSupplierBillNo,
          supplierInvoiceDate: resolvedSupplierDate,
          postingDate: d.postingDate,
          grandTotal: totalDebit > 0 ? totalDebit : d.taxableAmount + d.gstAmount,
          isImport: Boolean(d.isImport || cleanBoeNo),
          billOfEntryNo: cleanBoeNo,
          billOfEntryDate: d.billOfEntryDate,
          portCode: d.portCode,
          billOfLadingNo: cleanBlNo,
          allowDuplicateBillDiffDate: d.allowDuplicateBillDiffDate,
        },
        fyRows
      );
      if (dupVerdict.isDuplicate) {
        return NextResponse.json(
          {
            error: dupVerdict.message,
            code: dupVerdict.code,
            ...(dupVerdict.allowOverride ? { allowOverride: true } : {}),
            field: dupVerdict.field,
            fields: dupVerdict.fields,
            existingVoucher: dupVerdict.existingVoucher,
          },
          { status: 409 }
        );
      }

      // Layer 2: L2-Regularized ML Duplicate Classifier (>=90% = HARD BLOCK, 62-89% = Review Warning)
      let dupWeights: DuplicateMlWeights = DEFAULT_DUPLICATE_ML_WEIGHTS;
      try {
        const [mlRow] = await db
          .select({ jsonb: mlModelRegistry.parameters_jsonb, json: mlModelRegistry.parameters_json })
          .from(mlModelRegistry)
          .where(eq(mlModelRegistry.model_key, `duplicate_entry_ml:${d.tenantId}`))
          .limit(1);
        const parsedState =
          mlRow?.jsonb && typeof mlRow.jsonb === "object"
            ? (mlRow.jsonb as { state?: { weights?: DuplicateMlWeights } })
            : mlRow?.json
              ? (JSON.parse(mlRow.json) as { state?: { weights?: DuplicateMlWeights } })
              : null;
        if (parsedState?.state?.weights) dupWeights = parsedState.state.weights;
      } catch {
        // Fallback safely to calibrated statutory prior weights
      }
      const mlHit = scoreCandidateAgainstPeers(
        {
          voucherType: d.voucherType,
          partyName: d.partyName,
          partyGstin: d.partyGstin,
          supplierInvoiceNo: cleanSupplierBillNo,
          supplierInvoiceDate: resolvedSupplierDate,
          billOfEntryNo: cleanBoeNo,
          billOfEntryDate: d.billOfEntryDate,
          billOfLadingNo: cleanBlNo,
          postingDate: d.postingDate,
          totalAmount: totalDebit > 0 ? totalDebit : d.taxableAmount + d.gstAmount,
          narration: d.narration,
        },
        fyRows,
        dupWeights,
        0.62
      );
      // Layer 2: L2-Regularized ML Duplicate Classifier — notify user on match >=62%; save if user confirms OK
      if (mlHit && !d.allowDuplicateBillDiffDate) {
        const pct = Math.round(mlHit.probability * 100);
        const highConf = mlHit.probability >= 0.9;
        return NextResponse.json(
          {
            error: highConf
              ? `Duplicate Entry Warning (${pct}% match): Matches ${mlHit.peer.voucher_type} ${mlHit.peer.voucher_number} (${mlHit.peer.party_name || "—"}, Dt ${mlHit.peer.posting_date}). Reasons: ${mlHit.reasons.join(", ")}. Click OK to save anyway.`
              : `ML Duplicate Warning (${pct}% confidence): May duplicate ${mlHit.peer.voucher_type} ${mlHit.peer.voucher_number} (${mlHit.peer.party_name || "—"}, Dt ${mlHit.peer.posting_date}). Reasons: ${mlHit.reasons.join(", ")}. Click OK to save anyway.`,
            code: highConf ? "DUPLICATE_ML_HIGH_CONF" : "DUPLICATE_ML_REVIEW",
            allowOverride: true,
            mlConfidencePct: pct,
            mlReasons: mlHit.reasons,
            mlFeatures: mlHit.features,
            field: cleanBoeNo ? "billOfEntryNo" : "supplierInvoiceNo",
            fields: [cleanBoeNo ? "billOfEntryNo" : "supplierInvoiceNo", "partyName"],
            existingVoucher: {
              voucherNumber: mlHit.peer.voucher_number,
              voucherType: mlHit.peer.voucher_type,
              postingDate: mlHit.peer.posting_date,
              partyName: mlHit.peer.party_name,
            },
          },
          { status: 409 }
        );
      }
    }
  }
  // Never fabricate fake statutory E-Way Bill or IRN numbers — persist ONLY genuine GSP/IRP or user-supplied values
  const ewayNo = "";
  const irnNo = "";

  const postingMs = new Date(d.postingDate).getTime();
  const termsDays = d.paymentTermsDays ?? 0;
  const explicitDue = (d.dueDate || "").trim();
  const dueDate =
    explicitDue && /^\d{4}-\d{2}-\d{2}$/.test(explicitDue)
      ? explicitDue
      : termsDays <= 0 || Number.isNaN(postingMs)
        ? "N/A"
        : new Date(postingMs + termsDays * 86400000).toISOString().slice(0, 10);

  const inventoryTotalValue = Number(
    (
      d.voucherType === "STOCK_JOURNAL" || d.voucherType === "MANUFACTURING"
        ? Math.max(
            d.inventoryLines
              .filter((l) => l.entryDirection === "IN")
              .reduce((s, l) => s + Math.abs(l.taxableAmount || l.qty * l.rate), 0),
            d.inventoryLines
              .filter((l) => l.entryDirection === "OUT")
              .reduce((s, l) => s + Math.abs(l.taxableAmount || l.qty * l.rate), 0)
          )
        : d.inventoryLines.reduce((s, l) => s + Math.abs(l.taxableAmount || l.qty * l.rate), 0)
    ).toFixed(2)
  );
  const voucherTotalAmount = totalDebit > 0 ? totalDebit : inventoryTotalValue;

  const result = await db.transaction(async (tx) => {
    // 1. Auto-match / Auto-create Party Master (Customer for Sales/CN, Vendor for Purchase/DN/Journal/Expense)
    let autoCreatedParty: { id: string; name: string; partyType: string } | null = null;
    const cleanPartyName = d.partyName.trim();
    const isCashGenericParty = /^(cash|walk-in|cash\s*\/\s*walk-in\s*customer)$/i.test(cleanPartyName);
    if (
      d.autoCreateMasters &&
      !isNonPosting &&
      cleanPartyName.length >= 2 &&
      !isCashGenericParty &&
      ["SALES", "PURCHASE", "CREDIT_NOTE", "DEBIT_NOTE", "JOURNAL", "EXPENSE"].includes(d.voucherType)
    ) {
      const cleanGstin = (d.partyGstin || "").trim().toUpperCase();
      const existingPartyByGstin =
        cleanGstin.length === 15
          ? (
              await tx
                .select({ id: partyProfiles.id, name: partyProfiles.name })
                .from(partyProfiles)
                .where(
                  and(
                    eq(partyProfiles.tenant_id, d.tenantId),
                    eq(partyProfiles.entity_id, d.entityId),
                    sql`upper(trim(coalesce(${partyProfiles.gstin}, ''))) = ${cleanGstin}`
                  )
                )
                .limit(1)
            )[0]
          : undefined;
      const existingPartyByName = existingPartyByGstin
        ? undefined
        : (
            await tx
              .select({ id: partyProfiles.id, name: partyProfiles.name })
              .from(partyProfiles)
              .where(
                and(
                  eq(partyProfiles.tenant_id, d.tenantId),
                  eq(partyProfiles.entity_id, d.entityId),
                  sql`lower(trim(${partyProfiles.name})) = ${cleanPartyName.toLowerCase()}`
                )
              )
              .limit(1)
          )[0];
      if (!existingPartyByGstin && !existingPartyByName) {
        // Cross-subsidiary Party Auto-Endorsement: inherit full master profile if this party already exists in another subsidiary of this tenant!
        const siblingPartyByGstin =
          cleanGstin.length === 15
            ? (
                await tx
                  .select()
                  .from(partyProfiles)
                  .where(
                    and(
                      eq(partyProfiles.tenant_id, d.tenantId),
                      ne(partyProfiles.entity_id, d.entityId),
                      sql`upper(trim(coalesce(${partyProfiles.gstin}, ''))) = ${cleanGstin}`
                    )
                  )
                  .limit(1)
              )[0]
            : undefined;
        const siblingParty =
          siblingPartyByGstin ??
          (
            await tx
              .select()
              .from(partyProfiles)
              .where(
                and(
                  eq(partyProfiles.tenant_id, d.tenantId),
                  ne(partyProfiles.entity_id, d.entityId),
                  sql`lower(trim(${partyProfiles.name})) = ${cleanPartyName.toLowerCase()}`
                )
              )
              .limit(1)
          )[0];

        const isOutwardDn =
          d.voucherType === "DEBIT_NOTE" &&
          /UPWARD_PRICE_REVISION_SALES|SALES/i.test(`${d.voucherSubType || ""} ${d.gstReturnSection || ""}`);
        const inferredType =
          siblingParty?.party_type ||
          (d.voucherType === "SALES" || d.voucherType === "CREDIT_NOTE" || isOutwardDn
            ? "CUSTOMER"
            : "VENDOR");
        const codeSlug = cleanPartyName.replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase() || "PTY";
        const effGstin = cleanGstin || (siblingParty?.gstin || "").trim().toUpperCase();
        const [newParty] = await tx
          .insert(partyProfiles)
          .values({
            tenant_id: d.tenantId,
            entity_id: d.entityId,
            party_type: inferredType,
            party_code: siblingParty?.party_code || `${inferredType === "CUSTOMER" ? "C" : "V"}-${codeSlug}-${Date.now().toString(36).slice(-4).toUpperCase()}`,
            group_ledger_name: siblingParty?.group_ledger_name || (inferredType === "CUSTOMER" ? "Sundry Debtors" : "Sundry Creditors"),
            name: siblingParty?.name || cleanPartyName,
            gstin: effGstin,
            pan: (d.partyPan || siblingParty?.pan || (effGstin.length === 15 ? effGstin.slice(2, 12) : "")).toUpperCase(),
            gst_registration_type: siblingParty?.gst_registration_type || (effGstin.length === 15 ? "Regular" : "Unregistered"),
            country_of_residence: siblingParty?.country_of_residence || d.countryOfResidence || "India",
            email: siblingParty?.email || "",
            phone: siblingParty?.phone || "",
            address: siblingParty?.address || "",
            state: siblingParty?.state || d.placeOfSupply || "",
            pincode: siblingParty?.pincode || "",
            bank_name: siblingParty?.bank_name || "",
            bank_account_no: siblingParty?.bank_account_no || "",
            bank_ifsc: siblingParty?.bank_ifsc || "",
            credit_limit: siblingParty?.credit_limit || "500000",
            payment_terms_days: siblingParty?.payment_terms_days || d.paymentTermsDays || 30,
            msme_enterprise_type: siblingParty?.msme_enterprise_type || "Unknown",
            udyam_reg_no: siblingParty?.udyam_reg_no || "",
            tally_original_name: siblingParty?.tally_original_name || "",
          })
          .returning({ id: partyProfiles.id, name: partyProfiles.name, party_type: partyProfiles.party_type });
        if (newParty) {
          autoCreatedParty = { id: newParty.id, name: newParty.name, partyType: newParty.party_type };
        }
      }
    }

    // 2. Auto-match / Auto-create Inventory Items (HSN, GST Rate, Unit, Rate) when line.itemId is missing
    const autoCreatedItems: Array<{ id: string; name: string; sku: string; hsnCode: string; gstRate: string; unit: string }> = [];
    const resolvedLineItemIds: Array<string | null> = d.inventoryLines.map((l) => l.itemId ?? null);
    if (
      d.autoCreateMasters &&
      d.inventoryLines.length > 0 &&
      !isNonPosting &&
      ["SALES", "PURCHASE", "CREDIT_NOTE", "DEBIT_NOTE", "STOCK_JOURNAL", "MANUFACTURING"].includes(d.voucherType)
    ) {
      for (let i = 0; i < d.inventoryLines.length; i++) {
        const curItemId = resolvedLineItemIds[i];
        const crossSrc = curItemId ? crossEntityItemSources.get(curItemId) : undefined;
        if (curItemId && !crossSrc) continue;
        const line = d.inventoryLines[i];
        const rawName = (crossSrc?.name || line.itemName || "").trim();
        if (!rawName) continue;
        const cleanUnit = (line.unitCode || crossSrc?.unit || "PCS").trim().toUpperCase().slice(0, 16) || "PCS";
        const cleanAltUnitRaw = (line.altUnitCode || "").trim().toUpperCase().slice(0, 16);
        const altQtyNum = Number(line.altQty || 0);
        const cleanAltUnit =
          cleanAltUnitRaw && cleanAltUnitRaw !== cleanUnit && altQtyNum > 0 ? cleanAltUnitRaw : "";
        const cleanHsn = (line.hsnCode || "").replace(/[^0-9A-Za-z]/g, "").slice(0, 12);
        const gstNum = Math.max(0, Math.min(40, Number(line.gstRate || 0)));

        const ensureUnitMasterId = async (symbol: string): Promise<string | null> => {
          const [existingU] = await tx
            .select({ id: unitMasters.id })
            .from(unitMasters)
            .where(
              and(
                eq(unitMasters.tenant_id, d.tenantId),
                eq(unitMasters.entity_id, d.entityId),
                sql`upper(trim(${unitMasters.symbol})) = ${symbol}`
              )
            )
            .limit(1);
          if (existingU?.id) return existingU.id;
          const [createdU] = await tx
            .insert(unitMasters)
            .values({
              tenant_id: d.tenantId,
              entity_id: d.entityId,
              symbol,
              formal_name: symbol,
              uqc_code: `${symbol}-${symbol}`,
              decimal_places: ["KGS", "KG", "LTR", "MTR", "MT", "GMS", "SQF", "SQM"].includes(symbol) ? 3 : 2,
            })
            .returning({ id: unitMasters.id });
          return createdU?.id ?? null;
        };

        const [matched] = await tx
          .select()
          .from(inventoryItems)
          .where(
            and(
              eq(inventoryItems.tenant_id, d.tenantId),
              eq(inventoryItems.entity_id, d.entityId),
              sql`lower(trim(${inventoryItems.name})) = ${rawName.toLowerCase()}`
            )
          )
          .limit(1);

        if (matched) {
          resolvedLineItemIds[i] = matched.id;
          linkedItemsMap.set(matched.id, matched);
          const itemPatch: Partial<typeof inventoryItems.$inferInsert> = {};
          if ((!matched.hsn_code || matched.hsn_code === "8471") && cleanHsn && cleanHsn.length >= 4) {
            itemPatch.hsn_code = cleanHsn;
            itemPatch.gst_rate = gstNum > 0 ? gstNum.toFixed(2) : matched.gst_rate;
          }
          if (cleanAltUnit) {
            let curExtras: string[] = [];
            try {
              const parsedEx = JSON.parse(matched.extra_units || "[]");
              if (Array.isArray(parsedEx)) curExtras = parsedEx.map((x) => String(x).trim().toUpperCase()).filter(Boolean);
            } catch {
              curExtras = [];
            }
            const nextExtras = curExtras.includes(cleanAltUnit) ? curExtras : [...curExtras, cleanAltUnit];
            const altUnitId = await ensureUnitMasterId(cleanAltUnit);
            if (!curExtras.includes(cleanAltUnit)) itemPatch.extra_units = JSON.stringify(nextExtras);
            if (!matched.additional_unit_id && altUnitId) itemPatch.additional_unit_id = altUnitId;
            if (
              Number(matched.conversion_numerator || 1) === 1 &&
              Number(matched.conversion_denominator || 1) === 1 &&
              Number(line.qty || 0) > 0
            ) {
              itemPatch.conversion_numerator = altQtyNum.toFixed(4);
              itemPatch.conversion_denominator = Math.max(0.0001, Number(line.qty)).toFixed(4);
            }
          }
          if (Object.keys(itemPatch).length > 0) {
            const [updatedItem] = await tx
              .update(inventoryItems)
              .set(itemPatch)
              .where(eq(inventoryItems.id, matched.id))
              .returning();
            if (updatedItem) linkedItemsMap.set(matched.id, updatedItem);
          }
          continue;
        }

        // Cross-subsidiary Item Auto-Endorsement: inherit HSN, GST rate, unit & conversion from any sibling subsidiary!
        const siblingItem =
          (curItemId ? crossEntityItemSources.get(curItemId) : undefined) ??
          (
            await tx
              .select()
              .from(inventoryItems)
              .where(
                and(
                  eq(inventoryItems.tenant_id, d.tenantId),
                  ne(inventoryItems.entity_id, d.entityId),
                  sql`lower(trim(${inventoryItems.name})) = ${rawName.toLowerCase()}`
                )
              )
              .limit(1)
          )[0];

        const effUnit = cleanUnit || siblingItem?.unit || "PCS";
        const unitId = await ensureUnitMasterId(effUnit);
        const altUnitId = cleanAltUnit ? await ensureUnitMasterId(cleanAltUnit) : null;

        const skuSlug = rawName.replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase() || "ITM";
        const autoSku = `AUTO-${skuSlug}-${Date.now().toString(36).slice(-4).toUpperCase()}${i}`;
        const effHsn = cleanHsn || siblingItem?.hsn_code || "";
        const effGstNum = gstNum > 0 ? gstNum : Number(siblingItem?.gst_rate || 0);
        const effExtras = cleanAltUnit
          ? JSON.stringify([cleanAltUnit])
          : siblingItem?.extra_units || "[]";
        const [newItem] = await tx
          .insert(inventoryItems)
          .values({
            tenant_id: d.tenantId,
            entity_id: d.entityId,
            unit_id: unitId,
            additional_unit_id: altUnitId,
            extra_units: effExtras,
            conversion_numerator: cleanAltUnit
              ? altQtyNum.toFixed(4)
              : siblingItem?.conversion_numerator || "1.0000",
            conversion_denominator: cleanAltUnit
              ? Math.max(0.0001, Number(line.qty || 1)).toFixed(4)
              : siblingItem?.conversion_denominator || "1.0000",
            sku: autoSku,
            name: siblingItem?.name || rawName,
            hsn_code: effHsn,
            hsn_history: effHsn
              ? JSON.stringify([{ effectiveFrom: d.postingDate, hsnCode: effHsn }])
              : siblingItem?.hsn_history || "[]",
            gst_rate: effGstNum.toFixed(2),
            gst_rate_history: JSON.stringify([{ effectiveFrom: d.postingDate, gstRate: effGstNum }]),
            unit: effUnit,
            qty_on_hand: "0", // Never duplicate sibling company stock!
            avg_cost: Math.max(0, Number(line.rate || siblingItem?.avg_cost || 0)).toFixed(4),
            rate_history: JSON.stringify([
              { effectiveFrom: d.postingDate, rate: Math.max(0, Number(line.rate || 0)), source: d.voucherType === "SALES" ? "sales" : "purchase" },
            ]),
            effective_from: d.postingDate,
            tally_original_name: siblingItem?.tally_original_name || rawName,
          })
          .returning();
        if (newItem) {
          resolvedLineItemIds[i] = newItem.id;
          linkedItemsMap.set(newItem.id, newItem);
          autoCreatedItems.push({
            id: newItem.id,
            name: newItem.name,
            sku: newItem.sku,
            hsnCode: newItem.hsn_code,
            gstRate: newItem.gst_rate,
            unit: newItem.unit,
          });
        }
      }
    }

    // 3. Optional Service Duration Prepaid Expense Split (Matching Concept: AS / Ind AS)
    const canApplyPrepaid =
      !isNonPosting &&
      Boolean(d.serviceFromDate && d.serviceToDate) &&
      (d.voucherType === "PURCHASE" || d.voucherType === "EXPENSE" || d.voucherType === "JOURNAL") &&
      d.lines.length >= 2;
    const prepaidSplit = canApplyPrepaid
      ? computePrepaidExpenseSplit({
          serviceFromDate: d.serviceFromDate,
          serviceToDate: d.serviceToDate,
          taxableAmount: d.taxableAmount > 0 ? d.taxableAmount : totalDebit,
          currentFyEnd: inFyWindow.end,
          postingDate: d.postingDate,
        })
      : null;

    let effectiveJournalLines = [...d.lines];

    // Safeguard: Never allow a party bill line to post onto an unrelated vendor/customer ledger
    // (e.g., when punctuation differs like "YUREI TRADING CO. LTD" vs "YUREI TRADING CO LTD.").
    if (
      d.partyName.trim() &&
      ["PURCHASE", "SALES", "CREDIT_NOTE", "DEBIT_NOTE", "EXPENSE"].includes(d.voucherType) &&
      effectiveJournalLines.length > 0
    ) {
      const normKey = (s: string) => s.trim().toLowerCase().replace(/[^a-z0-9]/g, "");
      const targetNorm = normKey(d.partyName);
      const targetTokens = d.partyName
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, " ")
        .split(/\s+/)
        .filter((w) => w.length >= 4 && !/^(limited|private|trading|company|enterprise|enterprises|overseas|india|international|traders|sons|industries)$/.test(w));
      const pIdx = effectiveJournalLines.findIndex(
        (ln) => Boolean(ln.isPartyLedger) || /^import purchase \(forex \/ boe\):/i.test(ln.description || "")
      );
      if (pIdx >= 0 && targetNorm.length >= 3) {
        const entityAcctsGuard = await tx
          .select({ id: chartOfAccounts.id, name: chartOfAccounts.name })
          .from(chartOfAccounts)
          .where(and(eq(chartOfAccounts.tenant_id, d.tenantId), eq(chartOfAccounts.entity_id, d.entityId)));
        const curAcc = entityAcctsGuard.find((a) => a.id === effectiveJournalLines[pIdx].accountId);
        const curNorm = curAcc ? normKey(curAcc.name) : "";
        const curLower = curAcc ? curAcc.name.toLowerCase() : "";
        const sharesDistinctToken =
          curNorm === targetNorm ||
          (targetTokens.length > 0 && targetTokens.some((tok) => curLower.includes(tok)));
        if (!sharesDistinctToken) {
          const betterAcc =
            entityAcctsGuard.find((a) => normKey(a.name) === targetNorm) ??
            entityAcctsGuard.find((a) => targetNorm.length >= 8 && normKey(a.name).includes(targetNorm)) ??
            entityAcctsGuard.find((a) => {
              const an = normKey(a.name);
              return an.length >= 8 && targetNorm.includes(an);
            });
          if (betterAcc) {
            effectiveJournalLines[pIdx] = {
              ...effectiveJournalLines[pIdx],
              accountId: betterAcc.id,
            };
          }
        }
      }
    }
    let prepaidAccountId: string | null = null;
    let splitExpenseAccountId: string | null = null;
    if (prepaidSplit?.valid && prepaidSplit.needsSplit && prepaidSplit.prepaidTotal > 0.01) {
      const entityAccts = await tx
        .select()
        .from(chartOfAccounts)
        .where(and(eq(chartOfAccounts.tenant_id, d.tenantId), eq(chartOfAccounts.entity_id, d.entityId)));
      const acctById = new Map(entityAccts.map((a) => [a.id, a]));
      const expIdx = effectiveJournalLines.findIndex((ln) => {
        if (ln.debit <= 0.01 || ln.isPartyLedger) return false;
        const acc = acctById.get(ln.accountId);
        if (!acc) return false;
        if (acc.gst_duty_head && acc.gst_duty_head !== "NONE") return false;
        if (/cgst|sgst|igst|cess|gst\s*input|duties/i.test(acc.name)) return false;
        return acc.account_group === "EXPENSE" || !/cash|bank|debtor|creditor/i.test(acc.name);
      });
      if (expIdx >= 0) {
        const expLine = effectiveJournalLines[expIdx];
        const targetAmt = Math.min(prepaidSplit.prepaidTotal, Number((expLine.debit - 0.01).toFixed(2)));
        if (targetAmt > 0.01) {
          let prepaidAcct = entityAccts.find(
            (a) => a.account_group === "ASSET" && /prepaid\s*expense/i.test(a.name)
          );
          if (!prepaidAcct) {
            const [createdPrepaid] = await tx
              .insert(chartOfAccounts)
              .values({
                tenant_id: d.tenantId,
                entity_id: d.entityId,
                gl_code: "130500",
                name: "Prepaid Expenses",
                account_group: "ASSET",
                sub_group: "Current Assets",
                parent_group_name: "Loans & Advances (Asset)",
              })
              .returning();
            prepaidAcct = createdPrepaid;
          }
          if (prepaidAcct) {
            prepaidAccountId = prepaidAcct.id;
            splitExpenseAccountId = expLine.accountId;
            const currentPortion = Number((expLine.debit - targetAmt).toFixed(2));
            effectiveJournalLines = [
              ...effectiveJournalLines.slice(0, expIdx),
              {
                ...expLine,
                debit: currentPortion,
                description: `${expLine.description} [Current FY P&L: ${d.serviceFromDate}..${prepaidSplit.currentFyEnd}]`,
              },
              {
                ...expLine,
                accountId: prepaidAcct.id,
                debit: targetAmt,
                credit: 0,
                gstRate: 0,
                description: `Prepaid Expense (Asset) — Service ${d.serviceFromDate} to ${d.serviceToDate} (amortized next FY)`,
              },
              ...effectiveJournalLines.slice(expIdx + 1),
            ];
          }
        }
      }
    }

    // Auto-derive canonical GST return section whenever caller leaves gstReturnSection blank
    const explicitGstSection = d.gstReturnSection.trim().toUpperCase();
    let derivedGstSection = explicitGstSection;
    if (!derivedGstSection && entity.is_gst_registered) {
      const cleanPartyGstin = (d.partyGstin || "").trim().toUpperCase();
      const hasValidGstin = /^[0-9A-Z]{15}$/.test(cleanPartyGstin);
      const isImpEntry = Boolean(d.isImport || d.billOfEntryNo.trim());
      const hasGstAmt = resolvedGstAmount > 0.005 || d.igstAmount > 0 || d.cgstAmount > 0 || d.sgstAmount > 0;
      const ownStateCode = (entity.state_code || entity.gstin?.slice(0, 2) || "").trim();
      const posMatch = (d.placeOfSupply || "").trim().match(/^(\d{2})/);
      const isInterPos = Boolean(ownStateCode && posMatch && posMatch[1] !== ownStateCode);

      if (d.voucherType === "PURCHASE" && isImpEntry) {
        derivedGstSection = "IMPG";
      } else if (d.voucherType === "CREDIT_NOTE" || d.voucherType === "DEBIT_NOTE") {
        derivedGstSection = d.isRcm ? "CDNR_RCM" : hasValidGstin ? "CDNR" : "CDNUR";
      } else if (d.voucherType === "SALES") {
        if (/export|overseas/i.test(`${d.gstRegistrationType} ${d.voucherSubType}`) || (d.countryOfResidence && d.countryOfResidence.trim().toLowerCase() !== "india" && !hasValidGstin)) {
          derivedGstSection = hasGstAmt ? "EXPWP" : "EXPWOP";
        } else if (hasValidGstin) {
          derivedGstSection = "B2B";
        } else if (!hasGstAmt) {
          derivedGstSection = "NIL";
        } else if (isInterPos && voucherTotalAmount > 250000) {
          derivedGstSection = "B2CL";
        } else {
          derivedGstSection = "B2CS";
        }
      } else if (d.voucherType === "PURCHASE") {
        derivedGstSection = d.isRcm ? "B2B_RCM" : hasValidGstin ? "B2B" : hasGstAmt ? "B2B" : "NIL";
      } else if (
        (d.voucherType === "JOURNAL" || d.voucherType === "EXPENSE" || d.voucherType === "PAYMENT") &&
        (hasGstAmt || d.isRcm)
      ) {
        derivedGstSection = d.isRcm ? "B2B_RCM" : hasValidGstin ? "B2B" : "";
      }
    }

    const [created] = await tx
      .insert(vouchers)
      .values({
        tenant_id: d.tenantId,
        entity_id: d.entityId,
        counterparty_entity_id: d.counterpartyEntityId ?? null,
        voucher_number: voucherNumber,
        voucher_type: d.voucherType,
        voucher_sub_type: d.voucherSubType,
        posting_date: d.postingDate,
        effective_date:
          d.effectiveDate && /^\d{4}-\d{2}-\d{2}$/.test(d.effectiveDate)
            ? d.effectiveDate
            : d.postingDate,
        supplier_invoice_no: (d.supplierInvoiceNo ?? "").trim(),
        supplier_invoice_date: resolvedSupplierDate,
        due_date: dueDate,
        payment_terms_days: termsDays,
        paid_amount: "0.00",
        payment_status: "OPEN",
        narration: `${d.narration}${prepaidSplit?.valid && prepaidSplit.needsSplit ? ` | [Service Duration ${d.serviceFromDate} to ${d.serviceToDate}: ${prepaidSplit.summary}]` : d.serviceFromDate && d.serviceToDate ? ` | [Service Period: ${d.serviceFromDate} to ${d.serviceToDate}]` : ""}${d.packingList?.enabled && d.packingList.entries.length > 0 ? ` | [Packing (${d.packingList.direction}): ${computePackingSummary(d.packingList as PackingListData).badgeText}]` : ""}`.slice(0, 7950),
        party_name: d.partyName,
        party_gstin: entity.is_gst_registered ? d.partyGstin.toUpperCase() : "",
        place_of_supply: d.placeOfSupply,
        gst_registration_type: d.gstRegistrationType,
        gst_tax_unit: d.gstTaxUnit,
        taxable_amount: d.taxableAmount.toFixed(2),
        gst_amount: entity.is_gst_registered ? resolvedGstAmount.toFixed(2) : "0.00",
        igst_amount: entity.is_gst_registered ? d.igstAmount.toFixed(2) : "0.00",
        cgst_amount: entity.is_gst_registered ? d.cgstAmount.toFixed(2) : "0.00",
        sgst_amount: entity.is_gst_registered ? d.sgstAmount.toFixed(2) : "0.00",
        cess_amount: entity.is_gst_registered ? d.cessAmount.toFixed(2) : "0.00",
        round_off_amount: d.roundOffAmount.toFixed(2),
        tds_amount: d.tdsAmount.toFixed(2),
        total_amount: voucherTotalAmount.toFixed(2),
        is_import: Boolean(d.isImport || d.billOfEntryNo),
        bill_of_entry_no: d.billOfEntryNo.trim(),
        bill_of_entry_date: d.billOfEntryDate.trim(),
        port_code: d.portCode.trim().toUpperCase(),
        bill_of_lading_no: d.billOfLadingNo.trim(),
        bill_of_lading_date: d.billOfLadingDate.trim(),
        country_of_residence: d.countryOfResidence.trim() || "India",
        assessable_value: d.assessableValue.toFixed(2),
        currency_code: d.currencyCode.trim().toUpperCase() || "INR",
        exchange_rate: d.exchangeRate.toFixed(6),
        forex_amount: d.forexAmount.toFixed(4),
        is_rcm: d.isRcm,
        is_eligible_for_itc: d.isEligibleForItc,
        is_itc_reversed: Boolean(d.isItcReversed),
        itc_reversal_rule: d.itcReversalRule.trim(),
        original_invoice_no: d.originalInvoiceNo.trim(),
        original_invoice_date: d.originalInvoiceDate.trim(),
        cn_dn_reason: d.cnDnReason.trim(),
        shipping_bill_no: d.shippingBillNo.trim(),
        shipping_bill_date: d.shippingBillDate.trim(),
        export_type: d.exportType.trim().toUpperCase(),
        ecom_gstin: d.ecomGstin.trim().toUpperCase(),
        gst_return_section: derivedGstSection,
        eway_bill_no: ewayNo || d.ewayBillNo.trim(),
        eway_date: d.ewayDate.trim(),
        eway_valid_until: d.ewayValidUntil.trim(),
        eway_part_b_updated: Boolean(d.ewayPartBUpdated || d.vehicleNo.trim()),
        eway_qr_payload: d.ewayQrPayload.trim(),
        from_pincode: (d.fromPincode ?? "").replace(/\D/g, "").slice(0, 6),
        to_pincode: (d.toPincode ?? "").replace(/\D/g, "").slice(0, 6),
        distance_km: d.distanceKm ?? null,
        vehicle_no: d.vehicleNo.trim().toUpperCase(),
        transporter_name: d.transporterName.trim(),
        transporter_id: d.transporterId.trim().toUpperCase(),
        irn_no: irnNo || d.irnNo.trim(),
        irn_ack_no: d.irnAckNo.trim(),
        irn_ack_date: d.irnAckDate.trim(),
        irn_status: d.irnStatus.trim() || (irnNo || d.irnNo.trim() ? "GENERATED" : ""),
        irn_signed_qr: d.irnSignedQr.trim(),
        public_share_id: generateUlid(),
        status: resolvedStatus,
        created_by: user.email ?? user.id,
      })
      .returning({
        id: vouchers.id,
        voucher_number: vouchers.voucher_number,
        public_share_id: vouchers.public_share_id,
        eway_bill_no: vouchers.eway_bill_no,
        eway_date: vouchers.eway_date,
        eway_valid_until: vouchers.eway_valid_until,
        eway_qr_payload: vouchers.eway_qr_payload,
        vehicle_no: vouchers.vehicle_no,
        irn_no: vouchers.irn_no,
        irn_ack_no: vouchers.irn_ack_no,
        irn_ack_date: vouchers.irn_ack_date,
        irn_signed_qr: vouchers.irn_signed_qr,
        voucher_sub_type: vouchers.voucher_sub_type,
        gst_return_section: vouchers.gst_return_section,
        gst_amount: vouchers.gst_amount,
        status: vouchers.status,
        txid: sql<string>`pg_current_xact_id()::text`,
      });

    if (effectiveJournalLines.length > 0) {
      await tx.insert(journalLines).values(
        effectiveJournalLines.map((line, index) => ({
          voucher_id: created.id,
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          account_id: line.accountId,
          cost_center_id: line.costCenterId ?? null,
          line_no: index + 1,
          debit: line.debit.toFixed(2),
          credit: line.credit.toFixed(2),
          hsn_code: line.hsnCode ?? "",
          gst_rate: (line.gstRate ?? 0).toFixed(2),
          is_rcm: Boolean(line.isRcm),
          is_party_ledger: Boolean(line.isPartyLedger),
          currency_code: (line.currencyCode || d.currencyCode || "INR").toUpperCase(),
          exchange_rate: Number(line.exchangeRate || d.exchangeRate || 1).toFixed(6),
          forex_amount: Number(line.forexAmount || 0).toFixed(4),
          item_description: line.itemDescription ?? "",
          description: line.description,
        }))
      );
    }

    // Auto-enable Multi-Currency & Import/Export flags only for Main User (Master Admin)
    if (
      access.role === "MASTER_ADMIN" &&
      ((d.currencyCode.trim().toUpperCase() || "INR") !== "INR" ||
        d.exchangeRate !== 1 ||
        d.isImport ||
        Boolean(d.billOfEntryNo))
    ) {
      let fObj: Record<string, unknown> = {};
      try {
        const parsedFlags = JSON.parse(entity.feature_flags || "{}");
        if (parsedFlags && typeof parsedFlags === "object" && !Array.isArray(parsedFlags)) fObj = parsedFlags as Record<string, unknown>;
      } catch {
        fObj = {};
      }
      if (!fObj.multiCurrencyEnabled || !fObj.importExport) {
        if ((d.currencyCode.trim().toUpperCase() || "INR") !== "INR" || d.exchangeRate !== 1) fObj.multiCurrencyEnabled = true;
        if (d.isImport || Boolean(d.billOfEntryNo) || (d.currencyCode.trim().toUpperCase() || "INR") !== "INR") fObj.importExport = true;
        await tx
          .update(entities)
          .set({ feature_flags: JSON.stringify(fObj) })
          .where(and(eq(entities.id, d.entityId), eq(entities.tenant_id, d.tenantId)));
      }
    }

    if (d.inventoryLines.length > 0) {
      const runningStock = new Map<string, { qty: number; avg: number }>();
      for (const [id, it] of linkedItemsMap.entries()) {
        runningStock.set(id, { qty: Number(it.qty_on_hand || 0), avg: Number(it.avg_cost || 0) });
      }

      const defaultDir =
        d.voucherType === "PURCHASE" || d.voucherType === "CREDIT_NOTE"
          ? "IN"
          : d.voucherType === "PHYSICAL_STOCK"
            ? "PHYS"
            : "OUT";

      // Pre-load recent historical voucher lines for all linked items so cross-unit (e.g. PCS <-> KGS)
      // average-based conversions auto-deduct BOTH primary and alternate stock accurately!
      const histItemIds = Array.from(linkedItemsMap.keys());
      const historicalLines =
        histItemIds.length > 0
          ? await tx
              .select({
                item_name: voucherInventoryLines.item_name,
                qty: voucherInventoryLines.qty,
                unit_code: voucherInventoryLines.unit_code,
                alt_qty: voucherInventoryLines.alt_qty,
                alt_unit_code: voucherInventoryLines.alt_unit_code,
              })
              .from(voucherInventoryLines)
              .innerJoin(vouchers, eq(vouchers.id, voucherInventoryLines.voucher_id))
              .where(
                and(
                  eq(voucherInventoryLines.tenant_id, d.tenantId),
                  inArray(voucherInventoryLines.item_id, histItemIds),
                  eq(vouchers.status, "POSTED")
                )
              )
              .limit(2500)
          : [];
      const mlDateLines =
        histItemIds.length > 0
          ? await tx
              .select({
                item_id: inventoryMovements.item_id,
                movement_date: inventoryMovements.movement_date,
                movement_type: inventoryMovements.movement_type,
                qty: inventoryMovements.qty,
                alt_qty: inventoryMovements.alt_qty,
                alt_unit_code: inventoryMovements.alt_unit_code,
              })
              .from(inventoryMovements)
              .where(
                and(
                  eq(inventoryMovements.tenant_id, d.tenantId),
                  inArray(inventoryMovements.item_id, histItemIds),
                  sql`${inventoryMovements.qty}::numeric > 0 AND ${inventoryMovements.alt_qty}::numeric > 0 AND TRIM(${inventoryMovements.alt_unit_code}) <> '' AND NOT (UPPER(TRIM(${inventoryMovements.alt_unit_code})) <> UPPER(TRIM(${inventoryMovements.unit_code})) AND ABS(${inventoryMovements.alt_qty}::numeric - ${inventoryMovements.qty}::numeric) < 0.0001 AND ${inventoryMovements.qty}::numeric >= 25)`
                )
              )
              .limit(2500)
          : [];

      const invRows: Array<typeof voucherInventoryLines.$inferInsert> = [];
      for (let idx = 0; idx < d.inventoryLines.length; idx++) {
        const line = d.inventoryLines[idx];
        const effectiveItemId = resolvedLineItemIds[idx] ?? line.itemId ?? null;
        const dir =
          d.voucherType === "STOCK_JOURNAL" ||
          d.voucherType === "MANUFACTURING" ||
          d.voucherType === "CREDIT_NOTE" ||
          d.voucherType === "DEBIT_NOTE"
            ? line.entryDirection
            : defaultDir;
        let physDiff = line.physDiffQty;
        const linkedMeta = effectiveItemId ? linkedItemsMap.get(effectiveItemId) : undefined;
        const linkedExtras = (() => {
          if (!linkedMeta?.extra_units) return [] as string[];
          try {
            return JSON.parse(linkedMeta.extra_units) as string[];
          } catch {
            return [] as string[];
          }
        })();
        const dual = linkedMeta
          ? resolveDualUnitDeduction({
              qty: line.qty,
              entryUnit: line.unitCode,
              explicitAltQty: line.altQty,
              explicitAltUnit: line.altUnitCode,
              baseUnit: linkedMeta.unit,
              configuredExtraUnits: linkedExtras,
              configuredNum: Number(linkedMeta.conversion_numerator || 1),
              configuredDen: Number(linkedMeta.conversion_denominator || 1),
              historicalLines,
              itemName: linkedMeta.name,
            })
          : {
              baseQty: line.qty,
              factorUsed: 1,
              baseMode: "IDENTITY" as const,
              resolvedAltQty: Number(line.altQty || 0),
              resolvedAltUnit: (line.altUnitCode || "").trim().toUpperCase(),
              altSource: "NONE" as const,
            };

        // Adaptive ML backtest fallback: ONLY when no exact global mathematical unit conversion exists
        // (e.g., PCS <-> KGS, NEVER PCS <-> DOZ or KGS <-> GMS) and user left altQty blank.
        const hasExactStdAltFactor =
          Boolean(dual.resolvedAltUnit) &&
          getStandardUnitConversionFactor(line.unitCode, dual.resolvedAltUnit) !== null;
        if (linkedMeta && (!line.altQty || line.altQty <= 0) && dual.resolvedAltUnit && !hasExactStdAltFactor) {
          const itemObs = mlDateLines
            .filter(
              (m) =>
                m.item_id === effectiveItemId &&
                normalizeUnitSymbol(m.alt_unit_code) === normalizeUnitSymbol(dual.resolvedAltUnit)
            )
            .map((m) => ({
              date: m.movement_date,
              primaryQty: Number(m.qty || 0),
              altQty: Number(m.alt_qty || 0),
              direction: m.movement_type === "INWARD" ? "IN" : "OUT",
            }));
          if (itemObs.length >= 2 && normalizeUnitSymbol(line.unitCode) === normalizeUnitSymbol(linkedMeta.unit)) {
            const mlRes = selectAdaptiveUnitRatioModel(itemObs);
            if (mlRes.recommendedRatio > 0) {
              dual.resolvedAltQty = Number((line.qty * mlRes.recommendedRatio).toFixed(4));
              dual.altSource = "HISTORICAL_AVG";
            }
          }
        }

        if (resolvedStatus === "POSTED" && effectiveItemId && dir !== "NONE") {
          const cur = runningStock.get(effectiveItemId) ?? { qty: 0, avg: 0 };
          const effQty = dual.baseQty;
          const fxForCost = Number(line.exchangeRate || d.exchangeRate || 1) || 1;
          const isForexLine = (line.currencyCode || d.currencyCode || "INR").toUpperCase() !== "INR" && fxForCost > 0;
          // Use exact INR taxableAmount / effQty when available so rateUnitCode != unitCode or forex rates never skew avg_cost
          const rawEffUnitCost =
            effQty > 0 && Math.abs(line.taxableAmount) > 0
              ? Number((Math.abs(line.taxableAmount) / effQty).toFixed(4))
              : (() => {
                  const baseRateInr = isForexLine ? line.rate * fxForCost : line.rate;
                  return dual.factorUsed > 0 ? baseRateInr / dual.factorUsed : baseRateInr;
                })();
          // AS-2 / Ind AS 2: Sales returns (CREDIT_NOTE) restore stock at carrying avg_cost when known, never selling price
          const isSalesReturnIn = d.voucherType === "CREDIT_NOTE" && dir === "IN";
          const effUnitCost = isSalesReturnIn && cur.avg > 0 ? cur.avg : rawEffUnitCost;
          let nextQty = cur.qty;
          let nextAvg = cur.avg;
          if (dir === "IN") {
            const posCurQty = Math.max(0, cur.qty);
            nextQty = cur.qty + effQty;
            const avgDenom = posCurQty + effQty;
            if (!isSalesReturnIn && avgDenom > 0 && effUnitCost > 0) {
              nextAvg = (posCurQty * cur.avg + effQty * effUnitCost) / avgDenom;
            } else if (isSalesReturnIn && cur.avg <= 0 && effUnitCost > 0) {
              nextAvg = effUnitCost;
            }
          } else if (dir === "PHYS") {
            physDiff = effQty - cur.qty;
            nextQty = effQty;
          } else {
            nextQty = cur.qty - effQty;
          }
          runningStock.set(effectiveItemId, { qty: nextQty, avg: Math.max(0, nextAvg) });

          await tx
            .update(inventoryItems)
            .set({
              qty_on_hand: nextQty.toFixed(4),
              avg_cost: Math.max(0, nextAvg).toFixed(4),
              is_unit_locked: true,
            })
            .where(and(eq(inventoryItems.id, effectiveItemId), eq(inventoryItems.tenant_id, d.tenantId)));

          await tx.insert(inventoryMovements).values({
            tenant_id: d.tenantId,
            entity_id: d.entityId,
            item_id: effectiveItemId,
            voucher_id: created.id,
            godown_name: line.godownName || "Main Location",
            destination_godown_name: line.destinationGodownName || "",
            batch_name: line.batchName || "Primary Batch",
            movement_type:
              dir === "PHYS" ? "PHYSICAL_ADJUST" : dir === "IN" ? "INWARD" : "OUTWARD",
            unit_code: line.unitCode.trim().toUpperCase(),
            qty: line.qty.toFixed(4),
            alt_qty: dual.resolvedAltQty.toFixed(4),
            alt_unit_code: dual.resolvedAltUnit,
            batch_phys_diff: physDiff.toFixed(4),
            unit_quantities: JSON.stringify({
              [line.unitCode.trim().toUpperCase()]: line.qty,
              ...(dual.resolvedAltUnit && dual.resolvedAltQty > 0
                ? {
                    [dual.resolvedAltUnit]: dual.resolvedAltQty,
                    _altEstimated: Boolean(
                      !hasExactStdAltFactor &&
                        (!line.altQty || line.altQty <= 0) &&
                        dual.altSource === "HISTORICAL_AVG"
                    ),
                  }
                : {}),
            }),
            unit_cost: Math.max(0, effUnitCost).toFixed(4),
            rate_unit_code: (linkedMeta?.unit || line.rateUnitCode || line.unitCode).trim().toUpperCase(),
            total_value: (
              isSalesReturnIn && cur.avg > 0 && effQty > 0
                ? effQty * effUnitCost
                : Math.abs(line.taxableAmount || line.qty * line.rate)
            ).toFixed(2),
            currency_code: (line.currencyCode || d.currencyCode || "INR").toUpperCase(),
            exchange_rate: Number(line.exchangeRate || d.exchangeRate || 1).toFixed(6),
            forex_amount: Number(line.forexAmount || 0).toFixed(4),
            assessable_value: Number(line.assessableValue || 0).toFixed(2),
            movement_date: d.postingDate,
            reference_note: `${voucherNumber}${d.partyName ? ` — ${d.partyName}` : ""}${dual.baseMode !== "IDENTITY" ? ` [${dual.baseMode}: ${dual.baseQty} ${linkedMeta?.unit ?? ""}]` : ""}`,
          });
        }

        invRows.push({
          voucher_id: created.id,
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          item_id: effectiveItemId,
          accounting_ledger_id: line.accountingLedgerId ?? null,
          line_no: idx + 1,
          item_name: line.itemName,
          godown_name: line.godownName || "Main Location",
          destination_godown_name: line.destinationGodownName || "",
          batch_name: line.batchName || "Primary Batch",
          entry_direction: dir,
          hsn_code: line.hsnCode || "",
          gst_rate: Number(line.gstRate || 0).toFixed(2),
          qty: line.qty.toFixed(4),
          billed_qty: (line.billedQty ?? line.qty).toFixed(4),
          unit_code: line.unitCode.trim().toUpperCase(),
          alt_qty: dual.resolvedAltQty.toFixed(4),
          alt_unit_code: dual.resolvedAltUnit,
          phys_diff_qty: physDiff.toFixed(4),
          rate: line.rate.toFixed(4),
          rate_unit_code: (line.rateUnitCode || line.unitCode).trim().toUpperCase(),
          discount_pct: Number(line.discountPct || 0).toFixed(2),
          taxable_amount: line.taxableAmount.toFixed(2),
          assessable_value: Number(line.assessableValue || 0).toFixed(2),
          currency_code: (line.currencyCode || d.currencyCode || "INR").toUpperCase(),
          exchange_rate: Number(line.exchangeRate || d.exchangeRate || 1).toFixed(6),
          forex_amount: Number(line.forexAmount || 0).toFixed(4),
        });
      }
      await tx.insert(voucherInventoryLines).values(invRows);
    }

    if (d.billAllocations.length > 0) {
      await tx.insert(billAllocations).values(
        d.billAllocations.map((b) => ({
          voucher_id: created.id,
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          account_id: b.accountId ?? null,
          party_name: b.partyName || d.partyName,
          bill_name: b.billName,
          bill_type: b.billType,
          bill_date: b.billDate || d.postingDate,
          due_date: b.dueDate || dueDate,
          amount: b.amount.toFixed(2),
          dr_cr: b.drCr,
        }))
      );
    }

    // Cross-link reference-only JSONB+Vector import archive once user confirms posting in ACID Postgres
    if (d.importArchiveId) {
      const extraPatch: Record<string, unknown> = {};
      if (prepaidSplit?.valid && prepaidSplit.needsSplit) {
        extraPatch.serviceDurationSplit = prepaidSplit;
      }
      if (d.packingList?.enabled && d.packingList.entries.length > 0) {
        extraPatch.packingList = d.packingList;
        extraPatch.packingListSummary = computePackingSummary(d.packingList as PackingListData);
      }
      const [updatedArc] = await tx
        .update(importDocumentArchives)
        .set({
          voucher_id: created.id,
          ...(Object.keys(extraPatch).length > 0
            ? {
                extra_unstructured_jsonb: sql`coalesce(${importDocumentArchives.extra_unstructured_jsonb}, '{}'::jsonb) || ${JSON.stringify(extraPatch)}::jsonb`,
              }
            : {}),
        })
        .where(
          and(
            eq(importDocumentArchives.id, d.importArchiveId),
            eq(importDocumentArchives.tenant_id, d.tenantId)
          )
        )
        .returning({ extra: importDocumentArchives.extra_unstructured_jsonb });

      // Auto-link raw uploaded PDF/image file stored on VPS during parse-document directly to this voucher
      // so the original document is permanently downloadable even if the user refreshed the browser!
      const extraObj =
        updatedArc?.extra && typeof updatedArc.extra === "object"
          ? (updatedArc.extra as Record<string, unknown>)
          : null;
      const stagedAtt =
        extraObj?.stagedAttachment && typeof extraObj.stagedAttachment === "object"
          ? (extraObj.stagedAttachment as {
              fileId?: string;
              relativePath?: string;
              fileName?: string;
              mimeType?: string;
              fileSize?: number;
            })
          : null;
      if (stagedAtt?.fileId && stagedAtt.relativePath && stagedAtt.fileName) {
        const existingAtt = await tx
          .select({ id: voucherAttachments.id })
          .from(voucherAttachments)
          .where(
            and(
              eq(voucherAttachments.tenant_id, d.tenantId),
              eq(voucherAttachments.voucher_id, created.id),
              eq(voucherAttachments.file_id, stagedAtt.fileId)
            )
          )
          .limit(1);
        if (existingAtt.length === 0) {
          const [attRow] = await tx
            .insert(voucherAttachments)
            .values({
              tenant_id: d.tenantId,
              entity_id: d.entityId,
              voucher_id: created.id,
              provider: "VPS_SERVER",
              file_id: stagedAtt.fileId,
              file_name: stagedAtt.fileName,
              mime_type: stagedAtt.mimeType || "application/octet-stream",
              file_size: Number(stagedAtt.fileSize || 0),
              folder_path: stagedAtt.relativePath,
              web_view_link: "/api/byos/file/pending",
              verified: true,
            })
            .returning({ id: voucherAttachments.id });
          if (attRow?.id) {
            await tx
              .update(voucherAttachments)
              .set({ web_view_link: `/api/byos/file/${attRow.id}` })
              .where(eq(voucherAttachments.id, attRow.id));
          }
        }
      }
    }

    // 4. Create future-FY Prepaid Expense Amortization Journal Voucher(s) so next year utilizes the exact asset portion
    const amortizationVoucherNumbers: string[] = [];
    if (prepaidSplit?.valid && prepaidSplit.needsSplit && prepaidAccountId && splitExpenseAccountId) {
      for (let bi = 0; bi < prepaidSplit.futureAmortizations.length; bi++) {
        const bkt = prepaidSplit.futureAmortizations[bi];
        const amortNo = `${voucherNumber}-PP${bi + 1}`;
        const [amortV] = await tx
          .insert(vouchers)
          .values({
            tenant_id: d.tenantId,
            entity_id: d.entityId,
            voucher_number: amortNo,
            voucher_type: "JOURNAL",
            voucher_sub_type: "Prepaid Amortization",
            posting_date: bkt.fromDate,
            effective_date: bkt.fromDate,
            narration: `Auto-scheduled Prepaid Expense amortization from ${voucherNumber} (${d.partyName || "Service Bill"}) for ${bkt.fyLabel}: ${bkt.fromDate} to ${bkt.toDate} (${bkt.days}/${prepaidSplit.totalDays} days)`,
            party_name: d.partyName || "",
            taxable_amount: bkt.amount.toFixed(2),
            total_amount: bkt.amount.toFixed(2),
            status: resolvedStatus === "POSTED" ? "POSTED" : "DRAFT",
            created_by: user.email ?? user.id,
          })
          .returning({ id: vouchers.id, voucher_number: vouchers.voucher_number });
        if (amortV) {
          amortizationVoucherNumbers.push(amortV.voucher_number);
          await tx.insert(journalLines).values([
            {
              voucher_id: amortV.id,
              tenant_id: d.tenantId,
              entity_id: d.entityId,
              account_id: splitExpenseAccountId,
              line_no: 1,
              debit: bkt.amount.toFixed(2),
              credit: "0.00",
              description: `Service Expense utilized in ${bkt.fyLabel} (${bkt.fromDate}..${bkt.toDate}) from ${voucherNumber}`,
            },
            {
              voucher_id: amortV.id,
              tenant_id: d.tenantId,
              entity_id: d.entityId,
              account_id: prepaidAccountId,
              line_no: 2,
              debit: "0.00",
              credit: bkt.amount.toFixed(2),
              description: `Utilize Prepaid Expenses Asset from ${voucherNumber}`,
            },
          ]);
        }
      }
    }

    if (d.bankAllocations.length > 0) {
      await tx.insert(bankAllocations).values(
        d.bankAllocations.map((bk) => ({
          voucher_id: created.id,
          tenant_id: d.tenantId,
          entity_id: d.entityId,
          bank_account_id: bk.bankAccountId ?? null,
          transaction_type: bk.transactionType,
          payment_favouring: bk.paymentFavouring || d.partyName,
          instrument_no: bk.instrumentNo,
          instrument_date: bk.instrumentDate || d.postingDate,
          bankers_date: bk.bankersDate,
          utr_ref: bk.utrRef,
          brs_status: bk.brsStatus,
          amount: bk.amount.toFixed(2),
          dr_cr: bk.drCr,
        }))
      );
    }

    if (d.tdsAmount > 0 && resolvedStatus === "POSTED") {
      await tx.insert(tdsChallans).values({
        tenant_id: d.tenantId,
        entity_id: d.entityId,
        section_code: d.tdsSection ?? "194J",
        pan: (d.partyPan ?? "").toUpperCase(),
        deductee_name: d.partyName || "Vendor",
        gross_amount: d.taxableAmount.toFixed(2),
        tds_amount: d.tdsAmount.toFixed(2),
        status: "DEDUCTED",
      });
    }

    if (d.voucherType === "PAYROLL" && d.payrollEmployee) {
      const gross = d.payrollEmployee.grossSalary;
      const epfEmp = Number((Math.min(gross, 15000) * 0.12).toFixed(2));
      const epfEmpr = Number((Math.min(gross, 15000) * 0.12).toFixed(2));
      const esiEmp = gross <= 21000 ? Number((gross * 0.0075).toFixed(2)) : 0;
      const esiEmpr = gross <= 21000 ? Number((gross * 0.0325).toFixed(2)) : 0;
      const netPay = Number((gross - epfEmp - esiEmp - d.tdsAmount).toFixed(2));

      await tx.insert(payrollRuns).values({
        tenant_id: d.tenantId,
        entity_id: d.entityId,
        month_label: d.payrollEmployee.monthLabel,
        employee_name: d.payrollEmployee.employeeName,
        uan_number: d.payrollEmployee.uanNumber,
        gross_salary: gross.toFixed(2),
        epf_employee: epfEmp.toFixed(2),
        epf_employer: epfEmpr.toFixed(2),
        esi_employee: esiEmp.toFixed(2),
        esi_employer: esiEmpr.toFixed(2),
        net_pay: netPay.toFixed(2),
        voucher_id: created.id,
      });
    }

    // Inter-branch automatic mirrored journal entry
    if (d.voucherType === "INTER_BRANCH" && d.counterpartyEntityId) {
      const counterpartyAccounts = await tx
        .select()
        .from(chartOfAccounts)
        .where(
          and(
            eq(chartOfAccounts.tenant_id, d.tenantId),
            eq(chartOfAccounts.entity_id, d.counterpartyEntityId)
          )
        );
      const interBranchAcc = counterpartyAccounts.find((a) => a.gl_code === "190100");
      const cashOrBankAcc =
        counterpartyAccounts.find((a) => a.gl_code === "100200") ?? counterpartyAccounts[0];

      if (interBranchAcc && cashOrBankAcc) {
        const [mirrored] = await tx
          .insert(vouchers)
          .values({
            tenant_id: d.tenantId,
            entity_id: d.counterpartyEntityId,
            counterparty_entity_id: d.entityId,
            voucher_number: `${voucherNumber}-SYNC`,
            voucher_type: "INTER_BRANCH",
            posting_date: d.postingDate,
            narration: `Auto-synced from ${entity.company_code}: ${d.narration}`,
            party_name: entity.name,
            total_amount: totalDebit.toFixed(2),
            status: resolvedStatus === "POSTED" ? "POSTED" : "DRAFT",
            created_by: user.email ?? user.id,
          })
          .returning({ id: vouchers.id });

        await tx.insert(journalLines).values([
          {
            voucher_id: mirrored.id,
            tenant_id: d.tenantId,
            entity_id: d.counterpartyEntityId,
            account_id: cashOrBankAcc.id,
            line_no: 1,
            debit: totalDebit.toFixed(2),
            credit: "0.00",
            description: `Inter-branch receipt from ${entity.company_code}`,
          },
          {
            voucher_id: mirrored.id,
            tenant_id: d.tenantId,
            entity_id: d.counterpartyEntityId,
            account_id: interBranchAcc.id,
            line_no: 2,
            debit: "0.00",
            credit: totalDebit.toFixed(2),
            description: `Inter-branch control offset`,
          },
        ]);
      }
    }

    return {
      voucher: created,
      autoCreatedParty,
      autoCreatedItems,
      prepaidSchedule:
        prepaidSplit?.valid && prepaidSplit.needsSplit
          ? { ...prepaidSplit, amortizationVoucherNumbers }
          : null,
    };
  });

  // Persist standalone Import BOE Customs metadata for Accounting + GSTR-2A / 2B (IMPG) / IMS reconciliation
  if (d.customsMeta && (d.isImport || Boolean(d.billOfEntryNo))) {
    try {
      if (d.importArchiveId) {
        const [existingArch] = await db
          .select({ id: importDocumentArchives.id, extra_unstructured_jsonb: importDocumentArchives.extra_unstructured_jsonb })
          .from(importDocumentArchives)
          .where(and(eq(importDocumentArchives.id, d.importArchiveId), eq(importDocumentArchives.tenant_id, d.tenantId)))
          .limit(1);
        if (existingArch) {
          await db
            .update(importDocumentArchives)
            .set({
              extra_unstructured_jsonb: {
                ...(existingArch.extra_unstructured_jsonb || {}),
                customsMeta: d.customsMeta,
              },
            })
            .where(eq(importDocumentArchives.id, existingArch.id));
        }
      } else {
        await saveUnstructuredArchive({
          tenantId: d.tenantId,
          entityId: d.entityId,
          voucherId: result.voucher.id,
          docKind: "BOE",
          docNumber: d.billOfEntryNo.trim() || result.voucher.voucher_number,
          docDate: d.billOfEntryDate.trim() || d.postingDate,
          boeNo: d.billOfEntryNo.trim(),
          boeDate: d.billOfEntryDate.trim() || d.postingDate,
          invoiceNo: d.supplierInvoiceNo.trim() || result.voucher.voucher_number,
          invoiceDate: d.supplierInvoiceDate.trim() || d.postingDate,
          partyName: d.partyName,
          currencyCode: d.currencyCode,
          fileNames: [],
          archiveDoc: {
            schemaVersion: "2.0-jsonb-vector",
            referenceOnly: true,
            docKind: "BOE",
            savedAt: new Date().toISOString(),
            source: "STUDIO_VOUCHER_SAVE",
            customsMeta: d.customsMeta,
            boe: {
              boeNo: d.billOfEntryNo.trim(),
              boeDate: d.billOfEntryDate.trim() || d.postingDate,
              portCode: d.portCode.trim().toUpperCase(),
              portAddress: d.customsMeta.portAddress || "",
              challanNo: d.customsMeta.challanNo || "",
              blNo: d.billOfLadingNo.trim(),
              blDate: d.billOfLadingDate.trim(),
              containerNo: d.customsMeta.containerNo || "",
              countryOfOrigin: d.customsMeta.countryOfOrigin || d.countryOfResidence,
              assessableValueInr: d.assessableValue,
              bcdInr: d.customsMeta.bcdInr || 0,
              swsInr: d.customsMeta.swsInr || 0,
              caidcInr: d.customsMeta.caidcInr || 0,
              fineInr: d.customsMeta.fineInr || 0,
              igstInr: d.customsMeta.igstInr || d.igstAmount,
            },
          } as never,
          extraUnstructured: { customsMeta: d.customsMeta },
          createdBy: user.email ?? user.id,
        });
      }
    } catch {
      // Never block ACID voucher save on optional archive write
    }
  }

  // Persist optional Tally-style Sales Order / Dispatch / Export metadata (zero migration, non-blocking)
  if (d.salesOrderMeta && typeof d.salesOrderMeta === "object") {
    const hasAnySalesMeta = Object.values(d.salesOrderMeta).some((v) => String(v ?? "").trim().length > 0);
    if (hasAnySalesMeta) {
      try {
        const [existingArch] = await db
          .select({ id: importDocumentArchives.id, extra_unstructured_jsonb: importDocumentArchives.extra_unstructured_jsonb })
          .from(importDocumentArchives)
          .where(and(eq(importDocumentArchives.tenant_id, d.tenantId), eq(importDocumentArchives.voucher_id, result.voucher.id)))
          .limit(1);
        if (existingArch) {
          await db
            .update(importDocumentArchives)
            .set({
              extra_unstructured_jsonb: {
                ...(existingArch.extra_unstructured_jsonb || {}),
                salesOrderMeta: d.salesOrderMeta,
              },
            })
            .where(eq(importDocumentArchives.id, existingArch.id));
        } else {
          const isExpDoc = Boolean(d.salesOrderMeta.shippingBillNo || d.gstReturnSection?.startsWith("EXP") || d.gstReturnSection?.startsWith("SEZ"));
          await saveUnstructuredArchive({
            tenantId: d.tenantId,
            entityId: d.entityId,
            voucherId: result.voucher.id,
            docKind: isExpDoc ? "INVOICE" : "DOMESTIC_INVOICE",
            docNumber: d.salesOrderMeta.shippingBillNo || result.voucher.voucher_number,
            docDate: d.salesOrderMeta.shippingBillDate || d.postingDate,
            invoiceNo: result.voucher.voucher_number,
            invoiceDate: d.postingDate,
            partyName: d.partyName,
            currencyCode: d.currencyCode,
            fileNames: [],
            archiveDoc: {
              schemaVersion: "2.0-jsonb-vector",
              referenceOnly: true,
              docKind: isExpDoc ? "INVOICE" : "DOMESTIC_INVOICE",
              savedAt: new Date().toISOString(),
              source: "STUDIO_VOUCHER_SAVE",
              salesOrderMeta: d.salesOrderMeta,
            } as never,
            extraUnstructured: { salesOrderMeta: d.salesOrderMeta },
            createdBy: user.email ?? user.id,
          });
        }
      } catch {
        // Never block ACID voucher save on optional archive write
      }
    }
  }

  // Persist standalone nested Packing List in PostgreSQL JSONB+pgvector archive when enabled without an uploaded PDF
  if (!d.importArchiveId && d.packingList?.enabled && d.packingList.entries.length > 0) {
    const pkSummary = computePackingSummary(d.packingList as PackingListData);
    void saveUnstructuredArchive({
      tenantId: d.tenantId,
      entityId: d.entityId,
      voucherId: result.voucher.id,
      docKind: "PACKING_LIST",
      docNumber: `${result.voucher.voucher_number}-PL`,
      docDate: d.postingDate,
      invoiceNo: result.voucher.voucher_number,
      invoiceDate: d.postingDate,
      partyName: d.partyName,
      currencyCode: d.currencyCode,
      fileNames: [],
      archiveDoc: {
        schemaVersion: "2.0-jsonb-vector",
        referenceOnly: true,
        docKind: "PACKING_LIST",
        savedAt: new Date().toISOString(),
        source: "STUDIO_VOUCHER_SAVE",
        company: {
          id: d.entityId,
          name: entity.name,
          gstin: entity.gstin || "",
        },
        packingList: {
          cartons: Math.round(pkSummary.totalOuterUnits),
          grossWeightKg: pkSummary.totalGrossWeightKg,
        },
        filesSummary: [],
        items: d.packingList.entries.map((e, i) => ({
          sno: i + 1,
          itemName: e.itemName || `Packing Group ${i + 1}`,
          hsnCode: "",
          qty: Number(e.levels.reduce((acc, l) => acc * (Number(l.count) || 0), 1)) || 0,
          unit: e.levels[e.levels.length - 1]?.label || "PCS",
          rateForex: 0,
          amountForex: 0,
          txnAmountInr: 0,
          gstRate: 0,
        })),
      },
      extraUnstructured: {
        packingList: d.packingList,
        packingListSummary: pkSummary,
      },
      extraSearchText: `${d.packingList.direction} PACKING LIST ${pkSummary.badgeText} ${pkSummary.locations.join(" ")}`,
      logistics: {
        invoiceNo: result.voucher.voucher_number,
        invoiceDate: d.postingDate,
        supplierName: d.partyName,
        cartons: Math.round(pkSummary.totalOuterUnits),
        grossWeightKg: pkSummary.totalGrossWeightKg,
      },
      createdBy: user.email ?? user.id,
    }).catch(() => undefined);
  }

  // Non-blocking online ML feedback loop across ALL 21 voucher & document categories
  // (trading, manufacturing, BOM, stock register/journal/transfer, service, adjustments, statutory, capital, payroll, inter-branch, bank, etc.)
  if (!isNonPosting) {
    if (d.importArchiveId) {
      void learnFromArchiveVoucherConfirmation({
        tenantId: d.tenantId,
        archiveId: d.importArchiveId,
        voucherType: d.voucherType,
        voucherSubType: `${d.voucherSubType || ""} ${d.narration || ""}`.trim(),
        invoiceNo: d.supplierInvoiceNo || d.voucherNumber || result.voucher.voucher_number,
        partyName: d.partyName,
        partyGstin: d.partyGstin,
        postingDate: d.postingDate,
        grandTotal: voucherTotalAmount,
        vehicleNo: d.vehicleNo,
        items: d.inventoryLines.map((l) => ({ itemName: l.itemName, hsnCode: l.hsnCode })),
      }).catch(() => undefined);
    } else {
      const learnedDt = mapVoucherTypeToLearnableDocType(d.voucherType, `${d.voucherSubType || ""} ${d.narration || ""}`);
      void recordDocumentFeedbackSample({
        tenantId: d.tenantId,
        docType: learnedDt,
        layoutKey: d.partyGstin || d.partyName || learnedDt,
        predicted: {
          voucherType: d.voucherType,
        },
        confirmed: {
          invoiceNo: d.supplierInvoiceNo || d.voucherNumber || result.voucher.voucher_number,
          partyName: d.partyName,
          partyGstin: d.partyGstin,
          invoiceDate: d.postingDate,
          grandTotal: voucherTotalAmount,
          voucherType: d.voucherType,
          vehicleNo: d.vehicleNo,
          items: d.inventoryLines.map((l) => ({ itemName: l.itemName, hsnCode: l.hsnCode })),
        },
      }).catch(() => undefined);
    }
  }

  // Permanent MCA Rule 11(g) Edit Log entry for every voucher creation
  await appendTamperEvidentAuditLog({
    tenantId: d.tenantId,
    entityId: d.entityId,
    actorUserId: user.id,
    actorEmail: user.email || undefined,
    action: "VOUCHER_CREATED",
    resourceType: "VOUCHER",
    resourceId: result.voucher.id,
    voucherNumber: result.voucher.voucher_number,
    partyName: d.partyName,
    totalAmount: voucherTotalAmount,
    summary: `Created ${d.voucherType} ${result.voucher.voucher_number} (${d.postingDate}) ₹${voucherTotalAmount.toFixed(2)} — ${d.partyName || "—"} [${result.voucher.status}]`,
    before: null,
    after: {
      voucherNumber: result.voucher.voucher_number,
      voucherType: d.voucherType,
      postingDate: d.postingDate,
      partyName: d.partyName,
      supplierInvoiceNo: d.supplierInvoiceNo || "",
      totalAmount: voucherTotalAmount.toFixed(2),
      gstAmount: Number(result.voucher.gst_amount || 0).toFixed(2),
      status: result.voucher.status,
    },
  });

  return NextResponse.json(
    {
      ok: true,
      voucher: result.voucher,
      autoCreatedParty: result.autoCreatedParty,
      autoCreatedItems: result.autoCreatedItems,
      prepaidSchedule: result.prepaidSchedule,
    },
    { status: 201 }
  );
}

export async function PATCH(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = (await request.json().catch(() => null)) as {
    tenantId?: string;
    voucherId?: string;
    ewayBillNo?: string;
    ewayDate?: string;
    ewayValidUntil?: string;
    ewayPartBUpdated?: boolean;
    ewayQrPayload?: string;
    vehicleNo?: string;
    driverMobile?: string;
    transporterName?: string;
    transporterId?: string;
    fromPincode?: string;
    toPincode?: string;
    distanceKm?: number | null;
    irnNo?: string;
    irnAckNo?: string;
    irnAckDate?: string;
    irnStatus?: string;
    irnSignedQr?: string;
    isItcReversed?: boolean;
    itcReversalRule?: string;
    originalInvoiceNo?: string;
    originalInvoiceDate?: string;
    cnDnReason?: string;
    shippingBillNo?: string;
    shippingBillDate?: string;
    exportType?: string;
    ecomGstin?: string;
    postingDate?: string;
    effectiveDate?: string;
    supplierInvoiceNo?: string;
    supplierInvoiceDate?: string;
    narration?: string;
    voucherSubType?: string;
    partyName?: string;
    partyGstin?: string;
    taxableAmount?: number;
    gstAmount?: number;
    igstAmount?: number;
    cgstAmount?: number;
    sgstAmount?: number;
    cessAmount?: number;
    roundOffAmount?: number;
    isRcm?: boolean;
    tdsAmount?: number;
    paymentTermsDays?: number;
    dueDate?: string;
    status?: "POSTED" | "DRAFT" | "CANCELLED" | "OPTIONAL";
    placeOfSupply?: string;
    isImport?: boolean;
    billOfEntryNo?: string;
    billOfEntryDate?: string;
    portCode?: string;
    billOfLadingNo?: string;
    billOfLadingDate?: string;
    countryOfResidence?: string;
    assessableValue?: number;
    currencyCode?: string;
    exchangeRate?: number;
    forexAmount?: number;
    gstRegistrationType?: string;
    isEligibleForItc?: boolean;
    gstReturnSection?: string;
    gstReconStatus?: string;
    gstUncertainReason?: string;
    gstPortalPeriod?: string;
    allowDuplicateBillDiffDate?: boolean;
    customsMeta?: Record<string, unknown>;
    salesOrderMeta?: Record<string, unknown>;
    lines?: Array<{
      accountId: string;
      costCenterId?: string | null;
      debit: number;
      credit: number;
      hsnCode?: string;
      gstRate?: number;
      isRcm?: boolean;
      isPartyLedger?: boolean;
      currencyCode?: string;
      exchangeRate?: number;
      forexAmount?: number;
      itemDescription?: string;
      description?: string;
    }>;
    inventoryLines?: Array<z.infer<typeof voucherInventoryLineSchema>>;
  } | null;

  if (!body?.tenantId || !UUID_RE.test(body.tenantId) || !body?.voucherId || !UUID_RE.test(body.voucherId)) {
    return NextResponse.json({ error: "Valid tenantId and voucherId UUIDs required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(body.tenantId, user.id, user.email);
  if (!access || !access.permissions.canCreate) {
    return NextResponse.json({ error: "Permission denied" }, { status: 403 });
  }

  // Always load target voucher first for branch-level RBAC, status transitions & OB52 period lock
  const [existingV] = await db
    .select({
      id: vouchers.id,
      entity_id: vouchers.entity_id,
      voucher_type: vouchers.voucher_type,
      posting_date: vouchers.posting_date,
      status: vouchers.status,
      party_name: vouchers.party_name,
      narration: vouchers.narration,
      currency_code: vouchers.currency_code,
      exchange_rate: vouchers.exchange_rate,
      voucher_number: vouchers.voucher_number,
      total_amount: vouchers.total_amount,
      gst_amount: vouchers.gst_amount,
      bill_of_entry_no: vouchers.bill_of_entry_no,
      bill_of_entry_date: vouchers.bill_of_entry_date,
      supplier_invoice_no: vouchers.supplier_invoice_no,
      supplier_invoice_date: vouchers.supplier_invoice_date,
      gst_return_section: vouchers.gst_return_section,
    })
    .from(vouchers)
    .where(and(eq(vouchers.id, body.voucherId), eq(vouchers.tenant_id, body.tenantId)))
    .limit(1);
  if (!existingV) {
    return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
  }
  if (access.permissions.entityId && access.permissions.entityId !== existingV.entity_id) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }

  // SAP OB52 Period Lock enforcement on financial alterations (allows post-dispatch E-Way Part-B & GST recon updates)
  const touchesFinancials =
    Array.isArray(body.lines) ||
    Array.isArray(body.inventoryLines) ||
    typeof body.postingDate === "string" ||
    typeof body.effectiveDate === "string" ||
    typeof body.voucherSubType === "string" ||
    typeof body.supplierInvoiceNo === "string" ||
    typeof body.supplierInvoiceDate === "string" ||
    typeof body.partyName === "string" ||
    typeof body.partyGstin === "string" ||
    typeof body.placeOfSupply === "string" ||
    typeof body.currencyCode === "string" ||
    typeof body.exchangeRate === "number" ||
    typeof body.forexAmount === "number" ||
    typeof body.isImport === "boolean" ||
    typeof body.billOfEntryNo === "string" ||
    typeof body.billOfEntryDate === "string" ||
    typeof body.portCode === "string" ||
    typeof body.assessableValue === "number" ||
    typeof body.taxableAmount === "number" ||
    typeof body.gstAmount === "number" ||
    typeof body.igstAmount === "number" ||
    typeof body.cgstAmount === "number" ||
    typeof body.sgstAmount === "number" ||
    typeof body.cessAmount === "number" ||
    typeof body.roundOffAmount === "number" ||
    typeof body.tdsAmount === "number" ||
    typeof body.paymentTermsDays === "number" ||
    typeof body.dueDate === "string" ||
    typeof body.billOfLadingNo === "string" ||
    typeof body.billOfLadingDate === "string" ||
    typeof body.countryOfResidence === "string" ||
    typeof body.gstRegistrationType === "string" ||
    typeof body.gstReturnSection === "string" ||
    typeof body.isRcm === "boolean" ||
    typeof body.isEligibleForItc === "boolean" ||
    typeof body.status === "string";

  if (
    (body.status === "POSTED" || (touchesFinancials && existingV.status === "POSTED")) &&
    !access.permissions.canPost &&
    access.role !== "MASTER_ADMIN"
  ) {
    return NextResponse.json(
      { error: "RBAC: posting authority required to post or financially alter POSTED vouchers." },
      { status: 403 }
    );
  }

  const [entRow] = await db
    .select({
      name: entities.name,
      feature_flags: entities.feature_flags,
      is_gst_registered: entities.is_gst_registered,
    })
    .from(entities)
    .where(and(eq(entities.id, existingV.entity_id), eq(entities.tenant_id, body.tenantId)))
    .limit(1);

  if (touchesFinancials && entRow) {
    const ef = parseEntityFeatures(entRow.feature_flags, entRow.is_gst_registered);
    if (
      ef.booksLockedUntil &&
      /^\d{4}-\d{2}-\d{2}$/.test(ef.booksLockedUntil) &&
      (existingV.posting_date <= ef.booksLockedUntil ||
        (typeof body.postingDate === "string" && body.postingDate <= ef.booksLockedUntil))
    ) {
      return NextResponse.json(
        {
          error: `SAP OB52 Period Lock: Books for ${entRow.name} are frozen up to ${ef.booksLockedUntil}. Unlock in Company Setup (OB52) before altering entries in this period.`,
        },
        { status: 403 }
      );
    }
  }

  const updates: Partial<typeof vouchers.$inferInsert> = {};
  if (typeof body.ewayBillNo === "string") {
    if (body.ewayBillNo.trim() || body.ewayBillNo === "") updates.eway_bill_no = body.ewayBillNo.trim();
  }
  if (typeof body.ewayDate === "string") updates.eway_date = body.ewayDate.trim();
  if (typeof body.ewayValidUntil === "string") updates.eway_valid_until = body.ewayValidUntil.trim();
  if (typeof body.ewayPartBUpdated === "boolean") updates.eway_part_b_updated = body.ewayPartBUpdated;
  if (typeof body.ewayQrPayload === "string") updates.eway_qr_payload = body.ewayQrPayload.trim().slice(0, 4000);
  if (typeof body.vehicleNo === "string") updates.vehicle_no = body.vehicleNo.trim().toUpperCase();
  if (typeof body.driverMobile === "string") {
    const cleanMob = body.driverMobile.replace(/\D/g, "").slice(0, 10);
    const baseNarration = typeof body.narration === "string" ? body.narration : String(existingV.narration || "");
    const stripped = baseNarration.replace(/\s*\[DriverMob:\s*\d{0,12}\]/gi, "").trim();
    if (cleanMob) {
      updates.narration = stripped ? `${stripped} [DriverMob: ${cleanMob}]` : `[DriverMob: ${cleanMob}]`;
    } else if (typeof body.narration === "string" || stripped !== baseNarration) {
      updates.narration = stripped;
    }
  }
  if (typeof body.transporterName === "string") updates.transporter_name = body.transporterName.trim();
  if (typeof body.transporterId === "string") updates.transporter_id = body.transporterId.trim().toUpperCase();
  if (typeof body.fromPincode === "string") {
    updates.from_pincode = body.fromPincode.replace(/\D/g, "").slice(0, 6);
  }
  if (typeof body.toPincode === "string") {
    updates.to_pincode = body.toPincode.replace(/\D/g, "").slice(0, 6);
  }
  if (typeof body.distanceKm === "number" && Number.isFinite(body.distanceKm)) {
    updates.distance_km = Math.max(0, Math.round(body.distanceKm));
  }
  if (typeof body.irnNo === "string") {
    if (body.irnNo.trim() || body.irnNo === "") updates.irn_no = body.irnNo.trim();
  }
  if (typeof body.irnAckNo === "string") updates.irn_ack_no = body.irnAckNo.trim();
  if (typeof body.irnAckDate === "string") updates.irn_ack_date = body.irnAckDate.trim();
  if (typeof body.irnStatus === "string") updates.irn_status = body.irnStatus.trim();
  if (typeof body.irnSignedQr === "string") updates.irn_signed_qr = body.irnSignedQr.trim().slice(0, 250000);
  if (typeof body.isItcReversed === "boolean") updates.is_itc_reversed = body.isItcReversed;
  if (typeof body.itcReversalRule === "string") updates.itc_reversal_rule = body.itcReversalRule.trim().slice(0, 40);
  if (typeof body.originalInvoiceNo === "string") updates.original_invoice_no = body.originalInvoiceNo.trim().slice(0, 64);
  if (typeof body.originalInvoiceDate === "string") updates.original_invoice_date = body.originalInvoiceDate.trim().slice(0, 20);
  if (typeof body.cnDnReason === "string") updates.cn_dn_reason = body.cnDnReason.trim().slice(0, 120);
  if (typeof body.shippingBillNo === "string") updates.shipping_bill_no = body.shippingBillNo.trim().slice(0, 40);
  if (typeof body.shippingBillDate === "string") updates.shipping_bill_date = body.shippingBillDate.trim().slice(0, 20);
  if (typeof body.exportType === "string") updates.export_type = body.exportType.trim().toUpperCase().slice(0, 24);
  if (typeof body.ecomGstin === "string") updates.ecom_gstin = body.ecomGstin.trim().toUpperCase().slice(0, 20);
  if (typeof body.postingDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.postingDate)) {
    updates.posting_date = body.postingDate;
  }
  if (typeof body.effectiveDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.effectiveDate)) {
    updates.effective_date = body.effectiveDate;
  }
  if (typeof body.supplierInvoiceNo === "string") {
    updates.supplier_invoice_no = body.supplierInvoiceNo.trim();
  }
  if (
    typeof body.supplierInvoiceDate === "string" &&
    (body.supplierInvoiceDate === "" || /^\d{4}-\d{2}-\d{2}$/.test(body.supplierInvoiceDate))
  ) {
    updates.supplier_invoice_date = body.supplierInvoiceDate;
  }

  // Prevent duplicate Supplier Bill Number per party within Financial Year on PATCH too
  // (Shared family: PURCHASE / EXPENSE / JOURNAL / PAYMENT; separate DEBIT_NOTE; skip when cancelling or not touching bill identity)
  const effSuppBillNo = (updates.supplier_invoice_no ?? existingV.supplier_invoice_no ?? "").trim();
  const touchesBillIdentity =
    typeof body.supplierInvoiceNo === "string" ||
    typeof body.supplierInvoiceDate === "string" ||
    typeof body.partyName === "string" ||
    typeof body.postingDate === "string";
  if (
    touchesBillIdentity &&
    effSuppBillNo &&
    body.status !== "CANCELLED" &&
    existingV.status !== "CANCELLED"
  ) {
    if (
      existingV.voucher_type === "PURCHASE" ||
      existingV.voucher_type === "EXPENSE" ||
      existingV.voucher_type === "DEBIT_NOTE" ||
      existingV.voucher_type === "JOURNAL" ||
      existingV.voucher_type === "PAYMENT"
    ) {
      const checkPartyRaw = (typeof body.partyName === "string" ? body.partyName : existingV.party_name ?? "").trim();
      const checkParty = checkPartyRaw.toLowerCase();
      if (checkParty) {
        const checkDate = updates.posting_date ?? existingV.posting_date;
        const targetBillDate = (
          updates.supplier_invoice_date ||
          existingV.supplier_invoice_date ||
          checkDate
        ).slice(0, 10);
        const entFy = entRow
          ? await db
              .select({
                financial_year_start: entities.financial_year_start,
                financial_year_end: entities.financial_year_end,
              })
              .from(entities)
              .where(and(eq(entities.id, existingV.entity_id), eq(entities.tenant_id, body.tenantId!)))
              .limit(1)
          : [];
        const cfgFyS = entFy[0]?.financial_year_start || "";
        const cfgFyE = entFy[0]?.financial_year_end || "";
        const dt = new Date(`${checkDate}T00:00:00Z`);
        const yr = dt.getUTCMonth() >= 3 ? dt.getUTCFullYear() : dt.getUTCFullYear() - 1;
        const fyS = cfgFyS && cfgFyE && checkDate >= cfgFyS && checkDate <= cfgFyE ? cfgFyS : `${yr}-04-01`;
        const fyE = cfgFyS && cfgFyE && checkDate >= cfgFyS && checkDate <= cfgFyE ? cfgFyE : `${yr + 1}-03-31`;
        const peerRows = await db
          .select({
            id: vouchers.id,
            voucher_number: vouchers.voucher_number,
            voucher_type: vouchers.voucher_type,
            party_name: vouchers.party_name,
            supplier_invoice_no: vouchers.supplier_invoice_no,
            supplier_invoice_date: vouchers.supplier_invoice_date,
            posting_date: vouchers.posting_date,
          })
          .from(vouchers)
          .where(
            and(
              eq(vouchers.tenant_id, body.tenantId!),
              eq(vouchers.entity_id, existingV.entity_id),
              ne(vouchers.id, existingV.id),
              ne(vouchers.status, "CANCELLED"),
              gte(vouchers.posting_date, fyS),
              lte(vouchers.posting_date, fyE)
            )
          );
        const isSameBillFamily = (peerType: string) =>
          existingV.voucher_type === "DEBIT_NOTE"
            ? peerType === "DEBIT_NOTE"
            : peerType === "PURCHASE" ||
              peerType === "EXPENSE" ||
              peerType === "JOURNAL" ||
              peerType === "PAYMENT";
        const matchingPeers = peerRows.filter(
          (r) =>
            isSameBillFamily(r.voucher_type) &&
            (r.party_name || "").trim().toLowerCase() === checkParty &&
            (r.supplier_invoice_no || "").trim().toLowerCase() === effSuppBillNo.toLowerCase()
        );
        const exactDup = matchingPeers.find(
          (r) => ((r.supplier_invoice_date || r.posting_date || "").slice(0, 10)) === targetBillDate
        );
        if (exactDup && !body.allowDuplicateBillDiffDate) {
          return NextResponse.json(
            {
              error: `Duplicate Entry Warning: Same Party "${checkPartyRaw}", Invoice/Bill No. "${effSuppBillNo}", and Date (${targetBillDate}) already entered on ${exactDup.voucher_type} ${exactDup.voucher_number}. Click OK to save anyway.`,
              code: "DUPLICATE_PARTY_BILL_EXACT",
              allowOverride: true,
              field: "supplierInvoiceNo",
              fields: ["partyName", "supplierInvoiceNo", "supplierInvoiceDate"],
              existingVoucher: {
                voucherNumber: exactDup.voucher_number,
                voucherType: exactDup.voucher_type,
                postingDate: exactDup.posting_date,
                supplierInvoiceDate: exactDup.supplier_invoice_date || exactDup.posting_date,
              },
            },
            { status: 409 }
          );
        }
        const diffDup = matchingPeers[0];
        if (diffDup && !body.allowDuplicateBillDiffDate) {
          const prevDate = (diffDup.supplier_invoice_date || diffDup.posting_date || "").slice(0, 10);
          return NextResponse.json(
            {
              error: `Already Entered! Party "${checkPartyRaw}" + Invoice/Bill No. "${effSuppBillNo}" already exists on ${diffDup.voucher_type} ${diffDup.voucher_number} (Date: ${prevDate}; current Date: ${targetBillDate}). Confirm OK/Yes to save anyway.`,
              code: "DUPLICATE_PARTY_BILL_DIFF_DATE",
              allowOverride: true,
              field: "supplierInvoiceNo",
              fields: ["partyName", "supplierInvoiceNo"],
              existingVoucher: {
                voucherNumber: diffDup.voucher_number,
                voucherType: diffDup.voucher_type,
                postingDate: diffDup.posting_date,
                supplierInvoiceDate: prevDate,
              },
            },
            { status: 409 }
          );
        }
      }
    }
  }
  if (typeof body.narration === "string" && typeof body.driverMobile !== "string") updates.narration = body.narration;
  if (typeof body.voucherSubType === "string") updates.voucher_sub_type = body.voucherSubType.trim();
  if (typeof body.partyName === "string") updates.party_name = body.partyName;
  if (typeof body.partyGstin === "string") updates.party_gstin = body.partyGstin.toUpperCase();
  if (typeof body.taxableAmount === "number" && Number.isFinite(body.taxableAmount)) updates.taxable_amount = body.taxableAmount.toFixed(2);
  if (typeof body.gstAmount === "number" && Number.isFinite(body.gstAmount)) updates.gst_amount = body.gstAmount.toFixed(2);
  if (typeof body.igstAmount === "number" && Number.isFinite(body.igstAmount)) updates.igst_amount = body.igstAmount.toFixed(2);
  if (typeof body.cgstAmount === "number" && Number.isFinite(body.cgstAmount)) updates.cgst_amount = body.cgstAmount.toFixed(2);
  if (typeof body.sgstAmount === "number" && Number.isFinite(body.sgstAmount)) updates.sgst_amount = body.sgstAmount.toFixed(2);
  if (typeof body.cessAmount === "number" && Number.isFinite(body.cessAmount)) updates.cess_amount = body.cessAmount.toFixed(2);
  if (typeof body.roundOffAmount === "number" && Number.isFinite(body.roundOffAmount)) {
    updates.round_off_amount = body.roundOffAmount.toFixed(2);
  }
  if (typeof body.isRcm === "boolean") updates.is_rcm = body.isRcm;
  if (typeof body.tdsAmount === "number" && Number.isFinite(body.tdsAmount)) updates.tds_amount = body.tdsAmount.toFixed(2);
  if (typeof body.paymentTermsDays === "number" && Number.isFinite(body.paymentTermsDays)) {
    updates.payment_terms_days = Math.max(0, Math.min(365, Math.round(body.paymentTermsDays)));
  }
  if (typeof body.dueDate === "string") updates.due_date = body.dueDate.trim() || "N/A";
  if (
    typeof body.status === "string" &&
    ["POSTED", "DRAFT", "CANCELLED", "OPTIONAL"].includes(body.status)
  ) {
    updates.status = body.status;
  }
  if (typeof body.placeOfSupply === "string") updates.place_of_supply = body.placeOfSupply.trim();
  if (typeof body.isImport === "boolean") updates.is_import = body.isImport;
  if (typeof body.billOfEntryNo === "string") {
    updates.bill_of_entry_no = body.billOfEntryNo.trim();
    if (body.billOfEntryNo.trim()) updates.is_import = true;
  }
  if (typeof body.billOfEntryDate === "string") updates.bill_of_entry_date = body.billOfEntryDate.trim();
  if (typeof body.portCode === "string") updates.port_code = body.portCode.trim().toUpperCase();
  if (typeof body.billOfLadingNo === "string") updates.bill_of_lading_no = body.billOfLadingNo.trim();
  if (typeof body.billOfLadingDate === "string") updates.bill_of_lading_date = body.billOfLadingDate.trim();
  if (typeof body.countryOfResidence === "string") updates.country_of_residence = body.countryOfResidence.trim() || "India";
  if (typeof body.gstRegistrationType === "string") updates.gst_registration_type = body.gstRegistrationType.trim();
  if (typeof body.assessableValue === "number" && Number.isFinite(body.assessableValue)) {
    updates.assessable_value = body.assessableValue.toFixed(2);
  }
  if (typeof body.currencyCode === "string" && body.currencyCode.trim()) {
    updates.currency_code = body.currencyCode.trim().toUpperCase();
  }
  if (typeof body.exchangeRate === "number" && Number.isFinite(body.exchangeRate) && body.exchangeRate > 0) {
    updates.exchange_rate = body.exchangeRate.toFixed(6);
  }
  if (typeof body.forexAmount === "number" && Number.isFinite(body.forexAmount)) {
    updates.forex_amount = body.forexAmount.toFixed(4);
  }
  if (typeof body.isEligibleForItc === "boolean") updates.is_eligible_for_itc = body.isEligibleForItc;
  if (typeof body.gstReturnSection === "string") updates.gst_return_section = body.gstReturnSection.trim();
  if (typeof body.gstReconStatus === "string") updates.gst_recon_status = body.gstReconStatus.trim();
  if (typeof body.gstUncertainReason === "string") updates.gst_uncertain_reason = body.gstUncertainReason.trim();
  if (typeof body.gstPortalPeriod === "string") updates.gst_portal_period = body.gstPortalPeriod.trim();
  if (body.customsMeta && typeof body.customsMeta === "object") {
    try {
      const [existingArch] = await db
        .select({ id: importDocumentArchives.id, extra_unstructured_jsonb: importDocumentArchives.extra_unstructured_jsonb })
        .from(importDocumentArchives)
        .where(and(eq(importDocumentArchives.tenant_id, body.tenantId), eq(importDocumentArchives.voucher_id, body.voucherId)))
        .limit(1);
      if (existingArch) {
        await db
          .update(importDocumentArchives)
          .set({
            extra_unstructured_jsonb: {
              ...(existingArch.extra_unstructured_jsonb || {}),
              customsMeta: body.customsMeta,
            },
          })
          .where(eq(importDocumentArchives.id, existingArch.id));
      } else {
        await saveUnstructuredArchive({
          tenantId: body.tenantId,
          entityId: existingV.entity_id,
          voucherId: body.voucherId,
          docKind: "BOE",
          docNumber: (typeof body.billOfEntryNo === "string" && body.billOfEntryNo.trim()) || existingV.bill_of_entry_no || existingV.voucher_number,
          docDate: (typeof body.billOfEntryDate === "string" && body.billOfEntryDate.trim()) || existingV.bill_of_entry_date || existingV.posting_date,
          boeNo: (typeof body.billOfEntryNo === "string" && body.billOfEntryNo.trim()) || existingV.bill_of_entry_no || "",
          boeDate: (typeof body.billOfEntryDate === "string" && body.billOfEntryDate.trim()) || existingV.bill_of_entry_date || existingV.posting_date,
          invoiceNo: existingV.supplier_invoice_no || existingV.voucher_number,
          invoiceDate: existingV.supplier_invoice_date || existingV.posting_date,
          partyName: existingV.party_name || "",
          currencyCode: existingV.currency_code || "INR",
          fileNames: [],
          archiveDoc: {
            schemaVersion: "2.0-jsonb-vector",
            referenceOnly: true,
            docKind: "BOE",
            savedAt: new Date().toISOString(),
            source: "STUDIO_VOUCHER_PATCH",
            customsMeta: body.customsMeta,
          } as never,
          extraUnstructured: { customsMeta: body.customsMeta },
          createdBy: user.email ?? user.id,
        });
      }
    } catch {
      // Non-blocking archive enrichment
    }
  }
  if (body.salesOrderMeta && typeof body.salesOrderMeta === "object") {
    try {
      const [existingArch] = await db
        .select({ id: importDocumentArchives.id, extra_unstructured_jsonb: importDocumentArchives.extra_unstructured_jsonb })
        .from(importDocumentArchives)
        .where(and(eq(importDocumentArchives.tenant_id, body.tenantId), eq(importDocumentArchives.voucher_id, body.voucherId)))
        .limit(1);
      if (existingArch) {
        await db
          .update(importDocumentArchives)
          .set({
            extra_unstructured_jsonb: {
              ...(existingArch.extra_unstructured_jsonb || {}),
              salesOrderMeta: body.salesOrderMeta,
            },
          })
          .where(eq(importDocumentArchives.id, existingArch.id));
      } else {
        const sbNo = typeof body.salesOrderMeta.shippingBillNo === "string" ? body.salesOrderMeta.shippingBillNo.trim() : "";
        const isExpDoc = Boolean(sbNo || existingV.gst_return_section?.startsWith("EXP") || existingV.gst_return_section?.startsWith("SEZ"));
        await saveUnstructuredArchive({
          tenantId: body.tenantId,
          entityId: existingV.entity_id,
          voucherId: body.voucherId,
          docKind: isExpDoc ? "INVOICE" : "DOMESTIC_INVOICE",
          docNumber: sbNo || existingV.voucher_number,
          docDate: (typeof body.salesOrderMeta.shippingBillDate === "string" && body.salesOrderMeta.shippingBillDate.trim()) || existingV.posting_date,
          invoiceNo: existingV.voucher_number,
          invoiceDate: existingV.posting_date,
          partyName: existingV.party_name || "",
          currencyCode: existingV.currency_code || "INR",
          fileNames: [],
          archiveDoc: {
            schemaVersion: "2.0-jsonb-vector",
            referenceOnly: true,
            docKind: isExpDoc ? "INVOICE" : "DOMESTIC_INVOICE",
            savedAt: new Date().toISOString(),
            source: "STUDIO_VOUCHER_PATCH",
            salesOrderMeta: body.salesOrderMeta,
          } as never,
          extraUnstructured: { salesOrderMeta: body.salesOrderMeta },
          createdBy: user.email ?? user.id,
        });
      }
    } catch {
      // Non-blocking archive enrichment
    }
  }

  if (Array.isArray(body.lines) && body.lines.length > 0 && body.lines.length < 2) {
    return NextResponse.json(
      { error: "Double-entry vouchers require at least 2 journal lines." },
      { status: 400 }
    );
  }
  if (Array.isArray(body.lines) && body.lines.length >= 2) {
    if (
      body.lines.some((l) => {
        const dv = Number(l.debit ?? 0);
        const cv = Number(l.credit ?? 0);
        return !Number.isFinite(dv) || !Number.isFinite(cv) || dv < 0 || cv < 0;
      })
    ) {
      return NextResponse.json({ error: "Journal line debit/credit amounts must be finite and non-negative." }, { status: 400 });
    }
    const dr = Number(body.lines.reduce((s, l) => s + Number(l.debit || 0), 0).toFixed(2));
    const cr = Number(body.lines.reduce((s, l) => s + Number(l.credit || 0), 0).toFixed(2));
    if (dr <= 0 || Math.abs(dr - cr) > 0.009) {
      return NextResponse.json({ error: `Double-entry imbalance: ${dr} vs ${cr}` }, { status: 400 });
    }
    updates.total_amount = dr.toFixed(2);
  } else if (
    body.status === "POSTED" &&
    existingV.status !== "POSTED" &&
    !["STOCK_JOURNAL", "PHYSICAL_STOCK", "PURCHASE_ORDER", "SALES_ORDER"].includes(existingV.voucher_type)
  ) {
    const existingJl = await db
      .select({ debit: journalLines.debit, credit: journalLines.credit })
      .from(journalLines)
      .where(and(eq(journalLines.tenant_id, body.tenantId), eq(journalLines.voucher_id, existingV.id)));
    const exDr = Number(existingJl.reduce((s, l) => s + Number(l.debit || 0), 0).toFixed(2));
    const exCr = Number(existingJl.reduce((s, l) => s + Number(l.credit || 0), 0).toFixed(2));
    if (
      existingV.voucher_type !== "MANUFACTURING" &&
      (existingJl.length < 2 || exDr <= 0 || Math.abs(exDr - exCr) > 0.01)
    ) {
      return NextResponse.json(
        { error: `Cannot POST voucher ${existingV.voucher_number}: double-entry imbalance (Dr ₹${exDr.toFixed(2)} ≠ Cr ₹${exCr.toFixed(2)}).` },
        { status: 400 }
      );
    }
    if (existingJl.length > 0 && Math.abs(exDr - exCr) > 0.01) {
      return NextResponse.json(
        { error: `Cannot POST voucher ${existingV.voucher_number}: double-entry imbalance (Dr ₹${exDr.toFixed(2)} ≠ Cr ₹${exCr.toFixed(2)}).` },
        { status: 400 }
      );
    }
  }

  const hasInvUpdate = Array.isArray(body.inventoryLines);
  let parsedInvLines: Array<z.infer<typeof voucherInventoryLineSchema>> = [];
  if (hasInvUpdate) {
    const validated: Array<z.infer<typeof voucherInventoryLineSchema>> = [];
    for (let i = 0; i < body.inventoryLines!.length; i++) {
      const res = voucherInventoryLineSchema.safeParse(body.inventoryLines![i]);
      if (!res.success) {
        const msg = res.error.issues.map((iss) => `${iss.path.join(".") || "line"}: ${iss.message}`).join(" | ");
        return NextResponse.json(
          { error: `Invalid inventory line #${i + 1}: ${msg}` },
          { status: 400 }
        );
      }
      validated.push(res.data);
    }
    parsedInvLines = validated;
  }

  // Enforce non-GST entity tax guard on PATCH
  const resolvedNextGstAmt =
    typeof body.gstAmount === "number"
      ? body.gstAmount
      : (body.igstAmount ?? 0) + (body.cgstAmount ?? 0) + (body.sgstAmount ?? 0) + (body.cessAmount ?? 0);
  if (
    entRow &&
    !entRow.is_gst_registered &&
    resolvedNextGstAmt > 0 &&
    body.status !== "CANCELLED" &&
    body.status !== "OPTIONAL"
  ) {
    return NextResponse.json(
      { error: "Non-GST entity cannot post GST tax amounts" },
      { status: 400 }
    );
  }

  if (Object.keys(updates).length === 0 && !hasInvUpdate) {
    return NextResponse.json({ error: "No fields to update" }, { status: 400 });
  }

  // Verify submitted journal line accounts belong to this tenant & entity before mutating
  if (Array.isArray(body.lines) && body.lines.length >= 2) {
    const lineAccIds = Array.from(new Set(body.lines.map((l) => l.accountId).filter(Boolean)));
    const validAccts = await db
      .select({ id: chartOfAccounts.id })
      .from(chartOfAccounts)
      .where(
        and(
          eq(chartOfAccounts.tenant_id, body.tenantId),
          eq(chartOfAccounts.entity_id, existingV.entity_id),
          inArray(chartOfAccounts.id, lineAccIds)
        )
      );
    const validSet = new Set(validAccts.map((a) => a.id));
    if (lineAccIds.some((id) => !validSet.has(id))) {
      return NextResponse.json(
        { error: "One or more journal line ledgers do not belong to the voucher's company/tenant." },
        { status: 400 }
      );
    }
  }

  // Verify linked inventory items on PATCH belong to this tenant & entity and obey Unit Lock
  if (hasInvUpdate) {
    const patchItemIds = Array.from(
      new Set(parsedInvLines.map((l) => l.itemId).filter((id): id is string => Boolean(id)))
    );
    if (patchItemIds.length > 0) {
      const dbPatchItems = await db
        .select()
        .from(inventoryItems)
        .where(
          and(
            eq(inventoryItems.tenant_id, body.tenantId),
            eq(inventoryItems.entity_id, existingV.entity_id),
            inArray(inventoryItems.id, patchItemIds)
          )
        );
      const patchItemMap = new Map(dbPatchItems.map((it) => [it.id, it]));
      for (const line of parsedInvLines) {
        if (!line.itemId) continue;
        const item = patchItemMap.get(line.itemId);
        if (!item) {
          return NextResponse.json(
            { error: `Inventory item "${line.itemName}" not found in voucher's company/tenant.` },
            { status: 404 }
          );
        }
        const reqUnit = line.unitCode.trim().toUpperCase();
        const baseUnit = item.unit.trim().toUpperCase();
        const extraUnits = (() => {
          try {
            return (JSON.parse(item.extra_units || "[]") as string[]).map((u) => u.trim().toUpperCase());
          } catch {
            return [];
          }
        })();
        const compat = areUnitsCompatible(reqUnit, baseUnit, extraUnits);
        if (!compat.compatible) {
          return NextResponse.json(
            {
              error: `Unit Locked: Item "${item.name}" (${item.sku}) allows entries ONLY in "${baseUnit}"${
                extraUnits.length ? ` (alt: ${extraUnits.join(", ")})` : ""
              } or compatible scientific units. Cannot save line in "${reqUnit}".`,
            },
            { status: 400 }
          );
        }
      }
    }
  }

  const updated = await db.transaction(async (tx) => {
    const lockedRes = await tx.execute(
      sql`SELECT status FROM vouchers WHERE id = ${body.voucherId!}::uuid AND tenant_id = ${body.tenantId!}::uuid FOR UPDATE`
    );
    const lockedPrior = lockedRes.rows?.[0] as { status?: string } | undefined;
    if (!lockedPrior) return null;
    const priorStatus = String(lockedPrior.status || existingV.status);

    const [row] =
      Object.keys(updates).length > 0
        ? await tx
            .update(vouchers)
            .set(updates)
            .where(and(eq(vouchers.id, body.voucherId!), eq(vouchers.tenant_id, body.tenantId!)))
            .returning()
        : await tx
            .select()
            .from(vouchers)
            .where(and(eq(vouchers.id, body.voucherId!), eq(vouchers.tenant_id, body.tenantId!)))
            .limit(1);
    if (!row) return null;

    if (Array.isArray(body.lines) && body.lines.length >= 2) {
      await tx
        .delete(journalLines)
        .where(and(eq(journalLines.voucher_id, row.id), eq(journalLines.tenant_id, body.tenantId!)));
      await tx.insert(journalLines).values(
        body.lines.map((l, idx) => ({
          voucher_id: row.id,
          tenant_id: body.tenantId!,
          entity_id: row.entity_id,
          account_id: l.accountId,
          cost_center_id: l.costCenterId && UUID_RE.test(l.costCenterId) ? l.costCenterId : null,
          line_no: idx + 1,
          debit: Number(l.debit || 0).toFixed(2),
          credit: Number(l.credit || 0).toFixed(2),
          hsn_code: l.hsnCode ?? "",
          gst_rate: Number(l.gstRate || 0).toFixed(2),
          is_rcm: Boolean(l.isRcm),
          is_party_ledger: Boolean(l.isPartyLedger),
          currency_code: (l.currencyCode || row.currency_code || "INR").toUpperCase(),
          exchange_rate: Number(l.exchangeRate && Number.isFinite(l.exchangeRate) && l.exchangeRate > 0 ? l.exchangeRate : row.exchange_rate || 1).toFixed(6),
          forex_amount: Number(l.forexAmount && Number.isFinite(l.forexAmount) ? l.forexAmount : 0).toFixed(4),
          item_description: l.itemDescription ?? "",
          description: l.description ?? "",
        }))
      );
    }

    if (hasInvUpdate) {
      const prevMovs = await tx
        .select()
        .from(inventoryMovements)
        .where(eq(inventoryMovements.voucher_id, row.id));
      const touchedItemIds = new Set<string>();
      for (const pm of prevMovs) if (pm.item_id) touchedItemIds.add(pm.item_id);
      for (const line of parsedInvLines) if (line.itemId) touchedItemIds.add(line.itemId);
      const itemMetaRows =
        touchedItemIds.size > 0
          ? await tx
              .select({
                id: inventoryItems.id,
                name: inventoryItems.name,
                unit: inventoryItems.unit,
                avg_cost: inventoryItems.avg_cost,
                extra_units: inventoryItems.extra_units,
                conversion_numerator: inventoryItems.conversion_numerator,
                conversion_denominator: inventoryItems.conversion_denominator,
              })
              .from(inventoryItems)
              .where(
                and(
                  eq(inventoryItems.tenant_id, body.tenantId!),
                  eq(inventoryItems.entity_id, row.entity_id),
                  inArray(inventoryItems.id, Array.from(touchedItemIds))
                )
              )
          : [];
      const itemMetaMap = new Map(itemMetaRows.map((im) => [im.id, im]));
      const patchHistLines =
        touchedItemIds.size > 0
          ? await tx
              .select({
                item_name: voucherInventoryLines.item_name,
                qty: voucherInventoryLines.qty,
                unit_code: voucherInventoryLines.unit_code,
                alt_qty: voucherInventoryLines.alt_qty,
                alt_unit_code: voucherInventoryLines.alt_unit_code,
              })
              .from(voucherInventoryLines)
              .where(
                and(
                  eq(voucherInventoryLines.tenant_id, body.tenantId!),
                  ne(voucherInventoryLines.voucher_id, row.id),
                  inArray(voucherInventoryLines.item_id, Array.from(touchedItemIds))
                )
              )
              .limit(2500)
          : [];

      const qtyDeltaByItem = new Map<string, number>();
      const inwardTouchedItems = new Set<string>();
      for (const pm of prevMovs) {
        if (!pm.item_id) continue;
        if (pm.movement_type === "PHYSICAL_ADJUST") {
          const physDiff = Number(pm.batch_phys_diff || 0);
          if (Math.abs(physDiff) > 0.00001) {
            qtyDeltaByItem.set(pm.item_id, (qtyDeltaByItem.get(pm.item_id) ?? 0) - physDiff);
          }
          continue;
        }
        const sign = pm.movement_type === "INWARD" ? -1 : pm.movement_type === "OUTWARD" ? 1 : 0;
        if (pm.movement_type === "INWARD") inwardTouchedItems.add(pm.item_id);
        if (sign !== 0) {
          const im = itemMetaMap.get(pm.item_id);
          const extras = (() => {
            if (!im?.extra_units) return [] as string[];
            try { return JSON.parse(im.extra_units) as string[]; } catch { return [] as string[]; }
          })();
          const revDual = resolveDualUnitDeduction({
            qty: Number(pm.qty || 0),
            entryUnit: pm.unit_code || im?.unit || "PCS",
            explicitAltQty: Number(pm.alt_qty || 0),
            explicitAltUnit: pm.alt_unit_code || "",
            baseUnit: im?.unit || pm.unit_code || "PCS",
            configuredExtraUnits: extras,
            configuredNum: Number(im?.conversion_numerator || 1),
            configuredDen: Number(im?.conversion_denominator || 1),
            historicalLines: patchHistLines,
            itemName: im?.name,
          });
          qtyDeltaByItem.set(pm.item_id, (qtyDeltaByItem.get(pm.item_id) ?? 0) + sign * revDual.baseQty);
        }
      }

      await tx.delete(voucherInventoryLines).where(eq(voucherInventoryLines.voucher_id, row.id));
      await tx.delete(inventoryMovements).where(eq(inventoryMovements.voucher_id, row.id));

      const defaultDir =
        row.voucher_type === "PURCHASE" || row.voucher_type === "CREDIT_NOTE"
          ? "IN"
          : row.voucher_type === "PHYSICAL_STOCK"
            ? "PHYS"
            : "OUT";

      if (parsedInvLines.length > 0) {
        const invRows: Array<typeof voucherInventoryLines.$inferInsert> = [];
        for (let idx = 0; idx < parsedInvLines.length; idx++) {
          const line = parsedInvLines[idx];
          const dir =
            row.voucher_type === "STOCK_JOURNAL" ||
            row.voucher_type === "MANUFACTURING" ||
            row.voucher_type === "CREDIT_NOTE" ||
            row.voucher_type === "DEBIT_NOTE"
              ? line.entryDirection
              : defaultDir;
          const uCode = line.unitCode.trim().toUpperCase();
          const rUCode = (line.rateUnitCode || uCode).trim().toUpperCase();
          const im = line.itemId ? itemMetaMap.get(line.itemId) : undefined;
          const extras = (() => {
            if (!im?.extra_units) return [] as string[];
            try { return JSON.parse(im.extra_units) as string[]; } catch { return [] as string[]; }
          })();
          const fwdDual = im
            ? resolveDualUnitDeduction({
                qty: line.qty,
                entryUnit: uCode,
                explicitAltQty: line.altQty,
                explicitAltUnit: line.altUnitCode,
                baseUnit: im.unit,
                configuredExtraUnits: extras,
                configuredNum: Number(im.conversion_numerator || 1),
                configuredDen: Number(im.conversion_denominator || 1),
                historicalLines: patchHistLines,
                itemName: im.name,
              })
            : {
                baseQty: line.qty,
                factorUsed: 1,
                baseMode: "IDENTITY" as const,
                resolvedAltQty: Number(line.altQty || 0),
                resolvedAltUnit: (line.altUnitCode || "").trim().toUpperCase(),
                altSource: "NONE" as const,
              };
          invRows.push({
            voucher_id: row.id,
            tenant_id: body.tenantId!,
            entity_id: row.entity_id,
            item_id: line.itemId ?? null,
            accounting_ledger_id: line.accountingLedgerId ?? null,
            line_no: idx + 1,
            item_name: line.itemName,
            godown_name: line.godownName || "Main Location",
            destination_godown_name: line.destinationGodownName || "",
            batch_name: line.batchName || "Primary Batch",
            entry_direction: dir,
            hsn_code: line.hsnCode || "",
            gst_rate: Number(line.gstRate || 0).toFixed(2),
            qty: line.qty.toFixed(4),
            billed_qty: (line.billedQty ?? line.qty).toFixed(4),
            unit_code: uCode,
            alt_qty: fwdDual.resolvedAltQty.toFixed(4),
            alt_unit_code: fwdDual.resolvedAltUnit,
            phys_diff_qty: Number(line.physDiffQty || 0).toFixed(4),
            rate: line.rate.toFixed(4),
            rate_unit_code: rUCode,
            discount_pct: Number(line.discountPct || 0).toFixed(2),
            taxable_amount: line.taxableAmount.toFixed(2),
            assessable_value: Number(line.assessableValue || 0).toFixed(2),
            currency_code: (line.currencyCode || row.currency_code || "INR").toUpperCase(),
            exchange_rate: Number(line.exchangeRate || row.exchange_rate || 1).toFixed(6),
            forex_amount: Number(line.forexAmount || 0).toFixed(4),
          });

          if (row.status === "POSTED" && line.itemId && dir !== "NONE") {
            const sign = dir === "IN" ? 1 : dir === "OUT" ? -1 : 0;
            const curKnownQty = Number(
              (await tx
                .select({ qty_on_hand: inventoryItems.qty_on_hand })
                .from(inventoryItems)
                .where(and(eq(inventoryItems.id, line.itemId), eq(inventoryItems.tenant_id, body.tenantId!)))
                .limit(1))[0]?.qty_on_hand ?? 0
            );
            const preDelta = qtyDeltaByItem.get(line.itemId) ?? 0;
            const physDiff = dir === "PHYS" ? Number((fwdDual.baseQty - (curKnownQty + preDelta)).toFixed(4)) : 0;
            if (dir === "PHYS") {
              qtyDeltaByItem.set(line.itemId, preDelta + physDiff);
            } else if (sign !== 0) {
              qtyDeltaByItem.set(line.itemId, preDelta + sign * fwdDual.baseQty);
            }
            const isSalesReturnIn = row.voucher_type === "CREDIT_NOTE" && dir === "IN";
            const itemAvg = Number(im?.avg_cost || 0);
            if (dir === "IN" && (!isSalesReturnIn || itemAvg <= 0)) inwardTouchedItems.add(line.itemId);
            const fxForCost = Number(line.exchangeRate || row.exchange_rate || 1) || 1;
            const isFx = (line.currencyCode || row.currency_code || "INR").toUpperCase() !== "INR" && fxForCost > 0;
            const rawEffCost =
              fwdDual.baseQty > 0 && Math.abs(line.taxableAmount) > 0
                ? Number((Math.abs(line.taxableAmount) / fwdDual.baseQty).toFixed(4))
                : (() => {
                    const rawInr = isFx ? line.rate * fxForCost : line.rate;
                    return fwdDual.factorUsed > 0 ? rawInr / fwdDual.factorUsed : rawInr;
                  })();
            const effCost = isSalesReturnIn && itemAvg > 0 ? itemAvg : rawEffCost;
            await tx.insert(inventoryMovements).values({
              tenant_id: body.tenantId!,
              entity_id: row.entity_id,
              item_id: line.itemId,
              voucher_id: row.id,
              godown_name: line.godownName || "Main Location",
              destination_godown_name: line.destinationGodownName || "",
              batch_name: line.batchName || "Primary Batch",
              movement_type: dir === "PHYS" ? "PHYSICAL_ADJUST" : dir === "IN" ? "INWARD" : "OUTWARD",
              unit_code: uCode,
              qty: line.qty.toFixed(4),
              alt_qty: fwdDual.resolvedAltQty.toFixed(4),
              alt_unit_code: fwdDual.resolvedAltUnit,
              batch_phys_diff: physDiff.toFixed(4),
              unit_quantities: JSON.stringify({
                [uCode]: line.qty,
                ...(fwdDual.resolvedAltUnit && fwdDual.resolvedAltQty > 0
                  ? { [fwdDual.resolvedAltUnit]: fwdDual.resolvedAltQty }
                  : {}),
              }),
              unit_cost: Math.max(0, effCost).toFixed(4),
              rate_unit_code: (im?.unit || rUCode).trim().toUpperCase(),
              total_value: (
                isSalesReturnIn && itemAvg > 0 && fwdDual.baseQty > 0
                  ? fwdDual.baseQty * effCost
                  : Math.abs(line.taxableAmount)
              ).toFixed(2),
              currency_code: (line.currencyCode || row.currency_code || "INR").toUpperCase(),
              exchange_rate: Number(line.exchangeRate || row.exchange_rate || 1).toFixed(6),
              forex_amount: Number(line.forexAmount || 0).toFixed(4),
              assessable_value: Number(line.assessableValue || 0).toFixed(2),
              movement_date: row.posting_date,
              reference_note: `${row.voucher_number}${row.party_name ? ` — ${row.party_name}` : ""}`,
            });
          }
        }
        await tx.insert(voucherInventoryLines).values(invRows);
      }

      if (qtyDeltaByItem.size > 0 || inwardTouchedItems.size > 0) {
        const affectedIds = Array.from(new Set([...qtyDeltaByItem.keys(), ...inwardTouchedItems]));
        const affectedItems = await tx
          .select({
            id: inventoryItems.id,
            name: inventoryItems.name,
            unit: inventoryItems.unit,
            extra_units: inventoryItems.extra_units,
            conversion_numerator: inventoryItems.conversion_numerator,
            conversion_denominator: inventoryItems.conversion_denominator,
            qty_on_hand: inventoryItems.qty_on_hand,
            avg_cost: inventoryItems.avg_cost,
          })
          .from(inventoryItems)
          .where(
            and(
              eq(inventoryItems.tenant_id, body.tenantId!),
              inArray(inventoryItems.id, affectedIds)
            )
          );
        for (const it of affectedItems) {
          const delta = qtyDeltaByItem.get(it.id) ?? 0;
          const nextQ = Number(it.qty_on_hand || 0) + delta;
          let nextAvg = Number(it.avg_cost || 0);
          if (inwardTouchedItems.has(it.id)) {
            const extras = (() => {
              if (!it.extra_units) return [] as string[];
              try { return JSON.parse(it.extra_units) as string[]; } catch { return [] as string[]; }
            })();
            const remInwards = await tx
              .select({
                qty: inventoryMovements.qty,
                unit_code: inventoryMovements.unit_code,
                alt_qty: inventoryMovements.alt_qty,
                alt_unit_code: inventoryMovements.alt_unit_code,
                total_value: inventoryMovements.total_value,
                unit_cost: inventoryMovements.unit_cost,
              })
              .from(inventoryMovements)
              .where(
                and(
                  eq(inventoryMovements.tenant_id, body.tenantId!),
                  eq(inventoryMovements.item_id, it.id),
                  eq(inventoryMovements.movement_type, "INWARD")
                )
              );
            let sumQ = 0;
            let sumV = 0;
            for (const r of remInwards) {
              const baseQ = resolveDualUnitDeduction({
                qty: Math.max(0, Number(r.qty || 0)),
                entryUnit: r.unit_code || it.unit || "PCS",
                explicitAltQty: Number(r.alt_qty || 0),
                explicitAltUnit: r.alt_unit_code || "",
                baseUnit: it.unit || r.unit_code || "PCS",
                configuredExtraUnits: extras,
                configuredNum: Number(it.conversion_numerator || 1),
                configuredDen: Number(it.conversion_denominator || 1),
                historicalLines: patchHistLines,
                itemName: it.name,
              }).baseQty;
              const tv = Math.abs(Number(r.total_value || 0));
              sumQ += baseQ;
              sumV += tv > 0 ? tv : baseQ * Math.max(0, Number(r.unit_cost || 0));
            }
            if (sumQ > 0 && sumV > 0) nextAvg = sumV / sumQ;
          }
          await tx
            .update(inventoryItems)
            .set({ qty_on_hand: nextQ.toFixed(4), avg_cost: Math.max(0, nextAvg).toFixed(4), is_unit_locked: true })
            .where(and(eq(inventoryItems.id, it.id), eq(inventoryItems.tenant_id, body.tenantId!)));
        }
      }
      if (!Array.isArray(body.lines) && (row.voucher_type === "STOCK_JOURNAL" || row.voucher_type === "PHYSICAL_STOCK" || row.voucher_type === "PURCHASE_ORDER" || row.voucher_type === "SALES_ORDER")) {
        const nextInvTotal =
          row.voucher_type === "STOCK_JOURNAL"
            ? Math.max(
                parsedInvLines.filter((l) => l.entryDirection === "IN").reduce((s, l) => s + Math.abs(l.taxableAmount || l.qty * l.rate), 0),
                parsedInvLines.filter((l) => l.entryDirection === "OUT").reduce((s, l) => s + Math.abs(l.taxableAmount || l.qty * l.rate), 0)
              )
            : parsedInvLines.reduce((s, l) => s + Math.abs(l.taxableAmount || l.qty * l.rate), 0);
        await tx
          .update(vouchers)
          .set({ total_amount: nextInvTotal.toFixed(2) })
          .where(and(eq(vouchers.id, row.id), eq(vouchers.tenant_id, body.tenantId!)));
      }
    } else if (priorStatus !== row.status) {
      // Status-only transition (e.g. POSTED -> CANCELLED/DRAFT or DRAFT -> POSTED) without resending inventoryLines:
      // keep inventoryMovements and qty_on_hand perfectly synchronized!
      if (priorStatus === "POSTED" && row.status !== "POSTED") {
        const prevMovs = await tx
          .select()
          .from(inventoryMovements)
          .where(and(eq(inventoryMovements.voucher_id, row.id), eq(inventoryMovements.tenant_id, body.tenantId!)));
        if (prevMovs.length > 0) {
          const touchedIds = Array.from(new Set(prevMovs.map((m) => m.item_id).filter(Boolean)));
          const itemRows = touchedIds.length
            ? await tx
                .select({
                  id: inventoryItems.id,
                  name: inventoryItems.name,
                  unit: inventoryItems.unit,
                  extra_units: inventoryItems.extra_units,
                  conversion_numerator: inventoryItems.conversion_numerator,
                  conversion_denominator: inventoryItems.conversion_denominator,
                  qty_on_hand: inventoryItems.qty_on_hand,
                  avg_cost: inventoryItems.avg_cost,
                })
                .from(inventoryItems)
                .where(and(eq(inventoryItems.tenant_id, body.tenantId!), inArray(inventoryItems.id, touchedIds)))
            : [];
          const itemMap = new Map(itemRows.map((im) => [im.id, im]));
          const histLines = touchedIds.length
            ? await tx
                .select({
                  item_name: voucherInventoryLines.item_name,
                  qty: voucherInventoryLines.qty,
                  unit_code: voucherInventoryLines.unit_code,
                  alt_qty: voucherInventoryLines.alt_qty,
                  alt_unit_code: voucherInventoryLines.alt_unit_code,
                })
                .from(voucherInventoryLines)
                .where(
                  and(
                    eq(voucherInventoryLines.tenant_id, body.tenantId!),
                    inArray(voucherInventoryLines.item_id, touchedIds)
                  )
                )
                .limit(2000)
            : [];
          const deltaByItem = new Map<string, number>();
          const inwardReversedIds = new Set<string>();
          for (const pm of prevMovs) {
            if (!pm.item_id) continue;
            if (pm.movement_type === "PHYSICAL_ADJUST") {
              const physDiff = Number(pm.batch_phys_diff || 0);
              if (Math.abs(physDiff) > 0.00001) {
                deltaByItem.set(pm.item_id, (deltaByItem.get(pm.item_id) ?? 0) - physDiff);
              }
              continue;
            }
            const sign = pm.movement_type === "INWARD" ? -1 : pm.movement_type === "OUTWARD" ? 1 : 0;
            if (sign === 0) continue;
            if (pm.movement_type === "INWARD") inwardReversedIds.add(pm.item_id);
            const im = itemMap.get(pm.item_id);
            const extras = (() => {
              if (!im?.extra_units) return [] as string[];
              try { return JSON.parse(im.extra_units) as string[]; } catch { return [] as string[]; }
            })();
            const revQty = im
              ? resolveDualUnitDeduction({
                  qty: Number(pm.qty || 0),
                  entryUnit: pm.unit_code || im.unit || "PCS",
                  explicitAltQty: Number(pm.alt_qty || 0),
                  explicitAltUnit: pm.alt_unit_code || "",
                  baseUnit: im.unit || pm.unit_code || "PCS",
                  configuredExtraUnits: extras,
                  configuredNum: Number(im.conversion_numerator || 1),
                  configuredDen: Number(im.conversion_denominator || 1),
                  historicalLines: histLines,
                  itemName: im.name,
                }).baseQty
              : Number(pm.qty || 0);
            deltaByItem.set(pm.item_id, (deltaByItem.get(pm.item_id) ?? 0) + sign * revQty);
          }
          await tx
            .delete(inventoryMovements)
            .where(and(eq(inventoryMovements.voucher_id, row.id), eq(inventoryMovements.tenant_id, body.tenantId!)));
          for (const it of itemRows) {
            const delta = deltaByItem.get(it.id) ?? 0;
            let nextAvg = Number(it.avg_cost || 0);
            if (inwardReversedIds.has(it.id)) {
              const extras = (() => {
                if (!it.extra_units) return [] as string[];
                try { return JSON.parse(it.extra_units) as string[]; } catch { return [] as string[]; }
              })();
              const remInwards = await tx
                .select({
                  qty: inventoryMovements.qty,
                  unit_code: inventoryMovements.unit_code,
                  alt_qty: inventoryMovements.alt_qty,
                  alt_unit_code: inventoryMovements.alt_unit_code,
                  total_value: inventoryMovements.total_value,
                  unit_cost: inventoryMovements.unit_cost,
                })
                .from(inventoryMovements)
                .where(
                  and(
                    eq(inventoryMovements.tenant_id, body.tenantId!),
                    eq(inventoryMovements.item_id, it.id),
                    eq(inventoryMovements.movement_type, "INWARD")
                  )
                );
              let sumQ = 0;
              let sumV = 0;
              for (const r of remInwards) {
                const baseQ = resolveDualUnitDeduction({
                  qty: Math.max(0, Number(r.qty || 0)),
                  entryUnit: r.unit_code || it.unit || "PCS",
                  explicitAltQty: Number(r.alt_qty || 0),
                  explicitAltUnit: r.alt_unit_code || "",
                  baseUnit: it.unit || r.unit_code || "PCS",
                  configuredExtraUnits: extras,
                  configuredNum: Number(it.conversion_numerator || 1),
                  configuredDen: Number(it.conversion_denominator || 1),
                  historicalLines: histLines,
                  itemName: it.name,
                }).baseQty;
                const tv = Math.abs(Number(r.total_value || 0));
                sumQ += baseQ;
                sumV += tv > 0 ? tv : baseQ * Math.max(0, Number(r.unit_cost || 0));
              }
              if (sumQ > 0 && sumV > 0) nextAvg = sumV / sumQ;
            }
            if (Math.abs(delta) > 0.00001 || inwardReversedIds.has(it.id)) {
              await tx
                .update(inventoryItems)
                .set({
                  qty_on_hand: (Number(it.qty_on_hand || 0) + delta).toFixed(4),
                  ...(inwardReversedIds.has(it.id) ? { avg_cost: Math.max(0, nextAvg).toFixed(4) } : {}),
                })
                .where(and(eq(inventoryItems.id, it.id), eq(inventoryItems.tenant_id, body.tenantId!)));
            }
          }
        }
      } else if (priorStatus !== "POSTED" && row.status === "POSTED") {
        const storedLines = await tx
          .select()
          .from(voucherInventoryLines)
          .where(and(eq(voucherInventoryLines.voucher_id, row.id), eq(voucherInventoryLines.tenant_id, body.tenantId!)));
        const linkedIds = Array.from(new Set(storedLines.map((l) => l.item_id).filter((id): id is string => Boolean(id))));
        if (linkedIds.length > 0) {
          const itemRows = await tx
            .select({
              id: inventoryItems.id,
              name: inventoryItems.name,
              unit: inventoryItems.unit,
              extra_units: inventoryItems.extra_units,
              conversion_numerator: inventoryItems.conversion_numerator,
              conversion_denominator: inventoryItems.conversion_denominator,
              qty_on_hand: inventoryItems.qty_on_hand,
              avg_cost: inventoryItems.avg_cost,
            })
            .from(inventoryItems)
            .where(and(eq(inventoryItems.tenant_id, body.tenantId!), inArray(inventoryItems.id, linkedIds)));
          const itemMap = new Map(itemRows.map((im) => [im.id, im]));
          const histLines = await tx
            .select({
              item_name: voucherInventoryLines.item_name,
              qty: voucherInventoryLines.qty,
              unit_code: voucherInventoryLines.unit_code,
              alt_qty: voucherInventoryLines.alt_qty,
              alt_unit_code: voucherInventoryLines.alt_unit_code,
            })
            .from(voucherInventoryLines)
            .where(
              and(
                eq(voucherInventoryLines.tenant_id, body.tenantId!),
                inArray(voucherInventoryLines.item_id, linkedIds)
              )
            )
            .limit(2000);
          const defaultDir =
            row.voucher_type === "PURCHASE" || row.voucher_type === "CREDIT_NOTE"
              ? "IN"
              : row.voucher_type === "PHYSICAL_STOCK"
                ? "PHYS"
                : "OUT";
          const deltaByItem = new Map<string, number>();
          for (const sl of storedLines) {
            if (!sl.item_id) continue;
            const im = itemMap.get(sl.item_id);
            if (!im) continue;
            const dir =
              row.voucher_type === "STOCK_JOURNAL" ||
              row.voucher_type === "MANUFACTURING" ||
              row.voucher_type === "CREDIT_NOTE" ||
              row.voucher_type === "DEBIT_NOTE"
                ? sl.entry_direction || defaultDir
                : defaultDir;
            if (dir === "NONE") continue;
            const extras = (() => {
              if (!im.extra_units) return [] as string[];
              try { return JSON.parse(im.extra_units) as string[]; } catch { return [] as string[]; }
            })();
            const fwd = resolveDualUnitDeduction({
              qty: Number(sl.qty || 0),
              entryUnit: sl.unit_code || im.unit || "PCS",
              explicitAltQty: Number(sl.alt_qty || 0),
              explicitAltUnit: sl.alt_unit_code || "",
              baseUnit: im.unit || sl.unit_code || "PCS",
              configuredExtraUnits: extras,
              configuredNum: Number(im.conversion_numerator || 1),
              configuredDen: Number(im.conversion_denominator || 1),
              historicalLines: histLines,
              itemName: im.name,
            });
            const preDelta = deltaByItem.get(sl.item_id) ?? 0;
            const physDiff = dir === "PHYS" ? Number((fwd.baseQty - (Number(im.qty_on_hand || 0) + preDelta)).toFixed(4)) : 0;
            const sign = dir === "IN" ? 1 : dir === "OUT" ? -1 : 0;
            if (dir === "PHYS") {
              deltaByItem.set(sl.item_id, preDelta + physDiff);
            } else if (sign !== 0) {
              deltaByItem.set(sl.item_id, preDelta + sign * fwd.baseQty);
            }
            const uCode = (sl.unit_code || im.unit || "PCS").trim().toUpperCase();
            const isSalesReturnIn = row.voucher_type === "CREDIT_NOTE" && dir === "IN";
            const itemAvg = Number(im.avg_cost || 0);
            const fxForCost = Number(sl.exchange_rate || row.exchange_rate || 1) || 1;
            const isFx = (sl.currency_code || row.currency_code || "INR").toUpperCase() !== "INR" && fxForCost > 0;
            const rawEffCost =
              fwd.baseQty > 0 && Math.abs(Number(sl.taxable_amount || 0)) > 0
                ? Number((Math.abs(Number(sl.taxable_amount || 0)) / fwd.baseQty).toFixed(4))
                : (() => {
                    const rawInr = isFx ? Number(sl.rate || 0) * fxForCost : Number(sl.rate || 0);
                    return fwd.factorUsed > 0 ? rawInr / fwd.factorUsed : rawInr;
                  })();
            const effCost = isSalesReturnIn && itemAvg > 0 ? itemAvg : rawEffCost;
            await tx.insert(inventoryMovements).values({
              tenant_id: body.tenantId!,
              entity_id: row.entity_id,
              item_id: sl.item_id,
              voucher_id: row.id,
              godown_name: sl.godown_name || "Main Location",
              destination_godown_name: sl.destination_godown_name || "",
              batch_name: sl.batch_name || "Primary Batch",
              movement_type: dir === "PHYS" ? "PHYSICAL_ADJUST" : dir === "IN" ? "INWARD" : "OUTWARD",
              unit_code: uCode,
              qty: Number(sl.qty || 0).toFixed(4),
              alt_qty: fwd.resolvedAltQty.toFixed(4),
              alt_unit_code: fwd.resolvedAltUnit,
              batch_phys_diff: physDiff.toFixed(4),
              unit_quantities: JSON.stringify({
                [uCode]: Number(sl.qty || 0),
                ...(fwd.resolvedAltUnit && fwd.resolvedAltQty > 0
                  ? { [fwd.resolvedAltUnit]: fwd.resolvedAltQty }
                  : {}),
              }),
              unit_cost: Math.max(0, effCost).toFixed(4),
              rate_unit_code: (im.unit || uCode).trim().toUpperCase(),
              total_value: (
                isSalesReturnIn && itemAvg > 0 && fwd.baseQty > 0
                  ? fwd.baseQty * itemAvg
                  : Math.abs(Number(sl.taxable_amount || 0))
              ).toFixed(2),
              currency_code: (sl.currency_code || row.currency_code || "INR").toUpperCase(),
              exchange_rate: Number(sl.exchange_rate || row.exchange_rate || 1).toFixed(6),
              forex_amount: Number(sl.forex_amount || 0).toFixed(4),
              assessable_value: Number(sl.assessable_value || 0).toFixed(2),
              movement_date: row.posting_date,
              reference_note: `${row.voucher_number}${row.party_name ? ` — ${row.party_name}` : ""}`,
            });
          }
          for (const it of itemRows) {
            const delta = deltaByItem.get(it.id) ?? 0;
            if (Math.abs(delta) > 0.00001) {
              await tx
                .update(inventoryItems)
                .set({ qty_on_hand: (Number(it.qty_on_hand || 0) + delta).toFixed(4), is_unit_locked: true })
                .where(and(eq(inventoryItems.id, it.id), eq(inventoryItems.tenant_id, body.tenantId!)));
            }
          }
        }
      }
    }
    return row;
  });

  if (!updated) return NextResponse.json({ error: "Voucher not found" }, { status: 404 });

  await appendTamperEvidentAuditLog({
    tenantId: body.tenantId,
    entityId: existingV.entity_id,
    actorUserId: user.id,
    actorEmail: user.email || undefined,
    action:
      body.status === "CANCELLED" && existingV.status !== "CANCELLED"
        ? "VOUCHER_CANCELLED"
        : touchesFinancials
          ? "VOUCHER_ALTERED"
          : "VOUCHER_LOGISTICS_UPDATED",
    resourceType: "VOUCHER",
    resourceId: updated.id,
    voucherNumber: updated.voucher_number,
    partyName: updated.party_name || "",
    totalAmount: updated.total_amount,
    summary: `${updated.voucher_type} ${updated.voucher_number} (${updated.posting_date}) ₹${updated.total_amount} [${updated.status}]${body.ewayBillNo ? ` • EWB:${body.ewayBillNo}` : ""}`,
    before: {
      voucherNumber: existingV.voucher_number,
      postingDate: existingV.posting_date,
      partyName: existingV.party_name || "",
      supplierInvoiceNo: existingV.supplier_invoice_no || "",
      totalAmount: existingV.total_amount,
      gstAmount: existingV.gst_amount,
      status: existingV.status,
      narration: existingV.narration || "",
    },
    after: {
      voucherNumber: updated.voucher_number,
      postingDate: updated.posting_date,
      partyName: updated.party_name,
      supplierInvoiceNo: updated.supplier_invoice_no || "",
      totalAmount: updated.total_amount,
      gstAmount: updated.gst_amount,
      status: updated.status,
      ewayBillNo: updated.eway_bill_no || "",
      narration: updated.narration || "",
    },
  });

  let autoMirrorInfo: Awaited<ReturnType<typeof syncOrAutoMirrorAfterEwbIrn>> | null = null;
  const touchedEwbOrIrn =
    typeof body.ewayBillNo === "string" ||
    typeof body.irnNo === "string" ||
    typeof body.vehicleNo === "string" ||
    typeof body.transporterName === "string" ||
    typeof body.transporterId === "string";
  if (touchedEwbOrIrn && (access.role === "MASTER_ADMIN" || access.permissions.canCreate)) {
    try {
      autoMirrorInfo = await syncOrAutoMirrorAfterEwbIrn({
        tenantId: body.tenantId,
        sourceVoucherId: updated.id,
        actorUserId: user.id,
        actorEmail: user.email || user.id,
      });
    } catch (mirrorErr) {
      console.error("[autoMirror after EWB/IRN PATCH error]", mirrorErr);
    }
  }

  return NextResponse.json({
    ok: true,
    voucher: updated,
    ...(autoMirrorInfo ? { autoMirror: autoMirrorInfo } : {}),
  });
}

export async function DELETE(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = url.searchParams.get("tenantId");
  const voucherId = url.searchParams.get("voucherId");
  if (!tenantId || !UUID_RE.test(tenantId) || !voucherId || !UUID_RE.test(voucherId)) {
    return NextResponse.json({ error: "Valid tenantId and voucherId UUIDs required" }, { status: 400 });
  }

  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access || !access.permissions.canDelete) {
    return NextResponse.json({ error: "RBAC: delete permission denied" }, { status: 403 });
  }

  const [existingV] = await db
    .select({
      id: vouchers.id,
      entity_id: vouchers.entity_id,
      posting_date: vouchers.posting_date,
      status: vouchers.status,
      voucher_number: vouchers.voucher_number,
      bill_of_entry_no: vouchers.bill_of_entry_no,
      bill_of_entry_date: vouchers.bill_of_entry_date,
      supplier_invoice_no: vouchers.supplier_invoice_no,
      supplier_invoice_date: vouchers.supplier_invoice_date,
      gst_return_section: vouchers.gst_return_section,
    })
    .from(vouchers)
    .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId)))
    .limit(1);

  if (!existingV) {
    return NextResponse.json({ error: "Voucher not found" }, { status: 404 });
  }
  if (access.permissions.entityId && access.permissions.entityId !== existingV.entity_id) {
    return NextResponse.json({ error: "RBAC: user restricted to another branch" }, { status: 403 });
  }

  const [entRow] = await db
    .select({
      name: entities.name,
      feature_flags: entities.feature_flags,
      is_gst_registered: entities.is_gst_registered,
    })
    .from(entities)
    .where(and(eq(entities.id, existingV.entity_id), eq(entities.tenant_id, tenantId)))
    .limit(1);

  if (entRow) {
    const ef = parseEntityFeatures(entRow.feature_flags, entRow.is_gst_registered);
    if (
      ef.booksLockedUntil &&
      /^\d{4}-\d{2}-\d{2}$/.test(ef.booksLockedUntil) &&
      existingV.posting_date <= ef.booksLockedUntil
    ) {
      return NextResponse.json(
        {
          error: `SAP OB52 Period Lock: Books for ${entRow.name} are frozen up to ${ef.booksLockedUntil}. Unlock in Company Setup (OB52) before deleting voucher ${existingV.voucher_number}.`,
        },
        { status: 403 }
      );
    }
  }

  const deletedSnapshot: Record<string, unknown> = {};
  const deletedAtomic = await db.transaction(async (tx) => {
    const locked = await tx.execute(
      sql`SELECT id, status FROM vouchers WHERE id = ${voucherId}::uuid AND tenant_id = ${tenantId}::uuid FOR UPDATE`
    );
    const lockedRow = locked.rows?.[0] as { id: string; status: string } | undefined;
    if (!lockedRow) return false;

    // PERMANENT DELETION HISTORY: capture complete header + ALL lines BEFORE deleting!
    const [fullVoucher] = await tx
      .select()
      .from(vouchers)
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId)))
      .limit(1);
    const [fullJl, fullInv, fullBills, fullBank] = await Promise.all([
      tx.select().from(journalLines).where(and(eq(journalLines.voucher_id, voucherId), eq(journalLines.tenant_id, tenantId))),
      tx.select().from(voucherInventoryLines).where(and(eq(voucherInventoryLines.voucher_id, voucherId), eq(voucherInventoryLines.tenant_id, tenantId))),
      tx.select().from(billAllocations).where(and(eq(billAllocations.voucher_id, voucherId), eq(billAllocations.tenant_id, tenantId))),
      tx.select().from(bankAllocations).where(and(eq(bankAllocations.voucher_id, voucherId), eq(bankAllocations.tenant_id, tenantId))),
    ]);
    if (fullVoucher) {
      deletedSnapshot.voucherNumber = fullVoucher.voucher_number;
      deletedSnapshot.voucherType = fullVoucher.voucher_type;
      deletedSnapshot.postingDate = fullVoucher.posting_date;
      deletedSnapshot.partyName = fullVoucher.party_name || "";
      deletedSnapshot.partyGstin = fullVoucher.party_gstin || "";
      deletedSnapshot.supplierInvoiceNo = fullVoucher.supplier_invoice_no || "";
      deletedSnapshot.supplierInvoiceDate = fullVoucher.supplier_invoice_date || "";
      deletedSnapshot.totalAmount = fullVoucher.total_amount;
      deletedSnapshot.taxableAmount = fullVoucher.taxable_amount;
      deletedSnapshot.gstAmount = fullVoucher.gst_amount;
      deletedSnapshot.ewayBillNo = fullVoucher.eway_bill_no || "";
      deletedSnapshot.irnNo = fullVoucher.irn_no || "";
      deletedSnapshot.billOfEntryNo = fullVoucher.bill_of_entry_no || "";
      deletedSnapshot.narration = fullVoucher.narration || "";
      deletedSnapshot.status = fullVoucher.status;
      deletedSnapshot.deletedByEmail = user.email || "";
      deletedSnapshot.journalLines = fullJl.map((l) => ({
        accountId: l.account_id,
        debit: l.debit,
        credit: l.credit,
        description: l.description,
        hsnCode: l.hsn_code,
        gstRate: l.gst_rate,
      }));
      deletedSnapshot.inventoryLines = fullInv.map((l) => ({
        itemName: l.item_name,
        hsnCode: l.hsn_code,
        qty: l.qty,
        unit: l.unit_code,
        rate: l.rate,
        taxableAmount: l.taxable_amount,
      }));
      deletedSnapshot.billAllocations = fullBills.map((b) => ({
        billName: b.bill_name,
        billType: b.bill_type,
        amount: b.amount,
        drCr: b.dr_cr,
      }));
      deletedSnapshot.bankAllocations = fullBank.map((b) => ({
        transactionType: b.transaction_type,
        instrumentNo: b.instrument_no,
        amount: b.amount,
      }));
    }

    // Reverse stock quantity impact for POSTED inventory movements before deleting
    if (lockedRow.status === "POSTED") {
      const prevMovs = await tx
        .select({
          item_id: inventoryMovements.item_id,
          movement_type: inventoryMovements.movement_type,
          qty: inventoryMovements.qty,
          unit_code: inventoryMovements.unit_code,
          alt_qty: inventoryMovements.alt_qty,
          alt_unit_code: inventoryMovements.alt_unit_code,
          batch_phys_diff: inventoryMovements.batch_phys_diff,
        })
        .from(inventoryMovements)
        .where(and(eq(inventoryMovements.voucher_id, voucherId), eq(inventoryMovements.tenant_id, tenantId)));

      if (prevMovs.length > 0) {
        const touchedIds = Array.from(new Set(prevMovs.map((m) => m.item_id).filter(Boolean)));
        const itemRows =
          touchedIds.length > 0
            ? await tx
                .select({
                  id: inventoryItems.id,
                  name: inventoryItems.name,
                  unit: inventoryItems.unit,
                  extra_units: inventoryItems.extra_units,
                  conversion_numerator: inventoryItems.conversion_numerator,
                  conversion_denominator: inventoryItems.conversion_denominator,
                  qty_on_hand: inventoryItems.qty_on_hand,
                  avg_cost: inventoryItems.avg_cost,
                })
                .from(inventoryItems)
                .where(and(eq(inventoryItems.tenant_id, tenantId), inArray(inventoryItems.id, touchedIds)))
            : [];
        const itemMap = new Map(itemRows.map((it) => [it.id, it]));
        const histLines =
          touchedIds.length > 0
            ? await tx
                .select({
                  item_name: voucherInventoryLines.item_name,
                  qty: voucherInventoryLines.qty,
                  unit_code: voucherInventoryLines.unit_code,
                  alt_qty: voucherInventoryLines.alt_qty,
                  alt_unit_code: voucherInventoryLines.alt_unit_code,
                })
                .from(voucherInventoryLines)
                .where(
                  and(
                    eq(voucherInventoryLines.tenant_id, tenantId),
                    inArray(voucherInventoryLines.item_id, touchedIds)
                  )
                )
                .limit(2000)
            : [];

        const deltaByItem = new Map<string, number>();
        const inwardDeletedIds = new Set<string>();
        for (const pm of prevMovs) {
          if (!pm.item_id) continue;
          if (pm.movement_type === "PHYSICAL_ADJUST") {
            const physDiff = Number(pm.batch_phys_diff || 0);
            if (Math.abs(physDiff) > 0.00001) {
              deltaByItem.set(pm.item_id, (deltaByItem.get(pm.item_id) ?? 0) - physDiff);
            }
            continue;
          }
          const im = itemMap.get(pm.item_id);
          const sign = pm.movement_type === "INWARD" ? -1 : pm.movement_type === "OUTWARD" ? 1 : 0;
          if (sign === 0) continue;
          if (pm.movement_type === "INWARD") inwardDeletedIds.add(pm.item_id);
          const extras = (() => {
            if (!im?.extra_units) return [] as string[];
            try { return JSON.parse(im.extra_units) as string[]; } catch { return [] as string[]; }
          })();
          const revBase = im
            ? resolveDualUnitDeduction({
                qty: Number(pm.qty || 0),
                entryUnit: pm.unit_code || im.unit || "PCS",
                explicitAltQty: Number(pm.alt_qty || 0),
                explicitAltUnit: pm.alt_unit_code || "",
                baseUnit: im.unit || pm.unit_code || "PCS",
                configuredExtraUnits: extras,
                configuredNum: Number(im.conversion_numerator || 1),
                configuredDen: Number(im.conversion_denominator || 1),
                historicalLines: histLines,
                itemName: im.name,
              }).baseQty
            : Number(pm.qty || 0);
          deltaByItem.set(pm.item_id, (deltaByItem.get(pm.item_id) ?? 0) + sign * revBase);
        }

        for (const it of itemRows) {
          const delta = deltaByItem.get(it.id) ?? 0;
          let nextAvg = Number(it.avg_cost || 0);
          if (inwardDeletedIds.has(it.id)) {
            const extras = (() => {
              if (!it.extra_units) return [] as string[];
              try { return JSON.parse(it.extra_units) as string[]; } catch { return [] as string[]; }
            })();
            const remInwards = await tx
              .select({
                qty: inventoryMovements.qty,
                unit_code: inventoryMovements.unit_code,
                alt_qty: inventoryMovements.alt_qty,
                alt_unit_code: inventoryMovements.alt_unit_code,
                total_value: inventoryMovements.total_value,
                unit_cost: inventoryMovements.unit_cost,
              })
              .from(inventoryMovements)
              .where(
                and(
                  eq(inventoryMovements.tenant_id, tenantId),
                  eq(inventoryMovements.item_id, it.id),
                  eq(inventoryMovements.movement_type, "INWARD"),
                  or(isNull(inventoryMovements.voucher_id), ne(inventoryMovements.voucher_id, voucherId))
                )
              );
            let sumQ = 0;
            let sumV = 0;
            for (const r of remInwards) {
              const baseQ = resolveDualUnitDeduction({
                qty: Math.max(0, Number(r.qty || 0)),
                entryUnit: r.unit_code || it.unit || "PCS",
                explicitAltQty: Number(r.alt_qty || 0),
                explicitAltUnit: r.alt_unit_code || "",
                baseUnit: it.unit || r.unit_code || "PCS",
                configuredExtraUnits: extras,
                configuredNum: Number(it.conversion_numerator || 1),
                configuredDen: Number(it.conversion_denominator || 1),
                historicalLines: histLines,
                itemName: it.name,
              }).baseQty;
              const tv = Math.abs(Number(r.total_value || 0));
              sumQ += baseQ;
              sumV += tv > 0 ? tv : baseQ * Math.max(0, Number(r.unit_cost || 0));
            }
            if (sumQ > 0 && sumV > 0) nextAvg = sumV / sumQ;
          }
          if (Math.abs(delta) > 0.00001 || inwardDeletedIds.has(it.id)) {
            await tx
              .update(inventoryItems)
              .set({
                qty_on_hand: (Number(it.qty_on_hand || 0) + delta).toFixed(4),
                ...(inwardDeletedIds.has(it.id) ? { avg_cost: Math.max(0, nextAvg).toFixed(4) } : {}),
              })
              .where(and(eq(inventoryItems.id, it.id), eq(inventoryItems.tenant_id, tenantId)));
          }
        }
      }
    }

    const [del] = await tx
      .delete(vouchers)
      .where(and(eq(vouchers.id, voucherId), eq(vouchers.tenant_id, tenantId)))
      .returning({ id: vouchers.id });
    return Boolean(del);
  });

  if (!deletedAtomic) {
    return NextResponse.json({ error: "Voucher already deleted concurrently." }, { status: 404 });
  }

  await appendTamperEvidentAuditLog({
    tenantId,
    entityId: existingV.entity_id,
    actorUserId: user.id,
    actorEmail: user.email || undefined,
    action: "VOUCHER_DELETED",
    resourceType: "VOUCHER",
    resourceId: existingV.id,
    voucherNumber: String(deletedSnapshot.voucherNumber || existingV.voucher_number),
    partyName: String(deletedSnapshot.partyName || ""),
    totalAmount: String(deletedSnapshot.totalAmount || "0"),
    summary: `DELETED ${String(deletedSnapshot.voucherType || "VOUCHER")} ${existingV.voucher_number} (${existingV.posting_date}) ₹${String(deletedSnapshot.totalAmount || "0")} — Party: ${String(deletedSnapshot.partyName || "—")} [prior status ${existingV.status}, ${(Array.isArray(deletedSnapshot.journalLines) ? deletedSnapshot.journalLines.length : 0)} GL lines, ${(Array.isArray(deletedSnapshot.inventoryLines) ? deletedSnapshot.inventoryLines.length : 0)} items archived permanently]`,
    before:
      Object.keys(deletedSnapshot).length > 0
        ? deletedSnapshot
        : {
            voucherNumber: existingV.voucher_number,
            postingDate: existingV.posting_date,
            status: existingV.status,
          },
    after: null,
  });

  return NextResponse.json({ ok: true });
}
