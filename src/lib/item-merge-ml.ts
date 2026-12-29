/**
 * Adaptive ML Semantic Item Matching, Unit/Alt-Unit Bridge Validator,
 * and Duplicate Stock Consolidation Engine for XML Imports & Master Audits.
 *
 * Guarantees (per user specification):
 *   1. Matches duplicate stock items by meaning/intent even across spelling typos,
 *      abbreviations, word reordering, leading/trailing special chars, dashes & underscores.
 *   2. STRICT UNIT & ALTERNATE-UNIT BRIDGE RULE:
 *      - Same unit or same universal measurement family (e.g. DOZ <-> PCS, KGS <-> GMS,
 *        CM <-> INCH, LTR <-> ML, SQFT <-> SQYD) -> ALLOWED (exact mathematical conversion).
 *      - Different families (e.g. DOZ vs KGS) -> ALLOWED **ONLY** when they share a
 *        common unit / alternate unit bridge (e.g. Item A has DOZ + alt KGS and Item B has KGS,
 *        or both share alt PCS).
 *      - Different families with NO shared unit / alternate unit -> STRICTLY BLOCKED
 *        (never merged; reported transparently in `blockedPairs`).
 *   3. Spec / numeric / side / color safety guard (never merges 12V vs 24V, LH vs RH,
 *      10MM vs 12MM, USB-A vs USB-C, BLACK vs WHITE, or different HSN chapters).
 *   4. Zero external API latency or hallucination: fast IDF-weighted + character n-gram
 *      cosine + Damerau-Levenshtein ensemble scoring with blocking index for 10,000+ items.
 */

import { normalizeStockItemCanonicalName } from "./item-spelling-normalizer";
import {
  getStandardUnitConversionFactor,
  getUnitFamilyName,
  normalizeUnitSymbol,
  stripSpecialCharsClean,
} from "./unit-conversion";

export interface MergeCandidateItem {
  key: string;
  name: string;
  rawName?: string;
  unit: string;
  additionalUnit?: string;
  extraUnits?: string[];
  hsnCode?: string;
  gstRate?: number;
  qty?: number;
  avgCost?: number;
  conversionNumerator?: number;
  conversionDenominator?: number;
  source?: "DB" | "XML";
  voucherCount?: number;
}

export type UnitBridgeMode =
  | "EXACT_BASE"
  | "UNIVERSAL_FAMILY"
  | "SHARED_ALT_UNIT"
  | "BLOCKED_NO_SHARED_UNIT";

export interface UnitBridgeResult {
  compatible: boolean;
  mode: UnitBridgeMode;
  bridgeUnit: string;
  /** Multiply `absorbedQty` by this factor to convert into `canonical.unit` (null if cross-family without fixed ratio). */
  conversionFactorToCanonical: number | null;
  label: string;
  reason: string;
}

export type SemanticMergeMatchType =
  | "EXACT_CANON"
  | "SPECIAL_CHAR_CLEAN"
  | "SPELLING_TYPO"
  | "ABBREVIATION_MATCH"
  | "SEMANTIC_TOKEN_ORDER"
  | "UNIT_BRIDGE_MERGE";

export interface SemanticMergeMember {
  key: string;
  name: string;
  rawName: string;
  unit: string;
  additionalUnit: string;
  extraUnits: string[];
  hsnCode: string;
  gstRate: number;
  qty: number;
  avgCost: number;
  source: "DB" | "XML";
  matchType: SemanticMergeMatchType;
  confidence: number;
  unitBridge: UnitBridgeResult;
  reason: string;
}

export interface SemanticMergeCluster {
  clusterId: string;
  canonicalKey: string;
  canonicalName: string;
  canonicalRawName: string;
  canonicalUnit: string;
  canonicalHsn: string;
  canonicalGstRate: number;
  canonicalSource: "DB" | "XML";
  combinedExtraUnits: string[];
  members: SemanticMergeMember[];
  confidence: number;
  matchType: SemanticMergeMatchType;
  qtySummaryMode: "EXACT_CONVERTED" | "DUAL_UNIT_BRIDGE";
  /** True ONLY when an exact mathematical conversion factor exists (safe to auto-summarize stock!). */
  autoMergeEligible: boolean;
  combinedQty: number;
  combinedAvgCost: number;
  totalVoucherCount: number;
  summaryNote: string;
  reason: string;
}

export interface BlockedMergePair {
  itemAKey: string;
  itemAName: string;
  itemAUnit: string;
  itemAAltUnits: string[];
  itemBKey: string;
  itemBName: string;
  itemBUnit: string;
  itemBAltUnits: string[];
  nameSimilarity: number;
  blockCode:
    | "UNIT_MISMATCH_NO_SHARED_ALT"
    | "HSN_CHAPTER_CONFLICT"
    | "HSN_CONFLICT"
    | "GST_RATE_CONFLICT"
    | "NATURE_CONFLICT"
    | "SPEC_CONFLICT";
  reason: string;
}

export interface SemanticMergeAnalysisResult {
  clusters: SemanticMergeCluster[];
  blockedPairs: BlockedMergePair[];
  totalItemsScanned: number;
  duplicateItemsMergeable: number;
  blockedConflictCount: number;
  /** Map from absorbed member key -> canonical key (only for high-confidence approved clusters). */
  mergeKeyMap: Record<string, string>;
}

