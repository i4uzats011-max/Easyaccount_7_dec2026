import fs from "node:fs";
import readline from "node:readline";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  accountGroups,
  bankAllocations,
  billAllocations,
  chartOfAccounts,
  db,
  godowns,
  inventoryItems,
  inventoryMovements,
  journalLines,
  partyProfiles,
  stockCategories,
  stockGroups,
  unitMasters,
  voucherInventoryLines,
  voucherTypes,
  vouchers,
} from "@/db";
import { ensureErpSchemaReady } from "@/lib/accounting";
import {
  areUnitsCompatible,
  canonicalItemGroupKey,
  canonicalizeUnderscoreItemName,
} from "@/lib/unit-conversion";

export interface TallyParsedSummary {
  filePath: string;
  dryRun: boolean;
  companyName: string;
  accountGroupsCount: number;
  unitMastersCount: number;
  godownsCount: number;
  stockGroupsCount: number;
  stockCategoriesCount: number;
  voucherTypesCount: number;
  ledgersCount: number;
  stockItemsCount: number;
  lockedStockItemsCount: number;
  vouchersTotalCount: number;
  vouchersPostedCount: number;
  vouchersCancelledCount: number;
  vouchersOptionalCount: number;
  vouchersDeletedSkipped: number;
  voucherTypeBreakdown: Record<string, number>;
  imbalancedVouchersCount: number;
  imbalancedExamples: Array<{ voucherNumber: string; date: string; debit: number; credit: number }>;
  unitViolationsCount: number;
  totalPostedDebit: number;
  totalPostedCredit: number;
  forexVouchersCount: number;
  importBoeVouchersCount: number;
  dateRange: { minDate: string; maxDate: string };
}

interface ParsedAccountGroup {
  name: string;
  parent: string;
  nature: "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE";
  affectsGrossProfit: boolean;
  isRevenue: boolean;
  isDeemedPositive: boolean;
  guid: string;
}

interface ParsedUnit {
  symbol: string;
  formalName: string;
  uqcCode: string;
  decimalPlaces: number;
  isSimpleUnit: boolean;
  baseUnitSymbol: string;
  conversionFactor: number;
  guid: string;
}

interface ParsedGodown {
  name: string;
  parent: string;
  guid: string;
}

interface ParsedStockItem {
  name: string;
  rawName?: string;
  parentGroup: string;
  category: string;
  unit: string;
  additionalUnit: string;
  extraUnits: string[];
  conversionNumerator: number;
  conversionDenominator: number;
  hsnCode: string;
  gstRate: number;
  openingQty: number;
  openingRate: number;
  isUnitLocked: boolean;
  guid: string;
}

interface ParsedLedger {
  name: string;
  parentGroup: string;
  gstin: string;
  pan: string;
  state: string;
  pincode: string;
  phone: string;
  email: string;
  gstRegType: string;
  country: string;
  openingBalance: number;
  isBillwiseOn: boolean;
  guid: string;
}

interface ParsedVoucherLine {
  ledgerName: string;
  debit: number;
  credit: number;
  isPartyLedger: boolean;
  currencyCode: string;
  exchangeRate: number;
  forexAmount: number;
  billAllocations: Array<{ billName: string; billType: string; amount: number }>;
  bankAllocations: Array<{
    txType: string;
    favouring: string;
    instrumentNo: string;
    instrumentDate: string;
    bankersDate: string;
    amount: number;
  }>;
}

interface ParsedVoucherInvLine {
  itemName: string;
  rawItemName?: string;
  godownName: string;
  destinationGodownName: string;
  batchName: string;
  entryDirection: "IN" | "OUT" | "PHYS";
  qty: number;
  billedQty: number;
  unitCode: string;
  altQty: number;
  altUnitCode: string;
  rate: number;
  rateUnitCode: string;
  discountPct: number;
  hsnCode: string;
  gstRate: number;
  assessableValue: number;
  amount: number;
  currencyCode: string;
  exchangeRate: number;
  forexAmount: number;
  accountingAllocations: Array<{ ledgerName: string; amount: number }>;
}

interface ParsedVoucher {
  voucherNumber: string;
  voucherTypeRaw: string;
  voucherTypeMapped: string;
  entryMode: string;
  postingDate: string;
  effectiveDate: string;
  supplierInvoiceNo: string;
  supplierInvoiceDate: string;
  partyName: string;
  partyGstin: string;
  placeOfSupply: string;
  gstRegType: string;
  narration: string;
  status: "POSTED" | "CANCELLED" | "OPTIONAL";
  isImport: boolean;
  billOfEntryNo: string;
  billOfEntryDate: string;
  portCode: string;
  assessableValue: number;
  currencyCode: string;
  exchangeRate: number;
  forexAmount: number;
  irnNo: string;
  ewayBillNo: string;
  isGstUncertain: boolean;
  guid: string;
  remoteId: string;
  alteredBy: string;
  alteredOn: string;
  lines: ParsedVoucherLine[];
  invLines: ParsedVoucherInvLine[];
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();
}

function extractTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${tag}>`, "i");
  const m = re.exec(block);
  return m ? decodeXmlEntities(m[1]) : "";
}

function stripNestedLists(block: string): string {
  // Peel the outermost *.LIST wrapper (if block itself is a *.LIST element) before stripping child *.LIST blocks
  let cleaned = block.trim();
  const outerListMatch = /^<([A-Z0-9_]+\.LIST)(?:\s[^>]*)?>([\s\S]*)<\/\1>$/i.exec(cleaned);
  if (outerListMatch) {
    cleaned = outerListMatch[2];
  }
  for (let pass = 0; pass < 4; pass++) {
    const next = cleaned.replace(/<([A-Z0-9_]+\.LIST)(?:\s[^>]*)?>[\s\S]*?<\/\1>/gi, "");
    if (next === cleaned) break;
    cleaned = next;
  }
  return cleaned;
}

function extractAttr(openTag: string, attr: string): string {
  const re = new RegExp(`${attr}=["']([^"']*)["']`, "i");
  const m = re.exec(openTag);
  return m ? decodeXmlEntities(m[1]) : "";
}

function extractAllBlocks(block: string, tag: string): string[] {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>[\\s\\S]*?<\\/${tag}>`, "gi");
  return block.match(re) ?? [];
}

function tallyDateToIso(raw: string): string {
  const clean = raw.trim();
  if (/^\d{8}$/.test(clean)) {
    return `${clean.slice(0, 4)}-${clean.slice(4, 6)}-${clean.slice(6, 8)}`;
  }
  return clean;
}

/**
 * Parses Tally amounts including forex expressions like:
 * "-45.0000 $ @ ? 83.3931/ $ = -? 3752.69" or simple "-12500.00"
 */
export function parseTallyAmountExpr(raw: string): {
  inrAmount: number;
  currencyCode: string;
  exchangeRate: number;
  forexAmount: number;
} {
  const s = (raw || "").replace(/,/g, "").trim();
  if (!s) return { inrAmount: 0, currencyCode: "INR", exchangeRate: 1, forexAmount: 0 };

  if (s.includes("=")) {
    const [lhs, rhs] = s.split("=");
    const rhsIsNeg = /^\s*-/.test(rhs || "") || (/^\s*-/.test(lhs || "") && !/^\s*\+/.test(rhs || ""));
    const rhsNumMatch = /\d+(?:\.\d+)?/.exec(rhs || "");
    const absInr = rhsNumMatch ? Number(rhsNumMatch[0]) : 0;
    const inrAmount = rhsIsNeg ? -absInr : absInr;
    const fxQtyMatch = /(-?\d+(?:\.\d+)?)\s*([$€£]|USD|EUR|GBP)/i.exec(lhs || "");
    const fxRateMatch = /@\s*[^0-9]*(\d+(?:\.\d+)?)/.exec(lhs || "");
    const sym = fxQtyMatch?.[2] || "USD";
    const currencyCode = sym === "$" ? "USD" : sym === "€" ? "EUR" : sym === "£" ? "GBP" : sym.toUpperCase();
    return {
      inrAmount: Number.isFinite(inrAmount) ? Number(inrAmount.toFixed(2)) : 0,
      currencyCode,
      exchangeRate: fxRateMatch ? Number(fxRateMatch[1]) || 1 : 1,
      forexAmount: fxQtyMatch ? Number(fxQtyMatch[1]) || 0 : 0,
    };
  }

  const isNeg = /^\s*-/.test(s);
  const numMatch = /\d+(?:\.\d+)?/.exec(s);
  const rawVal = numMatch ? Number(numMatch[0]) : 0;
  const val = isNeg ? -rawVal : rawVal;
  return {
    inrAmount: Number.isFinite(val) ? Number(val.toFixed(2)) : 0,
    currencyCode: "INR",
    exchangeRate: 1,
    forexAmount: 0,
  };
}

