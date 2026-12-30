import "server-only";
import { extractCleanHsCode, resolveMlHsCode } from "./hsn-catalog";
import { recordGstApiCall } from "./gst-api-usage";
import { saveGstPortalApiSnapshot } from "./gst-portal-persist";
import {
  normalizeNicUqc,
  resolveNicStateCode,
  round2,
  sanitizeNicDocNo,
  sanitizeNicText,
  sanitizeNicVehicleNo,
  splitGstExact,
  toDmyDateIst,
} from "./nic-eway-einvoice";

export interface GstinLookupResult {
  ok: boolean;
  gstin: string;
  pan?: string;
  legalName?: string;
  tradeName?: string;
  status?: string;
  stateCode?: string;
  stateName?: string;
  taxpayerType?: string;
  constitutionOfBusiness?: string;
  regDate?: string;
  address?: string;
  pincode?: string;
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
  "02": "Himachal Pradesh",
  "03": "Punjab",
  "04": "Chandigarh",
  "05": "Uttarakhand",
  "06": "Haryana",
  "07": "Delhi",
  "08": "Rajasthan",
  "09": "Uttar Pradesh",
  "10": "Bihar",
  "11": "Sikkim",
  "12": "Arunachal Pradesh",
  "13": "Nagaland",
  "14": "Manipur",
  "15": "Mizoram",
  "16": "Tripura",
  "17": "Meghalaya",
  "18": "Assam",
  "19": "West Bengal",
  "20": "Jharkhand",
  "21": "Odisha",
  "22": "Chhattisgarh",
  "23": "Madhya Pradesh",
  "24": "Gujarat",
  "26": "Dadra & Nagar Haveli and Daman & Diu",
  "27": "Maharashtra",
  "29": "Karnataka",
  "30": "Goa",
  "31": "Lakshadweep",
  "32": "Kerala",
  "33": "Tamil Nadu",
  "34": "Puducherry",
  "35": "Andaman & Nicobar Islands",
  "36": "Telangana",
  "37": "Andhra Pradesh",
  "38": "Ladakh",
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
  method: "GET" | "POST" | "PATCH" | "DELETE" = "GET",
  body?: unknown,
  customApiKey?: string
) {
  const apiKeySource: "TENANT_CUSTOM" | "PLATFORM_ENV" | "NONE" = customApiKey?.trim()
    ? "TENANT_CUSTOM"
    : process.env.GSTIN_API_KEY
      ? "PLATFORM_ENV"
      : "NONE";
  const apiKey = customApiKey?.trim() || process.env.GSTIN_API_KEY;
  const bodyObj = body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  const isTestMode = Boolean(bodyObj?.test_mode === true);
  if (!apiKey) {
    void recordGstApiCall({
      apiPath: path,
      httpMethod: method,
      httpStatus: 0,
      ok: false,
      isTestMode,
      attempts: 1,
      latencyMs: 0,
      apiKeySource: "NONE",
      errorMessage: "GSTIN_API_KEY is not configured",
    });
    return { ok: false, status: 500, data: { error: "GSTIN_API_KEY is not configured" } };
  }

  const startedAt = Date.now();
  const isIdempotent = method === "GET" || path.endsWith("/validate") || path.endsWith("/details") || path.endsWith("/lookup") || path.endsWith("/by-document");
  const maxAttempts = isIdempotent ? 2 : 1;
  let lastRes = { ok: false, status: 503, data: { error: "GSP gateway unreachable" } as Record<string, unknown> };
  let providerCredits: number | null = null;
  let providerCreditSource: string | undefined;
  let attemptsDone = 0;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    attemptsDone = attempt;
    try {
      const res = await fetch(`https://www.gstinapi.in${path}`, {
        method,
        headers: getGstinApiHeaders(apiKey),
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        cache: "no-store",
        signal: AbortSignal.timeout(15000),
      });
      const hdrCredits = res.headers.get("x-credits-used") ?? res.headers.get("x-credit-cost");
      if (hdrCredits !== null && hdrCredits.trim() !== "") {
        const parsedHdr = Number(hdrCredits);
        if (Number.isFinite(parsedHdr) && parsedHdr >= 0) {
          providerCredits = parsedHdr;
          providerCreditSource = "PROVIDER_HEADER";
        }
      }
      const data = await res.json().catch(() => ({}));
      if (providerCredits === null && data && typeof data === "object") {
        const rec = data as Record<string, unknown>;
        const meta = rec.meta && typeof rec.meta === "object" ? (rec.meta as Record<string, unknown>) : null;
        const cand = rec.credits_used ?? rec.creditsUsed ?? rec.credit_cost ?? meta?.credits_used ?? meta?.creditsUsed;
        const parsedBody = Number(cand);
        if (cand !== undefined && cand !== null && cand !== "" && Number.isFinite(parsedBody) && parsedBody >= 0) {
          providerCredits = parsedBody;
          providerCreditSource = "PROVIDER_BODY";
        }
      }
      lastRes = { ok: res.ok, status: res.status, data };
      if (res.ok || attempt === maxAttempts || (res.status !== 502 && res.status !== 503 && res.status !== 504)) {
        const errMsg = !res.ok && data && typeof data === "object"
          ? String((data as Record<string, unknown>).error ?? (data as Record<string, unknown>).message ?? "")
          : "";
        void recordGstApiCall({
          apiPath: path,
          httpMethod: method,
          httpStatus: res.status,
          ok: res.ok,
          isTestMode,
          creditsOverride: providerCredits,
          creditSourceOverride: providerCreditSource,
          attempts: attemptsDone,
          latencyMs: Date.now() - startedAt,
          apiKeySource,
          errorMessage: errMsg,
        });
        if (!isTestMode && res.status > 0 && res.status < 500) {
          void saveGstPortalApiSnapshot({
            apiPath: path,
            httpMethod: method,
            httpStatus: res.status,
            ok: res.ok,
            isTestMode,
            requestBody: body,
            responseData: data,
          });
        }
        return lastRes;
      }
      await new Promise((r) => setTimeout(r, 400));
    } catch (err) {
      lastRes = {
        ok: false,
        status: 504,
        data: { error: err instanceof Error ? err.message : "Failed to reach gstinapi.in" },
      };
      if (attempt === maxAttempts) {
        void recordGstApiCall({
          apiPath: path,
          httpMethod: method,
          httpStatus: 504,
          ok: false,
          isTestMode,
          attempts: attemptsDone,
          latencyMs: Date.now() - startedAt,
          apiKeySource,
          errorMessage: String(lastRes.data.error || ""),
        });
        return lastRes;
      }
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  void recordGstApiCall({
    apiPath: path,
    httpMethod: method,
    httpStatus: lastRes.status,
    ok: lastRes.ok,
    isTestMode,
    creditsOverride: providerCredits,
    creditSourceOverride: providerCreditSource,
    attempts: attemptsDone || 1,
    latencyMs: Date.now() - startedAt,
    apiKeySource,
    errorMessage: !lastRes.ok ? String((lastRes.data as Record<string, unknown>)?.error ?? "") : "",
  });
  return lastRes;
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

    const pradr = (payload.pradr as Record<string, unknown> | undefined) ?? {};
    const addrObj =
      (payload.address_details as Record<string, unknown> | undefined) ??
      (pradr.addr as Record<string, unknown> | undefined) ??
      {};
    const rawAddr =
      (pradr.adr as string) ||
      (payload.address as string) ||
      (payload.fullAddress as string) ||
      (payload.principalAddress as string) ||
      [
        addrObj.flno ?? addrObj.floor,
        addrObj.bno ?? addrObj.building_number,
        addrObj.bnm ?? addrObj.building_name,
        addrObj.st ?? addrObj.street,
        addrObj.loc ?? addrObj.locality,
        addrObj.city,
        addrObj.dst ?? addrObj.district,
        addrObj.stcd ?? addrObj.state,
        addrObj.pncd ?? addrObj.pincode,
      ]
        .filter((x) => typeof x === "string" && x.trim().length > 0)
        .join(", ");
    const formattedAddr = rawAddr.replace(/[\s,]+$/, "").trim();
    const sc = gstin.slice(0, 2);
    const pinFromAddr = formattedAddr.match(/\b[1-9][0-9]{5}\b/)?.[0] || "";

    return {
      ok: true,
      gstin,
      pan: gstin.slice(2, 12),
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
      stateCode: sc,
      stateName:
        (addrObj.stcd as string) ||
        (addrObj.state as string) ||
        (payload.state as string) ||
        (payload.stateName as string) ||
        STATE_NAMES[sc] ||
        "",
      taxpayerType:
        (payload.dty as string) ??
        (payload.taxpayer_type as string) ??
        (payload.taxpayerType as string) ??
        "",
      constitutionOfBusiness:
        (payload.ctb as string) ?? (payload.business_constitution as string) ?? "",
      regDate: (payload.rgdt as string) ?? (payload.registration_date as string) ?? "",
      address: formattedAddr || "",
      pincode:
        (addrObj.pncd as string) ||
        (addrObj.pincode as string) ||
        (payload.pincode as string) ||
        pinFromAddr,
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
  subSupplyType: string; // 1=Supply, 2=Import, 3=Export, 4=Job Work, 8=Others, 9=SKD/CKD/Lots, etc.
  subSupplyDesc?: string;
  docType: "INV" | "CHL" | "BIL" | "BOE" | "CNT" | "OTH";
  docNo: string;
  docDate: string; // DD/MM/YYYY or ISO
  fromGstin: string;
  fromTrdName: string;
  fromAddr1?: string;
  fromAddr2?: string;
  fromPlace?: string;
  fromPincode?: number;
  fromStateCode: number;
  actFromStateCode?: number;
  toGstin: string;
  toTrdName: string;
  toAddr1?: string;
  toAddr2?: string;
  toPlace?: string;
  toPincode?: number;
  toStateCode: number;
  actToStateCode?: number;
  transactionType?: 1 | 2 | 3 | 4; // 1=Regular, 2=BillTo-ShipTo, 3=BillFrom-DispatchFrom, 4=Combo
  transMode?: "1" | "2" | "3" | "4" | ""; // 1=Road, 2=Rail, 3=Air, 4=Ship; omit/blank for Part-A-only Transporter ID bill
  partAOnly?: boolean; // Explicit Part-A Only (Transporter ID without Vehicle No.)
  transDistance: number;
  transporterId?: string;
  transporterName?: string;
  transDocNo?: string;
  transDocDate?: string;
  vehicleNo?: string;
  vehicleType?: "R" | "O";
  salesHeadName?: string;
  itemName?: string;
  hsnCode?: number | string;
  quantity?: number;
  unit?: string;
  taxableAmount?: number;
  gstRate?: number;
  totalValue?: number;
  cgstValue?: number;
  sgstValue?: number;
  igstValue?: number;
  cessValue?: number;
  otherValue?: number;
  totInvValue?: number;
  itemList?: Array<{
    productName: string;
    productDesc?: string;
    hsnCode: number | string;
    quantity: number;
    qtyUnit: string;
    taxableAmount: number;
    cgstRate?: number;
    sgstRate?: number;
    igstRate?: number;
    cessRate?: number;
  }>;
}) {
  const isBillOfSupply = input.docType === "BIL";
  const isImport = String(input.subSupplyType) === "2" || input.docType === "BOE";
  const isExport = String(input.subSupplyType) === "3";
  const fromStcd = resolveNicStateCode({
    explicitCode: input.fromStateCode,
    gstin: input.fromGstin,
    pincode: input.fromPincode,
    isImportOrigin: isImport && (!input.fromGstin || input.fromGstin.toUpperCase() === "URP"),
  });
  const toStcd = resolveNicStateCode({
    explicitCode: input.toStateCode,
    gstin: input.toGstin,
    pincode: input.toPincode,
    isForeign: isExport && (!input.toGstin || input.toGstin.toUpperCase() === "URP"),
  });
  const actFromState = resolveNicStateCode({
    explicitCode: input.actFromStateCode,
    pincode: input.fromPincode,
    gstin: input.fromGstin,
  }) || fromStcd;
  const actToState = resolveNicStateCode({
    explicitCode: input.actToStateCode,
    pincode: input.toPincode,
    gstin: input.toGstin,
  }) || toStcd;
  const isInterState = isExport || isImport || actFromState !== actToState;

  const baseTaxable = round2(input.totalValue ?? input.taxableAmount ?? 0);
  const fallbackRate = isBillOfSupply ? 0 : input.gstRate ?? 18;
  const exactFallback = splitGstExact(baseTaxable, fallbackRate, isInterState);
  const cgstValue = isBillOfSupply
    ? 0
    : round2(input.cgstValue ?? (isInterState ? 0 : exactFallback.cgst));
  const sgstValue = isBillOfSupply
    ? 0
    : round2(input.sgstValue ?? (isInterState ? 0 : exactFallback.sgst));
  const igstValue = isBillOfSupply
    ? 0
    : round2(input.igstValue ?? (isInterState ? exactFallback.igst : 0));
  const cessValue = isBillOfSupply ? 0 : round2(input.cessValue ?? 0);
  const sumWithoutOther = round2(baseTaxable + cgstValue + sgstValue + igstValue + cessValue);
  const otherValue =
    input.otherValue !== undefined
      ? round2(input.otherValue)
      : input.totInvValue !== undefined && Number.isFinite(input.totInvValue)
        ? round2(input.totInvValue - sumWithoutOther)
        : 0;
  const totInvValue = round2(sumWithoutOther + otherValue);

  const items =
    input.itemList && input.itemList.length > 0
      ? input.itemList.map((it) => {
          const mlHsn = resolveMlHsCode({
            explicitHsn: it.hsnCode,
            itemDescription: it.productName || it.productDesc,
            salesHeadName: input.salesHeadName,
            forGoodsEway: true,
          });
          const rawIgst = isBillOfSupply ? 0 : Number(it.igstRate ?? 0);
          const rawCgst = isBillOfSupply ? 0 : Number(it.cgstRate ?? 0);
          const rawSgst = isBillOfSupply ? 0 : Number(it.sgstRate ?? 0);
          // Enforce strict NIC tax-rate mutual exclusivity (never IGST + CGST/SGST together)
          const useIgst = rawIgst > 0 || (isInterState && rawCgst === 0 && rawSgst === 0 && fallbackRate > 0);
          return {
            productName: sanitizeNicText(it.productName, 100) || "Goods Supply",
            productDesc: sanitizeNicText(it.productDesc || it.productName, 100) || "Goods Supply",
            hsnCode: Number(extractCleanHsCode(mlHsn.hsn)) || 0,
            quantity: Number((Number(it.quantity) || 1).toFixed(3)),
            qtyUnit: normalizeNicUqc(it.qtyUnit),
            taxableAmount: round2(Number(it.taxableAmount || 0)),
            cgstRate: useIgst ? 0 : rawCgst,
            sgstRate: useIgst ? 0 : rawSgst,
            igstRate: useIgst ? rawIgst : 0,
            cessRate: isBillOfSupply ? 0 : Number(it.cessRate ?? 0),
          };
        })
      : (() => {
          const mlHsn = resolveMlHsCode({
            explicitHsn: input.hsnCode,
            itemDescription: input.itemName,
            salesHeadName: input.salesHeadName,
            forGoodsEway: true,
          });
          return [
            {
              productName: sanitizeNicText(input.itemName || "Goods Supply", 100),
              productDesc: sanitizeNicText(input.itemName || "Goods Supply", 100),
              hsnCode: Number(extractCleanHsCode(mlHsn.hsn)) || 0,
              quantity: Number((Number(input.quantity) || 1).toFixed(3)),
              qtyUnit: normalizeNicUqc(input.unit),
              taxableAmount: baseTaxable,
              cgstRate: isInterState ? 0 : Number((fallbackRate / 2).toFixed(2)),
              sgstRate: isInterState ? 0 : Number((fallbackRate / 2).toFixed(2)),
              igstRate: isInterState ? fallbackRate : 0,
              cessRate: 0,
            },
          ];
        })();

  const fromPinNum = Number(String(input.fromPincode ?? "").replace(/\D/g, "").slice(0, 6));
  const toPinNum = Number(String(input.toPincode ?? "").replace(/\D/g, "").slice(0, 6));
  const validFromPin = fromPinNum >= 100000 && fromPinNum <= 999999 ? fromPinNum : 0;
  const validToPin = toPinNum >= 100000 && toPinNum <= 999999 ? toPinNum : 0;
  const parsedDistance = Number(input.transDistance);
  const safeDistance =
    Number.isFinite(parsedDistance) && parsedDistance >= 0
      ? String(Math.min(4000, Math.round(parsedDistance)))
      : "0";
  // Never invent a fake vehicle number for Part-A-only E-Way Bills — leave blank until Part-B update
  const cleanVehicle = sanitizeNicVehicleNo(input.vehicleNo || "");
  const cleanTransId = String(input.transporterId || "").trim().toUpperCase().slice(0, 15);
  const cleanTransName = sanitizeNicText(input.transporterName || "", 100);
  const cleanTransDocNo = sanitizeNicText(input.transDocNo || "", 15);
  const cleanTransDocDate = input.transDocDate ? toDmyDateIst(input.transDocDate) : "";
  const subTypeStr = String(input.subSupplyType);
  // Official NIC Error 303 rule:
  // When generating Part-A Only (explicitly requested OR Transporter ID without Vehicle No. for Road/blank Doc),
  // transMode / vehicleNo / vehicleType / transDocNo / transDocDate MUST be omitted!
  const isPartAOnlyWithTransporter = Boolean(
    input.partAOnly ||
      (cleanTransId &&
        !cleanVehicle &&
        (!cleanTransDocNo || !input.transMode || input.transMode === "1"))
  );
  const effectiveVehicle = isPartAOnlyWithTransporter ? "" : cleanVehicle;
  // Official NIC Error 643 rule (ACT_STATE_MISMATCH):
  // For Import BOE (fromStateCode=99 "Other Country") cleared from an Indian port (actFromStateCode=01..38),
  // transactionType=1 (Regular) triggers NIC warning/error 643. Auto-promote to 3 (Bill From - Dispatch From)
  // or 4 (Combination) when Ship To also differs from Bill To.
  const rawTxType = input.transactionType ?? 1;
  const effectiveTransactionType: 1 | 2 | 3 | 4 =
    isImport && fromStcd === 99 && actFromState !== 99
      ? rawTxType === 2 || rawTxType === 4 || actToState !== toStcd
        ? 4
        : 3
      : rawTxType === 1 && actFromState !== fromStcd && actToState !== toStcd
        ? 4
        : rawTxType === 1 && actFromState !== fromStcd
          ? 3
          : rawTxType === 1 && actToState !== toStcd
            ? 2
            : rawTxType;

  return {
    supplyType: input.supplyType,
    subSupplyType: subTypeStr,
    subSupplyDesc:
      subTypeStr === "8"
        ? sanitizeNicText(input.subSupplyDesc || "Others", 20)
        : subTypeStr === "9"
          ? sanitizeNicText(input.subSupplyDesc || "SKD/CKD/Lots", 20)
          : sanitizeNicText(input.subSupplyDesc || "", 20),
    docType: input.docType,
    docNo: sanitizeNicDocNo(input.docNo),
    docDate: toDmyDateIst(input.docDate),
    fromGstin: (input.fromGstin || "URP").trim().toUpperCase(),
    fromTrdName: sanitizeNicText(input.fromTrdName, 100),
    fromAddr1: sanitizeNicText(input.fromAddr1 || "", 120),
    fromAddr2: sanitizeNicText(input.fromAddr2 || "", 120),
    fromPlace: sanitizeNicText(
      input.fromPlace || STATE_NAMES[String(actFromState).padStart(2, "0")] || "",
      50
    ),
    fromPincode: validFromPin,
    actFromStateCode: actFromState,
    fromStateCode: fromStcd,
    toGstin: (input.toGstin || "URP").trim().toUpperCase(),
    toTrdName: sanitizeNicText(input.toTrdName, 100),
    toAddr1: sanitizeNicText(input.toAddr1 || "", 120),
    toAddr2: sanitizeNicText(input.toAddr2 || "", 120),
    toPlace: sanitizeNicText(
      input.toPlace || STATE_NAMES[String(actToState).padStart(2, "0")] || "",
      50
    ),
    toPincode: validToPin,
    actToStateCode: actToState,
    toStateCode: toStcd,
    transactionType: effectiveTransactionType,
    totalValue: baseTaxable,
    cgstValue,
    sgstValue,
    igstValue,
    cessValue,
    OthValue: otherValue,
    totInvValue,
    ...(isPartAOnlyWithTransporter || !input.transMode
      ? {}
      : { transMode: input.transMode }),
    transDistance: safeDistance,
    ...(cleanTransId ? { transporterId: cleanTransId } : {}),
    ...(cleanTransName ? { transporterName: cleanTransName } : {}),
    ...(!isPartAOnlyWithTransporter && cleanTransDocNo ? { transDocNo: cleanTransDocNo } : {}),
    ...(!isPartAOnlyWithTransporter && cleanTransDocNo && cleanTransDocDate ? { transDocDate: cleanTransDocDate } : {}),
    ...(effectiveVehicle ? { vehicleNo: effectiveVehicle, vehicleType: input.vehicleType || "R" } : {}),
    mainHsnCode: items[0]?.hsnCode || 0,
    itemList: items,
  };
}

function splitGstAmounts(gstin: string | null | undefined, partyGstin: string | null | undefined, gstAmt: number) {
  const ownState = (gstin ?? "").slice(0, 2);
  const partyState = (partyGstin ?? "").slice(0, 2);
  const isInterState = Boolean(ownState && partyState && ownState !== partyState);
  const iamt = isInterState ? Number(gstAmt.toFixed(2)) : 0;
  const half = isInterState ? 0 : Number((gstAmt / 2).toFixed(2));
  const samt = isInterState ? 0 : Number((gstAmt - half).toFixed(2));
  return { isInterState, pos: partyState || ownState || "", iamt, camt: half, samt, csamt: 0 };
}

/** Build structured GSTR-1, GSTR-2A, GSTR-2B, and GSTR-3B JSON payloads from posted ledger vouchers. */
export function buildGstReturnsPack(input: {
  gstEntities: Array<{ id: string; gstin: string | null }>;
  vouchers: Array<{
    id?: string;
    entity_id: string;
    voucher_type: string;
    voucher_number: string;
    posting_date: string;
    party_gstin: string | null;
    taxable_amount: string | number;
    assessable_value?: string | number | null;
    gst_amount: string | number;
    igst_amount?: string | number | null;
    cgst_amount?: string | number | null;
    sgst_amount?: string | number | null;
    cess_amount?: string | number | null;
    gst_rate?: string | number | null;
    total_amount: string | number;
    hsn_sac?: string | null;
    irn_no: string | null;
    eway_bill_no: string | null;
    status?: string;
    is_import?: boolean;
    bill_of_entry_no?: string | null;
    bill_of_entry_date?: string | null;
    port_code?: string | null;
    bill_of_lading_no?: string | null;
    bill_of_lading_date?: string | null;
    country_of_residence?: string | null;
    gst_registration_type?: string | null;
    gst_return_section?: string | null;
    is_rcm?: boolean;
    is_eligible_for_itc?: boolean;
  }>;
  retPeriod?: string;
  iffMode?: boolean;
  debitNoteDirections?: Map<string, "OUTWARD" | "INWARD" | "OTHER">;
}) {
  const nowD = new Date(Date.now() + 330 * 60_000);
  const fp =
    input.retPeriod ||
    `${String(nowD.getUTCMonth() + 1).padStart(2, "0")}${nowD.getUTCFullYear()}`;
  const isIff = Boolean(input.iffMode);
  const gstins = input.gstEntities.map((e) => e.gstin).filter((g): g is string => Boolean(g));
  const primaryGstin = gstins[0] ?? "";
  const entityGstinMap = new Map(input.gstEntities.map((e) => [e.id, e.gstin]));
  const gstEntityIds = new Set(input.gstEntities.map((e) => e.id));

  const activeVouchers = input.vouchers.filter(
    (v) => gstEntityIds.has(v.entity_id) && (!v.status || v.status === "POSTED")
  );
  const cancelledSalesCount = input.vouchers.filter(
    (v) => gstEntityIds.has(v.entity_id) && v.voucher_type === "SALES" && v.status === "CANCELLED"
  ).length;

  const resolveDnDir = (v: typeof activeVouchers[number]): "OUTWARD" | "INWARD" | "OTHER" => {
    if (!input.debitNoteDirections || !v.id) return "INWARD";
    return input.debitNoteDirections.get(v.id) ?? "INWARD";
  };

  const isCommercialNote = (v: typeof activeVouchers[number]) =>
    v.gst_return_section === "EXCLUDED" || /COMMERCIAL_(?:CN|DN)_NO_GST/i.test(String((v as { voucher_sub_type?: string }).voucher_sub_type || ""));
  const gstSales = activeVouchers.filter((v) => v.voucher_type === "SALES");
  const gstOutwardDebitNotes = activeVouchers.filter(
    (v) => v.voucher_type === "DEBIT_NOTE" && !isCommercialNote(v) && resolveDnDir(v) === "OUTWARD"
  );
  const gstCreditNotes = activeVouchers.filter((v) => v.voucher_type === "CREDIT_NOTE" && !isCommercialNote(v));
  const gstPurchases = activeVouchers.filter(
    (v) =>
      v.voucher_type === "PURCHASE" ||
      (v.voucher_type === "DEBIT_NOTE" && !isCommercialNote(v) && resolveDnDir(v) === "INWARD") ||
      (v.voucher_type === "EXPENSE" && Number(v.gst_amount || 0) > 0)
  );

  const b2bGroup = new Map<string, Array<Record<string, unknown>>>();
  const b2clGroup = new Map<string, Array<Record<string, unknown>>>();
  const expWpayList: Array<Record<string, unknown>> = [];
  const expWopayList: Array<Record<string, unknown>> = [];
  const cdnrGroup = new Map<string, Array<Record<string, unknown>>>();
  const b2csMap = new Map<string, { sply_ty: string; pos: string; rt: number; txval: number; iamt: number; camt: number; samt: number; csamt: number }>();
  const hsnMap = new Map<string, { num: number; hsn_sc: string; uqc: string; qty: number; txval: number; iamt: number; camt: number; samt: number; csamt: number }>();

  let totalSalesTaxable = 0;
  let totalDomesticSalesTaxable = 0;
  let outNilExemptTxval = 0;
  let outZeroRatedTxval = 0;
  let outZeroRatedIamt = 0;
  let outDomesticIamt = 0;
  let outIamt = 0;
  let outCamt = 0;
  let outSamt = 0;

  const isExportVoucher = (v: typeof activeVouchers[number]) => {
    const sec = (v.gst_return_section || "").toUpperCase();
    const reg = (v.gst_registration_type || "").toLowerCase();
    const country = (v.country_of_residence || "India").trim().toLowerCase();
    return (
      sec === "EXP" ||
      sec === "EXPWP" ||
      sec === "EXPWOP" ||
      reg.includes("export") ||
      (country !== "" && country !== "india" && country !== "in")
    );
  };

  const resolveSplits = (v: typeof activeVouchers[number], ownGstin: string | null | undefined) => {
    const gstAmt = Number(v.gst_amount || 0);
    if (isExportVoucher(v) || v.is_import || Boolean(v.bill_of_entry_no)) {
      const explicitI = Number(v.igst_amount || 0);
      return {
        isInterState: true,
        pos: "96",
        iamt: explicitI > 0 ? explicitI : gstAmt,
        camt: 0,
        samt: 0,
        csamt: Number(v.cess_amount || 0),
      };
    }
    const hasExplicitSplits =
      Number(v.igst_amount || 0) > 0 ||
      Number(v.cgst_amount || 0) > 0 ||
      Number(v.sgst_amount || 0) > 0;
    const derived = splitGstAmounts(ownGstin, v.party_gstin, gstAmt);
    if (!hasExplicitSplits) return derived;
    return {
      isInterState: Number(v.igst_amount || 0) > 0,
      pos: derived.pos,
      iamt: Number(v.igst_amount || 0),
      camt: Number(v.cgst_amount || 0),
      samt: Number(v.sgst_amount || 0),
      csamt: Number(v.cess_amount || 0),
    };
  };

  // Transaction Value (taxable_amount) is paid to supplier/customer;
  // Statutory Taxable Base (assessable_value when overridden or Import BOE) governs GST paid to Government.
  const govTaxableBase = (v: {
    taxable_amount: string | number;
    assessable_value?: string | number | null;
    is_import?: boolean;
    bill_of_entry_no?: string | null;
  }): number => {
    const ass = Number(v.assessable_value || 0);
    const tx = Number(v.taxable_amount || 0);
    return ass > 0 && (Boolean(v.is_import) || Boolean(v.bill_of_entry_no) || Math.abs(ass - tx) > 0.5) ? ass : tx;
  };

  const toPortalDate = (iso: string | null | undefined) => {
    const d = String(iso || "").slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(d) ? d.split("-").reverse().join("-") : d;
  };
  const buildPortalItm = (rt: number, txval: number, iamt: number, camt: number, samt: number, csamt: number, isInterState: boolean) => {
    const num = Math.max(1, Math.round(rt * 100) + 1);
    const det = isInterState || (iamt > 0 && camt === 0 && samt === 0)
      ? { rt, txval, iamt, csamt }
      : { rt, txval, camt, samt, csamt };
    return [{ num, itm_det: det }];
  };

  for (const v of gstSales) {
    const txval = govTaxableBase(v);
    const gstAmt = Number(v.gst_amount || 0);
    const rt = v.gst_rate != null ? Number(v.gst_rate) : txval > 0 ? Math.round((gstAmt / txval) * 100) : 0;
    const val = Number(v.total_amount || txval + gstAmt);
    const ownGstin = entityGstinMap.get(v.entity_id);
    const { isInterState, pos, iamt, camt, samt, csamt } = resolveSplits(v, ownGstin);

    totalSalesTaxable += txval;
    outIamt += iamt;
    outCamt += camt;
    outSamt += samt;

    if (isExportVoucher(v)) {
      const isWpay = gstAmt > 0 || iamt > 0 || (v.gst_return_section || "").toUpperCase() === "EXPWP";
      outZeroRatedTxval += txval;
      outZeroRatedIamt += iamt;
      const expInv = {
        inum: v.voucher_number,
        idt: toPortalDate(v.posting_date),
        val,
        sbpcode: (v.port_code || "").toUpperCase(),
        sbnum: v.bill_of_lading_no || v.bill_of_entry_no || v.voucher_number,
        sbdt: toPortalDate(v.bill_of_lading_date || v.bill_of_entry_date || v.posting_date),
        itms: [{ txval, rt: isWpay ? rt : 0, iamt: isWpay ? iamt : 0, csamt: 0 }],
      };
      if (isWpay) expWpayList.push(expInv);
      else expWopayList.push(expInv);
    } else {
      const isNilExempt = rt === 0 && gstAmt === 0 && iamt === 0 && camt === 0 && samt === 0 && txval > 0;
      if (isNilExempt) {
        outNilExemptTxval += txval;
      } else {
        totalDomesticSalesTaxable += txval;
      }
      outDomesticIamt += iamt;
      if (v.party_gstin) {
        const invObj = {
          inum: v.voucher_number,
          idt: toPortalDate(v.posting_date),
          val,
          pos,
          rchrg: v.is_rcm ? "Y" : "N",
          inv_typ: "R",
          irn: v.irn_no,
          ewb: v.eway_bill_no,
          itms: buildPortalItm(rt, txval, iamt, camt, samt, csamt, isInterState),
        };
        const arr = b2bGroup.get(v.party_gstin) ?? [];
        arr.push(invObj);
        b2bGroup.set(v.party_gstin, arr);
      } else if (isInterState && val > ((v.posting_date || "") < "2024-11-01" ? 250000 : 100000)) {
        const arr = b2clGroup.get(pos) ?? [];
        arr.push({ inum: v.voucher_number, idt: toPortalDate(v.posting_date), val, itms: buildPortalItm(rt, txval, iamt, camt, samt, csamt, true) });
        b2clGroup.set(pos, arr);
      } else {
        const sply_ty = isInterState ? "INTER" : "INTRA";
        const k = `${sply_ty}:${pos}:${rt}`;
        const cur = b2csMap.get(k) ?? { sply_ty, pos, rt, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 };
        cur.txval = Number((cur.txval + txval).toFixed(2));
        cur.iamt = Number((cur.iamt + iamt).toFixed(2));
        cur.camt = Number((cur.camt + camt).toFixed(2));
        cur.samt = Number((cur.samt + samt).toFixed(2));
        b2csMap.set(k, cur);
      }
    }

    const hsnCode = v.hsn_sac || "";
    const hCur = hsnMap.get(hsnCode) ?? { num: hsnMap.size + 1, hsn_sc: hsnCode, uqc: "NOS", qty: 0, txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0 };
    hCur.qty += 1;
    hCur.txval = Number((hCur.txval + txval).toFixed(2));
    hCur.iamt = Number((hCur.iamt + iamt).toFixed(2));
    hCur.camt = Number((hCur.camt + camt).toFixed(2));
    hCur.samt = Number((hCur.samt + samt).toFixed(2));
    hsnMap.set(hsnCode, hCur);
  }

  for (const dn of gstOutwardDebitNotes) {
    const txval = Number(dn.taxable_amount || 0);
    const gstAmt = Number(dn.gst_amount || 0);
    const rt = dn.gst_rate != null ? Number(dn.gst_rate) : txval > 0 ? Math.round((gstAmt / txval) * 100) : 0;
    const val = Number(dn.total_amount || txval + gstAmt);
    const ownGstin = entityGstinMap.get(dn.entity_id);
    const { pos, iamt, camt, samt, csamt } = resolveSplits(dn, ownGstin);

    totalSalesTaxable += txval;
    totalDomesticSalesTaxable += txval;
    outDomesticIamt += iamt;
    outIamt += iamt;
    outCamt += camt;
    outSamt += samt;

    if (dn.party_gstin) {
      const { isInterState } = resolveSplits(dn, ownGstin);
      const arr = cdnrGroup.get(dn.party_gstin) ?? [];
      arr.push({
        nt_num: dn.voucher_number,
        nt_dt: toPortalDate(dn.posting_date),
        ntty: "D",
        val,
        pos,
        rchrg: dn.is_rcm ? "Y" : "N",
        inv_typ: "R",
        itms: buildPortalItm(rt, txval, iamt, camt, samt, csamt, isInterState),
      });
      cdnrGroup.set(dn.party_gstin, arr);
    }
  }

  for (const cn of gstCreditNotes) {
    const txval = Number(cn.taxable_amount || 0);
    const gstAmt = Number(cn.gst_amount || 0);
    const rt = cn.gst_rate != null ? Number(cn.gst_rate) : txval > 0 ? Math.round((gstAmt / txval) * 100) : 0;
    const val = Number(cn.total_amount || txval + gstAmt);
    const ownGstin = entityGstinMap.get(cn.entity_id);
    const { isInterState, pos, iamt, camt, samt, csamt } = resolveSplits(cn, ownGstin);

    totalSalesTaxable -= txval;
    if (rt === 0 && gstAmt === 0 && iamt === 0 && camt === 0 && samt === 0 && txval > 0) {
      outNilExemptTxval -= txval;
    } else {
      totalDomesticSalesTaxable -= txval;
    }
    outDomesticIamt -= iamt;
    outIamt -= iamt;
    outCamt -= camt;
    outSamt -= samt;

    if (cn.party_gstin) {
      const arr = cdnrGroup.get(cn.party_gstin) ?? [];
      arr.push({
        nt_num: cn.voucher_number,
        nt_dt: toPortalDate(cn.posting_date),
        ntty: "C",
        val,
        pos,
        rchrg: cn.is_rcm ? "Y" : "N",
        inv_typ: "R",
        itms: buildPortalItm(rt, txval, iamt, camt, samt, csamt, isInterState),
      });
      cdnrGroup.set(cn.party_gstin, arr);
    }
  }

  const outputTaxTotal = Number((outIamt + outCamt + outSamt).toFixed(2));
  const firstInv = gstSales[0]?.voucher_number ?? "NONE";
  const lastInv = gstSales[gstSales.length - 1]?.voucher_number ?? "NONE";
  const cdnrArray = Array.from(cdnrGroup.entries()).map(([ctin, nt]) => ({ ctin, nt }));

  const gstr1 = isIff
    ? {
        gstin: primaryGstin,
        fp,
        version: "GST3.2",
        hash: "hash",
        mode: "IFF_QRMP_MONTHLY",
        b2b: Array.from(b2bGroup.entries()).map(([ctin, inv]) => ({ ctin, inv })),
        cdnr: cdnrArray,
        gstins,
        b2bInvoices: gstSales
          .filter((v) => Boolean(v.party_gstin))
          .map((v) => ({
            inum: v.voucher_number,
            idt: toPortalDate(v.posting_date),
            ctin: v.party_gstin,
            val: Number(v.total_amount),
            txval: Number(v.taxable_amount),
            gst: Number(v.gst_amount),
            irn: v.irn_no,
            ewb: v.eway_bill_no,
          })),
        outputTaxTotal,
      }
    : {
        gstin: primaryGstin,
        fp,
        version: "GST3.2",
        hash: "hash",
        mode: "GSTR1_REGULAR",
        gt: Number(totalSalesTaxable.toFixed(2)),
        cur_gt: Number(totalSalesTaxable.toFixed(2)),
        b2b: Array.from(b2bGroup.entries()).map(([ctin, inv]) => ({ ctin, inv })),
        b2cl: Array.from(b2clGroup.entries()).map(([pos, inv]) => ({ pos, inv })),
        b2cs: Array.from(b2csMap.values()),
        exp: [
          ...(expWpayList.length > 0 ? [{ exp_typ: "WPAY", inv: expWpayList }] : []),
          ...(expWopayList.length > 0 ? [{ exp_typ: "WOPAY", inv: expWopayList }] : []),
        ],
        cdnr: cdnrArray,
        hsn: { data: Array.from(hsnMap.values()) },
        doc_issue: {
          doc_det: [
            {
              doc_num: 1,
              docs: [
                {
                  num: 1,
                  from: firstInv,
                  to: lastInv,
                  totnum: gstSales.length + cancelledSalesCount,
                  cancel: cancelledSalesCount,
                  net_issue: gstSales.length,
                },
              ],
            },
          ],
        },
        gstins,
        b2bInvoices: gstSales.map((v) => ({
          inum: v.voucher_number,
          idt: v.posting_date,
          ctin: v.party_gstin,
          val: Number(v.total_amount),
          txval: Number(v.taxable_amount),
          gst: Number(v.gst_amount),
          irn: v.irn_no,
          ewb: v.eway_bill_no,
        })),
        outputTaxTotal,
        inputTaxCreditTotal: Number(
          gstPurchases
            .reduce(
              (s, v) =>
                v.is_eligible_for_itc === false
                  ? s
                  : s + (v.voucher_type === "DEBIT_NOTE" ? -1 : 1) * Number(v.gst_amount || 0),
              0
            )
            .toFixed(2)
        ),
      };

  // GSTR-2A & GSTR-2B JSON structures from inward purchase/debit-note/import/RCM register
  const pur2aGroup = new Map<string, Array<Record<string, unknown>>>();
  const cdn2aGroup = new Map<string, Array<Record<string, unknown>>>();
  const impgList: Array<Record<string, unknown>> = [];
  let elgTx = 0, elgI = 0, elgC = 0, elgS = 0;
  let impgI = 0;
  let rcmTx = 0, rcmI = 0, rcmC = 0, rcmS = 0;
  let rcmElgI = 0, rcmElgC = 0, rcmElgS = 0;
  let inelgCount = 0, inelgI = 0, inelgC = 0, inelgS = 0;

  for (const v of gstPurchases) {
    const sign = v.voucher_type === "DEBIT_NOTE" ? -1 : 1;
    const txval = govTaxableBase(v) * sign;
    const gstAmt = Number(v.gst_amount || 0) * sign;
    const rt = v.gst_rate != null ? Number(v.gst_rate) : txval !== 0 ? Math.round((Math.abs(gstAmt) / Math.abs(txval)) * 100) : 0;
    const val = Number(v.total_amount || Math.abs(txval) + Math.abs(gstAmt)) * sign;
    const ownGstin = entityGstinMap.get(v.entity_id);
    const { pos, iamt, camt, samt, csamt } = resolveSplits(v, ownGstin);
    const signedI = iamt * sign;
    const signedC = camt * sign;
    const signedS = samt * sign;

    if (v.is_import || Boolean(v.bill_of_entry_no)) {
      impgI += signedI;
      impgList.push({
        portcd: (v.port_code || "").toUpperCase(),
        boenum: v.bill_of_entry_no || v.voucher_number,
        boedt: v.bill_of_entry_date || v.posting_date,
        txval,
        iamt: signedI,
        csamt: csamt * sign,
      });
    } else if (v.is_rcm) {
      rcmTx += txval;
      rcmI += signedI;
      rcmC += signedC;
      rcmS += signedS;
      if (v.is_eligible_for_itc === false) {
        inelgCount += 1;
        inelgI += signedI;
        inelgC += signedC;
        inelgS += signedS;
      } else {
        rcmElgI += signedI;
        rcmElgC += signedC;
        rcmElgS += signedS;
      }
    } else if (v.party_gstin && v.is_eligible_for_itc !== false) {
      elgTx += txval;
      elgI += signedI;
      elgC += signedC;
      elgS += signedS;
      if (v.voucher_type === "DEBIT_NOTE") {
        const arr = cdn2aGroup.get(v.party_gstin) ?? [];
        arr.push({
          nt_num: v.voucher_number,
          nt_dt: v.posting_date,
          ntty: "D",
          val: Math.abs(val),
          pos,
          rchrg: "N",
          itms: [{ num: 1, itm_det: { txval: Math.abs(txval), rt, iamt: Math.abs(signedI), camt: Math.abs(signedC), samt: Math.abs(signedS), csamt: Math.abs(csamt * sign) } }],
        });
        cdn2aGroup.set(v.party_gstin, arr);
      } else {
        const arr = pur2aGroup.get(v.party_gstin) ?? [];
        arr.push({
          inum: v.voucher_number,
          idt: v.posting_date,
          val,
          pos,
          rchrg: "N",
          inv_typ: "R",
          itms: [{ num: 1, itm_det: { txval, rt, iamt: signedI, camt: signedC, samt: signedS, csamt: csamt * sign } }],
        });
        pur2aGroup.set(v.party_gstin, arr);
      }
    } else {
      inelgCount += 1;
      inelgI += signedI;
      inelgC += signedC;
      inelgS += signedS;
    }
  }

  const b2b2a = Array.from(pur2aGroup.entries()).map(([ctin, inv]) => ({ ctin, cfs: "Y", inv }));
  const cdn2a = Array.from(cdn2aGroup.entries()).map(([ctin, nt]) => ({ ctin, cfs: "Y", nt }));
  const gstr2a = {
    gstin: primaryGstin,
    fp,
    b2b: b2b2a,
    cdn: cdn2a,
    impg: impgList,
    isd: [],
    summary: {
      totalInvoices: gstPurchases.length,
      registeredB2BInvoices: gstPurchases.length - inelgCount,
      missingSupplierGstinCount: inelgCount,
      eligibleTaxable: Number(elgTx.toFixed(2)),
      eligibleItcTotal: Number((elgI + elgC + elgS + impgI).toFixed(2)),
    },
  };

  const gstr2b = {
    data: {
      gstin: primaryGstin,
      ret_period: fp,
      gen_dt: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
      docdata: {
        b2b: b2b2a.map((entry) => ({
          ctin: entry.ctin,
          supfildt: new Date(Date.now() + 330 * 60_000).toISOString().slice(0, 10),
          inv: entry.inv,
        })),
        impg: impgList,
        cdnr: cdn2a,
      },
      itcsumm: {
        itcelg: {
          nonrevsup: {
            b2b: {
              txval: Number(elgTx.toFixed(2)),
              igst: Number(elgI.toFixed(2)),
              cgst: Number(elgC.toFixed(2)),
              sgst: Number(elgS.toFixed(2)),
              cess: 0,
            },
            impg: { igst: Number(impgI.toFixed(2)), cess: 0 },
          },
          revsup: {
            isrc: {
              txval: Number(rcmTx.toFixed(2)),
              igst: Number(rcmElgI.toFixed(2)),
              cgst: Number(rcmElgC.toFixed(2)),
              sgst: Number(rcmElgS.toFixed(2)),
              cess: 0,
            },
          },
        },
        itcnelg: {
          nonrevsup: {
            ims_or_missing_gstin_count: inelgCount,
            igst: Number(inelgI.toFixed(2)),
            cgst: Number(inelgC.toFixed(2)),
            sgst: Number(inelgS.toFixed(2)),
            cess: 0,
          },
        },
      },
    },
  };

  const gstr3b = {
    gstin: primaryGstin,
    ret_period: fp,
    sup_details: {
      osup_det: {
        txval: Number(totalDomesticSalesTaxable.toFixed(2)),
        iamt: Number(outDomesticIamt.toFixed(2)),
        camt: Number(outCamt.toFixed(2)),
        samt: Number(outSamt.toFixed(2)),
        csamt: 0,
      },
      osup_zero: {
        txval: Number(outZeroRatedTxval.toFixed(2)),
        iamt: Number(outZeroRatedIamt.toFixed(2)),
        csamt: 0,
      },
      osup_nil_exmp: { txval: Number(outNilExemptTxval.toFixed(2)) },
      isup_rev: {
        txval: Number(rcmTx.toFixed(2)),
        iamt: Number(rcmI.toFixed(2)),
        camt: Number(rcmC.toFixed(2)),
        samt: Number(rcmS.toFixed(2)),
        csamt: 0,
      },
      osup_nongst: { txval: 0 },
    },
    itc_elg: {
      itc_avl: [
        { ty: "IMPG", iamt: Number(impgI.toFixed(2)), camt: 0, samt: 0, csamt: 0 },
        { ty: "IMPS", iamt: 0, camt: 0, samt: 0, csamt: 0 },
        {
          ty: "ISRC",
          iamt: Number(rcmElgI.toFixed(2)),
          camt: Number(rcmElgC.toFixed(2)),
          samt: Number(rcmElgS.toFixed(2)),
          csamt: 0,
        },
        { ty: "ISD", iamt: 0, camt: 0, samt: 0, csamt: 0 },
        {
          ty: "OTH",
          iamt: Number(elgI.toFixed(2)),
          camt: Number(elgC.toFixed(2)),
          samt: Number(elgS.toFixed(2)),
          csamt: 0,
        },
      ],
      itc_rev: [{ ty: "RUL", iamt: 0, camt: 0, samt: 0, csamt: 0 }],
      itc_net: {
        iamt: Number((elgI + impgI + rcmElgI).toFixed(2)),
        camt: Number((elgC + rcmElgC).toFixed(2)),
        samt: Number((elgS + rcmElgS).toFixed(2)),
        csamt: 0,
      },
      itc_inelg: [
        {
          ty: "OTH",
          iamt: Number(inelgI.toFixed(2)),
          camt: Number(inelgC.toFixed(2)),
          samt: Number(inelgS.toFixed(2)),
          csamt: 0,
        },
      ],
    },
    intr_ltfee: {
      intr_details: { iamt: 0, camt: 0, samt: 0, csamt: 0 },
    },
    tax_payable_summary: {
      outputTax: outputTaxTotal,
      rcmCashLiability: Number((rcmI + rcmC + rcmS).toFixed(2)),
      eligibleItc: Number((elgI + elgC + elgS + impgI + rcmElgI + rcmElgC + rcmElgS).toFixed(2)),
      netCashPayable: Number(
        (
          Math.max(0, rcmI + rcmC + rcmS) +
          Math.max(0, outputTaxTotal - (elgI + elgC + elgS + impgI + rcmElgI + rcmElgC + rcmElgS))
        ).toFixed(2)
      ),
    },
  };

  return { gstr1, gstr2a, gstr2b, gstr3b };
}
