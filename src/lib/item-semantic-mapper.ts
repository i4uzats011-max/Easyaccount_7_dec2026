import { normalizeSearchText, scoreFuzzyMatch } from "./fuzzy-match";
import { normalizeUnitSymbol, stripSpecialCharsClean } from "./unit-conversion";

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
  alternatives: Array<{ id: string; name: string; unit: string; hsn: string; score: number }>;
}

const COMMON_TRADE_SYNONYMS: Array<[RegExp, string]> = [
  [/\bbaering\b/gi, "bearing"],
  [/\breferigerator\b/gi, "refrigerator"],
  [/\bcapcitor\b/gi, "capacitor"],
  [/\bdoide\b/gi, "diode"],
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
  let base = cleaned
    .replace(/\bR[\s\-]?\d{6,10}\b/gi, " ")
    .replace(/[\s\-_\/#]+(?:\d{2,8}|[A-Z]{1,3}\d{2,6}|\d{1,4}[A-Z]{1,3})$/i, " ")
    .replace(/^\s*\d{1,4}[\s.\-_]+/, " ")
    .replace(/\([^)]*\)/g, " ");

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
function semanticTokenSimilarity(qTokens: string[], cTokens: string[]): { exactBag: boolean; sim: number } {
  if (qTokens.length === 0 || cTokens.length === 0) return { exactBag: false, sim: 0 };
  const qSorted = [...qTokens].sort();
  const cSorted = [...cTokens].sort();
  if (qSorted.join(" ") === cSorted.join(" ")) return { exactBag: true, sim: 1 };
  let totalSim = 0;
  const used = new Set<number>();
  for (const qt of qTokens) {
    let bestS = 0;
    let bestJ = -1;
    for (let j = 0; j < cTokens.length; j++) {
      if (used.has(j)) continue;
      const s = qt === cTokens[j] ? 1 : levenshteinSim(qt, cTokens[j]);
      if (s > bestS) {
        bestS = s;
        bestJ = j;
      }
    }
    if (bestS >= 0.72 && bestJ >= 0) {
      used.add(bestJ);
      totalSim += bestS;
    }
  }
  return { exactBag: false, sim: totalSim / Math.max(qTokens.length, cTokens.length) };
}

function parseGstPctOpt(raw: string | number | undefined | null): number | null {
  if (raw === undefined || raw === null || String(raw).trim() === "") return null;
  const n = Number(String(raw).replace(/[^0-9.]/g, ""));
  return Number.isFinite(n) && n >= 0 && n <= 40 ? n : null;
}

function deterministicCandidateScore(
  rawName: string,
  boeHsn: string,
  itemUnit: string,
  itemGstRate: number | null,
  cand: MasterCatalogCandidate
): { score: number; method: SemanticItemMappingResult["method"]; reason: string } {
  const qNorm = normalizeSearchText(stripSpecialCharsClean(rawName));
  const cNorm = normalizeSearchText(stripSpecialCharsClean(cand.name));
  const cOrigNorm = normalizeSearchText(stripSpecialCharsClean(cand.tally_original_name || ""));
  if (!qNorm || !cNorm) return { score: 0, method: "NEW_ITEM", reason: "Empty item name" };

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

  const sameUnit =
    Boolean(itemUnit && cand.unit) &&
    normalizeUnitSymbol(itemUnit) === normalizeUnitSymbol(cand.unit || "");

  // Priority Gate 1: Exact name (guard auto-lock if GST/HSN explicitly disagree)
  if (qNorm === cNorm || (cOrigNorm && qNorm === cOrigNorm)) {
    const score = gstMismatch ? 84 : hsnMismatch ? 88 : 100;
    const tag = sameHsn4 && sameGstRate ? ` (HSN ${cleanHsnQ.slice(0, 4)} + ${itemGstRate}% GST exact)` : gstMismatch ? ` (GST differs: bill ${itemGstRate}% vs DB ${cGstRate}%)` : "";
    return { score, method: "EXACT", reason: `Exact match with Master Stock Item${tag}` };
  }

  const qSem = normalizeItemForSemanticMatch(rawName);
  const cSem = normalizeItemForSemanticMatch(cand.name);
  const bag = semanticTokenSimilarity(qSem.tokens, cSem.tokens);

  // Priority Gate 2: HSN + GST Rate FIRST, then word-order-invariant / spelling-tolerant Name meaning
  // e.g. "Color Paper" == "Paper Color" with same HSN & GST Rate -> REUSE existing item (no duplicate!)
  if (sameHsn4 && sameGstRate && (bag.exactBag || bag.sim >= 0.72)) {
    const score = Math.min(98, (bag.exactBag ? 95 : Math.round(86 + bag.sim * 10)) + (sameHsn8 ? 2 : 0) + (sameUnit ? 1 : 0));
    return {
      score,
      method: bag.exactBag ? "CODE_STRIPPED" : "SEMANTIC_FUZZY",
      reason: `Matched HSN ${cleanHsnQ.slice(0, 4)} + GST ${itemGstRate}% FIRST, then ${bag.exactBag ? "word-order-invariant" : "semantic/typo"} name "${cand.name}" (${Math.round(bag.sim * 100)}%) — reuse existing`,
    };
  }

  if (qSem.strippedBase && qSem.strippedBase === cSem.strippedBase) {
    const hsnBonus = sameHsn8 ? 4 : sameHsn4 ? 2 : 0;
    let score = Math.min(98, 92 + hsnBonus + (sameGstRate ? 2 : 0) + (sameUnit ? 1 : 0));
    if (gstMismatch) score = Math.min(score, 82);
    const why = qSem.hadCodeSuffix
      ? `Stripped model/suffix code -> matches Master "${cand.name}"${sameHsn4 ? ` (+HSN ${cleanHsnQ.slice(0, 4)})` : ""}`
      : `Canonicalized trade spelling -> matches Master "${cand.name}"`;
    return { score, method: "CODE_STRIPPED", reason: why };
  }

  // Word-order-invariant exact bag even if HSN/GST was missing on bill
  if (bag.exactBag && !gstMismatch && !hsnMismatch) {
    return {
      score: 91 + (sameUnit ? 1 : 0),
      method: "CODE_STRIPPED",
      reason: `Same item words (order-independent, e.g. reordered words) -> matches Master "${cand.name}"`,
    };
  }

  // Score base semantic tokens via fuzzy engine + spelling-tolerant token bag
  const rawFuzzy = scoreFuzzyMatch(qSem.strippedBase || qNorm, [cSem.strippedBase || cNorm, cand.name, cand.sku]);
  let pct = Math.max(Math.min(86, Math.round((rawFuzzy / 1040) * 86)), Math.round(bag.sim * 86));

  if (sameHsn8 && sameGstRate && pct >= 42) pct = Math.min(95, pct + 14);
  else if (sameHsn4 && sameGstRate && pct >= 42) pct = Math.min(92, pct + 11);
  else if (sameHsn8 && pct >= 45) pct = Math.min(91, pct + 8);
  else if (sameHsn4 && pct >= 45) pct = Math.min(89, pct + 5);
  if (sameUnit && pct >= 45) pct = Math.min(95, pct + 2);
  if (gstMismatch) pct = Math.min(pct, 76); // Never auto-lock if GST rate conflicts!
  if (hsnMismatch) pct = Math.min(pct, 80); // Never auto-lock if 4-digit HSN conflicts!

  const method: SemanticItemMappingResult["method"] =
    pct >= 65 ? "SEMANTIC_FUZZY" : "NEW_ITEM";
  const reason =
    pct >= 65
      ? `${sameHsn4 ? `HSN ${cleanHsnQ.slice(0, 4)}` : "Name"}${sameGstRate ? ` + GST ${itemGstRate}%` : ""} + semantic match (${pct}%)${gstMismatch ? ` [GST differs: ${itemGstRate}% vs ${cGstRate}%]` : ""}`
      : "No close existing item found";

  return { score: pct, method, reason };
}

async function runOllamaSemanticDisambiguation(
  ambiguousItems: Array<{
    index: number;
    rawItemName: string;
    hsnCode: string;
    candidates: Array<{ id: string; name: string; hsn: string; score: number }>;
  }>
): Promise<Map<number, { masterItemId: string; confidence: number; reason: string }>> {
  const resultMap = new Map<number, { masterItemId: string; confidence: number; reason: string }>();
  if (ambiguousItems.length === 0) return resultMap;

  const { baseUrl, model } = resolveOllamaEndpoint();
  const prompt = [
    "You are an Indian Import Accounting Stock-Item Semantic Mapper.",
    "For each imported supplier PDF line below, decide whether it refers to ONE of its candidate Master Stock Items (handling spelling typos like PATAFS->PARTS, BAERING->BEARING, model suffixes like '-1234', abbreviations like SPK/ASSY/PRT, and HSN meaning), OR null if it is a genuinely different new product.",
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
          confidence: Math.min(92, Math.max(74, Number(row.confidence) || 82)),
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
  items: Array<{ itemName: string; hsnCode?: string; unit?: string; gstRate?: number | string }>;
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
    candidates: Array<{ id: string; name: string; hsn: string; score: number }>;
  }> = [];

  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const rawName = (it.itemName || "").trim();
    const boeHsn = (it.hsnCode || "").trim();
    const unit = (it.unit || "PCS").trim();
    const itemGstRate = parseGstPctOpt(it.gstRate);
    const sem = normalizeItemForSemanticMatch(rawName);
    const rawNorm = normalizeSearchText(rawName);

    // 1. Check saved alias memory first (Supplier+Raw or Global Raw -> Master Item)
    const aliasHit = savedAliases.find((a) => {
      const sameRaw = normalizeSearchText(a.rawName) === rawNorm;
      if (!sameRaw) return false;
      if (!a.supplierPattern) return true;
      return supNorm.includes(normalizeSearchText(a.supplierPattern));
    });
    if (aliasHit) {
      const masterObj = catalog.find((c) => c.id === aliasHit.masterItemId || c.name === aliasHit.masterItemName);
      if (masterObj) {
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

    // 2. Score against catalog items — HSN + GST Rate prioritized FIRST, then word-order-invariant / typo semantic Name match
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

    const best = scored[0] || null;
    const alts = scored.slice(0, 3).map((s) => ({
      id: s.cand.id,
      name: s.cand.name,
      unit: s.cand.unit || "PCS",
      hsn: s.cand.hsn_code || "",
      score: s.score,
    }));

    if (best && best.score >= 70) {
      initialResults.push({
        rawItemName: rawName,
        strippedBaseName: sem.strippedBase,
        hsnCode: boeHsn,
        unit,
        matchedMasterItemId: best.cand.id,
        matchedMasterItemName: best.cand.name,
        matchedTallyOriginalName: best.cand.tally_original_name || best.cand.name,
        matchedMasterUnit: best.cand.unit || unit,
        matchedMasterHsn: best.cand.hsn_code || boeHsn,
        confidence: best.score,
        method: best.method,
        reviewStatus: best.score >= 90 ? "AUTO_LOCKED" : "NEEDS_VERIFY",
        reason: best.reason,
        alternatives: alts,
      });
      if (best.score < 85 && alts.length > 0) {
        ollamaQueue.push({
          index: i,
          rawItemName: rawName,
          hsnCode: boeHsn,
          candidates: alts.map((a) => ({ id: a.id, name: a.name, hsn: a.hsn, score: a.score })),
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
        confidence: best?.score || 0,
        method: "NEW_ITEM",
        reviewStatus: "CREATE_NEW",
        reason: best ? `Weak match only (${best.cand.name} ${best.score}%) — treat as new item or pick manually` : "New item (no close match in Master)",
        alternatives: alts,
      });
      if (alts.length > 0) {
        ollamaQueue.push({
          index: i,
          rawItemName: rawName,
          hsnCode: boeHsn,
          candidates: alts.map((a) => ({ id: a.id, name: a.name, hsn: a.hsn, score: a.score })),
        });
      }
    }
  }

  // 3. Optional fast Ollama semantic assist ONLY for ambiguous items
  if (enableOllamaAssist && ollamaQueue.length > 0) {
    const aiHits = await runOllamaSemanticDisambiguation(ollamaQueue.slice(0, 12));
    for (const [idx, hit] of aiHits.entries()) {
      const target = initialResults[idx];
      const masterObj = catalog.find((c) => c.id === hit.masterItemId);
      if (target && masterObj) {
        target.matchedMasterItemId = masterObj.id;
        target.matchedMasterItemName = masterObj.name;
        target.matchedMasterUnit = masterObj.unit || target.unit;
        target.matchedMasterHsn = masterObj.hsn_code || target.hsnCode;
        target.confidence = Math.max(target.confidence, hit.confidence);
        target.method = "AI_OLLAMA";
        target.reviewStatus = "NEEDS_VERIFY";
        target.reason = `AI Semantic Meaning: ${hit.reason}`;
      }
    }
  }

  return initialResults;
}
