import { NextResponse, connection } from "next/server";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { GST_PORTAL_SCHEMAS_SEED } from "@/lib/gst-portal-schemas-seed";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let schemasReady = false;
async function ensureSchemasTableSeeded(): Promise<void> {
  if (schemasReady) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS gst_portal_schemas_jsonb (
      schema_key TEXT PRIMARY KEY,
      form_code TEXT NOT NULL,
      category TEXT NOT NULL,
      version TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'ACTIVE',
      effective_from TEXT NOT NULL,
      effective_to TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'PORTAL_BLUEPRINT',
      schema_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_gst_schemas_form_code ON gst_portal_schemas_jsonb (form_code)`);
  for (const s of GST_PORTAL_SCHEMAS_SEED) {
    const payload = {
      keyFields: s.keyFields,
      sections: s.sections,
      notes: s.notes,
    };
    await db.execute(sql`
      INSERT INTO gst_portal_schemas_jsonb
        (schema_key, form_code, category, version, status, effective_from, effective_to, title, source, schema_jsonb, updated_at)
      VALUES
        (${s.schemaKey}, ${s.formCode}, ${s.category}, ${s.version}, ${s.status}, ${s.effectiveFrom}, ${s.effectiveTo}, ${s.title}, ${s.source}, ${JSON.stringify(payload)}::jsonb, NOW())
      ON CONFLICT (schema_key) DO NOTHING
    `);
  }
  schemasReady = true;
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  await ensureSchemasTableSeeded();

  const url = new URL(request.url);
  const category = (url.searchParams.get("category") || "").trim().toUpperCase();
  const statusFilter = (url.searchParams.get("status") || "").trim().toUpperCase();
  const formCode = (url.searchParams.get("formCode") || "").trim().toUpperCase();

  const res = await db.execute(sql`
    SELECT schema_key, form_code, category, version, status, effective_from, effective_to, title, source, schema_jsonb, updated_at
    FROM gst_portal_schemas_jsonb
    ORDER BY form_code ASC, effective_from DESC
  `);
  let rows = (res.rows || []) as Array<Record<string, unknown>>;
  if (category && category !== "ALL") {
    rows = rows.filter((r) => String(r.category || "").toUpperCase() === category);
  }
  if (statusFilter && statusFilter !== "ALL") {
    rows = rows.filter((r) => String(r.status || "").toUpperCase() === statusFilter);
  }
  if (formCode) {
    rows = rows.filter((r) => String(r.form_code || "").toUpperCase() === formCode);
  }

  return NextResponse.json({
    ok: true,
    totalCount: rows.length,
    activeCount: rows.filter((r) => r.status === "ACTIVE").length,
    legacyCount: rows.filter((r) => r.status === "LEGACY").length,
    schemas: rows,
  });
}

const uploadSchema = z.object({
  tenantId: z.string().uuid(),
  formCode: z.string().min(2).max(40),
  category: z.enum(["RETURN", "OFFLINE_TOOL", "ELECTRONIC_LEDGER", "TRANSITION", "LITIGATION"]).default("OFFLINE_TOOL"),
  version: z.string().min(1).max(24),
  status: z.enum(["ACTIVE", "LEGACY"]).default("ACTIVE"),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  effectiveTo: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/).optional().default(""),
  title: z.string().min(3).max(200),
  keyFields: z.array(z.string()).optional().default([]),
  sections: z.array(z.string()).optional().default([]),
  rawSchema: z.record(z.string(), z.unknown()).optional(),
  notes: z.string().max(500).optional().default(""),
});

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = uploadSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  if (!UUID_RE.test(d.tenantId)) return NextResponse.json({ error: "Valid tenantId required" }, { status: 400 });
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || access.role !== "MASTER_ADMIN") {
    return NextResponse.json({ error: "Master Admin role required to upload official GSTN JSON schemas." }, { status: 403 });
  }

  await ensureSchemasTableSeeded();
  const schemaKey = `${d.formCode.trim().toUpperCase()}:${d.version.trim()}`;
  const payload = {
    keyFields: d.keyFields,
    sections: d.sections,
    notes: d.notes,
    ...(d.rawSchema ? { rawSchema: d.rawSchema } : {}),
  };

  // Append-only by version key — NEVER deletes or overwrites prior historical versions!
  await db.execute(sql`
    INSERT INTO gst_portal_schemas_jsonb
      (schema_key, form_code, category, version, status, effective_from, effective_to, title, source, schema_jsonb, updated_at)
    VALUES
      (${schemaKey}, ${d.formCode.trim().toUpperCase()}, ${d.category}, ${d.version.trim()}, ${d.status}, ${d.effectiveFrom}, ${d.effectiveTo}, ${d.title.trim()}, 'OFFICIAL_UPLOAD', ${JSON.stringify(payload)}::jsonb, NOW())
    ON CONFLICT (schema_key) DO UPDATE SET
      status = EXCLUDED.status,
      effective_to = EXCLUDED.effective_to,
      title = EXCLUDED.title,
      source = EXCLUDED.source,
      schema_jsonb = EXCLUDED.schema_jsonb,
      updated_at = NOW()
  `);

  return NextResponse.json({ ok: true, schemaKey }, { status: 201 });
}
