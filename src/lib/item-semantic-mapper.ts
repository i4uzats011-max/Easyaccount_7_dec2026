import { normalizeSearchText, scoreFuzzyMatch } from "./fuzzy-match";
import { areUnitsCompatible, normalizeUnitSymbol, stripSpecialCharsClean } from "./unit-conversion";
import { stripIrrelevantSerialPrefix } from "./item-spelling-normalizer";

function resolveOllamaEndpoint(): { baseUrl: string; model: string } {
  return {
    baseUrl: (process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").trim().replace(/\/+$/, ""),
    model: (process.env.OLLAMA_MODEL || "gemma4:e4b").trim(),
  };
}

export interface MasterCatalogCandidate {
  id: string;
  name: string;
  tally_original_name?: string;
  sku?: string;
  hsn_code?: string;
  unit?: string;
  extra_units?: string | null;
  gst_rate?: string | number;
}

export interface SupplierItemAliasEntry {
  supplierPattern?: string;
  rawName: string;
  masterItemId: string;
  masterItemName: string;
  updatedAt?: string;
}

export interface SemanticItemMappingResult {
  rawItemName: string;
  strippedBaseName: string;
  hsnCode: string;
  unit: string;
  matchedMasterItemId: string | null;
  matchedMasterItemName: string;
  matchedTallyOriginalName?: string;
  matchedMasterUnit: string;
  matchedMasterHsn: string;
  confidence: number; // 0..100
  method: "EXACT" | "ALIAS_MEMORY" | "CODE_STRIPPED" | "SEMANTIC_FUZZY" | "AI_OLLAMA" | "NEW_ITEM";
  reviewStatus: "AUTO_LOCKED" | "NEEDS_VERIFY" | "CREATE_NEW";
  reason: string;
  alternatives: Array<{ id: string; name: string; unit: string; hsn: string; score: number; unitCompatible?: boolean }>;
}

const QUALIFIER_NOISE_TOKENS = new Set([
  "for", "of", "and", "with", "the", "use", "to", "in", "on", "by", "from", "as",
  "personal", "industrial", "unbranded", "generic", "new", "grade", "item", "items",
  "goods", "general", "purpose", "india", "china", "import", "imported", "assorted",
  "misc", "standard", "original", "pcs", "nos", "qty", "quantity", "doz", "kgs",
  "kg", "gm", "gms", "unit", "pieces",
]);

function parseExtraUnitsSafe(raw?: string | null): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((u) => String(u ?? "").replace(/[\u0000-\u001F\u007F]+/g, "").trim().toUpperCase())
      .filter((u) => Boolean(u) && !/NOT APPLICABLE/i.test(u));
  } catch {
    return [];
  }
}

function checkCandidateUnitCompat(
  itemUnit: string,
  cand: MasterCatalogCandidate
): { compatible: boolean; baseUnit: string; extraUnits: string[] } {
  const reqUnit = (itemUnit || "").trim().toUpperCase();
  const baseUnit = (cand.unit || "").trim().toUpperCase();
  const extraUnits = parseExtraUnitsSafe(cand.extra_units);
  if (!reqUnit || !baseUnit) return { compatible: true, baseUnit, extraUnits };
  const compat = areUnitsCompatible(reqUnit, baseUnit, extraUnits);
  return { compatible: compat.compatible, baseUnit, extraUnits };
}

function extractModelNumbers(raw: string): string[] {
  const cleaned = stripSpecialCharsClean(raw || "")
    .replace(/\bR[\s\-]?\d{6,10}\b/gi, " ");
  return Array.from(new Set(cleaned.match(/\b\d{2,6}\b/g) || []));
}

