import type { GstReconMlWeights } from "./gst-recon-ml";

export type SystemErrorCategory =
  | "GST_API_AUTH"
  | "GST_RECON_MISMATCH"
  | "EWAY_VALIDATION"
  | "VOUCHER_BALANCE_TAX"
  | "DB_SCHEMA_QUERY"
  | "XML_IMPORT_PARSE"
  | "UI_RUNTIME"
  | "AUTH_RBAC"
  | "NETWORK_TIMEOUT"
  | "UNHANDLED_SYSTEM";

export type SystemErrorSeverity = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
export type SystemErrorStatus = "OPEN" | "LEARNED" | "RESOLVED";

export interface SystemErrorEntry {
  fingerprint: string;
  category: SystemErrorCategory;
  severity: SystemErrorSeverity;
  status: SystemErrorStatus;
  source: string;
  httpStatus?: number;
  errorCode?: string;
  message: string;
  contextSummary: string;
  occurrenceCount: number;
  firstSeenAt: string;
  lastSeenAt: string;
  rootCause: string;
  howToFix: string;
  resolutionNote?: string;
  resolvedAt?: string;
  learnedAt?: string;
  learnedAdjustment?: string;
}

export interface ErrorPatternInsight {
  fingerprint: string;
  category: SystemErrorCategory;
  severity: SystemErrorSeverity;
  hits: number;
  source: string;
  rootCause: string;
  howToFix: string;
  mlActionTaken: string;
  status: SystemErrorStatus;
}

export interface ErrorLogAdaptiveRules {
  gstFuzzyBoost: number; // +0..+6 added to invFuzzyWeight
  dateSlackBoost: number; // -4..0 applied to dateProximityWeight when lag errors spike
  amountProximityBoost: number; // +0..+4 added when rounding/head-swap errors spike
  reviewThresholdShift: number; // -5..+5 confidence shift
  gspWindowGuardDays: number; // e.g., 30 days on GST portal range calls
  autoRetrySafeCategories: SystemErrorCategory[];
  authAlertActive: boolean;
  schemaAlertActive: boolean;
}

export interface ErrorLogMlModelState {
  modelKey: string;
  version: number;
  trainedAt: string;
  totalEventsLogged: number;
  uniqueFingerprints: number;
  openCount: number;
  learnedCount: number;
  resolvedCount: number;
  lastLearnedFromCount: number;
  playbookAccuracyPct: number;
  categoryCounts: Partial<Record<SystemErrorCategory, number>>;
  adaptiveRules: ErrorLogAdaptiveRules;
  learnedInsights: string[];
  topRecurringPatterns: ErrorPatternInsight[];
}

export interface SystemErrorLogDocument {
  updatedAt: string;
  totalEventsLogged: number;
  entries: SystemErrorEntry[];
}

export const DEFAULT_ERROR_ADAPTIVE_RULES: ErrorLogAdaptiveRules = {
  gstFuzzyBoost: 0,
  dateSlackBoost: 0,
  amountProximityBoost: 0,
  reviewThresholdShift: 0,
  gspWindowGuardDays: 30,
  autoRetrySafeCategories: ["NETWORK_TIMEOUT"],
  authAlertActive: false,
  schemaAlertActive: false,
};

/**
 * Strips passwords, API keys, bearer tokens, cookies, OTPs, and connection URLs before persisting.
 */
export function scrubSensitiveText(raw: unknown, maxLen = 400): string {
  let s = typeof raw === "string" ? raw : raw instanceof Error ? raw.message : String(raw ?? "");
  s = s
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/(postgres(?:ql)?:\/\/)[^@\s]+@/gi, "$1[REDACTED]@")
    .replace(
      /((?:password|passwd|pwd|api[_-]?key|secret|token|otp|cookie|authorization|x-api-key|einv_password|ewb_password|gstin_password)["']?\s*[:=]\s*["']?)[^\s"',;&}]+/gi,
      "$1[REDACTED]"
    )
    .replace(/\b\d{6}\b(?=\s*(?:otp|pin|verify))/gi, "[REDACTED]")
    .replace(/\s+/g, " ")
    .trim();
  return s.length > maxLen ? `${s.slice(0, maxLen - 1)}…` : s;
}

