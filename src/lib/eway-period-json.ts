import type { Entity, JournalLine, Voucher, VoucherInventoryLine } from "@/db/schema";
import {
  buildNicBoeEwayBillJson,
  ICD_PORT_DIRECTORY,
  ICD_ROUTE_DISTANCE_KM,
  toDmyDate,
  type NicEwayBillEntry,
  type NicEwayBillPayload,
} from "./eway-boe-json";
import { buildUniversalNicEwayBillJson } from "./eway-bill-catalog";
import type { ContainerBundleDraft } from "./container-bundle-parser";
import { estimateLocalPinDistanceKm, extractPincodeFromText, indianPincodeToState, normalizePincode } from "./pincode-utils";
import { normalizeNicUqc, sanitizeNicDocNo, sanitizeNicVehicleNo } from "./nic-eway-einvoice";

function cleanText(raw: string | null | undefined, maxLen = 100): string {
  return String(raw ?? "")
    .replace(/[\u0000-\u001F\u007F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLen);
}

/**
 * Strips ERP display prefixes like "BOE/GST Desc: " from an item's extra description
 * so NIC `productDesc` holds the exact clean Bill of Entry / Supplier Invoice item text.
 */
export function stripBoeDescPrefix(raw: string | null | undefined): string {
  const s = cleanText(raw, 240);
  if (!s) return "";
  return s
    .replace(/^(?:BOE\s*\/\s*GST\s*Desc|BOE\s*Desc(?:ription)?|GST\s*Desc(?:ription)?)\s*:\s*/i, "")
    .trim()
    .slice(0, 100);
}

/**
 * Recovers both ERP recorded item name (`productName`) and BOE/supplier description (`productDesc`)
 * from stored voucher inventory lines + journal lines.
 * - `productName` = ERP stock item name (what is recorded in ERP, e.g. "CAR HEADLIGHT")
 * - `productDesc` = exact BOE / invoice description if saved in journal `item_description`
 */
export function extractBoeDescriptionForItem(
  erpItemName: string,
  journalItemDescs: Array<string | null | undefined>
): string {
  const normErp = cleanText(erpItemName, 120).toUpperCase();
  for (const raw of journalItemDescs) {
    if (!raw) continue;
    const text = String(raw);
    if (text.includes("\n")) {
      const [first, ...rest] = text.split(/\r?\n/);
      if (cleanText(first, 120).toUpperCase() === normErp) {
        const desc = stripBoeDescPrefix(rest.join(" "));
        if (desc) return desc;
      }
    }
    const bracketRe = new RegExp(
      `${normErp.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\[GST:\\s*([^\\]]+)\\]`,
      "i"
    );
    const m = text.match(bracketRe);
    if (m && m[1]) {
      const desc = stripBoeDescPrefix(m[1]);
      if (desc) return desc;
    }
  }
  return cleanText(erpItemName, 100) || "GOODS";
}

function gstinToStateCode(gstin: string | null | undefined, fallback = 0): number {
  const m = String(gstin || "").trim().match(/^(\d{2})/);
  if (m) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 38) return n;
  }
  return fallback;
}

export function isImportBoeVoucher(v: {
  voucher_type?: string | null;
  is_import?: boolean | null;
  bill_of_entry_no?: string | null;
  gst_return_section?: string | null;
}): boolean {
  if (v.voucher_type === "SALES" || v.voucher_type === "CREDIT_NOTE") return false;
  return Boolean(
    v.is_import ||
      String(v.bill_of_entry_no || "").trim() ||
      String(v.gst_return_section || "").toUpperCase() === "IMPG"
  );
}

