import { getGstStateName } from "./gstin-utils";

/**
 * Pure, bank- & collision-protected GSTIN party-name standardization matcher.
 * Shared by server consolidation (`pan-party-consolidation.ts`) and unit tests.
 */

export const FULL_GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;

export interface GstinNameVariantInput {
  name: string;
  voucherCount: number;
  profileCount: number;
  entityIds: string[];
  entityCodes: string[];
}

export type GstinClusterStatus = "SAFE" | "COLLISION" | "ALREADY_UNIFORM";

export type GstinCollisionReason =
  | "NONE"
  | "INVALID_GSTIN"
  | "OWN_COMPANY_GSTIN"
  | "BANK_GSTIN_COLLISION"
  | "GENERIC_LEDGER_COLLISION"
  | "MULTI_PARTY_COLLISION";

export interface GstinMatchCluster {
  gstin: string;
  status: GstinClusterStatus;
  collisionReason: GstinCollisionReason;
  collisionLabel: string;
  suggestedCanonicalName: string;
  canonicalSource: "GSTIN_DIRECTORY_CACHE" | "BEST_VARIANT" | "NONE";
  cacheName: string;
  distinctVariantCount: number;
  entityCount: number;
  entityCodes: string[];
  totalVouchers: number;
  totalProfiles: number;
  minPairwiseSimilarity: number;
  variants: GstinNameVariantInput[];
}

const NOISE_SUFFIX_RE =
  /\s*(?:\[\s*inc\.?\s*\]|\(\s*(?:new|old|delet(?:ed|e)?|closed|duplicate|dup|branch|del)\s*\)|\b(?:new|old|delet(?:ed|e)?|closed|duplicate|dup)\b|_+\s*$)+$/gi;

const LEGAL_STOP_WORDS = new Set([
  "M",
  "S",
  "MS",
  "MESSRS",
  "SHRI",
  "SMT",
  "PVT",
  "PRIVATE",
  "LTD",
  "LIMITED",
  "INC",
  "INCORPORATED",
  "CO",
  "COMPANY",
  "CORP",
  "CORPORATION",
  "LLP",
  "LLC",
  "OPC",
  "INDIA",
  "AND",
  "THE",
  "OF",
  "SA",
  "NEW",
  "OLD",
  "DELET",
  "DELETE",
  "DELETED",
  "CLOSED",
  "DUP",
  "DUPLICATE",
]);

const BANK_KEYWORD_RE =
  /\b(bank|icici|hdfc|axis|sbi|state\s+bank|kotak|yes\s+bank|idfc|indusind|bank\s+of\s+baroda|pnb|punjab\s+national|canara|union\s+bank|federal\s+bank|rbl|bandhan|hsbc|citi|citibank|standard\s+chartered|deutsche|idbi|karur\s+vysya|south\s+indian)\b/i;

const GENERIC_LEDGER_RE =
  /^(?:cash|petty\s+cash|suspense|round\s*off|rounding|misc(?:ellaneous)?|unknown|contra|salary|salaries|tds|tcs|gst|igst|cgst|sgst|utgst|cess|self|general)$/i;

/**
 * Strips ASCII control characters, collapses repeated whitespace, and removes
 * trailing Tally migration noise tokens like "New", "Delet", "__".
 */
