/**
 * Advanced Stock Intelligence & GST Refund Engine (Pure Analytics)
 * - Party-Wise Stock Analysis ("Which items does Party X buy/sell?")
 * - Stock-Wise Party Analysis ("Which parties buy/sell Item Y?")
 * - Fast / Moderate / Slow / Dead-Stock Movement Velocity Classification
 * - GST Refund Calculator: Sec 54 Rule 89(4) Zero-Rated Export & Rule 89(5) Inverted Duty Structure
 */

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

export interface StockPartyMoveLike {
  itemId: string;
  itemName: string;
  unit?: string;
  partyName: string;
  direction: "IN" | "OUT"; // IN = Purchase from Supplier, OUT = Sale to Buyer
  qty: number;
  value: number;
  date: string;
  voucherId?: string;
}

export interface PartyStockSummary {
  partyName: string;
  totalSaleValue: number;
  totalPurchaseValue: number;
  items: Array<{
    itemId: string;
    itemName: string;
    unit: string;
    direction: "IN" | "OUT";
    totalQty: number;
    totalValue: number;
    avgRate: number;
    lastDate: string;
    voucherCount: number;
  }>;
}

export interface StockPartySummary {
  itemId: string;
  itemName: string;
  unit: string;
  buyers: Array<{ partyName: string; totalQty: number; totalValue: number; avgRate: number; sharePct: number; lastDate: string }>;
  suppliers: Array<{ partyName: string; totalQty: number; totalValue: number; avgRate: number; sharePct: number; lastDate: string }>;
}

export function buildPartyAndStockCrossAnalysis(rows: StockPartyMoveLike[]): {
  byParty: PartyStockSummary[];
  byStock: StockPartySummary[];
} {
  const partyMap = new Map<string, Map<string, { itemId: string; itemName: string; unit: string; direction: "IN" | "OUT"; totalQty: number; totalValue: number; lastDate: string; voucherCount: number }>>();
  const stockMap = new Map<string, { itemId: string; itemName: string; unit: string; buyers: Map<string, { qty: number; val: number; lastDate: string }>; suppliers: Map<string, { qty: number; val: number; lastDate: string }> }>();

  for (const r of rows) {
    const pName = (r.partyName || "Walk-in / Cash").trim();
    const qty = Math.max(0, Number(r.qty || 0));
    const val = Math.max(0, Number(r.value || 0));
    if (qty <= 0 && val <= 0) continue;

    // Party -> Items
    if (!partyMap.has(pName)) partyMap.set(pName, new Map());
    const pItems = partyMap.get(pName)!;
    const pKey = `${r.itemId}::${r.direction}`;
    const pCur = pItems.get(pKey) ?? {
      itemId: r.itemId, itemName: r.itemName, unit: r.unit || "PCS",
      direction: r.direction, totalQty: 0, totalValue: 0, lastDate: r.date, voucherCount: 0,
    };
    pCur.totalQty = round2(pCur.totalQty + qty);
    pCur.totalValue = round2(pCur.totalValue + val);
    pCur.voucherCount += 1;
    if (r.date > pCur.lastDate) pCur.lastDate = r.date;
    pItems.set(pKey, pCur);

    // Item -> Parties
    if (!stockMap.has(r.itemId)) {
      stockMap.set(r.itemId, { itemId: r.itemId, itemName: r.itemName, unit: r.unit || "PCS", buyers: new Map(), suppliers: new Map() });
    }
    const sObj = stockMap.get(r.itemId)!;
    const bucket = r.direction === "OUT" ? sObj.buyers : sObj.suppliers;
    const sCur = bucket.get(pName) ?? { qty: 0, val: 0, lastDate: r.date };
    sCur.qty = round2(sCur.qty + qty);
    sCur.val = round2(sCur.val + val);
    if (r.date > sCur.lastDate) sCur.lastDate = r.date;
    bucket.set(pName, sCur);
  }

  const byParty: PartyStockSummary[] = Array.from(partyMap.entries()).map(([partyName, imap]) => {
    const items = Array.from(imap.values())
      .map((it) => ({ ...it, avgRate: it.totalQty > 0 ? round2(it.totalValue / it.totalQty) : 0 }))
      .sort((a, b) => b.totalValue - a.totalValue);
    return {
      partyName,
      totalSaleValue: round2(items.filter((i) => i.direction === "OUT").reduce((s, i) => s + i.totalValue, 0)),
      totalPurchaseValue: round2(items.filter((i) => i.direction === "IN").reduce((s, i) => s + i.totalValue, 0)),
      items,
    };
  }).sort((a, b) => (b.totalSaleValue + b.totalPurchaseValue) - (a.totalSaleValue + a.totalPurchaseValue));

  const byStock: StockPartySummary[] = Array.from(stockMap.values()).map((s) => {
    const mapList = (m: Map<string, { qty: number; val: number; lastDate: string }>) => {
      const tot = Array.from(m.values()).reduce((sum, x) => sum + x.val, 0);
      return Array.from(m.entries())
        .map(([partyName, v]) => ({
          partyName,
          totalQty: v.qty,
          totalValue: v.val,
          avgRate: v.qty > 0 ? round2(v.val / v.qty) : 0,
          sharePct: tot > 0 ? round2((v.val / tot) * 100) : 0,
          lastDate: v.lastDate,
        }))
        .sort((a, b) => b.totalValue - a.totalValue);
    };
    return { itemId: s.itemId, itemName: s.itemName, unit: s.unit, buyers: mapList(s.buyers), suppliers: mapList(s.suppliers) };
  });

  return { byParty, byStock };
}

