import {
  getDutyEligibleLedgers,
  pickBestTaxLedgerId,
  type TaxLedgerLike,
} from "./tax-ledger-selector";
import { extractPanFromGstin, getGstStateName } from "./gstin-utils";

export type GstEntryMode = "JOURNAL" | "PAYMENT";
export type GstSupplyMode = "INTRA" | "INTER" | "IMPORT";
export type GstPostingShape = "TAXABLE_PLUS_GST" | "GST_ONLY";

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
  partyName: string;
  partyGstin: string;
  placeOfSupply: string;
  referenceNo: string;
  referenceDate: string;
  billOfEntryNo: string;
  billOfEntryDate: string;
  portCode: string;
  assessableValue: string;
  bcdAmount: string;
  swsAmount: string;
  hsnSac: string;
  taxableValue: string;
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
  taxableAmount: number;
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
  lines: ComputedGstLine[];
  warnings: string[];
}

export function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export function getNatureSpec(mode: GstEntryMode, nature: GstNature): GstNatureSpec {
  const list = GST_NATURE_OPTIONS[mode];
  return list.find((s) => s.id === nature) ?? list[0];
}

export function createDefaultGstConfig(params: {
  mode: GstEntryMode;
  accounts: TaxLedgerLike[];
  entityGstin?: string | null;
  postingDate?: string;
  initialNature?: GstNature;
  initialPartyName?: string;
  initialAmount?: string;
  initialReferenceNo?: string;
  initialNarration?: string;
}): GstEntryConfig {
  const {
    mode,
    accounts,
    postingDate = new Date().toISOString().slice(0, 10),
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
  const incomeAcc = accounts.find((a) => a.account_group === "INCOME") ?? accounts[0];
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

  const entityStateCode = (params.entityGstin || "").trim().slice(0, 2);
  const pos = /^\d{2}$/.test(entityStateCode) ? getGstStateName(entityStateCode) : "";

  return {
    mode,
    nature: spec.id,
    supplyMode: spec.defaultSupply,
    postingShape: spec.defaultShape,
    isImport,
    isRcm: spec.isRcm,
    isEligibleForItc: !spec.isOutput && spec.id !== "ITC_REVERSAL",
    partyName: initialPartyName,
    partyGstin: "",
    placeOfSupply: isImport ? "Outside India (Import)" : pos,
    referenceNo: initialReferenceNo,
    referenceDate: postingDate,
    billOfEntryNo: "",
    billOfEntryDate: postingDate,
    portCode: "",
    assessableValue: "",
    bcdAmount: "",
    swsAmount: "",
    hsnSac: "",
    taxableValue: initialAmount,
    gstRate: "18",
    cessAmount: "",
    primaryLedgerId: spec.isOutput ? incomeAcc?.id ?? "" : expenseAcc?.id ?? "",
    offsetLedgerId:
      mode === "PAYMENT"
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

  const taxableInput = Math.max(0, Number(config.taxableValue) || 0);
  const assessableInput = Math.max(0, Number(config.assessableValue) || 0);
  const baseForTax = taxableInput > 0 ? taxableInput : isImport && assessableInput > 0 ? assessableInput : 0;
  const rawRate = Number(config.gstRate);
  const gstRate = Number.isFinite(rawRate) && rawRate >= 0 ? Math.min(28, rawRate) : 0;
  const cessAmount = round2(Math.max(0, Number(config.cessAmount) || 0));
  const bcdAmount = isImport ? round2(Math.max(0, Number(config.bcdAmount) || 0)) : 0;
  const swsAmount = isImport ? round2(Math.max(0, Number(config.swsAmount) || 0)) : 0;

  const computedBaseTax = round2((baseForTax * gstRate) / 100);
  let cgstAmount = 0;
  let sgstAmount = 0;
  let igstAmount = 0;

  if (effectiveSupplyMode === "INTRA") {
    cgstAmount = round2(computedBaseTax / 2);
    sgstAmount = round2(computedBaseTax - cgstAmount);
  } else {
    igstAmount = computedBaseTax;
  }

  const gstAmount = round2(cgstAmount + sgstAmount + igstAmount + cessAmount);
  const hsnClean = (config.hsnSac || "").trim().toUpperCase();
  const findName = (id: string) => accounts.find((a) => a.id === id)?.name || "";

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
      pushLine(config.igstLedgerId || fallbackId, side, cessAmount, `${labelPrefix} Cess (${tagDesc})`, {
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
      const total = round2(baseForTax + gstAmount);
      pushLine(offsetId, "Dr", total, `${tagDesc}`, { isPartyLedger: spec.id !== "SALES_TAX_INVOICE_PAY" });
      pushLine(primaryId, "Cr", baseForTax, `${tagDesc} (Taxable)`);
      pushTaxLegs("Cr", primaryId, "Output");
    } else {
      pushLine(offsetId, "Dr", gstAmount, `${tagDesc}`, { isPartyLedger: spec.id !== "SALES_TAX_INVOICE_PAY" });
      pushTaxLegs("Cr", primaryId, "Output");
    }
  } else if (spec.id === "IMPORT_IGST_ADJ" || spec.id === "IMPORT_DUTY_PAYMENT") {
    const dutyFallback = config.primaryLedgerId || offsetId;
    const total = round2((includeTaxable ? baseForTax : 0) + bcdAmount + swsAmount + gstAmount);
    if (includeTaxable) {
      pushLine(primaryId, "Dr", baseForTax, `${tagDesc} (Assessable / Base)`);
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
    // PURCHASE_TAX_INVOICE, PURCHASE_TAX_INVOICE_PAY, ITC_CLAIM, TDS_GST_SERVICE, GST_EXPENSE_PAYMENT, GST_ADVANCE_PAYMENT
    const total = round2((includeTaxable ? baseForTax : 0) + gstAmount);
    if (includeTaxable) {
      pushLine(primaryId, "Dr", baseForTax, `${tagDesc} (Taxable)`);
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
  const userNarr = config.narration.trim();
  const autoNarration =
    userNarr ||
    [
      spec.label,
      config.partyName.trim() ? `Party: ${config.partyName.trim()}` : "",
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

  const firstAccName = findName(primaryId);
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
    taxableAmount: round2(baseForTax),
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
    voucherSubType: firstAccName ? voucherSubType : voucherSubType,
    gstReturnSection: isImport ? "IMPG" : spec.returnSection,
    autoNarration,
    partyPan: pan,
    detectedStateName: stateName,
    lines,
    warnings,
  };
}
