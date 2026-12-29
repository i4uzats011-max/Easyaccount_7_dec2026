import { NextResponse, connection } from "next/server";
import { sql } from "drizzle-orm";
import { db } from "@/db";
import { requireSessionUser } from "@/lib/auth/server";
import { CUSTOMS_DOC_SCHEMAS_SEED } from "@/lib/customs-doc-schemas-seed";

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const category = (url.searchParams.get("category") || "").trim().toUpperCase();
  const docCode = (url.searchParams.get("docCode") || "").trim().toUpperCase();

  try {
    const res = await db.execute(sql`
      SELECT doc_code, version, category, authority, status, schema_jsonb
      FROM customs_doc_schemas_jsonb
      ORDER BY category, doc_code
    `);
    const rows = (res.rows || []) as Array<{
      doc_code: string;
      version: string;
      category: string;
      authority: string;
      status: string;
      schema_jsonb: Record<string, unknown>;
    }>;
    const filtered = rows.filter(
      (r) => (!category || r.category === category) && (!docCode || r.doc_code === docCode)
    );
    return NextResponse.json({
      ok: true,
      source: "POSTGRES_JSONB",
      total: filtered.length,
      schemas: filtered,
    });
  } catch {
    const fallback = CUSTOMS_DOC_SCHEMAS_SEED.filter(
      (s) => (!category || s.category === category) && (!docCode || s.docCode === docCode)
    );
    return NextResponse.json({
      ok: true,
      source: "IN_MEMORY_SEED",
      total: fallback.length,
      schemas: fallback.map((s) => ({
        doc_code: s.docCode,
        version: s.version,
        category: s.category,
        authority: s.authority,
        status: s.status,
        schema_jsonb: s,
      })),
    });
  }
}