/**
 * Parses Tally quantity strings like " 120.50 KGS" or "500 NOS = 10 BOX"
 */
export function parseTallyQtyExpr(raw: string): { qty: number; unit: string; altQty: number; altUnit: string } {
  const s = (raw || "").trim();
  if (!s) return { qty: 0, unit: "", altQty: 0, altUnit: "" };
  const parts = s.split("=");
  const p1 = /(\-?\d+(?:\.\d+)?)\s*([A-Za-z0-9_-]+)/.exec(parts[0] || "");
  const p2 = parts[1] ? /(\-?\d+(?:\.\d+)?)\s*([A-Za-z0-9_-]+)/.exec(parts[1]) : null;
  return {
    qty: p1 ? Math.abs(Number(p1[1]) || 0) : 0,
    unit: p1 ? p1[2].trim().toUpperCase() : "",
    altQty: p2 ? Math.abs(Number(p2[1]) || 0) : 0,
    altUnit: p2 ? p2[2].trim().toUpperCase() : "",
  };
}

/**
 * Parses Tally rate expressions including forex + explicit pricing unit:
 * e.g. "0.8400 $ = ? 71.95/KGS" -> { inrRate: 71.95, rateUnitCode: "KGS" }
 *      "2.05/PCS"              -> { inrRate: 2.05,  rateUnitCode: "PCS" }
 */
export function parseTallyRateExpr(raw: string): {
  inrRate: number;
  rateUnitCode: string;
  currencyCode: string;
  forexRate: number;
} {
  const s = (raw || "").replace(/,/g, "").trim();
  if (!s) return { inrRate: 0, rateUnitCode: "", currencyCode: "INR", forexRate: 1 };

  const slashIdx = s.lastIndexOf("/");
  const unitCandidate =
    slashIdx >= 0
      ? (s.slice(slashIdx + 1).trim().match(/^[A-Za-z0-9_-]{1,16}/)?.[0] || "").toUpperCase()
      : "";
  const rateBody = slashIdx >= 0 ? s.slice(0, slashIdx).trim() : s;
  const parsedAmt = parseTallyAmountExpr(rateBody);
  return {
    inrRate: Math.abs(parsedAmt.inrAmount),
    rateUnitCode: unitCandidate === "INR" || unitCandidate === "RS" ? "" : unitCandidate,
    currencyCode: parsedAmt.currencyCode,
    forexRate: parsedAmt.exchangeRate !== 1 ? parsedAmt.exchangeRate : 1,
  };
}

export function mapTallyVoucherType(rawName: string, parentName = ""): string {
  const combined = `${parentName || ""} ${rawName}`.trim().toLowerCase();
  if (combined.includes("credit note")) return "CREDIT_NOTE";
  if (combined.includes("debit note")) return "DEBIT_NOTE";
  if (combined.includes("stock journal")) return "STOCK_JOURNAL";
  if (combined.includes("physical stock")) return "PHYSICAL_STOCK";
  if (combined.includes("manufacturing")) return "MANUFACTURING";
  if (combined.includes("receipt")) return "RECEIPT";
  if (combined.includes("payment")) return "PAYMENT";
  if (combined.includes("contra")) return "CONTRA";
  if (combined.includes("sales")) return "SALES";
  if (combined.includes("purchase")) return "PURCHASE";
  if (combined.includes("payroll")) return "PAYROLL";
  if (combined.includes("journal")) return "JOURNAL";
  return "JOURNAL";
}

function resolveGroupNature(
  name: string,
  parent: string,
  isRevenue: boolean,
  isDeemedPos: boolean
): "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE" {
  const key = `${name} ${parent}`.toLowerCase();
  if (/capital account|reserves|surplus|retained earnings/.test(key)) return "EQUITY";
  if (/sales|direct income|indirect income/.test(key)) return "REVENUE";
  if (/purchase|direct expense|indirect expense/.test(key)) return "EXPENSE";
  if (/loans \(liability\)|current liabilities|duties & taxes|sundry creditors|provisions/.test(key)) {
    return "LIABILITY";
  }
  if (/fixed assets|investments|current assets|bank|cash|sundry debtors|stock-in-hand/.test(key)) {
    return "ASSET";
  }
  if (isRevenue) return isDeemedPos ? "EXPENSE" : "REVENUE";
  return isDeemedPos ? "ASSET" : "LIABILITY";
}

function inferGlCodePrefix(nature: "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE", idx: number): string {
  const base =
    nature === "ASSET"
      ? 110000
      : nature === "LIABILITY"
        ? 210000
        : nature === "EQUITY"
          ? 310000
          : nature === "REVENUE"
            ? 410000
            : 510000;
  return String(base + idx);
}

function detectFileEncoding(filePath: string): BufferEncoding {
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(4);
    fs.readSync(fd, buf, 0, 4, 0);
    if (buf[0] === 0xff && buf[1] === 0xfe) return "utf16le";
    return "utf8";
  } finally {
    fs.closeSync(fd);
  }
}

function mapLedgerLine(block: string, defaultSignCreditPositive = true): ParsedVoucherLine {
  const top = stripNestedLists(block);
  const ledgerName = extractTag(top, "LEDGERNAME");
  const amtExpr = parseTallyAmountExpr(extractTag(top, "AMOUNT"));
  const deemedPositive = extractTag(top, "ISDEEMEDPOSITIVE").toLowerCase() === "yes";
  const isPartyLedger = extractTag(top, "ISPARTYLEDGER").toLowerCase() === "yes";

  // In Tally XML: negative amount (or ISDEEMEDPOSITIVE=Yes with negative amount) = Debit; positive = Credit
  const absAmt = Math.abs(amtExpr.inrAmount);
  let isDebit = amtExpr.inrAmount < 0;
  if (amtExpr.inrAmount === 0 && deemedPositive && defaultSignCreditPositive) isDebit = true;

  const billBlocks = extractAllBlocks(block, "BILLALLOCATIONS.LIST");
  const billAllocs = billBlocks
    .map((bb) => ({
      billName: extractTag(bb, "NAME"),
      billType: extractTag(bb, "BILLTYPE") || "New Ref",
      amount: Math.abs(parseTallyAmountExpr(extractTag(bb, "AMOUNT")).inrAmount),
    }))
    .filter((b) => b.billName);

  const bankBlocks = extractAllBlocks(block, "BANKALLOCATIONS.LIST");
  const bankAllocs = bankBlocks.map((bk) => ({
    txType: extractTag(bk, "TRANSACTIONTYPE") || "Bank Transfer",
    favouring: extractTag(bk, "PAYMENTFAVOURING"),
    instrumentNo: extractTag(bk, "INSTRUMENTNUMBER"),
    instrumentDate: tallyDateToIso(extractTag(bk, "INSTRUMENTDATE")),
    bankersDate: tallyDateToIso(extractTag(bk, "BANKERSDATE")),
    amount: Math.abs(parseTallyAmountExpr(extractTag(bk, "AMOUNT")).inrAmount),
  }));

  return {
    ledgerName,
    debit: isDebit ? absAmt : 0,
    credit: isDebit ? 0 : absAmt,
    isPartyLedger,
    currencyCode: amtExpr.currencyCode,
    exchangeRate: amtExpr.exchangeRate,
    forexAmount: amtExpr.forexAmount,
    billAllocations: billAllocs,
    bankAllocations: bankAllocs,
  };
}

