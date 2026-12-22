export interface CurrencySpec {
  code: string;
  symbol: string;
  name: string;
}

export const DEFAULT_PRIMARY_CURRENCY: CurrencySpec = {
  code: "INR",
  symbol: "₹",
  name: "Indian Rupee",
};

export interface InvoiceFormatConfig {
  defaultTemplateId?: string;
  showHsnSummary?: boolean;
  showBankDetails?: boolean;
  showSignature?: boolean;
  headerSubTitle?: string;
  footerDeclaration?: string;
}

export interface StatutoryPayrollConfig {
  epfEstablishmentCode?: string;
  esicEmployerCode?: string;
  pfWageCeiling?: number;
  epfEeRate?: number;
  epsErRate?: number;
  epfAdminRate?: number;
  epfEdliRate?: number;
  esiWageCeiling?: number;
  esiEeRate?: number;
  esiErRate?: number;
  epfDueDay?: number;
  esiDueDay?: number;
  ruleVersion?: string;
  lastRuleSyncAt?: string;
}

export type GstTaxpayerProfileType =
  | "REGULAR"
  | "COMPOSITION"
  | "QRMP"
  | "ECOM_OPERATOR"
  | "NRTP"
  | "OIDAR"
  | "ISD"
  | "TDS_DEDUCTOR"
  | "SEZ_UNIT"
  | "UIN";

export interface MasterProfileHistoryEntry {
  effectiveFrom: string;
  changedAt: string;
  summary: string;
  snapshot: Record<string, string | boolean>;
}

export interface CustomInvoiceTemplateConfig {
  id: string;
  name: string;
  industry: string;
  layoutStyle: "banner" | "tally_boxed" | "sidebar_accent" | "minimal_clean" | "export_customs" | "thermal_pos";
  accentHex: string;
  darkHex: string;
  headerSubTitle?: string;
  footerDeclaration?: string;
  showHsnSummary?: boolean;
  showBankDetails?: boolean;
  showSignature?: boolean;
}

export interface EntityFeatureFlags {
  gst: boolean;
  ewayBill: boolean;
  tds: boolean;
  tcs: boolean;
  incomeTax: boolean;
  manufacturing: boolean;
  bom: boolean;
  jobWork: boolean;
  batchTracking: boolean;
  costingTracking?: boolean;
  budgetControl?: boolean;
  importExport?: boolean;
  form3cdAudit?: boolean;
  editLog?: boolean;
  payroll: boolean;
  legalName?: string;
  primaryCurrency?: CurrencySpec;
  signatureDataUrl?: string;
  invoiceFormatConfig?: InvoiceFormatConfig;
  customInvoiceTemplates?: CustomInvoiceTemplateConfig[];
  payrollConfig?: StatutoryPayrollConfig;
  gstTaxpayerProfile?: GstTaxpayerProfileType;
  masterProfileHistory?: MasterProfileHistoryEntry[];
}

export const DEFAULT_ENTITY_FEATURE_FLAGS: EntityFeatureFlags = {
  gst: false,
  ewayBill: false,
  tds: false,
  tcs: false,
  incomeTax: false,
  manufacturing: false,
  bom: false,
  jobWork: false,
  batchTracking: false,
  payroll: false,
  primaryCurrency: DEFAULT_PRIMARY_CURRENCY,
};

export function parseEntityFeatures(
  rawJson: string | null | undefined,
  isGstRegistered?: boolean
): EntityFeatureFlags {
  let parsed: Partial<EntityFeatureFlags> = {};
  if (rawJson) {
    try {
      parsed = JSON.parse(rawJson) as Partial<EntityFeatureFlags>;
    } catch {
      parsed = {};
    }
  }
  return {
    ...DEFAULT_ENTITY_FEATURE_FLAGS,
    ...parsed,
    gst: typeof parsed.gst === "boolean" ? parsed.gst : Boolean(isGstRegistered),
    primaryCurrency:
      parsed.primaryCurrency && parsed.primaryCurrency.code
        ? parsed.primaryCurrency
        : DEFAULT_PRIMARY_CURRENCY,
  };
}

/**
 * Dynamic Indian Customs Tariff (BCD) suggestion by HSN Chapter & item keywords.
 * Shown as a system suggestion that operators verify and save.
 */
export function suggestCustomDutyRateByHsn(
  hsnCode: string,
  itemDesc = ""
): { rate: number; rule: string } {
  const cleanHsn = (hsnCode || "").replace(/\D/g, "");
  const chapter = Number(cleanHsn.slice(0, 2) || 0);
  const lower = itemDesc.toLowerCase();

  if (cleanHsn.startsWith("99") || lower.includes("service") || lower.includes("software")) {
    return { rate: 0, rule: "Chapter 99 Services — NIL Basic Customs Duty" };
  }
  if (chapter === 85) {
    if (lower.includes("led") || lower.includes("light") || lower.includes("decoration")) {
      return { rate: 20, rule: "HSN Ch. 85 (Lighting/Consumer Electronics BCD 20%)" };
    }
    return { rate: 10, rule: "HSN Ch. 85 (Electrical/Telecom Equipment BCD 10%)" };
  }
  if (chapter === 84) {
    return { rate: 7.5, rule: "HSN Ch. 84 (Industrial Machinery & Computers BCD 7.5%)" };
  }
  if (chapter === 72 || chapter === 73) {
    return { rate: 7.5, rule: "HSN Ch. 72-73 (Iron & Steel Articles BCD 7.5%)" };
  }
  if (chapter === 87) {
    return { rate: 15, rule: "HSN Ch. 87 (Auto Components & Accessories BCD 15%)" };
  }
  if (chapter >= 50 && chapter <= 63) {
    return { rate: 20, rule: "HSN Ch. 50-63 (Textiles & Garments BCD 20%)" };
  }
  if (chapter === 30) {
    return { rate: 10, rule: "HSN Ch. 30 (Pharmaceuticals BCD 10%)" };
  }
  if (chapter === 39) {
    return { rate: 10, rule: "HSN Ch. 39 (Plastics & Polymers BCD 10%)" };
  }
  if (chapter === 90) {
    return { rate: 7.5, rule: "HSN Ch. 90 (Optical & Medical Instruments BCD 7.5%)" };
  }
  return { rate: 10, rule: "Standard Customs Tariff Fallback (BCD 10% — verify)" };
}
