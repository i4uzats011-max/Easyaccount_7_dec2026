export interface GstHistoryEntry {
  effectiveFrom: string;
  gstRate: number;
}

export interface HsnHistoryEntry {
  effectiveFrom: string;
  hsnCode: string;
}

export interface RateHistoryEntry {
  effectiveFrom: string;
  effectiveTo?: string;
  periodLabel?: string;
  rate: number;
  source?: string;
}

export function parseHistoryArray<T>(raw: string | null | undefined): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as T[]) : [];
  } catch {
    return [];
  }
}

export function resolveEffectiveEntry<
  T extends { effectiveFrom: string; effectiveTo?: string }
>(
  history: T[],
  asOfDate: string,
  fallback: T
): T {
  if (!history.length) return fallback;
  const sorted = [...history]
    .filter((x) => Boolean(x?.effectiveFrom))
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  if (!sorted.length) return fallback;

  const target = /^\d{4}-\d{2}-\d{2}$/.test(asOfDate) ? asOfDate : "";
  if (!target) return sorted[sorted.length - 1];

  // Prefer explicit bounded period match (effectiveFrom <= target <= effectiveTo)
  let boundedMatch: T | null = null;
  let openMatch: T | null = null;
  for (const entry of sorted) {
    if (entry.effectiveFrom <= target) {
      if (entry.effectiveTo && target <= entry.effectiveTo) {
        boundedMatch = entry;
      } else if (!entry.effectiveTo) {
        openMatch = entry;
      }
    }
  }
  return boundedMatch ?? openMatch ?? sorted[sorted.length - 1] ?? fallback;
}
