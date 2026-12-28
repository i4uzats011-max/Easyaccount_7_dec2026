/**
 * Multi-Unit & Alternate-Unit Trade Intelligence (SAP + Busy + Tally + Zoho).
 * Supports:
 * 1. Standard physical/trade family equivalences (PCS/NOS <-> DOZ <-> GROSS, KGS <-> GMS <-> MT, LTR <-> ML, MTR <-> CM <-> MM)
 * 2. Up to 3 configured Alternate Units per item with custom ratio OR flexible/optional user override
 * 3. Self-learning weighted moving average ratio (e.g. "1 KG = 500 PCS" in prior bills -> entering "200 PCS" auto-proportions "0.400 KGS")
 */

export interface UnitFamilyDef {
  family: "COUNT" | "WEIGHT" | "VOLUME" | "LENGTH" | "AREA";
  /** Multiplier relative to base canonical unit of that family (e.g. DOZ=12 relative to PCS=1; KGS=1000 relative to GMS=1) */
  toBaseFactor: number;
  canonical: string;
}

const UNIT_ALIASES: Record<string, string> = {
  PC: "PCS",
  PCS: "PCS",
  PCS_: "PCS",
  PIECE: "PCS",
  PIECES: "PCS",
  NO: "NOS",
  "NO.": "NOS",
  NOS: "NOS",
  UNIT: "PCS",
  UNT: "PCS",
  PAIRS: "PAIR",
  PAIR: "PAIR",
  PRS: "PAIR",
  DZ: "DOZ",
  DOZ: "DOZ",
  DOZEN: "DOZ",
  DOZENS: "DOZ",
  GRS: "GROSS",
  GROSS: "GROSS",
  GR: "GROSS",
  GGR: "GREAT_GROSS",
  GREATGROSS: "GREAT_GROSS",
  THD: "THD",
  THOUSAND: "THD",
  THOUSANDS: "THD",
  SCORE: "SCORE",
  REAM: "REAM",
  REAMS: "REAM",
  MG: "MG",
  MILLIGRAM: "MG",
  MILLIGRAMS: "MG",
  KG: "KGS",
  KGS: "KGS",
  KILOGRAM: "KGS",
  KILOGRAMS: "KGS",
  GM: "GMS",
  GMS: "GMS",
  GRAM: "GMS",
  GRAMS: "GMS",
  OZ: "OZ",
  OUNCE: "OZ",
  OUNCES: "OZ",
  LB: "LB",
  LBS: "LB",
  POUND: "LB",
  POUNDS: "LB",
  TON: "MT",
  TONS: "MT",
  TONNE: "MT",
  TONNES: "MT",
  MTS: "MT",
  MT: "MT",
  QTL: "QUINTAL",
  QUINTAL: "QUINTAL",
  L: "LTR",
  LT: "LTR",
  LTR: "LTR",
  LTRS: "LTR",
  LITER: "LTR",
  LITERS: "LTR",
  LITRE: "LTR",
  LITRES: "LTR",
  KL: "KLR",
  KLR: "KLR",
  KILOLITER: "KLR",
  KILOLITRE: "KLR",
  FLOZ: "FLOZ",
  GAL: "GAL",
  GALLON: "GAL",
  GALLONS: "GAL",
  CFT: "CFT",
  CUFT: "CFT",
  CBM: "CBM",
  M3: "CBM",
  CUM: "CBM",
  MILLILITER: "ML",
  MILLILITERS: "ML",
  MILLILITRE: "ML",
  MLT: "ML",
  ML: "ML",
  M: "MTR",
  MTR: "MTR",
  MTRS: "MTR",
  METER: "MTR",
  METERS: "MTR",
  METRE: "MTR",
  METRES: "MTR",
  KM: "KM",
  KME: "KM",
  KMS: "KM",
  KILOMETER: "KM",
  KILOMETRE: "KM",
  YD: "YD",
  YDS: "YD",
  YARD: "YD",
  YARDS: "YD",
  CENTIMETER: "CM",
  CENTIMETERS: "CM",
  CMS: "CM",
  CM: "CM",
  MILLIMETER: "MM",
  MILLIMETERS: "MM",
  MM: "MM",
  IN: "INCH",
  INCH: "INCH",
  INCHES: "INCH",
  FT: "FT",
  RFT: "FT",
  RUNFT: "FT",
  FOOT: "FT",
  FEET: "FT",
  SQMM: "SQMM",
  SQCM: "SQCM",
  SQIN: "SQIN",
  SQF: "SQFT",
  SQFT: "SQFT",
  SQFTS: "SQFT",
  SFT: "SQFT",
  SQY: "SQYD",
  SQYD: "SQYD",
  SQYDS: "SQYD",
  GAZ: "SQYD",
  SQM: "SQM",
  SQMTR: "SQM",
  SQMTRS: "SQM",
  ACRE: "ACRE",
  ACRES: "ACRE",
  BOX: "BOX",
  BOXES: "BOX",
  CTN: "CTN",
  CARTON: "CTN",
  CARTONS: "CTN",
  BAG: "BAG",
  BAGS: "BAG",
  PAC: "PKT",
  PKT: "PKT",
  PACK: "PKT",
  SET: "SET",
  SETS: "SET",
  ROLL: "ROLL",
  ROLLS: "ROLL",
};

