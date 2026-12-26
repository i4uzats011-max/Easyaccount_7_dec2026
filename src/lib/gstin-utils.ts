export const GST_STATE_CODES: Array<{ code: string; name: string }> = [
  { code: "01", name: "Jammu & Kashmir" },
  { code: "02", name: "Himachal Pradesh" },
  { code: "03", name: "Punjab" },
  { code: "04", name: "Chandigarh" },
  { code: "05", name: "Uttarakhand" },
  { code: "06", name: "Haryana" },
  { code: "07", name: "Delhi" },
  { code: "08", name: "Rajasthan" },
  { code: "09", name: "Uttar Pradesh" },
  { code: "10", name: "Bihar" },
  { code: "11", name: "Sikkim" },
  { code: "12", name: "Arunachal Pradesh" },
  { code: "13", name: "Nagaland" },
  { code: "14", name: "Manipur" },
  { code: "15", name: "Mizoram" },
  { code: "16", name: "Tripura" },
  { code: "17", name: "Meghalaya" },
  { code: "18", name: "Assam" },
  { code: "19", name: "West Bengal" },
  { code: "20", name: "Jharkhand" },
  { code: "21", name: "Odisha" },
  { code: "22", name: "Chhattisgarh" },
  { code: "23", name: "Madhya Pradesh" },
  { code: "24", name: "Gujarat" },
  { code: "26", name: "Dadra & Nagar Haveli and Daman & Diu" },
  { code: "27", name: "Maharashtra" },
  { code: "29", name: "Karnataka" },
  { code: "30", name: "Goa" },
  { code: "31", name: "Lakshadweep" },
  { code: "32", name: "Kerala" },
  { code: "33", name: "Tamil Nadu" },
  { code: "34", name: "Puducherry" },
  { code: "35", name: "Andaman & Nicobar Islands" },
  { code: "36", name: "Telangana" },
  { code: "37", name: "Andhra Pradesh" },
  { code: "38", name: "Ladakh" },
  { code: "97", name: "Other Territory" },
];

const GSTIN_CHARSET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const PAN_FORMAT_RE = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
const STATE_PLUS_PAN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]$/;
const STATE_PAN_ENT_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]$/;
const STATE_PAN_ENT_Z_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z$/;
const FULL_GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const EMBEDDED_GSTIN_RE = /[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][0-9A-Z]{3}/;

/**
 * Extracts the 10-character PAN (positions 3..12) from a 15-character GSTIN when available.
 */
export function extractPanFromGstin(rawGstin: string | null | undefined): string {
  const clean = String(rawGstin || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (!clean) return "";
  if (clean.length === 15 && STATE_PLUS_PAN_RE.test(clean.slice(0, 12))) {
    const pan = clean.slice(2, 12);
    return PAN_FORMAT_RE.test(pan) ? pan : "";
  }
  const embedded = clean.match(EMBEDDED_GSTIN_RE);
  if (embedded) {
    const pan = embedded[0].slice(2, 12);
    return PAN_FORMAT_RE.test(pan) ? pan : "";
  }
  if (clean.length >= 12 && STATE_PLUS_PAN_RE.test(clean.slice(0, 12))) {
    return clean.slice(2, 12);
  }
  return "";
}

/**
 * Resolves a valid 10-char PAN from explicit PAN input (including if a 15-char GSTIN was pasted in PAN)
 * or falls back to extracting the 10-char PAN from a 15-char GSTIN.
 */
export function resolvePanFromInputs(
  rawPan?: string | null,
  rawGstin?: string | null
): string {
  const panClean = String(rawPan || "").toUpperCase().replace(/[^0-9A-Z]/g, "");
  if (PAN_FORMAT_RE.test(panClean)) return panClean;
  const fromPanField = extractPanFromGstin(panClean);
  if (fromPanField) return fromPanField;
  const fromGstin = extractPanFromGstin(rawGstin);
  if (fromGstin) return fromGstin;
  return panClean.slice(0, 10);
}

/**
 * Official GSTN mod-36 Luhn checksum calculation over the first 14 characters of a GSTIN.
 */
export function computeGstinCheckDigit(prefix14: string): string {
  const clean = prefix14.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 14);
  if (clean.length !== 14) return "";
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const codePoint = GSTIN_CHARSET.indexOf(clean[i]);
    if (codePoint < 0) return "";
    const factor = i % 2 === 0 ? 1 : 2;
    const product = codePoint * factor;
    sum += Math.floor(product / 36) + (product % 36);
  }
  const checkCode = (36 - (sum % 36)) % 36;
  return GSTIN_CHARSET[checkCode] ?? "";
}

export function buildFullGstinFromParts(stateAndPan12: string, entityDigit = "1"): string {
  const base12 = stateAndPan12.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 12);
  if (!STATE_PLUS_PAN_RE.test(base12)) return base12;
  const ent = /^[1-9A-Z]$/.test(entityDigit.toUpperCase()) ? entityDigit.toUpperCase() : "1";
  const prefix14 = `${base12}${ent}Z`;
  const check = computeGstinCheckDigit(prefix14);
  return `${prefix14}${check}`;
}

export function verifyGstinChecksum(gstin: string): boolean {
  const clean = gstin.trim().toUpperCase();
  if (!FULL_GSTIN_RE.test(clean)) return false;
  return computeGstinCheckDigit(clean.slice(0, 14)) === clean[14];
}

export function getGstStateName(stateCode: string): string {
  return GST_STATE_CODES.find((s) => s.code === stateCode)?.name ?? "";
}

export interface PanConstitutionInfo {
  char4: string;
  label: string;
  constitution: "PROPRIETORSHIP" | "PARTNERSHIP" | "LLP" | "PRIVATE_LIMITED" | "TRUST" | "OTHER";
  mandatoryEditLog: boolean;
}

