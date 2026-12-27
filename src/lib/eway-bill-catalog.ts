import type { NicEwayBillEntry, NicEwayBillItem, NicEwayBillPayload } from "./eway-boe-json";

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
    return {
      itemNo: idx + 1,
      productName: it.name.slice(0, 100),
      productDesc: (it.desc || it.name).slice(0, 100),
      hsnCode: String(it.hsnCode || "0").replace(/\D/g, "").slice(0, 8) || "0",
      quantity: Number(it.qty || 0),
      qtyUnit: (it.unit || "PCS").toUpperCase().slice(0, 3),
      taxableAmount: Number(Number(it.taxableAmount || 0).toFixed(2)),
      sgstRate,
      cgstRate,
      igstRate,
      cessRate,
      cessNonAdvol: 0,
    };
  });

  const totalValue = Number(itemList.reduce((s, it) => s + it.taxableAmount, 0).toFixed(2));
  const cgstValue = Number(itemList.reduce((s, it) => s + (it.taxableAmount * it.cgstRate) / 100, 0).toFixed(2));
  const sgstValue = Number(itemList.reduce((s, it) => s + (it.taxableAmount * it.sgstRate) / 100, 0).toFixed(2));
  const igstValue = Number(itemList.reduce((s, it) => s + (it.taxableAmount * it.igstRate) / 100, 0).toFixed(2));
  const cessValue = Number(itemList.reduce((s, it) => s + (it.taxableAmount * it.cessRate) / 100, 0).toFixed(2));
  const otherVal = Number((input.otherValue || 0).toFixed(2));
  const totInvValue = Number((totalValue + cgstValue + sgstValue + igstValue + cessValue + otherVal).toFixed(2));
  const mainHsnCode = Number(itemList[0]?.hsnCode || 0) || 0;

  const entry: NicEwayBillEntry = {
    userGstin: (input.userGstin || "URP").toUpperCase(),
    supplyType: input.supplyType,
    subSupplyType: input.subSupplyType,
    subSupplyDesc:
      input.subSupplyType === 8
        ? input.subSupplyDesc || "Others"
        : isChallan
          ? input.subSupplyDesc || "Delivery Challan Movement"
          : input.subSupplyDesc || "",
    docType: input.docType,
    docNo: input.docNo.slice(0, 16),
    docDate: isoToDdmmyyyy(input.docDateIso),
    transType: input.transType ?? 1,
    fromGstin: (input.fromGstin || (input.subSupplyType === 2 ? "URP" : input.userGstin) || "URP").toUpperCase(),
    fromTrdName: input.fromName.slice(0, 100),
    fromAddr1: input.fromAddr1.slice(0, 120),
    fromAddr2: (input.fromAddr2 || "").slice(0, 120),
    fromPlace: input.fromPlace.slice(0, 50),
    fromPincode: Number(input.fromPincode || 0),
    fromStateCode: Number(input.fromStateCode || 0),
    actualFromStateCode: Number(input.fromStateCode || 0),
    toGstin: (input.toGstin || (input.subSupplyType === 3 ? "URP" : "URP")).toUpperCase(),
    toTrdName: input.toName.slice(0, 100),
    toAddr1: input.toAddr1.slice(0, 120),
    toAddr2: (input.toAddr2 || "").slice(0, 120),
    toPlace: input.toPlace.slice(0, 50),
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
    transMode: input.transMode ?? 1,
    transDistance: Math.max(0, Math.round(input.transDistanceKm || 0)),
    transporterName: (input.transporterName || "").slice(0, 100),
    transporterId: (input.transporterId || "").toUpperCase().slice(0, 15),
    transDocNo: (input.transDocNo || "").slice(0, 15),
    transDocDate: input.transDocDateIso ? isoToDdmmyyyy(input.transDocDateIso) : "",
    vehicleNo: (input.vehicleNo || "").toUpperCase().replace(/\s+/g, "").slice(0, 20),
    vehicleType: input.vehicleType ?? "R",
    mainHsnCode,
    itemList,
  };

  return {
    version: "1.0.0621",
    billLists: [entry],
  };
}
