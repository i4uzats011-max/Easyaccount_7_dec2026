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
  windowTrimmed?: boolean;
} {
  if (entries.length === 0) return { valid: true, checkedCount: 0, windowTrimmed: false };
  const windowTrimmed = entries[0].seq > 1;
  let prev = windowTrimmed ? entries[0].prevHash : "GENESIS";
  let expectedSeq = entries[0].seq;
  for (const e of entries) {
    if (e.seq !== expectedSeq || e.prevHash !== prev) {
      return { valid: false, checkedCount: e.seq, brokenAtSeq: e.seq, windowTrimmed };
    }
    const { hash, ...rest } = e;
    const expected = computeAuditHash(prev, rest);
    if (expected !== hash) {
      return { valid: false, checkedCount: e.seq, brokenAtSeq: e.seq, windowTrimmed };
    }
    prev = hash;
    expectedSeq += 1;
  }
  return { valid: true, checkedCount: entries.length, windowTrimmed };
}
