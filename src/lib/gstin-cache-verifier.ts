import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { db, entities, gstinDirectoryCache, partyProfiles } from "@/db";
import { lookupGstin, validateGstinOrPanZeroToken } from "@/lib/gst";
import { mutateMlRegistryJsonLocked } from "@/lib/ml-registry-upsert";

export interface VerifiedGstinResult {
  ok: boolean;
  gstin: string;
  pan: string;
  stateCode: string;
  stateName: string;
  tradeName: string;
  legalName: string;
  address: string;
  pincode: string;
  status: string;
  taxpayerType: string;
  regDate?: string;
  source:
    | "PARTY_PROFILE_DB"
    | "ENTITY_DB"
    | "GSTIN_CACHE_DB"
    | "GSTIN_API_KEY_CACHED"
    | "ZERO_TOKEN_AGENT";
  usedPaidApi: boolean;
  error?: string;
}

/**
 * DB-First, Zero-Duplicate-API GSTIN Verifier:
 * 1. Validates format/checksum/PAN/state offline.
 * 2. Checks `party_profiles` (already created party -> 0 API cost).
 * 3. Checks `entities` (our own companies/branches -> 0 API cost).
 * 4. Checks `gstin_directory_cache` (previously fetched from GST API -> 0 API cost).
 * 5. ONLY on a full DB miss (or `forceRefresh: true`), calls `lookupGstin` (when `GSTIN_API_KEY` is configured)
 *    and permanently caches the result in `gstin_directory_cache` so future bills never hit the API again.
 */
