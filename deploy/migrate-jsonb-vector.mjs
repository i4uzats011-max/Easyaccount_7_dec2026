#!/usr/bin/env node
/**
 * Idempotent PostgreSQL Migration: Non-Accounting Unstructured Data -> `jsonb` + `pgvector`
 *
 * STRICT SAFETY GUARANTEE:
 * - Core accounting SQL tables (`vouchers`, `journal_lines`, `voucher_inventory_lines`,
 *   `bill_allocations`, `bank_allocations`, `chart_of_accounts`, `inventory_items`,
 *   `inventory_movements`, `party_profiles`, `entities`, `employees`, `payroll_runs`, etc.)
 *   are 100% UNTOUCHED.
 * - ONLY non-accounting / unstructured document / ML / portal / import-job tables are upgraded
 *   with native PostgreSQL `jsonb`, GIN indexes, auto-sync triggers, and `pgvector` HNSW indexes.
 *
 * Usage on VPS or dev:
 *   node deploy/migrate-jsonb-vector.mjs
 *   (or with explicit URL: DATABASE_URL="postgres://..." node deploy/migrate-jsonb-vector.mjs)
 */
import dotenv from "dotenv";
dotenv.config({ path: ".env.local" });
dotenv.config();
import pg from "pg";

const { Client } = pg;

