import fs from "node:fs";
import readline from "node:readline";
import { and, eq, inArray, sql } from "drizzle-orm";
import {
  accountGroups,
  bankAllocations,
  billAllocations,
  chartOfAccounts,
  db,
  entities,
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
import { parseEntityFeatures } from "@/lib/features";
import { extractPanFromGstin, resolvePanFromInputs } from "@/lib/gstin-utils";
import {
  areUnitsCompatible,
  canonicalizeUnderscoreItemName,
  convertQtyToBaseUnit,
  normalizeUnitSymbol,
  stripSpecialCharsClean,
} from "@/lib/unit-conversion";
import {
  canonicalStockMergeKey,
  normalizeStockItemCanonicalName,
} from "@/lib/item-spelling-normalizer";
import {
  detectSemanticItemMergeClusters,
  evaluateUnitBridge,
  type BlockedMergePair,
  type MergeCandidateItem,
  type SemanticMergeAnalysisResult,
  type SemanticMergeCluster,
} from "@/lib/item-merge-ml";
import { planXmlLedgerConsolidation } from "@/lib/same-gstin-matcher";

function safeFixed4(val: number): string {
  const n = Number.isFinite(val) ? Math.max(-9e16, Math.min(9e16, val)) : 0;
  return n.toFixed(4);
}

async function withTransientDbRetry<T>(label: string, fn: () => Promise<T>, maxAttempts = 5): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      const msg = String((err as Error)?.message || err || "");
      const code = String((err as { code?: string; cause?: { code?: string } })?.code || (err as { cause?: { code?: string } })?.cause?.code || "");
      const isTransient = /ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|EPIPE|57P01|Connection terminated/i.test(`${code} ${msg}`);
      if (!isTransient || attempt >= maxAttempts) throw err;
      const delayMs = attempt * 2000;
      console.warn(`[TallyXML ${label}] Transient DB error (${code || msg.slice(0, 80)}), retrying ${attempt}/${maxAttempts - 1} in ${delayMs}ms...`);
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

export interface TallyParsedSummary {
  filePath: string;
  dryRun: boolean;
  companyName: string;
  companyGstin: string;
  companyPan: string;
  companyStateCode: string;
  synthesizedMasters: boolean;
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
  semanticMergeEnabled?: boolean;
  semanticMergedItemsCount?: number;
  semanticMergeClusters?: SemanticMergeCluster[];
  blockedUnitMismatchPairs?: BlockedMergePair[];
  semanticMergeStats?: {
    totalItemsScanned: number;
    clustersFound: number;
    autoEligibleClusters: number;
    duplicateItemsMergeable: number;
    blockedConflictCount: number;
  };
  masterPreflightReport?: {
    mastersDeclared: boolean;
    readyForTransactions: boolean;
    ledgersMergedSameGstin: number;
    multiGstinPanTagged: number;
    protectedLedgerCollisions: number;
    nonGstHintsCount: number;
    ledgerRenamePreview: Array<{ from: string; to: string }>;
  };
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
  mergedAliases?: string[];
  mergedIntoDbId?: string;
}

interface ParsedLedger {
  name: string;
  rawName?: string;
  parentGroup: string;
  gstin: string;
  pan: string;
  address: string;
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
  accountingAllocations: Array<{
    ledgerName: string;
    amount: number;
    currencyCode: string;
    exchangeRate: number;
    forexAmount: number;
  }>;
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
  irnAckNo: string;
  irnAckDate: string;
  irnSignedQr: string;
  originalInvoiceNo: string;
  originalInvoiceDate: string;
  cnDnReason: string;
  shippingBillNo: string;
  shippingBillDate: string;
  ecomGstin: string;
  ewayBillNo: string;
  ewayDate: string;
  ewayValidUntil: string;
  ewayPartBUpdated: boolean;
  vehicleNo: string;
  transporterName: string;
  transporterId: string;
  fromPincode: string;
  toPincode: string;
  distanceKm: number | null;
  billOfLadingNo: string;
  billOfLadingDate: string;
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
    .replace(/&#(\d+);/g, (_, n) => {
      const cp = Number(n);
      if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return "";
      if ((cp < 0x20 && cp !== 9 && cp !== 10 && cp !== 13) || cp === 0x7f) return "";
      return String.fromCodePoint(cp);
    })
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => {
      const cp = parseInt(h, 16);
      if (!Number.isInteger(cp) || cp < 0 || cp > 0x10ffff) return "";
      if ((cp < 0x20 && cp !== 9 && cp !== 10 && cp !== 13) || cp === 0x7f) return "";
      return String.fromCodePoint(cp);
    })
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

export function tallyDateToIso(raw: string): string {
  const clean = (raw || "").trim();
  if (/^\d{8}$/.test(clean)) {
    const y = Number(clean.slice(0, 4));
    const m = Number(clean.slice(4, 6));
    const d = Number(clean.slice(6, 8));
    if (y < 1900 || y > 2200 || m < 1 || m > 12 || d < 1 || d > 31) return "";
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return "";
    return `${clean.slice(0, 4)}-${clean.slice(4, 6)}-${clean.slice(6, 8)}`;
  }
  return clean;
}

export function resolveStockItemGstRate(gstDetailsBlock: string): number {
  const rateBlocks = extractAllBlocks(gstDetailsBlock, "RATEDETAILS.LIST");
  if (rateBlocks.length === 0) return 18;
  const igstRateBlock = rateBlocks.find((rb) =>
    /igst|integrated/i.test(extractTag(rb, "GSTRATEDUTYHEAD"))
  );
  if (igstRateBlock) {
    const raw = extractTag(igstRateBlock, "GSTRATE");
    const n = raw !== "" ? Number(raw) : 18;
    return Number.isFinite(n) && n >= 0 && n <= 100 ? n : 18;
  }
  const cgstRateBlock = rateBlocks.find((rb) =>
    /\bcgst\b/i.test(extractTag(rb, "GSTRATEDUTYHEAD"))
  );
  const sgstRateBlock = rateBlocks.find((rb) =>
    /\b(?:sgst|utgst)\b/i.test(extractTag(rb, "GSTRATEDUTYHEAD"))
  );
  if (cgstRateBlock || sgstRateBlock) {
    const c = Number(extractTag(cgstRateBlock || "", "GSTRATE") || "0");
    const s = Number(extractTag(sgstRateBlock || "", "GSTRATE") || "0");
    const sum = (Number.isFinite(c) && c >= 0 ? c : 0) + (Number.isFinite(s) && s >= 0 ? s : 0);
    return sum >= 0 && sum <= 100 ? sum : 18;
  }
  return 18;
}