function buildImportDraftFromVoucher(params: {
  voucher: Voucher;
  entity: Entity | null;
  inventoryLines: VoucherInventoryLine[];
  journalLines: JournalLine[];
}): {
  draft: ContainerBundleDraft;
  itemNamesAndDescs: Array<{
    productName: string;
    productDesc: string;
    hsnCode?: string;
    quantity?: number;
    qtyUnit?: string;
    taxableAmount?: number;
    igstRate?: number;
  }>;
} {
  const { voucher: v, entity, inventoryLines, journalLines } = params;
  const journalDescs = journalLines.map((jl) => jl.item_description);
  const portCode = String(v.port_code || "").trim().toUpperCase();
  const portMeta = ICD_PORT_DIRECTORY[portCode];
  const entityPin = normalizePincode(v.to_pincode || entity?.pincode || extractPincodeFromText(entity?.address || "") || "");
  const fromPin = normalizePincode(v.from_pincode || (portMeta ? String(portMeta.pincode) : ""));
  const routeKey = `${fromPin}->${entityPin}`;
  const fallbackDist =
    v.distance_km && v.distance_km > 0
      ? v.distance_km
      : fromPin && entityPin
        ? ICD_ROUTE_DISTANCE_KM[routeKey] || estimateLocalPinDistanceKm(fromPin, entityPin) || 0
        : 0;

  const invRows = inventoryLines.length > 0 ? inventoryLines : [];
  const voucherIgst = Math.abs(Number(v.igst_amount || v.gst_amount || 0));
  const voucherTaxable = Math.abs(Number(v.taxable_amount || v.assessable_value || 0));

  const lines: ContainerBundleDraft["lines"] = invRows.map((il) => {
    const qty = Math.abs(Number(il.qty || 0)) || 1;
    const altQty = Math.abs(Number(il.alt_qty || 0));
    const unit = normalizeNicUqc(il.unit_code || "PCS");
    const gstRate = Number(il.gst_rate || 0) || (voucherTaxable > 0 && voucherIgst > 0 ? Math.round((voucherIgst / voucherTaxable) * 100) : 18);
    // For Import BOE saved vouchers: assessable_value stores Customs AV when explicit; taxable_amount stores INR GST taxable base (AV+BCD+SWS+CAIDC) if customTaxable was applied
    const ilAssess = Math.abs(Number(il.assessable_value || 0));
    const ilTax = Math.abs(Number(il.taxable_amount || 0));
    const lineTaxableInr = Math.max(ilTax, ilAssess);
    return {
      itemName: cleanText(il.item_name, 100) || "IMPORTED GOODS",
      hsnCode: String(il.hsn_code || "").replace(/\D/g, "").slice(0, 8),
      qty,
      unit,
      altQty,
      altUnit: il.alt_unit_code || "",
      rateUnitCode: il.rate_unit_code || unit,
      rateForex: Math.abs(Number(il.rate || 0)),
      rateInr: qty > 0 ? Number((lineTaxableInr / qty).toFixed(4)) : lineTaxableInr,
      amountForex: Math.abs(Number(il.forex_amount || 0)),
      basicAmountInr: lineTaxableInr,
      assessableValueInr: lineTaxableInr,
      customDutyPct: 0,
      bcdAmountInr: 0,
      swsAmountInr: 0,
      caidcAmountInr: 0,
      otherCustomDutyInr: 0,
      hasExplicitBoeDuties: true,
      gstRate,
      gstAmountInr: Number(((lineTaxableInr * gstRate) / 100).toFixed(2)),
      godownName: il.godown_name || "Main Location",
    };
  });

  if (lines.length === 0) {
    const gstRate = voucherTaxable > 0 && voucherIgst > 0 ? Math.round((voucherIgst / voucherTaxable) * 100) : 18;
    lines.push({
      itemName: cleanText(v.narration || "IMPORTED GOODS", 100) || "IMPORTED GOODS",
      hsnCode: String(journalLines.find((jl) => jl.hsn_code)?.hsn_code || "").replace(/\D/g, "").slice(0, 8),
      qty: 1,
      unit: "NOS",
      altQty: 0,
      altUnit: "",
      rateUnitCode: "NOS",
      rateForex: Math.abs(Number(v.forex_amount || 0)),
      rateInr: voucherTaxable,
      amountForex: Math.abs(Number(v.forex_amount || 0)),
      basicAmountInr: voucherTaxable,
      assessableValueInr: voucherTaxable,
      customDutyPct: 0,
      bcdAmountInr: 0,
      swsAmountInr: 0,
      caidcAmountInr: 0,
      otherCustomDutyInr: 0,
      hasExplicitBoeDuties: true,
      gstRate,
      gstAmountInr: voucherIgst,
      godownName: "Main Location",
    });
  }

  const itemNamesAndDescs = lines.map((l, idx) => {
    const erpName = l.itemName;
    const boeDesc = invRows[idx]
      ? extractBoeDescriptionForItem(invRows[idx].item_name, journalDescs)
      : erpName;
    return {
      productName: erpName,
      productDesc: boeDesc || erpName,
      hsnCode: l.hsnCode,
      quantity: l.qty,
      qtyUnit: l.unit,
      taxableAmount: l.assessableValueInr,
      igstRate: l.gstRate,
    };
  });

  const lineTaxableSum = Number(lines.reduce((s, l) => s + l.assessableValueInr, 0).toFixed(2));
  // If inventory lines hold FOB/basic INR (not full AV+BCD+SWS) while voucher header holds the BOE Assessable/Taxable Value, reconcile proportionally so E-Way JSON matches header IGST!
  if (voucherTaxable > 0 && lineTaxableSum > 0 && Math.abs(voucherTaxable - lineTaxableSum) > 5) {
    const scale = voucherTaxable / lineTaxableSum;
    for (let i = 0; i < lines.length; i += 1) {
      const scaled = Number((lines[i].assessableValueInr * scale).toFixed(2));
      lines[i].assessableValueInr = scaled;
      itemNamesAndDescs[i].taxableAmount = scaled;
    }
    const diff = Number((voucherTaxable - lines.reduce((s, l) => s + l.assessableValueInr, 0)).toFixed(2));
    if (Math.abs(diff) > 0 && lines.length > 0) {
      lines[lines.length - 1].assessableValueInr = Number((lines[lines.length - 1].assessableValueInr + diff).toFixed(2));
      itemNamesAndDescs[itemNamesAndDescs.length - 1].taxableAmount = lines[lines.length - 1].assessableValueInr;
    }
  }

  const draft: ContainerBundleDraft = {
    sourceFormat: "PDF_CONTAINER_BUNDLE",
    entryMode: "IMPORT_PURCHASE",
    voucherType: "PURCHASE",
    invoiceNo: v.supplier_invoice_no || v.voucher_number,
    invoiceDate: v.supplier_invoice_date || v.posting_date,
    boeOrShippingBillNo: v.bill_of_entry_no || v.supplier_invoice_no || v.voucher_number,
    boeOrShippingBillDate: v.bill_of_entry_date || v.posting_date,
    postingDate: v.posting_date,
    portCode,
    portPlace: portMeta?.place || "",
    portHeaderAddress: portMeta?.addr1 || "",
    fromPincode: fromPin,
    toPincode: entityPin,
    distanceKm: fallbackDist,
    partyName: v.party_name || "OVERSEAS SUPPLIER",
    partyGstinOrLut: "",
    consigneeName: entity?.name || "",
    consigneeGstin: entity?.gstin || "",
    consigneeAddress: entity?.address || "",
    currencyCode: v.currency_code || "USD",
    exchangeRate: Number(v.exchange_rate || 1),
    cbicRate: Number(v.exchange_rate || 1),
    totalForex: Math.abs(Number(v.forex_amount || 0)),
    totalBasicInr: voucherTaxable || lineTaxableSum,
    totalAssessableInr: voucherTaxable || lineTaxableSum,
    freightInr: 0,
    insuranceInr: 0,
    bcdInr: 0,
    swsInr: 0,
    caidcOrOtherDutyInr: 0,
    fineInr: 0,
    totalCustomDutyInr: 0,
    totalIgstInr: voucherIgst,
    igstBreakdownByRate: [],
    warnings: [],
    rawBoeDescriptions: itemNamesAndDescs.map((x) => x.productDesc),
    lines,
  };

  return { draft, itemNamesAndDescs };
}

