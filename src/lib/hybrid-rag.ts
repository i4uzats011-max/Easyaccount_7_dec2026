import "server-only";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { ACCOUNTING_HELP_KB } from "./accounting-help-kb";
import {
  ACCOUNTING_STANDARDS_CATALOG,
  AUDITING_STANDARDS_SA_CATALOG,
  COST_ACCOUNTING_KNOWLEDGE,
  FINANCIAL_ACCOUNTING_KNOWLEDGE,
} from "./accounting-standards";
import { STATUTORY_KNOWLEDGE_BASE } from "./statutory-knowledge-base";
import { redisGet, redisSetEx } from "./redis-cache";

export interface RagSourceChunk {
  chunkKey: string;
  lawDomain: string;
  sectionCode: string;
  title: string;
  excerpt: string;
  score: number;
  matchedBy: string;
}

let ragSchemaEnsured = false;

export async function ensureRagSchemaReady(): Promise<void> {
  if (ragSchemaEnsured) return;
  await db.execute(sql`CREATE EXTENSION IF NOT EXISTS vector`);
  await db.execute(sql`CREATE EXTENSION IF NOT EXISTS pg_trgm`);
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS rag_knowledge_chunks (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      chunk_key text NOT NULL UNIQUE,
      tenant_id uuid NULL REFERENCES tenants(id) ON DELETE CASCADE,
      law_domain text NOT NULL,
      section_code text NOT NULL DEFAULT '',
      title text NOT NULL,
      content text NOT NULL,
      metadata_jsonb jsonb NOT NULL DEFAULT '{}'::jsonb,
      embedding vector(768),
      tsv tsvector,
      updated_at timestamptz NOT NULL DEFAULT now()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_rag_chunks_tsv_gin ON rag_knowledge_chunks USING gin (tsv)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_rag_chunks_title_trgm ON rag_knowledge_chunks USING gin (lower(title) gin_trgm_ops)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_rag_chunks_code_trgm ON rag_knowledge_chunks USING gin (lower(section_code) gin_trgm_ops)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_rag_chunks_tenant_domain ON rag_knowledge_chunks (tenant_id, law_domain)`);
  // HNSW cosine index for fast approximate nearest-neighbor vector search (graceful skip if old pgvector)
  try {
    await db.execute(sql`
      CREATE INDEX IF NOT EXISTS idx_rag_chunks_emb_hnsw
      ON rag_knowledge_chunks USING hnsw (embedding vector_cosine_ops)
    `);
  } catch {
    // Fallback without blocking retrieval
  }
  ragSchemaEnsured = true;
}

export async function embedText768(text: string): Promise<number[] | null> {
  const base = (process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
  const model = process.env.OLLAMA_EMBED_MODEL || "nomic-embed-text";
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 5000);
  try {
    const res = await fetch(`${base}/api/embeddings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt: text.slice(0, 3500) }),
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { embedding?: unknown };
    if (!Array.isArray(j.embedding) || j.embedding.length !== 768) return null;
    return j.embedding.map((x) => Number(x || 0));
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function buildGlobalStatutoryChunks() {
  const out: Array<{
    chunkKey: string;
    lawDomain: string;
    sectionCode: string;
    title: string;
    content: string;
    metadata: Record<string, unknown>;
  }> = [];

  for (const t of ACCOUNTING_HELP_KB) {
    out.push({
      chunkKey: `help:${t.id}`,
      lawDomain: t.category,
      sectionCode: t.code,
      title: t.title,
      content: [
        `${t.code} — ${t.title}`,
        t.ita2025Map ? `Map: ${t.ita2025Map}` : "",
        t.rateSummary ? `Rate: ${t.rateSummary}` : "",
        t.thresholdSummary ? `Threshold: ${t.thresholdSummary}` : "",
        t.summaryEn,
        t.summaryHi,
        `Formula: ${t.calculationFormula}`,
        `Example: ${t.workedExample}`,
        t.journalEntry ? `Journal: ${t.journalEntry}` : "",
        t.dueDateAndPenalty ? `Due Date & Penalty: ${t.dueDateAndPenalty}` : "",
        t.keyRulesAndExemptions.join(" | "),
      ]
        .filter(Boolean)
        .join("\n"),
      metadata: { source: "ACCOUNTING_HELP_KB", aliases: t.codeAliases, suggestedTab: t.suggestedTab || "" },
    });
  }

  for (const r of STATUTORY_KNOWLEDGE_BASE) {
    out.push({
      chunkKey: `stat:${r.id}`,
      lawDomain: r.domain,
      sectionCode: r.code,
      title: r.title,
      content: [
        `${r.code} (${r.domain}) — ${r.title}`,
        r.effectiveNote,
        r.summary,
        `Requirements: ${r.keyRequirements.join(" | ")}`,
        `Forms/Tables: ${r.formsOrTables.join(", ")}`,
        `ERP Check: ${r.erpVerification}`,
      ]
        .filter(Boolean)
        .join("\n"),
      metadata: { source: "STATUTORY_KNOWLEDGE_BASE", forms: r.formsOrTables },
    });
  }

  for (const a of ACCOUNTING_STANDARDS_CATALOG) {
    out.push({
      chunkKey: `std:${a.code.toLowerCase().replace(/\s+/g, "-")}`,
      lawDomain: "AS_IND_AS",
      sectionCode: `${a.code} / ${a.icaiAsCode}`,
      title: a.title,
      content: `${a.code} (IAS: ${a.iasEquiv} | ICAI: ${a.icaiAsCode}) — ${a.title}\nRule: ${a.keyRule}\nERP Hook: ${a.erpIntegration}`,
      metadata: { source: "ACCOUNTING_STANDARDS_CATALOG", category: a.category },
    });
  }

  for (const c of COST_ACCOUNTING_KNOWLEDGE) {
    out.push({
      chunkKey: `cost:${c.id}`,
      lawDomain: "COST_ACCOUNTING",
      sectionCode: c.id.toUpperCase(),
      title: c.title,
      content: `${c.title}\nFormulas/Rules: ${c.formulasAndRules}\nERP Link: ${c.erpModuleLink}\nTrigger: ${c.activationTrigger}`,
      metadata: { source: "COST_ACCOUNTING_KNOWLEDGE" },
    });
  }

  for (const f of FINANCIAL_ACCOUNTING_KNOWLEDGE) {
    out.push({
      chunkKey: `fin:${f.id}`,
      lawDomain: "FINANCIAL_ACCOUNTING",
      sectionCode: f.id.toUpperCase(),
      title: f.title,
      content: `${f.title}\nFormulas/Rules: ${f.formulasAndRules}\nERP Link: ${f.erpModuleLink}\nTrigger: ${f.activationTrigger}`,
      metadata: { source: "FINANCIAL_ACCOUNTING_KNOWLEDGE" },
    });
  }

  for (const sa of AUDITING_STANDARDS_SA_CATALOG) {
    out.push({
      chunkKey: `sa:${sa.saCode.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      lawDomain: "AUDITING_SA",
      sectionCode: sa.saCode,
      title: sa.title,
      content: `${sa.saCode} — ${sa.title}\nFocus: ${sa.focusArea}\nERP Audit Hook: ${sa.erpAuditHook}`,
      metadata: { source: "AUDITING_STANDARDS_SA_CATALOG" },
    });
  }

  return out;
}

export async function indexStatutoryRagCorpus(opts?: { embed?: boolean }): Promise<{
  totalChunks: number;
  embeddedChunks: number;
}> {
  await ensureRagSchemaReady();
  const chunks = buildGlobalStatutoryChunks();
  let embeddedChunks = 0;

  for (const c of chunks) {
    const emb = opts?.embed !== false ? await embedText768(c.content) : null;
    if (emb) embeddedChunks += 1;
    const vecLit = emb ? `[${emb.map((n) => n.toFixed(6)).join(",")}]` : null;
    const metaJson = JSON.stringify(c.metadata);
    const searchDoc = `${c.sectionCode} ${c.title} ${c.lawDomain} ${c.content}`;

    await db.execute(sql`
      INSERT INTO rag_knowledge_chunks (chunk_key, tenant_id, law_domain, section_code, title, content, metadata_jsonb, embedding, tsv, updated_at)
      VALUES (
        ${c.chunkKey},
        NULL,
        ${c.lawDomain},
        ${c.sectionCode},
        ${c.title},
        ${c.content},
        ${metaJson}::jsonb,
        ${vecLit ? sql`${vecLit}::vector` : sql`NULL`},
        to_tsvector('english', ${searchDoc}),
        now()
      )
      ON CONFLICT (chunk_key) DO UPDATE SET
        law_domain = EXCLUDED.law_domain,
        section_code = EXCLUDED.section_code,
        title = EXCLUDED.title,
        content = EXCLUDED.content,
        metadata_jsonb = EXCLUDED.metadata_jsonb,
        embedding = COALESCE(EXCLUDED.embedding, rag_knowledge_chunks.embedding),
        tsv = EXCLUDED.tsv,
        updated_at = now()
    `);
  }

  return { totalChunks: chunks.length, embeddedChunks };
}

/**
 * 3-Way Hybrid Retrieval inside PostgreSQL (pgvector HNSW cosine + FTS tsvector + pg_trgm title similarity)
 * fused via Reciprocal Rank Fusion (RRF, k=60) with Redis 60s hot cache.
 * Strictly tenant-isolated: returns global statutory clauses (tenant_id IS NULL) + THIS tenant's docs ONLY.
 */
export async function hybridRagRetrieve(params: {
  tenantId: string;
  query: string;
  topK?: number;
}): Promise<RagSourceChunk[]> {
  const q = params.query.trim().slice(0, 350);
  if (q.length < 2) return [];
  const topK = Math.min(8, Math.max(1, params.topK ?? 5));
  const cacheKey = `erp:rag:${params.tenantId}:${topK}:${q.toLowerCase()}`;

  const cached = await redisGet(cacheKey);
  if (cached) {
    try {
      return JSON.parse(cached) as RagSourceChunk[];
    } catch {
      // fall through
    }
  }

  await ensureRagSchemaReady();
  const qLower = q.toLowerCase();
  const qVec = await embedText768(q);
  const vecLit = qVec ? `[${qVec.map((n) => n.toFixed(6)).join(",")}]` : null;

  const [vecRes, ftsRes, trgmRes] = await Promise.all([
    vecLit
      ? db.execute(sql`
          SELECT chunk_key, law_domain, section_code, title, left(content, 700) AS excerpt,
                 (1 - (embedding <=> ${vecLit}::vector))::float8 AS sim
          FROM rag_knowledge_chunks
          WHERE (tenant_id IS NULL OR tenant_id = ${params.tenantId}::uuid)
            AND embedding IS NOT NULL
          ORDER BY embedding <=> ${vecLit}::vector ASC
          LIMIT 12
        `)
      : Promise.resolve({ rows: [] as Array<Record<string, unknown>> }),
    db.execute(sql`
      SELECT chunk_key, law_domain, section_code, title, left(content, 700) AS excerpt,
             ts_rank_cd(tsv, plainto_tsquery('english', ${q}))::float8 AS rank_score
      FROM rag_knowledge_chunks
      WHERE (tenant_id IS NULL OR tenant_id = ${params.tenantId}::uuid)
        AND tsv @@ plainto_tsquery('english', ${q})
      ORDER BY rank_score DESC
      LIMIT 12
    `),
    db.execute(sql`
      SELECT chunk_key, law_domain, section_code, title, left(content, 700) AS excerpt,
             GREATEST(
               similarity(lower(title), ${qLower}),
               similarity(lower(section_code), ${qLower}),
               word_similarity(${qLower}, lower(title)) * 0.85
             )::float8 AS tsim
      FROM rag_knowledge_chunks
      WHERE (tenant_id IS NULL OR tenant_id = ${params.tenantId}::uuid)
        AND (
          lower(title) % ${qLower}
          OR lower(section_code) % ${qLower}
          OR word_similarity(${qLower}, lower(title)) >= 0.40
          OR lower(section_code) LIKE ${`%${qLower}%`}
        )
      ORDER BY tsim DESC
      LIMIT 12
    `),
  ]);

  const RRF_K = 60;
  const fused = new Map<string, { chunk: Omit<RagSourceChunk, "score" | "matchedBy">; score: number; by: Set<string> }>();

  const addList = (rows: Array<Record<string, unknown>>, label: string) => {
    rows.forEach((r, idx) => {
      const key = String(r.chunk_key || "");
      if (!key) return;
      const contrib = 1 / (RRF_K + idx + 1);
      const prev = fused.get(key);
      if (prev) {
        prev.score += contrib;
        prev.by.add(label);
      } else {
        fused.set(key, {
          chunk: {
            chunkKey: key,
            lawDomain: String(r.law_domain || ""),
            sectionCode: String(r.section_code || ""),
            title: String(r.title || ""),
            excerpt: String(r.excerpt || ""),
          },
          score: contrib,
          by: new Set([label]),
        });
      }
    });
  };

  addList((vecRes.rows ?? []) as Array<Record<string, unknown>>, "pgvector");
  addList((ftsRes.rows ?? []) as Array<Record<string, unknown>>, "fts");
  addList((trgmRes.rows ?? []) as Array<Record<string, unknown>>, "pg_trgm");

  const finalHits = Array.from(fused.values())
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .map((x) => ({
      ...x.chunk,
      score: Number((x.score * 100).toFixed(2)),
      matchedBy: Array.from(x.by).join("+"),
    }));

  if (finalHits.length > 0) {
    await redisSetEx(cacheKey, 60, JSON.stringify(finalHits));
  }
  return finalHits;
}