export function buildMultiCurrencyAutoEnablePatch(
  rawFeatureFlags: string | null | undefined,
  isGstRegistered?: boolean
): { changed: boolean; nextJson: string } {
  const current = parseEntityFeatures(rawFeatureFlags, isGstRegistered);
  if (current.multiCurrencyEnabled) {
    return { changed: false, nextJson: rawFeatureFlags || JSON.stringify(current) };
  }
  let baseObj: Record<string, unknown> = {};
  if (rawFeatureFlags) {
    try {
      const parsed = JSON.parse(rawFeatureFlags);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        baseObj = parsed as Record<string, unknown>;
      }
    } catch {
      baseObj = { ...current };
    }
  } else {
    baseObj = { ...current };
  }
  return {
    changed: true,
    nextJson: JSON.stringify({ ...baseObj, multiCurrencyEnabled: true }),
  };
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
    const CURR_TOK = "US\\$|\\$|€|£|¥|USD|EURO|EUR|GBP|CNY|RMB|AED|DHS|JPY|HKD|SGD";
    const fxQtyAfter = new RegExp(`(-?\\d+(?:\\.\\d+)?)\\s*(${CURR_TOK})`, "i").exec(lhs || "");
    const fxQtyBefore = new RegExp(`(-?\\s*)(${CURR_TOK})\\s*(-?\\d+(?:\\.\\d+)?)`, "i").exec(lhs || "");
    const fxRateMatch = /@\s*[^0-9]*(\d+(?:\.\d+)?)/.exec(lhs || "");
    const rawSym = fxQtyAfter?.[2] || fxQtyBefore?.[2] || "USD";
    const sym = rawSym.toUpperCase();
    const currencyCode =
      sym === "$" || sym === "US$"
        ? "USD"
        : sym === "€" || sym === "EURO"
          ? "EUR"
          : sym === "£"
            ? "GBP"
            : sym === "¥"
              ? "JPY"
              : sym === "RMB"
                ? "CNY"
                : sym === "DHS"
                  ? "AED"
                  : sym;
    const rawFxNum = fxQtyAfter
      ? Number(fxQtyAfter[1])
      : fxQtyBefore
        ? Number(fxQtyBefore[3]) * (fxQtyBefore[1].includes("-") || fxQtyBefore[3].startsWith("-") ? -1 : 1)
        : 0;
    let fxRate = fxRateMatch ? Number(fxRateMatch[1]) || 1 : 1;
    // Tally <RATE> expressions like "60.5000 $ = ? 5139.48/PCS" omit "@"; derive exact implied FX rate.
    if (fxRate === 1 && Math.abs(rawFxNum) > 0 && Math.abs(inrAmount) > 0) {
      fxRate = Number((Math.abs(inrAmount) / Math.abs(rawFxNum)).toFixed(6)) || 1;
    }
    const computedFx =
      rawFxNum !== 0
        ? Math.abs(rawFxNum) * (inrAmount < 0 ? -1 : 1)
        : fxRate > 1 && Math.abs(inrAmount) > 0
          ? Number((Math.abs(inrAmount) / fxRate).toFixed(4)) * (inrAmount < 0 ? -1 : 1)
          : 0;
    return {
      inrAmount: Number.isFinite(inrAmount) ? Number(inrAmount.toFixed(2)) : 0,
      currencyCode,
      exchangeRate: fxRate,
      forexAmount: Number.isFinite(computedFx) ? computedFx : 0,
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

function inferSynthesizedLedgerMeta(
  name: string,
  opts: {
    isPartyLedger?: boolean;
    hasBankAlloc?: boolean;
    voucherTypeMapped?: string;
    isDebit?: boolean;
  }
): { parentGroup: string; nature: "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE"; isBillwiseOn: boolean } {
  const lower = name.toLowerCase();
  const isBankExpenseHead =
    /\b(bank\s*charges?|bank\s*com+is+ion|com+is+ion\s*to\s*bank|bank\s*fees?|bank\s*service\s*charge|bank\s*interest|interest\s*on\s*(?:bank|od|cc|loan|bcd|gst|tds))\b/i.test(
      lower
    ) ||
    (!opts.isPartyLedger &&
      /\b(charges?|audit\s*fee|cfs|agency|yard|shipping\s*line)\b/i.test(lower));
  const isExplicitBankName =
    /\b(bank|hdfc|icici|sbi|axis|kotak|yes\s*bank|indusind|canara|pnb|idfc|baroda|\bbob\b|union\s*bank|rbl|federal|hsbc|citi|bandhan|au\s*small|od\s*a\/c|cc\s*a\/c|current\s*a\/c|savings?\s*a\/c|bank\s*a\/c|\(cc\)|\(od\))\b/i.test(
      lower
    );

  // Classify duties/taxes, bank-charge expenses, capital, trading, fixed assets, and direct expenses
  // BEFORE bank keywords/allocations — Tally Prime/ERP 9 emits <BANKALLOCATIONS.LIST> on NEFT/RTGS
  // counterparty, duty, and expense legs too, not only on bank ledgers!
  if (/\b(?:(?:i|c|s)\s*gst|ut\s*gst|u\s*tgst|cess|tds|tcs|gst\s*(?:payable|electronic\s*cash|cash\s*ledger|ledger|challan|pmt)|duties|tax\s*payable|credit\s*ledger|liability\s*ledger|bcd|sws|custom\s*duty|duty\s*payable|ice\s*gate)(?:\b|\d|%)/i.test(lower)) {
    const isOutput = /\boutput\b|\bout\s*(?:gst|(?:i|c|s)\s*gst|ut\s*gst|u\s*tgst)(?:\b|\d|%)|\bliability\b|\bpayable\b|\bgstr[-\s]?1\b|\br1\b/i.test(lower);
    const isInput = !isOutput && /\binput\b|\bcredit\b|\bitc\b|\bimpg\b|\bcl\b|\belectronic\s*cash\b|\bcash\s*ledger\b|\bpmt[-\s]?06\b/i.test(lower);
    return { parentGroup: "Duties & Taxes", nature: isInput ? "ASSET" : "LIABILITY", isBillwiseOn: false };
  }
  if (isBankExpenseHead) {
    return {
      parentGroup: /\b(shipping|freight|cha|customs|clearing|transport|cfs|do\s*charge|thc|yard|agency)\b/i.test(lower)
        ? "Direct Expenses"
        : "Indirect Expenses",
      nature: "EXPENSE",
      isBillwiseOn: false,
    };
  }
  if (isExplicitBankName) {
    return { parentGroup: "Bank Accounts", nature: "ASSET", isBillwiseOn: false };
  }
  if (/\bcash\b/i.test(lower) && !opts.isPartyLedger) {
    return { parentGroup: "Cash-in-Hand", nature: "ASSET", isBillwiseOn: false };
  }
  if (/\bcapital\b/i.test(lower) && !opts.isPartyLedger) {
    return { parentGroup: "Capital Account", nature: "EQUITY", isBillwiseOn: false };
  }
  if (/\b(sales|export sale|revenue)\b/i.test(lower) && !opts.isPartyLedger) {
    return { parentGroup: "Sales Accounts", nature: "REVENUE", isBillwiseOn: false };
  }
  if (/\b(purchase|import purchase)\b/i.test(lower) && !opts.isPartyLedger) {
    return { parentGroup: "Purchase Accounts", nature: "EXPENSE", isBillwiseOn: false };
  }
  if (/\b(car|vehicle|computer|printer|laptop|mobile|furniture|equipment|equpement|machine|machinery|plant)\b/i.test(lower) && !opts.isPartyLedger) {
    return { parentGroup: "Fixed Assets", nature: "ASSET", isBillwiseOn: false };
  }
  if (/\b(shipping|freight|cha|customs|clearing|bcd|sws|transport|cfs|do charge|thc)\b/i.test(lower) && !opts.isPartyLedger) {
    return { parentGroup: "Direct Expenses", nature: "EXPENSE", isBillwiseOn: false };
  }
  if (opts.isPartyLedger) {
    const isDebtor =
      opts.voucherTypeMapped === "SALES" ||
      opts.voucherTypeMapped === "RECEIPT" ||
      opts.voucherTypeMapped === "CREDIT_NOTE";
    return isDebtor
      ? { parentGroup: "Sundry Debtors", nature: "ASSET", isBillwiseOn: true }
      : { parentGroup: "Sundry Creditors", nature: "LIABILITY", isBillwiseOn: true };
  }
  // Only treat hasBankAlloc as a Bank Account fallback if it is not a party, tax, expense, or company entity name.
  if (opts.hasBankAlloc && !/\b(ltd|limited|pvt|private|llp|inc|corp|international|overseas|industries|enterprises|traders|trading|logistics|sons|company|fee|expenses?)\b/i.test(lower)) {
    return { parentGroup: "Bank Accounts", nature: "ASSET", isBillwiseOn: false };
  }
  return opts.isDebit !== false
    ? { parentGroup: "Indirect Expenses", nature: "EXPENSE", isBillwiseOn: false }
    : { parentGroup: "Indirect Incomes", nature: "REVENUE", isBillwiseOn: false };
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
  const itemName = stripSpecialCharsClean(rawItemName) || canonicalizeUnderscoreItemName(rawItemName) || rawItemName.trim();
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
      const aaAmt = parseTallyAmountExpr(extractTag(abTop, "AMOUNT"));
      return {
        ledgerName: extractTag(abTop, "LEDGERNAME"),
        amount: aaAmt.inrAmount,
        currencyCode: aaAmt.currencyCode,
        exchangeRate: aaAmt.exchangeRate,
        forexAmount: aaAmt.forexAmount,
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
    forexAmount: (() => {
      const fxAbs = Math.abs(amtExpr.forexAmount);
      const effCurr = amtExpr.currencyCode !== "INR" ? amtExpr.currencyCode : rateParsed.currencyCode;
      const effRate = amtExpr.exchangeRate !== 1 ? amtExpr.exchangeRate : rateParsed.forexRate;
      if (fxAbs > 0) return Number(fxAbs.toFixed(4));
      if (effCurr !== "INR" && effRate > 1 && Math.abs(amtExpr.inrAmount) > 0) {
        return Number((Math.abs(amtExpr.inrAmount) / effRate).toFixed(4));
      }
      return 0;
    })(),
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
    autoSynthesizeMissingMasters?: boolean;
    mergeSimilarItems?: boolean;
    minMergeConfidence?: number;
    approvedMergeMap?: Record<string, string>;
    onProgress?: (update: {
      phase: "PHASE_1_MASTERS" | "PHASE_2_TRANSACTIONS" | "FINALIZING";
      progressPct: number;
      mastersCount: number;
      vouchersProcessed: number;
      imbalancedCount: number;
    }) => void | Promise<void>;
  }
): Promise<TallyParsedSummary> {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Tally XML file not found at ${filePath}`);
  }

  const autoSynthesize = opts.autoSynthesizeMissingMasters !== false;
  const encoding = detectFileEncoding(filePath);
  const createLineReader = () =>
    readline.createInterface({
      input: fs.createReadStream(filePath, { encoding }),
      crlfDelay: Infinity,
    });

  let companyName = "";
  let companyGstin = "";
  let synthesizedMasters = false;
  const accountGroupsMap = new Map<string, ParsedAccountGroup>();
  const unitsMap = new Map<string, ParsedUnit>();
  const godownsMap = new Map<string, ParsedGodown>();
  const stockGroupsSet = new Map<string, string>();
  const stockCategoriesSet = new Map<string, string>();
  const voucherTypeParentMap = new Map<string, { parent: string; numbering: string }>();
  const ledgersMap = new Map<string, ParsedLedger>();
  const stockItemsMap = new Map<string, ParsedStockItem>();
  const stockAliasMap = new Map<string, string>(); // rawLower -> canonicalMapKey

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
  const itemBaseUnitById = new Map<string, string>();
  const preResolvedDbAliasIds = new Map<string, string>();
  let semanticAnalysis: SemanticMergeAnalysisResult | null = null;
  let semanticMergedItemsCount = 0;
  let semanticMergeComputed = false;

  async function runSemanticItemConsolidationIfNeeded() {
    if (semanticMergeComputed) return;
    semanticMergeComputed = true;

    const xmlCandidates: MergeCandidateItem[] = Array.from(stockItemsMap.entries()).map(([key, it]) => ({
      key,
      name: it.name,
      rawName: it.rawName || it.name,
      unit: it.unit || "NOS",
      additionalUnit: it.additionalUnit || "",
      extraUnits: it.extraUnits || [],
      hsnCode: it.hsnCode || "",
      gstRate: it.gstRate || 0,
      qty: it.openingQty || 0,
      avgCost: it.openingRate || 0,
      conversionNumerator: it.conversionNumerator,
      conversionDenominator: it.conversionDenominator,
      source: "XML",
    }));

    // When merging into an existing company on live import, include existing DB master items as preferred canonical targets!
    const dbItemRowMap = new Map<
      string,
      {
        id: string;
        name: string;
        unit: string;
        extra_units: string;
        hsn_code: string;
        gst_rate: string;
        qty_on_hand: string;
        avg_cost: string;
        conversion_numerator: string;
        conversion_denominator: string;
        description: string | null;
      }
    >();
    const dbCandidates: MergeCandidateItem[] = [];
    if (!opts.dryRun && opts.mergeSimilarItems && opts.tenantId && opts.entityId && !opts.replaceExisting) {
      const existingDb = await withTransientDbRetry("loadDbItemsForSemanticMerge", () =>
        db
          .select({
            id: inventoryItems.id,
            name: inventoryItems.name,
            unit: inventoryItems.unit,
            extra_units: inventoryItems.extra_units,
            hsn_code: inventoryItems.hsn_code,
            gst_rate: inventoryItems.gst_rate,
            qty_on_hand: inventoryItems.qty_on_hand,
            avg_cost: inventoryItems.avg_cost,
            conversion_numerator: inventoryItems.conversion_numerator,
            conversion_denominator: inventoryItems.conversion_denominator,
            description: inventoryItems.description,
          })
          .from(inventoryItems)
          .where(and(eq(inventoryItems.tenant_id, opts.tenantId!), eq(inventoryItems.entity_id, opts.entityId!)))
      );
      for (const row of existingDb) {
        let extras: string[] = [];
        try {
          const parsed = JSON.parse(row.extra_units || "[]");
          if (Array.isArray(parsed)) extras = parsed.map((u) => String(u || ""));
        } catch {
          extras = [];
        }
        const dbKey = `DB::${row.id}`;
        dbItemRowMap.set(dbKey, row);
        dbCandidates.push({
          key: dbKey,
          name: row.name,
          rawName: row.name,
          unit: row.unit || "NOS",
          extraUnits: extras,
          hsnCode: row.hsn_code || "",
          gstRate: Number(row.gst_rate || 0),
          qty: Number(row.qty_on_hand || 0),
          avgCost: Number(row.avg_cost || 0),
          conversionNumerator: Number(row.conversion_numerator || 1),
          conversionDenominator: Number(row.conversion_denominator || 1),
          source: "DB",
        });
      }
    }

    const combinedCandidates = [...dbCandidates, ...xmlCandidates];
    if (combinedCandidates.length < 2) return;

    semanticAnalysis = detectSemanticItemMergeClusters(combinedCandidates, {
      minConfidence: opts.minMergeConfidence ?? 82,
      maxClusters: 250,
      maxBlockedPairs: 60,
    });

    if (opts.dryRun || !opts.mergeSimilarItems) return;

    // Explicit opt-in merge map: if user supplied approvedMergeMap from Dry-Run review, honor it strictly;
    // otherwise auto-apply ONLY mathematically exact eligible merges (`conversionFactorToCanonical !== null`).
    const approvedMap =
      opts.approvedMergeMap && Object.keys(opts.approvedMergeMap).length > 0
        ? opts.approvedMergeMap
        : semanticAnalysis.mergeKeyMap;

    const itemByKey = new Map(combinedCandidates.map((c) => [c.key, c]));
    const dbAliasUpdates = new Map<string, { extraUnits: Set<string>; aliases: Set<string>; addQty: number; addVal: number }>();

    for (const [absorbedKey, targetKey] of Object.entries(approvedMap)) {
      if (!absorbedKey || !targetKey || absorbedKey === targetKey) continue;
      if (absorbedKey.startsWith("DB::")) continue; // Never absorb/delete existing DB rows during XML import
      const absorbed = stockItemsMap.get(absorbedKey);
      if (!absorbed) continue;

      const absCand = itemByKey.get(absorbedKey) ?? {
        key: absorbedKey,
        name: absorbed.name,
        rawName: absorbed.rawName || absorbed.name,
        unit: absorbed.unit || "NOS",
        additionalUnit: absorbed.additionalUnit,
        extraUnits: absorbed.extraUnits,
        qty: absorbed.openingQty,
        avgCost: absorbed.openingRate,
        conversionNumerator: absorbed.conversionNumerator,
        conversionDenominator: absorbed.conversionDenominator,
      };
      const tgtCand =
        itemByKey.get(targetKey) ??
        (stockItemsMap.has(targetKey)
          ? {
              key: targetKey,
              name: stockItemsMap.get(targetKey)!.name,
              unit: stockItemsMap.get(targetKey)!.unit,
              additionalUnit: stockItemsMap.get(targetKey)!.additionalUnit,
              extraUnits: stockItemsMap.get(targetKey)!.extraUnits,
              conversionNumerator: stockItemsMap.get(targetKey)!.conversionNumerator,
              conversionDenominator: stockItemsMap.get(targetKey)!.conversionDenominator,
            }
          : null);
      if (!tgtCand) continue;

      // Final hard safety check right before consolidating accounting stock!
      const bridge = evaluateUnitBridge(tgtCand, absCand);
      if (!bridge.compatible || bridge.conversionFactorToCanonical === null || bridge.conversionFactorToCanonical <= 0) {
        continue;
      }

      const convOpeningQty = absorbed.openingQty * bridge.conversionFactorToCanonical;
      const convOpeningVal = absorbed.openingQty * absorbed.openingRate;
      const aliasLabel = (absorbed.rawName || absorbed.name).trim();

      if (targetKey.startsWith("DB::")) {
        const dbRow = dbItemRowMap.get(targetKey);
        if (!dbRow) continue;
        preResolvedDbAliasIds.set(absorbedKey, dbRow.id);
        preResolvedDbAliasIds.set(aliasLabel.toLowerCase(), dbRow.id);
        stockAliasMap.set(aliasLabel.toLowerCase(), targetKey);
        // Update alias map entries that pointed at absorbedKey -> targetKey
        for (const [ak, av] of stockAliasMap.entries()) {
          if (av === absorbedKey) {
            stockAliasMap.set(ak, targetKey);
            preResolvedDbAliasIds.set(ak, dbRow.id);
          }
        }
        let upd = dbAliasUpdates.get(dbRow.id);
        if (!upd) {
          upd = { extraUnits: new Set<string>(), aliases: new Set<string>(), addQty: 0, addVal: 0 };
          dbAliasUpdates.set(dbRow.id, upd);
        }
        if (absorbed.unit && absorbed.unit !== dbRow.unit) upd.extraUnits.add(absorbed.unit);
        for (const eu of absorbed.extraUnits || []) {
          if (eu && eu !== dbRow.unit) upd.extraUnits.add(eu);
        }
        if (aliasLabel && aliasLabel.toUpperCase() !== dbRow.name.toUpperCase()) upd.aliases.add(aliasLabel);
        upd.addQty += convOpeningQty;
        upd.addVal += convOpeningVal;
        stockItemsMap.delete(absorbedKey);
        semanticMergedItemsCount++;
      } else {
        const target = stockItemsMap.get(targetKey);
        if (!target) continue;
        const totQty = target.openingQty + convOpeningQty;
        const totVal = target.openingQty * target.openingRate + convOpeningVal;
        target.openingQty = Number(totQty.toFixed(4));
        target.openingRate = totQty > 0 ? Number((totVal / totQty).toFixed(4)) : target.openingRate;
        const mergedExtras = new Set([
          ...target.extraUnits,
          ...(absorbed.extraUnits || []),
          ...(absorbed.unit && absorbed.unit !== target.unit ? [absorbed.unit] : []),
        ]);
        target.extraUnits = Array.from(mergedExtras).filter((u) => u && u !== target.unit);
        if (!target.hsnCode && absorbed.hsnCode) target.hsnCode = absorbed.hsnCode;
        if (!(target.gstRate > 0) && absorbed.gstRate > 0) target.gstRate = absorbed.gstRate;
        target.mergedAliases = Array.from(
          new Set([...(target.mergedAliases || []), ...(absorbed.mergedAliases || []), aliasLabel].filter((x) => x && x.toUpperCase() !== target.name.toUpperCase()))
        );
        stockAliasMap.set(aliasLabel.toLowerCase(), targetKey);
        for (const [ak, av] of stockAliasMap.entries()) {
          if (av === absorbedKey) stockAliasMap.set(ak, targetKey);
        }
        stockItemsMap.delete(absorbedKey);
        semanticMergedItemsCount++;
      }
    }

    // Persist non-destructive alias & extra_units enrichments onto matched existing DB rows
    for (const [dbId, upd] of dbAliasUpdates.entries()) {
      const dbRow = dbItemRowMap.get(`DB::${dbId}`);
      if (!dbRow) continue;
      let prevExtras: string[] = [];
      try {
        const parsed = JSON.parse(dbRow.extra_units || "[]");
        if (Array.isArray(parsed)) prevExtras = parsed.map((u) => String(u || ""));
      } catch {
        prevExtras = [];
      }
      const nextExtras = Array.from(new Set([...prevExtras, ...upd.extraUnits])).filter((u) => u && u !== dbRow.unit);
      const aliasNote = Array.from(upd.aliases).join(", ");
      const prevDesc = (dbRow.description || "").trim();
      const nextDesc = aliasNote
        ? prevDesc.includes(aliasNote)
          ? prevDesc
          : [prevDesc, `Merged XML aliases: ${aliasNote}`].filter(Boolean).join(" | ")
        : prevDesc;
      const prevQty = Number(dbRow.qty_on_hand || 0);
      const posPrevQty = Math.max(0, prevQty);
      const nextQty = prevQty + upd.addQty;
      const avgDenom = posPrevQty + upd.addQty;
      const nextVal = posPrevQty * Number(dbRow.avg_cost || 0) + upd.addVal;
      const nextAvg = upd.addQty > 0 && avgDenom > 0 ? nextVal / avgDenom : Number(dbRow.avg_cost || 0);
      await withTransientDbRetry("enrichMatchedDbItem", () =>
        db
          .update(inventoryItems)
          .set({
            extra_units: JSON.stringify(nextExtras),
            description: nextDesc,
            ...(upd.addQty > 0 ? { qty_on_hand: safeFixed4(nextQty), avg_cost: safeFixed4(nextAvg) } : {}),
          })
          .where(eq(inventoryItems.id, dbId))
      );
    }
  }

  async function flushMastersIfNeeded() {
    if (opts.dryRun || mastersFlushedToDb) return;
    if (!opts.tenantId || !opts.entityId) {
      throw new Error("tenantId and entityId are required when dryRun=false");
    }
    await ensureErpSchemaReady();
    await runSemanticItemConsolidationIfNeeded();

    const tId = opts.tenantId;
    const eId = opts.entityId;

    if (opts.replaceExisting) {
      await withTransientDbRetry("replaceExisting", () =>
        db.transaction(async (tx) => {
          await tx.execute(sql`DELETE FROM inventory_movements WHERE tenant_id = ${tId} AND entity_id = ${eId}`);
          await tx.execute(sql`DELETE FROM voucher_inventory_lines WHERE tenant_id = ${tId} AND entity_id = ${eId}`);
          await tx.execute(sql`DELETE FROM bill_allocations WHERE tenant_id = ${tId} AND entity_id = ${eId}`);
          await tx.execute(sql`DELETE FROM bank_allocations WHERE tenant_id = ${tId} AND entity_id = ${eId}`);
          await tx.execute(sql`DELETE FROM journal_lines WHERE tenant_id = ${tId} AND entity_id = ${eId}`);
          await tx.execute(sql`DELETE FROM vouchers WHERE tenant_id = ${tId} AND entity_id = ${eId}`);
          await tx.execute(sql`DELETE FROM inventory_items WHERE tenant_id = ${tId} AND entity_id = ${eId}`);
          await tx.execute(sql`DELETE FROM party_profiles WHERE tenant_id = ${tId} AND entity_id = ${eId}`);
          await tx.execute(sql`DELETE FROM chart_of_accounts WHERE tenant_id = ${tId} AND entity_id = ${eId}`);
          await tx.execute(sql`DELETE FROM godowns WHERE tenant_id = ${tId} AND entity_id = ${eId}`);
          await tx.execute(sql`DELETE FROM stock_categories WHERE tenant_id = ${tId} AND entity_id = ${eId}`);
          await tx.execute(sql`DELETE FROM stock_groups WHERE tenant_id = ${tId} AND entity_id = ${eId}`);
          await tx.execute(sql`DELETE FROM voucher_types WHERE tenant_id = ${tId} AND entity_id = ${eId}`);
          await tx.execute(sql`DELETE FROM unit_masters WHERE tenant_id = ${tId} AND entity_id = ${eId}`);
          await tx.execute(sql`DELETE FROM account_groups WHERE tenant_id = ${tId} AND entity_id = ${eId}`);
        })
      );
    }

    await withTransientDbRetry("flushMasters", async () => {
      ledgerIdByName.clear();
      itemIdByName.clear();
      existingVoucherGuids.clear();
      itemQtyTrack.clear();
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
          .where(and(eq(unitMasters.tenant_id, tId), eq(unitMasters.entity_id, eId)));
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

      // Ledgers -> Master-First P1 Consolidation (Same-GSTIN Merge + Same-PAN Multi-GSTIN State Tagging)
      const ledgerPlan = planXmlLedgerConsolidation(
        Array.from(ledgersMap.values()).map((l) => ({
          name: l.name,
          parentGroup: l.parentGroup,
          gstin: l.gstin,
          pan: l.pan,
          phone: l.phone,
          email: l.email,
        })),
        companyGstin ? new Set([companyGstin.toUpperCase()]) : undefined
      );
      const ledgerRenameLookup = new Map<string, string>();
      if (Object.keys(ledgerPlan.renameMap).length > 0) {
        for (const [origLower, targetName] of Object.entries(ledgerPlan.renameMap)) {
          ledgerRenameLookup.set(origLower.trim().toLowerCase(), targetName.trim().toLowerCase());
        }
        for (const l of ledgersMap.values()) {
          const origLower = l.name.trim().toLowerCase();
          const targetName = ledgerPlan.renameMap[origLower];
          if (targetName) {
            if (!l.rawName) l.rawName = l.name;
            l.name = targetName;
          }
        }
      }

      // Ledgers -> chartOfAccounts & partyProfiles
      const existingAccs = await tx
        .select()
        .from(chartOfAccounts)
        .where(and(eq(chartOfAccounts.tenant_id, tId), eq(chartOfAccounts.entity_id, eId)));
      for (const a of existingAccs) {
        ledgerIdByName.set(a.name.trim().toLowerCase(), a.id);
        if (a.tally_original_name) {
          ledgerIdByName.set(a.tally_original_name.trim().toLowerCase(), a.id);
        }
      }

      let glIdx = existingAccs.length + 1;
      const existingPartyRows = await tx
        .select({ name: partyProfiles.name })
        .from(partyProfiles)
        .where(and(eq(partyProfiles.tenant_id, tId), eq(partyProfiles.entity_id, eId)));
      const existingPartySet = new Set(existingPartyRows.map((p) => p.name.trim().toLowerCase()));
      const pendingAccByKey = new Map<string, { payload: typeof chartOfAccounts.$inferInsert; signedOpening: number }>();
      const pendingPartyByKey = new Map<string, typeof partyProfiles.$inferInsert>();
      const newAccountsToInsert: Array<typeof chartOfAccounts.$inferInsert> = [];
      const newPartiesToInsert: Array<typeof partyProfiles.$inferInsert> = [];
      for (const l of ledgersMap.values()) {
        const key = l.name.trim().toLowerCase();
        if (!key || ledgerIdByName.has(key)) continue;
        const existingPending = pendingAccByKey.get(key);
        if (existingPending) {
          // Preserve exact Trial Balance opening balance when Same-GSTIN variants merge into one master
          existingPending.signedOpening += l.openingBalance;
          existingPending.payload.opening_balance = Math.abs(existingPending.signedOpening).toFixed(2);
          existingPending.payload.opening_balance_type = existingPending.signedOpening < 0 ? "DR" : "CR";
          const ep = pendingPartyByKey.get(key);
          if (ep) {
            if (!ep.gstin && l.gstin) ep.gstin = l.gstin;
            if (!ep.pan && l.pan) ep.pan = l.pan;
            if (!ep.phone && l.phone) ep.phone = l.phone;
            if (!ep.email && l.email) ep.email = l.email;
            if (!ep.address && l.address) ep.address = l.address;
            if (!ep.state && l.state) ep.state = l.state;
            if (!ep.pincode && l.pincode) ep.pincode = l.pincode;
          }
          continue;
        }
        const ag = accountGroupsMap.get(l.parentGroup);
        const nature = ag?.nature ?? resolveGroupNature(l.parentGroup, l.parentGroup, false, true);
        const rawLedgerName = (l.rawName || l.name).trim();
        const accPayload: typeof chartOfAccounts.$inferInsert = {
          tenant_id: tId,
          entity_id: eId,
          gl_code: inferGlCodePrefix(nature, glIdx++),
          name: l.name,
          tally_original_name: rawLedgerName,
          account_group: nature,
          sub_group: l.parentGroup,
          opening_balance: Math.abs(l.openingBalance).toFixed(2),
          opening_balance_type: l.openingBalance < 0 ? "DR" : "CR",
          parent_group_name: l.parentGroup,
          is_billwise_on: l.isBillwiseOn,
          is_bank_account: /bank accounts|bank od|bank occ/i.test(l.parentGroup),
          tally_guid: l.guid,
        };
        pendingAccByKey.set(key, { payload: accPayload, signedOpening: l.openingBalance });
        newAccountsToInsert.push(accPayload);

        const pLower = l.parentGroup.toLowerCase();
        if ((/debtor|creditor|customer|vendor|loan/.test(pLower) || l.gstin) && !existingPartySet.has(key)) {
          existingPartySet.add(key);
          const partyPayload: typeof partyProfiles.$inferInsert = {
            tenant_id: tId,
            entity_id: eId,
            party_type: pLower.includes("debtor") ? "CUSTOMER" : pLower.includes("creditor") ? "VENDOR" : "BOTH",
            group_ledger_name: l.parentGroup,
            name: l.name,
            tally_original_name: rawLedgerName,
            pan: l.pan,
            gstin: l.gstin,
            gst_registration_type: l.gstRegType || "Regular",
            country_of_residence: l.country || "India",
            email: l.email,
            phone: l.phone,
            address: l.address,
            state: l.state,
            pincode: l.pincode,
            tally_guid: l.guid,
          };
          pendingPartyByKey.set(key, partyPayload);
          newPartiesToInsert.push(partyPayload);
        }
      }

      for (let i = 0; i < newAccountsToInsert.length; i += 250) {
        const slice = newAccountsToInsert.slice(i, i + 250);
        const inserted = await tx
          .insert(chartOfAccounts)
          .values(slice)
          .returning({ id: chartOfAccounts.id, name: chartOfAccounts.name, tally_original_name: chartOfAccounts.tally_original_name });
        for (const row of inserted) {
          ledgerIdByName.set(row.name.trim().toLowerCase(), row.id);
          if (row.tally_original_name) ledgerIdByName.set(row.tally_original_name.trim().toLowerCase(), row.id);
        }
      }

      // Bind every consolidated / state-tagged ledger alias directly to its canonical ID so Phase 2 never recreates duplicates
      for (const [origLower, targetLower] of ledgerRenameLookup.entries()) {
        const canonicalId = ledgerIdByName.get(targetLower);
        if (canonicalId && !ledgerIdByName.has(origLower)) {
          ledgerIdByName.set(origLower, canonicalId);
        }
      }

      for (let i = 0; i < newPartiesToInsert.length; i += 250) {
        await tx.insert(partyProfiles).values(newPartiesToInsert.slice(i, i + 250));
      }

      // Stock Items
      const unitRows = await tx
        .select({ id: unitMasters.id, symbol: unitMasters.symbol })
        .from(unitMasters)
        .where(and(eq(unitMasters.tenant_id, tId), eq(unitMasters.entity_id, eId)));
      const unitIdMap = new Map(unitRows.map((u) => [u.symbol.trim().toUpperCase(), u.id]));

      const existingItems = await tx
        .select({
          id: inventoryItems.id,
          name: inventoryItems.name,
          tally_original_name: inventoryItems.tally_original_name,
          unit: inventoryItems.unit,
          tally_guid: inventoryItems.tally_guid,
          qty_on_hand: inventoryItems.qty_on_hand,
        })
        .from(inventoryItems)
        .where(and(eq(inventoryItems.tenant_id, tId), eq(inventoryItems.entity_id, eId)));
      for (const it of existingItems) {
        const unitK = `${it.name.trim().toLowerCase()}::${(it.unit || "NOS").trim().toUpperCase()}`;
        const canonK = `${canonicalStockMergeKey(it.name)}::${(it.unit || "NOS").trim().toUpperCase()}`;
        if (it.tally_guid) itemIdByName.set(`guid::${it.tally_guid}`, it.id);
        itemIdByName.set(unitK, it.id);
        if (!itemIdByName.has(canonK)) itemIdByName.set(canonK, it.id);
        if (!itemIdByName.has(it.name.trim().toLowerCase())) {
          itemIdByName.set(it.name.trim().toLowerCase(), it.id);
        }
        const canonOnly = canonicalStockMergeKey(it.name);
        if (canonOnly && !itemIdByName.has(`canon::${canonOnly}`)) {
          itemIdByName.set(`canon::${canonOnly}`, it.id);
        }
        if (it.tally_original_name) {
          const origLow = it.tally_original_name.trim().toLowerCase();
          if (!itemIdByName.has(origLow)) itemIdByName.set(origLow, it.id);
        }
        itemQtyTrack.set(it.id, Number(it.qty_on_hand || 0));
        itemBaseUnitById.set(it.id, (it.unit || "NOS").trim().toUpperCase());
      }

      const exVouchers = await tx
        .select({ tally_guid: vouchers.tally_guid })
        .from(vouchers)
        .where(and(eq(vouchers.tenant_id, tId), eq(vouchers.entity_id, eId)));
      for (const ev of exVouchers) {
        if (ev.tally_guid) existingVoucherGuids.add(ev.tally_guid);
      }

      // Tier-1 safe canonical item merge: collapses special-char/underscore/case/safe-typo duplicates
      // (e.g. "CAR ACCESSORIES__", "Car Accessories", "3D PRINTER ASSESSORIES") with compatible unit families
      // while preserving `tally_original_name` verbatim for Tally XML round-trip!
      const itemsToInsert: Array<typeof inventoryItems.$inferInsert> = [];
      const insertMetaKeys: string[] = [];
      let skuIdx = existingItems.length + 1;
      for (const [canonMapKey, it] of stockItemsMap.entries()) {
        const unitSym = (it.unit || "NOS").toUpperCase();
        const guidKey = it.guid ? `guid::${it.guid}` : "";
        const unitK = `${it.name.trim().toLowerCase()}::${unitSym}`;
        const canonK = `${canonicalStockMergeKey(it.name)}::${unitSym}`;
        if (
          (guidKey && itemIdByName.has(guidKey)) ||
          itemIdByName.has(canonK) ||
          (!it.guid && itemIdByName.has(unitK))
        ) {
          const matchedId =
            (guidKey && itemIdByName.get(guidKey)) ||
            itemIdByName.get(canonK) ||
            itemIdByName.get(unitK)!;
          itemIdByName.set(canonMapKey, matchedId);
          continue;
        }
        const addSym = (it.additionalUnit || "").toUpperCase();
        insertMetaKeys.push(canonMapKey);
        itemsToInsert.push({
          tenant_id: tId,
          entity_id: eId,
          unit_id: unitIdMap.get(unitSym) ?? null,
          additional_unit_id: addSym ? (unitIdMap.get(addSym) ?? null) : null,
          sku: `XML-${String(skuIdx++).padStart(5, "0")}`,
          name: it.name,
          tally_original_name: (it.rawName || it.name).trim(),
          stock_group_name: it.parentGroup,
          stock_category_name: it.category,
          hsn_code: it.hsnCode || "",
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
          qty_on_hand: safeFixed4(it.openingQty),
          avg_cost: safeFixed4(it.openingRate),
          description:
            it.mergedAliases && it.mergedAliases.length > 0
              ? `Merged XML aliases: ${it.mergedAliases.join(", ")}`
              : "",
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
          const uSym = (row.unit || "NOS").toUpperCase();
          itemIdByName.set(`${row.name.trim().toLowerCase()}::${uSym}`, row.id);
          itemIdByName.set(`${canonicalStockMergeKey(row.name)}::${uSym}`, row.id);
          if (!itemIdByName.has(row.name.trim().toLowerCase())) {
            itemIdByName.set(row.name.trim().toLowerCase(), row.id);
          }
          itemQtyTrack.set(row.id, Number(row.qty_on_hand || 0));
          itemBaseUnitById.set(row.id, uSym);
        }
      }
      // Mirror all raw XML spelling/underscore aliases & DB semantic-merge targets to their canonical item ID
      for (const [ak, dbId] of preResolvedDbAliasIds.entries()) {
        itemIdByName.set(ak, dbId);
      }
      for (const [aliasRaw, canonTarget] of stockAliasMap.entries()) {
        if (canonTarget.startsWith("DB::")) {
          const dbId = canonTarget.slice(4);
          if (dbId) itemIdByName.set(aliasRaw, dbId);
          continue;
        }
        const cid = itemIdByName.get(canonTarget);
        if (cid && !itemIdByName.has(aliasRaw)) itemIdByName.set(aliasRaw, cid);
      }
    });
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

    const pendingBatch = voucherBatch.filter((pv) => !pv.guid || !existingVoucherGuids.has(pv.guid));
    if (pendingBatch.length === 0) {
      voucherBatch.length = 0;
      return;
    }

    // Lazily register any ledgers/items referenced in Pass-2 vouchers that weren't in Pass-1 XML masters
    const missingLedgerPayloads: Array<typeof chartOfAccounts.$inferInsert> = [];
    const missingPartyPayloads: Array<typeof partyProfiles.$inferInsert> = [];
    const queuedLedgers = new Set<string>();
    let dynamicGlIdx = ledgerIdByName.size + 1;

    for (const pv of pendingBatch) {
      for (const l of pv.lines) {
        const lName = l.ledgerName.trim();
        if (!lName) continue;
        const k = lName.toLowerCase();
        if (ledgerIdByName.has(k) || queuedLedgers.has(k)) continue;
        queuedLedgers.add(k);
        const inferred = inferSynthesizedLedgerMeta(lName, {
          isPartyLedger: l.isPartyLedger,
          hasBankAlloc: l.bankAllocations.length > 0,
          voucherTypeMapped: pv.voucherTypeMapped,
          isDebit: l.debit > l.credit,
        });
        missingLedgerPayloads.push({
          tenant_id: tId,
          entity_id: eId,
          gl_code: inferGlCodePrefix(inferred.nature, dynamicGlIdx++),
          name: lName,
          tally_original_name: lName,
          account_group: inferred.nature,
          sub_group: inferred.parentGroup,
          opening_balance: "0.00",
          opening_balance_type: "DR",
          parent_group_name: inferred.parentGroup,
          is_billwise_on: inferred.isBillwiseOn,
          is_bank_account: inferred.parentGroup === "Bank Accounts",
        });
        const matchedPartyGstin =
          pv.partyName && pv.partyName.trim().toLowerCase() === k ? pv.partyGstin.trim().toUpperCase() : "";
        if (l.isPartyLedger || matchedPartyGstin) {
          missingPartyPayloads.push({
            tenant_id: tId,
            entity_id: eId,
            party_type: inferred.parentGroup === "Sundry Debtors" ? "CUSTOMER" : "VENDOR",
            group_ledger_name: inferred.parentGroup,
            name: lName,
            tally_original_name: lName,
            pan: extractPanFromGstin(matchedPartyGstin),
            gstin: matchedPartyGstin,
            gst_registration_type: pv.gstRegType || "Regular",
            country_of_residence: "India",
            state: pv.placeOfSupply || "",
          });
        }
      }
    }

    if (missingLedgerPayloads.length > 0) {
      for (let i = 0; i < missingLedgerPayloads.length; i += 250) {
        const inserted = await withTransientDbRetry("missingLedgers", () =>
          db
            .insert(chartOfAccounts)
            .values(missingLedgerPayloads.slice(i, i + 250))
            .returning({ id: chartOfAccounts.id, name: chartOfAccounts.name })
        );
        for (const r of inserted) ledgerIdByName.set(r.name.trim().toLowerCase(), r.id);
      }
      for (let i = 0; i < missingPartyPayloads.length; i += 250) {
        await withTransientDbRetry("missingParties", () =>
          db.insert(partyProfiles).values(missingPartyPayloads.slice(i, i + 250))
        );
      }
    }

    let fallbackLedgerId = Array.from(ledgerIdByName.values())[0];
    if (!fallbackLedgerId) {
      const [createdFallback] = await withTransientDbRetry("fallbackLedger", () =>
        db
          .insert(chartOfAccounts)
          .values({
            tenant_id: tId,
            entity_id: eId,
            gl_code: "199999",
            name: "General Ledger Control",
            account_group: "ASSET",
            sub_group: "Suspense & Control",
            parent_group_name: "Suspense A/c",
            opening_balance: "0.00",
          })
          .returning({ id: chartOfAccounts.id, name: chartOfAccounts.name })
      );
      fallbackLedgerId = createdFallback.id;
      ledgerIdByName.set(createdFallback.name.toLowerCase(), fallbackLedgerId);
    }

    const missingItemPayloads: Array<typeof inventoryItems.$inferInsert> = [];
    const queuedItems = new Set<string>();
    let dynamicSkuIdx = itemIdByName.size + 1;
    for (const pv of pendingBatch) {
      for (const il of pv.invLines) {
        if (!il.itemName || !il.itemName.trim()) continue;
        const rawItemOrig = (il.rawItemName || il.itemName).trim();
        const rawKey = rawItemOrig.toLowerCase();
        const cleanItemName = stripSpecialCharsClean(il.itemName) || canonicalizeUnderscoreItemName(il.itemName) || il.itemName.trim();
        const unitSym = (il.unitCode || "NOS").trim().toUpperCase();
        const unitK = `${cleanItemName.toLowerCase()}::${unitSym}`;
        if (
          itemIdByName.has(rawKey) ||
          itemIdByName.has(unitK) ||
          itemIdByName.has(cleanItemName.toLowerCase()) ||
          queuedItems.has(unitK)
        ) {
          continue;
        }
        queuedItems.add(unitK);
        missingItemPayloads.push({
          tenant_id: tId,
          entity_id: eId,
          sku: `XML-DYN-${String(dynamicSkuIdx++).padStart(5, "0")}`,
          name: cleanItemName,
          tally_original_name: rawItemOrig,
          stock_group_name: "Primary",
          hsn_code: il.hsnCode || "",
          gst_rate: (typeof il.gstRate === "number" && Number.isFinite(il.gstRate) ? il.gstRate : 18).toFixed(2),
          unit: unitSym,
          extra_units: JSON.stringify(il.altUnitCode && il.altUnitCode !== unitSym ? [il.altUnitCode] : []),
          is_unit_locked: pv.status === "POSTED",
          qty_on_hand: "0.0000",
          avg_cost: safeFixed4(il.rate || 0),
        });
      }
    }
    if (missingItemPayloads.length > 0) {
      for (let i = 0; i < missingItemPayloads.length; i += 250) {
        const inserted = await withTransientDbRetry("missingItems", () =>
          db
            .insert(inventoryItems)
            .values(missingItemPayloads.slice(i, i + 250))
            .returning({ id: inventoryItems.id, name: inventoryItems.name, unit: inventoryItems.unit })
        );
        for (const r of inserted) {
          itemIdByName.set(`${r.name.trim().toLowerCase()}::${(r.unit || "NOS").toUpperCase()}`, r.id);
          if (!itemIdByName.has(r.name.trim().toLowerCase())) {
            itemIdByName.set(r.name.trim().toLowerCase(), r.id);
          }
          itemQtyTrack.set(r.id, 0);
        }
      }
    }

    const vPayloads: Array<typeof vouchers.$inferInsert> = pendingBatch.map((pv) => {
      const drTotal = pv.lines.reduce((s, l) => s + l.debit, 0);
      const invTotal = pv.invLines.reduce((s, i) => s + i.amount, 0);
      const totalAmt = drTotal > 0 ? drTotal : invTotal;

      let igstNet = 0;
      let cgstNet = 0;
      let sgstNet = 0;
      let tdsAmt = 0;
      const isInwardTaxPool =
        pv.voucherTypeMapped === "PURCHASE" ||
        pv.voucherTypeMapped === "EXPENSE" ||
        pv.voucherTypeMapped === "CREDIT_NOTE";
      for (const l of pv.lines) {
        const lname = l.ledgerName || "";
        // Exclude payable/cash/refund/fine/interest control legs so duties/offsets never double-count GST.
        if (/\b(?:paya?ble|cash\s*ledger|electronic\s*credit|refund|interest|fine|penalty|late\s*fee)\b/i.test(lname)) {
          continue;
        }
        const signed = isInwardTaxPool ? l.debit - l.credit : l.credit - l.debit;
        if (/\bi\s*gst(?:\b|\d|%)/i.test(lname)) igstNet += signed;
        else if (/\bc\s*gst(?:\b|\d|%)/i.test(lname)) cgstNet += signed;
        else if (/\b(?:s\s*gst|u\s*tgst|ut\s*gst)(?:\b|\d|%)/i.test(lname)) sgstNet += signed;
        else if (/\btds\b/i.test(lname)) tdsAmt += Math.abs(l.debit - l.credit);
      }
      const igstAmt = Math.max(0, Number(igstNet.toFixed(2)));
      const cgstAmt = Math.max(0, Number(cgstNet.toFixed(2)));
      const sgstAmt = Math.max(0, Number(sgstNet.toFixed(2)));
      const gstAmt = Number((igstAmt + cgstAmt + sgstAmt).toFixed(2));
      const lineAssessableSum = pv.invLines.reduce(
        (s, i) => s + (i.assessableValue > 0 ? i.assessableValue : 0),
        0
      );
      const effectiveAssessable = lineAssessableSum > 0 ? lineAssessableSum : pv.assessableValue;
      const isImportVch =
        pv.voucherTypeMapped === "PURCHASE" &&
        Boolean(pv.isImport || ((pv.billOfEntryNo || pv.portCode) && (pv.currencyCode !== "INR" || effectiveAssessable > 0 || /import/i.test(pv.voucherTypeRaw))));
      // Keep explicit IGST/CGST/SGST splits truthful (do not silently fold local CHA CGST/SGST into Import IGST).
      const finalIgst = igstAmt;
      const finalCgst = cgstAmt;
      const finalSgst = sgstAmt;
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
        party_gstin:
          pv.partyGstin ||
          partyLedgerMeta?.gstin ||
          (pv.partyName ? voucherPartyGstinMap.get(pv.partyName.trim().toLowerCase()) || "" : ""),
        place_of_supply: pv.placeOfSupply,
        gst_registration_type: pv.gstRegType || partyLedgerMeta?.gstRegType || "Regular",
        taxable_amount: taxableAmt.toFixed(2),
        gst_amount: gstAmt.toFixed(2),
        igst_amount: finalIgst.toFixed(2),
        cgst_amount: finalCgst.toFixed(2),
        sgst_amount: finalSgst.toFixed(2),
        tds_amount: tdsAmt.toFixed(2),
        total_amount: totalAmt.toFixed(2),
        is_import: isImportVch,
        bill_of_entry_no: pv.billOfEntryNo,
        bill_of_entry_date: pv.billOfEntryDate,
        port_code: pv.portCode,
        bill_of_lading_no: pv.billOfLadingNo,
        bill_of_lading_date: pv.billOfLadingDate,
        assessable_value: effectiveAssessable.toFixed(2),
        currency_code: pv.currencyCode,
        exchange_rate: pv.exchangeRate.toFixed(6),
        forex_amount: pv.forexAmount.toFixed(4),
        gst_recon_status: pv.isGstUncertain ? "UNCERTAIN" : "PENDING",
        irn_no: pv.irnNo,
        irn_ack_no: pv.irnAckNo,
        irn_ack_date: pv.irnAckDate,
        irn_signed_qr: pv.irnSignedQr,
        original_invoice_no: pv.originalInvoiceNo,
        original_invoice_date: pv.originalInvoiceDate,
        cn_dn_reason: pv.cnDnReason,
        shipping_bill_no: pv.shippingBillNo,
        shipping_bill_date: pv.shippingBillDate,
        ecom_gstin: pv.ecomGstin,
        eway_bill_no: pv.ewayBillNo,
        eway_date: pv.ewayDate,
        eway_valid_until: pv.ewayValidUntil,
        eway_part_b_updated: pv.ewayPartBUpdated,
        vehicle_no: pv.vehicleNo,
        transporter_name: pv.transporterName,
        transporter_id: pv.transporterId,
        from_pincode: pv.fromPincode,
        to_pincode: pv.toPincode,
        distance_km: pv.distanceKm,
        status: pv.status,
        tally_guid: pv.guid,
        tally_remote_id: pv.remoteId,
        altered_by: pv.alteredBy,
        altered_on: pv.alteredOn,
        created_by: opts.createdBy || "tally-xml-importer",
      };
    });

    let committedBatchQtys = new Map<string, number>();
    let committedBatchGuids: string[] = [];

    await withTransientDbRetry("flushVoucherBatch", async () => {
      const localQtys = new Map<string, number>();
      const localGuids: string[] = [];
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
          if (pv.guid) localGuids.push(pv.guid);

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
          const aliasedKey = stockAliasMap.get(rawKey) ?? rawKey;
          const cleanItemName = normalizeStockItemCanonicalName(il.itemName) || stripSpecialCharsClean(il.itemName) || canonicalizeUnderscoreItemName(il.itemName) || il.itemName.trim();
          const canonK = `${canonicalStockMergeKey(il.itemName)}::${(il.unitCode || "NOS").trim().toUpperCase()}`;
          const unitK = `${cleanItemName.toLowerCase()}::${(il.unitCode || "NOS").trim().toUpperCase()}`;
          const iId =
            itemIdByName.get(aliasedKey) ??
            itemIdByName.get(rawKey) ??
            itemIdByName.get(canonK) ??
            itemIdByName.get(unitK) ??
            itemIdByName.get(cleanItemName.toLowerCase()) ??
            itemIdByName.get(`canon::${canonicalStockMergeKey(il.itemName)}`) ??
            null;
          const masterItem = stockItemsMap.get(aliasedKey) ?? stockItemsMap.get(rawKey) ?? stockItemsMap.get(canonK);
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
            godown_name: "Main Location",
            destination_godown_name: il.destinationGodownName || (il.godownName && il.godownName !== "Main Location" ? il.godownName : ""),
            batch_name: il.batchName,
            entry_direction: il.entryDirection,
            hsn_code: resolvedHsn,
            gst_rate: resolvedGst.toFixed(2),
            qty: safeFixed4(il.qty),
            billed_qty: safeFixed4(il.billedQty),
            unit_code: il.unitCode,
            alt_qty: safeFixed4(il.altQty),
            alt_unit_code: resolvedAltUnit,
            rate: safeFixed4(il.rate),
            rate_unit_code: resolvedRateUnit,
            discount_pct: il.discountPct.toFixed(2),
            taxable_amount: il.amount.toFixed(2),
            assessable_value: il.assessableValue.toFixed(2),
            currency_code: il.currencyCode,
            exchange_rate: il.exchangeRate.toFixed(6),
            forex_amount: safeFixed4(il.forexAmount),
          });

          if (pv.status === "POSTED" && iId) {
            lockedItemIds.add(iId);
            const targetBaseUnit = itemBaseUnitById.get(iId) || masterItem?.unit || il.unitCode || "NOS";
            const entryUnit = il.unitCode || targetBaseUnit;
            const conv = convertQtyToBaseUnit({
              qty: il.qty,
              fromUnit: entryUnit,
              baseUnit: targetBaseUnit,
              configuredRatio:
                masterItem && masterItem.conversionNumerator !== masterItem.conversionDenominator && masterItem.conversionDenominator > 0
                  ? masterItem.conversionNumerator / masterItem.conversionDenominator
                  : null,
            });
            const isUnsafeUnitMismatch =
              conv.mode === "IDENTITY" && normalizeUnitSymbol(entryUnit) !== normalizeUnitSymbol(targetBaseUnit);
            const curQty = localQtys.has(iId) ? localQtys.get(iId)! : (itemQtyTrack.get(iId) ?? 0);
            if (!isUnsafeUnitMismatch) {
              const effQty = conv.baseQty;
              const nextQty =
                il.entryDirection === "PHYS"
                  ? effQty
                  : il.entryDirection === "IN"
                    ? curQty + effQty
                    : curQty - effQty;
              localQtys.set(iId, nextQty);
            } else {
              unitViolationsCount++;
            }

            allMovRows.push({
              tenant_id: tId,
              entity_id: eId,
              item_id: iId,
              voucher_id: vId,
              godown_name: "Main Location",
              destination_godown_name: il.destinationGodownName || (il.godownName && il.godownName !== "Main Location" ? il.godownName : ""),
              batch_name: il.batchName,
              movement_type:
                il.entryDirection === "PHYS"
                  ? "PHYSICAL_ADJUST"
                  : il.entryDirection === "IN"
                    ? "INWARD"
                    : "OUTWARD",
              unit_code: il.unitCode,
              qty: safeFixed4(il.qty),
              alt_qty: safeFixed4(il.altQty),
              alt_unit_code: resolvedAltUnit,
              unit_cost: safeFixed4(il.rate),
              rate_unit_code: resolvedRateUnit,
              total_value: il.amount.toFixed(2),
              currency_code: il.currencyCode,
              exchange_rate: il.exchangeRate.toFixed(6),
              forex_amount: safeFixed4(il.forexAmount),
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
      committedBatchQtys = localQtys;
      committedBatchGuids = localGuids;
    });
    for (const [k, v] of committedBatchQtys.entries()) {
      itemQtyTrack.set(k, v);
      touchedItemQtys.set(k, v);
    }
    for (const g of committedBatchGuids) existingVoucherGuids.add(g);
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
      const cleanXmlUnit = (v: string) => {
        const s = v.replace(/[\u0000-\u001F\u007F]+/g, "").trim().toUpperCase();
        return /^(NONE|NOT APPLICABLE|NA)$/i.test(s) ? "" : s;
      };
      const symbol = cleanXmlUnit(extractTag(block, "NAME") || attrName);
      if (!symbol) return;
      unitsMap.set(symbol, {
        symbol,
        formalName: extractTag(block, "ORIGINALNAME") || extractTag(block, "FORMALNAME") || symbol,
        uqcCode: extractTag(block, "REPORTINGUQCNAME") || `${symbol}-${symbol}`,
        decimalPlaces: (() => {
          const rawDp = Number(extractTag(block, "DECIMALPLACES") || "2");
          return Number.isFinite(rawDp) ? Math.max(0, Math.min(6, Math.round(rawDp))) : 2;
        })(),
        isSimpleUnit: extractTag(block, "ISSIMPLEUNIT").toLowerCase() !== "no",
        baseUnitSymbol: cleanXmlUnit(extractTag(block, "BASEUNITS")),
        conversionFactor: (() => {
          const rawCf = Number(extractTag(block, "CONVERSION") || "1");
          return Number.isFinite(rawCf) && rawCf > 0 ? rawCf : 1;
        })(),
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
      const cleanGst = resolvedLedgerGstin.trim().toUpperCase();
      const addrLines = extractAllBlocks(block, "ADDRESS.LIST")
        .flatMap((ab) => {
          const matches = ab.match(/<ADDRESS(?:\s[^>]*)?>([\s\S]*?)<\/ADDRESS>/gi) || [];
          return matches.map((m) =>
            m
              .replace(/<[^>]+>/g, "")
              .replace(/&amp;/g, "&")
              .replace(/&lt;/g, "<")
              .replace(/&gt;/g, ">")
              .replace(/&quot;/g, '"')
              .replace(/&#\d+;/g, " ")
              .trim()
          );
        })
        .filter(Boolean);
      const gstAddr = extractTag(lastGstReg, "ADDRESS") || extractTag(block, "LEDGERADDRESS");
      const fullAddress = Array.from(new Set([...addrLines, gstAddr].filter(Boolean))).join(", ");
      const resolvedState =
        extractTag(lastGstReg, "STATE") ||
        extractTag(lastGstReg, "STATENAME") ||
        extractTag(block, "LEDSTATENAME") ||
        extractTag(block, "PRIORSTATENAME") ||
        extractTag(block, "STATENAME");
      ledgersMap.set(name, {
        name,
        rawName: name.trim(),
        parentGroup: extractTag(block, "PARENT"),
        gstin: cleanGst,
        pan: resolvePanFromInputs(extractTag(block, "INCOMETAXNUMBER"), cleanGst),
        address: fullAddress,
        state: resolvedState,
        pincode: extractTag(block, "PINCODE") || extractTag(lastGstReg, "PINCODE"),
        phone: extractTag(block, "LEDGERPHONE") || extractTag(block, "LEDGERMOBILE"),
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
      const cleanName = normalizeStockItemCanonicalName(rawName) || stripSpecialCharsClean(rawName) || canonicalizeUnderscoreItemName(rawName) || rawName.trim();
      const mapKey = rawName.trim().toLowerCase();
      const cleanXmlUnitItem = (v: string) => {
        const s = v.replace(/[\u0000-\u001F\u007F]+/g, "").trim().toUpperCase();
        return /^(NONE|NOT APPLICABLE|NA)$/i.test(s) ? "" : s;
      };
      const baseUnit = cleanXmlUnitItem(extractTag(block, "BASEUNITS")) || "NOS";
      const addUnit = cleanXmlUnitItem(extractTag(block, "ADDITIONALUNITS"));
      const openQtyExpr = parseTallyQtyExpr(extractTag(block, "OPENINGBALANCE"));
      const openVal = Math.abs(parseTallyAmountExpr(extractTag(block, "OPENINGVALUE")).inrAmount);
      const qty = openQtyExpr.qty;
      const gstDetailsBlock = extractAllBlocks(block, "GSTDETAILS.LIST").pop() || "";
      const hsnDetailsBlock = extractAllBlocks(block, "HSNDETAILS.LIST").pop() || "";
      const parsedGstRate = resolveStockItemGstRate(gstDetailsBlock);
      const initialExtras = Array.from(new Set([addUnit].filter((u) => Boolean(u && u !== baseUnit))));
      const canonKey = `${canonicalStockMergeKey(rawName)}::${baseUnit}`;
      const existingCanon = stockItemsMap.get(canonKey);
      if (existingCanon) {
        // Tier-1 safe merge: combine opening balance + weighted avg cost + extra units cleanly
        const totQty = existingCanon.openingQty + qty;
        const totVal = existingCanon.openingQty * existingCanon.openingRate + openVal;
        existingCanon.openingQty = totQty;
        existingCanon.openingRate = totQty > 0 ? Number((totVal / totQty).toFixed(4)) : existingCanon.openingRate;
        existingCanon.extraUnits = Array.from(new Set([...existingCanon.extraUnits, ...initialExtras]));
        if (!existingCanon.hsnCode && extractTag(hsnDetailsBlock, "HSNCODE")) {
          existingCanon.hsnCode = extractTag(hsnDetailsBlock, "HSNCODE");
        }
        // Alias raw key to merged canonical entry so voucher lines resolve 100% seamlessly
        stockAliasMap.set(mapKey, canonKey);
        return;
      }
      const nextParsedItem: ParsedStockItem = {
        name: cleanName,
        rawName: rawName.trim(),
        parentGroup: extractTag(block, "PARENT"),
        category: extractTag(block, "CATEGORY"),
        unit: baseUnit,
        additionalUnit: addUnit,
        extraUnits: initialExtras,
        conversionNumerator: (() => {
          const n = Number(extractTag(block, "CONVERSION") || "1");
          return Number.isFinite(n) && n > 0 ? n : 1;
        })(),
        conversionDenominator: (() => {
          const d = Number(extractTag(block, "DENOMINATOR") || "1");
          return Number.isFinite(d) && d > 0 ? d : 1;
        })(),
        hsnCode: extractTag(hsnDetailsBlock, "HSNCODE") || "",
        gstRate: Number.isFinite(parsedGstRate) ? parsedGstRate : 18,
        openingQty: qty,
        openingRate: qty > 0 ? Number((openVal / qty).toFixed(4)) : 0,
        isUnitLocked: qty > 0,
        guid: extractTag(block, "GUID"),
      };
      stockItemsMap.set(canonKey, nextParsedItem);
      stockAliasMap.set(mapKey, canonKey);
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
            currencyCode: aa.currencyCode,
            exchangeRate: aa.exchangeRate,
            forexAmount: aa.forexAmount,
            billAllocations: [],
            bankAllocations: [],
          });
        }
      }

      const parsedInvLines = rawInvLines.filter((il) => Boolean(il.itemName && il.itemName.trim()));
      for (const il of parsedInvLines) {
        if (status === "POSTED" && il.itemName) {
          const rawKey = (il.rawItemName || il.itemName).trim().toLowerCase();
          const aliasedKey = stockAliasMap.get(rawKey) ?? "";
          const canonK = `${canonicalStockMergeKey(il.itemName)}::${(il.unitCode || "NOS").trim().toUpperCase()}`;
          const masterItem =
            (aliasedKey ? stockItemsMap.get(aliasedKey) : undefined) ??
            stockItemsMap.get(canonK) ??
            stockItemsMap.get(rawKey) ??
            stockItemsMap.get((canonicalizeUnderscoreItemName(il.itemName) || il.itemName).trim().toLowerCase());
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
      const isInvOnly =
        vTypeMapped === "STOCK_JOURNAL" ||
        vTypeMapped === "PHYSICAL_STOCK" ||
        (parsedLines.length === 0 && parsedInvLines.length > 0);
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

      const cmpGstRaw = extractTag(vTop, "CMPGSTIN").trim().toUpperCase();
      if (!companyGstin && cmpGstRaw.length >= 15) {
        companyGstin = cmpGstRaw;
      }

      const boeNo = extractTag(vTop, "BILLOFENTRYNO");
      const portCode = extractTag(vTop, "PORTCODE");
      const invFxLines = parsedInvLines.filter((i) => i.currencyCode !== "INR");
      const partyFxLine = parsedLines.find((l) => l.currencyCode !== "INR");
      const fxInvSumAmt = invFxLines.reduce((s, i) => s + Math.abs(i.amount), 0);
      const fxInvSumForex = invFxLines.reduce((s, i) => s + Math.abs(i.forexAmount), 0);
      const derivedHdrCurrency = invFxLines[0]?.currencyCode || partyFxLine?.currencyCode || "INR";
      const derivedHdrRate =
        fxInvSumForex > 0 && fxInvSumAmt > 0
          ? Number((fxInvSumAmt / fxInvSumForex).toFixed(6))
          : invFxLines[0]?.exchangeRate || partyFxLine?.exchangeRate || 1;
      const derivedHdrForex =
        fxInvSumForex > 0
          ? Number(fxInvSumForex.toFixed(4))
          : partyFxLine
            ? Math.abs(partyFxLine.forexAmount)
            : 0;
      const hasForex = derivedHdrCurrency !== "INR" || derivedHdrRate > 1;
      if (hasForex) forexVouchersCount++;
      const parsedHeaderAssessable = Math.abs(
        parseTallyAmountExpr(
          extractTag(vTop, "GSTOVRDNASSESSABLEVALUE") || extractTag(block, "GSTOVRDNASSESSABLEVALUE")
        ).inrAmount
      );
      const lineAssessSumCheck = parsedInvLines.reduce((s, i) => s + (i.assessableValue > 0 ? i.assessableValue : 0), 0);
      const isActualImport =
        vTypeMapped === "PURCHASE" &&
        Boolean(boeNo || portCode) &&
        (hasForex || lineAssessSumCheck > 0 || parsedHeaderAssessable > 0 || /import/i.test(vTypeRaw));
      if (isActualImport) importBoeVouchersCount++;

      const vchPartyName = (extractTag(vTop, "PARTYLEDGERNAME") || extractTag(vTop, "PARTYNAME")).trim();
      const vchPartyGstin = extractTag(vTop, "PARTYGSTIN").trim().toUpperCase();
      const vchPos = extractTag(vTop, "PLACEOFSUPPLY").trim();
      const vchGstReg = extractTag(vTop, "GSTREGISTRATIONTYPE").trim() || "Regular";
      if (vchPartyName && vchPartyGstin && vchPartyGstin.length >= 15) {
        const keyP = vchPartyName.toLowerCase();
        if (!voucherPartyGstinMap.has(keyP)) voucherPartyGstinMap.set(keyP, vchPartyGstin);
      }

      // Auto-synthesize masters from vouchers when XML omitted <LEDGER>/<STOCKITEM> master blocks (e.g. hunmiles.xml)
      if (autoSynthesize) {
        if (!voucherTypeParentMap.has(vTypeRaw)) {
          voucherTypeParentMap.set(vTypeRaw, { parent: vTypeMapped, numbering: "Automatic" });
        }
        for (const l of parsedLines) {
          const lName = l.ledgerName.trim();
          if (!lName) continue;
          if (!ledgersMap.has(lName)) {
            const inferred = inferSynthesizedLedgerMeta(lName, {
              isPartyLedger: l.isPartyLedger,
              hasBankAlloc: l.bankAllocations.length > 0,
              voucherTypeMapped: vTypeMapped,
              isDebit: l.debit > l.credit,
            });
            const isMatchingParty = vchPartyName && lName.toLowerCase() === vchPartyName.toLowerCase();
            const gVal = isMatchingParty ? vchPartyGstin : "";
            ledgersMap.set(lName, {
              name: lName,
              rawName: lName.trim(),
              parentGroup: inferred.parentGroup,
              gstin: gVal,
              pan: extractPanFromGstin(gVal),
              address: "",
              state: isMatchingParty ? vchPos : "",
              pincode: "",
              phone: "",
              email: "",
              gstRegType: isMatchingParty ? vchGstReg : "Regular",
              country: "India",
              openingBalance: 0,
              isBillwiseOn: inferred.isBillwiseOn,
              guid: "",
            });
            if (!accountGroupsMap.has(inferred.parentGroup)) {
              accountGroupsMap.set(inferred.parentGroup, {
                name: inferred.parentGroup,
                parent: "Primary",
                nature: inferred.nature,
                affectsGrossProfit: inferred.parentGroup === "Direct Expenses" || inferred.parentGroup === "Sales Accounts" || inferred.parentGroup === "Purchase Accounts",
                isRevenue: inferred.nature === "REVENUE" || inferred.nature === "EXPENSE",
                isDeemedPositive: inferred.nature === "ASSET" || inferred.nature === "EXPENSE",
                guid: "",
              });
            }
            synthesizedMasters = true;
          } else if (vchPartyName && lName.toLowerCase() === vchPartyName.toLowerCase() && vchPartyGstin.length >= 15) {
            const exL = ledgersMap.get(lName)!;
            if (!exL.gstin) {
              exL.gstin = vchPartyGstin;
              exL.pan = extractPanFromGstin(vchPartyGstin);
            }
            if (!exL.state && vchPos) exL.state = vchPos;
          }
        }
        for (const il of parsedInvLines) {
          if (il.godownName && !godownsMap.has(il.godownName)) {
            godownsMap.set(il.godownName, { name: il.godownName, parent: "Primary", guid: "" });
          }
          for (const sym of [il.unitCode, il.altUnitCode]) {
            const cleanSym = (sym || "").trim().toUpperCase();
            if (cleanSym && !unitsMap.has(cleanSym)) {
              unitsMap.set(cleanSym, {
                symbol: cleanSym,
                formalName: cleanSym,
                uqcCode: `${cleanSym}-${cleanSym}`,
                decimalPlaces: 2,
                isSimpleUnit: true,
                baseUnitSymbol: "",
                conversionFactor: 1,
                guid: "",
              });
            }
          }
          if (il.itemName) {
            const rawKey = (il.rawItemName || il.itemName).trim().toLowerCase();
            const cleanSynthName = normalizeStockItemCanonicalName(il.itemName) || il.itemName.trim();
            const synthUnit = (il.unitCode || "NOS").trim().toUpperCase();
            const canonKey = `${canonicalStockMergeKey(il.itemName)}::${synthUnit}`;
            if (!stockItemsMap.has(canonKey)) {
              stockItemsMap.set(canonKey, {
                name: cleanSynthName,
                rawName: il.rawItemName || il.itemName,
                parentGroup: "Primary",
                category: "",
                unit: synthUnit,
                additionalUnit: il.altUnitCode || "",
                extraUnits: il.altUnitCode && il.altUnitCode !== synthUnit ? [il.altUnitCode] : [],
                conversionNumerator: 1,
                conversionDenominator: 1,
                hsnCode: il.hsnCode || "",
                gstRate: typeof il.gstRate === "number" && Number.isFinite(il.gstRate) ? il.gstRate : 18,
                openingQty: 0,
                openingRate: 0,
                isUnitLocked: status === "POSTED",
                guid: "",
              });
              synthesizedMasters = true;
            }
            stockAliasMap.set(rawKey, canonKey);
          }
        }
      }

      if (!opts.dryRun && !discoverOnlyMode) {
        const parsedEntryMode =
          extractTag(vTop, "VCHENTRYMODE") || (parsedInvLines.length > 0 ? "Item Invoice" : "Accounting Invoice");
        // Parse ALL nested EWAYBILLDETAILS.LIST + TRANSPORTDETAILS.LIST (skips cancelled/blank entries!)
        const ewbBlocks = [...block.matchAll(/<EWAYBILLDETAILS\.LIST(?:\s[^>]*)?>([\s\S]*?)<\/EWAYBILLDETAILS\.LIST>/gi)].map((m) => m[1]);
        let rawEwbNo = "";
        let ewbDateIso = "";
        let parsedValidUntil = "";
        let parsedVehNo = "";
        let parsedTransName = "";
        let parsedTransId = "";
        let parsedFromPin = "";
        let parsedToPin = "";
        let parsedDistKm: number | null = null;
        let parsedPartB = false;
        for (const eb of ewbBlocks) {
          if (/^yes$/i.test(extractTag(eb, "ISCANCELLED"))) continue;
          const tr = (eb.match(/<TRANSPORTDETAILS\.LIST(?:\s[^>]*)?>([\s\S]*?)<\/TRANSPORTDETAILS\.LIST>/i) || ["", ""])[1];
          const bn = extractTag(eb, "BILLNUMBER").replace(/\s+/g, "");
          const bd = tallyDateToIso(extractTag(eb, "BILLDATE"));
          const rawValidDigits = extractTag(eb, "VALIDUPTO").replace(/\D/g, "");
          const vu =
            rawValidDigits.length >= 12
              ? `${rawValidDigits.slice(0, 4)}-${rawValidDigits.slice(4, 6)}-${rawValidDigits.slice(6, 8)} ${rawValidDigits.slice(8, 10)}:${rawValidDigits.slice(10, 12)}`
              : tallyDateToIso(rawValidDigits);
          const vn = (extractTag(tr, "VEHICLENUMBER") || extractTag(tr, "VEHICLENO")).replace(/\s+/g, "").toUpperCase();
          const tn = extractTag(tr, "TRANSPORTERNAME").trim();
          const ti = extractTag(tr, "TRANSPORTERID").trim().toUpperCase();
          const fp = extractTag(eb, "CONSIGNORPINCODE").replace(/\D/g, "").slice(0, 6);
          const tp = extractTag(eb, "CONSIGNEEPINCODE").replace(/\D/g, "").slice(0, 6);
          const rd = parseInt((extractTag(tr, "DISTANCE") || extractTag(eb, "DISTANCE")).replace(/\D/g, ""), 10);
          const pb = /^yes$/i.test(extractTag(tr, "ISPARTBUPDATED")) || Boolean(vn);
          if (bn && !rawEwbNo) rawEwbNo = bn;
          if (bd && !ewbDateIso) ewbDateIso = bd;
          if (vu && !parsedValidUntil) parsedValidUntil = vu;
          if (vn && !parsedVehNo) parsedVehNo = vn;
          if (tn && !parsedTransName) parsedTransName = tn;
          if (ti && !parsedTransId) parsedTransId = ti;
          if (fp && !parsedFromPin) parsedFromPin = fp;
          if (tp && !parsedToPin) parsedToPin = tp;
          if (Number.isFinite(rd) && rd > 0 && rd <= 10000 && !parsedDistKm) parsedDistKm = rd;
          if (pb) parsedPartB = true;
        }
        if (!rawEwbNo) rawEwbNo = extractTag(vTop, "EWAYBILLNO").replace(/\s+/g, "");
        if (!parsedVehNo) parsedVehNo = extractTag(vTop, "VEHICLENO").replace(/\s+/g, "").toUpperCase();
        if (!parsedTransName) parsedTransName = extractTag(vTop, "TRANSPORTERNAME").trim();
        if (!parsedTransId) parsedTransId = extractTag(vTop, "TRANSPORTERID").trim().toUpperCase();
        voucherBatch.push({
          voucherNumber: extractTag(vTop, "VOUCHERNUMBER") || `TALLY-${vouchersTotalCount}`,
          voucherTypeRaw: vTypeRaw,
          voucherTypeMapped: vTypeMapped,
          entryMode: parsedEntryMode,
          postingDate:
            pDate ||
            (() => {
              const d = new Date(Date.now() + 330 * 60_000);
              const fy = d.getUTCMonth() >= 3 ? d.getUTCFullYear() : d.getUTCFullYear() - 1;
              return `${fy}-04-01`;
            })(),
          effectiveDate: tallyDateToIso(extractTag(vTop, "EFFECTIVEDATE")) || pDate,
          supplierInvoiceNo: extractTag(vTop, "REFERENCE"),
          supplierInvoiceDate: tallyDateToIso(extractTag(vTop, "REFERENCEDATE")),
          partyName: extractTag(vTop, "PARTYLEDGERNAME") || extractTag(vTop, "PARTYNAME"),
          partyGstin: extractTag(vTop, "PARTYGSTIN"),
          placeOfSupply: extractTag(vTop, "PLACEOFSUPPLY"),
          gstRegType: extractTag(vTop, "GSTREGISTRATIONTYPE") || "Regular",
          narration: extractTag(vTop, "NARRATION"),
          status,
          isImport: isActualImport,
          billOfEntryNo: boeNo,
          billOfEntryDate: tallyDateToIso(extractTag(vTop, "BILLOFENTRYDATE")),
          portCode,
          assessableValue: parsedHeaderAssessable,
          currencyCode: derivedHdrCurrency,
          exchangeRate: derivedHdrRate,
          forexAmount: derivedHdrForex,
          irnNo: extractTag(vTop, "IRN"),
          irnAckNo: extractTag(vTop, "IRNACKNO") || extractTag(vTop, "ACKNO"),
          irnAckDate: tallyDateToIso(extractTag(vTop, "IRNACKDATE") || extractTag(vTop, "ACKDATE")),
          irnSignedQr: extractTag(vTop, "IRNQRCODE") || extractTag(vTop, "SIGNEDQRCODE"),
          originalInvoiceNo: extractTag(vTop, "ORIGINALINVOICENO") || extractTag(vTop, "ORIGVCHNO"),
          originalInvoiceDate: tallyDateToIso(extractTag(vTop, "ORIGINALINVOICEDATE") || extractTag(vTop, "ORIGVCHDATE")),
          cnDnReason: extractTag(vTop, "GSTREASONFORISSUE") || extractTag(vTop, "REASONFORISSUINGNOTE"),
          shippingBillNo: extractTag(vTop, "SHIPPINGBILLNO"),
          shippingBillDate: tallyDateToIso(extractTag(vTop, "SHIPPINGBILLDATE")),
          ecomGstin: extractTag(vTop, "ECOMMERCEOPERATORGSTIN").trim().toUpperCase(),
          ewayBillNo: rawEwbNo,
          ewayDate: ewbDateIso,
          ewayValidUntil: parsedValidUntil,
          ewayPartBUpdated: parsedPartB,
          vehicleNo: parsedVehNo,
          transporterName: parsedTransName,
          transporterId: parsedTransId,
          fromPincode: parsedFromPin,
          toPincode: parsedToPin,
          distanceKm: parsedDistKm,
          billOfLadingNo: extractTag(vTop, "BILLOFLADINGNO"),
          billOfLadingDate: tallyDateToIso(extractTag(vTop, "BILLOFLADINGDATE")),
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

  let discoverOnlyMode = false;

  async function streamXmlTags(allowedTags: Set<string>, flushVouchersOnChunk: boolean) {
    let activeTag: string | null = null;
    let activeHead = "";
    let linesBuf: string[] = [];
    const reader = createLineReader();

    for await (const rawLine of reader) {
      const trimmed = rawLine.trim();
      if (!companyName && trimmed.startsWith("<SVCURRENTCOMPANY>")) {
        companyName = extractTag(trimmed, "SVCURRENTCOMPANY").replace(/\s+/g, " ").trim();
      }
      if (!companyGstin && trimmed.startsWith("<CMPGSTIN>")) {
        const cg = extractTag(trimmed, "CMPGSTIN").trim().toUpperCase();
        if (cg.length >= 15) companyGstin = cg;
      }

      if (!activeTag) {
        for (const t of allowedTags) {
          if (trimmed.startsWith(`<${t} `) || trimmed === `<${t}>`) {
            activeTag = t;
            activeHead = trimmed;
            linesBuf = [rawLine];
            if (trimmed.includes(`</${t}>`) || trimmed.endsWith("/>")) {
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
          if (flushVouchersOnChunk && !discoverOnlyMode && voucherBatch.length >= 250) {
            await flushVoucherBatch();
            if (opts.onProgress) {
              const approxPct = Math.min(89, 35 + Math.floor(vouchersTotalCount / 400));
              await opts.onProgress({
                phase: "PHASE_2_TRANSACTIONS",
                progressPct: approxPct,
                mastersCount:
                  accountGroupsMap.size +
                  unitsMap.size +
                  godownsMap.size +
                  ledgersMap.size +
                  stockItemsMap.size,
                vouchersProcessed: vouchersTotalCount,
                imbalancedCount: imbalancedVouchersCount,
              });
            }
          }
        }
      }
    }
  }

  if (opts.dryRun) {
    await streamXmlTags(trackedTags, false);
    await runSemanticItemConsolidationIfNeeded();
  } else {
    // Pass 1: Collect & flush ALL masters cleanly before any voucher maps ledger/item IDs
    if (opts.onProgress) {
      await opts.onProgress({
        phase: "PHASE_1_MASTERS",
        progressPct: 10,
        mastersCount: 0,
        vouchersProcessed: 0,
        imbalancedCount: 0,
      });
    }
    await streamXmlTags(masterTags, false);
    if (ledgersMap.size === 0 && autoSynthesize) {
      // Voucher-only XML export (like hunmiles.xml): synthesize masters from vouchers first, then reset counters for Pass 2
      discoverOnlyMode = true;
      await streamXmlTags(new Set(["VOUCHER"]), false);
      discoverOnlyMode = false;
      vouchersTotalCount = 0;
      vouchersPostedCount = 0;
      vouchersCancelledCount = 0;
      vouchersOptionalCount = 0;
      vouchersDeletedSkipped = 0;
      imbalancedVouchersCount = 0;
      imbalancedExamples.length = 0;
      unitViolationsCount = 0;
      totalPostedDebit = 0;
      totalPostedCredit = 0;
      forexVouchersCount = 0;
      importBoeVouchersCount = 0;
      minDate = "";
      maxDate = "";
      for (const k of Object.keys(voucherTypeBreakdown)) delete voucherTypeBreakdown[k];
    }
    await flushMastersIfNeeded();
    const totalMastersCount =
      accountGroupsMap.size +
      unitsMap.size +
      godownsMap.size +
      ledgersMap.size +
      stockItemsMap.size;
    if (opts.onProgress) {
      await opts.onProgress({
        phase: "PHASE_2_TRANSACTIONS",
        progressPct: 35,
        mastersCount: totalMastersCount,
        vouchersProcessed: 0,
        imbalancedCount: 0,
      });
    }
    // Pass 2: Stream all vouchers & link to complete masters
    await streamXmlTags(new Set(["VOUCHER"]), true);
    await flushVoucherBatch();
    if (opts.onProgress) {
      await opts.onProgress({
        phase: "FINALIZING",
        progressPct: 92,
        mastersCount: totalMastersCount,
        vouchersProcessed: vouchersTotalCount,
        imbalancedCount: imbalancedVouchersCount,
      });
    }
    if (touchedItemQtys.size > 0) {
      const updates = Array.from(touchedItemQtys.entries());
      for (let i = 0; i < updates.length; i += 250) {
        const chunk = updates.slice(i, i + 250);
        const valueTuples = chunk.map(
          ([itemId, q]) => sql`(${itemId}::uuid, ${safeFixed4(q)}::numeric)`
        );
        await withTransientDbRetry("updateQtyOnHand", () =>
          db.execute(
            sql`UPDATE inventory_items AS i SET qty_on_hand = v.qty FROM (VALUES ${sql.join(valueTuples, sql`, `)}) AS v(id, qty) WHERE i.id = v.id`
          )
        );
      }
    }
    if (voucherPartyGstinMap.size > 0 && opts.tenantId && opts.entityId) {
      for (const [pLower, pGstin] of voucherPartyGstinMap.entries()) {
        const pPan = extractPanFromGstin(pGstin);
        await withTransientDbRetry("updatePartyGstin", () =>
          db.execute(
            sql`UPDATE party_profiles SET gstin = ${pGstin}, pan = CASE WHEN coalesce(pan, '') = '' THEN ${pPan} ELSE pan END, gst_registration_type = 'Regular' WHERE tenant_id = ${opts.tenantId}::uuid AND entity_id = ${opts.entityId}::uuid AND lower(trim(name)) = ${pLower} AND coalesce(gstin, '') = ''`
          )
        );
      }
    }
    if (forexVouchersCount > 0 && opts.tenantId && opts.entityId) {
      const entRows = await withTransientDbRetry("readEntityFlagsForFx", () =>
        db
          .select({ feature_flags: entities.feature_flags, is_gst_registered: entities.is_gst_registered })
          .from(entities)
          .where(and(eq(entities.id, opts.entityId!), eq(entities.tenant_id, opts.tenantId!)))
          .limit(1)
      );
      if (entRows[0]) {
        const patch = buildMultiCurrencyAutoEnablePatch(entRows[0].feature_flags, entRows[0].is_gst_registered);
        if (patch.changed) {
          await withTransientDbRetry("autoEnableMultiCurrency", () =>
            db
              .update(entities)
              .set({ feature_flags: patch.nextJson })
              .where(and(eq(entities.id, opts.entityId!), eq(entities.tenant_id, opts.tenantId!)))
          );
        }
      }
    }
  }

  const resolvedCompanyPan = extractPanFromGstin(companyGstin);
  const preflightLedgerPlan = planXmlLedgerConsolidation(
    Array.from(ledgersMap.values()).map((l) => ({
      name: l.rawName || l.name,
      parentGroup: l.parentGroup,
      gstin: l.gstin,
      pan: l.pan,
      phone: l.phone,
      email: l.email,
    })),
    companyGstin ? new Set([companyGstin.toUpperCase()]) : undefined
  );
  const finalSemanticAnalysis = semanticAnalysis as SemanticMergeAnalysisResult | null;
  return {
    filePath,
    dryRun: opts.dryRun,
    companyName: (companyName || "Unknown Tally Company").replace(/\s+/g, " ").trim(),
    companyGstin,
    companyPan: resolvedCompanyPan,
    companyStateCode: companyGstin.length >= 2 ? companyGstin.slice(0, 2) : "",
    synthesizedMasters,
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
    semanticMergeEnabled: Boolean(opts.mergeSimilarItems),
    semanticMergedItemsCount,
    semanticMergeClusters: finalSemanticAnalysis?.clusters ?? [],
    blockedUnitMismatchPairs: finalSemanticAnalysis?.blockedPairs ?? [],
    semanticMergeStats: finalSemanticAnalysis
      ? {
          totalItemsScanned: finalSemanticAnalysis.totalItemsScanned,
          clustersFound: finalSemanticAnalysis.clusters.length,
          autoEligibleClusters: finalSemanticAnalysis.clusters.filter((c) => c.autoMergeEligible).length,
          duplicateItemsMergeable: finalSemanticAnalysis.duplicateItemsMergeable,
          blockedConflictCount: finalSemanticAnalysis.blockedConflictCount,
        }
      : {
          totalItemsScanned: stockItemsMap.size,
          clustersFound: 0,
          autoEligibleClusters: 0,
          duplicateItemsMergeable: 0,
          blockedConflictCount: 0,
        },
    masterPreflightReport: {
      mastersDeclared: true,
      readyForTransactions: imbalancedVouchersCount === 0,
      ledgersMergedSameGstin: preflightLedgerPlan.mergedSameGstinCount,
      multiGstinPanTagged: preflightLedgerPlan.multiGstinPanTaggedCount,
      protectedLedgerCollisions: preflightLedgerPlan.protectedCollisions.length,
      nonGstHintsCount: preflightLedgerPlan.otherMatchHints.length,
      ledgerRenamePreview: Object.entries(preflightLedgerPlan.renameMap)
        .slice(0, 30)
        .map(([from, to]) => ({ from, to })),
    },
  };
}
