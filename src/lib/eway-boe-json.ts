import { verifyGstinChecksum } from "./gstin-utils";
import { isValidNicTransporterId, isValidNicVehicleNo, normalizeNicUqc, sanitizeNicDocNo, sanitizeNicVehicleNo } from "./nic-eway-einvoice";
import { estimateLocalPinDistanceKm, extractPincodeFromText, indianPincodeToState, normalizePincode } from "./pincode-utils";
import type { ContainerBundleDraft } from "./container-bundle-parser";

export interface NicEwayBillItem {
  itemNo: number;
  productName: string;
  productDesc: string;
  hsnCode: number;
  quantity: number;
  qtyUnit: string;
  taxableAmount: number;
  sgstRate: number;
  cgstRate: number;
  igstRate: number;
  cessRate: number;
  cessNonAdvol: number;
}

export interface NicEwayBillEntry {
  userGstin: string;
  supplyType: "I" | "O";
  subSupplyType: number;
  subSupplyDesc: string;
  docType: string;
  docNo: string;
  docDate: string; // DD/MM/YYYY
  transType: number;
  fromGstin: string;
  fromTrdName: string;
  fromAddr1: string;
  fromAddr2: string;
  fromPlace: string;
  fromPincode: number;
  fromStateCode: number;
  actualFromStateCode: number;
  toGstin: string;
  toTrdName: string;
  toAddr1: string;
  toAddr2: string;
  toPlace: string;
  toPincode: number;
  toStateCode: number;
  actualToStateCode: number;
  totalValue: number;
  cgstValue: number;
  sgstValue: number;
  igstValue: number;
  cessValue: number;
  TotNonAdvolVal: number;
  OthValue: number;
  totInvValue: number;
  transMode?: number;
  transDistance: number;
  transporterName: string;
  transporterId: string;
  transDocNo: string;
  transDocDate: string; // DD/MM/YYYY
  vehicleNo: string;
  vehicleType?: "R" | "O";
  mainHsnCode: number;
  itemList: NicEwayBillItem[];
}

export interface NicEwayBillPayload {
  version: string;
  billLists: NicEwayBillEntry[];
}

export interface PortLocationMeta {
  code: string;
  addr1: string;
  place: string;
  pincode: number;
  stateCode: number;
}

export const ICD_ROUTE_DISTANCE_KM: Record<string, number> = {
  // Verified empirical modal distances learned across 322 accepted NIC Import E-Way Bills
  "301704->110020": 138,
  "301704->110039": 141,
  "301704->110041": 133,
  "301704->110042": 169,
  "301704->110052": 126,
  "301704->110077": 105,
  "301704->110083": 127,
  "301704->110085": 129,
  "301704->110086": 131,
  "301704->121002": 162,
  "301704->121004": 147,
  "301704->121010": 121,
  "301704->122017": 95,
  "301704->122101": 85,
  "301704->131028": 146,
  "301704->201310": 179,
  "301704->281001": 200,
};

export const KNOWN_BOE_TRANSPORTERS: Array<{ name: string; gstin: string }> = [];

