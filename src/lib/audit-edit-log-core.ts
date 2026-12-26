import crypto from "node:crypto";

export interface TamperEvidentAuditEntry {
  seq: number;
  timestamp: string;
  actorUserId: string;
  actorEmail?: string;
  action: string;
  resourceType: string;
  resourceId: string;
  summary: string;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  prevHash: string;
  hash: string;
}

export function computeAuditHash(prevHash: string, entry: Omit<TamperEvidentAuditEntry, "hash">): string {
  const canonical = JSON.stringify({
    prevHash,
    seq: entry.seq,
    timestamp: entry.timestamp,
    actorUserId: entry.actorUserId,
    action: entry.action,
    resourceType: entry.resourceType,
    resourceId: entry.resourceId,
    summary: entry.summary,
    before: entry.before ?? null,
    after: entry.after ?? null,
  });
  return crypto.createHash("sha256").update(canonical).digest("hex");
}

export function verifyAuditChain(entries: TamperEvidentAuditEntry[]): {
  valid: boolean;
  checkedCount: number;
  brokenAtSeq?: number;
} {
  let prev = "GENESIS";
  for (const e of entries) {
    if (e.prevHash !== prev) {
      return { valid: false, checkedCount: e.seq, brokenAtSeq: e.seq };
    }
    const { hash, ...rest } = e;
    const expected = computeAuditHash(prev, rest);
    if (expected !== hash) {
      return { valid: false, checkedCount: e.seq, brokenAtSeq: e.seq };
    }
    prev = hash;
  }
  return { valid: true, checkedCount: entries.length };
}
