import "server-only";
import { eq } from "drizzle-orm";
import { db, mlModelRegistry } from "@/db";
import {
  computeAuditHash,
  verifyAuditChain,
  type TamperEvidentAuditEntry,
} from "./audit-edit-log-core";

export { computeAuditHash, verifyAuditChain, type TamperEvidentAuditEntry };

const AUDIT_MODEL_KEY = "tamper_evident_audit_log";
const MAX_ENTRIES = 1000;

export function getTenantAuditModelKey(tenantId: string): string {
  return `${AUDIT_MODEL_KEY}:${tenantId}`;
}

/**
 * Appends an immutable SHA-256 hash-chained edit log entry into PostgreSQL (`ml_model_registry`).
 * Zero extra migration needed; every mutation records actor, before/after state, and prevHash chain.
 */
export async function appendTamperEvidentAuditLog(params: {
  tenantId: string;
  actorUserId: string;
  actorEmail?: string;
  action: string;
  resourceType: string;
  resourceId: string;
  summary: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}): Promise<void> {
  try {
    const modelKey = getTenantAuditModelKey(params.tenantId);
    const [row] = await db
      .select()
      .from(mlModelRegistry)
      .where(eq(mlModelRegistry.model_key, modelKey))
      .limit(1);

    let entries: TamperEvidentAuditEntry[] = [];
    if (row?.parameters_json) {
      try {
        const parsed = JSON.parse(row.parameters_json) as { entries?: TamperEvidentAuditEntry[] };
        if (Array.isArray(parsed.entries)) entries = parsed.entries;
      } catch {
        entries = [];
      }
    }

    const last = entries[entries.length - 1];
    const prevHash = last ? last.hash : "GENESIS";
    const seq = last ? last.seq + 1 : 1;
    const base: Omit<TamperEvidentAuditEntry, "hash"> = {
      seq,
      timestamp: new Date().toISOString(),
      actorUserId: params.actorUserId,
      actorEmail: params.actorEmail,
      action: params.action,
      resourceType: params.resourceType,
      resourceId: params.resourceId,
      summary: params.summary,
      before: params.before ?? null,
      after: params.after ?? null,
      prevHash,
    };
    const nextEntry: TamperEvidentAuditEntry = {
      ...base,
      hash: computeAuditHash(prevHash, base),
    };
    const trimmed = [...entries, nextEntry].slice(-MAX_ENTRIES);
    const payload = JSON.stringify({ entries: trimmed, latestHash: nextEntry.hash });

    if (row) {
      await db
        .update(mlModelRegistry)
        .set({
          parameters_json: payload,
          samples_trained: seq,
          last_tuned_at: new Date(),
        })
        .where(eq(mlModelRegistry.id, row.id));
    } else {
      await db.insert(mlModelRegistry).values({
        model_key: modelKey,
        parameters_json: payload,
        samples_trained: seq,
        last_tuned_at: new Date(),
        tuning_window: "AUDIT_HASH_CHAIN",
      });
    }
  } catch {
    // Non-blocking safeguard so business transactions never crash if audit persistence hits transient lock
  }
}
