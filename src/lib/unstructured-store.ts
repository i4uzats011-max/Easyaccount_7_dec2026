import "server-only";
import crypto from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { db, pool } from "@/db";
import {
  importArchiveBoeDetails,
  importArchiveItems,
  importArchiveLogistics,
  importArchiveTensors,
  importDocumentArchives,
} from "@/db/schema";
import { ensureErpSchemaReady } from "@/lib/accounting";
import {
  buildArchiveSearchableText,
  computeLocalHashVector,
  embedImportArchiveText,
  serializeImportArchive,
  type ImportArchiveDocument,
  type ImportArchiveVector,
} from "@/lib/import-archive";
import { generateMultiTableTensors, type TensorBundleResult } from "@/lib/tf-archive-client";

let pgVectorCheckCache: { ok: boolean; checkedAt: number } | null = null;

/**
 * Checks whether the connected PostgreSQL server has `pgvector` (`vector` extension)
 * AND `embedding_vec_256` column ready. Cached for 5 minutes.
 */
export async function isPgVectorReady(): Promise<boolean> {
  if (pgVectorCheckCache && Date.now() - pgVectorCheckCache.checkedAt < 300_000) {
    return pgVectorCheckCache.ok;
  }
  try {
    const res = await pool.query(
      `SELECT
         EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'vector') AS has_ext,
         EXISTS (
           SELECT 1 FROM information_schema.columns
           WHERE table_schema = 'public'
             AND table_name = 'import_document_archives'
             AND column_name = 'embedding_vec_256'
         ) AS has_col`
    );
    const ok = Boolean(res.rows[0]?.has_ext && res.rows[0]?.has_col);
    pgVectorCheckCache = { ok, checkedAt: Date.now() };
    return ok;
  } catch {
    pgVectorCheckCache = { ok: false, checkedAt: Date.now() };
    return false;
  }
}

export function resetPgVectorCache() {
  pgVectorCheckCache = null;
}

export function toPgVectorLiteral(
  vec: number[] | null | undefined,
  expectedDim?: number
): string | null {
  if (!vec || !Array.isArray(vec) || vec.length === 0) return null;
  if (expectedDim && vec.length !== expectedDim) return null;
  return `[${vec.map((n) => (Number.isFinite(n) ? Number(Number(n).toFixed(6)) : 0)).join(",")}]`;
}

/**
 * Safely sanitizes arbitrary JS values into a plain JSON-serializable object for PostgreSQL `jsonb`.
 */
export function toSafeJsonbObject(value: unknown): Record<string, unknown> {
  try {
    const parsed = JSON.parse(JSON.stringify(value ?? {}));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : { value: parsed };
  } catch {
    return {};
  }
}

export interface SaveUnstructuredArchiveParams {
  tenantId: string;
  entityId: string | null;
  voucherId?: string | null;
  docKind: ImportArchiveDocument["docKind"];
  docNumber: string;
  docDate: string;
  boeNo?: string;
  boeDate?: string;
  invoiceNo?: string;
  invoiceDate?: string;
  partyName?: string;
  currencyCode?: string;
  totalForex?: number;
  totalBasicInr?: number;
  totalAssessableInr?: number;
  totalGstTaxableInr?: number;
  totalIgstInr?: number;
  fileNames: string[];
  archiveDoc: ImportArchiveDocument;
  extraUnstructured: Record<string, unknown>;
  /** Optional raw text appended to searchable_text for vector embedding. */
  extraSearchText?: string;
  boeDetails?: {
    boeNo?: string;
    boeDate?: string;
    portCode?: string;
    challanNo?: string;
    cbicRate?: number;
    supplierName?: string;
    importerName?: string;
    importerGstin?: string;
    totalAssessableInr?: number;
    bcdInr?: number;
    swsInr?: number;
    caidcInr?: number;
    fineInr?: number;
    totalIgstInr?: number;
    totalGstTaxableInr?: number;
    totalDutyChallanInr?: number;
    igstSlabs?: Array<{ gstRate: number; igstAmount: number }>;
  } | null;
  logistics?: {
    invoiceNo?: string;
    invoiceDate?: string;
    supplierName?: string;
    countryOfOrigin?: string;
    containerNo?: string;
    blNo?: string;
    blDate?: string;
    portOfDischarge?: string;
    finalDestination?: string;
    cartons?: number;
    grossWeightKg?: number;
    fromPincode?: string;
    toPincode?: string;
    distanceKm?: number;
  } | null;
  createdBy: string;
}

