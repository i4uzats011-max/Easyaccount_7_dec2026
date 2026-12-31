export type GstMinPeriodSource = "REG_DATE" | "GSTR2B_LAUNCH" | "GST_LAUNCH";

export const GST_LAUNCH_ISO = "2017-07-01";
export const GST_LAUNCH_IDX = 2017 * 12 + 6; // Jul 2017 (072017)
export const GSTR2B_LAUNCH_ISO = "2020-08-01";
export const GSTR2B_LAUNCH_IDX = 2020 * 12 + 7; // Aug 2020 (082020)

const MONTHS_MAP: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  may: 5,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function isValidGstCalendarDate(y: number, m: number, d: number): boolean {
  if (y < 2017 || y > 2035 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return false;
  }
  const iso = `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  return iso >= GST_LAUNCH_ISO;
}

/**
 * Parses GSTN registration date strings into canonical ISO YYYY-MM-DD.
 * Supports YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY, DDMMYYYY, and "01 Jul 2017".
 */
export function parseGstDateToIso(raw?: string | null): string | null {
  const s = String(raw || "").trim();
  if (!s) return null;

  // YYYY-MM-DD / YYYY/MM/DD (also strips trailing ISO timestamp)
  const ymd = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[T\s].*)?$/);
  if (ymd) {
    const y = Number(ymd[1]);
    const m = Number(ymd[2]);
    const d = Number(ymd[3]);
    return isValidGstCalendarDate(y, m, d)
      ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
      : null;
  }

  // DD/MM/YYYY, DD-MM-YYYY, D-M-YY
  const dmy = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (dmy) {
    const d = Number(dmy[1]);
    const m = Number(dmy[2]);
    let y = Number(dmy[3]);
    if (dmy[3].length === 2) y = y >= 70 ? 1900 + y : 2000 + y;
    return isValidGstCalendarDate(y, m, d)
      ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
      : null;
  }

  // 8-digit DDMMYYYY
  if (/^\d{8}$/.test(s)) {
    const d = Number(s.slice(0, 2));
    const m = Number(s.slice(2, 4));
    const y = Number(s.slice(4, 8));
    return isValidGstCalendarDate(y, m, d)
      ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
      : null;
  }

  // "01 Jul 2017", "15-Aug-2022"
  const dMonY = s.match(/^(\d{1,2})[\s-/]+([a-z]{3})[a-z]*[\s-/]+(\d{2}|\d{4})$/i);
  if (dMonY && MONTHS_MAP[dMonY[2].toLowerCase()]) {
    const d = Number(dMonY[1]);
    const m = MONTHS_MAP[dMonY[2].toLowerCase()];
    const y = dMonY[3].length === 2 ? 2000 + Number(dMonY[3]) : Number(dMonY[3]);
    return isValidGstCalendarDate(y, m, d)
      ? `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`
      : null;
  }

  return null;
}

export function isoToGstDmy(iso?: string | null): string {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${m[3]}-${m[2]}-${m[1].slice(2)}` : String(iso || "");
}

export function mmYyyyToIdx(mmYyyy: string): number | null {
  const clean = String(mmYyyy || "").replace(/\D/g, "");
  if (clean.length !== 6) return null;
  const mm = Number(clean.slice(0, 2));
  const yy = Number(clean.slice(2, 6));
  if (mm < 1 || mm > 12 || yy < 2017 || yy > 2035) return null;
  return yy * 12 + (mm - 1);
}

export function idxToMmYyyy(idx: number): string {
  const y = Math.floor(idx / 12);
  const m = (idx % 12) + 1;
  return `${String(m).padStart(2, "0")}${y}`;
}

export function minGstPeriodIdxFor(
  returnType: string,
  regDateIso?: string | null
): { minIdx: number; minMmYyyy: string; minIsoDate: string; source: GstMinPeriodSource } {
  const is2b = String(returnType || "").toUpperCase().includes("2B");
  let minIdx = is2b ? GSTR2B_LAUNCH_IDX : GST_LAUNCH_IDX;
  let minIsoDate = is2b ? GSTR2B_LAUNCH_ISO : GST_LAUNCH_ISO;
  let source: GstMinPeriodSource = is2b ? "GSTR2B_LAUNCH" : "GST_LAUNCH";

  const cleanReg = parseGstDateToIso(regDateIso);
  if (cleanReg) {
    const ry = Number(cleanReg.slice(0, 4));
    const rm = Number(cleanReg.slice(5, 7));
    const regIdx = ry * 12 + (rm - 1);
    if (regIdx >= minIdx) {
      minIdx = regIdx;
      minIsoDate = cleanReg;
      source = "REG_DATE";
    }
  }

  return { minIdx, minMmYyyy: idxToMmYyyy(minIdx), minIsoDate, source };
}

export function checkPeriodAgainstMinGst(
  retPeriodMmYyyy: string,
  returnType: string,
  regDateIso?: string | null
): {
  allowed: boolean;
  reason?: string;
  minMmYyyy: string;
  minIsoDate: string;
  source: GstMinPeriodSource;
} {
  const meta = minGstPeriodIdxFor(returnType, regDateIso);
  const pIdx = mmYyyyToIdx(retPeriodMmYyyy);
  if (pIdx === null) {
    return {
      allowed: false,
      reason: `Invalid return period "${retPeriodMmYyyy}". Expected MMYYYY format (e.g. 042026).`,
      minMmYyyy: meta.minMmYyyy,
      minIsoDate: meta.minIsoDate,
      source: meta.source,
    };
  }
  if (pIdx < meta.minIdx) {
    const cleanReg = parseGstDateToIso(regDateIso);
    if (meta.source === "REG_DATE" && cleanReg) {
      return {
        allowed: false,
        reason: `Blocked: period ${retPeriodMmYyyy} is before your GST Registration Date (${isoToGstDmy(cleanReg)}). Earliest allowed period is ${meta.minMmYyyy}.`,
        minMmYyyy: meta.minMmYyyy,
        minIsoDate: meta.minIsoDate,
        source: meta.source,
      };
    }
    if (meta.source === "GSTR2B_LAUNCH") {
      return {
        allowed: false,
        reason: `Blocked: period ${retPeriodMmYyyy} is before August 2020 (082020) when GSTR-2B launched. Use GSTR-2A for earlier periods.`,
        minMmYyyy: meta.minMmYyyy,
        minIsoDate: meta.minIsoDate,
        source: meta.source,
      };
    }
    return {
      allowed: false,
      reason: `Blocked: period ${retPeriodMmYyyy} is before GST rollout (July 2017 / 072017).`,
      minMmYyyy: meta.minMmYyyy,
      minIsoDate: meta.minIsoDate,
      source: meta.source,
    };
  }
  return {
    allowed: true,
    minMmYyyy: meta.minMmYyyy,
    minIsoDate: meta.minIsoDate,
    source: meta.source,
  };
}
