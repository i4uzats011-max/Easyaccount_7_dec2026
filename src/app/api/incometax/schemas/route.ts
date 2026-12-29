import { NextResponse, connection } from "next/server";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { ITD_PORTAL_SCHEMAS_SEED } from "@/lib/itd-portal-schemas-seed";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let ready = false;
async function ensureItdSchemasSeeded(): Promise<void> {
  if (ready) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS itd_portal_schemas_jsonb (
      schema_key TEXT PRIMARY KEY,
      form_code TEXT NOT NULL,
      category TEXT NOT NULL,
      suite_group TEXT NOT NULL DEFAULT 'ITR_SUITE',
      standalone_eligible BOOLEAN NOT NULL DEFAULT TRUE,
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
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_itd_schemas_form_code ON itd_portal_schemas_jsonb (form_code)`);
  await db.execute(sql`CREATE INDEX IF NOT EXISTS idx_itd_schemas_suite ON itd_portal_schemas_jsonb (suite_group)`);

  for (const s of ITD_PORTAL_SCHEMAS_SEED) {
    const payload = {
      applicableTo: s.applicableTo,
      keyFields: s.keyFields,
      sections: s.sections,
      notes: s.notes,
    };
    await db.execute(sql`
      INSERT INTO itd_portal_schemas_jsonb
        (schema_key, form_code, category, suite_group, standalone_eligible, version, status, effective_from, effective_to, title, source, schema_jsonb, updated_at)
      VALUES
        (${s.schemaKey}, ${s.formCode}, ${s.category}, ${s.suiteGroup}, ${s.standaloneEligible}, ${s.version}, ${s.status}, ${s.effectiveFrom}, ${s.effectiveTo}, ${s.title}, ${s.source}, ${JSON.stringify(payload)}::jsonb, NOW())
      ON CONFLICT (schema_key) DO NOTHING
    `);
  }
  ready = true;
}

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  await ensureItdSchemasSeeded();

  const url = new URL(request.url);
  const category = (url.searchParams.get("category") || "").trim().toUpperCase();
  const statusFilter = (url.searchParams.get("status") || "").trim().toUpperCase();
  const suiteGroup = (url.searchParams.get("suiteGroup") || "").trim().toUpperCase();
  const formCode = (url.searchParams.get("formCode") || "").trim().toUpperCase();

  const res = await db.execute(sql`
    SELECT schema_key, form_code, category, suite_group, standalone_eligible, version, status, effective_from, effective_to, title, source, schema_jsonb, updated_at
    FROM itd_portal_schemas_jsonb
    ORDER BY category ASC, form_code ASC, effective_from DESC
  `);
  let rows = (res.rows || []) as Array<Record<string, unknown>>;
  if (category && category !== "ALL") rows = rows.filter((r) => String(r.category || "").toUpperCase() === category);
  if (statusFilter && statusFilter !== "ALL") rows = rows.filter((r) => String(r.status || "").toUpperCase() === statusFilter);
  if (suiteGroup && suiteGroup !== "ALL") rows = rows.filter((r) => String(r.suite_group || "").toUpperCase() === suiteGroup);
  if (formCode) rows = rows.filter((r) => String(r.form_code || "").toUpperCase() === formCode);

  return NextResponse.json({
    ok: true,
    totalCount: rows.length,
    activeCount: rows.filter((r) => r.status === "ACTIVE").length,
    legacyCount: rows.filter((r) => r.status === "LEGACY").length,
    schemas: rows,
  });
}

const uploadItdSchema = z.object({
  tenantId: z.string().uuid(),
  formCode: z.string().min(1).max(40),
  category: z.enum(["ITR", "TAX_AUDIT", "TDS_TCS", "STATUTORY_FORM", "STATEMENT", "CHALLAN", "APPEAL"]).default("ITR"),
  suiteGroup: z.enum(["ITR_SUITE", "TDS_SUITE", "AUDIT_SUITE", "COMMON"]).default("ITR_SUITE"),
  standaloneEligible: z.boolean().optional().default(true),
  version: z.string().min(1).max(40),
  status: z.enum(["ACTIVE", "LEGACY"]).default("ACTIVE"),
  effectiveFrom: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  effectiveTo: z.string().regex(/^(\d{4}-\d{2}-\d{2})?$/).optional().default(""),
  title: z.string().min(3).max(200),
  applicableTo: z.string().max(240).optional().default(""),
  keyFields: z.array(z.string()).optional().default([]),
  sections: z.array(z.string()).optional().default([]),
  rawSchema: z.record(z.string(), z.unknown()).optional(),
  notes: z.string().max(500).optional().default(""),
});

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = uploadItdSchema.safeParse(body);
  if (!parsed.success) return NextResponse.json({ error: parsed.error.flatten() }, { status: 400 });

  const d = parsed.data;
  if (!UUID_RE.test(d.tenantId)) return NextResponse.json({ error: "Valid tenantId required" }, { status: 400 });
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || access.role !== "MASTER_ADMIN") {
    return NextResponse.json({ error: "Master Admin role required to upload official ITD JSON schemas." }, { status: 403 });
  }

  await ensureItdSchemasSeeded();
  const schemaKey = `${d.formCode.trim().toUpperCase()}:${d.version.trim()}`;
  const payload = {
    applicableTo: d.applicableTo,
    keyFields: d.keyFields,
    sections: d.sections,
    notes: d.notes,
    ...(d.rawSchema ? { rawSchema: d.rawSchema } : {}),
  };

  // Append-only by version key — preserves every historical AY schema!
  await db.execute(sql`
    INSERT INTO itd_portal_schemas_jsonb
      (schema_key, form_code, category, suite_group, standalone_eligible, version, status, effective_from, effective_to, title, source, schema_jsonb, updated_at)
    VALUES
      (${schemaKey}, ${d.formCode.trim().toUpperCase()}, ${d.category}, ${d.suiteGroup}, ${d.standaloneEligible}, ${d.version.trim()}, ${d.status}, ${d.effectiveFrom}, ${d.effectiveTo}, ${d.title.trim()}, 'OFFICIAL_UPLOAD', ${JSON.stringify(payload)}::jsonb, NOW())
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