export function cleanGstinPartyLabel(raw: string): string {
  let s = String(raw || "")
    .replace(/[\x00-\x1F\x7F]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!s) return "";
  // Repeatedly strip trailing migration noise words (e.g., "Hmm Shipping India Private Limited New Delet")
  let prev = "";
  while (s !== prev) {
    prev = s;
    s = s
      .replace(NOISE_SUFFIX_RE, "")
      .replace(/[\s\-_,./]+$/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }
  return s || String(raw || "").replace(/[\x00-\x1F\x7F]+/g, " ").replace(/\s+/g, " ").trim();
}

function normalizedAlphaTokens(raw: string): string[] {
  const cleaned = cleanGstinPartyLabel(raw)
    .toUpperCase()
    .replace(/&/g, " AND ")
    .replace(/[^A-Z0-9\s]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return [];
  const rawTokens = cleaned.split(" ").filter(Boolean);
  // Join adjacent single-letter tokens ("S V" -> "SV", "A S" -> "AS", "K 5" -> "K5")
  const merged: string[] = [];
  for (let i = 0; i < rawTokens.length; i++) {
    const cur = rawTokens[i];
    if (cur.length === 1 && i + 1 < rawTokens.length && rawTokens[i + 1].length === 1) {
      let run = cur;
      while (i + 1 < rawTokens.length && rawTokens[i + 1].length === 1) {
        i++;
        run += rawTokens[i];
      }
      merged.push(run);
    } else {
      merged.push(cur);
    }
  }
  const core = merged.filter((t) => !LEGAL_STOP_WORDS.has(t));
  return core.length > 0 ? core : merged;
}

function compactCoreKey(raw: string): string {
  return normalizedAlphaTokens(raw).join("");
}

function levenshtein(a: string, b: string): number {
  const al = a.length;
  const bl = b.length;
  if (al === 0) return bl;
  if (bl === 0) return al;
  let prev = new Array<number>(bl + 1);
  let curr = new Array<number>(bl + 1);
  for (let j = 0; j <= bl; j++) prev[j] = j;
  for (let i = 1; i <= al; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= bl; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }
  return prev[bl];
}

function singularToken(t: string): string {
  if (t.length >= 6 && t.endsWith("ES") && !t.endsWith("ISES") && !t.endsWith("ASES")) {
    return t.slice(0, -1);
  }
  if (t.length >= 5 && t.endsWith("S") && !t.endsWith("SS")) {
    return t.slice(0, -1);
  }
  return t;
}

function tokensMatch(a: string, b: string): number {
  if (a === b) return 1;
  const sa = singularToken(a);
  const sb = singularToken(b);
  if (sa === sb) return 0.96;
  // Short tokens (<= 3 chars, like "K5", "SV", "AS", "BS") must match exactly to prevent false merges
  const minLen = Math.min(a.length, b.length);
  const maxLen = Math.max(a.length, b.length);
  if (minLen <= 3) return 0;
  // Allow controlled edit distance for legitimate typos like OVERSES/OVERSEAS, MORDERN/MODERN, REFRIGRATION/REFRIGERATOR
  const dist = levenshtein(a, b);
  const allowed = maxLen >= 10 ? 3 : maxLen >= 6 ? 2 : 1;
  if (dist <= allowed) {
    return Math.max(0.65, 1 - dist / maxLen);
  }
  return 0;
}

/**
 * Returns similarity score in [0, 1] tuned strictly for Indian legal/Tally party spelling variants
 * so genuine spelling duplicates match strongly while unrelated parties sharing a bank GSTIN stay < 0.4.
 */
export function partyNameSimilarity(a: string, b: string): number {
  const ca = compactCoreKey(a);
  const cb = compactCoreKey(b);
  if (!ca || !cb) return 0;
  if (ca === cb) return 1;

  // Guard short 2-3 char acronyms against fuzzy collision ("AS" vs "BS", "K5" vs "K6")
  if (ca.length <= 4 && cb.length <= 4) {
    return 0;
  }

  const ta = normalizedAlphaTokens(a);
  const tb = normalizedAlphaTokens(b);

  // Handle single-word joined forms vs spaced forms ("HMMSHIPPING" vs "HMM SHIPPING", "CMACGM" vs "CMA CGM")
  // and trailing-word typos ("ALPHA OVERSEAS" vs "ALPHA OVERSES"),
  // WITHOUT falsely merging distinct short-initial companies ("A S OVERSEAS" vs "B S OVERSEAS").
  const compactDist = levenshtein(ca, cb);
  const maxCompact = Math.max(ca.length, cb.length);
  const distinctFirstShortToken =
    ta.length >= 2 &&
    tb.length >= 2 &&
    ta[0] !== tb[0] &&
    (ta[0].length <= 3 || tb[0].length <= 3);
  if (
    !distinctFirstShortToken &&
    maxCompact >= 6 &&
    compactDist <= (maxCompact >= 14 ? 3 : maxCompact >= 8 ? 2 : 1)
  ) {
    return Math.max(0.75, 1 - compactDist / maxCompact);
  }
  // Handle truncated brand prefix like "K 5" vs "K5 OVERSEAS" or "S V" vs "SV OVERSEAS"
  if (ta.length > 0 && tb.length > 0) {
    const [shortT, longT] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
    // Leading token exact match + remaining tokens are generic trading words
    if (shortT.length === 1 && longT.length === 2 && shortT[0] === longT[0]) {
      const second = longT[1];
      if (/^(OVERSEAS|INTERNATIONAL|ENTERPRISES|TRADERS|TRADING|LOGISTICS|LOGISTIC|SHIPPING|EXPORTS|IMPORTS|INDUSTRIES|CORP|CORPORATION|AGENCY|AGENCIES|GLOBAL|EXPRESS|FREIGHT|SERVICES|LINE|LINES)$/.test(second)) {
        return 0.82;
      }
    }
    // Joined short compact equals leading tokens of longer name ("HMMSHIPPING" == "HMM" + "SHIPPING")
    const shortCompact = shortT.join("");
    const longCompact = longT.join("");
    if (shortCompact.length >= 5 && longCompact.startsWith(shortCompact)) {
      return 0.86;
    }
    if (longCompact.length >= 5 && shortCompact.startsWith(longCompact)) {
      return 0.86;
    }
  }

  // Symmetric greedy best-token alignment
  const matchSet = (src: string[], dst: string[]): number => {
    let sum = 0;
    for (const st of src) {
      let best = 0;
      for (const dt of dst) {
        const m = tokensMatch(st, dt);
        if (m > best) best = m;
      }
      sum += best;
    }
    return src.length > 0 ? sum / src.length : 0;
  };

  const sAB = matchSet(ta, tb);
  const sBA = matchSet(tb, ta);
  // Require both directions to align meaningfully (prevents "A B" matching "A B C D E")
  return Number((0.5 * (sAB + sBA) * (Math.min(sAB, sBA) > 0 ? 1 : 0.5)).toFixed(3));
}

function variantQualityScore(cleaned: string, totalVouchers: number, profileCount: number, hasRawNoise: boolean): number {
  let score = 0;
  if (!/[\x00-\x1F\x7F]/.test(cleaned)) score += 100;
  if (!hasRawNoise) score += 12;
  if (!/\[[^\]]*\]/.test(cleaned)) score += 20;
  // Prefer properly spaced multi-word names over jammed forms like "HMMSHIPPING"
  if (cleaned.includes(" ")) score += 28;
  // Prefer fuller clean legal names over tiny abbreviations
  if (/\b(PRIVATE LIMITED|LIMITED|PVT\.?\s*LTD\.?|LLP|INC\.?|OVERSEAS|ENTERPRISES)\b/i.test(cleaned)) {
    score += 24;
  }
  if (profileCount > 0) score += 15;
  // Usage volume weight
  score += Math.min(40, Math.log10(Math.max(1, totalVouchers + 1)) * 12);
  // Mild preference for standard length without extreme bloat
  if (cleaned.length >= 6 && cleaned.length <= 60) score += 6;
  // Slight bonus for proper mixed case over ALL-CAPS when both exist
  if (/[a-z]/.test(cleaned) && /[A-Z]/.test(cleaned)) score += 4;
  return score;
}

export function classifySameGstinCluster(input: {
  gstin: string;
  variants: GstinNameVariantInput[];
  cacheName?: string | null;
  ownEntityGstins?: Set<string>;
}): GstinMatchCluster {
  const gstin = String(input.gstin || "").trim().toUpperCase();
  const cacheName = cleanGstinPartyLabel(input.cacheName || "");
  const variants = input.variants
    .filter((v) => v.name.trim().length > 0)
    .sort((a, b) => b.voucherCount + b.profileCount * 5 - (a.voucherCount + a.profileCount * 5));

  const entityCodeSet = new Set<string>();
  let totalVouchers = 0;
  let totalProfiles = 0;
  for (const v of variants) {
    totalVouchers += v.voucherCount;
    totalProfiles += v.profileCount;
    for (const ec of v.entityCodes) if (ec) entityCodeSet.add(ec);
  }
  const entityCodes = Array.from(entityCodeSet).sort();

  const distinctExact = new Set(variants.map((v) => v.name.replace(/[\x00-\x1F\x7F]+/g, "").trim()));
  const base = {
    gstin,
    cacheName,
    distinctVariantCount: distinctExact.size,
    entityCount: new Set(variants.flatMap((v) => v.entityIds)).size,
    entityCodes,
    totalVouchers,
    totalProfiles,
    variants,
  };

  if (!FULL_GSTIN_REGEX.test(gstin)) {
    return {
      ...base,
      status: "COLLISION",
      collisionReason: "INVALID_GSTIN",
      collisionLabel: "Invalid GSTIN format",
      suggestedCanonicalName: "",
      canonicalSource: "NONE",
      minPairwiseSimilarity: 0,
    };
  }

  if (distinctExact.size <= 1) {
    return {
      ...base,
      status: "ALREADY_UNIFORM",
      collisionReason: "NONE",
      collisionLabel: "Already uniform",
      suggestedCanonicalName: variants[0]?.name.trim() || cacheName,
      canonicalSource: variants[0] ? "BEST_VARIANT" : "NONE",
      minPairwiseSimilarity: 1,
    };
  }

  if (input.ownEntityGstins?.has(gstin)) {
    return {
      ...base,
      status: "COLLISION",
      collisionReason: "OWN_COMPANY_GSTIN",
      collisionLabel: "Own subsidiary GSTIN (protected)",
      suggestedCanonicalName: "",
      canonicalSource: "NONE",
      minPairwiseSimilarity: 0,
    };
  }

  // Pairwise similarity & connected-component clustering
  const n = variants.length;
  const SIM_THRESHOLD = 0.58;
  const parent = Array.from({ length: n }, (_, i) => i);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  let minPairSim = 1;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const sim = partyNameSimilarity(variants[i].name, variants[j].name);
      if (sim < minPairSim) minPairSim = sim;
      if (sim >= SIM_THRESHOLD) union(i, j);
    }
  }
  const components = new Set(Array.from({ length: n }, (_, i) => find(i)));

  const hasBankIndicator =
    (cacheName && BANK_KEYWORD_RE.test(cacheName)) ||
    variants.some((v) => BANK_KEYWORD_RE.test(v.name));
  const hasGenericLedger = variants.some((v) => GENERIC_LEDGER_RE.test(cleanGstinPartyLabel(v.name)));

  // If ANY bank keyword exists AND variants do NOT collapse into one single similar component -> Bank collision!
  if (hasBankIndicator && components.size > 1) {
    return {
      ...base,
      status: "COLLISION",
      collisionReason: "BANK_GSTIN_COLLISION",
      collisionLabel: "Bank GSTIN reused across unrelated parties (protected)",
      suggestedCanonicalName: "",
      canonicalSource: "NONE",
      minPairwiseSimilarity: minPairSim,
    };
  }

  if (hasGenericLedger && components.size > 1) {
    return {
      ...base,
      status: "COLLISION",
      collisionReason: "GENERIC_LEDGER_COLLISION",
      collisionLabel: "Generic ledger (Cash/Tax/Misc) mixed with vendors (protected)",
      suggestedCanonicalName: "",
      canonicalSource: "NONE",
      minPairwiseSimilarity: minPairSim,
    };
  }

  // Extra guard: if bank keyword exists and there are >= 3 distinct core names even with odd overlap, protect it
  if (hasBankIndicator && minPairSim < 0.72) {
    return {
      ...base,
      status: "COLLISION",
      collisionReason: "BANK_GSTIN_COLLISION",
      collisionLabel: "Bank GSTIN collision suspected (protected)",
      suggestedCanonicalName: "",
      canonicalSource: "NONE",
      minPairwiseSimilarity: minPairSim,
    };
  }

  if (components.size > 1) {
    return {
      ...base,
      status: "COLLISION",
      collisionReason: "MULTI_PARTY_COLLISION",
      collisionLabel: `${components.size} unrelated party names share this GSTIN (protected)`,
      suggestedCanonicalName: "",
      canonicalSource: "NONE",
      minPairwiseSimilarity: minPairSim,
    };
  }

  // Safe cluster: pick best canonical name by aggregating variants that clean to the same label
  const groupedCleaned = new Map<
    string,
    { cleaned: string; voucherCount: number; profileCount: number; allHadNoise: boolean }
  >();
  for (const v of variants) {
    const cleaned = cleanGstinPartyLabel(v.name);
    const rawTrim = v.name.replace(/[\x00-\x1F\x7F]+/g, " ").replace(/\s+/g, " ").trim();
    const hadNoise = cleaned.toLowerCase() !== rawTrim.toLowerCase();
    const k = cleaned.toLowerCase();
    const prev = groupedCleaned.get(k);
    if (!prev) {
      groupedCleaned.set(k, {
        cleaned,
        voucherCount: v.voucherCount,
        profileCount: v.profileCount,
        allHadNoise: hadNoise,
      });
    } else {
      prev.voucherCount += v.voucherCount;
      prev.profileCount += v.profileCount;
      if (!hadNoise) {
        prev.cleaned = cleaned;
        prev.allHadNoise = false;
      }
    }
  }
  const scored = Array.from(groupedCleaned.values())
    .map((g) => ({
      cleaned: g.cleaned,
      score: variantQualityScore(g.cleaned, g.voucherCount, g.profileCount, g.allHadNoise),
    }))
    .sort((a, b) => b.score - a.score || a.cleaned.localeCompare(b.cleaned));

  const bestVariantName = scored[0]?.cleaned || cleanGstinPartyLabel(variants[0].name);

  if (cacheName && partyNameSimilarity(cacheName, bestVariantName) >= SIM_THRESHOLD) {
    return {
      ...base,
      status: "SAFE",
      collisionReason: "NONE",
      collisionLabel: "Safe — matches GSTIN directory name",
      suggestedCanonicalName: cacheName,
      canonicalSource: "GSTIN_DIRECTORY_CACHE",
      minPairwiseSimilarity: minPairSim,
    };
  }

  return {
    ...base,
    status: "SAFE",
    collisionReason: "NONE",
    collisionLabel: "Safe — verified spelling variants",
    suggestedCanonicalName: bestVariantName,
    canonicalSource: "BEST_VARIANT",
    minPairwiseSimilarity: minPairSim,
  };
}