const COMMON_TRADE_SYNONYMS: Array<[RegExp, string]> = [
  [/\bbaering\b/gi, "bearing"],
  [/\breferigerator\b/gi, "refrigerator"],
  [/\bcapcitor\b/gi, "capacitor"],
  [/\bdoide\b/gi, "diode"],
  [/\bconvertor\b/gi, "converter"],
  [/\bmotocycle(s)?\b/gi, "motorcycle"],
  [/\bassy\b/gi, "assembly"],
  [/\bprt\b/gi, "part"],
  [/\bprts\b/gi, "parts"],
  [/\bacc\b/gi, "accessories"],
  [/\bpatafs\b/gi, "parts"],
  [/\bmtr\b/gi, "motor"],
  [/\bspk\b/gi, "speaker"],
  [/\bpcs\b/gi, "pieces"],
  [/\bqty\b/gi, "quantity"],
  [/\brefri\b/gi, "refrigerator"],
  [/\bun[\s\-]*branded\b/gi, ""],
  [/\bfor industrial use\b/gi, ""],
  [/\bset of \d+ piece\b/gi, ""],
];

/**
 * Strips supplier model codes (`-1234`, `#A12`, `R-41138258`), BIS R-numbers,
 * underscores, and spelling noise while preserving core item nouns & meaning.
 */
export function normalizeItemForSemanticMatch(raw: string): {
  cleaned: string;
  strippedBase: string;
  tokens: string[];
  hadCodeSuffix: boolean;
} {
  const cleaned = stripSpecialCharsClean(raw || "");
  // Strip ONLY irrelevant row serial prefixes ("Sr.No 1:", "SL# 04 -", "1.", "02)") and BIS R-codes,
  // while preserving genuine model/size/grade/capacity/dimension numbers (e.g. "42 INCH TV", "100 ML BOTTLE",
  // "5 KG RICE", "12 VOLT BATTERY", "CABLE 2.5MM", "PIPE 12X18", "SS 304", "Model 100").
  const preserveSpecRe = /\b(?:model|size|grade|ss|type|volt|amp|watt|mm|cm|mtr|inch|kg|gm|ml|ltr|pack|set|box|pcs)\s*\d+|\d+(?:\.\d+)?\s*(?:mm|cm|m|mtr|inch|in|ft|kg|g|gm|ml|l|ltr|w|watt|v|volt|a|amp|hz|mah|gsm|ply|gb|tb|x\d+)/i;
  const { cleaned: deSerialized } = stripIrrelevantSerialPrefix(cleaned);
  let base = (deSerialized || cleaned)
    .replace(/\bR[\s\-]?\d{6,10}\b/gi, " ")
    .replace(/\([^)]*\)/g, " ");
  if (!preserveSpecRe.test(base)) {
    base = base.replace(/[\s\-_\/#]+(?:\d{2,8}|[A-Z]{1,3}\d{2,6}|\d{1,4}[A-Z]{1,3})$/i, " ");
  }

  for (const [rx, rep] of COMMON_TRADE_SYNONYMS) {
    base = base.replace(rx, rep);
  }
  base = normalizeSearchText(base);
  const hadCodeSuffix = base !== normalizeSearchText(cleaned);
  const tokens = base.split(" ").filter((t) => t.length >= 2 && !/^\d+$/.test(t));
  return { cleaned, strippedBase: base, tokens, hadCodeSuffix };
}

function levenshteinSim(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > Math.max(3, Math.floor(Math.max(la, lb) * 0.45))) return 0;
  const prev = new Array<number>(lb + 1);
  const curr = new Array<number>(lb + 1);
  for (let j = 0; j <= lb; j++) prev[j] = j;
  for (let i = 1; i <= la; i++) {
    curr[0] = i;
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= lb; j++) prev[j] = curr[j];
  }
  return 1 - prev[lb] / Math.max(la, lb);
}

/**
 * Word-order-invariant + spelling-tolerant token similarity (0..1).
 * Treats "Color Paper" == "Paper Color" (1.0) and handles minor typos like "Colur Paper" vs "Paper Color".
 */
