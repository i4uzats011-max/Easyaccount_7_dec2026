export interface PackingHierarchyLevel {
  /** e.g. "Pallet", "Carton", "Master Box", "Inner Box", "Packet", "Pouch", "Bundle", "Pcs" */
  label: string;
  /** Number of this unit inside its parent (for level 0, total outer units). */
  count: number;
}

export interface PackingListEntry {
  id: string;
  /** Optional link to an invoice row id so user can apply total base qty back to the bill row. */
  invoiceRowId?: string;
  itemName: string;
  /** e.g. "CTN 1–500" or "Pouch Lot A" */
  cartonRange?: string;
  /** Physical warehouse/bin/rack location ("कौन सा कहाँ है") */
  locationBin?: string;
  /** Arbitrary n × n × n × ... hierarchy from outermost container down to base unit. */
  levels: PackingHierarchyLevel[];
  grossWeightKg?: number;
  netWeightKg?: number;
  cbm?: number;
  notes?: string;
}

export interface PackingListData {
  enabled: boolean;
  direction: "DISPATCH" | "RECEIVE";
  entries: PackingListEntry[];
  remarks?: string;
}

export interface PackingListPreset {
  id: string;
  name: string;
  example: string;
  levels: PackingHierarchyLevel[];
}

export const PACKING_UNIT_SUGGESTIONS = [
  "Container",
  "Pallet",
  "Carton",
  "Master Box",
  "Inner Box",
  "Box",
  "Packet",
  "Pouch",
  "Bundle",
  "Bag",
  "Roll",
  "Tray",
  "Crate",
  "Drum",
  "Set",
  "Dozen",
  "Pcs",
  "Nos",
  "Kg",
  "Mtr",
  "Ltr",
] as const;

export const PACKING_PRESETS: PackingListPreset[] = [
  {
    id: "ctn_pkt_pcs",
    name: "Carton → Packet → Pcs",
    example: "500 × 46 × 400",
    levels: [
      { label: "Carton", count: 500 },
      { label: "Packet", count: 46 },
      { label: "Pcs", count: 400 },
    ],
  },
  {
    id: "pouch_pcs",
    name: "Pouch → Pcs",
    example: "400 × 25",
    levels: [
      { label: "Pouch", count: 400 },
      { label: "Pcs", count: 25 },
    ],
  },
  {
    id: "plt_ctn_box_pcs",
    name: "Pallet → Carton → Box → Pcs",
    example: "10 × 25 × 12 × 20",
    levels: [
      { label: "Pallet", count: 10 },
      { label: "Carton", count: 25 },
      { label: "Box", count: 12 },
      { label: "Pcs", count: 20 },
    ],
  },
  {
    id: "ctn_pouch_pcs",
    name: "Carton → Pouch → Pcs",
    example: "10 × 400 × 25",
    levels: [
      { label: "Carton", count: 10 },
      { label: "Pouch", count: 400 },
      { label: "Pcs", count: 25 },
    ],
  },
  {
    id: "ctn_pcs",
    name: "Carton → Pcs (Simple)",
    example: "50 × 24",
    levels: [
      { label: "Carton", count: 50 },
      { label: "Pcs", count: 24 },
    ],
  },
];

