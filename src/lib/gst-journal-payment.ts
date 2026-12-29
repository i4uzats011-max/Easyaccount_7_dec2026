import {
  getDutyEligibleLedgers,
  pickBestTaxLedgerId,
  type TaxLedgerLike,
} from "./tax-ledger-selector";
import {
  extractPanFromGstin,
  GST_STATE_CODES,
  getGstStateName,
  verifyGstinChecksum,
} from "./gstin-utils";

export type GstEntryMode = "JOURNAL" | "PAYMENT";
export type GstSupplyMode = "INTRA" | "INTER" | "IMPORT";
export type GstPostingShape = "TAXABLE_PLUS_GST" | "GST_ONLY";
export type PartyGstRegistrationType =
  | "Regular"
  | "Composition"
  | "SEZ"
  | "Unregistered"
  | "Consumer"
  | "Overseas";
export type GstBillAllocType = "NONE" | "New Ref" | "Agst Ref" | "Advance" | "On Account";

export const PARTY_GST_REG_OPTIONS: Array<{
  id: PartyGstRegistrationType;
  label: string;
  requiresGstin: boolean;
}> = [
  { id: "Regular", label: "GST Registered (Regular)", requiresGstin: true },
  { id: "Composition", label: "Composition Dealer", requiresGstin: true },
  { id: "SEZ", label: "SEZ Unit / Developer", requiresGstin: true },
  { id: "Unregistered", label: "Unregistered Party", requiresGstin: false },
  { id: "Consumer", label: "Consumer (B2C)", requiresGstin: false },
  { id: "Overseas", label: "Overseas (Foreign)", requiresGstin: false },
];

export interface PartyConfigLike {
  id?: string | null;
  name?: string | null;
  party_code?: string | null;
  tally_original_name?: string | null;
  party_type?: string | null;
  gstin?: string | null;
  gst_registration_type?: string | null;
  pan?: string | null;
  state?: string | null;
  address?: string | null;
  pincode?: string | null;
  country_of_residence?: string | null;
  phone?: string | null;
  email?: string | null;
  payment_terms_days?: number | null;
}

export interface ComputedBillAllocation {
  accountId: string | null;
  partyName: string;
  billName: string;
  billType: "New Ref" | "Agst Ref" | "Advance" | "On Account";
  billDate: string;
  dueDate: string;
  amount: number;
  drCr: "DR" | "CR";
}

export type GstJournalNature =
  | "ITC_CLAIM"
  | "PURCHASE_TAX_INVOICE"
  | "SALES_TAX_INVOICE"
  | "ITC_REVERSAL"
  | "RCM_LIABILITY"
  | "OUTPUT_GST_ADJ"
  | "GSTR2B_RECLASS"
  | "IMPORT_IGST_ADJ"
  | "TDS_GST_SERVICE";

export type GstPaymentNature =
  | "GST_EXPENSE_PAYMENT"
  | "BANK_CHARGES_PAYMENT"
  | "PURCHASE_TAX_INVOICE_PAY"
  | "SALES_TAX_INVOICE_PAY"
  | "GST_ADVANCE_PAYMENT"
  | "GST_CHALLAN_PAYMENT"
  | "RCM_TAX_PAYMENT"
  | "IMPORT_DUTY_PAYMENT";

export type GstNature = GstJournalNature | GstPaymentNature;

export interface GstNatureSpec {
  id: GstNature;
  label: string;
  shortLabel: string;
  defaultSupply: GstSupplyMode;
  defaultShape: GstPostingShape;
  isOutput: boolean;
  isRcm: boolean;
  isImport: boolean;
  description: string;
  returnSection: string;
  primaryLabel: string;
  offsetLabel: string;
}

