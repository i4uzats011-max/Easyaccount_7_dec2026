/**
 * Punctuation-insensitive & typo-tolerant fuzzy search for Tally-style
 * Party, Stock Item (Name / SKU / HSN), and Ledger quick pickers.
 */

export function normalizeSearchText(input: string): string {
  return input
    .toLowerCase()
    .replace(/[₹%,]+/g, "")
    .replace(/[._\-\/,\\()[\]{}:;'"+]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function compactSearchText(input: string): string {
  return normalizeSearchText(input).replace(/\s+/g, "");
}

/**
 * Lightweight Indian-English phonetic skeleton for Elasticsearch-style typo tolerance
 * (e.g. "infinty"/"infinity" -> "infnti", "oversees"/"overseas" -> "owersis",
 * "trolly"/"trolley" -> "troli", "pharma"/"farma" -> "farma", "botal"/"bottle" -> "botl").
 */
export function phoneticSkeleton(word: string): string {
  const s = word.toLowerCase().replace(/[^a-z]/g, "");
  if (s.length < 3) return s;
  let out = s
    .replace(/ph/g, "f")
    .replace(/kn/g, "n")
    .replace(/wr/g, "r")
    .replace(/wh/g, "w")
    .replace(/qu/g, "kw")
    .replace(/ck/g, "k")
    .replace(/x/g, "ks")
    .replace(/z/g, "s")
    .replace(/v/g, "w")
    .replace(/c([eiy])/g, "s$1")
    .replace(/c/g, "k")
    .replace(/(ee|ea|ie|ei)/g, "i")
    .replace(/(oo|ou)/g, "u")
    .replace(/aa/g, "a")
    .replace(/y/g, "i");
  out = out[0] + out.slice(1).replace(/h/g, "");
  out = out.replace(/(.)\1+/g, "$1");
  if (out.length > 3 && out.endsWith("e")) out = out.slice(0, -1);
  return out;
}

/**
 * Returns the best properly-spelled suggestion when the user's query appears misspelled
 * (i.e. not an exact/prefix/substring match of the top candidate).
 */
export function resolveDidYouMean(
  rawQuery: string,
  candidates: Array<string | null | undefined>
): string | null {
  const qNorm = normalizeSearchText(rawQuery);
  const qCompact = qNorm.replace(/\s+/g, "");
  if (qCompact.length < 3) return null;
  const first = candidates.find((c) => Boolean(c && c.trim()));
  if (!first) return null;
  const fNorm = normalizeSearchText(first);
  const fCompact = fNorm.replace(/\s+/g, "");
  if (fNorm === qNorm || fCompact === qCompact || fNorm.includes(qNorm) || fCompact.includes(qCompact)) {
    return null;
  }
  return first.trim();
}

function boundedLevenshtein(a: string, b: string, maxDist = 2): number {
  const alen = a.length;
  const blen = b.length;
  if (Math.abs(alen - blen) > maxDist) return maxDist + 1;
  if (alen === 0) return blen;
  if (blen === 0) return alen;

  let prevPrev: number[] | null = null;
  let prev = new Array<number>(blen + 1);
  let curr = new Array<number>(blen + 1);
  for (let j = 0; j <= blen; j++) prev[j] = j;

  for (let i = 1; i <= alen; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= blen; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      let val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      // Treat adjacent transposition (e.g. HSN "8417" vs "8471") as distance 1 (Damerau-Levenshtein)
      if (
        prevPrev &&
        i > 1 &&
        j > 1 &&
        ca === b.charCodeAt(j - 2) &&
        a.charCodeAt(i - 2) === b.charCodeAt(j - 1)
      ) {
        val = Math.min(val, prevPrev[j - 2] + 1);
      }
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    prevPrev = prev;
    prev = curr;
    curr = new Array<number>(blen + 1);
  }
  return prev[blen];
}

function isOrderedSubsequence(needle: string, haystack: string): boolean {
  if (!needle) return true;
  if (needle.length > haystack.length) return false;
  let ni = 0;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
    if (needle[ni] === haystack[hi]) ni++;
  }
  return ni === needle.length;
}

export function scoreFuzzyMatch(
  rawQuery: string,
  candidateFields: Array<string | null | undefined>
): number {
  const qNorm = normalizeSearchText(rawQuery);
  const qCompact = qNorm.replace(/\s+/g, "");
  if (!qCompact) return 1;

  const qTokens = qNorm.split(" ").filter(Boolean);
  let best = 0;

  for (let fieldIdx = 0; fieldIdx < candidateFields.length; fieldIdx++) {
    const raw = candidateFields[fieldIdx];
    if (!raw) continue;
    const fNorm = normalizeSearchText(raw);
    const fCompact = fNorm.replace(/\s+/g, "");
    if (!fCompact) continue;

    // Slight priority boost for earlier fields (e.g. Name/SKU before GSTIN/Subgroup)
    const fieldWeight = fieldIdx === 0 ? 40 : fieldIdx === 1 ? 20 : 0;

    if (fCompact === qCompact || fNorm === qNorm) {
      best = Math.max(best, 1000 + fieldWeight);
      continue;
    }
    if (fCompact.startsWith(qCompact) || fNorm.startsWith(qNorm)) {
      best = Math.max(best, 850 + fieldWeight);
      continue;
    }
    if (fCompact.includes(qCompact) || fNorm.includes(qNorm)) {
      best = Math.max(best, 700 + fieldWeight);
      continue;
    }

    const fTokens = fNorm.split(" ").filter(Boolean);
    if (qTokens.length > 0 && fTokens.length > 0) {
      let matchedTokens = 0;
      let tokenScoreSum = 0;

      for (const qt of qTokens) {
        let bestTok = 0;
        const allowedDist = qt.length >= 6 ? 2 : qt.length >= 3 ? 1 : 0;
        for (const ft of fTokens) {
          if (ft === qt) {
            bestTok = Math.max(bestTok, 100);
          } else if (ft.startsWith(qt)) {
            bestTok = Math.max(bestTok, 85);
          } else if (ft.includes(qt) || (qt.length >= 4 && qt.includes(ft) && ft.length >= 3)) {
            bestTok = Math.max(bestTok, 70);
          } else if (allowedDist > 0) {
            // Check edit distance against same-length prefix and full token
            const distFull = boundedLevenshtein(qt, ft, allowedDist);
            const prefix = ft.slice(0, qt.length);
            const distPrefix = prefix.length >= 3 ? boundedLevenshtein(qt, prefix, allowedDist) : allowedDist + 1;
            const d = Math.min(distFull, distPrefix);
            if (d <= allowedDist) {
              bestTok = Math.max(bestTok, d === 1 ? 60 : 45);
            } else if (qt.length >= 3 && ft.length >= 3 && /[a-z]/.test(qt)) {
              const qp = phoneticSkeleton(qt);
              const fp = phoneticSkeleton(ft);
              if (qp && fp && (qp === fp || fp.startsWith(qp) || boundedLevenshtein(qp, fp, 1) <= 1)) {
                bestTok = Math.max(bestTok, qp === fp ? 68 : 50);
              }
            }
          }
        }
        if (bestTok > 0) {
          matchedTokens++;
          tokenScoreSum += bestTok;
        }
      }

      if (matchedTokens === qTokens.length) {
        const avgTok = tokenScoreSum / qTokens.length;
        best = Math.max(best, 420 + Math.round(avgTok) + fieldWeight);
        continue;
      }
      if (qTokens.length > 1 && matchedTokens >= Math.ceil(qTokens.length * 0.6)) {
        best = Math.max(best, 260 + matchedTokens * 40 + fieldWeight);
        continue;
      }
    }

    if (qCompact.length >= 3 && isOrderedSubsequence(qCompact, fCompact)) {
      const ratioScore = Math.round((qCompact.length / fCompact.length) * 100);
      best = Math.max(best, 240 + ratioScore + fieldWeight);
      continue;
    }

    if (qCompact.length >= 4) {
      const maxD = qCompact.length >= 7 ? 2 : 1;
      const distExactPrefix = boundedLevenshtein(qCompact, fCompact.slice(0, qCompact.length), maxD);
      const distExtended = boundedLevenshtein(qCompact, fCompact.slice(0, qCompact.length + maxD), maxD);
      const dist = Math.min(distExactPrefix, distExtended);
      if (dist <= maxD) {
        best = Math.max(best, 220 - dist * 30 + fieldWeight);
      }
    }
  }

  // Cross-field multi-token fallback (e.g. "8471 motor", "18% cable", "450 valve")
  if (best === 0 && qTokens.length > 1) {
    const combinedNorm = candidateFields
      .filter((f): f is string => Boolean(f))
      .map((f) => normalizeSearchText(f))
      .filter(Boolean)
      .join(" ");
    const combinedTokens = combinedNorm.split(" ").filter(Boolean);
    if (combinedTokens.length > 0) {
      let matched = 0;
      let tokSum = 0;
      for (const qt of qTokens) {
        let bestTok = 0;
        const allowedDist = qt.length >= 6 ? 2 : qt.length >= 3 ? 1 : 0;
        for (const ft of combinedTokens) {
          if (ft === qt) {
            bestTok = Math.max(bestTok, 100);
          } else if (ft.startsWith(qt)) {
            bestTok = Math.max(bestTok, 85);
          } else if (ft.includes(qt)) {
            bestTok = Math.max(bestTok, 70);
          } else if (allowedDist > 0) {
            const d = boundedLevenshtein(qt, ft.slice(0, qt.length + allowedDist), allowedDist);
            if (d <= allowedDist) {
              bestTok = Math.max(bestTok, d === 1 ? 55 : 40);
            } else if (qt.length >= 3 && ft.length >= 3 && /[a-z]/.test(qt)) {
              const qp = phoneticSkeleton(qt);
              const fp = phoneticSkeleton(ft);
              if (qp && fp && (qp === fp || fp.startsWith(qp) || boundedLevenshtein(qp, fp, 1) <= 1)) {
                bestTok = Math.max(bestTok, qp === fp ? 60 : 44);
              }
            }
          }
        }
        if (bestTok > 0) {
          matched++;
          tokSum += bestTok;
        }
      }
      if (matched === qTokens.length) {
        best = 360 + Math.round(tokSum / qTokens.length);
      }
    }
  }

  return best;
}

/**
 * Numeric fuzzy proximity boost for price / rate / cost / GST queries.
 * Example: query "450" boosts items priced at 450 (+600), 445..455 (+360), or within ~10% (+180).
 */
export function computeNumericProximityBoost(
  rawQuery: string,
  numericValues: Array<number | null | undefined>
): number {
  const cleaned = rawQuery.replace(/[₹%,\s]+/g, "").trim();
  if (!/^\d+(?:\.\d+)?$/.test(cleaned)) return 0;
  const target = Number(cleaned);
  if (!Number.isFinite(target) || target <= 0) return 0;
  const isPurePercent = rawQuery.includes("%");
  const toleranceAbs = Math.max(1, target * (isPurePercent ? 0.01 : 0.1));
  let best = 0;
  for (const raw of numericValues) {
    const val = Number(raw || 0);
    if (!Number.isFinite(val) || val <= 0) continue;
    const diff = Math.abs(val - target);
    if (diff < 0.005) return 600;
    if (diff <= 0.5) best = Math.max(best, 480);
    else if (diff <= toleranceAbs) {
      const ratio = 1 - diff / toleranceAbs;
      best = Math.max(best, Math.round(180 + ratio * 220));
    }
  }
  return best;
}

export function filterAndRankFuzzyWithScores<T>(
  items: T[],
  rawQuery: string,
  getFields: (item: T) => Array<string | null | undefined>,
  getNumericFields?: (item: T) => Array<number | null | undefined>
): Array<{ item: T; score: number }> {
  if (!rawQuery.trim()) return items.map((item) => ({ item, score: 1 }));
  const scored: Array<{ item: T; score: number; idx: number }> = [];
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const textScore = scoreFuzzyMatch(rawQuery, getFields(item));
    const numBoost = getNumericFields ? computeNumericProximityBoost(rawQuery, getNumericFields(item)) : 0;
    const score = Math.max(textScore, numBoost) + (textScore > 0 && numBoost > 0 ? Math.round(numBoost * 0.25) : 0);
    if (score > 0) {
      scored.push({ item, score, idx });
    }
  }
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));
  return scored.map(({ item, score }) => ({ item, score }));
}

export function filterAndRankFuzzy<T>(
  items: T[],
  rawQuery: string,
  getFields: (item: T) => Array<string | null | undefined>
): T[] {
  if (!rawQuery.trim()) return items;
  const scored: Array<{ item: T; score: number; idx: number }> = [];
  for (let idx = 0; idx < items.length; idx++) {
    const item = items[idx];
    const score = scoreFuzzyMatch(rawQuery, getFields(item));
    if (score > 0) {
      scored.push({ item, score, idx });
    }
  }
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));
  return scored.map((s) => s.item);
}