export interface SaveUnstructuredArchiveResult {
  archiveId: string | null;
  vector: ImportArchiveVector;
  tfBundle: TensorBundleResult;
  storedWithPgVector: boolean;
  deduplicated?: boolean;
}

function normalizeDedupKey(raw: string | null | undefined): string {
  return String(raw || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
}

/**
 * Strips repeated/bloated fields before storing in PostgreSQL `jsonb` so ML vectors stay
 * compact, normalized, and fast (no duplicated party/item blobs across Invoice A and B).
 */
function buildCompactUnstructuredJsonb(params: {
  rawExtra: Record<string, unknown>;
  archiveDoc: ImportArchiveDocument;
}): Record<string, unknown> {
  const partyKey = normalizeDedupKey(
    params.archiveDoc.invoice?.consigneeGstin ||
      params.archiveDoc.invoice?.supplierName ||
      params.archiveDoc.company?.gstin ||
      params.archiveDoc.company?.name
  );
  const uniqueItemKeys = Array.from(
    new Set(
      (params.archiveDoc.items || [])
        .map((it) => `${normalizeDedupKey(it.hsnCode)}:${normalizeDedupKey(it.itemName)}`)
        .filter((k) => k !== ":")
    )
  );
  const uniqueHeaders = Array.isArray(params.rawExtra.headerLines)
    ? Array.from(new Set((params.rawExtra.headerLines as string[]).map((s) => String(s || "").trim()).filter(Boolean))).slice(0, 10)
    : undefined;
  const uniqueNotes = Array.isArray(params.rawExtra.notes)
    ? Array.from(new Set((params.rawExtra.notes as string[]).map((s) => String(s || "").trim()).filter(Boolean))).slice(0, 8)
    : undefined;
  const uniqueFlags = Array.isArray(params.rawExtra.gstComplianceFlags)
    ? Array.from(new Set((params.rawExtra.gstComplianceFlags as string[]).map((s) => String(s || "").trim()).filter(Boolean))).slice(0, 12)
    : undefined;

  // Omit duplicate full `parsedInvoiceSnapshot` & redundant per-page copies when already captured inside `payload_jsonb`
  const rest: Record<string, unknown> = { ...params.rawExtra };
  delete rest.parsedInvoiceSnapshot;
  delete rest.pages;
  if (typeof rest.rawPageText === "string") {
    // Collapse whitespace & cap to keep JSONB lean & ML-friendly
    rest.rawPageText = rest.rawPageText.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, 40000);
  }
  if (uniqueHeaders) rest.headerLines = uniqueHeaders;
  if (uniqueNotes) rest.notes = uniqueNotes;
  if (uniqueFlags) rest.gstComplianceFlags = uniqueFlags;

  return toSafeJsonbObject({
    ...rest,
    normalizedRefs: {
      partyKey,
      itemKeys: uniqueItemKeys,
      itemCount: uniqueItemKeys.length,
    },
  });
}

/**
 * Persists ALL non-accounting / unstructured document data into PostgreSQL `jsonb` + `pgvector`
 * with content-hash deduplication + normalized compact keys (zero duplicate bloated documents!).
 * Core accounting SQL tables are NEVER touched by this helper.
 */