export type VelocityBand = "FAST_MOVING" | "MODERATE" | "SLOW_MOVING" | "DEAD_STOCK";

export interface StockVelocityItem {
  itemId: string;
  sku: string;
  name: string;
  closingQty: number;
  closingValue: number;
  outwardQtyPeriod: number;
  turnoverRatio: number;
  daysSinceLastSale: number | null;
  band: VelocityBand;
}

export function classifyStockMovementVelocity(input: {
  items: Array<{ id: string; sku: string; name: string; qtyOnHand: number; avgCost: number; outwardQtyPeriod: number; lastSaleDate?: string | null }>;
  asOfDateIso?: string;
}): {
  fastCount: number;
  moderateCount: number;
  slowCount: number;
  deadCount: number;
  rows: StockVelocityItem[];
} {
  const asOfMs = input.asOfDateIso ? Date.parse(`${input.asOfDateIso.slice(0, 10)}T00:00:00Z`) : Date.now();
  const rows: StockVelocityItem[] = input.items.map((it) => {
    const qty = Math.max(0, Number(it.qtyOnHand || 0));
    const val = round2(qty * Math.max(0, Number(it.avgCost || 0)));
    const outQ = Math.max(0, Number(it.outwardQtyPeriod || 0));
    const turnover = qty > 0 ? round2(outQ / qty) : outQ > 0 ? 99 : 0;
    let lastMs: number | null = null;
    if (it.lastSaleDate && /^\d{4}-\d{2}-\d{2}/.test(it.lastSaleDate)) {
      const dStr = it.lastSaleDate.slice(0, 10);
      const [yy, mm, dd] = dStr.split("-").map(Number);
      const dt = new Date(Date.UTC(yy, mm - 1, dd));
      if (dt.getUTCFullYear() === yy && dt.getUTCMonth() + 1 === mm && dt.getUTCDate() === dd) {
        lastMs = dt.getTime();
      }
    }
    const daysSinceLast = lastMs !== null && Number.isFinite(asOfMs) ? Math.max(0, Math.floor((asOfMs - lastMs) / 86400000)) : null;

    let band: VelocityBand;
    if (outQ <= 0 && qty > 0) band = "DEAD_STOCK";
    else if (turnover >= 2.0 || (daysSinceLast !== null && daysSinceLast <= 30 && outQ > 0)) band = "FAST_MOVING";
    else if (turnover >= 0.5 || (daysSinceLast !== null && daysSinceLast <= 90)) band = "MODERATE";
    else band = "SLOW_MOVING";

    return {
      itemId: it.id,
      sku: it.sku,
      name: it.name,
      closingQty: qty,
      closingValue: val,
      outwardQtyPeriod: outQ,
      turnoverRatio: turnover,
      daysSinceLastSale: daysSinceLast,
      band,
    };
  });

  rows.sort((a, b) => b.closingValue - a.closingValue);
  return {
    fastCount: rows.filter((r) => r.band === "FAST_MOVING").length,
    moderateCount: rows.filter((r) => r.band === "MODERATE").length,
    slowCount: rows.filter((r) => r.band === "SLOW_MOVING").length,
    deadCount: rows.filter((r) => r.band === "DEAD_STOCK").length,
    rows,
  };
}

/**
 * CGST Sec 54 Refund Calculator:
 * - Rule 89(4) Zero-Rated Export / SEZ: Refund = (Zero-Rated Turnover / Adjusted Total Turnover) × Net ITC on Inputs & Input Services
 * - Rule 89(5) Inverted Duty Structure (amended Notif. 14/2022-CT):
 *   Refund = ((Inverted Turnover × Net ITC on Inputs) / Adjusted Total Turnover) − (Output Tax on Inverted Supply × (Net ITC on Inputs / Net ITC on Inputs & Input Services))
 */
export function computeGstRefundEligibility(input: {
  adjustedTotalTurnover: number;
  exportZeroRatedTurnover: number;
  invertedRatedTurnover: number;
  netItcInputsAndServices: number;
  netItcInputsOnly: number;
  taxPayableOnInvertedSupply: number;
}) {
  const att = Math.max(0, Number(input.adjustedTotalTurnover || 0));
  const netBoth = Math.max(0, Number(input.netItcInputsAndServices || 0));
  const netInputs = Math.max(0, Number(input.netItcInputsOnly || 0));
  const expTurn = Math.min(att, Math.max(0, Number(input.exportZeroRatedTurnover || 0)));
  const invTurn = Math.min(att, Math.max(0, Number(input.invertedRatedTurnover || 0)));
  const exportRefund =
    att > 0 && expTurn > 0
      ? Math.min(netBoth, round2((expTurn / att) * netBoth))
      : 0;
  const invertedGross =
    att > 0 && invTurn > 0
      ? Math.min(netInputs, (invTurn / att) * netInputs)
      : 0;
  // Proportionate tax payable per Notif. 14/2022-CT (ratio capped at 1)
  const inputShare = netBoth > 0 ? Math.min(1, netInputs / netBoth) : netInputs > 0 ? 1 : 0;
  const adjustedOutputTax = Math.max(0, Number(input.taxPayableOnInvertedSupply || 0)) * inputShare;
  const invertedRefund = round2(Math.max(0, invertedGross - adjustedOutputTax));
  return {
    rule89_4ExportRefund: exportRefund,
    rule89_5InvertedDutyRefund: invertedRefund,
    totalRefundEligible: round2(exportRefund + invertedRefund),
  };
}