export const ICD_PORT_DIRECTORY: Record<string, PortLocationMeta> = {
  INCML6: {
    code: "INCML6",
    addr1: "PORT : ICD KATHUWAS, MADHAN VILL, DIST ALWAR, RAJASTHAN",
    place: "KATHUWAS",
    pincode: 301704,
    stateCode: 8,
  },
  INNSA1: {
    code: "INNSA1",
    addr1: "PORT : JAWAHARLAL NEHRU CUSTOM HOUSE, NHAVA SHEVA",
    place: "NHAVA SHEVA",
    pincode: 400707,
    stateCode: 27,
  },
  INMUN1: {
    code: "INMUN1",
    addr1: "PORT : MUNDRA PORT SEZ CUSTOM HOUSE, KUTCH",
    place: "MUNDRA",
    pincode: 370421,
    stateCode: 24,
  },
  INTKD6: {
    code: "INTKD6",
    addr1: "PORT : ICD TUGHLAKABAD, NEW DELHI",
    place: "NEW DELHI",
    pincode: 110020,
    stateCode: 7,
  },
  INDEL4: {
    code: "INDEL4",
    addr1: "PORT : IGI AIRPORT AIR CARGO COMPLEX, NEW DELHI",
    place: "NEW DELHI",
    pincode: 110037,
    stateCode: 7,
  },
  INDAD6: {
    code: "INDAD6",
    addr1: "PORT : ICD DADRI, GAUTAM BUDDHA NAGAR",
    place: "DADRI",
    pincode: 201306,
    stateCode: 9,
  },
  INCPL6: {
    code: "INCPL6",
    addr1: "PORT : CPL DADRI, GAUTAM BUDDHA NAGAR, UP",
    place: "DADRI",
    pincode: 203207,
    stateCode: 9,
  },
  INDER6: {
    code: "INDER6",
    addr1: "PORT : ICD DADRI, GAUTAM BUDDHA NAGAR, UP",
    place: "DADRI",
    pincode: 203207,
    stateCode: 9,
  },
  INAPL6: {
    code: "INAPL6",
    addr1: "PORT : APL DADRI, GAUTAM BUDDHA NAGAR, UP",
    place: "DADRI",
    pincode: 203207,
    stateCode: 9,
  },
  INGHR6: {
    code: "INGHR6",
    addr1: "PORT : ICD GARHI HARSARU, SRI MARUTHI NAGAR, GURGAON",
    place: "GURUGRAM",
    pincode: 122505,
    stateCode: 6,
  },
  INGGN6: {
    code: "INGGN6",
    addr1: "PORT : ICD GARHI HARSARU, GURUGRAM",
    place: "GURUGRAM",
    pincode: 122505,
    stateCode: 6,
  },
  INPAV1: {
    code: "INPAV1",
    addr1: "PORT : PIPAVAV PORT, AMRELI, GUJARAT",
    place: "PIPAVAV",
    pincode: 365560,
    stateCode: 24,
  },
  INBOM1: {
    code: "INBOM1",
    addr1: "PORT : MUMBAI SEA CUSTOM HOUSE",
    place: "MUMBAI",
    pincode: 400001,
    stateCode: 27,
  },
  INMAA1: {
    code: "INMAA1",
    addr1: "PORT : CHENNAI SEA CUSTOM HOUSE",
    place: "CHENNAI",
    pincode: 600001,
    stateCode: 33,
  },
  INCCU1: {
    code: "INCCU1",
    addr1: "PORT : KOLKATA CUSTOM HOUSE",
    place: "KOLKATA",
    pincode: 700001,
    stateCode: 19,
  },
};

export function toDmyDate(isoOrDmy: string): string {
  const s = (isoOrDmy || "").trim();
  const dmyM = s.match(/^(0[1-9]|[12]\d|3[01])\/(0[1-9]|1[0-2])\/(20\d{2})$/);
  if (dmyM) {
    const dt = new Date(Date.UTC(Number(dmyM[3]), Number(dmyM[2]) - 1, Number(dmyM[1])));
    if (
      dt.getUTCFullYear() === Number(dmyM[3]) &&
      dt.getUTCMonth() === Number(dmyM[2]) - 1 &&
      dt.getUTCDate() === Number(dmyM[1])
    ) {
      return s;
    }
  }
  const iso = s.match(/^(20\d{2})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])/);
  if (iso) {
    const dt = new Date(Date.UTC(Number(iso[1]), Number(iso[2]) - 1, Number(iso[3])));
    if (
      dt.getUTCFullYear() === Number(iso[1]) &&
      dt.getUTCMonth() === Number(iso[2]) - 1 &&
      dt.getUTCDate() === Number(iso[3])
    ) {
      return `${iso[3]}/${iso[2]}/${iso[1]}`;
    }
  }
  const d = new Date(Date.now() + 5.5 * 3600 * 1000);
  return `${String(d.getUTCDate()).padStart(2, "0")}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${d.getUTCFullYear()}`;
}

function gstinToStateCodeInt(gstin: string, fallback = 7): number {
  const m = (gstin || "").trim().match(/^(\d{2})/);
  if (m) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 38) return n;
  }
  return fallback;
}