function semanticTokenSimilarity(
  qTokens: string[],
  cTokens: string[]
): {
  exactBag: boolean;
  sim: number;
  matchedCount: number;
  qUnmatched: string[];
  cUnmatched: string[];
  hasModifierConflict: boolean;
  hasExtraNoiseOnly: boolean;
} {
  if (qTokens.length === 0 || cTokens.length === 0) {
    return {
      exactBag: false,
      sim: 0,
      matchedCount: 0,
      qUnmatched: [],
      cUnmatched: [],
      hasModifierConflict: false,
      hasExtraNoiseOnly: false,
    };
  }
  const qSorted = [...qTokens].sort();
  const cSorted = [...cTokens].sort();
  if (qSorted.join(" ") === cSorted.join(" ")) {
    return {
      exactBag: true,
      sim: 1,
      matchedCount: qTokens.length,
      qUnmatched: [],
      cUnmatched: [],
      hasModifierConflict: false,
      hasExtraNoiseOnly: false,
    };
  }
  let totalSim = 0;
  let matchedCount = 0;
  const usedQ = new Set<number>();
  const usedC = new Set<number>();
  for (let i = 0; i < qTokens.length; i++) {
    const qt = qTokens[i];
    let bestS = 0;
    let bestJ = -1;
    for (let j = 0; j < cTokens.length; j++) {
      if (usedC.has(j)) continue;
      const s = qt === cTokens[j] ? 1 : levenshteinSim(qt, cTokens[j]);
      if (s > bestS) {
        bestS = s;
        bestJ = j;
      }
    }
    if (bestS >= 0.72 && bestJ >= 0) {
      usedQ.add(i);
      usedC.add(bestJ);
      totalSim += bestS;
      matchedCount += 1;
    }
  }
  const rawQUnmatched = qTokens.filter((_, i) => !usedQ.has(i));
  const rawCUnmatched = cTokens.filter((_, j) => !usedC.has(j));
  const qUnmatched = rawQUnmatched.filter((t) => !QUALIFIER_NOISE_TOKENS.has(t));
  const cUnmatched = rawCUnmatched.filter((t) => !QUALIFIER_NOISE_TOKENS.has(t));
  // Different distinguishing product words on both sides (e.g., CHEST vs LEVER, SIDE vs BLOCK, MEDIA/CONVERTER vs HDMI/CAPTURE)
  const hasModifierConflict = qUnmatched.length > 0 && cUnmatched.length > 0;
  const hasExtraNoiseOnly =
    qUnmatched.length === 0 &&
    cUnmatched.length === 0 &&
    (rawQUnmatched.length > 0 || rawCUnmatched.length > 0);
  return {
    exactBag: false,
    sim: totalSim / Math.max(qTokens.length, cTokens.length),
    matchedCount,
    qUnmatched,
    cUnmatched,
    hasModifierConflict,
    hasExtraNoiseOnly,
  };
}