function mapInvLine(block: string, defaultDir: "IN" | "OUT" | "PHYS"): ParsedVoucherInvLine {
  const top = stripNestedLists(block);
  const rawItemName = extractTag(top, "STOCKITEMNAME");
  const itemName = canonicalizeUnderscoreItemName(rawItemName) || rawItemName.trim();
  const actual = parseTallyQtyExpr(extractTag(top, "ACTUALQTY"));
  const billed = parseTallyQtyExpr(extractTag(top, "BILLEDQTY"));
  const rateParsed = parseTallyRateExpr(extractTag(top, "RATE"));
  const amtExpr = parseTallyAmountExpr(extractTag(top, "AMOUNT"));
  const discountPct = Math.abs(Number(extractTag(top, "DISCOUNT") || "0")) || 0;
  const assessableValue = Math.abs(
    parseTallyAmountExpr(extractTag(top, "GSTOVRDNASSESSABLEVALUE") || extractTag(block, "GSTOVRDNASSESSABLEVALUE")).inrAmount
  );
  const hsnCode = extractTag(top, "GSTHSNNAME");
  const rateDetails = extractAllBlocks(block, "RATEDETAILS.LIST");
  const igstBlock = rateDetails.find((rb) => /igst|integrated/i.test(extractTag(rb, "GSTRATEDUTYHEAD")));
  const cgstBlock = rateDetails.find((rb) => /\bcgst\b/i.test(extractTag(rb, "GSTRATEDUTYHEAD")));
  const sgstBlock = rateDetails.find((rb) => /\bsgst\b/i.test(extractTag(rb, "GSTRATEDUTYHEAD")));
  const parsedGstRate = igstBlock
    ? Number(extractTag(igstBlock, "GSTRATE") || "0") || 0
    : (Number(extractTag(cgstBlock || "", "GSTRATE") || "0") || 0) +
      (Number(extractTag(sgstBlock || "", "GSTRATE") || "0") || 0);

  const batchBlock = extractAllBlocks(block, "BATCHALLOCATIONS.LIST")[0] ?? "";
  const godownName =
    extractTag(batchBlock, "GODOWNNAME") || extractTag(top, "GODOWNNAME") || "Main Location";
  const destGodown =
    extractTag(batchBlock, "DESTINATIONGODOWNNAME") || extractTag(top, "DESTINATIONGODOWNNAME") || "";
  const batchName = extractTag(batchBlock, "BATCHNAME") || "Primary Batch";

  const allocBlocks = extractAllBlocks(block, "ACCOUNTINGALLOCATIONS.LIST");
  const accountingAllocations = allocBlocks
    .map((ab) => {
      const abTop = stripNestedLists(ab);
      return {
        ledgerName: extractTag(abTop, "LEDGERNAME"),
        amount: parseTallyAmountExpr(extractTag(abTop, "AMOUNT")).inrAmount,
      };
    })
    .filter((a) => a.ledgerName);

  const unitCode = (actual.unit || billed.unit || "").toUpperCase();
  const DeemedIn = extractTag(top, "ISDEEMEDPOSITIVE").toLowerCase() === "yes";
  return {
    itemName,
    rawItemName: rawItemName.trim(),
    godownName,
    destinationGodownName: destGodown,
    batchName,
    entryDirection: defaultDir === "PHYS" ? "PHYS" : DeemedIn ? "IN" : "OUT",
    qty: actual.qty || billed.qty,
    billedQty: billed.qty || actual.qty,
    unitCode,
    altQty: actual.altQty || billed.altQty,
    altUnitCode: actual.altUnit || billed.altUnit,
    rate: rateParsed.inrRate,
    rateUnitCode: rateParsed.rateUnitCode || unitCode,
    discountPct,
    hsnCode,
    gstRate: Number.isFinite(parsedGstRate) ? parsedGstRate : 0,
    assessableValue,
    amount: Math.abs(amtExpr.inrAmount),
    currencyCode: amtExpr.currencyCode !== "INR" ? amtExpr.currencyCode : rateParsed.currencyCode,
    exchangeRate: amtExpr.exchangeRate !== 1 ? amtExpr.exchangeRate : rateParsed.forexRate,
    forexAmount: amtExpr.forexAmount,
    accountingAllocations,
  };
}

/**
 * Streaming Tally XML Architecture Mapper & Importer (supports 500MB+ Tally exports without OOM).
 * Run with `dryRun: true` to validate counts, Double-Entry Dr===Cr, Unit Locks, and GST splits before writing to Postgres.
 */