function splitConsigneeAddress(addr: string): { addr1: string; addr2: string; place: string } {
  const clean = (addr || "").replace(/\s+/g, " ").trim();
  if (!clean) return { addr1: "", addr2: "", place: "" };
  const parts = clean.split(",").map((x) => x.trim()).filter(Boolean);
  const addr1 = parts.slice(0, Math.min(2, Math.ceil(parts.length / 2))).join(", ").slice(0, 100);
  const rest = parts.slice(Math.min(2, Math.ceil(parts.length / 2)));
  const addr2 = rest.slice(0, Math.max(1, rest.length - 2)).join(", ").slice(0, 100);
  const cityCand = rest.find((p) => /DELHI|MUMBAI|GURUGRAM|NOIDA|ALWAR|JAIPUR|AHMEDABAD|SURAT|LUDHIANA|BENGALURU/i.test(p));
  const place = (cityCand || parts[parts.length - 2] || "").replace(/\d{6}/g, "").trim().slice(0, 50);
  return { addr1, addr2, place };
}

/**
 * Computes exact per-item Customs Taxable Value (`Assessable + BCD + SWS + CAIDC`).
 * Preserves exact item-wise Part-III BOE duties untouched (including legitimate 0% BCD items),
 * only scaling residual header duties across lines that have NO explicit Part-III breakdown.
 */
export function computeDefaultBoeLineTaxableAmounts(draft: ContainerBundleDraft): number[] {
  const totalAv = draft.totalAssessableInr || draft.totalBasicInr || 0;
  const nonCreditableTotal = (draft.bcdInr || 0) + (draft.swsInr || 0) + (draft.caidcOrOtherDutyInr || 0);
  // Book1.xlsx "Assable Vlue" already represents full GST Taxable Value (AV + BCD + SWS + CAIDC).
  // Verify via IGST = Assessable * GST Rate when BOE Part-I header duties are absent so BCD/SWS are never double-added.
  if (
    draft.sourceFormat === "BOOK1_IMPORT_WORKBOOK" &&
    nonCreditableTotal <= 0 &&
    draft.totalIgstInr > 0 &&
    draft.lines.length > 0
  ) {
    const igstFromAssOnly = draft.lines.reduce(
      (s, l) => s + ((l.assessableValueInr || l.basicAmountInr || 0) * (l.gstRate ?? 18)) / 100,
      0
    );
    if (Math.abs(igstFromAssOnly - draft.totalIgstInr) <= Math.max(5, draft.totalIgstInr * 0.01)) {
      return draft.lines.map((l) => Number((l.assessableValueInr || l.basicAmountInr || 0).toFixed(2)));
    }
  }
  const explicitDutySum = draft.lines.reduce(
    (s, l) =>
      s + (l.bcdAmountInr || 0) + (l.swsAmountInr || 0) + (l.caidcAmountInr || 0) + (l.otherCustomDutyInr || 0),
    0
  );
  // Treat per-line Part-III duties as complete only when their sum aligns with Part-I header BCD+SWS+CAIDC
  // (avoids dropping CAIDC/BCD when a line had IGST parsed but missed non-creditable duty!)
  const part3MatchesHeader =
    draft.lines.length > 0 &&
    explicitDutySum > 0 &&
    (nonCreditableTotal <= 0 || Math.abs(explicitDutySum - nonCreditableTotal) <= Math.max(5, nonCreditableTotal * 0.01));

  const rawBases = draft.lines.map((l) => {
    const lineAv = l.assessableValueInr || l.basicAmountInr || 0;
    const share = totalAv > 0 ? lineAv / totalAv : 1 / Math.max(1, draft.lines.length);
    const explicitDuty =
      (l.bcdAmountInr || 0) + (l.swsAmountInr || 0) + (l.caidcAmountInr || 0) + (l.otherCustomDutyInr || 0);
    const hasExplicit = part3MatchesHeader || (Boolean(l.hasExplicitBoeDuties) && (explicitDuty > 0 || nonCreditableTotal <= 0));
    const lineDuty = hasExplicit ? explicitDuty : Number((nonCreditableTotal * share).toFixed(2));
    return { val: lineAv + lineDuty, hasExplicit };
  });

  const explicitCount = rawBases.filter((r) => r.hasExplicit).length;
  const expectedTotalTaxable = Number((totalAv + nonCreditableTotal).toFixed(2));
  const rawBaseSum = rawBases.reduce((s, r) => s + r.val, 0);

  // Only scale uniformly if NONE of the lines carry complete per-item Part-III BOE duty records
  if (explicitCount === 0 && expectedTotalTaxable > 0 && rawBaseSum > 0 && Math.abs(expectedTotalTaxable - rawBaseSum) > 0.5) {
    const scaleFactor = expectedTotalTaxable / rawBaseSum;
    return rawBases.map((r) => Number((r.val * scaleFactor).toFixed(2)));
  }
  return rawBases.map((r) => Number(r.val.toFixed(2)));
}

