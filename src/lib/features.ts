export interface ConfiguredVoucherSeriesSpec {
  id: string;
  voucherType: "SALES" | "PURCHASE";
  name: string;
  prefix: string;
  separator?: "/" | "-" | "";
  startNumber?: number;
  docType: "TAX_INVOICE" | "BILL_OF_SUPPLY" | "DELIVERY_CHALLAN" | "SELF_INVOICE" | "PROFORMA_INVOICE" | "SALES_ORDER" | "PURCHASE_ORDER" | "PURCHASE_REQUIREMENT";
  isDefault?: boolean;
}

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

export type InvoiceBackgroundTheme =
  | "clean_white"
  | "tinted_frame"
  | "ornate_corner_frame"
  | "subtle_watermark"
  | "ruled_ledger"
  | "custom_image";

export type InvoiceBorderStyle =
  | "none"
  | "thin_solid"
  | "double_frame"
  | "ornate_gold"
  | "corner_brackets"
  | "classic_grid";

export type InvoiceQrPlacement = "footer_grid" | "compact_strip" | "header_and_footer";

export type QrSlotPosition =
  | "TOP_LEFT"
  | "TOP_RIGHT"
  | "FOOTER_LEFT"
  | "FOOTER_CENTER"
  | "FOOTER_RIGHT";

export type EwayBillPrintFormat = "nic_portal" | "nic_detailed";