function computeLocalHashVector(text, dims = 256) {
  const vec = new Array(dims).fill(0);
  const clean = String(text || "").toLowerCase().replace(/[^a-z0-9\s]/g, " ");
  const tokens = clean.split(/\s+/).filter((t) => t.length >= 2);
  for (const tok of tokens) {
    let h = 2166136261;
    for (let i = 0; i < tok.length; i++) {
      h ^= tok.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const idx = Math.abs(h) % dims;
    const sign = (h & 1) === 0 ? 1 : -1;
    vec[idx] += sign;
  }
  const norm = Math.sqrt(vec.reduce((s, v) => s + v * v, 0));
  if (norm > 0) {
    for (let i = 0; i < dims; i++) vec[i] = Number((vec[i] / norm).toFixed(6));
  }
  return vec;
}

function toVecLit(arr, expectedDim) {
  if (!Array.isArray(arr) || arr.length === 0) return null;
  if (expectedDim && arr.length !== expectedDim) return null;
  return `[${arr.map((n) => (Number.isFinite(Number(n)) ? Number(Number(n).toFixed(6)) : 0)).join(",")}]`;
}

async function main() {
  const rawUrl = process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!rawUrl) {
    console.error("ERROR: DATABASE_URL is not set.");
    process.exit(1);
  }
  const url = rawUrl.replace("sslmode=require", "sslmode=verify-full");
  const client = new Client({ connectionString: url });
  await client.connect();

  try {
    console.log("=== 1. Ensuring non-accounting archive/job tables exist ===");
    await client.query(`
      CREATE TABLE IF NOT EXISTS import_document_archives (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
        voucher_id uuid REFERENCES vouchers(id) ON DELETE SET NULL,
        doc_kind text NOT NULL DEFAULT 'CONTAINER_BUNDLE',
        doc_number text NOT NULL DEFAULT '',
        doc_date text NOT NULL DEFAULT '',
        boe_no text NOT NULL DEFAULT '',
        boe_date text NOT NULL DEFAULT '',
        invoice_no text NOT NULL DEFAULT '',
        invoice_date text NOT NULL DEFAULT '',
        party_name text NOT NULL DEFAULT '',
        currency_code text NOT NULL DEFAULT 'INR',
        total_forex numeric(16,4) NOT NULL DEFAULT 0,
        total_basic_inr numeric(16,2) NOT NULL DEFAULT 0,
        total_assessable_inr numeric(16,2) NOT NULL DEFAULT 0,
        total_gst_taxable_inr numeric(16,2) NOT NULL DEFAULT 0,
        total_igst_inr numeric(16,2) NOT NULL DEFAULT 0,
        file_names_json text NOT NULL DEFAULT '[]',
        searchable_text text NOT NULL DEFAULT '',
        embedding_model text NOT NULL DEFAULT '',
        embedding_dims integer NOT NULL DEFAULT 0,
        embedding_json text NOT NULL DEFAULT '[]',
        payload_json text NOT NULL DEFAULT '{}',
        created_by text NOT NULL DEFAULT 'system',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS import_archive_boe_details (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        archive_id uuid NOT NULL REFERENCES import_document_archives(id) ON DELETE CASCADE,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        boe_no text NOT NULL DEFAULT '',
        boe_date text NOT NULL DEFAULT '',
        port_code text NOT NULL DEFAULT '',
        challan_no text NOT NULL DEFAULT '',
        cbic_rate numeric(14,6) NOT NULL DEFAULT 0,
        supplier_name text NOT NULL DEFAULT '',
        importer_name text NOT NULL DEFAULT '',
        importer_gstin text NOT NULL DEFAULT '',
        total_assessable_inr numeric(16,2) NOT NULL DEFAULT 0,
        bcd_inr numeric(16,2) NOT NULL DEFAULT 0,
        sws_inr numeric(16,2) NOT NULL DEFAULT 0,
        caidc_inr numeric(16,2) NOT NULL DEFAULT 0,
        fine_inr numeric(16,2) NOT NULL DEFAULT 0,
        total_igst_inr numeric(16,2) NOT NULL DEFAULT 0,
        total_gst_taxable_inr numeric(16,2) NOT NULL DEFAULT 0,
        total_duty_challan_inr numeric(16,2) NOT NULL DEFAULT 0,
        igst_slabs_json text NOT NULL DEFAULT '[]'
      );
      CREATE TABLE IF NOT EXISTS import_archive_logistics (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        archive_id uuid NOT NULL REFERENCES import_document_archives(id) ON DELETE CASCADE,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        invoice_no text NOT NULL DEFAULT '',
        invoice_date text NOT NULL DEFAULT '',
        supplier_name text NOT NULL DEFAULT '',
        country_of_origin text NOT NULL DEFAULT '',
        container_no text NOT NULL DEFAULT '',
        bl_no text NOT NULL DEFAULT '',
        bl_date text NOT NULL DEFAULT '',
        port_of_discharge text NOT NULL DEFAULT '',
        final_destination text NOT NULL DEFAULT '',
        cartons integer NOT NULL DEFAULT 0,
        gross_weight_kg numeric(14,3) NOT NULL DEFAULT 0,
        from_pincode text NOT NULL DEFAULT '',
        to_pincode text NOT NULL DEFAULT '',
        distance_km integer NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS import_archive_items (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        archive_id uuid NOT NULL REFERENCES import_document_archives(id) ON DELETE CASCADE,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        sno integer NOT NULL DEFAULT 1,
        item_name text NOT NULL DEFAULT '',
        raw_boe_description text NOT NULL DEFAULT '',
        hsn_code text NOT NULL DEFAULT '',
        qty numeric(16,4) NOT NULL DEFAULT 0,
        unit text NOT NULL DEFAULT 'PCS',
        alt_qty numeric(16,4) NOT NULL DEFAULT 0,
        alt_unit text NOT NULL DEFAULT '',
        rate_forex numeric(16,6) NOT NULL DEFAULT 0,
        amount_forex numeric(16,4) NOT NULL DEFAULT 0,
        txn_amount_inr numeric(16,2) NOT NULL DEFAULT 0,
        boe_assessable_inr numeric(16,2) NOT NULL DEFAULT 0,
        bcd_inr numeric(16,2) NOT NULL DEFAULT 0,
        sws_inr numeric(16,2) NOT NULL DEFAULT 0,
        caidc_inr numeric(16,2) NOT NULL DEFAULT 0,
        gst_taxable_inr numeric(16,2) NOT NULL DEFAULT 0,
        gst_rate numeric(6,2) NOT NULL DEFAULT 0,
        igst_inr numeric(16,2) NOT NULL DEFAULT 0,
        godown_name text NOT NULL DEFAULT 'Main Location'
      );
      CREATE TABLE IF NOT EXISTS import_archive_tensors (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        archive_id uuid NOT NULL REFERENCES import_document_archives(id) ON DELETE CASCADE,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        aspect text NOT NULL,
        framework text NOT NULL DEFAULT 'js-tensor-fallback',
        dtype text NOT NULL DEFAULT 'float32',
        shape_json text NOT NULL DEFAULT '[]',
        tensor_values_json text NOT NULL DEFAULT '[]',
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS xml_import_jobs (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
        target_mode text NOT NULL DEFAULT 'AUTO_CREATE',
        entity_role text NOT NULL DEFAULT 'SUBSIDIARY',
        parent_entity_id uuid REFERENCES entities(id) ON DELETE SET NULL,
        company_name_override text NOT NULL DEFAULT '',
        company_code_override text NOT NULL DEFAULT '',
        source_file_name text NOT NULL,
        file_path text NOT NULL,
        file_size_bytes bigint NOT NULL DEFAULT 0,
        delete_file_after boolean NOT NULL DEFAULT false,
        merge_godowns_to_one boolean NOT NULL DEFAULT true,
        sync_profile_from_xml boolean NOT NULL DEFAULT true,
        status text NOT NULL DEFAULT 'QUEUED',
        phase text NOT NULL DEFAULT 'QUEUED',
        progress_pct integer NOT NULL DEFAULT 0,
        masters_count integer NOT NULL DEFAULT 0,
        vouchers_total integer NOT NULL DEFAULT 0,
        vouchers_processed integer NOT NULL DEFAULT 0,
        imbalanced_count integer NOT NULL DEFAULT 0,
        error_message text NOT NULL DEFAULT '',
        summary_json text NOT NULL DEFAULT '{}',
        created_by text NOT NULL DEFAULT '',
        started_at timestamptz,
        completed_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    console.log("=== 2. Adding native PostgreSQL jsonb columns, GIN indexes & sync triggers ===");
    await client.query(`
      CREATE OR REPLACE FUNCTION safe_parse_jsonb(raw text, fallback jsonb)
      RETURNS jsonb LANGUAGE plpgsql IMMUTABLE AS $$
      BEGIN
        IF raw IS NULL OR btrim(raw) = '' THEN RETURN fallback; END IF;
        RETURN raw::jsonb;
      EXCEPTION WHEN OTHERS THEN
        RETURN fallback;
      END;
      $$;

      ALTER TABLE import_document_archives ADD COLUMN IF NOT EXISTS file_names_jsonb jsonb NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE import_document_archives ADD COLUMN IF NOT EXISTS payload_jsonb jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE import_document_archives ADD COLUMN IF NOT EXISTS extra_unstructured_jsonb jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE import_archive_boe_details ADD COLUMN IF NOT EXISTS igst_slabs_jsonb jsonb NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE import_archive_tensors ADD COLUMN IF NOT EXISTS shape_jsonb jsonb NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE import_archive_tensors ADD COLUMN IF NOT EXISTS tensor_values_jsonb jsonb NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE gst_portal_records ADD COLUMN IF NOT EXISTS raw_jsonb jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE ml_model_registry ADD COLUMN IF NOT EXISTS parameters_jsonb jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE xml_import_jobs ADD COLUMN IF NOT EXISTS summary_jsonb jsonb NOT NULL DEFAULT '{}'::jsonb;

      CREATE INDEX IF NOT EXISTS idx_import_doc_archives_payload_gin ON import_document_archives USING gin (payload_jsonb jsonb_path_ops);
      CREATE INDEX IF NOT EXISTS idx_import_doc_archives_extra_gin ON import_document_archives USING gin (extra_unstructured_jsonb jsonb_path_ops);
      CREATE INDEX IF NOT EXISTS idx_import_doc_archives_files_gin ON import_document_archives USING gin (file_names_jsonb);
      CREATE INDEX IF NOT EXISTS idx_import_boe_slabs_gin ON import_archive_boe_details USING gin (igst_slabs_jsonb);
      CREATE INDEX IF NOT EXISTS idx_import_tensors_vals_gin ON import_archive_tensors USING gin (tensor_values_jsonb);
      CREATE INDEX IF NOT EXISTS idx_gst_portal_raw_gin ON gst_portal_records USING gin (raw_jsonb jsonb_path_ops);
      CREATE INDEX IF NOT EXISTS idx_ml_model_params_gin ON ml_model_registry USING gin (parameters_jsonb jsonb_path_ops);
      CREATE INDEX IF NOT EXISTS idx_xml_import_summary_gin ON xml_import_jobs USING gin (summary_jsonb jsonb_path_ops);
    `);

    await client.query(`
      CREATE OR REPLACE FUNCTION trg_sync_import_doc_archives_jsonb()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (TG_OP = 'INSERT' AND (NEW.payload_jsonb = '{}'::jsonb AND NEW.payload_json NOT IN ('', '{}')))
           OR (TG_OP = 'UPDATE' AND NEW.payload_json IS DISTINCT FROM OLD.payload_json AND NEW.payload_jsonb IS NOT DISTINCT FROM OLD.payload_jsonb) THEN
          NEW.payload_jsonb := safe_parse_jsonb(NEW.payload_json, '{}'::jsonb);
        END IF;
        IF (TG_OP = 'INSERT' AND (NEW.file_names_jsonb = '[]'::jsonb AND NEW.file_names_json NOT IN ('', '[]')))
           OR (TG_OP = 'UPDATE' AND NEW.file_names_json IS DISTINCT FROM OLD.file_names_json AND NEW.file_names_jsonb IS NOT DISTINCT FROM OLD.file_names_jsonb) THEN
          NEW.file_names_jsonb := safe_parse_jsonb(NEW.file_names_json, '[]'::jsonb);
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS sync_import_doc_archives_jsonb ON import_document_archives;
      CREATE TRIGGER sync_import_doc_archives_jsonb BEFORE INSERT OR UPDATE ON import_document_archives
        FOR EACH ROW EXECUTE FUNCTION trg_sync_import_doc_archives_jsonb();

      CREATE OR REPLACE FUNCTION trg_sync_boe_slabs_jsonb()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (TG_OP = 'INSERT' AND (NEW.igst_slabs_jsonb = '[]'::jsonb AND NEW.igst_slabs_json NOT IN ('', '[]')))
           OR (TG_OP = 'UPDATE' AND NEW.igst_slabs_json IS DISTINCT FROM OLD.igst_slabs_json AND NEW.igst_slabs_jsonb IS NOT DISTINCT FROM OLD.igst_slabs_jsonb) THEN
          NEW.igst_slabs_jsonb := safe_parse_jsonb(NEW.igst_slabs_json, '[]'::jsonb);
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS sync_boe_slabs_jsonb ON import_archive_boe_details;
      CREATE TRIGGER sync_boe_slabs_jsonb BEFORE INSERT OR UPDATE ON import_archive_boe_details
        FOR EACH ROW EXECUTE FUNCTION trg_sync_boe_slabs_jsonb();

      CREATE OR REPLACE FUNCTION trg_sync_archive_tensors_jsonb()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (TG_OP = 'INSERT' AND (NEW.shape_jsonb = '[]'::jsonb AND NEW.shape_json NOT IN ('', '[]')))
           OR (TG_OP = 'UPDATE' AND NEW.shape_json IS DISTINCT FROM OLD.shape_json AND NEW.shape_jsonb IS NOT DISTINCT FROM OLD.shape_jsonb) THEN
          NEW.shape_jsonb := safe_parse_jsonb(NEW.shape_json, '[]'::jsonb);
        END IF;
        IF (TG_OP = 'INSERT' AND (NEW.tensor_values_jsonb = '[]'::jsonb AND NEW.tensor_values_json NOT IN ('', '[]')))
           OR (TG_OP = 'UPDATE' AND NEW.tensor_values_json IS DISTINCT FROM OLD.tensor_values_json AND NEW.tensor_values_jsonb IS NOT DISTINCT FROM OLD.tensor_values_jsonb) THEN
          NEW.tensor_values_jsonb := safe_parse_jsonb(NEW.tensor_values_json, '[]'::jsonb);
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS sync_archive_tensors_jsonb ON import_archive_tensors;
      CREATE TRIGGER sync_archive_tensors_jsonb BEFORE INSERT OR UPDATE ON import_archive_tensors
        FOR EACH ROW EXECUTE FUNCTION trg_sync_archive_tensors_jsonb();

      CREATE OR REPLACE FUNCTION trg_sync_gst_portal_raw_jsonb()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (TG_OP = 'INSERT' AND (NEW.raw_jsonb = '{}'::jsonb AND NEW.raw_json NOT IN ('', '{}')))
           OR (TG_OP = 'UPDATE' AND NEW.raw_json IS DISTINCT FROM OLD.raw_json AND NEW.raw_jsonb IS NOT DISTINCT FROM OLD.raw_jsonb) THEN
          NEW.raw_jsonb := safe_parse_jsonb(NEW.raw_json, '{}'::jsonb);
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS sync_gst_portal_raw_jsonb ON gst_portal_records;
      CREATE TRIGGER sync_gst_portal_raw_jsonb BEFORE INSERT OR UPDATE ON gst_portal_records
        FOR EACH ROW EXECUTE FUNCTION trg_sync_gst_portal_raw_jsonb();

      CREATE OR REPLACE FUNCTION trg_sync_ml_registry_params_jsonb()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (TG_OP = 'INSERT' AND (NEW.parameters_jsonb = '{}'::jsonb AND NEW.parameters_json NOT IN ('', '{}')))
           OR (TG_OP = 'UPDATE' AND NEW.parameters_json IS DISTINCT FROM OLD.parameters_json AND NEW.parameters_jsonb IS NOT DISTINCT FROM OLD.parameters_jsonb) THEN
          NEW.parameters_jsonb := safe_parse_jsonb(NEW.parameters_json, '{}'::jsonb);
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS sync_ml_registry_params_jsonb ON ml_model_registry;
      CREATE TRIGGER sync_ml_registry_params_jsonb BEFORE INSERT OR UPDATE ON ml_model_registry
        FOR EACH ROW EXECUTE FUNCTION trg_sync_ml_registry_params_jsonb();

      CREATE OR REPLACE FUNCTION trg_sync_xml_jobs_summary_jsonb()
      RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF (TG_OP = 'INSERT' AND (NEW.summary_jsonb = '{}'::jsonb AND NEW.summary_json NOT IN ('', '{}')))
           OR (TG_OP = 'UPDATE' AND NEW.summary_json IS DISTINCT FROM OLD.summary_json AND NEW.summary_jsonb IS NOT DISTINCT FROM OLD.summary_jsonb) THEN
          NEW.summary_jsonb := safe_parse_jsonb(NEW.summary_json, '{}'::jsonb);
        END IF;
        RETURN NEW;
      END;
      $$;
      DROP TRIGGER IF EXISTS sync_xml_jobs_summary_jsonb ON xml_import_jobs;
      CREATE TRIGGER sync_xml_jobs_summary_jsonb BEFORE INSERT OR UPDATE ON xml_import_jobs
        FOR EACH ROW EXECUTE FUNCTION trg_sync_xml_jobs_summary_jsonb();
    `);

    console.log("=== 3. Migrating existing non-accounting text JSON -> jsonb ===");
    const m1 = await client.query(`
      UPDATE import_document_archives
      SET file_names_jsonb = safe_parse_jsonb(file_names_json, '[]'::jsonb),
          payload_jsonb = safe_parse_jsonb(payload_json, '{}'::jsonb),
          extra_unstructured_jsonb = CASE
            WHEN extra_unstructured_jsonb = '{}'::jsonb THEN safe_parse_jsonb(payload_json, '{}'::jsonb) -> 'extraUnstructured'
            ELSE extra_unstructured_jsonb
          END
      WHERE (payload_jsonb = '{}'::jsonb AND payload_json NOT IN ('', '{}'))
         OR (file_names_jsonb = '[]'::jsonb AND file_names_json NOT IN ('', '[]'));
    `);
    await client.query(`UPDATE import_document_archives SET extra_unstructured_jsonb = '{}'::jsonb WHERE extra_unstructured_jsonb IS NULL;`);
    const m2 = await client.query(`
      UPDATE import_archive_boe_details
      SET igst_slabs_jsonb = safe_parse_jsonb(igst_slabs_json, '[]'::jsonb)
      WHERE igst_slabs_jsonb = '[]'::jsonb AND igst_slabs_json NOT IN ('', '[]');
    `);
    const m3 = await client.query(`
      UPDATE import_archive_tensors
      SET shape_jsonb = safe_parse_jsonb(shape_json, '[]'::jsonb),
          tensor_values_jsonb = safe_parse_jsonb(tensor_values_json, '[]'::jsonb)
      WHERE (shape_jsonb = '[]'::jsonb AND shape_json NOT IN ('', '[]'))
         OR (tensor_values_jsonb = '[]'::jsonb AND tensor_values_json NOT IN ('', '[]'));
    `);
    const m4 = await client.query(`
      UPDATE gst_portal_records
      SET raw_jsonb = safe_parse_jsonb(raw_json, '{}'::jsonb)
      WHERE raw_jsonb = '{}'::jsonb AND raw_json NOT IN ('', '{}');
    `);
    const m5 = await client.query(`
      UPDATE ml_model_registry
      SET parameters_jsonb = safe_parse_jsonb(parameters_json, '{}'::jsonb)
      WHERE parameters_jsonb = '{}'::jsonb AND parameters_json NOT IN ('', '{}');
    `);
    const m6 = await client.query(`
      UPDATE xml_import_jobs
      SET summary_jsonb = safe_parse_jsonb(summary_json, '{}'::jsonb)
      WHERE summary_jsonb = '{}'::jsonb AND summary_json NOT IN ('', '{}');
    `);
    console.log("JSONB migrated rows:", {
      import_document_archives: m1.rowCount,
      import_archive_boe_details: m2.rowCount,
      import_archive_tensors: m3.rowCount,
      gst_portal_records: m4.rowCount,
      ml_model_registry: m5.rowCount,
      xml_import_jobs: m6.rowCount,
    });

    console.log("=== 4. Enabling pgvector + HNSW cosine indexes & migrating embeddings ===");
    let pgVecEnabled = false;
    try {
      await client.query(`
        CREATE EXTENSION IF NOT EXISTS vector;
        ALTER TABLE import_document_archives ADD COLUMN IF NOT EXISTS embedding_vector vector;
        ALTER TABLE import_document_archives ADD COLUMN IF NOT EXISTS embedding_vec_256 vector(256);
        ALTER TABLE import_document_archives ADD COLUMN IF NOT EXISTS embedding_vec_768 vector(768);
        ALTER TABLE import_archive_tensors ADD COLUMN IF NOT EXISTS embedding_vec_128 vector(128);
        CREATE INDEX IF NOT EXISTS idx_import_doc_archives_vec256_hnsw
          ON import_document_archives USING hnsw (embedding_vec_256 vector_cosine_ops);
        CREATE INDEX IF NOT EXISTS idx_import_doc_archives_vec768_hnsw
          ON import_document_archives USING hnsw (embedding_vec_768 vector_cosine_ops)
          WHERE embedding_vec_768 IS NOT NULL;
        CREATE INDEX IF NOT EXISTS idx_import_tensors_vec128_hnsw
          ON import_archive_tensors USING hnsw (embedding_vec_128 vector_cosine_ops)
          WHERE embedding_vec_128 IS NOT NULL;
      `);
      pgVecEnabled = true;
    } catch (err) {
      console.warn("WARNING: pgvector extension not available on this host yet (install `postgresql-18-pgvector` on Ubuntu VPS and re-run):", err.message);
    }

    if (pgVecEnabled) {
      const arcs = await client.query(`
        SELECT id, searchable_text, embedding_json
        FROM import_document_archives
        WHERE embedding_vec_256 IS NULL OR (embedding_vector IS NULL AND embedding_json NOT IN ('', '[]'));
      `);
      let arcVecUpdated = 0;
      for (const row of arcs.rows) {
        let parsedVec = [];
        try { parsedVec = JSON.parse(row.embedding_json || "[]"); } catch { parsedVec = []; }
        const litAny = toVecLit(parsedVec);
        const vec256 = parsedVec.length === 256 ? parsedVec : computeLocalHashVector(row.searchable_text || "", 256);
        const lit256 = toVecLit(vec256, 256);
        const lit768 = parsedVec.length === 768 ? toVecLit(parsedVec, 768) : null;
        await client.query(
          `UPDATE import_document_archives
           SET embedding_vector = COALESCE(embedding_vector, $1::vector),
               embedding_vec_256 = COALESCE(embedding_vec_256, $2::vector(256)),
               embedding_vec_768 = COALESCE(embedding_vec_768, $3::vector(768))
           WHERE id = $4`,
          [litAny, lit256, lit768, row.id]
        );
        arcVecUpdated++;
      }

      const tensors = await client.query(`
        SELECT id, tensor_values_json
        FROM import_archive_tensors
        WHERE embedding_vec_128 IS NULL AND aspect IN ('HEADER_META','BOE_CUSTOMS_DUTIES','LOGISTICS_PACKING');
      `);
      let tenVecUpdated = 0;
      for (const row of tensors.rows) {
        let mat = [];
        try { mat = JSON.parse(row.tensor_values_json || "[]"); } catch { mat = []; }
        const firstRow = Array.isArray(mat[0]) ? mat[0] : [];
        const lit128 = toVecLit(firstRow, 128);
        if (lit128) {
          await client.query(
            `UPDATE import_archive_tensors SET embedding_vec_128 = $1::vector(128) WHERE id = $2`,
            [lit128, row.id]
          );
          tenVecUpdated++;
        }
      }
      console.log("pgvector migrated rows:", { archives: arcVecUpdated, tensors_128: tenVecUpdated });
    }

    console.log("DONE: Core accounting SQL tables untouched; non-accounting data upgraded to jsonb + pgvector.");
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error("MIGRATION FAILED:", err);
  process.exit(1);
});
