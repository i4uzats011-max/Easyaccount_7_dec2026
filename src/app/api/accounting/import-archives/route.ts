import { NextResponse, connection } from "next/server";
import { and, desc, eq, gte, ilike, inArray, lte } from "drizzle-orm";
import { db } from "@/db";
import {
  importArchiveBoeDetails,
  importArchiveItems,
  importArchiveLogistics,
  importArchiveTensors,
  importDocumentArchives,
} from "@/db/schema";
import { ensureErpSchemaReady, ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { computeLocalHashVector, cosineSimilarity } from "@/lib/import-archive";
import { generateQueryTensor } from "@/lib/tf-archive-client";
import { queryArchiveSimilaritiesPgVector } from "@/lib/unstructured-store";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Multi-Table Reference Archive API (strictly separate from ACID accounting tables).
 * Fast B-Tree indexed filters: `?boe=`, `?invoice=`, `?container=`, `?bl=`, `?hsn=`, `?item=`, `?from=`, `?to=`, `?aspect=`.
 * Also supports structured multi-aspect TensorFlow similarity search (`?q=...`).
 */
export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = (url.searchParams.get("tenantId") || "").trim();
  const entityId = (url.searchParams.get("entityId") || "").trim();
  const archiveId = (url.searchParams.get("id") || "").trim();
  const boeNo = (url.searchParams.get("boe") || "").trim();
  const invoiceNo = (url.searchParams.get("invoice") || "").trim();
  const containerNo = (url.searchParams.get("container") || "").trim();
  const blNo = (url.searchParams.get("bl") || "").trim();
  const hsnCode = (url.searchParams.get("hsn") || "").trim();
  const itemQuery = (url.searchParams.get("item") || "").trim();
  const fromDate = (url.searchParams.get("from") || "").trim();
  const toDate = (url.searchParams.get("to") || "").trim();
  const aspect = (url.searchParams.get("aspect") || "HEADER_META").trim().toUpperCase();
  const searchQuery = (url.searchParams.get("q") || "").trim();
  const download = url.searchParams.get("download") === "1";

  if (!tenantId || !UUID_RE.test(tenantId)) return NextResponse.json({ error: "Valid tenantId UUID required" }, { status: 400 });
  if (archiveId && !UUID_RE.test(archiveId)) return NextResponse.json({ error: "Valid archive id UUID required" }, { status: 400 });
  if (entityId && entityId !== "ALL" && !UUID_RE.test(entityId)) return NextResponse.json({ error: "Valid entityId UUID required" }, { status: 400 });
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  await ensureErpSchemaReady();

  if (archiveId) {
    const [header] = await db
      .select()
      .from(importDocumentArchives)
      .where(and(eq(importDocumentArchives.id, archiveId), eq(importDocumentArchives.tenant_id, tenantId)))
      .limit(1);
    if (!header) return NextResponse.json({ error: "Archive not found" }, { status: 404 });
    if (access.permissions.entityId && header.entity_id && access.permissions.entityId !== header.entity_id) {
      return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
    }

    const [boeRows, logRows, itemRows, tensorRows] = await Promise.all([
      db.select().from(importArchiveBoeDetails).where(eq(importArchiveBoeDetails.archive_id, archiveId)),
      db.select().from(importArchiveLogistics).where(eq(importArchiveLogistics.archive_id, archiveId)),
      db.select().from(importArchiveItems).where(eq(importArchiveItems.archive_id, archiveId)),
      db.select().from(importArchiveTensors).where(eq(importArchiveTensors.archive_id, archiveId)),
    ]);

    if (download) {
      const slug = (header.boe_no || header.invoice_no || header.doc_number || header.id.slice(0, 8))
        .replace(/[^A-Za-z0-9_-]/g, "_")
        .slice(0, 48);
      const bundle = {
        schemaVersion: "2.0-jsonb-pgvector",
        referenceOnly: true,
        header: {
          ...header,
          payload_json: undefined,
          embedding_json: undefined,
          embedding_vector: undefined,
          embedding_vec_256: undefined,
          embedding_vec_768: undefined,
        },
        boeDetails: boeRows[0] || null,
        logistics: logRows[0] || null,
        items: itemRows,
        tensors: tensorRows.map((t) => {
          const safeParse = (s: string | null | undefined) => {
            try { return JSON.parse(s || "[]"); } catch { return []; }
          };
          return {
            aspect: t.aspect,
            framework: t.framework,
            dtype: t.dtype,
            shape: t.shape_jsonb ?? safeParse(t.shape_json),
            values: t.tensor_values_jsonb ?? safeParse(t.tensor_values_json),
          };
        }),
      };
      return new NextResponse(JSON.stringify(bundle, null, 2), {
        status: 200,
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="import-multitable-tf-${slug}.json"`,
        },
      });
    }

    return NextResponse.json({
      ok: true,
      archive: { ...header, embedding_json: undefined },
      boeDetails: boeRows[0] || null,
      logistics: logRows[0] || null,
      items: itemRows,
      tensors: tensorRows.map((t) => {
        let shape: unknown = [];
        try { shape = JSON.parse(t.shape_json || "[]"); } catch { shape = []; }
        return {
          aspect: t.aspect,
          framework: t.framework,
          dtype: t.dtype,
          shape,
        };
      }),
    });
  }

  // Fast indexed pre-filters across child tables
  let candidateIds: string[] | null = null;
  const mergeCandidates = (current: string[] | null, next: string[]): string[] => {
    if (current === null) return next;
    const s = new Set(next);
    return current.filter((id) => s.has(id));
  };

  if (hsnCode || itemQuery) {
    const ic = [eq(importArchiveItems.tenant_id, tenantId)];
    if (hsnCode) ic.push(ilike(importArchiveItems.hsn_code, `${hsnCode}%`));
    if (itemQuery) ic.push(ilike(importArchiveItems.item_name, `%${itemQuery}%`));
    const hits = await db.select({ archive_id: importArchiveItems.archive_id }).from(importArchiveItems).where(and(...ic)).limit(500);
    candidateIds = mergeCandidates(candidateIds, Array.from(new Set(hits.map((h) => h.archive_id))));
  }
  if (containerNo || blNo) {
    const lc = [eq(importArchiveLogistics.tenant_id, tenantId)];
    if (containerNo) lc.push(ilike(importArchiveLogistics.container_no, `%${containerNo}%`));
    if (blNo) lc.push(ilike(importArchiveLogistics.bl_no, `%${blNo}%`));
    const hits = await db.select({ archive_id: importArchiveLogistics.archive_id }).from(importArchiveLogistics).where(and(...lc)).limit(500);
    candidateIds = mergeCandidates(candidateIds, Array.from(new Set(hits.map((h) => h.archive_id))));
  }
  if (candidateIds !== null && candidateIds.length === 0) {
    return NextResponse.json({ ok: true, archives: [] });
  }

  const branchEntityId = access.permissions.entityId;
  if (branchEntityId && entityId && entityId !== "ALL" && entityId !== branchEntityId) {
    return NextResponse.json({ error: "Forbidden for this branch/entity." }, { status: 403 });
  }
  const effectiveEntityId = branchEntityId || (entityId && entityId !== "ALL" ? entityId : "");
  const conditions = [eq(importDocumentArchives.tenant_id, tenantId)];
  if (effectiveEntityId) conditions.push(eq(importDocumentArchives.entity_id, effectiveEntityId));
  if (boeNo) conditions.push(ilike(importDocumentArchives.boe_no, `${boeNo}%`));
  if (invoiceNo) conditions.push(ilike(importDocumentArchives.invoice_no, `${invoiceNo}%`));
  if (fromDate && /^\d{4}-\d{2}-\d{2}$/.test(fromDate)) conditions.push(gte(importDocumentArchives.doc_date, fromDate));
  if (toDate && /^\d{4}-\d{2}-\d{2}$/.test(toDate)) conditions.push(lte(importDocumentArchives.doc_date, toDate));
  if (candidateIds !== null && candidateIds.length > 0) conditions.push(inArray(importDocumentArchives.id, candidateIds));

  const rows = await db
    .select({
      id: importDocumentArchives.id,
      entity_id: importDocumentArchives.entity_id,
      voucher_id: importDocumentArchives.voucher_id,
      doc_kind: importDocumentArchives.doc_kind,
      doc_number: importDocumentArchives.doc_number,
      doc_date: importDocumentArchives.doc_date,
      boe_no: importDocumentArchives.boe_no,
      boe_date: importDocumentArchives.boe_date,
      invoice_no: importDocumentArchives.invoice_no,
      invoice_date: importDocumentArchives.invoice_date,
      party_name: importDocumentArchives.party_name,
      currency_code: importDocumentArchives.currency_code,
      total_forex: importDocumentArchives.total_forex,
      total_basic_inr: importDocumentArchives.total_basic_inr,
      total_assessable_inr: importDocumentArchives.total_assessable_inr,
      total_gst_taxable_inr: importDocumentArchives.total_gst_taxable_inr,
      total_igst_inr: importDocumentArchives.total_igst_inr,
      file_names_json: importDocumentArchives.file_names_json,
      embedding_model: importDocumentArchives.embedding_model,
      embedding_dims: importDocumentArchives.embedding_dims,
      created_by: importDocumentArchives.created_by,
      created_at: importDocumentArchives.created_at,
    })
    .from(importDocumentArchives)
    .where(and(...conditions))
    .orderBy(desc(importDocumentArchives.created_at))
    .limit(searchQuery ? 250 : 100);

  if (searchQuery && rows.length > 0) {
    const allowedAspect = ["HEADER_META", "BOE_CUSTOMS_DUTIES", "LOGISTICS_PACKING", "FULL_DOC_256"].includes(aspect)
      ? (aspect as "HEADER_META" | "BOE_CUSTOMS_DUTIES" | "LOGISTICS_PACKING" | "FULL_DOC_256")
      : "HEADER_META";

    // Prefer native PostgreSQL pgvector HNSW cosine similarity search
    const pgQueryVec =
      allowedAspect === "FULL_DOC_256"
        ? computeLocalHashVector(searchQuery, 256)
        : (await generateQueryTensor(searchQuery, 128)).values;
    const pgHits = await queryArchiveSimilaritiesPgVector({
      tenantId,
      entityId: effectiveEntityId || null,
      aspect: allowedAspect,
      queryVec: pgQueryVec,
      limit: 50,
    });
    if (pgHits && pgHits.length > 0) {
      const rowById = new Map(rows.map((r) => [r.id, r]));
      const rankedPg = pgHits
        .map((hit) => {
          const rec = rowById.get(hit.archive_id);
          return rec ? { ...rec, similarity: hit.similarity, tensorAspect: allowedAspect, tensorFramework: hit.framework } : null;
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x));
      if (rankedPg.length > 0) {
        return NextResponse.json({
          ok: true,
          query: searchQuery,
          aspect: allowedAspect,
          engine: "pgvector-hnsw",
          archives: rankedPg,
        });
      }
    }

    const qTensor = allowedAspect === "FULL_DOC_256" ? await generateQueryTensor(searchQuery, 128) : { values: pgQueryVec, framework: "js-tensor-fallback" };
    const fallbackAspect = allowedAspect === "FULL_DOC_256" ? "HEADER_META" : allowedAspect;
    const tRows = await db
      .select({
        archive_id: importArchiveTensors.archive_id,
        framework: importArchiveTensors.framework,
        shape_json: importArchiveTensors.shape_json,
        tensor_values_json: importArchiveTensors.tensor_values_json,
      })
      .from(importArchiveTensors)
      .where(and(inArray(importArchiveTensors.archive_id, rows.map((r) => r.id)), eq(importArchiveTensors.aspect, fallbackAspect)));
    const tById = new Map(tRows.map((t) => [t.archive_id, t]));
    const ranked = rows
      .map((r) => {
        let sim = 0;
        const tr = tById.get(r.id);
        if (tr) {
          try {
            const mat = JSON.parse(tr.tensor_values_json || "[]") as number[][];
            if (Array.isArray(mat[0])) sim = cosineSimilarity(qTensor.values, mat[0]);
          } catch {
            sim = 0;
          }
        }
        return { ...r, similarity: Number(sim.toFixed(4)), tensorAspect: fallbackAspect, tensorFramework: tr?.framework || qTensor.framework };
      })
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 50);
    return NextResponse.json({ ok: true, query: searchQuery, aspect: fallbackAspect, engine: "js-cosine-fallback", framework: qTensor.framework, archives: ranked });
  }

  return NextResponse.json({ ok: true, archives: rows });
}
