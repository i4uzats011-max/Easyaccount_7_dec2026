#!/usr/bin/env node
/**
 * One-shot idempotent Hybrid RAG Corpus Indexer (Zero extra dependencies).
 * Transpiles the repo's deterministic KB modules in-memory with `typescript`,
 * generates 768-dim `nomic-embed-text` vectors via local Ollama, and upserts
 * into PostgreSQL `rag_knowledge_chunks` with HNSW + FTS GIN + pg_trgm GIN indexes.
 */
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { createRequire } from "node:module";
import dotenv from "dotenv";
import pg from "pg";
import ts from "typescript";

dotenv.config({ path: ".env.local" });
const require = createRequire(import.meta.url);

function loadTsModule(relPath) {
  const full = path.resolve(process.cwd(), relPath);
  const src = fs.readFileSync(full, "utf8");
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
    fileName: full,
  });
  const mod = { exports: {} };
  const fn = vm.runInThisContext(`(function(exports, require, module, __filename, __dirname){${outputText}\n})`, {
    filename: full,
  });
  fn(mod.exports, require, mod, full, path.dirname(full));
  return mod.exports;
}

async function embed768(text) {
  const base = (process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(/\/+$/, "");
  const model = process.env.OLLAMA_EMBED_MODEL || "nomic-embed-text";
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(`${base}/api/embeddings`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, prompt: text.slice(0, 3500) }),
      signal: ctrl.signal,
    });
    if (!res.ok) return null;
    const j = await res.json();
    if (!Array.isArray(j.embedding) || j.embedding.length !== 768) return null;
    return j.embedding;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