export const GST_NATURE_OPTIONS: Record<GstEntryMode, GstNatureSpec[]> = {
  JOURNAL: [
    {
      id: "PURCHASE_TAX_INVOICE",
      label: "Tax Invoice — Purchase / Vendor Bill (JV)",
      shortLabel: "Purchase Tax Inv",
      defaultSupply: "INTRA",
      defaultShape: "TAXABLE_PLUS_GST",
      isOutput: false,
      isRcm: false,
      isImport: false,
      description: "Pass Purchase Tax Invoice in JV: Dr Purchase/Expense + Dr Input GST, Cr Party",
      returnSection: "GSTR2B_B2B",
      primaryLabel: "Purchase / Expense Ledger (Dr)",
      offsetLabel: "Supplier / Vendor Party Ledger (Cr)",
    },
    {
      id: "SALES_TAX_INVOICE",
      label: "Tax Invoice — Sales / Customer Bill (JV)",
      shortLabel: "Sales Tax Inv",
      defaultSupply: "INTRA",
      defaultShape: "TAXABLE_PLUS_GST",
      isOutput: true,
      isRcm: false,
      isImport: false,
      description: "Pass Sales Tax Invoice in JV: Dr Customer/Party, Cr Sales/Income + Cr Output GST",
      returnSection: "GSTR1_B2B",
      primaryLabel: "Sales / Income Ledger (Cr)",
      offsetLabel: "Customer / Receivable Ledger (Dr)",
    },
    {
      id: "ITC_CLAIM",
      label: "ITC Claim / Service Bill Adjustment",
      shortLabel: "ITC Claim JV",
      defaultSupply: "INTRA",
      defaultShape: "TAXABLE_PLUS_GST",
      isOutput: false,
      isRcm: false,
      isImport: false,
      description: "Dr Expense/Asset + Dr Input GST, Cr Party / Offset Ledger",
      returnSection: "GSTR3B_4A5",
      primaryLabel: "Expense / Service / Asset Ledger (Dr)",
      offsetLabel: "Party / Vendor Offset Ledger (Cr)",
    },
    {
      id: "TDS_GST_SERVICE",
      label: "Service Bill JV (HSN/SAC + GST)",
      shortLabel: "Service Bill JV",
      defaultSupply: "INTRA",
      defaultShape: "TAXABLE_PLUS_GST",
      isOutput: false,
      isRcm: false,
      isImport: false,
      description: "Zero-stock Service Journal with SAC/HSN, Taxable Value & Input GST",
      returnSection: "GSTR3B_4A5",
      primaryLabel: "Service Expense Ledger (Dr)",
      offsetLabel: "Service Vendor Ledger (Cr)",
    },
    {
      id: "ITC_REVERSAL",
      label: "ITC Reversal (Rule 42/43 / Sec 17(5))",
      shortLabel: "ITC Reversal",
      defaultSupply: "INTRA",
      defaultShape: "GST_ONLY",
      isOutput: false,
      isRcm: false,
      isImport: false,
      description: "Dr Expense / Reversal Ledger, Cr Input GST Credit Ledger",
      returnSection: "GSTR3B_4B",
      primaryLabel: "ITC Reversal / Expense Ledger (Dr)",
      offsetLabel: "Optional Party / Reference Ledger",
    },
    {
      id: "RCM_LIABILITY",
      label: "RCM Liability & ITC Credit (Sec 9(3)/9(4))",
      shortLabel: "RCM JV",
      defaultSupply: "INTRA",
      defaultShape: "TAXABLE_PLUS_GST",
      isOutput: false,
      isRcm: true,
      isImport: false,
      description: "Dr Expense + Dr Input GST (RCM), Cr Party + Cr RCM Output Liability",
      returnSection: "GSTR3B_31D",
      primaryLabel: "Expense / GTA / Legal Ledger (Dr)",
      offsetLabel: "Party / Creditor Ledger (Cr Taxable)",
    },
    {
      id: "OUTPUT_GST_ADJ",
      label: "Output GST Adjustment / Liability",
      shortLabel: "Output GST JV",
      defaultSupply: "INTRA",
      defaultShape: "TAXABLE_PLUS_GST",
      isOutput: true,
      isRcm: false,
      isImport: false,
      description: "Dr Party / Receivable, Cr Income / Adjustment + Cr Output GST",
      returnSection: "GSTR1_B2B",
      primaryLabel: "Income / Adjustment Ledger (Cr)",
      offsetLabel: "Party / Receivable Ledger (Dr)",
    },
    {
      id: "GSTR2B_RECLASS",
      label: "GSTR-2B / 3B Ledger Reclassification",
      shortLabel: "2B/3B Reclass",
      defaultSupply: "INTER",
      defaultShape: "GST_ONLY",
      isOutput: false,
      isRcm: false,
      isImport: false,
      description: "Move GST balance from one GST ledger to another (Dr To-Ledger, Cr From-Ledger)",
      returnSection: "GSTR2B_RECON",
      primaryLabel: "Transfer TO GST Ledger (Dr)",
      offsetLabel: "Transfer FROM GST Ledger (Cr)",
    },
    {
      id: "IMPORT_IGST_ADJ",
      label: "Import BOE IGST Adjustment (IMPG - 100% IGST)",
      shortLabel: "Import BOE JV",
      defaultSupply: "IMPORT",
      defaultShape: "GST_ONLY",
      isOutput: false,
      isRcm: false,
      isImport: true,
      description: "Customs Bill of Entry adjustment — 100% IGST only (never CGST/SGST)",
      returnSection: "IMPG",
      primaryLabel: "Import / Assessable / Expense Ledger (Dr)",
      offsetLabel: "Duty Payable / Customs / Party Ledger (Cr)",
    },
  ],
  PAYMENT: [
    {
      id: "PURCHASE_TAX_INVOICE_PAY",
      label: "Tax Invoice — Purchase Bill Payment (Input GST)",
      shortLabel: "Purchase Tax Inv",
      defaultSupply: "INTRA",
      defaultShape: "TAXABLE_PLUS_GST",
      isOutput: false,
      isRcm: false,
      isImport: false,
      description: "Book & pay Purchase Tax Invoice: Dr Purchase/Expense + Dr Input GST, Cr Bank/Cash",
      returnSection: "GSTR2B_B2B",
      primaryLabel: "Purchase / Expense Ledger (Dr)",
      offsetLabel: "Bank / Cash Ledger (Cr)",
    },
    {
      id: "SALES_TAX_INVOICE_PAY",
      label: "Tax Invoice — Sales Bill Entry (Output GST)",
      shortLabel: "Sales Tax Inv",
      defaultSupply: "INTRA",
      defaultShape: "TAXABLE_PLUS_GST",
      isOutput: true,
      isRcm: false,
      isImport: false,
      description: "Pass Sales Tax Invoice with Bank/Cash: Dr Bank/Cash/Party, Cr Sales/Income + Cr Output GST",
      returnSection: "GSTR1_B2B",
      primaryLabel: "Sales / Income Ledger (Cr)",
      offsetLabel: "Bank / Cash / Customer Ledger (Dr)",
    },
    {
      id: "BANK_CHARGES_PAYMENT",
      label: "Bank Charges Payment (SAC 997159 + Input GST)",
      shortLabel: "Bank Charges",
      defaultSupply: "INTRA",
      defaultShape: "TAXABLE_PLUS_GST",
      isOutput: false,
      isRcm: false,
      isImport: false,
      description: "Dr Bank Charges (Transactional / Fee) + Dr Input GST on Taxable portion, Cr Bank A/c",
      returnSection: "GSTR3B_4A5",
      primaryLabel: "Bank Charges Expense Ledger (Dr)",
      offsetLabel: "Bank Account Ledger (Cr)",
    },
    {
      id: "GST_EXPENSE_PAYMENT",
      label: "Direct GST Expense / Vendor Payment",
      shortLabel: "GST Expense Pay",
      defaultSupply: "INTRA",
      defaultShape: "TAXABLE_PLUS_GST",
      isOutput: false,
      isRcm: false,
      isImport: false,
      description: "Dr Expense/Asset + Dr Input GST, Cr Bank / Cash Ledger",
      returnSection: "GSTR3B_4A5",
      primaryLabel: "Expense / Service Ledger (Dr)",
      offsetLabel: "Bank / Cash Ledger (Cr)",
    },
    {
      id: "GST_ADVANCE_PAYMENT",
      label: "GST Advance Payment",
      shortLabel: "GST Advance Pay",
      defaultSupply: "INTRA",
      defaultShape: "TAXABLE_PLUS_GST",
      isOutput: false,
      isRcm: false,
      isImport: false,
      description: "Dr Party Advance + Dr Input GST, Cr Bank / Cash Ledger",
      returnSection: "GSTR3B_4A5",
      primaryLabel: "Vendor / Advance Ledger (Dr)",
      offsetLabel: "Bank / Cash Ledger (Cr)",
    },
    {
      id: "GST_CHALLAN_PAYMENT",
      label: "GST Cash Challan / Tax Payment (PMT-06)",
      shortLabel: "GST Challan",
      defaultSupply: "INTRA",
      defaultShape: "GST_ONLY",
      isOutput: true,
      isRcm: false,
      isImport: false,
      description: "Dr Output/Payable GST Head(s), Cr Bank / Cash Ledger",
      returnSection: "PMT_06",
      primaryLabel: "GST Cash / Payable Ledger (Fallback Dr)",
      offsetLabel: "Bank / Cash Ledger (Cr)",
    },
    {
      id: "RCM_TAX_PAYMENT",
      label: "RCM GST Payment",
      shortLabel: "RCM Tax Pay",
      defaultSupply: "INTRA",
      defaultShape: "GST_ONLY",
      isOutput: false,
      isRcm: true,
      isImport: false,
      description: "Dr RCM Liability / Tax Ledger(s), Cr Bank / Cash Ledger",
      returnSection: "GSTR3B_31D",
      primaryLabel: "RCM Liability / Payable Ledger (Fallback Dr)",
      offsetLabel: "Bank / Cash Ledger (Cr)",
    },
    {
      id: "IMPORT_DUTY_PAYMENT",
      label: "Import BOE IGST / Duty Payment (ICEGATE - IMPG)",
      shortLabel: "Import Duty Pay",
      defaultSupply: "IMPORT",
      defaultShape: "GST_ONLY",
      isOutput: false,
      isRcm: false,
      isImport: true,
      description: "Customs IGST (100% IGST only) + optional BCD/SWS paid via Bank / ICEGATE",
      returnSection: "IMPG",
      primaryLabel: "Import / Assessable / Duty Ledger (Dr)",
      offsetLabel: "Bank / Cash Ledger (Cr)",
    },
  ],
};

