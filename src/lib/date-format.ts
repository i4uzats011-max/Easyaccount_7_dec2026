/**
 * Global ERP Date Display Format: DD-MM-YY (IST / Asia/Kolkata)
 *
 * Storage, HTML5 <input type="date">, API queries, SQL sorting, and statutory
 * GST/NIC JSON payloads stay in their required ISO/portal formats.
 * Use these helpers everywhere dates are rendered to users.
 */
export const GLOBAL_DATE_FORMAT = "DD-MM-YY" as const;

const IST_OFFSET_MS = 330 * 60_000;

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function twoDigitYear(year: number): string {
  return String(Math.abs(year) % 100).padStart(2, "0");
}

/**
 * Formats ISO dates (`YYYY-MM-DD`), timestamps (`YYYY-MM-DDTHH:mm...`),
 * `DD-MM-YYYY`, `DD/MM/YYYY`, `DD-MM-YY`, or `Date` objects into `DD-MM-YY`.
 * Timestamps and `Date` objects are converted to IST (Asia/Kolkata, UTC+5:30).
 */
export function formatDateDdMmYy(
  raw: string | Date | null | undefined,
  fallback = ""
): string {
  if (raw === null || raw === undefined) return fallback;

  if (raw instanceof Date) {
    if (!Number.isFinite(raw.getTime())) return fallback;
    const ist = new Date(raw.getTime() + IST_OFFSET_MS);
    return `${pad2(ist.getUTCDate())}-${pad2(ist.getUTCMonth() + 1)}-${twoDigitYear(ist.getUTCFullYear())}`;
  }

  const s = String(raw).trim();
  if (!s) return fallback;

  // Already DD-MM-YY or DD/MM/YY
  const dmy2 = s.match(/^(\d{2})[-/](\d{2})[-/](\d{2})$/);
  if (dmy2) return `${dmy2[1]}-${dmy2[2]}-${dmy2[3]}`;

  // Date-only ISO YYYY-MM-DD (avoid timezone shift!)
  const ymd = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (ymd) {
    return `${pad2(Number(ymd[3]))}-${pad2(Number(ymd[2]))}-${twoDigitYear(Number(ymd[1]))}`;
  }

  // Full timestamp (contains time / Z / offset) -> convert to IST
  if (/^\d{4}-\d{2}-\d{2}[T\s]/.test(s)) {
    const parsed = Date.parse(s);
    if (Number.isFinite(parsed)) {
      const ist = new Date(parsed + IST_OFFSET_MS);
      return `${pad2(ist.getUTCDate())}-${pad2(ist.getUTCMonth() + 1)}-${twoDigitYear(ist.getUTCFullYear())}`;
    }
    const lead = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (lead) return `${lead[3]}-${lead[2]}-${twoDigitYear(Number(lead[1]))}`;
  }

  // DD-MM-YYYY or DD/MM/YYYY
  const dmy4 = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})$/);
  if (dmy4) {
    return `${pad2(Number(dmy4[1]))}-${pad2(Number(dmy4[2]))}-${twoDigitYear(Number(dmy4[3]))}`;
  }

  // Compact 8-digit DDMMYYYY
  const dmy8 = s.match(/^(\d{2})(\d{2})(\d{4})$/);
  if (dmy8) {
    return `${dmy8[1]}-${dmy8[2]}-${twoDigitYear(Number(dmy8[3]))}`;
  }

  return s;
}

/**
 * Formats an ISO timestamp / Date into `DD-MM-YY HH:mm IST`.
 */
export function formatDateTimeDdMmYyIst(
  raw: string | Date | null | undefined,
  fallback = ""
): string {
  if (raw === null || raw === undefined) return fallback;
  const ms = raw instanceof Date ? raw.getTime() : Date.parse(String(raw));
  if (!Number.isFinite(ms)) return formatDateDdMmYy(raw, fallback);
  const ist = new Date(ms + IST_OFFSET_MS);
  return `${pad2(ist.getUTCDate())}-${pad2(ist.getUTCMonth() + 1)}-${twoDigitYear(ist.getUTCFullYear())} ${pad2(ist.getUTCHours())}:${pad2(ist.getUTCMinutes())} IST`;
}

/**
 * Parses `DD-MM-YY`, `DD/MM/YY`, `DD-MM-YYYY`, `DD/MM/YYYY`, or `YYYY-MM-DD`
 * back into canonical ISO `YYYY-MM-DD` for DB/API/input[type=date].
 */
