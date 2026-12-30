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