export interface GstEntryConfig {
  mode: GstEntryMode;
  nature: GstNature;
  supplyMode: GstSupplyMode;
  postingShape: GstPostingShape;
  isImport: boolean;
  isRcm: boolean;
  isEligibleForItc: boolean;
  partyId: string;
  partyLedgerId: string;
  partyName: string;
  gstRegistrationType: PartyGstRegistrationType;
  partyGstin: string;
  partyPan: string;
  partyState: string;
  partyAddress: string;
  partyPincode: string;
  partyPhone: string;
  partyEmail: string;
  countryOfResidence: string;
  paymentTermsDays: string;
  billAllocType: GstBillAllocType;
  billRefName: string;
  placeOfSupply: string;
  referenceNo: string;
  referenceDate: string;
  poOrderNo?: string;
  effectiveDate?: string;
  vehicleNo?: string;
  lrNo?: string;
  partyBillDetails?: string;
  showOtherDetailsOnPrint?: boolean;
  billOfEntryNo: string;
  billOfEntryDate: string;
  portCode: string;
  assessableValue: string;
  bcdAmount: string;
  swsAmount: string;
  hsnSac: string;
  transactionalValue?: string;
  taxableValue: string;
  nonTaxableDiffLedgerId?: string;
  gstRate: string;
  cessAmount: string;
  primaryLedgerId: string;
  offsetLedgerId: string;
  cgstLedgerId: string;
  sgstLedgerId: string;
  igstLedgerId: string;
  rcmLiabilityLedgerId: string;
  bcdLedgerId: string;
  swsLedgerId: string;
  narration: string;
}

export interface ComputedGstLine {
  accountId: string;
  side: "Dr" | "Cr";
  debit: number;
  credit: number;
  hsnCode: string;
  gstRate: number;
  isRcm: boolean;
  itemDescription: string;
  description: string;
  isPartyLedger?: boolean;
}

export interface GstComputedEntry {
  spec: GstNatureSpec;
  effectiveSupplyMode: GstSupplyMode;
  isImport: boolean;
  isRcm: boolean;
  transactionalAmount: number;
  taxableAmount: number;
  nonTaxableDiff: number;
  hasValueSplit: boolean;
  assessableValue: number;
  gstRate: number;
  cgstAmount: number;
  sgstAmount: number;
  igstAmount: number;
  cessAmount: number;
  bcdAmount: number;
  swsAmount: number;
  gstAmount: number;
  totalDebit: number;
  totalCredit: number;
  balanced: boolean;
  voucherSubType: string;
  gstReturnSection: string;
  autoNarration: string;
  partyPan: string;
  detectedStateName: string;
  gstRegistrationType: PartyGstRegistrationType;
  countryOfResidence: string;
  partyLedgerId: string;
  paymentTermsDays: number;
  billAllocations: ComputedBillAllocation[];
  lines: ComputedGstLine[];
  warnings: string[];
}

export function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function isGstinApplicableForRegType(regType: PartyGstRegistrationType): boolean {
  return regType === "Regular" || regType === "Composition" || regType === "SEZ";
}

export function normalizePartyRegType(
  raw?: string | null,
  gstin?: string | null,
  countryOfResidence?: string | null
): PartyGstRegistrationType {
  const s = (raw || "").trim().toLowerCase();
  if (s === "regular") return "Regular";
  if (s === "composition") return "Composition";
  if (s === "sez" || s.includes("sez")) return "SEZ";
  if (s === "consumer") return "Consumer";
  if (s === "overseas" || s.includes("export") || s.includes("foreign")) return "Overseas";
  if (s === "unregistered") return "Unregistered";
  if ((gstin || "").trim().length >= 12) return "Regular";
  const country = (countryOfResidence || "India").trim().toLowerCase();
  if (country && country !== "india") return "Overseas";
  return "Unregistered";
}

export function findStateCodeByName(stateName?: string | null): string {
  const clean = (stateName || "").trim().toLowerCase().replace(/[^a-z]/g, "");
  if (!clean) return "";
  const hit = GST_STATE_CODES.find(
    (s) => s.name.toLowerCase().replace(/[^a-z]/g, "") === clean
  );
  if (hit) return hit.code;
  const partial = GST_STATE_CODES.find((s) =>
    s.name.toLowerCase().replace(/[^a-z]/g, "").includes(clean)
  );
  return partial?.code ?? "";
}