const STANDARD_UNIT_FAMILIES: Record<string, UnitFamilyDef> = {
  // Count / Packing family (base = 1 PCS; 1 DOZ = 12 PCS, 1 GROSS = 12 DOZ = 144 PCS)
  PCS: { family: "COUNT", toBaseFactor: 1, canonical: "PCS" },
  NOS: { family: "COUNT", toBaseFactor: 1, canonical: "PCS" },
  PAIR: { family: "COUNT", toBaseFactor: 2, canonical: "PAIR" },
  DOZ: { family: "COUNT", toBaseFactor: 12, canonical: "DOZ" },
  SCORE: { family: "COUNT", toBaseFactor: 20, canonical: "SCORE" },
  GROSS: { family: "COUNT", toBaseFactor: 144, canonical: "GROSS" },
  REAM: { family: "COUNT", toBaseFactor: 500, canonical: "REAM" },
  THD: { family: "COUNT", toBaseFactor: 1000, canonical: "THD" },
  GREAT_GROSS: { family: "COUNT", toBaseFactor: 1728, canonical: "GREAT_GROSS" },
  // Weight family (base = 1 GMS)
  MG: { family: "WEIGHT", toBaseFactor: 0.001, canonical: "MG" },
  GMS: { family: "WEIGHT", toBaseFactor: 1, canonical: "GMS" },
  OZ: { family: "WEIGHT", toBaseFactor: 28.349523125, canonical: "OZ" },
  LB: { family: "WEIGHT", toBaseFactor: 453.59237, canonical: "LB" },
  KGS: { family: "WEIGHT", toBaseFactor: 1000, canonical: "KGS" },
  QUINTAL: { family: "WEIGHT", toBaseFactor: 100_000, canonical: "QUINTAL" },
  MT: { family: "WEIGHT", toBaseFactor: 1_000_000, canonical: "MT" },
  // Volume family (base = 1 ML)
  ML: { family: "VOLUME", toBaseFactor: 1, canonical: "ML" },
  FLOZ: { family: "VOLUME", toBaseFactor: 29.5735295625, canonical: "FLOZ" },
  LTR: { family: "VOLUME", toBaseFactor: 1000, canonical: "LTR" },
  GAL: { family: "VOLUME", toBaseFactor: 3785.411784, canonical: "GAL" },
  CFT: { family: "VOLUME", toBaseFactor: 28_316.846592, canonical: "CFT" },
  KLR: { family: "VOLUME", toBaseFactor: 1_000_000, canonical: "KLR" },
  CBM: { family: "VOLUME", toBaseFactor: 1_000_000, canonical: "CBM" },
  // Length family (base = 1 MM) — metric + imperial scientific conversion
  MM: { family: "LENGTH", toBaseFactor: 1, canonical: "MM" },
  CM: { family: "LENGTH", toBaseFactor: 10, canonical: "CM" },
  INCH: { family: "LENGTH", toBaseFactor: 25.4, canonical: "INCH" },
  FT: { family: "LENGTH", toBaseFactor: 304.8, canonical: "FT" },
  YD: { family: "LENGTH", toBaseFactor: 914.4, canonical: "YD" },
  MTR: { family: "LENGTH", toBaseFactor: 1000, canonical: "MTR" },
  KM: { family: "LENGTH", toBaseFactor: 1_000_000, canonical: "KM" },
  // Area family (base = 1 SQMM)
  SQMM: { family: "AREA", toBaseFactor: 1, canonical: "SQMM" },
  SQCM: { family: "AREA", toBaseFactor: 100, canonical: "SQCM" },
  SQIN: { family: "AREA", toBaseFactor: 645.16, canonical: "SQIN" },
  SQFT: { family: "AREA", toBaseFactor: 92_903.04, canonical: "SQFT" },
  SQYD: { family: "AREA", toBaseFactor: 836_127.36, canonical: "SQYD" },
  SQM: { family: "AREA", toBaseFactor: 1_000_000, canonical: "SQM" },
  ACRE: { family: "AREA", toBaseFactor: 4_046_856_422.4, canonical: "ACRE" },
};

