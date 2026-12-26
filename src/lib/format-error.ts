/**
 * Formats unknown API / Zod / runtime error payloads into readable single-line strings
 * so UI banners never display "[object Object]".
 */
export function formatApiError(raw: unknown, fallback = "Request failed"): string {
  if (!raw) return fallback;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed && trimmed !== "[object Object]" ? trimmed : fallback;
  }
  if (raw instanceof Error) {
    const msg = raw.message?.trim();
    return msg && msg !== "[object Object]" ? msg : fallback;
  }
  if (typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.message === "string" && obj.message.trim() && obj.message !== "[object Object]") {
      return obj.message.trim();
    }
    if (typeof obj.error === "string" && obj.error.trim() && obj.error !== "[object Object]") {
      return obj.error.trim();
    }
    const parts: string[] = [];
    if (Array.isArray(obj.formErrors)) {
      for (const fe of obj.formErrors) {
        if (typeof fe === "string" && fe.trim()) parts.push(fe.trim());
      }
    }
    if (obj.fieldErrors && typeof obj.fieldErrors === "object") {
      for (const [field, msgs] of Object.entries(obj.fieldErrors as Record<string, unknown>)) {
        if (Array.isArray(msgs) && msgs.length > 0) {
          parts.push(`${field}: ${msgs.filter((m) => typeof m === "string").join(", ")}`);
        } else if (typeof msgs === "string" && msgs.trim()) {
          parts.push(`${field}: ${msgs.trim()}`);
        }
      }
    }
    if (parts.length > 0) return parts.slice(0, 4).join(" | ");
    try {
      const serialized = JSON.stringify(obj);
      if (serialized && serialized !== "{}") return serialized.slice(0, 260);
    } catch {
      // ignore circular structures
    }
  }
  return fallback;
}
