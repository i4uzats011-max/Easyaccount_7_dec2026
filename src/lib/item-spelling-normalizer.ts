import { stripSpecialCharsClean } from "@/lib/unit-conversion";

/**
 * Tier-1 SAFE Spelling Normalization Dictionary for Indian ERP / Tally Stock Items.
 * Strictly includes unambiguous orthographic/spelling variants ONLY (NEVER merges distinct
 * products like "AIR DRYER" vs "AIR FRYER", "CONNECTOR" vs "CONTACTOR", "USB A" vs "USB C",
 * or different numbers/sizes/wattages/model codes!).
 */
const SAFE_SPELLING_MAP: Record<string, string> = {
  // Common Indian trade & English spelling typos
  ASSESSORIES: "ACCESSORIES",
  ASSESORIES: "ACCESSORIES",
  ACCESORIES: "ACCESSORIES",
  ACCESSORY: "ACCESSORIES",
  ADAPTOR: "ADAPTER",
  ADEPTER: "ADAPTER",
  ADAPTR: "ADAPTER",
  ALUMINIUM: "ALUMINUM",
  ALUMINIUN: "ALUMINUM",
  BATTRY: "BATTERY",
  BATERY: "BATTERY",
  BATTEREY: "BATTERY",
  CABEL: "CABLE",
  CABLES: "CABLE",
  CHARGR: "CHARGER",
  CHAGER: "CHARGER",
  CHRG: "CHARGER",
  FRESHNER: "FRESHENER",
  FREASHNER: "FRESHENER",
  AIRPOD: "AIRPODS",
  ANTENA: "ANTENNA",
  ANTEENNA: "ANTENNA",
  COLLER: "COOLER",
  EARPHON: "EARPHONE",
  EARFONE: "EARPHONE",
  HEDPHONE: "HEADPHONE",
  HEADPHON: "HEADPHONE",
  BLUTOOTH: "BLUETOOTH",
  BLUETOTH: "BLUETOOTH",
  CONECTOR: "CONNECTOR",
  CONECTER: "CONNECTOR",
  CYLENDER: "CYLINDER",
  CYLINDR: "CYLINDER",
  CENTRE: "CENTER",
  COLOUR: "COLOR",
  FITING: "FITTING",
  FITTINGS: "FITTING",
  PARTS: "PART",
  PUMPS: "PUMP",
  SWITCHS: "SWITCH",
  MIRRORS: "MIRROR",
  NEPOLIAN: "NAPOLEON",
  PADDEL: "PADDLE",
  PLASTC: "PLASTIC",
  PLASTIK: "PLASTIC",
  RECHARGABLE: "RECHARGEABLE",
  SPARES: "SPARE",
  STANDS: "STAND",
  RUBER: "RUBBER",
  RUBBR: "RUBBER",
  GLAS: "GLASS",
  HOLDERES: "HOLDER",
  MTRS: "MTR",
  METER: "MTR",
  METERS: "MTR",
};

/**
 * Returns a clean, human-readable canonical stock item name with:
 * - Tally disambiguation underscores/hyphens/punctuation stripped
 * - Multiple spaces collapsed
 * - Unambiguous spelling typos corrected via `SAFE_SPELLING_MAP`
 * Numeric tokens, sizes, voltages, wattages, and model codes stay 100% untouched.
 */
export function normalizeStockItemCanonicalName(raw: string): string {
  const cleaned = stripSpecialCharsClean(raw || "");
  if (!cleaned) return "";
  const tokens = cleaned.split(/\s+/).map((tok) => {
    const up = tok.toUpperCase();
    return SAFE_SPELLING_MAP[up] ?? up;
  });
  return tokens.join(" ").trim();
}

/**
 * Stable case-insensitive merge key for Tier-1 safe deduplication.
 * Guarantees "CAR ACCESSORIES__", "Car Accessories", "CAR-ACCESSORIES", and
 * "3D PRINTER ASSESSORIES" / "3D PRINTER ACCESSORIES" collapse to ONE key
 * without ever colliding distinct models or numbers.
 */
export function canonicalStockMergeKey(raw: string): string {
  return normalizeStockItemCanonicalName(raw).toUpperCase();
}
