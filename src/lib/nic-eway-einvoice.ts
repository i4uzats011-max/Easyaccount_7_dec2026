/**
 * Shared NIC E-Way Bill (v1.0.0621) & E-Invoice IRP (v1.1) Compliance Engine.
 * Pure TypeScript — safe in BOTH Client Components and Server API Routes.
 * Prevents the #1 real-world rejection codes (invalid UQC, odd-paisa GST split mismatch,
 * docNo > 16 chars, missing Addr1/Loc >= 3 chars, missing HSN, missing Part-B vehicle/TRANSIN,
 * Export PIN 999999 / State 96, Import State 99, dropped transporterId/LR, auth/distance retries).
 */
import { verifyGstinChecksum } from "./gstin-utils";
import { indianPincodeToState, isValidIndianPincode, normalizePincode } from "./pincode-utils";

export function round2(n: number): number {
  const v = Number(n);
  return Number.isFinite(v) ? Number(v.toFixed(2)) : 0;
}

export function todayDmyIst(): string {
  const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
  return `${String(ist.getUTCDate()).padStart(2, "0")}/${String(ist.getUTCMonth() + 1).padStart(2, "0")}/${ist.getUTCFullYear()}`;
}

export function toDmyDateIst(raw?: string | null): string {
  const s = String(raw ?? "").trim();
  const dmy = s.match(/^(0[1-9]|[12]\d|3[01])\/(0[1-9]|1[0-2])\/(20\d{2})$/);
  if (dmy) {
    const dt = new Date(Date.UTC(Number(dmy[3]), Number(dmy[2]) - 1, Number(dmy[1])));
    if (
      dt.getUTCFullYear() === Number(dmy[3]) &&
      dt.getUTCMonth() === Number(dmy[2]) - 1 &&
      dt.getUTCDate() === Number(dmy[1])
    ) {
      return s;
    }
  }
  const dmyDash = s.match(/^(0[1-9]|[12]\d|3[01])-(0[1-9]|1[0-2])-(20\d{2})$/);
  if (dmyDash) return `${dmyDash[1]}/${dmyDash[2]}/${dmyDash[3]}`;
  const iso = s.match(/^(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  return todayDmyIst();
}

const NIC_UQC_MAP: Record<string, string> = {
  PC: "PCS",
  PCS: "PCS",
  PIECE: "PCS",
  PIECES: "PCS",
  NO: "NOS",
  NOS: "NOS",
  NUM: "NOS",
  NUMBER: "NOS",
  NUMBERS: "NOS",
  UNIT: "UNT",
  UNITS: "UNT",
  UNT: "UNT",
  KG: "KGS",
  KGS: "KGS",
  KILO: "KGS",
  KILOGRAM: "KGS",
  KILOGRAMS: "KGS",
  GM: "GMS",
  GMS: "GMS",
  GRAM: "GMS",
  GRAMS: "GMS",
  LTR: "LTR",
  LTRS: "LTR",
  LIT: "LTR",
  LITER: "LTR",
  LITRE: "LTR",
  LITERS: "LTR",
  LITRES: "LTR",
  ML: "MLT",
  MLT: "MLT",
  MTR: "MTR",
  MTRS: "MTR",
  METER: "MTR",
  METRE: "MTR",
  METERS: "MTR",
  METRES: "MTR",
  CM: "CMS",
  CMS: "CMS",
  BOX: "BOX",
  BOXES: "BOX",
  BXS: "BOX",
  BAG: "BAG",
  BAGS: "BAG",
  BGS: "BAG",
  BAL: "BAL",
  BALE: "BAL",
  BDL: "BDL",
  BUNDLE: "BDL",
  BTL: "BTL",
  BOTTLE: "BTL",
  BOTTLES: "BTL",
  CAN: "CAN",
  CANS: "CAN",
  CTN: "CTN",
  CARTON: "CTN",
  CARTONS: "CTN",
  CRTN: "CTN",
  DOZ: "DOZ",
  DOZEN: "DOZ",
  DARJAN: "DOZ",
  DRM: "DRM",
  DRUM: "DRM",
  GRS: "GGK",
  GROSS: "GGK",
  GGK: "GGK",
  KLR: "KLR",
  KME: "KME",
  PAC: "PAC",
  PKT: "PAC",
  PACK: "PAC",
  PACKET: "PAC",
  PACKETS: "PAC",
  PRS: "PRS",
  PAIR: "PRS",
  PAIRS: "PRS",
  QTL: "QTL",
  QUINTAL: "QTL",
  ROL: "ROL",
  ROLL: "ROL",
  ROLLS: "ROL",
  SET: "SET",
  SETS: "SET",
  SQF: "SQF",
  SQFT: "SQF",
  SQM: "SQM",
  SQMTR: "SQM",
  SQY: "SQY",
  TBS: "TBS",
  TUB: "TUB",
  TGM: "TGM",
  THD: "THD",
  TON: "TON",
  TONNE: "TON",
  MT: "MTS",
  MTS: "MTS",
  MTON: "MTS",
  YDS: "YDS",
  YARD: "YDS",
  YARDS: "YDS",
  OTH: "OTH",
  OTHER: "OTH",
  OTHERS: "OTH",
};

const VALID_NIC_UQC_SET = new Set([
  "BAG", "BAL", "BDL", "BKL", "BOU", "BOX", "BTL", "BUN", "CAN", "CBM", "CCM",
  "CMS", "CTN", "DOZ", "DRM", "GGK", "GMS", "GRS", "GYD", "KGS", "KLR", "KME",
  "LTR", "MLT", "MTR", "MTS", "NOS", "OTH", "PAC", "PCS", "PRS", "QTL", "ROL",
  "SET", "SQF", "SQM", "SQY", "TBS", "TGM", "THD", "TON", "TUB", "UGS", "UNT", "YDS",
]);

/** Converts any free-text ERP/Tally unit name to a strict official NIC 3-letter UQC code. */
export function normalizeNicUqc(raw?: string | null): string {
  const cleaned = String(raw ?? "")
    .replace(/[\u0000-\u001F\u007F]+/g, "")
    .replace(/[^A-Za-z]/g, "")
    .toUpperCase();
  if (!cleaned) return "NOS";
  if (NIC_UQC_MAP[cleaned]) return NIC_UQC_MAP[cleaned];
  const three = cleaned.slice(0, 3);
  if (VALID_NIC_UQC_SET.has(three)) return three;
  return "OTH";
}

/** Sanitizes document number strictly to NIC Rule 46(b) / IRP rules (max 16 chars, alphanumeric + / -). */
export function sanitizeNicDocNo(raw?: string | null): string {
  let cleaned = String(raw ?? "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "")
    .replace(/[^A-Z0-9/\-]/g, "");
  cleaned = cleaned.replace(/^[/\-]+/, "").replace(/[/\-]+$/, "");
  if (cleaned.length > 16) {
    // Keep prefix + trailing uniqueness digits so truncated invoice numbers stay distinct
    cleaned = cleaned.slice(0, 5) + cleaned.slice(-11);
  }
  return cleaned;
}

export function sanitizeNicText(raw?: string | null, maxLen = 100): string {
  return String(raw ?? "")
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

/** Strips spaces/hyphens and uppercases an Indian RC vehicle number. */
export function sanitizeNicVehicleNo(raw?: string | null): string {
  return String(raw ?? "")
    .replace(/[^A-Za-z0-9]/g, "")
    .toUpperCase()
    .slice(0, 15);
}

/**
 * Validates standard Indian RC, Bharat (BH) Series, Temporary RC (TR), and defence/diplomatic formats
 * accepted by the NIC E-Way Bill portal.
 */
export function isValidNicVehicleNo(raw?: string | null): boolean {
  const clean = sanitizeNicVehicleNo(raw);
  if (!clean) return false;
  return (
    /^[A-Z]{2}\d{1,2}[A-Z]{0,3}\d{1,4}$/.test(clean) || // Standard state RC (e.g. DL01AB1234, MH12A123)
    /^\d{2}BH\d{4}[A-Z]{1,2}$/.test(clean) || // Bharat Series (e.g. 22BH1234AA)
    /^TR[A-Z0-9]{4,12}$/.test(clean) || // Temporary RC
    /^[A-Z]{2}\d{2}T\d{4}$/.test(clean)
  );
}

/** Validates 15-char GSTIN or NIC TRANSIN ID (e.g. 88... or state-code format). */
export function isValidNicTransporterId(raw?: string | null): boolean {
  const clean = String(raw ?? "").trim().toUpperCase();
  if (clean.length !== 15) return false;
  if (clean.startsWith("88")) return /^88[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(clean);
  return verifyGstinChecksum(clean);
}

/** Single source of truth for whether an entity has permanently saved NIC/GSP API login credentials. */
export function hasRequiredEwayCreds(
  entity?: {
    eway_username?: string | null;
    eway_password_enc?: string | null;
  } | null
): boolean {
  return Boolean(entity?.eway_username?.trim() && entity?.eway_password_enc);
}

/** Equal half-rate GST split (`cgst === sgst` always — prevents ₹0.01 CGST/SGST skew and IRP mismatch). */
export function splitGstExact(
  taxableAmount: number,
  gstRatePct: number,
  isInterState: boolean
): { totalGst: number; igst: number; cgst: number; sgst: number } {
  const taxable = round2(taxableAmount);
  const rate = Number.isFinite(gstRatePct) && gstRatePct >= 0 ? gstRatePct : 0;
  if (isInterState) {
    const igst = round2((taxable * rate) / 100);
    return { totalGst: igst, igst, cgst: 0, sgst: 0 };
  }
  const half = round2((taxable * (rate / 2)) / 100);
  return { totalGst: round2(half * 2), igst: 0, cgst: half, sgst: half };
}

/** Resolves 2-digit GST state code (01–38 or 96/99) from explicit code, GSTIN, or 6-digit PIN. */
export function resolveNicStateCode(opts: {
  explicitCode?: number | string | null;
  gstin?: string | null;
  pincode?: string | number | null;
  isForeign?: boolean;
  isImportOrigin?: boolean;
}): number {
  if (opts.isImportOrigin) return 99;
  if (opts.isForeign) return 96;
  const exp = Number(opts.explicitCode);
  if (Number.isInteger(exp) && ((exp >= 1 && exp <= 38) || exp === 96 || exp === 99)) {
    return exp;
  }
  const g = String(opts.gstin ?? "").trim().toUpperCase();
  if (/^\d{2}/.test(g)) {
    const gc = Number(g.slice(0, 2));
    if (gc >= 1 && gc <= 38) return gc;
  }
  const pin = normalizePincode(opts.pincode);
  if (isValidIndianPincode(pin)) {
    return indianPincodeToState(pin)?.stateCode ?? 0;
  }
  return 0;
}

export interface ParsedNicError {
  message: string;
  errorCodes: string[];
  needsCredentials: boolean;
  isDistanceMismatch: boolean;
  suggestedDistanceKm: number | null;
  isDuplicateDoc: boolean;
}

/** Extracts clear NIC/IRP/GSP error details and flags credential or distance auto-recovery triggers. */
export function parseNicGspError(data: unknown, httpStatus = 0): ParsedNicError {
  const rec = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const nested = (rec.data && typeof rec.data === "object" ? rec.data : {}) as Record<string, unknown>;
  const resultObj = (rec.result && typeof rec.result === "object" ? rec.result : {}) as Record<string, unknown>;

  const parts: string[] = [];
  const codes: string[] = [];

  const collectErrors = (arr: unknown) => {
    if (!Array.isArray(arr)) return;
    for (const entry of arr) {
      if (typeof entry === "string" && entry.trim()) {
        parts.push(entry.trim());
      } else if (entry && typeof entry === "object") {
        const eo = entry as Record<string, unknown>;
        const code = String(eo.ErrorCode ?? eo.errorCode ?? eo.code ?? "").trim();
        const msg = String(eo.ErrorMessage ?? eo.errorMessage ?? eo.Desc ?? eo.desc ?? eo.message ?? "").trim();
        if (code) codes.push(code);
        if (msg) parts.push(code ? `[${code}] ${msg}` : msg);
      }
    }
  };

  collectErrors(rec.ErrorDetails ?? rec.errorDetails ?? nested.ErrorDetails ?? nested.errorDetails ?? resultObj.ErrorDetails);
  collectErrors(rec.InfoDtls ?? nested.InfoDtls ?? rec.info);

  const rawCode = String(rec.errorCodes ?? nested.errorCodes ?? rec.code ?? nested.code ?? "").trim();
  if (rawCode && rawCode !== "0" && rawCode !== "200") codes.push(rawCode);

  for (const cand of [
    rec.message,
    rec.error,
    rec.status_desc,
    rec.errorMessage,
    nested.message,
    nested.error,
    nested.status_desc,
    resultObj.message,
    resultObj.error,
  ]) {
    if (typeof cand === "string" && cand.trim() && !parts.includes(cand.trim())) {
      parts.push(cand.trim());
    }
  }

  const message =
    parts.join(" | ").trim() ||
    (httpStatus >= 400 ? `GSP / NIC portal error (HTTP ${httpStatus})` : "");

  const lower = message.toLowerCase();
  const needsCredentials =
    httpStatus === 401 ||
    httpStatus === 403 ||
    codes.some((c) => /^(10[0-9]|11[0-9]|238|239|1005|1006|1007|1008|1010|AUTH)/i.test(c)) ||
    /(invalid\s*(?:user|pass|cred|api\s*key|client|token|login)|auth(?:entication|orization)?\s*fail|unauthoriz|forbidden|missing.*(?:username|password|api\s*key)|einv_username|gstin_username|session\s*expired|wrong\s*password)/i.test(
      lower
    );

  const isDistanceMismatch =
    codes.some((c) => /^(70[0-9]|71[0-9]|4013|4014|4015|4016|4017)$/i.test(c)) ||
    /(?:distance.*(?:pincode|pin\s*code|between|limit|exceed|invalid|variance|not\s*match|4000|calculated|approx)|\bpin(?:code)?\b.*distance)/i.test(
      lower
    );

  let suggestedDistanceKm: number | null = null;
  if (isDistanceMismatch) {
    // Strip 6-digit Indian pincodes first so substrings like "d[is]tance ... 110001" never capture 1100!
    const withoutPins = message.replace(/\b[1-9]\d{5}\b/g, " ");
    const kmExplicit = withoutPins.match(/\b(\d{1,4})\s*(?:km|kms)\b/i);
    const fallbackNum = withoutPins.match(
      /\b(?:is|approx(?:imate)?|actual|calculated|suggested|allowed|nic)\b[^0-9]{0,24}(\d{1,4})\b/i
    );
    const rawMatch = kmExplicit?.[1] ?? fallbackNum?.[1];
    if (rawMatch) {
      const km = Number(rawMatch);
      if (Number.isFinite(km) && km >= 1 && km <= 4000) suggestedDistanceKm = Math.round(km);
    }
  }

  const isDuplicateDoc =
    codes.some((c) => /^(2150|2278|604|617)$/i.test(c)) ||
    /(duplicate\s*(?:irn|doc|document|e-?way|invoice)|already\s*generated)/i.test(lower);

  return {
    message,
    errorCodes: Array.from(new Set(codes)),
    needsCredentials,
    isDistanceMismatch,
    suggestedDistanceKm,
    isDuplicateDoc,
  };
}

export function extractEwbFromResponse(data: unknown): {
  ewayBillNo: string;
  ewayDate: string;
  ewayValidUntil: string;
  ewayQrPayload: string;
} {
  const rec = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const inner = (rec.data && typeof rec.data === "object" ? rec.data : {}) as Record<string, unknown>;
  const resObj = (rec.result && typeof rec.result === "object" ? rec.result : {}) as Record<string, unknown>;
  const pick = (...vals: unknown[]) =>
    String(vals.find((v) => v !== undefined && v !== null && String(v).trim() !== "") ?? "").trim();
  return {
    ewayBillNo: pick(
      rec.ewayBillNo, rec.ewaybill_no, rec.eway_bill_no, rec.ewaybillNo, rec.ewb_no, rec.ewbNo, rec.EwbNo,
      inner.ewayBillNo, inner.ewaybill_no, inner.eway_bill_no, inner.ewaybillNo, inner.ewb_no, inner.ewbNo, inner.EwbNo,
      resObj.ewayBillNo, resObj.ewaybill_no, resObj.eway_bill_no, resObj.ewaybillNo, resObj.ewb_no, resObj.ewbNo, resObj.EwbNo
    ),
    ewayDate: pick(
      rec.ewayBillDate, rec.ewaybill_date, rec.eway_bill_date, rec.ewaybillDate, rec.ewb_dt, rec.ewbDt, rec.EwbDt,
      inner.ewayBillDate, inner.ewaybill_date, inner.eway_bill_date, inner.ewaybillDate, inner.ewb_dt, inner.ewbDt, inner.EwbDt,
      resObj.ewayBillDate, resObj.ewaybill_date, resObj.eway_bill_date, resObj.ewaybillDate, resObj.ewb_dt, resObj.ewbDt, resObj.EwbDt
    ),
    ewayValidUntil: pick(
      rec.validUpto, rec.valid_upto, rec.validUntil, rec.valid_until, rec.ewb_valid_till, rec.EwbValidTill,
      inner.validUpto, inner.valid_upto, inner.validUntil, inner.valid_until, inner.ewb_valid_till, inner.EwbValidTill,
      resObj.validUpto, resObj.valid_upto, resObj.validUntil, resObj.valid_until, resObj.ewb_valid_till, resObj.EwbValidTill
    ),
    ewayQrPayload: pick(
      rec.qrCode, rec.qr_code, rec.ewayQrPayload, rec.eway_qr_payload,
      inner.qrCode, inner.qr_code, inner.ewayQrPayload,
      resObj.qrCode, resObj.qr_code
    ),
  };
}

export function extractEinvoiceFromResponse(data: unknown): {
  irn: string;
  ackNo: string;
  ackDt: string;
  signedQr: string;
  signedInvoice: string;
  ewbNo: string;
  ewbDt: string;
  ewbValidTill: string;
} {
  const rec = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const inner = (rec.data && typeof rec.data === "object" ? rec.data : {}) as Record<string, unknown>;
  const resObj = (rec.result && typeof rec.result === "object" ? rec.result : {}) as Record<string, unknown>;
  const pick = (...vals: unknown[]) => String(vals.find((v) => v !== undefined && v !== null && String(v).trim() !== "") ?? "").trim();
  return {
    irn: pick(rec.Irn, rec.irn, rec.irnNo, rec.irn_no, inner.Irn, inner.irn, inner.irn_no, resObj.Irn, resObj.irn),
    ackNo: pick(rec.AckNo, rec.ackNo, rec.ack_no, inner.AckNo, inner.ackNo, inner.ack_no, resObj.AckNo, resObj.ackNo),
    ackDt: pick(rec.AckDt, rec.ackDt, rec.ack_dt, inner.AckDt, inner.ackDt, inner.ack_dt, resObj.AckDt, resObj.ackDt),
    signedQr: pick(
      rec.SignedQRCode, rec.signedQr, rec.signedQRCode, rec.signed_qr, rec.signed_qr_code,
      inner.SignedQRCode, inner.signed_qr, inner.signed_qr_code,
      resObj.SignedQRCode, resObj.signed_qr
    ),
    signedInvoice: pick(
      rec.SignedInvoice, rec.signedInvoice, rec.signed_invoice,
      inner.SignedInvoice, inner.signed_invoice,
      resObj.SignedInvoice, resObj.signed_invoice
    ),
    ewbNo: pick(
      rec.EwbNo, rec.ewb_no, rec.ewayBillNo, rec.ewaybill_no, rec.eway_bill_no,
      inner.EwbNo, inner.ewb_no, inner.ewayBillNo, inner.ewaybill_no,
      resObj.EwbNo, resObj.ewb_no, resObj.ewaybill_no
    ),
    ewbDt: pick(
      rec.EwbDt, rec.ewb_dt, rec.ewayBillDate, rec.ewaybill_date,
      inner.EwbDt, inner.ewb_dt, inner.ewaybill_date,
      resObj.EwbDt, resObj.ewb_dt, resObj.ewaybill_date
    ),
    ewbValidTill: pick(
      rec.EwbValidTill, rec.ewb_valid_till, rec.validUpto, rec.valid_upto,
      inner.EwbValidTill, inner.ewb_valid_till, inner.valid_upto,
      resObj.EwbValidTill, resObj.ewb_valid_till, resObj.valid_upto
    ),
  };
}

export interface PreflightCheckResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

export function validateEwayPreflight(input: {
  supplyType: "O" | "I";
  subSupplyType: string | number;
  subSupplyDesc?: string;
  docType: string;
  docNo: string;
  docDate: string;
  fromGstin: string;
  fromAddr1?: string;
  fromPlace?: string;
  fromPincode?: string | number;
  fromStateCode: number;
  toGstin: string;
  toAddr1?: string;
  toPlace?: string;
  toPincode?: string | number;
  toStateCode: number;
  transMode: string;
  partAOnly?: boolean;
  transDistance: number;
  vehicleNo?: string;
  transporterId?: string;
  transDocNo?: string;
  items: Array<{ hsnCode: string | number; taxableAmount: number; productName?: string }>;
}): PreflightCheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  const docNo = sanitizeNicDocNo(input.docNo);
  if (!docNo) errors.push("Document / Invoice No. is required (max 16 chars, A-Z / 0-9 / '-' / '/').");
  if (!/^(0[1-9]|[12]\d|3[01])\/(0[1-9]|1[0-2])\/20\d{2}$/.test(input.docDate)) {
    errors.push("Document Date must be a valid DD/MM/YYYY date.");
  }

  const subType = String(input.subSupplyType);
  if (subType === "8" && sanitizeNicText(input.subSupplyDesc, 20).length < 3) {
    errors.push("Sub-Supply Description (min 3 chars) is mandatory when Sub-Supply Type is 'Others (8)'.");
  }

  const fg = String(input.fromGstin || "").trim().toUpperCase();
  const tg = String(input.toGstin || "").trim().toUpperCase();
  if (fg && fg !== "URP" && !verifyGstinChecksum(fg)) {
    errors.push(`From GSTIN (${fg}) failed 15-char checksum verification.`);
  }
  if (tg && tg !== "URP" && !verifyGstinChecksum(tg)) {
    errors.push(`To GSTIN (${tg}) failed 15-char checksum verification.`);
  }

  const fromPin = normalizePincode(input.fromPincode);
  const toPin = normalizePincode(input.toPincode);
  if (!isValidIndianPincode(fromPin)) {
    errors.push("Valid 6-digit Dispatch From Pincode is required.");
  }
  if (!isValidIndianPincode(toPin)) {
    errors.push("Valid 6-digit Ship To Pincode is required.");
  }
  if (input.fromStateCode <= 0) errors.push("From State Code could not be determined — check From GSTIN or PIN.");
  if (input.toStateCode <= 0) errors.push("To State Code could not be determined — check To GSTIN or PIN.");

  if (sanitizeNicText(input.fromAddr1, 120).length < 3) {
    warnings.push("Dispatch From Address is short/blank (<3 chars) — add complete street address to avoid NIC check alerts.");
  }
  if (sanitizeNicText(input.toAddr1, 120).length < 3) {
    warnings.push("Ship To Address is short/blank (<3 chars) — add complete delivery address.");
  }
  if (sanitizeNicText(input.fromPlace, 50).length < 3) {
    errors.push("Dispatch From Place / City (min 3 chars) is required.");
  }
  if (sanitizeNicText(input.toPlace, 50).length < 3) {
    errors.push("Ship To Place / City (min 3 chars) is required.");
  }

  const dist = Number(input.transDistance);
  if (!Number.isFinite(dist) || dist < 0 || dist > 4000) {
    errors.push("Transport Distance must be between 0 (NIC auto) and 4,000 km.");
  }

  const veh = input.partAOnly ? "" : sanitizeNicVehicleNo(input.vehicleNo);
  const transId = String(input.transporterId || "").trim().toUpperCase();
  if (veh && !isValidNicVehicleNo(veh)) {
    errors.push(`Vehicle No. "${veh}" is invalid (expected e.g. DL01AB1234 or 22BH1234AA).`);
  }
  if (transId && !isValidNicTransporterId(transId)) {
    errors.push(`Transporter ID / GSTIN "${transId}" is invalid (expected 15-char GSTIN or TRANSIN).`);
  }
  if (input.partAOnly) {
    if (!transId) {
      errors.push("Enter a valid 15-char Transporter ID / GSTIN to generate an E-Way Bill without Vehicle No. (Part-A Only).");
    }
  } else if (String(input.transMode) === "1" && !veh && !transId) {
    errors.push("Road E-Way Bill requires either Vehicle No. (Part-B) OR 15-char Transporter ID (Part-A only).");
  } else if (["2", "3", "4"].includes(String(input.transMode)) && !String(input.transDocNo || "").trim() && !transId) {
    errors.push("Rail / Air / Ship E-Way Bill requires Transport Doc No. (RR/AWB/BL) or Transporter ID.");
  }

  if (input.items.length === 0) {
    errors.push("At least one goods line item is required for E-Way Bill.");
  } else {
    const missingHsn = input.items.filter((it) => {
      const digits = String(it.hsnCode || "").replace(/\D/g, "");
      return digits.length < 4 || digits === "0000";
    });
    if (missingHsn.length > 0) {
      errors.push(
        `Missing valid 4–8 digit HSN code on ${missingHsn.length} item(s): ${missingHsn
          .slice(0, 3)
          .map((x) => x.productName || "Item")
          .join(", ")}.`
      );
    }
    if (input.items.every((it) => (Number(it.taxableAmount) || 0) <= 0)) {
      errors.push("Total taxable consignment value must be greater than ₹0.");
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

export interface NicEinvoiceBuildInput {
  supTyp?: "B2B" | "SEZWP" | "SEZWOP" | "EXPWP" | "EXPWOP" | "DEXP";
  isRcm?: boolean;
  igstOnIntra?: boolean;
  docType?: "INV" | "CRN" | "DBN";
  docNo: string;
  docDate?: string; // ISO or DD/MM/YYYY
  sellerGstin: string;
  sellerName: string;
  sellerTradeName?: string;
  sellerAddr1: string;
  sellerAddr2?: string;
  sellerPlace: string;
  sellerPincode: string | number;
  sellerStateCode?: number | string;
  buyerGstin: string;
  buyerName: string;
  buyerTradeName?: string;
  buyerAddr1: string;
  buyerAddr2?: string;
  buyerPlace: string;
  buyerPincode: string | number;
  buyerStateCode?: number | string;
  buyerPos?: number | string;
  dispatchFrom?: {
    name: string;
    addr1: string;
    addr2?: string;
    place: string;
    pincode: string | number;
    stateCode?: number | string;
  };
  shipTo?: {
    gstin?: string;
    name: string;
    addr1: string;
    addr2?: string;
    place: string;
    pincode: string | number;
    stateCode?: number | string;
  };
  items: Array<{
    name: string;
    desc?: string;
    isService?: boolean;
    hsnCode: string | number;
    quantity: number;
    unit?: string;
    unitPrice?: number;
    discount?: number;
    taxableAmount: number;
    gstRate: number;
    cessRate?: number;
    cessAmount?: number;
  }>;
  otherCharges?: number;
  roundOff?: number;
  totInvValueOverride?: number;
  totInvValFc?: number;
  expDtls?: {
    shipBNo?: string;
    shipBDt?: string;
    port?: string;
    refClm?: "Y" | "N";
    forCur?: string;
    cntCode?: string;
    expDuty?: number;
  };
  refDtls?: {
    invRm?: string;
    precDocInvNo?: string;
    precDocInvDt?: string;
    poRefNo?: string;
    poRefDt?: string;
  };
  ewbDetails?: {
    transId?: string;
    transName?: string;
    transMode?: string;
    partAOnly?: boolean;
    distance?: number;
    transDocNo?: string;
    transDocDt?: string;
    vehNo?: string;
    vehType?: "R" | "O";
  };
}

/**
 * Builds a strict official NIC IRP v1.1 JSON payload with exact paisa-reconciled ValDtls
 * (`AssVal + CgstVal + SgstVal + IgstVal + CesVal + OthChrg + RndOffAmt === TotInvVal`).
 */
export function buildNicEinvoiceV11Payload(input: NicEinvoiceBuildInput) {
  const supTyp = input.supTyp || "B2B";
  const isExport = supTyp === "EXPWP" || supTyp === "EXPWOP";
  const isSez = supTyp === "SEZWP" || supTyp === "SEZWOP";

  const sellerPinStr = normalizePincode(input.sellerPincode);
  const sellerStcdNum = resolveNicStateCode({
    explicitCode: input.sellerStateCode,
    gstin: input.sellerGstin,
    pincode: sellerPinStr,
  });
  const buyerPinStr = isExport ? "999999" : normalizePincode(input.buyerPincode);
  const buyerStcdNum = isExport
    ? 96
    : resolveNicStateCode({
        explicitCode: input.buyerStateCode,
        gstin: input.buyerGstin,
        pincode: buyerPinStr,
      });
  const buyerPosNum = isExport
    ? 96
    : resolveNicStateCode({
        explicitCode: input.buyerPos ?? input.buyerStateCode,
        gstin: input.buyerGstin,
        pincode: buyerPinStr,
      }) || buyerStcdNum;

  const isInterState =
    isExport || isSez || Boolean(sellerStcdNum && buyerPosNum && sellerStcdNum !== buyerPosNum);
  const useIgst = (isInterState || Boolean(input.igstOnIntra)) && supTyp !== "EXPWOP" && supTyp !== "SEZWOP";
  const zeroTaxSupply = supTyp === "EXPWOP" || supTyp === "SEZWOP";

  const itemList = input.items.map((it, idx) => {
    const hsnDigits = String(it.hsnCode || "").replace(/\D/g, "").slice(0, 8);
    const isService = it.isService ?? /^99/.test(hsnDigits);
    const qty = Math.max(0.001, Number(it.quantity) || 1);
    const discount = Math.max(0, round2(it.discount || 0));
    const assAmt = Math.max(0, round2(it.taxableAmount));
    const totAmt = round2(assAmt + discount);
    const unitPrice =
      it.unitPrice !== undefined && Number.isFinite(it.unitPrice) && it.unitPrice >= 0
        ? round2(it.unitPrice)
        : Number((totAmt / qty).toFixed(3));
    const gstRt = zeroTaxSupply ? 0 : Math.max(0, Number(it.gstRate) || 0);
    const split = zeroTaxSupply
      ? { totalGst: 0, igst: 0, cgst: 0, sgst: 0 }
      : splitGstExact(assAmt, gstRt, useIgst);
    const cesRt = zeroTaxSupply ? 0 : Math.max(0, Number(it.cessRate) || 0);
    const cesAmt = zeroTaxSupply
      ? 0
      : it.cessAmount !== undefined
        ? round2(it.cessAmount)
        : round2((assAmt * cesRt) / 100);
    const totItemVal = round2(assAmt + split.igst + split.cgst + split.sgst + cesAmt);

    return {
      SlNo: String(idx + 1),
      PrdDesc: sanitizeNicText(it.desc || it.name, 300) || "Goods / Services",
      IsServc: isService ? "Y" : "N",
      HsnCd: hsnDigits,
      Qty: Number(qty.toFixed(3)),
      Unit: normalizeNicUqc(it.unit),
      UnitPrice: unitPrice,
      TotAmt: totAmt,
      Discount: discount,
      AssAmt: assAmt,
      GstRt: Number(gstRt.toFixed(2)),
      IgstAmt: split.igst,
      CgstAmt: split.cgst,
      SgstAmt: split.sgst,
      CesRt: Number(cesRt.toFixed(2)),
      CesAmt: cesAmt,
      TotItemVal: totItemVal,
    };
  });

  const assVal = round2(itemList.reduce((s, r) => s + r.AssAmt, 0));
  const cgstVal = round2(itemList.reduce((s, r) => s + r.CgstAmt, 0));
  const sgstVal = round2(itemList.reduce((s, r) => s + r.SgstAmt, 0));
  const igstVal = round2(itemList.reduce((s, r) => s + r.IgstAmt, 0));
  const cesVal = round2(itemList.reduce((s, r) => s + r.CesAmt, 0));
  const othChrg = round2(input.otherCharges || 0);
  const rawTotal = round2(assVal + cgstVal + sgstVal + igstVal + cesVal + othChrg);
  const rndOffAmt =
    input.roundOff !== undefined
      ? round2(input.roundOff)
      : input.totInvValueOverride !== undefined && Number.isFinite(input.totInvValueOverride)
        ? round2(Math.max(-0.99, Math.min(0.99, input.totInvValueOverride - rawTotal)))
        : 0;
  const totInvVal = round2(rawTotal + rndOffAmt);

  const payload: Record<string, unknown> = {
    Version: "1.1",
    TranDtls: {
      TaxSch: "GST",
      SupTyp: supTyp,
      RegRev: input.isRcm ? "Y" : "N",
      IgstOnIntra: input.igstOnIntra ? "Y" : "N",
    },
    DocDtls: {
      Typ: input.docType || "INV",
      No: sanitizeNicDocNo(input.docNo),
      Dt: toDmyDateIst(input.docDate),
    },
    SellerDtls: {
      Gstin: input.sellerGstin.trim().toUpperCase(),
      LglNm: sanitizeNicText(input.sellerName, 100),
      ...(input.sellerTradeName ? { TrdNm: sanitizeNicText(input.sellerTradeName, 100) } : {}),
      Addr1: sanitizeNicText(input.sellerAddr1, 100),
      ...(input.sellerAddr2 ? { Addr2: sanitizeNicText(input.sellerAddr2, 100) } : {}),
      Loc: sanitizeNicText(input.sellerPlace, 50),
      Pin: Number(sellerPinStr) || 0,
      Stcd: String(sellerStcdNum).padStart(2, "0"),
    },
    BuyerDtls: {
      Gstin: isExport ? "URP" : input.buyerGstin.trim().toUpperCase(),
      LglNm: sanitizeNicText(input.buyerName, 100),
      ...(input.buyerTradeName ? { TrdNm: sanitizeNicText(input.buyerTradeName, 100) } : {}),
      Pos: String(buyerPosNum).padStart(2, "0"),
      Addr1: sanitizeNicText(input.buyerAddr1, 100),
      ...(input.buyerAddr2 ? { Addr2: sanitizeNicText(input.buyerAddr2, 100) } : {}),
      Loc: sanitizeNicText(input.buyerPlace, 50),
      Pin: Number(buyerPinStr) || 0,
      Stcd: String(buyerStcdNum).padStart(2, "0"),
    },
    ItemList: itemList,
    ValDtls: {
      AssVal: assVal,
      CgstVal: cgstVal,
      SgstVal: sgstVal,
      IgstVal: igstVal,
      CesVal: cesVal,
      Discount: 0,
      OthChrg: othChrg,
      RndOffAmt: rndOffAmt,
      TotInvVal: totInvVal,
      ...(input.totInvValFc && input.totInvValFc > 0 ? { TotInvValFc: round2(input.totInvValFc) } : {}),
    },
  };

  if (
    isExport &&
    input.expDtls &&
    (input.expDtls.shipBNo || input.expDtls.port || input.expDtls.forCur || input.expDtls.cntCode)
  ) {
    payload.ExpDtls = {
      ...(input.expDtls.shipBNo ? { ShipBNo: sanitizeNicText(input.expDtls.shipBNo, 20) } : {}),
      ...(input.expDtls.shipBDt ? { ShipBDt: toDmyDateIst(input.expDtls.shipBDt) } : {}),
      ...(input.expDtls.port ? { Port: sanitizeNicText(input.expDtls.port, 10).toUpperCase() } : {}),
      RefClm: input.expDtls.refClm || (supTyp === "EXPWP" ? "Y" : "N"),
      ...(input.expDtls.forCur ? { ForCur: sanitizeNicText(input.expDtls.forCur, 3).toUpperCase() } : {}),
      ...(input.expDtls.cntCode ? { CntCode: sanitizeNicText(input.expDtls.cntCode, 2).toUpperCase() } : {}),
      ...(input.expDtls.expDuty && input.expDtls.expDuty > 0 ? { ExpDuty: round2(input.expDtls.expDuty) } : {}),
    };
  }

  if (
    input.refDtls &&
    (input.refDtls.invRm || input.refDtls.precDocInvNo || input.refDtls.poRefNo)
  ) {
    const cleanPrecNo = input.refDtls.precDocInvNo ? sanitizeNicDocNo(input.refDtls.precDocInvNo) : "";
    const cleanPoNo = input.refDtls.poRefNo ? sanitizeNicText(input.refDtls.poRefNo, 20) : "";
    payload.RefDtls = {
      ...(input.refDtls.invRm ? { InvRm: sanitizeNicText(input.refDtls.invRm, 100) } : {}),
      ...(cleanPrecNo
        ? {
            PrecDocDtls: [
              {
                InvNo: cleanPrecNo,
                InvDt: toDmyDateIst(input.refDtls.precDocInvDt || input.docDate),
              },
            ],
          }
        : {}),
      ...(cleanPoNo
        ? {
            ContrDtls: [
              {
                PORefr: cleanPoNo,
                ...(input.refDtls.poRefDt ? { PORefDt: toDmyDateIst(input.refDtls.poRefDt) } : {}),
              },
            ],
          }
        : {}),
    };
  }

  if (input.dispatchFrom && sanitizeNicText(input.dispatchFrom.addr1, 100).length >= 3) {
    const dPin = normalizePincode(input.dispatchFrom.pincode);
    const dStcd = resolveNicStateCode({
      explicitCode: input.dispatchFrom.stateCode,
      pincode: dPin,
    });
    if (isValidIndianPincode(dPin) && dStcd > 0) {
      payload.DispDtls = {
        Nm: sanitizeNicText(input.dispatchFrom.name || input.sellerName, 100),
        Addr1: sanitizeNicText(input.dispatchFrom.addr1, 100),
        ...(input.dispatchFrom.addr2 ? { Addr2: sanitizeNicText(input.dispatchFrom.addr2, 100) } : {}),
        Loc: sanitizeNicText(input.dispatchFrom.place || input.sellerPlace, 50),
        Pin: Number(dPin),
        Stcd: String(dStcd).padStart(2, "0"),
      };
    }
  }

  if (input.shipTo && sanitizeNicText(input.shipTo.addr1, 100).length >= 3) {
    const sPin = isExport ? "999999" : normalizePincode(input.shipTo.pincode);
    const sStcd = isExport
      ? 96
      : resolveNicStateCode({
          explicitCode: input.shipTo.stateCode,
          gstin: input.shipTo.gstin,
          pincode: sPin,
        });
    if ((isExport || isValidIndianPincode(sPin)) && sStcd > 0) {
      payload.ShipDtls = {
        ...(input.shipTo.gstin ? { Gstin: input.shipTo.gstin.trim().toUpperCase() } : {}),
        LglNm: sanitizeNicText(input.shipTo.name || input.buyerName, 100),
        Addr1: sanitizeNicText(input.shipTo.addr1, 100),
        ...(input.shipTo.addr2 ? { Addr2: sanitizeNicText(input.shipTo.addr2, 100) } : {}),
        Loc: sanitizeNicText(input.shipTo.place || input.buyerPlace, 50),
        Pin: Number(sPin),
        Stcd: String(sStcd).padStart(2, "0"),
      };
    }
  }

  if (input.ewbDetails && (input.ewbDetails.vehNo || input.ewbDetails.transId)) {
    const cleanTransId = input.ewbDetails.transId?.trim().toUpperCase() || "";
    const rawVeh = sanitizeNicVehicleNo(input.ewbDetails.vehNo);
    const cleanTransDocNo = input.ewbDetails.transDocNo ? sanitizeNicText(input.ewbDetails.transDocNo, 15) : "";
    const rawMode = String(input.ewbDetails.transMode || "");
    const isPartAOnly = Boolean(
      input.ewbDetails.partAOnly ||
        (cleanTransId && !rawVeh && (!cleanTransDocNo || !rawMode || rawMode === "1"))
    );
    const cleanVeh = isPartAOnly ? "" : rawVeh;
    payload.EwbDtls = {
      ...(cleanTransId ? { TransId: cleanTransId } : {}),
      ...(input.ewbDetails.transName ? { TransName: sanitizeNicText(input.ewbDetails.transName, 100) } : {}),
      ...(!isPartAOnly && rawMode ? { TransMode: rawMode } : {}),
      Distance: Math.max(0, Math.min(4000, Math.round(Number(input.ewbDetails.distance || 0)))),
      ...(!isPartAOnly && cleanTransDocNo ? { TransDocNo: cleanTransDocNo } : {}),
      ...(!isPartAOnly && cleanTransDocNo && input.ewbDetails.transDocDt ? { TransDocDt: toDmyDateIst(input.ewbDetails.transDocDt) } : {}),
      ...(cleanVeh ? { VehNo: cleanVeh, VehType: input.ewbDetails.vehType || "R" } : {}),
    };
  }

  return payload;
}

export function validateEinvoicePreflight(payload: Record<string, unknown>): PreflightCheckResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const tran = (payload.TranDtls as Record<string, unknown>) || {};
  const doc = (payload.DocDtls as Record<string, unknown>) || {};
  const seller = (payload.SellerDtls as Record<string, unknown>) || {};
  const buyer = (payload.BuyerDtls as Record<string, unknown>) || {};
  const items = Array.isArray(payload.ItemList) ? (payload.ItemList as Array<Record<string, unknown>>) : [];
  const val = (payload.ValDtls as Record<string, unknown>) || {};

  const supTyp = String(tran.SupTyp || "B2B");
  const isExport = supTyp === "EXPWP" || supTyp === "EXPWOP";

  if (!verifyGstinChecksum(String(seller.Gstin || ""))) {
    errors.push(`Seller GSTIN (${String(seller.Gstin || "missing")}) failed 15-char checksum.`);
  }
  if (!isExport && !verifyGstinChecksum(String(buyer.Gstin || ""))) {
    errors.push(
      `Buyer GSTIN (${String(buyer.Gstin || "missing")}) is invalid. E-Invoice IRN applies to B2B, SEZ, Deemed Export, or Export invoices only (use B2C UPI QR for unregistered buyers).`
    );
  }
  const docNo = String(doc.No || "");
  if (!docNo || docNo.length > 16) errors.push("Invoice No. must be 1–16 characters (alphanumeric, '/' or '-').");
  if (!/^(0[1-9]|[12]\d|3[01])\/(0[1-9]|1[0-2])\/20\d{2}$/.test(String(doc.Dt || ""))) {
    errors.push("Invoice Date must be DD/MM/YYYY.");
  }

  if (!/^[1-9]\d{5}$/.test(String(seller.Pin || ""))) errors.push("Valid 6-digit Seller PIN code is required.");
  if (String(seller.Addr1 || "").trim().length < 3) errors.push("Seller Address (min 3 chars) is required.");
  if (String(seller.Loc || "").trim().length < 3) errors.push("Seller City / Location (min 3 chars) is required.");

  if (!isExport) {
    if (!/^[1-9]\d{5}$/.test(String(buyer.Pin || ""))) errors.push("Valid 6-digit Buyer PIN code is required.");
    if (String(buyer.Addr1 || "").trim().length < 3) errors.push("Buyer Address (min 3 chars) is required.");
    if (String(buyer.Loc || "").trim().length < 3) errors.push("Buyer City / Location (min 3 chars) is required.");
  } else if (String(buyer.Pos || "") !== "96" || String(buyer.Pin || "") !== "999999") {
    errors.push("Export E-Invoice requires Buyer Pos=96 and Pin=999999.");
  }

  if (items.length === 0) {
    errors.push("At least one line item is required for E-Invoice IRN.");
  } else {
    for (const it of items) {
      const hsn = String(it.HsnCd || "").replace(/\D/g, "");
      if (hsn.length < 4 || hsn === "0000") {
        errors.push(`Item #${it.SlNo || "?"} (${String(it.PrdDesc || "").slice(0, 30)}) is missing a valid 4–8 digit HSN/SAC code.`);
      }
      if (Number(it.CgstAmt || 0) > 0 && Number(it.IgstAmt || 0) > 0) {
        errors.push(`Item #${it.SlNo || "?"} cannot charge both IGST and CGST/SGST.`);
      }
      if (Math.abs(Number(it.CgstAmt || 0) - Number(it.SgstAmt || 0)) > 0.02) {
        errors.push(`Item #${it.SlNo || "?"} CGST (${it.CgstAmt}) and SGST (${it.SgstAmt}) must be equal.`);
      }
    }
  }

  const ass = Number(val.AssVal || 0);
  const sumTaxes = Number(val.CgstVal || 0) + Number(val.SgstVal || 0) + Number(val.IgstVal || 0) + Number(val.CesVal || 0);
  const expectedTot = round2(ass + sumTaxes + Number(val.OthChrg || 0) + Number(val.RndOffAmt || 0) - Number(val.Discount || 0));
  const actualTot = round2(Number(val.TotInvVal || 0));
  if (Math.abs(expectedTot - actualTot) > 0.05) {
    errors.push(`ValDtls total mismatch: expected ₹${expectedTot.toFixed(2)} vs TotInvVal ₹${actualTot.toFixed(2)}.`);
  }
  if (actualTot <= 0) errors.push("Total Invoice Value must be greater than ₹0.");
  if (Math.abs(Number(val.RndOffAmt || 0)) > 0.99) {
    warnings.push("Round-off exceeds ±₹0.99 — verify invoice rounding before IRN submission.");
  }

  return { ok: errors.length === 0, errors, warnings };
}
