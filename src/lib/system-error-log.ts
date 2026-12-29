import "server-only";
import { eq } from "drizzle-orm";
import { db, mlModelRegistry } from "@/db";
import { mutateMlRegistryJsonLocked } from "./ml-registry-upsert";
import {
  DEFAULT_ERROR_ADAPTIVE_RULES,
  learnFromSystemErrorLog,
  upsertErrorEntry,
  type ErrorLogMlModelState,
  type SystemErrorEntry,
  type SystemErrorLogDocument,
} from "./system-error-ml-core";

export function getErrorLogKey(tenantId?: string | null): string {
  const scope = tenantId && /^[0-9a-f-]{36}$/i.test(tenantId) ? tenantId : "global";
  return `system_error_log:${scope}`;
}

export function getErrorMlModelKey(tenantId?: string | null): string {
  const scope = tenantId && /^[0-9a-f-]{36}$/i.test(tenantId) ? tenantId : "global";
  return `system_error_ml_model:${scope}`;
}

function parseErrorDoc(raw: string | null | undefined): SystemErrorLogDocument {
  if (!raw) return { updatedAt: "", totalEventsLogged: 0, entries: [] };
  try {
    const parsed = JSON.parse(raw) as Partial<SystemErrorLogDocument>;
    return {
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
      totalEventsLogged: Number(parsed.totalEventsLogged || 0),
      entries: Array.isArray(parsed.entries) ? parsed.entries : [],
    };
  } catch {
    return { updatedAt: "", totalEventsLogged: 0, entries: [] };
  }
}

function parseErrorModelState(
  raw: string | null | undefined,
  modelKey: string
): ErrorLogMlModelState | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ErrorLogMlModelState>;
    if (!parsed || !parsed.adaptiveRules) return null;
    return {
      modelKey,
      version: Number(parsed.version || 1),
      trainedAt: typeof parsed.trainedAt === "string" ? parsed.trainedAt : "",
      totalEventsLogged: Number(parsed.totalEventsLogged || 0),
      uniqueFingerprints: Number(parsed.uniqueFingerprints || 0),
      openCount: Number(parsed.openCount || 0),
      learnedCount: Number(parsed.learnedCount || 0),
      resolvedCount: Number(parsed.resolvedCount || 0),
      lastLearnedFromCount: Number(parsed.lastLearnedFromCount || 0),
      playbookAccuracyPct: Number(parsed.playbookAccuracyPct || 90),
      categoryCounts: parsed.categoryCounts || {},
      adaptiveRules: { ...DEFAULT_ERROR_ADAPTIVE_RULES, ...parsed.adaptiveRules },
      learnedInsights: Array.isArray(parsed.learnedInsights) ? parsed.learnedInsights : [],
      topRecurringPatterns: Array.isArray(parsed.topRecurringPatterns) ? parsed.topRecurringPatterns : [],
    };
  } catch {
    return null;
  }
}

/**
 * Fire-and-forget safe error recorder. Scrubs all credentials/tokens/OTPs,
 * deduplicates recurring root causes by fingerprint, and never throws.
 */
export async function logSystemErrorSafe(input: {
  tenantId?: string | null;
  source: string;
  message: unknown;
  httpStatus?: number;
  errorCode?: string;
  context?: unknown;
}): Promise<{ entry: SystemErrorEntry; deduplicated: boolean } | null> {
  try {
    const msg =
      typeof input.message === "string"
        ? input.message
        : input.message instanceof Error
          ? input.message.message
          : String(input.message ?? "Unknown system failure");
    if (!msg.trim()) return null;

    const modelKey = getErrorLogKey(input.tenantId);
    return await mutateMlRegistryJsonLocked<
      SystemErrorLogDocument,
      { entry: SystemErrorEntry; deduplicated: boolean }
    >({
      modelKey,
      tuningWindow: "SYSTEM_ERROR_LOG_ROLLING_300",
      defaultAccuracyScore: "1.0000",
      parse: parseErrorDoc,
      mutate: (current) => {
        const up = upsertErrorEntry(current, {
          source: input.source,
          message: msg,
          httpStatus: input.httpStatus,
          errorCode: input.errorCode,
          context: input.context,
        });
        return {
          next: up.nextDoc,
          samplesTrained: up.nextDoc.totalEventsLogged,
          result: { entry: up.entry, deduplicated: up.deduplicated },
        };
      },
    });
  } catch {
    return null;
  }
}