export async function verifyGstinCacheFirst(params: {
  gstin: string;
  tenantId?: string;
  allowPaidApi?: boolean;
  forceRefresh?: boolean;
}): Promise<VerifiedGstinResult> {
  const clean = (params.gstin || "").trim().toUpperCase();
  const offline = validateGstinOrPanZeroToken(clean);

  if (clean.length !== 15 || !offline.ok) {
    return {
      ok: false,
      gstin: clean,
      pan: clean.length >= 12 ? clean.slice(2, 12) : "",
      stateCode: clean.slice(0, 2),
      stateName: offline.stateName || "",
      tradeName: "",
      legalName: "",
      address: "",
      pincode: "",
      status: "Invalid Format",
      taxpayerType: "",
      source: "ZERO_TOKEN_AGENT",
      usedPaidApi: false,
      error: offline.error || "Invalid 15-character GSTIN format",
    };
  }

  if (!params.forceRefresh) {
    // 1. Check permanent GSTIN Directory Cache first (canonical portal data)
    try {
      const [dirHit] = await db
        .select()
        .from(gstinDirectoryCache)
        .where(eq(gstinDirectoryCache.gstin, clean))
        .limit(1);
      if (dirHit) {
        return {
          ok: true,
          gstin: clean,
          pan: dirHit.pan || clean.slice(2, 12),
          stateCode: dirHit.state_code || clean.slice(0, 2),
          stateName: dirHit.state_name || offline.stateName || "",
          tradeName: dirHit.trade_name || dirHit.legal_name || "",
          legalName: dirHit.legal_name || dirHit.trade_name || "",
          address: dirHit.address || "",
          pincode: dirHit.pincode || "",
          status: dirHit.status || "Active",
          taxpayerType: dirHit.taxpayer_type || "",
          source: "GSTIN_CACHE_DB",
          usedPaidApi: false,
        };
      }
    } catch {
      // fall through
    }

    // 2. Check existing Party Profiles strictly within caller's verified tenant (0 API cost, zero cross-tenant leak)
    if (params.tenantId) {
      try {
        const [partyHit] = await db
          .select()
          .from(partyProfiles)
          .where(
            and(
              eq(partyProfiles.tenant_id, params.tenantId),
              sql`upper(trim(coalesce(${partyProfiles.gstin}, ''))) = ${clean}`
            )
          )
          .limit(1);
        if (partyHit) {
          return {
            ok: true,
            gstin: clean,
            pan: partyHit.pan || clean.slice(2, 12),
            stateCode: clean.slice(0, 2),
            stateName: partyHit.state || offline.stateName || "",
            tradeName: partyHit.name || "",
            legalName: partyHit.name || "",
            address: partyHit.address || "",
            pincode: partyHit.pincode || "",
            status: "Existing Party Verified (DB)",
            taxpayerType: partyHit.gst_registration_type || "",
            source: "PARTY_PROFILE_DB",
            usedPaidApi: false,
          };
        }
      } catch {
        // fall through
      }

      // 3. Check existing tenant Entities strictly within caller's verified tenant (0 API cost, zero cross-tenant leak)
      try {
        const [entityHit] = await db
          .select()
          .from(entities)
          .where(
            and(
              eq(entities.tenant_id, params.tenantId),
              sql`upper(trim(coalesce(${entities.gstin}, ''))) = ${clean}`
            )
          )
          .limit(1);
        if (entityHit) {
          return {
            ok: true,
            gstin: clean,
            pan: entityHit.pan_number || clean.slice(2, 12),
            stateCode: entityHit.state_code || clean.slice(0, 2),
            stateName: offline.stateName || "",
            tradeName: entityHit.name || "",
            legalName: entityHit.name || "",
            address: entityHit.address || "",
            pincode: entityHit.pincode || "",
            status: "Own Entity Verified (DB)",
            taxpayerType: "Regular",
            source: "ENTITY_DB",
            usedPaidApi: false,
          };
        }
      } catch {
        // fall through
      }
    }
  }

  // 4. Only call paid GST API on a true miss (and only when allowed + key configured)
  if (params.allowPaidApi !== false && process.env.GSTIN_API_KEY) {
    try {
      const apiRes = await lookupGstin(clean);
      if (apiRes.ok) {
        await db
          .insert(gstinDirectoryCache)
          .values({
            gstin: clean,
            trade_name: apiRes.tradeName || "",
            legal_name: apiRes.legalName || "",
            address: apiRes.address || "",
            state_code: apiRes.stateCode || clean.slice(0, 2),
            state_name: apiRes.stateName || offline.stateName || "",
            pincode: apiRes.pincode || "",
            pan: apiRes.pan || clean.slice(2, 12),
            status: apiRes.status || "Active",
            taxpayer_type: apiRes.taxpayerType || "",
          })
          .onConflictDoUpdate({
            target: gstinDirectoryCache.gstin,
            set: {
              trade_name: apiRes.tradeName || "",
              legal_name: apiRes.legalName || "",
              address: apiRes.address || "",
              state_code: apiRes.stateCode || clean.slice(0, 2),
              state_name: apiRes.stateName || offline.stateName || "",
              pincode: apiRes.pincode || "",
              pan: apiRes.pan || clean.slice(2, 12),
              status: apiRes.status || "Active",
              taxpayer_type: apiRes.taxpayerType || "",
              updated_at: new Date(),
            },
          })
          .catch(() => undefined);

        // Mirror into global PostgreSQL JSONB supporting cache (shared across all users on VPS, separate from accounting tables)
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
            const next = {
              ...cur,
              [clean]: {
                gstin: clean,
                pan: apiRes.pan || clean.slice(2, 12),
                stateCode: apiRes.stateCode || clean.slice(0, 2),
                stateName: apiRes.stateName || offline.stateName || "",
                tradeName: apiRes.tradeName || apiRes.legalName || "",
                legalName: apiRes.legalName || apiRes.tradeName || "",
                address: apiRes.address || "",
                pincode: apiRes.pincode || "",
                status: apiRes.status || "Active",
                taxpayerType: apiRes.taxpayerType || "",
                regDate: apiRes.regDate || "",
                cachedAt: new Date().toISOString(),
              },
            };
            return { next, samplesTrained: Object.keys(next).length, result: undefined };
          },
        }).catch(() => undefined);

        return {
          ok: true,
          gstin: clean,
          pan: apiRes.pan || clean.slice(2, 12),
          stateCode: apiRes.stateCode || clean.slice(0, 2),
          stateName: apiRes.stateName || offline.stateName || "",
          tradeName: apiRes.tradeName || apiRes.legalName || "",
          legalName: apiRes.legalName || apiRes.tradeName || "",
          address: apiRes.address || "",
          pincode: apiRes.pincode || "",
          status: apiRes.status || "Active",
          taxpayerType: apiRes.taxpayerType || "",
          regDate: apiRes.regDate || "",
          source: "GSTIN_API_KEY_CACHED",
          usedPaidApi: true,
        };
      }
    } catch {
      // Fall through cleanly to offline verification
    }
  }

  return {
    ok: true,
    gstin: clean,
    pan: clean.slice(2, 12),
    stateCode: clean.slice(0, 2),
    stateName: offline.stateName || "",
    tradeName: "",
    legalName: "",
    address: "",
    pincode: "",
    status: "Checksum Valid (Offline)",
    taxpayerType: "",
    source: "ZERO_TOKEN_AGENT",
    usedPaidApi: false,
  };
}