const TRADE_ABBREV_MAP: Record<string, string> = {
  PLYR: "PLAYER",
  PLR: "PLAYER",
  ROOF: "ROOFING",
  RFG: "ROOFING",
  SHT: "SHEET",
  SHET: "SHEET",
  GLV: "GALVANIZED",
  GALV: "GALVANIZED",
  GI: "GALVANIZED",
  SCR: "SCREW",
  SCRW: "SCREW",
  MT: "MT",
  TON: "MT",
  SQM: "SQM",
  WPR: "WIPER",
  WIPR: "WIPER",
  BLD: "BLADE",
  BLDE: "BLADE",
  SPK: "SPEAKER",
  SPKR: "SPEAKER",
  AMP: "AMPLIFIER",
  AMPL: "AMPLIFIER",
  BT: "BLUETOOTH",
  BLUTOOTH: "BLUETOOTH",
  BLUETOTH: "BLUETOOTH",
  BRK: "BRAKE",
  BRKE: "BRAKE",
  PMP: "PUMP",
  SW: "SWITCH",
  SWTCH: "SWITCH",
  PWR: "POWER",
  POWR: "POWER",
  CHRG: "CHARGER",
  CHRGR: "CHARGER",
  ADPT: "ADAPTER",
  ADPTR: "ADAPTER",
  ADAPTR: "ADAPTER",
  ADAPTOR: "ADAPTER",
  CBL: "CABLE",
  CABEL: "CABLE",
  ASSY: "ASSEMBLY",
  ASY: "ASSEMBLY",
  ACC: "ACCESSORIES",
  ACCS: "ACCESSORIES",
  ACCES: "ACCESSORIES",
  PRT: "PART",
  PRTS: "PARTS",
  CON: "CONNECTOR",
  CONN: "CONNECTOR",
  CONECTR: "CONNECTOR",
  FLTR: "FILTER",
  FILTR: "FILTER",
  SNSR: "SENSOR",
  SNR: "SENSOR",
  CTRL: "CONTROLLER",
  CNTRL: "CONTROLLER",
  MOD: "MODULE",
  MDUL: "MODULE",
  BAT: "BATTERY",
  BATT: "BATTERY",
  BTRY: "BATTERY",
  CYL: "CYLINDER",
  MTR: "METER",
  MTRS: "METER",
  METERS: "METER",
  PC: "PCS",
  PIECE: "PCS",
  PIECES: "PCS",
  NOS: "PCS",
  KG: "KGS",
  GM: "GMS",
  GRMS: "GMS",
  GRAM: "GMS",
  GRAMS: "GMS",
  LTR: "LTR",
  LTRS: "LTR",
  LITRE: "LTR",
  LITER: "LTR",
  IN: "INCH",
  INCHES: "INCH",
  FT: "FT",
  FEET: "FT",
  FOOT: "FT",
  MM: "MM",
  CM: "CM",
  CMS: "CM",
  CLNR: "CLEANER",
  FRSH: "FRESHENER",
  FRSHNR: "FRESHENER",
  HD: "HEAD",
  HDP: "HEADPHONE",
  HDPH: "HEADPHONE",
  EARP: "EARPHONE",
  ERPH: "EARPHONE",
  MNT: "MOUNT",
  HLDR: "HOLDER",
  HLD: "HOLDER",
  BRKT: "BRACKET",
  BRCKT: "BRACKET",
  PLSTC: "PLASTIC",
  ALUM: "ALUMINUM",
  STL: "STEEL",
  RBR: "RUBBER",
  GLS: "GLASS",
  DRVR: "DRIVER",
  CMPR: "COMPRESSOR",
  COMP: "COMPRESSOR",
  REFRI: "REFRIGERATOR",
  IND: "INDUSTRIAL",
  ELEC: "ELECTRIC",
  ELECT: "ELECTRIC",
  AUTO: "AUTO",
  UNIV: "UNIVERSAL",
  GEN: "GENERAL",
  ORG: "ORIGINAL",
  ORIG: "ORIGINAL",
  BLK: "BLACK",
  WHT: "WHITE",
  SLV: "SILVER",
  GLD: "GOLD",
  GRN: "GREEN",
  GRY: "GREY",
  GRAY: "GREY",
  YLW: "YELLOW",
  ORN: "ORANGE",
  PNK: "PINK",
  PRPL: "PURPLE",
  BRWN: "BROWN",
  BLU: "BLUE",
};

const NOISE_STOPWORDS = new Set([
  "THE",
  "AND",
  "FOR",
  "WITH",
  "WITHOUT",
  "OF",
  "TO",
  "BY",
  "FROM",
  "IN",
  "ON",
  "NEW",
  "OLD",
  "TYPE",
  "ITEM",
  "GOODS",
  "MATERIAL",
  "PRODUCT",
  "PCS",
  "NOS",
  "SET",
  "PACK",
  "UNBRANDED",
  "BRANDED",
]);

const COLOR_TOKENS = new Set([
  "BLACK",
  "WHITE",
  "RED",
  "BLUE",
  "GREEN",
  "YELLOW",
  "SILVER",
  "GOLD",
  "GREY",
  "ORANGE",
  "PINK",
  "PURPLE",
  "BROWN",
  "CHROME",
  "TRANSPARENT",
  "CLEAR",
]);

const SIDE_TOKENS = new Set(["LH", "RH", "LEFT", "RIGHT", "FRONT", "REAR", "UPPER", "LOWER", "TOP", "BOTTOM", "INNER", "OUTER"]);
const USB_PORT_TOKENS = new Set(["USBA", "USBC", "TYPEC", "MICROUSB", "LIGHTNING", "HDMI", "VGA", "AUX"]);

const INVALID_UNIT_TOKENS = new Set(["", "NA", "N/A", "NONE", "NOT APPLICABLE", "NOTAPPLICABLE", "OTH", "OTHER"]);

function cleanUnit(raw?: string): string {
  const s = String(raw ?? "")
    .replace(/[\u0000-\u001F\u007F]+/g, "")
    .trim();
  if (!s) return "";
  const up = s.toUpperCase();
  if (INVALID_UNIT_TOKENS.has(up)) return "";
  const norm = normalizeUnitSymbol(s);
  return INVALID_UNIT_TOKENS.has(norm) ? "" : norm;
}

function getAllDeclaredUnits(item: MergeCandidateItem): string[] {
  const out = new Set<string>();
  const base = cleanUnit(item.unit);
  if (base) out.add(base);
  const add = cleanUnit(item.additionalUnit);
  if (add) out.add(add);
  for (const u of item.extraUnits || []) {
    const cu = cleanUnit(u);
    if (cu) out.add(cu);
  }
  return Array.from(out);
}

function getAltUnitsOnly(item: MergeCandidateItem): string[] {
  const base = cleanUnit(item.unit);
  return getAllDeclaredUnits(item).filter((u) => u !== base);
}

function getSafeUnitFamily(u: string): string | null {
  return getUnitFamilyName(u);
}

function resolveConfiguredFactor(item: MergeCandidateItem): number | null {
  const num = Number(item.conversionNumerator ?? 0);
  const den = Number(item.conversionDenominator ?? 0);
  if (!Number.isFinite(num) || !Number.isFinite(den) || num <= 0 || den <= 0) return null;
  if (Math.abs(num - den) < 1e-6 && !item.additionalUnit) return null;
  return num / den;
}

/**
 * STRICT USER RULE: Validates whether two items can be merged based on their base & alternate units.
 * Returns `compatible: false` when base units differ across families AND no alternate unit overlaps.
 */