async function main() {
  const helpMod = loadTsModule("src/lib/accounting-help-kb.ts");
  const statMod = loadTsModule("src/lib/statutory-knowledge-base.ts");
  const stdMod = loadTsModule("src/lib/accounting-standards.ts");

  const chunks = [];
  for (const t of helpMod.ACCOUNTING_HELP_KB || []) {
    chunks.push({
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
        (t.keyRulesAndExemptions || []).join(" | "),
      ].filter(Boolean).join("\n"),
      metadata: { source: "ACCOUNTING_HELP_KB", aliases: t.codeAliases || [], suggestedTab: t.suggestedTab || "" },
    });
  }
  for (const r of statMod.STATUTORY_KNOWLEDGE_BASE || []) {
    chunks.push({
      chunkKey: `stat:${r.id}`,
      lawDomain: r.domain,
      sectionCode: r.code,
      title: r.title,
      content: [
        `${r.code} (${r.domain}) — ${r.title}`,
        r.effectiveNote,
        r.summary,
        `Requirements: ${(r.keyRequirements || []).join(" | ")}`,
        `Forms/Tables: ${(r.formsOrTables || []).join(", ")}`,
        `ERP Check: ${r.erpVerification}`,
      ].filter(Boolean).join("\n"),
      metadata: { source: "STATUTORY_KNOWLEDGE_BASE", forms: r.formsOrTables || [] },
    });
  }
  for (const a of stdMod.ACCOUNTING_STANDARDS_CATALOG || []) {
    chunks.push({
      chunkKey: `std:${a.code.toLowerCase().replace(/\s+/g, "-")}`,
      lawDomain: "AS_IND_AS",
      sectionCode: `${a.code} / ${a.icaiAsCode}`,
      title: a.title,
      content: `${a.code} (IAS: ${a.iasEquiv} | ICAI: ${a.icaiAsCode}) — ${a.title}\nRule: ${a.keyRule}\nERP Hook: ${a.erpIntegration}`,
      metadata: { source: "ACCOUNTING_STANDARDS_CATALOG", category: a.category },
    });
  }
  for (const c of stdMod.COST_ACCOUNTING_KNOWLEDGE || []) {
    chunks.push({
      chunkKey: `cost:${c.id}`,
      lawDomain: "COST_ACCOUNTING",
      sectionCode: c.id.toUpperCase(),
      title: c.title,
      content: `${c.title}\nFormulas/Rules: ${c.formulasAndRules}\nERP Link: ${c.erpModuleLink}\nTrigger: ${c.activationTrigger}`,
      metadata: { source: "COST_ACCOUNTING_KNOWLEDGE" },
    });
  }
  for (const f of stdMod.FINANCIAL_ACCOUNTING_KNOWLEDGE || []) {
    chunks.push({
      chunkKey: `fin:${f.id}`,
      lawDomain: "FINANCIAL_ACCOUNTING",
      sectionCode: f.id.toUpperCase(),
      title: f.title,
      content: `${f.title}\nFormulas/Rules: ${f.formulasAndRules}\nERP Link: ${f.erpModuleLink}\nTrigger: ${f.activationTrigger}`,
      metadata: { source: "FINANCIAL_ACCOUNTING_KNOWLEDGE" },
    });
  }
  for (const sa of stdMod.AUDITING_STANDARDS_SA_CATALOG || []) {
    chunks.push({
      chunkKey: `sa:${sa.saCode.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      lawDomain: "AUDITING_SA",
      sectionCode: sa.saCode,
      title: sa.title,
      content: `${sa.saCode} — ${sa.title}\nFocus: ${sa.focusArea}\nERP Audit Hook: ${sa.erpAuditHook}`,
      metadata: { source: "AUDITING_STANDARDS_SA_CATALOG" },
    });
  }

  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  await client.query("CREATE EXTENSION IF NOT EXISTS vector");
  await client.query("CREATE EXTENSION IF NOT EXISTS pg_trgm");
  await client.query(`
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
    );
    CREATE INDEX IF NOT EXISTS idx_rag_chunks_tsv_gin ON rag_knowledge_chunks USING gin (tsv);
    CREATE INDEX IF NOT EXISTS idx_rag_chunks_title_trgm ON rag_knowledge_chunks USING gin (lower(title) gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS idx_rag_chunks_code_trgm ON rag_knowledge_chunks USING gin (lower(section_code) gin_trgm_ops);
    CREATE INDEX IF NOT EXISTS idx_rag_chunks_tenant_domain ON rag_knowledge_chunks (tenant_id, law_domain);
  `);
  try {
    await client.query("CREATE INDEX IF NOT EXISTS idx_rag_chunks_emb_hnsw ON rag_knowledge_chunks USING hnsw (embedding vector_cosine_ops)");
  } catch (e) {
    console.warn("HNSW index warning:", e.message);
  }

  let embedded = 0;
  for (const c of chunks) {
    const emb = await embed768(c.content);
    if (emb) embedded += 1;
    const vecLit = emb ? `[${emb.map((n) => Number(n).toFixed(6)).join(",")}]` : null;
    const searchDoc = `${c.sectionCode} ${c.title} ${c.lawDomain} ${c.content}`;
    await client.query(
      `INSERT INTO rag_knowledge_chunks (chunk_key, tenant_id, law_domain, section_code, title, content, metadata_jsonb, embedding, tsv, updated_at)
       VALUES ($1, NULL, $2, $3, $4, $5, $6::jsonb, $7::vector, to_tsvector('english', $8), now())
       ON CONFLICT (chunk_key) DO UPDATE SET
         law_domain = EXCLUDED.law_domain,
         section_code = EXCLUDED.section_code,
         title = EXCLUDED.title,
         content = EXCLUDED.content,
         metadata_jsonb = EXCLUDED.metadata_jsonb,
         embedding = COALESCE(EXCLUDED.embedding, rag_knowledge_chunks.embedding),
         tsv = EXCLUDED.tsv,
         updated_at = now()`,
      [c.chunkKey, c.lawDomain, c.sectionCode, c.title, c.content, JSON.stringify(c.metadata), vecLit, searchDoc]
    );
  }
  await client.query("ANALYZE rag_knowledge_chunks");
  console.log(JSON.stringify({ ok: true, totalChunks: chunks.length, embeddedChunks: embedded }));
  await client.end();
}

main().catch((err) => {
  console.error("RAG seed failed:", err);
  process.exit(1);
});
