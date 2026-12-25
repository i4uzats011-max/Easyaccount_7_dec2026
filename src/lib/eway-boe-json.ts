import { extractPincodeFromText, normalizePincode } from "./pincode-utils";
import type { ContainerBundleDraft } from "./container-bundle-parser";

export interface NicEwayBillItem {
  itemNo: number;
  productName: string;
  productDesc: string;
  hsnCode: string;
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
  transMode: number;
  transDistance: number;
  transporterName: string;
  transporterId: string;
  transDocNo: string;
  transDocDate: string; // DD/MM/YYYY
  vehicleNo: string;
  vehicleType: "R" | "O";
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
  "301704->110042": 169,
  "301704->110039": 141,
  "301704->110086": 141,
  "301704->110083": 127,
};

export const KNOWN_BOE_TRANSPORTERS: Array<{ name: string; gstin: string }> = [
  { name: "AAYU LOGISTICS PRIVATE LIMITED", gstin: "06AAOCA6667J1Z4" },
];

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
  if (/^\d{2}\/\d{2}\/20\d{2}$/.test(s)) return s;
  const iso = s.match(/^(20\d{2})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1]}`;
  const d = new Date();
  return `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`;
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
  if (!clean) return { addr1: "", addr2: "", place: "NEW DELHI" };
  const parts = clean.split(",").map((x) => x.trim()).filter(Boolean);
  const addr1 = parts.slice(0, Math.min(2, Math.ceil(parts.length / 2))).join(", ").slice(0, 100);
  const rest = parts.slice(Math.min(2, Math.ceil(parts.length / 2)));
  const addr2 = rest.slice(0, Math.max(1, rest.length - 2)).join(", ").slice(0, 100);
  const cityCand = rest.find((p) => /DELHI|MUMBAI|GURUGRAM|NOIDA|ALWAR|JAIPUR|AHMEDABAD|SURAT|LUDHIANA|BENGALURU/i.test(p));
  const place = (cityCand || parts[parts.length - 2] || "NEW DELHI").replace(/\d{6}/g, "").trim().slice(0, 50) || "NEW DELHI";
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
  const rawBases = draft.lines.map((l) => {
    const lineAv = l.assessableValueInr || l.basicAmountInr || 0;
    const share = totalAv > 0 ? lineAv / totalAv : 1 / Math.max(1, draft.lines.length);
    const explicitDuty =
      (l.bcdAmountInr || 0) + (l.swsAmountInr || 0) + (l.caidcAmountInr || 0) + (l.otherCustomDutyInr || 0);
    const hasExplicit = Boolean(l.hasExplicitBoeDuties) || explicitDuty > 0;
    const lineDuty = hasExplicit ? explicitDuty : Number((nonCreditableTotal * share).toFixed(2));
    return { val: lineAv + lineDuty, hasExplicit };
  });

  const explicitCount = rawBases.filter((r) => r.hasExplicit).length;
  const expectedTotalTaxable = Number((totalAv + nonCreditableTotal).toFixed(2));
  const rawBaseSum = rawBases.reduce((s, r) => s + r.val, 0);

  // Only scale uniformly if NONE of the lines carry per-item Part-III BOE duty records
  if (explicitCount === 0 && expectedTotalTaxable > 0 && rawBaseSum > 0 && Math.abs(expectedTotalTaxable - rawBaseSum) > 0.5) {
    const scaleFactor = expectedTotalTaxable / rawBaseSum;
    return rawBases.map((r) => Number((r.val * scaleFactor).toFixed(2)));
  }
  return rawBases.map((r) => Number(r.val.toFixed(2)));
}

/**
 * Generates an official NIC E-Way Bill Portal bulk import JSON (`version: "1.0.0621"`)
 * matching UTRAKSHI OVERSEAS / INFINITY `EWAY_BILL.json` structure strictly:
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
  userGstinOverride?: string;
  entityNameOverride?: string;
  entityAddressOverride?: string;
  entityAddr1Override?: string;
  entityAddr2Override?: string;
  entityPlaceOverride?: string;
  entityPincodeOverride?: string;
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
  const portKey = (draft.portCode || "INCML6").trim().toUpperCase();
  const portMeta = ICD_PORT_DIRECTORY[portKey] || ICD_PORT_DIRECTORY.INCML6;

  const toGstin = (params.userGstinOverride || draft.consigneeGstin || draft.partyGstinOrLut || "").trim().toUpperCase();
  const toTrdName = (params.entityNameOverride || draft.consigneeName || "").trim();
  const rawConsAddr = params.entityAddressOverride || draft.consigneeAddress || "";
  const splitAddr = splitConsigneeAddress(rawConsAddr);
  const toPinStr = normalizePincode(params.entityPincodeOverride || draft.toPincode || extractPincodeFromText(rawConsAddr) || "");
  const toPinInt = Number(toPinStr) || 110042;
  const toState = gstinToStateCodeInt(toGstin, 7);

  const fromPinInt = Number(normalizePincode(draft.fromPincode || "")) || portMeta.pincode;
  const routeKey = `${fromPinInt}->${toPinInt}`;
  const defaultRouteDist = ICD_ROUTE_DISTANCE_KM[routeKey] || 169;
  const fromAddr1 = (draft.portHeaderAddress || portMeta.addr1).slice(0, 120);
  const fromPlace = (draft.portPlace || portMeta.place).slice(0, 50);

  const lineTaxableBases = computeDefaultBoeLineTaxableAmounts(draft);

  const itemList: NicEwayBillItem[] = draft.lines.map((l, idx) => {
    const custom = itemNamesAndDescs?.[idx];
    const defaultTaxable = lineTaxableBases[idx] ?? 0;

    const prodName = (custom?.productName || l.itemName || "IMPORTED GOODS").trim().slice(0, 100);
    const prodDesc = (custom?.productDesc || draft.rawBoeDescriptions?.[idx] || l.itemName || prodName).trim().slice(0, 100);
    const hsn = (custom?.hsnCode || l.hsnCode || "8471").replace(/\D/g, "").slice(0, 8) || "8471";
    const qty = Number(custom?.quantity ?? l.qty) || 1;
    const qtyUnit = (custom?.qtyUnit || l.unit || "PCS").toUpperCase();
    const taxableAmount = Number((custom?.taxableAmount ?? defaultTaxable).toFixed(2));
    const igstRate = Number(custom?.igstRate ?? l.gstRate ?? 18);

    return {
      itemNo: idx + 1,
      productName: prodName,
      productDesc: prodDesc,
      hsnCode: hsn,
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

  const realHsnItems = itemList.filter((it) => it.hsnCode !== "8471" || draft.lines[it.itemNo - 1]?.hsnCode === "8471");
  const topPool = realHsnItems.length > 0 ? realHsnItems : itemList;
  const topItem = topPool.reduce(
    (best, cur) => (cur.taxableAmount > (best?.taxableAmount ?? -1) ? cur : best),
    topPool[0]
  );
  const mainHsnCode = Number(topItem?.hsnCode || 8471) || 8471;

  const docDateDmy = toDmyDate(draft.boeOrShippingBillDate || draft.postingDate);
  const transDocDateDmy = toDmyDate(draft.postingDate || draft.boeOrShippingBillDate);

  return {
    version: "1.0.0621",
    billLists: [
      {
        userGstin: toGstin,
        supplyType: "I",
        subSupplyType: 2,
        subSupplyDesc: "",
        docType: "BOE",
        docNo: (draft.boeOrShippingBillNo || draft.invoiceNo || "").trim(),
        docDate: docDateDmy,
        transType: 1,
        fromGstin: "URP",
        fromTrdName: (draft.partyName || "OVERSEAS SUPPLIER").trim().slice(0, 100),
        fromAddr1: fromAddr1,
        fromAddr2: "0",
        fromPlace,
        fromPincode: fromPinInt,
        fromStateCode: 99,
        actualFromStateCode: portMeta.stateCode,
        toGstin,
        toTrdName: toTrdName || "IMPORTER COMPANY",
        toAddr1: (params.entityAddr1Override ?? splitAddr.addr1) || "Registered Office",
        toAddr2: (params.entityAddr2Override ?? splitAddr.addr2) || "0",
        toPlace: (params.entityPlaceOverride ?? splitAddr.place) || "NEW DELHI",
        toPincode: toPinInt,
        toStateCode: toState,
        actualToStateCode: toState,
        totalValue,
        cgstValue: 0,
        sgstValue: 0,
        igstValue,
        cessValue: 0,
        TotNonAdvolVal: 0,
        OthValue: othValue,
        totInvValue,
        transMode: Number(params.transMode) || 1,
        transDistance: Number(params.transDistanceKm ?? draft.distanceKm) || defaultRouteDist,
        transporterName: (params.transporterName ?? "").trim(),
        transporterId: (params.transporterId ?? "").trim().toUpperCase(),
        transDocNo: (params.transDocNo ?? "").trim() || "0",
        transDocDate: params.transDocDate ? toDmyDate(params.transDocDate) : transDocDateDmy,
        vehicleNo: (params.vehicleNo ?? "").trim().toUpperCase(),
        vehicleType: params.vehicleType || "R",
        mainHsnCode,
        itemList,
      },
    ],
  };
}

export function validateNicBoeEwayJson(payload: NicEwayBillPayload): {
  ok: boolean;
  checks: Array<{ label: string; ok: boolean; detail: string }>;
} {
  const b = payload.billLists?.[0];
  if (!b) return { ok: false, checks: [{ label: "Bill Data", ok: false, detail: "No bill entry present" }] };
  const checks = [
    {
      label: "Importer GSTIN (15-char)",
      ok: /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(b.userGstin),
      detail: b.userGstin || "Missing GSTIN",
    },
    {
      label: "BOE Document No. & Date",
      ok: Boolean(b.docNo) && /^\d{2}\/\d{2}\/20\d{2}$/.test(b.docDate),
      detail: `${b.docType} ${b.docNo || "Missing"} dt ${b.docDate}`,
    },
    {
      label: "Foreign From State Code = 99 & Valid Port PIN",
      ok: b.fromStateCode === 99 && /^\d{6}$/.test(String(b.fromPincode)),
      detail: `fromState=99, actualState=${b.actualFromStateCode}, PIN=${b.fromPincode}`,
    },
    {
      label: "Importer To PIN & State Code",
      ok: /^\d{6}$/.test(String(b.toPincode)) && b.toStateCode >= 1,
      detail: `PIN=${b.toPincode}, State=${b.toStateCode}`,
    },
    {
      label: "All Items Have 4-8 Digit HSN + Name + BOE Desc",
      ok: b.itemList.length > 0 && b.itemList.every((it) => /^\d{4,8}$/.test(it.hsnCode) && it.productName.trim() && it.productDesc.trim()),
      detail: `${b.itemList.length} items ready`,
    },
    {
      label: "Taxable + IGST + Other = Total Inv Value",
      ok: b.totalValue > 0 && Math.abs(b.totalValue + b.igstValue + b.OthValue - b.totInvValue) < 1,
      detail: `₹${b.totalValue.toFixed(2)} + IGST ₹${b.igstValue.toFixed(2)} = ₹${b.totInvValue.toFixed(2)}`,
    },
  ];
  return { ok: checks.every((c) => c.ok), checks };
}
