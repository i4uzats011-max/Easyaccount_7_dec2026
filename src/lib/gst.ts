import "server-only";

export interface GstinLookupResult {
  ok: boolean;
  gstin: string;
  legalName?: string;
  tradeName?: string;
  status?: string;
  stateCode?: string;
  taxpayerType?: string;
  address?: string;
  raw?: unknown;
  error?: string;
}

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;

export function isValidGstinFormat(gstin: string): boolean {
  return GSTIN_REGEX.test(gstin.trim().toUpperCase());
}

const PAN_REGEX = /^[A-Z]{5}[0-9]{4}[A-Z]{1}$/;
const STATE_NAMES: Record<string, string> = {
  "01": "Jammu & Kashmir",
  "07": "Delhi",
  "09": "Uttar Pradesh",
  "19": "West Bengal",
  "24": "Gujarat",
  "27": "Maharashtra",
  "29": "Karnataka",
  "33": "Tamil Nadu",
  "36": "Telangana",
};
const PAN_ENTITY_MAP: Record<string, string> = {
  P: "Individual / Proprietorship",
  C: "Company (Pvt Ltd / Ltd)",
  F: "Partnership Firm / LLP",
  H: "HUF",
  T: "Trust / AOP",
  B: "Body of Individuals",
};

export function validateGstinOrPanZeroToken(rawInput: string) {
  const val = rawInput.trim().toUpperCase();
  if (isValidGstinFormat(val)) {
    const stateCode = val.slice(0, 2);
    const pan = val.slice(2, 12);
    return {
      ok: true,
      mode: "ZERO_TOKEN_GSTIN",
      gstin: val,
      pan,
      stateCode,
      stateName: STATE_NAMES[stateCode] ?? `State ${stateCode}`,
      entityType: PAN_ENTITY_MAP[pan[3]] ?? "Taxpayer",
      portalManualSearchUrl: "https://services.gst.gov.in/services/searchtp",
    };
  }
  if (PAN_REGEX.test(val)) {
    return {
      ok: true,
      mode: "ZERO_TOKEN_PAN",
      pan: val,
      entityType: PAN_ENTITY_MAP[val[3]] ?? "PAN Holder",
      portalManualSearchUrl: "https://services.gst.gov.in/services/searchpan",
    };
  }
  return { ok: false, input: val, error: "Invalid 15-char GSTIN or 10-char PAN format" };
}

function getGstinApiHeaders(customApiKey?: string): Record<string, string> {
  return {
    "x-api-key": customApiKey?.trim() || process.env.GSTIN_API_KEY || "",
    "Content-Type": "application/json",
    Accept: "application/json",
  };
}

export async function callGstinApi(
  path: string,
  method: "GET" | "POST" | "DELETE" = "GET",
  body?: unknown,
  customApiKey?: string
) {
  const apiKey = customApiKey?.trim() || process.env.GSTIN_API_KEY;
  if (!apiKey) {
    return { ok: false, status: 500, data: { error: "GSTIN_API_KEY is not configured" } };
  }

  const res = await fetch(`https://www.gstinapi.in${path}`, {
    method,
    headers: getGstinApiHeaders(apiKey),
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    cache: "no-store",
  });
  const data = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, data };
}

export async function lookupGstin(rawGstin: string): Promise<GstinLookupResult> {
  const gstin = rawGstin.trim().toUpperCase();
  if (!isValidGstinFormat(gstin)) {
    return {
      ok: false,
      gstin,
      error: "Invalid 15-character GSTIN format",
    };
  }

  try {
    const { ok, status, data } = await callGstinApi(`/v1/gstin/${gstin}`, "GET");
    const rec = (data as Record<string, unknown>) ?? {};
    const payload = (rec.data as Record<string, unknown> | undefined) ?? rec;

    if (!ok) {
      return {
        ok: false,
        gstin,
        stateCode: gstin.slice(0, 2),
        raw: data,
        error:
          (typeof rec.message === "string" && rec.message) ||
          (typeof rec.error === "string" && rec.error) ||
          `gstinapi.in responded with ${status}`,
      };
    }

    return {
      ok: true,
      gstin,
      legalName:
        (payload.lgnm as string) ??
        (payload.legal_name as string) ??
        (payload.legalName as string) ??
        "",
      tradeName:
        (payload.tradeNam as string) ??
        (payload.trade_name as string) ??
        (payload.tradeName as string) ??
        "",
      status: (payload.sts as string) ?? (payload.status as string) ?? "Active",
      stateCode: gstin.slice(0, 2),
      taxpayerType: (payload.dty as string) ?? (payload.taxpayerType as string) ?? "",
      raw: data,
    };
  } catch (err) {
    return {
      ok: false,
      gstin,
      stateCode: gstin.slice(0, 2),
      error: err instanceof Error ? err.message : "Failed to reach gstinapi.in",
    };
  }
}