export async function getSystemErrorLogReport(tenantId?: string | null): Promise<{
  entries: SystemErrorEntry[];
  learnedModel: ErrorLogMlModelState;
  summary: {
    totalEventsLogged: number;
    uniqueFingerprints: number;
    openCount: number;
    learnedCount: number;
    resolvedCount: number;
    criticalCount: number;
    pendingLearning: number;
  };
}> {
  const logKey = getErrorLogKey(tenantId);
  const mlKey = getErrorMlModelKey(tenantId);

  const [logRow, mlRow] = await Promise.all([
    db
      .select({ parameters_json: mlModelRegistry.parameters_json })
      .from(mlModelRegistry)
      .where(eq(mlModelRegistry.model_key, logKey))
      .limit(1)
      .then((r) => r[0]),
    db
      .select({ parameters_json: mlModelRegistry.parameters_json, version: mlModelRegistry.version })
      .from(mlModelRegistry)
      .where(eq(mlModelRegistry.model_key, mlKey))
      .limit(1)
      .then((r) => r[0]),
  ]);

  const doc = parseErrorDoc(logRow?.parameters_json);
  const persistedMl = parseErrorModelState(mlRow?.parameters_json, mlKey);
  const learnedModel: ErrorLogMlModelState =
    persistedMl ?? learnFromSystemErrorLog(doc, { modelKey: mlKey, version: 0 }).nextState;

  let openCount = 0;
  let learnedCount = 0;
  let resolvedCount = 0;
  let criticalCount = 0;
  for (const e of doc.entries) {
    if (e.status === "OPEN") openCount += 1;
    else if (e.status === "LEARNED") learnedCount += 1;
    else resolvedCount += 1;
    if (e.severity === "CRITICAL" && e.status !== "RESOLVED") criticalCount += 1;
  }

  return {
    entries: doc.entries,
    learnedModel,
    summary: {
      totalEventsLogged: doc.totalEventsLogged,
      uniqueFingerprints: doc.entries.length,
      openCount,
      learnedCount,
      resolvedCount,
      criticalCount,
      pendingLearning: Math.max(0, doc.totalEventsLogged - (persistedMl?.lastLearnedFromCount || 0)),
    },
  };
}

/**
 * Trains the continuous-learning Error ML model from the tenant's logged failures
 * and updates adaptive rules + marks indexed entries as LEARNED.
 */
export async function trainErrorLogMlModel(tenantId?: string | null): Promise<{
  learnedModel: ErrorLogMlModelState;
  entries: SystemErrorEntry[];
}> {
  const logKey = getErrorLogKey(tenantId);
  const mlKey = getErrorMlModelKey(tenantId);

  const [priorRow] = await db
    .select({ parameters_json: mlModelRegistry.parameters_json })
    .from(mlModelRegistry)
    .where(eq(mlModelRegistry.model_key, mlKey))
    .limit(1);
  const priorState = parseErrorModelState(priorRow?.parameters_json, mlKey);

  const trained = await mutateMlRegistryJsonLocked<
    SystemErrorLogDocument,
    { learnedModel: ErrorLogMlModelState; entries: SystemErrorEntry[] }
  >({
    modelKey: logKey,
    tuningWindow: "SYSTEM_ERROR_LOG_ROLLING_300",
    parse: parseErrorDoc,
    mutate: (current) => {
      const { nextState, updatedEntries } = learnFromSystemErrorLog(current, {
        ...priorState,
        modelKey: mlKey,
      });
      return {
        next: {
          updatedAt: new Date().toISOString(),
          totalEventsLogged: current.totalEventsLogged,
          entries: updatedEntries,
        },
        samplesTrained: current.totalEventsLogged,
        accuracyScore: (nextState.playbookAccuracyPct / 100).toFixed(4),
        result: { learnedModel: nextState, entries: updatedEntries },
      };
    },
  });

  await mutateMlRegistryJsonLocked<ErrorLogMlModelState | null, void>({
    modelKey: mlKey,
    tuningWindow: "CONTINUOUS_ERROR_LEARNING",
    defaultAccuracyScore: (trained.learnedModel.playbookAccuracyPct / 100).toFixed(4),
    parse: (raw) => parseErrorModelState(raw, mlKey),
    mutate: () => ({
      next: trained.learnedModel,
      samplesTrained: trained.learnedModel.totalEventsLogged,
      accuracyScore: (trained.learnedModel.playbookAccuracyPct / 100).toFixed(4),
      result: undefined,
    }),
  });

  return trained;
}

/**
 * Marks an error fingerprint RESOLVED with a human-verified fix note and immediately retrains the ML playbook.
 */
export async function resolveSystemErrorAndLearn(params: {
  tenantId?: string | null;
  fingerprint: string;
  resolutionNote?: string;
}): Promise<{
  found: boolean;
  learnedModel: ErrorLogMlModelState;
  entries: SystemErrorEntry[];
}> {
  const logKey = getErrorLogKey(params.tenantId);
  const nowIso = new Date().toISOString();
  const note = (params.resolutionNote || "").trim().slice(0, 300);

  const found = await mutateMlRegistryJsonLocked<SystemErrorLogDocument, boolean>({
    modelKey: logKey,
    tuningWindow: "SYSTEM_ERROR_LOG_ROLLING_300",
    parse: parseErrorDoc,
    mutate: (current) => {
      const idx = current.entries.findIndex((e) => e.fingerprint === params.fingerprint);
      if (idx < 0) return { skipWrite: true, result: false };
      const nextEntries = [...current.entries];
      nextEntries[idx] = {
        ...nextEntries[idx],
        status: "RESOLVED",
        resolvedAt: nowIso,
        resolutionNote: note || nextEntries[idx].resolutionNote || "Marked resolved by user",
      };
      return {
        next: {
          ...current,
          updatedAt: nowIso,
          entries: nextEntries,
        },
        result: true,
      };
    },
  });

  const retrained = await trainErrorLogMlModel(params.tenantId);
  return { found, ...retrained };
}
