export type CustomsDocCategory = "IMPORT_BOE" | "EXPORT_SB" | "LOGISTICS" | "BANK_FEMA" | "DUTY_INCENTIVE";

export interface CustomsDocSchemaBlueprint {
  docCode: string;
  version: string;
  title: string;
  category: CustomsDocCategory;
  authority: "CBIC / ICEGATE" | "DGFT" | "AD BANK / RBI" | "CARRIER / CFS";
  legalRef: string;
  status: "ACTIVE" | "LEGACY";
  keyFields: string[];
  taxAndAccountingImpact: string;
  gstReturnLink: string;
  validationRules: string[];
}

export const CUSTOMS_DOC_SCHEMAS_SEED: CustomsDocSchemaBlueprint[] = [
  {
    docCode: "BOE_HOME_CONSUMPTION",
    version: "ICEGATE-v1.1",
    title: "Bill of Entry — Home Consumption (Form I)",
    category: "IMPORT_BOE",
    authority: "CBIC / ICEGATE",
    legalRef: "Sec 46 Customs Act, 1962",
    status: "ACTIVE",
    keyFields: ["portCode", "boeNo", "boeDate", "importerIec", "importerGstin", "adCode", "invoiceNo", "invoiceCurrency", "exchangeRate", "assessableValueInr", "bcdInr", "swsInr", "caidcOrOtherDutyInr", "igstInr", "fineInr", "interestInr", "penaltyInr", "totalDutyInr", "challanNo", "oocDate", "hsnCode", "cQty", "cUqc"],
    taxAndAccountingImpact: "BCD + SWS + AIDC capitalize into landed inventory cost; IGST (u/s 3(7) CTA) goes to Input IGST ITC; Fine/Penalty are non-allowable expenses (Sec 37(1) IT Act).",
    gstReturnLink: "GSTR-2B (IMPG) / GSTR-3B Table 4(A)(1)",
    validationRules: ["Assessable Value (INR) = CIF Forex × CBIC Exchange Rate", "SWS = 10% of BCD (unless exempted)", "IGST = (AV + BCD + SWS + AIDC) × GST Rate", "Total Duty = BCD + SWS + AIDC + IGST + Fine + Interest + Penalty"],
  },
  {
    docCode: "BOE_WAREHOUSING",
    version: "ICEGATE-v1.1",
    title: "Bill of Entry — Into-Bond Warehousing (Form II)",
    category: "IMPORT_BOE",
    authority: "CBIC / ICEGATE",
    legalRef: "Sec 46 & Sec 59 Customs Act, 1962",
    status: "ACTIVE",
    keyFields: ["portCode", "boeNo", "boeDate", "warehouseCode", "bondNo", "bondAmount", "assessableValueInr", "deferredDutyInr"],
    taxAndAccountingImpact: "No cash duty paid at bond entry; inventory tracked in Bonded Warehouse godown with deferred duty contingency.",
    gstReturnLink: "No GSTR-3B Table 4(A)(1) ITC until Ex-Bond filing",
    validationRules: ["Bond validity and warehouse license code required", "Zero IGST ITC allowed on Into-Bond BE"],
  },
  {
    docCode: "BOE_EX_BOND",
    version: "ICEGATE-v1.1",
    title: "Bill of Entry — Ex-Bond Clearance (Form III)",
    category: "IMPORT_BOE",
    authority: "CBIC / ICEGATE",
    legalRef: "Sec 68 & Sec 61 Customs Act, 1962",
    status: "ACTIVE",
    keyFields: ["portCode", "exBondBoeNo", "boeDate", "parentIntoBondBoeNo", "exchangeRate", "bcdInr", "swsInr", "igstInr", "interestSec61Inr", "challanNo", "oocDate"],
    taxAndAccountingImpact: "Duty crystallizes & IGST ITC unlocks on Ex-Bond date; Sec 61 interest charged if warehoused > 90 days.",
    gstReturnLink: "GSTR-2B (IMPG) / GSTR-3B Table 4(A)(1)",
    validationRules: ["Must link parent Into-Bond BE No.", "Verify 90-day interest exemption window u/s 61"],
  },
  {
    docCode: "BOE_COURIER",
    version: "ECCS-v1.0",
    title: "Courier Bill of Entry (CBE-XI / XII / XIII / XIV)",
    category: "IMPORT_BOE",
    authority: "CBIC / ICEGATE",
    legalRef: "Courier Imports & Exports Regulations, 2010",
    status: "ACTIVE",
    keyFields: ["cbeNo", "cbeDate", "hawbNo", "courierName", "importerIec", "importerGstin", "assessableValueInr", "bcdInr", "igstInr"],
    taxAndAccountingImpact: "CBE-XIII/XIV commercial imports eligible for Input IGST ITC once GSTIN matches ICEGATE/ECCS record.",
    gstReturnLink: "GSTR-3B Table 4(A)(1) (manual verify if missing in GSTR-2B)",
    validationRules: ["Ensure GSTIN + IEC appear on CBE for valid ITC"],
  },
  {
    docCode: "SHIPPING_BILL_FREE",
    version: "ICEGATE-SB-v1.1",
    title: "Shipping Bill — Export Free (White / LUT or IGST)",
    category: "EXPORT_SB",
    authority: "CBIC / ICEGATE",
    legalRef: "Sec 50 Customs Act, 1962 & Sec 16 IGST Act",
    status: "ACTIVE",
    keyFields: ["portCode", "sbNo", "sbDate", "exporterIec", "exporterGstin", "adCode", "invoiceNo", "currency", "exchangeRate", "fobValueForex", "fobValueInr", "lutArn", "igstPaidInr", "leoDate", "egmNo", "egmDate", "ritcHsnCode", "buyerCountry"],
    taxAndAccountingImpact: "Zero-rated export supply u/s 16 IGST Act. Sales recorded at CBIC/AS-11 exchange rate; exchange diff booked separately.",
    gstReturnLink: "GSTR-1 Table 6A (EXPWP / EXPWOP) + RFD-01 / Auto IGST Refund",
    validationRules: ["6-digit Port Code + 7-digit SB No. + SB Date mandatory for GSTR-1 Table 6A", "LEO (Let Export Order) & EGM must match invoice for IGST refund", "LUT ARN required for EXPWOP (without tax)"],
  },
  {
    docCode: "SHIPPING_BILL_DRAWBACK",
    version: "ICEGATE-SB-v1.1",
    title: "Shipping Bill — Drawback / RoDTEP / RoSCTL (Green)",
    category: "EXPORT_SB",
    authority: "CBIC / ICEGATE",
    legalRef: "Sec 75 Customs Act / CBIC RoDTEP Notification",
    status: "ACTIVE",
    keyFields: ["portCode", "sbNo", "sbDate", "dbkSrNo", "fobValueInr", "dbkAmountInr", "rodtepClaimFlag", "rodtepAmountInr", "rosctlAmountInr", "leoDate"],
    taxAndAccountingImpact: "DBK & RoDTEP/RoSCTL scrip accrued as Other Operating Income (Ind AS 20 / AS 12 Govt Grant) once LEO/realization reasonably assured.",
    gstReturnLink: "GSTR-1 Table 6A + Income Tax ICDS-VII disclosure",
    validationRules: ["DBK / RoDTEP rate cap check against FOB value", "Bank AD Code must be registered at port"],
  },
  {
    docCode: "SHIPPING_BILL_EPCG_AA",
    version: "ICEGATE-SB-v1.1",
    title: "Shipping Bill — Advance Authorization / EPCG / DEEC",
    category: "EXPORT_SB",
    authority: "CBIC / ICEGATE",
    legalRef: "Foreign Trade Policy (FTP 2023)",
    status: "ACTIVE",
    keyFields: ["portCode", "sbNo", "sbDate", "licenseNo", "licenseDate", "schemeCode", "fobValueForex", "fobValueInr", "eoCreditAmount"],
    taxAndAccountingImpact: "Reduces pending Export Obligation (EO); non-fulfillment creates contingent duty + interest liability disclosure in Sch-III notes.",
    gstReturnLink: "GSTR-1 Table 6A",
    validationRules: ["Scheme code must match DGFT Authorization No.", "Track FOB value against total EO commitment"],
  },
  {
    docCode: "COMMERCIAL_INVOICE_EXPORT",
    version: "FTP-v1.0",
    title: "Export / Import Commercial Invoice (Forex)",
    category: "EXPORT_SB",
    authority: "DGFT",
    legalRef: "CGST Rule 46 / FEMA Export Regulations",
    status: "ACTIVE",
    keyFields: ["invoiceNo", "invoiceDate", "exporterName", "consigneeName", "countryOfOrigin", "finalDestination", "incoterm", "currencyCode", "totalAmountForex", "freightForex", "insuranceForex", "lutArn"],
    taxAndAccountingImpact: "Records foreign trade debtor/creditor in original forex + INR conversion (AS-11 / Ind AS 21); FOB vs CIF affects assessable value / drawback.",
    gstReturnLink: "GSTR-1 Table 6A (Export) / BOE Reconciliation (Import)",
    validationRules: ["Must state Incoterm (FOB/CIF/CFR/EXW/DDP)", "Export LUT declaration wording if zero-rated without tax"],
  },
  {
    docCode: "PACKING_LIST",
    version: "STD-v1.0",
    title: "Packing List (Cartons, Net/Gross Wt, CBM)",
    category: "LOGISTICS",
    authority: "CARRIER / CFS",
    legalRef: "Customs Valuation & Logistics SOP",
    status: "ACTIVE",
    keyFields: ["invoiceNo", "containerNo", "sealNo", "cartons", "netWeightKg", "grossWeightKg", "cbm", "marksAndNumbers"],
    taxAndAccountingImpact: "TRACKING_SHEET only — NEVER double-posted as accounting voucher! Used to reconcile BOE/Invoice qty & freight allocation.",
    gstReturnLink: "Non-accounting reconciliation document",
    validationRules: ["Total qty & cartons must reconcile with Commercial Invoice & B/L", "Classify as TRACKING_SHEET in ERP uploader"],
  },
  {
    docCode: "BILL_OF_LADING",
    version: "BOL-v1.0",
    title: "Ocean Bill of Lading (MBL / HBL / Sea Waybill)",
    category: "LOGISTICS",
    authority: "CARRIER / CFS",
    legalRef: "Indian Carriage of Goods by Sea Act / Sec 30 Customs",
    status: "ACTIVE",
    keyFields: ["blNo", "blDate", "vesselName", "voyageNo", "portOfLoading", "portOfDischarge", "containerNo", "grossWeightKg", "freightTerms"],
    taxAndAccountingImpact: "TRACKING_SHEET (title document) — confirms date of transfer of risk/title (AS-9 / Ind AS 115) & Ocean Freight RCM check.",
    gstReturnLink: "Non-accounting (linked to BOE / E-Way Bill Trans Doc No.)",
    validationRules: ["Freight Prepaid vs Collect determines CIF adjustment in customs valuation"],
  },
  {
    docCode: "AIRWAY_BILL",
    version: "IATA-v1.0",
    title: "Airway Bill (MAWB / HAWB)",
    category: "LOGISTICS",
    authority: "CARRIER / CFS",
    legalRef: "IATA / Sec 30 Customs Act",
    status: "ACTIVE",
    keyFields: ["awbNo", "awbDate", "airlineCode", "flightNo", "airportOfDeparture", "airportOfDestination", "chargeableWeightKg"],
    taxAndAccountingImpact: "TRACKING_SHEET — proves export/import dispatch date; air freight capped at 20% of FOB for import customs valuation (Rule 10(2)).",
    gstReturnLink: "Linked to BOE / Shipping Bill",
    validationRules: ["Customs valuation caps air freight at 20% of FOB value"],
  },
  {
    docCode: "CERTIFICATE_OF_ORIGIN",
    version: "FTA-v1.0",
    title: "Certificate of Origin (Preferential FTA / Non-Pref)",
    category: "IMPORT_BOE",
    authority: "DGFT",
    legalRef: "CAROTAR Rules, 2020 (Sec 28DA Customs)",
    status: "ACTIVE",
    keyFields: ["cooNo", "issueDate", "exportingCountry", "ftaScheme", "originCriterion", "hsnCode", "preferentialBcdFlag"],
    taxAndAccountingImpact: "Determines preferential/nil BCD rate under ASEAN, UAE CEPA, Australia ECTA, Japan CEPA, etc.",
    gstReturnLink: "BOE Valuation & BCD Audit Support",
    validationRules: ["CAROTAR 2020 Form I origin record retention mandatory (5 yrs)"],
  },
  {
    docCode: "EBRC_FIRC",
    version: "DGFT-eBRC-v2",
    title: "Bank Realization Certificate (e-BRC) / FIRC / FIRA",
    category: "BANK_FEMA",
    authority: "AD BANK / RBI",
    legalRef: "FEMA Export Regulations & CGST Rule 89/96A",
    status: "ACTIVE",
    keyFields: ["ebrcNo", "realizationDate", "adBankCode", "sbNo", "sbDate", "fobValueInr", "realizedForex", "purposeCode", "bankChargesForex"],
    taxAndAccountingImpact: "Mandatory for RBI EDPMS closure (9-month rule) & GST export-of-services refund u/s 54; triggers realized forex gain/loss.",
    gstReturnLink: "RFD-01 (Export of Services Refund) / EDPMS Reconciliation",
    validationRules: ["Must realize within 9 months from export date (FEMA)", "Export of services refund invalid without FIRC/e-BRC linkage"],
  },
  {
    docCode: "IGM_EGM",
    version: "ICEGATE-v1.0",
    title: "Import / Export General Manifest (IGM / EGM)",
    category: "LOGISTICS",
    authority: "CBIC / ICEGATE",
    legalRef: "Sec 30 & Sec 41 Customs Act, 1962",
    status: "ACTIVE",
    keyFields: ["manifestNo", "manifestDate", "lineNo", "subLineNo", "portCode", "vesselOrFlight", "blOrSbRef"],
    taxAndAccountingImpact: "EGM filing confirms physical exit from India — hard prerequisite for ICEGATE IGST export refund clearance.",
    gstReturnLink: "ICEGATE Refund Error Code SB001/SB002/SB005 check",
    validationRules: ["Match SB No. + Port Code + Invoice No. against GSTR-1 Table 6A to clear SB005 mismatch"],
  },
  {
    docCode: "TR6_CUSTOMS_CHALLAN",
    version: "ECL-v1.0",
    title: "ICEGATE TR-6 / ECL Customs Duty Challan",
    category: "IMPORT_BOE",
    authority: "CBIC / ICEGATE",
    legalRef: "Sec 51A Customs Electronic Cash Ledger",
    status: "ACTIVE",
    keyFields: ["challanNo", "cin", "paymentDate", "portCode", "boeNo", "bcdAmount", "swsAmount", "aidcAmount", "igstAmount", "interestAmount", "totalAmount"],
    taxAndAccountingImpact: "Reconciles Bank Payment → Customs ECL / Duty Payable → Landed Cost + Input IGST ledger.",
    gstReturnLink: "BOE / GSTR-2B IMPG verification",
    validationRules: ["Total Challan = sum of BCD + SWS + AIDC + IGST + Interest/Fine"],
  },
  {
    docCode: "PORT_CHA_CFS_DEBIT",
    version: "GST-v1.0",
    title: "CHA / CFS / Freight Forwarder / Shipping Line Bill",
    category: "LOGISTICS",
    authority: "CARRIER / CFS",
    legalRef: "Sec 194C / 194I TDS & RCM GST",
    status: "ACTIVE",
    keyFields: ["vendorName", "vendorGstin", "invoiceNo", "invoiceDate", "blOrContainerRef", "taxableCharges", "pureAgentReimbursements", "cgst", "sgst", "igst", "tdsSection"],
    taxAndAccountingImpact: "Direct import charges allocate to landed cost (AS-2 / Ind AS 2); verify pure-agent exemption (Rule 33) vs taxable CHA service + TDS u/s 194C.",
    gstReturnLink: "GSTR-2B / GSTR-3B Table 4(A)(5) & TDS 26Q",
    validationRules: ["Separate statutory reimbursements (pure agent) from taxable agency fees before TDS/GST"],
  },
  {
    docCode: "INSURANCE_POLICY_MARINE",
    version: "STD-v1.0",
    title: "Marine Transit Insurance Policy / Certificate",
    category: "LOGISTICS",
    authority: "CBIC / ICEGATE",
    legalRef: "Customs Valuation Rule 10(2)(b)",
    status: "ACTIVE",
    keyFields: ["policyNo", "policyDate", "sumInsured", "premiumAmount", "invoiceRef", "voyageRoute"],
    taxAndAccountingImpact: "Actual premium added to customs valuation; if unascertainable, CBIC applies notional 1.125% of FOB value.",
    gstReturnLink: "GSTR-2B (Insurance ITC) & BOE valuation audit",
    validationRules: ["Flag 1.125% FOB notional addition when actual insurance missing on FOB BOE"],
  },
  {
    docCode: "LICENSE_EPCG_AA_RODTEP",
    version: "DGFT-v1.0",
    title: "DGFT Authorization / RoDTEP / RoSCTL Duty Credit Scrip",
    category: "DUTY_INCENTIVE",
    authority: "DGFT",
    legalRef: "Foreign Trade Policy 2023",
    status: "ACTIVE",
    keyFields: ["scripOrLicenseNo", "issueDate", "expiryDate", "schemeType", "dutyCreditInr", "exportObligationUsd", "utilizedAmountInr"],
    taxAndAccountingImpact: "RoDTEP/RoSCTL scrip recognized as asset (Duty Credit Receivable); sale/transfer is GST-exempt (HSN 4907) — check Rule 42/43 reversal impact.",
    gstReturnLink: "GSTR-1 Table 8 (Exempt sale of scrip HSN 4907)",
    validationRules: ["Track expiry date & unfulfilled Export Obligation (contingent liability note)"],
  },
];

