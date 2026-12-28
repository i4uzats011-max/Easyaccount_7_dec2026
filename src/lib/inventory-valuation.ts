/**
 * Multi-Method Inventory Valuation Engine (Ind AS 2 / AS 2)
 * Compares Weighted Average (WA), FIFO, and LIFO side-by-side from movement history.
 */

function round2(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function round4(n: number): number {
  return Math.round((Number(n) || 0) * 10000) / 10000;
}

export interface StockValuationMove {
  date: string;
  direction: "IN" | "OUT";
  qty: number;
  unitCost: number;
  /** Optional tie-breaker preserving exact ledger sequence for same-day entries */
  seq?: number;
}

export interface MethodValuationSummary {
  method: "FIFO" | "LIFO" | "WEIGHTED_AVERAGE";
  closingQty: number;
  closingValue: number;
  effectiveUnitCost: number;
  cogsValue: number;
  shortageQty: number;
  statutoryAllowed: boolean;
  standardNote: string;
}

export function compareInventoryValuationMethods(moves: StockValuationMove[]): {
  fifo: MethodValuationSummary;
  lifo: MethodValuationSummary;
  weightedAverage: MethodValuationSummary;
} {
  const sorted = [...moves]
    .filter((m) => Number.isFinite(Number(m.qty)) && Number(m.qty) > 0)
    .map((m, idx) => ({
      ...m,
      qty: Number(m.qty),
      unitCost: Math.max(0, Number(m.unitCost) || 0),
      _idx: typeof m.seq === "number" ? m.seq : idx,
    }))
    .sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        (a.direction === b.direction ? 0 : a.direction === "IN" ? -1 : 1) ||
        a._idx - b._idx
    );

  // FIFO
  const fifoLayers: Array<{ qty: number; cost: number }> = [];
  let fifoCogs = 0;
  let fifoShortage = 0;
  for (const m of sorted) {
    if (m.direction === "IN") {
      fifoLayers.push({ qty: m.qty, cost: m.unitCost });
    } else {
      let rem = m.qty;
      while (rem > 1e-9 && fifoLayers.length > 0) {
        const take = Math.min(rem, fifoLayers[0].qty);
        fifoCogs += take * fifoLayers[0].cost;
        fifoLayers[0].qty -= take;
        rem -= take;
        if (fifoLayers[0].qty <= 1e-9) fifoLayers.shift();
      }
      if (rem > 1e-9) fifoShortage += rem;
    }
  }
  const fifoQty = round4(fifoLayers.reduce((s, l) => s + l.qty, 0));
  const fifoVal = round2(fifoLayers.reduce((s, l) => s + l.qty * l.cost, 0));

  // LIFO
  const lifoLayers: Array<{ qty: number; cost: number }> = [];
  let lifoCogs = 0;
  let lifoShortage = 0;
  for (const m of sorted) {
    if (m.direction === "IN") {
      lifoLayers.push({ qty: m.qty, cost: m.unitCost });
    } else {
      let rem = m.qty;
      while (rem > 1e-9 && lifoLayers.length > 0) {
        const top = lifoLayers[lifoLayers.length - 1];
        const take = Math.min(rem, top.qty);
        lifoCogs += take * top.cost;
        top.qty -= take;
        rem -= take;
        if (top.qty <= 1e-9) lifoLayers.pop();
      }
      if (rem > 1e-9) lifoShortage += rem;
    }
  }
  const lifoQty = round4(lifoLayers.reduce((s, l) => s + l.qty, 0));
  const lifoVal = round2(lifoLayers.reduce((s, l) => s + l.qty * l.cost, 0));

  // Weighted Average (perpetual moving average)
  let waQty = 0;
  let waVal = 0;
  let waCogs = 0;
  let waShortage = 0;
  for (const m of sorted) {
    if (m.direction === "IN") {
      waQty += m.qty;
      waVal += m.qty * m.unitCost;
    } else {
      const avg = waQty > 0 ? waVal / waQty : 0;
      const take = Math.min(m.qty, waQty);
      waCogs += take * avg;
      if (m.qty > waQty) waShortage += m.qty - waQty;
      waQty -= take;
      waVal -= take * avg;
    }
  }
  waQty = round4(Math.max(0, waQty));
  waVal = round2(Math.max(0, waVal));

  return {
    fifo: {
      method: "FIFO",
      closingQty: fifoQty,
      closingValue: fifoVal,
      effectiveUnitCost: fifoQty > 0 ? round4(fifoVal / fifoQty) : 0,
      cogsValue: round2(fifoCogs),
      shortageQty: round4(fifoShortage),
      statutoryAllowed: true,
      standardNote: "Permitted under AS 2, Ind AS 2 & Income Tax ICDS II (value at lower of Cost or NRV).",
    },
    lifo: {
      method: "LIFO",
      closingQty: lifoQty,
      closingValue: lifoVal,
      effectiveUnitCost: lifoQty > 0 ? round4(lifoVal / lifoQty) : 0,
      cogsValue: round2(lifoCogs),
      shortageQty: round4(lifoShortage),
      statutoryAllowed: false,
      standardNote: "Reference only — LIFO is NOT permitted under AS 2, Ind AS 2, or ICDS II for Indian statutory reporting.",
    },
    weightedAverage: {
      method: "WEIGHTED_AVERAGE",
      closingQty: waQty,
      closingValue: waVal,
      effectiveUnitCost: waQty > 0 ? round4(waVal / waQty) : 0,
      cogsValue: round2(waCogs),
      shortageQty: round4(waShortage),
      statutoryAllowed: true,
      standardNote: "Permitted under AS 2, Ind AS 2 & Income Tax ICDS II (value at lower of Cost or NRV).",
    },
  };
}