export function buildNicEwayBillPayload(input: {
  supplyType: "O" | "I"; // O = Outward (Sale), I = Inward (Purchase)
  subSupplyType: string; // 1=Supply, 2=Import, 3=Export, 4=Job Work, 9=SKD/CKD/Lots, etc.
  docType: "INV" | "CHL" | "BIL" | "BOE";
  docNo: string;
  docDate: string; // DD/MM/YYYY
  fromGstin: string;
  fromTrdName: string;
  fromStateCode: number;
  toGstin: string;
  toTrdName: string;
  toStateCode: number;
  transMode: "1" | "2" | "3" | "4"; // 1=Road, 2=Rail, 3=Air, 4=Ship
  transDistance: number;
  vehicleNo?: string;
  vehicleType?: "R" | "O";
  itemName: string;
  hsnCode: number;
  quantity: number;
  unit: string;
  taxableAmount: number;
  gstRate: number;
}) {
  const isInterState = input.fromStateCode !== input.toStateCode;
  const gstAmount = Number(((input.taxableAmount * input.gstRate) / 100).toFixed(2));
  const cgstValue = isInterState ? 0 : Number((gstAmount / 2).toFixed(2));
  const sgstValue = isInterState ? 0 : Number((gstAmount / 2).toFixed(2));
  const igstValue = isInterState ? gstAmount : 0;

  return {
    supplyType: input.supplyType,
    subSupplyType: input.subSupplyType,
    subSupplyDesc: input.subSupplyType === "9" ? "SKD/CKD/Lots" : "",
    docType: input.docType,
    docNo: input.docNo,
    docDate: input.docDate,
    fromGstin: input.fromGstin.toUpperCase(),
    fromTrdName: input.fromTrdName,
    fromAddr1: "Registered Business Address",
    fromPlace: "Mumbai",
    fromPincode: 400001,
    actFromStateCode: input.fromStateCode,
    fromStateCode: input.fromStateCode,
    toGstin: input.toGstin.toUpperCase(),
    toTrdName: input.toTrdName,
    toAddr1: "Recipient Business Address",
    toPlace: "Delhi",
    toPincode: 110001,
    actToStateCode: input.toStateCode,
    toStateCode: input.toStateCode,
    transactionType: 1,
    totalValue: Number(input.taxableAmount.toFixed(2)),
    cgstValue,
    sgstValue,
    igstValue,
    cessValue: 0,
    totInvValue: Number((input.taxableAmount + gstAmount).toFixed(2)),
    transMode: input.transMode,
    transDistance: String(input.transDistance || 50),
    vehicleNo: (input.vehicleNo || "MH01AB1234").toUpperCase(),
    vehicleType: input.vehicleType || "R",
    itemList: [
      {
        productName: input.itemName,
        productDesc: input.itemName,
        hsnCode: input.hsnCode,
        quantity: input.quantity,
        qtyUnit: input.unit || "NOS",
        taxableAmount: Number(input.taxableAmount.toFixed(2)),
        cgstRate: isInterState ? 0 : input.gstRate / 2,
        sgstRate: isInterState ? 0 : input.gstRate / 2,
        igstRate: isInterState ? input.gstRate : 0,
        cessRate: 0,
      },
    ],
  };
}
