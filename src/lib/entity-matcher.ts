export interface MatchableEntity {
  id: string;
  name: string;
  gstin?: string | null;
}

export interface EntityMatchResult<T extends MatchableEntity = MatchableEntity> {
  entity: T;
  reason: "GSTIN_EXACT" | "NAME_EXACT" | "NAME_PARTIAL" | "NAME_TOKENS";
  label: string;
}

function normalizeGstin(raw?: string | null): string {
  return (raw || "").trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

function normalizeName(raw?: string | null): string {
  return (raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

const LEGAL_NOISE = new Set([
  "pvt",
  "private",
  "ltd",
  "limited",
  "llp",
  "inc",
  "co",
  "company",
  "corp",
  "corporation",
  "m",
  "s",
  "ms",
  "the",
  "and",
]);

function significantTokens(raw?: string | null): string[] {
  return normalizeName(raw)
    .split(" ")
    .filter((w) => w.length >= 2 && !LEGAL_NOISE.has(w));
}

/**
 * Matches a parsed Purchase Invoice / BOE / Packing List document to the owning company
 * in the tenant's entities list (exact GSTIN first, then exact/partial/token name match).
 */
export function matchEntityByDocument<T extends MatchableEntity>(params: {
  entities: T[];
  gstin?: string | null;
  name?: string | null;
}): EntityMatchResult<T> | null {
  const { entities, gstin, name } = params;
  if (!entities || entities.length === 0) return null;

  const docGstin = normalizeGstin(gstin);
  if (docGstin.length === 15) {
    const hit = entities.find((e) => normalizeGstin(e.gstin) === docGstin);
    if (hit) {
      return { entity: hit, reason: "GSTIN_EXACT", label: `GSTIN ${docGstin}` };
    }
  }

  const docName = normalizeName(name);
  if (docName.length < 3) return null;

  const exact = entities.find((e) => normalizeName(e.name) === docName);
  if (exact) {
    return { entity: exact, reason: "NAME_EXACT", label: `Exact name "${exact.name}"` };
  }

  if (docName.length >= 8) {
    const partial = entities.find((e) => {
      const en = normalizeName(e.name);
      return en.length >= 8 && (en.includes(docName) || docName.includes(en));
    });
    if (partial) {
      return { entity: partial, reason: "NAME_PARTIAL", label: `Name match "${partial.name}"` };
    }
  }

  const docTokens = significantTokens(name);
  if (docTokens.length === 0) return null;
  const docSet = new Set(docTokens);

  let best: T | null = null;
  let bestScore = 0;
  for (const e of entities) {
    const eTokens = significantTokens(e.name);
    if (eTokens.length === 0) continue;
    const eSet = new Set(eTokens);
    let overlap = 0;
    for (const tok of docSet) {
      if (eSet.has(tok)) overlap++;
    }
    const union = new Set([...docSet, ...eSet]).size;
    const score = union > 0 ? overlap / union : 0;
    if (overlap >= 2 && score >= 0.6 && score > bestScore) {
      bestScore = score;
      best = e;
    }
  }
  if (best) {
    return { entity: best, reason: "NAME_TOKENS", label: `Name match "${best.name}"` };
  }

  return null;
}