export function sanitizeContextSummary(ctx: unknown, maxLen = 280): string {
  if (!ctx || typeof ctx !== "object") return "";
  const blockedKeyRe = /(pass|pwd|secret|token|key|otp|cookie|auth|credential|enc|header)/i;
  const parts: string[] = [];
  for (const [k, v] of Object.entries(ctx as Record<string, unknown>)) {
    if (blockedKeyRe.test(k)) continue;
    if (v === undefined || v === null || v === "") continue;
    const val = scrubSensitiveText(
      typeof v === "object" ? JSON.stringify(v) : String(v),
      80
    );
    parts.push(`${k}=${val}`);
    if (parts.join("; ").length > maxLen) break;
  }
  const out = parts.join("; ");
  return out.length > maxLen ? `${out.slice(0, maxLen - 1)}…` : out;
}

export function classifySystemError(input: {
  source?: string;
  message: string;
  httpStatus?: number;
  errorCode?: string;
}): {
  category: SystemErrorCategory;
  severity: SystemErrorSeverity;
  rootCause: string;
  howToFix: string;
} {
  const src = (input.source || "").toLowerCase();
  const msg = (input.message || "").toLowerCase();
  const code = (input.errorCode || "").toLowerCase();
  const combined = `${src} ${code} ${msg}`;
  const st = input.httpStatus ?? 0;

  if (
    /(postgres|drizzle|relation .* does not exist|column .* does not exist|syntax error at or near|deadlock|constraint|foreign key|unique violation|22p02|42p01|42703|53000)/.test(
      combined
    )
  ) {
    return {
      category: "DB_SCHEMA_QUERY",
      severity: "CRITICAL",
      rootCause: "PostgreSQL schema mismatch, constraint violation, invalid UUID, or query failure.",
      howToFix:
        "Check table/column name against src/db/schema.ts, validate UUID parameters before querying, and verify DB health/quotas.",
    };
  }

  if (
    /chunkloaderror|loading chunk|dynamically imported module|hydration|cannot read properties|undefined is not a function/.test(
      combined
    ) ||
    src.startsWith("ui:") ||
    src.includes("error.tsx")
  ) {
    return {
      category: "UI_RUNTIME",
      severity: /chunkloaderror|loading chunk/i.test(combined) ? "MEDIUM" : "HIGH",
      rootCause: /chunkloaderror|loading chunk/i.test(combined)
        ? "Stale browser JS chunk after a VPS deployment."
        : "Client React render or runtime exception.",
      howToFix:
        "Hard refresh browser (Ctrl+Shift+R). If recurring, inspect stack trace source component and add null-guard / fallback.",
    };
  }

  if (
    /eway|e-way|ewb|part[- ]?b|transporter|vehicle|pin.?to.?pin|distance|irn|einvoice|e-invoice/.test(
      combined
    )
  ) {
    return {
      category: "EWAY_VALIDATION",
      severity: st >= 500 ? "HIGH" : "MEDIUM",
      rootCause: /vehicle|part[- ]?b/.test(combined)
        ? "NIC E-Way Bill Part-B vehicle/transporter field failed validation."
        : /pincode|distance|pin/.test(combined)
          ? "Invalid pincode or distance calculation error."
          : /duplicate|already generated/.test(combined)
            ? "Document already has an active E-Way Bill / IRN on NIC portal."
            : "NIC E-Way / E-Invoice pre-flight or portal validation error.",
      howToFix:
        "Verify Transporter ID (15-char) or Vehicle No., 6-digit pincodes, HSN codes, and document date (DD/MM/YYYY). For BOE imports ensure Document No.=BOE No. and Document Date=BOE Date.",
    };
  }

  if (
    /(gstinapi|gsp|gst portal|gstr|ims|30.?day|ret.?period|api.?key|before gst reg|registration date|otp required|invalid session|auth token|save nic api)/.test(
      combined
    )
  ) {
    const isWindowErr = /30.?day|date range|before.*reg|launch date|pre-reg/.test(combined);
    return {
      category: "GST_API_AUTH",
      severity: isWindowErr ? "MEDIUM" : /credential|otp|auth|token|api.?key|401/.test(combined) ? "HIGH" : "MEDIUM",
      rootCause: isWindowErr
        ? "GST API call requested a period outside the 30-day window or before entity GST Registration Date."
        : /credential|otp|auth|token|api.?key|401|password/.test(combined)
          ? "GST/GSP API credentials, session token, or OTP authentication failed or expired."
          : "Upstream GST portal / GSP sync returned an error.",
      howToFix: isWindowErr
        ? "Keep API fetch windows within 30 days and >= the entity GST Registration Date shown in GST Exchange."
        : "Open GST Exchange → verify saved GST Portal Username / E-Way API User & Key → refresh OTP/session before re-syncing.",
    };
  }

  if (
    /(recon|mismatch|head swap|tax_rate|missing_boe|port_code|invoice_no_mismatch|taxable_mismatch|period_mismatch|gstin_mismatch)/.test(
      combined
    )
  ) {
    return {
      category: "GST_RECON_MISMATCH",
      severity: /head swap|gstin_mismatch|missing_boe/.test(combined) ? "HIGH" : "MEDIUM",
      rootCause: /head swap/.test(combined)
        ? "IGST vs CGST+SGST tax head swap between Books and GST Portal."
        : /missing_boe|port_code/.test(combined)
          ? "Import purchase missing mandatory BOE No., BOE Date, or 6-char Port Code."
          : /invoice_no/.test(combined)
            ? "Invoice number FY prefix/slash format differs from GST Portal."
            : "Recurring GST Books vs Portal reconciliation exception pattern.",
      howToFix:
        "Review ML Exceptions heading-wise tab → align GSTIN / invoice prefix / BOE & Port Code / tax heads, then retrain GST Recon ML.",
    };
  }

  if (
    /(debit.*credit|unbalanced|trial balance|round.?off|tax split|assessable|gst amount|voucher_type|duplicate voucher)/.test(
      combined
    )
  ) {
    return {
      category: "VOUCHER_BALANCE_TAX",
      severity: "HIGH",
      rootCause: "Double-entry balancing, tax split, or voucher schema validation failed.",
      howToFix:
        "Verify Dr = Cr, check GST rate/head split (intra vs inter-state), and confirm mandatory voucher header fields.",
    };
  }

  if (/(xml|encoding|utf-16|parse error|unexpected token|malformed|tally export|invalid json)/.test(combined)) {
    return {
      category: "XML_IMPORT_PARSE",
      severity: "MEDIUM",
      rootCause: "Uploaded XML/JSON payload had malformed syntax, unexpected encoding, or missing tags.",
      howToFix:
        "Re-export clean XML from Tally (disable corrupt characters) or inspect the failing line/tag in upload preview.",
    };
  }

  if (st === 401 || st === 403 || /\b(unauthorized|forbidden|rbac|permission denied)\b/.test(combined)) {
    return {
      category: "AUTH_RBAC",
      severity: "LOW",
      rootCause: "Session expired or user lacks required role/branch RBAC permission.",
      howToFix:
        "Confirm user is signed in and has posting/branch access for the target entity in User & Role settings.",
    };
  }

  if (
    st === 408 ||
    st === 429 ||
    st === 502 ||
    st === 503 ||
    st === 504 ||
    /(timeout|etimedout|econnreset|econnrefused|fetch failed|network error|rate limit|socket hang up)/.test(
      combined
    )
  ) {
    return {
      category: "NETWORK_TIMEOUT",
      severity: st >= 500 || /timeout|econnrefused/.test(combined) ? "HIGH" : "MEDIUM",
      rootCause: "Temporary network timeout, upstream rate limit, or gateway interruption.",
      howToFix:
        "Retry after a few seconds. If persistent, check upstream API status and PM2 / Nginx logs on the VPS.",
    };
  }

  return {
    category: "UNHANDLED_SYSTEM",
    severity: st >= 500 ? "CRITICAL" : "HIGH",
    rootCause: "Unexpected application error not yet mapped to a specific subsystem.",
    howToFix:
      "Inspect the source route and message, record a resolution note once fixed so the ML playbook learns it.",
  };
}