function cleanMatchToken(raw?: string | null): string {
  return (raw || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function getPartyLedgerSlot(
  mode: GstEntryMode,
  nature: GstNature
): "offset" | "primary" | "none" {
  if (nature === "GSTR2B_RECLASS" || nature === "GST_CHALLAN_PAYMENT" || nature === "RCM_TAX_PAYMENT") {
    return "none";
  }
  if (nature === "GST_ADVANCE_PAYMENT") return "primary";
  if (mode === "PAYMENT") return "none";
  return "offset";
}

export function matchPartyLedgerAccountId(
  accounts: Array<TaxLedgerLike & { tally_original_name?: string | null }>,
  partyName: string,
  opts?: {
    partyCode?: string | null;
    tallyOriginalName?: string | null;
    preferredRole?: "CREDITOR" | "DEBTOR" | "ANY";
  }
): string {
  const needles = [partyName, opts?.tallyOriginalName || "", opts?.partyCode || ""]
    .map((x) => cleanMatchToken(x))
    .filter((x) => x.length >= 2);
  if (needles.length === 0) return "";

  const isExcluded = (a: TaxLedgerLike) =>
    /\b(?:cgst|sgst|igst|utgst|gst\s*pay|tds\s*pay|tcs\s*pay|duty\s*payable|round\s*off)\b/i.test(a.name || "");

  const scoreAcc = (a: TaxLedgerLike & { tally_original_name?: string | null }): number => {
    if (isExcluded(a)) return -1;
    const n1 = cleanMatchToken(a.name);
    const n2 = cleanMatchToken(a.tally_original_name);
    let score = 0;
    for (const needle of needles) {
      if ((n1 && n1 === needle) || (n2 && n2 === needle)) score = Math.max(score, 100);
      else if ((n1 && n1.startsWith(needle)) || (n2 && n2.startsWith(needle))) score = Math.max(score, 70);
      else if (needle.length >= 4 && ((n1 && n1.includes(needle)) || (n2 && n2.includes(needle)))) {
        score = Math.max(score, 45);
      }
    }
    if (score === 0) return -1;
    const sub = (a.sub_group || "").toLowerCase();
    const role = opts?.preferredRole ?? "ANY";
    if (role === "CREDITOR") {
      if (sub.includes("creditor")) score += 20;
      else if (a.account_group === "LIABILITY") score += 10;
    } else if (role === "DEBTOR") {
      if (sub.includes("debtor")) score += 20;
      else if (a.account_group === "ASSET") score += 10;
    } else if (a.account_group === "LIABILITY" || a.account_group === "ASSET") {
      score += 5;
    }
    return score;
  };

  let bestId = "";
  let bestScore = -1;
  for (const a of accounts) {
    const sc = scoreAcc(a);
    if (sc > bestScore) {
      bestScore = sc;
      bestId = a.id;
    }
  }
  return bestScore > 0 ? bestId : "";
}

export function getNatureSpec(mode: GstEntryMode, nature: GstNature): GstNatureSpec {
  const list = GST_NATURE_OPTIONS[mode];
  return list.find((s) => s.id === nature) ?? list[0];
}

export function createDefaultGstConfig(params: {
  mode: GstEntryMode;
  accounts: Array<TaxLedgerLike & { tally_original_name?: string | null }>;
  entityGstin?: string | null;
  entityState?: string | null;
  postingDate?: string;
  initialNature?: GstNature;
  initialParty?: PartyConfigLike | null;
  initialPartyName?: string;
  initialPartyGstin?: string;
  initialPartyRegType?: string | null;
  initialPartyState?: string | null;
  initialPartyAddress?: string | null;
  initialPartyPincode?: string | null;
  initialPartyPan?: string | null;
  initialCountry?: string | null;
  initialAmount?: string;
  initialReferenceNo?: string;
  initialNarration?: string;
}): GstEntryConfig {
  const {
    mode,
    accounts,
    postingDate = new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
    initialParty = null,
    initialPartyName = "",
    initialAmount = "",
    initialReferenceNo = "",
    initialNarration = "",
  } = params;
  const spec = getNatureSpec(
    mode,
    params.initialNature ?? (mode === "JOURNAL" ? "ITC_CLAIM" : "GST_EXPENSE_PAYMENT")
  );
  const isSales = spec.isOutput;
  const isImport = spec.isImport;
  const rate = 18;
  const cgstLedgerId = pickBestTaxLedgerId({
    accounts,
    isSales,
    isImport: false,
    isInterState: false,
    head: "CGST",
    rate,
  });
  const sgstLedgerId = pickBestTaxLedgerId({
    accounts,
    isSales,
    isImport: false,
    isInterState: false,
    head: "SGST",
    rate,
  });
  const igstLedgerId = pickBestTaxLedgerId({
    accounts,
    isSales,
    isImport,
    isInterState: true,
    head: "IGST",
    rate,
  });
  const expenseAcc =
    accounts.find((a) => a.account_group === "EXPENSE" && !/bank\s*charges|depreciation|round/i.test(a.name)) ??
    accounts.find((a) => a.account_group === "EXPENSE") ??
    accounts[0];
  const incomeAcc = accounts.find((a) => a.account_group === "REVENUE") ?? accounts[0];
  const bankAcc =
    accounts.find((a) => a.account_group === "ASSET" && /\bbank\b/i.test(a.name)) ??
    accounts.find((a) => a.account_group === "ASSET" && /\bcash\b/i.test(a.name)) ??
    accounts[1] ??
    accounts[0];
  const partyAcc =
    accounts.find((a) => a.account_group === "LIABILITY" && !/\bgst\b|\btds\b|\bduty\b/i.test(a.name)) ??
    accounts[1] ??
    accounts[0];
  const rcmFallbackId = pickBestTaxLedgerId({
    accounts,
    isSales: true,
    isImport: false,
    isInterState: true,
    head: "IGST",
    rate,
  });
  const rcmAcc =
    accounts.find((a) => /\brcm\b/i.test(a.name) && (a.account_group === "LIABILITY" || a.account_group === "ASSET")) ??
    (rcmFallbackId ? accounts.find((a) => a.id === rcmFallbackId) : undefined);
  const dutyLedgers = getDutyEligibleLedgers(accounts);
  const bcdLedgerId = dutyLedgers.find((a) => /\bbcd\b|basic\s*custom/i.test(a.name))?.id ?? "";
  const swsLedgerId = dutyLedgers.find((a) => /\bsws\b|social\s*welfare/i.test(a.name))?.id ?? "";
  const dutyPayableLedger =
    dutyLedgers.find((a) => /duty\s*payable|custom\s*duty|ice\s*gate/i.test(a.name)) ??
    partyAcc;

  const resolvedName = (initialParty?.name || initialPartyName || "").trim();
  const resolvedCountry = (initialParty?.country_of_residence || params.initialCountry || (isImport ? "Foreign" : "India")).trim() || "India";
  const resolvedRawGstin = (initialParty?.gstin || params.initialPartyGstin || "").trim().toUpperCase();
  const resolvedRegType = normalizePartyRegType(
    initialParty?.gst_registration_type ?? params.initialPartyRegType,
    resolvedRawGstin,
    resolvedCountry
  );
  const resolvedGstin = isGstinApplicableForRegType(resolvedRegType) ? resolvedRawGstin : "";
  const resolvedPan = (initialParty?.pan || params.initialPartyPan || extractPanFromGstin(resolvedGstin) || "").trim().toUpperCase();
  const resolvedState = (
    initialParty?.state ||
    params.initialPartyState ||
    (/^\d{2}/.test(resolvedGstin) ? getGstStateName(resolvedGstin.slice(0, 2)) : "")
  ).trim();
  const resolvedAddress = (initialParty?.address || params.initialPartyAddress || "").trim();
  const resolvedPincode = (initialParty?.pincode || params.initialPartyPincode || "").trim();
  const resolvedTerms =
    initialParty?.payment_terms_days && initialParty.payment_terms_days > 0
      ? String(initialParty.payment_terms_days)
      : "30";

  const detected = detectSupplyModeFromParty({
    partyGstin: resolvedGstin,
    partyState: resolvedState,
    countryOfResidence: resolvedCountry,
    entityGstin: params.entityGstin,
    entityState: params.entityState,
    isImport,
    gstRegistrationType: resolvedRegType,
  });
  const entityStateCode = (params.entityGstin || "").trim().slice(0, 2);
  const fallbackEntityPos =
    params.entityState?.trim() ||
    (/^\d{2}$/.test(entityStateCode) ? getGstStateName(entityStateCode) : "");

  const matchedPartyLedgerId = resolvedName
    ? matchPartyLedgerAccountId(accounts, resolvedName, {
        partyCode: initialParty?.party_code,
        tallyOriginalName: initialParty?.tally_original_name,
        preferredRole: isSales ? "DEBTOR" : "CREDITOR",
      })
    : "";

  const slot = getPartyLedgerSlot(mode, spec.id);
  const defaultSupply: GstSupplyMode = isImport
    ? "IMPORT"
    : detected.supplyMode ?? spec.defaultSupply;

  return {
    mode,
    nature: spec.id,
    supplyMode: defaultSupply,
    postingShape: spec.defaultShape,
    isImport,
    isRcm: spec.isRcm,
    isEligibleForItc: !spec.isOutput && spec.id !== "ITC_REVERSAL",
    partyId: initialParty?.id || "",
    partyLedgerId: matchedPartyLedgerId,
    partyName: resolvedName,
    gstRegistrationType: resolvedRegType,
    partyGstin: resolvedGstin,
    partyPan: resolvedPan,
    partyState: resolvedState,
    partyAddress: resolvedAddress,
    partyPincode: resolvedPincode,
    partyPhone: (initialParty?.phone || "").trim(),
    partyEmail: (initialParty?.email || "").trim(),
    countryOfResidence: resolvedCountry,
    paymentTermsDays: resolvedTerms,
    billAllocType: slot === "none" ? "NONE" : spec.id === "GST_ADVANCE_PAYMENT" ? "Advance" : "New Ref",
    billRefName: initialReferenceNo,
    placeOfSupply: isImport ? "Outside India (Import)" : detected.stateName || resolvedState || fallbackEntityPos,
    referenceNo: initialReferenceNo,
    referenceDate: postingDate,
    billOfEntryNo: "",
    billOfEntryDate: postingDate,
    portCode: "",
    assessableValue: "",
    bcdAmount: "",
    swsAmount: "",
    hsnSac: spec.id === "BANK_CHARGES_PAYMENT" ? "997159" : "",
    transactionalValue: initialAmount,
    taxableValue: initialAmount,
    nonTaxableDiffLedgerId: "",
    gstRate: "18",
    cessAmount: "",
    primaryLedgerId:
      slot === "primary" && matchedPartyLedgerId
        ? matchedPartyLedgerId
        : spec.id === "BANK_CHARGES_PAYMENT"
          ? accounts.find((a) => /bank\s*charges/i.test(a.name))?.id ?? expenseAcc?.id ?? ""
          : spec.isOutput
            ? incomeAcc?.id ?? ""
            : expenseAcc?.id ?? "",
    offsetLedgerId:
      slot === "offset" && matchedPartyLedgerId
        ? matchedPartyLedgerId
        : mode === "PAYMENT"
          ? bankAcc?.id ?? ""
          : isImport
            ? dutyPayableLedger?.id ?? ""
            : partyAcc?.id ?? "",
    cgstLedgerId,
    sgstLedgerId,
    igstLedgerId,
    rcmLiabilityLedgerId: rcmAcc?.id ?? "",
    bcdLedgerId,
    swsLedgerId,
    narration: initialNarration,
  };
}

export function detectSupplyModeFromParty(params: {
  partyGstin?: string | null;
  partyState?: string | null;
  countryOfResidence?: string | null;
  entityGstin?: string | null;
  entityState?: string | null;
  isImport?: boolean;
  gstRegistrationType?: PartyGstRegistrationType;
}): { supplyMode: GstSupplyMode | null; stateName: string; pan: string; stateCode: string } {
  const cleanParty = (params.partyGstin || "").trim().toUpperCase().replace(/[^0-9A-Z]/g, "");
  const cleanEntity = (params.entityGstin || "").trim().toUpperCase().replace(/[^0-9A-Z]/g, "");
  const pan = extractPanFromGstin(cleanParty);
  const pCode = /^\d{2}$/.test(cleanParty.slice(0, 2))
    ? cleanParty.slice(0, 2)
    : findStateCodeByName(params.partyState);
  const eCode = /^\d{2}$/.test(cleanEntity.slice(0, 2))
    ? cleanEntity.slice(0, 2)
    : findStateCodeByName(params.entityState);
  const stateName = (pCode ? getGstStateName(pCode) : "") || (params.partyState || "").trim();

  const country = (params.countryOfResidence || "India").trim().toLowerCase();
  if (params.isImport || params.gstRegistrationType === "Overseas" || (country && country !== "india")) {
    return { supplyMode: "IMPORT", stateName: "Outside India (Import)", pan, stateCode: "" };
  }
  if (params.gstRegistrationType === "SEZ") {
    return { supplyMode: "INTER", stateName, pan, stateCode: pCode };
  }
  if (pCode && eCode) {
    return {
      supplyMode: pCode === eCode ? "INTRA" : "INTER",
      stateName,
      pan,
      stateCode: pCode,
    };
  }
  return { supplyMode: null, stateName, pan, stateCode: pCode };
}

export function applyPartyToGstConfig(params: {
  config: GstEntryConfig;
  party: PartyConfigLike;
  accounts: Array<TaxLedgerLike & { tally_original_name?: string | null }>;
  entityGstin?: string | null;
  entityState?: string | null;
  explicitLedgerId?: string;
}): GstEntryConfig {
  const { config, party, accounts, entityGstin, entityState, explicitLedgerId } = params;
  const spec = getNatureSpec(config.mode, config.nature);
  const slot = getPartyLedgerSlot(config.mode, config.nature);
  const rawCountry = (party.country_of_residence || "India").trim() || "India";
  const regType = normalizePartyRegType(party.gst_registration_type, party.gstin, rawCountry);
  const gstin = isGstinApplicableForRegType(regType) ? (party.gstin || "").trim().toUpperCase() : "";
  const pan = (party.pan || extractPanFromGstin(gstin) || "").trim().toUpperCase();
  const state = (
    party.state ||
    (/^\d{2}/.test(gstin) ? getGstStateName(gstin.slice(0, 2)) : "")
  ).trim();
  const isOverseas = regType === "Overseas" || rawCountry.toLowerCase() !== "india";
  const det = detectSupplyModeFromParty({
    partyGstin: gstin,
    partyState: state,
    countryOfResidence: rawCountry,
    entityGstin,
    entityState,
    isImport: spec.isImport || (isOverseas && !spec.isOutput),
    gstRegistrationType: regType,
  });
  const matchedLedgerId =
    explicitLedgerId ||
    matchPartyLedgerAccountId(accounts, party.name || "", {
      partyCode: party.party_code,
      tallyOriginalName: party.tally_original_name,
      preferredRole: spec.isOutput ? "DEBTOR" : "CREDITOR",
    });
  const nextSupply: GstSupplyMode =
    spec.isImport || (isOverseas && !spec.isOutput)
      ? "IMPORT"
      : det.supplyMode ?? config.supplyMode;

  return {
    ...config,
    partyId: party.id || "",
    partyLedgerId: matchedLedgerId || config.partyLedgerId,
    partyName: (party.name || "").trim(),
    gstRegistrationType: regType,
    partyGstin: gstin,
    partyPan: pan,
    partyState: state,
    partyAddress: (party.address || "").trim(),
    partyPincode: (party.pincode || "").trim(),
    partyPhone: (party.phone || "").trim(),
    partyEmail: (party.email || "").trim(),
    countryOfResidence: rawCountry,
    paymentTermsDays:
      party.payment_terms_days && party.payment_terms_days > 0
        ? String(party.payment_terms_days)
        : config.paymentTermsDays,
    placeOfSupply:
      nextSupply === "IMPORT"
        ? "Outside India (Import)"
        : det.stateName || state || config.placeOfSupply,
    supplyMode: nextSupply,
    isImport: nextSupply === "IMPORT",
    primaryLedgerId: slot === "primary" && matchedLedgerId ? matchedLedgerId : config.primaryLedgerId,
    offsetLedgerId: slot === "offset" && matchedLedgerId ? matchedLedgerId : config.offsetLedgerId,
  };
}

export function detectSupplyModeFromGstin(
  partyGstin: string,
  entityGstin?: string | null
): { supplyMode: "INTRA" | "INTER" | null; stateName: string; pan: string } {
  const cleanParty = (partyGstin || "").trim().toUpperCase().replace(/[^0-9A-Z]/g, "");
  const cleanEntity = (entityGstin || "").trim().toUpperCase().replace(/[^0-9A-Z]/g, "");
  const pan = extractPanFromGstin(cleanParty);
  const pCode = cleanParty.slice(0, 2);
  const stateName = /^\d{2}$/.test(pCode) ? getGstStateName(pCode) : "";
  if (/^\d{2}$/.test(pCode) && /^\d{2}$/.test(cleanEntity.slice(0, 2))) {
    return {
      supplyMode: pCode === cleanEntity.slice(0, 2) ? "INTRA" : "INTER",
      stateName,
      pan,
    };
  }
  return { supplyMode: null, stateName, pan };
}

export function computeGstJournalOrPayment(
  config: GstEntryConfig,
  accounts: TaxLedgerLike[],
  entityIsGstRegistered = true
): GstComputedEntry {
  const spec = getNatureSpec(config.mode, config.nature);
  const warnings: string[] = [];
  const isImport = Boolean(config.isImport || config.supplyMode === "IMPORT" || spec.isImport);
  // Strict rule: Import / IMPG MUST ALWAYS be 100% IGST, never CGST+SGST.
  const effectiveSupplyMode: GstSupplyMode = isImport ? "IMPORT" : config.supplyMode;
  const isRcm = Boolean(config.isRcm || spec.isRcm);

  const transactionalInput = Math.max(0, Number(config.transactionalValue) || 0);
  const taxableInput = Math.max(0, Number(config.taxableValue) || 0);
  const assessableInput = Math.max(0, Number(config.assessableValue) || 0);
  const baseForTax =
    taxableInput > 0
      ? taxableInput
      : isImport && assessableInput > 0
        ? assessableInput
        : transactionalInput > 0
          ? transactionalInput
          : 0;
  const transactionalAmount = round2(
    transactionalInput > 0 ? transactionalInput : taxableInput > 0 ? taxableInput : isImport ? assessableInput : 0
  );
  const hasValueSplit =
    transactionalAmount > 0 && baseForTax > 0 && Math.abs(transactionalAmount - baseForTax) >= 0.01;
  const nonTaxableDiff = hasValueSplit ? round2(transactionalAmount - baseForTax) : 0;
  const diffLedgerId = (config.nonTaxableDiffLedgerId || "").trim();
  const rawRate = Number(config.gstRate);
  const gstRate = Number.isFinite(rawRate) && rawRate >= 0 ? Math.min(40, rawRate) : 0;
  const cessAmount = round2(Math.max(0, Number(config.cessAmount) || 0));
  const bcdAmount = isImport ? round2(Math.max(0, Number(config.bcdAmount) || 0)) : 0;
  const swsAmount = isImport ? round2(Math.max(0, Number(config.swsAmount) || 0)) : 0;

  const computedBaseTax = round2((baseForTax * gstRate) / 100);
  let cgstAmount = 0;
  let sgstAmount = 0;
  let igstAmount = 0;

  if (effectiveSupplyMode === "INTRA") {
    const halfTax = round2((baseForTax * (gstRate / 2)) / 100);
    cgstAmount = halfTax;
    sgstAmount = halfTax;
  } else {
    igstAmount = computedBaseTax;
  }

  const gstAmount = round2(cgstAmount + sgstAmount + igstAmount + cessAmount);
  const hsnClean = (config.hsnSac || "").trim().toUpperCase();

  if (hasValueSplit) {
    warnings.push(
      `Transactional Value (₹${transactionalAmount.toFixed(2)}) ≠ GST Taxable Value (₹${baseForTax.toFixed(2)}). GST @${gstRate}% is calculated strictly on ₹${baseForTax.toFixed(2)}.`
    );
  }

  if (!entityIsGstRegistered && gstAmount > 0) {
    warnings.push(
      "Selected company is marked Non-GST; backend will reject GST tax > ₹0. Switch to a GST company or set GST Rate to 0%."
    );
  }
  if (isImport && !config.billOfEntryNo.trim()) {
    warnings.push("Bill of Entry (BOE) No. recommended for Import (IMPG) GSTR-2B matching.");
  }
  if (baseForTax <= 0 && bcdAmount + swsAmount <= 0) {
    warnings.push("Enter a positive Taxable / Assessable Value.");
  }

  const lines: ComputedGstLine[] = [];
  const pushLine = (
    accountId: string,
    side: "Dr" | "Cr",
    amount: number,
    desc: string,
    opts?: { isPartyLedger?: boolean; hsnCode?: string; gstRate?: number }
  ) => {
    const val = round2(Math.max(0, amount));
    if (val <= 0) return;
    lines.push({
      accountId,
      side,
      debit: side === "Dr" ? val : 0,
      credit: side === "Cr" ? val : 0,
      hsnCode: opts?.hsnCode ?? hsnClean,
      gstRate: opts?.gstRate ?? gstRate,
      isRcm,
      isPartyLedger: opts?.isPartyLedger,
      itemDescription: desc,
      description: desc,
    });
  };

  const refTag = config.referenceNo.trim() ? `Ref ${config.referenceNo.trim()}` : "";
  const boeTag = isImport && config.billOfEntryNo.trim() ? `BOE ${config.billOfEntryNo.trim()}` : "";
  const portTag = isImport && config.portCode.trim() ? `Port ${config.portCode.trim().toUpperCase()}` : "";
  const hsnTag = hsnClean ? `HSN/SAC ${hsnClean}` : "";
  const rateTag = `${gstRate}%`;
  const noteParts = [spec.shortLabel, config.partyName.trim(), boeTag, portTag, refTag, hsnTag].filter(Boolean);
  const tagDesc = noteParts.join(" · ");

  const pushTaxLegs = (side: "Dr" | "Cr", fallbackId: string, labelPrefix: string) => {
    if (effectiveSupplyMode === "INTRA") {
      if (cgstAmount > 0) {
        const lid = config.cgstLedgerId || fallbackId;
        if (!config.cgstLedgerId) warnings.push("Select a CGST ledger.");
        pushLine(lid, side, cgstAmount, `${labelPrefix} CGST @${round2(gstRate / 2)}% (${tagDesc})`, {
          gstRate: round2(gstRate / 2),
        });
      }
      if (sgstAmount > 0) {
        const lid = config.sgstLedgerId || fallbackId;
        if (!config.sgstLedgerId) warnings.push("Select an SGST ledger.");
        pushLine(lid, side, sgstAmount, `${labelPrefix} SGST @${round2(gstRate / 2)}% (${tagDesc})`, {
          gstRate: round2(gstRate / 2),
        });
      }
    } else {
      if (igstAmount > 0) {
        const lid = config.igstLedgerId || fallbackId;
        if (!config.igstLedgerId) warnings.push("Select an IGST ledger.");
        pushLine(lid, side, igstAmount, `${labelPrefix} IGST @${rateTag} (${tagDesc})`, { gstRate });
      }
    }
    if (cessAmount > 0) {
      const cessLedgerId =
        accounts.find((a) => /\bcess\b/i.test(a.name) && (spec.isOutput ? /out|pay/i.test(a.name) : /in|itc/i.test(a.name)))?.id ||
        accounts.find((a) => /\bcess\b/i.test(a.name))?.id ||
        config.igstLedgerId ||
        fallbackId;
      pushLine(cessLedgerId, side, cessAmount, `${labelPrefix} Cess (${tagDesc})`, {
        gstRate: 0,
      });
    }
  };

  const primaryId = config.primaryLedgerId || accounts[0]?.id || "";
  const offsetId = config.offsetLedgerId || accounts[1]?.id || accounts[0]?.id || "";
  const includeTaxable = config.postingShape === "TAXABLE_PLUS_GST";

  if (spec.id === "GSTR2B_RECLASS") {
    const amt = round2(gstAmount > 0 ? gstAmount : baseForTax);
    pushLine(primaryId, "Dr", amt, `GSTR-2B/3B Reclass IN (${tagDesc})`);
    pushLine(offsetId, "Cr", amt, `GSTR-2B/3B Reclass OUT (${tagDesc})`);
    if (!config.primaryLedgerId || !config.offsetLedgerId) {
      warnings.push("Select both TO (Dr) and FROM (Cr) GST ledgers.");
    }
  } else if (spec.id === "ITC_REVERSAL") {
    pushLine(primaryId, "Dr", gstAmount, `ITC Reversal (${tagDesc})`);
    pushTaxLegs("Cr", offsetId || primaryId, "Reversal");
  } else if (spec.id === "RCM_LIABILITY") {
    const rcmLiabId = config.rcmLiabilityLedgerId || offsetId;
    if (includeTaxable) {
      pushLine(primaryId, "Dr", baseForTax, `${tagDesc} (Taxable)`);
      pushTaxLegs("Dr", primaryId, "RCM Input");
      pushLine(offsetId, "Cr", baseForTax, `${tagDesc} (Party Payable)`, { isPartyLedger: true });
      pushLine(rcmLiabId, "Cr", gstAmount, `RCM Output Liability @${rateTag} (${tagDesc})`);
    } else {
      pushTaxLegs("Dr", primaryId, "RCM Input");
      pushLine(rcmLiabId, "Cr", gstAmount, `RCM Output Liability @${rateTag} (${tagDesc})`);
    }
    if (!config.rcmLiabilityLedgerId) {
      warnings.push("Select an RCM Liability Ledger for the Credit leg (currently falling back to Offset).");
    }
  } else if (spec.id === "OUTPUT_GST_ADJ" || spec.id === "SALES_TAX_INVOICE" || spec.id === "SALES_TAX_INVOICE_PAY") {
    if (includeTaxable) {
      const total = round2(transactionalAmount + gstAmount);
      pushLine(offsetId, "Dr", total, `${tagDesc}`, { isPartyLedger: spec.id !== "SALES_TAX_INVOICE_PAY" });
      if (hasValueSplit && nonTaxableDiff > 0 && diffLedgerId) {
        pushLine(primaryId, "Cr", baseForTax, `${tagDesc} (Taxable Base)`);
        pushLine(diffLedgerId, "Cr", nonTaxableDiff, `${tagDesc} (Non-Taxable Diff)`, { gstRate: 0 });
      } else {
        pushLine(primaryId, "Cr", transactionalAmount, hasValueSplit ? `${tagDesc} (Transactional ₹${transactionalAmount.toFixed(2)} | Taxable ₹${baseForTax.toFixed(2)})` : `${tagDesc} (Taxable)`);
      }
      pushTaxLegs("Cr", primaryId, "Output");
    } else {
      pushLine(offsetId, "Dr", gstAmount, `${tagDesc}`, { isPartyLedger: spec.id !== "SALES_TAX_INVOICE_PAY" });
      pushTaxLegs("Cr", primaryId, "Output");
    }
  } else if (spec.id === "IMPORT_IGST_ADJ" || spec.id === "IMPORT_DUTY_PAYMENT") {
    const dutyFallback = config.primaryLedgerId || offsetId;
    const total = round2((includeTaxable ? transactionalAmount : 0) + bcdAmount + swsAmount + gstAmount);
    if (includeTaxable) {
      pushLine(primaryId, "Dr", transactionalAmount, hasValueSplit ? `${tagDesc} (Transactional ₹${transactionalAmount.toFixed(2)} | Assessable/Taxable ₹${baseForTax.toFixed(2)})` : `${tagDesc} (Assessable / Base)`);
    }
    if (bcdAmount > 0) {
      pushLine(config.bcdLedgerId || dutyFallback, "Dr", bcdAmount, `Basic Custom Duty (BCD) — ${tagDesc}`, {
        gstRate: 0,
      });
    }
    if (swsAmount > 0) {
      pushLine(config.swsLedgerId || dutyFallback, "Dr", swsAmount, `Social Welfare Surcharge (SWS) — ${tagDesc}`, {
        gstRate: 0,
      });
    }
    pushTaxLegs("Dr", dutyFallback, "Import");
    pushLine(offsetId, "Cr", total, `${spec.id === "IMPORT_DUTY_PAYMENT" ? "ICEGATE / Bank Payment" : "Duty Payable / Offset"} — ${tagDesc}`, {
      isPartyLedger: spec.id === "IMPORT_IGST_ADJ",
    });
  } else if (spec.id === "GST_CHALLAN_PAYMENT" || spec.id === "RCM_TAX_PAYMENT") {
    pushTaxLegs("Dr", primaryId, spec.id === "RCM_TAX_PAYMENT" ? "RCM Paid" : "GST Challan");
    pushLine(offsetId, "Cr", gstAmount, `${spec.shortLabel} — ${tagDesc}`);
  } else {
    // PURCHASE_TAX_INVOICE, PURCHASE_TAX_INVOICE_PAY, BANK_CHARGES_PAYMENT, ITC_CLAIM, TDS_GST_SERVICE, GST_EXPENSE_PAYMENT, GST_ADVANCE_PAYMENT
    const total = round2((includeTaxable ? transactionalAmount : 0) + gstAmount);
    if (includeTaxable) {
      if (hasValueSplit && nonTaxableDiff > 0 && diffLedgerId) {
        pushLine(primaryId, "Dr", baseForTax, `${tagDesc} (Taxable Base)`);
        pushLine(diffLedgerId, "Dr", nonTaxableDiff, `${tagDesc} (Non-Taxable / Reimb. Diff)`, { gstRate: 0 });
      } else {
        pushLine(primaryId, "Dr", transactionalAmount, hasValueSplit ? `${tagDesc} (Transactional ₹${transactionalAmount.toFixed(2)} | Taxable ₹${baseForTax.toFixed(2)})` : `${tagDesc} (Taxable)`);
      }
    }
    pushTaxLegs("Dr", primaryId, "Input");
    pushLine(offsetId, "Cr", total, `${tagDesc}`, {
      isPartyLedger: config.mode === "JOURNAL",
    });
  }

  const totalDebit = round2(lines.reduce((s, l) => s + l.debit, 0));
  const totalCredit = round2(lines.reduce((s, l) => s + l.credit, 0));
  const balanced = totalDebit > 0 && Math.abs(totalDebit - totalCredit) < 0.01;

  // Check missing names for clarity
  if (lines.some((l) => !l.accountId)) {
    warnings.push("One or more lines do not have a selected ledger.");
  }

  const { pan, stateName } = detectSupplyModeFromGstin(config.partyGstin);
  const resolvedRegType = normalizePartyRegType(
    config.gstRegistrationType,
    config.partyGstin,
    config.countryOfResidence
  );
  const resolvedCountry = (config.countryOfResidence || (isImport ? "Foreign" : "India")).trim() || "India";
  const resolvedPartyPan = (config.partyPan || pan || "").trim().toUpperCase();
  const resolvedTermsDays = Math.max(0, Math.min(3650, Number.parseInt(config.paymentTermsDays || "30", 10) || 0));

  // Party GST compliance guards
  const cleanGstin = (config.partyGstin || "").trim().toUpperCase();
  if (!isGstinApplicableForRegType(resolvedRegType) && cleanGstin) {
    warnings.push(
      `Party is marked "${resolvedRegType}", so GSTIN "${cleanGstin}" should be cleared (or change Registration Type to Regular / Composition / SEZ).`
    );
  }
  if (isGstinApplicableForRegType(resolvedRegType) && cleanGstin && (cleanGstin.length !== 15 || !verifyGstinChecksum(cleanGstin))) {
    warnings.push(`GSTIN "${cleanGstin}" failed 15-character checksum validation — verify before posting.`);
  }
  if (resolvedRegType === "Composition" && !spec.isOutput && gstAmount > 0) {
    warnings.push("Composition supplier cannot charge GST or pass Input Tax Credit (Sec 17(5)(e) / Sec 10). Set GST Rate to 0% if billed under Composition.");
  }
  if (resolvedRegType === "SEZ" && effectiveSupplyMode === "INTRA") {
    warnings.push("SEZ supplies are inter-state under IGST Act Sec 7(5) — switch Supply Type to IGST.");
  }
  if (resolvedRegType === "Overseas" && !isImport && !spec.isOutput && gstAmount > 0) {
    warnings.push("Overseas vendor detected — switch Supply Type to Import (IMPG) so 100% IGST is enforced.");
  }

  const slot = getPartyLedgerSlot(config.mode, spec.id);
  const effectivePartyLedgerId =
    config.partyLedgerId ||
    (slot === "primary" ? config.primaryLedgerId : slot === "offset" ? config.offsetLedgerId : "");

  const billAllocations: ComputedBillAllocation[] = [];
  if (config.billAllocType && config.billAllocType !== "NONE" && config.partyName.trim() && totalDebit > 0) {
    const billDate = (isImport ? config.billOfEntryDate : config.referenceDate) || "";
    const billDateMs = billDate ? new Date(`${billDate}T00:00:00Z`).getTime() : NaN;
    const dueDate =
      resolvedTermsDays > 0 && !Number.isNaN(billDateMs)
        ? new Date(billDateMs + resolvedTermsDays * 86400000).toISOString().slice(0, 10)
        : billDate;
    const billName =
      (config.billRefName || "").trim() ||
      (config.referenceNo || "").trim() ||
      (isImport ? config.billOfEntryNo.trim() : "") ||
      (config.billAllocType === "On Account" ? "On Account" : "REF-1");
    const billDrCr: "DR" | "CR" =
      spec.isOutput || spec.id === "GST_ADVANCE_PAYMENT" || spec.id === "OUTPUT_GST_ADJ"
        ? "DR"
        : "CR";
    const billAmount =
      spec.id === "RCM_LIABILITY" && includeTaxable
        ? round2(baseForTax)
        : totalDebit;
    if (billAmount > 0) {
      billAllocations.push({
        accountId: effectivePartyLedgerId || null,
        partyName: config.partyName.trim(),
        billName,
        billType: config.billAllocType,
        billDate,
        dueDate,
        amount: billAmount,
        drCr: billDrCr,
      });
    }
  }

  const userNarr = config.narration.trim();
  const autoNarration =
    userNarr ||
    [
      spec.label,
      config.partyName.trim() ? `Party: ${config.partyName.trim()} (${resolvedRegType})` : "",
      boeTag,
      portTag,
      refTag,
      hsnTag,
      baseForTax > 0 ? `Taxable ₹${baseForTax.toFixed(2)}` : "",
      gstAmount > 0
        ? effectiveSupplyMode === "INTRA"
          ? `CGST ₹${cgstAmount.toFixed(2)} + SGST ₹${sgstAmount.toFixed(2)}`
          : `IGST ₹${igstAmount.toFixed(2)} (${effectiveSupplyMode})`
        : "",
      bcdAmount > 0 ? `BCD ₹${bcdAmount.toFixed(2)}` : "",
      swsAmount > 0 ? `SWS ₹${swsAmount.toFixed(2)}` : "",
    ]
      .filter(Boolean)
      .join(" | ");

  const voucherSubType = isImport
    ? config.mode === "PAYMENT"
      ? "IMPORT_DUTY_PAYMENT"
      : "IMPORT_IGST_JOURNAL"
    : spec.id;

  return {
    spec,
    effectiveSupplyMode,
    isImport,
    isRcm,
    transactionalAmount,
    taxableAmount: round2(baseForTax),
    nonTaxableDiff,
    hasValueSplit,
    assessableValue: round2(isImport ? (assessableInput > 0 ? assessableInput : baseForTax) : 0),
    gstRate,
    cgstAmount,
    sgstAmount,
    igstAmount,
    cessAmount,
    bcdAmount,
    swsAmount,
    gstAmount,
    totalDebit,
    totalCredit,
    balanced,
    voucherSubType,
    gstReturnSection: isImport ? "IMPG" : spec.returnSection,
    autoNarration,
    partyPan: resolvedPartyPan,
    detectedStateName: stateName || config.partyState || "",
    gstRegistrationType: resolvedRegType,
    countryOfResidence: resolvedCountry,
    partyLedgerId: effectivePartyLedgerId,
    paymentTermsDays: resolvedTermsDays,
    billAllocations,
    lines,
    warnings,
  };
}