export function classifyCustomsDocByText(
  text: string,
  fileName = ""
): { docCode: string; label: string; isTrackingOnly: boolean } | null {
  const hay = `${fileName} ${text}`.toUpperCase();
  if (/SHIPPING\s*BILL|LET\s*EXPORT\s*ORDER|\bLEO\s*DATE\b|\bEGM\s*NO\b/.test(hay)) {
    if (/DRAWBACK|\bDBK\b|\bRODTEP\b|\bROSCTL\b/.test(hay)) {
      return { docCode: "SHIPPING_BILL_DRAWBACK", label: "Export Shipping Bill (DBK / RoDTEP)", isTrackingOnly: false };
    }
    if (/\bEPCG\b|\bDEEC\b|ADVANCE\s*AUTH/.test(hay)) {
      return { docCode: "SHIPPING_BILL_EPCG_AA", label: "Export Shipping Bill (EPCG / Advance Auth)", isTrackingOnly: false };
    }
    return { docCode: "SHIPPING_BILL_FREE", label: "Export Shipping Bill (Free / LUT / IGST)", isTrackingOnly: false };
  }
  if (/EX[\s-]*BOND\s*B(?:ILL\s*OF\s*ENTRY|E)\b/.test(hay)) {
    return { docCode: "BOE_EX_BOND", label: "Bill of Entry — Ex-Bond (Form III)", isTrackingOnly: false };
  }
  if (/INTO[\s-]*BOND|WAREHOUSING\s*B(?:ILL\s*OF\s*ENTRY|E)\b/.test(hay)) {
    return { docCode: "BOE_WAREHOUSING", label: "Bill of Entry — Into-Bond (Form II)", isTrackingOnly: false };
  }
  if (/\bCBE[\s-]*(?:XI|XII|XIII|XIV)\b|COURIER\s*BILL\s*OF\s*ENTRY/.test(hay)) {
    return { docCode: "BOE_COURIER", label: "Courier Bill of Entry (CBE)", isTrackingOnly: false };
  }
  if (/BILL\s*OF\s*ENTRY|INDIAN\s*CUSTOMS\s*EDI|ICEGATE|\bOOC\s*DATE\b|\bASSESSABLE\s*VALUE\b/.test(hay)) {
    return { docCode: "BOE_HOME_CONSUMPTION", label: "Bill of Entry — Home Consumption (Form I)", isTrackingOnly: false };
  }
  if (/\bE[\s-]*BRC\b|BANK\s*REALIZATION\s*CERTIFICATE|\bFIRC\b|\bFIRA\b/.test(hay)) {
    return { docCode: "EBRC_FIRC", label: "Bank Realization Certificate (e-BRC / FIRC)", isTrackingOnly: true };
  }
  if (/CERTIFICATE\s*OF\s*ORIGIN|\bCAROTAR\b/.test(hay)) {
    return { docCode: "CERTIFICATE_OF_ORIGIN", label: "Certificate of Origin (FTA / Non-Pref)", isTrackingOnly: true };
  }
  if (/TR[\s-]*6\s*CHALLAN|CUSTOMS\s*DUTY\s*CHALLAN|\bECL\s*CHALLAN\b/.test(hay)) {
    return { docCode: "TR6_CUSTOMS_CHALLAN", label: "ICEGATE TR-6 / ECL Duty Challan", isTrackingOnly: false };
  }
  if (/AIR\s*WAY\s*BILL|\bMAWB\b|\bHAWB\b/.test(hay)) {
    return { docCode: "AIRWAY_BILL", label: "Airway Bill (MAWB / HAWB)", isTrackingOnly: true };
  }
  if (/BILL\s*OF\s*LADING|\bMBL\b|\bHBL\b|SEA\s*WAYBILL/.test(hay)) {
    return { docCode: "BILL_OF_LADING", label: "Ocean Bill of Lading (B/L)", isTrackingOnly: true };
  }
  if (/PACKING\s*LIST/.test(hay)) {
    return { docCode: "PACKING_LIST", label: "Packing List (Tracking Only)", isTrackingOnly: true };
  }
  if (/\bRODTEP\b|\bROSCTL\b|DUTY\s*CREDIT\s*SCRIP/.test(hay)) {
    return { docCode: "LICENSE_EPCG_AA_RODTEP", label: "DGFT Duty Credit Scrip / License", isTrackingOnly: true };
  }
  if (/\bIGM\b|\bEGM\b|GENERAL\s*MANIFEST/.test(hay)) {
    return { docCode: "IGM_EGM", label: "Import / Export General Manifest", isTrackingOnly: true };
  }
  return null;
}

