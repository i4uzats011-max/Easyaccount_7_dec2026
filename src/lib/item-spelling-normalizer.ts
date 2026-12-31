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
 * Strips ONLY unambiguous irrelevant line-item serial/index prefixes
 * (e.g. "1. ", "02) ", "Sr 3 - ", "S.No. 4: ", "SL-12 ", "#5 ", "12 | ")
 * while 100% preserving genuine product specifications such as model numbers,
 * sizes, wattages, voltages, dimensions, grades ("3D PRINTER", "12V 2A",
 * "100x50MM", "SS-304", "USB 3.0", "A4 PAPER", "500ML", "2025 MODEL").
 */
export function stripIrrelevantSerialPrefix(raw: string): {
  cleaned: string;
  strippedPrefix: string;
} {
  const original = String(raw || "").replace(/\s+/g, " ").trim();
  if (!original) return { cleaned: "", strippedPrefix: "" };

  let s = original;
  let stripped = "";

  // Explicit serial/line labels: "Sr. No. 12:", "SL#4 -", "SL-12 ", "S.No 3.", "Line 5:", "Item No. 2 -"
  const labeled = s.match(/^(?:(?:sr|sl|s|sno|srno|line|item)\.?\s*(?:no\.?|#|[-–—])?\s*\d{1,4}\s*[:.)\-–—|/]?\s+)(.+)$/i);
  if (labeled && labeled[1].trim().length >= 3) {
    stripped = s.slice(0, s.length - labeled[1].length).trim();
    s = labeled[1].trim();
  }

  // Punctuated leading index: "1. WIDGET", "02) CABLE", "3 - ADAPTER", "#4 CHARGER", "12| MOTOR"
  if (!stripped) {
    const idx = s.match(/^(?:#\s*\d{1,4}\s*[:.)\-–—|]?\s*|\d{1,4}\s*(?:\)|\.|:|\||[–—]|-\s+)\s*)(.+)$/);
    // Guard: don't strip decimal specs like "1.5MM WIRE" or "2.4GHZ" or "3.0 CABLE"
    if (idx && !/^\d/.test(idx[1]) && idx[1].trim().length >= 3) {
      stripped = s.slice(0, s.length - idx[1].length).trim();
      s = idx[1].trim();
    }
  }

  // Leading bare serial separated by double-space/tab/pipe (handled earlier if spaces collapsed — check raw tabs/pipe)
  if (!stripped && /^\d{1,3}(?:\t|\s{2,}|\s*\|\s*)\D/.test(String(raw || "").trim())) {
    const m = String(raw || "").trim().match(/^(\d{1,3}(?:\t|\s{2,}|\s*\|\s*))(.+)$/);
    if (m && m[2].trim().length >= 3) {
      stripped = m[1].trim();
      s = m[2].replace(/\s+/g, " ").trim();
    }
  }

  // Trailing stray OCR bracketed serial artifact e.g. " [line 3]" or " (sr 4)"
  const trail = s.match(/^(.+?)\s+(?:\[(?:sr|sl|line)\.?\s*\d{1,4}\]|\((?:sr|sl|line)\.?\s*\d{1,4}\))$/i);
  if (trail && trail[1].trim().length >= 3) {
    s = trail[1].trim();
  }

  return { cleaned: s, strippedPrefix: stripped };
}

/**
 * Returns a clean, human-readable canonical stock item name with:
 * - Irrelevant leading serial/index prefixes stripped (specs preserved!)
 * - Tally disambiguation underscores/hyphens/punctuation stripped
 * - Multiple spaces collapsed
 * - Unambiguous spelling typos corrected via `SAFE_SPELLING_MAP`
 * Numeric tokens, sizes, voltages, wattages, and model codes stay 100% untouched.
 */
export function normalizeStockItemCanonicalName(raw: string): string {
  const { cleaned: deSerialized } = stripIrrelevantSerialPrefix(raw || "");
  const cleaned = stripSpecialCharsClean(deSerialized || raw || "");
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
