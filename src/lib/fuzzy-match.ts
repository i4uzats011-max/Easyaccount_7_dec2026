/**
 * Punctuation-insensitive & typo-tolerant fuzzy search for Tally-style
 * Party, Stock Item (Name / SKU / HSN), and Ledger quick pickers.
 */

export function normalizeSearchText(input: string): string {
  return input
    .toLowerCase()
    .replace(/[._\-\/,\\()[\]{}:;'"+]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function compactSearchText(input: string): string {
  return normalizeSearchText(input).replace(/\s+/g, "");
}

function boundedLevenshtein(a: string, b: string, maxDist = 2): number {
  const alen = a.length;
  const blen = b.length;
  if (Math.abs(alen - blen) > maxDist) return maxDist + 1;
  if (alen === 0) return blen;
  if (blen === 0) return alen;

  let prev = new Array<number>(blen + 1);
  let curr = new Array<number>(blen + 1);
  for (let j = 0; j <= blen; j++) prev[j] = j;

  for (let i = 1; i <= alen; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= blen; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr[j] = val;
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDist) return maxDist + 1;
    const tmp = prev;
    prev = curr;
    curr = tmp;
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
      const dist = boundedLevenshtein(qCompact, fCompact.slice(0, qCompact.length + maxD), maxD);
      if (dist <= maxD) {
        best = Math.max(best, 220 - dist * 30 + fieldWeight);
      }
    }
  }

  return best;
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
