import "server-only";
import {
  computeEwayValidityDays,
  getLocalPinCoordHint,
  haversineKm,
  indianPincodeToState,
  isValidIndianPincode,
  normalizePincode,
} from "./pincode-utils";

export interface PinLocationResolved {
  pincode: string;
  lat: number;
  lon: number;
  label: string;
  precision: "EXACT_PIN" | "PIN_PREFIX";
}

export interface PinDistanceResult {
  ok: boolean;
  fromPincode: string;
  toPincode: string;
  distanceKm: number;
  validityDays: number;
  odcValidityDays: number;
  fromPlace: string;
  toPlace: string;
  fromStateCode?: number;
  fromStateName?: string;
  toStateCode?: number;
  toStateName?: string;
  source: "SAME_PINCODE" | "OSRM_ROAD" | "HAVERSINE_PIN" | "PIN_PREFIX_FALLBACK";
  calculatedAt: string;
  error?: string;
}

const pinLocationCache = new Map<string, { value: PinLocationResolved; ts: number }>();
const distanceCache = new Map<string, { value: PinDistanceResult; ts: number }>();
const CACHE_TTL_MS = 1000 * 60 * 60 * 12; // 12 hours
const MAX_PIN_CACHE = 4_000;
const MAX_DIST_CACHE = 8_000;

function setBoundedCache<T>(map: Map<string, { value: T; ts: number }>, key: string, value: T, maxSize: number) {
  const now = Date.now();
  if (map.size >= maxSize) {
    for (const [k, v] of map) {
      if (now - v.ts >= CACHE_TTL_MS) map.delete(k);
    }
    if (map.size >= maxSize) {
      const drop = Math.max(1, Math.floor(maxSize * 0.25));
      let i = 0;
      for (const k of map.keys()) {
        map.delete(k);
        if (++i >= drop) break;
      }
    }
  }
  map.set(key, { value, ts: now });
}

