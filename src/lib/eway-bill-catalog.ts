import type { NicEwayBillEntry, NicEwayBillItem, NicEwayBillPayload } from "./eway-boe-json";
import {
  normalizeNicUqc,
  round2,
  sanitizeNicDocNo,
  sanitizeNicText,
  sanitizeNicVehicleNo,
  toDmyDateIst,
} from "./nic-eway-einvoice";

export const EWAY_SUPPLY_TYPES = [
  { code: "O" as const, label: "Outward" },
  { code: "I" as const, label: "Inward" },
];

export const EWAY_SUB_SUPPLY_TYPES = [
  { id: 1, label: "Supply", supplies: ["O", "I"], defaultDoc: "INV" },
  { id: 2, label: "Import", supplies: ["I"], defaultDoc: "BOE" },
  { id: 3, label: "Export", supplies: ["O"], defaultDoc: "INV" },
  { id: 4, label: "Job Work", supplies: ["O"], defaultDoc: "CHL" },
  { id: 5, label: "For Own Use", supplies: ["O", "I"], defaultDoc: "CHL" },
  { id: 6, label: "Job Work Returns", supplies: ["I"], defaultDoc: "CHL" },
  { id: 7, label: "Sales Return", supplies: ["I"], defaultDoc: "CHL" },
  { id: 8, label: "Others (Specify)", supplies: ["O", "I"], defaultDoc: "OTH" },
  { id: 9, label: "SKD / CKD / Lots", supplies: ["O", "I"], defaultDoc: "CHL" },
  { id: 10, label: "Line Sales", supplies: ["O"], defaultDoc: "CHL" },
  { id: 11, label: "Recipient Not Known", supplies: ["O"], defaultDoc: "CHL" },
  { id: 12, label: "Exhibition or Fairs", supplies: ["O", "I"], defaultDoc: "CHL" },
] as const;

export const EWAY_DOC_TYPES = [
  { code: "INV", label: "Tax Invoice" },
  { code: "BIL", label: "Bill of Supply" },
  { code: "BOE", label: "Bill of Entry (Import)" },
  { code: "CHL", label: "Delivery Challan" },
  { code: "CNT", label: "Credit Note" },
  { code: "OTH", label: "Others" },
] as const;

export const EWAY_TRANS_TYPES = [
  { id: 1, label: "Regular" },
  { id: 2, label: "Bill To - Ship To" },
  { id: 3, label: "Bill From - Dispatch From" },
  { id: 4, label: "Combination of 2 and 3" },
] as const;

export const EWAY_TRANS_MODES = [
  { id: 1, label: "Road" },
  { id: 2, label: "Rail" },
  { id: 3, label: "Air" },
  { id: 4, label: "Ship" },
] as const;

export const EWAY_VEHICLE_TYPES = [
  { code: "R" as const, label: "Regular" },
  { code: "O" as const, label: "Over Dimensional Cargo (ODC)" },
];

export const EWAY_CANCEL_REASONS = [
  { code: "1", label: "1 — Duplicate" },
  { code: "2", label: "2 — Order Cancelled" },
  { code: "3", label: "3 — Data Entry Mistake" },
  { code: "4", label: "4 — Others" },
] as const;

export const EWAY_EXTEND_REASONS = [
  { code: 1, label: "1 — Natural Calamity" },
  { code: 2, label: "2 — Law and Order Situation" },
  { code: 4, label: "4 — Transshipment" },
  { code: 5, label: "5 — Accident" },
  { code: 99, label: "99 — Others" },
] as const;

export const EWAY_TRANSIT_TYPES = [
  { code: "R" as const, label: "R — Road" },
  { code: "W" as const, label: "W — Warehouse" },
  { code: "O" as const, label: "O — Others" },
];

/**
 * Resolves NIC-valid supplyType / subSupplyType / docType defaults for Tax Invoice,
 * Import BOE, Export, Credit Note (CNT / Sales Return), and Debit Note (OTH + Sub 8).
 * Note: Official NIC E-Way Bill API rejects docType="DBN" — Debit Notes MUST use
 * docType="OTH" + subSupplyType="8" + subSupplyDesc="Debit Note / Return" (or CHL/INV).
 */
