/**
 * Pure, dependency-free fuzzy matching & ranking for ledger / party / group search.
 * Handles exact prefix, word-prefix, substring, multi-token out-of-order,
 * ordered character subsequence, initials/acronym (e.g. "icb" -> "ICICI Bank"),
 * and typo tolerance via bounded Damerau/Levenshtein edit distance
 * (e.g. "arrw" -> "ARROW", "icic bnk" -> "ICICI BANK", "rounf" -> "ROUND").
 */

import { phoneticSkeleton } from "@/lib/fuzzy-match";

function normText(s: string | null | undefined): string {
  return String(s || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function editDistance(a: string, b: string, maxDist = 2): number {
  const m = a.length;
  const n = b.length;
  if (Math.abs(m - n) > maxDist) return maxDist + 1;
  if (m === 0) return n;
  if (n === 0) return m;

  let prev = new Array<number>(n + 1);
  let curr = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;

  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    let rowMin = curr[0];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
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
  return prev[n];
}

function isSubsequence(needle: string, haystack: string): number {
  if (!needle) return 0;
  let ni = 0;
  let gaps = 0;
  let lastIdx = -1;
  for (let hi = 0; hi < haystack.length && ni < needle.length; hi++) {
    if (haystack[hi] === needle[ni]) {
      if (lastIdx >= 0) gaps += hi - lastIdx - 1;
      lastIdx = hi;
      ni++;
    }
  }
  if (ni < needle.length) return -1;
  return gaps;
}

/**
 * Returns a positive relevance score (higher = better match), or 0 if no fuzzy match.
 */
export function fuzzyScoreText(query: string, primaryText: string, secondaryText = ""): number {
  const q = normText(query);
  if (!q) return 1;
  const p = normText(primaryText);
  const s = normText(secondaryText);
  if (!p && !s) return 0;

  // Compact alphanumeric comparison (handles "jk overseas" === "J K Overseas", "j.k." === "JK", "pvt.ltd" === "pvt ltd")
  const qCompact = q.replace(/\s+/g, "");
  const pCompact = p.replace(/\s+/g, "");
  const sCompact = s.replace(/\s+/g, "");

  // Fast exact / prefix / substring tiers on primary ledger name (including space-insensitive!)
  if (p === q) return 1200;
  if (qCompact.length >= 2 && pCompact === qCompact) return 1150;
  if (p.startsWith(q)) return 1000 - Math.min(100, p.length - q.length);
  if (qCompact.length >= 2 && pCompact.startsWith(qCompact)) {
    return 960 - Math.min(80, pCompact.length - qCompact.length);
  }
  const subIdx = p.indexOf(q);
  if (subIdx >= 0) {
    const atWordBoundary = subIdx === 0 || p[subIdx - 1] === " ";
    return (atWordBoundary ? 900 : 800) - Math.min(80, subIdx);
  }
  const compactSubIdx = qCompact.length >= 2 ? pCompact.indexOf(qCompact) : -1;
  if (compactSubIdx >= 0) {
    return 860 - Math.min(80, compactSubIdx);
  }

  const pWords = p.split(" ").filter(Boolean);
  const sWords = s.split(" ").filter(Boolean);
  const allWords = [...pWords, ...sWords];

  // Acronym / initials match (e.g. "sbi" -> "State Bank India", "icici" / "ap" -> "Axis Paid")
  const pAcronym = pWords.map((w) => w[0]).join("");
  if (qCompact.length >= 2 && pAcronym.startsWith(qCompact)) {
    return 720 - Math.min(60, pAcronym.length - qCompact.length);
  }

  // Secondary space-insensitive match (alias, GSTIN, GL code, group)
  if (qCompact.length >= 2 && sCompact && sCompact.includes(qCompact)) {
    return 680;
  }

  // Multi-token match (every token must match a word via prefix, substring, or edit distance)
  const qTokens = q.split(" ").filter(Boolean);
  let totalScore = 0;
  let allMatched = true;
  for (const tok of qTokens) {
    let bestTokScore = 0;
    const maxDist = tok.length <= 2 ? 0 : tok.length <= 5 ? 1 : 2;
    const tokMinPrefix = tok.length >= 3 ? Math.min(tok.length, 6) : tok.length;

    // Also allow joined initials / short token to match consecutive single-letter tokens (e.g. "jk" -> "j" + "k")
    if (tok.length >= 2 && tok.length <= 4) {
      for (let wi = 0; wi < pWords.length; wi++) {
        let joined = "";
        for (let k = wi; k < Math.min(pWords.length, wi + tok.length); k++) {
          joined += pWords[k];
          if (joined === tok) {
            bestTokScore = Math.max(bestTokScore, 270);
            break;
          }
          if (joined.length > tok.length) break;
        }
        if (bestTokScore >= 270) break;
      }
    }

    for (let wi = 0; wi < allWords.length; wi++) {
      const w = allWords[wi];
      const inPrimary = wi < pWords.length;
      const mult = inPrimary ? 1.0 : 0.72;

      if (w === tok) {
        bestTokScore = Math.max(bestTokScore, 300 * mult);
        break;
      }
      if (w.startsWith(tok)) {
        bestTokScore = Math.max(bestTokScore, 240 * mult);
        continue;
      }
      if (tok.length >= 2 && w.includes(tok)) {
        bestTokScore = Math.max(bestTokScore, 190 * mult);
        continue;
      }
      if (maxDist > 0) {
        // Check full-word edit distance (handles "arrw" -> "arrow", "bnk" -> "bank", "rounf" -> "round")
        const dFull = editDistance(tok, w, maxDist);
        if (dFull <= maxDist) {
          bestTokScore = Math.max(bestTokScore, (165 - dFull * 35) * mult);
          continue;
        }
        // Check prefix edit distance (handles "arro" -> "arrows" or "arow" -> "arrowline")
        if (w.length > tok.length) {
          const pref = w.slice(0, tokMinPrefix);
          const dPref = editDistance(tok.slice(0, tokMinPrefix), pref, 1);
          if (dPref <= 1 && tok.length >= 3) {
            bestTokScore = Math.max(bestTokScore, (140 - dPref * 35) * mult);
          }
        }
        // Phonetic skeleton match (handles "ovrsis"->"overseas", "trolly"->"trolley", "botal"->"bottle", "infinty"->"infinity")
        if (tok.length >= 3 && w.length >= 3 && /[a-z]/.test(tok)) {
          const qp = phoneticSkeleton(tok);
          const fp = phoneticSkeleton(w);
          if (qp && fp) {
            if (qp === fp) {
              bestTokScore = Math.max(bestTokScore, 210 * mult);
            } else if (fp.startsWith(qp) || editDistance(qp, fp, 1) <= 1) {
              bestTokScore = Math.max(bestTokScore, 155 * mult);
            }
          }
        }
      }
    }

    if (bestTokScore === 0) {
      allMatched = false;
      break;
    }
    totalScore += bestTokScore;
  }
  if (allMatched && totalScore > 0) {
    return Math.round(totalScore);
  }

  // Single compact ordered-subsequence fallback for mashed terms (e.g. "icbnk" -> "icici bank", "rndoff" -> "round off")
  if (qCompact.length >= 3 && p) {
    const gaps = isSubsequence(qCompact, pCompact);
    if (gaps >= 0 && gaps <= Math.max(6, qCompact.length * 2)) {
      return Math.max(40, 220 - gaps * 12);
    }
  }

  // Secondary exact/substring fallback (GL code, group name)
  if (s && s.includes(q)) {
    return 350;
  }

  return 0;
}

export function fuzzyFilterAndSort<T>(
  items: T[],
  query: string,
  getPrimary: (item: T) => string,
  getSecondary?: (item: T) => string
): T[] {
  const q = query.trim();
  if (!q) return items;
  const scored: Array<{ item: T; score: number }> = [];
  for (const item of items) {
    const sc = fuzzyScoreText(q, getPrimary(item), getSecondary ? getSecondary(item) : "");
    if (sc > 0) scored.push({ item, score: sc });
  }
  scored.sort((a, b) => b.score - a.score || getPrimary(a.item).localeCompare(getPrimary(b.item)));
  return scored.map((s) => s.item);
}