export function detectEntityConstitutionFromPan(rawPan: string | null | undefined): PanConstitutionInfo {
  const clean = (rawPan || "").trim().toUpperCase();
  const c4 = clean.length >= 4 ? clean[3] : "";
  switch (c4) {
    case "C": return { char4: "C", label: "Company (Pvt Ltd / Ltd)", constitution: "PRIVATE_LIMITED", mandatoryEditLog: true };
    case "P": return { char4: "P", label: "Individual / Proprietorship", constitution: "PROPRIETORSHIP", mandatoryEditLog: false };
    case "F": return { char4: "F", label: "Partnership Firm / LLP", constitution: "PARTNERSHIP", mandatoryEditLog: false };
    case "H": return { char4: "H", label: "Hindu Undivided Family (HUF)", constitution: "OTHER", mandatoryEditLog: false };
    case "T": return { char4: "T", label: "Trust", constitution: "TRUST", mandatoryEditLog: false };
    case "A": return { char4: "A", label: "Association of Persons (AOP)", constitution: "OTHER", mandatoryEditLog: false };
    case "B": return { char4: "B", label: "Body of Individuals (BOI)", constitution: "OTHER", mandatoryEditLog: false };
    case "G": return { char4: "G", label: "Government Entity", constitution: "OTHER", mandatoryEditLog: false };
    case "J": return { char4: "J", label: "Artificial Juridical Person", constitution: "OTHER", mandatoryEditLog: false };
    case "L": return { char4: "L", label: "Local Authority", constitution: "OTHER", mandatoryEditLog: false };
    default: return { char4: c4, label: "Unspecified Entity Type", constitution: "PROPRIETORSHIP", mandatoryEditLog: false };
  }
}

export interface GstinAutocompleteOutcome {
  value: string;
  autoCompleted: boolean;
  entityDigit: string;
  stateName: string;
  pan: string;
  checksumValid: boolean;
}

/**
 * Smart GSTIN Auto-Complete:
 * - User enters State(2) + PAN(10) = 12 chars -> automatically completes 1Z<checkDigit>.
 * - User types entity digit (e.g. '2') at position 13 (or edits pos 13 in place) -> automatically puts '2Z<checkDigit>'.
 */
export function smartAutocompleteGstin(nextRaw: string, prevRaw = ""): GstinAutocompleteOutcome {
  const clean = nextRaw.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 15);
  const prevClean = prevRaw.toUpperCase().replace(/[^0-9A-Z]/g, "").slice(0, 15);
  const isTypingForward = clean.length > prevClean.length;

  let result = clean;
  let autoCompleted = false;

  // 1. Reached 12 chars (State + PAN): append default 1Z + Check Digit
  if (clean.length === 12 && prevClean.length < 12 && STATE_PLUS_PAN_RE.test(clean)) {
    result = buildFullGstinFromParts(clean, "1");
    autoCompleted = true;
  }
  // 2. Typed 13th char forward (e.g., user deleted auto-filled tail or typed '2' after PAN): append Z + Check Digit
  else if (clean.length === 13 && isTypingForward && STATE_PAN_ENT_RE.test(clean)) {
    result = buildFullGstinFromParts(clean.slice(0, 12), clean[12]);
    autoCompleted = true;
  }
  // 3. Typed 14th char 'Z' forward -> append exact Check Digit
  else if (clean.length === 14 && isTypingForward && STATE_PAN_ENT_Z_RE.test(clean)) {
    result = buildFullGstinFromParts(clean.slice(0, 12), clean[12]);
    autoCompleted = true;
  }
  // 4. Edited 13th character in place (1Z -> 2Z) or typed 2 after 1Z when replacing
  else if (
    clean.length === 15 &&
    prevClean.length === 15 &&
    clean.slice(0, 12) === prevClean.slice(0, 12) &&
    clean[12] !== prevClean[12] &&
    STATE_PAN_ENT_RE.test(clean.slice(0, 13))
  ) {
    result = buildFullGstinFromParts(clean.slice(0, 12), clean[12]);
    autoCompleted = true;
  }
  // 5. Handle when user replaces check/tail by typing e.g. '2' after '1' inside input (15 chars -> 16 chars truncated)
  else if (
    clean.length >= 13 &&
    nextRaw.length > prevRaw.length &&
    prevClean.length === 15 &&
    clean.slice(0, 12) === prevClean.slice(0, 12) &&
    clean[13] === "1" &&
    /^[1-9A-Z]$/.test(clean[12]) &&
    clean[12] !== prevClean[12]
  ) {
    result = buildFullGstinFromParts(clean.slice(0, 12), clean[12]);
    autoCompleted = true;
  }

  const stateName = result.length >= 2 ? getGstStateName(result.slice(0, 2)) : "";
  const pan = result.length >= 12 && STATE_PLUS_PAN_RE.test(result.slice(0, 12)) ? result.slice(2, 12) : "";

  return {
    value: result,
    autoCompleted,
    entityDigit: result.length >= 13 ? result[12] : "1",
    stateName,
    pan,
    checksumValid: verifyGstinChecksum(result),
  };
}

export type GstTaxpayerProfile =
  | "REGULAR"
  | "COMPOSITION"
  | "QRMP"
  | "ECOM_OPERATOR"
  | "SEZ_UNIT"
  | "ISD_NRTP";

export interface GstReturnPackItem {
  returnCode: string;
  title: string;
  frequency: string;
  applicableFor: GstTaxpayerProfile[];
  dueDateHint: string;
  payload: Record<string, unknown>;
}