function parseGstPctOpt(raw: string | number | undefined | null): number | null {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  const n = Number(String(raw).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n >= 0 && n <= 40 ? n : null;
}

function checkModelNumberConflict(rawQ: string, rawC: string): boolean {
  const qNums = extractModelNumbers(rawQ);
  const cNums = extractModelNumbers(rawC);
  if (qNums.length === 0 || cNums.length === 0) return false;
  return qNums.join("|") !== cNums.join("|");
}

function deterministicCandidateScore(
  rawName: string,
  boeHsn: string,
  itemUnit: string,
  itemGstRate: number | null,
  cand: MasterCatalogCandidate
): {
  score: number;
  method: SemanticItemMappingResult["method"];
  reason: string;
  unitCompatible: boolean;
  hasModifierConflict: boolean;
} {
  const qNorm = normalizeSearchText(stripSpecialCharsClean(rawName));
  const cNorm = normalizeSearchText(stripSpecialCharsClean(cand.name));
  const cOrigNorm = normalizeSearchText(stripSpecialCharsClean(cand.tally_original_name || ""));
  if (!qNorm || !cNorm) {
    return { score: 0, method: "NEW_ITEM", reason: "Empty item name", unitCompatible: true, hasModifierConflict: false };
  }

  const unitCompat = checkCandidateUnitCompat(itemUnit, cand);
  const cleanHsnQ = (boeHsn || "").replace(/\D/g, "");
  const cleanHsnC = (cand.hsn_code || "").replace(/\D/g, "");
  const hasBothHsn = cleanHsnQ.length >= 4 && cleanHsnC.length >= 4;
  const sameHsn8 = cleanHsnQ.length >= 6 && cleanHsnC === cleanHsnQ;
  const sameHsn4 = hasBothHsn && cleanHsnC.slice(0, 4) === cleanHsnQ.slice(0, 4);
  const hsnMismatch = hasBothHsn && !sameHsn4;

  const cGstRate = parseGstPctOpt(cand.gst_rate);
  const hasBothGst = itemGstRate !== null && cGstRate !== null;
  const sameGstRate = hasBothGst && Math.abs(itemGstRate! - cGstRate!) <= 0.1;
  const gstMismatch = hasBothGst && !sameGstRate;

  const exactUnit =
    Boolean(itemUnit && cand.unit) &&
    normalizeUnitSymbol(itemUnit) === normalizeUnitSymbol(cand.unit || "");

  // Priority Gate 1: Exact name — STILL requires compatible unit so Unit Locked never fails!
  if (qNorm === cNorm || (cOrigNorm && qNorm === cOrigNorm)) {
    if (!unitCompat.compatible) {
      return {
        score: 55,
        method: "NEW_ITEM",
        unitCompatible: false,
        hasModifierConflict: false,
        reason: `Same name "${cand.name}" exists, but unit is locked to ${unitCompat.baseUnit}${unitCompat.extraUnits.length ? ` (alt: ${unitCompat.extraUnits.join("/")})` : ""} (bill is ${itemUnit}) — keep as new item or add ${itemUnit} alt unit first`,
      };
    }
    const score = gstMismatch ? 84 : hsnMismatch ? 88 : 100;
    const tag = sameHsn4 && sameGstRate ? ` (HSN ${cleanHsnQ.slice(0, 4)} + ${itemGstRate}% GST exact)` : gstMismatch ? ` (GST differs: bill ${itemGstRate}% vs DB ${cGstRate}%)` : "";
    return { score, method: "EXACT", reason: `Exact match with Master Stock Item${tag}`, unitCompatible: true, hasModifierConflict: false };
  }

  const qSem = normalizeItemForSemanticMatch(rawName);
  const cSem = normalizeItemForSemanticMatch(cand.name);
  const bag = semanticTokenSimilarity(qSem.tokens, cSem.tokens);
  const numConflict = checkModelNumberConflict(rawName, cand.name);
  const modifierConflict = bag.hasModifierConflict || numConflict;

  // Hard Unit Lock Guard: never auto-match an incompatible locked-unit master item
  if (!unitCompat.compatible) {
    const rawPct = Math.min(50, Math.round(bag.sim * 50));
    return {
      score: rawPct,
      method: "NEW_ITEM",
      unitCompatible: false,
      hasModifierConflict: modifierConflict,
      reason: `Unit mismatch (bill ${itemUnit} vs master ${unitCompat.baseUnit}) — do not auto-link`,
    };
  }

  // Hard Different-Product Guard: never merge distinct items sharing generic words/HSN (e.g. CHEST GUARD vs LEVER GUARD, SIDE MIRROR vs MIRROR BLOCK)
  if (modifierConflict) {
    const conflictNote = numConflict
      ? "Different model/numeric spec"
      : `Different product words ("${bag.qUnmatched.slice(0, 2).join("/")}" vs "${bag.cUnmatched.slice(0, 2).join("/")}")`;
    const capped = Math.min(52, Math.round(bag.sim * 58));
    return {
      score: capped,
      method: "NEW_ITEM",
      unitCompatible: true,
      hasModifierConflict: true,
      reason: `${conflictNote} — treat as new item`,
    };
  }

  // Priority Gate 2: HSN + GST Rate FIRST, then word-order-invariant / spelling-tolerant Name meaning (zero modifier conflicts!)
  if (sameHsn4 && sameGstRate && (bag.exactBag || (bag.sim >= 0.72 && !bag.hasExtraNoiseOnly) || (bag.hasExtraNoiseOnly && bag.matchedCount >= 2))) {
    const baseScore = bag.exactBag ? 95 : bag.hasExtraNoiseOnly ? 80 : Math.round(86 + bag.sim * 10);
    const score = Math.min(bag.hasExtraNoiseOnly ? 86 : 98, baseScore + (sameHsn8 ? 2 : 0) + (exactUnit ? 1 : 0));
    return {
      score,
      method: bag.exactBag ? "CODE_STRIPPED" : "SEMANTIC_FUZZY",
      unitCompatible: true,
      hasModifierConflict: false,
      reason: `Matched HSN ${cleanHsnQ.slice(0, 4)} + GST ${itemGstRate}% FIRST, then ${bag.exactBag ? "word-order-invariant" : "semantic/typo"} name "${cand.name}" (${Math.round(bag.sim * 100)}%) — reuse existing`,
    };
  }

  if (qSem.strippedBase && qSem.strippedBase === cSem.strippedBase) {
    const hsnBonus = sameHsn8 ? 4 : sameHsn4 ? 2 : 0;
    let score = Math.min(98, 92 + hsnBonus + (sameGstRate ? 2 : 0) + (exactUnit ? 1 : 0));
    if (gstMismatch) score = Math.min(score, 82);
    const why = qSem.hadCodeSuffix
      ? `Stripped model/suffix code -> matches Master "${cand.name}"${sameHsn4 ? ` (+HSN ${cleanHsnQ.slice(0, 4)})` : ""}`
      : `Canonicalized trade spelling -> matches Master "${cand.name}"`;
    return { score, method: "CODE_STRIPPED", reason: why, unitCompatible: true, hasModifierConflict: false };
  }

  // Word-order-invariant exact bag even if HSN/GST was missing on bill
  if (bag.exactBag && !gstMismatch && !hsnMismatch) {
    return {
      score: 91 + (exactUnit ? 1 : 0),
      method: "CODE_STRIPPED",
      unitCompatible: true,
      hasModifierConflict: false,
      reason: `Same item words (order-independent, e.g. reordered words) -> matches Master "${cand.name}"`,
    };
  }

  // Score base semantic tokens via fuzzy engine + spelling-tolerant token bag (subset-only / no conflict)
  const rawFuzzy = scoreFuzzyMatch(qSem.strippedBase || qNorm, [cSem.strippedBase || cNorm, cand.name, cand.sku]);
  let pct = Math.max(Math.min(82, Math.round((rawFuzzy / 1040) * 82)), Math.round(bag.sim * 84));

  // Only add HSN/GST bonuses when name meaning itself is genuinely close (prevents weak HSN-only false positives!)
  if (bag.sim >= 0.65 || rawFuzzy >= 620) {
    if (sameHsn8 && sameGstRate) pct = Math.min(89, pct + 10);
    else if (sameHsn4 && sameGstRate) pct = Math.min(87, pct + 8);
    else if (sameHsn8) pct = Math.min(85, pct + 5);
    else if (sameHsn4) pct = Math.min(83, pct + 3);
    if (exactUnit) pct = Math.min(89, pct + 2);
  }
  if (gstMismatch) pct = Math.min(pct, 76); // Never auto-lock if GST rate conflicts!
  if (hsnMismatch) pct = Math.min(pct, 78); // Never auto-lock if 4-digit HSN conflicts!

  const method: SemanticItemMappingResult["method"] =
    pct >= 70 ? "SEMANTIC_FUZZY" : "NEW_ITEM";
  const reason =
    pct >= 70
      ? `${sameHsn4 ? `HSN ${cleanHsnQ.slice(0, 4)}` : "Name"}${sameGstRate ? ` + GST ${itemGstRate}%` : ""} + semantic match (${pct}%)${gstMismatch ? ` [GST differs: ${itemGstRate}% vs ${cGstRate}%]` : ""}`
      : "No close existing item found";

  return { score: pct, method, reason, unitCompatible: true, hasModifierConflict: false };
}

async function runOllamaSemanticDisambiguation(
  ambiguousItems: Array<{
    index: number;
    rawItemName: string;
    hsnCode: string;
    unit: string;
    candidates: Array<{ id: string; name: string; hsn: string; unit: string; score: number }>;
  }>
): Promise<Map<number, { masterItemId: string; confidence: number; reason: string }>> {
  const resultMap = new Map<number, { masterItemId: string; confidence: number; reason: string }>();
  if (ambiguousItems.length === 0) return resultMap;

  const { baseUrl, model } = resolveOllamaEndpoint();
  const prompt = [
    "You are an Indian Import Accounting Stock-Item Semantic Mapper.",
    "For each imported supplier PDF line below, decide whether it refers to EXACTLY THE SAME product as ONE of its candidate Master Stock Items (handling spelling typos like PATAFS->PARTS, BAERING->BEARING, model suffixes like '-1234', abbreviations like SPK/ASSY/PRT), OR null if it is a different product.",
    "STRICT RULES:",
    "1. NEVER match items with different distinguishing nouns/modifiers (e.g. CHEST GUARD != LEVER GUARD, SIDE MIRROR != MIRROR BLOCK, FRONT != REAR, 1M != 2M, MEDIA CONVERTER != HDMI VIDEO CAPTURE).",
    "2. NEVER match items with incompatible units (e.g. KGS != PCS).",
    "3. Whenever unsure, return masterItemId: null.",
    "Return ONLY strict JSON array: [{\"index\":0,\"masterItemId\":\"...or null\",\"confidence\":88,\"reason\":\"short explanation\"}].",
    JSON.stringify(ambiguousItems),
  ].join("\n");

  try {
    const res = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: prompt }],
        stream: false,
        think: false,
        options: { temperature: 0.1, num_predict: 350, num_ctx: 2048 },
      }),
      signal: AbortSignal.timeout(7500),
    });
    if (!res.ok) return resultMap;
    const json = (await res.json()) as { message?: { content?: string } };
    const text = (json.message?.content || "").replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
    const arrMatch = text.match(/\[[\s\S]*\]/);
    if (!arrMatch) return resultMap;
    const parsed = JSON.parse(arrMatch[0]) as Array<{
      index: number;
      masterItemId: string | null;
      confidence?: number;
      reason?: string;
    }>;
    if (!Array.isArray(parsed)) return resultMap;
    for (const row of parsed) {
      if (typeof row?.index === "number" && row.masterItemId) {
        resultMap.set(row.index, {
          masterItemId: row.masterItemId,
          confidence: Math.min(89, Math.max(74, Number(row.confidence) || 82)),
          reason: row.reason || `AI Semantic Match (${model})`,
        });
      }
    }
  } catch {
    // Graceful no-op when Ollama is offline in dev/CI
  }
  return resultMap;
}