// ==================== MASTER-FIRST XML LEDGER CONSOLIDATION ====================
export interface XmlLedgerConsolidationInput {
  name: string;
  parentGroup: string;
  gstin: string;
  pan?: string;
  phone?: string;
  email?: string;
  voucherCount?: number;
}

export interface XmlLedgerConsolidationPlan {
  /** Map from lowercased original XML ledger name -> canonical standardized name */
  renameMap: Record<string, string>;
  /** Same-GSTIN merged clusters (old spellings collapsed into 1 canonical ledger) */
  mergedSameGstinCount: number;
  /** Same-PAN multi-GSTIN ledgers renamed clearly with State name & code */
  multiGstinPanTaggedCount: number;
  /** Protected collision clusters (banks / generic / unrelated parties left separate) */
  protectedCollisions: GstinMatchCluster[];
  /** Non-GST duplicate hints matched by phone/email for human review */
  otherMatchHints: Array<{ reason: string; names: string[] }>;
}

/**
 * Pre-transaction master consolidation planner:
 *  - P1 (Same GSTIN): merges duplicate spellings & strips noise into 1 canonical name.
 *  - P1 (Same PAN, Multiple GSTINs): NEVER collapses distinct GSTINs! Renames cleanly
 *    with State Name + State Code (and suffix if 2+ registrations in same state).
 *  - Other Params: surfaces matching phone/email pairs on non-GST ledgers.
 */