/**
 * Generates an official NIC E-Way Bill Portal bulk import JSON (`version: "1.0.0621"`)
 * matching standard NIC `EWAY_BILL.json` structure strictly:
 * - Item taxableAmount = Assessable Value + BCD + SWS + CAIDC (Customs GST valuation base)
 * - Keeps distinct `productName` (Master Books Name) and `productDesc` (Exact BOE / Invoice GST Text)
 */
export function buildNicBoeEwayBillJson(params: {
  draft: ContainerBundleDraft;
  itemNamesAndDescs?: Array<{
    productName: string;
    productDesc: string;
    hsnCode?: string;
    quantity?: number;
    qtyUnit?: string;
    taxableAmount?: number;
    igstRate?: number;
  }>;
  transTypeOverride?: 1 | 2 | 3 | 4;
  fromTrdNameOverride?: string;
  fromGstinOverride?: string;
  fromAddr1Override?: string;
  fromAddr2Override?: string;
  fromPlaceOverride?: string;
  fromPincodeOverride?: string;
  fromStateCodeOverride?: number;
  actualFromStateCodeOverride?: number;
  userGstinOverride?: string;
  entityNameOverride?: string;
  entityAddressOverride?: string;
  entityAddr1Override?: string;
  entityAddr2Override?: string;
  entityPlaceOverride?: string;
  entityPincodeOverride?: string;
  toStateCodeOverride?: number;
  actualToStateCodeOverride?: number;
  transMode?: number;
  transporterName?: string;
  transporterId?: string;
  transDocNo?: string;
  transDocDate?: string;
  vehicleNo?: string;
  vehicleType?: "R" | "O";
  transDistanceKm?: number;
  preserveBoeIgstTotal?: boolean;
}): NicEwayBillPayload {
  const { draft, itemNamesAndDescs } = params;
  const portKey = (draft.portCode || "").trim().toUpperCase();
  const isCustomNaPort = portKey === "NA" || portKey === "NONE";
  const portMeta = isCustomNaPort
    ? { code: "NA", addr1: "", place: "", pincode: 0, stateCode: 0 }
    : ICD_PORT_DIRECTORY[portKey] || { code: portKey, addr1: "", place: "", pincode: 0, stateCode: 0 };

  const toGstin = (params.userGstinOverride || draft.consigneeGstin || draft.partyGstinOrLut || "").trim().toUpperCase();
  const toTrdName = (params.entityNameOverride || draft.consigneeName || "").trim();
  const rawConsAddr = params.entityAddressOverride || draft.consigneeAddress || "";
  const splitAddr = splitConsigneeAddress(rawConsAddr);
  const toPinStr = normalizePincode(params.entityPincodeOverride || draft.toPincode || extractPincodeFromText(rawConsAddr) || "");
  const toPinInt = Number(toPinStr) || 0;
  const toPinState = toPinInt > 0 ? indianPincodeToState(String(toPinInt)) : null;
  const toState = params.toStateCodeOverride || gstinToStateCodeInt(toGstin, toPinState?.stateCode ?? 0);
  const actualToState = params.actualToStateCodeOverride || toPinState?.stateCode || toState;

  const fromPinStr = normalizePincode(params.fromPincodeOverride !== undefined ? params.fromPincodeOverride : draft.fromPincode || "");
  const fromPinInt = Number(fromPinStr) || (isCustomNaPort ? toPinInt : portMeta.pincode);
  const fromPinState = fromPinInt > 0 ? indianPincodeToState(String(fromPinInt)) : null;
  const actualFromState = params.actualFromStateCodeOverride || fromPinState?.stateCode || portMeta.stateCode;
  const routeKey = `${fromPinInt}->${toPinInt}`;
  const defaultRouteDist =
    fromPinInt > 0 && toPinInt > 0
      ? ICD_ROUTE_DISTANCE_KM[routeKey] || estimateLocalPinDistanceKm(String(fromPinInt), String(toPinInt)) || 0
      : 0;
  const rawHdrAddr =
    params.fromAddr1Override !== undefined ? params.fromAddr1Override : draft.portHeaderAddress || "";
  const sanitizedHdrAddr =
    rawHdrAddr && !/BILL\s+OF|HOME\s+CONSUMPTION|^PORT\s*:\s*Nos\b/i.test(rawHdrAddr) ? rawHdrAddr : "";
  const fromAddr1 = cleanNicField(sanitizedHdrAddr || (isCustomNaPort ? "Custom Dispatch Address" : portMeta.addr1), 120);
  const fromAddr2Raw = cleanNicField(params.fromAddr2Override ?? "", 120);
  const fromAddr2 = fromAddr2Raw === "0" ? "" : fromAddr2Raw;
  const fromPlace = cleanNicField(
    (params.fromPlaceOverride !== undefined ? params.fromPlaceOverride : draft.portPlace) ||
      (isCustomNaPort ? "" : portMeta.place) ||
      "",
    50
  );

  const lineTaxableBases = computeDefaultBoeLineTaxableAmounts(draft);

  function cleanNicField(v: string, maxLen = 100): string {
    return String(v ?? "")
      .replace(/[\u0000-\u001F\u007F]+/g, " ")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, maxLen);
  }

  const itemList: NicEwayBillItem[] = draft.lines.map((l, idx) => {
    const custom = itemNamesAndDescs?.[idx];
    const defaultTaxable = lineTaxableBases[idx] ?? 0;

    const prodName = cleanNicField(custom?.productName || l.itemName || "IMPORTED GOODS", 100) || "IMPORTED GOODS";
    const prodDesc = cleanNicField(custom?.productDesc || draft.rawBoeDescriptions?.[idx] || l.itemName || prodName, 100) || prodName;
    const hsnDigits = String(custom?.hsnCode || l.hsnCode || "").replace(/\D/g, "").slice(0, 8);
    const hsnCode = hsnDigits ? Number(hsnDigits) || 0 : 0;
    const rawQty = Number(custom?.quantity ?? l.qty) || 1;
    const qty = Number(rawQty.toFixed(4));
    const qtyUnit = normalizeNicUqc(custom?.qtyUnit || l.unit || "PCS");
    const taxableAmount = Number((custom?.taxableAmount ?? defaultTaxable).toFixed(2));
    const igstRate = Number(custom?.igstRate ?? l.gstRate ?? 18);

    return {
      itemNo: idx + 1,
      productName: prodName,
      productDesc: prodDesc,
      hsnCode,
      quantity: qty,
      qtyUnit,
      taxableAmount,
      sgstRate: 0,
      cgstRate: 0,
      igstRate,
      cessRate: 0,
      cessNonAdvol: 0,
    };
  });

  const hasCustomTaxAmounts = Boolean(itemNamesAndDescs?.some((c) => c.taxableAmount !== undefined || c.igstRate !== undefined));
  const totalValue = Number(itemList.reduce((s, it) => s + it.taxableAmount, 0).toFixed(2));
  const computedIgst = Number(
    itemList.reduce((s, it) => s + Number(((it.taxableAmount * it.igstRate) / 100).toFixed(2)), 0).toFixed(2)
  );
  // Prefer exact line-sum computed IGST when itemized rates align with BOE Challan (avoids 1-rupee challan rounding drift)
  const itemRatesCloseToChallan =
    computedIgst > 0 && (draft.totalIgstInr <= 0 || Math.abs(computedIgst - draft.totalIgstInr) <= Math.max(5, draft.totalIgstInr * 0.015));
  const igstValue =
    params.preserveBoeIgstTotal && draft.sourceFormat === "EWAY_BILL_JSON" && draft.totalIgstInr > 0
      ? Number(draft.totalIgstInr.toFixed(2))
      : itemRatesCloseToChallan
        ? computedIgst
        : draft.totalIgstInr > 0 && (params.preserveBoeIgstTotal || !hasCustomTaxAmounts)
          ? Number(draft.totalIgstInr.toFixed(2))
          : computedIgst || Number((draft.totalIgstInr || 0).toFixed(2));
  const othValue = Number((draft.fineInr || 0).toFixed(2));
  const totInvValue = Number((totalValue + igstValue + othValue).toFixed(2));

  const realHsnItems = itemList.filter((it) => it.hsnCode >= 1000);
  const topPool = realHsnItems.length > 0 ? realHsnItems : itemList;
  const topItem = topPool.reduce(
    (best, cur) => (cur.taxableAmount > (best?.taxableAmount ?? -1) ? cur : best),
    topPool[0]
  );
  const mainHsnCode = Number(topItem?.hsnCode || 0) || 0;

  const docDateDmy = toDmyDate(draft.boeOrShippingBillDate || draft.postingDate);
  const cleanTransDocNoRaw = cleanNicField(params.transDocNo ?? "", 15);
  const cleanTransDocNo = cleanTransDocNoRaw === "0" ? "" : cleanTransDocNoRaw;
  const transDocDateDmy = cleanTransDocNo
    ? params.transDocDate
      ? toDmyDate(params.transDocDate)
      : docDateDmy
    : "";
  const cleanToAddr2Raw = cleanNicField(params.entityAddr2Override || splitAddr.addr2 || "", 120);
  const cleanToAddr2 = cleanToAddr2Raw === "0" ? "" : cleanToAddr2Raw;

  return {
    version: "1.0.0621",
    billLists: [
      {
        userGstin: toGstin,
        supplyType: "I",
        subSupplyType: 2,
        subSupplyDesc: "",
        docType: "BOE",
        docNo: sanitizeNicDocNo(draft.boeOrShippingBillNo || draft.invoiceNo || ""),
        docDate: docDateDmy,
        transType:
          params.transTypeOverride && [1, 2, 3, 4].includes(params.transTypeOverride)
            ? params.transTypeOverride
            : actualToState !== toState
              ? 2
              : 1,
        fromGstin: (params.fromGstinOverride || "URP").trim().toUpperCase(),
        fromTrdName: cleanNicField(params.fromTrdNameOverride || draft.partyName || "OVERSEAS SUPPLIER", 100).replace(/,\s*$/, ""),
        fromAddr1: fromAddr1,
        fromAddr2: fromAddr2,
        fromPlace,
        fromPincode: fromPinInt,
        fromStateCode: 99,
        ...(params.fromStateCodeOverride ? { fromStateCode: params.fromStateCodeOverride } : {}),
        actualFromStateCode: actualFromState,
        toGstin,
        toTrdName: cleanNicField(toTrdName || "IMPORTER COMPANY", 100).replace(/,\s*$/, ""),
        toAddr1: cleanNicField(params.entityAddr1Override || splitAddr.addr1 || "Registered Office", 120),
        toAddr2: cleanToAddr2,
        toPlace: cleanNicField(params.entityPlaceOverride || splitAddr.place || "", 50),
        toPincode: toPinInt,
        toStateCode: toState,
        actualToStateCode: actualToState,
        totalValue,
        cgstValue: 0,
        sgstValue: 0,
        igstValue,
        cessValue: 0,
        TotNonAdvolVal: 0,
        OthValue: othValue,
        totInvValue,
        ...(params.transMode === 0 ||
        (cleanNicField(params.transporterId ?? "", 15).trim() &&
          !sanitizeNicVehicleNo(params.vehicleNo ?? "") &&
          (!cleanTransDocNo || !params.transMode || Number(params.transMode) === 1))
          ? {
              transDistance:
                Number(params.transDistanceKm) > 0
                  ? Math.round(Number(params.transDistanceKm))
                  : Number(draft.distanceKm) > 0
                    ? Math.round(Number(draft.distanceKm))
                    : defaultRouteDist,
              transporterName: cleanNicField(params.transporterName ?? "", 100),
              transporterId: cleanNicField(params.transporterId ?? "", 15).toUpperCase(),
              transDocNo: "",
              transDocDate: "",
              vehicleNo: "",
            }
          : {
              transMode: Number(params.transMode) || 1,
              transDistance:
                Number(params.transDistanceKm) > 0
                  ? Math.round(Number(params.transDistanceKm))
                  : Number(draft.distanceKm) > 0
                    ? Math.round(Number(draft.distanceKm))
                    : defaultRouteDist,
              transporterName: cleanNicField(params.transporterName ?? "", 100),
              transporterId: cleanNicField(params.transporterId ?? "", 15).toUpperCase(),
              transDocNo: cleanTransDocNo,
              transDocDate: transDocDateDmy,
              vehicleNo: sanitizeNicVehicleNo(params.vehicleNo ?? ""),
              vehicleType: params.vehicleType || "R",
            }),
        mainHsnCode,
        itemList,
      },
    ],
  };
}