export function normalizeUnitSymbol(raw: string): string {
  const clean = (raw || "").trim().toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  if (!clean) return "";
  return UNIT_ALIASES[clean] ?? clean;
}

/** Collapse Tally/Busy disambiguation underscores ("BEARING___", "_FAN BELT", "DATA CABLE__") into one canonical item name. */
export function canonicalizeUnderscoreItemName(raw: string): string {
  return (raw || "")
    .replace(/^[\s_]+|[\s_]+$/g, "")
    .replace(/[\s_]*_+[\s_]*/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Rule #1 (Clean Display Name vs Verbatim Tally Name):
 * Strips ALL special characters (_, @, -, #, /, ., &, *, (, ), etc.) from item names
 * so EasyAccount UI and AI matching use crisp alphanumeric names, while `tally_original_name`
 * retains the untouched original string verbatim for smooth Tally XML re-import.
 */
export function stripSpecialCharsClean(raw: string): string {
  return (raw || "")
    .replace(/[^A-Za-z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function canonicalItemGroupKey(raw: string): string {
  return canonicalizeUnderscoreItemName(raw).toUpperCase();
}

/**
 * Returns multiplier `f` such that `1 fromUnit = f toUnit` when both share a physical/trade family.
 * Examples:
 * - getStandardUnitConversionFactor("DOZ", "PCS")   -> 12
 * - getStandardUnitConversionFactor("GROSS", "DOZ") -> 12
 * - getStandardUnitConversionFactor("GROSS", "PCS") -> 144
 * - getStandardUnitConversionFactor("KGS", "GMS")   -> 1000
 * - getStandardUnitConversionFactor("MT", "KGS")    -> 1000
 * - getStandardUnitConversionFactor("KG", "KGS")    -> 1
 */
export function getStandardUnitConversionFactor(fromUnit: string, toUnit: string): number | null {
  const fromNorm = normalizeUnitSymbol(fromUnit);
  const toNorm = normalizeUnitSymbol(toUnit);
  if (!fromNorm || !toNorm) return null;
  if (fromNorm === toNorm) return 1;
  const fDef = STANDARD_UNIT_FAMILIES[fromNorm];
  const tDef = STANDARD_UNIT_FAMILIES[toNorm];
  if (!fDef || !tDef || fDef.family !== tDef.family) return null;
  return Number((fDef.toBaseFactor / tDef.toBaseFactor).toPrecision(12));
}

export function getSuggestedRelatedUnits(baseUnit: string): Array<{ unit: string; label: string; factorFromBase: number }> {
  const norm = normalizeUnitSymbol(baseUnit);
  const def = STANDARD_UNIT_FAMILIES[norm];
  if (!def) return [];
  const results: Array<{ unit: string; label: string; factorFromBase: number }> = [];
  for (const [sym, peer] of Object.entries(STANDARD_UNIT_FAMILIES)) {
    if (peer.family !== def.family || sym === def.canonical) continue;
    if (sym === "NOS" && def.canonical === "PCS") continue;
    const factor = Number((def.toBaseFactor / peer.toBaseFactor).toFixed(6));
    results.push({
      unit: sym,
      label: `1 ${def.canonical} = ${factor} ${sym} (Auto)`,
      factorFromBase: factor,
    });
  }
  return results;
}

/** Returns the physical/trade measurement family name for a unit symbol (COUNT, WEIGHT, VOLUME, LENGTH, AREA). */
export function getUnitFamilyName(unit: string): UnitFamilyDef["family"] | null {
  const norm = normalizeUnitSymbol(unit);
  return STANDARD_UNIT_FAMILIES[norm]?.family ?? null;
}

/** Returns a concise human-readable reference cheat-sheet for a unit's universal conversion family. */
export function getFamilyReferenceCheatSheet(unit: string): string {
  const fam = getUnitFamilyName(unit);
  if (fam === "COUNT") {
    return "1 PAIR = 2 PCS • 1 DOZ = 12 PCS • 1 GROSS = 12 DOZ (144 PCS) • 1 REAM = 500 • 1 THD = 1,000 • 1 GREAT GROSS = 12 GROSS (1,728 PCS)";
  }
  if (fam === "WEIGHT") {
    return "1 GMS = 1,000 MG • 1 OZ = 28.35 GMS • 1 LB = 453.59 GMS • 1 KG = 1,000 GMS • 1 QUINTAL = 100 KGS • 1 MT = 1,000 KGS";
  }
  if (fam === "LENGTH") {
    return "1 CM = 10 MM • 1 INCH = 2.54 CM • 1 FT = 12 INCH (30.48 CM) • 1 YD = 3 FT (91.44 CM) • 1 MTR = 100 CM • 1 KM = 1,000 MTR";
  }
  if (fam === "VOLUME") {
    return "1 LTR = 1,000 ML • 1 FLOZ = 29.57 ML • 1 GAL = 3.785 LTR • 1 CFT = 28.32 LTR • 1 KLR / CBM = 1,000 LTR";
  }
  if (fam === "AREA") {
    return "1 SQCM = 100 SQMM • 1 SQIN = 645.16 SQMM • 1 SQFT = 144 SQIN • 1 SQYD = 9 SQFT • 1 SQM = 10.764 SQFT • 1 ACRE = 43,560 SQFT";
  }
  return "";
}

/**
 * Returns ALL universal units compatible with `baseUnit` (plus any explicit cross-family alt units),
 * sorted from smallest to largest so users can seamlessly switch DOZ <-> PCS <-> GROSS, CM <-> INCH <-> MTR, etc.
 */
export function getCompatibleUnitFamilyOptions(
  baseUnit: string,
  configuredExtraUnits: string[] = []
): Array<{ unit: string; factorToBase: number; label: string; isBase: boolean; isFamily: boolean }> {
  const baseNorm = normalizeUnitSymbol(baseUnit) || baseUnit.trim().toUpperCase();
  if (!baseNorm) return [];
  const baseDef = STANDARD_UNIT_FAMILIES[baseNorm];
  const options: Array<{ unit: string; factorToBase: number; label: string; isBase: boolean; isFamily: boolean; sortKey: number }> = [];
  const seen = new Set<string>();

  if (baseDef) {
    for (const [sym, def] of Object.entries(STANDARD_UNIT_FAMILIES)) {
      if (def.family !== baseDef.family) continue;
      if (sym === "NOS" && baseDef.canonical !== "NOS") continue;
      if (seen.has(sym)) continue;
      seen.add(sym);
      const isBase = sym === baseDef.canonical || sym === baseNorm;
      const factorToBase = Number((def.toBaseFactor / baseDef.toBaseFactor).toFixed(8));
      const basePerSym = factorToBase >= 1
        ? `1 ${sym} = ${Number(factorToBase.toFixed(4))} ${baseDef.canonical}`
        : `1 ${baseDef.canonical} = ${Number((1 / factorToBase).toFixed(4))} ${sym}`;
      options.push({
        unit: sym,
        factorToBase,
        label: isBase ? `${sym} (Base)` : `${sym} (${basePerSym})`,
        isBase,
        isFamily: true,
        sortKey: def.toBaseFactor,
      });
    }
    options.sort((a, b) => a.sortKey - b.sortKey);
  } else {
    seen.add(baseNorm);
    options.push({
      unit: baseNorm,
      factorToBase: 1,
      label: `${baseNorm} (Base)`,
      isBase: true,
      isFamily: false,
      sortKey: 0,
    });
  }

  for (const rawExt of configuredExtraUnits) {
    const clean = String(rawExt ?? "").replace(/[\u0000-\u001F\u007F]+/g, "").trim();
    if (!clean || /not applicable/i.test(clean)) continue;
    const normExt = normalizeUnitSymbol(clean);
    if (!normExt || seen.has(normExt)) continue;
    seen.add(normExt);
    const stdFactor = getStandardUnitConversionFactor(normExt, baseNorm);
    options.push({
      unit: normExt,
      factorToBase: stdFactor ?? 1,
      label: stdFactor !== null ? `${normExt} (Auto)` : `${normExt} (Alt Unit)`,
      isBase: false,
      isFamily: stdFactor !== null,
      sortKey: 1e15,
    });
  }

  return options.map(({ unit, factorToBase, label, isBase, isFamily }) => ({
    unit,
    factorToBase,
    label,
    isBase,
    isFamily,
  }));
}

/**
 * Converts both Qty and Unit Rate between two compatible universal units while preserving total line value.
 * Example: 12 DOZ @ Rs.120/DOZ -> PCS => 144 PCS @ Rs.10/PCS (Rs.1,440.00 unchanged).
 */
export function convertQtyAndRateBetweenUnits(
  qty: number,
  rate: number,
  fromUnit: string,
  toUnit: string
): { qty: number; rate: number; factor: number; converted: boolean } {
  const factor = getStandardUnitConversionFactor(fromUnit, toUnit);
  const safeQty = Number.isFinite(qty) ? qty : 0;
  const safeRate = Number.isFinite(rate) ? rate : 0;
  if (factor === null || factor <= 0 || Math.abs(factor - 1) < 1e-12) {
    return { qty: safeQty, rate: safeRate, factor: 1, converted: false };
  }
  const nextQty = Number((safeQty * factor).toFixed(4));
  const nextRate = safeRate > 0 ? Number((safeRate / factor).toFixed(6)) : 0;
  return { qty: nextQty, rate: nextRate, factor: Number(factor.toFixed(8)), converted: true };
}

export function areUnitsCompatible(
  candidateUnit: string,
  baseUnit: string,
  configuredExtraUnits: string[] = [],
  allowGlobalFamily = true
): { compatible: boolean; standardFactorToBase: number | null; matchedNormalized: string } {
  const candNorm = normalizeUnitSymbol(candidateUnit);
  const baseNorm = normalizeUnitSymbol(baseUnit);
  if (!candNorm || !baseNorm) return { compatible: false, standardFactorToBase: null, matchedNormalized: candNorm };
  if (candNorm === baseNorm) return { compatible: true, standardFactorToBase: 1, matchedNormalized: baseNorm };

  if (allowGlobalFamily) {
    const stdFactor = getStandardUnitConversionFactor(candNorm, baseNorm);
    if (stdFactor !== null) {
      return { compatible: true, standardFactorToBase: stdFactor, matchedNormalized: candNorm };
    }
  }

  for (const ext of configuredExtraUnits) {
    const extNorm = normalizeUnitSymbol(ext);
    if (!extNorm) continue;
    if (candNorm === extNorm) return { compatible: true, standardFactorToBase: null, matchedNormalized: extNorm };
    if (allowGlobalFamily) {
      const extFactor = getStandardUnitConversionFactor(candNorm, extNorm);
      if (extFactor !== null) {
        return { compatible: true, standardFactorToBase: extFactor, matchedNormalized: candNorm };
      }
    }
  }
  return { compatible: false, standardFactorToBase: null, matchedNormalized: candNorm };
}

/**
 * Computes running historical weighted average ratio for flexible item conversions:
 * e.g., If item recorded "500 PCS = 1 KGS" (total 500 PCS & 1 KGS), returns avgAltPerPrimary = 0.002 KGS/PCS,
 * so a subsequent entry of "200 PCS" automatically computes "0.400 KGS".
 */
export function computeHistoricalAvgAltRatio(
  itemName: string,
  primaryUnit: string,
  altUnit: string,
  historicalLines: Array<{
    item_name?: string;
    qty?: number | string;
    unit_code?: string;
    alt_qty?: number | string;
    alt_unit_code?: string;
  }>
): { avgAltPerPrimary: number; sampleCount: number; totalPrimary: number; totalAlt: number } | null {
  const itemKey = (itemName || "").trim().toLowerCase();
  const pNorm = normalizeUnitSymbol(primaryUnit);
  const aNorm = normalizeUnitSymbol(altUnit);
  if (!itemKey || !pNorm || !aNorm) return null;

  let sumPrimary = 0;
  let sumAlt = 0;
  let sampleCount = 0;

  for (const line of historicalLines) {
    if ((line.item_name || "").trim().toLowerCase() !== itemKey) continue;
    const lUnit = normalizeUnitSymbol(line.unit_code || "");
    const lAltUnit = normalizeUnitSymbol(line.alt_unit_code || "");
    const q = Number(line.qty || 0);
    const aq = Number(line.alt_qty || 0);
    if (!Number.isFinite(q) || !Number.isFinite(aq) || q <= 0 || aq <= 0) continue;
    // Exclude Tally XML echo rows where alt_qty was mirrored identically from qty across distinct units
    if (lUnit && lAltUnit && lUnit !== lAltUnit && Math.abs(aq - q) < 0.0001 && q >= 25) continue;

    if (lUnit === pNorm && lAltUnit === aNorm) {
      sumPrimary += q;
      sumAlt += aq;
      sampleCount++;
    } else if (lUnit === aNorm && lAltUnit === pNorm) {
      sumPrimary += aq;
      sumAlt += q;
      sampleCount++;
    }
  }

  if (sampleCount === 0 || sumPrimary <= 0 || sumAlt <= 0) return null;
  return {
    avgAltPerPrimary: Number((sumAlt / sumPrimary).toFixed(8)),
    sampleCount,
    totalPrimary: Number(sumPrimary.toFixed(4)),
    totalAlt: Number(sumAlt.toFixed(4)),
  };
}

export function convertQtyToBaseUnit(opts: {
  qty: number;
  fromUnit: string;
  baseUnit: string;
  configuredRatio?: number | null;
  historicalAvgBasePerFrom?: number | null;
}): { baseQty: number; factorUsed: number; mode: "EXACT_FAMILY" | "CONFIGURED_RATIO" | "HISTORICAL_AVG" | "IDENTITY" } {
  const fromNorm = normalizeUnitSymbol(opts.fromUnit);
  const baseNorm = normalizeUnitSymbol(opts.baseUnit);
  const rawQ = Number(opts.qty ?? 0);
  const q = Number.isFinite(rawQ) ? rawQ : 0;
  if (!fromNorm || !baseNorm || fromNorm === baseNorm) {
    return { baseQty: q, factorUsed: 1, mode: "IDENTITY" };
  }
  const stdFactor = getStandardUnitConversionFactor(fromNorm, baseNorm);
  if (stdFactor !== null && stdFactor > 0) {
    return { baseQty: Number((q * stdFactor).toFixed(4)), factorUsed: stdFactor, mode: "EXACT_FAMILY" };
  }
  if (opts.configuredRatio && opts.configuredRatio > 0) {
    return {
      baseQty: Number((q * opts.configuredRatio).toFixed(4)),
      factorUsed: opts.configuredRatio,
      mode: "CONFIGURED_RATIO",
    };
  }
  if (opts.historicalAvgBasePerFrom && opts.historicalAvgBasePerFrom > 0) {
    return {
      baseQty: Number((q * opts.historicalAvgBasePerFrom).toFixed(4)),
      factorUsed: opts.historicalAvgBasePerFrom,
      mode: "HISTORICAL_AVG",
    };
  }
  return { baseQty: q, factorUsed: 1, mode: "IDENTITY" };
}

export function resolveProportionateAltQty(opts: {
  primaryQty: number;
  primaryUnit: string;
  targetAltUnit: string;
  configuredRatio?: number | null;
  historicalAvgAltPerPrimary?: number | null;
}): { altQty: number; source: "STANDARD_TRADE" | "CONFIGURED_RATIO" | "HISTORICAL_AVG" | "NONE" } {
  const { primaryQty, primaryUnit, targetAltUnit, configuredRatio, historicalAvgAltPerPrimary } = opts;
  if (!Number.isFinite(primaryQty) || primaryQty <= 0) return { altQty: 0, source: "NONE" };

  const std = getStandardUnitConversionFactor(primaryUnit, targetAltUnit);
  if (std !== null) {
    return { altQty: Number((primaryQty * std).toFixed(4)), source: "STANDARD_TRADE" };
  }
  if (configuredRatio && configuredRatio > 0 && configuredRatio !== 1) {
    return { altQty: Number((primaryQty * configuredRatio).toFixed(4)), source: "CONFIGURED_RATIO" };
  }
  if (historicalAvgAltPerPrimary && historicalAvgAltPerPrimary > 0) {
    return { altQty: Number((primaryQty * historicalAvgAltPerPrimary).toFixed(4)), source: "HISTORICAL_AVG" };
  }
  if (configuredRatio && configuredRatio > 0) {
    return { altQty: Number((primaryQty * configuredRatio).toFixed(4)), source: "CONFIGURED_RATIO" };
  }
  return { altQty: 0, source: "NONE" };
}

/**
 * Dual-Unit Automatic Stock Deduction Resolver:
 * Handles BOTH scientific same-family conversions (e.g., item in DOZ, enter 1 PCS -> 0.0833 DOZ;
 * item in PCS, enter 1 GROSS -> 144 PCS; KGS <-> GMS <-> MT <-> LB <-> OZ; MTR <-> FT <-> INCH; SQFT <-> SQM)
 * AND cross-family average-based dual units (e.g., PCS <-> KGS using configured conversion ratio
 * or historical weighted average from prior vouchers!).
 */
export function resolveDualUnitDeduction(opts: {
  qty: number;
  entryUnit: string;
  explicitAltQty?: number;
  explicitAltUnit?: string;
  baseUnit: string;
  configuredExtraUnits?: string[];
  configuredNum?: number;
  configuredDen?: number;
  historicalLines?: Array<{
    item_name?: string;
    qty?: number | string;
    unit_code?: string;
    alt_qty?: number | string;
    alt_unit_code?: string;
  }>;
  itemName?: string;
}): {
  baseQty: number;
  factorUsed: number;
  baseMode: "EXACT_FAMILY" | "CONFIGURED_RATIO" | "HISTORICAL_AVG" | "IDENTITY";
  resolvedAltQty: number;
  resolvedAltUnit: string;
  altSource: "EXPLICIT" | "STANDARD_TRADE" | "CONFIGURED_RATIO" | "HISTORICAL_AVG" | "NONE";
} {
  const fromNorm = normalizeUnitSymbol(opts.entryUnit);
  const baseNorm = normalizeUnitSymbol(opts.baseUnit);
  const extraList = (opts.configuredExtraUnits ?? []).map(normalizeUnitSymbol).filter(Boolean);
  const rawCfgNum = Number(opts.configuredNum || 1);
  const rawCfgDen = Number(opts.configuredDen || 1);
  const cfgNum = Number.isFinite(rawCfgNum) ? rawCfgNum : 1;
  const cfgDen = Number.isFinite(rawCfgDen) ? rawCfgDen : 1;
  const safeQty = Number.isFinite(Number(opts.qty)) ? Number(opts.qty) : 0;
  // Convention: configuredNum base = configuredDen alt (unless equal to 1/1)
  const hasConfiguredRatio = cfgNum > 0 && cfgDen > 0 && cfgNum !== cfgDen;
  const configuredBasePerAlt = hasConfiguredRatio ? cfgNum / cfgDen : null;
  const configuredAltPerBase = hasConfiguredRatio ? cfgDen / cfgNum : null;

  const targetAltUnit =
    normalizeUnitSymbol(opts.explicitAltUnit || "") ||
    (fromNorm !== baseNorm ? fromNorm : extraList.find((u) => u !== baseNorm) || "");

  // Compute historical average ratios if lines provided (bidirectional PCS <-> KGS)
  let histBasePerFrom: number | null = null;
  let histAltPerBase: number | null = null;
  if (opts.itemName && opts.historicalLines && opts.historicalLines.length > 0) {
    if (fromNorm !== baseNorm) {
      const h = computeHistoricalAvgAltRatio(opts.itemName, fromNorm, baseNorm, opts.historicalLines);
      if (h) histBasePerFrom = h.avgAltPerPrimary;
    }
    if (targetAltUnit && targetAltUnit !== baseNorm) {
      const h2 = computeHistoricalAvgAltRatio(opts.itemName, baseNorm, targetAltUnit, opts.historicalLines);
      if (h2) histAltPerBase = h2.avgAltPerPrimary;
    }
  }

  const baseConv = convertQtyToBaseUnit({
    qty: safeQty,
    fromUnit: fromNorm,
    baseUnit: baseNorm,
    configuredRatio: fromNorm !== baseNorm ? configuredBasePerAlt : null,
    historicalAvgBasePerFrom: histBasePerFrom,
  });

  // Explicit user-typed altQty always wins when finite and > 0
  if (opts.explicitAltQty !== undefined && Number.isFinite(opts.explicitAltQty) && opts.explicitAltQty > 0) {
    return {
      baseQty: baseConv.baseQty,
      factorUsed: baseConv.factorUsed,
      baseMode: baseConv.mode,
      resolvedAltQty: Number(opts.explicitAltQty.toFixed(4)),
      resolvedAltUnit: targetAltUnit || fromNorm,
      altSource: "EXPLICIT",
    };
  }

  // If user entered in an alternate unit (e.g., 2 KGS on a PCS item or 1 PCS on a DOZ item),
  // record the exact entered alternate quantity automatically!
  if (fromNorm !== baseNorm) {
    return {
      baseQty: baseConv.baseQty,
      factorUsed: baseConv.factorUsed,
      baseMode: baseConv.mode,
      resolvedAltQty: Number(safeQty.toFixed(4)),
      resolvedAltUnit: fromNorm,
      altSource: baseConv.mode === "EXACT_FAMILY" ? "STANDARD_TRADE" : "EXPLICIT",
    };
  }

  // Otherwise user entered in baseUnit (e.g., 200 PCS) and item has alternate unit (e.g., KGS) -> auto-compute altQty!
  if (targetAltUnit && targetAltUnit !== baseNorm) {
    const altRes = resolveProportionateAltQty({
      primaryQty: safeQty,
      primaryUnit: baseNorm,
      targetAltUnit,
      configuredRatio: configuredAltPerBase,
      historicalAvgAltPerPrimary: histAltPerBase,
    });
    return {
      baseQty: baseConv.baseQty,
      factorUsed: baseConv.factorUsed,
      baseMode: baseConv.mode,
      resolvedAltQty: altRes.altQty,
      resolvedAltUnit: altRes.altQty > 0 ? targetAltUnit : "",
      altSource: altRes.source,
    };
  }

  return {
    baseQty: baseConv.baseQty,
    factorUsed: baseConv.factorUsed,
    baseMode: baseConv.mode,
    resolvedAltQty: 0,
    resolvedAltUnit: "",
    altSource: "NONE",
  };
}
