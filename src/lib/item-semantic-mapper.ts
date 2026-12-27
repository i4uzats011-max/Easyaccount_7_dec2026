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

function deterministicCandidateScore(
  rawName: string,
  boeHsn: string,
  itemUnit: string,
  cand: MasterCatalogCandidate
): { score: number; method: SemanticItemMappingResult["method"]; reason: string } {
  const qNorm = normalizeSearchText(stripSpecialCharsClean(rawName));
  const cNorm = normalizeSearchText(stripSpecialCharsClean(cand.name));
  const cOrigNorm = normalizeSearchText(stripSpecialCharsClean(cand.tally_original_name || ""));
  if (!qNorm || !cNorm) return { score: 0, method: "NEW_ITEM", reason: "Empty item name" };

  if (qNorm === cNorm || (cOrigNorm && qNorm === cOrigNorm)) {
    return { score: 100, method: "EXACT", reason: "Exact match with Master Stock Item (special symbols ignored)" };
  }

  const qSem = normalizeItemForSemanticMatch(rawName);
  const cSem = normalizeItemForSemanticMatch(cand.name);
  const cleanHsnQ = (boeHsn || "").replace(/\D/g, "");
  const cleanHsnC = (cand.hsn_code || "").replace(/\D/g, "");
  const sameHsn4 = cleanHsnQ.length >= 4 && cleanHsnC.startsWith(cleanHsnQ.slice(0, 4));
  const sameHsn8 = cleanHsnQ.length >= 6 && cleanHsnC === cleanHsnQ;
  const sameUnit =
    Boolean(itemUnit && cand.unit) &&
    normalizeUnitSymbol(itemUnit) === normalizeUnitSymbol(cand.unit || "");

  if (qSem.strippedBase && qSem.strippedBase === cSem.strippedBase) {
    const hsnBonus = sameHsn8 ? 4 : sameHsn4 ? 2 : 0;
    const score = Math.min(98, 93 + hsnBonus + (sameUnit ? 1 : 0));
    const why = qSem.hadCodeSuffix
      ? `Stripped model/suffix code -> matches Master "${cand.name}"${sameHsn4 ? ` (+HSN ${cleanHsnQ.slice(0, 4)})` : ""}`
      : `Canonicalized trade spelling -> matches Master "${cand.name}"`;
    return { score, method: "CODE_STRIPPED", reason: why };
  }

  // Score base semantic tokens via fuzzy engine
  const rawFuzzy = scoreFuzzyMatch(qSem.strippedBase || qNorm, [cSem.strippedBase || cNorm, cand.name, cand.sku]);
  // Normalize 0..1040 score into 0..86 base similarity
  let pct = Math.min(86, Math.round((rawFuzzy / 1040) * 86));

  // Token Jaccard boost so "AUTO PARTS 1234" vs "AUTO PARTS" scores cleanly > 88
  const qSet = new Set(qSem.tokens);
  const cSet = new Set(cSem.tokens);
  if (qSet.size > 0 && cSet.size > 0) {
    let inter = 0;
    for (const t of qSet) if (cSet.has(t)) inter++;
    const jaccard = inter / Math.max(qSet.size, cSet.size);
    if (jaccard >= 0.8) pct = Math.max(pct, 88);
    else if (jaccard >= 0.5) pct = Math.max(pct, 76);
  }

  if (sameHsn8 && pct >= 45) pct = Math.min(94, pct + 10);
  else if (sameHsn4 && pct >= 45) pct = Math.min(91, pct + 6);
  if (sameUnit && pct >= 45) pct = Math.min(95, pct + 2);

  const method: SemanticItemMappingResult["method"] =
    pct >= 65 ? "SEMANTIC_FUZZY" : "NEW_ITEM";
  const reason =
    pct >= 65
      ? `Token/typo similarity (${pct}%)${sameHsn4 ? ` + shared HSN ${cleanHsnQ.slice(0, 4)}` : ""}`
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
  items: Array<{ itemName: string; hsnCode?: string; unit?: string }>;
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

    // 2. Score against catalog items
    const scored = catalog
      .map((cand) => {
        const res = deterministicCandidateScore(rawName, boeHsn, unit, cand);
        return { cand, ...res };
      })
      .filter((x) => x.score >= 35)
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);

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