export function validateNicBoeEwayJson(
  payload: NicEwayBillPayload,
  boeRef?: {
    totalAssessableInr?: number;
    bcdInr?: number;
    swsInr?: number;
    caidcOrOtherDutyInr?: number;
    totalIgstInr?: number;
  }
): {
  ok: boolean;
  checks: Array<{ label: string; ok: boolean; detail: string }>;
} {
  const b = payload.billLists?.[0];
  if (!b) return { ok: false, checks: [{ label: "Bill Data", ok: false, detail: "No bill entry present" }] };
  const fromPinState = indianPincodeToState(String(b.fromPincode));
  const toPinState = indianPincodeToState(String(b.toPincode));
  const isDefaultPortDispatch = /^PORT\s*:/i.test((b.fromAddr1 || "").trim());
  const shipDiffers = b.actualToStateCode !== b.toStateCode || [2, 4].includes(b.transType);
  const dispatchDiffers = !isDefaultPortDispatch || [3, 4].includes(b.transType);
  const expectedTransType =
    dispatchDiffers && shipDiffers ? 4 : shipDiffers ? 2 : dispatchDiffers ? 3 : 1;
  const lineTaxableSum = Number(b.itemList.reduce((s, it) => s + Number(it.taxableAmount || 0), 0).toFixed(2));
  const lineIgstSum = Number(
    b.itemList.reduce((s, it) => s + Number(((it.taxableAmount * it.igstRate) / 100).toFixed(2)), 0).toFixed(2)
  );
  const expectedBoeTaxable =
    boeRef && (boeRef.totalAssessableInr || 0) > 0
      ? Number(
          (
            (boeRef.totalAssessableInr || 0) +
            (boeRef.bcdInr || 0) +
            (boeRef.swsInr || 0) +
            (boeRef.caidcOrOtherDutyInr || 0)
          ).toFixed(2)
        )
      : 0;
  const hasControlChars = [
    b.fromTrdName,
    b.fromAddr1,
    b.fromAddr2,
    b.fromPlace,
    b.toTrdName,
    b.toAddr1,
    b.toAddr2,
    b.toPlace,
    b.transporterName,
  ].some((s) => /[\u0000-\u001F\u007F]/.test(String(s || "")));
  const hasPortNoise = /\bNos\s+\d/i.test(b.fromAddr1 || "");
  const vehOk = !b.vehicleNo || isValidNicVehicleNo(b.vehicleNo);
  const tidOk = !b.transporterId || isValidNicTransporterId(b.transporterId);
  const hasPartBOrTrans =
    b.transMode === 1
      ? Boolean((b.vehicleNo && vehOk) || (b.transporterId && tidOk))
      : Boolean((b.transDocNo && b.transDocNo !== "0") || (b.transporterId && tidOk));
  const checks = [
    {
      label: "Importer GSTIN (15-char checksum)",
      ok: verifyGstinChecksum(b.userGstin) && b.fromGstin === "URP",
      detail: `to=${b.userGstin || "Missing"}, from=${b.fromGstin || "Missing"}`,
    },
    {
      label: "BOE Document No. & Date (Rule 46)",
      ok:
        Boolean(b.docNo) &&
        b.docNo.length <= 16 &&
        /^[A-Z0-9/\-]+$/.test(b.docNo) &&
        /^\d{2}\/\d{2}\/20\d{2}$/.test(b.docDate),
      detail: `${b.docType} ${b.docNo || "Missing"} dt ${b.docDate}`,
    },
    {
      label: "Clean Supplier & Address Text (No Newlines / Noise)",
      ok:
        !hasControlChars &&
        !hasPortNoise &&
        b.fromTrdName.trim().length >= 2 &&
        b.fromPlace.trim().length >= 3 &&
        b.toPlace.trim().length >= 3,
      detail: hasControlChars
        ? "Contains control/newline chars"
        : hasPortNoise
          ? "fromAddr1 has ICEGATE table noise"
          : `${b.fromPlace} → ${b.toPlace}`,
    },
    {
      label: "Dispatch PIN -> Actual From State & Distance",
      ok:
        /^[1-9]\d{5}$/.test(String(b.fromPincode)) &&
        b.actualFromStateCode >= 1 &&
        (!fromPinState || fromPinState.stateCode === b.actualFromStateCode) &&
        b.transDistance > 0 &&
        b.transDistance <= 4000 &&
        (isDefaultPortDispatch || [3, 4].includes(b.transType)),
      detail: `fromState=${b.fromStateCode}, actualFrom=${b.actualFromStateCode} (${fromPinState?.stateName || "Port"}), PIN=${b.fromPincode}, ${b.transDistance} km`,
    },
    {
      label: "Ship-To PIN -> State Code & Transaction Mode",
      ok:
        /^[1-9]\d{5}$/.test(String(b.toPincode)) &&
        b.toStateCode >= 1 &&
        b.actualToStateCode >= 1 &&
        (!toPinState || toPinState.stateCode === b.actualToStateCode) &&
        (b.actualToStateCode === b.toStateCode || [2, 4].includes(b.transType)) &&
        b.transType === expectedTransType,
      detail: `PIN=${b.toPincode}, BillState=${b.toStateCode}, ShipState=${b.actualToStateCode} (${toPinState?.stateName || ""}), transType=${b.transType}`,
    },
    {
      label: "Part-B Vehicle / Transporter Ready (NIC Required)",
      ok: vehOk && tidOk && hasPartBOrTrans,
      detail: !vehOk
        ? `Invalid Vehicle "${b.vehicleNo}"`
        : !tidOk
          ? `Invalid Transporter ID "${b.transporterId}"`
          : hasPartBOrTrans
            ? [b.vehicleNo, b.transporterId, b.transDocNo].filter(Boolean).join(" • ")
            : "Add Vehicle No. or 15-char Transporter ID before portal upload",
    },
    {
      label: "All Items Have Numeric 4-8 Digit HSN + UQC + Name/Desc",
      ok:
        b.itemList.length > 0 &&
        b.itemList.every(
          (it) =>
            typeof it.hsnCode === "number" &&
            Number.isInteger(it.hsnCode) &&
            /^\d{4,8}$/.test(String(it.hsnCode)) &&
            it.qtyUnit.length === 3 &&
            it.productName.trim().length > 0 &&
            it.productDesc.trim().length > 0
        ),
      detail: `${b.itemList.length} items ready (mainHSN=${b.mainHsnCode})`,
    },
    {
      label: "Line Taxable Sum = Header totalValue (AV+BCD+SWS+CAIDC)",
      ok:
        b.totalValue > 0 &&
        Math.abs(lineTaxableSum - b.totalValue) <= 0.05 &&
        (expectedBoeTaxable <= 0 || Math.abs(b.totalValue - expectedBoeTaxable) <= 2),
      detail: `Lines ₹${lineTaxableSum.toFixed(2)} | Header ₹${b.totalValue.toFixed(2)}${expectedBoeTaxable > 0 ? ` | BOE ₹${expectedBoeTaxable.toFixed(2)}` : ""}`,
    },
    {
      label: "Line IGST Sum = Header igstValue & BOE Challan",
      ok:
        Math.abs(lineIgstSum - b.igstValue) <= 1.0 &&
        (!boeRef?.totalIgstInr || Math.abs(b.igstValue - boeRef.totalIgstInr) <= Math.max(2, boeRef.totalIgstInr * 0.001)),
      detail: `Lines ₹${lineIgstSum.toFixed(2)} | Header ₹${b.igstValue.toFixed(2)}${boeRef?.totalIgstInr ? ` | BOE ₹${boeRef.totalIgstInr.toFixed(2)}` : ""}`,
    },
    {
      label: "Taxable + IGST + Other = Total Inv Value",
      ok: b.totalValue > 0 && Math.abs(b.totalValue + b.igstValue + b.OthValue - b.totInvValue) < 1,
      detail: `₹${b.totalValue.toFixed(2)} + IGST ₹${b.igstValue.toFixed(2)} + Oth ₹${b.OthValue.toFixed(2)} = ₹${b.totInvValue.toFixed(2)}`,
    },
  ];
  return { ok: checks.every((c) => c.ok), checks };
}