export function resolveEwayDocDefaults(input: {
  voucherType?: string;
  isSales: boolean;
  isImportBoe?: boolean;
  isExport?: boolean;
  isBillOfSupply?: boolean;
  isChallan?: boolean;
}): {
  supplyType: "O" | "I";
  subSupplyType: string;
  subSupplyDesc: string;
  docType: "INV" | "BIL" | "BOE" | "CHL" | "CNT" | "OTH";
} {
  const vt = String(input.voucherType || "").toUpperCase();
  if (input.isImportBoe) {
    return { supplyType: "I", subSupplyType: "2", subSupplyDesc: "", docType: "BOE" };
  }
  if (vt === "CREDIT_NOTE") {
    return { supplyType: "I", subSupplyType: "7", subSupplyDesc: "", docType: "CNT" };
  }
  if (vt === "DEBIT_NOTE") {
    return { supplyType: "O", subSupplyType: "8", subSupplyDesc: "Debit Note / Return", docType: "OTH" };
  }
  if (input.isExport && input.isSales) {
    return { supplyType: "O", subSupplyType: "3", subSupplyDesc: "", docType: "INV" };
  }
  if (input.isBillOfSupply) {
    return { supplyType: input.isSales ? "O" : "I", subSupplyType: "1", subSupplyDesc: "", docType: "BIL" };
  }
  if (input.isChallan) {
    return { supplyType: input.isSales ? "O" : "I", subSupplyType: "4", subSupplyDesc: "", docType: "CHL" };
  }
  return { supplyType: input.isSales ? "O" : "I", subSupplyType: "1", subSupplyDesc: "", docType: "INV" };
}

export interface GenericEwayBuildInput {
  userGstin: string;
  supplyType: "O" | "I";
  subSupplyType: number;
  subSupplyDesc?: string;
  docType: string;
  docNo: string;
  docDateIso: string;
  transType?: number;
  fromGstin?: string;
  fromName: string;
  fromAddr1: string;
  fromAddr2?: string;
  fromPlace: string;
  fromPincode: number;
  fromStateCode: number;
  toGstin?: string;
  toName: string;
  toAddr1: string;
  toAddr2?: string;
  toPlace: string;
  toPincode: number;
  toStateCode: number;
  transMode?: number;
  transDistanceKm: number;
  transporterName?: string;
  transporterId?: string;
  transDocNo?: string;
  transDocDateIso?: string;
  vehicleNo?: string;
  vehicleType?: "R" | "O";
  items: Array<{
    name: string;
    desc?: string;
    hsnCode: string;
    qty: number;
    unit: string;
    taxableAmount: number;
    cgstRate?: number;
    sgstRate?: number;
    igstRate?: number;
    cessRate?: number;
  }>;
  otherValue?: number;
}