/**
 * Converts ANY saved ERP voucher (Import Purchase BOE, Domestic Purchase, Sales, Export, Credit Note)
 * into an official NIC E-Way Bill Bulk Upload JSON entry (`version: "1.0.0621"`).
 */
export function buildEwayBillEntryFromVoucher(params: {
  voucher: Voucher;
  entity: Entity | null;
  inventoryLines: VoucherInventoryLine[];
  journalLines: JournalLine[];
}): { entry: NicEwayBillEntry; warnings: string[] } {
  const { voucher: v, entity, inventoryLines, journalLines } = params;
  const warnings: string[] = [];

  if (isImportBoeVoucher(v)) {
    const { draft, itemNamesAndDescs } = buildImportDraftFromVoucher(params);
    const payload = buildNicBoeEwayBillJson({
      draft,
      itemNamesAndDescs,
      userGstinOverride: entity?.gstin || "",
      entityNameOverride: entity?.name || "",
      entityAddressOverride: entity?.address || "",
      entityPincodeOverride: v.to_pincode || entity?.pincode || "",
      fromPincodeOverride: draft.fromPincode,
      transMode: 1,
      transporterName: v.transporter_name || "",
      transporterId: v.transporter_id || "",
      vehicleNo: sanitizeNicVehicleNo(v.vehicle_no || ""),
      transDistanceKm: draft.distanceKm,
      preserveBoeIgstTotal: true,
    });
    const entry = payload.billLists[0];
    if (!entry.vehicleNo && !entry.transporterId) {
      warnings.push(`${entry.docNo}: Missing Vehicle No. / Transporter ID (Part-B)`);
    }
    if (!entry.fromPincode || !entry.toPincode) {
      warnings.push(`${entry.docNo}: Missing Dispatch Port PIN or Importer PIN`);
    }
    if (!entry.transDistance || entry.transDistance <= 0) {
      warnings.push(`${entry.docNo}: Distance is 0 km`);
    }
    return { entry, warnings };
  }

  const isSales = v.voucher_type === "SALES" || v.voucher_type === "CREDIT_NOTE";
  const journalDescs = journalLines.map((jl) => jl.item_description);
  const entityPinStr = normalizePincode(entity?.pincode || extractPincodeFromText(entity?.address || "") || "");
  const partyPinStr = normalizePincode(isSales ? v.to_pincode || "" : v.from_pincode || "");
  const fromPinStr = normalizePincode(v.from_pincode || (isSales ? entityPinStr : partyPinStr));
  const toPinStr = normalizePincode(v.to_pincode || (isSales ? partyPinStr : entityPinStr));
  const entityState = gstinToStateCode(entity?.gstin, indianPincodeToState(entityPinStr)?.stateCode ?? 0);
  const partyState = gstinToStateCode(
    v.party_gstin,
    indianPincodeToState(partyPinStr)?.stateCode ||
      gstinToStateCode(v.place_of_supply, entityState)
  );
  const isInter = Math.abs(Number(v.igst_amount || 0)) > 0 || (entityState > 0 && partyState > 0 && entityState !== partyState);
  const docType =
    v.voucher_type === "CREDIT_NOTE" ? "CNT" : "INV";

  const items =
    inventoryLines.length > 0
      ? inventoryLines.map((il) => {
          const erpName = cleanText(il.item_name, 100) || "Goods";
          const desc = extractBoeDescriptionForItem(il.item_name, journalDescs);
          const rate = Number(il.gst_rate || 0);
          return {
            name: erpName,
            desc: desc || erpName,
            hsnCode: String(il.hsn_code || "").replace(/\D/g, "").slice(0, 8),
            qty: Math.abs(Number(il.qty || 0)) || 1,
            unit: normalizeNicUqc(il.unit_code || "PCS"),
            taxableAmount: Math.abs(Number(il.taxable_amount || 0)),
            cgstRate: isInter ? 0 : rate / 2,
            sgstRate: isInter ? 0 : rate / 2,
            igstRate: isInter ? rate : 0,
            cessRate: 0,
          };
        })
      : [
          {
            name: cleanText(v.narration || "Goods Supply", 100) || "Goods Supply",
            desc: cleanText(v.narration || "Goods Supply", 100) || "Goods Supply",
            hsnCode: String(journalLines.find((jl) => jl.hsn_code)?.hsn_code || "").replace(/\D/g, "").slice(0, 8),
            qty: 1,
            unit: "NOS",
            taxableAmount: Math.abs(Number(v.taxable_amount || 0)),
            cgstRate: isInter ? 0 : Number(v.taxable_amount || 0) > 0 ? Number(((Math.abs(Number(v.gst_amount || 0)) / Math.abs(Number(v.taxable_amount || 1))) * 50).toFixed(2)) : 0,
            sgstRate: isInter ? 0 : Number(v.taxable_amount || 0) > 0 ? Number(((Math.abs(Number(v.gst_amount || 0)) / Math.abs(Number(v.taxable_amount || 1))) * 50).toFixed(2)) : 0,
            igstRate: isInter ? Number(v.taxable_amount || 0) > 0 ? Number(((Math.abs(Number(v.gst_amount || 0)) / Math.abs(Number(v.taxable_amount || 1))) * 100).toFixed(2)) : 0 : 0,
            cessRate: 0,
          },
        ];

  const payload = buildUniversalNicEwayBillJson({
    userGstin: entity?.gstin || "URP",
    supplyType: isSales ? "O" : "I",
    subSupplyType: 1,
    docType,
    docNo: sanitizeNicDocNo(isSales ? v.voucher_number : v.supplier_invoice_no || v.voucher_number) || v.voucher_number,
    docDateIso: isSales ? v.posting_date : v.supplier_invoice_date || v.posting_date,
    transType: 1,
    fromGstin: isSales ? entity?.gstin || "URP" : v.party_gstin || "URP",
    fromName: isSales ? entity?.name || "Supplier" : v.party_name || "Supplier",
    fromAddr1: isSales ? entity?.address || "Registered Office" : v.place_of_supply || "Supplier Address",
    fromPlace: isSales
      ? indianPincodeToState(fromPinStr)?.stateName || entity?.branch_name || ""
      : indianPincodeToState(fromPinStr)?.stateName || v.place_of_supply || "",
    fromPincode: Number(fromPinStr) || 0,
    fromStateCode: isSales ? entityState : partyState,
    toGstin: isSales ? v.party_gstin || "URP" : entity?.gstin || "URP",
    toName: isSales ? v.party_name || "Recipient" : entity?.name || "Recipient",
    toAddr1: isSales ? v.place_of_supply || "Recipient Address" : entity?.address || "Registered Office",
    toPlace: isSales
      ? indianPincodeToState(toPinStr)?.stateName || v.place_of_supply || ""
      : indianPincodeToState(toPinStr)?.stateName || entity?.branch_name || "",
    toPincode: Number(toPinStr) || 0,
    toStateCode: isSales ? partyState : entityState,
    transMode: 1,
    transDistanceKm:
      v.distance_km && v.distance_km > 0
        ? v.distance_km
        : fromPinStr && toPinStr
          ? estimateLocalPinDistanceKm(fromPinStr, toPinStr) || 0
          : 0,
    transporterName: v.transporter_name || "",
    transporterId: v.transporter_id || "",
    vehicleNo: sanitizeNicVehicleNo(v.vehicle_no || ""),
    vehicleType: "R",
    items,
  });
  const entry = payload.billLists[0];
  entry.docDate = toDmyDate(isSales ? v.posting_date : v.supplier_invoice_date || v.posting_date);
  if (!entry.vehicleNo && !entry.transporterId) {
    warnings.push(`${entry.docNo}: Missing Vehicle No. / Transporter ID (Part-B)`);
  }
  if (!entry.fromPincode || !entry.toPincode) {
    warnings.push(`${entry.docNo}: Missing From or To PIN`);
  }
  return { entry, warnings };
}

export function downloadNicEwayJsonBlob(payload: NicEwayBillPayload, filename: string): void {
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