export async function matchContainerItemsToCatalog(params: {
  items: Array<{ itemName: string; hsnCode?: string; unit?: string; altUnit?: string; gstRate?: number | string }>;
  catalog: MasterCatalogCandidate[];
  savedAliases?: SupplierItemAliasEntry[];
  supplierName?: string;
  enableOllamaAssist?: boolean;
}): Promise<SemanticItemMappingResult[]> {
  const { items, catalog, savedAliases = [], supplierName = "", enableOllamaAssist = true } = params;
  const supNorm = normalizeSearchText(supplierName);

  const initialResults: SemanticItemMappingResult[] = [];
  const ollamaQueue: Array<{
    index: number;
    rawItemName: string;
    hsnCode: string;
    unit: string;
    candidates: Array<{ id: string; name: string; hsn: string; unit: string; score: number }>;
  }> = [];

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const rawName = (it.itemName || "").trim();
    const boeHsn = (it.hsnCode || "").trim();
    const unit = (it.unit || "PCS").trim().toUpperCase();
    const itemGstRate = parseGstPctOpt(it.gstRate);
    const sem = normalizeItemForSemanticMatch(rawName);
    const rawNorm = normalizeSearchText(rawName);

    // 1. Check saved alias memory first (ONLY if unit is compatible with locked Master item!)
    const aliasHit = savedAliases.find((a) => {
      const sameRaw = normalizeSearchText(a.rawName) === rawNorm;
      if (!sameRaw) return false;
      if (!a.supplierPattern) return true;
      return supNorm.includes(normalizeSearchText(a.supplierPattern));
    });
    if (aliasHit) {
      const masterObj = catalog.find((c) => c.id === aliasHit.masterItemId || c.name === aliasHit.masterItemName);
      if (masterObj && checkCandidateUnitCompat(unit, masterObj).compatible) {
        initialResults.push({
          rawItemName: rawName,
          strippedBaseName: sem.strippedBase,
          hsnCode: boeHsn,
          unit,
          matchedMasterItemId: masterObj.id,
          matchedMasterItemName: masterObj.name,
          matchedTallyOriginalName: masterObj.tally_original_name || masterObj.name,
          matchedMasterUnit: masterObj.unit || unit,
          matchedMasterHsn: masterObj.hsn_code || boeHsn,
          confidence: 100,
          method: "ALIAS_MEMORY",
          reviewStatus: "AUTO_LOCKED",
          reason: `Remembered your previous mapping -> "${masterObj.name}"`,
          alternatives: [],
        });
        continue;
      }
    }

    // 2. Score against catalog items — HSN + GST Rate prioritized FIRST, unit compatibility + distinct-product guard strictly enforced
    const qHsnDigits = boeHsn.replace(/\D/g, "");
    const hsnGstPool =
      qHsnDigits.length >= 4
        ? catalog.filter((cand) => {
            const ch = (cand.hsn_code || "").replace(/\D/g, "");
            if (ch.length < 4 || ch.slice(0, 4) !== qHsnDigits.slice(0, 4)) return false;
            const cg = parseGstPctOpt(cand.gst_rate);
            return itemGstRate === null || cg === null || Math.abs(cg - itemGstRate) <= 0.1;
          })
        : [];
    const poolToScore = hsnGstPool.length > 0 ? hsnGstPool : catalog;
    const scorePool = (pool: MasterCatalogCandidate[]) =>
      pool
        .map((cand) => ({ cand, ...deterministicCandidateScore(rawName, boeHsn, unit, itemGstRate, cand) }))
        .filter((x) => x.score >= 35)
        .sort((a, b) => b.score - a.score)
        .slice(0, 5);
    let scored = scorePool(poolToScore);
    if ((scored.length === 0 || (scored[0]?.score || 0) < 70) && poolToScore !== catalog) {
      scored = scorePool(catalog);
    }

    const bestCompatible = scored.find((s) => s.unitCompatible && !s.hasModifierConflict && s.score >= 70) || null;
    const bestAny = scored[0] || null;
    const alts = scored.slice(0, 3).map((s) => ({
      id: s.cand.id,
      name: s.cand.name,
      unit: s.cand.unit || "PCS",
      hsn: s.cand.hsn_code || "",
      score: s.score,
      unitCompatible: s.unitCompatible,
    }));
    const safeAiCands = scored
      .filter((s) => s.unitCompatible && !s.hasModifierConflict)
      .slice(0, 3)
      .map((s) => ({
        id: s.cand.id,
        name: s.cand.name,
        hsn: s.cand.hsn_code || "",
        unit: s.cand.unit || "PCS",
        score: s.score,
      }));

    if (bestCompatible) {
      initialResults.push({
        rawItemName: rawName,
        strippedBaseName: sem.strippedBase,
        hsnCode: boeHsn,
        unit,
        matchedMasterItemId: bestCompatible.cand.id,
        matchedMasterItemName: bestCompatible.cand.name,
        matchedTallyOriginalName: bestCompatible.cand.tally_original_name || bestCompatible.cand.name,
        matchedMasterUnit: bestCompatible.cand.unit || unit,
        matchedMasterHsn: bestCompatible.cand.hsn_code || boeHsn,
        confidence: bestCompatible.score,
        method: bestCompatible.method,
        reviewStatus: bestCompatible.score >= 90 ? "AUTO_LOCKED" : "NEEDS_VERIFY",
        reason: bestCompatible.reason,
        alternatives: alts,
      });
      if (bestCompatible.score < 85 && safeAiCands.length > 0) {
        ollamaQueue.push({
          index: i,
          rawItemName: rawName,
          hsnCode: boeHsn,
          unit,
          candidates: safeAiCands,
        });
      }
    } else {
      initialResults.push({
        rawItemName: rawName,
        strippedBaseName: sem.strippedBase,
        hsnCode: boeHsn,
        unit,
        matchedMasterItemId: null,
        matchedMasterItemName: stripSpecialCharsClean(rawName) || rawName.trim(),
        matchedTallyOriginalName: rawName,
        matchedMasterUnit: unit,
        matchedMasterHsn: boeHsn,
        confidence: bestAny?.score || 0,
        method: "NEW_ITEM",
        reviewStatus: "CREATE_NEW",
        reason: bestAny
          ? bestAny.unitCompatible === false
            ? bestAny.reason
            : bestAny.hasModifierConflict
              ? `${bestAny.reason} (closest: "${bestAny.cand.name}")`
              : `Weak match only (${bestAny.cand.name} ${bestAny.score}%) — treat as new item or pick manually`
          : "New item (no close match in Master)",
        alternatives: alts,
      });
      if (safeAiCands.length > 0) {
        ollamaQueue.push({
          index: i,
          rawItemName: rawName,
          hsnCode: boeHsn,
          unit,
          candidates: safeAiCands,
        });
      }
    }
  }

  // 3. Optional fast Ollama semantic assist ONLY for ambiguous, unit-compatible, non-conflicting candidates
  if (enableOllamaAssist && ollamaQueue.length > 0) {
    const aiHits = await runOllamaSemanticDisambiguation(ollamaQueue.slice(0, 12));
    for (const [idx, hit] of aiHits.entries()) {
      const target = initialResults[idx];
      const masterObj = catalog.find((c) => c.id === hit.masterItemId);
      if (!target || !masterObj) continue;
      // Post-validate AI result against BOTH hard Unit Lock and distinct-product modifier conflict guards
      if (!checkCandidateUnitCompat(target.unit, masterObj).compatible) continue;
      const qSem = normalizeItemForSemanticMatch(target.rawItemName);
      const cSem = normalizeItemForSemanticMatch(masterObj.name);
      const bag = semanticTokenSimilarity(qSem.tokens, cSem.tokens);
      if (bag.hasModifierConflict || checkModelNumberConflict(target.rawItemName, masterObj.name)) continue;

      target.matchedMasterItemId = masterObj.id;
      target.matchedMasterItemName = masterObj.name;
      target.matchedTallyOriginalName = masterObj.tally_original_name || masterObj.name;
      target.matchedMasterUnit = masterObj.unit || target.unit;
      target.matchedMasterHsn = masterObj.hsn_code || target.hsnCode;
      target.confidence = Math.max(target.confidence, hit.confidence);
      target.method = "AI_OLLAMA";
      target.reviewStatus = "NEEDS_VERIFY";
      target.reason = `AI Semantic Meaning: ${hit.reason}`;
    }
  }

  return initialResults;
}