async function fetchNominatimPin(pin: string): Promise<{ lat: number; lon: number; label: string } | null> {
  try {
    const url = `https://nominatim.openstreetmap.org/search?postalcode=${encodeURIComponent(
      pin
    )}&countrycodes=in&format=json&limit=1`;
    const res = await fetch(url, {
      headers: {
        "User-Agent": "EasyAccountERP/1.0 (ewaybill-distance-lookup)",
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(2500),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const rows = (await res.json().catch(() => null)) as
      | Array<{ lat?: string; lon?: string; display_name?: string }>
      | null;
    const top = Array.isArray(rows) ? rows[0] : null;
    if (!top?.lat || !top?.lon) return null;
    const lat = Number(top.lat);
    const lon = Number(top.lon);
    // Sanity check Indian bounding box
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || lat < 6 || lat > 38 || lon < 67 || lon > 98) {
      return null;
    }
    const parts = String(top.display_name || "")
      .split(",")
      .map((s) => s.trim())
      .filter((s) => s && !/^\d{6}$/.test(s) && s.toLowerCase() !== "india");
    const label = parts.slice(0, 2).join(", ") || `PIN ${pin}`;
    return { lat, lon, label };
  } catch {
    return null;
  }
}

async function fetchIndiaPostLabel(pin: string): Promise<string | null> {
  try {
    const res = await fetch(`https://api.postalpincode.in/pincode/${encodeURIComponent(pin)}`, {
      signal: AbortSignal.timeout(2200),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const data = (await res.json().catch(() => null)) as
      | Array<{
          Status?: string;
          PostOffice?: Array<{ Name?: string; District?: string; State?: string }>;
        }>
      | null;
    const po = data?.[0]?.Status === "Success" ? data[0].PostOffice?.[0] : null;
    if (!po) return null;
    const city = po.District || po.Name || "";
    const state = po.State || "";
    return [city, state].filter(Boolean).join(", ") || null;
  } catch {
    return null;
  }
}

export async function resolvePinLocation(
  rawPin: string,
  bypassCache = false
): Promise<PinLocationResolved | null> {
  const pin = normalizePincode(rawPin);
  if (!isValidIndianPincode(pin)) return null;

  if (!bypassCache) {
    const cached = pinLocationCache.get(pin);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.value;
    }
  }

  const [geo, postLabel] = await Promise.all([fetchNominatimPin(pin), fetchIndiaPostLabel(pin)]);
  const fallback = getLocalPinCoordHint(pin);

  let resolved: PinLocationResolved | null = null;
  if (geo) {
    resolved = {
      pincode: pin,
      lat: geo.lat,
      lon: geo.lon,
      label: postLabel || geo.label,
      precision: "EXACT_PIN",
    };
  } else if (fallback) {
    resolved = {
      pincode: pin,
      lat: fallback.lat,
      lon: fallback.lon,
      label: postLabel || fallback.label,
      precision: "PIN_PREFIX",
    };
  }

  if (resolved) {
    setBoundedCache(pinLocationCache, pin, resolved, MAX_PIN_CACHE);
  }
  return resolved;
}

async function fetchOsrmRoadKm(
  from: { lat: number; lon: number },
  to: { lat: number; lon: number }
): Promise<number | null> {
  try {
    const url = `https://router.project-osrm.org/route/v1/driving/${from.lon},${from.lat};${to.lon},${to.lat}?overview=false`;
    const res = await fetch(url, {
      signal: AbortSignal.timeout(2800),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const json = (await res.json().catch(() => null)) as
      | { code?: string; routes?: Array<{ distance?: number }> }
      | null;
    const meters = json?.code === "Ok" ? json.routes?.[0]?.distance : undefined;
    if (typeof meters !== "number" || !Number.isFinite(meters) || meters <= 0) return null;
    return Math.max(1, Math.round(meters / 1000));
  } catch {
    return null;
  }
}

export async function calculatePinToPinDistance(
  rawFromPin: string | number | undefined | null,
  rawToPin: string | number | undefined | null,
  options?: { bypassCache?: boolean; isOdc?: boolean }
): Promise<PinDistanceResult> {
  const fromPin = normalizePincode(rawFromPin);
  const toPin = normalizePincode(rawToPin);
  const nowIso = new Date().toISOString();

  if (!isValidIndianPincode(fromPin) || !isValidIndianPincode(toPin)) {
    return {
      ok: false,
      fromPincode: fromPin,
      toPincode: toPin,
      distanceKm: 0,
      validityDays: 1,
      odcValidityDays: 1,
      fromPlace: "",
      toPlace: "",
      source: "PIN_PREFIX_FALLBACK",
      calculatedAt: nowIso,
      error: "Both From PIN and To PIN must be valid 6-digit Indian pincodes (e.g. 110001, 400001).",
    };
  }

  const cacheKey = `${fromPin}->${toPin}${options?.isOdc ? ":odc" : ""}`;
  if (!options?.bypassCache) {
    const cached = distanceCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < CACHE_TTL_MS) {
      return cached.value;
    }
  }

  const [fromLoc, toLoc] = await Promise.all([
    resolvePinLocation(fromPin, options?.bypassCache),
    resolvePinLocation(toPin, options?.bypassCache),
  ]);

  const fromPinState = indianPincodeToState(fromPin);
  const toPinState = indianPincodeToState(toPin);

  if (fromPin === toPin) {
    const sameResult: PinDistanceResult = {
      ok: true,
      fromPincode: fromPin,
      toPincode: toPin,
      distanceKm: 5,
      validityDays: 1,
      odcValidityDays: 1,
      fromPlace: fromLoc?.label || `PIN ${fromPin}`,
      toPlace: toLoc?.label || `PIN ${toPin}`,
      fromStateCode: fromPinState?.stateCode,
      fromStateName: fromPinState?.stateName,
      toStateCode: toPinState?.stateCode,
      toStateName: toPinState?.stateName,
      source: "SAME_PINCODE",
      calculatedAt: nowIso,
    };
    setBoundedCache(distanceCache, cacheKey, sameResult, MAX_DIST_CACHE);
    return sameResult;
  }

  if (!fromLoc || !toLoc) {
    return {
      ok: false,
      fromPincode: fromPin,
      toPincode: toPin,
      distanceKm: 0,
      validityDays: 1,
      odcValidityDays: 1,
      fromPlace: fromLoc?.label || "",
      toPlace: toLoc?.label || "",
      source: "PIN_PREFIX_FALLBACK",
      calculatedAt: nowIso,
      error: "Could not resolve coordinates for one or both PIN codes.",
    };
  }

  let distanceKm: number | null = null;
  let source: PinDistanceResult["source"] = "PIN_PREFIX_FALLBACK";

  // Same exact coords (e.g. two PINs mapped to same 3-digit hub) -> use direct city fallback or OSRM if exact
  const roadKm = await fetchOsrmRoadKm(fromLoc, toLoc);
  if (roadKm !== null && (fromLoc.precision === "EXACT_PIN" || toLoc.precision === "EXACT_PIN" || roadKm >= 5)) {
    distanceKm = roadKm;
    source = "OSRM_ROAD";
  } else {
    const airKm = haversineKm(fromLoc.lat, fromLoc.lon, toLoc.lat, toLoc.lon);
    if (airKm < 1) {
      distanceKm = Math.max(8, Math.min(30, (Math.abs(Number(fromPin.slice(3)) - Number(toPin.slice(3))) % 20) + 8));
    } else {
      distanceKm = Math.max(5, Math.round(airKm * 1.24));
    }
    source =
      fromLoc.precision === "EXACT_PIN" && toLoc.precision === "EXACT_PIN"
        ? "HAVERSINE_PIN"
        : "PIN_PREFIX_FALLBACK";
  }

  const result: PinDistanceResult = {
    ok: true,
    fromPincode: fromPin,
    toPincode: toPin,
    distanceKm,
    validityDays: computeEwayValidityDays(distanceKm, options?.isOdc),
    odcValidityDays: computeEwayValidityDays(distanceKm, true),
    fromPlace: fromLoc.label,
    toPlace: toLoc.label,
    fromStateCode: fromPinState?.stateCode,
    fromStateName: fromPinState?.stateName,
    toStateCode: toPinState?.stateCode,
    toStateName: toPinState?.stateName,
    source,
    calculatedAt: nowIso,
  };

  setBoundedCache(distanceCache, cacheKey, result, MAX_DIST_CACHE);
  return result;
}