export function planXmlLedgerConsolidation(
  ledgers: XmlLedgerConsolidationInput[],
  ownEntityGstins?: Set<string>
): XmlLedgerConsolidationPlan {
  const renameMap: Record<string, string> = {};
  const protectedCollisions: GstinMatchCluster[] = [];
  const otherMatchHints: Array<{ reason: string; names: string[] }> = [];
  let mergedSameGstinCount = 0;
  let multiGstinPanTaggedCount = 0;

  const byGstin = new Map<string, XmlLedgerConsolidationInput[]>();
  const nonGst: XmlLedgerConsolidationInput[] = [];

  for (const l of ledgers) {
    const g = String(l.gstin || "").trim().toUpperCase();
    if (FULL_GSTIN_REGEX.test(g)) {
      const list = byGstin.get(g) || [];
      list.push(l);
      byGstin.set(g, list);
    } else {
      nonGst.push(l);
    }
  }

  // Step 1: Same-GSTIN spelling deduplication
  const canonicalByGstin = new Map<string, { name: string; pan: string; stateCode: string }>();
  for (const [gstin, group] of byGstin.entries()) {
    const variants: GstinNameVariantInput[] = group.map((g) => ({
      name: g.name,
      voucherCount: g.voucherCount ?? 0,
      profileCount: 1,
      entityIds: ["xml"],
      entityCodes: ["XML"],
    }));
    const cluster = classifySameGstinCluster({ gstin, variants, ownEntityGstins });
    if (cluster.status === "SAFE" && cluster.suggestedCanonicalName) {
      for (const g of group) {
        const lower = g.name.trim().toLowerCase();
        if (lower && g.name.trim() !== cluster.suggestedCanonicalName) {
          renameMap[lower] = cluster.suggestedCanonicalName;
          mergedSameGstinCount++;
        }
      }
      canonicalByGstin.set(gstin, {
        name: cluster.suggestedCanonicalName,
        pan: gstin.slice(2, 12),
        stateCode: gstin.slice(0, 2),
      });
    } else if (cluster.status === "COLLISION") {
      protectedCollisions.push(cluster);
      canonicalByGstin.set(gstin, {
        name: cleanGstinPartyLabel(group[0].name),
        pan: gstin.slice(2, 12),
        stateCode: gstin.slice(0, 2),
      });
    } else {
      canonicalByGstin.set(gstin, {
        name: cleanGstinPartyLabel(group[0].name),
        pan: gstin.slice(2, 12),
        stateCode: gstin.slice(0, 2),
      });
    }
  }

  // Step 2: Same PAN with 2+ distinct valid GSTINs -> readable State-tagged names
  const gstinsByPan = new Map<string, string[]>();
  for (const [gstin, info] of canonicalByGstin.entries()) {
    const list = gstinsByPan.get(info.pan) || [];
    list.push(gstin);
    gstinsByPan.set(info.pan, list);
  }
  for (const [, gstinList] of gstinsByPan.entries()) {
    if (gstinList.length < 2) continue;
    const stateCounts = new Map<string, number>();
    for (const g of gstinList) {
      const sc = g.slice(0, 2);
      stateCounts.set(sc, (stateCounts.get(sc) || 0) + 1);
    }
    for (const gstin of gstinList) {
      const info = canonicalByGstin.get(gstin)!;
      const stName = getGstStateName(info.stateCode) || `State ${info.stateCode}`;
      const baseName = info.name.replace(/\s*\([^)]*(?:-\s*\d{2}|\b[0-9A-Z]{3}\b)[^)]*\)\s*$/i, "").trim();
      const suffix = (stateCounts.get(info.stateCode) || 0) > 1 ? `${stName} - ${info.stateCode} ${gstin.slice(-3)}` : `${stName} - ${info.stateCode}`;
      const taggedName = `${baseName} (${suffix})`;
      const origGroup = byGstin.get(gstin) || [];
      for (const orig of origGroup) {
        const lower = orig.name.trim().toLowerCase();
        if (lower && orig.name.trim() !== taggedName) {
          renameMap[lower] = taggedName;
        }
      }
      multiGstinPanTaggedCount++;
    }
  }

  // Step 3: Other parameters (phone/email matches across non-GST ledgers)
  const byContact = new Map<string, Set<string>>();
  for (const l of nonGst) {
    const phoneDigits = String(l.phone || "").replace(/\D/g, "").slice(-10);
    const email = String(l.email || "").trim().toLowerCase();
    if (phoneDigits.length === 10) {
      const k = `phone:${phoneDigits}`;
      const s = byContact.get(k) || new Set<string>();
      s.add(l.name.trim());
      byContact.set(k, s);
    }
    if (email && email.includes("@")) {
      const k = `email:${email}`;
      const s = byContact.get(k) || new Set<string>();
      s.add(l.name.trim());
      byContact.set(k, s);
    }
  }
  for (const [key, namesSet] of byContact.entries()) {
    if (namesSet.size >= 2) {
      otherMatchHints.push({ reason: `Shared ${key.split(":")[0]}`, names: Array.from(namesSet) });
    }
  }

  return {
    renameMap,
    mergedSameGstinCount,
    multiGstinPanTaggedCount,
    protectedCollisions,
    otherMatchHints: otherMatchHints.slice(0, 50),
  };
}