function isoToDdmmyyyy(iso?: string): string {
  if (!iso || !/^\d{4}-\d{2}-\d{2}/.test(iso)) {
    const ist = new Date(Date.now() + 5.5 * 3600 * 1000);
    return `${String(ist.getUTCDate()).padStart(2, "0")}/${String(ist.getUTCMonth() + 1).padStart(2, "0")}/${ist.getUTCFullYear()}`;
  }
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

export function buildUniversalNicEwayBillJson(input: GenericEwayBuildInput): NicEwayBillPayload {
  const isBillOfSupply = input.docType === "BIL";
  const isChallan = input.docType === "CHL";
  const itemList: NicEwayBillItem[] = input.items.map((it, idx) => {
    const cgstRate = isBillOfSupply ? 0 : Number(it.cgstRate || 0);
    const sgstRate = isBillOfSupply ? 0 : Number(it.sgstRate || 0);
    const igstRate = isBillOfSupply ? 0 : Number(it.igstRate || 0);
    const cessRate = isBillOfSupply ? 0 : Number(it.cessRate || 0);
    const safeIgst = cgstRate > 0 || sgstRate > 0 ? 0 : igstRate;
    return {
      itemNo: idx + 1,
      productName: sanitizeNicText(it.name, 100) || "Goods",
      productDesc: sanitizeNicText(it.desc || it.name, 100) || "Goods",
      hsnCode: Number(String(it.hsnCode || "0").replace(/\D/g, "").slice(0, 8)) || 0,
      quantity: Number((Number(it.qty || 0) || 1).toFixed(3)),
      qtyUnit: normalizeNicUqc(it.unit),
      taxableAmount: round2(Number(it.taxableAmount || 0)),
      sgstRate: safeIgst > 0 ? 0 : sgstRate,
      cgstRate: safeIgst > 0 ? 0 : cgstRate,
      igstRate: safeIgst,
      cessRate,
      cessNonAdvol: 0,
    };
  });

  const totalValue = round2(itemList.reduce((s, it) => s + it.taxableAmount, 0));
  const cgstValue = round2(itemList.reduce((s, it) => s + round2((it.taxableAmount * it.cgstRate) / 100), 0));
  const sgstValue = round2(itemList.reduce((s, it) => s + round2((it.taxableAmount * it.sgstRate) / 100), 0));
  const igstValue = round2(itemList.reduce((s, it) => s + round2((it.taxableAmount * it.igstRate) / 100), 0));
  const cessValue = round2(itemList.reduce((s, it) => s + round2((it.taxableAmount * it.cessRate) / 100), 0));
  const otherVal = round2(Number(input.otherValue || 0));
  const totInvValue = round2(totalValue + cgstValue + sgstValue + igstValue + cessValue + otherVal);
  const mainHsnCode = Number(itemList[0]?.hsnCode || 0) || 0;

  const cleanVehOut = sanitizeNicVehicleNo(input.vehicleNo || "");
  const cleanTidOut = (input.transporterId || "").trim().toUpperCase().slice(0, 15);
  const cleanDocOut = sanitizeNicText(input.transDocNo || "", 15);
  const isPartAOnlyJson = Boolean(
    input.transMode === 0 ||
      (cleanTidOut && !cleanVehOut && (!cleanDocOut || !input.transMode || input.transMode === 1))
  );

  const entry: NicEwayBillEntry = {
    userGstin: (input.userGstin || "URP").trim().toUpperCase(),
    supplyType: input.supplyType,
    subSupplyType: input.subSupplyType,
    subSupplyDesc:
      input.subSupplyType === 8
        ? sanitizeNicText(input.subSupplyDesc || "Others", 20)
        : isChallan
          ? sanitizeNicText(input.subSupplyDesc || "Delivery Challan", 20)
          : sanitizeNicText(input.subSupplyDesc || "", 20),
    docType: input.docType,
    docNo: sanitizeNicDocNo(input.docNo) || "DOC-1",
    docDate: input.docDateIso ? toDmyDateIst(input.docDateIso) : isoToDdmmyyyy(input.docDateIso),
    transType: input.transType ?? 1,
    fromGstin: (input.fromGstin || (input.subSupplyType === 2 ? "URP" : input.userGstin) || "URP").trim().toUpperCase(),
    fromTrdName: sanitizeNicText(input.fromName, 100),
    fromAddr1: sanitizeNicText(input.fromAddr1, 120),
    fromAddr2: sanitizeNicText(input.fromAddr2 || "", 120),
    fromPlace: sanitizeNicText(input.fromPlace, 50),
    fromPincode: Number(input.fromPincode || 0),
    fromStateCode: Number(input.fromStateCode || 0),
    actualFromStateCode: Number(input.fromStateCode || 0),
    toGstin: (input.toGstin || "URP").trim().toUpperCase(),
    toTrdName: sanitizeNicText(input.toName, 100),
    toAddr1: sanitizeNicText(input.toAddr1, 120),
    toAddr2: sanitizeNicText(input.toAddr2 || "", 120),
    toPlace: sanitizeNicText(input.toPlace, 50),
    toPincode: Number(input.toPincode || 0),
    toStateCode: Number(input.toStateCode || 0),
    actualToStateCode: Number(input.toStateCode || 0),
    totalValue,
    cgstValue,
    sgstValue,
    igstValue,
    cessValue,
    TotNonAdvolVal: 0,
    OthValue: otherVal,
    totInvValue,
    ...(!isPartAOnlyJson ? { transMode: input.transMode ?? 1 } : {}),
    transDistance: Math.max(0, Math.min(4000, Math.round(input.transDistanceKm || 0))),
    transporterName: sanitizeNicText(input.transporterName || "", 100),
    transporterId: cleanTidOut,
    transDocNo: isPartAOnlyJson ? "" : cleanDocOut,
    transDocDate: isPartAOnlyJson ? "" : input.transDocDateIso ? toDmyDateIst(input.transDocDateIso) : "",
    vehicleNo: isPartAOnlyJson ? "" : cleanVehOut,
    ...(!isPartAOnlyJson ? { vehicleType: input.vehicleType ?? "R" } : {}),
    mainHsnCode,
    itemList,
  };

  return {
    version: "1.0.0621",
    billLists: [entry],
  };
}
