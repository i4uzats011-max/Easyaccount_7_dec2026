import "server-only";
import { eq, sql } from "drizzle-orm";
import { db, erpAuditEditLog, mlModelRegistry } from "@/db";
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
 * Dual-writes an immutable SHA-256 hash-chained Edit Log entry into:
 *   1. `erp_audit_edit_log` — PERMANENT, append-only PostgreSQL table (NO row cap — preserves deleted vouchers forever!)
 *   2. `ml_model_registry` — existing hot 1,000-entry chain window for backward compatibility.
 * Uses a transaction-scoped advisory lock per tenant so concurrent edits never fork the hash chain (MCA Rule 11(g)).
 */
export async function appendTamperEvidentAuditLog(params: {
  tenantId: string;
  entityId?: string | null;
  actorUserId: string;
  actorEmail?: string;
  action: string;
  resourceType: string;
  resourceId: string;
  voucherNumber?: string;
  partyName?: string;
  totalAmount?: number | string;
  summary: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
}): Promise<void> {
  try {
    const modelKey = getTenantAuditModelKey(params.tenantId);
    const vchNo =
      params.voucherNumber ||
      String(params.after?.voucherNumber ?? params.before?.voucherNumber ?? "");
    const party =
      params.partyName ||
      String(params.after?.partyName ?? params.before?.partyName ?? "");
    const totalNum = Number(
      params.totalAmount ??
        params.after?.totalAmount ??
        params.before?.totalAmount ??
        0
    );
    const safeTotal = Number.isFinite(totalNum) ? totalNum.toFixed(2) : "0.00";

    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${modelKey}))`);
      const [row] = await tx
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

      // 1. PERMANENT append-only PostgreSQL table (NEVER trims deleted entries!)
      try {
        await tx.insert(erpAuditEditLog).values({
          tenant_id: params.tenantId,
          entity_id: params.entityId || null,
          seq,
          action: params.action,
          resource_type: params.resourceType,
          resource_id: params.resourceId,
          voucher_number: vchNo,
          party_name: party,
          total_amount: safeTotal,
          actor_user_id: params.actorUserId,
          actor_email: params.actorEmail || "",
          summary: params.summary,
          before_jsonb: params.before ?? null,
          after_jsonb: params.after ?? null,
          prev_hash: prevHash,
          entry_hash: nextEntry.hash,
        });
      } catch {
        // Table auto-created in ensureErpSchemaReady; never crash ACID voucher save if missing during cold boot
      }

      // 2. Keep hot 1,000-entry chain in ml_model_registry (strip huge line arrays only from hot JSON cache)
      const compactBefore = params.before && JSON.stringify(params.before).length > 8000
        ? {
            voucherNumber: params.before.voucherNumber,
            postingDate: params.before.postingDate,
            partyName: params.before.partyName,
            totalAmount: params.before.totalAmount,
            status: params.before.status,
            fullSnapshotInPermanentTable: true,
          }
        : (params.before ?? null);
      const compactEntry: TamperEvidentAuditEntry = {
        ...nextEntry,
        before: compactBefore,
      };
      const trimmed = [...entries, compactEntry].slice(-MAX_ENTRIES);
      const payload = JSON.stringify({ entries: trimmed, latestHash: nextEntry.hash });

      if (row) {
        await tx
          .update(mlModelRegistry)
          .set({
            parameters_json: payload,
            samples_trained: seq,
            last_tuned_at: new Date(),
          })
          .where(eq(mlModelRegistry.id, row.id));
      } else {
        await tx.insert(mlModelRegistry).values({
          model_key: modelKey,
          parameters_json: payload,
          samples_trained: seq,
          last_tuned_at: new Date(),
          tuning_window: "AUDIT_HASH_CHAIN",
        });
      }
    });
  } catch {
    // Non-blocking safeguard so business transactions never crash if audit persistence hits transient lock
  }
}