export async function parseTallyXmlModel(
  filePath: string,
  opts: {
    dryRun: boolean;
    tenantId?: string;
    entityId?: string;
    createdBy?: string;
    replaceExisting?: boolean;
  }
): Promise<TallyParsedSummary> {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Tally XML file not found at ${filePath}`);
  }

  const encoding = detectFileEncoding(filePath);
  const createLineReader = () =>
    readline.createInterface({
      input: fs.createReadStream(filePath, { encoding }),
      crlfDelay: Infinity,
    });

  let companyName = "";
  const accountGroupsMap = new Map<string, ParsedAccountGroup>();
  const unitsMap = new Map<string, ParsedUnit>();
  const godownsMap = new Map<string, ParsedGodown>();
  const stockGroupsSet = new Map<string, string>();
  const stockCategoriesSet = new Map<string, string>();
  const voucherTypeParentMap = new Map<string, { parent: string; numbering: string }>();
  const ledgersMap = new Map<string, ParsedLedger>();
  const stockItemsMap = new Map<string, ParsedStockItem>();

  const voucherTypeBreakdown: Record<string, number> = {};
  const imbalancedExamples: TallyParsedSummary["imbalancedExamples"] = [];
  let vouchersTotalCount = 0;
  let vouchersPostedCount = 0;
  let vouchersCancelledCount = 0;
  let vouchersOptionalCount = 0;
  let vouchersDeletedSkipped = 0;
  let imbalancedVouchersCount = 0;
  let unitViolationsCount = 0;
  let totalPostedDebit = 0;
  let totalPostedCredit = 0;
  let forexVouchersCount = 0;
  let importBoeVouchersCount = 0;
  let minDate = "";
  let maxDate = "";

  const voucherBatch: ParsedVoucher[] = [];
  const existingVoucherGuids = new Set<string>();
  const voucherPartyGstinMap = new Map<string, string>();
  const itemQtyTrack = new Map<string, number>();
  const touchedItemQtys = new Map<string, number>();
  let mastersFlushedToDb = false;

  // Id lookups populated once masters flush when !dryRun
  const ledgerIdByName = new Map<string, string>();
  const itemIdByName = new Map<string, string>();

  async function flushMastersIfNeeded() {
    if (opts.dryRun || mastersFlushedToDb) return;
    if (!opts.tenantId || !opts.entityId) {
      throw new Error("tenantId and entityId are required when dryRun=false");
    }
    await ensureErpSchemaReady();

    const tId = opts.tenantId;
    const eId = opts.entityId;

    if (opts.replaceExisting) {
      await db.transaction(async (tx) => {
        await tx.execute(sql`DELETE FROM inventory_movements WHERE tenant_id = ${tId}`);
        await tx.execute(sql`DELETE FROM voucher_inventory_lines WHERE tenant_id = ${tId}`);
        await tx.execute(sql`DELETE FROM bill_allocations WHERE tenant_id = ${tId}`);
        await tx.execute(sql`DELETE FROM bank_allocations WHERE tenant_id = ${tId}`);
        await tx.execute(sql`DELETE FROM journal_lines WHERE tenant_id = ${tId}`);
        await tx.execute(sql`DELETE FROM vouchers WHERE tenant_id = ${tId}`);
        await tx.execute(sql`DELETE FROM inventory_items WHERE tenant_id = ${tId}`);
        await tx.execute(sql`DELETE FROM party_profiles WHERE tenant_id = ${tId}`);
        await tx.execute(sql`DELETE FROM chart_of_accounts WHERE tenant_id = ${tId}`);
        await tx.execute(sql`DELETE FROM godowns WHERE tenant_id = ${tId}`);
        await tx.execute(sql`DELETE FROM stock_categories WHERE tenant_id = ${tId}`);
        await tx.execute(sql`DELETE FROM stock_groups WHERE tenant_id = ${tId}`);
        await tx.execute(sql`DELETE FROM voucher_types WHERE tenant_id = ${tId}`);
        await tx.execute(sql`DELETE FROM unit_masters WHERE tenant_id = ${tId}`);
        await tx.execute(sql`DELETE FROM account_groups WHERE tenant_id = ${tId}`);
      });
    }

    await db.transaction(async (tx) => {
      if (accountGroupsMap.size > 0) {
        const exGroups = await tx
          .select({ name: accountGroups.name })
          .from(accountGroups)
          .where(and(eq(accountGroups.tenant_id, tId), eq(accountGroups.entity_id, eId)));
        const exNames = new Set(exGroups.map((g) => g.name.toLowerCase()));
        const rows = Array.from(accountGroupsMap.values())
          .filter((g) => !exNames.has(g.name.toLowerCase()))
          .map((g) => ({
            tenant_id: tId,
            entity_id: eId,
            name: g.name,
            parent_group_name: g.parent,
            nature: g.nature,
            affects_gross_profit: g.affectsGrossProfit,
            is_revenue: g.isRevenue,
            is_deemed_positive: g.isDeemedPositive,
            tally_guid: g.guid,
          }));
        if (rows.length > 0) await tx.insert(accountGroups).values(rows);
      }

      if (unitsMap.size > 0 || stockItemsMap.size > 0) {
        const existingUnits = await tx
          .select({ symbol: unitMasters.symbol, id: unitMasters.id })
          .from(unitMasters)
          .where(eq(unitMasters.tenant_id, tId));
        const existingSymSet = new Set(existingUnits.map((u) => u.symbol.toUpperCase()));
        // Also auto-register any Base/Alternate unit symbols used by StockItems so additional_unit_id links cleanly
        for (const it of stockItemsMap.values()) {
          for (const sym of [it.unit, it.additionalUnit, ...(it.extraUnits || [])]) {
            const clean = sym.trim().toUpperCase();
            if (clean && !unitsMap.has(clean)) {
              unitsMap.set(clean, {
                symbol: clean,
                formalName: clean,
                uqcCode: `${clean}-${clean}`,
                decimalPlaces: 2,
                isSimpleUnit: true,
                baseUnitSymbol: "",
                conversionFactor: 1,
                guid: "",
              });
            }
          }
        }
        const toInsert = Array.from(unitsMap.values())
          .filter((u) => !existingSymSet.has(u.symbol.toUpperCase()))
          .map((u) => ({
            tenant_id: tId,
            entity_id: eId,
            symbol: u.symbol.toUpperCase(),
            formal_name: u.formalName || u.symbol,
            uqc_code: u.uqcCode || `${u.symbol.toUpperCase()}-${u.symbol.toUpperCase()}`,
            decimal_places: u.decimalPlaces,
            is_simple_unit: u.isSimpleUnit,
            conversion_factor: u.conversionFactor.toFixed(4),
            tally_guid: u.guid,
          }));
        if (toInsert.length > 0) await tx.insert(unitMasters).values(toInsert);
      }

      if (godownsMap.size > 0) {
        const exGds = await tx
          .select({ name: godowns.name })
          .from(godowns)
          .where(and(eq(godowns.tenant_id, tId), eq(godowns.entity_id, eId)));
        const exGdNames = new Set(exGds.map((g) => g.name.toLowerCase()));
        const rows = Array.from(godownsMap.values())
          .filter((g) => !exGdNames.has(g.name.toLowerCase()))
          .map((g) => ({
            tenant_id: tId,
            entity_id: eId,
            name: g.name,
            parent_godown_name: g.parent,
            tally_guid: g.guid,
          }));
        if (rows.length > 0) await tx.insert(godowns).values(rows);
      }

      if (stockGroupsSet.size > 0) {
        const exSg = await tx
          .select({ name: stockGroups.name })
          .from(stockGroups)
          .where(and(eq(stockGroups.tenant_id, tId), eq(stockGroups.entity_id, eId)));
        const exSgNames = new Set(exSg.map((g) => g.name.toLowerCase()));
        const rows = Array.from(stockGroupsSet.entries())
          .filter(([name]) => !exSgNames.has(name.toLowerCase()))
          .map(([name, parent]) => ({
            tenant_id: tId,
            entity_id: eId,
            name,
            parent_group_name: parent,
          }));
        if (rows.length > 0) await tx.insert(stockGroups).values(rows);
      }

      if (stockCategoriesSet.size > 0) {
        const exSc = await tx
          .select({ name: stockCategories.name })
          .from(stockCategories)
          .where(and(eq(stockCategories.tenant_id, tId), eq(stockCategories.entity_id, eId)));
        const exScNames = new Set(exSc.map((g) => g.name.toLowerCase()));
        const rows = Array.from(stockCategoriesSet.entries())
          .filter(([name]) => !exScNames.has(name.toLowerCase()))
          .map(([name, parent]) => ({
            tenant_id: tId,
            entity_id: eId,
            name,
            parent_category_name: parent,
          }));
        if (rows.length > 0) await tx.insert(stockCategories).values(rows);
      }

      if (voucherTypeParentMap.size > 0) {
        const exVt = await tx
          .select({ name: voucherTypes.name })
          .from(voucherTypes)
          .where(and(eq(voucherTypes.tenant_id, tId), eq(voucherTypes.entity_id, eId)));
        const exVtNames = new Set(exVt.map((v) => v.name.toLowerCase()));
        const rows = Array.from(voucherTypeParentMap.entries())
          .filter(([name]) => !exVtNames.has(name.toLowerCase()))
          .map(([name, info]) => ({
            tenant_id: tId,
            entity_id: eId,
            name,
            parent_type: mapTallyVoucherType(name, info.parent),
            numbering_method: info.numbering || "Automatic",
          }));
        if (rows.length > 0) await tx.insert(voucherTypes).values(rows);
      }

      // Ledgers -> chartOfAccounts & partyProfiles
      const existingAccs = await tx
        .select()
        .from(chartOfAccounts)
        .where(and(eq(chartOfAccounts.tenant_id, tId), eq(chartOfAccounts.entity_id, eId)));
      for (const a of existingAccs) ledgerIdByName.set(a.name.trim().toLowerCase(), a.id);

      let glIdx = existingAccs.length + 1;
      const newAccountsToInsert: Array<typeof chartOfAccounts.$inferInsert> = [];
      const newPartiesToInsert: Array<typeof partyProfiles.$inferInsert> = [];
      for (const l of ledgersMap.values()) {
        const key = l.name.trim().toLowerCase();
        if (ledgerIdByName.has(key)) continue;
        const ag = accountGroupsMap.get(l.parentGroup);
        const nature = ag?.nature ?? resolveGroupNature(l.parentGroup, l.parentGroup, false, true);
        newAccountsToInsert.push({
          tenant_id: tId,
          entity_id: eId,
          gl_code: inferGlCodePrefix(nature, glIdx++),
          name: l.name,
          account_group: nature,
          sub_group: l.parentGroup,
          opening_balance: Math.abs(l.openingBalance).toFixed(2),
          opening_balance_type: l.openingBalance < 0 ? "DR" : "CR",
          parent_group_name: l.parentGroup,
          is_billwise_on: l.isBillwiseOn,
          is_bank_account: /bank accounts|bank od|bank occ/i.test(l.parentGroup),
          tally_guid: l.guid,
        });

        const pLower = l.parentGroup.toLowerCase();
        if (/debtor|creditor|customer|vendor|loan/.test(pLower) || l.gstin) {
          newPartiesToInsert.push({
            tenant_id: tId,
            entity_id: eId,
            party_type: pLower.includes("debtor") ? "CUSTOMER" : pLower.includes("creditor") ? "VENDOR" : "BOTH",
            group_ledger_name: l.parentGroup,
            name: l.name,
            pan: l.pan,
            gstin: l.gstin,
            gst_registration_type: l.gstRegType || "Regular",
            country_of_residence: l.country || "India",
            email: l.email,
            phone: l.phone,
            state: l.state,
            pincode: l.pincode,
            tally_guid: l.guid,
          });
        }
      }

      for (let i = 0; i < newAccountsToInsert.length; i += 250) {
        const slice = newAccountsToInsert.slice(i, i + 250);
        const inserted = await tx
          .insert(chartOfAccounts)
          .values(slice)
          .returning({ id: chartOfAccounts.id, name: chartOfAccounts.name });
        for (const row of inserted) ledgerIdByName.set(row.name.trim().toLowerCase(), row.id);
      }

      for (let i = 0; i < newPartiesToInsert.length; i += 250) {
        await tx.insert(partyProfiles).values(newPartiesToInsert.slice(i, i + 250));
      }

      // Stock Items
      const unitRows = await tx
        .select({ id: unitMasters.id, symbol: unitMasters.symbol })
        .from(unitMasters)
        .where(eq(unitMasters.tenant_id, tId));
      const unitIdMap = new Map(unitRows.map((u) => [u.symbol.trim().toUpperCase(), u.id]));

      const existingItems = await tx
        .select({
          id: inventoryItems.id,
          name: inventoryItems.name,
          unit: inventoryItems.unit,
          tally_guid: inventoryItems.tally_guid,
          qty_on_hand: inventoryItems.qty_on_hand,
        })
        .from(inventoryItems)
        .where(and(eq(inventoryItems.tenant_id, tId), eq(inventoryItems.entity_id, eId)));
      for (const it of existingItems) {
        const unitK = `${it.name.trim().toLowerCase()}::${(it.unit || "NOS").trim().toUpperCase()}`;
        if (it.tally_guid) itemIdByName.set(`guid::${it.tally_guid}`, it.id);
        itemIdByName.set(unitK, it.id);
        if (!itemIdByName.has(it.name.trim().toLowerCase())) {
          itemIdByName.set(it.name.trim().toLowerCase(), it.id);
        }
        itemQtyTrack.set(it.id, Number(it.qty_on_hand || 0));
      }

      const exVouchers = await tx
        .select({ tally_guid: vouchers.tally_guid })
        .from(vouchers)
        .where(and(eq(vouchers.tenant_id, tId), eq(vouchers.entity_id, eId)));
      for (const ev of exVouchers) {
        if (ev.tally_guid) existingVoucherGuids.add(ev.tally_guid);
      }

      // Non-merging 1-to-1 item insert: each distinct XML <STOCKITEM> keeps its own row & unit/HSN/qty,
      // with underscore clutter stripped purely from its display `name`.
      const itemsToInsert: Array<typeof inventoryItems.$inferInsert> = [];
      const insertMetaKeys: string[] = [];
      let skuIdx = existingItems.length + 1;
      for (const [rawMapKey, it] of stockItemsMap.entries()) {
        const unitSym = (it.unit || "NOS").toUpperCase();
        const guidKey = it.guid ? `guid::${it.guid}` : "";
        const unitK = `${it.name.trim().toLowerCase()}::${unitSym}`;
        if ((guidKey && itemIdByName.has(guidKey)) || (!it.guid && itemIdByName.has(unitK))) {
          const matchedId = (guidKey && itemIdByName.get(guidKey)) || itemIdByName.get(unitK)!;
          itemIdByName.set(rawMapKey, matchedId);
          continue;
        }
        const addSym = (it.additionalUnit || "").toUpperCase();
        insertMetaKeys.push(rawMapKey);
        itemsToInsert.push({
          tenant_id: tId,
          entity_id: eId,
          unit_id: unitIdMap.get(unitSym) ?? null,
          additional_unit_id: addSym ? (unitIdMap.get(addSym) ?? null) : null,
          sku: `XML-${String(skuIdx++).padStart(5, "0")}`,
          name: it.name,
          stock_group_name: it.parentGroup,
          stock_category_name: it.category,
          hsn_code: it.hsnCode || "8471",
          gst_rate: it.gstRate.toFixed(2),
          unit: unitSym,
          extra_units: JSON.stringify(
            Array.from(
              new Set([addSym, ...(it.extraUnits || []).map((u) => String(u || "").toUpperCase())].filter((u) => u && u !== unitSym))
            )
          ),
          conversion_numerator: it.conversionNumerator.toFixed(4),
          conversion_denominator: it.conversionDenominator.toFixed(4),
          is_unit_locked: it.isUnitLocked,
          qty_on_hand: it.openingQty.toFixed(4),
          avg_cost: it.openingRate.toFixed(4),
          tally_guid: it.guid,
        });
      }

      for (let i = 0; i < itemsToInsert.length; i += 250) {
        const slice = itemsToInsert.slice(i, i + 250);
        const inserted = await tx
          .insert(inventoryItems)
          .values(slice)
          .returning({
            id: inventoryItems.id,
            name: inventoryItems.name,
            unit: inventoryItems.unit,
            tally_guid: inventoryItems.tally_guid,
            qty_on_hand: inventoryItems.qty_on_hand,
          });
        for (let rIdx = 0; rIdx < inserted.length; rIdx++) {
          const row = inserted[rIdx];
          const rawK = insertMetaKeys[i + rIdx];
          if (rawK) itemIdByName.set(rawK, row.id);
          if (row.tally_guid) itemIdByName.set(`guid::${row.tally_guid}`, row.id);
          itemIdByName.set(`${row.name.trim().toLowerCase()}::${(row.unit || "NOS").toUpperCase()}`, row.id);
          if (!itemIdByName.has(row.name.trim().toLowerCase())) {
            itemIdByName.set(row.name.trim().toLowerCase(), row.id);
          }
          itemQtyTrack.set(row.id, Number(row.qty_on_hand || 0));
        }
      }
    });

    mastersFlushedToDb = true;
  }

  async function flushVoucherBatch() {
    if (opts.dryRun || voucherBatch.length === 0) {
      voucherBatch.length = 0;
      return;
    }
    await flushMastersIfNeeded();
    const tId = opts.tenantId!;
    const eId = opts.entityId!;
    const fallbackLedgerId = Array.from(ledgerIdByName.values())[0];
    if (!fallbackLedgerId) return;

    const pendingBatch = voucherBatch.filter((pv) => !pv.guid || !existingVoucherGuids.has(pv.guid));
    if (pendingBatch.length === 0) {
      voucherBatch.length = 0;
      return;
    }

    const vPayloads: Array<typeof vouchers.$inferInsert> = pendingBatch.map((pv) => {
      const drTotal = pv.lines.reduce((s, l) => s + l.debit, 0);
      const invTotal = pv.invLines.reduce((s, i) => s + i.amount, 0);
      const totalAmt = drTotal > 0 ? drTotal : invTotal;

      let igstAmt = 0;
      let cgstAmt = 0;
      let sgstAmt = 0;
      let tdsAmt = 0;
      for (const l of pv.lines) {
        const net = Math.abs(l.debit - l.credit);
        if (/\bigst\b/i.test(l.ledgerName)) igstAmt += net;
        else if (/\bcgst\b/i.test(l.ledgerName)) cgstAmt += net;
        else if (/\bsgst\b/i.test(l.ledgerName)) sgstAmt += net;
        else if (/\btds\b/i.test(l.ledgerName)) tdsAmt += net;
      }
      const gstAmt = igstAmt + cgstAmt + sgstAmt;
      const taxableAmt = invTotal > 0 ? invTotal : Math.max(0, totalAmt - gstAmt);
      const partyLedgerMeta = pv.partyName ? ledgersMap.get(pv.partyName) : undefined;

      return {
        tenant_id: tId,
        entity_id: eId,
        voucher_number: pv.voucherNumber || `TALLY-${Date.now()}`,
        voucher_type: pv.voucherTypeMapped,
        voucher_sub_type: pv.voucherTypeRaw,
        entry_mode: pv.entryMode,
        posting_date: pv.postingDate,
        effective_date: pv.effectiveDate || pv.postingDate,
        supplier_invoice_no: pv.supplierInvoiceNo,
        supplier_invoice_date: pv.supplierInvoiceDate,
        narration: pv.narration,
        party_name: pv.partyName,
        party_gstin: pv.partyGstin || partyLedgerMeta?.gstin || "",
        place_of_supply: pv.placeOfSupply,
        gst_registration_type: pv.gstRegType || partyLedgerMeta?.gstRegType || "Regular",
        taxable_amount: taxableAmt.toFixed(2),
        gst_amount: gstAmt.toFixed(2),
        igst_amount: igstAmt.toFixed(2),
        cgst_amount: cgstAmt.toFixed(2),
        sgst_amount: sgstAmt.toFixed(2),
        tds_amount: tdsAmt.toFixed(2),
        total_amount: totalAmt.toFixed(2),
        is_import: pv.isImport,
        bill_of_entry_no: pv.billOfEntryNo,
        bill_of_entry_date: pv.billOfEntryDate,
        port_code: pv.portCode,
        assessable_value: pv.assessableValue.toFixed(2),
        currency_code: pv.currencyCode,
        exchange_rate: pv.exchangeRate.toFixed(6),
        forex_amount: pv.forexAmount.toFixed(4),
        gst_recon_status: pv.isGstUncertain ? "UNCERTAIN" : "PENDING",
        irn_no: pv.irnNo,
        eway_bill_no: pv.ewayBillNo,
        status: pv.status,
        tally_guid: pv.guid,
        tally_remote_id: pv.remoteId,
        altered_by: pv.alteredBy,
        altered_on: pv.alteredOn,
        created_by: opts.createdBy || "tally-xml-importer",
      };
    });

    await db.transaction(async (tx) => {
      const insertedVouchers = await tx
        .insert(vouchers)
        .values(vPayloads)
        .returning({ id: vouchers.id });

      const allJournalRows: Array<typeof journalLines.$inferInsert> = [];
      const allBillRows: Array<typeof billAllocations.$inferInsert> = [];
      const allBankRows: Array<typeof bankAllocations.$inferInsert> = [];
      const allInvLineRows: Array<typeof voucherInventoryLines.$inferInsert> = [];
      const allMovRows: Array<typeof inventoryMovements.$inferInsert> = [];
      const lockedItemIds = new Set<string>();

      for (let vIdx = 0; vIdx < pendingBatch.length; vIdx++) {
        const pv = pendingBatch[vIdx];
        const vId = insertedVouchers[vIdx]?.id;
        if (!vId) continue;
        if (pv.guid) existingVoucherGuids.add(pv.guid);

        for (let idx = 0; idx < pv.lines.length; idx++) {
          const l = pv.lines[idx];
          const accId = ledgerIdByName.get(l.ledgerName.trim().toLowerCase()) ?? fallbackLedgerId;
          allJournalRows.push({
            voucher_id: vId,
            tenant_id: tId,
            entity_id: eId,
            account_id: accId,
            line_no: idx + 1,
            debit: l.debit.toFixed(2),
            credit: l.credit.toFixed(2),
            is_party_ledger: l.isPartyLedger,
            currency_code: l.currencyCode,
            exchange_rate: l.exchangeRate.toFixed(6),
            forex_amount: l.forexAmount.toFixed(4),
            description: l.ledgerName,
          });

          for (const b of l.billAllocations) {
            allBillRows.push({
              voucher_id: vId,
              tenant_id: tId,
              entity_id: eId,
              account_id: accId,
              party_name: l.ledgerName,
              bill_name: b.billName,
              bill_type: b.billType,
              bill_date: pv.postingDate,
              amount: b.amount.toFixed(2),
              dr_cr: l.debit > 0 ? "DR" : "CR",
            });
          }

          for (const bk of l.bankAllocations) {
            allBankRows.push({
              voucher_id: vId,
              tenant_id: tId,
              entity_id: eId,
              bank_account_id: accId,
              transaction_type: bk.txType,
              payment_favouring: bk.favouring,
              instrument_no: bk.instrumentNo,
              instrument_date: bk.instrumentDate,
              bankers_date: bk.bankersDate,
              brs_status: bk.bankersDate ? "Reconciled" : "Pending",
              amount: bk.amount.toFixed(2),
              dr_cr: l.debit > 0 ? "DR" : "CR",
            });
          }
        }

        for (let idx = 0; idx < pv.invLines.length; idx++) {
          const il = pv.invLines[idx];
          if (!il.itemName || !il.itemName.trim()) continue;
          const rawKey = (il.rawItemName || il.itemName).trim().toLowerCase();
          const cleanItemName = canonicalizeUnderscoreItemName(il.itemName) || il.itemName.trim();
          const unitK = `${cleanItemName.toLowerCase()}::${(il.unitCode || "NOS").trim().toUpperCase()}`;
          const iId =
            itemIdByName.get(rawKey) ??
            itemIdByName.get(unitK) ??
            itemIdByName.get(cleanItemName.toLowerCase()) ??
            null;
          const masterItem = stockItemsMap.get(rawKey) ?? stockItemsMap.get(cleanItemName.toLowerCase());
          const resolvedHsn = il.hsnCode || masterItem?.hsnCode || "";
          const resolvedGst = il.gstRate > 0 ? il.gstRate : (masterItem?.gstRate ?? 0);
          const resolvedAltUnit = il.altUnitCode || (il.altQty > 0 ? masterItem?.additionalUnit || "" : "");
          const allocLedgerName = il.accountingAllocations[0]?.ledgerName?.trim().toLowerCase() || "";
          const accountingLedgerId = allocLedgerName ? (ledgerIdByName.get(allocLedgerName) ?? null) : null;
          const resolvedRateUnit = il.rateUnitCode || il.unitCode;
          allInvLineRows.push({
            voucher_id: vId,
            tenant_id: tId,
            entity_id: eId,
            item_id: iId,
            accounting_ledger_id: accountingLedgerId,
            line_no: idx + 1,
            item_name: cleanItemName,
            godown_name: il.godownName,
            destination_godown_name: il.destinationGodownName,
            batch_name: il.batchName,
            entry_direction: il.entryDirection,
            hsn_code: resolvedHsn,
            gst_rate: resolvedGst.toFixed(2),
            qty: il.qty.toFixed(4),
            billed_qty: il.billedQty.toFixed(4),
            unit_code: il.unitCode,
            alt_qty: il.altQty.toFixed(4),
            alt_unit_code: resolvedAltUnit,
            rate: il.rate.toFixed(4),
            rate_unit_code: resolvedRateUnit,
            discount_pct: il.discountPct.toFixed(2),
            taxable_amount: il.amount.toFixed(2),
            assessable_value: il.assessableValue.toFixed(2),
            currency_code: il.currencyCode,
            exchange_rate: il.exchangeRate.toFixed(6),
            forex_amount: il.forexAmount.toFixed(4),
          });

          if (pv.status === "POSTED" && iId) {
            lockedItemIds.add(iId);
            const curQty = itemQtyTrack.get(iId) ?? 0;
            const nextQty =
              il.entryDirection === "PHYS"
                ? il.qty
                : il.entryDirection === "IN"
                  ? curQty + il.qty
                  : curQty - il.qty;
            itemQtyTrack.set(iId, nextQty);
            touchedItemQtys.set(iId, nextQty);

            allMovRows.push({
              tenant_id: tId,
              entity_id: eId,
              item_id: iId,
              voucher_id: vId,
              godown_name: il.godownName,
              destination_godown_name: il.destinationGodownName,
              batch_name: il.batchName,
              movement_type:
                il.entryDirection === "PHYS"
                  ? "PHYSICAL_ADJUST"
                  : il.entryDirection === "IN"
                    ? "INWARD"
                    : "OUTWARD",
              unit_code: il.unitCode,
              qty: il.qty.toFixed(4),
              alt_qty: il.altQty.toFixed(4),
              alt_unit_code: resolvedAltUnit,
              unit_cost: il.rate.toFixed(4),
              rate_unit_code: resolvedRateUnit,
              total_value: il.amount.toFixed(2),
              currency_code: il.currencyCode,
              exchange_rate: il.exchangeRate.toFixed(6),
              forex_amount: il.forexAmount.toFixed(4),
              assessable_value: il.assessableValue.toFixed(2),
              movement_date: pv.postingDate,
              reference_note: `${pv.voucherNumber} (${pv.partyName})`,
            });
          }
        }
      }

      for (let i = 0; i < allJournalRows.length; i += 400) {
        await tx.insert(journalLines).values(allJournalRows.slice(i, i + 400));
      }
      for (let i = 0; i < allBillRows.length; i += 400) {
        await tx.insert(billAllocations).values(allBillRows.slice(i, i + 400));
      }
      for (let i = 0; i < allBankRows.length; i += 400) {
        await tx.insert(bankAllocations).values(allBankRows.slice(i, i + 400));
      }
      for (let i = 0; i < allInvLineRows.length; i += 400) {
        await tx.insert(voucherInventoryLines).values(allInvLineRows.slice(i, i + 400));
      }
      for (let i = 0; i < allMovRows.length; i += 400) {
        await tx.insert(inventoryMovements).values(allMovRows.slice(i, i + 400));
      }
      if (lockedItemIds.size > 0) {
        const lockArr = Array.from(lockedItemIds);
        for (let i = 0; i < lockArr.length; i += 400) {
          await tx
            .update(inventoryItems)
            .set({ is_unit_locked: true })
            .where(inArray(inventoryItems.id, lockArr.slice(i, i + 400)));
        }
      }
    });
    voucherBatch.length = 0;
  }

  // Streaming parser state machine over top-level entity tags inside TALLYMESSAGE
  const trackedTags = new Set([
    "GROUP",
    "LEDGER",
    "UNIT",
    "GODOWN",
    "STOCKGROUP",
    "STOCKCATEGORY",
    "VOUCHERTYPE",
    "STOCKITEM",
    "VOUCHER",
  ]);

  function processEntityBlock(tag: string, headLine: string, block: string) {
    const attrName = extractAttr(headLine, "NAME");

    if (tag === "GROUP") {
      const name = extractTag(block, "NAME") || attrName;
      if (!name) return;
      const parent = extractTag(block, "PARENT");
      const isRev = extractTag(block, "ISREVENUE").toLowerCase() === "yes";
      const isPos = extractTag(block, "ISDEEMEDPOSITIVE").toLowerCase() === "yes";
      const affGp = extractTag(block, "AFFECTSGROSSPROFIT").toLowerCase() === "yes";
      accountGroupsMap.set(name, {
        name,
        parent,
        nature: resolveGroupNature(name, parent, isRev, isPos),
        affectsGrossProfit: affGp,
        isRevenue: isRev,
        isDeemedPositive: isPos,
        guid: extractTag(block, "GUID"),
      });
      return;
    }

    if (tag === "UNIT") {
      const symbol = (extractTag(block, "NAME") || attrName).trim().toUpperCase();
      if (!symbol) return;
      unitsMap.set(symbol, {
        symbol,
        formalName: extractTag(block, "ORIGINALNAME") || extractTag(block, "FORMALNAME") || symbol,
        uqcCode: extractTag(block, "REPORTINGUQCNAME") || `${symbol}-${symbol}`,
        decimalPlaces: Number(extractTag(block, "DECIMALPLACES") || "2") || 2,
        isSimpleUnit: extractTag(block, "ISSIMPLEUNIT").toLowerCase() !== "no",
        baseUnitSymbol: extractTag(block, "BASEUNITS").toUpperCase(),
        conversionFactor: Number(extractTag(block, "CONVERSION") || "1") || 1,
        guid: extractTag(block, "GUID"),
      });
      return;
    }

    if (tag === "GODOWN") {
      const name = extractTag(block, "NAME") || attrName;
      if (name) godownsMap.set(name, { name, parent: extractTag(block, "PARENT"), guid: extractTag(block, "GUID") });
      return;
    }

    if (tag === "STOCKGROUP") {
      const name = extractTag(block, "NAME") || attrName;
      if (name) stockGroupsSet.set(name, extractTag(block, "PARENT"));
      return;
    }

    if (tag === "STOCKCATEGORY") {
      const name = extractTag(block, "NAME") || attrName;
      if (name) stockCategoriesSet.set(name, extractTag(block, "PARENT"));
      return;
    }

    if (tag === "VOUCHERTYPE") {
      const name = extractTag(block, "NAME") || attrName;
      if (name) {
        voucherTypeParentMap.set(name, {
          parent: extractTag(block, "PARENT"),
          numbering: extractTag(block, "NUMBERINGMETHOD"),
        });
      }
      return;
    }

    if (tag === "LEDGER") {
      const name = extractTag(block, "NAME") || attrName;
      if (!name) return;
      const gstRegBlocks = extractAllBlocks(block, "LEDGSTREGDETAILS.LIST");
      const lastGstReg = gstRegBlocks[gstRegBlocks.length - 1] || "";
      const resolvedLedgerGstin =
        extractTag(lastGstReg, "GSTIN") ||
        extractTag(block, "PARTYGSTIN") ||
        extractTag(block, "LEDGERGSTIN") ||
        extractTag(block, "GSTIN");
      ledgersMap.set(name, {
        name,
        parentGroup: extractTag(block, "PARENT"),
        gstin: resolvedLedgerGstin.trim().toUpperCase(),
        pan: extractTag(block, "INCOMETAXNUMBER"),
        state: extractTag(block, "LEDSTATENAME") || extractTag(block, "PRIORSTATENAME"),
        pincode: extractTag(block, "PINCODE"),
        phone: extractTag(block, "LEDGERPHONE"),
        email: extractTag(block, "EMAIL"),
        gstRegType: extractTag(lastGstReg, "GSTREGISTRATIONTYPE") || extractTag(block, "GSTREGISTRATIONTYPE") || "Regular",
        country: extractTag(block, "COUNTRYOFRESIDENCE") || "India",
        openingBalance: parseTallyAmountExpr(extractTag(block, "OPENINGBALANCE")).inrAmount,
        isBillwiseOn: extractTag(block, "ISBILLWISEON").toLowerCase() === "yes",
        guid: extractTag(block, "GUID"),
      });
      return;
    }

    if (tag === "STOCKITEM") {
      const rawName = extractTag(block, "NAME") || attrName;
      if (!rawName) return;
      const cleanName = canonicalizeUnderscoreItemName(rawName) || rawName.trim();
      const mapKey = rawName.trim().toLowerCase();
      const baseUnit = (extractTag(block, "BASEUNITS") || "NOS").trim().toUpperCase();
      const addUnit = (extractTag(block, "ADDITIONALUNITS") || "").trim().toUpperCase();
      const openQtyExpr = parseTallyQtyExpr(extractTag(block, "OPENINGBALANCE"));
      const openVal = Math.abs(parseTallyAmountExpr(extractTag(block, "OPENINGVALUE")).inrAmount);
      const qty = openQtyExpr.qty;
      const gstDetailsBlock = extractAllBlocks(block, "GSTDETAILS.LIST").pop() || "";
      const hsnDetailsBlock = extractAllBlocks(block, "HSNDETAILS.LIST").pop() || "";
      const igstRateBlock = extractAllBlocks(gstDetailsBlock, "RATEDETAILS.LIST").find((rb) =>
        /igst|integrated/i.test(extractTag(rb, "GSTRATEDUTYHEAD"))
      );
      const parsedGstRate = igstRateBlock ? Number(extractTag(igstRateBlock, "GSTRATE") || "18") : 18;
      const initialExtras = Array.from(new Set([addUnit].filter((u) => Boolean(u && u !== baseUnit))));
      stockItemsMap.set(mapKey, {
        name: cleanName,
        rawName: rawName.trim(),
        parentGroup: extractTag(block, "PARENT"),
        category: extractTag(block, "CATEGORY"),
        unit: baseUnit,
        additionalUnit: addUnit,
        extraUnits: initialExtras,
        conversionNumerator: Number(extractTag(block, "CONVERSION") || "1") || 1,
        conversionDenominator: Number(extractTag(block, "DENOMINATOR") || "1") || 1,
        hsnCode: extractTag(hsnDetailsBlock, "HSNCODE") || "8471",
        gstRate: Number.isFinite(parsedGstRate) ? parsedGstRate : 18,
        openingQty: qty,
        openingRate: qty > 0 ? Number((openVal / qty).toFixed(4)) : 0,
        isUnitLocked: qty > 0,
        guid: extractTag(block, "GUID"),
      });
      return;
    }

    if (tag === "VOUCHER") {
      const vTop = stripNestedLists(block);
      const isDeleted = extractTag(vTop, "ISDELETED").toLowerCase() === "yes";
      if (isDeleted) {
        vouchersDeletedSkipped++;
        return;
      }
      vouchersTotalCount++;
      const isCancelled = extractTag(vTop, "ISCANCELLED").toLowerCase() === "yes";
      const isOptional = extractTag(vTop, "ISOPTIONAL").toLowerCase() === "yes";
      const status: ParsedVoucher["status"] = isCancelled
        ? "CANCELLED"
        : isOptional
          ? "OPTIONAL"
          : "POSTED";
      if (status === "CANCELLED") vouchersCancelledCount++;
      else if (status === "OPTIONAL") vouchersOptionalCount++;
      else vouchersPostedCount++;

      const vTypeRaw = extractTag(vTop, "VOUCHERTYPENAME") || "Journal";
      const parentInfo = voucherTypeParentMap.get(vTypeRaw)?.parent || "";
      const vTypeMapped = mapTallyVoucherType(vTypeRaw, parentInfo);
      voucherTypeBreakdown[vTypeRaw] = (voucherTypeBreakdown[vTypeRaw] || 0) + 1;

      const pDate = tallyDateToIso(extractTag(vTop, "DATE"));
      if (pDate) {
        if (!minDate || pDate < minDate) minDate = pDate;
        if (!maxDate || pDate > maxDate) maxDate = pDate;
      }

      // Extract ledger entries AND accounting allocations inside inventory entries
      const ledgerBlocks = [
        ...extractAllBlocks(block, "ALLLEDGERENTRIES.LIST"),
        ...extractAllBlocks(block, "LEDGERENTRIES.LIST"),
      ];
      const parsedLines = ledgerBlocks.map((b) => mapLedgerLine(b));

      const defaultDir: "IN" | "OUT" | "PHYS" =
        vTypeMapped === "PHYSICAL_STOCK"
          ? "PHYS"
          : vTypeMapped === "PURCHASE" || vTypeMapped === "CREDIT_NOTE"
            ? "IN"
            : "OUT";

      const invBlocks = [
        ...extractAllBlocks(block, "ALLINVENTORYENTRIES.LIST"),
        ...extractAllBlocks(block, "INVENTORYENTRIESIN.LIST"),
        ...extractAllBlocks(block, "INVENTORYENTRIESOUT.LIST"),
      ];
      // Extract accounting allocations from EVERY inventory block first (even blank-item placeholders),
      // while persisting only real Stock Items (non-empty STOCKITEMNAME) into voucher_inventory_lines.
      const rawInvLines = invBlocks.map((ib) => mapInvLine(ib, defaultDir));
      for (const il of rawInvLines) {
        for (const aa of il.accountingAllocations) {
          const isDr = aa.amount < 0;
          parsedLines.push({
            ledgerName: aa.ledgerName,
            debit: isDr ? Math.abs(aa.amount) : 0,
            credit: isDr ? 0 : Math.abs(aa.amount),
            isPartyLedger: false,
            currencyCode: il.currencyCode,
            exchangeRate: il.exchangeRate,
            forexAmount: il.forexAmount,
            billAllocations: [],
            bankAllocations: [],
          });
        }
      }

      const parsedInvLines = rawInvLines.filter((il) => Boolean(il.itemName && il.itemName.trim()));
      for (const il of parsedInvLines) {
        if (status === "POSTED" && il.itemName) {
          const rawKey = (il.rawItemName || il.itemName).trim().toLowerCase();
          const masterItem = stockItemsMap.get(rawKey) ?? stockItemsMap.get((canonicalizeUnderscoreItemName(il.itemName) || il.itemName).trim().toLowerCase());
          if (masterItem) {
            masterItem.isUnitLocked = true;
            const allowedExtras = Array.from(
              new Set([masterItem.additionalUnit, ...(masterItem.extraUnits || [])].filter(Boolean))
            );
            const compat = areUnitsCompatible(il.unitCode, masterItem.unit, allowedExtras);
            if (il.qty > 0 && il.unitCode && !compat.compatible) {
              unitViolationsCount++;
            }
          }
        }
      }

      const drSum = Number(parsedLines.reduce((s, l) => s + l.debit, 0).toFixed(2));
      const crSum = Number(parsedLines.reduce((s, l) => s + l.credit, 0).toFixed(2));
      const isInvOnly = vTypeMapped === "STOCK_JOURNAL" || vTypeMapped === "PHYSICAL_STOCK";
      if (status === "POSTED" && !isInvOnly) {
        totalPostedDebit = Number((totalPostedDebit + drSum).toFixed(2));
        totalPostedCredit = Number((totalPostedCredit + crSum).toFixed(2));
        if (Math.abs(drSum - crSum) > 0.05) {
          imbalancedVouchersCount++;
          if (imbalancedExamples.length < 10) {
            imbalancedExamples.push({
              voucherNumber: extractTag(block, "VOUCHERNUMBER") || "UNNUMBERED",
              date: pDate,
              debit: drSum,
              credit: crSum,
            });
          }
        }
      }

      const boeNo = extractTag(vTop, "BILLOFENTRYNO");
      const portCode = extractTag(vTop, "PORTCODE");
      const fxLine = parsedLines.find((l) => l.currencyCode !== "INR") || parsedInvLines.find((i) => i.currencyCode !== "INR");
      if (fxLine) forexVouchersCount++;
      if (boeNo) importBoeVouchersCount++;

      const vchPartyName = (extractTag(vTop, "PARTYLEDGERNAME") || extractTag(vTop, "PARTYNAME")).trim();
      const vchPartyGstin = extractTag(vTop, "PARTYGSTIN").trim().toUpperCase();
      if (vchPartyName && vchPartyGstin && vchPartyGstin.length >= 15) {
        const keyP = vchPartyName.toLowerCase();
        if (!voucherPartyGstinMap.has(keyP)) voucherPartyGstinMap.set(keyP, vchPartyGstin);
      }

      if (!opts.dryRun) {
        const parsedEntryMode =
          extractTag(vTop, "VCHENTRYMODE") || (parsedInvLines.length > 0 ? "Item Invoice" : "Accounting Invoice");
        voucherBatch.push({
          voucherNumber: extractTag(vTop, "VOUCHERNUMBER") || `TALLY-${vouchersTotalCount}`,
          voucherTypeRaw: vTypeRaw,
          voucherTypeMapped: vTypeMapped,
          entryMode: parsedEntryMode,
          postingDate: pDate || "2026-04-01",
          effectiveDate: tallyDateToIso(extractTag(vTop, "EFFECTIVEDATE")) || pDate,
          supplierInvoiceNo: extractTag(vTop, "REFERENCE"),
          supplierInvoiceDate: tallyDateToIso(extractTag(vTop, "REFERENCEDATE")),
          partyName: extractTag(vTop, "PARTYLEDGERNAME") || extractTag(vTop, "PARTYNAME"),
          partyGstin: extractTag(vTop, "PARTYGSTIN"),
          placeOfSupply: extractTag(vTop, "PLACEOFSUPPLY"),
          gstRegType: extractTag(vTop, "GSTREGISTRATIONTYPE") || "Regular",
          narration: extractTag(vTop, "NARRATION"),
          status,
          isImport: Boolean(boeNo),
          billOfEntryNo: boeNo,
          billOfEntryDate: tallyDateToIso(extractTag(vTop, "BILLOFENTRYDATE")),
          portCode,
          assessableValue: Math.abs(
            parseTallyAmountExpr(
              extractTag(vTop, "GSTOVRDNASSESSABLEVALUE") || extractTag(block, "GSTOVRDNASSESSABLEVALUE")
            ).inrAmount
          ),
          currencyCode: fxLine?.currencyCode || "INR",
          exchangeRate: fxLine?.exchangeRate || 1,
          forexAmount: fxLine?.forexAmount || 0,
          irnNo: extractTag(vTop, "IRN"),
          ewayBillNo: extractTag(vTop, "EWAYBILLNO"),
          isGstUncertain: extractTag(vTop, "VCHGSTSTATUSISUNCERTAIN").toLowerCase() === "yes",
          guid: extractTag(vTop, "GUID"),
          remoteId: extractTag(vTop, "REMOTEID"),
          alteredBy: extractTag(vTop, "ALTEREDBY"),
          alteredOn: extractTag(vTop, "ALTEREDON"),
          lines: parsedLines,
          invLines: parsedInvLines,
        });
      }
    }
  }

  const masterTags = new Set([
    "GROUP",
    "LEDGER",
    "UNIT",
    "GODOWN",
    "STOCKGROUP",
    "STOCKCATEGORY",
    "VOUCHERTYPE",
    "STOCKITEM",
  ]);

  async function streamXmlTags(allowedTags: Set<string>, flushVouchersOnChunk: boolean) {
    let activeTag: string | null = null;
    let activeHead = "";
    let linesBuf: string[] = [];
    const reader = createLineReader();

    for await (const rawLine of reader) {
      const trimmed = rawLine.trim();
      if (!companyName && trimmed.startsWith("<SVCURRENTCOMPANY>")) {
        companyName = extractTag(trimmed, "SVCURRENTCOMPANY");
      }

      if (!activeTag) {
        for (const t of allowedTags) {
          if (trimmed.startsWith(`<${t} `) || trimmed === `<${t}>`) {
            activeTag = t;
            activeHead = trimmed;
            linesBuf = [rawLine];
            if (trimmed.includes(`</${t}>`)) {
              processEntityBlock(activeTag, activeHead, linesBuf.join("\n"));
              activeTag = null;
              linesBuf = [];
            }
            break;
          }
        }
      } else {
        linesBuf.push(rawLine);
        if (trimmed.includes(`</${activeTag}>`)) {
          processEntityBlock(activeTag, activeHead, linesBuf.join("\n"));
          activeTag = null;
          linesBuf = [];
          if (flushVouchersOnChunk && voucherBatch.length >= 250) {
            await flushVoucherBatch();
          }
        }
      }
    }
  }

  if (opts.dryRun) {
    await streamXmlTags(trackedTags, false);
  } else {
    // Pass 1: Collect & flush ALL masters cleanly before any voucher maps ledger/item IDs
    await streamXmlTags(masterTags, false);
    await flushMastersIfNeeded();
    // Pass 2: Stream all vouchers & link to complete masters
    await streamXmlTags(new Set(["VOUCHER"]), true);
    await flushVoucherBatch();
    if (touchedItemQtys.size > 0) {
      const updates = Array.from(touchedItemQtys.entries());
      for (let i = 0; i < updates.length; i += 250) {
        const chunk = updates.slice(i, i + 250);
        const valueTuples = chunk.map(
          ([itemId, q]) => sql`(${itemId}::uuid, ${q.toFixed(4)}::numeric)`
        );
        await db.execute(
          sql`UPDATE inventory_items AS i SET qty_on_hand = v.qty FROM (VALUES ${sql.join(valueTuples, sql`, `)}) AS v(id, qty) WHERE i.id = v.id`
        );
      }
    }
    if (voucherPartyGstinMap.size > 0 && opts.tenantId) {
      for (const [pLower, pGstin] of voucherPartyGstinMap.entries()) {
        await db.execute(
          sql`UPDATE party_profiles SET gstin = ${pGstin}, gst_registration_type = 'Regular' WHERE tenant_id = ${opts.tenantId}::uuid AND lower(trim(name)) = ${pLower} AND coalesce(gstin, '') = ''`
        );
      }
    }
  }

  return {
    filePath,
    dryRun: opts.dryRun,
    companyName: companyName || "Unknown Tally Company",
    accountGroupsCount: accountGroupsMap.size,
    unitMastersCount: unitsMap.size,
    godownsCount: godownsMap.size,
    stockGroupsCount: stockGroupsSet.size,
    stockCategoriesCount: stockCategoriesSet.size,
    voucherTypesCount: voucherTypeParentMap.size,
    ledgersCount: ledgersMap.size,
    stockItemsCount: stockItemsMap.size,
    lockedStockItemsCount: Array.from(stockItemsMap.values()).filter((i) => i.isUnitLocked).length,
    vouchersTotalCount,
    vouchersPostedCount,
    vouchersCancelledCount,
    vouchersOptionalCount,
    vouchersDeletedSkipped,
    voucherTypeBreakdown,
    imbalancedVouchersCount,
    imbalancedExamples,
    unitViolationsCount,
    totalPostedDebit,
    totalPostedCredit,
    forexVouchersCount,
    importBoeVouchersCount,
    dateRange: { minDate, maxDate },
  };
}