export function parseDdMmYyToIso(raw: string): string | null {
  const s = String(raw || "").trim();
  if (!s) return null;

  const ymd = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (ymd) {
    const y = Number(ymd[1]), m = Number(ymd[2]), d = Number(ymd[3]);
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${pad2(m)}-${pad2(d)}`;
    }
    return null;
  }

  const dmy = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/);
  if (dmy) {
    const d = Number(dmy[1]), m = Number(dmy[2]);
    let y = Number(dmy[3]);
    if (dmy[3].length === 2) y = y >= 70 ? 1900 + y : 2000 + y;
    if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
      return `${y}-${pad2(m)}-${pad2(d)}`;
    }
  }
  return null;
}

const SMART_MONTH_MAP: Record<string, number> = {
  ja: 1, jan: 1, january: 1,
  fe: 2, feb: 2, february: 2,
  mr: 3, ma: 3, mar: 3, march: 3,
  ap: 4, apr: 4, april: 4,
  my: 5, may: 5,
  jn: 6, ju: 6, jun: 6, june: 6,
  jl: 7, jul: 7, july: 7,
  au: 8, aug: 8, august: 8,
  se: 9, sep: 9, sept: 9, september: 9,
  oc: 10, oct: 10, october: 10,
  no: 11, nov: 11, november: 11,
  de: 12, dec: 12, december: 12,
};

const SHORT_MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function expandYear2(raw: string): number {
  const n = Number(raw);
  if (raw.length === 2) return n >= 70 ? 1900 + n : 2000 + n;
  return n;
}

function validIsoOrNull(y: number, m: number, d: number): string | null {
  if (y < 1990 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${pad2(m)}-${pad2(d)}`;
}

function monthBoundaryIso(y: number, m: number, role: "from" | "to"): string | null {
  if (y < 1990 || y > 2100 || m < 1 || m > 12) return null;
  const day = role === "from" ? 1 : new Date(Date.UTC(y, m, 0)).getUTCDate();
  return validIsoOrNull(y, m, day);
}

/**
 * Smart Tally-style period date parser.
 * - Month+Year shorthand ("AP 21", "apr 21", "ap21", "FE 24", "04-21", "4/2021", "2021-04"):
 *   - role="from" -> 1st day of month (e.g. "AP 21" => "2021-04-01")
 *   - role="to"   -> exact last day of month (e.g. "AP 21" => "2021-04-30", "FE 24" => "2024-02-29")
 * - Bare month ("ap", "apr", "dec") infers Indian FY year from referenceIso (or current IST date).
 * - FY shorthand ("FY 21-22", "21-22", "2021-22") -> From "2021-04-01", To "2022-03-31".
 * - Full dates ("1-4-21", "01/04/2021", "1 apr 21", "2021-04-01", "010421", "01042021") -> exact ISO.
 */
export function parseSmartPeriodDate(
  raw: string,
  role: "from" | "to",
  referenceIso?: string
): { iso: string; isMonthShorthand: boolean } | null {
  const s = String(raw || "").trim();
  if (!s) return null;

  // Determine default Indian FY start year (e.g. Dec 2026 => 2026, so Apr-Dec=2026, Jan-Mar=2027)
  let fyStartYear: number;
  if (referenceIso && /^\d{4}-\d{2}-\d{2}$/.test(referenceIso)) {
    const ry = Number(referenceIso.slice(0, 4));
    const rm = Number(referenceIso.slice(5, 7));
    fyStartYear = rm >= 4 ? ry : ry - 1;
  } else {
    const ist = new Date(Date.now() + IST_OFFSET_MS);
    fyStartYear = ist.getUTCMonth() >= 3 ? ist.getUTCFullYear() : ist.getUTCFullYear() - 1;
  }

  // 1. FY shorthand: "FY 21-22", "fy21-22", "21-22", "2021-22", "2021-2022"
  const fyM = s.match(/^(?:fy\s*)?(\d{2}|\d{4})\s*[-/]\s*(\d{2}|\d{4})$/i);
  if (fyM) {
    const y1 = expandYear2(fyM[1]);
    const y2 = fyM[2].length === 2 && fyM[1].length === 4
      ? Math.floor(y1 / 100) * 100 + Number(fyM[2])
      : expandYear2(fyM[2]);
    if (y2 === y1 + 1 && y1 >= 1990 && y1 <= 2099) {
      return {
        iso: role === "from" ? `${y1}-04-01` : `${y2}-03-31`,
        isMonthShorthand: false,
      };
    }
  }

  // 2. ISO full date: YYYY-MM-DD
  const ymd = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
  if (ymd) {
    const iso = validIsoOrNull(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]));
    return iso ? { iso, isMonthShorthand: false } : null;
  }

  // 3. Full numeric DMY: 1-4-21, 01/04/2021, 1.4.21
  const dmy = s.match(/^(\d{1,2})[-/.\s](\d{1,2})[-/.\s](\d{2}|\d{4})$/);
  if (dmy) {
    const iso = validIsoOrNull(expandYear2(dmy[3]), Number(dmy[2]), Number(dmy[1]));
    return iso ? { iso, isMonthShorthand: false } : null;
  }

  // 4. Compact 6-digit DDMMYY or 8-digit DDMMYYYY
  const compact = s.match(/^(\d{2})(\d{2})(\d{2}|\d{4})$/);
  if (compact) {
    const iso = validIsoOrNull(expandYear2(compact[3]), Number(compact[2]), Number(compact[1]));
    return iso ? { iso, isMonthShorthand: false } : null;
  }

  // 5. Text day-month-year: "1 apr 21", "30-Apr-2021", "1ap21"
  const dmyTxt = s.match(/^(\d{1,2})[-/.\s]*([a-zA-Z]{2,9})[-/.\s]*(\d{2}|\d{4})$/);
  if (dmyTxt) {
    const m = SMART_MONTH_MAP[dmyTxt[2].toLowerCase()];
    if (m) {
      const iso = validIsoOrNull(expandYear2(dmyTxt[3]), m, Number(dmyTxt[1]));
      return iso ? { iso, isMonthShorthand: false } : null;
    }
  }

  // 6. Month + Year shorthand: "AP 21", "apr 21", "ap21", "APR-2021", "ap/21", "FE24"
  const myTxt = s.match(/^([a-zA-Z]{2,9})[-/.\s']*(\d{2}|\d{4})$/);
  if (myTxt) {
    const m = SMART_MONTH_MAP[myTxt[1].toLowerCase()];
    if (m) {
      const iso = monthBoundaryIso(expandYear2(myTxt[2]), m, role);
      return iso ? { iso, isMonthShorthand: true } : null;
    }
  }

  // 7. Numeric Month + Year: "04-21", "4/21", "04 2021", "4/2021"
  const myNum = s.match(/^(\d{1,2})[-/.\s](\d{2}|\d{4})$/);
  if (myNum && Number(myNum[1]) >= 1 && Number(myNum[1]) <= 12) {
    const iso = monthBoundaryIso(expandYear2(myNum[2]), Number(myNum[1]), role);
    return iso ? { iso, isMonthShorthand: true } : null;
  }

  // 8. ISO Year-Month: "2021-04", "2021/4"
  const ymIso = s.match(/^(\d{4})[-/.\s](\d{1,2})$/);
  if (ymIso && Number(ymIso[2]) >= 1 && Number(ymIso[2]) <= 12) {
    const iso = monthBoundaryIso(Number(ymIso[1]), Number(ymIso[2]), role);
    return iso ? { iso, isMonthShorthand: true } : null;
  }

  // 9. Bare day + month: "1 apr", "15-05", "15/4"
  const dmTxt = s.match(/^(\d{1,2})[-/.\s]*([a-zA-Z]{2,9})$/);
  if (dmTxt) {
    const m = SMART_MONTH_MAP[dmTxt[2].toLowerCase()];
    if (m) {
      const y = m >= 4 ? fyStartYear : fyStartYear + 1;
      const iso = validIsoOrNull(y, m, Number(dmTxt[1]));
      return iso ? { iso, isMonthShorthand: false } : null;
    }
  }

  // 10. Bare month name/prefix: "ap", "apr", "dec", "ja"
  const bare = s.toLowerCase();
  if (SMART_MONTH_MAP[bare]) {
    const m = SMART_MONTH_MAP[bare];
    const y = m >= 4 ? fyStartYear : fyStartYear + 1;
    const iso = monthBoundaryIso(y, m, role);
    return iso ? { iso, isMonthShorthand: true } : null;
  }

  return null;
}

/**
 * Formats ISO `YYYY-MM-DD` as readable `01 Apr 2021`.
 */
export function formatDateLongDdMmmYyyy(iso: string | null | undefined): string {
  const s = String(iso || "").trim();
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return formatDateDdMmYy(s);
  const mm = Number(m[2]);
  if (mm < 1 || mm > 12) return formatDateDdMmYy(s);
  return `${m[3]} ${SHORT_MONTH_NAMES[mm - 1]} ${m[1]}`;
}