// ==================== IMPORTED STRUCTURAL CUSTOMS KNOWLEDGE (FROM ETA-USI READ-ONLY) ====================
export const PACKING_LIST_CANONICAL_FIELDS = [
  "description",
  "chinese_name",
  "mark",
  "receipt",
  "material",
  "model_no",
  "ctn",
  "qty_per_ctn",
  "qty",
  "uqc",
  "net_wt_kg",
  "gross_wt_kg",
  "cbm",
  "unit_price_usd",
  "amount_usd",
  "hsn_code",
] as const;

export const CUSTOMS_VOLUMETRIC_SPEC = {
  minDensityKgPerCbm: 60.0,
  maxDensityKgPerCbm: 950.0,
  defaultDensityKgPerCbm: 245.0,
} as const;

export function normalizeCustomsUqc(value: string | null | undefined): string {
  const raw = String(value || "PCS").trim().toUpperCase();
  if (["PC", "PCS", "PIECE", "PIECES", "NO", "NOS", "个", "件", "只"].includes(raw)) return "PCS";
  if (["KG", "KGS", "KILOGRAM", "公斤"].includes(raw)) return "KGS";
  if (["DOZ", "DOZEN", "打"].includes(raw)) return "DOZ";
  return raw || "PCS";
}

export function computeCustomsVolumetricCost(params: {
  totalDutyInr: number;
  qtyKgs: number;
  grossWeightKg?: number;
  cbm?: number;
}): {
  densityKgPerCbm: number;
  costPerKg: number;
  costPerCbm: number;
} {
  const qty = Math.max(0, Number(params.qtyKgs) || 0);
  const duty = Math.max(0, Number(params.totalDutyInr) || 0);
  const gw = Math.max(0, Number(params.grossWeightKg) || 0);
  const vol = Math.max(0, Number(params.cbm) || 0);
  const rawDensity = vol > 0 && gw > 0 ? gw / vol : CUSTOMS_VOLUMETRIC_SPEC.defaultDensityKgPerCbm;
  const densityKgPerCbm = Math.min(
    CUSTOMS_VOLUMETRIC_SPEC.maxDensityKgPerCbm,
    Math.max(CUSTOMS_VOLUMETRIC_SPEC.minDensityKgPerCbm, rawDensity)
  );
  const costPerKg = qty > 0 ? duty / qty : 0;
  const costPerCbm = vol > 0 && duty > 0 ? duty / vol : costPerKg * densityKgPerCbm;
  return {
    densityKgPerCbm: Math.round(densityKgPerCbm * 100) / 100,
    costPerKg: Math.round(costPerKg * 100) / 100,
    costPerCbm: Math.round(costPerCbm * 100) / 100,
  };
}