function fnv1aHex(str: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i += 1) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

export function buildErrorFingerprint(input: {
  category: SystemErrorCategory;
  source: string;
  errorCode?: string;
  message: string;
}): string {
  const normMsg = (input.message || "")
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "<uuid>")
    .replace(/\b\d{4}-\d{2}-\d{2}\b/g, "<date>")
    .replace(/\b\d{2}[-/]\d{2}[-/]\d{4}\b/g, "<date>")
    .replace(/\b[0-9]{2}[a-z]{5}[0-9]{4}[a-z][0-9a-z]z[0-9a-z]\b/gi, "<gstin>")
    .replace(/\b\d{4,}\b/g, "<num>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
  const normSrc = (input.source || "unknown").toLowerCase().replace(/[0-9a-f-]{36}/g, "<id>").slice(0, 80);
  const normCode = (input.errorCode || "").toLowerCase().slice(0, 32);
  return `err_${fnv1aHex(`${input.category}|${normSrc}|${normCode}|${normMsg}`)}`;
}

export function upsertErrorEntry(
  doc: SystemErrorLogDocument,
  input: {
    source: string;
    message: string;
    httpStatus?: number;
    errorCode?: string;
    context?: unknown;
    nowIso?: string;
    maxEntries?: number;
  }
): { nextDoc: SystemErrorLogDocument; entry: SystemErrorEntry; deduplicated: boolean } {
  const nowIso = input.nowIso ?? new Date().toISOString();
  const maxEntries = input.maxEntries ?? 300;
  const cleanMsg = scrubSensitiveText(input.message || "Unknown error");
  const cleanSource = scrubSensitiveText(input.source || "unknown", 100);
  const cleanCode = input.errorCode ? scrubSensitiveText(input.errorCode, 40) : undefined;
  const cleanCtx = sanitizeContextSummary(input.context);

  const classified = classifySystemError({
    source: cleanSource,
    message: cleanMsg,
    httpStatus: input.httpStatus,
    errorCode: cleanCode,
  });
  const fingerprint = buildErrorFingerprint({
    category: classified.category,
    source: cleanSource,
    errorCode: cleanCode,
    message: cleanMsg,
  });

  const existingIdx = doc.entries.findIndex((e) => e.fingerprint === fingerprint);
  let entry: SystemErrorEntry;
  let deduplicated = false;
  let nextEntries: SystemErrorEntry[];

  if (existingIdx >= 0) {
    deduplicated = true;
    const prev = doc.entries[existingIdx];
    entry = {
      ...prev,
      occurrenceCount: prev.occurrenceCount + 1,
      lastSeenAt: nowIso,
      message: cleanMsg,
      contextSummary: cleanCtx || prev.contextSummary,
      httpStatus: input.httpStatus ?? prev.httpStatus,
      // Re-open if a previously RESOLVED error comes back!
      status: prev.status === "RESOLVED" ? "OPEN" : prev.status,
    };
    nextEntries = [...doc.entries];
    nextEntries[existingIdx] = entry;
  } else {
    entry = {
      fingerprint,
      category: classified.category,
      severity: classified.severity,
      status: "OPEN",
      source: cleanSource,
      httpStatus: input.httpStatus,
      errorCode: cleanCode,
      message: cleanMsg,
      contextSummary: cleanCtx,
      occurrenceCount: 1,
      firstSeenAt: nowIso,
      lastSeenAt: nowIso,
      rootCause: classified.rootCause,
      howToFix: classified.howToFix,
    };
    nextEntries = [entry, ...doc.entries];
  }

  // Keep most recent / highest-frequency fingerprints bounded
  nextEntries.sort((a, b) => {
    const aOpen = a.status === "OPEN" ? 1 : 0;
    const bOpen = b.status === "OPEN" ? 1 : 0;
    if (aOpen !== bOpen) return bOpen - aOpen;
    return b.lastSeenAt.localeCompare(a.lastSeenAt);
  });
  if (nextEntries.length > maxEntries) {
    nextEntries = nextEntries.slice(0, maxEntries);
  }

  return {
    deduplicated,
    entry,
    nextDoc: {
      updatedAt: nowIso,
      totalEventsLogged: (doc.totalEventsLogged || 0) + 1,
      entries: nextEntries,
    },
  };
}

