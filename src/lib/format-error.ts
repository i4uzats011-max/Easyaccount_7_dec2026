/**
 * Formats unknown API / Zod / runtime error payloads into readable single-line strings
 * so UI banners never display "[object Object]".
 */
export function formatApiError(raw: unknown, fallback = "Request failed"): string {
  if (!raw) return fallback;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed && trimmed !== "[object Object]" ? trimmed : fallback;
  }
  if (raw instanceof Error) {
    const msg = raw.message?.trim();
    return msg && msg !== "[object Object]" ? msg : fallback;
  }
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.message === "string" && obj.message.trim() && obj.message !== "[object Object]") {
      return obj.message.trim();
    }
    if (typeof obj.error === "string" && obj.error.trim() && obj.error !== "[object Object]") {
      return obj.error.trim();
    }
    const parts: string[] = [];
    if (Array.isArray(obj.formErrors)) {
      for (const fe of obj.formErrors) {
        if (typeof fe === "string" && fe.trim()) parts.push(fe.trim());
      }
    }
    if (obj.fieldErrors && typeof obj.fieldErrors === "object") {
      for (const [field, msgs] of Object.entries(obj.fieldErrors as Record<string, unknown>)) {
        if (Array.isArray(msgs) && msgs.length > 0) {
          parts.push(`${field}: ${msgs.filter((m) => typeof m === "string").join(", ")}`);
        } else if (typeof msgs === "string" && msgs.trim()) {
          parts.push(`${field}: ${msgs.trim()}`);
        }
      }
    }
    if (parts.length > 0) return parts.slice(0, 4).join(" | ");
    try {
      const serialized = JSON.stringify(obj);
      if (serialized && serialized !== "{}") return serialized.slice(0, 260);
    } catch {
      // ignore circular structures
    }
  }
  return fallback;
}

export interface ParsedCrudError {
  message: string;
  fields: Record<string, string>;
  fieldList: string[];
  fixHint: string;
}

const REGEX_FIELD_HINTS: Array<{ rx: RegExp; field: string; hint: string }> = [
  { rx: /\bduplicate\b.*(?:voucher\s*no|sales\s*bill|credit\s*note|debit\s*note|invoice\s*number)/i, field: "voucherNumber", hint: "Use a unique Invoice / Voucher Number — duplicates are blocked within the same Financial Year." },
  { rx: /\bduplicate\b.*(?:supplier\s*inv|invoice\s*no|bill\s*no|party\s*bill|already\s*entered)/i, field: "supplierInvoiceNo", hint: "Change Party Invoice No., Invoice Date, or verify the existing voucher before re-entering." },
  { rx: /\bgstin\b/i, field: "partyGstin", hint: "Enter a valid 15-character GSTIN (e.g. 07AAACA0000A1Z5) or switch Party Type to Unregistered/Overseas." },
  { rx: /\bpan\b/i, field: "pan", hint: "Enter a valid 10-character PAN (e.g. ABCDE1234F)." },
  { rx: /\budyam|msme\b/i, field: "udyamRegNo", hint: "Use exact format UDYAM-XX-00-0000000." },
  { rx: /\b(?:unbalanced|debit.*credit|dr.*cr)\b/i, field: "lines", hint: "Match total Debit and Credit amounts exactly before saving." },
  { rx: /\bvehicle\b/i, field: "vehicleNo", hint: "Enter a valid RC number (e.g. DL01AB1234) or use Part-A Only with Transporter ID." },
  { rx: /\btransporter\s*id|\btransin\b/i, field: "transporterId", hint: "Enter a valid 15-character GSTIN or TRANSIN." },
  { rx: /\be-?way\b/i, field: "ewayBillNo", hint: "Enter a valid 12-digit E-Way Bill No. and check Dispatch/Ship PIN codes." },
  { rx: /\b(?:boe|bill\s*of\s*entry)\b/i, field: "billOfEntryNo", hint: "Verify BOE No., BOE Date, and 6-char ICEGATE Port Code (e.g. INCML6)." },
  { rx: /\bport\s*code\b/i, field: "portCode", hint: "Enter a valid 6-character ICEGATE Port Code (e.g. INCML6, INNSA1)." },
  { rx: /\bpin(?:code)?\b/i, field: "pincode", hint: "Enter a valid 6-digit Indian PIN code." },
  { rx: /\bhsn|sac\b/i, field: "hsnCode", hint: "Provide a valid 4-8 digit HSN (Goods) or SAC (Services) code." },
  { rx: /\bsupplier\s*inv.*date|invoice\s*date\b/i, field: "supplierInvoiceDate", hint: "Select a valid YYYY-MM-DD invoice date." },
  { rx: /\bsupplier\s*inv|bill\s*ref\b/i, field: "supplierInvoiceNo", hint: "Enter a valid Supplier Invoice / Bill Ref No." },
  { rx: /\bposting\s*date\b|\bperiod\s*lock\b|\bbooks\s+locked\b|\blocked\s+period\b/i, field: "postingDate", hint: "Enter a valid date inside an unlocked financial period." },
  { rx: /\bparty\s*name\b/i, field: "partyName", hint: "Select or enter a valid Party Name." },
  { rx: /\bemail\b/i, field: "email", hint: "Enter a valid email address." },
  { rx: /\bexchange\s*rate|\bfx\b/i, field: "exchangeRate", hint: "Enter a positive exchange rate (₹ per 1 unit of foreign currency)." },
];

/**
 * Extracts structured error message, affected field names, and actionable fix hints
 * from Zod `.flatten()`, custom API payloads, or plain-text validation errors.
 */
export function parseApiFieldErrors(raw: unknown, fallback = "Operation unsuccessful"): ParsedCrudError {
  const fields: Record<string, string> = {};
  const message = formatApiError(raw, fallback);

  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const detailObj =
      obj.details && typeof obj.details === "object"
        ? (obj.details as Record<string, unknown>)
        : obj;
    if (typeof obj.field === "string" && obj.field.trim()) {
      fields[obj.field.trim()] = message;
    }
    if (Array.isArray(obj.fields)) {
      for (const f of obj.fields) {
        if (typeof f === "string" && f.trim()) fields[f.trim()] = message;
      }
    }
    if (detailObj.fieldErrors && typeof detailObj.fieldErrors === "object") {
      for (const [k, v] of Object.entries(detailObj.fieldErrors as Record<string, unknown>)) {
        const msg = Array.isArray(v)
          ? v.filter((x) => typeof x === "string").join(", ")
          : typeof v === "string"
            ? v
            : "";
        if (msg.trim()) fields[k] = msg.trim();
      }
    }
  }

  let fixHint = "";
  for (const rule of REGEX_FIELD_HINTS) {
    if (rule.rx.test(message)) {
      if (!fields[rule.field]) fields[rule.field] = message;
      if (!fixHint) fixHint = rule.hint;
    }
  }
  if (!fixHint && Object.keys(fields).length > 0) {
    fixHint = `Check highlighted field(s): ${Object.keys(fields).join(", ")}.`;
  }

  return {
    message,
    fields,
    fieldList: Object.keys(fields),
    fixHint,
  };
}