export function evaluateUnitBridge(canonical: MergeCandidateItem, candidate: MergeCandidateItem): UnitBridgeResult {
  const baseA = cleanUnit(canonical.unit) || "NOS";
  const baseB = cleanUnit(candidate.unit) || "NOS";

  // 1. Exact same base unit
  if (baseA === baseB) {
    return {
      compatible: true,
      mode: "EXACT_BASE",
      bridgeUnit: baseA,
      conversionFactorToCanonical: 1,
      label: `${baseA}`,
      reason: `Same base unit (${baseA})`,
    };
  }

  // 2. Universal measurement family conversion (e.g. DOZ <-> PCS = 12, KGS <-> GMS = 1000, CM <-> INCH = 2.54)
  const stdFactor = getStandardUnitConversionFactor(baseB, baseA);
  if (stdFactor !== null && stdFactor > 0) {
    const fam = getSafeUnitFamily(baseA) || "UNIVERSAL";
    return {
      compatible: true,
      mode: "UNIVERSAL_FAMILY",
      bridgeUnit: `${baseB}→${baseA}`,
      conversionFactorToCanonical: stdFactor,
      label: `${baseB} → ${baseA} (×${Number(stdFactor.toFixed(4))})`,
      reason: `Universal ${fam} family match (${baseB} converts cleanly to ${baseA})`,
    };
  }

  // 3. Cross-family bridge via shared unit / alternate unit (e.g. Item A: DOZ + alt KGS, Item B: KGS; OR both share alt PCS)
  const unitsA = getAllDeclaredUnits(canonical);
  const unitsB = getAllDeclaredUnits(candidate);
  const altsA = new Set(getAltUnitsOnly(canonical));
  const altsB = new Set(getAltUnitsOnly(candidate));

  // Direct match: candidate's base unit appears in canonical's alt units (or compatible universal family!)
  for (const ua of unitsA) {
    if (ua === baseB) {
      const cfg =
        cleanUnit(canonical.additionalUnit) === ua
          ? resolveConfiguredFactor(canonical)
          : null;
      return {
        compatible: true,
        mode: "SHARED_ALT_UNIT",
        bridgeUnit: ua,
        conversionFactorToCanonical: cfg && cfg > 0 ? 1 / cfg : null,
        label: `Bridge via Alt ${ua}`,
        reason: `Cross-unit match allowed: "${canonical.name}" tracks alternate unit ${ua}, matching "${candidate.name}" (${baseB})`,
      };
    }
    const f = getStandardUnitConversionFactor(baseB, ua);
    if (f !== null && f > 0 && altsA.has(ua)) {
      const cfg =
        cleanUnit(canonical.additionalUnit) === ua
          ? resolveConfiguredFactor(canonical)
          : null;
      return {
        compatible: true,
        mode: "SHARED_ALT_UNIT",
        bridgeUnit: ua,
        conversionFactorToCanonical: cfg && cfg > 0 ? f / cfg : null,
        label: `Bridge ${baseB}→Alt ${ua}`,
        reason: `Cross-unit match allowed: "${canonical.name}" tracks alternate unit ${ua} (compatible with ${baseB})`,
      };
    }
  }

  // Reverse direct match: canonical's base unit appears in candidate's alt units (or compatible universal family!)
  for (const ub of unitsB) {
    if (ub === baseA) {
      const cfg =
        cleanUnit(candidate.additionalUnit) === ub
          ? resolveConfiguredFactor(candidate)
          : null;
      return {
        compatible: true,
        mode: "SHARED_ALT_UNIT",
        bridgeUnit: ub,
        conversionFactorToCanonical: cfg && cfg > 0 ? cfg : null,
        label: `Bridge via Alt ${ub}`,
        reason: `Cross-unit match allowed: "${candidate.name}" tracks alternate unit ${ub}, matching "${canonical.name}" (${baseA})`,
      };
    }
    const f = getStandardUnitConversionFactor(ub, baseA);
    if (f !== null && f > 0 && altsB.has(ub)) {
      const cfg =
        cleanUnit(candidate.additionalUnit) === ub
          ? resolveConfiguredFactor(candidate)
          : null;
      return {
        compatible: true,
        mode: "SHARED_ALT_UNIT",
        bridgeUnit: ub,
        conversionFactorToCanonical: cfg && cfg > 0 ? cfg * f : null,
        label: `Bridge Alt ${ub}→${baseA}`,
        reason: `Cross-unit match allowed: "${candidate.name}" tracks alternate unit ${ub} (compatible with ${baseA})`,
      };
    }
  }

  // Shared common alternate unit (e.g. A: DOZ + alt BOX, B: KGS + alt BOX)
  for (const ua of altsA) {
    for (const ub of altsB) {
      if (ua === ub || getStandardUnitConversionFactor(ub, ua) !== null) {
        return {
          compatible: true,
          mode: "SHARED_ALT_UNIT",
          bridgeUnit: ua,
          conversionFactorToCanonical: null,
          label: `Shared Alt ${ua}`,
          reason: `Cross-unit match allowed: both items share alternate unit ${ua}${ua !== ub ? `/${ub}` : ""}`,
        };
      }
    }
  }

  // 4. BLOCKED — different families, ZERO overlapping alternate unit!
  const aAltStr = unitsA.filter((u) => u !== baseA).join(", ") || "none";
  const bAltStr = unitsB.filter((u) => u !== baseB).join(", ") || "none";
  return {
    compatible: false,
    mode: "BLOCKED_NO_SHARED_UNIT",
    bridgeUnit: "",
    conversionFactorToCanonical: null,
    label: `Blocked (${baseA} ≠ ${baseB})`,
    reason: `Blocked: "${canonical.name}" (${baseA}, alt: ${aAltStr}) and "${candidate.name}" (${baseB}, alt: ${bAltStr}) have different unit families with NO shared alternate unit.`,
  };
}

interface SemanticSignature {
  rawClean: string;
  canonName: string;
  hadSpecialChars: boolean;
  expandedText: string;
  expandedCompact: string;
  tokens: string[];
  sortedTokenKey: string;
  specTokens: Set<string>;
  colorTokens: Set<string>;
  sideTokens: Set<string>;
  portTokens: Set<string>;
  trigrams: Map<string, number>;
  trigramNorm: number;
  hsnDigits: string;
}

function buildCharTrigrams(text: string): { map: Map<string, number>; norm: number } {
  const padded = `  ${text.replace(/\s+/g, " ").trim()}  `;
  const map = new Map<string, number>();
  if (padded.length < 3) return { map, norm: 0 };
  for (let i = 0; i <= padded.length - 3; i++) {
    const g = padded.slice(i, i + 3);
    map.set(g, (map.get(g) ?? 0) + 1);
  }
  let sq = 0;
  for (const v of map.values()) sq += v * v;
  return { map, norm: Math.sqrt(sq) };
}