export interface InvoiceFormatConfig {
  defaultTemplateId?: string;
  showHsnSummary?: boolean;
  showBankDetails?: boolean;
  showSignature?: boolean;
  showLogo?: boolean;
  showBalanceLines?: boolean;
  showReverseChargeLine?: boolean;
  headerSubTitle?: string;
  copyBadge?: string;
  footerDeclaration?: string;
  logoDataUrl?: string;
  logoPosition?: "LEFT" | "CENTER" | "RIGHT";
  logoSizePx?: number;
  // Color coding, Background & Border customization
  accentHex?: string;
  darkHex?: string;
  softBgHex?: string;
  pageBgHex?: string;
  borderColorHex?: string;
  backgroundTheme?: InvoiceBackgroundTheme;
  backgroundImageDataUrl?: string;
  backgroundImageOpacity?: number;
  watermarkText?: string;
  watermarkOpacity?: number;
  watermarkUseLogo?: boolean;
  borderStyle?: InvoiceBorderStyle;
  // Company details & Bank info shown on invoice + embedded in Universal QR
  companyTagline?: string;
  companyPhone?: string;
  companyEmail?: string;
  companyWebsite?: string;
  companyUdyamNo?: string;
  companyPan?: string;
  bankHolderName?: string;
  bankName?: string;
  bankAccountNo?: string;
  bankIfsc?: string;
  bankBranch?: string;
  // 4-QR Code Suite (individual On/Off + custom position + size)
  showQrEinvoice?: boolean;
  showQrEway?: boolean;
  showQrPayment?: boolean;
  showQrCompanyInfo?: boolean;
  qrPlacement?: InvoiceQrPlacement;
  qrPosEinvoice?: QrSlotPosition;
  qrPosEway?: QrSlotPosition;
  qrPosPayment?: QrSlotPosition;
  qrPosCompanyInfo?: QrSlotPosition;
  qrSizeMm?: number;
  upiId?: string;
  upiPayeeName?: string;
  upiLockInvoiceAmount?: boolean;
  upiNotePrefix?: string;
  companyQrIncludeContact?: boolean;
  companyQrIncludeBank?: boolean;
  companyQrIncludeUpi?: boolean;
  companyQrIncludeItems?: boolean;
  companyQrMode?: "smart_public_url" | "erp_json";
  publicShareBaseUrl?: string;
  // E-Way Bill print format compatibility
  defaultEwayFormat?: EwayBillPrintFormat;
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

export type InvoiceLayoutArchetype =
  | "banner"
  | "mybillbook_ornate"
  | "tally_prime"
  | "tally_prime_exact"
  | "tally_boxed"
  | "billbook_grid"
  | "sidebar_accent"
  | "minimal_clean"
  | "export_customs"
  | "thermal_pos";

export interface CustomInvoiceTemplateConfig {
  id: string;
  name: string;
  industry: string;
  layoutStyle: InvoiceLayoutArchetype;
  accentHex: string;
  darkHex: string;
  softBgHex?: string;
  borderStyle?: InvoiceBorderStyle;
  backgroundTheme?: InvoiceBackgroundTheme;
  headerSubTitle?: string;
  footerDeclaration?: string;
  showHsnSummary?: boolean;
  showBankDetails?: boolean;
  showSignature?: boolean;
}

export type GstRegistrationStatus = "ACTIVE" | "SUSPENDED" | "CANCELLED";

export interface GstStatusHistoryEntry {
  effectiveFrom: string;
  effectiveTo?: string;
  status: GstRegistrationStatus;
  reason?: string;
}

export type BusinessNatureType = "GOODS" | "SERVICES" | "MIXED";
export type GoodsSubType = "MANUFACTURING" | "TRADING" | "WHOLESALER" | "RETAIL_SHOP" | "DISTRIBUTOR";

export interface GstFilingHistoryEntry {
  effectiveFrom: string;
  effectiveTo?: string;
  frequency: "MONTHLY" | "QUARTERLY" | "COMPOSITION";
  scheme: GstTaxpayerProfileType;
  note?: string;
}

export type LegalConstitutionType =
  | "PROPRIETORSHIP"
  | "PARTNERSHIP"
  | "LLP"
  | "PRIVATE_LIMITED"
  | "PUBLIC_LIMITED"
  | "OPC"
  | "HUF"
  | "TRUST";

export function requiresMandatoryEditLog(constitution?: string | null): boolean {
  const c = (constitution || "").trim().toUpperCase();
  return c === "LLP" || c === "PRIVATE_LIMITED" || c === "PUBLIC_LIMITED" || c === "OPC";
}

export interface SupplierItemAliasSpec {
  supplierPattern?: string;
  rawName: string;
  masterItemId: string;
  masterItemName: string;
  updatedAt?: string;
}

export interface EntityFeatureFlags {
  gst: boolean;
  ewayBill: boolean;
  tds: boolean;
  tcs: boolean;
  incomeTax: boolean;
  inventory?: boolean;
  orderProcessing?: boolean;
  manufacturing: boolean;
  bom: boolean;
  jobWork: boolean;
  batchTracking: boolean;
  costingTracking?: boolean;
  financialAccountingAdvanced?: boolean;
  indAsStandards?: boolean;
  accountingStandardMode?: "IND_AS_IFRS" | "ICAI_AS" | "DUAL_MAP";
  gstr9AnnualEnabled?: boolean;
  annualTurnoverInr?: number;
  legalConstitution?: LegalConstitutionType;
  budgetControl?: boolean;
  importExport?: boolean;
  multiCurrencyEnabled?: boolean;
  form3cdAudit?: boolean;
  editLog?: boolean;
  payroll: boolean;
  /** Optional SAP OB52 Period Lock date (YYYY-MM-DD): freezes posting/alteration on or before this date. */
  booksLockedUntil?: string;
  legalName?: string;
  primaryCurrency?: CurrencySpec;
  logoDataUrl?: string;
  signatureDataUrl?: string;
  invoiceFormatConfig?: InvoiceFormatConfig;
  customInvoiceTemplates?: CustomInvoiceTemplateConfig[];
  voucherSeries?: ConfiguredVoucherSeriesSpec[];
  supplierItemAliases?: SupplierItemAliasSpec[];
  payrollConfig?: StatutoryPayrollConfig;
  gstTaxpayerProfile?: GstTaxpayerProfileType;
  gstFilingHistory?: GstFilingHistoryEntry[];
  gstStatusHistory?: GstStatusHistoryEntry[];
  /** Official GST registration effective date (ISO YYYY-MM-DD) used to block pre-registration API calls. */
  gstRegistrationDate?: string;
  businessNature?: BusinessNatureType;
  mixedGoodsPct?: number;
  mixedServicePct?: number;
  goodsSubType?: GoodsSubType;
  gstPortalUsername?: string;
  ewaySandboxMode?: boolean;
  ewayDefaultSupplyType?: "O" | "I";
  masterProfileHistory?: MasterProfileHistoryEntry[];
}

export const DEFAULT_ENTITY_FEATURE_FLAGS: EntityFeatureFlags = {
  gst: false,
  ewayBill: false,
  tds: false,
  tcs: false,
  incomeTax: false,
  inventory: true,
  orderProcessing: false,
  manufacturing: false,
  bom: false,
  jobWork: false,
  batchTracking: false,
  costingTracking: false,
  financialAccountingAdvanced: false,
  indAsStandards: false,
  multiCurrencyEnabled: false,
  accountingStandardMode: "DUAL_MAP",
  gstr9AnnualEnabled: true,
  legalConstitution: "PROPRIETORSHIP",
  editLog: true,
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
  const merged: EntityFeatureFlags = {
    ...DEFAULT_ENTITY_FEATURE_FLAGS,
    ...parsed,
    gst: typeof parsed.gst === "boolean" ? parsed.gst : Boolean(isGstRegistered),
    primaryCurrency:
      parsed.primaryCurrency && parsed.primaryCurrency.code
        ? parsed.primaryCurrency
        : DEFAULT_PRIMARY_CURRENCY,
  };
  if (requiresMandatoryEditLog(merged.legalConstitution)) {
    merged.editLog = true;
  }
  return merged;
}

/**
 * Resolves company GST registration status (ACTIVE | SUSPENDED | CANCELLED) for any given date.
 */
export function resolveGstRegistrationStatusForDate(
  flags: EntityFeatureFlags,
  dateStr: string
): GstRegistrationStatus {
  const list = flags.gstStatusHistory;
  if (!Array.isArray(list) || list.length === 0) {
    return flags.gst ? "ACTIVE" : "CANCELLED";
  }
  const d = (dateStr || "").slice(0, 10) || "9999-12-31";
  const sorted = [...list].sort((a, b) => (a.effectiveFrom || "").localeCompare(b.effectiveFrom || ""));
  let matched: GstStatusHistoryEntry | null = null;
  for (const row of sorted) {
    if ((!row.effectiveFrom || row.effectiveFrom <= d) && (!row.effectiveTo || row.effectiveTo >= d)) {
      matched = row;
    }
  }
  if (!matched && sorted.length > 0) {
    const prior = sorted.filter((r) => !r.effectiveFrom || r.effectiveFrom <= d);
    matched = prior.length > 0 ? prior[prior.length - 1] : sorted[0];
  }
  return matched?.status ?? (flags.gst ? "ACTIVE" : "CANCELLED");
}

/**
 * Default Supply Type ("Goods" vs "Services") inherited from Company Business Orientation.
 */
export function getDefaultCompanySupplyType(flags?: EntityFeatureFlags | null): "Goods" | "Services" {
  if (!flags) return "Goods";
  if (flags.businessNature === "SERVICES") return "Services";
  if (flags.businessNature === "MIXED") {
    const g = Number(flags.mixedGoodsPct ?? 50);
    const s = Number(flags.mixedServicePct ?? 50);
    return s > g ? "Services" : "Goods";
  }
  return "Goods";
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
