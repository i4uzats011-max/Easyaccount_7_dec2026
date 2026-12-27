import "server-only";
import { eq, sql } from "drizzle-orm";
import { db, mlModelRegistry } from "@/db";
import {
  extractAttachmentTokens,
  makePatternSignatureKey,
  type JournalAttachmentEntityState,
  type LearnedJournalAttachmentPattern,
  type LearnedJournalLineTemplate,
} from "@/lib/journal-attachment-ml";

export const JOURNAL_ATTACHMENT_ML_KEY = "journal_attachment_ml";

interface RegistryPayload {
  description: string;
  entityModels: Record<string, JournalAttachmentEntityState>;
  lastTrainedAt?: string;
}

const MAX_PATTERNS_PER_ENTITY = 400;

function scopeKey(tenantId: string, entityId: string): string {
  return `${tenantId}:${entityId}`;
}

function emptyState(): JournalAttachmentEntityState {
  return { patterns: {}, tokenIndex: {}, totalLinks: 0 };
}

async function ensureModelRow() {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${JOURNAL_ATTACHMENT_ML_KEY}))`);
    const [existing] = await tx
      .select()
      .from(mlModelRegistry)
      .where(eq(mlModelRegistry.model_key, JOURNAL_ATTACHMENT_ML_KEY))
      .limit(1);
    if (existing) return existing;
    const payload: RegistryPayload = {
      description: "Self-learning Journal Attachment (PDF/Image/File) -> Dr/Cr Ledger & GST Validator",
      entityModels: {},
    };
    const [created] = await tx
      .insert(mlModelRegistry)
      .values({
        model_key: JOURNAL_ATTACHMENT_ML_KEY,
        version: 1,
        accuracy_score: "0.9000",
        samples_trained: 0,
        tuning_window: "Real-Time on Journal Attachment Link",
        parameters_json: JSON.stringify(payload),
      })
      .returning();
    return created;
  });
}

function parsePayload(raw: string | null | undefined): RegistryPayload {
  try {
    const p = JSON.parse(raw || "{}") as Partial<RegistryPayload>;
    return {
      description: p.description || "Journal Attachment ML",
      entityModels: p.entityModels && typeof p.entityModels === "object" ? p.entityModels : {},
      lastTrainedAt: p.lastTrainedAt,
    };
  } catch {
    return { description: "Journal Attachment ML", entityModels: {} };
  }
}

export async function loadJournalAttachmentMlState(
  tenantId: string,
  entityId: string
): Promise<{ state: JournalAttachmentEntityState; totalSamples: number; version: number }> {
  const row = await ensureModelRow();
  const payload = parsePayload(row.parameters_json);
  return {
    state: payload.entityModels[scopeKey(tenantId, entityId)] ?? emptyState(),
    totalSamples: row.samples_trained || 0,
    version: row.version || 1,
  };
}

export async function recordJournalAttachmentPattern(input: {
  tenantId: string;
  entityId: string;
  voucherId: string;
  fileName: string;
  extractedText?: string;
  partyName?: string;
  partyGstin?: string;
  nature?: string;
  supplyMode?: "INTRA" | "INTER" | "IMPORT";
  hsnSac?: string;
  gstRate?: number;
  isRcm?: boolean;
  transactionalAmount?: number;
  taxableAmount?: number;
  narration?: string;
  lines: Array<{
    side: "Dr" | "Cr";
    ledgerName: string;
    glCode?: string;
    amount: number;
    gstRate?: number;
    hsnCode?: string;
  }>;
}): Promise<LearnedJournalAttachmentPattern | null> {
  if (!input.tenantId || !input.entityId || input.lines.length === 0) return null;

  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${JOURNAL_ATTACHMENT_ML_KEY}))`);

    let row = (
      await tx
        .select()
        .from(mlModelRegistry)
        .where(eq(mlModelRegistry.model_key, JOURNAL_ATTACHMENT_ML_KEY))
        .limit(1)
    )[0];

    if (!row) {
      const initialPayload: RegistryPayload = {
        description: "Self-learning Journal Attachment (PDF/Image/File) -> Dr/Cr Ledger & GST Validator",
        entityModels: {},
      };
      const [created] = await tx
        .insert(mlModelRegistry)
        .values({
          model_key: JOURNAL_ATTACHMENT_ML_KEY,
          version: 1,
          accuracy_score: "0.9000",
          samples_trained: 0,
          tuning_window: "Real-Time on Journal Attachment Link",
          parameters_json: JSON.stringify(initialPayload),
        })
        .returning();
      row = created;
    }

    const payload = parsePayload(row.parameters_json);
    const key = scopeKey(input.tenantId, input.entityId);
    const state = payload.entityModels[key] ?? emptyState();

    const { fileStem, tokens } = extractAttachmentTokens({
      fileName: input.fileName,
      extractedText: input.extractedText,
      partyName: input.partyName,
      narration: input.narration,
    });
    const sigId = makePatternSignatureKey({
      fileStem,
      partyName: input.partyName,
      tokens,
    });
    if (!sigId || sigId.endsWith(":")) return null;

    const totalDr = input.lines.filter((l) => l.side === "Dr").reduce((s, l) => s + Math.max(0, Number(l.amount) || 0), 0) || 1;
    const lineTemplate: LearnedJournalLineTemplate[] = input.lines.slice(0, 12).map((l) => ({
      side: l.side,
      ledgerName: l.ledgerName,
      glCode: l.glCode || "",
      ratioOfTotal: Math.round((Math.max(0, Number(l.amount) || 0) / totalDr) * 10000) / 10000,
      gstRate: Number.isFinite(Number(l.gstRate)) ? Number(l.gstRate) : 0,
      hsnCode: l.hsnCode || "",
    }));

    const transAmt = Math.max(0, Number(input.transactionalAmount) || 0);
    const taxAmt = Math.max(0, Number(input.taxableAmount) || 0);
    const hasValueSplit = transAmt > 0 && taxAmt > 0 && Math.abs(transAmt - taxAmt) >= 0.01;
    const nowIso = new Date().toISOString();

    const existing = state.patterns[sigId];
    const mergedTokens = Array.from(new Set([...(existing?.tokens ?? []), ...tokens])).slice(0, 24);
    const nextPattern: LearnedJournalAttachmentPattern = {
      id: sigId,
      fileStem: fileStem || existing?.fileStem || "",
      tokens: mergedTokens,
      partyName: (input.partyName || existing?.partyName || "").trim(),
      partyGstin: (input.partyGstin || existing?.partyGstin || "").trim().toUpperCase(),
      nature: input.nature || existing?.nature || "JOURNAL",
      supplyMode: input.supplyMode || existing?.supplyMode || "INTRA",
      hsnSac: input.hsnSac || existing?.hsnSac || lineTemplate.find((l) => l.hsnCode)?.hsnCode || "",
      gstRate: Number(input.gstRate ?? lineTemplate.find((l) => l.gstRate > 0)?.gstRate ?? existing?.gstRate ?? 0),
      isRcm: Boolean(input.isRcm ?? existing?.isRcm),
      hasValueSplit: hasValueSplit || Boolean(existing?.hasValueSplit),
      transactionalToTaxableRatio:
        hasValueSplit && taxAmt > 0
          ? Math.round((transAmt / taxAmt) * 10000) / 10000
          : existing?.transactionalToTaxableRatio ?? 1,
      lineTemplate,
      hits: (existing?.hits ?? 0) + 1,
      lastUsed: nowIso,
      lastVoucherId: input.voucherId,
    };

    state.patterns[sigId] = nextPattern;
    for (const t of mergedTokens) {
      const arr = state.tokenIndex[t] ?? [];
      if (!arr.includes(sigId)) arr.push(sigId);
      state.tokenIndex[t] = arr.slice(-20);
    }
    state.totalLinks = (Number(state.totalLinks) || 0) + 1;

    // Prune oldest low-hit patterns and scrub dangling tokenIndex entries
    const pKeys = Object.keys(state.patterns);
    if (pKeys.length > MAX_PATTERNS_PER_ENTITY) {
      pKeys.sort((a, b) => (state.patterns[a].hits || 0) - (state.patterns[b].hits || 0));
      const dropped = new Set(pKeys.slice(0, pKeys.length - MAX_PATTERNS_PER_ENTITY));
      for (const k of dropped) delete state.patterns[k];
      for (const [tok, ids] of Object.entries(state.tokenIndex)) {
        const cleaned = ids.filter((id) => !dropped.has(id) && Boolean(state.patterns[id]));
        if (cleaned.length > 0) state.tokenIndex[tok] = cleaned;
        else delete state.tokenIndex[tok];
      }
    }

    payload.entityModels[key] = state;
    payload.lastTrainedAt = nowIso;

    await tx
      .update(mlModelRegistry)
      .set({
        version: (Number(row.version) || 1) + 1,
        samples_trained: (Number(row.samples_trained) || 0) + 1,
        last_tuned_at: new Date(),
        parameters_json: JSON.stringify(payload),
      })
      .where(eq(mlModelRegistry.id, row.id));

    return nextPattern;
  });
}
