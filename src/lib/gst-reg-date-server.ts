import "server-only";
import { eq } from "drizzle-orm";
import { db, entities, mlModelRegistry } from "@/db";
import { lookupGstin } from "@/lib/gst";
import { parseGstDateToIso } from "@/lib/gst-reg-date";
import { mutateMlRegistryJsonLocked } from "@/lib/ml-registry-upsert";

// Short negative cache so missing/failed lookups don't hammer gstinapi.in on every request inside a loop
const NEGATIVE_LOOKUP_CACHE = new Map<string, number>();
const NEGATIVE_TTL_MS = 10 * 60 * 1000;

async function readRegDateFromGlobalCache(gstin: string): Promise<string | null> {
  try {
    const [row] = await db
      .select({ parameters_json: mlModelRegistry.parameters_json })
      .from(mlModelRegistry)
      .where(eq(mlModelRegistry.model_key, "global_gstin_directory_jsonb"))
      .limit(1);
    if (!row?.parameters_json) return null;
    const parsed = JSON.parse(row.parameters_json) as Record<string, { regDate?: string }>;
    return parseGstDateToIso(parsed?.[gstin]?.regDate);
  } catch {
    return null;
  }
}

export async function saveEntityGstRegistrationDate(
  entityId: string,
  isoDate: string
): Promise<string | null> {
  const cleanIso = parseGstDateToIso(isoDate);
  if (!cleanIso) return null;
  const [ent] = await db
    .select({ id: entities.id, feature_flags: entities.feature_flags })
    .from(entities)
    .where(eq(entities.id, entityId))
    .limit(1);
  if (!ent) return null;
  let flags: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(ent.feature_flags || "{}");
    if (parsed && typeof parsed === "object") flags = parsed as Record<string, unknown>;
  } catch {
    flags = {};
  }
  flags.gstRegistrationDate = cleanIso;
  await db
    .update(entities)
    .set({ feature_flags: JSON.stringify(flags) })
    .where(eq(entities.id, entityId));
  return cleanIso;
}

/**
 * Resolves an entity's official GST Registration Date (ISO YYYY-MM-DD).
 * Lookup priority (zero wasted API calls):
 *   1. entities.feature_flags.gstRegistrationDate (cached per entity)
 *   2. ml_registry global_gstin_directory_jsonb[gstin].regDate (shared cache)
 *   3. lookupGstin(gstin) — ONLY once if allowLookup=true & GSTIN_API_KEY is configured,
 *      then persisted permanently into both caches.
 */
export async function resolveEntityGstRegistrationDate(params: {
  entityId?: string | null;
  gstin?: string | null;
  existingFlags?: Record<string, unknown> | null;
  allowLookup?: boolean;
  forceRefresh?: boolean;
}): Promise<{ regDateIso: string; source: "ENTITY_CACHE" | "GLOBAL_CACHE" | "GSTIN_API" | "NONE" }> {
  const cleanGstin = String(params.gstin || "").trim().toUpperCase();

  if (!params.forceRefresh) {
    // 1. Check passed feature_flags object first (0 DB queries)
    const fromPassed = parseGstDateToIso(
      typeof params.existingFlags?.gstRegistrationDate === "string"
        ? params.existingFlags.gstRegistrationDate
        : null
    );
    if (fromPassed) {
      return { regDateIso: fromPassed, source: "ENTITY_CACHE" };
    }

    // 2. Check entity row directly when caller didn't pass existingFlags
    if (params.entityId && !params.existingFlags) {
      const [ent] = await db
        .select({ feature_flags: entities.feature_flags })
        .from(entities)
        .where(eq(entities.id, params.entityId))
        .limit(1);
      if (ent?.feature_flags) {
        try {
          const parsed = JSON.parse(ent.feature_flags) as Record<string, unknown>;
          const fromDb = parseGstDateToIso(
            typeof parsed.gstRegistrationDate === "string" ? parsed.gstRegistrationDate : null
          );
          if (fromDb) {
            return { regDateIso: fromDb, source: "ENTITY_CACHE" };
          }
        } catch {
          // ignore malformed feature_flags JSON
        }
      }
    }

    // 3. Check shared global GSTIN directory JSONB cache
    if (/^[0-9A-Z]{15}$/.test(cleanGstin)) {
      const cached = await readRegDateFromGlobalCache(cleanGstin);
      if (cached) {
        if (params.entityId) {
          await saveEntityGstRegistrationDate(params.entityId, cached).catch(() => undefined);
        }
        return { regDateIso: cached, source: "GLOBAL_CACHE" };
      }
    }
  }

  // 4. On a true cache miss (or explicit forceRefresh), fetch official rgdt from gstinapi.in once
  if (
    params.allowLookup !== false &&
    /^[0-9A-Z]{15}$/.test(cleanGstin) &&
    process.env.GSTIN_API_KEY
  ) {
    const failedAt = NEGATIVE_LOOKUP_CACHE.get(cleanGstin);
    if (!params.forceRefresh && failedAt && Date.now() - failedAt < NEGATIVE_TTL_MS) {
      return { regDateIso: "", source: "NONE" };
    }
    try {
      const apiRes = await lookupGstin(cleanGstin);
      const parsedIso = apiRes.ok ? parseGstDateToIso(apiRes.regDate) : null;
      if (parsedIso) {
        NEGATIVE_LOOKUP_CACHE.delete(cleanGstin);
        if (params.entityId) {
          await saveEntityGstRegistrationDate(params.entityId, parsedIso).catch(() => undefined);
        }
        await mutateMlRegistryJsonLocked<Record<string, Record<string, unknown>>, void>({
          modelKey: "global_gstin_directory_jsonb",
          tuningWindow: "GLOBAL_SUPPORTING_CACHE",
          defaultAccuracyScore: "1.0000",
          parse: (raw) => {
            try {
              const p = JSON.parse(raw || "{}");
              return p && typeof p === "object" ? (p as Record<string, Record<string, unknown>>) : {};
            } catch {
              return {};
            }
          },
          mutate: (cur) => {
            const existing = cur[cleanGstin] && typeof cur[cleanGstin] === "object" ? cur[cleanGstin] : {};
            const next = {
              ...cur,
              [cleanGstin]: {
                ...existing,
                gstin: cleanGstin,
                tradeName: apiRes.tradeName || existing.tradeName || "",
                legalName: apiRes.legalName || existing.legalName || "",
                regDate: parsedIso,
                cachedAt: new Date().toISOString(),
              },
            };
            return { next, samplesTrained: Object.keys(next).length, result: undefined };
          },
        }).catch(() => undefined);
        return { regDateIso: parsedIso, source: "GSTIN_API" };
      }
      NEGATIVE_LOOKUP_CACHE.set(cleanGstin, Date.now());
    } catch {
      NEGATIVE_LOOKUP_CACHE.set(cleanGstin, Date.now());
    }
  }

  return { regDateIso: "", source: "NONE" };
}