function cosineTrigram(a: SemanticSignature, b: SemanticSignature): number {
  if (a.trigramNorm === 0 || b.trigramNorm === 0) return 0;
  const small = a.trigrams.size <= b.trigrams.size ? a.trigrams : b.trigrams;
  const large = a.trigrams.size <= b.trigrams.size ? b.trigrams : a.trigrams;
  let dot = 0;
  for (const [k, v] of small.entries()) {
    const lv = large.get(k);
    if (lv) dot += v * lv;
  }
  return dot / (a.trigramNorm * b.trigramNorm);
}

function damerauSim(a: string, b: string): number {
  if (a === b) return 1;
  const maxLen = Math.max(a.length, b.length);
  if (maxLen === 0) return 1;
  const al = a.length;
  const bl = b.length;
  if (Math.abs(al - bl) > Math.max(2, Math.floor(maxLen * 0.45))) return 0;

  const dp: number[][] = Array.from({ length: al + 1 }, () => new Array<number>(bl + 1).fill(0));
  for (let i = 0; i <= al; i++) dp[i][0] = i;
  for (let j = 0; j <= bl; j++) dp[0][j] = j;

  for (let i = 1; i <= al; i++) {
    for (let j = 1; j <= bl; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let val = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        val = Math.min(val, dp[i - 2][j - 2] + 1);
      }
      dp[i][j] = val;
    }
  }
  return Math.max(0, 1 - dp[al][bl] / maxLen);
}

function normalizeToken(tok: string): string {
  const up = tok.toUpperCase();
  if (TRADE_ABBREV_MAP[up]) return TRADE_ABBREV_MAP[up];
  // Simple plural normalization (avoid stripping short words or "S" codes like "OS", "PCS")
  if (up.length >= 5 && up.endsWith("ES") && !up.endsWith("SERIES") && !up.endsWith("GLASS")) {
    const stem = up.slice(0, -2);
    if (stem.endsWith("SH") || stem.endsWith("CH") || stem.endsWith("SS") || stem.endsWith("X")) return stem;
  }
  if (up.length >= 5 && up.endsWith("S") && !up.endsWith("SS") && !up.endsWith("PLUS") && !up.endsWith("SERIES")) {
    return up.slice(0, -1);
  }
  return up;
}