export async function saveUnstructuredArchive(
  params: SaveUnstructuredArchiveParams
): Promise<SaveUnstructuredArchiveResult> {
  await ensureErpSchemaReady();

  // Deduplicate unique items inside archiveDoc before serializing & embedding
  const seenItemKeys = new Set<string>();
  const dedupedItems = (params.archiveDoc.items || []).filter((it) => {
    const k = `${normalizeDedupKey(it.itemName)}|${normalizeDedupKey(it.hsnCode)}|${Number(it.qty || 0)}|${Number(it.rateForex || 0)}`;
    if (seenItemKeys.has(k)) return false;
    seenItemKeys.add(k);
    return true;
  });
  const cleanArchiveDoc: ImportArchiveDocument = {
    ...params.archiveDoc,
    items: dedupedItems,
  };

  const baseSearchText = buildArchiveSearchableText(cleanArchiveDoc);
  const fullSearchText = params.extraSearchText
    ? `${baseSearchText} | ${params.extraSearchText}`.slice(0, 12000)
    : baseSearchText;

  // Compute deterministic SHA-256 content hash so re-uploading the exact same invoice NEVER creates a duplicate JSONB/vector row
  const contentHash = crypto
    .createHash("sha256")
    .update(
      JSON.stringify({
        t: params.tenantId,
        k: params.docKind,
        no: normalizeDedupKey(params.invoiceNo || params.docNumber),
        dt: params.docDate || "",
        p: normalizeDedupKey(params.partyName),
        amt: Number(params.totalBasicInr || 0).toFixed(2),
        txt: fullSearchText.slice(0, 2000),
      })
    )
    .digest("hex")
    .slice(0, 32);

  const vector = await embedImportArchiveText(fullSearchText);
  const vec256 = vector.vec256 ?? computeLocalHashVector(fullSearchText, 256);
  const vec768 = vector.vec768 ?? (vector.dims === 768 ? vector.values : null);
  const pgVecReady = await isPgVectorReady();

  // Return existing archive row if identical normalized content hash already exists (zero bloat, 0 duplicate vectors!)
  try {
    const existing = await db
      .select({ id: importDocumentArchives.id })
      .from(importDocumentArchives)
      .where(
        and(
          eq(importDocumentArchives.tenant_id, params.tenantId),
          sql`${importDocumentArchives.extra_unstructured_jsonb}->>'contentHash' = ${contentHash}`
        )
      )
      .limit(1);
    if (existing[0]?.id) {
      const tfBundle = await generateMultiTableTensors(cleanArchiveDoc);
      return {
        archiveId: existing[0].id,
        vector: { ...vector, vec256, vec768 },
        tfBundle,
        storedWithPgVector: pgVecReady,
        deduplicated: true,
      };
    }
  } catch {
    // proceed to insert
  }

  const compactExtra = buildCompactUnstructuredJsonb({
    rawExtra: { ...params.extraUnstructured, contentHash },
    archiveDoc: cleanArchiveDoc,
  });

  // Keep payload_jsonb normalized (do NOT duplicate extraUnstructured inside payload_jsonb!)
  const enrichedDoc: ImportArchiveDocument = {
    ...cleanArchiveDoc,
    schemaVersion: "2.0-jsonb-vector",
    vector: {
      model: vector.model,
      dims: vector.dims,
      values: vector.values,
    },
  };

  const payloadJsonObj = toSafeJsonbObject(enrichedDoc);
  const extraJsonObj = compactExtra;

  const [saved] = await db
    .insert(importDocumentArchives)
    .values({
      tenant_id: params.tenantId,
      entity_id: params.entityId,
      voucher_id: params.voucherId ?? null,
      doc_kind: params.docKind,
      doc_number: (params.docNumber || "").slice(0, 160),
      doc_date: params.docDate || "",
      boe_no: params.boeNo || "",
      boe_date: params.boeDate || "",
      invoice_no: params.invoiceNo || "",
      invoice_date: params.invoiceDate || "",
      party_name: params.partyName || "",
      currency_code: params.currencyCode || "INR",
      total_forex: Number(params.totalForex || 0).toFixed(4),
      total_basic_inr: Number(params.totalBasicInr || 0).toFixed(2),
      total_assessable_inr: Number(params.totalAssessableInr || 0).toFixed(2),
      total_gst_taxable_inr: Number(params.totalGstTaxableInr || 0).toFixed(2),
      total_igst_inr: Number(params.totalIgstInr || 0).toFixed(2),
      file_names_json: JSON.stringify(params.fileNames),
      file_names_jsonb: params.fileNames,
      searchable_text: fullSearchText,
      embedding_model: vector.model,
      embedding_dims: vector.dims,
      embedding_json: JSON.stringify(vector.values),
      payload_json: serializeImportArchive(enrichedDoc),
      payload_jsonb: payloadJsonObj,
      extra_unstructured_jsonb: extraJsonObj,
      created_by: params.createdBy,
    })
    .returning({ id: importDocumentArchives.id });

  const archiveId = saved?.id ?? null;
  const tfBundle = await generateMultiTableTensors(enrichedDoc);

  if (archiveId) {
    if (pgVecReady) {
      const litAny = toPgVectorLiteral(vector.values);
      const lit256 = toPgVectorLiteral(vec256, 256);
      const lit768 = toPgVectorLiteral(vec768, 768);
      try {
        await pool.query(
          `UPDATE import_document_archives
           SET embedding_vector = $1::vector,
               embedding_vec_256 = $2::vector(256),
               embedding_vec_768 = $3::vector(768)
           WHERE id = $4`,
          [litAny, lit256, lit768, archiveId]
        );
      } catch (err) {
        console.warn("[saveUnstructuredArchive pgvector update warning]", err);
      }
    }

    const childTasks: Promise<unknown>[] = [];

    if (params.boeDetails) {
      const slabs = params.boeDetails.igstSlabs ?? [];
      childTasks.push(
        db.insert(importArchiveBoeDetails).values({
          archive_id: archiveId,
          tenant_id: params.tenantId,
          boe_no: params.boeDetails.boeNo || "",
          boe_date: params.boeDetails.boeDate || "",
          port_code: params.boeDetails.portCode || "",
          challan_no: params.boeDetails.challanNo || "",
          cbic_rate: Number(params.boeDetails.cbicRate || 0).toFixed(6),
          supplier_name: params.boeDetails.supplierName || "",
          importer_name: params.boeDetails.importerName || "",
          importer_gstin: params.boeDetails.importerGstin || "",
          total_assessable_inr: Number(params.boeDetails.totalAssessableInr || 0).toFixed(2),
          bcd_inr: Number(params.boeDetails.bcdInr || 0).toFixed(2),
          sws_inr: Number(params.boeDetails.swsInr || 0).toFixed(2),
          caidc_inr: Number(params.boeDetails.caidcInr || 0).toFixed(2),
          fine_inr: Number(params.boeDetails.fineInr || 0).toFixed(2),
          total_igst_inr: Number(params.boeDetails.totalIgstInr || 0).toFixed(2),
          total_gst_taxable_inr: Number(params.boeDetails.totalGstTaxableInr || 0).toFixed(2),
          total_duty_challan_inr: Number(params.boeDetails.totalDutyChallanInr || 0).toFixed(2),
          igst_slabs_json: JSON.stringify(slabs),
          igst_slabs_jsonb: slabs,
        })
      );
    }

    if (params.logistics) {
      childTasks.push(
        db.insert(importArchiveLogistics).values({
          archive_id: archiveId,
          tenant_id: params.tenantId,
          invoice_no: params.logistics.invoiceNo || "",
          invoice_date: params.logistics.invoiceDate || "",
          supplier_name: params.logistics.supplierName || "",
          country_of_origin: params.logistics.countryOfOrigin || "",
          container_no: params.logistics.containerNo || "",
          bl_no: params.logistics.blNo || "",
          bl_date: params.logistics.blDate || "",
          port_of_discharge: params.logistics.portOfDischarge || "",
          final_destination: params.logistics.finalDestination || "",
          cartons: Math.round(Number(params.logistics.cartons || 0)),
          gross_weight_kg: Number(params.logistics.grossWeightKg || 0).toFixed(3),
          from_pincode: params.logistics.fromPincode || "",
          to_pincode: params.logistics.toPincode || "",
          distance_km: Math.round(Number(params.logistics.distanceKm || 0)),
        })
      );
    }

    if (enrichedDoc.items.length > 0) {
      childTasks.push(
        db.insert(importArchiveItems).values(
          enrichedDoc.items.map((it) => ({
            archive_id: archiveId,
            tenant_id: params.tenantId,
            sno: it.sno,
            item_name: it.itemName,
            raw_boe_description: it.rawBoeDescription || "",
            hsn_code: it.hsnCode || "",
            qty: Number(it.qty || 0).toFixed(4),
            unit: it.unit || "PCS",
            alt_qty: Number(it.altQty || 0).toFixed(4),
            alt_unit: it.altUnit || "",
            rate_forex: Number(it.rateForex || 0).toFixed(6),
            amount_forex: Number(it.amountForex || 0).toFixed(4),
            txn_amount_inr: Number(it.txnAmountInr || 0).toFixed(2),
            boe_assessable_inr: Number(it.boeAssessableValueInr || 0).toFixed(2),
            bcd_inr: Number(it.bcdAmountInr || 0).toFixed(2),
            sws_inr: Number(it.swsAmountInr || 0).toFixed(2),
            caidc_inr: Number(it.caidcOrOtherDutyInr || 0).toFixed(2),
            gst_taxable_inr: Number(it.gstTaxableValueInr || 0).toFixed(2),
            gst_rate: Number(it.gstRate || 0).toFixed(2),
            igst_inr: Number(it.igstOrGstAmountInr || 0).toFixed(2),
            godown_name: it.godownName || "Main Location",
          }))
        )
      );
    }

    if (tfBundle.tensors.length > 0) {
      childTasks.push(
        (async () => {
          const insertedTensors = await db
            .insert(importArchiveTensors)
            .values(
              tfBundle.tensors.map((t) => ({
                archive_id: archiveId,
                tenant_id: params.tenantId,
                aspect: t.aspect,
                framework: t.framework,
                dtype: t.dtype,
                shape_json: JSON.stringify(t.shape),
                shape_jsonb: t.shape,
                tensor_values_json: JSON.stringify(t.values),
                tensor_values_jsonb: t.values,
              }))
            )
            .returning({ id: importArchiveTensors.id, aspect: importArchiveTensors.aspect });

          if (pgVecReady) {
            for (const row of insertedTensors) {
              const src = tfBundle.tensors.find((t) => t.aspect === row.aspect);
              const firstVec = src && Array.isArray(src.values[0]) ? src.values[0] : null;
              const lit128 = toPgVectorLiteral(firstVec, 128);
              if (lit128) {
                await pool
                  .query(
                    `UPDATE import_archive_tensors SET embedding_vec_128 = $1::vector(128) WHERE id = $2`,
                    [lit128, row.id]
                  )
                  .catch(() => undefined);
              }
            }
          }
        })()
      );
    }

    await Promise.all(childTasks);
  }

  return {
    archiveId,
    vector: { ...vector, vec256, vec768 },
    tfBundle,
    storedWithPgVector: pgVecReady,
  };
}