/**
 * Continuous-learning trainer: inspects all logged system error fingerprints + human resolution notes
 * and emits adaptive ML rules, recurring root-cause patterns, and concrete adjustments for GST Recon ML.
 */
export function learnFromSystemErrorLog(
  doc: SystemErrorLogDocument,
  priorState?: Partial<ErrorLogMlModelState> | null
): { nextState: ErrorLogMlModelState; updatedEntries: SystemErrorEntry[] } {
  const nowIso = new Date().toISOString();
  const categoryCounts: Partial<Record<SystemErrorCategory, number>> = {};
  let openCount = 0;
  let learnedCount = 0;
  let resolvedCount = 0;

  let invNoiseHits = 0;
  let lagHits = 0;
  let headSwapOrRoundingHits = 0;
  let authHits = 0;
  let schemaHits = 0;
  let timeoutHits = 0;
  let resolvedWithNote = 0;
  let totalWithActionableFix = 0;

  const updatedEntries: SystemErrorEntry[] = doc.entries.map((e) => {
    const hits = Math.max(1, e.occurrenceCount || 1);
    categoryCounts[e.category] = (categoryCounts[e.category] || 0) + hits;

    if (e.howToFix && e.howToFix.length > 10) totalWithActionableFix += 1;
    if (e.category === "GST_RECON_MISMATCH") {
      if (/prefix|slash|invoice_no|inv format|format/i.test(`${e.message} ${e.rootCause}`)) invNoiseHits += hits;
      if (/period|timing|cutoff|lag/i.test(`${e.message} ${e.rootCause}`)) lagHits += hits;
      if (/head swap|rounding|tax_rate|taxable/i.test(`${e.message} ${e.rootCause}`)) headSwapOrRoundingHits += hits;
    }
    if (e.category === "GST_API_AUTH") authHits += hits;
    if (e.category === "DB_SCHEMA_QUERY") schemaHits += hits;
    if (e.category === "NETWORK_TIMEOUT") timeoutHits += hits;

    let mlAdj = e.learnedAdjustment;
    if (e.category === "GST_RECON_MISMATCH" && /prefix|invoice_no/i.test(`${e.message} ${e.rootCause}`)) {
      mlAdj = "Boosted fuzzy invoice matching weight for GST Recon";
    } else if (e.category === "GST_RECON_MISMATCH" && /period|timing/i.test(`${e.message} ${e.rootCause}`)) {
      mlAdj = "Relaxed date-proximity penalty for cross-month matches";
    } else if (e.category === "GST_RECON_MISMATCH" && /head swap|rounding/i.test(`${e.message} ${e.rootCause}`)) {
      mlAdj = "Boosted amount-proximity weight to catch head-swap pairs";
    } else if (e.category === "GST_API_AUTH") {
      mlAdj = "Tightened 30-day window & credential health alert";
    } else if (e.category === "NETWORK_TIMEOUT") {
      mlAdj = "Marked safe for automatic retry backoff";
    } else if (e.category === "DB_SCHEMA_QUERY") {
      mlAdj = "Raised CRITICAL schema monitoring flag";
    } else if (e.resolutionNote) {
      mlAdj = `Captured human fix note into playbook`;
    }

    if (e.status === "RESOLVED") {
      resolvedCount += 1;
      if (e.resolutionNote) resolvedWithNote += 1;
      return { ...e, learnedAt: e.learnedAt || nowIso, learnedAdjustment: mlAdj };
    }
    if (e.status === "OPEN") {
      learnedCount += 1;
      return {
        ...e,
        status: "LEARNED" as SystemErrorStatus,
        learnedAt: nowIso,
        learnedAdjustment: mlAdj || "Indexed into error pattern model",
      };
    }
    learnedCount += 1;
    return { ...e, learnedAt: e.learnedAt || nowIso, learnedAdjustment: mlAdj };
  });

  // After learning pass, openCount counts truly unresolved entries still needing human fix
  for (const e of updatedEntries) {
    if (e.status === "OPEN") openCount += 1;
  }

  const gstFuzzyBoost = Math.min(6, invNoiseHits >= 1 ? Math.ceil(Math.min(invNoiseHits, 12) / 2) : 0);
  const dateSlackBoost = -Math.min(4, lagHits >= 1 ? Math.ceil(Math.min(lagHits, 8) / 2) : 0);
  const amountProximityBoost = Math.min(4, headSwapOrRoundingHits >= 1 ? Math.ceil(Math.min(headSwapOrRoundingHits, 8) / 2) : 0);
  const reviewThresholdShift = invNoiseHits + lagHits >= 3 ? -3 : 0;

  const autoRetrySafeCategories: SystemErrorCategory[] = ["NETWORK_TIMEOUT"];
  const adaptiveRules: ErrorLogAdaptiveRules = {
    gstFuzzyBoost,
    dateSlackBoost,
    amountProximityBoost,
    reviewThresholdShift,
    gspWindowGuardDays: 30,
    autoRetrySafeCategories,
    authAlertActive: authHits >= 2,
    schemaAlertActive: schemaHits >= 1,
  };

  const learnedInsights: string[] = [];
  if (gstFuzzyBoost > 0) {
    learnedInsights.push(
      `Invoice prefix/format errors seen (${invNoiseHits}×) → ML boosted fuzzy invoice weight by +${gstFuzzyBoost}.`
    );
  }
  if (dateSlackBoost < 0) {
    learnedInsights.push(
      `Cross-period timing errors seen (${lagHits}×) → ML softened date penalty by ${dateSlackBoost} to catch late filings.`
    );
  }
  if (amountProximityBoost > 0) {
    learnedInsights.push(
      `Tax head-swap / rounding errors seen (${headSwapOrRoundingHits}×) → ML boosted amount weight by +${amountProximityBoost}.`
    );
  }
  if (reviewThresholdShift < 0) {
    learnedInsights.push(
      `Recurring pairing friction detected → ML review threshold tuned ${reviewThresholdShift}% to surface more candidate pairs.`
    );
  }
  if (authHits > 0) {
    learnedInsights.push(
      `GST API / Auth failures logged (${authHits}×) → ${adaptiveRules.authAlertActive ? "ALERT ACTIVE: check saved GSP creds & 30-day window." : "monitoring credential health."}`
    );
  }
  if (schemaHits > 0) {
    learnedInsights.push(
      `CRITICAL DB/Schema failures logged (${schemaHits}×) → flagged for immediate developer inspection.`
    );
  }
  if (timeoutHits > 0) {
    learnedInsights.push(
      `Network/timeout errors logged (${timeoutHits}×) → classified as retry-safe transient events.`
    );
  }
  if (resolvedWithNote > 0) {
    learnedInsights.push(
      `${resolvedWithNote} human-verified resolution note(s) absorbed into the self-learning playbook.`
    );
  }
  if (learnedInsights.length === 0) {
    learnedInsights.push("Clean slate — zero recurring failures logged yet. ML guardrails are active and monitoring.");
  }

  const topRecurringPatterns: ErrorPatternInsight[] = [...updatedEntries]
    .sort((a, b) => b.occurrenceCount - a.occurrenceCount || b.lastSeenAt.localeCompare(a.lastSeenAt))
    .slice(0, 10)
    .map((e) => ({
      fingerprint: e.fingerprint,
      category: e.category,
      severity: e.severity,
      hits: e.occurrenceCount,
      source: e.source,
      rootCause: e.rootCause,
      howToFix: e.resolutionNote ? `Verified Fix: ${e.resolutionNote} | ${e.howToFix}` : e.howToFix,
      mlActionTaken: e.learnedAdjustment || "Tracked in ML error telemetry",
      status: e.status,
    }));

  const uniqueCount = updatedEntries.length;
  const resolvedBonus = uniqueCount > 0 ? (resolvedCount / uniqueCount) * 8 : 0;
  const coverage = uniqueCount > 0 ? (totalWithActionableFix / uniqueCount) * 88 : 92;
  const playbookAccuracyPct = Number(Math.min(99.5, Math.max(70, coverage + resolvedBonus)).toFixed(1));

  const nextState: ErrorLogMlModelState = {
    modelKey: priorState?.modelKey || "system_error_ml_model",
    version: (priorState?.version || 0) + 1,
    trainedAt: nowIso,
    totalEventsLogged: doc.totalEventsLogged || 0,
    uniqueFingerprints: uniqueCount,
    openCount,
    learnedCount,
    resolvedCount,
    lastLearnedFromCount: doc.totalEventsLogged || 0,
    playbookAccuracyPct,
    categoryCounts,
    adaptiveRules,
    learnedInsights,
    topRecurringPatterns,
  };

  return { nextState, updatedEntries };
}

/**
 * Applies adaptive rules learned from the System Error Log directly onto GST Recon ML weights.
 */
export function applyErrorLogAdjustmentsToGstWeights(
  base: GstReconMlWeights,
  rules?: ErrorLogAdaptiveRules | null
): GstReconMlWeights {
  if (!rules) return base;
  return {
    ...base,
    invFuzzyWeight: Math.min(36, Math.max(20, base.invFuzzyWeight + (rules.gstFuzzyBoost || 0))),
    dateProximityWeight: Math.min(12, Math.max(4, base.dateProximityWeight + (rules.dateSlackBoost || 0))),
    amountProximityWeight: Math.min(28, Math.max(18, base.amountProximityWeight + (rules.amountProximityBoost || 0))),
    reviewThreshold: Math.min(62, Math.max(48, base.reviewThreshold + (rules.reviewThresholdShift || 0))),
  };
}
