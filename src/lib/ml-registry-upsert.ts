import "server-only";
import { eq, sql } from "drizzle-orm";
import { db, mlModelRegistry } from "@/db";

export interface MlRegistryUpsertInput {
  modelKey: string;
  parametersJson: string;
  accuracyScore?: string;
  samplesTrained: number;
  tuningWindow: string;
  maxVersion?: number;
  incrementSamples?: boolean;
}

/**
 * Concurrency-safe upsert into `ml_model_registry` (which has no UNIQUE constraint on `model_key`).
 * Uses PostgreSQL transaction-scoped advisory locking so parallel scans/requests never insert duplicate rows.
 */
export async function upsertMlRegistryLocked(input: MlRegistryUpsertInput): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${input.modelKey}))`);
    const [existing] = await tx
      .select({
        id: mlModelRegistry.id,
        version: mlModelRegistry.version,
        samples_trained: mlModelRegistry.samples_trained,
      })
      .from(mlModelRegistry)
      .where(eq(mlModelRegistry.model_key, input.modelKey))
      .limit(1);

    const nextSamples = input.incrementSamples
      ? Number(existing?.samples_trained || 0) + Math.max(0, input.samplesTrained)
      : Math.max(0, input.samplesTrained);

    if (existing) {
      const bumped = Number(existing.version || 1) + 1;
      const nextVersion = input.maxVersion ? Math.min(bumped, input.maxVersion) : bumped;
      await tx
        .update(mlModelRegistry)
        .set({
          version: nextVersion,
          parameters_json: input.parametersJson,
          ...(input.accuracyScore !== undefined ? { accuracy_score: input.accuracyScore } : {}),
          samples_trained: nextSamples,
          last_tuned_at: new Date(),
        })
        .where(eq(mlModelRegistry.id, existing.id));
    } else {
      await tx.insert(mlModelRegistry).values({
        model_key: input.modelKey,
        version: 1,
        parameters_json: input.parametersJson,
        accuracy_score: input.accuracyScore ?? "0.9500",
        samples_trained: nextSamples,
        last_tuned_at: new Date(),
        tuning_window: input.tuningWindow,
      });
    }
  });
}

/**
 * Concurrency-safe read-modify-write for JSON documents stored in `ml_model_registry`.
 * Holds `pg_advisory_xact_lock(hashtext(modelKey))` across SELECT, mutation callback, and UPDATE/INSERT
 * so concurrent requests never suffer lost updates.
 */
export async function mutateMlRegistryJsonLocked<T, R>(input: {
  modelKey: string;
  tuningWindow: string;
  defaultAccuracyScore?: string;
  parse: (raw: string | null | undefined) => T;
  mutate: (
    current: T
  ) =>
    | Promise<{
        next?: T;
        skipWrite?: boolean;
        samplesTrained?: number;
        accuracyScore?: string;
        result: R;
      }>
    | {
        next?: T;
        skipWrite?: boolean;
        samplesTrained?: number;
        accuracyScore?: string;
        result: R;
      };
}): Promise<R> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${input.modelKey}))`);
    const [existing] = await tx
      .select({
        id: mlModelRegistry.id,
        version: mlModelRegistry.version,
        parameters_json: mlModelRegistry.parameters_json,
        samples_trained: mlModelRegistry.samples_trained,
      })
      .from(mlModelRegistry)
      .where(eq(mlModelRegistry.model_key, input.modelKey))
      .limit(1);

    const current = input.parse(existing?.parameters_json);
    const out = await input.mutate(current);
    if (out.skipWrite || out.next === undefined) {
      return out.result;
    }

    const serialized = JSON.stringify(out.next);
    const samples = Math.max(0, out.samplesTrained ?? Number(existing?.samples_trained || 0));
    if (existing) {
      await tx
        .update(mlModelRegistry)
        .set({
          version: Number(existing.version || 1) + 1,
          parameters_json: serialized,
          ...(out.accuracyScore !== undefined ? { accuracy_score: out.accuracyScore } : {}),
          samples_trained: samples,
          last_tuned_at: new Date(),
        })
        .where(eq(mlModelRegistry.id, existing.id));
    } else {
      await tx.insert(mlModelRegistry).values({
        model_key: input.modelKey,
        version: 1,
        parameters_json: serialized,
        accuracy_score: out.accuracyScore ?? input.defaultAccuracyScore ?? "0.9500",
        samples_trained: samples,
        last_tuned_at: new Date(),
        tuning_window: input.tuningWindow,
      });
    }
    return out.result;
  });
}