/**
 * Native PostgreSQL pgvector cosine similarity search across unstructured document archives.
 * Uses HNSW index on `import_archive_tensors.embedding_vec_128` or `import_document_archives.embedding_vec_256`.
 */
export async function queryArchiveSimilaritiesPgVector(params: {
  tenantId: string;
  entityId?: string | null;
  aspect?: "HEADER_META" | "BOE_CUSTOMS_DUTIES" | "LOGISTICS_PACKING" | "FULL_DOC_256";
  queryVec: number[];
  limit?: number;
}): Promise<Array<{ archive_id: string; similarity: number; framework: string }> | null> {
  if (!(await isPgVectorReady())) return null;
  const maxRows = Math.min(Math.max(params.limit || 50, 1), 200);
  const aspect = params.aspect || "HEADER_META";

  try {
    if (aspect === "FULL_DOC_256") {
      const lit = toPgVectorLiteral(params.queryVec, 256);
      if (!lit) return null;
      const res = await pool.query(
        `SELECT id AS archive_id,
                embedding_model AS framework,
                GREATEST(0, LEAST(1, 1 - (embedding_vec_256 <=> $1::vector(256)))) AS similarity
         FROM import_document_archives
         WHERE tenant_id = $2
           AND ($3::uuid IS NULL OR entity_id = $3::uuid)
           AND embedding_vec_256 IS NOT NULL
         ORDER BY embedding_vec_256 <=> $1::vector(256) ASC
         LIMIT $4`,
        [lit, params.tenantId, params.entityId && params.entityId !== "ALL" ? params.entityId : null, maxRows]
      );
      return res.rows.map((r) => ({
        archive_id: String(r.archive_id),
        similarity: Number(Number(r.similarity || 0).toFixed(4)),
        framework: String(r.framework || "pgvector-256"),
      }));
    }

    const lit = toPgVectorLiteral(params.queryVec, 128);
    if (!lit) return null;
    const res = await pool.query(
      `SELECT t.archive_id,
              t.framework,
              GREATEST(0, LEAST(1, 1 - (t.embedding_vec_128 <=> $1::vector(128)))) AS similarity
       FROM import_archive_tensors t
       INNER JOIN import_document_archives a ON a.id = t.archive_id
       WHERE t.tenant_id = $2
         AND t.aspect = $3
         AND ($4::uuid IS NULL OR a.entity_id = $4::uuid)
         AND t.embedding_vec_128 IS NOT NULL
       ORDER BY t.embedding_vec_128 <=> $1::vector(128) ASC
       LIMIT $5`,
      [lit, params.tenantId, aspect, params.entityId && params.entityId !== "ALL" ? params.entityId : null, maxRows]
    );
    return res.rows.map((r) => ({
      archive_id: String(r.archive_id),
      similarity: Number(Number(r.similarity || 0).toFixed(4)),
      framework: `${String(r.framework || "pgvector-128")}+pgvector`,
    }));
  } catch (err) {
    console.warn("[queryArchiveSimilaritiesPgVector fallback]", err);
    return null;
  }
}