export function makeEmptyPackingEntry(
  itemName = "",
  invoiceRowId?: string,
  levels?: PackingHierarchyLevel[]
): PackingListEntry {
  return {
    id: `pk_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    invoiceRowId,
    itemName,
    cartonRange: "",
    locationBin: "",
    levels:
      levels && levels.length > 0
        ? levels.map((l) => ({ label: l.label, count: l.count }))
        : [
            { label: "Carton", count: 1 },
            { label: "Packet", count: 1 },
            { label: "Pcs", count: 1 },
          ],
    grossWeightKg: 0,
    netWeightKg: 0,
    cbm: 0,
    notes: "",
  };
}

export function makeEmptyPackingList(direction: "DISPATCH" | "RECEIVE" = "DISPATCH"): PackingListData {
  return {
    enabled: false,
    direction,
    entries: [],
    remarks: "",
  };
}

/** Multiplies every level count (n × n × n × ...) to compute total innermost base units. */
export function computeEntryTotalUnits(entry: Pick<PackingListEntry, "levels">): number {
  if (!entry.levels || entry.levels.length === 0) return 0;
  let product = 1;
  let hasPositive = false;
  for (const lvl of entry.levels) {
    const c = Number(lvl.count);
    if (!Number.isFinite(c) || c <= 0) return 0;
    hasPositive = true;
    product *= c;
  }
  return hasPositive ? Math.round(product * 1000) / 1000 : 0;
}

export function getEntryBaseUnit(entry: Pick<PackingListEntry, "levels">): string {
  const last = entry.levels?.[entry.levels.length - 1];
  return (last?.label || "Pcs").trim() || "Pcs";
}

export function getEntryOuterUnit(entry: Pick<PackingListEntry, "levels">): string {
  const first = entry.levels?.[0];
  return (first?.label || "Carton").trim() || "Carton";
}

export function computeEntryOuterCount(entry: Pick<PackingListEntry, "levels">): number {
  const first = Number(entry.levels?.[0]?.count || 0);
  return Number.isFinite(first) && first > 0 ? first : 0;
}

/**
 * Formats the nested hierarchy formula:
 * e.g. "500 Carton × 46 Packet × 400 Pcs = 92,00,000 Pcs"
 */
export function computeEntryFormulaLabel(entry: Pick<PackingListEntry, "levels">): string {
  const levels = entry.levels || [];
  if (levels.length === 0) return "0";
  const parts = levels.map(
    (l) => `${Number(l.count || 0).toLocaleString("en-IN")} ${(l.label || "Unit").trim()}`
  );
  const total = computeEntryTotalUnits(entry);
  const baseUnit = getEntryBaseUnit(entry);
  return `${parts.join(" × ")} = ${total.toLocaleString("en-IN")} ${baseUnit}`;
}

/**
 * Computes intermediate breakdown lines for clarity, e.g.:
 * - 500 Carton
 * - 23,000 Packet (500 × 46)
 * - 92,00,000 Pcs (500 × 46 × 400)
 */
export function computeEntryLevelBreakdowns(
  entry: Pick<PackingListEntry, "levels">
): Array<{ label: string; cumulativeQty: number; formula: string }> {
  const levels = entry.levels || [];
  const out: Array<{ label: string; cumulativeQty: number; formula: string }> = [];
  let running = 1;
  const factors: string[] = [];
  for (const lvl of levels) {
    const c = Number(lvl.count || 0);
    if (!Number.isFinite(c) || c <= 0) {
      out.push({ label: lvl.label || "Unit", cumulativeQty: 0, formula: "0" });
      running = 0;
      continue;
    }
    running = Math.round(running * c * 1000) / 1000;
    factors.push(c.toLocaleString("en-IN"));
    out.push({
      label: (lvl.label || "Unit").trim() || "Unit",
      cumulativeQty: running,
      formula: factors.join(" × "),
    });
  }
  return out;
}

export interface PackingListSummary {
  entryCount: number;
  totalOuterUnits: number;
  outerSummary: string;
  totalBaseUnits: number;
  baseUnitSummary: string;
  totalGrossWeightKg: number;
  totalNetWeightKg: number;
  totalCbm: number;
  locations: string[];
  badgeText: string;
}

export function computePackingSummary(list: PackingListData): PackingListSummary {
  const validEntries = (list.entries || []).filter((e) => e.levels.length > 0 && computeEntryTotalUnits(e) > 0);
  const outerByUnit = new Map<string, number>();
  const baseByUnit = new Map<string, number>();
  const locSet = new Set<string>();
  let totalOuterUnits = 0;
  let totalBaseUnits = 0;
  let totalGrossWeightKg = 0;
  let totalNetWeightKg = 0;
  let totalCbm = 0;

  for (const e of validEntries) {
    const oCount = computeEntryOuterCount(e);
    const oUnit = getEntryOuterUnit(e);
    const bCount = computeEntryTotalUnits(e);
    const bUnit = getEntryBaseUnit(e);
    totalOuterUnits += oCount;
    totalBaseUnits += bCount;
    outerByUnit.set(oUnit, (outerByUnit.get(oUnit) || 0) + oCount);
    baseByUnit.set(bUnit, (baseByUnit.get(bUnit) || 0) + bCount);
    totalGrossWeightKg += Number.isFinite(Number(e.grossWeightKg)) ? Math.max(0, Number(e.grossWeightKg)) : 0;
    totalNetWeightKg += Number.isFinite(Number(e.netWeightKg)) ? Math.max(0, Number(e.netWeightKg)) : 0;
    totalCbm += Number.isFinite(Number(e.cbm)) ? Math.max(0, Number(e.cbm)) : 0;
    if (e.locationBin?.trim()) locSet.add(e.locationBin.trim());
  }

  const outerSummary = Array.from(outerByUnit.entries())
    .map(([u, q]) => `${q.toLocaleString("en-IN")} ${u}`)
    .join(" + ");
  const baseUnitSummary = Array.from(baseByUnit.entries())
    .map(([u, q]) => `${q.toLocaleString("en-IN")} ${u}`)
    .join(" + ");

  const badgeText =
    validEntries.length === 0
      ? list.direction === "DISPATCH"
        ? "Dispatch Packing ON"
        : "Receive Packing ON"
      : `${outerSummary} → ${baseUnitSummary}`;

  return {
    entryCount: validEntries.length,
    totalOuterUnits,
    outerSummary,
    totalBaseUnits,
    baseUnitSummary,
    totalGrossWeightKg: Math.round(totalGrossWeightKg * 1000) / 1000,
    totalNetWeightKg: Math.round(totalNetWeightKg * 1000) / 1000,
    totalCbm: Math.round(totalCbm * 1000) / 1000,
    locations: Array.from(locSet),
    badgeText,
  };
}
