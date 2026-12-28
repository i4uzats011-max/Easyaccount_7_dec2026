"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  Boxes,
  Building2,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Cloud,
  Coins,
  Download,
  Eye,
  FileDown,
  FileSpreadsheet,
  History,
  Lock,
  MapPin,
  PenTool,
  Plus,
  Printer,
  RefreshCw,
  ScanLine,
  Settings2,
  Sparkles,
  Trash2,
  Truck,
  Upload,
  UserPlus,
  Wand2,
  X,
  Zap,
} from "lucide-react";
import { generateEasySheetTemplateCsv } from "@/lib/boe-sheet-importer";
import type { ContainerBundleDraft } from "@/lib/container-bundle-parser";
import type { ParsedBatchInvoice } from "@/lib/multi-invoice-parser";
import { MultiInvoiceBatchQueue, type QueuedParsedVoucher } from "@/components/MultiInvoiceBatchQueue";
import { extractSafeAlterAdditionalLedgers } from "@/lib/alter-voucher-filter";
import type { SemanticItemMappingResult } from "@/lib/item-semantic-mapper";
import type { Entity, GlAccount, InventoryItem, PartyProfile, Voucher } from "@/db/schema";
import {
  DEFAULT_PRIMARY_CURRENCY,
  parseEntityFeatures,
  resolveGstRegistrationStatusForDate,
  suggestCustomDutyRateByHsn,
  type ConfiguredVoucherSeriesSpec,
  type CurrencySpec,
  type CustomInvoiceTemplateConfig,
} from "@/lib/features";
import {
  extractCleanHsCode,
  inferSupplyTypeFromHsnAndCompany,
  lookupHsnByCode,
  predictHsnLocally,
  resolveMlHsCode,
} from "@/lib/hsn-catalog";
import {
  hasRequiredEwayCreds,
  normalizeNicUqc,
  sanitizeNicDocNo,
  sanitizeNicVehicleNo,
  todayDmyIst,
  toDmyDateIst,
} from "@/lib/nic-eway-einvoice";
import {
  downloadBeautifulInvoicePdf,
  getInvoiceTemplate,
  hexToRgbTuple,
  INVOICE_TEMPLATE_CATALOG,
  type InvoiceFormatId,
  type InvoiceTemplateSpec,
} from "@/lib/invoice-pdf";
import { downloadEwayBillPdf } from "@/lib/eway-pdf";
import { InvoiceLivePreview } from "./InvoiceLivePreview";
import { MyBillBookInvoiceCanvas } from "./MyBillBookInvoiceCanvas";
import { EwayBillPopupModal } from "./EwayBillPopupModal";
import { PackingListModal } from "./PackingListModal";
import {
  ExpenseMonthlyAndSharePanel,
  ItemThreeLinePriceChart,
  PartyPivotAndBalanceGraph,
} from "./AltHAnalyticsCharts";
import {
  computePackingSummary,
  makeEmptyPackingList,
  type PackingListData,
} from "@/lib/packing-list";
import { decodeUniversalQrFromFile, extractNanoIdFromQrOrUrl, type ParsedUniversalQrInvoice } from "@/lib/invoice-qr";
import { filterAndRankFuzzy, filterAndRankFuzzyWithScores } from "@/lib/fuzzy-match";
import { formatApiError } from "@/lib/format-error";
import { detectServiceBillFromContent } from "@/lib/service-bill-detector";
import { matchEntityByDocument } from "@/lib/entity-matcher";
import {
  filterTaxLedgersForMode,
  getDutyEligibleLedgers,
  groupTaxSlabsForAutoRouting,
  parseTaxRateFromLedgerName,
  pickBestTaxLedgerId,
} from "@/lib/tax-ledger-selector";
import {
  ORDER_PIPELINE_SPECS,
  getUpstreamCandidates,
  isOrderPipelineEnabled,
  type OrderPipelineStage,
} from "@/lib/order-workflow";
import { buildStudioTallyXml, type StudioTallyXmlLedgerLeg } from "@/lib/tally-studio-xml";
import { serializeImportArchive, type ImportArchiveDocument } from "@/lib/import-archive";
import { useAppDispatch } from "@/store";
import { notifySaveSuccess, setRecentSavedIds } from "@/store/erpSlice";
import {
  parseHistoryArray,
  resolveEffectiveEntry,
  type GstHistoryEntry,
  type HsnHistoryEntry,
  type RateHistoryEntry,
} from "@/lib/item-history";
import { GstSmartInput } from "./GstSmartInput";
import { GstSmartPasteBox } from "./GstSmartPasteBox";
import { GstJournalPaymentConfigModal } from "./GstJournalPaymentConfigModal";
import { GST_STATE_CODES, getGstStateName } from "@/lib/gstin-utils";
import {
  applyPartyToGstConfig,
  createDefaultGstConfig,
  isGstinApplicableForRegType,
  matchPartyLedgerAccountId,
  normalizePartyRegType,
  type GstComputedEntry,
  type GstEntryConfig,
} from "@/lib/gst-journal-payment";
import {
  computeEwayValidityDays,
  estimateLocalPinDistanceKm,
  extractPincodeFromText,
  indianPincodeToState,
  isValidIndianPincode,
  normalizePincode,
} from "@/lib/pincode-utils";
import {
  evaluateVehicleCapacityAndInsurance,
  queryAccountantPreventiveKnowledge,
} from "@/lib/domain-knowledge-model";
import { evaluateRealTimeEntryAutomation } from "@/lib/predictive-ledger";
import {
  computeHistoricalAvgAltRatio,
  getStandardUnitConversionFactor,
  getSuggestedRelatedUnits,
  normalizeUnitSymbol,
  resolveProportionateAltQty,
} from "@/lib/unit-conversion";
import { computePrepaidExpenseSplit } from "@/lib/prepaid-expense";
import { predictNextInvoiceSeriesNumber } from "@/lib/invoice-series-agent";

export type { InvoiceFormatId };

interface VoucherSeries {
  id: string;
  voucherType?: "SALES" | "PURCHASE";
  name: string;
  prefix: string;
  separator?: "/" | "-" | "";
  startNumber?: number;
  docType: "TAX_INVOICE" | "BILL_OF_SUPPLY" | "DELIVERY_CHALLAN" | "SELF_INVOICE" | "PROFORMA_INVOICE" | "SALES_ORDER" | "PURCHASE_ORDER" | "PURCHASE_REQUIREMENT";
  isDefault?: boolean;
}

interface GodownAllocation {
  id: string;
  godown: string;
  qty: string;
  rate: string;
  unit: string;
}

interface AlternateUnitSpec {
  unit: string;
  uqc: string;
  hasRelation: boolean;
  ratio: string;
}

const GST_UQC_LIST = [
  { unit: "pcs", uqc: "PCS-PIECES" },
  { unit: "NOS", uqc: "NOS-NUMBERS" },
  { unit: "KGS", uqc: "KGS-KILOGRAMS" },
  { unit: "BOX", uqc: "BOX-BOX" },
  { unit: "MTR", uqc: "MTR-METRES" },
  { unit: "LTR", uqc: "LTR-LITRES" },
  { unit: "SET", uqc: "SET-SETS" },
  { unit: "SQF", uqc: "SQF-SQUARE FEET" },
];

interface InvoiceItemRow {
  id: string;
  description: string;
  showExtraDesc?: boolean;
  extraDescription?: string;
  godown: string;
  godowns: GodownAllocation[];
  hsnCode: string;
  hsnDescription: string;
  supplyType: "Goods" | "Services" | "Capital Goods";
  taxabilityType: "Taxable" | "Exempt" | "Nil Rated" | "Non-GST";
  natureOfTransaction:
    | "System Inferred"
    | "Local Sales - Taxable"
    | "Interstate Sales - Taxable"
    | "Exports - Zero-Rated"
    | "Local Purchase - Taxable"
    | "Interstate Purchase - Taxable"
    | "Imports - Taxable"
    | "RCM Supply";
  salesLedgerId: string;
  taxLedgerId: string;
  qty: string;
  unit: string;
  unitLocked?: boolean;
  altQty?: string;
  altUnit?: string;
  rateUnitCode?: string;
  altManualOverride?: boolean;
  altSourceLabel?: string;
  extraUnitValues: Record<string, string>;
  rate: string;
  discountPct: string;
  useCustomTaxable: boolean;
  customTaxableValue: string;
  gstRate: string;
  cessRate: string;
  customDutyRate?: string;
  boeBcdAmt?: number;
  boeSwsAmt?: number;
  boeCaidcAmt?: number;
  boeIgstAmt?: number;
  manualHsn?: boolean;
  isRcm: boolean;
}

interface SecondaryCurrencySpec {
  id: string;
  code: string;
  symbol: string;
  name: string;
  rateToPrimary: string;
}

interface AdditionalLedgerRow {
  id: string;
  accountId: string;
  label: string;
  kind: "CHARGE" | "DISCOUNT";
  amount: string;
  isTaxable: boolean;
  gstRate: string;
  useCustomTaxable: boolean;
  customTaxableValue: string;
}

interface JournalDrCrRow {
  id: string;
  side: "Dr" | "Cr";
  accountId: string;
  amount: string;
  refNote: string;
  hsnCode?: string;
  gstRate?: number;
  isRcm?: boolean;
}

interface StockTransferRow {
  id: string;
  itemId: string;
  itemName: string;
  godown: string;
  qty: string;
  rate: string;
  unit: string;
}

const DEFAULT_SALES_SERIES: VoucherSeries[] = [
  { id: "tax_inv", voucherType: "SALES", name: "Sales Invoice", prefix: "INV", separator: "-", startNumber: 1, docType: "TAX_INVOICE", isDefault: true },
  { id: "retail_cash", voucherType: "SALES", name: "Retail Cash Memo", prefix: "RET", separator: "-", startNumber: 1, docType: "TAX_INVOICE" },
  { id: "export_sez", voucherType: "SALES", name: "Export / Zero-Rated", prefix: "EXP", separator: "-", startNumber: 1, docType: "BILL_OF_SUPPLY" },
  { id: "proforma_inv", voucherType: "SALES", name: "Proforma Invoice / Estimate", prefix: "PI", separator: "-", startNumber: 1, docType: "PROFORMA_INVOICE" },
  { id: "delivery_chl", voucherType: "SALES", name: "Delivery Challan", prefix: "CHL", separator: "-", startNumber: 1, docType: "DELIVERY_CHALLAN" },
  { id: "self_rcm", voucherType: "SALES", name: "RCM Self-Invoice", prefix: "RCM", separator: "-", startNumber: 1, docType: "SELF_INVOICE" },
];

const DEFAULT_PURCHASE_SERIES: VoucherSeries[] = [
  { id: "pur_inv", voucherType: "PURCHASE", name: "Purchase Bill", prefix: "PUR", separator: "-", startNumber: 1, docType: "TAX_INVOICE", isDefault: true },
  { id: "pur_import", voucherType: "PURCHASE", name: "Import Purchase (Forex / BOE)", prefix: "IMP", separator: "-", startNumber: 1, docType: "TAX_INVOICE" },
  { id: "pur_rcm", voucherType: "PURCHASE", name: "RCM Self-Invoice", prefix: "PRCM", separator: "-", startNumber: 1, docType: "SELF_INVOICE" },
  { id: "pur_bos", voucherType: "PURCHASE", name: "Bill of Supply", prefix: "PBOS", separator: "-", startNumber: 1, docType: "BILL_OF_SUPPLY" },
];

const GST_STATE_NAMES: Record<string, string> = {
  ...Object.fromEntries(GST_STATE_CODES.map((s) => [s.code, s.name])),
  "96": "Foreign Country",
};

function formatInr(n: number) {
  return n.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function amountInIndianWords(num: number): string {
  const rounded = Math.round(Math.abs(num));
  if (rounded === 0) return "Zero Rupees Only";
  const ones = [
    "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
    "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
    "Seventeen", "Eighteen", "Nineteen",
  ];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const twoDigits = (n: number) =>
    n < 20 ? ones[n] : `${tens[Math.floor(n / 10)]}${n % 10 ? " " + ones[n % 10] : ""}`;
  const threeDigits = (n: number) =>
    n >= 100
      ? `${ones[Math.floor(n / 100)]} Hundred${n % 100 ? " " + twoDigits(n % 100) : ""}`
      : twoDigits(n);

  const crore = Math.floor(rounded / 10000000);
  const lakh = Math.floor((rounded % 10000000) / 100000);
  const thousand = Math.floor((rounded % 100000) / 1000);
  const rest = rounded % 1000;
  const parts: string[] = [];
  if (crore) parts.push(`${twoDigits(crore)} Crore`);
  if (lakh) parts.push(`${twoDigits(lakh)} Lakh`);
  if (thousand) parts.push(`${twoDigits(thousand)} Thousand`);
  if (rest) parts.push(threeDigits(rest));
  return `${parts.join(" ")} Rupees Only`;
}

const TALLY_MONTH_MAP: Record<string, number> = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11,
};

function parseSmartTallyDate(
  rawInput: string,
  refIso?: string
): { iso: string; display: string } | null {
  const clean = rawInput
    .trim()
    .replace(/^date[:\s]+/i, "")
    .replace(/,/g, " ")
    .replace(/\s+/g, " ");
  if (!clean) return null;

  const refDate =
    refIso && /^\d{4}-\d{2}-\d{2}$/.test(refIso)
      ? new Date(`${refIso}T00:00:00Z`)
      : new Date();
  const baseYear = Number.isNaN(refDate.getTime()) ? new Date().getUTCFullYear() : refDate.getUTCFullYear();
  const baseMonth = Number.isNaN(refDate.getTime()) ? new Date().getUTCMonth() : refDate.getUTCMonth();

  const buildValid = (y: number, mIdx: number, day: number) => {
    const fullYear = y < 100 ? 2000 + y : y;
    if (mIdx < 0 || mIdx > 11 || day < 1 || day > 31) return null;
    const d = new Date(Date.UTC(fullYear, mIdx, day));
    if (d.getUTCFullYear() !== fullYear || d.getUTCMonth() !== mIdx || d.getUTCDate() !== day) {
      return null;
    }
    const dd = String(day).padStart(2, "0");
    const mm = String(mIdx + 1).padStart(2, "0");
    return {
      iso: `${fullYear}-${mm}-${dd}`,
      display: `${dd}-${mm}-${fullYear}`,
    };
  };

  // YYYY-MM-DD
  const isoMatch = clean.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
  if (isoMatch) {
    return buildValid(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
  }

  // DD-MM-YYYY / DD-MM-YY
  const dmyFull = clean.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})$/);
  if (dmyFull) {
    return buildValid(Number(dmyFull[3]), Number(dmyFull[2]) - 1, Number(dmyFull[1]));
  }

  // DD-MM
  const dmOnly = clean.match(/^(\d{1,2})[-/.](\d{1,2})$/);
  if (dmOnly) {
    return buildValid(baseYear, Number(dmOnly[2]) - 1, Number(dmOnly[1]));
  }

  // "9 Jul 26", "12 OCT 26", "12 Oct 2026", "12-Nov-26", "12 December"
  const monthTextMatch = clean.match(/^(\d{1,2})[\s-]*([a-zA-Z]+)(?:[\s-]*(\d{2,4}))?$/);
  if (monthTextMatch) {
    const day = Number(monthTextMatch[1]);
    const monKey = monthTextMatch[2].toLowerCase();
    const monIdx =
      TALLY_MONTH_MAP[monKey] ??
      Object.entries(TALLY_MONTH_MAP).find(([k]) => k.startsWith(monKey) && monKey.length >= 3)?.[1];
    if (monIdx !== undefined) {
      const year = monthTextMatch[3] ? Number(monthTextMatch[3]) : baseYear;
      return buildValid(year, monIdx, day);
    }
  }

  // Compact DDMMYY (090726) or DDMMYYYY (09072026)
  const compactDigits = clean.match(/^(\d{2})(\d{2})(\d{2}|\d{4})$/);
  if (compactDigits) {
    return buildValid(Number(compactDigits[3]), Number(compactDigits[2]) - 1, Number(compactDigits[1]));
  }

  // Pure day e.g. "12" -> 12th of current working month/year
  if (/^\d{1,2}$/.test(clean)) {
    return buildValid(baseYear, baseMonth, Number(clean));
  }

  return null;
}

function computeNextSeriesVoucherNumber(
  prefix: string,
  vouchers: Array<{ entity_id?: string | null; voucher_number: string; voucher_type?: string | null; posting_date?: string | null }>,
  separator: "/" | "-" | "" = "-",
  startNumber = 1,
  voucherType?: string,
  entityId?: string
): string {
  const scoped = entityId
    ? vouchers.filter((v) => !v.entity_id || v.entity_id === entityId)
    : vouchers;
  return predictNextInvoiceSeriesNumber({
    vouchers: scoped,
    voucherType,
    preferredPrefix: prefix,
    separator,
    startNumber,
  }).nextNumber;
}

function addDaysToIso(iso: string, days: number) {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  dt.setDate(dt.getDate() + days);
  return dt.toISOString().slice(0, 10);
}

function makeEmptyItemRow(explicitId?: string): InvoiceItemRow {
  const rowId = explicitId || `row_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
  return {
    id: rowId,
    description: "",
    showExtraDesc: false,
    extraDescription: "",
    godown: "Main Location",
    godowns: [{ id: `gd_${rowId}`, godown: "Main Location", qty: "1", rate: "", unit: "pcs" }],
    hsnCode: "",
    hsnDescription: "",
    supplyType: "Goods",
    taxabilityType: "Taxable",
    natureOfTransaction: "System Inferred",
    salesLedgerId: "",
    taxLedgerId: "",
    qty: "1",
    unit: "pcs",
    altQty: "",
    altUnit: "",
    rateUnitCode: "pcs",
    altManualOverride: false,
    altSourceLabel: "",
    extraUnitValues: {},
    rate: "",
    discountPct: "0",
    useCustomTaxable: false,
    customTaxableValue: "",
    gstRate: "",
    cessRate: "0",
    isRcm: false,
  };
}

function isBlankItemRow(r: InvoiceItemRow): boolean {
  return (
    !r.description.trim() &&
    (Number(r.rate) || 0) === 0 &&
    !(r.extraDescription || "").trim()
  );
}

function pruneExtraBlankRows(list: InvoiceItemRow[]): InvoiceItemRow[] {
  const nonBlank = list.filter((r) => !isBlankItemRow(r));
  const firstBlank = list.find((r) => isBlankItemRow(r));
  if (nonBlank.length === 0) {
    return firstBlank ? [firstBlank] : list.slice(0, 1);
  }
  return firstBlank ? [...nonBlank, firstBlank] : nonBlank;
}

function resolveTallyImportLedgers(
  accounts: GlAccount[],
  fallbackMainId: string,
  fallbackGstId: string,
  fallbackDutyId: string
) {
  const byName = (rx: RegExp) => accounts.find((a) => rx.test(a.name.trim()));
  const importPurchase = byName(/^IMPORT\s*PURCHASE$/i) || byName(/IMPORT\s*PURCHASE/i);
  const purchaseAccId = importPurchase?.id || fallbackMainId;
  const bcdAccId = (byName(/^BCD$/i) || byName(/\bBCD\b/i))?.id || fallbackDutyId;
  const swsAccId = byName(/\bSWS\b/i)?.id || fallbackDutyId;
  const healthAccId =
    byName(/CUS\s*HEALTH|CAIDC|CUSTOM\s*DUTY\s*CHARGE/i)?.id || fallbackDutyId;
  const fineAccId =
    accounts.find((a) => /^fine$/i.test(a.name.trim()) || /custom fine/i.test(a.sub_group || ""))
      ?.id || fallbackDutyId;
  const dutyPayableAccId =
    (byName(/^DUTY\s*PAYABLE$/i) || byName(/DUTY\s*PAYABLE/i) || byName(/ICE\s*GATE\s*CUSTOM\s*DUTY/i))?.id || fallbackDutyId;

  const findInputIgstId = (rate: number) =>
    pickBestTaxLedgerId({
      accounts,
      isSales: false,
      isImport: true,
      isInterState: true,
      head: "IGST",
      rate,
    }) || fallbackGstId;

  return {
    purchaseAccId,
    bcdAccId,
    swsAccId,
    healthAccId,
    fineAccId,
    dutyPayableAccId,
    findInputIgstId,
  };
}

function buildTallyXmlCustomsDutyLegs(params: {
  accounts: GlAccount[];
  fallbackMainId: string;
  fallbackGstId: string;
  fallbackDutyId: string;
  bcdAmt: number;
  swsAmt: number;
  caidcAmt: number;
  fineAmt: number;
  igstSlabs: Array<{ gstRate: number; igstAmount: number }>;
  boeLabel: string;
}) {
  const { accounts, fallbackMainId, fallbackGstId, fallbackDutyId, bcdAmt, swsAmt, caidcAmt, fineAmt, igstSlabs, boeLabel } = params;
  const led = resolveTallyImportLedgers(accounts, fallbackMainId, fallbackGstId, fallbackDutyId);
  const out: Array<{
    accountId: string;
    debit: number;
    credit: number;
    hsnCode: string;
    gstRate: number;
    isRcm: boolean;
    itemDescription: string;
    description: string;
  }> = [];

  if (bcdAmt > 0) {
    out.push({
      accountId: led.bcdAccId,
      debit: Number(bcdAmt.toFixed(2)),
      credit: 0,
      hsnCode: "",
      gstRate: 0,
      isRcm: false,
      itemDescription: "BCD",
      description: `Basic Customs Duty (BCD)${boeLabel}`,
    });
  }
  if (swsAmt > 0) {
    out.push({
      accountId: led.swsAccId,
      debit: Number(swsAmt.toFixed(2)),
      credit: 0,
      hsnCode: "",
      gstRate: 0,
      isRcm: false,
      itemDescription: "SWS 10% NEW",
      description: `Social Welfare Surcharge (SWS)${boeLabel}`,
    });
  }
  if (caidcAmt > 0) {
    out.push({
      accountId: led.healthAccId,
      debit: Number(caidcAmt.toFixed(2)),
      credit: 0,
      hsnCode: "",
      gstRate: 0,
      isRcm: false,
      itemDescription: "CUS HEALTH / CAIDC",
      description: `Customs AIDC / Health Cess${boeLabel}`,
    });
  }
  if (fineAmt > 0) {
    out.push({
      accountId: led.fineAccId,
      debit: Number(fineAmt.toFixed(2)),
      credit: 0,
      hsnCode: "",
      gstRate: 0,
      isRcm: false,
      itemDescription: "Fine",
      description: `Customs Fine / Interest / Penalty${boeLabel}`,
    });
  }
  let igstSum = 0;
  for (const s of igstSlabs) {
    if (s.igstAmount <= 0) continue;
    const amt = Number(s.igstAmount.toFixed(2));
    igstSum += amt;
    out.push({
      accountId: led.findInputIgstId(s.gstRate),
      debit: amt,
      credit: 0,
      hsnCode: "",
      gstRate: s.gstRate,
      isRcm: false,
      itemDescription: `INPUT IGST ${s.gstRate}%`,
      description: `Import BOE Input IGST @ ${s.gstRate}% (GSTR-2B 4A(1))${boeLabel}`,
    });
  }
  const totalDutyPayable = Number((bcdAmt + swsAmt + caidcAmt + fineAmt + igstSum).toFixed(2));
  if (totalDutyPayable > 0) {
    out.push({
      accountId: led.dutyPayableAccId,
      debit: 0,
      credit: totalDutyPayable,
      hsnCode: "",
      gstRate: 0,
      isRcm: false,
      itemDescription: "DUTY PAYABLE",
      description: `Customs Duty Payable (ICEGATE Challan)${boeLabel}`,
    });
  }
  return { purchaseAccId: led.purchaseAccId, dutyLines: out, totalDutyPayable };
}

interface VoucherInventoryLineInput {
  id?: string;
  voucher_id?: string;
  item_id?: string | null;
  accounting_ledger_id?: string | null;
  item_name: string;
  godown_name: string;
  hsn_code: string;
  gst_rate: string | number;
  qty: string | number;
  billed_qty?: string | number;
  unit_code: string;
  alt_qty?: string | number;
  alt_unit_code?: string;
  rate: string | number;
  rate_unit_code?: string;
  discount_pct?: string | number;
  taxable_amount?: string | number;
  assessable_value?: string | number | null;
  forex_amount?: string | number;
  currency_code?: string;
  exchange_rate?: string | number;
}

interface SalesInvoiceStudioProps {
  tenantId: string;
  entities: Entity[];
  selectedEntityId: string;
  onSelectEntityId: (id: string) => void;
  voucherType: "SALES" | "PURCHASE" | "JOURNAL" | "MANUFACTURING";
  onSwitchVoucherType: (
    next: "SALES" | "PURCHASE" | "BANK" | "JOURNAL" | "EXPENSE" | "INTER_BRANCH" | "PAYROLL" | "MANUFACTURING"
  ) => void;
  accounts: GlAccount[];
  trialBalance?: Array<{ accountId: string; netBalance: number }>;
  parties: PartyProfile[];
  inventoryItems: InventoryItem[];
  allVouchers?: Voucher[];
  allJournalLines?: Array<{
    id?: string;
    account_id?: string;
    voucher_id: string;
    debit: string;
    credit: string;
    item_description: string | null;
    description: string;
    currency_code?: string | null;
  }>;
  allInventoryLines?: VoucherInventoryLineInput[];
  lastPostedVoucher: Voucher | null;
  alteringVoucher?: Voucher | null;
  alteringLines?: Array<{
    id: string;
    account_id: string;
    debit: string;
    credit: string;
    hsn_code: string | null;
    gst_rate: string | null;
    is_rcm: boolean;
    is_party_ledger?: boolean;
    item_description: string | null;
    description: string;
    currency_code?: string | null;
  }>;
  alteringInventoryLines?: VoucherInventoryLineInput[];
  onCancelAlter?: () => void;
  onStepBack?: () => void;
  onOpenVoucherById?: (voucherId: string) => void;
  onViewLedger?: (accountId: string, name: string) => void;
  onViewPartyLedger?: (partyName: string, accountId?: string) => void;
  pendingContainerBundle?: {
    token: number;
    draft: ContainerBundleDraft;
    itemMappings: SemanticItemMappingResult[];
    files: File[];
    masterAutoMap?: boolean;
  } | null;
  initialMultiQueueToken?: number;
  onConsumePendingBundle?: () => void;
  onReloadWorkspace: () => Promise<void>;
  onStatus: (msg: string) => void;
  onError: (msg: string | null) => void;
}

function sanitizeUnitLabel(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[\u0000-\u001F\u007F]+/g, "")
    .replace(/\bnot applicable\b/gi, "")
    .trim()
    .toUpperCase();
}

function getItemAltUnitLabel(it: { extra_units?: string | null; unit?: string | null }): string {
  try {
    const arr = JSON.parse(it.extra_units || "[]");
    if (Array.isArray(arr)) {
      const baseClean = sanitizeUnitLabel(it.unit);
      const first = arr
        .map((u) => sanitizeUnitLabel(u))
        .find((u) => u && u !== baseClean && !/^(NONE|NOT\s*APPLICABLE|N\/?A|NIL|-)$/i.test(u));
      if (first) return first;
    }
  } catch {
    // ignore malformed json
  }
  return "";
}

interface InventoryItemLiveMetrics {
  avg_sale_rate?: number;
  last_sale_rate?: number;
  avg_purchase_rate?: number;
  last_purchase_price?: number;
  last_purchase_date?: string;
  last_purchase_cost?: number;
  last_inward_date?: string;
  alt_qty_on_hand?: number;
  alt_unit_code_live?: string;
}

export function SalesInvoiceStudio({
  tenantId,
  entities,
  selectedEntityId,
  onSelectEntityId,
  voucherType,
  onSwitchVoucherType,
  accounts,
  trialBalance = [],
  parties,
  inventoryItems: propInventoryItems,
  allVouchers = [],
  allJournalLines = [],
  allInventoryLines = [],
  lastPostedVoucher,
  alteringVoucher = null,
  alteringLines = [],
  alteringInventoryLines = [],
  onCancelAlter,
  onStepBack,
  onOpenVoucherById,
  onViewLedger,
  onViewPartyLedger,
  pendingContainerBundle = null,
  initialMultiQueueToken = 0,
  onConsumePendingBundle,
  onReloadWorkspace,
  onStatus,
  onError,
}: SalesInvoiceStudioProps) {
  const [remoteSearchItems, setRemoteSearchItems] = useState<InventoryItem[]>([]);
  const [itemMetricsById, setItemMetricsById] = useState<Record<string, InventoryItemLiveMetrics>>({});
  const enrichedScopeKeyRef = useRef<string>("");
  const enrichedAttemptedIdsRef = useRef<Set<string>>(new Set());
  const [safeSearchInStockOnly, setSafeSearchInStockOnly] = useState<boolean>(voucherType === "SALES");
  const [isRightPanelFocused, setIsRightPanelFocused] = useState(false);
  const [rightPanelTopOffset, setRightPanelTopOffset] = useState(116);
  const [rightPanelHeightPx, setRightPanelHeightPx] = useState(560);
  const [isLgViewport, setIsLgViewport] = useState(true);
  const rightPanelAsideRef = useRef<HTMLElement | null>(null);
  const inventoryItems = useMemo(() => {
    if (remoteSearchItems.length === 0) return propInventoryItems;
    const seen = new Set(propInventoryItems.map((it) => it.id));
    return [...propInventoryItems, ...remoteSearchItems.filter((it) => !seen.has(it.id))];
  }, [propInventoryItems, remoteSearchItems]);
  const trialBalanceMap = useMemo(() => {
    const m = new Map<string, number>();
    for (const row of trialBalance) {
      m.set(row.accountId, Number(row.netBalance || 0));
    }
    return m;
  }, [trialBalance]);
  const isJournal = voucherType === "JOURNAL";
  const isStockJournal = voucherType === "MANUFACTURING";
  const isSales = voucherType === "SALES";

  const currentEntity = useMemo(
    () => entities.find((e) => e.id === selectedEntityId) ?? entities[0] ?? null,
    [entities, selectedEntityId]
  );
  const features = useMemo(() => parseEntityFeatures(currentEntity?.feature_flags), [currentEntity]);
  const isGstActive = Boolean(currentEntity?.is_gst_registered);
  const primaryCurrency: CurrencySpec = features.primaryCurrency ?? DEFAULT_PRIMARY_CURRENCY;

  // Multi-Currency Master (always seeded on Sales & Purchase so Double Currency is 1 click away)
  const [secondaryCurrencies, setSecondaryCurrencies] = useState<SecondaryCurrencySpec[]>(() => [
    { id: "cur_usd", code: "USD", symbol: "$", name: "US Dollar", rateToPrimary: "85.50" },
    { id: "cur_eur", code: "EUR", symbol: "€", name: "Euro", rateToPrimary: "92.00" },
    { id: "cur_gbp", code: "GBP", symbol: "£", name: "British Pound", rateToPrimary: "108.00" },
    { id: "cur_cny", code: "CNY", symbol: "¥", name: "Chinese Yuan / RMB", rateToPrimary: "11.80" },
    { id: "cur_aed", code: "AED", symbol: "د.إ", name: "UAE Dirham", rateToPrimary: "23.28" },
  ]);
  const [activeCurrencyCode, setActiveCurrencyCode] = useState<string>(primaryCurrency.code);
  const [invoiceExchangeRate, setInvoiceExchangeRate] = useState<string>("1");
  const [manualFxOverride, setManualFxOverride] = useState(false);
  const [as11RateMeta, setAs11RateMeta] = useState<{
    rate: number;
    effectiveRateDate: string;
    source: string;
    loading?: boolean;
  } | null>(null);
  const [showCurrencyModal, setShowCurrencyModal] = useState(false);
  const [showBoeCalculator, setShowBoeCalculator] = useState(false);
  const [showPinDistBox, setShowPinDistBox] = useState(false);
  const [newSecCurCode, setNewSecCurCode] = useState("USD");
  const [newSecCurSymbol, setNewSecCurSymbol] = useState("$");
  const [newSecCurName, setNewSecCurName] = useState("US Dollar");
  const [newSecCurRate, setNewSecCurRate] = useState("85.50");
  const [editPrimaryCurCode, setEditPrimaryCurCode] = useState(primaryCurrency.code);
  const [editPrimaryCurSymbol, setEditPrimaryCurSymbol] = useState(primaryCurrency.symbol);
  const [editPrimaryCurName, setEditPrimaryCurName] = useState(primaryCurrency.name);

  // Import / Export, AS-2 Customs Bill of Entry (BOE) & Custom Duty
  const [enableImportExport, setEnableImportExport] = useState(() => Boolean(features.importExport));
  const [boeNumber, setBoeNumber] = useState("");
  const [boePortCode, setBoePortCode] = useState("");
  const [importArchiveId, setImportArchiveId] = useState<string | null>(null);
  const [lastImportVectorMeta, setLastImportVectorMeta] = useState<{ model: string; dims: number } | null>(null);
  const [boeCbicRate, setBoeCbicRate] = useState("85.50");
  const [boeFreightInsInr, setBoeFreightInsInr] = useState("0");
  const [boeBcdPct, setBoeBcdPct] = useState("10");
  const [boeSwsPct] = useState("10");
  const [boeIgstPct, setBoeIgstPct] = useState("18");
  const [applyAs2BoeLoading, setApplyAs2BoeLoading] = useState(false);
  const [boeDutySeparateMode, setBoeDutySeparateMode] = useState(false);
  const [boeBcdInr, setBoeBcdInr] = useState("");
  const [boeSwsInr, setBoeSwsInr] = useState("");
  const [boeCaidcInr, setBoeCaidcInr] = useState("");
  const [boeFineInr, setBoeFineInr] = useState("");
  const [boeExplicitIgstInr, setBoeExplicitIgstInr] = useState("");
  const [boeChallanNo, setBoeChallanNo] = useState("");
  const [exportTaxMode, setExportTaxMode] = useState<"LUT_ZERO" | "WITH_IGST">("LUT_ZERO");
  const [shippingBillNo, setShippingBillNo] = useState("");
  const [customsDateTime, setCustomsDateTime] = useState(() => {
    const ist = new Date(Date.now() + 330 * 60_000);
    const pad = (n: number) => String(n).padStart(2, "0");
    return `${ist.getUTCFullYear()}-${pad(ist.getUTCMonth() + 1)}-${pad(ist.getUTCDate())}T${pad(ist.getUTCHours())}:${pad(ist.getUTCMinutes())}`;
  });
  const [customDutyLedgerId, setCustomDutyLedgerId] = useState("");
  const [newItemCustomsEnabled, setNewItemCustomsEnabled] = useState(false);

  // Easy Multi-Format Container PDF (BOE + Invoice + Packing List) & Sheet Importer Modal
  const [showSheetImportModal, setShowSheetImportModal] = useState(false);
  const [showMultiQueue, setShowMultiQueue] = useState(false);
  useEffect(() => {
    if (initialMultiQueueToken > 0) {
      const id = setTimeout(() => setShowMultiQueue(true), 0);
      return () => clearTimeout(id);
    }
  }, [initialMultiQueueToken]);
  const [multiQueue, setMultiQueue] = useState<QueuedParsedVoucher[]>([]);
  const [multiQueueNotes, setMultiQueueNotes] = useState<string[]>([]);
  const [sheetBusy, setSheetBusy] = useState(false);
  const [sheetFileName, setSheetFileName] = useState("");
  const [sheetPasteText, setSheetPasteText] = useState("");
  const [sheetMetaNames, setSheetMetaNames] = useState<string[]>([]);
  const [sheetDrafts, setSheetDrafts] = useState<ContainerBundleDraft[]>([]);
  const [containerFilesSummary, setContainerFilesSummary] = useState<
    Array<{ fileName: string; role: string; sizeBytes: number; summary: string }>
  >([]);
  const [containerMissingSignals, setContainerMissingSignals] = useState<string[]>([]);
  const [containerStagedFiles, setContainerStagedFiles] = useState<File[]>([]);
  const [containerAutoAttach, setContainerAutoAttach] = useState(true);
  const [containerDutyMode, setContainerDutyMode] = useState<"TALLY_XML_SEPARATE" | "AS2_CAPITALIZED">("TALLY_XML_SEPARATE");
  const [containerMasterAutoMap, setContainerMasterAutoMap] = useState(true);
  const [containerItemMappings, setContainerItemMappings] = useState<SemanticItemMappingResult[]>([]);
  const [containerMappingChoices, setContainerMappingChoices] = useState<
    Record<number, { masterItemId: string | null; itemName: string; remember: boolean }>
  >({});
  const [containerTallyBlueprint, setContainerTallyBlueprint] = useState<{
    supplierCreditInr: number;
    importPurchaseDebitInr: number;
    bcdDebitInr: number;
    swsDebitInr: number;
    otherDutyDebitInr: number;
    fineDebitInr: number;
    igstBreakdownByRate: Array<{ gstRate: number; igstAmount: number }>;
    dutyPayableCreditInr: number;
  } | null>(null);

  // Auto-seed Multi-Currency (USD, EUR, GBP, CNY, AED) on Purchase & Import/Export contexts
  useEffect(() => {
    if (enableImportExport || features.importExport || !isSales) {
      queueMicrotask(() => {
        setSecondaryCurrencies((prev) => {
          const defaults: SecondaryCurrencySpec[] = [
            { id: "cur_usd", code: "USD", symbol: "$", name: "US Dollar", rateToPrimary: "85.50" },
            { id: "cur_eur", code: "EUR", symbol: "€", name: "Euro", rateToPrimary: "92.00" },
            { id: "cur_gbp", code: "GBP", symbol: "£", name: "British Pound", rateToPrimary: "108.00" },
            { id: "cur_cny", code: "CNY", symbol: "¥", name: "Chinese Yuan / RMB", rateToPrimary: "11.80" },
            { id: "cur_aed", code: "AED", symbol: "د.إ", name: "UAE Dirham", rateToPrimary: "23.28" },
          ];
          if (prev.length === 0) return defaults;
          const have = new Set(prev.map((c) => c.code.toUpperCase()));
          const missing = defaults.filter((d) => !have.has(d.code));
          return missing.length > 0 ? [...prev, ...missing] : prev;
        });
      });
    }
  }, [enableImportExport, features.importExport, isSales]);

  const activeCurrency = useMemo(() => {
    const foundSec = secondaryCurrencies.find((c) => c.code === activeCurrencyCode);
    if (foundSec) {
      return {
        code: foundSec.code,
        symbol: foundSec.symbol,
        name: foundSec.name,
        isSecondary: true,
        rateToPrimary: Number(invoiceExchangeRate) || Number(foundSec.rateToPrimary) || 1,
      };
    }
    return {
      code: primaryCurrency.code,
      symbol: primaryCurrency.symbol,
      name: primaryCurrency.name,
      isSecondary: false,
      rateToPrimary: 1,
    };
  }, [secondaryCurrencies, activeCurrencyCode, invoiceExchangeRate, primaryCurrency]);

  // Format, Signature & Scanned Document ML Auto-Fill
  const [invoiceFormat, setInvoiceFormat] = useState<InvoiceFormatId>(
    () => features.invoiceFormatConfig?.defaultTemplateId || "modern"
  );
  const [showFormatSigModal, setShowFormatSigModal] = useState(false);
  const [sigDataUrl, setSigDataUrl] = useState<string>(() => features.signatureDataUrl || "");
  const [fmtShowHsnSummary, setFmtShowHsnSummary] = useState<boolean>(
    () => features.invoiceFormatConfig?.showHsnSummary !== false
  );
  const [fmtShowBankDetails, setFmtShowBankDetails] = useState<boolean>(
    () => features.invoiceFormatConfig?.showBankDetails !== false
  );
  const [fmtShowSignature, setFmtShowSignature] = useState<boolean>(
    () => features.invoiceFormatConfig?.showSignature !== false
  );
  const [fmtHeaderSubTitle, setFmtHeaderSubTitle] = useState<string>(
    () => features.invoiceFormatConfig?.headerSubTitle || ""
  );
  const [fmtFooterDeclaration, setFmtFooterDeclaration] = useState<string>(
    () =>
      features.invoiceFormatConfig?.footerDeclaration ||
      "We declare that this invoice shows the actual price of the goods/services described and that all particulars are true and correct."
  );
  const [customTemplates, setCustomTemplates] = useState<CustomInvoiceTemplateConfig[]>(
    () => features.customInvoiceTemplates || []
  );
  const [designerTab, setDesignerTab] = useState<"GALLERY" | "BUILDER">("GALLERY");
  const [galleryIndustryFilter, setGalleryIndustryFilter] = useState<string>("ALL");
  const [builderName, setBuilderName] = useState("My Custom Business Bill");
  const [builderLayout, setBuilderLayout] = useState<CustomInvoiceTemplateConfig["layoutStyle"]>("banner");
  const [builderAccentHex, setBuilderAccentHex] = useState("#4c3cce");
  const [builderDarkHex, setBuilderDarkHex] = useState("#1e1b4b");
  const [scanDocBusy, setScanDocBusy] = useState(false);
  const [scanDocResult, setScanDocResult] = useState<{
    fileName: string;
    parserMode: string;
    detectedFormat: string;
    visionNote?: string;
    itemsCount: number;
    billKind?: "SERVICE_BILL" | "GOODS_BILL";
    serviceReason?: string;
    auditIssues?: Array<{ code: string; severity: "ERROR" | "WARN" | "INFO"; message: string }>;
  } | null>(null);
  const [serviceJvMode, setServiceJvMode] = useState(false);
  const [serviceDetectionReason, setServiceDetectionReason] = useState("");
  const [serviceFromDate, setServiceFromDate] = useState("");
  const [serviceToDate, setServiceToDate] = useState("");

  useEffect(() => {
    queueMicrotask(() => {
      setSigDataUrl(features.signatureDataUrl || "");
      if (features.invoiceFormatConfig?.defaultTemplateId) {
        setInvoiceFormat(features.invoiceFormatConfig.defaultTemplateId);
      }
      setFmtShowHsnSummary(features.invoiceFormatConfig?.showHsnSummary !== false);
      setFmtShowBankDetails(features.invoiceFormatConfig?.showBankDetails !== false);
      setFmtShowSignature(features.invoiceFormatConfig?.showSignature !== false);
      setFmtHeaderSubTitle(features.invoiceFormatConfig?.headerSubTitle || "");
      if (features.invoiceFormatConfig?.footerDeclaration) {
        setFmtFooterDeclaration(features.invoiceFormatConfig.footerDeclaration);
      }
      setCustomTemplates(features.customInvoiceTemplates || []);
    });
  }, [currentEntity?.id, features]);
  const [configuredSeries, setConfiguredSeries] = useState<VoucherSeries[]>([]);
  const seriesStorageKey = `erp_voucher_series_${currentEntity?.id || "default"}`;

  useEffect(() => {
    const fromEntity = Array.isArray(features.voucherSeries) ? features.voucherSeries : [];
    let fromLocal: VoucherSeries[] = [];
    try {
      const raw = typeof window !== "undefined" ? window.localStorage.getItem(seriesStorageKey) : null;
      if (raw) fromLocal = JSON.parse(raw) as VoucherSeries[];
    } catch {
      fromLocal = [];
    }
    const merged = fromEntity.length > 0 ? fromEntity : fromLocal;
    queueMicrotask(() => setConfiguredSeries(merged));
  }, [currentEntity?.id, features.voucherSeries, seriesStorageKey]);

  const orderPipelineOn = isOrderPipelineEnabled(features);
  const seriesOptions = useMemo(() => {
    const pipelineSalesExtras: VoucherSeries[] = orderPipelineOn
      ? [{ id: "sales_ord", voucherType: "SALES", name: "Sales Order (SO — Optional)", prefix: "SO", separator: "-", startNumber: 1, docType: "SALES_ORDER" }]
      : [];
    const pipelinePurchaseExtras: VoucherSeries[] = orderPipelineOn
      ? [
          { id: "pur_req", voucherType: "PURCHASE", name: "Purchase Requirement (PR — Optional)", prefix: "PR", separator: "-", startNumber: 1, docType: "PURCHASE_REQUIREMENT" },
          { id: "pur_ord", voucherType: "PURCHASE", name: "Purchase Order (PO — Optional)", prefix: "PO", separator: "-", startNumber: 1, docType: "PURCHASE_ORDER" },
        ]
      : [];
    const base = isSales
      ? [...DEFAULT_SALES_SERIES, ...pipelineSalesExtras]
      : [...DEFAULT_PURCHASE_SERIES, ...pipelinePurchaseExtras];
    const modeKey = isSales ? "SALES" : "PURCHASE";
    const overrides = new Map(
      configuredSeries
        .filter((c) => !c.voucherType || c.voucherType === modeKey)
        .map((c) => [c.id, c])
    );
    const mergedBuiltIns = base.map((b) => (overrides.has(b.id) ? { ...b, ...overrides.get(b.id)! } : b));
    const extras = configuredSeries.filter(
      (c) => (!c.voucherType || c.voucherType === modeKey) && !base.some((b) => b.id === c.id)
    );
    return [...mergedBuiltIns, ...extras];
  }, [isSales, configuredSeries, orderPipelineOn]);

  const defaultSeriesIdForMode = useMemo(() => {
    const explicitDef = seriesOptions.find((s) => s.isDefault);
    return explicitDef?.id ?? (isSales ? "tax_inv" : "pur_inv");
  }, [seriesOptions, isSales]);

  const [selectedSeriesId, setSelectedSeriesId] = useState<string>(isSales ? "tax_inv" : "pur_inv");
  const activeSeries = useMemo(
    () => seriesOptions.find((s) => s.id === selectedSeriesId) ?? seriesOptions.find((s) => s.isDefault) ?? seriesOptions[0],
    [seriesOptions, selectedSeriesId]
  );

  const currentOrderStage: OrderPipelineStage = useMemo(() => {
    if (isSales) {
      if (activeSeries?.docType === "PROFORMA_INVOICE" || activeSeries?.id === "proforma_inv") return "PROFORMA_INVOICE";
      if (activeSeries?.docType === "SALES_ORDER" || activeSeries?.id === "sales_ord") return "SALES_ORDER";
      return "SALES_INVOICE";
    }
    if (activeSeries?.docType === "PURCHASE_REQUIREMENT" || activeSeries?.id === "pur_req") return "PURCHASE_REQUIREMENT";
    if (activeSeries?.docType === "PURCHASE_ORDER" || activeSeries?.id === "pur_ord") return "PURCHASE_ORDER";
    return "PURCHASE_BILL";
  }, [isSales, activeSeries]);

  const upstreamOrderCandidates = useMemo(
    () =>
      orderPipelineOn
        ? getUpstreamCandidates(allVouchers, currentOrderStage, currentEntity?.id)
        : [],
    [orderPipelineOn, allVouchers, currentOrderStage, currentEntity?.id]
  );
  const [selectedUpstreamOrderId, setSelectedUpstreamOrderId] = useState("");

  async function handleApplyUpstreamOrder(voucherId: string) {
    setSelectedUpstreamOrderId(voucherId);
    if (!voucherId || !tenantId) return;
    setBusy(true);
    onError(null);
    try {
      const res = await fetch(
        `/api/accounting/vouchers?tenantId=${encodeURIComponent(tenantId)}&voucherId=${encodeURIComponent(voucherId)}`,
        { cache: "no-store" }
      );
      const json = await res.json();
      if (!res.ok || !json?.voucher) {
        throw new Error(json?.error || "Could not load upstream order document");
      }
      const src = json.voucher as Voucher;
      const srcInvLines = Array.isArray(json.inventoryLines)
        ? (json.inventoryLines as Array<Record<string, unknown>>)
        : [];

      if (src.party_name) {
        setPartyName(src.party_name);
        setPartyQuery(src.party_name);
        const matchParty = parties.find((p) => p.name.trim().toLowerCase() === src.party_name.trim().toLowerCase());
        if (matchParty) {
          setSelectedPartyId(matchParty.id);
          if (matchParty.gstin) setPartyGstin(matchParty.gstin);
          if (matchParty.state) setBuyerState(matchParty.state);
        }
      }
      if (src.party_gstin) setPartyGstin(src.party_gstin);
      if (src.place_of_supply) setBuyerState(src.place_of_supply);
      if (Number(src.payment_terms_days || 0) > 0) setPaymentTermsDays(String(src.payment_terms_days));
      setReferenceNo(`${src.voucher_number}`);
      setNarration(
        `Converted from ${src.voucher_sub_type || src.voucher_type} #${src.voucher_number} (${src.posting_date})`
      );
      if (srcInvLines.length > 0) {
        setRows(
          srcInvLines.map((il, idx) => ({
            ...makeEmptyItemRow(`ord_${Date.now()}_${idx}`),
            description: String(il.item_name || il.itemName || ""),
            qty: String(Number(il.qty ?? il.billed_qty ?? 1) || 1),
            unit: String(il.unit_code || il.unitCode || "PCS"),
            rate: String(Number(il.rate ?? 0) || 0),
            discountPct: String(Number(il.discount_pct ?? 0) || 0),
            hsnCode: String(il.hsn_code || il.hsnCode || ""),
            gstRate: String(Number(il.gst_rate ?? 18)),
            salesLedgerId: String(il.accounting_ledger_id || ""),
          }))
        );
      }
      onStatus(`Auto-filled from ${src.voucher_number} (${srcInvLines.length} item${srcInvLines.length === 1 ? "" : "s"}). Review & Save as ${ORDER_PIPELINE_SPECS[currentOrderStage].label}.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to load upstream document");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (alteringVoucher || pendingContainerBundle) return;
    queueMicrotask(() => {
      if (!seriesOptions.some((s) => s.id === selectedSeriesId)) {
        setSelectedSeriesId(defaultSeriesIdForMode);
      }
      // Keep Rupee (INR) as default when switching voucher type on a fresh entry
      setActiveCurrencyCode(primaryCurrency.code);
      setInvoiceExchangeRate("1");
      setManualFxOverride(false);
      setAs11RateMeta(null);
    });
  }, [isSales, defaultSeriesIdForMode, alteringVoucher, primaryCurrency.code]); // eslint-disable-line react-hooks/exhaustive-deps

  // Header fields (Auto-populated continuous series & Smart Tally Date)
  const invoiceFormRef = useRef<HTMLDivElement | null>(null);
  const [voucherNoCustomized, setVoucherNoCustomized] = useState(false);
  const [showOtherBillDetails, setShowOtherBillDetails] = useState(false);
  const [showPackingModal, setShowPackingModal] = useState(false);
  const [packingList, setPackingList] = useState<PackingListData>(() =>
    makeEmptyPackingList(isSales ? "DISPATCH" : "RECEIVE")
  );
  const [customVoucherNo, setCustomVoucherNo] = useState(() =>
    computeNextSeriesVoucherNumber(isSales ? "INV" : "PUR", allVouchers, "-", 1, voucherType, currentEntity?.id || selectedEntityId)
  );
  const [supplierInvoiceNo, setSupplierInvoiceNo] = useState(() =>
    isSales ? "" : computeNextSeriesVoucherNumber("PUR", allVouchers, "-", 1, voucherType, currentEntity?.id || selectedEntityId)
  );
  const [supplierBillNoCustomized, setSupplierBillNoCustomized] = useState(false);
  const [suggestedPartyBillNo, setSuggestedPartyBillNo] = useState<string | null>(null);
  const [showEffectivePopover, setShowEffectivePopover] = useState(false);
  const [postingDate, setPostingDate] = useState(() =>
    new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
  );
  const [manualDateText, setManualDateText] = useState(() => {
    const iso = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const [y, m, d] = iso.split("-");
    return `${d}-${m}-${y}`;
  });

  async function fetchAs11SpotRate(curCode: string, txDate: string, forceApply = false) {
    const code = (curCode || "").trim().toUpperCase();
    if (!code || code === primaryCurrency.code) {
      setAs11RateMeta(null);
      return;
    }
    setAs11RateMeta((prev) => ({
      rate: prev?.rate || Number(invoiceExchangeRate) || 85.5,
      effectiveRateDate: txDate,
      source: prev?.source || "Fetching AS-11 Spot Rate...",
      loading: true,
    }));
    try {
      const qs = new URLSearchParams({
        from: code,
        to: primaryCurrency.code,
        date: txDate,
        tenantId,
      });
      const res = await fetch(`/api/forex/as11-rate?${qs.toString()}`, { cache: "no-store" });
      if (!res.ok) return;
      const json = (await res.json()) as {
        ok?: boolean;
        rate?: number;
        effectiveRateDate?: string;
        source?: string;
      };
      if (json.ok && Number(json.rate) > 0) {
        const rateStr = String(Number(json.rate));
        if (forceApply || !manualFxOverride) {
          setInvoiceExchangeRate(rateStr);
          setBoeCbicRate(rateStr);
        }
        setAs11RateMeta({
          rate: Number(json.rate),
          effectiveRateDate: json.effectiveRateDate || txDate,
          source: json.source || "AS-11 Transaction Date Spot Rate",
          loading: false,
        });
      }
    } catch {
      setAs11RateMeta((prev) => (prev ? { ...prev, loading: false } : null));
    }
  }

  function applyCurrencySelection(code: string, targetDate = postingDate) {
    const upper = (code || primaryCurrency.code).trim().toUpperCase();
    setActiveCurrencyCode(upper);
    setManualFxOverride(false);
    if (upper === primaryCurrency.code) {
      setInvoiceExchangeRate("1");
      setAs11RateMeta(null);
      return;
    }
    const sec = secondaryCurrencies.find((c) => c.code === upper);
    const seedRate = sec?.rateToPrimary || "85.50";
    setInvoiceExchangeRate(seedRate);
    setBoeCbicRate(seedRate);
    void fetchAs11SpotRate(upper, targetDate, true);
  }

  async function persistConfiguredSeries(nextSeriesList: VoucherSeries[]) {
    setConfiguredSeries(nextSeriesList);
    try {
      if (typeof window !== "undefined") {
        window.localStorage.setItem(seriesStorageKey, JSON.stringify(nextSeriesList));
      }
    } catch {
      // ignore storage quota errors
    }
    if (!currentEntity) return;
    try {
      await fetch("/api/accounting/entities", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: currentEntity.id,
          featureFlags: {
            voucherSeries: nextSeriesList as ConfiguredVoucherSeriesSpec[],
          },
        }),
      });
      await onReloadWorkspace();
    } catch {
      // localStorage already updated cleanly
    }
  }

  function syncDateFromIso(iso: string) {
    setPostingDate(iso);
    const parts = iso.split("-");
    if (parts.length === 3) setManualDateText(`${parts[2]}-${parts[1]}-${parts[0]}`);
    if (!supplierDateCustomized) syncSupplierDateFromIso(iso);
    if (!effectiveDateCustomized) syncEffectiveDateFromIso(iso);
    if (activeCurrencyCode !== primaryCurrency.code && !alteringVoucher && !manualFxOverride) {
      void fetchAs11SpotRate(activeCurrencyCode, iso, true);
    }
  }
  function handleManualDateChange(val: string) {
    setManualDateText(val);
    if (val.trim().length >= 3) {
      const parsed = parseSmartTallyDate(val, postingDate);
      if (parsed) {
        setPostingDate(parsed.iso);
        if (!supplierDateCustomized) syncSupplierDateFromIso(parsed.iso);
        if (!effectiveDateCustomized) syncEffectiveDateFromIso(parsed.iso);
      }
    }
  }
  function commitSmartDate() {
    const parsed = parseSmartTallyDate(manualDateText, postingDate);
    if (parsed) {
      setPostingDate(parsed.iso);
      setManualDateText(parsed.display);
      if (!supplierDateCustomized) syncSupplierDateFromIso(parsed.iso);
      if (!effectiveDateCustomized) syncEffectiveDateFromIso(parsed.iso);
      if (activeCurrencyCode !== primaryCurrency.code && !alteringVoucher && !manualFxOverride) {
        void fetchAs11SpotRate(activeCurrencyCode, parsed.iso, true);
      }
    } else {
      syncDateFromIso(postingDate);
    }
  }
  function handleSelectSeries(nextId: string) {
    setSelectedSeriesId(nextId);
    if (nextId === "pur_import" || nextId === "export_sez") {
      setEnableImportExport(true);
      setSupplyMode("INTER");
      setGstTaxLedgerId("");
      // Keep INR as the default currency unless multi-currency is explicitly selected
    } else if (!alteringVoucher) {
      // Switching to domestic Indian Purchase / Sales series resets any prior import/BOE state cleanly
      setEnableImportExport(false);
      setSupplyMode("AUTO");
      setShowBoeCalculator(false);
      setBoeDutySeparateMode(false);
      setApplyAs2BoeLoading(false);
      setBoeNumber("");
      setBoeBcdInr("");
      setBoeSwsInr("");
      setBoeCaidcInr("");
      setBoeFineInr("");
      setBoeExplicitIgstInr("");
      setBoeChallanNo("");
      setActiveCurrencyCode(primaryCurrency.code);
      setInvoiceExchangeRate("1");
      setManualFxOverride(false);
      setAs11RateMeta(null);
      setGstTaxLedgerId("");
      if (!isSales) {
        const curMainName = accounts.find((a) => a.id === mainLedgerId)?.name || "";
        if (/import/i.test(curMainName)) {
          const domPurAcc =
            accounts.find((a) => /^purchase$/i.test(a.name.trim())) ||
            accounts.find((a) => /local\s*purchase|purchase\s*gst/i.test(a.name)) ||
            accounts.find((a) => a.account_group === "EXPENSE" && /purchase/i.test(a.name) && !/import/i.test(a.name));
          if (domPurAcc) setMainLedgerId(domPurAcc.id);
        }
      }
    }
    const target = seriesOptions.find((s) => s.id === nextId);
    if (target && !alteringVoucher) {
      const nextNo = computeNextSeriesVoucherNumber(
        target.prefix,
        allVouchers,
        target.separator ?? "-",
        target.startNumber ?? 1,
        voucherType,
        currentEntity?.id || selectedEntityId
      );
      setVoucherNoCustomized(false);
      setCustomVoucherNo(nextNo);
      if (!isSales && !supplierBillNoCustomized) setSupplierInvoiceNo(nextNo);
    }
  }
  const [paymentTermsDays, setPaymentTermsDays] = useState("");
  const [manualDueDate, setManualDueDate] = useState("");
  const [referenceNo, setReferenceNo] = useState("");
  const [supplierInvoiceDate, setSupplierInvoiceDate] = useState(() =>
    new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
  );
  const [supplierInvoiceDateText, setSupplierInvoiceDateText] = useState(() => {
    const iso = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const [y, m, d] = iso.split("-");
    return `${d}-${m}-${y}`;
  });
  const [supplierDateCustomized, setSupplierDateCustomized] = useState(false);
  const [effectiveDate, setEffectiveDate] = useState(() =>
    new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10)
  );
  const [effectiveDateText, setEffectiveDateText] = useState(() => {
    const iso = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
    const [y, m, d] = iso.split("-");
    return `${d}-${m}-${y}`;
  });
  const [effectiveDateCustomized, setEffectiveDateCustomized] = useState(false);
  const [partyBillFormatHint, setPartyBillFormatHint] = useState<string | null>(null);
  function syncSupplierDateFromIso(iso: string) {
    setSupplierInvoiceDate(iso);
    const parts = iso.split("-");
    if (parts.length === 3) setSupplierInvoiceDateText(`${parts[2]}-${parts[1]}-${parts[0]}`);
  }
  function handleSupplierDateChange(val: string) {
    setSupplierInvoiceDateText(val);
    setSupplierDateCustomized(true);
    const parsed = parseSmartTallyDate(val, supplierInvoiceDate || postingDate);
    if (parsed && val.trim().length >= 3) setSupplierInvoiceDate(parsed.iso);
  }
  function commitSupplierSmartDate() {
    const parsed = parseSmartTallyDate(supplierInvoiceDateText, supplierInvoiceDate || postingDate);
    if (parsed) {
      setSupplierDateCustomized(true);
      setSupplierInvoiceDate(parsed.iso);
      setSupplierInvoiceDateText(parsed.display);
    } else {
      syncSupplierDateFromIso(supplierInvoiceDate || postingDate);
    }
  }
  function syncEffectiveDateFromIso(iso: string) {
    setEffectiveDate(iso);
    const parts = iso.split("-");
    if (parts.length === 3) setEffectiveDateText(`${parts[2]}-${parts[1]}-${parts[0]}`);
  }
  function handleEffectiveDateChange(val: string) {
    setEffectiveDateText(val);
    setEffectiveDateCustomized(true);
    const parsed = parseSmartTallyDate(val, effectiveDate || postingDate);
    if (parsed && val.trim().length >= 3) setEffectiveDate(parsed.iso);
  }
  function commitEffectiveSmartDate() {
    const parsed = parseSmartTallyDate(effectiveDateText, effectiveDate || postingDate);
    if (parsed) {
      setEffectiveDateCustomized(true);
      setEffectiveDate(parsed.iso);
      setEffectiveDateText(parsed.display);
    } else {
      syncEffectiveDateFromIso(effectiveDate || postingDate);
    }
  }
  const [narration, setNarration] = useState("");
  const [termsText, setTermsText] = useState(
    "1. Goods once sold will not be taken back.\n2. Subject to local jurisdiction."
  );

  // Smart Primary Purchase / Sales Ledger Filtering (strictly Purchase/Sales Heads by default, optional Show All toggle)
  const [showAllPrimaryLedgers, setShowAllPrimaryLedgers] = useState(false);
  const primaryGroupAccounts = useMemo(() => {
    const preferredGroup = isSales ? "REVENUE" : "EXPENSE";
    const groupAccs = accounts.filter((a) => a.account_group === preferredGroup);
    if (showAllPrimaryLedgers) {
      return groupAccs.length > 0 ? groupAccs : accounts;
    }
    if (!isSales) {
      const strictPurchase = groupAccs.filter((a) => {
        const sg = (a.sub_group || "").toLowerCase();
        const nm = (a.name || "").toLowerCase();
        const isPurchaseHead = /purchase\s*accounts?|purchase\s*head|\bpurchases\b/.test(sg);
        const isPurchaseName = /\b(import\s+)?purchase\b|\bpurchases\b/.test(nm) && !/order|duty|freight|round|discount/.test(nm);
        return isPurchaseHead || isPurchaseName;
      });
      const baseList = strictPurchase.length > 0 ? strictPurchase : groupAccs;
      const preferImport = enableImportExport || activeSeries?.id === "pur_import";
      return [...baseList].sort((a, b) => {
        const aImp = /import/i.test(a.name) ? 1 : 0;
        const bImp = /import/i.test(b.name) ? 1 : 0;
        if (preferImport && aImp !== bImp) return bImp - aImp;
        const aPur = /^purchase/i.test(a.name) ? 1 : 0;
        const bPur = /^purchase/i.test(b.name) ? 1 : 0;
        if (!preferImport && aPur !== bPur) return bPur - aPur;
        return a.name.localeCompare(b.name);
      });
    }
    const strictSales = groupAccs.filter((a) => {
      const sg = (a.sub_group || "").toLowerCase();
      const nm = (a.name || "").toLowerCase();
      return /^sales/i.test(sg) || (/sale/i.test(nm) && !/interest|discount|refund|gain/i.test(nm));
    });
    const baseSales = strictSales.length > 0 ? strictSales : groupAccs;
    return baseSales.length > 0 ? baseSales : accounts;
  }, [accounts, isSales, showAllPrimaryLedgers, enableImportExport, activeSeries?.id]);
  const [mainLedgerId, setMainLedgerId] = useState<string>("");
  const resolvedMainLedgerId =
    primaryGroupAccounts.find((a) => a.id === mainLedgerId)?.id ??
    primaryGroupAccounts[0]?.id ??
    accounts[0]?.id ??
    "";

  const partyGroupAccounts = useMemo(() => {
    const preferredGroup = isSales ? "ASSET" : "LIABILITY";
    const matching = accounts.filter((a) => a.account_group === preferredGroup);
    return matching.length > 0 ? matching : accounts;
  }, [accounts, isSales]);
  const [partyGlId, setPartyGlId] = useState("");
  // Party selection
  const [partyQuery, setPartyQuery] = useState("");
  const [partyDropdownOpen, setPartyDropdownOpen] = useState(false);
  const [selectedPartyId, setSelectedPartyId] = useState<string>("");
  const [partyName, setPartyName] = useState("");

  // Resolve Party GL across ALL accounts (never silently fall back to an unrelated Debtor like Saikrishna Mart when a Sundry Creditor is billed on Sales!)
  const resolvedPartyGlAccount = useMemo(() => {
    if (partyGlId) {
      const explicit = accounts.find((a) => a.id === partyGlId);
      if (explicit) return explicit;
    }
    const cleanParty = partyName.trim().toLowerCase();
    if (cleanParty) {
      const exactMatch = accounts.find((a) => a.name.trim().toLowerCase() === cleanParty);
      if (exactMatch) return exactMatch;
    }
    return partyGroupAccounts[0] ?? accounts[0] ?? null;
  }, [accounts, partyGlId, partyGroupAccounts, partyName]);
  const resolvedPartyGlId = resolvedPartyGlAccount?.id ?? "";

  const packingListSummary = useMemo(() => computePackingSummary(packingList), [packingList]);
  const [partyRegType, setPartyRegType] = useState<"Unregistered" | "Regular" | "Composition" | "Consumer" | "Overseas" | "SEZ">("Regular");
  const [partyPhone, setPartyPhone] = useState("");
  const [partyEmail, setPartyEmail] = useState("");
  const [partyGstin, setPartyGstin] = useState("");
  const [partyPan, setPartyPan] = useState("");
  const [buyerAddress, setBuyerAddress] = useState("");
  const [buyerState, setBuyerState] = useState("Delhi");
  const [partyPincode, setPartyPincode] = useState("");
  const [supplyMode, setSupplyMode] = useState<"AUTO" | "INTRA" | "INTER">("AUTO");
  const [showShipTo, setShowShipTo] = useState(false);
  const [consigneeName, setConsigneeName] = useState("");
  const [consigneeAddress, setConsigneeAddress] = useState("");
  const [consigneeGstin, setConsigneeGstin] = useState("");
  const [consigneeState, setConsigneeState] = useState("");
  const [consigneePincode, setConsigneePincode] = useState("");
  const [consigneePhone, setConsigneePhone] = useState("");
  const [showDispatchFrom, setShowDispatchFrom] = useState(false);
  const [dispatchFromName, setDispatchFromName] = useState("");
  const [dispatchFromAddress, setDispatchFromAddress] = useState("");
  const [dispatchFromGstin, setDispatchFromGstin] = useState("");
  const [dispatchFromState, setDispatchFromState] = useState("");
  const [dispatchFromPincode, setDispatchFromPincode] = useState("");
  const [dispatchFromPhone, setDispatchFromPhone] = useState("");
  const [syncDispatchWithReg, setSyncDispatchWithReg] = useState(true);
  const [syncShipWithReg, setSyncShipWithReg] = useState(true);
  const [billCustomFields, setBillCustomFields] = useState<Array<{ id: string; label: string; value: string }>>([]);
  const [dispatchCustomFields, setDispatchCustomFields] = useState<Array<{ id: string; label: string; value: string }>>([]);
  const [shipToCustomFields, setShipToCustomFields] = useState<Array<{ id: string; label: string; value: string }>>([]);
  const [showPartyDetailsPopup, setShowPartyDetailsPopup] = useState(false);

  // Line Items (clean single blank row — zero pre-filled dummy item data)
  const [rows, setRows] = useState<InvoiceItemRow[]>(() => [makeEmptyItemRow("row_1")]);
  const [modalError, setModalError] = useState<string | null>(null);
  const dispatch = useAppDispatch();
  const [activeItemPickerRowId, setActiveItemPickerRowId] = useState<string | null>("row_1");
  const [inlineItemDropdownRowId, setInlineItemDropdownRowId] = useState<string | null>(null);
  const [rightPanelMode, setRightPanelMode] = useState<"ITEMS" | "PARTIES" | "LEDGERS" | "PREDICT">("ITEMS");
  const [ledgerPanelTarget, setLedgerPanelTarget] = useState<"MAIN" | "PARTY_GL">("MAIN");
  const [autoPredictEnabled, setAutoPredictEnabled] = useState(true);
  const [rightPanelSearch, setRightPanelSearch] = useState("");
  const [rightPanelHighlightIdx, setRightPanelHighlightIdx] = useState(0);
  const rightPanelListRef = useRef<HTMLDivElement | null>(null);
  const [allocRowId, setAllocRowId] = useState<string | null>(null);
  const [configRowId, setConfigRowId] = useState<string | null>(null);
  const [inlineEditCell, setInlineEditCell] = useState<{
    rowId: string;
    field: "inrRate" | "fxTotal" | "inrTotal";
    val: string;
  } | null>(null);
  const [itemHistoryModalName, setItemHistoryModalName] = useState<string | null>(null);
  const [liveItemHist, setLiveItemHist] = useState<{
    entries: Array<{
      lineId: string;
      voucherId: string;
      voucherNo: string;
      voucherType: string;
      postingDate: string;
      partyName: string;
      itemName: string;
      qty: string;
      unitCode: string;
      altQty: string;
      altUnitCode: string;
      rate: string;
      rateUnitCode: string;
      taxableAmount: string;
      currencyCode: string;
      exchangeRate: string;
      forexAmount: string;
      gstRate: string;
      hsnCode: string;
    }>;
    masterMatches: Array<{
      id: string;
      name: string;
      sku: string;
      unit: string;
      qty_on_hand: string;
      avg_cost: string;
      hsn_code: string;
      gst_rate: string;
    }>;
  } | null>(null);
  const [liveItemHistLoading, setLiveItemHistLoading] = useState(false);
  const [entityHistoryModal, setEntityHistoryModal] = useState<{
    kind: "PARTY" | "LEDGER";
    name: string;
    accountId?: string;
  } | null>(null);
  const [liveEntityHist, setLiveEntityHist] = useState<
    Array<{
      id: string;
      voucherId?: string;
      voucherNo: string;
      voucherType: string;
      postingDate: string;
      partyName?: string;
      currencyCode?: string;
      exchangeRate?: string;
      forexAmount?: string;
      totalAmount?: string;
      debit?: string;
      credit?: string;
      note?: string;
    }> | null
  >(null);
  const [liveEntityHistLoading, setLiveEntityHistLoading] = useState(false);
  const [nextWindowCard, setNextWindowCard] = useState<{
    kind: "PARTY" | "ITEM" | "LEDGER" | "VOUCHER";
    title: string;
    subtitle: string;
    details: string[];
    primaryLabel: string;
    onPrimary: () => void;
    secondaryLabel?: string;
    onSecondary?: () => void;
  } | null>(null);

  function syncRightPanelAlign(targetEl?: HTMLElement | null) {
    // Persistent lg:sticky Right Options & Masters panel stays anchored at viewport eye-level.
    void targetEl;
  }

  useEffect(() => {
    queueMicrotask(() => setRightPanelHighlightIdx(0));
  }, [rightPanelSearch, rightPanelMode, partyQuery, activeItemPickerRowId]);

  useEffect(() => {
    const measure = () => {
      if (typeof window === "undefined") return;
      const lg = window.innerWidth >= 1280;
      setIsLgViewport(lg);
      if (!lg) {
        setRightPanelTopOffset(12);
        return;
      }
      const hdr = document.querySelector("header");
      const headerBottom = hdr
        ? Math.max(12, Math.min(180, Math.round(hdr.getBoundingClientRect().bottom + 8)))
        : 116;
      const parentRect = rightPanelAsideRef.current?.parentElement?.getBoundingClientRect();
      const effectiveTop = parentRect
        ? Math.max(headerBottom, Math.round(parentRect.top))
        : headerBottom;
      const bottomLimit = parentRect
        ? Math.min(window.innerHeight - 10, Math.round(parentRect.bottom))
        : window.innerHeight - 10;
      const visibleHeight = Math.max(260, Math.round(bottomLimit - effectiveTop));
      setRightPanelTopOffset(headerBottom);
      setRightPanelHeightPx(visibleHeight);
    };
    measure();
    const t1 = window.setTimeout(measure, 120);
    let rafId = 0;
    const onScrollOrResize = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        measure();
      });
    };
    window.addEventListener("resize", onScrollOrResize);
    window.addEventListener("scroll", onScrollOrResize, { passive: true });
    const hdr = typeof document !== "undefined" ? document.querySelector("header") : null;
    const ro = hdr && typeof ResizeObserver !== "undefined" ? new ResizeObserver(onScrollOrResize) : null;
    if (hdr && ro) ro.observe(hdr);
    return () => {
      window.clearTimeout(t1);
      if (rafId) window.cancelAnimationFrame(rafId);
      window.removeEventListener("resize", onScrollOrResize);
      window.removeEventListener("scroll", onScrollOrResize);
      ro?.disconnect();
    };
  }, [voucherType]);

  useEffect(() => {
    const container = rightPanelListRef.current;
    if (!container) return;
    const active = container.querySelector<HTMLElement>(`[data-rp-idx="${rightPanelHighlightIdx}"]`);
    if (!active) return;
    const stickyHdr = container.querySelector<HTMLElement>("[data-rp-sticky-hdr]");
    const headerH = stickyHdr ? stickyHdr.offsetHeight : 0;
    const cRect = container.getBoundingClientRect();
    const aRect = active.getBoundingClientRect();
    const relTop = aRect.top - cRect.top;
    const relBottom = aRect.bottom - cRect.top;
    if (relTop < headerH + 2) {
      container.scrollTop += relTop - headerH - 4;
    } else if (relBottom > container.clientHeight - 4) {
      container.scrollTop += relBottom - container.clientHeight + 8;
    }
  }, [rightPanelHighlightIdx, rightPanelMode]);

  useEffect(() => {
    // Safe Search defaults ON for Sales Invoices (show only available stock > 0), OFF for Purchase/Journal/Stock
    queueMicrotask(() => setSafeSearchInStockOnly(voucherType === "SALES"));
  }, [voucherType]);

  useEffect(() => {
    if (!itemHistoryModalName || !tenantId) {
      queueMicrotask(() => setLiveItemHist(null));
      return;
    }
    let cancelled = false;
    queueMicrotask(() => setLiveItemHistLoading(true));
    fetch(
      `/api/accounting/vouchers?tenantId=${encodeURIComponent(tenantId)}&historyKind=ITEM&historyName=${encodeURIComponent(itemHistoryModalName)}`
    )
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (cancelled) return;
        if (json && Array.isArray(json.entries)) {
          setLiveItemHist({
            entries: json.entries,
            masterMatches: Array.isArray(json.masterMatches) ? json.masterMatches : [],
          });
        }
        setLiveItemHistLoading(false);
      })
      .catch(() => {
        if (!cancelled) setLiveItemHistLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [itemHistoryModalName, tenantId]);

  useEffect(() => {
    if (!entityHistoryModal || !tenantId) {
      queueMicrotask(() => setLiveEntityHist(null));
      return;
    }
    let cancelled = false;
    queueMicrotask(() => setLiveEntityHistLoading(true));
    const qs = new URLSearchParams({
      tenantId,
      historyKind: entityHistoryModal.kind,
      historyName: entityHistoryModal.name,
    });
    if (entityHistoryModal.accountId) qs.set("historyAccountId", entityHistoryModal.accountId);
    fetch(`/api/accounting/vouchers?${qs.toString()}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((json) => {
        if (cancelled) return;
        if (json && Array.isArray(json.entries)) {
          setLiveEntityHist(json.entries);
        }
        setLiveEntityHistLoading(false);
      })
      .catch(() => {
        if (!cancelled) setLiveEntityHistLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [entityHistoryModal, tenantId]);

  // Multi-Row Additional Ledgers (Charges & Discounts)
  const additionalEligibleLedgers = useMemo(
    () =>
      accounts.filter(
        (a) =>
          a.account_group === "REVENUE" ||
          a.account_group === "EXPENSE" ||
          a.account_group === "LIABILITY"
      ),
    [accounts]
  );
  const [additionalLedgers, setAdditionalLedgers] = useState<AdditionalLedgerRow[]>([]);
  const [autoRoundOff, setAutoRoundOff] = useState(true);
  const [manualRoundOff, setManualRoundOff] = useState("0");

  // Tax GL (Purchase strictly uses Input / Credit GST ledgers; Import strictly uses Input IGST) & TDS
  const resolvedMainAccNameEarly = (
    primaryGroupAccounts.find((a) => a.id === resolvedMainLedgerId)?.name || ""
  ).toLowerCase();
  const isImportExportContext =
    enableImportExport ||
    activeSeries.id === "pur_import" ||
    activeSeries.id === "export_sez" ||
    resolvedMainAccNameEarly.includes("export") ||
    resolvedMainAccNameEarly.includes("import") ||
    rows.some(
      (r) =>
        r.natureOfTransaction === "Exports - Zero-Rated" ||
        r.natureOfTransaction === "Imports - Taxable" ||
        (primaryGroupAccounts.find((a) => a.id === r.salesLedgerId)?.name || "").toLowerCase().includes("export") ||
        (primaryGroupAccounts.find((a) => a.id === r.salesLedgerId)?.name || "").toLowerCase().includes("import")
    );
  const ownStateEarly = (currentEntity?.gstin ?? "").slice(0, 2);
  const partyStateCodeEarly = partyGstin.trim().slice(0, 2);
  const isInterStateEarly =
    supplyMode === "INTER"
      ? true
      : supplyMode === "INTRA"
        ? false
        : Boolean(
            isImportExportContext ||
              (ownStateEarly && partyStateCodeEarly && ownStateEarly !== partyStateCodeEarly)
          );
  const isImportPurchaseMode = !isSales && isImportExportContext;
  const dutyLedgers = useMemo(() => getDutyEligibleLedgers(accounts), [accounts]);
  const taxLedgers = useMemo(
    () => filterTaxLedgersForMode({ accounts, isSales, isImport: isImportPurchaseMode }),
    [accounts, isSales, isImportPurchaseMode]
  );
  const dominantGstRate = useMemo(() => {
    const firstNonZero = rows.find((r) => Number(r.gstRate) > 0);
    return firstNonZero ? Number(firstNonZero.gstRate) : Number(boeIgstPct) || 18;
  }, [rows, boeIgstPct]);
  const resolvedIgstLedgerId = useMemo(
    () =>
      pickBestTaxLedgerId({
        accounts,
        isSales,
        isImport: isImportPurchaseMode,
        isInterState: true,
        head: "IGST",
        rate: dominantGstRate,
      }),
    [accounts, isSales, isImportPurchaseMode, dominantGstRate]
  );
  const resolvedCgstLedgerId = useMemo(
    () =>
      pickBestTaxLedgerId({
        accounts,
        isSales,
        isImport: false,
        isInterState: false,
        head: "CGST",
        rate: dominantGstRate,
      }),
    [accounts, isSales, dominantGstRate]
  );
  const resolvedSgstLedgerId = useMemo(
    () =>
      pickBestTaxLedgerId({
        accounts,
        isSales,
        isImport: false,
        isInterState: false,
        head: "SGST",
        rate: dominantGstRate,
      }),
    [accounts, isSales, dominantGstRate]
  );
  const [gstTaxLedgerId, setGstTaxLedgerId] = useState("");
  const resolvedGstLedgerId =
    taxLedgers.find((a) => a.id === gstTaxLedgerId)?.id ??
    (isImportPurchaseMode || isInterStateEarly ? resolvedIgstLedgerId : resolvedCgstLedgerId) ??
    taxLedgers[0]?.id ??
    resolvedMainLedgerId;
  const [tdsRate, setTdsRate] = useState("0");
  const [tdsSection, setTdsSection] = useState("194J");

  // Collapsible optional sections & Pin-to-Pin Distance State
  const [showTermsBox, setShowTermsBox] = useState(false);
  const [showTransportBox, setShowTransportBox] = useState(false);
  const [showDriveBox, setShowDriveBox] = useState(false);
  const [ewbVehicleNo, setEwbVehicleNo] = useState("");
  const [ewbDriverMobile, setEwbDriverMobile] = useState("");
  const [ewbTransporterId, setEwbTransporterId] = useState("");
  const [ewbTransporterName, setEwbTransporterName] = useState("");
  const [ewbVehicleType, setEwbVehicleType] = useState<"R" | "O">("R");
  const [scannedEwayBillNo, setScannedEwayBillNo] = useState("");
  const [showEwayPopup, setShowEwayPopup] = useState(false);
  const [ewayForceOpenCreds, setEwayForceOpenCreds] = useState(false);
  const [invoiceUiMode, setInvoiceUiMode] = useState<"VISUAL" | "CLASSIC">("CLASSIC");
  const [canvasModal, setCanvasModal] = useState<"NONE" | "PARTY" | "BILL" | "ITEM" | "CHARGES" | "FOOTER">("NONE");
  const [canvasItemIdx, setCanvasItemIdx] = useState<number>(0);
  const [canvasItemDraft, setCanvasItemDraft] = useState<InvoiceItemRow | null>(null);
  const [canvasItemIsNew, setCanvasItemIsNew] = useState(false);
  const [canvasItemError, setCanvasItemError] = useState<string | null>(null);
  const [itemPickerFilter, setItemPickerFilter] = useState("");
  const [popupPartySearchOpen, setPopupPartySearchOpen] = useState(false);
  const [inlineBankName, setInlineBankName] = useState("");
  const [inlineBankHolder, setInlineBankHolder] = useState("");
  const [inlineBankAcc, setInlineBankAcc] = useState("");
  const [inlineBankIfsc, setInlineBankIfsc] = useState("");
  const [inlineBankBranch, setInlineBankBranch] = useState("");
  const [inlineSellerAddress, setInlineSellerAddress] = useState("");
  const [cargoWeightKg, setCargoWeightKg] = useState("");
  const [cargoCbm, setCargoCbm] = useState("");
  const [vehicleInsExpiry, setVehicleInsExpiry] = useState("");
  const [lrNo, setLrNo] = useState("");
  const [fromPincode, setFromPincode] = useState("");
  const [toPincode, setToPincode] = useState("");
  const [ewbDistanceKm, setEwbDistanceKm] = useState("");
  const [ewbTransMode, setEwbTransMode] = useState<"1" | "2" | "3" | "4">("1");
  const [distanceBusy, setDistanceBusy] = useState(false);
  const [pinDistanceMeta, setPinDistanceMeta] = useState<{
    fromPlace: string;
    toPlace: string;
    validityDays: number;
    source: string;
  } | null>(null);
  const [ewbResult, setEwbResult] = useState<string | null>(null);
  const [uploadFiles, setUploadFiles] = useState<FileList | null>(null);
  const [shareDocName, setShareDocName] = useState("");
  const [shareDocUrl, setShareDocUrl] = useState("");
  const [attachDestination, setAttachDestination] = useState<
    "VPS_SERVER" | "GOOGLE_DRIVE" | "ONEDRIVE" | "DROPBOX" | "SHARE_URL"
  >("VPS_SERVER");
  const [byosProviders, setByosProviders] = useState<
    Array<{
      provider: string;
      label: string;
      oauthConfigured?: boolean;
      connection: { status?: string; account_email?: string | null; root_folder_path?: string | null } | null;
    }>
  >([]);

  useEffect(() => {
    if (!tenantId) return;
    let cancelled = false;
    fetch(`/api/byos/connections?tenantId=${encodeURIComponent(tenantId)}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (cancelled || !json?.providers) return;
        const list = json.providers as typeof byosProviders;
        setByosProviders(list);
        const linkedCloud = list.find(
          (p) =>
            (p.provider === "GOOGLE_DRIVE" || p.provider === "ONEDRIVE" || p.provider === "DROPBOX") &&
            p.connection?.status === "CONNECTED"
        );
        if (linkedCloud) {
          setAttachDestination(linkedCloud.provider as typeof attachDestination);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [tenantId]);

  // Journal & Stock Transfer rows
  const [jvRows, setJvRows] = useState<JournalDrCrRow[]>([
    { id: "jv_1", side: "Dr", accountId: accounts[0]?.id ?? "", amount: "1000", refNote: "" },
    { id: "jv_2", side: "Cr", accountId: accounts[1]?.id ?? accounts[0]?.id ?? "", amount: "1000", refNote: "" },
  ]);
  const [jvMode, setJvMode] = useState<"NON_GST" | "GST">("NON_GST");
  const [jvGstModalOpen, setJvGstModalOpen] = useState(false);
  const [jvGstConfig, setJvGstConfig] = useState<GstEntryConfig | null>(null);
  const [jvGstApplied, setJvGstApplied] = useState<GstComputedEntry | null>(null);
  const [jvPartyDropdownOpen, setJvPartyDropdownOpen] = useState(false);
  const [jvPartyHighlightIdx, setJvPartyHighlightIdx] = useState(0);
  const [jvAttachFile, setJvAttachFile] = useState<File | null>(null);
  const [jvAttachBusy, setJvAttachBusy] = useState(false);
  const [jvAttachHint, setJvAttachHint] = useState<{
    status: "MATCH" | "HINT" | "MISMATCH" | "NO_HISTORY";
    headline: string;
    issues: string[];
    pattern?: {
      partyName?: string;
      hsnSac?: string;
      gstRate?: number;
      supplyMode?: "INTRA" | "INTER" | "IMPORT";
      lineTemplate?: Array<{ side: "Dr" | "Cr"; ledgerName: string; ratioOfTotal: number; gstRate: number; hsnCode: string }>;
    } | null;
  } | null>(null);

  const checkJournalAttachmentMl = async (fileObj: File | null) => {
    if (!currentEntity || !tenantId) return;
    if (!fileObj && !partyName.trim() && !narration.trim()) return;
    setJvAttachBusy(true);
    try {
      const draftLines = jvRows.map((r) => ({
        side: r.side,
        ledgerName: accounts.find((a) => a.id === r.accountId)?.name || "",
        gstRate: Number(r.gstRate || 0),
        hsnCode: r.hsnCode || "",
      }));
      const res = await fetch("/api/ml/journal-attachment", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "predict",
          tenantId,
          entityId: currentEntity.id,
          fileName: fileObj?.name || "",
          partyName: partyName.trim(),
          narration: narration.trim(),
          draft: {
            lines: draftLines,
            gstRate: jvGstApplied?.gstRate ?? 0,
            hasValueSplit: Boolean(jvGstApplied?.hasValueSplit),
            isRcm: Boolean(jvGstApplied?.isRcm),
          },
        }),
      });
      const json = await res.json();
      if (res.ok && json.validation) {
        setJvAttachHint({
          status: json.validation.status,
          headline: json.validation.headline,
          issues: json.validation.issues ?? [],
          pattern: json.validation.suggestedPattern ?? json.predictions?.[0]?.pattern ?? null,
        });
      }
    } catch {
      // Non-blocking ML validator
    } finally {
      setJvAttachBusy(false);
    }
  };

  const openJvGstConfig = (
    presetNature?: "ITC_CLAIM" | "TDS_GST_SERVICE" | "PURCHASE_TAX_INVOICE" | "IMPORT_IGST_ADJ"
  ) => {
    setJvMode("GST");
    const matchedParty =
      (selectedPartyId ? parties.find((p) => p.id === selectedPartyId) : null) ??
      (partyName.trim()
        ? parties.find((p) => p.name.trim().toLowerCase() === partyName.trim().toLowerCase()) ?? null
        : null);
    setJvGstConfig((prev) => {
      if (prev && (!presetNature || prev.nature === presetNature)) return prev;
      return createDefaultGstConfig({
        mode: "JOURNAL",
        accounts,
        entityGstin: currentEntity?.gstin,
        entityState: currentEntity?.state_code ? getGstStateName(currentEntity.state_code) : null,
        postingDate,
        initialNature: presetNature ?? "ITC_CLAIM",
        initialParty: matchedParty,
        initialPartyName: partyName,
        initialPartyGstin: partyGstin,
        initialPartyRegType: partyRegType,
        initialPartyState: buyerState,
        initialPartyAddress: buyerAddress,
        initialPartyPincode: partyPincode,
        initialPartyPan: partyPan,
        initialReferenceNo: referenceNo,
        initialNarration: narration,
      });
    });
    setJvGstModalOpen(true);
  };
  const [sjSourceRows, setSjSourceRows] = useState<StockTransferRow[]>([
    { id: "sjs_1", itemId: "", itemName: "", godown: "Main Location", qty: "1", rate: "0", unit: "pcs" },
  ]);
  const [sjDestRows, setSjDestRows] = useState<StockTransferRow[]>([
    { id: "sjd_1", itemId: "", itemName: "", godown: "Main Location", qty: "1", rate: "0", unit: "pcs" },
  ]);

  // Modals: Preview Invoice, New Party, New Ledger, New Item, New Series
  const [showPreviewModal, setShowPreviewModal] = useState(false);
  const [showNewSeriesModal, setShowNewSeriesModal] = useState(false);
  const [editingSeriesId, setEditingSeriesId] = useState<string | null>(null);
  const [newSeriesName, setNewSeriesName] = useState("");
  const [newSeriesPrefix, setNewSeriesPrefix] = useState("INV");
  const [newSeriesSeparator, setNewSeriesSeparator] = useState<"/" | "-" | "">("-");
  const [newSeriesStartNo, setNewSeriesStartNo] = useState("1");
  const [newSeriesIsDefault, setNewSeriesIsDefault] = useState(false);
  const [newSeriesDocType, setNewSeriesDocType] = useState<VoucherSeries["docType"]>("TAX_INVOICE");

  const [showNewLedgerModal, setShowNewLedgerModal] = useState<"MAIN" | "ADD_ROW" | "JV" | "TAX" | null>(null);
  const [editingAccountId, setEditingAccountId] = useState<string | null>(null);
  const [newLedgerName, setNewLedgerName] = useState("");
  const [newLedgerCode, setNewLedgerCode] = useState("");
  const [newLedgerGroup, setNewLedgerGroup] = useState<"ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE">("REVENUE");
  const [newLedgerSubGroup, setNewLedgerSubGroup] = useState("Direct Incomes / Sales");
  const [newLedgerOpeningBalance, setNewLedgerOpeningBalance] = useState("0");
  const [newLedgerEffectiveFrom, setNewLedgerEffectiveFrom] = useState(
    currentEntity?.books_beginning_from || "2026-04-01"
  );

  const [showNewPartyModal, setShowNewPartyModal] = useState(false);
  const [editingPartyId, setEditingPartyId] = useState<string | null>(null);
  const [newPartyName, setNewPartyName] = useState("");
  const [newPartyCode, setNewPartyCode] = useState("");
  const [newPartyCodeCustom, setNewPartyCodeCustom] = useState(false);
  const [newPartyGroupLedger, setNewPartyGroupLedger] = useState("");
  const [newPartyLegalName, setNewPartyLegalName] = useState("");
  const [newPartyType, setNewPartyType] = useState<"CUSTOMER" | "VENDOR" | "BOTH">(isSales ? "CUSTOMER" : "VENDOR");
  const [newPartyPhone, setNewPartyPhone] = useState("");
  const [newPartyEmail, setNewPartyEmail] = useState("");
  const [newPartyGstRegType, setNewPartyGstRegType] = useState<
    "Unregistered" | "Regular" | "Composition" | "Consumer" | "Overseas" | "SEZ"
  >("Unregistered");
  const [newPartyCountry, setNewPartyCountry] = useState("India");
  const [newPartyGstin, setNewPartyGstin] = useState("");
  const [newPartyGstStatus, setNewPartyGstStatus] = useState("");
  const [newPartyTaxpayerType, setNewPartyTaxpayerType] = useState("");
  const [partyGstinHint, setPartyGstinHint] = useState<{ ok: boolean; text: string } | null>(null);
  const [newPartyAddress, setNewPartyAddress] = useState("");
  const [newPartyState, setNewPartyState] = useState("");
  const [newPartyPincode, setNewPartyPincode] = useState("");
  const [newPartyPan, setNewPartyPan] = useState("");
  const [newPartyBankName, setNewPartyBankName] = useState("");
  const [newPartyBankAcc, setNewPartyBankAcc] = useState("");
  const [newPartyBankIfsc, setNewPartyBankIfsc] = useState("");
  const [newPartyCreditLimit, setNewPartyCreditLimit] = useState("500000");
  const [newPartyTerms, setNewPartyTerms] = useState("30");
  const [newPartyCreditStatus, setNewPartyCreditStatus] = useState<"ACTIVE" | "HOLD" | "BLOCKED">("ACTIVE");
  const [newPartyTds, setNewPartyTds] = useState(false);
  const [newPartyTcs, setNewPartyTcs] = useState(false);

  const [showNewStockItemModal, setShowNewStockItemModal] = useState(false);
  const [editingStockItemId, setEditingStockItemId] = useState<string | null>(null);
  const [newItemSku, setNewItemSku] = useState("");
  const [newItemName, setNewItemName] = useState("");
  const [newItemEffectiveFrom, setNewItemEffectiveFrom] = useState(
    currentEntity?.books_beginning_from || "2026-04-01"
  );
  const [newItemDesc, setNewItemDesc] = useState("");
  const [newItemUnder, setNewItemUnder] = useState("Primary");
  const [newItemGstApplicable, setNewItemGstApplicable] = useState<"Applicable" | "Not Applicable">("Applicable");
  const [newItemHsnSource, setNewItemHsnSource] = useState<"Specify Details Here" | "As per Company/Stock Group">("Specify Details Here");
  const [newItemHsn, setNewItemHsn] = useState("");
  const [newItemHsnDesc, setNewItemHsnDesc] = useState("");
  const [newItemRateSource, setNewItemRateSource] = useState<"Specify Details Here" | "As per Company/Stock Group">("Specify Details Here");
  const [newItemTaxability, setNewItemTaxability] = useState<"Taxable" | "Exempt" | "Nil Rated" | "Non-GST">("Taxable");
  const [newItemGstRate, setNewItemGstRate] = useState("18");
  const [newItemUnit, setNewItemUnit] = useState("pcs");
  const [newItemUqc, setNewItemUqc] = useState("PCS-PIECES");
  const [newItemCustomUnit, setNewItemCustomUnit] = useState("");
  const [newItemAltUnits, setNewItemAltUnits] = useState<AlternateUnitSpec[]>([]);
  const [itemAltSpecs, setItemAltSpecs] = useState<Record<string, AlternateUnitSpec[]>>({});

  // Stable active item query string so typing Qty/Rate/AltQty never cancels the debounced item search
  const activeItemQuery = useMemo(() => {
    const activeRow = rows.find((x) => x.id === activeItemPickerRowId);
    return (rightPanelMode === "ITEMS" ? rightPanelSearch : "") || activeRow?.description || "";
  }, [rows, activeItemPickerRowId, rightPanelMode, rightPanelSearch]);

  // Initial batch enrichment: load real DB Avg Price, Last Purchase Price, Last Purchase Cost & live Alt Unit qty
  useEffect(() => {
    if (!tenantId || propInventoryItems.length === 0) return;
    const scopeKey = `${tenantId}:${selectedEntityId || "ALL"}`;
    if (enrichedScopeKeyRef.current !== scopeKey) {
      enrichedScopeKeyRef.current = scopeKey;
      enrichedAttemptedIdsRef.current = new Set();
      queueMicrotask(() => {
        setRemoteSearchItems([]);
        setItemMetricsById({});
      });
    }
    const missingIds = propInventoryItems
      .slice(0, 150)
      .map((it) => it.id)
      .filter((id) => !enrichedAttemptedIdsRef.current.has(id));
    if (missingIds.length === 0) return;
    for (const id of missingIds) enrichedAttemptedIdsRef.current.add(id);
    let cancelled = false;
    const entParam =
      selectedEntityId && selectedEntityId !== "ALL"
        ? `&entityId=${encodeURIComponent(selectedEntityId)}`
        : "";
    fetch(
      `/api/accounting/inventory?tenantId=${encodeURIComponent(tenantId)}${entParam}&limit=200&ids=${encodeURIComponent(missingIds.join(","))}`
    )
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (cancelled || !Array.isArray(json?.items)) {
          if (cancelled) {
            for (const id of missingIds) enrichedAttemptedIdsRef.current.delete(id);
          }
          return;
        }
        const patch: Record<string, InventoryItemLiveMetrics> = {};
        for (const raw of json.items as Array<InventoryItem & InventoryItemLiveMetrics>) {
          patch[raw.id] = {
            avg_sale_rate: Number(raw.avg_sale_rate || 0),
            last_sale_rate: Number(raw.last_sale_rate || 0),
            avg_purchase_rate: Number(raw.avg_purchase_rate || 0),
            last_purchase_price: Number(raw.last_purchase_price || 0),
            last_purchase_date: String(raw.last_purchase_date || ""),
            last_purchase_cost: Number(raw.last_purchase_cost || 0),
            last_inward_date: String(raw.last_inward_date || ""),
            alt_qty_on_hand: Number(raw.alt_qty_on_hand || 0),
            alt_unit_code_live: String(raw.alt_unit_code_live || ""),
          };
        }
        setItemMetricsById((prev) => ({ ...prev, ...patch }));
      })
      .catch(() => {
        // non-blocking enrichment fallback — allow retry on next query/focus
        for (const id of missingIds) enrichedAttemptedIdsRef.current.delete(id);
      });
    return () => {
      cancelled = true;
    };
  }, [tenantId, selectedEntityId, propInventoryItems]);

  // Debounced server-side fuzzy search across all Stock Items (Name, HSN, GST%, Price, Cost, Description, Alt Unit)
  useEffect(() => {
    const trimmed = activeItemQuery.trim();
    const isNumericSearch = /^\d+(?:\.\d+)?%?$/.test(trimmed.replace(/[₹,\s]+/g, ""));
    if (!tenantId || (!isNumericSearch && trimmed.length < 2) || trimmed.length === 0) return;
    let cancelled = false;
    const entParam =
      selectedEntityId && selectedEntityId !== "ALL"
        ? `&entityId=${encodeURIComponent(selectedEntityId)}`
        : "";
    const stockParam = safeSearchInStockOnly ? "&inStockOnly=true" : "";
    const timer = setTimeout(() => {
      fetch(
        `/api/accounting/inventory?tenantId=${encodeURIComponent(tenantId)}${entParam}${stockParam}&limit=80&search=${encodeURIComponent(trimmed)}`
      )
        .then((res) => (res.ok ? res.json() : null))
        .then((json) => {
          if (cancelled || !Array.isArray(json?.items)) return;
          const fetched = json.items as Array<InventoryItem & InventoryItemLiveMetrics>;
          setRemoteSearchItems(fetched);
          for (const raw of fetched) {
            if (
              Number(raw.avg_sale_rate || 0) > 0 ||
              Number(raw.last_purchase_price || 0) > 0 ||
              Number(raw.last_purchase_cost || 0) > 0 ||
              Number(raw.alt_qty_on_hand || 0) !== 0
            ) {
              enrichedAttemptedIdsRef.current.add(raw.id);
            }
          }
          setItemMetricsById((prev) => {
            const next = { ...prev };
            for (const raw of fetched) {
              next[raw.id] = {
                avg_sale_rate: Number(raw.avg_sale_rate || 0),
                last_sale_rate: Number(raw.last_sale_rate || 0),
                avg_purchase_rate: Number(raw.avg_purchase_rate || 0),
                last_purchase_price: Number(raw.last_purchase_price || 0),
                last_purchase_date: String(raw.last_purchase_date || ""),
                last_purchase_cost: Number(raw.last_purchase_cost || 0),
                last_inward_date: String(raw.last_inward_date || ""),
                alt_qty_on_hand: Number(raw.alt_qty_on_hand || 0),
                alt_unit_code_live: String(raw.alt_unit_code_live || ""),
              };
            }
            return next;
          });
        })
        .catch(() => {
          // keep local items on transient network failure
        });
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [tenantId, selectedEntityId, activeItemQuery, safeSearchInStockOnly]);

  const dbAltSpecs = useMemo(() => {
    const map: Record<string, AlternateUnitSpec[]> = {};
    for (const it of inventoryItems) {
      const baseSym = (it.unit || "PCS").trim().toUpperCase();
      const specs: AlternateUnitSpec[] = [
        {
          unit: baseSym,
          uqc: GST_UQC_LIST.find((u) => u.unit.toUpperCase() === baseSym)?.uqc || `${baseSym}-OTHERS`,
          hasRelation: true,
          ratio: "1",
        },
      ];
      let parsedExtra: string[] = [];
      try {
        const raw = JSON.parse(it.extra_units || "[]");
        if (Array.isArray(raw)) {
          parsedExtra = raw.map((x) => sanitizeUnitLabel(x)).filter(Boolean);
        }
      } catch {
        parsedExtra = [];
      }
      const num = Number(it.conversion_numerator || 1) || 1;
      const den = Number(it.conversion_denominator || 1) || 1;
      const configuredRatioNum =
        num !== 1 && den === 1
          ? num
          : den !== 1 && num === 1
            ? Number((1 / den).toFixed(6))
            : num !== den
              ? Number((num / Math.max(0.0001, den)).toFixed(6))
              : 1;
      for (const ext of parsedExtra.slice(0, 3)) {
        if (normalizeUnitSymbol(ext) === normalizeUnitSymbol(baseSym)) continue;
        const stdFactor = getStandardUnitConversionFactor(baseSym, ext);
        const effRatio = stdFactor !== null ? stdFactor : configuredRatioNum;
        specs.push({
          unit: ext,
          uqc: GST_UQC_LIST.find((u) => u.unit.toUpperCase() === ext)?.uqc || `${ext}-OTHERS`,
          hasRelation: stdFactor !== null || effRatio !== 1,
          ratio: String(effRatio),
        });
      }
      map[it.name] = specs;
      map[it.name.trim().toLowerCase()] = specs;
    }
    return map;
  }, [inventoryItems]);

  const mergedItemAltSpecs = useMemo(
    () => ({ ...dbAltSpecs, ...itemAltSpecs }),
    [dbAltSpecs, itemAltSpecs]
  );

  function getItemAltSpecs(itemName: string, baseUnit = "PCS"): AlternateUnitSpec[] {
    const trimmed = itemName.trim();
    const existing = mergedItemAltSpecs[trimmed] ?? mergedItemAltSpecs[trimmed.toLowerCase()];
    if (existing && existing.length > 0) return existing;
    const baseSym = (baseUnit || "PCS").trim().toUpperCase();
    const suggestions = getSuggestedRelatedUnits(baseSym).slice(0, 2);
    return [
      { unit: baseSym, uqc: `${baseSym}-OTHERS`, hasRelation: true, ratio: "1" },
      ...suggestions.map((s) => ({
        unit: s.unit,
        uqc: `${s.unit}-OTHERS`,
        hasRelation: true,
        ratio: String(s.factorFromBase),
      })),
    ];
  }

  function computeAutoAltForQty(opts: {
    itemName: string;
    primaryQty: number;
    primaryUnit: string;
    preferredAltUnit?: string;
    manualOverride?: boolean;
    currentAltQty?: string;
  }): { altQty: string; altUnit: string; altSourceLabel: string } {
    const { itemName, primaryQty, primaryUnit, preferredAltUnit, manualOverride, currentAltQty } = opts;
    const specs = getItemAltSpecs(itemName, primaryUnit);
    const nonBaseSpec =
      (preferredAltUnit
        ? specs.find((s) => normalizeUnitSymbol(s.unit) === normalizeUnitSymbol(preferredAltUnit))
        : undefined) ??
      specs.find((s) => normalizeUnitSymbol(s.unit) !== normalizeUnitSymbol(primaryUnit));
    const histLineAlt =
      !preferredAltUnit && !nonBaseSpec && itemName.trim()
        ? allInventoryLines.find(
            (l) =>
              (l.item_name || "").trim().toLowerCase() === itemName.trim().toLowerCase() &&
              Boolean(l.alt_unit_code?.trim()) &&
              normalizeUnitSymbol(l.alt_unit_code || "") !== normalizeUnitSymbol(primaryUnit)
          )?.alt_unit_code || ""
        : "";
    const targetAltUnit = (preferredAltUnit || nonBaseSpec?.unit || histLineAlt || "").trim().toUpperCase();
    if (!targetAltUnit) {
      return { altQty: currentAltQty || "", altUnit: "", altSourceLabel: "" };
    }
    if (manualOverride && currentAltQty !== undefined && currentAltQty !== "") {
      return { altQty: currentAltQty, altUnit: targetAltUnit, altSourceLabel: "Manual Override" };
    }
    const hist = computeHistoricalAvgAltRatio(itemName, primaryUnit, targetAltUnit, allInventoryLines);
    const specRatio = nonBaseSpec?.hasRelation ? Number(nonBaseSpec.ratio) || 1 : 1;
    const resolved = resolveProportionateAltQty({
      primaryQty,
      primaryUnit,
      targetAltUnit,
      configuredRatio: specRatio,
      historicalAvgAltPerPrimary: hist?.avgAltPerPrimary ?? null,
    });
    const label =
      resolved.source === "STANDARD_TRADE"
        ? "Std Trade Ratio"
        : resolved.source === "CONFIGURED_RATIO"
          ? "Configured Ratio"
          : resolved.source === "HISTORICAL_AVG"
            ? `Weighted Avg (${hist?.sampleCount ?? 1} bills)`
            : "";
    return {
      altQty: resolved.altQty > 0 ? String(resolved.altQty) : currentAltQty || "",
      altUnit: targetAltUnit,
      altSourceLabel: label,
    };
  }
  const [priceHistoryDrilldown, setPriceHistoryDrilldown] = useState<
    "lastSale" | "maxSale" | "minSale" | "lastPurch" | "maxCost" | "minCost" | null
  >(null);
  const [newItemCustomDutyRate, setNewItemCustomDutyRate] = useState("10");
  const [newItemCustomDutyRule, setNewItemCustomDutyRule] = useState(
    "HSN Ch. 84 (Industrial Machinery & Computers BCD 7.5%)"
  );
  const [newItemCustomDutyVerified, setNewItemCustomDutyVerified] = useState(true);
  const [itemCustomDutyMap, setItemCustomDutyMap] = useState<Record<string, { rate: string; rule: string }>>({});
  const [newItemOpeningQty, setNewItemOpeningQty] = useState("0");
  const [newItemRate, setNewItemRate] = useState("0");
  const [origItemHsn, setOrigItemHsn] = useState("");
  const [origItemGstRate, setOrigItemGstRate] = useState("");
  const [enableStandardRates, setEnableStandardRates] = useState(false);
  const [newItemRatePeriods, setNewItemRatePeriods] = useState<
    Array<{ id: string; periodLabel: string; effectiveFrom: string; effectiveTo: string; rate: string }>
  >([]);

  const [busy, setBusy] = useState(false);
  const [loadedAlterId, setLoadedAlterId] = useState<string | null>(null);
  const [savedInvoice, setSavedInvoice] = useState<{
    id: string;
    voucher_number: string;
    eway_bill_no?: string;
    eway_date?: string;
    eway_valid_until?: string;
    eway_qr_payload?: string;
    vehicle_no?: string;
    voucher_sub_type?: string;
    gst_return_section?: string;
    irn_no?: string;
    irn_ack_no?: string;
    irn_ack_date?: string;
    irn_signed_qr?: string;
    public_share_id?: string;
  } | null>(null);

  // Keep invoice number automatically pre-filled from the active company's real historical voucher series
  // whenever allVouchers loads asynchronously, entity switches, voucherType switches, or series changes.
  useEffect(() => {
    if (alteringVoucher || savedInvoice || pendingContainerBundle) return;
    if (voucherNoCustomized) return;
    const prefix = activeSeries?.prefix || (isSales ? "INV" : "PUR");
    const sep = activeSeries?.separator ?? "-";
    const startNo = activeSeries?.startNumber ?? 1;
    const nextNo = computeNextSeriesVoucherNumber(
      prefix,
      allVouchers,
      sep,
      startNo,
      voucherType,
      currentEntity?.id || selectedEntityId
    );
    queueMicrotask(() => {
      setCustomVoucherNo((cur) => (cur === nextNo ? cur : nextNo));
      if (!isSales && !supplierBillNoCustomized) {
        setSupplierInvoiceNo((cur) => (cur === nextNo ? cur : nextNo));
      }
    });

    const targetEntityId = currentEntity?.id || selectedEntityId;
    if (!tenantId || !targetEntityId) return;
    const ctrl = new AbortController();
    const qs = new URLSearchParams({
      tenantId,
      entityId: targetEntityId,
      nextSeries: "true",
      voucherType,
      prefix,
      separator: sep,
      startNumber: String(startNo),
    });
    fetch(`/api/accounting/vouchers?${qs.toString()}`, { signal: ctrl.signal, cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((json: { ok?: boolean; nextNumber?: string } | null) => {
        if (!ctrl.signal.aborted && json?.ok && json.nextNumber) {
          const liveNext = json.nextNumber;
          setCustomVoucherNo((cur) => (cur === liveNext ? cur : liveNext));
          if (!isSales && !supplierBillNoCustomized) {
            setSupplierInvoiceNo((cur) => (cur === liveNext ? cur : liveNext));
          }
        }
      })
      .catch(() => {
        // fallback already set from local allVouchers slice
      });
    return () => ctrl.abort();
  }, [
    allVouchers,
    tenantId,
    selectedEntityId,
    currentEntity?.id,
    activeSeries?.prefix,
    activeSeries?.separator,
    activeSeries?.startNumber,
    voucherType,
    isSales,
    alteringVoucher,
    savedInvoice,
    pendingContainerBundle,
    voucherNoCustomized,
    supplierBillNoCustomized,
  ]);

  // Reset manual invoice-number lock & sync default packing direction when company or voucher type changes
  useEffect(() => {
    queueMicrotask(() => {
      setVoucherNoCustomized(false);
      setPackingList((prev) =>
        prev.entries.length === 0 ? { ...prev, direction: isSales ? "DISPATCH" : "RECEIVE" } : prev
      );
    });
  }, [currentEntity?.id, voucherType, isSales]);

  const alterKey = alteringVoucher
    ? `${alteringVoucher.id}::${alteringInventoryLines.length}::${alteringLines.length}`
    : null;

  // Load voucher when altering from Daybook / Purchase / Sales list (prefers real voucher_inventory_lines)
  if (alteringVoucher && alterKey && alterKey !== loadedAlterId) {
    setLoadedAlterId(alterKey);
    setCustomVoucherNo(alteringVoucher.voucher_number);
    setSupplierBillNoCustomized(
      Boolean(alteringVoucher.supplier_invoice_no && alteringVoucher.supplier_invoice_no !== alteringVoucher.voucher_number)
    );
    setSupplierDateCustomized(
      Boolean(alteringVoucher.supplier_invoice_date && alteringVoucher.supplier_invoice_date !== alteringVoucher.posting_date)
    );
    setEffectiveDateCustomized(
      Boolean(alteringVoucher.effective_date && alteringVoucher.effective_date !== alteringVoucher.posting_date)
    );
    syncDateFromIso(alteringVoucher.posting_date);
    setSupplierInvoiceNo(alteringVoucher.supplier_invoice_no || alteringVoucher.voucher_number || "");
    syncSupplierDateFromIso(alteringVoucher.supplier_invoice_date || alteringVoucher.posting_date);
    syncEffectiveDateFromIso(alteringVoucher.effective_date || alteringVoucher.posting_date);

    const matchedAlterParty = parties.find(
      (p) => p.name.trim().toLowerCase() === (alteringVoucher.party_name || "").trim().toLowerCase()
    );
    const resolvedAlterGstin = (alteringVoucher.party_gstin || matchedAlterParty?.gstin || "").trim().toUpperCase();
    setSelectedPartyId(matchedAlterParty?.id || "");
    setPartyName(alteringVoucher.party_name || "");
    setPartyQuery(alteringVoucher.party_name || "");
    setPartyRegType(
      ((matchedAlterParty?.gst_registration_type || alteringVoucher.gst_registration_type || (resolvedAlterGstin ? "Regular" : "Unregistered")) as typeof partyRegType)
    );
    setPartyPhone(matchedAlterParty?.phone || "");
    setPartyEmail(matchedAlterParty?.email || "");
    setPartyGstin(resolvedAlterGstin);
    setPartyPan(matchedAlterParty?.pan || (resolvedAlterGstin.length >= 12 ? resolvedAlterGstin.slice(2, 12) : ""));
    if (matchedAlterParty?.state) setBuyerState(matchedAlterParty.state);
    if (matchedAlterParty?.address) setBuyerAddress(matchedAlterParty.address);
    const matchedAlterPin = normalizePincode(matchedAlterParty?.pincode || extractPincodeFromText(matchedAlterParty?.address));
    setPartyPincode(matchedAlterPin);
    const alterNarr = alteringVoucher.narration || "";
    setNarration(alterNarr);
    const refFromNarr = alterNarr.match(/\|\s*(?:Ref|PO)\s*:\s*([^|\n]+)/i)?.[1]?.trim() || "";
    if (refFromNarr) {
      setReferenceNo(refFromNarr);
    } else if (alteringVoucher.voucher_type === "SALES" && alteringVoucher.supplier_invoice_no && alteringVoucher.supplier_invoice_no !== alteringVoucher.voucher_number) {
      setReferenceNo(alteringVoucher.supplier_invoice_no);
    } else {
      setReferenceNo("");
    }
    const alterCur = (alteringVoucher.currency_code || primaryCurrency.code).trim().toUpperCase() || primaryCurrency.code;
    const alterFx = Number(alteringVoucher.exchange_rate || 1);
    const alterIsForeign = alterCur !== primaryCurrency.code;
    const alterSec = (alteringVoucher.gst_return_section || "").toUpperCase();
    const alterIsExp =
      alterSec === "EXPWP" ||
      alterSec === "EXPWOP" ||
      alterSec === "EXP" ||
      (alteringVoucher.country_of_residence || "India").trim().toLowerCase() !== "india" ||
      (alteringVoucher.gst_registration_type || "").toLowerCase().includes("export");
    const alterImpExp = Boolean(
      alteringVoucher.is_import ||
        alteringVoucher.bill_of_entry_no ||
        alterIsForeign ||
        alterIsExp
    );
    setEnableImportExport(alterImpExp);
    setApplyAs2BoeLoading(false);
    if (alterIsForeign) {
      const validFx = alterFx > 0 ? alterFx : 85.5;
      setSecondaryCurrencies((prev) => {
        if (prev.some((c) => c.code === alterCur)) return prev;
        return [
          ...prev,
          { id: `cur_${alterCur.toLowerCase()}`, code: alterCur, symbol: alterCur === "USD" ? "$" : alterCur, name: alterCur, rateToPrimary: String(validFx) },
        ];
      });
      setActiveCurrencyCode(alterCur);
      setInvoiceExchangeRate(String(validFx));
      setBoeCbicRate(String(validFx));
    } else {
      setActiveCurrencyCode(primaryCurrency.code);
      setInvoiceExchangeRate("1");
    }
    setBoeNumber(alteringVoucher.bill_of_entry_no || "");
    setBoePortCode(alteringVoucher.port_code || "");
    if (alteringVoucher.voucher_type === "PURCHASE" && (alteringVoucher.is_import || alteringVoucher.bill_of_entry_no || alterIsForeign)) {
      setSelectedSeriesId("pur_import");
    } else if (alteringVoucher.voucher_type === "SALES" && alterIsExp) {
      setSelectedSeriesId("export_sez");
      setShippingBillNo(alteringVoucher.bill_of_lading_no || alteringVoucher.bill_of_entry_no || "");
      setExportTaxMode(
        Number(alteringVoucher.gst_amount || 0) > 0 || alterSec === "EXPWP" ? "WITH_IGST" : "LUT_ZERO"
      );
    }
    setPaymentTermsDays(
      alteringVoucher.payment_terms_days && alteringVoucher.payment_terms_days > 0
        ? String(alteringVoucher.payment_terms_days)
        : ""
    );
    setManualDueDate(
      alteringVoucher.due_date && /^\d{4}-\d{2}-\d{2}$/.test(alteringVoucher.due_date)
        ? alteringVoucher.due_date
        : ""
    );
    if (alteringVoucher.from_pincode) setFromPincode(alteringVoucher.from_pincode);
    if (alteringVoucher.to_pincode) setToPincode(alteringVoucher.to_pincode);
    if (typeof alteringVoucher.distance_km === "number" && alteringVoucher.distance_km > 0) {
      setEwbDistanceKm(String(alteringVoucher.distance_km));
    }
    setSavedInvoice({
      id: alteringVoucher.id,
      voucher_number: alteringVoucher.voucher_number,
      eway_bill_no: alteringVoucher.eway_bill_no || undefined,
      eway_date: (alteringVoucher as { eway_date?: string }).eway_date || undefined,
      eway_valid_until: (alteringVoucher as { eway_valid_until?: string }).eway_valid_until || undefined,
      eway_qr_payload: (alteringVoucher as { eway_qr_payload?: string }).eway_qr_payload || undefined,
      irn_no: (alteringVoucher as { irn_no?: string }).irn_no || undefined,
      irn_ack_no: (alteringVoucher as { irn_ack_no?: string }).irn_ack_no || undefined,
      irn_ack_date: (alteringVoucher as { irn_ack_date?: string }).irn_ack_date || undefined,
      irn_signed_qr: (alteringVoucher as { irn_signed_qr?: string }).irn_signed_qr || undefined,
      public_share_id: (alteringVoucher as { public_share_id?: string }).public_share_id || undefined,
    });
    if (alteringVoucher.voucher_type === "JOURNAL" && alteringLines.length >= 2) {
      setJvRows(
        alteringLines.map((l, idx) => ({
          id: `alt_jv_${idx}_${l.id}`,
          side: Number(l.debit) > 0 ? "Dr" : "Cr",
          accountId: l.account_id,
          amount: String(Number(l.debit) > 0 ? Number(l.debit) : Number(l.credit)),
          refNote: l.item_description || l.description || "",
          hsnCode: l.hsn_code || "",
          gstRate: Number(l.gst_rate || 0),
          isRcm: Boolean(l.is_rcm),
        }))
      );
      if (
        Number(alteringVoucher.gst_amount || 0) > 0 ||
        alteringVoucher.is_import ||
        Boolean(alteringVoucher.bill_of_entry_no)
      ) {
        setJvMode("GST");
        const alterIsImport = Boolean(alteringVoucher.is_import || alteringVoucher.bill_of_entry_no);
        const alterNature = alterIsImport
          ? "IMPORT_IGST_ADJ"
          : Number(alteringVoucher.igst_amount || 0) > 0 ||
              Number(alteringVoucher.cgst_amount || 0) > 0 ||
              Number(alteringVoucher.sgst_amount || 0) > 0
            ? alteringVoucher.voucher_sub_type === "SALES_TAX_INVOICE"
              ? "SALES_TAX_INVOICE"
              : alteringVoucher.voucher_sub_type === "RCM_LIABILITY"
                ? "RCM_LIABILITY"
                : alteringVoucher.voucher_sub_type === "ITC_REVERSAL"
                  ? "ITC_REVERSAL"
                  : alteringVoucher.voucher_sub_type === "OUTPUT_GST_ADJ"
                    ? "OUTPUT_GST_ADJ"
                    : alteringVoucher.voucher_sub_type === "PURCHASE_TAX_INVOICE"
                      ? "PURCHASE_TAX_INVOICE"
                      : "ITC_CLAIM"
            : "ITC_CLAIM";
        const seeded = createDefaultGstConfig({
          mode: "JOURNAL",
          accounts,
          entityGstin: currentEntity?.gstin,
          entityState: currentEntity?.state_code ? getGstStateName(currentEntity.state_code) : null,
          postingDate: alteringVoucher.posting_date,
          initialNature: alterNature,
          initialParty: matchedAlterParty ?? null,
          initialPartyName: alteringVoucher.party_name || "",
          initialPartyGstin: resolvedAlterGstin,
          initialPartyRegType: matchedAlterParty?.gst_registration_type || alteringVoucher.gst_registration_type,
          initialPartyState: matchedAlterParty?.state || alteringVoucher.place_of_supply || "",
          initialPartyAddress: matchedAlterParty?.address || "",
          initialPartyPincode: matchedAlterPin,
          initialPartyPan: matchedAlterParty?.pan || "",
          initialCountry: alteringVoucher.country_of_residence || "India",
          initialAmount: Number(alteringVoucher.taxable_amount || 0) > 0 ? String(Number(alteringVoucher.taxable_amount)) : "",
          initialReferenceNo: alteringVoucher.supplier_invoice_no || "",
          initialNarration: alteringVoucher.narration || "",
        });
        const firstHsnLine = alteringLines.find((l) => (l.hsn_code || "").trim());
        const firstRateLine = alteringLines.find((l) => Number(l.gst_rate || 0) > 0);
        setJvGstConfig({
          ...seeded,
          referenceDate: alteringVoucher.supplier_invoice_date || alteringVoucher.posting_date,
          placeOfSupply: alteringVoucher.place_of_supply || seeded.placeOfSupply,
          supplyMode: alterIsImport
            ? "IMPORT"
            : Number(alteringVoucher.igst_amount || 0) > 0
              ? "INTER"
              : "INTRA",
          isImport: alterIsImport,
          isRcm: Boolean(alteringVoucher.is_rcm),
          isEligibleForItc: alteringVoucher.is_eligible_for_itc !== false,
          billOfEntryNo: alteringVoucher.bill_of_entry_no || "",
          billOfEntryDate: alteringVoucher.bill_of_entry_date || alteringVoucher.posting_date,
          portCode: alteringVoucher.port_code || "",
          assessableValue:
            Number(alteringVoucher.assessable_value || 0) > 0
              ? String(Number(alteringVoucher.assessable_value))
              : "",
          hsnSac: firstHsnLine?.hsn_code || "",
          gstRate: firstRateLine ? String(Number(firstRateLine.gst_rate)) : seeded.gstRate,
          cessAmount: Number(alteringVoucher.cess_amount || 0) > 0 ? String(Number(alteringVoucher.cess_amount)) : "",
        });
      } else {
        setJvMode("NON_GST");
        setJvGstApplied(null);
      }
    } else if (alteringInventoryLines.length > 0) {
      const firstLedger = alteringInventoryLines[0]?.accounting_ledger_id;
      if (firstLedger) setMainLedgerId(firstLedger);
      const itemLedgerIds = new Set(
        alteringInventoryLines.map((il) => il.accounting_ledger_id).filter((x): x is string => Boolean(x))
      );
      const alterExtracted = extractSafeAlterAdditionalLedgers({
        isSales,
        alteringLines,
        accounts,
        partyName: alteringVoucher.party_name || "",
        itemLedgerIds,
        voucherTaxableAmount: Number(alteringVoucher.taxable_amount || 0),
        isForeignImport: alterIsForeign,
        fxRate: alterFx > 0 ? alterFx : 1,
        skipBoeDutyLines: Boolean(alterImpExp && !isSales),
      });
      const restoredCharges: AdditionalLedgerRow[] = alterExtracted.charges;
      const altBcdSum = alterExtracted.boeBcdSum;
      const altSwsSum = alterExtracted.boeSwsSum;
      const altIgstSum = alterExtracted.boeIgstSum;
      const altDutyPayableSum = alterExtracted.boeDutyPayableSum;
      if (alterImpExp && !isSales && (altBcdSum > 0 || altSwsSum > 0 || altDutyPayableSum > 0)) {
        setBoeDutySeparateMode(true);
        setBoeBcdInr(altBcdSum > 0 ? String(Number(altBcdSum.toFixed(2))) : "");
        setBoeSwsInr(altSwsSum > 0 ? String(Number(altSwsSum.toFixed(2))) : "");
        setBoeExplicitIgstInr(altIgstSum > 0 ? String(Number(altIgstSum.toFixed(2))) : "");
      }
      setAdditionalLedgers(restoredCharges);

      setRows(
        alteringInventoryLines.map((il, idx) => {
          const unitCode = il.unit_code || "PCS";
          const qtyStr = String(Number(il.qty || 0));
          const altQtyNum = Number(il.alt_qty || 0);
          const altUnitCode = il.alt_unit_code || "";
          const rateUnit = il.rate_unit_code || unitCode;
          const billingQtyForLine =
            altUnitCode && normalizeUnitSymbol(rateUnit) === normalizeUnitSymbol(altUnitCode) && altQtyNum > 0
              ? altQtyNum
              : Number(il.qty || 0);
          const rawRate = Number(il.rate || 0);
          const lineTaxInr = Math.abs(Number(il.taxable_amount || 0));
          const lineFxAmt = Math.abs(Number(il.forex_amount || 0));
          const lineAssessInr = Math.abs(Number(il.assessable_value || 0));
          const expectedFxUnit = lineFxAmt > 0 && billingQtyForLine > 0 ? lineFxAmt / billingQtyForLine : 0;
          let lineRate = rawRate;
          if (alterIsForeign && alterFx > 1) {
            if (expectedFxUnit > 0) {
              // Always trust exact XML forex_amount / billingQty (handles micro-unit items like 33.8M PCS rounded to ₹0.01)
              lineRate = Number(expectedFxUnit.toFixed(8));
            } else if (lineTaxInr > 0 && billingQtyForLine > 0) {
              lineRate = Number((lineTaxInr / alterFx / billingQtyForLine).toFixed(8));
            } else if (rawRate > 0) {
              lineRate = Number((rawRate / alterFx).toFixed(8));
            }
          }
          const hasSeparateAssessable =
            lineAssessInr > 0 && Math.abs(lineAssessInr - lineTaxInr) > 0.5;
          const rateStr = String(lineRate);
          const gstStr = String(Number(il.gst_rate || 0));
          const gdName = il.godown_name || "Main Location";
          const matchedJl = alteringLines.find(
            (jl) =>
              jl.item_description &&
              jl.item_description.includes("\n") &&
              jl.item_description.split("\n")[0].trim().toLowerCase() === (il.item_name || "").trim().toLowerCase()
          );
          const restoredExtraDesc = matchedJl?.item_description
            ? matchedJl.item_description.slice(matchedJl.item_description.indexOf("\n") + 1).trim()
            : "";
          return {
            id: `alt_inv_${idx}_${il.id || idx}`,
            description: il.item_name || "Stock Item",
            showExtraDesc: Boolean(restoredExtraDesc),
            extraDescription: restoredExtraDesc,
            godown: gdName,
            godowns: [
              {
                id: `alt_gd_${idx}`,
                godown: gdName,
                qty: qtyStr,
                rate: rateStr,
                unit: unitCode,
              },
            ],
            hsnCode: il.hsn_code || "",
            hsnDescription: "",
            supplyType: "Goods",
            taxabilityType: Number(il.gst_rate || 0) > 0 ? "Taxable" : "Exempt",
            natureOfTransaction: "System Inferred",
            salesLedgerId: il.accounting_ledger_id || resolvedMainLedgerId,
            taxLedgerId: "",
            qty: qtyStr,
            unit: unitCode,
            unitLocked: true,
            altQty: altQtyNum > 0 ? String(altQtyNum) : "",
            altUnit: altUnitCode,
            rateUnitCode: rateUnit,
            altManualOverride: altQtyNum > 0,
            altSourceLabel: altQtyNum > 0 ? "Saved on Bill" : "",
            extraUnitValues: altUnitCode && altQtyNum > 0 ? { [altUnitCode]: String(altQtyNum) } : {},
            rate: rateStr,
            discountPct: String(Number(il.discount_pct || 0)),
            useCustomTaxable: hasSeparateAssessable,
            customTaxableValue: hasSeparateAssessable ? String(Number(lineAssessInr.toFixed(2))) : "",
            gstRate: gstStr,
            cessRate: "0",
            isRcm: Boolean(alteringVoucher.is_rcm),
          };
        })
      );
    } else {
      setAdditionalLedgers([]);
      const revAccIds = new Set(
        accounts
          .filter(
            (a) =>
              a.account_group === (isSales ? "REVENUE" : "EXPENSE") ||
              /purchase|sales|import|export|direct/i.test(`${a.name} ${a.sub_group} ${a.parent_group_name}`)
          )
          .map((a) => a.id)
      );
      const itemLines = alteringLines.filter(
        (l) => revAccIds.has(l.account_id) && Number(isSales ? l.credit : l.debit) > 0
      );
      if (itemLines.length > 0) {
        setMainLedgerId(itemLines[0].account_id);
        setRows(
          itemLines.map((l, idx) => {
            const rawDesc = l.item_description || l.description || "Supply Item";
            const nlIdx = rawDesc.indexOf("\n");
            const mainTitle = nlIdx >= 0 ? rawDesc.slice(0, nlIdx) : rawDesc;
            const extraDesc = nlIdx >= 0 ? rawDesc.slice(nlIdx + 1) : "";
            const amtVal = Number(isSales ? l.credit : l.debit);
            const displayAmt = alterIsForeign && alterFx > 1 ? Number((amtVal / alterFx).toFixed(6)) : amtVal;
            return {
              id: `alt_${idx}_${l.id}`,
              description: mainTitle,
              showExtraDesc: Boolean(extraDesc.trim()),
              extraDescription: extraDesc,
              godown: "Main Location",
              godowns: [
                {
                  id: `alt_gd_${idx}`,
                  godown: "Main Location",
                  qty: "1",
                  rate: String(displayAmt),
                  unit: "pcs",
                },
              ],
              hsnCode: l.hsn_code || "",
              hsnDescription: "",
              supplyType: "Goods",
              taxabilityType: Number(l.gst_rate) > 0 ? "Taxable" : "Exempt",
              natureOfTransaction: "System Inferred",
              salesLedgerId: l.account_id,
              taxLedgerId: "",
              qty: "1",
              unit: "pcs",
              altQty: "",
              altUnit: "",
              rateUnitCode: "pcs",
              extraUnitValues: {},
              rate: String(displayAmt),
              discountPct: "0",
              useCustomTaxable: false,
              customTaxableValue: "",
              gstRate: String(Number(l.gst_rate || 0)),
              cessRate: "0",
              isRcm: Boolean(l.is_rcm),
            };
          })
        );
      }
    }
  } else if (!alteringVoucher && loadedAlterId) {
    setLoadedAlterId(null);
  }

  const partyGlBalance = useMemo(() => {
    const row = trialBalance.find((t) => t.accountId === resolvedPartyGlId);
    return row ? row.netBalance : 0;
  }, [trialBalance, resolvedPartyGlId]);

  const dedupedParties = useMemo(() => {
    const canonPartyName = (raw: string) =>
      String(raw || "")
        .toLowerCase()
        .replace(/\bprivate\b/g, "pvt")
        .replace(/\blimited\b/g, "ltd")
        .replace(/\band\b/g, " ")
        .replace(/[&.,'"()\-_/]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
    const ordered = [...parties].sort((a, b) => {
      const aMine = currentEntity?.id && a.entity_id === currentEntity.id ? 0 : 1;
      const bMine = currentEntity?.id && b.entity_id === currentEntity.id ? 0 : 1;
      return aMine - bMine;
    });
    const seen = new Set<string>();
    const out: PartyProfile[] = [];
    for (const p of ordered) {
      const g = (p.gstin || "").trim().toUpperCase();
      const cn = canonPartyName(p.name);
      const key = g ? `G:${g}::${cn}` : `N:${cn}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(p);
    }
    return out;
  }, [parties, currentEntity?.id]);

  const dedupedInventoryItems = useMemo(() => {
    const ordered = [...inventoryItems].sort((a, b) => {
      const aMine = currentEntity?.id && a.entity_id === currentEntity.id ? 0 : 1;
      const bMine = currentEntity?.id && b.entity_id === currentEntity.id ? 0 : 1;
      return aMine - bMine;
    });
    const seen = new Set<string>();
    const out: InventoryItem[] = [];
    for (const it of ordered) {
      const key = `${it.name.trim().toLowerCase()}::${(it.hsn_code || "").trim()}::${(it.unit || "").trim().toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(it);
    }
    return out;
  }, [inventoryItems, currentEntity?.id]);

  function getPartyDisplayPan(p: { pan?: string | null; gstin?: string | null }): string {
    const cleanPan = (p.pan || "").trim().toUpperCase();
    if (/^[A-Z]{5}\d{4}[A-Z]$/.test(cleanPan)) return cleanPan;
    const cleanGst = (p.gstin || "").trim().toUpperCase();
    if (cleanGst.length >= 12 && /^[A-Z]{5}\d{4}[A-Z]$/.test(cleanGst.slice(2, 12))) {
      return cleanGst.slice(2, 12);
    }
    return cleanPan;
  }

  function getPartyFuzzyFields(p: PartyProfile): Array<string | null | undefined> {
    return [
      p.name,
      p.gstin,
      getPartyDisplayPan(p),
      p.pan,
      p.party_code,
      p.group_ledger_name,
      p.phone,
      p.state,
    ];
  }

  const filteredParties = useMemo(() => {
    return filterAndRankFuzzy(dedupedParties, partyQuery, (p) => getPartyFuzzyFields(p));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dedupedParties, partyQuery]);

  const ownState = (currentEntity?.gstin ?? "").slice(0, 2);
  const partyStateCode = partyGstin.trim().slice(0, 2);
  const isInterState =
    supplyMode === "INTER"
      ? true
      : supplyMode === "INTRA"
        ? false
        : Boolean(
            enableImportExport ||
              activeSeries.id === "pur_import" ||
              activeSeries.id === "export_sez" ||
              (ownState && partyStateCode && ownState !== partyStateCode)
          );
  const placeOfSupplyLabel = partyStateCode
    ? `${partyStateCode} - ${GST_STATE_NAMES[partyStateCode] ?? buyerState}`
    : enableImportExport || activeSeries.id === "export_sez"
      ? "96 - Foreign / Import-Export"
      : buyerState || GST_STATE_NAMES[ownState] || "Delhi";

  const computed = useMemo(() => {
    const isBillOfSupply =
      !isGstActive ||
      activeSeries.docType === "BILL_OF_SUPPLY" ||
      (isSales && (enableImportExport || activeSeries.id === "export_sez") && exportTaxMode === "LUT_ZERO");

    const fxRateSafe = activeCurrency.isSecondary ? Math.max(0.0001, activeCurrency.rateToPrimary) : 1;
    const rowDetails = rows.map((r) => {
      const qty = Math.max(0, Number(r.qty) || 0);
      const altQtyNum = Math.max(0, Number(r.altQty) || 0);
      const rate = Math.max(0, Number(r.rate) || 0);
      const disc = Math.min(100, Math.max(0, Number(r.discountPct) || 0));
      const pNorm = normalizeUnitSymbol(r.unit);
      const aNorm = normalizeUnitSymbol(r.altUnit || "");
      const ruNorm = normalizeUnitSymbol(r.rateUnitCode || r.unit);
      const pricedPerAlt = Boolean(ruNorm && aNorm && ruNorm === aNorm && ruNorm !== pNorm && altQtyNum > 0);
      const billingQty = pricedPerAlt ? altQtyNum : qty;
      const isRowExempt = isBillOfSupply || r.taxabilityType !== "Taxable";
      const gstPct = isRowExempt ? 0 : Math.max(0, Number(r.gstRate) || 0);
      const cessPct = isRowExempt ? 0 : Math.max(0, Number(r.cessRate) || 0);
      const txValue = Number((billingQty * rate * (1 - disc / 100)).toFixed(2));
      const txValueInr = Number((txValue * fxRateSafe).toFixed(2));
      // Sec 15 / BOE customTaxableValue is always stored in primary INR ₹
      const taxableValueInr = r.useCustomTaxable && Number(r.customTaxableValue) > 0
        ? Math.max(0, Number(r.customTaxableValue) || 0)
        : txValueInr;
      const taxableValue = activeCurrency.isSecondary
        ? Number((taxableValueInr / fxRateSafe).toFixed(2))
        : taxableValueInr;
      const gstOnlyAmt = Number(((taxableValue * gstPct) / 100).toFixed(2));
      const cessAmt = Number(((taxableValue * cessPct) / 100).toFixed(2));
      const gstAmt = Number((gstOnlyAmt + cessAmt).toFixed(2));
      const igstAmt = isInterState ? gstOnlyAmt : 0;
      const cgstAmt = isInterState ? 0 : Number((gstOnlyAmt / 2).toFixed(2));
      const sgstAmt = isInterState ? 0 : Number((gstOnlyAmt - cgstAmt).toFixed(2));
      return {
        ...r,
        qtyNum: qty,
        altQtyNum,
        pricedPerAlt,
        rateNum: rate,
        txValue,
        taxableValue,
        taxableValueInr,
        gstPct,
        cessPct,
        cessAmt,
        gstAmt,
        igstAmt,
        cgstAmt,
        sgstAmt,
        lineTotal: Number((txValue + (r.isRcm ? 0 : gstAmt)).toFixed(2)),
      };
    });

    const addDetails = additionalLedgers.map((a) => {
      const amt = Math.max(0, Number(a.amount) || 0);
      const signedAmt = a.kind === "DISCOUNT" ? -amt : amt;
      const gstPct = isBillOfSupply || !a.isTaxable ? 0 : Math.max(0, Number(a.gstRate) || 0);
      const taxableBasis = a.useCustomTaxable
        ? (a.kind === "DISCOUNT" ? -1 : 1) * Math.max(0, Number(a.customTaxableValue) || 0)
        : signedAmt;
      const taxAmt = Number(((taxableBasis * gstPct) / 100).toFixed(2));
      return {
        ...a,
        amt,
        signedAmt,
        taxableBasis,
        gstPct,
        taxAmt,
      };
    });

    const itemsSubtotal = Number(rowDetails.reduce((s, r) => s + r.txValue, 0).toFixed(2));
    const additionalChargesNet = Number(addDetails.reduce((s, a) => s + a.signedAmt, 0).toFixed(2));
    const additionalTaxNet = Number(addDetails.reduce((s, a) => s + a.taxAmt, 0).toFixed(2));
    const additionalChargesPositive = Number(
      addDetails.filter((a) => a.kind === "CHARGE").reduce((s, a) => s + a.amt, 0).toFixed(2)
    );
    const additionalDiscountsPositive = Number(
      addDetails.filter((a) => a.kind === "DISCOUNT").reduce((s, a) => s + a.amt, 0).toFixed(2)
    );

    const goodsTaxableTotal = Number(rowDetails.reduce((s, r) => s + r.taxableValue, 0).toFixed(2));
    const cgstTotal = Number(
      (
        rowDetails.filter((r) => !r.isRcm).reduce((s, r) => s + r.cgstAmt, 0) +
        (isInterState ? 0 : additionalTaxNet / 2)
      ).toFixed(2)
    );
    const sgstTotal = Number(
      (
        rowDetails.filter((r) => !r.isRcm).reduce((s, r) => s + r.sgstAmt, 0) +
        (isInterState ? 0 : additionalTaxNet / 2)
      ).toFixed(2)
    );
    const igstTotal = Number(
      (
        rowDetails.filter((r) => !r.isRcm).reduce((s, r) => s + r.igstAmt, 0) +
        (isInterState ? additionalTaxNet : 0)
      ).toFixed(2)
    );
    const cessTotal = Number(rowDetails.filter((r) => !r.isRcm).reduce((s, r) => s + r.cessAmt, 0).toFixed(2));
    const invoiceGstTotal = Number((cgstTotal + sgstTotal + igstTotal + cessTotal).toFixed(2));
    const rcmGstTotal = Number(rowDetails.filter((r) => r.isRcm).reduce((s, r) => s + r.gstAmt, 0).toFixed(2));
    const isForeignImportNoGst =
      !isSales && (enableImportExport || activeSeries.id === "pur_import") && (boeDutySeparateMode || applyAs2BoeLoading);
    const gstForPartyGrandTotal = isForeignImportNoGst ? 0 : invoiceGstTotal;
    const rawTotal = itemsSubtotal + additionalChargesNet + gstForPartyGrandTotal;
    const roundVal = autoRoundOff
      ? Number((Math.round(rawTotal) - rawTotal).toFixed(2))
      : Number(manualRoundOff) || 0;
    const grandTotal = Number(Math.max(0, rawTotal + roundVal).toFixed(2));
    const tdsVal = Number((((itemsSubtotal + additionalChargesNet) * (Number(tdsRate) || 0)) / 100).toFixed(2));
    const fxRate = activeCurrency.isSecondary ? activeCurrency.rateToPrimary : 1;
    const grandTotalPrimary = Number((grandTotal * fxRate).toFixed(2));
    const perRowCustomDuty = Number(
      rowDetails
        .reduce((s, r) => s + (r.txValue * fxRate * (Number(r.customDutyRate) || 0)) / 100, 0)
        .toFixed(2)
    );

    // Customs Bill of Entry (BOE) Valuation: Supports BOTH Tally XML Separate Duty Payable & AS-2 Landed Valuation
    const cbicFx = activeCurrency.isSecondary ? (Number(boeCbicRate) || fxRate) : 1;
    const fobInr = Number((itemsSubtotal * fxRate).toFixed(2));
    const freightInsInr = Number((Number(boeFreightInsInr) || 0).toFixed(2));
    const rowCustomAssessableSum = Number(
      rowDetails
        .reduce(
          (s, r) =>
            s + (r.useCustomTaxable && Number(r.customTaxableValue) > 0 ? Number(r.customTaxableValue) : 0),
          0
        )
        .toFixed(2)
    );
    const assessableValueInr =
      isForeignImportNoGst && rowCustomAssessableSum > 0
        ? rowCustomAssessableSum
        : Number((itemsSubtotal * cbicFx + freightInsInr).toFixed(2));
    const bcdAmt =
      boeBcdInr.trim() !== "" && Number(boeBcdInr) >= 0
        ? Number(boeBcdInr)
        : Number(((assessableValueInr * (Number(boeBcdPct) || 0)) / 100).toFixed(2));
    const swsAmt =
      boeSwsInr.trim() !== "" && Number(boeSwsInr) >= 0
        ? Number(boeSwsInr)
        : Number(((bcdAmt * (Number(boeSwsPct) || 0)) / 100).toFixed(2));
    const caidcAmt = Number(boeCaidcInr) || 0;
    const fineAmt = Number(boeFineInr) || 0;
    const as2NonCreditableDuty = Number((bcdAmt + swsAmt + caidcAmt).toFixed(2));
    // Avoid double-adding BCD+SWS when rowCustomAssessableSum already holds Sec 3(7) Taxable Value (AV+BCD+SWS)
    const rowAlreadyIncludesDuty =
      isForeignImportNoGst &&
      rowDetails.some(
        (r) =>
          r.useCustomTaxable &&
          Number(r.customTaxableValue) > 0 &&
          (Number(r.boeBcdAmt) || 0) + (Number(r.boeSwsAmt) || 0) > 0
      );
    const igstCustomsBase = rowAlreadyIncludesDuty
      ? assessableValueInr
      : Number((assessableValueInr + as2NonCreditableDuty).toFixed(2));
    const rowBoeIgstSum = Number(
      rowDetails.reduce((s, r) => s + (Number(r.boeIgstAmt) || 0), 0).toFixed(2)
    );
    const boeIgstItcAmt =
      boeExplicitIgstInr.trim() !== "" && Number(boeExplicitIgstInr) >= 0
        ? Number(boeExplicitIgstInr)
        : rowBoeIgstSum > 0
          ? rowBoeIgstSum
          : Number(((igstCustomsBase * (Number(boeIgstPct) || 0)) / 100).toFixed(2));
    const as2LandedCost = Number((fobInr + freightInsInr + as2NonCreditableDuty).toFixed(2));
    const totalCustomsChallan = Number((as2NonCreditableDuty + boeIgstItcAmt + fineAmt).toFixed(2));
    const customDutyTotal = (boeDutySeparateMode || applyAs2BoeLoading) && !isSales ? totalCustomsChallan : perRowCustomDuty;

    return {
      isBillOfSupply,
      rowDetails,
      addDetails,
      itemsSubtotal,
      additionalChargesNet,
      additionalChargesPositive,
      additionalDiscountsPositive,
      goodsTaxableTotal,
      cgstTotal,
      sgstTotal,
      igstTotal,
      cessTotal,
      invoiceGstTotal,
      rcmGstTotal,
      roundVal,
      grandTotal,
      fxRate,
      grandTotalPrimary,
      customDutyTotal,
      fobInr,
      freightInsInr,
      assessableValueInr,
      bcdAmt,
      swsAmt,
      caidcAmt,
      fineAmt,
      as2NonCreditableDuty,
      boeIgstItcAmt,
      as2LandedCost,
      totalCustomsChallan,
      tdsVal,
    };
  }, [
    isGstActive,
    isSales,
    enableImportExport,
    activeSeries.id,
    activeSeries.docType,
    exportTaxMode,
    rows,
    additionalLedgers,
    isInterState,
    autoRoundOff,
    manualRoundOff,
    tdsRate,
    activeCurrency,
    boeCbicRate,
    boeFreightInsInr,
    boeBcdPct,
    boeSwsPct,
    boeIgstPct,
    applyAs2BoeLoading,
    boeDutySeparateMode,
    boeBcdInr,
    boeSwsInr,
    boeCaidcInr,
    boeFineInr,
    boeExplicitIgstInr,
  ]);

  const jvTotals = useMemo(() => {
    const dr = Number(jvRows.filter((r) => r.side === "Dr").reduce((s, r) => s + (Number(r.amount) || 0), 0).toFixed(2));
    const cr = Number(jvRows.filter((r) => r.side === "Cr").reduce((s, r) => s + (Number(r.amount) || 0), 0).toFixed(2));
    return { dr, cr, balanced: dr > 0 && Math.abs(dr - cr) < 0.01 };
  }, [jvRows]);

  const realTimeAuto = useMemo(() => {
    const activeRow = rows.find((r) => r.id === activeItemPickerRowId) ?? rows[0];
    const descNorm = (activeRow?.description || "").trim().toLowerCase();
    const matchedItem = descNorm ? inventoryItems.find((i) => i.name.trim().toLowerCase() === descNorm) : undefined;
    const isCashInJv =
      isJournal &&
      jvRows.some((jr) => {
        const acc = accounts.find((a) => a.id === jr.accountId);
        return Boolean(acc && /\bcash\b/i.test(acc.name));
      });
    const isCashParty = /\bcash\b/i.test(partyName || "");
    const importActive = Boolean(enableImportExport || features.importExport);
    return evaluateRealTimeEntryAutomation({
      voucherType,
      isGstRegistered: isGstActive,
      isImportExport: importActive,
      companyStateCode: ownState,
      partyName,
      partyGstin,
      placeOfSupply: buyerState,
      narration,
      itemDescriptions: rows.map((r) => r.description).filter(Boolean),
      grandTotalInr: isJournal ? jvTotals.dr : computed.grandTotalPrimary,
      isCashLedgerSelected: isCashInJv || isCashParty,
      selectedItemUnit: matchedItem?.unit ?? activeRow?.unit,
      selectedItemUnitLocked: Boolean(matchedItem?.is_unit_locked || activeRow?.unitLocked),
      accounts,
      historicalVouchers: allVouchers,
      historicalJournalLines: allJournalLines,
    });
  }, [
    rows,
    activeItemPickerRowId,
    inventoryItems,
    isJournal,
    jvRows,
    accounts,
    partyName,
    voucherType,
    isGstActive,
    enableImportExport,
    features.importExport,
    ownState,
    partyGstin,
    buyerState,
    narration,
    jvTotals.dr,
    computed.grandTotalPrimary,
    allVouchers,
    allJournalLines,
  ]);

  function applyPredictedLedger(accountId: string, preferredSide?: "Dr" | "Cr") {
    if (isJournal) {
      const targetSide = preferredSide ?? "Dr";
      setJvRows((prev) => {
        const idx = prev.findIndex((x) => x.side === targetSide);
        if (idx >= 0) {
          return prev.map((x, i) => (i === idx ? { ...x, accountId } : x));
        }
        return [
          ...prev,
          { id: `jv_${Date.now()}`, side: targetSide, accountId, amount: String(jvTotals.dr || 0), refNote: "" },
        ];
      });
      onStatus("Predictive Ledger applied to Journal Entry!");
      return;
    }
    setMainLedgerId(accountId);
    onStatus("Predictive Accounting Ledger mapped!");
  }

  function applyPredictedJvPair() {
    if (!realTimeAuto.recommendedPair) return;
    const pair = realTimeAuto.recommendedPair;
    const amt = String(jvTotals.dr > 0 ? jvTotals.dr : 1000);
    setJvRows([
      { id: "jv_1", side: "Dr", accountId: pair.debitAccountId, amount: amt, refNote: "" },
      { id: "jv_2", side: "Cr", accountId: pair.creditAccountId, amount: amt, refNote: "" },
    ]);
    onStatus(`Auto-mapped Journal Pair: Dr ${pair.debitAccountName} / Cr ${pair.creditAccountName}`);
  }

  const sjTotals = useMemo(() => {
    const sourceTotal = Number(sjSourceRows.reduce((s, r) => s + (Number(r.qty) || 0) * (Number(r.rate) || 0), 0).toFixed(2));
    const destTotal = Number(sjDestRows.reduce((s, r) => s + (Number(r.qty) || 0) * (Number(r.rate) || 0), 0).toFixed(2));
    return { sourceTotal, destTotal };
  }, [sjSourceRows, sjDestRows]);

  function updateRow(id: string, patch: Partial<InvoiceItemRow>) {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  function syncRowGodowns(rowId: string, nextGodowns: GodownAllocation[]) {
    const clean = nextGodowns.length > 0 ? nextGodowns : [{ id: `gd_${Date.now()}`, godown: "Main Location", qty: "1", rate: "0", unit: "pcs" }];
    const existingRow = rows.find((x) => x.id === rowId);
    const totalQty = clean.reduce((s, g) => s + Math.max(0, Number(g.qty) || 0), 0);
    const totalValue = clean.reduce((s, g) => s + (Math.max(0, Number(g.qty) || 0) * Math.max(0, Number(g.rate) || 0)), 0);
    const avgRate = totalQty > 0 ? Number((totalValue / totalQty).toFixed(2)) : Math.max(0, Number(clean[0]?.rate) || 0);
    const primaryUnit = clean[0]?.unit || existingRow?.unit || "pcs";
    const godownLabel =
      clean.length === 1
        ? clean[0].godown || "Main Location"
        : clean.map((g) => `${g.godown || "Main"} (${g.qty})`).join(", ");
    const autoAlt = computeAutoAltForQty({
      itemName: existingRow?.description || "",
      primaryQty: totalQty,
      primaryUnit,
      preferredAltUnit: existingRow?.altUnit,
      manualOverride: existingRow?.altManualOverride,
      currentAltQty: existingRow?.altQty,
    });
    updateRow(rowId, {
      godowns: clean,
      godown: godownLabel,
      qty: String(totalQty || 0),
      rate: String(avgRate),
      unit: primaryUnit,
      ...(autoAlt.altUnit
        ? {
            altUnit: autoAlt.altUnit,
            altQty: autoAlt.altQty,
            altSourceLabel: autoAlt.altSourceLabel,
            extraUnitValues: {
              ...(existingRow?.extraUnitValues ?? {}),
              ...(autoAlt.altQty ? { [autoAlt.altUnit]: autoAlt.altQty } : {}),
            },
          }
        : {}),
    });
  }

  function addAdditionalLedgerRow(kind: "CHARGE" | "DISCOUNT") {
    const defaultAcc =
      additionalEligibleLedgers.find((a) =>
        kind === "DISCOUNT"
          ? a.name.toLowerCase().includes("discount")
          : a.name.toLowerCase().includes("freight") || a.name.toLowerCase().includes("charge")
      ) ?? additionalEligibleLedgers[0];
    setAdditionalLedgers((prev) => [
      ...prev,
      {
        id: `add_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
        accountId: defaultAcc?.id ?? resolvedMainLedgerId,
        label: kind === "DISCOUNT" ? "Additional Discount" : defaultAcc?.name ?? "Shipping / Packing Charges",
        kind,
        amount: "0",
        isTaxable: isGstActive,
        gstRate: isGstActive ? "18" : "0",
        useCustomTaxable: false,
        customTaxableValue: "",
      },
    ]);
  }

  const duplicatePartyBillVoucher = useMemo(() => {
    if (isSales || !supplierInvoiceNo.trim() || !partyName.trim()) return null;
    const normBill = supplierInvoiceNo.trim().toLowerCase();
    const normParty = partyName.trim().toLowerCase();
    const fyStart = currentEntity?.financial_year_start || `${postingDate.slice(0, 4)}-04-01`;
    const fyEnd = currentEntity?.financial_year_end || `${Number(postingDate.slice(0, 4)) + 1}-03-31`;
    const fyRange =
      postingDate >= fyStart && postingDate <= fyEnd
        ? { s: fyStart, e: fyEnd }
        : (() => {
            const dt = new Date(`${postingDate}T00:00:00Z`);
            const yr = dt.getUTCMonth() >= 3 ? dt.getUTCFullYear() : dt.getUTCFullYear() - 1;
            return { s: `${yr}-04-01`, e: `${yr + 1}-03-31` };
          })();
    return (
      allVouchers.find(
        (v) =>
          v.id !== alteringVoucher?.id &&
          (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") &&
          v.posting_date >= fyRange.s &&
          v.posting_date <= fyRange.e &&
          (v.party_name || "").trim().toLowerCase() === normParty &&
          (v.supplier_invoice_no || "").trim().toLowerCase() === normBill
      ) ?? null
    );
  }, [isSales, supplierInvoiceNo, partyName, currentEntity, postingDate, allVouchers, alteringVoucher?.id]);

  function openCreateLedgerModal(
    target: "MAIN" | "ADD_ROW" | "JV" | "TAX",
    defaultName = "",
    defaultGroup: "ASSET" | "LIABILITY" | "EQUITY" | "REVENUE" | "EXPENSE" = isSales ? "REVENUE" : "EXPENSE",
    defaultSub = isSales ? "Direct Incomes / Sales" : "Purchase Accounts"
  ) {
    setEditingAccountId(null);
    setNewLedgerName(defaultName);
    setNewLedgerCode("");
    setNewLedgerGroup(defaultGroup);
    setNewLedgerSubGroup(defaultSub);
    setNewLedgerOpeningBalance("0");
    setNewLedgerEffectiveFrom(currentEntity?.books_beginning_from || "2026-04-01");
    setShowNewLedgerModal(target);
  }

  function openEditLedgerModal(accountId: string, target: "MAIN" | "ADD_ROW" | "JV" | "TAX" = "MAIN") {
    const acc = accounts.find((a) => a.id === accountId);
    if (!acc) return;
    setEditingAccountId(acc.id);
    setNewLedgerName(acc.name);
    setNewLedgerCode(acc.gl_code);
    setNewLedgerGroup(acc.account_group as typeof newLedgerGroup);
    setNewLedgerSubGroup(acc.sub_group || "General");
    setNewLedgerOpeningBalance(String(Number(acc.opening_balance || 0)));
    setNewLedgerEffectiveFrom(
      acc.effective_from ||
        (acc.created_at ? new Date(acc.created_at).toISOString().slice(0, 10) : currentEntity?.books_beginning_from || "2026-04-01")
    );
    setShowNewLedgerModal(target);
  }

  function openCreateStockItemModal(row?: InvoiceItemRow) {
    setEditingStockItemId(null);
    setNewItemSku("");
    setNewItemName(row?.description || "");
    setNewItemDesc("");
    const defaultUnder =
      features.businessNature === "SERVICES"
        ? "Services"
        : features.goodsSubType === "MANUFACTURING"
          ? "Finished Goods"
          : "Trading Goods";
    setNewItemUnder(defaultUnder);
    const defaultHsn = row?.hsnCode || "";
    setNewItemHsn(defaultHsn);
    setNewItemHsnDesc(row?.hsnDescription || "");
    setNewItemGstRate(row?.gstRate || "18");
    setNewItemUnit(features.businessNature === "SERVICES" ? "NOS" : row?.unit || "pcs");
    setNewItemRate(row?.rate || "0");
    setNewItemOpeningQty("0");
    setOrigItemHsn("");
    setOrigItemGstRate("");
    setEnableStandardRates(false);
    setNewItemRatePeriods([]);
    setNewItemEffectiveFrom(
      currentEntity?.books_beginning_from || currentEntity?.financial_year_start || "2026-04-01"
    );
    setShowNewStockItemModal(true);
  }

  function openEditStockItemModal(it: InventoryItem) {
    setEditingStockItemId(it.id);
    setNewItemSku(it.sku);
    setNewItemName(it.name);
    setNewItemDesc(it.description || "");
    setNewItemHsn(it.hsn_code || "");
    setOrigItemHsn(it.hsn_code || "");
    setOrigItemGstRate(it.gst_rate !== null && it.gst_rate !== undefined && String(it.gst_rate).trim() !== "" ? String(Number(it.gst_rate)) : "0");
    setNewItemHsnDesc(it.description || "");
    setNewItemGstRate(it.gst_rate !== null && it.gst_rate !== undefined && String(it.gst_rate).trim() !== "" ? String(Number(it.gst_rate)) : "0");
    setNewItemUnit(it.unit || "pcs");
    setNewItemCustomUnit("");
    const existingAlts = getItemAltSpecs(it.name, it.unit || "pcs")
      .filter((u) => normalizeUnitSymbol(u.unit) !== normalizeUnitSymbol(it.unit || "pcs"))
      .slice(0, 3);
    setNewItemAltUnits(existingAlts);
    setNewItemRate(String(Number(it.avg_cost || 0)));
    setNewItemOpeningQty(String(Number(it.qty_on_hand || 0)));
    const parsedRates = parseHistoryArray<RateHistoryEntry>(it.rate_history);
    setNewItemRatePeriods(
      parsedRates.map((r, idx) => ({
        id: `rp_${idx}`,
        periodLabel: r.periodLabel || "",
        effectiveFrom: r.effectiveFrom || it.effective_from || "2026-04-01",
        effectiveTo: r.effectiveTo || "",
        rate: String(Number(r.rate || 0)),
      }))
    );
    setEnableStandardRates(
      parsedRates.some((r) => Number(r.rate) > 0 || r.source === "standard") ||
        Number(it.avg_cost || 0) > 0
    );
    setNewItemEffectiveFrom(
      it.effective_from ||
        (it.created_at ? new Date(it.created_at).toISOString().slice(0, 10) : currentEntity?.books_beginning_from || "2026-04-01")
    );
    setShowNewStockItemModal(true);
  }

  function openEditPartyModalById(partyId: string) {
    const p = parties.find((x) => x.id === partyId);
    if (!p) return;
    setEditingPartyId(p.id);
    setNewPartyName(p.name);
    setNewPartyCode(p.party_code || p.name);
    setNewPartyCodeCustom(Boolean(p.party_code && p.party_code !== p.name));
    setNewPartyGroupLedger(p.group_ledger_name || "");
    setNewPartyType((p.party_type as typeof newPartyType) || "CUSTOMER");
    setNewPartyPhone(p.phone || "");
    setNewPartyEmail(p.email || "");
    setNewPartyAddress(p.address || "");
    setNewPartyState(p.state || "");
    setNewPartyPincode(p.pincode || "");
    const pReg = (p.gst_registration_type || (p.gstin ? "Regular" : "Unregistered")) as typeof newPartyGstRegType;
    setNewPartyGstRegType(pReg);
    setNewPartyCountry(p.country_of_residence || "India");
    setNewPartyGstin(p.gstin || "");
    setNewPartyPan(p.pan || "");
    setNewPartyBankName(p.bank_name || "");
    setNewPartyBankAcc(p.bank_account_no || "");
    setNewPartyBankIfsc(p.bank_ifsc || "");
    setShowNewPartyModal(true);
  }

  function applyStockItemToRow(rowId: string, it: InventoryItem, openAllocPopup = true) {
    const targetRow = rows.find((x) => x.id === rowId);
    const asOfDate = effectiveDate || postingDate || "";
    const effectiveRateEntry = resolveEffectiveEntry<RateHistoryEntry>(
      parseHistoryArray<RateHistoryEntry>(it.rate_history),
      asOfDate,
      { effectiveFrom: it.effective_from || asOfDate, rate: Number(it.avg_cost || 0) }
    );
    const effectiveGstEntry = resolveEffectiveEntry<GstHistoryEntry>(
      parseHistoryArray<GstHistoryEntry>(it.gst_rate_history),
      asOfDate,
      { effectiveFrom: it.effective_from || asOfDate, gstRate: Number(it.gst_rate ?? 0) }
    );
    const effectiveHsnEntry = resolveEffectiveEntry<HsnHistoryEntry>(
      parseHistoryArray<HsnHistoryEntry>(it.hsn_history),
      asOfDate,
      { effectiveFrom: it.effective_from || asOfDate, hsnCode: it.hsn_code || "" }
    );
    const resolvedFromMaster = Number(effectiveRateEntry.rate ?? it.avg_cost ?? 0);
    const sameExistingItem =
      Boolean(targetRow) &&
      targetRow!.description.trim().toLowerCase() === it.name.trim().toLowerCase();
    const existingPositiveRate =
      targetRow && Number(targetRow.rate || 0) > 0 ? targetRow.rate : "";
    const baseRate =
      sameExistingItem && existingPositiveRate
        ? existingPositiveRate
        : resolvedFromMaster > 0
          ? String(resolvedFromMaster)
          : existingPositiveRate;
    const resolvedHsn = extractCleanHsCode(effectiveHsnEntry.hsnCode || it.hsn_code || "");
    const resolvedGst = String(effectiveGstEntry.gstRate ?? Number(it.gst_rate ?? 0));
    const resolvedSupplyType = inferSupplyTypeFromHsnAndCompany(resolvedHsn, features);
    const duty =
      itemCustomDutyMap[it.name]?.rate ??
      String(suggestCustomDutyRateByHsn(resolvedHsn, it.name).rate);
    const primaryQtyNum = Math.max(0, Number(targetRow?.qty || 1) || 1);
    const primaryUnit = it.unit || "pcs";
    const preserveExistingAlt = Boolean(sameExistingItem && (targetRow?.altManualOverride || Number(targetRow?.altQty || 0) > 0));
    const autoAlt = computeAutoAltForQty({
      itemName: it.name,
      primaryQty: primaryQtyNum,
      primaryUnit,
      preferredAltUnit: preserveExistingAlt ? targetRow?.altUnit : undefined,
      manualOverride: preserveExistingAlt,
      currentAltQty: preserveExistingAlt ? targetRow?.altQty : undefined,
    });
    updateRow(rowId, {
      description: it.name,
      extraDescription: (sameExistingItem && targetRow?.extraDescription) ? targetRow.extraDescription : (it.description || ""),
      hsnCode: (sameExistingItem && targetRow?.manualHsn && targetRow?.hsnCode) ? targetRow.hsnCode : resolvedHsn,
      hsnDescription: it.description || it.name,
      supplyType: resolvedSupplyType,
      manualHsn: sameExistingItem ? Boolean(targetRow?.manualHsn) : false,
      unit: primaryUnit,
      unitLocked: true,
      altUnit: autoAlt.altUnit,
      altQty: autoAlt.altQty,
      rateUnitCode: (sameExistingItem && targetRow?.rateUnitCode) ? targetRow.rateUnitCode : primaryUnit,
      altManualOverride: preserveExistingAlt,
      altSourceLabel: autoAlt.altSourceLabel,
      extraUnitValues: autoAlt.altUnit && autoAlt.altQty ? { [autoAlt.altUnit]: autoAlt.altQty } : {},
      rate: baseRate,
      gstRate: (sameExistingItem && targetRow?.gstRate) ? targetRow.gstRate : resolvedGst,
      customDutyRate: duty,
      godown: targetRow?.godown || "Main Location",
      godowns: [
        {
          id: `gd_${rowId}_${primaryUnit}`,
          godown: targetRow?.godowns?.[0]?.godown || targetRow?.godown || "Main Location",
          qty: targetRow?.qty || "1",
          rate: baseRate,
          unit: primaryUnit,
        },
      ],
    });
    if (!sameExistingItem) setInlineItemDropdownRowId(null);
    if (openAllocPopup) {
      setInlineItemDropdownRowId(null);
      setConfigRowId(null);
      setAllocRowId(rowId);
    }
  }

  function applyPartyAccountingRules(opts: {
    regType: typeof partyRegType;
    gstin?: string;
    country?: string;
    stateName?: string;
    partyNameStr?: string;
  }) {
    const rawCountry = (opts.country || "").trim().toLowerCase();
    const gst = (opts.gstin || "").trim().toUpperCase();
    const regLower = (opts.regType || "").trim().toLowerCase();
    const pName = (opts.partyNameStr || "").trim();
    const isForeign =
      (rawCountry !== "" && rawCountry !== "india" && rawCountry !== "in") ||
      regLower.includes("overseas") ||
      regLower.includes("foreign") ||
      (!gst && /\((?:gz|hk|cn|usa|uk|uae|ae)\)|east\s*west\s*trading|co\.?,?\s*ltd|limited\s*\(hk\)|international\s*trade|overseas/i.test(pName));

    const effectiveReg: typeof partyRegType = isForeign
      ? "Overseas"
      : regLower.includes("sez")
        ? "SEZ"
        : regLower.includes("compo")
          ? "Composition"
          : gst.length === 15
            ? "Regular"
            : regLower.includes("consumer")
              ? "Consumer"
              : "Unregistered";

    setPartyRegType(effectiveReg);

    if (effectiveReg === "Overseas") {
      setPartyGstin("");
      setEnableImportExport(true);
      setSupplyMode("INTER");
      if (!isSales) {
        setSelectedSeriesId("pur_import");
        setShowBoeCalculator(true);
        const impAcc = accounts.find((a) => /import\s*purchase/i.test(a.name));
        if (impAcc) setMainLedgerId(impAcc.id);
      } else {
        setSelectedSeriesId("export_sez");
        const expAcc = accounts.find((a) => /export\s*sale/i.test(a.name));
        if (expAcc) setMainLedgerId(expAcc.id);
      }
      return;
    }

    // Domestic Indian Party (Registered B2B / Unregistered B2C or URD / Composition / SEZ)
    setEnableImportExport(effectiveReg === "SEZ");
    if (!isSales && selectedSeriesId === "pur_import") {
      setSelectedSeriesId("pur_inv");
      setShowBoeCalculator(false);
    } else if (isSales && selectedSeriesId === "export_sez" && effectiveReg !== "SEZ") {
      setSelectedSeriesId("tax_inv");
    }
    if (effectiveReg !== "SEZ" && !alteringVoucher) {
      setBoeDutySeparateMode(false);
      setApplyAs2BoeLoading(false);
      setBoeNumber("");
      setBoeBcdInr("");
      setBoeSwsInr("");
      setBoeCaidcInr("");
      setBoeFineInr("");
      setBoeExplicitIgstInr("");
      setBoeChallanNo("");
      setActiveCurrencyCode(primaryCurrency.code);
      setInvoiceExchangeRate("1");
      setManualFxOverride(false);
      setAs11RateMeta(null);
      setGstTaxLedgerId("");
    }

    if (effectiveReg === "SEZ") {
      setSupplyMode("INTER");
    } else if (gst.length === 15 && ownState) {
      setSupplyMode(gst.slice(0, 2) === ownState ? "INTRA" : "INTER");
    } else if (opts.stateName && ownState && GST_STATE_NAMES[ownState]) {
      const ownName = GST_STATE_NAMES[ownState].toLowerCase();
      setSupplyMode(opts.stateName.toLowerCase().includes(ownName) ? "INTRA" : "INTER");
    } else {
      setSupplyMode("AUTO");
    }

    if (!isSales) {
      const domPurAcc =
        accounts.find((a) => /^purchase$/i.test(a.name.trim())) ||
        accounts.find((a) => /local\s*purchase|purchase\s*gst/i.test(a.name)) ||
        accounts.find((a) => a.account_group === "EXPENSE" && /purchase/i.test(a.name) && !/import/i.test(a.name));
      if (domPurAcc && selectedSeriesId === "pur_import") setMainLedgerId(domPurAcc.id);
    } else if (effectiveReg !== "SEZ") {
      const domSaleAcc =
        accounts.find((a) => /^sales$/i.test(a.name.trim())) ||
        accounts.find((a) => /local\s*sales|sales\s*gst/i.test(a.name)) ||
        accounts.find((a) => a.account_group === "REVENUE" && /sale/i.test(a.name) && !/export/i.test(a.name));
      if (domSaleAcc && selectedSeriesId === "export_sez") setMainLedgerId(domSaleAcc.id);
    }
  }

  function selectExistingParty(p: PartyProfile, openDetailsPopup = true) {
    setSelectedPartyId(p.id);
    setPartyName(p.name);
    setPartyQuery(p.name);
    const derivedReg = ((p.gst_registration_type || (p.gstin ? "Regular" : "Unregistered")) as typeof partyRegType);
    setPartyPhone(p.phone || "");
    setPartyEmail(p.email || "");
    setPartyGstin(p.gstin || "");
    setPartyPan(p.pan || (p.gstin ? p.gstin.slice(2, 12) : ""));
    setBuyerAddress(p.address || "");
    if (p.state) setBuyerState(p.state);
    applyPartyAccountingRules({
      regType: derivedReg,
      gstin: p.gstin || "",
      country: p.country_of_residence || "India",
      stateName: p.state || "",
      partyNameStr: p.name,
    });
    const partyPin = normalizePincode(p.pincode || extractPincodeFromText(p.address));
    setPartyPincode(partyPin);
    const derivedPinState = indianPincodeToState(partyPin)?.stateName || p.state || "";
    if (!p.state && derivedPinState) setBuyerState(derivedPinState);
    if (!isSales && syncDispatchWithReg) {
      setDispatchFromName(p.name);
      setDispatchFromGstin(p.gstin || "");
      setDispatchFromAddress(p.address || "");
      setDispatchFromState(derivedPinState);
      setDispatchFromPincode(partyPin);
      setDispatchFromPhone(p.phone || "");
    } else if (isSales && syncShipWithReg) {
      setConsigneeName(p.name);
      setConsigneeGstin(p.gstin || "");
      setConsigneeAddress(p.address || "");
      setConsigneeState(derivedPinState);
      setConsigneePincode(partyPin);
      setConsigneePhone(p.phone || "");
    }
    if (isValidIndianPincode(partyPin)) {
      if (isSales && syncShipWithReg) {
        setToPincode(partyPin);
      } else if (!isSales && syncDispatchWithReg) {
        setFromPincode(partyPin);
      }
    }
    // Keep user-entered payment terms N/A unless party explicitly has non-default custom terms > 0
    if (p.payment_terms_days && p.payment_terms_days > 0 && p.payment_terms_days !== 30) {
      setPaymentTermsDays(String(p.payment_terms_days));
    }
    const matchedGl = accounts.find(
      (a) => a.name.trim().toLowerCase() === p.name.trim().toLowerCase()
    );
    setPartyGlId(matchedGl ? matchedGl.id : "");
    setPartyDropdownOpen(false);
    if (openDetailsPopup) {
      setShowPartyDetailsPopup(true);
    }

    // Learn supplier's previous bill format as a clickable hint while keeping invoice No sync by default
    if (!isSales && !alteringVoucher) {
      const partyNorm = p.name.trim().toLowerCase();
      const prevPartyVouchers = allVouchers.filter(
        (v) =>
          (v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") &&
          (v.party_name || "").trim().toLowerCase() === partyNorm &&
          (v.supplier_invoice_no || "").trim() !== ""
      );
      const latestBill = prevPartyVouchers[0]?.supplier_invoice_no?.trim() || "";
      if (latestBill && latestBill !== customVoucherNo) {
        const numMatch = latestBill.match(/^(.*?)(\d+)([^\d]*)$/);
        const suggested = numMatch
          ? `${numMatch[1]}${String(Number(numMatch[2]) + 1).padStart(numMatch[2].length, "0")}${numMatch[3]}`
          : latestBill;
        setSuggestedPartyBillNo(suggested);
        setPartyBillFormatHint(`Last bill "${latestBill}"`);
      } else {
        setSuggestedPartyBillNo(null);
        setPartyBillFormatHint(null);
      }
    }
  }

  async function suggestHsnForRow(row: InvoiceItemRow, mode: "local" | "api" = "local") {
    const queryText = row.description.trim() || (primaryGroupAccounts.find((a) => a.id === resolvedMainLedgerId)?.name ?? "").trim();
    if (!queryText) {
      onError("Enter Item Name or select Sales Head first to auto-suggest HSN & GST rate.");
      return;
    }
    setBusy(true);
    onError(null);
    try {
      const res = await fetch(`/api/gst/hsn-suggest?q=${encodeURIComponent(queryText)}&mode=${mode}`);
      const json = await res.json();
      const top = json.suggestions?.[0] ?? json.suggestion;
      if (top) {
        const hsn = extractCleanHsCode(String(top.hsn ?? top.hsnCode ?? ""));
        const gst = String(top.gstRate ?? 18);
        const duty = suggestCustomDutyRateByHsn(hsn, queryText);
        updateRow(row.id, {
          ...(hsn ? { hsnCode: hsn } : {}),
          hsnDescription: String(top.description ?? top.category ?? row.hsnDescription),
          gstRate: gst,
          customDutyRate: String(duty.rate),
          manualHsn: false,
        });
        onStatus(`${mode === "api" ? "API Key" : "Auto-Fetch"} HSN ${hsn || "N/A"} (${gst}% GST, Custom Duty ${duty.rate}%)`);
      }
    } catch {
      const local = resolveMlHsCode({ itemDescription: queryText, salesHeadName: queryText });
      updateRow(row.id, { hsnCode: local.hsn, gstRate: String(local.gstRate), manualHsn: false });
      onStatus(`Auto-Fetch HS Code ${local.hsn}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveLedgerInline(e: React.FormEvent) {
    e.preventDefault();
    if (!currentEntity || !newLedgerName.trim()) return;
    setBusy(true);
    onError(null);
    try {
      const isEdit = Boolean(editingAccountId);
      const defaultBooksDate = currentEntity.books_beginning_from || "2026-04-01";
      const res = await fetch("/api/accounting/accounts", {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isEdit ? { accountId: editingAccountId } : {}),
          tenantId,
          entityId: currentEntity.id,
          name: newLedgerName.trim(),
          glCode: newLedgerCode.trim() || undefined,
          accountGroup: newLedgerGroup,
          subGroup: newLedgerSubGroup.trim() || "Other",
          openingBalance: Number(newLedgerOpeningBalance) || 0,
          effectiveFrom: newLedgerEffectiveFrom || defaultBooksDate,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to save ledger");
      await onReloadWorkspace();
      if (showNewLedgerModal === "MAIN") setMainLedgerId(json.account.id);
      setEditingAccountId(null);
      setShowNewLedgerModal(null);
      setNewLedgerName("");
      setNewLedgerCode("");
      const msg = `${isEdit ? "Updated" : "Created"} Ledger "${json.account.name}"!`;
      onStatus(msg);
      dispatch(
        notifySaveSuccess({
          kind: "LEDGER",
          title: `Ledger "${json.account.name}" Saved`,
          subtitle: `Group: ${newLedgerGroup} (${newLedgerSubGroup}) • Effective: ${newLedgerEffectiveFrom || defaultBooksDate}`,
          nextStepLabel: "Selected on Voucher",
        })
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save ledger");
    } finally {
      setBusy(false);
    }
  }

  async function handleFetchPartyByGstin(gstinOverride?: string, mode: "local" | "api" = "local") {
    const clean = (gstinOverride ?? newPartyGstin).trim().toUpperCase();
    if (clean.length !== 15) {
      const msg = "Enter valid 15-character GSTIN.";
      setPartyGstinHint({ ok: false, text: msg });
      onError(msg);
      return;
    }
    setNewPartyPan(clean.slice(2, 12));
    setBusy(true);
    setPartyGstinHint(null);
    onError(null);
    try {
      const res = await fetch(`/api/gst/lookup?gstin=${encodeURIComponent(clean)}&mode=${mode}&tenantId=${encodeURIComponent(tenantId)}`);
      const json = await res.json();
      const srcUpper = String(json.source || "").toUpperCase();
      const isCacheHit = srcUpper.includes("CACHE");
      const trade = (json.tradeName as string) || (json.legalName as string) || "";
      const legal = (json.legalName as string) || "";
      if (trade && (mode === "api" || isCacheHit || !newPartyName.trim())) {
        setNewPartyName(trade);
        if (!newPartyCodeCustom) setNewPartyCode(trade);
      }
      if (legal && (mode === "api" || isCacheHit || !newPartyLegalName.trim())) {
        setNewPartyLegalName(legal);
      }
      if (json.status) setNewPartyGstStatus(String(json.status));
      if (json.taxpayerType) setNewPartyTaxpayerType(String(json.taxpayerType));
      if (json.address) setNewPartyAddress(String(json.address));
      if (json.stateName) setNewPartyState(String(json.stateName));
      if (json.pincode) setNewPartyPincode(String(json.pincode));
      if (json.pan) setNewPartyPan(String(json.pan));

      if (!res.ok || json.ok === false) {
        const errMsg = String(json.error || "GSTIN lookup failed — PAN auto-filled from GSTIN.");
        setPartyGstinHint({ ok: false, text: errMsg });
        onError(errMsg);
      } else if (mode === "local") {
        const msg = isCacheHit
          ? `Auto-Fetch (Cache Hit): "${trade || clean}" (${json.stateName || "GSTIN Valid"}) at ₹0 API cost.`
          : `Auto-Fetch (Zero-Cost Agent): State ${json.stateName || "India"}, PAN ${json.pan || clean.slice(2, 12)} decoded. Click "API Key" once to pull live Trade Name & Address.`;
        setPartyGstinHint({ ok: true, text: msg });
        onStatus(msg);
      } else {
        const msg = `API Key Verified (${json.status || "Active"}): "${trade || clean}" (saved to cache).`;
        setPartyGstinHint({ ok: true, text: msg });
        onStatus(msg);
      }
    } catch {
      const msg = "GSTIN lookup failed — PAN auto-filled from GSTIN.";
      setPartyGstinHint({ ok: false, text: msg });
      onError(msg);
    } finally {
      setBusy(false);
    }
  }

  async function verifyPopupGstin(
    target: "bill" | "dispatch" | "ship",
    rawGstin: string,
    mode: "local" | "api"
  ) {
    const clean = (rawGstin || "").trim().toUpperCase();
    if (clean.length !== 15) {
      onError(`Enter a valid 15-character GSTIN for ${target === "bill" ? "Bill To" : target === "dispatch" ? "Dispatch From" : "Ship To"}.`);
      return;
    }
    setBusy(true);
    onError(null);
    try {
      const res = await fetch(`/api/gst/lookup?gstin=${encodeURIComponent(clean)}&mode=${mode}&tenantId=${encodeURIComponent(tenantId)}`);
      const json = await res.json().catch(() => ({}));
      if (!res.ok || json.ok === false) {
        onError(String(json.error || "GSTIN verification failed."));
        return;
      }
      const trade = String(json.tradeName || json.legalName || "");
      const addr = String(json.address || "");
      const st = String(json.stateName || "");
      const pin = normalizePincode(String(json.pincode || ""));
      if (target === "bill") {
        setPartyGstin(clean);
        if (json.pan || clean.length >= 12) setPartyPan(String(json.pan || clean.slice(2, 12)));
        if (trade && (mode === "api" || !partyName.trim())) setPartyName(trade);
        if (addr) setBuyerAddress(addr);
        if (st) setBuyerState(st);
        if (isValidIndianPincode(pin)) setPartyPincode(pin);
        if (isSales && syncShipWithReg) {
          if (trade && (mode === "api" || !consigneeName.trim())) setConsigneeName(trade);
          setConsigneeGstin(clean);
          if (addr) setConsigneeAddress(addr);
          if (st) setConsigneeState(st);
          if (isValidIndianPincode(pin)) {
            setConsigneePincode(pin);
            setToPincode(pin);
          }
        }
      } else if (target === "dispatch") {
        setDispatchFromGstin(clean);
        if (trade && (mode === "api" || !dispatchFromName.trim())) setDispatchFromName(trade);
        if (addr) setDispatchFromAddress(addr);
        if (st) setDispatchFromState(st);
        if (isValidIndianPincode(pin)) {
          setDispatchFromPincode(pin);
          setFromPincode(pin);
        }
        setSyncDispatchWithReg(false);
        setShowDispatchFrom(true);
      } else {
        setConsigneeGstin(clean);
        if (trade && (mode === "api" || !consigneeName.trim())) setConsigneeName(trade);
        if (addr) setConsigneeAddress(addr);
        if (st) setConsigneeState(st);
        if (isValidIndianPincode(pin)) {
          setConsigneePincode(pin);
          setToPincode(pin);
        }
        setSyncShipWithReg(false);
        setShowShipTo(true);
      }
      onStatus(
        `${target === "bill" ? "Bill To" : target === "dispatch" ? "Dispatch From" : "Ship To"} GSTIN ${clean} verified (${mode === "api" ? "Live API" : String(json.source || "Cache/Check")})${trade ? ` — ${trade}` : ""}.`
      );
    } catch {
      onError("GSTIN lookup request failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleCreatePartyInline(e: React.FormEvent) {
    e.preventDefault();
    if (!currentEntity || !newPartyName.trim()) return;
    setBusy(true);
    setModalError(null);
    onError(null);
    try {
      const isEdit = Boolean(editingPartyId);
      const res = await fetch("/api/accounting/parties", {
        method: isEdit ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isEdit ? { partyId: editingPartyId } : {}),
          tenantId,
          entityId: currentEntity.id,
          partyType: newPartyType,
          name: newPartyName.trim(),
          partyCode: newPartyCode.trim() || newPartyName.trim(),
          groupLedgerName: newPartyGroupLedger.trim(),
          phone: newPartyPhone.trim(),
          email: newPartyEmail.trim(),
          address: newPartyAddress.trim(),
          state: newPartyState.trim(),
          pincode: normalizePincode(newPartyPincode),
          gstRegistrationType: newPartyGstRegType,
          countryOfResidence: newPartyCountry.trim() || "India",
          gstin:
            newPartyGstRegType === "Regular" ||
            newPartyGstRegType === "Composition" ||
            newPartyGstRegType === "SEZ"
              ? newPartyGstin.trim().toUpperCase()
              : "",
          pan: newPartyPan.trim().toUpperCase(),
          bankName: newPartyBankName.trim(),
          bankAccountNo: newPartyBankAcc.trim(),
          bankIfsc: newPartyBankIfsc.trim().toUpperCase(),
          creditLimit: Number(newPartyCreditLimit) || 500000,
          creditStatus: newPartyCreditStatus,
          paymentTermsDays: Number(newPartyTerms) || 30,
          tdsApplicable: newPartyTds,
          tcsApplicable: newPartyTcs,
          createGlAccount: !isEdit,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Party save failed");
      await onReloadWorkspace();
      selectExistingParty(json.party);
      if (newPartyAddress.trim()) setBuyerAddress(newPartyAddress.trim());
      if (newPartyState.trim()) setBuyerState(newPartyState.trim());
      const cleanModalPin = normalizePincode(newPartyPincode);
      if (isValidIndianPincode(cleanModalPin)) {
        if (isSales) setToPincode(cleanModalPin);
        else setFromPincode(cleanModalPin);
      }
      setEditingPartyId(null);
      setShowNewPartyModal(false);
      const savedParty = json.party as PartyProfile;
      const partyMsg = `${isEdit ? "Updated" : "Created"} Party "${savedParty.name}"`;
      onStatus(`${partyMsg}!`);
      dispatch(setRecentSavedIds({ partyId: savedParty.id }));
      dispatch(
        notifySaveSuccess({
          kind: "PARTY",
          title: `${partyMsg} ✓`,
          subtitle: `${savedParty.gstin ? `GSTIN: ${savedParty.gstin} • ` : ""}${savedParty.state || "India"}`,
          nextStepLabel: "Next: Verify Details or Add Items",
        })
      );
      setNextWindowCard({
        kind: "PARTY",
        title: `${partyMsg} ✓`,
        subtitle: "Party & GL Ledger synced to workspace and pre-selected on your bill.",
        details: [
          `Display Name: ${savedParty.name}${savedParty.party_code ? ` (${savedParty.party_code})` : ""}`,
          `GSTIN: ${savedParty.gstin || "Unregistered"} • State: ${savedParty.state || buyerState || "—"}`,
          `Address: ${savedParty.address || "Not entered"}${savedParty.pincode ? ` - ${savedParty.pincode}` : ""}`,
        ],
        primaryLabel: "Next Window: Verify Party Profile & GST →",
        onPrimary: () => {
          setNextWindowCard(null);
          setShowPartyDetailsPopup(true);
        },
        secondaryLabel: "Jump to Item Entry →",
        onSecondary: () => {
          setNextWindowCard(null);
          const firstRowId = rows[0]?.id;
          if (firstRowId) {
            setActiveItemPickerRowId(firstRowId);
            setRightPanelMode("ITEMS");
          }
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Party save failed";
      setModalError(msg);
      onError(msg);
    } finally {
      setBusy(false);
    }
  }

  async function suggestHsnForNewStockItem(nameStr?: string, mode: "local" | "api" = "local") {
    const q = (nameStr ?? newItemName).trim();
    if (!q) return;
    try {
      const res = await fetch(`/api/gst/hsn-suggest?q=${encodeURIComponent(q)}&mode=${mode}`);
      const json = await res.json();
      const top = json.suggestions?.[0] ?? json.suggestion;
      if (top) {
        const hsn = String(top.hsn ?? top.hsnCode ?? "").trim();
        const gst = String(top.gstRate ?? "").trim();
        if (!hsn) {
          onStatus("No confident HSN match found — please enter HSN/SAC manually.");
          return;
        }
        const duty = suggestCustomDutyRateByHsn(hsn, q);
        setNewItemHsn(hsn);
        setNewItemHsnDesc(String(top.description ?? top.category ?? q));
        if (gst !== "") setNewItemGstRate(gst);
        setNewItemCustomDutyRate(String(duty.rate));
        setNewItemCustomDutyRule(duty.rule);
        setNewItemCustomDutyVerified(false);
        onStatus(`${mode === "api" ? "API Key" : "Auto-Fetch"} HSN ${hsn} (${gst || "?"}% GST • Duty ${duty.rate}% — please verify)`);
      }
    } catch {
      // ignore suggestion failures
    }
  }

  async function handleCreateStockItemInline(e: React.FormEvent) {
    e.preventDefault();
    if (!currentEntity || !newItemName.trim()) return;
    setBusy(true);
    setModalError(null);
    onError(null);
    const chosenUnit = (newItemCustomUnit.trim() || newItemUnit.trim() || "pcs");
    const dutyRateToSave = newItemCustomDutyRate || "0";
    const isAlterItem = Boolean(editingStockItemId);
    const defaultBooksDate = currentEntity.books_beginning_from || "2026-04-01";
    try {
      let sku =
        newItemSku.trim().toUpperCase() ||
        `${newItemName.trim().slice(0, 6).replace(/[^A-Z0-9]/gi, "").toUpperCase() || "SKU"}-${Date.now().toString().slice(-4)}`;
      if (sku.length < 2) sku = `${sku || "SK"}-01`;
      const cleanHsnToSave = extractCleanHsCode(newItemHsn);
      const safeHsn = cleanHsnToSave.length >= 2 ? cleanHsnToSave.slice(0, 12) : "";
      const normalizedSchedule = enableStandardRates
        ? newItemRatePeriods
            .filter((p) => p.effectiveFrom)
            .map((p) => ({
              effectiveFrom: p.effectiveFrom,
              ...(p.effectiveTo ? { effectiveTo: p.effectiveTo } : {}),
              ...(p.periodLabel.trim() ? { periodLabel: p.periodLabel.trim() } : {}),
              rate: Number(p.rate) || 0,
            }))
        : undefined;
      const effectiveStandardCost =
        normalizedSchedule && normalizedSchedule.length > 0
          ? Number(normalizedSchedule[normalizedSchedule.length - 1].rate) || 0
          : enableStandardRates
            ? Number(newItemRate) || 0
            : Number(newItemRate) || 0;
      const cleanedAlts = newItemAltUnits
        .filter((u) => u.unit.trim() !== "")
        .slice(0, 3);
      const firstRelatedAlt = cleanedAlts.find((u) => u.hasRelation && Number(u.ratio) > 0);
      const extraUnitSymbols = cleanedAlts.map((u) => u.unit.trim().toUpperCase().slice(0, 16));
      const convNumerator = firstRelatedAlt ? Math.max(0.0001, Number(firstRelatedAlt.ratio) || 1) : 1;
      const res = await fetch("/api/accounting/inventory", {
        method: isAlterItem ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          isAlterItem
            ? {
                tenantId,
                itemId: editingStockItemId,
                sku,
                name: newItemName.trim(),
                description: newItemDesc.trim() || `${newItemUnder} | UQC:${newItemUqc} | BCD:${dutyRateToSave}%`,
                hsnCode: newItemGstApplicable === "Applicable" ? safeHsn : "9999",
                gstRate:
                  newItemGstApplicable === "Applicable" && newItemTaxability === "Taxable"
                    ? newItemGstRate.trim() === "" ? 18 : Math.max(0, Number(newItemGstRate) || 0)
                    : 0,
                extraUnits: extraUnitSymbols,
                conversionNumerator: convNumerator,
                conversionDenominator: 1,
                unit: chosenUnit,
                qtyOnHand: Number(newItemOpeningQty) || 0,
                unitCost: effectiveStandardCost,
                ...(normalizedSchedule && normalizedSchedule.length > 0
                  ? { rateSchedule: normalizedSchedule }
                  : {}),
                effectiveFrom: newItemEffectiveFrom || defaultBooksDate,
              }
            : {
                action: "create_item",
                tenantId,
                entityId: currentEntity.id,
                sku,
                name: newItemName.trim(),
                description: newItemDesc.trim() || `${newItemUnder} | UQC:${newItemUqc} | BCD:${dutyRateToSave}%`,
                hsnCode: newItemGstApplicable === "Applicable" ? safeHsn : "9999",
                gstRate:
                  newItemGstApplicable === "Applicable" && newItemTaxability === "Taxable"
                    ? newItemGstRate.trim() === "" ? 18 : Math.max(0, Number(newItemGstRate) || 0)
                    : 0,
                unit: chosenUnit,
                extraUnits: extraUnitSymbols,
                conversionNumerator: convNumerator,
                conversionDenominator: 1,
                openingQty: Number(newItemOpeningQty) || 0,
                unitCost: effectiveStandardCost,
                ...(normalizedSchedule && normalizedSchedule.length > 0
                  ? { rateSchedule: normalizedSchedule }
                  : {}),
                effectiveFrom: newItemEffectiveFrom || defaultBooksDate,
              }
        ),
      });
      const json = await res.json();
      if (!res.ok) {
        const errText =
          typeof json.error === "string"
            ? json.error
            : "Failed to save Stock Item (check Name, SKU >= 2 chars, and HSN >= 2 chars)";
        throw new Error(errText);
      }
      await onReloadWorkspace();

      const itemKey = newItemName.trim();
      setItemAltSpecs((prev) => ({
        ...prev,
        [itemKey]: [
          { unit: chosenUnit, uqc: newItemUqc || "OTH-OTHERS", hasRelation: true, ratio: "1" },
          ...newItemAltUnits.filter((u) => u.unit.trim() !== ""),
        ],
      }));
      setItemCustomDutyMap((prev) => ({
        ...prev,
        [itemKey]: { rate: dutyRateToSave, rule: newItemCustomDutyRule },
      }));

      const targetRow =
        rows.find((x) => x.id === activeItemPickerRowId)?.id ??
        rows.find((x) => isBlankItemRow(x))?.id ??
        rows[0]?.id ??
        null;
      const rateStr = String(Number(newItemRate) || 0);
      if (targetRow) {
        updateRow(targetRow, {
          description: itemKey,
          extraDescription: newItemDesc.trim(),
          hsnCode: safeHsn,
          hsnDescription: newItemHsnDesc || newItemDesc,
          gstRate: String(newItemTaxability === "Taxable" ? Number(newItemGstRate) || 18 : 0),
          taxabilityType: newItemTaxability,
          unit: chosenUnit,
          unitLocked: true,
          rate: rateStr,
          customDutyRate: dutyRateToSave,
          godown: "Main Location",
          godowns: [
            {
              id: `gd_${Date.now()}`,
              godown: "Main Location",
              qty: "1",
              rate: rateStr,
              unit: chosenUnit,
            },
          ],
        });
      }
      setRows((prev) => pruneExtraBlankRows(prev));
      setEditingStockItemId(null);
      setShowNewStockItemModal(false);
      const itemTitle = `${isAlterItem ? "Updated" : "Created"} Stock Item "${itemKey}"`;
      onStatus(
        `${itemTitle} (${sku} • Effective: ${newItemEffectiveFrom || defaultBooksDate})!`
      );
      dispatch(setRecentSavedIds({ itemId: (json.item as { id?: string } | undefined)?.id ?? null }));
      dispatch(
        notifySaveSuccess({
          kind: "ITEM",
          title: `${itemTitle} ✓`,
          subtitle: `SKU: ${sku} • HSN: ${newItemHsn || "N/A"} • GST: ${newItemGstRate}% • Rate: ₹${rateStr}`,
          nextStepLabel: targetRow ? "Next: Set Qty & Godown Allocation" : "Added to Stock Catalog",
        })
      );
      setNextWindowCard({
        kind: "ITEM",
        title: `${itemTitle} ✓`,
        subtitle: "Stock Item saved with effective-dated HSN, GST % & Rate history.",
        details: [
          `SKU: ${sku} • HSN: ${newItemHsn || "N/A"} (${newItemGstRate}% GST)`,
          `Rate / Cost: ₹${rateStr} per ${chosenUnit} • Effective From: ${newItemEffectiveFrom || defaultBooksDate}`,
        ],
        primaryLabel: targetRow
          ? "Next Window: Open Qty, Rate & Godown Allocation →"
          : "Continue Building Invoice →",
        onPrimary: () => {
          setNextWindowCard(null);
          if (targetRow) {
            setAllocRowId(targetRow);
          }
        },
        secondaryLabel: "Stay on Invoice Grid",
        onSecondary: () => {
          setNextWindowCard(null);
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to create item";
      setModalError(msg);
      onError(msg);
    } finally {
      setBusy(false);
    }
  }

  async function postFilesToByos(voucherId: string, overrideFiles?: File[]): Promise<{ savedCount: number; names: string[] }> {
    if (!currentEntity) return { savedCount: 0, names: [] };
    const combinedFiles: File[] = [
      ...(uploadFiles ? Array.from(uploadFiles) : []),
      ...(overrideFiles ?? containerStagedFiles),
    ];
    // Deduplicate by name+size so scanning & manual selection never uploads the same PDF twice
    const seenKeys = new Set<string>();
    const uniqueFiles = combinedFiles.filter((f) => {
      const k = `${f.name}|${f.size}`;
      if (seenKeys.has(k)) return false;
      seenKeys.add(k);
      return true;
    });
    if (uniqueFiles.length > 0 && (overrideFiles?.length || attachDestination !== "SHARE_URL")) {
      const fd = new FormData();
      fd.set("tenantId", tenantId);
      fd.set("entityId", currentEntity.id);
      fd.set("voucherId", voucherId);
      fd.set("provider", attachDestination === "SHARE_URL" ? "VPS_SERVER" : attachDestination);
      uniqueFiles.forEach((f) => fd.append("files", f));
      const res = await fetch("/api/byos/attach", { method: "POST", body: fd });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        onError(typeof err.error === "string" ? err.error : "Attachment upload failed");
        return { savedCount: 0, names: [] };
      } else {
        setUploadFiles(null);
        setContainerStagedFiles([]);
        return { savedCount: uniqueFiles.length, names: uniqueFiles.map((f) => f.name) };
      }
    } else if (shareDocName && shareDocUrl) {
      await fetch("/api/byos/attach", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: currentEntity.id,
          voucherId,
          attachments: [
            {
              provider: attachDestination,
              fileName: shareDocName,
              webViewLink: shareDocUrl,
              folderPath: `/Accounting_Docs/FY_2026-27/${currentEntity.company_code}`,
            },
          ],
        }),
      });
      const label = shareDocName;
      setShareDocName("");
      setShareDocUrl("");
      return { savedCount: 1, names: [label] };
    }
    return { savedCount: 0, names: [] };
  }

  async function handlePostStockJournal() {
    if (!currentEntity) return;
    const validSrc = sjSourceRows.filter((r) => r.itemName.trim() && Number(r.qty) > 0);
    const validDst = sjDestRows.filter((r) => r.itemName.trim() && Number(r.qty) > 0);
    if (validSrc.length === 0 && validDst.length === 0) {
      onError("Enter at least one Consumed or Produced item row.");
      return;
    }
    const amt = Math.max(sjTotals.destTotal, sjTotals.sourceTotal, 0);
    setBusy(true);
    onError(null);
    try {
      for (const s of validSrc) {
        if (s.itemId) {
          const mvRes = await fetch("/api/accounting/inventory", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "post_movement",
              tenantId,
              entityId: currentEntity.id,
              itemId: s.itemId,
              movementType: "OUTWARD",
              qty: Number(s.qty),
              unitCode: s.unit || "PCS",
              godownName: s.godown || "Main Location",
              unitCost: Number(s.rate) || 0,
              movementDate: postingDate,
              referenceNote: `Stock Transfer Out (${s.godown})`,
              allowNegativeStock: true,
            }),
          });
          if (!mvRes.ok) {
            const mvErr = await mvRes.json().catch(() => ({}));
            throw new Error(typeof mvErr.error === "string" ? mvErr.error : "Source movement failed unit lock check");
          }
        }
      }
      for (const d of validDst) {
        if (d.itemId) {
          const mvRes = await fetch("/api/accounting/inventory", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              action: "post_movement",
              tenantId,
              entityId: currentEntity.id,
              itemId: d.itemId,
              movementType: "INWARD",
              qty: Number(d.qty),
              unitCode: d.unit || "PCS",
              godownName: d.godown || "Main Location",
              unitCost: Number(d.rate) || 0,
              movementDate: postingDate,
              referenceNote: `Stock Transfer In (${d.godown})`,
              allowNegativeStock: true,
            }),
          });
          if (!mvRes.ok) {
            const mvErr = await mvRes.json().catch(() => ({}));
            throw new Error(typeof mvErr.error === "string" ? mvErr.error : "Destination movement failed unit lock check");
          }
        }
      }
      if (amt > 0 && accounts.length >= 1) {
        const assetAcc = accounts.find((a) => a.account_group === "ASSET")?.id ?? accounts[0].id;
        const expAcc = accounts.find((a) => a.account_group === "EXPENSE")?.id ?? accounts[1]?.id ?? assetAcc;
        const res = await fetch("/api/accounting/vouchers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenantId,
            entityId: currentEntity.id,
            voucherType: "MANUFACTURING",
            voucherPrefix: "SJ",
            postingDate,
            narration: narration || "Stock Transfer / Material Conversion",
            partyName: "Stock Transfer",
            taxableAmount: amt,
            gstAmount: 0,
            tdsAmount: 0,
            lines: [
              { accountId: assetAcc, debit: amt, credit: 0, itemDescription: validDst[0]?.itemName || "Produced", description: "Destination Stock" },
              { accountId: expAcc, debit: 0, credit: amt, itemDescription: validSrc[0]?.itemName || "Consumed", description: "Source Consumption" },
            ],
          }),
        });
        const json = await res.json();
        if (!res.ok) throw new Error(json.error ?? "Failed to post Stock Transfer");
        setSavedInvoice({ id: json.voucher.id, voucher_number: json.voucher.voucher_number, public_share_id: json.voucher.public_share_id || undefined });
        onStatus(`Saved Stock Transfer ${json.voucher.voucher_number}!`);
      } else {
        onStatus("Saved Stock Transfer quantity adjustments!");
      }
      await onReloadWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Stock Transfer error");
    } finally {
      setBusy(false);
    }
  }

  async function handlePostJournal() {
    if (!currentEntity) return;
    if (!jvTotals.balanced) {
      onError(`Total Debit (₹${jvTotals.dr}) must equal Total Credit (₹${jvTotals.cr}).`);
      return;
    }
    setBusy(true);
    onError(null);
    try {
      const gstMeta = jvMode === "GST" ? jvGstApplied : null;
      const lines = jvRows.map((r) => ({
        accountId: r.accountId || accounts[0]?.id,
        debit: r.side === "Dr" ? Number(r.amount) || 0 : 0,
        credit: r.side === "Cr" ? Number(r.amount) || 0 : 0,
        hsnCode: r.hsnCode || "",
        gstRate: Number(r.gstRate || 0),
        isRcm: Boolean(r.isRcm || gstMeta?.isRcm),
        itemDescription: r.refNote,
        description: r.refNote || narration || "Journal Entry",
      }));
      const isAlter = Boolean(alteringVoucher);
      const res = await fetch("/api/accounting/vouchers", {
        method: isAlter ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isAlter ? { voucherId: alteringVoucher!.id } : { voucherType: "JOURNAL", voucherPrefix: "JRN" }),
          tenantId,
          entityId: currentEntity.id,
          postingDate,
          narration: narration || gstMeta?.autoNarration || (referenceNo ? `Ref: ${referenceNo}` : "Journal Voucher"),
          partyName:
            gstMeta && jvGstConfig?.partyName?.trim()
              ? jvGstConfig.partyName.trim()
              : partyName.trim() || accounts.find((a) => a.id === jvRows[0]?.accountId)?.name || "Journal",
          ...(gstMeta
            ? {
                voucherSubType: gstMeta.voucherSubType,
                partyGstin: isGstinApplicableForRegType(gstMeta.gstRegistrationType)
                  ? jvGstConfig?.partyGstin?.trim() || ""
                  : "",
                placeOfSupply: jvGstConfig?.placeOfSupply || "",
                supplierInvoiceNo: jvGstConfig?.referenceNo?.trim() || referenceNo || "",
                supplierInvoiceDate: jvGstConfig?.referenceDate || postingDate,
                gstRegistrationType: gstMeta.gstRegistrationType,
                countryOfResidence: gstMeta.countryOfResidence,
                paymentTermsDays: gstMeta.paymentTermsDays,
                taxableAmount: gstMeta.taxableAmount || jvTotals.dr,
                gstAmount: gstMeta.gstAmount,
                igstAmount: gstMeta.igstAmount,
                cgstAmount: gstMeta.cgstAmount,
                sgstAmount: gstMeta.sgstAmount,
                cessAmount: gstMeta.cessAmount,
                isImport: gstMeta.isImport,
                billOfEntryNo: gstMeta.isImport ? jvGstConfig?.billOfEntryNo?.trim() || "" : "",
                billOfEntryDate: gstMeta.isImport ? jvGstConfig?.billOfEntryDate || "" : "",
                portCode: gstMeta.isImport ? jvGstConfig?.portCode?.trim().toUpperCase() || "" : "",
                assessableValue: gstMeta.assessableValue,
                isRcm: gstMeta.isRcm,
                isEligibleForItc: gstMeta.isImport || jvGstConfig?.isEligibleForItc !== false,
                gstReturnSection: gstMeta.gstReturnSection,
                ...(gstMeta.billAllocations.length > 0
                  ? { billAllocations: gstMeta.billAllocations }
                  : {}),
              }
            : {
                partyGstin: isGstinApplicableForRegType(partyRegType) ? partyGstin.trim().toUpperCase() : "",
                gstRegistrationType: normalizePartyRegType(
                  partyRegType,
                  partyGstin,
                  partyRegType === "Overseas" ? "Foreign" : "India"
                ),
                placeOfSupply: buyerState || "",
                countryOfResidence: partyRegType === "Overseas" ? "Foreign" : "India",
                paymentTermsDays: Number(paymentTermsDays) || 0,
                supplierInvoiceNo: referenceNo.trim(),
                taxableAmount: jvTotals.dr,
                gstAmount: 0,
              }),
          tdsAmount: 0,
          importArchiveId: importArchiveId || undefined,
          autoCreateMasters: true,
          serviceFromDate: serviceFromDate || undefined,
          serviceToDate: serviceToDate || undefined,
          lines,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error ?? "Failed to post Journal");
      await postFilesToByos(json.voucher.id);
      setSavedInvoice({ id: json.voucher.id, voucher_number: json.voucher.voucher_number, public_share_id: json.voucher.public_share_id || undefined });
      setJvGstApplied(null);
      setJvGstConfig(null);
      setJvMode("NON_GST");
      setServiceFromDate("");
      setServiceToDate("");
      if (isAlter) onCancelAlter?.();
      const ppSuffix = json.prepaidSchedule?.prepaidTotal
        ? ` + Prepaid Asset ₹${Number(json.prepaidSchedule.prepaidTotal).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`
        : "";
      onStatus(`${isAlter ? "Updated" : "Saved"} ${gstMeta ? (gstMeta.isImport ? "Import GST " : "GST ") : ""}Journal Voucher ${json.voucher.voucher_number}${ppSuffix}!`);
      await onReloadWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Journal error");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveInvoice(resetAfter = false) {
    if (isJournal) {
      await handlePostJournal();
      return;
    }
    if (isStockJournal) {
      await handlePostStockJournal();
      return;
    }
    if (!currentEntity || !resolvedMainLedgerId || !resolvedPartyGlId) {
      onError("Please select a Business Entity and Ledgers first.");
      return;
    }
    if (computed.grandTotal <= 0) {
      onError("Invoice Total must be greater than ₹0.");
      return;
    }
    setBusy(true);
    onError(null);
    try {
      const lines: Array<{
        accountId: string;
        debit: number;
        credit: number;
        hsnCode: string;
        gstRate: number;
        isRcm: boolean;
        isPartyLedger?: boolean;
        itemDescription: string;
        description: string;
      }> = [];

      const fx = computed.fxRate;
      const grandTotalBase = Number((computed.grandTotal * fx).toFixed(2));
      const fxNote = activeCurrency.isSecondary
        ? ` [${activeCurrency.code} ${computed.grandTotal.toFixed(2)} @ ${primaryCurrency.symbol}${fx} = ${primaryCurrency.symbol}${grandTotalBase.toFixed(2)}]`
        : "";

      // Party Receivable / Payable line
      lines.push({
        accountId: resolvedPartyGlId,
        debit: isSales ? grandTotalBase : 0,
        credit: isSales ? 0 : grandTotalBase,
        hsnCode: computed.rowDetails[0]?.hsnCode ?? "",
        gstRate: computed.rowDetails[0]?.gstPct ?? 0,
        isRcm: computed.rcmGstTotal > 0,
        isPartyLedger: true,
        itemDescription: partyName || activeSeries.name,
        description: `${activeSeries.name}: ${partyName || "Walk-in Party"}${fxNote}`,
      });

      let autoHeaderIgst = 0;
      let autoHeaderCgst = 0;
      let autoHeaderSgst = 0;
      let autoHeaderCess = 0;

      // Item rows against selected per-item Sales/Purchase ledger (AS-2: Purchase includes Freight + Non-Creditable BCD+SWS when Import BOE mode is active)
      if (!isSales && isImportExportContext && applyAs2BoeLoading && computed.as2LandedCost > 0) {
        autoHeaderIgst = Number(computed.boeIgstItcAmt.toFixed(2));
        const boeExtra = Number((computed.freightInsInr + computed.as2NonCreditableDuty).toFixed(2));
        lines.push({
          accountId: computed.rowDetails[0]?.salesLedgerId || resolvedMainLedgerId,
          debit: computed.as2LandedCost,
          credit: 0,
          hsnCode: computed.rowDetails[0]?.hsnCode ?? "",
          gstRate: Number(boeIgstPct) || 0,
          isRcm: false,
          itemDescription: `AS-2 Landed Import Purchase${boeNumber ? ` (BOE ${boeNumber})` : ""}`,
          description: `AS-2 Landed Cost: FOB Rs.${computed.fobInr} + Frt/Ins Rs.${computed.freightInsInr} + BCD Rs.${computed.bcdAmt} + SWS Rs.${computed.swsAmt}`,
        });
        if (computed.boeIgstItcAmt > 0) {
          lines.push({
            accountId: resolvedGstLedgerId,
            debit: computed.boeIgstItcAmt,
            credit: 0,
            hsnCode: computed.rowDetails[0]?.hsnCode ?? "",
            gstRate: Number(boeIgstPct) || 0,
            isRcm: false,
            itemDescription: `Input IGST on Import BOE (Sec 3(7) ITC)`,
            description: `Recoverable Customs IGST @ ${boeIgstPct}% on (Assessable+BCD+SWS) -> Excluded from AS-2 Cost`,
          });
        }
        const customsPayableTotal = Number((boeExtra + computed.boeIgstItcAmt).toFixed(2));
        if (customsPayableTotal > 0) {
          lines.push({
            accountId: resolvedCustomDutyLedgerId,
            debit: 0,
            credit: customsPayableTotal,
            hsnCode: computed.rowDetails[0]?.hsnCode ?? "",
            gstRate: 0,
            isRcm: false,
            itemDescription: `Customs ICEGATE Duty & Clearing (${boePortCode})`,
            description: `TR-6 Customs Challan BCD+SWS+IGST (Rs.${computed.totalCustomsChallan}) + Freight/Ins (Rs.${computed.freightInsInr})`,
          });
        }
      } else {
        for (const r of computed.rowDetails) {
          if (r.txValue <= 0) continue;
          const rowValBase = Number((r.txValue * fx).toFixed(2));
          lines.push({
            accountId: r.salesLedgerId || resolvedMainLedgerId,
            debit: isSales ? 0 : rowValBase,
            credit: isSales ? rowValBase : 0,
            hsnCode: r.hsnCode,
            gstRate: r.gstPct,
            isRcm: r.isRcm,
            itemDescription:
              r.showExtraDesc && r.extraDescription?.trim()
                ? `${r.description}\n${r.extraDescription.trim()}`
                : r.description,
            description: `${r.description || "Item"} (${r.qtyNum} ${r.unit} x ${activeCurrency.symbol}${r.rateNum}${activeCurrency.isSecondary ? ` @ ${primaryCurrency.symbol}${fx}` : ""})`,
          });
        }

        // Additional Ledger rows (Shipping, Packing, Installation, Discounts)
        for (const add of computed.addDetails) {
          if (add.amt <= 0) continue;
          const addAmtBase = Number((add.amt * fx).toFixed(2));
          const ledgerAccId = add.accountId || resolvedMainLedgerId;
          const isCreditOnSales = add.kind === "CHARGE";
          const creditAmt = isSales ? (isCreditOnSales ? addAmtBase : 0) : isCreditOnSales ? 0 : addAmtBase;
          const debitAmt = isSales ? (isCreditOnSales ? 0 : addAmtBase) : isCreditOnSales ? addAmtBase : 0;
          lines.push({
            accountId: ledgerAccId,
            debit: debitAmt,
            credit: creditAmt,
            hsnCode: "9965",
            gstRate: add.gstPct,
            isRcm: false,
            itemDescription: add.label,
            description: `Additional Ledger (${add.kind}): ${add.label}`,
          });
        }

        const isSeparateTallyImport = !isSales && isImportExportContext && boeDutySeparateMode && !applyAs2BoeLoading;
        if (isSeparateTallyImport) {
          const boeLabel = boeNumber.trim() ? ` (BOE ${boeNumber.trim()}${boeChallanNo ? ` | Challan ${boeChallanNo}` : ""})` : "";
          const slabMap = new Map<number, number>();
          const hasExactRowBoeIgst = computed.rowDetails.some((r) => Number(r.boeIgstAmt || 0) > 0);
          if (hasExactRowBoeIgst) {
            for (const r of computed.rowDetails) {
              const ig = Number(r.boeIgstAmt || 0);
              if (ig <= 0) continue;
              const pct = Number(r.gstPct) || 18;
              slabMap.set(pct, Number(((slabMap.get(pct) || 0) + ig).toFixed(2)));
            }
          } else {
            const hasCustomBase = computed.rowDetails.some((r) => r.useCustomTaxable && Number(r.customTaxableValue) > 0);
            for (const r of computed.rowDetails) {
              const pct = Number(r.gstPct) || 18;
              const share = computed.itemsSubtotal > 0 ? r.txValue / computed.itemsSubtotal : 0;
              const rowWeight = hasCustomBase
                ? ((r.taxableValueInr + (Number(r.boeBcdAmt) || 0) + (Number(r.boeSwsAmt) || 0)) * pct) / 100
                : computed.boeIgstItcAmt * share;
              if (rowWeight > 0 && computed.boeIgstItcAmt > 0) {
                slabMap.set(pct, Number(((slabMap.get(pct) || 0) + rowWeight).toFixed(2)));
              }
            }
          }
          // Scale/reconcile slab amounts to exact BOE IGST total when user/PDF supplied header total
          const igstSlabsRaw = Array.from(slabMap.entries()).map(([gstRate, igstAmount]) => ({ gstRate, igstAmount }));
          const rawSlabSum = igstSlabsRaw.reduce((s, x) => s + x.igstAmount, 0);
          const igstSlabs =
            igstSlabsRaw.length > 0 && computed.boeIgstItcAmt > 0
              ? Math.abs(computed.boeIgstItcAmt - rawSlabSum) <= 1.0
                ? (() => {
                    const adj = igstSlabsRaw.map((x) => ({ ...x }));
                    let maxIdx = 0;
                    for (let k = 1; k < adj.length; k++) {
                      if (adj[k].igstAmount > adj[maxIdx].igstAmount) maxIdx = k;
                    }
                    adj[maxIdx].igstAmount = Number(
                      (adj[maxIdx].igstAmount + (computed.boeIgstItcAmt - rawSlabSum)).toFixed(2)
                    );
                    return adj;
                  })()
                : igstSlabsRaw.map((x) => ({
                    gstRate: x.gstRate,
                    igstAmount: Number(((x.igstAmount / Math.max(0.01, rawSlabSum)) * computed.boeIgstItcAmt).toFixed(2)),
                  }))
              : computed.boeIgstItcAmt > 0
                ? [{ gstRate: Number(boeIgstPct) || 18, igstAmount: computed.boeIgstItcAmt }]
                : [];
          const { dutyLines } = buildTallyXmlCustomsDutyLegs({
            accounts,
            fallbackMainId: resolvedMainLedgerId,
            fallbackGstId: resolvedIgstLedgerId || resolvedGstLedgerId,
            fallbackDutyId: resolvedCustomDutyLedgerId,
            bcdAmt: computed.bcdAmt,
            swsAmt: computed.swsAmt,
            caidcAmt: computed.caidcAmt,
            fineAmt: computed.fineAmt,
            igstSlabs,
            boeLabel,
          });
          lines.push(...dutyLines);
          autoHeaderIgst = Number(computed.boeIgstItcAmt.toFixed(2));
        } else {
          // Multi-Rate Automatic Slab Routing:
          // Single invoice with 5% + 12% + 18% items automatically splits tax to Output/Input 5%, 12%, 18% ledgers.
          const autoSplit = groupTaxSlabsForAutoRouting({
            accounts,
            pool: isSales ? "LIABILITY" : "CREDIT",
            isInterState,
            isImport: isImportPurchaseMode,
            fxRate: fx,
            fallbackLedgerId: resolvedGstLedgerId,
            fallbackIgstId: resolvedIgstLedgerId,
            fallbackCgstId: resolvedCgstLedgerId,
            fallbackSgstId: resolvedSgstLedgerId,
            rows: computed.rowDetails.map((r) => ({
              gstRate: r.gstPct,
              igstAmt: r.igstAmt,
              cgstAmt: r.cgstAmt,
              sgstAmt: r.sgstAmt,
              cessAmt: r.cessAmt,
              isRcm: r.isRcm,
              taxLedgerId: r.taxLedgerId,
            })),
            additionalCharges: computed.addDetails.map((a) => ({
              gstRate: a.gstPct,
              taxAmt: a.taxAmt,
            })),
          });
          lines.push(...autoSplit.lines);
          autoHeaderIgst = autoSplit.igstTotal;
          autoHeaderCgst = autoSplit.cgstTotal;
          autoHeaderSgst = autoSplit.sgstTotal;
          autoHeaderCess = autoSplit.cessTotal;

          if (isImportExportContext && computed.customDutyTotal > 0) {
            lines.push({
              accountId: resolvedCustomDutyLedgerId,
              debit: isSales ? 0 : computed.customDutyTotal,
              credit: isSales ? computed.customDutyTotal : 0,
              hsnCode: computed.rowDetails[0]?.hsnCode ?? "",
              gstRate: 0,
              isRcm: false,
              itemDescription: `Custom Duty @ ${customsDateTime.replace("T", " ")}`,
              description: `Custom Duty (Timestamp: ${customsDateTime.replace("T", " ")})`,
            });
          }
        }
      }

      const curDr = lines.reduce((s, l) => s + l.debit, 0);
      const curCr = lines.reduce((s, l) => s + l.credit, 0);
      const diff = Number((curDr - curCr).toFixed(2));
      if (Math.abs(diff) > 0.001) {
        lines.push({
          accountId: resolvedMainLedgerId,
          debit: diff < 0 ? Math.abs(diff) : 0,
          credit: diff > 0 ? diff : 0,
          hsnCode: "",
          gstRate: 0,
          isRcm: false,
          itemDescription: "Round Off",
          description: "Round Off",
        });
      }

      const isBoeTaxHeader = !isSales && isImportExportContext && (applyAs2BoeLoading || boeDutySeparateMode);
      const gstTotalBase = Number(
        (isBoeTaxHeader ? computed.boeIgstItcAmt : computed.invoiceGstTotal * fx).toFixed(2)
      );
      const taxableBaseForHeader = Number(
        (
          !isSales && isImportExportContext && applyAs2BoeLoading
            ? computed.as2LandedCost
            : !isSales && isImportExportContext && boeDutySeparateMode
              ? computed.assessableValueInr
              : (computed.goodsTaxableTotal + computed.additionalChargesNet) * fx
        ).toFixed(2)
      );

      const isAlter = Boolean(alteringVoucher);
      const isServiceJvPost = !isSales && serviceJvMode;
      const stageSpec = ORDER_PIPELINE_SPECS[currentOrderStage];
      const isOptionalPipelineDoc =
        !isServiceJvPost &&
        (currentOrderStage === "PROFORMA_INVOICE" ||
          currentOrderStage === "SALES_ORDER" ||
          currentOrderStage === "PURCHASE_REQUIREMENT" ||
          currentOrderStage === "PURCHASE_ORDER");
      const effectiveVoucherType = isServiceJvPost
        ? "JOURNAL"
        : isOptionalPipelineDoc
          ? stageSpec.voucherType
          : voucherType;
      const effectiveVoucherSubType = isServiceJvPost
        ? "Service Bill JV"
        : isOptionalPipelineDoc
          ? stageSpec.voucherSubType
          : activeSeries.name;
      const effectiveVoucherPrefix = isServiceJvPost ? "SJV" : activeSeries.prefix;
      const effectiveVoucherNo =
        isServiceJvPost && customVoucherNo.trim().startsWith(activeSeries.prefix)
          ? undefined
          : customVoucherNo.trim() || undefined;
      const res = await fetch("/api/accounting/vouchers", {
        method: isAlter ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isAlter
            ? { voucherId: alteringVoucher!.id }
            : {
                voucherType: effectiveVoucherType,
                voucherSubType: effectiveVoucherSubType,
                voucherPrefix: effectiveVoucherPrefix,
                voucherNumber: effectiveVoucherNo,
                ...(isOptionalPipelineDoc ? { status: "OPTIONAL" as const } : {}),
                generateEwayBill: false,
              }),
          tenantId,
          entityId: currentEntity.id,
          postingDate,
          effectiveDate: effectiveDate || postingDate,
          supplierInvoiceNo: !isSales ? (supplierInvoiceNo.trim() || customVoucherNo.trim()) : "",
          supplierInvoiceDate: !isSales ? supplierInvoiceDate || postingDate : "",
          paymentTermsDays: paymentTermsDays.trim() && Number(paymentTermsDays) > 0 ? Number(paymentTermsDays) : 0,
          dueDate: resolvedDueDate,
          narration: (() => {
            const cleanRef = referenceNo.trim();
            const baseNarr =
              narration.trim() ||
              `${isServiceJvPost ? "Service Bill JV" : activeSeries.name}${!isSales && supplierInvoiceNo.trim() ? ` | Party Bill: ${supplierInvoiceNo.trim()}` : ""}${!isSales && isImportExportContext && boeNumber ? ` | BOE: ${boeNumber} (${boePortCode})` : ""}${isSales && isImportExportContext && shippingBillNo ? ` | SB: ${shippingBillNo} (${exportTaxMode})` : ""}${cleanRef ? ` | Ref: ${cleanRef}` : ""} — ${computed.rowDetails
                .map((r) => r.description)
                .filter(Boolean)
                .join(", ")}`;
            const withRef =
              cleanRef && !baseNarr.toLowerCase().includes(cleanRef.toLowerCase())
                ? `${baseNarr} | Ref: ${cleanRef}`
                : baseNarr;
            return (withRef + fxNote).slice(0, 7800);
          })(),
          partyName: partyName || "Cash / Walk-in Customer",
          partyGstin: isGstActive ? partyGstin : "",
          partyPan,
          fromPincode: normalizePincode(fromPincode),
          toPincode: normalizePincode(toPincode),
          distanceKm: Number(ewbDistanceKm) > 0 ? Math.round(Number(ewbDistanceKm)) : null,
          vehicleNo: ewbVehicleNo.replace(/\s+/g, "").toUpperCase(),
          transporterName: ewbTransporterName.trim(),
          transporterId: ewbTransporterId.trim().toUpperCase(),
          ewayBillNo: savedInvoice?.eway_bill_no || alteringVoucher?.eway_bill_no || scannedEwayBillNo.trim(),
          ewayPartBUpdated: Boolean(ewbVehicleNo.trim()),
          taxableAmount: taxableBaseForHeader,
          gstAmount: gstTotalBase,
          igstAmount: autoHeaderIgst,
          cgstAmount: autoHeaderCgst,
          sgstAmount: autoHeaderSgst,
          cessAmount: autoHeaderCess,
          tdsAmount: Number((computed.tdsVal * fx).toFixed(2)),
          tdsSection,
          isImport: Boolean(!isSales && (isImportExportContext || activeSeries.id === "pur_import" || Boolean(boeNumber.trim()))),
          billOfEntryNo: !isSales && isImportExportContext ? boeNumber.trim() : "",
          billOfEntryDate: !isSales && isImportExportContext ? postingDate : "",
          portCode: isImportExportContext ? boePortCode.trim().toUpperCase() : "",
          billOfLadingNo: isSales && isImportExportContext ? shippingBillNo.trim() : "",
          importArchiveId: importArchiveId || undefined,
          autoCreateMasters: true,
          serviceFromDate: serviceFromDate ? serviceFromDate : undefined,
          serviceToDate: serviceToDate ? serviceToDate : undefined,
          packingList:
            packingList.enabled && packingList.entries.length > 0 ? packingList : undefined,
          countryOfResidence: isSales && (activeSeries.id === "export_sez" || isImportExportContext) ? "Overseas" : "India",
          gstRegistrationType:
            isSales && (activeSeries.id === "export_sez" || isImportExportContext)
              ? exportTaxMode === "WITH_IGST"
                ? "Export With IGST (WPAY)"
                : "Export Without IGST (LUT / WOPAY)"
              : isGstActive
                ? "Regular"
                : "Unregistered",
          gstReturnSection:
            isSales && (activeSeries.id === "export_sez" || isImportExportContext)
              ? exportTaxMode === "WITH_IGST"
                ? "EXPWP"
                : "EXPWOP"
              : !isSales && isImportExportContext
                ? "IMPG"
                : isServiceJvPost && isGstActive && partyGstin
                  ? "B2B"
                  : "",
          assessableValue:
            !isSales && isImportExportContext
              ? Number((applyAs2BoeLoading ? computed.as2LandedCost : computed.assessableValueInr).toFixed(2))
              : Number((computed.goodsTaxableTotal * fx).toFixed(2)),
          currencyCode: activeCurrency.code,
          exchangeRate: fx,
          forexAmount: activeCurrency.isSecondary ? computed.grandTotal : 0,
          isRcm: computed.rcmGstTotal > 0,
          inventoryLines: isServiceJvPost
            ? []
            : computed.rowDetails
            .filter((r) => Boolean(r.description?.trim()) && r.qtyNum > 0)
            .map((r) => {
              const matchedItem =
                inventoryItems.find(
                  (it) =>
                    it.name.trim().toLowerCase() === r.description.trim().toLowerCase() &&
                    normalizeUnitSymbol(it.unit) === normalizeUnitSymbol(r.unit)
                ) ??
                inventoryItems.find(
                  (it) => it.name.trim().toLowerCase() === r.description.trim().toLowerCase()
                );
              const share = computed.itemsSubtotal > 0 ? r.txValue / computed.itemsSubtotal : 0;
              return {
                itemId: matchedItem?.id ?? null,
                accountingLedgerId: r.salesLedgerId || resolvedMainLedgerId,
                itemName: r.description.trim(),
                godownName: r.godowns?.[0]?.godown || "Main Location",
                entryDirection: isSales ? ("OUT" as const) : ("IN" as const),
                hsnCode: r.hsnCode || "",
                gstRate: r.gstPct || 0,
                qty: r.qtyNum,
                billedQty: r.qtyNum,
                unitCode: (matchedItem?.unit || r.unit || "PCS").toUpperCase(),
                altQty: r.altQtyNum || 0,
                altUnitCode: (r.altUnit || "").toUpperCase(),
                rate: r.rateNum,
                rateUnitCode: (r.rateUnitCode || matchedItem?.unit || r.unit || "PCS").toUpperCase(),
                discountPct: Number(r.discountPct || 0),
                taxableAmount: Number((r.txValue * fx).toFixed(2)),
                assessableValue:
                  r.useCustomTaxable && Number(r.customTaxableValue) > 0
                    ? Number(Number(r.customTaxableValue).toFixed(2))
                    : !isSales && isImportExportContext && applyAs2BoeLoading && share > 0
                      ? Number((computed.assessableValueInr * share).toFixed(2))
                      : Number((r.txValue * fx).toFixed(2)),
                currencyCode: activeCurrency.code,
                exchangeRate: fx,
                forexAmount: activeCurrency.isSecondary ? Number(r.txValue.toFixed(4)) : 0,
              };
            }),
          lines,
        }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(formatApiError(json.error, "Failed to save invoice"));

      const createdVoucher = json.voucher as { id: string; voucher_number: string };
      const attachedMeta = await postFilesToByos(createdVoucher.id);
      if (attachedMeta.savedCount > 0) {
        setScanDocResult(null);
        onStatus(
          `Saved ${createdVoucher.voucher_number} + mapped ${attachedMeta.savedCount} bill file(s) (${attachedMeta.names.join(", ")}) to voucher ✓`
        );
      }

      if (isAlter) onCancelAlter?.();
      if (resetAfter) {
        const nextNo = computeNextSeriesVoucherNumber(
          activeSeries.prefix,
          [...allVouchers, { entity_id: currentEntity?.id || selectedEntityId, voucher_number: createdVoucher.voucher_number, voucher_type: voucherType }],
          activeSeries.separator ?? "-",
          activeSeries.startNumber ?? 1,
          voucherType,
          currentEntity?.id || selectedEntityId
        );
        setVoucherNoCustomized(false);
        setCustomVoucherNo(nextNo);
        setPackingList(makeEmptyPackingList(isSales ? "DISPATCH" : "RECEIVE"));
        setSavedInvoice(null);
        setRows([makeEmptyItemRow()]);
        setAdditionalLedgers([]);
        setSupplierBillNoCustomized(false);
        setSupplierInvoiceNo(isSales ? "" : nextNo);
        setSuggestedPartyBillNo(null);
        setPartyBillFormatHint(null);
        setSupplierDateCustomized(false);
        setEffectiveDateCustomized(false);
        syncSupplierDateFromIso(postingDate);
        syncEffectiveDateFromIso(postingDate);
        setNarration("");
        setManualDueDate("");
        setPaymentTermsDays("");
        setBillCustomFields([]);
        setDispatchCustomFields([]);
        setShipToCustomFields([]);
        setAs11RateMeta(null);
        setBoeDutySeparateMode(false);
        setBoeBcdInr("");
        setBoeSwsInr("");
        setBoeCaidcInr("");
        setBoeFineInr("");
        setBoeExplicitIgstInr("");
        setBoeChallanNo("");
        setContainerStagedFiles([]);
        setServiceJvMode(false);
        setServiceDetectionReason("");
        setServiceFromDate("");
        setServiceToDate("");
        setEwbVehicleNo("");
        setEwbDriverMobile("");
        setEwbTransporterId("");
        setEwbTransporterName("");
        setScannedEwayBillNo("");
        setLrNo("");
        const mappedSuffix =
          attachedMeta.savedCount > 0
            ? ` + PDF mapped (${attachedMeta.names.join(", ")}) ✓`
            : "";
        const autoPartyMsg = json.autoCreatedParty?.name
          ? ` + Created Party "${json.autoCreatedParty.name}"`
          : "";
        const autoItemsMsg =
          Array.isArray(json.autoCreatedItems) && json.autoCreatedItems.length > 0
            ? ` + Created ${json.autoCreatedItems.length} Item(s)`
            : "";
        const prepaidMsg = json.prepaidSchedule?.prepaidTotal
          ? ` + Prepaid Asset ₹${Number(json.prepaidSchedule.prepaidTotal).toLocaleString("en-IN", { minimumFractionDigits: 2 })}`
          : "";
        const vchLabel = isServiceJvPost ? "Service JV" : "Voucher";
        onStatus(`Saved ${vchLabel} ${createdVoucher.voucher_number}${mappedSuffix}${autoPartyMsg}${autoItemsMsg}${prepaidMsg}! Next: ${nextNo}`);
        dispatch(setRecentSavedIds({ voucherId: createdVoucher.id }));
        dispatch(
          notifySaveSuccess({
            kind: "VOUCHER",
            title: `${createdVoucher.voucher_number} Saved Successfully ✓`,
            subtitle: `${isServiceJvPost ? "Service Bill JV (No stock impact) • " : ""}${
              attachedMeta.savedCount > 0 ? `Mapped ${attachedMeta.names.join(", ")} • ` : ""
            }${autoPartyMsg ? `${autoPartyMsg.replace(" + ", "")} • ` : ""}${autoItemsMsg ? `${autoItemsMsg.replace(" + ", "")} • ` : ""}${prepaidMsg ? `${prepaidMsg.replace(" + ", "")} • ` : ""}Next ready: ${nextNo}`,
            nextStepLabel: "Ready for Next Entry",
          })
        );
      } else {
        const cv = createdVoucher as Record<string, unknown>;
        setSavedInvoice({
          id: createdVoucher.id,
          voucher_number: createdVoucher.voucher_number,
          public_share_id: typeof cv.public_share_id === "string" && cv.public_share_id ? cv.public_share_id : undefined,
          eway_bill_no: typeof cv.eway_bill_no === "string" && cv.eway_bill_no ? cv.eway_bill_no : undefined,
          eway_date: typeof cv.eway_date === "string" && cv.eway_date ? cv.eway_date : undefined,
          eway_valid_until: typeof cv.eway_valid_until === "string" && cv.eway_valid_until ? cv.eway_valid_until : undefined,
          eway_qr_payload: typeof cv.eway_qr_payload === "string" && cv.eway_qr_payload ? cv.eway_qr_payload : undefined,
          vehicle_no: typeof cv.vehicle_no === "string" && cv.vehicle_no ? cv.vehicle_no : undefined,
          irn_no: typeof cv.irn_no === "string" && cv.irn_no ? cv.irn_no : undefined,
          irn_ack_no: typeof cv.irn_ack_no === "string" && cv.irn_ack_no ? cv.irn_ack_no : undefined,
          irn_ack_date: typeof cv.irn_ack_date === "string" && cv.irn_ack_date ? cv.irn_ack_date : undefined,
          irn_signed_qr: typeof cv.irn_signed_qr === "string" && cv.irn_signed_qr ? cv.irn_signed_qr : undefined,
          voucher_sub_type: typeof cv.voucher_sub_type === "string" && cv.voucher_sub_type ? cv.voucher_sub_type : undefined,
          gst_return_section: typeof cv.gst_return_section === "string" && cv.gst_return_section ? cv.gst_return_section : undefined,
        });
        const mappedSuffix =
          attachedMeta.savedCount > 0
            ? ` + PDF mapped (${attachedMeta.names.join(", ")}) ✓`
            : "";
        onStatus(
          `Saved ${isServiceJvPost ? "Service JV " : ""}${createdVoucher.voucher_number} (₹${formatInr(computed.grandTotal)})${mappedSuffix}!`
        );
        dispatch(setRecentSavedIds({ voucherId: createdVoucher.id }));
        dispatch(
          notifySaveSuccess({
            kind: "VOUCHER",
            title: `${createdVoucher.voucher_number} Saved Successfully ✓`,
            subtitle: `${isServiceJvPost ? "Service Bill JV (No stock impact) • " : ""}${partyName || "Walk-in Party"} • Total: ${activeCurrency.symbol}${formatInr(computed.grandTotal)}${
              attachedMeta.savedCount > 0 ? ` • PDF: ${attachedMeta.names.join(", ")}` : ""
            }`,
            nextStepLabel: "Print PDF or Create E-Way Bill",
          })
        );
        setNextWindowCard({
          kind: "VOUCHER",
          title: `Voucher ${createdVoucher.voucher_number} Saved Successfully ✓`,
          subtitle: `Posted to Double-Entry Ledger & Stock Register for ${partyName || "Walk-in Party"}.`,
          details: [
            `Voucher Date: ${postingDate} • Grand Total: ${activeCurrency.symbol}${formatInr(computed.grandTotal)}`,
            `GST Total: ${activeCurrency.symbol}${formatInr(computed.invoiceGstTotal)} • Items: ${computed.rowDetails.filter((r) => !isBlankItemRow(r)).length}`,
          ],
          primaryLabel: "Next Window: Preview & Print PDF Invoice →",
          onPrimary: () => {
            setNextWindowCard(null);
            setShowPreviewModal(true);
          },
          secondaryLabel: "Create Next Invoice (Same Series) →",
          onSecondary: () => {
            const nextNo = computeNextSeriesVoucherNumber(
              activeSeries.prefix,
              [...allVouchers, { entity_id: currentEntity?.id || selectedEntityId, voucher_number: createdVoucher.voucher_number, voucher_type: voucherType }],
              activeSeries.separator ?? "-",
              activeSeries.startNumber ?? 1,
              voucherType,
              currentEntity?.id || selectedEntityId
            );
            setVoucherNoCustomized(false);
            setCustomVoucherNo(nextNo);
            setPackingList(makeEmptyPackingList(isSales ? "DISPATCH" : "RECEIVE"));
            setSavedInvoice(null);
            setRows([makeEmptyItemRow()]);
            setAdditionalLedgers([]);
            setSupplierBillNoCustomized(false);
            setSupplierInvoiceNo(isSales ? "" : nextNo);
            setNarration("");
            setManualDueDate("");
            setPaymentTermsDays("");
            setBillCustomFields([]);
            setDispatchCustomFields([]);
            setShipToCustomFields([]);
            setAs11RateMeta(null);
            setBoeDutySeparateMode(false);
            setBoeBcdInr("");
            setBoeSwsInr("");
            setBoeCaidcInr("");
            setBoeFineInr("");
            setBoeExplicitIgstInr("");
            setBoeChallanNo("");
            setContainerStagedFiles([]);
            setNextWindowCard(null);
          },
        });
      }
      await onReloadWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save invoice");
    } finally {
      setBusy(false);
    }
  }

  async function handleSheetFileUpload(file: File) {
    setSheetBusy(true);
    onError(null);
    try {
      const fd = new FormData();
      fd.set("file", file);
      const res = await fetch("/api/accounting/sheet-import", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok) throw new Error(formatApiError(json.error, "Failed to parse sheet"));
      setSheetFileName(file.name);
      setSheetMetaNames(json.detectedSheetNames || []);
      setSheetDrafts(json.drafts || []);
      if ((json.drafts || []).length === 0) {
        onError(`No structured BOE/Invoice/Export rows recognized in "${file.name}". Download our sample CSV or check headers.`);
      } else {
        onStatus(`Parsed ${json.draftsCount} voucher(s) & ${json.totalLineItems} item lines from "${file.name}" ✓`);
      }
    } catch (err) {
      onError(err instanceof Error ? err.message : "Sheet upload error");
    } finally {
      setSheetBusy(false);
    }
  }

  async function handleSheetTextParse() {
    if (!sheetPasteText.trim()) return;
    setSheetBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/accounting/sheet-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: sheetPasteText, fileName: "pasted-sheet.csv" }),
      });
      const json = await res.json();
      if (!res.ok) throw new Error(formatApiError(json.error, "Parse error"));
      setSheetFileName("Pasted Excel / CSV / JSON");
      setSheetMetaNames([]);
      setSheetDrafts(json.drafts || []);
      onStatus(`Parsed ${json.draftsCount} voucher(s) & ${json.totalLineItems} lines from pasted data ✓`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Parse error");
    } finally {
      setSheetBusy(false);
    }
  }

  async function handleContainerBundleUpload(fileList: FileList) {
    const files = Array.from(fileList || []).filter((f) => f.size > 0);
    if (files.length === 0) return;
    setSheetBusy(true);
    onError(null);
    try {
      const fd = new FormData();
      if (tenantId) fd.set("tenantId", tenantId);
      if (currentEntity?.id) fd.set("entityId", currentEntity.id);
      files.forEach((f) => fd.append("files", f));
      const res = await fetch("/api/accounting/container-import", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok) throw new Error(formatApiError(json.error, "Container PDF bundle parse failed"));

      const parsedDraft = json.draft as ContainerBundleDraft;
      const mappings = (json.itemMappings || []) as SemanticItemMappingResult[];
      const autoEnt =
        (json.matchedEntity as { id?: string; name?: string; gstin?: string | null; reason?: string } | null) || null;
      const localEntHit = !autoEnt?.id
        ? matchEntityByDocument({
            entities,
            gstin: parsedDraft.consigneeGstin,
            name: parsedDraft.consigneeName,
          })
        : null;
      const targetEntityId = autoEnt?.id || localEntHit?.entity.id || "";
      const targetEntityName = autoEnt?.name || localEntHit?.entity.name || "";
      const targetEntityReason = autoEnt?.reason || localEntHit?.label || "";
      if (targetEntityId && targetEntityId !== currentEntity?.id) {
        onSelectEntityId?.(targetEntityId);
      }
      setSheetFileName(`${files.length} Container Doc(s): ${parsedDraft.invoiceNo || parsedDraft.boeOrShippingBillNo || files[0].name}`);
      setSheetMetaNames([]);
      setSheetDrafts(parsedDraft ? [parsedDraft] : []);
      setContainerFilesSummary(json.filesSummary || []);
      setContainerMissingSignals(json.missingSignals || []);
      setContainerTallyBlueprint(json.tallyXmlBlueprint || null);
      setContainerItemMappings(mappings);
      const initChoices: Record<number, { masterItemId: string | null; itemName: string; remember: boolean }> = {};
      mappings.forEach((m, idx) => {
        initChoices[idx] = {
          masterItemId: m.matchedMasterItemId,
          itemName: m.matchedMasterItemName || m.rawItemName,
          remember: false,
        };
      });
      setContainerMappingChoices(initChoices);
      setContainerStagedFiles(files);
      setImportArchiveId(typeof json.archiveId === "string" ? json.archiveId : null);
      setLastImportVectorMeta(json.archiveVectorInfo || null);
      onStatus(
        `${targetEntityName ? `Auto-Selected Company: ${targetEntityName} (${targetEntityReason}) • ` : ""}Extracted ${parsedDraft.lines.length} items from ${files.length} container doc(s) (${parsedDraft.currencyCode} ${parsedDraft.totalForex.toFixed(2)} @ ₹${parsedDraft.exchangeRate})${json.archiveVectorInfo ? ` • Saved JSON Vector (${json.archiveVectorInfo.model}, ${json.archiveVectorInfo.dims}d)` : ""} ✓`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Container PDF bundle upload error");
    } finally {
      setSheetBusy(false);
    }
  }

  async function persistConfirmedContainerAliases(supplierName: string) {
    if (!currentEntity || containerItemMappings.length === 0) return;
    const toSave: Array<{
      supplierPattern?: string;
      rawName: string;
      masterItemId: string;
      masterItemName: string;
      updatedAt: string;
    }> = [];
    containerItemMappings.forEach((m, idx) => {
      const ch = containerMappingChoices[idx];
      if (ch?.remember && ch.masterItemId && ch.itemName) {
        toSave.push({
          supplierPattern: supplierName || undefined,
          rawName: m.rawItemName,
          masterItemId: ch.masterItemId,
          masterItemName: ch.itemName,
          updatedAt: new Date().toISOString(),
        });
      }
    });
    if (toSave.length === 0) return;
    const existing = Array.isArray(features.supplierItemAliases) ? features.supplierItemAliases : [];
    const merged = [
      ...existing.filter((e) => !toSave.some((n) => n.rawName.toLowerCase() === e.rawName.toLowerCase())),
      ...toSave,
    ].slice(-200);
    await fetch("/api/accounting/entities", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        tenantId,
        entityId: currentEntity.id,
        featureFlags: { supplierItemAliases: merged },
      }),
    }).catch(() => {});
  }

  function resolveMappedDraftLines(
    d: ContainerBundleDraft,
    autoMapOverride?: boolean,
    choicesOverride?: Record<number, { masterItemId: string | null; itemName: string; remember: boolean }>
  ) {
    const useAuto = autoMapOverride ?? containerMasterAutoMap;
    const chMap = choicesOverride ?? containerMappingChoices;
    return d.lines.map((l, idx) => {
      const ch = chMap[idx];
      const rawBoeDesc = (d.rawBoeDescriptions?.[idx] || l.itemName || "").trim();
      const chosenName = useAuto
        ? (ch?.itemName || l.itemName).trim()
        : (ch?.itemName && ch.masterItemId === null ? ch.itemName : l.itemName).trim();
      return {
        ...l,
        chosenName,
        chosenMasterId: useAuto ? ch?.masterItemId || null : null,
        rawSupplierDesc: rawBoeDesc ? `BOE/GST Desc: ${rawBoeDesc}` : "",
        rawBoeDesc,
      };
    });
  }

  function applySheetDraftToStudio(
    d: ContainerBundleDraft,
    override?: {
      autoMap?: boolean;
      choices?: Record<number, { masterItemId: string | null; itemName: string; remember: boolean }>;
      stagedFiles?: File[];
    }
  ) {
    const autoEntHit = matchEntityByDocument({
      entities,
      gstin: d.consigneeGstin,
      name: d.consigneeName,
    });
    if (autoEntHit && autoEntHit.entity.id !== currentEntity?.id) {
      onSelectEntityId?.(autoEntHit.entity.id);
    }
    if (d.voucherType === "SALES" && !isSales) onSwitchVoucherType("SALES");
    if (d.voucherType === "PURCHASE" && isSales) onSwitchVoucherType("PURCHASE");
    setEnableImportExport(true);
    setSupplyMode("INTER");
    const cur = (d.currencyCode || "USD").toUpperCase();
    const ex = d.exchangeRate > 0 ? d.exchangeRate : 85.5;
    if (cur !== primaryCurrency.code) {
      setSecondaryCurrencies((prev) => {
        if (prev.some((c) => c.code === cur)) return prev;
        return [...prev, { id: `cur_${cur.toLowerCase()}`, code: cur, symbol: cur === "USD" ? "$" : cur, name: cur, rateToPrimary: String(ex) }];
      });
    }
    setActiveCurrencyCode(cur);
    setInvoiceExchangeRate(cur === primaryCurrency.code ? "1" : String(ex));
    setManualFxOverride(true);
    setBoeCbicRate(String(d.cbicRate || ex));
    syncDateFromIso(d.postingDate);
    if (d.voucherType === "PURCHASE") {
      setSelectedSeriesId("pur_import");
      const impAcc = accounts.find((a) => /IMPORT\s*PURCHASE/i.test(a.name));
      if (impAcc) setMainLedgerId(impAcc.id);
      setSupplierInvoiceNo(d.invoiceNo || "");
      setSupplierBillNoCustomized(true);
      syncSupplierDateFromIso(d.boeOrShippingBillDate || d.postingDate);
      setBoeNumber(d.boeOrShippingBillNo || "");
      setBoePortCode(d.portCode || "");
      setBoeFreightInsInr(String((d.freightInr || 0) + (d.insuranceInr || 0)));
      const useSeparateTally = containerDutyMode === "TALLY_XML_SEPARATE";
      setBoeDutySeparateMode(useSeparateTally);
      setApplyAs2BoeLoading(!useSeparateTally);
      setBoeBcdInr(d.bcdInr && d.bcdInr > 0 ? String(d.bcdInr) : "");
      setBoeSwsInr(d.swsInr && d.swsInr > 0 ? String(d.swsInr) : "");
      setBoeCaidcInr(d.caidcOrOtherDutyInr && d.caidcOrOtherDutyInr > 0 ? String(d.caidcOrOtherDutyInr) : "");
      setBoeFineInr(d.fineInr && d.fineInr > 0 ? String(d.fineInr) : "");
      setBoeExplicitIgstInr(d.totalIgstInr > 0 ? String(d.totalIgstInr) : "");
      setBoeChallanNo(d.challanNo || "");
      setShowBoeCalculator(true);
      const avgBcd =
        d.totalBasicInr > 0 && d.totalCustomDutyInr > 0
          ? ((d.totalCustomDutyInr / 1.1 / d.totalBasicInr) * 100).toFixed(2)
          : String(d.lines[0]?.customDutyPct ?? 10);
      setBoeBcdPct(avgBcd);
      setBoeIgstPct(String(d.lines[0]?.gstRate ?? 18));
    } else {
      setSelectedSeriesId("export_sez");
      setShippingBillNo(d.boeOrShippingBillNo || "");
      setBoePortCode(d.portCode || "");
      setExportTaxMode(d.entryMode === "EXPORT_WPAY" ? "WITH_IGST" : "LUT_ZERO");
    }
    if (d.boeOrShippingBillNo && d.voucherType === "PURCHASE") {
      setCustomVoucherNo(d.boeOrShippingBillNo);
    } else if (d.invoiceNo) {
      setCustomVoucherNo(d.invoiceNo);
    }

    const supNorm = (d.partyName || "Overseas Supplier").trim();
    const matchedParty = parties.find(
      (p) => p.name.trim().toLowerCase() === supNorm.toLowerCase()
    );
    const matchedPartyGl = accounts.find(
      (a) => a.account_group === "LIABILITY" && a.name.trim().toLowerCase() === supNorm.toLowerCase()
    );
    if (matchedParty) {
      setSelectedPartyId(matchedParty.id);
      setPartyName(matchedParty.name);
      setPartyQuery(matchedParty.name);
    } else {
      setPartyName(supNorm);
      setPartyQuery(supNorm);
    }
    if (matchedPartyGl) setPartyGlId(matchedPartyGl.id);
    setPartyRegType("Overseas");
    setPartyGstin("");
    if (d.exporterAddress) setBuyerAddress(d.exporterAddress);

    // Populate Dispatch From (Container / BL / Origin) & Ship To (Importer Consignee)
    if (d.exporterAddress || d.containerNo || d.blNo || d.fromPincode) {
      setShowDispatchFrom(true);
      setSyncDispatchWithReg(false);
      setDispatchFromName(matchedParty?.name || supNorm);
      if (d.portHeaderAddress || d.exporterAddress) setDispatchFromAddress(d.portHeaderAddress || d.exporterAddress || "");
      const dispPinSt = indianPincodeToState(d.fromPincode)?.stateName;
      if (dispPinSt || d.countryOfOrigin) setDispatchFromState(dispPinSt || d.countryOfOrigin || "");
      if (d.fromPincode) setDispatchFromPincode(d.fromPincode);
      const dispExtra: Array<{ id: string; label: string; value: string }> = [];
      const dcTag = (d.invoiceNo || d.boeOrShippingBillNo || "imp").replace(/[^A-Za-z0-9]/g, "");
      if (d.containerNo) dispExtra.push({ id: `dc_${dcTag}_1`, label: "Container No.", value: d.containerNo });
      if (d.blNo) dispExtra.push({ id: `dc_${dcTag}_2`, label: "BL No.", value: d.blNo });
      if (d.portOfDischarge) dispExtra.push({ id: `dc_${dcTag}_3`, label: "Discharge Port", value: d.portOfDischarge });
      if (d.challanNo) dispExtra.push({ id: `dc_${dcTag}_4`, label: "Customs Challan", value: d.challanNo });
      setDispatchCustomFields(dispExtra);
    }
    if (d.consigneeName || d.consigneeAddress || d.toPincode) {
      setShowShipTo(true);
      if (d.consigneeName) setConsigneeName(d.consigneeName);
      if (d.consigneeAddress) setConsigneeAddress(d.consigneeAddress);
      if (d.consigneeGstin) setConsigneeGstin(d.consigneeGstin);
      if (d.toPincode) {
        setConsigneePincode(d.toPincode);
        const shipPinSt = indianPincodeToState(d.toPincode)?.stateName;
        if (shipPinSt) setConsigneeState(shipPinSt);
      }
    }
    if (d.fromPincode) setFromPincode(d.fromPincode);
    if (d.toPincode) setToPincode(d.toPincode);
    if (d.distanceKm) setEwbDistanceKm(String(d.distanceKm));

    const mappedLines = resolveMappedDraftLines(d, override?.autoMap, override?.choices);
    void persistConfirmedContainerAliases(matchedParty?.name || supNorm);
    // Reset any stale manual GST ledger choice so Purchase strictly selects Input IGST Credit Ledger
    setGstTaxLedgerId("");
    // Keep exact forex invoice cents on Import BOE (never auto-round $15,198.09 to $15,198.00)
    if (cur !== primaryCurrency.code) {
      setAutoRoundOff(false);
      setManualRoundOff("0");
    }

    setRows(
      mappedLines.map((l, idx) => {
        const lineAssessInr = Number(l.assessableValueInr || 0);
        const lineDutiesInr = Number(
          (
            (l.bcdAmountInr || 0) +
            (l.swsAmountInr || 0) +
            (l.caidcAmountInr || 0) +
            (l.otherCustomDutyInr || 0)
          ).toFixed(2)
        );
        // Under Sec 3(7) Customs Tariff Act & TallyPrime Import XML:
        // GST Taxable Value = BOE Assessable Value + BCD + SWS (+ CAIDC/other customs duty),
        // so Taxable Value * GST Rate = exact BOE IGST per item!
        const lineGstTaxableInr = Number((lineAssessInr + lineDutiesInr).toFixed(2));
        const lineBasicInr = Number(l.basicAmountInr || 0);
        const hasSeparateBoeAssess =
          d.voucherType === "PURCHASE" &&
          lineGstTaxableInr > 0 &&
          (Math.abs(lineGstTaxableInr - lineBasicInr) > 0.01 || Boolean(d.boeOrShippingBillNo));
        const rowGstRate = d.entryMode === "EXPORT_WOPAY" ? 0 : typeof l.gstRate === "number" && Number.isFinite(l.gstRate) ? l.gstRate : 0;
        const autoRowTaxLedgerId =
          d.voucherType === "PURCHASE"
            ? pickBestTaxLedgerId({
                accounts,
                isSales: false,
                isImport: true,
                isInterState: true,
                head: "IGST",
                rate: rowGstRate,
              })
            : "";
        return {
          id: `sheet_row_${idx}_${l.itemName.slice(0, 8).replace(/[^A-Za-z0-9]/g, "")}`,
          description: l.chosenName,
          showExtraDesc: Boolean(l.rawSupplierDesc),
          extraDescription: l.rawSupplierDesc,
          godown: l.godownName || "Main Location",
          godowns: [{ id: `sh_gd_${idx}`, godown: l.godownName || "Main Location", qty: String(l.qty), rate: String(cur === primaryCurrency.code ? l.rateInr : l.rateForex), unit: l.unit }],
          hsnCode: l.hsnCode || "",
          hsnDescription: "",
          supplyType: "Goods",
          taxabilityType: d.entryMode === "EXPORT_WOPAY" ? "Exempt" : "Taxable",
          natureOfTransaction: d.voucherType === "PURCHASE" ? "Imports - Taxable" : "Exports - Zero-Rated",
          salesLedgerId: (accounts.find((a) => /IMPORT\s*PURCHASE/i.test(a.name))?.id) || resolvedMainLedgerId,
          taxLedgerId: autoRowTaxLedgerId,
          qty: String(l.qty),
          unit: l.unit || "PCS",
          unitLocked: false,
          altQty: l.altQty > 0 ? String(l.altQty) : "",
          altUnit: l.altUnit || "",
          rateUnitCode: l.rateUnitCode || l.unit || "PCS",
          altManualOverride: l.altQty > 0,
          altSourceLabel: "Container PDF",
          extraUnitValues: l.altUnit && l.altQty > 0 ? { [l.altUnit]: String(l.altQty) } : {},
          rate: String(cur === primaryCurrency.code ? l.rateInr : l.rateForex),
          discountPct: "0",
          useCustomTaxable: hasSeparateBoeAssess,
          customTaxableValue: hasSeparateBoeAssess ? String(lineGstTaxableInr) : "",
          gstRate: String(rowGstRate),
          cessRate: "0",
          customDutyRate: String(l.customDutyPct || 0),
          boeBcdAmt: Number(l.bcdAmountInr || 0),
          boeSwsAmt: Number(l.swsAmountInr || 0),
          boeCaidcAmt: Number((l.caidcAmountInr || 0) + (l.otherCustomDutyInr || 0)),
          boeIgstAmt: Number(l.gstAmountInr || 0),
          isRcm: false,
        };
      })
    );

    const activeFiles = override?.stagedFiles ?? containerStagedFiles;
    if (activeFiles.length > 0 && containerAutoAttach) {
      if (override?.stagedFiles) setContainerStagedFiles(override.stagedFiles);
      setShowDriveBox(true);
    } else if (!override?.stagedFiles) {
      setContainerStagedFiles([]);
    }
    setShowSheetImportModal(false);
    onStatus(
      `${autoEntHit ? `Company: ${autoEntHit.entity.name} (${autoEntHit.label}) • ` : ""}Loaded ${mappedLines.length} items (${d.currencyCode} ${d.totalForex.toFixed(2)} @ ₹${ex} = ₹${formatInr(d.totalBasicInr)}) with separate Master Name & BOE/GST Desc + staged ${containerAutoAttach ? activeFiles.length : 0} source doc(s) ✓`
    );
  }

  const consumedBundleTokenRef = useRef<number>(0);
  useEffect(() => {
    if (!pendingContainerBundle || pendingContainerBundle.token === consumedBundleTokenRef.current) return;
    consumedBundleTokenRef.current = pendingContainerBundle.token;
    const bundle = pendingContainerBundle;
    queueMicrotask(() => {
      const useAuto = bundle.masterAutoMap ?? true;
      setContainerMasterAutoMap(useAuto);
      setSheetDrafts([bundle.draft]);
      setContainerItemMappings(bundle.itemMappings);
      const nextChoices: Record<number, { masterItemId: string | null; itemName: string; remember: boolean }> = {};
      bundle.itemMappings.forEach((m, idx) => {
        nextChoices[idx] = {
          masterItemId: useAuto ? m.matchedMasterItemId : null,
          itemName: useAuto ? (m.matchedMasterItemName || m.rawItemName) : (bundle.draft.lines[idx]?.itemName || m.rawItemName),
          remember: false,
        };
      });
      setContainerMappingChoices(nextChoices);
      applySheetDraftToStudio(bundle.draft, {
        autoMap: useAuto,
        choices: nextChoices,
        stagedFiles: bundle.files,
      });
      onConsumePendingBundle?.();
    });
  });

  async function handleBatchPostSheetDrafts() {
    if (!currentEntity || !resolvedMainLedgerId || !resolvedPartyGlId || sheetDrafts.length === 0) {
      onError("Select an Entity and upload at least 1 valid draft first.");
      return;
    }
    setSheetBusy(true);
    onError(null);
    let okCount = 0;
    try {
      for (const d of sheetDrafts) {
        if (d.lines.length === 0) continue;
        const fx = d.currencyCode !== "INR" ? d.exchangeRate || 85.5 : 1;
        const supNorm = (d.partyName || "Overseas Supplier").trim();
        const matchedPartyGl = accounts.find(
          (a) => a.account_group === "LIABILITY" && a.name.trim().toLowerCase() === supNorm.toLowerCase()
        );
        const partyCreditGl = matchedPartyGl?.id || resolvedPartyGlId;
        const mappedLines = resolveMappedDraftLines(d);
        await persistConfirmedContainerAliases(supNorm);

        const isTallyImport = d.voucherType === "PURCHASE" && containerDutyMode === "TALLY_XML_SEPARATE";
        const mainAmt = Number((d.voucherType === "PURCHASE" ? d.totalBasicInr : d.totalBasicInr).toFixed(2));
        const assessVal = Number((d.totalAssessableInr || mainAmt).toFixed(2));
        const igstAmt = Number(d.totalIgstInr.toFixed(2));
        const bcdAmt = Number((d.bcdInr || 0).toFixed(2));
        const swsAmt = Number((d.swsInr || 0).toFixed(2));
        const caidcAmt = Number((d.caidcOrOtherDutyInr || 0).toFixed(2));
        const fineAmt = Number((d.fineInr || 0).toFixed(2));
        const boeLabel = d.boeOrShippingBillNo ? ` (BOE ${d.boeOrShippingBillNo}${d.challanNo ? ` | Challan ${d.challanNo}` : ""})` : "";

        const igstSlabs =
          d.igstBreakdownByRate && d.igstBreakdownByRate.length > 0
            ? d.igstBreakdownByRate
            : igstAmt > 0
              ? [{ gstRate: d.lines[0]?.gstRate || 18, igstAmount: igstAmt }]
              : [];
        const { purchaseAccId, dutyLines } = buildTallyXmlCustomsDutyLegs({
          accounts,
          fallbackMainId: resolvedMainLedgerId,
          fallbackGstId: resolvedGstLedgerId,
          fallbackDutyId: resolvedCustomDutyLedgerId,
          bcdAmt,
          swsAmt,
          caidcAmt,
          fineAmt,
          igstSlabs,
          boeLabel,
        });

        const voucherLines: Array<{
          accountId: string;
          debit: number;
          credit: number;
          hsnCode?: string;
          gstRate?: number;
          isRcm?: boolean;
          isPartyLedger?: boolean;
          itemDescription?: string;
          description: string;
        }> = isTallyImport
          ? [
              {
                accountId: purchaseAccId,
                debit: mainAmt,
                credit: 0,
                itemDescription: `IMPORT PURCHASE ${d.invoiceNo} | ${mappedLines.map((x) => `${x.chosenName}${x.rawBoeDesc ? ` [GST: ${x.rawBoeDesc}]` : ""}`).join("; ")}`.slice(0, 500),
                description: `IMPORT PURCHASE ${d.invoiceNo} (${d.currencyCode} ${d.totalForex.toFixed(2)} @ ₹${fx})`,
              },
              {
                accountId: partyCreditGl,
                debit: 0,
                credit: mainAmt,
                isPartyLedger: true,
                itemDescription: supNorm,
                description: `${supNorm} [${d.currencyCode} ${d.totalForex.toFixed(2)} @ ₹${fx}]`,
              },
              ...dutyLines,
            ]
          : [
              {
                accountId: d.voucherType === "PURCHASE" ? purchaseAccId : resolvedMainLedgerId,
                debit: d.voucherType === "PURCHASE" ? assessVal : 0,
                credit: d.voucherType === "SALES" ? mainAmt : 0,
                itemDescription: mappedLines.map((x) => `${x.chosenName}\nBOE/GST Desc: ${x.rawBoeDesc}`).join("; ").slice(0, 500),
                description: `${d.entryMode} ${d.invoiceNo}`,
              },
              ...(igstAmt > 0
                ? [
                    {
                      accountId:
                        pickBestTaxLedgerId({
                          accounts,
                          isSales: d.voucherType === "SALES",
                          isImport: d.voucherType === "PURCHASE",
                          isInterState: true,
                          head: "IGST",
                          rate: d.lines[0]?.gstRate || 18,
                        }) ||
                        resolvedIgstLedgerId ||
                        resolvedMainLedgerId,
                      debit: d.voucherType === "PURCHASE" ? igstAmt : 0,
                      credit: d.voucherType === "SALES" ? igstAmt : 0,
                      description: d.voucherType === "PURCHASE" ? "IGST ITC on Import BOE (4A(1))" : "IGST on Export (WPAY)",
                    },
                  ]
                : []),
              {
                accountId: partyCreditGl,
                debit: d.voucherType === "SALES" ? Number((mainAmt + igstAmt).toFixed(2)) : 0,
                credit: d.voucherType === "PURCHASE" ? Number((assessVal + igstAmt).toFixed(2)) : 0,
                isPartyLedger: true,
                description: supNorm,
              },
            ];

        const drSum = voucherLines.reduce((s, l) => s + l.debit, 0);
        const crSum = voucherLines.reduce((s, l) => s + l.credit, 0);
        const rndDiff = Number((drSum - crSum).toFixed(2));
        if (Math.abs(rndDiff) > 0.001) {
          const roundAcc = accounts.find((a) => /round\s*off/i.test(a.name))?.id || purchaseAccId;
          voucherLines.push({
            accountId: roundAcc,
            debit: rndDiff < 0 ? Math.abs(rndDiff) : 0,
            credit: rndDiff > 0 ? rndDiff : 0,
            description: "Round Off",
          });
        }

        const res = await fetch("/api/accounting/vouchers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            tenantId,
            entityId: currentEntity.id,
            voucherType: d.voucherType,
            voucherPrefix: d.voucherType === "PURCHASE" ? "IMP" : "EXP",
            voucherNumber: (d.voucherType === "PURCHASE" && d.boeOrShippingBillNo) ? d.boeOrShippingBillNo : (d.invoiceNo || undefined),
            postingDate: d.postingDate,
            effectiveDate: d.postingDate,
            supplierInvoiceNo: d.voucherType === "PURCHASE" ? d.invoiceNo : "",
            supplierInvoiceDate: d.voucherType === "PURCHASE" ? d.boeOrShippingBillDate || d.postingDate : "",
            partyName: supNorm,
            partyGstin: "",
            taxableAmount: assessVal,
            gstAmount: igstAmt,
            igstAmount: igstAmt,
            isImport: d.voucherType === "PURCHASE",
            billOfEntryNo: d.voucherType === "PURCHASE" ? d.boeOrShippingBillNo : "",
            billOfEntryDate: d.voucherType === "PURCHASE" ? d.boeOrShippingBillDate : "",
            billOfLadingNo: d.voucherType === "SALES" ? d.boeOrShippingBillNo : (d.blNo || ""),
            billOfLadingDate: d.voucherType === "SALES" ? d.boeOrShippingBillDate : "",
            portCode: d.portCode,
            fromPincode: d.fromPincode || "",
            toPincode: d.toPincode || "",
            distanceKm: d.distanceKm && d.distanceKm > 0 ? Math.round(d.distanceKm) : null,
            countryOfResidence: "Overseas",
            gstRegistrationType: d.entryMode === "IMPORT_PURCHASE" ? "Overseas" : d.entryMode === "EXPORT_WPAY" ? "Export With IGST (WPAY)" : "Export Without IGST (LUT / WOPAY)",
            gstReturnSection: d.entryMode === "IMPORT_PURCHASE" ? "IMPG" : d.entryMode === "EXPORT_WPAY" ? "EXPWP" : "EXPWOP",
            assessableValue: assessVal,
            currencyCode: d.currencyCode,
            exchangeRate: fx,
            forexAmount: d.totalForex,
            narration: `Container Import (${d.sourceFormat}): Inv ${d.invoiceNo}${boeLabel}${d.containerNo ? ` | Cont ${d.containerNo}` : ""} | ${d.currencyCode} ${d.totalForex.toFixed(2)} @ ₹${fx}`,
            lines: voucherLines,
            inventoryLines: mappedLines.map((l) => ({
              itemId: l.chosenMasterId,
              accountingLedgerId: purchaseAccId,
              itemName: l.chosenName,
              godownName: l.godownName || "Main Location",
              entryDirection: d.voucherType === "SALES" ? "OUT" : "IN",
              hsnCode: l.hsnCode || "",
              gstRate: l.gstRate,
              qty: l.qty,
              billedQty: l.qty,
              unitCode: l.unit,
              altQty: l.altQty || 0,
              altUnitCode: l.altUnit || "",
              rate: d.currencyCode === "INR" ? l.rateInr : l.rateForex,
              rateUnitCode: l.rateUnitCode || l.unit,
              taxableAmount: l.basicAmountInr,
              assessableValue: l.assessableValueInr || l.basicAmountInr,
              currencyCode: d.currencyCode,
              exchangeRate: fx,
              forexAmount: l.amountForex,
            })),
          }),
        });
        const j = await res.json();
        if (!res.ok) throw new Error(formatApiError(j.error, `Failed posting ${d.invoiceNo}`));
        if (containerAutoAttach && containerStagedFiles.length > 0 && j.voucher?.id) {
          await postFilesToByos(j.voucher.id, containerStagedFiles);
        }
        okCount++;
      }
      setShowSheetImportModal(false);
      setSheetDrafts([]);
      setContainerFilesSummary([]);
      setContainerItemMappings([]);
      setContainerStagedFiles([]);
      onStatus(`Auto-Posted ${okCount} Purchase Voucher(s) + Attached Container Docs & Synced GSTR Registers ✓`);
      await onReloadWorkspace();
    } catch (err) {
      onError(err instanceof Error ? err.message : "Batch container post error");
    } finally {
      setSheetBusy(false);
    }
  }

  const resolvedMainAccObj = useMemo(
    () => primaryGroupAccounts.find((a) => a.id === resolvedMainLedgerId) ?? null,
    [primaryGroupAccounts, resolvedMainLedgerId]
  );
  const resolvedMainAccName = useMemo(
    () => (resolvedMainAccObj?.name || "").toLowerCase(),
    [resolvedMainAccObj]
  );
  const salesHeadMlHsn = useMemo(() => {
    const label = resolvedMainAccObj?.name || "";
    const preds = label ? predictHsnLocally(label, 3) : [];
    const firstGoods = preds.find((p) => p.type === "GOODS") ?? preds[0];
    if (firstGoods) {
      return {
        hsCode: extractCleanHsCode(firstGoods.hsn),
        gstRate: String(firstGoods.gstRate),
        confidence: firstGoods.confidence,
      };
    }
    return null;
  }, [resolvedMainAccObj]);

  const resolvedCustomDutyLedgerId =
    dutyLedgers.find((a) => a.id === customDutyLedgerId)?.id ??
    dutyLedgers.find((a) => /duty\s*payable|ice\s*gate\s*custom|custom.*duty/i.test(a.name))?.id ??
    dutyLedgers[0]?.id ??
    resolvedGstLedgerId;

  const parsedTermsDays =
    paymentTermsDays.trim() !== "" && !Number.isNaN(Number(paymentTermsDays)) && Number(paymentTermsDays) > 0
      ? Number(paymentTermsDays)
      : 0;
  const resolvedDueDate = manualDueDate.trim() || (parsedTermsDays > 0 ? addDaysToIso(postingDate, parsedTermsDays) : "");
  const dueDate = resolvedDueDate || "Not Set";

  // Seed entity pincode ONCE when field is empty (never overwrite user-entered pincode)
  const pinSeededEntityRef = useRef<string>("");
  useEffect(() => {
    const entId = currentEntity?.id || "";
    if (!entId || alteringVoucher || pinSeededEntityRef.current === entId) return;
    pinSeededEntityRef.current = entId;
    const entPin = normalizePincode(
      currentEntity?.pincode ||
        extractPincodeFromText(currentEntity?.address) ||
        extractPincodeFromText(currentEntity?.branch_name)
    );
    if (isValidIndianPincode(entPin)) {
      queueMicrotask(() => {
        if (isSales) setFromPincode((prev) => prev || entPin);
        else setToPincode((prev) => prev || entPin);
      });
    }
  }, [currentEntity, isSales, alteringVoucher]);

  async function recalculatePinDistance(options?: {
    fromPin?: string;
    toPin?: string;
    bypassCache?: boolean;
    silent?: boolean;
  }) {
    const fp = normalizePincode(options?.fromPin ?? fromPincode);
    const tp = normalizePincode(options?.toPin ?? toPincode);
    if (!isValidIndianPincode(fp) || !isValidIndianPincode(tp)) {
      if (!options?.silent) {
        onError("Enter valid 6-digit From PIN and To PIN (e.g. 110001 and 400001) to calculate distance.");
      }
      return null;
    }

    // Immediate instant preview while server computes exact OSRM road route
    const instantEst = estimateLocalPinDistanceKm(fp, tp);
    if (instantEst && !options?.bypassCache) {
      setEwbDistanceKm((prev) => prev || String(instantEst));
    }

    setDistanceBusy(true);
    if (!options?.silent) onError(null);
    try {
      const res = await fetch(
        `/api/gst/distance?fromPincode=${encodeURIComponent(fp)}&toPincode=${encodeURIComponent(
          tp
        )}&recalculate=${options?.bypassCache ? "true" : "false"}`
      );
      const json = await res.json();
      if (!res.ok || !json.ok) {
        if (!options?.silent) onError(formatApiError(json.error, "Pin-to-Pin distance calculation failed"));
        return null;
      }
      setEwbDistanceKm(String(json.distanceKm));
      setPinDistanceMeta({
        fromPlace: json.fromPlace || fp,
        toPlace: json.toPlace || tp,
        validityDays: Number(json.validityDays) || computeEwayValidityDays(json.distanceKm),
        source: String(json.source || "OSRM_ROAD"),
      });
      if (!options?.silent) {
        onStatus(
          `Calculated Pin-to-Pin Distance: ${json.fromPlace || fp} → ${json.toPlace || tp} = ${json.distanceKm} km (EWB Valid: ${json.validityDays}d)`
        );
      }
      return json as { distanceKm: number; validityDays: number; fromPlace: string; toPlace: string };
    } catch {
      if (instantEst) {
        setEwbDistanceKm(String(instantEst));
        setPinDistanceMeta({
          fromPlace: `PIN ${fp}`,
          toPlace: `PIN ${tp}`,
          validityDays: computeEwayValidityDays(instantEst),
          source: "LOCAL_PIN_ESTIMATE",
        });
      }
      return null;
    } finally {
      setDistanceBusy(false);
    }
  }

  // Auto-calculate Pin-to-Pin distance whenever both 6-digit PINs become valid
  useEffect(() => {
    const fp = normalizePincode(fromPincode);
    const tp = normalizePincode(toPincode);
    if (!isValidIndianPincode(fp) || !isValidIndianPincode(tp)) return;
    const timer = setTimeout(() => {
      void recalculatePinDistance({ fromPin: fp, toPin: tp, bypassCache: false, silent: true });
    }, 350);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fromPincode, toPincode]);

  const allCombinedTemplates = useMemo<InvoiceTemplateSpec[]>(() => {
    const mappedCustom: InvoiceTemplateSpec[] = customTemplates.map((ct) => ({
      id: ct.id,
      name: ct.name,
      industry: "My Custom Designs",
      badge: "Custom",
      layoutStyle: ct.layoutStyle,
      accentRgb: hexToRgbTuple(ct.accentHex, [76, 60, 206]),
      darkRgb: hexToRgbTuple(ct.darkHex, [30, 27, 75]),
      softBgRgb: [241, 245, 249],
    }));
    return [...mappedCustom, ...INVOICE_TEMPLATE_CATALOG];
  }, [customTemplates]);

  const invoiceTemplateIndustries = useMemo(() => {
    const map = new Map<string, InvoiceTemplateSpec[]>();
    for (const tpl of allCombinedTemplates) {
      const list = map.get(tpl.industry) ?? [];
      list.push(tpl);
      map.set(tpl.industry, list);
    }
    return Array.from(map.entries());
  }, [allCombinedTemplates]);
  const activeTemplateSpec = useMemo(
    () => allCombinedTemplates.find((t) => t.id === invoiceFormat) ?? getInvoiceTemplate(invoiceFormat),
    [allCombinedTemplates, invoiceFormat]
  );

  function buildPdfPayload() {
    const cfg = features.invoiceFormatConfig ?? {};
    const invNo =
      savedInvoice?.voucher_number ||
      alteringVoucher?.voucher_number ||
      customVoucherNo.trim() ||
      `${activeSeries.prefix}-DRAFT`;
    const publicBase =
      cfg.publicShareBaseUrl ||
      (typeof window !== "undefined" ? window.location.origin : "");
    return {
      format: invoiceFormat,
      docTitle: fmtHeaderSubTitle.trim() || (isGstActive ? (isSales ? "TAX INVOICE" : "PURCHASE BILL") : activeSeries.name),
      copyBadge: cfg.copyBadge || "ORIGINAL FOR RECIPIENT",
      invoiceNumber: invNo,
      invoiceDate: postingDate,
      effectiveDate,
      partyBillNo: !isSales && supplierInvoiceNo.trim() ? supplierInvoiceNo.trim() : undefined,
      partyBillDate: !isSales ? supplierInvoiceDate : undefined,
      dueDate,
      currencyCode: activeCurrency.code,
      currencyPrefix: activeCurrency.symbol,
      exchangeRate: computed.fxRate,
      sellerName: currentEntity?.name ?? "My Business",
      sellerCode: currentEntity?.company_code ?? "HQ",
      sellerTagline: cfg.companyTagline || undefined,
      sellerAddress: currentEntity?.address || undefined,
      sellerGstin: currentEntity?.gstin,
      sellerPan: cfg.companyPan || currentEntity?.pan_number || undefined,
      sellerState: GST_STATE_NAMES[ownState] || currentEntity?.state_code || undefined,
      sellerPincode: currentEntity?.pincode || undefined,
      sellerPhone: cfg.companyPhone || undefined,
      sellerEmail: cfg.companyEmail || undefined,
      sellerWebsite: cfg.companyWebsite || undefined,
      sellerUdyamNo: cfg.companyUdyamNo || undefined,
      isGstActive,
      partyName: partyName || "Cash / Walk-in Customer",
      partyRegType,
      partyGstin,
      partyPhone,
      partyEmail,
      partyAddress: buyerAddress,
      partyState: buyerState,
      partyPincode: partyPincode || (isSales ? toPincode : fromPincode),
      shipToName: showShipTo && consigneeName ? consigneeName : (isSales ? partyName || "Same as Buyer" : currentEntity?.name || "Main Warehouse"),
      shipToAddress: showShipTo && consigneeAddress ? consigneeAddress : (isSales ? buyerAddress : currentEntity?.address || ""),
      shipToGstin: showShipTo && consigneeGstin ? consigneeGstin : (isSales ? partyGstin : currentEntity?.gstin || ""),
      shipToState: consigneeState || (isSales ? buyerState : GST_STATE_NAMES[ownState] || currentEntity?.state_code || ""),
      shipToPincode: consigneePincode || toPincode,
      shipToPhone: consigneePhone || (!isSales ? "" : partyPhone),
      dispatchFromName: (showDispatchFrom || dispatchFromName || dispatchFromAddress) ? (dispatchFromName || (isSales ? currentEntity?.name : partyName)) : undefined,
      dispatchFromAddress: (showDispatchFrom || dispatchFromAddress) ? dispatchFromAddress : undefined,
      dispatchFromGstin: (showDispatchFrom || dispatchFromGstin) ? dispatchFromGstin : undefined,
      dispatchFromState: dispatchFromState || undefined,
      dispatchFromPincode: dispatchFromPincode || fromPincode || undefined,
      dispatchFromPhone: dispatchFromPhone || undefined,
      billCustomFields,
      dispatchCustomFields,
      shipToCustomFields,
      placeOfSupply: placeOfSupplyLabel,
      isInterState,
      items: computed.rowDetails.map((r) => ({
        name:
          r.showExtraDesc && r.extraDescription?.trim()
            ? `${r.description || "Item / Service"}\n${r.extraDescription.trim()}`
            : r.description || "Item / Service",
        hsnCode: extractCleanHsCode(r.hsnCode),
        qty: r.qtyNum,
        unit: r.unit,
        rate: r.rateNum,
        gstPct: r.gstPct,
        taxable: r.taxableValue,
        taxAmt: r.gstAmt,
        total: r.lineTotal,
      })),
      additionalLedgers: computed.addDetails
        .filter((a) => a.amt > 0)
        .map((a) => ({
          name: a.label,
          kind: a.kind,
          amount: a.amt,
          gstPct: a.gstPct,
          taxAmt: Math.abs(a.taxAmt),
        })),
      subtotal: computed.itemsSubtotal + computed.additionalChargesNet,
      cgstTotal: computed.cgstTotal,
      sgstTotal: computed.sgstTotal,
      igstTotal: computed.igstTotal,
      cessTotal: computed.cessTotal,
      roundOff: computed.roundVal,
      grandTotal: computed.grandTotal,
      amountInWords: amountInIndianWords(computed.grandTotal),
      referenceNo: referenceNo.trim() || undefined,
      notes: narration,
      serviceFromDate: serviceFromDate || undefined,
      serviceToDate: serviceToDate || undefined,
      transporterName: ewbTransporterName.trim() || undefined,
      transporterId: ewbTransporterId.trim().toUpperCase() || undefined,
      vehicleNo: ewbVehicleNo.replace(/\s+/g, "").toUpperCase(),
      driverMobile: ewbDriverMobile.replace(/\D/g, "").slice(0, 10) || undefined,
      lrNo,
      fromPincode: normalizePincode(fromPincode) || undefined,
      toPincode: normalizePincode(toPincode) || undefined,
      distanceKm: Number(ewbDistanceKm) > 0 ? Math.round(Number(ewbDistanceKm)) : null,
      ewayBillNo: savedInvoice?.eway_bill_no || alteringVoucher?.eway_bill_no || scannedEwayBillNo.trim() || undefined,
      ewayDate: savedInvoice?.eway_date || (alteringVoucher as { eway_date?: string } | null)?.eway_date || undefined,
      ewayValidUntil: savedInvoice?.eway_valid_until || (alteringVoucher as { eway_valid_until?: string } | null)?.eway_valid_until || undefined,
      ewayQrPayload: savedInvoice?.eway_qr_payload || (alteringVoucher as { eway_qr_payload?: string } | null)?.eway_qr_payload || undefined,
      irnNo: savedInvoice?.irn_no || (alteringVoucher as { irn_no?: string } | null)?.irn_no || undefined,
      irnAckNo: savedInvoice?.irn_ack_no || (alteringVoucher as { irn_ack_no?: string } | null)?.irn_ack_no || undefined,
      irnAckDate: savedInvoice?.irn_ack_date || (alteringVoucher as { irn_ack_date?: string } | null)?.irn_ack_date || undefined,
      irnSignedQr: savedInvoice?.irn_signed_qr || (alteringVoucher as { irn_signed_qr?: string } | null)?.irn_signed_qr || undefined,
      publicShareId: savedInvoice?.public_share_id || (alteringVoucher as { public_share_id?: string } | null)?.public_share_id || undefined,
      publicShareBaseUrl: publicBase || undefined,
      bankHolderName: cfg.bankHolderName || currentEntity?.name || undefined,
      bankName: cfg.bankName || undefined,
      bankAccountNo: cfg.bankAccountNo || undefined,
      bankIfsc: cfg.bankIfsc || undefined,
      bankBranch: cfg.bankBranch || undefined,
      terms: termsText,
      logoDataUrl: features.logoDataUrl || cfg.logoDataUrl || undefined,
      showLogo: cfg.showLogo !== false,
      logoPosition: cfg.logoPosition || "LEFT",
      logoSizePx: cfg.logoSizePx ?? 64,
      signatureDataUrl: fmtShowSignature && sigDataUrl ? sigDataUrl : undefined,
      showHsnSummary: fmtShowHsnSummary,
      showBankDetails: fmtShowBankDetails,
      showSignature: fmtShowSignature,
      showBalanceLines: cfg.showBalanceLines ?? false,
      showReverseChargeLine: cfg.showReverseChargeLine ?? false,
      headerSubTitle: fmtHeaderSubTitle.trim() || undefined,
      footerDeclaration: fmtFooterDeclaration.trim() || undefined,
      accentHex: cfg.accentHex || undefined,
      darkHex: cfg.darkHex || undefined,
      softBgHex: cfg.softBgHex || undefined,
      pageBgHex: cfg.pageBgHex || undefined,
      borderColorHex: cfg.borderColorHex || undefined,
      backgroundTheme: cfg.backgroundTheme || undefined,
      backgroundImageDataUrl: cfg.backgroundImageDataUrl || undefined,
      backgroundImageOpacity: cfg.backgroundImageOpacity,
      watermarkText: cfg.watermarkText || undefined,
      watermarkOpacity: cfg.watermarkOpacity,
      watermarkUseLogo: cfg.watermarkUseLogo,
      borderStyle: cfg.borderStyle || undefined,
      showQrEinvoice: cfg.showQrEinvoice,
      showQrEway: cfg.showQrEway,
      showQrPayment: cfg.showQrPayment,
      showQrCompanyInfo: cfg.showQrCompanyInfo,
      qrPosEinvoice: cfg.qrPosEinvoice,
      qrPosEway: cfg.qrPosEway,
      qrPosPayment: cfg.qrPosPayment,
      qrPosCompanyInfo: cfg.qrPosCompanyInfo,
      qrSizeMm: cfg.qrSizeMm,
      upiId: cfg.upiId || undefined,
      upiPayeeName: cfg.upiPayeeName || undefined,
      upiLockInvoiceAmount: cfg.upiLockInvoiceAmount,
      upiNotePrefix: cfg.upiNotePrefix || undefined,
      companyQrIncludeContact: cfg.companyQrIncludeContact,
      companyQrIncludeBank: cfg.companyQrIncludeBank,
      companyQrIncludeUpi: cfg.companyQrIncludeUpi,
      companyQrIncludeItems: cfg.companyQrIncludeItems,
      companyQrMode: cfg.companyQrMode,
      customTemplateSpec: activeTemplateSpec,
    };
  }

  async function compressSignatureFileToDataUrl(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("Could not read signature image"));
      reader.onload = () => {
        const img = new Image();
        img.onerror = () => reject(new Error("Invalid image format for signature"));
        img.onload = () => {
          const maxW = 420;
          const maxH = 140;
          const ratio = Math.min(1, maxW / (img.width || 1), maxH / (img.height || 1));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round((img.width || 240) * ratio));
          canvas.height = Math.max(1, Math.round((img.height || 80) * ratio));
          const ctx = canvas.getContext("2d");
          if (!ctx) return reject(new Error("Canvas unavailable"));
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          const png = canvas.toDataURL("image/png");
          if (png.length <= 280_000) {
            resolve(png);
          } else {
            resolve(canvas.toDataURL("image/jpeg", 0.84));
          }
        };
        img.src = String(reader.result || "");
      };
      reader.readAsDataURL(file);
    });
  }

  function applyParsedInvoiceToStudio(inv: ParsedBatchInvoice, sourceFile?: File | null) {
    if (inv.archiveId) setImportArchiveId(inv.archiveId);
    // Open uploaded bill directly as an editable visual invoice
    setSavedInvoice(null);
    setInvoiceUiMode("VISUAL");
    if (inv.voucherType === "SALES" || inv.voucherType === "CREDIT_NOTE") {
      if (voucherType !== "SALES") onSwitchVoucherType("SALES");
    } else if (inv.voucherType === "PURCHASE" || inv.voucherType === "DEBIT_NOTE") {
      if (voucherType !== "PURCHASE") onSwitchVoucherType("PURCHASE");
    } else if (inv.voucherType === "PURCHASE_ORDER") {
      if (voucherType !== "PURCHASE") onSwitchVoucherType("PURCHASE");
      setSelectedSeriesId("pur_ord");
    } else if (inv.voucherType === "PURCHASE_REQUISITION") {
      if (voucherType !== "PURCHASE") onSwitchVoucherType("PURCHASE");
      setSelectedSeriesId("pur_req");
    } else if (inv.voucherType === "JOURNAL" && voucherType !== "JOURNAL") {
      onSwitchVoucherType("JOURNAL");
    }

    // 1. Auto-match Party by GSTIN first, then fuzzy name
    let matchedParty: PartyProfile | undefined;
    if (inv.partyGstin) {
      const normGstin = inv.partyGstin.trim().toUpperCase();
      matchedParty = parties.find((p) => (p.gstin || "").trim().toUpperCase() === normGstin);
    }
    if (!matchedParty && inv.partyName) {
      const ranked = filterAndRankFuzzy(parties, inv.partyName, (p) => [p.name, p.gstin || "", p.party_code || ""]);
      if (ranked[0]) matchedParty = ranked[0];
    }
    if (matchedParty) {
      selectExistingParty(matchedParty, false);
    } else {
      if (inv.partyName) {
        setPartyName(inv.partyName);
        setPartyQuery(inv.partyName);
      }
      if (inv.partyGstin) {
        setPartyGstin(inv.partyGstin);
        setPartyPan(inv.partyPan || inv.partyGstin.slice(2, 12));
      } else if (inv.partyPan) {
        setPartyPan(inv.partyPan);
      }
    }

    // 2. Date, Bill/Reference No, Due Date, Place of Supply, Vehicle No & E-Way Bill No
    if (inv.invoiceDate && /^\d{4}-\d{2}-\d{2}$/.test(inv.invoiceDate)) {
      syncDateFromIso(inv.invoiceDate);
      syncSupplierDateFromIso(inv.invoiceDate);
    }
    if (inv.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(inv.dueDate)) {
      setManualDueDate(inv.dueDate);
    }
    if (inv.serviceFromDate && /^\d{4}-\d{2}-\d{2}$/.test(inv.serviceFromDate)) {
      setServiceFromDate(inv.serviceFromDate);
    }
    if (inv.serviceToDate && /^\d{4}-\d{2}-\d{2}$/.test(inv.serviceToDate)) {
      setServiceToDate(inv.serviceToDate);
    }
    if (inv.placeOfSupply) {
      setBuyerState(inv.placeOfSupply);
    }
    if (inv.vehicleNo) {
      setEwbVehicleNo(inv.vehicleNo.replace(/\s+/g, "").toUpperCase());
    }
    if (inv.ewayBillNo) {
      setScannedEwayBillNo(inv.ewayBillNo.trim());
    }
    if (inv.invoiceNo) {
      if (inv.voucherType === "PURCHASE" || inv.voucherType === "DEBIT_NOTE") {
        setSupplierInvoiceNo(inv.invoiceNo);
        setSupplierBillNoCustomized(true);
      } else {
        setReferenceNo(inv.invoiceNo);
      }
    }

    // 3. Map Items to Voucher Lines
    let mappedRows: InvoiceItemRow[] = [];
    if (inv.items.length > 0) {
      mappedRows = inv.items.map((it, idx) => {
        const base = makeEmptyItemRow(`scan_${Date.now()}_${idx}`);
        const desc = (it.description || "").trim();
        const hsnClean = extractCleanHsCode(it.hsnCode || "");
        const invMatch =
          (hsnClean && inventoryItems.find((iv) => extractCleanHsCode(iv.hsn_code) === hsnClean)) ||
          (desc ? filterAndRankFuzzy(inventoryItems, desc, (iv) => [iv.name, iv.sku, iv.hsn_code])[0] : undefined);
        const qtyVal = Number(it.qty) > 0 ? Number(it.qty) : 1;
        const derivedTaxableRate = Number(it.taxableAmount || 0) > 0 ? Number((Number(it.taxableAmount) / qtyVal).toFixed(4)) : 0;
        const rateVal = Number(it.rate) > 0 ? Number(it.rate) : derivedTaxableRate > 0 ? derivedTaxableRate : Number(invMatch?.avg_cost || 0);
        const gstVal = typeof it.gstRate === "number" && it.gstRate >= 0 ? it.gstRate : Number(invMatch?.gst_rate ?? 18);
        const finalHsn = hsnClean || extractCleanHsCode(invMatch?.hsn_code || "");
        const finalUnit = invMatch?.unit || (it.unit || "pcs");
        return {
          ...base,
          description: invMatch?.name || desc || "Imported Line Item",
          hsnCode: finalHsn,
          hsnDescription: finalHsn ? lookupHsnByCode(finalHsn)?.description || "" : "",
          qty: String(qtyVal),
          unit: finalUnit,
          unitLocked: Boolean(invMatch?.unit),
          rate: rateVal > 0 ? String(rateVal) : "",
          gstRate: String(gstVal),
          godowns: [{ id: `gd_scan_${idx}`, godown: "Main Location", qty: String(qtyVal), rate: rateVal > 0 ? String(rateVal) : "", unit: finalUnit }],
        };
      });
    } else if (inv.taxableAmount > 0 || inv.grandTotal > 0) {
      const taxable = inv.taxableAmount > 0 ? inv.taxableAmount : inv.grandTotal;
      const inferredGst =
        inv.gstAmount > 0 && taxable > 0
          ? [0, 3, 5, 12, 18, 28, 40].reduce((best, r) => (Math.abs(r - (inv.gstAmount / taxable) * 100) < Math.abs(best - (inv.gstAmount / taxable) * 100) ? r : best), 18)
          : 18;
      const single = makeEmptyItemRow(`scan_${Date.now()}_0`);
      single.description = inv.partyName ? `${inv.partyName} — ${inv.voucherType} Supply` : "Imported Invoice Supply";
      single.qty = "1";
      single.rate = String(taxable.toFixed(2));
      single.gstRate = String(inferredGst);
      mappedRows = [single];
    }
    if (mappedRows.length > 0) setRows([...mappedRows, makeEmptyItemRow()]);
    const cnDnNote = inv.voucherType === "CREDIT_NOTE" || inv.voucherType === "DEBIT_NOTE" ? `[${inv.voucherType.replace("_", " ")}] ` : "";
    setNarration(`${cnDnNote}Imported ${inv.invoiceNo ? `#${inv.invoiceNo} ` : ""}from ${inv.sourceFileName} (${inv.pageRange})${inv.vehicleNo ? ` • Veh ${inv.vehicleNo}` : ""}`);

    if (sourceFile) {
      setContainerAutoAttach(true);
      setContainerStagedFiles((prev) => (prev.some((pf) => pf.name === sourceFile.name && pf.size === sourceFile.size) ? prev : [...prev, sourceFile]));
    }
    const entityNote = inv.entityMatch
      ? inv.entityMatch.ownershipMismatch
        ? ` ⚠ Header belongs to "${inv.entityMatch.matchedEntityName}" (${inv.entityMatch.recommendedVoucherType}) — switch company before Save!`
        : ` [Header matched ${inv.entityMatch.matchedEntityName} → ${inv.entityMatch.role === "ISSUER_SELLER" ? "SALES" : "PURCHASE"}]`
      : "";
    onStatus(`Loaded ${inv.voucherType} ${inv.invoiceNo || inv.sourceFileName} into Studio${entityNote} — verify party/HSN/GST/Override and click Save.`);
  }

  async function handleMultiBatchUpload(files: File[]) {
    if (files.length === 0) return;
    setScanDocBusy(true);
    setShowMultiQueue(true);
    onError(null);
    try {
      const fd = new FormData();
      files.forEach((f) => fd.append("files", f));
      if (tenantId) fd.append("tenantId", tenantId);
      if (currentEntity?.id) fd.append("entityId", currentEntity.id);
      if (currentEntity?.gstin) fd.append("entityGstin", currentEntity.gstin);
      fd.append("voucherTypeHint", voucherType);
      const existingBills = allVouchers
        .map((v) => String(v.supplier_invoice_no || v.voucher_number || "").trim())
        .filter(Boolean)
        .slice(0, 500);
      fd.append("existingBillNos", JSON.stringify(existingBills));

      const res = await fetch("/api/ml/parse-document", { method: "POST", body: fd });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Failed to parse uploaded invoice batch");
      }

      const parsedList = Array.isArray(json.invoices) ? (json.invoices as ParsedBatchInvoice[]) : [];
      const incoming: QueuedParsedVoucher[] = parsedList.map((inv) => {
        const matchedFile = files.find((f) => f.name === inv.sourceFileName) ?? files[0] ?? null;
        return { invoice: inv, sourceFile: matchedFile, status: "PENDING" };
      });
      setMultiQueue((prev) => [...incoming, ...prev]);
      setMultiQueueNotes(Array.isArray(json.notes) ? (json.notes as string[]) : []);
      onStatus(`Detected ${incoming.length} separate voucher(s) across ${files.length} file(s) in Yellow Staging Queue — open & verify each before saving.`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Batch invoice upload failed");
    } finally {
      setScanDocBusy(false);
    }
  }

  async function handleScanBillUpload(file: File) {
    setScanDocBusy(true);
    onError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      if (tenantId) fd.append("tenantId", tenantId);
      if (currentEntity?.id) fd.append("entityId", currentEntity.id);
      if (currentEntity?.gstin) fd.append("entityGstin", currentEntity.gstin);
      fd.append("voucherTypeHint", voucherType);
      const res = await fetch("/api/ml/parse-document", {
        method: "POST",
        body: fd,
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Failed to scan invoice document");
      }
      if (typeof json.archiveId === "string" && json.archiveId) {
        setImportArchiveId(json.archiveId);
      }

      const batchList = Array.isArray(json.invoices) ? (json.invoices as ParsedBatchInvoice[]) : [];
      if (batchList.length > 1) {
        setMultiQueue((prev) => [
          ...batchList.map((inv) => ({ invoice: inv, sourceFile: file, status: "PENDING" as const })),
          ...prev,
        ]);
        setMultiQueueNotes(Array.isArray(json.notes) ? (json.notes as string[]) : []);
        setShowMultiQueue(true);
        onStatus(`Multi-invoice file split into ${batchList.length} separate vouchers in Yellow Staging Queue ✓ Open & verify each entry.`);
        return;
      }

      const ext = (json.extracted || {}) as {
        voucherType?: string;
        partyName?: string;
        partyGstin?: string;
        partyPan?: string;
        entityMatch?: {
          matchedEntityId: string;
          matchedEntityName: string;
          role: "ISSUER_SELLER" | "RECIPIENT_BUYER";
          ownershipMismatch: boolean;
          recommendedVoucherType: string;
        } | null;
        supplierInvoiceNo?: string;
        vehicleNo?: string;
        ewayBillNo?: string;
        placeOfSupply?: string;
        suggestedAmount?: number;
        taxableAmount?: number;
        gstAmount?: number;
        detectedDate?: string;
        items?: Array<{
          description?: string;
          hsnCode?: string;
          qty?: number;
          unit?: string;
          rate?: number;
          gstRate?: number;
        }>;
        narrationPreview?: string;
      };

      // 1. Auto-match Party by GSTIN first, then fuzzy name
      let matchedParty: PartyProfile | undefined;
      if (ext.partyGstin) {
        const normGstin = ext.partyGstin.trim().toUpperCase();
        matchedParty = parties.find((p) => (p.gstin || "").trim().toUpperCase() === normGstin);
      }
      if (!matchedParty && ext.partyName) {
        const ranked = filterAndRankFuzzy(parties, ext.partyName, (p) => [p.name, p.gstin || "", p.party_code || ""]);
        if (ranked[0]) matchedParty = ranked[0];
      }
      if (matchedParty) {
        selectExistingParty(matchedParty, false);
      } else {
        if (ext.partyName) {
          setPartyName(ext.partyName);
          setPartyQuery(ext.partyName);
        }
        if (ext.partyGstin) {
          setPartyGstin(ext.partyGstin);
          setPartyPan(ext.partyPan || ext.partyGstin.slice(2, 12));
        } else if (ext.partyPan) {
          setPartyPan(ext.partyPan);
        }
      }

      // 2. Date, Supplier Invoice No, Vehicle No, E-Way Bill & Place of Supply
      if (ext.detectedDate && /^\d{4}-\d{2}-\d{2}$/.test(ext.detectedDate)) {
        syncDateFromIso(ext.detectedDate);
        syncSupplierDateFromIso(ext.detectedDate);
      }
      if (ext.placeOfSupply) {
        setBuyerState(ext.placeOfSupply);
      }
      const gstVer = json.partyGstinVerification as {
        ok?: boolean;
        tradeName?: string;
        legalName?: string;
        address?: string;
        stateName?: string;
        pincode?: string;
        status?: string;
        source?: string;
      } | null | undefined;
      if (gstVer?.ok) {
        if (!matchedParty && (gstVer.tradeName || gstVer.legalName)) {
          const verifiedName = gstVer.tradeName || gstVer.legalName || "";
          setPartyName((prev) => prev || verifiedName);
          setPartyQuery((prev) => prev || verifiedName);
        }
        if (gstVer.address) setBuyerAddress((prev) => prev || gstVer.address || "");
        if (gstVer.stateName) setBuyerState((prev) => prev || gstVer.stateName || "");
        if (gstVer.pincode && isValidIndianPincode(gstVer.pincode)) setToPincode((prev) => prev || gstVer.pincode || "");
        setPartyGstinHint({
          ok: true,
          text: `${gstVer.status || "Verified"} (${gstVer.source || "DB"})`,
        });
      }
      if (ext.vehicleNo) {
        setEwbVehicleNo(ext.vehicleNo.replace(/\s+/g, "").toUpperCase());
      }
      if (ext.ewayBillNo) {
        setScannedEwayBillNo(ext.ewayBillNo.trim());
      }
      if (ext.supplierInvoiceNo) {
        if (!isSales) {
          setSupplierInvoiceNo(ext.supplierInvoiceNo);
          setSupplierBillNoCustomized(true);
        } else {
          setReferenceNo(ext.supplierInvoiceNo);
        }
      }

      // 3. Map Extracted Items to Voucher Line Rows (matched against Inventory Master by HSN/fuzzy description)
      const parsedItems = Array.isArray(ext.items) ? ext.items : [];
      let mappedRows: InvoiceItemRow[] = [];
      if (parsedItems.length > 0) {
        mappedRows = parsedItems.map((it, idx) => {
          const base = makeEmptyItemRow(`scan_${Date.now()}_${idx}`);
          const desc = (it.description || "").trim();
          const hsnClean = extractCleanHsCode(it.hsnCode || "");
          const invMatch =
            (hsnClean && inventoryItems.find((inv) => extractCleanHsCode(inv.hsn_code) === hsnClean)) ||
            (desc ? filterAndRankFuzzy(inventoryItems, desc, (inv) => [inv.name, inv.sku, inv.hsn_code])[0] : undefined);
          const qtyVal = Number(it.qty) > 0 ? Number(it.qty) : 1;
          const rateVal = Number(it.rate) > 0 ? Number(it.rate) : Number(invMatch?.avg_cost || 0);
          const gstVal =
            typeof it.gstRate === "number" && it.gstRate >= 0
              ? it.gstRate
              : Number(invMatch?.gst_rate ?? 18);
          const finalHsn = hsnClean || extractCleanHsCode(invMatch?.hsn_code || "");
          const finalUnit = invMatch?.unit || (it.unit || "pcs");
          return {
            ...base,
            description: invMatch?.name || desc || "Scanned Line Item",
            hsnCode: finalHsn,
            hsnDescription: finalHsn ? lookupHsnByCode(finalHsn)?.description || "" : "",
            qty: String(qtyVal),
            unit: finalUnit,
            unitLocked: Boolean(invMatch?.unit),
            rate: rateVal > 0 ? String(rateVal) : "",
            gstRate: String(gstVal),
            godowns: [{ id: `gd_scan_${idx}`, godown: "Main Location", qty: String(qtyVal), rate: rateVal > 0 ? String(rateVal) : "", unit: finalUnit }],
          };
        });
      } else if (Number(ext.taxableAmount || ext.suggestedAmount || 0) > 0) {
        const taxable = Number(ext.taxableAmount || ext.suggestedAmount || 0);
        const gstAmt = Number(ext.gstAmount || 0);
        const inferredGstPct =
          gstAmt > 0 && taxable > 0
            ? [0, 3, 5, 12, 18, 28, 40].reduce((best, r) =>
                Math.abs(r - (gstAmt / taxable) * 100) < Math.abs(best - (gstAmt / taxable) * 100) ? r : best
              , 18)
            : 18;
        const single = makeEmptyItemRow(`scan_${mappedRows.length}_${file.name.length}_0`);
        single.description = ext.partyName ? `${ext.partyName} — Scanned Supply` : "Scanned Invoice Supply";
        single.qty = "1";
        single.rate = String(taxable.toFixed(2));
        single.gstRate = String(inferredGstPct);
        mappedRows = [single];
      }

      if (mappedRows.length > 0) {
        setRows([...mappedRows, makeEmptyItemRow()]);
      }
      if (ext.narrationPreview) {
        setNarration((prev) => prev || ext.narrationPreview || "");
      }

      // Automatically stage the uploaded Purchase/Sales Bill PDF/image so saving this voucher stores & maps it!
      setContainerAutoAttach(true);
      setContainerStagedFiles((prev) => {
        const exists = prev.some((pf) => pf.name === file.name && pf.size === file.size);
        return exists ? prev : [...prev, file];
      });

      // Auto-detect Service Bill (SAC 99xx or service keywords) -> switch Purchase entry to Service JV (no stock impact)
      const svcDetect =
        (json.serviceDetection as {
          billKind?: "SERVICE_BILL" | "GOODS_BILL";
          reason?: string;
          suggestedTds?: { section: string; ratePct: number; label: string } | null;
        }) ??
        detectServiceBillFromContent({
          fileName: file.name,
          text: `${ext.partyName || ""} ${ext.narrationPreview || ""}`,
          items: mappedRows.map((r) => ({ description: r.description, hsnCode: r.hsnCode, unit: r.unit })),
        });
      const detectedIsService = !isSales && svcDetect.billKind === "SERVICE_BILL";
      if (!isSales) {
        setServiceJvMode(detectedIsService);
        setServiceDetectionReason(detectedIsService ? svcDetect.reason || "Service Bill detected" : "");
        if (detectedIsService && svcDetect.suggestedTds) {
          setTdsSection(svcDetect.suggestedTds.section);
        }
      }

      setScanDocResult({
        fileName: json.fileName || file.name,
        parserMode: json.parserMode || "Scanned",
        detectedFormat: json.detectedFormat || "Auto-Detected",
        visionNote: json.visionNote,
        itemsCount: mappedRows.length,
        billKind: svcDetect.billKind,
        serviceReason: svcDetect.reason,
        auditIssues: Array.isArray(json.entryAudit?.issues) ? json.entryAudit.issues : [],
      });

      if (ext.entityMatch?.ownershipMismatch) {
        onError(
          `Header matches sibling company "${ext.entityMatch.matchedEntityName}" (${ext.entityMatch.recommendedVoucherType}). Switch to that company before saving.`
        );
      } else if (ext.entityMatch && ext.entityMatch.role === "ISSUER_SELLER" && voucherType !== "SALES") {
        onSwitchVoucherType("SALES");
      } else if (ext.entityMatch && ext.entityMatch.role === "RECIPIENT_BUYER" && voucherType === "SALES") {
        onSwitchVoucherType("PURCHASE");
      }

      const titleMsg = detectedIsService
        ? `Service Bill detected in ${file.name} → Switched to Service JV (No stock) + PDF archived (JSONB+Vector) ✓`
        : ext.entityMatch
          ? `Header matched ${ext.entityMatch.matchedEntityName} (${ext.entityMatch.role === "ISSUER_SELLER" ? "SALES" : "PURCHASE"}) • Unstructured PDF archived (JSONB+Vector) ✓`
          : `Scanned ${file.name} (${mappedRows.length} items) — PDF staged & unstructured data archived (JSONB+Vector) ✓`;
      onStatus(`${titleMsg} Review party/HSN/SAC/rates and click Save.`);
      dispatch(
        notifySaveSuccess({
          kind: "VOUCHER",
          title: titleMsg,
          subtitle: `${ext.partyName || matchedParty?.name || "Detected Party"} • Format: ${json.detectedFormat || "Invoice"}`,
          nextStepLabel: "Verify & Post Voucher",
        })
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "Invoice scan failed");
    } finally {
      setScanDocBusy(false);
    }
  }

  function handleDirectPdfDownload() {
    void downloadBeautifulInvoicePdf(buildPdfPayload());
    onStatus("Downloaded styled PDF invoice with 4-QR & custom theme!");
  }

  function handleDirectEwayPdfDownload(format?: "nic_portal" | "nic_detailed") {
    const p = buildPdfPayload();
    const isPurchaseDoc = !isSales;
    const supplierGstin = isPurchaseDoc ? p.partyGstin || "URP" : p.sellerGstin || "URP";
    const supplierName = isPurchaseDoc ? p.partyName : p.sellerName;
    const dispatchAddr = isPurchaseDoc
      ? p.dispatchFromAddress || p.partyAddress || ""
      : p.dispatchFromAddress || p.sellerAddress || "";
    const dispatchPlace = isPurchaseDoc
      ? p.dispatchFromState || p.partyState || ""
      : p.dispatchFromState || p.sellerState || "";
    const dispatchPin = isPurchaseDoc
      ? p.fromPincode || p.partyPincode || ""
      : p.fromPincode || p.sellerPincode || "";
    const recipientGstin = isPurchaseDoc ? p.sellerGstin || "URP" : p.partyGstin || "URP";
    const recipientName = isPurchaseDoc ? p.sellerName : p.partyName;
    const shipAddr = isPurchaseDoc
      ? p.shipToAddress || p.sellerAddress || ""
      : p.shipToAddress || p.partyAddress || "";
    const deliveryPlace = isPurchaseDoc
      ? p.shipToState || p.sellerState || p.placeOfSupply
      : p.shipToState || p.partyState || p.placeOfSupply;
    const deliveryPin = isPurchaseDoc
      ? p.toPincode || p.sellerPincode || ""
      : p.toPincode || p.partyPincode || "";
    void downloadEwayBillPdf({
      format: format ?? features.invoiceFormatConfig?.defaultEwayFormat ?? "nic_portal",
      ewayBillNo: p.ewayBillNo || "PENDING",
      ewayDate: savedInvoice?.eway_date || (alteringVoucher as { eway_date?: string } | null)?.eway_date || p.invoiceDate,
      generatedBy: `${p.sellerGstin || "URP"} - ${p.sellerName}`,
      validUntil: savedInvoice?.eway_valid_until || (alteringVoucher as { eway_valid_until?: string } | null)?.eway_valid_until || p.dueDate,
      distanceKm: p.distanceKm || 0,
      docNo: p.invoiceNumber,
      docDate: p.invoiceDate,
      supplierGstin,
      supplierName,
      dispatchFromAddress: dispatchAddr,
      dispatchPlace,
      dispatchPincode: dispatchPin,
      recipientGstin,
      recipientName,
      shipToAddress: shipAddr,
      deliveryPlace,
      deliveryPincode: deliveryPin,
      taxableValue: p.subtotal,
      cgstAmt: p.cgstTotal,
      sgstAmt: p.sgstTotal,
      igstAmt: p.igstTotal,
      cessAmt: p.cessTotal || 0,
      totalValue: p.grandTotal,
      mainHsnCode: p.items[0]?.hsnCode || "",
      mainHsnDesc: p.items[0]?.name || "",
      items: p.items.map((it) => ({
        hsnCode: it.hsnCode,
        name: it.name,
        qty: it.qty,
        unit: it.unit,
        taxableAmount: it.taxable,
        cgstRate: p.isInterState ? 0 : it.gstPct / 2,
        sgstRate: p.isInterState ? 0 : it.gstPct / 2,
        igstRate: p.isInterState ? it.gstPct : 0,
      })),
      transporterId: p.transporterId,
      transporterName: p.transporterName,
      transDocNo: p.lrNo,
      vehicleNo: p.vehicleNo,
      driverMobile: p.driverMobile,
      ewayQrPayload: savedInvoice?.eway_qr_payload || (alteringVoucher as { eway_qr_payload?: string } | null)?.eway_qr_payload,
    });
    onStatus(`Downloaded E-Way Bill PDF (${(format ?? "nic_portal") === "nic_portal" ? "NIC Part-A/B" : "Detailed 5-Section"})!`);
  }

  function applySmartQrToStudio(parsed: ParsedUniversalQrInvoice) {
    if (parsed.company.name) setPartyName(parsed.company.name);
    if (parsed.company.gstin) setPartyGstin(parsed.company.gstin);
    if (parsed.company.address) setBuyerAddress(parsed.company.address);
    if (parsed.company.pincode) {
      setPartyPincode(parsed.company.pincode);
      if (!isSales) setFromPincode(parsed.company.pincode);
      else setToPincode(parsed.company.pincode);
    }
    if (parsed.company.phone) setPartyPhone(parsed.company.phone);
    if (parsed.company.email) setPartyEmail(parsed.company.email);
    if (parsed.invoice.invoiceNumber && !isSales) {
      setSupplierInvoiceNo(parsed.invoice.invoiceNumber);
      setSupplierBillNoCustomized(true);
    }
    if (parsed.invoice.invoiceDate && /^\d{4}-\d{2}-\d{2}$/.test(parsed.invoice.invoiceDate)) {
      if (!isSales) {
        setSupplierInvoiceDate(parsed.invoice.invoiceDate);
        setSupplierDateCustomized(true);
      } else {
        setPostingDate(parsed.invoice.invoiceDate);
      }
    }
    if (parsed.invoice.currencyCode) setActiveCurrencyCode(parsed.invoice.currencyCode);
    if (parsed.invoice.exchangeRate > 0) setInvoiceExchangeRate(String(parsed.invoice.exchangeRate));
    if (parsed.items.length > 0) {
      setRows(
        parsed.items.map((it, idx) => ({
          id: `qr_row_${Date.now()}_${idx}`,
          description: it.name,
          godown: "Main Location",
          godowns: [],
          hsnCode: it.hsnCode || "",
          hsnDescription: "",
          supplyType: "Goods",
          taxabilityType: "Taxable",
          natureOfTransaction: "System Inferred",
          salesLedgerId: "",
          taxLedgerId: "",
          qty: String(it.qty || 1),
          unit: it.unit || "PCS",
          extraUnitValues: {},
          rate: String(it.rate || 0),
          discountPct: "0",
          useCustomTaxable: false,
          customTaxableValue: "",
          gstRate: String(it.gstPct || 0),
          cessRate: "0",
          isRcm: false,
        }))
      );
    }
    onStatus(`Smart QR Auto-Filled: ${parsed.company.name} • Inv ${parsed.invoice.invoiceNumber} (${parsed.items.length} items) ✓`);
  }

  async function handleSmartQrFileUpload(file: File) {
    setBusy(true);
    onError(null);
    try {
      const res = await decodeUniversalQrFromFile(file);
      if (res.parsed) {
        applySmartQrToStudio(res.parsed);
        return;
      }
      const ulid = res.allQrTexts.map((t) => extractNanoIdFromQrOrUrl(t)).find(Boolean);
      if (ulid) {
        const apiRes = await fetch(`/api/public/invoice/${encodeURIComponent(ulid)}`);
        const json = await apiRes.json();
        if (apiRes.ok && json?.company && json?.invoice) {
          applySmartQrToStudio({
            schema: "MYACC1",
            company: {
              name: json.company.name || "",
              gstin: json.company.gstin || "",
              pan: json.company.pan || "",
              address: json.company.address || "",
              state: json.company.stateCode || "",
              pincode: json.company.pincode || "",
              phone: json.company.phone || "",
              email: json.company.email || "",
              website: json.company.website || "",
              udyamNo: json.company.udyamNo || "",
              bankHolderName: json.company.bankHolderName || "",
              bankName: json.company.bankName || "",
              bankAccountNo: json.company.bankAccountNo || "",
              bankIfsc: json.company.bankIfsc || "",
              bankBranch: json.company.bankBranch || "",
              upiId: json.company.upiId || "",
              upiPayeeName: json.company.upiPayeeName || "",
            },
            invoice: {
              invoiceNumber: json.invoice.invoiceNumber || "",
              invoiceDate: json.invoice.invoiceDate || "",
              dueDate: json.invoice.dueDate || "",
              placeOfSupply: json.invoice.placeOfSupply || "",
              currencyCode: json.invoice.currencyCode || "INR",
              exchangeRate: Number(json.invoice.exchangeRate || 1),
              subtotal: Number(json.invoice.taxableAmount || 0),
              cgstTotal: Number(json.invoice.cgstAmount || 0),
              sgstTotal: Number(json.invoice.sgstAmount || 0),
              igstTotal: Number(json.invoice.igstAmount || 0),
              cessTotal: Number(json.invoice.cessAmount || 0),
              roundOff: Number(json.invoice.roundOffAmount || 0),
              grandTotal: Number(json.invoice.totalAmount || 0),
              ewayBillNo: json.invoice.ewayBillNo || "",
              irnNo: json.invoice.irnNo || "",
              totalItemCount: json.invoice.items?.length ?? 0,
              truncated: false,
            },
            items: (json.invoice.items ?? []).map((it: { name: string; hsnCode?: string; qty: number; unit?: string; rate: number; gstPct: number; taxable: number }) => ({
              name: it.name,
              hsnCode: it.hsnCode || "",
              qty: Number(it.qty || 0),
              unit: it.unit || "PCS",
              rate: Number(it.rate || 0),
              gstPct: Number(it.gstPct || 0),
              taxable: Number(it.taxable || 0),
            })),
            rawPayload: ulid,
          });
          return;
        }
      }
      onError("No Smart Invoice QR (MYACC1 / ULID link) detected in that file. Try our normal OCR upload instead.");
    } catch (err) {
      onError(err instanceof Error ? err.message : "Smart QR import failed");
    } finally {
      setBusy(false);
    }
  }

  function handleDirectXmlDownload() {
    const validRows = computed.rowDetails.filter((r) => Boolean(r.description?.trim()) && r.qtyNum > 0);
    if (validRows.length === 0) {
      onError("Add at least 1 item before downloading Tally XML.");
      return;
    }
    const fx = computed.fxRate;
    const isImpPur = !isSales && isImportExportContext;
    const isSepBoe = isImpPur && (boeDutySeparateMode || (!applyAs2BoeLoading && (computed.bcdAmt > 0 || computed.swsAmt > 0 || computed.boeIgstItcAmt > 0)));
    const accName = (id: string, fallback: string) => accounts.find((a) => a.id === id)?.name || fallback;

    const xmlItems = validRows.map((r) => {
      const txnInr = Number((r.txValue * fx).toFixed(2));
      const assessInr =
        r.useCustomTaxable && Number(r.customTaxableValue) > 0
          ? Number(Number(r.customTaxableValue).toFixed(2))
          : txnInr;
      const itemAccName = accName(
        r.salesLedgerId || resolvedMainLedgerId,
        isSales ? "SALES" : isImpPur ? "IMPORT PURCHASE" : "PURCHASE"
      );
      return {
        itemName: r.description.trim(),
        extraDescription: r.showExtraDesc ? r.extraDescription?.trim() : undefined,
        hsnCode: r.hsnCode || "",
        unit: (r.unit || "PCS").toUpperCase(),
        altUnit: r.altUnit ? r.altUnit.toUpperCase() : undefined,
        qty: r.qtyNum,
        altQty: r.altQtyNum || 0,
        rateForex: r.rateNum,
        amountForex: activeCurrency.isSecondary ? r.txValue : 0,
        txnAmountInr: txnInr,
        assessableValueInr: assessInr,
        gstRate: r.gstPct || 0,
        godownName: r.godowns?.[0]?.godown || "Main Location",
        purchaseOrSalesLedgerName: itemAccName,
        isTaxable: r.taxabilityType === "Taxable" && r.gstPct > 0,
        isRcm: Boolean(r.isRcm),
      };
    });

    const itemsTxnTotalInr = Number(xmlItems.reduce((s, it) => s + it.txnAmountInr, 0).toFixed(2));
    const itemsForexTotal = Number(xmlItems.reduce((s, it) => s + Number(it.amountForex || 0), 0).toFixed(4));
    const partyLabel = partyName.trim() || (isSales ? "Customer" : "Supplier");
    const ledgerLegs: StudioTallyXmlLedgerLeg[] = [];
    const missingLedgers: Array<{ name: string; parent: string }> = [];
    const ensureLedger = (name: string, parent = "Duties & Taxes") => {
      if (!accounts.some((a) => a.name.trim().toLowerCase() === name.trim().toLowerCase())) {
        missingLedgers.push({ name, parent });
      }
      return name;
    };

    if (isSepBoe) {
      // Party Cr = Transactional Value (what we pay the foreign supplier in USD @ FX rate!)
      ledgerLegs.push({
        ledgerName: partyLabel,
        drMinusCr: -itemsTxnTotalInr,
        forexDrMinusCr: activeCurrency.isSecondary ? -itemsForexTotal : undefined,
        isPartyLedger: true,
      });

      const bcdAmt = Number(computed.bcdAmt.toFixed(2));
      const swsAmt = Number(computed.swsAmt.toFixed(2));
      const caidcAmt = Number(computed.caidcAmt.toFixed(2));
      const fineAmt = Number(computed.fineAmt.toFixed(2));
      if (bcdAmt > 0) ledgerLegs.push({ ledgerName: ensureLedger(accName(accounts.find((a) => /^bcd$/i.test(a.name.trim()))?.id || "", "BCD")), drMinusCr: bcdAmt, isDutyAllocation: true });
      if (swsAmt > 0) ledgerLegs.push({ ledgerName: ensureLedger(accName(accounts.find((a) => /\bsws\b/i.test(a.name.trim()))?.id || "", "SWS")), drMinusCr: swsAmt, isDutyAllocation: true });
      if (caidcAmt > 0) ledgerLegs.push({ ledgerName: ensureLedger(accName(accounts.find((a) => /caidc|cus\s*health/i.test(a.name.trim()))?.id || "", "CAIDC")), drMinusCr: caidcAmt, isDutyAllocation: true });
      if (fineAmt > 0) ledgerLegs.push({ ledgerName: ensureLedger(accName(accounts.find((a) => /^fine$/i.test(a.name.trim()))?.id || "", "FINE")), drMinusCr: fineAmt, isDutyAllocation: true });

      const slabMap = new Map<number, number>();
      const hasRowIgst = validRows.some((r) => Number(r.boeIgstAmt || 0) > 0);
      if (hasRowIgst) {
        for (const r of validRows) {
          const ig = Number(r.boeIgstAmt || 0);
          if (ig <= 0) continue;
          const pct = Number(r.gstPct) || 18;
          slabMap.set(pct, Number(((slabMap.get(pct) || 0) + ig).toFixed(2)));
        }
      } else {
        for (const r of validRows) {
          const pct = Number(r.gstPct) || 18;
          const share = computed.itemsSubtotal > 0 ? r.txValue / computed.itemsSubtotal : 0;
          if (share > 0 && computed.boeIgstItcAmt > 0) {
            slabMap.set(pct, Number(((slabMap.get(pct) || 0) + computed.boeIgstItcAmt * share).toFixed(2)));
          }
        }
      }
      const igstEntries = Array.from(slabMap.entries()).sort((a, b) => b[0] - a[0]);
      const slabSum = igstEntries.reduce((s, [, a]) => s + a, 0);
      if (igstEntries.length > 0 && computed.boeIgstItcAmt > 0 && Math.abs(computed.boeIgstItcAmt - slabSum) <= 1.0) {
        let maxIdx = 0;
        for (let k = 1; k < igstEntries.length; k++) {
          if (igstEntries[k][1] > igstEntries[maxIdx][1]) maxIdx = k;
        }
        igstEntries[maxIdx] = [igstEntries[maxIdx][0], Number((igstEntries[maxIdx][1] + (computed.boeIgstItcAmt - slabSum)).toFixed(2))];
      }
      let igstTotal = 0;
      for (const [rate, amt] of igstEntries) {
        if (amt <= 0) continue;
        igstTotal += amt;
        const exactMatchId = pickBestTaxLedgerId({ accounts, isSales: false, isImport: true, isInterState: true, head: "IGST", rate });
        const exactAcc = accounts.find((a) => a.id === exactMatchId);
        const exactRate = exactAcc ? parseTaxRateFromLedgerName(exactAcc.name) : null;
        const ledgerName =
          exactAcc && exactRate !== null && Math.abs(exactRate - rate) < 0.05
            ? exactAcc.name
            : ensureLedger(`INPUT IGST ${rate}%`, "Duties & Taxes");
        ledgerLegs.push({ ledgerName, drMinusCr: amt, gstRate: rate });
      }
      const dutySum = Number((bcdAmt + swsAmt + caidcAmt + fineAmt + igstTotal).toFixed(2));
      const dutyPayableTarget = Math.round(dutySum);
      const dutyRoundDiff = Number((dutyPayableTarget - dutySum).toFixed(2));
      if (Math.abs(dutyRoundDiff) > 0.005) {
        const rndName = accName(accounts.find((a) => /^round\s*off$/i.test(a.name.trim()))?.id || "", "ROUND OFF");
        ledgerLegs.push({ ledgerName: ensureLedger(rndName, "Indirect Expenses"), drMinusCr: dutyRoundDiff });
      }
      if (dutyPayableTarget > 0) {
        const dpName = accName(accounts.find((a) => /duty\s*payable/i.test(a.name.trim()))?.id || "", "DUTY  PAYABLE");
        ledgerLegs.push({ ledgerName: ensureLedger(dpName, "Duties & Taxes"), drMinusCr: -dutyPayableTarget });
      }
    } else {
      const igstAmt = Number((computed.igstTotal * fx).toFixed(2));
      const cgstAmt = Number((computed.cgstTotal * fx).toFixed(2));
      const sgstAmt = Number((computed.sgstTotal * fx).toFixed(2));
      const addNet = Number((computed.additionalChargesNet * fx).toFixed(2));
      const gstNet = isInterState ? igstAmt : Number((cgstAmt + sgstAmt).toFixed(2));
      const rawGrand = Number((itemsTxnTotalInr + addNet + gstNet).toFixed(2));
      const partyGrand = autoRoundOff ? Math.round(rawGrand) : rawGrand;
      const roundDiff = Number((partyGrand - rawGrand).toFixed(2));

      ledgerLegs.push({
        ledgerName: partyLabel,
        drMinusCr: isSales ? partyGrand : -partyGrand,
        forexDrMinusCr: activeCurrency.isSecondary
          ? isSales
            ? computed.grandTotal
            : -computed.grandTotal
          : undefined,
        isPartyLedger: true,
      });
      if (isInterState && igstAmt > 0) {
        const lName = accName(resolvedIgstLedgerId || resolvedGstLedgerId, isSales ? `OUTPUT IGST ${dominantGstRate}%` : `INPUT IGST ${dominantGstRate}%`);
        ledgerLegs.push({ ledgerName: lName, drMinusCr: isSales ? -igstAmt : igstAmt, gstRate: dominantGstRate });
      } else {
        if (cgstAmt > 0) {
          const lName = accName(resolvedCgstLedgerId || resolvedGstLedgerId, isSales ? `OUTPUT CGST ${dominantGstRate / 2}%` : `INPUT CGST ${dominantGstRate / 2}%`);
          ledgerLegs.push({ ledgerName: lName, drMinusCr: isSales ? -cgstAmt : cgstAmt, gstRate: dominantGstRate / 2 });
        }
        if (sgstAmt > 0) {
          const lName = accName(resolvedSgstLedgerId || resolvedGstLedgerId, isSales ? `OUTPUT SGST ${dominantGstRate / 2}%` : `INPUT SGST ${dominantGstRate / 2}%`);
          ledgerLegs.push({ ledgerName: lName, drMinusCr: isSales ? -sgstAmt : sgstAmt, gstRate: dominantGstRate / 2 });
        }
      }
      if (Math.abs(roundDiff) > 0.005) {
        const rndName = accName(accounts.find((a) => /^round\s*off$/i.test(a.name.trim()))?.id || "", "ROUND OFF");
        ledgerLegs.push({ ledgerName: ensureLedger(rndName, "Indirect Expenses"), drMinusCr: isSales ? -roundDiff : roundDiff });
      }
    }

    const vNo = savedInvoice?.voucher_number || customVoucherNo.trim() || boeNumber.trim() || `${activeSeries.prefix}-1`;
    const xmlStr = buildStudioTallyXml({
      companyName: currentEntity?.name || "EasyAccount Company",
      companyGstin: currentEntity?.gstin || "",
      companyState: GST_STATE_NAMES[(currentEntity?.gstin || "").slice(0, 2)] || "Delhi",
      voucherType: isSales ? "SALES" : "PURCHASE",
      voucherNumber: vNo,
      postingDate,
      referenceNo: !isSales ? supplierInvoiceNo.trim() : referenceNo.trim(),
      referenceDate: !isSales ? supplierInvoiceDate || postingDate : postingDate,
      partyName: partyLabel,
      partyGstin: isGstActive && !isImpPur ? partyGstin : "",
      partyAddress: buyerAddress || "",
      placeOfSupply: placeOfSupplyLabel.replace(/^\d+\s*-\s*/, "") || "Delhi",
      countryOfResidence: isImpPur ? "China" : "India",
      isImport: isImpPur,
      boeNo: isImpPur ? boeNumber.trim() : "",
      boeDate: isImpPur ? postingDate : "",
      portCode: isImpPur ? boePortCode.trim().toUpperCase() : "",
      currencyCode: activeCurrency.code,
      currencySymbol: activeCurrency.symbol,
      exchangeRate: fx,
      narration: (
        narration ||
        `${activeSeries.name}${boeNumber.trim() ? ` | BOE ${boeNumber.trim()}${boePortCode ? ` (${boePortCode})` : ""}` : ""}${boeChallanNo ? ` | Challan ${boeChallanNo}` : ""}${activeCurrency.isSecondary ? ` | ${activeCurrency.code} ${computed.itemsSubtotal.toFixed(2)} @ ₹${fx}` : ""}`
      ).trim(),
      createMissingLedgers: missingLedgers,
      items: xmlItems,
      ledgerLegs,
    });

    const blob = new Blob([xmlStr], { type: "application/xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    const safeSlug = vNo.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 40);
    a.download = `tally-${isImpPur ? "import-boe-" : `${voucherType.toLowerCase()}-`}${safeSlug}.xml`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onStatus(`Downloaded Tally XML (${a.download}) — Ready to import into Tally Prime! ✓`);
  }

  function handleDirectJsonDownload() {
    if (importArchiveId && tenantId) {
      const url = `/api/accounting/import-archives?tenantId=${encodeURIComponent(tenantId)}&id=${encodeURIComponent(importArchiveId)}&download=1`;
      window.open(url, "_blank", "noopener,noreferrer");
      onStatus(
        `Downloading saved reference JSON + Vector archive${lastImportVectorMeta ? ` (${lastImportVectorMeta.model}, ${lastImportVectorMeta.dims}d)` : ""}! ✓`
      );
      return;
    }
    const validRows = computed.rowDetails.filter((r) => Boolean(r.description?.trim()) && r.qtyNum > 0);
    const fx = computed.fxRate;
    const isImpPur = !isSales && isImportExportContext;
    const doc: ImportArchiveDocument = {
      schemaVersion: "1.0",
      referenceOnly: true,
      savedAt: new Date().toISOString(),
      source: "STUDIO_DOWNLOAD",
      docKind: isImpPur ? "CONTAINER_BUNDLE" : "DOMESTIC_INVOICE",
      company: {
        id: currentEntity?.id || null,
        name: currentEntity?.name || "EasyAccount Company",
        gstin: currentEntity?.gstin || "",
      },
      voucher: {
        voucherType,
        voucherNumber: savedInvoice?.voucher_number || customVoucherNo.trim() || boeNumber.trim(),
        postingDate,
        effectiveDate: effectiveDate || postingDate,
        dueDate: resolvedDueDate || undefined,
        supplierInvoiceNo: !isSales ? supplierInvoiceNo.trim() : "",
        supplierInvoiceDate: !isSales ? supplierInvoiceDate || postingDate : "",
        currencyCode: activeCurrency.code,
        exchangeRate: fx,
        narration,
      },
      boe: isImpPur
        ? {
            boeNo: boeNumber.trim(),
            boeDate: postingDate,
            portCode: boePortCode.trim().toUpperCase(),
            challanNo: boeChallanNo.trim(),
            cbicRate: Number(boeCbicRate) || fx,
            totalAssessableValueInr: computed.assessableValueInr,
            bcdInr: computed.bcdAmt,
            swsInr: computed.swsAmt,
            caidcOrOtherDutyInr: computed.caidcAmt,
            fineInr: computed.fineAmt,
            totalIgstInr: computed.boeIgstItcAmt,
            totalGstTaxableValueInr: Number(
              validRows.reduce((s, r) => s + (r.taxableValueInr || 0), 0).toFixed(2)
            ),
            totalDutyChallanInr: computed.totalCustomsChallan,
          }
        : null,
      invoice: {
        invoiceNo: !isSales ? supplierInvoiceNo.trim() : customVoucherNo.trim(),
        invoiceDate: !isSales ? supplierInvoiceDate || postingDate : postingDate,
        supplierName: partyName,
        currencyCode: activeCurrency.code,
        exchangeRate: fx,
        totalForex: computed.itemsSubtotal,
        totalBasicInr: Number((computed.itemsSubtotal * fx).toFixed(2)),
      },
      items: validRows.map((r, idx) => ({
        sno: idx + 1,
        itemName: r.description.trim(),
        rawBoeDescription: r.showExtraDesc ? r.extraDescription?.trim() : undefined,
        hsnCode: r.hsnCode || "",
        qty: r.qtyNum,
        unit: (r.unit || "PCS").toUpperCase(),
        altQty: r.altQtyNum || 0,
        altUnit: r.altUnit || "",
        rateForex: r.rateNum,
        amountForex: r.txValue,
        txnAmountInr: Number((r.txValue * fx).toFixed(2)),
        bcdAmountInr: Number(r.boeBcdAmt || 0),
        swsAmountInr: Number(r.boeSwsAmt || 0),
        caidcOrOtherDutyInr: Number(r.boeCaidcAmt || 0),
        gstTaxableValueInr: Number((r.taxableValueInr || 0).toFixed(2)),
        gstRate: r.gstPct || 0,
        igstOrGstAmountInr: Number((r.boeIgstAmt || r.gstAmt * fx || 0).toFixed(2)),
        godownName: r.godowns?.[0]?.godown || "Main Location",
      })),
    };
    const blob = new Blob([serializeImportArchive(doc)], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const slug = (boeNumber.trim() || customVoucherNo.trim() || "invoice").replace(/[^A-Za-z0-9_-]/g, "_");
    a.href = url;
    a.download = `import-reference-${slug}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    onStatus(`Downloaded reference JSON (${a.download})! ✓`);
  }

  async function handleSaveEwayCredentials(creds: {
    ewayUsername: string;
    ewayPassword: string;
    ewayApiKey: string;
    address?: string;
    pincode?: string;
  }): Promise<boolean> {
    if (!currentEntity) return false;
    try {
      const res = await fetch("/api/accounting/entities", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          tenantId,
          entityId: currentEntity.id,
          ...(creds.ewayUsername ? { ewayUsername: creds.ewayUsername } : {}),
          ...(creds.ewayPassword ? { ewayPassword: creds.ewayPassword } : {}),
          ...(creds.ewayApiKey ? { ewayApiKey: creds.ewayApiKey } : {}),
          ...(creds.address && !currentEntity.address ? { address: creds.address } : {}),
          ...(creds.pincode && !currentEntity.pincode ? { pincode: creds.pincode } : {}),
        }),
      });
      if (!res.ok) return false;
      await onReloadWorkspace();
      onStatus("E-Way / E-Invoice API credentials encrypted & saved permanently for future bills ✓");
      return true;
    } catch {
      return false;
    }
  }

  async function handleGenerateEwayBill(opts?: { testMode?: boolean; credsSavedJustNow?: boolean }) {
    if (!currentEntity) return;
    const isTest = opts?.testMode ?? false;
    if (!isTest && !opts?.credsSavedJustNow && !hasRequiredEwayCreds(currentEntity)) {
      setShowEwayPopup(true);
      setEwayForceOpenCreds(true);
      onStatus("Enter your NIC / GSP API User ID & Password once — saved encrypted & reused on every future bill.");
      return;
    }
    setBusy(true);
    onError(null);
    setEwbResult(null);
    try {
      const cleanFromPin = normalizePincode(fromPincode || dispatchFromPincode || currentEntity.pincode || "");
      const cleanToPin = normalizePincode(toPincode || consigneePincode || "");
      let effectiveDist = Number(ewbDistanceKm) || 0;
      if (effectiveDist <= 0 && isValidIndianPincode(cleanFromPin) && isValidIndianPincode(cleanToPin)) {
        const calc = await recalculatePinDistance({
          fromPin: cleanFromPin,
          toPin: cleanToPin,
          bypassCache: false,
          silent: true,
        });
        if (calc?.distanceKm) effectiveDist = calc.distanceKm;
      }

      const invNo = sanitizeNicDocNo(savedInvoice?.voucher_number ?? customVoucherNo) || `${activeSeries.prefix}-DRAFT`;
      const docDate = toDmyDateIst(postingDate || todayDmyIst());
      const fromState =
        Number((currentEntity.gstin ?? "").slice(0, 2)) ||
        indianPincodeToState(cleanFromPin)?.stateCode ||
        0;
      const billToPin = normalizePincode(partyPincode || "");
      const billToState =
        Number(partyGstin.slice(0, 2)) ||
        indianPincodeToState(billToPin)?.stateCode ||
        fromState;
      const shipToState =
        Number((consigneeGstin || partyGstin).slice(0, 2)) ||
        indianPincodeToState(cleanToPin)?.stateCode ||
        billToState;
      const salesHeadName = resolvedMainAccObj?.name || "";
      const ewbSubHint = `${savedInvoice?.voucher_sub_type || ""} ${alteringVoucher?.voucher_sub_type || ""} ${activeSeries?.name || ""} ${activeSeries?.docType || ""}`;
      const ewbDocType = computed.isBillOfSupply
        ? "BIL"
        : /credit\s*note/i.test(ewbSubHint)
          ? "CNT"
          : /challan/i.test(ewbSubHint)
            ? "CHL"
            : "INV";

      const res = await fetch("/api/gst/gsp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "ewaybill_generate",
          entityId: currentEntity.id,
          testMode: isTest,
          supplyType: isSales ? "O" : "I",
          docType: ewbDocType,
          docNo: invNo,
          docDate,
          transactionType: showShipTo && consigneeAddress ? 2 : 1,
          fromGstin: isSales ? currentEntity.gstin || "" : partyGstin || "",
          fromTrdName: isSales ? currentEntity.name : partyName || "Supplier",
          fromAddr1: isSales
            ? `${dispatchFromAddress || currentEntity.address || currentEntity.branch_name || ""}`
            : buyerAddress || "",
          fromPlace: isSales
            ? pinDistanceMeta?.fromPlace || dispatchFromState || currentEntity.branch_name || ""
            : buyerState || "",
          fromPincode: isValidIndianPincode(cleanFromPin) ? Number(cleanFromPin) : undefined,
          fromStateCode: isSales ? fromState : billToState,
          toGstin: isSales ? partyGstin || "" : currentEntity.gstin || "",
          toTrdName: isSales ? consigneeName || partyName || "Buyer" : currentEntity.name,
          toAddr1:
            showShipTo && consigneeAddress
              ? `${consigneeAddress}${buyerAddress ? ` (Bill To: ${buyerAddress})` : ""}`
              : buyerAddress || "",
          toPlace: pinDistanceMeta?.toPlace || consigneeState || placeOfSupplyLabel || "",
          toPincode: isValidIndianPincode(cleanToPin) ? Number(cleanToPin) : undefined,
          toStateCode: isSales ? billToState : fromState,
          actToStateCode: isSales ? shipToState : fromState,
          totalValue: computed.itemsSubtotal + computed.additionalChargesNet,
          cgstValue: computed.cgstTotal,
          sgstValue: computed.sgstTotal,
          igstValue: computed.igstTotal,
          cessValue: computed.cessTotal,
          otherValue: computed.roundVal,
          totInvValue: computed.grandTotal,
          transMode: ewbTransMode,
          transDistance: effectiveDist,
          transporterId: ewbTransporterId.trim().toUpperCase(),
          transporterName: ewbTransporterName.trim(),
          transDocNo: lrNo.trim(),
          transDocDate: docDate,
          vehicleNo: sanitizeNicVehicleNo(ewbVehicleNo),
          vehicleType: ewbVehicleType,
          salesHeadName,
          itemList: computed.rowDetails.map((r) => {
            const rowSalesHead =
              (primaryGroupAccounts.find((a) => a.id === r.salesLedgerId)?.name || salesHeadName).trim();
            const picked = resolveMlHsCode({
              explicitHsn: r.hsnCode,
              itemDescription: r.description,
              salesHeadName: rowSalesHead,
              forGoodsEway: true,
            });
            return {
              productName: r.description || "Supply",
              hsnCode: Number(extractCleanHsCode(picked.hsn)) || 0,
              quantity: r.qtyNum || 1,
              qtyUnit: normalizeNicUqc(r.unit),
              taxableAmount: r.taxableValue,
              sgstRate: isInterState ? 0 : r.gstPct / 2,
              cgstRate: isInterState ? 0 : r.gstPct / 2,
              igstRate: isInterState ? r.gstPct : 0,
            };
          }),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (json.resolvedDistanceKm && Number(json.resolvedDistanceKm) > 0) {
        setEwbDistanceKm(String(json.resolvedDistanceKm));
      }
      if (json.calculatedDistance?.ok) {
        setPinDistanceMeta({
          fromPlace: json.calculatedDistance.fromPlace,
          toPlace: json.calculatedDistance.toPlace,
          validityDays: json.calculatedDistance.validityDays,
          source: json.calculatedDistance.source,
        });
      }
      if (!res.ok) {
        const msg = String(json.error ?? "E-Way Bill error");
        if (json.needsCredentials || /cred|auth|password|username|api\s*key|unauthoriz|login|401|403/i.test(msg)) {
          setShowEwayPopup(true);
          setEwayForceOpenCreds(true);
        }
        throw new Error(msg);
      }
      const rawEwbNo =
        json.ewayBillNo ??
        json.gspResponse?.data?.ewayBillNo ??
        json.gspResponse?.ewayBillNo ??
        json.result?.ewayBillNo ??
        json.ewbNo ??
        "";
      const ewbNo = String(rawEwbNo).trim();
      if (!ewbNo) {
        throw new Error(
          "GSP portal responded without an E-Way Bill number. Verify GSP credentials / Part-A details and retry — no fake EWB number was saved."
        );
      }
      setEwbResult(
        `${json.recoveredFromDuplicate ? "Recovered existing" : "E-Way Bill Generated"}: ${ewbNo}${
          json.resolvedDistanceKm ? ` (${json.resolvedDistanceKm} km)` : ""
        }`
      );
      setScannedEwayBillNo(ewbNo);

      const targetId = savedInvoice?.id ?? alteringVoucher?.id;
      if (targetId) {
        const cleanVehSave = sanitizeNicVehicleNo(ewbVehicleNo);
        const patchRes = await fetch("/api/accounting/vouchers", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            voucherId: targetId,
            tenantId,
            ewayBillNo: ewbNo,
            ewayDate: json.ewayDate || undefined,
            ewayValidUntil: json.ewayValidUntil || undefined,
            ewayQrPayload: json.ewayQrPayload || undefined,
            vehicleNo: cleanVehSave,
            transporterName: ewbTransporterName.trim(),
            transporterId: ewbTransporterId.trim().toUpperCase(),
            ewayPartBUpdated: Boolean(cleanVehSave),
            fromPincode: cleanFromPin,
            toPincode: cleanToPin,
            distanceKm: Number(json.resolvedDistanceKm || effectiveDist) || undefined,
          }),
        });
        if (!patchRes.ok) {
          const pj = await patchRes.json().catch(() => ({}));
          onError(`E-Way Bill ${ewbNo} generated on portal, but linking to bill failed: ${pj.error || patchRes.status}. Copy ${ewbNo} & click Save Part-A/B.`);
          return;
        }
        setSavedInvoice((prev) =>
          prev
            ? {
                ...prev,
                eway_bill_no: ewbNo,
                vehicle_no: cleanVehSave,
                eway_date: json.ewayDate || prev.eway_date,
                eway_valid_until: json.ewayValidUntil || prev.eway_valid_until,
                eway_qr_payload: json.ewayQrPayload || prev.eway_qr_payload,
              }
            : prev
        );
        await onReloadWorkspace();
      }
      onStatus(
        `E-Way Bill ${ewbNo} ${json.recoveredFromDuplicate ? "recovered &" : ""} linked to ${invNo} (${
          json.resolvedDistanceKm || effectiveDist
        } km) ✓`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "E-Way Bill failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleGenerateEinvoice(opts?: { testMode?: boolean; credsSavedJustNow?: boolean }) {
    if (!currentEntity) return;
    const isTest = opts?.testMode ?? false;
    if (!isTest && !opts?.credsSavedJustNow && !hasRequiredEwayCreds(currentEntity)) {
      setShowEwayPopup(true);
      setEwayForceOpenCreds(true);
      onStatus("Save your NIC IRP User ID & Password once — reused permanently for E-Invoice & E-Way Bill.");
      return;
    }
    setBusy(true);
    onError(null);
    try {
      const cleanFromPin = normalizePincode(fromPincode || dispatchFromPincode || currentEntity.pincode || "");
      const cleanToPin = normalizePincode(toPincode || consigneePincode || "");
      const invNo = sanitizeNicDocNo(savedInvoice?.voucher_number ?? customVoucherNo) || `${activeSeries.prefix}-DRAFT`;
      const docDate = toDmyDateIst(postingDate || todayDmyIst());
      const einvSubHint = `${savedInvoice?.voucher_sub_type || ""} ${alteringVoucher?.voucher_sub_type || ""} ${activeSeries?.name || ""}`;
      const docType = /credit\s*note/i.test(einvSubHint)
        ? "CRN"
        : /debit\s*note/i.test(einvSubHint)
          ? "DBN"
          : "INV";
      const isExport = Boolean(
        !partyGstin.trim() &&
          /export|^EXP/i.test(`${savedInvoice?.gst_return_section || ""} ${savedInvoice?.voucher_sub_type || ""} ${placeOfSupplyLabel}`)
      );
      const supTyp = isExport ? (computed.igstTotal > 0 ? "EXPWP" : "EXPWOP") : "B2B";

      const res = await fetch("/api/gst/gsp", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "einvoice_generate",
          entityId: currentEntity.id,
          testMode: isTest,
          supTyp,
          docType,
          docNo: invNo,
          docDate,
          fromTrdName: currentEntity.name,
          fromAddr1: dispatchFromAddress || currentEntity.address || currentEntity.branch_name || "",
          fromPlace: pinDistanceMeta?.fromPlace || dispatchFromState || currentEntity.branch_name || "",
          fromPincode: isValidIndianPincode(cleanFromPin) ? Number(cleanFromPin) : undefined,
          fromStateCode: Number((currentEntity.gstin ?? "").slice(0, 2)) || indianPincodeToState(cleanFromPin)?.stateCode || 0,
          toGstin: isExport ? "URP" : partyGstin.trim().toUpperCase(),
          toTrdName: partyName || consigneeName || "Buyer",
          toAddr1: buyerAddress || consigneeAddress || "",
          toPlace: pinDistanceMeta?.toPlace || buyerState || placeOfSupplyLabel || "",
          toPincode: isExport ? 999999 : isValidIndianPincode(cleanToPin) ? Number(cleanToPin) : undefined,
          toStateCode: isExport ? 96 : Number(partyGstin.slice(0, 2)) || indianPincodeToState(cleanToPin)?.stateCode || 0,
          otherCharges: computed.additionalChargesNet,
          roundOff: computed.roundVal,
          totInvValue: computed.grandTotal,
          transMode: ewbTransMode,
          transDistance: Number(ewbDistanceKm) || 0,
          transporterId: ewbTransporterId.trim().toUpperCase() || undefined,
          transporterName: ewbTransporterName.trim() || undefined,
          transDocNo: lrNo.trim() || undefined,
          transDocDate: lrNo.trim() ? docDate : undefined,
          vehicleNo: sanitizeNicVehicleNo(ewbVehicleNo) || undefined,
          vehicleType: ewbVehicleType,
          itemList: computed.rowDetails.map((r) => {
            const picked = resolveMlHsCode({
              explicitHsn: r.hsnCode,
              itemDescription: r.description,
              salesHeadName: resolvedMainAccObj?.name || "",
              forGoodsEway: false,
            });
            return {
              name: r.description || "Supply",
              hsnCode: extractCleanHsCode(picked.hsn),
              quantity: r.qtyNum || 1,
              unit: normalizeNicUqc(r.unit),
              taxableAmount: r.taxableValue,
              gstRate: r.gstPct,
              cessRate: r.cessPct || 0,
            };
          }),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = String(json.error ?? "E-Invoice IRN error");
        if (json.needsCredentials || /cred|auth|password|username|api\s*key|unauthoriz|login|401|403/i.test(msg)) {
          setShowEwayPopup(true);
          setEwayForceOpenCreds(true);
        }
        throw new Error(msg);
      }
      const irnNo = String(json.irnNo || "").trim();
      if (!irnNo) {
        throw new Error("IRP responded without an IRN hash. Verify IRP credentials & invoice details.");
      }

      const targetId = savedInvoice?.id ?? alteringVoucher?.id;
      if (targetId) {
        const patchRes = await fetch("/api/accounting/vouchers", {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            voucherId: targetId,
            tenantId,
            irnNo,
            irnAckNo: json.ackNo || "",
            irnAckDate: json.ackDt || "",
            irnSignedQr: json.signedQr || "",
            ...(json.ewbNo ? { ewayBillNo: String(json.ewbNo), ewayDate: json.ewbDt || undefined, ewayValidUntil: json.ewbValidTill || undefined } : {}),
          }),
        });
        if (!patchRes.ok) {
          const pj = await patchRes.json().catch(() => ({}));
          onError(`IRN ${irnNo} generated on IRP, but linking failed: ${pj.error || patchRes.status}`);
          return;
        }
        setSavedInvoice((prev) =>
          prev
            ? {
                ...prev,
                irn_no: irnNo,
                irn_ack_no: json.ackNo || prev.irn_ack_no,
                irn_ack_date: json.ackDt || prev.irn_ack_date,
                irn_signed_qr: json.signedQr || prev.irn_signed_qr,
                ...(json.ewbNo ? { eway_bill_no: String(json.ewbNo) } : {}),
              }
            : prev
        );
        await onReloadWorkspace();
      }
      onStatus(
        `E-Invoice IRN ${irnNo.slice(0, 12)}… ${json.recoveredFromDuplicate ? "recovered &" : ""} linked to ${invNo}${
          json.ewbNo ? ` + EWB ${json.ewbNo}` : ""
        } ✓`
      );
    } catch (err) {
      onError(err instanceof Error ? err.message : "E-Invoice IRN generation failed");
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveEwayPartAB() {
    const cleanVehSave = ewbVehicleNo.replace(/\s+/g, "").toUpperCase();
    const cleanFromPin = normalizePincode(fromPincode);
    const cleanToPin = normalizePincode(toPincode);
    const targetId = savedInvoice?.id ?? alteringVoucher?.id;
    if (!targetId) {
      setShowEwayPopup(false);
      onStatus(
        `Applied E-Way Part-A/B (${cleanFromPin || "—"} → ${cleanToPin || "—"}${cleanVehSave ? ` • Veh ${cleanVehSave}` : ""}) to invoice — will save with voucher ✓`
      );
      return;
    }
    setBusy(true);
    onError(null);
    try {
      const res = await fetch("/api/accounting/vouchers", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          voucherId: targetId,
          tenantId,
          ewayBillNo: scannedEwayBillNo.trim() || savedInvoice?.eway_bill_no || undefined,
          vehicleNo: cleanVehSave,
          driverMobile: ewbDriverMobile.replace(/\D/g, "").slice(0, 10) || undefined,
          transporterName: ewbTransporterName.trim(),
          transporterId: ewbTransporterId.trim().toUpperCase(),
          ewayPartBUpdated: Boolean(cleanVehSave),
          fromPincode: cleanFromPin,
          toPincode: cleanToPin,
          distanceKm: Number(ewbDistanceKm) > 0 ? Math.round(Number(ewbDistanceKm)) : null,
        }),
      });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error || "Failed to update E-Way Part-A/B");
      setSavedInvoice((prev) =>
        prev
          ? {
              ...prev,
              eway_bill_no: scannedEwayBillNo.trim() || prev.eway_bill_no,
              vehicle_no: cleanVehSave,
            }
          : prev
      );
      await onReloadWorkspace();
      setShowEwayPopup(false);
      onStatus(`Updated E-Way Part-A/B on ${savedInvoice?.voucher_number || "bill"}${cleanVehSave ? ` (Veh ${cleanVehSave})` : ""} ✓`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "Failed to save E-Way Part-A/B");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyEwayGstin(target: "dispatch" | "ship" | "transporter", gstin: string) {
    const clean = gstin.trim().toUpperCase();
    if (clean.length !== 15) {
      onError("Enter a valid 15-character GSTIN to verify.");
      return;
    }
    try {
      const res = await fetch(`/api/gst/lookup?gstin=${encodeURIComponent(clean)}&tenantId=${encodeURIComponent(tenantId)}`);
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "GSTIN verification failed");
      const trade = String(json.tradeName || json.legalName || "");
      const addr = String(json.address || "");
      const pin = normalizePincode(String(json.pincode || ""));
      const st = String(json.stateName || "");
      if (target === "dispatch") {
        if (trade) setDispatchFromName(trade);
        if (addr) setDispatchFromAddress(addr);
        if (st) setDispatchFromState(st);
        if (isValidIndianPincode(pin)) {
          setDispatchFromPincode(pin);
          setFromPincode(pin);
        }
      } else if (target === "ship") {
        if (trade) setConsigneeName(trade);
        if (addr) setConsigneeAddress(addr);
        if (st) setConsigneeState(st);
        if (isValidIndianPincode(pin)) {
          setConsigneePincode(pin);
          setToPincode(pin);
        }
      } else if (trade) {
        setEwbTransporterName(trade);
      }
      onStatus(`Verified ${target.toUpperCase()} GSTIN ${clean}${trade ? ` — ${trade}` : ""} ✓`);
    } catch (err) {
      onError(err instanceof Error ? err.message : "GSTIN verification failed");
    }
  }
  const allocRow = allocRowId ? computed.rowDetails.find((r) => r.id === allocRowId) ?? null : null;
  const configRow = configRowId ? computed.rowDetails.find((r) => r.id === configRowId) ?? null : null;

  // Tally-style Enter (forward) & Backspace (backward when field empty or caret at start) across all visible fields
  function handleTallyFormEnterNav(e: React.KeyboardEvent<HTMLDivElement>) {
    if (e.altKey || e.ctrlKey || e.metaKey || e.defaultPrevented) return;
    const target = e.target as HTMLElement | null;
    if (!target) return;
    const tag = target.tagName;
    if (tag === "BUTTON" && target.dataset.tallyAccept === "true") {
      if (e.key === "Backspace") {
        // Handle Backspace from Save button below
      } else {
        return;
      }
    } else if (tag === "BUTTON" || (target as HTMLInputElement).type === "submit") {
      return;
    }

    const moveFocus = (delta: 1 | -1) => {
      const container = invoiceFormRef.current;
      if (!container) return;
      const focusables = Array.from(
        container.querySelectorAll<HTMLElement>(
          "input:not([disabled]):not([type='hidden']):not([type='checkbox']):not([type='radio']):not([tabindex='-1']), select:not([disabled]):not([tabindex='-1']), textarea:not([disabled]):not([tabindex='-1']), button[data-tally-accept='true']:not([disabled])"
        )
      ).filter((el) => el.offsetParent !== null);
      const idx = focusables.indexOf(target);
      const nextEl = focusables[idx + delta];
      if (idx >= 0 && nextEl) {
        nextEl.focus();
        if (nextEl instanceof HTMLInputElement || nextEl instanceof HTMLTextAreaElement) {
          nextEl.select?.();
        }
      }
    };

    if (e.key === "Enter") {
      if (target.dataset.tallyMultiline === "true") return;
      e.preventDefault();
      moveFocus(e.shiftKey ? -1 : 1);
      return;
    }

    if (e.key === "Backspace") {
      if (target.dataset.tallyAccept === "true" || tag === "SELECT") {
        e.preventDefault();
        moveFocus(-1);
        return;
      }
      if (tag === "INPUT" || tag === "TEXTAREA") {
        const inp = target as HTMLInputElement | HTMLTextAreaElement;
        const typeLower = (inp as HTMLInputElement).type?.toLowerCase() || "";
        if (typeLower === "checkbox" || typeLower === "radio" || typeLower === "date") {
          e.preventDefault();
          moveFocus(-1);
          return;
        }
        const atStart = inp.selectionStart === 0 && inp.selectionEnd === 0;
        if (inp.value === "" || atStart) {
          e.preventDefault();
          moveFocus(-1);
        }
      }
    }
  }

  // Global keyboard Escape step-back & Alt+C (Create Item / Party / Ledger) & Alt+H History / Ledger Viewer
  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if (e.altKey && e.key.toLowerCase() === "c") {
        e.preventDefault();
        const activeEl = document.activeElement as HTMLElement | null;
        const sec = activeEl?.closest("[data-tally-section]")?.getAttribute("data-tally-section");
        if (sec === "party" || rightPanelMode === "PARTIES") {
          setEditingPartyId(null);
          setNewPartyName(partyQuery);
          setNewPartyCode(partyQuery);
          setNewPartyCodeCustom(false);
          setNewPartyGroupLedger("");
          setShowNewPartyModal(true);
        } else if (sec === "ledger" || rightPanelMode === "LEDGERS") {
          openCreateLedgerModal("MAIN");
        } else {
          const targetRow = rows.find((x) => x.id === activeItemPickerRowId) ?? rows[0];
          openCreateStockItemModal(targetRow);
        }
        return;
      }

      if ((e.altKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        const activeEl = document.activeElement as HTMLElement | null;
        const sec = activeEl?.closest("[data-tally-section]")?.getAttribute("data-tally-section");
        if (sec === "party" || rightPanelMode === "PARTIES") {
          const p =
            (selectedPartyId ? parties.find((x) => x.id === selectedPartyId) : null) ??
            filteredParties[Math.min(rightPanelHighlightIdx, Math.max(0, filteredParties.length - 1))];
          if (p) openEditPartyModalById(p.id);
        } else if (sec === "ledger" || rightPanelMode === "LEDGERS") {
          const targetId =
            ledgerPanelTarget === "PARTY_GL" ? resolvedPartyGlId : resolvedMainLedgerId;
          if (targetId) openEditLedgerModal(targetId, "MAIN");
        } else {
          const targetRow = rows.find((x) => x.id === activeItemPickerRowId) ?? rows[0];
          const hits = filterAndRankFuzzy(
            inventoryItems,
            rightPanelSearch.trim() || targetRow?.description.trim() || "",
            (it) => [it.name, it.sku, it.hsn_code, it.description]
          );
          const itemMatch = hits[Math.min(rightPanelHighlightIdx, Math.max(0, hits.length - 1))];
          if (itemMatch) openEditStockItemModal(itemMatch);
        }
        return;
      }

      if (e.altKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        const activeEl = document.activeElement as HTMLElement | null;
        const sec = activeEl?.closest("[data-tally-section]")?.getAttribute("data-tally-section");
        if (sec === "party" || rightPanelMode === "PARTIES") {
          const p =
            (selectedPartyId ? parties.find((x) => x.id === selectedPartyId) : null) ??
            filteredParties[Math.min(rightPanelHighlightIdx, Math.max(0, filteredParties.length - 1))];
          const pName = partyName.trim() || p?.name || "";
          if (pName) setEntityHistoryModal({ kind: "PARTY", name: pName });
          return;
        }
        if (sec === "ledger" || rightPanelMode === "LEDGERS") {
          const accId = ledgerPanelTarget === "PARTY_GL" ? resolvedPartyGlId : resolvedMainLedgerId;
          const acc = accounts.find((a) => a.id === accId);
          if (acc) setEntityHistoryModal({ kind: "LEDGER", name: acc.name, accountId: acc.id });
          return;
        }
        const activeRow = rows.find((x) => x.id === (allocRowId || activeItemPickerRowId)) ?? rows[0];
        const hits = filterAndRankFuzzy(
          inventoryItems,
          rightPanelSearch.trim() || activeRow?.description.trim() || "",
          (it) => [it.name, it.sku, it.hsn_code, it.description]
        );
        const targetItem =
          activeRow?.description.trim()
            ? activeRow.description.trim()
            : hits[Math.min(rightPanelHighlightIdx, Math.max(0, hits.length - 1))]?.name || "";
        if (targetItem) {
          setItemHistoryModalName(targetItem);
        }
        return;
      }

      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      if (entityHistoryModal) {
        setEntityHistoryModal(null);
      } else if (itemHistoryModalName) {
        setItemHistoryModalName(null);
      } else if (nextWindowCard) {
        setNextWindowCard(null);
      } else if (canvasModal !== "NONE") {
        setCanvasItemDraft(null);
        setCanvasItemError(null);
        setPopupPartySearchOpen(false);
        setCanvasModal("NONE");
      } else if (showEwayPopup) {
        setShowEwayPopup(false);
      } else if (showPackingModal) {
        setShowPackingModal(false);
      } else if (showOtherBillDetails) {
        setShowOtherBillDetails(false);
      } else if (showMultiQueue) {
        setShowMultiQueue(false);
      } else if (showBoeCalculator) {
        setShowBoeCalculator(false);
      } else if (showPinDistBox) {
        setShowPinDistBox(false);
      } else if (showSheetImportModal) {
        setShowSheetImportModal(false);
      } else if (showPreviewModal) {
        setShowPreviewModal(false);
      } else if (showFormatSigModal) {
        setShowFormatSigModal(false);
      } else if (showNewSeriesModal) {
        setShowNewSeriesModal(false);
      } else if (showPartyDetailsPopup) {
        setShowPartyDetailsPopup(false);
      } else if (showEffectivePopover) {
        setShowEffectivePopover(false);
      } else if (showCurrencyModal) {
        setShowCurrencyModal(false);
      } else if (showNewStockItemModal) {
        setShowNewStockItemModal(false);
      } else if (showNewPartyModal) {
        setShowNewPartyModal(false);
      } else if (showNewLedgerModal) {
        setShowNewLedgerModal(null);
      } else if (configRowId) {
        const backId = configRowId;
        setConfigRowId(null);
        setAllocRowId(backId);
      } else if (allocRowId) {
        setAllocRowId(null);
      } else if (inlineItemDropdownRowId) {
        setInlineItemDropdownRowId(null);
      } else if (partyDropdownOpen) {
        setPartyDropdownOpen(false);
      } else if (onStepBack) {
        onStepBack();
      } else if (onCancelAlter) {
        onCancelAlter();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    entityHistoryModal,
    itemHistoryModalName,
    nextWindowCard,
    canvasModal,
    showEwayPopup,
    showPackingModal,
    showOtherBillDetails,
    showMultiQueue,
    showBoeCalculator,
    showPinDistBox,
    showSheetImportModal,
    showPreviewModal,
    showFormatSigModal,
    showNewSeriesModal,
    showPartyDetailsPopup,
    showEffectivePopover,
    showCurrencyModal,
    showNewStockItemModal,
    showNewPartyModal,
    showNewLedgerModal,
    configRowId,
    allocRowId,
    inlineItemDropdownRowId,
    partyDropdownOpen,
    activeItemPickerRowId,
    rightPanelMode,
    partyQuery,
    onCancelAlter,
  ]);

  // Real-Time Item Price & Cost History from allVouchers + allJournalLines (ML-ready Analytics)
  const itemPriceStats = useMemo(() => {
    const empty = {
      sales: [] as Array<{ voucherNo: string; date: string; partyName: string; rate: number }>,
      purchases: [] as Array<{ voucherNo: string; date: string; partyName: string; rate: number }>,
      lastSale: null as { voucherNo: string; date: string; partyName: string; rate: number } | null,
      maxSale: null as { voucherNo: string; date: string; partyName: string; rate: number } | null,
      minSale: null as { voucherNo: string; date: string; partyName: string; rate: number } | null,
      avgSale: 0,
      lastPurch: null as { voucherNo: string; date: string; partyName: string; rate: number } | null,
      maxCost: null as { voucherNo: string; date: string; partyName: string; rate: number } | null,
      minCost: null as { voucherNo: string; date: string; partyName: string; rate: number } | null,
      avgCost: 0,
    };
    const itemName = (allocRow?.description || "").trim().toLowerCase();
    if (!itemName) return empty;
    const voucherMap = new Map(allVouchers.map((v) => [v.id, v]));
    const sales: typeof empty.sales = [];
    const purchases: typeof empty.purchases = [];
    for (const line of allJournalLines) {
      const desc = `${line.item_description || ""} ${line.description || ""}`.toLowerCase();
      if (!desc.includes(itemName)) continue;
      const v = voucherMap.get(line.voucher_id);
      if (!v) continue;
      const amt = Math.max(Number(line.credit) || 0, Number(line.debit) || 0);
      if (amt <= 0) continue;
      const entry = {
        voucherNo: v.voucher_number,
        date: v.posting_date,
        partyName: v.party_name || "Cash / Walk-in",
        rate: amt,
      };
      if (v.voucher_type === "SALES" && Number(line.credit) > 0) sales.push(entry);
      if ((v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") && Number(line.debit) > 0) {
        purchases.push(entry);
      }
    }
    const sortByDateDesc = (a: { date: string }, b: { date: string }) => b.date.localeCompare(a.date);
    sales.sort(sortByDateDesc);
    purchases.sort(sortByDateDesc);
    const maxOf = (arr: typeof empty.sales) =>
      arr.length ? arr.reduce((m, x) => (x.rate > m.rate ? x : m), arr[0]) : null;
    const minOf = (arr: typeof empty.sales) =>
      arr.length ? arr.reduce((m, x) => (x.rate < m.rate ? x : m), arr[0]) : null;
    const avgOf = (arr: typeof empty.sales) =>
      arr.length ? Number((arr.reduce((s, x) => s + x.rate, 0) / arr.length).toFixed(2)) : 0;

    return {
      sales,
      purchases,
      lastSale: sales[0] ?? null,
      maxSale: maxOf(sales),
      minSale: minOf(sales),
      avgSale: avgOf(sales),
      lastPurch: purchases[0] ?? null,
      maxCost: maxOf(purchases),
      minCost: minOf(purchases),
      avgCost: avgOf(purchases),
    };
  }, [allocRow?.description, allVouchers, allJournalLines]);

  const itemLastRateMap = useMemo(() => {
    const map = new Map<string, { lastSale: number; lastPurch: number }>();
    const voucherMap = new Map(allVouchers.map((v) => [v.id, v]));
    const sorted = [...allJournalLines];
    for (const line of sorted) {
      const key = (line.item_description || "").trim().toLowerCase();
      if (!key) continue;
      const v = voucherMap.get(line.voucher_id);
      if (!v) continue;
      const amt = Math.max(Number(line.credit) || 0, Number(line.debit) || 0);
      if (amt <= 0) continue;
      const cur = map.get(key) ?? { lastSale: 0, lastPurch: 0 };
      if (v.voucher_type === "SALES" && Number(line.credit) > 0 && cur.lastSale === 0) cur.lastSale = amt;
      if ((v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE") && Number(line.debit) > 0 && cur.lastPurch === 0) {
        cur.lastPurch = amt;
      }
      map.set(key, cur);
    }
    return map;
  }, [allVouchers, allJournalLines]);

  function getItemDisplayMetrics(it: InventoryItem) {
    const live = itemMetricsById[it.id];
    const fallback = itemLastRateMap.get(it.name.trim().toLowerCase());
    const primaryQty = Number(it.qty_on_hand || 0);
    const primaryUnit = sanitizeUnitLabel(it.unit) || "PCS";
    const altLabel = (live?.alt_unit_code_live && live.alt_unit_code_live !== primaryUnit
      ? sanitizeUnitLabel(live.alt_unit_code_live)
      : "") || getItemAltUnitLabel(it);
    let altQtyText = "";
    if (altLabel) {
      const liveAltQty = Number(live?.alt_qty_on_hand || 0);
      if (Math.abs(liveAltQty) > 0.0001) {
        altQtyText = `${liveAltQty.toLocaleString("en-IN", { maximumFractionDigits: 3 })} ${altLabel}`;
      } else {
        const stdFactor = getStandardUnitConversionFactor(primaryUnit, altLabel);
        const num = Number(it.conversion_numerator || 1) || 1;
        const den = Number(it.conversion_denominator || 1) || 1;
        if (stdFactor !== null && primaryQty !== 0) {
          altQtyText = `${(primaryQty * stdFactor).toLocaleString("en-IN", { maximumFractionDigits: 3 })} ${altLabel}`;
        } else if (num > 0 && den > 0 && num !== den && primaryQty !== 0) {
          altQtyText = `${((primaryQty * num) / den).toLocaleString("en-IN", { maximumFractionDigits: 3 })} ${altLabel}`;
        } else {
          altQtyText = `Alt: ${altLabel}`;
        }
      }
    }
    const avgSaleRate = Number(live?.avg_sale_rate || 0) || Number(live?.last_sale_rate || 0) || Number(fallback?.lastSale || 0);
    const lastSaleRate = Number(live?.last_sale_rate || 0) || Number(fallback?.lastSale || 0);
    const lastPurchPrice = Number(live?.last_purchase_price || 0) || Number(fallback?.lastPurch || 0);
    const lastPurchCost = Number(live?.last_purchase_cost || 0) || lastPurchPrice;
    const avgCost = Number(it.avg_cost || 0) || Number(live?.avg_purchase_rate || 0) || lastPurchCost;
    const gstRate = Number(it.gst_rate || 0);
    return {
      primaryQty,
      primaryUnit,
      altLabel,
      altQtyText,
      avgCost,
      avgSaleRate,
      lastSaleRate,
      lastPurchPrice,
      lastPurchCost,
      lastPurchDate: live?.last_purchase_date || live?.last_inward_date || "",
      gstRate,
    };
  }

  function filterAndRankStockItemsFuzzy(query: string): InventoryItem[] {
    const basePool = safeSearchInStockOnly
      ? inventoryItems.filter((it) => Number(it.qty_on_hand || 0) > 0)
      : inventoryItems;
    const trimmed = query.trim();
    if (!trimmed) return basePool;
    return filterAndRankFuzzyWithScores(
      basePool,
      trimmed,
      (it) => {
        const m = getItemDisplayMetrics(it);
        return [
          it.name,
          it.hsn_code,
          it.sku,
          `${m.gstRate}%`,
          String(m.gstRate),
          it.description,
          it.stock_group_name,
          m.primaryUnit,
          m.altLabel,
          m.avgCost > 0 ? m.avgCost.toFixed(2) : "",
          m.avgSaleRate > 0 ? m.avgSaleRate.toFixed(2) : "",
          m.lastPurchPrice > 0 ? m.lastPurchPrice.toFixed(2) : "",
          m.lastPurchCost > 0 ? m.lastPurchCost.toFixed(2) : "",
        ];
      },
      (it) => {
        const m = getItemDisplayMetrics(it);
        return [
          m.gstRate,
          m.avgCost,
          m.avgSaleRate,
          m.lastSaleRate,
          m.lastPurchPrice,
          m.lastPurchCost,
        ];
      }
    ).map((x) => x.item);
  }

  // Viewport-visible stock item enrichment: ensure any currently displayed ITEMS rows beyond index 150
  // (e.g. UTRAKS91 cached 1,206+ items when searching/filtering locally or toggling Safe >0 Qty)
  // always populate live Avg Price, Last Pur, Avg Cost, Pur Cost & Alt Unit Qty from Postgres.
  useEffect(() => {
    if (!tenantId || rightPanelMode !== "ITEMS" || inventoryItems.length === 0) return;
    const pool = safeSearchInStockOnly
      ? inventoryItems.filter((it) => Number(it.qty_on_hand || 0) > 0)
      : inventoryItems;
    const trimmed = activeItemQuery.trim().toLowerCase();
    const matched = trimmed
      ? pool.filter((it) => {
          const hay = `${it.name} ${it.sku} ${it.hsn_code} ${it.gst_rate} ${it.stock_group_name}`.toLowerCase();
          return trimmed.split(/\s+/).every((tok) => hay.includes(tok));
        })
      : pool;
    const missingIds = matched
      .slice(0, 80)
      .map((it) => it.id)
      .filter((id) => !enrichedAttemptedIdsRef.current.has(id));
    if (missingIds.length === 0) return;
    let cancelled = false;
    const entParam =
      selectedEntityId && selectedEntityId !== "ALL"
        ? `&entityId=${encodeURIComponent(selectedEntityId)}`
        : "";
    const timer = setTimeout(() => {
      for (const id of missingIds) enrichedAttemptedIdsRef.current.add(id);
      fetch(
        `/api/accounting/inventory?tenantId=${encodeURIComponent(tenantId)}${entParam}&limit=200&ids=${encodeURIComponent(missingIds.join(","))}`
      )
        .then((res) => (res.ok ? res.json() : null))
        .then((json) => {
          if (cancelled || !Array.isArray(json?.items)) return;
          const patch: Record<string, InventoryItemLiveMetrics> = {};
          for (const raw of json.items as Array<InventoryItem & InventoryItemLiveMetrics>) {
            patch[raw.id] = {
              avg_sale_rate: Number(raw.avg_sale_rate || 0),
              last_sale_rate: Number(raw.last_sale_rate || 0),
              avg_purchase_rate: Number(raw.avg_purchase_rate || 0),
              last_purchase_price: Number(raw.last_purchase_price || 0),
              last_purchase_date: String(raw.last_purchase_date || ""),
              last_purchase_cost: Number(raw.last_purchase_cost || 0),
              last_inward_date: String(raw.last_inward_date || ""),
              alt_qty_on_hand: Number(raw.alt_qty_on_hand || 0),
              alt_unit_code_live: String(raw.alt_unit_code_live || ""),
            };
          }
          setItemMetricsById((prev) => ({ ...prev, ...patch }));
        })
        .catch(() => {
          for (const id of missingIds) enrichedAttemptedIdsRef.current.delete(id);
        });
    }, 120);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [tenantId, selectedEntityId, rightPanelMode, activeItemQuery, safeSearchInStockOnly, inventoryItems]);

  function advanceToNextItemFromRow(currentId: string) {
    setConfigRowId(null);
    setAllocRowId(null);
    setRows((prev) => {
      const pruned = pruneExtraBlankRows(prev);
      const idx = pruned.findIndex((r) => r.id === currentId);
      if (idx >= 0 && idx < pruned.length - 1) {
        setActiveItemPickerRowId(pruned[idx + 1].id);
        return pruned;
      }
      // If a trailing blank row already exists anywhere, never append another blank row
      const existingBlank = pruned.find((r) => isBlankItemRow(r));
      if (existingBlank) {
        setActiveItemPickerRowId(existingBlank.id);
        return pruned;
      }
      const fresh = makeEmptyItemRow();
      setActiveItemPickerRowId(fresh.id);
      return [...pruned, fresh];
    });
  }

  return (
    <div className="space-y-4 text-slate-800">
      {/* Top Action Header Bar */}
      <div className="bg-white border border-slate-200 rounded-xl px-4 py-3 shadow-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          {(onStepBack || onCancelAlter) && (
            <button
              type="button"
              onClick={() => (onStepBack ? onStepBack() : onCancelAlter?.())}
              title="Step Back / Close Screen (Shortcut: Esc)"
              className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Back <kbd className="rounded bg-white px-1 text-[9px] font-mono border border-slate-200">Esc</kbd>
            </button>
          )}
          <h2 className="text-base font-bold text-slate-900">
            {alteringVoucher
              ? `Edit ${alteringVoucher.voucher_number}`
              : isJournal
                ? "Create Journal Voucher"
                : isStockJournal
                  ? "Stock Transfer"
                  : isSales
                    ? "Create Sales Invoice"
                    : "Create Purchase Bill"}
          </h2>

          {/* Company Selector Pill */}
          <div className="flex items-center gap-1.5 bg-slate-100 border border-slate-200 rounded-lg px-2.5 py-1 text-xs">
            <Building2 className="h-3.5 w-3.5 text-[#4c3cce]" />
            <select
              value={currentEntity?.id ?? ""}
              onChange={(e) => onSelectEntityId(e.target.value)}
              className="bg-transparent font-semibold text-slate-800 focus:outline-none"
            >
              {entities.map((ent) => (
                <option key={ent.id} value={ent.id}>
                  {ent.name} ({ent.company_code}) — {ent.is_gst_registered ? "GST" : "Non-GST"}
                </option>
              ))}
            </select>
          </div>
          {(() => {
            const st = resolveGstRegistrationStatusForDate(features, effectiveDate || postingDate);
            if (st === "SUSPENDED" || st === "CANCELLED") {
              return (
                <span className="rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1 text-[11px] font-bold text-rose-700">
                  GST {st} on {effectiveDate || postingDate} (ITC / Tax Blocked)
                </span>
              );
            }
            return null;
          })()}
          <span
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
              isGstActive
                ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                : "bg-amber-50 text-amber-700 border border-amber-200"
            }`}
          >
            {isGstActive ? "GST Enabled" : "Non-GST Business"}
          </span>

          <button
            type="button"
            onClick={() => setEnableImportExport((v) => !v)}
            className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
              isImportExportContext
                ? "border-amber-300 bg-amber-50 text-amber-900"
                : "border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100"
            }`}
            title="Enable Import/Export, Multi-Currency & Custom Duty with Date+Time"
          >
            Import / Export {isImportExportContext ? "ON" : "OFF"}
          </button>

          {(isImportExportContext || secondaryCurrencies.length > 0) && (
            <button
              type="button"
              onClick={() => {
                setEditPrimaryCurCode(primaryCurrency.code);
                setEditPrimaryCurSymbol(primaryCurrency.symbol);
                setEditPrimaryCurName(primaryCurrency.name);
                setShowCurrencyModal(true);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
              title="Primary & Secondary Currency Master"
            >
              <Coins className="h-3.5 w-3.5 text-[#4c3cce]" />
              {primaryCurrency.code} ({primaryCurrency.symbol})
              {secondaryCurrencies.length > 0 && ` + ${secondaryCurrencies.length}`}
            </button>
          )}

          {!isImportExportContext && secondaryCurrencies.length === 0 && (
            <button
              type="button"
              onClick={() => {
                setEditPrimaryCurCode(primaryCurrency.code);
                setEditPrimaryCurSymbol(primaryCurrency.symbol);
                setEditPrimaryCurName(primaryCurrency.name);
                setShowCurrencyModal(true);
              }}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-500 hover:text-[#4c3cce]"
              title="Currency Master"
            >
              <Coins className="h-3 w-3" /> {primaryCurrency.code}
            </button>
          )}
        </div>

        {/* Voucher Mode Switcher + PDF Format & Preview */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg bg-slate-100 p-0.5 border border-slate-200 text-xs">
            {(
              [
                ["SALES", "Sales"],
                ["PURCHASE", "Purchase"],
                ["JOURNAL", "Journal"],
                ["MANUFACTURING", "Stock Transfer"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => onSwitchVoucherType(id)}
                className={`px-2.5 py-1 rounded-md font-medium transition ${
                  voucherType === id
                    ? "bg-[#4c3cce] text-white shadow-sm"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => setShowMultiQueue((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold transition ${
              showMultiQueue || multiQueue.some((q) => q.status !== "DONE")
                ? "border-amber-400 bg-amber-100 text-amber-950 shadow-xs"
                : "border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100"
            }`}
            title="Upload multi-invoice PDFs, handwritten bill images, or Excel (.xlsx/.csv) into unified yellow verification queue"
          >
            <Upload className="h-3.5 w-3.5" />
            Batch Queue ({multiQueue.filter((q) => q.status !== "DONE").length})
          </button>

          {!isJournal && !isStockJournal && (
            <>
              <label
                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                  scanDocBusy
                    ? "border-amber-300 bg-amber-50 text-amber-800"
                    : "border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                }`}
                title="Upload PDF, Excel (.xlsx/.csv), or handwritten/printed bill photo(s) — auto-splits multi-invoice PDFs!"
              >
                <ScanLine className="h-3.5 w-3.5" />
                {scanDocBusy ? "Scanning..." : "Upload PDF / Img / Excel"}
                <input
                  type="file"
                  multiple
                  accept=".pdf,.png,.jpg,.jpeg,.webp,.xlsx,.xlsm,.xls,.csv,.tsv,.txt"
                  className="hidden"
                  disabled={scanDocBusy}
                  onChange={(e) => {
                    const list = Array.from(e.target.files ?? []);
                    if (list.length > 1) void handleMultiBatchUpload(list);
                    else if (list[0]) void handleScanBillUpload(list[0]);
                    e.currentTarget.value = "";
                  }}
                />
              </label>
              {!isSales && (
                <div className="inline-flex rounded-lg border border-slate-300 bg-slate-100 p-0.5 text-[11px] font-bold">
                  <button
                    type="button"
                    onClick={() => {
                      setServiceJvMode(false);
                      setServiceDetectionReason("");
                    }}
                    className={`rounded-md px-2.5 py-1 transition ${
                      !serviceJvMode ? "bg-white text-slate-900 shadow-xs" : "text-slate-600 hover:text-slate-900"
                    }`}
                    title="Post as Purchase Bill with Stock Movement"
                  >
                    Goods Purchase
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setServiceJvMode(true);
                      if (!serviceDetectionReason) {
                        setServiceDetectionReason("Service Bill JV mode — posts JOURNAL (no stock impact) with ITC & TDS");
                      }
                    }}
                    className={`rounded-md px-2.5 py-1 transition ${
                      serviceJvMode ? "bg-violet-700 text-white shadow-xs" : "text-slate-600 hover:text-slate-900"
                    }`}
                    title="Pass Service JV (JOURNAL, no stock impact) — GST ITC & PDF attachment still mapped!"
                  >
                    Service Bill (Pass JV)
                  </button>
                </div>
              )}
              <button
                type="button"
                onClick={() => setShowSheetImportModal(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                title="Import Container PDF Bundle (BOE + Invoice + Packing List + Folder) or Excel/CSV/E-Way JSON"
              >
                <FileSpreadsheet className="h-3.5 w-3.5" />
                Import Container PDF / BOE Sheet
              </button>
              <select
                value={invoiceFormat}
                onChange={(e) => setInvoiceFormat(e.target.value as InvoiceFormatId)}
                aria-label="Invoice PDF Theme"
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 max-w-[210px]"
              >
                {invoiceTemplateIndustries.map(([industry, list]) => (
                  <optgroup key={industry} label={`${industry} (${list.length})`}>
                    {list.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name} [{tpl.badge}]
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
              <button
                type="button"
                onClick={() => setShowFormatSigModal(true)}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold ${
                  sigDataUrl
                    ? "border-indigo-300 bg-indigo-50 text-[#4c3cce]"
                    : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                }`}
                title="Browse 45+ Industry Bill Templates, Design Custom Bill Format & Upload Signature"
              >
                <PenTool className="h-3.5 w-3.5" />
                {sigDataUrl ? "Bill Designer + Sig ✓" : "Bill Designer (45+)"}
              </button>
              <button
                type="button"
                onClick={() => setInvoiceUiMode((m) => (m === "VISUAL" ? "CLASSIC" : "VISUAL"))}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-bold transition ${
                  invoiceUiMode === "VISUAL"
                    ? "border-[#4c3cce] bg-[#4c3cce] text-white shadow-sm"
                    : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                }`}
                title="Toggle between Detailed Voucher Entry (Default) and Visual Invoice Preview"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {invoiceUiMode === "VISUAL" ? "← Switch to Detailed Entry" : "Visual Invoice Preview"}
              </button>
              <button
                type="button"
                onClick={() => setShowEwayPopup(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-amber-400 bg-amber-50 px-2.5 py-1.5 text-xs font-bold text-amber-950 hover:bg-amber-100"
                title="Open E-Way Bill Part-A & Part-B Popup (Dispatch From, Ship To, Vehicle No., Transporter ID & Verify)"
              >
                <Truck className="h-3.5 w-3.5" /> E-Way (Part-A/B)
              </button>
              <button
                type="button"
                onClick={() => setShowPackingModal(true)}
                className={`inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 text-xs font-bold transition ${
                  packingList.enabled
                    ? "border-emerald-400 bg-emerald-50 text-emerald-900"
                    : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
                }`}
                title="Optional Nested n × n × n Packing List (Carton → Packet → Pouch → Pcs)"
              >
                <Boxes className="h-3.5 w-3.5" />
                {packingList.enabled
                  ? `Packing ON (${packingList.entries.length})`
                  : "Packing List"}
              </button>
              <button
                type="button"
                onClick={() => setShowPreviewModal(true)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Eye className="h-3.5 w-3.5 text-[#4c3cce]" /> Preview
              </button>
              <label
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                title="Upload an Invoice PDF/PNG/JPG exported by MyAccount to auto-fill party & items via Smart QR (Zero OCR)"
              >
                <ScanLine className="h-3.5 w-3.5" /> Import Smart QR
                <input
                  type="file"
                  accept="application/pdf,image/png,image/jpeg,image/webp,text/plain"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void handleSmartQrFileUpload(f);
                    e.currentTarget.value = "";
                  }}
                />
              </label>
              <button
                type="button"
                onClick={handleDirectPdfDownload}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[#4c3cce]/30 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-[#4c3cce] hover:bg-indigo-100"
              >
                <FileDown className="h-3.5 w-3.5" /> Download PDF
              </button>
            </>
          )}
        </div>
      </div>

      {showMultiQueue && (
        <MultiInvoiceBatchQueue
          tenantId={tenantId}
          queue={multiQueue}
          busy={scanDocBusy}
          notes={multiQueueNotes}
          onUploadFiles={(files) => void handleMultiBatchUpload(files)}
          onUpdateItem={(id, patch) =>
            setMultiQueue((prev) =>
              prev.map((q) => (q.invoice.id === id ? { ...q, invoice: { ...q.invoice, ...patch } } : q))
            )
          }
          onRemoveItem={(id) => setMultiQueue((prev) => prev.filter((q) => q.invoice.id !== id))}
          onMarkDone={(id) =>
            setMultiQueue((prev) => prev.map((q) => (q.invoice.id === id ? { ...q, status: "DONE" } : q)))
          }
          onOpenInStudio={(entry) => {
            applyParsedInvoiceToStudio(entry.invoice, entry.sourceFile);
            setMultiQueue((prev) =>
              prev.map((q) => (q.invoice.id === entry.invoice.id ? { ...q, status: "OPENED" } : q))
            );
          }}
          onClearQueue={() => {
            setMultiQueue([]);
            setMultiQueueNotes([]);
          }}
          onClose={() => setShowMultiQueue(false)}
        />
      )}

      {!isSales && serviceJvMode && (
        <div className="bg-violet-50 border border-violet-300 rounded-lg px-4 py-2.5 space-y-2 text-xs text-violet-950">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-violet-700 px-2 py-0.5 text-[10px] font-bold text-white uppercase tracking-wide">
                Service JV Mode
              </span>
              <span className="font-semibold">
                {serviceDetectionReason || "This bill will be posted as a JOURNAL voucher (Service Bill JV) with zero stock movement."}
              </span>
              <span className="text-[11px] text-violet-700">
                (Dr Service Expense + Dr Input GST · Cr Vendor + Cr TDS · PDF Auto-Mapped)
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setServiceJvMode(false);
                setServiceDetectionReason("");
                setServiceFromDate("");
                setServiceToDate("");
              }}
              className="text-violet-700 hover:text-violet-950 font-semibold underline"
            >
              Switch to Goods Purchase
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-violet-200/80 text-[11px]">
            <span className="font-semibold text-violet-900">Service Duration (Optional — Matching Concept):</span>
            <input
              type="date"
              value={serviceFromDate}
              onChange={(e) => setServiceFromDate(e.target.value)}
              className="rounded border border-violet-300 bg-white px-2 py-0.5 font-mono text-[11px]"
              title="Service period start date"
            />
            <span className="text-violet-700">to</span>
            <input
              type="date"
              value={serviceToDate}
              onChange={(e) => setServiceToDate(e.target.value)}
              className="rounded border border-violet-300 bg-white px-2 py-0.5 font-mono text-[11px]"
              title="Service period end date"
            />
            {(serviceFromDate || serviceToDate) && (
              <button
                type="button"
                onClick={() => {
                  setServiceFromDate("");
                  setServiceToDate("");
                }}
                className="text-violet-700 hover:text-violet-950 underline"
              >
                Clear
              </button>
            )}
            {serviceFromDate && serviceToDate && (() => {
              const split = computePrepaidExpenseSplit({
                serviceFromDate,
                serviceToDate,
                taxableAmount: computed.goodsTaxableTotal + computed.additionalChargesNet,
                currentFyEnd: currentEntity?.financial_year_end || undefined,
                postingDate,
              });
              if (!split.valid) return null;
              return (
                <span className={`rounded px-2 py-0.5 font-medium ${split.needsSplit ? "bg-amber-100 text-amber-950 border border-amber-300" : "bg-emerald-100 text-emerald-900 border border-emerald-300"}`}>
                  {split.summary}
                </span>
              );
            })()}
          </div>
        </div>
      )}

      {scanDocResult && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg px-4 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-emerald-900">
          <div className="flex flex-wrap items-center gap-2">
            <ScanLine className="h-4 w-4 text-emerald-700" />
            <span className="font-bold">AI/OCR Bill Scan:</span>
            <span>{scanDocResult.fileName}</span>
            {scanDocResult.billKind === "SERVICE_BILL" && (
              <span className="rounded bg-violet-700 px-2 py-0.5 text-[10px] font-bold text-white">
                SERVICE BILL → JV
              </span>
            )}
            <span className="rounded bg-white px-2 py-0.5 font-mono text-[10px] border border-emerald-200">
              {scanDocResult.parserMode}
            </span>
            <span className="rounded bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold">
              {scanDocResult.detectedFormat} • {scanDocResult.itemsCount} item(s) mapped
            </span>
            <span className="rounded bg-indigo-100 border border-indigo-200 px-2 py-0.5 text-[10px] font-bold text-[#4c3cce]">
              PDF staged → Auto-saves &amp; maps to entry on Save ({attachDestination.replace("_", " ")})
            </span>
            {scanDocResult.visionNote && <span className="text-[11px] text-emerald-800">{scanDocResult.visionNote}</span>}
          </div>
          {scanDocResult.auditIssues && scanDocResult.auditIssues.length > 0 && (
            <div className="w-full flex flex-wrap gap-1.5 pt-1">
              {scanDocResult.auditIssues.map((iss) => (
                <span
                  key={`${iss.code}-${iss.message}`}
                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-semibold border ${
                    iss.severity === "ERROR"
                      ? "bg-rose-100 text-rose-800 border-rose-300"
                      : iss.severity === "WARN"
                        ? "bg-amber-100 text-amber-900 border-amber-300"
                        : "bg-sky-50 text-sky-800 border-sky-200"
                  }`}
                >
                  {iss.severity}: {iss.message}
                </span>
              ))}
            </div>
          )}
          <div className="flex items-center gap-2">
            <select
              value={attachDestination}
              onChange={(e) => setAttachDestination(e.target.value as typeof attachDestination)}
              aria-label="Bill attachment storage destination"
              className="rounded border border-emerald-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-emerald-900"
            >
              <option value="VPS_SERVER">VPS Server</option>
              <option value="GOOGLE_DRIVE">Google Drive</option>
              <option value="ONEDRIVE">OneDrive</option>
              <option value="DROPBOX">Dropbox</option>
            </select>
            <button
              type="button"
              onClick={() => {
                setContainerStagedFiles((prev) => prev.filter((pf) => pf.name !== scanDocResult.fileName));
                setScanDocResult(null);
              }}
              className="text-emerald-700 hover:text-emerald-950 font-semibold"
            >
              Dismiss
            </button>
          </div>
        </div>
      )}

      {alteringVoucher && (
        <div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <span>
              Editing voucher <strong>{alteringVoucher.voucher_number}</strong>. Click Save to update books.
            </span>
            {(savedInvoice?.eway_bill_no || alteringVoucher.eway_bill_no) && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-amber-400 bg-white px-2 py-0.5 font-mono text-[10.5px] font-bold text-amber-950">
                EWB: {savedInvoice?.eway_bill_no || alteringVoucher.eway_bill_no}
                <button
                  type="button"
                  onClick={() => void navigator.clipboard?.writeText(savedInvoice?.eway_bill_no || alteringVoucher.eway_bill_no || "")}
                  className="text-[#4c3cce] hover:underline font-sans text-[10px]"
                >
                  Copy
                </button>
              </span>
            )}
            {(savedInvoice?.irn_no || (alteringVoucher as { irn_no?: string }).irn_no) && (
              <span className="inline-flex items-center gap-1.5 rounded-md border border-emerald-400 bg-emerald-50 px-2 py-0.5 font-mono text-[10.5px] font-bold text-emerald-900">
                IRN: {(savedInvoice?.irn_no || (alteringVoucher as { irn_no?: string }).irn_no || "").slice(0, 16)}…
                <button
                  type="button"
                  onClick={() =>
                    void navigator.clipboard?.writeText(
                      savedInvoice?.irn_no || (alteringVoucher as { irn_no?: string }).irn_no || ""
                    )
                  }
                  className="text-emerald-800 hover:underline font-sans text-[10px]"
                >
                  Copy
                </button>
              </span>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {isGstActive && (
              <button
                type="button"
                onClick={() => setShowEwayPopup(true)}
                className="rounded border border-amber-400 bg-white px-2.5 py-1 text-[10.5px] font-bold text-amber-950 hover:bg-amber-100"
              >
                {savedInvoice?.eway_bill_no || alteringVoucher.eway_bill_no ? "View / Manage EWB" : "+ E-Way Bill"}
              </button>
            )}
            {isGstActive && (savedInvoice?.eway_bill_no || alteringVoucher.eway_bill_no) && (
              <button
                type="button"
                onClick={() => handleDirectEwayPdfDownload("nic_portal")}
                className="rounded border border-emerald-400 bg-emerald-50 px-2.5 py-1 text-[10.5px] font-bold text-emerald-900 hover:bg-emerald-100"
              >
                E-Way PDF
              </button>
            )}
            <button type="button" onClick={() => onCancelAlter?.()} className="font-semibold underline">
              Cancel Edit
            </button>
          </div>
        </div>
      )}

      {/* PERSISTENT TWO-COLUMN VOUCHER STUDIO: FORM LEFT + STICKY VIEWPORT-FITTED TALLY RIGHT PANEL */}
      <div
        className={`grid grid-cols-1 gap-4 items-start relative ${
          !isJournal && !isStockJournal && invoiceUiMode === "VISUAL"
            ? ""
            : "xl:grid-cols-[minmax(0,1fr)_360px] 2xl:grid-cols-[minmax(0,1fr)_410px] xl:min-h-[calc(100dvh-132px)]"
        }`}
      >
        <div
          ref={!isJournal && !isStockJournal ? invoiceFormRef : undefined}
          onKeyDown={!isJournal && !isStockJournal ? handleTallyFormEnterNav : undefined}
          className="min-w-0 overflow-x-clip space-y-4"
        >
      {/* JOURNAL VOUCHER CLEAN MODE */}
      {isJournal ? (
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
            <div className="flex items-center gap-3">
              <div>
                <label className="block text-[11px] font-medium text-slate-500">Voucher Date</label>
                <input
                  type="date"
                  value={postingDate}
                  onChange={(e) => setPostingDate(e.target.value)}
                  className="mt-0.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium"
                />
              </div>
              <div>
                <label className="block text-[11px] font-medium text-slate-500">Reference No.</label>
                <input
                  value={referenceNo}
                  onChange={(e) => setReferenceNo(e.target.value)}
                  placeholder="Optional ref..."
                  className="mt-0.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs"
                />
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => {
                    setJvMode("NON_GST");
                    setJvGstApplied(null);
                  }}
                  className={`rounded-md px-2.5 py-1 transition ${
                    jvMode === "NON_GST" ? "bg-slate-800 text-white shadow-sm" : "text-slate-600 hover:bg-white"
                  }`}
                >
                  Non-GST Journal
                </button>
                <button
                  type="button"
                  onClick={() => openJvGstConfig("ITC_CLAIM")}
                  className={`rounded-md px-2.5 py-1 transition ${
                    jvMode === "GST" &&
                    !jvGstApplied?.isImport &&
                    jvGstApplied?.spec.id !== "TDS_GST_SERVICE" &&
                    jvGstApplied?.spec.id !== "PURCHASE_TAX_INVOICE" &&
                    jvGstApplied?.spec.id !== "SALES_TAX_INVOICE"
                      ? "bg-[#4c3cce] text-white shadow-sm"
                      : "text-[#4c3cce] hover:bg-indigo-50"
                  }`}
                >
                  GST Journal
                </button>
                <button
                  type="button"
                  onClick={() => openJvGstConfig("TDS_GST_SERVICE")}
                  className={`rounded-md px-2.5 py-1 transition ${
                    jvMode === "GST" && jvGstApplied?.spec.id === "TDS_GST_SERVICE"
                      ? "bg-sky-700 text-white shadow-sm"
                      : "text-sky-800 hover:bg-sky-50"
                  }`}
                >
                  Service Bill (GST)
                </button>
                <button
                  type="button"
                  onClick={() => openJvGstConfig("PURCHASE_TAX_INVOICE")}
                  className={`rounded-md px-2.5 py-1 transition ${
                    jvMode === "GST" &&
                    (jvGstApplied?.spec.id === "PURCHASE_TAX_INVOICE" || jvGstApplied?.spec.id === "SALES_TAX_INVOICE")
                      ? "bg-emerald-600 text-white shadow-sm"
                      : "text-emerald-700 hover:bg-emerald-50"
                  }`}
                >
                  Tax Invoice
                </button>
                <button
                  type="button"
                  onClick={() => openJvGstConfig("IMPORT_IGST_ADJ")}
                  className={`rounded-md px-2.5 py-1 transition ${
                    jvMode === "GST" && jvGstApplied?.isImport
                      ? "bg-amber-500 text-white shadow-sm"
                      : "text-amber-700 hover:bg-amber-50"
                  }`}
                >
                  Import (IMPG)
                </button>
              </div>
              {jvMode === "GST" && (
                <button
                  type="button"
                  onClick={() => openJvGstConfig()}
                  className="inline-flex items-center gap-1 rounded-lg border border-[#4c3cce] bg-indigo-50 px-2.5 py-1.5 text-xs font-semibold text-[#4c3cce] hover:bg-indigo-100"
                >
                  <Settings2 className="h-3.5 w-3.5" />
                  GST Config
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  setEditingAccountId(null);
                  setNewLedgerName("");
                  setNewLedgerGroup("EXPENSE");
                  setShowNewLedgerModal("JV");
                }}
                className="rounded-lg border border-[#4c3cce]/30 bg-indigo-50 px-3 py-1.5 text-xs font-semibold text-[#4c3cce] hover:bg-indigo-100"
              >
                + Create Ledger
              </button>
            </div>
          </div>

          {/* Journal Party Configuration Bar (Non-GST & GST Journals) */}
          {(() => {
            const jvQ = partyName.trim().toLowerCase();
            const jvPartyMatches = parties
              .filter(
                (p) =>
                  !jvQ ||
                  p.name.toLowerCase().includes(jvQ) ||
                  (p.party_code || "").toLowerCase().includes(jvQ) ||
                  (p.gstin || "").toLowerCase().includes(jvQ) ||
                  (p.pan || "").toLowerCase().includes(jvQ) ||
                  (p.state || "").toLowerCase().includes(jvQ)
              )
              .slice(0, 10);
            const activePartyLedgerId =
              jvGstConfig?.partyLedgerId ||
              (partyName.trim()
                ? matchPartyLedgerAccountId(accounts, partyName, { preferredRole: "ANY" })
                : "");
            return (
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2.5 flex flex-wrap items-center gap-2.5 text-xs">
                <div className="relative flex-1 min-w-[230px]">
                  <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                    Journal Party Configuration <span className="font-normal">({parties.length} in Master • Optional for internal JVs)</span>
                  </label>
                  <input
                    value={partyName}
                    onFocus={() => {
                      setJvPartyDropdownOpen(true);
                      setJvPartyHighlightIdx(0);
                    }}
                    onBlur={() => setTimeout(() => setJvPartyDropdownOpen(false), 180)}
                    onChange={(e) => {
                      const val = e.target.value;
                      setPartyName(val);
                      setPartyQuery(val);
                      setSelectedPartyId("");
                      setJvPartyDropdownOpen(true);
                      setJvPartyHighlightIdx(0);
                      setJvGstConfig((prev) => (prev ? { ...prev, partyName: val, partyId: "" } : prev));
                    }}
                    onKeyDown={(e) => {
                      if (!jvPartyDropdownOpen || jvPartyMatches.length === 0) return;
                      if (e.key === "ArrowDown") {
                        e.preventDefault();
                        setJvPartyHighlightIdx((i) => (i + 1) % jvPartyMatches.length);
                      } else if (e.key === "ArrowUp") {
                        e.preventDefault();
                        setJvPartyHighlightIdx((i) => (i - 1 + jvPartyMatches.length) % jvPartyMatches.length);
                      } else if (e.key === "Enter") {
                        const hit = jvPartyMatches[Math.min(jvPartyHighlightIdx, jvPartyMatches.length - 1)];
                        if (hit) {
                          e.preventDefault();
                          selectExistingParty(hit, false);
                          setJvGstConfig((prev) =>
                            prev
                              ? applyPartyToGstConfig({
                                  config: prev,
                                  party: hit,
                                  accounts,
                                  entityGstin: currentEntity?.gstin,
                                  entityState: currentEntity?.state_code ? getGstStateName(currentEntity.state_code) : null,
                                })
                              : prev
                          );
                          setJvPartyDropdownOpen(false);
                        }
                      } else if (e.key === "Escape") {
                        setJvPartyDropdownOpen(false);
                      }
                    }}
                    placeholder="Search Party Master (Name / GSTIN / PAN / State)..."
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium"
                  />
                  {jvPartyDropdownOpen && jvPartyMatches.length > 0 && (
                    <div className="absolute z-40 mt-1 w-full rounded-xl border border-slate-200 bg-white shadow-xl max-h-56 overflow-y-auto">
                      {jvPartyMatches.map((p, idx) => {
                        const pReg = normalizePartyRegType(p.gst_registration_type, p.gstin, p.country_of_residence);
                        const isHi = idx === Math.min(jvPartyHighlightIdx, jvPartyMatches.length - 1);
                        return (
                          <div
                            key={p.id}
                            role="option"
                            aria-selected={isHi}
                            onMouseDown={(e) => {
                              e.preventDefault();
                              selectExistingParty(p, false);
                              setJvGstConfig((prev) =>
                                prev
                                  ? applyPartyToGstConfig({
                                      config: prev,
                                      party: p,
                                      accounts,
                                      entityGstin: currentEntity?.gstin,
                                      entityState: currentEntity?.state_code ? getGstStateName(currentEntity.state_code) : null,
                                    })
                                  : prev
                              );
                              setJvPartyDropdownOpen(false);
                            }}
                            className={`w-full px-3 py-1.5 text-left border-b border-slate-100 last:border-b-0 cursor-pointer flex items-center justify-between gap-2 ${
                              isHi ? "bg-indigo-50" : "hover:bg-slate-50"
                            }`}
                          >
                            <div className="min-w-0 flex-1">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-slate-900 truncate">{p.name}</span>
                                <span className="shrink-0 rounded bg-slate-100 px-1.5 py-0.5 text-[9px] font-bold text-slate-700">
                                  {pReg}
                                </span>
                              </div>
                              <div className="text-[10px] text-slate-500 font-mono">
                                {p.gstin ? `GSTIN: ${p.gstin}` : "No GSTIN"}
                                {p.pan ? ` • PAN: ${p.pan}` : ""}
                                {p.state ? ` • ${p.state}` : ""}
                              </div>
                            </div>
                            <button
                              type="button"
                              onMouseDown={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                if (onViewPartyLedger) {
                                  const lid = matchPartyLedgerAccountId(accounts, p.name, {
                                    partyCode: p.party_code,
                                    tallyOriginalName: p.tally_original_name,
                                    preferredRole: "ANY",
                                  });
                                  onViewPartyLedger(p.name, lid || undefined);
                                } else {
                                  setEntityHistoryModal({ kind: "PARTY", name: p.name });
                                }
                              }}
                              title={`See Party Ledger: ${p.name}`}
                              className="shrink-0 inline-flex items-center gap-1 rounded border border-emerald-200 bg-emerald-50 px-1.5 py-1 text-[10px] font-semibold text-emerald-800 hover:bg-emerald-100"
                            >
                              <Eye className="h-3 w-3" />
                              Ledger
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pt-3.5">
                  {partyName.trim() && (
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                        isGstinApplicableForRegType(partyRegType)
                          ? "bg-emerald-100 text-emerald-800"
                          : partyRegType === "Overseas"
                            ? "bg-amber-100 text-amber-900"
                            : "bg-slate-200 text-slate-700"
                      }`}
                    >
                      {partyRegType}
                      {isGstinApplicableForRegType(partyRegType) && partyGstin ? ` • ${partyGstin}` : ""}
                      {buyerState ? ` • ${buyerState}` : ""}
                    </span>
                  )}
                  {(partyName.trim() || activePartyLedgerId) && (
                    <button
                      type="button"
                      onClick={() => {
                        const trimmedParty = partyName.trim();
                        if (onViewPartyLedger) {
                          const accName = activePartyLedgerId
                            ? accounts.find((a) => a.id === activePartyLedgerId)?.name || ""
                            : "";
                          onViewPartyLedger(trimmedParty || accName, activePartyLedgerId || undefined);
                        } else if (trimmedParty) {
                          setEntityHistoryModal({ kind: "PARTY", name: trimmedParty });
                        } else if (onViewLedger && activePartyLedgerId) {
                          const acc = accounts.find((a) => a.id === activePartyLedgerId);
                          if (acc) onViewLedger(acc.id, acc.name);
                        }
                      }}
                      title="Open Party Ledger Statement (All Vouchers & GL Lines)"
                      className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-[10px] font-bold text-emerald-800 hover:bg-emerald-100"
                    >
                      <Eye className="h-3 w-3" />
                      View Party Ledger
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => openJvGstConfig()}
                    className="inline-flex items-center gap-1 rounded-lg border border-[#4c3cce]/40 bg-white px-2.5 py-1 text-[10px] font-semibold text-[#4c3cce] hover:bg-indigo-50"
                  >
                    <Settings2 className="h-3 w-3" />
                    Configure Party / GST
                  </button>
                  {partyName.trim() && (
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedPartyId("");
                        setPartyName("");
                        setPartyQuery("");
                        setPartyGstin("");
                        setPartyPan("");
                        setJvGstConfig((prev) =>
                          prev ? { ...prev, partyId: "", partyName: "", partyGstin: "", partyPan: "" } : prev
                        );
                      }}
                      className="text-[10px] font-semibold text-slate-500 hover:text-rose-600 px-1"
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Journal PDF / Attachment Self-Learning & Validator */}
          <div className="rounded-lg border border-indigo-200/80 bg-indigo-50/40 px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2 min-w-0">
              <label className="inline-flex items-center gap-1.5 rounded-lg border border-indigo-300 bg-white px-2.5 py-1 font-semibold text-[#4c3cce] cursor-pointer hover:bg-indigo-50 shrink-0">
                <span>📎 Attach PDF / Bill (Auto-Learn)</span>
                <input
                  type="file"
                  accept=".pdf,.jpg,.jpeg,.png,.webp,.xlsx,.csv"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setJvAttachFile(f);
                    if (f) {
                      setContainerStagedFiles((prev) => [...prev, f]);
                      void checkJournalAttachmentMl(f);
                    }
                  }}
                />
              </label>
              {jvAttachFile && (
                <span className="font-mono text-[10px] text-slate-700 truncate max-w-[200px]">
                  {jvAttachFile.name}
                </span>
              )}
              <button
                type="button"
                disabled={jvAttachBusy}
                onClick={() => void checkJournalAttachmentMl(jvAttachFile)}
                className="rounded border border-slate-300 bg-white px-2 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-50"
              >
                {jvAttachBusy ? "Checking..." : "Validate vs Learned PDFs"}
              </button>
            </div>
            {jvAttachHint && (
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span
                  className={`rounded-full px-2 py-0.5 font-bold ${
                    jvAttachHint.status === "MATCH"
                      ? "bg-emerald-100 text-emerald-800"
                      : jvAttachHint.status === "MISMATCH"
                        ? "bg-rose-100 text-rose-800"
                        : jvAttachHint.status === "HINT"
                          ? "bg-amber-100 text-amber-900"
                          : "bg-slate-200 text-slate-700"
                  }`}
                >
                  {jvAttachHint.headline}
                </span>
                {jvAttachHint.pattern?.lineTemplate && jvAttachHint.pattern.lineTemplate.length >= 2 && (
                  <button
                    type="button"
                    onClick={() => {
                      const tpl = jvAttachHint.pattern?.lineTemplate ?? [];
                      const baseTotal = jvTotals.dr > 0 ? jvTotals.dr : 1000;
                      setJvRows(
                        tpl.map((tl, idx) => {
                          const hitAcc = accounts.find(
                            (a) => a.name.toLowerCase() === tl.ledgerName.toLowerCase()
                          );
                          return {
                            id: `ml_jv_${Date.now()}_${idx}`,
                            side: tl.side,
                            accountId: hitAcc?.id || accounts[0]?.id || "",
                            amount: String(Math.round(baseTotal * tl.ratioOfTotal * 100) / 100),
                            refNote: `Learned from PDF pattern (${jvAttachHint.pattern?.partyName || ""})`,
                            hsnCode: tl.hsnCode || "",
                            gstRate: tl.gstRate || 0,
                          };
                        })
                      );
                      onStatus("Applied learned Journal PDF entry template! Review amounts & click Save.");
                    }}
                    className="rounded bg-[#4c3cce] px-2 py-0.5 text-[10px] font-semibold text-white hover:bg-[#3f31b8]"
                  >
                    Apply Learned Entry
                  </button>
                )}
              </div>
            )}
            {jvAttachHint?.issues && jvAttachHint.issues.length > 0 && (
              <div className="w-full text-[10px] text-rose-800 space-y-0.5 pl-1">
                {jvAttachHint.issues.map((iss, idx) => (
                  <div key={idx}>• {iss}</div>
                ))}
              </div>
            )}
          </div>

          {jvMode === "GST" && jvGstApplied && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-indigo-200 bg-indigo-50/60 px-3 py-2 text-[11px] text-slate-800">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`rounded-full px-2 py-0.5 font-bold ${jvGstApplied.isImport ? "bg-amber-200 text-amber-950" : "bg-[#4c3cce] text-white"}`}>
                  {jvGstApplied.spec.shortLabel}
                </span>
                {jvGstConfig?.partyName && (
                  <span>Party: <strong>{jvGstConfig.partyName}</strong> ({jvGstApplied.gstRegistrationType})</span>
                )}
                <span>HSN/SAC: <strong className="font-mono">{jvGstConfig?.hsnSac || "—"}</strong></span>
                <span>Rate: <strong>{jvGstApplied.gstRate}%</strong></span>
                <span>Taxable: <strong>₹{formatInr(jvGstApplied.taxableAmount)}</strong></span>
                {jvGstApplied.effectiveSupplyMode === "INTRA" ? (
                  <span>CGST: <strong>₹{formatInr(jvGstApplied.cgstAmount)}</strong> • SGST: <strong>₹{formatInr(jvGstApplied.sgstAmount)}</strong></span>
                ) : (
                  <span>IGST: <strong>₹{formatInr(jvGstApplied.igstAmount)}</strong></span>
                )}
                {jvGstApplied.isImport && jvGstConfig?.billOfEntryNo && (
                  <span>BOE: <strong className="font-mono">{jvGstConfig.billOfEntryNo}</strong>{jvGstConfig.portCode ? ` (${jvGstConfig.portCode})` : ""}</span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => openJvGstConfig()}
                  className="font-semibold text-[#4c3cce] hover:underline"
                >
                  Edit Popup
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setJvGstApplied(null);
                    setJvMode("NON_GST");
                  }}
                  className="font-semibold text-rose-600 hover:underline"
                >
                  Clear GST
                </button>
              </div>
            </div>
          )}

          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="bg-slate-50 text-left text-xs font-semibold text-slate-500 border-b border-slate-200">
                  <th className="py-2.5 px-3 w-24">Dr / Cr</th>
                  <th className="py-2.5 px-3">Ledger Account</th>
                  <th className="py-2.5 px-3 text-right w-40">Debit (₹)</th>
                  <th className="py-2.5 px-3 text-right w-40">Credit (₹)</th>
                  <th className="py-2.5 px-3 w-12"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {jvRows.map((jr) => (
                  <tr key={jr.id}>
                    <td className="py-2 px-3">
                      <select
                        value={jr.side}
                        onChange={(e) =>
                          setJvRows((prev) =>
                            prev.map((x) => (x.id === jr.id ? { ...x, side: e.target.value as "Dr" | "Cr" } : x))
                          )
                        }
                        className="w-full rounded-lg border border-slate-200 px-2 py-1.5 text-xs font-bold"
                      >
                        <option value="Dr">Dr</option>
                        <option value="Cr">Cr</option>
                      </select>
                    </td>
                    <td className="py-2 px-3">
                      <div className="flex items-center gap-1.5">
                        <select
                          value={jr.accountId || accounts[0]?.id}
                          onChange={(e) =>
                            setJvRows((prev) =>
                              prev.map((x) => (x.id === jr.id ? { ...x, accountId: e.target.value } : x))
                            )
                          }
                          className="flex-1 min-w-0 rounded-lg border border-slate-200 px-3 py-1.5 text-sm font-medium text-slate-800"
                        >
                          {accounts.map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.name} ({a.gl_code})
                            </option>
                          ))}
                        </select>
                        {onViewLedger && (
                          <button
                            type="button"
                            onClick={() => {
                              const targetId = jr.accountId || accounts[0]?.id;
                              const acc = accounts.find((a) => a.id === targetId);
                              if (acc) onViewLedger(acc.id, acc.name);
                            }}
                            title="See Ledger Statement"
                            className="shrink-0 inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2 py-1.5 text-[11px] font-semibold text-[#4c3cce] hover:bg-indigo-100"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            <span className="hidden xl:inline">Ledger</span>
                          </button>
                        )}
                      </div>
                      {(jr.hsnCode || (jr.gstRate ?? 0) > 0) && (
                        <div className="mt-0.5 text-[10px] font-mono text-indigo-700">
                          {jr.hsnCode ? `HSN/SAC: ${jr.hsnCode}` : ""}
                          {jr.hsnCode && (jr.gstRate ?? 0) > 0 ? " • " : ""}
                          {(jr.gstRate ?? 0) > 0 ? `GST: ${jr.gstRate}%` : ""}
                          {jr.isRcm ? " • RCM" : ""}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-3 text-right">
                      {jr.side === "Dr" ? (
                        <input
                          type="number"
                          step="0.01"
                          value={jr.amount}
                          onChange={(e) =>
                            setJvRows((prev) =>
                              prev.map((x) => (x.id === jr.id ? { ...x, amount: e.target.value } : x))
                            )
                          }
                          className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-right font-mono text-sm"
                        />
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-right">
                      {jr.side === "Cr" ? (
                        <input
                          type="number"
                          step="0.01"
                          value={jr.amount}
                          onChange={(e) =>
                            setJvRows((prev) =>
                              prev.map((x) => (x.id === jr.id ? { ...x, amount: e.target.value } : x))
                            )
                          }
                          className="w-full rounded-lg border border-slate-200 px-3 py-1.5 text-right font-mono text-sm"
                        />
                      ) : (
                        <span className="text-slate-300">—</span>
                      )}
                    </td>
                    <td className="py-2 px-3 text-center">
                      {jvRows.length > 2 && (
                        <button
                          type="button"
                          onClick={() => setJvRows((prev) => prev.filter((x) => x.id !== jr.id))}
                          className="text-slate-400 hover:text-rose-600"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() =>
                setJvRows((prev) => [
                  ...prev,
                  { id: `jv_${Date.now()}`, side: "Dr", accountId: accounts[0]?.id ?? "", amount: "0", refNote: "" },
                ])
              }
              className="rounded-lg border border-dashed border-[#4c3cce] px-3 py-1.5 text-xs font-semibold text-[#4c3cce] hover:bg-indigo-50"
            >
              + Add Dr/Cr Row
            </button>
            <div className="flex items-center gap-6 text-sm font-bold">
              <span>Debit: ₹{formatInr(jvTotals.dr)}</span>
              <span>Credit: ₹{formatInr(jvTotals.cr)}</span>
              <span className={jvTotals.balanced ? "text-emerald-600" : "text-rose-600"}>
                {jvTotals.balanced ? "Balanced" : "Unbalanced"}
              </span>
            </div>
          </div>

          <input
            value={narration}
            onChange={(e) => setNarration(e.target.value)}
            placeholder="Journal narration / notes..."
            className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
          />

          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-violet-200 bg-violet-50/60 px-3 py-2 text-[11px] text-violet-950">
            <span className="font-semibold text-violet-900">Service Duration (Optional — Matching Concept / Prepaid):</span>
            <input
              type="date"
              value={serviceFromDate}
              onChange={(e) => setServiceFromDate(e.target.value)}
              className="rounded border border-violet-300 bg-white px-2 py-0.5 font-mono text-[11px]"
              title="Service period start date"
            />
            <span className="text-violet-700">to</span>
            <input
              type="date"
              value={serviceToDate}
              onChange={(e) => setServiceToDate(e.target.value)}
              className="rounded border border-violet-300 bg-white px-2 py-0.5 font-mono text-[11px]"
              title="Service period end date"
            />
            {(serviceFromDate || serviceToDate) && (
              <button
                type="button"
                onClick={() => {
                  setServiceFromDate("");
                  setServiceToDate("");
                }}
                className="text-violet-700 hover:text-violet-950 underline"
              >
                Clear
              </button>
            )}
            {serviceFromDate && serviceToDate && (() => {
              const split = computePrepaidExpenseSplit({
                serviceFromDate,
                serviceToDate,
                taxableAmount: jvGstApplied?.taxableAmount || jvTotals.dr,
                currentFyEnd: currentEntity?.financial_year_end || undefined,
                postingDate,
              });
              if (!split.valid) return null;
              return (
                <span className={`rounded px-2 py-0.5 font-medium ${split.needsSplit ? "bg-amber-100 text-amber-950 border border-amber-300" : "bg-emerald-100 text-emerald-900 border border-emerald-300"}`}>
                  {split.summary}
                </span>
              );
            })()}
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={busy}
              onClick={() => handleSaveInvoice(false)}
              className="rounded-lg bg-[#4c3cce] px-5 py-2 text-sm font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
            >
              {busy ? "Saving..." : jvMode === "GST" ? "Save GST Journal Voucher" : "Save Journal Voucher"}
            </button>
          </div>

          {jvGstConfig && (
            <GstJournalPaymentConfigModal
              open={jvGstModalOpen}
              mode="JOURNAL"
              config={jvGstConfig}
              accounts={accounts}
              parties={parties}
              tenantId={tenantId}
              entityId={currentEntity?.id}
              entityName={currentEntity?.name}
              entityGstin={currentEntity?.gstin}
              entityState={currentEntity?.state_code ? getGstStateName(currentEntity.state_code) : null}
              isGstRegistered={isGstActive}
              onChange={setJvGstConfig}
              onClose={() => setJvGstModalOpen(false)}
              onViewLedger={onViewLedger}
              onViewPartyLedger={onViewPartyLedger}
              onReloadWorkspace={onReloadWorkspace}
              onApply={(cfg, comp) => {
                setJvGstConfig(cfg);
                setJvGstApplied(comp);
                setJvMode("GST");
                setSelectedPartyId(cfg.partyId || "");
                setPartyName(cfg.partyName || "");
                setPartyQuery(cfg.partyName || "");
                setPartyRegType(comp.gstRegistrationType);
                setPartyGstin(isGstinApplicableForRegType(comp.gstRegistrationType) ? cfg.partyGstin || "" : "");
                setPartyPan(cfg.partyPan || comp.partyPan || "");
                if (cfg.partyState) setBuyerState(cfg.partyState);
                else if (cfg.placeOfSupply && cfg.placeOfSupply !== "Outside India (Import)") {
                  setBuyerState(cfg.placeOfSupply);
                }
                if (cfg.partyAddress) setBuyerAddress(cfg.partyAddress);
                if (cfg.partyPincode) setPartyPincode(cfg.partyPincode);
                if (cfg.paymentTermsDays) setPaymentTermsDays(cfg.paymentTermsDays);
                if (cfg.referenceNo) setReferenceNo(cfg.referenceNo);
                if (!narration.trim() || jvGstApplied) {
                  setNarration(comp.autoNarration);
                }
                setJvRows(
                  comp.lines.map((l, idx) => ({
                    id: `gst_jv_${Date.now()}_${idx}`,
                    side: l.side,
                    accountId: l.accountId,
                    amount: String(l.side === "Dr" ? l.debit : l.credit),
                    refNote: l.description,
                    hsnCode: l.hsnCode,
                    gstRate: l.gstRate,
                    isRcm: l.isRcm,
                  }))
                );
                setJvGstModalOpen(false);
                onStatus(`Applied ${comp.spec.shortLabel} (${comp.lines.length} balanced lines, Total ₹${formatInr(comp.totalDebit)}). Review & click Save!`);
              }}
            />
          )}
        </div>
      ) : isStockJournal ? (
        /* STOCK TRANSFER CLEAN MODE */
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-sm space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Stock Transfer / Material Consumption</h3>
              <p className="text-xs text-slate-500">Record raw material consumed on the left and finished stock produced on the right.</p>
            </div>
            <input
              type="date"
              value={postingDate}
              onChange={(e) => setPostingDate(e.target.value)}
              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium"
            />
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Source */}
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <div className="bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 border-b border-slate-200">
                Source (Consumed)
              </div>
              <div className="p-3 space-y-2">
                {sjSourceRows.map((sr) => (
                  <div key={sr.id} className="grid grid-cols-12 gap-2 items-center text-xs">
                    <div className="col-span-6 space-y-1">
                      <input
                        value={sr.itemName}
                        onChange={(e) =>
                          setSjSourceRows((p) =>
                            p.map((x) => (x.id === sr.id ? { ...x, itemName: e.target.value, itemId: "" } : x))
                          )
                        }
                        placeholder="Item name..."
                        className="w-full rounded border border-slate-200 px-2.5 py-1.5 font-medium"
                      />
                      {inventoryItems.length > 0 && (
                        <select
                          value={sr.itemId}
                          onChange={(e) => {
                            const it = inventoryItems.find((i) => i.id === e.target.value);
                            if (it) {
                              setSjSourceRows((p) =>
                                p.map((x) =>
                                  x.id === sr.id
                                    ? { ...x, itemId: it.id, itemName: it.name, rate: String(it.avg_cost || 0), unit: it.unit }
                                    : x
                                )
                              );
                            }
                          }}
                          className="w-full rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600"
                        >
                          <option value="">Pick Stock Item...</option>
                          {inventoryItems.map((it) => (
                            <option key={it.id} value={it.id}>
                              {it.name} ({Number(it.qty_on_hand)} {it.unit})
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                    <input
                      type="number"
                      step="0.01"
                      value={sr.qty}
                      onChange={(e) =>
                        setSjSourceRows((p) => p.map((x) => (x.id === sr.id ? { ...x, qty: e.target.value } : x)))
                      }
                      placeholder="Qty"
                      className="col-span-3 rounded border border-slate-200 px-2 py-1.5 text-right font-mono"
                    />
                    <input
                      type="number"
                      step="0.01"
                      value={sr.rate}
                      onChange={(e) =>
                        setSjSourceRows((p) => p.map((x) => (x.id === sr.id ? { ...x, rate: e.target.value } : x)))
                      }
                      placeholder="Rate"
                      className="col-span-3 rounded border border-slate-200 px-2 py-1.5 text-right font-mono"
                    />
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setSjSourceRows((p) => [
                      ...p,
                      { id: `sjs_${Date.now()}`, itemId: "", itemName: "", godown: "Main Location", qty: "1", rate: "0", unit: "pcs" },
                    ])
                  }
                  className="text-xs font-semibold text-[#4c3cce] hover:underline"
                >
                  + Add Consumed Item
                </button>
              </div>
            </div>

            {/* Destination */}
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <div className="bg-slate-50 px-3 py-2 text-xs font-bold text-slate-700 border-b border-slate-200">
                Destination (Produced)
              </div>
              <div className="p-3 space-y-2">
                {sjDestRows.map((dr) => (
                  <div key={dr.id} className="grid grid-cols-12 gap-2 items-center text-xs">
                    <div className="col-span-6 space-y-1">
                      <input
                        value={dr.itemName}
                        onChange={(e) =>
                          setSjDestRows((p) =>
                            p.map((x) => (x.id === dr.id ? { ...x, itemName: e.target.value, itemId: "" } : x))
                          )
                        }
                        placeholder="Finished item..."
                        className="w-full rounded border border-slate-200 px-2.5 py-1.5 font-medium"
                      />
                      {inventoryItems.length > 0 && (
                        <select
                          value={dr.itemId}
                          onChange={(e) => {
                            const it = inventoryItems.find((i) => i.id === e.target.value);
                            if (it) {
                              setSjDestRows((p) =>
                                p.map((x) =>
                                  x.id === dr.id
                                    ? { ...x, itemId: it.id, itemName: it.name, rate: String(it.avg_cost || 0), unit: it.unit }
                                    : x
                                )
                              );
                            }
                          }}
                          className="w-full rounded border border-slate-200 px-2 py-1 text-[11px] text-slate-600"
                        >
                          <option value="">Pick Stock Item...</option>
                          {inventoryItems.map((it) => (
                            <option key={it.id} value={it.id}>
                              {it.name} ({Number(it.qty_on_hand)} {it.unit})
                            </option>
                          ))}
                        </select>
                      )}
                    </div>
                    <input
                      type="number"
                      step="0.01"
                      value={dr.qty}
                      onChange={(e) =>
                        setSjDestRows((p) => p.map((x) => (x.id === dr.id ? { ...x, qty: e.target.value } : x)))
                      }
                      placeholder="Qty"
                      className="col-span-3 rounded border border-slate-200 px-2 py-1.5 text-right font-mono"
                    />
                    <input
                      type="number"
                      step="0.01"
                      value={dr.rate}
                      onChange={(e) =>
                        setSjDestRows((p) => p.map((x) => (x.id === dr.id ? { ...x, rate: e.target.value } : x)))
                      }
                      placeholder="Rate"
                      className="col-span-3 rounded border border-slate-200 px-2 py-1.5 text-right font-mono"
                    />
                  </div>
                ))}
                <button
                  type="button"
                  onClick={() =>
                    setSjDestRows((p) => [
                      ...p,
                      { id: `sjd_${Date.now()}`, itemId: "", itemName: "", godown: "Main Location", qty: "1", rate: "0", unit: "pcs" },
                    ])
                  }
                  className="text-xs font-semibold text-[#4c3cce] hover:underline"
                >
                  + Add Produced Item
                </button>
              </div>
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              disabled={busy}
              onClick={() => handleSaveInvoice(false)}
              className="rounded-lg bg-[#4c3cce] px-5 py-2 text-sm font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
            >
              {busy ? "Saving..." : "Save Stock Transfer"}
            </button>
          </div>
        </div>
      ) : invoiceUiMode === "VISUAL" ? (
        /* ===================== WYSIWYG VISUAL INVOICE STUDIO ===================== */
        savedInvoice ? (
          <div className="space-y-3">
            <div className="rounded-xl border border-emerald-300 bg-emerald-50 px-4 py-3 flex flex-wrap items-center justify-between gap-2 shadow-sm">
              <div className="flex flex-wrap items-center gap-2 text-sm font-bold text-emerald-950">
                <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                <span>Saved {savedInvoice.voucher_number}</span>
                {ewbVehicleNo && (
                  <span className="rounded bg-white px-2 py-0.5 text-[11px] font-mono border border-emerald-300 text-slate-800">
                    Veh: {ewbVehicleNo}
                  </span>
                )}
                {savedInvoice.eway_bill_no && (
                  <span className="rounded bg-white px-2 py-0.5 text-[11px] font-mono border border-amber-300 text-amber-900">
                    EWB: {savedInvoice.eway_bill_no}
                  </span>
                )}
                {savedInvoice.irn_no && (
                  <span className="rounded bg-white px-2 py-0.5 text-[11px] font-mono border border-emerald-400 text-emerald-900" title={savedInvoice.irn_no}>
                    IRN: {savedInvoice.irn_no.slice(0, 12)}…
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={handleDirectPdfDownload}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#3f31b8]"
                >
                  <FileDown className="h-3.5 w-3.5" /> Download PDF
                </button>
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  <Printer className="h-3.5 w-3.5" /> Print
                </button>
                {isGstActive && isSales && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleGenerateEinvoice()}
                    className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> {savedInvoice.irn_no ? "IRN Ready" : "Generate IRN"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setShowEwayPopup(true)}
                  className="inline-flex items-center gap-1 rounded-lg bg-amber-500 px-3 py-1.5 text-xs font-extrabold text-slate-950 hover:bg-amber-400"
                >
                  <Truck className="h-3.5 w-3.5" /> E-Way Bill (Part-A/B)
                </button>
                <button
                  type="button"
                  onClick={handleDirectXmlDownload}
                  className="inline-flex items-center gap-1 rounded-lg border border-emerald-600 bg-white px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50"
                >
                  <Download className="h-3.5 w-3.5" /> XML
                </button>
                <button
                  type="button"
                  onClick={() => setSavedInvoice(null)}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                >
                  Edit Bill
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const nextNo = computeNextSeriesVoucherNumber(
                      activeSeries.prefix,
                      [...allVouchers, { entity_id: currentEntity?.id || selectedEntityId, voucher_number: savedInvoice.voucher_number, voucher_type: voucherType }],
                      activeSeries.separator ?? "-",
                      activeSeries.startNumber ?? 1,
                      voucherType,
                      currentEntity?.id || selectedEntityId
                    );
                    setSavedInvoice(null);
                    setVoucherNoCustomized(false);
                    setCustomVoucherNo(nextNo);
                    setPackingList(makeEmptyPackingList(isSales ? "DISPATCH" : "RECEIVE"));
                    setRows([makeEmptyItemRow()]);
                    setAdditionalLedgers([]);
                    setEwbVehicleNo("");
                    setEwbDriverMobile("");
                    setEwbTransporterId("");
                    setEwbTransporterName("");
                    setScannedEwayBillNo("");
                    setLrNo("");
                    setNarration("");
                  }}
                  className="rounded-lg border border-[#4c3cce] bg-indigo-50 px-3 py-1.5 text-xs font-bold text-[#4c3cce] hover:bg-indigo-100"
                >
                  + New Invoice
                </button>
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-slate-100 p-4 overflow-x-auto">
              <InvoiceLivePreview data={buildPdfPayload()} />
            </div>
          </div>
        ) : (
          <MyBillBookInvoiceCanvas
            isSales={isSales}
            isGstActive={isGstActive}
            pdfData={buildPdfPayload()}
            items={computed.rowDetails.map((r) => ({
              id: r.id,
              description: r.description,
              extraDescription: r.extraDescription,
              hsnCode: r.hsnCode,
              qty: r.qtyNum,
              unit: r.unit,
              altQty: r.altQtyNum || 0,
              altUnit: r.altUnit,
              rate: r.rateNum,
              discountPct: Number(r.discountPct || 0),
              gstPct: r.gstPct,
              cessPct: Number(r.cessRate || 0),
              taxableValue: r.taxableValue,
              taxAmt: r.gstAmt,
              lineTotal: r.lineTotal,
              isRcm: r.isRcm,
              godown: r.godowns?.[0]?.godown || "Main Location",
            }))}
            additionalCharges={computed.addDetails.map((a) => ({
              id: a.id,
              label: a.label,
              kind: a.kind,
              amount: a.amt,
              gstPct: a.gstPct,
            }))}
            currencySymbol={activeCurrency.symbol}
            partyPhone={partyPhone}
            partyState={buyerState}
            shipToName={consigneeName}
            shipToAddress={consigneeAddress}
            dispatchFromName={dispatchFromName}
            dispatchFromAddress={dispatchFromAddress}
            dispatchFromGstin={dispatchFromGstin}
            dispatchFromState={dispatchFromState}
            dispatchFromPincode={dispatchFromPincode || fromPincode}
            poRefNo={referenceNo}
            vehicleNo={ewbVehicleNo}
            driverMobile={ewbDriverMobile}
            lrNo={lrNo}
            ewayBillNo={alteringVoucher?.eway_bill_no || scannedEwayBillNo}
            ewayValidUntil={(alteringVoucher as { eway_valid_until?: string } | null)?.eway_valid_until}
            irnNo={(alteringVoucher as { irn_no?: string } | null)?.irn_no}
            irnAckNo={(alteringVoucher as { irn_ack_no?: string } | null)?.irn_ack_no}
            seriesName={activeSeries.name}
            attachedFilesCount={containerStagedFiles.length}
            grandTotalWords={amountInIndianWords(
              activeCurrency.isSecondary ? computed.grandTotalPrimary : computed.grandTotal
            )}
            tdsAmount={Number((computed.tdsVal * computed.fxRate).toFixed(2))}
            packingListEnabled={packingList.enabled}
            packingListSummary={packingListSummary.badgeText}
            onEditPackingList={() => setShowPackingModal(true)}
            saving={busy}
            onEditParty={() => {
              setPopupPartySearchOpen(false);
              setCanvasModal("PARTY");
            }}
            onEditBillDetails={() => setCanvasModal("BILL")}
            onAddItem={() => {
              setCanvasItemIsNew(true);
              setCanvasItemDraft(makeEmptyItemRow());
              setCanvasItemError(null);
              setItemPickerFilter("");
              setCanvasModal("ITEM");
            }}
            onEditItem={(idx) => {
              const nonEmpty = rows.filter((r) => !isBlankItemRow(r));
              const target = nonEmpty[idx];
              if (!target) return;
              const realIdx = rows.findIndex((r) => r.id === target.id);
              setCanvasItemIdx(realIdx >= 0 ? realIdx : idx);
              setCanvasItemIsNew(false);
              setCanvasItemDraft({
                ...target,
                godowns: (target.godowns || []).map((g) => ({ ...g })),
              });
              setCanvasItemError(null);
              setItemPickerFilter("");
              setCanvasModal("ITEM");
            }}
            onDeleteItem={(id) =>
              setRows((prev) => {
                const next = prev.filter((r) => r.id !== id);
                return next.length > 0 ? next : [makeEmptyItemRow()];
              })
            }
            onEditCharges={() => setCanvasModal("CHARGES")}
            onEditFooter={() => {
              const cfgNow = features.invoiceFormatConfig ?? {};
              setInlineBankName(cfgNow.bankName || "");
              setInlineBankHolder(cfgNow.bankHolderName || currentEntity?.name || "");
              setInlineBankAcc(cfgNow.bankAccountNo || "");
              setInlineBankIfsc(cfgNow.bankIfsc || "");
              setInlineBankBranch(cfgNow.bankBranch || "");
              setInlineSellerAddress(currentEntity?.address || "");
              setCanvasModal("FOOTER");
            }}
            onUploadClick={() => setShowMultiQueue(true)}
            onOpenDesigner={() => setShowFormatSigModal(true)}
            onOpenEwayBill={() => setShowEwayPopup(true)}
            onSave={() => void handleSaveInvoice(false)}
            onSaveAndNew={() => void handleSaveInvoice(true)}
          />
        )
      ) : (
        /* ===================== TALLY-INSPIRED SIDE-BY-SIDE SALES & PURCHASE BUILDER ===================== */
        <>
          {orderPipelineOn && (
            <div className="bg-indigo-50/80 border border-indigo-200 rounded-xl px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="font-bold text-indigo-900 mr-1">
                  {isSales ? "Order-to-Cash:" : "Procure-to-Pay:"}
                </span>
                {(isSales
                  ? [
                      { id: "proforma_inv", label: "1. Proforma (PI)", stage: "PROFORMA_INVOICE" },
                      { id: "sales_ord", label: "2. Sales Order (SO)", stage: "SALES_ORDER" },
                      { id: "tax_inv", label: "3. Sales Invoice (INV)", stage: "SALES_INVOICE" },
                    ]
                  : [
                      { id: "pur_req", label: "1. Requirement (PR)", stage: "PURCHASE_REQUIREMENT" },
                      { id: "pur_ord", label: "2. Purchase Order (PO)", stage: "PURCHASE_ORDER" },
                      { id: "pur_inv", label: "3. Purchase Bill (PUR)", stage: "PURCHASE_BILL" },
                    ]
                ).map((step, i) => (
                  <span key={step.id} className="inline-flex items-center gap-1">
                    {i > 0 && <span className="text-indigo-400 font-bold">→</span>}
                    <button
                      type="button"
                      onClick={() => handleSelectSeries(step.id)}
                      className={`rounded-md px-2 py-1 font-semibold transition ${
                        currentOrderStage === step.stage
                          ? "bg-[#4c3cce] text-white shadow-sm"
                          : "bg-white border border-indigo-200 text-indigo-900 hover:bg-indigo-100"
                      }`}
                    >
                      {step.label}
                    </button>
                  </span>
                ))}
              </div>
              {ORDER_PIPELINE_SPECS[currentOrderStage].upstreamStages.length > 0 && (
                <div className="flex items-center gap-2">
                  <label className="font-semibold text-indigo-900 whitespace-nowrap">
                    Auto-Fill From:
                  </label>
                  <select
                    value={selectedUpstreamOrderId}
                    onChange={(e) => void handleApplyUpstreamOrder(e.target.value)}
                    disabled={busy}
                    className="rounded-lg border border-indigo-300 bg-white px-2.5 py-1 text-xs font-medium text-slate-900 max-w-xs"
                  >
                    <option value="">
                      {upstreamOrderCandidates.length > 0
                        ? `-- Select ${ORDER_PIPELINE_SPECS[currentOrderStage].upstreamStages.map((s) => ORDER_PIPELINE_SPECS[s].shortLabel).join("/")} (${upstreamOrderCandidates.length}) --`
                        : `No open ${ORDER_PIPELINE_SPECS[currentOrderStage].upstreamStages.map((s) => ORDER_PIPELINE_SPECS[s].shortLabel).join("/")} found`}
                    </option>
                    {upstreamOrderCandidates.map((u) => (
                      <option key={u.id} value={u.id}>
                        [{ORDER_PIPELINE_SPECS[u.detectedStage].shortLabel}] {u.voucher_number} — {u.party_name} (₹{formatInr(Number(u.total_amount || 0))})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          )}

          {/* Card 1: Bill To Party + Invoice Metadata */}
          <div className="bg-white border border-slate-200 rounded-xl shadow-sm grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-slate-200">
            {/* Left: Bill To Party */}
            <div data-tally-section="party" data-align-anchor="party" className="lg:col-span-6 p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold uppercase tracking-wider text-slate-500 whitespace-nowrap">
                  {isSales ? "Bill To (Customer)" : "Bill From (Supplier)"}
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => {
                      setEditingPartyId(null);
                      setNewPartyName(partyQuery);
                      setNewPartyCode(partyQuery);
                      setNewPartyCodeCustom(false);
                      setNewPartyGroupLedger("");
                      setNewPartyLegalName("");
                      setNewPartyType(isSales ? "CUSTOMER" : "VENDOR");
                      setNewPartyPhone("");
                      setNewPartyEmail("");
                      setNewPartyGstRegType("Unregistered");
                      setNewPartyCountry("India");
                      setNewPartyGstin("");
                      setNewPartyGstStatus("");
                      setNewPartyTaxpayerType("");
                      setNewPartyAddress("");
                      setNewPartyState("");
                      setNewPartyPincode("");
                      setNewPartyPan("");
                      setNewPartyBankName("");
                      setNewPartyBankAcc("");
                      setNewPartyBankIfsc("");
                      setShowNewPartyModal(true);
                    }}
                    className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-indigo-200 bg-indigo-50/70 px-2 py-0.5 text-[11px] font-semibold text-[#4c3cce] hover:bg-indigo-100"
                    title="Shortcut: Alt+C"
                  >
                    <UserPlus className="h-3 w-3" /> + Party <kbd className="text-[9px] font-mono">Alt+C</kbd>
                  </button>
                  {selectedPartyId && (
                    <button
                      type="button"
                      onClick={() => openEditPartyModalById(selectedPartyId)}
                      className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-[11px] font-semibold text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
                    >
                      Edit
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowPartyDetailsPopup(true)}
                    className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-indigo-200 bg-white px-2 py-0.5 text-[11px] font-semibold text-[#4c3cce] hover:bg-indigo-50"
                    title="Verify / Edit Bill Registered Address, Dispatch From, Ship To, Phone, PIN & Custom Print Fields"
                  >
                    Print Fields ({billCustomFields.length + dispatchCustomFields.length + shipToCustomFields.length})
                  </button>
                  {partyName.trim() && (
                    <button
                      type="button"
                      onClick={() => setEntityHistoryModal({ kind: "PARTY", name: partyName.trim() })}
                      className="inline-flex items-center gap-1 whitespace-nowrap rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 hover:bg-emerald-100"
                      title="Shortcut: Alt+H (View Full Party Ledger Statement & History)"
                    >
                      Ledger <kbd className="font-mono text-[9px]">Alt+H</kbd>
                    </button>
                  )}
                </div>
              </div>

              <div className="relative">
                <input
                  value={partyQuery}
                  onFocus={(e) => {
                    setPartyDropdownOpen(true);
                    setRightPanelMode("PARTIES");
                    setIsRightPanelFocused(true);
                    syncRightPanelAlign(e.currentTarget);
                  }}
                  onBlur={() => {
                    setTimeout(() => {
                      setPartyDropdownOpen(false);
                      setIsRightPanelFocused(false);
                      const cleanQ = partyQuery.trim().toLowerCase();
                      if (cleanQ && !selectedPartyId) {
                        const exact = parties.find((p) => p.name.trim().toLowerCase() === cleanQ);
                        if (exact) selectExistingParty(exact, false);
                      }
                    }, 180);
                  }}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setPartyQuery(nextVal);
                    setPartyName(nextVal);
                    const exact = parties.find(
                      (p) => p.name.trim().toLowerCase() === nextVal.trim().toLowerCase()
                    );
                    if (exact) {
                      setSelectedPartyId(exact.id);
                      if (exact.gstin) setPartyGstin(exact.gstin);
                      if (exact.pan) setPartyPan(exact.pan);
                      if (exact.state) setBuyerState(exact.state);
                      if (exact.address) setBuyerAddress(exact.address);
                    } else {
                      setSelectedPartyId("");
                    }
                    setPartyDropdownOpen(true);
                    setRightPanelMode("PARTIES");
                    syncRightPanelAlign(e.currentTarget);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      setPartyDropdownOpen(false);
                      return;
                    }
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setPartyDropdownOpen(true);
                      setRightPanelMode("PARTIES");
                      setRightPanelHighlightIdx((i) =>
                        filteredParties.length ? (i + 1) % filteredParties.length : 0
                      );
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setPartyDropdownOpen(true);
                      setRightPanelMode("PARTIES");
                      setRightPanelHighlightIdx((i) =>
                        filteredParties.length
                          ? (i - 1 + filteredParties.length) % filteredParties.length
                          : 0
                      );
                    } else if (e.key === "Enter") {
                      const cleanQ = partyQuery.trim().toLowerCase();
                      const exact = cleanQ
                        ? parties.find((p) => p.name.trim().toLowerCase() === cleanQ) ?? null
                        : null;
                      const picked =
                        exact ??
                        filteredParties[
                          Math.min(rightPanelHighlightIdx, Math.max(0, filteredParties.length - 1))
                        ] ??
                        null;
                      if (picked && (partyQuery.trim() || filteredParties.length === 1)) {
                        e.preventDefault();
                        selectExistingParty(picked, true);
                        setPartyDropdownOpen(false);
                      } else if (partyName.trim()) {
                        setPartyDropdownOpen(false);
                      }
                    }
                  }}
                  placeholder="Search Party by Name, GSTIN, PAN or ID (↑/↓ + Enter = select)..."
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-900 focus:border-[#4c3cce] focus:outline-none focus:ring-2 focus:ring-[#4c3cce]/15"
                />
                {partyDropdownOpen && filteredParties.length > 0 && (
                  <div className="absolute left-0 right-0 top-full mt-1 z-40 max-h-60 overflow-y-auto rounded-xl border border-indigo-200 bg-white shadow-xl divide-y divide-slate-100 text-xs">
                    {filteredParties.slice(0, 12).map((p, idx) => {
                      const isHi = idx === Math.min(rightPanelHighlightIdx, Math.max(0, filteredParties.length - 1));
                      return (
                        <button
                          key={p.id}
                          type="button"
                          onMouseDown={(ev) => {
                            ev.preventDefault();
                            selectExistingParty(p, true);
                            setPartyDropdownOpen(false);
                          }}
                          className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 ${
                            isHi ? "bg-[#4c3cce] text-white" : "hover:bg-indigo-50 text-slate-900"
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-semibold truncate">{p.name}</div>
                            <div className={`text-[10px] font-mono truncate ${isHi ? "text-indigo-100" : "text-slate-500"}`}>
                              {p.gstin ? `GSTIN: ${p.gstin}` : p.gst_registration_type || "Unregistered"}
                              {getPartyDisplayPan(p) ? ` • PAN: ${getPartyDisplayPan(p)}` : ""}
                              {p.state ? ` • ${p.state}` : ""}
                            </div>
                          </div>
                          {p.party_type && (
                            <span className={`shrink-0 rounded px-1.5 py-0.5 text-[9px] font-bold ${isHi ? "bg-white/20 text-white" : "bg-slate-100 text-slate-600"}`}>
                              {p.party_type}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {(buyerAddress || partyGstin || partyRegType || buyerState) && (
                <div className="rounded-lg border border-indigo-100 bg-indigo-50/50 px-2.5 py-2 text-[11px] flex flex-wrap items-center justify-between gap-2">
                  <div className="min-w-0 flex-1 text-slate-700">
                    <div className="font-semibold text-slate-900 truncate">
                      {partyRegType || "Unregistered"}{partyGstin ? ` • GSTIN: ${partyGstin}` : ""}{buyerState ? ` • ${buyerState}` : ""}{partyPincode ? ` - ${partyPincode}` : ""}
                    </div>
                    <div className="text-[10px] text-slate-600 truncate">
                      {buyerAddress ? buyerAddress : "No address saved in Party Master yet — click Verify or Modify Party."}
                    </div>
                  </div>
                  {partyGstin && partyGstin.trim().length === 15 && (
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleFetchPartyByGstin(partyGstin, "api")}
                        className="rounded border border-indigo-300 bg-white px-2 py-0.5 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-50 disabled:opacity-50"
                        title="Revalidate GSTIN via live API Key"
                      >
                        API Verify
                      </button>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void handleFetchPartyByGstin(partyGstin, "local")}
                        className="rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
                        title="Zero-Cost Cache & Checksum Verify"
                      >
                        Web Verify
                      </button>
                      <a
                        href="https://services.gst.gov.in/services/searchtp"
                        target="_blank"
                        rel="noreferrer"
                        className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                        title="Open Official GST Portal Search (CAPTCHA protected)"
                      >
                        Portal ↗
                      </a>
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <div className="bg-slate-50 rounded-lg px-2.5 py-1.5 border border-slate-200 min-w-0">
                  <div className="flex items-center justify-between text-[10px] text-slate-500">
                    <span>Ledger Account</span>
                    {resolvedPartyGlId && (
                      <span className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => {
                            const acc = accounts.find((a) => a.id === resolvedPartyGlId);
                            if (acc) setEntityHistoryModal({ kind: "LEDGER", name: acc.name, accountId: acc.id });
                          }}
                          className="font-semibold text-emerald-700 hover:underline"
                          title="Shortcut: Alt+H (View Ledger Graphical Movement)"
                        >
                          Alt+H
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditLedgerModal(resolvedPartyGlId, "MAIN")}
                          className="font-semibold text-[#4c3cce] hover:underline"
                        >
                          Edit
                        </button>
                      </span>
                    )}
                  </div>
                  <select
                    value={resolvedPartyGlId}
                    onFocus={(e) => {
                      setLedgerPanelTarget("PARTY_GL");
                      setRightPanelMode("LEDGERS");
                      setIsRightPanelFocused(true);
                      syncRightPanelAlign(e.currentTarget);
                    }}
                    onBlur={() => setTimeout(() => setIsRightPanelFocused(false), 160)}
                    onChange={(e) => setPartyGlId(e.target.value)}
                    className="w-full bg-transparent font-semibold text-slate-800 focus:outline-none truncate"
                  >
                    {resolvedPartyGlAccount && !partyGroupAccounts.some((a) => a.id === resolvedPartyGlAccount.id) && (
                      <optgroup label="Matched Party Ledger">
                        <option value={resolvedPartyGlAccount.id}>
                          {resolvedPartyGlAccount.name} ({resolvedPartyGlAccount.sub_group || resolvedPartyGlAccount.account_group})
                        </option>
                      </optgroup>
                    )}
                    <optgroup label={isSales ? "Debtors / Asset Accounts" : "Creditors / Liability Accounts"}>
                      {partyGroupAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.name}
                        </option>
                      ))}
                    </optgroup>
                  </select>
                </div>
                <div className="bg-slate-50 rounded-lg px-2.5 py-1.5 border border-slate-200 min-w-0">
                  <div className="text-[10px] text-slate-500">Current Balance</div>
                  <div className="font-mono font-bold text-slate-900 whitespace-nowrap">
                    ₹{formatInr(Math.abs(partyGlBalance))} {partyGlBalance >= 0 ? "Dr" : "Cr"}
                  </div>
                </div>
                {isGstActive && (
                  <div className="sm:col-span-2 bg-slate-50 rounded-lg px-2.5 py-1.5 border border-slate-200">
                    <div className="text-[10px] text-slate-500 mb-0.5">Party GSTIN (Auto-Complete 1Z/2Z)</div>
                    <GstSmartInput
                      value={partyGstin}
                      knownParties={parties}
                      onChange={(val, meta) => {
                        setPartyGstin(val);
                        if (meta?.pan) setPartyPan(meta.pan);
                        if (meta?.stateName) setBuyerState(meta.stateName);
                      }}
                      placeholder="15-digit GSTIN (e.g. 27AAACA0000A1Z5)"
                      className="w-full bg-transparent font-mono font-semibold text-slate-800 uppercase focus:outline-none text-xs"
                    />
                  </div>
                )}
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    onClick={() => setShowShipTo((v) => !v)}
                    className="text-xs font-medium text-[#4c3cce] hover:underline"
                  >
                    {showShipTo ? "− Hide Ship To" : "+ Add Shipping / Consignee Address"}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowDispatchFrom((v) => !v)}
                    className="text-xs font-medium text-[#4c3cce] hover:underline"
                  >
                    {showDispatchFrom ? "− Hide Dispatch From" : "+ Add Dispatch From"}
                  </button>
                </div>
                {showShipTo && (
                  <div className="mt-1 grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-lg border border-slate-200 bg-slate-50/60 p-2">
                    <input
                      value={consigneeName}
                      onChange={(e) => setConsigneeName(e.target.value)}
                      placeholder="Ship To Name"
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <input
                      value={consigneeGstin}
                      onChange={(e) => setConsigneeGstin(e.target.value.toUpperCase())}
                      placeholder="Ship To GSTIN"
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono uppercase"
                    />
                    <input
                      value={consigneePhone}
                      onChange={(e) => setConsigneePhone(e.target.value)}
                      placeholder="Ship To Phone / Mob"
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono"
                    />
                    <input
                      value={consigneeAddress}
                      onChange={(e) => {
                        const val = e.target.value;
                        setConsigneeAddress(val);
                        setSyncShipWithReg(false);
                        const pin = extractPincodeFromText(val);
                        if (isValidIndianPincode(pin)) {
                          setConsigneePincode(pin);
                          const st = indianPincodeToState(pin)?.stateName;
                          if (st) setConsigneeState(st);
                          setToPincode(pin);
                        }
                      }}
                      placeholder="Ship To / Delivery Address"
                      className="sm:col-span-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <input
                      value={consigneePincode}
                      maxLength={6}
                      onChange={(e) => {
                        const pin = normalizePincode(e.target.value);
                        setConsigneePincode(pin);
                        setSyncShipWithReg(false);
                        if (isValidIndianPincode(pin)) {
                          const st = indianPincodeToState(pin)?.stateName;
                          if (st) setConsigneeState(st);
                          setToPincode(pin);
                        }
                      }}
                      placeholder="Ship PIN (6-digit)"
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>
                )}
                {showDispatchFrom && (
                  <div className="mt-1 grid grid-cols-1 sm:grid-cols-3 gap-2 rounded-lg border border-indigo-200 bg-indigo-50/40 p-2">
                    <input
                      value={dispatchFromName}
                      onChange={(e) => {
                        setDispatchFromName(e.target.value);
                        setSyncDispatchWithReg(false);
                      }}
                      placeholder="Dispatch From Warehouse / Party"
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <input
                      value={dispatchFromGstin}
                      onChange={(e) => {
                        setDispatchFromGstin(e.target.value.toUpperCase());
                        setSyncDispatchWithReg(false);
                      }}
                      placeholder="Dispatch GSTIN (Optional)"
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono uppercase"
                    />
                    <input
                      value={dispatchFromPhone}
                      onChange={(e) => setDispatchFromPhone(e.target.value)}
                      placeholder="Dispatch Phone / Mob"
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono"
                    />
                    <input
                      value={dispatchFromAddress}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDispatchFromAddress(val);
                        setSyncDispatchWithReg(false);
                        const pin = extractPincodeFromText(val);
                        if (isValidIndianPincode(pin)) {
                          setDispatchFromPincode(pin);
                          const st = indianPincodeToState(pin)?.stateName;
                          if (st) setDispatchFromState(st);
                          setFromPincode(pin);
                        }
                      }}
                      placeholder="Dispatch Address"
                      className="sm:col-span-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <input
                      value={dispatchFromPincode}
                      maxLength={6}
                      onChange={(e) => {
                        const pin = normalizePincode(e.target.value);
                        setDispatchFromPincode(pin);
                        setSyncDispatchWithReg(false);
                        if (isValidIndianPincode(pin)) {
                          const st = indianPincodeToState(pin)?.stateName;
                          if (st) setDispatchFromState(st);
                          setFromPincode(pin);
                        }
                      }}
                      placeholder="Dispatch PIN (6-digit)"
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-mono"
                    />
                  </div>
                )}
              </div>
            </div>

            {/* Right: Clean Front Invoice Meta (Date, Invoice No., Sales Ledger, Description) + Collapsible Other Bill Details */}
            <div className="lg:col-span-6 p-4 space-y-3 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-medium text-slate-500 mb-1">
                    Invoice Number <span className="font-mono text-[10px] text-[#4c3cce]">({activeSeries.prefix})</span>
                  </label>
                  <input
                    value={savedInvoice?.voucher_number ?? customVoucherNo}
                    onChange={(e) => {
                      const nextNo = e.target.value;
                      setVoucherNoCustomized(true);
                      setCustomVoucherNo(nextNo);
                      if (!isSales && !supplierBillNoCustomized) setSupplierInvoiceNo(nextNo);
                    }}
                    placeholder={`${activeSeries.prefix}-001`}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-mono font-bold text-slate-900"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-medium text-slate-500 mb-1">
                    {isSales ? "Invoice Date" : "Voucher Date"}
                  </label>
                  <div className="relative flex items-center rounded-lg border border-slate-300 bg-white pr-1 focus-within:border-[#4c3cce] focus-within:ring-1 focus-within:ring-[#4c3cce]">
                    <input
                      value={manualDateText}
                      onChange={(e) => handleManualDateChange(e.target.value)}
                      onBlur={commitSmartDate}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          commitSmartDate();
                        }
                      }}
                      placeholder="DD Mon YY"
                      title="Enter a date (e.g. 09 Jul 26 or 2026-07-09) or use the calendar picker"
                      className="w-full bg-transparent px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:outline-none"
                    />
                    <span className="relative w-6 h-6 shrink-0 flex items-center justify-center rounded hover:bg-slate-100 text-slate-500 cursor-pointer">
                      <Calendar className="h-3.5 w-3.5 pointer-events-none" />
                      <input
                        type="date"
                        tabIndex={-1}
                        value={postingDate}
                        onChange={(e) => syncDateFromIso(e.target.value)}
                        onClick={(e) => {
                          try {
                            (e.currentTarget as HTMLInputElement).showPicker?.();
                          } catch {}
                        }}
                        aria-label="Pick Voucher Date"
                        className="absolute inset-0 opacity-0 cursor-pointer"
                      />
                    </span>
                  </div>
                </div>
              </div>

              {/* Primary Sales / Purchase Ledger Selector (kept visible up front!) */}
              <div data-tally-section="ledger">
                <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
                  <div className="flex items-center gap-2">
                    <label className="text-[11px] font-medium text-slate-500">
                      {isSales ? "Primary Sales Ledger Account" : "Primary Purchase Ledger Account"}
                    </label>
                    <label className="inline-flex items-center gap-1 cursor-pointer rounded bg-slate-100 border border-slate-200 px-1.5 py-0.5 text-[10px] font-medium text-slate-600" title="Show Purchase/Sales Head only (uncheck) vs all GL accounts">
                      <input
                        type="checkbox"
                        tabIndex={-1}
                        checked={showAllPrimaryLedgers}
                        onChange={(e) => setShowAllPrimaryLedgers(e.target.checked)}
                        className="accent-[#4c3cce]"
                      />
                      All Heads
                    </label>
                    {isGstActive && salesHeadMlHsn?.hsCode && (
                      <button
                        type="button"
                        onClick={() => {
                          setRows((prev) =>
                            prev.map((row) =>
                              row.manualHsn ? row : { ...row, hsnCode: salesHeadMlHsn.hsCode, gstRate: salesHeadMlHsn.gstRate }
                            )
                          );
                          onStatus(`Prefilled HS Code ${salesHeadMlHsn.hsCode} from Sales Head`);
                        }}
                        title="ML Predicted HS Code from Sales Head (Click to apply to rows)"
                        className="rounded-full bg-indigo-50 border border-[#4c3cce]/30 px-2 py-0.5 text-[10px] font-mono font-bold text-[#4c3cce] hover:bg-indigo-100"
                      >
                        {salesHeadMlHsn.hsCode}
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5">
                    {resolvedMainLedgerId && (
                      <>
                        <button
                          type="button"
                          onClick={() => {
                            const acc = accounts.find((a) => a.id === resolvedMainLedgerId);
                            if (acc) setEntityHistoryModal({ kind: "LEDGER", name: acc.name, accountId: acc.id });
                          }}
                          className="rounded border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[10.5px] font-semibold text-emerald-700 hover:bg-emerald-100"
                        >
                          View
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditLedgerModal(resolvedMainLedgerId, "MAIN")}
                          className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-[10.5px] font-semibold text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
                        >
                          Edit
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      onClick={() => openCreateLedgerModal("MAIN")}
                      className="text-[10.5px] font-semibold text-[#4c3cce] hover:underline"
                    >
                      + Create <kbd className="rounded bg-indigo-50 px-1 text-[9px] font-mono">Alt+C</kbd>
                    </button>
                  </div>
                </div>
                <select
                  value={resolvedMainLedgerId}
                  onFocus={() => {
                    setLedgerPanelTarget("MAIN");
                    setRightPanelMode("LEDGERS");
                    setIsRightPanelFocused(true);
                  }}
                  onBlur={() => setTimeout(() => setIsRightPanelFocused(false), 160)}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setMainLedgerId(nextId);
                    const accName = primaryGroupAccounts.find((a) => a.id === nextId)?.name || "";
                    const preds = accName ? predictHsnLocally(accName, 3) : [];
                    const first = preds.find((p) => p.type === "GOODS") ?? preds[0];
                    if (first) {
                      const cleanHs = extractCleanHsCode(first.hsn);
                      setRows((prev) =>
                        prev.map((row) => {
                          if (row.manualHsn) return row;
                          const itemMatch = row.description.trim() ? predictHsnLocally(row.description, 1)[0] : null;
                          if (itemMatch && itemMatch.confidence >= 0.45) return row;
                          return { ...row, hsnCode: cleanHs, gstRate: String(first.gstRate) };
                        })
                      );
                    }
                  }}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-semibold text-slate-800"
                >
                  {primaryGroupAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.gl_code})
                    </option>
                  ))}
                </select>
              </div>

              {/* Bill-level Description / Remarks (Optional) */}
              <div>
                <label className="block text-[11px] font-medium text-slate-500 mb-1">
                  Description / Narration <span className="text-[10px] text-slate-400">(Optional)</span>
                </label>
                <input
                  value={narration}
                  onChange={(e) => setNarration(e.target.value)}
                  placeholder="Invoice description, supply note, project ref..."
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-800"
                />
              </div>

              {/* Service Period (From → To) — works on Sales, Purchase & Service Bills */}
              <div className="flex flex-wrap items-center gap-2 rounded-lg border border-violet-200 bg-violet-50/50 px-2.5 py-1.5 text-[11px] text-violet-950">
                <span className="font-semibold text-violet-900">Service Period <span className="font-normal text-violet-700">(Optional)</span>:</span>
                <input
                  type="date"
                  value={serviceFromDate}
                  onChange={(e) => setServiceFromDate(e.target.value)}
                  aria-label="Service period start date"
                  className="rounded border border-violet-300 bg-white px-2 py-0.5 font-mono text-[11px]"
                />
                <span className="text-violet-700">to</span>
                <input
                  type="date"
                  value={serviceToDate}
                  onChange={(e) => setServiceToDate(e.target.value)}
                  aria-label="Service period end date"
                  className="rounded border border-violet-300 bg-white px-2 py-0.5 font-mono text-[11px]"
                />
                {(serviceFromDate || serviceToDate) && (
                  <button
                    type="button"
                    onClick={() => {
                      setServiceFromDate("");
                      setServiceToDate("");
                    }}
                    className="text-violet-700 hover:text-violet-950 underline"
                  >
                    Clear
                  </button>
                )}
                {serviceFromDate && serviceToDate && (() => {
                  if (serviceToDate < serviceFromDate) {
                    return <span className="rounded bg-rose-100 border border-rose-300 px-2 py-0.5 font-medium text-rose-800">End date before start date</span>;
                  }
                  const split = computePrepaidExpenseSplit({
                    serviceFromDate,
                    serviceToDate,
                    taxableAmount: computed.goodsTaxableTotal + computed.additionalChargesNet,
                    currentFyEnd: currentEntity?.financial_year_end || undefined,
                    postingDate,
                  });
                  if (!split.valid) return null;
                  return (
                    <span className={`rounded px-2 py-0.5 font-medium ${split.needsSplit ? "bg-amber-100 text-amber-950 border border-amber-300" : "bg-emerald-100 text-emerald-900 border border-emerald-300"}`}>
                      {isSales ? `Revenue Period: ${split.totalDays}d` : split.summary}
                    </span>
                  );
                })()}
              </div>

              {/* Action Toggles: Other Bill Details + Optional Packing List */}
              <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowOtherBillDetails((v) => !v)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition ${
                    showOtherBillDetails
                      ? "border-[#4c3cce] bg-indigo-50 text-[#4c3cce]"
                      : "border-slate-300 bg-slate-50 text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
                  }`}
                >
                  {showOtherBillDetails ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  Other Bill Details (PO, Ref, Desc)
                </button>
                <button
                  type="button"
                  onClick={() => setShowPackingModal(true)}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-bold transition ${
                    packingList.enabled
                      ? "border-emerald-400 bg-emerald-50 text-emerald-900"
                      : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                  title="Optional nested n × n × n Packing List toggle (Carton → Packet → Pouch → Pcs)"
                >
                  <Boxes className="h-3.5 w-3.5" />
                  {packingList.enabled ? `Packing: ${packingListSummary.badgeText}` : "Packing List (Off)"}
                </button>
                {effectiveDateCustomized && (
                  <span className="rounded bg-indigo-50 border border-indigo-200 px-1.5 py-0.5 font-mono text-[10px] text-[#4c3cce]">
                    Eff: {effectiveDateText}
                  </span>
                )}
                {referenceNo && (
                  <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-700">
                    PO: {referenceNo}
                  </span>
                )}
                {ewbVehicleNo && (
                  <span className="rounded bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 font-mono text-[10px] font-bold text-emerald-800">
                    Veh: {ewbVehicleNo}
                  </span>
                )}
                {activeCurrency.isSecondary && (
                  <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 font-mono text-[10px] text-amber-900">
                    {activeCurrency.code} @ ₹{computed.fxRate}
                  </span>
                )}
              </div>
            </div>

              {/* Collapsible Other Bill Details — full-width row below Party + Bill Header for zero truncation */}
              {showOtherBillDetails && (
              <div className="lg:col-span-12 border-t border-indigo-200 bg-slate-50/75 p-4 grid grid-cols-2 sm:grid-cols-3 gap-3">
              <div>
                <label className="block text-[10.5px] font-medium text-slate-500 mb-1">Invoice Prefix / Series</label>
                <div className="flex gap-1">
                  <select
                    value={activeSeries.id}
                    onChange={(e) => handleSelectSeries(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-medium text-slate-800"
                  >
                    {seriesOptions.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.prefix} — {s.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => {
                      setEditingSeriesId(activeSeries?.id || null);
                      setNewSeriesName(activeSeries?.name || "");
                      setNewSeriesPrefix(activeSeries?.prefix || (isSales ? "INV" : "PUR"));
                      setNewSeriesSeparator(activeSeries?.separator ?? "-");
                      setNewSeriesStartNo(String(activeSeries?.startNumber ?? 1));
                      setNewSeriesDocType(activeSeries?.docType ?? "TAX_INVOICE");
                      setNewSeriesIsDefault(Boolean(activeSeries?.isDefault));
                      setShowNewSeriesModal(true);
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-2 text-slate-600 hover:text-[#4c3cce] font-bold"
                    title="Edit / Configure Current Prefix Series & Default"
                  >
                    ⚙
                  </button>
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => {
                      setEditingSeriesId(null);
                      setNewSeriesName("");
                      setNewSeriesPrefix(isSales ? "INV" : "PUR");
                      setNewSeriesSeparator("/");
                      setNewSeriesStartNo("1");
                      setNewSeriesDocType("TAX_INVOICE");
                      setNewSeriesIsDefault(false);
                      setShowNewSeriesModal(true);
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-2 text-[#4c3cce] font-bold"
                    title="Create New Invoice Prefix Series"
                  >
                    +
                  </button>
                </div>
              </div>

              <div className="relative">
                <div className="flex items-center justify-between gap-1 mb-1">
                  <label className="text-[10.5px] font-medium text-slate-500">Effective Date</label>
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={() => setShowEffectivePopover((v) => !v)}
                    className="rounded bg-indigo-50 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#4c3cce] hover:bg-indigo-100"
                    title="Click to set separate Effective Date (by default equals Voucher Date)"
                  >
                    {effectiveDateCustomized ? "Custom" : "Same"}
                  </button>
                </div>
                <div className="relative flex items-center rounded-lg border border-slate-300 bg-white pr-1">
                  <input
                    value={effectiveDateText}
                    onChange={(e) => handleEffectiveDateChange(e.target.value)}
                    onBlur={commitEffectiveSmartDate}
                    placeholder="DD Mon YY"
                    className="w-full bg-transparent px-2 py-1.5 font-mono text-xs text-slate-900 focus:outline-none"
                  />
                  <span className="relative w-6 h-6 shrink-0 flex items-center justify-center rounded hover:bg-slate-100 text-slate-500 cursor-pointer">
                    <Calendar className="h-3.5 w-3.5 pointer-events-none" />
                    <input
                      type="date"
                      tabIndex={-1}
                      value={effectiveDate}
                      onChange={(e) => {
                        setEffectiveDateCustomized(true);
                        syncEffectiveDateFromIso(e.target.value);
                      }}
                      aria-label="Pick Effective Date"
                      className="absolute inset-0 opacity-0 cursor-pointer"
                    />
                  </span>
                </div>
                {showEffectivePopover && (
                  <div className="absolute right-0 top-full mt-1 z-30 w-52 rounded-xl border border-indigo-200 bg-white p-2 shadow-xl space-y-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEffectiveDateCustomized(false);
                        syncEffectiveDateFromIso(postingDate);
                        setShowEffectivePopover(false);
                      }}
                      className="w-full rounded bg-slate-100 py-1 text-[10px] font-semibold text-slate-700 hover:bg-slate-200"
                    >
                      Reset Same as Voucher Date
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        commitEffectiveSmartDate();
                        setShowEffectivePopover(false);
                      }}
                      className="w-full rounded bg-[#4c3cce] py-1 text-[10px] font-semibold text-white"
                    >
                      Done
                    </button>
                  </div>
                )}
              </div>

              {!isSales && (
                <>
                  <div>
                    <label className="block text-[10.5px] font-medium text-[#4c3cce] mb-1">
                      Party Purchase Bill No. {!supplierBillNoCustomized && "(Synced)"}
                    </label>
                    <input
                      value={supplierInvoiceNo}
                      onChange={(e) => {
                        setSupplierBillNoCustomized(true);
                        setSupplierInvoiceNo(e.target.value);
                      }}
                      placeholder={customVoucherNo}
                      className={`w-full rounded-lg border px-2.5 py-1.5 font-mono font-semibold text-slate-900 ${
                        duplicatePartyBillVoucher
                          ? "border-rose-500 bg-rose-50"
                          : "border-indigo-200 bg-indigo-50/30"
                      }`}
                    />
                    {duplicatePartyBillVoucher && (
                      <div className="mt-0.5 text-[10px] font-semibold text-rose-600">
                        Duplicate! Already on {duplicatePartyBillVoucher.voucher_number} ({duplicatePartyBillVoucher.posting_date}) in this FY.
                      </div>
                    )}
                    {!duplicatePartyBillVoucher && suggestedPartyBillNo && (
                      <button
                        type="button"
                        tabIndex={-1}
                        onClick={() => {
                          setSupplierBillNoCustomized(true);
                          setSupplierInvoiceNo(suggestedPartyBillNo);
                          setSuggestedPartyBillNo(null);
                        }}
                        className="mt-0.5 text-[10px] text-[#4c3cce] hover:underline"
                      >
                        {partyBillFormatHint} → Use <strong>{suggestedPartyBillNo}</strong>
                      </button>
                    )}
                  </div>
                  <div>
                    <label className="block text-[10.5px] font-medium text-[#4c3cce] mb-1">
                      Party Bill Date {!supplierDateCustomized && "(Synced)"}
                    </label>
                    <div className="relative flex items-center rounded-lg border border-indigo-200 bg-indigo-50/30 pr-1">
                      <input
                        value={supplierInvoiceDateText}
                        onChange={(e) => handleSupplierDateChange(e.target.value)}
                        onBlur={commitSupplierSmartDate}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            commitSupplierSmartDate();
                          }
                        }}
                        placeholder="DD Mon YY"
                        className="w-full bg-transparent px-2 py-1.5 font-mono text-xs font-semibold text-slate-900 focus:outline-none"
                      />
                      <span className="relative w-6 h-6 shrink-0 flex items-center justify-center rounded hover:bg-indigo-100 text-[#4c3cce] cursor-pointer">
                        <Calendar className="h-3.5 w-3.5 pointer-events-none" />
                        <input
                          type="date"
                          tabIndex={-1}
                          value={supplierInvoiceDate}
                          onChange={(e) => {
                            setSupplierDateCustomized(true);
                            syncSupplierDateFromIso(e.target.value);
                          }}
                          aria-label="Pick Party Purchase Date"
                          className="absolute inset-0 opacity-0 cursor-pointer"
                        />
                      </span>
                    </div>
                  </div>
                </>
              )}

              <div>
                <label className="block text-[10.5px] font-medium text-slate-500 mb-1">Payment Terms (Days)</label>
                <input
                  type="number"
                  min={0}
                  value={paymentTermsDays}
                  onChange={(e) => setPaymentTermsDays(e.target.value)}
                  placeholder="N/A (Days)"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                />
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-[10.5px] font-medium text-slate-500">Due Date (Optional)</label>
                  {(manualDueDate || paymentTermsDays) && (
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={() => {
                        setManualDueDate("");
                        setPaymentTermsDays("");
                      }}
                      className="text-[10px] text-rose-600 hover:underline"
                    >
                      Clear
                    </button>
                  )}
                </div>
                <input
                  type="date"
                  value={resolvedDueDate}
                  onChange={(e) => setManualDueDate(e.target.value)}
                  aria-label="Due Date"
                  title="Optional — Enter Due Date manually or via Payment Terms Days (blank by default)"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-slate-800"
                />
              </div>

              <div>
                <label className="block text-[10.5px] font-medium text-slate-500 mb-1">Place of Supply</label>
                <select
                  value={supplyMode}
                  onChange={(e) => setSupplyMode(e.target.value as typeof supplyMode)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-medium"
                >
                  <option value="AUTO">Auto ({isInterState ? "IGST" : "CGST+SGST"})</option>
                  <option value="INTRA">Local (CGST + SGST)</option>
                  <option value="INTER">Interstate (IGST)</option>
                </select>
              </div>

              <div>
                <label className="block text-[10.5px] font-medium text-slate-500 mb-1 flex items-center gap-1">
                  <Truck className="h-3 w-3 text-[#4c3cce]" /> Vehicle No.
                </label>
                <input
                  value={ewbVehicleNo}
                  onChange={(e) => setEwbVehicleNo(e.target.value.toUpperCase())}
                  placeholder="DL01AB1234"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs font-bold uppercase text-slate-900"
                />
              </div>

              <div>
                <label className="block text-[10.5px] font-medium text-slate-500 mb-1">PO / Purchase Order No.</label>
                <input
                  value={referenceNo}
                  onChange={(e) => setReferenceNo(e.target.value)}
                  placeholder="PO / Order / Ref No."
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900"
                />
              </div>

              <div className="col-span-2 sm:col-span-3">
                <label className="block text-[10.5px] font-medium text-slate-500 mb-1">Other Bill Description / Delivery Terms</label>
                <textarea
                  rows={2}
                  value={narration}
                  onChange={(e) => setNarration(e.target.value)}
                  placeholder="Order reference, delivery instructions, buyer remarks or other bill description..."
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                />
              </div>

              <div className="flex items-end">
                <button
                  type="button"
                  onClick={() => setShowEwayPopup(true)}
                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber-400 bg-amber-50 px-2.5 py-1.5 text-[11px] font-bold text-amber-950 hover:bg-amber-100"
                >
                  <Truck className="h-3.5 w-3.5" /> E-Way Part-A/B
                </button>
              </div>

              {/* Clean Per-Company Multi-Currency Bar (OFF by default per profile; auto-enabled on FX XML import!) */}
              <div className="col-span-2 sm:col-span-3 rounded-lg border border-indigo-200 bg-indigo-50/50 p-2.5 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10px] font-bold text-[#4c3cce] uppercase mr-1">
                      Currency Mode:
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setActiveCurrencyCode(primaryCurrency.code);
                        setInvoiceExchangeRate("1");
                        setManualFxOverride(false);
                        setAs11RateMeta(null);
                      }}
                      className={`rounded-md px-2.5 py-1 text-[11px] font-bold border transition ${
                        !activeCurrency.isSecondary
                          ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                          : "bg-white text-slate-700 border-slate-300 hover:bg-indigo-50"
                      }`}
                    >
                      ₹ {primaryCurrency.code} (Default)
                    </button>
                    {features.multiCurrencyEnabled ? (
                      <button
                        type="button"
                        onClick={() => {
                          const targetCode = activeCurrency.isSecondary ? activeCurrency.code : "USD";
                          applyCurrencySelection(targetCode, postingDate);
                          setEnableImportExport(true);
                          setSupplyMode("INTER");
                        }}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-bold border transition ${
                          activeCurrency.isSecondary
                            ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                            : "bg-white text-[#4c3cce] border-indigo-300 hover:bg-indigo-100"
                        }`}
                      >
                        🌐 Double Currency ($ USD / € EUR)
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={async () => {
                          if (!currentEntity) return;
                          const res = await fetch("/api/accounting/entities", {
                            method: "PATCH",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              tenantId,
                              entityId: currentEntity.id,
                              featureFlags: { multiCurrencyEnabled: true },
                            }),
                          });
                          if (!res.ok) {
                            const j = await res.json().catch(() => ({}));
                            onStatus(`Failed to enable Multi-Currency: ${typeof j.error === "string" ? j.error : res.statusText}`);
                            return;
                          }
                          await onReloadWorkspace();
                          onStatus(`Multi-Currency enabled for ${currentEntity.name} ✓`);
                        }}
                        className="rounded-md border border-slate-300 bg-white px-2.5 py-1 text-[10.5px] font-semibold text-slate-600 hover:border-indigo-300 hover:text-[#4c3cce]"
                        title="Turn on Multi-Currency only for this company profile"
                      >
                        + Enable Multi-Currency (This Company)
                      </button>
                    )}
                  </div>
                  <div className="flex items-center gap-2 text-[10px]">
                    <button
                      type="button"
                      onClick={() => setShowPinDistBox((v) => !v)}
                      className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 font-semibold ${
                        showPinDistBox || Number(ewbDistanceKm) > 0
                          ? "border-indigo-300 bg-white text-[#4c3cce]"
                          : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
                      }`}
                    >
                      <MapPin className="h-3 w-3" />
                      {Number(ewbDistanceKm) > 0 ? `E-Way ${ewbDistanceKm} km` : "Pin Distance"}
                    </button>
                    {features.multiCurrencyEnabled && (
                      <>
                        <button
                          type="button"
                          onClick={() => setShowCurrencyModal(true)}
                          className="font-bold text-[#4c3cce] hover:underline"
                        >
                          + Currency Master
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            if (!currentEntity) return;
                            setActiveCurrencyCode(primaryCurrency.code);
                            setInvoiceExchangeRate("1");
                            const res = await fetch("/api/accounting/entities", {
                              method: "PATCH",
                              headers: { "Content-Type": "application/json" },
                              body: JSON.stringify({
                                tenantId,
                                entityId: currentEntity.id,
                                featureFlags: { multiCurrencyEnabled: false },
                              }),
                            });
                            if (!res.ok) {
                              const j = await res.json().catch(() => ({}));
                              onStatus(`Failed to disable Multi-Currency: ${typeof j.error === "string" ? j.error : res.statusText}`);
                              return;
                            }
                            await onReloadWorkspace();
                            onStatus(`Multi-Currency disabled for ${currentEntity.name}`);
                          }}
                          className="text-slate-500 hover:text-rose-600 hover:underline"
                        >
                          Turn Off
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {activeCurrency.isSecondary && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-center pt-1 border-t border-indigo-200/70">
                    <div>
                      <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                        1. Foreign Currency
                      </label>
                      <select
                        value={activeCurrencyCode}
                        onChange={(e) => {
                          const code = e.target.value;
                          applyCurrencySelection(code, postingDate);
                          if (code !== primaryCurrency.code) {
                            setEnableImportExport(true);
                            setSupplyMode("INTER");
                          }
                        }}
                        className="w-full rounded border border-indigo-300 bg-white px-2 py-1 font-semibold text-slate-900"
                      >
                        <option value={primaryCurrency.code}>
                          {primaryCurrency.code} ({primaryCurrency.symbol}) — Local
                        </option>
                        {secondaryCurrencies.map((c) => (
                          <option key={c.id} value={c.code}>
                            {c.code} ({c.symbol}) — {c.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <div className="flex items-center justify-between mb-0.5">
                        <label className="text-[10px] font-semibold text-slate-600">
                          2. AS-11 Spot Rate (1 {activeCurrency.code} =)
                        </label>
                        <button
                          type="button"
                          tabIndex={-1}
                          onClick={() => void fetchAs11SpotRate(activeCurrencyCode, postingDate, true)}
                          className="text-[9px] font-bold text-[#4c3cce] hover:underline"
                          title="Re-fetch Transaction Date Spot Rate per AS-11 / Ind AS 21"
                        >
                          {as11RateMeta?.loading ? "Syncing..." : "↻ Fetch Date Rate"}
                        </button>
                      </div>
                      <div className="flex items-center gap-1 rounded border border-indigo-300 bg-white px-2 py-1">
                        <span className="font-mono font-bold text-slate-600">{primaryCurrency.symbol}</span>
                        <input
                          type="number"
                          step="0.0001"
                          value={invoiceExchangeRate}
                          onChange={(e) => {
                            setManualFxOverride(true);
                            setInvoiceExchangeRate(e.target.value);
                          }}
                          className="w-full bg-transparent font-mono font-bold text-[#4c3cce] focus:outline-none"
                        />
                      </div>
                      {as11RateMeta && (
                        <div className="text-[9px] text-emerald-700 mt-0.5 truncate" title={`${as11RateMeta.source} on ${as11RateMeta.effectiveRateDate}`}>
                          AS-11 ({as11RateMeta.effectiveRateDate}): {as11RateMeta.source}
                        </div>
                      )}
                    </div>
                    <div className="rounded bg-white border border-indigo-200 px-2.5 py-1.5 font-mono text-[11px] text-slate-800 space-y-0.5">
                      <div className="font-bold text-[#4c3cce]">
                        {activeCurrency.symbol}{formatInr(computed.grandTotal)} @ {primaryCurrency.symbol}{computed.fxRate} = {primaryCurrency.symbol}{formatInr(computed.grandTotalPrimary)}
                      </div>
                      <div className="text-[9px] font-sans text-slate-600">
                        Standards: <strong>AS-11/Ind AS 21</strong> (Spot Rate + Yr-End Monetary Restatement) • <strong>AS-2</strong> (Inventory Cost = Basic+BCD+SWS+Freight; excl. IGST ITC) • <strong>Customs Sec 14</strong> (BOE Duty on CBIC Rate).
                      </div>
                    </div>
                  </div>
                )}

                {(showPinDistBox || Number(ewbDistanceKm) > 0) && (
                  <div className="pt-1.5 border-t border-indigo-200/60 space-y-1">
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[10px]">
                      <span className="font-bold text-slate-600 uppercase">Pin-to-Pin E-Way Distance</span>
                      {Number(ewbDistanceKm) > 0 && (
                        <span className="font-mono font-semibold text-emerald-700">
                          {pinDistanceMeta ? `${pinDistanceMeta.fromPlace} → ${pinDistanceMeta.toPlace} • ` : ""}
                          Valid: {computeEwayValidityDays(Number(ewbDistanceKm))} Day(s)
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-12 gap-1.5 items-center">
                      <input
                        value={fromPincode}
                        onChange={(e) => setFromPincode(normalizePincode(e.target.value))}
                        maxLength={6}
                        placeholder="From PIN"
                        className="col-span-3 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs"
                      />
                      <input
                        value={toPincode}
                        onChange={(e) => setToPincode(normalizePincode(e.target.value))}
                        maxLength={6}
                        placeholder="To PIN"
                        className="col-span-3 rounded border border-slate-300 bg-white px-2 py-1 font-mono text-xs"
                      />
                      <div className="col-span-3 flex items-center rounded border border-slate-300 bg-white px-2 py-1">
                        <input
                          type="number"
                          min={0}
                          value={ewbDistanceKm}
                          onChange={(e) => setEwbDistanceKm(e.target.value)}
                          placeholder="KM"
                          className="w-full text-right font-mono text-xs font-bold focus:outline-none"
                        />
                        <span className="ml-1 text-[10px] text-slate-400">km</span>
                      </div>
                      <button
                        type="button"
                        disabled={distanceBusy}
                        onClick={() => recalculatePinDistance({ bypassCache: true, silent: false })}
                        className="col-span-3 inline-flex items-center justify-center gap-1 rounded bg-[#4c3cce] px-2 py-1 text-[11px] font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
                      >
                        <RefreshCw className={`h-3 w-3 ${distanceBusy ? "animate-spin" : ""}`} />
                        {distanceBusy ? "..." : "Calc"}
                      </button>
                    </div>
                  </div>
                )}
              </div>

              {/* Clean Compact Import Bill of Entry (BOE) Reference — Duty Calculator Only Shown When Explicitly Toggled */}
              {isImportExportContext && !isSales && (
                <div className="col-span-2 sm:col-span-3 rounded-lg border border-slate-200 bg-slate-50/80 p-2.5 space-y-2 text-[11px]">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <div>
                      <label className="block text-[10px] text-slate-600 font-semibold">Bill of Entry (BOE) No.</label>
                      <input value={boeNumber} onChange={(e) => setBoeNumber(e.target.value)} placeholder="e.g. 1234567" className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
                    </div>
                    <div>
                      <label className="block text-[10px] text-slate-600 font-semibold">Port Code</label>
                      <input value={boePortCode} onChange={(e) => setBoePortCode(e.target.value.toUpperCase())} placeholder="INNSA1" className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono uppercase" />
                    </div>
                    <div className="flex items-end">
                      <button
                        type="button"
                        onClick={() => setShowBoeCalculator((v) => !v)}
                        className="w-full rounded border border-indigo-200 bg-white px-2 py-1 text-[10px] font-semibold text-[#4c3cce] hover:bg-indigo-50"
                      >
                        {showBoeCalculator ? "Hide Duty Auto-Calc ▾" : "Optional: BCD / SWS / IGST Calc ▸"}
                      </button>
                    </div>
                  </div>
                  {showBoeCalculator && (
                    <div className="pt-2 border-t border-slate-200 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[10px] font-bold text-slate-700">
                          Import BOE Customs &amp; GST Posting Mode (Tally XML vs AS-2 Landed Valuation)
                        </span>
                        <div className="flex flex-wrap items-center gap-3">
                          <label className="flex items-center gap-1.5 font-semibold text-emerald-800 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={boeDutySeparateMode}
                              onChange={(e) => {
                                setBoeDutySeparateMode(e.target.checked);
                                if (e.target.checked) setApplyAs2BoeLoading(false);
                              }}
                            />
                            Tally XML Mode (BCD/SWS/IGST → DUTY PAYABLE Cr)
                          </label>
                          <label className="flex items-center gap-1.5 font-semibold text-[#4c3cce] cursor-pointer">
                            <input
                              type="checkbox"
                              checked={applyAs2BoeLoading}
                              onChange={(e) => {
                                setApplyAs2BoeLoading(e.target.checked);
                                if (e.target.checked) setBoeDutySeparateMode(false);
                              }}
                            />
                            AS-2 Capitalize BCD+SWS
                          </label>
                        </div>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                        <div>
                          <label className="block text-[10px] text-slate-600 font-semibold">CBIC Rate (₹)</label>
                          <input type="number" step="0.01" value={boeCbicRate} onChange={(e) => setBoeCbicRate(e.target.value)} className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-600 font-semibold">BCD (₹ Exact)</label>
                          <input type="number" step="0.01" value={boeBcdInr} onChange={(e) => setBoeBcdInr(e.target.value)} placeholder={`Auto ₹${computed.bcdAmt}`} className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-600 font-semibold">SWS (₹ Exact)</label>
                          <input type="number" step="0.01" value={boeSwsInr} onChange={(e) => setBoeSwsInr(e.target.value)} placeholder={`Auto ₹${computed.swsAmt}`} className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-600 font-semibold">CAIDC/Health (₹)</label>
                          <input type="number" step="0.01" value={boeCaidcInr} onChange={(e) => setBoeCaidcInr(e.target.value)} placeholder="0" className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-600 font-semibold">Import IGST (₹)</label>
                          <input type="number" step="0.01" value={boeExplicitIgstInr} onChange={(e) => setBoeExplicitIgstInr(e.target.value)} placeholder={`Auto ₹${computed.boeIgstItcAmt}`} className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
                        </div>
                      </div>
                      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                        <div>
                          <label className="block text-[10px] text-slate-600 font-semibold">Freight+Ins (₹)</label>
                          <input type="number" value={boeFreightInsInr} onChange={(e) => setBoeFreightInsInr(e.target.value)} className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-600 font-semibold">BCD % (if est.)</label>
                          <input type="number" value={boeBcdPct} onChange={(e) => setBoeBcdPct(e.target.value)} className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-600 font-semibold">Import IGST %</label>
                          <input type="number" value={boeIgstPct} onChange={(e) => setBoeIgstPct(e.target.value)} className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-600 font-semibold">Fine / Intt (₹)</label>
                          <input type="number" step="0.01" value={boeFineInr} onChange={(e) => setBoeFineInr(e.target.value)} placeholder="0" className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
                        </div>
                        <div>
                          <label className="block text-[10px] text-slate-600 font-semibold">TR-6 Challan No.</label>
                          <input value={boeChallanNo} onChange={(e) => setBoeChallanNo(e.target.value)} placeholder="2060071957" className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-mono" />
                        </div>
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded bg-white border border-slate-200 px-2.5 py-1.5 font-mono text-[10px] text-slate-700">
                        <span>Assessable: ₹{formatInr(computed.assessableValueInr)}</span>
                        <span>BCD+SWS+CAIDC: ₹{formatInr(computed.as2NonCreditableDuty)}</span>
                        <span className="font-bold text-indigo-800">DUTY PAYABLE Cr: ₹{formatInr(computed.totalCustomsChallan)}</span>
                        <span className="font-bold text-emerald-700">IGST ITC 4A(1): ₹{formatInr(computed.boeIgstItcAmt)}</span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {isImportExportContext && isSales && (
                <div className="col-span-2 sm:col-span-3 rounded-lg border border-emerald-300 bg-emerald-50/70 p-2.5 grid grid-cols-1 sm:grid-cols-2 gap-2 items-center text-[11px]">
                  <div>
                    <label className="block text-[10px] text-emerald-900 font-bold">Export GST Treatment (GSTR-1 Table 6A)</label>
                    <select value={exportTaxMode} onChange={(e) => setExportTaxMode(e.target.value as typeof exportTaxMode)} className="w-full rounded border border-emerald-300 bg-white px-2 py-1 font-semibold">
                      <option value="LUT_ZERO">Export Under LUT (0% Zero-Rated)</option>
                      <option value="WITH_IGST">Export With Payment of IGST (Refundable)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[10px] text-emerald-900 font-bold">Shipping Bill No. &amp; Port</label>
                    <input value={shippingBillNo} onChange={(e) => setShippingBillNo(e.target.value.toUpperCase())} placeholder="SB-9018241 / INNSA1" className="w-full rounded border border-emerald-300 bg-white px-2 py-1 font-mono" />
                  </div>
                </div>
              )}
              </div>
              )}
          </div>

          {/* Card 2: Wide Clean Items / Services Table (Full Visibility on Item Names!) */}
          <div data-tally-section="item" className="bg-white border border-slate-200 rounded-xl shadow-sm overflow-visible">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">
                Items / Services
              </h3>
              <button
                type="button"
                onClick={() => openCreateStockItemModal()}
                className="text-xs font-semibold text-[#4c3cce] hover:underline"
              >
                + Create Stock Item <kbd className="rounded bg-indigo-50 px-1 text-[9px] font-mono">Alt+C</kbd>
              </button>
            </div>

            <div className="overflow-x-auto lg:overflow-visible max-w-full">
              <table className="w-full text-[11px]">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[10px] font-semibold text-slate-600">
                    <th className="py-2 px-1 text-center w-6">#</th>
                    <th className="py-2 px-1 text-left min-w-[160px]">ITEMS / SERVICES</th>
                    {isGstActive && <th className="py-2 px-1 text-center w-16">HSN</th>}
                    {isGstActive && <th className="py-2 px-1 text-center w-10">GST%</th>}
                    <th className="hidden 2xl:table-cell py-2 px-1 text-right text-rose-700 w-10" title={isSales ? "Last Selling Price" : "Last Purchase Cost"}>
                      {isSales ? "LSP" : "LPC"}
                    </th>
                    <th className="hidden 2xl:table-cell py-2 px-1 text-right text-rose-700 w-11" title="Current Landed Rate in Primary Currency">
                      CR ({primaryCurrency.symbol})
                    </th>
                    <th className="py-2 px-1 text-right w-20">QTY &amp; UNIT</th>
                    <th className="py-2 px-1 text-right w-20">RATE ({activeCurrency.symbol})</th>
                    <th className="py-2 px-1 text-right w-20">AMT ({activeCurrency.symbol})</th>
                    <th className="py-2 px-0.5 w-6"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {computed.rowDetails.map((r, index) => (
                    <tr
                      key={r.id}
                      data-item-row-id={r.id}
                      data-align-anchor={r.id}
                      onClick={(e) => syncRightPanelAlign(e.currentTarget)}
                      className={`hover:bg-slate-50/70 align-top ${
                        activeItemPickerRowId === r.id ? "bg-indigo-50/25" : ""
                      }`}
                    >
                      <td className="py-2.5 px-1 text-center text-[11px] font-semibold text-slate-400">
                        {index + 1}
                      </td>
                      <td className="py-2 px-1 relative min-w-[160px]">
                        <div className="flex items-start gap-1 relative">
                          <div className="relative flex-1 min-w-[130px]">
                            <textarea
                              rows={2}
                              value={r.description}
                              onFocus={(e) => {
                                setActiveItemPickerRowId(r.id);
                                setInlineItemDropdownRowId(r.id);
                                setRightPanelMode("ITEMS");
                                setIsRightPanelFocused(true);
                                setRightPanelHighlightIdx(0);
                                syncRightPanelAlign(e.currentTarget);
                              }}
                              onBlur={() => {
                                setTimeout(
                                  () => {
                                    setInlineItemDropdownRowId((cur) => (cur === r.id ? null : cur));
                                    setIsRightPanelFocused(false);
                                  },
                                  180
                                );
                              }}
                              onChange={(e) => {
                                const nextDesc = e.target.value;
                                const patch: Partial<InvoiceItemRow> = { description: nextDesc };
                                if (!r.manualHsn) {
                                  const preds = nextDesc.trim() ? predictHsnLocally(nextDesc, 3) : [];
                                  const top = preds[0];
                                  if (top && top.confidence >= 0.35) {
                                    patch.hsnCode = extractCleanHsCode(top.hsn);
                                    patch.gstRate = String(top.gstRate);
                                  } else if (!nextDesc.trim() && salesHeadMlHsn?.hsCode) {
                                    patch.hsnCode = salesHeadMlHsn.hsCode;
                                    patch.gstRate = salesHeadMlHsn.gstRate;
                                  }
                                }
                                updateRow(r.id, patch);
                                setActiveItemPickerRowId(r.id);
                                setInlineItemDropdownRowId(r.id);
                                setRightPanelMode("ITEMS");
                                setRightPanelHighlightIdx(0);
                                syncRightPanelAlign(e.currentTarget);
                              }}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") {
                                  setInlineItemDropdownRowId(null);
                                  return;
                                }
                                const rowHits = filterAndRankStockItemsFuzzy(r.description);
                                if (e.key === "ArrowDown") {
                                  e.preventDefault();
                                  setInlineItemDropdownRowId(r.id);
                                  setRightPanelMode("ITEMS");
                                  setRightPanelHighlightIdx((i) =>
                                    rowHits.length ? (i + 1) % rowHits.length : 0
                                  );
                                } else if (e.key === "ArrowUp") {
                                  e.preventDefault();
                                  setInlineItemDropdownRowId(r.id);
                                  setRightPanelMode("ITEMS");
                                  setRightPanelHighlightIdx((i) =>
                                    rowHits.length ? (i - 1 + rowHits.length) % rowHits.length : 0
                                  );
                                } else if (e.key === "Enter" && !e.shiftKey) {
                                  const picked =
                                    rowHits[
                                      Math.min(rightPanelHighlightIdx, Math.max(0, rowHits.length - 1))
                                    ] ?? null;
                                  const alreadySameItem =
                                    Boolean(r.description.trim()) &&
                                    Boolean(picked) &&
                                    r.description.trim().toLowerCase() === picked!.name.trim().toLowerCase();
                                  const hasExistingData =
                                    Boolean(r.description.trim()) &&
                                    (Number(r.rate || 0) > 0 || Boolean(alteringVoucher));
                                  if (!inlineItemDropdownRowId || alreadySameItem || hasExistingData) {
                                    // Preserve existing/edited rate & qty; Tally Enter nav advances naturally (Godown defaults to Main Location)
                                    setInlineItemDropdownRowId(null);
                                  } else if (r.description.trim() && picked) {
                                    e.preventDefault();
                                    applyStockItemToRow(r.id, picked, true);
                                    setInlineItemDropdownRowId(null);
                                  } else {
                                    setInlineItemDropdownRowId(null);
                                  }
                                }
                              }}
                              placeholder="Search Item, HSN, GST%, Price or Cost (↑/↓ + Enter)..."
                              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm font-semibold text-slate-900 focus:border-[#4c3cce] focus:outline-none focus:ring-2 focus:ring-[#4c3cce]/15 resize-y leading-snug"
                            />
                            {inlineItemDropdownRowId === r.id && (() => {
                              const inlineHits = filterAndRankStockItemsFuzzy(r.description).slice(0, 12);
                              if (inlineHits.length === 0 && !r.description.trim()) return null;
                              return (
                                <div className="absolute left-0 top-full mt-1 z-40 w-[340px] sm:w-[460px] max-h-72 overflow-y-auto overscroll-contain rounded-xl border-2 border-[#4c3cce]/70 bg-white shadow-2xl divide-y divide-slate-100 text-xs">
                                  <div className="px-2.5 py-1.5 bg-[#1c1f2e] text-white flex items-center justify-between text-[10px] font-bold sticky top-0 z-10">
                                    <span>Row #{index + 1} • List of Stock Items ({inlineHits.length})</span>
                                    <button
                                      type="button"
                                      onMouseDown={(ev) => {
                                        ev.preventDefault();
                                        setInlineItemDropdownRowId(null);
                                        openCreateStockItemModal(r);
                                      }}
                                      className="text-amber-300 hover:underline"
                                    >
                                      + New Item
                                    </button>
                                  </div>
                                  {inlineHits.map((it, idx) => {
                                    const isHi = idx === Math.min(rightPanelHighlightIdx, Math.max(0, inlineHits.length - 1));
                                    const m = getItemDisplayMetrics(it);
                                    return (
                                      <button
                                        key={it.id}
                                        type="button"
                                        onMouseDown={(ev) => {
                                          ev.preventDefault();
                                          applyStockItemToRow(r.id, it);
                                          setInlineItemDropdownRowId(null);
                                        }}
                                        onMouseEnter={() => setRightPanelHighlightIdx(idx)}
                                        className={`w-full px-3 py-2 text-left transition ${
                                          isHi ? "bg-[#4c3cce] text-white border-l-4 border-l-amber-400" : "hover:bg-indigo-50 text-slate-900"
                                        }`}
                                      >
                                        <div className="flex items-start justify-between gap-2">
                                          <div className="min-w-0 flex-1">
                                            <div className="font-semibold truncate">{it.name}</div>
                                            <div className={`text-[10px] font-mono truncate ${isHi ? "text-indigo-100" : "text-slate-600"}`}>
                                              HSN: <strong>{it.hsn_code || "—"}</strong> • GST: <strong>{m.gstRate}%</strong> • {it.sku}
                                            </div>
                                          </div>
                                          <div className="shrink-0 text-right font-mono leading-tight">
                                            <div className={`font-bold text-[11px] ${isHi ? "text-emerald-200" : "text-emerald-700"}`}>
                                              {m.primaryQty.toLocaleString("en-IN", { maximumFractionDigits: 3 })} {m.primaryUnit}
                                            </div>
                                            {m.altQtyText && (
                                              <div className={`text-[9.5px] ${isHi ? "text-amber-200" : "text-indigo-700"}`}>
                                                {m.altQtyText}
                                              </div>
                                            )}
                                          </div>
                                        </div>
                                        <div className={`mt-1 grid grid-cols-4 gap-1 rounded px-1.5 py-0.5 text-[9.5px] font-mono ${isHi ? "bg-white/15 text-white" : "bg-slate-50 text-slate-700 border border-slate-200/80"}`}>
                                          <span className="truncate">Avg P: <strong>{m.avgSaleRate > 0 ? `₹${m.avgSaleRate.toLocaleString("en-IN")}` : "—"}</strong></span>
                                          <span className="truncate">LP P: <strong>{m.lastPurchPrice > 0 ? `₹${m.lastPurchPrice.toLocaleString("en-IN")}` : "—"}</strong></span>
                                          <span className="truncate">Avg C: <strong>{m.avgCost > 0 ? `₹${m.avgCost.toFixed(2)}` : "—"}</strong></span>
                                          <span className="truncate">LP C: <strong>{m.lastPurchCost > 0 ? `₹${m.lastPurchCost.toLocaleString("en-IN")}` : "—"}</strong></span>
                                        </div>
                                      </button>
                                    );
                                  })}
                                  {inlineHits.length === 0 && (
                                    <button
                                      type="button"
                                      onMouseDown={(ev) => {
                                        ev.preventDefault();
                                        setInlineItemDropdownRowId(null);
                                        openCreateStockItemModal(r);
                                      }}
                                      className="w-full px-3 py-2.5 text-left font-semibold text-[#4c3cce] hover:bg-indigo-50"
                                    >
                                      + Create New Stock Item &ldquo;{r.description.trim()}&rdquo;
                                    </button>
                                  )}
                                </div>
                              );
                            })()}
                          </div>
                          {isGstActive && (
                            <button
                              type="button"
                              onClick={() => suggestHsnForRow(r)}
                              title="ML Suggest HSN & GST Rate"
                              className="shrink-0 rounded-lg border border-slate-200 bg-slate-50 p-2 text-[#4c3cce] hover:bg-indigo-50"
                            >
                              <Wand2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-500">
                          <span className="rounded bg-slate-100 px-1.5 py-0.5 text-slate-700 font-medium">
                            {r.godown || "Main Location"}
                          </span>
                          {isGstActive && (
                            <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[#4c3cce] font-medium">
                              {isSales ? "Tax Ledger" : "Credit Ledger"}:{" "}
                              {taxLedgers.find((t) => t.id === (r.taxLedgerId || resolvedGstLedgerId))?.name ||
                                (isSales ? "Output GST" : "Input GST")}
                            </span>
                          )}
                          <label
                            className={`inline-flex items-center gap-1 cursor-pointer rounded border px-1.5 py-0.5 font-semibold transition ${
                              r.showExtraDesc
                                ? "border-indigo-300 bg-indigo-50 text-[#4c3cce]"
                                : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                            }`}
                          >
                            <input
                              type="checkbox"
                              tabIndex={-1}
                              checked={Boolean(r.showExtraDesc)}
                              onChange={(e) => updateRow(r.id, { showExtraDesc: e.target.checked })}
                              className="accent-[#4c3cce]"
                            />
                            + Description
                          </label>
                          <button
                            type="button"
                            onClick={() => setAllocRowId(r.id)}
                            className="font-semibold text-[#4c3cce] hover:underline"
                          >
                            Edit Qty / Godowns / GST →
                          </button>
                          {(() => {
                            const matched = inventoryItems.find(
                              (it) => it.name.trim().toLowerCase() === r.description.trim().toLowerCase()
                            );
                            return (
                              <>
                                {r.description.trim() && (
                                  <button
                                    type="button"
                                    onClick={() => setItemHistoryModalName(r.description.trim())}
                                    title="Shortcut: Alt+H (View Sales, Purchase, Max/Min Rate & HSN/GST History)"
                                    className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 font-semibold text-[#4c3cce] hover:bg-indigo-100"
                                  >
                                    History <kbd className="font-mono text-[9px]">Alt+H</kbd>
                                  </button>
                                )}
                                {matched && (
                                  <button
                                    type="button"
                                    onClick={() => openEditStockItemModal(matched)}
                                    className="rounded border border-slate-300 bg-white px-1.5 py-0.5 font-semibold text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
                                  >
                                    Edit Item
                                  </button>
                                )}
                              </>
                            );
                          })()}
                        </div>
                        {r.showExtraDesc && (
                          <textarea
                            rows={2}
                            value={r.extraDescription ?? ""}
                            onChange={(e) => updateRow(r.id, { extraDescription: e.target.value })}
                            placeholder="Write item description / serial no. / specification (shown on bill & PDF)..."
                            className="mt-1.5 w-full rounded-lg border border-indigo-200 bg-indigo-50/30 px-2.5 py-1.5 text-xs text-slate-800 focus:border-[#4c3cce] focus:outline-none"
                          />
                        )}
                      </td>

                      {isGstActive && (
                        <td className="py-2.5 px-1.5 text-center align-top">
                          <div className="flex items-center justify-center gap-1">
                            <input
                              value={extractCleanHsCode(r.hsnCode)}
                              onChange={(e) => {
                                const clean = extractCleanHsCode(e.target.value);
                                const hit = clean.length >= 4 ? lookupHsnByCode(clean) : null;
                                updateRow(r.id, {
                                  hsnCode: clean,
                                  manualHsn: true,
                                  ...(hit ? { hsnDescription: hit.description, gstRate: String(hit.gstRate) } : {}),
                                });
                              }}
                              maxLength={8}
                              tabIndex={extractCleanHsCode(r.hsnCode) ? -1 : 0}
                              placeholder="HSN"
                              title={r.hsnDescription ? `HSN Description: ${r.hsnDescription}` : "HS Code (auto-populates HSN description on entry)"}
                              className="w-20 rounded border border-slate-300 bg-white px-1.5 py-1 text-center font-mono text-xs font-bold text-slate-800 focus:border-[#4c3cce] focus:outline-none"
                            />
                            <button
                              type="button"
                              onClick={() => setConfigRowId(r.id)}
                              title="Configure Tax Ledger & Full GST Details"
                              className="text-[10px] text-slate-400 hover:text-[#4c3cce]"
                            >
                              ⚙
                            </button>
                          </div>
                        </td>
                      )}

                      {isGstActive && (
                        <td
                          onClick={() => setConfigRowId(r.id)}
                          className="py-3 px-2 text-center font-mono text-xs font-semibold text-[#4c3cce] whitespace-nowrap cursor-pointer hover:underline"
                          title="Click to edit GST % & Tax Ledger"
                        >
                          {r.gstPct}%
                        </td>
                      )}

                      {(() => {
                        const key = r.description.trim().toLowerCase();
                        const hist = itemLastRateMap.get(key);
                        const lastRateVal = isSales ? hist?.lastSale ?? 0 : hist?.lastPurch ?? 0;
                        const dutyMult =
                          isImportExportContext && Number(r.customDutyRate || 0) > 0
                            ? 1 + Number(r.customDutyRate) / 100
                            : 1;
                        const currentRateBase = Number((r.rateNum * computed.fxRate * dutyMult).toFixed(2));
                        const altSpecs = getItemAltSpecs(r.description, r.unit);
                        const firstAlt =
                          (r.altUnit
                            ? altSpecs.find((s) => normalizeUnitSymbol(s.unit) === normalizeUnitSymbol(r.altUnit || ""))
                            : undefined) ??
                          altSpecs.find((s) => normalizeUnitSymbol(s.unit) !== normalizeUnitSymbol(r.unit));
                        const cleanAltRaw = (r.altUnit || firstAlt?.unit || "")
                          .replace(/[\u0000-\u001F\u007F]+/g, "")
                          .trim();
                        const altUnitDisplay = /^(NONE|NOT\s*APPLICABLE|N\/?A|NIL|-)$/i.test(cleanAltRaw) ? "" : cleanAltRaw;
                        const autoAltVal = altUnitDisplay
                          ? computeAutoAltForQty({
                              itemName: r.description,
                              primaryQty: r.qtyNum,
                              primaryUnit: r.unit,
                              preferredAltUnit: altUnitDisplay,
                              manualOverride: r.altManualOverride,
                              currentAltQty: r.altQty || r.extraUnitValues?.[altUnitDisplay],
                            }).altQty
                          : "";
                        const altDisplayQty = (r.altQty || r.extraUnitValues?.[altUnitDisplay] || autoAltVal || "").trim();
                        return (
                          <>
                            <td
                              onClick={() => setAllocRowId(r.id)}
                              className="hidden 2xl:table-cell py-2.5 px-1 text-right font-mono text-[11px] font-semibold text-rose-700 whitespace-nowrap cursor-pointer hover:underline"
                              title="Click to view Party Rate History Drilldown"
                            >
                              {lastRateVal > 0 ? formatInr(lastRateVal) : "—"}
                            </td>
                            <td
                              onClick={() => setAllocRowId(r.id)}
                              className="hidden 2xl:table-cell py-2.5 px-1 text-right font-mono text-[11px] font-semibold text-rose-700 whitespace-nowrap cursor-pointer"
                              title="Current Landed Rate in Primary Currency"
                            >
                              {formatInr(currentRateBase)}
                              {altUnitDisplay && (
                                <div className="text-[10px] font-normal text-indigo-700">
                                  /{r.rateUnitCode || r.unit}
                                </div>
                              )}
                            </td>
                            <td className="py-2 px-1 text-right font-mono text-xs font-semibold text-slate-900">
                              <div className="flex items-center justify-end gap-0.5 whitespace-nowrap">
                                <input
                                  type="number"
                                  step="0.0001"
                                  min={0}
                                  value={r.qty}
                                  onChange={(e) => {
                                    const nextQty = e.target.value;
                                    const qtyNum = Math.max(0, Number(nextQty) || 0);
                                    const firstGd = r.godowns?.[0];
                                    const nextGodowns = firstGd
                                      ? [{ ...firstGd, qty: nextQty }, ...r.godowns.slice(1)]
                                      : [{ id: `gd_${r.id}`, godown: r.godown || "Main Location", qty: nextQty, rate: r.rate || "0", unit: r.unit }];
                                    const autoAlt = computeAutoAltForQty({
                                      itemName: r.description,
                                      primaryQty: qtyNum,
                                      primaryUnit: r.unit,
                                      preferredAltUnit: r.altUnit,
                                      manualOverride: r.altManualOverride,
                                      currentAltQty: r.altQty,
                                    });
                                    updateRow(r.id, {
                                      qty: nextQty,
                                      godowns: nextGodowns,
                                      ...(autoAlt.altUnit && !r.altManualOverride
                                        ? { altQty: autoAlt.altQty, altUnit: autoAlt.altUnit, altSourceLabel: autoAlt.altSourceLabel }
                                        : {}),
                                    });
                                  }}
                                  aria-label="Row Quantity"
                                  className="w-14 rounded border border-slate-300 bg-white px-1 py-1 text-right font-mono text-[11px] font-bold text-slate-900 focus:border-[#4c3cce] focus:outline-none"
                                />
                                <button
                                  type="button"
                                  onClick={() => setAllocRowId(r.id)}
                                  className="text-xs uppercase text-slate-600 font-bold hover:text-[#4c3cce]"
                                  title="Click to edit Alternate Unit & Godowns"
                                >
                                  {r.unit}
                                </button>
                              </div>
                              {altUnitDisplay && (
                                <div className="mt-1 flex items-center justify-end gap-1 whitespace-nowrap">
                                  <span className="text-[9px] font-semibold text-indigo-600" title="Auto-average alternate unit (type to override, or press Enter to keep average)">
                                    Alt:
                                  </span>
                                  <input
                                    type="number"
                                    step="0.0001"
                                    min={0}
                                    value={r.altQty !== "" ? r.altQty : autoAltVal}
                                    onChange={(e) => {
                                      const nextAlt = e.target.value;
                                      const trimmed = nextAlt.trim();
                                      if (!trimmed) {
                                        const autoRecalc = computeAutoAltForQty({
                                          itemName: r.description,
                                          primaryQty: r.qtyNum,
                                          primaryUnit: r.unit,
                                          preferredAltUnit: altUnitDisplay,
                                          manualOverride: false,
                                        });
                                        updateRow(r.id, {
                                          altQty: "",
                                          altUnit: altUnitDisplay,
                                          altManualOverride: false,
                                          altSourceLabel: autoRecalc.altSourceLabel || "Auto-Average",
                                          extraUnitValues: {
                                            ...r.extraUnitValues,
                                            [altUnitDisplay]: autoRecalc.altQty || "",
                                          },
                                        });
                                      } else {
                                        updateRow(r.id, {
                                          altQty: nextAlt,
                                          altUnit: altUnitDisplay,
                                          altManualOverride: true,
                                          altSourceLabel: "Manual Override",
                                          extraUnitValues: {
                                            ...r.extraUnitValues,
                                            [altUnitDisplay]: nextAlt,
                                          },
                                        });
                                      }
                                    }}
                                    aria-label={`Alternate Qty (${altUnitDisplay})`}
                                    placeholder={autoAltVal || "Avg"}
                                    className="w-12 rounded border border-indigo-200 bg-indigo-50/50 px-1 py-0.5 text-right font-mono text-[10px] font-bold text-indigo-800 focus:border-[#4c3cce] focus:outline-none"
                                  />
                                  <span className="text-[10px] font-bold text-indigo-700 uppercase">
                                    {altUnitDisplay}
                                  </span>
                                </div>
                              )}
                            </td>
                          </>
                        );
                      })()}

                      <td className="py-2 px-1 text-right font-mono text-sm font-medium text-slate-800 whitespace-nowrap">
                        <div className="inline-flex items-center justify-end gap-0.5">
                          <span className="text-[11px] text-slate-500 font-bold">{activeCurrency.symbol}</span>
                          <input
                            type="number"
                            step="0.0001"
                            min={0}
                            value={r.rate}
                            onChange={(e) => {
                              const nextRate = e.target.value;
                              const nextGodowns = r.godowns.map((g) => ({ ...g, rate: nextRate }));
                              updateRow(r.id, { rate: nextRate, godowns: nextGodowns });
                            }}
                            aria-label={`Rate in ${activeCurrency.code}`}
                            className="w-[74px] rounded border border-slate-300 bg-white px-1 py-1 text-right font-mono text-xs font-bold text-slate-900 focus:border-[#4c3cce] focus:outline-none"
                          />
                        </div>
                        <div className="text-[10px] text-slate-500">
                          per {r.rateUnitCode || r.unit}
                        </div>
                        {activeCurrency.isSecondary && (
                          <div className="mt-1 inline-flex items-center justify-end gap-1">
                            <span className="text-[10px] font-bold text-emerald-700">= {primaryCurrency.symbol}</span>
                            <input
                              type="number"
                              step="0.01"
                              min={0}
                              value={
                                inlineEditCell?.rowId === r.id && inlineEditCell.field === "inrRate"
                                  ? inlineEditCell.val
                                  : r.rateNum * computed.fxRate > 0
                                    ? String(Number((r.rateNum * computed.fxRate).toFixed(2)))
                                    : ""
                              }
                              onFocus={() =>
                                setInlineEditCell({
                                  rowId: r.id,
                                  field: "inrRate",
                                  val: r.rateNum * computed.fxRate > 0 ? String(Number((r.rateNum * computed.fxRate).toFixed(2))) : "",
                                })
                              }
                              onBlur={() => setInlineEditCell((cur) => (cur?.rowId === r.id && cur.field === "inrRate" ? null : cur))}
                              onChange={(e) => {
                                const raw = e.target.value;
                                setInlineEditCell({ rowId: r.id, field: "inrRate", val: raw });
                                const inrVal = Number(raw);
                                const fxRateStr =
                                  raw.trim() === ""
                                    ? ""
                                    : Number.isFinite(inrVal) && computed.fxRate > 0
                                      ? String(Number((inrVal / computed.fxRate).toFixed(6)))
                                      : r.rate;
                                const nextGodowns = r.godowns.map((g) => ({ ...g, rate: fxRateStr }));
                                updateRow(r.id, { rate: fxRateStr, godowns: nextGodowns });
                              }}
                              aria-label="Equivalent Rate in INR"
                              title="Enter ₹ rate directly to auto-convert into Foreign Currency"
                              className="w-20 rounded border border-emerald-200 bg-emerald-50/50 px-1 py-0.5 text-right font-mono text-[10px] font-bold text-emerald-800 focus:border-emerald-500 focus:outline-none"
                            />
                          </div>
                        )}
                      </td>

                      <td className="py-2 px-1 text-right font-mono text-xs font-bold text-slate-900 whitespace-nowrap">
                        {(() => {
                          const billQ = r.pricedPerAlt ? r.altQtyNum : r.qtyNum;
                          const safeQ = billQ > 0 ? billQ : 1;
                          const fxAmtVal =
                            inlineEditCell?.rowId === r.id && inlineEditCell.field === "fxTotal"
                              ? inlineEditCell.val
                              : r.txValue > 0
                                ? String(Number(r.txValue.toFixed(2)))
                                : "";
                          const inrAmtNum = Number((r.txValue * computed.fxRate).toFixed(2));
                          const inrAmtVal =
                            inlineEditCell?.rowId === r.id && inlineEditCell.field === "inrTotal"
                              ? inlineEditCell.val
                              : inrAmtNum > 0
                                ? String(inrAmtNum)
                                : "";
                          return (
                            <div className="space-y-1">
                              <div className="inline-flex items-center justify-end gap-1">
                                <span className="text-[11px] text-slate-500 font-bold">{activeCurrency.symbol}</span>
                                <input
                                  type="number"
                                  step="0.01"
                                  min={0}
                                  value={fxAmtVal}
                                  onFocus={() =>
                                    setInlineEditCell({
                                      rowId: r.id,
                                      field: "fxTotal",
                                      val: r.txValue > 0 ? String(Number(r.txValue.toFixed(2))) : "",
                                    })
                                  }
                                  onBlur={() =>
                                    setInlineEditCell((cur) => (cur?.rowId === r.id && cur.field === "fxTotal" ? null : cur))
                                  }
                                  onChange={(e) => {
                                    const raw = e.target.value;
                                    setInlineEditCell({ rowId: r.id, field: "fxTotal", val: raw });
                                    const amt = Number(raw);
                                    const nextRate =
                                      raw.trim() === ""
                                        ? ""
                                        : Number.isFinite(amt)
                                          ? String(Number((amt / safeQ).toFixed(6)))
                                          : r.rate;
                                    const nextGodowns = r.godowns.map((g) => ({ ...g, rate: nextRate }));
                                    updateRow(r.id, { rate: nextRate, godowns: nextGodowns });
                                  }}
                                  aria-label={`Amount in ${activeCurrency.code}`}
                                  title={`Total goods value in ${activeCurrency.code} (auto-updates rate & INR)`}
                                  className="w-[74px] rounded border border-slate-300 bg-white px-1 py-1 text-right font-mono text-[11px] font-bold text-slate-900 focus:border-[#4c3cce] focus:outline-none"
                                />
                              </div>
                              {activeCurrency.isSecondary && (
                                <div className="inline-flex items-center justify-end gap-1">
                                  <span className="text-[10px] font-bold text-[#4c3cce]">= ₹</span>
                                  <input
                                    type="number"
                                    step="0.01"
                                    min={0}
                                    value={inrAmtVal}
                                    onFocus={() =>
                                      setInlineEditCell({
                                        rowId: r.id,
                                        field: "inrTotal",
                                        val: inrAmtNum > 0 ? String(inrAmtNum) : "",
                                      })
                                    }
                                    onBlur={() =>
                                      setInlineEditCell((cur) => (cur?.rowId === r.id && cur.field === "inrTotal" ? null : cur))
                                    }
                                    onChange={(e) => {
                                      const raw = e.target.value;
                                      setInlineEditCell({ rowId: r.id, field: "inrTotal", val: raw });
                                      const inrTotal = Number(raw);
                                      const nextRate =
                                        raw.trim() === ""
                                          ? ""
                                          : Number.isFinite(inrTotal) && computed.fxRate > 0
                                            ? String(Number((inrTotal / computed.fxRate / safeQ).toFixed(6)))
                                            : r.rate;
                                      const nextGodowns = r.godowns.map((g) => ({ ...g, rate: nextRate }));
                                      updateRow(r.id, { rate: nextRate, godowns: nextGodowns });
                                    }}
                                    aria-label="Total Amount in INR"
                                    title="Total goods value in ₹ INR (press Enter to accept or type INR amount directly)"
                                    className="w-24 rounded border border-indigo-200 bg-indigo-50/50 px-1.5 py-0.5 text-right font-mono text-[11px] font-bold text-[#4c3cce] focus:border-[#4c3cce] focus:outline-none"
                                  />
                                </div>
                              )}
                              {!isSales && activeCurrency.isSecondary && r.useCustomTaxable && Number(r.customTaxableValue) > 0 ? (
                                <div className="text-[10px] font-semibold text-indigo-700">
                                  BOE Assess: ₹{formatInr(Number(r.customTaxableValue))} • IGST {r.gstPct}%
                                </div>
                              ) : r.gstAmt > 0 && (
                                <div className="text-[10px] font-normal text-slate-500">
                                  {!isSales && activeCurrency.isSecondary
                                    ? `Customs IGST ${r.gstPct}% (separate from supplier bill)`
                                    : `Incl. GST: ${activeCurrency.symbol}${formatInr(r.lineTotal)}${activeCurrency.isSecondary ? ` (= ₹${formatInr(Number((r.lineTotal * computed.fxRate).toFixed(2)))})` : ""}`}
                                </div>
                              )}
                            </div>
                          );
                        })()}
                      </td>

                      <td className="py-2.5 px-2 text-center">
                        <div className="flex items-center justify-center gap-1">
                          {isGstActive && (
                            <button
                              type="button"
                              title="Item Taxability, Sec 15 & RCM Settings"
                              onClick={() => setConfigRowId(r.id)}
                              className="p-1 text-slate-400 hover:text-[#4c3cce]"
                            >
                              <Settings2 className="h-4 w-4" />
                            </button>
                          )}
                          {rows.length > 1 && (
                            <button
                              type="button"
                              onClick={() => setRows((prev) => prev.filter((x) => x.id !== r.id))}
                              className="p-1 text-slate-400 hover:text-rose-600"
                            >
                              <Trash2 className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="p-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  const existingBlank = rows.find((x) => isBlankItemRow(x));
                  if (existingBlank) {
                    setActiveItemPickerRowId(existingBlank.id);
                    setRightPanelMode("ITEMS");
                    setInlineItemDropdownRowId(existingBlank.id);
                    requestAnimationFrame(() => {
                      const el = invoiceFormRef.current?.querySelector<HTMLTextAreaElement>(
                        `tr[data-item-row-id="${existingBlank.id}"] textarea`
                      );
                      el?.focus();
                    });
                    return;
                  }
                  const fresh = makeEmptyItemRow();
                  setRows((prev) => [...pruneExtraBlankRows(prev), fresh]);
                  setActiveItemPickerRowId(fresh.id);
                  setInlineItemDropdownRowId(fresh.id);
                  requestAnimationFrame(() => {
                    const el = invoiceFormRef.current?.querySelector<HTMLTextAreaElement>(
                      `tr[data-item-row-id="${fresh.id}"] textarea`
                    );
                    el?.focus();
                  });
                }}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 rounded-lg border border-dashed border-[#4c3cce] bg-indigo-50/40 px-4 py-2 text-xs font-semibold text-[#4c3cce] hover:bg-indigo-50"
              >
                <Plus className="h-4 w-4" /> Add Item
              </button>
              <div className="text-xs text-slate-600 flex flex-wrap items-center gap-3 font-mono">
                <span>
                  Total Qty:{" "}
                  <strong className="text-slate-900">
                    {computed.rowDetails.reduce((s, r) => s + r.qtyNum, 0)} {computed.rowDetails[0]?.unit || "pcs"}
                  </strong>
                </span>
                <span>
                  Subtotal ({rows.length} {rows.length === 1 ? "item" : "items"}):{" "}
                  <strong className="text-slate-900">
                    {activeCurrency.symbol}
                    {formatInr(computed.itemsSubtotal)}
                  </strong>
                  {activeCurrency.isSecondary && (
                    <span className="ml-1 text-indigo-800 font-bold">
                      @ {primaryCurrency.symbol}
                      {computed.fxRate}/{activeCurrency.symbol} = {primaryCurrency.symbol}
                      {formatInr(Number((computed.itemsSubtotal * computed.fxRate).toFixed(2)))}
                    </span>
                  )}
                </span>
              </div>
            </div>
          </div>

          {/* Card 3: Bottom 2 Columns — Additional Ledgers / Notes (Left) + Totals Summary (Right) */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            {/* Left: Additional Ledgers + Collapsible Notes/EWB/Drive */}
            <div className="lg:col-span-7 bg-white border border-slate-200 rounded-xl p-4 shadow-sm space-y-4">
              {/* Unlimited Additional Ledgers (Charges / Discounts) */}
              <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h4 className="text-xs font-bold uppercase tracking-wider text-slate-600">
                      Additional Ledgers (Charges &amp; Discounts)
                    </h4>
                    <p className="text-[11px] text-slate-500">
                      Add Shipping, Packing, Installation, Discount or any GL Ledger directly to this invoice.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => addAdditionalLedgerRow("CHARGE")}
                      className="rounded-lg border border-[#4c3cce]/30 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-[#4c3cce] hover:bg-indigo-100"
                    >
                      + Add Charge Ledger
                    </button>
                    <button
                      type="button"
                      onClick={() => addAdditionalLedgerRow("DISCOUNT")}
                      className="rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                    >
                      + Add Discount
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setEditingAccountId(null);
                        setNewLedgerName("");
                        setNewLedgerGroup("EXPENSE");
                        setShowNewLedgerModal("ADD_ROW");
                      }}
                      className="text-xs font-semibold text-slate-600 hover:text-[#4c3cce]"
                    >
                      + New Ledger
                    </button>
                  </div>
                </div>

                {additionalLedgers.length > 0 && (
                  <div className="space-y-2 border border-slate-200 rounded-lg p-3 bg-slate-50/70">
                    {additionalLedgers.map((add) => (
                      <div key={add.id} className="space-y-1.5 border-b border-slate-200/70 pb-2 last:border-b-0 last:pb-0">
                        <div className="grid grid-cols-12 gap-2 items-center text-xs">
                          <select
                            value={add.kind}
                            onChange={(e) =>
                              setAdditionalLedgers((p) =>
                                p.map((x) => (x.id === add.id ? { ...x, kind: e.target.value as "CHARGE" | "DISCOUNT" } : x))
                              )
                            }
                            className="col-span-3 sm:col-span-2 rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-semibold"
                          >
                            <option value="CHARGE">+ Charge</option>
                            <option value="DISCOUNT">- Discount</option>
                          </select>
                          <select
                            value={add.accountId}
                            onChange={(e) => {
                              const acc = accounts.find((a) => a.id === e.target.value);
                              setAdditionalLedgers((p) =>
                                p.map((x) =>
                                  x.id === add.id
                                    ? { ...x, accountId: e.target.value, label: acc?.name ?? x.label }
                                    : x
                                )
                              );
                            }}
                            className="col-span-9 sm:col-span-4 rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-medium"
                          >
                            {additionalEligibleLedgers.map((a) => (
                              <option key={a.id} value={a.id}>
                                {a.name} ({a.gl_code})
                              </option>
                            ))}
                          </select>
                          <input
                            value={add.label}
                            onChange={(e) =>
                              setAdditionalLedgers((p) =>
                                p.map((x) => (x.id === add.id ? { ...x, label: e.target.value } : x))
                              )
                            }
                            placeholder="Label (e.g. Shipping / Packing)"
                            className="col-span-5 sm:col-span-3 rounded-lg border border-slate-300 bg-white px-2 py-1.5"
                          />
                          <input
                            type="number"
                            step="0.01"
                            value={add.amount}
                            onChange={(e) =>
                              setAdditionalLedgers((p) =>
                                p.map((x) => (x.id === add.id ? { ...x, amount: e.target.value } : x))
                              )
                            }
                            placeholder="0.00"
                            className="col-span-4 sm:col-span-2 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-right font-mono font-semibold"
                          />
                          <button
                            type="button"
                            onClick={() => setAdditionalLedgers((p) => p.filter((x) => x.id !== add.id))}
                            className="col-span-3 sm:col-span-1 text-center text-slate-400 hover:text-rose-600"
                          >
                            <Trash2 className="h-4 w-4 mx-auto" />
                          </button>
                        </div>
                        {isGstActive && (
                          <div className="flex flex-wrap items-center gap-3 text-[11px] pl-1 text-slate-600">
                            <label className="inline-flex items-center gap-1 cursor-pointer font-medium">
                              <input
                                type="checkbox"
                                checked={add.isTaxable}
                                onChange={(e) =>
                                  setAdditionalLedgers((p) =>
                                    p.map((x) => (x.id === add.id ? { ...x, isTaxable: e.target.checked } : x))
                                  )
                                }
                                className="accent-[#4c3cce]"
                              />
                              GST Applicable
                            </label>
                            {add.isTaxable && (
                              <>
                                <select
                                  value={add.gstRate}
                                  onChange={(e) =>
                                    setAdditionalLedgers((p) =>
                                      p.map((x) => (x.id === add.id ? { ...x, gstRate: e.target.value } : x))
                                    )
                                  }
                                  className="rounded border border-slate-300 bg-white px-1.5 py-0.5 font-mono"
                                >
                                  <option value="0">0% GST</option>
                                  <option value="5">5% GST</option>
                                  <option value="12">12% GST</option>
                                  <option value="18">18% GST</option>
                                  <option value="28">28% GST</option>
                                  <option value="40">40% GST (GST 2.0)</option>
                                </select>
                                <label className="inline-flex items-center gap-1 cursor-pointer">
                                  <input
                                    type="checkbox"
                                    checked={add.useCustomTaxable}
                                    onChange={(e) =>
                                      setAdditionalLedgers((p) =>
                                        p.map((x) =>
                                          x.id === add.id
                                            ? {
                                                ...x,
                                                useCustomTaxable: e.target.checked,
                                                customTaxableValue: x.customTaxableValue || x.amount,
                                              }
                                            : x
                                        )
                                      )
                                    }
                                    className="accent-[#4c3cce]"
                                  />
                                  Sec 15 Custom Value
                                </label>
                                {add.useCustomTaxable && (
                                  <input
                                    type="number"
                                    step="0.01"
                                    value={add.customTaxableValue}
                                    onChange={(e) =>
                                      setAdditionalLedgers((p) =>
                                        p.map((x) =>
                                          x.id === add.id ? { ...x, customTaxableValue: e.target.value } : x
                                        )
                                      )
                                    }
                                    placeholder="Taxable Basis"
                                    className="w-24 rounded border border-slate-300 bg-white px-2 py-0.5 text-right font-mono"
                                  />
                                )}
                              </>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Notes */}
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Notes / Remarks</label>
                <input
                  value={narration}
                  onChange={(e) => setNarration(e.target.value)}
                  placeholder="Optional invoice notes for customer..."
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                />
              </div>

              {/* Collapsible Toggles: Terms, Transport/EWB, Google Drive Attach */}
              <div className="flex flex-wrap gap-3 text-xs pt-1 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowTermsBox((v) => !v)}
                  className="inline-flex items-center gap-1 font-medium text-[#4c3cce] hover:underline"
                >
                  {showTermsBox ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  Terms &amp; Conditions
                </button>
                {isGstActive && (
                  <>
                    <button
                      type="button"
                      onClick={() => setShowTransportBox((v) => !v)}
                      className="inline-flex items-center gap-1 font-medium text-[#4c3cce] hover:underline"
                    >
                      <Truck className="h-3.5 w-3.5" /> E-Way Bill / Transport
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowEwayPopup(true)}
                      className="inline-flex items-center gap-1 rounded border border-amber-400 bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-950 hover:bg-amber-100"
                    >
                      <Truck className="h-3 w-3" /> {savedInvoice?.eway_bill_no ? `E-Way: ${savedInvoice.eway_bill_no}` : "+ E-Way Bill Details"}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  onClick={() => setShowDriveBox((v) => !v)}
                  className="inline-flex items-center gap-1 font-medium text-[#4c3cce] hover:underline"
                >
                  <Cloud className="h-3.5 w-3.5" /> Attach Bill (Drive / OneDrive / VPS Server)
                </button>
              </div>

              {showTermsBox && (
                <textarea
                  rows={2}
                  value={termsText}
                  onChange={(e) => setTermsText(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 px-3 py-2 text-xs"
                />
              )}

              {showTransportBox && (
                <div className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs">
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      value={ewbVehicleNo}
                      onChange={(e) => setEwbVehicleNo(e.target.value.toUpperCase())}
                      placeholder="Vehicle No (e.g. DL01AB1234)"
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono uppercase"
                    />
                    <input
                      value={lrNo}
                      onChange={(e) => setLrNo(e.target.value)}
                      placeholder="LR / Dispatch Doc No."
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                    />
                    <select
                      value={ewbTransMode}
                      onChange={(e) => setEwbTransMode(e.target.value as typeof ewbTransMode)}
                      className="rounded-lg border border-slate-200 bg-white px-2 py-1.5"
                    >
                      <option value="1">Road</option>
                      <option value="2">Rail</option>
                      <option value="3">Air</option>
                      <option value="4">Ship</option>
                    </select>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="number"
                      min={0}
                      value={cargoWeightKg}
                      onChange={(e) => setCargoWeightKg(e.target.value)}
                      placeholder="Cargo Weight (kg)"
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                    />
                    <input
                      type="number"
                      min={0}
                      step="0.1"
                      value={cargoCbm}
                      onChange={(e) => setCargoCbm(e.target.value)}
                      placeholder="Volume (CBM m³)"
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                    />
                    <input
                      type="date"
                      value={vehicleInsExpiry}
                      onChange={(e) => setVehicleInsExpiry(e.target.value)}
                      title="Vehicle Insurance Expiry Date"
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono"
                    />
                  </div>
                  {(() => {
                    const vehInfo = evaluateVehicleCapacityAndInsurance(
                      ewbVehicleNo,
                      Number(cargoWeightKg || 0),
                      Number(cargoCbm || 0),
                      vehicleInsExpiry
                    );
                    if (!vehInfo) return null;
                    return (
                      <div className="rounded-lg border border-sky-200 bg-sky-50 px-2.5 py-2 text-[11px] space-y-0.5 text-slate-800">
                        <div className="font-bold text-sky-900">
                          {vehInfo.vehicleClass} ({vehInfo.rtoState || vehInfo.vehicleNo})
                        </div>
                        <div>
                          Rated Capacity: <strong>{vehInfo.estimatedPayloadTons ?? 0} MT</strong> ({vehInfo.estimatedPayloadKg} kg) • <strong>{vehInfo.estimatedMaxCbm} CBM</strong> • Size: {vehInfo.typicalDimensionsFt}
                        </div>
                        <div className={vehInfo.insuranceStatus === "EXPIRED" ? "text-rose-700 font-bold" : "text-slate-700"}>
                          Insurance ({vehInfo.insuranceStatus}): {vehInfo.insuranceMessage}
                        </div>
                        {(vehInfo.multiVehicleSuggested || vehInfo.overVolumeSuggested) && (
                          <div className="text-rose-700 font-bold">{vehInfo.note}</div>
                        )}
                      </div>
                    );
                  })()}
                  {isGstActive && (
                    <div className="flex flex-wrap items-center gap-2 pt-1 border-t border-slate-200">
                    <input
                      value={fromPincode}
                      onChange={(e) => setFromPincode(normalizePincode(e.target.value))}
                      maxLength={6}
                      placeholder="From PIN"
                      className="w-24 rounded-lg border border-slate-200 bg-white px-2 py-1 font-mono"
                    />
                    <span className="text-slate-400">→</span>
                    <input
                      value={toPincode}
                      onChange={(e) => setToPincode(normalizePincode(e.target.value))}
                      maxLength={6}
                      placeholder="To PIN"
                      className="w-24 rounded-lg border border-slate-200 bg-white px-2 py-1 font-mono"
                    />
                    <input
                      type="number"
                      min={0}
                      value={ewbDistanceKm}
                      onChange={(e) => setEwbDistanceKm(e.target.value)}
                      placeholder="KM"
                      className="w-20 rounded-lg border border-slate-200 bg-white px-2 py-1 text-right font-mono font-bold"
                    />
                    <button
                      type="button"
                      disabled={distanceBusy}
                      onClick={() => recalculatePinDistance({ bypassCache: true, silent: false })}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#4c3cce] px-2.5 py-1 font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
                    >
                      <RefreshCw className={`h-3 w-3 ${distanceBusy ? "animate-spin" : ""}`} />
                      Recalculate
                    </button>
                    </div>
                  )}
                </div>
              )}

              {showDriveBox && (
                <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 text-xs space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-slate-800">
                      Choose Where to Save {isSales ? "Sales Bill" : "Purchase Bill"} Attachment:
                    </span>
                    <div className="flex flex-wrap gap-1.5">
                      {(
                        [
                          ["VPS_SERVER", "VPS Server (Own Server)"],
                          ["GOOGLE_DRIVE", "Google Drive"],
                          ["ONEDRIVE", "OneDrive"],
                          ["DROPBOX", "Dropbox"],
                          ["SHARE_URL", "Direct Share Link"],
                        ] as const
                      ).map(([pid, label]) => {
                        const connInfo = byosProviders.find((p) => p.provider === pid);
                        const isLinked = connInfo?.connection?.status === "CONNECTED";
                        const active = attachDestination === pid;
                        return (
                          <button
                            key={pid}
                            type="button"
                            onClick={() => setAttachDestination(pid)}
                            className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold border transition ${
                              active
                                ? "bg-[#4c3cce] text-white border-[#4c3cce] shadow-xs"
                                : "bg-white text-slate-700 border-slate-300 hover:bg-slate-100"
                            }`}
                          >
                            {label}
                            {isLinked ? " ✓" : ""}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <div className="text-[11px] text-slate-600">
                    {attachDestination === "VPS_SERVER" ? (
                      <span>
                        File will be uploaded directly &amp; encrypted-access protected on your <strong>VPS Server</strong>.
                      </span>
                    ) : attachDestination === "SHARE_URL" ? (
                      <span>Paste any shareable bill PDF/image link below.</span>
                    ) : byosProviders.find((p) => p.provider === attachDestination)?.connection?.status ===
                      "CONNECTED" ? (
                      <span className="text-emerald-700 font-semibold">
                        ✓ {attachDestination.replace("_", " ")} is linked — upload file directly OR paste share link.
                      </span>
                    ) : (
                      <span className="text-amber-800">
                        {attachDestination.replace("_", " ")} OAuth not linked yet — paste its share link below, connect it in BYOS Cloud Sync, or pick <strong>VPS Server</strong> for direct file upload.
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    {containerStagedFiles.length > 0 && (
                      <div className="sm:col-span-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 py-1.5 text-[11px] text-emerald-950">
                        <span>
                          <strong>✓ {containerStagedFiles.length} Container Doc(s) Staged for Auto-Attach on Save:</strong>{" "}
                          {containerStagedFiles.map((f) => f.name).join(", ")}
                        </span>
                        <button
                          type="button"
                          onClick={() => setContainerStagedFiles([])}
                          className="text-red-700 font-semibold hover:underline"
                        >
                          Clear Staged
                        </button>
                      </div>
                    )}
                    {attachDestination !== "SHARE_URL" && (
                      <input
                        type="file"
                        multiple
                        onChange={(e) => setUploadFiles(e.target.files)}
                        className="sm:col-span-3 text-xs bg-white rounded border border-slate-200 p-1.5"
                      />
                    )}
                    <input
                      value={shareDocName}
                      onChange={(e) => setShareDocName(e.target.value)}
                      placeholder="Or Doc / Bill Label (e.g. Inv_Copy.pdf)"
                      className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                    />
                    <input
                      value={shareDocUrl}
                      onChange={(e) => setShareDocUrl(e.target.value)}
                      placeholder={
                        attachDestination === "ONEDRIVE"
                          ? "https://1drv.ms/... or SharePoint link"
                          : "https://drive.google.com/... or shareable URL"
                      }
                      className="sm:col-span-2 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Right: Clean Invoice Totals Summary */}
            <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl p-4 shadow-sm flex flex-col justify-between space-y-3 text-sm">
              <div className="space-y-2">
                <div className="flex justify-between text-slate-600">
                  <span>Items Taxable Amount</span>
                  <span className="font-mono font-medium text-slate-900">
                    {activeCurrency.symbol}{formatInr(computed.itemsSubtotal)}
                    {activeCurrency.isSecondary && (
                      <span className="ml-1 text-[11px] text-slate-500">(= ₹{formatInr(computed.fobInr)})</span>
                    )}
                  </span>
                </div>

                {computed.additionalChargesPositive > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>Additional Charges</span>
                    <span className="font-mono font-medium text-slate-900">
                      + {activeCurrency.symbol}{formatInr(computed.additionalChargesPositive)}
                    </span>
                  </div>
                )}

                {computed.additionalDiscountsPositive > 0 && (
                  <div className="flex justify-between text-emerald-700">
                    <span>Additional Discounts</span>
                    <span className="font-mono font-medium">
                      − {activeCurrency.symbol}{formatInr(computed.additionalDiscountsPositive)}
                    </span>
                  </div>
                )}

                {isGstActive && (
                  <div className="rounded-lg border border-indigo-100 bg-indigo-50/40 p-2.5 space-y-1.5">
                    <div className="flex flex-col gap-1 text-xs">
                      <span className="font-bold text-[#4c3cce] uppercase text-[10px]">
                        {isSales ? "Tax Ledgers Applied (Output)" : "Input / Credit Tax Ledger (Purchase ITC Only)"}
                      </span>
                      <select
                        value={resolvedGstLedgerId}
                        onChange={(e) => setGstTaxLedgerId(e.target.value)}
                        className="w-full rounded border border-slate-200 bg-white px-2 py-1 text-xs font-medium text-slate-800"
                      >
                        {taxLedgers.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    {!isSales && activeCurrency.isSecondary && (computed.bcdAmt > 0 || computed.swsAmt > 0 || computed.boeIgstItcAmt > 0) ? (
                      <div className="space-y-1 pt-1 text-[11px]">
                        <div className="flex justify-between text-slate-700">
                          <span>GST Taxable Value (AV+BCD+SWS)</span>
                          <span className="font-mono font-bold">₹{formatInr(computed.rowDetails.reduce((s, x) => s + (x.taxableValueInr || 0), 0) || computed.assessableValueInr)}</span>
                        </div>
                        {computed.bcdAmt > 0 && (
                          <div className="flex justify-between text-slate-700">
                            <span>BCD (Customs Duty)</span>
                            <span className="font-mono">₹{formatInr(computed.bcdAmt)}</span>
                          </div>
                        )}
                        {computed.swsAmt > 0 && (
                          <div className="flex justify-between text-slate-700">
                            <span>SWS (Customs Cess)</span>
                            <span className="font-mono">₹{formatInr(computed.swsAmt)}</span>
                          </div>
                        )}
                        <div className="flex justify-between text-slate-900 font-bold">
                          <span>Customs IGST (ITC Eligible)</span>
                          <span className="font-mono">₹{formatInr(computed.boeIgstItcAmt)}</span>
                        </div>
                        <div className="text-[10px] text-amber-800 border-t border-indigo-200/70 pt-1">
                          Total Duty Payable to Customs (separate from supplier bill):{" "}
                          <span className="font-mono font-bold">₹{formatInr(computed.bcdAmt + computed.swsAmt + computed.boeIgstItcAmt + computed.caidcAmt)}</span>
                        </div>
                      </div>
                    ) : isInterState ? (
                      <div className="flex justify-between text-slate-700 text-xs">
                        <span>
                          {accounts.find((t) => t.id === (resolvedIgstLedgerId || resolvedGstLedgerId))?.name ||
                            (isSales ? "Output IGST" : "Input IGST (Credit)")}{" "}
                          (IGST)
                        </span>
                        <span className="font-mono font-bold text-slate-900">₹{formatInr(Number((computed.igstTotal * computed.fxRate).toFixed(2)))}</span>
                      </div>
                    ) : (
                      <>
                        <div className="flex justify-between text-slate-700 text-xs">
                          <span>
                            {accounts.find((t) => t.id === (resolvedCgstLedgerId || resolvedGstLedgerId))?.name ||
                              (isSales ? "Output CGST" : "Input CGST (Credit)")}{" "}
                            — CGST
                          </span>
                          <span className="font-mono font-bold text-slate-900">₹{formatInr(Number((computed.cgstTotal * computed.fxRate).toFixed(2)))}</span>
                        </div>
                        <div className="flex justify-between text-slate-700 text-xs">
                          <span>
                            {accounts.find((t) => t.id === (resolvedSgstLedgerId || resolvedGstLedgerId))?.name ||
                              (isSales ? "Output SGST" : "Input SGST (Credit)")}{" "}
                            — SGST
                          </span>
                          <span className="font-mono font-bold text-slate-900">₹{formatInr(Number((computed.sgstTotal * computed.fxRate).toFixed(2)))}</span>
                        </div>
                      </>
                    )}
                  </div>
                )}

                <div className="flex items-center justify-between text-slate-600 pt-1">
                  <label className="inline-flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={autoRoundOff}
                      onChange={(e) => setAutoRoundOff(e.target.checked)}
                      className="accent-[#4c3cce]"
                    />
                    Auto Round Off
                  </label>
                  {autoRoundOff ? (
                    <span className="font-mono text-xs">{computed.roundVal >= 0 ? "+" : ""}{computed.roundVal.toFixed(2)}</span>
                  ) : (
                    <input
                      type="number"
                      step="0.01"
                      value={manualRoundOff}
                      onChange={(e) => setManualRoundOff(e.target.value)}
                      className="w-20 rounded border border-slate-200 px-2 py-0.5 text-right font-mono text-xs"
                    />
                  )}
                </div>

                {features.tds && (
                  <div className="flex items-center justify-between text-xs text-slate-600">
                    <span>TDS ({tdsSection})</span>
                    <div className="flex items-center gap-1">
                      <input
                        value={tdsSection}
                        onChange={(e) => setTdsSection(e.target.value)}
                        className="w-14 rounded border border-slate-200 px-1.5 py-0.5 text-center"
                      />
                      <select
                        value={tdsRate}
                        onChange={(e) => setTdsRate(e.target.value)}
                        className="rounded border border-slate-200 px-1.5 py-0.5"
                      >
                        <option value="0">0%</option>
                        <option value="1">1%</option>
                        <option value="2">2%</option>
                        <option value="10">10%</option>
                      </select>
                    </div>
                  </div>
                )}

                {/* Auto-selected Custom Duty Ledger ONLY when Import/Export enabled & Custom Duty Rate > 0 */}
                {isImportExportContext && computed.customDutyTotal > 0 && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-2.5 space-y-1.5 text-xs overflow-hidden">
                    <div className="flex flex-col gap-1">
                      <span className="font-bold text-amber-900 uppercase text-[10px]">
                        Custom Duty Ledger (Auto-Selected)
                      </span>
                      <select
                        value={resolvedCustomDutyLedgerId}
                        onChange={(e) => setCustomDutyLedgerId(e.target.value)}
                        className="w-full min-w-0 rounded border border-amber-300 bg-white px-2 py-1 font-medium text-slate-800"
                      >
                        {dutyLedgers.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="flex items-center justify-between text-amber-900">
                      <span>Duty Amount (Time: {customsDateTime.replace("T", " ")})</span>
                      <span className="font-mono font-bold">
                        {primaryCurrency.symbol}
                        {formatInr(computed.customDutyTotal)}
                      </span>
                    </div>
                  </div>
                )}
              </div>

              <div className="border-t border-slate-200 pt-3">
                <div className="flex items-baseline justify-between">
                  <span className="text-base font-bold text-slate-900">
                    Total Amount ({activeCurrency.code})
                  </span>
                  <span className="text-2xl font-extrabold font-mono text-[#4c3cce]">
                    {activeCurrency.symbol}
                    {formatInr(computed.grandTotal)}
                  </span>
                </div>
                {activeCurrency.isSecondary && (
                  <div className="mt-1 rounded bg-indigo-50 px-2 py-1 text-right font-mono text-xs font-bold text-indigo-900">
                    {activeCurrency.symbol}
                    {formatInr(computed.grandTotal)} @ {primaryCurrency.symbol}
                    {computed.fxRate} = {primaryCurrency.symbol}
                    {formatInr(computed.grandTotalPrimary)} ({primaryCurrency.code})
                  </div>
                )}
                <div className="text-[11px] text-slate-500 mt-1 text-right">
                  {amountInIndianWords(activeCurrency.isSecondary ? computed.grandTotalPrimary : computed.grandTotal)}
                </div>
              </div>
            </div>
          </div>

          {/* Saved Banner + E-Way + Sticky Action Bar */}
          {savedInvoice && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-emerald-900">
                <CheckCircle2 className="h-5 w-5 text-emerald-600" />
                Saved Invoice: <span className="font-mono">{savedInvoice.voucher_number}</span>
                {savedInvoice.eway_bill_no && (
                  <span className="rounded bg-white px-2 py-0.5 text-xs font-mono border border-emerald-200">
                    EWB: {savedInvoice.eway_bill_no}
                  </span>
                )}
                {savedInvoice.irn_no && (
                  <span className="rounded bg-white px-2 py-0.5 text-xs font-mono border border-emerald-400 text-emerald-900" title={savedInvoice.irn_no}>
                    IRN: {savedInvoice.irn_no.slice(0, 12)}…
                  </span>
                )}
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setShowPreviewModal(true)}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-800 hover:bg-slate-50"
                >
                  <Eye className="h-3.5 w-3.5" /> Preview
                </button>
                <button
                  type="button"
                  onClick={handleDirectPdfDownload}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#3f31b8]"
                >
                  <FileDown className="h-3.5 w-3.5" /> Download PDF
                </button>
                {isGstActive && isSales && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleGenerateEinvoice()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    <CheckCircle2 className="h-3.5 w-3.5" /> {savedInvoice.irn_no ? "IRN Ready" : "Generate IRN"}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleDirectEwayPdfDownload("nic_portal")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                  title="Download E-Way Bill in exact official NIC portal Part-A / Part-B format with QR & Code 128 barcode"
                >
                  <Truck className="h-3.5 w-3.5" /> E-Way PDF (NIC)
                </button>
                <button
                  type="button"
                  onClick={() => handleDirectEwayPdfDownload("nic_detailed")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-50"
                  title="Download E-Way Bill in Detailed 5-Section Goods & Tax format"
                >
                  Detailed EWB
                </button>
                <button
                  type="button"
                  onClick={handleDirectXmlDownload}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-600 bg-emerald-50 px-3.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                >
                  <Download className="h-3.5 w-3.5" /> Download Tally XML
                </button>
                <button
                  type="button"
                  onClick={handleDirectJsonDownload}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                  title="Download Reference-Only JSON + Vector Archive"
                >
                  <FileDown className="h-3.5 w-3.5" /> Download JSON
                </button>
                {isGstActive && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void handleGenerateEwayBill()}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3.5 py-1.5 text-xs font-semibold text-slate-950 hover:bg-amber-400"
                  >
                    <Truck className="h-3.5 w-3.5" /> Generate E-Way Bill
                  </button>
                )}
              </div>
            </div>
          )}

          {ewbResult && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2 text-xs font-medium text-amber-900">
              {ewbResult}
            </div>
          )}

          <div className="sticky bottom-0 z-10 bg-white/95 backdrop-blur-sm border border-t-2 border-indigo-200 rounded-xl px-3 py-2 shadow-lg flex flex-wrap items-center justify-between gap-2">
            <div className="text-[11px] text-slate-500 hidden md:block truncate">
              Double-entry balanced automatically across Party, Items &amp; Tax accounts.
            </div>
            <div className="flex flex-wrap items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={handleDirectPdfDownload}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                <Printer className="h-3.5 w-3.5" /> PDF
              </button>
              <button
                type="button"
                onClick={handleDirectXmlDownload}
                className="inline-flex items-center gap-1 rounded-lg border border-emerald-600 bg-emerald-50 px-2.5 py-1.5 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100 whitespace-nowrap"
              >
                <Download className="h-3.5 w-3.5" /> Tally XML
              </button>
              <button
                type="button"
                onClick={handleDirectJsonDownload}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-100 whitespace-nowrap"
                title="Download Reference-Only JSON + Vector Archive"
              >
                <FileDown className="h-3.5 w-3.5" /> JSON
              </button>
              <button
                type="button"
                disabled={busy || Boolean(duplicatePartyBillVoucher)}
                onClick={() => handleSaveInvoice(true)}
                className="rounded-lg border border-[#4c3cce] bg-white px-3 py-1.5 text-[11px] font-semibold text-[#4c3cce] hover:bg-indigo-50 disabled:opacity-50 whitespace-nowrap"
              >
                Save &amp; New
              </button>
              <button
                type="button"
                data-tally-accept="true"
                disabled={busy || Boolean(duplicatePartyBillVoucher)}
                onClick={() => handleSaveInvoice(false)}
                className="rounded-lg bg-[#4c3cce] px-3.5 py-1.5 text-[11px] font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50 shadow-sm focus:outline-none focus:ring-4 focus:ring-indigo-300 whitespace-nowrap"
              >
                {busy ? "Saving..." : alteringVoucher ? "Update Invoice (Enter)" : "Save Invoice (Enter)"}
              </button>
            </div>
          </div>
            </>
          )}
        </div>

          {/* ===================== PERSISTENT VIEWPORT-FITTED TALLY RIGHT-SIDE MASTER PANEL (All Voucher Modes) ===================== */}
          <aside
            ref={rightPanelAsideRef}
            style={
              isLgViewport
                ? {
                    top: `${rightPanelTopOffset}px`,
                    height: `${rightPanelHeightPx}px`,
                    maxHeight: `${rightPanelHeightPx}px`,
                  }
                : undefined
            }
            className={`${!isJournal && !isStockJournal && invoiceUiMode === "VISUAL" ? "hidden" : ""} xl:sticky xl:top-[116px] bg-white opacity-100 rounded-xl shadow-2xl overflow-hidden flex flex-col max-h-[75dvh] self-start transition-shadow ${
              isRightPanelFocused
                ? "border-2 border-[#4c3cce] ring-4 ring-[#4c3cce]/20"
                : "border-2 border-slate-300"
            }`}
          >
            <div className={`px-3 py-1.5 flex items-center justify-between shrink-0 text-white ${isRightPanelFocused ? "bg-[#3b2fb0]" : "bg-[#1c1f2e]"}`}>
              <span className="text-[11px] font-bold tracking-wide flex items-center gap-1.5 truncate">
                <Zap className="h-3.5 w-3.5 text-amber-300 shrink-0" />
                {rightPanelMode === "PREDICT"
                  ? "Predictive AI & Rules"
                  : rightPanelMode === "ITEMS"
                    ? "List of Stock Items"
                    : rightPanelMode === "PARTIES"
                      ? "List of Parties / Accounts"
                      : "List of Ledgers"}
              </span>
              <span className={`shrink-0 rounded px-1.5 py-0.5 text-[9.5px] font-mono font-bold ${isRightPanelFocused ? "bg-amber-400 text-slate-950" : "bg-white/20 text-white"}`}>
                {isRightPanelFocused ? "FOCUSED" : voucherType}
              </span>
            </div>

            {/* Compact Right-Side Entry Options Strip (maximizes visible scroll area for items/ledgers) */}
            <div className="px-2 py-1.5 bg-indigo-50/70 border-b border-slate-200 space-y-1 shrink-0 text-[10px]">
              <div className="flex items-center justify-between gap-1 flex-wrap">
                <div className="flex flex-wrap gap-1">
                  {(
                    [
                      ["SALES", "F8 Sale"],
                      ["PURCHASE", "F9 Pur"],
                      ["JOURNAL", "F7 JV"],
                      ["MANUFACTURING", "F10 Stk"],
                    ] as const
                  ).map(([mId, lbl]) => (
                    <button
                      key={mId}
                      type="button"
                      onClick={() => onSwitchVoucherType(mId)}
                      className={`rounded px-1.5 py-0.5 font-bold transition border ${
                        voucherType === mId
                          ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                          : "bg-white text-slate-700 border-slate-200 hover:bg-indigo-100"
                      }`}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
                <span className="font-mono font-bold text-slate-900">
                  {isJournal
                    ? jvTotals.balanced
                      ? `Dr=Cr ₹${formatInr(jvTotals.dr)}`
                      : `Diff ₹${formatInr(Math.abs(jvTotals.dr - jvTotals.cr))}`
                    : `${activeCurrency.symbol}${formatInr(computed.grandTotal)}`}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-1">
                <button
                  type="button"
                  onClick={() => setEnableImportExport((v) => !v)}
                  className={`rounded px-1.5 py-0.5 font-semibold border ${
                    isImportExportContext
                      ? "bg-amber-100 border-amber-300 text-amber-900"
                      : "bg-white border-slate-200 text-slate-600"
                  }`}
                >
                  BOE {isImportExportContext ? "ON" : "OFF"}
                </button>
                <button
                  type="button"
                  onClick={() => setAutoRoundOff((v) => !v)}
                  className={`rounded px-1.5 py-0.5 font-semibold border ${
                    autoRoundOff
                      ? "bg-emerald-50 border-emerald-300 text-emerald-800"
                      : "bg-white border-slate-200 text-slate-600"
                  }`}
                >
                  Round {autoRoundOff ? "ON" : "OFF"}
                </button>
                <button
                  type="button"
                  onClick={() => setShowTransportBox((v) => !v)}
                  className={`rounded px-1.5 py-0.5 font-semibold border ${
                    showTransportBox || realTimeAuto.ewayBillRequired
                      ? "bg-sky-50 border-sky-300 text-sky-900"
                      : "bg-white border-slate-200 text-slate-600"
                  }`}
                >
                  EWB{realTimeAuto.ewayBillRequired ? "!" : ""}
                </button>
                <button
                  type="button"
                  onClick={() => setAutoPredictEnabled((v) => !v)}
                  className={`rounded px-1.5 py-0.5 font-semibold border ${
                    autoPredictEnabled
                      ? "bg-purple-100 border-purple-300 text-purple-900"
                      : "bg-white border-slate-200 text-slate-600"
                  }`}
                >
                  AI {autoPredictEnabled ? "ON" : "OFF"}
                </button>
                <span className="ml-auto text-[9.5px] font-bold text-[#4c3cce] truncate">
                  {realTimeAuto.gstSupplyMode === "IMPORT_BOE_IGST"
                    ? "Import IGST"
                    : realTimeAuto.gstSupplyMode === "INTER_STATE_IGST"
                      ? "IGST"
                      : realTimeAuto.gstSupplyMode === "INTRA_STATE_CGST_SGST"
                        ? "CGST+SGST"
                        : "Non-GST"}
                </span>
              </div>

              {(autoPredictEnabled && realTimeAuto.predictions[0]) && (
                <div className="flex items-center justify-between gap-1 rounded bg-white border border-indigo-200/80 px-1.5 py-0.5">
                  <div className="truncate text-[9.5px] text-slate-700" title={realTimeAuto.predictions[0].reason}>
                    <span className="font-bold text-purple-700">AI ({realTimeAuto.predictions[0].confidence}%):</span>{" "}
                    {realTimeAuto.predictions[0].accountName}
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      isJournal && realTimeAuto.recommendedPair
                        ? applyPredictedJvPair()
                        : applyPredictedLedger(
                            realTimeAuto.predictions[0].accountId,
                            realTimeAuto.predictions[0].preferredSide
                          )
                    }
                    className="shrink-0 rounded bg-[#4c3cce] px-1.5 py-0.5 text-[9.5px] font-bold text-white hover:bg-[#3f31b8]"
                  >
                    {isJournal && realTimeAuto.recommendedPair ? "Pair" : "Apply"}
                  </button>
                </div>
              )}

              {realTimeAuto.tdsSuggestion && Number(tdsRate || 0) === 0 && !isJournal && !isStockJournal && (
                <div className="flex items-center justify-between gap-1 rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[9.5px] text-amber-900">
                  <span className="truncate">
                    TDS {realTimeAuto.tdsSuggestion.section} ({realTimeAuto.tdsSuggestion.ratePct}%)
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setTdsSection(realTimeAuto.tdsSuggestion!.section);
                      setTdsRate(String(realTimeAuto.tdsSuggestion!.ratePct));
                    }}
                    className="shrink-0 rounded bg-amber-500 px-1.5 py-0.5 font-bold text-slate-950"
                  >
                    Apply
                  </button>
                </div>
              )}

              {realTimeAuto.complianceAlerts.slice(0, 1).map((al) => (
                <div
                  key={al.code}
                  className={`flex items-center gap-1 text-[9.5px] leading-tight truncate ${
                    al.severity === "block"
                      ? "text-rose-700 font-bold"
                      : al.severity === "warn"
                        ? "text-amber-800 font-semibold"
                        : "text-slate-600"
                  }`}
                  title={al.message}
                >
                  {al.code === "UOM_LOCK" ? (
                    <Lock className="h-3 w-3 shrink-0 text-amber-700" />
                  ) : (
                    <AlertTriangle className="h-3 w-3 shrink-0" />
                  )}
                  <span className="truncate">{al.message}</span>
                </div>
              ))}
            </div>

            <div className="grid grid-cols-4 border-b border-slate-200 bg-slate-50 text-[10px] font-semibold shrink-0">
              {(["ITEMS", "PARTIES", "LEDGERS", "PREDICT"] as const).map((tab) => (
                <button
                  key={tab}
                  type="button"
                  onClick={() => setRightPanelMode(tab)}
                  className={`py-2 text-center border-b-2 transition ${
                    rightPanelMode === tab
                      ? "border-[#4c3cce] text-[#4c3cce] bg-white"
                      : "border-transparent text-slate-500 hover:text-slate-800"
                  }`}
                >
                  {tab === "ITEMS"
                    ? `Items (${inventoryItems.length})`
                    : tab === "PARTIES"
                      ? `Parties (${parties.length})`
                      : tab === "LEDGERS"
                        ? `GL (${accounts.length})`
                        : `Predict (${realTimeAuto.predictions.length})`}
                </button>
              ))}
            </div>

            <div className="p-1.5 border-b border-slate-200 bg-white flex items-center gap-1.5 shrink-0">
              <input
                value={rightPanelSearch}
                onFocus={() => setIsRightPanelFocused(true)}
                onBlur={() => setTimeout(() => setIsRightPanelFocused(false), 160)}
                onChange={(e) => setRightPanelSearch(e.target.value)}
                onKeyDown={(e) => {
                  const targetRow = rows.find((x) => x.id === activeItemPickerRowId) ?? rows[0];
                  if (rightPanelMode === "ITEMS") {
                    const q = rightPanelSearch.trim() || targetRow?.description.trim() || "";
                    const itemHits = filterAndRankStockItemsFuzzy(q);
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setRightPanelHighlightIdx((i) => (itemHits.length ? (i + 1) % itemHits.length : 0));
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setRightPanelHighlightIdx((i) =>
                        itemHits.length ? (i - 1 + itemHits.length) % itemHits.length : 0
                      );
                    } else if (e.key === "Enter") {
                      e.preventDefault();
                      const picked =
                        itemHits[Math.min(rightPanelHighlightIdx, Math.max(0, itemHits.length - 1))];
                      if (targetRow && picked) {
                        applyStockItemToRow(targetRow.id, picked);
                        setRightPanelSearch("");
                      }
                    }
                  } else if (rightPanelMode === "PARTIES") {
                    const q = rightPanelSearch.trim() || partyQuery.trim();
                    const partyHits = filterAndRankFuzzy(dedupedParties, q, (p) => getPartyFuzzyFields(p));
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setRightPanelHighlightIdx((i) => (partyHits.length ? (i + 1) % partyHits.length : 0));
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setRightPanelHighlightIdx((i) =>
                        partyHits.length ? (i - 1 + partyHits.length) % partyHits.length : 0
                      );
                    } else if (e.key === "Enter") {
                      e.preventDefault();
                      const picked =
                        partyHits[Math.min(rightPanelHighlightIdx, Math.max(0, partyHits.length - 1))];
                      if (picked) {
                        selectExistingParty(picked, true);
                        setRightPanelSearch("");
                      }
                    }
                  } else if (rightPanelMode === "LEDGERS") {
                    const pool = ledgerPanelTarget === "PARTY_GL" ? partyGroupAccounts : primaryGroupAccounts;
                    const ledgerHits = filterAndRankFuzzy(pool, rightPanelSearch.trim(), (a) => [
                      a.name,
                      a.gl_code,
                      a.sub_group,
                      a.parent_group_name,
                    ]);
                    if (e.key === "ArrowDown") {
                      e.preventDefault();
                      setRightPanelHighlightIdx((i) => (ledgerHits.length ? (i + 1) % ledgerHits.length : 0));
                    } else if (e.key === "ArrowUp") {
                      e.preventDefault();
                      setRightPanelHighlightIdx((i) =>
                        ledgerHits.length ? (i - 1 + ledgerHits.length) % ledgerHits.length : 0
                      );
                    } else if (e.key === "Enter") {
                      e.preventDefault();
                      const picked =
                        ledgerHits[Math.min(rightPanelHighlightIdx, Math.max(0, ledgerHits.length - 1))];
                      if (picked) {
                        if (ledgerPanelTarget === "PARTY_GL") setPartyGlId(picked.id);
                        else setMainLedgerId(picked.id);
                        setRightPanelSearch("");
                      }
                    }
                  }
                }}
                placeholder={
                  rightPanelMode === "ITEMS"
                    ? "Fuzzy: Name, HSN, GST%, Pur Price, Avg Cost..."
                    : rightPanelMode === "PARTIES"
                      ? "Fuzzy: Party Name, GSTIN, PAN, Phone..."
                      : rightPanelMode === "PREDICT"
                        ? "Auto-scored from past vouchers + rules..."
                        : "Fuzzy: Ledger Name, Code, Group..."
                }
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1 text-xs focus:border-[#4c3cce] focus:ring-2 focus:ring-[#4c3cce]/20 focus:outline-none"
              />
              {rightPanelSearch && (
                <button
                  type="button"
                  onClick={() => setRightPanelSearch("")}
                  className="text-xs text-slate-400 hover:text-slate-700 px-1"
                >
                  ✕
                </button>
              )}
            </div>

            <div ref={rightPanelListRef} className="flex-1 min-h-0 overflow-y-auto overscroll-contain divide-y divide-slate-100 text-xs">
              {rightPanelMode === "ITEMS" && (() => {
                const targetRow = rows.find((x) => x.id === activeItemPickerRowId) ?? rows[0];
                const q = rightPanelSearch.trim() || targetRow?.description.trim() || "";
                const list = filterAndRankStockItemsFuzzy(q);
                const safeIdx = Math.min(rightPanelHighlightIdx, Math.max(0, list.length - 1));
                return (
                  <>
                    <div data-rp-sticky-hdr="1" className="sticky top-0 z-20 bg-white shadow-sm">
                      <div className="px-2.5 py-1 bg-slate-100 border-b border-slate-300 flex items-center justify-between gap-1.5 text-[10px]">
                        <span className="text-slate-700 font-semibold truncate">
                          Row <strong className="text-[#4c3cce]">#{Math.max(1, rows.findIndex((x) => x.id === targetRow?.id) + 1)}</strong>
                          {q ? (
                            <span className="ml-1 rounded bg-amber-100 border border-amber-300 px-1 py-0 text-amber-950 font-mono">
                              &ldquo;{q.slice(0, 14)}&rdquo; ({list.length})
                            </span>
                          ) : (
                            <span className="ml-1 text-slate-500">({list.length})</span>
                          )}
                        </span>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => setSafeSearchInStockOnly((v) => !v)}
                            className={`rounded border px-1.5 py-0.5 text-[9.5px] font-bold transition ${
                              safeSearchInStockOnly
                                ? "border-emerald-500 bg-emerald-50 text-emerald-800"
                                : "border-slate-300 bg-white text-slate-600 hover:bg-slate-50"
                            }`}
                            title="Safe Search: When ON, only items with available stock (> 0 Qty) are shown"
                          >
                            {safeSearchInStockOnly ? "Safe: >0 Qty" : "All Stock"}
                          </button>
                          <button
                            type="button"
                            onClick={() => openCreateStockItemModal(targetRow)}
                            className="font-bold text-[#4c3cce] hover:underline"
                          >
                            + New
                          </button>
                        </div>
                      </div>
                      <div className="px-2.5 py-1 bg-indigo-50 border-b border-indigo-200 flex items-center justify-between text-[9.5px] font-bold text-slate-700 uppercase tracking-tight">
                        <span>Item Name • HSN • GST%</span>
                        <span>Qty / Alt Unit</span>
                      </div>
                    </div>
                    {list.map((it, idx) => {
                      const isHi = idx === safeIdx;
                      const m = getItemDisplayMetrics(it);
                      return (
                      <div
                        key={it.id}
                        data-rp-idx={idx}
                        onMouseEnter={() => setRightPanelHighlightIdx(idx)}
                        className={`scroll-mt-14 scroll-mb-2 px-2.5 py-2 cursor-pointer border-b border-slate-200 transition ${
                          isHi
                            ? "bg-[#4c3cce] text-white border-l-4 border-l-amber-400 shadow-inner"
                            : "bg-white hover:bg-indigo-50/60 text-slate-900 border-l-4 border-l-transparent"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              if (!targetRow) return;
                              applyStockItemToRow(targetRow.id, it);
                              setRightPanelSearch("");
                            }}
                            className="flex-1 text-left min-w-0"
                          >
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className={`font-bold text-[11.5px] leading-snug truncate ${isHi ? "text-white" : "text-slate-900"}`}>
                                  {it.name}
                                </div>
                                <div className={`text-[10px] font-mono mt-0.5 flex flex-wrap items-center gap-x-1.5 ${isHi ? "text-indigo-100" : "text-slate-600"}`}>
                                  <span>HSN: <strong className={isHi ? "text-white" : "text-slate-900"}>{it.hsn_code || "—"}</strong></span>
                                  <span>•</span>
                                  <span>GST: <strong className={isHi ? "text-amber-200" : "text-[#4c3cce]"}>{m.gstRate}%</strong></span>
                                  <span>•</span>
                                  <span className="truncate max-w-[90px]">{it.sku}</span>
                                </div>
                              </div>
                              <div className="shrink-0 text-right font-mono leading-tight min-w-[78px]">
                                <div className={`font-extrabold text-[11px] ${
                                  m.primaryQty < 0
                                    ? isHi ? "text-rose-200" : "text-rose-700"
                                    : isHi ? "text-emerald-200" : "text-emerald-700"
                                }`}>
                                  {m.primaryQty.toLocaleString("en-IN", { maximumFractionDigits: 3 })} {m.primaryUnit}
                                </div>
                                {m.altQtyText ? (
                                  <div className={`text-[9.5px] font-semibold mt-0.5 ${isHi ? "text-amber-200" : "text-indigo-700"}`}>
                                    {m.altQtyText}
                                  </div>
                                ) : (
                                  <div className={`text-[9px] mt-0.5 ${isHi ? "text-indigo-200/80" : "text-slate-400"}`}>
                                    No alt unit
                                  </div>
                                )}
                              </div>
                            </div>

                            <div className={`mt-1.5 grid grid-cols-4 gap-1 rounded px-1.5 py-1 text-[9.5px] font-mono leading-tight ${
                              isHi
                                ? "bg-white/15 text-white border border-white/20"
                                : "bg-slate-50 text-slate-700 border border-slate-200"
                            }`}>
                              <div className="min-w-0">
                                <div className={`text-[8.5px] uppercase ${isHi ? "text-indigo-100" : "text-slate-500"}`}>Avg Price</div>
                                <div className="font-bold truncate">{m.avgSaleRate > 0 ? `₹${m.avgSaleRate.toLocaleString("en-IN", { maximumFractionDigits: 2 })}` : "—"}</div>
                              </div>
                              <div className="min-w-0">
                                <div className={`text-[8.5px] uppercase ${isHi ? "text-indigo-100" : "text-slate-500"}`}>Last Pur</div>
                                <div className="font-bold truncate">{m.lastPurchPrice > 0 ? `₹${m.lastPurchPrice.toLocaleString("en-IN", { maximumFractionDigits: 2 })}` : "—"}</div>
                              </div>
                              <div className="min-w-0">
                                <div className={`text-[8.5px] uppercase ${isHi ? "text-indigo-100" : "text-slate-500"}`}>Avg Cost</div>
                                <div className="font-bold truncate">{m.avgCost > 0 ? `₹${m.avgCost.toFixed(2)}` : "—"}</div>
                              </div>
                              <div className="min-w-0">
                                <div className={`text-[8.5px] uppercase ${isHi ? "text-indigo-100" : "text-slate-500"}`}>Pur Cost</div>
                                <div className="font-bold truncate">{m.lastPurchCost > 0 ? `₹${m.lastPurchCost.toLocaleString("en-IN", { maximumFractionDigits: 2 })}` : "—"}</div>
                              </div>
                            </div>
                          </button>

                          <div className="shrink-0 flex flex-col items-end gap-1 pt-0.5">
                            {isHi && (
                              <span className="rounded bg-amber-400 px-1.5 py-0.5 text-[8.5px] font-extrabold text-slate-950">
                                ↵
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => setItemHistoryModalName(it.name)}
                              className={`rounded border px-1.5 py-0.5 text-[9px] font-bold ${
                                isHi
                                  ? "border-white/40 bg-white/15 text-white hover:bg-white hover:text-[#4c3cce]"
                                  : "border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                              }`}
                              title="Alt+H — 3-line Cost, Purchase & Selling Price History"
                            >
                              Alt+H
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditStockItemModal(it)}
                              className={`rounded border px-1.5 py-0.5 text-[9px] font-semibold ${
                                isHi
                                  ? "border-white/40 bg-white/15 text-white hover:bg-white hover:text-[#4c3cce]"
                                  : "border-slate-300 bg-white text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
                              }`}
                            >
                              Edit
                            </button>
                          </div>
                        </div>
                      </div>
                      );
                    })}
                    {list.length === 0 && (
                      <div className="p-4 text-center text-slate-500 space-y-2">
                        <div>
                          {safeSearchInStockOnly
                            ? `No in-stock (>0 Qty) items matching "${q}".`
                            : `No items matching "${q}".`}
                        </div>
                        <div className="flex items-center justify-center gap-2">
                          {safeSearchInStockOnly && (
                            <button
                              type="button"
                              onClick={() => setSafeSearchInStockOnly(false)}
                              className="rounded border border-emerald-400 bg-emerald-50 px-2.5 py-1 text-[10.5px] font-bold text-emerald-800 hover:bg-emerald-100"
                            >
                              Show All Stock
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openCreateStockItemModal(targetRow)}
                            className="rounded border border-[#4c3cce]/30 bg-indigo-50 px-2.5 py-1 text-[10.5px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                          >
                            + New Item
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                );
              })()}

              {rightPanelMode === "PARTIES" && (() => {
                const q = rightPanelSearch.trim() || partyQuery.trim();
                const list = filterAndRankFuzzy(dedupedParties, q, (p) => getPartyFuzzyFields(p));
                const safeIdx = Math.min(rightPanelHighlightIdx, Math.max(0, list.length - 1));
                return (
                  <>
                    <div className="px-2.5 py-1 bg-slate-100 border-b border-slate-300 flex items-center justify-between gap-2 text-[10px] sticky top-0 z-10">
                      <span className="text-slate-700 font-semibold truncate">
                        Select Party
                        {q ? (
                          <span className="ml-1 rounded bg-amber-100 border border-amber-300 px-1 text-amber-950 font-mono">
                            &ldquo;{q.slice(0, 16)}&rdquo; ({list.length})
                          </span>
                        ) : (
                          <span className="ml-1 text-slate-500">({list.length})</span>
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingPartyId(null);
                          setNewPartyName(partyQuery);
                          setNewPartyCode(partyQuery);
                          setNewPartyCodeCustom(false);
                          setNewPartyGroupLedger("");
                          setShowNewPartyModal(true);
                        }}
                        className="shrink-0 font-bold text-[#4c3cce] hover:underline"
                      >
                        + Create Party
                      </button>
                    </div>
                    {list.map((p, idx) => {
                      const isHi = idx === safeIdx;
                      return (
                      <div
                        key={p.id}
                        data-rp-idx={idx}
                        onMouseEnter={() => setRightPanelHighlightIdx(idx)}
                        className={`px-2.5 py-2 flex items-center justify-between gap-2 cursor-pointer border-b border-slate-200 transition ${
                          isHi
                            ? "bg-[#4c3cce] text-white border-l-4 border-l-amber-400"
                            : selectedPartyId === p.id
                              ? "bg-indigo-50 text-slate-900 border-l-4 border-l-[#4c3cce]"
                              : "bg-white hover:bg-indigo-50/60 text-slate-900 border-l-4 border-l-transparent"
                        }`}
                      >
                        <button type="button" onClick={() => selectExistingParty(p, true)} className="flex-1 text-left min-w-0">
                          <div className={`font-semibold flex items-center justify-between gap-1 ${isHi ? "text-white" : "text-slate-900"}`}>
                            <span className="truncate">{p.name}</span>
                            {isHi && (
                              <span className="shrink-0 rounded bg-amber-400 px-1.5 py-0.5 text-[8.5px] font-extrabold text-slate-950">
                                ↵ Enter
                              </span>
                            )}
                          </div>
                          <div className={`text-[10px] font-mono truncate ${isHi ? "text-indigo-100" : "text-slate-600"}`}>
                            {p.gstin ? `GSTIN: ${p.gstin}` : "Unregistered"}
                            {getPartyDisplayPan(p) ? ` • PAN: ${getPartyDisplayPan(p)}` : ""}
                            {p.party_code && p.party_code !== p.name ? ` • ID: ${p.party_code}` : ""}
                            {p.group_ledger_name ? ` • ${p.group_ledger_name}` : ""}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditPartyModalById(p.id)}
                          className={`shrink-0 rounded border px-1.5 py-0.5 text-[9.5px] font-semibold ${
                            isHi
                              ? "border-white/40 bg-white/15 text-white hover:bg-white hover:text-[#4c3cce]"
                              : "border-slate-300 bg-white text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
                          }`}
                        >
                          Edit
                        </button>
                      </div>
                      );
                    })}
                    {list.length === 0 && (
                      <div className="p-4 text-center text-slate-400">
                        No party matching &quot;{q}&quot;. Click <strong>+ Create Party</strong> above.
                      </div>
                    )}
                  </>
                );
              })()}

              {rightPanelMode === "LEDGERS" && (() => {
                const pool = ledgerPanelTarget === "PARTY_GL" ? partyGroupAccounts : primaryGroupAccounts;
                const list = filterAndRankFuzzy(pool, rightPanelSearch.trim(), (a) => [
                  a.name,
                  a.gl_code,
                  a.sub_group,
                ]);
                const safeIdx = Math.min(rightPanelHighlightIdx, Math.max(0, list.length - 1));
                return (
                  <>
                    <div className="px-2.5 py-1 bg-slate-100 border-b border-slate-300 flex items-center justify-between gap-2 text-[10px] sticky top-0 z-10">
                      <span className="text-slate-700 font-semibold truncate">
                        {ledgerPanelTarget === "PARTY_GL" ? "Party GL Accounts" : isSales ? "Sales Ledgers" : "Purchase Ledgers"}
                        {rightPanelSearch.trim() ? (
                          <span className="ml-1 rounded bg-amber-100 border border-amber-300 px-1 text-amber-950 font-mono">
                            &ldquo;{rightPanelSearch.trim().slice(0, 16)}&rdquo; ({list.length})
                          </span>
                        ) : (
                          <span className="ml-1 text-slate-500">({list.length})</span>
                        )}
                      </span>
                      <button
                        type="button"
                        onClick={() => openCreateLedgerModal("MAIN")}
                        className="shrink-0 font-bold text-[#4c3cce] hover:underline"
                      >
                        + Create Ledger
                      </button>
                    </div>
                    {list.map((a, idx) => {
                      const isHi = idx === safeIdx;
                      const bal = trialBalanceMap.get(a.id) ?? 0;
                      const balText =
                        Math.abs(bal) < 0.01
                          ? "₹0.00"
                          : `₹${Math.abs(bal).toLocaleString("en-IN", { maximumFractionDigits: 2 })} ${bal >= 0 ? "Dr" : "Cr"}`;
                      return (
                      <div
                        key={a.id}
                        data-rp-idx={idx}
                        onMouseEnter={() => setRightPanelHighlightIdx(idx)}
                        className={`px-2.5 py-2 flex items-center justify-between gap-2 cursor-pointer border-b border-slate-200 transition ${
                          isHi
                            ? "bg-[#4c3cce] text-white border-l-4 border-l-amber-400"
                            : (ledgerPanelTarget === "PARTY_GL" ? resolvedPartyGlId : resolvedMainLedgerId) === a.id
                              ? "bg-indigo-50 text-slate-900 border-l-4 border-l-[#4c3cce]"
                              : "bg-white hover:bg-indigo-50/60 text-slate-900 border-l-4 border-l-transparent"
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => {
                            if (ledgerPanelTarget === "PARTY_GL") setPartyGlId(a.id);
                            else setMainLedgerId(a.id);
                            setRightPanelSearch("");
                          }}
                          className="flex-1 text-left min-w-0"
                        >
                          <div className={`font-semibold flex items-center justify-between gap-1 ${isHi ? "text-white" : "text-slate-900"}`}>
                            <span className="truncate">{a.name}</span>
                            <span className={`shrink-0 font-mono text-[10px] font-bold ${isHi ? "text-amber-200" : bal >= 0 ? "text-emerald-700" : "text-rose-700"}`}>
                              {balText}
                            </span>
                          </div>
                          <div className={`text-[10px] font-mono truncate ${isHi ? "text-indigo-100" : "text-slate-500"}`}>
                            {a.gl_code} • {a.sub_group} • Eff: {a.effective_from || "Books Start"}
                          </div>
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditLedgerModal(a.id, "MAIN")}
                          className={`shrink-0 rounded border px-1.5 py-0.5 text-[9.5px] font-semibold ${
                            isHi
                              ? "border-white/40 bg-white/15 text-white hover:bg-white hover:text-[#4c3cce]"
                              : "border-slate-300 bg-white text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
                          }`}
                        >
                          Edit
                        </button>
                      </div>
                      );
                    })}
                    {list.length === 0 && (
                      <div className="p-4 text-center text-slate-400">
                        No ledgers matching &quot;{rightPanelSearch.trim()}&quot;.
                      </div>
                    )}
                  </>
                );
              })()}
              {rightPanelMode === "PREDICT" && (
                <div className="p-2.5 space-y-2">
                  <div className="text-[11px] font-bold text-slate-700">
                    Predictive Ledger Mapping (History + Domain Rules)
                  </div>
                  {isJournal && realTimeAuto.recommendedPair && (
                    <div className="rounded-lg border border-purple-200 bg-purple-50 p-2.5 space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-[10px] font-bold uppercase text-purple-800">
                          Recommended JV Pair ({realTimeAuto.recommendedPair.confidence}%)
                        </span>
                        <button
                          type="button"
                          onClick={applyPredictedJvPair}
                          className="rounded bg-[#4c3cce] px-2 py-0.5 text-[10px] font-bold text-white"
                        >
                          Apply Pair
                        </button>
                      </div>
                      <div className="text-[11px] text-slate-800">
                        <strong>Dr:</strong> {realTimeAuto.recommendedPair.debitAccountName}
                        <br />
                        <strong>Cr:</strong> {realTimeAuto.recommendedPair.creditAccountName}
                      </div>
                      <div className="text-[10px] text-slate-600">{realTimeAuto.recommendedPair.reason}</div>
                    </div>
                  )}
                  {realTimeAuto.predictions.length === 0 ? (
                    <div className="text-slate-400 text-center py-4">
                      Enter a Party or Narration to rank matching ledgers.
                    </div>
                  ) : (
                    realTimeAuto.predictions.map((pred) => (
                      <div
                        key={pred.accountId}
                        className="rounded-lg border border-slate-200 bg-white p-2 flex items-center justify-between gap-2 hover:bg-indigo-50/40"
                      >
                        <div className="min-w-0">
                          <div className="font-semibold text-slate-900 truncate">
                            {pred.preferredSide} • {pred.accountName}
                          </div>
                          <div className="text-[10px] text-slate-500">
                            {pred.glCode} • {pred.accountGroup} •{" "}
                            <span className="font-bold text-[#4c3cce]">{pred.confidence}%</span> ({pred.source})
                          </div>
                          <div className="text-[10px] text-slate-500 truncate">{pred.reason}</div>
                        </div>
                        <button
                          type="button"
                          onClick={() => applyPredictedLedger(pred.accountId, pred.preferredSide)}
                          className="shrink-0 rounded border border-[#4c3cce]/30 bg-indigo-50 px-2 py-1 text-[10px] font-bold text-[#4c3cce] hover:bg-[#4c3cce] hover:text-white"
                        >
                          Apply
                        </button>
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
            <div className="px-2.5 py-1.5 bg-[#1c1f2e] text-slate-200 border-t border-slate-700 flex items-center justify-start gap-2 pr-28 text-[9.5px] font-mono shrink-0 truncate">
              <span className="truncate">↑/↓ • Wheel • ↵ Select</span>
              <span className="text-amber-300 font-bold shrink-0">Alt+H</span>
            </div>
          </aside>
        </div>

      {/* ===================== CLEAN IN-PAGE INVOICE PREVIEW MODAL ===================== */}
      {showPreviewModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <div className="w-full max-w-3xl bg-white rounded-2xl shadow-2xl overflow-hidden my-auto">
            <div className="px-5 py-3 bg-slate-900 text-white flex items-center justify-between">
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-bold text-sm">
                  Bill Layout Preview ({INVOICE_TEMPLATE_CATALOG.length} Industry Designs)
                </span>
                <select
                  value={invoiceFormat}
                  onChange={(e) => setInvoiceFormat(e.target.value as InvoiceFormatId)}
                  className="rounded bg-slate-800 border border-slate-700 px-2.5 py-1 text-xs max-w-[280px]"
                >
                  {invoiceTemplateIndustries.map(([industry, list]) => (
                    <optgroup key={industry} label={`${industry} (${list.length})`}>
                      {list.map((tpl) => (
                        <option key={tpl.id} value={tpl.id}>
                          {tpl.name} ({tpl.badge})
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </select>
                <span className="rounded-full bg-white/15 px-2 py-0.5 text-[10px]">
                  {activeTemplateSpec.industry} • {activeTemplateSpec.layoutStyle}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleDirectPdfDownload}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#3f31b8]"
                >
                  <FileDown className="h-3.5 w-3.5" /> Download PDF
                </button>
                <button
                  type="button"
                  onClick={() => handleDirectEwayPdfDownload("nic_portal")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                  title="Download E-Way Bill in exact official NIC portal Part-A / Part-B format with QR & Code 128 barcode"
                >
                  <Truck className="h-3.5 w-3.5" /> E-Way PDF (NIC)
                </button>
                <button
                  type="button"
                  onClick={() => handleDirectEwayPdfDownload("nic_detailed")}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-50"
                  title="Download E-Way Bill in Detailed 5-Section Goods & Tax format"
                >
                  Detailed EWB
                </button>
                <button
                  type="button"
                  onClick={handleDirectXmlDownload}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-600 bg-emerald-50 px-3.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
                >
                  <Download className="h-3.5 w-3.5" /> Download Tally XML
                </button>
                <button
                  type="button"
                  onClick={handleDirectJsonDownload}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                  title="Download Reference-Only JSON + Vector Archive"
                >
                  <FileDown className="h-3.5 w-3.5" /> Download JSON
                </button>
                <button
                  type="button"
                  onClick={() => setShowPreviewModal(false)}
                  aria-label="Close preview modal"
                  title="Close (Esc)"
                  className="p-1 text-slate-300 hover:text-white"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>
            </div>

            <div className="p-4 sm:p-5 max-h-[82vh] overflow-y-auto bg-slate-100 space-y-4">
              <div className="space-y-4">
                <div className="space-y-4">
                  {/* Interactive Pin-to-Pin Distance Calculator right inside the Bill Modal */}
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/60 p-3 space-y-2 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-bold text-[#4c3cce] inline-flex items-center gap-1.5">
                        <MapPin className="h-3.5 w-3.5" /> Bill Modal — Pin-to-Pin Distance &amp; E-Way Dispatch
                      </span>
                      {Number(ewbDistanceKm) > 0 && (
                        <span className="rounded-full bg-emerald-100 border border-emerald-300 px-2.5 py-0.5 text-[11px] font-mono font-bold text-emerald-800">
                          {ewbDistanceKm} km • Valid {computeEwayValidityDays(Number(ewbDistanceKm))} Day(s)
                        </span>
                      )}
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-12 gap-2 items-center">
                      <input
                        value={fromPincode}
                        onChange={(e) => setFromPincode(normalizePincode(e.target.value))}
                        maxLength={6}
                        placeholder="From PIN"
                        className="sm:col-span-3 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono font-semibold"
                      />
                      <input
                        value={toPincode}
                        onChange={(e) => setToPincode(normalizePincode(e.target.value))}
                        maxLength={6}
                        placeholder="To PIN"
                        className="sm:col-span-3 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono font-semibold"
                      />
                      <input
                        type="number"
                        min={0}
                        value={ewbDistanceKm}
                        onChange={(e) => setEwbDistanceKm(e.target.value)}
                        placeholder="Distance KM"
                        className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono font-bold"
                      />
                      <button
                        type="button"
                        disabled={distanceBusy}
                        onClick={() => recalculatePinDistance({ bypassCache: true, silent: false })}
                        className="sm:col-span-2 inline-flex items-center justify-center gap-1 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white hover:bg-[#3f31b8] disabled:opacity-50"
                      >
                        <RefreshCw className={`h-3.5 w-3.5 ${distanceBusy ? "animate-spin" : ""}`} />
                        {distanceBusy ? "Calc..." : Number(ewbDistanceKm) > 0 ? "Recalculate" : "Calculate"}
                      </button>
                      {isGstActive && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => void handleGenerateEwayBill()}
                          className="sm:col-span-2 inline-flex items-center justify-center gap-1 rounded-lg bg-amber-500 px-2.5 py-1.5 font-semibold text-slate-950 hover:bg-amber-400 disabled:opacity-50"
                        >
                          <Truck className="h-3.5 w-3.5" /> E-Way Bill
                        </button>
                      )}
                    </div>
                    {pinDistanceMeta && (
                      <div className="text-[11px] text-slate-600">
                        Route: <strong>{pinDistanceMeta.fromPlace}</strong> → <strong>{pinDistanceMeta.toPlace}</strong> ({pinDistanceMeta.source})
                      </div>
                    )}
                    {ewbResult && (
                      <div className="rounded bg-amber-100 border border-amber-300 px-2.5 py-1 text-[11px] font-semibold text-amber-900">
                        {ewbResult}
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-indigo-200 bg-white p-2.5">
                    <div className="text-[10px] font-bold uppercase tracking-wider text-[#4c3cce] mb-2">
                      Exact 1:1 Live Preview (Matches Downloaded PDF — Theme, Borders &amp; 4-QR Suite)
                    </div>
                    <InvoiceLivePreview data={buildPdfPayload()} />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================== POPUP 1: ITEM ALLOCATION & MULTI-GODOWN DETAILS ===================== */}
      {allocRow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-2xl bg-white rounded-xl shadow-2xl overflow-hidden text-xs border border-slate-200">
            <div className="bg-[#1c1f2e] text-white px-4 py-3 font-bold flex items-center justify-between">
              <span>Step 1 — Item Allocations &amp; Godowns: {allocRow.description || "Item"}</span>
              <button type="button" onClick={() => setAllocRowId(null)} aria-label="Close item allocation modal" title="Close (Esc)">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 max-h-[78vh] overflow-y-auto">
              <div>
                <label className="block font-semibold text-slate-600 mb-1">
                  Item Name
                </label>
                <input
                  value={allocRow.description}
                  onChange={(e) => updateRow(allocRow.id, { description: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm font-semibold text-slate-900"
                />
              </div>
              <div>
                <label className="block font-semibold text-slate-600 mb-1">
                  Additional Description (Multi-line — printed on invoice &amp; PDF)
                </label>
                <textarea
                  rows={2}
                  value={allocRow.extraDescription ?? ""}
                  onChange={(e) =>
                    updateRow(allocRow.id, {
                      extraDescription: e.target.value,
                      showExtraDesc: Boolean(e.target.value.trim()),
                    })
                  }
                  placeholder="Specification, batch/serial nos., warranty, custom multi-line description..."
                  className="w-full rounded-lg border border-indigo-200 bg-indigo-50/25 px-3 py-1.5 text-xs text-slate-900 focus:border-[#4c3cce] focus:outline-none"
                />
              </div>

              <div className="border border-slate-200 rounded-lg overflow-hidden">
                <div className="bg-slate-50 px-3 py-2 font-bold text-slate-700 flex items-center justify-between border-b border-slate-200">
                  <span>Godown / Warehouse Allocations</span>
                  <button
                    type="button"
                    onClick={() =>
                      syncRowGodowns(allocRow.id, [
                        ...allocRow.godowns,
                        {
                          id: `gd_${Date.now()}`,
                          godown: "Godown 2",
                          qty: "1",
                          rate: allocRow.rate || "0",
                          unit: allocRow.unit || "pcs",
                        },
                      ])
                    }
                    className="text-[#4c3cce] font-bold hover:underline"
                  >
                    + Add Godown
                  </button>
                </div>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-slate-50/60 text-slate-500 border-b border-slate-200">
                      <th className="py-2 px-2 text-left">Godown / Location</th>
                      <th className="py-2 px-2 text-right w-24">Qty</th>
                      <th className="py-2 px-2 text-center w-20">per</th>
                      <th className="py-2 px-2 text-right w-28">Rate ({activeCurrency.symbol})</th>
                      <th className="py-2 px-2 text-right w-28">Amount ({activeCurrency.symbol})</th>
                      <th className="py-2 px-1 w-8"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {allocRow.godowns.map((gd) => {
                      const gdAmt = (Number(gd.qty) || 0) * (Number(gd.rate) || 0);
                      return (
                        <tr key={gd.id}>
                          <td className="p-1.5">
                            <input
                              list={`godown-presets-${allocRow.id}`}
                              value={gd.godown}
                              onChange={(e) =>
                                syncRowGodowns(
                                  allocRow.id,
                                  allocRow.godowns.map((x) =>
                                    x.id === gd.id ? { ...x, godown: e.target.value } : x
                                  )
                                )
                              }
                              className="w-full rounded border border-slate-300 px-2 py-1.5 font-medium"
                            />
                            <datalist id={`godown-presets-${allocRow.id}`}>
                              <option value="Main Location" />
                              <option value="Delhi Warehouse" />
                              <option value="Mumbai Godown" />
                              <option value="Factory Store" />
                            </datalist>
                          </td>
                          <td className="p-1.5">
                            <input
                              type="number"
                              step="0.01"
                              autoFocus
                              value={gd.qty}
                              onChange={(e) =>
                                syncRowGodowns(
                                  allocRow.id,
                                  allocRow.godowns.map((x) =>
                                    x.id === gd.id ? { ...x, qty: e.target.value } : x
                                  )
                                )
                              }
                              className="w-full rounded border border-slate-300 px-2 py-1.5 text-right font-mono font-bold"
                            />
                          </td>
                          <td className="p-1.5">
                            {allocRow.unitLocked ||
                            inventoryItems.some(
                              (it) =>
                                it.name.trim().toLowerCase() ===
                                allocRow.description.trim().toLowerCase()
                            ) ? (
                              <div
                                className="w-full rounded border border-slate-200 bg-slate-100 px-2 py-1.5 text-center font-mono font-bold text-slate-700"
                                title="Unit of Measurement is permanently locked on this item"
                              >
                                🔒 {gd.unit}
                              </div>
                            ) : (
                              <select
                                value={gd.unit}
                                onChange={(e) =>
                                  syncRowGodowns(
                                    allocRow.id,
                                    allocRow.godowns.map((x) =>
                                      x.id === gd.id ? { ...x, unit: e.target.value } : x
                                    )
                                  )
                                }
                                className="w-full rounded border border-slate-300 px-1.5 py-1.5"
                              >
                                <option value="pcs">pcs</option>
                                <option value="NOS">NOS</option>
                                <option value="KGS">KGS</option>
                                <option value="BOX">BOX</option>
                                <option value="MTR">MTR</option>
                                <option value="LTR">LTR</option>
                              </select>
                            )}
                          </td>
                          <td className="p-1.5">
                            <input
                              type="number"
                              step="0.01"
                              value={gd.rate}
                              onChange={(e) =>
                                syncRowGodowns(
                                  allocRow.id,
                                  allocRow.godowns.map((x) =>
                                    x.id === gd.id ? { ...x, rate: e.target.value } : x
                                  )
                                )
                              }
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault();
                                  setAllocRowId(null);
                                  if (isGstActive) setConfigRowId(allocRow.id);
                                }
                              }}
                              className="w-full rounded border border-slate-300 px-2 py-1.5 text-right font-mono font-bold"
                            />
                          </td>
                          <td className="p-1.5 text-right font-mono font-bold text-slate-900">
                            <div>{activeCurrency.symbol}{formatInr(gdAmt)}</div>
                            {activeCurrency.isSecondary && (
                              <div className="text-[10px] font-semibold text-emerald-700">
                                = ₹{formatInr(Number((gdAmt * computed.fxRate).toFixed(2)))}
                              </div>
                            )}
                          </td>
                          <td className="p-1 text-center">
                            {allocRow.godowns.length > 1 && (
                              <button
                                type="button"
                                onClick={() =>
                                  syncRowGodowns(
                                    allocRow.id,
                                    allocRow.godowns.filter((x) => x.id !== gd.id)
                                  )
                                }
                                className="text-rose-500 hover:text-rose-700"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {/* Dynamic Alternate Units (Up to 3) + Rate-Per-Unit Basis + Historical Moving Average Proportion */}
              {(() => {
                const baseSpecs = getItemAltSpecs(allocRow.description, allocRow.unit);
                const extraCandidate =
                  allocRow.altUnit &&
                  !baseSpecs.some((s) => normalizeUnitSymbol(s.unit) === normalizeUnitSymbol(allocRow.altUnit || ""))
                    ? [
                        {
                          unit: allocRow.altUnit.toUpperCase(),
                          uqc: `${allocRow.altUnit.toUpperCase()}-OTHERS`,
                          hasRelation: false,
                          ratio: "1",
                        },
                      ]
                    : [];
                const altList = [...baseSpecs, ...extraCandidate].slice(0, 4);
                const altOptions = altList.filter((s) => normalizeUnitSymbol(s.unit) !== normalizeUnitSymbol(allocRow.unit));
                const rateChoices = Array.from(
                  new Set([allocRow.unit.toUpperCase(), ...altOptions.map((a) => a.unit.toUpperCase())])
                );
                return (
                  <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-2.5 space-y-2">
                    <div className="font-bold text-[#4c3cce] text-[11px] flex flex-wrap items-center justify-between gap-2">
                      <span>
                        Alternate Units (Max 3 • Ratio Optional) &amp; Rate Basis
                      </span>
                      <div className="flex items-center gap-1.5">
                        <span className="text-[10px] font-semibold text-slate-600">Rate Per:</span>
                        {rateChoices.map((rc) => (
                          <button
                            key={rc}
                            type="button"
                            onClick={() => updateRow(allocRow.id, { rateUnitCode: rc })}
                            className={`rounded px-2 py-0.5 text-[10px] font-bold border ${
                              normalizeUnitSymbol(allocRow.rateUnitCode || allocRow.unit) === normalizeUnitSymbol(rc)
                                ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                                : "bg-white text-slate-700 border-slate-300 hover:bg-indigo-50"
                            }`}
                          >
                            /{rc}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      {altOptions.slice(0, 3).map((spec, idx) => {
                        const histAvg = computeHistoricalAvgAltRatio(
                          allocRow.description,
                          allocRow.unit,
                          spec.unit,
                          allInventoryLines
                        );
                        const autoRes = computeAutoAltForQty({
                          itemName: allocRow.description,
                          primaryQty: allocRow.qtyNum,
                          primaryUnit: allocRow.unit,
                          preferredAltUnit: spec.unit,
                          manualOverride: allocRow.altManualOverride && normalizeUnitSymbol(allocRow.altUnit || "") === normalizeUnitSymbol(spec.unit),
                          currentAltQty: allocRow.altQty || allocRow.extraUnitValues?.[spec.unit],
                        });
                        const val =
                          allocRow.extraUnitValues?.[spec.unit] ??
                          (normalizeUnitSymbol(allocRow.altUnit || "") === normalizeUnitSymbol(spec.unit)
                            ? allocRow.altQty ?? autoRes.altQty
                            : autoRes.altQty);
                        return (
                          <div key={`${spec.unit}_${idx}`} className="bg-white rounded border border-slate-200 p-2 space-y-1">
                            <div className="flex items-center justify-between text-[10px]">
                              <span className="font-bold text-slate-700">
                                {spec.unit} {histAvg ? `(Avg 1=${histAvg.avgAltPerPrimary.toFixed(4)})` : spec.hasRelation ? `(1=${spec.ratio})` : "(Flexible)"}
                              </span>
                              <button
                                type="button"
                                onClick={() => {
                                  const resetAuto = computeAutoAltForQty({
                                    itemName: allocRow.description,
                                    primaryQty: allocRow.qtyNum,
                                    primaryUnit: allocRow.unit,
                                    preferredAltUnit: spec.unit,
                                    manualOverride: false,
                                  });
                                  updateRow(allocRow.id, {
                                    altUnit: spec.unit,
                                    altQty: resetAuto.altQty,
                                    altManualOverride: false,
                                    altSourceLabel: resetAuto.altSourceLabel,
                                    extraUnitValues: {
                                      ...allocRow.extraUnitValues,
                                      [spec.unit]: resetAuto.altQty,
                                    },
                                  });
                                }}
                                className="text-[9px] font-semibold text-[#4c3cce] hover:underline"
                                title="Auto-fill using Standard/Average ratio"
                              >
                                Auto
                              </button>
                            </div>
                            <input
                              type="number"
                              step="0.0001"
                              value={val}
                              onChange={(e) => {
                                const nextVal = e.target.value;
                                updateRow(allocRow.id, {
                                  altUnit: spec.unit,
                                  altQty: nextVal,
                                  altManualOverride: true,
                                  altSourceLabel: "Manual Entry",
                                  extraUnitValues: {
                                    ...allocRow.extraUnitValues,
                                    [spec.unit]: nextVal,
                                  },
                                });
                              }}
                              placeholder={`Enter ${spec.unit} (or override)`}
                              className="w-full rounded border border-slate-300 px-2 py-1 font-mono font-semibold text-slate-900"
                            />
                          </div>
                        );
                      })}
                      {altOptions.length === 0 && (
                        <div className="sm:col-span-3 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 bg-white rounded border border-slate-200 px-2.5 py-2">
                          <span>No alternate unit set yet. Add KGS / DOZ / BOX for dual-unit billing:</span>
                          <div className="flex gap-1.5">
                            {["KGS", "DOZ", "BOX"].map((u) => (
                              <button
                                key={u}
                                type="button"
                                onClick={() => {
                                  const autoRes = computeAutoAltForQty({
                                    itemName: allocRow.description,
                                    primaryQty: allocRow.qtyNum,
                                    primaryUnit: allocRow.unit,
                                    preferredAltUnit: u,
                                    manualOverride: false,
                                  });
                                  updateRow(allocRow.id, {
                                    altUnit: u,
                                    altQty: autoRes.altQty,
                                    altManualOverride: false,
                                    altSourceLabel: autoRes.altSourceLabel,
                                    extraUnitValues: { ...allocRow.extraUnitValues, [u]: autoRes.altQty },
                                  });
                                }}
                                className="rounded border border-indigo-200 bg-indigo-50 px-2 py-0.5 font-mono font-bold text-[#4c3cce] hover:bg-indigo-100"
                              >
                                +{u}
                              </button>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}

              {/* Custom Duty Rate (Only shown when Import / Export & Custom Duty enabled!) */}
              {isImportExportContext &&
                (() => {
                  const dutySug = suggestCustomDutyRateByHsn(allocRow.hsnCode, allocRow.description);
                  const curDuty = allocRow.customDutyRate ?? String(dutySug.rate);
                  const landedCostPerUnit = Number(
                    ((Number(allocRow.rate) || 0) * (1 + (Number(curDuty) || 0) / 100)).toFixed(2)
                  );
                  return (
                    <div className="rounded-lg border border-amber-200 bg-amber-50/40 p-2.5 space-y-2 text-[11px]">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-bold text-amber-900">Custom Duty Rate (%): </span>
                          <span className="text-slate-600">{dutySug.rule}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            type="number"
                            step="0.5"
                            value={curDuty}
                            onChange={(e) => updateRow(allocRow.id, { customDutyRate: e.target.value })}
                            className="w-16 rounded border border-amber-300 bg-white px-2 py-0.5 text-right font-mono font-bold text-slate-900"
                          />
                          <span className="font-mono text-slate-600">
                            % (Landed: {activeCurrency.symbol}
                            {formatInr(landedCostPerUnit)})
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center justify-between gap-2 pt-1 border-t border-amber-200/70">
                        <span className="font-semibold text-amber-900">
                          Custom Duty Effective Date &amp; Time (Required for Customs)
                        </span>
                        <input
                          type="datetime-local"
                          value={customsDateTime}
                          onChange={(e) => setCustomsDateTime(e.target.value)}
                          className="rounded border border-amber-300 bg-white px-2 py-0.5 font-mono text-[11px]"
                        />
                      </div>
                    </div>
                  );
                })()}

              {/* Real-Time Item Price & Cost History (ML-Ready Drilldown with Party & Voucher Details) */}
              <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="font-bold text-slate-700 flex items-center gap-1.5 text-[11px]">
                    <History className="h-3.5 w-3.5 text-[#4c3cce]" /> Item Price &amp; Cost Intelligence (Click metric for Party History)
                  </span>
                  {priceHistoryDrilldown && (
                    <button
                      type="button"
                      onClick={() => setPriceHistoryDrilldown(null)}
                      className="text-[11px] font-semibold text-slate-500 hover:text-slate-800"
                    >
                      Hide Drilldown
                    </button>
                  )}
                </div>
                {(() => {
                  const matchedInvItem = inventoryItems.find(
                    (it) => it.name.trim().toLowerCase() === allocRow.description.trim().toLowerCase()
                  );
                  const liveM = matchedInvItem ? getItemDisplayMetrics(matchedInvItem) : null;
                  const lastSaleDisp =
                    itemPriceStats.lastSale?.rate || liveM?.lastSaleRate || liveM?.avgSaleRate || 0;
                  const lastPurchDisp =
                    itemPriceStats.lastPurch?.rate || liveM?.lastPurchCost || liveM?.lastPurchPrice || 0;
                  const avgSaleDisp = itemPriceStats.avgSale || liveM?.avgSaleRate || 0;
                  const avgCostDisp = itemPriceStats.avgCost || liveM?.avgCost || 0;
                  return (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5 text-[11px]">
                      <div className="rounded border border-slate-200 bg-white px-2 py-1 text-left">
                        <button
                          type="button"
                          onClick={() => setPriceHistoryDrilldown(priceHistoryDrilldown === "lastSale" ? null : "lastSale")}
                          className="w-full text-left hover:text-[#4c3cce]"
                        >
                          <div className="text-[10px] text-slate-500">
                            {itemPriceStats.lastSale ? "Last Sale Price" : liveM?.lastSaleRate ? "Last Sale (DB)" : "Avg Sale Price"}
                          </div>
                          <div className="font-mono font-bold text-slate-900">
                            {lastSaleDisp > 0 ? `₹${formatInr(lastSaleDisp)}` : "No Sales"}
                          </div>
                        </button>
                        {lastSaleDisp > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              syncRowGodowns(
                                allocRow.id,
                                allocRow.godowns.map((g, gi) => (gi === 0 ? { ...g, rate: String(lastSaleDisp) } : g))
                              )
                            }
                            className="mt-0.5 text-[9.5px] font-semibold text-[#4c3cce] hover:underline"
                          >
                            Use Rate
                          </button>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => setPriceHistoryDrilldown(priceHistoryDrilldown === "maxSale" ? null : "maxSale")}
                        className="rounded border border-slate-200 bg-white px-2 py-1 text-left hover:border-[#4c3cce]"
                      >
                        <div className="text-[10px] text-slate-500">Max / Min Sale</div>
                        <div className="font-mono font-bold text-emerald-700">
                          {itemPriceStats.maxSale
                            ? `₹${formatInr(itemPriceStats.maxSale.rate)} / ₹${formatInr(itemPriceStats.minSale?.rate ?? 0)}`
                            : avgSaleDisp > 0
                              ? `Avg ₹${formatInr(avgSaleDisp)}`
                              : "—"}
                        </div>
                      </button>
                      <div className="rounded border border-slate-200 bg-white px-2 py-1 text-left">
                        <button
                          type="button"
                          onClick={() => setPriceHistoryDrilldown(priceHistoryDrilldown === "lastPurch" ? null : "lastPurch")}
                          className="w-full text-left hover:text-[#4c3cce]"
                        >
                          <div className="text-[10px] text-slate-500">Last Purchase Cost</div>
                          <div className="font-mono font-bold text-slate-900">
                            {lastPurchDisp > 0 ? `₹${formatInr(lastPurchDisp)}` : "No Purchase"}
                          </div>
                        </button>
                        {lastPurchDisp > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              syncRowGodowns(
                                allocRow.id,
                                allocRow.godowns.map((g, gi) => (gi === 0 ? { ...g, rate: String(lastPurchDisp) } : g))
                              )
                            }
                            className="mt-0.5 text-[9.5px] font-semibold text-[#4c3cce] hover:underline"
                          >
                            Use Cost
                          </button>
                        )}
                      </div>
                      <div className="rounded border border-slate-200 bg-white px-2 py-1 text-left">
                        <div className="text-[10px] text-slate-500">Avg Sale / Avg Cost</div>
                        <div className="font-mono font-bold text-[#4c3cce]">
                          {avgSaleDisp > 0 ? `₹${formatInr(avgSaleDisp)}` : "—"} / {avgCostDisp > 0 ? `₹${formatInr(avgCostDisp)}` : "—"}
                        </div>
                        {liveM?.altQtyText && (
                          <div className="text-[9.5px] font-mono font-semibold text-slate-500 truncate">
                            Stock: {liveM.primaryQty} {liveM.primaryUnit} • {liveM.altQtyText}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })()}

                {priceHistoryDrilldown && (
                  <div className="rounded border border-indigo-200 bg-white max-h-32 overflow-y-auto divide-y divide-slate-100 text-[11px]">
                    {(priceHistoryDrilldown.includes("Sale") ? itemPriceStats.sales : itemPriceStats.purchases).map(
                      (entry, idx) => (
                        <div key={`${entry.voucherNo}_${idx}`} className="px-2.5 py-1.5 flex items-center justify-between gap-2">
                          <div>
                            <strong className="text-slate-900">{entry.partyName}</strong> •{" "}
                            <span className="font-mono text-slate-500">{entry.voucherNo}</span> ({entry.date})
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-slate-900">₹{formatInr(entry.rate)}</span>
                            <button
                              type="button"
                              onClick={() =>
                                syncRowGodowns(
                                  allocRow.id,
                                  allocRow.godowns.map((g, gi) => (gi === 0 ? { ...g, rate: String(entry.rate) } : g))
                                )
                              }
                              className="rounded bg-indigo-50 px-1.5 py-0.5 text-[#4c3cce] font-semibold hover:bg-indigo-100"
                            >
                              Use Rate
                            </button>
                          </div>
                        </div>
                      )
                    )}
                    {(priceHistoryDrilldown.includes("Sale") ? itemPriceStats.sales : itemPriceStats.purchases).length === 0 && (
                      <div className="px-2.5 py-2 text-slate-500">No historical vouchers matched this item name yet.</div>
                    )}
                  </div>
                )}
              </div>

              <div className="flex items-center justify-between text-xs text-slate-600 bg-slate-50 rounded-lg px-3 py-2 border border-slate-200">
                <span>
                  Tip: Press <strong>Enter</strong> on Rate to advance, or <strong>Esc</strong> to return.
                </span>
                <span className="font-mono font-bold text-slate-900">
                  Total: {allocRow.qtyNum} {allocRow.unit} = {activeCurrency.symbol}
                  {formatInr(allocRow.txValue)}
                </span>
              </div>
            </div>
            <div className="bg-slate-50 px-4 py-2.5 border-t flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setAllocRowId(null)}
                className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 font-semibold"
              >
                Save &amp; Close
              </button>
              {isGstActive ? (
                <button
                  type="button"
                  onClick={() => {
                    setAllocRowId(null);
                    setConfigRowId(allocRow.id);
                  }}
                  className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white hover:bg-[#3f31b8]"
                >
                  Next: GST Profile (HSN, Rate &amp; Ledger) →
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => advanceToNextItemFromRow(allocRow.id)}
                  className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white hover:bg-[#3f31b8]"
                >
                  Save &amp; Next Item →
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ===================== POPUP 2: GST RATE, HSN & TAX LEDGER CONFIGURATION ===================== */}
      {configRow && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/75 backdrop-blur-[2px] p-4">
          <div className="w-full max-w-xl bg-white rounded-xl shadow-2xl overflow-hidden text-xs border border-slate-200">
            <div className="bg-[#1c1f2e] text-white px-4 py-3 font-bold flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <Sparkles className="h-4 w-4 text-indigo-300" /> Step 2 — GST Rate, HSN &amp; Tax Ledger:{" "}
                {configRow.description || "Item"}
              </span>
              <button type="button" onClick={() => setConfigRowId(null)} aria-label="Close GST configuration modal" title="Close (Esc)">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">HSN / SAC Code</label>
                  <div className="flex gap-1">
                    <input
                      value={extractCleanHsCode(configRow.hsnCode)}
                      onChange={(e) => {
                        const clean = extractCleanHsCode(e.target.value);
                        const hit = clean.length >= 4 ? lookupHsnByCode(clean) : null;
                        updateRow(configRow.id, {
                          hsnCode: clean,
                          manualHsn: true,
                          ...(hit ? { hsnDescription: hit.description, gstRate: String(hit.gstRate) } : {}),
                        });
                      }}
                      maxLength={8}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold text-slate-900"
                    />
                    <button
                      type="button"
                      onClick={() => suggestHsnForRow(configRow, "local")}
                      className="rounded-lg border border-[#4c3cce]/30 bg-indigo-50 px-2 text-[#4c3cce] font-semibold"
                      title="Auto-Fetch HSN (Free Local Catalog / Agent)"
                    >
                      Auto
                    </button>
                    <button
                      type="button"
                      onClick={() => suggestHsnForRow(configRow, "api")}
                      className="rounded-lg bg-[#4c3cce] px-2 text-white font-semibold"
                      title="Fetch HSN via GSTIN API Key"
                    >
                      API
                    </button>
                  </div>
                  {configRow.hsnDescription && (
                    <div className="mt-1 text-[10px] text-slate-500 truncate" title={configRow.hsnDescription}>
                      {configRow.hsnDescription}
                    </div>
                  )}
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">GST Rate (%)</label>
                  <select
                    value={configRow.gstRate}
                    onChange={(e) => {
                      const nextRate = e.target.value;
                      const nextNum = Number(nextRate);
                      const autoTaxId =
                        nextNum > 0
                          ? pickBestTaxLedgerId({
                              accounts,
                              isSales,
                              isImport: isImportPurchaseMode,
                              isInterState,
                              head: isImportPurchaseMode || isInterState ? "IGST" : "CGST",
                              rate: nextNum,
                            })
                          : configRow.taxLedgerId;
                      updateRow(configRow.id, {
                        gstRate: nextRate,
                        ...(autoTaxId ? { taxLedgerId: autoTaxId } : {}),
                      });
                    }}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold"
                  >
                    <option value="0">0%</option>
                    <option value="3">3%</option>
                    <option value="5">5%</option>
                    <option value="12">12%</option>
                    <option value="18">18%</option>
                    <option value="28">28%</option>
                    <option value="40">40%</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Nature of Transaction</label>
                  <select
                    value={configRow.natureOfTransaction}
                    onChange={(e) =>
                      updateRow(configRow.id, {
                        natureOfTransaction: e.target.value as InvoiceItemRow["natureOfTransaction"],
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2 py-1.5"
                  >
                    <option value="System Inferred">System Inferred</option>
                    {isSales ? (
                      <>
                        <option value="Local Sales - Taxable">Local Sales - Taxable</option>
                        <option value="Interstate Sales - Taxable">Interstate Sales - Taxable</option>
                        <option value="Exports - Zero-Rated">Exports - Zero-Rated</option>
                      </>
                    ) : (
                      <>
                        <option value="Local Purchase - Taxable">Local Purchase - Taxable</option>
                        <option value="Interstate Purchase - Taxable">Interstate Purchase - Taxable</option>
                        <option value="Imports - Taxable">Imports - Taxable</option>
                      </>
                    )}
                    <option value="RCM Supply">RCM Supply</option>
                  </select>
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="font-semibold text-slate-600">
                    {isSales ? "Item Sales Ledger Account (Multiple Sales Ledgers)" : "Item Purchase Ledger Account"}
                  </label>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => openEditLedgerModal(configRow.salesLedgerId || resolvedMainLedgerId, "MAIN")}
                      className="text-slate-600 font-semibold hover:underline"
                    >
                      Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => openCreateLedgerModal("MAIN")}
                      className="text-[#4c3cce] font-bold hover:underline"
                    >
                      + Create {isSales ? "Sales" : "Purchase"} Ledger
                    </button>
                  </div>
                </div>
                <select
                  value={configRow.salesLedgerId || resolvedMainLedgerId}
                  onChange={(e) => updateRow(configRow.id, { salesLedgerId: e.target.value })}
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-semibold"
                >
                  {primaryGroupAccounts.map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} ({a.gl_code})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="font-semibold text-slate-600">
                    {isSales
                      ? "Liability Ledger (Output GST — Auto IGST / CGST+SGST)"
                      : isImportPurchaseMode
                        ? "Credit Ledger (Import IGST ITC Only)"
                        : "Credit Ledger (Input ITC — Auto IGST / CGST+SGST)"}
                  </label>
                  <button
                    type="button"
                    onClick={() => {
                      const rateNum = Number(configRow.gstRate) || 18;
                      setEditingAccountId(null);
                      setNewLedgerName(
                        isSales
                          ? `OUTPUT ${isInterState ? "IGST" : "CGST"} ${isInterState ? rateNum : rateNum / 2}%`
                          : `INPUT ${isImportPurchaseMode || isInterState ? "IGST" : "CGST"} ${isImportPurchaseMode || isInterState ? rateNum : rateNum / 2}%`
                      );
                      setNewLedgerGroup(isSales ? "LIABILITY" : "ASSET");
                      setNewLedgerSubGroup("Duties & Taxes");
                      setShowNewLedgerModal("TAX");
                    }}
                    className="text-[#4c3cce] font-bold hover:underline"
                  >
                    + Create Tax Ledger
                  </button>
                </div>
                {(() => {
                  const rowRateNum = Number(configRow.gstRate) || 0;
                  const bestRowLedgerId = pickBestTaxLedgerId({
                    accounts,
                    isSales,
                    isImport: isImportPurchaseMode,
                    isInterState,
                    head: isImportPurchaseMode || isInterState ? "IGST" : "CGST",
                    rate: rowRateNum > 0 ? rowRateNum : null,
                  });
                  const activeTaxLedgerId =
                    taxLedgers.find((a) => a.id === configRow.taxLedgerId)?.id ??
                    taxLedgers.find((a) => a.id === bestRowLedgerId)?.id ??
                    resolvedGstLedgerId;
                  const activeTaxLedger = taxLedgers.find((a) => a.id === activeTaxLedgerId);
                  const ledgerRate = activeTaxLedger ? parseTaxRateFromLedgerName(activeTaxLedger.name) : null;
                  const targetLedgerRate =
                    isImportPurchaseMode || isInterState ? rowRateNum : Number((rowRateNum / 2).toFixed(2));
                  const rateMismatch =
                    !isSales &&
                    rowRateNum > 0 &&
                    ledgerRate !== null &&
                    Math.abs(ledgerRate - targetLedgerRate) >= 0.05;
                  return (
                    <>
                      <div className="mb-1.5 rounded-lg border border-indigo-200 bg-indigo-50/60 px-2.5 py-1 text-[10px] font-semibold text-indigo-900">
                        {isSales
                          ? `Default Pool: Liability Ledger (Output) → Auto ${isInterState ? `IGST ${rowRateNum}%` : `CGST ${(rowRateNum / 2).toFixed(2)}% + SGST ${(rowRateNum / 2).toFixed(2)}%`} in background`
                          : `Default Pool: Credit Ledger (Input ITC) → Auto ${isImportPurchaseMode || isInterState ? `IGST ${rowRateNum}%` : `CGST ${(rowRateNum / 2).toFixed(2)}% + SGST ${(rowRateNum / 2).toFixed(2)}%`} in background`}
                      </div>
                      <select
                        value={activeTaxLedgerId}
                        onChange={(e) => {
                          updateRow(configRow.id, { taxLedgerId: e.target.value });
                          setGstTaxLedgerId(e.target.value);
                        }}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-semibold"
                      >
                        {taxLedgers.map((a) => (
                          <option key={a.id} value={a.id}>
                            {a.name} ({a.gl_code})
                          </option>
                        ))}
                      </select>
                      {rateMismatch && (
                        <div className="mt-1 text-[10px] font-semibold text-amber-700">
                          Note: No dedicated {isImportPurchaseMode || isInterState ? `INPUT IGST ${rowRateNum}%` : `INPUT CGST ${targetLedgerRate}%`} ledger found — click &quot;+ Create Tax Ledger&quot; to add one.
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Taxability</label>
                  <select
                    value={configRow.taxabilityType}
                    onChange={(e) =>
                      updateRow(configRow.id, {
                        taxabilityType: e.target.value as InvoiceItemRow["taxabilityType"],
                        gstRate: e.target.value === "Taxable" ? configRow.gstRate || "18" : "0",
                      })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                  >
                    <option value="Taxable">Taxable</option>
                    <option value="Exempt">Exempt</option>
                    <option value="Nil Rated">Nil Rated</option>
                    <option value="Non-GST">Non-GST</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Type of Supply</label>
                  <select
                    value={configRow.supplyType}
                    onChange={(e) =>
                      updateRow(configRow.id, { supplyType: e.target.value as InvoiceItemRow["supplyType"] })
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                  >
                    <option value="Goods">Goods</option>
                    <option value="Services">Services</option>
                    <option value="Capital Goods">Capital Goods</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Cess %</label>
                  <input
                    type="number"
                    step="0.5"
                    value={configRow.cessRate}
                    onChange={(e) => updateRow(configRow.id, { cessRate: e.target.value })}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div className="flex items-end pb-1">
                  <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
                    <input
                      type="checkbox"
                      checked={configRow.isRcm}
                      onChange={(e) => updateRow(configRow.id, { isRcm: e.target.checked })}
                      className="accent-[#4c3cce]"
                    />
                    Reverse Charge (RCM)
                  </label>
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                <label className="inline-flex items-center gap-2 font-semibold cursor-pointer">
                  <input
                    type="checkbox"
                    checked={configRow.useCustomTaxable}
                    onChange={(e) =>
                      updateRow(configRow.id, {
                        useCustomTaxable: e.target.checked,
                        customTaxableValue:
                          configRow.customTaxableValue ||
                          String(Number((configRow.txValue * computed.fxRate).toFixed(2))),
                      })
                    }
                    className="accent-[#4c3cce]"
                  />
                  Override Taxable Value (Sec 15 / BOE Assessable in ₹ INR)
                </label>
                <div className="text-[10px] text-slate-500">
                  Auto-configured: Item HSN, GST% &amp; Default {isSales ? "Liability" : "Credit"} Pool load automatically.
                  Transactional Value stays intact; override Taxable Value only when GST base differs (e.g. BOE, Sec 15 charges, or supplier bill tax diff).
                </div>
                {configRow.useCustomTaxable && (() => {
                  const txInr = Number((configRow.txValue * computed.fxRate).toFixed(2));
                  const ovrInr = Number(configRow.customTaxableValue || 0);
                  const baseDiff = Number((ovrInr - txInr).toFixed(2));
                  const gstOnOvr = Number(((ovrInr * Number(configRow.gstRate || 0)) / 100).toFixed(2));
                  return (
                  <div className="space-y-1.5">
                    <div className="flex gap-2 items-center">
                      <input
                        type="number"
                        step="0.01"
                        value={configRow.customTaxableValue}
                        onChange={(e) => updateRow(configRow.id, { customTaxableValue: e.target.value })}
                        className="flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono font-bold text-indigo-900"
                      />
                      <button
                        type="button"
                        onClick={() => updateRow(configRow.id, { customTaxableValue: String(txInr), useCustomTaxable: false })}
                        className="rounded-lg border border-slate-300 bg-white hover:bg-slate-100 px-2.5 py-1.5 text-[10px] font-semibold text-slate-700 whitespace-nowrap"
                      >
                        Reset to Transactional
                      </button>
                    </div>
                    <div className="text-[10px] text-slate-600 font-mono">
                      Transactional: {activeCurrency.symbol}{formatInr(configRow.txValue)}
                      {activeCurrency.isSecondary ? ` (= ₹${formatInr(txInr)})` : ""}
                      {" "}• GST Taxable Value{isImportPurchaseMode ? " (AV+BCD+SWS)" : ""}: ₹{formatInr(ovrInr)}
                      {Math.abs(baseDiff) > 0.01 && (
                        <span className="ml-1 font-bold text-amber-700">
                          (Diff {baseDiff > 0 ? "+" : ""}₹{formatInr(baseDiff)})
                        </span>
                      )}
                      {Number(configRow.gstRate || 0) > 0 ? ` • GST @ ${configRow.gstRate}% = ₹${formatInr(gstOnOvr)}` : ""}
                    </div>
                  </div>
                  );
                })()}
              </div>
            </div>
            <div className="bg-slate-50 px-4 py-2.5 border-t flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  const id = configRow.id;
                  setConfigRowId(null);
                  setAllocRowId(id);
                }}
                className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700"
              >
                ← Back to Godowns (Esc)
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setConfigRowId(null)}
                  className="rounded-lg border border-slate-300 bg-white px-3.5 py-1.5 font-semibold text-slate-700"
                >
                  Done
                </button>
                <button
                  type="button"
                  onClick={() => advanceToNextItemFromRow(configRow.id)}
                  className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white hover:bg-[#3f31b8]"
                >
                  Save &amp; Next Item →
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================== CREATE / CONFIGURE PREFIX SERIES MODAL ===================== */}
      {showNewSeriesModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              if (!newSeriesName.trim() || !newSeriesPrefix.trim()) return;
              const modeKey: "SALES" | "PURCHASE" = isSales ? "SALES" : "PURCHASE";
              const targetId = editingSeriesId || `ser_${Date.now()}`;
              const updatedSpec: VoucherSeries = {
                id: targetId,
                voucherType: modeKey,
                name: newSeriesName.trim(),
                prefix: newSeriesPrefix.trim().toUpperCase(),
                separator: newSeriesSeparator,
                startNumber: Math.max(1, Number(newSeriesStartNo) || 1),
                docType: newSeriesDocType,
                isDefault: newSeriesIsDefault,
              };
              const basePool = configuredSeries.filter(
                (c) => c.id !== targetId
              ).map((c) =>
                newSeriesIsDefault && (!c.voucherType || c.voucherType === modeKey)
                  ? { ...c, isDefault: false }
                  : c
              );
              const nextConfigured = [...basePool, updatedSpec];
              void persistConfiguredSeries(nextConfigured);
              setSelectedSeriesId(updatedSpec.id);
              if (!alteringVoucher) {
                const nextNo = computeNextSeriesVoucherNumber(
                  updatedSpec.prefix,
                  allVouchers,
                  updatedSpec.separator ?? "-",
                  updatedSpec.startNumber ?? 1,
                  voucherType,
                  currentEntity?.id || selectedEntityId
                );
                setCustomVoucherNo(nextNo);
                if (!isSales && !supplierBillNoCustomized) setSupplierInvoiceNo(nextNo);
              }
              setShowNewSeriesModal(false);
              onStatus(`Saved ${modeKey} Prefix "${updatedSpec.prefix}" (${updatedSpec.name})`);
            }}
            className="w-full max-w-lg bg-white rounded-xl shadow-2xl overflow-hidden text-xs my-auto"
          >
            <div className="bg-slate-900 text-white px-4 py-3 font-bold flex items-center justify-between">
              <span>
                {editingSeriesId ? `Configure Prefix Series (${isSales ? "Sales" : "Purchase"})` : `Create / Configure ${isSales ? "Sales" : "Purchase"} Prefix Series`}
              </span>
              <button type="button" onClick={() => setShowNewSeriesModal(false)} aria-label="Close series modal" title="Close (Esc)">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              {/* Existing voucher series list */}
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 space-y-1.5">
                <div className="flex items-center justify-between text-[10px] font-bold uppercase text-slate-500">
                  <span>Existing {isSales ? "Sales" : "Purchase"} Prefixes (Click Edit or Set Default)</span>
                  <button
                    type="button"
                    onClick={() => {
                      setEditingSeriesId(null);
                      setNewSeriesName("");
                      setNewSeriesPrefix(isSales ? "INV" : "PUR");
                      setNewSeriesSeparator("/");
                      setNewSeriesStartNo("1");
                      setNewSeriesIsDefault(false);
                    }}
                    className="text-[#4c3cce] underline"
                  >
                    + New Series
                  </button>
                </div>
                <div className="max-h-32 overflow-y-auto divide-y divide-slate-200 rounded border border-slate-200 bg-white">
                  {seriesOptions.map((s) => (
                    <div key={s.id} className="px-2.5 py-1.5 flex items-center justify-between gap-2">
                      <div>
                        <span className="font-mono font-bold text-[#4c3cce]">{s.prefix}{s.separator ?? "-"}</span>{" "}
                        <span className="font-semibold text-slate-800">{s.name}</span>
                        {s.isDefault && (
                          <span className="ml-1.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[9px] font-bold text-emerald-800">
                            DEFAULT
                          </span>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setEditingSeriesId(s.id);
                          setNewSeriesName(s.name);
                          setNewSeriesPrefix(s.prefix);
                          setNewSeriesSeparator(s.separator ?? "-");
                          setNewSeriesStartNo(String(s.startNumber ?? 1));
                          setNewSeriesDocType(s.docType);
                          setNewSeriesIsDefault(Boolean(s.isDefault));
                        }}
                        className="rounded border border-slate-300 px-2 py-0.5 font-semibold text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
                      >
                        Edit / Set
                      </button>
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div className="sm:col-span-2">
                  <label className="block font-semibold text-slate-600 mb-0.5">Series Label *</label>
                  <input
                    required
                    value={newSeriesName}
                    onChange={(e) => setNewSeriesName(e.target.value)}
                    placeholder="e.g. Purchase Import 26-27 or Regular Purchase"
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-semibold"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-0.5">Voucher Prefix *</label>
                  <input
                    required
                    value={newSeriesPrefix}
                    onChange={(e) => setNewSeriesPrefix(e.target.value.toUpperCase())}
                    placeholder="e.g. PUR, IMP, PO/26-27"
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono uppercase font-bold"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-0.5">Separator + Starting No.</label>
                  <div className="flex gap-1.5">
                    <select
                      value={newSeriesSeparator}
                      onChange={(e) => setNewSeriesSeparator(e.target.value as "/" | "-" | "")}
                      className="rounded-lg border border-slate-300 px-2 py-1.5 font-mono font-bold"
                    >
                      <option value="-">-</option>
                      <option value="/">/</option>
                      <option value="">None</option>
                    </select>
                    <input
                      type="number"
                      min={1}
                      value={newSeriesStartNo}
                      onChange={(e) => setNewSeriesStartNo(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                    />
                  </div>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-0.5">Document Type</label>
                  <select
                    value={newSeriesDocType}
                    onChange={(e) => setNewSeriesDocType(e.target.value as VoucherSeries["docType"])}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5"
                  >
                    <option value="TAX_INVOICE">Tax Invoice / Purchase</option>
                    <option value="BILL_OF_SUPPLY">Bill of Supply / Non-GST</option>
                    <option value="PROFORMA_INVOICE">Proforma Invoice / Estimate</option>
                    <option value="SALES_ORDER">Sales Order (SO — Optional)</option>
                    <option value="PURCHASE_REQUIREMENT">Purchase Requirement (PR — Optional)</option>
                    <option value="PURCHASE_ORDER">Purchase Order (PO — Optional)</option>
                    <option value="DELIVERY_CHALLAN">Delivery Challan</option>
                    <option value="SELF_INVOICE">Self-Invoice (RCM)</option>
                  </select>
                </div>
                <div className="flex items-end pb-1">
                  <label className="inline-flex items-center gap-2 font-semibold text-slate-700 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={newSeriesIsDefault}
                      onChange={(e) => setNewSeriesIsDefault(e.target.checked)}
                      className="accent-[#4c3cce]"
                    />
                    Set as Default for {isSales ? "Sales" : "Purchase"}
                  </label>
                </div>
              </div>
              <div className="rounded bg-indigo-50 border border-indigo-200 px-3 py-1.5 font-mono text-[11px] text-[#4c3cce]">
                Preview Voucher No.:{" "}
                <strong>
                  {(newSeriesPrefix || "PUR").trim().toUpperCase()}
                  {newSeriesSeparator}
                  {String(Math.max(1, Number(newSeriesStartNo) || 1)).padStart(3, "0")}
                </strong>
              </div>
            </div>
            <div className="bg-slate-50 px-4 py-2.5 border-t flex justify-end gap-2">
              <button type="button" onClick={() => setShowNewSeriesModal(false)} className="px-3 py-1.5 border rounded-lg">
                Cancel
              </button>
              <button type="submit" className="bg-[#4c3cce] text-white px-4 py-1.5 rounded-lg font-semibold">
                {editingSeriesId ? "Save Series Settings" : "Create & Apply Series"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ===================== CREATE / EDIT LEDGER MODAL ===================== */}
      {showNewLedgerModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
          <form onSubmit={handleSaveLedgerInline} className="w-full max-w-md bg-white rounded-xl shadow-2xl overflow-hidden text-xs">
            <div className="bg-slate-900 text-white px-4 py-3 font-bold flex items-center justify-between">
              <span>{editingAccountId ? "Alter GL / Sales Ledger" : "Create GL / Additional Ledger"}</span>
              <button type="button" onClick={() => setShowNewLedgerModal(null)} aria-label="Close ledger modal" title="Close (Esc)">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <div>
                <label className="block font-semibold text-slate-600 mb-1">Ledger Name *</label>
                <input
                  required
                  value={newLedgerName}
                  onChange={(e) => setNewLedgerName(e.target.value)}
                  placeholder="e.g. Freight & Forwarding / Packing Charges"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2"
                />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Account Group</label>
                  <select
                    value={newLedgerGroup}
                    onChange={(e) => setNewLedgerGroup(e.target.value as typeof newLedgerGroup)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  >
                    <option value="REVENUE">Income / Revenue</option>
                    <option value="EXPENSE">Expense / Charges</option>
                    <option value="ASSET">Asset / Receivable</option>
                    <option value="LIABILITY">Liability / Payable</option>
                    <option value="EQUITY">Capital / Equity</option>
                  </select>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Sub-Group</label>
                  <input
                    value={newLedgerSubGroup}
                    onChange={(e) => setNewLedgerSubGroup(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Opening Balance (₹)</label>
                  <input
                    type="number"
                    step="0.01"
                    value={newLedgerOpeningBalance}
                    onChange={(e) => setNewLedgerOpeningBalance(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">
                    {editingAccountId ? "Effective From Date (Change Date)" : "Effective From (Default: Books Start)"}
                  </label>
                  <input
                    type="date"
                    value={newLedgerEffectiveFrom}
                    onChange={(e) => setNewLedgerEffectiveFrom(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-2 font-mono"
                  />
                </div>
              </div>
            </div>
            <div className="bg-slate-50 px-4 py-2.5 border-t flex justify-end gap-2">
              <button type="button" onClick={() => setShowNewLedgerModal(null)} className="px-3 py-1.5 border rounded-lg">
                Cancel
              </button>
              <button type="submit" disabled={busy} className="bg-[#4c3cce] text-white px-4 py-1.5 rounded-lg font-semibold">
                {editingAccountId ? "Update Ledger" : "Save Ledger"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ===================== CREATE / EDIT PARTY & LEDGER MODAL (WITH FULL GSTIN PORTAL FETCH) ===================== */}
      {showNewPartyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <form
            onSubmit={handleCreatePartyInline}
            className="w-full max-w-3xl bg-white rounded-xl shadow-2xl overflow-hidden text-xs my-auto border border-slate-200"
          >
            <div className="bg-[#1c1f2e] text-white px-4 py-3 font-bold flex items-center justify-between">
              <span>
                {editingPartyId ? "Alter Party & Ledger Details" : "Party / Client / Vendor Master Creation (GST & Non-GST)"}
              </span>
              <button type="button" onClick={() => { setModalError(null); setShowNewPartyModal(false); }} aria-label="Close party modal" title="Close (Esc)">
                <X className="h-4 w-4" />
              </button>
            </div>
            {modalError && (
              <div className="mx-4 mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                {modalError}
              </div>
            )}

            {/* Step 1: Always Ask Party Registration Status First (Never Require GSTIN) */}
            <div className="bg-indigo-50/70 border-b border-indigo-100 p-4 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="font-bold text-slate-800 text-[11px]">
                  Step 1: Party Tax / GST Registration Status (Supports GST &amp; Non-GST)
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {(
                    [
                      ["Unregistered", "No GST (Unregistered / Consumer)"],
                      ["Regular", "Yes — GST Registered (Auto-Fill)"],
                      ["Composition", "Composition GSTIN"],
                      ["Overseas", "Overseas / Foreign Party"],
                    ] as const
                  ).map(([regVal, regLabel]) => (
                    <button
                      key={regVal}
                      type="button"
                      onClick={() => {
                        setNewPartyGstRegType(regVal);
                        if (regVal === "Unregistered" || regVal === "Overseas") {
                          setNewPartyGstin("");
                          setNewPartyGstStatus("");
                          setPartyGstinHint(null);
                        }
                      }}
                      className={`rounded-lg px-2.5 py-1 font-semibold border transition ${
                        newPartyGstRegType === regVal
                          ? "bg-[#4c3cce] text-white border-[#4c3cce]"
                          : "bg-white text-slate-700 border-slate-300"
                      }`}
                    >
                      {regLabel}
                    </button>
                  ))}
                </div>
              </div>

              {newPartyGstRegType === "Overseas" && (
                <div className="flex items-center gap-2 pt-1">
                  <span className="font-semibold text-slate-700">Country of Residence:</span>
                  <input
                    value={newPartyCountry}
                    onChange={(e) => setNewPartyCountry(e.target.value)}
                    placeholder="e.g. USA, UAE, Germany"
                    className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs font-medium"
                  />
                </div>
              )}

              {(newPartyGstRegType === "Regular" || newPartyGstRegType === "Composition" || newPartyGstRegType === "SEZ") && (
                <div className="space-y-2 pt-1 border-t border-indigo-200/70">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="font-bold text-[#4c3cce] uppercase text-[11px]">
                  Enter GSTIN / UIN (Optional Auto-Fetch for Trade Name, PAN, Address &amp; Status)
                </label>
                {newPartyGstStatus && (
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                      newPartyGstStatus.toLowerCase().includes("active")
                        ? "bg-emerald-100 text-emerald-800 border border-emerald-300"
                        : "bg-rose-100 text-rose-800 border border-rose-300"
                    }`}
                  >
                    GST Status: {newPartyGstStatus} {newPartyTaxpayerType ? `(${newPartyTaxpayerType})` : ""}
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-start gap-2">
                <div className="flex-1 min-w-[240px]">
                  <GstSmartInput
                    value={newPartyGstin}
                    knownParties={parties}
                    onChange={(val, meta) => {
                      setNewPartyGstin(val);
                      if (val.length >= 12) setNewPartyPan(meta?.pan || val.slice(2, 12));
                      if (meta?.stateName) setNewPartyState(meta.stateName);
                      if (val.length === 15) {
                        void handleFetchPartyByGstin(val, "local");
                      }
                    }}
                    placeholder="Enter State+PAN (e.g. 07AAACA0000A -> auto 1Z+Check)"
                    className="w-full rounded-lg border border-indigo-300 bg-white px-3 py-2 font-mono text-sm uppercase font-semibold"
                  />
                </div>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleFetchPartyByGstin(undefined, "local")}
                  className="rounded-lg border border-[#4c3cce]/30 bg-white px-3.5 py-2 font-semibold text-[#4c3cce] hover:bg-indigo-100"
                  title="Free DB Cache + PAN/State Agent (₹0 API cost)"
                >
                  {busy ? "..." : "Auto-Fetch"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => handleFetchPartyByGstin(undefined, "api")}
                  className="rounded-lg bg-[#4c3cce] px-3.5 py-2 font-semibold text-white hover:bg-[#3f31b8]"
                  title="Fetch live Trade Name, Proprietor, Address & PIN using GSTIN_API_KEY"
                >
                  {busy ? "Fetching..." : "API Key"}
                </button>
              </div>
              {partyGstinHint && (
                <div
                  className={`rounded-lg border px-2.5 py-1.5 text-[11px] flex flex-wrap items-center justify-between gap-2 ${
                    partyGstinHint.ok
                      ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                      : "bg-rose-50 border-rose-200 text-rose-700"
                  }`}
                >
                  <span>{partyGstinHint.text}</span>
                  <a
                    href="https://services.gst.gov.in/services/searchtp"
                    target="_blank"
                    rel="noreferrer"
                    className="underline font-semibold text-[#4c3cce]"
                  >
                    GST Portal Check ↗
                  </a>
                </div>
              )}
              <GstSmartPasteBox
                gstin={newPartyGstin}
                compact
                onParsed={(p) => {
                  if (p.gstin) setNewPartyGstin(p.gstin);
                  if (p.pan) setNewPartyPan(p.pan);
                  if (p.tradeName) {
                    setNewPartyName(p.tradeName);
                    if (!newPartyCodeCustom) setNewPartyCode(p.tradeName);
                  }
                  if (p.stateName) setNewPartyState(p.stateName);
                  if (p.address) setNewPartyAddress(p.address);
                  if (p.pincode) setNewPartyPincode(p.pincode);
                  setPartyGstinHint({
                    ok: true,
                    text: `Smart-Parsed (${p.tradeName || p.gstin}) • Saved to ₹0 DB Cache`,
                  });
                }}
                onStatus={onStatus}
              />
                </div>
              )}
            </div>

            <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Left Pane: Trade Name (Ledger Name), Party Legal Name, Address, Contact & Credit */}
              <div className="space-y-2.5">
                <div className="font-bold text-slate-700 border-b pb-1">Company, Ledger &amp; Mailing Details</div>
                <div>
                  <label className="block font-semibold text-slate-700 mb-0.5">
                    Company / Display Name (Duplicates Allowed) *
                  </label>
                  <input
                    required
                    value={newPartyName}
                    onChange={(e) => {
                      const val = e.target.value;
                      setNewPartyName(val);
                      if (!newPartyCodeCustom) setNewPartyCode(val);
                    }}
                    placeholder="Fetched Trade / Display Name"
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-bold text-slate-900"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-semibold text-slate-600 mb-0.5">
                      Unique Party / Ledger ID *
                    </label>
                    <input
                      required
                      value={newPartyCode}
                      onChange={(e) => {
                        setNewPartyCode(e.target.value);
                        setNewPartyCodeCustom(true);
                      }}
                      placeholder="Auto = Party Name (custom if duplicate)"
                      className="w-full rounded-lg border border-indigo-200 bg-indigo-50/40 px-2.5 py-1.5 font-mono text-xs font-semibold text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-0.5">
                      Group Ledger Link (Optional Master Party)
                    </label>
                    <input
                      list="existing-group-ledgers"
                      value={newPartyGroupLedger}
                      onChange={(e) => setNewPartyGroupLedger(e.target.value)}
                      placeholder="Link 2+ ledgers to same party group"
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
                    />
                    <datalist id="existing-group-ledgers">
                      {Array.from(
                        new Set(
                          parties
                            .flatMap((p) => [p.group_ledger_name, p.name])
                            .filter((x): x is string => Boolean(x && x.trim()))
                        )
                      ).map((g) => (
                        <option key={g} value={g} />
                      ))}
                    </datalist>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-semibold text-slate-600 mb-0.5">Party / Legal Proprietor Name</label>
                    <input
                      value={newPartyLegalName}
                      onChange={(e) => setNewPartyLegalName(e.target.value)}
                      placeholder="Legal Name from GST"
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-0.5">Ledger Type</label>
                    <select
                      value={newPartyType}
                      onChange={(e) => setNewPartyType(e.target.value as typeof newPartyType)}
                      className="w-full rounded-lg border border-slate-300 px-2 py-1.5 font-semibold"
                    >
                      <option value="CUSTOMER">Sundry Debtor (Customer)</option>
                      <option value="VENDOR">Sundry Creditor (Supplier)</option>
                      <option value="BOTH">Both (Debtor &amp; Creditor)</option>
                    </select>
                  </div>
                </div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-0.5">Registered Address</label>
                  <textarea
                    rows={2}
                    value={newPartyAddress}
                    onChange={(e) => setNewPartyAddress(e.target.value)}
                    placeholder="Auto-filled from GST Portal or enter address..."
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={newPartyState}
                    onChange={(e) => setNewPartyState(e.target.value)}
                    placeholder="State (e.g. Delhi)"
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5"
                  />
                  <input
                    value={newPartyPincode}
                    onChange={(e) => setNewPartyPincode(e.target.value)}
                    placeholder="Pincode"
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={newPartyPhone}
                    onChange={(e) => setNewPartyPhone(e.target.value)}
                    placeholder="Mobile Number"
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5"
                  />
                  <input
                    type="email"
                    value={newPartyEmail}
                    onChange={(e) => setNewPartyEmail(e.target.value)}
                    placeholder="Email Address"
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5"
                  />
                </div>
              </div>

              {/* Right Pane: Tax (PAN), Credit Control & Banking Details */}
              <div className="space-y-2.5">
                <div className="font-bold text-slate-700 border-b pb-1">Tax, Credit &amp; Bank Account Details</div>
                <div>
                  <label className="block font-semibold text-slate-600 mb-0.5">PAN / IT No. (Auto from GSTIN)</label>
                  <input
                    value={newPartyPan}
                    onChange={(e) => setNewPartyPan(e.target.value.toUpperCase())}
                    placeholder="ABCDE1234F"
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono uppercase font-semibold"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[10px] text-slate-500">Credit Limit ₹</label>
                    <input
                      type="number"
                      value={newPartyCreditLimit}
                      onChange={(e) => setNewPartyCreditLimit(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2 py-1.5 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-500">Terms (Days)</label>
                    <input
                      type="number"
                      value={newPartyTerms}
                      onChange={(e) => setNewPartyTerms(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2 py-1.5 font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] text-slate-500">Credit Status</label>
                    <select
                      value={newPartyCreditStatus}
                      onChange={(e) => setNewPartyCreditStatus(e.target.value as typeof newPartyCreditStatus)}
                      className="w-full rounded-lg border border-slate-300 px-1.5 py-1.5"
                    >
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="HOLD">HOLD</option>
                      <option value="BLOCKED">BLOCKED</option>
                    </select>
                  </div>
                </div>
                <div className="flex gap-4 pt-1">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium">
                    <input type="checkbox" checked={newPartyTds} onChange={(e) => setNewPartyTds(e.target.checked)} />
                    Is TDS Deductible
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium">
                    <input type="checkbox" checked={newPartyTcs} onChange={(e) => setNewPartyTcs(e.target.checked)} />
                    TCS Applicable
                  </label>
                </div>

                <div className="font-bold text-slate-700 border-b pb-1 pt-2">Bank Details (For Payments / Invoice)</div>
                <input
                  value={newPartyBankName}
                  onChange={(e) => setNewPartyBankName(e.target.value)}
                  placeholder="Bank Name & Branch"
                  className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                />
                <div className="grid grid-cols-2 gap-2">
                  <input
                    value={newPartyBankAcc}
                    onChange={(e) => setNewPartyBankAcc(e.target.value)}
                    placeholder="Bank Account No."
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                  />
                  <input
                    value={newPartyBankIfsc}
                    onChange={(e) => setNewPartyBankIfsc(e.target.value.toUpperCase())}
                    placeholder="IFSC Code"
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono uppercase"
                  />
                </div>
              </div>
            </div>

            <div className="bg-slate-50 px-4 py-2.5 border-t flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewPartyModal(false)}
                className="px-3.5 py-1.5 border rounded-lg font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                className="bg-[#4c3cce] text-white px-5 py-1.5 rounded-lg font-semibold hover:bg-[#3f31b8]"
              >
                {editingPartyId ? "Save Changes" : "Save Party & Create Ledger"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ===================== STOCK ITEM CREATION MODAL (CLEAN LAYOUT + ML HSN) ===================== */}
      {showNewStockItemModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <form
            onSubmit={handleCreateStockItemInline}
            className="w-full max-w-3xl bg-white rounded-xl shadow-2xl overflow-hidden text-xs my-auto border border-slate-200"
          >
            <div className="bg-[#1c1f2e] text-white px-4 py-3 font-bold flex items-center justify-between">
              <span>
                {editingStockItemId
                  ? "Alter Stock Item (Edit SKU / HSN / GST / Effective Date)"
                  : "Stock Item Creation (ML Auto HSN & GST Statutory Master)"}
              </span>
              <button type="button" onClick={() => { setModalError(null); setShowNewStockItemModal(false); }} aria-label="Close stock item modal" title="Close (Esc)">
                <X className="h-4 w-4" />
              </button>
            </div>
            {modalError && (
              <div className="mx-4 mt-3 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700">
                {modalError}
              </div>
            )}

            <div className="p-4 grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* Left Column: Name, (alias), Description, Under, Units */}
              <div className="space-y-3">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="font-semibold text-slate-700">Name *</label>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => suggestHsnForNewStockItem(undefined, "local")}
                        className="text-[11px] font-bold text-[#4c3cce] hover:underline flex items-center gap-1"
                      >
                        <Wand2 className="h-3 w-3" /> Auto-Fetch HSN
                      </button>
                      <button
                        type="button"
                        onClick={() => suggestHsnForNewStockItem(undefined, "api")}
                        className="rounded bg-[#4c3cce] px-2 py-0.5 text-[10px] font-bold text-white hover:bg-[#3f31b8]"
                      >
                        API Key
                      </button>
                    </div>
                  </div>
                  <input
                    required
                    value={newItemName}
                    onChange={(e) => setNewItemName(e.target.value)}
                    onBlur={() => {
                      if (newItemName.trim().length >= 3) void suggestHsnForNewStockItem();
                    }}
                    placeholder="e.g. Industrial Valve 2-Inch"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold text-slate-900"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-600 mb-1">
                    Unique SKU ID / Alias / Part No. * (Item Name can repeat; SKU must be unique)
                  </label>
                  <input
                    value={newItemSku}
                    onChange={(e) => setNewItemSku(e.target.value.toUpperCase())}
                    placeholder="Auto-generated if blank"
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono uppercase"
                  />
                </div>

                <div>
                  <label className="block font-semibold text-slate-600 mb-1">Description</label>
                  <textarea
                    rows={2}
                    value={newItemDesc}
                    onChange={(e) => setNewItemDesc(e.target.value)}
                    placeholder="Specification or catalog note..."
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5"
                  />
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block font-semibold text-slate-600 mb-1">Under (Group)</label>
                    <select
                      value={newItemUnder}
                      onChange={(e) => setNewItemUnder(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-medium"
                    >
                      <option value="Primary">Primary</option>
                      <option value="Finished Goods">Finished Goods</option>
                      <option value="Raw Materials">Raw Materials</option>
                      <option value="Trading Goods">Trading Goods</option>
                      <option value="Services">Services</option>
                    </select>
                  </div>
                  {(() => {
                    const editingItemObj = editingStockItemId
                      ? inventoryItems.find((x) => x.id === editingStockItemId)
                      : null;
                    const isModalUnitLocked = Boolean(editingItemObj?.is_unit_locked);
                    return (
                      <div>
                        <label className="block font-semibold text-slate-600 mb-1">
                          Base Unit {isModalUnitLocked ? "🔒 (Locked After Entry)" : editingStockItemId ? "🔓 (Editable — 0 Entries)" : "& Custom Unit"}
                        </label>
                        {isModalUnitLocked ? (
                          <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 font-mono font-bold text-amber-900 flex items-center justify-between">
                            <span>{newItemUnit}</span>
                            <span className="text-[10px] font-sans text-amber-700">Entries exist (Alter in Unit Master)</span>
                          </div>
                        ) : (
                          <div className="flex gap-1">
                            <select
                              value={newItemUnit}
                              onChange={(e) => {
                                const u = e.target.value;
                                setNewItemUnit(u);
                                const mapped = GST_UQC_LIST.find((x) => x.unit === u);
                                if (mapped) setNewItemUqc(mapped.uqc);
                              }}
                              className="w-24 rounded-lg border border-slate-300 px-2 py-1.5 font-medium"
                            >
                              {GST_UQC_LIST.map((u) => (
                                <option key={u.unit} value={u.unit}>
                                  {u.unit}
                                </option>
                              ))}
                            </select>
                            <input
                              value={newItemCustomUnit}
                              onChange={(e) => setNewItemCustomUnit(e.target.value)}
                              placeholder="Custom unit"
                              className="w-full rounded-lg border border-slate-300 px-2 py-1.5"
                            />
                          </div>
                        )}
                      </div>
                    );
                  })()}
                </div>

                {/* GST UQC Unit Mapping (User can accept auto-map or manually pick UQC) */}
                <div>
                  <label className="block font-semibold text-slate-600 mb-1">
                    GST UQC Reporting Mapping (Formal Name)
                  </label>
                  <select
                    value={newItemUqc}
                    onChange={(e) => setNewItemUqc(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono text-xs"
                  >
                    {GST_UQC_LIST.map((u) => (
                      <option key={u.uqc} value={u.uqc}>
                        {u.uqc}
                      </option>
                    ))}
                    <option value="OTH-OTHERS">OTH-OTHERS</option>
                  </select>
                </div>

                {/* Alternate / Additional Units Builder (Up to 3 Alt Units + Auto Std Equivalence) */}
                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="font-bold text-slate-700 text-[11px]">
                      Alternate Units (Max 3 • Ratio Optional)
                    </span>
                    <div className="flex items-center gap-2">
                      {newItemAltUnits.length < 3 && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              const base = (newItemCustomUnit.trim() || newItemUnit || "PCS").toUpperCase();
                              const suggestions = getSuggestedRelatedUnits(base).filter(
                                (s) => !newItemAltUnits.some((a) => normalizeUnitSymbol(a.unit) === normalizeUnitSymbol(s.unit))
                              );
                              if (suggestions.length > 0) {
                                setNewItemAltUnits((prev) =>
                                  [
                                    ...prev,
                                    ...suggestions.slice(0, 3 - prev.length).map((s) => ({
                                      unit: s.unit,
                                      uqc: `${s.unit}-OTHERS`,
                                      hasRelation: true,
                                      ratio: String(s.factorFromBase),
                                    })),
                                  ].slice(0, 3)
                                );
                              }
                            }}
                            className="text-[10px] font-semibold text-emerald-700 hover:underline"
                          >
                            + Auto Std Family
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setNewItemAltUnits((prev) =>
                                prev.length >= 3
                                  ? prev
                                  : [
                                      ...prev,
                                      { unit: "KGS", uqc: "KGS-KILOGRAMS", hasRelation: false, ratio: "1" },
                                    ]
                              )
                            }
                            className="text-[11px] font-bold text-[#4c3cce] hover:underline"
                          >
                            + Add Alt Unit ({newItemAltUnits.length}/3)
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                  {newItemAltUnits.length === 0 ? (
                    <div className="text-[11px] text-slate-500">
                      Single unit item ({newItemCustomUnit.trim() || newItemUnit}). Add extra units only if item also tracks Weight (KGS) or Dimension (SQF).
                    </div>
                  ) : (
                    <div className="space-y-1.5">
                      {newItemAltUnits.map((alt, idx) => (
                        <div key={idx} className="grid grid-cols-12 gap-1 items-center text-[11px]">
                          <input
                            value={alt.unit}
                            onChange={(e) =>
                              setNewItemAltUnits((p) =>
                                p.map((x, i) => (i === idx ? { ...x, unit: e.target.value } : x))
                              )
                            }
                            placeholder="Unit"
                            className="col-span-3 rounded border border-slate-300 bg-white px-1.5 py-1 font-mono"
                          />
                          <select
                            value={alt.hasRelation ? "YES" : "NO"}
                            onChange={(e) =>
                              setNewItemAltUnits((p) =>
                                p.map((x, i) => (i === idx ? { ...x, hasRelation: e.target.value === "YES" } : x))
                              )
                            }
                            className="col-span-5 rounded border border-slate-300 bg-white px-1 py-1"
                          >
                            <option value="YES">Fixed Relation</option>
                            <option value="NO">No Relation (Indep.)</option>
                          </select>
                          {alt.hasRelation ? (
                            <input
                              type="number"
                              step="0.001"
                              value={alt.ratio}
                              onChange={(e) =>
                                setNewItemAltUnits((p) =>
                                  p.map((x, i) => (i === idx ? { ...x, ratio: e.target.value } : x))
                                )
                              }
                              placeholder="Ratio"
                              className="col-span-3 rounded border border-slate-300 bg-white px-1.5 py-1 text-right font-mono"
                              title={`1 ${newItemCustomUnit || newItemUnit} = ? ${alt.unit}`}
                            />
                          ) : (
                            <span className="col-span-3 text-center text-[10px] text-slate-500">Manual</span>
                          )}
                          <button
                            type="button"
                            onClick={() => setNewItemAltUnits((p) => p.filter((_, i) => i !== idx))}
                            className="col-span-1 text-rose-500 hover:text-rose-700 text-center"
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>

              {/* Right Column: Statutory Details (HSN/SAC & GST Rate Details + Opt-In Custom Duty) */}
              <div className="space-y-3 border-t md:border-t-0 md:border-l border-slate-200 pt-3 md:pt-0 md:pl-4">
                <div className="font-bold text-[#4c3cce] uppercase text-[11px]">Statutory Details</div>
                <div className="flex items-center justify-between gap-2">
                  <label className="font-semibold text-slate-700">GST Applicability</label>
                  <select
                    value={newItemGstApplicable}
                    onChange={(e) =>
                      setNewItemGstApplicable(e.target.value as "Applicable" | "Not Applicable")
                    }
                    className="rounded-lg border border-slate-300 px-2.5 py-1 font-semibold"
                  >
                    <option value="Applicable">Applicable</option>
                    <option value="Not Applicable">Not Applicable</option>
                  </select>
                </div>

                {newItemGstApplicable === "Applicable" && (
                  <>
                    <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 space-y-2">
                      <div className="font-bold text-slate-700">HSN/SAC &amp; Related Details</div>
                      <select
                        value={newItemHsnSource}
                        onChange={(e) =>
                          setNewItemHsnSource(e.target.value as typeof newItemHsnSource)
                        }
                        className="w-full rounded border border-slate-300 bg-white px-2 py-1"
                      >
                        <option value="Specify Details Here">Specify Details Here</option>
                        <option value="As per Company/Stock Group">As per Company/Stock Group</option>
                      </select>
                      <div className="grid grid-cols-3 gap-2">
                        <input
                          value={newItemHsn}
                          onChange={(e) => {
                            const h = e.target.value;
                            setNewItemHsn(h);
                            const clean = extractCleanHsCode(h);
                            const hsnHit = clean.length >= 4 ? lookupHsnByCode(clean) : null;
                            if (hsnHit) {
                              setNewItemHsnDesc(hsnHit.description);
                              setNewItemGstRate(String(hsnHit.gstRate));
                            }
                            const inferredSupply = inferSupplyTypeFromHsnAndCompany(h, features);
                            setNewItemUnder((prev) =>
                              inferredSupply === "Services"
                                ? "Services"
                                : prev === "Services"
                                  ? features.goodsSubType === "MANUFACTURING"
                                    ? "Finished Goods"
                                    : "Trading Goods"
                                  : prev
                            );
                            const duty = suggestCustomDutyRateByHsn(h, newItemName);
                            setNewItemCustomDutyRate(String(duty.rate));
                            setNewItemCustomDutyRule(duty.rule);
                            setNewItemCustomDutyVerified(false);
                          }}
                          placeholder="HSN/SAC"
                          className="rounded border border-slate-300 bg-white px-2 py-1.5 font-mono font-bold"
                        />
                        <input
                          value={newItemHsnDesc}
                          onChange={(e) => setNewItemHsnDesc(e.target.value)}
                          placeholder="HSN Description"
                          className="col-span-2 rounded border border-slate-300 bg-white px-2 py-1.5"
                        />
                      </div>
                      <div className="text-[10px] font-semibold text-indigo-700 flex items-center justify-between">
                        <span>
                          Auto Classification:{" "}
                          <strong className="uppercase">
                            {inferSupplyTypeFromHsnAndCompany(newItemHsn, features)}
                          </strong>{" "}
                          {newItemHsn.trim().startsWith("99") ? "(SAC Ch.99)" : "(Goods HSN)"}
                        </span>
                        {!editingStockItemId && (
                          <span className="font-mono text-slate-500">
                            Initial Effective: {newItemEffectiveFrom} (Books Start)
                          </span>
                        )}
                      </div>
                      {editingStockItemId &&
                        (newItemHsn.trim() !== origItemHsn.trim() ||
                          newItemGstRate.trim() !== origItemGstRate.trim()) && (
                        <div className="rounded border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[11px] font-semibold text-amber-900 flex flex-wrap items-center justify-between gap-2">
                          <span>
                            {newItemHsn.trim() !== origItemHsn.trim()
                              ? `HSN Changed (${origItemHsn || "Old"} → ${newItemHsn})`
                              : `GST Rate Changed (${origItemGstRate || "Old"}% → ${newItemGstRate}%)`}{" "}
                            — Effective From Date:
                          </span>
                          <input
                            type="date"
                            required
                            value={newItemEffectiveFrom}
                            onChange={(e) => setNewItemEffectiveFrom(e.target.value)}
                            className="rounded border border-amber-400 bg-white px-2 py-0.5 font-mono text-[11px] text-slate-900"
                          />
                        </div>
                      )}
                    </div>

                    <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5 space-y-2">
                      <div className="font-bold text-slate-700">GST Rate &amp; Related Details</div>
                      <select
                        value={newItemRateSource}
                        onChange={(e) =>
                          setNewItemRateSource(e.target.value as typeof newItemRateSource)
                        }
                        className="w-full rounded border border-slate-300 bg-white px-2 py-1"
                      >
                        <option value="Specify Details Here">Specify Details Here</option>
                        <option value="As per Company/Stock Group">As per Company/Stock Group</option>
                      </select>
                      <div className="grid grid-cols-2 gap-2">
                        <select
                          value={newItemTaxability}
                          onChange={(e) =>
                            setNewItemTaxability(e.target.value as typeof newItemTaxability)
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1.5"
                        >
                          <option value="Taxable">Taxable</option>
                          <option value="Exempt">Exempt</option>
                          <option value="Nil Rated">Nil Rated</option>
                          <option value="Non-GST">Non-GST</option>
                        </select>
                        <select
                          value={newItemTaxability === "Taxable" ? newItemGstRate : "0"}
                          disabled={newItemTaxability !== "Taxable"}
                          onChange={(e) => setNewItemGstRate(e.target.value)}
                          className="rounded border border-slate-300 bg-white px-2 py-1.5 font-mono font-bold"
                        >
                          <option value="0">0% GST</option>
                          <option value="5">5% GST</option>
                          <option value="12">12% GST</option>
                          <option value="18">18% GST</option>
                          <option value="28">28% GST</option>
                          <option value="40">40% GST (GST 2.0)</option>
                        </select>
                      </div>
                    </div>

                    {/* Opt-In Custom Duty Rate (Import / Export Items Only) */}
                    <div className="rounded-lg border border-amber-200 bg-amber-50/40 p-2.5 space-y-2">
                      <label className="inline-flex items-center gap-2 font-bold text-amber-900 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={newItemCustomsEnabled || isImportExportContext}
                          onChange={(e) => setNewItemCustomsEnabled(e.target.checked)}
                          className="accent-amber-600"
                        />
                        Enable Custom Duty Rate (For Import / Export Ledger Items)
                      </label>
                      {(newItemCustomsEnabled || isImportExportContext) && (
                        <div className="space-y-1.5 text-[11px]">
                          <div className="text-amber-800">{newItemCustomDutyRule}</div>
                          <div className="grid grid-cols-2 gap-2 items-center">
                            <div>
                              <label className="block text-[10px] text-slate-600">Suggested Custom Duty %</label>
                              <input
                                type="number"
                                step="0.5"
                                value={newItemCustomDutyRate}
                                onChange={(e) => {
                                  setNewItemCustomDutyRate(e.target.value);
                                  setNewItemCustomDutyVerified(true);
                                }}
                                className="w-full rounded border border-amber-300 bg-white px-2 py-1 font-mono font-bold"
                              />
                            </div>
                            <div>
                              <label className="block text-[10px] text-slate-600">
                                Effective Date &amp; Time (Customs)
                              </label>
                              <input
                                type="datetime-local"
                                value={customsDateTime}
                                onChange={(e) => setCustomsDateTime(e.target.value)}
                                className="w-full rounded border border-amber-300 bg-white px-1.5 py-1 font-mono text-[10px]"
                              />
                            </div>
                          </div>
                          <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700 cursor-pointer pt-0.5">
                            <input
                              type="checkbox"
                              checked={newItemCustomDutyVerified}
                              onChange={(e) => setNewItemCustomDutyVerified(e.target.checked)}
                              className="accent-emerald-600"
                            />
                            Verified Custom Duty Rate for Tariff Saving
                          </label>
                        </div>
                      )}
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* Remembered Effective-Dated GST / HSN / Rate History (when Altering an Item) */}
            {editingStockItemId && (() => {
              const cur = inventoryItems.find((x) => x.id === editingStockItemId);
              if (!cur) return null;
              const gstHist = parseHistoryArray<GstHistoryEntry>(cur.gst_rate_history);
              const hsnHist = parseHistoryArray<HsnHistoryEntry>(cur.hsn_history);
              const rateHist = parseHistoryArray<RateHistoryEntry>(cur.rate_history);
              return (
                <div className="mx-4 mb-2 rounded-lg border border-indigo-200 bg-indigo-50/40 p-2.5 text-[11px] space-y-1">
                  <div className="font-bold text-indigo-900">
                    Effective-Dated History (Old Rates, HSN &amp; GST Preserved by Date)
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-slate-700 font-mono text-[10px]">
                    <div>
                      <span className="font-sans font-semibold text-slate-500 block">Item Rate History</span>
                      {rateHist.length
                        ? rateHist.map((r) => `${r.effectiveFrom}: ₹${r.rate}`).join(" → ")
                        : `Initial: ₹${cur.avg_cost}`}
                    </div>
                    <div>
                      <span className="font-sans font-semibold text-slate-500 block">GST % History</span>
                      {gstHist.length
                        ? gstHist.map((g) => `${g.effectiveFrom}: ${g.gstRate}%`).join(" → ")
                        : `Current: ${cur.gst_rate}%`}
                    </div>
                    <div>
                      <span className="font-sans font-semibold text-slate-500 block">HSN History</span>
                      {hsnHist.length
                        ? hsnHist.map((h) => `${h.effectiveFrom}: ${h.hsnCode}`).join(" → ")
                        : `Current: ${cur.hsn_code}`}
                    </div>
                  </div>
                </div>
              );
            })()}

            {/* Optional Standard Rates (Time Period / Monthly) */}
            <div className="mx-4 mb-2 rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <label className="inline-flex items-center gap-2 font-bold text-slate-800 cursor-pointer text-xs">
                  <input
                    type="checkbox"
                    checked={enableStandardRates}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setEnableStandardRates(next);
                      if (next && newItemRatePeriods.length === 0) {
                        const start = newItemEffectiveFrom || currentEntity?.books_beginning_from || "2026-04-01";
                        const dt = new Date(`${start}T00:00:00Z`);
                        const endDt = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0));
                        setNewItemRatePeriods([
                          {
                            id: `rp_${Date.now()}`,
                            periodLabel: start.slice(0, 7),
                            effectiveFrom: start,
                            effectiveTo: endDt.toISOString().slice(0, 10),
                            rate: newItemRate || "0",
                          },
                        ]);
                      }
                    }}
                    className="accent-[#4c3cce]"
                  />
                  Enable Standard Rates (Monthly / Time Period) — Optional (Default ₹0)
                </label>
                {enableStandardRates && (
                  <button
                    type="button"
                    onClick={() => {
                      const today = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10);
                      setNewItemRatePeriods((p) => [
                        ...p,
                        {
                          id: `rp_${Date.now()}`,
                          periodLabel: today.slice(0, 7),
                          effectiveFrom: today,
                          effectiveTo: "",
                          rate: newItemRate || "0",
                        },
                      ]);
                    }}
                    className="rounded border border-indigo-300 bg-white px-2.5 py-1 text-[11px] font-bold text-[#4c3cce] hover:bg-indigo-50"
                  >
                    + Add Rate Period
                  </button>
                )}
              </div>

              {enableStandardRates && (
                <div className="space-y-1.5 pt-1">
                  {newItemRatePeriods.map((rp, idx) => (
                    <div key={rp.id} className="grid grid-cols-12 gap-1.5 items-center text-[11px]">
                      <input
                        value={rp.periodLabel}
                        onChange={(e) =>
                          setNewItemRatePeriods((p) =>
                            p.map((x, i) => (i === idx ? { ...x, periodLabel: e.target.value } : x))
                          )
                        }
                        placeholder="Month / Label (e.g. Dec 2026)"
                        className="col-span-3 rounded border border-slate-300 bg-white px-2 py-1"
                      />
                      <input
                        type="date"
                        value={rp.effectiveFrom}
                        onChange={(e) =>
                          setNewItemRatePeriods((p) =>
                            p.map((x, i) => (i === idx ? { ...x, effectiveFrom: e.target.value } : x))
                          )
                        }
                        className="col-span-3 rounded border border-slate-300 bg-white px-1.5 py-1 font-mono"
                        title="Applicable From Date"
                      />
                      <input
                        type="date"
                        value={rp.effectiveTo}
                        onChange={(e) =>
                          setNewItemRatePeriods((p) =>
                            p.map((x, i) => (i === idx ? { ...x, effectiveTo: e.target.value } : x))
                          )
                        }
                        className="col-span-3 rounded border border-slate-300 bg-white px-1.5 py-1 font-mono"
                        title="Applicable To Date (Optional)"
                      />
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={rp.rate}
                        onChange={(e) => {
                          const val = e.target.value;
                          setNewItemRatePeriods((p) =>
                            p.map((x, i) => (i === idx ? { ...x, rate: val } : x))
                          );
                          setNewItemRate(val);
                        }}
                        placeholder="Rate ₹ (0 ok)"
                        className="col-span-2 rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono font-bold"
                      />
                      <button
                        type="button"
                        onClick={() => setNewItemRatePeriods((p) => p.filter((_, i) => i !== idx))}
                        className="col-span-1 text-rose-500 hover:text-rose-700 font-bold text-center"
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Bottom Opening Balance & Effective From Row */}
            <div className="mx-4 mb-4 rounded-lg border border-slate-200 bg-slate-50 p-3 grid grid-cols-2 sm:grid-cols-5 gap-2 items-end">
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                  {editingStockItemId ? "Effective From Date" : "Effective Date (Books Start)"}
                </label>
                <input
                  type="date"
                  value={newItemEffectiveFrom}
                  onChange={(e) => setNewItemEffectiveFrom(e.target.value)}
                  className="w-full rounded border border-indigo-300 bg-white px-2 py-1.5 font-mono font-semibold text-slate-900"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                  {editingStockItemId ? "Stock Quantity" : "Opening Quantity"}
                </label>
                <input
                  type="number"
                  step="0.01"
                  value={newItemOpeningQty}
                  onChange={(e) => setNewItemOpeningQty(e.target.value)}
                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">
                  Standard Rate (₹, Opt. Def 0)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={newItemRate}
                  onChange={(e) => setNewItemRate(e.target.value)}
                  placeholder="0"
                  className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-right font-mono"
                />
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">per</label>
                <div className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-slate-700 font-medium">
                  {newItemUnit}
                </div>
              </div>
              <div>
                <label className="block text-[10px] font-semibold text-slate-500 mb-0.5">Opening Value</label>
                <div className="rounded border border-slate-200 bg-white px-2.5 py-1.5 text-right font-mono font-bold text-slate-900">
                  ₹{formatInr((Number(newItemOpeningQty) || 0) * (Number(newItemRate) || 0))}
                </div>
              </div>
            </div>

            <div className="bg-slate-50 px-4 py-2.5 border-t flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowNewStockItemModal(false)}
                className="px-3.5 py-1.5 border rounded-lg font-medium"
              >
                Q: Quit
              </button>
              <button
                type="submit"
                disabled={busy}
                className="bg-[#4c3cce] text-white px-5 py-1.5 rounded-lg font-semibold hover:bg-[#3f31b8]"
              >
                {editingStockItemId ? "A: Update Stock Item" : "A: Accept Stock Item"}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* ===================== CURRENCY CREATION MASTER (PRIMARY + SECONDARY FX) ===================== */}
      {showCurrencyModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <div className="w-full max-w-xl bg-white rounded-xl shadow-2xl overflow-hidden text-xs border border-slate-200 my-auto">
            <div className="bg-[#1c1f2e] text-white px-4 py-3 font-bold flex items-center justify-between">
              <span className="flex items-center gap-1.5">
                <Coins className="h-4 w-4 text-indigo-300" /> Currency Master (Primary Company Currency &amp; Secondary FX)
              </span>
              <button type="button" onClick={() => setShowCurrencyModal(false)} aria-label="Close currency modal" title="Close (Esc)">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-4">
              {/* Primary Company Currency */}
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-2">
                <div className="font-bold text-slate-800">1. Company Primary Currency</div>
                <div className="grid grid-cols-3 gap-2">
                  <input
                    value={editPrimaryCurCode}
                    onChange={(e) => setEditPrimaryCurCode(e.target.value.toUpperCase())}
                    placeholder="Code (INR / USD)"
                    className="rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase font-bold"
                  />
                  <input
                    value={editPrimaryCurSymbol}
                    onChange={(e) => setEditPrimaryCurSymbol(e.target.value)}
                    placeholder="Symbol (₹ / $)"
                    className="rounded border border-slate-300 bg-white px-2.5 py-1.5 font-bold"
                  />
                  <input
                    value={editPrimaryCurName}
                    onChange={(e) => setEditPrimaryCurName(e.target.value)}
                    placeholder="Name (Indian Rupee)"
                    className="rounded border border-slate-300 bg-white px-2.5 py-1.5"
                  />
                </div>
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={busy || !currentEntity}
                    onClick={async () => {
                      if (!currentEntity) return;
                      setBusy(true);
                      try {
                        const res = await fetch("/api/accounting/entities", {
                          method: "PATCH",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                            tenantId,
                            entityId: currentEntity.id,
                            featureFlags: {
                              primaryCurrency: {
                                code: editPrimaryCurCode.trim().toUpperCase() || "INR",
                                symbol: editPrimaryCurSymbol.trim() || "₹",
                                name: editPrimaryCurName.trim() || "Indian Rupee",
                              },
                            },
                          }),
                        });
                        if (res.ok) {
                          await onReloadWorkspace();
                          onStatus(`Updated primary currency to ${editPrimaryCurCode} (${editPrimaryCurSymbol})`);
                        }
                      } finally {
                        setBusy(false);
                      }
                    }}
                    className="rounded bg-[#4c3cce] px-3 py-1 font-semibold text-white hover:bg-[#3f31b8]"
                  >
                    Save Primary Currency
                  </button>
                </div>
              </div>

              {/* Add Secondary Currency */}
              <div className="rounded-lg border border-indigo-200 bg-indigo-50/40 p-3 space-y-2">
                <div className="font-bold text-[#4c3cce]">
                  2. Create Secondary Currency (Auto-Unlocks Foreign Exchange on Sales Invoice)
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  <input
                    value={newSecCurCode}
                    onChange={(e) => setNewSecCurCode(e.target.value.toUpperCase())}
                    placeholder="USD"
                    className="rounded border border-slate-300 bg-white px-2 py-1.5 font-mono uppercase font-bold"
                  />
                  <input
                    value={newSecCurSymbol}
                    onChange={(e) => setNewSecCurSymbol(e.target.value)}
                    placeholder="$"
                    className="rounded border border-slate-300 bg-white px-2 py-1.5 font-bold"
                  />
                  <input
                    value={newSecCurName}
                    onChange={(e) => setNewSecCurName(e.target.value)}
                    placeholder="US Dollar"
                    className="rounded border border-slate-300 bg-white px-2 py-1.5"
                  />
                  <input
                    type="number"
                    step="0.0001"
                    value={newSecCurRate}
                    onChange={(e) => setNewSecCurRate(e.target.value)}
                    placeholder="95"
                    className="rounded border border-slate-300 bg-white px-2 py-1.5 text-right font-mono font-bold"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-indigo-900">
                  <span className="font-mono">
                    Preview: {newSecCurSymbol}5 @ {primaryCurrency.symbol}
                    {Number(newSecCurRate) || 0} = {primaryCurrency.symbol}
                    {formatInr(5 * (Number(newSecCurRate) || 0))} ({primaryCurrency.code})
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      const code = newSecCurCode.trim().toUpperCase();
                      if (!code) return;
                      const spec: SecondaryCurrencySpec = {
                        id: `cur_${Date.now()}`,
                        code,
                        symbol: newSecCurSymbol.trim() || code,
                        name: newSecCurName.trim() || code,
                        rateToPrimary: newSecCurRate || "1",
                      };
                      setSecondaryCurrencies((prev) => [...prev.filter((c) => c.code !== code), spec]);
                      setActiveCurrencyCode(code);
                      setInvoiceExchangeRate(spec.rateToPrimary);
                      onStatus(`Created Secondary Currency ${code} (${spec.symbol}) @ ${primaryCurrency.symbol}${spec.rateToPrimary}`);
                    }}
                    className="rounded bg-[#4c3cce] px-3 py-1 font-semibold text-white hover:bg-[#3f31b8]"
                  >
                    + Add &amp; Use Currency
                  </button>
                </div>

                {secondaryCurrencies.length > 0 && (
                  <div className="pt-2 border-t border-indigo-200/70 space-y-1">
                    {secondaryCurrencies.map((c) => (
                      <div key={c.id} className="flex items-center justify-between bg-white rounded border border-slate-200 px-2.5 py-1">
                        <span className="font-mono font-semibold">
                          {c.code} ({c.symbol}) — 1 {c.code} = {primaryCurrency.symbol}
                          {c.rateToPrimary}
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setSecondaryCurrencies((p) => p.filter((x) => x.id !== c.id));
                            if (activeCurrencyCode === c.code) {
                              setActiveCurrencyCode(primaryCurrency.code);
                              setInvoiceExchangeRate("1");
                            }
                          }}
                          className="text-rose-500 hover:underline font-semibold"
                        >
                          Remove
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
            <div className="bg-slate-50 px-4 py-2.5 border-t flex justify-end">
              <button
                type="button"
                onClick={() => setShowCurrencyModal(false)}
                className="rounded-lg bg-[#1c1f2e] px-4 py-1.5 font-semibold text-white"
              >
                Done (Esc)
              </button>
            </div>
          </div>
        </div>
      )}
      {/* ===================== INDUSTRY BILL GALLERY (45+) & CUSTOM USER DESIGNER + SIGNATURE ===================== */}
      {showFormatSigModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <div className="w-full max-w-4xl bg-white rounded-2xl shadow-2xl overflow-hidden text-xs my-auto border border-slate-200">
            <div className="bg-[#1c1f2e] text-white px-5 py-3 font-bold flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <PenTool className="h-4 w-4 text-indigo-300" />
                <span>Industry Bill Formats ({allCombinedTemplates.length}) &amp; Custom Invoice Designer</span>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setDesignerTab("GALLERY")}
                  className={`rounded-md px-3 py-1 text-[11px] font-semibold ${
                    designerTab === "GALLERY" ? "bg-[#4c3cce] text-white" : "bg-slate-800 text-slate-300"
                  }`}
                >
                  1. Industry Templates ({allCombinedTemplates.length})
                </button>
                <button
                  type="button"
                  onClick={() => setDesignerTab("BUILDER")}
                  className={`rounded-md px-3 py-1 text-[11px] font-semibold ${
                    designerTab === "BUILDER" ? "bg-[#4c3cce] text-white" : "bg-slate-800 text-slate-300"
                  }`}
                >
                  2. Design Your Own Bill + Signature
                </button>
                <button type="button" onClick={() => setShowFormatSigModal(false)} aria-label="Close format and signature modal" title="Close (Esc)" className="ml-2 text-slate-300 hover:text-white">
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            {designerTab === "GALLERY" ? (
              <div className="p-4 space-y-3 max-h-[75vh] overflow-y-auto">
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setGalleryIndustryFilter("ALL")}
                    className={`rounded-full px-2.5 py-1 text-[11px] font-semibold border ${
                      galleryIndustryFilter === "ALL" ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-slate-50 text-slate-600 border-slate-200"
                    }`}
                  >
                    All Industries ({allCombinedTemplates.length})
                  </button>
                  {invoiceTemplateIndustries.map(([ind, list]) => (
                    <button
                      key={ind}
                      type="button"
                      onClick={() => setGalleryIndustryFilter(ind)}
                      className={`rounded-full px-2.5 py-1 text-[11px] font-semibold border ${
                        galleryIndustryFilter === ind ? "bg-[#4c3cce] text-white border-[#4c3cce]" : "bg-slate-50 text-slate-600 border-slate-200"
                      }`}
                    >
                      {ind} ({list.length})
                    </button>
                  ))}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                  {allCombinedTemplates
                    .filter((t) => galleryIndustryFilter === "ALL" || t.industry === galleryIndustryFilter)
                    .map((tpl) => {
                      const active = invoiceFormat === tpl.id;
                      return (
                        <button
                          key={tpl.id}
                          type="button"
                          onClick={() => {
                            setInvoiceFormat(tpl.id);
                            onStatus(`Selected bill format: ${tpl.name} (${tpl.industry})`);
                          }}
                          className={`rounded-xl border p-3 text-left transition flex flex-col justify-between gap-2 ${
                            active
                              ? "border-[#4c3cce] bg-indigo-50/70 ring-1 ring-[#4c3cce]"
                              : "border-slate-200 bg-white hover:border-slate-300"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2 w-full">
                            <span
                              className="h-3 w-8 rounded-full shrink-0"
                              style={{ backgroundColor: `rgb(${tpl.accentRgb.join(",")})` }}
                            />
                            <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-700">
                              {tpl.badge}
                            </span>
                          </div>
                          <div>
                            <div className="font-bold text-slate-900">{tpl.name}</div>
                            <div className="text-[10px] text-slate-500 mt-0.5">
                              {tpl.industry} • Layout: <span className="font-mono">{tpl.layoutStyle}</span>
                            </div>
                          </div>
                        </button>
                      );
                    })}
                </div>
              </div>
            ) : (
              <div className="p-4 space-y-4 max-h-[75vh] overflow-y-auto">
                <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 space-y-3">
                  <div className="font-bold text-[#4c3cce]">Create Custom Invoice Layout Design (Saved to Your Company)</div>
                  <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                    <div className="sm:col-span-2">
                      <label className="block font-semibold text-slate-700 mb-1">Custom Format Name</label>
                      <input
                        value={builderName}
                        onChange={(e) => setBuilderName(e.target.value)}
                        placeholder="e.g. My Retail Blue Format"
                        className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-semibold"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold text-slate-700 mb-1">Layout Structure</label>
                      <select
                        value={builderLayout}
                        onChange={(e) => setBuilderLayout(e.target.value as CustomInvoiceTemplateConfig["layoutStyle"])}
                        className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5"
                      >
                        <option value="banner">Modern Top Banner</option>
                        <option value="mybillbook_ornate">Ornate Corner-Frame (Classic Executive)</option>
                        <option value="tally_boxed">Tally Classic Boxed A4</option>
                        <option value="billbook_grid">Traditional GST Bill Book Grid</option>
                        <option value="sidebar_accent">Sidebar Color Bar</option>
                        <option value="minimal_clean">Minimal Clean Executive</option>
                        <option value="export_customs">Export / Customs Grid</option>
                        <option value="thermal_pos">80mm Thermal POS</option>
                      </select>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Brand Color</label>
                        <input
                          type="color"
                          value={builderAccentHex}
                          onChange={(e) => setBuilderAccentHex(e.target.value)}
                          className="h-8 w-full rounded border border-slate-300 bg-white cursor-pointer"
                        />
                      </div>
                      <div>
                        <label className="block font-semibold text-slate-700 mb-1">Dark Text</label>
                        <input
                          type="color"
                          value={builderDarkHex}
                          onChange={(e) => setBuilderDarkHex(e.target.value)}
                          className="h-8 w-full rounded border border-slate-300 bg-white cursor-pointer"
                        />
                      </div>
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="button"
                      onClick={() => {
                        const newId = `custom_${Date.now()}`;
                        const nextCustom: CustomInvoiceTemplateConfig = {
                          id: newId,
                          name: builderName.trim() || "Custom Format",
                          industry: "My Custom Designs",
                          layoutStyle: builderLayout,
                          accentHex: builderAccentHex,
                          darkHex: builderDarkHex,
                          headerSubTitle: fmtHeaderSubTitle.trim(),
                          footerDeclaration: fmtFooterDeclaration.trim(),
                          showHsnSummary: fmtShowHsnSummary,
                          showBankDetails: fmtShowBankDetails,
                          showSignature: fmtShowSignature,
                        };
                        setCustomTemplates((prev) => [nextCustom, ...prev]);
                        setInvoiceFormat(newId);
                        onStatus(`Created custom template "${nextCustom.name}" — click Save Design & Signature below to persist!`);
                      }}
                      className="rounded-lg bg-[#4c3cce] px-3.5 py-1.5 font-semibold text-white hover:bg-[#3f31b8]"
                    >
                      + Add &amp; Preview Custom Design
                    </button>
                  </div>
                </div>

                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <div>
                      <div className="font-bold text-slate-800">Authorized Signature Stamp / Image</div>
                      <div className="text-[11px] text-slate-500">
                        Upload PNG/JPG/WEBP signature — automatically embedded in both Invoice Preview &amp; PDF export.
                      </div>
                    </div>
                    {sigDataUrl && (
                      <button
                        type="button"
                        onClick={() => setSigDataUrl("")}
                        className="text-rose-600 hover:underline font-semibold"
                      >
                        Remove
                      </button>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 pt-1">
                    <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white hover:bg-[#3f31b8]">
                      <Upload className="h-3.5 w-3.5" /> Upload Signature
                      <input
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="hidden"
                        onChange={async (e) => {
                          const file = e.target.files?.[0];
                          if (!file) return;
                          try {
                            const dataUrl = await compressSignatureFileToDataUrl(file);
                            setSigDataUrl(dataUrl);
                            setFmtShowSignature(true);
                            onStatus("Signature ready — click Save Design to persist to Company Master.");
                          } catch (err) {
                            onError(err instanceof Error ? err.message : "Failed to load signature");
                          }
                          e.currentTarget.value = "";
                        }}
                      />
                    </label>
                    {sigDataUrl ? (
                      <div className="rounded-lg border border-slate-300 bg-white px-3 py-1.5">
                        <img src={sigDataUrl} alt="Signature Preview" className="h-12 w-auto object-contain" />
                      </div>
                    ) : (
                      <span className="text-slate-400 italic">No signature uploaded yet</span>
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Active Default Format</label>
                    <select
                      value={invoiceFormat}
                      onChange={(e) => setInvoiceFormat(e.target.value as InvoiceFormatId)}
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-medium text-slate-800"
                    >
                      {invoiceTemplateIndustries.map(([industry, list]) => (
                        <optgroup key={industry} label={`${industry} (${list.length})`}>
                          {list.map((tpl) => (
                            <option key={tpl.id} value={tpl.id}>
                              {tpl.name} [{tpl.badge}]
                            </option>
                          ))}
                        </optgroup>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-700 mb-1">Header Subtitle / Tagline</label>
                    <input
                      value={fmtHeaderSubTitle}
                      onChange={(e) => setFmtHeaderSubTitle(e.target.value)}
                      placeholder="e.g. Original for Recipient"
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <label className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fmtShowHsnSummary}
                      onChange={(e) => setFmtShowHsnSummary(e.target.checked)}
                    />
                    <span className="font-medium text-slate-700">HSN Tax Summary</span>
                  </label>
                  <label className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fmtShowBankDetails}
                      onChange={(e) => setFmtShowBankDetails(e.target.checked)}
                    />
                    <span className="font-medium text-slate-700">Show Bank Details</span>
                  </label>
                  <label className="flex items-center gap-2 rounded-lg border border-slate-200 px-3 py-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={fmtShowSignature}
                      onChange={(e) => setFmtShowSignature(e.target.checked)}
                    />
                    <span className="font-medium text-slate-700">Show Signatory Box</span>
                  </label>
                </div>

                <div>
                  <label className="block font-semibold text-slate-700 mb-1">Footer Declaration / Jurisdiction Note</label>
                  <textarea
                    rows={2}
                    value={fmtFooterDeclaration}
                    onChange={(e) => setFmtFooterDeclaration(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                  />
                </div>
              </div>
            )}

            <div className="bg-slate-50 px-4 py-2.5 border-t flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowFormatSigModal(false);
                  setShowPreviewModal(true);
                }}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 font-semibold text-[#4c3cce]"
              >
                <Eye className="h-3.5 w-3.5" /> Live Preview Bill
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowFormatSigModal(false)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 font-semibold text-slate-700"
                >
                  Close
                </button>
                <button
                  type="button"
                  disabled={busy || !currentEntity}
                  onClick={async () => {
                    if (!currentEntity) return;
                    setBusy(true);
                    try {
                      const res = await fetch("/api/accounting/entities", {
                        method: "PATCH",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({
                          tenantId,
                          entityId: currentEntity.id,
                          featureFlags: {
                            signatureDataUrl: sigDataUrl,
                            customInvoiceTemplates: customTemplates,
                            invoiceFormatConfig: {
                              ...(features.invoiceFormatConfig ?? {}),
                              defaultTemplateId: invoiceFormat,
                              showHsnSummary: fmtShowHsnSummary,
                              showBankDetails: fmtShowBankDetails,
                              showSignature: fmtShowSignature,
                              headerSubTitle: fmtHeaderSubTitle.trim(),
                              footerDeclaration: fmtFooterDeclaration.trim(),
                            },
                          },
                        }),
                      });
                      const json = await res.json();
                      if (!res.ok) throw new Error(json.error || "Failed to save signature & format");
                      await onReloadWorkspace();
                      setShowFormatSigModal(false);
                      onStatus(`Saved Bill Design (${activeTemplateSpec.name}) & Signature for ${currentEntity.company_code}!`);
                      dispatch(
                        notifySaveSuccess({
                          kind: "LEDGER",
                          title: "Bill Design & Signature Saved ✓",
                          subtitle: `Applied "${activeTemplateSpec.name}" to ${currentEntity.name}`,
                          nextStepLabel: "Preview or Download PDF",
                        })
                      );
                    } catch (err) {
                      onError(err instanceof Error ? err.message : "Failed to save formatting");
                    } finally {
                      setBusy(false);
                    }
                  }}
                  className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white hover:bg-[#3f31b8]"
                >
                  {busy ? "Saving..." : "Save Design & Signature"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================== PARTY PROFILE, DISPATCH & BILL-TO/SHIP-TO VERIFICATION POPUP (TALLY STYLE) ===================== */}
      {showPartyDetailsPopup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4 overflow-y-auto">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setShowPartyDetailsPopup(false);
              onStatus(`Verified Address, Dispatch, Ship To & Print Fields for "${partyName || "Party"}"`);
            }}
            className="w-full max-w-4xl bg-white rounded-xl shadow-2xl overflow-hidden text-xs my-auto border border-slate-200"
          >
            <div className="bg-[#1c1f2e] text-white px-4 py-3 font-bold flex items-center justify-between">
              <span>
                Party Registered Details, Dispatch From, Ship To &amp; Custom Print Fields ({isSales ? "Customer" : "Supplier"})
              </span>
              <button type="button" onClick={() => setShowPartyDetailsPopup(false)} aria-label="Close party details modal" title="Close (Esc)">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 max-h-[78vh] overflow-y-auto">
              <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-[11px] text-amber-950">
                <strong>Bill-To / Dispatch-From / Ship-To (Drop-Ship):</strong> All 3 party profiles are open below — update Party Name, GSTIN, Address &amp; PIN in Block 2 or Block 3 whenever goods ship directly from or to a different party.
              </div>
              {/* Block 1: Registered Bill To / Bill From */}
              <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 p-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-[#4c3cce] uppercase text-[10px]">
                    1. {isSales ? "Bill To (Buyer) Registered Details" : "Bill From (Supplier) Registered Details"}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setBillCustomFields((p) => [...p, { id: `bf_${Date.now()}`, label: "", value: "" }])
                    }
                    className="rounded border border-indigo-300 bg-white px-2 py-0.5 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-100"
                  >
                    + Add Field (Bill)
                  </button>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <div>
                    <label className="block font-semibold text-slate-600 mb-0.5">Party Name</label>
                    <input
                      value={partyName}
                      onChange={(e) => {
                        setPartyName(e.target.value);
                        setPartyQuery(e.target.value);
                      }}
                      className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-bold text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-0.5">Registration Status</label>
                    <select
                      value={partyRegType}
                      onChange={(e) => {
                        const nextReg = e.target.value as typeof partyRegType;
                        applyPartyAccountingRules({
                          regType: nextReg,
                          gstin: nextReg === "Overseas" || nextReg === "Unregistered" || nextReg === "Consumer" ? "" : partyGstin,
                          country: nextReg === "Overseas" ? "Overseas" : "India",
                          stateName: buyerState,
                          partyNameStr: partyName,
                        });
                      }}
                      className="w-full rounded border border-slate-300 bg-white px-2 py-1.5 font-semibold text-slate-900"
                    >
                      <option value="Regular">Regular (GST Registered / B2B)</option>
                      <option value="Unregistered">Unregistered / No GSTIN (B2C / URD)</option>
                      <option value="Consumer">Consumer (GSTR-1 B2C)</option>
                      <option value="Composition">Composition Dealer</option>
                      <option value="Overseas">Overseas / Outside India (Import / Export)</option>
                      <option value="SEZ">SEZ Unit / Developer</option>
                    </select>
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-0.5">GSTIN / UIN (Auto 1Z/2Z)</label>
                    <GstSmartInput
                      value={partyGstin}
                      knownParties={parties}
                      onChange={(v, meta) => {
                        setPartyGstin(v);
                        if (meta?.pan || v.length >= 12) setPartyPan(meta?.pan || v.slice(2, 12));
                        if (meta?.stateName) setBuyerState(meta.stateName);
                        if (v.trim().length === 15) {
                          applyPartyAccountingRules({
                            regType: partyRegType === "SEZ" ? "SEZ" : "Regular",
                            gstin: v.trim(),
                            country: "India",
                            stateName: meta?.stateName || buyerState,
                            partyNameStr: partyName,
                          });
                        } else if (v.trim().length === 0 && partyRegType === "Regular") {
                          applyPartyAccountingRules({
                            regType: "Unregistered",
                            gstin: "",
                            country: "India",
                            stateName: buyerState,
                            partyNameStr: partyName,
                          });
                        }
                      }}
                      placeholder="State+PAN -> auto 1Z/2Z"
                      className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase font-semibold text-slate-900 text-xs"
                    />
                    <div className="mt-1 flex flex-wrap items-center gap-1">
                      <button
                        type="button"
                        disabled={busy || partyGstin.trim().length !== 15}
                        onClick={() => void verifyPopupGstin("bill", partyGstin, "api")}
                        className="rounded border border-indigo-300 bg-white px-2 py-0.5 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-50 disabled:opacity-45"
                        title="Revalidate GSTIN via live API Key & update address"
                      >
                        API Revalidate
                      </button>
                      <button
                        type="button"
                        disabled={busy || partyGstin.trim().length !== 15}
                        onClick={() => void verifyPopupGstin("bill", partyGstin, "local")}
                        className="rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[10px] font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-45"
                        title="Zero-cost DB cache & checksum verify"
                      >
                        Web Verify
                      </button>
                      <a
                        href="https://services.gst.gov.in/services/searchtp"
                        target="_blank"
                        rel="noreferrer"
                        className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                        title="Official GST Portal Taxpayer Search"
                      >
                        Portal ↗
                      </a>
                    </div>
                  </div>
                  <div className="sm:col-span-3">
                    <label className="block font-semibold text-slate-600 mb-0.5">Registered Address</label>
                    <textarea
                      rows={2}
                      value={buyerAddress}
                      onChange={(e) => {
                        const val = e.target.value;
                        setBuyerAddress(val);
                        const pin = extractPincodeFromText(val);
                        const pinSt = isValidIndianPincode(pin) ? indianPincodeToState(pin)?.stateName || "" : "";
                        if (isValidIndianPincode(pin)) {
                          setPartyPincode(pin);
                          if (pinSt) setBuyerState(pinSt);
                        }
                        if (isSales && syncShipWithReg) {
                          setConsigneeAddress(val);
                          if (isValidIndianPincode(pin)) {
                            setConsigneePincode(pin);
                            setToPincode(pin);
                            if (pinSt) setConsigneeState(pinSt);
                          }
                        } else if (!isSales && syncDispatchWithReg) {
                          setDispatchFromAddress(val);
                          if (isValidIndianPincode(pin)) {
                            setDispatchFromPincode(pin);
                            setFromPincode(pin);
                            if (pinSt) setDispatchFromState(pinSt);
                          }
                        }
                      }}
                      placeholder="Full Registered Street, Building, City Address..."
                      className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-0.5">State / Place of Supply</label>
                    <input
                      value={buyerState}
                      onChange={(e) => {
                        const st = e.target.value;
                        setBuyerState(st);
                        if (isSales && syncShipWithReg) setConsigneeState(st);
                        else if (!isSales && syncDispatchWithReg) setDispatchFromState(st);
                      }}
                      className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-0.5">Pincode (6-digit → Auto State)</label>
                    <input
                      value={partyPincode}
                      maxLength={6}
                      onChange={(e) => {
                        const pin = normalizePincode(e.target.value);
                        setPartyPincode(pin);
                        if (isValidIndianPincode(pin)) {
                          const pinSt = indianPincodeToState(pin)?.stateName || "";
                          if (pinSt) setBuyerState(pinSt);
                          if (isSales) {
                            if (syncShipWithReg) {
                              setConsigneePincode(pin);
                              setToPincode(pin);
                              if (pinSt) setConsigneeState(pinSt);
                            }
                          } else if (syncDispatchWithReg) {
                            setDispatchFromPincode(pin);
                            setFromPincode(pin);
                            if (pinSt) setDispatchFromState(pinSt);
                          }
                        }
                      }}
                      placeholder="e.g. 110001"
                      className="w-full rounded border border-slate-300 bg-white px-2.5 py-1.5 font-mono text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block font-semibold text-slate-600 mb-0.5">Phone / Mobile &amp; Email</label>
                    <div className="flex gap-1">
                      <input
                        value={partyPhone}
                        onChange={(e) => setPartyPhone(e.target.value)}
                        placeholder="Phone / Mobile"
                        className="w-1/2 rounded border border-slate-300 bg-white px-2 py-1.5 font-mono text-slate-900"
                      />
                      <input
                        value={partyEmail}
                        onChange={(e) => setPartyEmail(e.target.value)}
                        placeholder="Email (optional)"
                        className="w-1/2 rounded border border-slate-300 bg-white px-2 py-1.5 text-slate-900"
                      />
                    </div>
                  </div>
                </div>
                {billCustomFields.length > 0 && (
                  <div className="pt-2 border-t border-indigo-200/70 space-y-1.5">
                    {billCustomFields.map((cf) => (
                      <div key={cf.id} className="flex items-center gap-2">
                        <input
                          value={cf.label}
                          onChange={(e) =>
                            setBillCustomFields((p) => p.map((x) => (x.id === cf.id ? { ...x, label: e.target.value } : x)))
                          }
                          placeholder="Field Label (e.g. IEC / MSME / Contact)"
                          className="w-40 rounded border border-indigo-200 bg-white px-2 py-1 font-semibold"
                        />
                        <input
                          value={cf.value}
                          onChange={(e) =>
                            setBillCustomFields((p) => p.map((x) => (x.id === cf.id ? { ...x, value: e.target.value } : x)))
                          }
                          placeholder="Value printed on invoice..."
                          className="flex-1 rounded border border-indigo-200 bg-white px-2 py-1"
                        />
                        <button
                          type="button"
                          onClick={() => setBillCustomFields((p) => p.filter((x) => x.id !== cf.id))}
                          className="text-rose-600 px-1.5 font-bold"
                        >
                          ✕
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Block 2 & Block 3: Dispatch From & Ship To */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {/* Block 2: Dispatch From */}
                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-bold text-slate-700 text-[10px] uppercase">2. Dispatch From (Registered / Godown)</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setDispatchFromName(isSales ? currentEntity?.name || "" : partyName || "");
                          setDispatchFromGstin(isSales ? currentEntity?.gstin || "" : partyGstin || "");
                          setDispatchFromAddress(isSales ? currentEntity?.address || "" : buyerAddress || "");
                          setDispatchFromState(isSales ? (GST_STATE_NAMES[ownState] || currentEntity?.state_code || "") : buyerState || "");
                          const copyPin = isSales ? currentEntity?.pincode || fromPincode : partyPincode || fromPincode;
                          setDispatchFromPincode(copyPin);
                          if (isValidIndianPincode(copyPin)) setFromPincode(copyPin);
                          setDispatchFromPhone(isSales ? "" : partyPhone || "");
                          setSyncDispatchWithReg(true);
                          setShowDispatchFrom(true);
                        }}
                        className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-indigo-50"
                      >
                        Copy Reg. Addr
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setDispatchCustomFields((p) => [...p, { id: `df_${Date.now()}`, label: "", value: "" }])
                        }
                        className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce]"
                      >
                        + Add Field
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      value={dispatchFromName}
                      onChange={(e) => {
                        setDispatchFromName(e.target.value);
                        setShowDispatchFrom(true);
                      }}
                      placeholder={isSales ? currentEntity?.name || "Dispatch Name" : partyName || "Supplier Dispatch Name"}
                      className="rounded border border-slate-300 bg-white px-2 py-1 font-semibold"
                    />
                    <input
                      value={dispatchFromGstin}
                      onChange={(e) => {
                        setDispatchFromGstin(e.target.value.toUpperCase());
                        setShowDispatchFrom(true);
                      }}
                      placeholder="Dispatch GSTIN (Optional)"
                      className="rounded border border-slate-300 bg-white px-2 py-1 font-mono uppercase"
                    />
                    <div className="col-span-2 flex flex-wrap items-center justify-end gap-1">
                      <button
                        type="button"
                        disabled={busy || dispatchFromGstin.trim().length !== 15}
                        onClick={() => void verifyPopupGstin("dispatch", dispatchFromGstin, "api")}
                        className="rounded border border-indigo-300 bg-white px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-50 disabled:opacity-45"
                      >
                        API Revalidate
                      </button>
                      <button
                        type="button"
                        disabled={busy || dispatchFromGstin.trim().length !== 15}
                        onClick={() => void verifyPopupGstin("dispatch", dispatchFromGstin, "local")}
                        className="rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-45"
                      >
                        Web Verify
                      </button>
                      <a
                        href="https://services.gst.gov.in/services/searchtp"
                        target="_blank"
                        rel="noreferrer"
                        className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        Portal ↗
                      </a>
                    </div>
                    <textarea
                      rows={2}
                      value={dispatchFromAddress}
                      onChange={(e) => {
                        const val = e.target.value;
                        setDispatchFromAddress(val);
                        setSyncDispatchWithReg(false);
                        setShowDispatchFrom(true);
                        const pin = extractPincodeFromText(val);
                        if (isValidIndianPincode(pin)) {
                          setDispatchFromPincode(pin);
                          const pinSt = indianPincodeToState(pin)?.stateName;
                          if (pinSt) setDispatchFromState(pinSt);
                          setFromPincode(pin);
                        }
                      }}
                      placeholder="Dispatch From Warehouse / Port Address..."
                      className="col-span-2 rounded border border-slate-300 bg-white px-2 py-1"
                    />
                    <input
                      value={dispatchFromState}
                      onChange={(e) => {
                        setDispatchFromState(e.target.value);
                        setSyncDispatchWithReg(false);
                        setShowDispatchFrom(true);
                      }}
                      placeholder="State (Auto from PIN)"
                      className="rounded border border-slate-300 bg-white px-2 py-1"
                    />
                    <input
                      value={dispatchFromPincode}
                      maxLength={6}
                      onChange={(e) => {
                        const pin = normalizePincode(e.target.value);
                        setDispatchFromPincode(pin);
                        setSyncDispatchWithReg(false);
                        setShowDispatchFrom(true);
                        if (isValidIndianPincode(pin)) {
                          const pinSt = indianPincodeToState(pin)?.stateName;
                          if (pinSt) setDispatchFromState(pinSt);
                          setFromPincode(pin);
                        }
                      }}
                      placeholder="Pincode (6-digit)"
                      className="rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                    />
                    <input
                      value={dispatchFromPhone}
                      onChange={(e) => {
                        setDispatchFromPhone(e.target.value);
                        setShowDispatchFrom(true);
                      }}
                      placeholder="Dispatch Phone / Mobile"
                      className="col-span-2 rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                    />
                  </div>
                  {dispatchCustomFields.map((cf) => (
                    <div key={cf.id} className="flex items-center gap-1.5">
                      <input
                        value={cf.label}
                        onChange={(e) =>
                          setDispatchCustomFields((p) => p.map((x) => (x.id === cf.id ? { ...x, label: e.target.value } : x)))
                        }
                        placeholder="Field Label"
                        className="w-28 rounded border border-slate-300 bg-white px-2 py-1 font-semibold"
                      />
                      <input
                        value={cf.value}
                        onChange={(e) =>
                          setDispatchCustomFields((p) => p.map((x) => (x.id === cf.id ? { ...x, value: e.target.value } : x)))
                        }
                        placeholder="Field Value"
                        className="flex-1 rounded border border-slate-300 bg-white px-2 py-1"
                      />
                      <button
                        type="button"
                        onClick={() => setDispatchCustomFields((p) => p.filter((x) => x.id !== cf.id))}
                        className="text-rose-600 px-1 font-bold"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>

                {/* Block 3: Ship To / Consignee */}
                <div className="rounded-lg border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-1">
                    <span className="font-bold text-slate-700 text-[10px] uppercase">3. Ship To / Consignee (Registered / Delivery)</span>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => {
                          setConsigneeName(isSales ? partyName || "" : currentEntity?.name || "");
                          setConsigneeGstin(isSales ? partyGstin || "" : currentEntity?.gstin || "");
                          setConsigneeAddress(isSales ? buyerAddress || "" : currentEntity?.address || "");
                          setConsigneeState(isSales ? buyerState || "" : (GST_STATE_NAMES[ownState] || currentEntity?.state_code || ""));
                          const copyPin = isSales ? partyPincode || toPincode : currentEntity?.pincode || toPincode;
                          setConsigneePincode(copyPin);
                          if (isValidIndianPincode(copyPin)) setToPincode(copyPin);
                          setConsigneePhone(isSales ? partyPhone || "" : "");
                          setSyncShipWithReg(true);
                          setShowShipTo(true);
                        }}
                        className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-indigo-50"
                      >
                        Copy Reg. Addr
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          setShipToCustomFields((p) => [...p, { id: `sf_${Date.now()}`, label: "", value: "" }])
                        }
                        className="rounded border border-indigo-200 bg-indigo-50 px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce]"
                      >
                        + Add Field
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-1.5">
                    <input
                      value={consigneeName}
                      onChange={(e) => {
                        setConsigneeName(e.target.value);
                        setShowShipTo(true);
                      }}
                      placeholder={isSales ? partyName || "Ship To Name" : currentEntity?.name || "Warehouse / Company"}
                      className="rounded border border-slate-300 bg-white px-2 py-1 font-semibold"
                    />
                    <input
                      value={consigneeGstin}
                      onChange={(e) => {
                        setConsigneeGstin(e.target.value.toUpperCase());
                        setShowShipTo(true);
                      }}
                      placeholder="Ship To GSTIN (Optional)"
                      className="rounded border border-slate-300 bg-white px-2 py-1 font-mono uppercase"
                    />
                    <div className="col-span-2 flex flex-wrap items-center justify-end gap-1">
                      <button
                        type="button"
                        disabled={busy || consigneeGstin.trim().length !== 15}
                        onClick={() => void verifyPopupGstin("ship", consigneeGstin, "api")}
                        className="rounded border border-indigo-300 bg-white px-1.5 py-0.5 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-50 disabled:opacity-45"
                      >
                        API Revalidate
                      </button>
                      <button
                        type="button"
                        disabled={busy || consigneeGstin.trim().length !== 15}
                        onClick={() => void verifyPopupGstin("ship", consigneeGstin, "local")}
                        className="rounded border border-emerald-300 bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-45"
                      >
                        Web Verify
                      </button>
                      <a
                        href="https://services.gst.gov.in/services/searchtp"
                        target="_blank"
                        rel="noreferrer"
                        className="rounded border border-slate-300 bg-white px-1.5 py-0.5 text-[10px] font-semibold text-slate-700 hover:bg-slate-100"
                      >
                        Portal ↗
                      </a>
                    </div>
                    <textarea
                      rows={2}
                      value={consigneeAddress}
                      onChange={(e) => {
                        const val = e.target.value;
                        setConsigneeAddress(val);
                        setSyncShipWithReg(false);
                        setShowShipTo(true);
                        const pin = extractPincodeFromText(val);
                        if (isValidIndianPincode(pin)) {
                          setConsigneePincode(pin);
                          const pinSt = indianPincodeToState(pin)?.stateName;
                          if (pinSt) setConsigneeState(pinSt);
                          setToPincode(pin);
                        }
                      }}
                      placeholder={buyerAddress || "Delivery / Warehouse Address..."}
                      className="col-span-2 rounded border border-slate-300 bg-white px-2 py-1"
                    />
                    <input
                      value={consigneeState}
                      onChange={(e) => {
                        setConsigneeState(e.target.value);
                        setSyncShipWithReg(false);
                        setShowShipTo(true);
                      }}
                      placeholder="State (Auto from PIN)"
                      className="rounded border border-slate-300 bg-white px-2 py-1"
                    />
                    <input
                      value={consigneePincode}
                      maxLength={6}
                      onChange={(e) => {
                        const pin = normalizePincode(e.target.value);
                        setConsigneePincode(pin);
                        setSyncShipWithReg(false);
                        setShowShipTo(true);
                        if (isValidIndianPincode(pin)) {
                          const pinSt = indianPincodeToState(pin)?.stateName;
                          if (pinSt) setConsigneeState(pinSt);
                          setToPincode(pin);
                        }
                      }}
                      placeholder="Pincode (6-digit)"
                      className="rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                    />
                    <input
                      value={consigneePhone}
                      onChange={(e) => {
                        setConsigneePhone(e.target.value);
                        setShowShipTo(true);
                      }}
                      placeholder="Ship To Phone / Mobile"
                      className="col-span-2 rounded border border-slate-300 bg-white px-2 py-1 font-mono"
                    />
                  </div>
                  {shipToCustomFields.map((cf) => (
                    <div key={cf.id} className="flex items-center gap-1.5">
                      <input
                        value={cf.label}
                        onChange={(e) =>
                          setShipToCustomFields((p) => p.map((x) => (x.id === cf.id ? { ...x, label: e.target.value } : x)))
                        }
                        placeholder="Field Label"
                        className="w-28 rounded border border-slate-300 bg-white px-2 py-1 font-semibold"
                      />
                      <input
                        value={cf.value}
                        onChange={(e) =>
                          setShipToCustomFields((p) => p.map((x) => (x.id === cf.id ? { ...x, value: e.target.value } : x)))
                        }
                        placeholder="Field Value"
                        className="flex-1 rounded border border-slate-300 bg-white px-2 py-1"
                      />
                      <button
                        type="button"
                        onClick={() => setShipToCustomFields((p) => p.filter((x) => x.id !== cf.id))}
                        className="text-rose-600 px-1 font-bold"
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="bg-slate-50 px-4 py-2.5 border-t flex items-center justify-between gap-2">
              {selectedPartyId ? (
                <button
                  type="button"
                  onClick={() => {
                    setShowPartyDetailsPopup(false);
                    openEditPartyModalById(selectedPartyId);
                  }}
                  className="text-[#4c3cce] font-semibold hover:underline"
                >
                  Open Full Master Edit →
                </button>
              ) : (
                <span className="text-slate-500">Verify address/GST before saving bill</span>
              )}
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setShowPartyDetailsPopup(false)}
                  className="px-3 py-1.5 border rounded-lg"
                >
                  Close (Esc)
                </button>
                <button
                  type="submit"
                  autoFocus
                  className="bg-[#4c3cce] text-white px-4 py-1.5 rounded-lg font-semibold hover:bg-[#3f31b8]"
                >
                  Confirm Details (Enter) →
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* ===================== ALT+H PARTY & LEDGER TRANSACTION HISTORY + LEDGER STATEMENT VIEWER ===================== */}
      {entityHistoryModal && (() => {
        const isParty = entityHistoryModal.kind === "PARTY";
        const nameLower = entityHistoryModal.name.trim().toLowerCase();
        const txRows = (
          liveEntityHist && liveEntityHist.length > 0
            ? liveEntityHist.map((row) => {
                const isSaleRow = row.voucherType === "SALES" || row.voucherType === "DEBIT_NOTE" || row.voucherType === "PAYMENT";
                const dr = row.debit !== undefined ? Number(row.debit || 0) : (isSaleRow ? Number(row.totalAmount || 0) : 0);
                const cr = row.credit !== undefined ? Number(row.credit || 0) : (!isSaleRow ? Number(row.totalAmount || 0) : 0);
                return {
                  id: row.id,
                  voucherId: row.voucherId || row.id,
                  date: row.postingDate || "",
                  ref: `${row.voucherType} ${row.voucherNo}`,
                  dr,
                  cr,
                  amt: Math.max(dr, cr),
                  cur: row.currencyCode || "INR",
                  fxRate: Number(row.exchangeRate || 1),
                  fxAmt: Math.abs(Number(row.forexAmount || 0)),
                  note: row.note || row.partyName || "",
                };
              })
            : isParty
              ? allVouchers
                  .filter((v) => (v.party_name || "").trim().toLowerCase() === nameLower)
                  .map((v) => ({
                    id: v.id,
                    voucherId: v.id,
                    date: v.posting_date,
                    ref: `${v.voucher_type} ${v.voucher_number}`,
                    dr: v.voucher_type === "SALES" ? Number(v.total_amount || 0) : 0,
                    cr: v.voucher_type === "PURCHASE" || v.voucher_type === "EXPENSE" ? Number(v.total_amount || 0) : 0,
                    amt: Number(v.total_amount || 0),
                    cur: v.currency_code || "INR",
                    fxRate: Number(v.exchange_rate || 1),
                    fxAmt: Math.abs(Number(v.forex_amount || 0)),
                    note: v.narration || v.status,
                  }))
              : (() => {
                  const vMap = new Map(allVouchers.map((v) => [v.id, v]));
                  return allJournalLines
                    .filter((l) => l.account_id === entityHistoryModal.accountId)
                    .map((l, idx) => {
                      const v = vMap.get(l.voucher_id);
                      const dr = Number(l.debit || 0);
                      const cr = Number(l.credit || 0);
                      return {
                        id: l.id || `jl_${idx}`,
                        voucherId: l.voucher_id,
                        date: v?.posting_date || "",
                        ref: v ? `${v.voucher_type} ${v.voucher_number}` : "JV",
                        dr,
                        cr,
                        amt: Math.max(dr, cr),
                        cur: v?.currency_code || "INR",
                        fxRate: Number(v?.exchange_rate || 1),
                        fxAmt: Math.abs(Number(v?.forex_amount || 0)),
                        note: l.description || v?.party_name || "",
                      };
                    });
                })()
        );
        txRows.sort((a, b) => a.date.localeCompare(b.date));
        const totalDr = txRows.reduce((s, r) => s + r.dr, 0);
        const totalCr = txRows.reduce((s, r) => s + r.cr, 0);
        const netBal = totalDr - totalCr;
        const maxVal = Math.max(100, ...txRows.map((r) => r.amt));
        const drPct = totalDr + totalCr > 0 ? (totalDr / (totalDr + totalCr)) * 100 : 50;
        let runBal = 0;
        const ledgerWithBalance = txRows.map((r) => {
          runBal += r.dr - r.cr;
          return { ...r, runningBalance: runBal };
        });
        return (
          <div className="fixed inset-0 z-[75] flex items-center justify-center bg-slate-950/60 p-4">
            <div className="w-full max-w-4xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden text-xs">
              <div className="bg-[#1c1f2e] text-white px-5 py-3 flex items-center justify-between">
                <div>
                  <span className="font-bold text-sm">
                    {isParty ? "Party Ledger Statement & Movement" : "Account Ledger Statement"} (Alt+H) — {entityHistoryModal.name}
                  </span>
                  <div className="text-[11px] text-slate-300 font-mono">
                    {liveEntityHistLoading ? "Loading complete PostgreSQL ledger..." : `${txRows.length} Transactions • Dr: ₹${formatInr(totalDr)} • Cr: ₹${formatInr(totalCr)} • Closing: ₹${formatInr(Math.abs(netBal))} ${netBal >= 0 ? "Dr" : "Cr"}`}
                  </div>
                </div>
                <button type="button" onClick={() => setEntityHistoryModal(null)} aria-label="Close ledger statement modal" title="Close (Esc)" className="text-slate-300 hover:text-white">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="p-4 space-y-4 max-h-[78vh] overflow-y-auto">
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3">
                    <div className="text-[10px] font-bold uppercase text-emerald-700">{isParty ? "Total Debit / Sales" : "Total Debit Movement"}</div>
                    <div className="text-base font-extrabold font-mono text-slate-900">₹{formatInr(totalDr)}</div>
                  </div>
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-3">
                    <div className="text-[10px] font-bold uppercase text-amber-700">{isParty ? "Total Credit / Purchases" : "Total Credit Movement"}</div>
                    <div className="text-base font-extrabold font-mono text-slate-900">₹{formatInr(totalCr)}</div>
                  </div>
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-3">
                    <div className="text-[10px] font-bold uppercase text-[#4c3cce]">Closing Balance</div>
                    <div className="text-base font-extrabold font-mono text-[#4c3cce]">
                      ₹{formatInr(Math.abs(netBal))} {netBal >= 0 ? "Dr" : "Cr"}
                    </div>
                    <div className="mt-1 h-2 w-full rounded-full bg-amber-300 overflow-hidden">
                      <div className="h-full bg-emerald-600" style={{ width: `${Math.min(100, Math.max(4, drPct))}%` }} />
                    </div>
                  </div>
                </div>
                {txRows.length > 0 && isParty && (
                  <PartyPivotAndBalanceGraph txRows={ledgerWithBalance} />
                )}
                {txRows.length > 0 && !isParty && (() => {
                  const totalCompanyExp = accounts
                    .filter((a) => a.account_group === "EXPENSE")
                    .reduce((sum, a) => {
                      const tb = trialBalance.find((t) => t.accountId === a.id);
                      return sum + Math.max(0, Number(tb?.netBalance || 0));
                    }, 0);
                  return (
                    <ExpenseMonthlyAndSharePanel
                      txRows={ledgerWithBalance}
                      totalCompanyExpenses={totalCompanyExp}
                    />
                  );
                })()}
                {txRows.length > 0 && (
                  <svg viewBox="0 0 640 120" className="w-full h-28 bg-white rounded-lg border border-slate-200">
                    {txRows.slice(-24).map((pt, idx, arr) => {
                      const x = arr.length === 1 ? 320 : 45 + (idx * 560) / Math.max(1, arr.length - 1);
                      const y = 96 - (pt.amt / maxVal) * 76;
                      const col = pt.dr >= pt.cr ? "#059669" : "#d97706";
                      return (
                        <g key={pt.id}>
                          <rect x={x - 6} y={y} width="12" height={Math.max(3, 96 - y)} rx="3" fill={col} fillOpacity="0.28" />
                          <circle cx={x} cy={y} r="4" fill={col} />
                          <text x={x} y="112" textAnchor="middle" fontSize="8" fill="#64748b">
                            {pt.date.slice(2, 7)}
                          </text>
                        </g>
                      );
                    })}
                  </svg>
                )}
                <div className="max-h-60 overflow-y-auto rounded-xl border border-slate-200">
                  <table className="w-full text-[11px]">
                    <thead>
                      <tr className="bg-slate-100 border-b border-slate-200 text-slate-600 font-bold text-left">
                        <th className="py-1.5 px-2.5">Date</th>
                        <th className="py-1.5 px-2.5">Voucher</th>
                        <th className="py-1.5 px-2.5">Particulars</th>
                        <th className="py-1.5 px-2.5 text-right">Debit ₹</th>
                        <th className="py-1.5 px-2.5 text-right">Credit ₹</th>
                        <th className="py-1.5 px-2.5 text-right">Running Bal</th>
                        <th className="py-1.5 px-2.5 text-right"></th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {[...ledgerWithBalance].reverse().map((r) => (
                        <tr key={r.id} className="hover:bg-slate-50">
                          <td className="py-1.5 px-2.5 font-mono whitespace-nowrap">{r.date}</td>
                          <td className="py-1.5 px-2.5 whitespace-nowrap">
                            <span className="font-bold text-[#4c3cce]">{r.ref}</span>
                            {r.cur !== "INR" && r.fxAmt > 0 && (
                              <span className="ml-1 rounded bg-indigo-50 border border-indigo-200 px-1 py-0.5 text-[9px] font-mono font-bold text-[#4c3cce]">
                                {r.cur} {formatInr(r.fxAmt)} @ ₹{r.fxRate}
                              </span>
                            )}
                          </td>
                          <td className="py-1.5 px-2.5 text-slate-600 max-w-[180px] truncate">{r.note}</td>
                          <td className="py-1.5 px-2.5 text-right font-mono text-emerald-700 font-semibold">{r.dr > 0 ? `₹${formatInr(r.dr)}` : ""}</td>
                          <td className="py-1.5 px-2.5 text-right font-mono text-amber-700 font-semibold">{r.cr > 0 ? `₹${formatInr(r.cr)}` : ""}</td>
                          <td className="py-1.5 px-2.5 text-right font-mono font-bold whitespace-nowrap">
                            ₹{formatInr(Math.abs(r.runningBalance))} {r.runningBalance >= 0 ? "Dr" : "Cr"}
                          </td>
                          <td className="py-1.5 px-2.5 text-right">
                            {onOpenVoucherById && r.voucherId && (
                              <button
                                type="button"
                                onClick={() => {
                                  setEntityHistoryModal(null);
                                  onOpenVoucherById(r.voucherId);
                                }}
                                className="rounded border border-slate-300 px-1.5 py-0.5 text-[10px] font-semibold text-[#4c3cce] hover:bg-indigo-50"
                              >
                                Edit
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                      {txRows.length === 0 && (
                        <tr>
                          <td colSpan={7} className="py-6 text-center text-slate-400">
                            {liveEntityHistLoading ? "Fetching ledger entries from PostgreSQL..." : `No transactions recorded yet for this ${isParty ? "party" : "ledger"}.`}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
              <div className="bg-slate-50 px-4 py-2.5 border-t flex justify-end">
                <button
                  type="button"
                  onClick={() => setEntityHistoryModal(null)}
                  className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white"
                >
                  Close (Esc)
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ===================== ALT+H COMPLETE ITEM HISTORY MODAL (ALL VOUCHER_INVENTORY_LINES + RATES + FX + QTY) ===================== */}
      {itemHistoryModalName && (() => {
        const keyLower = itemHistoryModalName.trim().toLowerCase();
        const masterItem = inventoryItems.find((it) => it.name.trim().toLowerCase() === keyLower) ?? null;
        const matchedMasters =
          liveItemHist?.masterMatches && liveItemHist.masterMatches.length > 0
            ? liveItemHist.masterMatches
            : masterItem
              ? [masterItem]
              : [];
        const vMap = new Map(allVouchers.map((v) => [v.id, v]));
        type AltHItemRow = {
          voucherId: string;
          voucherNo: string;
          voucherType: string;
          date: string;
          partyName: string;
          qty: number;
          unit: string;
          altQty: number;
          altUnit: string;
          rate: number;
          rateUnit: string;
          totalInr: number;
          currencyCode: string;
          exchangeRate: number;
          forexAmt: number;
          gstRate: number;
          hsnCode: string;
        };
        const allHistEntries: AltHItemRow[] = (
          liveItemHist && liveItemHist.entries.length > 0
            ? liveItemHist.entries.map((e) => {
                const q = Number(e.qty || 0);
                const aq = Number(e.altQty || 0);
                const bq = e.altUnitCode && normalizeUnitSymbol(e.rateUnitCode || "") === normalizeUnitSymbol(e.altUnitCode) && aq > 0 ? aq : q;
                const totInr = Math.abs(Number(e.taxableAmount || 0));
                const rawR = Number(e.rate || 0);
                const unitR = rawR > 0 ? rawR : bq > 0 ? totInr / bq : 0;
                return {
                  voucherId: e.voucherId,
                  voucherNo: e.voucherNo,
                  voucherType: e.voucherType,
                  date: e.postingDate,
                  partyName: e.partyName || "Party",
                  qty: q,
                  unit: e.unitCode || "PCS",
                  altQty: aq,
                  altUnit: e.altUnitCode || "",
                  rate: Number(unitR.toFixed(4)),
                  rateUnit: e.rateUnitCode || e.unitCode || "PCS",
                  totalInr: totInr,
                  currencyCode: e.currencyCode || "INR",
                  exchangeRate: Number(e.exchangeRate || 1),
                  forexAmt: Math.abs(Number(e.forexAmount || 0)),
                  gstRate: Number(e.gstRate || 0),
                  hsnCode: e.hsnCode || "",
                };
              })
            : allInventoryLines
                .filter((il) => (il.item_name || "").trim().toLowerCase() === keyLower && Boolean(il.voucher_id))
                .map((il) => {
                  const v = vMap.get(il.voucher_id || "");
                  const q = Number(il.qty || 0);
                  const aq = Number(il.alt_qty || 0);
                  const rawR = Number(il.rate || 0);
                  const totInr = Math.abs(Number(il.taxable_amount || 0)) || q * rawR;
                  return {
                    voucherId: il.voucher_id || "",
                    voucherNo: v?.voucher_number || "Bill",
                    voucherType: v?.voucher_type || "PURCHASE",
                    date: v?.posting_date || "",
                    partyName: v?.party_name || "Party",
                    qty: q,
                    unit: il.unit_code || "PCS",
                    altQty: aq,
                    altUnit: il.alt_unit_code || "",
                    rate: rawR,
                    rateUnit: il.rate_unit_code || il.unit_code || "PCS",
                    totalInr: totInr,
                    currencyCode: il.currency_code || v?.currency_code || "INR",
                    exchangeRate: Number(il.exchange_rate || v?.exchange_rate || 1),
                    forexAmt: Math.abs(Number(il.forex_amount || 0)),
                    gstRate: Number(il.gst_rate || 0),
                    hsnCode: il.hsn_code || "",
                  };
                })
        );
        const salesEntries = allHistEntries.filter((x) => x.voucherType === "SALES").sort((a, b) => b.date.localeCompare(a.date));
        const purchEntries = allHistEntries.filter((x) => x.voucherType === "PURCHASE" || x.voucherType === "EXPENSE").sort((a, b) => b.date.localeCompare(a.date));
        const rateHist = masterItem ? parseHistoryArray<RateHistoryEntry>(masterItem.rate_history) : [];
        const gstHist = masterItem ? parseHistoryArray<GstHistoryEntry>(masterItem.gst_rate_history) : [];
        const hsnHist = masterItem ? parseHistoryArray<HsnHistoryEntry>(masterItem.hsn_history) : [];
        const avgSale = salesEntries.length ? salesEntries.reduce((s, x) => s + x.rate, 0) / salesEntries.length : 0;
        const avgPurch = purchEntries.length
          ? purchEntries.reduce((s, x) => s + x.rate, 0) / purchEntries.length
          : Number(masterItem?.avg_cost || 0);
        const minPurch = purchEntries.length ? Math.min(...purchEntries.map((x) => x.rate)) : 0;
        const maxPurch = purchEntries.length ? Math.max(...purchEntries.map((x) => x.rate)) : 0;
        const marginPct = avgPurch > 0 && avgSale > 0 ? ((avgSale - avgPurch) / avgPurch) * 100 : 0;
        const totalInQty = purchEntries.reduce((s, x) => s + x.qty, 0);
        const totalOutQty = salesEntries.reduce((s, x) => s + x.qty, 0);
        const stockOnHand = matchedMasters.reduce((s, m) => s + Number(m.qty_on_hand || 0), 0);
        return (
          <div className="fixed inset-0 z-[75] flex items-center justify-center bg-slate-950/60 p-4">
            <div className="w-full max-w-5xl bg-white rounded-2xl shadow-2xl border border-slate-200 overflow-hidden text-xs">
              <div className="bg-[#1c1f2e] text-white px-5 py-3 flex items-center justify-between">
                <div>
                  <span className="font-bold text-sm">Complete Item History, Rates &amp; Quantities (Alt+H) — {itemHistoryModalName}</span>
                  <div className="text-[11px] text-slate-300 font-mono">
                    {liveItemHistLoading
                      ? "Loading complete PostgreSQL bills across all years..."
                      : `${matchedMasters.length || 1} Item Variant(s) • Stock: ${stockOnHand} ${sanitizeUnitLabel(masterItem?.unit || matchedMasters[0]?.unit) || "PCS"} • In Qty: ${totalInQty} • Out Qty: ${totalOutQty}`}
                  </div>
                </div>
                <button type="button" onClick={() => setItemHistoryModalName(null)} aria-label="Close item history modal" title="Close (Esc)" className="text-slate-300 hover:text-white">
                  <X className="h-4 w-4" />
                </button>
              </div>
              <div className="p-4 space-y-4 max-h-[80vh] overflow-y-auto">
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="rounded-xl border border-amber-200 bg-amber-50 p-2.5">
                    <div className="text-[10px] font-bold uppercase text-amber-700">Purchase Rate (Avg)</div>
                    <div className="text-base font-extrabold font-mono text-slate-900">₹{formatInr(avgPurch)}</div>
                    <div className="text-[10px] text-slate-600">{purchEntries.length} Bills • Min ₹{formatInr(minPurch)} / Max ₹{formatInr(maxPurch)}</div>
                  </div>
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-2.5">
                    <div className="text-[10px] font-bold uppercase text-emerald-700">Selling Rate (Avg)</div>
                    <div className="text-base font-extrabold font-mono text-slate-900">₹{formatInr(avgSale)}</div>
                    <div className="text-[10px] text-slate-600">{salesEntries.length} Sales Bills • Out {totalOutQty}</div>
                  </div>
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50 p-2.5">
                    <div className="text-[10px] font-bold uppercase text-[#4c3cce]">Gross Margin %</div>
                    <div className="text-base font-extrabold font-mono text-[#4c3cce]">
                      {marginPct >= 0 ? "+" : ""}{marginPct.toFixed(1)}%
                    </div>
                    <div className="text-[10px] text-slate-600">Last Purch: {purchEntries[0] ? `₹${formatInr(purchEntries[0].rate)}/${purchEntries[0].rateUnit}` : "—"}</div>
                  </div>
                  <div className="rounded-xl border border-sky-200 bg-sky-50 p-2.5">
                    <div className="text-[10px] font-bold uppercase text-sky-700">Last Sale Rate</div>
                    <div className="text-base font-extrabold font-mono text-sky-900">
                      {salesEntries[0] ? `₹${formatInr(salesEntries[0].rate)}` : "—"}
                    </div>
                    <div className="text-[10px] text-slate-600">Stock on Hand: {stockOnHand} {matchedMasters[0]?.unit || "PCS"}</div>
                  </div>
                </div>

                {matchedMasters.length > 0 && (
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-1 text-[11px] font-mono">
                    <div><span className="font-sans font-semibold text-slate-500">Part No. / SKU:</span> <strong>{masterItem?.sku || matchedMasters[0]?.sku || "—"}</strong></div>
                    <div><span className="font-sans font-semibold text-slate-500">Costing Method:</span> <strong>{masterItem?.costing_method || "Avg. Cost"}</strong></div>
                    <div><span className="font-sans font-semibold text-slate-500">Stock Group:</span> <strong>{masterItem?.stock_group_name || "Primary"}</strong></div>
                    <div><span className="font-sans font-semibold text-slate-500">Market Valuation:</span> <strong>{masterItem?.valuation_method || "WEIGHTED_AVG"}</strong></div>
                    <div><span className="font-sans font-semibold text-slate-500">Stock Category:</span> <strong>{masterItem?.stock_category_name || "Primary"}</strong></div>
                    <div><span className="font-sans font-semibold text-slate-500">Closing Value (Est.):</span> <strong className="text-[#4c3cce]">₹{formatInr(stockOnHand * (avgPurch || Number(masterItem?.avg_cost || matchedMasters[0]?.avg_cost || 0)))}</strong></div>
                  </div>
                )}

                {matchedMasters.length > 0 && (
                  <div className="flex flex-wrap gap-2 text-[11px] font-mono">
                    {matchedMasters.map((m) => (
                      <div key={m.id} className="rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1">
                        <strong>{m.sku}</strong> • Unit: <strong>{m.unit}</strong> • Stock: <strong>{Number(m.qty_on_hand || 0)}</strong> • HSN: {m.hsn_code} ({Number(m.gst_rate)}%)
                      </div>
                    ))}
                  </div>
                )}

                {/* 3-Line Price & Cost Timeline Chart (Selling vs Avg Cost vs Last Purchase) */}
                <ItemThreeLinePriceChart
                  entries={allHistEntries.map((x) => ({
                    date: x.date,
                    voucherType: x.voucherType,
                    qty: x.qty,
                    rate: x.rate,
                    partyName: x.partyName,
                  }))}
                  fallbackAvgCost={avgPurch}
                />

                {/* 360° Two-Pane Purchases vs Sales (Stock Query Layout) */}
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                  <div className="rounded-xl border border-amber-200 overflow-hidden">
                    <div className="bg-amber-50 border-b border-amber-200 px-3 py-1.5 flex items-center justify-between text-[11px] font-bold text-amber-900">
                      <span>Purchases ({purchEntries.length})</span>
                      <span className="font-mono font-normal">
                        {purchEntries[0] ? `Last purchased on ${purchEntries[0].date}` : "No purchases yet"}
                      </span>
                    </div>
                    <table className="w-full text-[10px] font-mono">
                      <thead className="bg-slate-50 text-slate-600 border-b">
                        <tr>
                          <th className="py-1.5 px-2 text-left">Date / Party</th>
                          <th className="py-1.5 px-1.5 text-right">Qty</th>
                          <th className="py-1.5 px-1.5 text-right">Rate</th>
                          <th className="py-1.5 px-2 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {purchEntries.slice(0, 8).map((row, i) => (
                          <tr key={`p_${row.voucherId}_${i}`} className="hover:bg-amber-50/40 cursor-pointer" onClick={() => { if (onOpenVoucherById && row.voucherId) { setItemHistoryModalName(null); onOpenVoucherById(row.voucherId); } }}>
                            <td className="py-1 px-2 font-sans max-w-[160px] truncate"><span className="font-mono text-slate-500 mr-1">{row.date}</span>{row.partyName}</td>
                            <td className="py-1 px-1.5 text-right">{row.qty} {row.unit}</td>
                            <td className="py-1 px-1.5 text-right">₹{formatInr(row.rate)}</td>
                            <td className="py-1 px-2 text-right font-bold">₹{formatInr(row.totalInr)}</td>
                          </tr>
                        ))}
                        {purchEntries.length === 0 && (
                          <tr><td colSpan={4} className="py-3 text-center text-slate-400 font-sans">No purchase entries</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  <div className="rounded-xl border border-emerald-200 overflow-hidden">
                    <div className="bg-emerald-50 border-b border-emerald-200 px-3 py-1.5 flex items-center justify-between text-[11px] font-bold text-emerald-900">
                      <span>Sales ({salesEntries.length})</span>
                      <span className="font-mono font-normal">
                        {salesEntries[0] ? `Last sold on ${salesEntries[0].date}` : "No sales yet"}
                      </span>
                    </div>
                    <table className="w-full text-[10px] font-mono">
                      <thead className="bg-slate-50 text-slate-600 border-b">
                        <tr>
                          <th className="py-1.5 px-2 text-left">Date / Party</th>
                          <th className="py-1.5 px-1.5 text-right">Qty</th>
                          <th className="py-1.5 px-1.5 text-right">Rate</th>
                          <th className="py-1.5 px-2 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {salesEntries.slice(0, 8).map((row, i) => (
                          <tr key={`s_${row.voucherId}_${i}`} className="hover:bg-emerald-50/40 cursor-pointer" onClick={() => { if (onOpenVoucherById && row.voucherId) { setItemHistoryModalName(null); onOpenVoucherById(row.voucherId); } }}>
                            <td className="py-1 px-2 font-sans max-w-[160px] truncate"><span className="font-mono text-slate-500 mr-1">{row.date}</span>{row.partyName}</td>
                            <td className="py-1 px-1.5 text-right">{row.qty} {row.unit}</td>
                            <td className="py-1 px-1.5 text-right">₹{formatInr(row.rate)}</td>
                            <td className="py-1 px-2 text-right font-bold">₹{formatInr(row.totalInr)}</td>
                          </tr>
                        ))}
                        {salesEntries.length === 0 && (
                          <tr><td colSpan={4} className="py-3 text-center text-slate-400 font-sans">No sales entries</td></tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </div>

                {/* 360° Godown / Batch Details & Items of Same Category */}
                {(() => {
                  const gMap = new Map<string, { godown: string; inQty: number; outQty: number; batch: string }>();
                  for (const il of allInventoryLines) {
                    if ((il.item_name || "").trim().toLowerCase() !== keyLower) continue;
                    const ilExtra = il as { godown_name?: string; batch_name?: string; entry_direction?: string };
                    const gName = ilExtra.godown_name || "Main Location";
                    const batch = ilExtra.batch_name || "Primary Batch";
                    const v = vMap.get(il.voucher_id || "");
                    const k = `${gName}::${batch}`;
                    const cur = gMap.get(k) ?? { godown: gName, inQty: 0, outQty: 0, batch };
                    const q = Number(il.qty || 0);
                    if (ilExtra.entry_direction === "OUT" || v?.voucher_type === "SALES" || v?.voucher_type === "DEBIT_NOTE") cur.outQty += q;
                    else cur.inQty += q;
                    gMap.set(k, cur);
                  }
                  const godownRows = Array.from(gMap.values());
                  const catName = masterItem?.stock_category_name || "";
                  const sameCatItems = catName
                    ? inventoryItems.filter((it) => (it.stock_category_name || "") === catName && it.name.trim().toLowerCase() !== keyLower).slice(0, 6)
                    : [];
                  return (
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
                      <div className="rounded-xl border border-slate-200 overflow-hidden">
                        <div className="bg-slate-100 border-b px-3 py-1.5 text-[11px] font-bold text-slate-700">Godown / Batch Details</div>
                        <table className="w-full text-[10px] font-mono">
                          <thead className="bg-slate-50 text-slate-600 border-b">
                            <tr>
                              <th className="py-1 px-2 text-left font-sans">Godown</th>
                              <th className="py-1 px-2 text-left font-sans">Batch</th>
                              <th className="py-1 px-2 text-right">Net Qty</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {godownRows.map((g, i) => (
                              <tr key={i}>
                                <td className="py-1 px-2 font-sans font-medium">{g.godown}</td>
                                <td className="py-1 px-2">{g.batch}</td>
                                <td className="py-1 px-2 text-right font-bold">{(g.inQty - g.outQty).toFixed(2)} {matchedMasters[0]?.unit || "PCS"}</td>
                              </tr>
                            ))}
                            {godownRows.length === 0 && (
                              <tr><td colSpan={3} className="py-2.5 text-center text-slate-400 font-sans">Primary Godown • Stock on Hand: {stockOnHand}</td></tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                      <div className="rounded-xl border border-slate-200 overflow-hidden">
                        <div className="bg-slate-100 border-b px-3 py-1.5 text-[11px] font-bold text-slate-700">Items of Same Category {catName ? `(${catName})` : ""}</div>
                        <table className="w-full text-[10px] font-mono">
                          <thead className="bg-slate-50 text-slate-600 border-b">
                            <tr>
                              <th className="py-1 px-2 text-left font-sans">Item Name</th>
                              <th className="py-1 px-2 text-right">Qty</th>
                              <th className="py-1 px-2 text-right">Avg Cost</th>
                              <th className="py-1 px-2 text-right">Sale Price</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {sameCatItems.map((it) => (
                              <tr key={it.id}>
                                <td className="py-1 px-2 font-sans truncate max-w-[160px]">{it.name}</td>
                                <td className="py-1 px-2 text-right">{Number(it.qty_on_hand || 0)}</td>
                                <td className="py-1 px-2 text-right">₹{formatInr(Number(it.avg_cost || 0))}</td>
                                <td className="py-1 px-2 text-right">₹{formatInr(Number((it as unknown as { sale_price?: string | number }).sale_price || it.avg_cost || 0))}</td>
                              </tr>
                            ))}
                            {sameCatItems.length === 0 && (
                              <tr><td colSpan={4} className="py-2.5 text-center text-slate-400 font-sans">Assign Stock Category to compare sibling items</td></tr>
                            )}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  );
                })()}

                <div className="overflow-x-auto rounded-xl border border-slate-200">
                  <table className="w-full text-[11px]">
                    <thead>
                      <tr className="bg-slate-100 border-b border-slate-200 text-slate-600 font-bold text-left">
                        <th className="py-2 px-2.5">Date</th>
                        <th className="py-2 px-2.5">Type / Bill No</th>
                        <th className="py-2 px-2.5">Party Name</th>
                        <th className="py-2 px-2.5 text-right">Qty &amp; Alt Unit</th>
                        <th className="py-2 px-2.5 text-right">Rate (₹ / Forex)</th>
                        <th className="py-2 px-2.5 text-right">Total ₹</th>
                        <th className="py-2 px-2.5 text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {allHistEntries.map((row, idx) => (
                        <tr key={`${row.voucherId}_${idx}`} className="hover:bg-slate-50">
                          <td className="py-1.5 px-2.5 font-mono whitespace-nowrap">{row.date}</td>
                          <td className="py-1.5 px-2.5 whitespace-nowrap">
                            <span className={`inline-block rounded px-1.5 py-0.5 text-[9px] font-bold mr-1 ${
                              row.voucherType === "SALES" ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"
                            }`}>
                              {row.voucherType}
                            </span>
                            <span className="font-mono font-bold text-slate-900">{row.voucherNo}</span>
                          </td>
                          <td className="py-1.5 px-2.5 font-medium text-slate-800 max-w-[200px] truncate">{row.partyName}</td>
                          <td className="py-1.5 px-2.5 text-right font-mono whitespace-nowrap">
                            <strong>{row.qty} {row.unit}</strong>
                            {row.altQty > 0 && row.altUnit && (
                              <span className="text-indigo-700 ml-1">({row.altQty} {row.altUnit})</span>
                            )}
                          </td>
                          <td className="py-1.5 px-2.5 text-right font-mono whitespace-nowrap">
                            <div className="font-bold text-slate-900">₹{formatInr(row.rate)}/{row.rateUnit}</div>
                            {row.currencyCode !== "INR" && row.forexAmt > 0 && row.qty > 0 && (
                              <div className="text-[10px] font-semibold text-[#4c3cce]">
                                {row.currencyCode} {(row.forexAmt / row.qty).toFixed(4)} @ ₹{row.exchangeRate}
                              </div>
                            )}
                          </td>
                          <td className="py-1.5 px-2.5 text-right font-mono font-bold whitespace-nowrap">
                            ₹{formatInr(row.totalInr)}
                          </td>
                          <td className="py-1.5 px-2.5 text-right whitespace-nowrap">
                            {onOpenVoucherById && row.voucherId && (
                              <button
                                type="button"
                                onClick={() => {
                                  setItemHistoryModalName(null);
                                  onOpenVoucherById(row.voucherId);
                                }}
                                className="rounded border border-slate-300 px-2 py-0.5 text-[10px] font-semibold text-[#4c3cce] hover:bg-indigo-50"
                              >
                                Edit →
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                      {allHistEntries.length === 0 && (
                        <tr>
                          <td colSpan={7} className="py-6 text-center text-slate-400">
                            {liveItemHistLoading ? "Searching all 20,540 bills in PostgreSQL..." : "No Purchase or Sales bills found for this item yet."}
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>

                {masterItem && (
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/30 p-3 grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono text-[11px]">
                    <div>
                      <span className="font-sans font-bold text-slate-600 block mb-0.5">Standard Rate Periods</span>
                      {rateHist.length ? rateHist.map((r, i) => <div key={i}>{r.effectiveFrom}{r.effectiveTo ? `→${r.effectiveTo}` : ""}: ₹{r.rate}</div>) : `Default: ₹${masterItem.avg_cost}`}
                    </div>
                    <div>
                      <span className="font-sans font-bold text-slate-600 block mb-0.5">GST Rate History</span>
                      {gstHist.length ? gstHist.map((g, i) => <div key={i}>{g.effectiveFrom}: {g.gstRate}%</div>) : `${masterItem.gst_rate}%`}
                    </div>
                    <div>
                      <span className="font-sans font-bold text-slate-600 block mb-0.5">HSN Code History</span>
                      {hsnHist.length ? hsnHist.map((h, i) => <div key={i}>{h.effectiveFrom}: {h.hsnCode}</div>) : masterItem.hsn_code}
                    </div>
                  </div>
                )}
              </div>
              <div className="bg-slate-50 px-4 py-2.5 border-t flex justify-end">
                <button
                  type="button"
                  onClick={() => setItemHistoryModalName(null)}
                  className="rounded-lg bg-[#4c3cce] px-4 py-1.5 font-semibold text-white"
                >
                  Close (Esc)
                </button>
              </div>
            </div>
          </div>
        );
      })()}

      {/* ===================== REDUX SAVE SUCCESSFUL & NEXT WINDOW TRANSITION OVERLAY ===================== */}
      {nextWindowCard && (
        <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/60 p-4 animate-in fade-in duration-150">
          <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-emerald-200 overflow-hidden text-xs">
            <div className="bg-emerald-600 text-white px-5 py-3.5 flex items-center justify-between">
              <div className="flex items-center gap-2 font-bold text-sm">
                <CheckCircle2 className="h-5 w-5" />
                <span>Saved Successfully ✓</span>
              </div>
              <button
                type="button"
                onClick={() => setNextWindowCard(null)}
                aria-label="Close saved confirmation modal"
                title="Close (Esc)"
                className="text-white/80 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-3">
              <div>
                <div className="text-base font-bold text-slate-900">{nextWindowCard.title}</div>
                <div className="text-xs text-slate-600 mt-0.5">{nextWindowCard.subtitle}</div>
              </div>
              {nextWindowCard.details.length > 0 && (
                <div className="rounded-xl border border-emerald-100 bg-emerald-50/50 p-3 space-y-1 text-[11px] font-medium text-slate-700">
                  {nextWindowCard.details.map((line, i) => (
                    <div key={i}>{line}</div>
                  ))}
                </div>
              )}
              <div className="pt-2 flex flex-col gap-2">
                <button
                  type="button"
                  autoFocus
                  onClick={nextWindowCard.onPrimary}
                  className="w-full rounded-xl bg-[#4c3cce] py-2.5 px-4 text-xs font-bold text-white hover:bg-[#3f31b8] shadow-sm"
                >
                  {nextWindowCard.primaryLabel}
                </button>
                {nextWindowCard.secondaryLabel && nextWindowCard.onSecondary && (
                  <button
                    type="button"
                    onClick={nextWindowCard.onSecondary}
                    className="w-full rounded-xl border border-slate-300 bg-white py-2 px-4 text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  >
                    {nextWindowCard.secondaryLabel}
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ===================== MULTI-FORMAT CONTAINER PDF (BOE + INVOICE + PACKING LIST) & SHEET IMPORTER MODAL ===================== */}
      {showSheetImportModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-slate-200 shadow-2xl w-full max-w-5xl max-h-[92vh] overflow-y-auto">
            <div className="px-5 py-3.5 bg-[#1c1f2e] text-white flex items-center justify-between sticky top-0 z-10">
              <div className="flex items-center gap-2">
                <FileSpreadsheet className="h-4 w-4 text-amber-300" />
                <span className="font-bold text-sm">
                  Container PDF &amp; Sheet Model (BOE + Invoice + Packing List PDF / Folder → Tally XML Entry + Semantic Item Mapper)
                </span>
              </div>
              <button
                type="button"
                onClick={() => setShowSheetImportModal(false)}
                aria-label="Close container import modal"
                title="Close (Esc)"
                className="text-slate-300 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="p-5 space-y-4 text-xs">
              <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-3.5 space-y-2">
                <div className="font-bold text-indigo-950">
                  Container Bundle Parser &amp; Semantic Item Mapper (Tally XML Compatible):
                </div>
                <ul className="list-disc pl-5 space-y-1 text-slate-700">
                  <li>
                    <strong>PDF Container Bundle (BOE PDF + Commercial Invoice PDF + Packing List PDF):</strong> Auto-reads BOE Port/BE No/Date, 8-digit CTH HSN, CBIC Rate, BCD/SWS/CAIDC/IGST/Challan via ICEGATE layout + Poppler+Tesseract OCR, Invoice USD rates &amp; Packing List Net Wt / Total PCS.
                  </li>
                  <li>
                    <strong>Semantic Master Item Mapping (Assisted Review):</strong> Strips codes/suffixes (<code>AUTO PARTS-1234</code> → <code>AUTO PARTS</code>), normalizes spelling/trade synonyms + HSN match + local Ollama AI disambiguation, with human verification &amp; <em>Remember Alias</em>!
                  </li>
                  <li>
                    <strong>Excel / E-Way JSON / CSV Support:</strong> Works seamlessly with <code>.xlsx</code>, <code>.xlsm</code>, <code>EWAY_BILL.json</code> &amp; Export CSV registers, and auto-attaches all source PDFs to the voucher.
                  </li>
                </ul>
                <div className="flex flex-wrap gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      const csv = generateEasySheetTemplateCsv("IMPORT_PURCHASE");
                      const blob = new Blob([csv], { type: "text/csv" });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = "IMPORT_PURCHASE_BOE_TEMPLATE.csv";
                      document.body.appendChild(a);
                      a.click();
                      a.remove();
                      setTimeout(() => URL.revokeObjectURL(url), 1000);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 font-semibold text-amber-900 hover:bg-amber-100"
                  >
                    <Download className="h-3.5 w-3.5" /> Download Import BOE Template CSV
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const csv = generateEasySheetTemplateCsv("EXPORT_SALE");
                      const blob = new Blob([csv], { type: "text/csv" });
                      const url = URL.createObjectURL(blob);
                      const a = document.createElement("a");
                      a.href = url;
                      a.download = "EXPORT_SALES_6A_TEMPLATE.csv";
                      document.body.appendChild(a);
                      a.click();
                      a.remove();
                      setTimeout(() => URL.revokeObjectURL(url), 1000);
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 font-semibold text-emerald-900 hover:bg-emerald-100"
                  >
                    <Download className="h-3.5 w-3.5" /> Download Export Sales Template CSV
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                <div className="rounded-xl border-2 border-dashed border-emerald-400 bg-emerald-50/50 p-3 flex flex-col items-center justify-center text-center space-y-2">
                  <Upload className="h-5 w-5 text-emerald-700" />
                  <span className="font-bold text-emerald-950">
                    {sheetBusy ? "Parsing PDFs..." : "Upload Container Bundle (BOE + Invoice + Packing List PDFs)"}
                  </span>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <label className="rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-bold text-white cursor-pointer hover:bg-emerald-800">
                      Select PDFs / Files
                      <input
                        type="file"
                        multiple
                        accept=".pdf,.xlsx,.xlsm,.csv,.tsv,.json,.txt"
                        className="hidden"
                        disabled={sheetBusy}
                        onChange={(e) => {
                          if (e.target.files && e.target.files.length > 0) {
                            handleContainerBundleUpload(e.target.files);
                          }
                          e.currentTarget.value = "";
                        }}
                      />
                    </label>
                    <label className="rounded-lg border border-emerald-700 bg-white px-2.5 py-1 text-[11px] font-bold text-emerald-900 cursor-pointer hover:bg-emerald-100">
                      Pick Container Folder
                      <input
                        type="file"
                        multiple
                        {...({ webkitdirectory: "", directory: "" } as React.InputHTMLAttributes<HTMLInputElement>)}
                        className="hidden"
                        disabled={sheetBusy}
                        onChange={(e) => {
                          if (e.target.files && e.target.files.length > 0) {
                            handleContainerBundleUpload(e.target.files);
                          }
                          e.currentTarget.value = "";
                        }}
                      />
                    </label>
                  </div>
                </div>

                <label className="rounded-xl border-2 border-dashed border-indigo-300 bg-slate-50 p-4 flex flex-col items-center justify-center text-center cursor-pointer hover:bg-indigo-50/40">
                  <Upload className="h-6 w-6 text-[#4c3cce] mb-1" />
                  <span className="font-bold text-slate-800">
                    {sheetBusy ? "Scanning Folder..." : "Upload Entire Container Folder / Single Sheet"}
                  </span>
                  <span className="text-[11px] text-slate-500 mt-0.5">
                    Select .xlsx, .xlsm, EWAY_BILL.json, or CSV
                  </span>
                  <input
                    type="file"
                    accept=".xlsx,.xlsm,.csv,.tsv,.json,.txt"
                    className="hidden"
                    disabled={sheetBusy}
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleSheetFileUpload(f);
                      e.currentTarget.value = "";
                    }}
                  />
                </label>

                <div className="space-y-1.5">
                  <label className="font-bold text-slate-700 block">Or Paste Excel / CSV / JSON Rows</label>
                  <textarea
                    rows={3}
                    value={sheetPasteText}
                    onChange={(e) => setSheetPasteText(e.target.value)}
                    placeholder="Copy table directly from Excel or JSON and click Parse..."
                    className="w-full rounded-lg border border-slate-300 p-2 font-mono text-[11px]"
                  />
                  <button
                    type="button"
                    disabled={sheetBusy || !sheetPasteText.trim()}
                    onClick={handleSheetTextParse}
                    className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white disabled:opacity-50"
                  >
                    Parse Pasted Sheet Data
                  </button>
                </div>
              </div>

              {sheetFileName && (
                <div className="text-[11px] font-bold text-[#4c3cce] font-mono">
                  Active Bundle: {sheetFileName}
                </div>
              )}

              {containerFilesSummary.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-slate-900">
                      Classified Container Documents ({containerFilesSummary.length})
                    </span>
                    <div className="flex flex-wrap items-center gap-4">
                      <label className="inline-flex items-center gap-1.5 font-semibold text-emerald-800 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={containerAutoAttach}
                          onChange={(e) => setContainerAutoAttach(e.target.checked)}
                        />
                        Auto-Attach All Source Docs to Purchase Entry
                      </label>
                      <select
                        value={containerDutyMode}
                        onChange={(e) => setContainerDutyMode(e.target.value as typeof containerDutyMode)}
                        className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold"
                      >
                        <option value="TALLY_XML_SEPARATE">Posting Mode: Tally XML Standard (Supplier Cr + BCD/SWS/IGST → DUTY PAYABLE Cr)</option>
                        <option value="AS2_CAPITALIZED">Posting Mode: AS-2 Landed Valuation (Capitalize BCD+SWS into Stock)</option>
                      </select>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                    {containerFilesSummary.map((fs, i) => (
                      <div key={i} className="rounded-lg border border-slate-200 bg-white p-2 flex flex-col gap-0.5">
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-bold text-slate-900 truncate" title={fs.fileName}>{fs.fileName}</span>
                          <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-mono font-bold text-[#4c3cce]">
                            {fs.role}
                          </span>
                        </div>
                        <span className="text-[10px] font-mono text-slate-600">{fs.summary}</span>
                      </div>
                    ))}
                  </div>
                  {containerMissingSignals.length > 0 && (
                    <div className="text-[11px] text-amber-800 font-medium">
                      ⚠ {containerMissingSignals.join(" ")}
                    </div>
                  )}
                </div>
              )}

              {containerTallyBlueprint && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3 space-y-1">
                  <div className="font-bold text-emerald-950">
                    Double-Entry Ledger Preview ({containerDutyMode === "TALLY_XML_SEPARATE" ? "Separate Duty Ledgers (Tally XML Format)" : "AS-2 Landed Cost"}):
                  </div>
                  <div className="flex flex-wrap gap-3 font-mono text-[11px] text-emerald-900">
                    <span>IMPORT PURCHASE Dr: ₹{formatInr(containerTallyBlueprint.importPurchaseDebitInr)}</span>
                    <span>Supplier Cr (Forex Only): ₹{formatInr(containerTallyBlueprint.supplierCreditInr)}</span>
                    {containerTallyBlueprint.bcdDebitInr > 0 && <span>BCD Dr: ₹{formatInr(containerTallyBlueprint.bcdDebitInr)}</span>}
                    {containerTallyBlueprint.swsDebitInr > 0 && <span>SWS Dr: ₹{formatInr(containerTallyBlueprint.swsDebitInr)}</span>}
                    {containerTallyBlueprint.otherDutyDebitInr > 0 && <span>CAIDC/Health Dr: ₹{formatInr(containerTallyBlueprint.otherDutyDebitInr)}</span>}
                    <span>
                      IGST ITC Dr:{" "}
                      {containerTallyBlueprint.igstBreakdownByRate.map((g) => `${g.gstRate}% ₹${formatInr(g.igstAmount)}`).join(" + ")}
                    </span>
                    <span className="font-bold">DUTY PAYABLE Cr: ₹{formatInr(containerTallyBlueprint.dutyPayableCreditInr)}</span>
                  </div>
                </div>
              )}

              {containerItemMappings.length > 0 && (
                <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                  <div className="px-3 py-2 bg-slate-100 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <span className="font-bold text-slate-900">
                        Dual Item Record &amp; Semantic Mapping ({containerItemMappings.length} Items — Master Name + Exact BOE/GST Description)
                      </span>
                      <div className="text-[10px] text-slate-600">
                        Master Books store the <strong>Actual Item Name</strong>, while GST / Bill Description preserves the <strong>Exact BOE / Invoice Text</strong> separately.
                      </div>
                    </div>
                    <div className="inline-flex rounded-lg border border-slate-300 bg-white p-0.5 text-[10px] font-bold">
                      <button
                        type="button"
                        onClick={() => setContainerMasterAutoMap(true)}
                        className={`rounded-md px-2.5 py-1 transition ${
                          containerMasterAutoMap ? "bg-[#4c3cce] text-white" : "text-slate-600 hover:bg-slate-100"
                        }`}
                      >
                        Auto-Map Master
                      </button>
                      <button
                        type="button"
                        onClick={() => setContainerMasterAutoMap(false)}
                        className={`rounded-md px-2.5 py-1 transition ${
                          !containerMasterAutoMap ? "bg-amber-600 text-white" : "text-slate-600 hover:bg-slate-100"
                        }`}
                      >
                        Manual Control
                      </button>
                    </div>
                  </div>
                  <div className="max-h-56 overflow-y-auto divide-y divide-slate-100">
                    {containerItemMappings.map((m, idx) => {
                      const rawBoeDesc = sheetDrafts[0]?.rawBoeDescriptions?.[idx] || m.rawItemName;
                      const choice = containerMappingChoices[idx] || {
                        masterItemId: containerMasterAutoMap ? m.matchedMasterItemId : null,
                        itemName: containerMasterAutoMap ? (m.matchedMasterItemName || m.rawItemName) : m.rawItemName,
                        remember: false,
                      };
                      const badgeCls =
                        m.reviewStatus === "AUTO_LOCKED"
                          ? "bg-emerald-100 text-emerald-800"
                          : m.reviewStatus === "NEEDS_VERIFY"
                            ? "bg-amber-100 text-amber-800"
                            : "bg-sky-100 text-sky-800";
                      return (
                        <div key={idx} className="px-3 py-2 grid grid-cols-1 lg:grid-cols-12 gap-2 items-center text-[11px]">
                          <div className="lg:col-span-4 space-y-0.5">
                            <div className="text-[9px] font-bold uppercase tracking-wider text-indigo-700">
                              BOE / GST Head Desc:
                            </div>
                            <div className="font-semibold text-slate-900">{rawBoeDesc}</div>
                            <div className="text-[10px] font-mono text-slate-500">
                              CTH/HSN: {m.hsnCode || "—"} • Unit: {m.unit}
                            </div>
                          </div>
                          <div className="lg:col-span-3 space-y-0.5">
                            <span className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${badgeCls}`}>
                              {containerMasterAutoMap ? `${m.method} (${m.confidence}%)` : "MANUAL CONTROL"}
                            </span>
                            <div className="text-[10px] text-slate-600">
                              {containerMasterAutoMap ? m.reason : "User-controlled Master Item Name"}
                            </div>
                          </div>
                          <div className="lg:col-span-4 flex flex-col gap-1">
                            <div className="text-[9px] font-bold uppercase tracking-wider text-emerald-700">
                              Actual Master Item Name (Books):
                            </div>
                            {containerMasterAutoMap ? (
                              <select
                                value={choice.masterItemId || "__NEW__"}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  if (val === "__NEW__") {
                                    setContainerMappingChoices((prev) => ({
                                      ...prev,
                                      [idx]: { masterItemId: null, itemName: m.rawItemName, remember: false },
                                    }));
                                  } else {
                                    const master = inventoryItems.find((it) => it.id === val);
                                    if (master) {
                                      setContainerMappingChoices((prev) => ({
                                        ...prev,
                                        [idx]: { masterItemId: master.id, itemName: master.name, remember: true },
                                      }));
                                    }
                                  }
                                }}
                                className="w-full rounded border border-slate-300 bg-white px-2 py-1 font-semibold text-slate-900"
                              >
                                <option value="__NEW__">+ Keep / Create Exact: {m.rawItemName}</option>
                                {m.matchedMasterItemId && !m.alternatives.some((a) => a.id === m.matchedMasterItemId) && (
                                  <option value={m.matchedMasterItemId}>✓ {m.matchedMasterItemName}</option>
                                )}
                                {m.alternatives.map((alt) => (
                                  <option key={alt.id} value={alt.id}>
                                    {alt.name} ({alt.score}% • {alt.unit})
                                  </option>
                                ))}
                                {inventoryItems.slice(0, 60).map((it) => (
                                  <option key={it.id} value={it.id}>
                                    {it.name} ({it.unit})
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <input
                                type="text"
                                value={choice.itemName}
                                onChange={(e) =>
                                  setContainerMappingChoices((prev) => ({
                                    ...prev,
                                    [idx]: { masterItemId: null, itemName: e.target.value, remember: false },
                                  }))
                                }
                                className="w-full rounded border border-amber-300 bg-amber-50/40 px-2 py-1 font-semibold text-slate-900"
                              />
                            )}
                          </div>
                          <div className="lg:col-span-1 text-right">
                            <label className="inline-flex items-center gap-1 text-[10px] text-slate-700 cursor-pointer" title="Remember mapping for future bills">
                              <input
                                type="checkbox"
                                checked={choice.remember}
                                disabled={!containerMasterAutoMap || !choice.masterItemId}
                                onChange={(e) =>
                                  setContainerMappingChoices((prev) => ({
                                    ...prev,
                                    [idx]: { ...choice, remember: e.target.checked },
                                  }))
                                }
                              />
                              Save
                            </label>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {sheetMetaNames.length > 0 && (
                <div className="text-[11px] text-slate-600 font-mono">
                  Workbook Sheets Scanned: {sheetMetaNames.join(" • ")}
                </div>
              )}

              {sheetDrafts.length > 0 && (
                <div className="space-y-3 border-t border-slate-200 pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-bold text-slate-900">
                      Parsed Preview ({sheetDrafts.length} Voucher Draft{sheetDrafts.length === 1 ? "" : "s"})
                    </div>
                    <button
                      type="button"
                      disabled={sheetBusy}
                      onClick={handleBatchPostSheetDrafts}
                      className="rounded-lg bg-emerald-600 px-3.5 py-1.5 font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                    >
                      {sheetBusy
                        ? "Posting & Attaching..."
                        : `Create Purchase Entry${containerAutoAttach && containerStagedFiles.length > 0 ? ` + Attach ${containerStagedFiles.length} Docs` : ""}`}
                    </button>
                  </div>
                  <div className="space-y-2">
                    {sheetDrafts.map((d, i) => (
                      <div key={i} className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 flex flex-wrap items-center justify-between gap-3">
                        <div className="space-y-0.5">
                          <div className="font-bold text-slate-900 flex flex-wrap items-center gap-2">
                            <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[10px] font-mono text-[#4c3cce]">
                              {d.entryMode}
                            </span>
                            <span>{d.partyName}</span>
                            <span className="font-mono text-[#4c3cce]">Inv: {d.invoiceNo || "Auto"}</span>
                            {d.boeOrShippingBillNo && (
                              <span className="font-mono text-amber-800">
                                {d.voucherType === "PURCHASE" ? "BOE" : "SB"}: {d.boeOrShippingBillNo} ({d.portCode})
                              </span>
                            )}
                            {d.containerNo && (
                              <span className="font-mono text-slate-700">Cont: {d.containerNo}</span>
                            )}
                          </div>
                          <div className="text-[11px] font-mono text-slate-700">
                            Date: {d.postingDate} • {d.lines.length} items • Forex: {d.currencyCode} {d.totalForex.toFixed(2)} @ ₹{d.exchangeRate} = Basic ₹{formatInr(d.totalBasicInr)} • Assessable ₹{formatInr(d.totalAssessableInr)} • Duty ₹{formatInr(d.totalCustomDutyInr)} • IGST ₹{formatInr(d.totalIgstInr)}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => applySheetDraftToStudio(d)}
                          className="rounded-lg bg-[#4c3cce] px-3 py-1.5 font-semibold text-white hover:bg-[#3f31b8]"
                        >
                          Load into Invoice Studio &amp; Stage Docs →
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* Dedicated E-Way Bill Part-A & Part-B Popup Modal */}
      <EwayBillPopupModal
        open={showEwayPopup}
        isSales={isSales}
        invoiceNumber={savedInvoice?.voucher_number || alteringVoucher?.voucher_number || customVoucherNo}
        invoiceDate={postingDate}
        grandTotal={computed.grandTotal}
        taxableTotal={computed.itemsSubtotal + computed.additionalChargesNet}
        hasSavedVoucher={Boolean(savedInvoice?.id || alteringVoucher?.id)}
        busy={busy}
        distanceBusy={distanceBusy}
        ewbResult={ewbResult}
        ewayBillNo={savedInvoice?.eway_bill_no || alteringVoucher?.eway_bill_no || scannedEwayBillNo}
        ewayValidUntil={savedInvoice?.eway_valid_until || (alteringVoucher as { eway_valid_until?: string } | null)?.eway_valid_until}
        onChangeEwayBillNo={(v) => {
          setScannedEwayBillNo(v);
          if (savedInvoice) setSavedInvoice((prev) => (prev ? { ...prev, eway_bill_no: v } : prev));
        }}
        dispatchFromName={dispatchFromName || (isSales ? currentEntity?.name || "" : partyName)}
        onChangeDispatchFromName={setDispatchFromName}
        dispatchFromGstin={dispatchFromGstin || (isSales ? currentEntity?.gstin || "" : partyGstin)}
        onChangeDispatchFromGstin={setDispatchFromGstin}
        dispatchFromAddress={dispatchFromAddress || (isSales ? currentEntity?.address || "" : buyerAddress)}
        onChangeDispatchFromAddress={setDispatchFromAddress}
        dispatchFromState={dispatchFromState || (isSales ? getGstStateName((currentEntity?.gstin || "").slice(0, 2)) || "" : buyerState)}
        onChangeDispatchFromState={setDispatchFromState}
        fromPincode={fromPincode || dispatchFromPincode}
        onChangeFromPincode={(v) => {
          setFromPincode(v);
          setDispatchFromPincode(v);
        }}
        shipToName={consigneeName || (isSales ? partyName : currentEntity?.name || "")}
        onChangeShipToName={setConsigneeName}
        shipToGstin={consigneeGstin || (isSales ? partyGstin : currentEntity?.gstin || "")}
        onChangeShipToGstin={setConsigneeGstin}
        shipToAddress={consigneeAddress || (isSales ? buyerAddress : currentEntity?.address || "")}
        onChangeShipToAddress={setConsigneeAddress}
        shipToState={consigneeState || (isSales ? buyerState : getGstStateName((currentEntity?.gstin || "").slice(0, 2)) || "")}
        onChangeShipToState={setConsigneeState}
        toPincode={toPincode || consigneePincode}
        onChangeToPincode={(v) => {
          setToPincode(v);
          setConsigneePincode(v);
        }}
        distanceKm={ewbDistanceKm}
        onChangeDistanceKm={setEwbDistanceKm}
        pinDistanceMeta={pinDistanceMeta}
        onRecalculateDistance={() => void recalculatePinDistance({ bypassCache: true, silent: false })}
        transMode={ewbTransMode}
        onChangeTransMode={setEwbTransMode}
        transporterId={ewbTransporterId}
        onChangeTransporterId={setEwbTransporterId}
        transporterName={ewbTransporterName}
        onChangeTransporterName={setEwbTransporterName}
        vehicleNo={ewbVehicleNo}
        onChangeVehicleNo={setEwbVehicleNo}
        vehicleType={ewbVehicleType}
        onChangeVehicleType={setEwbVehicleType}
        lrNo={lrNo}
        onChangeLrNo={setLrNo}
        driverMobile={ewbDriverMobile}
        onChangeDriverMobile={setEwbDriverMobile}
        cargoWeightKg={cargoWeightKg}
        onChangeCargoWeightKg={setCargoWeightKg}
        cargoCbm={cargoCbm}
        onChangeCargoCbm={setCargoCbm}
        vehicleInsExpiry={vehicleInsExpiry}
        onChangeVehicleInsExpiry={setVehicleInsExpiry}
        onVerifyGstin={handleVerifyEwayGstin}
        onSavePartAB={() => void handleSaveEwayPartAB()}
        onGenerateEway={(opts) => void handleGenerateEwayBill(opts)}
        onGenerateEinvoice={(opts) => void handleGenerateEinvoice(opts)}
        irnNo={savedInvoice?.irn_no || (alteringVoucher as { irn_no?: string } | null)?.irn_no || ""}
        irnAckNo={savedInvoice?.irn_ack_no || (alteringVoucher as { irn_ack_no?: string } | null)?.irn_ack_no || ""}
        irnAckDate={savedInvoice?.irn_ack_date || (alteringVoucher as { irn_ack_date?: string } | null)?.irn_ack_date || ""}
        items={computed.rowDetails.map((r) => ({
          name: r.description || "Supply",
          hsnCode: r.hsnCode || "",
          qty: r.qtyNum || 1,
          unit: r.unit || "PCS",
          taxableAmount: r.taxableValue,
          cgstRate: isInterState ? 0 : r.gstPct / 2,
          sgstRate: isInterState ? 0 : r.gstPct / 2,
          igstRate: isInterState ? r.gstPct : 0,
          cessRate: r.cessPct || 0,
        }))}
        onDownloadNicPdf={() => void handleDirectEwayPdfDownload("nic_portal")}
        onDownloadDetailedPdf={() => void handleDirectEwayPdfDownload("nic_detailed")}
        onClose={() => {
          setEwayForceOpenCreds(false);
          setShowEwayPopup(false);
        }}
        savedEwayUsername={currentEntity?.eway_username || ""}
        hasSavedEwayPassword={Boolean(currentEntity?.eway_password_enc)}
        hasSavedEwayApiKey={Boolean(currentEntity?.eway_api_key_enc)}
        forceOpenCreds={ewayForceOpenCreds}
        onClearForceOpenCreds={() => setEwayForceOpenCreds(false)}
        onSaveCredentials={handleSaveEwayCredentials}
      />

      {/* Interactive Canvas Zone Popups */}
      {canvasModal !== "NONE" && (
        <div
          className={`fixed inset-0 z-50 flex items-center ${
            canvasModal === "ITEM" ? "justify-start lg:pl-6 justify-center" : "justify-center"
          } bg-slate-900/55 p-3 backdrop-blur-[1px]`}
        >
          <div
            className={`w-full ${
              canvasModal === "ITEM" ? "max-w-6xl" : "max-w-2xl"
            } max-h-[92vh] flex flex-col rounded-2xl border border-slate-200 bg-white shadow-2xl overflow-hidden`}
          >
            <div className="px-4 py-3 bg-[#1c1f2e] text-white flex items-center justify-between shrink-0">
              <span className="text-xs font-extrabold tracking-wide uppercase">
                {canvasModal === "PARTY"
                  ? `${isSales ? "Customer (Bill To)" : "Supplier (Bill From)"} & Order Details`
                  : canvasModal === "BILL"
                    ? "Invoice / Bill Details, Seller Reg. Address & Vehicle No."
                    : canvasModal === "ITEM"
                      ? canvasItemIsNew
                        ? "Add Item / Service (Pick Created Item or Create New + Full GST Profile)"
                        : `Edit Item / Service #${canvasItemIdx + 1} (Full GST Profile & Units)`
                      : canvasModal === "CHARGES"
                        ? "Additional Charges, Discounts & TDS"
                        : "Notes, Terms, Bank Details (Rule 46) & Attachments"}
              </span>
              <div className="flex items-center gap-2">
                {canvasModal === "ITEM" && !canvasItemIsNew && rows.length > 1 && (
                  <div className="inline-flex gap-1">
                    <button
                      type="button"
                      disabled={canvasItemIdx <= 0}
                      onClick={() => {
                        if (canvasItemIdx <= 0) return;
                        setRows((prev) => {
                          const next = [...prev];
                          [next[canvasItemIdx - 1], next[canvasItemIdx]] = [next[canvasItemIdx], next[canvasItemIdx - 1]];
                          return next;
                        });
                        setCanvasItemIdx((i) => Math.max(0, i - 1));
                      }}
                      className="rounded bg-white/15 px-2 py-0.5 text-[10px] font-bold hover:bg-white/25 disabled:opacity-35"
                      title="Move row up"
                    >
                      ↑ Up
                    </button>
                    <button
                      type="button"
                      disabled={canvasItemIdx >= rows.length - 1}
                      onClick={() => {
                        if (canvasItemIdx >= rows.length - 1) return;
                        setRows((prev) => {
                          const next = [...prev];
                          [next[canvasItemIdx], next[canvasItemIdx + 1]] = [next[canvasItemIdx + 1], next[canvasItemIdx]];
                          return next;
                        });
                        setCanvasItemIdx((i) => i + 1);
                      }}
                      className="rounded bg-white/15 px-2 py-0.5 text-[10px] font-bold hover:bg-white/25 disabled:opacity-35"
                      title="Move row down"
                    >
                      ↓ Down
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setCanvasItemDraft(null);
                    setCanvasItemError(null);
                    setPopupPartySearchOpen(false);
                    setCanvasModal("NONE");
                  }}
                  aria-label="Close invoice popup modal"
                  title="Close (Esc)"
                  className="rounded p-1 hover:bg-white/15"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="p-4 overflow-y-auto space-y-3 text-xs">
              {canvasModal === "PARTY" && (
                <div className="space-y-3">
                  {/* SECTION 1: BILL TO / BILL FROM */}
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/35 p-3 space-y-2.5">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-extrabold uppercase tracking-wider text-indigo-950">
                        1. {isSales ? "Bill To (Customer)" : "Bill From (Supplier)"}
                      </span>
                      <span className="rounded bg-indigo-100 px-1.5 py-0.5 text-[9.5px] font-bold text-[#4c3cce]">
                        Name Mandatory • Rest Optional
                      </span>
                    </div>
                    <div>
                      <input
                        value={partyName}
                        onFocus={() => setPopupPartySearchOpen(true)}
                        onBlur={() => setTimeout(() => setPopupPartySearchOpen(false), 180)}
                        onChange={(e) => {
                          setPartyName(e.target.value);
                          setPartyQuery(e.target.value);
                          setSelectedPartyId("");
                          setPopupPartySearchOpen(true);
                        }}
                        placeholder={isSales ? "Search Customer by Name, GSTIN, PAN or ID *" : "Search Supplier by Name, GSTIN, PAN or ID *"}
                        className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold"
                      />
                      {popupPartySearchOpen && partyQuery.trim().length > 0 && (
                        <div className="mt-1 max-h-40 overflow-y-auto rounded-lg border border-indigo-200 divide-y divide-slate-100 bg-white shadow-md">
                          {filterAndRankFuzzy(dedupedParties, partyQuery, (p) => getPartyFuzzyFields(p))
                            .slice(0, 8)
                            .map((p) => (
                              <button
                                key={p.id}
                                type="button"
                                onMouseDown={(ev) => {
                                  ev.preventDefault();
                                  selectExistingParty(p, false);
                                  setPopupPartySearchOpen(false);
                                }}
                                className="w-full text-left px-3 py-1.5 hover:bg-indigo-50 flex justify-between gap-2 text-[11px]"
                              >
                                <span className="font-semibold text-slate-900 truncate">{p.name}</span>
                                <span className="font-mono text-slate-500 shrink-0">{p.gstin || "Unreg"}</span>
                              </button>
                            ))}
                        </div>
                      )}
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="flex gap-1">
                        <input
                          value={partyGstin}
                          onChange={(e) => {
                            const v = e.target.value.toUpperCase();
                            setPartyGstin(v);
                            if (v.length >= 12) setPartyPan(v.slice(2, 12));
                          }}
                          placeholder="GSTIN (Optional)"
                          maxLength={15}
                          className="flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase"
                        />
                        <button
                          type="button"
                          disabled={partyGstin.trim().length < 15}
                          onClick={() => void verifyPopupGstin("bill", partyGstin, "api")}
                          className="rounded-lg border border-indigo-300 bg-white px-2 py-1 text-[10px] font-bold text-[#4c3cce] hover:bg-indigo-50 disabled:opacity-40"
                        >
                          Verify
                        </button>
                      </div>
                      <input
                        value={referenceNo}
                        onChange={(e) => setReferenceNo(e.target.value)}
                        placeholder="PO / Order No. (Optional)"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                      />
                      <input
                        value={buyerState}
                        onChange={(e) => setBuyerState(e.target.value)}
                        placeholder="State / Place of Supply"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                      />
                      <input
                        value={partyPhone}
                        onChange={(e) => setPartyPhone(e.target.value)}
                        placeholder="Phone / Mobile (Optional)"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                      />
                      <input
                        value={partyEmail}
                        onChange={(e) => setPartyEmail(e.target.value)}
                        placeholder="Email (Optional)"
                        className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                      />
                    </div>
                    <textarea
                      rows={2}
                      value={buyerAddress}
                      onChange={(e) => setBuyerAddress(e.target.value)}
                      placeholder="Complete Billing Address (Optional)..."
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                    />
                  </div>

                  {/* SECTION 2: SHIP TO (DELIVERY) */}
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/30 p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-extrabold uppercase tracking-wider text-emerald-950">
                        2. Ship To (Delivery — Optional)
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setConsigneeName(partyName);
                          setConsigneeGstin(partyGstin);
                          setConsigneeAddress(buyerAddress);
                          setConsigneeState(buyerState);
                          setConsigneePhone(partyPhone);
                        }}
                        className="text-[10px] font-bold text-emerald-800 hover:underline"
                      >
                        Copy from Bill To
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        value={consigneeName}
                        onChange={(e) => setConsigneeName(e.target.value)}
                        placeholder="Ship To Name"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                      />
                      <input
                        value={consigneeGstin}
                        onChange={(e) => setConsigneeGstin(e.target.value.toUpperCase())}
                        placeholder="Ship To GSTIN"
                        maxLength={15}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase"
                      />
                      <textarea
                        rows={2}
                        value={consigneeAddress}
                        onChange={(e) => setConsigneeAddress(e.target.value)}
                        placeholder="Delivery Street Address"
                        className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                      />
                      <input
                        value={consigneeState}
                        onChange={(e) => setConsigneeState(e.target.value)}
                        placeholder="State"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                      />
                      <input
                        value={consigneePincode}
                        maxLength={6}
                        onChange={(e) => {
                          const p = normalizePincode(e.target.value);
                          setConsigneePincode(p);
                          setToPincode(p);
                        }}
                        placeholder="Delivery PIN (6-digit)"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                      />
                    </div>
                  </div>

                  {/* SECTION 3: DISPATCH FROM (ORIGIN / WAREHOUSE) */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[11px] font-extrabold uppercase tracking-wider text-slate-800">
                        3. Dispatch From (Origin — Optional)
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setDispatchFromName(currentEntity?.name || "");
                          setDispatchFromGstin(currentEntity?.gstin || "");
                          setDispatchFromAddress(currentEntity?.address || "");
                          const pin = normalizePincode(currentEntity?.pincode || "");
                          if (pin) {
                            setDispatchFromPincode(pin);
                            setFromPincode(pin);
                          }
                        }}
                        className="text-[10px] font-bold text-[#4c3cce] hover:underline"
                      >
                        Copy from Company
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        value={dispatchFromName}
                        onChange={(e) => setDispatchFromName(e.target.value)}
                        placeholder="Dispatch Warehouse / Party Name"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                      />
                      <input
                        value={dispatchFromGstin}
                        onChange={(e) => setDispatchFromGstin(e.target.value.toUpperCase())}
                        placeholder="Dispatch GSTIN"
                        maxLength={15}
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono uppercase"
                      />
                      <textarea
                        rows={2}
                        value={dispatchFromAddress}
                        onChange={(e) => setDispatchFromAddress(e.target.value)}
                        placeholder="Origin Street Address"
                        className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                      />
                      <input
                        value={dispatchFromState}
                        onChange={(e) => setDispatchFromState(e.target.value)}
                        placeholder="State"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5"
                      />
                      <input
                        value={dispatchFromPincode}
                        maxLength={6}
                        onChange={(e) => {
                          const p = normalizePincode(e.target.value);
                          setDispatchFromPincode(p);
                          setFromPincode(p);
                        }}
                        placeholder="Origin PIN (6-digit)"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 font-mono"
                      />
                    </div>
                  </div>
                </div>
              )}

              {canvasModal === "BILL" && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <div>
                      <label className="block text-[10.5px] font-bold text-slate-600 mb-0.5">Invoice Series</label>
                      <select
                        value={selectedSeriesId}
                        onChange={(e) => setSelectedSeriesId(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-semibold"
                      >
                        {seriesOptions.map((s) => (
                          <option key={s.id} value={s.id}>{s.name} ({s.prefix})</option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10.5px] font-bold text-slate-600 mb-0.5">Invoice Number</label>
                      <input
                        value={customVoucherNo}
                        onChange={(e) => {
                          setVoucherNoCustomized(true);
                          setCustomVoucherNo(e.target.value);
                        }}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold"
                      />
                    </div>
                    <div>
                      <label className="block text-[10.5px] font-bold text-slate-600 mb-0.5">Invoice Date</label>
                      <input
                        type="date"
                        value={postingDate}
                        onChange={(e) => syncDateFromIso(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[10.5px] font-bold text-slate-600 mb-0.5">Due Date (Optional)</label>
                      <input
                        type="date"
                        value={manualDueDate || resolvedDueDate}
                        onChange={(e) => setManualDueDate(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[10.5px] font-bold text-slate-600 mb-0.5">PO / Order / Ref No.</label>
                      <input
                        value={referenceNo}
                        onChange={(e) => setReferenceNo(e.target.value)}
                        placeholder="PO / Order No."
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[10.5px] font-bold text-slate-600 mb-0.5">Tax / Supply Mode</label>
                      <select
                        value={supplyMode}
                        onChange={(e) => setSupplyMode(e.target.value as typeof supplyMode)}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                      >
                        <option value="AUTO">Auto ({isInterState ? "IGST" : "CGST+SGST"})</option>
                        <option value="INTRA">Local (CGST + SGST)</option>
                        <option value="INTER">Interstate (IGST)</option>
                      </select>
                    </div>
                    <div>
                      <label className="block text-[10.5px] font-bold text-slate-600 mb-0.5">Vehicle No.</label>
                      <input
                        value={ewbVehicleNo}
                        onChange={(e) => setEwbVehicleNo(e.target.value.toUpperCase())}
                        placeholder="e.g. DL01AB1234"
                        className="w-full rounded-lg border border-emerald-400 bg-emerald-50/40 px-2.5 py-1.5 font-mono font-bold uppercase"
                      />
                    </div>
                    <div>
                      <label className="block text-[10.5px] font-bold text-slate-600 mb-0.5">LR / Dispatch Doc No.</label>
                      <input
                        value={lrNo}
                        onChange={(e) => setLrNo(e.target.value)}
                        placeholder="LR / Bilty No."
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[10.5px] font-bold text-slate-600 mb-0.5">Payment Terms (Days — Optional)</label>
                      <input
                        type="number"
                        min={0}
                        value={paymentTermsDays}
                        onChange={(e) => setPaymentTermsDays(e.target.value)}
                        placeholder="e.g. 30"
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                      />
                    </div>
                    <div>
                      <label className="block text-[10.5px] font-bold text-slate-600 mb-0.5">Effective Date (Optional)</label>
                      <input
                        type="date"
                        value={effectiveDate}
                        onChange={(e) => {
                          setEffectiveDateCustomized(true);
                          syncEffectiveDateFromIso(e.target.value);
                        }}
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[10.5px] font-bold text-slate-600 mb-0.5">Description / Narration (Optional)</label>
                      <input
                        value={narration}
                        onChange={(e) => setNarration(e.target.value)}
                        placeholder="Invoice description, supply note, project ref..."
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                      />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[10.5px] font-bold text-slate-600 mb-0.5">Terms &amp; Conditions (Optional)</label>
                      <textarea
                        rows={2}
                        value={termsText}
                        onChange={(e) => setTermsText(e.target.value)}
                        placeholder="Payment terms, warranty, jurisdiction..."
                        className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                      />
                    </div>
                  </div>
                  {!isSales && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-slate-200">
                      <div>
                        <label className="block text-[10.5px] font-bold text-[#4c3cce] mb-0.5">Party Purchase Bill No.</label>
                        <input
                          value={supplierInvoiceNo}
                          onChange={(e) => {
                            setSupplierBillNoCustomized(true);
                            setSupplierInvoiceNo(e.target.value);
                          }}
                          className="w-full rounded-lg border border-indigo-300 px-2.5 py-1.5 font-mono"
                        />
                      </div>
                      <div>
                        <label className="block text-[10.5px] font-bold text-[#4c3cce] mb-0.5">Service Duration (Optional)</label>
                        <div className="flex gap-1">
                          <input
                            type="date"
                            value={serviceFromDate}
                            onChange={(e) => setServiceFromDate(e.target.value)}
                            className="w-1/2 rounded border border-indigo-300 px-1.5 py-1 font-mono text-[10.5px]"
                          />
                          <input
                            type="date"
                            value={serviceToDate}
                            onChange={(e) => setServiceToDate(e.target.value)}
                            className="w-1/2 rounded border border-indigo-300 px-1.5 py-1 font-mono text-[10.5px]"
                          />
                        </div>
                      </div>
                    </div>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setCanvasModal("NONE");
                      setShowEwayPopup(true);
                    }}
                    className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-amber-400 bg-amber-50 px-3 py-2 text-xs font-bold text-amber-950 hover:bg-amber-100"
                  >
                    <Truck className="h-4 w-4" /> Open Full E-Way Bill Manager (Part-A &amp; Part-B)
                  </button>

                  {/* SAP SD/MM Standard Other Billing Information */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-[10.5px] font-extrabold uppercase tracking-wider text-slate-800">
                        Other Information (SAP SD / MM Standard Fields)
                      </span>
                      <span className="text-[9.5px] font-mono text-slate-500">Reference Only — Not Printed</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      {(
                        [
                          ["Sales Order / Ref No.", "e.g. SO-2026-019"],
                          ["Delivery Challan / PGI No.", "e.g. DC-8821"],
                          ["Customer PO Date", "e.g. 2026-12-20"],
                          ["Incoterms / Delivery Terms", "e.g. FOB / CIF / EXW / FOR"],
                          ["Plant / Profit / Cost Center", "e.g. Plant-01 / CC-Delhi"],
                          ["Sales Rep / Account Owner", "e.g. Account Manager"],
                          ["Payment Mode", "e.g. NEFT / UPI / 30 Days Credit"],
                          ["Jurisdiction / Court City", "e.g. Subject to Delhi Jurisdiction"],
                        ] as const
                      ).map(([lbl, ph]) => {
                        const cur = billCustomFields.find((f) => f.label === lbl)?.value || "";
                        return (
                          <div key={lbl}>
                            <label className="block text-[9.5px] font-bold text-slate-600 mb-0.5">{lbl}</label>
                            <input
                              value={cur}
                              onChange={(e) => {
                                const val = e.target.value;
                                setBillCustomFields((prev) => {
                                  const without = prev.filter((x) => x.label !== lbl);
                                  if (!val.trim()) return without;
                                  return [...without, { id: `sap_${lbl.replace(/\W+/g, "_")}`, label: lbl, value: val }];
                                });
                              }}
                              placeholder={ph}
                              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-[11px]"
                            />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </>
              )}

              {canvasModal === "ITEM" && (() => {
                const draft = canvasItemDraft ?? makeEmptyItemRow();
                const patchDraft = (patch: Partial<InvoiceItemRow>) => {
                  setCanvasItemError(null);
                  setCanvasItemDraft((prev) => ({ ...(prev ?? draft), ...patch }));
                };
                const matchedMaster = draft.description.trim()
                  ? dedupedInventoryItems.find(
                      (it) => it.name.trim().toLowerCase() === draft.description.trim().toLowerCase()
                    ) ?? null
                  : null;
                const liveQuery = (itemPickerFilter.trim() || draft.description.trim());
                const liveMatches = filterAndRankFuzzy(dedupedInventoryItems, liveQuery, (it) => [
                  it.name,
                  it.sku || "",
                  it.hsn_code || "",
                  it.description || "",
                  String(Number(it.avg_cost || 0) || ""),
                  String(Number(it.gst_rate || 0)),
                  it.unit || "",
                ]).slice(0, 40);
                const applyMasterToDraft = (it: InventoryItem) => {
                  setCanvasItemError(null);
                  patchDraft({
                    description: it.name,
                    hsnCode: it.hsn_code || draft.hsnCode,
                    gstRate: String(Number(it.gst_rate ?? 18)),
                    unit: it.unit || "PCS",
                    altUnit: getItemAltUnitLabel(it),
                    rateUnitCode: it.unit || "PCS",
                    unitLocked: true,
                    rate: Number(it.avg_cost || 0) > 0 ? String(Number(it.avg_cost)) : draft.rate,
                    extraDescription: it.description || draft.extraDescription || "",
                    showExtraDesc: Boolean(it.description || draft.extraDescription),
                    taxabilityType: Number(it.gst_rate ?? 0) > 0 ? "Taxable" : "Exempt",
                    supplyType: (it.hsn_code || "").startsWith("99") ? "Services" : "Goods",
                    godowns: [
                      {
                        id: draft.godowns?.[0]?.id || `gd_${draft.id}`,
                        godown: draft.godown || "Main Location",
                        qty: draft.qty,
                        rate: Number(it.avg_cost || 0) > 0 ? String(Number(it.avg_cost)) : draft.rate,
                        unit: it.unit || "PCS",
                      },
                    ],
                  });
                };
                return (
                  <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                    {/* LEFT: Full Item, Units, GST Profile & Multi-Line Description */}
                    <div className="lg:col-span-7 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="text-[10.5px] font-bold uppercase tracking-wide text-slate-600">
                          Item / Service Name <span className="text-rose-600">*</span>
                        </label>
                        <div className="flex items-center gap-1.5">
                          {matchedMaster && (
                            <button
                              type="button"
                              onClick={() => openEditStockItemModal(matchedMaster)}
                              className="rounded border border-slate-300 bg-slate-50 px-2 py-0.5 text-[10px] font-bold text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
                            >
                              Edit Master Item
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => openCreateStockItemModal(draft)}
                            className="rounded bg-[#4c3cce] px-2.5 py-0.5 text-[10px] font-bold text-white hover:bg-[#3f31b8]"
                          >
                            + Create New Item (Full GST/Units)
                          </button>
                        </div>
                      </div>
                      <input
                        value={draft.description}
                        onChange={(e) => {
                          patchDraft({ description: e.target.value });
                          setItemPickerFilter(e.target.value);
                        }}
                        placeholder="Type name, HSN or rate to pick from right list..."
                        className={`w-full rounded-lg border px-3 py-2 text-xs font-semibold ${
                          draft.description.trim() && !matchedMaster
                            ? "border-amber-400 bg-amber-50/40"
                            : "border-slate-300 bg-white"
                        }`}
                      />
                      {draft.description.trim() && !matchedMaster && (
                        <div className="rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-[10.5px] text-amber-950 font-semibold">
                          Uncreated item &quot;{draft.description.trim()}&quot; — pick a created item on the right, or click <strong>+ Create New Item</strong> above. Uncreated items are NOT added to the invoice list.
                        </div>
                      )}
                      {canvasItemError && (
                        <div className="rounded-lg border border-rose-300 bg-rose-50 px-2.5 py-1.5 text-[11px] font-bold text-rose-700">
                          {canvasItemError}
                        </div>
                      )}

                      {/* Primary Qty / Unit / Rate / Discount */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Qty</label>
                          <input
                            type="number"
                            min={0}
                            step="any"
                            value={draft.qty}
                            onChange={(e) => patchDraft({ qty: e.target.value })}
                            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Primary Unit</label>
                          <input
                            value={draft.unit}
                            onChange={(e) => patchDraft({ unit: e.target.value })}
                            placeholder="PCS / KGS"
                            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono uppercase"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Rate ({activeCurrency.symbol})</label>
                          <input
                            type="number"
                            min={0}
                            step="any"
                            value={draft.rate}
                            onChange={(e) => patchDraft({ rate: e.target.value })}
                            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono font-bold"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Discount %</label>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step="any"
                            value={draft.discountPct}
                            onChange={(e) => patchDraft({ discountPct: e.target.value })}
                            className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 font-mono"
                          />
                        </div>
                      </div>

                      {/* Alternate Unit & Godown */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Alt Qty (Optional)</label>
                          <input
                            type="number"
                            min={0}
                            step="any"
                            value={draft.altQty}
                            onChange={(e) => patchDraft({ altQty: e.target.value, altManualOverride: true })}
                            placeholder="0"
                            className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Alt Unit</label>
                          <input
                            value={draft.altUnit}
                            onChange={(e) => patchDraft({ altUnit: e.target.value.toUpperCase() })}
                            placeholder="KGS / CTN"
                            className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono uppercase"
                          />
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Rate Per Unit</label>
                          <select
                            value={draft.rateUnitCode || draft.unit}
                            onChange={(e) => patchDraft({ rateUnitCode: e.target.value })}
                            className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 font-mono uppercase"
                          >
                            <option value={draft.unit}>{draft.unit || "PCS"}</option>
                            {draft.altUnit && <option value={draft.altUnit}>{draft.altUnit}</option>}
                          </select>
                        </div>
                        <div>
                          <label className="block text-[10px] font-bold text-slate-500 mb-0.5">Godown / Loc</label>
                          <input
                            value={draft.godown}
                            onChange={(e) =>
                              patchDraft({
                                godown: e.target.value,
                                godowns: [{ id: draft.godowns?.[0]?.id || `gd_${draft.id}`, godown: e.target.value, qty: draft.qty, rate: draft.rate, unit: draft.unit }],
                              })
                            }
                            className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                          />
                        </div>
                      </div>

                      {/* Item-Level Optional Nested Packing List (n × n × n) */}
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50/40 px-3 py-2">
                        <div className="text-[10.5px] text-emerald-950">
                          <strong>Item Packing List (Optional):</strong>{" "}
                          {packingList.enabled && packingList.entries.some((e) => e.invoiceRowId === draft.id || (draft.description && e.itemName.trim().toLowerCase() === draft.description.trim().toLowerCase()))
                            ? packingListSummary.badgeText
                            : "Configure Carton × Packet × Pouch × Pcs for this item"}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            if (draft.description.trim() && !packingList.entries.some((e) => e.invoiceRowId === draft.id)) {
                              setPackingList((prev) => ({
                                ...prev,
                                enabled: true,
                                entries: [
                                  ...prev.entries,
                                  {
                                    id: `pk_${Date.now()}`,
                                    invoiceRowId: draft.id,
                                    itemName: draft.description.trim(),
                                    levels: [
                                      { label: "Carton", count: 1 },
                                      { label: "Packet", count: 1 },
                                      { label: (draft.unit || "PCS").toUpperCase() === "PCS" ? "Pcs" : (draft.unit || "PCS").toUpperCase(), count: Number(draft.qty) > 0 ? Number(draft.qty) : 1 },
                                    ],
                                  },
                                ],
                              }));
                            }
                            setShowPackingModal(true);
                          }}
                          className="inline-flex items-center gap-1 rounded-md border border-emerald-400 bg-white px-2.5 py-1 text-[10.5px] font-bold text-emerald-900 hover:bg-emerald-100"
                        >
                          <Boxes className="h-3.5 w-3.5" /> Configure Packing (n×n×n)
                        </button>
                      </div>

                      {/* Full GST Profile Configuration Box */}
                      <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 space-y-2.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-[10.5px] font-extrabold uppercase tracking-wider text-indigo-950">
                            GST Profile &amp; Statutory Configuration
                          </span>
                          {!canvasItemIsNew && (
                            <button
                              type="button"
                              onClick={() => {
                                setRows((prev) => prev.map((r) => (r.id === draft.id ? draft : r)));
                                setCanvasModal("NONE");
                                setConfigRowId(draft.id);
                              }}
                              className="text-[10px] font-bold text-[#4c3cce] hover:underline"
                            >
                              Open Full GST Tax Popup →
                            </button>
                          )}
                        </div>
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          <div>
                            <label className="block text-[10px] font-bold text-slate-600 mb-0.5">Supply Type</label>
                            <select
                              value={draft.supplyType}
                              onChange={(e) => patchDraft({ supplyType: e.target.value as InvoiceItemRow["supplyType"] })}
                              className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5"
                            >
                              <option value="Goods">Goods</option>
                              <option value="Services">Services</option>
                              <option value="Capital Goods">Capital Goods</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-slate-600 mb-0.5">Taxability</label>
                            <select
                              value={draft.taxabilityType}
                              onChange={(e) => {
                                const next = e.target.value as InvoiceItemRow["taxabilityType"];
                                patchDraft({
                                  taxabilityType: next,
                                  gstRate: next === "Taxable" ? draft.gstRate || "18" : "0",
                                });
                              }}
                              className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5"
                            >
                              <option value="Taxable">Taxable</option>
                              <option value="Exempt">Exempt</option>
                              <option value="Nil Rated">Nil Rated</option>
                              <option value="Non-GST">Non-GST</option>
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-slate-600 mb-0.5">HSN / SAC</label>
                            <input
                              value={draft.hsnCode}
                              onChange={(e) => patchDraft({ hsnCode: e.target.value, manualHsn: true })}
                              placeholder="HSN / SAC"
                              className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-slate-600 mb-0.5">GST Rate %</label>
                            <select
                              value={draft.gstRate || "18"}
                              onChange={(e) => patchDraft({ gstRate: e.target.value })}
                              className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono font-bold"
                            >
                              <option value="0">0% (Exempt/Nil)</option>
                              <option value="0.25">0.25%</option>
                              <option value="3">3%</option>
                              <option value="5">5%</option>
                              <option value="12">12%</option>
                              <option value="18">18%</option>
                              <option value="28">28%</option>
                              <option value="40">40%</option>
                            </select>
                          </div>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 items-center">
                          <div>
                            <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                              {isSales ? "Sales Ledger" : "Purchase Ledger"}
                            </label>
                            <select
                              value={draft.salesLedgerId || resolvedMainLedgerId}
                              onChange={(e) => patchDraft({ salesLedgerId: e.target.value })}
                              className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5"
                            >
                              {primaryGroupAccounts.map((a) => (
                                <option key={a.id} value={a.id}>{a.name}</option>
                              ))}
                            </select>
                          </div>
                          <div>
                            <label className="block text-[10px] font-bold text-slate-600 mb-0.5">Cess %</label>
                            <input
                              type="number"
                              min={0}
                              step="0.5"
                              value={draft.cessRate}
                              onChange={(e) => patchDraft({ cessRate: e.target.value })}
                              className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 font-mono"
                            />
                          </div>
                          <div className="flex flex-wrap gap-3 pt-3">
                            <label className="inline-flex items-center gap-1.5 font-semibold text-slate-800 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(draft.isRcm)}
                                onChange={(e) => patchDraft({ isRcm: e.target.checked })}
                                className="accent-[#4c3cce]"
                              />
                              RCM
                            </label>
                            <label className="inline-flex items-center gap-1.5 font-semibold text-slate-800 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={Boolean(draft.useCustomTaxable)}
                                onChange={(e) => patchDraft({ useCustomTaxable: e.target.checked })}
                                className="accent-[#4c3cce]"
                              />
                              Override Taxable
                            </label>
                          </div>
                        </div>
                        {draft.useCustomTaxable && (
                          <input
                            type="number"
                            step="0.01"
                            value={draft.customTaxableValue}
                            onChange={(e) => patchDraft({ customTaxableValue: e.target.value })}
                            placeholder="Custom GST Taxable Value (₹ INR — Sec 15 / BOE)"
                            className="w-full rounded-lg border border-indigo-300 bg-white px-2.5 py-1.5 font-mono"
                          />
                        )}
                      </div>

                      {/* Multi-line Item Description */}
                      <div>
                        <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                          Multi-Line Item Description (Optional — Enter for new line)
                        </label>
                        <textarea
                          rows={3}
                          value={draft.extraDescription || ""}
                          onChange={(e) =>
                            patchDraft({
                              extraDescription: e.target.value,
                              showExtraDesc: Boolean(e.target.value.trim()),
                            })
                          }
                          placeholder={"Specs, batch/serial no., size, color, warranty...\nPress Enter to add multiple lines."}
                          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                        />
                      </div>
                    </div>

                    {/* RIGHT: Persistent Live Searchable Stock Master Item List */}
                    <div className="lg:col-span-5 flex flex-col rounded-xl border border-slate-300 bg-slate-50 overflow-hidden max-h-[68vh]">
                      <div className="p-2.5 bg-slate-900 text-white space-y-1.5 shrink-0">
                        <div className="flex items-center justify-between text-[11px] font-bold">
                          <span>Stock Master Items ({dedupedInventoryItems.length})</span>
                          <span className="font-mono text-[9.5px] text-emerald-300">Click to Select • Edit</span>
                        </div>
                        <input
                          value={itemPickerFilter}
                          onChange={(e) => setItemPickerFilter(e.target.value)}
                          placeholder="Search by Name, HSN, Rate, SKU, Description..."
                          className="w-full rounded-lg border border-slate-700 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none"
                        />
                      </div>
                      <div className="flex-1 overflow-y-auto divide-y divide-slate-200 bg-white">
                        {liveMatches.map((it) => {
                          const isSelected = matchedMaster?.id === it.id;
                          const lr = itemLastRateMap.get(it.name.trim().toLowerCase());
                          return (
                            <div
                              key={it.id}
                              className={`px-3 py-2 flex items-start justify-between gap-2 transition ${
                                isSelected ? "bg-indigo-50 border-l-4 border-[#4c3cce]" : "hover:bg-slate-50"
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => applyMasterToDraft(it)}
                                className="flex-1 text-left min-w-0 space-y-0.5"
                              >
                                <div className="text-[11.5px] font-bold text-slate-900 truncate">{it.name}</div>
                                <div className="flex flex-wrap gap-x-2 gap-y-0.5 text-[10px] font-mono text-slate-600">
                                  <span>HSN: {it.hsn_code || "—"}</span>
                                  <span>GST: {Number(it.gst_rate || 0)}%</span>
                                  <span className="font-semibold text-indigo-800">
                                    Stock: {Number(it.qty_on_hand || 0).toLocaleString("en-IN")} {it.unit || "PCS"}
                                    {getItemAltUnitLabel(it) ? ` (Alt: ${getItemAltUnitLabel(it)})` : ""}
                                  </span>
                                </div>
                                <div className="flex flex-wrap gap-x-2 text-[9.5px] font-mono text-slate-700">
                                  <span className="font-bold text-emerald-700">
                                    Avg Cost: ₹{Number(it.avg_cost || 0).toLocaleString("en-IN")}
                                  </span>
                                  <span>Purch: {lr?.lastPurch ? `₹${lr.lastPurch.toLocaleString("en-IN")}` : "—"}</span>
                                  <span>Sale: {lr?.lastSale ? `₹${lr.lastSale.toLocaleString("en-IN")}` : "—"}</span>
                                </div>
                                {it.description && (
                                  <div className="text-[9.5px] text-slate-500 line-clamp-1">{it.description}</div>
                                )}
                              </button>
                              <div className="shrink-0 flex flex-col gap-1">
                                <button
                                  type="button"
                                  onClick={() => setItemHistoryModalName(it.name)}
                                  className="rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[9.5px] font-bold text-emerald-800 hover:bg-emerald-100"
                                  title="Shortcut: Alt+H — View 3-line Cost, Purchase & Selling Price History"
                                >
                                  Alt+H
                                </button>
                                <button
                                  type="button"
                                  onClick={() => openEditStockItemModal(it)}
                                  className="rounded border border-slate-300 bg-white px-2 py-0.5 text-[10px] font-bold text-slate-700 hover:bg-indigo-50 hover:text-[#4c3cce]"
                                  title="Edit item name, HSN, GST, unit, rate or description"
                                >
                                  Edit
                                </button>
                              </div>
                            </div>
                          );
                        })}
                        {liveMatches.length === 0 && (
                          <div className="p-5 text-center space-y-2 text-xs text-slate-500">
                            <div>No created Stock Item matching &quot;{liveQuery}&quot;.</div>
                            <button
                              type="button"
                              onClick={() => openCreateStockItemModal(draft)}
                              className="rounded-lg bg-[#4c3cce] px-3 py-1.5 text-[11px] font-bold text-white"
                            >
                              + Create &quot;{liveQuery}&quot; in Stock Master
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()}

              {canvasModal === "CHARGES" && (
                <div className="space-y-3">
                  <div className="flex items-center justify-between">
                    <span className="font-bold text-slate-800">Additional Charges &amp; Discounts</span>
                    <button
                      type="button"
                      onClick={() =>
                        setAdditionalLedgers((prev) => [
                          ...prev,
                          {
                            id: `add_${Date.now()}`,
                            accountId: accounts[0]?.id || "",
                            label: "Freight / Packing",
                            kind: "CHARGE",
                            amount: "",
                            isTaxable: isGstActive,
                            gstRate: "18",
                            useCustomTaxable: false,
                            customTaxableValue: "",
                          },
                        ])
                      }
                      className="inline-flex items-center gap-1 rounded bg-indigo-50 border border-indigo-300 px-2.5 py-1 text-[11px] font-bold text-[#4c3cce]"
                    >
                      <Plus className="h-3 w-3" /> Add Row
                    </button>
                  </div>
                  {additionalLedgers.map((al) => (
                    <div key={al.id} className="grid grid-cols-12 gap-1.5 items-center">
                      <input
                        value={al.label}
                        onChange={(e) => setAdditionalLedgers((prev) => prev.map((x) => (x.id === al.id ? { ...x, label: e.target.value } : x)))}
                        placeholder="Charge name"
                        className="col-span-5 rounded border border-slate-300 px-2 py-1"
                      />
                      <select
                        value={al.kind}
                        onChange={(e) => setAdditionalLedgers((prev) => prev.map((x) => (x.id === al.id ? { ...x, kind: e.target.value as "CHARGE" | "DISCOUNT" } : x)))}
                        className="col-span-3 rounded border border-slate-300 px-1.5 py-1"
                      >
                        <option value="CHARGE">+ Charge</option>
                        <option value="DISCOUNT">- Discount</option>
                      </select>
                      <input
                        type="number"
                        value={al.amount}
                        onChange={(e) => setAdditionalLedgers((prev) => prev.map((x) => (x.id === al.id ? { ...x, amount: e.target.value } : x)))}
                        placeholder="₹"
                        className="col-span-3 rounded border border-slate-300 px-2 py-1 font-mono"
                      />
                      <button
                        type="button"
                        onClick={() => setAdditionalLedgers((prev) => prev.filter((x) => x.id !== al.id))}
                        className="col-span-1 text-rose-500 hover:text-rose-700"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                  <div className="grid grid-cols-2 gap-2.5 pt-2 border-t border-slate-200">
                    <div>
                      <label className="block text-[10.5px] font-bold text-slate-600 mb-0.5">TDS %</label>
                      <input
                        type="number"
                        value={tdsRate}
                        onChange={(e) => setTdsRate(e.target.value)}
                        className="w-full rounded border border-slate-300 px-2.5 py-1.5 font-mono"
                      />
                    </div>
                    <label className="flex items-center gap-2 pt-4 font-semibold text-slate-700">
                      <input
                        type="checkbox"
                        checked={autoRoundOff}
                        onChange={(e) => setAutoRoundOff(e.target.checked)}
                      />
                      Auto Round Off
                    </label>
                  </div>
                </div>
              )}

              {canvasModal === "FOOTER" && (
                <div className="space-y-3">
                  {/* Quick Rule 46 Seller Reg. Office Address & Bank Details */}
                  <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-3 space-y-2">
                    <div className="text-[10.5px] font-extrabold uppercase tracking-wider text-indigo-950">
                      Rule 46 Mandatory: Seller Reg. Office Address &amp; Bank Details (Saved to Company)
                    </div>
                    <textarea
                      rows={2}
                      value={inlineSellerAddress}
                      onChange={(e) => setInlineSellerAddress(e.target.value)}
                      placeholder="Registered Office Address (printed under Company Name)..."
                      className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                    />
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        value={inlineBankHolder}
                        onChange={(e) => setInlineBankHolder(e.target.value)}
                        placeholder="Account Holder Name"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      />
                      <input
                        value={inlineBankName}
                        onChange={(e) => setInlineBankName(e.target.value)}
                        placeholder="Bank Name (e.g. HDFC Bank)"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      />
                      <input
                        value={inlineBankAcc}
                        onChange={(e) => setInlineBankAcc(e.target.value)}
                        placeholder="Account Number"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono"
                      />
                      <input
                        value={inlineBankIfsc}
                        onChange={(e) => setInlineBankIfsc(e.target.value.toUpperCase())}
                        placeholder="IFSC Code"
                        className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono uppercase"
                      />
                      <input
                        value={inlineBankBranch}
                        onChange={(e) => setInlineBankBranch(e.target.value)}
                        placeholder="Branch Name (Optional)"
                        className="sm:col-span-2 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                      />
                    </div>
                  </div>
                  <div>
                    <label className="block text-[10.5px] font-bold text-slate-600 mb-0.5">Narration / Multi-Line Description</label>
                    <textarea
                      rows={3}
                      value={narration}
                      onChange={(e) => setNarration(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                    />
                  </div>
                  <div>
                    <label className="block text-[10.5px] font-bold text-slate-600 mb-0.5">Terms &amp; Conditions</label>
                    <textarea
                      rows={3}
                      value={termsText}
                      onChange={(e) => setTermsText(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5"
                    />
                  </div>
                  <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-200">
                    <button
                      type="button"
                      onClick={() => {
                        setCanvasModal("NONE");
                        setShowFormatSigModal(true);
                      }}
                      className="rounded-lg border border-indigo-300 bg-indigo-50 px-3 py-1.5 font-bold text-[#4c3cce]"
                    >
                      Customize Bank / Logo / Design / Signature
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCanvasModal("NONE");
                        setShowEwayPopup(true);
                      }}
                      className="rounded-lg border border-amber-400 bg-amber-50 px-3 py-1.5 font-bold text-amber-950"
                    >
                      Open E-Way Part-A/B Popup
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setCanvasModal("NONE");
                        setShowPackingModal(true);
                      }}
                      className="rounded-lg border border-emerald-400 bg-emerald-50 px-3 py-1.5 font-bold text-emerald-900"
                    >
                      {packingList.enabled ? "Edit Packing List" : "Packing List (Off)"}
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-2 shrink-0">
              <div className="text-[10.5px] text-slate-500">
                {canvasModal === "ITEM" ? "Cancel (X) keeps invoice unchanged — only created items can be added." : ""}
              </div>
              <div className="flex items-center gap-2">
                {canvasModal === "ITEM" && (
                  <button
                    type="button"
                    onClick={() => {
                      setCanvasItemDraft(null);
                      setCanvasItemError(null);
                      setCanvasModal("NONE");
                    }}
                    className="rounded-lg border border-slate-300 bg-white px-4 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-100"
                  >
                    Cancel
                  </button>
                )}
                <button
                  type="button"
                  onClick={async () => {
                    if (canvasModal === "ITEM" && canvasItemDraft) {
                      const cleanName = canvasItemDraft.description.trim();
                      if (!cleanName) {
                        setCanvasItemError("Select a created Stock Item from the right list first.");
                        return;
                      }
                      const existsInMaster = dedupedInventoryItems.some(
                        (it) => it.name.trim().toLowerCase() === cleanName.toLowerCase()
                      );
                      if (!existsInMaster) {
                        setCanvasItemError(
                          `"${cleanName}" is not created in Stock Master yet. Pick from the right list or click "+ Create New Item" first.`
                        );
                        return;
                      }
                      const syncedRow: InvoiceItemRow = {
                        ...canvasItemDraft,
                        godowns: (canvasItemDraft.godowns || []).length > 0
                          ? canvasItemDraft.godowns.map((g, gi) =>
                              gi === 0
                                ? { ...g, godown: canvasItemDraft.godown || g.godown, qty: canvasItemDraft.qty, rate: canvasItemDraft.rate, unit: canvasItemDraft.unit }
                                : g
                            )
                          : [{ id: `gd_${canvasItemDraft.id}`, godown: canvasItemDraft.godown || "Main Location", qty: canvasItemDraft.qty, rate: canvasItemDraft.rate, unit: canvasItemDraft.unit }],
                      };
                      setRows((prev) => {
                        if (canvasItemIsNew) {
                          const kept = prev.filter((r) => !isBlankItemRow(r));
                          return [...kept, syncedRow];
                        }
                        return prev.map((r, i) => (i === canvasItemIdx || r.id === syncedRow.id ? syncedRow : r));
                      });
                      setCanvasItemDraft(null);
                      setCanvasItemError(null);
                      setCanvasModal("NONE");
                      return;
                    }
                    if (canvasModal === "FOOTER" && currentEntity) {
                      const prevDesign = features.invoiceFormatConfig ?? {};
                      const bankChanged =
                        inlineBankName !== (prevDesign.bankName || "") ||
                        inlineBankHolder !== (prevDesign.bankHolderName || currentEntity.name || "") ||
                        inlineBankAcc !== (prevDesign.bankAccountNo || "") ||
                        inlineBankIfsc !== (prevDesign.bankIfsc || "") ||
                        inlineBankBranch !== (prevDesign.bankBranch || "");
                      const addrChanged = inlineSellerAddress.trim() !== (currentEntity.address || "").trim();
                      if (bankChanged || addrChanged) {
                        try {
                          await fetch("/api/accounting/entities", {
                            method: "PATCH",
                            headers: { "Content-Type": "application/json" },
                            body: JSON.stringify({
                              tenantId,
                              entityId: currentEntity.id,
                              ...(addrChanged ? { address: inlineSellerAddress.trim() } : {}),
                              ...(bankChanged
                                ? {
                                    featureFlags: {
                                      invoiceFormatConfig: {
                                        ...prevDesign,
                                        bankHolderName: inlineBankHolder.trim(),
                                        bankName: inlineBankName.trim(),
                                        bankAccountNo: inlineBankAcc.trim(),
                                        bankIfsc: inlineBankIfsc.trim().toUpperCase(),
                                        bankBranch: inlineBankBranch.trim(),
                                      },
                                    },
                                  }
                                : {}),
                            }),
                          });
                          await onReloadWorkspace();
                          onStatus("Updated Seller Reg. Office Address / Bank Details for Rule 46 ✓");
                        } catch {
                          // silent — keep UI responsive
                        }
                      }
                    }
                    setPopupPartySearchOpen(false);
                    setCanvasModal("NONE");
                  }}
                  className="rounded-lg bg-[#4c3cce] px-5 py-1.5 text-xs font-bold text-white hover:bg-[#3f31b8]"
                >
                  {canvasModal === "ITEM"
                    ? canvasItemIsNew
                      ? "Add Item to Invoice"
                      : "Save Item Changes"
                    : "Done — Update Invoice"}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <PackingListModal
        open={showPackingModal}
        onClose={() => setShowPackingModal(false)}
        value={packingList}
        onChange={setPackingList}
        invoiceRows={rows.map((r) => ({
          id: r.id,
          label: r.description,
          qty: r.qty,
          unit: r.unit,
        }))}
        invoiceNumber={savedInvoice?.voucher_number || alteringVoucher?.voucher_number || customVoucherNo}
        partyName={partyName}
        companyName={currentEntity?.name}
        onApplyQtyToRow={(rowId, totalQty, baseUnit) => {
          if (canvasItemDraft && canvasItemDraft.id === rowId) {
            setCanvasItemDraft((prev) =>
              prev
                ? {
                    ...prev,
                    qty: String(totalQty),
                    unit: baseUnit.toLowerCase(),
                    godowns: (prev.godowns || []).map((g, gi) =>
                      gi === 0 ? { ...g, qty: String(totalQty), unit: baseUnit.toLowerCase() } : g
                    ),
                  }
                : prev
            );
          }
          setRows((prev) =>
            prev.map((r) =>
              r.id === rowId
                ? {
                    ...r,
                    qty: String(totalQty),
                    unit: baseUnit.toLowerCase(),
                    godowns: (r.godowns || []).map((g, gi) =>
                      gi === 0 ? { ...g, qty: String(totalQty), unit: baseUnit.toLowerCase() } : g
                    ),
                  }
                : r
            )
          );
          onStatus(`Applied ${totalQty.toLocaleString("en-IN")} ${baseUnit} from Packing List to item.`);
        }}
      />
    </div>
  );
}
