/**
 * OWASP CWE-1236 CSV / Excel Formula Injection sanitizer.
 * Neutralizes leading =, +, -, @, tab, or CR triggers while preserving valid negative numbers.
 */
export function csvSafeCell(val: unknown): string {
  if (val === null || val === undefined) return '""';
  const raw = typeof val === "object" ? JSON.stringify(val) : String(val);
  const trimmed = raw.trim();
  const isNegativeNumber = /^-\d+(?:\.\d+)?$/.test(trimmed);
  const safe = /^[=+\-@\t\r]/.test(raw) && !isNegativeNumber ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function buildSafeCsv(headers: string[], rows: Array<Array<unknown>>): string {
  return (
    "\uFEFF" +
    [headers.map(csvSafeCell).join(","), ...rows.map((r) => r.map(csvSafeCell).join(","))].join("\n")
  );
}