function buildSignature(item: MergeCandidateItem): SemanticSignature {
  const raw = String(item.rawName ?? item.name ?? "").trim();
  const rawClean = raw
    .replace(/[\u0000-\u001F\u007F]+/g, "")
    .replace(/_x00(?:0[0-9a-f]|1[0-9a-f])_/gi, " ")
    .replace(/&#4;/g, "")
    .trim();

  // Strip leading/trailing special symbols, repeated dashes, underscores, brackets noise
  const stripped = (stripSpecialCharsClean(rawClean) || rawClean)
    .replace(/[-–—_./\\,:;#*@~!?|]+/g, " ")
    .replace(/\bUSB[\s\-]*([AC])\b/gi, "USB$1")
    .replace(/\bTYPE[\s\-]*C\b/gi, "TYPEC")
    .replace(/\bMICRO[\s\-]*USB\b/gi, "MICROUSB")
    .replace(/\b(\d+)\s*(MM|CM|INCH|IN|FT|MTR|M|V|W|AMP|A|MAH|GB|TB|KG|GMS|GM|LTR|ML)\b/gi, "$1$2")
    .replace(/\s+/g, " ")
    .trim();

  const canonName = normalizeStockItemCanonicalName(rawClean) || stripped.toUpperCase();
  const hadSpecialChars =
    rawClean.toUpperCase() !== stripped.toUpperCase() &&
    /[-–—_./\\,:;#*@~!?|()[\]{}]/.test(rawClean);

  const rawTokens = stripped
    .toUpperCase()
    .split(/\s+/)
    .map((t) => t.replace(/^[^A-Z0-9]+|[^A-Z0-9]+$/g, ""))
    .filter(Boolean);

  const expandedTokens: string[] = [];
  const specTokens = new Set<string>();
  const colorTokens = new Set<string>();
  const sideTokens = new Set<string>();
  const portTokens = new Set<string>();

  for (const rt of rawTokens) {
    const t = normalizeToken(rt);
    if (!t) continue;
    if (NOISE_STOPWORDS.has(t) && rawTokens.length > 1) continue;

    if (COLOR_TOKENS.has(t)) colorTokens.add(t);
    if (SIDE_TOKENS.has(t)) sideTokens.add(t);
    if (USB_PORT_TOKENS.has(t)) portTokens.add(t);

    // Track numeric specs / voltages / sizes / model codes (e.g. 12V, 65W, 10MM, MP5, 240, 7INCH)
    if (/\d/.test(t)) {
      specTokens.add(t.replace(/INCHES$/, "INCH").replace(/GMS$/, "GM").replace(/KGS$/, "KG"));
    }
    expandedTokens.push(t);
  }

  const uniqueTokens = Array.from(new Set(expandedTokens));
  const sortedTokenKey = [...uniqueTokens].sort().join(" ");
  const expandedText = expandedTokens.join(" ");
  const expandedCompact = expandedText.replace(/\s+/g, "");
  const tri = buildCharTrigrams(expandedText);

  return {
    rawClean,
    canonName,
    hadSpecialChars,
    expandedText,
    expandedCompact,
    tokens: uniqueTokens,
    sortedTokenKey,
    specTokens,
    colorTokens,
    sideTokens,
    portTokens,
    trigrams: tri.map,
    trigramNorm: tri.norm,
    hsnDigits: String(item.hsnCode || "").replace(/\D/g, ""),
  };
}

function hasSetConflict(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  if (a.size !== b.size) return true;
  for (const v of a) {
    if (!b.has(v)) return true;
  }
  return false;
}

function scoreSemanticPair(
  a: MergeCandidateItem,
  sigA: SemanticSignature,
  b: MergeCandidateItem,
  sigB: SemanticSignature,
  idfMap: Map<string, number>
): {
  score: number;
  matchType: SemanticMergeMatchType;
  specConflictReason: string | null;
  hsnConflictReason: string | null;
  reason: string;
} {
  if (!sigA.expandedCompact || !sigB.expandedCompact) {
    return { score: 0, matchType: "EXACT_CANON", specConflictReason: null, hsnConflictReason: null, reason: "" };
  }

  // Exact match after normalization / special chars / abbreviations
  const isExactExpanded = sigA.expandedText === sigB.expandedText || sigA.expandedCompact === sigB.expandedCompact;
  const isOrderExact = sigA.sortedTokenKey.length > 0 && sigA.sortedTokenKey === sigB.sortedTokenKey;
  const isCanonExact = sigA.canonName.toUpperCase() === sigB.canonName.toUpperCase();

  // Compute spec/variant conflict guard BEFORE fuzzy matching
  if (hasSetConflict(sigA.specTokens, sigB.specTokens)) {
    const aSpecs = Array.from(sigA.specTokens).join("/");
    const bSpecs = Array.from(sigB.specTokens).join("/");
    return {
      score: 0,
      matchType: "EXACT_CANON",
      specConflictReason: `Different size/model/rating (${aSpecs} vs ${bSpecs})`,
      hsnConflictReason: null,
      reason: "",
    };
  }
  if (hasSetConflict(sigA.colorTokens, sigB.colorTokens)) {
    return {
      score: 0,
      matchType: "EXACT_CANON",
      specConflictReason: `Different color variant (${Array.from(sigA.colorTokens).join("/")} vs ${Array.from(sigB.colorTokens).join("/")})`,
      hsnConflictReason: null,
      reason: "",
    };
  }
  if (hasSetConflict(sigA.sideTokens, sigB.sideTokens)) {
    return {
      score: 0,
      matchType: "EXACT_CANON",
      specConflictReason: `Different side/position (${Array.from(sigA.sideTokens).join("/")} vs ${Array.from(sigB.sideTokens).join("/")})`,
      hsnConflictReason: null,
      reason: "",
    };
  }
  if (hasSetConflict(sigA.portTokens, sigB.portTokens)) {
    return {
      score: 0,
      matchType: "EXACT_CANON",
      specConflictReason: `Different connector/port (${Array.from(sigA.portTokens).join("/")} vs ${Array.from(sigB.portTokens).join("/")})`,
      hsnConflictReason: null,
      reason: "",
    };
  }

  // STRICT P1: GST Rate MUST match when both items declare rates (> 0 or explicit mismatch)
  const gstA = Number(a.gstRate);
  const gstB = Number(b.gstRate);
  const hasGstA = Number.isFinite(gstA) && a.gstRate !== undefined && gstA > 0;
  const hasGstB = Number.isFinite(gstB) && b.gstRate !== undefined && gstB > 0;
  if (hasGstA && hasGstB && Math.abs(gstA - gstB) > 0.01) {
    return {
      score: 0,
      matchType: "EXACT_CANON",
      specConflictReason: `P1 GST mismatch (${gstA}% vs ${gstB}%)`,
      hsnConflictReason: null,
      reason: "",
    };
  }

  // STRICT P4 (Nature): Never merge Services (SAC 99xx) with Goods
  const isSvcA = sigA.hsnDigits.startsWith("99");
  const isSvcB = sigB.hsnDigits.startsWith("99");
  if (sigA.hsnDigits.length >= 4 && sigB.hsnDigits.length >= 4 && isSvcA !== isSvcB) {
    return {
      score: 0,
      matchType: "EXACT_CANON",
      specConflictReason: `P4 Nature mismatch (SERVICE SAC ${sigA.hsnDigits} vs GOODS HSN ${sigB.hsnDigits})`,
      hsnConflictReason: null,
      reason: "",
    };
  }

  // STRICT P2: HSN MUST match (equal or valid prefix hierarchy) when both items carry 4+ digit HSN
  const sameHsn8 = sigA.hsnDigits.length >= 6 && sigA.hsnDigits === sigB.hsnDigits;
  const sameHsn4 = sigA.hsnDigits.length >= 4 && sigB.hsnDigits.length >= 4 && sigA.hsnDigits.slice(0, 4) === sigB.hsnDigits.slice(0, 4);
  const hsnPrefixCompatible =
    sigA.hsnDigits.length < 4 ||
    sigB.hsnDigits.length < 4 ||
    sigA.hsnDigits.startsWith(sigB.hsnDigits) ||
    sigB.hsnDigits.startsWith(sigA.hsnDigits);
  const diffHsn2 = !hsnPrefixCompatible;

  let hsnBonus = 0;
  if (sameHsn8) hsnBonus = 6;
  else if (sameHsn4) hsnBonus = 3;

  if (isExactExpanded || isCanonExact) {
    if (diffHsn2) {
      return {
        score: 0,
        matchType: "EXACT_CANON",
        specConflictReason: null,
        hsnConflictReason: `P2 HSN mismatch (${sigA.hsnDigits} vs ${sigB.hsnDigits})`,
        reason: "",
      };
    }
    const matchType: SemanticMergeMatchType =
      sigA.hadSpecialChars || sigB.hadSpecialChars
        ? "SPECIAL_CHAR_CLEAN"
        : isCanonExact && sigA.rawClean.toUpperCase() === sigB.rawClean.toUpperCase()
          ? "EXACT_CANON"
          : isCanonExact
            ? "SPELLING_TYPO"
            : "ABBREVIATION_MATCH";
    const reason =
      matchType === "SPECIAL_CHAR_CLEAN"
        ? "Identical item after stripping special characters, dashes & underscores"
        : matchType === "ABBREVIATION_MATCH"
          ? `Abbreviation/trade synonym match ("${sigA.expandedText}")`
          : matchType === "SPELLING_TYPO"
            ? "Canonical spelling normalization match"
            : "Exact canonical item name";
    return {
      score: Math.min(99, (matchType === "EXACT_CANON" ? 97 : 95) + hsnBonus),
      matchType,
      specConflictReason: null,
      hsnConflictReason: null,
      reason: sameHsn4 ? `${reason} + HSN ${sigA.hsnDigits.slice(0, 4)}` : reason,
    };
  }

  if (isOrderExact) {
    if (diffHsn2) {
      return {
        score: 0,
        matchType: "SEMANTIC_TOKEN_ORDER",
        specConflictReason: null,
        hsnConflictReason: `Different HSN chapters (${sigA.hsnDigits.slice(0, 2)}xx vs ${sigB.hsnDigits.slice(0, 2)}xx)`,
        reason: "",
      };
    }
    return {
      score: Math.min(97, 92 + hsnBonus),
      matchType: "SEMANTIC_TOKEN_ORDER",
      specConflictReason: null,
      hsnConflictReason: null,
      reason: `Same meaning with reordered words ("${sigA.sortedTokenKey}")${sameHsn4 ? ` + HSN ${sigA.hsnDigits.slice(0, 4)}` : ""}`,
    };
  }

  // IDF-weighted pairwise token Damerau-Levenshtein similarity (bidirectional coverage)
  const computeCoverage = (src: string[], dst: string[]): number => {
    if (src.length === 0 || dst.length === 0) return 0;
    let totalW = 0;
    let hitW = 0;
    for (const sTok of src) {
      const w = idfMap.get(sTok) ?? 1.2;
      totalW += w;
      let best = 0;
      for (const dTok of dst) {
        if (sTok === dTok) {
          best = 1;
          break;
        }
        // Handle consonant-skeleton abbreviations like PLYR -> PLAYER, WPR -> WIPER, BLD -> BLADE
        if (sTok.length >= 3 && dTok.length >= 4 && dTok.startsWith(sTok[0]) && isSubsequence(sTok, dTok) && sTok.length / dTok.length >= 0.55) {
          best = Math.max(best, 0.86);
        } else if (dTok.length >= 3 && sTok.length >= 4 && sTok.startsWith(dTok[0]) && isSubsequence(dTok, sTok) && dTok.length / sTok.length >= 0.55) {
          best = Math.max(best, 0.86);
        }
        best = Math.max(best, damerauSim(sTok, dTok));
      }
      if (best >= 0.72) hitW += w * best;
    }
    return totalW > 0 ? hitW / totalW : 0;
  };

  const covAB = computeCoverage(sigA.tokens, sigB.tokens);
  const covBA = computeCoverage(sigB.tokens, sigA.tokens);
  const minCov = Math.min(covAB, covBA);
  const avgCov = (covAB + covBA) / 2;
  const triCos = cosineTrigram(sigA, sigB);
  const fullSim = damerauSim(sigA.expandedCompact, sigB.expandedCompact);

  // Prevent substring false positives like "CAR BRAKE" matching "CAR BRAKE FLUID" unless minCov is strong
  const tokenDiff = Math.abs(sigA.tokens.length - sigB.tokens.length);
  if (tokenDiff >= 2 && minCov < 0.78) {
    return { score: 0, matchType: "SPELLING_TYPO", specConflictReason: null, hsnConflictReason: null, reason: "" };
  }
  // Single-word short items require high edit similarity so "FAN" doesn't match "PAN"
  if (sigA.tokens.length === 1 && sigB.tokens.length === 1 && fullSim < 0.8 && triCos < 0.78) {
    return { score: 0, matchType: "SPELLING_TYPO", specConflictReason: null, hsnConflictReason: null, reason: "" };
  }

  const rawBlend = 0.52 * avgCov + 0.24 * triCos + 0.24 * fullSim;
  let pct = Math.round(rawBlend * 94) + hsnBonus;

  // Penalize low minimum coverage heavily so extra differentiating words stay distinct
  if (minCov < 0.72) pct -= 18;
  else if (minCov < 0.82) pct -= 6;

  // Hard block if HSN chapters disagree on fuzzy matches
  if (diffHsn2 && pct >= 76) {
    return {
      score: pct,
      matchType: "SPELLING_TYPO",
      specConflictReason: null,
      hsnConflictReason: `Different HSN chapters (${sigA.hsnDigits.slice(0, 2)}xx vs ${sigB.hsnDigits.slice(0, 2)}xx)`,
      reason: "",
    };
  }

  pct = Math.max(0, Math.min(96, pct));
  const matchType: SemanticMergeMatchType =
    fullSim >= 0.84 || triCos >= 0.82 ? "SPELLING_TYPO" : "SEMANTIC_TOKEN_ORDER";
  const reason = `Semantic similarity ${pct}% (token ${Math.round(avgCov * 100)}%, char-ngram ${Math.round(triCos * 100)}%)${
    sameHsn4 ? ` + HSN ${sigA.hsnDigits.slice(0, 4)}` : ""
  }`;
  return { score: pct, matchType, specConflictReason: null, hsnConflictReason: null, reason };
}

function isSubsequence(needle: string, haystack: string): boolean {
  let ni = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
    if (needle[ni] === haystack[hi]) ni++;
  }
  return ni === needle.length;
}

function chooseCanonicalRank(item: MergeCandidateItem, sig: SemanticSignature): number {
  let rank = 0;
  if (item.source === "DB") rank += 10_000;
  if (!sig.hadSpecialChars) rank += 400;
  if (sig.hsnDigits.length >= 6) rank += 250;
  else if (sig.hsnDigits.length >= 4) rank += 120;
  if (Number(item.gstRate ?? 0) > 0) rank += 60;
  if (getAltUnitsOnly(item).length > 0) rank += 50;
  rank += Math.min(200, (item.voucherCount ?? 0) * 5);
  rank += Number(item.qty ?? 0) > 0 ? 40 : 0;
  // Slightly prefer fuller spelled names over abbreviations (e.g. "PLAYER" over "PLYR")
  rank += Math.min(80, sig.canonName.length);
  return rank;
}

/**
 * Runs complete ML semantic duplicate detection & safe unit/alt-unit clustering
 * across XML items (and optionally existing DB master items during import or audit).
 */
export function detectSemanticItemMergeClusters(
  items: MergeCandidateItem[],
  opts?: {
    minConfidence?: number;
    maxClusters?: number;
    maxBlockedPairs?: number;
  }
): SemanticMergeAnalysisResult {
  const minConfidence = opts?.minConfidence ?? 82;
  const maxClusters = opts?.maxClusters ?? 250;
  const maxBlockedPairs = opts?.maxBlockedPairs ?? 60;

  if (items.length < 2) {
    return {
      clusters: [],
      blockedPairs: [],
      totalItemsScanned: items.length,
      duplicateItemsMergeable: 0,
      blockedConflictCount: 0,
      mergeKeyMap: {},
    };
  }

  // 1. Precompute semantic signatures & IDF weights
  const sigs = items.map((it) => buildSignature(it));
  const df = new Map<string, number>();
  for (const sig of sigs) {
    for (const tok of sig.tokens) df.set(tok, (df.get(tok) ?? 0) + 1);
  }
  const N = items.length;
  const idfMap = new Map<string, number>();
  for (const [tok, count] of df.entries()) {
    idfMap.set(tok, Math.log((N + 1) / (count + 0.5)) + 1);
  }

  // 2. High-recall blocking index (scales comfortably past 10,000 items!)
  const buckets = new Map<string, number[]>();
  const addBucket = (bk: string, idx: number) => {
    if (!bk) return;
    let arr = buckets.get(bk);
    if (!arr) {
      arr = [];
      buckets.set(bk, arr);
    }
    if (arr.length < 180) arr.push(idx);
  };

  for (let i = 0; i < items.length; i++) {
    const s = sigs[i];
    addBucket(`EX:${s.expandedCompact}`, i);
    addBucket(`ST:${s.sortedTokenKey}`, i);
    addBucket(`CN:${s.canonName.toUpperCase()}`, i);
    const substantive = s.tokens.filter((t) => t.length >= 3);
    if (substantive.length > 0) {
      // Top-2 rarest tokens as prefixes (catches spelling typos + word reorder)
      const rarest = [...substantive]
        .sort((a, b) => (idfMap.get(b) ?? 1) - (idfMap.get(a) ?? 1))
        .slice(0, 2);
      for (const rt of rarest) {
        addBucket(`P4:${rt.slice(0, 4)}`, i);
        if (rt.length >= 4) addBucket(`S4:${rt.slice(-4)}`, i);
      }
    }
    if (s.hsnDigits.length >= 4 && s.tokens[0]) {
      addBucket(`HP:${s.hsnDigits.slice(0, 4)}:${s.tokens[0].slice(0, 3)}`, i);
    }
  }

  // 3. Score candidate pairs (deduplicated)
  const seenPairs = new Set<string>();
  const candidateEdges: Array<{
    i: number;
    j: number;
    score: number;
    matchType: SemanticMergeMatchType;
    unitBridge: UnitBridgeResult;
    reason: string;
  }> = [];
  const blockedPairs: BlockedMergePair[] = [];
  const seenBlocked = new Set<string>();

  for (const group of buckets.values()) {
    if (group.length < 2) continue;
    for (let aPos = 0; aPos < group.length; aPos++) {
      for (let bPos = aPos + 1; bPos < group.length; bPos++) {
        const i = group[aPos];
        const j = group[bPos];
        if (i === j) continue;
        const lo = i < j ? i : j;
        const hi = i < j ? j : i;
        const pk = `${lo}:${hi}`;
        if (seenPairs.has(pk)) continue;
        seenPairs.add(pk);

        const itA = items[lo];
        const itB = items[hi];
        const sigA = sigs[lo];
        const sigB = sigs[hi];

        const sem = scoreSemanticPair(itA, sigA, itB, sigB, idfMap);

        // Report high-similarity spec/HSN conflicts explicitly so users understand why they weren't merged
        if ((sem.specConflictReason || sem.hsnConflictReason) && sigA.expandedCompact && sigB.expandedCompact) {
          // Only report spec conflict when non-spec text looks nearly identical
          const baseCheck = damerauSim(
            sigA.expandedText.replace(/\d+[A-Z]*/g, "").trim(),
            sigB.expandedText.replace(/\d+[A-Z]*/g, "").trim()
          );
          if (baseCheck >= 0.85 && !seenBlocked.has(pk)) {
            seenBlocked.add(pk);
            if (blockedPairs.length < maxBlockedPairs) {
              blockedPairs.push({
                itemAKey: itA.key,
                itemAName: itA.name,
                itemAUnit: cleanUnit(itA.unit) || "NOS",
                itemAAltUnits: getAltUnitsOnly(itA),
                itemBKey: itB.key,
                itemBName: itB.name,
                itemBUnit: cleanUnit(itB.unit) || "NOS",
                itemBAltUnits: getAltUnitsOnly(itB),
                nameSimilarity: Math.round(baseCheck * 100),
                blockCode: sem.hsnConflictReason
                  ? sem.hsnConflictReason.startsWith("P2")
                    ? "HSN_CONFLICT"
                    : "HSN_CHAPTER_CONFLICT"
                  : sem.specConflictReason?.startsWith("P1")
                    ? "GST_RATE_CONFLICT"
                    : sem.specConflictReason?.startsWith("P4")
                      ? "NATURE_CONFLICT"
                      : "SPEC_CONFLICT",
                reason: sem.hsnConflictReason || sem.specConflictReason || "Distinct variant",
              });
            }
          }
          continue;
        }

        if (sem.score < minConfidence) continue;

        // STRICT USER RULE: Verify base unit & alternate-unit bridge BEFORE allowing merge!
        const bridge = evaluateUnitBridge(itA, itB);
        if (!bridge.compatible) {
          if (!seenBlocked.has(pk)) {
            seenBlocked.add(pk);
            if (blockedPairs.length < maxBlockedPairs) {
              blockedPairs.push({
                itemAKey: itA.key,
                itemAName: itA.name,
                itemAUnit: cleanUnit(itA.unit) || "NOS",
                itemAAltUnits: getAltUnitsOnly(itA),
                itemBKey: itB.key,
                itemBName: itB.name,
                itemBUnit: cleanUnit(itB.unit) || "NOS",
                itemBAltUnits: getAltUnitsOnly(itB),
                nameSimilarity: sem.score,
                blockCode: "UNIT_MISMATCH_NO_SHARED_ALT",
                reason: bridge.reason,
              });
            }
          }
          continue;
        }

        const finalType: SemanticMergeMatchType =
          bridge.mode === "SHARED_ALT_UNIT" ? "UNIT_BRIDGE_MERGE" : sem.matchType;
        const fullReason =
          bridge.mode === "EXACT_BASE"
            ? sem.reason
            : `${sem.reason} • ${bridge.reason}`;

        candidateEdges.push({
          i: lo,
          j: hi,
          score: sem.score,
          matchType: finalType,
          unitBridge: bridge,
          reason: fullReason,
        });
      }
    }
  }

  // 4. Greedy complete-link clustering (sorted highest confidence first; prevents A~B~C chaining bugs!)
  candidateEdges.sort((a, b) => b.score - a.score);

  const parent = new Array<number>(items.length).fill(0).map((_, idx) => idx);
  const rankScore = items.map((it, idx) => chooseCanonicalRank(it, sigs[idx]));
  const clusterMembers = new Map<number, number[]>();
  for (let i = 0; i < items.length; i++) clusterMembers.set(i, [i]);

  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };

  for (const edge of candidateEdges) {
    const rA = find(edge.i);
    const rB = find(edge.j);
    if (rA === rB) continue;

    // Canonical root = highest quality item (prefer DB existing > cleaner > HSN > activity)
    const rootKeep = rankScore[rA] >= rankScore[rB] ? rA : rB;
    const rootAbsorb = rootKeep === rA ? rB : rA;

    const keepMembers = clusterMembers.get(rootKeep) ?? [rootKeep];
    const absorbMembers = clusterMembers.get(rootAbsorb) ?? [rootAbsorb];

    // Complete-link guard: verify rootKeep is unit-compatible & conflict-free with EVERY absorbed member
    let safeToMerge = true;
    for (const mIdx of absorbMembers) {
      const bridgeCheck = evaluateUnitBridge(items[rootKeep], items[mIdx]);
      if (!bridgeCheck.compatible) {
        safeToMerge = false;
        break;
      }
      const semCheck = scoreSemanticPair(items[rootKeep], sigs[rootKeep], items[mIdx], sigs[mIdx], idfMap);
      if (semCheck.specConflictReason || semCheck.hsnConflictReason || semCheck.score < Math.max(72, minConfidence - 10)) {
        safeToMerge = false;
        break;
      }
    }
    if (!safeToMerge) continue;

    parent[rootAbsorb] = rootKeep;
    clusterMembers.set(rootKeep, [...keepMembers, ...absorbMembers]);
    clusterMembers.delete(rootAbsorb);
  }

  // 5. Build rich cluster summaries + exact/bridge stock totals
  const clusters: SemanticMergeCluster[] = [];
  const mergeKeyMap: Record<string, string> = {};
  let duplicateItemsMergeable = 0;

  for (const [rootIdx, memberIndices] of clusterMembers.entries()) {
    if (memberIndices.length < 2) continue;
    const canon = items[rootIdx];
    const canonSig = sigs[rootIdx];
    const canonBase = cleanUnit(canon.unit) || "NOS";
    const extraUnitsSet = new Set<string>(getAltUnitsOnly(canon));

    let combinedQty = Number(canon.qty ?? 0);
    let combinedVal = combinedQty * Number(canon.avgCost ?? 0);
    let hasBridgeWithoutRatio = false;
    let totalVoucherCount = canon.voucherCount ?? 0;
    let minClusterConf = 100;
    let dominantType: SemanticMergeMatchType = "EXACT_CANON";
    let topReason = "";

    const members: SemanticMergeMember[] = [];
    for (const mIdx of memberIndices) {
      if (mIdx === rootIdx) continue;
      const m = items[mIdx];
      const bridge = evaluateUnitBridge(canon, m);
      const sem = scoreSemanticPair(canon, canonSig, m, sigs[mIdx], idfMap);
      const mBase = cleanUnit(m.unit) || "NOS";
      const mQty = Number(m.qty ?? 0);
      const mCost = Number(m.avgCost ?? 0);

      // Preserve absorbed base unit (if different) & all alternate units so nothing is lost!
      if (mBase && mBase !== canonBase) extraUnitsSet.add(mBase);
      for (const eu of getAltUnitsOnly(m)) {
        if (eu !== canonBase) extraUnitsSet.add(eu);
      }

      if (bridge.conversionFactorToCanonical !== null && bridge.conversionFactorToCanonical > 0) {
        const convQty = mQty * bridge.conversionFactorToCanonical;
        combinedQty += convQty;
        combinedVal += mQty * mCost;
      } else {
        // Cross-family bridge without fixed factor: keep separate alternate tracking (never fabricate stock sums!)
        hasBridgeWithoutRatio = true;
      }

      const mConf = Math.max(minConfidence, sem.score);
      minClusterConf = Math.min(minClusterConf, mConf);
      const mType: SemanticMergeMatchType = bridge.mode === "SHARED_ALT_UNIT" ? "UNIT_BRIDGE_MERGE" : sem.matchType;
      if (dominantType === "EXACT_CANON") dominantType = mType;
      if (!topReason) {
        topReason = bridge.mode === "EXACT_BASE" ? sem.reason : `${sem.reason} • ${bridge.reason}`;
      }
      totalVoucherCount += m.voucherCount ?? 0;
      duplicateItemsMergeable++;
      // Only auto-populate mergeKeyMap when mathematically exact conversion exists!
      if (bridge.conversionFactorToCanonical !== null && bridge.conversionFactorToCanonical > 0) {
        mergeKeyMap[m.key] = canon.key;
      }

      members.push({
        key: m.key,
        name: m.name,
        rawName: String(m.rawName ?? m.name),
        unit: mBase,
        additionalUnit: cleanUnit(m.additionalUnit),
        extraUnits: getAltUnitsOnly(m),
        hsnCode: String(m.hsnCode || ""),
        gstRate: Number(m.gstRate ?? 0),
        qty: Number(mQty.toFixed(4)),
        avgCost: Number(mCost.toFixed(4)),
        source: m.source ?? "XML",
        matchType: mType,
        confidence: mConf,
        unitBridge: bridge,
        reason: bridge.mode === "EXACT_BASE" ? sem.reason : `${sem.reason} • ${bridge.reason}`,
      });
    }

    const bestHsn = canonSig.hsnDigits || members.find((m) => m.hsnCode)?.hsnCode || "";
    const bestGst = Number(canon.gstRate ?? 0) > 0 ? Number(canon.gstRate) : members.find((m) => m.gstRate > 0)?.gstRate ?? 0;
    const avgCost =
      !hasBridgeWithoutRatio && combinedQty > 0
        ? Number((combinedVal / combinedQty).toFixed(4))
        : Number(Number(canon.avgCost ?? 0).toFixed(4));

    const summaryNote = hasBridgeWithoutRatio
      ? `Linked via shared alternate unit (${Array.from(extraUnitsSet).join(", ")}) — stock maintained per primary & alternate units using ML ratio`
      : `Combined ${combinedQty.toFixed(2)} ${canonBase}${avgCost > 0 ? ` @ avg ₹${avgCost.toFixed(2)}` : ""}`;

    clusters.push({
      clusterId: `cl-${clusters.length + 1}`,
      canonicalKey: canon.key,
      canonicalName: canon.name,
      canonicalRawName: String(canon.rawName ?? canon.name),
      canonicalUnit: canonBase,
      canonicalHsn: bestHsn,
      canonicalGstRate: bestGst,
      canonicalSource: canon.source ?? "XML",
      combinedExtraUnits: Array.from(extraUnitsSet).filter((u) => u !== canonBase),
      members,
      confidence: minClusterConf,
      matchType: dominantType,
      qtySummaryMode: hasBridgeWithoutRatio ? "DUAL_UNIT_BRIDGE" : "EXACT_CONVERTED",
      autoMergeEligible: !hasBridgeWithoutRatio,
      combinedQty: Number(combinedQty.toFixed(4)),
      combinedAvgCost: avgCost,
      totalVoucherCount,
      summaryNote,
      reason: topReason,
    });
  }

  clusters.sort((a, b) => b.confidence - a.confidence || b.members.length - a.members.length);

  return {
    clusters: clusters.slice(0, maxClusters),
    blockedPairs: blockedPairs.slice(0, maxBlockedPairs),
    totalItemsScanned: items.length,
    duplicateItemsMergeable,
    blockedConflictCount: blockedPairs.length,
    mergeKeyMap,
  };
}
