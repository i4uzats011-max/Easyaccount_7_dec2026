import { NextResponse, connection } from "next/server";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { ensureTenantAccess } from "@/lib/accounting";
import { requireSessionUser } from "@/lib/auth/server";
import { recordGstinStatusSnapshot } from "@/lib/gstin-status-history";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

let tableReady = false;
async function ensurePartyLocationsTable() {
  if (tableReady) return;
  await db.execute(sql`
    CREATE TABLE IF NOT EXISTS party_addresses_gstins (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      tenant_id UUID NOT NULL,
      party_id UUID NOT NULL,
      label TEXT NOT NULL DEFAULT 'Branch',
      trade_name TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT '',
      pincode TEXT NOT NULL DEFAULT '',
      country TEXT NOT NULL DEFAULT 'India',
      gstin TEXT NOT NULL DEFAULT '',
      taxpayer_type TEXT NOT NULL DEFAULT '',
      gst_status TEXT NOT NULL DEFAULT '',
      is_default BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  await db.execute(sql`
    CREATE INDEX IF NOT EXISTS idx_party_addresses_gstins_party
    ON party_addresses_gstins (tenant_id, party_id)
  `);
  tableReady = true;
}

const createSchema = z.object({
  tenantId: z.string().uuid(),
  partyId: z.string().uuid(),
  label: z.string().max(80).default("Branch"),
  tradeName: z.string().max(200).optional().default(""),
  address: z.string().max(400).optional().default(""),
  state: z.string().max(80).optional().default(""),
  pincode: z.string().max(12).optional().default(""),
  country: z.string().max(64).optional().default("India"),
  gstin: z.string().max(20).optional().default(""),
  taxpayerType: z.string().max(80).optional().default(""),
  gstStatus: z.string().max(40).optional().default(""),
  isDefault: z.boolean().optional().default(false),
});

export async function GET(request: Request) {
  await connection();
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = (url.searchParams.get("tenantId") || "").trim();
  const partyId = (url.searchParams.get("partyId") || "").trim();
  if (!UUID_RE.test(tenantId) || !UUID_RE.test(partyId)) {
    return NextResponse.json({ error: "Valid tenantId and partyId UUIDs required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access) return NextResponse.json({ error: "Forbidden" }, { status: 403 });

  await ensurePartyLocationsTable();
  const res = await db.execute(sql`
    SELECT id, party_id, label, trade_name, address, state, pincode, country,
           gstin, taxpayer_type, gst_status, is_default, created_at
    FROM party_addresses_gstins
    WHERE tenant_id = ${tenantId}::uuid AND party_id = ${partyId}::uuid
    ORDER BY is_default DESC, created_at ASC
  `);
  return NextResponse.json({ ok: true, locations: res.rows ?? [] });
}

export async function POST(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const body = await request.json().catch(() => null);
  const parsed = createSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json({ error: "Invalid location payload", details: parsed.error.flatten() }, { status: 400 });
  }
  const d = parsed.data;
  const access = await ensureTenantAccess(d.tenantId, user.id, user.email);
  if (!access || (!access.permissions.canCreate && access.role !== "MASTER_ADMIN")) {
    return NextResponse.json({ error: "Write permission required" }, { status: 403 });
  }

  await ensurePartyLocationsTable();
  const cleanGstin = d.gstin.trim().toUpperCase();
  if (d.isDefault) {
    await db.execute(sql`
      UPDATE party_addresses_gstins
      SET is_default = FALSE
      WHERE tenant_id = ${d.tenantId}::uuid AND party_id = ${d.partyId}::uuid
    `);
  }
  const res = await db.execute(sql`
    INSERT INTO party_addresses_gstins
      (tenant_id, party_id, label, trade_name, address, state, pincode, country, gstin, taxpayer_type, gst_status, is_default)
    VALUES
      (${d.tenantId}::uuid, ${d.partyId}::uuid, ${d.label.trim() || "Branch"}, ${d.tradeName.trim()},
       ${d.address.trim()}, ${d.state.trim()}, ${d.pincode.replace(/\D/g, "").slice(0, 6)},
       ${d.country.trim() || "India"}, ${cleanGstin}, ${d.taxpayerType.trim()}, ${d.gstStatus.trim()}, ${d.isDefault})
    RETURNING id, party_id, label, trade_name, address, state, pincode, country,
              gstin, taxpayer_type, gst_status, is_default, created_at
  `);
  if (cleanGstin.length === 15 && (d.taxpayerType || d.gstStatus)) {
    await recordGstinStatusSnapshot({
      gstin: cleanGstin,
      taxpayerType: d.taxpayerType,
      status: d.gstStatus,
      source: "PARTY_BRANCH",
    });
  }
  return NextResponse.json({ ok: true, location: res.rows?.[0] ?? null });
}

export async function DELETE(request: Request) {
  const user = await requireSessionUser();
  if (!user) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const url = new URL(request.url);
  const tenantId = (url.searchParams.get("tenantId") || "").trim();
  const id = (url.searchParams.get("id") || "").trim();
  if (!UUID_RE.test(tenantId) || !UUID_RE.test(id)) {
    return NextResponse.json({ error: "Valid tenantId and id UUIDs required" }, { status: 400 });
  }
  const access = await ensureTenantAccess(tenantId, user.id, user.email);
  if (!access || (!access.permissions.canDelete && access.role !== "MASTER_ADMIN")) {
    return NextResponse.json({ error: "Delete permission required" }, { status: 403 });
  }
  await ensurePartyLocationsTable();
  await db.execute(sql`
    DELETE FROM party_addresses_gstins
    WHERE id = ${id}::uuid AND tenant_id = ${tenantId}::uuid
  `);
  return NextResponse.json({ ok: true });
}
